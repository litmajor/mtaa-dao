# cUSD Financial Price Integrity — Phase 1.6

## 1. Executive conclusion

**Verified facts**

- Treasury classification previously called `getAssetPrice()`, which served `asset_price_history` first (up to one hour based on local insertion time), then called the display `priceOracle.getPrices()` path. That cache had no authority metadata or upstream observation time.
- Treasury API price maps were display/cache prices and could be supplied by request input to the analyze endpoint.
- `asset_price_history.price_usd` was `NUMERIC(18,2)`, which rounds `$0.9999` to `$1.00`.
- The strict oracle already provides a separate allowlisted/quorum/trust/deviation/freshness/circuit-gated path.
- P2P amounts were entered as selected-wallet units, but KYC limits and KES reporting treated those units as USD. Product semantics were confirmed as **USD-equivalent** for limits/reporting.

**Implemented**

- Financial treasury valuation now goes through the strict oracle only. It never consults display cache/provider prices or request-supplied bare numbers.
- Treasury price data carries strict source, dependency, observation-time, policy-version, and rejection details. Partial totals are explicitly separate from complete treasury value.
- New historical-price rows identify display vs strict observations; historical rows are retained and left without invented provenance.
- Price history and P2P USD-equivalent amounts now retain eight fractional digits.
- cUSD P2P transfers now fail closed when strict cUSD pricing is unavailable. Token-unit balances are still debited/credited; KYC and KES calculations use the strict USD equivalent.
- USD rates for USDC, USDT, DAI, and BUSD in the wallet inflows rate endpoint, and USDC/USDT in the wallet balance exchange-rate endpoint, now come from strict oracle valuations or are unavailable. No peg is assumed there.
- Strict-oracle cached valuations are rejected when their observation age exceeds the existing oracle limit or the valuation circuit is open.
- Strict quorum source observations backed by the same identified pool cannot count twice across Uniswap and DexScreener.

**Not implemented**

- No cUSD composite authority, new feed, threshold reduction, or hardcoded cUSD peg was introduced.
- No production or deployment configuration was changed.
- No existing dirty files were reverted or cleaned up.

## 2. Financial versus display consumer classification

