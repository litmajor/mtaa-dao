# Mtaa Visual Implementation Plan

## 1. Executive summary

This plan translates the approved visual and interaction specifications into independently reviewable implementation workstreams. It does not authorize implementation.

The repository already has:

- A shared semantic token and environment-accent foundation.
- Shared `Button`, `Card`, `Badge`, `Tabs`, `Table`, `Money`, financial-context and operational-state primitives.
- Mtaa Home, Okedi, Yuki and Amara surfaces.
- Desktop/mobile route and environment navigation.
- Deposit and withdraw UI inside the existing Wallet ramp dialog.
- Deposit and withdrawal API families with partial or staged lifecycle evidence.

The safest implementation approach is to migrate the shared shell and visual states first, then migrate Mtaa Home, Wallet and the environment surfaces in separate workstreams. Do not combine navigation, Home redesign and funding lifecycle changes in one change.

## 2. Design ambiguities resolved

### 2.1 Home primary actions

The primary Home information hierarchy is:

1. Personal Resources.
2. Attention.
3. Recent Activity.

The primary action set should contain no more than four actions:

- Open Wallet.
- Deposit.
- Withdraw.
- View Activity.

Send, Receive, Request Payment, Bill Split and Escrow are contextual actions. They may appear in Wallet or in Home only when:

- A verified account exists.
- Setup/KYC/provider readiness is known.
- The user has a relevant obligation or task.

Discoverable setup-required actions remain visible but do not become operational controls until prerequisites are satisfied.

### 2.2 Deposit and Withdraw

Deposit and Withdraw are distinct operations.

- Deposit: the existing Wallet ramp dialog in receive mode.
- Withdraw: the existing Wallet ramp dialog in send mode.
- Send: P2P transfer dialog/panel.
- Receive: external deposit/ramp or internal P2P/payment-link receipt; these are not one unified operation.

Deposit and Withdraw do not require dedicated frontend routes. Implementation should reuse the existing dialog and ramp mode state.

### 2.3 Withdraw eligibility

Discoverability and eligibility are separate:

- Users may discover Withdraw without completed 2FA/PIN.
- Opening Withdraw must explain prerequisites.
- The withdrawal API requires 2FA and then PIN.
- 2FA/PIN requirements belong in the workflow, not in global navigation.

### 2.4 Activity

Activity is `/activity`, not a new desktop route or a Wallet-only route.

- Desktop: link from Home and the existing top-level navigation/registry.
- Mobile: retain Activity in the bottom navigation.
- Wallet: Activity remains a linked destination and account/transaction context.

### 2.5 Responsive breakpoints

Tailwind breakpoint evidence:

- `sm`: 640px.
- `md`: 768px.
- `lg`: 1024px.
- `xl`: 1280px.
- `2xl`: 1536px.

Current ownership:

- GlobalNav is visible at `md` and MobileNav top/bottom is hidden at `md`.
- Therefore the mobile and desktop headers do not overlap.
- The tablet interval may still be crowded.

## 3. Source-to-design mapping

### 3.1 Global shell

| Source | Current behavior | Desired visual behavior | Reuse | Required change |
|---|---|---|---|---|
| [GlobalNav.tsx](../client/src/components/GlobalNav.tsx):96 | 64px desktop nav, main categories, environment switch, DAO selector and account controls | One coherent shell; reduce tablet crowding; preserve route and DAO context | `Button`, semantic environment aliases | Navigation presentation and tablet density |
| [mobile-nav.tsx](../client/src/components/mobile-nav.tsx):52 | Mobile top/bottom nav and More overlay | Five-item bottom nav and accessible More menu | `Button`, `Badge`, environment aliases | Mobile spacing, focus management and content priority |
| [navigationRegistry.ts](../client/src/config/navigationRegistry.ts):64 | Shared desktop/mobile metadata | Preserve route metadata; no new route or registry | Existing registry | Add only visual presentation metadata if explicitly needed |
| [environmentRoutes.ts](../client/src/utils/environmentRoutes.ts) | Shared route resolver/URL builder | No change | Existing resolver | None unless visual state needs current environment |
| [PersonaModeSelector.tsx](../client/src/components/PersonaModeSelector.tsx):1 | Inline environment switching/registration-style presentation | Preserve switch semantics and server confirmation | Existing switch action | Visual presentation only |

