# Mtaa Dashboard Data Contracts

**Purpose:** Record existing sources and safe display semantics for the proposed Home and environment workspaces. This is an inspection of repository code, not a claim that live integrations have been exercised.

## Contract rules

- `0` is a valid financial value only when a successful, complete response explicitly returns zero.
- Missing, `null`, invalid, stale, unauthorized and failed values are not zero.
- A resolved empty list is different from a rejected request.
- Every money value carries asset/currency, scope, timestamp/freshness and source.
- Do not add different token units unless a verified valuation has converted them to one currency.
- Separate personal assets, CEX-linked assets, DAO treasury, escrow and projections.
- API errors must remain errors. Success-shaped defaults from a service are not evidence of zero.
- `isLoading`, `isError`, `isFetching`, `dataUpdatedAt`, empty state and stale state are separate presentation states.

## Existing source inventory

| Surface / source | Existing endpoint and request | Response observed in source | Owner / scope | State handling and freshness | Migration notes |
|---|---|---|---|---|---|
| DAO directory | `GET /api/v1/daos` (`client/src/pages/daos.tsx`) | Client expects an array of DAO objects; page derives `isJoined` and discoverable lists from it. Exact complete server schema should be verified before relying on optional fields. | Authenticated identity; directory plus membership status. | React Query; successful empty array is the page's empty list. | Preserve join/leave workflows. The list is not a substitute for selected-DAO dashboard data. |
| User DAO membership context | `GET /api/users/my-daos` (DaoProvider) | `getUserDAOsHandler` returns `{ success, data: { daos, total, limit, offset } }`; handler SQL includes `userRole`, `userStatus`, `joinedAt`, `memberCount`, and `treasuryUSD`. `authClient.get` unwraps `data`, so the provider receives `{ daos, total, limit, offset }`. | Authenticated identity; membership summary. | Context supports a top-level `daos` field, but an unknown successful shape becomes `[]`; request failure also stores `[]` with `error`. | Preserve the existing endpoint and type/validate the unwrapped shape. Render zero memberships only after successful parsing; keep error and malformed-response states separate. |
| Versioned DAO list alternative | `GET /api/v1/users/my-daos` | Dashboard router returns `getUserDAOs(userId)` directly (array); a separate service builds treasury values and catches errors. | Authenticated identity; membership summary. | This is not the endpoint currently used by DaoProvider. | The versioned route has a different shape; do not switch consumers without adapting and testing the contract. |
| Okedi dashboard | `GET /api/v1/dashboard/okedi`; backend also accepts `?daoId=<id>` (`server/routes/dashboard.ts`). | `OkediDashboardData`: current user; `totalBalance`, currency labels, optional balance sources; DAO count/list; proposals; recent transactions; escrows; governance and optional counters. | Mixed: identity-wide wallet/governance plus selected/membership DAO data. | Component helper throws for non-2xx, but the service catch returns a full zero/default object. Dashboard component polls every 30 seconds. | `getOkediDashboard()` currently sends no `daoId`. Service scopes proposals, treasury exposure and member count only when a valid selected membership is supplied; `myDAOs` and `daoCount` remain all-membership data. Invalid selection falls back to all memberships. Fix scope semantics without changing response shape. |
| Personal wallet activity | `GET /api/v1/wallets/transactions` | `{ success: true, data: transactions }`; returns `data: []` for no wallets and caps at 50. Failure is 500 `{ success:false, error }`. | Authenticated user's wallet/user transactions. | Activity page handles a partial aggregate using `Promise.allSettled`; source-specific failure is currently omitted from the resulting feed. | Keep empty, failed and partial states distinct. Retain `createdAt`, status, amount, currency, hash/reference, and source. |
| Unified Activity | `GET /api/v1/wallets/transactions`, `/api/v1/yuki/ramps/history`, `/api/v1/yuki/alerts`, `/api/notifications`, `/api/v1/yuki/strategies/executions` | `ActivityPage` maps fulfilled source payloads into a local `ActivityItem`; each API has its own shape. | Mixed identity-owned financial activity and alerts. | Query key is currently global (`unified-activity-feed`); use identity-scoped cache keys. `Promise.allSettled` enables partial results but does not indicate partial failure in UI. | Centralize mapping and report which sources are unavailable. Do not represent a partial feed as complete. |
| Notifications | `GET /api/notifications` (auth middleware and `server/routes/notifications.ts`) | Route returns notifications and associated counts; inspect exact paging/query behavior before adding Home pagination. | Authenticated identity; global notifications. | The endpoint has a failure response; no Home attention aggregator exists in the reviewed files. | Do not create a new aggregate API for this blueprint. Reuse the endpoint and preserve its unread state semantics. |
| Amara portfolio | `GET /api/dashboard/portfolio` | Server success body is `{ success:true, data: portfolioView }`. `authClient.get` unwraps this to `portfolioView`; the component then reads `portfolioRes.data`, which does not match that unwrapped shape. | Authenticated personal investment graph; ownership check rejects another user's ID. | The generic `GET /api/dashboard/:persona` route is registered earlier and returns 400 for `portfolio`, so the Amara handler is currently intercepted. UI also omits `isError` handling. | Correct route dispatch, align UI reads to `portfolioView`, and test the actual response contract. |
| Amara exposures | `GET /api/dashboard/exposures` | Server returns top-level `{ success, exposures, summary }`; because there is no own `data` field, `authClient.get` returns the full object. | Personal investment exposure. | The generic dashboard route currently intercepts the request with 400. Once reachable, UI defaults missing exposures to `[]`; it must not treat request failure as genuinely empty. | Correct route dispatch; preserve asset/source/valuation timestamp when present and show request failure distinctly. |
| Amara risks | `GET /api/dashboard/risks` | Server returns top-level `{ success, summary, risks, recommendations }`; `authClient.get` returns the full object. | Personal portfolio risk. | The generic dashboard route currently intercepts the request with 400. Once reachable, UI defaults missing score to `0`, which looks valid. | Correct route dispatch; render unavailable/error on failure; `0` is only a successful score. |
| Amara yields | `GET /api/dashboard/yields` | Server returns top-level `{ success, yields, opportunities }`; `authClient.get` returns the full object. | Personal investment positions/opportunities. | The generic dashboard route currently intercepts the request with 400. Once reachable, UI does not expose query error state. | Correct route dispatch; label realized vs projected yields and show source/freshness; do not merge. |
| Amara vaults and pools | `GET /api/dashboard/vaults-pools` | Server success body is `{ success:true, data }`; `authClient.get` unwraps this to the vaults/pools payload. The component currently reads `.data` from that unwrapped payload. | User's vault/pool positions plus opportunities per service contract. | The generic dashboard route currently intercepts the request with 400; the UI also reads the wrong post-unwrapping shape and does not render query errors. | Correct route dispatch, align UI to the unwrapped value, and do not show fabricated balances or claim forecasts are actual holdings. |
| Amara forecast | `GET /api/dashboard/forecast?riskProfile=<conservative|balanced|growth>&monthlyContributionUsd=<number>` | Server success body is `{ success:true, data: forecast }`; `authClient.get` unwraps this to `forecast`. The component currently reads `.data` from that unwrapped value. | Personal model inputs and projection, not realized holdings. | The generic dashboard route currently intercepts the request with 400; only `isLoading` is currently handled. | Correct route dispatch, align UI to the unwrapped value, label DCA/risk assumptions, render errors, and keep forecasts visually distinct from portfolio facts. |
| Yuki exchange accounts | `GET /api/v1/yuki/exchanges/accounts` (client helper) | Mounted exchange-account router; exchange list uses `{success:true,data:{accounts,total,timestamp}}`. | Authenticated user's connected CEX accounts. | Exchange operations can fail independently. | Require setup/connection and capability status; never surface credentials. |
| Yuki exchange balances/positions | `/api/v1/yuki/exchanges/accounts/:id/balances` and `/positions` | Per-account response; balance endpoint uses cache and upstream exchange data. | User-owned exchange account; linked/custodial display. | Source can be stale or fail while other accounts succeed. | Show account, asset, free/used/total, valuation and last sync independently. |
| Yuki aggregated portfolio | `GET /api/v1/yuki/portfolio` | `ApiResponse.success` with `totalValueUsd`, assets, accounts, open positions, performance, warnings; no connected accounts returns a successful zero/empty result. | User's active CEX credentials, not DAO treasury. | Includes per-account warnings and valuation prices; no freshness SLA established here. | A zero total with warnings is not a complete zero portfolio. Respect warnings and prices. |

