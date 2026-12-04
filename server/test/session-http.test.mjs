import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { ControlPlane } from '../control-plane.mjs';
import { createControlServer } from '../http.mjs';
import { HostDriver } from '../host-driver.mjs';
import { authenticate } from '../security.mjs';
import { newTotpSecret, totp, recoveryHash } from '../totp.mjs';

const origin = 'https://95.211.164.33', password = 'Session-fixture-password-123';
async function fixture() {
  await mkdir('var/tests', { recursive: true }); const directory = await mkdtemp('var/tests/cookie-');
  const plane = new ControlPlane({ directory, publicURL: origin }); await plane.initialize('owner', password);
  plane.store.put('owner', { ...plane.store.get('owner', 'owner'), email: 'owner@example.com' });
  const server = createControlServer(plane, { publicURL: origin }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port;
  async function request(path, { method = 'GET', input, cookie, headers = {} } = {}) {
    const response = await fetch(url + '/api/v1' + path, { method, headers: { Origin: origin, 'Idempotency-Key': 'session-test:' + crypto.randomUUID(), ...(cookie ? { Cookie: cookie } : {}), ...(input ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: input ? JSON.stringify(input) : undefined });
    return { response, body: await response.json(), cookie: response.headers.getSetCookie().find(value => value.startsWith('__Host-drevanta_session='))?.split(';')[0] };
  }
  const login = input => request('/login', { method: 'POST', input: { username: 'owner', password, ...input } });
  return { plane, url, request, login, async close() { await new Promise(resolve => server.close(resolve)); plane.close(); await rm(directory, { recursive: true, force: true }); } };
}
test('administrator username or email starts a private, bounded browser session; a new request retains it', async () => {
  const f = await fixture(); try {
    for (const username of ['owner', ' OWNER ', ' OWNER@EXAMPLE.COM ']) {
      const result = await f.login({ username }); assert.equal(result.response.status, 200);
      const header = result.response.headers.getSetCookie()[0]; for (const flag of ['__Host-drevanta_session=', 'Secure', 'HttpOnly', 'SameSite=Strict', 'Path=/', 'Max-Age=28800']) assert.ok(header.includes(flag), flag);
      assert.ok(!header.includes('Domain=')); assert.equal((await f.request('/session', { cookie: result.cookie })).response.status, 200);
    }
    const wrong = await f.login({ password: 'incorrect' }); assert.equal(wrong.response.status, 401); assert.equal(wrong.cookie, undefined);
    assert.equal((await f.login({ username: 'missing' })).body.error.message, wrong.body.error.message);
  } finally { await f.close(); }
});
test('browser writes require the console origin; explicit bearer clients keep working', async () => {
  const f = await fixture(); try {
    const { cookie, body } = await f.login();
    for (const Origin of ['', 'null', 'https://unrelated.example.com']) assert.equal((await f.request('/projects', { method: 'POST', input: { name: 'Rejected' }, cookie, headers: { Origin } })).response.status, 403);
    assert.equal(f.plane.store.list('project').length, 0);
    assert.equal((await f.request('/projects', { method: 'POST', input: { name: 'Browser project' }, cookie })).response.status, 201);
    assert.equal((await f.request('/projects', { method: 'POST', input: { name: 'CLI project' }, headers: { Origin: '', Authorization: 'Bearer ' + body.token } })).response.status, 201);
    const noOrigin = await f.request('/login', { method: 'POST', input: { username: 'owner', password }, headers: { Origin: '' } }); assert.equal(noOrigin.response.status, 200); assert.equal(noOrigin.cookie, undefined);
    f.plane.store.put('installation', { id: 'server', preferredURL: 'https://panel.example.com' });
    const preferred = await f.request('/login', { method: 'POST', input: { username: 'owner', password }, headers: { Origin: 'https://panel.example.com' } }); assert.ok(preferred.cookie);
  } finally { await f.close(); }
});
test('MFA password challenge never issues a cookie; valid authenticator/recovery codes finish sign-in', async () => {
  const f = await fixture(); try {
    const secret = newTotpSecret(), recovery = 'saved-recovery-code';
    f.plane.store.put('owner', { ...f.plane.store.get('owner', 'owner'), mfaEnabled: true, mfaSecretRef: f.plane.store.secret(secret), mfaLastCounter: -1, mfaRecoveryHashes: [recoveryHash(recovery)] });
    const challenge = await f.login(); assert.equal(challenge.body.error.code, 'mfa_required'); assert.equal(challenge.cookie, undefined);
    const invalid = await f.login({ mfaCode: 'not-valid' }); assert.equal(invalid.body.error.code, 'mfa_invalid'); assert.equal(invalid.cookie, undefined);
    assert.ok((await f.login({ mfaCode: totp(secret) })).cookie);
    assert.ok((await f.login({ mfaCode: recovery })).cookie); assert.equal((await f.login({ mfaCode: recovery })).cookie, undefined);
  } finally { await f.close(); }
});
test('expired, revoked and agent credentials cannot act as browser sessions; logout revokes and clears', async () => {
  const f = await fixture(); try {
    const result = await f.login(), actor = authenticate(f.plane.store, result.body.token);
    f.plane.store.put('credential', { ...actor, expiresAt: '2000-01-01T00:00:00Z' }); assert.equal((await f.request('/session', { cookie: result.cookie })).response.status, 401);
    f.plane.store.put('credential', { ...actor, kind: 'agent', owner: false }); assert.equal((await f.request('/session', { cookie: result.cookie })).response.status, 401);
    f.plane.store.put('credential', actor); const logout = await f.request('/session', { method: 'DELETE', cookie: result.cookie }); assert.equal(logout.response.status, 200); assert.ok(logout.response.headers.getSetCookie()[0].includes('Max-Age=0'));
    assert.equal((await f.request('/session', { cookie: result.cookie })).response.status, 401);
  } finally { await f.close(); }
});

test('fresh database namespaces isolate new volumes while upgrades retain legacy volumes', async () => {
  const f = await fixture(); try {
    for (const namespace of ['', '0123456789abcdef']) {
      const calls = [], driver = new HostDriver({ enabled: true, volumeNamespace: namespace, execute: async (command, args) => { calls.push(args); if (args[0] === 'inspect') throw Object.assign(Error('not found'), { code: 'host_operation_failed' }); return ''; } });
      driver.admin = async () => ''; await driver.service('mysql', { store: f.plane.store, log() {} });
      const run = calls.find(args => args[0] === 'run'); assert.ok(run.includes('type=volume,src=drevanta-' + (namespace ? namespace + '-' : '') + 'mysql-data,dst=/var/lib/mysql'));
    }
    const invalid = new HostDriver({ enabled: true, volumeNamespace: '../escape' }); await assert.rejects(invalid.service('mysql', {}), /Invalid database volume namespace/);
  } finally { await f.close(); }
});
