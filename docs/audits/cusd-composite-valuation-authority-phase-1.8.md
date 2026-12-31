# cUSD Composite Valuation Authority — Phase 1.8

**Evidence date:** 2026-12-30 UTC
**Repository HEAD at inspection:** `9aee9310c36c0651632930997ddecc8166a56a1a` (`main`)
**Network:** Celo Mainnet, chain ID `42220`
**Pinned evidence block:** `86747830`
**Block timestamp:** `1798648588` (`2026-12-30T16:36:28Z`)
**Block hash:** `0x558c38b001913a41f6f1ee82b7a29e908e4034600cc94771f52ba9ada8c56cac`

## 1. Decision

**The composite authority was not implemented or enabled. cUSD remains unavailable to strict financial valuation when the existing quorum and trust policy cannot be met.**

The pool and USDT/USD feed are deployed and returned usable evidence at the pinned block. Two mandatory authorization conditions remain unresolved:

1. The composite is one authority, while the generic CUSD policy requires at least two accepted independent source families. No second CUSD source with verified dependency independence from the pool and its USDT/USD dependency was established. CoinGecko's upstream markets were not verified as independent; DexScreener can report this exact pool and is not an independent vote.
2. No production-approved feed configuration, deployed oracle reference, or production source policy was available to authenticate. Local token registry and RPC defaults do not prove production configuration.

The pool's recent stored observation and Swap event were fresh at this snapshot. However, the sampled observation history contains long and irregular quiet gaps, and the production valuation-size envelope is unknown. The snapshot alone cannot approve a lasting freshness/depth policy.

These blockers mean the requested CUSD-specific trust exception cannot safely be approved by code alone. No quorum, trust, liquidity, or peg fallback rule was weakened to force acceptance.

## 2. Scope and prior evidence reviewed

Reviewed the Phase 1.1 trust-dependency audit, Phase 1.4 price-recovery report, Phase 1.5 production-authority/trust-policy report, and Phase 1.6 financial-price-integrity report, together with the current oracle, Chainlink reader, Uniswap reader, token registry, and focused tests.

No separate Phase 1.2 or Phase 1.3 audit report was present in the repository. Earlier snapshots are treated as historical evidence, not proof of current conditions.

Production configuration was not inferred from local defaults or secret-bearing runtime files. No production-approved deployment/configuration evidence was available, and no production address was called.

## 3. Current on-chain verification

Read-only calls used the public Celo RPC at `https://forno.celo.org`. Contract reads and Quoter calls below were pinned to block `86747830`; RPC head was block `86747850` at capture, making the evidence block approximately 38 seconds old.

| Component | Address | Bytecode at pinned block | Verification |
|---|---|---:|---|
| USDm/USDT Uniswap V3 pool | `0x5dC631aD6C26BEA1a59fBF2C2680CF3df43d249f` | Yes | Pool reports the expected factory, token pair, fee, and tick spacing. |
| USDT/USD Chainlink | `0x5e37AF40A7A344ec9b03CCD34a250F3dA9a20B02` | Yes | AggregatorV3 calls succeeded; description, decimals, and round are below. |
| Uniswap V3 factory | `0xAfE208a311B21f13EF87E33A90049fC17A7acDEc` | Yes | `getPool(token0, token1, 100)` returned the specified pool. |
| QuoterV2 | `0x82825d0554fA07f7FC52Ab63c961F330fdEFa8E8` | Yes | Two-way exact-input simulations succeeded at all tested notionals. |

### Pool identity and TWAP

Token identity was checked by address, not ticker:

| Pool field | Pinned value |
|---|---|
| `token0` | USDT `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e`, 6 decimals |
| `token1` | USDm/cUSD `0x765DE816845861e75A25fCA122bb6898B8B1282a`, 18 decimals |
| Fee | `100` (0.01%) |
| Tick spacing | `1` |
| Factory relationship | Pool `factory()` and factory `getPool(...)` both match the specified factory/pool |
| Current tick / 300-second mean tick | `276314` / `276314` |
| Active liquidity | `419302649243751399371` (raw Uniswap liquidity units, not dollars) |
| Latest stored observation age | `56` seconds |

At this block, the 300-second mean tick gives **0.998997908595 USDm per USDT**, equivalently **1.001003096599 USDT per USDm**. The `slot0.sqrtPriceX96` spot conversion gives approximately **0.999081419704 USDm per USDT**, equivalently **1.000919424862 USDT per USDm**.

### Chainlink USDT/USD

