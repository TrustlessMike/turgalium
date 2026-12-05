use crate::error::IntelError;
use crate::math::NUM_WEIGHTS;

pub const IX_INITIALIZE_ENGINE: u8 = 0;
pub const IX_PUBLISH_STRATEGY_SNAPSHOT: u8 = 1;
pub const IX_RECORD_OUTCOME_AND_EVOLVE: u8 = 2;
pub const IX_ASSERT_STRATEGY_GUARD: u8 = 3;

pub const INITIALIZE_ENGINE_DATA_LEN: usize = 52;
pub const PUBLISH_STRATEGY_DATA_LEN: usize = 84;
pub const RECORD_OUTCOME_DATA_LEN: usize = 90;
pub const ASSERT_STRATEGY_GUARD_DATA_LEN: usize = 14;

/// Deterministic binary instructions for the Turgalium Intelligence Program.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum IntelInstruction {
    /// 0: Initialize `IntelEngineState` PDA with validated weights summing to 10_000 bps and `protocol_fee_bps = 0`.
    InitializeEngine {
        initial_regime_code: u8,
        initial_weights_bps: [u16; NUM_WEIGHTS],
        initial_policy_hash: [u8; 32],
        protocol_fee_bps: u16,
    },
    /// 1: Publish or update a `StrategyRecord` PDA with on-chain APR/APY consistency verification.
    PublishStrategySnapshot {
        strategy_key_hash: [u8; 32],
        output_mint: [u8; 32],
        apr_bps: u32,
        apy_bps: u32,
        compounding_periods: u16,
        tvl_usd_k: u32,
        risk_tier: u8,
        regime_mask: u8,
        score_bps: u16,
        one_click_enabled: bool,
    },
    /// 2: Record realized vs predicted APY outcome and evolve bounded policy weights on-chain.
    RecordOutcomeAndEvolve {
        strategy_key_hash: [u8; 32],
        predicted_apy_bps: u32,
        realized_apy_bps: u32,
        new_regime_code: u8,
        new_weights_bps: [u16; NUM_WEIGHTS],
        new_policy_hash: [u8; 32],
    },
    /// 3: Permissionless pre-execution safety guard for 1-click user VersionedTransactions.
    AssertStrategyGuard {
        max_staleness_slots: u64,
        min_apy_bps: u32,
        max_risk_tier: u8,
    },
}

impl IntelInstruction {
    pub fn unpack(input: &[u8]) -> Result<Self, IntelError> {
        let (&tag, rest) = input
            .split_first()
            .ok_or(IntelError::InvalidInstructionData)?;

        match tag {
            IX_INITIALIZE_ENGINE => {
                if input.len() != INITIALIZE_ENGINE_DATA_LEN {
                    return Err(IntelError::InvalidInstructionData);
                }
                let initial_regime_code = rest[0];
                let mut initial_weights_bps = [0u16; NUM_WEIGHTS];
                for (i, slot) in initial_weights_bps.iter_mut().enumerate() {
                    let off = 1 + i * 2;
                    *slot = u16::from_le_bytes(rest[off..off + 2].try_into().unwrap());
                }
                let mut initial_policy_hash = [0u8; 32];
                initial_policy_hash.copy_from_slice(&rest[17..49]);
                let protocol_fee_bps = u16::from_le_bytes(rest[49..51].try_into().unwrap());

                Ok(Self::InitializeEngine {
                    initial_regime_code,
                    initial_weights_bps,
                    initial_policy_hash,
                    protocol_fee_bps,
                })
            }
            IX_PUBLISH_STRATEGY_SNAPSHOT => {
                if input.len() != PUBLISH_STRATEGY_DATA_LEN {
                    return Err(IntelError::InvalidInstructionData);
                }
                let mut strategy_key_hash = [0u8; 32];
                strategy_key_hash.copy_from_slice(&rest[0..32]);
                let mut output_mint = [0u8; 32];
                output_mint.copy_from_slice(&rest[32..64]);
                let apr_bps = u32::from_le_bytes(rest[64..68].try_into().unwrap());
                let apy_bps = u32::from_le_bytes(rest[68..72].try_into().unwrap());
                let compounding_periods = u16::from_le_bytes(rest[72..74].try_into().unwrap());
                let tvl_usd_k = u32::from_le_bytes(rest[74..78].try_into().unwrap());
                let risk_tier = rest[78];
                let regime_mask = rest[79];
                let score_bps = u16::from_le_bytes(rest[80..82].try_into().unwrap());
                let one_click_enabled = match rest[82] {
                    0 => false,
                    1 => true,
                    _ => return Err(IntelError::InvalidBooleanFlag),
                };

                Ok(Self::PublishStrategySnapshot {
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
                })
            }
            IX_RECORD_OUTCOME_AND_EVOLVE => {
                if input.len() != RECORD_OUTCOME_DATA_LEN {
                    return Err(IntelError::InvalidInstructionData);
                }
                let mut strategy_key_hash = [0u8; 32];
                strategy_key_hash.copy_from_slice(&rest[0..32]);
                let predicted_apy_bps = u32::from_le_bytes(rest[32..36].try_into().unwrap());
                let realized_apy_bps = u32::from_le_bytes(rest[36..40].try_into().unwrap());
                let new_regime_code = rest[40];
                let mut new_weights_bps = [0u16; NUM_WEIGHTS];
                for (i, slot) in new_weights_bps.iter_mut().enumerate() {
                    let off = 41 + i * 2;
                    *slot = u16::from_le_bytes(rest[off..off + 2].try_into().unwrap());
                }
                let mut new_policy_hash = [0u8; 32];
                new_policy_hash.copy_from_slice(&rest[57..89]);

                Ok(Self::RecordOutcomeAndEvolve {
                    strategy_key_hash,
                    predicted_apy_bps,
                    realized_apy_bps,
                    new_regime_code,
                    new_weights_bps,
                    new_policy_hash,
                })
            }
            IX_ASSERT_STRATEGY_GUARD => {
                if input.len() != ASSERT_STRATEGY_GUARD_DATA_LEN {
                    return Err(IntelError::InvalidInstructionData);
                }
                let max_staleness_slots = u64::from_le_bytes(rest[0..8].try_into().unwrap());
                let min_apy_bps = u32::from_le_bytes(rest[8..12].try_into().unwrap());
                let max_risk_tier = rest[12];

                Ok(Self::AssertStrategyGuard {
                    max_staleness_slots,
                    min_apy_bps,
                    max_risk_tier,
                })
            }
            _ => Err(IntelError::InvalidInstructionData),
        }
    }

