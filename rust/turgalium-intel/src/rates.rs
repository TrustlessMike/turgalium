//! Exact APR <-> APY mathematical kernel (f64 + integer bps helpers).
//! Hard invariant: Turgalium protocol fee is ALWAYS 0 bps (`PROTOCOL_FEE_BPS == 0`).

pub const PROTOCOL_FEE_BPS: u16 = 0;
pub const MAX_SANE_APY_PCT: f64 = 250.0;
pub const MAX_SANE_APY_BPS: u32 = 25_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CompoundingModel {
    Continuous,
    Daily,
    Epoch,
    Weekly,
    Simple,
}

impl CompoundingModel {
    pub fn from_str_label(s: &str) -> Result<Self, String> {
        match s.trim().to_ascii_lowercase().as_str() {
            "continuous" | "cont" => Ok(Self::Continuous),
            "daily" | "day" | "365" => Ok(Self::Daily),
            "epoch" | "solana_epoch" | "146" => Ok(Self::Epoch),
            "weekly" | "week" | "52" => Ok(Self::Weekly),
            "simple" | "annual" | "none" | "1" => Ok(Self::Simple),
            other => Err(format!("unsupported compounding model '{}'", other)),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Continuous => "continuous",
            Self::Daily => "daily",
            Self::Epoch => "epoch",
            Self::Weekly => "weekly",
            Self::Simple => "simple",
        }
    }

    /// Canonical compounding periods per year (`0` denotes continuous compounding).
    pub fn periods_per_year(&self) -> u16 {
        match self {
            Self::Continuous => 0,
            Self::Daily => 365,
            Self::Epoch => 146,
            Self::Weekly => 52,
            Self::Simple => 1,
        }
    }
}

/// Convert nominal APR (%) to exact effective APY (%) under `model`.
pub fn apr_to_apy_pct(apr_pct: f64, model: CompoundingModel) -> Result<f64, String> {
    if !apr_pct.is_finite() {
        return Err("apr_pct must be finite".to_string());
    }
    if apr_pct == 0.0 {
        return Ok(0.0);
    }
    let r = apr_pct / 100.0;
    let apy_dec = match model {
        CompoundingModel::Continuous => r.exp_m1(),
        CompoundingModel::Simple => r,
        CompoundingModel::Daily | CompoundingModel::Epoch | CompoundingModel::Weekly => {
            let n = model.periods_per_year() as f64;
            let per_period = r / n;
            if per_period <= -1.0 {
                return Err("apr_pct causes per-period rate <= -100%".to_string());
            }
            (n * per_period.ln_1p()).exp_m1()
        }
    };
    let apy_pct = apy_dec * 100.0;
    if !apy_pct.is_finite() {
        return Err("apr_to_apy_pct overflowed to non-finite value".to_string());
    }
    Ok(apy_pct)
}

/// Exact inverse: convert effective APY (%) to nominal APR (%) under `model`.
pub fn apy_to_apr_pct(apy_pct: f64, model: CompoundingModel) -> Result<f64, String> {
    if !apy_pct.is_finite() {
        return Err("apy_pct must be finite".to_string());
    }
    if apy_pct == 0.0 {
        return Ok(0.0);
    }
    let y = apy_pct / 100.0;
    if y <= -1.0 {
        return Err("apy_pct must be > -100%".to_string());
    }
    let apr_dec = match model {
        CompoundingModel::Continuous => y.ln_1p(),
        CompoundingModel::Simple => y,
        CompoundingModel::Daily | CompoundingModel::Epoch | CompoundingModel::Weekly => {
            let n = model.periods_per_year() as f64;
            n * (y.ln_1p() / n).exp_m1()
        }
    };
    let apr_pct = apr_dec * 100.0;
    if !apr_pct.is_finite() {
        return Err("apy_to_apr_pct overflowed to non-finite value".to_string());
    }
    Ok(apr_pct)
}

/// Integer basis-point helper: convert nominal APR (bps, 100 bps = 1%) to effective APY (bps).
pub fn apr_to_apy_bps(apr_bps: u32, model: CompoundingModel) -> Result<u32, String> {
    let apy_pct = apr_to_apy_pct((apr_bps as f64) / 100.0, model)?;
    let bps = (apy_pct * 100.0).round();
    if !bps.is_finite() || bps < 0.0 || bps > (u32::MAX as f64) {
        return Err("apy_bps out of u32 range".to_string());
    }
    Ok(bps as u32)
}

/// Integer basis-point helper: convert effective APY (bps, 100 bps = 1%) to nominal APR (bps).
pub fn apy_to_apr_bps(apy_bps: u32, model: CompoundingModel) -> Result<u32, String> {
    let apr_pct = apy_to_apr_pct((apy_bps as f64) / 100.0, model)?;
    let bps = (apr_pct * 100.0).round();
    if !bps.is_finite() || bps < 0.0 || bps > (u32::MAX as f64) {
        return Err("apr_bps out of u32 range".to_string());
    }
    Ok(bps as u32)
}

