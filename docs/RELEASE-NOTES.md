# Drevanta 0.9.0 — binlog replay reads MySQL 8.4 replication coordinates

MySQL 8.4's mysqldump writes `CHANGE REPLICATION SOURCE TO SOURCE_LOG_FILE=…, SOURCE_LOG_POS=…` (8.0 used `MASTER_LOG_FILE`/`MASTER_LOG_POS`). The point-in-time recovery coordinate parser accepts both spellings, so replay starts at the recorded position instead of falling back to backup-only recovery. A live end-to-end run confirms: full backup restore + binary-log replay into a recovered copy, with post-target transactions excluded.

Verified with the full suite and a live PITR against the production engine.

# Drevanta 0.8.9 — builds force BuildKit for cache mounts

The generated Dockerfiles' npm cache mounts (`RUN --mount=type=cache`) require BuildKit, and a daemon configured for the legacy builder rejects them. The build command now sets `DOCKER_BUILDKIT=1` explicitly, so cache mounts and inline cache metadata work on every host regardless of the daemon default.

Verified with a live preview build of the production application.

# Drevanta 0.8.8 — every DNS directory level readable for the signed listener

The intermediate `keys/` directory itself stayed at 0700 from installations created by older releases (the per-zone leaf was fixed in 0.8.6/0.8.7, but the parent between `/zones` and the key files still denied the uid-65532 CoreDNS traversal). Publishing now chmods the whole chain: the DNS directory, the `keys/` directory, the per-zone directory and every file.

Verified with a live end-to-end publish: SOA, DNSSEC RRSIG/DNSKEY, AXFR from a permitted address and external reachability.

# Drevanta 0.8.7 — DNS zone files survive the service umask

The service umask (0077) silently turned every explicit 0644 write in the DNS publishing directory into 0600, and the coredns/coredns image runs as uid 65532 — so the listener still could not read its own Corefile after the 0.8.6 directory fix. Every published zone file, Corefile and DNSSEC key now gets an explicit chmod after writing (chmod is not umask-filtered). Directory modes were already correct.

Verified with a live end-to-end publish: SOA, DNSSEC RRSIG/DNSKEY answers, AXFR from a permitted address, and external UDP/TCP reachability.

# Drevanta 0.8.6 — DNS publishing fix for the hardened listener

The CoreDNS container drops every Linux capability except `NET_BIND_SERVICE`, which also drops `CAP_DAC_OVERRIDE`: uid 0 inside the container could not traverse the service user's 0700 control directories, and every publish crashed the listener on `/zones/Corefile: permission denied`. The DNS publishing directory (itself gated by the 0700 control-plane parent) and its zone files, DNSSEC keys and private key material are now written group/world-readable, and the container reads them as intended. No other behavior changes.

Verified with the full suite and a live end-to-end publish: SOA, DNSSEC (RRSIG in answers), AXFR from a permitted secondary address, and external reachability on UDP/TCP 53.

# Drevanta 0.8.5 — preview environments, point-in-time recovery and DNS to the finish line

Applications can now run preview environments: a source snapshot is built through the same hardened pipeline as a release and published as a loopback-only container, streamed through the authenticated console route `/previews/<id>/` (browser session or scoped token, same-project scope only). Previews never touch the running release or any public hostname; each lives for two hours, is capped at three per application, and its source can be promoted to a full deployment with one call. The build pipeline gained real caching: generated Node Dockerfiles mount a per-application npm cache volume (`--mount=type=cache`), builds keep inline cache metadata, and preview rebuilds of an unchanged source revision reuse the built image outright, so second previews start in seconds.

Managed MySQL databases gained point-in-time recovery: backups now record replication coordinates (`--source-data=2`), and a restore-to-timestamp operation creates a separate recovered copy — full backup restore plus binary-log replay from the recorded position up to the target time (`--rewrite-db` keeps the original database untouched), then registers the copy as a managed database the original user can inspect. Failed docker operations now keep the last four redacted output lines in the job log, so an exit-1 no longer hides its cause, and transient container-creation failures reconcile instead of surfacing a half-state.

The DNS stack closed its operational gaps: zones can enable DNSSEC signing (an ECDSA P-256 KSK is generated per zone, stored server-side, and CoreDNS signs answers live), restrict AXFR zone transfers to configured secondary-nameserver addresses, and the telemetry sampler now probes every managed zone's SOA against the published serial every minute — three consecutive failures raise a DNS alert. Alerts themselves can be delivered: owners configure a webhook URL (and an optional mailbox for email) in preferences; new alerts are posted once, and again only after the condition clears and returns. The updater asserts the `current` symlink landed on the staged release before declaring success, and the console stylesheet no longer carries raw hex colors — alert, dialog-shadow and backdrop palettes moved into the themed token system for both light and dark modes.

