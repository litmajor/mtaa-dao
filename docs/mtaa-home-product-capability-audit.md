# Mtaa Home Product Capability Audit

## 1. Executive summary

Mtaa already has a broad set of user-facing capabilities, but they are distributed across the wallet, activity, profile, community, trading and investment surfaces. Mtaa Home should be a concise command centre that summarizes personal money, obligations, attention and connections, with links to dedicated workspaces rather than recreating them.

The repository has clear implemented foundations for:

- Personal wallet accounts and wallet transactions.
- P2P wallet transfers.
- Payment requests and recurring payments.
- Bill split records and bill settlement actions.
- Escrow creation, release and disputes.
- DAO membership, governance, proposals, treasury and community chat.
- Trading, exchange accounts, portfolio, DEX, lending and strategy workflows.
- Amara portfolio, exposures, risks, yields and forecasts.
- Profile, followers/following, notifications, reputation and account security.

Several areas that appear in Home concepts are not yet reliable:

- Savings UI exists, but the canonical V1 savings router is disabled and its standalone handlers return fabricated-like placeholders.
- Bill Split has a real backend and page, but its Home summary must calculate personal owed/paid/active roles without assuming all active bills are user obligations.
- Escrow is a real workflow, but Home cannot safely report funds as personal or owed until it can distinguish payer, payee and escrow status.
- Messaging UI exists, but no authenticated `/api/messages/*` mount was found in the server registration search.
- The standalone billing page is a placeholder; invoices exist on the backend and V1 routes, but no ordinary-user invoice route/page is established in the shared navigation.
- Messaging and some savings surfaces are partial or orphaned rather than core Home destinations.

This audit does not treat database fields or routed placeholder pages as evidence that a capability is complete.

## 2. Repository-wide feature inventory