| Field | Pinned value |
|---|---|
| Description | `USDT / USD` |
| Decimals | `8` |
| Round ID | `36893488147419164076` |
| Answer | `99892219` = `$0.99892219` |
| `startedAt` / `updatedAt` | `1798648515` (`2026-12-30T16:35:15Z`) |
| Age at pinned block | `73` seconds |
| `answeredInRound` | `36893488147419164076` (equal to round ID) |

The answer was positive, the round was complete, and `updatedAt` was not future-dated relative to the pinned block. The feed address is an on-chain USDT/USD feed, not a direct cUSD/USD feed. The production-configured heartbeat could not be verified. The code reader's default heartbeat factor is 1.25, but applying that to an unverified production setting would not establish production freshness.

### Derived value (evidence only; not authorized)

Using the observed USDT/USD answer, the correct orientation is:

`P(USDm/USD) = P(USDT per USDm, 300s TWAP) × P(USDT/USD, Chainlink)`

At this block, this gives approximately **$0.9999242055 per USDm**. The spot-derived comparison is approximately **$0.9998406239**. This is a market-derived diagnostic value only; it is not admitted as an authoritative financial price.

The existing token registry maps Celo mainnet cUSD to the same USDm contract address and 18 decimals. That verifies repository token identity, not an authenticated production token configuration.

## 4. Freshness and activity evidence

At the pinned block:

- The RPC evidence block was about 38 seconds behind the reported head.
- The latest stored pool observation was 56 seconds old.
- The latest `Swap` event found in the prior 1,000 blocks was at block `86747777`, 53 seconds before the evidence block; 12 Swap events appeared in that range.
- `observe([300, 0])` succeeded, and the current 300-second mean tick matched the current integer spot tick.

The stored observation and market activity were fresh in this snapshot. A separate sample of the 100 most recent initialized ring observations at the same block spanned about 25.4 days: median gap about 7,274 seconds, 95th-percentile gap about 89,660 seconds, and maximum gap about 172,956 seconds. This is irregular cadence, not evidence that the pool remains continuously fresh.

The existing strict oracle's default maximum accepted quote age is four times `VALUATION_MAX_AGE_MS` (60 seconds at the 15-second default). A 60-second observation-age ceiling would reuse that stricter existing age requirement, but the sampled ring shows that such a policy would frequently make this pool unavailable. Choosing a more permissive threshold requires a documented market-risk decision and broader cadence evidence. A successful TWAP call or a fresh RPC block must not substitute for the latest stored-observation and market-activity checks.

## 5. Executable depth

Balance-marked pool assets at the pinned block were approximately 556,015.126729 USDT and 88,378.279552 USDm, worth about **$643,787.43** using the observed reference prices. This exceeds the existing **$10,000** balance-marked floor, but that floor is not executable depth and remains unchanged.

QuoterV2 exact-input results at the same block:

| Input direction | Input | Output |
|---|---:|---:|
| USDm → USDT | 100 USDm | 100.081909 USDT |
| USDm → USDT | 500 USDm | 500.409069 USDT |
| USDm → USDT | 1,000 USDm | 1,000.816945 USDT |
| USDm → USDT | 10,000 USDm | 10,007.954473 USDT |
| USDT → USDm | 100 USDT | 99.898127345 USDm |
| USDT → USDm | 500 USDT | 499.490160494 USDm |
| USDT → USDm | 1,000 USDT | 998.979130417 USDm |
| USDT → USDm | 10,000 USDT | 9,989.577006242 USDm |

These prove that both-direction quotes were available for the tested sizes at one block. They do **not** establish the supported production valuation-size envelope: actual treasury/vault exposures and execution limits were unavailable. No claim is made that the pool supports arbitrary sizes or future states. Missing quotes, insufficient executable depth, or excessive impact must keep the composite unavailable.

## 6. Existing and proposed architecture

### Current implementation

`getValuationPrice()` gathers the existing source families, rejects invalid/stale observations and dependency overlap, applies the allowlist deviation and quorum rules, then requires an accepted CCXT or Chainlink quote (or an agreeing configured Chainlink anchor) before circuit-breaker and cache handling.

- Generic minimum quorum defaults to two and was not changed.
- CUSD is excluded from CCXT valuation.
- The current CUSD Uniswap reader does not configure the specified USDm/USDT pool; it reads the existing CELO/USDm and USDC/USDm pool list.
- The current Chainlink configuration supports direct feeds, not a structured derived authority.
- A `SourceQuote` has a source-family label and optional raw payload, but no typed composite identity/dependency contract sufficient to authorize this authority.
- Same-pool overlap checks added in Phase 1.6 remain in place when provider payloads expose pool identifiers.

