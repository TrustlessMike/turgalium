use solana_program::{program_error::ProgramError, pubkey::Pubkey};
use turgalium_vault::{
    apply_accrue_yield, apply_deposit, apply_invest_crank, apply_update_allocations, apply_withdraw,
    preview_deposit_shares, preview_redeem_assets, AllocationInput, TurgaliumVaultState,
    UserVaultPosition, VaultAllocationSlot, VaultError, BPS_DENOMINATOR, EXCHANGE_PRICE_SCALE,
    MANAGEMENT_FEE_BPS, MAX_ALLOCATIONS, MAX_ALLOCATION_SHIFT_BPS, MAX_REGIME_CODE,
    MAX_SLOT_APY_BPS, PERFORMANCE_FEE_BPS, USER_POSITION_LEN, VAULT_STATE_LEN, VAULT_VERSION,
    VIRTUAL_OFFSET_ASSETS, VIRTUAL_OFFSET_SHARES,
};

/// Deterministic SplitMix64 PRNG so all 1,000 Monte Carlo trajectories are 100% reproducible.
struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self { state: seed }
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn range_u64(&mut self, min: u64, max: u64) -> u64 {
        debug_assert!(min <= max);
        let span = max - min + 1;
        min + (self.next_u64() % span)
    }

    fn range_u16(&mut self, min: u16, max: u16) -> u16 {
        self.range_u64(min as u64, max as u64) as u16
    }

    fn range_u32(&mut self, min: u32, max: u32) -> u32 {
        self.range_u64(min as u64, max as u64) as u32
    }

    fn range_usize(&mut self, min: usize, max: usize) -> usize {
        self.range_u64(min as u64, max as u64) as usize
    }
}

/// Reference 15% performance-fee curator vault (identical virtual-offset ERC-4626 math
/// and withdrawal smoothing curve as `TurgaliumVaultState`, except skimming 1,500 bps
/// of realized yield to curator fees) for head-to-head zero-fee dominance testing.
struct FeeBenchmarkVault15 {
    total_assets: u64,
    shares_issued: u64,
    exchange_price_e12: u64,
    withdrawal_limit_base: u64,
    expand_percent_bps: u16,
    expand_duration_secs: u32,
    last_withdrawal_ts: i64,
    current_withdrawable: u64,
    cumulative_fee_assets: u64,
}

impl FeeBenchmarkVault15 {
    const PERF_FEE_BPS: u128 = 1_500; // 15% curator skim

    fn new(
        withdrawal_limit_base: u64,
        expand_percent_bps: u16,
        expand_duration_secs: u32,
        start_ts: i64,
    ) -> Self {
        Self {
            total_assets: 0,
            shares_issued: 0,
            exchange_price_e12: EXCHANGE_PRICE_SCALE as u64,
            withdrawal_limit_base,
            expand_percent_bps,
            expand_duration_secs,
            last_withdrawal_ts: start_ts,
            current_withdrawable: withdrawal_limit_base,
            cumulative_fee_assets: 0,
        }
    }

    fn recompute_price(&mut self) {
        let num = ((self.total_assets as u128) + VIRTUAL_OFFSET_ASSETS) * EXCHANGE_PRICE_SCALE;
        let den = (self.shares_issued as u128) + VIRTUAL_OFFSET_SHARES;
        self.exchange_price_e12 = (num / den) as u64;
    }

    fn live_withdrawable(&self, now_ts: i64) -> u64 {
        let max_cap = self.total_assets;
        if max_cap == 0 {
            return 0;
        }
        let target_limit = core::cmp::max(
            self.withdrawal_limit_base,
            ((max_cap as u128) * (self.expand_percent_bps as u128) / (BPS_DENOMINATOR as u128))
                as u64,
        )
        .min(max_cap);

        if self.expand_duration_secs == 0 || now_ts <= self.last_withdrawal_ts {
            return self.current_withdrawable.min(max_cap);
        }
        let elapsed = (now_ts - self.last_withdrawal_ts) as u128;
        let duration = self.expand_duration_secs as u128;
        if elapsed >= duration {
            return target_limit;
        }
        let cur = self.current_withdrawable.min(max_cap) as u128;
        if cur >= target_limit as u128 {
            return cur.min(max_cap as u128) as u64;
        }
        let replenish = ((target_limit as u128) * elapsed) / duration;
        (cur + replenish).min(target_limit as u128) as u64
    }

