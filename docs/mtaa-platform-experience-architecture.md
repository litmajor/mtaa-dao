# Mtaa Platform Experience Architecture

## 1. Executive summary

Mtaa is one authenticated platform with four product experiences:

- **Mtaa Home** — the user's personal command centre.
- **Okedi** — community finance and collective governance.
- **Yuki** — CEX/DEX trading and market operations.
- **Amara** — observed portfolio intelligence and forecasts.

The repository already implements a large set of capabilities. The main architectural problem is not feature absence; it is **domain ownership and navigation consistency**. Personal wallet funds, CEX holdings, DAO treasury, escrow-controlled funds, bill-split obligations, invoices, forecasts and projected investment values do not belong to the same financial scope.

The recommended platform model is:

```mermaid
flowchart TD
  Identity[Verified Identity] --> Home[Mtaa Home]
  Identity --> Wallet[Wallet & Transact]
  Identity --> Community[Okedi / DAO Workspaces]
  Identity --> Yuki[Yuki]
  Identity --> Amara[Amara]
  Identity --> Profile[Profile & Account]

  Home --> Wallet
  Home --> Attention[Attention]
  Home --> Activity[Activity]
  Home --> Community
  Home --> Yuki
  Home --> Amara

  Wallet --> Transfers[P2P & Payments]
  Wallet --> Requests[Payment Requests]
  Wallet --> Recurring[Recurring Payments]
  Wallet --> Escrow[Escrow]
  Wallet --> BillSplit[Bill Split]
  Wallet --> Deposits[Deposits / Withdrawals]
```

### Architectural principles

1. **Identity is global.**
   Auth owns the verified user. Personal profile, security and notification state are cross-environment.

2. **Environment is route intent.**
   Home is `/dashboard`. Okedi, Yuki and Amara are explicit destinations. A direct URL does not mutate the persisted environment preference.

3. **DAO context is a workspace scope.**
   It is not an identity, environment or financial aggregate. Backend authorization remains authoritative.

4. **Financial context must be explicit.**
   Every financial primitive should identify scope, currency, owner/custody, source and freshness where available.

5. **Home summarizes; it does not duplicate.**
   A Home card links to the authoritative workspace. It does not become a second Wallet, escrow engine or DAO dashboard.

6. **One navigation registry, rendered responsively.**
   Routes and capabilities remain in one registry; desktop, tablet and mobile consume the same route model.

7. **Failures, empty lists, stale data and genuine zero remain distinct.**

## 2. Complete product capability/domain inventory

### Identity and account

| Capability | Actual behavior | Canonical route | Backend/API | Status | Ownership/permission |
|---|---|---|---|---|---|
| Authentication | Session verification, login, logout, role/switch refresh | `/login`, `/register`, `/dashboard` | `/api/auth/*` | Implemented | Authenticated identity owner |
| Profile | Public profile, contact data, contributions and social summary | `/profile` | `/api/profile`, `/api/user-follows/*` | Implemented | Personal profile |
| Account settings | Profile, security, notifications, devices and preferences | `/settings` | `/api/user/preferences`, account/session routes | Implemented | Authenticated identity |
| Sessions/security | Active sessions, disconnect-all, PIN/device/session controls | `/session-settings` | `/api/sessions`, `/api/v1/wallets/sessions/*` | Implemented | Authenticated identity; sensitive operations |
| KYC | Start/track identity verification | `/kyc` | `/api/kyc/*` | Implemented | Authenticated; operation eligibility |

Source anchors:

- [App.tsx](../client/src/App.tsx):401-405
- [App.tsx](../client/src/App.tsx):573-576
- [session-settings.tsx](../client/src/pages/session-settings.tsx):21-62
- [profile.tsx](../client/src/pages/profile.tsx):38-78

### Personal money

