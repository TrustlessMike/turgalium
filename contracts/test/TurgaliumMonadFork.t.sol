// SPDX-License-Identifier: MIT
// [MOCK / SYNTHETIC] Local Foundry state. No private keys or broadcast.
pragma solidity 0.8.24;
import {TestBase, Vm} from "./TestBase.sol";
import {IERC20, IAaveV3FlashPool, TurgaliumFlashUnwind} from "../TurgaliumFlashUnwind.sol";

interface IWrappedNativeLocal is IERC20 {
    function deposit() external payable;
}

interface ILendingLocal is IAaveV3FlashPool {
    function supply(address, uint256, address, uint16) external;
    function borrow(address, uint256, uint256, uint16, address) external;
}

interface ILocalV3Router {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    function exactInputSingle(ExactInputSingleParams calldata) external payable returns (uint256);
}

/// Both tests create their own positions. No historical borrower is needed.
contract TurgaliumMonadForkTest is TestBase {
    uint256 constant BLOCK_NUMBER = 136003512;
    bytes32 constant RUNTIME_SHA256 = 0x018541e0e5de19a24c3540148dfc1cacc87d4abf4f304ca1e3a1c42e0b58a420;
    address constant ROUTER = 0xfE31F71C1b106EAc32F1A19239c9a9A72ddfb900;
    address constant USDC = 0x754704Bc059F8C67012fEd69BC8A327a5aafb603;

    function testLocalRepayAndReleaseCollateral() public {
        exercise(false);
    }

    function testLocalCrossAssetWithForkOnlyRouter() public {
        exercise(true);
    }

    function exercise(bool routed) private {
        // The CI command starts Forge on Monad's EVM and requires both named tests to pass.
        if (block.chainid == 31337) {
            vm.skip(true);
            return;
        }
        assertEq(block.chainid, 143);
        assertEq(block.number, BLOCK_NUMBER);
        address user = address(uint160(uint256(keccak256("Turgalium offline synthetic test account 20270101"))));
        IWrappedNativeLocal token = IWrappedNativeLocal(0x3bd359C1119dA7Da1D913D1C4D2B7c461115433A);
        ILendingLocal market = ILendingLocal(0x80F00661b13CC5F6ccd3885bE7b4C9c67545D585);
        address morpho = 0xD5D960E8C380B724a48AC59E2DfF1b2CB4a1eAee;
        TurgaliumFlashUnwind sut = TurgaliumFlashUnwind(payable(0x1F76416972DbB2e49761d3148455537A0aa14975));
        assertEq(sha256(address(sut).code), RUNTIME_SHA256);
        address debt = routed ? USDC : address(token);
        uint256 supply = routed ? 1_000 ether : 100 ether;
        uint256 borrow = routed ? 500_000 : 10 ether;
        IERC20 shares = IERC20(market.getReserveData(address(token)).aTokenAddress);
        IERC20 loan = IERC20(market.getReserveData(debt).variableDebtTokenAddress);
        TurgaliumFlashUnwind.SwapStep[] memory swaps = new TurgaliumFlashUnwind.SwapStep[](routed ? 1 : 0);
        if (routed) {
            // The pinned Uniswap v3 router is enabled ONLY in the disposable fork.
            // Exercise actual pool execution, without claiming production aggregator coverage.
            assertTrue(!sut.allowedSwapRouters(ROUTER));
            vm.prank(sut.owner());
            sut.setAllowedSwapRouter(ROUTER, true);
            bytes memory data = abi.encodeCall(
                ILocalV3Router.exactInputSingle,
                (ILocalV3Router.ExactInputSingleParams(address(token), USDC, 3000, address(sut), 100 ether, 860_000, 0))
            );
            swaps[0] = TurgaliumFlashUnwind.SwapStep(ROUTER, address(token), USDC, 100 ether, 860_000, data);
        }
        assertEq(loan.balanceOf(user), 0);
        assertEq(shares.balanceOf(user), 0);
        assertEq(token.balanceOf(user), 0);
        assertEq(token.balanceOf(address(sut)), 0);
        assertEq(IERC20(debt).balanceOf(user), 0);
        assertEq(IERC20(debt).balanceOf(address(sut)), 0);
        vm.deal(user, supply);
        vm.startPrank(user);
        token.deposit{value: supply}();
        token.approve(address(market), supply);
        market.supply(address(token), supply, user, 0);
        market.borrow(debt, borrow, 2, 0, user);
        uint256 owed = loan.balanceOf(user);
        uint256 collateral = shares.balanceOf(user);
        assertTrue(owed > 0 && collateral >= supply - 2);
        shares.approve(address(sut), collateral);
        TurgaliumFlashUnwind.CollateralPull[] memory cols = new TurgaliumFlashUnwind.CollateralPull[](1);
        cols[0] = TurgaliumFlashUnwind.CollateralPull(address(token), type(uint256).max, routed ? 899 ether : 0);
        vm.recordLogs();
        (uint256 repaid, uint256 returned) = sut.unwindUniversal(
            TurgaliumFlashUnwind.UniversalUnwindParams({
                flashProviderKind: TurgaliumFlashUnwind.FlashProviderKind.MORPHO_BLUE,
                flashProvider: morpho,
                lendingKind: TurgaliumFlashUnwind.LendingProtocolKind.AAVE_V3,
                lendingMarket: address(market),
                debtAsset: debt,
                debtAmount: type(uint256).max,
                interestRateMode: 2,
                protocolData: "",
                collaterals: cols,
                swaps: swaps,
                permits: new TurgaliumFlashUnwind.PermitApproval[](0),
                recipient: user,
                minDebtSurplus: routed ? 359_999 : 89 ether,
                deadline: block.timestamp + 600
            })
        );
        vm.stopPrank();
        assertCompletion(
            vm.getRecordedLogs(), address(sut), user, morpho, address(market), debt, repaid, returned
        );
        assertEq(repaid, owed, "report matches initial debt");
        assertEq(loan.balanceOf(user), 0, "debt cleared");
        assertEq(shares.balanceOf(user), 0, "collateral shares withdrawn");
        assertEq(IERC20(debt).balanceOf(user), borrow + returned, "wallet received surplus");
        assertEq(IERC20(debt).balanceOf(address(sut)), 0, "no retained debt token");
        assertEq(token.balanceOf(address(sut)), 0, "no retained WMON");
        if (routed) {
            assertEq(token.allowance(address(sut), ROUTER), 0, "swap approval cleared");
            assertEq(returned + repaid, 870_507, "pinned USDC output");
        }
        uint256 accounted = routed ? token.balanceOf(user) + 100 ether : returned + repaid;
        assertTrue(accounted >= collateral - 2 && accounted <= collateral + 2, "within reserve rounding");
    }

    function assertCompletion(
        Vm.Log[] memory entries,
        address emitter,
        address user,
        address morpho,
        address market,
        address token,
        uint256 repaid,
        uint256 returned
    ) private pure {
        uint256 completions;
        for (uint256 i; i < entries.length; ++i) {
            Vm.Log memory log = entries[i];
            if (
                log.emitter != emitter || log.topics.length == 0
                    || log.topics[0] != TurgaliumFlashUnwind.FlashUnwoundUniversal.selector
            ) continue;
            ++completions;
            assertEq(log.topics.length, 4);
            assertEq(log.topics[1], bytes32(uint256(uint160(user))));
            assertEq(log.topics[2], bytes32(uint256(uint160(morpho))));
            assertEq(log.topics[3], bytes32(uint256(uint160(market))));
            assertEq(
                keccak256(log.data),
                keccak256(
                    abi.encode(
                        TurgaliumFlashUnwind.FlashProviderKind.MORPHO_BLUE,
                        TurgaliumFlashUnwind.LendingProtocolKind.AAVE_V3,
                        token,
                        repaid,
                        returned,
                        user
                    )
                )
            );
        }
        assertEq(completions, 1, "one completed unwind");
    }
}