Dependencies:

- Identity-transition state.
- Environment route resolver.
- DAO context.
- Existing no-overlap Phase 2 navigation tests.

### 3.2 Mtaa Home

| Source | Current behavior | Desired behavior | Reuse | Required change |
|---|---|---|---|---|
| [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx):98 | Six slate-card sections and independent queries | Three-level visual hierarchy with primary, secondary and discovery regions | `FinancialContext`, state primitives, `Money` | Layout and section action hierarchy |
| [PersonalizedDashboard.tsx](../client/src/components/dashboard/PersonalizedDashboard.tsx):12 | Route dispatcher for Home/environments | Preserve route authority | Existing resolver | No route logic change |
| [MtaaHome.test.ts](../client/src/components/dashboard/MtaaHome.test.ts):68 | Existing Home state tests | Add layout-independent state tests for Deposit/Withdraw discovery and funding readiness | Existing test conventions | Tests only unless a component contract changes |

Dependencies:

- Wallet account API.
- Yuki portfolio API.
- Wallet activity/payment/ramp APIs.
- Notification API.
- DAO membership state.
- Feature availability.

### 3.3 Personal Resources

| Source | Current behavior | Desired behavior | Reuse | Required change |
|---|---|---|---|---|
| [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx):114 | Wallet accounts and CEX holdings in separate subregions | Preserve separation; improve visual hierarchy and freshness | `FinancialContext`, `FinancialFreshness`, `Money` | Presentation and missing-currency handling |
| [balance.ts](../server/routes/v1/wallets/balance.ts):70 | Wallet account balances include currency/lastUpdated | Show source and as-of context | Existing API contract | Frontend formatting only |
| [Money](../client/src/components/ui/money.tsx):24 | Null-safe, zero-safe monetary primitive | Preserve | Existing primitive | No change unless visual class migration is required |

### 3.4 Attention and activity

| Source | Current behavior | Desired behavior | Reuse | Required change |
|---|---|---|---|---|
| [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx):146 | Notifications, alerts and selected-DAO proposals | Prioritize urgent text and source-specific partial state | State primitives | Layout and action hierarchy |
| [activity.tsx](../client/src/pages/activity.tsx):97 | Unified transaction feed | Desktop entry remains `/activity` | Existing page | No route change |
| [useNotifications.ts](../client/src/hooks/useNotifications.ts):203 | Identity-scoped unread notifications | Preserve stale/error behavior | Existing hook | UI mapping only |

### 3.5 Obligations and shared finance

| Source | Current behavior | Desired behavior | Reuse | Required change |
|---|---|---|---|---|
| [payment-requests.tsx](../client/src/pages/payment-requests.tsx):38 | Sent/received request screens | Home shows only pending role-aware summaries | Existing API/status patterns | Summary mapping |
| [bill-split.tsx](../client/src/pages/bill-split.tsx):35 | Shared bill totals and global owed calculation | Display current-user share only | FinancialContext | Summary contract |
| [escrow.tsx](../client/src/pages/escrow.tsx):42 | Escrow list and role/status UI | Payer/payee/dispute attention, never personal cash | FinancialContext/Escrow scope | Summary contract |
| [recurring-payments.tsx](../client/src/pages/recurring-payments.tsx):1 | Scheduled payment UI | Next obligation with currency and status | Existing API | Summary mapping |

Dependencies:

- Role-aware API/normalization may be required behind the UI. These are implementation dependencies, not route changes.

### 3.6 Wallet workspace

| Source | Current behavior | Desired behavior | Reuse | Required change |
|---|---|---|---|---|
| [wallet.tsx](../client/src/pages/wallet.tsx):537 | Direct balance and Send/Add-funds actions | Account header with Deposit/Withdraw/Send/Receive | `Money`, `FinancialContext`, state primitives | Visual layout and action labels |
| [wallet.tsx](../client/src/pages/wallet.tsx):771 | Ramp dialog combines Deposit/Withdraw tabs | Preserve existing dialog; add lifecycle clarity | Existing Tabs/Dialog | State copy and provider status |
| [StablecoinWalletPanel.tsx](../client/src/components/wallet/StablecoinWalletPanel.tsx):200 | Receive/send ramp quote and initiation | Preserve and add pending/processing/failure presentation | Existing mutations | UI state presentation |
| [deposits.ts](../server/routes/v1/wallets/deposits.ts):52 | Deposit pending ledger state | Surface pending/settled/failed/cancelled independently | Existing API | UI mapping |
| [withdrawals.ts](../server/routes/v1/wallets/withdrawals.ts):210 | Staged `pending_2fa → pending_pin → processing` | Preserve staged eligibility and status | Existing API | UI state copy |

