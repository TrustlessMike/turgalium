//! Comprehensive property-based & adversarial integration tests for `turgalium-intel`.

use turgalium_intel::json::parse_json;
use turgalium_intel::policy::{
    evaluate_and_rank, project_onto_bounded_simplex, self_improve_step, PolicyWeightsBps,
    StrategyCandidate, StrategyCategory, StrategyObservation, StrategyPolicyState,
    StrategyRiskTier, MAX_EPOCH_WEIGHT_DELTA_BPS, MAX_WEIGHT_BPS, MIN_WEIGHT_BPS,
    PER_WEIGHT_MAX_BPS, PER_WEIGHT_MIN_BPS, WEIGHT_SUM_BPS,
};
use turgalium_intel::rates::{
    apr_to_apy_bps, apr_to_apy_pct, apy_to_apr_bps, apy_to_apr_pct, compute_leveraged_net_carry,
    compute_net_effective_apy_pct, convert_rates, CompoundingModel, RateConversionInput,
    PROTOCOL_FEE_BPS,
};
use turgalium_intel::regime::{classify_market_regime, MarketConditions};
use turgalium_intel::{
    handle_classify_regime_json, handle_convert_rates_json, handle_eval_and_rank_json,
    handle_policy_hash_json, handle_self_improve_json,
};

/// Deterministic SplitMix64 PRNG so property tests need zero external crates.
struct Rng(u64);
impl Rng {
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e3779b97f4a7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58476d1ce4e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d049bb133111eb);
        z ^ (z >> 31)
    }
    fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / ((1u64 << 53) as f64)
    }
    fn range(&mut self, lo: f64, hi: f64) -> f64 {
        lo + (hi - lo) * self.next_f64()
    }
}

#[test]
fn property_apr_apy_exact_inverse_and_compounding_order() {
    let mut rng = Rng(0x5eed_cafe_1234_5678);
    let models = [
        CompoundingModel::Continuous,
        CompoundingModel::Daily,
        CompoundingModel::Epoch,
        CompoundingModel::Weekly,
        CompoundingModel::Simple,
    ];

    for _ in 0..500 {
        let apr = rng.range(0.001, 220.0);
        let mut apys = [0.0_f64; 5];
        for (idx, &m) in models.iter().enumerate() {
            let apy = apr_to_apy_pct(apr, m).unwrap();
            let inv_apr = apy_to_apr_pct(apy, m).unwrap();
            assert!(
                (inv_apr - apr).abs() < 1e-9,
                "inverse error too large for {:?}: apr={} apy={} inv={}",
                m,
                apr,
                apy,
                inv_apr
            );
            apys[idx] = apy;
        }
        // Continuous >= Daily >= Epoch >= Weekly >= Simple for all positive APR
        assert!(apys[0] >= apys[1] - 1e-12);
        assert!(apys[1] >= apys[2] - 1e-12);
        assert!(apys[2] >= apys[3] - 1e-12);
        assert!(apys[3] >= apys[4] - 1e-12);
    }

    // Integer bps monotonicity & tight <= 1 bps inverse error
    for apr_bps in (0u32..=15_000).step_by(37) {
        let c = apr_to_apy_bps(apr_bps, CompoundingModel::Continuous).unwrap();
        let d = apr_to_apy_bps(apr_bps, CompoundingModel::Daily).unwrap();
        let e = apr_to_apy_bps(apr_bps, CompoundingModel::Epoch).unwrap();
        let w = apr_to_apy_bps(apr_bps, CompoundingModel::Weekly).unwrap();
        let s = apr_to_apy_bps(apr_bps, CompoundingModel::Simple).unwrap();
        assert!(c >= d && d >= e && e >= w && w >= s);
        for m in models {
            let y = apr_to_apy_bps(apr_bps, m).unwrap();
            let back = apy_to_apr_bps(y, m).unwrap();
            assert!(back.abs_diff(apr_bps) <= 1);
        }
    }
}

