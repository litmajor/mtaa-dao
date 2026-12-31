# cUSD/USDm oracle — Phase 1.1 trust-dependency audit

- **Audited repository HEAD:** `9aee9310c36c0651632930997ddecc8166a56a1a`
- **Network:** Celo Mainnet, chain ID 42220
- **Audit date:** 2026-12-30
- **Scope:** Existing trust policy, USDm/USDC Uniswap V3 pool, Chainlink candidate, peg fallbacks, and test coverage. No oracle logic, contract, or feed configuration was changed.

The worktree was already dirty during this audit. In particular, `inflows.ts` and `balance.ts` contain uncommitted fail-closed changes from earlier work. Findings below distinguish committed HEAD from the current worktree. The only changes made for this phase are this report and the Phase 1.1 update in `consumer-integration-map.md`.

Labels: **Fact** = directly observed in code or RPC; **Derived** = calculated from observed data; **Inference** = reasoned conclusion; **Unresolved** = evidence is insufficient.

## 1. Existing trust policy

### Acceptance and trust conditions

`PriceSource` names the source families `gateway`, `coingecko`, `ccxt`, `dexscreener`, `chainlink`, and `uniswap-v3` (`server/services/priceOracle.ts:62`). In the valuation collector, the active market sources are CCXT, CoinGecko, DexScreener, and—only for CUSD—Uniswap; Chainlink is queried separately (`:829-842`, `:896-910`). `gateway` is not collected by this valuation path.

**Fact — quorum checks** (`priceOracle.ts:529-620`):

1. The default minimum is two source families (`:127-128`); per-call options can raise it.
2. Quotes must have a positive finite price and be no older than four times `VALUATION_MAX_AGE_MS` (default 15 seconds, so 60 seconds); future-dated quotes are rejected.
3. Only one quote per `PriceSource` family is retained (`:565-573`).
4. With two quotes, a pairwise spread over the asset's allowed deviation rejects both. With more, outliers outside the allowed band from the median are removed (`:576-592`).
5. At least the minimum number of accepted families must remain (`:595-605`).
6. The result still fails closed unless an accepted quote is `ccxt` or `chainlink`, or a configured Chainlink `anchor` agrees within its anchor band (`:617-625`).

**Fact — source-specific effects**:

- CUSD, CEUR, and CKES are explicitly excluded from CCXT (`priceOracle.ts:169`, `:1001-1004`). CEX prices also require direct `/USD` markets and at least two fresh exchange quotes; stable-quoted markets are excluded (`:1001-1040`).
- DexScreener accepts only matching-chain pairs above its configured liquidity floor (default $25,000), and aggregates up to five qualifying pairs into one `dexscreener` quote (`:1051-1136`). Its multiple pools do not become independent quorum votes.
- CoinGecko contributes one `coingecko` quote family (`:1214-1287`).
- A Chainlink `quorum` quote joins the ordinary quorum and must agree. `shadow` is observed but is not included in the quorum. `anchor` does not join the ordinary quote list; it can satisfy the trust gate only when the market consensus exists and agrees with it (`:547`, `:617-620`, `:928-990`).
- Uniswap pools are summarized as one `uniswap-v3` family; the summarizer does not add overlapping pool liquidity (`celoCusdUniswapOracle.ts:230-245`).

**Fact — source independence is only partially represented.** The code limits votes by source-family label, not by operator, upstream data, venue ownership, or pool overlap. CCXT is an aggregate of exchanges; DexScreener and Uniswap are each aggregates of pools. CoinGecko and DEX observations may also ultimately reflect overlapping markets. Therefore, “two source families” is not proof of two independent economic observations.

**Fact — why DEX observations alone do not pass for cUSD.** CUSD has no CCXT vote. If CoinGecko, DexScreener, and Uniswap agree, the families can satisfy the count and deviation checks, but none is `ccxt` or `chainlink`; there is no agreeing Chainlink anchor. `fetchValuationPrice` therefore returns `null`. The existing test explicitly verifies this behavior (`server/__tests__/priceOracle.cusdSources.test.ts:113-124`).

