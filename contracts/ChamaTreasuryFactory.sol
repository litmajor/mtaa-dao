// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./ChamaTreasury.sol";
import "@openzeppelin/contracts/access/Ownable.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import "@openzeppelin/contracts/proxy/Clones.sol";

/**
 * @title ChamaTreasuryFactory
 * @notice Deploys and registers ChamaTreasury instances — one per chama
 */
contract ChamaTreasuryFactory is Ownable, Pausable {
    using Clones for address;

    address public immutable treasuryImplementation;

    // =========================================================================
    // ENUMS & STRUCTS
    // =========================================================================

    enum DAOType {
        HARAMBEE,       // free
        SHORT_TERM,     // free
        SAVINGS,        // free
        MERRY_GO_ROUND, // growth
        COMMUNITY,      // growth
        INVESTMENT      // professional
    }

    struct TreasuryRecord {
        address treasury;
        string daoId;
        string chamaName;
        address deployer;
        DAOType daoType;
        uint256 deployedAt;
        bool active;
    }

    struct FeeTier {
        uint256 fee;        // in the stablecoin's own units (not always 18 decimals). 0 = free
        bool active;
    }

    // =========================================================================
    // STATE
    // =========================================================================

    address public stablecoin;
    address public platformTreasury;
    /// Platform registry handed to every new treasury (fee, collector, strategy registry, APY calculator).
    address public registry;

    /// Only authorized deployers can register a DAO id, unless permissionlessDeploy is on. This stops
    /// anyone from claiming a DAO id before the platform does. It gives deployers no control over a
    /// treasury: v2 treasuries have no deployer role.
    mapping(address => bool) public authorizedDeployers;
    bool public permissionlessDeploy;

    mapping(DAOType => FeeTier) public feeTiers;
    mapping(string => address) public treasuryByDaoId;
    mapping(address => TreasuryRecord) public recordByTreasury;
    
    address[] public deployedTreasuries;
    mapping(address => address[]) public treasuriesByDeployer;

    uint256 public defaultSmallTransferLimit;   // 50 whole tokens by default, in the asset's own units
    uint256 public defaultSmallTransferDelay;   // 1 hour
    uint256 public defaultFastLaneCap;          // 150 whole tokens a day, in the asset's own units
    uint256 public defaultFastLaneBps;          // 1000 = 10% of the balance
    uint256 public defaultLargeTransferDelay;   // 24 hours

    // State counters to completely eliminate the unbounded loop gas issue
    uint256 public freeTierCount;
    uint256 public growthTierCount;
    uint256 public proTierCount;

    // =========================================================================
    // EVENTS
    // =========================================================================

    event TreasuryDeployed(
        address indexed treasury,
        string indexed daoId,
        string chamaName,
        address indexed deployer,
        DAOType daoType,
        uint256 deploymentFee,
        uint256 timestamp
    );

    event TreasuryDeactivated(address indexed treasury, string daoId, uint256 timestamp);
    event FeeTierUpdated(DAOType indexed daoType, uint256 newFee, uint256 timestamp);
    event PlatformTreasuryUpdated(address indexed oldTreasury, address indexed newTreasury);
    event DefaultTimelockUpdated(uint256 smallLimit, uint256 smallDelay, uint256 largeDelay);
    event ConfigUpdated(string indexed configName, address indexed value);
    event DeployerAuthorizationUpdated(address indexed deployer, bool authorized);
    event PermissionlessDeployUpdated(bool enabled);

    // =========================================================================
    // ERRORS
    // =========================================================================

    error DaoIdAlreadyRegistered(string daoId);
    error DaoIdNotFound(string daoId);
    error InvalidAddress();
    error InvalidSignerConfig();
    error InvalidThreshold();
    error FeeTierNotActive();
    error InsufficientFee(uint256 provided, uint256 required);
    error DeploymentFailed();
    error EmptyDaoId();
    error EmptyChamaName();
    error InvalidTimelockConfig();
    error NotAuthorizedDeployer();
    error RegistryNotSet();

    // =========================================================================
    // CONSTRUCTOR
    // =========================================================================

    constructor(
        address _stablecoin,
        address _platformTreasury,
        address _treasuryImplementation
    ) Ownable(msg.sender) {
        if (_stablecoin == address(0) || _platformTreasury == address(0) || _treasuryImplementation == address(0)) revert InvalidAddress();

        stablecoin = _stablecoin;
        platformTreasury = _platformTreasury;
        treasuryImplementation = _treasuryImplementation;
        authorizedDeployers[msg.sender] = true;

        // 50 whole tokens in the asset's own units (the Mento dollar has 18 decimals, USDC and USDT have 6).
        defaultSmallTransferLimit = 50 * (10 ** uint256(IERC20Metadata(_stablecoin).decimals()));
        defaultSmallTransferDelay = 1 hours;
        defaultFastLaneCap = 150 * (10 ** uint256(IERC20Metadata(_stablecoin).decimals()));
        defaultFastLaneBps = 1000;
        defaultLargeTransferDelay = 24 hours;

        feeTiers[DAOType.HARAMBEE]       = FeeTier({ fee: 0,        active: true });
        feeTiers[DAOType.SHORT_TERM]     = FeeTier({ fee: 0,        active: true });
        feeTiers[DAOType.SAVINGS]        = FeeTier({ fee: 0,        active: true });
        feeTiers[DAOType.MERRY_GO_ROUND] = FeeTier({ fee: 2 * 1e18, active: true }); // 2 cUSD
        feeTiers[DAOType.COMMUNITY]      = FeeTier({ fee: 2 * 1e18, active: true }); // 2 cUSD
        feeTiers[DAOType.INVESTMENT]     = FeeTier({ fee: 5 * 1e18, active: true }); // 5 cUSD
    }

    // =========================================================================
    // INTERNAL HELPERS
    // =========================================================================

    function _checkDeployer() internal view {
        if (!permissionlessDeploy && !authorizedDeployers[msg.sender]) revert NotAuthorizedDeployer();
        if (registry == address(0)) revert RegistryNotSet();
    }

    function _validateDeployment(
        string calldata _chamaName,
        string calldata _daoId,
        address[] calldata _signers,
        string[] calldata _signerNames,
        uint256 _requiredSignatures
    ) internal view {
        if (bytes(_daoId).length == 0) revert EmptyDaoId();
        if (bytes(_chamaName).length == 0) revert EmptyChamaName();
        if (treasuryByDaoId[_daoId] != address(0)) revert DaoIdAlreadyRegistered(_daoId);
        if (_signers.length < 3 || _signers.length > 10) revert InvalidSignerConfig();
        if (_signers.length != _signerNames.length) revert InvalidSignerConfig();
        if (_requiredSignatures < 2 || _requiredSignatures > _signers.length) revert InvalidThreshold();

        for (uint256 signerIndex = 0; signerIndex < _signers.length; signerIndex++) {
            if (_signers[signerIndex] == address(0)) revert InvalidSignerConfig();
            for (uint256 otherIndex = signerIndex + 1; otherIndex < _signers.length; otherIndex++) {
                if (_signers[signerIndex] == _signers[otherIndex]) revert InvalidSignerConfig();
            }
        }
    }

    function _incrementCounters(DAOType _daoType) internal {
        if (_daoType == DAOType.HARAMBEE || _daoType == DAOType.SHORT_TERM || _daoType == DAOType.SAVINGS) {
            unchecked { freeTierCount++; }
        } else if (_daoType == DAOType.MERRY_GO_ROUND || _daoType == DAOType.COMMUNITY) {
            unchecked { growthTierCount++; }
        } else {
            unchecked { proTierCount++; }
        }
    }

    // =========================================================================
    // CORE DEPLOYMENT
    // =========================================================================

    function deployTreasury(
        string calldata _chamaName,
        string calldata _daoId,
        address[] calldata _signers,
        string[] calldata _signerNames,
        uint256 _requiredSignatures,
        DAOType _daoType
    ) external whenNotPaused returns (address treasury) {
        _checkDeployer();
        _validateDeployment(_chamaName, _daoId, _signers, _signerNames, _requiredSignatures);

        FeeTier memory tier = feeTiers[_daoType];
        if (!tier.active) revert FeeTierNotActive();

        if (tier.fee > 0) {
            bool ok = IERC20(stablecoin).transferFrom(msg.sender, platformTreasury, tier.fee);
            if (!ok) revert InsufficientFee(0, tier.fee);
        }

        treasury = _clone(
            _chamaName, _daoId, _signers, _signerNames, _requiredSignatures,
            defaultSmallTransferLimit, defaultSmallTransferDelay, defaultLargeTransferDelay,
            defaultFastLaneCap, defaultFastLaneBps
        );

        _registerTreasury(_chamaName, _daoId, _daoType, treasury, tier.fee);
        return treasury;
    }

    function deployTreasuryCustom(
        string calldata _chamaName,
        string calldata _daoId,
        address[] calldata _signers,
        string[] calldata _signerNames,
        uint256 _requiredSignatures,
        DAOType _daoType,
        uint256 _smallTransferLimit,
        uint256 _smallTransferDelay,
        uint256 _largeTransferDelay,
        uint256 _fastLaneCap,
        uint256 _fastLaneBps
    ) external whenNotPaused returns (address treasury) {
        _checkDeployer();
        _validateDeployment(_chamaName, _daoId, _signers, _signerNames, _requiredSignatures);
        if (_smallTransferDelay < 1 hours || _largeTransferDelay < _smallTransferDelay || _largeTransferDelay < 6 hours || _largeTransferDelay > 30 days) revert InvalidTimelockConfig();

        FeeTier memory tier = feeTiers[_daoType];
        if (!tier.active) revert FeeTierNotActive();

        if (tier.fee > 0) {
            bool ok = IERC20(stablecoin).transferFrom(msg.sender, platformTreasury, tier.fee);
            if (!ok) revert InsufficientFee(0, tier.fee);
        }

        treasury = _clone(
            _chamaName, _daoId, _signers, _signerNames, _requiredSignatures,
            _smallTransferLimit, _smallTransferDelay, _largeTransferDelay,
            _fastLaneCap, _fastLaneBps
        );

        _registerTreasury(_chamaName, _daoId, _daoType, treasury, tier.fee);
        return treasury;
    }

    function _clone(
        string calldata _chamaName,
        string calldata _daoId,
        address[] calldata _signers,
        string[] calldata _signerNames,
        uint256 _requiredSignatures,
        uint256 _smallLimit,
        uint256 _smallDelay,
        uint256 _largeDelay,
        uint256 _fastCap,
        uint256 _fastBps
    ) internal returns (address clone) {
        clone = treasuryImplementation.clone();
        ChamaTreasury.InitParams memory params = ChamaTreasury.InitParams({
            chamaName: _chamaName,
            daoId: _daoId,
            signers: _signers,
            signerNames: _signerNames,
            threshold: _requiredSignatures,
            stablecoin: stablecoin,
            registry: registry,
            smallTransferLimit: _smallLimit,
            smallTransferDelay: _smallDelay,
            largeTransferDelay: _largeDelay,
            fastLaneCap: _fastCap,
            fastLaneBps: _fastBps
        });
        try ChamaTreasury(clone).initialize(params) {
        } catch {
            revert DeploymentFailed();
        }
    }

    function _registerTreasury(
        string calldata _chamaName,
        string calldata _daoId,
        DAOType _daoType,
        address treasury,
        uint256 fee
    ) internal {
        treasuryByDaoId[_daoId] = treasury;
        deployedTreasuries.push(treasury);
        treasuriesByDeployer[msg.sender].push(treasury);

        recordByTreasury[treasury] = TreasuryRecord({
            treasury: treasury,
            daoId: _daoId,
            chamaName: _chamaName,
            deployer: msg.sender,
            daoType: _daoType,
            deployedAt: block.timestamp,
            active: true
        });

        _incrementCounters(_daoType);

        emit TreasuryDeployed(treasury, _daoId, _chamaName, msg.sender, _daoType, fee, block.timestamp);
    }

    // =========================================================================
    // ADMIN & VIEWS
    // =========================================================================

    function setFeeTier(DAOType daoType, uint256 newFee) external onlyOwner {
        feeTiers[daoType].fee = newFee;
        feeTiers[daoType].active = true;
        emit FeeTierUpdated(daoType, newFee, block.timestamp);
    }

    function setPlatformTreasury(address newTreasury) external onlyOwner {
        if (newTreasury == address(0)) revert InvalidAddress();
        emit PlatformTreasuryUpdated(platformTreasury, newTreasury);
        platformTreasury = newTreasury;
    }

    /// Applies to treasuries created after the change. Existing treasuries keep their registry.
    function setRegistry(address _registry) external onlyOwner {
        if (_registry == address(0)) revert InvalidAddress();
        registry = _registry;
        emit ConfigUpdated("registry", _registry);
    }

    function setAuthorizedDeployer(address deployer, bool authorized) external onlyOwner {
        authorizedDeployers[deployer] = authorized;
        emit DeployerAuthorizationUpdated(deployer, authorized);
    }

    function setPermissionlessDeploy(bool enabled) external onlyOwner {
        permissionlessDeploy = enabled;
        emit PermissionlessDeployUpdated(enabled);
    }

    function setDefaultTimelocks(uint256 _smallLimit, uint256 _smallDelay, uint256 _largeDelay) external onlyOwner {
        if (_smallDelay < 1 hours || _largeDelay < _smallDelay || _largeDelay < 6 hours || _largeDelay > 30 days) revert InvalidTimelockConfig();
        defaultSmallTransferLimit = _smallLimit;
        defaultSmallTransferDelay = _smallDelay;
        defaultLargeTransferDelay = _largeDelay;
        emit DefaultTimelockUpdated(_smallLimit, _smallDelay, _largeDelay);
    }

    function deactivateTreasury(string calldata daoId) external onlyOwner {
        address treasury = treasuryByDaoId[daoId];
        if (treasury == address(0)) revert DaoIdNotFound(daoId);
        recordByTreasury[treasury].active = false;
        emit TreasuryDeactivated(treasury, daoId, block.timestamp);
    }

    function pause() external onlyOwner { _pause(); }
    function unpause() external onlyOwner { _unpause(); }

    function getTreasuryByDaoId(string calldata daoId) external view returns (address) { return treasuryByDaoId[daoId]; }
    function getTreasuryRecord(address treasury) external view returns (TreasuryRecord memory) { return recordByTreasury[treasury]; }
    function getTreasuriesByDeployer(address deployer) external view returns (address[] memory) { return treasuriesByDeployer[deployer]; }
    function getDeploymentFee(DAOType daoType) external view returns (uint256 fee, bool active) { return (feeTiers[daoType].fee, feeTiers[daoType].active); }
    function getTotalDeployed() external view returns (uint256) { return deployedTreasuries.length; }
    function hasTreasury(string calldata daoId) external view returns (bool) { return treasuryByDaoId[daoId] != address(0); }

    // O(1) constant gas optimization replacing the loop implementation
    function getFactoryStats() external view returns (uint256 totalDeployed, uint256 freeCount, uint256 growthCount, uint256 proCount) {
        return (deployedTreasuries.length, freeTierCount, growthTierCount, proTierCount);
    }
}