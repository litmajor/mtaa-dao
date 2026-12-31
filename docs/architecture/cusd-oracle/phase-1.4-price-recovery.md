# cUSD/USD Price Recovery — Phase 1.4 Evidence Report

**Evidence date:** 2026-12-30 UTC
**Repository HEAD:** `9aee9310c36c0651632930997ddecc8166a56a1a` (`main`)
**Network:** Celo Mainnet, chain ID `42220`
**Pinned on-chain snapshot:** block `86736702`, timestamp `1798637460` (`2026-12-30T13:31:00Z`), hash `0x32a981b5069cf260feed2f3c05d25fc0598f93da75682664070177baef2450b6`

This is a read-only investigation. No production pricing code, feed configuration, vault code, or contracts were changed. The worktree was already dirty, including the Phase 1.2/1.3 changes and unrelated edits; those changes were preserved. This report is the only file added for Phase 1.4.

## Executive answers

1. **Where can MtaaDAO obtain a defensible cUSD/USD price?**
   The strongest market candidate found is the live Uniswap V3 USDm/USDT pool at `0x5dC631aD6C26BEA1a59fBF2C2680CF3df43d249f`, combined with the verified USDT/USD Chainlink feed. Its 300-second TWAP implied about **$0.999924/USDm** at the pinned block, and Quoter calls showed useful two-way executable depth. This is a market observation, not an assumed peg. It is not presently configured in the application's cUSD Uniswap reader, and this one source family cannot pass the current cUSD trust gate on its own.
2. **Why does the current implementation fail?**
   cUSD is excluded from CCXT valuation. The candidate cUSD/USD address has code but fails `description()`, `decimals()`, and `latestRoundData()`. The three Uniswap pools currently configured for cUSD each fall below the existing `$10,000` balance-marked liquidity floor. Even when CoinGecko and DEX observations agree, the valuation is rejected unless a trusted cUSD Chainlink/CCXT source or agreeing Chainlink anchor is present.
3. **Which source combination satisfies existing safeguards?**
   A valid direct cUSD/USD Chainlink feed in `quorum` mode plus at least one other accepted source family would satisfy the current source-count and trust checks; an `anchor` feed must agree with the accepted market consensus. **No such cUSD feed was found in the current public Celo Chainlink directory, and the supplied candidate is not AggregatorV3-compatible.** The USDm/USDT + USDT/USD combination does not satisfy the existing trusted-cUSD requirement by itself.
4. **What is the smallest safe implementation supported by evidence?**
   No production implementation is justified yet. First verify the production feed configuration and deployed oracle address. If there is no valid direct cUSD/USD feed, the USDm/USDT pool is a better candidate than the currently configured pools, but integration should wait for an explicit source-independence/trust decision and a pool-activity freshness rule. Do not mark the composite as a direct Chainlink cUSD feed or count the same pool twice through Uniswap and DexScreener.
5. **How will the price reach treasury NAV and MaonoVault valuation?**
   A passing cUSD valuation flows through `priceOracle.getValuationPrice('CUSD')` into `navOracleService`, which marks the holding and computes USD NAV. Missing valuation remains an explicit unpriced holding and can make NAV partial or fail a full-pricing requirement. MaonoVault's ERC-4626 share price is in underlying-token units and is read from `totalAssets`/`convertToAssets`; its `priceOracle` is used by `getSpawnCostInMTAA()` for MTAA spawn-cost pricing, not to value cUSD. No deployed MaonoVault or MultiAssetVault oracle address was verified from this repository/runtime.

## Evidence and limits

- Read-only RPC calls used `https://forno.celo.org`. Pool state, feed answers, and Quoter results in the pool table use the pinned block above.
- Chainlink's public Celo feed directory returned 31 entries. No entry matched `cUSD`, `USDm`, or Celo Dollar. This establishes that no such feed appears in that public directory snapshot; it does not prove that no private, unlisted, or separately deployed feed exists.
- The PowerShell process environment did not expose a Chainlink/CELO RPC or Maono deployment setting. The test runner reported loading `.env`, but no `.env` values were inspected. Production configuration and deployed addresses remain unverified.
- CoinGecko and DexScreener HTTP observations were captured at `2026-12-30T13:26:32.568Z`, before the pinned block snapshot. They are reported as separate wall-clock observations, not as block-pinned values.
- A raw Uniswap `liquidity()` value is in pool-specific liquidity units, not dollars. Dollar estimates below are explicitly **balance-marked** using observed Chainlink quote-token references; executable depth is assessed separately with Quoter calls.

