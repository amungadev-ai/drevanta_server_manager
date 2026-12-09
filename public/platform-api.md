# Drevanta API and agent deployment

The control API lives at `/api/v1` on your installed VPS. Use HTTPS remotely, or HTTP loopback through an SSH tunnel. The static design preview does not host this API. Open `/api/v1/openapi.json` on the VPS for the endpoint inventory. Examples below use Node.js 24 and an existing project; substitute IDs returned by the server.

## Credentials and permissions

Installation claim tokens, setup cookies, owner sessions and scoped agent tokens have different purposes. A `dv_claim_…` token can only start first-run setup; it cannot authenticate agent API requests. The first screen posts it to `/setup/claim` on the console's own origin, removes the fragment and receives a Secure/HttpOnly/SameSite=Strict setup cookie. Setup mutations require that cookie and the exact console Origin. Completion revokes setup access and returns an owner session to the console. Do not send claim links to agents.

After setup, `POST /login` accepts `{username, password, mfaCode}`; the final field is required only for an MFA-enabled owner and accepts a current authenticator code or unused recovery code. Successful login returns an eight-hour bearer session. Owner-only `/mfa` operations expose status, password-confirmed enrollment, code verification, recovery-code replacement and MFA removal. Replacing codes or disabling an active factor requires both the password and a valid factor. Recovery codes are shown once and stored hashed. The console keeps owner bearer sessions in memory rather than persistent browser storage.

Create a restricted credential in Settings → Developer access. Supply its token through your agent's protected environment as `DREVANTA_TOKEN`, and the server origin as `DREVANTA_URL`. The token is shown once, expires in 1–90 days, and can be revoked. Do not commit it or embed it in a website, Expo bundle or MCP configuration that is shared publicly.

| Scope | Operations |
| --- | --- |
| `apps:read` | List projects/applications and read permitted configuration/source metadata |
| `apps:write` | Create/configure an app, set runtime environment and bind resources |
| `sources:write` | Upload an immutable ZIP or snapshot a File Manager folder |
| `deployments:write` | Queue deployment, stop or restart |
| `jobs:read`, `jobs:cancel` | Observe or cancel permitted operations |
| `logs:read` | Read redacted application operation logs |
| `databases:read`, `databases:write` | Read, provision, test, back up and import databases |
| `storage:read`, `storage:write` | Private object/resource access and management |
| `files:read`, `files:write` | Read/edit managed application project files |
| `ai:run` | Submit bounded AI work in a permitted project |

All agent scopes are additionally restricted to selected project IDs. Owner sessions are needed for creating projects/tokens, GitHub/provider configuration, OS SSH access and external database credentials. The MCP/CLI adapters use these same permissions. SSH permissions are independent and usually broader.

## Connecting with a token, step by step

1. **Create the token.** Sign in to the console as the owner, open **Settings → Developer access → Agent API tokens**, and choose **New token**. Give it a name (for example `school-coding-agent`), pick the project it may touch, its expiry (7/30/90 days) and the narrowest permission set that covers the work — an agent that only reads should hold `apps:read` and `logs:read`, never write scopes.
2. **Copy the secret once.** The dialog shows the secret (`dv_agent_…`) a single time. Store it in the agent's protected environment as `DREVANTA_TOKEN`, with the server origin in `DREVANTA_URL` (for example `https://95.211.164.33` or your console domain). The server stores only a hash; the secret cannot be retrieved again — if it is lost, create a new token and revoke the old one.
3. **Verify the connection** before handing the token to an agent:

   ```bash
   curl -s -H "Authorization: Bearer $DREVANTA_TOKEN" "$DREVANTA_URL/api/v1/applications"
   ```

   A working token returns the visible applications (a `200` with JSON). `401 authentication_required` means the secret is wrong, expired or revoked; `403 permission_denied` names the missing scope. No cookies or browser headers are needed — bearer tokens work from any client, including CI and SSH-less machines.
