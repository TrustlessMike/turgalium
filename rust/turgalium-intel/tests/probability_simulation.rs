//! Deterministic 10,000-Path Stochastic Monte Carlo + Markov Regime-Switching
//! Probability Simulation Suite for `turgalium-intel`.
//!
//! # Transparency & Simulation Assumptions (No Fabricated Live Claims)
//! All figures produced by this test suite are **synthetic Monte Carlo simulation
//! outputs** derived from explicitly parameterized stochastic models exercising
//! `turgalium_intel::{policy, rates, regime}` with `PROTOCOL_FEE_BPS == 0`.
//! They do NOT claim guaranteed future APYs or live historical backtest returns.
//!
//! ## Model Assumptions
//! - **Paths & Horizons**: 10,000 independent daily-step paths (`NUM_PATHS = 10_000`)
//!   evaluated at 30D, 90D, 365D, and 1,095D (3Y) on $10,000 initial principal.
//! - **PRNG**: Deterministic `SplitMix64` seeding `Xoshiro256StarStar` (`xoshiro256**`)
//!   with cached Box-Muller standard normal sampler (`u1` strictly bounded in `(0, 1)`).
//!   Zero external crates.
//! - **Markov Regime Chain**: 4-state daily chain over `HIGH_VOL_CHOP`, `TRENDING_BULL`,
//!   `RISK_OFF_STRESS`, and `LOW_VOL_COMPRESS`, initialized from the stationary
//!   distribution of `MARKOV_TRANSITIONS` (mean dwell times ~14–29 days).
//! - **SOL Jump-Diffusion & Volatility Shocks**: Regime-dependent GBM daily log-returns
//!   with stochastic volatility multipliers and Merton-style Poisson jumps calibrated
//!   with exact jump-drift accounting so total regime drift matches realistic Solana
//!   cycle dynamics (~+15%/yr unconditional arithmetic drift, ~64% annualized volatility).
//! - **Rate Dynamics**: Ornstein-Uhlenbeck (AR(1)) mean-reverting on-chain APRs, borrow
//!   rates, and lending utilization with utilization-driven rate compression in
//!   `LOW_VOL_COMPRESS` and borrow/slippage stress in `RISK_OFF_STRESS`. All APR->APY
//!   and fee conversions run through `turgalium_intel::rates`.
//! - **Zero-Lookahead Rebalancing**: `Turgalium Regime-Adaptive AI` rebalances strictly
//!   on a fixed 10-day calendar cadence (never peeking at latent Markov transitions or
//!   future returns), passing ONLY trailing realized price/volatility observables and
//!   current on-chain rates into `turgalium_intel::policy::evaluate_and_rank`, paying
//!   5 bps turnover slippage at period close, and holding new weights for the next period.
//! - **Strategies Modeled**:
//!   1. `tgUSDC`: Zero-IL high-yield USDC stables (0% protocol fee, daily-compounded via
//!      `CompoundingModel::Continuous` net effective APY, tiny OU peg/liquidity microstructure
//!      jitter ±2.5 bps/day widening to ±6 bps/day in stress).
//!   2. `tgVOL`: 85% Jupiter Perps JLP fee engine + 15% USD buffer (0% protocol fee,
//!      `CompoundingModel::Daily`, effective SOL basket beta ~0.238 + 5% annualized trader
//!      PnL noise with mild stress skew).
//!   3. `tgSOL`: Peak SOL LST (`CompoundingModel::Epoch`, 0% protocol fee, full 1.0x SOL
//!      spot exposure + staking/MEV yield).
//!   4. `Turgalium Regime-Adaptive AI`: Calendar-rebalanced every 10 days by live
//!      `turgalium_intel::policy::evaluate_and_rank` using score-tilted risk-budgeted
//!      weights across zero-IL 1-click Turgalium vaults with 5 bps turnover slippage and
//!      strict `PROTOCOL_FEE_BPS == 0`.
//!   5. `15%-Fee Curator Vault`: Identical underlying asset/price/shock path as `tgVOL`,
//!      charging a 1,500 bps (15%) curator fee on gross yield accrual via
//!      `compute_net_effective_apy_pct(..., 1_500, ...)`.
//!   6. `Volatile IL DEX LP`: 50/50 SOL-USDC concentrated DEX CLMM starting at 42% headline
//!      APR (20% base + 22% non-compounded emissions), subject to exponential reward decay,
//!      exact CPMM `sqrt(S_t/S_0)` divergence, concentrated CLMM gamma IL drag, out-of-range
//!      fee downtime, 25 bps venue fee, and 40 bps amortized slippage.
//!   7. `3.2% Basic Passive Savings`: Constant 3.2% nominal APR compounded daily via
//!      `apr_to_apy_pct(3.2, CompoundingModel::Daily)`, zero fee, zero drawdown.

use turgalium_intel::policy::{
    evaluate_and_rank, StrategyCandidate, StrategyCategory, StrategyPolicyState, StrategyRiskTier,
};
use turgalium_intel::rates::{
    apr_to_apy_pct, compute_net_effective_apy_pct, CompoundingModel, PROTOCOL_FEE_BPS,
};
use turgalium_intel::regime::{classify_market_regime, MarketConditions, MarketRegime};

const NUM_PATHS: usize = 10_000;
const INITIAL_PRINCIPAL_USD: f64 = 10_000.0;
const MASTER_SEED: u64 = 0x5455_5247_414C_4955; // "TURGALIU"
const HORIZONS: [usize; 4] = [30, 90, 365, 1095];
const MAX_DAYS: usize = 1095;
const REBALANCE_PERIOD_DAYS: usize = 10;
const REBALANCE_SLIPPAGE_BPS: f64 = 5.0;
const SAVINGS_APR_PCT: f64 = 3.2;
const CURATOR_FEE_BPS: u16 = 1_500;
const NUM_STRATEGIES: usize = 7;

const STRATEGY_NAMES: [&str; NUM_STRATEGIES] = [
    "tgUSDC (No-IL Stables, 0% fee)",
    "tgVOL (85% JLP + 15% USD, 0%)",
    "tgSOL (Peak SOL LST, 0% fee)",
    "Turgalium Regime-Adaptive AI",
    "15%-Fee Curator Vault (tgVOL)",
    "Volatile IL DEX LP (42% head)",
    "3.2% Basic Passive Savings",
];

const IDX_TG_USDC: usize = 0;
const IDX_TG_VOL: usize = 1;
const IDX_TG_SOL: usize = 2;
const IDX_TG_AI: usize = 3;
const IDX_CURATOR: usize = 4;
const IDX_DEX_LP: usize = 5;
const IDX_SAVINGS: usize = 6;

/// Daily Markov transition probabilities P(next = j | current = i).
/// State indices match `MarketRegime::code()`:
/// 0 = HighVolChop, 1 = TrendingBull, 2 = RiskOffStress, 3 = LowVolCompress.
const MARKOV_TRANSITIONS: [[f64; 4]; 4] = [
    // From HighVolChop (mean dwell 20.0d)
    [0.950, 0.020, 0.015, 0.015],
    // From TrendingBull (mean dwell 28.6d)
    [0.020, 0.965, 0.007, 0.008],
    // From RiskOffStress (mean dwell 14.3d)
    [0.042, 0.012, 0.930, 0.016],
    // From LowVolCompress (mean dwell 25.0d)
    [0.016, 0.018, 0.006, 0.960],
];

// ============================================================================
// Deterministic PRNG: SplitMix64 + Xoshiro256** + Box-Muller Normal Sampler
// ============================================================================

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
}

struct Rng {
    s: [u64; 4],
    spare_normal: Option<f64>,
}

impl Rng {
    fn from_seed(seed: u64) -> Self {
        let mut sm = SplitMix64::new(seed);
        let s = [sm.next_u64(), sm.next_u64(), sm.next_u64(), sm.next_u64()];
        Self {
            s,
            spare_normal: None,
        }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        let result = (self.s[1].wrapping_mul(5)).rotate_left(7).wrapping_mul(9);
        let t = self.s[1] << 17;

        self.s[2] ^= self.s[0];
        self.s[3] ^= self.s[1];
        self.s[1] ^= self.s[2];
        self.s[0] ^= self.s[3];

        self.s[2] ^= t;
        self.s[3] = self.s[3].rotate_left(45);

        result
    }

