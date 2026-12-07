// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../TurgaliumVault.sol";
import "./TestBase.sol";

/// @notice Minimal USDC-like ERC-20 token isolated to probability stress simulations.
contract ProbabilitySimUSDC {
    string public name = "Sim USDC";
    string public symbol = "sUSDC";
    uint8 public decimals = 6;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "INSUFFICIENT_BAL");
        unchecked {
            balanceOf[msg.sender] -= amount;
            balanceOf[to] += amount;
        }
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount, "INSUFFICIENT_BAL");
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= amount, "INSUFFICIENT_ALLOW");
            unchecked {
                allowance[from][msg.sender] = allowed - amount;
            }
        }
        unchecked {
            balanceOf[from] -= amount;
            balanceOf[to] += amount;
        }
        return true;
    }
}

/// @notice Reference 15% performance-fee curator vault (identical ERC-4626 virtual-offset math
///         and withdrawal smoothing as TurgaliumVault, except skimming 1,500 bps of realized yield
///         to a curator fee recipient) used as the head-to-head benchmark.
contract FeeBenchmarkVault15 {
    uint16 public constant PERFORMANCE_FEE_BPS = 1_500; // 15% curator skim
    uint16 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant VIRTUAL_OFFSET_ASSETS = 1_000;
    uint256 public constant VIRTUAL_OFFSET_SHARES = 1_000;
    uint256 private constant WAD = 1e18;

    IERC20Minimal public immutable asset;
    address public immutable feeRecipient;

    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    uint256 public totalAssets;
    uint256 public cumulativeFeeAssets;

    uint256 public withdrawalLimitBase;
    uint16 public expandPercentBps;
    uint32 public expandDurationSecs;
    uint64 public lastWithdrawalTs;
    uint256 public currentWithdrawable;

    constructor(
        address asset_,
        address feeRecipient_,
        uint256 withdrawalLimitBase_,
        uint16 expandPercentBps_,
        uint32 expandDurationSecs_
    ) {
        asset = IERC20Minimal(asset_);
        feeRecipient = feeRecipient_;
        withdrawalLimitBase = withdrawalLimitBase_;
        expandPercentBps = expandPercentBps_;
        expandDurationSecs = expandDurationSecs_;
        lastWithdrawalTs = uint64(block.timestamp);
        currentWithdrawable = withdrawalLimitBase_;
    }

    function exchangePriceE18() public view returns (uint256) {
        return ((totalAssets + VIRTUAL_OFFSET_ASSETS) * WAD) / (totalSupply + VIRTUAL_OFFSET_SHARES);
    }

    function convertToShares(uint256 assets) public view returns (uint256) {
        return (assets * (totalSupply + VIRTUAL_OFFSET_SHARES)) / (totalAssets + VIRTUAL_OFFSET_ASSETS);
    }

    function convertToAssets(uint256 shares) public view returns (uint256) {
        return (shares * (totalAssets + VIRTUAL_OFFSET_ASSETS)) / (totalSupply + VIRTUAL_OFFSET_SHARES);
    }

    function liveWithdrawable() public view returns (uint256) {
        uint256 cap = totalAssets;
        if (cap == 0) return 0;
        uint256 pctCap = (cap * expandPercentBps) / BPS_DENOMINATOR;
        uint256 target = withdrawalLimitBase > pctCap ? withdrawalLimitBase : pctCap;
        if (target > cap) target = cap;

        uint256 cur = currentWithdrawable > cap ? cap : currentWithdrawable;
        if (expandDurationSecs == 0 || block.timestamp <= lastWithdrawalTs) return cur;
        uint256 elapsed = block.timestamp - lastWithdrawalTs;
        if (elapsed >= expandDurationSecs) return target;
        if (cur >= target) return cur;
        uint256 replenish = (target * elapsed) / expandDurationSecs;
        uint256 next = cur + replenish;
        return next > target ? target : next;
    }

    function deposit(uint256 assets, address receiver) external returns (uint256 shares) {
        shares = convertToShares(assets);
        require(shares > 0, "ZERO_SHARES");
        uint256 prevWithdrawable = currentWithdrawable;
        uint256 live = liveWithdrawable();
        require(asset.transferFrom(msg.sender, address(this), assets), "XFER_IN");

        totalAssets += assets;
        totalSupply += shares;
        balanceOf[receiver] += shares;

        uint256 pctCap = (totalAssets * expandPercentBps) / BPS_DENOMINATOR;
        uint256 targetLimit = withdrawalLimitBase > pctCap ? withdrawalLimitBase : pctCap;
        if (targetLimit > totalAssets) targetLimit = totalAssets;
        uint256 nextLimit = live + assets;
        currentWithdrawable = nextLimit > targetLimit ? targetLimit : nextLimit;
        if (live > prevWithdrawable || currentWithdrawable >= targetLimit) {
            lastWithdrawalTs = uint64(block.timestamp);
        }
    }

    function accrueYield(uint256 grossYieldAssets) external returns (uint256 netYieldAssets, uint256 feeAssets) {
        require(grossYieldAssets > 0, "ZERO_YIELD");
        require(asset.transferFrom(msg.sender, address(this), grossYieldAssets), "YIELD_IN");
        feeAssets = (grossYieldAssets * PERFORMANCE_FEE_BPS) / BPS_DENOMINATOR;
        netYieldAssets = grossYieldAssets - feeAssets;
        if (feeAssets > 0) {
            require(asset.transfer(feeRecipient, feeAssets), "FEE_OUT");
            cumulativeFeeAssets += feeAssets;
        }
        totalAssets += netYieldAssets;
    }

    function redeem(uint256 shares, address receiver, address owner) external returns (uint256 assets) {
        require(msg.sender == owner, "ONLY_OWNER");
        require(balanceOf[owner] >= shares, "INSUFFICIENT_SHARES");
        assets = convertToAssets(shares);
        uint256 live = liveWithdrawable();
        require(assets <= live, "SMOOTHING_CAP");
        balanceOf[owner] -= shares;
        totalSupply -= shares;
        totalAssets -= assets;
        uint256 nextLimit = live > assets ? live - assets : 0;
        currentWithdrawable = nextLimit > totalAssets ? totalAssets : nextLimit;
        lastWithdrawalTs = uint64(block.timestamp);
        require(asset.transfer(receiver, assets), "XFER_OUT");
    }
}

