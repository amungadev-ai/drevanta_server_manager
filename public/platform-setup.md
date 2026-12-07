# Drevanta VPS setup and recovery

This release adds a single-VPS Node control API and worker alongside the preserved unified v1.7 interface. The hosted design preview is static. Its installation and connection controls do not execute Docker or SSH on the preview host. Open the console served by your installed VPS to manage real resources.

## What is operational in the code

Owner sign-in, project-scoped expiring API tokens, encrypted integration/environment secrets, application drafts, GitHub App registration and webhooks, immutable ZIP/folder sources, Docker deployments, private database provisioning, SQL transfers/backups, File Manager editing, quarantined private media, short-lived download grants, provider configuration, bounded AI jobs, a CLI, and a stdio MCP adapter.

Infrastructure operations report queued, running, succeeded, failed, blocked, canceled or recovery_required. Configuration alone does not prove connectivity. Docker, SQL, TLS, scanner and OS-account operations need verification on the actual VPS. This is an integration foundation for one trusted server owner; it is not a hardened multi-tenant hosting product.

## Install and finish setup in your browser

Use a fresh x86_64 VPS with Ubuntu 22.04 or newer, or Debian 12 or newer, systemd, root SSH access and a public IPv4 address routed to the server. Allow inbound TCP ports 80 and 443 in your provider's firewall. The server needs outbound access to its OS package mirrors, GitHub, Docker Hub and Let's Encrypt. ARM and IPv6-only installation packages are not supplied in this release.

SSH into the VPS, enter its password, then run this one command as root:

```bash
curl -fsSL https://github.com/amungadev-ai/drevanta_server_manager/releases/latest/download/install.sh | bash
```

The installer downloads the prebuilt release, verifies GitHub's SHA-256 asset digest and the extracted file inventory, installs the required server services and starts Drevanta with its bundled Node.js runtime. It configures and verifies trusted HTTPS on your server IP, enables hourly certificate-renewal checks and prints a private link:

```text
https://YOUR_SERVER_IP/#claim=<one-time-token>
```

Open that link and continue through the existing setup screens: claim the server, create a separate administrator account, enable an authenticator or skip it, choose the server IP or an optional domain, review, then open the dashboard. No panel password is requested in the terminal, and the installer does not reuse or change the VPS root password. The administrator password must contain at least 14 characters. If you enable MFA, save the recovery codes before continuing.

The first setup screen sends the claim token to the server, consumes it once, immediately removes it from the address bar and receives an HttpOnly setup cookie. The fragment is not automatically sent in HTTP requests. A refresh resumes saved progress through that cookie; copying the consumed link to another browser does not grant a new session. Setup sessions expire after two hours of inactivity, up to 24 hours in total. The original claim expires after 24 hours if unused. After completion the setup session is revoked and future visits use administrator sign-in. MFA requires an authenticator or unused recovery code at sign-in.

A custom hostname is optional. In setup, point its A records at this VPS and choose **Check DNS**. This IPv4 release asks you to remove conflicting AAAA records for the console hostname. Drevanta verifies DNS, requests its certificate and checks the public HTTPS endpoint before accepting it. A queued TLS request is not a successful configuration. If verification fails, retain the IP address and finish setup there. The IP route and its renewal remain available when a custom domain is selected.

If preparation pauses, inspect the stated error and `/var/log/drevanta-install.log`, correct its cause and rerun the same command. An owned partial installation resumes with its data intact. HTTPS failure prints no claim link. The cause may be a real Nginx listener conflict, certificate validation or public connectivity; the terminal now includes the underlying error. Provider ports/routing need correction only when the error identifies a connectivity problem. Unmanaged Drevanta files from the earlier source installer are preserved and require a reviewed migration; do not delete them to force installation.

Version 0.3.0 can incorrectly report “Another site owns the default HTTPS listener” when Nginx's default configuration contains commented SSL examples. Version 0.3.1 ignores commented/quoted examples and still refuses actual conflicting listeners. For an unfinished 0.3.0 installation, rerun the same installation command after the 0.3.1 release is published. Do not remove Nginx sites or disable a firewall to work around that false warning.

### Package choices and optional services

Customers download a versioned UI, control API and compatible Node runtime. GitHub Actions builds and checks that package centrally; a dedicated build VPS could serve the same role. This avoids installing npm, Git and compiler toolchains for the console and gives each customer the same tested build. It requires maintained packages for each supported architecture, a trusted release pipeline and a separate upgrade strategy. Building the console on each customer's VPS is more flexible for source changes but costs CPU, RAM and time and makes package/network differences part of installation. User application builds still run on their own VPS from GitHub, ZIP or File Manager sources.