    /// Uniform float strictly in `(0.0, 1.0)` using 53 bits of entropy.
    #[inline]
    fn next_open01(&mut self) -> f64 {
        let mantissa = self.next_u64() >> 11; // 0 .. 2^53 - 1
        ((mantissa as f64) + 0.5) * (1.0 / ((1u64 << 53) as f64))
    }

    /// Standard normal `N(0, 1)` via Box-Muller transform with cached spare variate.
    #[inline]
    fn next_normal(&mut self) -> f64 {
        if let Some(z) = self.spare_normal.take() {
            return z;
        }
        let u1 = self.next_open01(); // strictly in (0, 1), so ln(u1) is always finite < 0
        let u2 = self.next_open01();
        let r = (-2.0 * u1.ln()).sqrt();
        let theta = std::f64::consts::TAU * u2;
        self.spare_normal = Some(r * theta.sin());
        r * theta.cos()
    }
}

// ============================================================================
// Markov Helpers & Regime Parameters
// ============================================================================

fn regime_from_index(idx: usize) -> MarketRegime {
    match idx {
        0 => MarketRegime::HighVolChop,
        1 => MarketRegime::TrendingBull,
        2 => MarketRegime::RiskOffStress,
        _ => MarketRegime::LowVolCompress,
    }
}

fn compute_stationary_distribution() -> [f64; 4] {
    let mut dist = [0.25_f64; 4];
    for _ in 0..500 {
        let mut next = [0.0_f64; 4];
        for i in 0..4 {
            for j in 0..4 {
                next[j] += dist[i] * MARKOV_TRANSITIONS[i][j];
            }
        }
        dist = next;
    }
    dist
}

fn sample_categorical(probs: &[f64; 4], u: f64) -> usize {
    let mut acc = 0.0;
    for (idx, &p) in probs.iter().enumerate() {
        acc += p;
        if u <= acc {
            return idx;
        }
    }
    3
}

struct RegimeParams {
    /// Target total annualized SOL arithmetic drift (jump drift is compensated inside step).
    sol_total_drift_ann: f64,
    sol_vol_ann: f64,
    jump_prob_daily: f64,
    jump_mean_log: f64,
    jump_std_log: f64,
    usdc_apr_target: f64,
    jlp_apr_target: f64,
    lst_apr_target: f64,
    dex_base_apr_target: f64,
    dex_reward_decay_daily: f64,
    util_target: f64,
    usdc_borrow_target: f64,
    sol_borrow_target: f64,
    /// Characteristic 24h SOL move (%) for classifier calibration test & day-0 initialization.
    char_sol_24h_pct: f64,
    char_vol_pct: f64,
    usdc_peg_jitter_daily: f64,
    jlp_trader_skew_daily: f64,
}

fn regime_params(regime: usize) -> RegimeParams {
    match regime {
        // 0: HIGH_VOL_CHOP — elevated two-way volatility, high perp fee capture
        0 => RegimeParams {
            sol_total_drift_ann: 0.05,
            sol_vol_ann: 0.74,
            jump_prob_daily: 0.012,
            jump_mean_log: -0.015,
            jump_std_log: 0.030,
            usdc_apr_target: 10.2,
            jlp_apr_target: 36.5,
            lst_apr_target: 7.1,
            dex_base_apr_target: 24.0,
            dex_reward_decay_daily: 0.0045,
            util_target: 73.0,
            usdc_borrow_target: 9.5,
            sol_borrow_target: 5.5,
            char_sol_24h_pct: -0.6,
            char_vol_pct: 84.0,
            usdc_peg_jitter_daily: 0.00025,
            jlp_trader_skew_daily: 0.0,
        },
        // 1: TRENDING_BULL — strong SOL momentum, elevated borrow & perp demand
        1 => RegimeParams {
            sol_total_drift_ann: 0.55,
            sol_vol_ann: 0.54,
            jump_prob_daily: 0.008,
            jump_mean_log: 0.015,
            jump_std_log: 0.025,
            usdc_apr_target: 11.4,
            jlp_apr_target: 32.0,
            lst_apr_target: 7.8,
            dex_base_apr_target: 22.0,
            dex_reward_decay_daily: 0.0035,
            util_target: 78.0,
            usdc_borrow_target: 12.2,
            sol_borrow_target: 6.4,
            char_sol_24h_pct: 5.8,
            char_vol_pct: 54.0,
            usdc_peg_jitter_daily: 0.00020,
            jlp_trader_skew_daily: 0.0,
        },
        // 2: RISK_OFF_STRESS — sharp drawdowns, liquidity crunch, spiking borrow rates
        2 => RegimeParams {
            sol_total_drift_ann: -0.65,
            sol_vol_ann: 0.98,
            jump_prob_daily: 0.032,
            jump_mean_log: -0.052,
            jump_std_log: 0.032,
            usdc_apr_target: 8.2,
            jlp_apr_target: 14.0,
            lst_apr_target: 6.0,
            dex_base_apr_target: 11.0,
            dex_reward_decay_daily: 0.0095,
            util_target: 93.0,
            usdc_borrow_target: 25.0,
            sol_borrow_target: 20.0,
            char_sol_24h_pct: -10.5,
            char_vol_pct: 115.0,
            usdc_peg_jitter_daily: 0.00060,
            jlp_trader_skew_daily: -0.00030,
        },
        // 3: LOW_VOL_COMPRESS — muted vol, rate compression, ample lending slack
        _ => RegimeParams {
            sol_total_drift_ann: 0.10,
            sol_vol_ann: 0.32,
            jump_prob_daily: 0.002,
            jump_mean_log: 0.0,
            jump_std_log: 0.015,
            usdc_apr_target: 6.0,
            jlp_apr_target: 16.5,
            lst_apr_target: 6.4,
            dex_base_apr_target: 10.5,
            dex_reward_decay_daily: 0.0065,
            util_target: 52.0,
            usdc_borrow_target: 4.6,
            sol_borrow_target: 2.9,
            char_sol_24h_pct: 0.3,
            char_vol_pct: 31.0,
            usdc_peg_jitter_daily: 0.00018,
            jlp_trader_skew_daily: 0.0,
        },
    }
}

// ============================================================================
// Strategy Evaluation & AI Allocation via `turgalium_intel::policy`
// ============================================================================