4. **Drive the API.** Every mutating call needs a unique `Idempotency-Key` header (8–160 characters); retrying the same key returns the same result instead of duplicating work. A `202` response means the work was queued: poll `GET /operations/{id}` (shown in the response) until the state is terminal, then read `result` and `logs`. With the bundled client the polling is handled for you:

   ```js
   import { DrevantaClient } from './server/client.mjs';
   const client = new DrevantaClient({ url: process.env.DREVANTA_URL, token: process.env.DREVANTA_TOKEN });
   const app = await client.request('POST', '/applications', { name: 'School API', projectId: '…' });
   ```

5. **Rotate and revoke.** Tokens expire on their own (1–90 days). To retire one early, use **Revoke** next to the token in Developer access — the change applies immediately to every client holding that secret. Audit use under Settings → General → Activity & audit log.

Tokens and SSH access are two different doors into the same server: **API tokens** drive scoped, auditable automation (deploys, databases, files) and are what agents and CI should use; **SSH keys** (also under Developer access) grant interactive shell and tunnel access to the unprivileged deployment account for human operators. A token cannot grant shell access, and an SSH key cannot call the API.

## Requests, retries and jobs

Send `Authorization: Bearer TOKEN`. JSON requests use `Content-Type: application/json`. Mutation clients should send a unique `Idempotency-Key` of 8–160 allowed letters, digits, underscores, dots, colons, slashes or hyphens. Resource creation, immutable source/media uploads and queued operations require this key. Reuse it only for a retry of the same request. A changed request returns 409. Save operation IDs before a client restarts; retrying with a new key can intentionally create another job.

202 means queued. Poll `GET /operations/{id}` until one of these observed terminal states:

| State | Meaning |
| --- | --- |
| `succeeded` | The adapter completed the operation's stated checks; inspect its result |
| `blocked` | A required execution, scanner or integration adapter is unavailable |
| `failed` | Work failed without a reported uncertain partial host change |
| `canceled` | Cancellation was observed; already completed side effects are not reversed |
| `recovery_required` | A partial/uncertain result or interrupted worker needs inspection |

A deployment's successful result has a release ID and optional URL. A null URL means private-only operation. A source upload is not a deployment. A successful database backup has a checksum and `restoreVerified: false`; a separately tested restore is still needed. Jobs are processed serially on this lightweight first-VPS worker.


## Release history, rollback and deletion

`GET /applications/APPLICATION_ID/releases` lists immutable releases, newest first, each with its serving state, source snapshot, container/image references and `active`/`retained`/`pruned` marking. Rollback is a redeployment of an older release's source snapshot through the normal `POST /applications/APPLICATION_ID/deployments` with `sourceId`; the worker rebuilds, health-checks and promotes it with the same gates as any deployment, so rollback never bypasses verification. The ten newest release images are retained; older image tags are reclaimed automatically after a successful deployment and their records stay in the history.

`DELETE /applications/APPLICATION_ID?confirm=APPLICATION_NAME` removes an application after the owner or an authorized agent types its exact name. It refuses while operations are queued or running, removes the published HTTPS route through the host agent, force-removes the application's containers, reclaims its tagged images, deletes source snapshots, project files and release records, and detaches reserved domain addresses. Operation history stays in the audit trail. Host execution must be enabled; the static hosted console cannot delete server resources.

`GET /metrics?hours=24` is owner-only and returns the bounded telemetry history: one sample per minute retained for 24 hours with measured CPU, memory, disk and managed-container state. Derived alerts flag containers killed by their memory limit (OOM) and unexpected stops. The same summary and container alert list are embedded in the owner-only `GET /overview` payload.

## Direct deployment without GitHub

The connected console uses the original v1.7 wizard and File Manager controls for these same requests. `GET /overview` provides owner-only measured server facts and the actual workspace root; unavailable values are null and no historical graph is fabricated. Saved project ZIPs use `POST /file-archives?projectId=PROJECT_ID` with raw ZIP bytes and `X-File-Name`. `GET /file-archives` returns compact metadata. Extract a saved ZIP with `POST /applications/APPLICATION_ID/files/archive?path=NEW_FOLDER&artifact=ARCHIVE_ID` and an empty JSON object. The archive and application must belong to the same authorized project; checksums are verified and extraction does not overwrite an existing folder.

