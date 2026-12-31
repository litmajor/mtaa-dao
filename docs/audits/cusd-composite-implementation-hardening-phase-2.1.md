# Phase 2.1 — cUSD Composite Implementation Hardening and Validation Closure

**Status:** Code hardening and local validation complete. Staging and production activation remain unverified and disabled.

## 1. Files changed for Phase 2.1

- `server/services/exactDecimal.ts` and `server/services/exactDecimal.test.ts` — bounded base-10 parsing, exact decimal multiplication/addition/comparison, fixed-scale rounding, percentage haircut, and conversion helpers.
- `server/services/cusdCompositeValuationAuthority.ts` — strict runtime validation of the composite evidence shape, identities, exact price, dependencies, timestamps, Chainlink round, and two-way quote evidence.
- `server/services/priceOracle.ts` — carries the exact post-haircut price alongside the legacy numeric projection; rejects an invalid exact haircut result.
- `server/services/price.service.ts` — verifies the complete evidence and exact projection before returning composite authority data; requires the exact USDm contract address for treasury composite results.
- `server/services/treasury-intelligence.service.ts` and its test — calculates per-asset values and portfolio/class/chain subtotals as decimal strings; requires the exact token address for the composite exception.
- `server/services/p2pTransferService.ts` and its test — calculates USD equivalents using exact decimal inputs, rounds the persisted USD amount to eight decimal places, persists the exact price and amount in existing JSONB metadata, and passes exact USD strings to transaction-limit logic.
- `server/services/transactionLimitService.ts` and `server/__tests__/transactionLimitService.test.ts` — compares limit amounts using decimal strings and updates two-decimal aggregate fields with explicit half-up rounding.
- `server/services/navOracleService.ts` and its test — derives 1e8 NAV units from the exact price, rechecks policy freshness and composite evidence, and retains raw unpriced token balances.
- `server/services/navUpdateService.ts` and its test — computes holding values and total NAV from exact decimal strings; rounds to the existing eight-decimal persistence scale.
- `server/__tests__/priceService.test.ts` — uses complete approved composite evidence for persistence validation.
- `docs/architecture/cusd-oracle/phase-2.0-architecture-approval.md` — records the owner architecture approval dated 2026-12-30 and separates it from operator and activation approval.
- `docs/audits/cusd-composite-implementation-hardening-phase-2.1.md` — this report.

No smart contracts, deployment settings, or migrations were changed in this phase.

## 2. TypeScript validation

Final command:

```text
npm run typecheck:root
```

Result: **exit code 0**. The script runs `tsc --noEmit --incremental false` with the repository's 8192 MB Node heap setting. No TypeScript errors were reported.

## 3. Exact-price propagation

- The composite authority produces an 18-decimal fixed-point price and exact decimal string. The strict oracle carries both that string and a checked numeric compatibility projection. Composite haircuts are calculated from the exact string.
- The financial price service only treats the composite as approved when the authority ID, exact USDm address, pool/feed identities, required validation results, dependency IDs, fixed-point price, and numeric projection agree. Strict history rows retain the exact evidence and dependency chain in `source_evidence`; the migration's `NUMERIC(24,8)` top-level `price_usd` column is a compatibility projection and does not itself preserve all 18 price decimals.
- Treasury classifications now retain `priceUsdExact` and `usdValueExact`. Asset, class, chain, priced-subtotal, total, and behavior aggregates are added as decimal strings. Numeric projections remain for existing response fields and percentage/display calculations; they do not replace the exact USD totals.
- P2P token-to-USD conversion multiplies decimal strings and rounds the stored USD amount to the existing eight-decimal scale. That exact amount and the full exact valuation price are kept in the existing P2P JSONB metadata. The `amount_usd` and `valuation_price_usd` columns remain eight-decimal compatibility fields. Exact USD strings are passed to KYC limit comparisons; the existing limit/history aggregate schema is scale two and is rounded half-up at that persistence boundary. USD/KES conversion and legacy numeric response fields remain compatibility calculations.
- `navOracleService.valueUsdScaled()` converts the exact price directly to integer 1e8 USD units, eliminating the earlier six-decimal intermediate price rounding. Final NAV values use the existing 1e8 NAV scale and integer division. `navUpdateService` computes exact products/sums and rounds persisted holdings and TVL to the existing eight-decimal schema scale.

### On-chain integration boundary

- `MultiAssetVault` calls its configured Solidity `IPriceOracle.getPrice(address)` for asset values and stablecoin pricing. It is not wired to the server-side composite reader by the inspected code path.
- `MaonoVault` calls its configured `IPriceOracle.getPrice()` for `getSpawnCostInMTAA()`. Its ERC4626 `totalAssets()` path returns underlying-asset accounting, or the strategy manager's accounting snapshot; it is not the server-side cUSD/USD NAV path.
- Deployed oracle addresses/configuration and live vault references could not be verified. No contract or on-chain accounting code was altered.

