// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IStrategyAllocationManager {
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

    function isVaultInitialized(address vault) external view returns (bool);
    function getVaultAsset(address vault) external view returns (address);
    function getVaultAccounting(address vault) external view returns (VaultAccountingSnapshot memory);
    function sourceLiquidityForVault(uint256 requiredShortfall) external returns (uint256 sourcedAssets);
}