Dependencies:

- Provider availability/configuration.
- Account/currency support.
- KYC/2FA/PIN prerequisites.
- Provider settlement and cancellation contracts.

### 3.7 Environment shells

| Source | Current behavior | Desired behavior | Reuse | Required change |
|---|---|---|---|---|
| [OkediDashboard.tsx](../client/src/components/dashboard/OkediDashboard.tsx):1839 | No-community/selection guidance | Shared shell and selected-community context | Card/Badge/State primitives | Visual shell consistency |
| [YukiDashboard.tsx](../client/src/components/trading/YukiDashboard.tsx):230 | Dense dark operational header/workspaces | Preserve density; consolidate shared controls/tables | Existing environment accent, Table/Badge/State | Shell presentation and overflow |
| [AmaraDashboard.tsx](../client/src/components/dashboard/AmaraDashboard.tsx):140 | Observed NAV and forecast distinction | Preserve; improve shell consistency | Existing tabs, FinancialContext | Visual shell presentation |

### 3.8 Design system

Reuse:

- [theme-variables.css](../client/src/styles/theme-variables.css)
- [tailwind.config.ts](../tailwind.config.ts)
- [money.tsx](../client/src/components/ui/money.tsx)
- [financial-context.tsx](../client/src/components/ui/financial-context.tsx)
- [fintech-states.tsx](../client/src/components/ui/fintech-states.tsx)
- [button.tsx](../client/src/components/ui/button.tsx)
- [card.tsx](../client/src/components/ui/card.tsx)
- [badge.tsx](../client/src/components/ui/badge.tsx)
- [tabs.tsx](../client/src/components/ui/tabs.tsx)
- [table.tsx](../client/src/components/ui/table.tsx)

Potential missing primitives:

- Canonical page/workspace header.
- Canonical funding timeline.
- Compact financial scope/source/as-of row.
- Mobile bottom/action bar.
- Canonical section shell using semantic tokens rather than slate classes.

These additions require separate review and are not part of the visual audit by implication.

## 4. Workstreams

### A. Global shell and navigation

Scope:

- Refine desktop header, environment switch and account/notification controls.
- Preserve route and breakpoint ownership.
- Preserve DAO context only in relevant scope.

Likely files:

- [GlobalNav.tsx](../client/src/components/GlobalNav.tsx)
- [mobile-nav.tsx](../client/src/components/mobile-nav.tsx)
- [navigationRegistry.ts](../client/src/config/navigationRegistry.ts)
- [phase2-navigation.test.ts](../client/src/components/phase2-navigation.test.ts)

Dependencies:

- Environment resolver.
- DAO context.
- Identity state.
- Accessibility behavior.

Acceptance:

- No duplicate headers.
- Route and environment switching unchanged.
- DAO selector remains contextual.
- Tablet header does not clip or overflow.

Regression risks:

- Route active states.
- Login/logout.
- Environment switch failure.
- DAO selection.

Tests:

- Existing Phase 2 navigation tests.
- Add tablet DOM width/overflow smoke tests.

Exclusions:

- No route or environment-state changes.

### B. Mtaa Home visual hierarchy

Likely files:

- [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx)
- [MtaaHome.test.ts](../client/src/components/dashboard/MtaaHome.test.ts)
- Shared state primitives.

Scope:

- Primary/secondary layout.
- Personal Resources and Attention prominence.
- Activity and obligations grouping.
- Environment/service discovery placement.

Acceptance:

- No section is equal-weight at the top.
- Mobile priority order is preserved.
- Existing data states remain independent.

### C. Personal Resources

Likely files:

- [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx)
- [money.tsx](../client/src/components/ui/money.tsx)
- [financial-context.tsx](../client/src/components/ui/financial-context.tsx)

Dependencies:

- Wallet account API.
- Yuki portfolio API.
- Missing-currency semantics.

Acceptance:

- Personal and CEX scope separate.
- Genuine zero and missing value distinct.
- Stale/partial/failure labels explicit.

### D. Home Attention and Activity

Likely files:

- [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx)
- [activity.tsx](../client/src/pages/activity.tsx)
- [useNotifications.ts](../client/src/hooks/useNotifications.ts)
- State primitives.

Acceptance:

- Partial and stale sources are text-supported.
- Activity destination remains `/activity`.
- No unauthorized DAO proposal appears.

### E. Obligations/shared-finance summaries

Likely files:

- [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx)
- Payment Request/Bill Split/Escrow pages or summary components.

Dependencies:

- Role-aware API/normalization work may be required outside this visual plan.

Acceptance:

- No gross bill/escrow amount becomes personal debt.
- Pending, sent/received and settled states distinct.

Exclusions:

- Backend contract redesign.

### F. Wallet workspace navigation/account header

Likely files:

- [wallet.tsx](../client/src/pages/wallet.tsx)
- Wallet layout/components.
- [navigationRegistry.ts](../client/src/config/navigationRegistry.ts)

Acceptance:

- Deposit/Withdraw/Send/Receive prominent near account header.
- Independent service entries remain discoverable.
- Account/currency context remains visible.

### G. Deposit/Withdraw lifecycle UI

Likely files:

- [wallet.tsx](../client/src/pages/wallet.tsx):771-790
- [StablecoinWalletPanel.tsx](../client/src/components/wallet/StablecoinWalletPanel.tsx)
- [deposits.ts](../server/routes/v1/wallets/deposits.ts)
- [withdrawals.ts](../server/routes/v1/wallets/withdrawals.ts)
- Funding state primitives/tests.

Acceptance:

- No pending funding becomes settled balance.
- Deposit state includes pending/processing/settled/failed/cancelled as supported.
- Withdraw state includes pending 2FA/PIN/processing/settled/failed/cancelled as supported.
- Setup, provider, 2FA/PIN and cancellation states are explicit.

Do not claim reserved/locked balance until source evidence is added.

### H. Environment shell consistency

Likely files:

- [OkediDashboard.tsx](../client/src/components/dashboard/OkediDashboard.tsx)
- [YukiDashboard.tsx](../client/src/components/trading/YukiDashboard.tsx)
- [AmaraDashboard.tsx](../client/src/components/dashboard/AmaraDashboard.tsx)
- Shared shell/state primitives.

Acceptance:

- Existing routes and authority unchanged.
- Environment accent is non-critical.
- Yuki density is retained.
- Amara observed/projection distinction retained.

### I. Mobile navigation and More

Likely files:

- [mobile-nav.tsx](../client/src/components/mobile-nav.tsx)
- [phase2-navigation.test.ts](../client/src/components/phase2-navigation.test.ts)

Acceptance:

- 5-item bottom navigation.
- More menu accessible.
- Focus trap/return.
- Environment/account/profile access preserved.

### J. Tablet and desktop responsive verification

Likely files:

- Global nav.
- Mtaa Home.
- Wallet.
- Yuki.
- Amara.
- Okedi.

Viewports:

- 320px.
- 375px.
- 768px.
- 1024px.
- 1280px.
- 1536px.

Acceptance:

- No horizontal overflow for primary content.
- Yuki essential controls remain visible.
- Tablet header no clipping.
- Mobile bottom bar no form obstruction.

### K. Visual/accessibility verification

Likely files:

- Shared UI primitives.
- Global/Home/Wallet/environment surfaces.
- Test configuration.

Acceptance:

- Browser screenshots are actual if produced.
- Contrast is measured if claimed.
- Keyboard/focus tests pass.
- Reduced motion remains active.

## 5. Dependency graph

