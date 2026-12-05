import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ControlPlane } from '../control-plane.mjs';
import { createControlServer } from '../http.mjs';
import { DrevantaClient } from '../client.mjs';
import { createZip } from '../archive.mjs';
import { authenticate } from '../security.mjs';

const testRoot = join(process.cwd(), 'var', 'tests'); await mkdir(testRoot, { recursive: true });

async function fixture(options = {}) {
  const directory = await mkdtemp(join(testRoot, 'pipeline-'));
  const plane = new ControlPlane({ directory, publicURL: 'https://panel.example.com', ...options }); await plane.initialize('owner', 'Fixture-password-for-tests-123');
  const login = await plane.login('owner', 'Fixture-password-for-tests-123'), actor = authenticate(plane.store, login.token);
  const server = createControlServer(plane); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = 'http://127.0.0.1:' + server.address().port, client = new DrevantaClient({ url, token: login.token });
  return { directory, plane, actor, server, client, url, async close() { await new Promise(resolve => server.close(resolve)); plane.close(); await rm(directory, { recursive: true, force: true }); } };
}
const project = (f, name = 'School') => f.client.request('POST', '/projects', { name });
const application = (f, projectId, name = 'School API') => f.client.request('POST', '/applications', { projectId, name });
const zip = () => createZip([{ name: 'package.json', data: JSON.stringify({ name: 'fixture', scripts: { start: 'node server.js' } }) }, { name: 'server.js', data: 'console.log("fixture")' }]);

test('without an owned domain, applications reserve a real address under the built-in IP zone', async () => {
  const f = await fixture({ serverIP: '203.0.113.10' }); try {
    const p = await project(f), app = await application(f, p.id, 'Fitness Studio');
    const state = await f.client.request('GET', '/domains');
    assert.equal(state.domainZones.length, 1, 'the built-in zone exists without any owned domain');
    assert.equal(state.domainZones[0].name, '203-0-113-10.sslip.io');
    assert.equal(state.domainZones[0].builtin, true);
    assert.equal(state.domainZones[0].dnsMode, 'external');
    const address = state.domains.find(item => item.name === 'fitness-studio.203-0-113-10.sslip.io');
    assert.ok(address, 'the application default address rides on the built-in zone');
    assert.equal(address.destination.kind, 'none');
    assert.equal(address.automatic, true);
    const adopted = await f.client.request('PUT', '/domain-addresses/' + address.id, { destination: { kind: 'application', appId: app.id }, primary: true });
    assert.equal(adopted.status ?? 202, 202, 'the reserved default address can be adopted and published');
    const published = await f.client.request('GET', '/domains');
    const live = published.domains.find(item => item.name === address.name);
    assert.equal(live.destination.kind, 'application');
    assert.equal(live.destination.appId, app.id);
    assert.equal(live.automatic, false, 'adoption converts the draft into an ordinary address');
    const again = await f.client.request('GET', '/domains');
    assert.equal(again.domainZones.length, 1, 'repeated sync never duplicates the built-in zone');
  } finally { await f.close(); }
});

test('application snapshots capture, retain and restore workspace files with an audit trail', async () => {
  const f = await fixture(); try {
    const p = await project(f), app = await application(f, p.id);
    await f.client.request('PUT', `/applications/${app.id}/files`, { path: 'notes.txt', content: 'original text' });
    const created = await f.client.request('POST', '/snapshots', { applicationId: app.id });
    assert.equal(created.sha256.length, 64);
    await f.client.request('PUT', `/applications/${app.id}/files`, { path: 'notes.txt', content: 'changed text' });
    await f.client.request('PUT', `/applications/${app.id}/files`, { path: 'extra.txt', content: 'to be removed by restore' });
    const listed = await f.client.request('GET', '/snapshots?applicationId=' + app.id);
    assert.equal(listed.snapshots.length, 1);
    const restored = await f.client.request('POST', `/snapshots/${created.id}/restore`, {});
    assert.equal(restored.restored, created.id);
    assert.ok(restored.safetySnapshot, 'a safety snapshot of the changed state is kept');
    const file = await f.client.request('GET', `/applications/${app.id}/files?path=notes.txt`);
    assert.equal(file.content, 'original text', 'restore returned the snapshot content');
    await assert.rejects(f.client.request('GET', `/applications/${app.id}/files?path=extra.txt`), error => error.status === 404, 'restore removes files added after the snapshot');
    for (let index = 0; index < 6; index++) await f.client.request('POST', '/snapshots', { applicationId: app.id });
    const after = await f.client.request('GET', '/snapshots?applicationId=' + app.id);
    assert.equal(after.snapshots.length, 5, 'retention keeps the newest five');
    assert.equal(after.retain, 5);
    const audits = f.plane.store.audits().map(item => item.action);
    assert.ok(audits.includes('application.snapshot.restore'));
  } finally { await f.close(); }
});

