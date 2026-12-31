# cUSD/USDm Composite Valuation Authority — Phase 2.2 Operational Readiness

## 1. Executive conclusion

**NOT READY — SPECIFIC BLOCKERS REMAIN**

Local implementation and regression checks support the approved one-authority composite, with production valuation still disabled. No staging database, staging application configuration, production RPC identity, current approved pool/feed evidence, deployed oracle references, owner-approved single-authority risk policy, or exposure/depth limits were available for verification. Migration 084 was not run or verified against staging.

This is not a production activation recommendation. No staging/production deployment, production migration, or smart-contract change was performed.

## 2. Repository and files changed

Before editing, the repository was inspected:

- Branch: `main`
- HEAD: `9aee9310c36c0651632930997ddecc8166a56a1a`
- Worktree: extensively dirty with unstaged modifications/deletions and untracked files, including PNG deletions; these were preserved. No staged changes were shown by `git status --short`.
- No cleanup, reset, stash, or unrelated-file revert was performed; pre-existing worktree changes were preserved.

The only Phase 2.2 implementation correction was:

- `server/services/cusdCompositeValuationAuthority.ts` — malformed asset/pool/factory address field types now fail closed rather than throwing during validation.
- `server/services/cusdCompositeValuationAuthority.test.ts` — regression test for malformed evidence address types.
- `server/__tests__/treasury-valuation-manipulation.test.ts` — corrected the in-band case to verify that two market sources without a trusted source remain unavailable; no valuation policy was weakened.
- `docs/audits/cusd-composite-final-operational-readiness-phase-2.2.md` — this report.

The Phase 2.0/2.1 implementation and its existing dirty changes were inspected but not otherwise redesigned.

## 3. Staging environment inspected

No staging environment identity could be established. The following environment-variable availability checks returned false; values were not printed:

- `STAGING_DATABASE_URL`
- `DATABASE_URL`
- `CELO_RPC_URL`
- `CELO_MAINNET_RPC_URL`
- `CHAINLINK_VALUATION_FEEDS`
- `CUSD_COMPOSITE_ENABLED`
- `NAV_ORACLE_RPC_URL`

There was no staging app/database/RPC configuration to inspect. The database-dependent treasury suite first attempted its test default at `localhost:5432` and received `ECONNREFUSED`. After the owner supplied the running `mtaadao-db` container and host mapping `127.0.0.1:5433`, it was run against the project-configured local database on port 5433. Its test expectation was corrected to reflect the existing trusted-source rule, then all six tests passed. That local run is not staging evidence. Test mocks and historical repository evidence were not substituted for staging evidence.

## 4. Migration 084 and database verification

Local code review confirms that `084-financial-price-provenance.ts` is imported by the migration runner and that the runner's current revision is `084`. The migration definition adds provenance fields/indexes and uses `NUMERIC(24,8)` for price/P2P values.

**Staging application is UNVERIFIED.** Without staging database access, none of the following could be established:

- Whether revision 084 was applied exactly once.
- Migration-history row and applied timestamp.
- Actual staging column types, indexes, or constraints.
- Existing-row compatibility or preservation of unknown/legacy provenance.
- Provenance insert/read behavior, including the JSON evidence field.
- Strict financial persistence/retrieval or rejection of stale/incomplete evidence.
- Isolation of legacy display-price history from strict financial valuation.

No database migration was run. No production migration was run.

## 5. Exact-price propagation

The Phase 2.1 local implementation was reviewed and its core path is covered by the focused tests:

1. The composite reader computes a fixed-point 18-decimal price and exact decimal string.
2. `priceOracle` carries the exact price and computes exact haircut values; its numeric value is a checked compatibility projection.
3. `price.service` validates authority/evidence identity and retains exact evidence/dependencies in strict provenance data. The strict history's `NUMERIC(24,8)` column is not an 18-decimal store; exact evidence is carried in JSONB.
4. Treasury asset values and portfolio/class/chain aggregates use decimal-string arithmetic. Numeric fields remain projections for existing API/display/percentage consumers.
5. P2P uses exact decimal arithmetic for the USD equivalent, rounds `amount_usd` to the existing eight-decimal persistence scale, stores the exact valuation/amount in existing JSONB metadata, and passes exact USD strings to transaction-limit comparisons. Existing aggregate limit columns are scale two; writes are explicitly rounded half-up to that schema boundary.
6. `navOracleService` scales the exact price directly to integer 1e8 NAV units without a six-decimal intermediate price. `navUpdateService` calculates exact products/sums and rounds persisted values to the existing eight-decimal schema scale.

