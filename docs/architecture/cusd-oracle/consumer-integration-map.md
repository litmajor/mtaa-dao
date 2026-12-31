# cUSD oracle: consumer integration map (Phase 1)

Phase 1 baseline commit: `50655b0` · Phase 1.1 repository HEAD: `9aee9310c36c0651632930997ddecc8166a56a1a` · Updated: 2026-12-30 · Labels: **[Fact]** read from code · **[Inference]** reasoned, not run · **[Not inspected]** found by search only · **[Open]** needs an owner answer

Scope: every place that consumes a cUSD (or USDm) price, or assumes one. Found by searching `contracts/` and `server/` for oracle interfaces, `getPrice`, `getValuationPrice` and hard-coded stablecoin values. Test files and `_archive/` were excluded.

## 1. On-chain consumers

| Contract | Price dependency | Evidence | Behaviour when the price is unavailable | Fit with the plan |
|---|---|---|---|---|
| `MultiAssetVault` | `IPriceOracle.getPrice(address token)`, USD scaled 1e8, for the stablecoin and every asset | `MultiAssetVault.sol:28-30`, uses at `299`, `378`, `463`, `471`, `495`, `497`, `701` | **[Fact]** reverts with `"Stablecoin oracle malfunction"` / `"Oracle malfunction"` on a zero price in `invest` (300), `withdraw` (379) and `batchRebalance` (472, 498). The oracle address is a constructor argument (`152-161`) | The only contract in the repo that needs a cUSD/USD price. Withdrawals revert during an outage. No queue or in-kind exit |
| `MaonoVault` | `IPriceOracle.getPrice()` (no argument) | `MaonoVault.sol:19-21`, used in `getSpawnCostInMTAA` at `651-654` | **[Fact]** reverts `OracleMalfunction` outside a min/max band | **[Inference]** this is a USD price used to convert a USD spawn cost into MTAA, from the names `TARGET_SPAWN_COST_USD_CENTS`, `getSpawnCostInMTAA`. It is not a cUSD/USD price. NAV and shares are in asset units (ERC-4626); no fee logic found |
| `MaonoVaultFactory` | passes `priceOracle` into vaults | grep: 15 oracle references | **[Not inspected]** | Spawn-cost pricing only, as for `MaonoVault` |
| `DAOSubscriptionManager` | Mento `ISortedOracles.medianRate(rateFeedId)` for KES to cUSD | `DAOSubscriptionManager.sol:20-21`, `307-311` | **[Fact]** reverts `InvalidOracleRate` if the converted amount is 0 | A different price (KES per cUSD). A cUSD depeg changes what a KES-priced subscription costs in real dollars, and the plan's oracle does not address it |
| `SavingsVault` | none found | search of `SavingsVault.sol` for `oracle`/`getPrice`/`price` returned nothing; `SavingsVaultFactory.sol` was not searched | n/a | Plan assumes a consumer that, at this commit, has no price dependency. **[Open]** the `useSavingsVault.ts` hook (new) may add one client-side |
| `ChamaTreasury`, `ChamaTreasuryFactory` | none found | same search | n/a | As above |
| `LoanFacility`, `MicroLoanFacility` | none found | same search | n/a | **[Fact]** no on-chain collateral valuation exists to integrate. The plan's collateral and liquidation rows are forward-looking |
| `SampleLendingStrategy` | none; holds cUSD, supplies to Moola | `SampleLendingStrategy.sol:11-13,56-57` | n/a | Documentation says "Assumes cUSD (18 decimals)" and "Moola integrated with Celo; consider Aave V3 migration". Moola status is outside this phase |
| Any implementation of `getPrice` | **none** | `rg 'function getPrice\('` finds only the two interface declarations and `contracts/test/MaonoVaultTestHelpers.sol:19` | n/a | **[Fact]** the oracle contract that `MultiAssetVault` calls is not in this repo. **[Open]** what is deployed at `priceOracle`? |

Decimals: **[Fact]** `MultiAssetVault` reads `decimals()` with `try/catch` and defaults to 18 on failure (`297-298`, `376-377`, `466-469`, `489-492`). A token whose `decimals()` call fails would be priced as if it had 18.