## Current trust and acceptance path

The current working-tree path is:

`CoinGecko / DEXScreener / CEX / cUSD Uniswap pools / optional Chainlink`
→ validate finite positive prices and freshness
→ collapse quotes by source family
→ reject excessive source deviation
→ require minimum source count
→ require a trusted source
→ circuit-breaker check
→ valuation consumers.

### Source rules

- `priceOracle.ts` defaults `VALUATION_MIN_SOURCES` to 2. The database allowlist controls each symbol's CoinGecko ID, maximum deviation, and asset metadata. Migration `039-valuation-assets.ts` seeds CUSD with a `0.75%` maximum deviation; the live production database value was not available to verify.
- cUSD (`CUSD`) is in `CEX_INCOMPATIBLE_STABLES`, so the shared valuation path rejects CCXT for this symbol. A separate `OrderRouter.getCUSDPriceInUSD()` asks Coinbase for `CUSD/USD` only for DEX/CEX quote normalization; that single query is not part of the shared valuation quorum and is not evidence that the CEX route is available or independent.
- Each family contributes at most one quote: `ccxt`, `coingecko`, `dexscreener`, `uniswap-v3`, or `chainlink`. All configured Uniswap pools are aggregated as **one** `uniswap-v3` family, not one vote per pool.
- Quotes must be finite and positive and, by default, no older than `4 * VALUATION_MAX_AGE_MS` (60 seconds with the 15-second default). With exactly two accepted quotes, their spread must be within the asset's deviation band; with more quotes, outliers are removed against the median.
- The final trust gate only accepts an accepted `ccxt` or `chainlink` quote, or an agreeing Chainlink anchor. Since CCXT is excluded for CUSD, market-only agreement among CoinGecko, DexScreener, and Uniswap is insufficient.
- There is no source-dependency/correlation model. Provider labels are treated as families, but the code does not establish that the underlying venues or data are independent. In particular, DexScreener and the Uniswap reader can report the same pool.

### Chainlink validation

`ChainlinkFeedReader.validate()` checks the RPC chain ID, feed `description()`, and `decimals()` at startup. `read()` checks completed rounds, positive answers, future timestamps, RPC block freshness, and the configured heartbeat at runtime. The current public feed directory lists a **240-second heartbeat** for CELO/USD, USDC/USD, and USDT/USD.

The earlier pasted example configuration used 28,800 seconds for CELO and 86,400 seconds for USDC/USDT. If those values are deployed, the reader's default 1.25 heartbeat factor would permit ages up to 10 hours and 30 hours respectively, despite the directory's 240-second heartbeat. Whether that example is the production configuration is unresolved.

### Pool-specific reference resolution

The current Phase 1.2 working-tree code resolves CELO/USD and USDC/USD independently. Each configured pool is skipped only when its own quote-token reference is unavailable. This is correct for pool-specific conversion and does not make Uniswap a trusted source. The currently configured list has no USDm/USDT pool.

## Chainlink findings

### Candidate USDm/USD address

Candidate: `0xe38A27BE4E7d866327e09736F3C570F256FFd048`

At a read-only Celo RPC snapshot:

- `eth_getCode` returned code.
- `description()`, `decimals()`, and `latestRoundData()` reverted / returned no ABI data.
- The EIP-1967 implementation slot was zero; `aggregator()` returned the zero address.
- Therefore, this address was **not verified as an AggregatorV3 feed or resolvable EIP-1967 proxy**. Its code presence alone is not evidence of a usable feed.

### Working quote-token references

| Feed | Address | On-chain description | Decimals | Answer at block 86736702 | Updated at | Age at block |
|---|---|---|---:|---:|---|---:|
| CELO/USD | `0x0568fD19986748cEfF3301e55c0eb1E729E0Ab7e` | `CELO / USD` | 8 | `$0.05060430` | `2026-12-30T13:30:02Z` | 58 s |
| USDC/USD | `0xc7A353BaE210aed958a1A2928b654938EC59DaB2` | `USDC / USD` | 8 | `$0.99975729` | `2026-12-30T13:29:05Z` | 115 s |
| USDT/USD | `0x5e37AF40A7A344ec9b03CCD34a250F3dA9a20B02` | `USDT / USD` | 8 | `$0.99892232` | `2026-12-30T13:30:39Z` | 21 s |

