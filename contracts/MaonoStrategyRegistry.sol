// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "./interfaces/IStrategyAdapter.sol";

/**
 * @title MaonoStrategyRegistry
 * @notice Mtaa-curated registry of approved MaonoVault strategy adapters (Phase 1).
 * @dev Leaves the legacy Investment Club `StrategyRegistry.sol` untouched while
 *      providing strict adapter-level curation:
 *      - Chain and asset compatibility verified against the adapter on registration
 *      - Duplicate strategyId and adapter address prevention
 *      - Enabled / Disabled / EmergencyDisabled lifecycle
 *      - Cannot silently replace an adapter while capital is still deployed
 */
contract MaonoStrategyRegistry is AccessControl {
    bytes32 public constant CURATOR_ROLE = keccak256("CURATOR_ROLE");
    bytes32 public constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");
    bytes32 public constant ALLOCATION_MANAGER_ROLE = keccak256("ALLOCATION_MANAGER_ROLE");

    uint16 public constant MAX_BPS = 10_000;

    enum RegistryStatus {
        Enabled,
        Disabled,
        EmergencyDisabled
    }

    enum RiskTier {
        Low,
        Medium,
        High
    }

    struct StrategyRecord {
        bytes32 strategyId;
        address adapter;
        address asset;
        uint256 chainId;
        bytes32 protocolId;
        string version;
        RiskTier riskTier;
        uint16 maxAllocationBps;
        RegistryStatus status;
        uint64 registeredAt;
        uint64 updatedAt;
    }

    mapping(bytes32 => StrategyRecord) private _strategies;
    mapping(address => bytes32) public strategyIdByAdapter;
    mapping(bytes32 => uint256) public deployedCapitalByStrategy;
    bytes32[] private _registeredIds;

    event StrategyRegistered(
        bytes32 indexed strategyId,
        address indexed adapter,
        address indexed asset,
        uint256 chainId,
        bytes32 protocolId,
        RiskTier riskTier,
        uint16 maxAllocationBps
    );
    event StrategyStatusChanged(bytes32 indexed strategyId, RegistryStatus oldStatus, RegistryStatus newStatus);
    event StrategyMaxAllocationUpdated(bytes32 indexed strategyId, uint16 oldBps, uint16 newBps);
    event StrategyRiskTierUpdated(bytes32 indexed strategyId, RiskTier oldTier, RiskTier newTier);
    event StrategyAdapterReplaced(
        bytes32 indexed strategyId,
        address indexed oldAdapter,
        address indexed newAdapter,
        string newVersion
    );
    event AllocationManagerUpdated(address indexed manager, bool authorized);

    error ZeroAddress();
    error InvalidStrategyId();
    error InvalidMaxAllocationBps(uint16 bps);
    error InvalidVersion();
    error StrategyAlreadyRegistered(bytes32 strategyId);
    error AdapterAlreadyRegistered(address adapter);
    error StrategyNotRegistered(bytes32 strategyId);
    error ChainMismatch(uint256 expected, uint256 actual);
    error AssetMismatch(address expected, address actual);
    error StrategyIdMismatch(bytes32 expected, bytes32 actual);
    error CapitalStillDeployed(bytes32 strategyId, uint256 deployedCapital);
    error UnauthorizedGuardianOrCurator(address caller);
    error InvalidStatusTransition(RegistryStatus current, RegistryStatus target);

    constructor(address admin, address curator, address guardian) {
        if (admin == address(0) || curator == address(0) || guardian == address(0)) revert ZeroAddress();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(CURATOR_ROLE, curator);
        _grantRole(GUARDIAN_ROLE, guardian);
    }

    function setAllocationManager(address manager, bool authorized) external onlyRole(DEFAULT_ADMIN_ROLE) {
        if (manager == address(0)) revert ZeroAddress();
        if (authorized) {
            _grantRole(ALLOCATION_MANAGER_ROLE, manager);
        } else {
            _revokeRole(ALLOCATION_MANAGER_ROLE, manager);
        }
        emit AllocationManagerUpdated(manager, authorized);
    }

    function registerStrategy(
        bytes32 strategyId,
        address adapter,
        address asset,
        uint256 chainId,
        bytes32 protocolId,
        string calldata version,
        RiskTier riskTier,
        uint16 maxAllocationBps
    ) external onlyRole(CURATOR_ROLE) {
        if (strategyId == bytes32(0)) revert InvalidStrategyId();
        if (adapter == address(0) || asset == address(0)) revert ZeroAddress();
        if (bytes(version).length == 0) revert InvalidVersion();
        if (maxAllocationBps == 0 || maxAllocationBps > MAX_BPS) revert InvalidMaxAllocationBps(maxAllocationBps);
        if (chainId != block.chainid) revert ChainMismatch(block.chainid, chainId);
        if (_strategies[strategyId].registeredAt != 0) revert StrategyAlreadyRegistered(strategyId);
        if (strategyIdByAdapter[adapter] != bytes32(0)) revert AdapterAlreadyRegistered(adapter);

        _validateAdapterMetadata(adapter, strategyId, asset, chainId);

        _strategies[strategyId] = StrategyRecord({
            strategyId: strategyId,
            adapter: adapter,
            asset: asset,
            chainId: chainId,
            protocolId: protocolId,
            version: version,
            riskTier: riskTier,
            maxAllocationBps: maxAllocationBps,
            status: RegistryStatus.Enabled,
            registeredAt: uint64(block.timestamp),
            updatedAt: uint64(block.timestamp)
        });
        strategyIdByAdapter[adapter] = strategyId;
        _registeredIds.push(strategyId);

        emit StrategyRegistered(strategyId, adapter, asset, chainId, protocolId, riskTier, maxAllocationBps);
    }

    function setMaxAllocationBps(bytes32 strategyId, uint16 newMaxAllocationBps) external onlyRole(CURATOR_ROLE) {
        StrategyRecord storage rec = _requireStrategy(strategyId);
        if (newMaxAllocationBps == 0 || newMaxAllocationBps > MAX_BPS) {
            revert InvalidMaxAllocationBps(newMaxAllocationBps);
        }
        uint16 oldBps = rec.maxAllocationBps;
        rec.maxAllocationBps = newMaxAllocationBps;
        rec.updatedAt = uint64(block.timestamp);
        emit StrategyMaxAllocationUpdated(strategyId, oldBps, newMaxAllocationBps);
    }

    function setRiskTier(bytes32 strategyId, RiskTier newRiskTier) external onlyRole(CURATOR_ROLE) {
        StrategyRecord storage rec = _requireStrategy(strategyId);
        RiskTier oldTier = rec.riskTier;
        rec.riskTier = newRiskTier;
        rec.updatedAt = uint64(block.timestamp);
        emit StrategyRiskTierUpdated(strategyId, oldTier, newRiskTier);
    }

    function disableStrategy(bytes32 strategyId) external onlyRole(CURATOR_ROLE) {
        StrategyRecord storage rec = _requireStrategy(strategyId);
        if (rec.status == RegistryStatus.EmergencyDisabled) {
            revert InvalidStatusTransition(rec.status, RegistryStatus.Disabled);
        }
        RegistryStatus old = rec.status;
        rec.status = RegistryStatus.Disabled;
        rec.updatedAt = uint64(block.timestamp);
        emit StrategyStatusChanged(strategyId, old, RegistryStatus.Disabled);
    }

    function enableStrategy(bytes32 strategyId) external onlyRole(CURATOR_ROLE) {
        StrategyRecord storage rec = _requireStrategy(strategyId);
        RegistryStatus old = rec.status;
        rec.status = RegistryStatus.Enabled;
        rec.updatedAt = uint64(block.timestamp);
        emit StrategyStatusChanged(strategyId, old, RegistryStatus.Enabled);
    }

    function emergencyDisableStrategy(bytes32 strategyId) external {
        if (!hasRole(GUARDIAN_ROLE, msg.sender) && !hasRole(CURATOR_ROLE, msg.sender)) {
            revert UnauthorizedGuardianOrCurator(msg.sender);
        }
        StrategyRecord storage rec = _requireStrategy(strategyId);
        RegistryStatus old = rec.status;
        rec.status = RegistryStatus.EmergencyDisabled;
        rec.updatedAt = uint64(block.timestamp);
        emit StrategyStatusChanged(strategyId, old, RegistryStatus.EmergencyDisabled);
    }

    /**
     * @notice Safely replace a strategy's adapter only when zero capital remains deployed.
     */
    function replaceAdapter(
        bytes32 strategyId,
        address newAdapter,
        string calldata newVersion
    ) external onlyRole(CURATOR_ROLE) {
        StrategyRecord storage rec = _requireStrategy(strategyId);
        if (newAdapter == address(0)) revert ZeroAddress();
        if (bytes(newVersion).length == 0) revert InvalidVersion();
        if (strategyIdByAdapter[newAdapter] != bytes32(0)) revert AdapterAlreadyRegistered(newAdapter);

        uint256 deployed = deployedCapitalByStrategy[strategyId];
        if (deployed > 0) revert CapitalStillDeployed(strategyId, deployed);

        _validateAdapterMetadata(newAdapter, strategyId, rec.asset, rec.chainId);

        address oldAdapter = rec.adapter;
        delete strategyIdByAdapter[oldAdapter];
        strategyIdByAdapter[newAdapter] = strategyId;
        rec.adapter = newAdapter;
        rec.version = newVersion;
        rec.updatedAt = uint64(block.timestamp);

        emit StrategyAdapterReplaced(strategyId, oldAdapter, newAdapter, newVersion);
    }

    function recordCapitalDeployed(bytes32 strategyId, uint256 amount) external onlyRole(ALLOCATION_MANAGER_ROLE) {
        _requireStrategy(strategyId);
        deployedCapitalByStrategy[strategyId] += amount;
    }

    function recordCapitalWithdrawn(bytes32 strategyId, uint256 amount) external onlyRole(ALLOCATION_MANAGER_ROLE) {
        _requireStrategy(strategyId);
        uint256 current = deployedCapitalByStrategy[strategyId];
        deployedCapitalByStrategy[strategyId] = amount >= current ? 0 : current - amount;
    }

    function getStrategy(bytes32 strategyId) external view returns (StrategyRecord memory) {
        return _requireStrategy(strategyId);
    }

    function isStrategyApproved(bytes32 strategyId, address asset, uint256 chainId) external view returns (bool) {
        StrategyRecord storage rec = _strategies[strategyId];
        return (
            rec.registeredAt != 0 &&
            rec.status == RegistryStatus.Enabled &&
            rec.asset == asset &&
            rec.chainId == chainId &&
            chainId == block.chainid
        );
    }

    function getRegisteredStrategyIds() external view returns (bytes32[] memory) {
        return _registeredIds;
    }

    function _requireStrategy(bytes32 strategyId) internal view returns (StrategyRecord storage rec) {
        rec = _strategies[strategyId];
        if (rec.registeredAt == 0) revert StrategyNotRegistered(strategyId);
    }

    function _validateAdapterMetadata(
        address adapter,
        bytes32 expectedStrategyId,
        address expectedAsset,
        uint256 expectedChainId
    ) internal view {
        IStrategyAdapter candidate = IStrategyAdapter(adapter);
        address actualAsset = candidate.asset();
        if (actualAsset != expectedAsset) revert AssetMismatch(expectedAsset, actualAsset);
        uint256 actualChain = candidate.chainId();
        if (actualChain != expectedChainId) revert ChainMismatch(expectedChainId, actualChain);
        bytes32 actualId = candidate.strategyId();
        if (actualId != expectedStrategyId) revert StrategyIdMismatch(expectedStrategyId, actualId);
    }
}
