# cUSD/USDm Final Recovery Decision — Phase 1.9

- **Evidence date:** 2026-12-30 UTC
- **Repository HEAD at inspection:** `9aee9310c36c0651632930997ddecc8166a56a1a` (`main`)
- **Network:** Celo Mainnet, chain ID `42220`
- **Pinned on-chain evidence:** block `86748889`, hash `0xfbf063c76da39b2fa5f3044e5e204695bc3c49d2c8f051bdb53bf53b45006a46`, timestamp `2026-12-30T16:54:07Z`

## 1. Final decision

**Recommendation: B — a single, dedicated USDm/USDT composite authority, conditional on explicit cUSD risk-policy approval.**

This is an architecture recommendation, **not an authorization to enable cUSD valuation**. At the pinned snapshot the required 300-second TWAP exists, both-direction QuoterV2 simulations succeed through 10,000 token units, and the USDT/USD Chainlink round is valid and recent. However, the latest stored pool observation is **258 seconds old**, while the current strict oracle accepts source observations for at most 60 seconds under its defaults. The pool therefore fails existing strict freshness at this snapshot. Production feed configuration and the treasury exposure envelope also remain unauthenticated/unknown.

Consequently:

- Keep cUSD/USDm unavailable to strict financial valuation for now.
- Do not alter the generic two-source quorum, trusted-source rules, observation-age ceiling, or $10,000 balance-marked liquidity floor.
- Do not treat either leg of the composite as a separate cUSD source.
- Do not treat Mento V3, CoinGecko, or DexScreener as an independent vote without proving their underlying dependency graphs.
- Do not add a `$1.00` fallback.
- Implement B only after the risk owner explicitly approves a narrowly scoped, single-authority cUSD policy and all staging gates in §11 pass.

If that explicit approval is not obtained, the operational decision remains **unavailable**. Option D is not the recommended architecture because a narrowly scoped composite is technically feasible in principle; it is nevertheless a no-go to enable under current evidence.

## 2. Scope and prior evidence reviewed

This investigation reviewed the Phase 1.1 trust/dependency audit, Phase 1.4 recovery evidence, Phase 1.5 production-authority/trust-policy report, Phase 1.6 financial-price-integrity report, and Phase 1.8 composite-authority report, plus the current oracle, Chainlink reader, Uniswap reader, price service, NAV, exchange, and source-assessment code.

- Earlier reports and implementation findings: [Phase 1.6](./cusd-financial-price-integrity-phase-1.6.md), [Phase 1.8](./cusd-composite-valuation-authority-phase-1.8.md), [source assessment](../architecture/cusd-oracle/source-assessment.md), and [consumer integration map](../architecture/cusd-oracle/consumer-integration-map.md).
- No separate Phase 1.2, 1.3, or 1.7 report was present in the repository. Earlier evidence is treated as historical where this report supplies a newer snapshot.
- Read-only public Celo RPC calls were pinned to the block above. No production endpoint, secret, deployment configuration, or authenticated production state was inspected.
- No source, smart-contract, production configuration, migration, or deployment changes were made in Phase 1.9.

## 3. Market and oracle inventory

### 3.1 USDm identity and strongest market

The on-chain contract at `0x765DE816845861e75A25fCA122bb6898B8B1282a` reports `symbol=USDm`, `name=Mento Dollar`, and 18 decimals. The repository token configuration maps Celo cUSD to this same address. This is address-based identity, not a ticker-only assumption.

The strongest observed direct market is the Celo Uniswap V3 USDm/USDT pool:

| Property | Pinned value |
|---|---|
| Pool | `0x5dC631aD6C26BEA1a59fBF2C2680CF3df43d249f` |
| Factory | `0xAfE208a311B21f13EF87E33A90049fC17A7acDEc` |
| Factory `getPool(token0, token1, 100)` | Same pool address |
| `token0` | USDT `0x48065fbBE25f71C9282ddf5e1cD6D6A887483D5e`, 6 decimals |
| `token1` | USDm `0x765DE816845861e75A25fCA122bb6898B8B1282a`, 18 decimals |
| Fee / tick spacing | `100` (0.01%) / `1` |
| Current tick / 300-second mean tick | `276314` / `276314` |
| Active liquidity | `419302649243751399371` raw Uniswap liquidity units |
| Latest stored observation age | **258 seconds** |

The tick-derived 300-second price is **0.998997908595 USDm per USDT**; current `slot0` spot is **0.999091066646 USDm per USDT**. The reciprocal is the corresponding USDT-per-USDm rate.

