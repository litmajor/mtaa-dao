# cUSD oracle: source assessment (Phase 1)

Repo commit assessed: `50655b0` · Verification run at HEAD `9aee9310` on 2026-12-30 · Status: **incomplete**, on-chain evidence collected; feed/deprecation claims remain unresolved

Labels used throughout: **[Fact]** read directly from code or a fetched page · **[Inference]** follows from facts but was not observed running · **[Unverified]** a claim I could not confirm · **[Opinion]** a judgement call.

## Summary

1. cUSD pricing is not greenfield. The repo already runs a fail-closed, multi-source valuation quorum for cUSD (CoinGecko, DexScreener, a Uniswap V3 TWAP reader, optional Chainlink). The Phase 1 question is therefore "which of these sources are usable, and what is missing", not "which sources should we invent".
2. **[Fact, code and test confirmed]** Under the current implementation, cUSD cannot pass valuation without a working Chainlink-backed trusted source. CEX quotes are excluded; CoinGecko and DexScreener can form off-chain agreement but are not trusted, and the Uniswap reader itself requires Chainlink CELO/USDC USD references. `server/__tests__/priceOracle.cusdSources.test.ts` confirms the off-chain-only case fails closed.
3. **[Unverified]** The plan's statement that the Celo CUSD/USD feed shuts down on 2026-11-25 remains unconfirmed. The read-only RPC check ran successfully, but the candidate address has bytecode and all three expected AggregatorV3 calls (`description`, `decimals`, `latestRoundData`) reverted. That does not establish a shutdown date or rule out a different feed address.
4. **[Fact]** The cUSD to USDm rename is real, and the contract address did not change.

## What was verified and what was not