Verified with the full suite: 84 control-plane tests (six new: preview lifecycle/limits/proxy, build caching, MySQL PITR replay, DNSSEC key format and AXFR/Corefile generation, DNS probe alerts, alert delivery dedup), 153 differential parity scenarios, console review, export, and typecheck.

# Drevanta 0.8.4 — lean idle footprint and a focused service catalogue

The control plane now idles at roughly a quarter of its previous memory use. Two changes drive it: the updater and the release tooling clean their staging artefacts out of `/tmp` (a tmpfs — deleted release packages were silently pinning more than a gigabyte of RAM), and phpMyAdmin/pgAdmin admin-tool containers are created on demand and removed when unused instead of idling beside the database engine. MySQL engine containers start with `performance_schema=OFF` and the X-plugin disabled, trimming the engine's resident set without affecting the information-schema measurements the console reports.

The one-click service catalogue now ships n8n only; Redis and Uptime Kuma entries were removed at the owner's request (no instances were installed, so no data or runtime is affected). The Websites module (nginx + PHP-FPM static sites and WordPress installs) is disabled by default and can be enabled with `DREVANTA_WEBSITES=1` in the server environment — the console hides the section and the API answers clearly while it is off. Existing installations keep their data; the websites feature itself is unchanged when enabled.

Verified with the full suite: control-plane tests including the websites and services suites, differential parity, live connected-UI, platform, domains, console, onboarding, token, service and login checkers, Python host-agent suites and typecheck.

# Drevanta 0.8.3 — file-manager workspace truth, custom certificates and demo-surface removal

Deploys now sync the built source tree into the application workspace, so the File manager shows the files a running application was built from, snapshots capture real content, and restore/rollback operate on meaningful data. ZIP and GitHub deployments mirror their source into `projects/<application>` at deploy time (folder deployments already live in the workspace and are left untouched); an automatic startup backfill fills empty workspaces for applications deployed by older releases. The staging-versus-runtime distinction stays documented in the File manager: containers still run from their image, and edits under the workspace feed the Existing-server-folder deployment path.

Custom TLS certificates are now real: owners paste a PEM certificate chain and private key for selected addresses, the control plane validates the pair and hostname coverage, stores the material encrypted, and the host agent installs it into Nginx (with automatic ACME remaining the default and redeploys preserving the custom choice). Stored files gained real scoped API credentials (create, list, revoke — bucket-scoped media credentials authenticated as `dv_media_` tokens) and real single-use expiring access links backed by the existing grant system. DNS record changes (add, edit, remove) now publish through the managed-zone pipeline instead of stopping at a browser-local draft, and deep links to `#cron-jobs` resolve to the Cron page.

The remaining prototype surface was removed or made honest: the Interactive-demo badge, design-system footer, and Reset-demo flows are gone; seed applications, example zones and demo storage statistics no longer appear; Settings copy states that authentication and cron are live; the deployments page labels rows of removed applications instead of printing a placeholder name; the File manager counts and names application folders from real state; databases report measured size (collected from the engine every five minutes); the reference prototype document is no longer served publicly; and an owner who loses their password can run `drevanta recover` on the VPS for a single-use reset link that signs out every existing session.

Verified with the full suite: 70 control-plane tests, 153 differential parity scenarios, live connected-UI, platform, domains, console, onboarding, token, service and login checkers, the Python host-agent suites, and typecheck.

# Drevanta 0.8.0 through 0.8.2 — websites, one-click services, packaging

These releases (already deployed before 0.8.3) added Websites (nginx + PHP-FPM static sites and a WordPress installer), one-click services (Redis, n8n, Uptime Kuma), mail packaging fixes, the control-plane website roots in the host agent, and the packaging of deploy/control_backup.py for the updater. See the repository history for the full detail of 2d6df96, f14377f, e219396 and 3ad1dea.

# Drevanta 0.7.1 — mail-first setup on an empty server

The native mailbox creation form now creates the workspace project when the server has no projects. An administrator can start with domain email without first creating an application or database. The native Email UI/API acceptance begins with an empty project list and verifies the first mailbox and its subsequent application binding. Existing 0.7.0 release assets are preserved; packaged installations from 0.3.0 through 0.7.0 can upgrade without resetting the administrator or mail data.

## Previous release: Drevanta 0.7.0 — optional mail hosting and application SMTP

