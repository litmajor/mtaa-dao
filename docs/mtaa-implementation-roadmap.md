# Mtaa Experience Architecture Implementation Roadmap

**Execution status:** This roadmap captures the original planning baseline. Verified implementation updates and current status are recorded in the Okedi lifecycle addendum below; the phases above remain planning guidance unless explicitly marked complete.

**State/routing prerequisite:** Before implementing these product workstreams, follow the dependency order in `mtaa-state-routing-implementation-plan.md`: identity-transition foundation → transport cancellation → consumer migration → DAO selection/scope → environment route authority. Only an explicit environment switcher action updates the persisted subprofile; direct environment URLs render their target without mutating that preference.

## Phase 0 — Baseline and contract characterization

- **Files involved:** `client/src/App.tsx`; `client/src/contexts/persona-context.tsx`; `client/src/hooks/useDashboardPersona.ts`; `client/src/contexts/dao-context.tsx`; `client/src/components/dashboard/PersonalizedDashboard.tsx`; `client/src/components/dashboard/OkediDashboard.tsx`; `server/routes/dashboard.ts`; `server/routes.ts`; `server/routes/amara.ts`; `server/services/dashboardService.ts`; `server/api/week1_dashboard.ts`.
- **Existing components affected:** route tree, providers, dashboard data helpers and DAO selector.
- **New components required:** none.
- **API dependencies:** Existing routes only; capture actual response shapes and route registration order.
- **Migration risks:** Existing consumers depend on environment-inferred dashboard behavior; DAO-list endpoints have distinct contracts, and the current consumer depends on `authClient.get` unwrapping the direct endpoint envelope; the generic dashboard dispatcher is confirmed to intercept Amara resource routes.
- **Tests:** Contract tests for DAO-list shapes; route-resolution tests for `/api/dashboard/portfolio` and `/api/dashboard/:persona`; current deep-link smoke tests; snapshot the existing persona-switch flow.
- **Definition of done:** A reviewed inventory lists each existing route, consumer, auth guard, response shape and migration owner. No API contract is assumed from comments alone.

## Phase 1 — Explicit environment and community context

- **Files involved:** `client/src/contexts/persona-context.tsx`; `client/src/hooks/useDashboardPersona.ts`; `client/src/contexts/dao-context.tsx`; `client/src/components/DaoContextSelector.tsx`; `client/src/components/dashboard/PersonalizedDashboard.tsx`; `client/src/App.tsx`.
- **Existing components affected:** provider tree, dashboard dispatch, environment switches, community selector.
- **New components required:** optionally a typed `EnvironmentSwitcher` if existing controls cannot be reused; do not create a second environment state provider.
- **API dependencies:** Existing `/api/personas/subprofile/active` and `/api/personas/subprofile/switch`; existing DAO-list response; `/api/v1/dashboard/okedi?daoId=`.
- **Migration risks:** Home is not in the existing subprofile enum; old localStorage keys; old API errors; selected DAO can be stale or invalid; current inference must not remain as fallback.
- **Tests:** No auto-switch for account age/balance/DAO changes; server-confirmed switch and failure behavior; account switch clears context; stored DAO validates; cross-tab state; direct community deep link.
- **Definition of done:** `/dashboard` without explicit environment renders Home; environment changes require user action; context has one owner; selected DAO is validated and scoped.

## Phase 2 — Shared navigation and route compatibility

- **Files involved:** `client/src/App.tsx`; `client/src/components/GlobalNav.tsx`; `client/src/components/mobile-nav.tsx`; route-aware active-state helpers; environment and DAO selectors.
- **Existing components affected:** authenticated navigation and navigation menus.
- **New components required:** shared route/capability registry and responsive navigation presentation only if no existing registry can represent these links.
- **API dependencies:** Existing auth, notification and feature-availability data.
- **Migration risks:** Current global/mobile route lists disagree; overlap between `md` and `lg`; legacy URLs and feature gates; changing menu ownership can hide working routes.
- **Tests:** Route table parity; tablet widths on both sides of breakpoint; keyboard and screen-reader navigation; all listed legacy redirects; Home and environment entry from every size.
- **Definition of done:** one source of route/capability metadata feeds desktop/tablet/mobile, with no overlapping duplicate header and no removed deep links.

