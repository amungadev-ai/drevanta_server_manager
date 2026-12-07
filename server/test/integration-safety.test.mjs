import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { EventEmitter } from 'node:events';
import { Store } from '../store.mjs';
import { HostDriver, execute } from '../host-driver.mjs';
import { ControlPlane } from '../control-plane.mjs';
import { createControlServer } from '../http.mjs';
import { AIProviders } from '../ai.mjs';
import { authenticate, digest } from '../security.mjs';
import { createZip } from '../archive.mjs';

await mkdir('var/tests', { recursive: true });
async function fixture(options = {}) {
  const directory = await mkdtemp('var/tests/safety-'), plane = new ControlPlane({ directory, ...options });
  await plane.initialize('owner', 'Integration-safety-fixture-123'); const login = await plane.login('owner', 'Integration-safety-fixture-123'); const actor = authenticate(plane.store, login.token); let sequence = 0;
  return { directory, plane, actor, request: async (method, path, input = {}, context = {}) => (await plane.handle(actor, method, path, input, { idempotencyKey: 'safety-key-' + ++sequence, ...context })).body, async close() { plane.close(); await rm(directory, { recursive: true, force: true }); } };
}

test('database imports inspect actual target objects before creating an import account', async () => {
  const directory = await mkdtemp('var/tests/import-'), store = new Store(directory), statements = [];
  try {
    await mkdir(join(directory, 'imports')); const bytes = Buffer.from('CREATE TABLE records(id INT);'); await writeFile(join(directory, 'imports', 'artifact.sql'), bytes);
    const driver = new HostDriver({ enabled: true, execute: async (_command, args, options) => { statements.push(String(options.input)); if (String(options.input).includes('information_schema.tables')) return '1'; throw Error('An import account must not be created without a checked backup.'); } });
    await assert.rejects(driver.import({ database: { id: 'target', engine: 'mysql', database: 'school' }, store, job: { id: 'job', input: { artifactId: 'artifact', sha256: digest(bytes), overwriteAuthorized: false } }, log() {} }), error => error.status === 409);
    assert.equal(statements.length, 1); assert.ok(statements[0].includes("table_schema='school'"));
  } finally { store.close(); await rm(directory, { recursive: true, force: true }); }
});

test('immutable uploads and SQL retries return their original records without duplicate artifacts', async () => {
  const f = await fixture({ driver: { async database() { return {}; }, async import() { return {}; } } });
  try {
    const project = await f.request('POST', '/projects', { name: 'School' }), app = await f.request('POST', '/applications', { name: 'Backend', projectId: project.id });
    const context = { raw: createZip([{ name: 'index.js', data: 'application' }]), idempotencyKey: 'source-retry-key' };
    const first = await f.request('POST', `/applications/${app.id}/sources`, {}, context), second = await f.request('POST', `/applications/${app.id}/sources`, {}, context); assert.equal(second.id, first.id); assert.equal(f.plane.store.list('source').length, 1);
    const creation = await f.request('POST', '/databases', { engine: 'mysql', database: 'school', projectId: project.id }); await f.plane.runNext();
    const importContext = { raw: Buffer.from('CREATE TABLE pupils(id INT);'), idempotencyKey: 'database-retry-key' };
    const job = await f.request('POST', `/databases/${creation.database.id}/imports`, {}, importContext); await f.plane.runNext();
    const repeated = await f.request('POST', `/databases/${creation.database.id}/imports`, {}, importContext); assert.equal(repeated.id, job.id); assert.equal((await readdir(join(f.directory, 'imports'))).length, 1);
    await assert.rejects(f.request('POST', `/databases/${creation.database.id}/imports`, {}, { ...importContext, raw: Buffer.from('DROP TABLE pupils;') }), error => error.code === 'idempotency_conflict');
    assert.throws(() => createZip([{ name: 'private.pem', data: '-----BEGIN PRIVATE KEY-----\nnot-a-real-key' }]));
  } finally { await f.close(); }
});

test('revoking AI authority during a provider request prevents all returned tool execution', async () => {
  let f;
  const ai = new AIProviders({ fetchImpl: async () => { f.plane.store.put('credential', { ...f.actor, revokedAt: new Date().toISOString() }); return Response.json({ choices: [{ message: { tool_calls: [{ id: 'tool-1', type: 'function', function: { name: 'list_applications', arguments: '{}' } }] } }] }); } });
  f = await fixture({ ai });
  try {
    const project = await f.request('POST', '/projects', { name: 'School' }); await f.request('PUT', '/ai/providers/deepseek', { key: 'fixture-provider-key-12345', model: 'fixture-model' });
    const job = await f.request('POST', '/ai/runs', { projectId: project.id, prompt: 'Review current deployments' }); assert.equal(job.state, 'queued'); assert.equal(JSON.stringify(f.plane.store.list('operation')).includes('Review current deployments'), false);
    await f.plane.runNext(); assert.equal(f.plane.store.get('operation', job.id).state, 'failed'); assert.deepEqual(f.plane.store.list('aiRun')[0].toolResults, []);
    assert.throws(() => f.plane.store.reveal(job.input.promptRef));
  } finally { await f.close(); }
});