| Feature | What the user can do | Route/page/source | API evidence | Status | Scope/permission | Financial semantics |
|---|---|---|---|---|---|---|
| Personal wallet overview | View wallet, balances, accounts, selected account, transactions and quick actions | `/wallet`; [wallet.tsx](../client/src/pages/wallet.tsx); [WalletDashboard](../client/src/pages/wallet.tsx) | `/api/v1/wallets/*` including balance, transactions, sessions | Implemented | Authenticated user; wallet ownership | Personal/custodial or internal-ledger funds |
| Deposits and ramps | Deposit or withdraw through self-custody ramps, payment rails and wallets | `/wallet`, `/wallet/dashboard`, wallet tabs | `/api/v1/wallets/deposits`, `/withdrawals`, `/self-custody-ramps/*` | Implemented with provider/route caveats | Authenticated; provider/KYC/setup | User-owned funds; pending versus settled must remain distinct |
| P2P transfer | Find a recipient, enter amount/currency, send and review history | `/wallet` P2P panel | `/api/p2p-transfers/requirements`, `/recipients`, `/send`, `/history` | Implemented | Authenticated; PIN and wallet requirements | Personal funds moving peer-to-peer |
| Payment requests | Send, receive, copy, cancel and mark payment requests | `/payment-requests`; [payment-requests.tsx](../client/src/pages/payment-requests.tsx) | `/api/payment-requests`, `/api/payment-requests/stats/summary` | Implemented | Authenticated | Sent: expected inflow/outflow role; received: obligation |
| Recurring payments | Create, pause, resume and delete recurring transactions | `/wallet/recurring-payments` and wallet recurring tab | `/api/v1/wallets/payments/recurring` | Implemented/partially persisted | Authenticated; owner | Personal obligation or scheduled personal outflow |
| Bill Split | Create shared bills, remind participants, record payments, settle and cancel | `/wallet/bill-split`; [bill-split.tsx](../client/src/pages/bill-split.tsx) | `/api/v1/wallets/payments/split`, `/api/wallet/bill-split/*` | Implemented | Authenticated; creator or participant | Peer/shared obligation; not all amount is owed by or owned by creator |
| Escrow | Create escrow, accept invite, release/dispute, review escrow activity | `/escrow`, `/escrow/:id`, `/escrow/accept/:inviteCode`; [escrow.tsx](../client/src/pages/escrow.tsx) | `/api/escrow/*` | Implemented | Authenticated except public accept; KYC for creation; payer/payee/mediator role | Third-party/escrow-controlled pending funds |
| Escrow analytics | View escrow metrics and detailed escrow activity | `/escrow-analytics` | `/api/escrow/analytics` or escrow route data; verify per page | Partial | Authenticated | Informational; no automatic personal balance |
| Savings goals | Create locked savings and goals through wallet UI | Embedded in personal vault/wallet surfaces | [SavingsAccountManager](../client/src/components/wallet/SavingsAccountManager.tsx); `/api/v1/wallets/savings` exists but is disabled | Partial/not production-ready | Authenticated/wallet owner | User-owned but locked or goal-directed funds |
| Vaults and staking | View/create vaults, deposit/withdraw, staking and locked savings | `/vaults`, `/vault/:id`, `/vault-dashboard`, `/my-vaults`, `/staking` | `/api/v1/wallets/vaults`, staking and vault routes | Implemented/partially gated | Authenticated; vault ownership/permission | Personal or DAO custody depending vault owner |
| Investment pools | Discover, enter and inspect investment pools | `/investment-pools`, `/investment-pools/discover`, `/investment-pools/:id` | `/api/investment-pools`, V1 DAO investment-pool routes | Implemented | Authenticated; pool-specific eligibility | Shared pool assets or obligations, not personal wallet cash |
| Cross-chain bridge/swap | Bridge or swap assets across supported networks | `/cross-chain`, `/cross-chain/bridge`, `/cross-chain/swap` | `/api/v1/cross-chain/*` | Implemented | Authenticated; network/provider setup | Personal trading/transfer assets |
| NFT marketplace | Browse or transact marketplace NFTs | `/nft-marketplace` | `/api/nft-marketplace` | Implemented/partial | Authenticated | User-owned digital assets |
| Profile | Manage public profile and contribution information | `/profile` | `/api/profile`, `/api/user-follows/*` | Implemented | Authenticated | Informational; no balance ownership change |
| Account settings | Profile, security, devices, sessions and preferences | `/settings`, `/session-settings`, `/account/security` | `/api/v1/wallets/sessions/*`, `/api/user/preferences`, account routes | Implemented; standalone security route gated | Authenticated | Account/security state, not financial funds |
| Notifications | Receive and review platform notifications | `/notifications` may be feature-gated; notification center component exists | `/api/notifications`, notification SSE/socket | Implemented, presentation route partially gated | Authenticated | Informational/pending attention |
| Messaging | Direct user conversations and unread messages | No verified dedicated route | [MessagingPanel](../client/src/components/MessagingPanel.tsx); `/api/messages/*` | Partial/orphaned | Authenticated; recipient | Informational |
| Followers/following/discovery | Follow users, inspect followers/following and discover members | Embedded in `/profile`; follow APIs exist | `/api/user-follows/*` | Implemented/feature-flagged | Authenticated; follow feature flag | Informational/social |
| Reputation/achievements | Check reputation, streak, leaderboard, achievements and economic identity | `/reputation-dashboard`, `/leaderboard`, `/achievements` | `/api/reputation/*`, `/api/achievements/*` | Implemented | Mostly authenticated; leaderboard public in route | Informational/reward eligibility; not direct wallet value |
| KYC | Start or complete identity verification | `/kyc` | `/api/kyc/*` | Implemented | Authenticated | Requirement/access state |
| DAO discovery and creation | Discover DAOs, join, create and manage communities | `/daos`, `/create-dao`, `/dao/:id/*` | `/api/v1/daos`, `/api/users/my-daos`, DAO child routes | Implemented | Membership/role/DAO permission | Community/DAO-owned funds and governance |
| DAO treasury/governance | View treasury, proposals, voting, members, settings and chat | `/dao/:id/treasury`, `/governance`, `/members`, `/settings`, `/chat` | DAO treasury/governance/members/chat/v1 routes | Implemented with backend authorization | Authenticated DAO membership and role/capability | Community-owned, separate from personal funds |
| Yuki trading | Trade CEX/DEX, markets, lending, strategies and risk | `/trading`, `/exchange-markets`, `/defi-dex`, `/builder`, `/strategy/:id` | `/api/v1/yuki/*` and trading routes | Implemented | No DAO required; exchange setup and permissions where applicable | Linked exchange and personal DeFi assets |
| Amara | Review holdings, exposures, risks, yields, forecasts and pools | `/dashboard?environment=amara` | `/api/dashboard/portfolio`, `/exposures`, `/risks`, `/yields`, `/vaults-pools`, `/forecast` | Implemented | No DAO required; authenticated | Observed personal assets plus explicitly projected values |
| Morio | AI assistance and Morio workspace | `/morio`, `/morio-hub` | `/api/morio/*` | Implemented/partial | Authenticated | Informational/assistant |
| Tasks/bounties/rewards | Complete tasks and inspect rewards | `/tasks`, `/rewards`, `/my-rewards`, `/referrals` | task/reward/referral routes | Implemented/partial | Authenticated; feature-specific eligibility | Personal eligibility/reward state, not guaranteed cash |
| NFT and success stories | Marketplace and community success content | `/nft-marketplace`, `/success-stories/submit` | NFT/success-story routes | Implemented/partial | Authenticated where applicable | Mixed asset/content, mostly not cash summary |
| Invoices | Create, send, pay and track invoices | `/api/invoices/*` backend; no dedicated ordinary-user route found | [invoices.ts](../server/routes/invoices.ts) | Implemented backend/no confirmed Home entry | Authenticated; issuer/payer relation | Receivable or payable, not personal wallet balance |
| Billing/subscription portal | Manage invoices/subscription/payment methods | `/billing` exists but is a placeholder; `/subscription` is implemented | subscription and DAO billing routes | Partial/gated | Authenticated; DAO role for DAO billing | Obligations and plan entitlements |
| Developer/system placeholders | API keys, console, API docs, system status | Feature-gated routes | Feature gates and placeholder pages | Placeholder/not ready | Developer/admin or feature gated | No financial data |

