use solana_program::pubkey::Pubkey;

use crate::error::IntelError;
use crate::math::{NUM_WEIGHTS, PROTOCOL_FEE_BPS};

/// Current binary layout version for `IntelEngineState`.
pub const STATE_VERSION: u8 = 1;

/// 8-byte account discriminator for `IntelEngineState`.
pub const INTEL_STATE_DISCRIMINATOR: [u8; 8] = *b"TRGINTST";
/// 8-byte account discriminator for `StrategyRecord`.
pub const STRATEGY_RECORD_DISCRIMINATOR: [u8; 8] = *b"TRGSTRAT";

/// PDA seed prefix for `IntelEngineState`: `[b"intel_state", authority]`.
pub const INTEL_STATE_SEED: &[u8] = b"intel_state";
/// PDA seed prefix for `StrategyRecord`: `[b"strategy", state_pda, strategy_key_hash]`.
pub const STRATEGY_RECORD_SEED: &[u8] = b"strategy";

/// Default validated weights summing to 10_000 bps:
/// `[net_apy, tvl_depth, rate_stability, il_penalty, utilization_penalty, one_click_bonus, reward_decay_discount, regime_fit]`.
pub const DEFAULT_WEIGHTS_BPS: [u16; NUM_WEIGHTS] = [2200, 1500, 1200, 1200, 1100, 800, 800, 1200];

/// Canonical on-chain state for the Turgalium Self-Improving Intelligence Engine.
/// Fixed binary size: 128 bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct IntelEngineState {
    pub version: u8,
    pub authority: [u8; 32],
    pub policy_epoch: u64,
    pub regime_code: u8,
    pub weights_bps: [u16; NUM_WEIGHTS],
    pub observations_count: u64,
    pub mae_bps: u16,
    pub policy_hash: [u8; 32],
    pub last_updated_slot: u64,
    pub protocol_fee_bps: u16,
    pub bump: u8,
}

impl IntelEngineState {
    pub const LEN: usize = 128;

    pub fn derive_pda(authority: &Pubkey, program_id: &Pubkey) -> (Pubkey, u8) {
        Pubkey::find_program_address(&[INTEL_STATE_SEED, authority.as_ref()], program_id)
    }

    pub fn pack(&self, dst: &mut [u8]) -> Result<(), IntelError> {
        if dst.len() < Self::LEN {
            return Err(IntelError::InvalidAccountData);
        }
        if self.protocol_fee_bps != PROTOCOL_FEE_BPS {
            return Err(IntelError::NonZeroProtocolFee);
        }

        dst[0..8].copy_from_slice(&INTEL_STATE_DISCRIMINATOR);
        dst[8] = self.version;
        dst[9..41].copy_from_slice(&self.authority);
        dst[41..49].copy_from_slice(&self.policy_epoch.to_le_bytes());
        dst[49] = self.regime_code;
        for (i, w) in self.weights_bps.iter().enumerate() {
            let off = 50 + i * 2;
            dst[off..off + 2].copy_from_slice(&w.to_le_bytes());
        }
        dst[66..74].copy_from_slice(&self.observations_count.to_le_bytes());
        dst[74..76].copy_from_slice(&self.mae_bps.to_le_bytes());
        dst[76..108].copy_from_slice(&self.policy_hash);
        dst[108..116].copy_from_slice(&self.last_updated_slot.to_le_bytes());
        dst[116..118].copy_from_slice(&self.protocol_fee_bps.to_le_bytes());
        dst[118] = self.bump;
        dst[119..128].fill(0);
        Ok(())
    }

    pub fn unpack(src: &[u8]) -> Result<Self, IntelError> {
        if src.len() < Self::LEN {
            return Err(IntelError::InvalidAccountData);
        }
        if src[0..8] != INTEL_STATE_DISCRIMINATOR {
            return Err(IntelError::InvalidAccountData);
        }
        let version = src[8];
        if version != STATE_VERSION {
            return Err(IntelError::InvalidAccountData);
        }

        let mut authority = [0u8; 32];
        authority.copy_from_slice(&src[9..41]);
        let policy_epoch = u64::from_le_bytes(src[41..49].try_into().unwrap());
        let regime_code = src[49];
        let mut weights_bps = [0u16; NUM_WEIGHTS];
        for (i, slot) in weights_bps.iter_mut().enumerate() {
            let off = 50 + i * 2;
            *slot = u16::from_le_bytes(src[off..off + 2].try_into().unwrap());
        }
        let observations_count = u64::from_le_bytes(src[66..74].try_into().unwrap());
        let mae_bps = u16::from_le_bytes(src[74..76].try_into().unwrap());
        let mut policy_hash = [0u8; 32];
        policy_hash.copy_from_slice(&src[76..108]);
        let last_updated_slot = u64::from_le_bytes(src[108..116].try_into().unwrap());
        let protocol_fee_bps = u16::from_le_bytes(src[116..118].try_into().unwrap());
        let bump = src[118];

        Ok(Self {
            version,
            authority,
            policy_epoch,
            regime_code,
            weights_bps,
            observations_count,
            mae_bps,
            policy_hash,
            last_updated_slot,
            protocol_fee_bps,
            bump,
        })
    }
}

