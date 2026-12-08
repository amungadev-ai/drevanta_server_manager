import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, symlink, mkdir, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { generateKeyPairSync, createHmac, verify } from 'node:crypto';
import { ControlPlane } from '../control-plane.mjs';
import { createControlServer } from '../http.mjs';
import { DrevantaClient } from '../client.mjs';
import { inspectZip, createZip, projectEntries } from '../archive.mjs';
import { authenticate, digest, sshPublicKey, privateKey } from '../security.mjs';
import { HostDriver, execute } from '../host-driver.mjs';
import { AIProviders } from '../ai.mjs';
import { tools, callTool } from '../mcp.mjs';

const testRoot = join(process.cwd(), 'var', 'tests'); await mkdir(testRoot, { recursive: true });

async function fixture(options = {}) {
  const directory = await mkdtemp(join(testRoot, 'drevanta-test-'));
  const plane = new ControlPlane({ directory, publicURL: 'https://panel.example.com', ...options }); await plane.initialize('owner', 'Fixture-password-for-tests-123');
  const login = await plane.login('owner', 'Fixture-password-for-tests-123'), actor = authenticate(plane.store, login.token);
  const server = createControlServer(plane); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port, client = new DrevantaClient({ url, token: login.token });
  return { directory, plane, actor, server, client, url, async close() { await new Promise(resolve => server.close(resolve)); plane.close(); await rm(directory, { recursive: true, force: true }); } };
}
const project = (f, name = 'School') => f.client.request('POST', '/projects', { name });
const application = (f, projectId, name = 'School API') => f.client.request('POST', '/applications', { projectId, name });
const zip = () => createZip([{ name: 'package.json', data: JSON.stringify({ name: 'school-api', scripts: { start: 'node server.js' } }) }, { name: 'server.js', data: 'console.log("fixture")' }]);
async function agent(f, projectIds, scopes) { const { token, credential } = await f.client.request('POST', '/tokens', { name: 'Coding agent', projectIds, scopes, days: 7 }); return { token, credential, client: new DrevantaClient({ url: f.url, token }) }; }

test('owner sessions authenticate; passwords and outbound secrets are not stored as plaintext', async () => {
  const f = await fixture(); try {
    await assert.rejects(new DrevantaClient({ url: f.url }).request('GET', '/projects'), error => error.status === 401);
    await assert.rejects(f.plane.login('owner', 'wrong'), error => error.status === 401);
    const ref = f.plane.store.secret('test-provider-secret-12345'); assert.equal(f.plane.store.reveal(ref), 'test-provider-secret-12345');
    const account = f.plane.store.get('owner', 'owner'); assert.ok(!JSON.stringify(account).includes('Fixture-password'));
    f.plane.store.db.exec('PRAGMA wal_checkpoint(FULL)'); const bytes = await readFile(join(f.directory, 'control.sqlite')); assert.equal(bytes.includes(Buffer.from('test-provider-secret-12345')), false);
    assert.equal(f.plane.store.redact('oops test-provider-secret-12345'), 'oops [redacted]');
    await f.client.request('DELETE', '/session'); await assert.rejects(f.client.request('GET', '/projects'), error => error.status === 401);
  } finally { await f.close(); }
});

test('agent authority is enforced for list, create, read, bindings, expiry and revocation', async () => {
  const f = await fixture(); try {
    const p1 = await project(f), p2 = await project(f, 'Other school'), a1 = await application(f, p1.id), a2 = await application(f, p2.id);
    const a = await agent(f, [p1.id], ['apps:read', 'apps:write', 'storage:read']);
    assert.deepEqual((await a.client.request('GET', '/applications')).map(item => item.id), [a1.id]);
    await assert.rejects(a.client.request('GET', '/applications/' + a2.id), error => error.status === 403);
    await assert.rejects(a.client.request('POST', '/applications', { name: 'Escape', projectId: p2.id }), error => error.status === 403);
    await assert.rejects(a.client.request('GET', '/tokens'), error => error.status === 403);
    const bucket = await f.client.request('POST', '/storage', { projectId: p2.id, name: 'Other photos' });
    await assert.rejects(a.client.request('POST', `/applications/${a1.id}/bindings`, { resourceId: bucket.id, kind: 'bucket' }), error => error.status === 403);
    const record = f.plane.store.get('credential', a.credential.id); f.plane.store.put('credential', { ...record, expiresAt: '2000-01-01T00:00:00Z' });
    await assert.rejects(a.client.request('GET', '/applications'), error => error.status === 401);
    f.plane.store.put('credential', record); await f.client.request('DELETE', '/tokens/' + record.id);
    await assert.rejects(a.client.request('GET', '/applications'), error => error.status === 401);
  } finally { await f.close(); }
});