Local tests also cover expired strict valuation rejection, display-price isolation, raw unpriced balance retention, and incomplete-portfolio signaling. These are unit/regression results, not staging persistence verification.

## 6. Treasury, NAV, and P2P results

Local focused tests cover:

- Strict composite acceptance and mismatch rejection.
- Exact treasury asset values and exact subtotals.
- USDm token-address restriction in treasury classification.
- Exact P2P USD conversion, USD rounding, and mismatch rejection.
- Exact NAV scaling, valid composite acceptance, expired cache, invalid Chainlink evidence, missing activation policy, and display-price isolation.
- Raw token balance retention for unpriced holdings and rejection of full NAV when a holding is unpriced.
- Exact `navUpdateService` holding values and total at the documented eight-decimal persistence scale.
- Decimal-string limit comparison.

**Staging end-to-end financial persistence is UNVERIFIED** because the database and application environment were unavailable.

## 7. On-chain oracle and vault boundary

The inspected Solidity boundaries are separate from the server-side composite:

- `MultiAssetVault` calls its configured `IPriceOracle.getPrice(address)` for asset/stablecoin pricing and value calculations.
- `MaonoVault` calls its configured `IPriceOracle.getPrice()` in `getSpawnCostInMTAA()`. Its ERC4626 `totalAssets()` uses underlying-asset accounting or the strategy manager's accounting snapshot.
- Neither inspected Solidity path demonstrates use of the server-side composite authority.

No deployed oracle address/configuration or live vault reference was verified. Repository contract interfaces and historical documentation do not establish deployment state. Accordingly, no claim is made that backend composite pricing protects on-chain vault pricing.

## 8. Pool, Chainlink, and executable-depth evidence

The source retains the approved identities and runtime checks:

- Celo chain ID `42220`.
- USDm/USDT pool `0x5dC631aD6C26BEA1a59fBF2C2680CF3df43d249f`.
- Factory `0xAfE208a311B21f13EF87E33A90049fC17A7acDEc`.
- QuoterV2 `0x82825d0554fA07f7FC52Ab63c961F330fdEFa8E8`.
- USDT/USD Chainlink `0x5e37AF40A7A344ec9b03CCD34a250F3dA9a20B02`.
- Token order/decimals, pool fee/tick spacing, feed description/decimals/round, observation/activity freshness, and bidirectional quote checks are validated by the reader.

The Phase 2.0 report cites a historical Phase 1.9 snapshot at block `86748889`; it is not current Phase 2.2 evidence. No current block was pinned and no current bytecode, pool/factory relationship, observation age, feed round/heartbeat, reserves, or Quoter result was independently checked. The production RPC and feed configuration were not present.

The existing **$10,000 balance-marked liquidity floor remains unchanged** in code. It is not treated as executable liquidity. No real executable-depth result is claimed: the activation policy has no approved required notionals or maximum supported notional, and no transaction/exposure sizes were supplied. Notional values used in tests are fixtures only, not owner policy.

The reader retains the strict freshness ceiling `min(60 seconds, 4 × VALUATION_MAX_AGE_MS)`. No freshness, liquidity, deviation, or execution-cost threshold was relaxed.

## 9. Risk policy and approval status

The project owner's architecture approval is recorded in `phase-2.0-architecture-approval.md` and covers only the exact USDm token, pool/TWAP, feed dependency, and one-authority exception. It does not record production operator approval or an operational risk policy.

The activation policy defaults to disabled. The inspected default has no single-authority risk approval reference, production RPC/feed approval, pool approval, deployed-reference verification, staging/migration verification, exposure notional, depth notionals, execution-cost limit, spot/TWAP deviation limit, or activity-scan bound. Test fixtures containing example numbers are not approvals or deployment settings.

**Specific owner decision needed:** provide/approve a traceable single-authority risk-policy reference and a quantitative exposure/depth policy based on real treasury and transaction sizes. That policy must specify the supported maximum exposure notional, required depth notionals, maximum execution-cost basis points, maximum spot/TWAP deviation, and approved bounded activity scan. No values are inferred here.

