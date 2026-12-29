# Mtaa State and Routing Implementation Plan

**Status:** Phase 0 source characterization complete; awaiting review. Implementation is not authorized.
**Scope:** Reliable identity/environment/community state, route precedence, cache isolation, navigation compatibility, and tests.
**Boundary:** No source, API, database, contract, or dependency changes are made by this document. Do not start implementation until this plan is approved.

## 0. Phase 0 source characterization

These are verified source behaviors, not proposed behavior. No tests were run for this characterization.

| Area | Verified current behavior |
|---|---|
| Environment routing | `client/src/App.tsx` maps `/dashboard` to `PersonalizedDashboard`; `useDashboardPersona` infers an environment from account data and is also used by `YukiProvider`. `/trading` is an explicit Yuki route. `GlobalNav` waits for `switchSubprofile`, then routes Yuki to `/trading` and Okedi/Amara to `/dashboard`. |
| Persona API | `server/index.ts` mounts `/api/personas` behind `isAuthenticated`. `GET /subprofile/active` returns `{ activeSubprofile, details }`; `POST /subprofile/switch` returns `{ success, activeSubprofile, details, message }`. The client checks that the returned `activeSubprofile` matches the requested value. `authClient.get` unwraps a top-level own `data` property, but these persona responses have none. |
| Identity lifecycle | `useAuth.ts` uses the shared `AUTH_QUERY_KEY` and the verified `/api/auth/user` session. `AuthProvider` handles cross-tab logout by clearing the QueryClient; cross-tab login only invalidates the auth query for revalidation. No auth-owned identity generation or settled-transition state exists. `PersonaProvider` reacts to authentication status rather than verified user-ID changes; DAO and other direct async consumers have no common identity generation. |
| DAO membership contract | `GET /api/users/my-daos` returns `{ success, data: { daos, total, limit, offset } }`; `authClient.get` unwraps that to `{ daos, total, limit, offset }`. `DaoProvider` uses a global storage key, maps malformed success to an empty list, chooses a primary/first DAO, and accepts storage-event values without current-membership validation. Server resource and operation authorization remains separate. |
| Amara API and routing | `authClient.get` unwraps `data` for portfolio, vaults/pools and forecast; the component subsequently reads `.data` from those unwrapped payloads. Exposures, risks and yields return top-level fields. More importantly, `server/routes.ts` registers `GET /api/dashboard/:persona` during `registerRoutes`; `server/index.ts` calls `registerRoutes` before later mounting Amara at `/api/dashboard`. The generic route handles the Amara one-segment paths first and returns 400 for values such as `portfolio`, so the Amara router is not reached for those requests. This is a verified route-order collision, not a remaining hypothesis. |
| Morio scope | `client/src/components/MorioProvider.tsx` accepts `userId` and `daoId` but does not use them. `MorioFloatingChat` is separate from that context, stores its history under global `morio_messages`, and posts to `/api/morio/respond` without a DAO ID. Other Morio chat components accept an explicit DAO ID, but are not wired through this provider. |
| Existing test coverage | The client source inventory contains 32 `*.test.*` files, including `utils/__tests__/authClient.test.ts`, DAO type tests, and navigation primitive tests; no PersonaProvider, DaoProvider, App route-resolver, GlobalNav/MobileNav, or YukiProvider tests were found in that inventory. The server inventory contains 209 test files; it includes `server/__tests__/deprecatedYukiRedirect.test.ts` and route-discovery tests, but no direct persona subprofile, Amara mount-order, or dashboard selected-DAO route tests were found in the targeted search. Root tests use Vitest (`npm test` → `vitest run`). |

### Phase 0 test-design conclusions

- Add client tests for a centralized environment resolver/URL builder, direct URL precedence without preference mutation, explicit-switch success/failure, invalid environment handling, and Home behavior for the seven scenarios in `docs/mtaa-acceptance-criteria.md`.
- Add focused PersonaProvider and DaoProvider tests for server response normalization, malformed-success versus empty-success versus request failure, account changes, namespaced storage, storage events, and late responses.
- Extend `authClient.test.ts` for composed caller/timeout abort signals and abort-versus-auth/network errors. Add consumer tests for identity-scoped keys and stale results in Amara, activity, Okedi and Yuki.
- Add server route tests proving Amara endpoints are reached before the generic persona dispatcher and retain their actual response contracts; add persona switch contract tests and selected-DAO invalid/revoked membership tests.
- Keep authorization tests distinct: membership-list validation restores a saved selection; each DAO resource request and operation independently enforces backend authorization.

## 1. Decisions to carry into implementation

### Route intent outranks persisted environment

Use the following resolution order:

1. A direct, recognized environment URL is authoritative:
   - `/trading` means Yuki, regardless of the stored `activeSubprofile`.
   - `/dashboard?environment=okedi` means Okedi.
   - `/dashboard?environment=amara` means Amara.
2. `/dashboard` with no `environment` query means Mtaa Home, regardless of the persisted environment.
3. The persisted subprofile remembers the last explicit environment choice and supplies the selector's stored/preferred state only. It never redirects `/dashboard` or overrides an explicit URL.
4. An unknown `environment` query value must not fall through to the stored environment. Render a deliberate invalid-environment state or return the user to Home with an explanation.
5. Returning to Home does not clear or rewrite the last explicit environment preference.
6. One shared route resolver and URL builder owns environment parsing and URL construction. Components must not independently assemble environment URLs.

