# Connected UI preservation and first application acceptance

The supplied unified v1.7 prototype and the previously approved console refinements remain the interface reference. Connecting a VPS must not select a second set of page layouts. The former connected resource dashboard and application forms were replacing the prototype at runtime; retaining the original source files alone did not prevent that mismatch.

## Implementation

The host loads generated controller bridges for the existing workspace and filesystem modules. The workspace bridge inserts only an export of existing controllers at the original closure boundary. The filesystem bridge makes its existing root configurable from the server's workspace path. The supplied eight JavaScript files, five styles and reference HTML remain unchanged. Build-time checksum guards and differential tests enforce this boundary.

`live-workspace.js` maps server records into the original controller state and intercepts its existing controls. It uses the original overview, cards, tables, tabs, deployment source choices, wizard, File Manager and application settings. `platform.js` retains API authentication and service adapters; it delegates connected product rendering to that controller instead of replacing the main content. The explicit Infrastructure maintenance page remains available for the existing technical configuration/MFA controls.

Live values and empty states naturally differ from sample data. Current server measurements fill the existing metric cards. CPU starts without a percentage until a second sample exists. Invented historical graphs are removed; unavailable app metrics show an em dash. An unconfigured application hostname is not presented as a working `apps.example.com` address. These changes affect data/status, not the visual component hierarchy.

## First vertical slice

| Flow | Implemented connection | Acceptance boundary |
| --- | --- | --- |
| ZIP deployment | Existing four-step wizard → protected source snapshot → durable operation → Docker build → health check → optional verified Nginx/HTTPS publication | Real container acceptance runs in release CI; public hostname verification on the target VPS is a separate acceptance step |
| File Manager deployment | Original upload/extract/create-app controls → saved private server ZIP → project-scoped extraction → actual package detection → folder snapshot → same deployment worker | Archives survive refresh; editing changes source, and redeployment publishes a new snapshot |
| GitHub deployment | Original integration card and repository/branch controls → registered GitHub App → authorized repository/branch APIs → exact archive → same worker | Local/CI source-path tests use a GitHub archive fixture; a real App installation, callback, private repository and signed push require owner acceptance |
| Environment/runtime | Original forms → encrypted environment records and revision checks; Node 22/24, Dockerfile choice, port, memory and restart settings reach the worker | Private values are not returned to ordinary page state or persisted in browser storage |
| Existing installation update | Verified release → idle-job check → private metadata/key/config backup → release switch → health check → retain or restore previous release | Supported transition is 0.3.0/0.3.1 to 0.4.0; this is not a general migration engine |

## Verification

The original 155 differential scenarios now exercise the generated controller code on the restored side. They compare page/modal HTML, form values, saved state, actions and popup content against the supplied prototype. The eight source scripts and five styles also retain their original hashes.

`check:live-ui` signs in against a real local API/SQLite store and verifies the original overview structure, native ZIP/folder/GitHub wizard paths, encrypted environment values, saved ZIP refresh, server extraction and file editing. Privileged execution uses a test adapter in this DOM suite.

`check:deployment-host` runs the actual Docker build/readiness worker for ZIP, File Manager and a GitHub archive fixture. It checks the running HTTP response, runtime environment, automatic build script and loopback-only published port. It does not claim that a real GitHub App or a public domain certificate was validated by that fixture.

Browser pixel comparison, responsive rendering and target-VPS public app verification must be reported separately from these checks. Source/DOM parity is not proof of pixel equality.

## Target-VPS first test

Use `test-app.billucsolutions.co.ke` for this server's acceptance application. Its A record must resolve to `95.211.164.33`; validation and HTTPS require inbound ports 80 and 443. This is an application address, separate from the console.

After updating, sign in and inspect Overview beside the approved prototype. Then use Applications → New application → Upload ZIP → Try a sample backend. Continue through the original wizard, enable the custom-domain choice and enter the test hostname. Observe the real job and open the resulting HTTPS address only after it succeeds. Repeat from File Manager with a saved ZIP, then an edited source file and redeployment. Finally register the GitHub App from Settings → Integrations and verify repository access, manual deployment and a signed automatic push.

Database administration/import, domain/DNS services and managed SSH were connected in 0.6.0; optional Email and application SMTP bindings are connected in 0.7.0. Their isolated host acceptance is documented in the implementation checklist and Email workflow. Target-VPS/public service acceptance and browser visual comparison remain separate. Cron, full backups and broader private-media UX remain follow-up work.
