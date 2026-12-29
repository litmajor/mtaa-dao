# Experience Phase 6.1 - Design System Inventory and Adoption Plan

## 1. Executive summary

The application has a substantial design-system foundation, but design-system adoption is uneven. It has semantic CSS variables, Tailwind mappings, TypeScript token exports, shared primitives, theme switching and component stories. It also has four visibly independent implementation styles:

- Mtaa Home uses a compact slate-card shell with direct Tailwind classes.
- Okedi is dominated by a large, dark, direct-Tailwind dashboard implementation.
- Yuki is compact and operational, but uses direct slate/blue/rose classes and native controls in several places.
- Amara is editorial in intent but also uses direct emerald/slate classes and separate tab/panel styling.

The strongest shared foundation is the low-level primitive layer: `Button`, `Card`, `Badge`, `Table`, dialogs, inputs, tabs and `Money`. The weakest areas are semantic surface adoption, state components, environment aliases, typography consistency, financial missing-value handling and visual verification.

**Bottom line:** maturity is moderate, not fully adopted. The next work should consolidate semantics and shared shells first rather than replacing components wholesale.

## 2. Existing design-token inventory

### 2.1 CSS and runtime tokens

`client/src/styles/theme-variables.css` defines:

- Brand palette values for orange, purple, emerald, red, amber, blue, gray, slate, teal, cyan, rose and lime.
- Semantic success/error/warning/info/pending/approved/rejected/disabled colors.
- Light, dark and high-contrast semantic variables for background, foreground, card, popover, primary, secondary, muted, accent, destructive, border, input and ring.
- Sans, serif and monospace font families.
- Fluid font-size and heading sizes.
- A named spacing scale and container padding values.
- Touch, icon and button dimensions.
- Animation durations/easing.
- Border radius, shadows and z-index.
- Reduced-motion overrides and shared surface utility classes.

References:

- [theme-variables.css](../client/src/styles/theme-variables.css):1
- [theme-variables.css](../client/src/styles/theme-variables.css):48
- [theme-variables.css](../client/src/styles/theme-variables.css):178
- [theme-variables.css](../client/src/styles/theme-variables.css):244

The CSS variables are imported globally by [index.css](../client/src/index.css):1.

### 2.2 TypeScript token modules

The following modules expose additional or duplicate token representations:

- [design-tokens.ts](../client/src/styles/design-tokens.ts)
- [colors.ts](../client/src/styles/colors.ts)
- [typography.ts](../client/src/styles/typography.ts)
- [spacing.ts](../client/src/styles/spacing.ts)
- [radius.ts](../client/src/styles/radius.ts)
- [elevation.ts](../client/src/styles/elevation.ts)
- [animations.ts](../client/src/styles/animations.ts)
- [visual.ts](../client/src/styles/visual.ts)
- [tokens/index.ts](../client/src/styles/tokens/index.ts)
- Separate runtime token modules for color, spacing, typography, elevation, motion, radius, opacity and blur.

[design-tokens.ts](../client/src/styles/design-tokens.ts):1 re-exports both module families, but source usage is sparse. Tailwind is the dominant consumer of the CSS variable contract, not direct imports from the TypeScript token objects.

### 2.3 Tailwind configuration

[tailwind.config.ts](../tailwind.config.ts):1 defines:

- `darkMode: ["class"]`.
- Brand and semantic color aliases.
- Font-size and spacing aliases backed by CSS variables.
- Border-radius and shadow aliases.
- Transition-duration aliases.
- Standard Tailwind breakpoints inherited from Tailwind.

The semantic aliases are useful, but many environment surfaces bypass them.

## 3. Shared UI primitive inventory

### Existing and broadly usable

- `Button`: semantic variants, sizes, loading state, gradient support and focus-visible ring.
- `Card`, `CardHeader`, `CardTitle`, `CardDescription`, `CardContent`, `CardFooter`.
- `Badge`.
- `Input`, `Textarea`, `Select`, `Checkbox`, `Switch`, `Slider`, `RadioGroup`.
- `Dialog`, `AlertDialog`, `Sheet`, `Drawer`, `Popover`, `DropdownMenu`.
- `Tabs`.
- `Table`.
- `Skeleton`, loading spinner and page/app loading shells.
- `EmptyState`, `ErrorState`, `StatusBadge`, `TransferTimeline`.
- `Money`.
- `Surface`, `Stack`, `Icon`, dropdown/design variants and toast primitives.
- Skip link, focus trap and tooltip.