The two `/dashboard?environment=...` values use the existing `/dashboard` path and are proposed query conventions, not current behavior. Confirm them before implementation. This plan does not propose a new `/amara` path.

### User-selected switch versus direct URL

- **Switcher action:** call the existing `switchSubprofile` endpoint; wait for its successful response to confirm the requested subprofile; only then navigate. If the API fails or returns a different subprofile, keep the current route and show the existing error feedback.
- **Direct recognized URL:** render the URL-selected environment; do not redirect to or mutate the persisted preference. A bookmark, refresh, shared URL, or browser-history navigation is not an explicit switcher action.
- **Invalid environment URL:** never mount Home and an environment dashboard together. Show a deliberate invalid-route state or navigate to Home with an explanation.
- **Switch confirmation UX:** no interactive confirmation dialog was found in `GlobalNav`, `PersonaModeSelector`, or `PersonaProvider`. The current confirmation is the server response (`activeSubprofile` must match). Preserve the one-step switch; do not add a modal. The separate `PersonaSelector` is a registration selection flow, not a switch confirmation.

### Selected DAO has explicit lifecycle states

Keep membership-load state separate from DAO-selection state. The two state contracts remain small and independent:

**Membership:** `{ status: "loading" }`; `{ status: "ready"; daos: Dao[] }`; or `{ status: "error"; error: Error }`. Only `ready` with an empty list means no memberships.

**Selection:** `{ status: "none" }`; `{ status: "loading"; daoId }`; `{ status: "authorized"; daoId }` after validation against the current user's successfully loaded membership list; or `{ status: "invalid"; daoId; reason }` for a missing, revoked, inaccessible, or not-found selection. Here, `authorized` is only a client-side selection-validation result, not a durable grant. The backend must authorize every resource read and operation independently.

- A failed membership request is an error state, never the first-run community-discovery state.
- A stale saved selection is discarded after a successful membership response; it does not select the first remaining DAO.
- With no valid saved selection, start with no selected DAO. Do not silently choose `daos[0]`, a “primary” DAO, or `user.currentDaoId` until that field's intended preference semantics are verified.
- Restoring a saved ID and accepting a cross-tab ID require a successful current-user membership-list validation. A URL DAO ID is navigation intent and must also be validated against current membership; it is not authorization. Every subsequent DAO-resource request and operation remains subject to backend authorization, including after client selection validation.
- Home may show the membership list without a selected community. Entering a DAO workspace is explicit.

## 2. File-by-file workstreams

Each row gives the current behavior, target behavior, layer, and dependency. File references are repository-relative.

### Environment and Home routing

