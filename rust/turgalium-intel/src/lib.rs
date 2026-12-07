//! Turgalium Pure-Rust DeFi Intelligence Engine & WASM ABI.
//!
//! Exports a leak-free, zero-import JSON-over-WASM linear memory ABI:
//! - `alloc(len: usize) -> *mut u8`
//! - `dealloc(ptr: *mut u8, len: usize)`
//! - `wasm_last_len() -> usize`
//! - `wasm_convert_rates(ptr, len) -> *mut u8`
//! - `wasm_classify_regime(ptr, len) -> *mut u8`
//! - `wasm_default_policy_state() -> *mut u8`
//! - `wasm_eval_and_rank(ptr, len) -> *mut u8`
//! - `wasm_self_improve(ptr, len) -> *mut u8`
//! - `wasm_policy_hash(ptr, len) -> *mut u8`
//! - `wasm_optimize_portfolio(ptr, len) -> *mut u8`

pub mod json;
pub mod optimizer;
pub mod policy;
pub mod rates;
pub mod regime;
pub mod sha256;

use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};
use std::sync::atomic::{AtomicUsize, Ordering};

use crate::json::{parse_json, JsonValue, JsonWriter};
use crate::optimizer::{
    compute_emode_carry, optimize_portfolio, EmodeCarryInput, OptimizerAsset,
    PortfolioOptimizeInput,
};
use crate::policy::{
    evaluate_and_rank, self_improve_step, PolicyWeightsBps, StrategyCandidate, StrategyCategory,
    StrategyObservation, StrategyPolicyState, StrategyRiskTier, ENGINE_VERSION,
};
use crate::rates::{convert_rates, CompoundingModel, RateConversionInput, PROTOCOL_FEE_BPS};
use crate::regime::{classify_market_regime, MarketConditions, MarketRegime, RegimeClassification};

static LAST_RESULT_LEN: AtomicUsize = AtomicUsize::new(0);

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    let alloc_len = len.max(1);
    let layout = match Layout::from_size_align(alloc_len, 1) {
        Ok(l) => l,
        Err(_) => return std::ptr::null_mut(),
    };
    // SAFETY: `alloc_len >= 1` and alignment 1 is always valid.
    unsafe { std_alloc(layout) }
}

#[no_mangle]
pub extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() {
        return;
    }
    let alloc_len = len.max(1);
    if let Ok(layout) = Layout::from_size_align(alloc_len, 1) {
        // SAFETY: `ptr` was allocated with `alloc(len)` or `write_output_buffer` using alignment 1.
        unsafe { std_dealloc(ptr, layout) };
    }
}

#[no_mangle]
pub extern "C" fn wasm_last_len() -> usize {
    LAST_RESULT_LEN.load(Ordering::SeqCst)
}

fn write_output_buffer(s: String) -> *mut u8 {
    let bytes = s.as_bytes();
    let len = bytes.len();
    let ptr = alloc(len);
    if ptr.is_null() {
        LAST_RESULT_LEN.store(0, Ordering::SeqCst);
        return std::ptr::null_mut();
    }
    // SAFETY: `ptr` has at least `len` writable bytes and does not overlap `bytes`.
    unsafe {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), ptr, len);
    }
    LAST_RESULT_LEN.store(len, Ordering::SeqCst);
    ptr
}

fn read_input_str(ptr: *const u8, len: usize) -> Result<String, String> {
    if len == 0 {
        return Ok(String::new());
    }
    if ptr.is_null() {
        return Err("null input pointer".to_string());
    }
    // SAFETY: caller allocated `ptr` with `len` valid bytes in WASM linear memory.
    let slice = unsafe { std::slice::from_raw_parts(ptr, len) };
    std::str::from_utf8(slice)
        .map(|s| s.to_string())
        .map_err(|_| "invalid utf-8 input".to_string())
}

fn error_json(msg: &str) -> String {
    let mut w = JsonWriter::new();
    w.raw("{");
    w.key("ok", false);
    w.bool_val(false);
    w.key("error", true);
    w.string(msg);
    w.raw("}");
    w.into_string()
}

fn write_regime(w: &mut JsonWriter, r: &RegimeClassification) {
    w.raw("{");
    w.key("regime", false);
    w.string(r.regime.as_str());
    w.key("regime_code", true);
    w.u64_val(r.regime_code as u64);
    w.key("confidence_pct", true);
    w.f64_val(r.confidence_pct);
    w.key("rationale", true);
    w.string(&r.rationale);
    w.key("regime_scores", true);
    w.raw("{");
    w.key("HIGH_VOL_CHOP", false);
    w.f64_val(r.scores.high_vol_chop);
    w.key("TRENDING_BULL", true);
    w.f64_val(r.scores.trending_bull);
    w.key("RISK_OFF_STRESS", true);
    w.f64_val(r.scores.risk_off_stress);
    w.key("LOW_VOL_COMPRESS", true);
    w.f64_val(r.scores.low_vol_compress);
    w.raw("}");
    w.raw("}");
}