fn build_live_candidates(
    usdc_apr: f64,
    jlp_apr: f64,
    lst_apr: f64,
    dex_base_apr: f64,
    dex_reward_apr: f64,
    util_pct: f64,
    sol_vol_obs: f64,
    usdc_slippage_bps: u16,
) -> [StrategyCandidate; 4] {
    [
        StrategyCandidate {
            id: "tg-usdc".to_string(),
            protocol: "Turgalium Stables".to_string(),
            symbol: "tgUSDC".to_string(),
            category: StrategyCategory::StableLending,
            compounding_model: CompoundingModel::Continuous,
            apr_pct: None,
            apy_pct: None,
            base_apr_pct: Some(usdc_apr),
            reward_apr_pct: Some(0.0),
            rewards_auto_compounded: true,
            venue_fee_bps: 0,
            amortized_slippage_bps: usdc_slippage_bps,
            tvl_usd: Some(65_000_000.0),
            utilization_pct: Some(util_pct.clamp(10.0, 99.0)),
            il_risk: false,
            stablecoin: true,
            volatility_30d_pct: Some(0.5),
            risk_tier: StrategyRiskTier::Low,
            one_click_executable: true,
            protocol_fee_bps: Some(PROTOCOL_FEE_BPS),
        },
        StrategyCandidate {
            id: "tg-vol".to_string(),
            protocol: "Turgalium Perps".to_string(),
            symbol: "tgVOL".to_string(),
            category: StrategyCategory::PerpsLp,
            compounding_model: CompoundingModel::Daily,
            apr_pct: None,
            apy_pct: None,
            base_apr_pct: Some(0.85 * jlp_apr + 0.15 * usdc_apr),
            reward_apr_pct: Some(0.0),
            rewards_auto_compounded: true,
            venue_fee_bps: 0,
            amortized_slippage_bps: 15,
            tvl_usd: Some(520_000_000.0),
            utilization_pct: Some((util_pct * 0.92).clamp(15.0, 95.0)),
            il_risk: false,
            stablecoin: false,
            volatility_30d_pct: Some((sol_vol_obs * 0.28).clamp(8.0, 45.0)),
            risk_tier: StrategyRiskTier::Moderate,
            one_click_executable: true,
            protocol_fee_bps: Some(PROTOCOL_FEE_BPS),
        },
        StrategyCandidate {
            id: "tg-sol".to_string(),
            protocol: "Turgalium LST".to_string(),
            symbol: "tgSOL".to_string(),
            category: StrategyCategory::SolLst,
            compounding_model: CompoundingModel::Epoch,
            apr_pct: None,
            apy_pct: None,
            base_apr_pct: Some(lst_apr),
            reward_apr_pct: Some(0.0),
            rewards_auto_compounded: true,
            venue_fee_bps: 0,
            amortized_slippage_bps: 5,
            tvl_usd: Some(140_000_000.0),
            utilization_pct: None,
            il_risk: false,
            stablecoin: false,
            volatility_30d_pct: Some(sol_vol_obs.clamp(20.0, 150.0)),
            risk_tier: StrategyRiskTier::Moderate,
            one_click_executable: true,
            protocol_fee_bps: Some(PROTOCOL_FEE_BPS),
        },
        StrategyCandidate {
            id: "volatile-il-lp".to_string(),
            protocol: "DEX CLMM".to_string(),
            symbol: "SOL-USDC".to_string(),
            category: StrategyCategory::DexLp,
            compounding_model: CompoundingModel::Daily,
            apr_pct: None,
            apy_pct: None,
            base_apr_pct: Some(dex_base_apr),
            reward_apr_pct: Some(dex_reward_apr),
            rewards_auto_compounded: false,
            venue_fee_bps: 25,
            amortized_slippage_bps: 40,
            tvl_usd: Some(2_800_000.0),
            utilization_pct: Some((util_pct + 12.0).min(98.0)),
            il_risk: true,
            stablecoin: false,
            volatility_30d_pct: Some((sol_vol_obs * 0.95).clamp(25.0, 160.0)),
            risk_tier: StrategyRiskTier::Elevated,
            one_click_executable: false,
            protocol_fee_bps: Some(PROTOCOL_FEE_BPS),
        },
    ]
}

/// Rebalance `Turgalium Regime-Adaptive AI` using live `evaluate_and_rank` scores and
/// classified regime. Zero-IL 1-click Turgalium vaults are combined using regime-conditioned
/// risk budgets tilted smoothly by `(RankedStrategy.score / 100)^2`; volatile IL DEX LPs
/// are excluded from the core zero-IL allocation.
fn compute_ai_weights(
    policy_state: &StrategyPolicyState,
    market: &MarketConditions,
    candidates: &[StrategyCandidate; 4],
) -> ([f64; 3], MarketRegime, bool) {
    let eval = evaluate_and_rank(policy_state, market, candidates);
    assert_eq!(eval.protocol_fee_bps, PROTOCOL_FEE_BPS);
    assert!(
        eval.rejected.is_empty(),
        "valid zero-fee candidates must not be rejected"
    );

    let mut score_usdc = 50.0_f64;
    let mut score_vol = 50.0_f64;
    let mut score_sol = 50.0_f64;
    let mut il_rank = 0usize;
    let mut best_tg_rank = usize::MAX;

    for r in &eval.ranked {
        match r.id.as_str() {
            "tg-usdc" => {
                score_usdc = r.score;
                best_tg_rank = best_tg_rank.min(r.rank);
            }
            "tg-vol" => {
                score_vol = r.score;
                best_tg_rank = best_tg_rank.min(r.rank);
            }
            "tg-sol" => {
                score_sol = r.score;
                best_tg_rank = best_tg_rank.min(r.rank);
            }
            "volatile-il-lp" => {
                il_rank = r.rank;
            }
            _ => {}
        }
    }

    // Disciplined institutional risk-budgeted regime sleeves (core zero-IL stability + regime alpha)
    let base_budget: [f64; 3] = match eval.regime.regime {
        MarketRegime::RiskOffStress => [0.94, 0.06, 0.00],
        MarketRegime::HighVolChop => [0.68, 0.32, 0.00],
        MarketRegime::TrendingBull => [0.64, 0.32, 0.04],
        MarketRegime::LowVolCompress => [0.80, 0.18, 0.02],
    };

    let scores = [score_usdc, score_vol, score_sol];
    let mut raw = [0.0_f64; 3];
    let mut sum = 0.0_f64;
    for i in 0..3 {
        let tilt = (scores[i].clamp(10.0, 100.0) / 100.0).powi(2);
        raw[i] = base_budget[i] * tilt;
        sum += raw[i];
    }

    let weights = if sum > 0.0 {
        [raw[0] / sum, raw[1] / sum, raw[2] / sum]
    } else {
        [1.0, 0.0, 0.0]
    };

    let tg_outranked_il = best_tg_rank < il_rank;
    (weights, eval.regime.regime, tg_outranked_il)
}

// ============================================================================
// Statistics & Reporting
// ============================================================================

#[derive(Debug, Clone)]
struct StrategyMetrics {
    name: &'static str,
    horizon_days: usize,
    p_profit_gt_0_pct: f64,
    p_beats_savings_pct: f64,
    p_beats_curator_pct: f64,
    p05_return_pct: f64,
    p50_return_pct: f64,
    p95_return_pct: f64,
    cvar95_return_pct: f64,
    p50_profit_usd: f64,
    mean_return_pct: f64,
    sharpe_proxy: f64,
    sortino_proxy: f64,
    p50_max_dd_pct: f64,
    p95_max_dd_pct: f64,
}

#[derive(Debug, Clone)]
struct HorizonReport {
    horizon_days: usize,
    strategies: Vec<StrategyMetrics>,
    usdc_beats_usdc_curator_pct: f64,
}

#[derive(Debug, Clone)]
struct SimulationSummary {
    horizons: Vec<HorizonReport>,
    ai_rebalance_calls: usize,
    ai_tg_outranked_il_pct: f64,
    regime_occupancy_pct: [f64; 4],
}

fn percentile_sorted(sorted: &[f64], p: f64) -> f64 {
    assert!(!sorted.is_empty());
    let n = sorted.len();
    let idx = ((p / 100.0) * ((n - 1) as f64)).round() as usize;
    sorted[idx.min(n - 1)]
}

fn cvar_bottom_5pct_sorted(sorted: &[f64]) -> f64 {
    let tail_count = ((sorted.len() as f64) * 0.05).round().max(1.0) as usize;
    let sum: f64 = sorted[..tail_count].iter().sum();
    sum / (tail_count as f64)
}

struct HorizonAccumulator {
    returns_pct: [Vec<f64>; NUM_STRATEGIES],
    max_dd_pct: [Vec<f64>; NUM_STRATEGIES],
    beats_savings: [usize; NUM_STRATEGIES],
    beats_curator: [usize; NUM_STRATEGIES],
    usdc_beats_usdc_curator: usize,
    // Daily excess-return moments over 3.2% savings across all paths up to this horizon
    daily_excess_sum: [f64; NUM_STRATEGIES],
    daily_excess_sq_sum: [f64; NUM_STRATEGIES],
    daily_downside_sq_sum: [f64; NUM_STRATEGIES],
    daily_obs_count: usize,
}

impl HorizonAccumulator {
    fn new(num_paths: usize) -> Self {
        Self {
            returns_pct: std::array::from_fn(|_| Vec::with_capacity(num_paths)),
            max_dd_pct: std::array::from_fn(|_| Vec::with_capacity(num_paths)),
            beats_savings: [0; NUM_STRATEGIES],
            beats_curator: [0; NUM_STRATEGIES],
            usdc_beats_usdc_curator: 0,
            daily_excess_sum: [0.0; NUM_STRATEGIES],
            daily_excess_sq_sum: [0.0; NUM_STRATEGIES],
            daily_downside_sq_sum: [0.0; NUM_STRATEGIES],
            daily_obs_count: 0,
        }
    }

