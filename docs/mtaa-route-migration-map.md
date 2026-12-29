# Mtaa Route Migration Map

**Rule:** Preserve existing URLs and functionality. This table distinguishes existing paths from proposed destination semantics; it does not claim that a new screen or capability already exists.

## Platform and environment routes

| Current route | Current component / behavior | Proposed environment | Workspace | Recommended destination | Existing functionality | Migration action / dependencies | Risk |
|---|---|---|---|---|---|---|---|
| `/` | Public `Landing` | Public | Marketing | Keep `/` public; authenticated entry goes to `/dashboard` Home. | Public landing. | Preserve. Do not use it as authenticated Home without an explicit redirect decision. | Low |
| `/dashboard` | `PersonalizedDashboard` | Home | Personal command centre | Keep `/dashboard` as Home with no environment query. | Current page selects Okedi/Yuki/Amara from subprofile or inferred persona. | Refactor route destination to a universal Home; remove inferred dispatch. Preserve a clear route to existing environment surfaces. | High: current callers may expect persona dashboard. |
| `/dashboard/yuki` | Redirect to `/trading` | Yuki | Trading | `/trading` | Compatibility redirect. | Preserve redirect and query/hash where applicable. | Low |
| `/dashboard/trading` | Redirect to `/trading` | Yuki | Trading | `/trading` | Compatibility redirect. | Preserve. | Low |
| `/yuki-dashboard` | Redirect to `/trading` | Yuki | Trading | `/trading` | Compatibility redirect. | Preserve. | Low |
| `/trading` | Protected `TradingPage` | Yuki | Trading | Keep `/trading`. | Unified trading hub. | Retain; add Yuki environment shell/navigation without changing execution flows. | Medium |
| `/exchange-markets` | Protected `ExchangeMarkets` | Yuki | Markets | Keep `/exchange-markets`. | Exchange market UI. | Retain; classify service status from feature/config/backend. | Medium |
| `/defi-dex` | Protected `DeFiDEXAnalytics` | Yuki | DeFi | Keep `/defi-dex`. | DeFi DEX analytics. | Retain; verify enabled integrations before listing as Available. | Medium |
| `/builder`, `/builder/:id` | Protected `VisualStrategyBuilder` | Yuki | Automations / strategy builder | Keep current routes. | Builder surfaces. | Preserve both routes and saved strategy deep links. | Medium |
| `/strategy/:id` | Protected `StrategyDetail` | Yuki | Strategy detail | Keep current route. | Strategy detail. | Preserve. Verify permissions and availability per action. | Medium |
| `/dashboard?environment=amara` | **Not currently implemented.** | Amara | Portfolio / research | Recommended query-only destination if product owner accepts it; no new path. No-query `/dashboard` remains Home. | Current Amara dashboard is rendered inside `PersonalizedDashboard`; no dedicated Amara frontend route was found. | Add explicit query parsing only after approval; do not infer from persona data. Preserve existing `/dashboard` entry. | High: query route is a proposed convention and must be approved/tested. |
| `/daos` | Protected `DAOs` page | Okedi | Community discovery / My Chamas | Keep `/daos`; present joined and discoverable communities as explicit views. | Fetches `/api/v1/daos`, has join/leave actions and opens `/dao/:id`. | Refactor presentation, not endpoints. Verify invitation requirements and backend permissions. | High: membership list and directory data are currently conflated in UI. |
| `/create-dao` | Protected `CreateDao` | Okedi | Community creation | Keep `/create-dao`. | DAO creation flow. | Preserve existing flow and post-create route. Do not replace with a nonfunctional wizard. | High: financial/governance setup regression. |
| `/invite/:token` | `InviteToken` | Okedi only if verified | Invitation acceptance | Keep route as-is until token owner/DAO semantics are verified. | Invite token page exists. | Preserve; confirm whether it handles DAO invitations before using it in Okedi progression. | High |
| `/dao` | Protected `DaoLayout`; index redirects to `/daos` | Okedi | Community root | Keep redirect. | Legacy root route. | Preserve deep-link compatibility. | Low |
| `/dao/:id` | `DaoOverview` | Okedi | Selected community overview | Keep canonical workspace entry. | Community overview reads route ID. | Make route ID the explicit community context; validate server access before rendering scoped data. | High |
| `/dao/:id/overview` | Redirect to `..` | Okedi | Community overview | `/dao/:id` | Compatibility redirect. | Preserve. | Low |
| `/dao/:id/treasury` | `DaoIdTreasury` | Okedi | Treasury | Keep. | Per-community treasury page. | Preserve server permission checks and label DAO assets distinctly. | High |
| `/dao/:id/governance` | `DaoGovernance` | Okedi | Governance | Keep. | Per-community governance. | Preserve; scope proposal/vote queries and check capabilities server-side. | High |
| `/dao/:id/members` | `DaoMembers` | Okedi | Members | Keep. | Community member page. | Preserve; administrator actions must follow backend capability checks. | High |
| `/dao/:id/settings`, `/dao/:id/chat`, `/dao/:id/rules` | Per-community settings, chat and rules components | Okedi | Community administration / communication | Keep all deep links. | Existing per-DAO routes. | Preserve and expose only relevant links. Verify access policies. | High |
| `/dao/:id/checkout`, `/dao/:id/subscription` | Per-community checkout/subscription components | Okedi | Billing | Keep. | Existing billing routes. | Preserve transaction and billing flows; do not fold into generic dashboard actions. | High |
| `/dao/treasury`, `/dao/settings`, `/dao/treasury-overview`, `/dao/contributors`, `/dao/analytics`, `/dao/disbursements` | Legacy static child pages in `DaoLayout` | Okedi | Legacy community tools | Keep during migration; no evidence here authorizes removal. | Static, non-parameterized pages coexist with parameterized routes. | Preserve; identify whether they are global or need a DAO ID before redirecting. | High: static route precedence and scope ambiguity. |
| `/activity` | Protected `ActivityPage` | Home / shared | Money activity | Keep as global Activity; link from Home and environments. | Combines wallet transactions, ramps, alerts, notifications and strategy executions. | Retain source IDs/statuses; expose partial-source failures rather than silently presenting a complete feed. | Medium |
| `/wallet`, `/wallet/dashboard` | Protected wallet shell and wallet/dashboard pages | Home / shared | Personal resources | Keep existing URLs. | Wallet and wallet dashboard. | Keep user-owned balances distinct from DAO treasury; preserve wallet transaction actions. | High |
| `/wallet/batch-transfer`, `/wallet/multisig`, `/wallet/dao-treasury`, `/wallet/bill-split`, `/wallet/recurring-payments` | Nested wallet pages | Shared or Okedi according to actual scope | Wallet operations | Keep routes; label scope per page. | Existing wallet operations. | Do not assume all are personal; verify ownership and capability before relabeling or moving. | High |
| `/profile`, `/settings`, `/session-settings` | Protected profile/settings/session screens | Shared identity | Account / security | Keep current routes; link globally. | Profile, preferences and session controls. | Preserve all auth/security flows across environment switching. | High |
| `/notifications` | Protected `ServiceFeatureGate` around notifications page | Shared identity | Notifications | Keep URL; show only if feature service confirms enabled, otherwise explicit gated state. | Route exists but is feature-gated. | Preserve route and status behavior; avoid claiming it is available by route existence alone. | Medium |
| `/investment-pools`, `/investment-pools/discover`, `/investment-pools/:id`, `/my-vaults`, `/staking` | Protected investment/vault/staking pages | Amara or Yuki only when product ownership is verified | Investments / yield | Keep existing routes until owners and contracts are confirmed. | Investment, vault, and staking surfaces exist. | Map to environment by actual functionality and user data, not by assumptions. | High |