This is one market observation. It is not a direct cUSD/USD feed, and the pool’s two assets are not two independent cUSD sources.

### 3.2 Chainlink legs and the direct-feed candidate

The configured/public Celo Chainlink feed addresses were checked on-chain at the pinned block:

| Feed | Address | Answer | Updated at | Result |
|---|---|---:|---|---|
| USDT/USD | `0x5e37AF40A7A344ec9b03CCD34a250F3dA9a20B02` | `$0.99888241` (8 decimals) | `2026-12-30T16:53:15Z`, age 52 sec | Positive, completed round; `answeredInRound` equals `roundId` |
| USDC/USD | `0xc7A353BaE210aed958a1A2928b654938EC59DaB2` | `$0.99981594` (8 decimals) | `2026-12-30T16:51:42Z`, age 145 sec | Positive, completed round |
| CELO/USD | `0x0568fD19986748cEfF3301e55c0eb1E729E0Ab7e` | `$0.04949300` (8 decimals) | `2026-12-30T16:52:40Z`, age 87 sec | Positive, completed round |

The live USDT/USD round is a dependency of the proposed composite, not a direct USDm/USD quote. Do not treat USDT as exactly `$1`.

The previously assessed candidate address `0xe38A27BE4E7d866327e09736F3C570F256FFd048` has bytecode on Celo, but its `description()` and `latestRoundData()` AggregatorV3 calls revert. It is not established as a compatible direct cUSD/USD feed. The public Celo feed-directory request timed out; that is an infrastructure limitation and does not prove that no future direct feed can exist.

The three displayed non-USDT Chainlink rounds are snapshots only. No production heartbeat was authenticated, and the USDC and CELO rounds exceed the current 60-second strict source-age default at this block. They are not admitted as current strict sources by this report.

### 3.3 Market venue inventory and independence

The public DexScreener USDm token endpoint returned **30 Celo pairs** at `2026-12-30T16:53:50.556Z`. The principal candidates and their market-data snapshot are:

| Market / venue | Pair address | Marked liquidity | 24h volume | Assessment |
|---|---|---:|---:|---|
| Uniswap V3 USDm/USDT | `0x5dC631aD6C26BEA1a59fBF2C2680CF3df43d249f` | `$643,888.80` | `$222,625.87` | Strongest direct pool. DexScreener reported 3 trades in the preceding 5 minutes. Its representation is the same pool, not another authority. |
| Velodrome USDm/USDT | `0xE16b284Ef941dBfC67f425857c51BB673d9D8A57` | `$2,792.40` | `$2,790.19` | Below the existing balance-marked floor; standard pool/quote interface was not verified. |
| Uniswap V3 USDm/USDC (`0xceba…`) | `0x34757893070B0FC5de37AaF2844255fF90F7F1E0` | `$323.47` | `$2,756.68` | Uses the canonical token address, but materially below the $10,000 floor. |
| Sushi USDm/USDC (`0xef42…`) | `0xA364EdE5590B46E618527d7535506743D978bBF2` | `$18,504.77` | `$66.43` | Different USDC token address from the verified Chainlink USDC feed; only about `$9.25k` marked on each side and very low recent activity. No usable USD authority for this exact token was established. |
| Sushi USDm/DAI | `0x850197dd5A4865324291d7B5745622A8cd732BCb` | `$22,647.30` | `$1.91` | Extremely low activity; current independent DAI/USD and executable-depth evidence not established. |
| Ubeswap V2 USDm/CELO | `0x1E593F1FE7B61c53874B54EC0c59FD0d5eb8621e` | `$13,246.75` | `$3,407.06` | CELO/USD leg exists, but the pool is roughly `$6.6k` per side, so it does not demonstrate $10k two-way depth. |
| Ubeswap V3 USDm/CELO | `0x21ef97B2D0D7c5fe872d141d48E5c2bc352ab028` | `$6,697.02` | `$4,372.26` | Below floor; no verified compatible Quoter/depth evidence. |
| Uniswap USDm/CELO pools | `0x2d70…e0FE`, `0x079e…f888` | `$4,641.07`, `$5,307.18` | `$3,557.85`, `$18.36` | Both below floor individually; a CELO/USD leg would remain a dependency. |
| Sushi USDm/WETH | `0x93887e0fA9F6C375b2765a6fE885593F16f077f9` | `$60,617.76` | `$6,278.39` | Requires a separately verified Celo WETH/USD source and executable depth. None was established. |
| Other pairs | 20 additional Celo pairs | Mixed | Mixed | EURm, BRLm, XOFm, ETHIX, IMTX, G$, USDGLO, PLASTIK, mcUSD and similar quote assets require their own verified USD legs; most have low volume/liquidity. USDm-denominated estimates are not independent USD evidence. |