## 3. Implementation/readiness status

### Implemented and suitable for Home integration

- Wallet accounts, P2P, transactions, payment requests, recurring payments, bill split and escrow.
- Notifications, profile, followers/following and basic reputation.
- DAO memberships and direct DAO entry.
- Yuki and Amara environment entry.
- Vault/investment-pool links where routes and APIs are confirmed.

### Implemented but require cautious summarization

- Savings: database/vault capabilities may exist, but the canonical `/api/v1/wallets/savings` router is disabled.
- Escrow: payer/payee/status are essential to ownership; never summarize gross escrow as available personal balance.
- Bill Split: only participant role and paid state establish whether an amount is owed or receivable.
- Recurring payments: the UI can misclassify API failure as an empty list; Home must distinguish failure.
- Invoices: backend exists, but no dedicated ordinary-user route and no confirmed summary API.
- Messaging: component exists, but route mount and dedicated entry remain unresolved.

### Placeholder or not ready

- Billing standalone page.
- Developer API keys/console/docs.
- Guided onboarding, system status and charts hub.
- Standalone notifications center.
- Standalone account security route.
- Strategy gallery.
- Savings router identified in source comments as fabricated.

## 4. Routes and primary source files

Primary sources:

- [App.tsx](../client/src/App.tsx): protected route tree and legacy redirects.
- [navigationRegistry.ts](../client/src/config/navigationRegistry.ts): platform and mobile navigation registry.
- [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx): current Home sections.
- [wallet.tsx](../client/src/pages/wallet.tsx): wallet command centre.
- [activity.tsx](../client/src/pages/activity.tsx): unified personal activity.
- [bill-split.tsx](../client/src/pages/bill-split.tsx): bill split workspace.
- [payment-requests.tsx](../client/src/pages/payment-requests.tsx): payment request workspace.
- [escrow.tsx](../client/src/pages/escrow.tsx): escrow workspace.
- [profile.tsx](../client/src/pages/profile.tsx): profile/social/contribution summary.
- [SettingsPage.tsx](../client/src/pages/SettingsPage.tsx): consolidated account settings.
- [session-settings.tsx](../client/src/pages/session-settings.tsx): security and sessions.
- [OkediDashboard.tsx](../client/src/components/dashboard/OkediDashboard.tsx): community workspace.
- [YukiDashboard.tsx](../client/src/components/trading/YukiDashboard.tsx): trading workspace.
- [AmaraDashboard.tsx](../client/src/components/dashboard/AmaraDashboard.tsx): investment workspace.
- [payments.ts](../server/routes/v1/wallets/payments.ts): canonical wallet payment operations.
- [bill-split.ts](../server/routes/bill-split.ts): bill split API.
- [payment-requests.ts](../server/routes/payment-requests.ts): payment request API.
- [escrow.ts](../server/routes/escrow.ts): escrow API.
- [invoices.ts](../server/routes/invoices.ts): invoice API.
- [recurring-payments.ts](../server/routes/recurring-payments.ts): recurring-payment API.
- [reputation.ts](../server/routes/reputation.ts): reputation, achievements and economic identity.
- [user-follows.ts](../server/routes/user-follows.ts): follows/discovery.