The canonical exports are listed in [ui/index.ts](../client/src/components/ui/index.ts):1.

### Primitive maturity

The primitive layer is **partial** rather than unified:

- There are canonical and older/design-specific implementations with overlapping APIs, for example `button.tsx`/`button-design.tsx`, `badge.tsx`/`badge-design.tsx`, `tabs.tsx`/`tabs-design.tsx`, and modal/dropdown/popover pairs.
- [ui/index.ts](../client/src/components/ui/index.ts):1 describes `Button`, `Card`, `Badge` and several design primitives as canonical, but many screens import components directly and retain alternate variants.
- [Card](../client/src/components/ui/card.tsx):1 is semantic and reusable.
- [fintech-states.tsx](../client/src/components/ui/fintech-states.tsx):1 uses a hard-coded dark-slate visual language and the same dark-only colors in states, so it does not fully adapt to light themes.
- [Money](../client/src/components/ui/money.tsx):24 converts `null`, `undefined` and non-finite values to `0`. This is unsafe for missing financial data and conflicts with the acceptance criteria.
- [Table](../client/src/components/ui/table.tsx):1 is reusable, but only partially used where Yuki and admin surfaces need dense data.

## 4. Token adoption and hard-coded styling findings

### 4.1 Correctly adopted

- [button.tsx](../client/src/components/ui/button.tsx):7 uses semantic variables for primary, secondary, ghost, outline, destructive and ring/focus behavior.
- [tailwind.config.ts](../tailwind.config.ts):8 maps semantic Tailwind names to CSS variables.
- [theme-provider.tsx](../client/src/components/theme-provider.tsx):18 supports light, dark and system modes and persists `mtaa-dao-theme`.
- [index.css](../client/src/index.css):1 imports theme variables globally.
- [phase2-navigation.test.ts](../client/src/components/phase2-navigation.test.ts):150 verifies the `GlobalNav` and mobile nav breakpoints do not overlap.
- Existing shared route/capability metadata exists in [navigationRegistry.ts](../client/src/config/navigationRegistry.ts):1.

### 4.2 Existing but inconsistently adopted

- Global navigation uses semantic variables for the main shell, but environment indicators use direct inline hex colors.
- Mobile navigation mixes semantic Tailwind usage with hard-coded `white`, `gray`, `slate`, custom `text-mtaa-orange` and duplicated active states.
- Mtaa Home uses slate classes for nearly every surface and only a few shared primitives.
- Okedi uses extensive direct dark-slate and success/warning/danger utility classes.
- Yuki uses direct slate/blue/rose/amber colors for shell, operational controls and workspace tabs.
- Amara uses direct emerald/teal/slate gradients and dark-only panels.
- Multiple screen files use local `Card`/`Section` implementations instead of shared layout primitives.

Environment examples:

- [navigationRegistry.ts](../client/src/config/navigationRegistry.ts):65 defines Okedi `#8B5CF6`, Yuki `#06B6D4`, and Amara `#EC4899` inline data.
- [GlobalNav.tsx](../client/src/components/GlobalNav.tsx):170 applies environment hex colors inline.
- [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx):25 uses a hard-coded slate-card section shell.
- [OkediDashboard.tsx](../client/src/components/dashboard/OkediDashboard.tsx):402 uses direct slate/emerald status values.
- [YukiDashboard.tsx](../client/src/components/trading/YukiDashboard.tsx):230 uses direct slate/rose/amber/emerald status classes.
- [AmaraDashboard.tsx](../client/src/components/dashboard/AmaraDashboard.tsx):142 uses an emerald/green/teal gradient and direct slate tab/panel classes.

No `[data-environment="..."]` or `--environment-accent` contract is present in the inspected source.

### 4.3 Missing shared primitive or primitive gap

- Shared section shell: Mtaa Home defines a local `HomeSectionShell`; Okedi and Amara define separate headers/panels.
- Shared workspace shell: Yuki and Amara have independent tab/header structures.
- Shared financial primitive: `Money` exists but is not null-safe and is not consistently used.
- Shared stale indicator: there are ad hoc amber badges and banners.
- Shared partial-state indicator: Mtaa has a local badge; Amara and Yuki have separate banners.
- Shared timestamp/freshness primitive: no single shared component.
- Shared permission/setup/unknown/coming-soon status: feature gates and badges are independent.

