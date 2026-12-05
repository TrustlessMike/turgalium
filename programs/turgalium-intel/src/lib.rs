pub mod error;
pub mod instruction;
pub mod math;
pub mod processor;
pub mod state;

#[cfg(not(feature = "no-entrypoint"))]
use processor::process_instruction;

#[cfg(not(feature = "no-entrypoint"))]
solana_program::entrypoint!(process_instruction);

#[cfg(test)]
mod tests {
    use std::cell::{Cell, RefCell};
    use std::sync::Once;

    use solana_program::{
        account_info::AccountInfo,
        clock::Clock,
        entrypoint::ProgramResult,
        instruction::Instruction,
        program_error::ProgramError,
        program_stubs::{set_syscall_stubs, SyscallStubs},
        pubkey::Pubkey,
        rent::Rent,
    };

    use crate::error::IntelError;
    use crate::instruction::IntelInstruction;
    use crate::math::{
        apr_to_apy_bps, compute_ema_mae_bps, verify_apr_apy_consistency, MAX_APY_BPS,
        MAX_WEIGHT_BPS, MAX_WEIGHT_SHIFT_BPS, MIN_WEIGHT_BPS, PROTOCOL_FEE_BPS,
    };
    use crate::processor::{ensure_pda_allocated, process_instruction};
    use crate::state::{
        IntelEngineState, StrategyRecord, DEFAULT_WEIGHTS_BPS, INTEL_STATE_DISCRIMINATOR,
        INTEL_STATE_SEED, STATE_VERSION, STRATEGY_RECORD_DISCRIMINATOR,
    };

    thread_local! {
        static TEST_SLOT: Cell<u64> = const { Cell::new(100_000) };
        static RECORDED_CPIS: RefCell<Vec<(Pubkey, Vec<u8>, usize)>> = const { RefCell::new(Vec::new()) };
    }
    static INIT_STUBS: Once = Once::new();

    struct MockClockSyscallStubs;

    impl SyscallStubs for MockClockSyscallStubs {
        fn sol_get_clock_sysvar(&self, var_addr: *mut u8) -> u64 {
            let slot = TEST_SLOT.with(|c| c.get());
            let clock = Clock {
                slot,
                epoch_start_timestamp: 1_700_000_000,
                epoch: 700,
                leader_schedule_epoch: 701,
                unix_timestamp: 1_700_000_500,
            };
            unsafe {
                std::ptr::write_unaligned(var_addr as *mut Clock, clock);
            }
            solana_program::entrypoint::SUCCESS
        }

        fn sol_get_rent_sysvar(&self, var_addr: *mut u8) -> u64 {
            let rent = Rent::default();
            unsafe {
                std::ptr::write_unaligned(var_addr as *mut Rent, rent);
            }
            solana_program::entrypoint::SUCCESS
        }

        fn sol_invoke_signed(
            &self,
            instruction: &Instruction,
            _account_infos: &[AccountInfo],
            signers_seeds: &[&[&[u8]]],
        ) -> ProgramResult {
            RECORDED_CPIS.with(|r| {
                r.borrow_mut().push((
                    instruction.program_id,
                    instruction.data.clone(),
                    signers_seeds.len(),
                ));
            });
            Ok(())
        }
    }

    fn setup_slot(slot: u64) {
        INIT_STUBS.call_once(|| {
            set_syscall_stubs(Box::new(MockClockSyscallStubs));
        });
        TEST_SLOT.with(|c| c.set(slot));
        RECORDED_CPIS.with(|r| r.borrow_mut().clear());
    }

    fn program_id() -> Pubkey {
        Pubkey::new_from_array([7u8; 32])
    }

    fn sample_hash(seed: u8) -> [u8; 32] {
        let mut out = [0u8; 32];
        for (i, b) in out.iter_mut().enumerate() {
            *b = seed.wrapping_add(i as u8).wrapping_mul(31).wrapping_add(1);
        }
        out
    }