## Phase 3 — Mtaa Home foundation and personal sections

- **Files involved:** `client/src/components/dashboard/PersonalizedDashboard.tsx`; `client/src/components/dashboard/OkediDashboard.tsx` (split/reuse only where appropriate); `client/src/api/dashboardApi.ts`; `client/src/pages/activity.tsx`; wallet UI/data helpers; `client/src/contexts/dao-context.tsx`.
- **Existing components affected:** existing `/dashboard`, activity feed, wallet summaries and DAO first-run state.
- **New components required:** `MtaaHome`; section components for Personal Resources, Money Activity, Attention, Community Involvement, Service Discovery and Environment Entry; common section loading/error/empty/stale states. Exact filenames are implementation choices.
- **API dependencies:** Existing wallet transaction/balance sources, notification route, DAO directory/membership source, current feature service and environment routes. No new aggregate endpoint is assumed.
- **Migration risks:** Okedi dashboard fallback zeros; heterogeneous currency totals; partial Activity sources currently omitted; Home must work with zero DAOs; feature gates can mislead if treated as route availability.
- **Tests:** User with no DAO; successful empty vs failure; genuine zero vs missing; partial activity; stale source; community membership counts; service availability classifications.
- **Definition of done:** Home is useful for all seven acceptance personas, each section is independently resilient, and no fabricated financial values appear.

## Phase 4 — Okedi progression and strict DAO scoping

- **Files involved:** `client/src/components/dashboard/OkediDashboard.tsx`; `client/src/components/DaoContextSelector.tsx`; `client/src/pages/daos.tsx`; `client/src/pages/create-dao.tsx`; relevant `client/src/pages/dao/*`; `client/src/api/dashboardApi.ts`; `server/services/dashboardService.ts` only if required to correct semantics while preserving current payload contract.
- **Existing components affected:** first-run state, directory/join/create flow, overview, treasury, governance, members, settings and contextual navigation.
- **New components required:** community discovery/first-run UI only where no existing page can be composed; explicit role/capability-aware action presentation.
- **API dependencies:** `/api/v1/daos`, join/leave routes, `/api/v1/users/my-daos` or normalized `/api/users/my-daos`, `/api/v1/dashboard/okedi?daoId=`, existing DAO child routes.
- **Migration risks:** current `showFirstRun`/`FirstRun` not rendered; DAO context collapses malformed successful payloads to an empty list; selected DAO query omitted; invalid selection falls back to all memberships in service; per-DAO authorization not inferable from client role.
- **Tests:** zero/one/multiple memberships; revoked membership; pending invitation; selected DAO changes every scoped query; unauthorized members cannot invoke admin/treasury actions; personal balance never changes with DAO selection.
- **Definition of done:** stage experience follows relationship/capability; community data carries and validates one `daoId`; first-run/discovery is reachable; backend remains authoritative for all protected operations.

## Phase 5 — Yuki and Amara environment shells

- **Files involved:** `client/src/pages/trading.tsx` (actual import target); `client/src/components/trading/YukiDashboard.tsx`; `client/src/components/dashboard/AmaraDashboard.tsx`; `client/src/api/yukiApi.ts`; `server/routes/v1/yuki/index.ts`; `server/routes/amara.ts`; `server/index.ts`.
- **Existing components affected:** trading, exchange markets, DeFi, strategy builder, Amara portfolio/exposure/risk/yield/forecast views.
- **New components required:** shared environment shell/workspace navigation if Phase 2 does not provide it; query-level error/stale states for Amara.
- **API dependencies:** Existing Yuki v1 APIs, exchange account setup, Amara `/api/dashboard/*` resource endpoints, feature flags.
- **Migration risks:** Amara is embedded, not a dedicated frontend route; `/api/dashboard/:persona` currently intercepts Amara resource paths, and portfolio/vaults/forecast UI reads do not match `authClient.get`'s unwrapped payloads; some Amara queries default to empty/zero and omit errors; CEX and forecast data may be stale or partial.
- **Tests:** Trading without DAO membership; connected vs disconnected exchange; partial exchange/account failure; Amara no portfolio vs request failure; forecast assumptions labeled; preserved trading execution and strategy deep links.
- **Definition of done:** users can enter each environment explicitly without a DAO; actual holdings and forecasts are visually/data-contract distinct; failed queries do not become zero.

