# Mtaa Product Experience: Resolved Navigation and Home Architecture

## 1. Executive resolution

Mtaa is one authenticated platform with four product environments plus the Wallet and Account destinations:

- **Mtaa Home** is the personal command center.
- **Wallet** is the personal money and transacting workspace.
- **Okedi** is the community and collective-finance environment.
- **Yuki** is the CEX/DEX trading workspace.
- **Amara** is the investment intelligence environment.
- **Account** owns identity, security and preferences.

The resolved hierarchy is:

- **Global:** Home, Wallet, Community, Account, Notifications.
- **Environment:** Okedi, Yuki, Amara.
- **Wallet workspace:** Overview, Accounts, Activity, Pay/Receive, Payment Requests, Bill Split, Recurring, Escrow, Investment.
- **Okedi workspace:** Community overview, selected DAO, Governance, Treasury, Members, Chat.
- **Yuki workspace:** Terminal, Portfolio, Automation, Opportunities, Risk.
- **Amara workspace:** Forecast, Vaults/Pools, Exposures, Risks.

Community and Okedi are not duplicate destinations:

- **Community** is the platform entry into community discovery and membership.
- **Okedi** is the community-finance environment reached after discovery or explicit environment entry.
- **DAO selection** identifies the active community workspace.

## 2. Community vs. Okedi

Verified implementation:

- `/dashboard` with no environment query renders Mtaa Home.
- `/dashboard?environment=okedi` is explicit Okedi entry.
- `/daos` discovers and manages DAO memberships.
- `/dao/:id` opens a selected community workspace.
- `/dao` redirects to `/daos`.
- The DAO context owns membership, selection and stale/loading/error states.

Source:

- [PersonalizedDashboard.tsx](../client/src/components/dashboard/PersonalizedDashboard.tsx):12-20
- [App.tsx](../client/src/App.tsx):391-405
- [App.tsx](../client/src/App.tsx):597-629
- [dao-context.tsx](../client/src/contexts/dao-context.tsx):24-35

Resolved journey:

```mermaid
flowchart LR
  Home[Home] --> Community[Community]
  Community --> Discover[Discover or create DAO]
  Discover --> Membership[Membership validation]
  Membership -->|Zero| DiscoveryOnly[Discovery / join / create]
  Membership -->|One or more| Select[Select community]
  Select --> Okedi[Okedi workspace]
  Okedi --> Overview[Overview]
  Okedi --> Governance[Governance]
  Okedi --> Treasury[Treasury]
  Okedi --> Members[Members]
  Okedi --> Chat[Chat]
```

Rules:

- Community never combines DAO treasury with personal wallet balances.
- DAO membership is not backend authorization.
- Selection only follows successful membership validation.
- `/dao/:id` expresses navigation intent and still requires backend authorization.
- Okedi may have no selected DAO.
- The DAO workspace must show no-selection or invalid-selection states rather than silently selecting another DAO.

## 3. Wallet vs. financial services

### Wallet

Wallet is the personal account workspace:

- Account and balance overview.
- Deposits and withdrawals.
- Send and receive.
- P2P transfers.
- Wallet activity.
- Account/setup/security state.

Canonical routes:

- `/wallet`
- `/wallet/dashboard`

Source:

- [wallet.tsx](../client/src/pages/wallet.tsx):580-680
- [App.tsx](../client/src/App.tsx):622-629

### Independent financial services

Not every financial capability should become a permanent Wallet subsection. Services with their own task contracts remain independent destinations reachable through Wallet or contextual actions:

| Service | Canonical route | Relationship |
|---|---|---|
| Activity | `/activity` | Personal transaction history |
| Payment requests | `/payment-requests` | Sent/received obligation workspace |
| Bill Split | `/wallet/bill-split` | Participant/settlement workflow |
| Recurring | `/wallet/recurring-payments` | Scheduled obligation workflow |
| Escrow | `/escrow`, `/escrow/:id`, `/escrow/accept/:inviteCode` | Protected settlement workflow |
| Vaults | `/vault-dashboard`, `/vaults`, `/my-vaults` | Investment/workspace |
| Staking | `/staking` | Investment/earnings |
| Investment pools | `/investment-pools/*` | Investment/workspace |

Funding and transfers remain separate within the Wallet workspace:

- Deposit: external funds enter the wallet.
- Withdrawal: funds leave the wallet.
- Send: a peer or address receives an internal transfer.
- Receive: a peer or external funding source enters funds.

