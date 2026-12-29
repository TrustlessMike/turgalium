//! Turgalium Zero-Fee AI-Curated Vault Program (Solana)
//!
//! Combines the proven on-chain architecture of:
//!   - **Kamino Vaults (`kvault`)**: Multi-strategy `VaultAllocation[]` slots with target weights
//!     summing to `10_000` bps, per-strategy `allocation_cap`, segregated `vault_admin` vs
//!     `allocation_admin` curator permissions, and permissionless `InvestCrank` rebalancing.
//!   - **Jupiter Lend Earn (`fToken` / Fluid Liquidity Layer)**: Accruing share exchange price
//!     (`exchange_price_e12`, strictly non-decreasing on yield accrual), ERC-4626 virtual-offset
//!     first-depositor inflation protection, and Automated Withdrawal Smoothing Limit
//!     (`base_withdrawal_limit`, `expand_percent_bps`, `expand_duration_secs`).
//!   - **Turgalium Zero-Fee & Intelligence Guarantees**:
//!     - `PERFORMANCE_FEE_BPS = 0` and `MANAGEMENT_FEE_BPS = 0` hardcoded on-chain.
//!     - Direct binding to `TurgaliumIntel` `regime_code` + SHA-256 `intel_policy_hash`.
//!     - Anti-whiplash per-rebalance weight shift cap (`<= 1_500` bps) and minimum liquid buffer
//!       (`>= 500` bps) so instant withdrawals stay funded.

#![allow(unexpected_cfgs)]

use solana_program::{
    account_info::{next_account_info, AccountInfo},
    clock::Clock,
    entrypoint::ProgramResult,
    msg,
    program::invoke_signed,
    program_error::ProgramError,
    pubkey::Pubkey,
    rent::Rent,
    sysvar::Sysvar,
};
use solana_system_interface::instruction as system_instruction;

#[cfg(not(feature = "no-entrypoint"))]
solana_program::entrypoint!(process_instruction);

// =============================================================================
// Constants & Hard Invariants
// =============================================================================

pub const VAULT_STATE_DISCRIMINATOR: [u8; 8] = *b"TRGVLTST";
pub const USER_POSITION_DISCRIMINATOR: [u8; 8] = *b"TRGVLTP0";
pub const VAULT_SEED_PREFIX: &[u8] = b"tg_vault";
pub const POSITION_SEED_PREFIX: &[u8] = b"tg_pos";

pub const VAULT_VERSION: u8 = 1;
pub const MAX_ALLOCATIONS: usize = 6;
pub const BPS_DENOMINATOR: u16 = 10_000;

/// Hard zero-fee invariants: Turgalium charges 0% performance fee & 0% management fee.
pub const PERFORMANCE_FEE_BPS: u16 = 0;
pub const MANAGEMENT_FEE_BPS: u16 = 0;

/// Minimum liquid buffer kept idle for instant withdrawals (5.00% = 500 bps).
pub const MIN_LIQUID_BUFFER_FLOOR_BPS: u16 = 500;
/// Maximum liquid buffer cap (50.00% = 5_000 bps).
pub const MAX_LIQUID_BUFFER_CEIL_BPS: u16 = 5_000;
/// Max single-rebalance shift per allocation slot (15.00% = 1_500 bps) to prevent whiplash.
pub const MAX_ALLOCATION_SHIFT_BPS: u16 = 1_500;
/// Exchange price fixed-point scale (1.000000000000 = 1e12).
pub const EXCHANGE_PRICE_SCALE: u128 = 1_000_000_000_000;
/// Virtual offsets (ERC-4626 inflation-attack shield).
pub const VIRTUAL_OFFSET_ASSETS: u128 = 1_000;
pub const VIRTUAL_OFFSET_SHARES: u128 = 1_000;
/// Hard APY cap on any allocation slot (250.00% = 25_000 bps).
pub const MAX_SLOT_APY_BPS: u32 = 25_000;
/// Valid regime code range: 0..=3 (matches TurgaliumIntel).
pub const MAX_REGIME_CODE: u8 = 3;

/// Fixed deterministic allocation slot size (66 bytes).
pub const ALLOCATION_SLOT_LEN: usize = 66;
/// Fixed deterministic VaultState size (273 + 6 * 66 = 669 bytes).
pub const VAULT_STATE_LEN: usize = 273 + MAX_ALLOCATIONS * ALLOCATION_SLOT_LEN;
/// Fixed deterministic UserVaultPosition size (96 bytes).
pub const USER_POSITION_LEN: usize = 96;

// =============================================================================
// Custom Program Errors
// =============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum VaultError {
    InvalidInstructionData = 7000,
    InvalidDiscriminator = 7001,
    InvalidPda = 7002,
    Unauthorized = 7003,
    VaultPaused = 7004,
    NonZeroFeeForbidden = 7005,
    InvalidBufferBps = 7006,
    InvalidSmoothingConfig = 7007,
    InvalidAllocationSum = 7008,
    AllocationShiftTooLarge = 7009,
    AllocationCapExceeded = 7010,
    InvalidApyCap = 7011,
    InvalidRegimeCode = 7012,
    ZeroAmount = 7013,
    ZeroShares = 7014,
    InsufficientShares = 7015,
    InsufficientLiquidity = 7016,
    WithdrawalSmoothingExceeded = 7017,
    MathOverflow = 7018,
    AlreadyInitialized = 7019,
    InvalidAccountOwner = 7020,
}

impl From<VaultError> for ProgramError {
    fn from(e: VaultError) -> Self {
        ProgramError::Custom(e as u32)
    }
}

// =============================================================================
// On-Chain Account State
// =============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct VaultAllocationSlot {
    pub strategy_key_hash: [u8; 32],
    pub target_weight_bps: u16,
    pub allocation_cap: u64,
    pub invested_amount: u64,
    pub apr_bps: u32,
    pub apy_bps: u32,
    pub last_invest_slot: u64,
}

impl VaultAllocationSlot {
    pub fn pack_into(&self, dst: &mut [u8]) {
        dst[0..32].copy_from_slice(&self.strategy_key_hash);
        dst[32..34].copy_from_slice(&self.target_weight_bps.to_le_bytes());
        dst[34..42].copy_from_slice(&self.allocation_cap.to_le_bytes());
        dst[42..50].copy_from_slice(&self.invested_amount.to_le_bytes());
        dst[50..54].copy_from_slice(&self.apr_bps.to_le_bytes());
        dst[54..58].copy_from_slice(&self.apy_bps.to_le_bytes());
        dst[58..66].copy_from_slice(&self.last_invest_slot.to_le_bytes());
    }

