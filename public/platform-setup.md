# Drevanta VPS setup and recovery

This release adds a single-VPS Node control API and worker alongside the preserved unified v1.7 interface. The hosted design preview is static. Its installation and connection controls do not execute Docker or SSH on the preview host. Open the console served by your installed VPS to manage real resources.

## What is operational in the code

Owner sign-in, project-scoped expiring API tokens, encrypted integration/environment secrets, application drafts, GitHub App registration and webhooks, immutable ZIP/folder sources, Docker deployments, private database provisioning, SQL transfers/backups, File Manager editing, quarantined private media, short-lived download grants, provider configuration, bounded AI jobs, a CLI, and a stdio MCP adapter.

Infrastructure operations report queued, running, succeeded, failed, blocked, canceled or recovery_required. Configuration alone does not prove connectivity. Docker, SQL, TLS, scanner and OS-account operations need verification on the actual VPS. This is an integration foundation for one trusted server owner; it is not a hardened multi-tenant hosting product.

## Install from a reviewed commit

Requirements: a fresh Ubuntu VPS, root access, systemd, Node.js 24 or newer with node:sqlite, and network access to Ubuntu packages, GitHub, npm, Docker images and optionally ACME. The installer uses Ubuntu's Node packages and stops if they are older than 24. It installs Docker when absent. MySQL/PostgreSQL start only when requested.

In your own working SSH session, clone the repository, check out the exact reviewed 40-character commit, and run:

```bash
bash deploy/preflight.sh
bash deploy/install.sh --commit REVIEWED_FULL_COMMIT
```

Add `--domain panel.example.com` to configure the optional console hostname. Before this, point its DNS at the VPS and allow inbound HTTP/HTTPS for validation and use. The script prompts for a separate panel account and password. It does not reuse the VPS root password or change SSH authentication.

Add `--with-scanner` when you need uploads released from quarantine. ClamAV downloads signatures and consumes additional memory. Without a healthy scanner, uploads remain inaccessible in quarantine. After enabling the scanner later, use **Retry scan** in File Manager → Stored files. File signatures and scanning are only parts of upload security; your application must still enforce user authorization and document retention.

The installer refuses an existing installation/configuration. It does not overwrite unrelated sites or database containers. A partial failure needs inspection before recovery; do not delete data and rerun blindly.

### Use the server address without a custom hostname

Omit `--domain`. The API listens on the VPS loopback address. From your computer:

```bash
ssh -L 8787:127.0.0.1:8787 YOUR_SSH_ACCOUNT@YOUR_SERVER_ADDRESS
```

Open `http://127.0.0.1:8787`, then sign in under Settings → Infrastructure. A custom hostname is optional. Public GitHub callbacks and application-bound private storage need a reachable HTTPS control-plane address. These prerequisites apply to those integrations, rather than to installing the console itself.

To add or repair HTTPS after installation:

```bash
cd /opt/drevanta
bash deploy/configure-console.sh panel.example.com
```

This checks ownership of the Nginx hostname, serves only ACME and a 503 response before a certificate exists, verifies the public HTTPS health endpoint, then saves the address and restarts Drevanta. A certificate failure leaves the API available through the loopback tunnel. It does not expose the sign-in API over public HTTP.

### Installation layout

| Path / service | Purpose |
| --- | --- |
| `/opt/drevanta` | Commit-pinned UI and server source; exported UI in `out/` |
| `/etc/drevanta/server.env` | Root-readable service settings and allowed browser origins |
| `/var/lib/drevanta/control-plane` | Private SQLite records, master key, source snapshots, project files, objects and SQL backups |
| `drevanta.service` | Non-root control API and serial durable worker; Docker access is privileged |
| `drevanta-agent.service` | Root-owned, typed Unix-socket reverse-proxy/TLS adapter |
| `/etc/drevanta/agent.json` | Root-owned proxy caller and reserved console hostname configuration |
| `drevanta-private` | Docker network used by application and database containers |
| `/etc/nginx/conf.d/drevanta-application_*.conf` | Managed per-application route; existing unrelated routes are preserved |

The root adapter accepts a single validated proxy-publish operation. It does not accept arbitrary commands, paths or Nginx snippets. The control-plane OS account belongs to Docker's group and must be treated as a host administrator.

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
systemctl status drevanta drevanta-agent --no-pager
journalctl -u drevanta -u drevanta-agent -n 100 --no-pager
nginx -t
docker ps --filter label=drevanta.managed=true
```

Do not post environment files, PEM files or complete logs containing customer data. Job output is redacted, but applications can still emit sensitive data not known to the control plane.

Back up the metadata and original `master.key` together, plus source/object/SQL backup files, database volumes, `/etc/drevanta` and owned proxy/TLS configuration. Store encrypted copies off the VPS. Losing the key prevents decryption of stored secrets. For a consistent metadata copy, stop the service or use SQLite's online backup mechanism; copying only the active SQLite main file can omit WAL changes.

Before upgrading, take this backup, record the active commit and inspect changes. Stop Drevanta, check out the reviewed new commit, run `npm ci`, the checks and build as the service user, update the root-owned proxy adapter only after review, then start services and verify login, an app health endpoint and resource reads. Restoring only application code is not a database restore. No unattended updater or automatic database restore is supplied.

Interrupted running jobs become recovery_required after restart; they are not silently replayed. Inspect Docker, routes, data and job history before submitting a new idempotency key. A completed HTTP retry with the same key returns its original result; changed input is rejected.

## Current boundaries

The original Domains & DNS, mail/delivery services, monitoring, Cron, security/MFA/claim setup, full backups/restore, server fleet management and one-click catalog keep their preserved prototype flows. Their host infrastructure is not activated by this release. A banner identifies those sections in connected mode. App-hostname TLS publishing is implemented independently of a general authoritative DNS service. Mail remains a dependency before email-based services can become operational.

Browser rendering/native dialog/focus/file-picker verification is separate from DOM tests. Live VPS acceptance must still cover Docker images, OS packages, HTTPS/renewals, database import+restore, scanner signatures, user-level media authorization, SSH permissions and rollback/restart recovery. No successful live deployment should be inferred from local tests alone.
