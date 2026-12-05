//! Deterministic Market Conditions Regime Classifier for Solana DeFi.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MarketRegime {
    HighVolChop = 0,
    TrendingBull = 1,
    RiskOffStress = 2,
    LowVolCompress = 3,
}

impl MarketRegime {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::HighVolChop => "HIGH_VOL_CHOP",
            Self::TrendingBull => "TRENDING_BULL",
            Self::RiskOffStress => "RISK_OFF_STRESS",
            Self::LowVolCompress => "LOW_VOL_COMPRESS",
        }
    }

    pub fn code(&self) -> u8 {
        *self as u8
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct MarketConditions {
    pub sol_change_24h_pct: f64,
    pub sol_realized_vol_pct: f64,
    pub usdc_borrow_apr_pct: f64,
    pub sol_borrow_apr_pct: f64,
    pub jlp_apy_pct: f64,
    pub avg_lending_utilization_pct: f64,
    pub top_stable_apy_pct: f64,
    pub top_sol_lst_apy_pct: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RegimeScores {
    pub high_vol_chop: f64,
    pub trending_bull: f64,
    pub risk_off_stress: f64,
    pub low_vol_compress: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RegimeClassification {
    pub regime: MarketRegime,
    pub regime_code: u8,
    pub confidence_pct: f64,
    pub rationale: String,
    pub scores: RegimeScores,
}

fn clamp01(x: f64) -> f64 {
    if !x.is_finite() {
        return 0.0;
    }
    x.clamp(0.0, 1.0)
}

fn ramp(x: f64, lo: f64, hi: f64) -> f64 {
    if (hi - lo).abs() < f64::EPSILON {
        return if x >= hi { 1.0 } else { 0.0 };
    }
    clamp01((x - lo) / (hi - lo))
}

fn sanitize(val: f64, fallback: f64, min_v: f64, max_v: f64) -> (f64, bool) {
    if val.is_finite() {
        (val.clamp(min_v, max_v), false)
    } else {
        (fallback, true)
    }
}

/// Deterministically classify the Solana DeFi market regime from live macro & rate inputs.
pub fn classify_market_regime(raw: &MarketConditions) -> RegimeClassification {
    let (sol_24h, d1) = sanitize(raw.sol_change_24h_pct, 0.0, -90.0, 200.0);
    let (sol_vol, d2) = sanitize(raw.sol_realized_vol_pct, 50.0, 0.0, 300.0);
    let (usdc_bor, d3) = sanitize(raw.usdc_borrow_apr_pct, 7.0, 0.0, 250.0);
    let (sol_bor, d4) = sanitize(raw.sol_borrow_apr_pct, 5.0, 0.0, 250.0);
    let (jlp_apy, d5) = sanitize(raw.jlp_apy_pct, 20.0, -50.0, 250.0);
    let (util, d6) = sanitize(raw.avg_lending_utilization_pct, 65.0, 0.0, 100.0);
    let (top_stable, d7) = sanitize(raw.top_stable_apy_pct, 6.0, 0.0, 250.0);
    let (top_lst, d8) = sanitize(raw.top_sol_lst_apy_pct, 7.0, 0.0, 250.0);
    let degraded_inputs = [d1, d2, d3, d4, d5, d6, d7, d8].iter().filter(|&&x| x).count();

    // 1. RISK_OFF_STRESS: sharp drawdown, liquidity crunch, spiking borrow costs or extreme vol
    let drawdown_sig = ramp(-sol_24h, 3.5, 11.0);
    let crunch_util_sig = ramp(util, 82.0, 96.0);
    let borrow_spike_sig = (ramp(usdc_bor, 16.0, 35.0) + ramp(sol_bor, 12.0, 28.0)) * 0.5;
    let extreme_vol_sig = ramp(sol_vol, 75.0, 125.0);
    let jlp_drawdown_sig = ramp(-jlp_apy, 0.0, 15.0);
    let risk_off_stress = clamp01(
        0.38 * drawdown_sig
            + 0.24 * crunch_util_sig
            + 0.18 * borrow_spike_sig
            + 0.15 * extreme_vol_sig
            + 0.05 * jlp_drawdown_sig,
    );

    // 2. TRENDING_BULL: strong positive SOL momentum, healthy borrow appetite without full crunch, strong LST/JLP carry
    let bull_mom_sig = ramp(sol_24h, 2.0, 8.5);
    let healthy_demand_sig = ramp(usdc_bor, 6.5, 16.0) * (1.0 - 0.65 * ramp(util, 90.0, 98.0));
    let carry_strength_sig = 0.5 * ramp(top_lst, 6.2, 9.5) + 0.5 * ramp(jlp_apy, 18.0, 42.0);
    let contained_vol_sig = 1.0 - ramp(sol_vol, 90.0, 140.0);
    let not_drawdown = 1.0 - ramp(-sol_24h, 0.5, 4.0);
    let trending_bull = clamp01(
        (0.45 * bull_mom_sig
            + 0.25 * healthy_demand_sig
            + 0.18 * carry_strength_sig
            + 0.12 * contained_vol_sig)
            * not_drawdown,
    );

    // 3. HIGH_VOL_CHOP: elevated realized volatility with whipsaw/range-bound price action and high perps fee capture
    let high_vol_sig = ramp(sol_vol, 55.0, 95.0);
    let range_whipsaw_sig = 1.0 - ramp(sol_24h.abs(), 4.5, 11.0);
    let perp_fee_sig = ramp(jlp_apy, 22.0, 48.0);
    let mid_util_sig = 1.0 - ramp((util - 72.0).abs(), 18.0, 35.0);
    let high_vol_chop = clamp01(
        0.42 * high_vol_sig
            + 0.25 * range_whipsaw_sig
            + 0.23 * perp_fee_sig
            + 0.10 * mid_util_sig,
    );

    // 4. LOW_VOL_COMPRESS: compressed realized vol, muted 24h move, low borrow/stable rates, ample lending slack
    let low_vol_sig = 1.0 - ramp(sol_vol, 30.0, 62.0);
    let flat_price_sig = 1.0 - ramp(sol_24h.abs(), 2.0, 6.5);
    let compressed_rates_sig =
        0.55 * (1.0 - ramp(usdc_bor, 5.5, 12.0)) + 0.45 * (1.0 - ramp(top_stable, 5.5, 11.0));
    let slack_util_sig = 1.0 - ramp(util, 58.0, 82.0);
    let low_vol_compress = clamp01(
        0.38 * low_vol_sig
            + 0.22 * flat_price_sig
            + 0.25 * compressed_rates_sig
            + 0.15 * slack_util_sig,
    );

    // Conservative deterministic tie-break order: RISK_OFF_STRESS > HIGH_VOL_CHOP > TRENDING_BULL > LOW_VOL_COMPRESS
    let ranked = [
        (MarketRegime::RiskOffStress, risk_off_stress),
        (MarketRegime::HighVolChop, high_vol_chop),
        (MarketRegime::TrendingBull, trending_bull),
        (MarketRegime::LowVolCompress, low_vol_compress),
    ];

    let mut best_idx = 0usize;
    for i in 1..ranked.len() {
        if ranked[i].1 > ranked[best_idx].1 + 1e-12 {
            best_idx = i;
        }
    }
    let best_regime = ranked[best_idx].0;
    let best_score = ranked[best_idx].1;

    let mut second_score = 0.0_f64;
    for (i, &(_, sc)) in ranked.iter().enumerate() {
        if i != best_idx && sc > second_score {
            second_score = sc;
        }
    }

    let margin = (best_score - second_score).max(0.0);
    let mut confidence = 42.0 + 36.0 * best_score + 22.0 * clamp01(margin / 0.35);
    if degraded_inputs > 0 {
        confidence -= (degraded_inputs as f64) * 6.0;
    }
    let confidence_pct = (confidence.clamp(20.0, 99.0) * 10.0).round() / 10.0;

    let rationale = match best_regime {
        MarketRegime::RiskOffStress => format!(
            "Risk-off stress: SOL 24h {:+.1}%, vol {:.0}%, lending util {:.0}%, USDC borrow {:.1}% APR; favor liquid stables & conservative LSTs.",
            sol_24h, sol_vol, util, usdc_bor
        ),
        MarketRegime::TrendingBull => format!(
            "Trending bull: SOL 24h {:+.1}%, USDC borrow {:.1}% APR, top LST {:.1}% APY, JLP {:.1}% APY; favor SOL LSTs & positive-carry perps.",
            sol_24h, usdc_bor, top_lst, jlp_apy
        ),
        MarketRegime::HighVolChop => format!(
            "High-vol chop: realized vol {:.0}%, SOL 24h {:+.1}%, JLP {:.1}% APY capturing two-way flow; favor perp fee capture & low-IL stables.",
            sol_vol, sol_24h, jlp_apy
        ),
        MarketRegime::LowVolCompress => format!(
            "Low-vol compression: vol {:.0}%, lending util {:.0}%, top stable {:.1}% APY, USDC borrow {:.1}% APR; favor base LSTs & low-IL carry.",
            sol_vol, util, top_stable, usdc_bor
        ),
    };

    RegimeClassification {
        regime: best_regime,
        regime_code: best_regime.code(),
        confidence_pct,
        rationale,
        scores: RegimeScores {
            high_vol_chop: (high_vol_chop * 1000.0).round() / 1000.0,
            trending_bull: (trending_bull * 1000.0).round() / 1000.0,
            risk_off_stress: (risk_off_stress * 1000.0).round() / 1000.0,
            low_vol_compress: (low_vol_compress * 1000.0).round() / 1000.0,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_risk_off_stress() {
        let res = classify_market_regime(&MarketConditions {
            sol_change_24h_pct: -10.5,
            sol_realized_vol_pct: 115.0,
            usdc_borrow_apr_pct: 24.0,
            sol_borrow_apr_pct: 19.0,
            jlp_apy_pct: 12.0,
            avg_lending_utilization_pct: 93.0,
            top_stable_apy_pct: 18.0,
            top_sol_lst_apy_pct: 7.2,
        });
        assert_eq!(res.regime, MarketRegime::RiskOffStress);
        assert_eq!(res.regime_code, 2);
        assert!(res.confidence_pct >= 75.0 && res.confidence_pct <= 100.0);
        assert!(res.rationale.contains("Risk-off stress"));
    }

    #[test]
    fn classifies_trending_bull() {
        let res = classify_market_regime(&MarketConditions {
            sol_change_24h_pct: 7.8,
            sol_realized_vol_pct: 54.0,
            usdc_borrow_apr_pct: 12.5,
            sol_borrow_apr_pct: 6.2,
            jlp_apy_pct: 36.0,
            avg_lending_utilization_pct: 76.0,
            top_stable_apy_pct: 10.5,
            top_sol_lst_apy_pct: 8.1,
        });
        assert_eq!(res.regime, MarketRegime::TrendingBull);
        assert_eq!(res.regime_code, 1);
        assert!(res.confidence_pct >= 65.0 && res.confidence_pct <= 100.0);
    }

    #[test]
    fn classifies_high_vol_chop() {
        let res = classify_market_regime(&MarketConditions {
            sol_change_24h_pct: -1.1,
            sol_realized_vol_pct: 89.0,
            usdc_borrow_apr_pct: 9.0,
            sol_borrow_apr_pct: 5.5,
            jlp_apy_pct: 46.0,
            avg_lending_utilization_pct: 71.0,
            top_stable_apy_pct: 8.5,
            top_sol_lst_apy_pct: 7.5,
        });
        assert_eq!(res.regime, MarketRegime::HighVolChop);
        assert_eq!(res.regime_code, 0);
        assert!(res.confidence_pct >= 65.0 && res.confidence_pct <= 100.0);
    }

    #[test]
    fn classifies_low_vol_compress() {
        let res = classify_market_regime(&MarketConditions {
            sol_change_24h_pct: 0.4,
            sol_realized_vol_pct: 26.0,
            usdc_borrow_apr_pct: 4.2,
            sol_borrow_apr_pct: 2.8,
            jlp_apy_pct: 14.0,
            avg_lending_utilization_pct: 52.0,
            top_stable_apy_pct: 4.9,
            top_sol_lst_apy_pct: 6.8,
        });
        assert_eq!(res.regime, MarketRegime::LowVolCompress);
        assert_eq!(res.regime_code, 3);
        assert!(res.confidence_pct >= 70.0 && res.confidence_pct <= 100.0);
    }

    #[test]
    fn sanitizes_nan_inputs_deterministically() {
        let res = classify_market_regime(&MarketConditions {
            sol_change_24h_pct: f64::NAN,
            sol_realized_vol_pct: f64::INFINITY,
            usdc_borrow_apr_pct: -10.0,
            sol_borrow_apr_pct: f64::NEG_INFINITY,
            jlp_apy_pct: 15.0,
            avg_lending_utilization_pct: 60.0,
            top_stable_apy_pct: 5.0,
            top_sol_lst_apy_pct: 7.0,
        });
        assert!(res.confidence_pct >= 0.0 && res.confidence_pct <= 100.0);
        assert!(!res.rationale.is_empty());
    }
}