    fn deposit(&mut self, user_shares: &mut u64, assets: u64, now_ts: i64) -> u64 {
        let shares = preview_deposit_shares(assets, self.total_assets, self.shares_issued)
            .expect("benchmark deposit preview");
        let prev = self.current_withdrawable;
        let live = self.live_withdrawable(now_ts);
        self.total_assets += assets;
        self.shares_issued += shares;
        *user_shares += shares;
        let target_limit = core::cmp::max(
            self.withdrawal_limit_base,
            ((self.total_assets as u128) * (self.expand_percent_bps as u128)
                / (BPS_DENOMINATOR as u128)) as u64,
        )
        .min(self.total_assets);
        self.current_withdrawable = live.saturating_add(assets).min(target_limit);
        if live > prev || self.current_withdrawable >= target_limit {
            self.last_withdrawal_ts = now_ts;
        }
        self.recompute_price();
        shares
    }

    fn accrue_yield_with_15pct_fee(&mut self, gross_yield: u64) -> (u64, u64) {
        let fee = ((gross_yield as u128) * Self::PERF_FEE_BPS / (BPS_DENOMINATOR as u128)) as u64;
        let net = gross_yield - fee;
        self.cumulative_fee_assets += fee;
        self.total_assets += net;
        self.recompute_price();
        (net, fee)
    }

    fn withdraw(&mut self, user_shares: &mut u64, shares: u64, now_ts: i64) -> u64 {
        assert!(*user_shares >= shares);
        let assets = preview_redeem_assets(shares, self.total_assets, self.shares_issued)
            .expect("benchmark redeem preview");
        let live = self.live_withdrawable(now_ts);
        assert!(assets <= live, "benchmark withdraw must respect smoothing");
        *user_shares -= shares;
        self.shares_issued -= shares;
        self.total_assets -= assets;
        self.current_withdrawable = live.saturating_sub(assets).min(self.total_assets);
        self.last_withdrawal_ts = now_ts;
        self.recompute_price();
        assets
    }
}

fn new_vault(
    vault_id: u64,
    min_liquid_buffer_bps: u16,
    withdrawal_limit_base: u64,
    expand_percent_bps: u16,
    expand_duration_secs: u32,
    start_ts: i64,
) -> TurgaliumVaultState {
    TurgaliumVaultState {
        version: VAULT_VERSION,
        bump: 255,
        paused: false,
        regime_code: 0,
        vault_id,
        vault_admin: Pubkey::new_unique(),
        allocation_admin: Pubkey::new_unique(),
        base_mint: Pubkey::new_unique(),
        shares_mint: Pubkey::new_unique(),
        total_assets: 0,
        idle_assets: 0,
        invested_assets: 0,
        shares_issued: 0,
        exchange_price_e12: EXCHANGE_PRICE_SCALE as u64,
        min_liquid_buffer_bps,
        performance_fee_bps: PERFORMANCE_FEE_BPS,
        management_fee_bps: MANAGEMENT_FEE_BPS,
        withdrawal_limit_base,
        expand_percent_bps,
        expand_duration_secs,
        last_withdrawal_ts: start_ts,
        current_withdrawable: withdrawal_limit_base,
        rebalance_epoch: 0,
        intel_policy_hash: [0x42; 32],
        cumulative_yield_assets: 0,
        active_allocations: 0,
        allocations: [VaultAllocationSlot::default(); MAX_ALLOCATIONS],
    }
}

fn new_pos(vault_key: Pubkey) -> UserVaultPosition {
    UserVaultPosition {
        bump: 254,
        vault: vault_key,
        owner: Pubkey::new_unique(),
        shares: 0,
        cost_basis_assets: 0,
        last_action_slot: 0,
    }
}