## 5. Light/dark theme findings

### Verified

- [theme-provider.tsx](../client/src/components/theme-provider.tsx):38 persists the user theme and applies `light`, `dark` or `system` to `<html>`.
- [theme-variables.css](../client/src/styles/theme-variables.css):178 provides separate dark semantic variables.
- [tailwind.config.ts](../tailwind.config.ts):1 enables class-based dark mode.
- `index.css` contains reduced-motion and skip-link support.

### Findings

- High-contrast variables exist in [theme-variables.css](../client/src/styles/theme-variables.css):216, but no verified theme control or persistence path activates high contrast.
- [index.css](../client/src/index.css):67 contains a separate high-contrast implementation using legacy variable names, which does not match the `.high-contrast` names in `theme-variables.css` in every case.
- [fintech-states.tsx](../client/src/components/ui/fintech-states.tsx):100 renders slate-900/slate-800 surfaces and nearly all text with fixed dark colors. It is not semantically theme-neutral.
- [DashboardLayout](../client/src/components/layouts/dashboard-layout.tsx):82 uses `neutral-200`, `neutral-900` and `neutral-600` instead of semantic variables.
- [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx):24 is a forced dark gradient/surface even under the light theme.
- [OkediDashboard.tsx](../client/src/components/dashboard/OkediDashboard.tsx):1624 is largely fixed dark.
- [YukiDashboard.tsx](../client/src/components/trading/YukiDashboard.tsx):230 is largely fixed dark.
- [AmaraDashboard.tsx](../client/src/components/dashboard/AmaraDashboard.tsx):142 is visually usable in both themes only because the surrounding implementation is hard-coded dark; it does not demonstrate semantic light-theme adoption.
- [mobile-nav.tsx](../client/src/components/mobile-nav.tsx):52 and [mobile-nav.tsx](../client/src/components/mobile-nav.tsx):86 explicitly split light and dark values, but bottom navigation remains a slate-950 dark shell when light mode is selected.

No source evidence proves equivalent contrast or visual parity in light mode for the four environments.

## 6. Environment-by-environment audit

### 6.1 Mtaa Home

Verified structure:

- Six section groups: Personal Resources, Money Activity, Attention, Community Involvement, Service Discovery and Environment Entry.
- [MtaaHome.tsx](../client/src/components/dashboard/MtaaHome.tsx):98 implements identity gating and identity-scoped queries.
- Local `HomeSectionShell` controls card radius, spacing and stale/partial badges.
- Personal wallet accounts and CEX holdings remain separate.
- Money activity composes wallet, payment and ramp sources.
- Attention includes notifications, trading alerts and selected-DAO active proposals.
- Community membership supports loading, zero, stale, error and ready states.

Visual hierarchy:

- Neutral but not truly semantic: large local dark-slate shell and dark cards.
- Directly consistent within Home, but inconsistent with light theme and the rest of the application.
- Responsive two-column grid works from `lg`, but no shared maximum-content or section-shell primitive.

Status states:

- Loading uses local skeleton.
- Error/empty/partial/stale are represented.
- Community stale state now preserves data and is marked stale.
- Missing/stale financial values are generally withheld, but `Money` remains unsafe elsewhere.

Accessibility:

- Section heading and section-level loading labels exist.
- Some actions rely on icon-only controls without local labels.
- No tabular numerals on every custom financial text rendering.
- Links/buttons and status badges need a contrast/focus audit.

### 6.2 Okedi

Verified structure:

- Large community dashboard with scoped DAO context and first-run/selection banners.
- Membership, selected DAO, invalid selection and no-selection states exist.
- DAO overview, treasury, governance, members, proposals, chat and settings are composed across existing routes/components.
- [OkediDashboard.tsx](../client/src/components/dashboard/OkediDashboard.tsx):857 consumes DAO context.
- [OkediDashboard.tsx](../client/src/components/dashboard/OkediDashboard.tsx):925 distinguishes membership loading/error/zero.
- [OkediDashboard.tsx](../client/src/components/dashboard/OkediDashboard.tsx):1839 presents no-community-selected guidance.

Visual hierarchy:

- Calm community intent is present in section grouping, but implementation is densely nested and heavily dark.
- Direct Tailwind slate/emerald/amber/red colors dominate.
- The dashboard contains many local stat bars and card types.

Status and feedback:

- Loading, failure, no-selection and invalid-selection states exist.
- Shared `Button` is used, but many custom panels and status labels duplicate primitives.
- The component sets success/failure based on direct color and text in some areas; text generally accompanies color.

Responsive/a11y:

- Uses `md`, `lg` and custom flex/grid structures.
- The large component is likely to have horizontal overflow risks in DAO tables and action bars.
- No source-level evidence of accessible table captions or consistent dialog focus across all modals.

### 6.3 Yuki

Verified structure:

- Dense operational shell with terminal, portfolio, automation, opportunities and risk workspaces.
- Identity-gated and stale-aware portfolio refresh in [YukiDashboard.tsx](../client/src/components/trading/YukiDashboard.tsx):35.
- Disconnected, partial, complete failure and stale exchange states are implemented.
- [YukiDashboard.tsx](../client/src/components/trading/YukiDashboard.tsx):558 renders portfolio states.

Visual hierarchy:

- Appropriate dense personality, but no shared workspace shell.
- Uses native buttons and direct slate/blue/rose classes instead of shared `Button` consistently.
- Header metrics and workspace tabs are compact and operational.

Status/responsive:

- Stale and partial exchange states are visible.
- Some CEX NAV formatting still falls back through `0` in the header expression; connected-account guards prevent the disconnected case from displaying zero, but other missing numeric cases require careful migration.
- Portfolio cards use direct grid and text classes.
- Horizontal scrolling is used for workspace tabs, but no evidence of responsive table overflow testing.

Accessibility:

- Workspace switching appears as button-like controls rather than accessible Tabs primitives.
- Kill-switch and risk controls require strong labels and confirmation.
- Refresh icon and icon-only controls need explicit labels and status announcements.

### 6.4 Amara

Verified structure:

- Observed NAV header, forecast/planning, vaults/pools, exposures and stress/risk sections.
- Identity-scoped queries and independent loading/error/partial/stale behavior.
- [AmaraDashboard.tsx](../client/src/components/dashboard/AmaraDashboard.tsx):34 defines the query scope.
- [AmaraDashboard.tsx](../client/src/components/dashboard/AmaraDashboard.tsx):142 separates observed NAV.
- [AmaraDashboard.tsx](../client/src/components/dashboard/AmaraDashboard.tsx):253 visibly labels forecast assumptions.

Visual hierarchy:

- Strong editorial/analytical intent, but implementation is another hard-coded dark system.
- The emerald gradient header is environment-specific and could become an accent alias.
- Tabs and forecast cards are visually distinct but not shared primitives.

Status/responsive:

- Missing NAV is shown as unavailable.
- Forecast and actual NAV are separated.
- Forecast assumptions are explicitly labelled.
- Risk and yield values use direct fallback/em dash behavior.

Accessibility:

- Native `<select>` has an accessible label.
- Forecast chart/card content appears mostly text-oriented.
- Tabs are from a shared implementation, but chart/table equivalence and textual summaries are not verified.
- Loading, stale and partial banners need live-region announcements.

## 7. Responsive and navigation findings

### Breakpoints

Tailwind configuration inherits standard breakpoints, while the theme file defines breakpoints separately:

- `sm=640px`
- `md=768px`
- `lg=1024px`
- `xl=1280px`
- `2xl=1536px`

### Verified tablet conclusion

The previously identified overlap is **not active** in the current source:

- [GlobalNav.tsx](../client/src/components/GlobalNav.tsx):96 uses `hidden md:block`.
- [mobile-nav.tsx](../client/src/components/mobile-nav.tsx):52 uses `md:hidden`.
- [mobile-nav.tsx](../client/src/components/mobile-nav.tsx):86 uses `md:hidden`.
- [phase2-navigation.test.ts](../client/src/components/phase2-navigation.test.ts):150 verifies that ownership is clean.

There is no real duplicate-header overlap at the breakpoint. There remains a **high-risk tablet compression issue**: the global nav contains main links, Morio, theme, notifications, DAO context and three environment buttons within a single row, with profile labels hidden only at `<xl`. This must be visually tested at 768px–1023px.

