# Mtaa Design System Specification

## Intent

Create one coherent design foundation with environment-specific expression. This is a systems specification, not a visual refresh or a requirement to replace every existing component at once.

## Existing foundations

- `client/src/styles/theme-variables.css` defines light semantic colors, typography, spacing and a `.dark` section.
- `client/src/styles/design-tokens.ts` re-exports color, typography, spacing, animation, elevation, radius and visual token modules.
- Shared primitives exist under `client/src/components/ui/`.
- Screens such as `OkediDashboard`, `AmaraDashboard` and the navigation components also use substantial direct Tailwind colors and environment-specific hard-coded values. Existing token presence is not consistent token adoption.
- `ServiceFeatureGate` already provides loading, gated, inline and fallback presentations; use it as a reference for feature availability messaging, not as the only state component.

## Shared design foundations

| Foundation | Specification |
|---|---|
| Typography | Use the existing sans family for interface/body, consistent heading scale and line-height tokens. Reserve mono for addresses, IDs, numeric diagnostics and code. Use tabular numerals for money and rates. |
| Spacing and grid | Use the existing spacing scale and a responsive content grid. Establish one maximum content width and predictable section spacing; avoid per-page custom breakpoints. |
| Semantic color | Use semantic roles (`background`, `foreground`, `surface`, `muted`, `border`, `primary`, `success`, `warning`, `danger`, `info`) rather than assigning meaning directly to brand hues. Never convey transaction or permission status by color alone. |
| Border, radius, elevation | Standardize low-emphasis separators, surface radius and elevation tokens. Reserve strong elevation for overlays and critical actions. Avoid stacking multiple card outlines. |
| Focus and accessibility | Visible keyboard focus, logical tab order, labels for icon-only controls, accessible dialog/dropdown behavior, reduced-motion support and contrast-safe light/dark variants. |
| Buttons and forms | One shared primitive, consistent variants/sizes, disabled/loading semantics, error/help copy, and confirmation for financial or irreversible actions. |
| Navigation | One route/capability model rendered into desktop, tablet and mobile variants. Active state is route-aware, not duplicated per device. |
| Data display | Shared money, percentage, timestamp, address, table, badge and trend primitives. Currency and scope labels are mandatory; missing is not zero. |
| Status states | Shared skeleton, empty, error, partial, stale, gated, unauthorized and success components. Retry and action behavior is explicit. |

## Global versus environment-specific tokens

Keep typography, spacing, grid, interaction, elevation, borders, semantic feedback colors and component APIs global. Define environment-specific semantic aliases for a small accent/highlight set and optional surface treatment:

```css
/* Illustrative token contract; names and values require implementation review. */
[data-environment="okedi"] { --environment-accent: var(--color-purple-base); }
[data-environment="yuki"]  { --environment-accent: var(--color-cyan-base); }
[data-environment="amara"] { --environment-accent: var(--color-emerald-base); }
```

The examples communicate the alias boundary, not a mandate to retain these exact hues. Environment accents may decorate headers, selected navigation and non-critical charts. They must not redefine success/error/warning semantics or reduce contrast.

### Environment personalities on shared components

- **Okedi:** calm, welcoming, clearly grouped community identity and selected-DAO context; accessible labels and generous breathing room.
- **Yuki:** compact analytical data layouts, chart/table hierarchy, explicit market timestamps and risk/status indicators; density must remain responsive.
- **Amara:** editorial hierarchy, readable research text, clear thesis/source/freshness attribution, and strong separation between observation and forecast.

## Theme compatibility

- Preserve the existing light and dark theme behavior; components must use semantic tokens rather than assume a dark background.
- Environment accent aliases must be defined for both themes or remain contrast-safe in both.
- Never encode a value's meaning solely through accent color. Pair with text/icon/status.
- Test contrast for normal and muted text, borders, focus rings, badges and charts in both themes.
- Keep user-selected theme independent of environment selection.

## Responsive layout and navigation

Use one breakpoint contract and test actual project Tailwind configuration. The current `GlobalNav` appears from `md`; the `MobileNav` top bar remains until `lg`; this overlaps at tablet sizes. Resolve by defining a single tablet navigation mode, not by adding another duplicate menu.

- **Desktop:** persistent platform navigation, environment switch, optional contextual DAO selector, full workspace navigation, breadcrumbs.
- **Tablet:** compact global navigation with an explicit environment menu and community selector; do not render both desktop and mobile headers.
- **Mobile:** platform Home entry and environment switch in reachable top-level controls; bottom navigation for a small set of current-workspace destinations; remaining links in an accessible “More” menu. Community context is visible and switchable without relying on desktop-only controls.
- **All sizes:** keep focus management, current-route semantics, screen-reader labels, active scope identity and an escape path to Home.

## Financial and operational component conventions

- Show asset quantity and currency separately from fiat valuation.
- A fiat valuation must identify currency, source and update time when available.
- Distinguish personal wallet, linked exchange, DAO treasury, pending/escrow and forecast values.
- A stale result has a stale marker and timestamp. A failed result never inherits the success color/state.
- Charts use semantic labels and accessible summaries. Forecasts are visually distinct from actuals.
- Permission-disabled actions explain the missing permission; unavailable integrations explain setup or failure.

## Adoption sequence

1. Map existing tokens and primitive variants; identify direct color/style exceptions.
2. Add semantic environment aliases without removing current values.
3. Migrate shared shell and status/data primitives first.
4. Migrate Home, Okedi, Yuki and Amara section-by-section with screenshot and accessibility checks.
5. Retire duplicated styles only after route and theme regression tests pass.

See the [implementation roadmap](mtaa-implementation-roadmap.md) for phase gates.