| Capability | Actual behavior | Canonical route | Backend/API | Status | Ownership/permission |
|---|---|---|---|---|---|
| Wallet overview | Internal-ledger accounts, balances, selected account and transactions | `/wallet` | `/api/v1/wallets/balance/accounts`, `/transactions` | Implemented | Personal wallet; wallet owner |
| P2P transfer | Recipient lookup, send, history and requirements | `/wallet` P2P panel | `/api/p2p-transfers/*` | Implemented | Authenticated; PIN/available balance |
| Payment requests | Sent/received requests, cancel and mark paid | `/payment-requests` | `/api/payment-requests/*` | Implemented | Personal receivable/obligation role |
| Recurring payments | Create, pause, resume, delete schedules | `/wallet/recurring-payments` | `/api/v1/wallets/payments/recurring` | Implemented/partially persisted | Authenticated schedule owner |
| Bill Split | Create, remind, settle and cancel shared bills | `/wallet/bill-split` | `/api/v1/wallets/payments/split`, bill-split service | Implemented | Creator or participant; participant role |
| Deposits/withdrawals | Provider and rail workflows | `/wallet` and wallet tabs | `/api/v1/wallets/deposits`, `/withdrawals`, `/rails/*` | Implemented/provider-dependent | Personal custody; setup/KYC |
| Payment links | Create/cancel/share payment links | Embedded wallet modal | `/api/v1/wallets/payment-links/*` | Implemented | Authenticated creator; recipient may be external |
| Invoices | Create/send/pay/track invoices | No ordinary-user Home route; backend exists | `/api/invoices/*` | Implemented backend/no canonical UI route | Issuer/payer relation |
| Billing/subscription | DAO or platform plan management | `/subscription`, `/subscription/:daoId`; `/billing` placeholder | subscription/billing routes | Partial/gated | Authenticated; DAO role where applicable |
| Savings goals | Claimed wallet savings UI | `/wallet`/vault UI | V1 savings router is disabled | Partial/not production-ready | Not ready for Home |

Source anchors:

- [wallet.tsx](../client/src/pages/wallet.tsx):399-405
- [activity.tsx](../client/src/pages/activity.tsx):106-165
- [bill-split.tsx](../client/src/pages/bill-split.tsx):35-75
- [payment-requests.tsx](../client/src/pages/payment-requests.tsx):38-72
- [escrow.tsx](../client/src/pages/escrow.tsx):42-59
- [balance.ts](../server/routes/v1/wallets/balance.ts):70-120
- [transactions.ts](../server/routes/v1/wallets/transactions.ts):8-45
- [index.ts](../server/routes/v1/wallets/index.ts):80-99

### Escrow

Escrow is implemented through `/escrow`, `/escrow/:id` and `/escrow/accept/:inviteCode`.

Source and contract:

- [escrow.ts](../server/routes/escrow.ts):477-488
- [escrowSchema.ts](../shared/escrowSchema.ts):6-24
- [escrow.tsx](../client/src/pages/escrow.tsx):42-59

Escrow records include payer, payee, amount, currency and status. The canonical Home summary must calculate:

- Payer role.
- Payee role.
- Pending release.
- Disputed.
- Released/refunded/settled counts.

It must not report gross escrow as spendable personal funds.

### Social and attention

| Capability | Actual behavior | Canonical route | Backend/API | Status | Ownership/permission |
|---|---|---|---|---|---|
| Notifications | Socket/SSE/query-backed notification state | `/notifications` may be feature-gated | `/api/notifications`, `/api/system/sse/notifications` | Implemented/route partial | Authenticated |
| Followers/following | Follow/unfollow/discovery and profile counts | Embedded in `/profile` | `/api/user-follows/*` | Implemented/feature-flagged | Authenticated |
| Messaging | Conversations, unread and direct messages | No verified dedicated route; component exists | `/api/messages/*` callers; no mount confirmed | Partial/orphaned | Authenticated recipient |
| Reputation/achievements | Streak, points, economic identity and leaderboards | `/leaderboard`, `/reputation-dashboard`, `/achievements` | `/api/reputation/*`, `/api/achievements/*` | Implemented | Mixed public/authenticated |

### Community and Okedi

