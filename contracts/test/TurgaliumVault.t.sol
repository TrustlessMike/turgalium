// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../TurgaliumVault.sol";

interface Vm {
    function prank(address) external;
    function warp(uint256) external;
    function expectRevert(bytes4) external;
    function expectEmit(bool, bool, bool, bool, address) external;
}

contract MockUSDC {
    string public name = "Mock USDC";
    string public symbol = "USDC";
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
        require(balanceOf[msg.sender] >= amount, "bal");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount, "bal");
        require(allowance[from][msg.sender] >= amount, "allow");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract TurgaliumVaultTest {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    MockUSDC internal usdc;
    TurgaliumVault internal vault;
    address internal curator = address(0xC0A1);
    address internal alice = address(0xA11CE);
    address internal bob = address(0xB0B);

    function setUp() public {
        usdc = new MockUSDC();
        vault = new TurgaliumVault(
            address(usdc),
            "Turgalium Zero-Fee USDC Vault",
            "tgUSDC",
            curator,
            1_000,         // 10% liquid buffer
            500_000_000,   // 500 USDC base instant cap
            5_000,         // 50% smoothing ceiling
            21_600         // 6h expand duration
        );
        usdc.mint(alice, 100_000_000_000);
        usdc.mint(bob, 100_000_000_000);
        usdc.mint(curator, 50_000_000_000);

        TurgaliumVault.AllocationInput[] memory slots = new TurgaliumVault.AllocationInput[](2);
        slots[0] = TurgaliumVault.AllocationInput({
            strategyKeyHash: keccak256("jupiter-lend:usdc"),
            targetWeightBps: 6_000,
            allocationCap: 500_000_000_000,
            aprBps: 500,
            apyBps: 513
        });
        slots[1] = TurgaliumVault.AllocationInput({
            strategyKeyHash: keccak256("kamino-lend:usdc"),
            targetWeightBps: 4_000,
            allocationCap: 500_000_000_000,
            aprBps: 480,
            apyBps: 492
        });
        vm.prank(curator);
        vault.updateAllocations(0, keccak256("policy-v1"), slots);
    }

    function testGovernanceEventsMatchState() public {
        vm.expectEmit(true, false, false, true, address(vault));
        emit TurgaliumVault.PauseChanged(address(this), false, true);
        vault.setPaused(true);
        require(vault.paused(), "pause");
        vm.expectEmit(true, false, false, true, address(vault));
        emit TurgaliumVault.PauseChanged(address(this), true, false);
        vault.setPaused(false);
        require(!vault.paused(), "unpause");

        vm.expectEmit(true, true, false, true, address(vault));
        emit TurgaliumVault.AllocationAdminChanged(curator, alice);
        vault.setAllocationAdmin(alice);
        require(vault.allocationAdmin() == alice, "allocation admin");

        vm.expectEmit(true, true, true, true, address(vault));
        emit TurgaliumVault.VaultAdminTransferStarted(address(this), address(0), alice);
        vault.transferVaultAdmin(alice);
        vm.expectEmit(true, true, true, true, address(vault));
        emit TurgaliumVault.VaultAdminTransferStarted(address(this), alice, bob);
        vault.transferVaultAdmin(bob);
        require(vault.vaultAdmin() == address(this) && vault.pendingVaultAdmin() == bob, "nomination");
        vm.expectRevert(TurgaliumVault.Unauthorized.selector);
        vm.prank(alice);
        vault.acceptVaultAdmin();
        vm.expectEmit(true, true, false, true, address(vault));
        emit TurgaliumVault.VaultAdminTransferred(address(this), bob);
        vm.prank(bob);
        vault.acceptVaultAdmin();
        require(vault.vaultAdmin() == bob && vault.pendingVaultAdmin() == address(0), "acceptance");
        vm.expectRevert(TurgaliumVault.Unauthorized.selector);
        vault.setPaused(true);
    }

    function testZeroFeeInvariants() public view {
        require(vault.PERFORMANCE_FEE_BPS() == 0, "perf fee must be 0");
        require(vault.MANAGEMENT_FEE_BPS() == 0, "mgmt fee must be 0");
        require(vault.activeAllocations() == 2, "active slots");
        require(vault.rebalanceEpoch() == 1, "epoch 1");
    }

    function testDepositInvestCrankAccrueYieldAndRedeem() public {
        vm.prank(alice);
        usdc.approve(address(vault), 10_000_000_000);
        vm.prank(alice);
        uint256 shares = vault.deposit(10_000_000_000, alice, 1);
        require(shares == 10_000_000_000, "1:1 initial shares");

        // Permissionless crank keeps 10% buffer (1,000 USDC) idle and allocates 9,000 USDC
        vm.prank(bob);
        uint256 moved = vault.investCrank();
        require(moved == 9_000_000_000, "moved 9k");
        require(vault.idleAssets() == 1_000_000_000, "1k idle buffer");
        require(vault.investedAssets() == 9_000_000_000, "9k invested");

        // Accrue 1,000 USDC yield (0% fee skimmed) -> share price increases strictly
        uint256 priceBefore = vault.exchangePriceE18();
        vm.prank(curator);
        usdc.approve(address(vault), 1_000_000_000);
        vm.prank(curator);
        vault.accrueYield(0, 1_000_000_000);
        uint256 priceAfter = vault.exchangePriceE18();
        require(priceAfter > priceBefore, "monotonic share price");

        // Advance past smoothing duration & redeem half shares -> ~5,500 USDC
        vm.warp(block.timestamp + 21_600);
        vm.prank(alice);
        uint256 out = vault.redeem(shares / 2, alice, alice, 5_400_000_000);
        require(out >= 5_499_999_000 && out <= 5_500_000_000, "fair yield payout");
    }

    function testWithdrawalSmoothingBlocksInstantDrainAndExpandsOverTime() public {
        vm.prank(alice);
        usdc.approve(address(vault), 10_000_000_000);
        vm.prank(alice);
        uint256 shares = vault.deposit(10_000_000_000, alice, 1);

        // With expandPercentBps = 5000 (50%), instant withdrawable cap is 5,000 USDC -> 6,000 USDC reverts!
        vm.prank(alice);
        vm.expectRevert(TurgaliumVault.WithdrawalSmoothingExceeded.selector);
        vault.redeem(6_000_000_000, alice, alice, 1);

        // Withdrawing 5,000 USDC succeeds and exhausts the instant window
        vm.prank(alice);
        vault.redeem(5_000_000_000, alice, alice, 1);

        // Immediate follow-up 1,000 USDC withdraw reverts under smoothing guard
        vm.prank(alice);
        vm.expectRevert(TurgaliumVault.WithdrawalSmoothingExceeded.selector);
        vault.redeem(1_000_000_000, alice, alice, 1);

        // After 6 hours, smoothing recovers to 50% of remaining 5,000 USDC (= 2,500 USDC)
        vm.warp(block.timestamp + 21_600);
        vm.prank(alice);
        uint256 out = vault.redeem(2_000_000_000, alice, alice, 1);
        require(out >= 1_999_000_000 && out <= 2_000_000_000, "smoothing recovered");
        require(shares == 10_000_000_000, "shares accounting");
    }

    function testRejectsAllocationShiftAboveCapAndOutlierApy() public {
        TurgaliumVault.AllocationInput[] memory badShift = new TurgaliumVault.AllocationInput[](2);
        badShift[0] = TurgaliumVault.AllocationInput(keccak256("jupiter-lend:usdc"), 4_000, 500_000_000_000, 500, 513);
        badShift[1] = TurgaliumVault.AllocationInput(keccak256("kamino-lend:usdc"), 6_000, 500_000_000_000, 480, 492);
        vm.prank(curator);
        vm.expectRevert(TurgaliumVault.AllocationShiftTooLarge.selector);
        vault.updateAllocations(0, keccak256("policy-v2"), badShift);

        TurgaliumVault.AllocationInput[] memory badApy = new TurgaliumVault.AllocationInput[](2);
        badApy[0] = TurgaliumVault.AllocationInput(keccak256("jupiter-lend:usdc"), 6_000, 500_000_000_000, 500, 30_000);
        badApy[1] = TurgaliumVault.AllocationInput(keccak256("kamino-lend:usdc"), 4_000, 500_000_000_000, 480, 492);
        vm.prank(curator);
        vm.expectRevert(TurgaliumVault.InvalidApyCap.selector);
        vault.updateAllocations(0, keccak256("policy-v3"), badApy);

        // Drop/swap bypass at 6,000 bps MUST revert with AllocationShiftTooLarge
        TurgaliumVault.AllocationInput[] memory swapBypass = new TurgaliumVault.AllocationInput[](2);
        swapBypass[0] = TurgaliumVault.AllocationInput(keccak256("rogue-strategy"), 6_000, 500_000_000_000, 500, 513);
        swapBypass[1] = TurgaliumVault.AllocationInput(keccak256("kamino-lend:usdc"), 4_000, 500_000_000_000, 480, 492);
        vm.prank(curator);
        vm.expectRevert(TurgaliumVault.AllocationShiftTooLarge.selector);
        vault.updateAllocations(0, keccak256("policy-v4"), swapBypass);

        // Duplicate strategyKeyHash MUST revert
        TurgaliumVault.AllocationInput[] memory dupSlots = new TurgaliumVault.AllocationInput[](2);
        dupSlots[0] = TurgaliumVault.AllocationInput(keccak256("jupiter-lend:usdc"), 5_000, 500_000_000_000, 500, 513);
        dupSlots[1] = TurgaliumVault.AllocationInput(keccak256("jupiter-lend:usdc"), 5_000, 500_000_000_000, 500, 513);
        vm.prank(curator);
        vm.expectRevert(TurgaliumVault.InvalidSlotCount.selector);
        vault.updateAllocations(0, keccak256("policy-v5"), dupSlots);
    }

    function testAllocationReorderPreservesInvestedAccounting() public {
        vm.prank(alice);
        usdc.approve(address(vault), 10_000_000_000);
        vm.prank(alice);
        vault.deposit(10_000_000_000, alice, 1);
        vault.investCrank();

        uint256 invBefore = vault.investedAssets();
        // Reorder slots [1, 0] -> invested balances follow strategyKeyHash cleanly
        TurgaliumVault.AllocationInput[] memory reordered = new TurgaliumVault.AllocationInput[](2);
        reordered[0] = TurgaliumVault.AllocationInput(keccak256("kamino-lend:usdc"), 4_000, 500_000_000_000, 480, 492);
        reordered[1] = TurgaliumVault.AllocationInput(keccak256("jupiter-lend:usdc"), 6_000, 500_000_000_000, 500, 513);
        vm.prank(curator);
        vault.updateAllocations(1, keccak256("policy-reordered"), reordered);

        require(vault.investedAssets() == invBefore, "investedAssets conserved");
        (, , , uint128 inv0, , , ) = vault.allocations(0);
        (, , , uint128 inv1, , , ) = vault.allocations(1);
        require(uint256(inv0) + uint256(inv1) == vault.investedAssets(), "slot sum == investedAssets");
    }

    function testFuzzDepositRedeemConservesValue(uint64 rawDeposit) public {
        uint256 amount = uint256(rawDeposit % 5_000_000_000) + 10_000;
        vm.prank(alice);
        usdc.approve(address(vault), amount);
        vm.prank(alice);
        uint256 shares = vault.deposit(amount, alice, 1);
        require(shares > 0, "nonzero shares");

        // Redeem within instant smoothing cap (<= 50% or <= 500 USDC base limit)
        uint256 halfShares = shares / 2;
        if (halfShares == 0) halfShares = shares;
        vm.prank(alice);
        uint256 back = vault.redeem(halfShares, alice, alice, 1);
        uint256 expectedMax = (amount * halfShares) / shares + 1;
        require(back <= expectedMax, "never overpays vault");
    }
}