## Phase 6 — Shared design system adoption and responsive verification

- **Files involved:** `client/src/styles/theme-variables.css`; `client/src/styles/design-tokens.ts` and token modules; `client/src/components/ui/*`; GlobalNav/MobileNav; four dashboard/workspace surfaces.
- **Existing components affected:** common controls, tables, financial values, states, environment navigation and theme.
- **New components required:** only missing shared status/financial primitives identified during Phase 0.
- **API dependencies:** None beyond existing feature/data state.
- **Migration risks:** hard-coded colors, light/dark regressions, semantic colors overloaded by environment accents, mobile density.
- **Tests:** visual regression in light/dark; contrast and keyboard checks; desktop/tablet/mobile; empty/error/stale/gated states; no horizontal overflow in Yuki tables.
- **Definition of done:** common tokens govern shared interactions and states; environment personalities use semantic aliases; existing themes and user-selected theme remain functional.

## Phase 7 — Release and compatibility gates

- **Files involved:** all migrated routes/components plus the route, contract, accessibility and end-to-end test suites.
- **Existing components affected:** all authenticated user navigation and environment entry points.
- **New components required:** none unless a specific acceptance criterion remains unmet.
- **API dependencies:** all existing endpoints used by Home and environments; production feature configuration.
- **Migration risks:** stale caches after switching identity/community, route ordering differences in deployed server, hidden feature flags, unsupported legacy URLs.
- **Tests:** full seven-persona matrix in `mtaa-acceptance-criteria.md`; deployed route probes; no access leakage across users/DAOs; old-link compatibility; no unresolved blocking errors.
- **Definition of done:** all critical acceptance criteria pass, route compatibility is documented, observability distinguishes real zero from request failure, and product owner accepts any new URL convention.

## Phase dependencies

Phase 0 characterization and review precede implementation. The state/routing prerequisite above is sequential: identity foundation, transport cancellation, then consumer migration; no consumer migration is considered complete until stale completions are rejected. Product workstreams below may then proceed where dependencies do not conflict. Route dispatch and the Amara response contract must be corrected and tested before Amara data is relied on.

## Original planning assignment boundary

At the time this roadmap was first written, no source changes, API/schema changes, migrations, dependency changes, capability claims, route deletion, or unapproved Amara path were made. Later implementation changes are recorded below.

## Okedi lifecycle implementation update

The following source-verified backlog reconciles the prior Okedi lifecycle assessment with current contracts. It separates confirmed defects from contract gaps that still need product or backend clarification.

### Prioritized backlog