/// @title TurgaliumVaultProbabilityTest
/// @notice High-probability Foundry fuzz & Monte Carlo stress suite proving:
///         1. P(solvent && accounting_conserved) == 100%
///         2. P(share_price_monotonic_under_positive_yield) == 100%
///         3. P(zero_fee_beats_15pct_curator) == 100%
///         4. P(withdrawal_smoothing_blocks_bank_run && linear_recovery_holds) == 100%
///         5. P(apy_cap_250pct && shift_cap_1500bps && zero_fee_immutability) == 100%
contract TurgaliumVaultProbabilityTest is TestBase {
    address internal constant CURATOR = address(0xC0A1);
    address internal constant FEE_RECIPIENT = address(0xFEE15);
    address internal constant ALICE = address(0xA11CE);
    address internal constant BOB = address(0xB0B);
    address internal constant CAROL = address(0xCA201);

    uint16 internal constant MIN_BUFFER_BPS = 1_000; // 10%
    uint256 internal constant BASE_WITHDRAWAL_LIMIT = 500_000_000; // 500 USDC
    uint16 internal constant EXPAND_PERCENT_BPS = 5_000; // 50%
    uint32 internal constant EXPAND_DURATION_SECS = 21_600; // 6h

    bytes32 internal constant STRAT_JUP = keccak256("jupiter-lend:usdc");
    bytes32 internal constant STRAT_KAM = keccak256("kamino-lend:usdc");
    bytes32 internal constant STRAT_AAVE = keccak256("aave-v3:usdc");
    bytes32 internal constant STRAT_MORPHO = keccak256("morpho-blue:usdc");

    struct SimFixture {
        ProbabilitySimUSDC usdc;
        TurgaliumVault vault;
        FeeBenchmarkVault15 fee15;
    }

    function _deployFixture(
        uint256 baseLimit,
        uint16 expandPctBps,
        uint32 expandDuration
    ) internal returns (SimFixture memory fx) {
        fx.usdc = new ProbabilitySimUSDC();
        fx.vault = new TurgaliumVault(
            address(fx.usdc),
            "Turgalium Zero-Fee USDC Vault",
            "tgUSDC",
            CURATOR,
            MIN_BUFFER_BPS,
            baseLimit,
            expandPctBps,
            expandDuration
        );
        fx.fee15 = new FeeBenchmarkVault15(
            address(fx.usdc),
            FEE_RECIPIENT,
            baseLimit,
            expandPctBps,
            expandDuration
        );

        TurgaliumVault.AllocationInput[] memory initSlots = new TurgaliumVault.AllocationInput[](3);
        initSlots[0] = TurgaliumVault.AllocationInput({
            strategyKeyHash: STRAT_JUP,
            targetWeightBps: 4_500,
            allocationCap: 100_000_000_000_000,
            aprBps: 650,
            apyBps: 671
        });
        initSlots[1] = TurgaliumVault.AllocationInput({
            strategyKeyHash: STRAT_KAM,
            targetWeightBps: 3_500,
            allocationCap: 100_000_000_000_000,
            aprBps: 590,
            apyBps: 608
        });
        initSlots[2] = TurgaliumVault.AllocationInput({
            strategyKeyHash: STRAT_AAVE,
            targetWeightBps: 2_000,
            allocationCap: 100_000_000_000_000,
            aprBps: 520,
            apyBps: 534
        });

        vm.prank(CURATOR);
        fx.vault.updateAllocations(0, keccak256("genesis-policy"), initSlots);
    }

    function _assertVaultInvariants(SimFixture memory fx) internal view {
        // Hard zero-fee immutability
        assertEq(fx.vault.PERFORMANCE_FEE_BPS(), 0, "PERFORMANCE_FEE_BPS must remain 0");
        assertEq(fx.vault.MANAGEMENT_FEE_BPS(), 0, "MANAGEMENT_FEE_BPS must remain 0");
        assertEq(fx.vault.MAX_SLOT_APY_BPS(), 25_000, "MAX_SLOT_APY_BPS must remain 25000");
        assertEq(fx.vault.MAX_ALLOCATION_SHIFT_BPS(), 1_500, "MAX_ALLOCATION_SHIFT_BPS must remain 1500");

        // Strict solvency & internal accounting conservation
        uint256 idle = fx.vault.idleAssets();
        uint256 invested = fx.vault.investedAssets();
        uint256 total = fx.vault.totalAssets();
        assertEq(idle + invested, total, "idle + invested == totalAssets");
        assertGe(fx.usdc.balanceOf(address(fx.vault)), total, "ERC20 balance >= totalAssets");

        uint8 count = fx.vault.activeAllocations();
        uint256 slotInvestedSum = 0;
        uint256 weightSum = 0;
        for (uint8 i = 0; i < count; i++) {
            (, uint16 w, uint128 cap, uint128 inv, uint32 apr, uint32 apy,) = fx.vault.allocations(i);
            slotInvestedSum += uint256(inv);
            weightSum += uint256(w);
            assertLe(apr, fx.vault.MAX_SLOT_APY_BPS(), "apr <= MAX_SLOT_APY_BPS");
            assertLe(apy, fx.vault.MAX_SLOT_APY_BPS(), "apy <= MAX_SLOT_APY_BPS");
            assertTrue(cap > 0, "slot cap positive");
        }
        assertEq(slotInvestedSum, invested, "sum(slot.investedAmount) == investedAssets");
        if (count > 0) {
            assertEq(weightSum, 10_000, "active slot weights sum to 10000 bps");
        }

        // Redeemable liability across all outstanding shares can never exceed vault assets
        uint256 supply = fx.vault.totalSupply();
        if (supply > 0) {
            assertLe(fx.vault.convertToAssets(supply), total, "total redeemable <= totalAssets");
        }
    }

    function _depositBoth(
        SimFixture memory fx,
        address user,
        uint256 amount
    ) internal returns (uint256 shares0, uint256 shares15) {
        uint256 priceBefore = fx.vault.exchangePriceE18();
        fx.usdc.mint(user, amount * 2);

        vm.prank(user);
        fx.usdc.approve(address(fx.vault), amount);
        vm.prank(user);
        shares0 = fx.vault.deposit(amount, user, 1);

        vm.prank(user);
        fx.usdc.approve(address(fx.fee15), amount);
        vm.prank(user);
        shares15 = fx.fee15.deposit(amount, user);

        assertGe(fx.vault.exchangePriceE18(), priceBefore, "deposit never decreases exchangePrice");
        _assertVaultInvariants(fx);
    }

    function _accrueRateBoth(
        SimFixture memory fx,
        uint8 slotIndex,
        uint256 yieldBps
    ) internal returns (uint256 yield0, uint256 netYield15) {
        uint256 total0 = fx.vault.totalAssets();
        uint256 total15 = fx.fee15.totalAssets();
        yield0 = (total0 * yieldBps) / 10_000;
        uint256 gross15 = (total15 * yieldBps) / 10_000;
        if (yield0 == 0) yield0 = 1_000;
        if (gross15 == 0) gross15 = 1_000;

        uint256 priceBefore = fx.vault.exchangePriceE18();
        fx.usdc.mint(CURATOR, yield0 + gross15);

        vm.prank(CURATOR);
        fx.usdc.approve(address(fx.vault), yield0);
        vm.prank(CURATOR);
        fx.vault.accrueYield(slotIndex, yield0);

        vm.prank(CURATOR);
        fx.usdc.approve(address(fx.fee15), gross15);
        vm.prank(CURATOR);
        (netYield15,) = fx.fee15.accrueYield(gross15);

        uint256 priceAfter = fx.vault.exchangePriceE18();
        assertGt(priceAfter, priceBefore, "positive yield strictly increases exchangePrice");
        assertGt(priceAfter, fx.fee15.exchangePriceE18(), "0% fee price strictly beats 15% fee");
        _assertVaultInvariants(fx);
    }

    function _redeemAllOrderly(
        SimFixture memory fx,
        address user
    ) internal returns (uint256 out0, uint256 out15) {
        for (uint256 step = 0; step < 32; step++) {
            uint256 bal0 = fx.vault.balanceOf(user);
            uint256 bal15 = fx.fee15.balanceOf(user);
            if (bal0 == 0 && bal15 == 0) break;

            if (bal0 > 0) {
                uint256 live0 = fx.vault.liveWithdrawable();
                uint256 claim0 = fx.vault.convertToAssets(bal0);
                uint256 sh0 = claim0 <= live0 ? bal0 : fx.vault.convertToShares(live0);
                if (sh0 > bal0) sh0 = bal0;
                if (sh0 > 0) {
                    uint256 priceBefore = fx.vault.exchangePriceE18();
                    vm.prank(user);
                    out0 += fx.vault.redeem(sh0, user, user, 1);
                    assertGe(fx.vault.exchangePriceE18(), priceBefore, "redeem never decreases exchangePrice");
                    _assertVaultInvariants(fx);
                }
            }

            if (bal15 > 0) {
                uint256 live15 = fx.fee15.liveWithdrawable();
                uint256 claim15 = fx.fee15.convertToAssets(bal15);
                uint256 sh15 = claim15 <= live15 ? bal15 : fx.fee15.convertToShares(live15);
                if (sh15 > bal15) sh15 = bal15;
                if (sh15 > 0) {
                    vm.prank(user);
                    out15 += fx.fee15.redeem(sh15, user, user);
                }
            }

            if (fx.vault.balanceOf(user) > 0 || fx.fee15.balanceOf(user) > 0) {
                vm.warp(block.timestamp + fx.vault.expandDurationSecs());
            }
        }
        assertEq(fx.vault.balanceOf(user), 0, "user fully redeemed from zero-fee vault");
        assertEq(fx.fee15.balanceOf(user), 0, "user fully redeemed from 15% fee vault");
    }

    // =========================================================================
    // 1. Fuzz Simulation (>= 256 runs): Solvency, Positive Yield Payout,
    //    Monotonic Share Price & 100% 0% vs 15% Curator Fee Dominance
    // =========================================================================

    function testFuzz_ZeroFeeSolvencyMonotonicityAnd15PctDominance(
        uint64 d1Raw,
        uint64 d2Raw,
        uint64 d3Raw,
        uint16 y1BpsRaw,
        uint16 y2BpsRaw,
        uint16 y3BpsRaw,
        uint8 partialRedeemPctRaw,
        uint8 slotSelectorRaw
    ) public {
        SimFixture memory fx = _deployFixture(BASE_WITHDRAWAL_LIMIT, EXPAND_PERCENT_BPS, EXPAND_DURATION_SECS);

        // Realistic USDC deposits: 10 USDC to 20,000 USDC
        uint256 d1 = bound(uint256(d1Raw), 10_000_000, 20_000_000_000);
        uint256 d2 = bound(uint256(d2Raw), 10_000_000, 20_000_000_000);
        uint256 d3 = bound(uint256(d3Raw), 10_000_000, 20_000_000_000);

        // Positive epoch yield rates: 20 bps (0.20%) to 600 bps (6.00%) per accrual step
        uint256 y1Bps = bound(uint256(y1BpsRaw), 20, 600);
        uint256 y2Bps = bound(uint256(y2BpsRaw), 20, 600);
        uint256 y3Bps = bound(uint256(y3BpsRaw), 20, 600);
        uint256 partialPct = bound(uint256(partialRedeemPctRaw), 10, 40);

        // Phase 1: Alice deposits, permissionless crank deploys above 10% buffer, yield 1 accrues
        _depositBoth(fx, ALICE, d1);
        fx.vault.investCrank();
        _assertVaultInvariants(fx);
        _accrueRateBoth(fx, uint8(uint256(slotSelectorRaw) % 3), y1Bps);

        // Phase 2: Bob deposits at elevated exchange price, crank runs, yield 2 accrues
        _depositBoth(fx, BOB, d2);
        fx.vault.investCrank();
        _assertVaultInvariants(fx);
        _accrueRateBoth(fx, uint8((uint256(slotSelectorRaw) + 1) % 3), y2Bps);

        // Phase 3: Carol deposits, then Alice performs a random partial redemption within smoothing cap
        _depositBoth(fx, CAROL, d3);
        vm.warp(block.timestamp + EXPAND_DURATION_SECS);
        uint256 alicePartial0;
        uint256 alicePartial15;
        {
            uint256 shA0 = (fx.vault.balanceOf(ALICE) * partialPct) / 100;
            uint256 maxShA0 = fx.vault.convertToShares(fx.vault.liveWithdrawable());
            if (shA0 > maxShA0) shA0 = maxShA0;

            uint256 shA15 = (fx.fee15.balanceOf(ALICE) * partialPct) / 100;
            uint256 maxShA15 = fx.fee15.convertToShares(fx.fee15.liveWithdrawable());
            if (shA15 > maxShA15) shA15 = maxShA15;

            uint256 priceBefore = fx.vault.exchangePriceE18();
            vm.prank(ALICE);
            alicePartial0 = fx.vault.redeem(shA0, ALICE, ALICE, 1);
            assertGe(fx.vault.exchangePriceE18(), priceBefore, "partial redeem monotonic price");

            vm.prank(ALICE);
            alicePartial15 = fx.fee15.redeem(shA15, ALICE, ALICE);
            _assertVaultInvariants(fx);
        }

        // Phase 4: Final positive yield accrual across all three active holders
        _accrueRateBoth(fx, uint8((uint256(slotSelectorRaw) + 2) % 3), y3Bps);
        vm.warp(block.timestamp + EXPAND_DURATION_SECS);

        // Phase 5: Full orderly unwind of Alice, Bob, and Carol across smoothing windows
        (uint256 aliceRem0, uint256 aliceRem15) = _redeemAllOrderly(fx, ALICE);
        (uint256 bobOut0, uint256 bobOut15) = _redeemAllOrderly(fx, BOB);
        (uint256 carolOut0, uint256 carolOut15) = _redeemAllOrderly(fx, CAROL);

        uint256 aliceTotal0 = alicePartial0 + aliceRem0;
        uint256 aliceTotal15 = alicePartial15 + aliceRem15;

        // 100% principal + positive yield returned to EVERY depositor
        assertGt(aliceTotal0, d1, "Alice redeems principal + positive yield");
        assertGt(bobOut0, d2, "Bob redeems principal + positive yield");
        assertGt(carolOut0, d3, "Carol redeems principal + positive yield");

        // 100% zero-fee dominance over 15% performance-fee curator for EVERY depositor
        assertGt(aliceTotal0, aliceTotal15, "0% fee strictly beats 15% fee for Alice");
        assertGt(bobOut0, bobOut15, "0% fee strictly beats 15% fee for Bob");
        assertGt(carolOut0, carolOut15, "0% fee strictly beats 15% fee for Carol");

        // Aggregate user value strictly exceeds 15%-fee vault & zero-fee vault conserves every wei (0% fee leakage)
        uint256 totalOut0 = aliceTotal0 + bobOut0 + carolOut0;
        uint256 totalOut15 = aliceTotal15 + bobOut15 + carolOut15;
        uint256 totalDeposited = d1 + d2 + d3;
        assertGt(totalOut0, totalOut15, "aggregate 0% fee payout strictly beats 15% fee");
        assertEq(
            totalOut0 + fx.vault.totalAssets(),
            totalDeposited + fx.vault.cumulativeYieldAssets(),
            "exact 0-wei conservation: redeemed + remaining == deposits + cumulativeYield"
        );
        assertGt(fx.fee15.cumulativeFeeAssets(), 0, "15% benchmark extracted curator fees");
        assertEq(fx.vault.totalSupply(), 0, "all shares cleanly unwound");
        assertGe(fx.usdc.balanceOf(address(fx.vault)), fx.vault.totalAssets(), "terminal solvency");
    }

    // =========================================================================
    // 2. Fuzz Simulation (>= 256 runs): Bank-Run Withdrawal Smoothing Cap,
    //    Anti-Zeno Deposit Spam Immunity & Linear Expansion
    // =========================================================================

    function testFuzz_WithdrawalSmoothingBankRunAndLinearRecovery(
        uint64 depositRaw,
        uint16 expandPctRaw,
        uint32 durationRaw,
        uint32 elapsedRaw,
        uint8 spamDropsRaw
    ) public {
        uint256 depositAmt = bound(uint256(depositRaw), 2_000_000_000, 50_000_000_000); // 2k..50k USDC
        uint16 expandPct = uint16(bound(uint256(expandPctRaw), 500, 5_000)); // 5%..50%
        uint32 duration = uint32(bound(uint256(durationRaw), 3_600, 86_400)); // 1h..24h
        uint256 elapsed = bound(uint256(elapsedRaw), 60, uint256(duration));
        uint256 spamDrops = bound(uint256(spamDropsRaw), 1, 8);

        SimFixture memory fx = _deployFixture(BASE_WITHDRAWAL_LIMIT, expandPct, duration);
        _depositBoth(fx, ALICE, depositAmt);
        fx.vault.investCrank();

        // Compute instant smoothing limit and attempt bank-run drain of live + 1000 wei
        uint256 liveNow = fx.vault.liveWithdrawable();
        uint256 total = fx.vault.totalAssets();
        uint256 expectedCap = (total * expandPct) / 10_000;
        if (BASE_WITHDRAWAL_LIMIT > expectedCap) expectedCap = BASE_WITHDRAWAL_LIMIT;
        if (expectedCap > total) expectedCap = total;
        assertEq(liveNow, expectedCap, "initial liveWithdrawable equals smoothing target");

        if (liveNow < total) {
            uint256 attackAssets = liveNow + 10_000;
            if (attackAssets > total) attackAssets = total;
            uint256 attackShares = fx.vault.convertToShares(attackAssets);
            if (fx.vault.convertToAssets(attackShares) <= liveNow && attackShares < fx.vault.balanceOf(ALICE)) {
                attackShares += 1;
            }
            if (fx.vault.convertToAssets(attackShares) > liveNow) {
                vm.prank(ALICE);
                vm.expectRevert(TurgaliumVault.WithdrawalSmoothingExceeded.selector);
                fx.vault.redeem(attackShares, ALICE, ALICE, 1);
            }
        }

        // Exhaust the entire allowed instant window
        uint256 drainShares = fx.vault.convertToShares(liveNow);
        vm.prank(ALICE);
        fx.vault.redeem(drainShares, ALICE, ALICE, 1);
        _assertVaultInvariants(fx);

        // Immediate follow-up bank-run attempt MUST revert
        uint256 remBal = fx.vault.balanceOf(ALICE);
        uint256 remLive = fx.vault.liveWithdrawable();
        if (remBal > 0 && fx.vault.convertToAssets(remBal) > remLive) {
            vm.prank(ALICE);
            vm.expectRevert(TurgaliumVault.WithdrawalSmoothingExceeded.selector);
            fx.vault.redeem(remBal, ALICE, ALICE, 1);
        }

        // Simulate 1-wei deposit spam at 1-second ticks (Zeno griefing attack)
        uint256 drainTs = block.timestamp;
        uint256 postDrainCur = fx.vault.currentWithdrawable();
        uint256 postDrainTotal = fx.vault.totalAssets();
        uint256 targetAfterDrain = (postDrainTotal * expandPct) / 10_000;
        if (BASE_WITHDRAWAL_LIMIT > targetAfterDrain) targetAfterDrain = BASE_WITHDRAWAL_LIMIT;
        if (targetAfterDrain > postDrainTotal) targetAfterDrain = postDrainTotal;

        fx.usdc.mint(BOB, spamDrops * 10);
        for (uint256 i = 1; i <= spamDrops; i++) {
            vm.warp(drainTs + i);
            vm.prank(BOB);
            fx.usdc.approve(address(fx.vault), 1);
            vm.prank(BOB);
            fx.vault.deposit(1, BOB, 1);
        }

        // Warp to drainTs + elapsed and verify true linear expansion is NEVER stalled
        if (elapsed > spamDrops) {
            vm.warp(drainTs + elapsed);
            uint256 liveAfter = fx.vault.liveWithdrawable();
            uint256 expectedLinear = postDrainCur + (targetAfterDrain * elapsed) / duration;
            if (expectedLinear > targetAfterDrain) expectedLinear = targetAfterDrain;
            // Allow 1-wei integer floor slack when spam advanced timestamp once replenishment started
            assertGe(liveAfter + spamDrops, expectedLinear, "linear replenishment immune to Zeno spam");
        }

        // After full expandDurationSecs, target is fully restored and follow-up withdrawal succeeds
        vm.warp(drainTs + duration + spamDrops);
        uint256 liveFull = fx.vault.liveWithdrawable();
        uint256 curTotal = fx.vault.totalAssets();
        uint256 fullTarget = (curTotal * expandPct) / 10_000;
        if (BASE_WITHDRAWAL_LIMIT > fullTarget) fullTarget = BASE_WITHDRAWAL_LIMIT;
        if (fullTarget > curTotal) fullTarget = curTotal;
        assertEq(liveFull, fullTarget, "full linear expansion restores target cap");

        if (fx.vault.balanceOf(ALICE) > 0) {
            uint256 nextShares = fx.vault.convertToShares(liveFull);
            if (nextShares > fx.vault.balanceOf(ALICE)) nextShares = fx.vault.balanceOf(ALICE);
            if (nextShares > 0) {
                vm.prank(ALICE);
                fx.vault.redeem(nextShares, ALICE, ALICE, 1);
            }
        }
        _assertVaultInvariants(fx);
    }

    // =========================================================================
    // 3. Fuzz Simulation (>= 256 runs): <= 250% APY Cap, <= 1,500 bps Shift Cap
    //    & Regime Code Guardrails Always Fail Closed
    // =========================================================================

    function testFuzz_ApyCapShiftCapAndRegimeGuardrailsFailClosed(
        uint32 badApyRaw,
        uint16 badShiftRaw,
        uint8 badRegimeRaw
    ) public {
        SimFixture memory fx = _deployFixture(BASE_WITHDRAWAL_LIMIT, EXPAND_PERCENT_BPS, EXPAND_DURATION_SECS);
        uint32 badApy = uint32(bound(uint256(badApyRaw), uint256(fx.vault.MAX_SLOT_APY_BPS()) + 1, type(uint32).max));
        uint16 badShift = uint16(bound(uint256(badShiftRaw), uint256(fx.vault.MAX_ALLOCATION_SHIFT_BPS()) + 1, 4_500));
        uint8 badRegime = uint8(bound(uint256(badRegimeRaw), uint256(fx.vault.MAX_REGIME_CODE()) + 1, type(uint8).max));

        // 1. APY > 250% (25,000 bps) MUST revert
        TurgaliumVault.AllocationInput[] memory overApy = new TurgaliumVault.AllocationInput[](3);
        overApy[0] = TurgaliumVault.AllocationInput(STRAT_JUP, 4_500, 100_000_000_000_000, 650, badApy);
        overApy[1] = TurgaliumVault.AllocationInput(STRAT_KAM, 3_500, 100_000_000_000_000, 590, 608);
        overApy[2] = TurgaliumVault.AllocationInput(STRAT_AAVE, 2_000, 100_000_000_000_000, 520, 534);
        vm.prank(CURATOR);
        vm.expectRevert(TurgaliumVault.InvalidApyCap.selector);
        fx.vault.updateAllocations(0, keccak256("bad-apy"), overApy);

        // 2. APR > 250% (25,000 bps) MUST revert
        overApy[0].apyBps = 25_000;
        overApy[0].aprBps = badApy;
        vm.prank(CURATOR);
        vm.expectRevert(TurgaliumVault.InvalidApyCap.selector);
        fx.vault.updateAllocations(0, keccak256("bad-apr"), overApy);

        // 3. Weight shift > 1,500 bps MUST revert
        TurgaliumVault.AllocationInput[] memory overShift = new TurgaliumVault.AllocationInput[](3);
        overShift[0] = TurgaliumVault.AllocationInput(STRAT_JUP, 4_500 - badShift, 100_000_000_000_000, 650, 671);
        overShift[1] = TurgaliumVault.AllocationInput(STRAT_KAM, 3_500 + badShift, 100_000_000_000_000, 590, 608);
        overShift[2] = TurgaliumVault.AllocationInput(STRAT_AAVE, 2_000, 100_000_000_000_000, 520, 534);
        vm.prank(CURATOR);
        vm.expectRevert(TurgaliumVault.AllocationShiftTooLarge.selector);
        fx.vault.updateAllocations(0, keccak256("bad-shift"), overShift);

        // 4. Invalid regime code > 3 MUST revert
        TurgaliumVault.AllocationInput[] memory validBoundary = new TurgaliumVault.AllocationInput[](3);
        validBoundary[0] = TurgaliumVault.AllocationInput(STRAT_JUP, 3_000, 100_000_000_000_000, 25_000, 25_000);
        validBoundary[1] = TurgaliumVault.AllocationInput(STRAT_KAM, 5_000, 100_000_000_000_000, 12_000, 12_500);
        validBoundary[2] = TurgaliumVault.AllocationInput(STRAT_AAVE, 2_000, 100_000_000_000_000, 8_000, 8_300);
        vm.prank(CURATOR);
        vm.expectRevert(TurgaliumVault.InvalidRegimeCode.selector);
        fx.vault.updateAllocations(badRegime, keccak256("bad-regime"), validBoundary);

        // 5. Exact legal boundary (apy == 25,000 bps, shift == 1,500 bps, regime == 3) SUCCEEDS
        vm.prank(CURATOR);
        fx.vault.updateAllocations(3, keccak256("exact-boundary-ok"), validBoundary);
        assertEq(fx.vault.regimeCode(), 3, "boundary regime accepted");
        _assertVaultInvariants(fx);
    }

    // =========================================================================
    // 4. Deterministic 50-Epoch Monte Carlo Regime Trajectory Simulation:
    //    Chop / Bull / Stress (Bank-Run Bursts) / Compress + Rebalances + Reorders
    // =========================================================================

    function testMonteCarlo_50EpochRegimeTrajectoriesRebalanceAndBankRunProtection() public {
        // 30% instant smoothing ceiling so single-whale & multi-user stress bursts hit the guard cleanly
        SimFixture memory fx = _deployFixture(BASE_WITHDRAWAL_LIMIT, 3_000, EXPAND_DURATION_SECS);

        // Seed initial capital from Alice (whale 55%), Bob (27%), Carol (18%)
        uint256[3] memory principal;
        uint256[3] memory redeemed0;
        uint256[3] memory redeemed15;
        address[3] memory users = [ALICE, BOB, CAROL];

        principal[0] = 30_000_000_000; // 30,000 USDC
        principal[1] = 15_000_000_000; // 15,000 USDC
        principal[2] = 10_000_000_000; // 10,000 USDC

        for (uint256 u = 0; u < 3; u++) {
            _depositBoth(fx, users[u], principal[u]);
        }
        fx.vault.investCrank();
        _assertVaultInvariants(fx);

        // Track current weights for 3 core strategies (sum == 10,000 bps)
        uint16 w0 = 4_500;
        uint16 w1 = 3_500;
        uint16 w2 = 2_000;
        bool morphoActive = false;
        uint16 w3 = 0;

        uint256 bankRunAttempts = 0;
        uint256 bankRunBlocked = 0;
        uint256 zeroFeeWinEpochs = 0;
        uint256 monotonicChecks = 0;

        bytes32 rng = keccak256("TURGALIUM_50_EPOCH_MC_SEED_V1");

        for (uint256 epoch = 1; epoch <= 50; epoch++) {
            rng = keccak256(abi.encodePacked(rng, epoch));
            uint256 r = uint256(rng);

            // Cycle regimes deterministically with stochastic transitions across all 4 codes:
            // 0 = chop, 1 = bull, 2 = stress (bank-run bursts), 3 = compress
            uint8 regime = uint8((epoch + (r & 3)) % 4);

            // 1. Rebalance weights within MAX_ALLOCATION_SHIFT_BPS (1,500 bps) & <= 250% APY cap
            uint32 slotApy = regime == 1
                ? uint32(1_200 + ((r >> 16) % 18_000)) // bull: up to 192% APY (<= 250% cap)
                : regime == 0
                    ? uint32(450 + ((r >> 16) % 800))
                    : regime == 2
                        ? uint32(300 + ((r >> 16) % 500))
                        : uint32(250 + ((r >> 16) % 400));
            assertLe(slotApy, fx.vault.MAX_SLOT_APY_BPS(), "simulated APY <= 250% cap");

            bool toggledMorpho = false;
            if (!morphoActive && regime == 3 && w0 >= 2_000) {
                morphoActive = true;
                w3 = 1_000;
                w0 -= 1_000;
                toggledMorpho = true;
            } else if (morphoActive && regime == 2) {
                morphoActive = false;
                w0 += w3;
                w3 = 0;
                toggledMorpho = true;
            }

            if (!toggledMorpho) {
                uint16 delta = uint16((r >> 8) % 1_401); // 0..1,400 bps (<= 1,500 cap)
                if (regime == 1 && w0 + delta <= 7_000 && w2 >= delta + 500) {
                    w0 += delta;
                    w2 -= delta;
                } else if (regime == 2 && w2 + delta <= 6_000 && w0 >= delta + 1_000) {
                    w0 -= delta;
                    w2 += delta;
                } else if (w1 + delta <= 6_000 && w0 >= delta + 1_000) {
                    w0 -= delta;
                    w1 += delta;
                } else if (w0 + delta <= 6_500 && w1 >= delta + 1_000) {
                    w0 += delta;
                    w1 -= delta;
                }
            }

            // Alternate slot ordering every other epoch to prove invested balances follow strategyKeyHash
            bool reverseOrder = (epoch % 2 == 0);
            uint256 nSlots = morphoActive ? 4 : 3;
            TurgaliumVault.AllocationInput[] memory nextSlots = new TurgaliumVault.AllocationInput[](nSlots);

            if (!reverseOrder) {
                nextSlots[0] = TurgaliumVault.AllocationInput(STRAT_JUP, w0, 100_000_000_000_000, slotApy, slotApy);
                nextSlots[1] = TurgaliumVault.AllocationInput(STRAT_KAM, w1, 100_000_000_000_000, slotApy, slotApy);
                nextSlots[2] = TurgaliumVault.AllocationInput(STRAT_AAVE, w2, 100_000_000_000_000, slotApy, slotApy);
                if (morphoActive) {
                    nextSlots[3] = TurgaliumVault.AllocationInput(STRAT_MORPHO, w3, 100_000_000_000_000, slotApy, slotApy);
                }
            } else {
                uint256 idx = 0;
                if (morphoActive) {
                    nextSlots[idx++] = TurgaliumVault.AllocationInput(STRAT_MORPHO, w3, 100_000_000_000_000, slotApy, slotApy);
                }
                nextSlots[idx++] = TurgaliumVault.AllocationInput(STRAT_AAVE, w2, 100_000_000_000_000, slotApy, slotApy);
                nextSlots[idx++] = TurgaliumVault.AllocationInput(STRAT_KAM, w1, 100_000_000_000_000, slotApy, slotApy);
                nextSlots[idx] = TurgaliumVault.AllocationInput(STRAT_JUP, w0, 100_000_000_000_000, slotApy, slotApy);
            }

            uint256 pricePreRebal = fx.vault.exchangePriceE18();
            vm.prank(CURATOR);
            fx.vault.updateAllocations(regime, keccak256(abi.encodePacked("epoch-policy", epoch)), nextSlots);
            assertGe(fx.vault.exchangePriceE18(), pricePreRebal, "rebalance preserves share price");
            fx.vault.investCrank();
            _assertVaultInvariants(fx);

            // 2. Stochastic new deposit in chop/bull epochs
            if (regime == 0 || regime == 1) {
                uint256 uIdx = (r >> 32) % 3;
                uint256 addDep = 500_000_000 + ((r >> 40) % 2_500_000_000); // 500..3,000 USDC
                principal[uIdx] += addDep;
                _depositBoth(fx, users[uIdx], addDep);
                fx.vault.investCrank();
            }

            // 3. Realize regime-dependent positive yield (15 bps..180 bps per epoch)
            uint256 epochYieldBps = regime == 1
                ? 80 + ((r >> 48) % 101) // bull: 0.80%..1.80%
                : regime == 0
                    ? 35 + ((r >> 48) % 46) // chop: 0.35%..0.80%
                    : regime == 2
                        ? 20 + ((r >> 48) % 25) // stress: 0.20%..0.44%
                        : 15 + ((r >> 48) % 25); // compress: 0.15%..0.39%

            uint8 yieldSlot = uint8((r >> 56) % nSlots);
            _accrueRateBoth(fx, yieldSlot, epochYieldBps);
            monotonicChecks += 1;

            if (fx.vault.exchangePriceE18() > fx.fee15.exchangePriceE18()) {
                zeroFeeWinEpochs += 1;
            }

            // 4. Stress regime: simulate bank-run withdrawal burst & verify smoothing guard + linear recovery
            if (regime == 2) {
                uint256 liveNow = fx.vault.liveWithdrawable();
                uint256 aliceBal = fx.vault.balanceOf(ALICE);
                uint256 aliceClaim = fx.vault.convertToAssets(aliceBal);

                // Attempt oversized drain > liveWithdrawable when Alice holds more than liveNow
                if (aliceClaim > liveNow) {
                    bankRunAttempts += 1;
                    vm.prank(ALICE);
                    vm.expectRevert(TurgaliumVault.WithdrawalSmoothingExceeded.selector);
                    fx.vault.redeem(aliceBal, ALICE, ALICE, 1);
                    bankRunBlocked += 1;
                }

                // Execute a legitimate 15% partial withdrawal of Bob's position within smoothing cap
                uint256 bobSh0 = (fx.vault.balanceOf(BOB) * 15) / 100;
                uint256 maxSh0 = fx.vault.convertToShares(fx.vault.liveWithdrawable());
                if (bobSh0 > maxSh0) bobSh0 = maxSh0;

                uint256 bobSh15 = (fx.fee15.balanceOf(BOB) * 15) / 100;
                uint256 maxSh15 = fx.fee15.convertToShares(fx.fee15.liveWithdrawable());
                if (bobSh15 > maxSh15) bobSh15 = maxSh15;

                if (bobSh0 > 0 && bobSh15 > 0) {
                    uint256 pricePreW = fx.vault.exchangePriceE18();
                    vm.prank(BOB);
                    redeemed0[1] += fx.vault.redeem(bobSh0, BOB, BOB, 1);
                    assertGe(fx.vault.exchangePriceE18(), pricePreW, "stress redeem monotonic price");

                    vm.prank(BOB);
                    redeemed15[1] += fx.fee15.redeem(bobSh15, BOB, BOB);
                    _assertVaultInvariants(fx);
                }

                // Verify partial linear recovery after half-window (3 hours)
                uint256 livePost = fx.vault.liveWithdrawable();
                vm.warp(block.timestamp + (EXPAND_DURATION_SECS / 2));
                uint256 liveMid = fx.vault.liveWithdrawable();
                assertGe(liveMid, livePost, "smoothing limit expands monotonically over time");

                // Finish remaining half-window before next epoch
                vm.warp(block.timestamp + (EXPAND_DURATION_SECS / 2));
            } else {
                // Normal epoch cadence: advance 1 full smoothing window (6h)
                vm.warp(block.timestamp + EXPAND_DURATION_SECS);
            }
        }

        // Assert 100% epoch-level probability invariants
        assertEq(monotonicChecks, 50, "all 50 yield steps strictly monotonic");
        assertEq(zeroFeeWinEpochs, 50, "0% fee dominated 15% fee in 50/50 epochs");
        assertGt(bankRunAttempts, 0, "stress bank-run bursts were exercised");
        assertEq(bankRunBlocked, bankRunAttempts, "100% of oversized bank-run drains blocked");
        assertEq(fx.vault.rebalanceEpoch(), 51, "1 genesis + 50 regime rebalances recorded");

        // Final orderly unwind of all 3 users & terminal verification
        uint256 totalPrincipal = 0;
        uint256 totalRedeemed0 = 0;
        uint256 totalRedeemed15 = 0;
        for (uint256 u = 0; u < 3; u++) {
            (uint256 rem0, uint256 rem15) = _redeemAllOrderly(fx, users[u]);
            redeemed0[u] += rem0;
            redeemed15[u] += rem15;
            totalPrincipal += principal[u];
            totalRedeemed0 += redeemed0[u];
            totalRedeemed15 += redeemed15[u];

            assertGt(redeemed0[u], principal[u], "every user redeems strictly > principal");
            assertGt(redeemed0[u], redeemed15[u], "every user strictly beats 15% curator vault");
        }

        assertEq(
            totalRedeemed0 + fx.vault.totalAssets(),
            totalPrincipal + fx.vault.cumulativeYieldAssets(),
            "exact 0-wei conservation across all 50 epochs"
        );
        assertGt(totalRedeemed0, totalRedeemed15, "aggregate 50-epoch payout beats 15% fee curator");
        assertEq(fx.vault.totalSupply(), 0, "zero shares left after full unwind");
        assertGt(fx.fee15.cumulativeFeeAssets(), 0, "15% benchmark actually extracted curator fees");
        _assertVaultInvariants(fx);
    }
}