All three answered AggregatorV3 calls at the pinned block and match the public directory's 240-second heartbeat. These are quote-token references, not direct cUSD/USD feeds. The USDT token in the verified USDm/USDT pool is `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e`; `shared/tokenRegistry.ts` separately lists `0x88eeC49252c8cbc039DCdB394c0c2BA2f1637EA0` as bridged USDT. Do not treat those token addresses as interchangeable.

## On-chain market evidence

At block `86736702`, all four listed pools returned a 300-second `observe([300, 0])` result. The tick-derived spot and 300-second TWAP ticks were equal at this snapshot. QuoterV2 was deployed at `0x82825d0554fA07f7FC52Ab63c961F330fdEFa8E8`; its calls below were read-only `quoteExactInputSingle` simulations.

| Pool | token0 / token1 (decimals) | Fee | Spot tick = 300s TWAP tick | TWAP-derived USDm/USD | Balance-marked USD | Latest ring observation age | Active liquidity (raw units) |
|---|---|---:|---:|---:|---:|---:|---:|
| `0x34757893070B0FC5de37AaF2844255fF90F7F1E0` | USDm (18) / USDC (6) | 100 (0.01%) | -276324 | `$0.99975993` | `$323.28` | 2,906 s | `1293344179676786442` |
| `0x2d70cBAbf4d8e61d5317b62cBe912935FD94e0FE` | CELO (18) / USDm (18) | 100 (0.01%) | -29839 | `$1.00003209` | `$4,674.89` | 431 s | `43678911927900861703155` |
| `0x079e7A44F42E9cd2442C3B9536244be634e8f888` | CELO (18) / USDm (18) | 3000 (0.30%) | -29859 | `$1.00203405` | `$5,364.61` | 12,816 s | `801676207747024678789` |
| `0x5dC631aD6C26BEA1a59fBF2C2680CF3df43d249f` | USDT (6) / USDm (18) | 100 (0.01%) | 276314 | `$0.99992434` | `$643,773.93` | 2,906 s | `419302649243751399371` |

All four report the Uniswap V3 factory `0xAfE208a311B21f13EF87E33A90049fC17A7acDEc`. The USDm/USDT pool is a real V3 pool at that factory, not just a DexScreener listing.

### USDm/USDC pool detail

At the pinned block, the pool held `114.33654153534893746 USDm` and `209.024267 USDC`. Its 300-second TWAP was approximately `1.00000264 USDC per USDm`; multiplying by the observed USDC/USD reference gives `$0.99975993/USDm`. Its balance-marked value is only about `$323.28`, far below the unchanged `$10,000` cUSD pool floor.

Quoter results show directional concentrated-liquidity limits:

- `100 USDm → 99.989545 USDC` (about 0.011% below the spot-equivalent output).
- `50 USDC → 49.989277 USDm` (about 0.021% below spot-equivalent).
- `100 USDC → 92.125642 USDm` (about 7.87% below spot-equivalent).

The near-parity TWAP is therefore not evidence of `$100` of symmetric executable depth.

### USDm/USDT pool detail

The pool holds `77,001.037999789886588908 USDm` and `567,390.182462 USDT`. Its 300-second TWAP is `1.00100310 USDT per USDm`; multiplying by the observed USDT/USD Chainlink answer (`$0.99892232`) gives `$0.99992434/USDm`. The balance-marked estimate is about `$643,774`, above the existing `$10,000` floor; this is not a substitute for execution quotes.

Quoter results:

- `100 USDm → 100.087339 USDT`, about 0.013% below the spot-equivalent output.
- `500 USDm → 500.436222 USDT`.
- `100 USDT → 99.892707 USDm`, about 0.007% below spot-equivalent.
- `500 USDT → 499.463059 USDm`.

These are strong signs of depth for the tested sizes in both directions. They do not prove safety at arbitrary size or during future states. The most recent recorded observation was about 48 minutes old at the pinned block; the current reader stamps a successful pool result with the latest block time and does not enforce a maximum age for the pool's latest recorded observation. This is a freshness gap to address before relying on the pool.

### Existing USDm/CELO pools