test('resource requests are idempotent and conflicting reuse is rejected without duplicate resources', async () => {
  const f = await fixture(); try {
    const p = await project(f), options = { headers: { 'Idempotency-Key': 'same-application-intent' } }, input = { projectId: p.id, name: 'Backend' };
    const first = await f.client.request('POST', '/applications', input, options), again = await f.client.request('POST', '/applications', input, options);
    assert.equal(first.id, again.id); assert.equal(f.plane.store.list('application').length, 1);
    await assert.rejects(f.client.request('POST', '/applications', { ...input, name: 'Different' }, options), error => error.status === 409);
    const response = await fetch(f.url + '/api/v1/databases', { method: 'POST', headers: { Authorization: `Bearer ${f.client.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: p.id, engine: 'mysql', database: 'school' }) });
    assert.equal(response.status, 428); assert.equal(f.plane.store.list('database').length, 0);
  } finally { await f.close(); }
});

test('draft dependencies bind before deployment; environment changes are masked and revision-checked', async () => {
  const f = await fixture(); try {
    const p = await project(f), app = await application(f, p.id), db = await f.client.request('POST', '/databases', { projectId: p.id, engine: 'mysql', database: 'school' });
    const bucket = await f.client.request('POST', '/storage', { projectId: p.id, name: 'Student photos', purpose: 'photos' });
    let current = await f.client.request('POST', `/applications/${app.id}/bindings`, { kind: 'database', resourceId: db.database.id });
    current = await f.client.request('POST', `/applications/${app.id}/bindings`, { kind: 'bucket', resourceId: bucket.id }); assert.equal(current.bindings.length, 2);
    current = await f.client.request('PUT', `/applications/${app.id}/environment`, { expectedRevision: current.configRevision, key: 'AUTH_SECRET', value: 'private-school-authentication-value' });
    assert.equal(JSON.stringify(current).includes('private-school-authentication-value'), false); assert.equal(f.plane.environment(f.plane.store.get('application', app.id)).AUTH_SECRET, 'private-school-authentication-value');
    await assert.rejects(f.client.request('PATCH', '/applications/' + app.id, { expectedRevision: 1, name: 'Stale' }), error => error.status === 409);
    const rebound = await f.client.request('POST', `/applications/${app.id}/bindings`, { kind: 'bucket', resourceId: bucket.id }); assert.equal(rebound.configRevision, current.configRevision);
  } finally { await f.close(); }
});

test('ZIP sources reject traversal, secret files, corrupt entries, duplicate names and oversized inflation', () => {
  assert.equal(inspectZip(zip()).entries.length, 2);
  assert.throws(() => createZip([{ name: '../outside', data: 'no' }]));
  assert.throws(() => createZip([{ name: '.env', data: 'PASSWORD=secret' }]));
  assert.throws(() => createZip([{ name: 'same', data: 'one' }, { name: 'SAME', data: 'two' }]));
  assert.throws(() => createZip([{ name: 'file', data: 'one' }, { name: 'file/child', data: 'two' }]));
  const corrupt = zip(); corrupt[45] ^= 1; assert.throws(() => inspectZip(corrupt));
  assert.throws(() => inspectZip(zip(), { compressed: 1000, expanded: 1, entries: 10, file: 1000 }));
});

test('File Manager rejects symlink escapes and snapshots remain unchanged after later edits', async () => {
  const f = await fixture(); try {
    const p = await project(f), app = await application(f, p.id);
    await f.client.request('PUT', `/applications/${app.id}/files`, { path: 'server.js', content: 'old revision' });
    const source = await f.client.request('POST', `/applications/${app.id}/sources/folder`, { path: '.' });
    await f.client.request('PUT', `/applications/${app.id}/files`, { path: 'server.js', content: 'new revision' });
    const record = f.plane.store.get('source', source.id); assert.equal(await readFile(join(record.directory, 'server.js'), 'utf8'), 'old revision');
    await assert.rejects(f.client.request('PUT', `/applications/${app.id}/files`, { path: '../escape', content: 'no' }), error => error.status === 400);
    await symlink(f.directory, join(f.plane.workspace(app.id), 'escape'));
    await assert.rejects(f.client.request('GET', `/applications/${app.id}/files?path=escape/master.key`), error => error.status === 400);
    await assert.rejects(f.client.request('PUT', `/applications/${app.id}/files`, { path: '.env', content: 'secret' }), error => error.status === 400);
  } finally { await f.close(); }
});

test('a deployment replaces the workspace but preserves file-manager edits as an automatic restorable snapshot', async () => {
  const f = await fixture({ driver: { async deploy() { return { container: 'fixture', privatePort: 12345, url: null }; } } });
  try {
    const p = await project(f), app = await application(f, p.id), source = await f.client.request('POST', `/applications/${app.id}/sources`, zip());
    const first = await f.client.request('POST', `/applications/${app.id}/deployments`, { sourceId: source.id, expectedRevision: f.plane.store.get('application', app.id).configRevision }); await f.plane.runNext();
    assert.equal(f.plane.store.get('operation', first.id).state, 'succeeded');
    await f.client.request('PUT', `/applications/${app.id}/files`, { path: 'notes/idea.md', content: 'workspace only' });
    await f.client.request('PUT', `/applications/${app.id}/files`, { path: 'server.js', content: 'edited in the file manager' });
    const next = await f.client.request('POST', `/applications/${app.id}/deployments`, { sourceId: source.id, expectedRevision: f.plane.store.get('application', app.id).configRevision }); await f.plane.runNext();
    assert.equal(f.plane.store.get('operation', next.id).state, 'succeeded');
    const workspace = f.plane.workspace(app.id);
    assert.equal(await readFile(join(workspace, 'server.js'), 'utf8'), 'console.log("fixture")');
    await assert.rejects(readFile(join(workspace, 'notes/idea.md'), 'utf8'));
    const snapshots = f.plane.store.list('appSnapshot').filter(item => item.applicationId === app.id);
    assert.equal(snapshots.length, 1);
    assert.match(snapshots[0].note, /deployment replaced the workspace/);
    const restored = await f.client.request('POST', `/snapshots/${snapshots[0].id}/restore`, {});
    assert.ok(restored.safetySnapshot);
    assert.equal(await readFile(join(workspace, 'notes/idea.md'), 'utf8'), 'workspace only');
    assert.equal(await readFile(join(workspace, 'server.js'), 'utf8'), 'edited in the file manager');
  } finally { await f.close(); }
});

test('a failed workspace sync never leaves the live workspace half-populated', async () => {
  const f = await fixture(); try {
    const p = await project(f), app = await application(f, p.id);
    await f.client.request('PUT', `/applications/${app.id}/files`, { path: 'keep.txt', content: 'precious' });
    const hostile = join(f.directory, 'hostile-source'); await mkdir(join(hostile, 'locked'), { recursive: true });
    await writeFile(join(hostile, 'readable.txt'), 'new tree');
    await writeFile(join(hostile, 'locked', 'secret.txt'), 'no access');
    await chmod(join(hostile, 'locked'), 0o000); // unreadable directory: the staged copy fails, the swap never starts
    try { await assert.rejects(f.plane.syncWorkspace(app.id, hostile, '.')); } finally { await chmod(join(hostile, 'locked'), 0o700); }
    const workspace = f.plane.workspace(app.id);
    assert.equal(await readFile(join(workspace, 'keep.txt'), 'utf8'), 'precious');
    await assert.rejects(readFile(join(workspace, 'readable.txt'), 'utf8'));
  } finally { await f.close(); }
});

test('unconfigured execution blocks truthfully and queued credential revocation prevents host execution', async () => {
  const f = await fixture(); try {
    const p = await project(f), app = await application(f, p.id), source = await f.client.request('POST', `/applications/${app.id}/sources`, zip());
    const options = { headers: { 'Idempotency-Key': 'deployment-first-attempt' } };
    const first = await f.client.request('POST', `/applications/${app.id}/deployments`, { sourceId: source.id, expectedRevision: 1 }, options);
    assert.equal((await f.client.request('POST', `/applications/${app.id}/deployments`, { sourceId: source.id, expectedRevision: 1 }, options)).id, first.id);
    await f.plane.runNext(); assert.equal(f.plane.store.get('operation', first.id).state, 'blocked'); assert.equal(f.plane.store.get('application', app.id).activeReleaseId, null);
    const a = await agent(f, [p.id], ['apps:read', 'deployments:write', 'jobs:read']);
    const queued = await a.client.request('POST', `/applications/${app.id}/deployments`, { sourceId: source.id, expectedRevision: 1 });
    await f.client.request('DELETE', '/tokens/' + a.credential.id); await f.plane.runNext(); assert.equal(f.plane.store.get('operation', queued.id).state, 'failed');
  } finally { await f.close(); }
});

test('a failed deployment retains the previously active release', async () => {
  let fail = false;
  const f = await fixture({ driver: { async deploy() { if (fail) throw Error('Planted candidate failure'); return { container: 'fixture', privatePort: 12345, url: null }; } } });
  try {
    const p = await project(f), app = await application(f, p.id), source = await f.client.request('POST', `/applications/${app.id}/sources`, zip());
    const first = await f.client.request('POST', `/applications/${app.id}/deployments`, { sourceId: source.id, expectedRevision: 1 }); await f.plane.runNext();
    const releaseId = f.plane.store.get('application', app.id).activeReleaseId; assert.equal(f.plane.store.get('operation', first.id).state, 'succeeded'); assert.ok(releaseId);
    fail = true; const next = await f.client.request('POST', `/applications/${app.id}/deployments`, { sourceId: source.id, expectedRevision: 1 }); await f.plane.runNext();
    assert.equal(f.plane.store.get('operation', next.id).state, 'failed'); assert.equal(f.plane.store.get('application', app.id).activeReleaseId, releaseId);
  } finally { await f.close(); }
});

test('private media is bucket-scoped, quarantined until scanned, and never publicly readable', async () => {
  const f = await fixture({ driver: { async scan() { return { clean: true }; } } }); try {
    const p = await project(f), app = await application(f, p.id), bucket = await f.client.request('POST', '/storage', { projectId: p.id, name: 'Photos', purpose: 'photos' }), other = await f.client.request('POST', '/storage', { projectId: p.id, name: 'Other photos' });
    await f.client.request('POST', `/applications/${app.id}/bindings`, { kind: 'bucket', resourceId: bucket.id });
    const token = f.plane.environment(f.plane.store.get('application', app.id)).DREVANTA_MEDIA_TOKEN;
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'image/png', 'X-File-Name': 'student.png', 'Idempotency-Key': 'fixture-media-upload-key' }, bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
    const response = await fetch(`${f.url}/api/v1/storage/${bucket.id}/objects`, { method: 'POST', headers, body: bytes }); assert.equal(response.status, 202); const upload = await response.json();
    const objectURL = `${f.url}/api/v1/storage/${bucket.id}/objects/${upload.object.id}`;
    assert.equal((await fetch(objectURL)).status, 401); assert.equal((await fetch(objectURL, { headers })).status, 423);
    assert.equal((await fetch(`${f.url}/api/v1/storage/${other.id}/objects`, { headers })).status, 403);
    await f.plane.runNext(); const download = await fetch(objectURL, { headers }); assert.equal(download.status, 200); assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes); assert.equal(download.headers.get('cache-control'), 'no-store');
    assert.equal((await fetch(f.url + '/objects/' + upload.object.id)).status, 404);
  } finally { await f.close(); }
});

test('SQL imports reject client shell commands and require a successful backup before overwriting data', async () => {
  const f = await fixture({ driver: { async database() { return { host: 'drevanta-mysql' }; }, async import() { return { imported: true }; } } }); try {
    const p = await project(f), created = await f.client.request('POST', '/databases', { projectId: p.id, engine: 'mysql', database: 'school' }); await f.plane.runNext();
    const url = `${f.url}/api/v1/databases/${created.database.id}/imports`, headers = { Authorization: `Bearer ${f.client.token}`, 'Content-Type': 'application/sql', 'Idempotency-Key': 'schema-import-attempt' };
    assert.equal((await fetch(url, { method: 'POST', headers, body: '\\! touch /tmp/escape' })).status, 400);
    assert.equal((await fetch(url, { method: 'POST', headers, body: 'CREATE USER attacker;' })).status, 400);
    const accepted = await fetch(url, { method: 'POST', headers, body: 'CREATE TABLE pupils (id INT PRIMARY KEY);' }); assert.equal(accepted.status, 202); await f.plane.runNext();
    assert.equal((await fetch(url, { method: 'POST', headers: { ...headers, 'Idempotency-Key': 'second-schema-import' }, body: 'DROP TABLE pupils;' })).status, 409);
  } finally { await f.close(); }
});

test('GitHub App JWTs are signed, push deliveries are verified, deduplicated and branch-scoped', async () => {
  const f = await fixture(); try {
    const { privateKey: key, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 }), pem = key.export({ type: 'pkcs8', format: 'pem' }), webhookSecret = 'fixture-webhook-secret-at-least-24-characters';
    await f.client.request('PUT', '/integrations/github', { appId: '123', installationId: '456', privateKey: pem, webhookSecret });
    const [header, claims, signature] = f.plane.github.jwt().split('.'); assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).iss, '123'); assert.equal(verify('RSA-SHA256', Buffer.from(header + '.' + claims), publicKey, Buffer.from(signature, 'base64url')), true);
    assert.throws(() => privateKey(publicKey.export({ type: 'spki', format: 'pem' })));
    const p = await project(f), app = await application(f, p.id); await f.client.request('PATCH', '/applications/' + app.id, { expectedRevision: 1, source: { kind: 'github', repository: 'school/system', branch: 'main', autoDeploy: true } });
    const bytes = Buffer.from(JSON.stringify({ installation: { id: 456 }, repository: { full_name: 'school/system' }, ref: 'refs/heads/main', after: 'a'.repeat(40) })), signatureHeader = 'sha256=' + createHmac('sha256', webhookSecret).update(bytes).digest('hex');
    const headers = { 'X-GitHub-Delivery': 'delivery-1', 'X-GitHub-Event': 'push', 'X-Hub-Signature-256': signatureHeader };
    const first = await f.plane.webhook(bytes, Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]))); assert.equal(first.operationIds.length, 1);
    assert.deepEqual(await f.plane.webhook(bytes, Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]))), first);
    await assert.rejects(f.plane.webhook(bytes, { 'x-hub-signature-256': 'sha256=' + '0'.repeat(64), 'x-github-delivery': 'delivery-2' }), error => error.status === 401);
    assert.equal(f.plane.store.list('operation').length, 1);
    assert.equal(JSON.stringify(await f.client.request('GET', '/integrations/github')).includes('PRIVATE KEY'), false);
    const manifest = f.plane.github.manifest(f.actor); assert.deepEqual(manifest.manifest.default_events, ['push']); assert.ok(manifest.manifest.name.startsWith('Drevanta server manager '));
    f.plane.store.put('integration', { ...f.plane.github.config(), status: 'disconnected' });
    await assert.rejects(f.plane.webhook(bytes, { 'x-hub-signature-256': signatureHeader, 'x-github-delivery': 'delivery-after-disconnect', 'x-github-event': 'push' }), error => error.status === 403);
  } finally { await f.close(); }
});

test('SSH reconciliation preserves unmanaged keys and removes only revoked managed keys', async () => {
  const directory = await mkdtemp(join(testRoot, 'drevanta-ssh-')), home = join(directory, 'home'); await mkdir(join(home, '.ssh'), { recursive: true });
  const keyData = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), Buffer.alloc(32, 1)]), publicKey = 'ssh-ed25519 ' + keyData.toString('base64');
  const f = await fixture({ sshHome: home, sshAccount: 'fixture', driver: new HostDriver({ sshHome: home, sshAccount: 'fixture' }) });
  try {
    await writeFile(join(home, '.ssh', 'authorized_keys'), 'unmanaged-key-entry\n');
    const created = await f.client.request('POST', '/ssh-keys', { name: 'Agent', publicKey }); await f.plane.runNext();
    assert.equal(f.plane.store.get('operation', created.operation.id).state, 'succeeded');
    let file = await readFile(join(home, '.ssh', 'authorized_keys'), 'utf8'); assert.ok(file.includes('unmanaged-key-entry')); assert.ok(file.includes(publicKey));
    await f.client.request('DELETE', '/ssh-keys/' + created.key.id); await f.plane.runNext(); file = await readFile(join(home, '.ssh', 'authorized_keys'), 'utf8'); assert.ok(file.includes('unmanaged-key-entry')); assert.equal(file.includes(publicKey), false);
    assert.throws(() => sshPublicKey('command="root-shell" ' + publicKey));
  } finally { await f.close(); await rm(directory, { recursive: true, force: true }); }
});

test('large backup stdout is streamed completely rather than truncated into a false recovery point', async () => {
  const directory = await mkdtemp(join(testRoot, 'drevanta-stream-')); try {
    const path = join(directory, 'dump.sql'); await execute(process.execPath, ['-e', 'process.stdout.write("x".repeat(3*1024*1024))'], { stdoutFile: path }); assert.equal((await readFile(path)).length, 3 * 1024 * 1024);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('a command that ignores SIGTERM is force-killed shortly after the timeout, so one hung exec cannot stall the job queue', async () => {
  const started = Date.now();
  await assert.rejects(execute(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); setInterval(() => {}, 1000); setTimeout(() => process.exit(0), 60000)'], { timeout: 400 }), error => error.status === 502);
  assert.ok(Date.now() - started < 8000, 'the SIGKILL grace follows the timeout instead of the 60s child lifetime');
});

test('AI provider keys remain protected and observe-only runs cannot receive deployment tools', async () => {
  let requestBody;
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/models')) return Response.json({ data: [{ id: 'fixture-model' }] });
    requestBody = JSON.parse(options.body); return Response.json({ choices: [{ message: { role: 'assistant', content: 'The job is blocked until the host adapter is enabled.' } }] });
  };
  const f = await fixture({ ai: new AIProviders({ fetchImpl }) }); try {
    const p = await project(f); await f.client.request('PUT', '/ai/providers/deepseek', { key: 'fixture-deepseek-key-123', model: 'fixture-model' });
    const metadata = await f.client.request('GET', '/ai/providers'); assert.equal(JSON.stringify(metadata).includes('fixture-deepseek-key'), false);
    await f.client.request('POST', '/ai/providers/deepseek', {});
    const outcome = await f.client.request('POST', '/ai/runs', { projectId: p.id, prompt: 'Investigate deployment status' }); assert.equal(outcome.state, 'queued'); await f.plane.runNext(); assert.equal(f.plane.store.get('operation', outcome.id).state, 'succeeded'); assert.equal(requestBody.tools.some(tool => tool.function.name === 'deploy_application'), false);
    assert.ok(f.plane.store.list('audit')?.length === 0); assert.ok(f.plane.store.audits().some(item => item.action === 'ai.run'));
  } finally { await f.close(); }
});

test('OpenAPI is available and MCP operations use the same scoped API with local-source boundaries', async () => {
  const f = await fixture(); try {
    const spec = await f.client.request('GET', '/openapi.json'); assert.equal(spec.openapi, '3.1.0'); assert.ok(spec.paths['/applications/{id}/deployments']);
    assert.ok(tools().some(tool => tool.name === 'upload_source')); const p = await project(f), app = await callTool(f.client, 'create_application', { projectId: p.id, name: 'MCP app' }, f.directory);
    assert.equal(app.observedState, 'draft'); await assert.rejects(callTool(f.client, 'upload_source', { applicationId: app.id, path: '..' }, f.directory));
  } finally { await f.close(); }
});
