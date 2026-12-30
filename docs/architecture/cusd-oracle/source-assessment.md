# cUSD oracle: source assessment (Phase 1)

Repo commit: `50655b0` · Assessed: 2026-12-30 · Status: **incomplete**, on-chain evidence not yet collected

Labels used throughout: **[Fact]** read directly from code or a fetched page · **[Inference]** follows from facts but was not observed running · **[Unverified]** a claim I could not confirm · **[Opinion]** a judgement call.

## Summary

1. cUSD pricing is not greenfield. The repo already runs a fail-closed, multi-source valuation quorum for cUSD (CoinGecko, DexScreener, a Uniswap V3 TWAP reader, optional Chainlink). The Phase 1 question is therefore "which of these sources are usable, and what is missing", not "which sources should we invent".
2. **[Inference]** At this commit, cUSD valuation can only succeed if Chainlink participates. CEX quotes are excluded for cUSD by design, and the only sources the code treats as "trusted" are `ccxt` and `chainlink`. If the Chainlink feed is dead or unconfigured, cUSD valuation returns `null`. See "Hard dependency on Chainlink" below.
3. **[Unverified]** The plan's statement that the Celo CUSD/USD feed shuts down on 2026-11-25 was not confirmed. The two Chainlink pages I could open do not list any Celo feed. It must be settled with an on-chain read, which this environment cannot do (Celo RPC hosts are blocked by the sandbox proxy).
4. **[Fact]** The cUSD to USDm rename is real, and the contract address did not change.

## What was verified and what was not