### Desktop

- Persistent global nav provides home, finance, DAO and account categories.
- Environment quick-switch controls appear in the desktop nav.
- DAO selector is global/contextual.
- Workspace navigation is environment-specific and not standardized.

### Tablet

- Global nav owns navigation from `md`.
- Mobile top/bottom nav is removed at `md`.
- No actual tablet screenshot or Playwright visual test verifies clipping or content width.
- Many environment controls may become crowded at 768px.

### Mobile

- Top navigation exposes activity/profile/settings plus DAO context.
- Bottom navigation contains Home, DAOs, DeFi, Exchange and Wallet.
- More menu provides environments and remaining destinations.
- More menu is a dialog-like overlay and Escape handling exists.
- Focus return to the trigger is not evidenced in source.

## 8. Accessibility findings

### Existing strengths

- Skip link exists in [index.css](../client/src/index.css):28.
- `Button` has `focus-visible:ring-2` in [button.tsx](../client/src/components/ui/button.tsx):18.
- Dialogs, alert dialogs, tooltip and focus-trap primitives exist.
- Status components use icons and text, not only color.
- Mobile More menu uses `role="dialog"`, `aria-modal`, `aria-expanded`, `aria-controls`, and Escape handling.
- Navigation items set `aria-current="page"`.

### Gaps and risks

- Some stale/error/loading/partial indicators are not in live regions.
- Icon-only controls need consistent `aria-label` coverage.
- Native and custom tab lists are inconsistent.
- The mobile More menu does not prove focus trapping or trigger-focus restoration.
- Many high-density Yuki/Okedi tables lack verified captions, headers or horizontal-scroll keyboard access.
- The mobile bottom navigation five-item layout can obscure content, although `App.tsx` adds bottom padding.
- Contrast is not mechanically verified for direct dark-only surfaces under light mode.
- Reduced motion exists at both CSS and utility levels, but adoption is inconsistent.
- High contrast has duplicate implementations and no verified user control.

## 9. Financial and data presentation findings

### Shared primitives

[Money](../client/src/components/ui/money.tsx):1 uses:

- Tabular numerals.
- Monospace formatting.
- KES/USD/non-fiat formatting.
- In/out and signed directions.

This is the strongest reusable financial primitive, but it has a blocker:

- [Money](../client/src/components/ui/money.tsx):24 converts missing or invalid values to `0`.
- Callers also use `amount={store.total || balance || '0'}` and `amount={... || 0}` patterns.

### Scope and ownership

Good existing behavior:

- Mtaa Home separates personal wallet currency balances and linked CEX holdings.
- Amara observed NAV is distinguished from forecast output.
- Amara forecasts are labelled Estimated/Projected.
- Okedi has selected-community invalidation and community scope banners.

Remaining risk:

- Yuki header/account formatting can show derived values even when source freshness is questionable.
- Okedi contains broad financial data and must preserve DAO/personal separation even after a community switch.
- No shared scope label primitive identifies owner/custody/source for a value.
- No shared timestamp/freshness primitive is used consistently.

Missing data must not pass through `Money`.

## 10. Design-system gaps

1. No environment-accent alias contract.
2. No canonical environment shell primitive.
3. No canonical section/status shell shared by all four environments.
4. No theme-neutral state primitives.
5. No null-safe/invalid-safe financial primitive.
6. No shared value-scope/source/freshness primitive.
7. No canonical dense Yuki table shell.
8. No canonical Amara research/attribution shell.
9. Primitive duplication without a migration/deprecation plan.
10. No verified application screenshots or visual regression baseline.
11. Incomplete accessibility automation for contrast, focus and responsive overflow.
12. No shared stale/partial/unknown/gated vocabulary for all surfaces.

## 11. Migration matrix