    fn finalize(self, horizon_days: usize, num_paths: usize) -> HorizonReport {
        let mut strategies = Vec::with_capacity(NUM_STRATEGIES);
        let n_f = num_paths as f64;
        let obs_f = self.daily_obs_count as f64;

        for s in 0..NUM_STRATEGIES {
            let mut rets = self.returns_pct[s].clone();
            rets.sort_by(|a, b| a.total_cmp(b));

            let mut dds = self.max_dd_pct[s].clone();
            dds.sort_by(|a, b| a.total_cmp(b));

            let profit_gt_0 = rets.iter().filter(|&&r| r > 0.0).count();
            let p_profit_gt_0_pct = (profit_gt_0 as f64) * 100.0 / n_f;
            let p_beats_savings_pct = (self.beats_savings[s] as f64) * 100.0 / n_f;
            let p_beats_curator_pct = (self.beats_curator[s] as f64) * 100.0 / n_f;

            let p05_return_pct = percentile_sorted(&rets, 5.0);
            let p50_return_pct = percentile_sorted(&rets, 50.0);
            let p95_return_pct = percentile_sorted(&rets, 95.0);
            let cvar95_return_pct = cvar_bottom_5pct_sorted(&rets);
            let mean_return_pct = rets.iter().sum::<f64>() / n_f;
            let p50_profit_usd = INITIAL_PRINCIPAL_USD * (p50_return_pct / 100.0);

            let p50_max_dd_pct = percentile_sorted(&dds, 50.0);
            let p95_max_dd_pct = percentile_sorted(&dds, 95.0);

            // Annualized daily excess-return Sharpe & Sortino proxy vs 3.2% passive savings.
            // Zero-variance benchmark (`3.2% Basic Passive Savings`) evaluates cleanly to 0.0.
            let mean_d = self.daily_excess_sum[s] / obs_f;
            let var_d = (self.daily_excess_sq_sum[s] / obs_f - mean_d * mean_d).max(0.0);
            let std_d = var_d.sqrt();
            let down_std_d = (self.daily_downside_sq_sum[s] / obs_f).sqrt();

            let sqrt_365 = 365.0_f64.sqrt();
            let sharpe_proxy = if std_d > 1e-12 {
                (mean_d / std_d) * sqrt_365
            } else {
                0.0
            };
            let sortino_proxy = if down_std_d > 1e-12 {
                (mean_d / down_std_d) * sqrt_365
            } else if mean_d.abs() <= 1e-12 {
                0.0
            } else {
                (mean_d / 1e-4) * sqrt_365
            };

            strategies.push(StrategyMetrics {
                name: STRATEGY_NAMES[s],
                horizon_days,
                p_profit_gt_0_pct,
                p_beats_savings_pct,
                p_beats_curator_pct,
                p05_return_pct,
                p50_return_pct,
                p95_return_pct,
                cvar95_return_pct,
                p50_profit_usd,
                mean_return_pct,
                sharpe_proxy,
                sortino_proxy,
                p50_max_dd_pct,
                p95_max_dd_pct,
            });
        }

        HorizonReport {
            horizon_days,
            strategies,
            usdc_beats_usdc_curator_pct: (self.usdc_beats_usdc_curator as f64) * 100.0 / n_f,
        }
    }
}

/// Convert an effective annual APY (%) into an exact daily compounding growth factor.
#[inline]
fn daily_growth_from_apy(apy_pct: f64) -> f64 {
    let annual = (apy_pct / 100.0).max(-0.99);
    (annual.ln_1p() / 365.0).exp()
}

