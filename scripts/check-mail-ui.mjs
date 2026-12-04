import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { webcrypto } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';
import { ControlPlane } from '../server/control-plane.mjs';
import { createControlServer } from '../server/http.mjs';
import { authenticate } from '../server/security.mjs';
import './build-mail-client.mjs';

await mkdir('var/tests', { recursive: true }); const directory = await mkdtemp('var/tests/mail-ui-'), errors = [];
const plane = new ControlPlane({ directory, serverIP: '203.0.113.20' });
await plane.initialize('owner', 'Owner-mail-ui-password-123'); const login = await plane.login('owner', 'Owner-mail-ui-password-123'), actor = authenticate(plane.store, login.token); let serial = 0, selectedMessage, submitted;
const request = async (method, path, input = {}, extra = {}) => (await plane.handle(actor, method, path, input, { idempotencyKey: 'mail-ui-setup:' + ++serial, ...extra })).body;
const domain = await request('POST', '/domains', { name: 'school.test', dnsMode: 'external' });
plane.driver = {
  async mailReconcile() { const service = plane.store.get('setting', 'mail'); for (const box of plane.store.list('mailbox')) plane.store.put('mailbox', { ...box, state: box.disabled ? 'disabled' : 'ready', appliedPasswordRef: box.passwordRef }); plane.store.put('setting', { ...service, state: plane.store.list('mailbox').length ? 'ready' : 'configured' }); return { fixture: true }; },
  async mailClient({ request }) {
    if (request.action === 'folders') return { ok: true, folders: [{ name: 'INBOX', messages: 1, unread: 1 }, { name: 'Sent', messages: 0, unread: 0 }] };
    if (request.action === 'list') return { ok: true, messages: [{ uid: 7, uidValidity: '9', folder: 'INBOX', subject: '<img src=x onerror=alert(1)> School', from: 'Parent <parent@school.test>', date: 'Today', seen: false, starred: false }], total: 1, limit: 50 };
    if (request.action === 'get') { selectedMessage = request.uid; return { ok: true, subject: 'School message', from: 'Parent <parent@school.test>', to: 'office@school.test', date: 'Today', text: '<script>window.mailXss=true</script>Safe plain content', attachments: [{ part: 0, filename: 'student.txt', size: 7 }] }; }
    if (request.action === 'send' || request.action === 'draft') { submitted = request; return { ok: true, status: 'submitted', sentCopySaved: true, deliveryVerified: false }; }
    return { ok: true, updated: true };
  }
};
const server = createControlServer(plane); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); const origin = 'http://127.0.0.1:' + server.address().port; let cookie, dom, mail;
const virtualConsole = new VirtualConsole(); virtualConsole.on('jsdomError', error => { if (error.type !== 'css parsing' && !error.message.includes('navigation')) errors.push(error.message); });
function prepare(dom) {
  const w = dom.window;
  w.fetch = async (url, options = {}) => { const response = await fetch(new URL(url, origin), { ...options, headers: { ...options.headers, Origin: origin, ...(cookie ? { Cookie: cookie } : {}) } }); for (const value of response.headers.getSetCookie()) if (value.startsWith('drevanta_session=')) cookie = value.split(';')[0]; return response; };
  Object.assign(w, { TextEncoder, TextDecoder, structuredClone, Blob, File, AbortSignal, DecompressionStream, CompressionStream }); Object.defineProperty(w, 'crypto', { value: webcrypto }); w.scrollTo = () => {}; w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }); w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLDialogElement.prototype.showModal = function () { this.open = true; }; w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event('close')); }; Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async () => {} } });
  return [w, w.document];
}
async function settle(predicate, label) { for (let i = 0; i < 700; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error(label + ': ' + (dom?.window.document.querySelector('[data-mail-error]')?.textContent || 'state not reached')); }
let working = false; const worker = setInterval(async () => { if (!working) { working = true; try { await plane.runNext(); } finally { working = false; } } }, 25);
try {
  dom = new JSDOM(await readFile('public/reference/prototype-v1.7.html', 'utf8'), { url: origin + '/#domains/' + domain.zone.id, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole }); const [w, d] = prepare(dom);
  await w.fetch(origin + '/api/v1/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'Owner-mail-ui-password-123' }) });
  const manifest = JSON.parse(await readFile('src/generated/unified-manifest.json', 'utf8'));
  for (const item of manifest.scripts) { const path = item.path.endsWith('/workspace-runtime.js') ? '/workspace-enhancements/workspace-controller.js' : item.path.endsWith('/domain-model.js') ? '/workspace-enhancements/domain-model-controller.js' : item.path.endsWith('/file-system.js') ? '/workspace-enhancements/file-system-controller.js' : item.path; w.eval(await readFile('public' + path, 'utf8')); }
  for (const file of ['domains.js', 'mail-preview.js', 'console.js', 'applications.js', 'services.js', 'email.js', 'live-workspace.js', 'platform.js']) w.eval(await readFile('public/workspace-enhancements/' + file, 'utf8'));
  await settle(() => d.documentElement.dataset.authState === 'ready' && w.DrevantaConnectedPlatform.connected(), 'native console connected');
  const click = selector => { const node = d.querySelector(selector); assert.ok(node, selector); node.click(); }, submit = form => form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  click('[data-action="domain-zone-tab"][data-value="email"]'); await settle(() => d.querySelector('[data-mail-action="configure"]'), 'native Email tab');
  assert.equal(d.querySelector('.mail-feature'), null); assert.equal(d.querySelectorAll('.mailbox-row').length, 0); assert.ok(d.querySelector('.email-layout')); assert.ok(!d.querySelector('main').textContent.includes('hello@school.test'));
  click('[data-mail-action="configure"]'); const configure = d.getElementById('live-mail-config'); assert.ok(configure); configure.elements.hostname.value = 'mail.school.test'; submit(configure);
  await settle(() => plane.store.get('setting', 'mail')?.state === 'configured' && d.querySelector('#modal').textContent.includes('succeeded'), 'configuration job observed'); w.DrevantaWorkspaceController.closeModal(); await w.DrevantaConnectedPlatform.refresh(); await new Promise(resolve => setTimeout(resolve, 80));
  click('[data-action="mail-create"]'); const create = d.getElementById('live-mail-create'); assert.ok(create.elements.projectId.textContent.includes('created with this mailbox')); create.elements.address.value = 'office@school.test'; create.elements.password.value = 'Mailbox-ui-private-password-123'; submit(create);
  await settle(() => plane.store.list('mailbox')[0]?.state === 'ready' && d.querySelector('#modal').textContent.includes('succeeded'), 'mailbox created'); w.DrevantaWorkspaceController.closeModal(); await w.DrevantaConnectedPlatform.refresh();
  const box = plane.store.list('mailbox')[0], project = plane.store.list('project')[0]; assert.equal(plane.store.list('project').length, 1); assert.equal(box.projectId, project.id); const app = await request('POST', '/applications', { projectId: project.id, name: 'School API' }); await w.DrevantaConnectedPlatform.refresh(); assert.equal(d.querySelectorAll('.mailbox-row').length, 1); assert.ok(d.querySelector('.mailbox-row').textContent.includes('office@school.test'));
  let opened; w.open = (...args) => { opened = args; }; click('[data-open-mailbox]'); assert.ok(opened[0].startsWith(origin + '/mail/?mailbox=' + box.id)); assert.ok(opened[2].includes('noopener'));
  click('[data-mail-action="manage"]'); click('[data-mail-action="binding"]'); const bind = d.getElementById('live-mail-binding'); bind.elements.appId.value = app.id; submit(bind); await settle(() => plane.store.get('application', app.id).bindings.some(item => item.kind === 'mailbox'), 'real application SMTP binding');
  await settle(() => !d.getElementById('modal').open, 'binding dialog closed'); click('[data-mail-action="manage"]'); click('[data-mail-action="credentials"]'); await settle(() => d.querySelector('[data-ephemeral-token]')?.textContent.includes('Mailbox-ui-private-password-123'), 'private connection details'); w.DrevantaWorkspaceController.closeModal(); assert.ok(!d.querySelector('[data-ephemeral-token]')?.textContent.includes('Mailbox-ui-private-password-123'));
  for (const storage of [w.localStorage, w.sessionStorage]) { const text = Array.from({ length: storage.length }, (_, index) => storage.getItem(storage.key(index))).join(''); assert.ok(!text.includes('Mailbox-ui-private-password-123')); }
  mail = new JSDOM(await readFile('public/mail/index.html', 'utf8'), { url: origin + '/mail/?mailbox=' + box.id, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole }); const [mw, md] = prepare(mail); mw.eval(await readFile('public/workspace-enhancements/mail-client.js', 'utf8'));
  await settle(() => md.querySelector('[data-uid="7"]'), 'actual Mail API inbox'); assert.equal(md.querySelector('#mail-message-list img'), null); assert.ok(md.querySelector('.top small').textContent.includes('office@school.test'));
  md.querySelector('[data-uid="7"]').click(); await settle(() => md.querySelector('.mail-message-text'), 'plain message reader'); assert.equal(selectedMessage, 7); assert.ok(md.querySelector('.mail-message-text').textContent.includes('<script>')); assert.equal(md.querySelector('.reader script'), null); assert.equal(mw.mailXss, undefined); assert.ok(md.querySelector('.mail-attachments a').href.includes('/api/v1/email/mailboxes/'));
  await new Promise(resolve => setTimeout(resolve, 60)); md.querySelector('[data-mail-client="compose"]').click(); const compose = md.getElementById('mail-compose-form'); assert.ok(compose); compose.elements.to.value = 'parent@school.test'; compose.elements.subject.value = 'School update'; compose.elements.text.value = 'Native mail UI fixture'; await new Promise(resolve => setTimeout(resolve, 20)); compose.dispatchEvent(new mw.Event('submit', { bubbles: true, cancelable: true }));
  await settle(() => submitted?.action === 'send' && md.querySelector('.hint').textContent.includes('External recipient delivery is not verified'), 'observed submission'); assert.equal(submitted.message.text, 'Native mail UI fixture');
  assert.deepEqual(errors, []); console.log('Passed native Email UI/API flows: optional service setup, real mailbox records without demo accounts, application binding, ephemeral credentials, secure new-tab Mail, API inbox, safe plain-text reader, attachment URLs and observed SMTP submission. Mail transport is an explicit fixture in this UI test.');
} finally { clearInterval(worker); while (working) await new Promise(resolve => setTimeout(resolve, 10)); for (const instance of [mail, dom]) { instance?.window.dispatchEvent(new instance.window.Event('pagehide')); instance?.window.close(); } await new Promise(resolve => server.close(resolve)); plane.close(); await rm(directory, { recursive: true, force: true }); }