fn write_weights(w: &mut JsonWriter, wb: &PolicyWeightsBps) {
    w.raw("{");
    w.key("net_apy", false);
    w.u64_val(wb.net_apy as u64);
    w.key("tvl_depth", true);
    w.u64_val(wb.tvl_depth as u64);
    w.key("rate_stability", true);
    w.u64_val(wb.rate_stability as u64);
    w.key("il_penalty", true);
    w.u64_val(wb.il_penalty as u64);
    w.key("utilization_penalty", true);
    w.u64_val(wb.utilization_penalty as u64);
    w.key("one_click_bonus", true);
    w.u64_val(wb.one_click_bonus as u64);
    w.key("reward_decay_discount", true);
    w.u64_val(wb.reward_decay_discount as u64);
    w.key("regime_fit", true);
    w.u64_val(wb.regime_fit as u64);
    w.raw("}");
}

fn write_policy_state(w: &mut JsonWriter, s: &StrategyPolicyState) {
    w.raw("{");
    w.key("version", false);
    w.u64_val(s.version as u64);
    w.key("protocol_fee_bps", true);
    w.u64_val(PROTOCOL_FEE_BPS as u64);
    w.key("policy_epoch", true);
    w.u64_val(s.policy_epoch);
    w.key("observations_count", true);
    w.u64_val(s.observations_count);
    w.key("mae_bps", true);
    w.u64_val(s.mae_bps as u64);
    w.key("rmse_bps", true);
    w.u64_val(s.rmse_bps as u64);
    w.key("directional_accuracy_pct", true);
    w.f64_val(s.directional_accuracy_pct);
    w.key("last_weight_delta_bps", true);
    w.u64_val(s.last_weight_delta_bps as u64);
    w.key("weights_bps", true);
    write_weights(w, &s.weights_bps);
    w.key("weights_array_bps", true);
    w.raw("[");
    let arr = s.weights_bps.to_array();
    for (idx, val) in arr.iter().enumerate() {
        if idx > 0 {
            w.raw(",");
        }
        w.u64_val(*val as u64);
    }
    w.raw("]");
    w.key("policy_hash", true);
    w.string(&s.policy_hash);
    w.raw("}");
}

/// Parse an optional numeric field, preserving stringified NaN/Infinity markers
/// emitted by the TypeScript bridge (`encodeMaybeNonFinite`) as real non-finite `f64`s.
fn parse_opt_f64_strict(obj: &JsonValue, key: &str) -> Option<f64> {
    match obj.get(key) {
        None | Some(JsonValue::Null) => None,
        Some(JsonValue::Number(n)) => Some(*n),
        Some(JsonValue::String(s)) => {
            let lower = s.trim().to_ascii_lowercase();
            if lower == "nan" {
                Some(f64::NAN)
            } else if lower == "infinity" || lower == "+infinity" || lower == "inf" {
                Some(f64::INFINITY)
            } else if lower == "-infinity" || lower == "-inf" {
                Some(f64::NEG_INFINITY)
            } else {
                Some(f64::NAN)
            }
        }
        Some(_) => Some(f64::NAN),
    }
}

fn parse_market_conditions(v: &JsonValue) -> Result<MarketConditions, String> {
    Ok(MarketConditions {
        sol_change_24h_pct: parse_opt_f64_strict(v, "sol_change_24h_pct").unwrap_or(0.0),
        sol_realized_vol_pct: parse_opt_f64_strict(v, "sol_realized_vol_pct").unwrap_or(50.0),
        usdc_borrow_apr_pct: parse_opt_f64_strict(v, "usdc_borrow_apr_pct").unwrap_or(7.0),
        sol_borrow_apr_pct: parse_opt_f64_strict(v, "sol_borrow_apr_pct").unwrap_or(5.0),
        jlp_apy_pct: parse_opt_f64_strict(v, "jlp_apy_pct").unwrap_or(20.0),
        avg_lending_utilization_pct: parse_opt_f64_strict(v, "avg_lending_utilization_pct")
            .unwrap_or(65.0),
        top_stable_apy_pct: parse_opt_f64_strict(v, "top_stable_apy_pct").unwrap_or(6.0),
        top_sol_lst_apy_pct: parse_opt_f64_strict(v, "top_sol_lst_apy_pct").unwrap_or(7.0),
    })
}

