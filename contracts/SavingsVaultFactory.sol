// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/proxy/Clones.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "./SavingsVault.sol";

/**
 * @title SavingsVaultFactory
 * @notice Dedicated EIP-1167 minimal-proxy factory for `SavingsVault` clones.
 *         Does not touch `MaonoVaultFactory` or require MTAA upkeep/oracle fees.
 */
contract SavingsVaultFactory is Ownable2Step, ReentrancyGuard {
    address public vaultImplementation;
    mapping(address => bool) public supportedAssets;
    mapping(uint256 => bool) public supportedChains;
    mapping(bytes32 => address) public deploymentByRef;
    mapping(address => address[]) private _userVaults;
    address[] public deployedVaults;
    mapping(address => bool) public isLegitimateVault;

    event SavingsVaultDeployed(
        address indexed vault,
        address indexed owner,
        address indexed asset,
        bytes32 deploymentRef,
        SavingsVault.WithdrawalPolicy withdrawalPolicy,
        uint256 chainId,
        uint256 timestamp
    );
    event AssetSupportUpdated(address indexed asset, bool supported);
    event ChainSupportUpdated(uint256 indexed chainId, bool supported);
    event ImplementationUpdated(address indexed oldImpl, address indexed newImpl);

    error InvalidAddress();
    error InvalidImplementation();
    error UnsupportedAsset();
    error UnsupportedChain();
    error DuplicateDeploymentRef();

    constructor(
        address _vaultImplementation,
        address[] memory _initialAssets,
        uint256[] memory _initialChains
    ) Ownable(msg.sender) {
        if (_vaultImplementation == address(0) || _vaultImplementation.code.length == 0) {
            revert InvalidImplementation();
        }
        vaultImplementation = _vaultImplementation;

        for (uint256 i = 0; i < _initialAssets.length; ++i) {
            if (_initialAssets[i] == address(0) || _initialAssets[i].code.length == 0) {
                revert InvalidAddress();
            }
            supportedAssets[_initialAssets[i]] = true;
            emit AssetSupportUpdated(_initialAssets[i], true);
        }

        if (_initialChains.length == 0) {
            supportedChains[block.chainid] = true;
            emit ChainSupportUpdated(block.chainid, true);
        } else {
            for (uint256 j = 0; j < _initialChains.length; ++j) {
                supportedChains[_initialChains[j]] = true;
                emit ChainSupportUpdated(_initialChains[j], true);
            }
        }
    }

    function setSupportedAsset(address asset, bool supported) external onlyOwner {
        if (asset == address(0) || asset.code.length == 0) revert InvalidAddress();
        supportedAssets[asset] = supported;
        emit AssetSupportUpdated(asset, supported);
    }

    function setSupportedChain(uint256 chainId, bool supported) external onlyOwner {
        supportedChains[chainId] = supported;
        emit ChainSupportUpdated(chainId, supported);
    }

    function setVaultImplementation(address newImpl) external onlyOwner {
        if (newImpl == address(0) || newImpl.code.length == 0) revert InvalidImplementation();
        address old = vaultImplementation;
        vaultImplementation = newImpl;
        emit ImplementationUpdated(old, newImpl);
    }

    function deploySavingsVault(
        bytes32 deploymentRef,
        address asset,
        string calldata name,
        SavingsVault.WithdrawalPolicy withdrawalPolicy,
        uint64 vaultMaturityAt,
        uint64 defaultLockDuration,
        bool allowDepositsAfterLock,
        SavingsVault.ContributionCadence cadence,
        uint256 targetContributionAmount,
        uint32 customIntervalSeconds
    ) external nonReentrant returns (address vault) {
        if (!supportedAssets[asset]) revert UnsupportedAsset();
        if (!supportedChains[block.chainid]) revert UnsupportedChain();
        if (deploymentRef == bytes32(0) || deploymentByRef[deploymentRef] != address(0)) {
            revert DuplicateDeploymentRef();
        }

        vault = Clones.clone(vaultImplementation);
        SavingsVault(vault).initialize(
            SavingsVault.InitParams({
                asset: asset,
                owner: msg.sender,
                factory: address(this),
                name: name,
                withdrawalPolicy: withdrawalPolicy,
                vaultMaturityAt: vaultMaturityAt,
                defaultLockDuration: defaultLockDuration,
                allowDepositsAfterLock: allowDepositsAfterLock,
                cadence: cadence,
                targetContributionAmount: targetContributionAmount,
                customIntervalSeconds: customIntervalSeconds
            })
        );

        deploymentByRef[deploymentRef] = vault;
        isLegitimateVault[vault] = true;
        deployedVaults.push(vault);
        _userVaults[msg.sender].push(vault);

        emit SavingsVaultDeployed(
            vault,
            msg.sender,
            asset,
            deploymentRef,
            withdrawalPolicy,
            block.chainid,
            block.timestamp
        );
    }

    function getUserVaults(address user) external view returns (address[] memory) {
        return _userVaults[user];
    }

    function deployedVaultCount() external view returns (uint256) {
        return deployedVaults.length;
    }
}