fn assert_accounting_and_solvency(
    vault: &TurgaliumVaultState,
    positions: &[UserVaultPosition],
    expected_net_assets_upper_bound: u64,
) {
    // 1. Hard zero-fee invariants
    assert_eq!(vault.performance_fee_bps, 0, "performance_fee_bps must be 0");
    assert_eq!(vault.management_fee_bps, 0, "management_fee_bps must be 0");

    // 2. Idle + invested conservation & exact net asset tracking
    assert_eq!(
        vault.idle_assets.checked_add(vault.invested_assets).unwrap(),
        vault.total_assets,
        "idle_assets + invested_assets == total_assets"
    );
    assert_eq!(
        vault.total_assets, expected_net_assets_upper_bound,
        "exact 0-unit conservation: total_assets == cumulative inflows - outflows"
    );

    // 3. Per-slot invested sum & weight sum & APY cap compliance
    let active = vault.active_allocations as usize;
    assert!(active <= MAX_ALLOCATIONS);
    let mut slot_invested_sum: u64 = 0;
    let mut weight_sum: u32 = 0;
    for slot in &vault.allocations[..active] {
        slot_invested_sum = slot_invested_sum.checked_add(slot.invested_amount).unwrap();
        weight_sum += slot.target_weight_bps as u32;
        assert!(slot.apr_bps <= MAX_SLOT_APY_BPS, "apr_bps <= 250% cap");
        assert!(slot.apy_bps <= MAX_SLOT_APY_BPS, "apy_bps <= 250% cap");
    }
    assert_eq!(
        slot_invested_sum, vault.invested_assets,
        "sum(active_slots.invested_amount) == invested_assets"
    );
    if active > 0 {
        assert_eq!(
            weight_sum, BPS_DENOMINATOR as u32,
            "active allocation weights must sum to 10_000 bps"
        );
    }

    // 4. Share supply conservation & solvency bound
    let user_shares_sum: u64 = positions.iter().map(|p| p.shares).sum();
    assert_eq!(
        user_shares_sum, vault.shares_issued,
        "sum(user.shares) == shares_issued"
    );
    if vault.shares_issued > 0 {
        let total_claim =
            preview_redeem_assets(vault.shares_issued, vault.total_assets, vault.shares_issued)
                .expect("total claim preview");
        assert!(
            total_claim <= vault.total_assets,
            "total redeemable claim must never exceed total_assets"
        );
    }
    assert!(
        vault.exchange_price_e12 >= EXCHANGE_PRICE_SCALE as u64,
        "exchange price stays >= 1.0 under non-negative yield"
    );
}