- The 0.01% pool's balance-marked estimate is about `$4,675`; `100 USDm → 1907.398669 CELO`, while `2000 CELO → 100.173597 USDm`. The 2000 CELO input is roughly a `$101` spot-sized trade.
- The 0.30% pool's balance-marked estimate is about `$5,365`; `100 USDm → 1287.640777 CELO`, while `2000 CELO → 64.572923 USDm`. This is a poor execution route at those sizes.
- The 0.30% pool's latest recorded observation was about 3.6 hours old. The current code checks that the Celo RPC block is fresh and the pool has observation cardinality >= 2, but it does not reject a pool based on the age of its latest recorded observation.

### Pool conclusions

- The existing three configured pools all fail the current `$10,000` balance-marked floor, so `summarizeCusdUniswapPools()` returns no Uniswap quote from them.
- The USDm/USDT V3 pool is a materially stronger candidate and passes that floor by balance-marked estimate; Quoter results corroborate execution around `$100–$500` notional.
- The reader's `liquidityUsd` is computed from token balances marked at the TWAP and quote reference, not from executable depth. Quoter evidence is separate.
- The reader computes spot/TWAP divergence for diagnostics but does not reject a pool on a per-pool divergence threshold. Global source-median deviation and the valuation circuit breaker are separate checks.
- This pool is not itself a complete USDm/USD source: its quote-token leg depends on a valid USDT/USD reference. It is a market observation combined with that feed.

## Mento

- The live Mento V2 Broker at `0x777A8255cA72412f0d706dc03C9D1987306B4CaD` has code and returned one exchange provider (`0x22d9db95E6Ae61c104A7B6F6C78D7993B94ec901`, the documented Celo V2 BiPoolManager). `getAmountOut()` reverted in both directions for USDm/USDC and for both the native `0x48065...` and bridged `0x88ee...` USDT addresses in read-only tests (1-unit native-USDT quotes; 1- and 10-unit USDC/bridged-USDT quotes). It is not a verified working quote for these pairs in this snapshot.
- Mento V3's published Celo deployment includes an FPMMFactory and OracleAdapter. Mento's integration documentation says the V3 OracleAdapter is Chainlink-backed and gates rates by recency, breaker state, and (for FX) market hours. A Mento V3 adapter rate would therefore share Chainlink dependencies and is not an independent market observation. No deployed Mento USDm/USD pool or valid USDm/USD feed was identified in this pass.
- Mento rates may be useful for protocol trading/quote validation; they should not be relabeled as an independent dollar market price without verifying the exact pair, adapter feed ID, and data dependency.

## External aggregators and source independence

### CoinGecko

The live Simple Price API returned `celo-dollar = $1.003` with `last_updated_at = 1798637180` (`2026-12-30T13:26:20Z`), about 12.6 seconds old when fetched at `13:26:32.568Z`. This is a live observation and not a hardcoded peg. The code checks the provider timestamp for staleness/future dating and caches the valuation only within its configured TTL. The underlying markets and provider dependencies were not independently audited here.

### DexScreener

The live token-pairs API returned 30 Celo pairs. A direct Uniswap USDm/USDT pair, `0x5dC631aD6C26BEA1a59fBF2C2680CF3df43d249f`, was reported with `$643,839.26` liquidity and `$86,599.41` 24-hour volume. The on-chain pool and Quoter independently verified the pool identity and execution evidence above.

The high-liquidity pair is oriented with USDT as base and USDm as quote. `priceOracle.ts` accepts quote-side DexScreener evidence only if `VALUATION_DEX_ACCEPT_QUOTE_SIDE=true`; it is off by default. DexScreener's pair payload has no last-update timestamp used by this code path, and the code stamps the result with local `Date.now()`. Consequently, the shared source age check cannot detect an old DexScreener payload. If enabled alongside the Uniswap reader, this same pool could be counted once as `dexscreener` and again as `uniswap-v3`; these are not independent votes.

### CCXT

CCXT is intentionally excluded for CUSD in the shared oracle. A separate Coinbase `CUSD/USD` request in `OrderRouter` is used for quote normalization only and has no multi-exchange or shared trust validation. Its live availability was not established.

### Independence

The implementation counts provider labels, not independent data-generation paths. CoinGecko may overlap with DEX observations; DexScreener and the V3 reader can read the exact same pool; Mento V3 uses Chainlink-backed rates. None should be counted as independent merely because it has a different API or source label.

