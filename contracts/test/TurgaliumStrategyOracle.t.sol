// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import { TestBase } from "./TestBase.sol";
import { TurgaliumStrategyOracle } from "../TurgaliumStrategyOracle.sol";

contract TurgaliumStrategyOracleTest is TestBase {
    TurgaliumStrategyOracle internal oracle;

    address internal authority = address(0xA11CE);
    address internal nextAuthority = address(0xB0B);
    address internal attacker = address(0xBAD);
    address internal user = address(0xCAFE);

    uint16[8] internal defaultWeights = [uint16(2200), 1500, 1200, 1200, 1100, 800, 800, 1200];
    bytes32 internal genesisPolicyHash = keccak256("turgalium-policy-v1");
    bytes32 internal jupSolKey = sha256("jupsol");
    bytes32 internal jupSolMint = keccak256("jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v");

    function setUp() public {
        vm.warp(1_750_000_000);
        oracle = new TurgaliumStrategyOracle(authority, 1, defaultWeights, genesisPolicyHash);
    }

    // -------------------------------------------------------------------------
    // Constructor & Zero-Fee Invariant Tests
    // -------------------------------------------------------------------------

    function test_InitialStateAndZeroFeeInvariant() public view {
        assertEq(oracle.PROTOCOL_FEE_BPS(), 0, "PROTOCOL_FEE_BPS must be 0");
        assertEq(oracle.authority(), authority);
        assertEq(oracle.policyEpoch(), 0);
        assertEq(oracle.regimeCode(), 1);
        assertEq(oracle.observationsCount(), 0);
        assertEq(oracle.maeBps(), 0);
        assertEq(oracle.policyHash(), genesisPolicyHash);

        (
            uint64 epoch,
            uint8 regime,
            uint16[8] memory weights,
            uint64 obs,
            uint16 mae,
            bytes32 hash,
            uint64 updatedAt,
            uint16 feeBps
        ) = oracle.getEngineState();

        assertEq(epoch, 0);
        assertEq(regime, 1);
        assertEq(obs, 0);
        assertEq(mae, 0);
        assertEq(hash, genesisPolicyHash);
        assertEq(updatedAt, 1_750_000_000);
        assertEq(feeBps, 0);

        uint256 sum = 0;
        for (uint256 i = 0; i < 8; i++) {
            assertEq(weights[i], defaultWeights[i]);
            sum += weights[i];
        }
        assertEq(sum, 10_000);
    }

    function test_ConstructorValidationRejectsInvalidInputs() public {
        vm.expectRevert(TurgaliumStrategyOracle.InvalidAddress.selector);
        new TurgaliumStrategyOracle(address(0), 0, defaultWeights, genesisPolicyHash);

        vm.expectRevert(abi.encodeWithSelector(TurgaliumStrategyOracle.InvalidRegimeCode.selector, 4));
        new TurgaliumStrategyOracle(authority, 4, defaultWeights, genesisPolicyHash);

        vm.expectRevert(TurgaliumStrategyOracle.ZeroPolicyHash.selector);
        new TurgaliumStrategyOracle(authority, 0, defaultWeights, bytes32(0));

        uint16[8] memory badSum = [uint16(2200), 1500, 1200, 1200, 1100, 800, 800, 1201];
        vm.expectRevert(abi.encodeWithSelector(TurgaliumStrategyOracle.InvalidWeightSum.selector, 10_001));
        new TurgaliumStrategyOracle(authority, 0, badSum, genesisPolicyHash);

        uint16[8] memory belowFloor = [uint16(2800), 1500, 1200, 1200, 1100, 200, 800, 1200];
        vm.expectRevert(abi.encodeWithSelector(TurgaliumStrategyOracle.WeightOutOfBounds.selector, 5, 200));
        new TurgaliumStrategyOracle(authority, 0, belowFloor, genesisPolicyHash);
    }

    // -------------------------------------------------------------------------
    // Exact Fixed-Point APR -> APY Math & Consistency Tests
    // -------------------------------------------------------------------------

    function test_AprToApyExactAcrossAllCompoundingModels() public view {
        // 0% APR => 0% APY
        assertEq(oracle.aprToApyBps(0, 0), 0);
        assertEq(oracle.aprToApyBps(0, 1), 0);
        assertEq(oracle.aprToApyBps(0, 52), 0);
        assertEq(oracle.aprToApyBps(0, 146), 0);
        assertEq(oracle.aprToApyBps(0, 365), 0);

        // 10.00% APR (1000 bps)
        assertEq(oracle.aprToApyBps(1000, 1), 1000, "simple 10%");
        assertEq(oracle.aprToApyBps(1000, 52), 1051, "weekly 10%");
        assertEq(oracle.aprToApyBps(1000, 146), 1051, "epoch 10%");
        assertEq(oracle.aprToApyBps(1000, 365), 1052, "daily 10%");
        assertEq(oracle.aprToApyBps(1000, 0), 1052, "continuous 10%");

        // 7.10% APR (Solana LST 146 epochs) => 7.36% APY (736 bps)
        assertEq(oracle.aprToApyBps(710, 146), 736, "LST epoch 7.10%");

        // 25.00% continuous APR => exp(0.25) - 1 = 28.40% (2840 bps)
        assertEq(oracle.aprToApyBps(2500, 0), 2840, "continuous 25%");

        // 120.00% continuous APR => exp(1.2) - 1 = 232.01% (23201 bps)
        assertEq(oracle.aprToApyBps(12_000, 0), 23_201, "continuous 120%");
    }

    function test_VerifyAprApyConsistencyDetectsConflationAndCaps() public view {
        (bool ok, uint32 expected, uint32 diff) = oracle.verifyAprApyConsistency(1000, 1052, 0);
        assertTrue(ok);
        assertEq(expected, 1052);
        assertEq(diff, 0);

        // Within tolerance (5 bps)
        (ok, , diff) = oracle.verifyAprApyConsistency(1000, 1057, 0);
        assertTrue(ok);
        assertEq(diff, 5);

        // Conflating 10% continuous APR as 10% APY fails (diff 52 > 5)
        (ok, expected, diff) = oracle.verifyAprApyConsistency(1000, 1000, 0);
        assertFalse(ok);
        assertEq(expected, 1052);
        assertEq(diff, 52);

        // >250% APY fails consistency even if exact (130% continuous => 266.93%)
        (ok, expected, ) = oracle.verifyAprApyConsistency(13_000, 26_693, 0);
        assertFalse(ok);
        assertGt(expected, 25_000, "130% continuous exceeds 250% cap");
    }

    // -------------------------------------------------------------------------
    // PublishStrategy & AssertStrategyGuard Tests
    // -------------------------------------------------------------------------

    function test_PublishAndPermissionlessGuardLifecycle() public {
        vm.prank(authority);
        oracle.publishStrategy(
            jupSolKey,
            jupSolMint,
            710,
            736,
            146,
            512_000,
            1,
            0x0F,
            8_920,
            true
        );

        TurgaliumStrategyOracle.StrategyRecord memory rec = oracle.getStrategy(jupSolKey);
        assertTrue(rec.exists);
        assertEq(rec.aprBps, 710);
        assertEq(rec.apyBps, 736);
        assertEq(rec.compoundingPeriods, 146);
        assertEq(rec.tvlUsdK, 512_000);
        assertEq(rec.riskTier, 1);
        assertTrue(rec.oneClickEnabled);

        // Arbitrary user can call assertStrategyGuard permissionlessly
        vm.warp(1_750_000_300);
        vm.prank(user);
        bool passed = oracle.assertStrategyGuard(jupSolKey, 300, 700, 1);
        assertTrue(passed);

        // 1 second past staleness rejects
        vm.warp(1_750_000_301);
        vm.prank(user);
        vm.expectRevert(
            abi.encodeWithSelector(TurgaliumStrategyOracle.StaleStrategySnapshot.selector, 301, 300)
        );
        oracle.assertStrategyGuard(jupSolKey, 300, 700, 1);

        // APY floor check
        vm.warp(1_750_000_050);
        vm.prank(user);
        vm.expectRevert(
            abi.encodeWithSelector(TurgaliumStrategyOracle.ApyBelowMinimum.selector, 736, 737)
        );
        oracle.assertStrategyGuard(jupSolKey, 300, 737, 2);

        // Risk ceiling check
        vm.prank(user);
        vm.expectRevert(
            abi.encodeWithSelector(TurgaliumStrategyOracle.RiskTierExceedsMaximum.selector, 1, 0)
        );
        oracle.assertStrategyGuard(jupSolKey, 300, 500, 0);
    }

    function test_PublishRejectsUnauthorizedConflationAndScamCaps() public {
        // Unauthorized caller
        vm.prank(attacker);
        vm.expectRevert(TurgaliumStrategyOracle.Unauthorized.selector);
        oracle.publishStrategy(jupSolKey, jupSolMint, 710, 736, 146, 512_000, 1, 0x0F, 8_000, true);

        // Conflated APR/APY
        vm.prank(authority);
        vm.expectRevert(
            abi.encodeWithSelector(TurgaliumStrategyOracle.AprApyInconsistent.selector, 1500, 1500, 1618, 118)
        );
        oracle.publishStrategy(jupSolKey, jupSolMint, 1500, 1500, 0, 50_000, 1, 0x0F, 8_000, true);

        // >250% APY rejected
        vm.prank(authority);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumStrategyOracle.ApyExceedsCap.selector, 25_001));
        oracle.publishStrategy(jupSolKey, jupSolMint, 25_000, 25_001, 1, 50_000, 1, 0x0F, 8_000, true);

        // One-click disabled strategy rejected by guard
        vm.prank(authority);
        oracle.publishStrategy(jupSolKey, jupSolMint, 710, 736, 146, 512_000, 1, 0x0F, 8_000, false);

        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumStrategyOracle.OneClickDisabled.selector, jupSolKey));
        oracle.assertStrategyGuard(jupSolKey, 300, 500, 2);
    }

    // -------------------------------------------------------------------------
    // RecordOutcomeAndEvolve & Anti-Manipulation Tests
    // -------------------------------------------------------------------------

    function test_RecordOutcomeAndEvolveUpdatesEmaAndBoundsShifts() public {
        uint16[8] memory nextWeights = [uint16(2400), 1300, 1200, 1200, 1100, 800, 800, 1200];
        bytes32 hash1 = keccak256("policy-epoch-1");

        vm.prank(authority);
        oracle.recordOutcomeAndEvolve(jupSolKey, 736, 706, 2, nextWeights, hash1);

        assertEq(oracle.policyEpoch(), 1);
        assertEq(oracle.observationsCount(), 1);
        assertEq(oracle.maeBps(), 30, "first obs initializes MAE directly");
        assertEq(oracle.regimeCode(), 2);
        assertEq(oracle.policyHash(), hash1);

        // Second observation verifies EMA: (30*8000 + 130*2000 + 5000)/10000 = 50
        uint16[8] memory nextWeights2 = [uint16(2900), 800, 1200, 1200, 1100, 800, 800, 1200]; // exact +/-500 shift
        bytes32 hash2 = keccak256("policy-epoch-2");

        vm.prank(authority);
        oracle.recordOutcomeAndEvolve(jupSolKey, 830, 700, 0, nextWeights2, hash2);

        assertEq(oracle.policyEpoch(), 2);
        assertEq(oracle.observationsCount(), 2);
        assertEq(oracle.maeBps(), 50);

        // Shift of 501 bps MUST revert
        uint16[8] memory excessiveShift = [uint16(2399), 1301, 1200, 1200, 1100, 800, 800, 1200];
        vm.prank(authority);
        vm.expectRevert(
            abi.encodeWithSelector(
                TurgaliumStrategyOracle.WeightShiftExceedsCap.selector,
                0,
                2900,
                2399,
                501
            )
        );
        oracle.recordOutcomeAndEvolve(jupSolKey, 700, 700, 0, excessiveShift, keccak256("bad"));

        // Unauthorized caller MUST revert
        vm.prank(attacker);
        vm.expectRevert(TurgaliumStrategyOracle.Unauthorized.selector);
        oracle.recordOutcomeAndEvolve(jupSolKey, 700, 700, 0, nextWeights2, keccak256("attacker"));
    }

    function test_PauseKillSwitchAndTwoStepAuthorityTransfer() public {
        vm.prank(authority);
        oracle.publishStrategy(jupSolKey, jupSolMint, 710, 736, 146, 512_000, 1, 0x0F, 8_000, true);

        vm.prank(authority);
        oracle.pause();

        // Guard fails closed while paused
        vm.prank(user);
        vm.expectRevert(TurgaliumStrategyOracle.OraclePaused.selector);
        oracle.assertStrategyGuard(jupSolKey, 300, 500, 2);

        // Two-step authority transfer
        vm.prank(authority);
        oracle.transferAuthority(nextAuthority);
        assertEq(oracle.authority(), authority);

        vm.prank(attacker);
        vm.expectRevert(TurgaliumStrategyOracle.Unauthorized.selector);
        oracle.acceptAuthority();

        vm.prank(nextAuthority);
        oracle.acceptAuthority();
        assertEq(oracle.authority(), nextAuthority);

        vm.prank(nextAuthority);
        oracle.unpause();

        vm.prank(user);
        assertTrue(oracle.assertStrategyGuard(jupSolKey, 300, 500, 2));
    }

    function test_EvmCalldataSelectorStability() public pure {
        bytes4 evolveSel = bytes4(
            keccak256("recordOutcomeAndEvolve(bytes32,uint32,uint32,uint8,uint16[8],bytes32)")
        );
        assertEq(
            bytes32(evolveSel),
            bytes32(TurgaliumStrategyOracle.recordOutcomeAndEvolve.selector),
            "recordOutcomeAndEvolve selector"
        );
        bytes4 publishSel = bytes4(
            keccak256(
                "publishStrategy(bytes32,bytes32,uint32,uint32,uint16,uint32,uint8,uint8,uint16,bool)"
            )
        );
        assertEq(
            bytes32(publishSel),
            bytes32(TurgaliumStrategyOracle.publishStrategy.selector),
            "publishStrategy selector"
        );
        bytes4 guardSel = bytes4(
            keccak256("assertStrategyGuard(bytes32,uint64,uint32,uint8)")
        );
        assertEq(
            bytes32(guardSel),
            bytes32(TurgaliumStrategyOracle.assertStrategyGuard.selector),
            "assertStrategyGuard selector"
        );
    }

    // -------------------------------------------------------------------------
    // Fuzz Tests
    // -------------------------------------------------------------------------

    function testFuzz_AprToApyMonotonicAcrossModels(uint32 rawApr) public view {
        uint32 aprBps = uint32(bound(uint256(rawApr), 0, 12_500));

        uint32 simple = oracle.aprToApyBps(aprBps, 1);
        uint32 weekly = oracle.aprToApyBps(aprBps, 52);
        uint32 epoch = oracle.aprToApyBps(aprBps, 146);
        uint32 daily = oracle.aprToApyBps(aprBps, 365);
        uint32 continuous = oracle.aprToApyBps(aprBps, 0);

        assertEq(simple, aprBps, "simple APY == APR");
        assertLe(simple, weekly, "simple <= weekly");
        assertLe(weekly, epoch, "weekly <= epoch");
        assertLe(epoch, daily, "epoch <= daily");
        assertLe(daily, continuous, "daily <= continuous");
        assertLe(continuous, oracle.MAX_APY_BPS(), "continuous <= 250% for APR <= 125%");
    }

    function testFuzz_PublishConsistencyMatchesHardCap(
        uint32 rawApr,
        uint16 rawPeriods,
        uint8 rawRisk,
        uint8 rawMask,
        uint16 rawScore
    ) public {
        uint32 aprBps = uint32(bound(uint256(rawApr), 0, 25_000));
        uint16 periods = uint16(bound(uint256(rawPeriods), 0, 365));
        uint8 riskTier = uint8(bound(uint256(rawRisk), 0, 4));
        uint8 regimeMask = uint8(bound(uint256(rawMask), 1, 15));
        uint16 scoreBps = uint16(bound(uint256(rawScore), 0, 10_000));

        uint32 expectedApy = oracle.aprToApyBps(aprBps, periods);
        uint32 maxApy = oracle.MAX_APY_BPS();
        bytes32 key = keccak256(abi.encodePacked(aprBps, periods));

        if (expectedApy > maxApy) {
            vm.prank(authority);
            vm.expectRevert(
                abi.encodeWithSelector(TurgaliumStrategyOracle.ApyExceedsCap.selector, expectedApy)
            );
            oracle.publishStrategy(
                key,
                jupSolMint,
                aprBps,
                expectedApy,
                periods,
                10_000,
                riskTier,
                regimeMask,
                scoreBps,
                true
            );
        } else {
            vm.prank(authority);
            oracle.publishStrategy(
                key,
                jupSolMint,
                aprBps,
                expectedApy,
                periods,
                10_000,
                riskTier,
                regimeMask,
                scoreBps,
                true
            );
            vm.prank(user);
            assertTrue(oracle.assertStrategyGuard(key, 60, expectedApy, riskTier));
        }
    }

    function testFuzz_EvolveWeightShiftEnforced(uint8 rawUp, uint8 rawDown, uint16 rawDelta) public {
        uint8 idxUp = uint8(bound(uint256(rawUp), 0, 7));
        uint8 idxDown = uint8(bound(uint256(rawDown), 0, 7));
        if (idxUp == idxDown) {
            idxDown = (idxUp + 1) % 8;
        }

        uint16[8] memory cur = oracle.getWeightsBps();
        uint16 maxAdd = oracle.MAX_WEIGHT_BPS() - cur[idxUp];
        uint16 maxSub = cur[idxDown] - oracle.MIN_WEIGHT_BPS();
        uint16 maxShift = oracle.MAX_WEIGHT_SHIFT_BPS();
        uint16 feasibleMax = maxAdd < maxSub ? maxAdd : maxSub;
        if (feasibleMax == 0) return;

        uint16 delta = uint16(bound(uint256(rawDelta), 1, feasibleMax));
        uint16[8] memory next = cur;
        next[idxUp] += delta;
        next[idxDown] -= delta;

        bytes32 nextHash = keccak256(abi.encodePacked(idxUp, idxDown, delta));
        if (delta > maxShift) {
            vm.prank(authority);
            vm.expectRevert();
            oracle.recordOutcomeAndEvolve(jupSolKey, 700, 680, 1, next, nextHash);
        } else {
            vm.prank(authority);
            oracle.recordOutcomeAndEvolve(jupSolKey, 700, 680, 1, next, nextHash);
            uint16[8] memory stored = oracle.getWeightsBps();
            uint256 sum = 0;
            for (uint256 i = 0; i < 8; i++) {
                assertGe(stored[i], oracle.MIN_WEIGHT_BPS(), "weight >= min");
                assertLe(stored[i], oracle.MAX_WEIGHT_BPS(), "weight <= max");
                sum += stored[i];
            }
            assertEq(sum, 10_000, "sum == 10000");
            assertEq(oracle.PROTOCOL_FEE_BPS(), 0, "fee always 0");
        }
    }
}

