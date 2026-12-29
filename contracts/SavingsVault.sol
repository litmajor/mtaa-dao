// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts-upgradeable/access/Ownable2StepUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "./security/ReentrancyGuardUpgradeable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/**
 * @title SavingsVault
 * @notice Single-asset, single-network non-custodial savings container supporting:
 *         - FLEXIBLE savings (withdraw anytime)
 *         - VAULT_MATURITY (whole-vault unlock timestamp; maturity can only be extended)
 *         - DEPOSIT_MATURITY (per-deposit lock tranches with FIFO or per-tranche partial withdrawal)
 *
 * Design invariants:
 * - No ERC-20 / ERC-4626 share tokens: lock restrictions cannot be bypassed via share transfers.
 * - Purely idle custody: assets sit directly in this contract; no external strategy shortcuts.
 * - Non-custodial: only `owner` can withdraw principal; factory/admin cannot seize or penalize funds.
 * - Manual contributions: schedule metadata is recorded on-chain without claiming pull authority.
 */
contract SavingsVault is
    Ownable2StepUpgradeable,
    PausableUpgradeable,
    ReentrancyGuardUpgradeable
{
    using SafeERC20 for IERC20;

    enum WithdrawalPolicy {
        FLEXIBLE,
        VAULT_MATURITY,
        DEPOSIT_MATURITY
    }

    enum ContributionCadence {
        UNRESTRICTED,
        ONE_TIME,
        WEEKLY,
        MONTHLY,
        QUARTERLY,
        CUSTOM
    }

    struct DepositTranche {
        uint256 principal;
        uint256 withdrawn;
        uint64 depositedAt;
        uint64 unlockAt;
    }

    struct ContributionSchedule {
        ContributionCadence cadence;
        uint256 targetAmount;
        uint64 startAt;
        uint32 intervalSeconds;
        uint32 recordedContributions;
    }

    struct InitParams {
        address asset;
        address owner;
        address factory;
        string name;
        WithdrawalPolicy withdrawalPolicy;
        uint64 vaultMaturityAt;
        uint64 defaultLockDuration;
        bool allowDepositsAfterLock;
        ContributionCadence cadence;
        uint256 targetContributionAmount;
        uint32 customIntervalSeconds;
    }

    uint64 public constant MAX_LOCK_DURATION = 10 * 365 days;

    IERC20 public asset;
    uint8 public assetDecimals;
    address public factory;
    string public vaultName;

    WithdrawalPolicy public withdrawalPolicy;
    uint64 public vaultMaturityAt;
    uint64 public defaultLockDuration;
    bool public allowDepositsAfterLock;
    bool public isClosed;

    uint256 public totalPrincipalDeposited;
    uint256 public totalPrincipalWithdrawn;

    ContributionSchedule public schedule;
    DepositTranche[] private _tranches;
    mapping(address => uint256) public depositorPrincipal;

    event VaultInitialized(
        address indexed owner,
        address indexed asset,
        WithdrawalPolicy withdrawalPolicy,
        uint64 vaultMaturityAt,
        uint64 defaultLockDuration,
        string name
    );
    event Deposited(
        address indexed depositor,
        uint256 indexed trancheId,
        uint256 amount,
        uint64 unlockAt,
        uint32 recordedContributions
    );
    event Withdrawn(
        address indexed recipient,
        uint256 amount,
        uint256 remainingPrincipal
    );
    event TrancheWithdrawn(
        uint256 indexed trancheId,
        address indexed recipient,
        uint256 amount,
        uint256 trancheRemaining
    );
    event MaturityExtended(uint64 oldMaturityAt, uint64 newMaturityAt);
    event EmergencyExited(address indexed recipient, uint256 amount);
    event VaultClosed(address indexed owner, uint256 timestamp);

    error InvalidAddress();
    error InvalidConfiguration();
    error ZeroAmount();
    error VaultIsClosed();
    error DepositsLocked();
    error VaultNotMatured(uint64 maturityAt, uint64 currentTime);
    error TrancheNotMatured(uint256 trancheId, uint64 unlockAt, uint64 currentTime);
    error InvalidTranche();
    error InsufficientAvailableBalance(uint256 requested, uint256 available);
    error OnlyVaultNotPaused();
    error OwnershipCannotBeRenounced();
    error ActivePrincipalRemaining();

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(InitParams calldata params) external initializer {
        if (
            params.asset == address(0) ||
            params.owner == address(0) ||
            params.factory == address(0)
        ) revert InvalidAddress();

        if (bytes(params.name).length == 0) revert InvalidConfiguration();

        if (params.withdrawalPolicy == WithdrawalPolicy.VAULT_MATURITY) {
            if (
                params.vaultMaturityAt <= block.timestamp ||
                params.vaultMaturityAt > uint64(block.timestamp) + MAX_LOCK_DURATION
            ) revert InvalidConfiguration();
        } else if (params.withdrawalPolicy == WithdrawalPolicy.DEPOSIT_MATURITY) {
            if (params.defaultLockDuration == 0 || params.defaultLockDuration > MAX_LOCK_DURATION) {
                revert InvalidConfiguration();
            }
        }

        __Ownable_init(params.owner);
        __Ownable2Step_init();
        __Pausable_init();
        __ReentrancyGuard_init();

        asset = IERC20(params.asset);
        assetDecimals = IERC20Metadata(params.asset).decimals();
        factory = params.factory;
        vaultName = params.name;
        withdrawalPolicy = params.withdrawalPolicy;
        vaultMaturityAt = params.vaultMaturityAt;
        defaultLockDuration = params.defaultLockDuration;
        allowDepositsAfterLock = params.allowDepositsAfterLock;

        schedule = ContributionSchedule({
            cadence: params.cadence,
            targetAmount: params.targetContributionAmount,
            startAt: uint64(block.timestamp),
            intervalSeconds: _resolveInterval(params.cadence, params.customIntervalSeconds),
            recordedContributions: 0
        });

        emit VaultInitialized(
            params.owner,
            params.asset,
            params.withdrawalPolicy,
            params.vaultMaturityAt,
            params.defaultLockDuration,
            params.name
        );
    }

    function _resolveInterval(
        ContributionCadence cadence,
        uint32 customIntervalSeconds
    ) internal pure returns (uint32) {
        if (cadence == ContributionCadence.WEEKLY) return 7 days;
        if (cadence == ContributionCadence.MONTHLY) return 30 days;
        if (cadence == ContributionCadence.QUARTERLY) return 90 days;
        if (cadence == ContributionCadence.CUSTOM) return customIntervalSeconds;
        return 0;
    }

    /**
     * @notice Deposit `amount` of the single configured asset into this vault.
     *         For DEPOSIT_MATURITY, creates an isolated tranche locked until `block.timestamp + defaultLockDuration`.
     *         Only `owner` or explicit depositors when allowed; for personal savings, `owner` deposits directly.
     */
    function deposit(uint256 amount) external whenNotPaused nonReentrant returns (uint256 trancheId) {
        if (isClosed) revert VaultIsClosed();
        if (amount == 0) revert ZeroAmount();
        if (msg.sender != owner()) revert OwnableUnauthorizedAccount(msg.sender);

        if (
            withdrawalPolicy == WithdrawalPolicy.VAULT_MATURITY &&
            !allowDepositsAfterLock &&
            _tranches.length > 0
        ) {
            revert DepositsLocked();
        }

        uint64 unlockAt = 0;
        if (withdrawalPolicy == WithdrawalPolicy.VAULT_MATURITY) {
            unlockAt = vaultMaturityAt;
        } else if (withdrawalPolicy == WithdrawalPolicy.DEPOSIT_MATURITY) {
            unlockAt = uint64(block.timestamp) + defaultLockDuration;
        }

        // Interactions first to measure exact received tokens (handles fee-on-transfer safely)
        uint256 balanceBefore = asset.balanceOf(address(this));
        asset.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = asset.balanceOf(address(this)) - balanceBefore;
        if (received == 0) revert ZeroAmount();

        // Effects
        trancheId = _tranches.length;
        _tranches.push(DepositTranche({
            principal: received,
            withdrawn: 0,
            depositedAt: uint64(block.timestamp),
            unlockAt: unlockAt
        }));

        totalPrincipalDeposited += received;
        depositorPrincipal[msg.sender] += received;
        schedule.recordedContributions += 1;

        emit Deposited(msg.sender, trancheId, received, unlockAt, schedule.recordedContributions);
    }

    /**
     * @notice Withdraw `amount` of eligible principal to `recipient`.
     *         - FLEXIBLE: anytime up to active principal.
     *         - VAULT_MATURITY: only when `block.timestamp >= vaultMaturityAt`.
     *         - DEPOSIT_MATURITY: only from matured tranches (FIFO), never touching immature tranches.
     */
    function withdraw(uint256 amount, address recipient)
        external
        onlyOwner
        whenNotPaused
        nonReentrant
    {
        if (recipient == address(0)) revert InvalidAddress();
        if (amount == 0) revert ZeroAmount();

        uint256 available = _eligiblePrincipalRaw();
        if (withdrawalPolicy == WithdrawalPolicy.VAULT_MATURITY && block.timestamp < vaultMaturityAt) {
            revert VaultNotMatured(vaultMaturityAt, uint64(block.timestamp));
        }
        if (amount > available) {
            revert InsufficientAvailableBalance(amount, available);
        }

        _consumeEligiblePrincipal(amount);
        totalPrincipalWithdrawn += amount;
        if (depositorPrincipal[msg.sender] >= amount) {
            depositorPrincipal[msg.sender] -= amount;
        } else {
            depositorPrincipal[msg.sender] = 0;
        }

        asset.safeTransfer(recipient, amount);
        emit Withdrawn(recipient, amount, activePrincipal());
    }

    /**
     * @notice Withdraw up to `amount` from a specific matured tranche.
     */
    function withdrawTranche(uint256 trancheId, uint256 amount, address recipient)
        external
        onlyOwner
        whenNotPaused
        nonReentrant
    {
        if (recipient == address(0)) revert InvalidAddress();
        if (amount == 0) revert ZeroAmount();
        if (trancheId >= _tranches.length) revert InvalidTranche();

        if (withdrawalPolicy == WithdrawalPolicy.VAULT_MATURITY && block.timestamp < vaultMaturityAt) {
            revert VaultNotMatured(vaultMaturityAt, uint64(block.timestamp));
        }

        DepositTranche storage t = _tranches[trancheId];
        if (withdrawalPolicy == WithdrawalPolicy.DEPOSIT_MATURITY && block.timestamp < t.unlockAt) {
            revert TrancheNotMatured(trancheId, t.unlockAt, uint64(block.timestamp));
        }

        uint256 trancheAvailable = t.principal - t.withdrawn;
        if (amount > trancheAvailable) {
            revert InsufficientAvailableBalance(amount, trancheAvailable);
        }

        t.withdrawn += amount;
        totalPrincipalWithdrawn += amount;
        if (depositorPrincipal[msg.sender] >= amount) {
            depositorPrincipal[msg.sender] -= amount;
        } else {
            depositorPrincipal[msg.sender] = 0;
        }

        asset.safeTransfer(recipient, amount);
        emit TrancheWithdrawn(trancheId, recipient, amount, trancheAvailable - amount);
    }

    /**
     * @notice Emergency exit for eligible (flexible or already-matured) principal even if paused or closed.
     *         Cannot bypass active maturity locks.
     */
    function emergencyExit(address recipient) external onlyOwner nonReentrant returns (uint256 exitedAmount) {
        if (recipient == address(0)) revert InvalidAddress();
        if (withdrawalPolicy == WithdrawalPolicy.VAULT_MATURITY && block.timestamp < vaultMaturityAt) {
            revert VaultNotMatured(vaultMaturityAt, uint64(block.timestamp));
        }

        exitedAmount = _eligiblePrincipalRaw();
        if (exitedAmount == 0) revert ZeroAmount();

        _consumeEligiblePrincipal(exitedAmount);
        totalPrincipalWithdrawn += exitedAmount;
        if (depositorPrincipal[msg.sender] >= exitedAmount) {
            depositorPrincipal[msg.sender] -= exitedAmount;
        } else {
            depositorPrincipal[msg.sender] = 0;
        }

        asset.safeTransfer(recipient, exitedAmount);
        emit EmergencyExited(recipient, exitedAmount);
    }

    function extendMaturity(uint64 newMaturityAt) external onlyOwner {
        if (isClosed) revert VaultIsClosed();
        if (withdrawalPolicy != WithdrawalPolicy.VAULT_MATURITY) revert InvalidConfiguration();
        if (
            newMaturityAt <= vaultMaturityAt ||
            newMaturityAt <= block.timestamp ||
            newMaturityAt > uint64(block.timestamp) + MAX_LOCK_DURATION
        ) revert InvalidConfiguration();
        uint64 old = vaultMaturityAt;
        vaultMaturityAt = newMaturityAt;
        emit MaturityExtended(old, newMaturityAt);
    }

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    function closeVault() external onlyOwner {
        if (activePrincipal() != 0) revert ActivePrincipalRemaining();
        isClosed = true;
        emit VaultClosed(msg.sender, block.timestamp);
    }

    function renounceOwnership() public pure override {
        revert OwnershipCannotBeRenounced();
    }

    // ── View & Accounting Helpers ────────────────────────────────────────────

    function activePrincipal() public view returns (uint256) {
        return totalPrincipalDeposited - totalPrincipalWithdrawn;
    }

    /**
     * @notice Returns currently withdrawable principal.
     *         Returns 0 when paused so impaired/paused contracts never report normal availability.
     */
    function withdrawableAmount() public view returns (uint256) {
        if (paused()) return 0;
        return _eligiblePrincipalRaw();
    }

    /**
     * @notice Returns principal eligible for `emergencyExit` (honors maturity locks, ignores pause).
     */
    function emergencyWithdrawableAmount() external view returns (uint256) {
        return _eligiblePrincipalRaw();
    }

    function allocationStrategy() external pure returns (string memory) {
        return "idle";
    }

    function trancheCount() external view returns (uint256) {
        return _tranches.length;
    }

    function getTranche(uint256 trancheId) external view returns (DepositTranche memory) {
        if (trancheId >= _tranches.length) revert InvalidTranche();
        return _tranches[trancheId];
    }

    function _eligiblePrincipalRaw() internal view returns (uint256 eligible) {
        if (withdrawalPolicy == WithdrawalPolicy.FLEXIBLE) {
            return activePrincipal();
        }
        if (withdrawalPolicy == WithdrawalPolicy.VAULT_MATURITY) {
            return block.timestamp >= vaultMaturityAt ? activePrincipal() : 0;
        }
        // DEPOSIT_MATURITY
        uint256 len = _tranches.length;
        for (uint256 i = 0; i < len; ++i) {
            DepositTranche storage t = _tranches[i];
            if (block.timestamp >= t.unlockAt) {
                eligible += (t.principal - t.withdrawn);
            }
        }
    }

    function _consumeEligiblePrincipal(uint256 amount) internal {
        uint256 remaining = amount;
        uint256 len = _tranches.length;
        for (uint256 i = 0; i < len && remaining > 0; ++i) {
            DepositTranche storage t = _tranches[i];
            if (
                withdrawalPolicy == WithdrawalPolicy.DEPOSIT_MATURITY &&
                block.timestamp < t.unlockAt
            ) {
                continue;
            }
            uint256 avail = t.principal - t.withdrawn;
            if (avail == 0) continue;
            uint256 take = avail >= remaining ? remaining : avail;
            t.withdrawn += take;
            remaining -= take;
        }
    }
}
