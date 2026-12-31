# cUSD/USDm Composite Valuation Authority — Phase 2.0 Implementation

## 1. Outcome and activation decision

Implemented the owner-approved, single cUSD/USDm composite authority:

`USDm/USDT Uniswap V3 TWAP × USDT/USD Chainlink`

Authority identity: `celo-usdm-usdt-twap-chainlink`.

**Production activation remains disabled.** Architecture approval does not verify the risk-policy owner, production configuration, deployed oracle/vault references, staging state, or actual treasury exposure envelope. Missing gates keep the value unavailable; there is no fallback to display prices, legacy cache values, another cUSD source, or `$1.00`.

The generic valuation minimum-source setting and unrelated-asset trust rules are unchanged. The composite is represented by one `cusd-composite` source quote; its USDT/USD feed and pool are dependencies, not separate cUSD votes.

## 2. On-chain identity and evidence status

No new pinned-block RPC evidence was collected for Phase 2.0. The most recent repository evidence reviewed was Phase 1.9's Celo Mainnet snapshot, pinned at block `86748889` (hash `0xfbf063c76da39b2fa5f3044e5e204695bc3c49d2c8f051bdb53bf53b45006a46`, timestamp `2026-12-30T16:54:07Z`). It recorded the specified pool and USDT/USD feed, but is historical evidence and does not establish current conditions.

Phase 1.9 reported the pool's latest initialized observation as 258 seconds old, exceeding the then-used strict 60-second age ceiling. That alone prevented acceptance for that snapshot. The implementation rechecks chain ID, bytecode presence, pool factory and token order, fee, tick spacing, decimals, pinned block hash, pool observation, recent Swap log, Chainlink round, and QuoterV2 responses at runtime. These code checks are not a substitute for revalidating current on-chain evidence before activation.

Production `CHAINLINK_VALUATION_FEEDS`, production heartbeat, authenticated RPC identity, deployed oracle/vault references, and the production token/source policy remain unverified. No secrets or production configuration were inspected.

## 3. Composite architecture and policy

The new dedicated reader computes the price from the exact USDm/USDT pool and the configured USDT/USD Chainlink feed. It checks address identity rather than relying on ticker names. Fixed-point `BigInt` arithmetic is used for tick conversion, token-decimal normalization, reciprocal price, Chainlink answer scaling, and composite calculation. The legacy consumer interface still includes a `number`; this conversion is checked for a finite positive value, while the exact decimal string is carried alongside it.

The composite path in `getValuationPrice()` / `getValuationPrices()`:

1. Requires the exact Celo USDm allowlist identity and a matching Celo USDT/USD quorum feed.
2. Checks the activation policy; any missing approval or exposure input returns unavailable before source aggregation.
3. Reads fresh pool, Chainlink, and Quoter evidence rather than reusing a cached valuation.
4. Applies the existing circuit breaker.
5. Returns a single `cusd-composite` quote with typed authority identity and evidence.

Only the exact CUSD path can use a one-authority policy. The generic `VALUATION_MIN_SOURCES` value is not changed. Same-pool DexScreener data and the two composite legs are not counted as independent evidence. If the composite path is explicitly enabled but blocked or unavailable, it returns unavailable rather than falling through to generic CUSD source aggregation.

The activation policy requires architecture and risk approval references, production RPC/feed approval, pool configuration approval, verified deployed oracle/vault references, staging and migration-084 verification, a maximum exposure notional, required depth notionals, impact/deviation limits, and a bounded activity scan. The code defaults to disabled and every operational approval/evidence field is false, null, or empty. Environment flags cannot turn it on.

## 4. Freshness and executable-depth policy

The composite rereads current evidence and bypasses in-memory valuation-cache hits. The strict maximum age is `min(60,000 ms, 4 × VALUATION_MAX_AGE_MS)`, aligned with the existing strict oracle's current quote-age rule and its 60-second default ceiling. The same bound is applied to RPC block age, the latest initialized pool observation, recent on-chain Swap activity, Chainlink observation age, and final evidence age. Chainlink's configured heartbeat validation remains in force as an additional check. Missing, stale, future-dated, uninitialized, or unverifiable data is rejected.

The 60-second default is an existing strict-age ceiling, not a claim that the pool has reliably frequent observations. Phase 1.9's pinned snapshot exceeded that ceiling and older samples showed irregular observation cadence; cUSD may consequently remain unavailable often. Do not relax this limit to force a valuation.

The existing $10,000 balance-marked liquidity floor remains unchanged. It is not treated as executable depth. The reader also requires positive active liquidity and successful QuoterV2 exact-input quotes in both directions for every configured required notional and the configured maximum supported notional. Quotes are compared to expected post-fee output and rejected when execution cost exceeds the approved maximum. The policy does not supply an exposure envelope or acceptable impact limit in this implementation, so it cannot pass activation.

