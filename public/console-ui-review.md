# Drevanta console UI review

3 December 2026

These changes implement the annotated review around the retained v1.7 controllers and source data. The authoritative prototype, eight extracted behavior modules and five source styles are unchanged.

| Review item | Implemented behavior |
| --- | --- |
| Search | One compact border around icon and input; nested input chrome and focus shadows reset; the inherited vertical transform is removed to center the icon |
| Sidebar density | Vertical navigation inset reduced from 7px to 5px; desktop minimum row height 36px; coarse-pointer minimum 44px |
| Grid/list placement | Removed from the domain overview; added to applications on Overview and Applications; existing address-collection controls retained; separate application/address preferences |
| Toggle size | 28px desktop buttons, smaller icons/insets; 44px touch targets |
| Domain row | Subdomain count and status chip removed; green/amber/red icon background follows connection state; accessible status and tooltip remain |
| Assistant | Smaller 32px desktop launcher; 44px coarse-pointer minimum |
| Address TYPE / OPENS / CONNECTION | Columns removed; source connection state moves to an accessible dot before the hostname; original destination management remains available through actions |
| SSL | Green closed lock when Active; red unlocked lock otherwise; precise state in accessible name and tooltip |
| Tables | Six-pixel top/bottom padding on table headers and cells across main screens and dialogs |
| Mailbox setup | Every original mailbox row gets Open Mail with selected-address context; the Drevanta Mail side pane is removed |
| Sidebar and onboarding themes | Eight semantic sidebar roles per theme; profile, navigation and server summary follow palette/mode; setup shares those roles and parent appearance controls |
| Setup density and progress | 20px panel inset, compact 40px review rows, quiet semantic dividers, 26px desktop Edit buttons; progress uses the contrasting selected surface/text pair; appearance controls move into a header bar |
| Nameservers | Domain DNS hosting and assigned pair remain prominent; repeated values/summaries removed; shared settings and registrar steps are disclosures |

## Setup and Mail preservation

`scripts/build-console-enhancements.mjs` generates a themed onboarding document from the pinned original first-run document. It adds external styles and an appearance-only script. Every original inline behavior script remains byte-identical. Claim validation and forwarding, administrator validation, optional MFA, IP/custom-domain choice, DNS checking, review, completion and the parent handoff retain their original IDs and handlers. The original setup document remains available as the baseline.

The Mail preview is generated from the original `openMailClient` function. Its title and selected mailbox identity now use the row's address, and its styles follow the selected theme. Sample messages and preview limitations remain explicit; opening a mailbox does not provision an account or send/receive email. The original Create mailbox and Forwarder actions remain available.

## Validation

`npm run check:console` exercises the authored rows, address and application layouts, search/framework filters, source links and deployment controls, Nameservers copy/save/hosting selection, per-mailbox preview context, original setup scripts, all ten palette/mode combinations and all seven installation screens. `npm run check:domains` covers domain creation, long names, filters, search and the fixed root list. `npm run check:parity` compares 155 original-controller scenarios against the exported Next.js shell. Token checks include navigation text contrast in every theme. The setup progress fill/track use an existing color pair checked at a minimum 4.5:1.

These are DOM interaction and CSS-contract checks with browser API polyfills. They establish neither native browser behavior nor visual parity. The available browser reaches the private site's sign-in gate; the managed preview relay is unavailable. Responsive rendering, native focus/dialog integration and assistive technology behavior still need browser review.

The source's existing previews and limitations are recorded in `UNIFIED-v1.7-PARITY.md`. A component-by-component React rewrite and live infrastructure integration remain separate work.

The product-flow review in `DOMAIN-FLOW-REVIEW.md` distinguishes existing behavior from recommendations for externally hosted sites and mail-dependent services. This UI change adds no package dependencies, deployment wizard, domain destination type or mail provisioning behavior.
