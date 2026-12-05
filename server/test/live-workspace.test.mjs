import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ControlPlane } from '../control-plane.mjs';
import { HostDriver } from '../host-driver.mjs';
import { authenticate } from '../security.mjs';
import { createZip } from '../archive.mjs';

test('owner overview supplies measured facts without demo history; scoped agents cannot read host settings', async () => {
  await mkdir('var/tests', { recursive: true }); const directory = await mkdtemp('var/tests/overview-'), plane = new ControlPlane({ directory });
  try {
    await plane.initialize('owner', 'Overview-test-password-123'); const login = await plane.login('owner', 'Overview-test-password-123'), actor = authenticate(plane.store, login.token), first = (await plane.handle(actor, 'GET', '/overview')).body;
    assert.equal(first.server.cpuPercent, null); assert.ok(first.server.cpuCount > 0); assert.ok(first.server.memory.totalBytes > 0); assert.equal(first.historyAvailable, false); assert.equal(first.workspaceRoot, join(plane.store.directory, 'projects')); assert.equal(JSON.stringify(first).includes('Overview-test-password'), false);
    const second = (await plane.handle(actor, 'GET', '/overview')).body; assert.ok(second.server.cpuPercent === null || second.server.cpuPercent >= 0 && second.server.cpuPercent <= 100);
    await assert.rejects(plane.handle({ owner: false, scopes: ['apps:read'], projectIds: [] }, 'GET', '/overview'), error => error.status === 403);
  } finally { plane.close(); await rm(directory, { recursive: true, force: true }); }
});

test('native runtime selections reach the build recipe and container memory and restart flags', async () => {
  await mkdir('var/tests', { recursive: true }); const directory = await mkdtemp('var/tests/runtime-selections-'), root = join(directory, 'source'); await mkdir(root);
  await writeFile(join(root, 'package.json'), JSON.stringify({ scripts: { build: 'node build.mjs' } }));
  const calls = [], originalFetch = globalThis.fetch; let recipe;
  const driver = new HostDriver({ enabled: true, execute: async (command, args) => { calls.push(args); if (args[0] === 'build') recipe = await readFile(args[args.indexOf('--file') + 1], 'utf8'); if (args[0] === 'port') return '127.0.0.1:48321'; return ''; } });
  globalThis.fetch = async () => new Response('ready');
  try {
    const app = { id: 'application_runtime', projectId: 'project_test', configRevision: 1, framework: 'node', nodeVersion: '22', startCommand: 'node server.mjs', port: 3000, memoryMB: 256, restartOnFailure: false }, context = { app, source: { sha256: 'a'.repeat(64) }, root, store: { directory }, job: { id: 'operation_runtime' }, signal: new AbortController().signal, log() {}, environment: {} };
    const release = await driver.deploy(context); assert.equal(release.serving, 'private_only'); assert.match(recipe, /FROM node:22-bookworm-slim/); assert.match(recipe, /npm run build/); const run = calls.find(args => args[0] === 'run'); assert.equal(run[run.indexOf('--memory') + 1], '256m'); assert.equal(run[run.indexOf('--restart') + 1], 'no');
    await assert.rejects(driver.deploy({ ...context, app: { ...app, buildMode: 'dockerfile' } }), /does not contain a Dockerfile/);
  } finally { globalThis.fetch = originalFetch; await rm(directory, { recursive: true, force: true }); }
});

test('File Manager ZIPs persist independently of the browser and extraction enforces project authority', async () => {
  await mkdir('var/tests', { recursive: true }); const directory = await mkdtemp('var/tests/saved-archives-'), plane = new ControlPlane({ directory });
  try {
    await plane.initialize('owner', 'Saved-archive-test-password-123'); const login = await plane.login('owner', 'Saved-archive-test-password-123'), actor = authenticate(plane.store, login.token);
    const request = async (method, path, input = {}, context = {}) => (await plane.handle(actor, method, path, input, { idempotencyKey: 'archive-test:' + crypto.randomUUID(), ...context })).body;
    const project = await request('POST', '/projects', { name: 'School' }), another = await request('POST', '/projects', { name: 'Separate project' });
    const bytes = createZip([{ name: 'package.json', data: Buffer.from('{"name":"school","scripts":{"start":"node server.js"}}') }, { name: 'server.js', data: Buffer.from('console.log("school")') }]);
    const saved = await request('POST', '/file-archives', {}, { raw: bytes, filename: 'school.zip', query: new URLSearchParams({ projectId: project.id }) }); assert.equal(saved.fileCount, 2); assert.equal(saved.projects[0].root, '.'); assert.equal(saved.file, undefined); assert.equal(saved.files, undefined);
    const list = await request('GET', '/file-archives'); assert.equal(list.length, 1); const app = await request('POST', '/applications', { name: 'School API', projectId: project.id });
    await request('POST', `/applications/${app.id}/files/archive`, {}, { query: new URLSearchParams({ artifact: saved.id, path: 'project' }) }); assert.equal(await readFile(join(plane.workspace(app.id), 'project/server.js'), 'utf8'), 'console.log("school")');
    const other = await request('POST', '/applications', { name: 'Another API', projectId: another.id }); await assert.rejects(request('POST', `/applications/${other.id}/files/archive`, {}, { query: new URLSearchParams({ artifact: saved.id, path: 'project' }) }), error => error.status === 403);
    const record = plane.store.get('fileArchive', saved.id); await writeFile(record.file, 'changed'); await assert.rejects(request('POST', `/applications/${app.id}/files/archive`, {}, { query: new URLSearchParams({ artifact: saved.id, path: 'tampered' }) }), /integrity check/);
  } finally { plane.close(); await rm(directory, { recursive: true, force: true }); }
});