| File / symbol | Current behavior | Proposed change | Layer / dependency |
|---|---|---|---|
| `client/src/App.tsx` — `/dashboard`, `/trading`, legacy redirects | `/dashboard` renders `PersonalizedDashboard`; `/trading` is an existing protected Yuki trading route; `/dashboard/yuki`, `/dashboard/trading`, and `/yuki-dashboard` redirect to `/trading`. | Make `/dashboard` without a query render a minimal Mtaa Home entry shell. Resolve `environment=okedi|amara` explicitly within the existing `/dashboard` route after owner approval. Keep `/trading` as Yuki. Keep all existing legacy redirects. Do not build the six Home data sections in this state/routing phase. | Frontend. Depends on route-contract approval, the identity/consumer foundation, and the DAO selection contract. |
| `client/src/utils/environmentRoutes.ts` — proposed shared resolver and URL builder | No environment-specific route resolver or URL builder was found in the client source search; route selection and switch navigation are currently spread across `App`, `GlobalNav`, and dashboard logic. | Add one small helper that resolves the current route to Home/Okedi/Yuki/Amara or invalid, and builds each environment URL. `App`, desktop/mobile navigation, and explicit switch actions must use it; direct URL resolution must not call the preference API. | Frontend; use this as the only environment URL contract. |
| `client/src/components/dashboard/PersonalizedDashboard.tsx` — `currentPersona`, `loadDashboardData`, switch menu | Chooses `activeSubprofile ?? inferred persona ?? okedi`; calls `/api/dashboard/${currentPersona}`; renders Okedi, Yuki or Amara. Its dropdown switches server state but does not itself navigate. | Stop using this as the `/dashboard` router. Retire the inference fallback and legacy generic request from Home. Preserve environment dashboard components as explicit destinations: Okedi under the approved `/dashboard?environment=okedi` query, Amara under `/dashboard?environment=amara`, Yuki at `/trading`. Keep existing component behavior until each is moved deliberately. | Frontend; depends on Home route and environment resolver. |
| `client/src/hooks/useDashboardPersona.ts` — `detectPersona` | Fetches persona data and chooses a dashboard using account age, balance, DAO count, roles and unlocked features. | Remove it from environment selection. Search for any remaining consumer before deletion. If product later wants recommendations, expose them as optional suggestions with a distinct type; never use the result to set route, active environment or Yuki state. Do not remove the backend persona-data API in this workstream. | Frontend. Required call sites are `PersonalizedDashboard.tsx` and `contexts/YukiProvider.tsx`. |
| `client/src/contexts/persona-context.tsx` — `PersonaProvider`, `refreshSubprofile`, `switchSubprofile` | Stores three values (`okedi`, `yuki`, `amara`) in server `activeSubprofile` and global localStorage keys; initial local value can render before server refresh. Its refresh effect is keyed to authentication status, not verified user ID. Switch waits for the server response and verifies the returned value. | Retain API compatibility and one environment-preference owner. Validate stored values and key local cache by authenticated user. Expose a route-independent preference; the route resolver wins during rendering. Reject stale refresh/switch completions after an identity change. Do not synchronize direct URL navigation to the server. Do not add `home` to the server enum: Home is a route, not a persisted subprofile. | Frontend; current server switch API retained. |
| `client/src/components/GlobalNav.tsx` — `handlePersonaQuickSwitch` | Waits for `switchSubprofile`; Yuki goes to `/trading`, Okedi and Amara both go to `/dashboard`. Error leaves route unchanged and shows a toast. | Use the shared route resolver/URL builder and one explicit switch action. On confirmed switch, route Okedi/Amara to the approved explicit query and Yuki to `/trading`; Home has its own entry and does not call the subprofile API. Preserve the existing failure toast and no-dialog behavior. | Frontend. |
| `client/src/components/PersonaModeSelector.tsx` and `client/src/components/settings/PersonaTab.tsx` | Selector calls `switchSubprofile` but does not navigate; settings displays the active subprofile. | Route every explicit environment switch through the same shared action and URL builder; direct navigation remains read-only with respect to the preference. Keep settings preferences scoped to the selected environment. Preserve existing inline error/loading feedback. | Frontend. |
| `client/src/components/PersonaSelector.tsx` | Separate registration-time choice posts to `/api/personas/select`; does not call `switchSubprofile`. | Keep this signup flow intact for compatibility. Verify its backend meaning before treating it as environment state; it must not later override an explicit URL or Home. No endpoint changes in this plan. | Frontend/API contract inspection only. |
| `client/src/contexts/YukiProvider.tsx` and `client/src/components/trading/YukiDashboard.tsx` | Yuki dashboard mounts `YukiProvider`; provider calls `useDashboardPersona()` and writes the inferred result into `useYukiStore.activePersona`. | Set Yuki workspace state from the explicit `/trading` route/environment, not inference. Bind the WebSocket lifecycle and store reset to authenticated `userId`; close the old socket and clear user-owned state on identity change/unmount. | Frontend. Depends on identity-bound async/cache lifecycle. |

### DAO context and persistence

| File / symbol | Current behavior | Proposed change | Layer / dependency |
|---|---|---|---|
| `client/src/contexts/dao-context.tsx` — `STORAGE_KEY`, `refreshDaos`, `pickDefaultDao`, storage listener | Uses global key `mtaa_dao_selected_dao_id`; fetches `/api/users/my-daos` through `authClient.get`, which unwraps `data`, so the provider receives `{ daos, total, limit, offset }`. Its weak parser maps an unknown successful shape to `[]`; request failure also retains an empty list alongside an error. It selects primary/first membership by default; late responses have no identity-generation guard; storage events copy values without membership validation. | Keep the endpoint and validate its unwrapped response. Never collapse an unexpected successful payload or failed request into successful-empty. Keep membership and selection as separate state machines; use a user-scoped key; validate restored IDs after a successful current-user membership response; do not auto-select the first DAO. Apply cross-tab selection only when the key belongs to the current identity and membership validation succeeds. Guard async writes with the auth-owned identity generation plus a local request generation for in-account DAO changes. | Frontend only for client parsing/state; server authorization remains authoritative for each resource and operation. |
| `client/src/components/DaoContextSelector.tsx` | Hides selector when `selectedDao` is falsy; can make no selection, loading, failure and inaccessible state look the same. `selectDao` immediately writes state and navigates. | Render explicit loading/error/no-selection/client-validated/invalid variants. Require current membership-list validation before changing selected state and route. Show community identity and role only after validation; do not show treasury values whose units are not verified. Backend authorization remains required on every subsequent request/action. | Frontend. |
| `client/src/components/DaoSwitcher.tsx` | Uses `routeDaoId || selectedDaoId`; if neither resolves, it falls back to `daos[0]`. It displays a treasury balance and calls `selectDao` before navigating. | Remove first-DAO fallback. Treat route ID as pending until validated; do not mark it selected from the URL alone. Clear old DAO-scoped state before the route transition completes. Show a no-selection or inaccessible state rather than a different community. | Frontend. |
| `client/src/App.tsx` — provider construction and `client/src/components/MorioProvider.tsx` | Passes `user?.currentDaoId` to `DaoProvider` and to `MorioProvider`. `MorioProvider` accepts but does not use either `userId` or `daoId`; `MorioFloatingChat` maintains separate local state, stores messages under the global `morio_messages` key, and posts to `/api/morio/respond` without a DAO ID. Other Morio chat components accept an explicit `daoId`, but are not wired through this provider. | Do not model the current Morio provider as an independent selected-DAO owner. Before any Morio consumer migration, decide whether each DAO-aware Morio surface should receive the validated `DaoContext` selection; scope persisted chat by verified identity and DAO only if that behavior is approved. | Frontend/API contract inspection; no current provider-level DAO state was found. |
| `client/src/components/dashboard/OkediDashboard.tsx` — `activeDaoId`, load effect, payments effect, poller | Derives `activeDaoId` from context, dashboard data, or first DAO; dashboard fetch omits `daoId`; effects use local mounted flags but do not abort requests; periodic poll is not keyed to identity/DAO; a membership request error must not trigger first-run. | Remove implicit first-DAO/data fallbacks. Wait for successful membership state before deciding first-run. Pass the validated selected DAO ID to `getOkediDashboard`; use identity/DAO request tokens and cancellation for dashboard, payment and poll requests. Render prior data only if it matches the current user and DAO, otherwise clear before loading. Do not redesign the dashboard in this phase. | Frontend; selected-scope invalid-ID behavior requires the backend behavior in `server/services/dashboardService.ts` below. |
| `client/src/api/dashboardApi.ts` — `getOkediDashboard` | Calls `/api/v1/dashboard/okedi` without a `daoId` parameter. | Add a typed optional `daoId` and cancellation signal to the existing request helper, preserving the existing response body shape. Ensure the Okedi component supplies only a validated selection. | Frontend; endpoint already accepts `daoId`. |
| `server/services/dashboardService.ts` — `getOkediDashboard` | Invalid/unmatched `selectedDaoId` falls back to all memberships; broad catch returns a success-shaped zero/default dashboard. | For an explicitly supplied but unauthorized/non-member `daoId`, return an authorization/not-found status instead of all-DAO aggregation. Keep the existing success payload shape for valid requests. Separately ensure the UI can distinguish service failure from zero; do not silently treat the fallback as financial truth. | Backend behavior change, no new endpoint or success-payload schema. Required for strict DAO scoping. |