// =============================================================================
// Stateful Invariant Handler & Invariant Suite
// =============================================================================

contract StrategyOracleHandler {
    TurgaliumStrategyOracle public immutable oracle;
    address public immutable authority;
    uint256 public successfulEvolutions;
    uint256 public successfulPublishes;

    constructor(TurgaliumStrategyOracle _oracle, address _authority) {
        oracle = _oracle;
        authority = _authority;
    }

    function actionPublish(uint32 rawApr, uint8 modelChoice, uint8 rawRisk, bool oneClick) external {
        uint16 periods = modelChoice % 5 == 0
            ? 0
            : modelChoice % 5 == 1
                ? 1
                : modelChoice % 5 == 2
                    ? 52
                    : modelChoice % 5 == 3
                        ? 146
                        : 365;
        uint32 aprBps = uint32(rawApr % 12_001); // <= 120% APR so even continuous <= 232% <= 250%
        uint32 apyBps = oracle.aprToApyBps(aprBps, periods);
        uint8 riskTier = rawRisk % 5;

        bytes32 key = keccak256(abi.encodePacked("strat", modelChoice % 4));
        bytes32 mint = keccak256(abi.encodePacked("mint", modelChoice % 4));

        // Authority is this handler contract in invariant setup
        oracle.publishStrategy(key, mint, aprBps, apyBps, periods, 250_000, riskTier, 0x0F, 8_500, oneClick);
        successfulPublishes += 1;
    }

    function actionEvolve(
        uint8 rawUp,
        uint8 rawDown,
        uint16 rawDelta,
        uint32 rawPred,
        uint32 rawReal,
        uint8 rawRegime
    ) external {
        uint8 idxUp = rawUp % 8;
        uint8 idxDown = rawDown % 8;
        if (idxUp == idxDown) {
            idxDown = (idxUp + 1) % 8;
        }

        uint16[8] memory cur = oracle.getWeightsBps();
        uint16 maxAdd = oracle.MAX_WEIGHT_BPS() - cur[idxUp];
        uint16 maxSub = cur[idxDown] - oracle.MIN_WEIGHT_BPS();
        uint16 cap = maxAdd < maxSub ? maxAdd : maxSub;
        if (cap > oracle.MAX_WEIGHT_SHIFT_BPS()) {
            cap = oracle.MAX_WEIGHT_SHIFT_BPS();
        }
        uint16 delta = cap == 0 ? 0 : uint16(rawDelta % (cap + 1));

        uint16[8] memory next = cur;
        next[idxUp] += delta;
        next[idxDown] -= delta;

        uint32 pred = uint32(rawPred % (oracle.MAX_APY_BPS() + 1));
        uint32 real = uint32(rawReal % (oracle.MAX_APY_BPS() + 1));
        uint8 regime = rawRegime % 4;
        bytes32 hash = keccak256(abi.encodePacked(oracle.policyEpoch() + 1, pred, real, regime));

        oracle.recordOutcomeAndEvolve(keccak256("strat0"), pred, real, regime, next, hash);
        successfulEvolutions += 1;
    }
}

