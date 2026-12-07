# Access audit remaining fixes (complete)

**Date:** 2026-12-07  
**Branch:** `fix/access-audit-complete-remaining`  
**Context:** PR #12/#13 only partially landed. Parent `_daoId` router already requires membership for all `/api/v1/daos/:daoId/*`.

## Still open on main → fixed here

| Item | Fix |
|------|-----|
| Leaderboard emails | Removed `userEmail` from `governanceLeaderboardService` |
| Members list emails | Redact email unless admin/elder/owner/creator |
| `GET /api/v1/daos/:daoId` | Private DAOs: public field list for non-members; `inviteCode` admin-only |
| Rules CRUD | Membership on read; admin/elder on write/delete |
| governance/v2 treasury & related | Membership / admin-elder role checks |
| Escrow mediator suggest | `requireDAOMembership` |
| Reputation leaderboard | Requires `isAuthenticated` |

## Already on main (not re-done)

- `_daoId/index.ts`: `requireDAOMembership` on all nested v1 DAO routes
- abuse + governance sub-routers explicit membership