## 4. Treasury and NAV coverage

The passing focused regression run covers exact treasury classification/subtotals, unavailable USDm treatment, token-address gating, P2P exact USD conversion and mismatch rejection, exact NAV scaling, fresh composite acceptance, expired strict-cache rejection, invalid Chainlink-round rejection, missing activation policy, display-price isolation, raw unpriced balances, and incomplete-portfolio rejection. A separate `navUpdateService` test verifies exact holding values and totals at the schema's eight-decimal persistence scale.

An unpriced holding retains `balanceRaw` in NAV results when partial NAV is otherwise permitted. Full pricing continues to reject any unpriced holding. No ERC4626 underlying-unit accounting was changed.

## 5. Architecture approval

The architecture artifact records approval dated **2026-12-30**, limited to:

- The exact USDm/cUSD token.
- The exact USDm/USDT Uniswap V3 300-second TWAP.
- The exact USDT/USD Chainlink dependency.
- One composite authority only.
- No change to generic two-source quorum or other asset policies.

The artifact explicitly states that this is not production operator approval, operational risk-limit approval, or production activation approval. No external approval reference is asserted.

## 6. Migration 084 and staging

Migration `084-financial-price-provenance.ts` is present and registered as revision `084`. Its actual application in staging is **unverified**:

- No staging database connection was available (`STAGING_DATABASE_URL` was not configured).
- No staging migration-history query, schema inspection, provenance insert/read, legacy-row check, or strict financial persistence exercise was run.
- No production migration was run.

Therefore numeric precision and provenance behavior are locally reviewed from the migration definition only; staging schema and runtime behavior are not certified.

## 7. Security regression results

The passing focused suites include composite source/authority behavior, Chainlink feed validation, strict price persistence, price-oracle valuation security, treasury token-address matching, P2P amount/exact-price mismatch rejection, and decimal-string transaction-limit comparison.

The generic valuation quorum configuration was not changed. The single-authority route remains bounded to the fixed composite ID and exact USDm identity; its pool and feed dependencies remain a single vote. Composite legs are not separately aggregated. No assumed `$1` cUSD fallback was introduced, and display prices do not satisfy strict NAV valuation.

## 8. Validation commands and results

| Command | Result |
|---|---|
| `npm run test:root -- server/services/exactDecimal.test.ts server/services/navOracleService.test.ts server/services/navUpdateService.test.ts server/services/treasury-intelligence.service.test.ts server/services/p2pTransferService.test.ts server/services/cusdCompositeValuationAuthority.test.ts server/__tests__/priceService.test.ts server/__tests__/priceOracle.cusdSources.test.ts server/__tests__/priceOracle.valuationSecurity.test.ts server/__tests__/chainlinkFeedReader.test.ts server/__tests__/transactionLimitService.test.ts` | **Exit 0 — 11 files, 92 tests passed** |
| `npm run typecheck:root` | **Exit 0** |
| `npx eslint server/services/exactDecimal.ts server/services/cusdCompositeValuationAuthority.ts server/services/priceOracle.ts server/services/price.service.ts server/services/treasury-intelligence.service.ts server/services/p2pTransferService.ts server/services/navOracleService.ts server/services/navUpdateService.ts server/services/transactionLimitService.ts` | **Exit 0** |
| `git diff --check` | **Exit 0** |
| `npm run test:root -- server/__tests__/treasury-valuation-manipulation.test.ts` | **Exit 1 — infrastructure unavailable**; all 6 tests failed while loading `valuation_assets` because PostgreSQL connections to `localhost:5432` were refused (`ECONNREFUSED`). This is not a test assertion/code failure. |

Vitest emitted a pre-existing `MaxListenersExceededWarning` for `GatewayService`; the focused test assertions still passed.

## 9. Remaining blockers and readiness

- The implementation remains disabled for production financial valuation. Operational gates, exposure policy, depth evidence, and operator approval have not been established here.
- Migration 084 and financial persistence have not been verified against staging. The unavailable local PostgreSQL connection also prevented the DB-dependent treasury regression suite.
- Deployed production/staging configuration and on-chain oracle/vault references were not verified.
- The inspected Solidity vault paths use separately configured oracle interfaces; their deployment-level relationship to this server-side composite remains unknown.

**Readiness:** The code and local checks are suitable as a staging-validation candidate, but staging validation has not occurred. Do not treat this report as staging sign-off or permission to activate production valuation.