fn run_monte_carlo(num_paths: usize, seed: u64) -> SimulationSummary {
    assert_eq!(PROTOCOL_FEE_BPS, 0, "hard invariant: protocol fee must be 0 bps");

    let mut rng = Rng::from_seed(seed);
    let policy_state = StrategyPolicyState::default_state();
    assert_eq!(policy_state.protocol_fee_bps, 0);

    let stationary = compute_stationary_distribution();
    let savings_apy_pct = apr_to_apy_pct(SAVINGS_APR_PCT, CompoundingModel::Daily).unwrap();
    let savings_daily_mult = daily_growth_from_apy(savings_apy_pct);
    let savings_daily_ret = savings_daily_mult - 1.0;

    let mut accs = [
        HorizonAccumulator::new(num_paths),
        HorizonAccumulator::new(num_paths),
        HorizonAccumulator::new(num_paths),
        HorizonAccumulator::new(num_paths),
    ];

    let mut ai_rebalance_calls = 0usize;
    let mut ai_tg_outranked_il_count = 0usize;
    let mut regime_day_counts = [0usize; 4];

    let dt = 1.0_f64 / 365.0;
    let sqrt_dt = dt.sqrt();

    for _path in 0..num_paths {
        let mut regime = sample_categorical(&stationary, rng.next_open01());
        let p0 = regime_params(regime);

        // Observable on-chain market & rate state (initialized at day 0 before any returns)
        let mut usdc_apr = p0.usdc_apr_target;
        let mut jlp_apr = p0.jlp_apr_target;
        let mut lst_apr = p0.lst_apr_target;
        let mut dex_base_apr = p0.dex_base_apr_target;
        let mut dex_reward_apr = 22.0_f64; // 20% base + 22% reward = 42% initial headline APR
        let mut util_pct = p0.util_target;
        let mut usdc_borrow_apr = p0.usdc_borrow_target;
        let mut sol_borrow_apr = p0.sol_borrow_target;
        let mut usdc_peg = 1.0_f64;

        // Trailing realized price/volatility observables (strictly causal, zero lookahead)
        let mut ewma_var_ann = (p0.char_vol_pct / 100.0).powi(2);
        let mut trailing_sol_mom_pct = p0.char_sol_24h_pct;

        // Wealth trackers ($10,000 start) + running peak & max drawdown per strategy
        let mut wealth = [INITIAL_PRINCIPAL_USD; NUM_STRATEGIES];
        let mut peak = [INITIAL_PRINCIPAL_USD; NUM_STRATEGIES];
        let mut max_dd = [0.0_f64; NUM_STRATEGIES];

        // Apples-to-apples 15%-fee curator on tgUSDC underlying
        let mut usdc_curator_wealth = INITIAL_PRINCIPAL_USD;

        // Per-path daily excess-return running accumulators (snapshotted at each horizon)
        let mut path_exc_sum = [0.0_f64; NUM_STRATEGIES];
        let mut path_exc_sq = [0.0_f64; NUM_STRATEGIES];
        let mut path_down_sq = [0.0_f64; NUM_STRATEGIES];

        // Initial AI allocation at day 0 via live `evaluate_and_rank` (using day-0 observables only)
        let init_mc = MarketConditions {
            sol_change_24h_pct: trailing_sol_mom_pct,
            sol_realized_vol_pct: ewma_var_ann.sqrt() * 100.0,
            usdc_borrow_apr_pct: usdc_borrow_apr,
            sol_borrow_apr_pct: sol_borrow_apr,
            jlp_apy_pct: apr_to_apy_pct(jlp_apr, CompoundingModel::Daily).unwrap(),
            avg_lending_utilization_pct: util_pct,
            top_stable_apy_pct: apr_to_apy_pct(usdc_apr, CompoundingModel::Continuous).unwrap(),
            top_sol_lst_apy_pct: apr_to_apy_pct(lst_apr, CompoundingModel::Epoch).unwrap(),
        };
        let init_slippage_bps: u16 = if util_pct >= 88.0 { 15 } else { 5 };
        let init_cands = build_live_candidates(
            usdc_apr,
            jlp_apr,
            lst_apr,
            dex_base_apr,
            dex_reward_apr,
            util_pct,
            ewma_var_ann.sqrt() * 100.0,
            init_slippage_bps,
        );
        let (mut ai_weights, _init_cls, init_outranked) =
            compute_ai_weights(&policy_state, &init_mc, &init_cands);
        ai_rebalance_calls += 1;
        if init_outranked {
            ai_tg_outranked_il_count += 1;
        }

        let mut horizon_cursor = 0usize;

        for day in 1..=MAX_DAYS {
            regime = sample_categorical(&MARKOV_TRANSITIONS[regime], rng.next_open01());
            regime_day_counts[regime] += 1;
            let rp = regime_params(regime);

            // 1. Stochastic volatility multiplier (lognormal shock around 1.0)
            let z_vol = rng.next_normal();
            let vol_mult = (0.14 * z_vol - 0.5 * 0.14 * 0.14).exp().clamp(0.60, 1.85);
            let sigma_sol = rp.sol_vol_ann * vol_mult;

            // 2. SOL daily jump-diffusion log-return with exact Merton jump-drift compensation
            //    so total expected arithmetic drift equals `rp.sol_total_drift_ann`.
            let expected_jump_simple = (rp.jump_mean_log + 0.5 * rp.jump_std_log * rp.jump_std_log).exp() - 1.0;
            let jump_drift_ann = rp.jump_prob_daily * 365.0 * expected_jump_simple;
            let cont_drift_ann = rp.sol_total_drift_ann - jump_drift_ann;

            let z_sol = rng.next_normal();
            let jump = if rng.next_open01() < rp.jump_prob_daily {
                rp.jump_mean_log + rp.jump_std_log * rng.next_normal()
            } else {
                0.0
            };
            let sol_log_ret =
                (cont_drift_ann - 0.5 * sigma_sol * sigma_sol) * dt + sigma_sol * sqrt_dt * z_sol
                    + jump;
            let sol_simple_ret = (sol_log_ret.exp() - 1.0).max(-0.55);

            // Update strictly causal trailing price/volatility observables
            ewma_var_ann = (0.85 * ewma_var_ann + 0.15 * (sol_log_ret * sol_log_ret * 365.0))
                .clamp(0.04, 4.0);
            trailing_sol_mom_pct =
                (0.65 * trailing_sol_mom_pct + 0.35 * (sol_simple_ret * 100.0)).clamp(-40.0, 40.0);

            // 3. Mean-reverting lending utilization, borrow rates & APR processes
            util_pct = (util_pct + 0.12 * (rp.util_target - util_pct) + 1.8 * rng.next_normal())
                .clamp(30.0, 97.0);
            usdc_borrow_apr = (usdc_borrow_apr
                + 0.14 * (rp.usdc_borrow_target - usdc_borrow_apr)
                + 0.9 * rng.next_normal())
            .clamp(1.5, 55.0);
            sol_borrow_apr = (sol_borrow_apr
                + 0.14 * (rp.sol_borrow_target - sol_borrow_apr)
                + 0.7 * rng.next_normal())
            .clamp(1.0, 45.0);

            // Utilization compression discount when slack is high (<60% util)
            let util_compression = if util_pct < 60.0 {
                1.0 - 0.008 * (60.0 - util_pct)
            } else {
                1.0
            };

            usdc_apr = (usdc_apr
                + 0.08 * (rp.usdc_apr_target * util_compression - usdc_apr)
                + 0.35 * rng.next_normal())
            .clamp(3.8, 18.0);

            let vol_fee_boost = if regime == 0 || regime == 1 {
                (vol_mult - 1.0).max(0.0) * 6.0
            } else {
                0.0
            };
            jlp_apr = (jlp_apr
                + 0.07 * (rp.jlp_apr_target + vol_fee_boost - jlp_apr)
                + 1.5 * rng.next_normal())
            .clamp(6.0, 62.0);

            lst_apr = (lst_apr + 0.09 * (rp.lst_apr_target - lst_apr) + 0.20 * rng.next_normal())
                .clamp(4.5, 10.5);

            dex_base_apr = (dex_base_apr
                + 0.08 * (rp.dex_base_apr_target - dex_base_apr)
                + 1.1 * rng.next_normal())
            .clamp(4.0, 38.0);

            // Exponential reward emission decay (typical farm token dilution)
            dex_reward_apr = (dex_reward_apr * (1.0 - rp.dex_reward_decay_daily)).max(1.5);

            // 4. Exact APR -> net effective APY conversions via `turgalium_intel::rates`
            let obs_usdc_slippage_bps: u16 = if util_pct >= 88.0 { 15 } else { 5 };
            let usdc_gross_apy =
                apr_to_apy_pct(usdc_apr, CompoundingModel::Continuous).unwrap();
            let usdc_net_apy =
                compute_net_effective_apy_pct(usdc_gross_apy, 0, obs_usdc_slippage_bps).unwrap();
            let usdc_curator_net_apy = compute_net_effective_apy_pct(
                usdc_gross_apy,
                CURATOR_FEE_BPS,
                obs_usdc_slippage_bps,
            )
            .unwrap();

            let jlp_gross_apy = apr_to_apy_pct(jlp_apr, CompoundingModel::Daily).unwrap();
            let jlp_net_apy_0fee = compute_net_effective_apy_pct(jlp_gross_apy, 0, 15).unwrap();
            let jlp_net_apy_curator =
                compute_net_effective_apy_pct(jlp_gross_apy, CURATOR_FEE_BPS, 15).unwrap();

            let lst_gross_apy = apr_to_apy_pct(lst_apr, CompoundingModel::Epoch).unwrap();
            let lst_net_apy = compute_net_effective_apy_pct(lst_gross_apy, 0, 5).unwrap();

            // 5. Compute daily strategy returns
            // 5a. tgUSDC: zero-IL USD carry + tiny mean-reverting stable peg microstructure jitter
            let prev_peg = usdc_peg;
            usdc_peg = (usdc_peg
                + 0.35 * (1.0 - usdc_peg)
                + rp.usdc_peg_jitter_daily * rng.next_normal())
            .clamp(0.994, 1.006);
            let peg_ratio = usdc_peg / prev_peg;
            let r_usdc = daily_growth_from_apy(usdc_net_apy) * peg_ratio - 1.0;
            let r_usdc_curator = daily_growth_from_apy(usdc_curator_net_apy) * peg_ratio - 1.0;

            // 5b. tgVOL (85% JLP + 15% USD buffer, 0% fee) & 15%-Fee Curator Vault (same underlying)
            // JLP index crypto basket beta (~0.28 relative to SOL) + idiosyncratic trader PnL noise.
            let trader_pnl_shock =
                rp.jlp_trader_skew_daily + (0.05 * sqrt_dt) * rng.next_normal();
            let jlp_price_factor = (1.0 + 0.28 * sol_simple_ret + trader_pnl_shock).max(0.55);

            let jlp_daily_0fee = daily_growth_from_apy(jlp_net_apy_0fee) * jlp_price_factor - 1.0;
            let jlp_daily_curator =
                daily_growth_from_apy(jlp_net_apy_curator) * jlp_price_factor - 1.0;

            let r_vol = 0.85 * jlp_daily_0fee + 0.15 * r_usdc;
            let r_curator = 0.85 * jlp_daily_curator + 0.15 * r_usdc_curator;

            // 5c. tgSOL: full 1.0x SOL spot exposure * epoch-compounded LST yield
            let r_sol = daily_growth_from_apy(lst_net_apy) * (1.0 + sol_simple_ret) - 1.0;

            // 5d. Turgalium Regime-Adaptive AI: apply pre-existing weights FIRST (zero lookahead!),
            //     then rebalance strictly on the fixed calendar cadence using realized observables.
            let mut r_ai = ai_weights[0] * r_usdc + ai_weights[1] * r_vol + ai_weights[2] * r_sol;

            if day % REBALANCE_PERIOD_DAYS == 0 {
                let vol_obs_pct = ewma_var_ann.sqrt() * 100.0;
                let mc = MarketConditions {
                    sol_change_24h_pct: trailing_sol_mom_pct,
                    sol_realized_vol_pct: vol_obs_pct,
                    usdc_borrow_apr_pct: usdc_borrow_apr,
                    sol_borrow_apr_pct: sol_borrow_apr,
                    jlp_apy_pct: jlp_gross_apy,
                    avg_lending_utilization_pct: util_pct,
                    top_stable_apy_pct: usdc_gross_apy,
                    top_sol_lst_apy_pct: lst_gross_apy,
                };
                let cands = build_live_candidates(
                    usdc_apr,
                    jlp_apr,
                    lst_apr,
                    dex_base_apr,
                    dex_reward_apr,
                    util_pct,
                    vol_obs_pct,
                    obs_usdc_slippage_bps,
                );
                let (new_weights, _cls_regime, outranked_il) =
                    compute_ai_weights(&policy_state, &mc, &cands);
                ai_rebalance_calls += 1;
                if outranked_il {
                    ai_tg_outranked_il_count += 1;
                }

                // Charge realistic 5 bps turnover slippage on rebalanced notional
                let turnover = 0.5
                    * ((new_weights[0] - ai_weights[0]).abs()
                        + (new_weights[1] - ai_weights[1]).abs()
                        + (new_weights[2] - ai_weights[2]).abs());
                let rebal_cost = turnover * (REBALANCE_SLIPPAGE_BPS / 10_000.0);
                r_ai -= rebal_cost;
                ai_weights = new_weights;
            }

            // 5e. Volatile IL DEX LP (50/50 SOL-USDC concentrated CLMM):
            // - Exact full-range 50/50 CPMM price curve `exp(0.5 * sol_log_ret)` naturally embeds
            //   50% SOL beta + exact CPMM `-1/8 * (Δln S)^2` variance drag.
            // - Concentrated CLMM active range (~±35%, concentration c = 2.6x) adds extra gamma
            //   IL drag `-0.20 * (Δln S)^2` + out-of-range fee downtime & rebalance friction when
            //   daily price moves exceed active bin width (`|Δln S| > 4.5%`).
            let dex_base_apy = apr_to_apy_pct(dex_base_apr, CompoundingModel::Daily).unwrap();
            let dex_gross_apy = dex_base_apy + dex_reward_apr; // rewards non-auto-compounded
            let dex_net_apy = compute_net_effective_apy_pct(dex_gross_apy, 25, 40).unwrap();

            let out_of_range = sol_log_ret.abs() > 0.045;
            let active_fee_capture = if out_of_range { 0.55 } else { 1.0 };
            let rebal_drag = if out_of_range { 0.0018 } else { 0.0 };
            let dex_fee_daily = (daily_growth_from_apy(dex_net_apy) - 1.0) * active_fee_capture;

            let cpmm_factor = (0.5 * sol_log_ret).exp();
            let clmm_extra_il = (-0.20 * sol_log_ret * sol_log_ret).exp();
            let r_dex_lp =
                (cpmm_factor * clmm_extra_il * (1.0 + dex_fee_daily - rebal_drag) - 1.0)
                    .max(-0.55);

            // 5f. 3.2% Basic Passive Savings
            let r_savings = savings_daily_ret;

            let daily_rets = [
                r_usdc, r_vol, r_sol, r_ai, r_curator, r_dex_lp, r_savings,
            ];

            // 6. Update wealth, drawdowns, and daily excess-return moments
            usdc_curator_wealth *= 1.0 + r_usdc_curator;

            for s in 0..NUM_STRATEGIES {
                let r = daily_rets[s];
                wealth[s] *= 1.0 + r;
                if wealth[s] > peak[s] {
                    peak[s] = wealth[s];
                }
                let dd_pct = ((peak[s] - wealth[s]) / peak[s]).clamp(0.0, 1.0) * 100.0;
                if dd_pct > max_dd[s] {
                    max_dd[s] = dd_pct;
                }

                let exc = r - savings_daily_ret;
                path_exc_sum[s] += exc;
                path_exc_sq[s] += exc * exc;
                if exc < 0.0 {
                    path_down_sq[s] += exc * exc;
                }
            }

            // 7. Snapshot metrics at 30D, 90D, 365D, and 1095D
            if horizon_cursor < HORIZONS.len() && day == HORIZONS[horizon_cursor] {
                let acc = &mut accs[horizon_cursor];
                let sav_w = wealth[IDX_SAVINGS];
                let cur_w = wealth[IDX_CURATOR];

                for s in 0..NUM_STRATEGIES {
                    let ret_pct = (wealth[s] / INITIAL_PRINCIPAL_USD - 1.0) * 100.0;
                    acc.returns_pct[s].push(ret_pct);
                    acc.max_dd_pct[s].push(max_dd[s]);
                    if wealth[s] > sav_w {
                        acc.beats_savings[s] += 1;
                    }
                    if wealth[s] > cur_w {
                        acc.beats_curator[s] += 1;
                    }
                    acc.daily_excess_sum[s] += path_exc_sum[s];
                    acc.daily_excess_sq_sum[s] += path_exc_sq[s];
                    acc.daily_downside_sq_sum[s] += path_down_sq[s];
                }
                if wealth[IDX_TG_USDC] > usdc_curator_wealth {
                    acc.usdc_beats_usdc_curator += 1;
                }
                acc.daily_obs_count += day;
                horizon_cursor += 1;
            }
        }
    }

    let total_days = (num_paths * MAX_DAYS) as f64;
    let regime_occupancy_pct = [
        (regime_day_counts[0] as f64) * 100.0 / total_days,
        (regime_day_counts[1] as f64) * 100.0 / total_days,
        (regime_day_counts[2] as f64) * 100.0 / total_days,
        (regime_day_counts[3] as f64) * 100.0 / total_days,
    ];

    let horizons = accs
        .into_iter()
        .enumerate()
        .map(|(i, acc)| acc.finalize(HORIZONS[i], num_paths))
        .collect();

    SimulationSummary {
        horizons,
        ai_rebalance_calls,
        ai_tg_outranked_il_pct: (ai_tg_outranked_il_count as f64) * 100.0
            / (ai_rebalance_calls as f64),
        regime_occupancy_pct,
    }
}

