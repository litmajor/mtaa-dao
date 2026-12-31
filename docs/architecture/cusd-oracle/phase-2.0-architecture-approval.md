# Phase 2.0 cUSD Composite Architecture Approval

## Approval scope

**Project-owner architecture approval recorded 2026-12-30.** The approval is limited to the following narrowly scoped cUSD/USDm single-authority exception:

`USDm/USDT Uniswap V3 300-second TWAP × USDT/USD Chainlink`

The authority ID is `celo-usdm-usdt-twap-chainlink`. The pool and feed addresses are dependencies of this one authority; they are not independent cUSD market observations. The Chainlink feed is USDT/USD, not a direct cUSD/USD feed.

The approval covers only the exact USDm/cUSD token, the exact USDm/USDT Uniswap V3 300-second TWAP, the exact USDT/USD Chainlink dependency, and their treatment as one composite authority. It does not change generic two-source quorum or any other asset policy.

## What this approval does not authorize

This architecture approval is not production operator approval, operational risk-limit approval, or production activation approval. Those remain separate requirements. The implementation defaults to disabled and must continue to fail closed until every activation gate is independently verified:

- Explicit single-authority cUSD risk approval.
- Approved production RPC identity and Chainlink feed configuration.
- Verified USDm/USDT pool, token, and feed configuration.
- Verified deployed oracle and vault references.
- Owner-approved treasury/vault exposure envelope and executable-depth notionals.
- Staging verification of the implementation and migration 084.

Production configuration and deployment state were not inspected for this work. Migration 084 staging status is unverified. No production setting, migration, or deployment was changed. No external approval reference is asserted.

## Invariants

- The composite counts as one authority only.
- Generic valuation quorum and trusted-source rules are unchanged.
- Composite legs, DexScreener representations of the same pool, and unverified CoinGecko data do not create extra votes.
- A failed, stale, untrusted, or unsupported composite is unavailable; there is no display-price, legacy-cache, or assumed-peg fallback.
- The authority reads current evidence on each request; cached strict valuations do not bypass its policy and freshness checks.
- cUSD/USDm remains unavailable by default.
