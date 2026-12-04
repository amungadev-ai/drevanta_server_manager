import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, readFile } from 'node:fs/promises';
import { ControlPlane } from '../control-plane.mjs';
import { authenticate } from '../security.mjs';
import { mailAddress, mailDNSProposal } from '../mail.mjs';

await mkdir('var/tests', { recursive: true });
async function fixture(options = {}) {
  const directory = await mkdtemp('var/tests/mail-'), plane = new ControlPlane({ directory, publicURL: 'https://panel.example.com', serverIP: '203.0.113.20', ...options });
  await plane.initialize('owner', 'Owner-mail-password-12345'); const login = await plane.login('owner', 'Owner-mail-password-12345'), actor = authenticate(plane.store, login.token); let serial = 0;
  const request = async (method, path, input = {}, extra = {}) => (await plane.handle(actor, method, path, input, { idempotencyKey: 'mail-test:' + ++serial, ...extra })).body;
  const project = await request('POST', '/projects', { name: 'School' }), domain = await request('POST', '/domains', { name: 'school.test', dnsMode: 'external' });
  return { plane, request, actor, project, zone: domain.zone, async close() { plane.close(); await rm(directory, { recursive: true, force: true }); } };
}
async function mailbox(f) { await f.request('POST', '/email/configure', { hostname: 'mail.school.test' }); return (await f.request('POST', '/email/mailboxes', { zoneId: f.zone.id, projectId: f.project.id, address: 'alice@school.test', password: 'Mailbox-private-password-123' })).mailbox; }
function ready(f, id) { const box = f.plane.store.get('mailbox', id); f.plane.store.put('mailbox', { ...box, state: 'ready', appliedPasswordRef: box.passwordRef }); f.plane.store.put('setting', { ...f.plane.store.get('setting', 'mail'), state: 'ready' }); }

