// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title ISavingsVaultMigration
 * @notice Future-only specification for migrating a SavingsVault into an approved MaonoVault yield strategy.
 *         NOT active in production: SavingsVault must not silently flip `idle -> lending` without
 *         an audited user-authorized migration transaction that preserves maturity locks and principal accounting.
 */
interface ISavingsVaultMigration {
    struct MigrationQuote {
        address sourceSavingsVault;
        address targetYieldVault;
        address asset;
        uint256 principalAmount;
        uint64 preservedMaturityAt;
        uint256 estimatedShares;
        uint256 maxSlippageBps;
        bool liquidityRiskAcknowledged;
    }

    event YieldMigrationRequested(
        address indexed owner,
        address indexed sourceSavingsVault,
        address indexed targetYieldVault,
        uint256 amount,
        uint64 preservedMaturityAt
    );

    function migrateToYieldVault(MigrationQuote calldata quote, bytes calldata userSignature) external returns (uint256 mintedShares);
}