| Capability | Actual behavior | Canonical route | Backend/API | Status | Ownership/permission |
|---|---|---|---|---|---|
| DAO discovery/join/create | Directory, membership, invitation and creation flow | `/daos`, `/create-dao`, `/invite/:token` | `/api/v1/daos`, `/api/users/my-daos` | Implemented | Authenticated; backend membership |
| DAO overview/governance | Scoped DAO data, proposals, voting and activity | `/dao/:id`, `/dao/:id/governance` | `/api/v1/daos/:daoId/*` | Implemented | Current membership and operation capability |
| Treasury/members/settings | Treasury, disbursements, members and settings | `/dao/:id/treasury`, `/members`, `/settings` | `/api/v1/daos/:daoId/treasury/*` | Implemented | Backend-capability authorized |
| Community chat | DAO chat | `/dao/:id/chat` | DAO chat routes | Implemented | DAO membership/backend authorization |

DAO community assets are never personal assets. UI role labels are not authorization.

### Yuki

Yuki includes CEX accounts, portfolio, exchange markets, DEX, lending, order, risk and strategy tools.

Canonical routes:

- `/trading`
- `/exchange-markets`
- `/defi-dex`
- `/builder`
- `/strategy/:id`
- `/opportunities`

APIs include `/api/v1/yuki/*` and trading/exchange routes.

Yuki is reachable without DAO membership. CEX holdings remain linked exchange holdings, not wallet balances.

### Amara

Amara includes observed portfolio NAV, exposures, risks, yields, vaults/pools and forecast.

Canonical entry:

- `/dashboard?environment=amara`

APIs include:

- `/api/dashboard/portfolio`
- `/api/dashboard/exposures`
- `/api/dashboard/risks`
- `/api/dashboard/yields`
- `/api/dashboard/vaults-pools`
- `/api/dashboard/forecast`

Observed NAV and yields must remain visually separate from forecast output.

### Vaults and investment

Vault, staking and investment-pool features exist through `/vaults`, `/vault-dashboard`, `/staking`, `/investment-pools` and Amara.

The following are deferred or partially ready:

- Savings goals: `/api/v1/wallets/savings` handlers are disabled; no canonical persisted implementation is mounted.
- Standalone investment-pool and vault ownership depends on the current vault/DAO ownership model.
- Forecast and pool values must identify whether they are observed or projected.

### Rewards and additional services

Implemented or partially implemented routes include:

- `/tasks`
- `/rewards`
- `/my-rewards`
- `/referrals`
- `/cross-chain`
- `/nft-marketplace`
- `/morio`
- `/reputation-dashboard`
- `/leaderboard`
- `/achievements`

These are P2/P3 discovery items unless they provide an essential attention or reward obligation.

### Placeholder or gated services

The App route tree explicitly gates:

- `/developer/api-keys`
- `/developer/console`
- `/wallet/integrations`
- `/onboarding`
- `/account/security`
- `/notifications`
- `/status`
- `/charts`
- `/strategies/gallery`
- `/docs/api`
- `/billing`

These must be represented as unavailable, gated or setup-required, not available services.

Source: [App.tsx](../client/src/App.tsx):405-566

## 3. Platform information architecture

### A. Global platform navigation

The permanent top-level navigation should remain small:

```mermaid
flowchart LR
  Home[Home]
  Transact[Wallet & Transact]
  Community[Community]
  Account[Account]
  Environments[Okedi / Yuki / Amara]
  Attention[Notifications]
```

Desktop:

- Home.
- Wallet & Transact.
- Community.
- Account.
- Environment switch.
- Notifications.
- DAO selector where a community context is applicable.

Mobile:

- Home.
- Wallet.
- Activity or Transact.
- Community.
- More.

Environment entry belongs in the More/menu and environment switch control, not in the bottom nav as three permanent tabs.

The existing `GlobalNav` and `MobileNav` should preserve route authority and data; this is a recommendation for hierarchy consolidation, not an instruction to remove routes.

Source:

- [navigationRegistry.ts](../client/src/config/navigationRegistry.ts):64-120
- [GlobalNav.tsx](../client/src/components/GlobalNav.tsx):96-180
- [mobile-nav.tsx](../client/src/components/mobile-nav.tsx):52-145

### B. Mtaa Home

Mtaa Home is the personal command centre. It owns:

- A concise personal money overview.
- Recent activity.
- Upcoming obligations and receivables.
- Role-specific escrow and Bill Split attention.
- Unread notifications and selected-DAO proposals.
- Profile/connection summary.
- Community involvement.
- Environment entry.