Connects the existing domain Email components to on-demand Postfix, Dovecot and Rspamd: project mailboxes, quotas, password rotation, disabling without data deletion, aliases/catch-all, dedicated hostname TLS/renewal, reviewed DNS proposals and actual DNS/PTR checks. Mail is activated by the first mailbox and remains independent of unbound deployments. Mail-hostname migration and permanent mail deletion are not exposed as ordinary settings.

The original native Mail shell now supports real IMAP folders, safe text reading, search, flags/moves, compose, MIME attachments and saving drafts through owner-authenticated APIs. Every mailbox retains its own Open Mail action. Protected SMTP application bindings work through the shared deployment pipeline and require redeployment after password changes. SMTP acceptance is reported separately from recipient delivery; uncertain acknowledgements require review.

Release gates include actual isolated Postfix/Dovecot/Rspamd checks, local SMTP→IMAP delivery, attachment and alias round trips, verified TLS failures, quota, relay refusal, deployed application authentication, password rotation/redeployment, disabled-account rejection and retained data, alongside native UI/API and existing regression checks. No external recipient is contacted. The target VPS, public mail DNS/PTR/certificates, external relay/deliverability, live GitHub push and browser pixel comparison remain unverified. See EMAIL-WORKFLOW.md and IMPLEMENTATION-CHECKLIST.md for exact limits, including owner-only webmail, latest-50/ASCII search, no contacts/rich HTML, no permanent purge or editing existing drafts.

Normal upgrades from packaged 0.3.0–0.6.0 preserve the administrator and application data. Fresh setup also archives owned mail configuration/routes and preserves previous mail volumes. The base installer remains a ready-to-run package and does not build Next.js on the VPS.

## Previous release: Drevanta 0.6.0 — connected database, SSH and domain workflows

Connects the preserved native database screens to real MySQL/PostgreSQL provisioning, account/grant reconciliation, password rotation, app bindings, guarded SQL import/export, private or SSH-tunnel access, and optional owner-gated phpMyAdmin/pgAdmin containers. Public direct database access remains unavailable. PostgreSQL manager privileges stay within logical databases; application writers do not receive server-administrator rights.

Adds managed public-key SSH access through a fixed unprivileged account, host fingerprints and scoped CLI deployment. Root SSH, unmanaged keys and OS access are preserved. Domain workflows now register zones/addresses, retain external-DNS instructions, publish authoritative CoreDNS zones on demand, verify actual DNS/delegation/HTTPS, and manage application aliases or redirects. Actual public acceptance still depends on DNS, provider ports and the operator's VPS.

Verified running application URLs gain sandboxed Preview and Open application actions in the native console; private releases do not receive invented public URLs. Branch-isolated previews, custom TLS uploads, direct public database TLS, live GitHub App installation, target-VPS acceptance and pixel-level browser comparison remain explicit limits. See implementation-checklist.md for the complete implementation/test matrix.

The workflow gates release on API/DOM checks, unchanged prototype hashes, real Docker deployment/database/admin-tool/DNS acceptance (including deployed apps querying their bound MySQL and PostgreSQL databases), actual isolated SSH authentication/forwarding/revocation, and extracted-package smoke verification. Existing update, claim, onboarding and session flows remain available.

## Previous release: Drevanta 0.5.0 — administrator login and fresh setup

Installed consoles now open a dedicated themed `/login/` page with administrator username or email, password visibility, clear validation, and a separate authenticator/recovery-code step. Same-origin sign-in and first-run completion issue a Secure, HttpOnly, SameSite=Strict, eight-hour owner-session cookie. Refresh resumes the original console UI, expiry returns to login, and sign-out revokes the session. Browser mutations require a trusted console Origin. CLI bearer tokens and project-scoped agent tokens keep their existing authority. Static previews remain account-free.

Adds explicit `--fresh` installation and root-only `drevanta fresh`. The verified package archives existing Drevanta control data, keys, configuration and owned routes before repeating claim-based onboarding. Managed application/database containers are stopped with restart disabled; database containers are renamed and volumes retained. New database volumes use an installation namespace. The OS, root SSH, unmanaged sites/containers and IP certificate are preserved. A failed installation attempts to restore the previous release, data, helper configuration and previously running managed containers, retaining a private recovery journal. Nonstandard data paths and configured managed SSH accounts are refused before reset. This is a reset with a local archive, not automated workload restoration.