### Data isolation, account switching and request races

| File / symbol | Current behavior | Proposed change | Layer / dependency |
|---|---|---|---|
| `client/src/main.tsx` — QueryClient | Active QueryClient is created here with 5-minute stale time and no default query function. | Keep one active client. All auth/data cleanup must use `useQueryClient()` from this provider. Confirm no imperative code mutates a separate client exported by `client/src/lib/queryClient.ts`. | Frontend. |
| `client/src/hooks/useAuth.ts` and `client/src/contexts/auth-context.tsx` — auth lifecycle | `useAuth` reads the verified session through one constant auth query key. `applySignedOut` clears QueryClient state; cross-tab login invalidates only the auth query. No verified-user identity generation or transition-settled signal exists. | Make the auth lifecycle the single owner of identity transition state: expose verified `userId`, one `identityGeneration`, and whether the transition is settled through `AuthContext`. Increment/settle it for same-tab and cross-tab identity changes. Consumers observe this one generation; they must not invent independent account-generation counters. Broadcast no identity or authorization payload. | Frontend foundation; user/DAO request generations may still exist locally for in-account changes. |
| `client/src/hooks/useAuth.ts` — `applySignedOut` | Clears QueryClient and pins the auth query to signed-out state on logout/session invalidation. | Preserve logout clearing. Coordinate it with the auth-owned identity transition so private views are gated and the verified A→B change clears the old identity's private cache before new-user data is exposed. | Frontend; one identity generation only. |
| `client/src/lib/queryClient.ts` — `getQueryFn`, `apiRequest` | `getQueryFn` destructures only `queryKey`; neither helper accepts React Query's `AbortSignal`. | In the transport-cancellation phase, forward React Query's signal through generic `fetch`/`apiRequest`. Cancellation must stop the network request where possible, not only remove its observer. | Frontend; depends on the identity-transition foundation. |
| `client/src/utils/authClient.ts` — `authFetch` | `AuthRequestInit` accepts `RequestInit`; fetch uses an internal timeout controller and sets `signal: controller.signal`, overriding any caller signal. | In the transport-cancellation phase, compose caller cancellation with the timeout controller. A query cancel, identity transition or DAO switch must abort the request while preserving the existing timeout and token-refresh behavior. Test `AbortError` separately from network and auth errors. | Frontend; depends on the identity-transition foundation. |
| `client/src/pages/daos.tsx` — query and join/leave mutations | Query key is `['/api/v1/daos']`; join/leave invalidate only that key. | Use identity-scoped keys and cancel/refresh `DaoContext` after successful membership mutations. Do not infer empty membership if directory or membership call fails. | Frontend. |
| `client/src/pages/activity.tsx` — `unified-activity-feed` | Query key omits `userId`; parallel `Promise.allSettled` sources can produce a partial feed without a visible partial-state marker. | Include identity in the key; forward cancellation to each source; on identity change abort old requests and clear old feed; preserve source-level partial-failure metadata for the UI. | Frontend. |
| `client/src/components/dashboard/AmaraDashboard.tsx` — six queries | Query keys omit `userId`; several errors collapse to empty/zero display values. In addition, `authClient.get` unwraps a response's own `data` property: portfolio, vaults/pools and forecast therefore resolve to their inner payloads, while the component reads `.data` from those values. Exposures, risks and yields return top-level fields and are not unwrapped. The `/api/dashboard/*` Amara routes are currently intercepted by the earlier generic persona route (see route-order finding below). | After fixing route dispatch, align UI reads to the actual unwrapped payloads and add response-contract tests. Include identity in each key, enable only after authentication, forward `AbortSignal`, and render request errors separately from empty/zero. Forecast key includes its profile and DCA inputs as today. | Frontend plus a verified backend route-dispatch correction. |
| `client/src/components/dashboard/PersonalizedDashboard.tsx` — manual `/api/dashboard/:persona` request | Uses `apiRequest` in a `useEffect` with no request cancellation or identity/route generation check. | Remove from Home/environment routing. If retained for a legacy screen, guard by user ID and route/environment generation, pass abort signal and do not use it as an environment dispatcher. | Frontend. |
| `client/src/components/dashboard/OkediDashboard.tsx` — fetch and poll effects | Dashboard and community payments are manual async requests; mounted booleans prevent some post-unmount writes but do not abort or protect same-component account/DAO transitions. | Capture user ID, selected DAO ID and generation for each request; abort when any changes; discard late responses that do not match all captured scope values. Poll only the active user/scope and stop when it leaves. | Frontend. |
| `client/src/contexts/YukiProvider.tsx`, `client/src/stores/useYukiStore.ts` | WebSocket-backed Yuki state (portfolio, alerts, positions) is held in a module-global Zustand store with no user ID namespace. | Bind provider/socket lifecycle to verified user; close and reset on user change/sign-out. Reject messages from a closed/old socket generation. Avoid showing User A's store values after User B signs in. | Frontend. |