fn parse_policy_state(v: Option<&JsonValue>) -> StrategyPolicyState {
    let Some(obj) = v else {
        return StrategyPolicyState::default_state();
    };
    if matches!(obj, JsonValue::Null) {
        return StrategyPolicyState::default_state();
    }
    let def = StrategyPolicyState::default_state();
    let weights_bps = if let Some(wv) = obj.get("weights_bps") {
        PolicyWeightsBps {
            net_apy: wv.get_u16("net_apy").unwrap_or(def.weights_bps.net_apy),
            tvl_depth: wv.get_u16("tvl_depth").unwrap_or(def.weights_bps.tvl_depth),
            rate_stability: wv
                .get_u16("rate_stability")
                .unwrap_or(def.weights_bps.rate_stability),
            il_penalty: wv.get_u16("il_penalty").unwrap_or(def.weights_bps.il_penalty),
            utilization_penalty: wv
                .get_u16("utilization_penalty")
                .unwrap_or(def.weights_bps.utilization_penalty),
            one_click_bonus: wv
                .get_u16("one_click_bonus")
                .unwrap_or(def.weights_bps.one_click_bonus),
            reward_decay_discount: wv
                .get_u16("reward_decay_discount")
                .unwrap_or(def.weights_bps.reward_decay_discount),
            regime_fit: wv.get_u16("regime_fit").unwrap_or(def.weights_bps.regime_fit),
        }
    } else {
        def.weights_bps
    };

    let state = StrategyPolicyState {
        version: obj.get_u16("version").unwrap_or(1) as u8,
        protocol_fee_bps: PROTOCOL_FEE_BPS,
        policy_epoch: obj.get_u64("policy_epoch").unwrap_or(0),
        observations_count: obj.get_u64("observations_count").unwrap_or(0),
        mae_bps: obj.get_u64("mae_bps").unwrap_or(0).min(u32::MAX as u64) as u32,
        rmse_bps: obj.get_u64("rmse_bps").unwrap_or(0).min(u32::MAX as u64) as u32,
        directional_accuracy_pct: obj.get_f64("directional_accuracy_pct").unwrap_or(0.0),
        last_weight_delta_bps: obj.get_u16("last_weight_delta_bps").unwrap_or(0),
        weights_bps,
        policy_hash: String::new(),
    };
    state.sanitize_and_rehash()
}

pub fn handle_convert_rates_json(input_json: &str) -> String {
    let val = match parse_json(input_json) {
        Ok(v) => v,
        Err(e) => return error_json(&e),
    };
    let model_str = val.get_str("compounding_model").unwrap_or("continuous");
    let model = match CompoundingModel::from_str_label(model_str) {
        Ok(m) => m,
        Err(e) => return error_json(&e),
    };

    let req = RateConversionInput {
        compounding_model: model,
        apr_pct: parse_opt_f64_strict(&val, "apr_pct"),
        apy_pct: parse_opt_f64_strict(&val, "apy_pct"),
        base_apr_pct: parse_opt_f64_strict(&val, "base_apr_pct"),
        reward_apr_pct: parse_opt_f64_strict(&val, "reward_apr_pct"),
        rewards_auto_compounded: val.get_bool("rewards_auto_compounded").unwrap_or(true),
        venue_fee_bps: val.get_u16("venue_fee_bps").unwrap_or(0),
        amortized_slippage_bps: val.get_u16("amortized_slippage_bps").unwrap_or(0),
        collateral_apy_pct: parse_opt_f64_strict(&val, "collateral_apy_pct"),
        borrow_apy_pct: parse_opt_f64_strict(&val, "borrow_apy_pct"),
        ltv: parse_opt_f64_strict(&val, "ltv"),
    };

    match convert_rates(&req) {
        Ok(out) => {
            let mut w = JsonWriter::new();
            w.raw("{");
            w.key("ok", false);
            w.bool_val(true);
            w.key("protocol_fee_bps", true);
            w.u64_val(out.protocol_fee_bps as u64);
            w.key("compounding_model", true);
            w.string(out.compounding_model.as_str());
            w.key("compounding_periods_per_year", true);
            w.u64_val(out.compounding_periods_per_year as u64);
            w.key("apr_pct", true);
            w.f64_val(out.apr_pct);
            w.key("apy_pct", true);
            w.f64_val(out.apy_pct);
            w.key("apr_bps", true);
            w.raw(&out.apr_bps.to_string());
            w.key("apy_bps", true);
            w.raw(&out.apy_bps.to_string());
            w.key("base_apr_pct", true);
            w.f64_val(out.base_apr_pct);
            w.key("reward_apr_pct", true);
            w.f64_val(out.reward_apr_pct);
            w.key("base_apy_pct", true);
            w.f64_val(out.base_apy_pct);
            w.key("reward_apy_pct", true);
            w.f64_val(out.reward_apy_pct);
            w.key("net_effective_apy_pct", true);
            w.f64_val(out.net_effective_apy_pct);
            w.key("leveraged_carry", true);
            if let Some(c) = out.leveraged_carry {
                w.raw("{");
                w.key("collateral_apy_pct", false);
                w.f64_val(c.collateral_apy_pct);
                w.key("borrow_apy_pct", true);
                w.f64_val(c.borrow_apy_pct);
                w.key("ltv", true);
                w.f64_val(c.ltv);
                w.key("net_carry_pct", true);
                w.f64_val(c.net_carry_pct);
                w.key("leveraged_equity_apy_pct", true);
                w.f64_val(c.leveraged_equity_apy_pct);
                w.key("leverage_multiplier", true);
                w.f64_val(c.leverage_multiplier);
                w.key("positive_carry", true);
                w.bool_val(c.positive_carry);
                w.raw("}");
            } else {
                w.null_val();
            }
            w.raw("}");
            w.into_string()
        }
        Err(e) => error_json(&e),
    }
}

