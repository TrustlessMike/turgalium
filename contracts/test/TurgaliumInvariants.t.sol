// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { TestBase } from "./TestBase.sol";
import {
    MockERC20,
    MockTokenMessengerV1,
    MockTokenMessengerV2,
    MockSwapAggregator,
    MockPermit2,
    RevertingReceiver
} from "./Mocks.sol";
import {
    TurgaliumFlashUnwind,
    IAaveV3FlashPool,
    IMorphoBlue,
    IERC20 as IFlashERC20
} from "../TurgaliumFlashUnwind.sol";
import { TurgaliumRouter, IPermit2 } from "../TurgaliumRouter.sol";
import { TurgaliumSweepDelegate } from "../TurgaliumSweepDelegate.sol";
import { TurgaliumDelegateRegistry } from "../TurgaliumDelegateRegistry.sol";
import { TurgaliumFeeVault } from "../TurgaliumFeeVault.sol";
import { TurgaliumAgentVault } from "../TurgaliumAgentVault.sol";

// =============================================================================
// Self-Contained Invariant Test Mocks
// =============================================================================

contract InvDummyContract {}

contract InvMockDebtToken {
    mapping(address => uint256) public balanceOf;

    function mint(address user, uint256 amount) external {
        balanceOf[user] += amount;
    }

    function burn(address user, uint256 amount) external {
        require(balanceOf[user] >= amount, "INSUFFICIENT_DEBT");
        balanceOf[user] -= amount;
    }
}

contract InvMockAToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= amount, "INSUFFICIENT_ALLOWANCE");
            allowance[from][msg.sender] = allowed - amount;
        }
        require(balanceOf[from] >= amount, "INSUFFICIENT_BALANCE");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function burn(address from, uint256 amount) external {
        require(balanceOf[from] >= amount, "INSUFFICIENT_ATOKEN");
        balanceOf[from] -= amount;
    }
}

contract InvMockAaveV3Pool {
    uint128 public immutable flashPremiumBps;
    mapping(address => address) public aTokens;
    mapping(address => address) public stableDebtTokens;
    mapping(address => address) public variableDebtTokens;
    bool public replayCallbackTwice;

    constructor(uint128 _premiumBps) {
        flashPremiumBps = _premiumBps;
    }

    function setReplayCallbackTwice(bool flag) external {
        replayCallbackTwice = flag;
    }

    function setReserve(address asset, address aToken, address sDebt, address vDebt) external {
        aTokens[asset] = aToken;
        stableDebtTokens[asset] = sDebt;
        variableDebtTokens[asset] = vDebt;
    }

    function getReserveData(address asset) external view returns (IAaveV3FlashPool.ReserveData memory data) {
        data.aTokenAddress = aTokens[asset];
        data.stableDebtTokenAddress = stableDebtTokens[asset];
        data.variableDebtTokenAddress = variableDebtTokens[asset];
    }

    function flashLoanSimple(
        address receiverAddress,
        address asset,
        uint256 amount,
        bytes calldata params,
        uint16
    ) external {
        uint256 premium = (amount * uint256(flashPremiumBps)) / 10_000;
        MockERC20(asset).mint(receiverAddress, amount);
        bool ok = TurgaliumFlashUnwind(receiverAddress).executeOperation(
            asset,
            amount,
            premium,
            msg.sender,
            params
        );
        require(ok, "CB_FALSE");
        if (replayCallbackTwice) {
            TurgaliumFlashUnwind(receiverAddress).executeOperation(
                asset,
                amount,
                premium,
                msg.sender,
                params
            );
        }
        require(
            MockERC20(asset).transferFrom(receiverAddress, address(this), amount + premium),
            "FLASH_REPAY_FAIL"
        );
    }

    function flashLoan(
        address receiverAddress,
        address[] calldata assets,
        uint256[] calldata amounts,
        uint256[] calldata,
        address,
        bytes calldata params,
        uint16
    ) external {
        uint256 n = assets.length;
        uint256[] memory premiums = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            premiums[i] = (amounts[i] * uint256(flashPremiumBps)) / 10_000;
            MockERC20(assets[i]).mint(receiverAddress, amounts[i]);
        }
        bool ok = TurgaliumFlashUnwind(receiverAddress).executeOperation(
            assets,
            amounts,
            premiums,
            msg.sender,
            params
        );
        require(ok, "MULTI_CB_FALSE");
        for (uint256 i = 0; i < n; i++) {
            require(
                MockERC20(assets[i]).transferFrom(receiverAddress, address(this), amounts[i] + premiums[i]),
                "MULTI_REPAY_FAIL"
            );
        }
    }

    function repay(address asset, uint256 amount, uint256 mode, address onBehalfOf) external returns (uint256) {
        address dTok = mode == 1 ? stableDebtTokens[asset] : variableDebtTokens[asset];
        uint256 owed = InvMockDebtToken(dTok).balanceOf(onBehalfOf);
        uint256 payAmt = amount > owed ? owed : amount;
        require(payAmt > 0, "NO_DEBT");
        require(MockERC20(asset).transferFrom(msg.sender, address(this), payAmt), "REPAY_PULL_FAIL");
        InvMockDebtToken(dTok).burn(onBehalfOf, payAmt);
        return payAmt;
    }

    function withdraw(address asset, uint256 amount, address to) external returns (uint256) {
        InvMockAToken aTok = InvMockAToken(aTokens[asset]);
        uint256 bal = aTok.balanceOf(msg.sender);
        uint256 wAmt = amount == type(uint256).max ? bal : amount;
        require(wAmt > 0 && wAmt <= bal, "BAD_WITHDRAW");
        aTok.burn(msg.sender, wAmt);
        MockERC20(asset).mint(to, wAmt);
        return wAmt;
    }
}

contract InvMockMorphoBlue {
    mapping(bytes32 => mapping(address => IMorphoBlue.Position)) public positions;

    function seedPosition(
        IMorphoBlue.MarketParams calldata mp,
        address user,
        uint128 borrowShares,
        uint128 collateral
    ) external {
        bytes32 id = keccak256(abi.encode(mp));
        positions[id][user] = IMorphoBlue.Position({
            supplyShares: 0,
            borrowShares: borrowShares,
            collateral: collateral
        });
    }

    function position(bytes32 id, address user) external view returns (IMorphoBlue.Position memory) {
        return positions[id][user];
    }

    function flashLoan(address token, uint256 assets, bytes calldata data) external {
        MockERC20(token).mint(msg.sender, assets);
        TurgaliumFlashUnwind(msg.sender).onMorphoFlashLoan(assets, data);
        require(MockERC20(token).transferFrom(msg.sender, address(this), assets), "MORPHO_REPAY_FAIL");
    }

    function repay(
        IMorphoBlue.MarketParams calldata mp,
        uint256 assets,
        uint256 shares,
        address onBehalf,
        bytes calldata
    ) external returns (uint256 assetsRepaid, uint256 sharesRepaid) {
        bytes32 id = keccak256(abi.encode(mp));
        IMorphoBlue.Position storage p = positions[id][onBehalf];
        if (shares > 0) {
            require(p.borrowShares >= shares, "OVER_REPAY");
            sharesRepaid = shares;
            assetsRepaid = shares;
            p.borrowShares -= uint128(shares);
        } else {
            assetsRepaid = assets;
            sharesRepaid = assets;
            p.borrowShares -= uint128(assets);
        }
        require(MockERC20(mp.loanToken).transferFrom(msg.sender, address(this), assetsRepaid), "REPAY_PULL_FAIL");
    }

    function withdrawCollateral(
        IMorphoBlue.MarketParams calldata mp,
        uint256 assets,
        address onBehalf,
        address receiver
    ) external {
        bytes32 id = keccak256(abi.encode(mp));
        IMorphoBlue.Position storage p = positions[id][onBehalf];
        require(p.collateral >= assets, "INSUFFICIENT_COLLATERAL");
        p.collateral -= uint128(assets);
        MockERC20(mp.collateralToken).mint(receiver, assets);
    }
}

contract InvMockSwapRouter {
    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut) external {
        require(MockERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn), "SWAP_IN_FAIL");
        MockERC20(tokenOut).mint(msg.sender, amountOut);
    }
}

