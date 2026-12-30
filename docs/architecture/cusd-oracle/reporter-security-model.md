# cUSD oracle: reporter security model (design stage)

Repo commit: `50655b0` · Assessed: 2026-12-30 · Status: **design only. No reporter, signer or oracle contract exists in the repo.**

Labels: **[Fact]** read from code · **[Proposed]** from the plan, not built · **[Inference]** reasoned · **[Opinion]** judgement · **[Open]** needs an owner decision

## Scope

This document records what an on-chain, reporter-signed cUSD/USD oracle would have to withstand, using the architecture in the plan (EIP-712 signed reports, 2-of-3 reporters, deviation and freshness checks, circuit breaker, last-good-price). It exists so the threat model is agreed before `CUSDPriceOracle.sol` is written.

**[Fact]** What exists today is an off-chain valuation service (`server/services/priceOracle.ts`) and an off-chain NAV signer (`server/services/navOracleService.ts`, EIP-191 `Wallet` signing, `NAV_SCALE` 1e8, nonce store, jump circuit breaker). The NAV signer is the closest existing analogue to a reporter: signing key in process environment, with a code comment recommending KMS (`navOracleService.ts:18`). **[Fact]** No Solidity contract in `contracts/` references a NAV update function, so the on-chain consumer of those signatures was not found. **[Open]** Whether it is deployed from elsewhere.

## What an attacker wants

| Goal | Effect |
|---|---|
| Report a too-high cUSD price | Over-valued deposits or collateral, under-issued shares to others, drained vault |
| Report a too-low cUSD price | Over-issued shares to the attacker on deposit, or inflated fees |
| Freeze the oracle | Deposits or withdrawals revert (`MultiAssetVault` reverts on zero price), funds locked |
| Force a stale price to be treated as healthy | Silent mispricing |
| Take over configuration | Change reporters, thresholds or feeds, then do any of the above |

## Threats and controls

| # | Threat | Control from the plan | What the control does not cover | Status |
|---|---|---|---|---|
| 1 | One reporter key stolen | 2-of-3 threshold, unique authorised addresses, one report per reporter per round | Two keys held by the same operator or on the same host | **[Proposed]** |
| 2 | All reporters read the same bad data (e.g. one provider returns a wrong cUSD price) | Observation quorum before reporting; deviation check vs last accepted | Quorum of reporters is not proof the data is right; shared upstream error passes | **[Proposed]**. The plan states this limit itself |
| 3 | Replay of a signed report on another chain, contract or asset | EIP-712 domain with chain id and contract address, round id, config hash | Needs a per-asset identifier in the signed struct (the plan's `PriceReport` struct omits an asset field while the prose says "asset identifier") | **[Proposed]**, struct to be corrected |
| 4 | Replay of an old report on the same contract | Round id uniqueness, `validUntil`, timestamp checks | Round id must be tracked per oracle, not per reporter | **[Proposed]** |
| 5 | Future-dated or stale timestamp | 30 s future skew, source TTL, on-chain freshness | Timestamp is reporter-asserted; on-chain only bounds it against `block.timestamp` | **[Proposed]** |
| 6 | Price drifts slowly past the deviation limit in many small steps | Last-good-price comparison | Per-step limits do not bound cumulative drift. The off-chain service already uses a slow anchor (`priceOracle.ts:628-656`); an on-chain equivalent is not in the plan | **[Inference]** gap |
| 7 | Real depeg treated as manipulation, oracle sticks to the old price | `CIRCUIT_BROKEN` plus recovery procedure | The recovery procedure is unspecified, and it is the hardest part: who authorises, with what evidence, how fast | **[Open]** |
| 8 | Oracle halts and consumers cannot exit | Status enum, last-good-price as reference only | `MultiAssetVault.withdraw` reverts on a zero price today (`MultiAssetVault.sol:379`); there is no in-kind or queued exit | **[Fact]** consumer gap |
| 9 | Compromised admin changes reporter set or thresholds | "Governed configuration" | Governance, timelock and who holds the admin role are not specified. A reporter-set change should be time-delayed so a compromised admin cannot switch reporters and publish in one block | **[Open]** |
| 10 | Key custody | Not specified | Reporters need hardware or KMS-backed keys, separate hosts, separate cloud accounts, and rotation | **[Open]**. The current NAV signer keeps its key in env |
| 11 | Reporter liveness: fewer than 2 reporters online | Degraded status, `STALE` | Alerting and on-call; who is paged | **[Open]** |
| 12 | Oracle restart re-seeds from a bad price | "Oracle restarts: no unauthorized price reset" | Needs an explicit rule: after restart, price is `UNINITIALIZED` until a quorum report arrives, never a default | **[Proposed]** |
| 13 | DEX source manipulation (flash loan on a thin pool) | Liquidity floor; DEX as supplementary evidence | The off-chain reader already uses a 300 s TWAP, a $10,000 default floor, and spot-vs-TWAP divergence recording (`celoCusdUniswapOracle.ts`); but **[Fact]** divergence is only recorded (`celoCusdUniswapOracle.ts:171,186`, logged at `priceOracle.ts:1191`); no code path rejects a pool for high spot-vs-TWAP divergence | **[Fact]** gap |
| 14 | Decimals mistakes (token 18 vs price 8) | Explicit 8-decimal convention, tests that fail on wrong decimals | `MultiAssetVault` reads token decimals with a `try/catch` defaulting to 18 (`MultiAssetVault.sol:297-298`): a failing `decimals()` call silently assumes 18 | **[Fact]** consumer risk |

## Properties the contract must hold (from the plan, with additions)

1. Only authorised reporters can contribute to a round.
2. A round is accepted at most once; no duplicate signer in a round.
3. An accepted price is never zero.
4. A stale or future-dated report cannot update the price.
5. A circuit-broken state cannot return to normal without the recovery path.
6. Deviation controls cannot be bypassed by splitting an update across rounds. **(addition: threat 6)**
7. The signed report binds chain id, contract address, asset and configuration version. **(addition: threat 3)**
8. Reporter-set and threshold changes are subject to a delay longer than the alerting response time. **(addition: threat 9)**
9. Consumers cannot read an unavailable or stale price as healthy. The reference `getPrice(address)` shim must revert, not return the last-good price, unless the status is NORMAL.

## Key custody options

**[Opinion]** In rough order of effort and independence:

1. **Single signer, off-chain validation, on-chain bounds.** One reporter key in KMS; the contract enforces freshness, a per-update deviation limit, a cumulative drift bound and pause. Honest about being one operator. Lowest build cost.
2. **2-of-3 where all three are the team's.** Defends against a single compromised host or key, not against the team. Requires three separately custodied keys on separate infrastructure.
3. **2-of-3 with external operators.** Real independence. Requires finding operators, an incentive or service agreement, and a rotation process.
4. **Third-party oracle network** (Chainlink or equivalent) where available for cUSD. This is what the repo already tries to consume, and its availability is the open question in `source-assessment.md`.

## Required before implementation

- **[Open]** Choose among the custody options above.
- **[Open]** Specify the recovery procedure for `CIRCUIT_BROKEN` (threat 7).
- **[Open]** Specify admin and governance control of configuration and a timelock (threat 9).
- **[Open]** Decide the exit behaviour of consumers when the oracle is unavailable (threat 8), since it determines whether an oracle failure is an inconvenience or a fund lock.
- Correct the `PriceReport` struct so that the asset is part of the signed data.