pub fn handle_classify_regime_json(input_json: &str) -> String {
    let val = match parse_json(input_json) {
        Ok(v) => v,
        Err(e) => return error_json(&e),
    };
    let cond = match parse_market_conditions(&val) {
        Ok(c) => c,
        Err(e) => return error_json(&e),
    };
    let res = classify_market_regime(&cond);
    let mut w = JsonWriter::new();
    w.raw("{");
    w.key("ok", false);
    w.bool_val(true);
    w.key("result", true);
    write_regime(&mut w, &res);
    w.raw("}");
    w.into_string()
}

pub fn handle_default_policy_state_json() -> String {
    let state = StrategyPolicyState::default_state();
    let mut w = JsonWriter::new();
    w.raw("{");
    w.key("ok", false);
    w.bool_val(true);
    w.key("engine_version", true);
    w.string(ENGINE_VERSION);
    w.key("state", true);
    write_policy_state(&mut w, &state);
    w.raw("}");
    w.into_string()
}

pub fn handle_policy_hash_json(input_json: &str) -> String {
    let val = match parse_json(input_json) {
        Ok(v) => v,
        Err(e) => return error_json(&e),
    };
    let state = parse_policy_state(Some(&val));
    let mut w = JsonWriter::new();
    w.raw("{");
    w.key("ok", false);
    w.bool_val(true);
    w.key("policy_hash", true);
    w.string(&state.policy_hash);
    w.key("state", true);
    write_policy_state(&mut w, &state);
    w.raw("}");
    w.into_string()
}