#[test]
fn property_uncompounded_rewards_and_leveraged_carry() {
    let out = convert_rates(&RateConversionInput {
        compounding_model: CompoundingModel::Epoch,
        apr_pct: None,
        apy_pct: None,
        base_apr_pct: Some(7.0),
        reward_apr_pct: Some(3.0),
        rewards_auto_compounded: false,
        venue_fee_bps: 0,
        amortized_slippage_bps: 15,
        collateral_apy_pct: Some(7.5),
        borrow_apy_pct: Some(12.0),
        ltv: Some(0.75),
    })
    .unwrap();
    assert_eq!(out.protocol_fee_bps, PROTOCOL_FEE_BPS);
    assert_eq!(out.protocol_fee_bps, 0);
    let base_apy = apr_to_apy_pct(7.0, CompoundingModel::Epoch).unwrap();
    assert!((out.base_apy_pct - base_apy).abs() < 1e-12);
    assert!((out.reward_apy_pct - 3.0).abs() < 1e-12);
    assert!((out.apy_pct - (base_apy + 3.0)).abs() < 1e-12);
    assert!((out.net_effective_apy_pct - (base_apy + 3.0 - 0.15)).abs() < 1e-12);

    // Negative carry check: 7.5 - 0.75 * 12.0 = -1.5%
    let carry = out.leveraged_carry.unwrap();
    assert!((carry.net_carry_pct - (-1.5)).abs() < 1e-12);
    assert!((carry.leveraged_equity_apy_pct - (-6.0)).abs() < 1e-12);
    assert!(!carry.positive_carry);

    // Zero LTV identity
    let unlev = compute_leveraged_net_carry(8.25, 15.0, 0.0).unwrap();
    assert!((unlev.net_carry_pct - 8.25).abs() < 1e-12);
    assert!((unlev.leverage_multiplier - 1.0).abs() < 1e-12);

    // Negative gross APY must not get made less negative by venue performance fee
    let neg_net = compute_net_effective_apy_pct(-5.0, 2000, 10).unwrap();
    assert!((neg_net - (-5.1)).abs() < 1e-12);
}

#[test]
fn property_bounded_simplex_projection_exact_sum_and_bounds() {
    let mut rng = Rng(0xdead_beef_c0de_1337);
    for trial in 0..500 {
        let mut raw = [0.0_f64; 8];
        for i in 0..8 {
            raw[i] = match trial % 5 {
                0 => rng.range(-50_000.0, 50_000.0),
                1 => rng.range(0.0, 10_000.0),
                2 => if i == 0 { 1e9 } else { -1e9 },
                3 => if i % 2 == 0 { f64::NAN } else { rng.range(0.0, 3000.0) },
                _ => rng.range(400.0, 3500.0),
            };
        }
        let projected = project_onto_bounded_simplex(raw, PER_WEIGHT_MIN_BPS, PER_WEIGHT_MAX_BPS);
        let sum: u32 = projected.iter().map(|&w| w as u32).sum();
        assert_eq!(sum, WEIGHT_SUM_BPS as u32, "trial {} sum={}", trial, sum);
        for i in 0..8 {
            assert!(projected[i] >= PER_WEIGHT_MIN_BPS[i]);
            assert!(projected[i] <= PER_WEIGHT_MAX_BPS[i]);
            assert!(projected[i] >= MIN_WEIGHT_BPS);
            assert!(projected[i] <= MAX_WEIGHT_BPS);
        }
    }
}

#[test]
fn property_regime_classifier_bounds_and_determinism() {
    let mut rng = Rng(0x1111_2222_3333_4444);
    for _ in 0..250 {
        let cond = MarketConditions {
            sol_change_24h_pct: rng.range(-25.0, 25.0),
            sol_realized_vol_pct: rng.range(10.0, 160.0),
            usdc_borrow_apr_pct: rng.range(1.0, 40.0),
            sol_borrow_apr_pct: rng.range(1.0, 35.0),
            jlp_apy_pct: rng.range(-10.0, 80.0),
            avg_lending_utilization_pct: rng.range(15.0, 99.0),
            top_stable_apy_pct: rng.range(1.0, 30.0),
            top_sol_lst_apy_pct: rng.range(4.0, 14.0),
        };
        let r1 = classify_market_regime(&cond);
        let r2 = classify_market_regime(&cond);
        assert_eq!(r1, r2);
        assert!(r1.regime_code <= 3);
        assert!(r1.confidence_pct >= 0.0 && r1.confidence_pct <= 100.0);
        assert!(!r1.rationale.is_empty());
    }
}

