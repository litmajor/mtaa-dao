# Mtaa Visual and Interaction Design Specification

## 1. Design principles

Mtaa should feel like one connected financial platform, not a collection of dashboards.

1. **Identity and scope are visible.**
   Personal wallet, linked exchange, DAO treasury, escrow and forecast values never share an unlabeled total.

2. **One shell, different work surfaces.**
   Global navigation and semantic tokens are shared. Okedi, Yuki and Amara may specialize density and accent while retaining the same platform conventions.

3. **Hierarchy before density.**
   Home uses a few high-priority regions. Wallet and environment workspaces may become dense only where that density is meaningful.

4. **Status has text and icon support.**
   Color never carries loading, success, warning, danger, stale or missing meaning alone.

5. **Missing and zero are different.**
   Missing/invalid values render unavailable. Genuine numeric zero renders zero with a successful source state.

6. **Actions are context-aware.**
   Send, Receive, Deposit, Withdraw, Escrow and Bill Split remain explicit operations. Setup, eligibility and authorization are handled before or inside the workflow.

## 2. Existing implementation facts

Verified:

- [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx):24 uses local slate-card sections and direct Tailwind classes.
- [GlobalNav.tsx](../client/src/components/GlobalNav.tsx):96 owns desktop global navigation from `md`.
- [mobile-nav.tsx](../client/src/components/mobile-nav.tsx):52 and [mobile-nav.tsx](../client/src/components/mobile-nav.tsx):86 use `md:hidden` for mobile headers and bottom navigation.
- [GlobalNav.tsx](../client/src/components/GlobalNav.tsx):170 provides environment switch controls.
- [wallet.tsx](../client/src/pages/wallet.tsx):537-550 exposes direct Deposit and Withdraw buttons.
- [wallet.tsx](../client/src/pages/wallet.tsx):771-790 exposes a ramp dialog with Deposit/Withdraw tabs.
- [OkediDashboard.tsx](../client/src/components/dashboard/OkediDashboard.tsx):1839-1845 has no-community-selected guidance.
- [YukiDashboard.tsx](../client/src/components/trading/YukiDashboard.tsx):230-300 uses dense operational controls and direct slate/blue/rose classes.
- [AmaraDashboard.tsx](../client/src/components/dashboard/AmaraDashboard.tsx):140-160 separates observed NAV and forecast-oriented content.

The repository has:

- Semantic CSS variables in [theme-variables.css](../client/src/styles/theme-variables.css):84-102.
- Phase 6.2 environment aliases and Tailwind mappings.
- Shared `Button`, `Card`, `Badge`, `Table`, `Tabs`, `Money`, `FinancialContext`, `FinancialFreshness`, `EmptyState`, `ErrorState`, `LoadingState`, `PartialState`, `StaleState`, `GatedState`, `UnauthorizedState` and `SuccessState`.

Not verified:

- Browser-level contrast.
- Real tablet viewport screenshots.
- Visual focus-return behavior for the mobile More menu.
- Complete WCAG audit.

## 3. Global platform shell

### Desktop

The global header should contain:

```text
[Mtaa] [Home] [Wallet] [Community] [Account]  [Environment menu] [Notifications] [Profile]
```

Contextual:

- DAO selector appears only when a community/DAO workspace is active or available.
- Theme control remains a small account-level utility.
- Workspace navigation appears below or within the page shell.

Desktop rules:

- Sticky header height: 64px.
- Maximum content width: existing `max-w-7xl` / 80rem where appropriate.
- Main body starts below the header.
- Notifications, environment and account controls remain visible.
- DAO context appears only where community scope is meaningful.

Active state:

- Route-aware `aria-current="page"`.
- Selected environment uses `data-environment` and environment aliases.
- Environment accent never replaces success/warning/danger/info.

### Tablet

- Keep the same four global destinations.
- Collapse environment labels into a menu or icon control.
- Hide nonessential profile labels.
- Keep selected DAO context compact.
- Use workspace tabs instead of permanent sidebars.

