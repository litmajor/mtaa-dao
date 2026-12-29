# MaonoVault Strategy Adapter Architecture — Phase 1

**Status:** Phase 1 Foundation Implemented & Locally Tested (No External Lending Protocol Integrated)  
**Target Network:** Celo (single-asset, single-network per vault)  
**Strategy Control:** Mtaa-curated (`CURATOR_ROLE` + `GUARDIAN_ROLE`)  
**First Target Strategy Family (Phase 2):** Stablecoin Lending (not yet integrated in Phase 1)

---

## 1. Contract Responsibilities

| Contract | Responsibility |
|---|---|
| `contracts/interfaces/IStrategyAdapter.sol` | Standard interface for isolated protocol adapters. Separates `positionValue()` from `withdrawableLiquidity()` and defines explicit failure/staleness errors. |
| `contracts/MaonoStrategyRegistry.sol` | Mtaa-curated registry of approved strategy adapters. Validates asset/chain/strategyId compatibility, prevents duplicates, enforces `Enabled`/`Disabled`/`EmergencyDisabled` states, and blocks adapter replacement while `deployedCapitalByStrategy > 0`. |
| `contracts/StrategyAllocationManager.sol` | Per-vault allocation, bounded-approval capital movement, rebalancing, emergency recovery, and conservative NAV/liquidity accounting (`getVaultAccounting`). |
| `contracts/MaonoVault.sol` | User-facing ERC-4626 vault (unchanged in Phase 1; upkeep, `EXIT_GRACE_PERIOD`, and `MaonoVaultFactory` deployment preserved). |
| `contracts/SavingsVault.sol` | Separate savings/locked-savings vault (unchanged). |
| `contracts/ChamaTreasury.sol` | Canonical Okedi community treasury (unchanged). |
| `contracts/StrategyRegistry.sol` | Legacy Investment Club DAO metadata registry (preserved untouched for backwards compatibility). |

---

## 2. Adapter Interface (`IStrategyAdapter`)

Every Phase 2+ lending adapter must implement:
- **Identity & Scope:** `asset()`, `chainId()`, `strategyId()`, `protocolId()`, `version()`, `strategyStatus()`
- **Capital Operations:** `deposit(uint256 assets)`, `withdraw(uint256 assets, address recipient)`, `emergencyWithdraw(address recipient)`
- **Valuation vs. Liquidity:**
  - `positionValue() -> (uint256 value, uint256 updatedAt, bool isFresh)`: estimated underlying position NAV and freshness flag.
  - `withdrawableLiquidity() -> uint256`: immediately withdrawable underlying liquidity.

Explicit errors: `UnsupportedAsset`, `UnsupportedChain`, `StaleValuation`, `ValuationUnavailable`, `ExternalProtocolFailure`, `InsufficientLiquidity`, `AdapterNotActive`, `UnauthorizedCaller`.

---

## 3. Registry Model (`MaonoStrategyRegistry`)

- **Roles:** `DEFAULT_ADMIN_ROLE`, `CURATOR_ROLE`, `GUARDIAN_ROLE`, `ALLOCATION_MANAGER_ROLE`.
- **Approval Checks:** On `registerStrategy(...)`, verifies `chainId == block.chainid`, `adapter.asset() == asset`, `adapter.chainId() == chainId`, `adapter.strategyId() == strategyId`, `maxAllocationBps in 1..10000`, and no duplicate `strategyId` or `adapter`.
- **Lifecycle:**
  - `Enabled`: eligible for target allocation and new capital deployment.
  - `Disabled`: blocks new allocations; existing capital can still be withdrawn or rebalanced out.
  - `EmergencyDisabled`: callable by `GUARDIAN_ROLE` or `CURATOR_ROLE`; blocks new allocations and flags the strategy as impaired in accounting.
- **Safe Replacement:** `replaceAdapter(strategyId, newAdapter, newVersion)` reverts with `CapitalStillDeployed` if `deployedCapitalByStrategy[strategyId] > 0`.

---

## 4. Allocation Model (`StrategyAllocationManager`)

- Each vault is initialized independently (`initializeVault(vault, asset, minIdleReserveBps, vaultAllocator)`).
- `setTargetAllocations(vault, strategyIds, targetBpsList)` enforces:
  - No duplicate strategies.
  - Every strategy is `Enabled` for the vault's `(asset, chainId)`.
  - Each `targetBps <= registry.getStrategy(strategyId).maxAllocationBps`.
  - `sum(targetBps) + minIdleReserveBps <= 10_000`.
- `allocateToStrategy(vault, strategyId, assets)` enforces:
  - **Idle Reserve Floor (ceiling division):** `idleAfter >= ceil(totalNav * minIdleReserveBps / 10_000)`.
  - **Strategy Cap (floor division):** `deployedAfter <= floor(totalNav * effectiveCapBps / 10_000)`.
  - **Valuation Health:** Reverts with `ValuationFailureBlocksAllocation` if `hasValuationFailure` is true.
- Target allocations (`targetBps`) and actual deployed principal (`deployedPrincipal`) are tracked separately.

---

## 5. Custody & Permission Boundaries