## 5. Financial ownership and permission analysis

### Personal wallet

The authenticated user owns/controls the wallet account or internal-ledger wallet. Amounts are actual when sourced from a successful account or transaction response. Missing/null values are unavailable, not zero. Personal wallets must never include DAO treasury or linked exchange holdings.

### P2P and payment requests

P2P transfer is personal-to-personal. A transfer can be sent or received. A payment request is not actual cash:

- Sent request: another party owes or was asked to send the amount.
- Received request: the current user may owe the amount.
- Paid: evidence of settlement, subject to transaction verification.
- Pending/expired/cancelled are obligations or request states, not balances.

### Bill Split

Bill Split is peer-shared, not personal debt by default. The creator and participant roles differ. The Home view must identify:

- Bills the user created.
- Bills where the user is a participant.
- User share.
- Amount paid.
- Amount outstanding for the user's own role.
- Shared bill total.

The page currently calculates `totalOwed = totalAmount - paid` globally; that is not necessarily the user's obligation. This is a P0 caution for Home.

### Escrow

Escrow funds are controlled by the escrow state and escrow party, not necessarily by the payer or beneficiary as a spendable personal balance. Home must distinguish:

- Payer: funds may be awaiting release or dispute.
- Payee: funds are receivable or released.
- Mediator: case attention only.
- Active escrow count.
- Pending release or disputed cases.
- Released/settled counts.

No summary endpoint was confirmed. The full escrow list should be queried and grouped client-side only after successful response and explicit party status.

### Invoices

Invoices are contractual receivables or payables:

- Issuer: expected inflow.
- Recipient: amount due.
- Draft/sent/paid/overdue/failed are workflow states.
- Invoice amount is not a wallet balance.

There is no ordinary-user route or confirmed summary API in the shared navigation.

### Recurring payments

Recurring payments are future personal obligations or scheduled outflows. Scheduled amount is not a current balance and is not necessarily a pending transfer until execution. Currency and next-payment date are required for a truthful card.

### Savings

Locked savings and goals represent personal or vault-owned commitments. The canonical savings router is disabled. Home must not infer existing savings until a live vault/savings API returns them.

### DAO funds

DAO treasury, vault, escrow and governance assets are community-owned. Only backend-authorized members should see community summaries. Client membership is not authorization.

### Yuki

CEX balances are linked-account holdings. DEX and vault holdings may be personal but remain scoped to the protocol/wallet. CEX NAV is not a personal wallet ledger total.

### Amara

Observed NAV and yields are actual values only if sourced from successful portfolio endpoints. Forecast, horizon, stress and projected NAV are estimates and must remain separate.

## 6. Proposed Mtaa Home information architecture

### P0 sections

#### 1. My Money

Purpose: answer “What personal financial resources do I control or have access to?”

Connect:

- Personal wallet accounts.
- KYC/setup state.
- P2P recent balance/account state.
- Linked exchange holdings.
- Staking or locked assets only if live APIs prove them.

Home should show:

- Separate wallet-currency balances.
- Separate linked CEX NAV.
- KYC/setup state.
- No fabricated aggregate if currencies differ.
- Links to `/wallet` and Yuki.

Do not merge wallet, CEX, DAO treasury or escrow.

#### 2. Spending, Bills and Obligations

Purpose: answer “What personal or peer obligations need action?”

Connect:

- Received payment requests.
- Bill Split participant shares.
- Recurring payments.
- Unpaid invoices for the current user, if the API is confirmed.
- Expiring or pending obligations.

Home should show:

- Count of pending received payment requests.
- User-specific Bill Split outstanding share.
- Next recurring payment.
- Upcoming invoice due date only if backend/list UI exists.
- A link to `/payment-requests`, `/wallet/bill-split`, `/wallet/recurring-payments` and invoices if a route is added.

Do not show gross bill totals as personal owed amounts.

#### 3. Activity

Purpose: summarize recent personal money movement.

Connect:

- `/api/v1/wallets/transactions`.
- Ramps.
- Payment history.
- P2P transfer history.
- Escrow and invoice events if unified by a verified API.

Home should show:

- Up to five recent personal transactions.
- Source, direction, amount/currency, status and timestamp.
- A link to `/activity`.

Home must keep failed sources partial and distinguish empty activity from failed history.

#### 4. Attention

Purpose: pending actions and personal/community alerts.

Connect:

- Unread notifications.
- Received payment requests.
- Escrow role-specific pending states.
- Bill Split unpaid/settlement attention.
- Active proposals in the selected authorized DAO.
- Trading alerts.

Home should show only actions for which the backend user relationship can be proven.

No unread count should be fabricated from a failed notification endpoint.

#### 5. Community Involvement

Purpose: connect one/multiple memberships to Okedi.

Connect:

- `/api/users/my-daos`.
- Selected DAO context.
- Active proposal or DAO action state if separately verified.

Home should show:

- Zero memberships discovery/create.
- One community concise entry.
- Multiple communities explicit list/selector.
- No treasury or governance figures unless explicitly scoped and authorized.

#### 6. Profile and Connections

Purpose: personal identity and social context.

Connect:

- `/api/profile`.
- Followers/following.
- Reputation/achievements.
- Account settings and security.

Home should show:

- Profile summary, KYC state and reputation count if already loaded.
- Notification or session attention.
- Followers/following only as lightweight social counts.
- Links to `/profile`, `/settings`, `/session-settings`.

#### 7. Environment Entry

Purpose: explicit entry to Okedi, Yuki and Amara.

Already present in MtaaHome and should remain concise.

### P1 section

#### Escrow Overview

Use an Home card rather than mixing escrow in My Money:

- Active as payer.
- Active as payee.
- Awaiting release.
- Disputed.
- Link to `/escrow`.

Requires the existing escrow list to return party/status fields. It should not show gross funds as personal cash.

### P1/P2 area

#### Payment and Bill Actions

Quick actions:

- Send money.
- Request money.
- Split a bill.
- Create escrow.
- Deposit/withdraw.

Dedicated pages remain the source of workflows. Home should not duplicate the full forms.

## 7. Home overview versus dedicated workspace mapping

| Capability | Home overview | Home quick action | Dedicated page/workspace |
|---|---|---|---|
| Wallet account | Currency balances and setup state | Send/receive/deposit | `/wallet` |
| Activity | Recent 5 records | View all | `/activity` |
| Payment request | Sent/received pending counts | Request or pay | `/payment-requests` |
| Bill Split | Personal share/paid/outstanding | Create or settle | `/wallet/bill-split` |
| Recurring payment | Next one/two obligations | Create or manage | `/wallet/recurring-payments` |
| Escrow | Role, active, pending release/dispute counts | Create escrow | `/escrow`, `/escrow/:id` |
| Invoice | Sent/received due count if API exists | Create or pay only where verified | Backend route; no normal route currently |
| Savings | Only verified personal/vault savings | Create only if live API exists | Vault/savings workspace after route verification |
| DAO membership | Current memberships and selected community | Browse/select/open | `/daos`, `/dao/:id/*` |
| Notifications | Unread count/items | Open | `/notifications` or settings fallback |
| Profile/social | Profile, follower counts, security attention | Edit/profile/follow | `/profile`, `/settings`, `/session-settings` |
| Yuki | Connected account state and explicit entry | Open Yuki | `/trading` |
| Amara | Observed NAV and forecast entry | Open Amara | `/dashboard?environment=amara` |
| Rewards/tasks | Personal eligibility/reward attention only | View rewards/tasks | `/tasks`, `/rewards`, `/my-rewards` |

## 8. API and data dependencies

P0 Home dependencies:

- `/api/v1/wallets/balance/accounts`
- `/api/v1/wallets/transactions`
- `/api/v1/wallets/payments/history`
- `/api/v1/wallets/payments/recurring`
- `/api/v1/wallets/payments/split`
- `/api/payment-requests`
- `/api/payment-requests/stats/summary`
- `/api/escrow/my-escrows`
- `/api/notifications`
- `/api/users/my-daos`
- `/api/profile`
- `/api/user-follows/:userId/followers`
- `/api/user-follows/:userId/following`
- `/api/v1/yuki/portfolio`
- `/api/v1/yuki/alerts`
- `/api/dashboard/portfolio`

Do not add an aggregate Home endpoint until these contracts are insufficient.

## 9. Missing capabilities and integration gaps

1. No verified aggregate billing/invoice page in the ordinary-user route tree.
2. Savings V1 router is disabled; standalone UI calls no live verified route.
3. Messaging component exists, but no server route mount was confirmed.
4. Bill Split page calculates a platform/global total owed amount that may not be the current user's owed amount.
5. Escrow list data may contain currency/status/party fields, but Home has no role-specific summary contract.
6. Recurring payment UI catches failures and converts them to an empty list.
7. Profile contribution totals aggregate amount without a guaranteed currency, so they must not be presented with an assumed denomination.
8. Payment request received-query implementation needs verification for expired versus pending semantics.
9. Some routes are feature-gated placeholders and must not appear as available services.
10. Duplicate payment and bill-split implementations exist under legacy and V1 paths; canonical ownership should be verified before Home links.

## 10. Prioritization

| Priority | Feature/area | Rationale |
|---|---|---|
| P0 | Personal wallet overview | Direct personal financial ownership and existing API |
| P0 | Recent activity | High value, existing endpoint and partial/error states |
| P0 | Attention | Notifications and accepted obligations need one clear view |
| P0 | Community involvement | Existing membership context and no-DAO behavior |
| P0 | Environment entry | Existing Home requirement and verified routes |
| P1 | Payment requests | Real sent/received and obligation semantics |
| P1 | Bill Split participant share | Real workflow, but personal owed amount is not yet normalized |
| P1 | Recurring payments | Clear future obligation and existing route |
| P1 | Escrow overview | Real funds held by escrow, but role/status summary is missing |
| P1 | Profile/account/security summary | Useful personal control and account attention |
| P1 | Linked exchange summary | Existing Yuki portfolio; must stay separate from wallet |
| P2 | Vault and investment pool summary | Existing, but scope and aggregate semantics require care |
| P2 | Reputation/achievements | Informational and not a financial balance |
| P2 | Followers/following | Social context, but not core financial command center |
| P2 | Cross-chain/invoices/rewards | Useful secondary entry, not P0 summary |
| P3 | Savings UI | Backend implementation is incomplete/disabled |
| P3 | Messaging | Component exists but route mount is unresolved |
| P3 | Standalone billing portal | Placeholder |
| P3 | Developer/system pages | Placeholder or admin/developer-specific |
| P3 | NFT marketplace | Not a core personal command-center priority |

## 11. Recommended implementation sequence

1. Stabilize Home personal wallet and activity cards using verified existing APIs.
2. Add attention sources for notifications, payment requests and selected-DAO proposals.
3. Add role-aware bill split participant summary.
4. Add role-aware escrow summary using one verified escrow list contract.
5. Add recurring-payment next-obligation summary.
6. Add profile/account/security and connection summary.
7. Add community and environment entry cards.
8. Add optional vault/investment-pool and reputation links.
9. Defer savings, messaging, standalone billing, invoices and placeholders until routes/contracts are reliable.

## 12. Risks and unresolved questions

- The profile contribution aggregate API does not expose a reliable shared currency.
- Payment request API status and expiration handling require focused contract tests.
- Bill Split's `totalOwed` implementation may combine creator and participant roles incorrectly.
- Escrow list and detail data need a party-status normalization contract.
- Recurring-payment failures are silently converted to empty lists in one UI.
- Savings handlers return synthetic goal IDs and zero balances rather than persisted state.
- Messaging server route mounts were not found.
- Billing page is only a heading/description.
- Invoice backend exists, but ordinary-user route discovery and list API semantics need confirmation.
- P2P, escrow and bill-split may require KYC, PIN or DAO permissions not fully represented in Home.

## 13. Read-only boundary confirmation

No source code, API, route, database, feature flag or component was modified during this capability audit.