It does not own:

- Full wallet controls.
- Payment execution forms.
- Treasury operations.
- Yuki order/strategy execution.
- Amara projections as the primary analyst workspace.
- DAO administration.

The current Mtaa Home already establishes independent queries for wallet, CEX, activity, notifications and DAO membership:

- [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx):98-165
- [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx):300-360

The architecture should preserve independent loading, partial and stale states and not replace them with one aggregate Home API.

### C. Dedicated service destinations

Recommended dedicated destinations:

| Service | Canonical route | Home relationship |
|---|---|---|
| Wallet | `/wallet` | Summary only on Home |
| Activity | `/activity` | Recent list only on Home |
| Payment Requests | `/payment-requests` | Pending sent/received summary |
| Bill Split | `/wallet/bill-split` | Personal share/outstanding summary |
| Recurring Payments | `/wallet/recurring-payments` | Next obligation summary |
| Escrow | `/escrow` | Role/status summary |
| Profile | `/profile` | Identity/social summary |
| Settings/Security | `/settings`, `/session-settings` | Account attention only |
| Community | `/daos`, `/dao/:id/*` | Membership entry |
| Yuki | `/trading` | Environment entry |
| Amara | `/dashboard?environment=amara` | Environment entry |

### D. Okedi, Yuki and Amara boundaries

- **Okedi:** community identity and selected DAO context.
- **Yuki:** market and execution context; no DAO requirement.
- **Amara:** personal observed portfolio and projected analysis; no DAO requirement.

Environment switch does not change identity, wallet ownership, notifications or security.

### E. Service discovery

Use the existing feature registry and route gates to classify services:

- **Available:** route exists and backend capability was verified.
- **Setup required:** route exists but account/integration/KYC setup is required.
- **Requires permission:** backend capability is unavailable to the current role/membership.
- **Gated:** feature flag or placeholder explicitly disables it.
- **Unavailable:** integration or route failure.

Service discovery should not claim readiness solely because a route exists.

## 4. Mtaa Home information architecture

### P0 Home sections

#### Personal Money

Purpose: answer "what personal resources do I control?"

Display:

- Personal wallet balances, each with currency.
- Linked exchange/account state separately.
- KYC/setup state only if relevant.
- Available versus locked/pending state where verified.

Do not sum unlike currencies.

Source:

- `/api/v1/wallets/balance/accounts`
- `/api/v1/yuki/portfolio`

#### Recent Activity

Purpose: show personal money movement.

Display:

- Up to five recent transactions.
- Source, direction, amount/currency, status and timestamp.

Source:

- `/api/v1/wallets/transactions`
- `/api/v1/wallets/payments/history`
- `/api/v1/wallets/self-custody-ramps/history`

Failure in one source is partial, not an empty feed.

#### Spending and Obligations

Purpose: show action-oriented personal obligations.

Display:

- Pending received payment requests.
- Bill Split shares for which the current user is a participant.
- Next recurring payment.
- Upcoming/overdue invoice only after a verified ordinary-user route exists.

Do not display gross Bill Split totals as current-user debt.

#### Attention

Purpose: pending actions and personal/community alerts.

Display:

- Unread notifications.
- Received payment requests.
- Escrow role-specific pending states.
- User-owned Bill Split unpaid attention.
- Active proposals in an explicitly authorized selected DAO.
- Trading alerts.

#### Community

Purpose: make community belonging explicit.

Display:

- Zero memberships: discovery/create.
- One membership: community identity and enter action.
- Multiple memberships: concise list and explicit selector.
- No treasury or governance figures unless scoped and authorized.

#### Profile and Connections

Purpose: personal identity and social context.

Display:

- Profile summary.
- Follower/following counts.
- Security/account attention.
- Reputation count only if already sourced.

Dedicated destinations remain `/profile`, `/settings` and `/session-settings`.

#### Environment Entry

Purpose: explicit movement into Okedi, Yuki or Amara.

No automatic environment switch. No DAO requirement.

### P1 Home sections

#### Escrow

Display role-specific counts and statuses:

- Payer funding or awaiting release.
- Payee awaiting release or receiving.
- Disputed.
- Active counts.

