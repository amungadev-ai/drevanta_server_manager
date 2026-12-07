import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, readFile, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { generateKeyPairSync } from 'node:crypto';
import { ControlPlane } from '../control-plane.mjs';
import { createControlServer } from '../http.mjs';
import { authenticate } from '../security.mjs';
import { HostDriver } from '../host-driver.mjs';
import { permission } from '../databases.mjs';
import { zoneFile } from '../dns-host.mjs';
import { databaseTool, databaseDelete } from '../database-host.mjs';
import { join } from 'node:path';

await mkdir('var/tests', { recursive: true });
async function fixture(options = {}) {
  const directory = await mkdtemp('var/tests/services-'), plane = new ControlPlane({ directory, publicURL: 'https://panel.example.com', serverIP: '95.211.164.33', ...options });
  await plane.initialize('owner', 'Service-fixture-password-123'); const { token } = await plane.login('owner', 'Service-fixture-password-123'), actor = authenticate(plane.store, token); let serial = 0;
  const request = async (method, path, input = {}, extra = {}) => (await plane.handle(actor, method, path, input, { idempotencyKey: 'service-test:' + ++serial, ...extra })).body;
  const project = await request('POST', '/projects', { name: 'School' });
  return { plane, actor, request, project, token, async close() { plane.close(); await rm(directory, { recursive: true, force: true }); } };
}
test('native database users and custom permissions are validated, private and project scoped', async () => {
  const f = await fixture(); try {
    const db = await f.request('POST', '/databases', { projectId: f.project.id, engine: 'mysql', database: 'school', username: 'school_user', password: 'Private-school-password-123', role: 'manager' });
    const users = await f.request('GET', '/database-users'); assert.equal(users.length, 1); assert.equal(users[0].username, 'school_user'); assert.equal(users[0].grants[0].role, 'manager'); assert.equal(JSON.stringify(users).includes('Private-school-password'), false); assert.equal(JSON.stringify(db).includes('passwordRef'), false);
    await assert.rejects(f.request('PUT', `/database-users/${users[0].id}/grants`, { grants: [{ databaseId: db.database.id, role: 'custom', privileges: ['SUPER'] }] }), /supported/);
    const p2 = await f.request('POST', '/projects', { name: 'Other project' }), other = await f.request('POST', '/databases', { projectId: p2.id, engine: 'mysql', database: 'other' });
    await assert.rejects(f.request('PUT', `/database-users/${users[0].id}/grants`, { grants: [{ databaseId: other.database.id, role: 'reader' }] }), /project/);
    const before = f.plane.store.get('databaseUser', users[0].id);
    await assert.rejects(f.plane.handle(f.actor, 'PUT', `/database-users/${users[0].id}/password`, { password: 'Changed-password-1234' }), error => error.status === 428); assert.equal(f.plane.store.get('databaseUser', users[0].id).passwordRef, before.passwordRef);
    assert.deepEqual(permission('postgres', 'reader').privileges, ['select']); assert.ok(!permission('mysql', 'manager').privileges.includes('SUPER'));
  } finally { await f.close(); }
});
test('a chosen user binds to an application; revocation and pending passwords prevent new deployment credentials', async () => {
  const f = await fixture(); try {
    const created = await f.request('POST', '/databases', { projectId: f.project.id, engine: 'postgres', database: 'school', username: 'school_user', password: 'Bound-password-1234' });
    const user = f.plane.store.get('databaseUser', created.database.userId); f.plane.store.put('databaseUser', { ...user, state: 'ready' }); f.plane.store.put('database', { ...f.plane.store.get('database', created.database.id), state: 'ready' });
    const app = await f.request('POST', '/applications', { projectId: f.project.id, name: 'School API' }); await f.request('POST', `/databases/${created.database.id}/binding`, { appId: app.id, userId: user.id });
    assert.ok(f.plane.environment(f.plane.store.get('application', app.id)).DATABASE_URL.includes('school_user:Bound-password-1234'));
    const connection = await f.request('POST', `/databases/${created.database.id}/connection`, { userId: user.id }); assert.equal(connection.username, 'school_user');
    await f.request('PUT', `/database-users/${user.id}/grants`, { grants: [] }); assert.throws(() => f.plane.environment(f.plane.store.get('application', app.id)), /no longer has access/);
    await assert.rejects(f.request('PUT', '/database-services/postgres', { mode: 'direct', allowedSources: ['0.0.0.0/0'] }), error => error.status === 409);
  } finally { await f.close(); }
});
test('domain records preserve mail, publish real jobs, and external DNS checks never simulate success', async () => {
  const f = await fixture({ resolve4: async () => ['203.0.113.9'], resolve6: async () => [], resolveNs: async () => ['other.example.net'] }); try {
    const item = await f.request('POST', '/domains', { name: 'school.example.com', dnsMode: 'external' });
    await assert.rejects(f.request('POST', `/domains/${item.zone.id}/records`, { type: 'A', name: '@', value: '95.211.164.33', ttl: 3600 }), /external DNS provider/);
    const job = await f.request('POST', `/domains/${item.zone.id}/check`); await f.plane.runNext(); const observed = f.plane.store.get('operation', job.id); assert.equal(observed.state, 'succeeded'); assert.equal(observed.result.addresses[0].dnsReady, false); assert.equal(f.plane.store.get('domainZone', item.zone.id).liveStatus.label, 'Needs DNS');
    await f.request('PUT', '/dns-settings', { ns1: 'ns1.school.example.com', ns2: 'ns2.school.example.com', ipv4: '95.211.164.33', ipv6: '' });
    await f.request('PUT', '/domains/' + item.zone.id, { dnsMode: 'managed' });
    await f.request('POST', `/domains/${item.zone.id}/records`, { type: 'TXT', name: '@', value: 'v=spf1 -all', ttl: 3600 });
    const state = await f.request('GET', '/domains'); assert.ok(state.dns.some(record => record.type === 'TXT' && record.value === 'v=spf1 -all')); assert.ok(f.plane.store.list('operation').some(job => job.type === 'dns.publish'));
    assert.ok(!JSON.stringify(state).includes('192.0.2.10')); await assert.rejects(f.request('POST', '/domains', { name: 'bad;hostname' }), error => error.status === 400);
  } finally { await f.close(); }
});
test('DNS zone files escape TXT bytes, include real SOA/NS/glue, and retain external hosting addresses', () => {
  const text = zoneFile({ id: 'zone-test', name: 'school.example.com' }, [{ type: 'TXT', name: '_verify', ttl: 300, value: '"\n; IN A 1.2.3.4' }, { type: 'A', name: 'other-host', ttl: 300, value: '203.0.113.7' }], { nameservers: ['ns1.school.example.com', 'ns2.school.example.com'], ipv4: '95.211.164.33' }, 123);
  assert.ok(text.includes('IN SOA ns1.school.example.com.')); assert.ok(text.includes('ns1 3600 IN A 95.211.164.33')); assert.ok(text.includes('\\010')); assert.ok(text.includes('other-host 300 IN A 203.0.113.7')); assert.ok(!text.includes('\n; IN A'));
});
test('admin tool proxy requires owner authority, strips console secrets and confines cookies and redirects', async () => {
  let seen, seenPath, redirect = '/login';
  const upstream = createServer((request, response) => { seen = request.headers; seenPath = request.url; response.setHeader('Set-Cookie', ['tool_session=abc; Path=/; HttpOnly', '__Host-drevanta_session=evil; Path=/; Secure']); response.writeHead(302, { Location: redirect }); response.end(); }); await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const f = await fixture(); const server = createControlServer(f.plane, { publicURL: 'https://panel.example.com' }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    f.plane.store.put('databaseTool', { id: 'mysql', state: 'ready', port: upstream.address().port }); const url = 'http://127.0.0.1:' + server.address().port;
    const noAuth = await fetch(url + '/tools/mysql/', { redirect: 'manual' }); assert.equal(noAuth.status, 303); assert.ok(noAuth.headers.get('location').startsWith('/login/'));
    const result = await fetch(url + '/tools/mysql/', { headers: { Authorization: 'Bearer ' + f.token, Cookie: '__Host-drevanta_session=private; tool_session=old', 'X-Script-Name': '/evil', 'X-Forwarded-User': 'attacker', 'X-Scheme': 'http' }, redirect: 'manual' });
    assert.equal(result.status, 302); assert.equal(seen.authorization, undefined); assert.equal(seen.cookie, 'tool_session=old'); assert.equal(seen['x-forwarded-user'], undefined); assert.equal(seen['x-script-name'], '/tools/mysql');
    assert.equal(seenPath, '/'); assert.equal(seen['x-scheme'], 'https');
    assert.equal(result.headers.getSetCookie().length, 1); assert.ok(result.headers.getSetCookie()[0].includes('Path=/tools/mysql/')); assert.equal(result.headers.get('location'), 'https://panel.example.com/tools/mysql/login');
    f.plane.store.put('databaseTool', { id: 'postgres', state: 'ready', port: upstream.address().port }); redirect = '/tools/postgres';
    const pg = await fetch(url + '/tools/postgres/browser/?test=1', { headers: { Authorization: 'Bearer ' + f.token }, redirect: 'manual' });
    assert.equal(seenPath, '/tools/postgres/browser/?test=1'); assert.equal(seen['x-script-name'], '/tools/postgres'); assert.equal(pg.headers.get('location'), 'https://panel.example.com/tools/postgres/');
  } finally { await new Promise(resolve => server.close(resolve)); await new Promise(resolve => upstream.close(resolve)); await f.close(); }
});
test('SSH key operations are real queued jobs and private keys are rejected', async () => {
  const f = await fixture(); try { await assert.rejects(f.request('POST', '/ssh-keys', { name: 'bad', publicKey: '-----BEGIN PRIVATE KEY-----' })); const { publicKey } = generateKeyPairSync('ed25519'), key = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32), algorithm = Buffer.from('ssh-ed25519'), bytes = Buffer.alloc(4 + algorithm.length + 4 + 32); bytes.writeUInt32BE(algorithm.length); algorithm.copy(bytes, 4); bytes.writeUInt32BE(32, 4 + algorithm.length); key.copy(bytes, 8 + algorithm.length); const item = await f.request('POST', '/ssh-keys', { name: 'My laptop', publicKey: 'ssh-ed25519 ' + bytes.toString('base64') }); assert.equal(item.operation.type, 'ssh.reconcile'); assert.equal((await f.request('GET', '/ssh-keys')).keys[0].appliedAt, undefined); await f.plane.runNext(); assert.equal(f.plane.store.get('operation', item.operation.id).state, 'blocked'); } finally { await f.close(); }
});

