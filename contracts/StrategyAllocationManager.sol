// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "./interfaces/IStrategyAdapter.sol";
import "./MaonoStrategyRegistry.sol";

interface IMaonoVaultFactoryCheck {
    function isLegitimateVault(address vault) external view returns (bool);
}

interface IVaultAssetCheck {
    function asset() external view returns (address);
}

/**
 * @title StrategyAllocationManager
 * @notice Per-vault curated strategy allocation, bounded-approval capital movement,
 *         rebalancing, emergency recovery, and conservative NAV/liquidity accounting (Phase 1 / 1.1).
 * @dev Custody model:
 *      - Each vault retains ownership of its idle underlying ERC-20 balance.
 *      - Manager pulls exact `assets` from `vault` only during `allocateToStrategy`,
 *        grants exact single-use approval to the approved adapter, calls `deposit`,
 *        verifies the exact token transfer, and immediately resets approval to 0.
 *      - Withdrawals and emergency recoveries transfer directly from adapter -> `vault`
 *        and verify actual `balanceOf(vault)` deltas.
 */
contract StrategyAllocationManager is AccessControl, ReentrancyGuard {
    using SafeERC20 for IERC20;

    bytes32 public constant ALLOCATOR_ROLE = keccak256("ALLOCATOR_ROLE");
    bytes32 public constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");

    uint16 public constant MAX_BPS = 10_000;

    MaonoStrategyRegistry public immutable registry;
    address public vaultFactory;

    struct VaultConfig {
        address asset;
        uint256 chainId;
        uint16 minIdleReserveBps;
        bool deploymentsPaused;
        bool initialized;
        address allocator;
        bytes32[] strategyIds;
        uint256 realizedYield;
        uint256 realizedLoss;
    }

    struct StrategyAllocation {
        uint16 targetBps;
        uint256 deployedPrincipal;
        bool configured;
        bool inVaultList;
    }

    struct VaultAccountingSnapshot {
        uint256 idleAssets;
        uint256 totalDeployedPrincipal;
        uint256 verifiedDeployedNav;
        uint256 totalNav;
        uint256 immediatelyWithdrawableAssets;
        uint256 impairedOrUnverifiedAssets;
        int256 unrealizedDelta;
        uint256 realizedYield;
        uint256 realizedLoss;
        bool hasValuationFailure;
    }

    mapping(address => VaultConfig) private _vaultConfigs;
    mapping(address => mapping(bytes32 => StrategyAllocation)) private _allocations;
    mapping(address => mapping(bytes32 => bool)) public strategyImpaired;
    mapping(address => mapping(bytes32 => bytes32)) public strategyImpairmentReason;

    event VaultInitialized(address indexed vault, address indexed asset, uint256 chainId, uint16 minIdleReserveBps, address allocator);
    event VaultFactoryUpdated(address indexed oldFactory, address indexed newFactory);
    event VaultAllocatorUpdated(address indexed vault, address indexed oldAllocator, address indexed newAllocator);
    event TargetAllocationsUpdated(address indexed vault, bytes32[] strategyIds, uint16[] targetBps);
    event MinIdleReserveUpdated(address indexed vault, uint16 oldBps, uint16 newBps);
    event CapitalAllocated(address indexed vault, bytes32 indexed strategyId, address indexed adapter, uint256 requestedAssets, uint256 deployedAssets);
    event CapitalWithdrawn(
        address indexed vault,
        bytes32 indexed strategyId,
        address indexed adapter,
        uint256 requestedAssets,
        uint256 withdrawnAssets,
        uint256 principalReturned,
        uint256 realizedYieldDelta,
        uint256 realizedLossDelta
    );
    event Rebalanced(address indexed vault, bytes32 indexed fromStrategyId, bytes32 indexed toStrategyId, uint256 withdrawnAssets, uint256 deployedAssets);
    event DeploymentsPauseChanged(address indexed vault, bool paused);
    event EmergencyRecovered(address indexed vault, bytes32 indexed strategyId, address indexed adapter, uint256 recoveredAssets, uint256 realizedLoss);
    event StrategyImpairmentFlagged(address indexed vault, bytes32 indexed strategyId, bytes32 reason);
    event StrategyImpairmentCleared(address indexed vault, bytes32 indexed strategyId, uint256 verifiedValue, uint256 remainingPrincipal);
    event LiquiditySourced(address indexed vault, uint256 requestedShortfall, uint256 sourcedAssets);
    event LiquiditySourcingSkipped(address indexed vault, bytes32 indexed strategyId, bytes32 reason);

    error ZeroAddress();
    error VaultAlreadyInitialized(address vault);
    error VaultNotInitialized(address vault);
    error VaultNotRegisteredInFactory(address vault);
    error VaultAssetMismatch(address expected, address actual);
    error AdapterTransferMismatch(uint256 expected, uint256 actual);
    error InvalidBps(uint16 bps);
    error UnauthorizedVaultOperator(address caller, address vault);
    error LengthMismatch();
    error DuplicateStrategy(bytes32 strategyId);
    error StrategyNotApproved(bytes32 strategyId, address asset, uint256 chainId);
    error TargetExceedsStrategyMax(bytes32 strategyId, uint16 targetBps, uint16 maxAllowedBps);
    error AllocationExceedsReserveBound(uint256 totalTargetBps, uint16 minIdleReserveBps, uint16 maxBps);
    error DeploymentsPaused(address vault);
    error AdapterNotActive(bytes32 strategyId);
    error ZeroAmount();
    error InsufficientIdleLiquidity(uint256 requested, uint256 available);
    error IdleReserveViolated(uint256 idleAfter, uint256 minRequiredIdle);
    error AllocationCapViolated(bytes32 strategyId, uint256 deployedAfter, uint256 maxAllowedAssets);
    error ValuationFailureBlocksAllocation(address vault);
    error InvalidRebalanceTargets();
    error StrategyStillImpaired(bytes32 strategyId, bytes32 reason);
    error OnlySelf();

    constructor(address admin, address _registry) {
        if (admin == address(0) || _registry == address(0)) revert ZeroAddress();
        registry = MaonoStrategyRegistry(_registry);
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ALLOCATOR_ROLE, admin);
        _grantRole(GUARDIAN_ROLE, admin);
    }

    modifier onlyVaultAllocator(address vault) {
        VaultConfig storage cfg = _requireVault(vault);
        if (!hasRole(ALLOCATOR_ROLE, msg.sender) && msg.sender != cfg.allocator) {
            revert UnauthorizedVaultOperator(msg.sender, vault);
        }
        _;
    }

    modifier onlyVaultGuardianOrAdmin(address vault) {
        VaultConfig storage cfg = _requireVault(vault);
        if (
            !hasRole(GUARDIAN_ROLE, msg.sender) &&
            !hasRole(DEFAULT_ADMIN_ROLE, msg.sender) &&
            msg.sender != cfg.allocator
        ) {
            revert UnauthorizedVaultOperator(msg.sender, vault);
        }
        _;
    }

    function setVaultFactory(address _vaultFactory) external onlyRole(DEFAULT_ADMIN_ROLE) {
        address old = vaultFactory;
        vaultFactory = _vaultFactory;
        emit VaultFactoryUpdated(old, _vaultFactory);
    }

    function initializeVault(
        address vault,
        address asset,
        uint16 minIdleReserveBps,
        address vaultAllocator
    ) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (vault == address(0) || asset == address(0) || vaultAllocator == address(0)) revert ZeroAddress();
        if (_vaultConfigs[vault].initialized) revert VaultAlreadyInitialized(vault);
        if (minIdleReserveBps > MAX_BPS) revert InvalidBps(minIdleReserveBps);
        if (vaultFactory != address(0) && !IMaonoVaultFactoryCheck(vaultFactory).isLegitimateVault(vault)) {
            revert VaultNotRegisteredInFactory(vault);
        }
        address vaultAsset = IVaultAssetCheck(vault).asset();
        if (vaultAsset != asset) revert VaultAssetMismatch(asset, vaultAsset);

        VaultConfig storage cfg = _vaultConfigs[vault];
        cfg.asset = asset;
        cfg.chainId = block.chainid;
        cfg.minIdleReserveBps = minIdleReserveBps;
        cfg.initialized = true;
        cfg.allocator = vaultAllocator;

        emit VaultInitialized(vault, asset, block.chainid, minIdleReserveBps, vaultAllocator);
    }

    function setVaultAllocator(address vault, address newAllocator) external onlyVaultAllocator(vault) {
        if (newAllocator == address(0)) revert ZeroAddress();
        VaultConfig storage cfg = _requireVault(vault);
        address old = cfg.allocator;
        cfg.allocator = newAllocator;
        emit VaultAllocatorUpdated(vault, old, newAllocator);
    }

    function setMinIdleReserveBps(address vault, uint16 newMinIdleReserveBps) external onlyVaultAllocator(vault) {
        if (newMinIdleReserveBps > MAX_BPS) revert InvalidBps(newMinIdleReserveBps);
        VaultConfig storage cfg = _requireVault(vault);
        uint256 totalTargetBps = 0;
        for (uint256 i = 0; i < cfg.strategyIds.length; ++i) {
            totalTargetBps += _allocations[vault][cfg.strategyIds[i]].targetBps;
        }
        if (totalTargetBps + newMinIdleReserveBps > MAX_BPS) {
            revert AllocationExceedsReserveBound(totalTargetBps, newMinIdleReserveBps, MAX_BPS);
        }
        uint16 oldBps = cfg.minIdleReserveBps;
        cfg.minIdleReserveBps = newMinIdleReserveBps;
        emit MinIdleReserveUpdated(vault, oldBps, newMinIdleReserveBps);
    }

    function setTargetAllocations(
        address vault,
        bytes32[] calldata strategyIds,
        uint16[] calldata targetBpsList
    ) external onlyVaultAllocator(vault) {
        VaultConfig storage cfg = _requireVault(vault);
        if (strategyIds.length != targetBpsList.length) revert LengthMismatch();

        // Reset targetBps for existing strategies while retaining any with deployedPrincipal > 0
        for (uint256 i = 0; i < cfg.strategyIds.length; ++i) {
            _allocations[vault][cfg.strategyIds[i]].targetBps = 0;
        }

        uint256 totalTargetBps = 0;
        for (uint256 i = 0; i < strategyIds.length; ++i) {
            bytes32 sid = strategyIds[i];
            uint16 targetBps = targetBpsList[i];

            for (uint256 j = 0; j < i; ++j) {
                if (strategyIds[j] == sid) revert DuplicateStrategy(sid);
            }

            if (!registry.isStrategyApproved(sid, cfg.asset, cfg.chainId)) {
                revert StrategyNotApproved(sid, cfg.asset, cfg.chainId);
            }
            MaonoStrategyRegistry.StrategyRecord memory rec = registry.getStrategy(sid);
            if (targetBps > rec.maxAllocationBps) {
                revert TargetExceedsStrategyMax(sid, targetBps, rec.maxAllocationBps);
            }

            totalTargetBps += targetBps;
            StrategyAllocation storage alloc = _allocations[vault][sid];
            alloc.targetBps = targetBps;
            alloc.configured = true;
            if (!alloc.inVaultList) {
                alloc.inVaultList = true;
                cfg.strategyIds.push(sid);
            }
        }

        if (totalTargetBps + cfg.minIdleReserveBps > MAX_BPS) {
            revert AllocationExceedsReserveBound(totalTargetBps, cfg.minIdleReserveBps, MAX_BPS);
        }

        emit TargetAllocationsUpdated(vault, strategyIds, targetBpsList);
    }

    function allocateToStrategy(
        address vault,
        bytes32 strategyId,
        uint256 assets
    ) external nonReentrant onlyVaultAllocator(vault) returns (uint256 deployedAssets) {
        return _allocateToStrategy(vault, strategyId, assets);
    }

    function withdrawFromStrategy(
        address vault,
        bytes32 strategyId,
        uint256 assets
    ) external nonReentrant onlyVaultAllocator(vault) returns (uint256 withdrawnAssets) {
        return _withdrawFromStrategy(vault, strategyId, assets);
    }

    function rebalance(
        address vault,
        bytes32 fromStrategyId,
        bytes32 toStrategyId,
        uint256 assets
    ) external nonReentrant onlyVaultAllocator(vault) returns (uint256 withdrawnAssets, uint256 deployedAssets) {
        if (fromStrategyId == toStrategyId) revert InvalidRebalanceTargets();
        withdrawnAssets = _withdrawFromStrategy(vault, fromStrategyId, assets);
        deployedAssets = _allocateToStrategy(vault, toStrategyId, withdrawnAssets);
        emit Rebalanced(vault, fromStrategyId, toStrategyId, withdrawnAssets, deployedAssets);
    }

    function pauseVaultDeployments(address vault) external onlyVaultGuardianOrAdmin(vault) {
        VaultConfig storage cfg = _requireVault(vault);
        cfg.deploymentsPaused = true;
        emit DeploymentsPauseChanged(vault, true);
    }

    function unpauseVaultDeployments(address vault) external onlyRole(DEFAULT_ADMIN_ROLE) {
        VaultConfig storage cfg = _requireVault(vault);
        cfg.deploymentsPaused = false;
        emit DeploymentsPauseChanged(vault, false);
    }

    function emergencyRecoverFromStrategy(
        address vault,
        bytes32 strategyId
    ) external nonReentrant onlyVaultGuardianOrAdmin(vault) returns (uint256 recoveredAssets) {
        VaultConfig storage cfg = _requireVault(vault);
        MaonoStrategyRegistry.StrategyRecord memory rec = registry.getStrategy(strategyId);
        StrategyAllocation storage alloc = _allocations[vault][strategyId];

        IERC20 token = IERC20(cfg.asset);
        uint256 vaultBalBefore = token.balanceOf(vault);
        uint256 reportedRecovered = IStrategyAdapter(rec.adapter).emergencyWithdraw(vault);
        uint256 vaultBalAfter = token.balanceOf(vault);
        recoveredAssets = vaultBalAfter >= vaultBalBefore ? vaultBalAfter - vaultBalBefore : 0;
        if (recoveredAssets < reportedRecovered) {
            revert AdapterTransferMismatch(reportedRecovered, recoveredAssets);
        }

        uint256 principal = alloc.deployedPrincipal;
        uint256 realizedLoss = 0;

        if (recoveredAssets >= principal) {
            cfg.realizedYield += recoveredAssets - principal;
            registry.recordCapitalWithdrawn(strategyId, principal);
        } else {
            realizedLoss = principal - recoveredAssets;
            cfg.realizedLoss += realizedLoss;
            registry.recordCapitalWithdrawn(strategyId, principal);
        }
        alloc.deployedPrincipal = 0;
        strategyImpaired[vault][strategyId] = false;
        strategyImpairmentReason[vault][strategyId] = bytes32(0);

        emit EmergencyRecovered(vault, strategyId, rec.adapter, recoveredAssets, realizedLoss);
    }

    function flagStrategyImpairment(
        address vault,
        bytes32 strategyId,
        bytes32 reason
    ) external onlyVaultGuardianOrAdmin(vault) {
        registry.getStrategy(strategyId);
        strategyImpaired[vault][strategyId] = true;
        strategyImpairmentReason[vault][strategyId] = reason;
        emit StrategyImpairmentFlagged(vault, strategyId, reason);
    }

    function verifyAndClearStrategyImpairment(
        address vault,
        bytes32 strategyId
    ) external onlyVaultGuardianOrAdmin(vault) {
        if (!strategyImpaired[vault][strategyId]) return;
        MaonoStrategyRegistry.StrategyRecord memory rec = registry.getStrategy(strategyId);
        if (rec.status == MaonoStrategyRegistry.RegistryStatus.EmergencyDisabled) {
            revert StrategyStillImpaired(strategyId, "REGISTRY_EMERGENCY_DISABLED");
        }
        StrategyAllocation storage alloc = _allocations[vault][strategyId];
        uint256 verifiedValue = 0;
        if (alloc.deployedPrincipal > 0) {
            if (rec.status != MaonoStrategyRegistry.RegistryStatus.Enabled) {
                revert StrategyStillImpaired(strategyId, "REGISTRY_NOT_ENABLED");
            }
            IStrategyAdapter adapter = IStrategyAdapter(rec.adapter);
            if (adapter.strategyStatus() != IStrategyAdapter.StrategyStatus.Active) {
                revert StrategyStillImpaired(strategyId, "ADAPTER_NOT_ACTIVE");
            }
            (uint256 posVal, , bool isFresh) = adapter.positionValue();
            if (!isFresh || posVal == 0) {
                revert StrategyStillImpaired(strategyId, "VALUATION_NOT_FRESH");
            }
            adapter.withdrawableLiquidity();
            verifiedValue = posVal;
        }
        strategyImpaired[vault][strategyId] = false;
        strategyImpairmentReason[vault][strategyId] = bytes32(0);
        emit StrategyImpairmentCleared(vault, strategyId, verifiedValue, alloc.deployedPrincipal);
    }

    function sourceLiquidityForVault(uint256 requiredShortfall)
        external
        nonReentrant
        returns (uint256 sourcedAssets)
    {
        address vault = msg.sender;
        VaultConfig storage cfg = _requireVault(vault);
        if (requiredShortfall == 0) return 0;

        uint256 remaining = requiredShortfall;
        for (uint256 i = 0; i < cfg.strategyIds.length && remaining > 0; ++i) {
            bytes32 sid = cfg.strategyIds[i];
            StrategyAllocation storage alloc = _allocations[vault][sid];
            if (alloc.deployedPrincipal == 0 || strategyImpaired[vault][sid]) continue;

            MaonoStrategyRegistry.StrategyRecord memory rec = registry.getStrategy(sid);
            if (rec.status == MaonoStrategyRegistry.RegistryStatus.EmergencyDisabled) continue;

            IStrategyAdapter adapter = IStrategyAdapter(rec.adapter);
            bool active = false;
            try adapter.strategyStatus() returns (IStrategyAdapter.StrategyStatus st) {
                active = (st == IStrategyAdapter.StrategyStatus.Active);
            } catch {}
            if (!active) continue;

            uint256 liq = 0;
            uint256 posVal = 0;
            bool isFresh = false;
            try adapter.withdrawableLiquidity() returns (uint256 l) {
                liq = l;
            } catch {
                continue;
            }
            try adapter.positionValue() returns (uint256 v, uint256, bool f) {
                posVal = v;
                isFresh = f;
            } catch {
                continue;
            }
            if (!isFresh || posVal == 0 || liq == 0) continue;

            uint256 maxSafePull = liq < posVal ? liq : posVal;
            uint256 toPull = remaining < maxSafePull ? remaining : maxSafePull;

            try this.tryWithdrawStrategyForLiquidity(vault, sid, toPull) returns (uint256 pulled) {
                sourcedAssets += pulled;
                remaining = pulled >= remaining ? 0 : remaining - pulled;
            } catch {
                strategyImpaired[vault][sid] = true;
                strategyImpairmentReason[vault][sid] = "LIQUIDITY_SOURCING_FAILED";
                emit LiquiditySourcingSkipped(vault, sid, "LIQUIDITY_SOURCING_FAILED");
                emit StrategyImpairmentFlagged(vault, sid, "LIQUIDITY_SOURCING_FAILED");
            }
        }

        emit LiquiditySourced(vault, requiredShortfall, sourcedAssets);
    }

    function tryWithdrawStrategyForLiquidity(
        address vault,
        bytes32 strategyId,
        uint256 assets
    ) external returns (uint256) {
        if (msg.sender != address(this)) revert OnlySelf();
        return _withdrawFromStrategy(vault, strategyId, assets);
    }

    function isVaultInitialized(address vault) external view returns (bool) {
        return _vaultConfigs[vault].initialized;
    }

    function getVaultAsset(address vault) external view returns (address) {
        return _requireVault(vault).asset;
    }

    function getVaultConfig(address vault) external view returns (VaultConfig memory) {
        return _requireVault(vault);
    }

    function getStrategyAllocation(address vault, bytes32 strategyId) external view returns (StrategyAllocation memory) {
        return _allocations[vault][strategyId];
    }

    function getVaultAccounting(address vault) public view returns (VaultAccountingSnapshot memory snap) {
        VaultConfig storage cfg = _requireVault(vault);
        snap.idleAssets = IERC20(cfg.asset).balanceOf(vault);
        snap.immediatelyWithdrawableAssets = snap.idleAssets;
        snap.realizedYield = cfg.realizedYield;
        snap.realizedLoss = cfg.realizedLoss;

        uint256 verifiedPrincipal = 0;

        for (uint256 i = 0; i < cfg.strategyIds.length; ++i) {
            bytes32 sid = cfg.strategyIds[i];
            StrategyAllocation storage alloc = _allocations[vault][sid];
            uint256 principal = alloc.deployedPrincipal;
            snap.totalDeployedPrincipal += principal;

            MaonoStrategyRegistry.StrategyRecord memory rec = registry.getStrategy(sid);
            if (principal == 0 && !strategyImpaired[vault][sid] && rec.status != MaonoStrategyRegistry.RegistryStatus.Enabled) {
                continue;
            }

            if (strategyImpaired[vault][sid]) {
                snap.hasValuationFailure = true;
                snap.impairedOrUnverifiedAssets += principal;
                continue;
            }

            IStrategyAdapter adapter = IStrategyAdapter(rec.adapter);
            bool impairedByStatus = rec.status == MaonoStrategyRegistry.RegistryStatus.EmergencyDisabled;
            if (!impairedByStatus) {
                try adapter.strategyStatus() returns (IStrategyAdapter.StrategyStatus st) {
                    if (
                        st == IStrategyAdapter.StrategyStatus.Impaired ||
                        st == IStrategyAdapter.StrategyStatus.EmergencyDisabled
                    ) {
                        impairedByStatus = true;
                    }
                } catch {
                    impairedByStatus = true;
                }
            }

            if (impairedByStatus) {
                snap.hasValuationFailure = true;
                snap.impairedOrUnverifiedAssets += principal;
                continue;
            }

            try adapter.positionValue() returns (uint256 posVal, uint256, bool isFresh) {
                if (!isFresh) {
                    snap.hasValuationFailure = true;
                    snap.impairedOrUnverifiedAssets += principal;
                    continue;
                }
                snap.verifiedDeployedNav += posVal;
                verifiedPrincipal += principal;

                try adapter.withdrawableLiquidity() returns (uint256 liq) {
                    snap.immediatelyWithdrawableAssets += liq < posVal ? liq : posVal;
                } catch {
                    snap.hasValuationFailure = true;
                }
            } catch {
                snap.hasValuationFailure = true;
                snap.impairedOrUnverifiedAssets += principal;
            }
        }

        snap.totalNav = snap.idleAssets + snap.verifiedDeployedNav;
        snap.unrealizedDelta = int256(snap.verifiedDeployedNav) - int256(verifiedPrincipal);
    }

    function _allocateToStrategy(
        address vault,
        bytes32 strategyId,
        uint256 assets
    ) internal returns (uint256 deployedAssets) {
        if (assets == 0) revert ZeroAmount();
        VaultConfig storage cfg = _requireVault(vault);
        if (cfg.deploymentsPaused) revert DeploymentsPaused(vault);
        if (!registry.isStrategyApproved(strategyId, cfg.asset, cfg.chainId)) {
            revert StrategyNotApproved(strategyId, cfg.asset, cfg.chainId);
        }

        MaonoStrategyRegistry.StrategyRecord memory rec = registry.getStrategy(strategyId);
        IStrategyAdapter adapter = IStrategyAdapter(rec.adapter);
        if (adapter.strategyStatus() != IStrategyAdapter.StrategyStatus.Active) {
            revert AdapterNotActive(strategyId);
        }

        VaultAccountingSnapshot memory snap = getVaultAccounting(vault);
        if (snap.hasValuationFailure) revert ValuationFailureBlocksAllocation(vault);
        if (assets > snap.idleAssets) revert InsufficientIdleLiquidity(assets, snap.idleAssets);

        // Ceiling division for minimum idle reserve so rounding never weakens the reserve floor
        uint256 minRequiredIdle = cfg.minIdleReserveBps == 0
            ? 0
            : (snap.totalNav * cfg.minIdleReserveBps + MAX_BPS - 1) / MAX_BPS;
        uint256 idleAfter = snap.idleAssets - assets;
        if (idleAfter < minRequiredIdle) revert IdleReserveViolated(idleAfter, minRequiredIdle);

        StrategyAllocation storage alloc = _allocations[vault][strategyId];
        uint16 effectiveCapBps = alloc.configured && alloc.targetBps < rec.maxAllocationBps
            ? alloc.targetBps
            : rec.maxAllocationBps;
        // Floor division for max allocation so rounding never exceeds the cap
        uint256 maxAllowedAssets = (snap.totalNav * effectiveCapBps) / MAX_BPS;
        uint256 deployedAfter = alloc.deployedPrincipal + assets;
        if (deployedAfter > maxAllowedAssets) {
            revert AllocationCapViolated(strategyId, deployedAfter, maxAllowedAssets);
        }

        // Bounded single-use approval: pull exact `assets` from vault, approve adapter, deposit, verify exact pull, reset to 0
        IERC20 token = IERC20(cfg.asset);
        uint256 managerBalBefore = token.balanceOf(address(this));
        token.safeTransferFrom(vault, address(this), assets);
        uint256 pulledFromVault = token.balanceOf(address(this)) - managerBalBefore;
        if (pulledFromVault != assets) revert AdapterTransferMismatch(assets, pulledFromVault);

        token.forceApprove(rec.adapter, assets);
        deployedAssets = adapter.deposit(assets);
        token.forceApprove(rec.adapter, 0);

        uint256 managerBalAfter = token.balanceOf(address(this));
        uint256 sentToAdapter = (managerBalBefore + pulledFromVault) - managerBalAfter;
        if (sentToAdapter != assets || deployedAssets != assets) {
            revert AdapterTransferMismatch(assets, sentToAdapter);
        }

        alloc.deployedPrincipal += deployedAssets;
        if (!alloc.inVaultList) {
            alloc.inVaultList = true;
            cfg.strategyIds.push(strategyId);
        }
        registry.recordCapitalDeployed(strategyId, deployedAssets);

        emit CapitalAllocated(vault, strategyId, rec.adapter, assets, deployedAssets);
    }

    function _withdrawFromStrategy(
        address vault,
        bytes32 strategyId,
        uint256 assets
    ) internal returns (uint256 withdrawnAssets) {
        if (assets == 0) revert ZeroAmount();
        VaultConfig storage cfg = _requireVault(vault);
        MaonoStrategyRegistry.StrategyRecord memory rec = registry.getStrategy(strategyId);
        StrategyAllocation storage alloc = _allocations[vault][strategyId];

        uint256 principalBefore = alloc.deployedPrincipal;

        // Read pre-withdrawal position valuation (if fresh) for pro-rata cost-basis calculation
        uint256 prePosVal = 0;
        bool hasFreshValuation = false;
        try IStrategyAdapter(rec.adapter).positionValue() returns (uint256 posVal, uint256, bool isFresh) {
            if (isFresh && posVal > 0) {
                prePosVal = posVal;
                hasFreshValuation = true;
            }
        } catch {}

        IERC20 token = IERC20(cfg.asset);
        uint256 vaultBalBefore = token.balanceOf(vault);
        uint256 reportedWithdrawn = IStrategyAdapter(rec.adapter).withdraw(assets, vault);
        uint256 vaultBalAfter = token.balanceOf(vault);
        withdrawnAssets = vaultBalAfter >= vaultBalBefore ? vaultBalAfter - vaultBalBefore : 0;

        if (withdrawnAssets < reportedWithdrawn || withdrawnAssets == 0) {
            revert AdapterTransferMismatch(reportedWithdrawn, withdrawnAssets);
        }

        uint256 principalReturned = 0;
        uint256 realizedYieldDelta = 0;
        uint256 realizedLossDelta = 0;

        if (principalBefore > 0) {
            if (hasFreshValuation) {
                if (withdrawnAssets >= prePosVal) {
                    // Full exit (or over-delivery) against known position value
                    principalReturned = principalBefore;
                    if (withdrawnAssets >= principalBefore) {
                        realizedYieldDelta = withdrawnAssets - principalBefore;
                    } else {
                        realizedLossDelta = principalBefore - withdrawnAssets;
                    }
                } else {
                    // Pro-rata average cost basis for partial withdrawal
                    uint256 costBasisSlice = (principalBefore * withdrawnAssets) / prePosVal;
                    if (costBasisSlice > principalBefore) costBasisSlice = principalBefore;
                    if (withdrawnAssets >= costBasisSlice) {
                        principalReturned = costBasisSlice;
                        realizedYieldDelta = withdrawnAssets - costBasisSlice;
                    } else {
                        principalReturned = costBasisSlice;
                        realizedLossDelta = costBasisSlice - withdrawnAssets;
                    }
                }
            } else {
                // Conservative cost-recovery fallback when fresh valuation is unavailable
                if (withdrawnAssets >= principalBefore) {
                    principalReturned = principalBefore;
                    realizedYieldDelta = withdrawnAssets - principalBefore;
                } else {
                    principalReturned = withdrawnAssets;
                }
            }

            alloc.deployedPrincipal = principalBefore - principalReturned;
            cfg.realizedYield += realizedYieldDelta;
            cfg.realizedLoss += realizedLossDelta;
            registry.recordCapitalWithdrawn(strategyId, principalReturned);
        } else {
            realizedYieldDelta = withdrawnAssets;
            cfg.realizedYield += realizedYieldDelta;
        }

        emit CapitalWithdrawn(
            vault,
            strategyId,
            rec.adapter,
            assets,
            withdrawnAssets,
            principalReturned,
            realizedYieldDelta,
            realizedLossDelta
        );
    }

    function _requireVault(address vault) internal view returns (VaultConfig storage cfg) {
        cfg = _vaultConfigs[vault];
        if (!cfg.initialized) revert VaultNotInitialized(vault);
    }
}
