import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { ControlPlane } from '../control-plane.mjs';
import { createControlServer } from '../http.mjs';

const origin = 'https://95.211.164.33', password = 'Platform-domain-password-123';
const receipt = hostname => ({ ok: true, tls: true, url: 'https://' + hostname, certificate: 'drevanta-console-' + hostname, expiresAt: '2027-03-09T00:01:49.000Z' });
async function fixture(options = {}) {
  await mkdir('var/tests', { recursive: true }); const directory = await mkdtemp('var/tests/platform-domain-');
  const plane = new ControlPlane({ directory, publicURL: origin, resolve4: async () => ['95.211.164.33'], resolve6: async () => [], configureConsole: receipt, ...options });
  await plane.initialize('owner', password);
  plane.store.put('installation', { id: 'server', serverIP: '95.211.164.33', publicURL: origin, preferredURL: origin, domain: null, completedAt: new Date().toISOString() });
  const server = createControlServer(plane, { publicURL: origin }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  async function request(path, { method = 'GET', input, cookie } = {}) {
    const response = await fetch(url + '/api/v1' + path, { method, headers: { Origin: origin, 'Idempotency-Key': 'platform-domain-test:' + crypto.randomUUID(), ...(cookie ? { Cookie: cookie } : {}), ...(input === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: input === undefined ? undefined : JSON.stringify(input) });
    return { response, body: await response.json().catch(() => ({})), cookie: response.headers.getSetCookie().find(value => value.startsWith('__Host-drevanta_session='))?.split(';')[0] };
  }
  const session = await request('/login', { method: 'POST', input: { username: 'owner', password } });
  const cookie = session.cookie;
  return { plane, request: (path, options2 = {}) => request(path, { ...options2, cookie }), close: async () => { await new Promise(resolve => server.close(resolve)); plane.close(); await rm(directory, { recursive: true, force: true }); } };
}
test('the platform address starts on the server IP and reports the installation state', async () => {
  const f = await fixture(); try {
    const state = (await f.request('/platform-domain')).body;
    assert.equal(state.mode, 'ip'); assert.equal(state.preferredURL, origin); assert.equal(state.publicURL, origin); assert.equal(state.serverIP, '95.211.164.33');
  } finally { await f.close(); }
});
test('connecting a platform domain provisions HTTPS, points the control plane at it and records the certificate', async () => {
  const f = await fixture(); try {
    const queued = await f.request('/platform-domain', { method: 'POST', input: { hostname: ' Panel.Example.com ' } });
    assert.equal(queued.response.status, 202); assert.equal(queued.body.operation.type, 'platform.domain'); assert.equal(queued.body.operation.input.hostname, 'panel.example.com');
    await f.plane.runNext();
    const operation = (await f.request('/operations/' + queued.body.operation.id)).body;
    assert.equal(operation.state, 'succeeded');
    const state = (await f.request('/platform-domain')).body;
    assert.equal(state.mode, 'domain'); assert.equal(state.preferredURL, 'https://panel.example.com'); assert.equal(state.domain, 'panel.example.com');
    assert.equal(state.certificate, 'drevanta-console-panel.example.com'); assert.equal(state.expiresAt, '2027-03-09T00:01:49.000Z');
    assert.equal(f.plane.options.publicURL, 'https://panel.example.com');
  } finally { await f.close(); }
});
test('DNS mismatches and application destinations fail without changing the address; revert returns to the IP', async () => {
  const f = await fixture({ resolve4: async () => ['203.0.113.9'] }); try {
    const queued = await f.request('/platform-domain', { method: 'POST', input: { hostname: 'panel.example.com' } });
    assert.equal(queued.response.status, 202);
    await f.plane.runNext();
    const operation = (await f.request('/operations/' + queued.body.operation.id)).body;
    assert.equal(operation.state, 'failed'); assert.match(operation.error, /A record/);
    assert.equal((await f.request('/platform-domain')).body.mode, 'ip');
  } finally { await f.close(); }
  const g = await fixture(); try {
    g.plane.store.put('domainAddress', { id: 'addr_conflict', name: 'panel.example.com', zoneId: 'z_conflict', destination: { kind: 'application', appId: 'app_conflict' } });
    const queued = await g.request('/platform-domain', { method: 'POST', input: { hostname: 'panel.example.com' } });
    await g.plane.runNext();
    const operation = (await g.request('/operations/' + queued.body.operation.id)).body;
    assert.equal(operation.state, 'failed'); assert.match(operation.error, /Domains & DNS/);
    const invalid = await g.request('/platform-domain', { method: 'POST', input: { hostname: 'not a domain' } });
    assert.equal(invalid.response.status, 202);
    await g.plane.runNext();
    assert.equal((await g.request('/operations/' + invalid.body.operation.id)).body.state, 'failed');
    const reverted = await g.request('/platform-domain/revert', { method: 'POST', input: {} });
    assert.equal(reverted.response.status, 200); assert.equal(reverted.body.mode, 'ip'); assert.equal(reverted.body.reverted, true);
    assert.equal(g.plane.options.publicURL, origin);
  } finally { await g.close(); }
});