#[test]
fn stress_1000_randomized_trajectories_solvency_monotonicity_and_zero_fee_dominance() {
    const NUM_TRAJECTORIES: u64 = 1_000;
    const EPOCHS_PER_TRAJECTORY: usize = 12;
    const CAP: u64 = 1_000_000_000_000_000; // 1B USDC slot cap

    let strat_keys: [[u8; 32]; 4] = [[0xA1; 32], [0xB2; 32], [0xC3; 32], [0xD4; 32]];

    let mut total_state_transitions: u64 = 0;
    let mut total_yield_events: u64 = 0;
    let mut monotonic_yield_passes: u64 = 0;
    let mut zero_fee_win_trajectories: u64 = 0;
    let mut bank_run_attempts: u64 = 0;
    let mut bank_run_blocked: u64 = 0;
    let mut total_reorders_and_drops: u64 = 0;
    let mut total_pack_roundtrips: u64 = 0;

    for traj in 0..NUM_TRAJECTORIES {
        let mut rng = SplitMix64::new(0x5452_474C_0001_0000u64.wrapping_add(traj.wrapping_mul(7_919)));
        let mut now_ts: i64 = 1_750_000_000 + (traj as i64) * 100_000;
        let mut slot_num: u64 = 300_000_000 + traj * 1_000;

        let min_buf = rng.range_u16(500, 3_000);
        let base_limit = rng.range_u64(250_000_000, 1_500_000_000); // 250..1,500 USDC
        let expand_pct = rng.range_u16(1_500, 5_000); // 15%..50%
        let expand_dur = rng.range_u32(3_600, 43_200); // 1h..12h

        let vault_key = Pubkey::new_unique();
        let mut vault = new_vault(traj + 1, min_buf, base_limit, expand_pct, expand_dur, now_ts);
        let mut fee15 = FeeBenchmarkVault15::new(base_limit, expand_pct, expand_dur, now_ts);

        let mut positions = [new_pos(vault_key), new_pos(vault_key), new_pos(vault_key)];
        let mut fee15_shares = [0u64; 3];
        let mut principal = [0u64; 3];
        let mut redeemed0 = [0u64; 3];
        let mut redeemed15 = [0u64; 3];

        // Track cumulative inflows minus outflows for exact conservation check
        let mut expected_net_assets: u64 = 0;

        // Initial 3-slot configuration summing to 10,000 bps
        let mut w0: u16 = 4_500;
        let mut w1: u16 = 3_500;
        let mut w2: u16 = 2_000;
        let mut w3: u16 = 0;
        let mut slot3_active = false;

        let init_slots = [
            AllocationInput {
                strategy_key_hash: strat_keys[0],
                target_weight_bps: w0,
                allocation_cap: CAP,
                apr_bps: 620,
                apy_bps: 640,
            },
            AllocationInput {
                strategy_key_hash: strat_keys[1],
                target_weight_bps: w1,
                allocation_cap: CAP,
                apr_bps: 550,
                apy_bps: 565,
            },
            AllocationInput {
                strategy_key_hash: strat_keys[2],
                target_weight_bps: w2,
                allocation_cap: CAP,
                apr_bps: 480,
                apy_bps: 492,
            },
        ];
        apply_update_allocations(&mut vault, 0, [0x01; 32], &init_slots, slot_num).unwrap();
        slot_num += 1;

        // Initial randomized deposits for all 3 users
        for u in 0..3 {
            let dep = rng.range_u64(25_000_000, 15_000_000_000); // 25..15,000 USDC
            let price_before = vault.exchange_price_e12;
            apply_deposit(&mut vault, &mut positions[u], dep, 1, now_ts, slot_num).unwrap();
            assert!(vault.exchange_price_e12 >= price_before);
            fee15.deposit(&mut fee15_shares[u], dep, now_ts);
            principal[u] += dep;
            expected_net_assets += dep;
            slot_num += 1;
            total_state_transitions += 1;
            assert_accounting_and_solvency(&vault, &positions, expected_net_assets);
        }

        apply_invest_crank(&mut vault, slot_num).unwrap();
        slot_num += 1;
        total_state_transitions += 1;
        assert_accounting_and_solvency(&vault, &positions, expected_net_assets);

        // Execute multi-epoch stochastic regime trajectory
        for epoch in 0..EPOCHS_PER_TRAJECTORY {
            let regime = (epoch as u8).wrapping_add(rng.next_u64() as u8) % (MAX_REGIME_CODE + 1);

            // 1. Rebalance weights within MAX_ALLOCATION_SHIFT_BPS (<= 1,500 bps), reorder & toggle 4th slot
            let toggled_slot3 = if !slot3_active && regime == 3 && w0 >= 2_200 {
                slot3_active = true;
                w3 = 1_000;
                w0 -= 1_000;
                total_reorders_and_drops += 1;
                true
            } else if slot3_active && (regime == 2 || epoch == EPOCHS_PER_TRAJECTORY - 1) {
                slot3_active = false;
                w0 += w3;
                w3 = 0;
                total_reorders_and_drops += 1;
                true
            } else {
                false
            };

            if !toggled_slot3 {
                let shift = rng.range_u16(0, 1_400);
                if regime == 1 && w0 + shift <= 7_000 && w2 >= shift + 600 {
                    w0 += shift;
                    w2 -= shift;
                } else if regime == 2 && w2 + shift <= 6_000 && w0 >= shift + 1_200 {
                    w0 -= shift;
                    w2 += shift;
                } else if w1 + shift <= 6_000 && w0 >= shift + 1_200 {
                    w0 -= shift;
                    w1 += shift;
                } else if w0 + shift <= 6_500 && w1 >= shift + 1_200 {
                    w0 += shift;
                    w1 -= shift;
                }
            }

            let apy_bps = match regime {
                1 => rng.range_u32(1_000, MAX_SLOT_APY_BPS),
                0 => rng.range_u32(450, 2_500),
                2 => rng.range_u32(250, 1_200),
                _ => rng.range_u32(200, 900),
            };
            let apr_bps = apy_bps.saturating_sub(rng.range_u32(0, 100));

            let mut next_slots = vec![
                AllocationInput {
                    strategy_key_hash: strat_keys[0],
                    target_weight_bps: w0,
                    allocation_cap: CAP,
                    apr_bps,
                    apy_bps,
                },
                AllocationInput {
                    strategy_key_hash: strat_keys[1],
                    target_weight_bps: w1,
                    allocation_cap: CAP,
                    apr_bps,
                    apy_bps,
                },
                AllocationInput {
                    strategy_key_hash: strat_keys[2],
                    target_weight_bps: w2,
                    allocation_cap: CAP,
                    apr_bps,
                    apy_bps,
                },
            ];
            if slot3_active {
                next_slots.push(AllocationInput {
                    strategy_key_hash: strat_keys[3],
                    target_weight_bps: w3,
                    allocation_cap: CAP,
                    apr_bps,
                    apy_bps,
                });
            }
            // Randomize ordering (reverse or rotate) to prove invested_amount follows strategy_key_hash
            if epoch % 2 == 1 {
                next_slots.reverse();
                total_reorders_and_drops += 1;
            } else if next_slots.len() > 1 {
                let rot = rng.range_usize(0, next_slots.len() - 1);
                next_slots.rotate_left(rot);
            }

            let price_pre_rebal = vault.exchange_price_e12;
            let total_pre_rebal = vault.total_assets;
            let mut policy_hash = [0u8; 32];
            policy_hash[0..8].copy_from_slice(&traj.to_le_bytes());
            policy_hash[8..16].copy_from_slice(&(epoch as u64).to_le_bytes());

            apply_update_allocations(&mut vault, regime, policy_hash, &next_slots, slot_num)
                .unwrap();
            assert_eq!(vault.total_assets, total_pre_rebal, "rebalance conserves total_assets");
            assert_eq!(vault.exchange_price_e12, price_pre_rebal);
            slot_num += 1;
            total_state_transitions += 1;
            assert_accounting_and_solvency(&vault, &positions, expected_net_assets);

            // 2. Optional mid-trajectory deposit + permissionless invest crank
            if rng.next_u64() % 3 == 0 {
                let u = rng.range_usize(0, 2);
                let add_dep = rng.range_u64(10_000_000, 3_000_000_000);
                let p_before = vault.exchange_price_e12;
                apply_deposit(&mut vault, &mut positions[u], add_dep, 1, now_ts, slot_num).unwrap();
                assert!(vault.exchange_price_e12 >= p_before);
                fee15.deposit(&mut fee15_shares[u], add_dep, now_ts);
                principal[u] += add_dep;
                expected_net_assets += add_dep;
                slot_num += 1;
                total_state_transitions += 1;
                assert_accounting_and_solvency(&vault, &positions, expected_net_assets);
            }

            apply_invest_crank(&mut vault, slot_num).unwrap();
            slot_num += 1;
            total_state_transitions += 1;
            assert_accounting_and_solvency(&vault, &positions, expected_net_assets);

            // 3. Accrue positive yield at identical gross yield rate on both 0%-fee & 15%-fee vaults
            let yield_bps = match regime {
                1 => rng.range_u64(60, 250),
                0 => rng.range_u64(30, 120),
                2 => rng.range_u64(20, 80),
                _ => rng.range_u64(15, 60),
            };
            let yield0 = ((vault.total_assets as u128) * (yield_bps as u128)
                / (BPS_DENOMINATOR as u128)) as u64;
            let yield0 = yield0.max(10_000);
            let gross15 = ((fee15.total_assets as u128) * (yield_bps as u128)
                / (BPS_DENOMINATOR as u128)) as u64;
            let gross15 = gross15.max(10_000);

            let slot_idx = rng.range_usize(0, (vault.active_allocations as usize) - 1) as u8;
            let price_before = vault.exchange_price_e12;
            apply_accrue_yield(&mut vault, slot_idx, yield0, slot_num).unwrap();
            fee15.accrue_yield_with_15pct_fee(gross15);
            expected_net_assets += yield0;
            slot_num += 1;
            total_yield_events += 1;
            total_state_transitions += 1;

            assert!(
                vault.exchange_price_e12 > price_before,
                "exchange_price_e12 must strictly increase on positive yield"
            );
            monotonic_yield_passes += 1;
            assert!(
                vault.exchange_price_e12 > fee15.exchange_price_e12,
                "0% fee exchange price must strictly beat 15% fee exchange price"
            );
            assert_accounting_and_solvency(&vault, &positions, expected_net_assets);

            // 4. Bank-run burst & smoothing curve check on stress epochs (or epoch 0 so every trajectory tests it!)
            if regime == 2 || epoch == 0 {
                let live_now = vault.compute_live_withdrawable(now_ts).unwrap();
                // Find any holder whose claim exceeds live_now and attempt an oversized instant drain
                for pos in &mut positions {
                    if pos.shares == 0 {
                        continue;
                    }
                    let claim =
                        preview_redeem_assets(pos.shares, vault.total_assets, vault.shares_issued)
                            .unwrap();
                    if claim > live_now {
                        bank_run_attempts += 1;
                        let err = apply_withdraw(&mut vault, pos, pos.shares, 1, now_ts, slot_num)
                            .unwrap_err();
                        assert_eq!(
                            err,
                            ProgramError::from(VaultError::WithdrawalSmoothingExceeded),
                            "bank-run burst above live_withdrawable must fail closed"
                        );
                        bank_run_blocked += 1;
                        break;
                    }
                }

                // Execute a capped partial withdrawal for a random holder within live_withdrawable
                let u = rng.range_usize(0, 2);
                if positions[u].shares > 10 && fee15_shares[u] > 10 {
                    let frac = rng.range_u64(5, 20);
                    let mut sh0 = positions[u].shares * frac / 100;
                    let live0 = vault.compute_live_withdrawable(now_ts).unwrap();
                    if live0 > 0 {
                        let max_sh0 =
                            preview_deposit_shares(live0, vault.total_assets, vault.shares_issued)
                                .unwrap_or(0);
                        sh0 = sh0.min(max_sh0).min(positions[u].shares);
                    } else {
                        sh0 = 0;
                    }

                    let mut sh15 = fee15_shares[u] * frac / 100;
                    let live15 = fee15.live_withdrawable(now_ts);
                    if live15 > 0 {
                        let max_sh15 = preview_deposit_shares(
                            live15,
                            fee15.total_assets,
                            fee15.shares_issued,
                        )
                        .unwrap_or(0);
                        sh15 = sh15.min(max_sh15).min(fee15_shares[u]);
                    } else {
                        sh15 = 0;
                    }

                    if sh0 > 0 && sh15 > 0 {
                        let p_pre = vault.exchange_price_e12;
                        let out0 =
                            apply_withdraw(&mut vault, &mut positions[u], sh0, 1, now_ts, slot_num)
                                .unwrap();
                        assert!(vault.exchange_price_e12 >= p_pre);
                        redeemed0[u] += out0;
                        expected_net_assets -= out0;
                        let out15 = fee15.withdraw(&mut fee15_shares[u], sh15, now_ts);
                        redeemed15[u] += out15;
                        slot_num += 1;
                        total_state_transitions += 1;
                        assert_accounting_and_solvency(&vault, &positions, expected_net_assets);

                        // Verify linear replenishment expands monotonically at half-window
                        let post_live = vault.compute_live_withdrawable(now_ts).unwrap();
                        let mid_live = vault
                            .compute_live_withdrawable(now_ts + (expand_dur as i64) / 2)
                            .unwrap();
                        let full_live = vault
                            .compute_live_withdrawable(now_ts + expand_dur as i64)
                            .unwrap();
                        assert!(mid_live >= post_live, "smoothing recovers monotonically at mid-window");
                        assert!(full_live >= mid_live, "smoothing reaches full target at duration");
                    }
                }
            }

            // Advance wall-clock by one full smoothing expansion window before next epoch
            now_ts += expand_dur as i64;
        }

        // Periodic binary pack/unpack round-trip check across randomized live states
        if traj % 10 == 0 {
            let mut vbuf = vec![0u8; VAULT_STATE_LEN];
            vault.pack(&mut vbuf).unwrap();
            let v_decoded = TurgaliumVaultState::unpack(&vbuf).unwrap();
            assert_eq!(vault, v_decoded, "VaultState pack/unpack roundtrip must be exact");

            let mut pbuf = vec![0u8; USER_POSITION_LEN];
            positions[0].pack(&mut pbuf).unwrap();
            let p_decoded = UserVaultPosition::unpack(&pbuf).unwrap();
            assert_eq!(positions[0], p_decoded, "UserVaultPosition pack/unpack roundtrip must be exact");
            total_pack_roundtrips += 1;
        }

        // Full orderly unwind of all 3 users across smoothing windows until shares_issued == 0
        for u in 0..3 {
            for _step in 0..64 {
                if positions[u].shares == 0 && fee15_shares[u] == 0 {
                    break;
                }
                if positions[u].shares > 0 {
                    let live0 = vault.compute_live_withdrawable(now_ts).unwrap();
                    let claim0 = preview_redeem_assets(
                        positions[u].shares,
                        vault.total_assets,
                        vault.shares_issued,
                    )
                    .unwrap();
                    let sh0 = if claim0 <= live0 {
                        positions[u].shares
                    } else {
                        preview_deposit_shares(live0, vault.total_assets, vault.shares_issued)
                            .unwrap_or(0)
                            .min(positions[u].shares)
                    };
                    if sh0 > 0 {
                        let p_pre = vault.exchange_price_e12;
                        let out0 =
                            apply_withdraw(&mut vault, &mut positions[u], sh0, 1, now_ts, slot_num)
                                .unwrap();
                        assert!(
                            vault.exchange_price_e12 >= p_pre,
                            "unwind withdrawal never decreases exchange_price_e12"
                        );
                        redeemed0[u] += out0;
                        expected_net_assets -= out0;
                        slot_num += 1;
                        total_state_transitions += 1;
                        assert_accounting_and_solvency(&vault, &positions, expected_net_assets);
                    }
                }
                if fee15_shares[u] > 0 {
                    let live15 = fee15.live_withdrawable(now_ts);
                    let claim15 = preview_redeem_assets(
                        fee15_shares[u],
                        fee15.total_assets,
                        fee15.shares_issued,
                    )
                    .unwrap();
                    let sh15 = if claim15 <= live15 {
                        fee15_shares[u]
                    } else {
                        preview_deposit_shares(live15, fee15.total_assets, fee15.shares_issued)
                            .unwrap_or(0)
                            .min(fee15_shares[u])
                    };
                    if sh15 > 0 {
                        redeemed15[u] += fee15.withdraw(&mut fee15_shares[u], sh15, now_ts);
                    }
                }
                if positions[u].shares > 0 || fee15_shares[u] > 0 {
                    now_ts += expand_dur as i64;
                }
            }
            assert_eq!(positions[u].shares, 0, "user fully unwound from zero-fee vault");
            assert_eq!(fee15_shares[u], 0, "user fully unwound from 15%-fee vault");
        }

        // Assert 100% principal + yield & 100% zero-fee dominance for EVERY user in this trajectory
        let mut all_users_beat_15 = true;
        for u in 0..3 {
            assert!(
                redeemed0[u] > principal[u],
                "traj {traj} user {u}: zero-fee payout {} must strictly exceed principal {}",
                redeemed0[u],
                principal[u]
            );
            assert!(
                redeemed0[u] > redeemed15[u],
                "traj {traj} user {u}: zero-fee payout {} must strictly beat 15%-fee payout {}",
                redeemed0[u],
                redeemed15[u]
            );
            if redeemed0[u] <= redeemed15[u] {
                all_users_beat_15 = false;
            }
        }
        assert!(all_users_beat_15);
        assert!(fee15.cumulative_fee_assets > 0);
        assert_eq!(vault.shares_issued, 0);
        let sum_principal: u64 = principal.iter().sum();
        let sum_redeemed0: u64 = redeemed0.iter().sum();
        assert_eq!(
            sum_redeemed0 + vault.total_assets,
            sum_principal + vault.cumulative_yield_assets,
            "traj {traj}: exact 0-fee conservation redeemed + remaining == principal + cumulative_yield"
        );
        zero_fee_win_trajectories += 1;
    }

    // Final 100% probability assertions across all 1,000 trajectories
    assert_eq!(zero_fee_win_trajectories, NUM_TRAJECTORIES);
    assert_eq!(monotonic_yield_passes, total_yield_events);
    assert_eq!(total_yield_events, NUM_TRAJECTORIES * (EPOCHS_PER_TRAJECTORY as u64));
    assert_eq!(bank_run_blocked, bank_run_attempts);
    assert!(bank_run_attempts >= 500, "bank-run bursts heavily exercised: {bank_run_attempts}");
    assert!(total_state_transitions >= 25_000);
    assert!(total_reorders_and_drops >= 6_000);
    assert_eq!(total_pack_roundtrips, 100);

    println!(
        "SOLANA_STRESS_SUMMARY trajectories={NUM_TRAJECTORIES} transitions={total_state_transitions} \
         monotonic_yield={monotonic_yield_passes}/{total_yield_events} zero_fee_wins={zero_fee_win_trajectories}/{NUM_TRAJECTORIES} \
         bank_runs_blocked={bank_run_blocked}/{bank_run_attempts} reorders_drops={total_reorders_and_drops} pack_roundtrips={total_pack_roundtrips}"
    );
}