contract TurgaliumStrategyOracleInvariantTest is TestBase {
    TurgaliumStrategyOracle internal oracle;
    StrategyOracleHandler internal handler;
    address[] internal _targets;

    function setUp() public {
        uint16[8] memory initWeights = [uint16(2200), 1500, 1200, 1200, 1100, 800, 800, 1200];
        // Deploy handler with predicted oracle or transfer authority to handler
        oracle = new TurgaliumStrategyOracle(address(this), 0, initWeights, keccak256("inv-genesis"));
        handler = new StrategyOracleHandler(oracle, address(this));
        oracle.transferAuthority(address(handler));
        vm.prank(address(handler));
        oracle.acceptAuthority();

        _targets.push(address(handler));
    }

    function targetContracts() public view returns (address[] memory) {
        return _targets;
    }

    function invariant_ProtocolFeeAlwaysZero() public view {
        assertEq(oracle.PROTOCOL_FEE_BPS(), 0, "PROTOCOL_FEE_BPS invariant violated");
        (, , , , , , , uint16 feeBps) = oracle.getEngineState();
        assertEq(feeBps, 0, "engine state feeBps must be 0");
    }

    function invariant_WeightsAlwaysBoundedAndSumTo10000() public view {
        uint16[8] memory w = oracle.getWeightsBps();
        uint256 sum = 0;
        for (uint256 i = 0; i < 8; i++) {
            assertGe(w[i], oracle.MIN_WEIGHT_BPS(), "weight below MIN_WEIGHT_BPS");
            assertLe(w[i], oracle.MAX_WEIGHT_BPS(), "weight above MAX_WEIGHT_BPS");
            sum += w[i];
        }
        assertEq(sum, 10_000, "weights must always sum to 10_000 bps");
    }

    function invariant_RegimeEpochAndMaeBounded() public view {
        assertLe(oracle.regimeCode(), oracle.MAX_REGIME_CODE(), "invalid regime");
        assertEq(oracle.policyEpoch(), oracle.observationsCount(), "epoch == observations");
        assertLe(oracle.maeBps(), oracle.MAX_APY_BPS(), "mae within MAX_APY_BPS");
    }
}