## 10. Security regression

Local focused suites exercise source/authority handling, generic valuation security, Chainlink validation, strict persistence logic, treasury token-address matching, P2P exact-price rejection, missing activation policy, and malformed evidence type rejection.

The generic two-source quorum code/configuration was not changed. The database-backed manipulation suite now passes all six cases, including a check that two in-band market sources without an approved trusted source do not pass. The test was corrected; production valuation logic was not relaxed. The dedicated composite is one authority; its pool and feed are dependencies, not separate votes. The reader/service gates reject missing policy/evidence. No `$1` cUSD fallback or display/legacy-cache fallback was introduced. Environment variables cannot enable the private composite policy.

Current live source behavior and deployment configuration remain unverified without a staging/production environment.

## 11. Validation results

| Command | Result |
|---|---|
| `npm run test:root -- server/services/exactDecimal.test.ts server/services/navOracleService.test.ts server/services/navUpdateService.test.ts server/services/treasury-intelligence.service.test.ts server/services/p2pTransferService.test.ts server/services/cusdCompositeValuationAuthority.test.ts server/__tests__/priceService.test.ts server/__tests__/priceOracle.cusdSources.test.ts server/__tests__/priceOracle.valuationSecurity.test.ts server/__tests__/chainlinkFeedReader.test.ts server/__tests__/transactionLimitService.test.ts` | **Exit 0 — 11 files, 93 tests passed** |
| `npm run typecheck:root` | **Exit 0** |
| `npx eslint server/services/exactDecimal.ts server/services/cusdCompositeValuationAuthority.ts server/services/priceOracle.ts server/services/price.service.ts server/services/treasury-intelligence.service.ts server/services/p2pTransferService.ts server/services/navOracleService.ts server/services/navUpdateService.ts server/services/transactionLimitService.ts` | **Exit 0** |
| `git diff --check` | **Exit 0** |
| `npm run test:root -- server/__tests__/treasury-valuation-manipulation.test.ts` | **Exit 0 — 1 file, 6 tests passed** against the configured local `mtaadao-db` via `127.0.0.1:5433`. The test now explicitly expects in-band CoinGecko/DexScreener agreement without a trusted CCXT/Chainlink source to remain unavailable. This is local database validation, not staging verification. |

Vitest emitted a non-fatal `MaxListenersExceededWarning` for `GatewayService` during the passing focused suite.

## 12. Production-readiness gate matrix and recommendation

| Gate | Status | Evidence / remaining requirement |
|---|---|---|
| Owner architecture approval | **PASS** | Recorded, narrowly scoped approval dated 2026-12-30. |
| Single-authority risk approval | **UNVERIFIED** | No recorded risk approval reference; default policy field is null. Owner must provide approval. |
| Production RPC identity | **UNVERIFIED** | No approved production RPC configuration available. |
| Chainlink feed and heartbeat | **UNVERIFIED** | Address/heartbeat handling exists in code; no production feed config or current round evidence. |
| USDm/USDT pool identity | **UNVERIFIED** | Address/identity checks exist in code; current pinned on-chain verification not run. Historical evidence is stale for activation. |
| Deployed oracle references | **UNVERIFIED** | No deployment addresses/configuration or authorized deployment evidence available. |
| Exposure envelope | **UNVERIFIED** | No owner-approved maximum exposure or supported notional. |
| Executable depth | **UNVERIFIED** | No approved notionals or current two-way Quoter results for real exposure/transaction sizes. |
| Migration 084 | **UNVERIFIED** | Registered locally; staging application/schema/history not accessible. |
| Financial persistence | **UNVERIFIED** | Local tests pass; no staging insert/read/replay/freshness exercise. |
| Treasury and NAV | **UNVERIFIED** | Focused local tests pass; staging end-to-end path not exercised. |
| P2P financial conversion | **UNVERIFIED** | Focused local tests pass; staging persistence and wallet workflow not exercised. |

Production activation remains disabled. The required operator decision and evidence must be closed, then a separate production activation approval must be requested. No activation should be inferred from this implementation approval or the local test results.

**NOT READY — SPECIFIC BLOCKERS REMAIN**