test('an invalid proxy receipt after submission is uncertain and must retain the candidate', async () => {
  const socket = new EventEmitter(); socket.end = () => {}; socket.destroy = error => socket.emit('error', error); socket.write = () => queueMicrotask(() => socket.emit('data', Buffer.from('not-json\n')));
  const driver = new HostDriver({ proxySocket: 'fixture.sock', createConnection: () => { queueMicrotask(() => socket.emit('connect')); return socket; } });
  await assert.rejects(driver.publish({ id: 'application_fixture', hostname: 'school.example.com' }, 32100, new AbortController().signal), error => error.partial === true);
});

test('external client credentials are cleaned after failed verified-TLS connection tests', async () => {
  const directory = await mkdtemp('var/tests/external-'), store = new Store(directory); let config;
  try {
    const driver = new HostDriver({ enabled: true, trustedDatabaseHosts: ['127.0.0.1'], execute: async (_command, args) => { const path = args[0].split('=').slice(1).join('='); config = await import('node:fs/promises').then(fs => fs.readFile(path, 'utf8')); throw Error('Connection failed'); } });
    await assert.rejects(driver.test({ database: { external: true, engine: 'mysql', host: '127.0.0.1', port: 3306, database: 'school', username: 'fixture', passwordRef: store.secret('fixture-password') }, store, job: { id: 'job' }, log() {} }));
    assert.ok(config.includes('ssl-mode=VERIFY_IDENTITY')); assert.deepEqual(await readdir(join(directory, 'connection-tests', 'job')), []);
  } finally { store.close(); await rm(directory, { recursive: true, force: true }); }
});

test('host command failures keep their typed error instead of reporting false success', async () => {
  await assert.rejects(execute(process.execPath, ['-e', 'process.exit(7)']), error => error.code === 'host_operation_failed');
});

test('the generated Node build workspace is explicitly writable by its non-root build user', async () => {
  const directory = await mkdtemp('var/tests/build-'), store = new Store(directory);
  try {
    const root = join(directory, 'source'); await mkdir(root); await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { start: 'node index.js' } })); let recipe;
    const driver = new HostDriver({ enabled: true, execute: async (_command, args) => { if (args[0] === 'build') { recipe = await import('node:fs/promises').then(fs => fs.readFile(args[args.indexOf('--file') + 1], 'utf8')); throw Error('Stopped after recipe validation'); } return ''; } });
    await assert.rejects(driver.deploy({ app: { id: 'application_fixture', framework: 'node', startCommand: 'npm start', port: 3000, configRevision: 1 }, source: { sha256: 'a'.repeat(64) }, store, root, job: { id: 'job_fixture' }, signal: new AbortController().signal, environment: {}, log() {} }), /Stopped after recipe validation/);
    assert.ok(recipe.indexOf('RUN chown node:node /app') < recipe.indexOf('USER node')); assert.ok(recipe.includes('--mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 npm install'));
  } finally { store.close(); await rm(directory, { recursive: true, force: true }); }
});

test('media rotation keeps the old release usable until explicit credential revocation', async () => {
  const f = await fixture({ publicURL: 'https://panel.example.com' });
  try {
    const project = await f.request('POST', '/projects', { name: 'School' }), app = await f.request('POST', '/applications', { projectId: project.id, name: 'Backend' }), bucket = await f.request('POST', '/storage', { projectId: project.id, name: 'Photos' });
    const input = { kind: 'bucket', resourceId: bucket.id, variable: 'MEDIA' }, original = await f.request('POST', `/applications/${app.id}/bindings`, input), rotated = await f.request('POST', `/applications/${app.id}/bindings`, { ...input, rotate: true });
    assert.notEqual(original.bindings[0].credentialId, rotated.bindings[0].credentialId); assert.equal(f.plane.store.get('mediaCredential', original.bindings[0].credentialId).revokedAt, null);
    await f.request('DELETE', `/storage/${bucket.id}/credentials/${original.bindings[0].credentialId}`); assert.ok(f.plane.store.get('mediaCredential', original.bindings[0].credentialId).revokedAt); assert.equal(f.plane.store.get('mediaCredential', rotated.bindings[0].credentialId).revokedAt, null);
    assert.equal(f.plane.environment(rotated).MEDIA_TOKEN, undefined); assert.ok(f.plane.environment(rotated).MEDIA.startsWith('dv_media_'));
  } finally { await f.close(); }
});

test('a loopback browser tunnel remains available when an optional public console hostname is configured', async () => {
  const f = await fixture(), server = createControlServer(f.plane, { publicURL: 'https://panel.example.com' }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/v1/status`, origin = 'http://127.0.0.1:8787';
    const response = await fetch(url, { headers: { Origin: origin } }); assert.equal(response.status, 200); assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal((await fetch(url, { headers: { Origin: 'https://unapproved.example.com' } })).status, 403);
  } finally { await new Promise(resolve => server.close(resolve)); await f.close(); }
});