| Priority / lifecycle journey | Existing behavior and verified root cause | Layer, dependencies and impact | Smallest safe slice and acceptance criteria | Status |
|---|---|---|---|---|
| **P0 — Governance: cast a valid vote** | `OkediDashboard` can create a synthetic placeholder when it has no proposal; it reads `myDAOs[].proposals`, while the scoped dashboard API provides `activeProposals`. The modal sends `{ voteType, votingPower }`, but the route accepts `{ vote }` with `yes/no/abstain`. The route checks DAO ownership but previously did not require `active` status or an open start/end window. | Frontend + backend. Existing explicit DAO selection and the parent approved/non-banned membership guard are prerequisites and remain authoritative. Invalid UX makes the vote path fail; missing server checks could accept stale or closed proposals. | **Selected:** open only an actual active proposal for the selected DAO; translate `for/against/abstain` to the server's `yes/no/abstain` contract; have the server reject non-active, not-yet-open, expired, malformed-window and cross-DAO votes. Never supply client voting power. | Implemented in this slice; focused tests added. |
| **P0 — Governance: one vote per member, including anonymous requests** | The route stored `userId: 'guest'`, lacked proposal/user uniqueness, and ran duplicate checks outside transactions. | Backend + database/privacy contract. Added authenticated-only anonymous ballots with a keyed claim; legacy `guest` ballots block new anonymous voting for the affected proposal. Migrations enforce authenticated uniqueness and anonymous claim uniqueness. | Database and transaction-backed at-most-once voting across V1, legacy emoji, poll and Telegram paths, with concurrent, duplicate, eligibility, window, cross-DAO and retry tests. | Implemented; 14 focused tests pass. Database migration application and live PostgreSQL concurrency verification remain environment-blocked. |
| **P1 — Contributions: understand DAO participation amounts** | The client summed paged mixed-currency records and labeled them KES. | Frontend/accounting presentation. The ledger now returns full-ledger, per-currency/per-status summaries and each row shows its actual currency. | No cross-currency total is presented; the UI labels record totals by currency and status and distinguishes the ledger from treasury balance. | Implemented in server/client; database-backed API verification remains blocked by unavailable PostgreSQL. |
| **P1 — Formation: enforce creator eligibility** | `create-dao.tsx` called a nonexistent V1 route; deployment did not call eligibility or record success. | Frontend + backend authorization/saga. Preflight now uses the mounted handler; deployment checks eligibility inside the same transaction and records successful creation once. | Direct API calls are rejected when ineligible; eligible creation is recorded; retry metadata prevents duplicate saga creation. | Implemented; PostgreSQL-backed DAO tests could not run because `localhost:5432` refused connections. |
| **P1 — Membership: inspect an invitation** | `/api/invitations/:token/details` was missing. | Frontend + backend. Added authoritative token lookup and transactional accept/reject with expiry, recipient and state checks. | Valid, expired, revoked, rejected and already-used states are distinguished; accept/reject require authentication and create approved membership exactly once. | Implemented; database-backed route verification remains blocked by unavailable PostgreSQL. |
| **P1 — Accountability: persist contribution audit evidence** | `logConsolidatedAuditEvent` swallowed insert failures, so contribution success could be returned without durable audit evidence. | Backend/accounting audit durability and idempotency. Audit insert failures now throw, contribution routes return explicit audit-failure responses, direct recording carries an idempotency key, and a migration adds a DAO/idempotency uniqueness index. | Successful direct or M-Pesa contribution responses require the audit insert to succeed; retries resolve the existing record instead of duplicating it. | Implemented; live DB verification remains blocked. |

### Unverified assumptions and shared root causes

- The dashboard membership middleware already requires an approved, non-banned membership. This slice does not change membership eligibility or DAO selection.
- The vote route persists voting power as `1`; no role-weighted voting rule is established by the current contract. The client therefore no longer submits a claimed voting power.
- `quorumRequired` is an integer field, but the selected dashboard contract does not supply normalized quorum participation data. The modal must not predict a passing/failing outcome when that information is unavailable; final decision/quorum rules remain backend-owned.
- The DAO eligibility route mismatch and absent deploy-time policy/creation-tracker calls are confirmed; they require a separate deployment-saga change.
- Only invitation token-details lookup is missing; existing accept/reject server routes are present.
- Contribution audit insert failures are confirmed to be swallowed, but the correct durable-write behavior requires a transaction/outbox decision.

### Implemented slice: proposal voting contract and open-window enforcement

- The Okedi dashboard now opens only a real, active proposal from the explicitly selected DAO, with valid proposal timestamps and vote counts. The synthetic proposal fallback is removed.
- The dashboard API includes proposal DAO identity, start/end timestamps, vote breakdown, proposer identity and type so the modal uses source data.
- The modal sends the server's `vote` field with `yes/no/abstain`; client-supplied voting power is removed. Outcome prediction is withheld when quorum data is unavailable.
- The vote route checks proposal ownership, active status, start/end window and existing vote before insertion. It continues to rely on the parent approved-member guard and server-assigned unit voting power.
- No database schema, dependency, deposit/withdrawal, wallet, KotaniPay, Yuki, Amara or environment-switch changes were made for this slice.
- Focused test files: `server/__tests__/proposal-voting-lifecycle.test.ts`, `client/src/api/proposalVotingApi.test.ts`, and the selected-DAO proposal contract assertion in `server/__tests__/dao-scope-phase4.test.ts`. Test/check results are recorded in the delivery summary for this implementation.