The Wallet page exposes Deposit/Withdraw through the existing ramp dialog in [wallet.tsx](../client/src/pages/wallet.tsx):771-790. It does not create a new frontend route.

The navigation registry's Deposit quick action currently points to `/vault-dashboard` ([navigationRegistry.ts](../client/src/config/navigationRegistry.ts):162-165). It is not verified to open the Deposit ramp. It must not be presented as canonical deposit entry until that mapping is corrected or verified in implementation work.

Source:

- [App.tsx](../client/src/App.tsx):582-589
- [App.tsx](../client/src/App.tsx):622-629
- [App.tsx](../client/src/App.tsx):717-720

### Funding workflow evidence

| Workflow | User-facing entry | Frontend component/dialog | Backend API | Provider/payment rail | Verified lifecycle | Unverified/missing behavior |
|---|---|---|---|---|---|---|
| Deposit | `/wallet` or `/wallet/dashboard`; existing ramp dialog | `rampOpen` in [wallet.tsx](../client/src/pages/wallet.tsx):48-50 and `StablecoinWalletPanel mode="receive"` at [wallet.tsx](../client/src/pages/wallet.tsx):784-786 | `/api/v1/wallets/deposits/initiate`, `/status/:txId`, `/limits`, `/stable-assets`, `/history`, `/summary`, `/redirect/:provider/:depositId` | Stripe, KotaniPay/M-Pesa, Ramp, Paystack, Flutterwave and redirect demos for MoonPay, Wyre, Transak and Coinbase | Deposit initiation persists `walletTransactions.status = pending` and returns pending with provider/currency/amount | Real redirect/provider SDK and provider-confirmed balance credit behavior are partially/demo-oriented; provider cancellation and completion contracts require verification |
| Withdraw | `/wallet` or `/wallet/dashboard`; existing ramp dialog | `rampOpen` in [wallet.tsx](../client/src/pages/wallet.tsx):48-50 and `StablecoinWalletPanel mode="send"` at [wallet.tsx](../client/src/pages/wallet.tsx):787-789 | `/api/v1/wallets/withdrawals/initiate`, `/verify-2fa`, `/complete`, `/status/:txId`, `/limits`, `/stable-assets`, `/history`, `/summary`, `/webhook` | Stripe, KotaniPay, M-Pesa, bank transfer | `pending_2fa` → `pending_pin` → `processing`; PIN/2FA gates and atomic status transition are implemented | Balance reservation/hold behavior is not established; provider settlement, cancellation and failed-finalization contracts require verification |
| Send | `/wallet` P2P panel | P2P transfer panel | `/api/p2p-transfers/requirements`, `/recipients`, `/send`, `/history` | Internal wallet ledger; selected currency account | Send response and requirements depend on active wallet/recipient/currency | Provider-independent final settlement semantics outside the transfer endpoint require verification |
| Receive | Wallet receive/ramp context or payment-link UI | Ramp receive mode, payment-link UI | `/api/v1/wallets/deposits/*`, `/api/v1/wallets/payment-links/*` | Internal or provider-specific external receipt | Receipt state depends on source; initiated external deposits remain pending | UI must not infer external payment completion or available balance without status/settlement confirmation |

The Wallet workspace should use a secondary navigation model:

```text
Overview
Accounts
Funding and Transfers
  - Deposit
  - Withdraw
  - Send
  - Receive
Activity
Financial Services
  - Payment Requests
  - Bill Split
  - Recurring Payments
  - Escrow
  - Vaults / Investments
```

Only Overview, Accounts, Activity and Transact should be prominent. Other services remain workspace sections or contextual actions.

No routes are moved or invented.

## 4. Mobile navigation resolution

### Recommended primary bottom navigation

1. Home
2. Wallet
3. Activity
4. Community
5. More

Account remains accessible through:

- Top profile/account control.
- `/profile`.
- `/settings`.
- `/session-settings`.
- More.

### Rationale

- Home is frequent and permanent.
- Wallet is the primary financial domain.
- Activity is urgent and more frequent than individual DeFi/Exchange destinations.
- Community is more general and discoverable than a permanent DAO or DeFi item.
- More holds environments and secondary services.

Yuki and Amara do not belong as permanent mobile bottom tabs. They are environments entered through More or a persistent environment switch control.

Alternatives considered:

- Account as permanent item: rejected; increases bottom-nav depth and reduces financial/community priority.
- DeFi and Exchange permanent: rejected; duplicates Yuki and obscures the environment model.
- No Activity permanent: rejected; weakens recent-financial-history discoverability.
- DAOs only permanent: weaker than Community because zero-membership discovery is also important.

The existing mobile top/bottom implementations do not overlap desktop after `md`, but tablet compression and focus behavior remain visual-risk areas.

Source:

- [navigationRegistry.ts](../client/src/config/navigationRegistry.ts):64-220
- [mobile-nav.tsx](../client/src/components/mobile-nav.tsx):45-145
- [phase2-navigation.test.ts](../client/src/components/phase2-navigation.test.ts):200-214

## 5. Service discovery state model

Availability is multidimensional:

```mermaid
flowchart LR
  Implementation[Implementation state] --> UserState[User-facing state]
  Setup[User setup/readiness] --> UserState
  Authorization[Authorization/eligibility] --> UserState
  Runtime[Runtime availability] --> UserState
```

### Dimensions

1. **Implementation**
   - Implemented.
   - Partial.
   - Placeholder.
   - Orphaned.
   - Not implemented.

2. **Setup/readiness**
   - Ready.
   - Wallet required.
   - KYC required.
   - Exchange connected/not connected.
   - Vault/account required.
   - Unknown contract.

3. **Authorization/eligibility**
   - Public.
   - Authenticated.
   - Personal account owner.
   - DAO member.
   - DAO role/capability.
   - Admin/superuser.

4. **Runtime**
   - Available.
   - Stale.
   - Temporarily unavailable.
   - Integration failed.
   - Feature gated.

### Combined user-facing states

| User-facing state | Required condition |
|---|---|
| Available | Implemented, ready, authorized and runtime-successful |
| Setup required | Implemented/authorized, but setup is incomplete |
| Requires permission | Implemented/runtime exists, but user lacks eligibility |
| Feature gated | Explicit implementation/feature gate prevents use |
| Temporarily unavailable | Implementation exists, runtime integration failed |
| Stale | Prior valid state exists, freshness is uncertain |
| Not implemented | No complete user-facing workflow |

Source:

- [App.tsx](../client/src/App.tsx):405-566
- [ServiceFeatureGate.tsx](../client/src/components/ServiceFeatureGate.tsx):26-80
- [features.ts](../server/routes/features.ts)

A route must not be classified as available merely because it exists.

## 6. Mtaa Home hierarchy

Home is not a list of every capability. It has three levels:

1. **Immediate understanding**
   - Personal resources.
   - Attention.
   - Primary actions.

2. **Recent context**
   - Activity.
   - Obligations/shared finances.
   - Community.

3. **Progressive entry**
   - Environment entry.
   - Profile/connections.
   - Service discovery.

### Desktop wireframe

```text
Mtaa Home

[Personal Resources]                         [Attention]
Personal wallet by currency                 3 pending items
Linked exchange holdings
Stale/setup/failure labels                   Open attention

[Recent Activity]                           [Obligations]
Latest 5 personal transactions              Payment requests
Wallet / payment / ramp sources             Bill Split share
                                             Recurring next payment
                                             Escrow role state

[Community]                                 [Environment Entry]
Membership summary / discovery               Okedi
Selected community context                   Yuki
                                             Amara

[Service Discovery]
Payments / Shared / Protection / Investment / Social / Tools
```

### Home quick actions

The primary Home action row may include:

- Send.
- Request.
- Deposit.
- Withdraw.
- Open Wallet.

Deposit and Withdraw should remain discoverable. Their operational eligibility is shown by prerequisite state:

- An account/wallet is selected.
- The account supports the requested currency.
- Required setup or KYC is complete.
- A supported provider/rail is available.
- Withdrawal has the required 2FA/PIN prerequisites.

A supported workflow may remain visible as setup-required, gated or unavailable. It must not be presented as operational merely because an API route exists.

Discoverability and eligibility are separate:

- **Discoverable:** the action is shown because the Wallet/deposit/withdraw workflow exists.
- **Eligible:** an account/currency and provider rail are ready.
- **Authenticated:** the user can start the workflow.
- **KYC/2FA/PIN complete:** the withdrawal or provider-specific prerequisite is complete.
- **Unavailable:** no account/rail/setup or runtime availability is established.

### Mobile wireframe

