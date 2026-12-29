// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title IStrategyAdapter
 * @notice Standard interface for isolated MaonoVault strategy adapters (Phase 1).
 * @dev Each adapter integrates a single protocol for a single underlying ERC-20 asset
 *      on a single chain. Keeps position valuation (`positionValue`) strictly separate
 *      from immediately withdrawable liquidity (`withdrawableLiquidity`).
 */
interface IStrategyAdapter {
    enum StrategyStatus {
        Active,
        Paused,
        Impaired,
        Disabled,
        EmergencyDisabled
    }

    error UnsupportedAsset(address expected, address actual);
    error UnsupportedChain(uint256 expected, uint256 actual);
    error StaleValuation(uint256 lastUpdatedAt, uint256 currentTimestamp);
    error ValuationUnavailable(string reason);
    error ExternalProtocolFailure(bytes reason);
    error InsufficientLiquidity(uint256 requested, uint256 available);
    error AdapterNotActive(StrategyStatus status);
    error UnauthorizedCaller(address caller);
    error ZeroAmount();
    error InvalidAddress();

    /// @notice Underlying ERC-20 asset supported by this adapter.
    function asset() external view returns (address);

    /// @notice EVM chain ID this adapter is deployed for (e.g., 42220 for Celo).
    function chainId() external view returns (uint256);

    /// @notice Unique curated strategy identifier.
    function strategyId() external view returns (bytes32);

    /// @notice Protocol identifier (e.g., keccak256("CELO_STABLE_LENDING_V1")).
    function protocolId() external view returns (bytes32);

    /// @notice Semantic version of the adapter implementation.
    function version() external view returns (string memory);

    /// @notice Current operational status of the adapter.
    function strategyStatus() external view returns (StrategyStatus);

    /**
     * @notice Deposit exact `assets` from caller into the underlying strategy.
     * @dev Caller must grant exact allowance prior to calling; adapter pulls via SafeERC20.
     * @param assets Amount of underlying asset to deploy.
     * @return deployedAssets Actual assets recognized as deployed.
     */
    function deposit(uint256 assets) external returns (uint256 deployedAssets);

    /**
     * @notice Withdraw up to `assets` of underlying to `recipient`.
     * @param assets Requested underlying amount.
     * @param recipient Destination address (must be the owning vault).
     * @return withdrawnAssets Actual underlying amount transferred to `recipient`.
     */
    function withdraw(uint256 assets, address recipient) external returns (uint256 withdrawnAssets);

    /**
     * @notice Current position valuation in underlying asset units.
     * @dev Separate from `withdrawableLiquidity()`. If valuation cannot be verified
     *      or is stale, `isFresh` MUST be false (or the call may revert with
     *      `ValuationUnavailable` / `StaleValuation`).
     * @return value Estimated underlying value of the adapter's position.
     * @return updatedAt Timestamp of the last verified valuation.
     * @return isFresh True only if valuation is verified and within freshness bounds.
     */
    function positionValue() external view returns (uint256 value, uint256 updatedAt, bool isFresh);

    /**
     * @notice Amount of underlying asset that can be withdrawn immediately without
     *         waiting for external liquidity or incurring unverified slippage.
     */
    function withdrawableLiquidity() external view returns (uint256);

    /**
     * @notice Emergency recovery withdrawal of all recoverable underlying to `recipient`.
     * @param recipient Destination address (must be the owning vault).
     * @return recoveredAssets Actual underlying assets transferred to `recipient`.
     */
    function emergencyWithdraw(address recipient) external returns (uint256 recoveredAssets);
}
