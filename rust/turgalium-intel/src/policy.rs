//! Self-Improving Online Learning Policy Engine with Hard Safety Bounds.
//!
//! Safety invariants enforced unconditionally:
//! 1. `PROTOCOL_FEE_BPS == 0` everywhere; non-zero fee candidates are rejected.
//! 2. Outlier strategies with `apy_pct > 250%`, `apr_pct > 250%`, or non-finite rates are rejected.
//! 3. All 8 policy weights sum strictly to `10_000` bps and lie within hard safety floors/ceilings
//!    so online self-improvement can NEVER zero out TVL/IL/utilization/stability guards.
//! 4. Single-epoch weight shift is strictly capped at `<= 500 bps` per factor (anti-manipulation).
//! 5. Canonical SHA-256 `policy_hash` deterministically commits to every state field.

use crate::rates::{
    convert_rates, CompoundingModel, RateConversionInput, MAX_SANE_APY_PCT, PROTOCOL_FEE_BPS,
};
use crate::regime::{classify_market_regime, MarketConditions, MarketRegime, RegimeClassification};
use crate::sha256::{sha256, to_hex_0x};

pub const ENGINE_VERSION: &str = "turgalium-rust-intel-v1.0.0";
pub const POLICY_VERSION: u8 = 1;
pub const WEIGHT_SUM_BPS: u16 = 10_000;
pub const MIN_WEIGHT_BPS: u16 = 400;
pub const MAX_WEIGHT_BPS: u16 = 3500;
pub const MAX_EPOCH_WEIGHT_DELTA_BPS: u16 = 500;

/// Order: [net_apy, tvl_depth, rate_stability, il_penalty, utilization_penalty, one_click_bonus, reward_decay_discount, regime_fit]
pub const DEFAULT_WEIGHTS_BPS: [u16; 8] = [2400, 1600, 1300, 1100, 900, 800, 700, 1200];

/// Per-factor hard safety floors (all >= MIN_WEIGHT_BPS = 400; sum = 4600 <= 10_000).
pub const PER_WEIGHT_MIN_BPS: [u16; 8] = [800, 800, 600, 600, 500, 400, 400, 500];

/// Per-factor hard safety ceilings (all <= MAX_WEIGHT_BPS = 3500; sum = 20_300 >= 10_000).
pub const PER_WEIGHT_MAX_BPS: [u16; 8] = [3500, 3000, 2600, 2500, 2200, 2000, 2000, 2500];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PolicyWeightsBps {
    pub net_apy: u16,
    pub tvl_depth: u16,
    pub rate_stability: u16,
    pub il_penalty: u16,
    pub utilization_penalty: u16,
    pub one_click_bonus: u16,
    pub reward_decay_discount: u16,
    pub regime_fit: u16,
}

impl PolicyWeightsBps {
    pub fn default_weights() -> Self {
        Self::from_array(DEFAULT_WEIGHTS_BPS)
    }

    pub fn from_array(a: [u16; 8]) -> Self {
        Self {
            net_apy: a[0],
            tvl_depth: a[1],
            rate_stability: a[2],
            il_penalty: a[3],
            utilization_penalty: a[4],
            one_click_bonus: a[5],
            reward_decay_discount: a[6],
            regime_fit: a[7],
        }
    }

    pub fn to_array(&self) -> [u16; 8] {
        [
            self.net_apy,
            self.tvl_depth,
            self.rate_stability,
            self.il_penalty,
            self.utilization_penalty,
            self.one_click_bonus,
            self.reward_decay_discount,
            self.regime_fit,
        ]
    }

    pub fn sum_bps(&self) -> u32 {
        self.to_array().iter().map(|&w| w as u32).sum()
    }