```text
Mtaa Home

Personal Resources
- Wallet balances
- Linked exchange state
- Open Wallet

Attention
- Notifications and obligations

Recent Activity
- 3-5 items
- View all

Obligations
- Requests / Bill Split / Recurring / Escrow

Community
- Discovery or membership summary

Environment entry
- Okedi / Yuki / Amara

Service discovery
- Conditional, grouped
```

## 7. Conditional Home sections

| Section | Priority | Appears when |
|---|---|---|
| Personal resources | P0 | Settled identity; wallet or exchange source available |
| Attention | P0 | Notifications or role-aware action sources exist, or one is failed/partial |
| Recent activity | P0 | Activity source is loading/populated/empty/failed |
| Obligations/shared finance | P1 | Requests, Bill Split, recurring or escrow has role-aware data |
| Community | P1 | Membership state is loading/ready/error/stale |
| Environment entry | P1 | Authenticated and all environments are route-accessible |
| Profile/connections | P2 | Profile/social context is meaningful or setup attention exists |
| Service discovery | P2/P3 | Setup/gate/unavailable discovery is relevant |
| Savings | Deferred | A persisted live savings contract exists |
| Invoices | Deferred | An ordinary-user invoice route and summary exist |
| Rewards | P2 | User explicitly has available/relevant reward attention |

### What never appears on Home

- DAO treasury data for an unrelated or unselected community.
- Gross escrow as spendable personal cash.
- Gross Bill Split value as the current user's debt.
- Scheduled recurring payments as executed spending.
- Forecast NAV as actual wealth.
- Missing/null values as zero.
- Feature-gated services as Available.
- Savings placeholders or synthetic balances.
- Messaging without a verified route and unread contract.

## 8. Section behavior

### Personal resources

- Loading: scoped skeleton.
- Empty: "no accounts" only after a successful empty API.
- Partial: show successful wallet or exchange sources and label unavailable sources.
- Stale: preserve prior values with stale marker.
- Failure: do not render wallet or CEX total as zero.

### Attention

- Loading: scoped attention skeleton.
- Empty: "caught up."
- Partial: show successful items and source-specific unavailable text.
- Failure: error/retry.
- Stale: preserve prior items with stale marker.

### Recent activity

- Empty: successful empty transaction state.
- Partial: preserve successful sources and label incomplete history.
- Failure: error state.
- Stale: preserve data and mark stale.

### Obligations/shared finance

- Empty: no obligations only after successful source state.
- Partial: show verified sent/received/bill/recurring data separately.
- Failure: do not synthesize zero owed.
- Stale: label prior obligation state.

### Community

- Loading: membership loading.
- Ready zero: discovery/create.
- Ready memberships: concise membership list.
- Error: memberships unavailable.
- Stale: preserve existing memberships and mark refresh stale.

### Environment entry

- Always route-defined.
- Direct URLs do not mutate preference.
- Explicit switch updates preference before navigation.

### Deposit and withdrawal states

Deposit and withdrawal operations must not change available balance merely because an intent was initiated.

Verified deposit behavior:

- Initiation persists a wallet transaction with `status = pending`.
- The response identifies pending amount, currency and provider.
- Available balance credit is not established by this document as automatic at initiation.
- Settlement must come from provider-confirmed status and authoritative wallet/account state.

Verified withdrawal behavior:

- Initiation requires 2FA and persists `pending_2fa`.
- 2FA verification transitions to `pending_pin`.
- PIN completion transitions to `processing`.
- Provider/wallet status endpoints expose processing and completion state.
- Completion/failure/cancellation finalization remains provider-state dependent.

The repository does not establish a balance hold/reservation contract in the inspected withdrawal initiation and completion code:

- Do not claim that a withdrawal reserves or locks the amount.
- Do not claim that a pending withdrawal reduces available balance.
- Do not claim settlement until the authoritative account and provider status prove it.
- Transaction status, available balance, ledger reservation and provider settlement remain separate dimensions.

Verified deposit states begin at `pending` and are persisted in the wallet transaction ledger:

- [deposits.ts](../server/routes/v1/wallets/deposits.ts):52-115

Verified withdrawal states use a staged flow:

- `pending_2fa`
- `pending_pin`
- `processing`
- provider and wallet status endpoints

Source:

- [withdrawals.ts](../server/routes/v1/wallets/withdrawals.ts):1-180

Use the following lifecycle language:

- Deposit initiated.
- Deposit pending confirmation.
- Deposit processing.
- Deposit settled.
- Deposit failed/cancelled.

- Withdrawal initiated.
- Withdrawal pending 2FA.
- Withdrawal pending PIN.
- Withdrawal processing.
- Withdrawal settled.
- Withdrawal failed/cancelled.

The Wallet UI should preserve:

- Initiated amount.
- Pending amount.
- Settled amount.
- Failed/cancelled amount.

Pending withdrawals must remain pending obligations, not completed spending.

## 9. Workspace navigation contract

Shared contract:

- Workspace title.
- Current scope/context.
- Contextual navigation position.
- Breadcrumb or back to parent.
- Contextual actions.
- Loading/error/partial/stale handling.
- Identity and scope remain visible.

Wallet:

- Personal account context.
- Workspace navigation for Overview, Accounts, Activity, Send/Receive, Deposit, Withdraw and secondary services.
- Deposit and Withdraw should be prominent contextual actions near the balance/account header.
- Payment Requests, Bill Split, Recurring Payments, Escrow and Investments remain linked services rather than mandatory permanent tabs.
- No DAO scope by default.

Okedi:

- Selected DAO context.
- DAO-specific secondary navigation.
- Backend capability controls.
- No implicit fallback to another DAO.

Yuki:

- Identity scope.
- Exchange connection state.
- Terminal/portfolio/automation/opportunities/risk navigation.
- Market freshness and operational status.

Amara:

- Identity scope.
- Observed vs. projected content separated.
- Forecast/vault/exposure/risk tabs.
- As-of/freshness assumptions visible.

The four workspaces differ in purpose and density but share:

- Global Home return.
- Identity and environment labels.
- Error/loading behavior.
- Account/profile access.
- Contextual scope and back navigation.

## 10. Desktop, tablet and mobile

### Desktop

- Persistent global shell.
- Environment switch.
- Notifications.
- Account/profile.
- Selected DAO selector only in community scope.
- Workspace secondary navigation.

### Tablet

- Compact global labels.
- Environment menu instead of four inline controls.
- Tabs instead of permanent sidebars where practical.
- DAO context only when applicable.
- No duplicate mobile top/bottom headers.

### Mobile

- Bottom: Home, Wallet, Activity, Community, More.
- Top: DAO context or profile/account when space permits.
- More: environment switch and secondary services.
- Safe-area spacing.
- Focus trap/return for More.
- Escape closes overlays.

## 11. Cross-feature journeys

### Home → Wallet

User sees personal resources, opens Wallet, sees account/workspace and executes or reviews a transaction.

### Home → Deposit

Home shows a Deposit action only when wallet/setup/provider readiness is known.

The user chooses a provider/payment method and account/currency, initiates the deposit and remains in a pending state until provider confirmation.

Pending deposits do not increase available wallet balance.
The Activity and Wallet workspace should show pending, processing, settled or failed/cancelled status independently of available balance.

### Home → Withdraw

Home shows Withdraw only when the account, 2FA, PIN and provider requirements are satisfied.

The user selects source account/currency, provider/destination and amount, verifies 2FA and PIN, then watches pending/processing/settled state.

Pending withdrawals do not increase spending or reduce completed wallet history until the authoritative wallet state confirms the change.

### Home → Payment Requests

Home shows received/pending obligations. Payment Requests separates sent/received and preserves request status.

### Home → Bill Split

Home shows current-user share only. Bill Split shows participants, paid state and settlement.

### Home → Escrow

Home shows role-specific attention. Escrow detail shows payer/payee/release/dispute context.

### Home → Community

Home shows memberships or discovery. Community validates membership and then opens selected DAO.

### Yuki

Global environment switch enters Yuki. Exchange setup and holdings remain in Yuki and do not become wallet balances.

### Amara

Global environment switch enters Amara. Observed holdings remain separate from forecast/projections.

## 12. Route compatibility matrix

### Frontend routes and components

| User surface | Verified route/component | Funding behavior |
|---|---|---|
| Wallet | `/wallet`, `/wallet/dashboard` | Shows account and existing ramp Deposit/Withdraw dialog |
| Deposit/withdraw dialog | Existing ramp dialog in [wallet.tsx](../client/src/pages/wallet.tsx):771-790 | Tabs switch `rampMode`; no separate deposit/withdraw route |
| Activity | `/activity` | Should distinguish pending/settled/failed funding records |

### Backend funding APIs

