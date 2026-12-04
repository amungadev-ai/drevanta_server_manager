# Drevanta integration map

This is the implementation boundary for the single-VPS control-plane release. It distinguishes preserved UI, implemented adapters, prerequisites and infrastructure still to build. Read it alongside the source-preservation report rather than interpreting a prototype badge as a working service.

## Shared resource model

An owner creates a project. Applications, databases, source snapshots, private storage and operations belong to it. A scoped API credential is checked both for the requested action and its project. Resource IDs are stable. Configuration revisions prevent deployment against changed settings. Creating an application draft does not require a successful first deployment.

```mermaid
flowchart TD
  P[Project] --> A[Application draft]
  P --> D[Private database]
  P --> M[Private storage]
  D --> B[Resource bindings]
  M --> B
  A --> B
  G[GitHub commit] --> S[Immutable source]
  Z[ZIP or project folder] --> S
  S --> Q[Deployment job]
  B --> Q
  Q --> H{Health and route checks}
  H -->|Verified| R[Active release]
  H -->|Failed before publication| O[Prior release retained]
  H -->|Uncertain change| I[Recovery required]
```

The application backend owns its end-user login, roles, database schema and document authorization. Drevanta manages the server resources, service credentials and release lifecycle. A school application's students/parents/teachers are not Drevanta platform owners or agent credentials.

## Existing console sections

| Original section / flow | Current connected behavior | Infrastructure still needed |
| --- | --- | --- |
| First-run claim, account, MFA, address, review, finish | Existing seven screens backed by single-use claim exchange, protected resumable setup cookie, saved administrator draft, verified TOTP/recovery codes, IP/custom-domain HTTPS and atomic owner creation; static preview keeps its original demonstration | Live VPS certificate/renewal acceptance and automated lost-owner recovery |
| Overview | Original dashboard renderer with measured host facts, actual application cards and operation activity; no replacement resource dashboard or invented graph history | Persistent telemetry history, service-wide health and alerts |
| Websites | Original website flow preserved and marked as prototype in connected mode; static apps can use Applications | Dedicated production website controller and catalog |
| Applications: overview/source/configuration | Draft, root/build/start/health configuration, immutable source and environment/bindings | Framework autodetection beyond the generated Node/npm/static recipes; import existing unmanaged app |
| Applications: deployments | Exact source/revision jobs, health check and optional hostname publication | Full rollout strategies, preview environments, traffic splitting and a reviewed rollback UI |
| Applications: logs | Redacted operation/build/readiness output | Continuous container log streaming, search/retention and metrics |
| Applications: environment | Encrypted runtime values; public build variables kept separately | Build secret mounts and third-party secret vault adapters |
| Applications: domains | Primary hostname, aliases/redirects, owned Nginx/TLS publication and actual DNS checks | Public VPS acceptance, branch-isolated preview environments and automatic preview-domain configuration |
| File Manager: projects | Original folder/upload/extract/deploy controls, saved private server ZIPs that survive refresh, actual source editing and immutable deployment snapshots | Broader file operations, quotas, trash restoration/retention UI, large streamed transfers and project-specific SSH accounts |
| File Manager: stored files | Private buckets, typed uploads, quarantine/scans, authorized reads, expiring/revocable grants, backend credential rotation/revocation | Lifecycle policies, off-site object replication, total-storage quotas and content-specific processing |
| Databases | Private MySQL/PostgreSQL, users/grants/rotation, application bindings, guarded SQL transfers, optional phpMyAdmin/pgAdmin and SSH tunnels | Direct public database TLS/IP rules, complete automated restore and production restore drills |
| Domains & DNS | Preserved compact views with managed CoreDNS publication, external-provider instructions, delegation/address checks and application routing | Public registrar/provider acceptance, independent DNS redundancy and external-provider API automation |
| Email / mailbox / delivery-dependent services | Optional Postfix/Dovecot/Rspamd, mailbox/alias jobs, native Mail, encrypted credentials, reviewed DNS and protected application SMTP bindings | Public inbound/outbound acceptance, provider PTR/ports/reputation, actual external relay verification, complete mail migration/backup and customer webmail accounts |
| Cron jobs | Original schedule/setup preserved | Typed scheduler runner, permissions, timezones, overlap policy and execution history |
| Deployments | Durable live operation history, inspect/cancel, redacted output, observed outcomes | Multi-worker leases, resource-level parallelism and long-term history pruning |
| Services / one-click applications | Original optional-service previews | Reviewed WordPress/n8n/etc. recipes, resource budgets, updates and persistence/backup policies |
| Servers | Original server-management UI | Enrollment, per-host identity, remote worker transport and fleet lifecycle |
| Monitoring | Original charts/UI only | Actual host/app/database measurements, alerts and delivery integration |
| Security | Live owner TOTP, one-use recovery codes and later enrollment under Settings → Infrastructure; original firewall screens carry a prototype notice | Live firewall controls, vulnerability updates and a comprehensive hardening pass |
| Backups | Original full-backup UI remains prototype; real per-database SQL backups are available under Databases | Unified backup manifests, scheduled encrypted off-site snapshots, retention and tested restore orchestration |
| Developer Console | Live jobs, agent guide, scoped token management, CLI/MCP entry points and bounded AI assistance | SDK packaging, more adapters and broader external-agent compatibility testing |
| Settings: Infrastructure | Actual endpoint/adapter states and administrator authenticator management; first-run address/progress persisted on the server | Full network reconfiguration, post-setup console-address changes and installer upgrades |
| Settings: Security & backups | Public-key registration/revocation and reconciliation jobs for an explicitly configured OS account | Restricted per-project shell users and full backup controls |
| Settings: Integrations | GitHub App manifest/manual setup, installation/repository tests, DeepSeek/OpenAI/Gemini key/model settings | More source-control providers, autonomous Gemini adapter and additional service connectors |
| Settings: Developer access | Expiring project/action-scoped tokens, one-time plaintext display and revocation | Human platform teams, custom roles and delegated token creation |
| Settings: General / Account & access | Original screens preserved and clearly marked; live MFA is available in Infrastructure | Live profile/password recovery and team management |
| Design system | Existing semantic tokens, theme bridge, compact tables, searches, status indicators and setup refinements retained; new connected layer uses those tokens | Native component-by-component extraction with continued behavioral parity checks |

