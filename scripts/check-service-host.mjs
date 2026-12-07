import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';
import { Resolver } from 'node:dns/promises';
import { JSDOM } from 'jsdom';
import { ControlPlane } from '../server/control-plane.mjs';
import { HostDriver, execute } from '../server/host-driver.mjs';
import { createControlServer } from '../server/http.mjs';
import { authenticate } from '../server/security.mjs';
import { createZip } from '../server/archive.mjs';

if (!process.env.CI) throw Error('Run host acceptance only on an isolated CI worker.');
const names = ['drevanta-mysql', 'drevanta-postgres', 'drevanta-phpmyadmin', 'drevanta-pgadmin', 'drevanta-dns'];
for (const name of names) { let existing = false; try { await execute('docker', ['inspect', name], { log() {} }); existing = true; } catch (error) { if (error.code !== 'host_operation_failed') throw error; } if (existing) throw Error('Refusing to reuse a pre-existing ' + name); }
await mkdir('var/tests', { recursive: true }); const directory = await mkdtemp(process.cwd() + '/var/tests/service-host-'), namespace = randomBytes(8).toString('hex');
const driver = new HostDriver({ execute: async (command, args, options) => { try { return await execute(command, args, options); } catch (error) { if (error.output && !args.includes('pg_isready') && !args.includes('mysqladmin')) console.error('Isolated host diagnostic: ' + plane.store.redact(error.output).slice(-3000)); throw error; } }, enabled: true, volumeNamespace: namespace, serverIP: '127.0.0.1', dnsListenAddress: '127.0.0.1', dnsPort: 15353 }), plane = new ControlPlane({ directory, driver, publicURL: 'https://panel.example.com', serverIP: '127.0.0.1', websites: true });
await plane.initialize('owner', 'Isolated-host-password-123'); const login = await plane.login('owner', 'Isolated-host-password-123'), actor = authenticate(plane.store, login.token); let sequence = 0;
const request = async (method, path, body = {}, extra = {}) => (await plane.handle(actor, method, path, body, { idempotencyKey: 'host-service:' + ++sequence, ...extra })).body;
const server = createControlServer(plane, { publicURL: 'https://panel.example.com' }); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = 'http://127.0.0.1:' + server.address().port;
async function finish(job) {
  while (['queued', 'running'].includes(plane.store.get('operation', job.id).state)) await plane.runNext(); const result = plane.store.get('operation', job.id);
  if (result.state !== 'succeeded') for (const name of names) { try { const output = await execute('docker', ['logs', '--tail', '35', name], { log() {} }); console.error('Isolated container diagnostic (' + name + '): ' + plane.store.redact(output)); } catch {} }
  assert.equal(result.state, 'succeeded', JSON.stringify({ type: result.type, error: result.error, logs: result.logs.slice(-8) })); return result;
}
const dbPassword = 'Host-test-private-password-123', rotatedPassword = 'Host-test-rotated-password-456';
async function sql(engine, username, password, database, query) {
  const client = ['run', '--rm', '--label', 'drevanta.test-client=' + namespace, '--network', 'drevanta-private'];
  return execute('docker', engine === 'mysql' ? [...client, '--env', 'MYSQL_PWD=' + password, '-i', 'mysql:8.4', 'mysql', '--host=drevanta-mysql', '--user=' + username, '--database=' + database, '--batch', '--skip-column-names'] : [...client, '--env', 'PGPASSWORD=' + password, '-i', 'postgres:17-alpine', 'psql', '--host=drevanta-postgres', '--username=' + username, '--dbname=' + database, '--no-psqlrc', '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1'], { input: query, log() {} });
}