pub fn handle_eval_and_rank_json(input_json: &str) -> String {
    let val = match parse_json(input_json) {
        Ok(v) => v,
        Err(e) => return error_json(&e),
    };
    let state = parse_policy_state(val.get("state"));
    let cond_val = match val.get("market_conditions") {
        Some(c) => c,
        None => return error_json("missing market_conditions"),
    };
    let conditions = match parse_market_conditions(cond_val) {
        Ok(c) => c,
        Err(e) => return error_json(&e),
    };
    let raw_candidates = match val.get("candidates").and_then(|v| v.as_array()) {
        Some(a) => a,
        None => return error_json("missing candidates array"),
    };

    let mut candidates = Vec::with_capacity(raw_candidates.len());
    for (idx, item) in raw_candidates.iter().enumerate() {
        let id = item
            .get_str("id")
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("candidate_{}", idx));
        let model = item
            .get_str("compounding_model")
            .and_then(|s| CompoundingModel::from_str_label(s).ok())
            .unwrap_or(CompoundingModel::Daily);

        let apr_pct = parse_opt_f64_strict(item, "apr_pct");
        let apy_pct = parse_opt_f64_strict(item, "apy_pct");
        let base_apr_pct = parse_opt_f64_strict(item, "base_apr_pct");
        let reward_apr_pct = parse_opt_f64_strict(item, "reward_apr_pct");

        let protocol_fee_bps = match item.get("protocol_fee_bps") {
            None | Some(JsonValue::Null) => Some(0u16),
            Some(JsonValue::Number(n)) if n.is_finite() && *n == 0.0 => Some(0u16),
            Some(JsonValue::Number(n)) if n.is_finite() && *n > 0.0 => {
                Some((*n).clamp(1.0, u16::MAX as f64) as u16)
            }
            Some(_) => Some(u16::MAX),
        };

        candidates.push(StrategyCandidate {
            id,
            protocol: item.get_str("protocol").unwrap_or("Unknown").to_string(),
            symbol: item.get_str("symbol").unwrap_or("UNKNOWN").to_string(),
            category: StrategyCategory::from_str_label(item.get_str("category").unwrap_or("other")),
            compounding_model: model,
            apr_pct,
            apy_pct,
            base_apr_pct,
            reward_apr_pct,
            rewards_auto_compounded: item.get_bool("rewards_auto_compounded").unwrap_or(true),
            venue_fee_bps: item.get_u16("venue_fee_bps").unwrap_or(0),
            amortized_slippage_bps: item.get_u16("amortized_slippage_bps").unwrap_or(0),
            tvl_usd: parse_opt_f64_strict(item, "tvl_usd"),
            utilization_pct: parse_opt_f64_strict(item, "utilization_pct"),
            il_risk: item.get_bool("il_risk").unwrap_or(false),
            stablecoin: item.get_bool("stablecoin").unwrap_or(false),
            volatility_30d_pct: parse_opt_f64_strict(item, "volatility_30d_pct"),
            risk_tier: StrategyRiskTier::from_str_label(
                item.get_str("risk_tier").unwrap_or("moderate"),
            ),
            one_click_executable: item.get_bool("one_click_executable").unwrap_or(false),
            protocol_fee_bps,
        });
    }

    let out = evaluate_and_rank(&state, &conditions, &candidates);
    let mut w = JsonWriter::new();
    w.raw("{");
    w.key("ok", false);
    w.bool_val(true);
    w.key("engine_version", true);
    w.string(out.engine_version);
    w.key("protocol_fee_bps", true);
    w.u64_val(out.protocol_fee_bps as u64);
    w.key("policy_epoch", true);
    w.u64_val(out.policy_epoch);
    w.key("policy_hash", true);
    w.string(&out.policy_hash);
    w.key("regime", true);
    write_regime(&mut w, &out.regime);
    w.key("ranked", true);
    w.raw("[");
    for (idx, r) in out.ranked.iter().enumerate() {
        if idx > 0 {
            w.raw(",");
        }
        w.raw("{");
        w.key("id", false);
        w.string(&r.id);
        w.key("protocol", true);
        w.string(&r.protocol);
        w.key("symbol", true);
        w.string(&r.symbol);
        w.key("category", true);
        w.string(r.category.as_str());
        w.key("compounding_model", true);
        w.string(r.compounding_model.as_str());
        w.key("compounding_periods_per_year", true);
        w.u64_val(r.compounding_periods_per_year as u64);
        w.key("apr_pct", true);
        w.f64_val(r.apr_pct);
        w.key("apy_pct", true);
        w.f64_val(r.apy_pct);
        w.key("base_apr_pct", true);
        w.f64_val(r.base_apr_pct);
        w.key("reward_apr_pct", true);
        w.f64_val(r.reward_apr_pct);
        w.key("net_effective_apy_pct", true);
        w.f64_val(r.net_effective_apy_pct);
        w.key("score", true);
        w.f64_val(r.score);
        w.key("rank", true);
        w.u64_val(r.rank as u64);
        w.key("regime_fit_label", true);
        w.string(r.regime_fit_label);
        w.key("protocol_fee_bps", true);
        w.u64_val(r.protocol_fee_bps as u64);
        w.key("factor_scores", true);
        w.raw("{");
        w.key("net_apy", false);
        w.f64_val(r.factor_scores.net_apy);
        w.key("tvl_depth", true);
        w.f64_val(r.factor_scores.tvl_depth);
        w.key("rate_stability", true);
        w.f64_val(r.factor_scores.rate_stability);
        w.key("il_penalty", true);
        w.f64_val(r.factor_scores.il_penalty);
        w.key("utilization_penalty", true);
        w.f64_val(r.factor_scores.utilization_penalty);
        w.key("one_click_bonus", true);
        w.f64_val(r.factor_scores.one_click_bonus);
        w.key("reward_decay_discount", true);
        w.f64_val(r.factor_scores.reward_decay_discount);
        w.key("regime_fit", true);
        w.f64_val(r.factor_scores.regime_fit);
        w.raw("}");
        w.raw("}");
    }
    w.raw("]");
    w.key("rejected", true);
    w.raw("[");
    for (idx, rej) in out.rejected.iter().enumerate() {
        if idx > 0 {
            w.raw(",");
        }
        w.raw("{");
        w.key("id", false);
        w.string(&rej.id);
        w.key("reason", true);
        w.string(&rej.reason);
        w.raw("}");
    }
    w.raw("]");
    w.raw("}");
    w.into_string()
}

pub fn handle_self_improve_json(input_json: &str) -> String {
    let val = match parse_json(input_json) {
        Ok(v) => v,
        Err(e) => return error_json(&e),
    };
    let state = parse_policy_state(val.get("state"));
    let raw_obs = match val.get("observations").and_then(|v| v.as_array()) {
        Some(a) => a,
        None => return error_json("missing observations array"),
    };

    let mut observations = Vec::with_capacity(raw_obs.len());
    for (idx, item) in raw_obs.iter().enumerate() {
        let strategy_id = item
            .get_str("strategy_id")
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("obs_{}", idx));
        let predicted = parse_opt_f64_strict(item, "predicted_apy_pct").unwrap_or(f64::NAN);
        let realized = parse_opt_f64_strict(item, "realized_apy_pct").unwrap_or(f64::NAN);
        let vol_pen = parse_opt_f64_strict(item, "realized_vol_penalty").unwrap_or(0.0);

        observations.push(StrategyObservation {
            strategy_id,
            predicted_apy_pct: predicted,
            realized_apy_pct: realized,
            realized_vol_penalty: vol_pen,
            risk_event: item.get_bool("risk_event").unwrap_or(false),
            had_il_risk: item.get_bool("had_il_risk"),
            had_high_utilization: item.get_bool("had_high_utilization"),
            had_high_reward_share: item.get_bool("had_high_reward_share"),
            was_low_tvl: item.get_bool("was_low_tvl"),
            was_one_click: item.get_bool("was_one_click"),
            regime_aligned: item.get_bool("regime_aligned"),
        });
    }

    let out = self_improve_step(&state, &observations);
    let mut w = JsonWriter::new();
    w.raw("{");
    w.key("ok", false);
    w.bool_val(true);
    w.key("protocol_fee_bps", true);
    w.u64_val(out.protocol_fee_bps as u64);
    w.key("state", true);
    write_policy_state(&mut w, &out.state);
    w.key("batch_mae_bps", true);
    w.u64_val(out.batch_mae_bps as u64);
    w.key("batch_rmse_bps", true);
    w.u64_val(out.batch_rmse_bps as u64);
    w.key("batch_directional_accuracy_pct", true);
    w.f64_val(out.batch_directional_accuracy_pct);
    w.key("accepted_observations", true);
    w.u64_val(out.accepted_observations as u64);
    w.key("rejected_observations", true);
    w.u64_val(out.rejected_observations as u64);
    w.raw("}");
    w.into_string()
}