### Chainlink validation

**Fact** (`server/services/chainlinkFeedReader.ts:260-353`):

- Startup `validate()` checks the RPC chain, expected feed description, and decimals. It does **not** call `latestRoundData()` at startup (`:260-282`).
- Each runtime `read()` pins the feed calls to the current RPC block, checks RPC block freshness, complete/positive round data, `updatedAt` not in the future, and the configured heartbeat (with a default 1.25 multiplier) (`:284-353`).
- Configuration parsing supports `kind: direct`; no USDm feed is present in the pasted configuration supplied in the conversation. That pasted configuration is not evidence of what is deployed in production.

### Uniswap reference dependency

**Fact** (`server/services/priceOracle.ts:1143-1170`): `quoteCusdUniswapValuation()` refuses to read any configured pool unless **both** CELO and USDC Chainlink feed configurations exist and both quote successfully. It then passes optional reference prices to `readCeloCusdUniswapPools()`.

The pool reader itself is per-pool: each pool is skipped only if its own quote-token USD reference is missing (`server/services/celoCusdUniswapOracle.ts:193-218`). The USDm/USDC pool needs USDC/USD, not CELO/USD. **Conclusion:** the global requirement for both references is unnecessarily strict for the direct USDm/USDC pool. This is a dependency bug in the existing reader path, not evidence that the pool should be trusted.

## 2. USDm/USDC Uniswap V3 pool

- **Pool:** `0x34757893070B0FC5de37AaF2844255fF90F7F1E0`
- **RPC:** `https://forno.celo.org`
Pinned block: `86729251` (`2026-12-30T11:26:49Z`)

### Verified pool state

| Item | Observation |
|---|---|
| Factory / fee / tick spacing | `0xAfE208a311B21f13EF87E33A90049fC17A7acDEc` / 100 / 1 |
| token0 | USDm `0x765DE816845861e75A25fCA122bb6898B8B1282a`, 18 decimals |
| token1 | Celo USDC `0xcebA9300f2b948710d2653dD7B07f33A8B32118C`, 6 decimals |
| Spot tick / 300-second mean tick | `-276323` / `-276323` |
| Spot | `1.0001673237` USDC per USDm |
| 300-second TWAP | `1.0001026441` USDC per USDm |
| TWAP-implied USDm/USD, conditional on USDC/USD = $1 | `$0.9998973664` |
| Active liquidity | `1197698540683015937` (a liquidity quantity, not USD) |
| `observationCardinality` | 1500 |
| Stored observation age | 1380 seconds at the pinned block |
| Pool balances | 57.4330898398 USDm and 265.926963 USDC |

**Fact:** `observe([300, 0])` succeeded at the pinned block. Although the newest stored observation was 23 minutes old, the pool could answer the 300-second cumulative query. The existing reader checks RPC block freshness and cardinality, but does not separately enforce a maximum age for the newest stored observation (`celoCusdUniswapOracle.ts:127-153`).

### Activity and executable-depth estimate

**Fact:** There were 10 `Swap` logs and no `Mint` or `Burn` logs in blocks `86724251–86729251`; the latest captured swap was in block `86728632`.

**Derived, approximate, not a router quote:** Tick-by-tick reconstruction at block `86729251`, using initialized ticks and active liquidity, estimates these no-fee trades to move the spot price from its starting value:

| Spot move | Direction | Approx. input | Approx. output |
|---:|---|---:|---:|
| +1% | USDm price rises | 31.38 USDC | 31.37 USDm |
| -1% | USDm price falls | 232.62 USDm | 232.61 USDC |
| +2% | USDm price rises | 31.40 USDC | 31.39 USDm |
| -2% | USDm price falls | 232.65 USDm | 232.64 USDC |
| +5% | USDm price rises | 31.49 USDC | 31.48 USDm |
| -5% | USDm price falls | 232.75 USDm | 232.73 USDC |