MySQL/PostgreSQL run only when requested. For private document scanning at installation, append `| bash -s -- --with-scanner` in place of `| bash`. This adds ClamAV and its signatures; uploads otherwise remain quarantined. Scanning consumes additional memory and does not replace application authorization or document-retention rules. The AI provider and optional GitHub App are configured after setup. The installer does not install a one-click application catalog.

To install a particular published version, pass `--version 0.4.0` with `bash -s --`. Use `--ip YOUR_PUBLIC_IPV4` only when automatic address detection needs correction. The installer fails if the verified release asset is unavailable; it does not switch to a source build. Releases include `SHA256SUMS`, runtime licenses and a per-file manifest. The download trusts the configured GitHub repository and HTTPS; independent artifact attestations are not implemented.

### Installation layout

| Path / service | Purpose |
| --- | --- |
| `/opt/drevanta/releases/VERSION-linux-x64` | Root-owned prebuilt UI, server modules, bundled runtime and integrity manifest |
| `/opt/drevanta/current` | Selected release; exported UI under `ui/` |
| `/etc/drevanta/server.env` | Root-readable service settings and allowed browser origins |
| `/var/lib/drevanta/control-plane` | Private SQLite records, master key, source snapshots, project files, objects and SQL backups |
| `drevanta.service` | Non-root control API and serial durable worker; Docker access is privileged |
| `drevanta-agent.service` | Root-owned, typed Unix-socket reverse-proxy/TLS adapter |
| `/etc/drevanta/agent.json` | Root-owned proxy caller and reserved console hostname configuration |
| `/etc/drevanta/install.json` | Installer ownership, progress, version and archive checksum |
| `drevanta-renew.timer` | Hourly renewal checks for managed console and application certificates |
| `/usr/local/bin/drevanta` | Root-local status, logs, version and replacement claim-link commands |
| `drevanta-private` | Docker network used by application and database containers |
| `/etc/nginx/conf.d/drevanta-application_*.conf` | Managed per-application route; existing unrelated routes are preserved |

The root adapter accepts typed application-publication and console-domain operations. It does not accept arbitrary commands, paths or Nginx snippets. The control-plane OS account belongs to Docker's group and must be treated as a host administrator. The packaged ACME client uses the Docker image digest verified during release. IP certificates are short lived, so the renewal timer and public validation route must remain operational.

## Connect GitHub

1. Open the actual VPS console. Sign in and select Settings → Integrations → **Register GitHub App**.
2. Review GitHub's App registration and select the repositories to grant. The manifest requests repository contents read, metadata read and commit status write permissions, plus push/installation events.
3. Return through the callback. The owner session must remain active. Drevanta converts the one-time manifest code, stores the PEM and webhook secret encrypted, then verifies the installation.
4. Alternatively, enter an existing App ID, installation ID, PEM and webhook secret. Use the webhook URL shown in Settings and configure push and installation events. Select **Test connection** and **Browse repositories**.
5. Create an application draft, choose its repository, branch and project root, and enable automatic deployment if wanted. Bind resources before deploying.

Push delivery signatures and installation IDs are checked. Delivery IDs are deduplicated. Branches are matched exactly; queued older pushes are superseded. A source SHA and archive checksum identify the deployment. A disconnected installation cannot schedule new push deployments. Settings access to this repository through ChatGPT is separate from registering your self-hosted GitHub App.

## Deployment behavior

Create the application draft first, then database/storage resources and bindings, then upload or fetch source. Node/npm applications can use the generated Docker recipe. Static sites use a generated Caddy image. PHP, Yarn/pnpm, private dependency credentials and specialized runtimes currently require a production Dockerfile or a separately implemented recipe. A custom Dockerfile must consume any declared public build arguments itself.

Public build variables accept NEXT_PUBLIC_, VITE_, PUBLIC_ or REACT_APP_ names and are visible in browser bundles. Runtime environment values stay encrypted in metadata and are injected at container start. Secret build mounts are not implemented. Do not place private keys or `.env` secrets in uploaded source.

