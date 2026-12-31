# cUSD Production Authority and Composite Trust Policy — Phase 1.5

**Investigation date:** 2026-12-30
**Repository:** `litmajor/mtaa-dao`
**Branch / HEAD:** `main` / `9aee9310c36c0651632930997ddecc8166a56a1a`
**Scope:** Read-only authority, trust-policy, pool, cache, and consumer investigation. The only file added for this phase is this report.

## 1. Executive conclusion

**Verified facts**

- No production feed configuration, production RPC identity, deployed `MultiAssetVault` address, deployed `MultiAssetVault.priceOracle`, or deployed `MaonoVault` address could be verified from the repository or available runtime evidence.
- The ignored local `.env` has a CUSD/USD feed entry **absent**. Its CELO, USDC, and USDT entries are local configuration only and are not evidence of production settings.
- The supplied direct-feed candidate `0xe38A27BE4E7d866327e09736F3C570F256FFd048` was not AggregatorV3-compatible at the Phase 1.4 public-Celo snapshot. The public Celo Chainlink directory snapshot contained no cUSD/USD or USDm/USD feed.
- The USDm/USDT Uniswap V3 pool `0x5dC631aD6C26BEA1a59fBF2C2680CF3df43d249f`, combined with the USDT/USD feed, is the strongest market-derived candidate found. It is not currently configured in the application’s CUSD pool reader, and its latest stored observation was about 48 minutes old at the prior pinned snapshot.
- The current source model supports only direct Chainlink feed configuration and has no dependency graph for derived quotes. Its standard CUSD trust gate requires two source families and a trusted accepted CCXT/Chainlink quote or agreeing Chainlink anchor. A market composite is not currently allowed to satisfy that gate.
- The current treasury price-service path is not equivalent to the strict valuation path: it accepts a recent database cache first, then calls the display-oriented `priceOracle.getPrices()` path. Consequently, a display/provider result or legacy cache row can reach treasury pricing without a fresh strict valuation decision. The database cache retains neither source provenance nor observation time, and stores `price_usd` as `numeric(18,2)`.

**Recommendation**

Adopt **Design B as a reviewed, CUSD-specific composite-authority policy**, but do not enable it until production authority and source-independence evidence is obtained. A composite must be explicitly represented as a derived authority with dependency metadata, not mislabeled as a direct cUSD Chainlink feed. Keep the existing minimum-source quorum, deviation checks, allowlist, circuit breaker, and `$10,000` pool liquidity floor. Count the USDm/USDT pool once; do not count DexScreener’s report of that same pool as independent evidence. If a second dependency-independent source cannot be established, the price must remain unavailable.

The smallest safe next implementation is therefore conditional: first establish production config/deployment facts and approve the composite policy; then add the dependency-aware source, a calibrated pool-activity/execution policy, and a migration-safe cache correction. This phase implements none of those changes.

## 2. Verified production authority and unresolved deployment evidence

### Classification of configuration evidence