| Claim in the plan | Status | Evidence |
|---|---|---|
| cUSD contract is `0x765DE816845861e75A25fCA122bb6898B8B1282a` | **[Fact]** for the address in use | Same address in `shared/tokenRegistry.ts:114` and `server/services/celoCusdUniswapOracle.ts:4`; Mento forum says no address changes |
| cUSD was renamed USDm, address unchanged | **[Fact]** | [Celo forum, "Mento Stablecoin Rebranding"](https://forum.celo.org/t/mento-stablecoin-rebranding-and-strategic-evolution/12639): proposal posted 2025-11-15, MGP-12 vote live 2025-12-05, "no changes to the smart contract addresses"; a user reported on-chain `symbol()` now reads USDm |
| Chainlink Celo CUSD/USD feed shuts down 2026-11-25 | **[Unverified]** | [Chainlink deprecation docs](https://docs.chain.link/data-feeds/deprecating-feeds) rendered an empty table (only Ethereum Mainnet listed, body "Loading..."). [Chainlink changelog post of 2026-04-16](https://dev.chain.link/changelog/feeds-scheduled-for-deprecation) lists other chains, not Celo. Neither confirms nor refutes the date |
| Feed address is `0xe38A27BE4E7d866327e09736F3C570F256FFd048` | **[Fact]** the repo uses it as an example; **[Fact]** it has bytecode but does not answer the expected AggregatorV3 calls at the checked block | `docs-site/pages/integrations/index.mdx:67`; `evidence.json` records `hasCode: true` and failures for `description`, `decimals`, and `latestRoundData`. A shutdown date or another feed address remains **[Unverified]** |
| One CELO/USDm pool has about $5,110 liquidity and little volume | **[Unverified]** | The on-chain read confirms all three configured pool addresses have code and return token addresses, non-zero active liquidity, observation cardinality, and a 300 s observation. It records raw token balances, not USD TVL or volume; it therefore does not confirm the $5,110 figure. [DexPaprika's token page](https://dexpaprika.com/celo/token/0x765de816845861e75a25fca122bb6898b8b1282a) still shows only token totals |
| CoinPaprika is an independent second market-data source | **[Unverified]** | No CoinPaprika provider exists in the repo (no matches in `server/` or `shared/`). Its timestamp semantics and venue overlap with CoinGecko were not tested |
| CoinGecko `last_updated_at` is usable as an observation timestamp | **[Inference]** | Existing code reads it; whether it is the last trade or the last fetch was not tested against the live API |

## Sources that already exist in the repo

| Source | Where | How it is used today | Notes |
|---|---|---|---|
| CoinGecko (`celo-dollar`) | `valuation_assets` row, migration `039-valuation-assets.ts:41` | Counts toward quorum | Deviation band for CUSD is 0.75% (same migration) |
| DexScreener | `priceOracle.ts` via `dexscreenerClient` | Counts toward quorum only when cUSD is the base token; quote-side reads are off unless `VALUATION_DEX_ACCEPT_QUOTE_SIDE=true` | `server/__tests__/priceOracle.cusdSources.test.ts` covers base/quote handling and trusted-source behavior |
| Uniswap V3 TWAP | `server/services/celoCusdUniswapOracle.ts` | Reads 3 configured pools, 300 s TWAP, spot-vs-TWAP divergence, min liquidity default $10,000 (`CUSD_POOL_MIN_LIQUIDITY_USD`) | Needs `CELO` and `USDC` entries in `CHAINLINK_VALUATION_FEEDS` as USD references (`priceOracle.ts:1153-1162`); it is a source family, not a trusted source |
| Chainlink | `server/services/chainlinkFeedReader.ts` | Modes `off`, `shadow`, `quorum`, `anchor`; heartbeat staleness check with 1.25x factor; round sanity checks | Entirely env-configured (`CHAINLINK_VALUATION_FEEDS`). **[Fact]** no entry ships in code |
| CEX (ccxt) | `priceOracle.ts` | Excluded for cUSD (`CEX_INCOMPATIBLE_STABLES`, line 169) | |
| Mento SortedOracles | `contracts/DAOSubscriptionManager.sol:20` | On-chain KES to cUSD conversion for subscriptions | A different price (KES per cUSD), not cUSD/USD |
| CoinPaprika | none | | Not present |
| Curve | none found | | Not present |

Uniswap pools configured in `celoCusdUniswapOracle.ts:12-16`:

| Pool | Fee | Quote | Status |
|---|---|---|---|
| `0x34757893070B0FC5de37AaF2844255fF90F7F1E0` | 0.01% | USDC | Code and pair verified; active liquidity `1197698540683015937` (raw), cardinality 1500, 300 s mean tick `-276323` |
| `0x2d70cBAbf4d8e61d5317b62cBe912935FD94e0FE` | 0.01% | CELO | Code and pair verified; active liquidity `12397128257285182546467` (raw), cardinality 2000, 300 s mean tick `-29841` |
| `0x079e7A44F42E9cd2442C3B9536244be634e8f888` | 0.3% | CELO | Code and pair verified; active liquidity `801676207747024678789` (raw), cardinality 1000, 300 s mean tick `-29859` |

These observations were collected at Celo block `86725208`; the full read-only output is [evidence.json](./evidence.json). Active liquidity values are raw Uniswap V3 liquidity units, not USD amounts. The script also records raw token balances. The code rejects any pool whose observation cardinality is below 2, whose latest block is more than 120 s old, or whose USD liquidity is below the configured floor, so these reads alone do not prove that the pool passes the valuation reader's USD liquidity filter.

## Hard dependency on Chainlink

**[Fact]** `priceOracle.ts:617-626`: after quorum, a valuation is accepted only if some accepted quote is `ccxt` or `chainlink`, or the Chainlink feed is in `anchor` mode and agrees. Otherwise it logs "No trusted valuation source — fail closed" and returns `null`.

**[Fact]** `priceOracle.ts:169`: cUSD is in `CEX_INCOMPATIBLE_STABLES`, so `ccxt` never contributes for it.

**[Fact, code and test confirmed]** Therefore, with no working Chainlink-backed trusted source, cUSD cannot pass `getValuationPrice`. `server/__tests__/priceOracle.cusdSources.test.ts` verifies that two agreeing off-chain sources give `hasTrustedSource: false` and `wouldPass: false`.

**[Fact]** `server/routes/v1/wallets/inflows.ts:194` then substitutes `rate: 1.0, kind: 'stable_peg'` when the cUSD valuation is null. So the practical consequence of a dead feed is a silent $1 in at least that code path (see `consumer-integration-map.md`).

This is the concrete form of the quorum problem, independent of the unresolved 2026-11-25 date. **[Fact]** Startup `validate()` checks the feed's description and decimals (`chainlinkFeedReader.ts:259-283`), not `latestRoundData`; the candidate address failed those expected interface calls during this verification. **[Inference]** A feed that validates but later becomes stale would fail the heartbeat check in `read()` (`chainlinkFeedReader.ts:326-332`) and valuation would be unavailable rather than trusted at a stale value.

## On-chain evidence collected

The read-only script completed against `https://forno.celo.org` at block `86725208` on 2026-12-30. It confirmed the USDm token address has code, `symbol()` is `USDm`, `name()` is `Mento Dollar`, and `decimals()` is 18. All three configured Uniswap pool addresses have code and returned token pair, liquidity, slot0, and 300 s observation data.

For the candidate Chainlink address, `eth_getCode` returned code, but `description()`, `decimals()`, and `latestRoundData()` each failed with `missing revert data`. Treat the address as **not verified as a working AggregatorV3 feed**, rather than concluding the feed's shutdown date from this result.

The exact output is [evidence.json](./evidence.json). The script is read-only and sends only `eth_call`, `eth_getCode`, and block reads. The table above still contains **[Unverified]** claims: the Chainlink shutdown date and the external per-pool USD liquidity/volume figure.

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