/// Compute net effective APY (%) after venue fee and amortized slippage cost.
/// Turgalium protocol fee is strictly hardcoded to `PROTOCOL_FEE_BPS == 0`.
pub fn compute_net_effective_apy_pct(
    gross_apy_pct: f64,
    venue_fee_bps: u16,
    amortized_slippage_bps: u16,
) -> Result<f64, String> {
    if !gross_apy_pct.is_finite() {
        return Err("gross_apy_pct must be finite".to_string());
    }
    debug_assert_eq!(PROTOCOL_FEE_BPS, 0);
    let venue_fee_frac = (venue_fee_bps.min(10_000) as f64) / 10_000.0;
    let protocol_fee_frac = (PROTOCOL_FEE_BPS as f64) / 10_000.0; // Always 0.0
    let fee_drag_pct = if gross_apy_pct > 0.0 {
        gross_apy_pct * (venue_fee_frac + protocol_fee_frac)
    } else {
        0.0
    };
    let slippage_drag_pct = (amortized_slippage_bps as f64) / 100.0;
    let net = gross_apy_pct - fee_drag_pct - slippage_drag_pct;
    if !net.is_finite() {
        return Err("net_effective_apy_pct non-finite".to_string());
    }
    Ok(net)
}

#[derive(Debug, Clone, PartialEq)]
pub struct LeveragedCarryResult {
    pub collateral_apy_pct: f64,
    pub borrow_apy_pct: f64,
    pub ltv: f64,
    /// Unlevered collateral-basis net carry: `collateral_apy_pct - ltv * borrow_apy_pct`.
    pub net_carry_pct: f64,
    /// Equity-basis looped APY: `(collateral_apy_pct - ltv * borrow_apy_pct) / (1 - ltv)`.
    pub leveraged_equity_apy_pct: f64,
    /// Effective leverage multiple: `1 / (1 - ltv)`.
    pub leverage_multiplier: f64,
    pub positive_carry: bool,
}

/// Compute leveraged net carry (`collateral_apy - ltv * borrow_apy`) and equity-basis looped APY.
pub fn compute_leveraged_net_carry(
    collateral_apy_pct: f64,
    borrow_apy_pct: f64,
    ltv: f64,
) -> Result<LeveragedCarryResult, String> {
    if !collateral_apy_pct.is_finite() || !borrow_apy_pct.is_finite() || !ltv.is_finite() {
        return Err("leveraged carry inputs must be finite".to_string());
    }
    if !(0.0..0.99).contains(&ltv) {
        return Err("ltv must be in [0.0, 0.99)".to_string());
    }
    let net_carry_pct = collateral_apy_pct - ltv * borrow_apy_pct;
    let leverage_multiplier = 1.0 / (1.0 - ltv);
    let leveraged_equity_apy_pct = net_carry_pct * leverage_multiplier;
    Ok(LeveragedCarryResult {
        collateral_apy_pct,
        borrow_apy_pct,
        ltv,
        net_carry_pct,
        leveraged_equity_apy_pct,
        leverage_multiplier,
        positive_carry: net_carry_pct > 0.0,
    })
}

