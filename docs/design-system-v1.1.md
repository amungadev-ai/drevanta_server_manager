# Drevanta design system v1.1

> Preservation addendum: the selective first conversion described below has been superseded by the complete v1.7 preservation host. See `UNIFIED-v1.7-PARITY.md` for current architecture, scope, evidence and source limitations. The spacing/type/token decisions in this document remain the design reference.

3 December 2026 · Card density and hierarchy refinement · First Next.js conversion slice

This document records the changes implemented after reviewing `Drevanta-Unified-v1.7.html` and the supplied Amunga v1 specification and reference. It supplements the retained v1 specification. The Next.js project is a working interface demonstration with local data; it does not manage real infrastructure.

## Review findings

- The v1 specification gives every card a 24px inset, with 18px on mobile. That is appropriate for an editor but unnecessarily roomy for a metric or short application summary.
- The prototype mixes original styling, design-system overrides, responsive repairs, and multiple compact/polish passes. Several style IDs recur. Copying that cascade into React would preserve conflicting sources of truth.
- Application cards separate the icon/status row, title, domain, framework, source, and footer into several vertical groups. Grouping identity information removes a row without deleting information.
- The supplied v1 typography reaches from 36px page headings to 11px table headings. A dashboard benefits from a narrower hierarchy and a 12px minimum for secondary metadata.
- Structural borders and control borders have different jobs. Applying the stronger control border to every panel makes the page visually busy.
- The self-contained design-system HTML contains its token JSON, font faces, font licenses, and reference behavior. The separate token/CSS/JS files mentioned by the written specification were not attached. The conversion extracts the provided embedded data rather than inventing replacements.

## Brand and theme

Retain Inter and JetBrains Mono, bundled with their supplied license notices. Retain Original, Slate, Sand, Sage, and Mauve in both light and dark modes. The Original light palette retains the deep green sidebar; other palettes and modes use matching semantic navigation colors. The installation screens share those same roles and appearance preferences.

`src/design-system/tokens.json` is the editable source of truth. `npm run tokens` generates `src/styles/tokens.css` and the downloadable JSON/specification. All ten themes have the same 83 color roles: the original 74, `--danger-text`, and eight navigation roles for the background, text, muted text, border, selected background/text, accent, and hover background.

The workspace canvas binds to `--raised`; card surfaces bind to `--overlay`. These aliases preserve the supplied palette values and give cards clear separation. Text, feedback, controls, and focus retain their semantic roles.

| Role | Token | Use |
| --- | --- | --- |
| Primary | `--text` | Headings, values, essential information |
| Secondary | `--secondary` | Supporting descriptions and control labels |
| Muted | `--muted` | Nonessential metadata; never disabled by opacity |
| Action | `--action-fill` / `--action-text` | Primary decisions |
| Destructive | `--danger-fill` / `--danger-text` | Confirmed destructive decisions |
| Structural border | `--border` | Cards, dividers, grouped rows |
| Control border | `--control-border` | Input boundaries, selects, secondary buttons |
| Focus | `--focus-ring` | 2px outline with 3px offset |
| Navigation | `--sidebar-*` | Sidebar and installation rail, selected/hover states, profile and server summary |

Functional text pairs are checked at 4.5:1 or higher. These checks cover literal token pairs, not every composited browser state. Structural borders intentionally remain quieter than control boundaries.

The current console review is documented in `CONSOLE-UI-REVIEW.md`: single-shell search fields; compact domain rows without a layout toggle; grid/list controls on application and address collections; three-column address tables with connection dots and accessible SSL icons; six-pixel vertical table-cell padding; per-mailbox Mail actions; and a shorter Nameservers view with shared settings in a disclosure. Setup uses compact, consistent review rows, quiet dividers, a contrasting progress fill and a separate appearance header. These changes apply around the preserved v1.7 controllers.

## Typography

Root: 16px. Body: 16/24px, weight 400. Use rem values and 100% layout scale. Density must never use CSS zoom, transforms, a smaller root, smaller text, or thinner text.

| Role | Size / line height | Weight | Color |
| --- | --- | --- | --- |
| Page title | 28 / 36px; 26 / 34px mobile | 600 | Primary |
| Section title | 18 / 26px | 600 | Primary |
| Card title | 16 / 24px | 600 | Primary |
| Metric value | 28 / 32px | 600, tabular | Primary |
| Body / page description | 16 / 24px | 400 | Secondary |
| Labels | 14 / 20–21px | 500 | Primary or secondary |
| Control / table text | 14 / 20–21px | 400 | Primary or secondary |
| Metadata / status | 12 / 18px | 400 / 500 | Muted or semantic |
| Technical values | 12 / 20px | 400 | Secondary |

Use weight 600 for headings and important values, 500 for navigation/labels/status, and 400 for descriptions/metadata. Do not bold every line of a card. Keep primary titles and values at full contrast. Heading and paragraph components have no default outer margins.

## Card anatomy and density

| Role | Compact inset | Comfortable inset | Examples |
| --- | --- | --- | --- |
| Compact card | 16px | 20px | Metric, application, short summary |
| Standard panel | 20px | 24px | Content, details, grouped lists |
| Form section | 24px | 24px | Settings, editors, longer inputs |

Cards have a 1px structural border, 8px radius, and small theme-specific shadow. Do not set fixed heights on content cards. Card heights follow content. Allow long project names to wrap, and use explicit truncation only for secondary references such as domains/repositories. Full values remain in the accessible text and application details.

Parents own outer spacing. Cards own their inset. A final paragraph must not contribute an extra bottom margin. Use 8px for title/supporting-text relationships, 12px between related groups, 16px between distinct card sections, and 24px between page sections. Grid gaps are 12px compact and 16px comfortable. Do not stack child margins on top of grid/stack gaps.