| Claim in the plan | Status | Evidence |
|---|---|---|
| cUSD contract is `0x765DE816845861e75A25fCA122bb6898B8B1282a` | **[Fact]** for the address in use | Same address in `shared/tokenRegistry.ts:114` and `server/services/celoCusdUniswapOracle.ts:4`; Mento forum says no address changes |
| cUSD was renamed USDm, address unchanged | **[Fact]** | [Celo forum, "Mento Stablecoin Rebranding"](https://forum.celo.org/t/mento-stablecoin-rebranding-and-strategic-evolution/12639): proposal posted 2025-11-15, MGP-12 vote live 2025-12-05, "no changes to the smart contract addresses"; a user reported on-chain `symbol()` now reads USDm |
| Chainlink Celo CUSD/USD feed shuts down 2026-11-25 | **[Unverified]** | [Chainlink deprecation docs](https://docs.chain.link/data-feeds/deprecating-feeds) rendered an empty table (only Ethereum Mainnet listed, body "Loading..."). [Chainlink changelog post of 2026-04-16](https://dev.chain.link/changelog/feeds-scheduled-for-deprecation) lists other chains, not Celo. Neither confirms nor refutes the date |
| Feed address is `0xe38A27BE4E7d866327e09736F3C570F256FFd048` | **[Fact]** that the repo uses it as an example | `docs-site/pages/integrations/index.mdx:67`. Whether it responds on Celo is **[Unverified]** |
| One CELO/USDm pool has about $5,110 liquidity and little volume | **[Unverified]** | [DexPaprika's token page](https://dexpaprika.com/celo/token/0x765de816845861e75a25fca122bb6898b8b1282a) (page modified 2026-12-29T16:41Z) shows only token totals: about $121.45K liquidity across all pools, about $92.91K 24h volume, 148 pools. No per-pool figures are shown, so the $5,110 figure could not be checked |
| CoinPaprika is an independent second market-data source | **[Unverified]** | No CoinPaprika provider exists in the repo (no matches in `server/` or `shared/`). Its timestamp semantics and venue overlap with CoinGecko were not tested |
| CoinGecko `last_updated_at` is usable as an observation timestamp | **[Inference]** | Existing code already reads it (`priceOracle.cusdSources.test.ts:63`), but whether it is the last trade or the last fetch was not tested against the live API |

## Sources that already exist in the repo

| Source | Where | How it is used today | Notes |
|---|---|---|---|
| CoinGecko (`celo-dollar`) | `valuation_assets` row, migration `039-valuation-assets.ts:41` | Counts toward quorum | Deviation band for CUSD is 0.75% (same migration) |
| DexScreener | `priceOracle.ts` via `dexscreenerClient` | Counts toward quorum only when cUSD is the base token; quote-side reads are off unless `VALUATION_DEX_ACCEPT_QUOTE_SIDE=true` | Test at `priceOracle.cusdSources.test.ts:85-91` shows why it often does not count |
| Uniswap V3 TWAP | `server/services/celoCusdUniswapOracle.ts` | Reads 3 configured pools, 300 s TWAP, spot-vs-TWAP divergence, min liquidity default $10,000 (`CUSD_POOL_MIN_LIQUIDITY_USD`) | Needs `CELO` and `USDC` entries in `CHAINLINK_VALUATION_FEEDS` as USD references (`priceOracle.ts:1153-1162`); it is a source family, not a trusted source |
| Chainlink | `server/services/chainlinkFeedReader.ts` | Modes `off`, `shadow`, `quorum`, `anchor`; heartbeat staleness check with 1.25x factor; round sanity checks | Entirely env-configured (`CHAINLINK_VALUATION_FEEDS`). **[Fact]** no entry ships in code |
| CEX (ccxt) | `priceOracle.ts` | Excluded for cUSD (`CEX_INCOMPATIBLE_STABLES`, line 169) | |
| Mento SortedOracles | `contracts/DAOSubscriptionManager.sol:20` | On-chain KES to cUSD conversion for subscriptions | A different price (KES per cUSD), not cUSD/USD |
| CoinPaprika | none | | Not present |
| Curve | none found | | Not present |

Uniswap pools configured in `celoCusdUniswapOracle.ts:12-16`:

| Pool | Fee | Quote | Status |
|---|---|---|---|
| `0x34757893070B0FC5de37AaF2844255fF90F7F1E0` | 0.01% | USDC | liquidity and cardinality **[Unverified]** |
| `0x2d70cBAbf4d8e61d5317b62cBe912935FD94e0FE` | 0.01% | CELO | **[Unverified]** |
| `0x079e7A44F42E9cd2442C3B9536244be634e8f888` | 0.3% | CELO | **[Unverified]** |

The code rejects any pool whose observation cardinality is below 2, whose latest block is more than 120 s old, or whose liquidity is below the floor, so a thin pool is already excluded rather than trusted.

## Hard dependency on Chainlink

**[Fact]** `priceOracle.ts:617-626`: after quorum, a valuation is accepted only if some accepted quote is `ccxt` or `chainlink`, or the Chainlink feed is in `anchor` mode and agrees. Otherwise it logs "No trusted valuation source — fail closed" and returns `null`.

**[Fact]** `priceOracle.ts:169`: cUSD is in `CEX_INCOMPATIBLE_STABLES`, so `ccxt` never contributes for it.

**[Inference]** Therefore, with no working Chainlink feed, cUSD can never pass `getValuationPrice`. The test `priceOracle.cusdSources.test.ts:113-122` demonstrates the same outcome: two agreeing off-chain sources give `hasTrustedSource: false` and `wouldPass: false`.

**[Fact]** `server/routes/v1/wallets/inflows.ts:194` then substitutes `rate: 1.0, kind: 'stable_peg'` when the cUSD valuation is null. So the practical consequence of a dead feed is a silent $1 in at least that code path (see `consumer-integration-map.md`).

This is the concrete form of the quorum problem, and it is independent of whether the 2026-11-25 date is right: a feed that is deprecated, frozen, or simply never configured has the same effect. **[Fact]** Startup `validate()` checks only the feed's description and decimals (`chainlinkFeedReader.ts:259-283`), so a frozen feed passes startup. **[Inference]** Each later `read()` would then throw on the heartbeat check (`chainlinkFeedReader.ts:326-332`), `quoteChainlink` would record "read failed" and return `null`, and the result is "unavailable" rather than a wrong price. I did not run this path.

## Evidence still to collect

Run from a machine that can reach Celo:

```bash
CELO_RPC_URL=https://forno.celo.org node docs/architecture/cusd-oracle/verify-sources.mjs > evidence.json
```

`verify-sources.mjs` is read-only. It records: token symbol/decimals, whether the Chainlink feed has code and its latest round and age, and for each configured pool the token pair, active liquidity, observation cardinality, a 300 s TWAP tick and token balances. Attach `evidence.json` to this folder. Exit condition for Phase 1 is that the table above has no **[Unverified]** left in the first three rows.

Also needed, not scriptable from here:

- Confirm the Chainlink deprecation date on the live Chainlink feed page for Celo CUSD/USD (the docs page needs a browser to render its table).
- Per-pool liquidity and 7-day volume for the pools above, from an indexer you trust.
- CoinGecko and CoinPaprika timestamp semantics against their live APIs, and which exchanges each aggregates for cUSD.
- Whether `CHAINLINK_VALUATION_FEEDS` is set in the production environment, and in which mode.
- The actual `valuation_assets` row for CUSD in production (the migration seeds 0.75%, but the row can have been edited).

## Questions for the owner

1. Is `CHAINLINK_VALUATION_FEEDS` populated in production today, and for which symbols?
2. Is a deployed contract implementing `getPrice(address)` in use by any `MultiAssetVault`? None exists in `contracts/` (see integration map).
3. Where did the 15% performance fee and 2% management fee in the plan come from? The repo's `MultiAssetVault` sets `performanceFee = 200` (2%) at `MultiAssetVault.sol:164`, and no management fee was found.