Do not show gross escrow amount as available personal cash.

#### Savings and Investment

Only show verified:

- Locked savings.
- Vault or pool values.
- Unavailable/stale state.

The current V1 savings route is not ready for this summary.

## 5. Home versus dedicated workspace mapping

| Capability | Home | Dedicated workspace |
|---|---|---|
| Wallet balance | Currency-separated summary | `/wallet` |
| Recent activity | Latest 5 | `/activity` |
| Payment request | Sent/received pending counts | `/payment-requests` |
| Bill Split | Current-user share/outstanding | `/wallet/bill-split` |
| Recurring payment | Next obligation | `/wallet/recurring-payments` |
| Escrow | Role/status attention | `/escrow`, `/escrow/:id` |
| Invoice | Only after verified route exists | Backend invoice API; no ordinary route confirmed |
| Community | Membership summary | `/daos`, `/dao/:id/*` |
| Profile/social | Compact identity/count summary | `/profile` |
| Yuki | Linked account/entry state | `/trading` |
| Amara | Observed/forecast entry state | `/dashboard?environment=amara` |
| Settings/security | Attention state | `/settings`, `/session-settings` |

## 6. Cross-feature journeys

### Discover person → follow → profile

Verified route:

```mermaid
sequenceDiagram
  participant U as User
  participant P as Profile
  participant UF as User Follows API
  U->>P: Open /profile
  P->>UF: GET discover members
  U->>UF: POST /follow/:userId
  UF-->>P: Follow confirmed
  U->>P: Open followed person's profile
```

Risk: `/profile` route and follow API exist; a dedicated person profile deep link is not fully confirmed.

### Payment request → settlement → activity

Verified:

- Create/request route `/payment-requests`.
- Backend `/api/payment-requests`.
- Mark paid and wallet transaction APIs.
- `/activity` consumes wallet and other sources.

Missing:

- A reliable recipient UI and payment execution link for every request.
- A confirmed received-request query that excludes expired requests correctly.
- A normalized source/settlement status in the activity contract.

### Bill Split → contributions → settle

Verified route and backend:

- `/wallet/bill-split`
- `/api/v1/wallets/payments/split`

Missing:

- Home user-specific outstanding share must use participant records, not global bill totals.
- Participant settlement and on-chain verification are not the same state.

### Escrow → fund → release/dispute → activity

Verified:

- `/escrow`
- `/escrow/:id`
- `/escrow/accept/:inviteCode`
- `/api/escrow/my-escrows`

Missing:

- A canonical role/status summary API.
- A normalized event for payer/payee/mediator attention.

### Recurring payment → schedule → execution

Verified route and backend:

- `/wallet/recurring-payments`
- `/api/v1/wallets/payments/recurring`

Missing:

- Client-side error state must not silently become empty.
- Next-execution and execution-history data must be explicit.

### Join DAO → contribute → vote → treasury

Verified routes and backend:

- `/daos`
- `/dao/:id`
- `/dao/:id/governance`
- `/dao/:id/treasury`

Dependencies:

- Membership validation.
- Operation-specific backend capability.
- DAO-scoped cache/query keys.
- No personal balance merge.

### Connect exchange → trade → Yuki holdings

Verified:

- `/exchange-markets`
- `/trading`
- `/api/v1/yuki/portfolio`

Dependencies:

- Exchange credential setup.
- Partial sync handling.
- CEX holdings remain separate from wallet and DAO treasury.

### Investment thesis → Amara forecast

Verified:

- `/dashboard?environment=amara`
- `/api/dashboard/portfolio`
- `/api/dashboard/forecast`

Dependencies:

- Observed NAV and forecast never merge.
- Assumptions and as-of data remain visible.

## 7. Desktop, tablet and mobile navigation

### Desktop

- Persistent Home, Wallet & Transact, Community and Account.
- Environment switch in the global header.
- Notifications and DAO selector.
- Workspace-specific secondary navigation inside Okedi/Yuki/Amara.

### Tablet

- One navigation system only.
- Compact primary labels.
- Environment switch in a single menu/control.
- DAO selector remains visible only when applicable.

The current source already uses `md:hidden` and `hidden md:block` for the two top-level nav implementations, so duplicate headers are not expected. The remaining risk is header compression and should be verified visually.