The candidate gets a private loopback port and must pass its health path. With an application hostname, the proxy agent checks ownership, obtains/reuses TLS and verifies the public HTTPS route before publication is reported. Without one, the result explicitly says private_only and has no public URL. Existing releases remain active if a candidate fails before publication. An uncertain proxy outcome retains the candidate and reports recovery_required. Cancellation after public publication cannot pretend that no change occurred.

Code deployments preserve resource bindings and uploaded objects. They do not reverse database migrations or user uploads. Renaming/removing an already serving hostname requires administrator route migration; the API blocks this change to avoid retiring a container still referenced by Nginx.

## Database and media setup

Create MySQL or PostgreSQL in Databases, wait for the provision job, then bind it to an application. Managed databases have no published public port. The generated application account has data access, while SQL imports use temporary database-specific schema permissions. Automatic application-driven schema migrations may need a separate migration workflow. Full user/grant editing and phpMyAdmin/pgAdmin installation remain future adapters.

An external database is an explicitly separate owner-configured connection. It is tested with verified TLS. Source SQL clients (`mysql` or `psql`) must be installed on the VPS for this test. The application must also use verified TLS; consume the generated `DATABASE_URL_CONFIG` JSON so a configured CA and strict SSL options reach your client library. The plain MySQL URL alone does not enforce TLS.

For migration, export a database-only SQL dump from the old host. Upload it to a ready managed database. Before changing existing data, stop application writes, create a successful backup, confirm the exact target name and select that backup. The host checks actual table/object presence at execution time, including databases with no prior Drevanta import. SQL imports may partially apply: a failed import reports recovery_required. Backup checksums confirm file integrity; they do not prove restorability. Test a restore separately before production cutover. Transfer photographs/documents separately, compare counts, test the backend, then change DNS.

File Manager separates editable project source from private Stored files. Private objects accept bounded JPEG/PNG/WebP/PDF uploads; they are never a public filesystem directory. Bind storage only to a backend, never a browser or Expo bundle. The backend authenticates its own users and proxies authorized reads or requests short-lived, revocable, normally single-use grants. Rotate a binding, deploy the new credential, then revoke the previous one under **Backend access**. Revocation is immediate and can break a release still using that credential.

## Tokens, SSH and AI

Use Settings → Developer access for project-scoped tokens with specific permissions and expiry. The token is shown once. Revoke it to stop future API requests and queued work that has not started. Revocation does not rewind completed host changes.

SSH keys are public keys only. SSH is disabled until the operator configures an OS account, writable key directory and shell access. It uses that account's real permissions. The simplest maintenance configuration uses the control-plane administrator account, which also has Docker access; this grants broad host authority. Do not give it to an untrusted coding agent. Keep scoped API tokens for restricted agent work. Registering a key is not proof it was applied: inspect the reconciliation job and test a second SSH session before changing existing access. Revoking a key does not terminate existing shell sessions.

Configure AI provider keys in Settings → Integrations. Model IDs are chosen explicitly and tested against the provider account. DeepSeek and OpenAI have a bounded tool adapter; Gemini currently supports key storage and model testing. AI jobs default to observation. The owner may grant standing permission to deploy existing snapshots in a selected project. Authority is checked again before tools execute; the model cannot mint permissions, change access, delete resources or run a root shell. Runs have round, tool-call and time budgets, persist observable results, and use the same deployment jobs as other clients.

## Recovery and verification

```bash
drevanta status
drevanta version
drevanta logs
systemctl status drevanta drevanta-agent --no-pager
journalctl -u drevanta -u drevanta-agent -n 100 --no-pager
systemctl list-timers drevanta-renew.timer
nginx -t
docker ps --filter label=drevanta.managed=true
```

Before setup is complete, run `drevanta claim` in the root SSH session to replace a lost or expired claim link. It invalidates existing setup sessions while retaining saved account/setup progress. After an administrator exists, it refuses to issue a claim; it cannot replace an owner or bypass MFA. You can enable MFA, replace recovery codes or disable it under Settings → Infrastructure → Administrator authenticator. Sensitive changes require the password and, if already enabled, an authenticator or unused recovery code. Automated lost-password/MFA account recovery is not implemented.

Do not post environment files, PEM files or complete logs containing customer data. Job output is redacted, but applications can still emit sensitive data not known to the control plane.