The original eight behavior modules and source reference remain unchanged. Generated controller bridges expose the supplied workspace controllers and configurable filesystem root. `live-workspace.js` maps server records into those original renderers and intercepts supported controls. The former connected overview/application/File Manager replacement pages are no longer selected. The explicit Infrastructure maintenance page retains the technical configuration controls. Unconnected service forms cannot report simulated saves as successful host operations. Read `LIVE-UI-ACCEPTANCE.md` for the exact first deployment slice and remaining service work.

## Installation and first ownership

The release pipeline builds the console centrally, bundles a compatible Node runtime and publishes a checked archive. A fresh VPS downloads that package without building the console, starts the non-root control service and typed root HTTPS adapter, verifies trusted HTTPS on its public IPv4 and prints the claim link. User application builds still execute on their VPS.

The first setup screen exchanges the claim once for a Secure/HttpOnly setup cookie and clears the fragment. The server saves the administrator draft, optional MFA and chosen address; normal API access remains locked until final review creates the owner. Completion revokes setup sessions and signs the browser into an owner session. Refresh resumes unfinished work. A root-local replacement claim revokes previous setup sessions while preserving progress; it refuses after an owner exists. A custom-domain certificate job must finish verification, or the user can retain IP HTTPS. Hourly renewal covers managed IP/domain/app certificates. The IP route remains available when a domain is selected.

The installer resumes its owned incomplete state and preserves unrelated configuration. Initialized installations are not upgraded by rerunning it. General upgrades, old-layout migration and automatic lost-administrator recovery require separate implementation. See the setup guide for the supported OS/architecture, ports and verification boundaries.

## User A: Expo, MySQL, ID documents and dashboard

1. Create one project with a backend app draft and, if needed, a separate admin dashboard draft. Expo's native build/release remains with its mobile toolchain.
2. Provision MySQL and a private documents bucket. Wait for the database job. Import the schema using the database-only SQL workflow; application credentials are data-access credentials rather than a server administrator.
3. Bind the database and storage to the backend. The backend consumes generated server-side connection options and a bucket credential. It implements end-user login and checks ownership before reading ID documents.
4. Deploy backend source from GitHub, ZIP or File Manager. Set the correct health path and optional API hostname; inspect the release job and verify the HTTPS route.
5. Build the dashboard with its public backend URL. Never bind the database or storage secret to its browser bundle. Configure backend CORS for the dashboard; this is separate from the platform control API's browser-origin allowlist.
6. Configure the Expo app with the public backend URL. Upload documents through authenticated backend routes. A file is not readable before its scan succeeds. Grant a short-lived download only after checking the requester.

Acceptance needs real database writes/reads, authorization between two distinct users, rejected unauthenticated access, quarantine behavior, successful scanner operation, deployed update survival and a backup/restore drill. Local adapter tests do not establish these VPS outcomes.

## User B: migrate an externally hosted MySQL application

Two paths are intentionally separate. **Connect external** keeps data at the source and verifies a TLS connection; it does not copy anything. **Import/migrate** transfers a database-only SQL dump into a managed target.

For migration: inventory engine/version/collation, users/grants, extensions, routines, database size, application configuration and media references. Test a source export against a new managed target. Restore privileges are confined to that target and client shell/global-account commands are rejected. Unsupported or oversized dumps need an administrator-assisted plan. Test compatibility before final cutover.