### Mobile

- Top: DAO context and high-priority account/notifications controls.
- Bottom: Home, Wallet, Activity, Community, More.
- More: environment switch and remaining services.
- Bottom navigation must not obscure forms or confirmations.
- More menu must prove Escape close, focus trap and trigger-focus restoration.

### Always return Home

Keep `/dashboard` as the permanent Home link in desktop/mobile/logo/global navigation.

## 8. P0–P3 prioritization

| Priority | Capability/workstream | Rationale |
|---|---|---|
| P0 | Wallet/account overview | Direct personal financial ownership |
| P0 | Recent activity | High-frequency and existing endpoint |
| P0 | Attention/notifications | Pending actions and obligations |
| P0 | Community membership entry | Existing zero/one/multiple model |
| P0 | Environment entry | Core platform architecture |
| P0 | Personal versus community financial distinction | Financial correctness blocker |
| P1 | Payment requests | Real sent/received obligation model |
| P1 | Bill Split participant summary | Real capability, but role semantics need normalization |
| P1 | Escrow role summary | High financial/permission risk; use role/status not gross balances |
| P1 | Recurring-payment next obligation | Real scheduled obligation |
| P1 | Profile/account/security summary | Identity and setup state |
| P1 | Yuki linked-account entry | Existing capability; no DAO requirement |
| P1 | Amara observed/projection entry | Existing capability; must separate actuals |
| P2 | Vault/pool overview | Existing but ownership and valuation must be verified |
| P2 | Followers/reputation/achievements | Social context and engagement |
| P2 | Cross-chain/rewards/tasks | Secondary integration |
| P2 | Invoice list | Backend exists but canonical UI/API connection is incomplete |
| P3 | Savings goals | Canonical savings router is disabled |
| P3 | Messaging | Component exists but route mount is unresolved |
| P3 | Standalone billing portal | Placeholder |
| P3 | Developer/system pages | Gated or placeholder |
| P3 | NFT and success-story surfaces | Not core financial command-center responsibilities |

## 9. Backend/API dependencies and contract gaps

### Existing endpoints sufficient for an initial Home composition

- `/api/v1/wallets/balance/accounts`
- `/api/v1/wallets/transactions`
- `/api/v1/wallets/payments/history`
- `/api/v1/wallets/self-custody-ramps/history`
- `/api/payment-requests`
- `/api/payment-requests/stats/summary`
- `/api/notifications`
- `/api/users/my-daos`
- `/api/profile`
- `/api/v1/yuki/portfolio`
- `/api/v1/yuki/alerts`

Do not add an aggregate Home endpoint unless composition of these endpoints proves insufficient.

### Backend work likely required

1. **Bill Split participant summary**
   - Current-user share.
   - Paid/unpaid.
   - Outstanding/expected receive.
   - Currency.

2. **Escrow role summary**
   - Payer, payee, mediator.
   - Status grouped by active/pending/disputed/released.
   - Currency.

3. **Payment request received semantics**
   - Current received query appears to filter by `expiresAt <= now`, likely excluding active received requests.
   - Add or correct expected active/pending/expired query semantics.

4. **Recurring payment failures**
   - Preserve error state instead of converting to empty.

5. **Invoices**
   - Ordinary-user list route and role-aware receivable/payable summary.

6. **Messaging mount**
   - Add or confirm `/api/messages/*` mount and UI route if messaging is to be global navigation.

7. **Savings**
   - Real persistence and wallet ownership before exposing goals.

No proposed change requires a new backend contract for the initial Home shell; these are existing capability contracts that need normalization or correction.

## 10. Security, ownership and authorization risks

1. **Frontend membership is not authorization.**
   All DAO reads and operations require backend checks.

2. **Identity cache leakage.**
   Personal and DAO queries must remain identity/DAO scoped.

3. **Escrow is not a personal balance.**
   Gross escrow must remain controlled/pending.

4. **Bill Split is role-specific.**
   Shared totals must not become current-user debt.

5. **Payment requests are obligations, not settled money.**

6. **Linked exchange values are not wallet money.**

7. **Forecast values are not actual assets.**

