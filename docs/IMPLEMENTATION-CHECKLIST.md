# Drevanta 0.6.0 implementation and verification checklist

Implemented does not mean verified on the target VPS. The release workflow must pass before the package is published. Its container and SSH checks run on a disposable Linux worker. No item in this document establishes “100% working” on 95.211.164.33.

| Area | Implemented path | Verification and practical limits |
| --- | --- | --- |
| Prototype preservation | Original v1.7 scripts, styles, forms and layouts retained; generated bridges and additive service adapters supply server state | Original-source hashes and 155 differential DOM scenarios; actual browser pixel comparison remains pending |
| MySQL and PostgreSQL | On-demand private engines, logical databases, selected first user and reader/writer/manager/custom grants | API tests plus actual SQL assertions in `check:service-host` |
| Users and permissions | Create accounts, assign/revoke per-database access, rotate passwords, reconcile and show real job status | Cross-project and unsupported privilege checks; host acceptance tests allowed/denied SQL and old/new passwords |
| Application bindings | Selected account supplies encrypted environment configuration; changes require redeployment | Native UI/API test and a real deployed app reading each database through its bound DATABASE_URL; revoked or pending accounts block new deployment credentials |
| SQL transfers | Checksummed private export, downloadable SQL, guarded SQL/gzip import and populated-target backup requirement | Host acceptance dumps, imports into a separate database, and compares records; large customer data migrations need separate validation |
| Database remote access | Private access or a loopback-only host endpoint for an SSH tunnel | Container mapping/readiness checks; direct public database ports with verified TLS and IP allowlists are not enabled |
| phpMyAdmin | Optional official container, owner-authenticated gateway, MySQL account login | Host acceptance follows the real login through to an authenticated page and requests an asset; root database credentials are not exposed |
| pgAdmin | Optional official container, owner gateway, separate generated pgAdmin login, database-user login for server connections | Host acceptance verifies the pgAdmin login, authenticated browser and an asset; this is not silent SSO or an automatically saved database password |
| SSH | Fixed unprivileged key-only account, registered public keys, revocation, host key fingerprints and localhost tunnels | Python validation/rollback tests; `check-ssh-host.py` authenticates over real SSH, forwards TCP and rejects a revoked key on isolated CI |
| Remote deployment | `drevanta-client` uses the same project-scoped token API for ZIP/folder snapshots or configured GitHub sources; runtime/deployment logs and jobs are accessible | Existing API/CLI authority tests and real deployment container acceptance; SSH itself grants no root, sudo or Docker membership |
| External DNS | Manual provider instructions; real A/AAAA resolution, delegation and HTTPS checks | Deterministic API tests; external provider API automation is not implemented |
| Authoritative DNS | Optional CoreDNS, real SOA/NS/glue and A/AAAA/CNAME/MX/TXT/CAA/SRV zone publication | Host acceptance queries actual UDP/TCP listeners and records; registrar glue and public delegation must still be completed and checked |
| Other-platform hosting | Managed DNS records can point to another host without binding an application | DNS values are preserved and answered by the authoritative service; no foreign provider is modified |
| Application domains | Application/redirect destinations, selected primary, aliases, HTTPS certificate/public-route verification, owned removal/reassignment | Root-adapter tests; target public certificate issuance, DNS propagation, and browser behavior remain VPS acceptance items |
| GitHub deployment | Existing App settings, authorized repositories/branches, signature-verified webhooks and source jobs retained | Container acceptance uses a GitHub archive fixture; a real registered GitHub App/install/push on this VPS remains unverified |
| ZIP and File Manager deployment | Existing native wizard, persistent ZIPs, extraction, folder snapshots, immutable builds, readiness, start/stop/restart retained | Native UI/API and real container acceptance for all three ingestion paths |
| App preview and open | Sandboxed live preview and safe new-tab link on verified running application URLs; successful deployment offers Open application | DOM assertions for URL/origin/sandbox/new-tab protection; applications can block embedding. Open application remains available |
| Stored-files hostname destination | Private media retains its scoped API; the prototype destination control remains present | Public storage-hostname serving is not enabled |
| IPv6 DNS listener | AAAA records can be served in zones | The managed authoritative listener currently binds the configured IPv4 address; IPv6 nameserver serving is not enabled |
| Automatic preview URLs | No invented Drevanta wildcard domain or branch URL | Requires an operator-owned preview domain and DNS setup. Per-branch/deployment-isolated preview environments are not implemented |
| HTTPS choices | Managed certificates, renewal timer and forced HTTPS for published routes | Existing ACME client and adapter tests; custom certificate upload and HTTP-only public serving remain unavailable |
| Fresh setup/update | Existing verified packages and archived fresh setup retained; reset also isolates optional tool/DNS containers and clears managed SSH entries | Isolated installer/update/reset tests; full production recovery drills are still required |
| Existing other previews | Mail, email delivery, Cron, fleet, general firewall and full platform backups remain their preserved prototype flows | Not activated by this release. SQL export/import is not a complete platform backup/restore system |

## Acceptance on the actual VPS

1. Upgrade with `--upgrade`, keeping the administrator and data. Check `drevanta version`, service health, and the existing root SSH session.
2. Create a database for each engine. Test a manager, reader, writer and custom profile with real clients; rotate a password and revoke a grant. Bind a user to an application and redeploy.
3. Export a populated test database, restore into a separate target, and compare data and application behavior. Exercise a populated-target restore only after stopping writes and preserving a recovery backup.
4. Open phpMyAdmin and pgAdmin through the console. Log into each tool and connect with a database account. Confirm direct tool ports and database ports are not publicly reachable.
5. Register a new public SSH key, compare the displayed host fingerprint through the trusted root session, open a separate shell and an actual database tunnel, then revoke the key and verify a new login fails. Existing sessions are not terminated by revocation.
6. Deploy the same application from GitHub, ZIP and File Manager. Verify build output, health checks, runtime logs, environment/database binding, restart and redeploy. Validate an authorized GitHub push separately.
7. Point `test-app.billucsolutions.co.ke` at the VPS. Verify its HTTPS URL in another browser/network, add an alias, redeploy, and confirm both addresses serve the new release. Exercise primary selection, destination changes and removal.
8. For managed DNS, configure real nameserver hostnames and registrar glue/delegation. Verify external UDP and TCP port 53, answers, serial changes and renewal after a restart. A single VPS hosting both NS names is not independent DNS redundancy.
9. Test the original layouts on desktop/mobile and every theme in an actual browser. No pixel-identical claim can be inferred from DOM tests alone.

Additional production work: load/capacity testing, off-server backups and restoration drills, independent authoritative DNS, admin-tool origin isolation/security review, and application-specific migration acceptance. This release serves a single trusted server owner; it does not establish untrusted multi-tenant isolation.