/// Canonical on-chain strategy snapshot record validated for APR/APY consistency.
/// Fixed binary size: 104 bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StrategyRecord {
    pub strategy_key_hash: [u8; 32],
    pub output_mint: [u8; 32],
    pub apr_bps: u32,
    pub apy_bps: u32,
    pub compounding_periods: u16,
    pub tvl_usd_k: u32,
    pub risk_tier: u8,
    pub regime_mask: u8,
    pub score_bps: u16,
    pub one_click_enabled: bool,
    pub updated_slot: u64,
    pub bump: u8,
}

impl StrategyRecord {
    pub const LEN: usize = 104;

    pub fn derive_pda(
        state_pda: &Pubkey,
        strategy_key_hash: &[u8; 32],
        program_id: &Pubkey,
    ) -> (Pubkey, u8) {
        Pubkey::find_program_address(
            &[STRATEGY_RECORD_SEED, state_pda.as_ref(), strategy_key_hash],
            program_id,
        )
    }

    pub fn pack(&self, dst: &mut [u8]) -> Result<(), IntelError> {
        if dst.len() < Self::LEN {
            return Err(IntelError::InvalidAccountData);
        }
        dst[0..8].copy_from_slice(&STRATEGY_RECORD_DISCRIMINATOR);
        dst[8..40].copy_from_slice(&self.strategy_key_hash);
        dst[40..72].copy_from_slice(&self.output_mint);
        dst[72..76].copy_from_slice(&self.apr_bps.to_le_bytes());
        dst[76..80].copy_from_slice(&self.apy_bps.to_le_bytes());
        dst[80..82].copy_from_slice(&self.compounding_periods.to_le_bytes());
        dst[82..86].copy_from_slice(&self.tvl_usd_k.to_le_bytes());
        dst[86] = self.risk_tier;
        dst[87] = self.regime_mask;
        dst[88..90].copy_from_slice(&self.score_bps.to_le_bytes());
        dst[90] = u8::from(self.one_click_enabled);
        dst[91..99].copy_from_slice(&self.updated_slot.to_le_bytes());
        dst[99] = self.bump;
        dst[100..104].fill(0);
        Ok(())
    }

    pub fn unpack(src: &[u8]) -> Result<Self, IntelError> {
        if src.len() < Self::LEN {
            return Err(IntelError::InvalidAccountData);
        }
        if src[0..8] != STRATEGY_RECORD_DISCRIMINATOR {
            return Err(IntelError::InvalidAccountData);
        }
        let mut strategy_key_hash = [0u8; 32];
        strategy_key_hash.copy_from_slice(&src[8..40]);
        let mut output_mint = [0u8; 32];
        output_mint.copy_from_slice(&src[40..72]);
        let apr_bps = u32::from_le_bytes(src[72..76].try_into().unwrap());
        let apy_bps = u32::from_le_bytes(src[76..80].try_into().unwrap());
        let compounding_periods = u16::from_le_bytes(src[80..82].try_into().unwrap());
        let tvl_usd_k = u32::from_le_bytes(src[82..86].try_into().unwrap());
        let risk_tier = src[86];
        let regime_mask = src[87];
        let score_bps = u16::from_le_bytes(src[88..90].try_into().unwrap());
        let one_click_enabled = match src[90] {
            0 => false,
            1 => true,
            _ => return Err(IntelError::InvalidBooleanFlag),
        };
        let updated_slot = u64::from_le_bytes(src[91..99].try_into().unwrap());
        let bump = src[99];

        Ok(Self {
            strategy_key_hash,
            output_mint,
            apr_bps,
            apy_bps,
            compounding_periods,
            tvl_usd_k,
            risk_tier,
            regime_mask,
            score_bps,
            one_click_enabled,
            updated_slot,
            bump,
        })
    }
}