## Other existing routes to preserve

`/profile`, `/settings`, `/session-settings`, `/activity`, `/wallet*`, `/proposals*`, `/escrow*`, `/cross-chain*`, `/morio*`, `/analytics*`, `/rewards*`, `/support`, and `/invite/:token` are among the routed surfaces in `client/src/App.tsx`. Their presence does not make them all Home services or establish that a workflow is enabled. Keep unrelated administrative routes outside user environment navigation.

## Navigation shell migration

| Current shell | Current behavior | Migration action |
|---|---|---|
| `GlobalNav` | `hidden md:block`; Home/Finance/DAO/Account model, persona buttons and DAO selector. | Replace group taxonomy with shared platform controls plus explicit environment switch. Keep account, notification and DAO-selection controls where relevant. |
| `MobileNav` | Top nav visible below `lg`; bottom nav below `md`; its own route list and “More” catalogue. | Derive responsive presentations from one route/capability registry, not a second hand-maintained route list. Include environment and community switching on small screens. |
| `App.tsx` | Renders both navigation components for authenticated sessions. | Resolve the `md` through `< lg` overlap: `GlobalNav` is shown from `md`, while MobileNav's top bar remains below `lg`. At the tablet interval both render. Define one breakpoint ownership rule and verify at actual configured breakpoints. |

## API-route compatibility risks (not frontend routes)

- `PersonalizedDashboard` calls `/api/dashboard/:persona`; the direct legacy handler accepts `dao_member`, `dao_treasurer`, `dao_creator`, and `investor`, while the frontend environment names are `okedi`, `yuki`, and `amara`. Treat this as a contract mismatch to resolve before relying on that payload.
- The same `/api/dashboard` prefix is used by Amara resource endpoints and a one-segment generic persona route. Source registration order is confirmed to mount the generic route first; it returns 400 for Amara resource names such as `portfolio` before the Amara router is reached. Correct and test dispatch before changing consumers.
- `/api/v1/dashboard/okedi` is the current Okedi component data source and supports `?daoId=`. Preserve it and propagate selected DAO scope.
- `/api/users/my-daos` and `/api/v1/users/my-daos` are distinct existing endpoints with different response shapes. `authClient.get` unwraps the first endpoint's `data` envelope, so the current DAO context can read its top-level `daos`; keep that consumer contract explicit and do not silently swap endpoints.

## Deep-link and rollout policy

1. Keep all existing route paths during the first migration.
2. Add redirects only when the target preserves entity IDs, query parameters, hashes and authentication requirements.
3. Do not redirect a DAO-scoped URL to a generic dashboard without preserving the DAO ID and verifying access.
4. Add route/component integration tests for old URLs before changing the shell.
5. The Amara URL convention is the sole proposed URL detail requiring product-owner confirmation; it is not an existing route.

