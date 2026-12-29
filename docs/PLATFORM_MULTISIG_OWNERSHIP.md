# Platform multisig ownership

Every platform setting that can be changed on chain (fees, collectors, registries, APY inputs, allowlists,
roles) should be changed only by the platform multisig (`MultiSigTreasury`: 3 of 5, 48 hour delay that starts
at the third approval, approvals expire). No deployer key, backend key or single admin should keep a role.

## Before handing anything over
1. Deploy `MultiSigTreasury` with five real, distinct signers (five people or devices, not five keys held by
   one person). The deploy script's `getSigners().slice(0, 5)` is for local tests only.
2. Check `getSigners()` on the deployed contract.

## For each contract (do one at a time and check the owner after each step)
1. Multisig decision: `setAllowedTarget(contract, true)` (submit, three approvals, wait, execute).
2. Hand over the role:
   - `Ownable` contracts: `transferOwnership(multisig)` takes effect at once. Triple-check the address first.
   - `Ownable2Step` contracts: `transferOwnership(multisig)`, then a multisig decision that calls `acceptOwnership()`.
   - `AccessControl` contracts: `grantRole(DEFAULT_ADMIN_ROLE, multisig)`, verify, then the deployer renounces.
3. Read `owner()` / `hasRole(...)` on chain and confirm the deployer holds nothing.

## Contracts with owner or admin gated functions (from the source; not every one is deployed)
| Contract | Model |
|---|---|
| PlatformRegistry (fee, collector, strategy registry, APY calculator) | Ownable2Step |
| ChamaTreasuryFactory | Ownable |
| MaonoVaultFactory | Ownable2Step |
| StrategyRegistry | Ownable |
| RevenueDistributor | Ownable2Step |
| SubscriptionManager, DAOSubscriptionManager | Ownable |
| MtaaToken | Ownable and AccessControl (hand over both) |
| MaonoVault (per vault) | `platformAdmin`, set at creation by the factory: it must be the multisig |
| MultiAssetVault | admin passed to the constructor: it must be the multisig |
| FloatingAPYCalculator, ReputationEngine | not checked |

Guardian is not on this list on purpose: do not give it ownership of anything until it is reviewed.
