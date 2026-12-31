# ADR 0001: USDm/cUSD Composite Valuation Authority

- **Status:** Accepted for architecture; production activation is not approved
- **Date:** 2026-12-30
- **Decision owners:** Project owner

## Context

USDm/cUSD financial valuation requires a defensible USD price with explicit provenance. The existing generic multi-source quorum remains appropriate for other assets, but a USDm/USDT pool observation and its USDT/USD Chainlink conversion are dependent inputs to one composite price. Counting them as separate cUSD votes would overstate independent evidence.

The project owner approved a narrowly scoped exception for the exact USDm token and its specified composite. That approval selects the architecture only; it is not operational risk approval or permission to activate production valuation.

## Decision

Use one authority, identified as `celo-usdm-usdt-twap-chainlink`, for the exact USDm/cUSD contract on Celo:

`USDm/USDT Uniswap V3 300-second TWAP × USDT/USD Chainlink`

The pool and Chainlink feed are dependencies of this one authority and count as exactly one vote. The authority is restricted to the configured token, pool, factory, token order, fee, tick spacing, decimals, and feed identities.

The authority must fail closed when its evidence or policy is missing, invalid, stale, or incomplete. Strict freshness remains bounded by `min(60 seconds, 4 × VALUATION_MAX_AGE_MS)`. The existing $10,000 balance-marked liquidity floor is not executable-depth evidence; two-way executable quotes must satisfy owner-approved notional and cost limits.

When the dedicated path is enabled, its failure must not fall through to generic cUSD aggregation, display-price history, legacy caches, or an assumed `$1` price. Generic quorum and all other asset policies remain unchanged. Exact decimal price data remains authoritative for financial arithmetic; JavaScript numeric values are compatibility projections only.

Production activation remains disabled until each operational gate is verified, including:

- A separately recorded single-authority risk approval.
- Approved production RPC and Chainlink feed configuration.
- Current on-chain verification of the token, pool, factory, and feed.
- Verified deployed oracle/vault references.
- Owner-approved exposure, executable-depth, execution-cost, spot/TWAP-deviation, and activity-scan limits.
- Staging verification of migration 084 and end-to-end strict financial persistence, treasury, NAV, and P2P flows.
- A separate production activation approval after the gates pass.

No values for operational limits are implied by this ADR.

## Consequences

- cUSD/USD financial valuation can be unavailable when its sole approved authority cannot provide valid evidence. This is preferred to an unsupported fallback.
- The generic two-source quorum remains unchanged for other assets.
- Display-only prices, if offered, must remain explicitly distinct from strict financial valuation.
- Server-side composite pricing does not configure or guarantee the behavior of Solidity vault oracles; deployed on-chain references require separate verification.
- Architecture approval alone does not authorize production activation.

## Alternatives considered

- **Count the pool and Chainlink feed as two sources:** rejected because they are dependent legs of the same composite.
- **Allow generic quorum, display history, or a `$1` fallback after composite failure:** rejected because it could make unsupported prices appear financially authoritative.
- **Change quorum or source policy for all assets:** rejected as outside this asset-specific decision.
- **Add another oracle source:** not selected; this decision is limited to the approved composite.

## Approval record

The project-owner architecture approval is recorded in [phase-2.0-architecture-approval.md](../cusd-oracle/phase-2.0-architecture-approval.md), dated 2026-12-30. It is separate from production operator approval, operational risk-limit approval, staging verification, and production activation approval.