#[no_mangle]
pub extern "C" fn wasm_convert_rates(ptr: *const u8, len: usize) -> *mut u8 {
    let out = match read_input_str(ptr, len) {
        Ok(s) => handle_convert_rates_json(&s),
        Err(e) => error_json(&e),
    };
    write_output_buffer(out)
}

#[no_mangle]
pub extern "C" fn wasm_classify_regime(ptr: *const u8, len: usize) -> *mut u8 {
    let out = match read_input_str(ptr, len) {
        Ok(s) => handle_classify_regime_json(&s),
        Err(e) => error_json(&e),
    };
    write_output_buffer(out)
}

#[no_mangle]
pub extern "C" fn wasm_default_policy_state() -> *mut u8 {
    write_output_buffer(handle_default_policy_state_json())
}

#[no_mangle]
pub extern "C" fn wasm_policy_hash(ptr: *const u8, len: usize) -> *mut u8 {
    let out = match read_input_str(ptr, len) {
        Ok(s) => handle_policy_hash_json(&s),
        Err(e) => error_json(&e),
    };
    write_output_buffer(out)
}

#[no_mangle]
pub extern "C" fn wasm_eval_and_rank(ptr: *const u8, len: usize) -> *mut u8 {
    let out = match read_input_str(ptr, len) {
        Ok(s) => handle_eval_and_rank_json(&s),
        Err(e) => error_json(&e),
    };
    write_output_buffer(out)
}

