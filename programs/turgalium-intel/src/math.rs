use crate::error::IntelError;

/// Fixed-point 1e18 WAD scaling constant.
pub const WAD: u128 = 1_000_000_000_000_000_000;
/// 1 basis point in WAD units (1e18 / 10_000 = 1e14).
pub const BPS_TO_WAD: u128 = 100_000_000_000_000;

/// Basis point denominator (100.00%).
pub const BPS_DENOMINATOR: u16 = 10_000;
/// Hard invariant: Turgalium protocol fee is ALWAYS 0 bps.
pub const PROTOCOL_FEE_BPS: u16 = 0;

/// Minimum allowed weight per factor (2.50% = 250 bps) so risk/TVL guards can never be zeroed out.
pub const MIN_WEIGHT_BPS: u16 = 250;
/// Maximum allowed weight per factor (35.00% = 3_500 bps) so no single factor dominates.
pub const MAX_WEIGHT_BPS: u16 = 3_500;
/// Maximum single-epoch shift per weight (5.00% = 500 bps anti-manipulation guard).
pub const MAX_WEIGHT_SHIFT_BPS: u16 = 500;
/// Number of scoring weight factors.
pub const NUM_WEIGHTS: usize = 8;

/// Hard APY cap (250.00% = 25_000 bps) to reject outlier/scam yields on-chain.
pub const MAX_APY_BPS: u32 = 25_000;
/// Hard APR cap (250.00% = 25_000 bps).
pub const MAX_APR_BPS: u32 = 25_000;
/// Maximum permitted discrepancy between submitted APY and exact compounded APR (0.05% = 5 bps).
pub const APR_APY_TOLERANCE_BPS: u32 = 5;

/// Valid market regime codes: 0=HIGH_VOL_CHOP, 1=TRENDING_BULL, 2=RISK_OFF_STRESS, 3=LOW_VOL_COMPRESS.
pub const MAX_REGIME_CODE: u8 = 3;
/// Valid regime bitmask upper bound (4 bits: 0x01..=0x0F).
pub const VALID_REGIME_MASK: u8 = 0x0F;
/// Maximum allowed strategy risk tier (0..=4).
pub const MAX_RISK_TIER: u8 = 4;

/// EMA smoothing factor alpha = 20% (2_000 / 10_000) for on-chain MAE tracking.
pub const EMA_ALPHA_BPS: u64 = 2_000;

/// Multiply two WAD-scaled integers (`a * b / WAD`) with round-to-nearest and overflow protection.
///
/// Splits 128-bit inputs into 64-bit limbs only when needed, or uses checked u128 arithmetic
/// since `a * b <= (13e18)^2 = 1.69e38 < u128::MAX (3.40e38)` for all APR <= 250%.
#[inline]
pub fn mul_wad_round(a: u128, b: u128) -> Result<u128, IntelError> {
    if let Some(prod) = a.checked_mul(b) {
        return prod
            .checked_add(WAD / 2)
            .map(|x| x / WAD)
            .ok_or(IntelError::MathOverflow);
    }

    // Fallback exact 256-bit product for large intermediate values using 64-bit schoolbook multiply.
    // a = a_hi * 2^64 + a_lo, b = b_hi * 2^64 + b_lo
    let a_hi = a >> 64;
    let a_lo = a & 0xFFFF_FFFF_FFFF_FFFF;
    let b_hi = b >> 64;
    let b_lo = b & 0xFFFF_FFFF_FFFF_FFFF;

    let ll = a_lo * b_lo;
    let lh = a_lo * b_hi;
    let hl = a_hi * b_lo;
    let hh = a_hi * b_hi;

    let mid1 = (ll >> 64) + (lh & 0xFFFF_FFFF_FFFF_FFFF) + (hl & 0xFFFF_FFFF_FFFF_FFFF);
    let lo = (ll & 0xFFFF_FFFF_FFFF_FFFF) | ((mid1 & 0xFFFF_FFFF_FFFF_FFFF) << 64);
    let hi = hh + (lh >> 64) + (hl >> 64) + (mid1 >> 64);

    // Add WAD / 2 for nearest rounding
    let (lo, carry) = lo.overflowing_add(WAD / 2);
    let hi = hi.checked_add(u128::from(carry)).ok_or(IntelError::MathOverflow)?;

    if hi >= WAD {
        return Err(IntelError::MathOverflow);
    }

    // Binary long division of (hi * 2^128 + lo) by WAD
    let mut rem = hi;
    let mut quot: u128 = 0;
    for bit in (0..128).rev() {
        let next_bit = (lo >> bit) & 1;
        // rem < WAD < 2^60, so (rem << 1) | next_bit never overflows u128
        rem = (rem << 1) | next_bit;
        if rem >= WAD {
            rem -= WAD;
            quot |= 1u128 << bit;
        }
    }
    Ok(quot)
}