From a checked-out Drevanta client repository:

```bash
node server/cli.mjs projects
node server/cli.mjs create-app --project PROJECT_ID --name school-api
node server/cli.mjs deploy --app APPLICATION_ID --path ./backend
node server/cli.mjs logs --app APPLICATION_ID
node server/cli.mjs operation --id OPERATION_ID
```

The CLI snapshots the folder, uploads it, submits the current configuration revision and observes the job. `--no-wait` returns its operation without waiting. `--source SOURCE_ID` deploys an existing snapshot; `--github` fetches the configured repository revision. Node/npm is the generated default. Set a build/start command, app port, health path and root before deploying if your application needs them.

API clients can share the included client:

```javascript
import { DrevantaClient } from './server/client.mjs';
import { createZip, projectEntries } from './server/archive.mjs';

const client = new DrevantaClient({
  url: process.env.DREVANTA_URL,
  token: process.env.DREVANTA_TOKEN
});
const app = await client.request('POST', '/applications', {
  projectId: process.env.PROJECT_ID,
  name: 'school-api'
});
const configured = await client.request('PATCH', `/applications/${app.id}`, {
  expectedRevision: app.configRevision,
  buildCommand: 'npm run build',
  startCommand: 'npm start',
  healthPath: '/health',
  port: 3000
});
const source = await client.request('POST', `/applications/${app.id}/sources`,
  createZip(await projectEntries('./backend')));
const job = await client.request('POST', `/applications/${app.id}/deployments`, {
  sourceId: source.id,
  expectedRevision: configured.configRevision
});
console.log({ applicationId: app.id, operationId: job.id, state: job.state });
```

For reliable automation, pass a persisted key using the client's fourth argument, `{ headers: { 'Idempotency-Key': stableKey } }`. The client supplies a random key when omitted; it does not retry failed network requests automatically. A 409 stale_revision requires reading the current app and reviewing its changes before resubmission. The worker checks the revision again before execution.

ZIP uploads are bounded to 50 MiB compressed, 250 MiB expanded, 5,000 entries and 40 MiB per file. Traversal, symlinks, `.git`, `.ssh`, `node_modules`, private keys and non-example `.env` files are rejected. Client snapshots exclude known build/dependency/runtime folders. This does not detect every possible secret; review source before upload. File Manager ZIP extraction requires a new destination subfolder and does not overwrite an existing folder. Snapshots are immutable even if editable project files later change.

## Attach a database and media

Create the application draft before resources so they can be bound before the first release:

```javascript
const creation = await client.request('POST', '/databases', {
  projectId: app.projectId, engine: 'mysql', database: 'school'
});
const bucket = await client.request('POST', '/storage', {
  projectId: app.projectId, name: 'Student photographs', purpose: 'photos'
});
await client.request('POST', `/applications/${app.id}/bindings`, {
  kind: 'database', resourceId: creation.database.id, variable: 'DATABASE_URL'
});
await client.request('POST', `/applications/${app.id}/bindings`, {
  kind: 'bucket', resourceId: bucket.id, variable: 'DREVANTA_MEDIA_TOKEN'
});
```

Wait for database provisioning to succeed, then reread the app's new configRevision before deployment. A bound dependency must be ready. Bindings remain across code updates. Server-generated credentials are encrypted and never returned in ordinary configuration responses.

The backend receives `DATABASE_URL` and `DATABASE_URL_CONFIG`. Parse the latter as the client options for mysql2/pg, especially for external databases: it includes verified SSL settings and any configured CA. A MySQL URL without SSL options does not by itself enforce encrypted transport. ORM libraries may need their own mapping; test their SSL behavior before cutover. Application accounts support data reads/writes. Perform schema imports using the managed import workflow or an explicitly reviewed migration account.

The backend also receives `DREVANTA_MEDIA_TOKEN` and `DREVANTA_MEDIA_TOKEN_URL`, the private object collection endpoint. Upload raw file bytes using that token as a bearer credential, a matching MIME Content-Type, an encoded `X-File-Name`, and an Idempotency-Key. The response has an object and scan operation. Store its object ID in your database. Downloads remain blocked until a scan succeeds.