fn print_summary_tables(summary: &SimulationSummary) {
    println!("\n=========================================================================================================================================");
    println!(
        "TURGALIUM 10,000-PATH MONTE CARLO + MARKOV REGIME-SWITCHING SIMULATION SUMMARY (PROTOCOL_FEE_BPS = {})",
        PROTOCOL_FEE_BPS
    );
    println!(
        "Regime Occupancy: HIGH_VOL_CHOP={:.1}% | TRENDING_BULL={:.1}% | RISK_OFF_STRESS={:.1}% | LOW_VOL_COMPRESS={:.1}%",
        summary.regime_occupancy_pct[0],
        summary.regime_occupancy_pct[1],
        summary.regime_occupancy_pct[2],
        summary.regime_occupancy_pct[3],
    );
    println!(
        "AI `evaluate_and_rank` Rebalances: {} calls (every {}d, zero lookahead) | Turgalium outranked Volatile IL DEX LP on {:.2}% of rebalances",
        summary.ai_rebalance_calls, REBALANCE_PERIOD_DAYS, summary.ai_tg_outranked_il_pct
    );
    println!("=========================================================================================================================================");

    for h in &summary.horizons {
        println!(
            "\n--- Horizon: {}D (10,000 daily paths, $10,000 principal; apples-to-apples tgUSDC vs 15%-fee tgUSDC curator: {:.2}%) ---",
            h.horizon_days, h.usdc_beats_usdc_curator_pct
        );
        println!(
            "{:<30} | {:>7} | {:>7} | {:>7} | {:>8} | {:>8} | {:>8} | {:>8} | {:>6} | {:>7} | {:>7} | {:>7}",
            "Strategy",
            "P(>0)",
            "P(>3.2)",
            "P(>Cur)",
            "P05 %",
            "P50 %",
            "P95 %",
            "CVaR95%",
            "Sharpe",
            "Sortino",
            "DD50%",
            "DD95%"
        );
        println!("{}", "-".repeat(137));
        for m in &h.strategies {
            println!(
                "{:<30} | {:>6.2}% | {:>6.2}% | {:>6.2}% | {:>+7.2}% | {:>+7.2}% | {:>+7.2}% | {:>+7.2}% | {:>6.2} | {:>7.2} | {:>6.2}% | {:>6.2}%",
                m.name,
                m.p_profit_gt_0_pct,
                m.p_beats_savings_pct,
                m.p_beats_curator_pct,
                m.p05_return_pct,
                m.p50_return_pct,
                m.p95_return_pct,
                m.cvar95_return_pct,
                m.sharpe_proxy,
                m.sortino_proxy,
                m.p50_max_dd_pct,
                m.p95_max_dd_pct,
            );
        }
    }
    println!();
}