## Treasury and vault impact

| Consumer | Current behavior when cUSD valuation is unavailable | Evidence |
|---|---|---|
| Wallet inflow and balance exchange-rate endpoints | cUSD/CUSD rate is `null`, with an explicit unavailable source/error; no cUSD `$1` fallback in the current working tree. | `server/routes/v1/wallets/inflows.ts`, `server/routes/v1/wallets/balance.ts` |
| Treasury intelligence and reporting | Raw token amount, token address, and decimals are preserved. USD value is `null`; totals/allocation use priced assets and are marked incomplete with unpriced balances listed. | `server/services/treasury-intelligence.service.ts`, `server/api/treasury.ts` |
| Vault NAV oracle | Marks only through `priceOracle.getValuationPrice()`. An unpriced holding is recorded with its raw balance and reason; result is partial or fails when full pricing/coverage is required. | `server/services/navOracleService.ts` |
| MaonoVault ERC-4626 shares | `totalAssets()` and `convertToAssets()` report the underlying asset denomination; they do not call the USD oracle. `getSpawnCostInMTAA()` does call the oracle for an MTAA USD-cent price and reverts when unavailable/out of bounds. | `contracts/MaonoVault.sol`, `server/blockchain.ts` |
| MultiAssetVault | Oracle prices are used for stablecoin-denominated withdrawals and asset rebalance calculations; zero/missing prices revert. `exitInKind` is explicitly designed not to require the oracle. The deployed `priceOracle` address was not identified. | `contracts/MultiAssetVault.sol` |

### Residual pricing risks found (not changed)

1. `server/services/price.service.ts` may serve a recent DB-cached price for up to one hour before invoking the strict valuation oracle. The cache read does not retain source provenance. The `asset_price_history.price_usd` column is `numeric(18,2)`, so a valid near-parity cUSD value such as `$0.9999` can be persisted/read as `$1.00`. This is not a fallback for a missing price, but it can erase meaningful depeg precision and let a previously cached value bypass a fresh trust decision.
2. `inflows.ts` and `balance.ts` still expose USDC, USDT (and some other stablecoins) as `$1.00` with `stable_peg`/`usd_peg` metadata. Those values must not be used as quote-token reference prices; the live verified Chainlink USDC/USD and USDT/USD answers above are not exactly `$1.00`. This is separate from the current fail-closed cUSD route.
3. No production `CHAINLINK_VALUATION_FEEDS` mode/address values or deployed MultiAssetVault/MaonoVault oracle address were verified. The local code defaults `MAONO_CONTRACT_ADDRESS` to the zero address when unset; that is not proof of production deployment state.

## Recovery approaches

| Approach | Evidence | Reliability / independence | Fit with existing safeguards |
|---|---|---|---|
| **A. Direct verified USDm/USD Chainlink feed** | No matching feed in the current public Celo directory. The supplied candidate fails AggregatorV3 calls. | Best simple direct USD reference if a genuinely valid feed is found; freshness can be checked against its real heartbeat. | Would satisfy the trusted-source requirement when configured as `quorum` (plus another accepted family), or as an agreeing `anchor`. Not available from current evidence. |
| **B. USDm/USDT market + USDT/USD Chainlink** | Verified V3 pool, 300s TWAP, ~$643.8k balance-marked estimate, executable quotes in both directions, and a working USDT/USD feed. | Strongest market route found. The USDT reference is not assumed to be exactly $1. Pool's recorded observation was ~48 minutes old, and source independence from other market aggregators is not established. | Not currently configured. It would produce one `uniswap-v3` family, not a trusted CUSD Chainlink quote. It cannot alone satisfy the existing trust gate. |
| **C. Multiple independent sources / reporters** | CoinGecko responds; DEXScreener has the same high-liquidity pool; Mento V3 is Chainlink-backed; CCXT is excluded in the shared path. | A 2-of-3 reporter scheme is meaningful against operator compromise only if the operators, infrastructure, and market inputs are genuinely independent. Current providers show correlation risks. | No currently verified combination meets both quorum and trusted-source checks. A distributed reporter/oracle would be a separate design and deployment decision; it is outside this phase. |

## Recommendation and proposed next work