| Consumer/path | Classification | Before | After |
|---|---|---|---|
| `server/services/price.service.ts` — `getAssetPrice`, `getAssetPrices` | Display/provider aggregation | Cache-first, up to 1h by local `recorded_at`, then display providers and legacy fallback | Preserved for display use; new rows retain display provenance when available. It is not used for financial treasury valuation. |
| `server/api/treasury.ts` — analyze and health handlers | Financial valuation / analytics | Price map could contain display cache/provider results; analyze also accepted client-supplied numeric `priceData` | Fetches strict financial records and passes only those records to treasury classification. Health reporting returns explicit completeness and unpriced details. |
| `server/services/treasury-intelligence.service.ts` — `classifyAsset`, `generateTreasuryIntelligence` | Financial valuation and analytics | `classifyAsset` called the display/cache service | Uses a structurally validated, fresh strict valuation. Caller-supplied numeric/display prices are ignored. Retains raw amount, decimals, address, authority, observation time, dependencies, and rejected-source reasons. |
| `server/services/treasury-monitoring.service.ts` | Analytics / persisted treasury health | Incomplete valuation subtotal was stored as `total_value_usd` | `total_value_usd` is null when incomplete; metadata separately records `pricedSubtotalUSD`, status, and unpriced assets. |
| `server/services/navOracleService.ts` — holding valuation | Financial valuation | Existing `getValuationPrice()` path | Remains strict; no display service involved. |
| `server/services/vaultService.ts`, `vault/vault-utilities.ts`, `vault/vault-operations.ts` | Financial valuation | Existing strict `getValuationPrice()` paths | Remain strict. A legacy fallback helper still contains non-cUSD fixed fallback values, but repository search found no production callers of `getFallbackPrice()`. |
| `server/services/accountBalanceService.ts`, `walletAggregatorService.production.ts`, `portfolioService.ts`, `assetGraphService.ts`, `tokenService.ts` | Financial valuation / portfolio reporting | Existing `getValuationPrices()` or `getValuationPrice()` usage | Remain strict. |
| `server/routes/v1/wallets/balance.ts` and `server/routes/v1/wallets/inflows.ts` — `/rates` | Financially consequential rate reporting | cUSD was unavailable when strict pricing failed, but several other stablecoins were reported at assumed `$1` | Uses strict USDC/USDT/DAI/BUSD valuations when available; missing rates are `null` with unavailable source metadata. cUSD remains strict and fail-closed. |
| `server/routes/investment-pools.ts` — `/prices/current` and asset price display | Display-only | `getPrices()` provider path; separate valuation hints exist for allowlisted assets | Still clearly labeled/used as display data; existing valuation hints remain strict. |
| `server/routes/v1/yuki/market.ts`, `server/routes/v1/yuki/dex.ts`, `server/services/assetStateEngine.ts`, `dexAssetDiscoveryService.ts`, `performanceTrackingService.ts`, `ohlcvService.ts` | Display, analytics, or quote context | `getPrices()` | Retained as display/market observations. These do not authorize treasury valuation. Trading execution consumers found in the repository also use dedicated execution/strict paths in addition to display quote data. |
| `server/routes/v1/yuki/staking.ts` USD estimates | Financial reporting of token-denominated staking | Used `getPrices()` for USD estimates | Now uses strict valuation. Token staking is not blocked solely because an informational USD estimate is unavailable. |
| `server/core/agents/gateway/index.ts` — execution safety check | Trading/execution | Missing price was replaced with `$1` when estimating notional | Missing/non-positive price now marks execution unsafe with `price_unavailable`. |
| `server/services/p2pTransferService.ts` and P2P panel/API | Financial transfer, KYC limits, and KES reporting | Entered wallet units were treated directly as `amountUSD` | API accepts `amountToken`; strict token/USD price converts it for KYC/KES. Ledger debit/credit remain in token units. Unavailable strict pricing rejects the transfer. |

`priceOracle.getPrices()` remains an availability-oriented display API; `getValuationPrice()` and `getValuationPrices()` remain the strict authority. This change does not convert every market widget or trading chart to strict marks.

## 3. Cache schema and migration

### Schema change

`shared/schema.ts` — `assetPriceHistory` now uses:

- `price_usd NUMERIC(24,8)`
- nullable `valuation_kind` (`display` or `strict` for new writes; null means legacy/unknown)
- nullable `source_identity`
- nullable JSONB `source_dependencies`
- nullable `observed_at`
- nullable `policy_version`
- nullable JSONB `source_evidence`

`server/db/migrations/084-financial-price-provenance.ts` adds these fields and an index for symbol/kind/recorded time. It also expands the P2P USD-equivalent amount to `NUMERIC(24,8)` and adds token amount and valuation provenance fields.

### Why `NUMERIC(24,8)`

Existing price and token/account amounts commonly use scale 8, including `NUMERIC(18,8)`, and existing valuation-related columns use `NUMERIC(24,8)`. Eight fractional digits preserve meaningful sub-cent stablecoin deviations such as `$0.9999`. Precision 24 leaves 16 integer digits, substantially wider than current `NUMERIC(18,8)` while preserving the established eight-decimal representation. The value is not a token balance limit; `amount_usd` remains a USD-equivalent record.

### Preservation and legacy policy