#[test]
fn stress_1000_adversarial_guardrails_apy_shift_fee_anti_zeno_and_inflation_shield() {
    let mut rng = SplitMix64::new(0xDEAD_BEEF_CAFE_2026);
    let mut apy_rejects: u64 = 0;
    let mut shift_rejects: u64 = 0;
    let mut swap_rejects: u64 = 0;
    let mut regime_rejects: u64 = 0;
    let mut fee_tamper_rejects: u64 = 0;
    let mut anti_zeno_passes: u64 = 0;
    let mut inflation_shield_passes: u64 = 0;

    for i in 0..1_000u64 {
        let start_ts = 1_760_000_000 + (i as i64) * 50_000;
        let vault_key = Pubkey::new_unique();
        let mut vault = new_vault(i + 10_000, 1_000, 500_000_000, 5_000, 21_600, start_ts);
        let mut pos = new_pos(vault_key);

        let base_slots = [
            AllocationInput {
                strategy_key_hash: [0x11; 32],
                target_weight_bps: 6_500,
                allocation_cap: 100_000_000_000,
                apr_bps: 600,
                apy_bps: 620,
            },
            AllocationInput {
                strategy_key_hash: [0x22; 32],
                target_weight_bps: 3_500,
                allocation_cap: 100_000_000_000,
                apr_bps: 500,
                apy_bps: 512,
            },
        ];
        apply_update_allocations(&mut vault, 0, [0xAA; 32], &base_slots, 1).unwrap();

        // 1. APY > 250% (25,000 bps) always fails closed
        let bad_apy = rng.range_u32(MAX_SLOT_APY_BPS + 1, u32::MAX - 1);
        let mut bad_apy_slots = base_slots.clone();
        bad_apy_slots[0].apy_bps = bad_apy;
        let err = apply_update_allocations(&mut vault, 0, [0xAB; 32], &bad_apy_slots, 2).unwrap_err();
        assert_eq!(err, ProgramError::from(VaultError::InvalidApyCap));
        apy_rejects += 1;

        // 2. Weight shift > 1,500 bps always fails closed
        let bad_shift = rng.range_u16(MAX_ALLOCATION_SHIFT_BPS + 1, 3_500);
        let mut bad_shift_slots = base_slots.clone();
        bad_shift_slots[0].target_weight_bps -= bad_shift;
        bad_shift_slots[1].target_weight_bps += bad_shift;
        let err =
            apply_update_allocations(&mut vault, 0, [0xAC; 32], &bad_shift_slots, 3).unwrap_err();
        assert_eq!(err, ProgramError::from(VaultError::AllocationShiftTooLarge));
        shift_rejects += 1;

        // 3. In-place strategy swap bypass at > 1,500 bps always fails closed
        let mut swap_slots = base_slots.clone();
        swap_slots[0].strategy_key_hash = [0x99; 32];
        let err = apply_update_allocations(&mut vault, 0, [0xAD; 32], &swap_slots, 4).unwrap_err();
        assert_eq!(err, ProgramError::from(VaultError::AllocationShiftTooLarge));
        swap_rejects += 1;

        // 4. Regime code > MAX_REGIME_CODE (3) always fails closed
        let bad_regime = rng.range_u64((MAX_REGIME_CODE + 1) as u64, u8::MAX as u64) as u8;
        let err =
            apply_update_allocations(&mut vault, bad_regime, [0xAE; 32], &base_slots, 5).unwrap_err();
        assert_eq!(err, ProgramError::from(VaultError::InvalidRegimeCode));
        regime_rejects += 1;

        // 5. Anti-Zeno 1-wei deposit spam cannot stall linear withdrawal smoothing recovery
        let dep = rng.range_u64(5_000_000_000, 20_000_000_000);
        apply_deposit(&mut vault, &mut pos, dep, 1, start_ts, 6).unwrap();
        let initial_live = vault.compute_live_withdrawable(start_ts).unwrap();
        let drain_shares =
            preview_deposit_shares(initial_live, vault.total_assets, vault.shares_issued).unwrap();
        apply_withdraw(&mut vault, &mut pos, drain_shares, 1, start_ts, 7).unwrap();

        let post_total = vault.total_assets;
        let expected_half_target = core::cmp::max(
            vault.withdrawal_limit_base,
            ((post_total as u128) * (vault.expand_percent_bps as u128) / (BPS_DENOMINATOR as u128))
                as u64,
        )
        .min(post_total)
            / 2;

        let mut spam_pos = new_pos(vault_key);
        let spam_count = rng.range_u64(1, 10) as i64;
        for t in 1..=spam_count {
            apply_deposit(&mut vault, &mut spam_pos, 1, 1, start_ts + t, 10 + t as u64).unwrap();
        }
        let live_half = vault.compute_live_withdrawable(start_ts + 10_800).unwrap();
        assert!(
            live_half + (spam_count as u64) >= expected_half_target,
            "1-wei deposit spam must not Zeno-stall linear smoothing recovery"
        );
        anti_zeno_passes += 1;

        // 6. Non-zero fee tampering rejected fail-closed on both deposit & accrue_yield
        let bad_fee = rng.range_u16(1, 5_000);
        vault.performance_fee_bps = bad_fee;
        let err_dep = apply_deposit(&mut vault, &mut pos, 1_000_000, 1, start_ts + 20, 30).unwrap_err();
        assert_eq!(err_dep, ProgramError::from(VaultError::NonZeroFeeForbidden));
        let err_yld = apply_accrue_yield(&mut vault, 0, 1_000_000, 31).unwrap_err();
        assert_eq!(err_yld, ProgramError::from(VaultError::NonZeroFeeForbidden));
        fee_tamper_rejects += 1;

        // 7. ERC-4626 virtual-offset first-depositor inflation-attack shield
        let donation = rng.range_u64(100_000, 50_000_000);
        let victim_dep = rng.range_u64(donation, donation.saturating_mul(5));
        let victim_shares = preview_deposit_shares(victim_dep, donation + 1, 1).unwrap();
        assert!(
            victim_shares >= 999,
            "virtual offset must shield victim from inflation-attack share zeroing"
        );
        inflation_shield_passes += 1;
    }

    assert_eq!(apy_rejects, 1_000);
    assert_eq!(shift_rejects, 1_000);
    assert_eq!(swap_rejects, 1_000);
    assert_eq!(regime_rejects, 1_000);
    assert_eq!(fee_tamper_rejects, 1_000);
    assert_eq!(anti_zeno_passes, 1_000);
    assert_eq!(inflation_shield_passes, 1_000);
}