#### Required query-key conventions

Use typed tuples that preserve the existing endpoint and scope:

- Personal data: `['identity', userId, 'wallet', resource, ...params]`
- Environment data: `['identity', userId, environment, workspace, resource, ...params]`
- DAO data: `['identity', userId, 'okedi', 'dao', daoId, resource, ...params]`

Convert every call site to an explicit `queryFn` if the generic query function currently assumes `queryKey[0]` is the URL. Never pass user ID as an authorization parameter; it is a cache partition only. The server continues deriving identity from the authenticated session.

#### Account-change race protocol

1. The auth lifecycle owns and exposes the verified user ID, one identity generation, and transition-settled state. Same-tab and cross-tab transitions use the same source.
2. On transition, gate private views and clear old identity cache/provider state. Do not treat cancellation alone as proof that a response cannot complete.
3. Transport cancellation composes through React Query, `authClient`, direct requests and WebSockets.
4. Consumers capture the auth-owned `{ userId, identityGeneration }`; a DAO/environment consumer may add its own local request generation for context changes within that identity.
5. Before any React/Zustand/storage write, discard a completion whose captured identity generation or local context generation is stale.
6. Tests prove a late A response cannot update B's active provider, render, or storage key, including when cancellation occurs after response resolution.

The identity-generation mechanism is singular and auth-owned. Full stale-result protection is not complete until the consumer-migration phase covers direct requests, stores and sockets as well as React Query.

### Navigation, backend authorization and service boundaries

| File / symbol | Current behavior | Proposed change | Layer / dependency |
|---|---|---|---|
| `client/src/components/GlobalNav.tsx` | Top nav includes inferred-looking “persona” quick buttons and four generic categories. | Rename controls as environment entry/switch; link to the route resolver; keep global Home, Wallet, Activity, Notifications, Account/Security. Show DAO context only in Okedi-capable screens. | Frontend. |
| `client/src/components/mobile-nav.tsx` and `client/src/App.tsx` | Mobile nav maintains a separate route list. `GlobalNav` appears at `md`; mobile top bar remains below `lg`, so they overlap at tablet widths. | Use one route/capability source to render responsive variants; define one tablet owner and remove the overlap. Preserve each existing route as a menu/overflow item unless a separate migration approves deprecation. | Frontend. |
| `server/routes/v1/daos/_daoId/index.ts` — router middleware | DAO-scoped v1 subrouter applies `isAuthenticated`, DAO ID validation and `requireDAOMembership` before treasury/chat/governance/proposals/members/etc. | Retain this defense-in-depth boundary. Add tests that direct links and API requests for non-members/revoked members return 403/404. The client must still treat it as authoritative. | Backend already has checks; tests required. |
| `server/routes/v1/daos/_daoId/treasury/index.ts` and `treasury/security.ts` | Treasury router applies active-membership guard. `treasuryAdminGuard` separately looks up approved, non-banned membership and limits protected writes to admin/elder. | Preserve per-operation authorization and verify each surfaced action against its route. Do not grant UI capability from `DaoRole` alone. | Backend already has base/member and write guards; route-by-route tests required. |
| `server/routes/v1/daos/_daoId/proposals.ts`, `_daoId/governance.ts`, `_daoId/members.ts` | Proposal/governance/member routes have membership and role checks in inspected handlers; policies vary by operation. | Document operation-level capability mapping and test each direct handler. Do not assume one role set applies across all services. | Backend verification; implement only verified missing checks. |
| `server/routes/dashboard.ts` and `server/services/dashboardService.ts` | Authenticated dashboard endpoints; Okedi service checks membership for a supplied selected ID by searching the caller's memberships but falls back to all memberships when ID is not found. | Fix invalid explicit selected-ID behavior as specified above. Do not treat dashboard aggregation as the authorization check for DAO workspace APIs. | Backend required for strict dashboard scope; response shape unchanged. |
| `server/middleware/daoMembershipValidator.ts` — `requireDAOMembershipFromQuery` | A missing `daoId` in the query variant intentionally passes through as a global query. | Do not use this optional-query middleware as proof of DAO access. For every DAO-specific endpoint, ensure the route requires a DAO ID or explicitly implements a safe, identity-scoped aggregate. | Backend review/verification. |
| `server/routes.ts` legacy dashboard route and `server/index.ts` Amara mount | `GET /api/dashboard/:persona` is registered inside `registerRoutes` before `server/index.ts` later mounts Amara at `/api/dashboard`. The generic handler rejects one-segment Amara resource names (for example `portfolio`) with 400 before Express can reach the Amara router. The Amara dashboard UI also reads `.data` from payloads already unwrapped by `authClient` for portfolio, vaults/pools and forecast. | Add route tests and correct registration/dispatch so Amara resources reach the Amara router while `okedi|yuki|amara` continue to resolve to the generic dispatcher. Preserve API response bodies. Align the Amara UI with `authClient`'s unwrapped payload shape and test it. | Backend route-order correction and frontend response-contract correction are required. |