test('email is optional, owner-only, validates addresses, and requires idempotency before mutations', async () => {
  const f = await fixture(); try {
    assert.deepEqual((await f.request('GET', '/email')).mailboxes, []);
    await assert.rejects(f.plane.handle(f.actor, 'POST', '/email/configure', { hostname: 'mail.school.test' }), error => error.status === 428); assert.equal(f.plane.store.get('setting', 'mail'), null);
    await assert.rejects(f.plane.handle({ id: 'agent', scopes: ['apps:write'], projectIds: [f.project.id] }, 'GET', '/email'), error => error.status === 403);
    for (const address of ['alice|secret@school.test', 'alice\n@school.test', 'alice..bob@school.test', '@school.test', 'alice@example;command']) assert.throws(() => mailAddress(address));
    assert.equal(mailAddress('@school.test', true), '@school.test'); assert.equal(mailAddress('ALICE+one@school.test'), 'alice+one@school.test');
    const app = await f.request('POST', '/applications', { projectId: f.project.id, name: 'No email dependency' }); assert.deepEqual(f.plane.environment(f.plane.store.get('application', app.id)), {});
    const box = await mailbox(f); assert.equal(box.passwordRef, undefined);
    const snapshot = JSON.stringify(await f.request('GET', '/email')); assert.ok(!snapshot.includes('Mailbox-private-password')); assert.ok(!snapshot.includes('passwordRef'));
    const again = await f.request('POST', '/email/configure', { hostname: 'mail.school.test' }, { idempotencyKey: 'same-mail-request' }); const revision = f.plane.store.get('setting', 'mail').revision;
    assert.deepEqual(await f.request('POST', '/email/configure', { hostname: 'mail.school.test' }, { idempotencyKey: 'same-mail-request' }), again); assert.equal(f.plane.store.get('setting', 'mail').revision, revision);
    await assert.rejects(f.request('POST', '/email/configure', { hostname: 'other.school.test' }), /migration/);
  } finally { await f.close(); }
});
test('mailbox bindings share a project, protect credentials, and block stale passwords and disabled mail', async () => {
  const f = await fixture(); try {
    const box = await mailbox(f), app = await f.request('POST', '/applications', { projectId: f.project.id, name: 'School API' });
    await assert.rejects(f.request('POST', `/email/mailboxes/${box.id}/binding`, { appId: app.id }), /Wait/); ready(f, box.id);
    await f.request('POST', `/email/mailboxes/${box.id}/binding`, { appId: app.id }); const bound = f.plane.store.get('application', app.id), env = f.plane.environment(bound); assert.equal(env.SMTP_HOST, 'mail.school.test'); assert.equal(env.SMTP_PORT, '465'); assert.equal(JSON.parse(env.SMTP_CONFIG).auth.pass, 'Mailbox-private-password-123');
    await assert.rejects(f.request('PUT', `/applications/${app.id}/environment`, { expectedRevision: bound.configRevision, key: 'SMTP_PASSWORD', value: 'Conflicting-manual-value' }), /resource binding/);
    const connection = await f.request('POST', `/email/mailboxes/${box.id}/credentials`); assert.equal(connection.password, env.SMTP_PASSWORD); assert.ok(!JSON.stringify(f.plane.store.list('request')).includes(connection.password));
    await f.request('PUT', `/email/mailboxes/${box.id}`, { password: 'Rotated-mail-password-1234' }); assert.ok(f.plane.store.get('application', app.id).configRevision > bound.configRevision); assert.throws(() => f.plane.environment(f.plane.store.get('application', app.id)), /not ready/);
    ready(f, box.id); assert.equal(f.plane.environment(f.plane.store.get('application', app.id)).SMTP_PASSWORD, 'Rotated-mail-password-1234');
    await f.request('PUT', `/email/mailboxes/${box.id}`, { disabled: true }); assert.throws(() => f.plane.environment(f.plane.store.get('application', app.id)), /not ready/);
    const other = await f.request('POST', '/projects', { name: 'Other' }), foreign = await f.request('POST', '/applications', { projectId: other.id, name: 'Other API' }); ready(f, box.id); await assert.rejects(f.request('POST', `/email/mailboxes/${box.id}/binding`, { appId: foreign.id }), /Wait|project/);
    assert.ok(!(await readFile(f.plane.store.directory + '/control.sqlite')).includes(Buffer.from('Mailbox-private-password-123')));
  } finally { await f.close(); }
});
test('mail DNS keeps existing SPF and hosting records, exposes real DKIM only, and never claims deliverability', async () => {
  const f = await fixture({ resolve4: async () => ['203.0.113.20'], resolveMx: async () => [{ exchange: 'mail.school.test', priority: 10 }], resolveTxt: async name => name === 'school.test' ? [['v=spf1 include:other.test -all']] : name.startsWith('_dmarc') ? [['v=DMARC1; p=none']] : [], reverseDNS: async () => ['other.school.test'] }); try {
    await mailbox(f); f.plane.store.create('dnsRecord', { zoneId: f.zone.id, type: 'TXT', name: '@', value: 'v=spf1 include:other.test -all', ttl: 3600 }); f.plane.store.create('dnsRecord', { zoneId: f.zone.id, type: 'A', name: '@', value: '203.0.113.99', ttl: 3600 });
    const before = f.plane.store.list('dnsRecord'), proposal = mailDNSProposal(f.plane, f.zone); assert.ok(proposal.external); assert.equal(proposal.records.find(record => /^v=spf1/.test(record.value))?.status, 'conflict'); assert.ok(!proposal.records.some(record => record.name === 'mail._domainkey'));
    await assert.rejects(f.request('POST', `/email/domains/${f.zone.id}/records`, { review: true }), /external DNS/); assert.deepEqual(f.plane.store.list('dnsRecord'), before);
    const checks = await f.request('POST', `/email/domains/${f.zone.id}/check`); assert.equal(checks.mx, true); assert.equal(checks.spfRecordPresent, true); assert.equal(checks.spfPolicyEvaluated, false); assert.equal(checks.dkim, false); assert.equal(checks.reverseDNS, false); assert.equal(checks.externalDeliveryVerified, false);
  } finally { await f.close(); }
});
test('forwarders reject routing loops and mailbox collisions', async () => {
  const f = await fixture(); try {
    await mailbox(f); await f.request('POST', '/email/aliases', { zoneId: f.zone.id, address: 'support@school.test', destination: 'help@school.test' });
    await assert.rejects(f.request('POST', '/email/aliases', { zoneId: f.zone.id, address: 'help@school.test', destination: 'support@school.test' }), /loop/);
    await assert.rejects(f.request('POST', '/email/aliases', { zoneId: f.zone.id, address: 'alice@school.test', destination: 'help@school.test' }), /already/);
    await assert.rejects(f.request('POST', '/email/aliases', { zoneId: f.zone.id, address: '@school.test', destination: 'help@school.test' }), /loop/);
    await f.request('POST', '/email/aliases', { zoneId: f.zone.id, address: '@school.test', destination: 'alice@school.test' });
    await assert.rejects(f.request('DELETE', '/domains/' + f.zone.id), /retained mailboxes/); assert.ok(f.plane.store.get('domainZone', f.zone.id));
  } finally { await f.close(); }
});
test('submission is encrypted, idempotent and distinguishes acceptance from delivery; ambiguous sends are retained for review', async () => {
  const f = await fixture(); try {
    const box = await mailbox(f); ready(f, box.id); let calls = 0;
    f.plane.driver = { async mailReconcile() { return { fixture: true }; }, async mailClient({ request }) { calls++; assert.equal(request.message.text, 'Private student document'); return { status: 'submitted', deliveryVerified: false }; } };
    while (await f.plane.runNext()) {} ready(f, box.id);
    const attachment = await f.request('POST', `/email/mailboxes/${box.id}/uploads`, {}, { raw: Buffer.from('Private attachment'), filename: 'student.txt', contentType: 'text/plain' });
    const input = { to: ['bob@school.test'], text: 'Private student document', attachmentIds: [attachment.id] }, first = await f.request('POST', `/email/mailboxes/${box.id}/send`, input, { idempotencyKey: 'one-mail-submission' });
    const second = await f.request('POST', `/email/mailboxes/${box.id}/send`, input, { idempotencyKey: 'one-mail-submission' }); assert.equal(second.id, first.id); assert.ok(!JSON.stringify(first).includes(input.text));
    await f.plane.runNext(); assert.equal(calls, 1); const finished = f.plane.store.get('operation', first.id); assert.equal(finished.result.deliveryVerified, false); assert.equal(finished.state, 'succeeded'); assert.throws(() => f.plane.store.reveal(finished.input.messageRef)); assert.equal(f.plane.store.get('mailUpload', attachment.id), null);
    f.plane.driver.mailClient = async () => { const error = Error('SMTP acknowledgement lost'); error.partial = true; throw error; };
    const uncertain = await f.request('POST', `/email/mailboxes/${box.id}/send`, { to: ['bob@school.test'], text: 'Private student document' }); await f.plane.runNext(); const retained = f.plane.store.get('operation', uncertain.id); assert.equal(retained.state, 'recovery_required'); assert.ok(f.plane.store.reveal(retained.input.messageRef).includes(input.text));
  } finally { await f.close(); }
});