Fees: **[Fact]** `MultiAssetVault` sets `performanceFee = 200` (2%) in its initializer (`:164`); no management fee exists in any non-test contract. The plan's "15% performance fee, 2% management fee" does not match this commit. **[Open]** Is that a different, undeployed design?

## 2. Server-side consumers

The valuation path (`getValuationPrice` / `getValuationPrices`) is fail-closed and returns `null` when quorum or trust fails. For cUSD that means it returns `null` whenever Chainlink is unavailable (see `source-assessment.md`). Each caller below therefore inherits the cUSD availability problem, and what it does with `null` decides the user-visible outcome.

| Consumer | Call site | Null handling | Notes |
|---|---|---|---|
| Wallet inflow rates | `server/routes/v1/wallets/inflows.ts:148` | **[Fact]** falls back to `rate: 1.0, kind: 'stable_peg', confidence: 'medium'` (`:194`) | Silent $1 for cUSD. Violates the plan's "never fall back to $1". USDC, USDT, DAI are hard-coded `1.0` "usd_peg" at `:182-184` by design |
| Wallet balance | `server/routes/v1/wallets/balance.ts:186` | **[Not inspected]** `.catch(() => null)` | |
| NAV updates | `server/services/navUpdateService.ts:101`, `navOracleService.ts` | NAV service supports partial NAV with an explicit unpriced list and a `NAV_MIN_PRICED_RATIO` floor (default 0.95), per its header | **[Fact]** this matches the plan's "mark unpriced, do not finalise". cUSD-denominated portfolios would be mostly unpriced during an outage |
| Stablecoin inflow and risk | `stableInflowModule.ts:139`, `stableRiskMonitorService.ts:118` | **[Not inspected]** | These compute `pegDeviationBps` and `depegDetected`. **[Inference]** they depend on the same valuation call, so depeg detection for cUSD would be blind when the quorum fails. To confirm by reading both files |
| Account / token balances | `accountBalanceService.ts:34`, `tokenService.ts:290,317` | **[Not inspected]** | |
| Treasury data | `server/routes/treasury-data.ts:246` | `.catch(() => null)` | |
| Investment pools | `server/routes/investment-pools.ts:398` | **[Not inspected]** | |
| Vault services | `server/services/vaultService.ts:1708`, `vault/vault-operations.ts:450` | **[Not inspected]** | Live file shows no `1.00` fallback in my regex search; see backup below |
| Fees | `server/services/feeCalculator.ts:454` | **[Not inspected]** | A fee computed on a null price is a money-path question |
| Cross-chain swap, DEX routing | `crossChainSwapService.ts:451`, `dexRoutingExecution.production.ts:693` | **[Not inspected]** | |
| Yuki routes, exchanges | `server/routes/yuki.ts:548,1885`, `routes/v1/yuki/exchanges.ts:302` | **[Not inspected]** | Display and trading context |
| Asset graph, aggregator | `assetGraphService.ts:353`, `walletAggregatorService.production.ts:404` | **[Not inspected]** | |
| Telegram | `yukiTelegramService.ts:225` | `.catch(() => new Map())` | |
| Exchange rates | `server/services/exchangeRateService.ts:143` | **[Not inspected]** | Reads `CHAINLINK_VALUATION_FEEDS` directly, a second reader of the same config |

Non-valuation price calls (`priceOracle.getPrice`, `getTokenPrice`, and similar) appear in about 15 more files, mostly Yuki market, staking and rebalancing routes and market-data services. **[Not inspected]** whether any of them price cUSD for a money-moving decision. The valuation path is documented as integrity-oriented and the other as market-data oriented (`priceOracle.ts:4-6`).

Stale artefact: `server/services/vaultService.ts.backup` is tracked in git and contains `'cUSD': 1.00` and "Assume stablecoins are $1" fallbacks (lines 128, 1826, 1837). **[Not inspected]** whether the live `vaultService.ts` retains any equivalent under a different spelling. **[Opinion]** a tracked backup with a hard-coded peg is worth deleting once confirmed unused.

## 3. Frontend

**[Not inspected]** The client was not searched for cUSD price assumptions in this phase (about 109 files under `client/src` mention cUSD/USDm, mostly labels and token lists). A targeted search for `* 1`, `1.00` or `usd` multipliers on cUSD amounts is a follow-up.

