// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import { TestBase } from "./TestBase.sol";
import {
    MockERC20,
    MockHoneypotReturnBombToken,
    MockTokenMessengerV1,
    MockTokenMessengerV2,
    MockSwapAggregator,
    MockAaveV3Pool,
    MockCompoundV3Comet,
    MockERC4626Vault,
    RevertingReceiver
} from "./Mocks.sol";
import { TurgaliumRouter } from "../TurgaliumRouter.sol";
import { TurgaliumSweepDelegate } from "../TurgaliumSweepDelegate.sol";
import { TurgaliumDelegateRegistry } from "../TurgaliumDelegateRegistry.sol";
import { TurgaliumAgentVault } from "../TurgaliumAgentVault.sol";
import { TurgaliumFeeVault } from "../TurgaliumFeeVault.sol";
import { TurgaliumFlashUnwind, IAaveV3FlashPool } from "../TurgaliumFlashUnwind.sol";

// =============================================================================
// Local Adversarial Mocks for Historical Bug Property Testing
// =============================================================================

/// @dev USDT-style ERC20: no bool return value AND reverts if approving non-zero over non-zero.
///      Tests historical bug BUG-C01 (638a3e5 / b5736ef: SafeERC20Lite USDT forceApprove & no-return).
contract MockPropUsdtToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external {
        if (amount != 0 && allowance[msg.sender][spender] != 0) {
            revert("USDT_NONZERO_APPROVE");
        }
        allowance[msg.sender][spender] = amount;
        // Intentionally returns empty bytes (like Ethereum mainnet USDT)
    }

    function transfer(address to, uint256 amount) external {
        require(balanceOf[msg.sender] >= amount, "INSUFFICIENT_BALANCE");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        // Intentionally returns empty bytes
    }

    function transferFrom(address from, address to, uint256 amount) external {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= amount, "INSUFFICIENT_ALLOWANCE");
            allowance[from][msg.sender] = allowed - amount;
        }
        require(balanceOf[from] >= amount, "INSUFFICIENT_BALANCE");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        // Intentionally returns empty bytes
    }
}

/// @dev Aggregator that consumes USDT-style no-return tokenIn via low-level call and pays MockERC20 USDC.
contract MockPropUsdtSwapAggregator {
    MockERC20 public immutable usdc;

    constructor(address _usdc) {
        usdc = MockERC20(_usdc);
    }

    function swapUsdtPartialToUsdc(address usdtToken, uint256 pullAmount, uint256 usdcOut) external {
        (bool ok, ) = usdtToken.call(
            abi.encodeWithSignature("transferFrom(address,address,uint256)", msg.sender, address(this), pullAmount)
        );
        require(ok, "USDT_PULL_FAILED");
        require(usdc.transfer(msg.sender, usdcOut), "USDC_OUT_FAILED");
    }
}

/// @dev Dummy deployed contract for fuzzing disjoint allowlist addresses (non-EOA).
contract MockPropContractStub {
    uint256 public immutable tag;

    constructor(uint256 _tag) {
        tag = _tag;
    }
}

contract MockPropDebtToken {
    mapping(address => uint256) public balanceOf;

    function mint(address user, uint256 amount) external {
        balanceOf[user] += amount;
    }

    function burn(address user, uint256 amount) external {
        require(balanceOf[user] >= amount, "INSUFFICIENT_DEBT");
        balanceOf[user] -= amount;
    }
}