- **Underlying Asset Ownership:** The vault retains ownership of idle underlying assets. `StrategyAllocationManager` never holds idle user funds between transactions.
- **Bounded Approvals:** During `allocateToStrategy`, `StrategyAllocationManager` pulls exact `assets` from `vault`, calls `forceApprove(adapter, assets)`, invokes `adapter.deposit(assets)`, and immediately resets `forceApprove(adapter, 0)`. No unlimited approvals are used.
- **Direct Return Path:** `withdrawFromStrategy`, `rebalance`, and `emergencyRecoverFromStrategy` instruct the adapter to transfer recovered underlying assets directly to `vault`.
- **Permissions:**
  - `ALLOCATOR_ROLE` / `vault.allocator`: configure targets, allocate, withdraw, rebalance.
  - `GUARDIAN_ROLE` / `DEFAULT_ADMIN_ROLE`: `pauseVaultDeployments(vault)` and `emergencyRecoverFromStrategy(vault, strategyId)`.
  - No arbitrary `target.call(data)` external-call mechanism exists.

---

## 6. NAV & Liquidity Accounting Semantics

`getVaultAccounting(vault)` computes:
- `idleAssets`: `IERC20(asset).balanceOf(vault)`
- `verifiedDeployedNav`: sum of `positionValue()` across strategies where `isFresh == true` and status is not `Impaired` / `EmergencyDisabled`
- `totalNav = idleAssets + verifiedDeployedNav`
- `immediatelyWithdrawableAssets = idleAssets + sum(min(withdrawableLiquidity(), positionValue()))`
- `impairedOrUnverifiedAssets`: sum of `deployedPrincipal` for strategies whose valuation reverted, returned `isFresh == false`, or are `Impaired` / `EmergencyDisabled`
- `unrealizedDelta = int256(verifiedDeployedNav) - int256(verifiedPrincipal)`
- `realizedYield` and `realizedLoss`: updated only upon actual withdrawal or `emergencyRecoverFromStrategy` settlement.

**Failure Rules:**
- Stale or reverting adapter valuations never silently report `0` as healthy; they set `hasValuationFailure = true`, move principal into `impairedOrUnverifiedAssets`, exclude it from `immediatelyWithdrawableAssets`, and block new allocations.
- **Authoritative Balance Deltas:** `StrategyAllocationManager` never trusts adapter return values alone; it verifies `IERC20.balanceOf(address(this))` on `deposit` and `IERC20.balanceOf(vault)` on `withdraw` and `emergencyWithdraw`, reverting with `AdapterTransferMismatch` on incomplete or wrong-token transfers.

### Pro-Rata Average Cost-Basis Realized Performance
- On `withdrawFromStrategy(vault, strategyId, assets)` when fresh `positionValue()` (`V > 0`) is available:
  - If `withdrawnAssets >= V` (full exit): `principalReturned = deployedPrincipal`; excess/shortfall updates `realizedYield` / `realizedLoss`.
  - If `withdrawnAssets < V` (partial exit): `costBasisSlice = floor(deployedPrincipal * withdrawnAssets / V)`, capped at `deployedPrincipal`. If `withdrawnAssets >= costBasisSlice`, `realizedYield += withdrawnAssets - costBasisSlice`; otherwise `realizedLoss += costBasisSlice - withdrawnAssets`.
  - If fresh valuation is unavailable during withdrawal, conservative cost recovery applies (`principalReturned = min(withdrawnAssets, deployedPrincipal)`), with full settlement occurring at exit or `emergencyRecoverFromStrategy`.

### Phase 2 ERC-4626 Share Pricing Policy Under Impairment
- Currently `MaonoVault.sol` remains unconnected (`totalAssets() == IERC20(asset()).balanceOf(address(this))`).
- When Phase 2 connects `MaonoVault.totalAssets()` to `StrategyAllocationManager.getVaultAccounting(address(this)).totalNav`:
  - **Normal healthy state (`hasValuationFailure == false`):** `totalAssets() = idleAssets + verifiedDeployedNav`.
  - **Impaired / stale-valuation state (`hasValuationFailure == true`):** `MaonoVault` MUST NOT silently exclude unverified strategy NAV while continuing normal `deposit`, `mint`, `withdraw`, or `redeem` (which would dilute depositors or let redeemers exit at an artificially depressed share price). Instead, `maxDeposit`, `maxMint`, `maxWithdraw`, and `maxRedeem` MUST return `0` (and entrypoints revert) until the impaired strategy is either re-verified, withdrawn, or settled via `emergencyRecoverFromStrategy` (and bounded by `EXIT_GRACE_PERIOD` if paused).

---

## 7. Phase 1 vs. Phase 2 Scope

- **Completed in Phase 1:** `IStrategyAdapter`, `MaonoStrategyRegistry`, `StrategyAllocationManager`, mock/malicious adapter test suite, and architecture documentation.
- **Deferred to Phase 2:** Concrete Celo stablecoin lending protocol adapter(s) (e.g., Aave V3 / Moola), `MaonoVault.sol` strategy-manager hookup, and off-chain indexer/UI integration for deployed strategy positions.