8. **Savings placeholders must not be presented as real accounts.**

9. **Feature-gated routes must not imply availability.**

10. **Admin navigation is capability-specific.**
   Do not expose admin routes from generic account settings or platform navigation.

## 11. Existing implementation to preserve

Preserve:

- `/dashboard` as Home.
- `/trading` as Yuki.
- `/dashboard?environment=okedi|amara` as explicit environment conventions.
- Existing legacy Yuki redirects.
- The current shared navigation registry.
- The current DAO and identity context architecture.
- Existing wallet, escrow, payment, Bill Split and activity pages.
- Existing feature gates and route compatibility.
- Phase 6 semantic tokens and financial primitives.

Do not redesign existing pages simply to make Home appear comprehensive.

## 12. Proposed implementation sequence

1. Add role-aware Money/Status/Context primitives only if not already complete.
2. Normalize wallet and activity API state.
3. Implement the Mtaa Home personal money and activity overview.
4. Add notification and payment-request attention.
5. Add role-aware Bill Split and escrow summaries.
6. Add recurring-payment next-obligation card.
7. Add profile/security/social summary.
8. Add community membership and environment-entry cards.
9. Add optional vault/pool/reward/reputation links.
10. Connect service discovery to verified feature state.
11. Visual and responsive verification.

## 13. Explicit unresolved product decisions

1. Should payment request amounts be visibly netted against wallet balance or only shown as obligations/receivables?
2. How should Bill Split distinguish `owed`, `owing to me`, `participant share` and `unrelated bill total`?
3. What escrow fields determine payer/payee/mediator attention and expected release?
4. Should invoice create/send/pay remain in a dedicated service route or be absorbed into Wallet & Transact?
5. Should savings become a P0 wallet capability after persistence is implemented?
6. Should messaging be restored as a dedicated route or remain a contextual social feature?
7. What mobile bottom-nav order best serves Home, Wallet, Activity, Community and More?
8. Should `/billing` remain subscription-only or become a genuine invoice/payment-method service?
9. Is Amara a permanent environment route or an embedded workspace under `/dashboard`?
10. Should external/third-party services appear in discovery only or in permanent finance navigation?

## 14. Major disagreements with the existing audit

The Home capability audit and this platform architecture agree on the core P0 areas. The platform architecture tightens several areas:

- Savings is not ready for Home until persistence replaces placeholder responses.
- Messaging is not ready until its route mount is verified.
- Billing/invoices should not be presented as a unified or available ordinary-user service based on backend routers alone.
- Yuki and Amara remain environment workspaces, not Home cards that duplicate execution/analysis.
- The existing mobile bottom navigation should not be expanded to include every service.
- Bill Split and escrow need role-aware summaries rather than generic financial totals.
- A new aggregate Home API is not proposed as the first implementation step.

## 15. Source verification and read-only boundary

Important source anchors:

- [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx):98-165
- [PersonalizedDashboard.tsx](../client/src/components/dashboard/PersonalizedDashboard.tsx):13-20
- [App.tsx](../client/src/App.tsx):391-405
- [App.tsx](../client/src/App.tsx):573-630
- [App.tsx](../client/src/App.tsx):717-720
- [navigationRegistry.ts](../client/src/config/navigationRegistry.ts):64-120
- [GlobalNav.tsx](../client/src/components/GlobalNav.tsx):96-180
- [mobile-nav.tsx](../client/src/components/mobile-nav.tsx):52-145
- [bill-split.ts](../server/routes/bill-split.ts):1-220
- [payment-requests.ts](../server/routes/payment-requests.ts):1-220
- [escrow.ts](../server/routes/escrow.ts):477-488
- [escrowSchema.ts](../shared/escrowSchema.ts):6-24
- [profile.ts](../server/routes/profile.ts):34-124
- [balance.ts](../server/routes/v1/wallets/balance.ts):70-120
- [transactions.ts](../server/routes/v1/wallets/transactions.ts):8-45
- [savings.ts](../server/routes/v1/wallets/savings.ts):29-105
- [index.ts](../server/routes/v1/wallets/index.ts):80-99

No application source code, API contracts, database schema, route definitions, feature gates or UI components were modified.