## 3. Cache, selection storage and cross-tab migration

### User-scoped key format

Use these versioned keys:

```text
mtaa_dao_selected_dao_id:v1:<encodeURIComponent(userId)>
mtaa_dao_active_subprofile:v1:<encodeURIComponent(userId)>
mtaa_dao_subprofile_details:v1:<encodeURIComponent(userId)>
mtaa_dao_subprofile_preferences:v1:<encodeURIComponent(userId)>:<environment>
```

Only IDs and non-sensitive display preferences belong in localStorage. Never persist membership authorization, balances, tokens, or server capability decisions there.

### Legacy keys

Current global keys include `mtaa_dao_selected_dao_id`, `mtaa_dao_active_subprofile`, `mtaa_dao_subprofile_details`, and `mtaa_dao_subprofile_preferences_<environment>`.

- Do **not** copy a legacy global DAO ID or subprofile value into whichever user happens to sign in first.
- At the approved migration point, remove the known global selected-DAO and environment keys without assigning their values to an account. This may reset a saved preference once, but prevents one user's choice being silently reused by another.
- Do not remove unrelated localStorage keys. Scope cleanup to the exact known keys.
- A user-scoped selection is read only after the current identity is verified and the membership response succeeds.

### Cross-tab behavior

- A selection written by User A uses A's namespaced key; other A tabs may observe the `storage` event and revalidate it against their current membership list before applying it.
- User B tabs ignore User A's namespaced key. A cross-tab auth login/logout event triggers server session revalidation; on a verified ID change, each tab runs the account-change race protocol.
- On a same-user DAO selection event, receiving tabs show a loading/transition state, clear or cancel the old DAO scope, validate the new ID, then apply it. Never trust `StorageEvent.newValue` as permission.
- If another tab changes accounts, an old tab must not keep rendering data from its old identity against the newly shared cookie session. Revalidate identity and clear scoped state before further requests.

## 4. Dependency order and review gates