## Okedi dashboard contract details

`shared/types/dashboard.ts` defines `OkediDashboardData`. The service in `server/services/dashboardService.ts` currently:

- sums raw `userBalances.balance` values into `totalBalance`; the implementation shown does not convert heterogeneous currencies;
- returns wallet balances with wallet currency, but labels each source as `okedi`/`non-custodial`;
- fetches recent transactions where the user is `fromUserId` (not a complete inbound/outbound personal activity feed);
- scopes proposals and treasury calculations using DAO IDs only when a valid selected membership exists;
- returns `myDAOs` for all memberships regardless of selected DAO;
- catches a treasury lookup failure and substitutes `0` for an individual DAO treasury;
- catches the whole dashboard failure and returns a successful-looking object with zero values and hard-coded defaults.

Therefore do not use `totalBalance`, `treasuryExposure`, individual treasury fallback zeroes, `governanceScore`, `riskLevel`, `marketRegime`, or `pendingActionsCount` as canonical Home truth without validating their semantics and failure states. Keep the existing API payload shape if possible, but future implementation must stop success-shaped fallback from being presented as verified data. Currency conversion or API contract extension requires separate approval.

## Proposed Home data composition (no invented endpoint)

| Home area | Reuse existing source | Scope and contract | Loading/error/empty/freshness |
|---|---|---|---|
| Personal resources | Wallet-owned balance surfaces; Yuki portfolio only for a connected exchange account; existing Okedi `balances` only after units are understood. | Personal vs linked vs DAO distinctions remain visible. | Per-source skeleton; source-specific error and retry; empty only after success; show last-sync timestamps when source provides them. |
| Money activity | Wallet transaction endpoint and existing Activity mappings. | User financial records; contributions must be labeled with the community and amount/currency. | Empty feed is a successful empty result. Partial source errors are visible; status labels remain source-derived. |
| Attention | Notifications, transaction state, community votes/approvals and alert sources that already exist. | Include only relevant identity/membership/capability records. | Do not synthesize counts from failed endpoints. Each action links to its existing entity route. |
| Community involvement | DAO list/membership endpoint and DAO-scoped pages. | Community summary must carry `daoId`; treasury remains community-owned. | Zero memberships only after successful membership load. Each card's data has independent DAO scope. |
| Service discovery | Existing routes, `ServiceFeatureGate`, and `/api/features` feature configuration. | Status is available/setup/permission/coming soon/unavailable, not a marketing guess. | If feature status fails to load, show unknown/unavailable, not enabled. |
| Environment entry | Existing routes and persona switch endpoint. | Environment navigation only; no financial data contract. | Switch error leaves user in current environment. |

