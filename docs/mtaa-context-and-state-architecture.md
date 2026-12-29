# Mtaa Context and State Architecture

## Canonical hierarchy

`Identity → Environment → Workspace → Selected Community`

| Layer | Meaning | Source of truth | Must not contain |
|---|---|---|---|
| Identity | Authenticated Mtaa user and session. | Existing auth provider/session API. | Environment preference, selected DAO, inferred financial tier. |
| Environment | Explicit destination: Home, Okedi, Yuki or Amara. | Route intent plus one persisted environment-preference owner. Home is the default route, not a user segment. | Account age, balance, DAO count, role or feature-based inference. |
| Workspace | Functional area within the active environment (for example Okedi Treasury, Yuki Markets, Amara Risk). | Route hierarchy and workspace navigation. | A second persisted environment selector. |
| Selected Community | Optional, client-validated DAO ID while inside Okedi. | One DAO context, validated against the authenticated user's current membership list. Backend authorization remains authoritative for every resource and operation. | A global persona, a stale localStorage value, a client validation treated as a durable grant, or a DAO guessed from the first record without user intent. |

Cross-cutting identity data includes personal wallet references, global notifications, preferences and security settings. DAO treasury and community activity are never identity-global values.

## Repository context assessment

| Existing module | Current responsibility | Recommendation |
|---|---|---|
| `client/src/contexts/auth-context.tsx` / `client/src/hooks/useAuth.ts` | Authentication/session and user identity. | Retain as the sole Identity owner. Consumers should not duplicate auth identity state. |
| `client/src/contexts/persona-context.tsx` | `activeSubprofile` (`okedi`, `yuki`, `amara`), backend switch/refresh endpoints, local cache and per-subprofile preferences. | Retain and rename conceptually to Environment selection; keep compatibility with the current API. It does not currently represent Home. Treat Home as the default destination, not a fourth server subprofile. |
| `client/src/hooks/useDashboardPersona.ts` | Fetches persona data and infers environment using account age, balance, DAO roles/count and feature adoption. | Remove from routing/selection authority. It may not silently supply the selected environment. If recommendations remain, render them as optional links only. |
| `client/src/contexts/dao-context.tsx` | DAO list, `selectedDaoId`, selected DAO, localStorage persistence and cross-tab storage event. | Retain as the single Selected Community owner. Scope persistence by authenticated user, validate a stored ID after membership load, and expose explicit loading/error/empty states. Never silently replace an invalid selection with an unrelated community in a data view. |
| `client/src/components/DaoContextSelector.tsx` | Reads DAO context, selects and navigates to `/dao/:id`; hides when no DAO is selected. | Retain as a shared selector, with empty/loading/error variants and responsive placement. Avoid rendering treasury figures until currency/valuation semantics are verified. |
| `client/src/contexts/navigation-context.tsx` | Generic app roles and navigation visibility. | Retain only for application-level navigation/admin behavior. Do not use it as DAO authorization or the owner of environment/community state. |

## Ownership and persistence rules

1. **Identity:** auth lifecycle owns the verified user ID/session and one identity-transition generation/settled signal. Consumers observe this mechanism rather than creating independent account-generation counters. Clear old user-scoped state on sign-out or identity change.
2. **Environment:** a recognized direct route is the immediate source of navigation intent and does not mutate the persisted preference. Only an explicit environment-switcher action calls the existing persona switch API; navigate after server confirmation. `PersonaProvider` currently persists these three values remotely and caches them in unscoped localStorage. Do not change the existing request/response contract in this blueprint.
3. **Home:** `/dashboard` without an explicit environment discriminator must render Mtaa Home, never infer an environment. Home is the default starting destination even if a different environment was last visited. A durable Amara entry URL needs explicit product approval; it must not be invented by interpreting `/dashboard` as Amara.
4. **Workspace:** route parameters/search parameters identify a workspace. Navigation changes the route; do not persist a second competing workspace selector.
5. **Selected Community:** DAO context owns one selected ID. Persist a user-scoped preference locally and validate a restored ID against the successfully loaded current-user membership list. Membership validation is not authorization: the DAO URL expresses navigation intent, and backend checks remain required for every resource and operation. Switching community updates URL, query keys, breadcrumb and visible scope together.
6. **Preferences:** per-environment display preferences can remain under the existing subprofile preference storage. They must not store balances, authorization decisions, or a second selected DAO.

