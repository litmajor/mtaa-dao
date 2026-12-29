# Mtaa Product Experience Blueprint

**Status:** Repository-grounded implementation specification  
**Scope:** Frontend experience architecture; no source or API changes are made by this blueprint.

## Product model

Mtaa is one platform and one authenticated identity with four explicit destinations:

1. **Mtaa Home** — the permanent starting point and personal financial command centre.
2. **Okedi** — community finance and DAO workspaces.
3. **Yuki** — CEX/DeFi trading and trading tools.
4. **Amara** — long-term portfolio intelligence and research.

Home is not a fourth inferred persona. The application must open Home by default; entering an environment is an explicit user action. Account age, wealth, DAO count, role, governance score, and feature adoption must never select or switch an environment. Recommendations may link to an environment but must not navigate there automatically.

Identity and authentication are shared across destinations. An environment changes the work surface, not the user, wallet ownership, global notifications, or security settings. A selected community is additional context inside Okedi; it is not an environment.

## Mtaa Home information architecture

Home must work for a user with no DAO as well as a member of many DAOs. Build it from independently loading, scoped sections rather than one all-or-nothing dashboard request.

| Area | Required experience | Data/display rule |
|---|---|---|
| Personal resources | Personal wallet balances, asset/currency breakdown and accounts supported by existing integrations. | Use personal holdings only. Keep DAO treasury, escrow, and linked/exchange holdings separately labeled. Do not add unlike currencies or call a raw token total USD. Show valuation source and freshness if a real valuation exists. |
| Money activity | Recent transfers, payments, personal contributions and transactions with status. | Normalize source records to a presentation model while retaining source, amount, currency, timestamp, status and reference. Do not turn a failed request into an empty feed. |
| Attention | Pending personal actions, notifications, relevant community votes/approvals and configured investment/trading alerts. | Include only records associated with this identity and its actual memberships/capabilities. Backend authorization remains authoritative. |
| Community involvement | Membership-aware community overview and entry into Okedi. | Zero memberships: discover/create/learn. One: identify the community and enter its workspace. Multiple: concise membership list and explicit selector. Do not show DAO treasury/governance metrics to an unrelated user. |
| Service discovery | Accessible, categorized entry points to real Mtaa capabilities. | Build categories from verified routes, integrations, feature flags and permission/setup requirements. A route existing is not proof that its operation is live. |
| Environment entry | Explicit Okedi, Yuki and Amara destinations, each with a purpose and verified tools. | All destinations are available independently of DAO membership. Selecting one is a user action and is persisted without changing identity. |

### Service availability vocabulary

Use the following states in the service catalogue and explain the next action:

- **Available:** the route and required backend capability have been verified in the deployed configuration.
- **Requires setup:** the surface exists but the user must connect/configure an account, wallet, or integration.
- **Requires permission:** the user lacks a capability; explain how authorized access is granted. Do not show a disabled action as a permission grant.
- **Coming soon:** a feature is deliberately gated or lacks a live workflow. Do not present it as available.
- **Unavailable:** the integration is disabled, failed, or not supported for this account/environment.

Repository evidence for initial catalogue candidates: `/wallet`, `/activity`, `/daos`, `/create-dao`, `/dao/:id/*`, `/trading`, `/exchange-markets`, `/defi-dex`, `/investment-pools`, and `/dashboard`. Several developer, onboarding, notifications, security, and strategy surfaces are explicitly wrapped in `ServiceFeatureGate`; their status must come from the feature service, not a hard-coded “available” label. Do not invent a service directory API.

## Okedi progression

Progression describes the user's relationship and permissions, not a persona or account tier. A user can move between stages and may have different stages in different communities.

