// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title TurgaliumStrategyOracle
 * @notice On-chain EVM strategy registry, APR/APY mathematical consistency verifier,
 *         self-improving policy weight registry, and permissionless pre-execution safety guard.
 *
 * Security & mathematical invariants:
 *   1. PROTOCOL_FEE_BPS is permanently hardcoded to 0 (zero-fee protocol guarantee).
 *   2. Exact fixed-point WAD (1e18) APR -> APY verification supporting continuous (periods=0),
 *      simple (periods=1), weekly (52), Solana epoch (146), daily (365), and arbitrary discrete n.
 *   3. Hard 250% APY cap (MAX_APY_BPS = 25_000) rejects extreme outlier or spoofed yields on-chain.
 *   4. Self-improving weight evolution is strictly bounded per weight inside [250, 3_500] bps,
 *      sums to exactly 10_000 bps, and caps single-epoch shifts at <= 500 bps per weight.
 *   5. Two-step authority handover (transferAuthority -> acceptAuthority) and fail-closed pause switch.
 *   6. Zero external calls in state transitions (reentrancy-free by construction).
 */
contract TurgaliumStrategyOracle {
    // =========================================================================
    // Constants & Hard Invariants
    // =========================================================================

    /// @notice Hard zero-fee invariant: Turgalium protocol fee is always 0 bps.
    uint16 public constant PROTOCOL_FEE_BPS = 0;

    /// @notice Basis points denominator (100.00%).
    uint16 public constant BPS_DENOMINATOR = 10_000;

    /// @notice Minimum per-factor policy weight (2.50%) so risk/TVL guards can never be zeroed out.
    uint16 public constant MIN_WEIGHT_BPS = 250;

    /// @notice Maximum per-factor policy weight (35.00%) so no single factor dominates.
    uint16 public constant MAX_WEIGHT_BPS = 3_500;

    /// @notice Anti-manipulation cap: max single-epoch delta per weight (5.00% = 500 bps).
    uint16 public constant MAX_WEIGHT_SHIFT_BPS = 500;

    /// @notice Hard APY cap (250.00% = 25_000 bps) rejecting scam/outlier yields.
    uint32 public constant MAX_APY_BPS = 25_000;

    /// @notice Hard APR cap (250.00% = 25_000 bps).
    uint32 public constant MAX_APR_BPS = 25_000;

    /// @notice Maximum allowed discrepancy between submitted APY and exact compounded APR (0.05% = 5 bps).
    uint32 public constant APR_APY_TOLERANCE_BPS = 5;

    /// @notice Regime codes: 0=HIGH_VOL_CHOP, 1=TRENDING_BULL, 2=RISK_OFF_STRESS, 3=LOW_VOL_COMPRESS.
    uint8 public constant MAX_REGIME_CODE = 3;

    /// @notice Valid 4-bit regime bitmask upper bound (0x01..=0x0F).
    uint8 public constant VALID_REGIME_MASK = 0x0F;

    /// @notice Maximum valid strategy risk tier (0..=4).
    uint8 public constant MAX_RISK_TIER = 4;

    /// @notice EMA alpha = 20% (2_000 / 10_000) for on-chain MAE tracking.
    uint256 public constant EMA_ALPHA_BPS = 2_000;

    uint256 private constant WAD = 1e18;
    uint256 private constant BPS_TO_WAD = 1e14;

    // =========================================================================
    // Storage Types & State
    // =========================================================================

    struct StrategyRecord {
        bytes32 strategyKeyHash;
        bytes32 outputAsset;
        uint32 aprBps;
        uint32 apyBps;
        uint16 compoundingPeriods;
        uint32 tvlUsdK;
        uint8 riskTier;
        uint8 regimeMask;
        uint16 scoreBps;
        bool oneClickEnabled;
        uint64 updatedAt;
        uint64 updatedBlock;
        bool exists;
    }

    address public authority;
    address public pendingAuthority;
    bool public paused;

    uint64 public policyEpoch;
    uint8 public regimeCode;
    uint16[8] public weightsBps;
    uint64 public observationsCount;
    uint16 public maeBps;
    bytes32 public policyHash;
    uint64 public lastUpdatedAt;
    uint64 public lastUpdatedBlock;

    mapping(bytes32 => StrategyRecord) private _strategies;

    // =========================================================================
    // Events
    // =========================================================================

    event AuthorityTransferStarted(address indexed previousAuthority, address indexed newAuthority);
    event AuthorityTransferred(address indexed previousAuthority, address indexed newAuthority);
    event Paused(address indexed account);
    event Unpaused(address indexed account);

    event StrategyPublished(
        bytes32 indexed strategyKeyHash,
        bytes32 indexed outputAsset,
        uint32 aprBps,
        uint32 apyBps,
        uint16 compoundingPeriods,
        uint32 tvlUsdK,
        uint8 riskTier,
        uint8 regimeMask,
        uint16 scoreBps,
        bool oneClickEnabled,
        uint64 updatedAt
    );

    event PolicyEvolved(
        uint64 indexed policyEpoch,
        bytes32 indexed strategyKeyHash,
        uint32 predictedApyBps,
        uint32 realizedApyBps,
        uint16 maeBps,
        uint8 newRegimeCode,
        bytes32 newPolicyHash,
        uint16[8] newWeightsBps
    );

    // =========================================================================
    // Errors
    // =========================================================================

    error Unauthorized();
    error InvalidAddress();
    error OraclePaused();
    error AlreadyPaused();
    error NotPaused();
    error NonZeroProtocolFee();
    error InvalidRegimeCode(uint8 regimeCode);
    error InvalidRegimeMask(uint8 regimeMask);
    error InvalidRiskTier(uint8 riskTier);
    error InvalidScore(uint16 scoreBps);
    error InvalidStrategyKey();
    error InvalidOutputAsset();
    error ZeroPolicyHash();
    error WeightOutOfBounds(uint8 index, uint16 weight);
    error InvalidWeightSum(uint256 sum);
    error WeightShiftExceedsCap(uint8 index, uint16 oldWeight, uint16 newWeight, uint16 delta);
    error AprExceedsCap(uint32 aprBps);
    error ApyExceedsCap(uint32 apyBps);
    error AprApyInconsistent(uint32 aprBps, uint32 apyBps, uint32 expectedApyBps, uint32 diffBps);
    error StrategyNotFound(bytes32 strategyKeyHash);
    error OneClickDisabled(bytes32 strategyKeyHash);
    error StaleStrategySnapshot(uint64 ageSeconds, uint64 maxStalenessSeconds);
    error ApyBelowMinimum(uint32 apyBps, uint32 minApyBps);
    error RiskTierExceedsMaximum(uint8 riskTier, uint8 maxRiskTier);

    // =========================================================================
    // Modifiers
    // =========================================================================

    modifier onlyAuthority() {
        if (msg.sender != authority) revert Unauthorized();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert OraclePaused();
        _;
    }

    // =========================================================================
    // Constructor
    // =========================================================================

    constructor(
        address initialAuthority,
        uint8 initialRegimeCode,
        uint16[8] memory initialWeightsBps,
        bytes32 initialPolicyHash
    ) {
        if (initialAuthority == address(0)) revert InvalidAddress();
        if (initialRegimeCode > MAX_REGIME_CODE) revert InvalidRegimeCode(initialRegimeCode);
        if (initialPolicyHash == bytes32(0)) revert ZeroPolicyHash();
        _validateWeights(initialWeightsBps);

        authority = initialAuthority;
        regimeCode = initialRegimeCode;
        weightsBps = initialWeightsBps;
        policyHash = initialPolicyHash;
        lastUpdatedAt = uint64(block.timestamp);
        lastUpdatedBlock = uint64(block.number);

        emit AuthorityTransferred(address(0), initialAuthority);
    }

    // =========================================================================
    // Governance & Fail-Closed Pause Switch
    // =========================================================================

    function transferAuthority(address newAuthority) external onlyAuthority {
        if (newAuthority == address(0)) revert InvalidAddress();
        pendingAuthority = newAuthority;
        emit AuthorityTransferStarted(authority, newAuthority);
    }

    function acceptAuthority() external {
        if (msg.sender != pendingAuthority) revert Unauthorized();
        address prev = authority;
        authority = pendingAuthority;
        pendingAuthority = address(0);
        emit AuthorityTransferred(prev, authority);
    }

    function pause() external onlyAuthority {
        if (paused) revert AlreadyPaused();
        paused = true;
        emit Paused(msg.sender);
    }

    function unpause() external onlyAuthority {
        if (!paused) revert NotPaused();
        paused = false;
        emit Unpaused(msg.sender);
    }

    // =========================================================================
    // Exact Fixed-Point APR -> APY Mathematical Kernel (WAD 1e18)
    // =========================================================================

    /**
     * @notice Exact fixed-point APR -> APY conversion in basis points.
     * @param aprBps Nominal APR in basis points (<= 25_000).
     * @param periodsPerYear Compounding periods per year:
     *        - 0 = continuous compounding: APY = exp(APR) - 1 (argument-halved 14-term Taylor)
     *        - 1 = simple / annual: APY = APR
     *        - n >= 2 = discrete compounding: APY = (1 + APR / n)^n - 1 (binary exponentiation)
     */
    function aprToApyBps(uint32 aprBps, uint16 periodsPerYear) public pure returns (uint32 apyBps) {
        if (aprBps > MAX_APR_BPS) revert AprExceedsCap(aprBps);
        if (aprBps == 0) return 0;
        if (periodsPerYear == 1) return aprBps;

        uint256 rWad = uint256(aprBps) * BPS_TO_WAD;
        uint256 factorWad;

        if (periodsPerYear == 0) {
            // Continuous compounding: halve y until y <= 0.25 WAD
            uint256 y = rWad;
            uint256 halvings = 0;
            while (y > WAD / 4) {
                y >>= 1;
                halvings += 1;
            }

            // 14-term Taylor series for exp(y)
            uint256 sum = WAD;
            uint256 term = WAD;
            for (uint256 k = 1; k <= 14; k++) {
                term = _mulWadRound(term, y) / k;
                sum += term;
            }

            // Square `halvings` times to reconstruct exp(r)
            uint256 acc = sum;
            for (uint256 i = 0; i < halvings; i++) {
                acc = _mulWadRound(acc, acc);
            }
            factorWad = acc;
        } else {
            // Discrete compounding: (1 + r / n)^n via binary exponentiation
            uint256 n = uint256(periodsPerYear);
            uint256 rPerPeriod = rWad / n;
            uint256 base = WAD + rPerPeriod;
            uint256 exp = n;
            uint256 acc = WAD;

            while (exp > 0) {
                if ((exp & 1) == 1) {
                    acc = _mulWadRound(acc, base);
                }
                exp >>= 1;
                if (exp > 0) {
                    base = _mulWadRound(base, base);
                }
            }
            factorWad = acc;
        }

        uint256 apyWad = factorWad - WAD;
        uint256 roundedBps = (apyWad + (BPS_TO_WAD / 2)) / BPS_TO_WAD;
        if (roundedBps > type(uint32).max) revert ApyExceedsCap(type(uint32).max);
        return uint32(roundedBps);
    }

    /**
     * @notice Verify that submitted `apyBps` is <= 250% and matches `aprToApyBps(aprBps, periodsPerYear)`
     *         within `APR_APY_TOLERANCE_BPS` (5 bps).
     */
    function verifyAprApyConsistency(
        uint32 aprBps,
        uint32 apyBps,
        uint16 periodsPerYear
    ) public pure returns (bool consistent, uint32 expectedApyBps, uint32 diffBps) {
        if (aprBps > MAX_APR_BPS) {
            return (false, 0, apyBps);
        }
        expectedApyBps = aprToApyBps(aprBps, periodsPerYear);
        diffBps = apyBps >= expectedApyBps ? apyBps - expectedApyBps : expectedApyBps - apyBps;
        consistent =
            (apyBps <= MAX_APY_BPS) &&
            (expectedApyBps <= MAX_APY_BPS) &&
            (diffBps <= APR_APY_TOLERANCE_BPS);
    }

    // =========================================================================
    // Core Registry, Self-Improving Evolution & Pre-Execution Safety Guard
    // =========================================================================

    function publishStrategy(
        bytes32 strategyKeyHash,
        bytes32 outputAsset,
        uint32 aprBps,
        uint32 apyBps,
        uint16 compoundingPeriods,
        uint32 tvlUsdK,
        uint8 riskTier,
        uint8 regimeMask,
        uint16 scoreBps,
        bool oneClickEnabled
    ) external onlyAuthority whenNotPaused {
        if (PROTOCOL_FEE_BPS != 0) revert NonZeroProtocolFee();
        if (strategyKeyHash == bytes32(0)) revert InvalidStrategyKey();
        if (outputAsset == bytes32(0)) revert InvalidOutputAsset();
        if (aprBps > MAX_APR_BPS) revert AprExceedsCap(aprBps);
        if (apyBps > MAX_APY_BPS) revert ApyExceedsCap(apyBps);

        (bool consistent, uint32 expectedApyBps, uint32 diffBps) =
            verifyAprApyConsistency(aprBps, apyBps, compoundingPeriods);
        if (expectedApyBps > MAX_APY_BPS) revert ApyExceedsCap(expectedApyBps);
        if (!consistent) revert AprApyInconsistent(aprBps, apyBps, expectedApyBps, diffBps);

        if (riskTier > MAX_RISK_TIER) revert InvalidRiskTier(riskTier);
        if (regimeMask == 0 || regimeMask > VALID_REGIME_MASK) revert InvalidRegimeMask(regimeMask);
        if (scoreBps > BPS_DENOMINATOR) revert InvalidScore(scoreBps);

        uint64 nowTs = uint64(block.timestamp);
        uint64 nowBlock = uint64(block.number);

        _strategies[strategyKeyHash] = StrategyRecord({
            strategyKeyHash: strategyKeyHash,
            outputAsset: outputAsset,
            aprBps: aprBps,
            apyBps: apyBps,
            compoundingPeriods: compoundingPeriods,
            tvlUsdK: tvlUsdK,
            riskTier: riskTier,
            regimeMask: regimeMask,
            scoreBps: scoreBps,
            oneClickEnabled: oneClickEnabled,
            updatedAt: nowTs,
            updatedBlock: nowBlock,
            exists: true
        });

        emit StrategyPublished(
            strategyKeyHash,
            outputAsset,
            aprBps,
            apyBps,
            compoundingPeriods,
            tvlUsdK,
            riskTier,
            regimeMask,
            scoreBps,
            oneClickEnabled,
            nowTs
        );
    }

    function recordOutcomeAndEvolve(
        bytes32 strategyKeyHash,
        uint32 predictedApyBps,
        uint32 realizedApyBps,
        uint8 newRegimeCode,
        uint16[8] calldata newWeightsBps,
        bytes32 newPolicyHash
    ) external onlyAuthority whenNotPaused {
        if (PROTOCOL_FEE_BPS != 0) revert NonZeroProtocolFee();
        if (strategyKeyHash == bytes32(0)) revert InvalidStrategyKey();
        if (predictedApyBps > MAX_APY_BPS) revert ApyExceedsCap(predictedApyBps);
        if (realizedApyBps > MAX_APY_BPS) revert ApyExceedsCap(realizedApyBps);
        if (newRegimeCode > MAX_REGIME_CODE) revert InvalidRegimeCode(newRegimeCode);
        if (newPolicyHash == bytes32(0)) revert ZeroPolicyHash();

        _validateWeightsCalldata(newWeightsBps);

        // Anti-manipulation guard: enforce <= 500 bps shift per weight per epoch
        uint16[8] memory prevWeights = weightsBps;
        for (uint8 i = 0; i < 8; i++) {
            uint16 oldW = prevWeights[i];
            uint16 newW = newWeightsBps[i];
            uint16 delta = newW >= oldW ? newW - oldW : oldW - newW;
            if (delta > MAX_WEIGHT_SHIFT_BPS) {
                revert WeightShiftExceedsCap(i, oldW, newW, delta);
            }
        }

        // Deterministic EMA update for maeBps
        uint256 absErr = predictedApyBps >= realizedApyBps
            ? uint256(predictedApyBps - realizedApyBps)
            : uint256(realizedApyBps - predictedApyBps);

        uint16 updatedMae;
        if (observationsCount == 0) {
            updatedMae = uint16(absErr);
        } else {
            uint256 denom = uint256(BPS_DENOMINATOR);
            uint256 retain = denom - EMA_ALPHA_BPS;
            updatedMae = uint16(
                (uint256(maeBps) * retain + absErr * EMA_ALPHA_BPS + (denom / 2)) / denom
            );
        }

        maeBps = updatedMae;
        observationsCount += 1;
        policyEpoch += 1;
        regimeCode = newRegimeCode;
        weightsBps = newWeightsBps;
        policyHash = newPolicyHash;
        lastUpdatedAt = uint64(block.timestamp);
        lastUpdatedBlock = uint64(block.number);

        emit PolicyEvolved(
            policyEpoch,
            strategyKeyHash,
            predictedApyBps,
            realizedApyBps,
            updatedMae,
            newRegimeCode,
            newPolicyHash,
            newWeightsBps
        );
    }

    /**
     * @notice Permissionless on-chain pre-execution safety guard for 1-click user transactions.
     *         Reverts if oracle is paused, strategy is missing/stale, APY is below floor,
     *         risk tier exceeds ceiling, or 1-click execution is disabled.
     */
    function assertStrategyGuard(
        bytes32 strategyKeyHash,
        uint64 maxStalenessSeconds,
        uint32 minApyBps,
        uint8 maxRiskTier
    ) external view whenNotPaused returns (bool) {
        if (PROTOCOL_FEE_BPS != 0) revert NonZeroProtocolFee();

        StrategyRecord memory rec = _strategies[strategyKeyHash];
        if (!rec.exists) revert StrategyNotFound(strategyKeyHash);
        if (!rec.oneClickEnabled) revert OneClickDisabled(strategyKeyHash);

        (bool consistent, uint32 expectedApyBps, uint32 diffBps) =
            verifyAprApyConsistency(rec.aprBps, rec.apyBps, rec.compoundingPeriods);
        if (!consistent) revert AprApyInconsistent(rec.aprBps, rec.apyBps, expectedApyBps, diffBps);

        uint64 nowTs = uint64(block.timestamp);
        if (nowTs < rec.updatedAt) {
            revert StaleStrategySnapshot(type(uint64).max, maxStalenessSeconds);
        }
        uint64 age = nowTs - rec.updatedAt;
        if (age > maxStalenessSeconds) {
            revert StaleStrategySnapshot(age, maxStalenessSeconds);
        }

        if (rec.apyBps < minApyBps) revert ApyBelowMinimum(rec.apyBps, minApyBps);
        if (rec.riskTier > maxRiskTier) revert RiskTierExceedsMaximum(rec.riskTier, maxRiskTier);

        return true;
    }

    // =========================================================================
    // View Helpers
    // =========================================================================

    function getStrategy(bytes32 strategyKeyHash) external view returns (StrategyRecord memory) {
        return _strategies[strategyKeyHash];
    }

    function getWeightsBps() external view returns (uint16[8] memory) {
        return weightsBps;
    }

    function getEngineState()
        external
        view
        returns (
            uint64 epoch,
            uint8 regime,
            uint16[8] memory weights,
            uint64 observations,
            uint16 mae,
            bytes32 hash,
            uint64 updatedAt,
            uint16 feeBps
        )
    {
        return (
            policyEpoch,
            regimeCode,
            weightsBps,
            observationsCount,
            maeBps,
            policyHash,
            lastUpdatedAt,
            PROTOCOL_FEE_BPS
        );
    }

    // =========================================================================
    // Internal Helpers
    // =========================================================================

    function _mulWadRound(uint256 a, uint256 b) private pure returns (uint256) {
        return (a * b + (WAD / 2)) / WAD;
    }

    function _validateWeights(uint16[8] memory weights) private pure {
        uint256 sum = 0;
        for (uint8 i = 0; i < 8; i++) {
            uint16 w = weights[i];
            if (w < MIN_WEIGHT_BPS || w > MAX_WEIGHT_BPS) revert WeightOutOfBounds(i, w);
            sum += w;
        }
        if (sum != BPS_DENOMINATOR) revert InvalidWeightSum(sum);
    }

    function _validateWeightsCalldata(uint16[8] calldata weights) private pure {
        uint256 sum = 0;
        for (uint8 i = 0; i < 8; i++) {
            uint16 w = weights[i];
            if (w < MIN_WEIGHT_BPS || w > MAX_WEIGHT_BPS) revert WeightOutOfBounds(i, w);
            sum += w;
        }
        if (sum != BPS_DENOMINATOR) revert InvalidWeightSum(sum);
    }
}