```mermaid
flowchart TD
  A[Baseline/test inventory] --> B[Global shell]
  A --> C[Financial primitives]
  C --> D[Personal resources]
  C --> E[Obligations]
  B --> F[Mtaa Home shell]
  D --> F
  E --> F
  B --> G[Wallet shell]
  C --> G
  G --> H[Deposit/Withdraw UI]
  B --> I[Environment shells]
  B --> J[Mobile/More]
  F --> K[Visual regression]
  G --> K
  I --> K
  J --> K
```

## 6. Recommended implementation order

1. Baseline and test inventory.
2. Global shell/navigation visual correction.
3. Shared section/financial-state presentation.
4. Mtaa Home hierarchy.
5. Personal Resources presentation.
6. Attention and Activity presentation.
7. Wallet account header and navigation.
8. Deposit/Withdraw lifecycle UI.
9. Obligations/shared-finance summaries.
10. Environment shell consistency.
11. Mobile/More accessibility.
12. Tablet/desktop visual verification.
13. Browser visual regression.

Parallel work:

- A can proceed with C.
- C can proceed independently of E.
- H should follow G and C.
- I can follow B.
- J follows B and I.
- K follows stable F/G/I/J.

## 7. Test strategy

### Baseline tests

- Phase 2 navigation.
- Mtaa Home tests.
- Money and financial primitive tests.
- Yuki/Amara shell tests.
- Environment routing tests.
- DAO context/selection tests.
- Identity and auth tests.

### Focused component tests

- Home section rendering and conditional priority.
- Wallet account header and funding actions.
- Deposit/Withdraw dialog state.
- Missing currency/missing balance behavior.
- StatusBadge unknown/pending behavior.
- Stale/partial/error/empty states.

### Navigation regression

- Desktop/mobile breakpoint ownership.
- Active route.
- Environment switching.
- DAO selector.
- More menu keyboard behavior.
- Return to Home.

### Identity/environment/DAO scope

- No stale private data.
- No wrong DAO results.
- No environment inference.
- No stale funding state across accounts.

### Funding tests

- Deposit pending.
- Deposit settled.
- Deposit failed/cancelled.
- Withdrawal pending 2FA/PIN.
- Withdrawal processing.
- Withdrawal failed/cancelled.
- No balance credit or spend claim until source proves settlement.
- Provider uncertain initiation.

### Browser visual

No visual baseline is currently checked in. Browser-level verification needs a separate browser/test setup and should not be claimed from source/tests alone.

## 8. Baseline and change control

The worktree already contains many unrelated modified and untracked files. Planning did not alter them.

Existing lint/typecheck commands:

- `npm run typecheck:root`
- `npx eslint <changed-files>`
- `npx vitest run <focused-files>`
- `git diff --check`

TypeScript and lint can run in the background after implementation work. Full suites should follow targeted tests only.

## 9. Risk register

| Risk | Impact | Mitigation |
|---|---|---|
| Funding states imply available-balance changes | Critical | Keep status separate; require authoritative account/provider state |
| Home becomes too dense | High | Limit above-fold content and primary actions |
| Tablet global nav clips | High | Measure 768–1023px and compact environment controls |
| Yuki tables overflow | High | Add responsive table/container tests |
| Okedi stale DAO data remains | Critical | Preserve identity/DAO guards |
| Mobile More loses focus | High | Add focus trap/return tests |
| Environment accent changes status meaning | High | Keep status tokens independent |
| Missing currency becomes generic | Critical | Preserve unavailable behavior |
| Browser visual regressions | High | Add actual screenshot baseline |

## 10. Acceptance criteria

- Only approved workstream scope changes.
- No route/API/identity/DAO behavior changes.
- Home shows Personal Resources and Attention first.
- Deposit/Withdraw are discoverable and eligibility-aware.
- Pending funding is not presented as settled balance.
- Wallet/Activity/DAO scopes remain separate.
- Mobile and desktop navigation preserve routes.
- Yuki essential controls remain visible.
- Amara observed/projection separation remains.
- Typecheck and targeted lint pass.
- `git diff --check` passes.

## 11. Deferred work

- Browser visual regression setup.
- Full WCAG audit.
- Real provider SDK integration.
- Balance reservation/hold contract.
- Canonical invoice UI.
- Savings persistence UI.
- Messaging route mount.
- Amara dedicated route.
- Broad Home redesign after shell foundation.

No implementation has been authorized by this plan.