    #[test]
    fn test_apr_to_apy_exact_fixed_point_models() {
        // 0% APR => 0% APY across all models
        for periods in [0u16, 1, 52, 146, 365] {
            assert_eq!(apr_to_apy_bps(0, periods).unwrap(), 0);
        }

        // 10.00% APR (1000 bps):
        // - Simple (1): 1000 bps
        // - Weekly (52): (1 + 0.1/52)^52 - 1 = 10.5065% => 1051 bps
        // - Solana Epoch (146): (1 + 0.1/146)^146 - 1 = 10.5133% => 1051 bps
        // - Daily (365): (1 + 0.1/365)^365 - 1 = 10.5156% => 1052 bps
        // - Continuous (0): exp(0.1) - 1 = 10.5171% => 1052 bps
        assert_eq!(apr_to_apy_bps(1000, 1).unwrap(), 1000);
        assert_eq!(apr_to_apy_bps(1000, 52).unwrap(), 1051);
        assert_eq!(apr_to_apy_bps(1000, 146).unwrap(), 1051);
        assert_eq!(apr_to_apy_bps(1000, 365).unwrap(), 1052);
        assert_eq!(apr_to_apy_bps(1000, 0).unwrap(), 1052);

        // 7.10% APR (710 bps) Solana LST epoch compounding: (1 + 0.071/146)^146 - 1 = 7.3563% => 736 bps
        assert_eq!(apr_to_apy_bps(710, 146).unwrap(), 736);

        // 25.00% APR (2500 bps) continuous: exp(0.25) - 1 = 28.4025% => 2840 bps
        assert_eq!(apr_to_apy_bps(2500, 0).unwrap(), 2840);

        // 120.00% APR (12000 bps) continuous: exp(1.2) - 1 = 232.0117% => 23201 bps (<= 25000 cap)
        assert_eq!(apr_to_apy_bps(12_000, 0).unwrap(), 23_201);

        // Monotonicity: simple <= weekly <= epoch <= daily <= continuous
        let s = apr_to_apy_bps(5000, 1).unwrap();
        let w = apr_to_apy_bps(5000, 52).unwrap();
        let e = apr_to_apy_bps(5000, 146).unwrap();
        let d = apr_to_apy_bps(5000, 365).unwrap();
        let c = apr_to_apy_bps(5000, 0).unwrap();
        assert!(s <= w && w <= e && e <= d && d <= c);

        // APR > 250% rejected
        assert_eq!(
            apr_to_apy_bps(MAX_APY_BPS + 1, 1),
            Err(IntelError::ApyExceedsHardCap)
        );
    }

    #[test]
    fn test_apr_apy_consistency_detects_conflation_and_caps() {
        // Exact match passes
        let (expected, diff) = verify_apr_apy_consistency(1000, 1052, 0).unwrap();
        assert_eq!(expected, 1052);
        assert_eq!(diff, 0);

        // Within tolerance (5 bps) passes
        assert!(verify_apr_apy_consistency(1000, 1057, 0).is_ok());
        assert!(verify_apr_apy_consistency(1000, 1047, 0).is_ok());

        // Conflating 10% continuous APR as 10% APY fails (diff = 52 bps > 5 bps)
        assert_eq!(
            verify_apr_apy_consistency(1000, 1000, 0),
            Err(IntelError::AprApyInconsistent)
        );

        // >250% APY rejected even if mathematically compounded (130% continuous APR => 266.93% APY)
        assert_eq!(
            verify_apr_apy_consistency(13_000, 26_693, 0),
            Err(IntelError::ApyExceedsHardCap)
        );
    }

    #[test]
    fn test_state_and_instruction_binary_roundtrip() {
        let state = IntelEngineState {
            version: STATE_VERSION,
            authority: sample_hash(1),
            policy_epoch: 42,
            regime_code: 2,
            weights_bps: DEFAULT_WEIGHTS_BPS,
            observations_count: 99,
            mae_bps: 47,
            policy_hash: sample_hash(9),
            last_updated_slot: 314_159_265,
            protocol_fee_bps: PROTOCOL_FEE_BPS,
            bump: 254,
        };
        let mut buf = [0u8; IntelEngineState::LEN];
        state.pack(&mut buf).unwrap();
        assert_eq!(&buf[0..8], &INTEL_STATE_DISCRIMINATOR);
        assert_eq!(IntelEngineState::unpack(&buf).unwrap(), state);

        let rec = StrategyRecord {
            strategy_key_hash: sample_hash(3),
            output_mint: sample_hash(4),
            apr_bps: 710,
            apy_bps: 736,
            compounding_periods: 146,
            tvl_usd_k: 450_000,
            risk_tier: 1,
            regime_mask: 0x0F,
            score_bps: 8_750,
            one_click_enabled: true,
            updated_slot: 314_159_300,
            bump: 251,
        };
        let mut rbuf = [0u8; StrategyRecord::LEN];
        rec.pack(&mut rbuf).unwrap();
        assert_eq!(&rbuf[0..8], &STRATEGY_RECORD_DISCRIMINATOR);
        assert_eq!(StrategyRecord::unpack(&rbuf).unwrap(), rec);

        // Round-trip all 4 instructions
        let instructions = [
            IntelInstruction::InitializeEngine {
                initial_regime_code: 1,
                initial_weights_bps: DEFAULT_WEIGHTS_BPS,
                initial_policy_hash: sample_hash(5),
                protocol_fee_bps: 0,
            },
            IntelInstruction::PublishStrategySnapshot {
                strategy_key_hash: sample_hash(6),
                output_mint: sample_hash(7),
                apr_bps: 1000,
                apy_bps: 1052,
                compounding_periods: 0,
                tvl_usd_k: 120_000,
                risk_tier: 2,
                regime_mask: 0x05,
                score_bps: 7_900,
                one_click_enabled: true,
            },
            IntelInstruction::RecordOutcomeAndEvolve {
                strategy_key_hash: sample_hash(6),
                predicted_apy_bps: 1052,
                realized_apy_bps: 1010,
                new_regime_code: 3,
                new_weights_bps: [2300, 1400, 1200, 1200, 1100, 800, 800, 1200],
                new_policy_hash: sample_hash(8),
            },
            IntelInstruction::AssertStrategyGuard {
                max_staleness_slots: 150,
                min_apy_bps: 500,
                max_risk_tier: 2,
            },
        ];
        for ix in instructions {
            let packed = ix.pack();
            let unpacked = IntelInstruction::unpack(&packed).unwrap();
            assert_eq!(unpacked, ix);
        }
    }