- The migration alters numeric types in place and does not delete or rewrite historical values other than the lossless numeric type conversion.
- No historical row receives a fabricated `valuation_kind`, source, dependency, or observation timestamp. All new columns remain null on old rows, explicitly representing unknown/legacy provenance.
- P2P rows already in the table have null `amount_token` and valuation metadata after migration. APIs identify their valuation as `legacy-unverified`; they do not present old `amount_usd` as a verified USD equivalent, and do not claim historical KES reporting as verified.
- `recorded_at` remains the local insertion time; `observed_at` is stored separately as the upstream/valuation observation time.
- `server/services/price.service.ts` and `server/services/rebalancingService.ts` label display-price inserts as display observations with provider-family identity and observed time where available. Strict rows store source-family identities, dependency IDs, source evidence, observation time, and policy version.

The migration runner revision is bumped from `083` to `084`. Database application was not run during this task.

## 4. Provenance and freshness rules

### Financial path

`getFinancialAssetPrices()` in `server/services/price.service.ts` calls only `priceOracle.getValuationPrices()`. It does not read `asset_price_history`, call `getPrices()`, or use the legacy fallback map. Before returning a price it verifies:

- the oracle returned an allowlisted strict valuation;
- the current policy is available;
- price is finite and positive;
- `asOf` exists, is finite, is not future-dated, and is within the oracle’s current maximum quote age;
- source count meets the oracle’s current minimum quorum;
- all source families are known to the oracle and each source timestamp is valid and fresh;
- the trusted-source requirement is represented by CCXT, Chainlink, or an agreed Chainlink anchor.

It records strict observation evidence but does not use a database price-history row for future financial cache hits. Oracle memory-cache reuse remains controlled by existing valuation TTL/freshness configuration. `getValuationPrice()` now checks circuit status before returning its cached value and rejects future-dated/expired cached entries.

The strict price object is validated again by treasury classification, including the policy age carried with the returned value. A stale or malformed object supplied by another caller cannot qualify as a financial treasury price.

### Source independence

`PriceOracleService.fetchValuationPrice()` already deduplicates one quote per source family. It now also extracts pool/pair addresses from nested source evidence and rejects overlapping pool dependencies; Uniswap V3 is preferred over a DexScreener representation of the same pool. `diagnoseValuation()` reports the same exclusion. This does not treat the derived composite authority as independent or integrate the Phase 1.5 composite design.

For sources without a concrete pool address, provenance records a source-family dependency. That is conservative and explainable but cannot prove independence across separate upstream aggregators’ unpublished market inputs.

## 5. Treasury behavior

- `getPriceDataObjectForTreasury()` now projects the strict financial result, rather than `getAssetPrices()` display data.
- The analyze handler no longer accepts `req.body.priceData` as an authority. `generateTreasuryIntelligence()` also ignores caller-supplied numbers and accepts only strict financial records with recognized authority metadata and fresh observation time.
- `classifyAsset()` preserves the original raw token amount, decimals, chain, and token address even when USD valuation is unavailable.
- A classification exposes `priceSource`, `priceObservedAt`, `pricePolicyVersion`, `priceDependencies`, `priceSourcesUsed`, `priceSourcesRejected`, `valuationStatus`, and an unavailable reason.
- `crossChainState.totalValueUSD` is now `null` unless all assets are priced. A priced subtotal, when any asset is priced, is separately exposed as `pricedSubtotalUSD`; the scope is identified as `priced-assets-only`.
- Unpriced assets retain amount/token metadata and valuation failure reason. Treasury and monitoring output explicitly report complete, partial, or unavailable valuation; a priced subtotal is not called the whole treasury value.
- Treasury health persistence writes a null full value for incomplete pricing and places subtotal/completeness details in metadata.
- No cUSD `$1` fallback exists in the strict path. With no strict cUSD quorum, the cUSD classification and full treasury value remain unavailable.

## 6. P2P findings and correction

**Verified code facts:** The UI’s amount input is bounded by the selected wallet’s balance and submits that amount. The service debits and credits the same selected-currency account units. Separately, `transactionLimitService` and USD/KES conversion consume the field named `amountUSD`. The route calls accepted currencies “USD-denominated stablecoins.”

**Business semantics:** The user confirmed that transaction limits and KES reporting are intended to use USD-equivalent value. The transfer itself continues to settle in the selected token units.