**Do not change production pricing yet.** The evidence supports a promising market observation but not a complete source set that passes the existing trusted-source policy.

1. Ops should verify the actual production `CHAINLINK_VALUATION_FEEDS` entry/mode for CUSD, CELO, USDC, and USDT, and identify deployed `MultiAssetVault.priceOracle` and MaonoVault addresses. Verify feeds on-chain rather than relying on environment text alone.
2. If no valid direct CUSD/USD feed exists, use the USDm/USDT V3 pool as the first candidate for a controlled integration proposal. The proposal should retain the `$10,000` floor, quote through the verified USDT/USD feed, require a freshness bound on the pool's latest recorded observation, and use Quoter-based depth/price-impact evidence for supported notional sizes.
3. Keep the candidate market as one source family. Do not count DexScreener and the Uniswap reader as independent when both use `0x5dC...`.
4. Before implementation, explicitly decide how an independently verified market-plus-Chainlink quote can satisfy the trusted-source condition without treating a quote-token feed as a direct cUSD feed. If the policy cannot safely represent that composite, continue to fail closed and design the distributed reporter option separately.
5. Preserve raw USDm balances and explicit unavailable USD valuation through treasury/NAV consumers. Separately review the two-decimal cached-price persistence and the hardcoded USDC/USDT display rates before claiming all consumers are depeg-safe.

### Exact implementation targets if approved later

These are investigation targets, not changes made in Phase 1.4:

- `server/services/celoCusdUniswapOracle.ts`: add/validate the USDm/USDT pool configuration, continue checking token addresses/decimals/factory/fee, retain the 300-second TWAP and existing liquidity floor, and add a freshness rule for the pool's latest recorded observation.
- `server/services/priceOracle.ts`: `quoteCusdUniswapValuation()` must resolve the USDT/USD reference for that pool; `collectValuationQuotes()` / `fetchValuationPrice()` must continue treating the complete Uniswap set as one family. Any policy for accepting a market-plus-Chainlink quote as a trusted composite must be explicit and reviewed rather than silently labeling it a direct cUSD Chainlink feed.
- `server/services/chainlinkFeedReader.ts`: only production configuration changes after the exact feed proxy, description, decimals, heartbeat, latest round, and runtime mode have been verified.
- `server/services/price.service.ts` and `shared/schema.ts`: separately review cache provenance and the `numeric(18,2)` price precision before relying on cached near-parity cUSD valuations.
- Focused tests: `server/services/celoCusdUniswapOracle.test.ts`, `server/__tests__/priceOracle.cusdSources.test.ts`, `server/__tests__/priceService.test.ts`, plus a focused NAV/treasury consumer regression covering unavailable valuation and cached precision.

## Verification run

- `npm run typecheck:root` — **passed** (exit 0; no TypeScript diagnostics).
- Focused Vitest command covering the cUSD oracle, Uniswap reader, treasury price service/intelligence, wallet inflow, NAV store, order router, and valuation-manipulation tests — **39 passed, 6 failed**, 45 tests across 7 collected files. All six failures were in `server/__tests__/treasury-valuation-manipulation.test.ts` and failed during `PriceOracleService.loadValuationAllowlist()` because PostgreSQL was unavailable (`ECONNREFUSED` on `::1:5432` and `127.0.0.1:5432`). These are environment/database failures; the database-backed assertions did not run.
- No production code was changed, so no production behavior was modified or deployed.

## Source links

- [Chainlink Celo feed directory](https://reference-data-directory.vercel.app/feeds-celo-mainnet.json)
- [Chainlink feed address documentation](https://docs.chain.link/data-feeds/price-feeds/addresses)
- [Mento V3 oracle integration](https://docs.mento.org/mento-v3/build/integration/integrate-oracles.md)
- [Mento deployment addresses](https://docs.mento.org/mento-v3/build/deployments/addresses.md)
- [CoinGecko Simple Price API](https://api.coingecko.com/api/v3/simple/price?ids=celo-dollar&vs_currencies=usd&include_last_updated_at=true)
- [DexScreener USDm token pairs](https://api.dexscreener.com/latest/dex/tokens/0x765DE816845861e75A25fCA122bb6898B8B1282a)
- [DexScreener USDm/USDT pool](https://dexscreener.com/celo/0x5dc631ad6c26bea1a59fbf2c2680cf3df43d249f)