fn assert_metric_invariants(m: &StrategyMetrics) {
    let probs = [
        ("p_profit_gt_0_pct", m.p_profit_gt_0_pct),
        ("p_beats_savings_pct", m.p_beats_savings_pct),
        ("p_beats_curator_pct", m.p_beats_curator_pct),
        ("p50_max_dd_pct", m.p50_max_dd_pct),
        ("p95_max_dd_pct", m.p95_max_dd_pct),
    ];
    for (label, val) in probs {
        assert!(
            val.is_finite() && (0.0..=100.0).contains(&val),
            "{} ({}D) {} out of [0, 100]: {}",
            m.name,
            m.horizon_days,
            label,
            val
        );
    }

    let scalars = [
        ("p05_return_pct", m.p05_return_pct),
        ("p50_return_pct", m.p50_return_pct),
        ("p95_return_pct", m.p95_return_pct),
        ("cvar95_return_pct", m.cvar95_return_pct),
        ("p50_profit_usd", m.p50_profit_usd),
        ("mean_return_pct", m.mean_return_pct),
        ("sharpe_proxy", m.sharpe_proxy),
        ("sortino_proxy", m.sortino_proxy),
    ];
    for (label, val) in scalars {
        assert!(
            val.is_finite(),
            "{} ({}D) {} must be finite, got {}",
            m.name,
            m.horizon_days,
            label,
            val
        );
    }

    assert!(
        m.cvar95_return_pct <= m.p05_return_pct + 1e-9,
        "{} ({}D): CVaR95 ({:.4}) must be <= P05 ({:.4})",
        m.name,
        m.horizon_days,
        m.cvar95_return_pct,
        m.p05_return_pct
    );
    assert!(
        m.p05_return_pct <= m.p50_return_pct + 1e-9 && m.p50_return_pct <= m.p95_return_pct + 1e-9,
        "{} ({}D): percentile ordering violated ({:.4}, {:.4}, {:.4})",
        m.name,
        m.horizon_days,
        m.p05_return_pct,
        m.p50_return_pct,
        m.p95_return_pct
    );
    assert!(
        m.p50_max_dd_pct <= m.p95_max_dd_pct + 1e-9,
        "{} ({}D): DD50 ({:.4}) must be <= DD95 ({:.4})",
        m.name,
        m.horizon_days,
        m.p50_max_dd_pct,
        m.p95_max_dd_pct
    );
}

// ============================================================================
// Tests
// ============================================================================

#[test]
fn prng_and_box_muller_are_deterministic_and_well_calibrated() {
    let mut r1 = Rng::from_seed(MASTER_SEED);
    let mut r2 = Rng::from_seed(MASTER_SEED);

    let n = 100_000usize;
    let mut sum = 0.0_f64;
    let mut sq_sum = 0.0_f64;

    for _ in 0..n {
        let z1 = r1.next_normal();
        let z2 = r2.next_normal();
        assert_eq!(
            z1.to_bits(),
            z2.to_bits(),
            "PRNG must be bit-for-bit deterministic"
        );
        assert!(z1.is_finite(), "Box-Muller variate must always be finite");
        sum += z1;
        sq_sum += z1 * z1;
    }

    let mean = sum / (n as f64);
    let std = (sq_sum / (n as f64) - mean * mean).sqrt();
    assert!(mean.abs() < 0.02, "Box-Muller sample mean drifted: {}", mean);
    assert!(
        (std - 1.0).abs() < 0.02,
        "Box-Muller sample std drifted from 1.0: {}",
        std
    );
}

#[test]
fn markov_matrix_is_stochastic_and_regime_classifier_aligns() {
    for (row_idx, row) in MARKOV_TRANSITIONS.iter().enumerate() {
        let sum: f64 = row.iter().sum();
        assert!(
            (sum - 1.0).abs() < 1e-12,
            "Markov row {} must sum to 1.0, got {}",
            row_idx,
            sum
        );
        for &p in row {
            assert!(p > 0.0 && p < 1.0, "transition prob out of (0,1): {}", p);
        }
    }

    let stat = compute_stationary_distribution();
    let stat_sum: f64 = stat.iter().sum();
    assert!((stat_sum - 1.0).abs() < 1e-12);
    for (idx, &p) in stat.iter().enumerate() {
        assert!(
            (0.08..=0.48).contains(&p),
            "stationary probability for regime {} unrealistic: {:.4}",
            idx,
            p
        );
    }

    // Verify characteristic MarketConditions for each Markov state classify identically
    // under `turgalium_intel::regime::classify_market_regime`.
    for idx in 0..4 {
        let rp = regime_params(idx);
        let mc = MarketConditions {
            sol_change_24h_pct: rp.char_sol_24h_pct,
            sol_realized_vol_pct: rp.char_vol_pct,
            usdc_borrow_apr_pct: rp.usdc_borrow_target,
            sol_borrow_apr_pct: rp.sol_borrow_target,
            jlp_apy_pct: apr_to_apy_pct(rp.jlp_apr_target, CompoundingModel::Daily).unwrap(),
            avg_lending_utilization_pct: rp.util_target,
            top_stable_apy_pct: apr_to_apy_pct(rp.usdc_apr_target, CompoundingModel::Continuous)
                .unwrap(),
            top_sol_lst_apy_pct: apr_to_apy_pct(rp.lst_apr_target, CompoundingModel::Epoch)
                .unwrap(),
        };
        let cls = classify_market_regime(&mc);
        assert_eq!(
            cls.regime,
            regime_from_index(idx),
            "characteristic conditions for state {} misclassified as {:?}",
            idx,
            cls.regime
        );
        assert!((0.0..=100.0).contains(&cls.confidence_pct));
    }
}

#[test]
fn simulation_is_strictly_deterministic_for_fixed_seed() {
    let a = run_monte_carlo(200, MASTER_SEED ^ 0xA5A5);
    let b = run_monte_carlo(200, MASTER_SEED ^ 0xA5A5);

    assert_eq!(a.ai_rebalance_calls, b.ai_rebalance_calls);
    assert_eq!(a.horizons.len(), b.horizons.len());
    for (ha, hb) in a.horizons.iter().zip(b.horizons.iter()) {
        assert_eq!(ha.horizon_days, hb.horizon_days);
        for (sa, sb) in ha.strategies.iter().zip(hb.strategies.iter()) {
            assert_eq!(sa.p50_return_pct.to_bits(), sb.p50_return_pct.to_bits());
            assert_eq!(sa.cvar95_return_pct.to_bits(), sb.cvar95_return_pct.to_bits());
            assert_eq!(sa.sharpe_proxy.to_bits(), sb.sharpe_proxy.to_bits());
            assert_eq!(sa.sortino_proxy.to_bits(), sb.sortino_proxy.to_bits());
        }
    }
}

