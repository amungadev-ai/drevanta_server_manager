# Domains & DNS interface refinement

3 December 2026

Domain rows use three explicit slots: a connection-colored icon, domain identity with DNS mode, and Manage domain. The repeated subdomain count and visible Connected chip have been removed as requested. Connection state remains available through the icon's accessible name and keyboard/hover tooltip. Long names can wrap, and the action keeps its own column at narrower content widths.

The statistics strip has explicit item/label gaps and correct singular wording. Filter labels and counts have an 8px gap. The lower summary uses spaced items, quiet dividers and a wrapping layout.

Search uses one bordered shell with a 16px icon and an unbordered input. An explicit input reset takes priority over the generic input rule that caused the double border. Search remains the original source input and filtering behavior.

The domain overview stays a compact list with no List/Grid toggle, as requested in the follow-up review. Its search, filters, counts and management links are retained. Address tables keep their existing List/Grid controls, with a separate selection stored under `drevanta-domains-layout-v1`. Application collections on Overview and Applications now have their own List/Grid control and `drevanta-applications-layout-v1` preference. These controls use native buttons, `aria-pressed`, collection associations and live announcements; they reuse the original rows/cards, filters and actions.

Address tables retain DOMAIN, SSL and actions. TYPE, OPENS and CONNECTION columns are removed. A green/amber/red dot before each hostname conveys its source connection state, with an accessible name and keyboard/hover tooltip. SSL shows a green closed padlock for Active and a red open padlock otherwise, with the precise source status in its accessible name and tooltip. Grid mode presents those same cells as address cards. List mode permits horizontal scrolling on narrow screens.

All console table cells, including DNS records, use **6px vertical padding**. Desktop row actions are compact; coarse-pointer targets retain a 44px minimum. Values, validation, destination management, copying and DNS review/apply actions still use the original handlers.

The Nameservers tab shows the domain's hosting choice and, for managed DNS, its assigned pair and delegation checks. Registrar steps and shared server DNS settings are disclosures. The original form fields, pair-copy action, DNS-mode choice and save/check behavior remain available. Repeated summaries and the duplicate live-preview values are removed from the default view.

Implementation lives in `public/workspace-enhancements/domains.js`, `domains.css`, `console.js` and `console.css`; the Next.js lifecycle component loads these after the original modules. The eight original v1.7 scripts and five original styles remain byte-identical to the supplied source.

The source comparison suite checks 155 controller scenarios. Separate domain and console suites check the authored interactions and CSS contracts. The private live page requires sign-in in the available browser, and the managed preview relay is unavailable. Actual browser rendering, responsive visual parity and native focus behavior remain unverified.