Create private media storage, transfer files separately and preserve/update their object-ID mapping. Bind the managed database and bucket to the backend, deploy and verify record/file counts and application behavior. For final transfer, freeze source writes, take a fresh export/backup, repeat the verified transfer, then switch traffic. Keep the source recoverable through a defined observation window. Code rollback alone cannot undo data changes.

## User C: coding agent connected to GitHub

The owner registers a GitHub App and grants repositories. The agent builds and commits with its existing GitHub authorization. Drevanta receives a signed push for the configured installation/repository/branch, deduplicates it, resolves the exact commit, checks project dependencies and runs the common deployment worker. Only the owner configures App secrets. The agent does not need the VPS root password.

For a monorepo, backend and dashboard use separate app/root settings. They share a project, with database/media bound only to the backend. The agent uses deployment job/status feedback for debugging and must not claim success based solely on its GitHub commit.

## User C: coding agent without GitHub

The owner creates the project and a restricted token. The agent creates/configures the app through HTTP or MCP, uploads an immutable source snapshot, provisions/binds permitted resources and queues a deployment. Alternatively, it edits the managed project folder through the API and snapshots that folder. It observes operation IDs before reporting success.

For trusted administrators, SSH can be retained alongside tokens. SSH edits a real filesystem and inherits OS-account authority; it does not automatically inherit project token restrictions. The operator must configure the account and prove public-key login separately. No raw remote-shell execution API is given to the built-in AI assistant.

## Lightweight execution and failure rules

The control API uses Node's built-in HTTP, SQLite, cryptography and process APIs without additional runtime packages. A serial durable worker avoids introducing Redis/a message broker for the first server. SQLite is local metadata; application MySQL/PostgreSQL services are separate and optional. A Python root adapter handles only validated proxy/TLS publication over a local authenticated socket. This separation is for operational clarity; Docker group access is still host-privileged.

Uploads and archives have per-request bounds. This release does not yet enforce aggregate storage, tenant resource quotas, build sandbox network isolation or multi-worker leases. Applications share a private Docker network and must be trusted by the server owner. Dockerfiles and dependencies are executable code; a container alone is not a hardened hostile-tenant boundary.

Credentials are checked at HTTP entry and before delayed jobs. AI authority is checked before each tool. Revocation prevents new authorized execution but cannot erase work already performed. Running operations interrupted by process restart become recovery_required. Candidate health failure retains the prior release. Publication uncertainty preserves the candidate for reconciliation. SQL import errors can leave partial data and require the documented recovery plan.

Media is private by default, scanned before reads and not mounted into app code directories. Encrypted secrets require preserving the master key with backups. Logs are bounded/redacted for known secrets; end-user data emitted by an application remains the operator's responsibility.

## Dependencies that must remain explicit

| Feature | Prerequisite |
| --- | --- |
| Console through server address | Installer-provisioned verified IP HTTPS; localhost SSH tunnel remains an optional access path |
| Remote browser/API | Verified HTTPS address and exact allowed browser origin |
| GitHub callbacks/webhooks | Reachable HTTPS control address, owner-approved GitHub App and selected installation |
| Public app | Runtime/image, healthy app port/path, DNS pointing to VPS, owned Nginx route and verified TLS |
| Database-dependent app | Ready database, tested client configuration, schema/migration and project binding |
| Private uploads | Backend user authorization, bucket binding, reachable control HTTPS and healthy scanner |
| Email-dependent services | Ready mailbox/project binding, actual application SMTP code, TLS, appropriate identity/domain DNS and separate delivery verification |
| One-click application | Reviewed deployment recipe, persistent volume plan, resource budget and update/backup ownership |
| AI action | Protected provider key/model, explicit project policy and ordinary action scope |
| Backup recovery | Original encryption key, consistent metadata/resource backup and tested restore procedure |

## Verification contract

`npm run control:test` exercises actual local HTTP/auth/SQLite/filesystem behavior with test adapters for privileged operations. `npm run check:platform-ui` runs the preserved console and new connected layer against that API in jsdom. Python adapter tests validate the proxy request/configuration and rollback contract. Original parity/domain/console checks continue to cover the preserved product.

Dedicated isolated CI also executes real application builds, database/admin-tool/DNS services, SSH authentication and local mail delivery; see IMPLEMENTATION-CHECKLIST.md and EMAIL-WORKFLOW.md for the exact assertions. None establishes target-VPS reachability, public certificate issuance, external mail deliverability, a real ClamAV scan or restored production customer data. Use the [setup and recovery guide](../public/platform-setup.md) for VPS acceptance and the [agent guide](../public/platform-api.md) for client integration. No existing prototype interaction should be silently relabeled as a completed infrastructure operation.