| Area | Current implementation | Problem | Proposed shared foundation | Affected files | Priority | Risk |
|------|------------------------|---------|---------------------------|----------------|----------|------|
| Semantic token foundation | Light/dark vars and Tailwind aliases exist | Implementation bypasses semantic vars through hard-coded slate/neutral/emerald classes | Complete semantic surface/status primitives and environment accent aliases | `theme-variables.css`, `tailwind.config.ts`, `index.css` | P0 | High: theme and contrast regressions |
| Environment aliases | Hex colors exist in navigation data | No `[data-environment]` contract; aliases are inline | Add theme-safe environment accent vars consumed by nav and environment accents only | `navigationRegistry.ts`, `GlobalNav.tsx`, `mobile-nav.tsx`, environment shells | P0 | Medium: accidental status recoloring |
| Shell/layout | Local gradients/cards and `DashboardLayout` coexist | Different content widths, padding and nesting | Canonical page shell and section/card primitives | `MtaaHome.tsx`, `OkediDashboard.tsx`, `YukiDashboard.tsx`, `AmaraDashboard.tsx`, `dashboard-layout.tsx`, `shell.tsx` | P0 | High: broad visual churn |
| Button/variant adoption | Shared `Button` and duplicate design variants exist | Variant duplication and direct native buttons remain | Consolidate to canonical Button; deprecate duplicate API | `ui/button.tsx`, `ui/button-design.tsx`, Yuki/Okedi surfaces | P1 | Medium |
| Card/surface adoption | Shared Card/Surface plus many direct panels | Excess nested outlines and theme conflicts | Surface/section primitives with elevation tiers | `ui/card.tsx`, `ui/surface.tsx`, four environments | P1 | Medium |
| Status/feedback states | `FintechStatus`, `EmptyState`, `ErrorState`, partial/stale banners | Dark-only fixed classes and inconsistent API | Theme-neutral `Empty/Error/Loading/Partial/Stale/Gated/Unauthorized` primitives | `ui/fintech-states.tsx`, four environments | P1 | High: incorrect status in light theme |
| Financial primitive | `Money` exists | Null/invalid values become zero | Make `Money` return unavailable state for null/invalid input | `ui/money.tsx`, wallet/activity/escrow/profile callers | P0 | Critical: misleading financial values |
| Financial scope/freshness | Ad hoc labels and timestamps | Custody/source/freshness not standardized | Add scope/source/as-of/stale primitives | Mtaa Home, Okedi, Yuki, Amara | P0 | Critical |
| Tables | Shared Table primitive exists | Dense Yuki/Okedi/admin tables do not consistently use it or accessible structure | Adopt shared Table and responsive-table wrappers | Yuki, Okedi, DAO/admin surfaces | P2 | High |
| Typography | CSS and TypeScript scales exist | Hard-coded `text-2xl`, `text-3xl`, `text-[...]` and custom headings | Token-backed heading/body/label primitives | all four environments | P1 | Medium |
| Spacing/radius | Token values and Tailwind aliases exist | Arbitrary spacing and inconsistent radii/section density | Standard section/grid/content-width primitives | four environments and navigation | P1 | Medium |
| Navigation styling | Shared registry and nav owners | Tablet row is crowded; mobile and desktop use separate visual systems | Retain route registry, add shared nav shell/theme treatment | `GlobalNav.tsx`, `mobile-nav.tsx`, `navigationRegistry.ts` | P1 | High: tablet usability |
| Okedi | Community-first structure exists | Dense, nested, direct dark styling | Semantic shell/selected-community context and community cards | `OkediDashboard.tsx`, DAO pages/selector | P2 | Medium |
| Yuki | Dense operational personality exists | Native controls and direct classes; mixed workspaces | Shared workspace tabs, dense table/cards and risk/status primitives | `YukiDashboard.tsx`, trading components | P2 | High |
| Amara | Editorial observed/forecast separation exists | Hard-coded gradient and independent panel/tab styling | Environment accent plus research/forecast primitives | `AmaraDashboard.tsx` | P2 | Medium |
| Accessibility | Button focus, skip link, dialog primitives and aria on nav exist | Live regions, focus return, table semantics and contrast not complete | Add focus and live-region conventions | shared UI and four environments | P1 | High |
| Responsive verification | Navigation breakpoint test exists | No viewport visual regression or overflow evidence | Add desktop/tablet/mobile visual and DOM overflow checks | navigation, dashboards, Yuki tables | P1 | High |
| Light/dark parity | Theme provider and dark variables exist | Dark-only fixed surfaces remain | Migrate surfaces to semantic classes and add light/dark snapshots | theme, four environments, finance states | P1 | High |

## 12. Prioritized implementation sequence