Back up the metadata and original `master.key` together, plus source/object/SQL backup files, database volumes, `/etc/drevanta` and owned proxy/TLS configuration. Store encrypted copies off the VPS. Losing the key prevents decryption of stored secrets. For a consistent metadata copy, stop the service or use SQLite's online backup mechanism; copying only the active SQLite main file can omit WAL changes. A daily `drevanta-backup.timer` runs `drevanta backup` for you: it archives the online SQLite database with an integrity check, the master key, `/etc/drevanta`, the TLS agent routes and managed NGINX routes under `/var/lib/drevanta-backups/<timestamp>/` with a checksummed manifest, keeps the newest 14 archives and writes the status the console overview shows. Set `DREVANTA_BACKUP_TARGET="user@backup-host:/backups/drevanta"` in `/etc/drevanta/server.env` to mirror each backup off the VPS with rsync; a mirror failure is reported as `local-only` and never blocks the local backup. Restore into an isolated directory first and verify application behavior before relying on a backup. `drevanta doctor` checks units, timers, the console health endpoint, NGINX syntax, certificate dates, disk usage, managed-container health (including OOM kills) and the latest backup in one command.

Version 0.5.0 supports an explicit update from initialized packaged 0.3.0/0.3.1/0.4.0 servers. Wait for queued/running operations to finish, then run:

```bash
curl -fsSL https://github.com/amungadev-ai/drevanta_server_manager/releases/latest/download/install.sh | bash -s -- --upgrade
```

The update verifies the package, stops the console briefly, saves a private SQLite/master-key/configuration backup under `/var/lib/drevanta-updates`, switches the packaged release and checks the console health endpoint. A failed check selects the previous release and restores its helper/configuration files. Customer databases, application containers, uploaded files, administrator account and MFA are retained. The existing customer metadata database is not automatically replaced during rollback. No new claim token is issued. Open the console again and sign in. After 0.4.0 is installed, `drevanta update` invokes the same verified update path.

Running the normal installer without `--upgrade` still preserves initialized installations. The supported update is limited to this release transition; migration from the old source layout, arbitrary downgrades and unattended upgrades need separately reviewed paths. Keep an off-server backup before production changes. Restoring only application code is not a database restore.

Interrupted running jobs become recovery_required after restart; they are not silently replayed. Inspect Docker, routes, data and job history before submitting a new idempotency key. A completed HTTP retry with the same key returns its original result; changed input is rejected.

## Current boundaries

Monitoring history, Cron, general firewall controls, full platform backups/restore, fleet management and the one-click catalog retain their prototype flows. Database/domain wiring is described below, and optional Email is connected in 0.7.0. Installed first-run claim/account/MFA/address setup and the Infrastructure authenticator panel use real server records. Mailboxes and application SMTP bindings are managed from the existing domain Email tab; delivery-dependent services require a ready mailbox and actual application email logic.

Browser rendering/native dialog/focus/file-picker verification is separate from DOM tests. Live VPS acceptance must still cover Docker images, OS packages, HTTPS/renewals, database import+restore, scanner signatures, user-level media authorization, SSH permissions and rollback/restart recovery. No successful live deployment should be inferred from local tests alone.

## Administrator access

Open your installed console. After setup, the console sends signed-out browsers to `/login/`. Use the administrator **username or email and password created during onboarding**. Your VPS root/SSH password is a separate credential. If MFA is enabled, the next screen accepts your authenticator code or an unused recovery code.

A successful same-origin sign-in creates a Secure, HttpOnly, SameSite=Strict browser cookie with an eight-hour session. Refreshing the page keeps you signed in until expiry or sign-out. Passwords and session tokens are not written to browser storage. CLI and scoped agent-token access remain separate. The hosted static prototype has no server account; sign in on the actual installed VPS.

There is no email password-reset service yet. Before setup is finished, `drevanta claim` replaces a lost claim link and retains setup progress. After setup it cannot replace an administrator or bypass MFA.

## Fresh Drevanta setup, keeping the VPS

Use this only when you intend to reset Drevanta and create a new administrator. Run in your root SSH session:

```bash
curl -fsSL https://github.com/amungadev-ai/drevanta_server_manager/releases/latest/download/install.sh | bash -s -- --fresh
```

The command verifies the packaged release before changing the installation. It stops Drevanta-managed applications and database containers, disables their restart policy, and archives the current administrator/MFA, secrets/master key, application files, private media and route/configuration records under `/var/lib/drevanta-fresh/<timestamp>/`. This directory and its recovery journal are root-private. Old database containers are renamed; database volumes are retained, and the fresh installation uses a new volume namespace. Old application/database workloads do not continue serving after the reset. This archive is on the same VPS and is not an off-server backup or an automated workload restore.