    pub fn unpack_from(src: &[u8]) -> Result<Self, ProgramError> {
        if src.len() < ALLOCATION_SLOT_LEN {
            return Err(ProgramError::InvalidAccountData);
        }
        let mut strategy_key_hash = [0u8; 32];
        strategy_key_hash.copy_from_slice(&src[0..32]);
        Ok(Self {
            strategy_key_hash,
            target_weight_bps: u16::from_le_bytes(src[32..34].try_into().unwrap()),
            allocation_cap: u64::from_le_bytes(src[34..42].try_into().unwrap()),
            invested_amount: u64::from_le_bytes(src[42..50].try_into().unwrap()),
            apr_bps: u32::from_le_bytes(src[50..54].try_into().unwrap()),
            apy_bps: u32::from_le_bytes(src[54..58].try_into().unwrap()),
            last_invest_slot: u64::from_le_bytes(src[58..66].try_into().unwrap()),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TurgaliumVaultState {
    pub version: u8,
    pub bump: u8,
    pub paused: bool,
    pub regime_code: u8,
    pub vault_id: u64,
    pub vault_admin: Pubkey,
    pub allocation_admin: Pubkey,
    pub base_mint: Pubkey,
    pub shares_mint: Pubkey,
    pub total_assets: u64,
    pub idle_assets: u64,
    pub invested_assets: u64,
    pub shares_issued: u64,
    pub exchange_price_e12: u64,
    pub min_liquid_buffer_bps: u16,
    pub performance_fee_bps: u16,
    pub management_fee_bps: u16,
    pub withdrawal_limit_base: u64,
    pub expand_percent_bps: u16,
    pub expand_duration_secs: u32,
    pub last_withdrawal_ts: i64,
    pub current_withdrawable: u64,
    pub rebalance_epoch: u64,
    pub intel_policy_hash: [u8; 32],
    pub cumulative_yield_assets: u64,
    pub active_allocations: u8,
    pub allocations: [VaultAllocationSlot; MAX_ALLOCATIONS],
}

impl TurgaliumVaultState {
    pub fn pack(&self, dst: &mut [u8]) -> Result<(), ProgramError> {
        if dst.len() < VAULT_STATE_LEN {
            return Err(ProgramError::AccountDataTooSmall);
        }
        let mut o = 0usize;
        dst[o..o + 8].copy_from_slice(&VAULT_STATE_DISCRIMINATOR); o += 8;
        dst[o] = self.version; o += 1;
        dst[o] = self.bump; o += 1;
        dst[o] = if self.paused { 1 } else { 0 }; o += 1;
        dst[o] = self.regime_code; o += 1;
        dst[o..o + 8].copy_from_slice(&self.vault_id.to_le_bytes()); o += 8;
        dst[o..o + 32].copy_from_slice(self.vault_admin.as_ref()); o += 32;
        dst[o..o + 32].copy_from_slice(self.allocation_admin.as_ref()); o += 32;
        dst[o..o + 32].copy_from_slice(self.base_mint.as_ref()); o += 32;
        dst[o..o + 32].copy_from_slice(self.shares_mint.as_ref()); o += 32;
        dst[o..o + 8].copy_from_slice(&self.total_assets.to_le_bytes()); o += 8;
        dst[o..o + 8].copy_from_slice(&self.idle_assets.to_le_bytes()); o += 8;
        dst[o..o + 8].copy_from_slice(&self.invested_assets.to_le_bytes()); o += 8;
        dst[o..o + 8].copy_from_slice(&self.shares_issued.to_le_bytes()); o += 8;
        dst[o..o + 8].copy_from_slice(&self.exchange_price_e12.to_le_bytes()); o += 8;
        dst[o..o + 2].copy_from_slice(&self.min_liquid_buffer_bps.to_le_bytes()); o += 2;
        dst[o..o + 2].copy_from_slice(&self.performance_fee_bps.to_le_bytes()); o += 2;
        dst[o..o + 2].copy_from_slice(&self.management_fee_bps.to_le_bytes()); o += 2;
        dst[o..o + 8].copy_from_slice(&self.withdrawal_limit_base.to_le_bytes()); o += 8;
        dst[o..o + 2].copy_from_slice(&self.expand_percent_bps.to_le_bytes()); o += 2;
        dst[o..o + 4].copy_from_slice(&self.expand_duration_secs.to_le_bytes()); o += 4;
        dst[o..o + 8].copy_from_slice(&self.last_withdrawal_ts.to_le_bytes()); o += 8;
        dst[o..o + 8].copy_from_slice(&self.current_withdrawable.to_le_bytes()); o += 8;
        dst[o..o + 8].copy_from_slice(&self.rebalance_epoch.to_le_bytes()); o += 8;
        dst[o..o + 32].copy_from_slice(&self.intel_policy_hash); o += 32;
        dst[o..o + 8].copy_from_slice(&self.cumulative_yield_assets.to_le_bytes()); o += 8;
        dst[o] = self.active_allocations; o += 1;
        debug_assert_eq!(o, 273);
        for slot in &self.allocations {
            slot.pack_into(&mut dst[o..o + ALLOCATION_SLOT_LEN]);
            o += ALLOCATION_SLOT_LEN;
        }
        debug_assert_eq!(o, VAULT_STATE_LEN);
        Ok(())
    }

    pub fn unpack(src: &[u8]) -> Result<Self, ProgramError> {
        if src.len() < VAULT_STATE_LEN {
            return Err(ProgramError::InvalidAccountData);
        }
        if src[0..8] != VAULT_STATE_DISCRIMINATOR {
            return Err(VaultError::InvalidDiscriminator.into());
        }
        let mut o = 8usize;
        let version = src[o]; o += 1;
        let bump = src[o]; o += 1;
        let paused = src[o] != 0; o += 1;
        let regime_code = src[o]; o += 1;
        let vault_id = u64::from_le_bytes(src[o..o + 8].try_into().unwrap()); o += 8;
        let vault_admin = Pubkey::new_from_array(src[o..o + 32].try_into().unwrap()); o += 32;
        let allocation_admin = Pubkey::new_from_array(src[o..o + 32].try_into().unwrap()); o += 32;
        let base_mint = Pubkey::new_from_array(src[o..o + 32].try_into().unwrap()); o += 32;
        let shares_mint = Pubkey::new_from_array(src[o..o + 32].try_into().unwrap()); o += 32;
        let total_assets = u64::from_le_bytes(src[o..o + 8].try_into().unwrap()); o += 8;
        let idle_assets = u64::from_le_bytes(src[o..o + 8].try_into().unwrap()); o += 8;
        let invested_assets = u64::from_le_bytes(src[o..o + 8].try_into().unwrap()); o += 8;
        let shares_issued = u64::from_le_bytes(src[o..o + 8].try_into().unwrap()); o += 8;
        let exchange_price_e12 = u64::from_le_bytes(src[o..o + 8].try_into().unwrap()); o += 8;
        let min_liquid_buffer_bps = u16::from_le_bytes(src[o..o + 2].try_into().unwrap()); o += 2;
        let performance_fee_bps = u16::from_le_bytes(src[o..o + 2].try_into().unwrap()); o += 2;
        let management_fee_bps = u16::from_le_bytes(src[o..o + 2].try_into().unwrap()); o += 2;
        let withdrawal_limit_base = u64::from_le_bytes(src[o..o + 8].try_into().unwrap()); o += 8;
        let expand_percent_bps = u16::from_le_bytes(src[o..o + 2].try_into().unwrap()); o += 2;
        let expand_duration_secs = u32::from_le_bytes(src[o..o + 4].try_into().unwrap()); o += 4;
        let last_withdrawal_ts = i64::from_le_bytes(src[o..o + 8].try_into().unwrap()); o += 8;
        let current_withdrawable = u64::from_le_bytes(src[o..o + 8].try_into().unwrap()); o += 8;
        let rebalance_epoch = u64::from_le_bytes(src[o..o + 8].try_into().unwrap()); o += 8;
        let mut intel_policy_hash = [0u8; 32];
        intel_policy_hash.copy_from_slice(&src[o..o + 32]); o += 32;
        let cumulative_yield_assets = u64::from_le_bytes(src[o..o + 8].try_into().unwrap()); o += 8;
        let active_allocations = src[o]; o += 1;
        let mut allocations = [VaultAllocationSlot::default(); MAX_ALLOCATIONS];
        for slot in &mut allocations {
            *slot = VaultAllocationSlot::unpack_from(&src[o..o + ALLOCATION_SLOT_LEN])?;
            o += ALLOCATION_SLOT_LEN;
        }
        Ok(Self {
            version,
            bump,
            paused,
            regime_code,
            vault_id,
            vault_admin,
            allocation_admin,
            base_mint,
            shares_mint,
            total_assets,
            idle_assets,
            invested_assets,
            shares_issued,
            exchange_price_e12,
            min_liquid_buffer_bps,
            performance_fee_bps,
            management_fee_bps,
            withdrawal_limit_base,
            expand_percent_bps,
            expand_duration_secs,
            last_withdrawal_ts,
            current_withdrawable,
            rebalance_epoch,
            intel_policy_hash,
            cumulative_yield_assets,
            active_allocations,
            allocations,
        })
    }

    pub fn recompute_exchange_price(&mut self) -> Result<(), ProgramError> {
        let num = (self.total_assets as u128)
            .checked_add(VIRTUAL_OFFSET_ASSETS)
            .ok_or(VaultError::MathOverflow)?
            .checked_mul(EXCHANGE_PRICE_SCALE)
            .ok_or(VaultError::MathOverflow)?;
        let den = (self.shares_issued as u128)
            .checked_add(VIRTUAL_OFFSET_SHARES)
            .ok_or(VaultError::MathOverflow)?;
        let price = num / den;
        self.exchange_price_e12 = u64::try_from(price).map_err(|_| VaultError::MathOverflow)?;
        Ok(())
    }

    /// Jupiter Lend fToken Automated Withdrawal Smoothing Curve:
    /// Computes how many assets are instantaneously withdrawable at `now_ts`.
    pub fn compute_live_withdrawable(&self, now_ts: i64) -> Result<u64, ProgramError> {
        let max_cap = self.total_assets;
        if max_cap == 0 {
            return Ok(0);
        }
        let target_limit = core::cmp::max(
            self.withdrawal_limit_base,
            ((max_cap as u128) * (self.expand_percent_bps as u128) / (BPS_DENOMINATOR as u128)) as u64,
        )
        .min(max_cap);

        if self.expand_duration_secs == 0 || now_ts <= self.last_withdrawal_ts {
            return Ok(self.current_withdrawable.min(max_cap));
        }

        let elapsed = (now_ts - self.last_withdrawal_ts) as u128;
        let duration = self.expand_duration_secs as u128;
        if elapsed >= duration {
            return Ok(target_limit);
        }
        let cur = self.current_withdrawable.min(max_cap) as u128;
        if cur >= target_limit as u128 {
            return Ok(cur.min(max_cap as u128) as u64);
        }
        // True linear replenishment rate (target_limit / duration) immune to Zeno decay
        let replenish = ((target_limit as u128) * elapsed) / duration;
        Ok((cur + replenish).min(target_limit as u128) as u64)
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UserVaultPosition {
    pub bump: u8,
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub shares: u64,
    pub cost_basis_assets: u64,
    pub last_action_slot: u64,
}

impl UserVaultPosition {
    pub fn pack(&self, dst: &mut [u8]) -> Result<(), ProgramError> {
        if dst.len() < USER_POSITION_LEN {
            return Err(ProgramError::AccountDataTooSmall);
        }
        dst[0..8].copy_from_slice(&USER_POSITION_DISCRIMINATOR);
        dst[8] = self.bump;
        dst[9..41].copy_from_slice(self.vault.as_ref());
        dst[41..73].copy_from_slice(self.owner.as_ref());
        dst[73..81].copy_from_slice(&self.shares.to_le_bytes());
        dst[81..89].copy_from_slice(&self.cost_basis_assets.to_le_bytes());
        dst[89..96].copy_from_slice(&self.last_action_slot.to_le_bytes()[0..7]);
        Ok(())
    }

    pub fn unpack(src: &[u8]) -> Result<Self, ProgramError> {
        if src.len() < USER_POSITION_LEN {
            return Err(ProgramError::InvalidAccountData);
        }
        if src[0..8] != USER_POSITION_DISCRIMINATOR {
            return Err(VaultError::InvalidDiscriminator.into());
        }
        let mut slot_bytes = [0u8; 8];
        slot_bytes[0..7].copy_from_slice(&src[89..96]);
        Ok(Self {
            bump: src[8],
            vault: Pubkey::new_from_array(src[9..41].try_into().unwrap()),
            owner: Pubkey::new_from_array(src[41..73].try_into().unwrap()),
            shares: u64::from_le_bytes(src[73..81].try_into().unwrap()),
            cost_basis_assets: u64::from_le_bytes(src[81..89].try_into().unwrap()),
            last_action_slot: u64::from_le_bytes(slot_bytes),
        })
    }
}

// =============================================================================
// Share Math (ERC-4626 Virtual-Offset Inflation-Protected Rounding)
// =============================================================================

/// Rounds DOWN against depositor so vault never leaks dust on deposit.
pub fn preview_deposit_shares(assets: u64, total_assets: u64, shares_issued: u64) -> Result<u64, ProgramError> {
    if assets == 0 {
        return Err(VaultError::ZeroAmount.into());
    }
    let num = (assets as u128)
        .checked_mul(
            (shares_issued as u128)
                .checked_add(VIRTUAL_OFFSET_SHARES)
                .ok_or(VaultError::MathOverflow)?,
        )
        .ok_or(VaultError::MathOverflow)?;
    let den = (total_assets as u128)
        .checked_add(VIRTUAL_OFFSET_ASSETS)
        .ok_or(VaultError::MathOverflow)?;
    let shares = num / den;
    if shares == 0 {
        return Err(VaultError::ZeroShares.into());
    }
    u64::try_from(shares).map_err(|_| VaultError::MathOverflow.into())
}

/// Rounds DOWN against withdrawer so vault stays strictly solvent.
pub fn preview_redeem_assets(shares: u64, total_assets: u64, shares_issued: u64) -> Result<u64, ProgramError> {
    if shares == 0 {
        return Err(VaultError::ZeroShares.into());
    }
    let num = (shares as u128)
        .checked_mul(
            (total_assets as u128)
                .checked_add(VIRTUAL_OFFSET_ASSETS)
                .ok_or(VaultError::MathOverflow)?,
        )
        .ok_or(VaultError::MathOverflow)?;
    let den = (shares_issued as u128)
        .checked_add(VIRTUAL_OFFSET_SHARES)
        .ok_or(VaultError::MathOverflow)?;
    let assets = num / den;
    if assets == 0 {
        return Err(VaultError::ZeroAmount.into());
    }
    u64::try_from(assets).map_err(|_| VaultError::MathOverflow.into())
}

// =============================================================================
// PDAs & Instructions
// =============================================================================

pub fn derive_vault_pda(program_id: &Pubkey, base_mint: &Pubkey, vault_id: u64) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[VAULT_SEED_PREFIX, base_mint.as_ref(), &vault_id.to_le_bytes()],
        program_id,
    )
}

pub fn derive_position_pda(program_id: &Pubkey, vault_pda: &Pubkey, owner: &Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[POSITION_SEED_PREFIX, vault_pda.as_ref(), owner.as_ref()], program_id)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AllocationInput {
    pub strategy_key_hash: [u8; 32],
    pub target_weight_bps: u16,
    pub allocation_cap: u64,
    pub apr_bps: u32,
    pub apy_bps: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultInstruction {
    /// 0: InitializeVault
    InitializeVault {
        vault_id: u64,
        allocation_admin: Pubkey,
        shares_mint: Pubkey,
        min_liquid_buffer_bps: u16,
        withdrawal_limit_base: u64,
        expand_percent_bps: u16,
        expand_duration_secs: u32,
        performance_fee_bps: u16,
        management_fee_bps: u16,
    },
    /// 1: Deposit { assets, min_shares_out }
    Deposit { assets: u64, min_shares_out: u64 },
    /// 2: Withdraw { shares, min_assets_out }
    Withdraw { shares: u64, min_assets_out: u64 },
    /// 3: UpdateAllocations { regime_code, intel_policy_hash, slots }
    UpdateAllocations {
        regime_code: u8,
        intel_policy_hash: [u8; 32],
        slots: Vec<AllocationInput>,
    },
    /// 4: InvestCrank (permissionless Kamino-style rebalance crank)
    InvestCrank,
    /// 5: AccrueYield { slot_index, yield_assets } (0% fee skimmed!)
    AccrueYield { slot_index: u8, yield_assets: u64 },
    /// 6: SetPaused { paused } (vault_admin emergency kill-switch)
    SetPaused { paused: bool },
}

impl VaultInstruction {
    pub fn unpack(input: &[u8]) -> Result<Self, ProgramError> {
        let (&tag, rest) = input.split_first().ok_or(VaultError::InvalidInstructionData)?;
        match tag {
            0 => {
                if rest.len() < 92 {
                    return Err(VaultError::InvalidInstructionData.into());
                }
                let vault_id = u64::from_le_bytes(rest[0..8].try_into().unwrap());
                let allocation_admin = Pubkey::new_from_array(rest[8..40].try_into().unwrap());
                let shares_mint = Pubkey::new_from_array(rest[40..72].try_into().unwrap());
                let min_liquid_buffer_bps = u16::from_le_bytes(rest[72..74].try_into().unwrap());
                let withdrawal_limit_base = u64::from_le_bytes(rest[74..82].try_into().unwrap());
                let expand_percent_bps = u16::from_le_bytes(rest[82..84].try_into().unwrap());
                let expand_duration_secs = u32::from_le_bytes(rest[84..88].try_into().unwrap());
                let performance_fee_bps = u16::from_le_bytes(rest[88..90].try_into().unwrap());
                let management_fee_bps = u16::from_le_bytes(rest[90..92].try_into().unwrap());
                Ok(Self::InitializeVault {
                    vault_id,
                    allocation_admin,
                    shares_mint,
                    min_liquid_buffer_bps,
                    withdrawal_limit_base,
                    expand_percent_bps,
                    expand_duration_secs,
                    performance_fee_bps,
                    management_fee_bps,
                })
            }
            1 => {
                if rest.len() < 16 {
                    return Err(VaultError::InvalidInstructionData.into());
                }
                Ok(Self::Deposit {
                    assets: u64::from_le_bytes(rest[0..8].try_into().unwrap()),
                    min_shares_out: u64::from_le_bytes(rest[8..16].try_into().unwrap()),
                })
            }
            2 => {
                if rest.len() < 16 {
                    return Err(VaultError::InvalidInstructionData.into());
                }
                Ok(Self::Withdraw {
                    shares: u64::from_le_bytes(rest[0..8].try_into().unwrap()),
                    min_assets_out: u64::from_le_bytes(rest[8..16].try_into().unwrap()),
                })
            }
            3 => {
                if rest.len() < 34 {
                    return Err(VaultError::InvalidInstructionData.into());
                }
                let regime_code = rest[0];
                let mut intel_policy_hash = [0u8; 32];
                intel_policy_hash.copy_from_slice(&rest[1..33]);
                let count = rest[33] as usize;
                if count == 0 || count > MAX_ALLOCATIONS {
                    return Err(VaultError::InvalidInstructionData.into());
                }
                let stride = 50usize; // 32 + 2 + 8 + 4 + 4
                if rest.len() < 34 + count * stride {
                    return Err(VaultError::InvalidInstructionData.into());
                }
                let mut slots = Vec::with_capacity(count);
                for i in 0..count {
                    let base = 34 + i * stride;
                    let mut strategy_key_hash = [0u8; 32];
                    strategy_key_hash.copy_from_slice(&rest[base..base + 32]);
                    slots.push(AllocationInput {
                        strategy_key_hash,
                        target_weight_bps: u16::from_le_bytes(rest[base + 32..base + 34].try_into().unwrap()),
                        allocation_cap: u64::from_le_bytes(rest[base + 34..base + 42].try_into().unwrap()),
                        apr_bps: u32::from_le_bytes(rest[base + 42..base + 46].try_into().unwrap()),
                        apy_bps: u32::from_le_bytes(rest[base + 46..base + 50].try_into().unwrap()),
                    });
                }
                Ok(Self::UpdateAllocations {
                    regime_code,
                    intel_policy_hash,
                    slots,
                })
            }
            4 => Ok(Self::InvestCrank),
            5 => {
                if rest.len() < 9 {
                    return Err(VaultError::InvalidInstructionData.into());
                }
                Ok(Self::AccrueYield {
                    slot_index: rest[0],
                    yield_assets: u64::from_le_bytes(rest[1..9].try_into().unwrap()),
                })
            }
            6 => {
                if rest.is_empty() {
                    return Err(VaultError::InvalidInstructionData.into());
                }
                Ok(Self::SetPaused { paused: rest[0] != 0 })
            }
            _ => Err(VaultError::InvalidInstructionData.into()),
        }
    }
}

// =============================================================================
// Core State Transition Helpers (Testable Pure + On-Chain Entrypoint)
// =============================================================================

pub fn apply_deposit(
    vault: &mut TurgaliumVaultState,
    pos: &mut UserVaultPosition,
    assets: u64,
    min_shares_out: u64,
    now_ts: i64,
    slot: u64,
) -> Result<u64, ProgramError> {
    if vault.paused {
        return Err(VaultError::VaultPaused.into());
    }
    if vault.performance_fee_bps != PERFORMANCE_FEE_BPS || vault.management_fee_bps != MANAGEMENT_FEE_BPS {
        return Err(VaultError::NonZeroFeeForbidden.into());
    }
    let shares = preview_deposit_shares(assets, vault.total_assets, vault.shares_issued)?;
    if shares < min_shares_out {
        return Err(VaultError::ZeroShares.into());
    }
    let prev_withdrawable = vault.current_withdrawable;
    let live_withdrawable = vault.compute_live_withdrawable(now_ts)?;
    vault.total_assets = vault.total_assets.checked_add(assets).ok_or(VaultError::MathOverflow)?;
    vault.idle_assets = vault.idle_assets.checked_add(assets).ok_or(VaultError::MathOverflow)?;
    vault.shares_issued = vault.shares_issued.checked_add(shares).ok_or(VaultError::MathOverflow)?;
    let target_limit = core::cmp::max(
        vault.withdrawal_limit_base,
        ((vault.total_assets as u128) * (vault.expand_percent_bps as u128) / (BPS_DENOMINATOR as u128)) as u64,
    )
    .min(vault.total_assets);
    vault.current_withdrawable = live_withdrawable
        .saturating_add(assets)
        .min(target_limit);
    // Only advance smoothing clock when replenishment actually accrued (prevents 1-wei deposit Zeno griefing)
    if live_withdrawable > prev_withdrawable || vault.current_withdrawable >= target_limit {
        vault.last_withdrawal_ts = now_ts;
    }
    vault.recompute_exchange_price()?;

    pos.shares = pos.shares.checked_add(shares).ok_or(VaultError::MathOverflow)?;
    pos.cost_basis_assets = pos.cost_basis_assets.checked_add(assets).ok_or(VaultError::MathOverflow)?;
    pos.last_action_slot = slot;
    Ok(shares)
}

pub fn apply_withdraw(
    vault: &mut TurgaliumVaultState,
    pos: &mut UserVaultPosition,
    shares: u64,
    min_assets_out: u64,
    now_ts: i64,
    slot: u64,
) -> Result<u64, ProgramError> {
    if vault.paused {
        return Err(VaultError::VaultPaused.into());
    }
    if pos.shares < shares {
        return Err(VaultError::InsufficientShares.into());
    }
    let assets = preview_redeem_assets(shares, vault.total_assets, vault.shares_issued)?;
    if assets < min_assets_out {
        return Err(VaultError::ZeroAmount.into());
    }
    // Jupiter Lend fToken Automated Withdrawal Smoothing Guard
    let live_withdrawable = vault.compute_live_withdrawable(now_ts)?;
    if assets > live_withdrawable {
        return Err(VaultError::WithdrawalSmoothingExceeded.into());
    }
    if assets > vault.total_assets {
        return Err(VaultError::InsufficientLiquidity.into());
    }

    // Disinvest from idle first, then pull proportionally from active slots if needed (Kamino kvault style)
    let mut remaining = assets;
    if vault.idle_assets >= remaining {
        vault.idle_assets -= remaining;
        remaining = 0;
    } else {
        remaining -= vault.idle_assets;
        vault.idle_assets = 0;
        let count = core::cmp::min(vault.active_allocations as usize, MAX_ALLOCATIONS);
        for i in 0..count {
            if remaining == 0 {
                break;
            }
            let pull = vault.allocations[i].invested_amount.min(remaining);
            vault.allocations[i].invested_amount -= pull;
            vault.invested_assets -= pull;
            remaining -= pull;
        }
    }
    if remaining > 0 {
        return Err(VaultError::InsufficientLiquidity.into());
    }

    vault.total_assets -= assets;
    vault.shares_issued -= shares;
    vault.current_withdrawable = live_withdrawable.saturating_sub(assets).min(vault.total_assets);
    vault.last_withdrawal_ts = now_ts;
    vault.recompute_exchange_price()?;

    // Reduce cost basis proportionally
    let old_shares = pos.shares as u128;
    pos.shares -= shares;
    if pos.shares == 0 {
        pos.cost_basis_assets = 0;
    } else if old_shares > 0 {
        pos.cost_basis_assets = ((pos.cost_basis_assets as u128) * (pos.shares as u128) / old_shares) as u64;
    }
    pos.last_action_slot = slot;
    Ok(assets)
}

pub fn apply_update_allocations(
    vault: &mut TurgaliumVaultState,
    regime_code: u8,
    intel_policy_hash: [u8; 32],
    slots: &[AllocationInput],
    slot: u64,
) -> Result<(), ProgramError> {
    if vault.paused {
        return Err(VaultError::VaultPaused.into());
    }
    if regime_code > MAX_REGIME_CODE {
        return Err(VaultError::InvalidRegimeCode.into());
    }
    if slots.is_empty() || slots.len() > MAX_ALLOCATIONS {
        return Err(VaultError::InvalidInstructionData.into());
    }

    let old_count = core::cmp::min(vault.active_allocations as usize, MAX_ALLOCATIONS);
    let old_slots = vault.allocations;

    let mut weight_sum: u32 = 0;
    for (i, inp) in slots.iter().enumerate() {
        if inp.strategy_key_hash == [0u8; 32] {
            return Err(VaultError::InvalidInstructionData.into());
        }
        // Reject duplicate strategyKeyHash entries
        for prev in slots.iter().take(i) {
            if prev.strategy_key_hash == inp.strategy_key_hash {
                return Err(VaultError::InvalidInstructionData.into());
            }
        }
        if inp.apy_bps > MAX_SLOT_APY_BPS || inp.apr_bps > MAX_SLOT_APY_BPS {
            return Err(VaultError::InvalidApyCap.into());
        }
        weight_sum += inp.target_weight_bps as u32;

        // Per-strategy shift cap across union of old & new slots (blocks add/swap bypass)
        if old_count > 0 {
            let old_w = old_slots[..old_count]
                .iter()
                .find(|s| s.strategy_key_hash == inp.strategy_key_hash)
                .map(|s| s.target_weight_bps)
                .unwrap_or(0);
            if old_w.abs_diff(inp.target_weight_bps) > MAX_ALLOCATION_SHIFT_BPS {
                return Err(VaultError::AllocationShiftTooLarge.into());
            }
        }
    }
    if weight_sum != BPS_DENOMINATOR as u32 {
        return Err(VaultError::InvalidAllocationSum.into());
    }

    // Check removed old strategies for shift cap AND disinvest any removed invested balance back to idle
    let mut disinvested_total: u64 = 0;
    for old_slot in &old_slots[..old_count] {
        let still_present = slots.iter().any(|s| s.strategy_key_hash == old_slot.strategy_key_hash);
        if !still_present {
            if old_slot.target_weight_bps > MAX_ALLOCATION_SHIFT_BPS {
                return Err(VaultError::AllocationShiftTooLarge.into());
            }
            disinvested_total = disinvested_total
                .checked_add(old_slot.invested_amount)
                .ok_or(VaultError::MathOverflow)?;
        }
    }

    // Build updated slots preserving invested_amount by strategy_key_hash (safe across reorders)
    let mut next_allocs = [VaultAllocationSlot::default(); MAX_ALLOCATIONS];
    for (i, inp) in slots.iter().enumerate() {
        let existing_invested = old_slots[..old_count]
            .iter()
            .find(|s| s.strategy_key_hash == inp.strategy_key_hash)
            .map(|s| s.invested_amount)
            .unwrap_or(0);
        if existing_invested > inp.allocation_cap {
            return Err(VaultError::AllocationCapExceeded.into());
        }
        next_allocs[i] = VaultAllocationSlot {
            strategy_key_hash: inp.strategy_key_hash,
            target_weight_bps: inp.target_weight_bps,
            allocation_cap: inp.allocation_cap,
            invested_amount: existing_invested,
            apr_bps: inp.apr_bps,
            apy_bps: inp.apy_bps,
            last_invest_slot: slot,
        };
    }

    if disinvested_total > 0 {
        vault.invested_assets = vault
            .invested_assets
            .checked_sub(disinvested_total)
            .ok_or(VaultError::MathOverflow)?;
        vault.idle_assets = vault
            .idle_assets
            .checked_add(disinvested_total)
            .ok_or(VaultError::MathOverflow)?;
    }

    vault.allocations = next_allocs;
    vault.active_allocations = slots.len() as u8;
    vault.regime_code = regime_code;
    vault.intel_policy_hash = intel_policy_hash;
    vault.rebalance_epoch = vault.rebalance_epoch.saturating_add(1);
    Ok(())
}

/// Permissionless Kamino-style InvestCrank:
/// Deploys idle assets above `min_liquid_buffer_bps` into active allocation slots up to caps.
pub fn apply_invest_crank(vault: &mut TurgaliumVaultState, slot: u64) -> Result<u64, ProgramError> {
    if vault.paused || vault.active_allocations == 0 || vault.total_assets == 0 {
        return Ok(0);
    }
    let min_buffer = ((vault.total_assets as u128) * (vault.min_liquid_buffer_bps as u128)
        / (BPS_DENOMINATOR as u128)) as u64;
    if vault.idle_assets <= min_buffer {
        return Ok(0);
    }
    let mut deployable = vault.idle_assets - min_buffer;
    let total_target_investable = vault.total_assets.saturating_sub(min_buffer);
    let mut moved_total: u64 = 0;

    let count = core::cmp::min(vault.active_allocations as usize, MAX_ALLOCATIONS);
    for i in 0..count {
        if deployable == 0 {
            break;
        }
        let target_raw = ((total_target_investable as u128)
            * (vault.allocations[i].target_weight_bps as u128)
            / (BPS_DENOMINATOR as u128)) as u64;
        let target_capped = target_raw.min(vault.allocations[i].allocation_cap);
        if target_capped > vault.allocations[i].invested_amount {
            let need = target_capped - vault.allocations[i].invested_amount;
            let add = need.min(deployable);
            vault.allocations[i].invested_amount += add;
            vault.allocations[i].last_invest_slot = slot;
            vault.idle_assets -= add;
            vault.invested_assets += add;
            deployable -= add;
            moved_total += add;
        }
    }
    Ok(moved_total)
}

/// Realizes yield into an active strategy slot with 0% fee extraction.
pub fn apply_accrue_yield(
    vault: &mut TurgaliumVaultState,
    slot_index: u8,
    yield_assets: u64,
    slot: u64,
) -> Result<(), ProgramError> {
    if vault.paused {
        return Err(VaultError::VaultPaused.into());
    }
    if yield_assets == 0 {
        return Err(VaultError::ZeroAmount.into());
    }
    if vault.performance_fee_bps != PERFORMANCE_FEE_BPS || vault.management_fee_bps != MANAGEMENT_FEE_BPS {
        return Err(VaultError::NonZeroFeeForbidden.into());
    }
    let idx = slot_index as usize;
    if idx >= vault.active_allocations as usize || idx >= MAX_ALLOCATIONS {
        return Err(VaultError::InvalidInstructionData.into());
    }
    vault.allocations[idx].invested_amount = vault.allocations[idx]
        .invested_amount
        .checked_add(yield_assets)
        .ok_or(VaultError::MathOverflow)?;
    vault.allocations[idx].last_invest_slot = slot;
    vault.invested_assets = vault.invested_assets.checked_add(yield_assets).ok_or(VaultError::MathOverflow)?;
    vault.total_assets = vault.total_assets.checked_add(yield_assets).ok_or(VaultError::MathOverflow)?;
    vault.cumulative_yield_assets = vault
        .cumulative_yield_assets
        .checked_add(yield_assets)
        .ok_or(VaultError::MathOverflow)?;
    vault.recompute_exchange_price()?;
    Ok(())
}

// =============================================================================
// Solana On-Chain Entrypoint Processor
// =============================================================================

pub fn process_instruction(
    program_id: &Pubkey,
    accounts: &[AccountInfo],
    instruction_data: &[u8],
) -> ProgramResult {
    let ix = VaultInstruction::unpack(instruction_data)?;
    let clock = Clock::get()?;
    match ix {
        VaultInstruction::InitializeVault {
            vault_id,
            allocation_admin,
            shares_mint,
            min_liquid_buffer_bps,
            withdrawal_limit_base,
            expand_percent_bps,
            expand_duration_secs,
            performance_fee_bps,
            management_fee_bps,
        } => {
            if performance_fee_bps != PERFORMANCE_FEE_BPS || management_fee_bps != MANAGEMENT_FEE_BPS {
                return Err(VaultError::NonZeroFeeForbidden.into());
            }
            if !(MIN_LIQUID_BUFFER_FLOOR_BPS..=MAX_LIQUID_BUFFER_CEIL_BPS).contains(&min_liquid_buffer_bps) {
                return Err(VaultError::InvalidBufferBps.into());
            }
            if expand_percent_bps == 0 || expand_percent_bps > BPS_DENOMINATOR || expand_duration_secs == 0 {
                return Err(VaultError::InvalidSmoothingConfig.into());
            }
            let mut iter = accounts.iter();
            let admin = next_account_info(&mut iter)?;
            let base_mint = next_account_info(&mut iter)?;
            let vault_ai = next_account_info(&mut iter)?;
            let system_program = next_account_info(&mut iter)?;
            if !admin.is_signer {
                return Err(VaultError::Unauthorized.into());
            }
            let (expected_pda, bump) = derive_vault_pda(program_id, base_mint.key, vault_id);
            if *vault_ai.key != expected_pda {
                return Err(VaultError::InvalidPda.into());
            }
            if vault_ai.owner == program_id && vault_ai.data_len() >= 8 {
                let d = vault_ai.try_borrow_data()?;
                if d[0..8] == VAULT_STATE_DISCRIMINATOR {
                    return Err(VaultError::AlreadyInitialized.into());
                }
            }
            let rent = Rent::get()?;
            let required = rent.minimum_balance(VAULT_STATE_LEN);
            let seeds: &[&[u8]] = &[VAULT_SEED_PREFIX, base_mint.key.as_ref(), &vault_id.to_le_bytes(), &[bump]];
            if vault_ai.owner != program_id {
                let top_up = required.saturating_sub(vault_ai.lamports());
                if top_up > 0 {
                    invoke_signed(
                        &system_instruction::transfer(admin.key, vault_ai.key, top_up),
                        &[admin.clone(), vault_ai.clone(), system_program.clone()],
                        &[],
                    )?;
                }
                invoke_signed(
                    &system_instruction::allocate(vault_ai.key, VAULT_STATE_LEN as u64),
                    &[vault_ai.clone(), system_program.clone()],
                    &[seeds],
                )?;
                invoke_signed(
                    &system_instruction::assign(vault_ai.key, program_id),
                    &[vault_ai.clone(), system_program.clone()],
                    &[seeds],
                )?;
            }
            let state = TurgaliumVaultState {
                version: VAULT_VERSION,
                bump,
                paused: false,
                regime_code: 0,
                vault_id,
                vault_admin: *admin.key,
                allocation_admin,
                base_mint: *base_mint.key,
                shares_mint,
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
                last_withdrawal_ts: clock.unix_timestamp,
                current_withdrawable: withdrawal_limit_base,
                rebalance_epoch: 0,
                intel_policy_hash: [0u8; 32],
                cumulative_yield_assets: 0,
                active_allocations: 0,
                allocations: [VaultAllocationSlot::default(); MAX_ALLOCATIONS],
            };
            let mut data = vault_ai.try_borrow_mut_data()?;
            state.pack(&mut data)?;
            msg!("TurgaliumVault initialized: id={} fee=0bps", vault_id);
            Ok(())
        }
        VaultInstruction::Deposit { assets, min_shares_out } => {
            let mut iter = accounts.iter();
            let user = next_account_info(&mut iter)?;
            let vault_ai = next_account_info(&mut iter)?;
            let pos_ai = next_account_info(&mut iter)?;
            if !user.is_signer {
                return Err(VaultError::Unauthorized.into());
            }
            if vault_ai.owner != program_id || pos_ai.owner != program_id {
                return Err(VaultError::InvalidAccountOwner.into());
            }
            let (expected_pos, pos_bump) = derive_position_pda(program_id, vault_ai.key, user.key);
            if *pos_ai.key != expected_pos {
                return Err(VaultError::InvalidPda.into());
            }
            let mut vault = TurgaliumVaultState::unpack(&vault_ai.try_borrow_data()?)?;
            let mut pos = {
                let raw = pos_ai.try_borrow_data()?;
                if raw.len() >= USER_POSITION_LEN && raw[0..8] == USER_POSITION_DISCRIMINATOR {
                    UserVaultPosition::unpack(&raw)?
                } else {
                    UserVaultPosition {
                        bump: pos_bump,
                        vault: *vault_ai.key,
                        owner: *user.key,
                        shares: 0,
                        cost_basis_assets: 0,
                        last_action_slot: clock.slot,
                    }
                }
            };
            let shares = apply_deposit(&mut vault, &mut pos, assets, min_shares_out, clock.unix_timestamp, clock.slot)?;
            vault.pack(&mut vault_ai.try_borrow_mut_data()?)?;
            pos.pack(&mut pos_ai.try_borrow_mut_data()?)?;
            msg!("TurgaliumVault deposit: assets={} shares={}", assets, shares);
            Ok(())
        }
        VaultInstruction::Withdraw { shares, min_assets_out } => {
            let mut iter = accounts.iter();
            let user = next_account_info(&mut iter)?;
            let vault_ai = next_account_info(&mut iter)?;
            let pos_ai = next_account_info(&mut iter)?;
            if !user.is_signer {
                return Err(VaultError::Unauthorized.into());
            }
            if vault_ai.owner != program_id || pos_ai.owner != program_id {
                return Err(VaultError::InvalidAccountOwner.into());
            }
            let (expected_pos, _) = derive_position_pda(program_id, vault_ai.key, user.key);
            if *pos_ai.key != expected_pos {
                return Err(VaultError::InvalidPda.into());
            }
            let mut vault = TurgaliumVaultState::unpack(&vault_ai.try_borrow_data()?)?;
            let mut pos = UserVaultPosition::unpack(&pos_ai.try_borrow_data()?)?;
            if pos.owner != *user.key || pos.vault != *vault_ai.key {
                return Err(VaultError::Unauthorized.into());
            }
            let assets = apply_withdraw(&mut vault, &mut pos, shares, min_assets_out, clock.unix_timestamp, clock.slot)?;
            vault.pack(&mut vault_ai.try_borrow_mut_data()?)?;
            pos.pack(&mut pos_ai.try_borrow_mut_data()?)?;
            msg!("TurgaliumVault withdraw: shares={} assets={}", shares, assets);
            Ok(())
        }
        VaultInstruction::UpdateAllocations {
            regime_code,
            intel_policy_hash,
            slots,
        } => {
            let mut iter = accounts.iter();
            let signer = next_account_info(&mut iter)?;
            let vault_ai = next_account_info(&mut iter)?;
            if !signer.is_signer {
                return Err(VaultError::Unauthorized.into());
            }
            if vault_ai.owner != program_id {
                return Err(VaultError::InvalidAccountOwner.into());
            }
            let mut vault = TurgaliumVaultState::unpack(&vault_ai.try_borrow_data()?)?;
            if *signer.key != vault.vault_admin && *signer.key != vault.allocation_admin {
                return Err(VaultError::Unauthorized.into());
            }
            apply_update_allocations(&mut vault, regime_code, intel_policy_hash, &slots, clock.slot)?;
            vault.pack(&mut vault_ai.try_borrow_mut_data()?)?;
            msg!("TurgaliumVault allocations updated: epoch={} regime={}", vault.rebalance_epoch, regime_code);
            Ok(())
        }
        VaultInstruction::InvestCrank => {
            let mut iter = accounts.iter();
            let vault_ai = next_account_info(&mut iter)?;
            if vault_ai.owner != program_id {
                return Err(VaultError::InvalidAccountOwner.into());
            }
            let mut vault = TurgaliumVaultState::unpack(&vault_ai.try_borrow_data()?)?;
            let moved = apply_invest_crank(&mut vault, clock.slot)?;
            vault.pack(&mut vault_ai.try_borrow_mut_data()?)?;
            msg!("TurgaliumVault crank invested={}", moved);
            Ok(())
        }
        VaultInstruction::AccrueYield { slot_index, yield_assets } => {
            let mut iter = accounts.iter();
            let signer = next_account_info(&mut iter)?;
            let vault_ai = next_account_info(&mut iter)?;
            if !signer.is_signer {
                return Err(VaultError::Unauthorized.into());
            }
            if vault_ai.owner != program_id {
                return Err(VaultError::InvalidAccountOwner.into());
            }
            let mut vault = TurgaliumVaultState::unpack(&vault_ai.try_borrow_data()?)?;
            if *signer.key != vault.vault_admin && *signer.key != vault.allocation_admin {
                return Err(VaultError::Unauthorized.into());
            }
            apply_accrue_yield(&mut vault, slot_index, yield_assets, clock.slot)?;
            vault.pack(&mut vault_ai.try_borrow_mut_data()?)?;
            msg!("TurgaliumVault yield accrued={} price_e12={}", yield_assets, vault.exchange_price_e12);
            Ok(())
        }
        VaultInstruction::SetPaused { paused } => {
            let mut iter = accounts.iter();
            let admin = next_account_info(&mut iter)?;
            let vault_ai = next_account_info(&mut iter)?;
            if !admin.is_signer {
                return Err(VaultError::Unauthorized.into());
            }
            if vault_ai.owner != program_id {
                return Err(VaultError::InvalidAccountOwner.into());
            }
            let mut vault = TurgaliumVaultState::unpack(&vault_ai.try_borrow_data()?)?;
            if *admin.key != vault.vault_admin {
                return Err(VaultError::Unauthorized.into());
            }
            vault.paused = paused;
            vault.pack(&mut vault_ai.try_borrow_mut_data()?)?;
            msg!("TurgaliumVault paused={}", paused);
            Ok(())
        }
    }
}

// =============================================================================
// Comprehensive Unit & Invariant Tests
// =============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_vault() -> TurgaliumVaultState {
        TurgaliumVaultState {
            version: VAULT_VERSION,
            bump: 255,
            paused: false,
            regime_code: 0,
            vault_id: 1,
            vault_admin: Pubkey::new_unique(),
            allocation_admin: Pubkey::new_unique(),
            base_mint: Pubkey::new_unique(),
            shares_mint: Pubkey::new_unique(),
            total_assets: 0,
            idle_assets: 0,
            invested_assets: 0,
            shares_issued: 0,
            exchange_price_e12: EXCHANGE_PRICE_SCALE as u64,
            min_liquid_buffer_bps: 1_000, // 10% liquid buffer
            performance_fee_bps: PERFORMANCE_FEE_BPS,
            management_fee_bps: MANAGEMENT_FEE_BPS,
            withdrawal_limit_base: 500_000_000, // 500 USDC base instant cap
            expand_percent_bps: 5_000,          // 50% smoothing ceiling
            expand_duration_secs: 21_600,       // 6 hours (matches Jupiter Lend)
            last_withdrawal_ts: 1_700_000_000,
            current_withdrawable: 500_000_000,
            rebalance_epoch: 0,
            intel_policy_hash: [7u8; 32],
            cumulative_yield_assets: 0,
            active_allocations: 0,
            allocations: [VaultAllocationSlot::default(); MAX_ALLOCATIONS],
        }
    }

    #[test]
    fn pack_unpack_roundtrip_is_exact() {
        let mut v = sample_vault();
        v.active_allocations = 2;
        v.allocations[0] = VaultAllocationSlot {
            strategy_key_hash: [0xAB; 32],
            target_weight_bps: 6_000,
            allocation_cap: 50_000_000_000,
            invested_amount: 12_000_000_000,
            apr_bps: 550,
            apy_bps: 565,
            last_invest_slot: 480_000_123,
        };
        let mut buf = vec![0u8; VAULT_STATE_LEN];
        v.pack(&mut buf).unwrap();
        let decoded = TurgaliumVaultState::unpack(&buf).unwrap();
        assert_eq!(v, decoded);
    }

    #[test]
    fn deposit_invest_accrue_and_withdraw_monotonic_share_price() {
        let mut v = sample_vault();
        let owner = Pubkey::new_unique();
        let mut pos = UserVaultPosition {
            bump: 254,
            vault: Pubkey::new_unique(),
            owner,
            shares: 0,
            cost_basis_assets: 0,
            last_action_slot: 0,
        };

        // 1. Configure Kamino-style 2-strategy allocations summing to 10_000 bps
        apply_update_allocations(
            &mut v,
            1,
            [0x11; 32],
            &[
                AllocationInput {
                    strategy_key_hash: [1u8; 32],
                    target_weight_bps: 6_000,
                    allocation_cap: 100_000_000_000,
                    apr_bps: 720,
                    apy_bps: 746,
                },
                AllocationInput {
                    strategy_key_hash: [2u8; 32],
                    target_weight_bps: 4_000,
                    allocation_cap: 100_000_000_000,
                    apr_bps: 540,
                    apy_bps: 555,
                },
            ],
            100,
        )
        .unwrap();

        // 2. Deposit 10,000 USDC (6 dec)
        let shares = apply_deposit(&mut v, &mut pos, 10_000_000_000, 1, 1_700_000_010, 101).unwrap();
        assert_eq!(shares, 10_000_000_000);
        assert_eq!(v.exchange_price_e12, EXCHANGE_PRICE_SCALE as u64);

        // 3. Permissionless InvestCrank keeps 10% (1,000 USDC) idle buffer & invests 9,000 USDC
        let moved = apply_invest_crank(&mut v, 102).unwrap();
        assert_eq!(moved, 9_000_000_000);
        assert_eq!(v.idle_assets, 1_000_000_000);
        assert_eq!(v.invested_assets, 9_000_000_000);
        assert_eq!(v.allocations[0].invested_amount, 5_400_000_000);
        assert_eq!(v.allocations[1].invested_amount, 3_600_000_000);

        // 4. Accrue 1,000 USDC yield with 0% fee -> exchange price jumps strictly to ~1.10
        apply_accrue_yield(&mut v, 0, 1_000_000_000, 103).unwrap();
        assert!(v.exchange_price_e12 > 1_099_999_000_000);
        assert_eq!(v.performance_fee_bps, 0);
        assert_eq!(v.management_fee_bps, 0);

        // 5. Withdraw half shares after smoothing window expands -> receives ~5,500 USDC (principal + 100% yield)
        let out = apply_withdraw(
            &mut v,
            &mut pos,
            shares / 2,
            5_400_000_000,
            1_700_000_010 + 21_600,
            104,
        )
        .unwrap();
        assert!(out >= 5_499_999_000 && out <= 5_500_000_000);
    }

    #[test]
    fn withdrawal_smoothing_blocks_bank_run_and_recovers_over_time() {
        let mut v = sample_vault();
        v.withdrawal_limit_base = 1_000_000_000;
        v.expand_percent_bps = 5_000; // 50% max instant window
        v.expand_duration_secs = 21_600;
        let mut pos = UserVaultPosition {
            bump: 254,
            vault: Pubkey::new_unique(),
            owner: Pubkey::new_unique(),
            shares: 0,
            cost_basis_assets: 0,
            last_action_slot: 0,
        };
        apply_deposit(&mut v, &mut pos, 10_000_000_000, 1, 1_700_000_000, 10).unwrap();
        // Reset current_withdrawable to 2,000 USDC to simulate post-drain state
        v.current_withdrawable = 2_000_000_000;
        v.last_withdrawal_ts = 1_700_000_000;

        // Immediate 4,000 USDC withdraw exceeds 2,000 live limit -> rejected fail-closed
        let err = apply_withdraw(&mut v, &mut pos, 4_000_000_000, 1, 1_700_000_000, 11).unwrap_err();
        assert_eq!(err, ProgramError::from(VaultError::WithdrawalSmoothingExceeded));

        // Halfway through 6h expand window (3h), true linear rate adds 50% of 5,000 (=2,500) -> 2,000 + 2,500 = 4,500 USDC
        let live_half = v.compute_live_withdrawable(1_700_000_000 + 10_800).unwrap();
        assert_eq!(live_half, 4_500_000_000);

        // 1-wei deposit spam every 1 second CANNOT Zeno-stall replenishment!
        for t in 1..=10 {
            apply_deposit(&mut v, &mut pos, 1, 1, 1_700_000_000 + t, 11 + t as u64).unwrap();
        }
        let after_spam_half = v.compute_live_withdrawable(1_700_000_000 + 10_800).unwrap();
        assert!(after_spam_half >= 4_500_000_000);

        // Full 6h expand window -> 5,000 USDC (50% target) available, 4,000 USDC succeeds
        let out = apply_withdraw(&mut v, &mut pos, 4_000_000_000, 1, 1_700_000_000 + 21_600, 30).unwrap();
        assert_eq!(out, 4_000_000_000);
    }

    #[test]
    fn allocation_reorder_drop_preserves_accounting_and_blocks_swap_bypass() {
        let mut v = sample_vault();
        let mut pos = UserVaultPosition {
            bump: 1,
            vault: Pubkey::new_unique(),
            owner: Pubkey::new_unique(),
            shares: 0,
            cost_basis_assets: 0,
            last_action_slot: 0,
        };
        apply_update_allocations(
            &mut v,
            0,
            [1u8; 32],
            &[
                AllocationInput { strategy_key_hash: [1u8; 32], target_weight_bps: 8_500, allocation_cap: 100_000_000_000, apr_bps: 500, apy_bps: 512 },
                AllocationInput { strategy_key_hash: [2u8; 32], target_weight_bps: 1_500, allocation_cap: 100_000_000_000, apr_bps: 500, apy_bps: 512 },
            ],
            1,
        )
        .unwrap();
        apply_deposit(&mut v, &mut pos, 10_000_000_000, 1, 1_700_000_000, 2).unwrap();
        apply_invest_crank(&mut v, 3).unwrap();
        assert_eq!(v.idle_assets + v.invested_assets, v.total_assets);

        // In-place strategy swap at 8,500 bps MUST fail closed (shift cap bypass defense)
        let swap_err = apply_update_allocations(
            &mut v,
            0,
            [2u8; 32],
            &[
                AllocationInput { strategy_key_hash: [9u8; 32], target_weight_bps: 8_500, allocation_cap: 100_000_000_000, apr_bps: 500, apy_bps: 512 },
                AllocationInput { strategy_key_hash: [2u8; 32], target_weight_bps: 1_500, allocation_cap: 100_000_000_000, apr_bps: 500, apy_bps: 512 },
            ],
            4,
        )
        .unwrap_err();
        assert_eq!(swap_err, ProgramError::from(VaultError::AllocationShiftTooLarge));

        // Reorder slots -> invested amounts follow strategy_key_hash cleanly
        apply_update_allocations(
            &mut v,
            0,
            [3u8; 32],
            &[
                AllocationInput { strategy_key_hash: [2u8; 32], target_weight_bps: 1_500, allocation_cap: 100_000_000_000, apr_bps: 500, apy_bps: 512 },
                AllocationInput { strategy_key_hash: [1u8; 32], target_weight_bps: 8_500, allocation_cap: 100_000_000_000, apr_bps: 500, apy_bps: 512 },
            ],
            5,
        )
        .unwrap();
        let slot_sum: u64 = v.allocations[..v.active_allocations as usize].iter().map(|s| s.invested_amount).sum();
        assert_eq!(slot_sum, v.invested_assets);

        // Drop slot [2u8; 32] (1,500 bps <= shift cap) -> its invested balance returns to idle_assets!
        apply_update_allocations(
            &mut v,
            0,
            [4u8; 32],
            &[AllocationInput { strategy_key_hash: [1u8; 32], target_weight_bps: 10_000, allocation_cap: 100_000_000_000, apr_bps: 500, apy_bps: 512 }],
            6,
        )
        .unwrap();
        let slot_sum_after: u64 = v.allocations[..v.active_allocations as usize].iter().map(|s| s.invested_amount).sum();
        assert_eq!(slot_sum_after, v.invested_assets);
        assert_eq!(v.idle_assets + v.invested_assets, v.total_assets);
    }

    #[test]
    fn enforces_zero_fee_shift_cap_and_inflation_shield() {
        let mut v = sample_vault();
        // Anti-whiplash shift cap (>1500 bps shift rejected)
        apply_update_allocations(
            &mut v,
            0,
            [1u8; 32],
            &[
                AllocationInput { strategy_key_hash: [1u8; 32], target_weight_bps: 7_000, allocation_cap: 10_000, apr_bps: 500, apy_bps: 512 },
                AllocationInput { strategy_key_hash: [2u8; 32], target_weight_bps: 3_000, allocation_cap: 10_000, apr_bps: 500, apy_bps: 512 },
            ],
            1,
        )
        .unwrap();
        let shift_err = apply_update_allocations(
            &mut v,
            0,
            [2u8; 32],
            &[
                AllocationInput { strategy_key_hash: [1u8; 32], target_weight_bps: 5_000, allocation_cap: 10_000, apr_bps: 500, apy_bps: 512 },
                AllocationInput { strategy_key_hash: [2u8; 32], target_weight_bps: 5_000, allocation_cap: 10_000, apr_bps: 500, apy_bps: 512 },
            ],
            2,
        )
        .unwrap_err();
        assert_eq!(shift_err, ProgramError::from(VaultError::AllocationShiftTooLarge));

        // Non-zero fee tampering rejected fail-closed
        v.performance_fee_bps = 1_500;
        let mut pos = UserVaultPosition { bump: 1, vault: Pubkey::new_unique(), owner: Pubkey::new_unique(), shares: 0, cost_basis_assets: 0, last_action_slot: 0 };
        let fee_err = apply_deposit(&mut v, &mut pos, 1_000_000, 1, 1_700_000_000, 3).unwrap_err();
        assert_eq!(fee_err, ProgramError::from(VaultError::NonZeroFeeForbidden));

        // ERC-4626 virtual-offset inflation attack defense:
        // Attacker deposits 1 wei, donates 1_000_000 assets, victim deposits 1_000_000 -> victim STILL gets fair shares (not 0!)
        let shares_victim = preview_deposit_shares(1_000_000, 1_000_001, 1).unwrap();
        assert!(shares_victim >= 999);
    }
}