    pub fn pack(&self) -> Vec<u8> {
        match *self {
            Self::InitializeEngine {
                initial_regime_code,
                initial_weights_bps,
                initial_policy_hash,
                protocol_fee_bps,
            } => {
                let mut buf = Vec::with_capacity(INITIALIZE_ENGINE_DATA_LEN);
                buf.push(IX_INITIALIZE_ENGINE);
                buf.push(initial_regime_code);
                for w in initial_weights_bps {
                    buf.extend_from_slice(&w.to_le_bytes());
                }
                buf.extend_from_slice(&initial_policy_hash);
                buf.extend_from_slice(&protocol_fee_bps.to_le_bytes());
                buf
            }
            Self::PublishStrategySnapshot {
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
            } => {
                let mut buf = Vec::with_capacity(PUBLISH_STRATEGY_DATA_LEN);
                buf.push(IX_PUBLISH_STRATEGY_SNAPSHOT);
                buf.extend_from_slice(&strategy_key_hash);
                buf.extend_from_slice(&output_mint);
                buf.extend_from_slice(&apr_bps.to_le_bytes());
                buf.extend_from_slice(&apy_bps.to_le_bytes());
                buf.extend_from_slice(&compounding_periods.to_le_bytes());
                buf.extend_from_slice(&tvl_usd_k.to_le_bytes());
                buf.push(risk_tier);
                buf.push(regime_mask);
                buf.extend_from_slice(&score_bps.to_le_bytes());
                buf.push(u8::from(one_click_enabled));
                buf
            }
            Self::RecordOutcomeAndEvolve {
                strategy_key_hash,
                predicted_apy_bps,
                realized_apy_bps,
                new_regime_code,
                new_weights_bps,
                new_policy_hash,
            } => {
                let mut buf = Vec::with_capacity(RECORD_OUTCOME_DATA_LEN);
                buf.push(IX_RECORD_OUTCOME_AND_EVOLVE);
                buf.extend_from_slice(&strategy_key_hash);
                buf.extend_from_slice(&predicted_apy_bps.to_le_bytes());
                buf.extend_from_slice(&realized_apy_bps.to_le_bytes());
                buf.push(new_regime_code);
                for w in new_weights_bps {
                    buf.extend_from_slice(&w.to_le_bytes());
                }
                buf.extend_from_slice(&new_policy_hash);
                buf
            }
            Self::AssertStrategyGuard {
                max_staleness_slots,
                min_apy_bps,
                max_risk_tier,
            } => {
                let mut buf = Vec::with_capacity(ASSERT_STRATEGY_GUARD_DATA_LEN);
                buf.push(IX_ASSERT_STRATEGY_GUARD);
                buf.extend_from_slice(&max_staleness_slots.to_le_bytes());
                buf.extend_from_slice(&min_apy_bps.to_le_bytes());
                buf.push(max_risk_tier);
                buf
            }
        }
    }
}