#[test]
fn outlier_boundary_250_pct_and_continuous_compounding_overflow_guard() {
    let state = StrategyPolicyState::default_state();
    let cond = MarketConditions {
        sol_change_24h_pct: 2.0,
        sol_realized_vol_pct: 45.0,
        usdc_borrow_apr_pct: 8.0,
        sol_borrow_apr_pct: 5.0,
        jlp_apy_pct: 25.0,
        avg_lending_utilization_pct: 70.0,
        top_stable_apy_pct: 8.0,
        top_sol_lst_apy_pct: 7.5,
    };

    let make_cand = |id: &str, model: CompoundingModel, apr: Option<f64>, apy: Option<f64>| {
        StrategyCandidate {
            id: id.to_string(),
            protocol: "Test".to_string(),
            symbol: "TST".to_string(),
            category: StrategyCategory::Other,
            compounding_model: model,
            apr_pct: apr,
            apy_pct: apy,
            base_apr_pct: None,
            reward_apr_pct: None,
            rewards_auto_compounded: true,
            venue_fee_bps: 0,
            amortized_slippage_bps: 0,
            tvl_usd: Some(10_000_000.0),
            utilization_pct: None,
            il_risk: false,
            stablecoin: false,
            volatility_30d_pct: Some(5.0),
            risk_tier: StrategyRiskTier::Moderate,
            one_click_executable: false,
            protocol_fee_bps: Some(0),
        }
    };

    let candidates = vec![
        make_cand("exact_250", CompoundingModel::Simple, None, Some(250.0)),
        make_cand("over_250", CompoundingModel::Simple, None, Some(250.01)),
        // 130% continuous APR compounds to (e^1.3 - 1)*100 = 266.93% APY -> MUST be rejected!
        make_cand("apr_130_cont", CompoundingModel::Continuous, Some(130.0), None),
    ];

    let out = evaluate_and_rank(&state, &cond, &candidates);
    assert_eq!(out.ranked.len(), 1);
    assert_eq!(out.ranked[0].id, "exact_250");
    assert_eq!(out.rejected.len(), 2);
    assert!(out.rejected.iter().any(|r| r.id == "over_250"));
    assert!(out.rejected.iter().any(|r| r.id == "apr_130_cont"));
}

#[test]
fn policy_hash_sensitivity_and_empty_or_poisoned_self_improve() {
    let base = StrategyPolicyState::default_state();

    // Empty observations: epoch & weights unchanged
    let empty_res = self_improve_step(&base, &[]);
    assert_eq!(empty_res.accepted_observations, 0);
    assert_eq!(empty_res.state.policy_epoch, 0);
    assert_eq!(empty_res.state.policy_hash, base.policy_hash);

    // 100% poisoned observations: epoch & weights unchanged
    let poisoned = vec![StrategyObservation {
        strategy_id: "bad".to_string(),
        predicted_apy_pct: 500.0,
        realized_apy_pct: 1.0,
        realized_vol_penalty: 0.0,
        risk_event: true,
        had_il_risk: None,
        had_high_utilization: None,
        had_high_reward_share: None,
        was_low_tvl: None,
        was_one_click: None,
        regime_aligned: None,
    }];
    let pois_res = self_improve_step(&base, &poisoned);
    assert_eq!(pois_res.accepted_observations, 0);
    assert_eq!(pois_res.rejected_observations, 1);
    assert_eq!(pois_res.state.policy_epoch, 0);
    assert_eq!(pois_res.state.policy_hash, base.policy_hash);

    // Changing any weight changes policy_hash
    let mut alt = base.clone();
    alt.weights_bps = PolicyWeightsBps {
        net_apy: base.weights_bps.net_apy - 10,
        tvl_depth: base.weights_bps.tvl_depth + 10,
        ..base.weights_bps
    };
    alt.recompute_hash();
    assert_ne!(alt.policy_hash, base.policy_hash);
}