    #[test]
    fn test_full_lifecycle_init_publish_evolve_and_guard() {
        setup_slot(1_000_000);
        let pid = program_id();
        let authority = Pubkey::new_from_array(sample_hash(11));
        let (state_pda, state_bump) = IntelEngineState::derive_pda(&authority, &pid);
        let strategy_key_hash = sample_hash(22);
        let output_mint = sample_hash(33);
        let (strategy_pda, strategy_bump) =
            StrategyRecord::derive_pda(&state_pda, &strategy_key_hash, &pid);

        let mut auth_lamports = 10_000_000;
        let mut state_lamports = 2_000_000;
        let mut strat_lamports = 2_000_000;
        let mut auth_data = vec![];
        let mut state_data = vec![0u8; IntelEngineState::LEN];
        let mut strat_data = vec![0u8; StrategyRecord::LEN];

        let system_owner = solana_program::system_program::ID;

        // 1. InitializeEngine
        {
            let auth_info = AccountInfo::new(
                &authority,
                true,
                true,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::InitializeEngine {
                initial_regime_code: 1,
                initial_weights_bps: DEFAULT_WEIGHTS_BPS,
                initial_policy_hash: sample_hash(44),
                protocol_fee_bps: 0,
            }
            .pack();

            process_instruction(&pid, &[auth_info, state_info], &ix).unwrap();
        }

        let state = IntelEngineState::unpack(&state_data).unwrap();
        assert_eq!(state.version, STATE_VERSION);
        assert_eq!(state.authority, authority.to_bytes());
        assert_eq!(state.policy_epoch, 0);
        assert_eq!(state.regime_code, 1);
        assert_eq!(state.weights_bps, DEFAULT_WEIGHTS_BPS);
        assert_eq!(state.protocol_fee_bps, 0);
        assert_eq!(state.last_updated_slot, 1_000_000);
        assert_eq!(state.bump, state_bump);

        // Re-initializing must fail with AlreadyInitialized
        {
            let auth_info = AccountInfo::new(
                &authority,
                true,
                true,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::InitializeEngine {
                initial_regime_code: 1,
                initial_weights_bps: DEFAULT_WEIGHTS_BPS,
                initial_policy_hash: sample_hash(44),
                protocol_fee_bps: 0,
            }
            .pack();
            let err = process_instruction(&pid, &[auth_info, state_info], &ix).unwrap_err();
            assert_eq!(err, ProgramError::from(IntelError::AlreadyInitialized));
        }

        // 2. PublishStrategySnapshot at slot 1_000_010
        setup_slot(1_000_010);
        {
            let auth_info = AccountInfo::new(
                &authority,
                true,
                true,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                false,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let strat_info = AccountInfo::new(
                &strategy_pda,
                false,
                true,
                &mut strat_lamports,
                &mut strat_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::PublishStrategySnapshot {
                strategy_key_hash,
                output_mint,
                apr_bps: 710,
                apy_bps: 736, // exact for 146 Solana epochs
                compounding_periods: 146,
                tvl_usd_k: 512_000,
                risk_tier: 1,
                regime_mask: 0x0F,
                score_bps: 8_920,
                one_click_enabled: true,
            }
            .pack();
            process_instruction(&pid, &[auth_info, state_info, strat_info], &ix).unwrap();
        }

        let rec = StrategyRecord::unpack(&strat_data).unwrap();
        assert_eq!(rec.apr_bps, 710);
        assert_eq!(rec.apy_bps, 736);
        assert_eq!(rec.updated_slot, 1_000_010);
        assert_eq!(rec.bump, strategy_bump);

        // 3. RecordOutcomeAndEvolve (valid shift of +200 / -200 bps <= 500 bps cap)
        setup_slot(1_000_020);
        let evolved_weights = [2400, 1300, 1200, 1200, 1100, 800, 800, 1200];
        {
            let auth_info = AccountInfo::new(
                &authority,
                true,
                false,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::RecordOutcomeAndEvolve {
                strategy_key_hash,
                predicted_apy_bps: 736,
                realized_apy_bps: 706, // 30 bps abs error
                new_regime_code: 2,
                new_weights_bps: evolved_weights,
                new_policy_hash: sample_hash(55),
            }
            .pack();
            process_instruction(&pid, &[auth_info, state_info], &ix).unwrap();
        }

        let state = IntelEngineState::unpack(&state_data).unwrap();
        assert_eq!(state.policy_epoch, 1);
        assert_eq!(state.observations_count, 1);
        assert_eq!(state.mae_bps, 30);
        assert_eq!(state.regime_code, 2);
        assert_eq!(state.weights_bps, evolved_weights);
        assert_eq!(state.protocol_fee_bps, 0);

        // Second evolution verifies EMA: old=30, err=130 -> (30*8000 + 130*2000 + 5000)/10000 = 50
        setup_slot(1_000_025);
        let evolved_weights_2 = [2500, 1200, 1200, 1200, 1100, 800, 800, 1200];
        {
            let auth_info = AccountInfo::new(
                &authority,
                true,
                false,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::RecordOutcomeAndEvolve {
                strategy_key_hash,
                predicted_apy_bps: 830,
                realized_apy_bps: 700, // 130 bps abs error
                new_regime_code: 0,
                new_weights_bps: evolved_weights_2,
                new_policy_hash: sample_hash(66),
            }
            .pack();
            process_instruction(&pid, &[auth_info, state_info], &ix).unwrap();
        }
        let state = IntelEngineState::unpack(&state_data).unwrap();
        assert_eq!(state.policy_epoch, 2);
        assert_eq!(state.observations_count, 2);
        assert_eq!(state.mae_bps, 50);
        assert_eq!(compute_ema_mae_bps(30, 1, 830, 700).unwrap(), 50);

        // 4. Permissionless AssertStrategyGuard passes at slot 1_000_110 (age = 100 <= 100)
        setup_slot(1_000_110);
        {
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                false,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let strat_info = AccountInfo::new(
                &strategy_pda,
                false,
                false,
                &mut strat_lamports,
                &mut strat_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::AssertStrategyGuard {
                max_staleness_slots: 100,
                min_apy_bps: 700,
                max_risk_tier: 1,
            }
            .pack();
            process_instruction(&pid, &[state_info, strat_info], &ix).unwrap();
        }

        // Stale snapshot (slot 1_000_111 => age 101 > 100) rejects!
        setup_slot(1_000_111);
        {
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                false,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let strat_info = AccountInfo::new(
                &strategy_pda,
                false,
                false,
                &mut strat_lamports,
                &mut strat_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::AssertStrategyGuard {
                max_staleness_slots: 100,
                min_apy_bps: 700,
                max_risk_tier: 1,
            }
            .pack();
            let err = process_instruction(&pid, &[state_info, strat_info], &ix).unwrap_err();
            assert_eq!(err, ProgramError::from(IntelError::StaleStrategySnapshot));
        }

        // APY below min rejects!
        setup_slot(1_000_050);
        {
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                false,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let strat_info = AccountInfo::new(
                &strategy_pda,
                false,
                false,
                &mut strat_lamports,
                &mut strat_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::AssertStrategyGuard {
                max_staleness_slots: 100,
                min_apy_bps: 737, // strategy has 736
                max_risk_tier: 2,
            }
            .pack();
            let err = process_instruction(&pid, &[state_info, strat_info], &ix).unwrap_err();
            assert_eq!(err, ProgramError::from(IntelError::ApyBelowMinimum));
        }

        // Risk tier above max rejects!
        {
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                false,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let strat_info = AccountInfo::new(
                &strategy_pda,
                false,
                false,
                &mut strat_lamports,
                &mut strat_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::AssertStrategyGuard {
                max_staleness_slots: 100,
                min_apy_bps: 500,
                max_risk_tier: 0, // strategy has 1
            }
            .pack();
            let err = process_instruction(&pid, &[state_info, strat_info], &ix).unwrap_err();
            assert_eq!(err, ProgramError::from(IntelError::RiskTierExceedsMaximum));
        }
    }

    #[test]
    fn test_zero_fee_invariant_rejects_nonzero_fee() {
        setup_slot(500);
        let pid = program_id();
        let authority = Pubkey::new_from_array(sample_hash(70));
        let (state_pda, _) = IntelEngineState::derive_pda(&authority, &pid);
        let system_owner = solana_program::system_program::ID;
        let mut auth_lamports = 10_000_000;
        let mut state_lamports = 2_000_000;
        let mut auth_data = vec![];
        let mut state_data = vec![0u8; IntelEngineState::LEN];

        let auth_info = AccountInfo::new(
            &authority,
            true,
            true,
            &mut auth_lamports,
            &mut auth_data,
            &system_owner,
            false,
            0,
        );
        let state_info = AccountInfo::new(
            &state_pda,
            false,
            true,
            &mut state_lamports,
            &mut state_data,
            &pid,
            false,
            0,
        );
        let ix = IntelInstruction::InitializeEngine {
            initial_regime_code: 0,
            initial_weights_bps: DEFAULT_WEIGHTS_BPS,
            initial_policy_hash: sample_hash(71),
            protocol_fee_bps: 1, // non-zero MUST fail!
        }
        .pack();

        let err = process_instruction(&pid, &[auth_info, state_info], &ix).unwrap_err();
        assert_eq!(err, ProgramError::from(IntelError::NonZeroProtocolFee));

        // Even if corrupted account bytes had non-zero fee_bps, AssertStrategyGuard rejects!
        let mut good_state = IntelEngineState {
            version: STATE_VERSION,
            authority: authority.to_bytes(),
            policy_epoch: 0,
            regime_code: 0,
            weights_bps: DEFAULT_WEIGHTS_BPS,
            observations_count: 0,
            mae_bps: 0,
            policy_hash: sample_hash(71),
            last_updated_slot: 500,
            protocol_fee_bps: 0,
            bump: 255,
        };
        good_state.pack(&mut state_data).unwrap();
        // Manually corrupt protocol_fee_bps byte offset 116..118 to 10 bps
        state_data[116..118].copy_from_slice(&10u16.to_le_bytes());

        let strategy_key_hash = sample_hash(72);
        let (strategy_pda, bump) =
            StrategyRecord::derive_pda(&state_pda, &strategy_key_hash, &pid);
        let mut strat_lamports = 2_000_000;
        let mut strat_data = vec![0u8; StrategyRecord::LEN];
        StrategyRecord {
            strategy_key_hash,
            output_mint: sample_hash(73),
            apr_bps: 500,
            apy_bps: 500,
            compounding_periods: 1,
            tvl_usd_k: 10_000,
            risk_tier: 1,
            regime_mask: 0x0F,
            score_bps: 7_000,
            one_click_enabled: true,
            updated_slot: 500,
            bump,
        }
        .pack(&mut strat_data)
        .unwrap();

        let state_info = AccountInfo::new(
            &state_pda,
            false,
            false,
            &mut state_lamports,
            &mut state_data,
            &pid,
            false,
            0,
        );
        let strat_info = AccountInfo::new(
            &strategy_pda,
            false,
            false,
            &mut strat_lamports,
            &mut strat_data,
            &pid,
            false,
            0,
        );
        let guard_ix = IntelInstruction::AssertStrategyGuard {
            max_staleness_slots: 100,
            min_apy_bps: 100,
            max_risk_tier: 3,
        }
        .pack();
        let err = process_instruction(&pid, &[state_info, strat_info], &guard_ix).unwrap_err();
        assert_eq!(err, ProgramError::from(IntelError::NonZeroProtocolFee));
        // Silence unused mut warning if compiler complains
        good_state.protocol_fee_bps = 1;
        assert_eq!(
            good_state.pack(&mut state_data),
            Err(IntelError::NonZeroProtocolFee)
        );
    }

    #[test]
    fn test_weight_shift_cap_bounds_and_unauthorized_signer_rejected() {
        setup_slot(2_000);
        let pid = program_id();
        let authority = Pubkey::new_from_array(sample_hash(80));
        let attacker = Pubkey::new_from_array(sample_hash(81));
        let (state_pda, _) = IntelEngineState::derive_pda(&authority, &pid);
        let system_owner = solana_program::system_program::ID;

        let mut auth_lamports = 10_000_000;
        let mut attacker_lamports = 10_000_000;
        let mut state_lamports = 2_000_000;
        let mut auth_data = vec![];
        let mut attacker_data = vec![];
        let mut state_data = vec![0u8; IntelEngineState::LEN];

        // Initialize engine
        {
            let auth_info = AccountInfo::new(
                &authority,
                true,
                true,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::InitializeEngine {
                initial_regime_code: 0,
                initial_weights_bps: DEFAULT_WEIGHTS_BPS,
                initial_policy_hash: sample_hash(82),
                protocol_fee_bps: 0,
            }
            .pack();
            process_instruction(&pid, &[auth_info, state_info], &ix).unwrap();
        }

        // 1. Non-signer authority rejected
        {
            let auth_info = AccountInfo::new(
                &authority,
                false, // NOT a signer!
                false,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::RecordOutcomeAndEvolve {
                strategy_key_hash: sample_hash(83),
                predicted_apy_bps: 700,
                realized_apy_bps: 700,
                new_regime_code: 1,
                new_weights_bps: DEFAULT_WEIGHTS_BPS,
                new_policy_hash: sample_hash(84),
            }
            .pack();
            let err = process_instruction(&pid, &[auth_info, state_info], &ix).unwrap_err();
            assert_eq!(err, ProgramError::from(IntelError::MissingRequiredSignature));
        }

        // 2. Wrong signer (attacker) rejected
        {
            let attacker_info = AccountInfo::new(
                &attacker,
                true,
                false,
                &mut attacker_lamports,
                &mut attacker_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::RecordOutcomeAndEvolve {
                strategy_key_hash: sample_hash(83),
                predicted_apy_bps: 700,
                realized_apy_bps: 700,
                new_regime_code: 1,
                new_weights_bps: DEFAULT_WEIGHTS_BPS,
                new_policy_hash: sample_hash(84),
            }
            .pack();
            let err = process_instruction(&pid, &[attacker_info, state_info], &ix).unwrap_err();
            assert_eq!(err, ProgramError::from(IntelError::UnauthorizedAuthority));
        }

        // 3. Single-epoch weight shift of 501 bps (> MAX_WEIGHT_SHIFT_BPS = 500) rejected
        {
            let mut shifted = DEFAULT_WEIGHTS_BPS;
            shifted[0] += MAX_WEIGHT_SHIFT_BPS + 1; // +501
            shifted[1] -= MAX_WEIGHT_SHIFT_BPS + 1; // -501
            let auth_info = AccountInfo::new(
                &authority,
                true,
                false,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::RecordOutcomeAndEvolve {
                strategy_key_hash: sample_hash(83),
                predicted_apy_bps: 700,
                realized_apy_bps: 700,
                new_regime_code: 1,
                new_weights_bps: shifted,
                new_policy_hash: sample_hash(84),
            }
            .pack();
            let err = process_instruction(&pid, &[auth_info, state_info], &ix).unwrap_err();
            assert_eq!(err, ProgramError::from(IntelError::WeightShiftExceedsCap));
        }

        // 4. Weight below MIN_WEIGHT_BPS or above MAX_WEIGHT_BPS rejected
        {
            let bad_low = [
                2200 + (800 - (MIN_WEIGHT_BPS - 1)),
                1500,
                1200,
                1200,
                1100,
                MIN_WEIGHT_BPS - 1,
                800,
                1200,
            ];
            let auth_info = AccountInfo::new(
                &authority,
                true,
                false,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::RecordOutcomeAndEvolve {
                strategy_key_hash: sample_hash(83),
                predicted_apy_bps: 700,
                realized_apy_bps: 700,
                new_regime_code: 1,
                new_weights_bps: bad_low,
                new_policy_hash: sample_hash(84),
            }
            .pack();
            let err = process_instruction(&pid, &[auth_info, state_info], &ix).unwrap_err();
            assert_eq!(err, ProgramError::from(IntelError::WeightOutOfBounds));

            let bad_high = [MAX_WEIGHT_BPS + 1, 1000, 1000, 1000, 1000, 800, 800, 899];
            let auth_info2 = AccountInfo::new(
                &authority,
                true,
                false,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info2 = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let ix2 = IntelInstruction::RecordOutcomeAndEvolve {
                strategy_key_hash: sample_hash(83),
                predicted_apy_bps: 700,
                realized_apy_bps: 700,
                new_regime_code: 1,
                new_weights_bps: bad_high,
                new_policy_hash: sample_hash(84),
            }
            .pack();
            let err2 = process_instruction(&pid, &[auth_info2, state_info2], &ix2).unwrap_err();
            assert_eq!(err2, ProgramError::from(IntelError::WeightOutOfBounds));
        }

        // 5. Exact MAX_WEIGHT_SHIFT_BPS (500 bps) succeeds!
        {
            let mut shifted_ok = DEFAULT_WEIGHTS_BPS;
            shifted_ok[0] += MAX_WEIGHT_SHIFT_BPS;
            shifted_ok[1] -= MAX_WEIGHT_SHIFT_BPS;
            let auth_info = AccountInfo::new(
                &authority,
                true,
                false,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::RecordOutcomeAndEvolve {
                strategy_key_hash: sample_hash(83),
                predicted_apy_bps: 700,
                realized_apy_bps: 700,
                new_regime_code: 1,
                new_weights_bps: shifted_ok,
                new_policy_hash: sample_hash(85),
            }
            .pack();
            process_instruction(&pid, &[auth_info, state_info], &ix).unwrap();
        }
    }

    #[test]
    fn test_publish_rejects_bad_apy_and_guard_rejects_one_click_disabled_or_wrong_pda() {
        setup_slot(5_000);
        let pid = program_id();
        let authority = Pubkey::new_from_array(sample_hash(90));
        let (state_pda, _) = IntelEngineState::derive_pda(&authority, &pid);
        let strat_key = sample_hash(91);
        let (strat_pda, _) = StrategyRecord::derive_pda(&state_pda, &strat_key, &pid);
        let system_owner = solana_program::system_program::ID;

        let mut auth_lamports = 10_000_000;
        let mut state_lamports = 2_000_000;
        let mut strat_lamports = 2_000_000;
        let mut auth_data = vec![];
        let mut state_data = vec![0u8; IntelEngineState::LEN];
        let mut strat_data = vec![0u8; StrategyRecord::LEN];

        // Init state
        {
            let auth_info = AccountInfo::new(
                &authority,
                true,
                true,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::InitializeEngine {
                initial_regime_code: 0,
                initial_weights_bps: DEFAULT_WEIGHTS_BPS,
                initial_policy_hash: sample_hash(92),
                protocol_fee_bps: 0,
            }
            .pack();
            process_instruction(&pid, &[auth_info, state_info], &ix).unwrap();
        }

        // Conflated APR/APY rejected on PublishStrategySnapshot
        {
            let auth_info = AccountInfo::new(
                &authority,
                true,
                true,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                false,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let strat_info = AccountInfo::new(
                &strat_pda,
                false,
                true,
                &mut strat_lamports,
                &mut strat_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::PublishStrategySnapshot {
                strategy_key_hash: strat_key,
                output_mint: sample_hash(93),
                apr_bps: 1500,
                apy_bps: 1500, // conflated! continuous 15% APR => 1618 bps APY
                compounding_periods: 0,
                tvl_usd_k: 50_000,
                risk_tier: 1,
                regime_mask: 0x0F,
                score_bps: 8_000,
                one_click_enabled: true,
            }
            .pack();
            let err = process_instruction(&pid, &[auth_info, state_info, strat_info], &ix)
                .unwrap_err();
            assert_eq!(err, ProgramError::from(IntelError::AprApyInconsistent));
        }

        // Publish with one_click_enabled = false succeeds, then AssertStrategyGuard rejects!
        {
            let auth_info = AccountInfo::new(
                &authority,
                true,
                true,
                &mut auth_lamports,
                &mut auth_data,
                &system_owner,
                false,
                0,
            );
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                false,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let strat_info = AccountInfo::new(
                &strat_pda,
                false,
                true,
                &mut strat_lamports,
                &mut strat_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::PublishStrategySnapshot {
                strategy_key_hash: strat_key,
                output_mint: sample_hash(93),
                apr_bps: 1500,
                apy_bps: 1618, // exact continuous APY for 15% APR
                compounding_periods: 0,
                tvl_usd_k: 50_000,
                risk_tier: 1,
                regime_mask: 0x0F,
                score_bps: 8_000,
                one_click_enabled: false,
            }
            .pack();
            process_instruction(&pid, &[auth_info, state_info, strat_info], &ix).unwrap();
        }

        // Guard rejects one_click_enabled == false
        {
            let state_info = AccountInfo::new(
                &state_pda,
                false,
                false,
                &mut state_lamports,
                &mut state_data,
                &pid,
                false,
                0,
            );
            let strat_info = AccountInfo::new(
                &strat_pda,
                false,
                false,
                &mut strat_lamports,
                &mut strat_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::AssertStrategyGuard {
                max_staleness_slots: 100,
                min_apy_bps: 1000,
                max_risk_tier: 2,
            }
            .pack();
            let err = process_instruction(&pid, &[state_info, strat_info], &ix).unwrap_err();
            assert_eq!(err, ProgramError::from(IntelError::OneClickDisabled));
        }

        // Passing a StrategyRecord under a different state PDA rejects with InvalidPda!
        {
            let other_authority = Pubkey::new_from_array(sample_hash(99));
            let (other_state_pda, other_bump) =
                IntelEngineState::derive_pda(&other_authority, &pid);
            let mut other_state_lamports = 2_000_000;
            let mut other_state_data = vec![0u8; IntelEngineState::LEN];
            IntelEngineState {
                version: STATE_VERSION,
                authority: other_authority.to_bytes(),
                policy_epoch: 0,
                regime_code: 0,
                weights_bps: DEFAULT_WEIGHTS_BPS,
                observations_count: 0,
                mae_bps: 0,
                policy_hash: sample_hash(98),
                last_updated_slot: 5_000,
                protocol_fee_bps: 0,
                bump: other_bump,
            }
            .pack(&mut other_state_data)
            .unwrap();

            let other_state_info = AccountInfo::new(
                &other_state_pda,
                false,
                false,
                &mut other_state_lamports,
                &mut other_state_data,
                &pid,
                false,
                0,
            );
            let strat_info = AccountInfo::new(
                &strat_pda,
                false,
                false,
                &mut strat_lamports,
                &mut strat_data,
                &pid,
                false,
                0,
            );
            let ix = IntelInstruction::AssertStrategyGuard {
                max_staleness_slots: 100,
                min_apy_bps: 1000,
                max_risk_tier: 2,
            }
            .pack();
            let err =
                process_instruction(&pid, &[other_state_info, strat_info], &ix).unwrap_err();
            assert_eq!(err, ProgramError::from(IntelError::InvalidPda));
        }
    }

    #[test]
    fn test_pda_derivation_matches_typescript_vectors() {
        use std::str::FromStr;

        // Canonical undeployed deterministic program ID from src/solana/intel-program.ts
        let pid = Pubkey::from_str("AFhaHc2A1J5FQQWXJe933xSn3hqp225LG6dACxihq1iu").unwrap();
        let authority = Pubkey::new_from_array([0x11u8; 32]);
        let (state_pda, state_bump) = IntelEngineState::derive_pda(&authority, &pid);
        assert_eq!(
            state_pda.to_string(),
            "ASGDMLxJw29xaJA8bPmcS8gpZMrwvagBKeYkyQnjnnA5"
        );
        assert_eq!(state_bump, 255);

        // SHA-256("jupsol")
        let jupsol_hash = solana_program::hash::hash(b"jupsol").to_bytes();
        let (strat_pda, strat_bump) =
            StrategyRecord::derive_pda(&state_pda, &jupsol_hash, &pid);
        assert_eq!(
            strat_pda.to_string(),
            "FHXE1KLPeW1nympGAEAf7WW23uN8hWGomNevC4jSxwpH"
        );
        assert_eq!(strat_bump, 254);
    }

    #[test]
    fn test_pda_allocation_immune_to_dust_griefing() {
        setup_slot(9_000);
        let pid = program_id();
        let authority = Pubkey::new_from_array(sample_hash(120));
        let (state_pda, bump) = IntelEngineState::derive_pda(&authority, &pid);
        #[allow(deprecated)]
        let sys_id = solana_program::system_program::ID;
        let required_rent = Rent::default().minimum_balance(IntelEngineState::LEN);
        let seeds: [&[u8]; 3] = [INTEL_STATE_SEED, authority.as_ref(), &[bump]];

        // Case 1: 0 lamports -> single CreateAccount CPI (bincode discriminant 0)
        {
            RECORDED_CPIS.with(|r| r.borrow_mut().clear());
            let mut auth_lamports = 10_000_000;
            let mut pda_lamports = 0;
            let mut sys_lamports = 1;
            let mut auth_data = vec![];
            let mut pda_data = vec![];
            let mut sys_data = vec![];

            let payer = AccountInfo::new(
                &authority,
                true,
                true,
                &mut auth_lamports,
                &mut auth_data,
                &sys_id,
                false,
                0,
            );
            let target = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut pda_lamports,
                &mut pda_data,
                &sys_id,
                false,
                0,
            );
            let sys_prog = AccountInfo::new(
                &sys_id,
                false,
                false,
                &mut sys_lamports,
                &mut sys_data,
                &sys_id,
                true,
                0,
            );

            ensure_pda_allocated(
                &payer,
                &target,
                Some(&sys_prog),
                &pid,
                IntelEngineState::LEN,
                &seeds,
            )
            .unwrap();

            RECORDED_CPIS.with(|r| {
                let cpis = r.borrow();
                assert_eq!(cpis.len(), 1, "0-lamport path must emit 1 CreateAccount CPI");
                assert_eq!(cpis[0].0, sys_id);
                assert_eq!(u32::from_le_bytes(cpis[0].1[0..4].try_into().unwrap()), 0);
                assert_eq!(
                    u64::from_le_bytes(cpis[0].1[4..12].try_into().unwrap()),
                    required_rent
                );
                assert_eq!(cpis[0].2, 1, "CreateAccount must sign with PDA seeds");
            });
        }

        // Case 2: 1-lamport dust-griefed PDA -> Transfer(rent - 1) + Allocate(LEN) + Assign(pid)
        {
            RECORDED_CPIS.with(|r| r.borrow_mut().clear());
            let mut auth_lamports = 10_000_000;
            let mut pda_lamports = 1; // front-run dust griefing!
            let mut sys_lamports = 1;
            let mut auth_data = vec![];
            let mut pda_data = vec![];
            let mut sys_data = vec![];

            let payer = AccountInfo::new(
                &authority,
                true,
                true,
                &mut auth_lamports,
                &mut auth_data,
                &sys_id,
                false,
                0,
            );
            let target = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut pda_lamports,
                &mut pda_data,
                &sys_id,
                false,
                0,
            );
            let sys_prog = AccountInfo::new(
                &sys_id,
                false,
                false,
                &mut sys_lamports,
                &mut sys_data,
                &sys_id,
                true,
                0,
            );

            ensure_pda_allocated(
                &payer,
                &target,
                Some(&sys_prog),
                &pid,
                IntelEngineState::LEN,
                &seeds,
            )
            .unwrap();

            RECORDED_CPIS.with(|r| {
                let cpis = r.borrow();
                assert_eq!(
                    cpis.len(),
                    3,
                    "1-lamport dust path must emit Transfer + Allocate + Assign"
                );
                // 1) Transfer (tag = 2), deficit = required_rent - 1
                assert_eq!(u32::from_le_bytes(cpis[0].1[0..4].try_into().unwrap()), 2);
                assert_eq!(
                    u64::from_le_bytes(cpis[0].1[4..12].try_into().unwrap()),
                    required_rent - 1
                );
                // 2) Allocate (tag = 8), space = IntelEngineState::LEN, signed with PDA seeds
                assert_eq!(u32::from_le_bytes(cpis[1].1[0..4].try_into().unwrap()), 8);
                assert_eq!(
                    u64::from_le_bytes(cpis[1].1[4..12].try_into().unwrap()),
                    IntelEngineState::LEN as u64
                );
                assert_eq!(cpis[1].2, 1);
                // 3) Assign (tag = 1), owner = pid, signed with PDA seeds
                assert_eq!(u32::from_le_bytes(cpis[2].1[0..4].try_into().unwrap()), 1);
                assert_eq!(&cpis[2].1[4..36], pid.as_ref());
                assert_eq!(cpis[2].2, 1);
            });
        }

        // Case 3: Pre-funded >= required_rent -> skips Transfer, emits only Allocate + Assign
        {
            RECORDED_CPIS.with(|r| r.borrow_mut().clear());
            let mut auth_lamports = 10_000_000;
            let mut pda_lamports = required_rent + 500;
            let mut sys_lamports = 1;
            let mut auth_data = vec![];
            let mut pda_data = vec![];
            let mut sys_data = vec![];

            let payer = AccountInfo::new(
                &authority,
                true,
                true,
                &mut auth_lamports,
                &mut auth_data,
                &sys_id,
                false,
                0,
            );
            let target = AccountInfo::new(
                &state_pda,
                false,
                true,
                &mut pda_lamports,
                &mut pda_data,
                &sys_id,
                false,
                0,
            );
            let sys_prog = AccountInfo::new(
                &sys_id,
                false,
                false,
                &mut sys_lamports,
                &mut sys_data,
                &sys_id,
                true,
                0,
            );

            ensure_pda_allocated(
                &payer,
                &target,
                Some(&sys_prog),
                &pid,
                IntelEngineState::LEN,
                &seeds,
            )
            .unwrap();

            RECORDED_CPIS.with(|r| {
                let cpis = r.borrow();
                assert_eq!(
                    cpis.len(),
                    2,
                    "pre-funded >= rent path must skip Transfer and emit Allocate + Assign"
                );
                assert_eq!(u32::from_le_bytes(cpis[0].1[0..4].try_into().unwrap()), 8);
                assert_eq!(u32::from_le_bytes(cpis[1].1[0..4].try_into().unwrap()), 1);
            });
        }
    }
}
