# Mtaa Experience Architecture Acceptance Criteria

These criteria specify observable behavior. They are intended for component/integration tests and authenticated end-to-end tests. Backend policy tests are required for every privileged action; hiding a button does not satisfy authorization criteria.

## Core platform invariants

1. A signed-in user opening `/dashboard` with no environment parameter sees Mtaa Home, regardless of account age, balances, DAO count, role, activity or previous automatic inference result.
2. No background query, refresh, persona-data change, balance change, role change or DAO membership change navigates the user to another environment.
3. Selecting Okedi, Yuki or Amara through an explicit switcher action persists the preference and navigates only after server confirmation. Opening, refreshing, or following a direct environment URL renders that environment without mutating the saved preference. On switch failure, the old environment remains visible and the user receives an actionable error; identity, wallet references, global notification state and account/security preferences remain unchanged.
4. Home and each environment are reachable without DAO membership. A user with zero DAOs sees community discovery/create guidance, not a DAO treasury, vote or admin action.
5. Personal holdings, linked exchange holdings, DAO treasury, escrow and forecasts are visibly distinct and never silently summed.
6. A valid zero, a successful empty response, missing value, stale value, partial result, unauthorized result and failed request render distinguishable states.
7. Switching communities updates the selected identity, URL/context, query keys and all community-scoped data. No result or action from the previous community remains under the new community label.
8. Backend authorization rejects unauthorized read/write operations even if a route is entered directly or a client control is manipulated.
9. Existing deep links and redirects in the route migration map continue to reach the intended entity/workspace or a deliberate compatibility destination.
10. Desktop, tablet and mobile render one coherent navigation model; the tablet interval does not show both desktop and mobile headers.

## Persona scenarios

| Persona | Setup | Expected Home and navigation |
|---|---|---|
| 1. New individual, no DAO | New authenticated user; empty successful membership response; no connected integrations. | Home shows personal-resource states supported by APIs, successful empty money activity, community discovery/create/learn paths, service statuses and all three environment entries. No DAO-specific metrics/actions. Environment remains Home until user selects another. |
| 2. Ordinary member of one DAO | One active membership with member/read-only permissions. | Home shows one identified community and a scoped summary; community entry opens that DAO. Okedi shows only allowed member actions. No admin controls or other-community data. |
| 3. Member of multiple DAOs | Two or more active memberships and distinct treasury/activity data. | Home shows a concise list and explicit chooser. The selected community is visible. Switching community changes all scoped results and query cache; personal wallet and global notifications do not change. |
| 4. Community administrator | Membership in one DAO and backend-confirmed admin capability. | Admin entry points appear only within that DAO; direct admin requests succeed only for authorized operations. Switching to a non-admin DAO hides controls and backend rejects those operations. |
| 5. Trading user without DAO | No membership; one or more connected exchange accounts or none. | Yuki is explicitly reachable. Trading/market UI works without Okedi membership. Connected-account balances are labeled exchange-linked; no account produces setup/empty state, not fake holdings. |
| 6. Long-term investor without DAO | No membership; portfolio data present, absent, or unavailable. | Amara is explicitly reachable without Okedi. Verified actual portfolio data is separate from forecast. No holdings, API failure, stale data and a true zero NAV are distinct. |
| 7. Advanced multi-environment user | Has memberships, wallet, exchange integrations and Amara data; has visited each environment. | User can switch explicitly among Home, Okedi, Yuki and Amara while retaining identity and global settings. Each environment displays only its data scope; returning to Home always restores Home, not last inferred environment. |

## Membership and community-state matrix

| State | Expected behavior |
|---|---|
| Zero DAOs, successful response | Show discovery/create/learn; no selected DAO; no community-specific controls. |
| One DAO | Show its identity and scoped entry; selected community can be explicit or route-derived after validating access. |
| Multiple DAOs | Require a visible selector/list; every community summary identifies the DAO and scope. |
| Membership revoked after selection | Next protected request returns an access state; clear invalid selected context and cached DAO data; never fallback to all other DAOs. |
| Invitation pending | Show only when a verified invitation source says pending; allow the existing acceptance workflow if applicable; do not claim `/invite/:token` is a DAO invitation without confirmation. |
| Membership request fails | Show error/retry; do not render “zero DAOs” or activate first-run onboarding. |
| DAO selector persistence from another signed-in user | Ignore/clear it unless it validates as a membership for current identity. |