### Result after Phase 1.8 investigation

No authority path was added. The intended composite remains **unavailable / diagnostic only** until the blockers in §1 are resolved. Neither leg is inserted as a separate CUSD vote, and the USDT/USD leg is not described as direct cUSD/USD Chainlink.

There is no approved explanation by which this single composite would satisfy the unchanged two-source quorum and CUSD trust gate. CoinGecko may be recorded for comparison, but its source independence is unverified and it cannot be substituted when the composite fails. DexScreener's representation of the same pool cannot count independently.

## 7. Cache, treasury, and NAV behavior

No Phase 1.8 cache schema or migration change was made. Phase 1.6's migration-safe provenance fields and precision remain the existing design; no historical row was assigned new or invented provenance.

The strict financial path continues to accept only a current strict valuation and does not fall back to display prices or unknown-provenance history. The composite's pool/feed dependencies, rounds, observation times, and policy version are **not** newly persisted as an accepted valuation because no composite authority was approved.

Treasury behavior is unchanged from Phase 1.6:

- Raw token amounts and token metadata remain available when USD price is unavailable.
- cUSD has no new `$1.00` fallback.
- Incomplete treasury value remains explicitly partial; a priced subtotal is not represented as a complete treasury value.
- NAV continues to use the strict oracle. No stale or invalid composite is authorized; with no strict CUSD valuation, CUSD remains unpriced.
- Existing circuit-breaker checks remain unchanged.

## 8. Production configuration and deployment findings

No production-approved `CHAINLINK_VALUATION_FEEDS`, production heartbeat, authenticated runtime RPC identity, deployed vault/oracle address, or deployment record was available for verification. The local Celo RPC fallback, repository token registry, and local/test configuration are not production proof.

No production configuration was changed, no deployment was performed, and no secrets were inspected or included in this report.

## 9. Tests and validation

Focused command:

```text
npx vitest run server/__tests__/priceOracle.cusdSources.test.ts server/services/celoCusdUniswapOracle.test.ts server/__tests__/priceOracle.valuationSecurity.test.ts server/__tests__/chainlinkFeedReader.test.ts
```

Result: **4 test files passed; 34 tests passed.** Vitest emitted a non-fatal `MaxListenersExceededWarning` for `GatewayService`.

These existing tests cover current CUSD source/trust behavior, pool helper behavior, valuation security, and Chainlink reader behavior. They do not exercise a newly implemented composite: no composite integration or code tests were added because the authority was not enabled.

No lint or TypeScript check was run because no TypeScript source changed. `git diff --check` was run after writing this report and passed.

No PostgreSQL-backed migration test was run. No deployment validation was performed.

## 10. Exact files changed

- `docs/audits/cusd-composite-valuation-authority-phase-1.8.md` — this evidence and decision report only.

The worktree was already dirty at inspection, including unrelated changes and image files. Existing changes were preserved. No contract, oracle implementation, production configuration, migration, or other source file was changed, and no commit was created.

## 11. Remaining risks and staging requirements

1. Obtain production-approved, redacted runtime feed configuration, heartbeat, chain/RPC identity, deployed oracle/vault references, and token configuration.
2. Establish a second CUSD authority with demonstrable dependency independence, or approve a narrowly scoped policy that meets the unchanged quorum/trust requirements without counting the composite legs as separate votes. CoinGecko independence is not established.
3. Measure pool observation and Swap cadence across representative quiet and volatile periods. Reconcile any maximum age with the strict oracle's 60-second default quote-age ceiling; document expected unavailability rather than relaxing it silently.
4. Define actual treasury/vault exposure sizes. Re-run two-way Quoter simulations at those notionals and define executable-depth and price-impact acceptance bounds without lowering the existing $10,000 balance-marked floor.
5. Only after those gates pass, implement typed composite provenance (pool, token order/decimals, fee, TWAP window/tick, observation and activity times, Chainlink feed/round/update, dependencies, depth evidence, and policy version), then test all specified failure and consumer cases.
6. Require staging verification of migration/consumer behavior, NAV/treasury partial valuation, stale observations, missing feed, failed quotes, circuit breaker, same-pool deduplication, and no assumed-peg fallback before any deployment.

**Completion status:** Phase 1.8 evidence and gating decision complete. Financial consumers remain prevented from treating display prices or legacy unknown-provenance rows as trusted USD valuations under the Phase 1.6 strict path. cUSD composite integration did not proceed; the strict cUSD price remains unavailable unless the existing trust requirements are independently satisfied.