// =============================================================================
// 1. Stateful Invariant Campaign: TurgaliumFlashUnwind
// =============================================================================

contract FlashUnwindHandler is TestBase {
    TurgaliumFlashUnwind public immutable unwind;
    InvMockAaveV3Pool public immutable aavePool;
    InvMockMorphoBlue public immutable morpho;
    InvMockSwapRouter public immutable swapRouter;
    MockERC20 public immutable usdc;
    MockERC20 public immutable weth;
    InvMockAToken public immutable aWeth;
    InvMockDebtToken public immutable vUsdc;

    address public immutable relayer;
    address public immutable user1;
    uint256 public immutable user1Pk;
    address public immutable user2;
    address public currentOwner;

    address[] public trackedTargets;
    address[] public trackedUsers;
    mapping(address => uint256) public ghostMinNonce;
    uint256 public ghostTotalUnwinds;
    uint256 public ghostTotalSurplusSettled;
    uint256 public ghostTotalGasReimbursed;
    uint256 public ghostTotalDebtOut;
    uint256 public ghostTotalDebtRepaidAndFee;

    constructor(
        TurgaliumFlashUnwind _unwind,
        InvMockAaveV3Pool _aavePool,
        InvMockMorphoBlue _morpho,
        InvMockSwapRouter _swapRouter,
        MockERC20 _usdc,
        MockERC20 _weth,
        InvMockAToken _aWeth,
        InvMockDebtToken _vUsdc,
        address _owner,
        address _relayer,
        uint256 _user1Pk,
        address _user2
    ) {
        unwind = _unwind;
        aavePool = _aavePool;
        morpho = _morpho;
        swapRouter = _swapRouter;
        usdc = _usdc;
        weth = _weth;
        aWeth = _aWeth;
        vUsdc = _vUsdc;
        currentOwner = _owner;
        relayer = _relayer;
        user1Pk = _user1Pk;
        user1 = vm.addr(_user1Pk);
        user2 = _user2;

        trackedTargets.push(address(_aavePool));
        trackedTargets.push(address(_morpho));
        trackedTargets.push(address(_swapRouter));
        trackedTargets.push(_relayer);
        trackedTargets.push(address(new InvDummyContract()));
        trackedTargets.push(address(new InvDummyContract()));
        trackedTargets.push(address(0));
        trackedTargets.push(address(_unwind));

        trackedUsers.push(user1);
        trackedUsers.push(user2);
    }

    function trackedTargetCount() external view returns (uint256) {
        return trackedTargets.length;
    }

    function trackedUserCount() external view returns (uint256) {
        return trackedUsers.length;
    }

    function act_setProtocolFlag(uint256 idx, uint8 flag, bool allowed) external {
        address target = trackedTargets[idx % trackedTargets.length];
        vm.prank(currentOwner);
        try unwind.setProtocolFlag(target, flag, allowed) {} catch {}
    }

    function act_setAllowedSwapRouter(uint256 idx, bool allowed) external {
        address target = trackedTargets[idx % trackedTargets.length];
        vm.prank(currentOwner);
        try unwind.setAllowedSwapRouter(target, allowed) {} catch {}
    }

    function act_setPaused(bool p) external {
        vm.prank(currentOwner);
        unwind.setPaused(p);
    }

    function act_cancelNonce(uint256 userIdx) external {
        address u = trackedUsers[userIdx % trackedUsers.length];
        uint256 beforeN = unwind.nonces(u);
        vm.prank(u);
        uint256 afterN = unwind.cancelNonce();
        assertEq(afterN, beforeN + 1, "cancelNonce must increment by 1");
        if (afterN > ghostMinNonce[u]) ghostMinNonce[u] = afterN;
    }

    function act_twoStepOwnership(uint256 seed, bool doAccept) external {
        address candidate = seed % 2 == 0 ? address(0xBEEF1) : address(0xBEEF2);
        vm.prank(currentOwner);
        unwind.transferOwnership(candidate);
        if (doAccept) {
            vm.prank(candidate);
            unwind.acceptOwnership();
            currentOwner = candidate;
        }
    }

    function act_executeDirectUnwind(uint96 rawDebt, uint96 rawSurplus) external {
        // Ensure canonical actors are enabled for execution path testing
        if (unwind.paused()) return;
        if (!unwind.allowedPools(address(aavePool)) || !unwind.allowedSwapRouters(address(swapRouter))) {
            return;
        }

        uint256 debtAmt = bound(rawDebt, 100e6, 50_000e6);
        uint256 surplusAmt = bound(rawSurplus, 1e6, 10_000e6);
        uint256 flashFee = (debtAmt * uint256(aavePool.flashPremiumBps())) / 10_000;
        uint256 swapOut = debtAmt + flashFee + surplusAmt;
        uint256 colAmt = 2 ether;

        vUsdc.mint(user2, debtAmt);
        aWeth.mint(user2, colAmt);
        vm.prank(user2);
        aWeth.approve(address(unwind), colAmt);

        TurgaliumFlashUnwind.CollateralPull[] memory cols = new TurgaliumFlashUnwind.CollateralPull[](1);
        cols[0] = TurgaliumFlashUnwind.CollateralPull({
            asset: address(weth),
            aTokenAmount: colAmt,
            minRemainingOut: 0.5 ether
        });

        TurgaliumFlashUnwind.SwapStep[] memory swaps = new TurgaliumFlashUnwind.SwapStep[](1);
        swaps[0] = TurgaliumFlashUnwind.SwapStep({
            router: address(swapRouter),
            tokenIn: address(weth),
            tokenOut: address(usdc),
            amountIn: 1.5 ether,
            minAmountOut: swapOut,
            callData: abi.encodeWithSelector(
                InvMockSwapRouter.swap.selector,
                address(weth),
                address(usdc),
                1.5 ether,
                swapOut
            )
        });

        TurgaliumFlashUnwind.UniversalUnwindParams memory p = TurgaliumFlashUnwind.UniversalUnwindParams({
            flashProviderKind: TurgaliumFlashUnwind.FlashProviderKind.AAVE_V3,
            flashProvider: address(aavePool),
            lendingKind: TurgaliumFlashUnwind.LendingProtocolKind.AAVE_V3,
            lendingMarket: address(aavePool),
            debtAsset: address(usdc),
            debtAmount: debtAmt,
            interestRateMode: 2,
            protocolData: "",
            collaterals: cols,
            swaps: swaps,
            permits: new TurgaliumFlashUnwind.PermitApproval[](0),
            recipient: user2,
            minDebtSurplus: surplusAmt,
            deadline: block.timestamp + 600
        });

        vm.prank(user2);
        (uint256 repaid, uint256 surplus) = unwind.unwindUniversal(p);
        assertEq(repaid, debtAmt, "repaid mismatch");
        assertEq(surplus, surplusAmt, "zero-fee surplus mismatch");

        ghostTotalUnwinds++;
        ghostTotalDebtOut += swapOut;
        ghostTotalDebtRepaidAndFee += repaid + flashFee;
        ghostTotalSurplusSettled += surplus;
    }

    function act_executeSponsoredUnwind(uint96 rawDebt, uint96 rawSurplus, uint96 rawGas) external {
        if (unwind.paused()) return;
        if (
            !unwind.allowedPools(address(aavePool)) ||
            !unwind.allowedSwapRouters(address(swapRouter)) ||
            !unwind.allowedRelayers(relayer)
        ) {
            return;
        }

        uint256 debtAmt = bound(rawDebt, 100e6, 50_000e6);
        uint256 surplusAmt = bound(rawSurplus, 20e6, 10_000e6);
        uint256 maxGas = bound(rawGas, 1e6, surplusAmt / 2);
        uint256 gasReimb = maxGas > 1 ? maxGas - 1 : maxGas;
        uint256 expectedNet = surplusAmt - gasReimb;
        uint256 flashFee = (debtAmt * uint256(aavePool.flashPremiumBps())) / 10_000;
        uint256 swapOut = debtAmt + flashFee + surplusAmt;
        uint256 colAmt = 2 ether;

        vUsdc.mint(user1, debtAmt);
        aWeth.mint(user1, colAmt);
        vm.prank(user1);
        aWeth.approve(address(unwind), colAmt);

        TurgaliumFlashUnwind.CollateralPull[] memory cols = new TurgaliumFlashUnwind.CollateralPull[](1);
        cols[0] = TurgaliumFlashUnwind.CollateralPull({
            asset: address(weth),
            aTokenAmount: colAmt,
            minRemainingOut: 0.5 ether
        });

        TurgaliumFlashUnwind.SwapStep[] memory swaps = new TurgaliumFlashUnwind.SwapStep[](1);
        swaps[0] = TurgaliumFlashUnwind.SwapStep({
            router: address(swapRouter),
            tokenIn: address(weth),
            tokenOut: address(usdc),
            amountIn: 1.5 ether,
            minAmountOut: swapOut,
            callData: abi.encodeWithSelector(
                InvMockSwapRouter.swap.selector,
                address(weth),
                address(usdc),
                1.5 ether,
                swapOut
            )
        });

        TurgaliumFlashUnwind.UniversalUnwindParams memory p = TurgaliumFlashUnwind.UniversalUnwindParams({
            flashProviderKind: TurgaliumFlashUnwind.FlashProviderKind.AAVE_V3,
            flashProvider: address(aavePool),
            lendingKind: TurgaliumFlashUnwind.LendingProtocolKind.AAVE_V3,
            lendingMarket: address(aavePool),
            debtAsset: address(usdc),
            debtAmount: debtAmt,
            interestRateMode: 2,
            protocolData: "",
            collaterals: cols,
            swaps: swaps,
            permits: new TurgaliumFlashUnwind.PermitApproval[](0),
            recipient: user1,
            minDebtSurplus: expectedNet,
            deadline: block.timestamp + 600
        });

        uint256 nonce = unwind.nonces(user1);
        bytes32 pHash = unwind.hashUniversalParams(p);
        bytes32 structHash = keccak256(
            abi.encode(
                unwind.SPONSORED_UNWIND_TYPEHASH(),
                user1,
                user1,
                pHash,
                maxGas,
                nonce,
                p.deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", unwind.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(user1Pk, digest);

        vm.prank(relayer);
        (uint256 repaid, uint256 netSurplus) = unwind.unwindUniversalSponsored(
            user1,
            p,
            maxGas,
            gasReimb,
            nonce,
            v,
            r,
            s
        );
        assertEq(repaid, debtAmt, "sponsored repaid mismatch");
        assertEq(netSurplus, expectedNet, "sponsored net surplus mismatch");
        assertEq(unwind.nonces(user1), nonce + 1, "sponsored nonce must increment");
        if (nonce + 1 > ghostMinNonce[user1]) ghostMinNonce[user1] = nonce + 1;

        ghostTotalUnwinds++;
        ghostTotalDebtOut += swapOut;
        ghostTotalDebtRepaidAndFee += repaid + flashFee;
        ghostTotalSurplusSettled += netSurplus;
        ghostTotalGasReimbursed += gasReimb;
    }
}

contract TurgaliumFlashUnwindInvariantTest is TestBase {
    TurgaliumFlashUnwind public unwind;
    FlashUnwindHandler public handler;
    InvMockAaveV3Pool public aavePool;
    InvMockMorphoBlue public morpho;
    InvMockSwapRouter public swapRouter;
    MockERC20 public usdc;
    MockERC20 public weth;
    InvMockAToken public aWeth;
    InvMockDebtToken public vUsdc;
    address public relayer = address(0x7001);
    address[] private _targets;

    function setUp() public {
        usdc = new MockERC20("USD Coin", "USDC", 6);
        weth = new MockERC20("Wrapped Ether", "WETH", 18);
        aWeth = new InvMockAToken();
        vUsdc = new InvMockDebtToken();
        aavePool = new InvMockAaveV3Pool(5); // 5 bps Aave flash premium
        aavePool.setReserve(address(weth), address(aWeth), address(0), address(0));
        aavePool.setReserve(address(usdc), address(0), address(0), address(vUsdc));
        morpho = new InvMockMorphoBlue();
        swapRouter = new InvMockSwapRouter();

        address[] memory pools = new address[](1);
        pools[0] = address(aavePool);
        address[] memory routers = new address[](1);
        routers[0] = address(swapRouter);

        address ownerAddr = address(0xA001);
        unwind = new TurgaliumFlashUnwind(ownerAddr, pools, routers);
        vm.startPrank(ownerAddr);
        unwind.setProtocolFlag(address(morpho), unwind.FLAG_MORPHO_BLUE(), true);
        unwind.setAllowedRelayer(relayer, true);
        vm.stopPrank();

        handler = new FlashUnwindHandler(
            unwind,
            aavePool,
            morpho,
            swapRouter,
            usdc,
            weth,
            aWeth,
            vUsdc,
            ownerAddr,
            relayer,
            0xA11CE,
            address(0xB0B)
        );
        _targets.push(address(handler));
    }

    function targetContracts() public view returns (address[] memory) {
        return _targets;
    }

    /// @notice INV-FU-1: protocolFlags and allowedSwapRouters are strictly disjoint for every address
    function invariant_StrictDisjointAllowlists() public view {
        uint256 len = handler.trackedTargetCount();
        for (uint256 i = 0; i < len; i++) {
            address t = handler.trackedTargets(i);
            bool hasFlag = unwind.protocolFlags(t) != 0;
            bool isRouter = unwind.allowedSwapRouters(t);
            assertFalse(hasFlag && isRouter, "DISJOINT VIOLATION: address has both protocolFlags and swapRouter");
        }
        assertEq(unwind.protocolFlags(address(0)), 0, "zero address flagged");
        assertEq(unwind.protocolFlags(address(unwind)), 0, "self flagged");
        assertFalse(unwind.allowedSwapRouters(address(0)), "zero address router");
        assertFalse(unwind.allowedSwapRouters(address(unwind)), "self router");
    }

    /// @notice INV-FU-2: Zero protocol fee (100% surplus conservation) & zero stranded dust
    function invariant_ZeroProtocolFeeAndZeroStrandedDust() public view {
        assertEq(usdc.balanceOf(address(unwind)), 0, "stranded USDC dust on FlashUnwind");
        assertEq(weth.balanceOf(address(unwind)), 0, "stranded WETH dust on FlashUnwind");
        assertEq(
            handler.ghostTotalDebtOut(),
            handler.ghostTotalDebtRepaidAndFee() +
                handler.ghostTotalSurplusSettled() +
                handler.ghostTotalGasReimbursed(),
            "100% surplus conservation broken"
        );
    }

    /// @notice INV-FU-3: Monotonic nonces & relayer NEVER receives collateral tokens
    function invariant_MonotonicNoncesAndZeroRelayerCollateral() public view {
        uint256 uLen = handler.trackedUserCount();
        for (uint256 i = 0; i < uLen; i++) {
            address u = handler.trackedUsers(i);
            assertGe(unwind.nonces(u), handler.ghostMinNonce(u), "nonce regressed");
        }
        assertEq(weth.balanceOf(relayer), 0, "relayer received collateral token");
        assertTrue(unwind.owner() != address(0), "owner became zero");
    }
}

// =============================================================================
// 2. Stateful Invariant Campaign: TurgaliumFeeVault
// =============================================================================

contract FeeVaultHandler is TestBase {
    TurgaliumFeeVault public immutable vault;
    MockERC20 public immutable usdc;
    address public immutable owner;
    address[] public payees;
    RevertingReceiver public immutable revertingPayee;

    uint256 public ghostTotalDepositedERC20;
    uint256 public ghostTotalDepositedNative;
    uint256 public ghostLastERC20Dust;
    uint256 public ghostLastNativeDust;

    constructor(TurgaliumFeeVault _vault, MockERC20 _usdc, address _owner) {
        vault = _vault;
        usdc = _usdc;
        owner = _owner;
        revertingPayee = new RevertingReceiver();

        payees.push(address(0xF001));
        payees.push(address(0xF002));
        payees.push(address(0xF003));
        payees.push(address(revertingPayee));
    }

    function payeeListCount() external view returns (uint256) {
        return payees.length;
    }

    function act_depositERC20(uint96 amt) external {
        uint256 amount = bound(amt, 1, 100_000e6);
        usdc.mint(address(vault), amount);
        ghostTotalDepositedERC20 += amount;
    }

    function act_depositNative(uint96 amt) external {
        uint256 amount = bound(amt, 1, 50 ether);
        vm.deal(address(this), amount);
        (bool ok, ) = address(vault).call{ value: amount }("");
        require(ok, "DEPOSIT_ETH_FAIL");
        ghostTotalDepositedNative += amount;
    }

    function act_distributeERC20() external {
        try vault.distributeERC20(address(usdc)) {
            uint256 bal = usdc.balanceOf(address(vault));
            uint256 esc = vault.totalEscrowedERC20(address(usdc));
            ghostLastERC20Dust = bal - esc;
        } catch {}
    }

    function act_distributeNative() external {
        try vault.distributeNative() {
            uint256 bal = address(vault).balance;
            uint256 esc = vault.totalEscrowedNative();
            ghostLastNativeDust = bal - esc;
        } catch {}
    }

    function act_toggleBlacklist(uint256 idx) external {
        address p = payees[idx % 3]; // standard EOA payees
        usdc.setBlacklisted(p, !usdc.blacklisted(p));
    }

    function act_claimERC20(uint256 idx) external {
        address p = payees[idx % payees.length];
        address redirect = address(0xC1A1); // unblacklisted claim target
        vm.prank(p);
        try vault.claimERC20(address(usdc), redirect) {} catch {}
    }

    function act_claimNative(uint256 idx) external {
        address p = payees[idx % payees.length];
        address payable redirect = payable(address(0xC1A2));
        vm.prank(p);
        try vault.claimNative(redirect) {} catch {}
    }

    function act_rotatePayees(uint16 s0, uint16 s1, uint16 s2) external {
        uint16 b0 = uint16(bound(s0, 1, 5000));
        uint16 b1 = uint16(bound(s1, 1, 3000));
        uint16 b2 = uint16(bound(s2, 1, 1998));
        uint16 b3 = uint16(10_000 - uint256(b0) - uint256(b1) - uint256(b2));

        TurgaliumFeeVault.Payee[] memory next = new TurgaliumFeeVault.Payee[](4);
        next[0] = TurgaliumFeeVault.Payee({ account: payees[0], shareBps: b0 });
        next[1] = TurgaliumFeeVault.Payee({ account: payees[1], shareBps: b1 });
        next[2] = TurgaliumFeeVault.Payee({ account: payees[2], shareBps: b2 });
        next[3] = TurgaliumFeeVault.Payee({ account: payees[3], shareBps: b3 });

        vm.prank(owner);
        vault.setPayees(next);
    }
}

contract TurgaliumFeeVaultInvariantTest is TestBase {
    TurgaliumFeeVault public vault;
    MockERC20 public usdc;
    FeeVaultHandler public handler;
    address[] private _targets;

    function setUp() public {
        usdc = new MockERC20("USD Coin", "USDC", 6);
        address ownerAddr = address(0xA002);
        vm.prank(ownerAddr);
        vault = new TurgaliumFeeVault(address(0xF001));
        handler = new FeeVaultHandler(vault, usdc, ownerAddr);

        // Configure 4 payees including a RevertingReceiver for native push-DoS testing
        handler.act_rotatePayees(4000, 3000, 2000);
        _targets.push(address(handler));
    }

    function targetContracts() public view returns (address[] memory) {
        return _targets;
    }

    /// @notice INV-FV-1: Exact ERC-20 conservation (pushed + claimed + escrowed + dust == totalDeposited)
    function invariant_ERC20ConservationAndEscrowIntegrity() public view {
        uint256 sumHoldings = usdc.balanceOf(address(vault)) + usdc.balanceOf(address(0xC1A1));
        uint256 sumPending = 0;
        uint256 len = handler.payeeListCount();
        for (uint256 i = 0; i < len; i++) {
            address p = handler.payees(i);
            sumHoldings += usdc.balanceOf(p);
            sumPending += vault.pendingERC20(address(usdc), p);
        }
        assertEq(sumHoldings, handler.ghostTotalDepositedERC20(), "ERC20 conservation violated");
        assertEq(sumPending, vault.totalEscrowedERC20(address(usdc)), "ERC20 escrow sum mismatch");
        assertGe(usdc.balanceOf(address(vault)), vault.totalEscrowedERC20(address(usdc)), "vault under-collateralized ERC20");
        assertTrue(handler.ghostLastERC20Dust() < vault.MAX_PAYEES(), "ERC20 dust exceeds payee count");
    }

    /// @notice INV-FV-2: Exact Native ETH conservation (pushed + claimed + escrowed + dust == totalDeposited)
    function invariant_NativeConservationAndEscrowIntegrity() public view {
        uint256 sumHoldings = address(vault).balance + address(0xC1A2).balance;
        uint256 sumPending = 0;
        uint256 len = handler.payeeListCount();
        for (uint256 i = 0; i < len; i++) {
            address p = handler.payees(i);
            sumHoldings += p.balance;
            sumPending += vault.pendingNative(p);
        }
        assertEq(sumHoldings, handler.ghostTotalDepositedNative(), "Native ETH conservation violated");
        assertEq(sumPending, vault.totalEscrowedNative(), "Native escrow sum mismatch");
        assertGe(address(vault).balance, vault.totalEscrowedNative(), "vault under-collateralized Native");
        assertTrue(handler.ghostLastNativeDust() < vault.MAX_PAYEES(), "Native dust exceeds payee count");
    }

    /// @notice INV-FV-3: Payee count in [1, 32] and shareBps sum strictly equals 10_000
    function invariant_PayeeBpsSumAndBounds() public view {
        uint256 count = vault.payeeCount();
        assertGe(count, 1, "zero payees");
        assertLe(count, vault.MAX_PAYEES(), "too many payees");
        uint256 sumBps = 0;
        for (uint256 i = 0; i < count; i++) {
            (address acct, uint16 bps) = vault.payees(i);
            assertTrue(acct != address(0), "zero payee address");
            assertGt(bps, 0, "zero shareBps");
            sumBps += bps;
        }
        assertEq(sumBps, vault.TOTAL_BPS(), "shareBps sum != 10_000");
        assertTrue(vault.owner() != address(0), "vault owner zero");
    }
}

// =============================================================================
// 3. Stateful Invariant Campaign: Registry + Router + AgentVault
// =============================================================================

contract GovernanceAndMandateHandler is TestBase {
    TurgaliumDelegateRegistry public immutable registry;
    TurgaliumRouter public immutable router;
    TurgaliumAgentVault public immutable agentVault;
    address public regOwner;
    address public routerOwner;
    address public vaultAdmin;
    address public immutable mandateOwner = address(0xD001);
    address public immutable agentKey = address(0xD002);

    address[] public contractCandidates;
    bytes32[] public mandateIds;
    mapping(bytes32 => bool) public ghostRevoked;
    mapping(bytes32 => bytes32) public ghostLockedRecipient;

    constructor(
        TurgaliumDelegateRegistry _registry,
        TurgaliumRouter _router,
        TurgaliumAgentVault _agentVault,
        address _owner
    ) {
        registry = _registry;
        router = _router;
        agentVault = _agentVault;
        regOwner = _owner;
        routerOwner = _owner;
        vaultAdmin = _owner;

        for (uint256 i = 0; i < 5; i++) {
            contractCandidates.push(address(new InvDummyContract()));
        }
        contractCandidates.push(address(_agentVault));
    }

    function candidateCount() external view returns (uint256) {
        return contractCandidates.length;
    }

    function mandateCount() external view returns (uint256) {
        return mandateIds.length;
    }

    function act_registrySetSwapRouter(uint256 idx, bool allowed) external {
        address t = contractCandidates[idx % contractCandidates.length];
        vm.prank(regOwner);
        try registry.setAllowedSwapRouter(t, allowed) {} catch {}
    }

    function act_registrySetDefi(uint256 idx, bool allowed) external {
        address t = contractCandidates[idx % contractCandidates.length];
        vm.prank(regOwner);
        try registry.setAllowedDefiProtocol(t, allowed) {} catch {}
    }

    function act_registrySetDelegateImpl(uint256 idx, bool allowed) external {
        address t = contractCandidates[idx % contractCandidates.length];
        vm.prank(regOwner);
        try registry.setAllowedDelegateImplementation(t, allowed) {} catch {}
    }

    function act_registrySetAgentVault(uint256 idx, bool allowed) external {
        address t = contractCandidates[idx % contractCandidates.length];
        vm.prank(regOwner);
        try registry.setAllowedAgentVault(t, allowed) {} catch {}
    }

    function act_registryTogglePause() external {
        bool currentlyPaused = registry.paused();
        vm.prank(regOwner);
        if (currentlyPaused) registry.unpause();
        else registry.pause();
    }

    function act_routerSetAggregator(uint256 idx, bool allowed) external {
        address t = contractCandidates[idx % contractCandidates.length];
        vm.prank(routerOwner);
        try router.setAllowedSwapAggregator(t, allowed) {} catch {}
    }

    function act_routerSetDefi(uint256 idx, bool allowed) external {
        address t = contractCandidates[idx % contractCandidates.length];
        vm.prank(routerOwner);
        try router.setAllowedDefiProtocol(t, allowed) {} catch {}
    }

    function act_routerSetAgentVault(uint256 idx, bool allowed) external {
        address t = contractCandidates[idx % contractCandidates.length];
        vm.prank(routerOwner);
        try router.setAllowedAgentVault(t, allowed) {} catch {}
    }

    function act_routerSetFee(uint16 rawBps) external {
        vm.prank(routerOwner);
        try router.setFeeParams(address(0xFEE1), rawBps) {} catch {}
    }

    function act_grantMandate(
        uint64 maxPerTx,
        uint64 dailyCap,
        uint32 dur,
        uint16 maxFee,
        uint16 minNet,
        uint8 mask
    ) external {
        if (mandateIds.length >= 16) return;
        uint256 perTx = bound(maxPerTx, 1e6, 5_000e6);
        uint256 cap = bound(dailyCap, perTx, 25_000e6);
        uint64 duration = uint64(bound(dur, 60, 30 days));
        uint16 fee = uint16(bound(maxFee, 0, 1000));
        uint16 net = uint16(bound(minNet, 5000, 9999));
        uint8 actMask = uint8(bound(mask, 1, 15));
        bytes32 recipient = keccak256(abi.encode("SOL_ATA", mandateIds.length, perTx));

        vm.prank(mandateOwner);
        bytes32 id = agentVault.grantMandate(agentKey, recipient, perTx, cap, duration, fee, net, actMask);
        mandateIds.push(id);
        ghostLockedRecipient[id] = recipient;
    }

    function act_revokeMandate(uint256 idx) external {
        if (mandateIds.length == 0) return;
        bytes32 id = mandateIds[idx % mandateIds.length];
        vm.prank(mandateOwner);
        agentVault.revokeMandate(id);
        ghostRevoked[id] = true;
    }

    function act_authorizeAction(uint256 idx, uint64 rawGross, uint16 feeBps, uint8 bitIdx) external {
        if (mandateIds.length == 0) return;
        bytes32 id = mandateIds[idx % mandateIds.length];
        TurgaliumAgentVault.AgentMandate memory m = agentVault.getMandate(id);
        uint256 gross = bound(rawGross, 1e6, m.maxPerTxUsd6 + 100e6);
        uint256 netOut = gross >= 10 ? (gross * 99) / 100 : gross;
        uint8 actionBit = uint8(1 << (bitIdx % 4));

        vm.prank(address(router));
        try
            agentVault.authorizeAgentAction(
                id,
                agentKey,
                actionBit,
                m.lockedSolanaRecipient,
                gross,
                netOut,
                feeBps,
                keccak256(abi.encode(id, gross, block.timestamp))
            )
        {} catch {}
    }

    function act_warpTime(uint32 delta) external {
        uint256 dt = bound(delta, 1, 2 days);
        vm.warp(block.timestamp + dt);
    }
}

contract TurgaliumGovernanceAndMandateInvariantTest is TestBase {
    TurgaliumDelegateRegistry public registry;
    TurgaliumRouter public router;
    TurgaliumAgentVault public agentVault;
    GovernanceAndMandateHandler public handler;
    address[] private _targets;

    function setUp() public {
        address ownerAddr = address(0xA003);
        MockERC20 usdc = new MockERC20("USDC", "USDC", 6);
        MockTokenMessengerV2 messenger = new MockTokenMessengerV2();

        vm.startPrank(ownerAddr);
        registry = new TurgaliumDelegateRegistry(ownerAddr);
        router = new TurgaliumRouter(address(usdc), address(messenger), 2, address(0xFEE1), 0);
        agentVault = new TurgaliumAgentVault(address(router));
        vm.stopPrank();

        handler = new GovernanceAndMandateHandler(registry, router, agentVault, ownerAddr);
        _targets.push(address(handler));
    }

    function targetContracts() public view returns (address[] memory) {
        return _targets;
    }

    /// @notice INV-REG-1 & INV-REG-2: Strict disjointness + fail-closed pause across all 12 registry views
    function invariant_RegistryStrictDisjointnessAndFailClosedPause() public view {
        uint256 n = handler.candidateCount();
        bool isPaused = registry.paused();
        for (uint256 i = 0; i < n; i++) {
            address c = handler.contractCandidates(i);
            bool isRouter = registry.allowedSwapRouters(c);
            bool isDefi = registry.allowedDefiProtocols(c);
            bool isVault = registry.allowedAgentVaults(c);
            bool isImpl = registry.allowedDelegateImplementations(c);

            assertFalse(isRouter && (isDefi || isVault || isImpl), "REGISTRY DISJOINTNESS VIOLATED");

            if (isPaused) {
                assertFalse(registry.isAllowedFeeRecipient(c), "pause leaked isAllowedFeeRecipient");
                assertFalse(registry.isAllowedRelayer(c), "pause leaked isAllowedRelayer");
                assertFalse(registry.isAllowedSwapRouter(c), "pause leaked isAllowedSwapRouter");
                assertFalse(registry.isAllowedDefiProtocol(c), "pause leaked isAllowedDefiProtocol");
                assertFalse(registry.isAllowedDelegateImplementation(c), "pause leaked isAllowedDelegateImplementation");
                assertFalse(registry.isAllowedAgentVault(c), "pause leaked isAllowedAgentVault");
                assertFalse(registry.isApprovedRelayer(c), "pause leaked isApprovedRelayer");
                assertFalse(registry.isApprovedRouter(c), "pause leaked isApprovedRouter");
                assertFalse(registry.isApprovedFeeRecipient(c), "pause leaked isApprovedFeeRecipient");
                assertFalse(registry.isApprovedDefiProtocol(c), "pause leaked isApprovedDefiProtocol");
                assertFalse(registry.isApprovedDelegateImplementation(c), "pause leaked isApprovedDelegateImplementation");
                assertFalse(registry.isApprovedAgentVault(c), "pause leaked isApprovedAgentVault");
            }
        }
    }

    /// @notice INV-RTR-1 & INV-RTR-2: Router disjoint allowlists and hard [0, 1000] feeBps bounds
    function invariant_RouterDisjointnessAndFeeBounds() public view {
        assertLe(router.feeBps(), router.MAX_FEE_BPS(), "router feeBps > 1000");
        uint256 n = handler.candidateCount();
        for (uint256 i = 0; i < n; i++) {
            address c = handler.contractCandidates(i);
            bool isAgg = router.allowedSwapAggregators(c);
            bool isDefi = router.allowedDefiProtocols(c);
            bool isVault = router.allowedAgentVaults(c);
            assertFalse(isAgg && (isDefi || isVault), "ROUTER DISJOINTNESS VIOLATED");
        }
    }

    /// @notice INV-AV-1..4: Mandate revocation monotonicity, cap enforcement, locked recipient immutability
    function invariant_AgentVaultMandateMonotonicityAndCaps() public view {
        uint256 count = handler.mandateCount();
        for (uint256 i = 0; i < count; i++) {
            bytes32 id = handler.mandateIds(i);
            TurgaliumAgentVault.AgentMandate memory m = agentVault.getMandate(id);
            if (handler.ghostRevoked(id)) {
                assertFalse(m.active, "REVOCATION MONOTONICITY VIOLATED: revoked mandate became active");
            }
            assertEq(m.lockedSolanaRecipient, handler.ghostLockedRecipient(id), "lockedSolanaRecipient mutated");
            assertLe(m.spentTodayUsd6, m.dailyCapUsd6, "spentTodayUsd6 exceeded dailyCapUsd6");
            assertLe(m.maxPerTxUsd6, m.dailyCapUsd6, "maxPerTxUsd6 > dailyCapUsd6");
            assertLe(m.maxFeeBps, agentVault.HARD_MAX_FEE_BPS(), "maxFeeBps > 1000");
            assertLe(m.minNetOutBps, 10_000, "minNetOutBps > 10_000");
        }
    }
}

// =============================================================================
// 4. High-Run Fuzz Proofs + Executable Minimal Counterexample Reproducers
// =============================================================================

contract TurgaliumFormalProofsTest is TestBase {
    uint256 private constant SECP256K1_N =
        0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    uint256 private constant SECP256K1_HALF_N =
        0x7FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF5D576E7357A4501DDFE92F46681B20A0;

    MockERC20 public usdc;
    MockERC20 public weth;
    MockERC20 public dai;
    InvMockAToken public aWeth;
    InvMockDebtToken public vUsdc;
    InvMockDebtToken public sUsdc;
    InvMockAaveV3Pool public aavePool;
    InvMockMorphoBlue public morpho;
    InvMockSwapRouter public swapRouter;
    TurgaliumFlashUnwind public flashUnwind;

    address public owner = address(0x1001);
    address public relayer = address(0x2002);
    uint256 public userPk = 0xBEEF01;
    address public user;

    function setUp() public {
        user = vm.addr(userPk);
        usdc = new MockERC20("USD Coin", "USDC", 6);
        weth = new MockERC20("Wrapped Ether", "WETH", 18);
        dai = new MockERC20("Dai", "DAI", 18);
        aWeth = new InvMockAToken();
        vUsdc = new InvMockDebtToken();
        sUsdc = new InvMockDebtToken();
        aavePool = new InvMockAaveV3Pool(5);
        aavePool.setReserve(address(weth), address(aWeth), address(0), address(0));
        aavePool.setReserve(address(usdc), address(0), address(sUsdc), address(vUsdc));
        morpho = new InvMockMorphoBlue();
        swapRouter = new InvMockSwapRouter();

        address[] memory pools = new address[](1);
        pools[0] = address(aavePool);
        address[] memory routers = new address[](1);
        routers[0] = address(swapRouter);

        flashUnwind = new TurgaliumFlashUnwind(owner, pools, routers);
        vm.startPrank(owner);
        flashUnwind.setProtocolFlag(address(morpho), flashUnwind.FLAG_MORPHO_BLUE(), true);
        flashUnwind.setAllowedRelayer(relayer, true);
        vm.stopPrank();
    }

    // -------------------------------------------------------------------------
    // Fuzz Proof A: EIP-2 Low-s Uniqueness (High-s Malleated Signature Rejected)
    // -------------------------------------------------------------------------
    function testFuzz_Eip2HighSSignatureRejected(uint96 rawDebt, uint96 rawMaxGas) public {
        uint256 debtAmt = bound(rawDebt, 100e6, 10_000e6);
        uint256 maxGas = bound(rawMaxGas, 1e6, 50e6);

        TurgaliumFlashUnwind.CollateralPull[] memory cols = new TurgaliumFlashUnwind.CollateralPull[](1);
        cols[0] = TurgaliumFlashUnwind.CollateralPull(address(weth), 1 ether, 0);

        TurgaliumFlashUnwind.UniversalUnwindParams memory p = TurgaliumFlashUnwind.UniversalUnwindParams({
            flashProviderKind: TurgaliumFlashUnwind.FlashProviderKind.AAVE_V3,
            flashProvider: address(aavePool),
            lendingKind: TurgaliumFlashUnwind.LendingProtocolKind.AAVE_V3,
            lendingMarket: address(aavePool),
            debtAsset: address(usdc),
            debtAmount: debtAmt,
            interestRateMode: 2,
            protocolData: "",
            collaterals: cols,
            swaps: new TurgaliumFlashUnwind.SwapStep[](0),
            permits: new TurgaliumFlashUnwind.PermitApproval[](0),
            recipient: user,
            minDebtSurplus: 0,
            deadline: block.timestamp + 300
        });

        uint256 nonce = flashUnwind.nonces(user);
        bytes32 structHash = keccak256(
            abi.encode(
                flashUnwind.SPONSORED_UNWIND_TYPEHASH(),
                user,
                user,
                flashUnwind.hashUniversalParams(p),
                maxGas,
                nonce,
                p.deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", flashUnwind.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(userPk, digest);

        // Malleate (v, r, s) -> (vFlipped, r, SECP256K1_N - s) which has s' > SECP256K1_HALF_N
        uint256 sHigh = SECP256K1_N - uint256(s);
        assertGt(sHigh, SECP256K1_HALF_N, "malleated s must be high-s");
        uint8 vFlipped = v == 27 ? 28 : 27;

        vm.prank(relayer);
        vm.expectRevert(TurgaliumFlashUnwind.Unauthorized.selector);
        flashUnwind.unwindUniversalSponsored(user, p, maxGas, 0, nonce, vFlipped, r, bytes32(sHigh));
    }

    // -------------------------------------------------------------------------
    // Fuzz Proof B: Flash Callback Single-Use & Exact Caller Binding
    // -------------------------------------------------------------------------
    function testFuzz_CallbackSingleUseAndCallerBinding(address rogueCaller, uint96 amount) public {
        if (rogueCaller == address(0)) rogueCaller = address(0xBAD1);
        uint256 amt = bound(amount, 1, 1_000_000e6);

        // 1. Direct unsolicited callbacks MUST ALWAYS revert
        vm.prank(rogueCaller);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.CallbackRejected.selector, rogueCaller));
        flashUnwind.executeOperation(address(usdc), amt, 0, address(flashUnwind), "");

        vm.prank(rogueCaller);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.CallbackRejected.selector, rogueCaller));
        flashUnwind.onMorphoFlashLoan(amt, "");

        address[] memory toks = new address[](1);
        toks[0] = address(usdc);
        uint256[] memory amts = new uint256[](1);
        amts[0] = amt;
        uint256[] memory fees = new uint256[](1);
        vm.prank(rogueCaller);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.CallbackRejected.selector, rogueCaller));
        flashUnwind.receiveFlashLoan(toks, amts, fees, "");

        // 2. Same-tx callback replay by the active flash lender MUST revert (single-use hash cleared)
        uint256 debtAmt = 500e6;
        uint256 flashFee = (debtAmt * uint256(aavePool.flashPremiumBps())) / 10_000;
        vUsdc.mint(user, debtAmt);
        aWeth.mint(user, 2 ether);
        vm.prank(user);
        aWeth.approve(address(flashUnwind), 2 ether);

        TurgaliumFlashUnwind.CollateralPull[] memory cols = new TurgaliumFlashUnwind.CollateralPull[](1);
        cols[0] = TurgaliumFlashUnwind.CollateralPull(address(weth), 2 ether, 0);
        TurgaliumFlashUnwind.SwapStep[] memory swaps = new TurgaliumFlashUnwind.SwapStep[](1);
        swaps[0] = TurgaliumFlashUnwind.SwapStep({
            router: address(swapRouter),
            tokenIn: address(weth),
            tokenOut: address(usdc),
            amountIn: 1 ether,
            minAmountOut: debtAmt + flashFee,
            callData: abi.encodeWithSelector(
                InvMockSwapRouter.swap.selector,
                address(weth),
                address(usdc),
                1 ether,
                debtAmt + flashFee
            )
        });
        TurgaliumFlashUnwind.UniversalUnwindParams memory p = TurgaliumFlashUnwind.UniversalUnwindParams({
            flashProviderKind: TurgaliumFlashUnwind.FlashProviderKind.AAVE_V3,
            flashProvider: address(aavePool),
            lendingKind: TurgaliumFlashUnwind.LendingProtocolKind.AAVE_V3,
            lendingMarket: address(aavePool),
            debtAsset: address(usdc),
            debtAmount: debtAmt,
            interestRateMode: 2,
            protocolData: "",
            collaterals: cols,
            swaps: swaps,
            permits: new TurgaliumFlashUnwind.PermitApproval[](0),
            recipient: user,
            minDebtSurplus: 0,
            deadline: block.timestamp + 300
        });

        aavePool.setReplayCallbackTwice(true);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.CallbackRejected.selector, address(aavePool)));
        flashUnwind.unwindUniversal(p);
        aavePool.setReplayCallbackTwice(false);
    }

    // -------------------------------------------------------------------------
    // Fuzz Proof C: FeeVault Exact Split Conservation & Dust < payeeCount
    // -------------------------------------------------------------------------
    function testFuzz_FeeVaultProportionalSplitConservation(
        uint96 depositAmt,
        uint16 b0,
        uint16 b1,
        uint16 b2
    ) public {
        uint256 amount = bound(depositAmt, 10_000, 1_000_000e6);
        uint16 s0 = uint16(bound(b0, 1, 5000));
        uint16 s1 = uint16(bound(b1, 1, 3000));
        uint16 s2 = uint16(bound(b2, 1, 1998));
        uint16 s3 = uint16(10_000 - uint256(s0) - uint256(s1) - uint256(s2));

        TurgaliumFeeVault fv = new TurgaliumFeeVault(address(0xE001));
        TurgaliumFeeVault.Payee[] memory ps = new TurgaliumFeeVault.Payee[](4);
        ps[0] = TurgaliumFeeVault.Payee(address(0xE001), s0);
        ps[1] = TurgaliumFeeVault.Payee(address(0xE002), s1);
        ps[2] = TurgaliumFeeVault.Payee(address(0xE003), s2);
        ps[3] = TurgaliumFeeVault.Payee(address(0xE004), s3);
        fv.setPayees(ps);

        usdc.mint(address(fv), amount);
        fv.distributeERC20(address(usdc));

        uint256 sumPaid = usdc.balanceOf(address(0xE001)) +
            usdc.balanceOf(address(0xE002)) +
            usdc.balanceOf(address(0xE003)) +
            usdc.balanceOf(address(0xE004));
        uint256 dust = usdc.balanceOf(address(fv));
        assertEq(sumPaid + dust, amount, "sum(shares) + dust != totalReceived");
        assertTrue(dust < 4, "dust >= payeeCount");
        assertEq(fv.totalDistributedERC20(address(usdc)), sumPaid, "totalDistributed mismatch");
    }

    // -------------------------------------------------------------------------
    // Fuzz Proof D: AgentVault Strict Single-Bit Action Validation
    // -------------------------------------------------------------------------
    function testFuzz_AgentVaultRejectsInvalidActionBits(uint8 actionBit) public {
        bool isValidSingleBit = (actionBit == 1 || actionBit == 2 || actionBit == 4 || actionBit == 8);
        if (isValidSingleBit) return;

        TurgaliumAgentVault av = new TurgaliumAgentVault(address(this));
        bytes32 rec = bytes32(uint256(0x1234));
        bytes32 mid = av.grantMandate(address(0xA1), rec, 1000e6, 5000e6, 3600, 100, 9000, 0x0F);

        vm.expectRevert(abi.encodeWithSelector(TurgaliumAgentVault.InvalidActionBit.selector, actionBit));
        av.authorizeAgentAction(mid, address(0xA1), actionBit, rec, 100e6, 99e6, 0, bytes32(uint256(1)));
    }

    // -------------------------------------------------------------------------
    // Fuzz Proof E: Sponsored Gas Reimbursement & MinSurplus Guard Enforcement
    // -------------------------------------------------------------------------
    function testFuzz_SponsoredGasReimbursementBounds(uint96 rawMaxGas, uint96 rawExcess) public {
        uint256 maxGas = bound(rawMaxGas, 0, 1000e6);
        uint256 excess = bound(rawExcess, 1, 1000e6);
        uint256 gasReimb = maxGas + excess;

        TurgaliumFlashUnwind.CollateralPull[] memory cols = new TurgaliumFlashUnwind.CollateralPull[](1);
        cols[0] = TurgaliumFlashUnwind.CollateralPull(address(weth), 1 ether, 0);
        TurgaliumFlashUnwind.UniversalUnwindParams memory p = TurgaliumFlashUnwind.UniversalUnwindParams({
            flashProviderKind: TurgaliumFlashUnwind.FlashProviderKind.AAVE_V3,
            flashProvider: address(aavePool),
            lendingKind: TurgaliumFlashUnwind.LendingProtocolKind.AAVE_V3,
            lendingMarket: address(aavePool),
            debtAsset: address(usdc),
            debtAmount: 100e6,
            interestRateMode: 2,
            protocolData: "",
            collaterals: cols,
            swaps: new TurgaliumFlashUnwind.SwapStep[](0),
            permits: new TurgaliumFlashUnwind.PermitApproval[](0),
            recipient: user,
            minDebtSurplus: 0,
            deadline: block.timestamp + 300
        });

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.InvalidInput.selector, uint8(9)));
        flashUnwind.unwindUniversalSponsored(user, p, maxGas, gasReimb, 0, 27, bytes32(uint256(1)), bytes32(uint256(1)));
    }

    // -------------------------------------------------------------------------
    // Fuzz Proof F: On-Chain Relayer Break-Even Inequality on TurgaliumSweepDelegate
    //               protocolFee + gasReimb >= ceil(1.5 * gasReimb)
    //               <=> 0% fee + gasReimb > 0 ALWAYS reverts RelayerBreakEvenNotMet
    // -------------------------------------------------------------------------
    function testFuzz_SweepDelegateZeroFeeReimbursedAlwaysRevertsBreakEven(
        uint96 rawDirectUsdc,
        uint96 rawGasReimb
    ) public {
        uint256 directUsdc = bound(rawDirectUsdc, 10e6, 100_000e6);
        uint256 gasReimb = bound(rawGasReimb, 1, directUsdc / 2);

        TurgaliumDelegateRegistry reg = new TurgaliumDelegateRegistry(owner);
        MockTokenMessengerV2 messenger = new MockTokenMessengerV2();
        TurgaliumSweepDelegate impl = new TurgaliumSweepDelegate(
            address(usdc),
            address(messenger),
            address(0xFEE1),
            2,
            address(reg),
            0
        );
        vm.startPrank(owner);
        reg.setAllowedRelayer(relayer, true);
        vm.stopPrank();

        // Simulate EIP-7702 EOA delegation by etching delegate runtime bytecode onto `user`
        vm.etch(user, address(impl).code);
        usdc.mint(user, directUsdc);

        TurgaliumSweepDelegate.SweepIntent memory intent = TurgaliumSweepDelegate.SweepIntent({
            solanaRecipient: bytes32(uint256(0x501A)),
            usdc: address(usdc),
            cctpMessenger: address(messenger),
            feeRecipient: address(0xFEE1),
            feeBps: 0, // 0% protocol fee
            directUsdcAmount: directUsdc,
            minNetUsdcOut: 1,
            maxGasReimbursementUsdc: gasReimb,
            nonce: 1,
            deadline: block.timestamp + 300,
            defiExits: new TurgaliumSweepDelegate.DefiExit[](0),
            swaps: new TurgaliumSweepDelegate.TokenSwap[](0),
            burns: new TurgaliumSweepDelegate.DeadBurn[](0),
            revokes: new TurgaliumSweepDelegate.ApprovalRevoke[](0)
        });

        bytes32 digest = TurgaliumSweepDelegate(payable(user)).hashIntent(intent);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(userPk, digest);

        uint256 expectedCoverage = (gasReimb * 3 + 1) / 2;
        vm.prank(relayer);
        vm.expectRevert(
            abi.encodeWithSelector(
                TurgaliumSweepDelegate.RelayerBreakEvenNotMet.selector,
                gasReimb,
                expectedCoverage
            )
        );
        TurgaliumSweepDelegate(payable(user)).executeSponsoredSweep(intent, gasReimb, v, r, s);
    }

    // =========================================================================
    // FIXED COUNTEREXAMPLE REGRESSION PROOFS (CE-01, CE-02) & SPEC NOTE (CE-03)
    // =========================================================================

    /// @notice FIXED CE-01 (HIGH):
    ///   TurgaliumFlashUnwind._executeUniversalCore (MORPHO_BLUE) now enforces
    ///   `mp.collateralToken != address(0) && ctx.collaterals.length == 1 && ctx.collaterals[0].asset == mp.collateralToken`.
    ///   Both mismatched `collaterals[0].asset != mp.collateralToken` AND multi-collateral arrays
    ///   revert with `InvalidInput(4)`, preventing permanently stranded collateral dust.
    function test_Fixed_CE01_FlashUnwind_MorphoRejectsMismatchedAndMultiCollateral() public {
        IMorphoBlue.MarketParams memory mp = IMorphoBlue.MarketParams({
            loanToken: address(usdc),
            collateralToken: address(weth),
            oracle: address(0x1111),
            irm: address(0x2222),
            lltv: 860000000000000000
        });
        // User has 1000 USDC debt and 2 WETH collateral on Morpho Blue
        morpho.seedPosition(mp, user, 1000e6, 2 ether);

        // (A) Mismatched collaterals[0].asset = DAI (instead of mp.collateralToken = WETH) must revert InvalidInput(4)
        TurgaliumFlashUnwind.CollateralPull[] memory mismatchedCols = new TurgaliumFlashUnwind.CollateralPull[](1);
        mismatchedCols[0] = TurgaliumFlashUnwind.CollateralPull({
            asset: address(dai), // MISMATCH: mp.collateralToken is WETH!
            aTokenAmount: 2 ether,
            minRemainingOut: 0
        });

        TurgaliumFlashUnwind.SwapStep[] memory swaps = new TurgaliumFlashUnwind.SwapStep[](1);
        swaps[0] = TurgaliumFlashUnwind.SwapStep({
            router: address(swapRouter),
            tokenIn: address(weth),
            tokenOut: address(usdc),
            amountIn: 1 ether,
            minAmountOut: 1000e6,
            callData: abi.encodeWithSelector(
                InvMockSwapRouter.swap.selector,
                address(weth),
                address(usdc),
                1 ether,
                1000e6
            )
        });

        TurgaliumFlashUnwind.UniversalUnwindParams memory p = TurgaliumFlashUnwind.UniversalUnwindParams({
            flashProviderKind: TurgaliumFlashUnwind.FlashProviderKind.MORPHO_BLUE,
            flashProvider: address(morpho),
            lendingKind: TurgaliumFlashUnwind.LendingProtocolKind.MORPHO_BLUE,
            lendingMarket: address(morpho),
            debtAsset: address(usdc),
            debtAmount: 1000e6,
            interestRateMode: 0,
            protocolData: abi.encode(mp, true),
            collaterals: mismatchedCols,
            swaps: swaps,
            permits: new TurgaliumFlashUnwind.PermitApproval[](0),
            recipient: user,
            minDebtSurplus: 0,
            deadline: block.timestamp + 300
        });

        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.InvalidInput.selector, 4));
        flashUnwind.unwindUniversal(p);

        // (B) Multi-collateral array (length != 1) for Morpho Blue must also revert InvalidInput(4)
        TurgaliumFlashUnwind.CollateralPull[] memory multiCols = new TurgaliumFlashUnwind.CollateralPull[](2);
        multiCols[0] = TurgaliumFlashUnwind.CollateralPull({
            asset: address(weth),
            aTokenAmount: 1 ether,
            minRemainingOut: 0
        });
        multiCols[1] = TurgaliumFlashUnwind.CollateralPull({
            asset: address(dai),
            aTokenAmount: 1 ether,
            minRemainingOut: 0
        });
        p.collaterals = multiCols;

        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.InvalidInput.selector, 4));
        flashUnwind.unwindUniversal(p);

        // Zero collateral stranded inside TurgaliumFlashUnwind
        assertEq(weth.balanceOf(address(flashUnwind)), 0, "zero stranded WETH in FlashUnwind");
    }

    /// @notice FIXED CE-02 (MEDIUM):
    ///   TurgaliumFlashUnwind.unwindMulti now rejects duplicate `debtAssets` with `InvalidInput(2)`
    ///   before initiating the Aave V3 flash loan, preventing duplicate-asset `_forceApprove` overwrite.
    function test_Fixed_CE02_FlashUnwind_MultiRejectsDuplicateDebtAssets() public {
        uint256 stableDebt = 600e6;
        uint256 varDebt = 400e6;
        sUsdc.mint(user, stableDebt);
        vUsdc.mint(user, varDebt);
        aWeth.mint(user, 2 ether);
        vm.prank(user);
        aWeth.approve(address(flashUnwind), 2 ether);

        address[] memory debtAssets = new address[](2);
        debtAssets[0] = address(usdc);
        debtAssets[1] = address(usdc); // Duplicate debtAsset: must be rejected

        uint256[] memory debtAmounts = new uint256[](2);
        debtAmounts[0] = stableDebt;
        debtAmounts[1] = varDebt;

        uint256[] memory modes = new uint256[](2);
        modes[0] = 1; // Stable
        modes[1] = 2; // Variable

        uint256[] memory minSurpluses = new uint256[](2);
        minSurpluses[0] = 0;
        minSurpluses[1] = 0;

        TurgaliumFlashUnwind.CollateralPull[] memory cols = new TurgaliumFlashUnwind.CollateralPull[](1);
        cols[0] = TurgaliumFlashUnwind.CollateralPull(address(weth), 2 ether, 0);

        TurgaliumFlashUnwind.SwapStep[] memory swaps = new TurgaliumFlashUnwind.SwapStep[](1);
        swaps[0] = TurgaliumFlashUnwind.SwapStep({
            router: address(swapRouter),
            tokenIn: address(weth),
            tokenOut: address(usdc),
            amountIn: 2 ether,
            minAmountOut: 2000e6,
            callData: abi.encodeWithSelector(
                InvMockSwapRouter.swap.selector,
                address(weth),
                address(usdc),
                2 ether,
                2000e6
            )
        });

        TurgaliumFlashUnwind.MultiUnwindParams memory mp = TurgaliumFlashUnwind.MultiUnwindParams({
            debtAssets: debtAssets,
            debtAmounts: debtAmounts,
            interestRateModes: modes,
            collaterals: cols,
            swaps: swaps,
            permits: new TurgaliumFlashUnwind.PermitApproval[](0),
            recipient: user,
            minDebtSurpluses: minSurpluses,
            deadline: block.timestamp + 300
        });

        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.InvalidInput.selector, 2));
        flashUnwind.unwindMulti(address(aavePool), mp);
    }

    /// @notice SPEC NOTE CE-03 (LOW / TUMBLING 24H WINDOW):
    ///   TurgaliumAgentVault documents a "Rolling 24-hour USD spending cap" (line 19, 266),
    ///   and implements a fixed-anchor tumbling window reset (`block.timestamp >= dayWindowStart + 1 days`).
    ///   Within any single 24h window `[dayWindowStart, dayWindowStart + 1 days)`, total spend never exceeds `dailyCapUsd6`;
    ///   across a window boundary, an agent can authorize `dailyCapUsd6` at `dayWindowStart + 86399` and another `dailyCapUsd6`
    ///   at `dayWindowStart + 86400`. Retained here as an explicit specification note on `TurgaliumAgentVault.sol`.
    function test_Counterexample_03_AgentVault_TumblingWindowAllows2xDailyCapInOneSecond() public {
        TurgaliumAgentVault av = new TurgaliumAgentVault(address(this));
        bytes32 rec = bytes32(uint256(0x501A));
        uint256 dailyCap = 1_000e6;
        uint256 t0 = block.timestamp;

        bytes32 mid = av.grantMandate(address(0xA1), rec, dailyCap, dailyCap, 3 days, 100, 9000, 0x0F);

        // Spend full dailyCap 1 second before window boundary
        vm.warp(t0 + 1 days - 1);
        av.authorizeAgentAction(mid, address(0xA1), 1, rec, dailyCap, dailyCap, 0, bytes32(uint256(1)));

        // Advance just 1 second across the anchor boundary -> window resets to 0!
        vm.warp(t0 + 1 days);
        av.authorizeAgentAction(mid, address(0xA1), 1, rec, dailyCap, dailyCap, 0, bytes32(uint256(2)));

        // PROOF: 2 * dailyCap ($2,000) authorized inside a 2-second wall-clock interval
        TurgaliumAgentVault.AgentMandate memory m = av.getMandate(mid);
        assertEq(m.spentTodayUsd6, dailyCap, "second full cap authorized 1s after first");
    }
}