The inventory is a third-party index, not a complete on-chain registry. The API can omit or misclassify pools; it supplies no auditable per-price upstream dependency graph. Its same-pool USDm/USDT entry is explicitly excluded from independent-source counts.

### 3.4 Mento

Mento’s official deployment manifest lists the Celo Mainnet Mento V3 USDm/USDT FPMM at `0x0FEBa760d93423D127DE1B6ABECdB60E5253228D` and USDm/USDC FPMM at `0x462fe04b4FD719Cbd04C0310365D421D02AaA19E`.

At the pinned block, the USDm/USDT FPMM reported:

- `referenceRateFeedID`: `0xE06C10C63377cD098b589c0b90314bFb55751558`
- Mento OracleAdapter rate: `998882410000000000 / 1000000000000000000` = `0.99888241`
- `isRecent=true`, `isFXMarketOpen=true`
- 100 USDT → `99.8682633518` USDm; 100 USDm → `100.091861` USDT

The Mento V3 FPMM is designed to quote from its oracle rate rather than a reserve-derived market curve. Its documentation describes the current SortedOracles path as Chainlink-backed. Here its live rate exactly matches the USDT/USD Chainlink answer at the same block. It is therefore **not an independent second USDm market authority** and its quote must not be used to manufacture a USDm/USD peg observation.

The Mento V2 Broker exposed one provider at the current check, but its `getAmountOut` calls for the USDm/USDT direction reverted. No usable independent V2 quote was established.

### 3.5 Centralized exchanges and aggregators

- The live CoinGecko ticker response observed at approximately `16:48:34Z` contained 16 ticker entries, all DEX/bridge listings rather than centralized exchange markets. It included the same Uniswap V3 Celo pool; upstream weighting and dependency independence were not disclosed.
- Public CCXT checks found no CUSD/USDm spot market on Binance, Coinbase, Kraken, Bybit, KuCoin, or OKX. This does not claim that every centralized venue was exhaustively checked; the attempted Gate.io constructor was unavailable in the installed CCXT export.
- CoinGecko and DexScreener may be diagnostic comparisons only. Their agreement cannot bypass the authority policy, and neither can be substituted on composite failure.

## 4. Dependency graph

```text
USDm price candidate (one authority)
  └─ Uniswap V3 pool 0x5dC631...249f
       ├─ USDm token 0x765DE8...282a (18 decimals)
       ├─ USDT token 0x48065f...3D5e (6 decimals)
       ├─ 300-second tick TWAP + current stored observation/activity evidence
       └─ executable quote/depth evidence (QuoterV2 0x82825d...a8E8)
            └─ USDT/USD Chainlink 0x5e37AF...a20B02 (round/update time)

Mento V3 USDm/USDT FPMM
  └─ Mento OracleAdapter → SortedOracles → Chainlink-backed USDT/USD rate
       └─ same USDT/USD round as above; USDm is the unit/peg side

CoinGecko / DexScreener
  └─ listings overlap the same Celo pools; independence not proven
```

The composite is exactly **one** authority. The USDT/USD feed is a dependency, not a second cUSD observation. Mento’s report/quote is dependency-overlapping corroboration, not another vote. DexScreener’s representation of the Uniswap pool is the same pool and must be deduplicated.

## 5. Options A–D

### A — Two independently verified composite market authorities: reject

No second authority met all requirements:

- Mento V3’s USDm/USDT FPMM uses the same Chainlink-backed USDT/USD rate; it is not independent cUSD market evidence.
- The main alternative USDm/CELO pools are below the $10,000 floor individually or fail to establish $10,000 two-way executable depth.
- The canonical USDm/USDC Uniswap pool is only about `$323` marked liquidity.
- The alternate-USDC Sushi pool has a different token address, low volume, less than `$10,000` marked on each side, and no verified feed for that exact token.
- USDm/DAI has negligible activity. USDm/WETH lacks a verified independent Celo WETH/USD source. EURm/BRLm/XOFm and other pools are dependent on unverified quote-currency authorities and/or have low activity.
- CoinGecko and DexScreener do not establish upstream independence.

### B — Dedicated single composite with explicit risk approval: recommend conditionally

The only defensible near-term architecture candidate is:

`USDm/USD = (USDT per USDm from the USDm/USDT Uniswap V3 300s TWAP) × (USDT/USD from the verified Chainlink feed)`

At the pinned block:

- TWAP: `0.998997908595 USDm per USDT`; reciprocal: approximately `1.001003096599 USDT per USDm`.
- Chainlink: `0.99888241 USDT/USD`.
- Derived diagnostic: approximately **`$0.9998843855 per USDm`**.

This number is **evidence only**, not an authorized financial valuation. The candidate fails the current pool-observation freshness gate (258 sec versus the existing 60-sec maximum). It also lacks authenticated production configuration and a verified portfolio exposure envelope. B can proceed only as a **CUSD-only, explicitly approved policy exception**, without altering generic policy.

### C — Direct cUSD/USD oracle infrastructure: not established

No compatible direct cUSD/USD Chainlink AggregatorV3 feed was established. The candidate contract tested above does not implement the queried AggregatorV3 methods. The public feed directory request timed out. Mento’s USDm/USDT pool is not a direct USDm/USD feed. Continue to allow future discovery of a genuinely valid direct feed, but do not infer one from a symbol or deployment name.

### D — No defensible recovery path: not selected as architecture

B is a plausible future, risk-approved architecture, so D is too categorical as a permanent design conclusion. **Current operational go/no-go remains no-go** until policy approval and evidence gates pass. If approval or the gates are declined, keep cUSD unavailable rather than falling back.

## 6. Freshness, activity, and executable depth

### Freshness

The current strict oracle has `VALUATION_MAX_AGE_MS` defaulting to 15,000 ms and applies a maximum accepted source age of four times that value (60 seconds at the default). The existing policy is not a market-activity guarantee; the composite must validate separately:

1. RPC block freshness.
2. Latest initialized pool observation age.
3. `observe([300, 0])` validity and arithmetic.
4. A recent pool Swap/activity timestamp from on-chain logs.
5. Chainlink `updatedAt`, completed round, heartbeat, and future-time checks.

At block `86748889`, TWAP calculation succeeded and matched the integer current tick, but the latest stored pool observation was **258 seconds old**. This exceeds the existing 60-second source-age ceiling and rejects the candidate. A third-party DexScreener snapshot 17 seconds before the block showed three trades in the preceding five minutes; that is not a pinned on-chain activity timestamp and cannot override the stored-observation failure.

The Phase 1.8 sample of the pool’s 100 latest initialized observations showed irregular gaps (median about 7,274 sec, p95 about 89,660 sec, max about 172,956 sec). That historical cadence reinforces the risk of frequent fail-closed unavailability; it does not justify relaxing the 60-second strict policy. Measure representative activity before any production decision.

### Executable depth

At the pinned block, QuoterV2 succeeded in both directions:

| Input | Output |
|---:|---:|
| 100 USDT | 99.8990919421 USDm |
| 500 USDT | 499.4949834742 USDm |
| 1,000 USDT | 998.9887763601 USDm |
| 10,000 USDT | 9,989.6734625674 USDm |
| 100 USDm | 100.080943 USDT |
| 500 USDm | 500.404237 USDT |
| 1,000 USDm | 1,000.807281 USDT |
| 10,000 USDm | 10,007.857777 USDT |

These are token-unit quotes at one block, not a guarantee of future liquidity or a supported USD valuation envelope. The USD value of a USDm input cannot be used to establish the value being measured. The pool’s USDT balance was about `553,990.153427`; its USDm balance was about `90,402.196663`, which must not be counted at an assumed `$1`. DexScreener’s `$643,888.80` marked liquidity is not proof of executable depth.

Retain the existing $10,000 balance-marked floor. Before approval, define the treasury/vault exposure range, run exact-input quotes at relevant sizes in both directions, calculate impact against the same-block TWAP with fee treatment, and choose a documented maximum impact. No claim beyond the tested 10,000-token input is justified.

## 7. Implementation blueprint

No implementation is authorized in this phase. If the gates pass, use this bounded design:

1. **Dedicated authority identity:** add an explicitly named `celo-usdm-usdt-twap-chainlink` composite with typed provenance; do not relabel it as direct Chainlink cUSD/USD.
2. **Exact rational arithmetic:** use integer/BigInt tick and decimal scaling for the 300-second TWAP, reciprocal, Chainlink answer, and final price. Do not use JavaScript floating-point for financial calculation.
3. **Evidence carried with the quote:** record pool/factory addresses, token addresses/order/decimals, fee, TWAP duration and tick, block number/hash/time, current spot, observation timestamp/age, latest Swap timestamp/age, Quoter inputs/outputs and impact, USDT feed address, Chainlink round/answer/decimals/`updatedAt`, and policy version.
4. **Fail-closed validators:** require existing Chainlink round, heartbeat, circuit-breaker, allowlist, and age validation; additionally require the strict 60-second pool observation/source age, valid TWAP, verified recent activity, $10,000 unchanged floor, and approved executable-depth envelope. Missing or stale evidence yields unavailable.
5. **CUSD-specific policy gate:** add a policy mechanism only if the policy owner approves B. It must identify this exact authority and asset, count the composite as one authority, and leave the generic `VALUATION_MIN_SOURCES` default of 2 and all non-cUSD behavior unchanged. Without recorded approval, the gate stays closed.
6. **No overlap votes:** reject same-pool DexScreener evidence, Mento’s shared Chainlink dependency, overlapping dependency identities, and CoinGecko unless its independent inputs are established. Never count the composite’s legs separately.
7. **Unified strict consumers:** `getValuationPrice()` and `getValuationPrices()` must apply the same composite policy and validators. Display pricing remains separate. Strict cache entries must retain the full upstream observation/dependency identity and be revalidated against current freshness/policy before reuse.
8. **Financial consumers:** treasury and NAV receive the trusted composite or explicit unavailable. Preserve raw amounts, token addresses/decimals, unpriced reasons, and partial status; never turn a priced subtotal into a complete total or substitute zero/one.

## 8. Production configuration and deployment

Production `CHAINLINK_VALUATION_FEEDS`, heartbeat values, authenticated RPC identity, deployed oracle/vault references, and the production asset/source policy remain unverified. Local defaults, templates, token maps, and the public RPC are not proof of production state. No production configuration was changed and no deployment was performed.

Before implementation/deployment, an authorized operator must provide redacted evidence for the production feed mapping and heartbeat, chain/RPC identity, oracle/vault deployment references, and the approved cUSD risk policy. Do not provide secret values.

## 9. Validation and infrastructure results

**Read-only evidence checks**

- Pinned Celo RPC calls succeeded for the main Uniswap pool, factory relationship, Chainlink USDT/USD, Mento V3 adapter/rate, and QuoterV2 at block `86748889`.
- QuoterV2 succeeded at 100, 500, 1,000, and 10,000 token units in both directions.
- The direct-feed candidate AggregatorV3 calls reverted; this is a contract/interface result, not a code test.
- Mento V2 USDm/USDT quote calls reverted.
- The public Celo Chainlink feed-directory fetch timed out. This is an external infrastructure limitation.
- DexScreener and CoinGecko observations are third-party snapshots, not pinned on-chain attestations.

**Code validation**

- No application code changed, so no focused tests, ESLint, TypeScript build, or database-backed test was run for Phase 1.9.
- Tracked-worktree `git diff --check` passed; the new report was checked separately for trailing whitespace and final newline.
- No database migration or production change was attempted.

## 10. Exact Phase 1.9 changes

- `docs/audits/cusd-final-recovery-decision-phase-1.9.md` — this evidence, decision, and implementation blueprint.
- No source code, smart contract, migration, production config, or deployment was changed.
- Existing dirty worktree changes were preserved. No commit was created.

## 11. Remaining risks and go/no-go gates

1. **Freshness:** current observation age is 258 sec, so the existing 60-sec strict rule rejects the pool. Do not relax it to make this snapshot pass.
2. **Policy:** no explicit risk-owner approval for a single-authority cUSD exception exists in the inspected evidence.
3. **Exposure envelope:** actual treasury/vault sizes and acceptable price impact are unknown.
4. **Source independence:** no second independent cUSD authority has been established; Mento and aggregator listings have overlapping dependencies.
5. **Production:** feed mapping, heartbeat, deployment references, and production source policy are unverified.
6. **Market/data provider:** third-party market stats can be incomplete or stale; on-chain Swap logs and stored observations must be the operational evidence.
7. **Availability:** the observed irregular pool observation cadence can leave cUSD unpriced frequently under the unchanged strict freshness rule.

**Final go/no-go:** **NO-GO to enable cUSD/USD financial valuation now.** **GO only to pursue the B architecture after explicit policy approval and after every staging gate passes.** Until then, financial consumers must continue to receive explicit unavailability for cUSD rather than display prices, legacy cache values, an implicit Mento peg, or `$1.00`.