pub fn handle_optimize_portfolio_json(input: &str) -> String {
    let v = match parse_json(input) {
        Ok(val) => val,
        Err(e) => return error_json(&e),
    };
    let regime = match v.get_str("regime").unwrap_or("HIGH_VOL_CHOP") {
        "TRENDING_BULL" => MarketRegime::TrendingBull,
        "RISK_OFF_STRESS" => MarketRegime::RiskOffStress,
        "LOW_VOL_COMPRESS" => MarketRegime::LowVolCompress,
        _ => MarketRegime::HighVolChop,
    };
    let mut assets = Vec::new();
    if let Some(arr) = v.get("assets").and_then(|x| x.as_array()) {
        for item in arr {
            let id = item.get_str("id").unwrap_or("").to_string();
            if id.is_empty() {
                continue;
            }
            assets.push(OptimizerAsset {
                id,
                net_apy_pct: item.get_f64("net_apy_pct").unwrap_or(0.0),
                annualized_vol_pct: item.get_f64("annualized_vol_pct").unwrap_or(20.0),
                tvl_usd: item.get_f64("tvl_usd").unwrap_or(10_000_000.0),
                il_risk: item.get_bool("il_risk").unwrap_or(false),
                stablecoin: item.get_bool("stablecoin").unwrap_or(false),
                is_perps_fee_pool: item.get_bool("is_perps_fee_pool").unwrap_or(false),
                one_click_executable: item.get_bool("one_click_executable").unwrap_or(false),
                current_weight_bps: item.get_u16("current_weight_bps").unwrap_or(0),
            });
        }
    }
    let out = optimize_portfolio(&PortfolioOptimizeInput {
        regime,
        trailing_drawdown_pct: v.get_f64("trailing_drawdown_pct").unwrap_or(0.0),
        realized_vol_pct: v.get_f64("realized_vol_pct").unwrap_or(55.0),
        lending_utilization_pct: v.get_f64("lending_utilization_pct").unwrap_or(70.0),
        principal_usd: v.get_f64("principal_usd").unwrap_or(10_000.0),
        kelly_fraction: v.get_f64("kelly_fraction"),
        target_vol_pct: v.get_f64("target_vol_pct"),
        rebalance_deadband_bps: v.get_u16("rebalance_deadband_bps"),
        assets,
    });
    let carry = v.get("emode_carry").map(|ec| {
        compute_emode_carry(&EmodeCarryInput {
            collateral_apy_pct: ec.get_f64("collateral_apy_pct").unwrap_or(0.0),
            borrow_apy_pct: ec.get_f64("borrow_apy_pct").unwrap_or(0.0),
            liquidation_ltv_pct: ec.get_f64("liquidation_ltv_pct").unwrap_or(90.0),
            max_leverage: ec.get_f64("max_leverage"),
            safety_ltv_buffer_pct: ec.get_f64("safety_ltv_buffer_pct"),
        })
    });

    let mut w = JsonWriter::new();
    w.raw("{");
    w.key("ok", false);
    w.bool_val(true);
    w.key("protocol_fee_bps", true);
    w.u64_val(out.protocol_fee_bps as u64);
    w.key("regime", true);
    w.string(out.regime.as_str());
    w.key("drawdown_brake_factor", true);
    w.f64_val(out.drawdown_brake_factor);
    w.key("vol_scale_factor", true);
    w.f64_val(out.vol_scale_factor);
    w.key("expected_portfolio_apy_pct", true);
    w.f64_val(out.expected_portfolio_apy_pct);
    w.key("expected_portfolio_vol_pct", true);
    w.f64_val(out.expected_portfolio_vol_pct);
    w.key("expected_sharpe_proxy", true);
    w.f64_val(out.expected_sharpe_proxy);
    w.key("turnover_bps", true);
    w.u64_val(out.turnover_bps as u64);
    w.key("est_rebalance_cost_bps", true);
    w.f64_val(out.est_rebalance_cost_bps);
    w.key("expected_30d_gain_bps", true);
    w.f64_val(out.expected_30d_gain_bps);
    w.key("should_rebalance", true);
    w.bool_val(out.should_rebalance);
    w.key("skip_reason", true);
    match &out.skip_reason {
        Some(r) => w.string(r),
        None => w.null_val(),
    }
    w.key("allocations", true);
    w.raw("[");
    for (idx, a) in out.allocations.iter().enumerate() {
        if idx > 0 {
            w.raw(",");
        }
        w.raw("{");
        w.key("id", false);
        w.string(&a.id);
        w.key("target_weight_bps", true);
        w.u64_val(a.target_weight_bps as u64);
        w.key("current_weight_bps", true);
        w.u64_val(a.current_weight_bps as u64);
        w.key("delta_bps", true);
        w.raw(&a.delta_bps.to_string());
        w.key("kelly_raw_pct", true);
        w.f64_val(a.kelly_raw_pct);
        w.key("est_slippage_bps", true);
        w.f64_val(a.est_slippage_bps);
        w.raw("}");
    }
    w.raw("]");
    if let Some(c) = carry {
        w.key("emode_carry", true);
        w.raw("{");
        w.key("positive_carry", false);
        w.bool_val(c.positive_carry);
        w.key("spread_apy_pct", true);
        w.f64_val(c.spread_apy_pct);
        w.key("recommended_leverage", true);
        w.f64_val(c.recommended_leverage);
        w.key("target_ltv_pct", true);
        w.f64_val(c.target_ltv_pct);
        w.key("depeg_liquidation_buffer_pct", true);
        w.f64_val(c.depeg_liquidation_buffer_pct);
        w.key("unlevered_apy_pct", true);
        w.f64_val(c.unlevered_apy_pct);
        w.key("net_levered_apy_pct", true);
        w.f64_val(c.net_levered_apy_pct);
        w.raw("}");
    }
    w.raw("}");
    w.into_string()
}

#[no_mangle]
pub extern "C" fn wasm_optimize_portfolio(ptr: *const u8, len: usize) -> *mut u8 {
    let out = match read_input_str(ptr, len) {
        Ok(s) => handle_optimize_portfolio_json(&s),
        Err(e) => error_json(&e),
    };
    write_output_buffer(out)
}