The approximate outputs fit within the observed token balances, but the estimate omits swap fees and fixed-point rounding and was not checked against a deployed Quoter or simulated transaction. The model also shows strong directional asymmetry and that active liquidity falls to about `5.82e12` after reaching the target ranges. Treat these figures as a warning signal, not production-grade executable quotes.

**Fact:** At near-parity reference prices, the raw balances amount to only about `$323.36`, not $10,000. `liquidityUsd` in the existing reader is calculated from balances marked at reference prices (`celoCusdUniswapOracle.ts:154-170`); it is not executable depth. The default CUSD pool floor is $10,000 (`:50-56`), so this pool cannot currently qualify.

**Inference:** The imbalance between token balances does not contradict a near-parity TWAP. Concentrated-liquidity inventory depends on position ranges and recent trades; raw balances are not a price. The tick structure gives a plausible, but highly asymmetric, explanation for the thin depth.

**Conclusion:** This pool can supply a relative USDm/USDC market observation. On the observed state it is too small for the configured valuation floor, and it is not an independent USDm/USD oracle. Do not lower the floor or mark Uniswap trusted based on parity alone. Its observations can remain diagnostic/corroborating data after a separate USD reference and depth qualification.

## 3. Chainlink USDm candidate

Candidate: `0xe38A27BE4E7d866327e09736F3C570F256FFd048`

**Fact from read-only RPC:** The address has bytecode, but calls to `description()`, `decimals()`, and `latestRoundData()` all reverted with “missing revert data.” `aggregator()` returned zero; the EIP-1967 implementation and beacon slots were zero. `phaseId()` and `owner()` returning values do not establish AggregatorV3 compatibility.

**Conclusion:** This candidate is not verified as an AggregatorV3 feed and is not usable by the current reader based on observed calls. The evidence does not establish whether it has a nonstandard proxy design.