#[test]
fn multi_epoch_cumulative_mae_rmse_and_shift_cap() {
    let mut state = StrategyPolicyState::default_state();
    let batch1 = vec![
        StrategyObservation {
            strategy_id: "s1".to_string(),
            predicted_apy_pct: 10.0,
            realized_apy_pct: 9.0, // 100 bps
            realized_vol_penalty: 2.0,
            risk_event: false,
            had_il_risk: None,
            had_high_utilization: None,
            had_high_reward_share: None,
            was_low_tvl: None,
            was_one_click: Some(true),
            regime_aligned: Some(true),
        },
        StrategyObservation {
            strategy_id: "s2".to_string(),
            predicted_apy_pct: 8.0,
            realized_apy_pct: 5.0, // 300 bps
            realized_vol_penalty: 4.0,
            risk_event: false,
            had_il_risk: None,
            had_high_utilization: None,
            had_high_reward_share: None,
            was_low_tvl: None,
            was_one_click: Some(false),
            regime_aligned: Some(false),
        },
    ];
    let r1 = self_improve_step(&state, &batch1);
    assert_eq!(r1.state.mae_bps, 200);
    assert_eq!(r1.state.rmse_bps, 224); // sqrt((10000 + 90000)/2) = 223.606
    assert!(r1.state.last_weight_delta_bps <= MAX_EPOCH_WEIGHT_DELTA_BPS);
    state = r1.state;

    let batch2 = vec![StrategyObservation {
        strategy_id: "s3".to_string(),
        predicted_apy_pct: 12.0,
        realized_apy_pct: 7.0, // 500 bps
        realized_vol_penalty: 10.0,
        risk_event: true,
        had_il_risk: Some(true),
        had_high_utilization: None,
        had_high_reward_share: None,
        was_low_tvl: None,
        was_one_click: Some(false),
        regime_aligned: Some(false),
    }];
    let r2 = self_improve_step(&state, &batch2);
    assert_eq!(r2.state.policy_epoch, 2);
    assert_eq!(r2.state.observations_count, 3);
    // Cumulative MAE = (100 + 300 + 500) / 3 = 300 bps
    assert_eq!(r2.state.mae_bps, 300);
    assert!(r2.state.last_weight_delta_bps <= MAX_EPOCH_WEIGHT_DELTA_BPS);
}

#[test]
fn malformed_json_inputs_never_panic() {
    for bad in ["", "{", "[]", "null", r#"{"compounding_model":"bogus"}"#, "{{{{"] {
        let o1 = handle_convert_rates_json(bad);
        assert!(parse_json(&o1).is_ok());
        let o2 = handle_classify_regime_json(bad);
        assert!(parse_json(&o2).is_ok());
        let o3 = handle_eval_and_rank_json(bad);
        assert!(parse_json(&o3).is_ok());
        let o4 = handle_self_improve_json(bad);
        assert!(parse_json(&o4).is_ok());
        let o5 = handle_policy_hash_json(bad);
        assert!(parse_json(&o5).is_ok());
    }

    // Overflowing protocol_fee_bps (70000 > u16::MAX) must still be rejected as non-zero fee!
    let overflow_fee = r#"{
        "state": null,
        "market_conditions": {},
        "candidates": [{
            "id": "overflow_fee",
            "compounding_model": "daily",
            "apr_pct": 8.0,
            "protocol_fee_bps": 70000
        }]
    }"#;
    let out = parse_json(&handle_eval_and_rank_json(overflow_fee)).unwrap();
    assert_eq!(out.get_bool("ok"), Some(true));
    assert_eq!(out.get("ranked").unwrap().as_array().unwrap().len(), 0);
    assert_eq!(out.get("rejected").unwrap().as_array().unwrap().len(), 1);
}