Avoid increasing the header height or adding a second mobile header.

### Mobile

Recommended primary bottom navigation:

```text
Home | Wallet | Activity | Community | More
```

Top bar may show:

- DAO context if applicable.
- Notifications.
- Profile/account shortcut.

More menu:

- Environment switch.
- Payment Requests.
- Bill Split.
- Recurring payments.
- Escrow.
- Settings/security.
- Service discovery.

Mobile rules:

- Bottom bar is fixed, not sticky.
- Reserve safe-area and bottom-page padding.
- Keep touch targets at least 44px.
- More menu uses `role="dialog"`, `aria-modal`, Escape close, focus trap and trigger-focus restore.
- Bottom navigation does not cover forms or primary actions.

## 4. Mtaa Home visual hierarchy

### Above the fold

Desktop:

```text
Header: Good morning / Mtaa Home

Primary row
[Personal Resources]                         [Attention]
- personal accounts by currency
- linked exchange state
- setup/stale/failure labels
- Open Wallet
- Open Yuki if linked exchange exists

                                             - pending notifications
                                             - pending obligations
                                             - selected-DAO proposals
                                             - View Attention
```

Mobile:

```text
Mtaa Home

Personal Resources
Attention
Primary actions
Recent Activity
Obligations
Community
Environment Entry
Service Discovery
```

### Primary actions

The primary action row is derived from readiness:

- Open Wallet.
- Send.
- Receive.
- Deposit.
- Withdraw.
- Request Payment.
- View Activity.

Deposit/Withdraw eligibility:

- Account/currency selected.
- Setup/KYC requirements satisfied.
- Supported provider/rail available.
- Withdrawal 2FA/PIN complete.

Discoverability and eligibility are separate. A service may remain discoverable even if setup is required.

### Personal Resources

Use a two-column resource card or two clearly separated subregions:

1. Personal wallet accounts.
2. Linked exchange holdings.

Never use a combined unlabeled financial total.

Currency rows:

- Currency name.
- Available balance.
- Pending/locked label if supplied.
- Source label.
- As-of timestamp/freshness.

Missing values:

- Display "Unavailable."
- Never display `0`.

Genuine zero:

- Display `0` with currency and a successful source state.

### Attention

Attention is the first urgency surface.

Each item should include:

- Text title.
- Source.
- State.
- Optional timestamp.
- Destination.

Use explicit status text. Do not rely on amber/red alone.

Partial or stale attention should identify unavailable sources.

### Recent Activity

Desktop:

- Compact table/list.
- Source icon.
- Description.
- Amount/currency.
- Status.
- Relative timestamp.

Mobile:

- One-column list.
- Highest-priority status text visible.
- Tap opens the existing Activity detail.

Loading, empty and failure states remain independent.

### Obligations and Shared Finances

This section is separate from personal resources:

- Payment Requests: sent/received and status.
- Bill Split: current-user share, paid and outstanding.
- Recurring: next date and amount/currency.
- Escrow: payer/payee/dispute state.
- Invoices only after a verified ordinary-user route exists.

No gross Bill Split or escrow amount is shown as personal spendable money.

### Community

Zero memberships:

- Discovery/create copy.
- Browse DAOs action.

One membership:

- Community name.
- Membership role.
- Open community action.

Multiple memberships:

- Short list.
- Explicit selection.
- No implicit fallback.

No DAO treasury figures without selected-community scope and backend authorization.

### Environment Entry

Use three compact entries:

- Okedi: community and governance.
- Yuki: markets and execution.
- Amara: portfolio intelligence and projections.

Use environment accent for the small entry accent. Use success/warning/danger from semantic status tokens.

### Service Discovery

Progressively disclosed after primary content:

- Category.
- Route or setup action.
- Implementation/status state.
- User setup/eligibility state.

Do not show placeholder routes as Available.

## 5. Wallet workspace

### Overview

Above the fold:

- Selected account.
- Currency balances.
- Available/pending/locked distinctions if provided.
- Deposit.
- Withdraw.
- Send.
- Receive.

Deposit and Withdraw remain prominent contextual actions near the balance/account header.

Send and Receive remain distinct operations.

### Account selector

The account selector should show:

- Account label.
- Currency.
- Available and pending amounts only if supplied.
- Account/setup state.

No account should imply a USD value unless a verified valuation exists.

### Deposit

Flow:

1. Account/currency selection.
2. Provider/payment-method selection.
3. Amount.
4. Limits/readiness.
5. Initiate.
6. Pending confirmation.
7. Processing/settled/failed/cancelled state.

Pending deposits must not increase available balance unless authoritative account state confirms it.

Verified UI entry:

- Existing [wallet.tsx](../client/src/pages/wallet.tsx):771-790 ramp dialog.
- Deposit tab calls the receive mode.

Verified API family:

- `/api/v1/wallets/deposits/*`

### Withdraw

Flow:

1. Account/currency selection.
2. Provider/destination.
3. Amount and limits.
4. 2FA verification.
5. PIN verification.
6. Processing.
7. Settlement or failure/cancellation.

Do not claim that the amount is reserved or removed until source evidence establishes that balance effect.

Verified API family:

- `/api/v1/wallets/withdrawals/*`

### Independent services

Use contextual entry for:

- Activity.
- Payment Requests.
- Bill Split.
- Recurring Payments.
- Escrow.
- Vaults/Investments.

These should not become mandatory permanent Wallet tabs.

### Wallet workspace wireframe

```text
Wallet

[Selected account] [Deposit] [Withdraw] [Send] [Receive]
[Available] [Pending] [Locked] [Currency]

Overview
Accounts
Activity
Funding / transfers

Contextual services
- Payment Requests
- Bill Split
- Recurring Payments
- Escrow
- Vaults / Investments
```

## 6. Environment shell comparison

### Shared shell

All environments retain:

- Global Mtaa navigation.
- Identity/account access.
- Notifications.
- Theme.
- Environment switch.
- Current workspace title.
- Scope/context.

### Okedi

Purpose:

- Community-centered finance and governance.

Density:

- Calm and grouped.
- Generous spacing.
- Selected DAO context prominent.

Visual accent:

- Purple/Okedi environment alias.

Do not use environment accent to indicate DAO permission or financial status.

### Yuki

Purpose:

- Precise execution and market operations.

Density:

- Compact.
- Data-dense.
- Strong tables and chart hierarchy.
- Explicit freshness and risk.

Visual accent:

- Cyan/Yuki environment alias.

### Amara

Purpose:

- Editorial research and long-term analysis.

Density:

- Readable analytical sections.
- Observed facts separated from forecast.
- Source and generated-at metadata visible.

Visual accent:

- Pink/Amara environment alias.

### Home

Purpose:

- Personal command center.

Density:

- Moderate.
- Primary resources and attention before activity and secondary discovery.
- Neutral/primary environment accent.

## 7. Responsive layout

### Desktop

- 12-column logical grid.
- Maximum content width: existing 80rem/7xl pattern.
- Home:
  - 2-column primary region.
  - 2-column context region.
  - full-width service discovery at lower priority.
- Wallet:
  - account header.
  - 2-column overview.
  - workspace table/list below.
- Yuki:
  - dense 12-column grid.
  - fixed-risk controls remain visible.
- Amara:
  - editorial 1–2-column layouts.
  - forecast and actual observations remain in separate sections.

### Tablet

- 8-column logical grid.
- Global top navigation remains one header.
- Environment switch becomes compact.
- Wallet actions remain near the account header.
- Yuki uses horizontally scrollable tabs/workspaces and no hidden essential risk controls.
- Amara stacks at lower widths.

### Mobile

- 4-column logical grid.
- Bottom navigation: Home, Wallet, Activity, Community, More.
- Home sections stack:
  1. Personal Resources.
  2. Attention.
  3. Primary actions.
  4. Recent Activity.
  5. Obligations.
  6. Community.
  7. Environment entry.
  8. Service discovery.