#[derive(Debug, Clone, PartialEq)]
pub struct RateConversionInput {
    pub compounding_model: CompoundingModel,
    pub apr_pct: Option<f64>,
    pub apy_pct: Option<f64>,
    pub base_apr_pct: Option<f64>,
    pub reward_apr_pct: Option<f64>,
    pub rewards_auto_compounded: bool,
    pub venue_fee_bps: u16,
    pub amortized_slippage_bps: u16,
    pub collateral_apy_pct: Option<f64>,
    pub borrow_apy_pct: Option<f64>,
    pub ltv: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct RateConversionOutput {
    pub protocol_fee_bps: u16,
    pub compounding_model: CompoundingModel,
    pub compounding_periods_per_year: u16,
    pub apr_pct: f64,
    pub apy_pct: f64,
    pub apr_bps: i64,
    pub apy_bps: i64,
    pub base_apr_pct: f64,
    pub reward_apr_pct: f64,
    pub base_apy_pct: f64,
    pub reward_apy_pct: f64,
    pub net_effective_apy_pct: f64,
    pub leveraged_carry: Option<LeveragedCarryResult>,
}

/// Resolve full APR/APY/base/reward/net-effective/leveraged breakdown cleanly.
pub fn convert_rates(input: &RateConversionInput) -> Result<RateConversionOutput, String> {
    let model = input.compounding_model;

    let (base_apr_pct, reward_apr_pct, apr_pct, base_apy_pct, reward_apy_pct, apy_pct) =
        if let Some(base_apr) = input.base_apr_pct {
            if !base_apr.is_finite() {
                return Err("base_apr_pct must be finite".to_string());
            }
            let reward_apr = input.reward_apr_pct.unwrap_or(0.0);
            if !reward_apr.is_finite() {
                return Err("reward_apr_pct must be finite".to_string());
            }
            let total_apr = base_apr + reward_apr;
            let base_apy = apr_to_apy_pct(base_apr, model)?;
            let (gross_apy, reward_apy) = if input.rewards_auto_compounded {
                let total_apy = apr_to_apy_pct(total_apr, model)?;
                (total_apy, total_apy - base_apy)
            } else {
                (base_apy + reward_apr, reward_apr)
            };
            (base_apr, reward_apr, total_apr, base_apy, reward_apy, gross_apy)
        } else if let Some(apr) = input.apr_pct {
            let reward_apr = input.reward_apr_pct.unwrap_or(0.0);
            if !apr.is_finite() || !reward_apr.is_finite() {
                return Err("apr_pct and reward_apr_pct must be finite".to_string());
            }
            let base_apr = (apr - reward_apr).max(0.0);
            let actual_reward_apr = apr - base_apr;
            let base_apy = apr_to_apy_pct(base_apr, model)?;
            let (gross_apy, reward_apy) = if input.rewards_auto_compounded {
                let total_apy = apr_to_apy_pct(apr, model)?;
                (total_apy, total_apy - base_apy)
            } else {
                (base_apy + actual_reward_apr, actual_reward_apr)
            };
            (base_apr, actual_reward_apr, apr, base_apy, reward_apy, gross_apy)
        } else if let Some(apy) = input.apy_pct {
            let total_apr = apy_to_apr_pct(apy, model)?;
            let reward_apr = input.reward_apr_pct.unwrap_or(0.0);
            if !reward_apr.is_finite() {
                return Err("reward_apr_pct must be finite".to_string());
            }
            let base_apr = if reward_apr > 0.0 && total_apr >= reward_apr {
                total_apr - reward_apr
            } else {
                total_apr
            };
            let actual_reward_apr = total_apr - base_apr;
            let base_apy = apr_to_apy_pct(base_apr, model)?;
            let reward_apy = apy - base_apy;
            (base_apr, actual_reward_apr, total_apr, base_apy, reward_apy, apy)
        } else {
            return Err("must supply at least one of base_apr_pct, apr_pct, or apy_pct".to_string());
        };

    let net_effective_apy_pct = compute_net_effective_apy_pct(
        apy_pct,
        input.venue_fee_bps,
        input.amortized_slippage_bps,
    )?;

    let leveraged_carry = match (input.collateral_apy_pct, input.borrow_apy_pct, input.ltv) {
        (Some(col), Some(bor), Some(ltv)) => Some(compute_leveraged_net_carry(col, bor, ltv)?),
        (None, None, None) => None,
        _ => {
            return Err(
                "leveraged carry requires all three of collateral_apy_pct, borrow_apy_pct, and ltv"
                    .to_string(),
            )
        }
    };

    Ok(RateConversionOutput {
        protocol_fee_bps: PROTOCOL_FEE_BPS,
        compounding_model: model,
        compounding_periods_per_year: model.periods_per_year(),
        apr_pct,
        apy_pct,
        apr_bps: (apr_pct * 100.0).round() as i64,
        apy_bps: (apy_pct * 100.0).round() as i64,
        base_apr_pct,
        reward_apr_pct,
        base_apy_pct,
        reward_apy_pct,
        net_effective_apy_pct,
        leveraged_carry,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_known_values_all_models() {
        // 10% nominal APR across all 5 compounding models
        let cont = apr_to_apy_pct(10.0, CompoundingModel::Continuous).unwrap();
        assert!((cont - 10.517091807564762).abs() < 1e-11, "cont={}", cont);

        let daily = apr_to_apy_pct(10.0, CompoundingModel::Daily).unwrap();
        let expected_daily = ((1.0_f64 + 0.10 / 365.0).powi(365) - 1.0) * 100.0;
        assert!((daily - expected_daily).abs() < 1e-11, "daily={}", daily);

        let epoch = apr_to_apy_pct(10.0, CompoundingModel::Epoch).unwrap();
        let expected_epoch = ((1.0_f64 + 0.10 / 146.0).powi(146) - 1.0) * 100.0;
        assert!((epoch - expected_epoch).abs() < 1e-11, "epoch={}", epoch);

        let weekly = apr_to_apy_pct(10.0, CompoundingModel::Weekly).unwrap();
        let expected_weekly = ((1.0_f64 + 0.10 / 52.0).powi(52) - 1.0) * 100.0;
        assert!((weekly - expected_weekly).abs() < 1e-11, "weekly={}", weekly);

        let simple = apr_to_apy_pct(10.0, CompoundingModel::Simple).unwrap();
        assert!((simple - 10.0).abs() < 1e-12);

        // Strict monotonicity: continuous > daily > epoch > weekly > simple for positive APR
        assert!(cont > daily && daily > epoch && epoch > weekly && weekly > simple);
    }

    #[test]
    fn exact_inverse_property_grid() {
        let models = [
            CompoundingModel::Continuous,
            CompoundingModel::Daily,
            CompoundingModel::Epoch,
            CompoundingModel::Weekly,
            CompoundingModel::Simple,
        ];
        let rates = [0.0, 0.01, 0.5, 4.25, 7.8, 12.5, 35.0, 100.0, 200.0, -2.5];
        for model in models {
            for &apr in &rates {
                let apy = apr_to_apy_pct(apr, model).unwrap();
                let back_apr = apy_to_apr_pct(apy, model).unwrap();
                assert!(
                    (back_apr - apr).abs() < 1e-10,
                    "round-trip failed for {:?} apr={} -> apy={} -> {}",
                    model,
                    apr,
                    apy,
                    back_apr
                );
            }
        }
    }

    #[test]
    fn integer_bps_helpers_match_float() {
        assert_eq!(apr_to_apy_bps(1000, CompoundingModel::Continuous).unwrap(), 1052);
        assert_eq!(apr_to_apy_bps(1000, CompoundingModel::Daily).unwrap(), 1052);
        assert_eq!(apr_to_apy_bps(1000, CompoundingModel::Epoch).unwrap(), 1051);
        assert_eq!(apr_to_apy_bps(1000, CompoundingModel::Weekly).unwrap(), 1051);
        assert_eq!(apr_to_apy_bps(1000, CompoundingModel::Simple).unwrap(), 1000);

        // Inverse bps within <= 1 bps rounding error
        for apr_bps in [0u32, 50, 745, 1000, 2500, 8500] {
            for model in [
                CompoundingModel::Continuous,
                CompoundingModel::Daily,
                CompoundingModel::Epoch,
                CompoundingModel::Weekly,
                CompoundingModel::Simple,
            ] {
                let apy_bps = apr_to_apy_bps(apr_bps, model).unwrap();
                let roundtrip_apr_bps = apy_to_apr_bps(apy_bps, model).unwrap();
                assert!(
                    roundtrip_apr_bps.abs_diff(apr_bps) <= 1,
                    "bps roundtrip drift >1 for {:?} {} -> {} -> {}",
                    model,
                    apr_bps,
                    apy_bps,
                    roundtrip_apr_bps
                );
            }
        }
    }

    #[test]
    fn base_reward_split_and_net_effective_apy() {
        let out = convert_rates(&RateConversionInput {
            compounding_model: CompoundingModel::Daily,
            apr_pct: None,
            apy_pct: None,
            base_apr_pct: Some(6.0),
            reward_apr_pct: Some(4.0),
            rewards_auto_compounded: true,
            venue_fee_bps: 1000, // 10% venue performance fee
            amortized_slippage_bps: 25, // 0.25% annualized slippage drag
            collateral_apy_pct: Some(8.0),
            borrow_apy_pct: Some(5.0),
            ltv: Some(0.60),
        })
        .unwrap();

        assert_eq!(out.protocol_fee_bps, 0);
        assert!((out.apr_pct - 10.0).abs() < 1e-12);
        let expected_apy = apr_to_apy_pct(10.0, CompoundingModel::Daily).unwrap();
        assert!((out.apy_pct - expected_apy).abs() < 1e-12);
        let expected_net = expected_apy * 0.90 - 0.25;
        assert!((out.net_effective_apy_pct - expected_net).abs() < 1e-12);

        let carry = out.leveraged_carry.unwrap();
        // 8.0 - 0.60 * 5.0 = 5.0%
        assert!((carry.net_carry_pct - 5.0).abs() < 1e-12);
        // 5.0 / (1 - 0.60) = 12.5%
        assert!((carry.leveraged_equity_apy_pct - 12.5).abs() < 1e-12);
        assert!(carry.positive_carry);
    }

    #[test]
    fn rejects_non_finite_and_invalid_inputs() {
        assert!(apr_to_apy_pct(f64::NAN, CompoundingModel::Continuous).is_err());
        assert!(apr_to_apy_pct(f64::INFINITY, CompoundingModel::Daily).is_err());
        assert!(apy_to_apr_pct(-100.0, CompoundingModel::Continuous).is_err());
        assert!(compute_leveraged_net_carry(8.0, 5.0, 1.0).is_err());
        assert!(compute_leveraged_net_carry(8.0, 5.0, -0.1).is_err());
    }
}