test('cron jobs run inside the application container, keep run history and pause when the application is deleted', async () => {
  const f = await fixture({ driver: {
    async deploy() { return { container: 'fixture-container', privatePort: 23456, image: 'drevanta/app-x:tag-1', serving: 'private_only', healthVerifiedAt: new Date().toISOString() }; },
    async execInContainer(context) {
      if (context.command.includes('boom')) return { exitCode: 2, output: 'fixture boom output' };
      return { exitCode: 0, output: 'fixture scheduled output' };
    },
    async destroy() { return { containers: [], images: [] }; },
  } }); try {
    const p = await project(f), app = await application(f, p.id), source = await f.client.request('POST', `/applications/${app.id}/sources`, zip());
    const deploy = await f.client.request('POST', `/applications/${app.id}/deployments`, { expectedRevision: app.configRevision, sourceId: source.id });
    await f.plane.runNext(); assert.equal(f.plane.store.get('operation', deploy.id).state, 'succeeded');
    const created = await f.client.request('POST', '/cron-jobs', { name: 'Nightly cleanup', applicationId: app.id, command: 'node scripts/cleanup.js', schedule: '*/5 * * * *', enabled: true });
    assert.equal(created.label, 'Custom schedule');
    assert.ok(/^\d{4}-\d{2}-\d{2}T/.test(created.nextRunAt), 'enabled jobs expose their computed next run');
    const manual = await f.client.request('POST', `/cron-jobs/${created.id}/run`, {});
    await f.plane.runNext(); assert.equal(f.plane.store.get('operation', manual.id).state, 'succeeded');
    assert.equal(f.plane.store.get('operation', manual.id).result.output, 'fixture scheduled output');
    const after = (await f.client.request('GET', '/cron-jobs')).find(item => item.id === created.id);
    assert.equal(after.lastState, 'succeeded');
    assert.equal(after.app, app.name, 'the application relationship is exposed');
    assert.ok(after.nextRunAt, 'the next run was scheduled');
    assert.ok((await f.client.request('GET', `/cron-jobs/${created.id}/runs`)).length >= 1, 'run history is kept');
    f.plane.store.put('cronJob', { ...f.plane.store.get('cronJob', created.id), nextRunAt: new Date(Date.now() - 60000).toISOString() });
    assert.equal(f.plane.cron.tick(), 1, 'the tick queued exactly one due job');
    await f.plane.runNext();
    const systemRun = f.plane.store.list('operation').filter(item => item.type === 'cron.run' && item.actorId === 'system').at(-1);
    assert.equal(systemRun.state, 'succeeded', 'system-initiated runs execute without a credential');
    await f.client.request('PATCH', `/cron-jobs/${created.id}`, { command: 'boom command' });
    const failed = await f.client.request('POST', `/cron-jobs/${created.id}/run`, {});
    await f.plane.runNext(); assert.equal(f.plane.store.get('operation', failed.id).state, 'failed');
    assert.equal((await f.client.request('GET', '/cron-jobs')).find(item => item.id === created.id).lastState, 'failed');
    await f.client.request('DELETE', `/applications/${app.id}?confirm=${encodeURIComponent(app.name)}`);
    const paused = (await f.client.request('GET', '/cron-jobs')).find(item => item.id === created.id);
    assert.equal(paused.enabled, false);
    assert.equal(paused.app, null);
  } finally { await f.close(); }
});

test('mail records apply MX, SPF and DMARC to managed zones and return DKIM instructions for every zone', async () => {
  const f = await fixture({ serverIP: '203.0.113.10' }); try {
    const p = await project(f); await application(f, p.id);
    const zone = await f.client.request('POST', '/domains', { name: 'example.com', dnsMode: 'managed' });
    const mailZones = await f.client.request('GET', '/mail');
    const overview = mailZones.zones.find(item => item.id === zone.zone.id);
    assert.deepEqual(overview.mail, { mx: false, spf: false, dmarc: false, dkim: false });
    const outcome = await f.client.request('POST', `/mail/${zone.zone.id}`, {});
    assert.equal(outcome.applied.length >= 3, true, 'MX, SPF and DMARC records were applied');
    assert.ok(outcome.applied.some(record => record.type === 'MX' && record.value === 'mail.example.com'));
    assert.ok(outcome.applied.some(record => record.type === 'TXT' && record.value.startsWith('v=spf1')));
    assert.ok(outcome.applied.some(record => record.type === 'TXT' && record.value.startsWith('v=DMARC1')));
    assert.match(outcome.instructions.dkimRecord.value, /^v=DKIM1; k=rsa; p=/);
    assert.ok(outcome.instructions.dkimRecord.value.length > 250, 'the DKIM public key is complete');
    const second = await f.client.request('POST', `/mail/${zone.zone.id}`, {});
    assert.equal(second.applied.length, 0, 'applying twice is idempotent');
    assert.equal(second.instructions.dkimRecord.value, outcome.instructions.dkimRecord.value, 'the DKIM key is stable');
    f.plane.store.db.exec('PRAGMA wal_checkpoint(FULL)');
    const bytes = await readFile(join(f.directory, 'control.sqlite'));
    assert.equal(bytes.includes(Buffer.from('BEGIN PRIVATE KEY')), false, 'the DKIM private key is stored encrypted, not in plaintext');
    const state = await f.client.request('GET', '/domains');
    const summary = (await f.client.request('GET', '/mail')).zones.find(item => item.id === zone.zone.id);
    assert.deepEqual({ mx: summary.mail.mx, spf: summary.mail.spf, dmarc: summary.mail.dmarc, dkim: summary.mail.dkim }, { mx: true, spf: true, dmarc: true, dkim: true });
    assert.ok(state.dns.some(record => record.name === '_dmarc'), 'records are visible in the DNS state');
  } finally { await f.close(); }
});