## Data-state contract for UI components

Each section must implement all of the following:

1. **Loading:** section-scoped skeleton; do not block unrelated Home sections.
2. **Success with records:** display only fields returned and supported by the component's typed contract.
3. **Success with zero/empty:** render a genuine zero or contextual empty state, with scope in the copy.
4. **Request failure:** error state with retry, preserving no stale data as current without a stale label.
5. **Partial source failure:** identify unavailable source(s), preserve successful source data and label aggregate as partial.
6. **Stale cached result:** show its timestamp and stale status; do not imply real-time data.
7. **Unauthorized/revoked:** remove private data and controls, clear invalid selection, and route to an access explanation.

## Contract blockers to resolve before implementation

- Fix the user DAO wrapper normalization before using membership for first-run behavior.
- Pass and validate the selected DAO ID for all community-scoped queries; never fallback from invalid ID to all memberships.
- Resolve `GET /api/dashboard/:persona` shape/accepted values against the three frontend environments.
- Correct and test the verified Express route-order collision: the earlier generic one-segment dashboard route intercepts Amara resource paths before the Amara router is mounted.
- Align Amara UI reads for portfolio, vaults/pools and forecast with `authClient.get`'s unwrapped response shapes.
- Make Amara query errors visible; current zero/empty fallbacks in the UI conceal failures.
- Define freshness metadata from actual sources; do not introduce a guessed TTL.
- Determine whether any current transaction/contribution feed includes complete inbound, outbound and community contribution records before calling it a unified activity history.