- Wallet action buttons remain in a compact 2–4 action row.
- Tables transform to cards or horizontal scroll only if essential columns remain visible.
- Safe-area padding is required.

## 8. Interaction and state patterns

### Loading

- Scoped skeleton, not full-page replacement unless the entire workspace requires it.
- Loading text with `role=status`.
- Preserve unrelated sections.

### Empty

- State must derive from successful empty data.
- Explain the next action.
- Do not present empty as an error.

### Error

- `role=alert`.
- Text title and actionable message.
- Retry where the request can be retried.
- Do not show success colors or zero fallback.

### Partial

- Preserve successful sources.
- Label unavailable sources.
- "Partial data" text and icon.

### Stale

- Preserve prior values only with visible stale label and timestamp if known.
- Stale without timestamp says "Timestamp unavailable."

### Service states

- Available.
- Setup required.
- Requires permission.
- Feature gated.
- Temporarily unavailable.
- Not implemented.

### Pending financial transactions

- Initiated.
- Pending confirmation.
- Processing.
- Settled.
- Failed/cancelled.

Pending status must not imply settled value or available balance.

### Successful completion

- Explicit success text.
- Updated authoritative state/refetch.
- No fabricated optimistic amount.

## 9. Accessibility requirements

- Visible focus ring using `--semantic-focus-ring`.
- Logical tab order.
- Labels for icon-only controls.
- `aria-current="page"` for global/workspace navigation.
- `aria-expanded`, `aria-controls`, `aria-modal` for More.
- Focus trap and trigger-focus restoration for Mobile More.
- Status text accompanies icons and colors.
- Dialog title and description.
- Reduced motion support.
- Financial values use tabular numerals.
- Address/technical identifiers use monospace.
- Tables have captions or equivalent screen-reader structure.
- Horizontal scrolling must remain keyboard-accessible.

## 10. Component reuse and missing tokens

Reuse:

- `Button`.
- `Card`.
- `Badge`.
- `Tabs`.
- `Table`.
- `Money`.
- `FinancialContext`.
- `FinancialFreshness`.
- `EmptyState`.
- `ErrorState`.
- `LoadingState`.
- `PartialState`.
- `StaleState`.
- `GatedState`.
- `UnauthorizedState`.
- `SuccessState`.

Missing/shared additions should remain small:

- Canonical page/workspace shell.
- Financial scope/source/as-of row.
- Pending/failed/cancelled funding status presentation.
- Deposit/withdraw confirmation and state timeline.
- Compact workspace breadcrumb.
- Mobile bottom/action-bar primitive.

Do not add a duplicate token system or duplicate button/badge/tab implementations.

## 11. Implementation sequence

1. Reconcile global shell visual hierarchy.
2. Standardize Home section prominence and progressive disclosure.
3. Add Deposit/Withdraw prominent Wallet actions and state presentation.
4. Reuse financial context and state primitives.
5. Consolidate workspace headers and scope labels.
6. Implement environment accents only on the existing environment shells.
7. Verify mobile bottom navigation and More focus behavior.
8. Verify tablet and desktop compression.
9. Add browser-level visual/contrast tests.

No completed route/environment/identity/DAO behavior should be redesigned.

## 12. Acceptance criteria

- Home has clear above-the-fold Personal Resources and Attention.
- Recent Activity and obligations are visually below primary resources.
- Personal, CEX, DAO and escrow scope are visually distinct.
- Deposit/Withdraw are prominent, discoverable and eligibility-aware.
- Pending funding never becomes a settled balance.
- Missing and invalid values do not render zero.
- Environment accents do not override status semantics.
- Mobile uses a deliberate bottom/mobile hierarchy.
- More menu is accessible.
- Desktop/tablet/mobile navigation remains route-compatible.
- Loading, empty, partial, stale, gated and unauthorized states remain text-supported.
