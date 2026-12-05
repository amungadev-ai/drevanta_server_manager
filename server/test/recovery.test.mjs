import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { ControlPlane } from '../control-plane.mjs';
import { authenticate } from '../security.mjs';
import { createZip } from '../archive.mjs';

await mkdir('var/tests', { recursive: true });
async function fixture(options = {}) { const directory = await mkdtemp('var/tests/recovery-'); const plane = new ControlPlane({ directory, ...options }); await plane.initialize('owner', 'Recovery-fixture-password-123'); const token = await plane.login('owner', 'Recovery-fixture-password-123'); const actor = authenticate(plane.store, token.token); let seq = 0; const request = async (method, path, input = {}, context = {}) => (await plane.handle(actor, method, path, input, { idempotencyKey: 'recovery-key-' + ++seq, ...context })).body; return { directory, plane, actor, request, async close() { plane.close(); await rm(directory, { recursive: true, force: true }); } }; }

test('a worker restart marks interrupted jobs for recovery rather than silently replaying host changes', async () => {
  const f = await fixture(); try {
    f.plane.store.create('operation', { type: 'database.import', resourceId: 'database_fixture', projectId: 'project_fixture', state: 'running', logs: [] });
    f.plane.close(); const recovered = new ControlPlane({ directory: f.directory });
    try { assert.equal(recovered.store.list('operation')[0].state, 'recovery_required'); assert.equal(await recovered.runNext(), false); }
    finally { recovered.close(); }
  } finally { await f.close(); }
});

test('revoked temporary links fail; single-use grants are atomically consumed and expired grants fail', async () => {
  const f = await fixture({ driver: { async scan() { return { clean: true }; } } }); try {
    const p = await f.request('POST', '/projects', { name: 'School' }), bucket = await f.request('POST', '/storage', { name: 'IDs', projectId: p.id });
    const upload = await f.request('POST', `/storage/${bucket.id}/objects`, {}, { raw: Buffer.from('%PDF-1.7\nfixture'), contentType: 'application/pdf', filename: 'id.pdf' }); await f.plane.runNext();
    const first = await f.request('POST', `/storage/${bucket.id}/grants`, { objectId: upload.object.id, seconds: 30 });
    const token = first.accessPath.split('/').pop(); assert.ok(f.plane.accessGrant(token).file); assert.throws(() => f.plane.accessGrant(token), error => error.status === 403);
    const second = await f.request('POST', `/storage/${bucket.id}/grants`, { objectId: upload.object.id, seconds: 30, singleUse: false });
    await f.request('DELETE', `/storage/${bucket.id}/grants/${second.grant.id}`); assert.throws(() => f.plane.accessGrant(second.accessPath.split('/').pop()), error => error.status === 403);
    const third = await f.request('POST', `/storage/${bucket.id}/grants`, { objectId: upload.object.id, seconds: 30 }); const record = f.plane.store.get('grant', third.grant.id); f.plane.store.put('grant', { ...record, expiresAt: '2000-01-01T00:00:00Z' }); assert.throws(() => f.plane.accessGrant(third.accessPath.split('/').pop()));
  } finally { await f.close(); }
});

test('project archive extraction preserves existing folders and source snapshots survive project-file removal', async () => {
  const f = await fixture(); try {
    const p = await f.request('POST', '/projects', { name: 'School' }), app = await f.request('POST', '/applications', { name: 'Backend', projectId: p.id });
    const bytes = createZip([{ name: 'index.js', data: 'old-source' }]), context = { raw: bytes, query: new URLSearchParams({ path: 'project' }) };
    await f.request('POST', `/applications/${app.id}/files/archive`, {}, context);
    await assert.rejects(f.request('POST', `/applications/${app.id}/files/archive`, {}, context), error => error.status === 409);
    const source = await f.request('POST', `/applications/${app.id}/sources/folder`, { path: 'project' });
    await f.request('DELETE', `/applications/${app.id}/files`, {}, { query: new URLSearchParams({ path: 'project' }) });
    assert.equal(f.plane.store.get('source', source.id).files, 1);
    assert.equal((await f.request('GET', `/applications/${app.id}/files`, {}, { query: new URLSearchParams({ path: '.' }) })).entries.length, 0);
  } finally { await f.close(); }
});

test('configuration changes after queueing prevent a stale deployment before the host adapter is called', async () => {
  let calls = 0; const f = await fixture({ driver: { async deploy() { calls++; return {}; } } }); try {
    const p = await f.request('POST', '/projects', { name: 'School' }), app = await f.request('POST', '/applications', { name: 'Backend', projectId: p.id });
    const source = await f.request('POST', `/applications/${app.id}/sources`, {}, { raw: createZip([{ name: 'index.js', data: 'source' }]) });
    const job = await f.request('POST', `/applications/${app.id}/deployments`, { sourceId: source.id, expectedRevision: 1 });
    await f.request('PATCH', `/applications/${app.id}`, { expectedRevision: 1, name: 'Changed' }); await f.plane.runNext();
    assert.equal(calls, 0); assert.equal(f.plane.store.get('operation', job.id).state, 'failed');
  } finally { await f.close(); }
});