/// Exact fixed-point conversion of nominal `apr_bps` into effective `apy_bps`.
///
/// - `compounding_periods == 0`: Continuous compounding `APY = exp(APR) - 1`
///   evaluated via argument-halved 14-term Taylor series in WAD (1e18) precision.
/// - `compounding_periods == 1`: Simple / annual compounding `APY = APR`.
/// - `compounding_periods >= 2`: Discrete compounding `APY = (1 + APR / n)^n - 1`
///   evaluated via binary exponentiation in WAD (1e18) precision.
pub fn apr_to_apy_bps(apr_bps: u32, compounding_periods: u16) -> Result<u32, IntelError> {
    if apr_bps > MAX_APR_BPS {
        return Err(IntelError::ApyExceedsHardCap);
    }
    if apr_bps == 0 {
        return Ok(0);
    }
    if compounding_periods == 1 {
        return Ok(apr_bps);
    }

    let r_wad = (apr_bps as u128)
        .checked_mul(BPS_TO_WAD)
        .ok_or(IntelError::MathOverflow)?;

    let factor_wad = if compounding_periods == 0 {
        // Continuous compounding: exp(r) via halving until y <= 0.25 WAD
        let mut y = r_wad;
        let mut halvings: u32 = 0;
        while y > WAD / 4 {
            y >>= 1;
            halvings += 1;
        }

        // 14-term Taylor series: sum_{k=0..14} y^k / k!
        // For y <= 0.25, y^15 / 15! < 7e-22 << 1e-18 (WAD)
        let mut sum = WAD;
        let mut term = WAD;
        for k in 1u128..=14u128 {
            term = mul_wad_round(term, y)? / k;
            sum = sum.checked_add(term).ok_or(IntelError::MathOverflow)?;
        }

        // Square `halvings` times to reconstruct exp(r) = exp(y)^(2^halvings)
        let mut acc = sum;
        for _ in 0..halvings {
            acc = mul_wad_round(acc, acc)?;
        }
        acc
    } else {
        // Discrete compounding: (1 + r / n)^n via binary exponentiation
        let n = compounding_periods as u128;
        let r_per_period = r_wad / n;
        let mut base = WAD
            .checked_add(r_per_period)
            .ok_or(IntelError::MathOverflow)?;
        let mut exp = compounding_periods;
        let mut acc = WAD;

        while exp > 0 {
            if (exp & 1) == 1 {
                acc = mul_wad_round(acc, base)?;
            }
            exp >>= 1;
            if exp > 0 {
                base = mul_wad_round(base, base)?;
            }
        }
        acc
    };

    let apy_wad = factor_wad
        .checked_sub(WAD)
        .ok_or(IntelError::MathOverflow)?;
    let apy_bps_u128 = apy_wad
        .checked_add(BPS_TO_WAD / 2)
        .ok_or(IntelError::MathOverflow)?
        / BPS_TO_WAD;

    u32::try_from(apy_bps_u128).map_err(|_| IntelError::ApyExceedsHardCap)
}