contract MockPropAToken {
    MockPropDebtToken public immutable guardedDebtToken;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(MockPropDebtToken _debt) {
        guardedDebtToken = _debt;
    }

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function burn(address from, uint256 amount) external {
        require(balanceOf[from] >= amount, "INSUFFICIENT_ATOKEN");
        balanceOf[from] -= amount;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(guardedDebtToken.balanceOf(from) == 0, "HF_TOO_LOW");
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
}

/// @dev Mirrors Aave V3 Error 40: reverts with "40" if repay(amount == MAX_UINT256) with msg.sender != onBehalfOf.
contract MockPropFlashAaveV3Pool {
    uint128 public immutable flashPremiumBps;
    mapping(address => address) public aTokens;
    mapping(address => address) public vDebtTokens;

    constructor(uint128 _premiumBps) {
        flashPremiumBps = _premiumBps;
    }

    function FLASHLOAN_PREMIUM_TOTAL() external view returns (uint128) {
        return flashPremiumBps;
    }

    function setReserve(address asset, address aTok, address vDebt) external {
        aTokens[asset] = aTok;
        vDebtTokens[asset] = vDebt;
    }

    function getReserveData(address asset) external view returns (IAaveV3FlashPool.ReserveData memory data) {
        data.aTokenAddress = aTokens[asset];
        data.variableDebtTokenAddress = vDebtTokens[asset];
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
        require(ok, "CALLBACK_FALSE");
        require(
            MockERC20(asset).transferFrom(receiverAddress, address(this), amount + premium),
            "FLASH_REPAY_FAILED"
        );
    }

    function repay(address asset, uint256 amount, uint256, address onBehalfOf) external returns (uint256) {
        // Real Aave V3 Error 40 check!
        require(amount != type(uint256).max || msg.sender == onBehalfOf, "40");
        MockPropDebtToken debtTok = MockPropDebtToken(vDebtTokens[asset]);
        uint256 owed = debtTok.balanceOf(onBehalfOf);
        uint256 payAmt = amount > owed ? owed : amount;
        require(payAmt > 0, "NO_DEBT");
        require(MockERC20(asset).transferFrom(msg.sender, address(this), payAmt), "REPAY_PULL_FAIL");
        debtTok.burn(onBehalfOf, payAmt);
        return payAmt;
    }

    function withdraw(address asset, uint256 amount, address to) external returns (uint256) {
        MockPropAToken aTok = MockPropAToken(aTokens[asset]);
        uint256 bal = aTok.balanceOf(msg.sender);
        uint256 wAmt = amount == type(uint256).max ? bal : amount;
        require(wAmt > 0 && wAmt <= bal, "BAD_WITHDRAW");
        aTok.burn(msg.sender, wAmt);
        MockERC20(asset).mint(to, wAmt);
        return wAmt;
    }
}

contract MockPropFlashDexRouter {
    function swap(address tokenIn, address tokenOut, uint256 amountIn, uint256 amountOut) external {
        require(MockERC20(tokenIn).transferFrom(msg.sender, address(this), amountIn), "DEX_PULL_FAIL");
        require(MockERC20(tokenOut).transfer(msg.sender, amountOut), "DEX_OUT_FAIL");
    }
}

contract MockPropMorpho {
    function flashLoan(address token, uint256 assets, bytes calldata data) external {
        require(MockERC20(token).transfer(msg.sender, assets), "MORPHO_SEND_FAIL");
        TurgaliumFlashUnwind(msg.sender).onMorphoFlashLoan(assets, data);
        require(MockERC20(token).transferFrom(msg.sender, address(this), assets), "MORPHO_REPAY_FAIL");
    }
}

// =============================================================================
// Historical Bug Property-Test Suite (Foundry Fuzz, 256+ runs per property)
// Every test maps directly to real historical bugs mined from git log 1bfe49a..aea65a8.
// =============================================================================

contract TurgaliumHistoricalBugsProp is TestBase {
    uint256 internal constant SECP256K1_N =
        0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;

    uint256 internal constant EOA_PK = 0xA11CE99;
    uint256 internal constant AGENT_PK = 0xA6E799;

    address internal owner;
    address internal eoa;
    address internal agent;
    address internal feeRecipient = address(0xFEE9);
    address internal relayer = address(0xBEEF9);
    address internal user = address(0x1111A);
    address internal attacker = address(0xBAD99);

    bytes32 internal constant SOLANA_ATA =
        0x11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff;

    MockERC20 internal usdc;
    MockERC20 internal dustToken;
    MockERC20 internal aUsdc;
    MockERC20 internal weth;
    MockPropUsdtToken internal usdt;
    MockHoneypotReturnBombToken internal honeypot;

    MockTokenMessengerV1 internal cctpV1;
    MockTokenMessengerV2 internal cctpV2;
    MockSwapAggregator internal aggregator;
    MockPropUsdtSwapAggregator internal usdtAggregator;
    MockAaveV3Pool internal aavePool;
    MockCompoundV3Comet internal comet;
    MockERC4626Vault internal vault4626;

    TurgaliumRouter internal routerV2;
    TurgaliumRouter internal routerV1;
    TurgaliumDelegateRegistry internal registry;
    TurgaliumSweepDelegate internal delegateImpl;
    TurgaliumAgentVault internal agentVault;
    TurgaliumFeeVault internal feeVault;

    // FlashUnwind suite fixtures
    MockERC20 internal debtTok;
    MockERC20 internal colTok;
    MockPropDebtToken internal vDebtTok;
    MockPropAToken internal aColTok;
    MockPropFlashAaveV3Pool internal flashPool;
    MockPropMorpho internal morpho;
    MockPropFlashDexRouter internal flashDex;
    TurgaliumFlashUnwind internal flashUnwind;

    function setUp() public {
        owner = address(this);
        vm.warp(1_760_000_000);
        eoa = vm.addr(EOA_PK);
        agent = vm.addr(AGENT_PK);

        usdc = new MockERC20("USD Coin", "USDC", 6);
        dustToken = new MockERC20("Dust", "DUST", 18);
        aUsdc = new MockERC20("aUSDC", "aUSDC", 6);
        weth = new MockERC20("WETH", "WETH", 18);
        usdt = new MockPropUsdtToken();
        honeypot = new MockHoneypotReturnBombToken();

        cctpV1 = new MockTokenMessengerV1();
        cctpV2 = new MockTokenMessengerV2();
        aggregator = new MockSwapAggregator(address(usdc));
        usdtAggregator = new MockPropUsdtSwapAggregator(address(usdc));
        aavePool = new MockAaveV3Pool();
        aavePool.setReserve(address(usdc), address(aUsdc));
        comet = new MockCompoundV3Comet(address(usdc));
        vault4626 = new MockERC4626Vault(address(usdc));

        usdc.mint(address(aggregator), 100_000_000e6);
        usdc.mint(address(usdtAggregator), 100_000_000e6);

        routerV2 = new TurgaliumRouter(address(usdc), address(cctpV2), 2, feeRecipient, 25);
        routerV1 = new TurgaliumRouter(address(usdc), address(cctpV1), 1, feeRecipient, 25);

        routerV2.setAllowedSwapAggregator(address(aggregator), true);
        routerV2.setAllowedSwapAggregator(address(usdtAggregator), true);
        routerV2.setAllowedDefiProtocol(address(aavePool), true);
        routerV2.setAllowedDefiProtocol(address(comet), true);
        routerV2.setAllowedDefiProtocol(address(vault4626), true);
        routerV2.setAllowedRelayer(relayer, true);

        routerV1.setAllowedSwapAggregator(address(aggregator), true);

        agentVault = new TurgaliumAgentVault(address(routerV2));
        routerV2.setAllowedAgentVault(address(agentVault), true);

        registry = new TurgaliumDelegateRegistry(owner);
        registry.setAllowedFeeRecipient(feeRecipient, true);
        registry.setAllowedRelayer(relayer, true);
        registry.setAllowedSwapRouter(address(aggregator), true);
        registry.setAllowedDefiProtocol(address(comet), true);
        registry.setAllowedDefiProtocol(address(vault4626), true);
        registry.setAllowedAgentVault(address(agentVault), true);

        delegateImpl = new TurgaliumSweepDelegate(
            address(usdc),
            address(cctpV2),
            feeRecipient,
            2,
            address(registry),
            25e6
        );
        vm.etch(eoa, address(delegateImpl).code);

        feeVault = new TurgaliumFeeVault(feeRecipient);

        // FlashUnwind setup
        debtTok = new MockERC20("Wrapped MON", "WMON", 18);
        colTok = new MockERC20("Staked MON", "sMON", 18);
        vDebtTok = new MockPropDebtToken();
        aColTok = new MockPropAToken(vDebtTok);
        flashPool = new MockPropFlashAaveV3Pool(5);
        flashPool.setReserve(address(debtTok), address(aColTok), address(vDebtTok));
        flashPool.setReserve(address(colTok), address(aColTok), address(0));
        morpho = new MockPropMorpho();
        flashDex = new MockPropFlashDexRouter();

        address[] memory pools = new address[](1);
        pools[0] = address(flashPool);
        address[] memory routers = new address[](1);
        routers[0] = address(flashDex);
        flashUnwind = new TurgaliumFlashUnwind(owner, pools, routers);

        address[] memory empty;
        address[] memory morphos = new address[](1);
        morphos[0] = address(morpho);
        flashUnwind.configureExtendedMarkets(empty, empty, empty, morphos, empty);
        flashUnwind.setAllowedRelayer(relayer, true);
    }

    function _emptyCctp() internal pure returns (TurgaliumRouter.CctpV2Options memory opts) {}

    function _delegated() internal view returns (TurgaliumSweepDelegate) {
        return TurgaliumSweepDelegate(payable(eoa));
    }

    function _baseIntent(uint256 nonce, uint16 feeBps, uint256 directUsdc)
        internal
        view
        returns (TurgaliumSweepDelegate.SweepIntent memory intent)
    {
        intent = TurgaliumSweepDelegate.SweepIntent({
            solanaRecipient: SOLANA_ATA,
            usdc: address(usdc),
            cctpMessenger: address(cctpV2),
            feeRecipient: feeRecipient,
            feeBps: feeBps,
            directUsdcAmount: directUsdc,
            minNetUsdcOut: 1,
            maxGasReimbursementUsdc: 5e6,
            nonce: nonce,
            deadline: block.timestamp + 600,
            defiExits: new TurgaliumSweepDelegate.DefiExit[](0),
            swaps: new TurgaliumSweepDelegate.TokenSwap[](0),
            burns: new TurgaliumSweepDelegate.DeadBurn[](0),
            revokes: new TurgaliumSweepDelegate.ApprovalRevoke[](0)
        });
    }

    // -------------------------------------------------------------------------
    // BUG-C01 (638a3e5, b5736ef): SafeERC20Lite USDT non-zero approve & empty return
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C01_SafeERC20UsdtForceApproveAndPartialRefund(
        uint64 rawAmt1,
        uint64 rawAmt2,
        uint16 rawPullBps
    ) public {
        uint256 amt1 = bound(uint256(rawAmt1), 100e6, 50_000e6);
        uint256 amt2 = bound(uint256(rawAmt2), 100e6, 50_000e6);
        uint256 pullBps = bound(uint256(rawPullBps), 1_000, 9_500);
        uint256 pull1 = (amt1 * pullBps) / 10_000;
        uint256 pull2 = (amt2 * pullBps) / 10_000;
        if (pull1 == 0) pull1 = 1;
        if (pull2 == 0) pull2 = 1;

        usdt.mint(user, amt1 + amt2);

        vm.startPrank(user);
        usdt.approve(address(routerV2), amt1);

        // First partial swap with USDT-style no-return token leaves residual allowance unless reset to 0!
        TurgaliumRouter.SwapStep[] memory swaps1 = new TurgaliumRouter.SwapStep[](1);
        swaps1[0] = TurgaliumRouter.SwapStep({
            tokenIn: address(usdt),
            amountIn: amt1,
            pullFromUser: true,
            aggregator: address(usdtAggregator),
            swapCalldata: abi.encodeWithSelector(
                MockPropUsdtSwapAggregator.swapUsdtPartialToUsdc.selector,
                address(usdt),
                pull1,
                pull1
            )
        });

        routerV2.sweepAndBridgeToSolana(
            TurgaliumRouter.SweepParams({
                solanaRecipient: SOLANA_ATA,
                directUsdcAmount: 0,
                minNetUsdcOut: 1,
                maxFeeUsdcCap: 0,
                deadline: block.timestamp + 600,
                cctp: _emptyCctp(),
                defiExits: new TurgaliumRouter.DefiExitStep[](0),
                swaps: swaps1,
                burns: new TurgaliumRouter.BurnStep[](0)
            })
        );

        // Unspent USDT must be refunded & router allowance to aggregator reset to 0
        assertEq(usdt.balanceOf(address(routerV2)), 0, "Router must retain 0 USDT");
        assertEq(usdt.allowance(address(routerV2), address(usdtAggregator)), 0, "Allowance must reset to 0");
        assertEq(usdt.balanceOf(user), amt2 + (amt1 - pull1), "Exact unspent USDT refunded");

        // Second sweep MUST also succeed (proves forceApprove never trips USDT_NONZERO_APPROVE)
        usdt.approve(address(routerV2), 0);
        usdt.approve(address(routerV2), amt2);

        TurgaliumRouter.SwapStep[] memory swaps2 = new TurgaliumRouter.SwapStep[](1);
        swaps2[0] = TurgaliumRouter.SwapStep({
            tokenIn: address(usdt),
            amountIn: amt2,
            pullFromUser: true,
            aggregator: address(usdtAggregator),
            swapCalldata: abi.encodeWithSelector(
                MockPropUsdtSwapAggregator.swapUsdtPartialToUsdc.selector,
                address(usdt),
                pull2,
                pull2
            )
        });
        routerV2.sweepAndBridgeToSolana(
            TurgaliumRouter.SweepParams({
                solanaRecipient: SOLANA_ATA,
                directUsdcAmount: 0,
                minNetUsdcOut: 1,
                maxFeeUsdcCap: 0,
                deadline: block.timestamp + 600,
                cctp: _emptyCctp(),
                defiExits: new TurgaliumRouter.DefiExitStep[](0),
                swaps: swaps2,
                burns: new TurgaliumRouter.BurnStep[](0)
            })
        );
        vm.stopPrank();

        assertEq(usdt.balanceOf(address(routerV2)), 0, "Zero USDT stranded after 2nd sweep");
        assertEq(usdc.balanceOf(address(routerV2)), 0, "Zero USDC stranded");
    }

    // -------------------------------------------------------------------------
    // BUG-C02 (638a3e5, d80d796): Aave V3 fake aToken spoofing always rejected
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C02_AaveV3FakeATokenAlwaysRejected(address fakeAToken, uint64 rawAmount) public {
        if (fakeAToken == address(aUsdc)) {
            fakeAToken = address(dustToken);
        }
        uint256 amount = bound(uint256(rawAmount), 1e6, 100_000e6);

        TurgaliumRouter.DefiExitStep[] memory exits = new TurgaliumRouter.DefiExitStep[](1);
        exits[0] = TurgaliumRouter.DefiExitStep({
            kind: TurgaliumRouter.DefiKind.AAVE_V3_WITHDRAW,
            protocol: address(aavePool),
            receiptToken: fakeAToken,
            underlyingAsset: address(usdc),
            amount: amount
        });

        vm.prank(user);
        vm.expectRevert(TurgaliumRouter.InvalidAddress.selector);
        routerV2.sweepAndBridgeToSolana(
            TurgaliumRouter.SweepParams({
                solanaRecipient: SOLANA_ATA,
                directUsdcAmount: 0,
                minNetUsdcOut: 1,
                maxFeeUsdcCap: 0,
                deadline: block.timestamp + 600,
                cctp: _emptyCctp(),
                defiExits: exits,
                swaps: new TurgaliumRouter.SwapStep[](0),
                burns: new TurgaliumRouter.BurnStep[](0)
            })
        );
    }

    // -------------------------------------------------------------------------
    // BUG-C03 (d80d796): Compound V3 withdraw caps at supplied balance (never borrows)
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C03_CompoundV3CapsAtSuppliedNeverBorrows(
        uint64 rawSupplied,
        uint64 rawExcess,
        bool testDelegate
    ) public {
        uint256 supplied = bound(uint256(rawSupplied), 10e6, 500_000e6);
        uint256 excess = bound(uint256(rawExcess), 1, 500_000e6);
        uint256 requested = supplied + excess;

        if (!testDelegate) {
            // Router: requested > supplied must cap at supplied & leave borrowBalanceOf == 0
            comet.creditUser(user, address(usdc), supplied);
            TurgaliumRouter.DefiExitStep[] memory exits = new TurgaliumRouter.DefiExitStep[](1);
            exits[0] = TurgaliumRouter.DefiExitStep({
                kind: TurgaliumRouter.DefiKind.COMPOUND_V3_WITHDRAW,
                protocol: address(comet),
                receiptToken: address(0),
                underlyingAsset: address(usdc),
                amount: requested
            });

            vm.prank(user);
            (uint256 bridged, ) = routerV2.sweepAndBridgeToSolana(
                TurgaliumRouter.SweepParams({
                    solanaRecipient: SOLANA_ATA,
                    directUsdcAmount: 0,
                    minNetUsdcOut: 1,
                    maxFeeUsdcCap: 0,
                    deadline: block.timestamp + 600,
                    cctp: _emptyCctp(),
                    defiExits: exits,
                    swaps: new TurgaliumRouter.SwapStep[](0),
                    burns: new TurgaliumRouter.BurnStep[](0)
                })
            );

            assertEq(comet.borrowBalanceOf(user), 0, "Router MUST NEVER trigger Comet borrow");
            assertEq(comet.balanceOf(user), 0, "All supplied balance cleanly exited");
            assertLe(bridged, supplied, "Bridged cannot exceed actual supplied amount");

            // Zero supplied must revert with InsufficientSuppliedBalance
            vm.prank(user);
            vm.expectRevert(TurgaliumRouter.InsufficientSuppliedBalance.selector);
            routerV2.sweepAndBridgeToSolana(
                TurgaliumRouter.SweepParams({
                    solanaRecipient: SOLANA_ATA,
                    directUsdcAmount: 0,
                    minNetUsdcOut: 1,
                    maxFeeUsdcCap: 0,
                    deadline: block.timestamp + 600,
                    cctp: _emptyCctp(),
                    defiExits: exits,
                    swaps: new TurgaliumRouter.SwapStep[](0),
                    burns: new TurgaliumRouter.BurnStep[](0)
                })
            );
        } else {
            // SweepDelegate: requested > supplied must cap at supplied & leave borrowBalanceOf == 0
            comet.creditUser(eoa, address(usdc), supplied);
            TurgaliumSweepDelegate.SweepIntent memory intent = _baseIntent(100 + (supplied % 10_000), 25, 0);
            intent.defiExits = new TurgaliumSweepDelegate.DefiExit[](1);
            intent.defiExits[0] = TurgaliumSweepDelegate.DefiExit({
                kind: TurgaliumSweepDelegate.ExitKind.COMPOUND_V3,
                protocol: address(comet),
                underlyingAsset: address(usdc),
                amount: requested
            });

            (uint8 v, bytes32 r, bytes32 s) = vm.sign(EOA_PK, _delegated().hashIntent(intent));
            vm.prank(relayer);
            (uint256 bridged, ) = _delegated().executeSponsoredSweep(intent, 0, v, r, s);

            assertEq(comet.borrowBalanceOf(eoa), 0, "Delegate MUST NEVER trigger Comet borrow");
            assertEq(comet.balanceOf(eoa), 0, "EOA supplied balance cleanly exited");
            assertLe(bridged, supplied, "Delegate bridged cannot exceed supplied");
        }
    }

    // -------------------------------------------------------------------------
    // BUG-C04 (d80d796, 8451330): Disjoint allowlists across Router, Registry, FlashUnwind
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C04_DisjointAllowlistsNeverCollide(uint256 salt, uint8 roleCase) public {
        address stub = address(new MockPropContractStub(salt));
        uint8 mode = roleCase % 5;

        if (mode == 0) {
            // Router: aggregator cannot also be DeFi protocol or AgentVault
            routerV2.setAllowedSwapAggregator(stub, true);
            vm.expectRevert(abi.encodeWithSelector(TurgaliumRouter.DisjointAllowlistViolation.selector, stub));
            routerV2.setAllowedDefiProtocol(stub, true);
            vm.expectRevert(abi.encodeWithSelector(TurgaliumRouter.DisjointAllowlistViolation.selector, stub));
            routerV2.setAllowedAgentVault(stub, true);
        } else if (mode == 1) {
            // Router: DeFi protocol cannot also be aggregator
            routerV2.setAllowedDefiProtocol(stub, true);
            vm.expectRevert(abi.encodeWithSelector(TurgaliumRouter.DisjointAllowlistViolation.selector, stub));
            routerV2.setAllowedSwapAggregator(stub, true);
        } else if (mode == 2) {
            // DelegateRegistry: swap router disjoint from DeFi protocol, DelegateImpl, AgentVault
            registry.setAllowedSwapRouter(stub, true);
            vm.expectRevert(
                abi.encodeWithSelector(TurgaliumDelegateRegistry.DisjointAllowlistViolation.selector, stub)
            );
            registry.setAllowedDefiProtocol(stub, true);
            vm.expectRevert(
                abi.encodeWithSelector(TurgaliumDelegateRegistry.DisjointAllowlistViolation.selector, stub)
            );
            registry.setAllowedDelegateImplementation(stub, true);
            vm.expectRevert(
                abi.encodeWithSelector(TurgaliumDelegateRegistry.DisjointAllowlistViolation.selector, stub)
            );
            registry.setAllowedAgentVault(stub, true);
        } else if (mode == 3) {
            // FlashUnwind: swap router cannot also be lending pool or relayer
            flashUnwind.setAllowedSwapRouter(stub, true);
            vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.DisjointAllowlistViolation.selector, stub));
            flashUnwind.setAllowedPool(stub, true);
            vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.DisjointAllowlistViolation.selector, stub));
            flashUnwind.setAllowedRelayer(stub, true);
        } else {
            // FlashUnwind: relayer cannot also be swap router
            flashUnwind.setAllowedRelayer(stub, true);
            vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.DisjointAllowlistViolation.selector, stub));
            flashUnwind.setAllowedSwapRouter(stub, true);
        }

        // Also check EOA rejection on Registry contract-only setters
        address randomEoa = address(uint160(bound(salt, 0x10000, type(uint160).max)));
        if (randomEoa.code.length == 0) {
            vm.expectRevert(TurgaliumDelegateRegistry.InvalidAddress.selector);
            registry.setAllowedSwapRouter(randomEoa, true);
        }
    }

    // -------------------------------------------------------------------------
    // BUG-C05 (b5736ef, d80d796): Honeypot 100KB return-bomb isolated & USDC burn blocked
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C05_HoneypotReturnBombIsolatedAndUsdcBurnBlocked(
        uint64 rawDirectUsdc,
        uint96 rawHoneypotAmt,
        uint64 rawUsdcBurnAmt
    ) public {
        uint256 directUsdc = bound(uint256(rawDirectUsdc), 10e6, 500_000e6);
        uint256 honeypotAmt = bound(uint256(rawHoneypotAmt), 1, 1e30);
        uint256 usdcBurnAmt = bound(uint256(rawUsdcBurnAmt), 1, directUsdc);

        // 1. Router isolates 100KB return-bomb honeypot without reverting valid sweep
        usdc.mint(user, directUsdc);
        vm.startPrank(user);
        usdc.approve(address(routerV2), directUsdc);

        TurgaliumRouter.BurnStep[] memory honeypotBurns = new TurgaliumRouter.BurnStep[](1);
        honeypotBurns[0] = TurgaliumRouter.BurnStep({ token: address(honeypot), amount: honeypotAmt });

        (uint256 bridged, ) = routerV2.sweepAndBridgeToSolana(
            TurgaliumRouter.SweepParams({
                solanaRecipient: SOLANA_ATA,
                directUsdcAmount: directUsdc,
                minNetUsdcOut: 1,
                maxFeeUsdcCap: 0,
                deadline: block.timestamp + 600,
                cctp: _emptyCctp(),
                defiExits: new TurgaliumRouter.DefiExitStep[](0),
                swaps: new TurgaliumRouter.SwapStep[](0),
                burns: honeypotBurns
            })
        );
        assertGt(bridged, 0, "Sweep must succeed despite 100KB return-bomb honeypot");

        // 2. Attempting to burn canonical USDC MUST ALWAYS revert on Router
        usdc.mint(user, directUsdc);
        usdc.approve(address(routerV2), directUsdc);
        TurgaliumRouter.BurnStep[] memory usdcBurn = new TurgaliumRouter.BurnStep[](1);
        usdcBurn[0] = TurgaliumRouter.BurnStep({ token: address(usdc), amount: usdcBurnAmt });

        vm.expectRevert(abi.encodeWithSelector(TurgaliumRouter.InvalidBurnToken.selector, address(usdc)));
        routerV2.sweepAndBridgeToSolana(
            TurgaliumRouter.SweepParams({
                solanaRecipient: SOLANA_ATA,
                directUsdcAmount: directUsdc,
                minNetUsdcOut: 1,
                maxFeeUsdcCap: 0,
                deadline: block.timestamp + 600,
                cctp: _emptyCctp(),
                defiExits: new TurgaliumRouter.DefiExitStep[](0),
                swaps: new TurgaliumRouter.SwapStep[](0),
                burns: usdcBurn
            })
        );
        vm.stopPrank();

        // 3. Attempting to burn canonical USDC MUST ALWAYS revert on SweepDelegate too
        usdc.mint(eoa, directUsdc);
        TurgaliumSweepDelegate.SweepIntent memory badBurnIntent = _baseIntent(500 + (directUsdc % 10_000), 25, directUsdc);
        badBurnIntent.burns = new TurgaliumSweepDelegate.DeadBurn[](1);
        badBurnIntent.burns[0] = TurgaliumSweepDelegate.DeadBurn({ token: address(usdc), amount: usdcBurnAmt });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(EOA_PK, _delegated().hashIntent(badBurnIntent));

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumSweepDelegate.InvalidBurnToken.selector, address(usdc)));
        _delegated().executeSponsoredSweep(badBurnIntent, 0, v, r, s);
    }

    // -------------------------------------------------------------------------
    // BUG-C06 (d80d796): Rogue Agent blocked from swaps, burns, non-USDC exits, CCTP overrides
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C06_RogueAgentBlockedFromDangerousOperations(
        uint64 rawAmt,
        bytes32 badDestCaller,
        uint8 attackKind
    ) public {
        uint256 amt = bound(uint256(rawAmt), 10e6, 5_000e6);
        if (badDestCaller == bytes32(0)) badDestCaller = bytes32(uint256(1));

        uint8 allActions = agentVault.ALL_ACTIONS_MASK();

        vm.prank(user);
        bytes32 mandateId = agentVault.grantMandate(
            agent,
            SOLANA_ATA,
            10_000e6,
            50_000e6,
            7 days,
            100,
            9_000,
            allActions
        );

        usdc.mint(user, amt);
        vm.prank(user);
        usdc.approve(address(routerV2), amt);

        TurgaliumRouter.SweepParams memory p = TurgaliumRouter.SweepParams({
            solanaRecipient: SOLANA_ATA,
            directUsdcAmount: amt,
            minNetUsdcOut: 1,
            maxFeeUsdcCap: 0,
            deadline: block.timestamp + 600,
            cctp: _emptyCctp(),
            defiExits: new TurgaliumRouter.DefiExitStep[](0),
            swaps: new TurgaliumRouter.SwapStep[](0),
            burns: new TurgaliumRouter.BurnStep[](0)
        });

        uint8 mode = attackKind % 4;
        uint8 actionBit = agentVault.ACTION_BRIDGE_SOLANA();
        uint8 defiBit = agentVault.ACTION_DEFI_WITHDRAW();
        if (mode == 0) {
            p.swaps = new TurgaliumRouter.SwapStep[](1);
            p.swaps[0] = TurgaliumRouter.SwapStep({
                tokenIn: address(dustToken),
                amountIn: 1e18,
                pullFromUser: true,
                aggregator: address(aggregator),
                swapCalldata: hex"1234"
            });
            vm.prank(agent);
            vm.expectRevert(TurgaliumRouter.AgentArbitrarySwapsForbidden.selector);
            routerV2.sweepWithMandate(address(agentVault), mandateId, actionBit, p);
        } else if (mode == 1) {
            p.burns = new TurgaliumRouter.BurnStep[](1);
            p.burns[0] = TurgaliumRouter.BurnStep({ token: address(dustToken), amount: 1 });
            vm.prank(agent);
            vm.expectRevert(TurgaliumRouter.AgentBurnsForbidden.selector);
            routerV2.sweepWithMandate(address(agentVault), mandateId, actionBit, p);
        } else if (mode == 2) {
            p.defiExits = new TurgaliumRouter.DefiExitStep[](1);
            p.defiExits[0] = TurgaliumRouter.DefiExitStep({
                kind: TurgaliumRouter.DefiKind.ERC4626_REDEEM,
                protocol: address(vault4626),
                receiptToken: address(0),
                underlyingAsset: address(weth), // non-USDC!
                amount: amt
            });
            vm.prank(agent);
            vm.expectRevert(
                abi.encodeWithSelector(TurgaliumRouter.AgentNonUsdcDefiExitForbidden.selector, address(weth))
            );
            routerV2.sweepWithMandate(address(agentVault), mandateId, defiBit, p);
        } else {
            p.cctp.destinationCaller = badDestCaller;
            vm.prank(agent);
            vm.expectRevert(TurgaliumRouter.AgentCctpOverrideForbidden.selector);
            routerV2.sweepWithMandate(address(agentVault), mandateId, actionBit, p);
        }
    }

    // -------------------------------------------------------------------------
    // BUG-C07 (dc3965d, d80d796): CCTP V2 maxFee slippage accounting & V1 rejecting V2 options
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C07_CctpV2MaxFeeSlippageAndV1Rejection(
        uint64 rawGross,
        uint64 rawMaxFee
    ) public {
        uint256 gross = bound(uint256(rawGross), 100e6, 100_000e6);
        uint256 fee = (gross * 25) / 10_000;
        uint256 net = gross - fee;
        // Max allowed CCTP fee in router is MAX_CCTP_FEE_BPS (500 bps = 5%) of net
        uint256 maxAllowedCctpFee = (net * routerV2.MAX_CCTP_FEE_BPS()) / 10_000;
        uint256 validCctpFee = bound(uint256(rawMaxFee), 1, maxAllowedCctpFee);

        // 1. If minNetUsdcOut > net - validCctpFee, MUST revert with SlippageExceeded
        usdc.mint(user, gross * 2);
        vm.startPrank(user);
        usdc.approve(address(routerV2), gross * 2);

        TurgaliumRouter.CctpV2Options memory opts = TurgaliumRouter.CctpV2Options({
            destinationCaller: bytes32(0),
            maxFee: validCctpFee,
            minFinalityThreshold: 1000,
            hookData: ""
        });

        uint256 minSolanaReceived = net - validCctpFee;
        vm.expectRevert(
            abi.encodeWithSelector(TurgaliumRouter.SlippageExceeded.selector, minSolanaReceived, minSolanaReceived + 1)
        );
        routerV2.sweepAndBridgeToSolana(
            TurgaliumRouter.SweepParams({
                solanaRecipient: SOLANA_ATA,
                directUsdcAmount: gross,
                minNetUsdcOut: minSolanaReceived + 1,
                maxFeeUsdcCap: 0,
                deadline: block.timestamp + 600,
                cctp: opts,
                defiExits: new TurgaliumRouter.DefiExitStep[](0),
                swaps: new TurgaliumRouter.SwapStep[](0),
                burns: new TurgaliumRouter.BurnStep[](0)
            })
        );

        // 2. Excess CCTP fee (> 100 bps) MUST revert with CctpMaxFeeTooHigh
        opts.maxFee = maxAllowedCctpFee + 1;
        vm.expectRevert(
            abi.encodeWithSelector(TurgaliumRouter.CctpMaxFeeTooHigh.selector, maxAllowedCctpFee + 1, maxAllowedCctpFee)
        );
        routerV2.sweepAndBridgeToSolana(
            TurgaliumRouter.SweepParams({
                solanaRecipient: SOLANA_ATA,
                directUsdcAmount: gross,
                minNetUsdcOut: 1,
                maxFeeUsdcCap: 0,
                deadline: block.timestamp + 600,
                cctp: opts,
                defiExits: new TurgaliumRouter.DefiExitStep[](0),
                swaps: new TurgaliumRouter.SwapStep[](0),
                burns: new TurgaliumRouter.BurnStep[](0)
            })
        );

        // 3. CCTP V1 router MUST reject any maxFee > 0 with CctpV2Required
        usdc.approve(address(routerV1), gross);
        opts.maxFee = validCctpFee;
        vm.expectRevert(TurgaliumRouter.CctpV2Required.selector);
        routerV1.sweepAndBridgeToSolana(
            TurgaliumRouter.SweepParams({
                solanaRecipient: SOLANA_ATA,
                directUsdcAmount: gross,
                minNetUsdcOut: 1,
                maxFeeUsdcCap: 0,
                deadline: block.timestamp + 600,
                cctp: opts,
                defiExits: new TurgaliumRouter.DefiExitStep[](0),
                swaps: new TurgaliumRouter.SwapStep[](0),
                burns: new TurgaliumRouter.BurnStep[](0)
            })
        );
        vm.stopPrank();
    }

    // -------------------------------------------------------------------------
    // BUG-C08 (0ef1ab6, d80d796, 18a5bc5): AgentVault single-bit action, router revocation & strict pinning
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C08_AgentVaultActionBitRevocationAndStrictPinning(
        uint8 rawActionBit,
        address secondaryRouter,
        uint64 rawGross
    ) public {
        uint256 gross = bound(uint256(rawGross), 10e6, 500e6);
        if (secondaryRouter == address(0) || secondaryRouter == address(routerV2) || secondaryRouter == user) {
            secondaryRouter = address(0x5EC099);
        }

        uint8 actionBridge = agentVault.ACTION_BRIDGE_SOLANA();
        vm.prank(user);
        bytes32 mandateId = agentVault.grantMandate(
            agent,
            SOLANA_ATA,
            1_000e6,
            5_000e6,
            7 days,
            100,
            9_500,
            actionBridge
        );

        // 1. Any invalid actionBit (0, multi-bit, or out-of-range) MUST revert with InvalidActionBit
        bool isValidSingleBit = rawActionBit != 0 &&
            (rawActionBit & (rawActionBit - 1)) == 0 &&
            (rawActionBit & ~agentVault.ALL_ACTIONS_MASK()) == 0;
        if (!isValidSingleBit) {
            vm.prank(address(routerV2));
            vm.expectRevert(abi.encodeWithSelector(TurgaliumAgentVault.InvalidActionBit.selector, rawActionBit));
            agentVault.authorizeAgentAction(
                mandateId,
                agent,
                rawActionBit,
                SOLANA_ATA,
                gross,
                gross,
                0,
                keccak256("bad-bit")
            );
        }

        // 2. Wave 10 (18a5bc5) strict router pinning: another globally authorized router MUST NOT execute default-router mandate!
        agentVault.setAuthorizedRouter(secondaryRouter, true);
        vm.prank(secondaryRouter);
        vm.expectRevert(
            abi.encodeWithSelector(
                TurgaliumAgentVault.UnauthorizedRouter.selector,
                secondaryRouter,
                address(routerV2)
            )
        );
        agentVault.authorizeAgentAction(
            mandateId,
            agent,
            actionBridge,
            SOLANA_ATA,
            gross,
            gross,
            0,
            keccak256("cross-router")
        );

        // 3. netOutUsd6 > grossUsd6 MUST revert with InvalidMandateParams
        vm.prank(address(routerV2));
        vm.expectRevert(TurgaliumAgentVault.InvalidMandateParams.selector);
        agentVault.authorizeAgentAction(
            mandateId,
            agent,
            actionBridge,
            SOLANA_ATA,
            gross,
            gross + 1,
            0,
            keccak256("net-gt-gross")
        );

        // 4. Revoking routerV2 globally MUST immediately halt existing mandate!
        agentVault.setAuthorizedRouter(address(routerV2), false);
        vm.prank(address(routerV2));
        vm.expectRevert(
            abi.encodeWithSelector(
                TurgaliumAgentVault.UnauthorizedRouter.selector,
                address(routerV2),
                address(routerV2)
            )
        );
        agentVault.authorizeAgentAction(
            mandateId,
            agent,
            actionBridge,
            SOLANA_ATA,
            gross,
            gross,
            0,
            keccak256("revoked-router")
        );
    }

    // -------------------------------------------------------------------------
    // BUG-C09 (b5736ef): FeeVault blacklist / push-DoS isolation & dust conservation
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C09_FeeVaultBlacklistAndRevertIsolationEscrow(
        uint64 rawAmount,
        uint16 rawShareA,
        bool nativeMode
    ) public {
        uint256 amount = bound(uint256(rawAmount), 10_000, 50_000_000e6);
        uint16 shareA = uint16(bound(uint256(rawShareA), 1, 9_999));
        uint16 shareB = 10_000 - shareA;

        address healthyPayee = address(0x2222B);
        address claimRedirect = address(0x3333C);

        if (nativeMode) {
            RevertingReceiver revertingPayee = new RevertingReceiver();
            TurgaliumFeeVault.Payee[] memory payees = new TurgaliumFeeVault.Payee[](2);
            payees[0] = TurgaliumFeeVault.Payee({ account: address(revertingPayee), shareBps: shareA });
            payees[1] = TurgaliumFeeVault.Payee({ account: healthyPayee, shareBps: shareB });
            feeVault.setPayees(payees);

            vm.deal(address(feeVault), amount);
            feeVault.distributeNative();

            uint256 expectedA = (amount * shareA) / 10_000;
            uint256 expectedB = (amount * shareB) / 10_000;
            assertEq(healthyPayee.balance, expectedB, "Healthy payee paid immediately");
            assertEq(feeVault.pendingNative(address(revertingPayee)), expectedA, "Reverting payee escrowed");
            assertEq(healthyPayee.balance + address(feeVault).balance, amount, "ETH conservation");

            vm.prank(address(revertingPayee));
            feeVault.claimNative(payable(claimRedirect));
            assertEq(claimRedirect.balance, expectedA, "Redirected native claim exact");
            assertEq(feeVault.pendingNative(address(revertingPayee)), 0, "Escrow cleared");
        } else {
            address blacklistedPayee = address(0x4444D);
            TurgaliumFeeVault.Payee[] memory payees = new TurgaliumFeeVault.Payee[](2);
            payees[0] = TurgaliumFeeVault.Payee({ account: blacklistedPayee, shareBps: shareA });
            payees[1] = TurgaliumFeeVault.Payee({ account: healthyPayee, shareBps: shareB });
            feeVault.setPayees(payees);

            usdc.setBlacklisted(blacklistedPayee, true);
            usdc.mint(address(feeVault), amount);
            feeVault.distributeERC20(address(usdc));

            uint256 expectedA = (amount * shareA) / 10_000;
            uint256 expectedB = (amount * shareB) / 10_000;
            uint256 dust = amount - expectedA - expectedB;
            assertEq(usdc.balanceOf(healthyPayee), expectedB, "Healthy ERC20 payee paid");
            assertEq(feeVault.pendingERC20(address(usdc), blacklistedPayee), expectedA, "Blacklisted payee escrowed");
            assertEq(usdc.balanceOf(address(feeVault)), expectedA + dust, "Vault holds escrow + dust");

            vm.prank(blacklistedPayee);
            feeVault.claimERC20(address(usdc), claimRedirect);
            assertEq(usdc.balanceOf(claimRedirect), expectedA, "Redirected ERC20 claim exact");
            assertEq(usdc.balanceOf(address(feeVault)), dust, "Only rounding dust remains");
            assertLe(dust, 2, "Dust bounded by payee count");
        }
    }

    // -------------------------------------------------------------------------
    // BUG-C10 (638a3e5, b5736ef): Partial swap refunds unspent ERC-20 & leaves 0 residual
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C10_PartialSwapRefundsExactResidualAndZeroStranded(
        uint64 rawAmountIn,
        uint16 rawPullBps,
        uint64 rawUsdcOut
    ) public {
        uint256 amountIn = bound(uint256(rawAmountIn), 1_000, 1_000_000e6);
        uint256 pullBps = bound(uint256(rawPullBps), 1, 9_999);
        uint256 pullAmt = (amountIn * pullBps) / 10_000;
        if (pullAmt == 0) pullAmt = 1;
        uint256 usdcOut = bound(uint256(rawUsdcOut), 1e6, 500_000e6);

        dustToken.mint(user, amountIn);
        vm.startPrank(user);
        dustToken.approve(address(routerV2), amountIn);

        TurgaliumRouter.SwapStep[] memory swaps = new TurgaliumRouter.SwapStep[](1);
        swaps[0] = TurgaliumRouter.SwapStep({
            tokenIn: address(dustToken),
            amountIn: amountIn,
            pullFromUser: true,
            aggregator: address(aggregator),
            swapCalldata: abi.encodeWithSelector(
                MockSwapAggregator.swapPartialToUsdc.selector,
                address(dustToken),
                pullAmt,
                usdcOut
            )
        });

        routerV2.sweepAndBridgeToSolana(
            TurgaliumRouter.SweepParams({
                solanaRecipient: SOLANA_ATA,
                directUsdcAmount: 0,
                minNetUsdcOut: 1,
                maxFeeUsdcCap: 0,
                deadline: block.timestamp + 600,
                cctp: _emptyCctp(),
                defiExits: new TurgaliumRouter.DefiExitStep[](0),
                swaps: swaps,
                burns: new TurgaliumRouter.BurnStep[](0)
            })
        );
        vm.stopPrank();

        assertEq(dustToken.balanceOf(user), amountIn - pullAmt, "Exact unspent dust refunded");
        assertEq(dustToken.balanceOf(address(routerV2)), 0, "Zero residual dust in router");
        assertEq(usdc.balanceOf(address(routerV2)), 0, "Zero residual USDC in router");
        assertEq(dustToken.allowance(address(routerV2), address(aggregator)), 0, "Zero lingering allowance");
    }

    // -------------------------------------------------------------------------
    // BUG-C11 (b5736ef, d80d796, 6b54aea): EIP-2 high-s malleable signatures rejected
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C11_Eip2HighSMalleableSignatureAlwaysRejected(
        uint64 rawNonce,
        uint64 rawAmount
    ) public {
        uint256 nonce = bound(uint256(rawNonce), 1, 1_000_000);
        uint256 amount = bound(uint256(rawAmount), 10e6, 100_000e6);

        // 1. TurgaliumSweepDelegate rejects malleable high-s twin
        usdc.mint(eoa, amount);
        TurgaliumSweepDelegate.SweepIntent memory intent = _baseIntent(nonce, 25, amount);
        bytes32 digest = _delegated().hashIntent(intent);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(EOA_PK, digest);

        uint8 malV = v == 27 ? 28 : 27;
        bytes32 malS = bytes32(SECP256K1_N - uint256(s));

        vm.prank(relayer);
        vm.expectRevert(TurgaliumSweepDelegate.InvalidSignature.selector);
        _delegated().executeSponsoredSweep(intent, 0, malV, r, malS);

        // 2. TurgaliumFlashUnwind rejects malleable high-s twin
        uint256 userNonce = flashUnwind.nonces(eoa);
        TurgaliumFlashUnwind.UniversalUnwindParams memory up = TurgaliumFlashUnwind.UniversalUnwindParams({
            flashProviderKind: TurgaliumFlashUnwind.FlashProviderKind.MORPHO_BLUE,
            flashProvider: address(morpho),
            lendingKind: TurgaliumFlashUnwind.LendingProtocolKind.AAVE_V3,
            lendingMarket: address(flashPool),
            debtAsset: address(debtTok),
            debtAmount: amount,
            interestRateMode: 2,
            protocolData: "",
            collaterals: new TurgaliumFlashUnwind.CollateralPull[](0),
            swaps: new TurgaliumFlashUnwind.SwapStep[](0),
            permits: new TurgaliumFlashUnwind.PermitApproval[](0),
            recipient: eoa,
            minDebtSurplus: 0,
            deadline: block.timestamp + 600
        });
        bytes32 structHash = keccak256(
            abi.encode(
                flashUnwind.SPONSORED_UNWIND_TYPEHASH(),
                eoa,
                eoa,
                flashUnwind.hashUniversalParams(up),
                uint256(1e18),
                userNonce,
                up.deadline
            )
        );
        bytes32 flashDigest = keccak256(abi.encodePacked("\x19\x01", flashUnwind.domainSeparator(), structHash));
        (uint8 fv, bytes32 fr, bytes32 fs) = vm.sign(EOA_PK, flashDigest);
        uint8 malFv = fv == 27 ? 28 : 27;
        bytes32 malFs = bytes32(SECP256K1_N - uint256(fs));

        vm.prank(relayer);
        vm.expectRevert(TurgaliumFlashUnwind.Unauthorized.selector);
        flashUnwind.unwindUniversalSponsored(eoa, up, 1e18, 0, userNonce, malFv, fr, malFs);
    }

    // -------------------------------------------------------------------------
    // BUG-C12 (d80d796, 6b54aea): EIP-712 replay, cancelNonce, deadline, 0-bps relayer bypass
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C12_Eip712ReplayCancelExpiryAndZeroFeeRelayerGuard(
        uint64 rawNonce,
        uint64 rawDirectUsdc,
        address rogueCaller
    ) public {
        uint256 nonce = bound(uint256(rawNonce), 10_000, 9_999_999);
        uint256 directUsdc = bound(uint256(rawDirectUsdc), 10e6, 100_000e6);
        if (rogueCaller == address(0) || rogueCaller == relayer || rogueCaller == eoa) {
            rogueCaller = attacker;
        }

        usdc.mint(eoa, directUsdc * 3);

        // 1. 0-bps fee tier MUST reject unauthorized third-party relayer (d80d796 0-fee bypass fix)
        TurgaliumSweepDelegate.SweepIntent memory zeroFeeIntent = _baseIntent(nonce, 0, directUsdc);
        (uint8 v0, bytes32 r0, bytes32 s0) = vm.sign(EOA_PK, _delegated().hashIntent(zeroFeeIntent));

        vm.prank(rogueCaller);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumSweepDelegate.UnauthorizedRelayer.selector, rogueCaller));
        _delegated().executeSponsoredSweep(zeroFeeIntent, 0, v0, r0, s0);

        // 2. Authorized relayer executes cleanly, then replay MUST revert with NonceAlreadyUsed
        vm.prank(relayer);
        (uint256 bridged, ) = _delegated().executeSponsoredSweep(zeroFeeIntent, 0, v0, r0, s0);
        assertEq(bridged, directUsdc, "0 bps bridges 100%");

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumSweepDelegate.NonceAlreadyUsed.selector, nonce));
        _delegated().executeSponsoredSweep(zeroFeeIntent, 0, v0, r0, s0);

        // 3. cancelNonce permanently invalidates unsigned/pending nonce
        uint256 cancelTarget = nonce + 1;
        TurgaliumSweepDelegate.SweepIntent memory cancelledIntent = _baseIntent(cancelTarget, 25, directUsdc);
        (uint8 vc, bytes32 rc, bytes32 sc) = vm.sign(EOA_PK, _delegated().hashIntent(cancelledIntent));

        vm.prank(eoa);
        _delegated().cancelNonce(cancelTarget);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumSweepDelegate.NonceAlreadyUsed.selector, cancelTarget));
        _delegated().executeSponsoredSweep(cancelledIntent, 0, vc, rc, sc);

        // 4. Expired deadline MUST revert with ExpiredIntent
        TurgaliumSweepDelegate.SweepIntent memory expired = _baseIntent(nonce + 2, 25, directUsdc);
        expired.deadline = block.timestamp - 1;
        (uint8 ve, bytes32 re, bytes32 se) = vm.sign(EOA_PK, _delegated().hashIntent(expired));

        vm.prank(relayer);
        vm.expectRevert(TurgaliumSweepDelegate.ExpiredIntent.selector);
        _delegated().executeSponsoredSweep(expired, 0, ve, re, se);
    }

    // -------------------------------------------------------------------------
    // BUG-C13 (bf97e2e, 8451330, 6b54aea): FlashUnwind Aave V3 Error 40 explicit repay,
    //         0% protocol fee, relayer never gets collateral, callback spoof & pause kill-switch
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C13_FlashUnwindError40ZeroFeeCallbackAndRelayerBounds(
        uint64 rawDebt,
        uint64 rawSurplus,
        uint64 rawGasReimb,
        address spoofCaller
    ) public {
        uint256 debt = bound(uint256(rawDebt), 100e18, 100_000e18);
        uint256 surplus = bound(uint256(rawSurplus), 50e18, 50_000e18);
        uint256 maxGas = bound(uint256(rawGasReimb), 1e18, surplus - 1e18);
        uint256 actualGas = maxGas / 2;
        uint256 swapOut = debt + surplus;
        if (spoofCaller == address(0)) spoofCaller = attacker;

        // 1. Unsolicited callbacks from arbitrary spoofCaller MUST ALWAYS revert
        vm.prank(spoofCaller);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.CallbackRejected.selector, spoofCaller));
        flashUnwind.onMorphoFlashLoan(debt, "");

        vm.prank(spoofCaller);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.CallbackRejected.selector, spoofCaller));
        flashUnwind.executeOperation(address(debtTok), debt, 0, spoofCaller, "");

        // 2. Seed looped position: MockPropFlashAaveV3Pool enforces Aave V3 Error 40 (reverts if MAX_UINT256)
        colTok.mint(address(flashPool), debt);
        debtTok.mint(address(flashDex), swapOut);
        debtTok.mint(address(morpho), debt * 2);
        aColTok.mint(eoa, debt);
        vDebtTok.mint(eoa, debt);

        vm.prank(eoa);
        aColTok.approve(address(flashUnwind), type(uint256).max);

        TurgaliumFlashUnwind.CollateralPull[] memory cols = new TurgaliumFlashUnwind.CollateralPull[](1);
        cols[0] = TurgaliumFlashUnwind.CollateralPull({
            asset: address(colTok),
            aTokenAmount: type(uint256).max,
            minRemainingOut: 0
        });
        TurgaliumFlashUnwind.SwapStep[] memory swaps = new TurgaliumFlashUnwind.SwapStep[](1);
        swaps[0] = TurgaliumFlashUnwind.SwapStep({
            router: address(flashDex),
            tokenIn: address(colTok),
            tokenOut: address(debtTok),
            amountIn: debt,
            minAmountOut: swapOut,
            callData: abi.encodeWithSelector(
                MockPropFlashDexRouter.swap.selector,
                address(colTok),
                address(debtTok),
                debt,
                swapOut
            )
        });

        TurgaliumFlashUnwind.UniversalUnwindParams memory p = TurgaliumFlashUnwind.UniversalUnwindParams({
            flashProviderKind: TurgaliumFlashUnwind.FlashProviderKind.MORPHO_BLUE,
            flashProvider: address(morpho),
            lendingKind: TurgaliumFlashUnwind.LendingProtocolKind.AAVE_V3,
            lendingMarket: address(flashPool),
            debtAsset: address(debtTok),
            debtAmount: type(uint256).max, // Must resolve to exact debt to avoid Aave V3 Error 40!
            interestRateMode: 2,
            protocolData: "",
            collaterals: cols,
            swaps: swaps,
            permits: new TurgaliumFlashUnwind.PermitApproval[](0),
            recipient: eoa,
            minDebtSurplus: surplus - maxGas,
            deadline: block.timestamp + 600
        });

        uint256 nonce = flashUnwind.nonces(eoa);
        bytes32 structHash = keccak256(
            abi.encode(
                flashUnwind.SPONSORED_UNWIND_TYPEHASH(),
                eoa,
                eoa,
                flashUnwind.hashUniversalParams(p),
                maxGas,
                nonce,
                p.deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", flashUnwind.domainSeparator(), structHash));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(EOA_PK, digest);

        // 3. Relayer requesting > maxGas MUST revert
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(TurgaliumFlashUnwind.InvalidInput.selector, uint8(9)));
        flashUnwind.unwindUniversalSponsored(eoa, p, maxGas, maxGas + 1, nonce, v, r, s);

        // 4. Paused contract MUST fail closed
        flashUnwind.setPaused(true);
        vm.prank(relayer);
        vm.expectRevert(TurgaliumFlashUnwind.ContractPaused.selector);
        flashUnwind.unwindUniversalSponsored(eoa, p, maxGas, actualGas, nonce, v, r, s);
        flashUnwind.setPaused(false);

        // 5. Execute cleanly: 0% protocol fee, Error 40 avoided, relayer gets ONLY actualGas in debtTok (0 colTok)
        vm.prank(relayer);
        (uint256 repaid, uint256 netSurplus) = flashUnwind.unwindUniversalSponsored(
            eoa,
            p,
            maxGas,
            actualGas,
            nonce,
            v,
            r,
            s
        );

        assertEq(repaid, debt, "Exact debt repaid without Aave V3 Error 40");
        assertEq(vDebtTok.balanceOf(eoa), 0, "Zero remaining debt");
        assertEq(debtTok.balanceOf(relayer), actualGas, "Relayer received exact gas reimbursement");
        assertEq(colTok.balanceOf(relayer), 0, "Relayer MUST NEVER receive collateral tokens");
        assertEq(netSurplus, surplus - actualGas, "0% protocol fee: user receives 100% surplus minus gas");
        assertEq(debtTok.balanceOf(eoa), netSurplus, "Exact net surplus delivered to user");
        assertEq(debtTok.balanceOf(address(flashUnwind)), 0, "Zero residual dust in FlashUnwind");
        assertEq(colTok.balanceOf(address(flashUnwind)), 0, "Zero residual collateral in FlashUnwind");
    }

    // -------------------------------------------------------------------------
    // BUG-C14 (638a3e5, 5cec3a2, f5145ca): Fee bps bounds [0,1000], whale cap & two-step ownership
    // -------------------------------------------------------------------------
    function testFuzz_BUG_C14_FeeBoundsWhaleCapAndTwoStepOwnership(
        uint64 rawGross,
        uint16 rawFeeBps,
        uint64 rawCap,
        address nextOwner
    ) public {
        uint256 gross = bound(uint256(rawGross), 100e6, 1_000_000e6);
        uint16 feeBps = uint16(bound(uint256(rawFeeBps), 0, 1_000));
        uint256 cap = bound(uint256(rawCap), 0, 500e6);
        if (nextOwner == address(0) || nextOwner == owner || nextOwner == attacker) {
            nextOwner = address(0x0F0F0F);
        }

        // 1. feeBps > 1000 MUST ALWAYS revert
        uint16 invalidBps = uint16(bound(uint256(rawFeeBps), 1_001, type(uint16).max));
        vm.expectRevert(abi.encodeWithSelector(TurgaliumRouter.FeeOutOfBounds.selector, invalidBps));
        routerV2.setFeeParams(feeRecipient, invalidBps);

        // 2. Valid feeBps in [0, 1000] + whale cap conservation
        routerV2.setFeeParams(feeRecipient, feeBps);
        routerV2.setMaxFeeUsdcCap(cap);

        uint256 expectedFee = (gross * feeBps) / 10_000;
        if (cap > 0 && expectedFee > cap) {
            expectedFee = cap;
        }
        uint256 expectedBridged = gross - expectedFee;

        usdc.mint(user, gross);
        vm.startPrank(user);
        usdc.approve(address(routerV2), gross);
        (uint256 bridged, ) = routerV2.sweepAndBridgeToSolana(
            TurgaliumRouter.SweepParams({
                solanaRecipient: SOLANA_ATA,
                directUsdcAmount: gross,
                minNetUsdcOut: expectedBridged,
                maxFeeUsdcCap: cap,
                deadline: block.timestamp + 600,
                cctp: _emptyCctp(),
                defiExits: new TurgaliumRouter.DefiExitStep[](0),
                swaps: new TurgaliumRouter.SwapStep[](0),
                burns: new TurgaliumRouter.BurnStep[](0)
            })
        );
        vm.stopPrank();

        assertEq(bridged, expectedBridged, "Exact bridged amount");
        assertEq(usdc.balanceOf(feeRecipient), expectedFee, "Exact fee collected");
        assertEq(bridged + expectedFee, gross, "Strict conservation");
        if (feeBps == 0) {
            assertEq(expectedFee, 0, "0 bps tier takes zero fee");
        }

        // 3. Two-step ownership: transferOwnership does not take effect until acceptOwnership by pendingOwner
        routerV2.transferOwnership(nextOwner);
        assertEq(routerV2.owner(), owner, "Owner unchanged before accept");
        assertEq(routerV2.pendingOwner(), nextOwner, "Pending owner set");

        vm.prank(attacker);
        vm.expectRevert(TurgaliumRouter.Unauthorized.selector);
        routerV2.acceptOwnership();

        vm.prank(nextOwner);
        routerV2.acceptOwnership();
        assertEq(routerV2.owner(), nextOwner, "Ownership transferred after accept");
    }
}