| Phase | Deliverable | Files / work | Exit gate |
|---|---|---|---|
| 0. Contract characterization | Source characterization is complete; review findings and settle the proposed `/dashboard?environment=okedi|amara` convention. | Current deliverable: route and API contracts, auth transitions, DAO behavior, Morio scope, test inventory and this corrected dependency graph. | Owner reviews the findings; no implementation or test-pass claim is implied. |
| 1. Identity-transition foundation | One auth-owned identity mechanism exposes verified `userId`, one generation and transition-settled state; gate private views and clear old identity cache/state. | `useAuth.ts`, `auth-context.tsx`, QueryClient lifecycle. Do not add independent account-generation counters in providers. | Unit/integration tests prove same-tab and cross-tab A→B identity transitions are observable and old private cache is cleared. This phase alone does not claim pending direct requests cannot complete. |
| 2. Transport cancellation | Propagate and compose abort signals through query and authenticated transports. | `lib/queryClient.ts`, `authClient.ts`; add coverage to `utils/__tests__/authClient.test.ts`. | Query cancellation reaches the underlying request; caller abort, timeout, auth refresh and network failures remain distinguishable. |
| 3. Consumer migration | Migrate user-scoped consumers to identity-scoped keys and generation checks; guard direct requests, sockets and stores. | `dao-context.tsx`, `PersonaProvider`, Okedi, Amara, activity, `YukiProvider`/store and other verified user-scoped consumers. Include Morio only after its desired scope is approved. | Late prior-user completions cannot alter current cache, UI, local state, storage or socket-backed stores. |
| 4. DAO selection lifecycle and strict scope | Normalize membership response; implement separate membership/selection states, namespaced persistence and cross-tab validation; fix invalid selected-DAO fallback and Amara routing/contracts. | `dao-context.tsx`, `DaoContextSelector.tsx`, `DaoSwitcher.tsx`, `OkediDashboard`, `dashboardApi.ts`, `dashboardService.ts`, `server/routes.ts`, `server/index.ts`, `server/routes/amara.ts`. | Error is not empty; only successful empty means no memberships; invalid selection is distinct; no implicit first DAO; backend independently rejects unauthorized reads/writes; Amara resources reach their handlers with correct client payload reads. |
| 5. Environment route authority | Central resolver/URL builder and shared explicit switch action; remove inferred routing; direct URLs never mutate server preference. | `App.tsx`, `PersonalizedDashboard.tsx`, `GlobalNav.tsx`, `PersonaModeSelector.tsx`, `PersonaTab.tsx`, `PersonaProvider`, `useDashboardPersona.ts`, `YukiProvider.tsx`, shared routing module. | Direct URL wins without preference mutation; invalid environment cannot mount Home plus an environment; Home remains Home; failed switch does not navigate; successful explicit switch aligns server preference and route. |
| 6. Navigation compatibility | One route metadata source and responsive desktop/tablet/mobile presentation; preserve legacy redirects. | `App.tsx`, `GlobalNav.tsx`, `mobile-nav.tsx`, existing route-active helper. | No tablet overlap; all routes in migration map remain reachable; environment/community context is visible and accessible. |
| 7. Minimal Home entry shell | Route separation only; existing navigation links, no unified money aggregation or broad visual redesign. | New minimal `MtaaHome` component plus `App.tsx`; no financial data joins in this phase. | `/dashboard` opens Home for all users; environment surfaces remain directly reachable; Phases 1–6 pass. |
| 8. Home information architecture and visual redesign | Deferred separate feature after state foundation is accepted. | New Home sections and data contracts from the existing product blueprint. | Separate approval and scope; pass data-state/financial acceptance criteria before release. |

Phase 2 depends on Phase 1; Phase 3 depends on Phases 1–2. Phase 4 depends on the identity and transport foundations and relevant consumer migration. Phase 5 depends on the identity, DAO and API contracts. Phases 6–7 depend on route ownership; Phase 8 remains deferred and separately approved. Each phase has its own focused tests before the next phase begins.

## 5. Testing plan

### Environment and routing

- `/trading` opens Yuki when stored preference is Okedi or Amara.
- `/dashboard` with no environment query opens Home when stored preference is each of Okedi, Yuki and Amara.
- Explicit Okedi/Amara query opens that environment and wins over a conflicting stored preference.
- Direct environment URLs do not call the subprofile-switch endpoint or mutate the saved preference; this also holds for refresh, bookmarks, browser history and shared links.
- The centralized URL builder emits the same supported URL for every desktop/mobile switch control; invalid query values cannot render Home and an environment dashboard together.
- Successful switch updates persisted preference and navigates to matching destination.
- Failed/invalid/mismatched switch response leaves the current route unchanged and reports the error.
- Home never writes `home` to the legacy three-value subprofile API.
- Signup `PersonaSelector` remains separate and cannot silently force an environment route.
- Legacy dashboard aliases continue to redirect to `/trading`.

### DAO lifecycle

- Membership loading, successful zero membership, successful one/multiple membership, membership failure, stale saved ID, revoked member, inaccessible DAO deep link, and not-found DAO each render distinct expected states.
- Membership failure never displays first-run create/community-discovery onboarding as though the list were empty.
- A saved or explicit DAO selection becomes client-validated only after the current user's successful membership-list response confirms it; every resource and operation is still authorized by the backend.
- When a saved ID is invalid, clear it; do not substitute the first or primary DAO.
- Two DAOs with distinct balances/proposals prove selected DAO changes every scoped query and no previous DAO result appears under the new label.
- DAO directory join/leave mutations refresh both directory and membership context; revoked membership removes private scoped cache.

### Identity, request races and multi-tab

- Auth transition tests prove one generation and settled signal across same-tab login/logout and cross-tab revalidation; providers do not maintain independent identity generations.
- User A signs out while membership/dashboard requests are pending; User B signs in before they resolve. Late A results must not affect B's store, query cache, storage or UI.
- Repeat for direct `useEffect` requests and Yuki WebSocket messages, not only React Query.
- Login in another tab triggers revalidation; when identity changes, all tabs cancel/clear private state before rendering new-user data.
- Same-user DAO selection updates another tab only after membership validation; another user's key is ignored.
- Legacy global DAO key is never migrated to a different identity.
- Transport tests prove that cancelling a React Query request aborts the underlying network request; an already-resolved response is still rejected by generation/scope checks.
- Ensure a late auth refresh/switch response cannot restore the prior user's subprofile after account change.

### Seven personas and data states

Run the seven scenarios from `docs/mtaa-acceptance-criteria.md`: new individual/no DAO; one ordinary member; multi-DAO member; admin; trader/no DAO; investor/no DAO; advanced multi-environment user. For each, include populated, true-zero, empty, loading, failed, stale and partial data where the relevant source supports it. Add readonly, treasury operator, unauthorized and revoked membership checks.

### Authorization