**Implemented behavior:**

1. The endpoint accepts `amountToken` and the selected currency.
2. `resolveP2PUsdEquivalent()` obtains the strict token valuation. It rejects missing, stale, malformed, or non-strict prices with `USD_VALUATION_UNAVAILABLE` before applying KYC limits or doing KES conversion.
3. The sender and receiver ledgers are debited/credited by `amountToken`, never by computed USD.
4. KYC transaction-limit checks, recorded transfer `amount_usd`, and USD-to-KES reporting use the calculated USD equivalent. P2P also requests a fresh USD/KES rate and fails instead of using the exchange-rate service's otherwise-permitted stale cache.
5. New P2P records preserve token amount, USD price, authority identity, dependency IDs, upstream observation time, and policy version.
6. Duplicate idempotency checks run before requesting a fresh price, so a replay can return the original persisted result without requiring a new quote.
7. Legacy P2P history is identified as unverified, with no claimed historical USD/KES equivalent.

The USD currency code is treated as a fiat unit, not a stablecoin peg. No account conversion behavior was verified against a production ledger; existing account currency semantics remain an operational assumption.

## 7. Other price assumptions found

- The wallet rate endpoints had assumed `$1` for USDC/USDT and, in inflows, DAI/BUSD. Those reported rates now use strict observations or are null.
- Gateway execution-safety notional estimation used `(price || 1)`. It now fails closed if price is missing/non-positive.
- `server/services/vault/vault-utilities.ts` has an unused legacy `getFallbackPrice()` helper with USDC/USDT fixed values and a generic fallback. Repository reference search found no production call site; the actual `getTokenPriceUSD()` valuation method is strict. The unused helper was not expanded into a new financial path.
- Display-only provider aggregation and legacy non-cUSD fallback behavior in `price.service.ts` remain for compatibility. Those values must not be re-used as authoritative financial valuation.
- `exchangeRateService.convertKEStoUSD()` derives USD from a USD/KES exchange rate; it reports fiat USD rather than valuing a cUSD token. Its comment still mentions the historical cUSD equivalence and should be reviewed separately if the business model changes.

## 8. Exact files changed

- `server/services/price.service.ts`
- `server/services/priceOracle.ts`
- `server/services/treasury-intelligence.service.ts`
- `server/services/treasury-monitoring.service.ts`
- `server/api/treasury.ts`
- `server/services/rebalancingService.ts`
- `server/services/p2pTransferService.ts`
- `server/services/exchangeRateService.ts`
- `server/routes/p2p-transfers.ts`
- `server/routes/v1/wallets/balance.ts`
- `server/routes/v1/wallets/inflows.ts`
- `server/routes/v1/yuki/staking.ts`
- `server/core/agents/gateway/index.ts`
- `shared/schema.ts`
- `shared/p2pTransferSchema.ts`
- `server/db/migrations/index.ts`
- `server/db/migrations/084-financial-price-provenance.ts` (new)
- `client/src/components/wallet/P2PTransferPanel.tsx`
- `server/__tests__/priceService.test.ts`
- `server/__tests__/priceOracle.valuationSecurity.test.ts`
- `server/services/treasury-intelligence.service.test.ts`
- `server/services/p2pTransferService.test.ts` (new)
- `server/__tests__/exchangeRateService.test.ts`
- `server/routes/v1/wallets/inflows.test.ts`

Other previously dirty files remain untouched by this phase unless listed above. Any pre-existing PNG deletions remain untouched; this phase did not edit or commit PNG files.

## 9. Tests and verification evidence

Focused command:

```text
npx vitest run server/__tests__/priceService.test.ts server/services/treasury-intelligence.service.test.ts server/services/p2pTransferService.test.ts server/__tests__/priceOracle.valuationSecurity.test.ts server/routes/v1/wallets/inflows.test.ts server/services/vault/vault-utilities.test.ts server/__tests__/exchangeRateService.test.ts
```