## 5. Provenance, persistence, treasury, and P2P

Successful evidence carries authority and policy IDs; USDm/USDT pool and factory addresses; chain and block number/hash/time; token order/addresses/decimals; fee and tick spacing; TWAP tick/window and spot comparison; initialized observation and Swap timestamps/ages; Chainlink feed, round, answer, decimals, heartbeat, and update time; balance-marked liquidity; two-way quote inputs/outputs and execution cost; and dependency identifiers.

The strict price service validates the exact authority ID, pool/feed identities, source name, exact decimal price, upstream timestamp, dependency list, and successful checks before accepting the composite. It persists the authority and dependency evidence through migration 084's existing provenance fields; no new migration or historical provenance assignment was made in Phase 2.0. Existing migration 084 staging status is **unknown**.

Treasury intelligence accepts only the exact identified authority for USDm, retains raw token amount/address/decimals, and marks subtotal/total completeness explicitly. Unavailable cUSD remains unpriced rather than zero or `$1`. P2P USD-equivalent calculations accept the exact authority or an existing valid strict quorum; otherwise they fail closed. No token-unit business semantics were changed.

## 6. Changed files

- `server/services/cusdCompositeValuationAuthority.ts` — new composite reader, fixed-point calculations, evidence, and disabled activation policy.
- `server/services/cusdCompositeValuationAuthority.test.ts` — fixed-point, policy, identity, and invalid strict-age tests.
- `server/services/chainlinkFeedReader.ts` — pinned-block Chainlink reading and round/provenance fields.
- `server/services/priceOracle.ts` — dedicated one-authority integration, cache bypass, fail-closed routing, and diagnostics.
- `server/services/price.service.ts` — strict source/evidence validation and persistence.
- `server/services/treasury-intelligence.service.ts` — exact-authority handling for USDm treasury values.
- `server/services/p2pTransferService.ts` — strict authority validation for USD-equivalent CUSD calculations.
- Related tests: `server/__tests__/priceOracle.cusdSources.test.ts`, `server/__tests__/priceService.test.ts`, `server/services/treasury-intelligence.service.test.ts`, and `server/services/p2pTransferService.test.ts`.
- `docs/architecture/cusd-oracle/phase-2.0-architecture-approval.md` — approval scope and activation boundary.
- `docs/audits/cusd-composite-valuation-authority-phase-2.0.md` — this report.

The repository already contained other dirty worktree changes. They were not reverted or included in this report's Phase 2.0 file list.

## 7. Validation results

Focused tests initially exposed fixed-point test expectation errors, test nesting mistakes, and a generic valuation cache-key regression. These were corrected. The final focused command was:

```text
npx vitest run server/services/cusdCompositeValuationAuthority.test.ts server/__tests__/priceOracle.cusdSources.test.ts server/__tests__/priceService.test.ts server/services/treasury-intelligence.service.test.ts server/services/p2pTransferService.test.ts server/__tests__/chainlinkFeedReader.test.ts server/__tests__/priceOracle.valuationSecurity.test.ts
```

Result: **7 test files passed; 72 tests passed.** Vitest emitted a non-fatal `MaxListenersExceededWarning` for `GatewayService`.

Targeted ESLint on changed implementation source files completed with exit code 0 and no lint errors. A `--no-ignore` attempt on test files failed because those files are not included in the repository's configured TypeScript parser project; the normal lint configuration intentionally ignores them.

The first repository TypeScript check found nullable block-hash checks and a missing cooldown type key; those implementation issues were corrected. The documentation package check passed in that run, and the follow-up root check completed successfully:

```text
npm run typecheck:root
```

Result: exit code 0 with `NODE_OPTIONS=--max-old-space-size=8192`. The full `npm run typecheck` command was not rerun after those fixes. Database-backed migration validation was not run; staging/database availability is unverified.

`git diff --check` passed after the final freshness-policy and cache-key changes.

## 8. Remaining gaps and staging requirements

1. Obtain explicit single-authority risk-policy approval and set a traceable reference.
2. Verify production RPC/feed configuration, feed heartbeat, pool identity, and deployed oracle/vault references using authorized, redacted evidence.
3. Gather representative pool observation/activity cadence; retain strict freshness requirements and accept unavailability rather than weakening them.
4. Obtain real treasury/vault exposure data, approve a maximum notional and required depth notionals, and approve impact/deviation limits.
5. Verify migration 084 and consumer behavior in staging, including strict cache provenance and replay/freshness rejection.
6. Re-run pinned live checks and focused oracle, treasury, NAV, Chainlink, and P2P suites before considering activation.

No production activation, migration execution, deployment, or commit was performed.
