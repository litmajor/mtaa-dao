# cUSD pricing architecture: plan versus repository (Phase 1)

Repo commit: `50655b0` · Assessed: 2026-12-30 · Labels: **[Fact]** read from code · **[Inference]** reasoned, not run · **[Opinion]** judgement · **[Unverified]** not confirmed

## Position

The four-layer design in the plan (observation, aggregation, on-chain authority, consumers) is a reasonable target. But layers 1 and 2 largely exist already, layer 3 does not exist at all, and layer 4 has fewer consumers than the plan assumes. **[Opinion]** The next step should be to close specific gaps in what exists, not to start a parallel `services/pricing/` tree. Two competing cUSD price implementations is the exact failure the plan warns about.

## Layer by layer

| Plan layer | What the plan proposes | What exists at `50655b0` | Gap |
|---|---|---|---|
| 1. Observation sources | CoinGecko, CoinPaprika, Uniswap/Curve TWAP, Mento reference | CoinGecko, DexScreener, Uniswap V3 TWAP (3 pools), Chainlink reader. No CoinPaprika, no Curve, no Mento price reader | Source registry with provenance metadata (venue, fetch vs source timestamp, liquidity); CoinPaprika and Mento are additions, not replacements |
| 2. Aggregation | Weighted median, observation quorum (3 normal, 2 degraded), decimal-safe math, health states | Median of independent source families, `valuationMinSources` default 2, outlier rejection vs median, circuit breaker (8% jump, 60 s freeze), `confidence` score, `diagnoseValuation()` | No degraded/normal distinction in the return value (it is a price or `null`); floats used in the Uniswap reader; no persisted observation history found |
| 3. On-chain authority | `CUSDPriceOracle.sol` with EIP-712 reporters, 2-of-3 quorum, circuit breaker, status enum | **Nothing.** No contract in `contracts/` implements `getPrice(address)` or `getPrice()`; only interfaces and a test helper | Entire layer |
| 4. Consumers | MultiAssetVault, MaonoVault, SavingsVaults, ChamaTreasury, collateral | `MultiAssetVault` calls `IPriceOracle.getPrice(token)`. `MaonoVault` calls a no-argument `getPrice()` for MTAA spawn cost. SavingsVault, ChamaTreasury, LoanFacility, MicroLoanFacility contain no price calls. Server side: `navOracleService`, `inflows.ts`, others | See `consumer-integration-map.md` |

Facts behind the table:

- **[Fact]** Quorum constants: `valuationMinSources` default 2, `valuationMaxAgeMs` default 15,000, quotes older than 4x that are rejected, `circuitMaxJumpPct` default 8, `circuitWindowMs` default 60,000 (`priceOracle.ts:127-138`, `552-558`, `633-634`). All are env-overridable.
- **[Fact]** One quote per source family counts toward quorum (`priceOracle.ts:564-570`), and the Uniswap reader deliberately does not sum liquidity across pools (`celoCusdUniswapOracle.ts:242`). The existing code already follows the plan's "do not mistake overlapping sources for independence" principle.
- **[Fact]** `navOracleService.ts` uses `bigint` fixed-point at 1e8 and marks only through `priceOracle.getValuationPrice`, fail-closed per asset. This is the same 8-decimal convention the plan proposes, and matches `MultiAssetVault`'s "USD scaled by 1e8" (`MultiAssetVault.sol:46`).
- **[Fact]** `celoCusdUniswapOracle.ts` does price math in JavaScript `number` (`Math.pow(1.0001, tick)`, `Number(ratioScaled)`), which does not meet the plan's "no floating point for aggregation" rule. `priceOracle.ts` quotes are `number` as well. The 1e8 conversion happens downstream in the NAV service.

## Where I disagree with, or want to qualify, the plan