## Permission matrix

Run each case against UI visibility and direct backend requests:

| Capability | Member | Read-only | Treasury operator | Administrator | Unauthorized identity |
|---|---|---|---|---|---|
| View community summary | Only if backend membership/access permits. | Allowed only when backend grants read access. | Allowed if granted. | Allowed if granted. | Rejected. |
| View treasury | Backend-authorized read. | Backend-authorized read. | Allowed within scope. | Allowed within scope. | Rejected. |
| Submit contribution/vote | Only if that operation is permitted and proposal is eligible. | Hidden/disabled; backend rejects. | Only if separately permitted. | Only if separately permitted. | Rejected. |
| Execute/administer treasury | Hidden unless explicit operation permission. | Hidden and rejected. | Allowed only for granted treasury actions/limits. | Allowed only for granted operations. | Rejected. |
| Manage members/settings/proposals | Hidden unless explicit capability. | Hidden and rejected. | Not implied by treasury role. | Allowed only for backend-granted actions. | Rejected. |

The application must not infer admin permission from DAO creation, a generic application `admin` role, a badge, or local state.

## Data-state matrix

Execute for personal wallet, activity, notifications, community summary, treasury, Yuki exchange portfolio, and Amara portfolio/risk/forecast:

| Data condition | Required result |
|---|---|
| Valid populated response | Render values with scope, currency, source and timestamp/freshness when available. |
| Genuine zero balance | Render zero with its currency and successful source state; do not replace with blank/error. |
| Successful empty activity/list | Render contextual empty message and useful next action; do not report an API failure. |
| Loading | Render a scoped loading state; unrelated sections remain usable. |
| API failure | Render error/retry; do not use hard-coded values or success-shaped fallback zeroes as truth. |
| Stale response | Keep value only with a visible stale marker/time; do not imply current freshness. |
| Partial integration failure | Preserve successful sources, identify unavailable sources, label total/summary partial; do not claim complete zero. |
| Missing/null/invalid numeric value | Render unavailable or incomplete, not `0`, `$0`, `0%`, or a success badge. |
| Forecast/model output | Label assumptions, risk profile, input contribution and horizon; never present as actual NAV, return or guaranteed yield. |

## Responsive and interaction checks

- **Desktop:** all global destinations, environment switch, account/security and notifications are reachable; DAO context is visible only when applicable.
- **Tablet:** one header/navigation system only; environment and community selectors remain operable without overlap or clipped labels.
- **Mobile:** Home, environment switch, current community and primary workspace actions are reachable; overflow menu is keyboard/screen-reader accessible; bottom bars do not obscure forms, balances or transaction confirmations.
- All breakpoints: keyboard-only traversal, visible focus, correct active-link announcement, Escape closes menus/dialogs, focus returns to trigger, reduced motion respected, and no status conveyed by color alone.

## Route and regression checks

- `/dashboard` without a discriminator is Home.
- `/trading`, `/exchange-markets`, `/defi-dex`, `/builder`, `/builder/:id`, and `/strategy/:id` remain reachable and preserve existing Yuki workflows.
- `/daos`, `/create-dao`, `/dao/:id` and existing `/dao/:id/*` deep links preserve membership, creation, governance, treasury, member, chat and settings workflows.
- `/dashboard/yuki`, `/dashboard/trading`, and `/yuki-dashboard` retain redirects to `/trading`.
- Wallet, Activity, profile, settings, session and notification routes retain authentication and feature-gate behavior.
- Amara entry is explicit and works without DAO membership. Any proposed query convention is tested with refresh, copied link, back/forward navigation and invalid values before release.
- Route matching proves Amara API resources do not get consumed by the generic dashboard-persona route.

## Automated test organization recommendation

Use existing test conventions and add only focused cases:

1. Context unit tests for no inferred switch, DAO validation, sign-out cleanup and user-scoped selection.
2. API contract tests for DAO response normalization, selected `daoId` propagation and error/empty distinction.
3. Component tests for Home sections across zero/populated/loading/error/stale states.
4. Authorization integration tests for member/admin/treasury operator/read-only/unauthorized operations.
5. Responsive end-to-end smoke tests at configured desktop, tablet and mobile breakpoints.
6. Route tests for legacy URLs and Amara API route resolution.

Release is blocked by any failure that can mislabel personal/DAO money, leak prior-DAO data, infer an environment, expose unauthorized actions, or disguise an API failure as zero.