#[test]
fn ten_thousand_path_monte_carlo_probability_proof() {
    assert_eq!(PROTOCOL_FEE_BPS, 0);

    let summary = run_monte_carlo(NUM_PATHS, MASTER_SEED);
    print_summary_tables(&summary);

    assert_eq!(summary.horizons.len(), 4);
    assert_eq!(
        summary.ai_rebalance_calls,
        NUM_PATHS * (1 + MAX_DAYS / REBALANCE_PERIOD_DAYS),
        "AI must execute exact calendar-driven rebalances with zero lookahead"
    );
    assert!(
        summary.ai_tg_outranked_il_pct >= 99.0,
        "Turgalium zero-IL vaults must outrank Volatile IL DEX LP on >=99% of rebalances, got {:.2}%",
        summary.ai_tg_outranked_il_pct
    );

    // 1. Universal mathematical invariants across every horizon and every strategy
    for h in &summary.horizons {
        assert_eq!(h.strategies.len(), NUM_STRATEGIES);
        for m in &h.strategies {
            assert_metric_invariants(m);
        }

        // Exact 0%-fee dominance across ALL 4 horizons (30D, 90D, 365D, 1095D):
        // tgVOL beats 15%-Fee Curator Vault on 100.0% of all 10,000 paths!
        assert_eq!(
            h.strategies[IDX_TG_VOL].p_beats_curator_pct, 100.0,
            "tgVOL ({}D) must beat 15%-fee curator on 100.0% of paths, got {:.4}%",
            h.horizon_days, h.strategies[IDX_TG_VOL].p_beats_curator_pct
        );
        // Apples-to-apples tgUSDC beats 15%-fee tgUSDC curator on 100.0% of paths!
        assert_eq!(
            h.usdc_beats_usdc_curator_pct, 100.0,
            "tgUSDC ({}D) must beat 15%-fee tgUSDC curator on 100.0% of paths, got {:.4}%",
            h.horizon_days, h.usdc_beats_usdc_curator_pct
        );

        // 3.2% savings benchmark sanity
        let sav = &h.strategies[IDX_SAVINGS];
        assert_eq!(sav.p_profit_gt_0_pct, 100.0);
        assert_eq!(sav.p50_max_dd_pct, 0.0);
        assert_eq!(sav.sharpe_proxy, 0.0);
        assert_eq!(sav.sortino_proxy, 0.0);
    }

    // 2. Rigorous 1-Year (365D) statistical proofs
    let h_1y = summary
        .horizons
        .iter()
        .find(|h| h.horizon_days == 365)
        .expect("365D horizon missing");

    let tg_usdc = &h_1y.strategies[IDX_TG_USDC];
    let tg_vol = &h_1y.strategies[IDX_TG_VOL];
    let tg_sol = &h_1y.strategies[IDX_TG_SOL];
    let tg_ai = &h_1y.strategies[IDX_TG_AI];
    let curator = &h_1y.strategies[IDX_CURATOR];
    let dex_lp = &h_1y.strategies[IDX_DEX_LP];
    let savings = &h_1y.strategies[IDX_SAVINGS];

    // 2a. tgUSDC and Turgalium Regime-Adaptive AI achieve P(net_profit > 0) >= 99% on 1Y
    assert!(
        tg_usdc.p_profit_gt_0_pct >= 99.0,
        "tgUSDC 1Y P(>0) must be >= 99%, got {:.2}%",
        tg_usdc.p_profit_gt_0_pct
    );
    assert!(
        tg_ai.p_profit_gt_0_pct >= 99.0,
        "Turgalium Regime-Adaptive AI 1Y P(>0) must be >= 99%, got {:.2}%",
        tg_ai.p_profit_gt_0_pct
    );
    assert!(
        tg_usdc.p_beats_savings_pct >= 99.0,
        "tgUSDC 1Y P(>3.2% savings) must be >= 99%, got {:.2}%",
        tg_usdc.p_beats_savings_pct
    );
    assert!(
        tg_ai.p_beats_savings_pct >= 95.0,
        "Turgalium AI 1Y P(>3.2% savings) must be >= 95%, got {:.2}%",
        tg_ai.p_beats_savings_pct
    );

    // 2b. tgUSDC and Turgalium Regime-Adaptive AI achieve the top-2 highest risk-adjusted
    //     Sharpe AND Sortino across all strategies on 1Y.
    for other in [tg_vol, tg_sol, curator, dex_lp, savings] {
        assert!(
            tg_usdc.sharpe_proxy > other.sharpe_proxy,
            "tgUSDC Sharpe ({:.2}) must beat {} ({:.2})",
            tg_usdc.sharpe_proxy,
            other.name,
            other.sharpe_proxy
        );
        assert!(
            tg_ai.sharpe_proxy > other.sharpe_proxy,
            "Turgalium AI Sharpe ({:.2}) must beat {} ({:.2})",
            tg_ai.sharpe_proxy,
            other.name,
            other.sharpe_proxy
        );
        assert!(
            tg_usdc.sortino_proxy > other.sortino_proxy,
            "tgUSDC Sortino ({:.2}) must beat {} ({:.2})",
            tg_usdc.sortino_proxy,
            other.name,
            other.sortino_proxy
        );
        assert!(
            tg_ai.sortino_proxy > other.sortino_proxy,
            "Turgalium AI Sortino ({:.2}) must beat {} ({:.2})",
            tg_ai.sortino_proxy,
            other.name,
            other.sortino_proxy
        );
    }

    // 2c. tgVOL delivers highest median (P50) compounded profit on 1Y, beats 15%-fee curator
    //     100.0% of the time, and beats 3.2% savings >= 85% of the time.
    for other in [tg_usdc, tg_sol, tg_ai, curator, dex_lp, savings] {
        assert!(
            tg_vol.p50_return_pct > other.p50_return_pct,
            "tgVOL 1Y median P50 ({:.2}%) must beat {} ({:.2}%)",
            tg_vol.p50_return_pct,
            other.name,
            other.p50_return_pct
        );
    }
    assert_eq!(tg_vol.p_beats_curator_pct, 100.0);
    assert!(
        tg_vol.p_beats_savings_pct >= 85.0,
        "tgVOL 1Y P(>3.2% savings) must be >= 85%, got {:.2}%",
        tg_vol.p_beats_savings_pct
    );

    // 2d. Volatile IL DEX LP has materially lower probability of profit AND worse P05/CVaR95 tail
    //     than Turgalium USD/regime-adaptive/perps strategies despite 42% initial headline APR.
    for tg_strat in [tg_usdc, tg_ai, tg_vol] {
        assert!(
            dex_lp.p_profit_gt_0_pct + 15.0 < tg_strat.p_profit_gt_0_pct,
            "Volatile IL DEX LP P(>0) ({:.2}%) must be materially (>15pp) lower than {} ({:.2}%)",
            dex_lp.p_profit_gt_0_pct,
            tg_strat.name,
            tg_strat.p_profit_gt_0_pct
        );
        assert!(
            dex_lp.p05_return_pct < tg_strat.p05_return_pct - 10.0,
            "Volatile IL DEX LP P05 ({:.2}%) must be >10pp worse than {} ({:.2}%)",
            dex_lp.p05_return_pct,
            tg_strat.name,
            tg_strat.p05_return_pct
        );
        assert!(
            dex_lp.cvar95_return_pct < tg_strat.cvar95_return_pct - 10.0,
            "Volatile IL DEX LP CVaR95 ({:.2}%) must be >10pp worse than {} ({:.2}%)",
            dex_lp.cvar95_return_pct,
            tg_strat.name,
            tg_strat.cvar95_return_pct
        );
    }

    // 2e. SOL-denominated tgSOL carries substantially larger USD drawdowns than zero-IL tgUSDC
    assert!(
        tg_sol.p50_max_dd_pct > tg_usdc.p50_max_dd_pct + 20.0,
        "tgSOL median MaxDD ({:.2}%) must materially exceed zero-IL tgUSDC ({:.2}%)",
        tg_sol.p50_max_dd_pct,
        tg_usdc.p50_max_dd_pct
    );

    // 3. Multi-year (3Y / 1095D) compounding proof: zero-fee widening alpha
    let h_3y = summary
        .horizons
        .iter()
        .find(|h| h.horizon_days == 1095)
        .expect("1095D horizon missing");

    let tg_vol_3y = &h_3y.strategies[IDX_TG_VOL];
    let curator_3y = &h_3y.strategies[IDX_CURATOR];
    let tg_ai_3y = &h_3y.strategies[IDX_TG_AI];
    let tg_usdc_3y = &h_3y.strategies[IDX_TG_USDC];

    assert_eq!(tg_vol_3y.p_beats_curator_pct, 100.0);
    assert!(
        tg_vol_3y.p50_profit_usd - curator_3y.p50_profit_usd > 1_500.0,
        "3Y 0%-fee advantage on $10k tgVOL vs 15%-fee curator must exceed $1,500, got ${:.2}",
        tg_vol_3y.p50_profit_usd - curator_3y.p50_profit_usd
    );
    assert!(
        tg_ai_3y.p_profit_gt_0_pct >= 99.5 && tg_usdc_3y.p_profit_gt_0_pct >= 99.5,
        "3Y win rate for tgUSDC ({:.2}%) and Turgalium AI ({:.2}%) must be >= 99.5%",
        tg_usdc_3y.p_profit_gt_0_pct,
        tg_ai_3y.p_profit_gt_0_pct
    );
}
