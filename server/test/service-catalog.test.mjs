import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { ControlPlane } from '../control-plane.mjs';
import { authenticate } from '../security.mjs';

await mkdir('var/tests', { recursive: true });
async function fixture() {
  const directory = await mkdtemp('var/tests/catalog-');
  const driverCalls = [];
  let lifecycleState = 'stopped';
  const driver = {
    enabled: true,
    async installService(context) { driverCalls.push(['install', context.entry.id]); return { container: 'drevanta-' + context.entry.id, port: 45002 }; },
    async serviceLifecycle(context) { lifecycleState = context.job.type === 'service.stop' ? 'stopped' : 'running'; return { state: lifecycleState }; },
    async serviceUninstall(context) { driverCalls.push(['uninstall', context.service.catalogId]); return { removed: true }; },
    async servicePublish(context) { driverCalls.push(['publish', context.hostname || context.service.hostname]); return { url: 'https://' + (context.hostname || context.service.hostname) }; },
    async serviceUnpublish() { driverCalls.push(['unpublish']); return { removed: true }; },
  };
  const plane = new ControlPlane({ directory, publicURL: 'https://panel.example.com', serverIP: '95.211.164.33', driver });
  await plane.initialize('owner', 'Catalog-fixture-password-123');
  const { token } = await plane.login('owner', 'Catalog-fixture-password-123'), actor = authenticate(plane.store, token);
  let serial = 0;
  const request = async (method, path, input = {}, extra = {}) => (await plane.handle(actor, method, path, input, { idempotencyKey: 'catalog-test:' + ++serial, ...extra })).body;
  const runAll = async () => { while (await plane.runNext()); };
  return { plane, actor, request, driverCalls, runAll, async close() { plane.close(); await rm(directory, { recursive: true, force: true }); } };
}

test('the catalogue offers n8n, Redis and Uptime Kuma and never duplicates databases or storage', async () => {
  const f = await fixture(); try {
    const listing = await f.request('GET', '/services');
    assert.deepEqual(listing.catalog.map(entry => entry.id), ['redis', 'n8n', 'uptime-kuma']);
    assert.equal(JSON.stringify(listing).match(/mysql|postgres|phpmyadmin|pgadmin|minio/gi), null);
    assert.equal(listing.installed.length, 0);
    for (const entry of listing.catalog) assert.equal(JSON.stringify(entry).includes(entry.image === undefined ? 'x' : 'image'), false, 'image paths stay on the host');
  } finally { await f.close(); }
});

test('services install once, report credentials, stop/start, publish a hostname and uninstall', async () => {
  const f = await fixture(); try {
    const outcome = await f.request('POST', '/services/redis');
    assert.equal(outcome.operation.type, 'service.install');
    assert.equal(JSON.stringify(outcome).includes('credentialRef'), false);
    await assert.rejects(f.request('POST', '/services/redis'), /already installed/);
    await assert.rejects(f.request('POST', '/services/not-a-service'), /catalogue/);
    await f.runAll();
    let service = (await f.request('GET', '/services')).installed[0];
    assert.equal(service.state, 'ready'); assert.equal(service.container, 'drevanta-redis'); assert.equal(service.port, 45002); assert.equal(service.hasCredential, true);
    const credential = await f.request('POST', `/services/${service.id}/credentials`);
    assert.ok(credential.credential.length >= 20); assert.ok(credential.connection.includes('drevanta-redis'));
    await f.request('POST', `/services/${service.id}/stop`);
    await f.runAll();
    assert.equal((await f.request('GET', '/services')).installed[0].state, 'stopped');
    await f.request('POST', `/services/${service.id}/start`);
    await f.runAll();
    assert.equal((await f.request('GET', '/services')).installed[0].state, 'ready');
    await assert.rejects(f.request('PUT', `/services/${service.id}/publish`, { hostname: 'not_valid' }), /valid hostname/);
    const published = await f.request('PUT', `/services/${service.id}/publish`, { hostname: 'cache.example.com' });
    assert.equal(published.type, 'service.publish');
    await f.runAll();
    service = (await f.request('GET', '/services')).installed[0];
    assert.equal(service.hostname, 'cache.example.com'); assert.equal(service.url, 'https://cache.example.com'); assert.equal(service.ssl, true);
    await f.request('PUT', `/services/${service.id}/publish`, { hostname: '' });
    await f.runAll();
    service = (await f.request('GET', '/services')).installed[0];
    assert.equal(service.hostname, null); assert.equal(service.url, null);
    assert.ok(f.driverCalls.some(([kind]) => kind === 'unpublish'));
    await assert.rejects(f.request('DELETE', '/services/' + service.id), /confirm/);
    await f.request('DELETE', '/services/' + service.id, {}, { query: new URLSearchParams({ confirm: 'Redis' }) });
    await f.runAll();
    assert.equal((await f.request('GET', '/services')).installed.length, 0);
    assert.ok(f.driverCalls.some(([kind, value]) => kind === 'uninstall' && value === 'redis'));
  } finally { await f.close(); }
});

test('failed service operations mark the record failed without leaking secrets', async () => {
  const directory = await mkdtemp('var/tests/catalog-fail-');
  const plane = new ControlPlane({ directory, publicURL: 'https://panel.example.com', serverIP: '95.211.164.33', driver: { enabled: true, async installService() { throw Error('pull failed for n8n image'); } } });
  try {
    await plane.initialize('owner', 'Catalog-fail-password-123');
    const { token } = await plane.login('owner', 'Catalog-fail-password-123'), actor = authenticate(plane.store, token);
    let serial = 0;
    const request = async (method, path, input = {}) => (await plane.handle(actor, method, path, input, { idempotencyKey: 'catalog-fail:' + ++serial })).body;
    const runAll = async () => { while (await plane.runNext()); };
    await request('POST', '/services/n8n');
    await runAll();
    const installed = (await request('GET', '/services')).installed;
    assert.equal(installed.length, 1);
    assert.equal(installed[0].state, 'failed');
    assert.ok(installed[0].lastError.includes('pull failed'));
    assert.equal(JSON.stringify(installed).includes('credentialRef'), false);
  } finally { plane.close(); await rm(directory, { recursive: true, force: true }); }
});