| API family | Verified endpoints | Provider/lifecycle |
|---|---|---|
| Deposits | `/api/v1/wallets/deposits/initiate`, `/status/:txId`, `/limits`, `/stable-assets`, `/history`, `/summary`, `/redirect/:provider/:depositId` | Initiates pending; provider redirect; settlement/provider status requires verification |
| Withdrawals | `/api/v1/wallets/withdrawals/initiate`, `/verify-2fa`, `/complete`, `/status/:txId`, `/limits`, `/stable-assets`, `/history`, `/summary`, `/webhook` | 2FA/PIN staged flow; provider settlement and finalization require verification |
| Payment rails | `/api/v1/wallets/rails/*` | Provider-specific routes exist; availability/configuration is not assumed |

Preserve:

- `/dashboard` for Home.
- `/dashboard?environment=okedi|amara` for explicit environments.
- `/trading`, `/exchange-markets`, `/defi-dex`, `/builder`, `/strategy/:id`.
- `/wallet`, `/wallet/dashboard`, `/wallet/bill-split`, `/wallet/recurring-payments`.
- `/api/v1/wallets/deposits/*` for deposit initiation/status/history/limits/summary.
- `/api/v1/wallets/withdrawals/*` for withdrawal initiation/2FA/PIN/status/history/limits/summary.
- `/api/v1/wallets/rails/*` for supported payment rails.
- `/activity`, `/payment-requests`.
- `/escrow`, `/escrow/:id`, `/escrow/accept/:inviteCode`.
- `/daos`, `/create-dao`, `/dao/:id/*`.
- `/profile`, `/settings`, `/session-settings`.
- `/vaults`, `/staking`, `/investment-pools`.

Do not create routes for:

- A missing savings goal contract.
- Messaging without a verified mount.
- A new invoice screen without a canonical route.
- A fictional top-level Transact route.

## 13. Explicit decisions

1. Community is the platform entry to Okedi; Okedi is the environment/workspace.
2. Wallet is the personal money workspace.
3. Bill Split, Escrow and Payment Requests are independent financial services, with Wallet links and actions.
4. Mobile primary: Home, Wallet, Activity, Community, More.
5. Account remains in top/mobile More; it is not a permanent bottom item.
6. Yuki and Amara are environment entries, not bottom tabs.
7. Home prioritizes personal resources, attention, activity and obligations.
8. Community appears before service discovery and environment entry in the Home hierarchy.
9. Service availability is multidimensional.
10. No Home total merges unlike financial scopes.

## 14. Remaining product approvals

1. Should Activity or Account rank higher on mobile?
2. Should Bill Split become a dedicated top-level Wallet section or remain contextual?
3. Should Escrow remain Wallet-adjacent or become a service under Protection/Shared Finance?
4. Should Profile/followers be under Account or remain Profile/Community context?
5. Should Amara remain `/dashboard?environment=amara` or receive a dedicated route later?
6. Which service state dimensions can be supplied by verified runtime contracts?
7. Should invoice obligations appear on Home before an ordinary-user invoice route exists?
8. When savings become real, should they remain a Wallet subsection or become an Investment vault destination?
9. Which deposit and withdrawal provider/rail is approved for Home and Wallet actions?
10. Which account/currency combinations are valid for each provider?
11. Does withdrawal reserve or lock funds at initiation or only at provider settlement?
12. Which deposit and withdrawal statuses are authoritative, and how are cancelled/failed states represented?

## 15. Implementation sequence

1. Preserve routes, identity, environment and DAO authority.
2. Reposition global destinations to Home, Wallet, Community, Account.
3. Consolidate environment switching.
4. Add Wallet workspace navigation.
5. Add selected-community/Okedi navigation.
6. Reorganize Mtaa Home by the resolved hierarchy.
7. Add role-aware Bill Split, Escrow and Payment Request summaries.
8. Add Deposit/Withdraw contextual actions and lifecycle/status handling to Wallet and Home.
9. Verify provider availability, account/currency eligibility and balance reservation/hold semantics.
10. Implement mobile bottom navigation and accessible More behavior.
11. Add tablet responsive verification.
12. Add service discovery only after implementation/readiness contracts are verified.

Acceptance dependencies:

- No route invented.
- No DAO data shown outside authorized scope.
- No personal/DAO/CEX/escrow aggregate.
- No missing status as zero.
- No environment inference.
- No completed phase reopened.
