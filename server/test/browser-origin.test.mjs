import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { ControlPlane } from '../control-plane.mjs';
import { createControlServer } from '../http.mjs';

const origin = 'https://95.211.164.33', password = 'Browser-origin-password-123';
async function fixture() {
  await mkdir('var/tests', { recursive: true }); const directory = await mkdtemp('var/tests/browser-origin-');
  const plane = new ControlPlane({ directory, publicURL: origin });
  await plane.initialize('owner', password);
  plane.store.put('installation', { id: 'server', serverIP: '95.211.164.33', publicURL: origin, preferredURL: origin, domain: null, completedAt: new Date().toISOString() });
  const server = createControlServer(plane, { publicURL: origin }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const probe = (path, Origin, Host, method = 'GET') => new Promise((resolve, reject) => {
    const request = httpRequest({ host: '127.0.0.1', port, path, method, headers: { Origin, Host, 'Idempotency-Key': 'origin-test:' + crypto.randomUUID() } }, response => {
      let text = ''; response.on('data', chunk => text += chunk); response.on('end', () => resolve({ status: response.statusCode, body: text }));
    }); request.on('error', reject); request.end();
  });
  return { plane, probe, close: async () => { await new Promise(resolve => server.close(resolve)); plane.close(); await rm(directory, { recursive: true, force: true }); } };
}
test('the configured IP origin, localhost and the console hostname are allowed; foreign origins are not', async () => {
  const f = await fixture(); try {
    assert.equal((await f.probe('/api/v1/session', origin, '95.211.164.33')).status, 401);
    assert.equal((await f.probe('/api/v1/session', 'http://localhost:3000', 'anything.example')).status, 401);
    /* A console hostname the nginx routes serve: same-origin check passes even
       though the control plane has no record of the domain yet. */
    assert.equal((await f.probe('/api/v1/session', 'https://panel.example.com', 'panel.example.com')).status, 401);
    const denied = await f.probe('/api/v1/session', 'https://evil.example.com', 'panel.example.com');
    assert.equal(denied.status, 403); assert.match(denied.body, /origin_denied/);
    /* Cross-site pattern: foreign Origin aimed at the console host. */
    assert.equal((await f.probe('/api/v1/session', 'https://panel.example.com', '95.211.164.33')).status, 403);
  } finally { await f.close(); }
});
test('the platform address moves the allowlist dynamically and recorded domains stay allowed after a revert', async () => {
  const f = await fixture(); try {
    f.plane.options.publicURL = 'https://moved.example.org';
    assert.equal((await f.probe('/api/v1/session', 'https://moved.example.org', '95.211.164.33')).status, 401);
    assert.equal((await f.probe('/api/v1/session', origin, '95.211.164.33')).status, 401);
    f.plane.options.publicURL = origin;
    f.plane.store.put('installation', { id: 'server', serverIP: '95.211.164.33', publicURL: origin, preferredURL: origin, domain: 'legacy.example.net', completedAt: new Date().toISOString() });
    assert.equal((await f.probe('/api/v1/session', 'https://legacy.example.net', 'any-host.example')).status, 401);
  } finally { await f.close(); }
});
test('cookie sign-in accepts the console hostname origin and rejects foreign ones', async () => {
  const f = await fixture(); try {
    const accepted = await f.probe('/api/v1/login', 'https://panel.example.com', 'panel.example.com', 'POST');
    assert.notEqual(accepted.status, 403); assert.notEqual(accepted.body, 'origin_denied');
    const foreign = await f.probe('/api/v1/login', 'https://evil.example.com', 'panel.example.com', 'POST');
    assert.equal(foreign.status, 403);
  } finally { await f.close(); }
});
