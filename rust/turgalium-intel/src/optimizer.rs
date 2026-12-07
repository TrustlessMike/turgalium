//! Pure-Rust Fractional-Kelly, Volatility-Targeting, Drawdown-Brake & Carry Portfolio Optimizer.
//!
//! Zero external dependencies, strictly deterministic, strictly causal (no lookahead),
//! enforces `PROTOCOL_FEE_BPS == 0` and `<= 250%` APY cap across all calculations.

use crate::rates::{MAX_SANE_APY_PCT, PROTOCOL_FEE_BPS};
use crate::regime::MarketRegime;

pub const WEIGHT_SUM_BPS: u16 = 10_000;
pub const DEFAULT_KELLY_FRACTION: f64 = 0.45;
pub const DEFAULT_TARGET_VOL_PCT: f64 = 12.0;
pub const DEFAULT_REBALANCE_DEADBAND_BPS: u16 = 500; // 5.0% L1 drift hysteresis

#[derive(Debug, Clone, PartialEq)]
pub struct OptimizerAsset {
    pub id: String,
    pub net_apy_pct: f64,
    pub annualized_vol_pct: f64,
    pub tvl_usd: f64,
    pub il_risk: bool,
    pub stablecoin: bool,
    pub is_perps_fee_pool: bool,
    pub one_click_executable: bool,
    pub current_weight_bps: u16,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PortfolioOptimizeInput {
    pub regime: MarketRegime,
    pub trailing_drawdown_pct: f64,
    pub realized_vol_pct: f64,
    pub lending_utilization_pct: f64,
    pub principal_usd: f64,
    pub kelly_fraction: Option<f64>,
    pub target_vol_pct: Option<f64>,
    pub rebalance_deadband_bps: Option<u16>,
    pub assets: Vec<OptimizerAsset>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct AllocationTarget {
    pub id: String,
    pub target_weight_bps: u16,
    pub current_weight_bps: u16,
    pub delta_bps: i32,
    pub kelly_raw_pct: f64,
    pub est_slippage_bps: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct PortfolioOptimizeOutput {
    pub protocol_fee_bps: u16,
    pub regime: MarketRegime,
    pub drawdown_brake_factor: f64,
    pub vol_scale_factor: f64,
    pub expected_portfolio_apy_pct: f64,
    pub expected_portfolio_vol_pct: f64,
    pub expected_sharpe_proxy: f64,
    pub turnover_bps: u16,
    pub est_rebalance_cost_bps: f64,
    pub expected_30d_gain_bps: f64,
    pub should_rebalance: bool,
    pub skip_reason: Option<String>,
    pub allocations: Vec<AllocationTarget>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EmodeCarryInput {
    pub collateral_apy_pct: f64,
    pub borrow_apy_pct: f64,
    pub liquidation_ltv_pct: f64,
    pub max_leverage: Option<f64>,
    pub safety_ltv_buffer_pct: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct EmodeCarryOutput {
    pub protocol_fee_bps: u16,
    pub positive_carry: bool,
    pub spread_apy_pct: f64,
    pub recommended_leverage: f64,
    pub target_ltv_pct: f64,
    pub depeg_liquidation_buffer_pct: f64,
    pub unlevered_apy_pct: f64,
    pub net_levered_apy_pct: f64,
}

fn sanitize_rate(val: f64) -> f64 {
    if !val.is_finite() || val < 0.0 {
        0.0
    } else {
        val.min(MAX_SANE_APY_PCT)
    }
}

fn sanitize_non_neg(val: f64, max_v: f64) -> f64 {
    if !val.is_finite() || val < 0.0 {
        0.0
    } else {
        val.min(max_v)
    }
}

/// TVL-aware round-trip execution slippage estimate in bps (square-root market impact model).
pub fn estimate_trade_slippage_bps(trade_usd: f64, tvl_usd: f64, stablecoin: bool) -> f64 {
    let trade = sanitize_non_neg(trade_usd, 1_000_000_000.0);
    if trade <= 0.0 {
        return 0.0;
    }
    let tvl = if tvl_usd.is_finite() && tvl_usd > 10_000.0 {
        tvl_usd
    } else {
        100_000.0
    };
    let base_bps = if stablecoin { 1.5 } else { 4.5 };
    let impact_coeff = if stablecoin { 12.0 } else { 35.0 };
    let ratio = (trade / tvl).clamp(0.0, 1.0);
    (base_bps + impact_coeff * ratio.sqrt()).min(500.0)
}

/// Compute optimal safe correlated E-Mode positive-carry loop (e.g. LST collateral / SOL debt).
/// Automatically deleverages to 1.0x whenever carry spread <= 0.15% APY.
pub fn compute_emode_carry(input: &EmodeCarryInput) -> EmodeCarryOutput {
    let coll = sanitize_rate(input.collateral_apy_pct);
    let borrow = sanitize_rate(input.borrow_apy_pct);
    let liq_ltv = sanitize_non_neg(input.liquidation_ltv_pct, 95.0).max(50.0);
    let buffer = sanitize_non_neg(input.safety_ltv_buffer_pct.unwrap_or(12.0), 40.0).max(5.0);
    let max_lev = sanitize_non_neg(input.max_leverage.unwrap_or(3.0), 4.0).max(1.0);

    let spread = coll - borrow;
    if spread <= 0.15 {
        return EmodeCarryOutput {
            protocol_fee_bps: PROTOCOL_FEE_BPS,
            positive_carry: false,
            spread_apy_pct: (spread * 100.0).round() / 100.0,
            recommended_leverage: 1.0,
            target_ltv_pct: 0.0,
            depeg_liquidation_buffer_pct: 100.0,
            unlevered_apy_pct: (coll * 100.0).round() / 100.0,
            net_levered_apy_pct: (coll * 100.0).round() / 100.0,
        };
    }

    let safe_ltv = (liq_ltv - buffer).clamp(0.0, 82.0);
    let ltv_max_lev = if safe_ltv < 99.0 {
        1.0 / (1.0 - safe_ltv / 100.0)
    } else {
        1.0
    };
    // Scale leverage gently with spread quality (full safe leverage once spread >= 1.5%)
    let spread_scale = (spread / 1.5).clamp(0.35, 1.0);
    let raw_lev = 1.0 + (ltv_max_lev.min(max_lev) - 1.0) * spread_scale;
    let rec_lev = ((raw_lev * 100.0).round() / 100.0).clamp(1.0, max_lev);
    let target_ltv = ((1.0 - 1.0 / rec_lev) * 100.0).clamp(0.0, safe_ltv);
    let depeg_buf = if liq_ltv > 0.0 {
        ((1.0 - target_ltv / liq_ltv) * 100.0).clamp(0.0, 100.0)
    } else {
        0.0
    };
    let net_apy = (rec_lev * coll - (rec_lev - 1.0) * borrow).clamp(0.0, MAX_SANE_APY_PCT);

    EmodeCarryOutput {
        protocol_fee_bps: PROTOCOL_FEE_BPS,
        positive_carry: true,
        spread_apy_pct: (spread * 100.0).round() / 100.0,
        recommended_leverage: rec_lev,
        target_ltv_pct: (target_ltv * 100.0).round() / 100.0,
        depeg_liquidation_buffer_pct: (depeg_buf * 100.0).round() / 100.0,
        unlevered_apy_pct: (coll * 100.0).round() / 100.0,
        net_levered_apy_pct: (net_apy * 100.0).round() / 100.0,
    }
}

/// Optimize continuous portfolio allocation weights using Fractional Kelly + Volatility Targeting
/// + Causal Drawdown Brake + Hysteresis Deadband (strictly 0% Turgalium protocol fee).
pub fn optimize_portfolio(input: &PortfolioOptimizeInput) -> PortfolioOptimizeOutput {
    if input.assets.is_empty() {
        return PortfolioOptimizeOutput {
            protocol_fee_bps: PROTOCOL_FEE_BPS,
            regime: input.regime,
            drawdown_brake_factor: 1.0,
            vol_scale_factor: 1.0,
            expected_portfolio_apy_pct: 0.0,
            expected_portfolio_vol_pct: 0.0,
            expected_sharpe_proxy: 0.0,
            turnover_bps: 0,
            est_rebalance_cost_bps: 0.0,
            expected_30d_gain_bps: 0.0,
            should_rebalance: false,
            skip_reason: Some("no_assets".to_string()),
            allocations: Vec::new(),
        };
    }

    let kelly_frac = input
        .kelly_fraction
        .filter(|x| x.is_finite())
        .unwrap_or(DEFAULT_KELLY_FRACTION)
        .clamp(0.10, 0.75);
    let target_vol = input
        .target_vol_pct
        .filter(|x| x.is_finite())
        .unwrap_or(DEFAULT_TARGET_VOL_PCT)
        .clamp(3.0, 35.0);
    let deadband_bps = input
        .rebalance_deadband_bps
        .unwrap_or(DEFAULT_REBALANCE_DEADBAND_BPS)
        .min(5_000);
    let principal = sanitize_non_neg(input.principal_usd, 1_000_000_000.0).max(10.0);
    let dd = sanitize_non_neg(input.trailing_drawdown_pct, 99.0);
    let mkt_vol = sanitize_non_neg(input.realized_vol_pct, 300.0);
    let util = sanitize_non_neg(input.lending_utilization_pct, 100.0);

    // 1. Causal CPPI Drawdown Brake + Stress Damper (starts de-risking cleanly past 1.5% DD)
    let mut dd_brake = if dd <= 1.5 {
        1.0
    } else {
        (1.0 - ((dd - 1.5) / 6.0) * 0.90).clamp(0.10, 1.0)
    };
    if matches!(input.regime, MarketRegime::RiskOffStress) {
        dd_brake *= 0.35;
    } else if util > 88.0 {
        dd_brake *= 0.55;
    }
    dd_brake = dd_brake.clamp(0.08, 1.0);

    // 2. Identify live no-IL stablecoin benchmark rate (zero hardcoded floor!)
    let mut best_stable_idx: Option<usize> = None;
    let mut best_stable_apy = -1.0_f64;
    for (idx, a) in input.assets.iter().enumerate() {
        if a.stablecoin && !a.il_risk {
            let apy = sanitize_rate(a.net_apy_pct);
            if apy > best_stable_apy {
                best_stable_apy = apy;
                best_stable_idx = Some(idx);
            }
        }
    }
    let rf_pct = best_stable_apy.max(0.0);

    // 3. Regime-aware risky cap & Fractional Kelly sizing per asset
    let regime_risk_cap = match input.regime {
        MarketRegime::HighVolChop => 0.80,
        MarketRegime::TrendingBull => 0.78,
        MarketRegime::LowVolCompress => 0.55,
        MarketRegime::RiskOffStress => 0.20,
    };

    let mut raw_kelly = vec![0.0_f64; input.assets.len()];
    let mut risky_weights = vec![0.0_f64; input.assets.len()];
    let mut risky_sum = 0.0_f64;

    for (idx, a) in input.assets.iter().enumerate() {
        let apy = sanitize_rate(a.net_apy_pct);
        if a.stablecoin && !a.il_risk {
            continue;
        }
        // Penalize unhedged IL pools heavily (realized drag eats headline APR)
        let il_haircut = if a.il_risk { 0.45 } else { 1.0 };
        let effective_apy = apy * il_haircut;
        let excess = (effective_apy - rf_pct) / 100.0;
        if excess <= 0.0 {
            continue;
        }
        let sigma = (sanitize_non_neg(a.annualized_vol_pct, 300.0).max(5.0)) / 100.0;
        let sharpe = excess / sigma;
        // Skip low-quality IL traps whose net Sharpe is weak
        if a.il_risk && sharpe < 0.75 {
            continue;
        }
        let f_star = (kelly_frac * excess / (sigma * sigma)).clamp(0.0, 1.0);
        raw_kelly[idx] = f_star;

        // Regime fit multiplier (JLP excels in High-Vol Chop; pure spot lags in stress)
        let regime_mult = if a.is_perps_fee_pool {
            match input.regime {
                MarketRegime::HighVolChop => 1.15,
                MarketRegime::TrendingBull => 1.05,
                MarketRegime::LowVolCompress => 0.85,
                MarketRegime::RiskOffStress => 0.35,
            }
        } else {
            match input.regime {
                MarketRegime::TrendingBull => 0.90,
                MarketRegime::HighVolChop => 0.45,
                MarketRegime::LowVolCompress => 0.55,
                MarketRegime::RiskOffStress => 0.20,
            }
        };

        let w = (f_star * regime_mult * dd_brake).clamp(0.0, regime_risk_cap);
        risky_weights[idx] = w;
        risky_sum += w;
    }

    // 4. Volatility-Targeting Scaler (keeps portfolio vol <= target_vol_pct)
    let mut vol_scale = 1.0_f64;
    if risky_sum > 0.0 {
        // Conservative upper-bound vol (weighted sum * correlation factor 0.92) + macro vol adjustment
        let mut weighted_vol = 0.0_f64;
        for (idx, a) in input.assets.iter().enumerate() {
            if risky_weights[idx] > 0.0 {
                let asset_vol = sanitize_non_neg(a.annualized_vol_pct, 300.0).max(5.0);
                // Adapt to live realized market vol regime
                let vol_regime_adj = if mkt_vol > 75.0 {
                    (mkt_vol / 75.0).clamp(1.0, 1.8)
                } else {
                    1.0
                };
                weighted_vol += risky_weights[idx] * asset_vol * vol_regime_adj;
            }
        }
        let est_risky_vol = weighted_vol * 0.92;
        if est_risky_vol > target_vol && est_risky_vol > 0.0 {
            vol_scale = (target_vol / est_risky_vol).clamp(0.15, 1.0);
        }
        // Enforce regime_risk_cap ceiling on total risky sleeve
        let cap_scale = if risky_sum * vol_scale > regime_risk_cap {
            regime_risk_cap / (risky_sum * vol_scale)
        } else {
            1.0
        };
        let total_scale = vol_scale * cap_scale;
        risky_sum = 0.0;
        for w in &mut risky_weights {
            *w *= total_scale;
            risky_sum += *w;
        }
    }

    // 5. Assign remaining weight to verified No-IL Stablecoins (weighted by live APY)
    let mut final_w = risky_weights.clone();
    let stable_rem = (1.0 - risky_sum).clamp(0.0, 1.0);
    if stable_rem > 0.0 {
        let mut stable_indices: Vec<(usize, f64)> = input
            .assets
            .iter()
            .enumerate()
            .filter(|(_, a)| a.stablecoin && !a.il_risk)
            .map(|(i, a)| (i, sanitize_rate(a.net_apy_pct)))
            .collect();
        stable_indices.sort_by(|a, b| b.1.total_cmp(&a.1));

        if !stable_indices.is_empty() {
            // Concentrate in top 2 highest-yield no-IL stables (70/30 or 100% if only 1)
            if stable_indices.len() == 1 || stable_indices[0].1 >= stable_indices[1].1 + 2.5 {
                final_w[stable_indices[0].0] += stable_rem;
            } else {
                final_w[stable_indices[0].0] += stable_rem * 0.70;
                final_w[stable_indices[1].0] += stable_rem * 0.30;
            }
        } else if let Some(bi) = best_stable_idx {
            final_w[bi] += stable_rem;
        } else {
            // No stablecoin in universe: normalize existing positive weights or pick highest-APY asset
            if risky_sum > 0.0 {
                for w in &mut final_w {
                    *w /= risky_sum;
                }
            } else {
                let mut best_i = 0usize;
                let mut best_r = -1.0_f64;
                for (i, a) in input.assets.iter().enumerate() {
                    let r = sanitize_rate(a.net_apy_pct);
                    if r > best_r {
                        best_r = r;
                        best_i = i;
                    }
                }
                final_w[best_i] = 1.0;
            }
        }
    }

    // 6. Exact integer bps projection summing to 10,000 bps (largest-remainder rounding)
    let mut target_bps = vec![0u16; input.assets.len()];
    let mut sum_bps: i32 = 0;
    let mut remainders: Vec<(usize, f64)> = Vec::with_capacity(input.assets.len());
    for (i, &w) in final_w.iter().enumerate() {
        let exact = (w * (WEIGHT_SUM_BPS as f64)).clamp(0.0, WEIGHT_SUM_BPS as f64);
        let floored = exact.floor() as u16;
        target_bps[i] = floored;
        sum_bps += floored as i32;
        remainders.push((i, exact - (floored as f64)));
    }
    remainders.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let mut rem_idx = 0usize;
    while sum_bps < WEIGHT_SUM_BPS as i32 && !remainders.is_empty() {
        let i = remainders[rem_idx % remainders.len()].0;
        if target_bps[i] < WEIGHT_SUM_BPS {
            target_bps[i] += 1;
            sum_bps += 1;
        }
        rem_idx += 1;
    }

    // 7. Portfolio expected APY, volatility, Sharpe, turnover & Hysteresis Rebalance Gate
    let mut cur_apy = 0.0_f64;
    let mut target_apy = 0.0_f64;
    let mut target_vol_est = 0.0_f64;
    let mut l1_diff: i32 = 0;
    let mut current_sum: u32 = 0;
    let mut est_cost_bps = 0.0_f64;
    let mut allocations = Vec::with_capacity(input.assets.len());

    for (i, a) in input.assets.iter().enumerate() {
        let apy = sanitize_rate(a.net_apy_pct);
        let vol = sanitize_non_neg(a.annualized_vol_pct, 300.0);
        let tw = target_bps[i];
        let cw = a.current_weight_bps.min(WEIGHT_SUM_BPS);
        current_sum += cw as u32;
        let delta = (tw as i32) - (cw as i32);
        l1_diff += delta.abs();

        let trade_frac = (delta.abs() as f64) / (WEIGHT_SUM_BPS as f64);
        let slip_bps = estimate_trade_slippage_bps(principal * trade_frac, a.tvl_usd, a.stablecoin);
        est_cost_bps += trade_frac * slip_bps;

        cur_apy += (cw as f64 / 10_000.0) * apy;
        target_apy += (tw as f64 / 10_000.0) * apy;
        target_vol_est += (tw as f64 / 10_000.0) * vol;

        allocations.push(AllocationTarget {
            id: a.id.clone(),
            target_weight_bps: tw,
            current_weight_bps: cw,
            delta_bps: delta,
            kelly_raw_pct: (raw_kelly[i] * 10_000.0).round() / 100.0,
            est_slippage_bps: (slip_bps * 100.0).round() / 100.0,
        });
    }

    let turnover_bps = ((l1_diff / 2).clamp(0, WEIGHT_SUM_BPS as i32)) as u16;
    let expected_30d_gain_bps = ((target_apy - cur_apy) * 100.0) * (30.0 / 365.0);
    let is_initial_deploy = current_sum == 0;
    let is_stress_derisk = dd >= 4.0 || matches!(input.regime, MarketRegime::RiskOffStress);

    let (should_rebalance, skip_reason) = if is_initial_deploy {
        (true, None)
    } else if turnover_bps < deadband_bps && !is_stress_derisk {
        (false, Some("within_hysteresis_deadband".to_string()))
    } else if !is_stress_derisk && expected_30d_gain_bps < est_cost_bps * 2.0 {
        (false, Some("slippage_exceeds_30d_gain".to_string()))
    } else {
        (true, None)
    };

    let exp_vol = (target_vol_est * 0.92).max(0.25);
    let sharpe = ((target_apy - 3.2) / exp_vol).clamp(-10.0, 50.0);

    PortfolioOptimizeOutput {
        protocol_fee_bps: PROTOCOL_FEE_BPS,
        regime: input.regime,
        drawdown_brake_factor: (dd_brake * 1000.0).round() / 1000.0,
        vol_scale_factor: (vol_scale * 1000.0).round() / 1000.0,
        expected_portfolio_apy_pct: (target_apy * 100.0).round() / 100.0,
        expected_portfolio_vol_pct: (exp_vol * 100.0).round() / 100.0,
        expected_sharpe_proxy: (sharpe * 100.0).round() / 100.0,
        turnover_bps,
        est_rebalance_cost_bps: (est_cost_bps * 100.0).round() / 100.0,
        expected_30d_gain_bps: (expected_30d_gain_bps * 100.0).round() / 100.0,
        should_rebalance,
        skip_reason,
        allocations,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_assets(current: [u16; 3]) -> Vec<OptimizerAsset> {
        vec![
            OptimizerAsset {
                id: "jlp".into(),
                net_apy_pct: 34.1,
                annualized_vol_pct: 22.0,
                tvl_usd: 580_000_000.0,
                il_risk: false,
                stablecoin: false,
                is_perps_fee_pool: true,
                one_click_executable: true,
                current_weight_bps: current[0],
            },
            OptimizerAsset {
                id: "usdc-core".into(),
                net_apy_pct: 12.5,
                annualized_vol_pct: 0.6,
                tvl_usd: 150_000_000.0,
                il_risk: false,
                stablecoin: true,
                is_perps_fee_pool: false,
                one_click_executable: true,
                current_weight_bps: current[1],
            },
            OptimizerAsset {
                id: "il-dex-lp".into(),
                net_apy_pct: 42.0,
                annualized_vol_pct: 68.0,
                tvl_usd: 2_500_000.0,
                il_risk: true,
                stablecoin: false,
                is_perps_fee_pool: false,
                one_click_executable: false,
                current_weight_bps: current[2],
            },
        ]
    }

    #[test]
    fn kelly_optimizer_concentrates_in_high_sharpe_jlp_and_stable_barbell_with_zero_fee() {
        let out = optimize_portfolio(&PortfolioOptimizeInput {
            regime: MarketRegime::HighVolChop,
            trailing_drawdown_pct: 0.5,
            realized_vol_pct: 55.0,
            lending_utilization_pct: 72.0,
            principal_usd: 10_000.0,
            kelly_fraction: None,
            target_vol_pct: None,
            rebalance_deadband_bps: None,
            assets: sample_assets([0, 0, 0]),
        });
        assert_eq!(out.protocol_fee_bps, 0);
        let sum: u32 = out.allocations.iter().map(|a| a.target_weight_bps as u32).sum();
        assert_eq!(sum, 10_000);
        let jlp = out.allocations.iter().find(|a| a.id == "jlp").unwrap();
        let usdc = out.allocations.iter().find(|a| a.id == "usdc-core").unwrap();
        let il = out.allocations.iter().find(|a| a.id == "il-dex-lp").unwrap();
        assert!(jlp.target_weight_bps >= 5_000, "expected JLP >= 50%, got {}", jlp.target_weight_bps);
        assert!(usdc.target_weight_bps >= 2_000, "expected stable cushion >= 20%, got {}", usdc.target_weight_bps);
        assert_eq!(il.target_weight_bps, 0, "IL trap must be rejected");
        assert!(out.expected_portfolio_apy_pct >= 23.0, "expected high blended APY >= 23%, got {}", out.expected_portfolio_apy_pct);
        assert!(out.should_rebalance);
    }

    #[test]
    fn drawdown_brake_and_stress_shift_capital_to_no_il_stables() {
        let out = optimize_portfolio(&PortfolioOptimizeInput {
            regime: MarketRegime::RiskOffStress,
            trailing_drawdown_pct: 8.5,
            realized_vol_pct: 145.0,
            lending_utilization_pct: 93.0,
            principal_usd: 10_000.0,
            kelly_fraction: None,
            target_vol_pct: None,
            rebalance_deadband_bps: None,
            assets: sample_assets([7_000, 3_000, 0]),
        });
        let usdc = out.allocations.iter().find(|a| a.id == "usdc-core").unwrap();
        assert!(usdc.target_weight_bps >= 8_000, "stress drawdown must shift >= 80% into stables, got {}", usdc.target_weight_bps);
        assert!(out.should_rebalance, "stress de-risk must bypass deadband");
    }

    #[test]
    fn hysteresis_deadband_skips_useless_small_churn() {
        let initial = optimize_portfolio(&PortfolioOptimizeInput {
            regime: MarketRegime::HighVolChop,
            trailing_drawdown_pct: 0.0,
            realized_vol_pct: 55.0,
            lending_utilization_pct: 70.0,
            principal_usd: 10_000.0,
            kelly_fraction: None,
            target_vol_pct: None,
            rebalance_deadband_bps: Some(500),
            assets: sample_assets([0, 0, 0]),
        });
        let cur = [
            initial.allocations[0].target_weight_bps.saturating_sub(150),
            initial.allocations[1].target_weight_bps + 150,
            0,
        ];
        let next = optimize_portfolio(&PortfolioOptimizeInput {
            regime: MarketRegime::HighVolChop,
            trailing_drawdown_pct: 0.0,
            realized_vol_pct: 55.0,
            lending_utilization_pct: 70.0,
            principal_usd: 10_000.0,
            kelly_fraction: None,
            target_vol_pct: None,
            rebalance_deadband_bps: Some(500),
            assets: sample_assets(cur),
        });
        assert!(!next.should_rebalance);
        assert_eq!(next.skip_reason.as_deref(), Some("within_hysteresis_deadband"));
    }

    #[test]
    fn emode_carry_amplifies_positive_spread_and_deleverages_negative_spread() {
        let pos = compute_emode_carry(&EmodeCarryInput {
            collateral_apy_pct: 6.1,
            borrow_apy_pct: 4.0,
            liquidation_ltv_pct: 90.0,
            max_leverage: Some(3.0),
            safety_ltv_buffer_pct: Some(12.0),
        });
        assert!(pos.positive_carry);
        assert!(pos.recommended_leverage > 2.5);
        assert!(pos.net_levered_apy_pct >= 10.29 && pos.net_levered_apy_pct <= 10.31, "expected exact 10.30% net carry (3x*6.1 - 2x*4.0), got {}", pos.net_levered_apy_pct);
        assert!(pos.depeg_liquidation_buffer_pct > 12.0);

        let neg = compute_emode_carry(&EmodeCarryInput {
            collateral_apy_pct: 5.5,
            borrow_apy_pct: 6.2,
            liquidation_ltv_pct: 90.0,
            max_leverage: Some(3.0),
            safety_ltv_buffer_pct: Some(12.0),
        });
        assert!(!neg.positive_carry);
        assert_eq!(neg.recommended_leverage, 1.0);
        assert_eq!(neg.net_levered_apy_pct, 5.5);
    }
}