/// Verify that `apy_bps` is within `MAX_APY_BPS` and mathematically consistent with
/// `(apr_bps, compounding_periods)` within `APR_APY_TOLERANCE_BPS`.
/// Returns `(expected_apy_bps, diff_bps)` on success.
pub fn verify_apr_apy_consistency(
    apr_bps: u32,
    apy_bps: u32,
    compounding_periods: u16,
) -> Result<(u32, u32), IntelError> {
    if apy_bps > MAX_APY_BPS {
        return Err(IntelError::ApyExceedsHardCap);
    }
    let expected_apy_bps = apr_to_apy_bps(apr_bps, compounding_periods)?;
    if expected_apy_bps > MAX_APY_BPS {
        return Err(IntelError::ApyExceedsHardCap);
    }
    let diff_bps = apy_bps.abs_diff(expected_apy_bps);
    if diff_bps > APR_APY_TOLERANCE_BPS {
        return Err(IntelError::AprApyInconsistent);
    }
    Ok((expected_apy_bps, diff_bps))
}

/// Validate all 8 policy weights lie inside `[MIN_WEIGHT_BPS, MAX_WEIGHT_BPS]` and sum to `10_000`.
pub fn validate_weights(weights_bps: &[u16; NUM_WEIGHTS]) -> Result<(), IntelError> {
    let mut sum: u32 = 0;
    for &w in weights_bps.iter() {
        if w < MIN_WEIGHT_BPS || w > MAX_WEIGHT_BPS {
            return Err(IntelError::WeightOutOfBounds);
        }
        sum = sum
            .checked_add(u32::from(w))
            .ok_or(IntelError::MathOverflow)?;
    }
    if sum != u32::from(BPS_DENOMINATOR) {
        return Err(IntelError::InvalidWeightSum);
    }
    Ok(())
}

/// Enforce anti-manipulation guard: no single policy weight can shift by more than `MAX_WEIGHT_SHIFT_BPS`
/// (500 bps) in a single evolution epoch.
pub fn validate_weight_shift(
    old_weights: &[u16; NUM_WEIGHTS],
    new_weights: &[u16; NUM_WEIGHTS],
) -> Result<(), IntelError> {
    for i in 0..NUM_WEIGHTS {
        let delta = old_weights[i].abs_diff(new_weights[i]);
        if delta > MAX_WEIGHT_SHIFT_BPS {
            return Err(IntelError::WeightShiftExceedsCap);
        }
    }
    Ok(())
}

/// Deterministic EMA update for on-chain `mae_bps`.
/// First observation initializes MAE directly to `abs_error_bps`; subsequent observations apply
/// alpha = 20% (`EMA_ALPHA_BPS = 2_000 / 10_000`) rounded to nearest basis point.
pub fn compute_ema_mae_bps(
    old_mae_bps: u16,
    observations_count: u64,
    predicted_apy_bps: u32,
    realized_apy_bps: u32,
) -> Result<u16, IntelError> {
    if predicted_apy_bps > MAX_APY_BPS || realized_apy_bps > MAX_APY_BPS {
        return Err(IntelError::ApyExceedsHardCap);
    }
    let abs_err = u64::from(predicted_apy_bps.abs_diff(realized_apy_bps));
    let new_mae = if observations_count == 0 {
        abs_err
    } else {
        let denom = u64::from(BPS_DENOMINATOR);
        let retain = denom - EMA_ALPHA_BPS;
        let weighted = u64::from(old_mae_bps)
            .checked_mul(retain)
            .and_then(|lhs| {
                abs_err
                    .checked_mul(EMA_ALPHA_BPS)
                    .and_then(|rhs| lhs.checked_add(rhs))
            })
            .and_then(|sum| sum.checked_add(denom / 2))
            .ok_or(IntelError::MathOverflow)?;
        weighted / denom
    };
    u16::try_from(new_mae).map_err(|_| IntelError::MathOverflow)
}
