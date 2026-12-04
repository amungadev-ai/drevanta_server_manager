import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HostDriver, execute } from '../server/host-driver.mjs';
import { ControlPlane } from '../server/control-plane.mjs';
import { authenticate } from '../server/security.mjs';
import { createZip } from '../server/archive.mjs';

if (!process.env.CI) throw Error('Run mail acceptance only on an isolated CI worker.');
let exists = false; try { await execute('docker', ['inspect', 'drevanta-mail'], { log() {} }); exists = true; } catch (error) { if (error.code !== 'host_operation_failed') throw error; } if (exists) throw Error('Refusing to reuse a pre-existing mail container.');
await mkdir('var/tests', { recursive: true }); const directory = await mkdtemp(process.cwd() + '/var/tests/mail-host-'), namespace = randomBytes(8).toString('hex'), certificates = join(directory, 'certificates'); await mkdir(certificates, { mode: 0o700 });
const cert = join(certificates, 'cert.pem'), key = join(certificates, 'key.pem');
await execute('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=mail.school.test', '-addext', 'subjectAltName=DNS:mail.school.test'], { log() {} });
const driver = new HostDriver({ enabled: true, volumeNamespace: namespace, serverIP: '127.0.0.1', mailTestPorts: true, mailTestCA: cert, mailTestCertificate: { directory: certificates, certificatePath: '/run/drevanta-tls/cert.pem', keyPath: '/run/drevanta-tls/key.pem' }, ...(process.env.DREVANTA_MAIL_IMAGE ? { mailImage: process.env.DREVANTA_MAIL_IMAGE } : {}) });
const plane = new ControlPlane({ directory: join(directory, 'control-plane'), driver, publicURL: 'https://panel.school.test', serverIP: '127.0.0.1' }); await plane.initialize('owner', 'Isolated-mail-owner-password-123');
const login = await plane.login('owner', 'Isolated-mail-owner-password-123'), actor = authenticate(plane.store, login.token); let sequence = 0;
const request = async (method, path, body = {}, extra = {}) => (await plane.handle(actor, method, path, body, { idempotencyKey: 'mail-host:' + ++sequence, ...extra })).body;
const record = value => console.log('Verified on isolated mail host: ' + value);
async function finish(job) { while (['queued', 'running'].includes(plane.store.get('operation', job.id)?.state)) await plane.runNext(); const result = plane.store.get('operation', job.id); assert.equal(result.state, 'succeeded', JSON.stringify({ type: result.type, error: result.error, logs: result.logs?.slice(-8) })); return result; }
async function port(number) { const text = await execute('docker', ['port', 'drevanta-mail', number + '/tcp'], { log() {} }); return Number(/^127\.0\.0\.1:(\d+)$/m.exec(text)?.[1]); }
async function raw(box, action, password, extra = {}) { const input = { action, hostname: 'mail.school.test', connectHost: '127.0.0.1', imapPort: await port(993), smtpPort: await port(465), username: box.address, password, caFile: cert, ...extra }; return JSON.parse(await execute('/usr/bin/python3', [fileURLToPath(new URL('../server/mail_client.py', import.meta.url))], { input: JSON.stringify(input), log() {} })); }
async function find(box, subject) { for (let attempt = 0; attempt < 90; attempt++) { const list = await request('GET', `/email/mailboxes/${box.id}/messages`, {}, { query: new URLSearchParams({ folder: 'INBOX' }) }); const message = list.messages.find(message => message.subject === subject); if (message) return message; await new Promise(resolve => setTimeout(resolve, 500)); } throw Error('Local test message was not delivered: ' + subject); }
const firstPassword = 'Isolated-mailbox-password-123', rotatedPassword = 'Isolated-rotated-password-456'; let failed = true;
try {
  const project = await request('POST', '/projects', { name: 'Isolated school' }), domain = await request('POST', '/domains', { name: 'school.test', dnsMode: 'external' });
  await finish((await request('POST', '/email/configure', { hostname: 'mail.school.test' })).operation); assert.equal(plane.store.get('setting', 'mail').state, 'configured');
  const aliceCreated = await request('POST', '/email/mailboxes', { zoneId: domain.zone.id, projectId: project.id, address: 'alice@school.test', password: firstPassword, quotaBytes: 100 * 1024 * 1024 }); await finish(aliceCreated.operation); const alice = aliceCreated.mailbox;
  const bobCreated = await request('POST', '/email/mailboxes', { zoneId: domain.zone.id, projectId: project.id, address: 'bob@school.test', password: firstPassword }); await finish(bobCreated.operation); const bob = bobCreated.mailbox;
  assert.equal((await raw(alice, 'authenticate', firstPassword)).authenticated, true); assert.equal((await raw(alice, 'authenticate', 'Wrong-password-123456')).ok, false);
  const badTLS = await raw(alice, 'authenticate', firstPassword, { hostname: 'wrong.school.test' }); assert.equal(badTLS.code, 'mail_tls_failed');
  const quotas = await execute('docker', ['exec', 'drevanta-mail', 'doveadm', 'quota', 'get', '-u', alice.address], { log() {} }); assert.ok(/102400|104857600/.test(quotas), 'The configured 100 MiB quota must be observed by Dovecot');
  record('Real Postfix/Dovecot accounts authenticate through verified TLS; wrong credentials and certificate names fail; quota is applied');
  const dns = await request('GET', `/email/domains/${domain.zone.id}/records`); assert.ok(dns.records.find(record => record.name === 'mail._domainkey' && record.value.includes('p=')));
  assert.ok((await execute('docker', ['exec', 'drevanta-mail', 'supervisorctl', 'status', 'rspamd'], { log() {} })).includes('RUNNING')); await execute('docker', ['exec', 'drevanta-mail', 'rspamadm', 'configtest'], { log() {} });
  const attachment = await request('POST', `/email/mailboxes/${alice.id}/uploads`, {}, { raw: Buffer.from('private-student-fixture'), filename: 'student.txt', contentType: 'text/plain' });
  const subject = 'Local fixture ' + namespace;
  const sent = await finish(await request('POST', `/email/mailboxes/${alice.id}/send`, { to: [bob.address], subject, text: 'School local message 学校', attachmentIds: [attachment.id] })); assert.equal(sent.result.status, 'submitted'); assert.equal(sent.result.deliveryVerified, false);
  const message = await find(bob, subject), query = new URLSearchParams({ folder: 'INBOX', uid: String(message.uid), validity: message.uidValidity });
  const body = await request('GET', `/email/mailboxes/${bob.id}/message`, {}, { query }); assert.ok(body.text.includes('学校')); assert.equal(body.attachments[0].filename, 'student.txt');
  const downloaded = await plane.handle(actor, 'GET', `/email/mailboxes/${bob.id}/attachment`, {}, { query: new URLSearchParams({ ...Object.fromEntries(query), part: '0' }) }); assert.equal(await readFile(downloaded.file, 'utf8'), 'private-student-fixture'); await rm(downloaded.file);
  await request('PUT', `/email/mailboxes/${bob.id}/message`, { folder: 'INBOX', uid: message.uid, uidValidity: message.uidValidity, seen: true, starred: true });
  const starred = await request('GET', `/email/mailboxes/${bob.id}/messages`, {}, { query: new URLSearchParams({ folder: 'INBOX', starred: '1', search: 'Local fixture' }) }); assert.ok(starred.messages.some(item => item.uid === message.uid && item.seen && item.starred));
  await assert.rejects(request('PUT', `/email/mailboxes/${bob.id}/message`, { folder: 'INBOX', uid: message.uid, uidValidity: '0', seen: false }));
  await request('PUT', `/email/mailboxes/${bob.id}/message`, { folder: 'INBOX', uid: message.uid, uidValidity: message.uidValidity, destination: 'Archive' });
  const archived = await request('GET', `/email/mailboxes/${bob.id}/messages`, {}, { query: new URLSearchParams({ folder: 'Archive' }) }); assert.ok(archived.messages.some(item => item.subject === subject));
  await finish(await request('POST', `/email/mailboxes/${alice.id}/draft`, { to: [bob.address], subject: 'Draft fixture', text: 'Draft only' }));
  const drafts = await request('GET', `/email/mailboxes/${alice.id}/messages`, {}, { query: new URLSearchParams({ folder: 'Drafts' }) }); assert.ok(drafts.messages.some(item => item.subject === 'Draft fixture'));
  record('Local SMTP delivery reaches the actual IMAP mailbox; Unicode text, attachments, search, read/star flags, UID validity, archive and drafts work');
  const alias = await request('POST', '/email/aliases', { zoneId: domain.zone.id, address: 'support@school.test', destination: bob.address }); await finish(alias.operation);
  await finish(await request('POST', `/email/mailboxes/${alice.id}/send`, { to: ['support@school.test'], subject: 'Alias fixture ' + namespace, text: 'Routed locally' })); await find(bob, 'Alias fixture ' + namespace); record('A real Postfix alias routes local test mail to its target');
  // Use an independent unauthenticated client. RCPT alone tests relay policy; no external DATA is sent.
  const relayCode = 'import json,smtplib,sys\ns=smtplib.SMTP("127.0.0.1",int(sys.stdin.read()),timeout=15)\ns.ehlo();s.mail("outsider@outside.test");code,_=s.rcpt("recipient@external.test");s.quit();print(json.dumps({"code":code}))';
  const relay = JSON.parse(await execute('/usr/bin/python3', ['-c', relayCode], { input: String(await port(25)), log() {} })); assert.ok(relay.code >= 500, 'Unauthenticated external relay must be rejected'); record('Unauthenticated external relay is rejected without sending external mail');
  let app = await request('POST', '/applications', { projectId: project.id, name: 'SMTP bound app' });
  app = await request('PATCH', '/applications/' + app.id, { expectedRevision: app.configRevision, startCommand: 'npm start', healthPath: '/health', nodeVersion: '24', source: { kind: 'zip' } }); await request('POST', `/email/mailboxes/${alice.id}/binding`, { appId: app.id }); app = plane.store.get('application', app.id);
  const appCode = `import http from 'node:http';import tls from 'node:tls';import fs from 'node:fs';const config=JSON.parse(process.env.SMTP_CONFIG);async function auth(){return new Promise((resolve,reject)=>{let buffer='',step=0;const socket=tls.connect({host:config.host,port:config.port,servername:config.host,ca:fs.readFileSync('/app/ca.pem'),rejectUnauthorized:true});socket.setTimeout(10000,()=>socket.destroy(Error('timeout')));socket.on('error',reject);socket.on('data',chunk=>{buffer+=chunk;let end;while((end=buffer.indexOf('\\r\\n'))>=0){const line=buffer.slice(0,end);buffer=buffer.slice(end+2);if(!/^\\d{3} /.test(line))continue;const code=Number(line.slice(0,3));if(step===0&&code===220){step=1;socket.write('EHLO app.school.test\\r\\n');}else if(step===1&&code===250){step=2;socket.write('AUTH PLAIN '+Buffer.from('\\0'+config.auth.user+'\\0'+config.auth.pass).toString('base64')+'\\r\\n');}else if(step===2){socket.end('QUIT\\r\\n');code===235?resolve(true):reject(Error('auth rejected'));}}});});}http.createServer(async(req,res)=>{try{await auth();res.end(JSON.stringify({smtpAuthenticated:true,tlsVerified:true}));}catch{res.statusCode=503;res.end('Mail unavailable');}}).listen(Number(process.env.PORT),'0.0.0.0');`;
  const archive = createZip([{ name: 'package.json', data: Buffer.from(JSON.stringify({ name: 'smtp-fixture', private: true, scripts: { start: 'node server.mjs' } })) }, { name: 'server.mjs', data: Buffer.from(appCode) }, { name: 'ca.pem', data: await readFile(cert) }]);
  const source = await request('POST', `/applications/${app.id}/sources`, {}, { raw: archive }); await finish(await request('POST', `/applications/${app.id}/deployments`, { expectedRevision: app.configRevision, sourceId: source.id }));
  const release = plane.store.get('release', plane.store.get('application', app.id).activeReleaseId), health = await fetch('http://127.0.0.1:' + release.privatePort + '/health'); assert.equal(health.status, 200); assert.deepEqual(await health.json(), { smtpAuthenticated: true, tlsVerified: true }); record('A deployed application resolves the private mail hostname and authenticates using its protected SMTP binding and verified TLS');
  await finish(await request('PUT', `/email/mailboxes/${alice.id}`, { password: rotatedPassword })); assert.equal((await raw(alice, 'authenticate', firstPassword)).ok, false); assert.equal((await raw(alice, 'authenticate', rotatedPassword)).authenticated, true);
  assert.notEqual((await fetch('http://127.0.0.1:' + release.privatePort + '/health')).status, 200); record('Password rotation revokes the old login and invalidates credentials in the old application release until redeployment');
  app = plane.store.get('application', app.id); await finish(await request('POST', `/applications/${app.id}/deployments`, { expectedRevision: app.configRevision, sourceId: source.id })); const rotatedRelease = plane.store.get('release', plane.store.get('application', app.id).activeReleaseId); assert.equal((await fetch('http://127.0.0.1:' + rotatedRelease.privatePort + '/health')).status, 200); record('Redeployment installs the rotated SMTP credentials and restores application authentication');
  await finish(await request('PUT', `/email/mailboxes/${bob.id}`, { disabled: true })); assert.equal((await raw(bob, 'authenticate', firstPassword)).ok, false);
  await finish(await request('PUT', `/email/mailboxes/${bob.id}`, { disabled: false })); const restored = await request('GET', `/email/mailboxes/${bob.id}/messages`, {}, { query: new URLSearchParams({ folder: 'Archive' }) }); assert.ok(restored.messages.some(item => item.subject === subject)); record('Disabled mailboxes reject login, and re-enabling preserves the actual stored messages');
  console.log('External deliverability, public mail DNS/PTR, public ACME certificates and the target VPS were not tested by this isolated fixture.'); failed = false;
} finally {
  if (failed) { try { console.error(plane.store.redact(await execute('docker', ['logs', '--tail', '120', 'drevanta-mail'], { log() {} }))); } catch {} }
  const boxes = JSON.parse(await execute('docker', ['ps', '-a', '--filter', 'label=drevanta.managed=true', '--format', '{{json .}}'], { log() {} }).then(value => '[' + value.split('\n').filter(Boolean).join(',') + ']').catch(() => '[]'));
  for (const box of boxes) if (box.Names === 'drevanta-mail' || box.Names.startsWith('dv-application_')) await execute('docker', ['rm', '--force', box.ID], { log() {} }).catch(() => {});
  for (const volume of ['mail-data', 'mail-state']) await execute('docker', ['volume', 'rm', 'drevanta-' + namespace + '-' + volume], { log() {} }).catch(() => {});
  plane.close(); await rm(directory, { recursive: true, force: true }).catch(() => {});
}
