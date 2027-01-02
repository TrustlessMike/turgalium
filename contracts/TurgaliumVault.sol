// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function decimals() external view returns (uint8);
}

/**
 * @title TurgaliumVault
 * @notice Zero-fee ERC-4626 style AI-curated vault fusing:
 *         - Kamino `kvault` multi-strategy `VaultAllocation[]` weights, per-slot caps,
 *           segregated `vaultAdmin` / `allocationAdmin` roles, and permissionless `investCrank()`.
 *         - Jupiter Lend `fToken` strictly-monotonic share exchange price (`exchangePriceE18`),
 *           virtual-offset inflation-attack shield, and Automated Withdrawal Smoothing Limit.
 *         - Turgalium zero-fee hard invariants (`PERFORMANCE_FEE_BPS = 0`, `MANAGEMENT_FEE_BPS = 0`)
 *           and `TurgaliumStrategyOracle` regime/policy-hash binding.
 */
contract TurgaliumVault {
    // =========================================================================
    // Constants & Hard Invariants
    // =========================================================================

    uint16 public constant PERFORMANCE_FEE_BPS = 0;
    uint16 public constant MANAGEMENT_FEE_BPS = 0;
    uint16 public constant BPS_DENOMINATOR = 10_000;
    uint16 public constant MIN_LIQUID_BUFFER_FLOOR_BPS = 500;
    uint16 public constant MAX_LIQUID_BUFFER_CEIL_BPS = 5_000;
    uint16 public constant MAX_ALLOCATION_SHIFT_BPS = 1_500;
    uint32 public constant MAX_SLOT_APY_BPS = 25_000;
    uint8 public constant MAX_ALLOCATIONS = 6;
    uint8 public constant MAX_REGIME_CODE = 3;

    /// @notice ERC-4626 virtual dead-shares offset defending against first-depositor inflation attacks.
    uint256 public constant VIRTUAL_OFFSET_ASSETS = 1_000;
    uint256 public constant VIRTUAL_OFFSET_SHARES = 1_000;
    uint256 private constant WAD = 1e18;

    // =========================================================================
    // Types & State
    // =========================================================================

    struct VaultAllocation {
        bytes32 strategyKeyHash;
        uint16 targetWeightBps;
        uint128 allocationCap;
        uint128 investedAmount;
        uint32 aprBps;
        uint32 apyBps;
        uint64 lastInvestedAt;
    }

    struct AllocationInput {
        bytes32 strategyKeyHash;
        uint16 targetWeightBps;
        uint128 allocationCap;
        uint32 aprBps;
        uint32 apyBps;
    }

    string public name;
    string public symbol;
    uint8 public immutable decimals;
    IERC20Minimal public immutable asset;

    address public vaultAdmin;
    address public pendingVaultAdmin;
    address public allocationAdmin;
    bool public paused;
    uint256 private _locked = 1;

    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    uint256 public idleAssets;
    uint256 public investedAssets;
    uint256 public cumulativeYieldAssets;

    uint16 public minLiquidBufferBps;
    uint256 public withdrawalLimitBase;
    uint16 public expandPercentBps;
    uint32 public expandDurationSecs;
    uint64 public lastWithdrawalTs;
    uint256 public currentWithdrawable;

    uint8 public regimeCode;
    uint64 public rebalanceEpoch;
    bytes32 public intelPolicyHash;
    uint8 public activeAllocations;
    VaultAllocation[6] public allocations;

    // =========================================================================
    // Events & Errors
    // =========================================================================

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event Deposit(address indexed sender, address indexed owner, uint256 assets, uint256 shares);
    event Withdraw(address indexed sender, address indexed receiver, address indexed owner, uint256 assets, uint256 shares);
    event AllocationsUpdated(uint64 indexed rebalanceEpoch, uint8 regimeCode, bytes32 intelPolicyHash, uint8 slotCount);
    event InvestCranked(uint256 assetsDeployed, uint256 idleRemaining, uint256 investedTotal);
    event YieldAccrued(uint8 indexed slotIndex, uint256 yieldAssets, uint256 newExchangePriceE18);
    event PauseChanged(address indexed administrator, bool previousState, bool newState);
    event AllocationAdminChanged(address indexed previousAdmin, address indexed newAdmin);
    event VaultAdminTransferStarted(
        address indexed administrator, address indexed previousNominee, address indexed newNominee
    );
    event VaultAdminTransferred(address indexed previousAdmin, address indexed newAdmin);

    error Unauthorized();
    error PausedError();
    error Reentrancy();
    error ZeroAddress();
    error ZeroAmount();
    error ZeroShares();
    error InvalidBufferBps();
    error InvalidSmoothingConfig();
    error InvalidRegimeCode();
    error InvalidSlotCount();
    error InvalidAllocationSum();
    error AllocationShiftTooLarge();
    error AllocationCapExceeded();
    error InvalidApyCap();
    error InsufficientShares();
    error InsufficientAllowance();
    error InsufficientLiquidity();
    error WithdrawalSmoothingExceeded();
    error SlippageExceeded();
    error TransferFailed();

    modifier nonReentrant() {
        if (_locked != 1) revert Reentrancy();
        _locked = 2;
        _;
        _locked = 1;
    }

    modifier notPaused() {
        if (paused) revert PausedError();
        _;
    }

    modifier onlyAdmin() {
        if (msg.sender != vaultAdmin) revert Unauthorized();
        _;
    }

    modifier onlyCurator() {
        if (msg.sender != vaultAdmin && msg.sender != allocationAdmin) revert Unauthorized();
        _;
    }

    constructor(
        address asset_,
        string memory name_,
        string memory symbol_,
        address allocationAdmin_,
        uint16 minLiquidBufferBps_,
        uint256 withdrawalLimitBase_,
        uint16 expandPercentBps_,
        uint32 expandDurationSecs_
    ) {
        if (asset_ == address(0) || allocationAdmin_ == address(0)) revert ZeroAddress();
        if (minLiquidBufferBps_ < MIN_LIQUID_BUFFER_FLOOR_BPS || minLiquidBufferBps_ > MAX_LIQUID_BUFFER_CEIL_BPS) {
            revert InvalidBufferBps();
        }
        if (expandPercentBps_ == 0 || expandPercentBps_ > BPS_DENOMINATOR || expandDurationSecs_ == 0) {
            revert InvalidSmoothingConfig();
        }
        asset = IERC20Minimal(asset_);
        name = name_;
        symbol = symbol_;
        decimals = IERC20Minimal(asset_).decimals();
        vaultAdmin = msg.sender;
        allocationAdmin = allocationAdmin_;
        emit VaultAdminTransferred(address(0), msg.sender);
        emit AllocationAdminChanged(address(0), allocationAdmin_);
        minLiquidBufferBps = minLiquidBufferBps_;
        withdrawalLimitBase = withdrawalLimitBase_;
        expandPercentBps = expandPercentBps_;
        expandDurationSecs = expandDurationSecs_;
        lastWithdrawalTs = uint64(block.timestamp);
        currentWithdrawable = withdrawalLimitBase_;
    }

    // =========================================================================
    // Views (ERC-4626 + Jupiter fToken Exchange Price & Withdrawal Smoothing)
    // =========================================================================

    function totalAssets() public view returns (uint256) {
        return idleAssets + investedAssets;
    }

    function exchangePriceE18() public view returns (uint256) {
        return ((totalAssets() + VIRTUAL_OFFSET_ASSETS) * WAD) / (totalSupply + VIRTUAL_OFFSET_SHARES);
    }

    function convertToShares(uint256 assets) public view returns (uint256) {
        return (assets * (totalSupply + VIRTUAL_OFFSET_SHARES)) / (totalAssets() + VIRTUAL_OFFSET_ASSETS);
    }

    function convertToAssets(uint256 shares) public view returns (uint256) {
        return (shares * (totalAssets() + VIRTUAL_OFFSET_ASSETS)) / (totalSupply + VIRTUAL_OFFSET_SHARES);
    }

    function previewDeposit(uint256 assets) external view returns (uint256) {
        return convertToShares(assets);
    }

    function previewRedeem(uint256 shares) external view returns (uint256) {
        return convertToAssets(shares);
    }

    function liveWithdrawable() public view returns (uint256) {
        uint256 cap = totalAssets();
        if (cap == 0) return 0;
        uint256 pctCap = (cap * expandPercentBps) / BPS_DENOMINATOR;
        uint256 target = withdrawalLimitBase > pctCap ? withdrawalLimitBase : pctCap;
        if (target > cap) target = cap;

        uint256 cur = currentWithdrawable > cap ? cap : currentWithdrawable;
        if (expandDurationSecs == 0 || block.timestamp <= lastWithdrawalTs) {
            return cur;
        }
        uint256 elapsed = block.timestamp - lastWithdrawalTs;
        if (elapsed >= expandDurationSecs) return target;
        if (cur >= target) return cur;
        // True linear replenishment rate (target / expandDurationSecs) immune to Zeno decay
        uint256 replenish = (target * elapsed) / expandDurationSecs;
        uint256 next = cur + replenish;
        return next > target ? target : next;
    }

    function maxWithdraw(address owner) external view returns (uint256) {
        uint256 ownerAssets = convertToAssets(balanceOf[owner]);
        uint256 limit = liveWithdrawable();
        return ownerAssets < limit ? ownerAssets : limit;
    }

    // =========================================================================
    // ERC-20 Share Token Functions
    // =========================================================================

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            if (allowed < amount) revert InsufficientAllowance();
            unchecked {
                allowance[from][msg.sender] = allowed - amount;
            }
        }
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) internal {
        if (to == address(0)) revert ZeroAddress();
        if (balanceOf[from] < amount) revert InsufficientShares();
        unchecked {
            balanceOf[from] -= amount;
            balanceOf[to] += amount;
        }
        emit Transfer(from, to, amount);
    }

    // =========================================================================
    // ERC-4626 Deposit & Redeem (0% Fee + Jupiter Smoothing Guard)
    // =========================================================================

    function deposit(uint256 assets, address receiver, uint256 minSharesOut)
        external
        nonReentrant
        notPaused
        returns (uint256 shares)
    {
        if (receiver == address(0)) revert ZeroAddress();
        if (assets == 0) revert ZeroAmount();

        shares = convertToShares(assets);
        if (shares == 0) revert ZeroShares();
        if (shares < minSharesOut) revert SlippageExceeded();

        uint256 prevWithdrawable = currentWithdrawable;
        uint256 live = liveWithdrawable();
        // Pull assets before crediting state (strict balance delta supports standard ERC-20s)
        uint256 balBefore = asset.balanceOf(address(this));
        bool ok = asset.transferFrom(msg.sender, address(this), assets);
        if (!ok) revert TransferFailed();
        uint256 received = asset.balanceOf(address(this)) - balBefore;
        if (received == 0) revert ZeroAmount();
        if (received < assets) {
            shares = convertToShares(received);
            if (shares == 0) revert ZeroShares();
            if (shares < minSharesOut) revert SlippageExceeded();
        }

        idleAssets += received;
        totalSupply += shares;
        balanceOf[receiver] += shares;

        uint256 newTotal = totalAssets();
        uint256 pctCap = (newTotal * expandPercentBps) / BPS_DENOMINATOR;
        uint256 targetLimit = withdrawalLimitBase > pctCap ? withdrawalLimitBase : pctCap;
        if (targetLimit > newTotal) targetLimit = newTotal;
        uint256 nextLimit = live + received;
        currentWithdrawable = nextLimit > targetLimit ? targetLimit : nextLimit;
        // Only advance smoothing timestamp when replenishment accrued or target cap reached (blocks 1-wei Zeno griefing)
        if (live > prevWithdrawable || currentWithdrawable >= targetLimit) {
            lastWithdrawalTs = uint64(block.timestamp);
        }

        emit Transfer(address(0), receiver, shares);
        emit Deposit(msg.sender, receiver, received, shares);
    }

    function redeem(uint256 shares, address receiver, address owner, uint256 minAssetsOut)
        external
        nonReentrant
        notPaused
        returns (uint256 assets)
    {
        if (receiver == address(0)) revert ZeroAddress();
        if (shares == 0) revert ZeroShares();
        if (msg.sender != owner) {
            uint256 allowed = allowance[owner][msg.sender];
            if (allowed != type(uint256).max) {
                if (allowed < shares) revert InsufficientAllowance();
                unchecked {
                    allowance[owner][msg.sender] = allowed - shares;
                }
            }
        }
        if (balanceOf[owner] < shares) revert InsufficientShares();

        assets = convertToAssets(shares);
        if (assets == 0) revert ZeroAmount();
        if (assets < minAssetsOut) revert SlippageExceeded();

        uint256 live = liveWithdrawable();
        if (assets > live) revert WithdrawalSmoothingExceeded();
        if (assets > asset.balanceOf(address(this))) revert InsufficientLiquidity();

        // Disinvest from idle first, then pull from slots (Kamino kvault style)
        uint256 rem = assets;
        if (idleAssets >= rem) {
            idleAssets -= rem;
            rem = 0;
        } else {
            rem -= idleAssets;
            idleAssets = 0;
            uint8 count = activeAllocations;
            for (uint8 i = 0; i < count && rem > 0; i++) {
                uint256 inv = allocations[i].investedAmount;
                uint256 pull = inv < rem ? inv : rem;
                allocations[i].investedAmount = uint128(inv - pull);
                investedAssets -= pull;
                rem -= pull;
            }
        }
        if (rem > 0) revert InsufficientLiquidity();

        balanceOf[owner] -= shares;
        totalSupply -= shares;

        uint256 newTotal = totalAssets();
        uint256 nextLimit = live > assets ? live - assets : 0;
        currentWithdrawable = nextLimit > newTotal ? newTotal : nextLimit;
        lastWithdrawalTs = uint64(block.timestamp);

        emit Transfer(owner, address(0), shares);
        emit Withdraw(msg.sender, receiver, owner, assets, shares);

        bool ok = asset.transfer(receiver, assets);
        if (!ok) revert TransferFailed();
    }

    // =========================================================================
    // Kamino-Style Curated Allocations, Permissionless Crank & Zero-Fee Yield
    // =========================================================================

    function updateAllocations(
        uint8 regimeCode_,
        bytes32 intelPolicyHash_,
        AllocationInput[] calldata slots_
    ) external onlyCurator notPaused {
        if (regimeCode_ > MAX_REGIME_CODE) revert InvalidRegimeCode();
        if (slots_.length == 0 || slots_.length > MAX_ALLOCATIONS) revert InvalidSlotCount();

        uint8 oldCount = activeAllocations;
        VaultAllocation[6] memory oldSlots;
        for (uint8 i = 0; i < oldCount; i++) {
            oldSlots[i] = allocations[i];
        }

        uint256 sumWeights = 0;
        for (uint256 i = 0; i < slots_.length; i++) {
            bytes32 key = slots_[i].strategyKeyHash;
            if (key == bytes32(0)) revert InvalidSlotCount();
            for (uint256 j = 0; j < i; j++) {
                if (slots_[j].strategyKeyHash == key) revert InvalidSlotCount();
            }
            if (slots_[i].apyBps > MAX_SLOT_APY_BPS || slots_[i].aprBps > MAX_SLOT_APY_BPS) {
                revert InvalidApyCap();
            }
            sumWeights += slots_[i].targetWeightBps;

            if (oldCount > 0) {
                uint16 oldW = 0;
                for (uint8 k = 0; k < oldCount; k++) {
                    if (oldSlots[k].strategyKeyHash == key) {
                        oldW = oldSlots[k].targetWeightBps;
                        break;
                    }
                }
                uint16 nextW = slots_[i].targetWeightBps;
                uint16 diff = oldW > nextW ? oldW - nextW : nextW - oldW;
                if (diff > MAX_ALLOCATION_SHIFT_BPS) revert AllocationShiftTooLarge();
            }
        }
        if (sumWeights != BPS_DENOMINATOR) revert InvalidAllocationSum();

        // Check dropped old slots for shift cap and disinvest any removed invested balance back to idle
        uint256 disinvestedTotal = 0;
        for (uint8 k = 0; k < oldCount; k++) {
            bool stillPresent = false;
            for (uint256 i = 0; i < slots_.length; i++) {
                if (slots_[i].strategyKeyHash == oldSlots[k].strategyKeyHash) {
                    stillPresent = true;
                    break;
                }
            }
            if (!stillPresent) {
                if (oldSlots[k].targetWeightBps > MAX_ALLOCATION_SHIFT_BPS) revert AllocationShiftTooLarge();
                disinvestedTotal += oldSlots[k].investedAmount;
            }
        }

        for (uint8 i = 0; i < MAX_ALLOCATIONS; i++) {
            if (i < slots_.length) {
                uint128 existingInv = 0;
                for (uint8 k = 0; k < oldCount; k++) {
                    if (oldSlots[k].strategyKeyHash == slots_[i].strategyKeyHash) {
                        existingInv = oldSlots[k].investedAmount;
                        break;
                    }
                }
                if (existingInv > slots_[i].allocationCap) revert AllocationCapExceeded();
                allocations[i] = VaultAllocation({
                    strategyKeyHash: slots_[i].strategyKeyHash,
                    targetWeightBps: slots_[i].targetWeightBps,
                    allocationCap: slots_[i].allocationCap,
                    investedAmount: existingInv,
                    aprBps: slots_[i].aprBps,
                    apyBps: slots_[i].apyBps,
                    lastInvestedAt: uint64(block.timestamp)
                });
            } else {
                delete allocations[i];
            }
        }

        if (disinvestedTotal > 0) {
            investedAssets -= disinvestedTotal;
            idleAssets += disinvestedTotal;
        }

        activeAllocations = uint8(slots_.length);
        regimeCode = regimeCode_;
        intelPolicyHash = intelPolicyHash_;
        rebalanceEpoch += 1;

        emit AllocationsUpdated(rebalanceEpoch, regimeCode_, intelPolicyHash_, activeAllocations);
    }

    /// @notice Permissionless Kamino-style crank allocating idle liquidity above min buffer into strategy slots.
    function investCrank() external nonReentrant notPaused returns (uint256 movedTotal) {
        uint256 total = totalAssets();
        if (activeAllocations == 0 || total == 0) return 0;

        uint256 minBuffer = (total * minLiquidBufferBps) / BPS_DENOMINATOR;
        if (idleAssets <= minBuffer) return 0;

        uint256 deployable = idleAssets - minBuffer;
        uint256 targetInvestable = total - minBuffer;
        uint8 count = activeAllocations;

        for (uint8 i = 0; i < count && deployable > 0; i++) {
            uint256 targetRaw = (targetInvestable * allocations[i].targetWeightBps) / BPS_DENOMINATOR;
            uint256 cap = allocations[i].allocationCap;
            uint256 targetCapped = targetRaw < cap ? targetRaw : cap;
            uint256 cur = allocations[i].investedAmount;
            if (targetCapped > cur) {
                uint256 need = targetCapped - cur;
                uint256 add = need < deployable ? need : deployable;
                if (cur + add > type(uint128).max) revert AllocationCapExceeded();
                allocations[i].investedAmount = uint128(cur + add);
                allocations[i].lastInvestedAt = uint64(block.timestamp);
                idleAssets -= add;
                investedAssets += add;
                deployable -= add;
                movedTotal += add;
            }
        }
        emit InvestCranked(movedTotal, idleAssets, investedAssets);
    }

    /// @notice Realizes yield directly into vault liquidity with 0% fee extraction.
    function accrueYield(uint8 slotIndex, uint256 yieldAssets) external onlyCurator nonReentrant notPaused {
        if (yieldAssets == 0) revert ZeroAmount();
        if (slotIndex >= activeAllocations) revert InvalidSlotCount();

        uint256 balBefore = asset.balanceOf(address(this));
        bool ok = asset.transferFrom(msg.sender, address(this), yieldAssets);
        if (!ok) revert TransferFailed();
        uint256 received = asset.balanceOf(address(this)) - balBefore;
        if (received == 0) revert ZeroAmount();
        if (uint256(allocations[slotIndex].investedAmount) + received > type(uint128).max) {
            revert AllocationCapExceeded();
        }

        allocations[slotIndex].investedAmount = uint128(uint256(allocations[slotIndex].investedAmount) + received);
        allocations[slotIndex].lastInvestedAt = uint64(block.timestamp);
        investedAssets += received;
        cumulativeYieldAssets += received;

        emit YieldAccrued(slotIndex, received, exchangePriceE18());
    }

    function setPaused(bool paused_) external onlyAdmin {
        bool previous = paused;
        paused = paused_;
        emit PauseChanged(msg.sender, previous, paused_);
    }

    function setAllocationAdmin(address newAllocationAdmin) external onlyAdmin {
        if (newAllocationAdmin == address(0)) revert ZeroAddress();
        address previous = allocationAdmin;
        allocationAdmin = newAllocationAdmin;
        emit AllocationAdminChanged(previous, newAllocationAdmin);
    }

    function transferVaultAdmin(address newAdmin) external onlyAdmin {
        if (newAdmin == address(0)) revert ZeroAddress();
        address previous = pendingVaultAdmin;
        pendingVaultAdmin = newAdmin;
        emit VaultAdminTransferStarted(msg.sender, previous, newAdmin);
    }

    function acceptVaultAdmin() external {
        if (msg.sender != pendingVaultAdmin) revert Unauthorized();
        address previous = vaultAdmin;
        vaultAdmin = msg.sender;
        pendingVaultAdmin = address(0);
        emit VaultAdminTransferred(previous, msg.sender);
    }
}