Never send these credentials to a mobile/browser client. Your backend must authenticate the end user and verify that they own or may view the requested document. The storage credential is bucket-scoped, rather than scoped to an individual student. Drevanta does not implement your application's student/teacher/parent permissions.

For temporary access, the authorized backend posts `{objectId, seconds: 300, singleUse: true}` to `/storage/BUCKET_ID/grants`. The returned accessPath is a bearer capability: anyone with it can access that file until it expires, is consumed or is revoked. Treat it as sensitive and keep it out of analytics and logs. GET `/storage/BUCKET_ID/grants` lists grant metadata; DELETE `/storage/BUCKET_ID/grants/GRANT_ID` revokes one. Single-use means the first accepted request consumes it, even if that download subsequently fails.

Rotate a backend credential by repeating the app binding with `rotate: true`. Deploy the replacement, then use File Manager → Stored files → Backend access to revoke the previous credential. API equivalents are GET `/storage/BUCKET_ID/credentials` and DELETE `/storage/BUCKET_ID/credentials/CREDENTIAL_ID` using project management permissions. Backend media credentials cannot manage these credentials.

## GitHub agent workflow

Register/test the GitHub App in Settings, create the draft, select repository/branch/root, attach dependencies and enable autoDeploy. The coding agent commits to GitHub. Drevanta verifies the push, fetches that exact SHA and submits the same deployment worker. Only the selected installation/repositories are accessible. Failure to report a commit status is logged separately from whether the application is serving. The prebuilt Drevanta console package does not change this: application source is still built on the customer's VPS.

For a monorepo, create separate app resources for backend and dashboard with appropriate rootDirectory values. They can share a project, but only the backend should receive database/media secrets. The dashboard receives a public API URL through a public build variable. Expo's Android/iOS build and app-store release are outside this VPS deployment workflow; the VPS hosts its backend/admin services.

## MCP adapter

Configure your compatible agent's local stdio server with command `node`, args `[/absolute/path/to/drevanta/server/mcp.mjs]`, and protected environment variables `DREVANTA_URL`, `DREVANTA_TOKEN`, `DREVANTA_AGENT_ROOT`. The last value must be the intended local source root; upload_source cannot escape its real path. Do not paste the credential into a shared config.

Tools: list_projects, list_applications, create_application, upload_source, deploy_application, read_operation, read_application_logs, create_database, create_private_storage, bind_resource. The adapter implements initialize, ping and tools/list/call for its declared 2024/2025 stdio protocol versions. It has contract tests; compatibility with every agent client is not established. General configuration/environment changes can use the authenticated HTTP API. No root shell tool is exposed.

## Built-in AI assistance

POST `/ai/runs` with `{projectId, provider: 'deepseek', prompt}` and optionally applicationId. This returns a durable queued operation immediately. Poll it for the answer, authority and redacted tool results. The prompt is stored encrypted for pending execution and discarded after completion. Interrupted jobs require explicit recovery; they do not resume an ambiguous model action.

Tools are limited to permitted metadata/log/job reads and, under the owner's standing project policy, submitting existing source deployments. Enabling `ai:run` alone does not grant deployments or other scopes. Keys stay on the server. Each run has at most six rounds, four tool calls per response and three minutes total. An AI answer cannot make a queued deployment count as successful: observe its deployment operation separately.

## Errors and limits

Errors have `{error: {code, message}}`. Check 401 for expired/revoked credentials, 403 for project/scope/origin denial, 409 for stale input or prerequisites, 423 for quarantined files, 428 for missing idempotency keys and 503 for unavailable adapters. Source SQL is limited to 50 MiB upload / 100 MiB expanded. Larger and cross-engine transfers require an administrator-assisted plan; SQL upload does not copy media or application users' identity relationships automatically.

DNS hosting, mailbox provisioning, Cron, full DB-user/remote-access policy management, complete backup restoration, the one-click application catalog and fleet monitoring are not connected API services in this release. Their retained prototype controls must not be treated as completed infrastructure operations.
