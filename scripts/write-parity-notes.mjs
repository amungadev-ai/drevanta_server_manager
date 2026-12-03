import { readFileSync,writeFileSync,mkdirSync,existsSync } from 'node:fs';
const manifest=JSON.parse(readFileSync('src/generated/unified-manifest.json','utf8'));
const report=JSON.parse(readFileSync('docs/parity/verification.json','utf8'));
if(report.sourceSha256!==manifest.sourceSha256)throw Error('Parity evidence belongs to another source version.');
const missing=manifest.formHandlers.filter(name=>!report.formsSubmitted.includes(name));
const pageRows=Object.entries(manifest.pages).map(([route,label])=>`| ${label} | \`#${route}\` | Original renderer and actions retained |`).join('\n');
const scriptRows=manifest.scripts.map(asset=>`| ${asset.path.split('/').at(-1)} | ${asset.bytes} | \`${asset.sha256}\` |`).join('\n');
let content=`# Drevanta unified v1.7: preservation and parity

3 December 2026

## What changed after the first conversion

The earlier Next.js reconstruction implemented selected screens and simplified important workflows. It did not preserve the complete unified prototype. The product workspace now uses the original v1.7 interface and all eight original behavior modules. The approved v1.1 design tokens are applied through a separate visual layer.

This is a preservation stage inside Next.js. The static application shell is rendered as a React element tree, and a small client lifecycle component initializes the exact original scripts in their original order. The product workspace is not embedded in a new iframe. The first-run setup iframe serves a generated themed copy of the original document, with every original inline behavior script and the parent/child message handoff retained. Its exact original document remains the baseline. No product controller has been silently replaced with a new simulation.

The product renderers/controllers still use the original imperative code. A complete component-by-component React rewrite is not claimed. Extracting those controllers and product components is the next stage, with the retained prototype and differential tests as the baseline.

## Authoritative source

- Supplied file: \`Drevanta-Unified-v1.7.html\`.
- Retained copy: \`public/reference/prototype-v1.7.html\`.
- SHA-256: \`${manifest.sourceSha256}\`.
- ${manifest.scripts.length} scripts and ${manifest.styles.length} styles are extracted without changing their contents.
- ${Object.keys(manifest.pages).length} top-level pages plus the original Stored files alias.
- ${manifest.actionHandlers.length} original action-switch branches.
- ${manifest.formHandlers.length} fixed form handlers, plus the class-delegated \`db-remote-form\` service forms.
- ${manifest.applicationTabs.length} application tabs, ${Object.keys(manifest.workspaceSections).length} workspace settings sections, and ${manifest.firstRun.screens.length} installation screens.

The JSON source inventory records the exact route names, form IDs, actions, setup handlers, source positions, and checksums. Counts above describe source retention. They are not claims that every branch has had browser testing.

## Sections retained

| Section | Original route | Status |
| --- | --- | --- |
${pageRows}
| Stored files | \`#storage\` / File manager → Stored files | Original alias, storage and credential/link flows retained |

Original sidebar grouping, collapsible navigation, drag reordering, mobile navigation, profile, logout preview, search, help, notifications and the context-aware AI approval preview remain in the source interface.

## Flows retained

| Area | Retained flow |
| --- | --- |
| First-run installation | Claim token → administrator → optional MFA → IP/domain choice → DNS connection → review → completion → dashboard handoff; all seven screens remain |
| Application creation | Source → Configure → App URL → Deploy, with Back/Continue, validation, environment variables, advanced runtime settings and deployment stages |
| Application sources | GitHub repository/branch, ZIP upload and inspection, and an existing File manager folder |
| ZIP/files | Bundled sample ZIP, manifest inspection, root selection, upload errors, extraction destination, folder creation, existing-folder application creation and update workflow |
| Application operation | Start/stop/restart, simulated requests, deployment history, runtime/deployment log views, search/level/source filters, copy/download, environment editing, source/runtime/policy settings, rename and typed deletion |
| Databases | MySQL/PostgreSQL creation, users, scoped grants/custom privileges, assignment/revocation, passwords, app bindings, connection strings, private/SSH/direct access configuration and admin previews |
| Domains | Domain/subdomain creation, destination assignment, managed/external DNS selection, nameserver/glue configuration, readiness checks, primary URL selection, removal and email previews |
| DNS changes | Type-specific fields, validation, exact before/after review, Back and Apply, record edit/removal and address repair |
| SSL | Domain selection, automatic request, HTTPS/renewal preferences, details/activity, and sample-only custom certificate workflow |
| Stored files | Local file selection, API scopes/credentials, revocation and expiring demonstration links |
| Cron | Schedule validation, application association, pause/enable, run preview, deletion and reassignment after an application is removed |
| Settings | General profile/regional/notification preferences, server identity/infrastructure, security/backup previews, integrations/webhook preferences, developer access/tokens, password/sign-out preview and reset confirmation |
| Planned modules | Original website/service/server/security/backup/developer/mail previews remain explicit previews; no backend behavior is fabricated |

## What the visual layer changes

\`public/unified-v1.7/design-tokens.css\` maps the approved semantic tokens to the prototype's original \`dark\` class and \`data-palette\` selectors. \`design-refinement.css\` adjusts spacing, type and surfaces without removing controls, changing IDs, rewriting labels or changing action bindings.

- 100% scale; no 90% page zoom.
- 16px compact metric/application cards, 20px content panels, 24px form sections.
- Application identity/status grouped with CSS grid while keeping the original DOM and link behavior.
- Clearer heading/value/body/metadata hierarchy; semantic text/control/surface colors.
- Five palettes and both light/dark modes remain under the original controls.
- Native first-run layout, setup behavior, source validation, state model and planned-feature boundaries remain intact.

## Verification evidence

- ${report.differentialScenarios} comparison scenarios passed against the original uploaded source and the actual exported Next.js shell.
- All ${manifest.scripts.length} behavior scripts and all ${manifest.styles.length} retained styles are byte-identical to the supplied source.
- ${report.actionsExercised.length} distinct action names were exercised through source controls. Remaining action branches are retained verbatim, but not all have been individually exercised.
- ${manifest.formHandlers.length-missing.length}/${manifest.formHandlers.length} fixed form handlers were submitted; dynamic service forms exercised: ${report.formsSubmitted.filter(name=>!manifest.formHandlers.includes(name)).join(', ')||'none'}.
- Setup validation and the claim/admin/MFA/domain/review/completion sequence were compared separately using the original embedded document.
- TypeScript and the production export are checked, along with exported routes/assets and the token contrast/completeness checks.

These are DOM-level differential tests. Both sides use the same test polyfills for native dialogs, clipboard, file objects, clocks and browser APIs. Actual browser rendering, responsive layout, native focus/dialog integration, file-picker behavior and assistive technology remain unverified because the managed preview relay is unavailable. A blanket “100% end-to-end verified” claim would be inaccurate.

## Pre-existing source limitations

1. The original Security settings renderer first creates an MFA/member-management block, then overwrites \`body\` with a later Security settings template. The \`mfa-setup\` and \`access-management\` handlers remain in the source, but those controls are not reachable in that original settings view. The parity tests identify the same condition on both sides. This preservation change does not silently invent or alter that flow.
2. The original SSH-key manager link points to \`Drevanta-ssh-keys.html\`. That file was not among the supplied attachments. The reference is retained and recorded; its application has not been recreated from assumptions.
3. Authentication, real server execution, DNS/certificate provisioning, email delivery, backups, agents and external service integrations were already previews or unconnected in v1.7. Retaining those previews does not make them live backend operations.

## Where to work next

| File | Responsibility |
| --- | --- |
| \`src/generated/unified-shell.json\` | Source-derived static shell as a React tree |
| \`src/components/unified-shell.tsx\` | React rendering of that shell |
| \`src/components/unified-workspace.tsx\` | One-time original runtime initialization |
| \`public/unified-v1.7/*.js\` | Exact original behavior/model modules |
| \`src/design-system/tokens.json\` | Approved editable tokens |
| \`public/unified-v1.7/design-refinement.css\` | Visual refinements applied to original components |
| \`scripts/extract-unified.mjs\` | Reproducible source extraction and inventory |
| \`scripts/check-unified-parity.mjs\` | Source/Next.js DOM comparison scenarios |
| \`docs/parity/verification.json\` | Executed scenarios, submitted forms, covered actions and limitations |

Use \`npm run preserve:extract\` only against the retained authoritative file; extraction checks its pinned hash. Use \`npm run tokens\` after editing design tokens. Build before running parity checks so they inspect the actual Next.js output. Component extraction should keep these comparisons passing and add coverage for the component being replaced.

## Preserved script checksums

| Script | Bytes | SHA-256 |
| --- | --- | --- |
${scriptRows}
`;
if (existsSync('docs/parity/domain-views.json')) {
  const domainReport=JSON.parse(readFileSync('docs/parity/domain-views.json','utf8'));
  if(domainReport.sourceSha256!==manifest.sourceSha256)throw Error('Domain checks belong to another source version.');
  content+=`\n## Authorized Domains & DNS presentation update\n\nThe domain overview remains a compact list without a view toggle. Address collections retain saved grid/list controls; applications have their own view controls on Overview and Applications. Domain rows use colored connection icons, identity and an independent action slot. Address tables omit TYPE, OPENS and CONNECTION columns, use a labeled connection dot before each hostname, and show accessible SSL icons. Aggregate statistics, tab counters and summaries have explicit spacing. All console tables use compact vertical padding. The original models, validation and actions are unchanged. The separate Domains & DNS suite passes ${domainReport.checks} interaction/CSS contract checks; these do not replace the original controller comparisons or establish browser visual parity. See [the UI notes](/domains-dns-ui.md) and [the domain verification evidence](/parity/domain-views.json).\n`;
  mkdirSync('public/parity',{recursive:true});
  writeFileSync('public/parity/domain-views.json',JSON.stringify(domainReport,null,2)+'\n');
  writeFileSync('public/domains-dns-ui.md',readFileSync('docs/DOMAINS-DNS-UI.md','utf8'));
}
if(existsSync('docs/parity/console-review.json')){
  const consoleReport=JSON.parse(readFileSync('docs/parity/console-review.json','utf8'));
  if(consoleReport.sourceSha256!==manifest.sourceSha256)throw Error('Console review checks belong to another source version.');
  content+=`\n## Annotated console review\n\nThe authored presentation layer also resets nested search-field chrome and the icon's inherited transform, reduces navigation/control/assistant geometry, applies matching sidebar and installation themes, adds selected-mailbox Open Mail actions, removes the mail side pane, and simplifies Nameservers with shared settings in a disclosure. Setup has compact review rows and Edit controls, quiet dividers, a contrasting progress track/fill, and appearance controls in a separate header. The setup is generated from the original document with byte-identical inline behavior scripts. The Mail preview is generated from its original function with selected-mailbox identity and theme additions. The separate console suite passes ${consoleReport.checks} DOM interaction/CSS contract checks, including application layout/search/filter preservation, all ten palette/mode combinations and all seven setup screens. See [the review notes](/console-ui-review.md) and [verification evidence](/parity/console-review.json). The private live-site browser requires sign-in and the local preview relay is unavailable; visual/native browser verification remains outstanding.\n`;
  mkdirSync('public/parity',{recursive:true});writeFileSync('public/parity/console-review.json',JSON.stringify(consoleReport,null,2)+'\n');
  writeFileSync('public/console-ui-review.md',readFileSync('docs/CONSOLE-UI-REVIEW.md','utf8'));
}
if(existsSync('docs/DOMAIN-FLOW-REVIEW.md')){
  writeFileSync('public/domain-flow-review.md',readFileSync('docs/DOMAIN-FLOW-REVIEW.md','utf8'));
  content+=`\n## Domain and Email flow review\n\n[The source audit and product recommendation](/domain-flow-review.md) distinguish DNS management from per-hostname website destinations and Email prerequisites. The current model supports local app/file/redirect destinations; its readiness logic expects the example VPS. External-host DNS records are editable in managed zones, but external-host readiness is not modeled. Email provisioning and dependency checks remain previews. No domain/SSL/DNS/mail model behavior or package dependencies are changed by this presentation review.\n`;
}
writeFileSync('docs/UNIFIED-v1.7-PARITY.md',content);writeFileSync('public/unified-parity.md',content);
mkdirSync('public/parity',{recursive:true});
writeFileSync('public/parity/verification.json',JSON.stringify(report,null,2)+'\n');writeFileSync('public/parity/source-inventory.json',JSON.stringify(manifest,null,2)+'\n');
console.log('Wrote source-derived parity notes and verification downloads.');
