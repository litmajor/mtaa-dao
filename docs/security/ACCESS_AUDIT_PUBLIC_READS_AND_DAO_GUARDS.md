# MtaaDAO Access Audit: Public Reads and DAO Guards

**Status:** Fixes implemented (PR #12)  
**Date:** 2026-12-04  
**Branch:** `fix/access-audit-public-reads-dao-guards`  
**Related:** PR #11 (treasury admin guard, join rules, P2P history)

---

## Method

Live requests against a local server (throwaway Postgres 16 and Redis). A sweep sent 239 DAO-scoped routes a request, mostly with empty bodies, as a logged-in user with no link to a private test DAO. Findings marked "reproduced" were checked individually on a fresh database with the PR #11 changes.

This is **not** a complete security audit.

---

## Public Read Policy

| Visibility | Allowed |
|---|---|
| **Public** | DAO name and description for public DAOs; aggregate counts |
| **Members only** | Member lists, treasury, ledgers, proposals, chat, intelligence, subscriptions/billing of private DAOs |
| **Never public** | Email, phone, invite codes |

**Open question:** Should system-wide leaderboards expose user IDs with contribution amounts without login? Emails removed; IDs + amounts remain for now.

---

## Reproduced high-severity → Fixed

| # | Severity | Finding | Fix |
|---|----------|---------|-----|
| 1 | High | Governance leaderboards return emails with no login | Removed `userEmail` from `governanceLeaderboardService` |
| 2 | High | Members list + emails open to any logged-in user | `requireDAOMembership`; emails only for admin/elder/owner/creator |
| 3 | High | governance/v2 treasury writes/reads open | Membership on reads; admin/elder on create; same for delegations, budget-categories, reports |
| 4 | High | Private DAO detail + inviteCode leaked | Non-members get public field list only; inviteCode gated |
| 5 | High | Rules create/delete open | Membership on list/get; admin/elder on create/update/delete |
| 6 | Medium | Ledger export / rotation next-recipient | Membership required via contributions router guard |

---

## Sweep-only items → Hardened in this PR

Applied `requireDAOMembership` (router-level) to:

- `/api/v1/daos/:daoId/chat` (messages, presence, typing)
- `/api/v1/daos/:daoId/proposals` (list, comments, votes)
- `/api/v1/daos/:daoId/governance` (stats, leaderboards, ranks)
- `/api/v1/daos/:daoId/intelligence` (insights/events)
- `/api/v1/daos/:daoId/subscriptions` (plans, usage, billing-history)
- `/api/v1/daos/:daoId/billing` (dashboard)
- `/api/v1/daos/:daoId/contributions` (reputation, ledger, export)
- `/api/v1/daos/:daoId/abuse` (verify, mint-nft, eligibility)
- `/api/v1/daos/:daoId/tasks`

Also:

- Escrow mediator suggest (`/mediators/suggest/:daoId`) requires membership
- Reputation `/leaderboard` requires authentication

---

## Disabled by PR #11 (unchanged)

Core treasury approve, withdraw without settlement, weak multisig config, multi-treasury without evidence, vault allocate without DAO check, P2P send, etc. remain disabled/guarded by PR #11.

---

## Files changed

- `server/services/governanceLeaderboardService.ts`
- `server/routes/v1/daos.ts`
- `server/routes/v1/daos/_daoId/members.ts`
- `server/routes/v1/daos/_daoId/chat.ts`
- `server/routes/v1/daos/_daoId/proposals.ts`
- `server/routes/v1/daos/_daoId/governance.ts`
- `server/routes/v1/daos/_daoId/intelligence.ts`
- `server/routes/v1/daos/_daoId/subscriptions.ts`
- `server/routes/v1/daos/_daoId/billing.ts`
- `server/routes/v1/daos/_daoId/contributions.ts`
- `server/routes/v1/daos/_daoId/abuse.ts`
- `server/routes/v1/daos/_daoId/tasks.ts`
- `server/routes/rules.ts`
- `server/routes/governance-v2.ts`
- `server/routes/escrow.ts`
- `server/routes/v1/wallets/escrow.ts`
- `server/routes/reputation.ts`
- `docs/security/ACCESS_AUDIT_PUBLIC_READS_AND_DAO_GUARDS.md`

---

## Follow-ups

1. Re-run the 239-route sweep after merge.
2. Scope `ruleEngine.deleteRule` by daoId in the service layer.
3. Decide policy on system leaderboard user IDs without auth.
4. Legacy `dao-chat.ts` / non-v1 routes — confirm mount status and retire or guard.
5. WebSockets and admin routes not covered by original sweep.