- Direct calls to selected DAO routes return the server's 401/403/404 as appropriate, independent of client menu visibility.
- Membership-list selection validation is not reused as a backend authorization grant; test resource reads and writes independently, including revoked membership.
- Confirm `requireDAOMembership` continues to require approved, non-banned membership on DAO-scoped v1 routes.
- Verify treasury write guards and proposal/member role checks per operation.
- An invalid `daoId` on `/api/v1/dashboard/okedi` must not broaden to all memberships; valid `daoId` preserves the existing success payload.
- Amara route integration tests prove `/api/dashboard/portfolio`, `/exposures`, `/risks`, `/yields`, `/vaults-pools` and `/forecast` reach the Amara router instead of the earlier generic persona handler; assert actual `authClient`-unwrapped payloads and UI field reads.
- Test DAO ID changes while an authorized request is in flight; no old response may render under the new DAO.

### Responsive and regression coverage

Test configured desktop, tablet and mobile breakpoints; navigation parity, keyboard/screen-reader operation, DAO switch control, direct route refresh and browser back/forward. Keep full dashboard visual redesign tests for Phase 8 rather than coupling them to the state work.

## 6. Verified backend authorization baseline and limits

The inspection verified these positive controls:

- `server/routes/v1/daos/_daoId/index.ts` applies `isAuthenticated`, DAO ID validation and `requireDAOMembership` to its DAO-scoped subrouters.
- `server/middleware/daoMembershipValidator.ts` checks approved membership and non-banned status for parameter-scoped membership.
- `server/routes/v1/daos/_daoId/treasury/index.ts` applies its own membership guard. `treasury/security.ts` performs a separate current membership/role lookup for admin/elder-only writes.
- Proposal, governance and member route files contain operation-level membership/role checks; those policies differ by action.

Verified scope issue, not a demonstrated cross-user authorization bypass:

- `server/services/dashboardService.ts` accepts a selected DAO ID by searching the authenticated user's memberships, but an unmatched explicit ID falls back to all of that user's memberships. This violates strict selected-community scoping and should become a non-success response without changing the success payload contract.

Additional verification needed before declaring all actions protected:

- `requireDAOMembershipFromQuery` intentionally passes when `daoId` is absent, so each endpoint using that variant must define whether a global aggregate is safe.
- Check each surfaced DAO write against its specific backend role/capability policy. Do not infer complete authorization coverage from the router-level membership gate.
- Add and run route tests for the verified Amara/generic-dispatch collision before implementation is considered complete.

This is a focused implementation-plan inspection, not a full security audit. No unverified route is described as exploitable or as fully protected.

## 7. Migration, compatibility and rollback

### Compatibility

- Keep all current success response bodies and existing API paths. The selected-DAO correction may return an existing-style 403/404 for an explicitly invalid selection instead of an aggregate success response.
- Keep `/api/personas/subprofile/active` and `/switch` payloads unchanged; Home remains outside their enum.
- Keep current DAO URLs and IDs. Do not remove `DaoLayout`, legacy static DAO routes, wallet routes, environment pages, or the three legacy Yuki redirects in this phase.
- Keep registration `/api/personas/select` behavior isolated until its contract is verified.
- Preserve `currentDaoId` as an auth/profile field until its `DaoProvider` default/preference semantics are verified; the current `MorioProvider` does not use it.

### Rollback

1. Route and state changes are isolated behind the new explicit resolver. A rollback restores the old dashboard dispatcher while leaving old routes available; it must not restore automatic selection as a silent fallback in the new Home route.
2. Query-key changes create new cache entries; cache is disposable. On rollback, clear identity/private query caches and do not rehydrate cross-user data.
3. The storage migration does not copy legacy values. Rollback may read the legacy key only for the same verified identity if product explicitly approves that behavior; otherwise users reselect a community.
4. Do not roll back backend authorization or selected-DAO validation to an aggregate fallback. If that behavior blocks valid users, fix input/membership resolution rather than restoring broader data scope.
5. If any identity-race or scope-isolation test fails, block rollout and retain the current route behavior behind the feature branch/flag until corrected.

## 8. Implementation approval checklist

- [x] Approve `/dashboard?environment=okedi|amara` as the environment landing convention, with no-query `/dashboard` reserved for Home.
- [ ] Approve no implicit DAO selection when no saved selection or explicit DAO URL exists.
- [ ] Approve discarding rather than migrating global legacy DAO/environment storage values.
- [ ] Confirm whether any DAO-aware Morio surfaces should follow `DaoContext`; the current MorioProvider does not use its `daoId` prop.
- [ ] Confirm no interactive environment-switch confirmation dialog is intended; current flow is one-step with server confirmation.
- [ ] Approve the limited backend change for invalid explicit `daoId` handling in the Okedi dashboard service, preserving success payload shape.
- [ ] Approve the Amara route-dispatch correction and UI alignment to `authClient`'s unwrapped response payloads.
- [ ] Approve one auth-owned identity generation and the separate identity-foundation, transport-cancellation and consumer-migration phases.
- [ ] Confirm direct URLs render an environment without mutating the server preference; only explicit switcher actions persist a new preference.
- [ ] Keep broad Home UI/data aggregation deferred until state, routing, cache and authorization tests pass.

No implementation or tests have been run as part of this planning deliverable.