The operating system, root SSH access, installed packages, unmanaged Docker containers/sites, and the existing IP certificate/ACME account are retained. The custom console hostname is reset to the server IP; choose it again during onboarding if desired. The terminal prints a new claim link. Follow it to the existing administrator → optional MFA → address → review flow. Previous passwords and API tokens no longer access the new installation.

If installation fails, the reset attempts to restore the previous Drevanta data, helpers, release and previously running managed containers. A recovery journal records the outcome and retains failed-attempt data. If rollback itself cannot complete, the terminal reports the archive path and recovery error rather than claiming success. Keep that archive and inspect the error before retrying. Custom data paths or configured managed SSH accounts require review first; the reset refuses them before stopping services. It never deletes or rewrites root SSH keys.

On 0.5.0 or newer, `drevanta fresh` runs the same verified latest-release flow. Use the full command above on older versions. For a routine software update that retains your administrator and workloads, use `--upgrade` instead of `--fresh`.

## Databases, SSH and domains in 0.6.0

The existing Databases screens now submit server jobs. Create MySQL/PostgreSQL databases and database users, assign reader/writer/manager/custom privileges, rotate passwords and bind a selected user to an application. Watch the observed operation state; saving is not evidence the host applied it. Revocation/password changes can disconnect that database user's sessions; applications need reconnection or redeployment. Stored passwords are encrypted and connection details are disclosed only through an explicit owner action.

Database engines start on demand with private ports. Remote access can publish a loopback-only endpoint for an SSH tunnel. Direct public access, IP allowlists and a verified database TLS adapter are not enabled. Optional phpMyAdmin/pgAdmin containers start only when requested, behind the console owner gateway. phpMyAdmin uses database-user credentials. pgAdmin has its own generated login, shown through the explicit access dialog; register the private PostgreSQL server using a database user's credentials. Admin tools do not provide MySQL/PostgreSQL root credentials.

Database detail actions provide checksummed SQL export and guarded SQL/gzip import. Preserve a successful backup and stop writes before importing into a populated target. Restoration into a separate target and application validation remain necessary. This is not a full-server backup system.

Security → SSH keys uses a dedicated key-only `drevanta-ssh` account. Compare the displayed host fingerprint through the trusted root connection before first login. This account has no root, sudo or Docker access. It can use localhost tunnels and `drevanta-client` with a scoped API token. Keep the token in your shell's protected environment, then use `drevanta-client applications`, `deploy --app ID --path ./project`, `logs --app ID`, or `operation --id ID`. Add `--deployment` for deployment logs. Root SSH credentials and unrelated authorized keys are retained. Revocation removes managed key entries and prevents subsequent authentication; it does not close existing sessions or remove separately added keys.

Domains & DNS preserves its existing tabs/forms. Leave DNS with an external provider and follow the real VPS record instructions, or configure authoritative nameservers and choose Drevanta DNS. CoreDNS is optional and starts when a managed zone is published. The registrar must publish the actual NS/glue records, and inbound UDP/TCP 53 must be reachable. Two NS names on the same VPS do not create independent redundancy. Domain checks report actual observations; selecting a provider does not prove public delegation.

Application addresses publish through the owned HTTPS adapter. The native application pages/cards and successful deployment dialog can open a verified public URL in another tab. Preview embeds the same live release on its separate origin; applications may block framing. No automatic wildcard or per-branch preview domain is invented. Without a connected public hostname, a release remains private.

Read the full [implementation and verification checklist](/implementation-checklist.md). Target-VPS tests and browser visual acceptance remain pending until executed on the installation.

## Optional Email in 0.7.0

Use **Domains & DNS → your domain → Email → Configure**. Set a dedicated mail hostname, point its A record to the VPS, and create a project mailbox to activate optional Postfix/Dovecot/Rspamd hosting. Review the proposed MX/SPF/DKIM/DMARC records; existing DNS records are preserved. Configure PTR through your VPS provider and verify provider access on mail ports. Use **Manage mailbox → Connect application**, then redeploy to provide protected SMTP settings. Each mailbox opens the preserved native Mail client in its own tab using the administrator session.

Read [Email setup, workflow and verification limits](/email-workflow.md). Isolated CI verifies actual local SMTP/IMAP operation and application authentication. It does not establish public inbound/outbound delivery, provider DNS/PTR, public mail certificates or external relay delivery on your VPS. SMTP acceptance alone is not inbox delivery.