Supports normal updates from initialized 0.3.0/0.3.1/0.4.0 packaged servers to 0.5.0 without resetting account or application data. Original prototype sources and approved console layouts remain preserved. General DNS hosting, mail and the other service previews are not activated by this release. Verification covers session cookies, CSRF origin checks, MFA, login DOM/API flows, existing connected deployment/File Manager flows, isolated reset/rollback fixtures, and release Docker acceptance. Target-VPS and browser visual acceptance remain separate.

## Previous release: 0.4.0 — original connected interface and application deployment

Corrects the connected console's separate dashboard/forms by reusing the supplied prototype controllers and approved styles. Overview, application cards, tabs, the four-step deployment wizard and project File Manager keep their original component structure. Existing source assets remain unchanged; generated bridges expose controllers and the server workspace root. Server metrics replace sample values without inventing graph history.

The native wizard now submits real ZIP, File Manager and GitHub-source jobs to the shared deployment worker. File Manager ZIPs are saved privately on the VPS, survive refresh, and extract under project authority before folder deployment. Existing environment/runtime forms submit revision-checked settings. Node 22/24, automatic build scripts, explicit Dockerfile mode, memory and restart choices reach the worker. GitHub uses the actual authorized repository/branch APIs; a real App installation and signed push still need owner acceptance.

Adds a verified update from initialized packaged 0.3.0/0.3.1 installations with idle-job checks, a private metadata/key/config backup, a release switch and service health verification. The owner, MFA, existing data and serving application containers are retained. A failed update selects the previous release. Fresh installations retain the claim-based onboarding flow.

Release checks include original-source differential scenarios, connected UI/API flows, persistent archive authority/integrity, update recovery, and real Docker build/readiness acceptance for the three ingestion paths. The GitHub archive in container acceptance is a fixture; it does not establish a live GitHub App connection or public hostname validation. Target-VPS and browser visual acceptance remain explicit steps. General DNS hosting, mail and the other service previews are not activated by this release.

## Previous installation fix (0.3.1)

Fixes an installation blocker on fresh Ubuntu/Debian Nginx configurations: commented examples such as `# listen 443 ssl default_server;` were incorrectly treated as active HTTPS listeners. The check now reads active directives, ignores comments and quoted examples, handles multiline directives and continues to preserve genuine existing listener/hostname owners.

HTTPS setup failures now show the actual adapter error in the terminal and keep it in the private installation log, rather than attributing every failure to firewall ports. An unfinished 0.3.0 packaged installation can resume with this release using the same one-command installer. Saved state is retained. Removing default Nginx sites or disabling firewalls is unnecessary for this bug. Initialized installations remain protected from automatic upgrades.

Regression coverage includes the reported distribution configuration, real IPv4/IPv6 default listeners, quoted and multiline directives, configuration ownership, error propagation and resuming a partial installation with a newer patch package.

## Packaged installation and live onboarding

This release introduces the one-command installation flow. It is an early self-hosted release for a single trusted server owner; live VPS acceptance and broader platform hardening remain necessary before relying on it for production workloads.

The installer downloads the built Linux x64 package, verifies GitHub's asset SHA-256 and the package file inventory, installs required host services, uses its bundled Node runtime, configures trusted HTTPS for the public IPv4 address and schedules certificate renewal. It prints a private, one-time claim link. No terminal administrator password prompt, Git clone, npm install or application build is performed on the customer VPS.

The existing onboarding screens now use server-backed claim exchange, a protected resumable setup session, account creation, optional real TOTP enrollment with recovery codes, an IP/custom-domain choice, real DNS and HTTPS checks, review and dashboard handoff. Claim tokens are consumed on the first screen and removed from the URL. Settings supports later MFA enrollment, recovery-code replacement and disabling with password/factor verification.

The setup pipeline preserves the original unified v1.7 source modules, themes and compact console refinements. GitHub, ZIP and File Manager deployment and scoped-agent APIs remain available.

Supported initial package: Linux x86_64 on Ubuntu 22.04+ or Debian 12+, systemd and a reachable public IPv4 address. Ports 80 and 443 must be reachable from the Internet for IP certificate validation and console access. Architecture and OS validation fail clearly rather than attempting a customer-side source build.

An interrupted packaged installation can be resumed by rerunning the installer. Existing initialized installations are left intact; this release does not implement unattended upgrades or automatic database restoration. A partial legacy source installation requires review rather than deleting or overwriting its data. The source-build installer from 0.2 is superseded.

The original installer release did not activate general DNS hosting, mail, fleet management, full monitoring, Cron or unified backup/restore previews. Authoritative DNS was added in 0.6.0, and optional mail in 0.7.0 as described above. Fleet management, full monitoring, Cron and complete platform recovery remain unavailable. File uploads remain quarantined until the optional scanner is configured and healthy.