1. **The plan treats the trusted-source rule as new, but it is already the binding constraint.** For cUSD only Chainlink can satisfy `hasTrustedSource` (see `source-assessment.md`). Adding CoinPaprika as a source does not change that: it would be a second off-chain aggregator and would still not count as trusted. Any new source has to be given a trust role explicitly, or cUSD valuation stays dependent on Chainlink. **[Opinion]** This is the first decision to make (see "Decisions").
2. **"Three reporters" only helps if three parties run them.** The plan says this itself, but the deployment plan reads as if the team would run all three. If one operator holds all three keys, a 2-of-3 quorum protects against a crashed process, not against a compromised operator or a bad data feed. **[Inference]** Before building the contract, decide who the reporters are. If it is one team, a single-signer oracle with strong off-chain validation plus an on-chain deviation guard is simpler and no weaker in trust terms.
3. **Parameter conflicts to reconcile, not duplicate.**

   | Parameter | Plan | Repo today |
   |---|---|---|
   | Observations for normal | 3 | min 2 (`VALUATION_MIN_SOURCES`) |
   | Freshness | 5 minutes | 15 s default, rejects at 60 s |
   | Automatic deviation limit | 1% from last accepted | 0.75% between sources for CUSD (`039-valuation-assets.ts:41`, seeded value); 8% jump circuit breaker vs last/anchor |
   | Circuit breaker recovery | explicit recovery process | automatic unfreeze after 60 s window |

   **[Opinion]** The repo's 60 s auto-unfreeze is looser than the plan's "explicit recovery" and is worth tightening for any consumer that moves money. Note also that the plan's own caution applies: a large move may be a real depeg, so the breaker should stop automatic publication, not decide that the move is false.
4. **On-chain price for a cUSD-denominated vault may be unnecessary.** `MaonoVault` is ERC-4626 with cUSD as its asset; its share accounting is in cUSD units and it contains no fee logic (no `performanceFee` or `managementFee` matches). Pricing cUSD in USD matters only where a USD-denominated figure is computed: `MultiAssetVault`, the off-chain NAV service, and wallet displays. **[Inference]** from grep and reading `MaonoVault.sol:640-672, 691-735`; I did not read every function.
5. **The plan's consumer policy table assumes withdrawals can be queued or exit in kind.** Neither is implemented in `MultiAssetVault`, which hard-reverts with `"Stablecoin oracle malfunction"` when `getPrice(stablecoin)` returns 0 (`MultiAssetVault.sol:300, 379, 472, 498`). That revert already blocks withdrawals at line 379 when the stablecoin price is unavailable. Changing it to a queue is a contract design change, not an integration detail.
6. **Interface change is breaking.** The plan's `latestPrice()` returning a struct with a status enum is not what `MultiAssetVault` consumes. A compatibility adapter that exposes `getPrice(address)` and reverts unless status is NORMAL would let consumers adopt it without code changes; richer policies need contract updates.

## What I would build, in order

**[Opinion]** Ordering by risk removed per unit of work:

1. **Stop silent $1.** Replace the `stable_peg` fallback for cUSD at `inflows.ts:194` with an explicit "unpriced" result. No new infrastructure; removes a live violation of the plan's own principle.
2. **Settle the Chainlink question with evidence** (run `verify-sources.mjs`). The architecture branches on the answer.
3. **Add a trust role for a non-Chainlink source**, or accept Chainlink-only and document the outage behaviour. This is the quorum problem.
4. **Introduce a typed return** from `getValuationPrice` distinguishing normal, degraded and unavailable, without changing existing callers' behaviour.
5. **Only then** decide whether an on-chain oracle is warranted, based on which contract actually needs a cUSD/USD price (today: `MultiAssetVault`, via a contract that is not in this repo).

## Decisions needed from the owner

1. Which contract address is `MultiAssetVault.priceOracle` in any deployment, and what implements it?
2. Who would operate reporters: three distinct parties, or one team?
3. Should a second off-chain aggregator ever count as a trusted source for stablecoins, or must trust be on-chain or CEX-derived?
4. Is a degraded price (2 sources) acceptable for any money-moving path, or only for display?
5. Is the 60 s automatic circuit-breaker unfreeze acceptable, or should recovery be manual for stablecoins?