| Evidence | Classification | What it establishes |
|---|---|---|
| [`.env`](../../.env) | Ignored, untracked local runtime file; **not verified production configuration** | Its CUSD entry is absent. Its local CELO, USDC, and USDT entries are `quorum`, `kind: direct`, chain ID `42220`, and use the addresses below. The local heartbeat values are 28,800 seconds for CELO and 86,400 seconds for USDC/USDT. These values cannot be attributed to production. |
| [`.env.example`](../../.env.example) | Ignored, untracked local template; **not production configuration** | Its commented sample contains only CELO and USDC, with local RPC placeholders (`localhost:8545`), no CUSD/USDT feed, and the same 28,800/86,400-second sample heartbeats. |
| [`.env.production`](../../.env.production) | Ignored, untracked local file whose name is not proof of deployment | No `CHAINLINK_VALUATION_FEEDS` entry was present; the local vault address keys were blank. No production provenance was available. |
| `process.env` in the inspection shell | Local process evidence only | No relevant feed, RPC, or vault variable names were set in that shell. This does not inspect or prove the application’s deployed environment. |
| [Chainlink feed reader](../../server/services/chainlinkFeedReader.ts#L228) and [oracle config loader](../../server/services/priceOracle.ts#L850) | Verified code behavior | The reader consumes runtime environment configuration. Celo can fall back to the public `https://forno.celo.org` RPC. The code fallback is not evidence that production uses that endpoint. |
| Deployment records and repository source | No verified production record found | The repository exposes environment-driven vault addresses, but no authoritative production deployment manifest/address or production secret-store export was available. Documentation and deployment scripts are not proof that a deployment exists. |

### Relevant local feed entries (not production)

The local ignored `.env` entries were:

| Symbol | Address | Chain ID | Mode / kind | Heartbeat | Expected description |
|---|---|---:|---|---:|---|
| CELO | `0x0568fD19986748cEfF3301e55c0eb1E729E0Ab7e` | 42220 | quorum / direct | 28,800 s | `CELO / USD` |
| USDC | `0xc7A353BaE210aed958a1A2928b654938EC59DaB2` | 42220 | quorum / direct | 86,400 s | `USDC / USD` |
| USDT | `0x5e37AF40A7A344ec9b03CCD34a250F3dA9a20B02` | 42220 | quorum / direct | 86,400 s | `USDT / USD` |
| CUSD | **No entry** | — | — | — | — |

These are only local values. At the Phase 1.4 public-feed-directory snapshot, CELO/USD, USDC/USD, and USDT/USD were listed with 240-second heartbeats. The local sample values therefore do not match that public metadata. The reader applies a default heartbeat factor of 1.25, so those local values would allow much older updates if actually loaded; this is a local configuration concern, not a production finding. The Phase 1.4 report records the public-directory and on-chain evidence in more detail.

### Production authority that remains unknown

- **CUSD, CELO/USD, USDC/USD, USDT/USD:** no production feed addresses, modes, heartbeats, expected descriptions, or runtime RPC identity were authenticated. The public snapshot verified working quote-token feeds, but not their use in production.
- **Network:** a read-only public RPC check verified Celo Mainnet chain ID `42220` at block `86736702`; no production RPC endpoint or deployed process network was authenticated.
- **MultiAssetVault:** [`server/routes/treasury-data.ts`](../../server/routes/treasury-data.ts#L127) reads `MULTI_ASSET_VAULT_ADDRESS`; the contract constructor accepts a `priceOracle` address ([`MultiAssetVault.sol`](../../contracts/MultiAssetVault.sol#L136)). Neither a deployed vault nor its configured oracle address was verified.
- **MaonoVault:** [`server/blockchain.ts`](../../server/blockchain.ts#L85) reads `MAONO_CONTRACT_ADDRESS` and defaults to the zero address when unset. No deployed address or on-chain getters were verified. This is not evidence that no production deployment exists.
- **Evidence needed:** a production-approved runtime/deployment configuration export with secrets redacted; chain ID and RPC identity; deployed vault addresses; bytecode checks; and read-only calls to `MultiAssetVault.priceOracle()` and relevant MaonoVault getters at those authenticated addresses.

## 3. Existing trust-gate architecture

The strict path is `collect valuation sources → validate freshness and positivity → deduplicate by source family → reject deviations → require minimum quorum → require a trusted source → circuit-breaker check → return valuation`. See [`PriceSource`/`SourceQuote`](../../server/services/priceOracle.ts#L50), [`getValuationPrice`](../../server/services/priceOracle.ts#L392), and the trust gate at [priceOracle.ts:617](../../server/services/priceOracle.ts#L617).

- `VALUATION_MIN_SOURCES` defaults to **2** ([priceOracle.ts:127](../../server/services/priceOracle.ts#L127)). With two accepted observations, pairwise spread is checked against the asset’s deviation limit; with more, outliers are filtered against the median.
- Quotes are collapsed to one per `PriceSource` family. Configured Uniswap pools are summarized as one `uniswap-v3` quote. This prevents multiple pools in the reader from independently satisfying the source count, but it does not prove provider independence.
- The trust gate accepts an accepted `ccxt` or `chainlink` quote, or an agreeing Chainlink `anchor`. CUSD is deliberately excluded from CCXT by `CEX_INCOMPATIBLE_STABLES` ([priceOracle.ts:169](../../server/services/priceOracle.ts#L169)).
- Chainlink config currently accepts only `kind: direct` ([chainlinkFeedReader.ts](../../server/services/chainlinkFeedReader.ts#L131)). `SourceQuote` contains no structured authority type or dependency list ([priceOracle.ts:73](../../server/services/priceOracle.ts#L73)).
- Chainlink validation checks chain ID, feed description and decimals at startup; runtime reads check completed rounds, answer/timestamp validity, RPC-block age, and heartbeat. The default heartbeat multiplier is 1.25 and default maximum RPC block age is 60 seconds ([chainlinkFeedReader.ts](../../server/services/chainlinkFeedReader.ts#L10), [#L260](../../server/services/chainlinkFeedReader.ts#L260), [#L284](../../server/services/chainlinkFeedReader.ts#L284)).
- The current CUSD Uniswap path resolves CELO/USD and USDC/USD, then reads the three configured CELO/USDC pools ([priceOracle.ts:1143](../../server/services/priceOracle.ts#L1143), [celoCusdUniswapOracle.ts:12](../../server/services/celoCusdUniswapOracle.ts#L12)). Pool-specific reference resolution is independent, but USDm/USDT is not in that configured pool list.
- The display API is separate: `getPrice()` / `getPrices()` use a gateway, CoinGecko, DexScreener, CCXT, and display cache; they do not call the strict valuation gate ([priceOracle.ts:1302](../../server/services/priceOracle.ts#L1302)).

**Implication:** the USDT/USD Chainlink observation is not a direct CUSD/USD observation. Multiplying it by a USDm/USDT TWAP creates a derived market valuation that the current model cannot express or authorize.

## 4. Direct-feed assessment

### Candidate direct cUSD/USD address

Candidate: `0xe38A27BE4E7d866327e09736F3C570F256FFd048`.

At the Phase 1.4 public Celo snapshot, the address had bytecode, but `description()`, `decimals()`, and `latestRoundData()` did not return valid AggregatorV3 data. The EIP-1967 implementation slot and `aggregator()` were zero. It was therefore **not verified as a working direct feed**. Bytecode presence alone is insufficient.

The public Celo Chainlink directory snapshot contained CELO/USD, USDC/USD, and USDT/USD entries but no cUSD/USD or USDm/USD entry. This is directory evidence only; it does not prove that no private, unlisted, or separately deployed cUSD feed exists.

### Public quote-token feed snapshot (not production config)

At block `86736702`, timestamp `2026-12-30T13:31:00Z`, the Phase 1.4 public-RPC reads verified:

| Feed | Address | Description | Decimals | Price | Updated at | Age at snapshot |
|---|---|---|---:|---:|---|---:|
| CELO/USD | `0x0568fD19986748cEfF3301e55c0eb1E729E0Ab7e` | `CELO / USD` | 8 | `$0.05060430` | `13:30:02Z` | 58 s |
| USDC/USD | `0xc7A353BaE210aed958a1A2928b654938EC59DaB2` | `USDC / USD` | 8 | `$0.99975729` | `13:29:05Z` | 115 s |
| USDT/USD | `0x5e37AF40A7A344ec9b03CCD34a250F3dA9a20B02` | `USDT / USD` | 8 | `$0.99892232` | `13:30:39Z` | 21 s |

These are working quote-token references in that snapshot, not direct cUSD prices and not proof of production configuration. The observed USDC and USDT prices also show why a quote token must not be silently treated as exactly `$1`.

## 5. Composite-authority policy alternatives

### Design A — strict direct authority

Continue requiring a valid direct cUSD/USD trusted feed. Market observations may be collected for monitoring and diagnostics but cannot authorize USD valuation.

- **Advantages:** smallest trust-model change; clear authority and dependency; simplest audit trail.
- **Disadvantages:** the direct candidate is invalid and no direct feed was found in the public directory snapshot. CUSD remains unavailable until an independently verified direct feed is found.
- **Current result:** fail closed; no current verified direct authority.

### Design B — explicit composite authority

Permit the exact derived route `USDm/USDT Uniswap V3 TWAP × USDT/USD Chainlink` only through a CUSD-specific policy entry after its components pass explicit checks.

- **Representation:** keep `uniswap-v3` as the market source family, but add an explicit `authorityKind: composite` (or equivalent distinct type), a stable composite policy ID, and structured dependency identifiers. Record both the pool address and the quote-feed address, chain ID, token pair/decimals, fee tier, source timestamps, and policy version. Do not label the result `chainlink` or `direct cUSD/USD`.
- **Authority semantics:** the composite is one derived valuation authority. USDT/USD is a dependency that supplies the pool’s USD denomination; it is not itself a cUSD vote. Do not add a separate CUSD `chainlink` quote for that dependency.
- **Reference-quality checks:** require the configured USDT/USD feed to pass the existing chain ID, description, decimals, answer, round, RPC freshness, and heartbeat checks. Treat a stale, invalid, unavailable, or anomalous quote-token reference as a failed composite. If the policy adds a USDT depeg/anomaly band, calibrate it from an explicit risk requirement and independent evidence; do not silently assume USDT is `$1`.
- **Independence and quorum:** count the composite once and retain the existing minimum of two independent source families. The second accepted CUSD observation must have a dependency set that does not overlap the composite’s pool/feed dependencies, or have separately demonstrated independence. Unknown dependency overlap is not independence.
- **Duplicate-pool defense:** identify a market observation by chain plus pool address. DexScreener’s observation for `0x5dC...249f` cannot vote separately from the Uniswap reader for that same pool. Mento V3’s Chainlink-backed rate is not independent of a Chainlink dependency. A CoinGecko label alone does not establish independent upstream markets.
- **Trust gate:** add a reviewed, CUSD-only trusted-composite policy predicate that succeeds only after every component check passes. This is not a bypass of the trust gate and does not change policy for other assets. If the composite is the only valid quote, or a second independent quote is not established, return unavailable.
- **Failure behavior:** fail closed if the USDT feed is stale/invalid, the pool cannot prove recent enough market activity, execution depth is inadequate for supported transaction sizes, spot/TWAP divergence exceeds a calibrated guard, or source dependencies cannot be resolved.

### Other discovered sources and independence

- **CoinGecko:** the Phase 1.4 API observation was `$1.003` with provider timestamp `2026-12-30T13:26:20Z`. This is a market observation, not a hardcoded peg. Its upstream markets and independence from the pool were not verified.
- **DexScreener:** reported the same USDm/USDT pool with approximately `$643,839` liquidity and `$86,599` 24-hour volume. Its pair payload did not provide an observation timestamp consumed by the current validation path; the code stamps the quote with local time. It cannot count independently of the Uniswap read of the same pool.
- **CCXT:** shared valuation deliberately excludes CUSD. [`OrderRouter.getCUSDPriceInUSD()`](../../server/services/orderRouter.ts#L582) is a separate Coinbase `CUSD/USD` lookup used to normalize DEX/CEX quotes; it is not a shared quorum source and its live availability was not established.
- **Mento V2:** the broker/provider were present on Celo, but the tested USDm/USDC and USDm/USDT `getAmountOut()` calls reverted in the Phase 1.4 snapshot.
- **Mento V3:** its documented OracleAdapter is Chainlink-backed, so it shares the Chainlink dependency and is not independent evidence for this composite.

**Current combination status:** no verified combination currently satisfies both source quorum and the CUSD trusted-source condition. The USDm/USDT composite plus CoinGecko is a possible future candidate only after CoinGecko’s upstream dependency and independence are established. DexScreener cannot be the second vote for the same pool.

## 6. Recommended cUSD trust policy

Recommend **Design B, gated**, rather than declaring a direct feed that does not exist in verified evidence. This is the only reviewed path in scope that uses the high-depth market candidate while preserving the meaning of the quote-token feed. It is a policy design recommendation, not approval to deploy or a claim that the current source set already passes quorum.

Required guardrails:

1. Keep the global source quorum and deviation rules unchanged. A composite is one family, never multiple votes for its pool and feed components.
2. Keep the existing `$10,000` CUSD pool liquidity floor. Balance-marked liquidity is a screening condition, not executable depth.
3. Keep the composite CUSD-specific and explicit in configuration; keep other assets’ trust gate unchanged.
4. Require a second source with verified dependency independence. If unavailable, return an unavailable valuation and preserve raw accounting amounts.
5. Propagate source provenance and `asOf` timestamps to downstream financial consumers; do not persist a display quote as if it were a strict valuation.
6. Fail closed on stale quote-token reference, stale pool activity, insufficient executable depth, abnormal spot/TWAP spread, source disagreement, or circuit-breaker trip.

## 7. USDm/USDT pool freshness and executable-depth assessment

The following are **prior pinned-snapshot facts**, not current live guarantees. Phase 1.4 used public Celo RPC at block `86736702` (`2026-12-30T13:31:00Z`):

- Pool: `0x5dC631aD6C26BEA1a59fBF2C2680CF3df43d249f`; Uniswap V3 factory `0xAfE208a311B21f13EF87E33A90049fC17A7acDEc`.
- Pair/order: USDT (6 decimals) / USDm (18 decimals); fee `100` (0.01%).
- `observe([300, 0])` succeeded. TWAP was `1.00100310 USDT/USDm`; multiplying by the observed USDT/USD Chainlink price `$0.99892232` gave approximately **`$0.99992434/USDm`**.
- Balance-marked estimate was approximately **`$643,773.93`**, above the existing `$10,000` floor. This estimate uses token balances marked at prices; it is not executable TVL.
- Raw active Uniswap liquidity was `419302649243751399371` pool liquidity units. It is not a USD amount.
- QuoterV2 `0x82825d0554fA07f7FC52Ab63c961F330fdEFa8E8` simulations showed two-way quotes: `100 USDm → 100.087339 USDT`, `500 USDm → 500.436222 USDT`, `100 USDT → 99.892707 USDm`, and `500 USDT → 499.463059 USDm`. These support useful execution around the tested notionals only; they do not establish depth for arbitrary transaction sizes or future pool states.
- Spot and TWAP ticks were equal in that snapshot. This is a single-snapshot observation, not evidence that spot/TWAP divergence is generally bounded.
- The newest stored ring observation was **2,906 seconds old** (about 48 minutes).

### Meaning of the old stored observation

Uniswap V3 `observe([300, 0])` returns cumulative values at the requested time points. It can interpolate/extrapolate the current cumulative from the newest stored observation using the pool’s current tick. A successful response plus cardinality `>= 2` proves the requested historical window is representable; it does **not** prove a trade recently refreshed the price. Because the latest stored observation was 2,906 seconds old—well beyond the 300-second window—the snapshot’s queried interval was extrapolated from the latest stored observation using the current pool tick, rather than supported by a stored observation within that interval.

The current reader checks the RPC block age (maximum 120,000 ms), observation cardinality, and the `observe` result, but it does not read or bound the latest ring-observation timestamp ([`celoCusdUniswapOracle.ts`](../../server/services/celoCusdUniswapOracle.ts#L121)). It stamps the result with the latest block timestamp. The Phase 1.4 snapshot’s 48-minute observation age is therefore hidden by the current returned `asOf`.

### Policy evidence needed before activation

- Measure historical swap and observation cadence for the exact pool, including quiet periods and periods of volatile markets. Set a maximum activity age from the intended valuation use and acceptable staleness, not from an arbitrary number.
- Require recent market-activity evidence (for example, latest relevant swap/observation timestamp) in addition to a successful TWAP call. Distinguish a valid mathematical interpolation from a recently traded market.
- Calibrate QuoterV2 checks at actual supported vault/treasury transaction sizes. Test both directions, token decimals, price impact against the same-time TWAP/reference, asymmetry, and quote failure. The tested `$100–$500` snapshots do not define supported limits.
- Add a calibrated spot/TWAP divergence rejection rule. The current reader reports divergence for diagnostics but does not reject a pool on that metric; global source deviation and circuit breaker are separate.
- Recheck balance-marked liquidity, active liquidity, and Quoter output over time. Sudden liquidity withdrawal or deteriorating supported-size quotes should reject/disable the source and alert. Never convert raw `liquidity()` into USD TVL.

## 8. Cached-price integrity findings

### Verified behavior

- `getAssetPrices()` accepts a positive database price if it is less than one hour old before requesting any live source ([`price.service.ts`](../../server/services/price.service.ts#L78)). It returns that row as source `cache`; it does not re-run the strict valuation gate.
- On a cache miss, `price.service.ts` calls `priceOracle.getPrices()` ([price.service.ts:108](../../server/services/price.service.ts#L108)), which is the display API (`priceOracle.ts:1330`), not `getValuationPrice()`. The display path can use Gateway, CoinGecko, DexScreener, and CCXT.
- A successful positive display-path result is stored in `asset_price_history` ([price.service.ts:130](../../server/services/price.service.ts#L130)). `storePriceInCache()` stores the symbol, price, and local `recordedAt`; it does not store provider source, provider observation time, or trust decision ([price.service.ts:234](../../server/services/price.service.ts#L234)).
- `getCachedPrice()` selects only price and `recordedAt`, then labels the result `cache` ([price.service.ts:197](../../server/services/price.service.ts#L197)). If `recordedAt` is null, it substitutes the current time, potentially making a legacy row appear fresh.
- `asset_price_history.price_usd` is `numeric(18,2)` ([`shared/schema.ts`](../../shared/schema.ts#L2842)). A value such as `$0.9999` can therefore be stored/read as `$1.00`; already-lost historical precision cannot be recovered.
- The current `FALLBACK_PRICES` object no longer contains CUSD, and the code returns an explicit unavailable result when a CUSD symbol has no usable display-path result ([price.service.ts:43](../../server/services/price.service.ts#L43), [#L134](../../server/services/price.service.ts#L134)). However, the cache/display path above means a live non-strict value or an old unprovenanced row can still be marked available. A value numerically equal to `$1.00` may thus reach treasury without being a hardcoded fallback in the current branch.
- `getPriceDataObjectForTreasury()` returns only `{ asset-chain: number | null }` ([price.service.ts:266](../../server/services/price.service.ts#L266)); it strips source, timestamp, and reason from that response shape.

### Migration-safe correction (not implemented)

1. Add nullable provenance fields (source family/authority, dependency IDs, provider observation time, local record time, trust/policy version, and availability/status). Do not rewrite or delete historical rows.
2. Treat existing rows without provenance as `unknown/legacy`; retain them for history but do not let them satisfy a CUSD financial valuation.
3. Persist only an explicitly approved valuation result to the financial cache. Preserve upstream `asOf`; do not replace it with insertion time for freshness decisions.
4. Raise `price_usd` precision to at least eight fractional digits with sufficient integer range (for example, an appropriately sized `numeric(...,8)`). A schema scale change preserves existing two-decimal values but cannot reconstruct old lost precision.
5. Keep display caching separate from financial valuation caching, or make the financial consumers explicitly require trusted provenance and a fresh strict decision.

## 9. Consumer impact and failure paths

| Consumer | Current behavior / impact | Authority status |
|---|---|---|
| Treasury price map and intelligence | [`api/treasury.ts`](../../server/api/treasury.ts#L167) calls `getPriceDataObjectForTreasury()`. `classifyAsset()` calls `getAssetPrice()` and considers the result available when the `price.service` result is available ([`treasury-intelligence.service.ts`](../../server/services/treasury-intelligence.service.ts#L40)). This is the cache/display path, so treasury reporting can receive a stale or untrusted display price. The intelligence calculations otherwise exclude unpriced assets, expose `valuationComplete`, `allocationBasis`, and `unpricedAssets`, and describe totals as a priced subtotal when incomplete ([treasury-intelligence.service.ts:157](../../server/services/treasury-intelligence.service.ts#L157)). |
| NAV oracle | [`navOracleService.ts`](../../server/services/navOracleService.ts#L537) uses only `getValuationPrice()`. An unavailable price preserves raw balance and reason in `unpriced`; NAV can be partial if the configured coverage threshold is met, and `requireFullPricing` rejects any unpriced holding. Default minimum coverage is 0.95 ([navOracleService.ts:41](../../server/services/navOracleService.ts#L41)); current coverage is calculated by **holding count**, not actual USD value. Partial NAV is the sum of priced holdings and carries `partial: true`. |
| Wallet cUSD exchange rates | [`balance.ts`](../../server/routes/v1/wallets/balance.ts#L186) and [`inflows.ts`](../../server/routes/v1/wallets/inflows.ts#L148) use strict `getValuationPrice('cUSD')`; they return null and explicit unavailable metadata when it fails. No cUSD `$1` fallback was found in these current working-tree paths. The same responses still hardcode USDC/USDT (and inflows also DAI/BUSD) rates to `1.0`; those are separate display assumptions and not safe quote-token references. |
| P2P transfers | [`p2p-transfers.ts`](../../server/routes/p2p-transfers.ts#L14) accepts CUSD as a “USD-pegged” transfer currency. [`p2pTransferService.ts`](../../server/services/p2pTransferService.ts#L147) converts `amountUSD` to KES and debits/credits that amount directly in account units ([#L178](../../server/services/p2pTransferService.ts#L178)); it does not call the price oracle. This is an implicit 1 CUSD = 1 USD denomination assumption for P2P limits and KES reporting, not a strict oracle quote. A cUSD depeg can make those USD-equivalent amounts inaccurate. |
| MultiAssetVault | [`MultiAssetVault.sol`](../../contracts/MultiAssetVault.sol#L299) requires a nonzero stablecoin price for investment; withdrawal and rebalance paths also require nonzero oracle prices. `exitInKind()` is designed to avoid the oracle ([#L898](../../contracts/MultiAssetVault.sol#L898)). A missing price can block ordinary operations. The deployed vault and its `priceOracle` implementation are unknown, so production behavior cannot be confirmed. |
| MaonoVault | ERC-4626 `totalAssets()` / share conversion is in the underlying token’s units ([`MaonoVault.sol`](../../contracts/MaonoVault.sol#L691)); it does not need cUSD/USD to compute those unit balances. Its configured oracle is used by `getSpawnCostInMTAA()` for a USD-cent-denominated MTAA spawn cost ([#L650](../../contracts/MaonoVault.sol#L650)), not to price cUSD holdings. A separate off-chain USD NAV still needs cUSD/USD when cUSD is an underlying asset. Deployment remains unverified. |
| Other strict valuation consumers | Search found valuation calls in NAV updates, rebalancing, investment pools, fee calculation, vault operations, portfolio/account balance, and wallet routes. They call the strict oracle, but their operation-specific null handling was not audited exhaustively in this phase. No conclusion that every money-moving caller fails closed should be inferred without that follow-up. |
| Order routing | The separate Coinbase CUSD/USD lookup in `OrderRouter` is used to normalize DEX/CEX quotes and skips a DEX quote when unavailable; it does not authorize the shared treasury/NAV valuation. |

**Other peg-like code found:** [`agent_wallet.ts`](../../server/agent_wallet.ts#L1071) contains a `$1` cUSD value inside `enhancedExample()`, whose own code selects Celo Alfajores and uses a mock price oracle; it is a test/demo mapping, not a verified production price source. The tracked [`vaultService.ts.backup`](../../server/services/vaultService.ts.backup#L128) contains old `cUSD: 1.00` and assumed-stablecoin logic, but no current source-code reference to that backup was found; it is an archived artifact, not the live `vaultService.ts` path. In contrast, the current [`VaultUtilities.getFallbackPrice()`](../../server/services/vault/vault-utilities.ts#L34) explicitly returns no fallback for CUSD/USDm.

**Answer to the silent-peg question:** there is no direct CUSD `$1` fallback in the current `price.service.ts` fallback map, nor in the current cUSD wallet exchange-rate paths. However, the P2P workflow treats CUSD-denominated account units as USD for amount limits and KES conversion without consulting a price. Separately, treasury cache hits bypass the strict gate and cache misses call the display API. Thus unavailable strict pricing is not enough to guarantee every financial consumer treats cUSD USD value as unavailable.

## 10. Implementation sequence (proposal only)

1. Obtain production-approved, redacted feed/RPC configuration and deployment addresses; verify chain ID, bytecode, oracle getters, feed interfaces, descriptions, decimals, heartbeat, and live rounds at those exact production addresses.
2. Review and approve the CUSD composite authority and dependency-independence policy. If no independent second source can be demonstrated, continue fail-closed.
3. Add dependency-aware quote metadata and CUSD-only composite policy. Keep one Uniswap family, preserve all existing quorum/deviation/trust/circuit checks, and keep the existing liquidity floor.
4. Add the USDm/USDT pool only after activity freshness and Quoter acceptance criteria are calibrated to supported transaction sizes; add tests for stale observations, stale USDT references/depeg, same-pool duplicate source, asymmetric depth, spot/TWAP divergence, liquidity deterioration, and one-component failure.
5. Migrate the financial price cache without deleting history: preserve rows, mark provenance-less rows unknown, retain upstream observation time, and increase numeric scale.
6. Trace and update each financial consumer so it consumes strict trusted valuations, propagates unavailable/incomplete status, and never replaces an unknown USD valuation with zero or a peg.
7. Roll out in shadow/diagnostic mode first; record dependency provenance and rejection reasons. Enable valuation only after production authority, independence, freshness, and execution evidence pass.

## 11. Tests and verification evidence

| Command / evidence | Result |
|---|---|
| `npx vitest run server/services/celoCusdUniswapOracle.test.ts server/__tests__/priceOracle.cusdSources.test.ts server/__tests__/priceService.test.ts server/services/treasury-intelligence.service.test.ts server/routes/v1/wallets/inflows.test.ts server/services/vault/vault-utilities.test.ts` | **6 test files passed; 40 tests passed; 0 failed.** Completed in 19.91 s. Vitest emitted a non-fatal `MaxListenersExceededWarning` for `GatewayService`; it did not fail tests. |
| `npm run typecheck:root` | Not rerun in Phase 1.5 because this phase adds only a report. The Phase 1.4 report records this command passing at that time. |
| Database-dependent `server/__tests__/treasury-valuation-manipulation.test.ts` | Not rerun in this phase. Phase 1.4 recorded six database-backed failures caused by PostgreSQL refusing localhost connections (`ECONNREFUSED` on `::1:5432` and `127.0.0.1:5432`); those were environment failures, not passing assertions or demonstrated code failures. |
| Public Celo RPC evidence | Reused the read-only, block-pinned evidence documented in [Phase 1.4](../architecture/cusd-oracle/phase-1.4-price-recovery.md): block `86736702`, timestamp `2026-12-30T13:31:00Z`. No production RPC credentials or production deployment identity were available, so no production contract getter verification was claimed. |

The focused tests verify existing code behavior; they do not prove production configuration, source independence, cache provenance, or live pool freshness.

## 12. Remaining risks and unresolved questions

1. Which feed addresses, modes, heartbeats, descriptions, and RPC endpoints are actually deployed in production? Is there a private/unlisted valid direct cUSD/USD feed?
2. What are the production `MultiAssetVault` and MaonoVault addresses, and what exact oracle contracts do their getters return?
3. Can CoinGecko cUSD/USD be shown to be dependency-independent of the USDm/USDT pool for the required time horizon? No provider label alone proves independence.
4. What is the pool’s historical swap cadence and acceptable market-activity age for treasury/NAV use? What actual transaction sizes must QuoterV2 cover?
5. What explicit USDT reference anomaly/depeg policy is acceptable? The USDT Chainlink reference must be used as observed and validated; it must not be assumed to equal `$1`.
6. Which historical `asset_price_history` cUSD rows came from strict sources versus display data or old fallback behavior? Existing rows lack provenance, so the database must not guess.
7. Should P2P transfer limits and KES reporting use a fresh cUSD/USD valuation, or be explicitly defined in token units? The current path assumes par for those operations.
8. Which strict-oracle financial callers require full pricing versus permit partial results, and what do their individual `null` paths do? NAV and the listed wallet routes are verified; the whole caller graph remains a follow-up.
9. The local ignored `.env` has stale-looking heartbeat settings compared with the public directory snapshot. This is not proof of a production issue, but it should be reconciled in an authorized deployment review.

## Repository-state and change confirmation

The worktree was already dirty before this phase. Existing Phase 1.2/1.3 and unrelated changes were preserved; no files were reset, stashed, reverted, committed, or modified for this investigation. This report is the only file added by Phase 1.5.
