# Drevanta server manager

The repository contains the preserved unified v1.7 Next.js console and a single-VPS Node.js control API/worker. The server integration adds GitHub App setup, direct agent tokens, ZIP/File Manager deployment, database/storage bindings, guarded SQL transfers, private media, provider configuration and bounded AI jobs. Privileged operations must still pass live VPS acceptance; the static hosted UI does not execute the host worker.

Version 0.4.0 corrects connected-mode rendering: Overview and application/File Manager flows reuse the original prototype controllers instead of a separate resource dashboard. See [connected UI and deployment acceptance](docs/LIVE-UI-ACCEPTANCE.md) for the exact preservation boundary and first public application test.

- [Integration map, scenarios and exact service boundaries](docs/PLATFORM-INTEGRATION.md)
- [VPS installation and recovery](public/platform-setup.md)
- [HTTP API, CLI and MCP agent guide](public/platform-api.md)
- [OpenAPI inventory](server/openapi.json)

On a fresh Ubuntu 22.04+ or Debian 12+ x86_64 VPS, SSH in as root and run:

```bash
curl -fsSL https://github.com/amungadev-ai/drevanta_server_manager/releases/latest/download/install.sh | bash
```

The installer downloads a verified ready-to-run package with Node.js included, configures HTTPS on the public IPv4 address and prints `https://YOUR_IP/#claim=<one-time-token>`. Open it to claim the server, create the administrator, optionally enroll MFA, choose IP or a custom domain, review and enter the dashboard. Allow inbound ports 80 and 443. Read the setup guide for recovery, prerequisites and current release boundaries. To update an initialized packaged 0.3.0/0.3.1 server to 0.4.0, append `-s -- --upgrade` after `bash` in that command. The update retains the owner, MFA and data, backs up metadata and checks service health. General upgrades and old source-layout migration remain separate work.

For source development, use Node.js 24 or newer and `npm ci`. Run `npm run control:test`, `npm run check:platform-ui`, `npm run check:onboarding`, `python3 -m unittest discover -s server/test -p '*_test.py'` and `python3 -m unittest discover -s deploy/test -p '*_test.py'`, then the UI checks/build below. GitHub Actions builds and tests the versioned package before publishing it. Runtime data, provider keys and tokens are excluded from source control.

## Preserved interface


The complete supplied unified v1.7 interface, hosted in Next.js with the approved density, typography and semantic token refinements. The earlier selective reconstruction has been replaced on every product route.

The original product renderers and controllers are retained verbatim. The static shell is rendered as a React element tree; a client lifecycle component initializes the eight original modules in source order. This is a preservation stage, not a claim that the entire product has already been rewritten as React components. The first-run setup iframe uses a generated theme-aware copy of the original document with all its inline behavior scripts unchanged; the product workspace is not wrapped in an additional iframe.

```sh
npm ci
npm run dev
```

```sh
npm run tokens
npm run check:tokens
npm run typecheck
npm run build
npm run check:export
npm run check:parity
npm run check:domains
npm run check:console
npm run parity:notes
```

The production build uses Next.js 16.5.0, React 19.3.1 and TypeScript 5.9.3. `npm run build` regenerates the themed setup and mailbox preview before Next.js exports to `out/`. If verification notes change after a build, build again before publication so their downloadable copies are current.

Open `/` for the complete original setup and workspace. Original hash routes such as `/#applications/portfolio/logs`, `/#files`, `/#storage`, and `/#settings/infrastructure` remain available. Next.js page aliases are also provided for the main sections. The original data key `Drevanta-prototype-v1`, original theme/session keys, field IDs, validations and action bindings are retained.

Open `/design-system/` for the approved component reference and live card-spacing specimens. Reference specimens keep their separate sample preferences; they do not replace the product state. Edit `src/design-system/tokens.json`, then run `npm run tokens` to update the React reference and original-interface token bridge.

The authority is `public/reference/prototype-v1.7.html`, pinned by SHA-256 in `scripts/extract-unified.mjs`. Run `npm run preserve:extract` to reproduce its static shell, eight JavaScript modules, five styles, setup document and source inventory. The extractor stops if that supplied source hash changes. Do not alter generated original modules to make a comparison test pass.

Read `docs/UNIFIED-v1.7-PARITY.md` for section/flow coverage, exact checksums, verification evidence and source limitations. `docs/parity/verification.json` lists executed scenarios, submitted forms and actions. The suite compares the original document to the actual exported Next.js shell and original runtime, with identical DOM test polyfills on both sides.

Browser rendering, native dialog/focus integration, file pickers, responsive visual QA and assistive technology remain separate acceptance work. The source's existing Security settings overwrite issue is recorded. The referenced `Drevanta-ssh-keys.html` was not supplied; its live console entry uses the managed SSH adapter. Read the integration map and implementation checklist for connected behavior and verification boundaries. Installed claim registration, administrator setup, MFA, databases, domains and optional Email use server records. Complete platform backup/restoration remains unavailable. Email setup, application SMTP bindings and explicit limits are documented in `docs/EMAIL-WORKFLOW.md`.

The existing design tokens/components are retained as extraction targets and specimens. Some prior React screen implementations remain in source for reference but are no longer used by product routes. Migrate one controller/component at a time against the preserved interface and add appropriate behavioral coverage before switching it into the product.

Font licenses remain in `docs/FONT-LICENSES.txt`. No infrastructure credentials are needed to run the prototype; uploaded application code is not executed by the retained local ZIP inspector.

The authored console layer provides grid/list controls on application and address collections, keeps the domain overview as a compact list, repairs search and spacing, simplifies connection/SSL indicators, compacts all console tables and the assistant, adds per-mailbox preview actions, and reduces Nameservers repetition. Sidebar and setup colors use matching semantic roles across all ten themes. Setup review rows and Edit controls are compact, and appearance controls sit in a separate header. Read `docs/DOMAINS-DNS-UI.md`, `docs/CONSOLE-UI-REVIEW.md` and `docs/DOMAIN-FLOW-REVIEW.md`. Address and application preferences use `drevanta-domains-layout-v1` and `drevanta-applications-layout-v1`, respectively. Original domain models and actions remain unchanged. `scripts/check-console-review.mjs` verifies the authored interactions and runs the themed document through the original setup paths. No package dependencies are added for these presentation changes.