**Unresolved:** The [public Celo feed directory](https://reference-data-directory.vercel.app/feeds-celo-mainnet.json) checked during this audit listed CELO/USD but no cUSD/USDm feed. That is directory evidence, not proof that no other valid feed exists. The Chainlink public site did not provide a usable confirmation during this audit. No production environment was inspected, and the deployed `MultiAssetVault.priceOracle` address remains unknown.

## 4. Peg fallback audit

| Path | Classification | Current finding |
|---|---|---|
| `server/services/price.service.ts:41-46, 77-130, 227-240` | **Assumed peg / fallback** | Live server code has `cUSD: 1.0` and falls back to `FALLBACK_PRICES[symbol] || 1` when no cached/live `getPrices()` result exists. `getPriceDataObjectForTreasury()` also falls back. Used by treasury APIs and `treasury-intelligence.service.ts:45-53`; this can still turn unavailable cUSD pricing into a $1 USD value. |
| `server/routes/v1/wallets/inflows.ts:156-180, 203-207, 257` | **Explicit unavailable in worktree; committed HEAD had assumed peg** | At HEAD, the null valuation became `1.0` and `stable_peg`. In the existing uncommitted worktree, it becomes `null`, `availability: unavailable`, and an error. This route change is not committed. |
| `server/routes/v1/wallets/balance.ts:186-247` | **Explicit unavailable in worktree; committed HEAD had assumed peg** | Same HEAD/worktree distinction as the inflows route. |
| `server/services/vault/vault-utilities.ts:36-48` | **Assumed peg helper, no live caller found** | Contains a cUSD `$1.00` fallback. Repository search found no call site for `getFallbackPrice()`. Treat as dormant until proven otherwise. |
| `server/services/vaultService.ts.backup` | **Backup-only assumed peg** | Tracked backup contains old peg logic; it is not the live `vaultService.ts` runtime path. |
| `client/src/api/walletApiDemo.ts:305` | **Demo/sample value** | Mock rate map includes `cUSD-USD: 1.0`; not an authoritative market quote. |
| `server/agent_wallet.ts:1071` | **Testnet-specific assumption** | A testnet token-address mapping assigns `$1.0` to Alfajores cUSD; it is not evidence for Celo mainnet USDm pricing. |
| `shared/tokenRegistry.ts:110-123` | **Metadata, not a price** | Describes cUSD as “pegged to USD” and names a CoinGecko ID. It does not itself compute a valuation, but can overstate the current trust status. |

**Risk conclusion:** Yes, unavailable market pricing can still silently produce a `$1` accounting/treasury value through `price.service.ts`. The wallet routes in the current worktree no longer do so, but the change is uncommitted and other consumers still have the fallback.

**Safe consumer behavior:** Preserve raw token amount, token address, and denomination. Represent USD valuation as unavailable (`null` plus an explicit status/reason), and calculate USD totals only from priced assets while reporting unpriced balances separately. Do not replace raw balances or accounting units with zero or a peg.

## 5. Tests and regression gaps

Focused command run against the current worktree:

```text
npx vitest run server/__tests__/priceOracle.cusdSources.test.ts server/services/celoCusdUniswapOracle.test.ts server/__tests__/chainlinkFeedReader.test.ts server/routes/v1/wallets/inflows.test.ts

Test Files  4 passed (4)
Tests       20 passed (20)
```

Existing coverage verifies off-chain agreement without Chainlink still fails the trust gate, stale CoinGecko diagnostics, pool-floor behavior, Chainlink config parsing, and the current worktree inflows response when cUSD is unavailable.

An expanded run also included `server/__tests__/treasury-valuation-manipulation.test.ts` and `server/__tests__/priceService.test.ts`: five test files passed (26 tests), while all six tests in the manipulation suite failed before their assertions because `loadValuationAllowlist()` could not connect to local PostgreSQL (`ECONNREFUSED` on `localhost:5432`). This is an environment-blocked suite, not a passing result or a confirmed code regression. The `priceService.test.ts` suite passed, but its cases cover CKES fallback behavior, not cUSD.

Coverage gaps / proposed focused tests (not added because this phase stops before production changes):

1. A direct USDm/USDC TWAP qualifies only when its pair identity, observation window, quote reference, and depth policy pass.
2. A missing CELO/USD reference does not block the direct USDm/USDC pool when USDC/USD is available; missing USDC/USD does block it.
3. Invalid, non-finite, negative, or below-floor DEX liquidity is rejected.
4. Chainlink runtime reads reject future-dated and stale rounds; existing reader checks these, but the focused test file currently covers configuration and Gateway behavior rather than these runtime cases.
5. Wallet balance and treasury consumers preserve raw cUSD while returning explicit unavailable USD valuation; no fallback is introduced through a consumer or response adapter.
6. Test the live treasury `price.service.ts` path when its oracle returns no cUSD price; it currently has no no-peg regression test.

## 6. Recommendation — extend the existing reader, do not add a new oracle contract

**Recommendation:** Extend `celoCusdUniswapOracle.ts` and its existing `priceOracle` integration rather than introducing a new oracle contract or parallel price writer. The current code already owns the Celo pool list, TWAP calculation, reference conversion, and one-family aggregation.

Before any production change:

1. Make references pool-specific so the USDm/USDC pool requires only USDC/USD; keep CELO/USD only for CELO-quoted pools.
2. Keep `uniswap-v3` as a market-observation family, not a trusted-source allowlist entry. Add source provenance/independence and executable-depth evidence before changing acceptance policy.
3. Do not treat raw balances or Uniswap liquidity units as USD TVL or executable depth. Use a verified Quoter/swap simulation or a separately validated tick math implementation for any depth threshold.
4. Remove the remaining live assumed cUSD peg in `price.service.ts` in a separately approved consumer change, preserving raw balances and making unpriced amounts explicit.
5. Keep existing fail-closed behavior until a working USDm feed or an independently justified valuation design is verified. Do not change production feed configuration or vault outage semantics based on this audit alone.