### Existing persistence limitations

- Persona storage is named and shaped as `activeSubprofile`, and has no Home value.
- DAO selection currently uses the global localStorage key `mtaa_dao_selected_dao_id`, not a user-scoped key.
- The DAO loader calls `/api/users/my-daos` through `authClient.get`, which unwraps the response's `data` field. The direct handler returns an inner `{ daos, total, limit, offset }` object, so the current top-level `daos` path is compatible. The client still treats unknown successful shapes as empty, and its catch path stores an empty list plus an error; the UI must not mark “no memberships” until a valid successful response is parsed.
- `navigation-context` derives global roles from auth state and has no DAO ID or per-community capability model.

These are migration constraints, not authorization guarantees. Any change to persistence must preserve current API compatibility and be reviewed for account switching and multi-tab behavior.

## State transitions

### Sign-in and initial load

1. Resolve authentication.
2. If signed out, clear identity-scoped environment/community data and show the public route.
3. If signed in at `/dashboard` with no explicit environment parameter, render Home immediately; do not wait for persona inference.
4. Load memberships independently. Show an indeterminate/loading state until resolved; only a successful empty response means zero DAOs.
5. Restore the selected DAO only if it exists in the current user's membership response. If it does not, clear the stale selection and show an explicit no-selection state.

### Entering or switching environment

1. User activates an environment entry point.
2. Persist/switch the existing active subprofile when the destination is Okedi, Yuki or Amara.
3. On success, navigate to the explicit destination. On failure, stay in the current context and report the failure.
4. Preserve identity, wallet references, notifications and security state. Never change DAO selection solely because environment changed.
5. Returning to Home is explicit and must not reset the stored environment preference.

### Switching community

1. User selects a community or follows a `/dao/:id` deep link.
2. Validate restored/selected community against the successfully loaded current-user membership list. This client validation only establishes the current selection; each resource request and operation independently requires backend authorization.
3. Cancel or supersede prior DAO queries, then use query keys that include `daoId`.
4. Render the new identity/breadcrumb and scoped loading state before showing results.
5. On 403/404/revoked membership, clear the invalid selected ID and show an access state; never retain the previous DAO's balances or actions beneath the new community label.

## Query/cache key convention

Every query key must encode all scope-affecting inputs:

- Personal: `['identity', userId, 'wallet', ...]`
- Environment: `['identity', userId, environment, workspace, ...]`
- Community: `['identity', userId, 'okedi', 'dao', daoId, resource, ...]`

Do not use a shared `['dashboard']` key for data that differs by user, environment, or DAO. Invalidate or remove prior-user/private cache on sign-out and identity change. Do not cache permission decisions longer than the associated membership/session state.

## Authorization boundary

Frontend navigation and role labels are progressive disclosure only. Backend handlers must independently verify authenticated identity, ownership, DAO membership, and operation-specific capability (member, read-only, administrator, treasury operator, proposer, etc.). A creator/founder label, hidden button, feature flag, route guard, or localStorage value is not authorization.

## Compatibility and migration constraints

- Keep current authenticated endpoints and payload shapes unless a separately approved contract change is documented.
- The existing `/api/v1/dashboard/okedi` accepts `daoId`; the current Okedi helper omits it. Propagate selected community scope through the client without changing the route contract.
- Keep the current `/api/users/my-daos` contract explicit and typed; its `authClient.get` unwrapping behavior is part of the consumer contract. Do not silently switch to `/api/v1/users/my-daos`, which returns a different shape, and do not mistake malformed data or a request failure for zero memberships.
- Prevent legacy `useDashboardPersona` from driving route selection before replacing or removing its call sites.
- Keep deep links and the existing subprofile-switch confirmation/error behavior.