The application card has four groups:

1. One horizontal identity group: 36px framework icon, project name and domain, status.
2. Framework, branch, and environment on one metadata line.
3. Repository reference on a secondary line.
4. A separated footer with deployment time and a management label.

The complete card is a single link. Avoid a full-card overlay link combined with nested interactive links/buttons. Place distinct actions on the application detail screen.

Metric cards use one label/capacity row, a value/sparkline row, and supporting metadata. Sparklines are decorative summaries and have `aria-hidden`. The monitoring screen provides a labeled chart and a textual data alternative.

Domain collections use aligned rows in one panel. Avoid wrapping each short domain row in a padded card inside another padded card. Each row preserves identity, destination, connection state, and a named management action.

The living design-system page compares a v1 spacing specimen against the actual reusable v1.1 application card. It measures rendered heights at the current viewport. This is a spacing comparison, not a pixel-identical reconstruction or screenshot of the entire original prototype.

## Layout and responsive rules

- Desktop sidebar: 240px. Topbar: minimum 64px. Content: maximum 1600px; 32px horizontal gutter (40px on large screens).
- Sidebar becomes a semantic modal drawer at 950px and below. It closes after navigation, with the page heading receiving focus.
- Card collections use content-width container queries: three columns, then two below 880px of available content, then one on mobile.
- At 600px and below, main gutters are 16px, metric cards become compact horizontal rows, detail metrics use two columns, forms use a 20px inset, and controls wrap.
- Table content may scroll horizontally while page-level overflow is avoided. Headers and task-critical cell values remain available.
- Coarse-pointer action/control targets are at least 44px. Desktop standard controls remain 40px; secondary small actions may be 32px.
- Reduced motion removes animation/transitions; forced colors accepts system overrides.

Comfortable density changes spacing only. It does not change theme, text size, control labels, content, or interaction behavior.

## Implemented behavior

| Component | Implemented contract |
| --- | --- |
| Buttons | Primary, secondary, ghost, destructive, small, disabled, busy; focus retained while busy; repeat activation blocked |
| Select | Select-only combobox, hidden named native select for form data, listbox, selected/active/disabled states, arrows, Home/End, PageUp/PageDown, typeahead, Enter/Space commit, Tab commit, Escape rollback, outside dismissal, viewport placement |
| Dialog | Native `showModal`, inert background, Escape dismissal, scroll lock, explicit title/description, initial focus, focus restoration |
| Confirmation | `alertdialog`, Cancel initial focus, destructive action, no backdrop dismissal |
| Tabs | Roving tab stop, manual activation, Left/Right/Home/End focus movement, Enter/Space activation, associated panels |
| Navigation | Real Next.js routes, `aria-current`, keyboard focus, mobile modal drawer |
| Fields | Visible labels, 40px control shell, 14px text, placeholder/readonly/invalid roles, associated helpers/errors; app forms use explicit validation |
| Notifications | Success/status feedback, 4-second timer, pause on hover/focus, named dismiss action, three visible notifications plus FIFO queue |
| Tables | Semantic headings, horizontal overflow; application sorting, collection filters, bounded pagination, explicit empty states |
| Preferences | Five palettes, two modes, two densities, editable workspace name, local persistence, reset confirmation |

The v1 reference remains available for the broader component catalog. Components outside this implemented slice are not claimed to have been migrated or browser-certified.

## Next.js architecture

| Location | Responsibility |
| --- | --- |
| `src/app` | App Router pages and shared layout |
| `src/design-system/tokens.json` | Foundation, themes, geometry, and density data |
| `src/styles` | Generated variables and bundled fonts |
| `src/components/ui.tsx` | Reusable UI primitives |
| `src/components/application-card.tsx` | Shared application identity/card geometry |
| `src/components/metrics.tsx` | Shared metric cards and decorative sparklines |
| `src/components/workspace-provider.tsx` | Demo state, preferences, local persistence, notifications |
| `src/lib/demo-data.ts` | Typed original sample data |
| `public/reference` | Unmodified uploaded prototype and v1 reference |

Use actual React components and typed data. Do not embed the original application in an iframe, inject the legacy runtime through `dangerouslySetInnerHTML`, or preserve the old global DOM event router as the application architecture.

The first slice uses a static Next.js export so the UI can be reviewed without infrastructure credentials. Later server APIs can replace the provider operations. Static export does not supply authentication, Server Actions, or live infrastructure operations.

## Conversion coverage

Implemented: overview; monitoring; application cards/list, search, framework filters, sorting, pagination, draft creation; application overview/deployments/logs/settings; deployment history/details; domains list/search/filter/local reference creation; database list/details; appearance and workspace settings; living design-system page; original reference access.

Still to convert: website upload and ZIP inspection, file manager, services, cron, security, backups, developer console, full database provisioning/access controls, and the remaining original platform workflows.

Still to connect: account authentication, real repository access, server APIs, runtime management, deployment pipelines, DNS/certificate provisioning, durable server storage, and real monitoring/logs. Demo operations are labeled and never issue these actions.

## Validation and limits

Run `npm run tokens`, `npm run check:tokens`, `npm run typecheck`, `npm run build`, and `node scripts/check-export.mjs`. The token check covers completeness, undefined CSS variable references, literal text contrast pairs, sidebar contrast, and the absence of layout zoom. The export check covers expected routes, local links/assets, downloadable references, bundled fonts, and basic accessibility markup.

The managed preview service was unavailable during this conversion. Browser rendering, actual dialog/focus integration, responsive visual QA, and assistive technology behavior remain unverified. The first slice is reviewable source and a working UI demonstration, not an accessibility conformance certification or completed backend migration.

Next.js static export configuration follows the official documentation: https://nextjs.org/docs/app/guides/static-exports .