#[test]
fn regression_duplicate_id_after_rejected_candidate_is_not_dropped() {
    let state = StrategyPolicyState::default_state();
    let cond = MarketConditions {
        sol_change_24h_pct: 1.0,
        sol_realized_vol_pct: 40.0,
        usdc_borrow_apr_pct: 6.0,
        sol_borrow_apr_pct: 4.0,
        jlp_apy_pct: 20.0,
        avg_lending_utilization_pct: 60.0,
        top_stable_apy_pct: 6.5,
        top_sol_lst_apy_pct: 7.2,
    };

    let bad_dup = StrategyCandidate {
        id: "dup_id".to_string(),
        protocol: "Bad".to_string(),
        symbol: "BAD".to_string(),
        category: StrategyCategory::Other,
        compounding_model: CompoundingModel::Daily,
        apr_pct: None,
        apy_pct: Some(500.0),
        base_apr_pct: None,
        reward_apr_pct: None,
        rewards_auto_compounded: true,
        venue_fee_bps: 0,
        amortized_slippage_bps: 0,
        tvl_usd: Some(1_000_000.0),
        utilization_pct: None,
        il_risk: false,
        stablecoin: false,
        volatility_30d_pct: None,
        risk_tier: StrategyRiskTier::Elevated,
        one_click_executable: false,
        protocol_fee_bps: Some(0),
    };
    let good_dup = StrategyCandidate {
        id: "dup_id".to_string(),
        protocol: "Good".to_string(),
        symbol: "GOOD".to_string(),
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
        utilization_pct: Some(65.0),
        il_risk: false,
        stablecoin: true,
        volatility_30d_pct: Some(2.0),
        risk_tier: StrategyRiskTier::Low,
        one_click_executable: true,
        protocol_fee_bps: Some(0),
    };

    let out = evaluate_and_rank(&state, &cond, &[bad_dup, good_dup]);
    assert_eq!(out.rejected.len(), 1);
    assert_eq!(out.rejected[0].id, "dup_id");
    assert_eq!(out.ranked.len(), 1);
    assert_eq!(out.ranked[0].id, "dup_id");
    assert_eq!(out.ranked[0].protocol, "Good");
}

#[test]
fn regression_stringified_non_finite_rejected_across_all_json_handlers() {
    // 1. convert_rates rejects stringified NaN/Infinity in reward_apr_pct / apr_pct / ltv
    let conv_nan_reward = parse_json(&handle_convert_rates_json(
        r#"{"compounding_model":"daily","apr_pct":10,"reward_apr_pct":"NaN"}"#,
    ))
    .unwrap();
    assert_eq!(conv_nan_reward.get_bool("ok"), Some(false));

    let conv_inf_ltv = parse_json(&handle_convert_rates_json(
        r#"{"compounding_model":"daily","apr_pct":10,"collateral_apy_pct":10,"borrow_apy_pct":5,"ltv":"Infinity"}"#,
    ))
    .unwrap();
    assert_eq!(conv_inf_ltv.get_bool("ok"), Some(false));

    // 2. self_improve rejects observation with stringified NaN realized_vol_penalty
    let imp_nan_vol = parse_json(&handle_self_improve_json(
        r#"{"state":null,"observations":[{"strategy_id":"x","predicted_apy_pct":8.0,"realized_apy_pct":7.5,"realized_vol_penalty":"NaN","risk_event":false}]}"#,
    ))
    .unwrap();
    assert_eq!(imp_nan_vol.get_bool("ok"), Some(true));
    assert_eq!(imp_nan_vol.get_u64("accepted_observations"), Some(0));
    assert_eq!(imp_nan_vol.get_u64("rejected_observations"), Some(1));
    assert_eq!(imp_nan_vol.get("state").unwrap().get_u64("policy_epoch"), Some(0));

    // 3. classify_regime detects stringified NaN as degraded input (matches Rust f64::NAN)
    let clean_cond = MarketConditions {
        sol_change_24h_pct: 0.0,
        sol_realized_vol_pct: 50.0,
        usdc_borrow_apr_pct: 7.0,
        sol_borrow_apr_pct: 5.0,
        jlp_apy_pct: 20.0,
        avg_lending_utilization_pct: 65.0,
        top_stable_apy_pct: 6.0,
        top_sol_lst_apy_pct: 7.0,
    };
    let nan_cond = MarketConditions {
        sol_change_24h_pct: f64::NAN,
        ..clean_cond.clone()
    };
    let rust_nan_conf = classify_market_regime(&nan_cond).confidence_pct;
    let json_nan = parse_json(&handle_classify_regime_json(
        r#"{"sol_change_24h_pct":"NaN","sol_realized_vol_pct":50,"usdc_borrow_apr_pct":7,"sol_borrow_apr_pct":5,"jlp_apy_pct":20,"avg_lending_utilization_pct":65,"top_stable_apy_pct":6,"top_sol_lst_apy_pct":7}"#,
    ))
    .unwrap();
    let json_nan_conf = json_nan.get("result").unwrap().get_f64("confidence_pct").unwrap();
    assert!((json_nan_conf - rust_nan_conf).abs() < 1e-12);
}