const evidence = []; const record = value => { evidence.push(value); console.log('Verified on isolated host: ' + value); };
try {
  const project = await request('POST', '/projects', { name: 'Acceptance school' });
  for (const engine of ['mysql', 'postgres']) {
    const created = await request('POST', '/databases', { projectId: project.id, engine, database: 'school_' + engine, username: 'school_' + engine, password: dbPassword, role: 'manager' }); await finish(created.operation);
    const db = plane.store.get('database', created.database.id), primary = plane.store.get('databaseUser', db.userId);
    await sql(engine, primary.username, dbPassword, db.database, 'CREATE TABLE students (id INTEGER PRIMARY KEY, name VARCHAR(80)); INSERT INTO students VALUES (1,\'Amina\');');
    const reader = await request('POST', '/database-users', { projectId: project.id, engine, username: 'reader_' + engine, password: dbPassword, databaseId: db.id, role: 'reader' }); await finish(reader.operation);
    assert.ok((await sql(engine, reader.user.username, dbPassword, db.database, 'SELECT name FROM students;')).includes('Amina'));
    await assert.rejects(sql(engine, reader.user.username, dbPassword, db.database, 'INSERT INTO students VALUES (2,\'Blocked\');'));
    await assert.rejects(sql(engine, reader.user.username, dbPassword, db.database, 'CREATE TABLE denied (id INTEGER);'));
    const writer = await request('PUT', `/database-users/${reader.user.id}/grants`, { grants: [{ databaseId: db.id, role: 'writer' }] }); await finish(writer);
    await sql(engine, reader.user.username, dbPassword, db.database, 'INSERT INTO students VALUES (2,\'Baraka\');');
    const rotation = await request('PUT', `/database-users/${reader.user.id}/password`, { password: rotatedPassword }); await finish(rotation);
    await assert.rejects(sql(engine, reader.user.username, dbPassword, db.database, 'SELECT 1;')); assert.equal((await sql(engine, reader.user.username, rotatedPassword, db.database, 'SELECT COUNT(*) FROM students;')).trim(), '2');
    const revoked = await request('PUT', `/database-users/${reader.user.id}/grants`, { grants: [] }); await finish(revoked); await assert.rejects(sql(engine, reader.user.username, rotatedPassword, db.database, 'SELECT * FROM students;'));
    const backup = await request('POST', `/databases/${db.id}/backups`), backed = await finish(backup); assert.ok(backed.result.bytes > 0); assert.equal(backed.result.restoreVerified, false);
    const fresh = await request('POST', '/databases', { projectId: project.id, engine, database: 'restore_' + engine, role: 'manager' }); await finish(fresh.operation);
    const bytes = await (await import('node:fs/promises')).readFile(directory + '/backups/' + backup.id + '.sql');
    const imported = await request('POST', `/databases/${fresh.database.id}/imports`, {}, { raw: bytes, query: new URLSearchParams() }); await finish(imported);
    const restored = plane.store.get('database', fresh.database.id); assert.equal((await sql(engine, restored.username, plane.store.reveal(restored.passwordRef), restored.database, 'SELECT COUNT(*) FROM students;')).trim(), '2');
    const networking = await request('PUT', '/database-services/' + engine, { mode: 'ssh' }); await finish(networking); const service = plane.store.get('engine', engine); assert.ok(service.tunnelPort >= 1024);
    const mapping = await execute('docker', ['port', 'drevanta-' + engine], { log() {} }); assert.ok(mapping.includes('127.0.0.1:')); assert.ok(!mapping.includes('0.0.0.0:'));
    const connection = await request('POST', `/databases/${db.id}/connection`, { userId: primary.id, method: 'ssh' }); assert.ok(connection.ssh.includes('127.0.0.1:' + service.tunnelPort));
    assert.equal((await sql(engine, primary.username, dbPassword, db.database, 'SELECT COUNT(*) FROM students;')).trim(), '2');
    record(engine + ': real create, reader/write/DDL restrictions, password rotation, revocation, dump+restore and loopback SSH endpoint');
    let application = await request('POST', '/applications', { projectId: project.id, name: 'Bound ' + engine + ' application' });
    application = await request('PATCH', '/applications/' + application.id, { expectedRevision: application.configRevision, startCommand: 'npm start', healthPath: '/health', nodeVersion: '24', source: { kind: 'zip' } });
    await request('POST', `/databases/${db.id}/binding`, { appId: application.id, userId: primary.id }); application = plane.store.get('application', application.id);
    const query = engine === 'mysql' ? `const connection = await (await import('mysql2/promise')).createConnection(process.env.DATABASE_URL); try { const [rows] = await connection.query('SELECT COUNT(*) AS count FROM students'); return Number(rows[0].count); } finally { await connection.end(); }` : `const { Client } = await import('pg'); const client = new Client({ connectionString: process.env.DATABASE_URL }); await client.connect(); try { return Number((await client.query('SELECT COUNT(*) AS count FROM students')).rows[0].count); } finally { await client.end(); }`;
    const packageJSON = { name: 'bound-database-acceptance', private: true, version: '1.0.0', scripts: { start: 'node server.mjs' }, dependencies: engine === 'mysql' ? { mysql2: '3.26.0' } : { pg: '8.23.1' } };
    const appCode = `import http from 'node:http'; async function count() { ${query} } http.createServer(async (request, response) => { try { const students = await count(); response.setHeader('Content-Type','application/json'); response.end(JSON.stringify({students})); } catch { response.statusCode=503; response.end('Database not ready'); } }).listen(Number(process.env.PORT),'0.0.0.0');`;
    const archive = createZip([{ name: 'package.json', data: Buffer.from(JSON.stringify(packageJSON)) }, { name: 'server.mjs', data: Buffer.from(appCode) }]);
    const source = await request('POST', `/applications/${application.id}/sources`, {}, { raw: archive }); const deployment = await request('POST', `/applications/${application.id}/deployments`, { expectedRevision: application.configRevision, sourceId: source.id }); await finish(deployment);
    const release = plane.store.get('release', plane.store.get('application', application.id).activeReleaseId), appResponse = await fetch('http://127.0.0.1:' + release.privatePort + '/health'); assert.equal(appResponse.status, 200); assert.equal((await appResponse.json()).students, 2);
    record(engine + ': deployed application connects through its bound DATABASE_URL and reads the actual database');
    const tool = await request('POST', '/database-tools/' + engine); await finish(tool); const access = await request('POST', `/database-tools/${engine}/access`);
    let cookies = new Map();
    async function toolRequest(path, options = {}) { const result = await fetch(origin + path, { ...options, headers: { ...options.headers, Origin: 'https://panel.example.com', Authorization: 'Bearer ' + login.token, Cookie: [...cookies].map(([key, value]) => key + '=' + value).join('; ') }, redirect: 'manual', signal: AbortSignal.timeout(30000) }); for (const value of result.headers.getSetCookie()) { const item = value.split(';')[0], index = item.indexOf('='); cookies.set(item.slice(0, index), item.slice(index + 1)); } return result; }
    let path = access.url, page;
    for (let redirects = 0; redirects < 6; redirects++) { const result = await toolRequest(path); if (result.status >= 300 && result.status < 400) { const location = new URL(result.headers.get('location')); assert.ok(location.pathname.startsWith('/tools/' + engine + '/')); path = location.pathname + location.search; await result.body?.cancel(); continue; } assert.equal(result.status, 200); page = await result.text(); break; }
    assert.ok(page && (engine === 'mysql' ? /phpMyAdmin|pma_username/.test(page) : /pgAdmin|email/.test(page)));
    const dom = new JSDOM(page, { url: 'https://panel.example.com' + path }), fields = new URLSearchParams(); let loginAction;
    if (engine === 'mysql') {
      const form = dom.window.document.querySelector('form[name="login_form"]'); assert.ok(form, 'Real phpMyAdmin login form');
      for (const input of form.querySelectorAll('input[name]')) fields.set(input.name, input.value);
      fields.set('pma_username', primary.username); fields.set('pma_password', dbPassword); loginAction = form.getAttribute('action') || path;
    } else {
      // pgAdmin renders its form in React; parse its JSON props, never execute server-supplied JavaScript.
      const props = /window\.renderSecurityPage\(['"]login_user['"],\s*(\{[^\r\n]*\}),/.exec(page); assert.ok(props, 'Real pgAdmin login page properties');
      const configuration = JSON.parse(props[1]); assert.ok(configuration.csrfToken); loginAction = configuration.loginUrl;
      fields.set('csrf_token', configuration.csrfToken); fields.set('email', access.email); fields.set('password', access.password); fields.set('language', configuration.userLanguage || 'en'); fields.set('internal_button', 'Login');
      const unauthenticated = await toolRequest('/tools/postgres/browser/'); assert.ok(unauthenticated.status >= 300 && unauthenticated.status < 400, 'pgAdmin browser requires its own login'); await unauthenticated.body?.cancel();
    }
    const action = new URL(loginAction, 'https://panel.example.com' + path); assert.ok(action.pathname.startsWith('/tools/' + engine + '/'));
    let signed = await toolRequest(action.pathname + action.search, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Referer: 'https://panel.example.com' + path }, body: fields }), signedPath = action.pathname + action.search;
    for (let redirects = 0; redirects < 6 && signed.status >= 300 && signed.status < 400; redirects++) { const destination = new URL(signed.headers.get('location'), 'https://panel.example.com' + signedPath); assert.ok(destination.pathname.startsWith('/tools/' + engine + '/')); signedPath = destination.pathname + destination.search; await signed.body?.cancel(); signed = await toolRequest(signedPath); }
    assert.equal(signed.status, 200, 'Admin tool login must reach an authenticated page'); const body = await signed.text(), authenticated = new JSDOM(body);
    assert.equal(authenticated.window.document.querySelector(engine === 'mysql' ? 'input[name="pma_username"]' : 'input[name="email"]'), null, 'Admin tool must not return the login form');
    assert.ok(!(engine === 'mysql' ? /Access denied for user|Cannot log in to the MySQL server/.test(body) : /Invalid email|Invalid password|renderSecurityPage\(['"]login_user/.test(body))); authenticated.window.close();
    if (engine === 'postgres') { const browser = await toolRequest('/tools/postgres/browser/'); assert.equal(browser.status, 200, 'Authenticated pgAdmin browser'); await browser.body?.cancel(); }
    const assets = ['link[rel*="icon"][href]', 'link[rel="stylesheet"][href]', 'script[src]'].map(selector => [...dom.window.document.querySelectorAll(selector)].map(node => new URL(node.getAttribute('src') || node.getAttribute('href'), 'https://panel.example.com' + path)).find(url => url.origin === 'https://panel.example.com')).filter(Boolean);
    assert.ok(assets.length >= 2, 'Admin tool exposes local scripts and styles');
    for (const assetURL of assets) {
      let address = assetURL, result;
      for (let redirects = 0; redirects < 6; redirects++) {
        assert.ok(address.pathname.startsWith('/tools/' + engine + '/'), 'Asset stays inside its tool gateway');
        result = await toolRequest(address.pathname + address.search);
        if (result.status < 300 || result.status >= 400) break;
        address = new URL(result.headers.get('location'), address); assert.equal(address.origin, 'https://panel.example.com'); await result.body?.cancel();
      }
      assert.equal(result.status, 200, 'Proxied admin tool asset ' + assetURL.pathname);
      assert.ok(!/text\/html/i.test(result.headers.get('content-type') || ''), 'Asset must not redirect back to a login page');
      let bytes = 0; for await (const chunk of result.body) bytes += chunk.length; assert.ok(bytes > 0, 'Admin tool asset is fully readable');
    }
    dom.window.close(); record(engine + ': actual admin-tool container, owner gateway, authenticated login page and assets');
  }
  const zone = await request('POST', '/domains', { name: 'school.test', dnsMode: 'managed' });
  await request('PUT', '/dns-settings', { ns1: 'ns1.school.test', ns2: 'ns2.school.test', ipv4: '127.0.0.1', ipv6: '' });
  await request('POST', `/domains/${zone.zone.id}/records`, { type: 'A', name: 'external', value: '203.0.113.7', ttl: 300 });
  await request('POST', `/domains/${zone.zone.id}/records`, { type: 'MX', name: '@', value: 'mail.school.test', priority: 10, ttl: 300 });
  const txt = 'v=verification; quote="test" ' + 'school '.repeat(50); await request('POST', `/domains/${zone.zone.id}/records`, { type: 'TXT', name: '_verify', value: txt, ttl: 300 });
  while (plane.store.list('operation').some(job => job.state === 'queued')) { await plane.runNext(); }
  const jobs = plane.store.list('operation').filter(job => job.type === 'dns.publish'); assert.ok(jobs.every(job => job.state === 'succeeded'), JSON.stringify(jobs.map(job => ({ state: job.state, error: job.error }))));
  const resolver = new Resolver(); resolver.setServers(['127.0.0.1:15353']); assert.deepEqual(await resolver.resolve4('external.school.test'), ['203.0.113.7']); assert.equal((await resolver.resolveTxt('_verify.school.test'))[0].join(''), txt); assert.equal((await resolver.resolveMx('school.test'))[0].exchange, 'mail.school.test'); assert.ok((await resolver.resolveNs('school.test')).includes('ns1.school.test'));
  const labels = Buffer.concat('school.test'.split('.').map(value => Buffer.concat([Buffer.from([value.length]), Buffer.from(value)]))), header = Buffer.alloc(12); header.writeUInt16BE(42); header.writeUInt16BE(1, 4); const packet = Buffer.concat([header, labels, Buffer.from([0, 0, 6, 0, 1])]), length = Buffer.alloc(2); length.writeUInt16BE(packet.length);
  await new Promise((resolve, reject) => { const socket = createConnection({ host: '127.0.0.1', port: 15353 }); let response = Buffer.alloc(0); socket.setTimeout(5000, () => socket.destroy(Error('DNS TCP timed out'))); socket.on('error', reject); socket.on('connect', () => socket.write(Buffer.concat([length, packet]))); socket.on('data', chunk => { response = Buffer.concat([response, chunk]); if (response.length >= 2 && response.length >= 2 + response.readUInt16BE(0)) { try { assert.ok(response.readUInt16BE(4) & 0x0400); assert.equal(response.readUInt16BE(4) & 15, 0); socket.end(); resolve(); } catch (error) { reject(error); socket.destroy(); } } }); });
  record('authoritative DNS: real UDP and TCP SOA, A, NS, MX and multi-string TXT responses');
  console.log(JSON.stringify({ verifiedOn: 'isolated Linux CI host', evidence, notVerified: ['target VPS', 'registrar glue/delegation', 'public provider firewall', 'public CA issuance for application aliases'] }, null, 2));
} finally {
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  for (const release of plane.store.list('release')) { try { await execute('docker', ['rm', '--force', release.container], { log() {} }); } catch {} try { await execute('docker', ['image', 'rm', release.image], { log() {} }); } catch {} }
  plane.close();
  for (const name of names) try { await execute('docker', ['rm', '--force', name], { log() {} }); } catch {}
  const volumeNames = ['mysql-data', 'postgres-data', 'postgres-wal', 'pgadmin-data'].map(value => 'drevanta-' + namespace + '-' + value);
  for (const name of volumeNames) try { await execute('docker', ['volume', 'rm', name], { log() {} }); } catch {}
  await rm(directory, { recursive: true, force: true });
}