1. Fix token foundation and semantic aliases.
2. Make `Money` and shared financial freshness/scope primitives null-safe.
3. Consolidate theme-neutral loading, empty, error, partial, stale, gated and unauthorized states.
4. Consolidate canonical `Button`, `Card`, `Surface`, `Badge`, `Tabs`, `Table`, and dialog variants.
5. Introduce a shared page/section/workspace shell.
6. Apply environment aliases to navigation and non-semantic accents only.
7. Migrate Mtaa Home.
8. Migrate Okedi and selected-community context.
9. Migrate Yuki workspace density and tables.
10. Migrate Amara observed/forecast/research panels.
11. Verify navigation and responsive layouts.
12. Establish visual regression baselines and light/dark screenshots.

The implementation should not migrate all surfaces simultaneously.

## 13. Test and visual-regression strategy

### Existing evidence

- UI primitive unit tests and stories exist under `client/src/components/ui/__tests__` and `client/src/components/ui/*.stories.tsx`.
- Navigation behavior is tested in [phase2-navigation.test.ts](../client/src/components/phase2-navigation.test.ts).
- Four-environment component tests cover data states and route behavior.
- Puppeteer is installed, but no checked-in app visual-regression configuration or baseline was found.

### Proposed tests

1. Token contract tests for light/dark/high-contrast CSS variable coverage.
2. Component tests for every state primitive and `Money` null/invalid behavior.
3. Story coverage for:
   - Loading
   - Empty
   - Error
   - Partial
   - Stale
   - Gated
   - Unauthorized
   - Genuine zero
   - Missing value
4. Navigation tests at 320, 375, 768, 1024, 1280 and 1536 CSS pixels.
5. DOM overflow assertions for Yuki tables and Okedi admin/action bars.
6. Keyboard traversal and dialog focus tests.
7. Light/dark screenshots of Home, Okedi, Yuki and Amara.
8. Environment-accent screenshots to prove status colors remain independent.

No visual baseline is available, so visual verification must occur in a later implementation phase.

## 14. Explicit risks and unresolved questions

### Verified risks

- The `Money` primitive converts missing values to zero.
- Most environment surfaces remain forced-dark and may not preserve light-theme contrast.
- Direct nav environment hex values are not theme-safe aliases.
- Tablet nav may be crowded even though the mobile and desktop headers do not overlap.
- Yuki may hide essential information or overflow in dense workspace/table views.
- Okedi and Yuki may contain nested card outlines and inconsistent heading scales.
- Mobile More menu focus management is not fully evidenced.
- High contrast has two partial implementations.

### Unresolved questions

- What is the product's canonical light theme target for dashboard surfaces?
- Which environment accents remain acceptable after semantic alias migration?
- Is `Money` expected to support privacy/hidden values and unavailable states directly?
- Should Amara be an embedded dashboard shell or a dedicated route in a future phase?
- Which Yuki tables require sticky headers and responsive transformation instead of horizontal scroll?
- What UI visual baseline should serve as the approval reference?
- Should high contrast be exposed in the theme menu or remain an accessibility stylesheet only?

## 15. Final limitation

This was a read-only inventory. No application source file was modified, no CSS or Tailwind configuration was changed, and no routes, navigation behavior or API contracts were changed.

No app screenshots or Playwright/Chromatic visual regression suite were found. Therefore:

- Desktop/tablet/mobile layouts were audited from source and existing tests.
- Actual visual overlap and contrast could not be verified in a browser.
- Final implementation readiness still requires a visual pass after Phase 6.2 authorization.

## 16. Phase 6.2 implementation record

### Semantic variables

The semantic contract uses the existing `--semantic-*` naming convention and adds:

- `--semantic-surface`
- `--semantic-surface-foreground`
- `--semantic-success`
- `--semantic-success-foreground`
- `--semantic-warning`
- `--semantic-warning-foreground`
- `--semantic-danger`
- `--semantic-danger-foreground`
- `--semantic-info`
- `--semantic-info-foreground`
- `--semantic-focus-ring`

These variables are defined for light, dark and high-contrast roots. Existing variables such as `--semantic-card`, `--semantic-muted`, `--semantic-border`, `--semantic-primary`, `--semantic-accent`, `--semantic-destructive` and `--semantic-ring` remain compatible.

### Environment accents

The environment contract supports `home`, `okedi`, `yuki` and `amara` through `data-environment` and exposes:

- `--environment-accent`
- `--environment-accent-foreground`
- `--environment-accent-muted`
- `--environment-accent-border`

Aliases are defined for the existing light/dark themes. Home remains neutral/orange-primary; Okedi uses existing purple identity values; Yuki uses cyan; Amara uses pink. Environment accents do not replace success, warning, danger or info variables.

### Tailwind mappings

`tailwind.config.ts` now maps `surface`, `success`, `warning`, `danger`, `info`, and `environment` variants to the CSS semantic variables.

### Navigation migration

- `navigationRegistry.ts` no longer stores inline environment hex colors.
- `GlobalNav.tsx` applies `data-environment` to the navigation and environment controls and replaces inline selected-indicator styles with semantic environment classes.
- `MobileNav.tsx` applies `data-environment` to the top, bottom and More navigation surfaces and selected environment controls.
- The navigation route/capability registry and switching behavior remain unchanged.

### Theme and high contrast

The theme provider and `mtaa-dao-theme` persistence key remain unchanged. Environment selection is independent of theme selection.

The high-contrast implementation was reconciled where `index.css` previously used legacy `--background`, `--foreground`, `--border`, and related names. Focus indicators now use `--semantic-focus-ring`. A remaining limitation is that high contrast is not exposed as a separate persisted theme setting, and no browser-level contrast measurement was run.

## 17. Phase 6.3 implementation record

### Existing primitives reused

- `Money` remains the shared amount formatter.
- `fintech-states.tsx` remains the shared operational-state module.
- `Skeleton`, `EmptyState`, `ErrorState`, `StatusBadge`, `TransferTimeline`, `ServiceFeatureGate`, and existing button/dialog primitives are reused.

### Money behavior

Before Phase 6.3, `Money` converted null, undefined, non-numeric strings and non-finite numbers to numeric zero. It now:

- renders numeric zero as zero;
- renders null/undefined/blank/invalid/non-finite values as `Unavailable`;
- preserves positive and negative numeric formatting;
- requires an explicit currency for a valid monetary display;
- preserves hidden-value formatting and privacy behavior;
- preserves existing size, signed, direction, decimals and class-name APIs.

Direct caller fallbacks that fabricated zero were migrated for wallet and escrow values. Activity now renders a genuine numeric zero when one is present instead of suppressing all zero amounts.

### Financial context contract

`financial-context.tsx` introduces:

- explicit `FinancialScope` values: `personal-wallet`, `linked-exchange`, `dao-treasury`, `escrow`, `forecast`;
- optional currency, custody, valuation source and as-of metadata;
- stale and projected labels;
- a separate `FinancialFreshness` primitive.

The contract does not infer ownership or valuation source. Callers must provide authoritative metadata.

### Operational state contract

`fintech-states.tsx` now includes loading, partial, stale, gated, unauthorized and success states in addition to empty, error, status and timeline primitives. Existing state surfaces use semantic success/warning/danger/info/surface/border/muted tokens instead of fixed dark-slate palettes.

Status meaning remains textual and icon-supported. Environment accents are not used to communicate status.

### Known limitation

Only direct `Money` call sites and the feature gate received Phase 6.3 migrations. The repository still contains many unrelated calculations that use `|| 0` or `?? 0`; those are outside the shared primitive contract and should not be rewritten without confirming the underlying data semantics. Browser contrast and complete dashboard visual verification remain deferred to later phase work.

### Verification record

- Money and financial/operational primitive tests: 2 test files, 9 tests passed.
- TypeScript: exit code `0`.
- ESLint: exit code `0`, with test-file ignored-pattern warnings only.
- `git diff --check`: exit code `0`.

## 18. Phase 6.3.1 semantic-correctness record

- Activity wallet transactions preserve their API-provided currency and no longer default missing currency to CELO.
- KES ramps retain KES; cash-out ramps use only an explicit source/currency field.
- Profile contribution totals no longer claim USD currency because the aggregate API does not provide one mixed-currency denomination.
- Recent profile contributions use their explicit contribution currency only.
- Escrow and escrow-confirmation values use the escrow API currency only when present; no cUSD or CELO fallback remains.
- `StatusBadge` now renders `Unknown` for missing/empty status and never converts it to Pending.
- Unknown non-empty status values remain visible as their raw status text.
- Stale financial context without an as-of timestamp displays `Timestamp unavailable`.