Result: **7 test files passed, 45 tests passed**.

Coverage added or updated includes:

- display cache and legacy unknown-provenance records cannot satisfy financial valuation;
- strict fresh valuation persistence retains fractional precision, authority, observation time, policy version, and dependencies;
- expired, missing-observation, and invalid-source valuations are rejected;
- strict oracle cache reuse expires and a circuit-open cache is rejected;
- Uniswap and DexScreener observations of the same pool cannot count twice;
- unavailable cUSD and partial treasury values remain explicit;
- caller-provided display prices are ignored by treasury intelligence;
- CKES display behavior remains covered by the existing price-service test suite;
- P2P strict USD conversion, unavailable-price failure, and USD fiat-unit behavior;
- wallet inflows rates no longer assume stablecoins are exactly `$1`.

Lint command:

```text
npx eslint server/services/price.service.ts server/services/priceOracle.ts server/services/treasury-intelligence.service.ts server/services/p2pTransferService.ts server/services/exchangeRateService.ts server/routes/p2p-transfers.ts server/routes/v1/wallets/balance.ts server/routes/v1/wallets/inflows.ts server/routes/v1/yuki/staking.ts server/core/agents/gateway/index.ts shared/schema.ts shared/p2pTransferSchema.ts server/db/migrations/084-financial-price-provenance.ts server/services/rebalancingService.ts server/api/treasury.ts server/services/treasury-monitoring.service.ts
```

Result: completed with exit code 0; **no lint errors**.

TypeScript checks attempted:

```text
npm run check -- --pretty false
```

Result: Node exited with code 134 after running out of its default ~2 GB heap. This is an environment/resource failure, not a reported TypeScript diagnostic.

```text
$env:NODE_OPTIONS='--max-old-space-size=8192'; npx tsc --noEmit --incremental false --pretty false
```

Result: **passed** with exit code 0.

Diff hygiene:

```text
git diff --check
```

Result: passed with no whitespace errors.

No database migration or PostgreSQL-backed verification was run. The report does not claim migration execution or database-backed test success.

## 10. Remaining gaps and risks

1. **cUSD remains unavailable by design** until the existing strict oracle can form its current quorum. This phase did not implement the Phase 1.5 composite-authority proposal.
2. **Persistent strict-price cache reuse is intentionally absent.** Strict valuations are recorded for audit/history, but financial reads do not trust a DB row; they use the strict oracle and its current in-memory cache policy.
3. **Upstream timestamp fidelity depends on source adapters.** Some source quotes expose a source observation timestamp; others use the oracle’s observation/receipt time. The stored value faithfully records the strict oracle’s `asOf`, not an independently reconstructed upstream timestamp.
4. **Source independence is limited by available evidence.** Pool-address overlap is now detected when source payloads expose addresses; aggregator/provider market overlap without those identifiers cannot be proven from repository data.
5. **DB rollout required.** Deploying application code without applying migration `084` will cause reads/writes referencing new fields to fail. Do not deploy the code until the migration is applied and verified on a staged database.
6. **Legacy history remains unknown.** Older asset-price rows remain available for display/history but cannot authorize a financial mark. Legacy P2P records are shown without verified historical USD/KES conversion.
7. **Migration execution and PostgreSQL data validation remain outstanding.** Confirm current table presence, row counts, and scale conversion on staging before production rollout.
8. **The default TypeScript check exceeded Node’s memory cap.** The expanded-heap check passed; use the documented memory setting in constrained environments.

## 11. Completion status

Financial treasury consumers now cannot obtain an authoritative mark from display cache/provider prices, legacy rows with unknown provenance, or a stale strict valuation object. Unavailable cUSD remains explicitly unavailable; incomplete treasury output is not represented as a complete total. P2P applies the confirmed USD-equivalent semantics for limits/reporting while preserving token-unit settlement.

No contract, production configuration, feed address, or composite-authority code was changed. No commit was created.