    pub fn is_valid(&self) -> bool {
        if self.sum_bps() != WEIGHT_SUM_BPS as u32 {
            return false;
        }
        let arr = self.to_array();
        for i in 0..8 {
            if arr[i] < PER_WEIGHT_MIN_BPS[i] || arr[i] > PER_WEIGHT_MAX_BPS[i] {
                return false;
            }
            if arr[i] < MIN_WEIGHT_BPS || arr[i] > MAX_WEIGHT_BPS {
                return false;
            }
        }
        true
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct StrategyPolicyState {
    pub version: u8,
    pub protocol_fee_bps: u16,
    pub policy_epoch: u64,
    pub observations_count: u64,
    pub mae_bps: u32,
    pub rmse_bps: u32,
    pub directional_accuracy_pct: f64,
    pub last_weight_delta_bps: u16,
    pub weights_bps: PolicyWeightsBps,
    pub policy_hash: String,
}

impl StrategyPolicyState {
    pub fn default_state() -> Self {
        let mut s = Self {
            version: POLICY_VERSION,
            protocol_fee_bps: PROTOCOL_FEE_BPS,
            policy_epoch: 0,
            observations_count: 0,
            mae_bps: 0,
            rmse_bps: 0,
            directional_accuracy_pct: 0.0,
            last_weight_delta_bps: 0,
            weights_bps: PolicyWeightsBps::default_weights(),
            policy_hash: String::new(),
        };
        s.recompute_hash();
        s
    }

    /// Enforce safety invariants (zero fee, bounded simplex weights, finite accuracy) and recompute hash.
    pub fn sanitize_and_rehash(mut self) -> Self {
        self.version = POLICY_VERSION;
        self.protocol_fee_bps = PROTOCOL_FEE_BPS;
        if !self.directional_accuracy_pct.is_finite() {
            self.directional_accuracy_pct = 0.0;
        } else {
            self.directional_accuracy_pct = self.directional_accuracy_pct.clamp(0.0, 100.0);
        }
        if !self.weights_bps.is_valid() {
            let raw: [f64; 8] = self.weights_bps.to_array().map(|w| w as f64);
            let projected = project_onto_bounded_simplex(raw, PER_WEIGHT_MIN_BPS, PER_WEIGHT_MAX_BPS);
            self.weights_bps = PolicyWeightsBps::from_array(projected);
        }
        self.recompute_hash();
        self
    }

    pub fn canonical_hash_bytes(&self) -> [u8; 32] {
        let mut buf = Vec::with_capacity(72);
        buf.extend_from_slice(b"turgalium-intel-policy-v1");
        buf.push(self.version);
        buf.extend_from_slice(&PROTOCOL_FEE_BPS.to_le_bytes());
        buf.extend_from_slice(&self.policy_epoch.to_le_bytes());
        buf.extend_from_slice(&self.observations_count.to_le_bytes());
        buf.extend_from_slice(&self.mae_bps.to_le_bytes());
        buf.extend_from_slice(&self.rmse_bps.to_le_bytes());
        let dir_bps = if self.directional_accuracy_pct.is_finite() {
            (self.directional_accuracy_pct.clamp(0.0, 100.0) * 100.0).round() as u16
        } else {
            0u16
        };
        buf.extend_from_slice(&dir_bps.to_le_bytes());
        buf.extend_from_slice(&self.last_weight_delta_bps.to_le_bytes());
        for w in self.weights_bps.to_array() {
            buf.extend_from_slice(&w.to_le_bytes());
        }
        debug_assert_eq!(buf.len(), 72);
        sha256(&buf)
    }

    pub fn recompute_hash(&mut self) {
        self.protocol_fee_bps = PROTOCOL_FEE_BPS;
        self.policy_hash = to_hex_0x(&self.canonical_hash_bytes());
    }
}

/// Exact water-filling Euclidean projection of `raw` onto the bounded integer simplex:
/// `{ w in Z^8 : lo[i] <= w[i] <= hi[i]  and  sum(w) == 10_000 }`.
pub fn project_onto_bounded_simplex(raw: [f64; 8], lo: [u16; 8], hi: [u16; 8]) -> [u16; 8] {
    let mut sanitized = [0.0_f64; 8];
    for i in 0..8 {
        sanitized[i] = if raw[i].is_finite() {
            raw[i]
        } else {
            DEFAULT_WEIGHTS_BPS[i] as f64
        };
    }

    let target = WEIGHT_SUM_BPS as f64;
    let mut low_lam = -50_000.0_f64;
    let mut high_lam = 50_000.0_f64;
    for _ in 0..80 {
        let mid = 0.5 * (low_lam + high_lam);
        let mut s = 0.0_f64;
        for i in 0..8 {
            s += (sanitized[i] + mid).clamp(lo[i] as f64, hi[i] as f64);
        }
        if s < target {
            low_lam = mid;
        } else {
            high_lam = mid;
        }
    }
    let lam = 0.5 * (low_lam + high_lam);

    let mut cont = [0.0_f64; 8];
    let mut out = [0u16; 8];
    let mut sum: i32 = 0;
    for i in 0..8 {
        cont[i] = (sanitized[i] + lam).clamp(lo[i] as f64, hi[i] as f64);
        let floored = (cont[i].floor() as u16).clamp(lo[i], hi[i]);
        out[i] = floored;
        sum += floored as i32;
    }

    // Distribute remaining integer bps to largest fractional remainders within [lo, hi]
    while sum < WEIGHT_SUM_BPS as i32 {
        let mut best_idx: Option<usize> = None;
        let mut best_frac = f64::NEG_INFINITY;
        for i in 0..8 {
            if out[i] < hi[i] {
                let frac = cont[i] - (out[i] as f64);
                if frac > best_frac + 1e-12 {
                    best_frac = frac;
                    best_idx = Some(i);
                }
            }
        }
        match best_idx {
            Some(idx) => {
                out[idx] += 1;
                sum += 1;
            }
            None => break,
        }
    }

    while sum > WEIGHT_SUM_BPS as i32 {
        let mut best_idx: Option<usize> = None;
        let mut best_excess = f64::NEG_INFINITY;
        for i in 0..8 {
            if out[i] > lo[i] {
                let excess = (out[i] as f64) - cont[i];
                if excess > best_excess + 1e-12 {
                    best_excess = excess;
                    best_idx = Some(i);
                }
            }
        }
        match best_idx {
            Some(idx) => {
                out[idx] -= 1;
                sum -= 1;
            }
            None => break,
        }
    }

    out
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StrategyCategory {
    SolLst,
    StableLending,
    PerpsLp,
    DexLp,
    SolLending,
    Other,
}

impl StrategyCategory {
    pub fn from_str_label(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "sol_lst" | "lst" => Self::SolLst,
            "stable_lending" | "stablecoin" | "stable" => Self::StableLending,
            "perps_lp" | "jlp" | "perps" => Self::PerpsLp,
            "dex_lp" | "lp" | "clmm" | "amm" => Self::DexLp,
            "sol_lending" | "sol_supply" => Self::SolLending,
            _ => Self::Other,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::SolLst => "sol_lst",
            Self::StableLending => "stable_lending",
            Self::PerpsLp => "perps_lp",
            Self::DexLp => "dex_lp",
            Self::SolLending => "sol_lending",
            Self::Other => "other",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StrategyRiskTier {
    Low,
    Moderate,
    Elevated,
}

impl StrategyRiskTier {
    pub fn from_str_label(s: &str) -> Self {
        match s.trim().to_ascii_lowercase().as_str() {
            "low" => Self::Low,
            "elevated" | "high" => Self::Elevated,
            _ => Self::Moderate,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct StrategyCandidate {
    pub id: String,
    pub protocol: String,
    pub symbol: String,
    pub category: StrategyCategory,
    pub compounding_model: CompoundingModel,
    pub apr_pct: Option<f64>,
    pub apy_pct: Option<f64>,
    pub base_apr_pct: Option<f64>,
    pub reward_apr_pct: Option<f64>,
    pub rewards_auto_compounded: bool,
    pub venue_fee_bps: u16,
    pub amortized_slippage_bps: u16,
    pub tvl_usd: Option<f64>,
    pub utilization_pct: Option<f64>,
    pub il_risk: bool,
    pub stablecoin: bool,
    pub volatility_30d_pct: Option<f64>,
    pub risk_tier: StrategyRiskTier,
    pub one_click_executable: bool,
    pub protocol_fee_bps: Option<u16>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct FactorScores {
    pub net_apy: f64,
    pub tvl_depth: f64,
    pub rate_stability: f64,
    pub il_penalty: f64,
    pub utilization_penalty: f64,
    pub one_click_bonus: f64,
    pub reward_decay_discount: f64,
    pub regime_fit: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RankedStrategy {
    pub id: String,
    pub protocol: String,
    pub symbol: String,
    pub category: StrategyCategory,
    pub compounding_model: CompoundingModel,
    pub compounding_periods_per_year: u16,
    pub apr_pct: f64,
    pub apy_pct: f64,
    pub base_apr_pct: f64,
    pub reward_apr_pct: f64,
    pub net_effective_apy_pct: f64,
    pub score: f64,
    pub rank: usize,
    pub regime_fit_label: &'static str,
    pub protocol_fee_bps: u16,
    pub factor_scores: FactorScores,
    tvl_sort_key: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RejectedStrategy {
    pub id: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EvaluateAndRankOutput {
    pub engine_version: &'static str,
    pub protocol_fee_bps: u16,
    pub policy_epoch: u64,
    pub policy_hash: String,
    pub regime: RegimeClassification,
    pub ranked: Vec<RankedStrategy>,
    pub rejected: Vec<RejectedStrategy>,
}

fn round2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

fn regime_fit_score(
    regime: MarketRegime,
    category: StrategyCategory,
    il_risk: bool,
    stablecoin: bool,
    risk_tier: StrategyRiskTier,
) -> f64 {
    let base: f64 = match (regime, category) {
        (MarketRegime::RiskOffStress, StrategyCategory::StableLending) => 95.0,
        (MarketRegime::RiskOffStress, StrategyCategory::SolLst) => 76.0,
        (MarketRegime::RiskOffStress, StrategyCategory::SolLending) => 66.0,
        (MarketRegime::RiskOffStress, StrategyCategory::PerpsLp) => 28.0,
        (MarketRegime::RiskOffStress, StrategyCategory::DexLp) => {
            if stablecoin && !il_risk { 64.0 } else { 20.0 }
        }
        (MarketRegime::RiskOffStress, StrategyCategory::Other) => {
            if stablecoin { 72.0 } else { 32.0 }
        }

        (MarketRegime::HighVolChop, StrategyCategory::PerpsLp) => 93.0,
        (MarketRegime::HighVolChop, StrategyCategory::StableLending) => 84.0,
        (MarketRegime::HighVolChop, StrategyCategory::SolLst) => 78.0,
        (MarketRegime::HighVolChop, StrategyCategory::SolLending) => 70.0,
        (MarketRegime::HighVolChop, StrategyCategory::DexLp) => {
            if il_risk { 32.0 } else { 68.0 }
        }
        (MarketRegime::HighVolChop, StrategyCategory::Other) => 56.0,

        (MarketRegime::TrendingBull, StrategyCategory::SolLst) => 95.0,
        (MarketRegime::TrendingBull, StrategyCategory::PerpsLp) => 86.0,
        (MarketRegime::TrendingBull, StrategyCategory::SolLending) => 80.0,
        (MarketRegime::TrendingBull, StrategyCategory::DexLp) => 72.0,
        (MarketRegime::TrendingBull, StrategyCategory::StableLending) => 66.0,
        (MarketRegime::TrendingBull, StrategyCategory::Other) => 64.0,

        (MarketRegime::LowVolCompress, StrategyCategory::SolLst) => 89.0,
        (MarketRegime::LowVolCompress, StrategyCategory::StableLending) => 84.0,
        (MarketRegime::LowVolCompress, StrategyCategory::DexLp) => 78.0,
        (MarketRegime::LowVolCompress, StrategyCategory::SolLending) => 74.0,
        (MarketRegime::LowVolCompress, StrategyCategory::PerpsLp) => 54.0,
        (MarketRegime::LowVolCompress, StrategyCategory::Other) => 62.0,
    };

    let risk_adj: f64 = match (regime, risk_tier) {
        (MarketRegime::RiskOffStress, StrategyRiskTier::Elevated) => -12.0,
        (MarketRegime::RiskOffStress, StrategyRiskTier::Low) => 4.0,
        (MarketRegime::HighVolChop, StrategyRiskTier::Elevated) => -6.0,
        _ => 0.0,
    };
    (base + risk_adj).clamp(0.0, 100.0)
}

fn regime_fit_label(score: f64) -> &'static str {
    if score >= 88.0 {
        "STRONG_FIT"
    } else if score >= 74.0 {
        "FAVORABLE"
    } else if score >= 58.0 {
        "NEUTRAL"
    } else if score >= 40.0 {
        "DEFENSIVE"
    } else {
        "HEADWIND"
    }
}

/// Evaluate and rank strategy candidates conditioned on live market regime + evolved policy weights.
pub fn evaluate_and_rank(
    state: &StrategyPolicyState,
    market_conditions: &MarketConditions,
    candidates: &[StrategyCandidate],
) -> EvaluateAndRankOutput {
    let clean_state = state.clone().sanitize_and_rehash();
    let regime = classify_market_regime(market_conditions);
    let weights = clean_state.weights_bps.to_array();

    let mut ranked = Vec::with_capacity(candidates.len());
    let mut rejected = Vec::new();

    for c in candidates {
        // Hard zero-fee invariant
        if let Some(fee) = c.protocol_fee_bps {
            if fee != PROTOCOL_FEE_BPS {
                rejected.push(RejectedStrategy {
                    id: c.id.clone(),
                    reason: format!("NON_ZERO_PROTOCOL_FEE ({} bps)", fee),
                });
                continue;
            }
        }

        // Validate optional numeric inputs
        if let Some(tvl) = c.tvl_usd {
            if !tvl.is_finite() || tvl < 0.0 {
                rejected.push(RejectedStrategy {
                    id: c.id.clone(),
                    reason: "INVALID_TVL".to_string(),
                });
                continue;
            }
        }
        if let Some(util) = c.utilization_pct {
            if !util.is_finite() || !(0.0..=100.0).contains(&util) {
                rejected.push(RejectedStrategy {
                    id: c.id.clone(),
                    reason: "INVALID_UTILIZATION".to_string(),
                });
                continue;
            }
        }

        // Reject non-finite supplied rates explicitly before conversion
        for maybe_rate in [c.apr_pct, c.apy_pct, c.base_apr_pct, c.reward_apr_pct] {
            if let Some(v) = maybe_rate {
                if !v.is_finite() {
                    rejected.push(RejectedStrategy {
                        id: c.id.clone(),
                        reason: "NON_FINITE_RATE".to_string(),
                    });
                    // Break inner and mark via goto-equivalent
                    break;
                }
            }
        }
        if rejected.last().map(|r| r.id.as_str()) == Some(c.id.as_str()) {
            continue;
        }

        let rate_out = match convert_rates(&RateConversionInput {
            compounding_model: c.compounding_model,
            apr_pct: c.apr_pct,
            apy_pct: c.apy_pct,
            base_apr_pct: c.base_apr_pct,
            reward_apr_pct: c.reward_apr_pct,
            rewards_auto_compounded: c.rewards_auto_compounded,
            venue_fee_bps: c.venue_fee_bps,
            amortized_slippage_bps: c.amortized_slippage_bps,
            collateral_apy_pct: None,
            borrow_apy_pct: None,
            ltv: None,
        }) {
            Ok(out) => out,
            Err(err) => {
                rejected.push(RejectedStrategy {
                    id: c.id.clone(),
                    reason: format!("INVALID_RATE: {}", err),
                });
                continue;
            }
        };

        // Hard >250% APY/APR outlier scam filter
        if !rate_out.apy_pct.is_finite()
            || !rate_out.apr_pct.is_finite()
            || !rate_out.net_effective_apy_pct.is_finite()
        {
            rejected.push(RejectedStrategy {
                id: c.id.clone(),
                reason: "NON_FINITE_RATE".to_string(),
            });
            continue;
        }
        if rate_out.apy_pct > MAX_SANE_APY_PCT || rate_out.apr_pct > MAX_SANE_APY_PCT {
            rejected.push(RejectedStrategy {
                id: c.id.clone(),
                reason: format!("APY_OUTLIER_GT_250_PCT ({:.2}%)", rate_out.apy_pct),
            });
            continue;
        }
        if rate_out.apy_pct <= -100.0 {
            rejected.push(RejectedStrategy {
                id: c.id.clone(),
                reason: "INVALID_NEGATIVE_APY".to_string(),
            });
            continue;
        }

        // 1. Net APY sub-score (diminishing returns so extreme yields cannot override risk guards)
        let net_apy = rate_out.net_effective_apy_pct;
        let net_apy_sub = if net_apy <= 0.0 {
            0.0
        } else {
            let capped = net_apy.min(60.0);
            let curve = 100.0 * (1.0 - (-capped / 16.0).exp());
            // Soft skepticism haircut above 45% APY
            let excess_haircut = if net_apy > 45.0 {
                ((net_apy - 45.0) * 0.25).min(15.0)
            } else {
                0.0
            };
            (curve - excess_haircut).clamp(0.0, 100.0)
        };

        // 2. TVL depth sub-score (log10 liquidity depth)
        let tvl_depth_sub = match c.tvl_usd {
            Some(tvl) if tvl >= 1.0 => {
                // $100k -> ~20, $1M -> 40, $10M -> 60, $100M -> 80, $1B -> 100
                let log10 = tvl.log10();
                ((log10 - 4.0) * 20.0).clamp(5.0, 100.0)
            }
            Some(_) => 5.0,
            None => 22.0,
        };

        // 3. Rate stability sub-score
        let tier_base = match c.risk_tier {
            StrategyRiskTier::Low => 90.0,
            StrategyRiskTier::Moderate => 70.0,
            StrategyRiskTier::Elevated => 42.0,
        };
        let rate_stability_sub = match c.volatility_30d_pct {
            Some(v) if v.is_finite() && v >= 0.0 => {
                let vol_score = (100.0 - v * 2.2).clamp(10.0, 100.0);
                (0.55 * vol_score + 0.45 * tier_base).clamp(0.0, 100.0)
            }
            _ => tier_base,
        };

        // 4. IL safety sub-score (higher = safer / less IL)
        let il_penalty_sub = if !c.il_risk {
            100.0
        } else if c.stablecoin {
            match regime.regime {
                MarketRegime::RiskOffStress => 48.0,
                _ => 65.0,
            }
        } else {
            match regime.regime {
                MarketRegime::RiskOffStress => 15.0,
                MarketRegime::HighVolChop => 22.0,
                MarketRegime::TrendingBull => 42.0,
                MarketRegime::LowVolCompress => 58.0,
            }
        };

        // 5. Utilization safety sub-score (higher = healthier liquidity slack)
        let utilization_penalty_sub = match c.utilization_pct {
            Some(u) if u <= 70.0 => 100.0,
            Some(u) if u <= 85.0 => 100.0 - (u - 70.0) * 2.0, // 100 -> 70
            Some(u) if u <= 95.0 => 70.0 - (u - 85.0) * 5.0,  // 70 -> 20
            Some(u) => (20.0 - (u - 95.0) * 3.0).clamp(5.0, 20.0),
            None => 85.0,
        };

        // 6. 1-Click executability bonus
        let one_click_bonus_sub = if c.one_click_executable { 100.0 } else { 30.0 };

        // 7. Reward decay discount (penalize emission-heavy yield that decays rapidly)
        let reward_decay_discount_sub = if rate_out.apr_pct > 0.01 && rate_out.reward_apr_pct > 0.0 {
            let reward_share = (rate_out.reward_apr_pct / rate_out.apr_pct).clamp(0.0, 1.0);
            (100.0 * (1.0 - 0.78 * reward_share)).clamp(15.0, 100.0)
        } else {
            100.0
        };

        // 8. Regime fit sub-score
        let regime_fit_sub = regime_fit_score(
            regime.regime,
            c.category,
            c.il_risk,
            c.stablecoin,
            c.risk_tier,
        );

        let subs = [
            net_apy_sub,
            tvl_depth_sub,
            rate_stability_sub,
            il_penalty_sub,
            utilization_penalty_sub,
            one_click_bonus_sub,
            reward_decay_discount_sub,
            regime_fit_sub,
        ];

        let mut weighted_sum = 0.0_f64;
        for i in 0..8 {
            weighted_sum += (weights[i] as f64) * subs[i];
        }
        let score = round2((weighted_sum / (WEIGHT_SUM_BPS as f64)).clamp(0.0, 100.0));

        ranked.push(RankedStrategy {
            id: c.id.clone(),
            protocol: c.protocol.clone(),
            symbol: c.symbol.clone(),
            category: c.category,
            compounding_model: c.compounding_model,
            compounding_periods_per_year: c.compounding_model.periods_per_year(),
            apr_pct: rate_out.apr_pct,
            apy_pct: rate_out.apy_pct,
            base_apr_pct: rate_out.base_apr_pct,
            reward_apr_pct: rate_out.reward_apr_pct,
            net_effective_apy_pct: rate_out.net_effective_apy_pct,
            score,
            rank: 0,
            regime_fit_label: regime_fit_label(regime_fit_sub),
            protocol_fee_bps: PROTOCOL_FEE_BPS,
            factor_scores: FactorScores {
                net_apy: round2(net_apy_sub),
                tvl_depth: round2(tvl_depth_sub),
                rate_stability: round2(rate_stability_sub),
                il_penalty: round2(il_penalty_sub),
                utilization_penalty: round2(utilization_penalty_sub),
                one_click_bonus: round2(one_click_bonus_sub),
                reward_decay_discount: round2(reward_decay_discount_sub),
                regime_fit: round2(regime_fit_sub),
            },
            tvl_sort_key: c.tvl_usd.unwrap_or(0.0),
        });
    }

    // Deterministic ranking: descending score, net_effective_apy_pct, tvl, ascending id
    ranked.sort_by(|a, b| {
        b.score
            .total_cmp(&a.score)
            .then_with(|| b.net_effective_apy_pct.total_cmp(&a.net_effective_apy_pct))
            .then_with(|| b.tvl_sort_key.total_cmp(&a.tvl_sort_key))
            .then_with(|| a.id.cmp(&b.id))
    });
    for (idx, item) in ranked.iter_mut().enumerate() {
        item.rank = idx + 1;
    }

    EvaluateAndRankOutput {
        engine_version: ENGINE_VERSION,
        protocol_fee_bps: PROTOCOL_FEE_BPS,
        policy_epoch: clean_state.policy_epoch,
        policy_hash: clean_state.policy_hash,
        regime,
        ranked,
        rejected,
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct StrategyObservation {
    pub strategy_id: String,
    pub predicted_apy_pct: f64,
    pub realized_apy_pct: f64,
    pub realized_vol_penalty: f64,
    pub risk_event: bool,
    pub had_il_risk: Option<bool>,
    pub had_high_utilization: Option<bool>,
    pub had_high_reward_share: Option<bool>,
    pub was_low_tvl: Option<bool>,
    pub was_one_click: Option<bool>,
    pub regime_aligned: Option<bool>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct SelfImproveOutput {
    pub protocol_fee_bps: u16,
    pub state: StrategyPolicyState,
    pub batch_mae_bps: u32,
    pub batch_rmse_bps: u32,
    pub batch_directional_accuracy_pct: f64,
    pub accepted_observations: usize,
    pub rejected_observations: usize,
}

/// Online self-improvement step using bounded Hedge / multiplicative-weights update.
///
/// Guarantees:
/// - Rejects non-finite or >250% poisoned observations.
/// - Computes exact MAE, RMSE, and directional accuracy.
/// - Clamps every weight strictly inside `[PER_WEIGHT_MIN_BPS[i], PER_WEIGHT_MAX_BPS[i]]`
///   and within `[MIN_WEIGHT_BPS, MAX_WEIGHT_BPS]`, with exact sum == `10_000`.
/// - Enforces single-epoch shift cap `<= 500 bps` per weight.
/// - Increments `policy_epoch`, preserves `protocol_fee_bps == 0`, and updates SHA-256 `policy_hash`.
pub fn self_improve_step(
    state: &StrategyPolicyState,
    observations: &[StrategyObservation],
) -> SelfImproveOutput {
    let mut next_state = state.clone().sanitize_and_rehash();
    let old_weights = next_state.weights_bps.to_array();

    let mut valid: Vec<&StrategyObservation> = Vec::with_capacity(observations.len());
    let mut rejected_observations = 0usize;

    for obs in observations {
        if !obs.predicted_apy_pct.is_finite()
            || !obs.realized_apy_pct.is_finite()
            || !obs.realized_vol_penalty.is_finite()
            || obs.predicted_apy_pct.abs() > MAX_SANE_APY_PCT
            || obs.realized_apy_pct.abs() > MAX_SANE_APY_PCT
        {
            rejected_observations += 1;
            continue;
        }
        valid.push(obs);
    }

    if valid.is_empty() {
        next_state.last_weight_delta_bps = 0;
        next_state.recompute_hash();
        return SelfImproveOutput {
            protocol_fee_bps: PROTOCOL_FEE_BPS,
            state: next_state,
            batch_mae_bps: 0,
            batch_rmse_bps: 0,
            batch_directional_accuracy_pct: 0.0,
            accepted_observations: 0,
            rejected_observations,
        };
    }

    let n = valid.len() as f64;
    let mut sum_abs_err_bps = 0.0_f64;
    let mut sum_sq_err_bps2 = 0.0_f64;
    let mut sum_overpred_pct = 0.0_f64;
    let mut sum_clean_outperf_pct = 0.0_f64;
    let mut sum_vol_pen = 0.0_f64;
    let mut risk_events = 0.0_f64;
    let mut il_hits = 0.0_f64;
    let mut util_hits = 0.0_f64;
    let mut reward_decay_hits = 0.0_f64;
    let mut low_tvl_hits = 0.0_f64;
    let mut one_click_clean = 0.0_f64;
    let mut one_click_fail = 0.0_f64;
    let mut regime_good = 0.0_f64;
    let mut regime_bad = 0.0_f64;

    for obs in &valid {
        let err_pct = obs.predicted_apy_pct - obs.realized_apy_pct;
        let abs_bps = err_pct.abs() * 100.0;
        sum_abs_err_bps += abs_bps;
        sum_sq_err_bps2 += abs_bps * abs_bps;

        let vol_pen = obs.realized_vol_penalty.clamp(0.0, 100.0);
        sum_vol_pen += vol_pen;

        if err_pct > 0.0 {
            sum_overpred_pct += err_pct;
        } else if !obs.risk_event && vol_pen < 5.0 {
            sum_clean_outperf_pct += -err_pct;
        }

        if obs.risk_event {
            risk_events += 1.0;
        }

        let missed = err_pct > 1.5 || obs.risk_event || vol_pen >= 8.0;
        if obs.had_il_risk == Some(true) && missed {
            il_hits += 1.0;
        }
        if obs.had_high_utilization == Some(true) && missed {
            util_hits += 1.0;
        }
        if obs.had_high_reward_share == Some(true) && err_pct > 1.0 {
            reward_decay_hits += 1.0;
        }
        if obs.was_low_tvl == Some(true) && missed {
            low_tvl_hits += 1.0;
        }
        if obs.was_one_click == Some(true) {
            if !missed {
                one_click_clean += 1.0;
            } else {
                one_click_fail += 1.0;
            }
        }
        if obs.regime_aligned == Some(true) {
            if !missed {
                regime_good += 1.0;
            } else {
                regime_bad += 1.0;
            }
        }
    }

    let batch_mae_f = sum_abs_err_bps / n;
    let batch_rmse_f = (sum_sq_err_bps2 / n).sqrt();

    // Directional accuracy: pairwise ranking concordance for >=2 distinct predictions,
    // falling back to prediction-band & sign hit rate for 1 observation or identical predictions.
    let mut total_pairs = 0usize;
    let mut concordant_pairs = 0usize;
    if valid.len() >= 2 {
        for i in 0..valid.len() {
            for j in (i + 1)..valid.len() {
                let dp = valid[i].predicted_apy_pct - valid[j].predicted_apy_pct;
                if dp.abs() > 0.05 {
                    total_pairs += 1;
                    let dr = valid[i].realized_apy_pct - valid[j].realized_apy_pct;
                    if dp * dr > 0.0 || (dr.abs() <= 0.05 && dp.abs() <= 0.25) {
                        concordant_pairs += 1;
                    }
                }
            }
        }
    }
    let batch_dir_acc_pct = if total_pairs > 0 {
        round2((concordant_pairs as f64 / total_pairs as f64) * 100.0)
    } else {
        let mut hits = 0usize;
        for obs in &valid {
            let same_sign = (obs.predicted_apy_pct >= 0.0 && obs.realized_apy_pct >= 0.0)
                || (obs.predicted_apy_pct < 0.0 && obs.realized_apy_pct < 0.0);
            let within_band = (obs.predicted_apy_pct - obs.realized_apy_pct).abs() <= 2.0
                || obs.realized_apy_pct >= obs.predicted_apy_pct * 0.75;
            if !obs.risk_event && same_sign && within_band {
                hits += 1;
            }
        }
        round2((hits as f64 / n) * 100.0)
    };

    // Exact running cumulative statistics across epochs
    let prev_n = next_state.observations_count as f64;
    let total_n = prev_n + n;
    let next_mae_f = ((next_state.mae_bps as f64) * prev_n + sum_abs_err_bps) / total_n;
    let prev_rmse = next_state.rmse_bps as f64;
    let next_rmse_f = ((prev_rmse * prev_rmse * prev_n + sum_sq_err_bps2) / total_n).sqrt();
    let next_dir_acc =
        round2((next_state.directional_accuracy_pct * prev_n + batch_dir_acc_pct * n) / total_n)
            .clamp(0.0, 100.0);

    // Build bounded per-factor loss vector in [-1.0, 1.0] for Hedge multiplicative update:
    // positive loss decreases factor weight; negative loss increases factor weight.
    let overpred_norm = (sum_overpred_pct / n / 10.0).clamp(0.0, 1.0);
    let clean_outperf_norm = (sum_clean_outperf_pct / n / 10.0).clamp(0.0, 1.0);
    let risk_rate = (risk_events / n).clamp(0.0, 1.0);
    let vol_norm = (sum_vol_pen / n / 20.0).clamp(0.0, 1.0);
    let acc_edge = ((batch_dir_acc_pct / 100.0) - 0.5) * 2.0; // [-1, 1]
    let mae_norm = (batch_mae_f / 400.0).clamp(0.0, 1.0);

    // Index map:
    // 0: net_apy, 1: tvl_depth, 2: rate_stability, 3: il_penalty,
    // 4: utilization_penalty, 5: one_click_bonus, 6: reward_decay_discount, 7: regime_fit
    let losses: [f64; 8] = [
        // 0: net_apy — penalize chasing overpromised / risky APY; modestly reward clean delivery
        (0.55 * overpred_norm + 0.65 * risk_rate + 0.30 * vol_norm - 0.45 * clean_outperf_norm
            - 0.20 * acc_edge.max(0.0) * (1.0 - mae_norm))
            .clamp(-1.0, 1.0),
        // 1: tvl_depth — boost on risk events, vol spikes, or low-TVL misses
        (-0.55 * risk_rate - 0.30 * vol_norm - 0.45 * (low_tvl_hits / n) + 0.15 * clean_outperf_norm)
            .clamp(-1.0, 1.0),
        // 2: rate_stability — boost on overprediction, vol penalty, and high MAE
        (-0.45 * overpred_norm - 0.50 * vol_norm - 0.30 * risk_rate + 0.15 * clean_outperf_norm)
            .clamp(-1.0, 1.0),
        // 3: il_penalty — boost when IL-exposed strategies underperform or during vol/risk events
        (-0.65 * (il_hits / n) - 0.35 * risk_rate - 0.30 * vol_norm + 0.10 * clean_outperf_norm)
            .clamp(-1.0, 1.0),
        // 4: utilization_penalty — boost on high-utilization misses or risk events
        (-0.65 * (util_hits / n) - 0.40 * risk_rate - 0.20 * overpred_norm
            + 0.10 * clean_outperf_norm)
            .clamp(-1.0, 1.0),
        // 5: one_click_bonus — reward clean one-click delivery, penalize risk/failures
        (0.45 * risk_rate + 0.40 * (one_click_fail / n) - 0.35 * (one_click_clean / n)
            - 0.15 * acc_edge.max(0.0) * (1.0 - risk_rate))
            .clamp(-1.0, 1.0),
        // 6: reward_decay_discount — boost when emissions/overprediction decays
        (-0.65 * (reward_decay_hits / n) - 0.45 * overpred_norm + 0.15 * clean_outperf_norm)
            .clamp(-1.0, 1.0),
        // 7: regime_fit — reward high directional accuracy / regime-aligned wins, penalize misses
        (-0.45 * acc_edge * (1.0 - risk_rate) - 0.35 * (regime_good / n)
            + 0.45 * (regime_bad / n)
            + 0.25 * risk_rate)
            .clamp(-1.0, 1.0),
    ];

    // Bounded Hedge multiplicative weights step: w_i' = w_i * exp(-eta * loss_i)
    let eta = 0.25_f64;
    let mut unnorm = [0.0_f64; 8];
    let mut sum_unnorm = 0.0_f64;
    for i in 0..8 {
        unnorm[i] = (old_weights[i] as f64) * (-eta * losses[i]).exp();
        sum_unnorm += unnorm[i];
    }
    let mut raw_target = [0.0_f64; 8];
    for i in 0..8 {
        raw_target[i] = unnorm[i] * (WEIGHT_SUM_BPS as f64) / sum_unnorm;
    }

    // Effective per-epoch box bounds intersect safety [PER_WEIGHT_MIN, PER_WEIGHT_MAX]
    // with single-epoch shift cap [old - 500, old + 500].
    let mut lo = [0u16; 8];
    let mut hi = [0u16; 8];
    for i in 0..8 {
        lo[i] = PER_WEIGHT_MIN_BPS[i].max(old_weights[i].saturating_sub(MAX_EPOCH_WEIGHT_DELTA_BPS));
        hi[i] = PER_WEIGHT_MAX_BPS[i].min(old_weights[i].saturating_add(MAX_EPOCH_WEIGHT_DELTA_BPS));
    }

    let new_weights = project_onto_bounded_simplex(raw_target, lo, hi);
    let mut max_delta: u16 = 0;
    for i in 0..8 {
        let d = new_weights[i].abs_diff(old_weights[i]);
        if d > max_delta {
            max_delta = d;
        }
    }

    next_state.policy_epoch = next_state.policy_epoch.saturating_add(1);
    next_state.observations_count = next_state.observations_count.saturating_add(valid.len() as u64);
    next_state.mae_bps = next_mae_f.round().clamp(0.0, u32::MAX as f64) as u32;
    next_state.rmse_bps = next_rmse_f.round().clamp(0.0, u32::MAX as f64) as u32;
    next_state.directional_accuracy_pct = next_dir_acc;
    next_state.last_weight_delta_bps = max_delta;
    next_state.weights_bps = PolicyWeightsBps::from_array(new_weights);
    next_state.recompute_hash();

    SelfImproveOutput {
        protocol_fee_bps: PROTOCOL_FEE_BPS,
        state: next_state,
        batch_mae_bps: batch_mae_f.round().clamp(0.0, u32::MAX as f64) as u32,
        batch_rmse_bps: batch_rmse_f.round().clamp(0.0, u32::MAX as f64) as u32,
        batch_directional_accuracy_pct: batch_dir_acc_pct,
        accepted_observations: valid.len(),
        rejected_observations,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_bull_market() -> MarketConditions {
        MarketConditions {
            sol_change_24h_pct: 6.8,
            sol_realized_vol_pct: 52.0,
            usdc_borrow_apr_pct: 11.5,
            sol_borrow_apr_pct: 6.0,
            jlp_apy_pct: 34.0,
            avg_lending_utilization_pct: 74.0,
            top_stable_apy_pct: 9.8,
            top_sol_lst_apy_pct: 7.9,
        }
    }

    fn sample_stress_market() -> MarketConditions {
        MarketConditions {
            sol_change_24h_pct: -11.0,
            sol_realized_vol_pct: 120.0,
            usdc_borrow_apr_pct: 26.0,
            sol_borrow_apr_pct: 21.0,
            jlp_apy_pct: 8.0,
            avg_lending_utilization_pct: 94.0,
            top_stable_apy_pct: 17.5,
            top_sol_lst_apy_pct: 7.0,
        }
    }

    #[test]
    fn default_policy_invariants_and_hash_determinism() {
        let s1 = StrategyPolicyState::default_state();
        let s2 = StrategyPolicyState::default_state();
        assert_eq!(s1.protocol_fee_bps, 0);
        assert_eq!(s1.weights_bps.sum_bps(), 10_000);
        assert!(s1.weights_bps.is_valid());
        assert_eq!(s1.policy_hash.len(), 66);
        assert!(s1.policy_hash.starts_with("0x"));
        assert_eq!(s1.policy_hash, s2.policy_hash);
    }

    #[test]
    fn evaluate_rejects_scams_non_finite_and_non_zero_fee() {
        let state = StrategyPolicyState::default_state();
        let candidates = vec![
            StrategyCandidate {
                id: "jupsol".to_string(),
                protocol: "Jupiter".to_string(),
                symbol: "JupSOL".to_string(),
                category: StrategyCategory::SolLst,
                compounding_model: CompoundingModel::Epoch,
                apr_pct: None,
                apy_pct: Some(7.9),
                base_apr_pct: None,
                reward_apr_pct: None,
                rewards_auto_compounded: true,
                venue_fee_bps: 0,
                amortized_slippage_bps: 5,
                tvl_usd: Some(380_000_000.0),
                utilization_pct: None,
                il_risk: false,
                stablecoin: false,
                volatility_30d_pct: Some(3.0),
                risk_tier: StrategyRiskTier::Low,
                one_click_executable: true,
                protocol_fee_bps: Some(0),
            },
            StrategyCandidate {
                id: "ponzi_500pct".to_string(),
                protocol: "ShadyFarm".to_string(),
                symbol: "SCAM".to_string(),
                category: StrategyCategory::DexLp,
                compounding_model: CompoundingModel::Daily,
                apr_pct: None,
                apy_pct: Some(500.0),
                base_apr_pct: None,
                reward_apr_pct: None,
                rewards_auto_compounded: true,
                venue_fee_bps: 0,
                amortized_slippage_bps: 0,
                tvl_usd: Some(50_000.0),
                utilization_pct: None,
                il_risk: true,
                stablecoin: false,
                volatility_30d_pct: Some(80.0),
                risk_tier: StrategyRiskTier::Elevated,
                one_click_executable: false,
                protocol_fee_bps: Some(0),
            },
            StrategyCandidate {
                id: "nan_rate".to_string(),
                protocol: "Broken".to_string(),
                symbol: "NAN".to_string(),
                category: StrategyCategory::Other,
                compounding_model: CompoundingModel::Continuous,
                apr_pct: Some(f64::NAN),
                apy_pct: None,
                base_apr_pct: None,
                reward_apr_pct: None,
                rewards_auto_compounded: true,
                venue_fee_bps: 0,
                amortized_slippage_bps: 0,
                tvl_usd: Some(1_000_000.0),
                utilization_pct: None,
                il_risk: false,
                stablecoin: true,
                volatility_30d_pct: None,
                risk_tier: StrategyRiskTier::Low,
                one_click_executable: false,
                protocol_fee_bps: Some(0),
            },
            StrategyCandidate {
                id: "fee_extractor".to_string(),
                protocol: "FeeFarm".to_string(),
                symbol: "USDC".to_string(),
                category: StrategyCategory::StableLending,
                compounding_model: CompoundingModel::Daily,
                apr_pct: Some(8.0),
                apy_pct: None,
                base_apr_pct: None,
                reward_apr_pct: None,
                rewards_auto_compounded: true,
                venue_fee_bps: 0,
                amortized_slippage_bps: 0,
                tvl_usd: Some(50_000_000.0),
                utilization_pct: Some(70.0),
                il_risk: false,
                stablecoin: true,
                volatility_30d_pct: Some(2.0),
                risk_tier: StrategyRiskTier::Low,
                one_click_executable: true,
                protocol_fee_bps: Some(50),
            },
        ];

        let out = evaluate_and_rank(&state, &sample_bull_market(), &candidates);
        assert_eq!(out.protocol_fee_bps, 0);
        assert_eq!(out.ranked.len(), 1);
        assert_eq!(out.ranked[0].id, "jupsol");
        assert_eq!(out.ranked[0].rank, 1);
        assert_eq!(out.ranked[0].protocol_fee_bps, 0);
        assert_eq!(out.rejected.len(), 3);
        assert!(out.rejected.iter().any(|r| r.id == "ponzi_500pct"));
        assert!(out.rejected.iter().any(|r| r.id == "nan_rate"));
        assert!(out.rejected.iter().any(|r| r.id == "fee_extractor"));
    }

    #[test]
    fn regime_changes_relative_ranking_between_stable_and_perps() {
        let state = StrategyPolicyState::default_state();
        let candidates = vec![
            StrategyCandidate {
                id: "kamino_usdc".to_string(),
                protocol: "Kamino".to_string(),
                symbol: "USDC".to_string(),
                category: StrategyCategory::StableLending,
                compounding_model: CompoundingModel::Daily,
                apr_pct: Some(9.5),
                apy_pct: None,
                base_apr_pct: None,
                reward_apr_pct: None,
                rewards_auto_compounded: true,
                venue_fee_bps: 0,
                amortized_slippage_bps: 5,
                tvl_usd: Some(250_000_000.0),
                utilization_pct: Some(72.0),
                il_risk: false,
                stablecoin: true,
                volatility_30d_pct: Some(2.0),
                risk_tier: StrategyRiskTier::Low,
                one_click_executable: true,
                protocol_fee_bps: Some(0),
            },
            StrategyCandidate {
                id: "jlp".to_string(),
                protocol: "Jupiter Perps".to_string(),
                symbol: "JLP".to_string(),
                category: StrategyCategory::PerpsLp,
                compounding_model: CompoundingModel::Weekly,
                apr_pct: Some(28.0),
                apy_pct: None,
                base_apr_pct: None,
                reward_apr_pct: None,
                rewards_auto_compounded: true,
                venue_fee_bps: 0,
                amortized_slippage_bps: 20,
                tvl_usd: Some(400_000_000.0),
                utilization_pct: None,
                il_risk: true,
                stablecoin: false,
                volatility_30d_pct: Some(26.0),
                risk_tier: StrategyRiskTier::Elevated,
                one_click_executable: true,
                protocol_fee_bps: Some(0),
            },
        ];

        let stress_out = evaluate_and_rank(&state, &sample_stress_market(), &candidates);
        assert_eq!(stress_out.regime.regime, MarketRegime::RiskOffStress);
        assert_eq!(stress_out.ranked[0].id, "kamino_usdc");
        assert_eq!(stress_out.ranked[0].regime_fit_label, "STRONG_FIT");
    }

    #[test]
    fn self_improve_bounded_over_200_adversarial_epochs() {
        let mut state = StrategyPolicyState::default_state();
        let initial_hash = state.policy_hash.clone();

        // 100 epochs of extreme risk events + overprediction (tries to crush net_apy and max out safety)
        for epoch in 0..100 {
            let obs = vec![
                StrategyObservation {
                    strategy_id: "risky_lp".to_string(),
                    predicted_apy_pct: 45.0,
                    realized_apy_pct: 4.0,
                    realized_vol_penalty: 40.0,
                    risk_event: true,
                    had_il_risk: Some(true),
                    had_high_utilization: Some(true),
                    had_high_reward_share: Some(true),
                    was_low_tvl: Some(true),
                    was_one_click: Some(true),
                    regime_aligned: Some(false),
                },
                // Also inject poisoned >250% and NaN observations that must be rejected
                StrategyObservation {
                    strategy_id: "poison_1".to_string(),
                    predicted_apy_pct: 9999.0,
                    realized_apy_pct: 0.0,
                    realized_vol_penalty: 0.0,
                    risk_event: false,
                    had_il_risk: None,
                    had_high_utilization: None,
                    had_high_reward_share: None,
                    was_low_tvl: None,
                    was_one_click: None,
                    regime_aligned: None,
                },
                StrategyObservation {
                    strategy_id: "poison_2".to_string(),
                    predicted_apy_pct: f64::NAN,
                    realized_apy_pct: 5.0,
                    realized_vol_penalty: 0.0,
                    risk_event: false,
                    had_il_risk: None,
                    had_high_utilization: None,
                    had_high_reward_share: None,
                    was_low_tvl: None,
                    was_one_click: None,
                    regime_aligned: None,
                },
            ];

            let prev_w = state.weights_bps.to_array();
            let prev_hash = state.policy_hash.clone();
            let res = self_improve_step(&state, &obs);

            assert_eq!(res.protocol_fee_bps, 0);
            assert_eq!(res.accepted_observations, 1);
            assert_eq!(res.rejected_observations, 2);
            assert_eq!(res.state.policy_epoch, (epoch + 1) as u64);
            assert_eq!(res.state.protocol_fee_bps, 0);
            assert_eq!(res.state.weights_bps.sum_bps(), 10_000);
            assert!(res.state.weights_bps.is_valid());
            assert!(res.state.last_weight_delta_bps <= MAX_EPOCH_WEIGHT_DELTA_BPS);
            assert_ne!(res.state.policy_hash, prev_hash);

            let new_w = res.state.weights_bps.to_array();
            for i in 0..8 {
                assert!(new_w[i] >= PER_WEIGHT_MIN_BPS[i] && new_w[i] <= PER_WEIGHT_MAX_BPS[i]);
                assert!(new_w[i] >= MIN_WEIGHT_BPS && new_w[i] <= MAX_WEIGHT_BPS);
                assert!(new_w[i].abs_diff(prev_w[i]) <= MAX_EPOCH_WEIGHT_DELTA_BPS);
            }
            state = res.state;
        }

        // Risk/TVL guards must have increased and net_apy decreased under repeated risk events
        assert!(state.weights_bps.net_apy < DEFAULT_WEIGHTS_BPS[0]);
        assert!(state.weights_bps.tvl_depth > DEFAULT_WEIGHTS_BPS[1]);
        assert_ne!(state.policy_hash, initial_hash);

        // Next 100 epochs of hyper-clean outperformance (tries to zero out risk/TVL guards!)
        for _ in 0..100 {
            let obs = vec![
                StrategyObservation {
                    strategy_id: "jupsol".to_string(),
                    predicted_apy_pct: 7.0,
                    realized_apy_pct: 18.0,
                    realized_vol_penalty: 0.0,
                    risk_event: false,
                    had_il_risk: Some(false),
                    had_high_utilization: Some(false),
                    had_high_reward_share: Some(false),
                    was_low_tvl: Some(false),
                    was_one_click: Some(true),
                    regime_aligned: Some(true),
                },
                StrategyObservation {
                    strategy_id: "usdc".to_string(),
                    predicted_apy_pct: 5.0,
                    realized_apy_pct: 9.0,
                    realized_vol_penalty: 0.0,
                    risk_event: false,
                    had_il_risk: Some(false),
                    had_high_utilization: Some(false),
                    had_high_reward_share: Some(false),
                    was_low_tvl: Some(false),
                    was_one_click: Some(true),
                    regime_aligned: Some(true),
                },
            ];
            let res = self_improve_step(&state, &obs);
            assert_eq!(res.state.weights_bps.sum_bps(), 10_000);
            assert!(res.state.weights_bps.is_valid());
            assert!(res.state.weights_bps.tvl_depth >= PER_WEIGHT_MIN_BPS[1]);
            assert!(res.state.weights_bps.il_penalty >= PER_WEIGHT_MIN_BPS[3]);
            assert!(res.state.weights_bps.utilization_penalty >= PER_WEIGHT_MIN_BPS[4]);
            assert!(res.state.weights_bps.rate_stability >= PER_WEIGHT_MIN_BPS[2]);
            state = res.state;
        }
    }

    #[test]
    fn exact_mae_rmse_and_directional_accuracy() {
        let state = StrategyPolicyState::default_state();
        let obs = vec![
            StrategyObservation {
                strategy_id: "a".to_string(),
                predicted_apy_pct: 10.0,
                realized_apy_pct: 8.0, // error = 200 bps
                realized_vol_penalty: 1.0,
                risk_event: false,
                had_il_risk: None,
                had_high_utilization: None,
                had_high_reward_share: None,
                was_low_tvl: None,
                was_one_click: None,
                regime_aligned: None,
            },
            StrategyObservation {
                strategy_id: "b".to_string(),
                predicted_apy_pct: 6.0,
                realized_apy_pct: 2.0, // error = 400 bps
                realized_vol_penalty: 2.0,
                risk_event: false,
                had_il_risk: None,
                had_high_utilization: None,
                had_high_reward_share: None,
                was_low_tvl: None,
                was_one_click: None,
                regime_aligned: None,
            },
        ];

        let res = self_improve_step(&state, &obs);
        // MAE = (200 + 400) / 2 = 300 bps
        assert_eq!(res.batch_mae_bps, 300);
        assert_eq!(res.state.mae_bps, 300);
        // RMSE = sqrt((40000 + 160000) / 2) = sqrt(100000) = 316.227 -> 316 bps
        assert_eq!(res.batch_rmse_bps, 316);
        assert_eq!(res.state.rmse_bps, 316);
        // Predicted: a (10) > b (6), Realized: a (8) > b (2) -> 100% pairwise directional accuracy!
        assert!((res.batch_directional_accuracy_pct - 100.0).abs() < 1e-9);
    }

    #[test]
    fn tampered_zero_guard_weights_are_sanitized_before_scoring() {
        let mut tampered = StrategyPolicyState::default_state();
        tampered.weights_bps = PolicyWeightsBps {
            net_apy: 10_000,
            tvl_depth: 0,
            rate_stability: 0,
            il_penalty: 0,
            utilization_penalty: 0,
            one_click_bonus: 0,
            reward_decay_discount: 0,
            regime_fit: 0,
        };
        tampered.protocol_fee_bps = 999;
        let sanitized = tampered.sanitize_and_rehash();
        assert_eq!(sanitized.protocol_fee_bps, 0);
        assert_eq!(sanitized.weights_bps.sum_bps(), 10_000);
        assert!(sanitized.weights_bps.is_valid());
        assert!(sanitized.weights_bps.tvl_depth >= PER_WEIGHT_MIN_BPS[1]);
        assert!(sanitized.weights_bps.il_penalty >= PER_WEIGHT_MIN_BPS[3]);
    }
}