test('in-flight SQL reconciliation preserves newer desired passwords and grants', async () => {
 const f = await fixture(); try {
  const created = await f.request('POST', '/databases', { projectId: f.project.id, engine: 'mysql', database: 'race', username: 'race_user', password: 'Original-race-password-123' });
  const id = created.database.userId, before = f.plane.store.get('databaseUser', id), nextRef = f.plane.store.secret('Newer-race-password-456');
  f.plane.store.put('database', { ...f.plane.store.get('database', created.database.id), state: 'ready' });
  const driver = new HostDriver({ enabled: true }); driver.service = async () => {}; let changed = false;
  driver.admin = async () => { if (!changed) { changed = true; f.plane.store.put('databaseUser', { ...before, passwordRef: nextRef, grants: [], state: 'pending', needsDisconnect: true }); } return ''; };
  await driver.databaseUsers({ store: f.plane.store, job: { input: { engine: 'mysql' } }, log() {} });
  const after = f.plane.store.get('databaseUser', id); assert.equal(after.passwordRef, nextRef); assert.deepEqual(after.grants, []); assert.equal(after.state, 'pending'); assert.deepEqual(after.appliedGrants, before.grants);
 } finally { await f.close(); }
});

test('in-flight SSH reconciliation does not mark newer or revoked keys as applied', async () => {
 const f = await fixture(); try {
  const first = f.plane.store.create('sshKey', { name: 'Original', key: 'first-fixture-public-key', fingerprint: 'SHA256:first', revokedAt: null }); let next;
  const driver = new HostDriver({ enabled: true, proxySocket: '/fixture/agent.sock' }); driver.agent = async payload => {
   assert.deepEqual(payload.keys, [first.key]);
   next = f.plane.store.create('sshKey', { name: 'Newer', key: 'next-fixture-public-key', fingerprint: 'SHA256:next', revokedAt: null });
   f.plane.store.put('sshKey', { ...first, revokedAt: '2026-12-04T00:00:00Z' });
   return { ok: true, account: 'drevanta-ssh', port: 22, activeKeys: 1 };
  };
  await driver.ssh({ store: f.plane.store, log() {} });
  assert.equal(f.plane.store.get('sshKey', next.id).appliedAt, undefined); assert.equal(f.plane.store.get('sshKey', first.id).appliedAt, undefined); assert.ok(f.plane.store.get('sshKey', first.id).revokedAt);
  const server = createControlServer(f.plane); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { const status = await (await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/status')).json(); assert.equal(status.sshConfigured, true); } finally { await new Promise(resolve => server.close(resolve)); }
 } finally { await f.close(); }
});

test('in-flight DNS publication preserves newer hosting choices and nameserver settings', async () => {
 const f = await fixture(); try {
  const zone = await f.request('POST', '/domains', { name: 'race.example.com', dnsMode: 'managed' });
  await f.request('PUT', '/dns-settings', { ns1: 'ns1.race.example.com', ns2: 'ns2.race.example.com', ipv4: '95.211.164.33', ipv6: '' });
  const driver = new HostDriver({ enabled: true, serverIP: '95.211.164.33', execute: async (command, args) => { if (args[0] === 'inspect') throw Object.assign(Error('missing fixture container'), { code: 'host_operation_failed' }); return ''; }, resolveSOA: async () => {
   const text = await readFile(f.plane.store.directory + '/dns/' + zone.zone.id + '.zone', 'utf8'), serial = Number(/\bSOA\s+\S+\s+\S+\s+(\d+)/.exec(text)[1]);
   f.plane.store.put('domainZone', { ...f.plane.store.get('domainZone', zone.zone.id), dnsMode: 'external' }); f.plane.store.put('setting', { ...f.plane.store.get('setting', 'dns'), nameservers: ['new1.example.com', 'new2.example.com'] }); return { serial };
  } });
  await driver.publishDNS({ store: f.plane.store, signal: new AbortController().signal, log() {} });
  assert.equal(f.plane.store.get('domainZone', zone.zone.id).dnsMode, 'external'); assert.deepEqual(f.plane.store.get('setting', 'dns').nameservers, ['new1.example.com', 'new2.example.com']); assert.equal(f.plane.store.get('setting', 'dns').state, 'pending');
 } finally { await f.close(); }
});

function toolDriver(script) {
  const calls = [];
  return { calls, options: {}, async service() {}, async docker(argv) { calls.push(argv); return script(argv); } };
}

test('phpMyAdmin mounts the hide-system-schemas config; existing containers converge on reinstall', async () => {
  const f = await fixture(); try {
    f.plane.store.put('engine', { id: 'mysql', passwordRef: f.plane.store.secret('Root-password-123456') });
    const realFetch = globalThis.fetch; globalThis.fetch = async () => new Response('ok', { status: 200 });
    try {
    const port = 32791;
    const context = { job: { input: { engine: 'mysql' } }, store: f.plane.store, options: { publicURL: 'https://panel.example.com' } };
    const answer = script => argv => {
      const format = argv[1] === '--format' ? argv[2] : '';
      if (format.includes('drevanta.tool')) return typeof script.label === 'function' ? script.label() : script.label;
      if (format === '{{json .Config.Env}}') return script.env || '[]';
      if (format === '{{json .Mounts}}') return script.mounts || '[]';
      if (argv[0] === 'port') return `127.0.0.1:${port}`;
      return '';
    };
    // Fresh install: the config file is written and mounted read-only.
    const fresh = toolDriver(answer({ label: () => { throw Object.assign(new Error('no such container'), { code: 'host_operation_failed' }); } }));
    await databaseTool.call(fresh, context);
    const run = fresh.calls.find(argv => argv[0] === 'run');
    assert.ok(run.join(' ').includes('/etc/phpmyadmin/config.user.inc.php'), 'the hide_db config is mounted');
    const config = await readFile(join(f.plane.store.directory, 'tool-secrets', 'mysql', 'config.user.inc.php'), 'utf8');
    assert.match(config, /hide_db.*information_schema.*performance_schema.*mysql.*sys/);
    assert.equal((await stat(join(f.plane.store.directory, 'tool-secrets', 'mysql', 'config.user.inc.php'))).mode & 0o777, 0o644, 'the mounted config stays readable for the container');
    assert.equal(f.plane.store.get('databaseTool', 'mysql').port, port);
    assert.ok(!run.join(' ').includes('PMA_USER='), 'phpMyAdmin uses cookie auth, never ambient root credentials');
    // Stale container carrying legacy root credentials is removed and recreated even with the mount.
    const stale = toolDriver(answer({ label: 'mysql', env: '["PMA_USER=root","PMA_PASSWORD=x"]', mounts: '[{"Destination":"/etc/phpmyadmin/config.user.inc.php"}]' }));
    await databaseTool.call(stale, context);
    assert.ok(stale.calls.some(argv => argv[0] === 'rm' && argv[1] === '--force'), 'the stale container is removed');
    assert.ok(stale.calls.some(argv => argv[0] === 'run' && argv.join(' ').includes('config.user.inc.php')), 'it is recreated with the config mount');
    // A compliant container is only started, never recreated.
    const current = toolDriver(answer({ label: 'mysql', env: '["PMA_HOST=drevanta-mysql","PMA_ARBITRARY=0"]', mounts: '[{"Destination":"/etc/phpmyadmin/config.user.inc.php"}]' }));
    await databaseTool.call(current, context);
    assert.ok(!current.calls.some(argv => argv[0] === 'rm'), 'a compliant container is kept');
    assert.ok(current.calls.some(argv => argv[0] === 'start'), 'it is started');
    } finally { globalThis.fetch = realFetch; }
  } finally { await f.close(); }
});

test('managed databases are deleted through a real host job; bound applications and external records are handled', async () => {
  const f = await fixture(); try {
    const created = await f.request('POST', '/databases', { projectId: f.project.id, engine: 'mysql', database: 'dev_ke2', username: 'dev_user', password: 'Delete-test-password-123' });
    const dbId = created.database.id;
    f.plane.store.put('databaseUser', { ...f.plane.store.get('databaseUser', created.database.userId), state: 'ready' });
    f.plane.store.put('database', { ...f.plane.store.get('database', dbId), state: 'ready' });
    const app = await f.request('POST', '/applications', { projectId: f.project.id, name: 'Bound app' });
    const user = f.plane.store.get('databaseUser', created.database.userId);
    await f.request('POST', `/databases/${dbId}/binding`, { appId: app.id, userId: user.id });
    await assert.rejects(f.request('DELETE', `/databases/${dbId}`), error => error.status === 409 && /Unlink/.test(error.message), 'a bound application blocks deletion');
    f.plane.store.put('application', { ...f.plane.store.get('application', app.id), bindings: [] });
    const dropped = [];
    // MySQL errors on REVOKE when the user has no db-scoped grant (no REVOKE IF EXISTS); deletion must stay non-fatal.
    f.plane.driver = { async service() {}, async admin(engine, sql) { dropped.push(sql); if (sql.includes('REVOKE')) throw Error('There is no such grant defined for user'); }, async databaseDelete(context) { return databaseDelete.call(this, context); } };
    const job = await f.request('DELETE', `/databases/${dbId}`);
    assert.equal(job.type, 'database.delete'); assert.equal(job.state, 'queued');
    for (let i = 0; i < 3 && f.plane.store.get('operation', job.id).state === 'queued'; i++) await f.plane.runNext(); // the queued provision job from the create drains first
    assert.equal(f.plane.store.get('operation', job.id).state, 'succeeded');
    assert.equal(f.plane.store.get('database', dbId), null, 'the database record is removed');
    assert.equal(f.plane.store.get('databaseUser', created.database.userId), null, 'the database\'s own user record is removed');
    const revoke = dropped.findIndex(sql => sql.includes('REVOKE ALL PRIVILEGES')), dropUser = dropped.findIndex(sql => sql.includes('DROP USER')), dropDb = dropped.findIndex(sql => sql.includes('DROP DATABASE'));
    assert.ok(dropDb >= 0 && dropDb === dropped.length - 1, 'the database is dropped last');
    assert.ok(dropUser >= 0 && dropped[dropUser].includes('dev_user'), 'the managed user is dropped');
    assert.ok(revoke >= 0 && revoke < dropDb, 'privileges are revoked before the drop');
    // An external database is forgotten on the spot without a host job.
    const external = await f.request('POST', '/databases', { projectId: f.project.id, engine: 'mysql', database: 'ext_db', external: true, username: 'extuser', password: 'External-pass-123', host: 'db.example.com', port: 3306 });
    const outcome = await f.request('DELETE', `/databases/${external.database.id}`);
    assert.deepEqual(outcome, { removed: true });
    assert.equal(f.plane.store.get('database', external.database.id), null);
  } finally { await f.close(); }
});