## 4. Integration boundaries to preserve

1. **One writer of cUSD/USD on the server:** `priceOracle.getValuationPrice`. Everything else should call it; no new parallel price service.
2. **`MultiAssetVault` is the only on-chain consumer today** and expects `getPrice(address)` with 1e8 scaling that reverts or returns 0 when unavailable. A new oracle contract should ship a compatible `getPrice(address)` shim that reverts unless healthy, before any consumer is modified.
3. **The KES to cUSD path in `DAOSubscriptionManager` stays on Mento SortedOracles.** Decide separately whether it needs a depeg guard.
4. **Consumers choose their own unavailable-price policy.** The plan's table (display, deposit, withdraw, fees, collateral) is a reasonable template. Today the server mix is "null and fall through" and the contract is "revert".

## 5. Findings to act on, ranked by risk

| # | Finding | Evidence | Why it matters |
|---|---|---|---|
| 1 | Silent $1 for cUSD when valuation is unavailable | `inflows.ts:194` | Contradicts the plan's principle; directly triggered by a Chainlink outage |
| 2 | `MultiAssetVault` withdrawals revert on a zero stablecoin price | `MultiAssetVault.sol:379` | An oracle outage becomes a withdrawal lock |
| 3 | The oracle contract `MultiAssetVault` calls is not in the repo | no `getPrice` implementer in `contracts/` | Cannot audit or reason about its behaviour from this repo |
| 4 | cUSD valuation requires Chainlink | `priceOracle.ts:169,617-626` | A single external dependency whose availability is unverified |
| 5 | Depeg detection likely shares that dependency | `stableInflowModule.ts:139`, `stableRiskMonitorService.ts:118` | The monitor may go quiet exactly when pricing fails; to confirm |
| 6 | Tracked backup with hard-coded pegs | `vaultService.ts.backup` | Risk of accidental reuse |
| 7 | Decimals default to 18 on a failed call | `MultiAssetVault.sol:297-298` | Mispricing for a mis-behaving token |

## Phase 1.1 update — trust and consumer corrections

The detailed evidence, read-only RPC measurements, fallback classification, test results, and implementation proposal are in [phase-1.1-trust-dependency-audit.md](./phase-1.1-trust-dependency-audit.md).

**Trust policy.** CUSD has no CCXT source. A quorum of agreeing CoinGecko, DexScreener, and Uniswap observations still fails closed because none is a trusted source under `priceOracle.ts:617-620`. Votes are unique by source-family label, not by upstream/operator independence. The Uniswap CUSD path currently requires both CELO/USD and USDC/USD Chainlink configurations even though the direct USDm/USDC pool only needs USDC/USD (`priceOracle.ts:1143-1170`; `celoCusdUniswapOracle.ts:193-218`).

**Direct pool.** At block `86729251`, the USDm/USDC pool had 57.43 USDm and 265.93 USDC (about $323 at parity), a 300-second TWAP of 1.00010264 USDC per USDm, and active liquidity `1197698540683015937`. The existing default floor is $10,000 and `liquidityUsd` is balance-based, not executable depth. The pool therefore does not qualify today and should remain a market observation, not a trusted valuation source.

**Fallback status.** The Phase 1 wallet-rate rows above describe the committed baseline. In the current dirty worktree, `inflows.ts` and `balance.ts` return `null` with an unavailable error rather than assuming `$1`; those changes are not committed. A separate live fallback remains in `server/services/price.service.ts:41-46,125,238`: it assigns cUSD `$1` when no cached/live `getPrices()` result exists and is used by treasury pricing. The `$1` helper in `vault-utilities.ts` has no caller found; demo/testnet and backup copies are not production evidence.

**Test status.** The focused current-worktree run passed 20 tests across the CUSD source-policy, Uniswap helper, Chainlink config, and inflows route suites. In an expanded run, `priceService.test.ts` passed, but the six-test treasury manipulation suite could not reach its assertions because local PostgreSQL was unavailable (`ECONNREFUSED localhost:5432`). Runtime Chainlink stale/future-round cases, direct pool qualification with only USDC/USD, and the live treasury no-peg behavior remain uncovered.