| Stage | Entry condition | Required surface | Existing repository evidence / constraint |
|---|---|---|---|
| Individual | No current DAO membership. | Home community discovery, create-community entry, and concise explanation of community finance. No DAO-specific treasury or governance controls. | `/daos` loads a discoverable list and has a create action; `/create-dao` exists. `OkediDashboard` sets `showFirstRun` and defines `FirstRun`, but no render of either was found. |
| Community discovery | User is browsing, joining, or creating. | Directory, community details, membership requirements, invitation/join result, and creation workflow. | `/daos` uses `GET /api/v1/daos`; join/leave mutations call `/api/v1/daos/:id/join` and `/leave`. `/invite/:token` exists, but its relationship to DAO invitations must be verified before reusing it. |
| First chama | Membership in one or more communities. | Selected community identity, scoped treasury/member/contribution/governance/activity summaries and entry to its workspace. | `/dao/:id` and child routes exist. Do not treat the dashboard's multi-DAO aggregate as a selected-community response. |
| Active member | Member has applicable participation rights. | Personal contributions, eligible proposals/votes, records, discussion and participation history. | Proposal, governance, contribution, chat and member surfaces exist. Determine capability from server-authorized membership/permission data. |
| Administrator | Backend confirms administrative capability in the selected community. | Member management, treasury operations, governance/proposal administration, settings and approval/execution workflows. | DAO settings, treasury and member routes exist. A client role badge or DAO creator status is not authorization. Verify each operation's server-side policy. |

Membership removal, invitations pending, read-only access, treasury operator rights and proposal permissions are separate states; do not collapse them into a single “persona.”

## Environment navigation and personalities

Share platform navigation and interaction conventions. Specialize information density, copy, charting, and accent treatment per environment:

- **Okedi:** welcoming, legible, organized, community-centered; make selected community and role visible.
- **Yuki:** precise, dense, analytical and execution-oriented; expose market freshness and operation risk.
- **Amara:** editorial and research-oriented; separate observed portfolio facts from assumptions and projections.

The shared navigation provides Home, Wallet, Activity, Notifications, environment switching, Account and Security. The current desktop and mobile navs do not implement this same model; see [route migration map](mtaa-route-migration-map.md).

## Current-state gaps that shape the migration

1. `useDashboardPersona` derives Okedi/Yuki/Amara from account age, balance, DAO count, roles and features. `PersonalizedDashboard` uses that result if there is no active subprofile. This conflicts with explicit environment choice.
2. `/dashboard` currently dispatches to environment dashboards, so it is not a universal Home. Yuki has `/trading`; Amara has no dedicated frontend route and is rendered through the personalized dashboard.
3. The first-run Okedi state is prepared but not rendered.
4. Okedi's data request does not pass `selectedDaoId`, although the backend endpoint accepts `daoId`.
5. The DAO context loader calls `/api/users/my-daos` through `authClient.get`, which unwraps the response's `data` field. The handler's inner `{ daos, total, limit, offset }` is therefore compatible with the current top-level `daos` parser. However, the parser converts unknown successful response shapes to an empty list, and the catch path also stores an empty list alongside `error`; UI must distinguish failed/malformed membership loads from a successful zero-DAO result. The separate `/api/v1/users/my-daos` route returns a different shape and must not be substituted without adapting its contract.
6. Okedi's catch path returns a success-shaped dashboard full of zero/default values. This makes request failure look like a genuine empty account and must not be used as financial truth.
7. `NavigationContext` models generic application roles, not per-community permissions. It cannot grant an Okedi operation.
8. Desktop and mobile navigation differ and overlap at tablet widths. See [design system specification](mtaa-design-system-specification.md) for shared interaction and responsive rules.

## Experience invariants

- One authenticated identity and global account/security controls in every environment.
- Environment entry and switching are explicit; no inferred or automatic switching.
- Home is useful with zero communities and remains the default entry.
- Personal balances and DAO treasury balances are never combined without distinct labels and a verified valuation basis.
- Every DAO-scoped request and query cache is keyed by the selected DAO; switching DAO clears or replaces prior-scoped data before rendering.
- An API failure, unavailable integration, stale value, genuine zero, and valid empty list have distinct UI states.
- Visibility is not authorization. The backend checks membership, capability and ownership for every protected operation.
- Legacy links continue to reach their current functionality or redirect deliberately; no existing route is deleted as part of a navigation-only change.

## Delivery order

Implement context and contract correctness before visual refinement. See the [implementation roadmap](mtaa-implementation-roadmap.md) and [acceptance criteria](mtaa-acceptance-criteria.md). This blueprint intentionally does not approve backend, API, database, or source changes.