#[no_mangle]
pub extern "C" fn wasm_self_improve(ptr: *const u8, len: usize) -> *mut u8 {
    let out = match read_input_str(ptr, len) {
        Ok(s) => handle_self_improve_json(&s),
        Err(e) => error_json(&e),
    };
    write_output_buffer(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn json_abi_convert_rates_roundtrip() {
        let req = r#"{"compounding_model":"continuous","base_apr_pct":8.0,"reward_apr_pct":2.0,"venue_fee_bps":0,"amortized_slippage_bps":10,"collateral_apy_pct":10.5,"borrow_apy_pct":6.0,"ltv":0.5}"#;
        let out = handle_convert_rates_json(req);
        let parsed = parse_json(&out).expect("valid json output");
        assert_eq!(parsed.get_bool("ok"), Some(true));
        assert_eq!(parsed.get_u16("protocol_fee_bps"), Some(0));
        assert!((parsed.get_f64("apr_pct").unwrap() - 10.0).abs() < 1e-12);
        assert!((parsed.get_f64("apy_pct").unwrap() - 10.517091807564762).abs() < 1e-9);
        assert!((parsed.get_f64("net_effective_apy_pct").unwrap() - 10.417091807564762).abs() < 1e-9);
        let carry = parsed.get("leveraged_carry").unwrap();
        assert!((carry.get_f64("net_carry_pct").unwrap() - 7.5).abs() < 1e-12);
    }

    #[test]
    fn json_abi_eval_and_self_improve_roundtrip() {
        let def_out = handle_default_policy_state_json();
        let def_json = parse_json(&def_out).unwrap();
        assert_eq!(def_json.get_bool("ok"), Some(true));
        let initial_hash = def_json
            .get("state")
            .unwrap()
            .get_str("policy_hash")
            .unwrap()
            .to_string();

        let eval_req = r#"{
            "state": null,
            "market_conditions": {
                "sol_change_24h_pct": -1.5,
                "sol_realized_vol_pct": 88.0,
                "usdc_borrow_apr_pct": 9.5,
                "sol_borrow_apr_pct": 5.5,
                "jlp_apy_pct": 44.0,
                "avg_lending_utilization_pct": 72.0,
                "top_stable_apy_pct": 8.5,
                "top_sol_lst_apy_pct": 7.4
            },
            "candidates": [
                {
                    "id": "jlp",
                    "protocol": "Jupiter Perps",
                    "symbol": "JLP",
                    "category": "perps_lp",
                    "compounding_model": "weekly",
                    "apr_pct": 38.0,
                    "tvl_usd": 450000000,
                    "il_risk": false,
                    "stablecoin": false,
                    "risk_tier": "moderate",
                    "one_click_executable": true
                },
                {
                    "id": "scam_300",
                    "protocol": "Rug",
                    "symbol": "RUG",
                    "category": "dex_lp",
                    "compounding_model": "daily",
                    "apy_pct": 300.0,
                    "tvl_usd": 10000,
                    "il_risk": true,
                    "stablecoin": false,
                    "risk_tier": "elevated",
                    "one_click_executable": false
                }
            ]
        }"#;
        let eval_out = handle_eval_and_rank_json(eval_req);
        let eval_json = parse_json(&eval_out).unwrap();
        assert_eq!(eval_json.get_bool("ok"), Some(true));
        assert_eq!(eval_json.get_u16("protocol_fee_bps"), Some(0));
        assert_eq!(
            eval_json.get("regime").unwrap().get_str("regime"),
            Some("HIGH_VOL_CHOP")
        );
        assert_eq!(eval_json.get("ranked").unwrap().as_array().unwrap().len(), 1);
        assert_eq!(eval_json.get("rejected").unwrap().as_array().unwrap().len(), 1);

        let improve_req = r#"{
            "state": null,
            "observations": [
                {
                    "strategy_id": "jlp",
                    "predicted_apy_pct": 38.0,
                    "realized_apy_pct": 32.0,
                    "realized_vol_penalty": 8.0,
                    "risk_event": false
                },
                {
                    "strategy_id": "kamino_usdc",
                    "predicted_apy_pct": 9.0,
                    "realized_apy_pct": 8.8,
                    "realized_vol_penalty": 0.5,
                    "risk_event": false
                }
            ]
        }"#;
        let imp_out = handle_self_improve_json(improve_req);
        let imp_json = parse_json(&imp_out).unwrap();
        assert_eq!(imp_json.get_bool("ok"), Some(true));
        let next_state = imp_json.get("state").unwrap();
        assert_eq!(next_state.get_u64("policy_epoch"), Some(1));
        assert_eq!(next_state.get_u64("observations_count"), Some(2));
        assert_ne!(
            next_state.get_str("policy_hash").unwrap(),
            initial_hash.as_str()
        );
    }

    #[test]
    fn wasm_alloc_and_call_memory_roundtrip() {
        let input = r#"{"compounding_model":"epoch","apr_pct":7.5}"#;
        let bytes = input.as_bytes();
        let in_ptr = alloc(bytes.len());
        assert!(!in_ptr.is_null());
        unsafe {
            std::ptr::copy_nonoverlapping(bytes.as_ptr(), in_ptr, bytes.len());
        }
        let out_ptr = wasm_convert_rates(in_ptr, bytes.len());
        let out_len = wasm_last_len();
        assert!(!out_ptr.is_null());
        assert!(out_len > 0);
        let out_str = unsafe {
            let slice = std::slice::from_raw_parts(out_ptr, out_len);
            std::str::from_utf8(slice).unwrap().to_string()
        };
        dealloc(in_ptr, bytes.len());
        dealloc(out_ptr, out_len);

        let parsed = parse_json(&out_str).unwrap();
        assert_eq!(parsed.get_bool("ok"), Some(true));
        assert_eq!(parsed.get_u16("compounding_periods_per_year"), Some(146));
    }
}
