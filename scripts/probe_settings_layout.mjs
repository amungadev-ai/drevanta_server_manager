import './generate-workspace-controller.mjs';
import { readFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';
import { ControlPlane } from '../server/control-plane.mjs';
import { createControlServer } from '../server/http.mjs';
import { createZip, inspectZip } from '../server/archive.mjs';

await mkdir('var/tests', { recursive: true });
const directory = await mkdtemp('var/tests/live-ui-'), deployments = [], errors = [];
const plane = new ControlPlane({ directory, websites: true, driver: { enabled: true,
  async deploy(context) { const pkg = JSON.parse(await readFile(join(context.root, 'package.json'), 'utf8')); assert.ok(pkg.name); deployments.push({ kind: context.source.kind, root: context.root, name: context.app.name }); return { container: 'test-container', image: 'test-image', url: context.app.hostname ? 'https://' + context.app.hostname : null, serving: context.app.hostname ? 'https_proxy' : 'private_only', publicationCommitted: !!context.app.hostname, healthVerifiedAt: new Date().toISOString() }; },
  async websitePrepare() { return { prepared: true }; },
  async websiteProvision(context) { return { container: context.website.type === 'static' ? null : 'drevanta-web-' + context.website.name, phpPort: context.website.type === 'static' ? null : 45001 }; },
  async websitePublish(context) { return { url: 'https://' + context.website.hostname }; },
  async websiteRemove() { return { removed: true }; },
  async websiteLifecycle() { return { state: 'running' }; },
  async websiteCommand() { return 'success'; },
  async websiteLogs() { return { access: ['test access line'], error: [] }; },
  async installService(context) { return { container: 'drevanta-' + context.entry.id, port: 45100 }; },
  async serviceLifecycle(context) { return { state: context.job.type === 'service.stop' ? 'stopped' : 'running' }; },
  async serviceUninstall() { return { removed: true }; },
  async servicePublish(context) { return { url: 'https://' + (context.hostname || context.service.hostname) }; },
  async serviceUnpublish() { return { removed: true }; },
  async configureConsole(hostname) { return { tls: true, url: 'https://' + hostname, certificate: 'test-cert', expiresAt: new Date(Date.now() + 80 * 86400e3).toISOString() }; },
  async ssh(context) { return { reconciled: true }; },
  async generateSshKey(input) {
    const raw = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), webcrypto.getRandomValues(new Uint8Array(32))]);
    return { privateKey: '-----BEGIN OPENSSH PRIVATE KEY-----\n' + raw.toString('base64') + '\n-----END OPENSSH PRIVATE KEY-----', publicKey: 'ssh-ed25519 ' + raw.toString('base64') + ' ' + (input.comment || input.type), fingerprint: 'SHA256:' + webcrypto.getRandomValues(new Uint8Array(24)).reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), ''), keyType: input.type };
  },
} });
await plane.initialize('owner', 'Live-prototype-test-password-123');
/* Production consoles serve TLS on the server IP, so the session cookie uses the __Host- name from the first sign-in. */
plane.options.publicURL = 'https://203.0.113.10';
plane.store.put('installation', { id: 'server', serverIP: '203.0.113.10', publicURL: 'https://203.0.113.10', preferredURL: 'https://203.0.113.10', domain: null, completedAt: new Date().toISOString() });
const server = createControlServer(plane); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const console = new VirtualConsole(); console.on('jsdomError', error => { if (error.type !== 'css parsing' && !error.message.includes('navigation')) errors.push(error.message); });
const dom = new JSDOM(await readFile('public/reference/prototype-v1.7.html', 'utf8'), { url: origin + '/#overview', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: console }), w = dom.window, d = w.document;
let sessionCookie;
w.fetch = async (url, options = {}) => { const response = await fetch(url, { ...options, headers: { ...options.headers, Origin: origin, ...(sessionCookie ? { Cookie: sessionCookie } : {}) } }); for (const cookie of response.headers.getSetCookie()) if (/^(?:__Host-)?drevanta_session=/.test(cookie)) sessionCookie = cookie.split(';')[0]; return response; };
const signedIn = await w.fetch(origin + '/api/v1/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'Live-prototype-test-password-123' }) }); assert.equal(signedIn.status, 200); assert.ok(sessionCookie);
 w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder; w.structuredClone = structuredClone; w.Blob = Blob; w.File = File; w.AbortSignal = AbortSignal; w.DecompressionStream = DecompressionStream; w.CompressionStream = CompressionStream;
Object.defineProperty(w, 'crypto', { value: webcrypto }); w.scrollTo = () => {}; w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} }); w.HTMLElement.prototype.scrollIntoView = () => {};
w.HTMLDialogElement.prototype.showModal = function () { this.open = true; }; w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event('close')); };
Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async () => {} } });
const manifest = JSON.parse(await readFile('src/generated/unified-manifest.json', 'utf8'));
const settle = async (predicate, label = 'expected state') => { for (let i = 0; i < 900; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('Did not reach ' + label + ': ' + (d.querySelector('.field-error')?.textContent || d.querySelector('.platform-error')?.textContent || d.querySelector('.toast.error')?.textContent || d.querySelector('#toast-region')?.textContent || '')); };
const click = selector => { const node = d.querySelector(selector); assert.ok(node, selector); node.click(); };
const action = name => click('#modal[open] [data-action="' + name + '"]');
const route = async hash => { w.history.replaceState(null, '', '#' + hash); w.dispatchEvent(new w.HashChangeEvent('hashchange')); await new Promise(resolve => setTimeout(resolve, 40)); };
const submit = form => form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
let native;
async function review(name, hostname) {
  action('wizard-next'); await settle(() => native.wizard()?.step === 1, 'configure step'); d.getElementById('deploy-name').value = name;
  action('wizard-next'); await settle(() => native.wizard()?.step === 2, 'address step');
  assert.equal(d.getElementById('automatic-url-preview').textContent.includes('example.com'), false);
  if (hostname) { const checkbox = d.getElementById('add-custom-domain'); checkbox.checked = true; checkbox.dispatchEvent(new w.Event('change', { bubbles: true })); d.getElementById('deploy-domain').value = hostname; }
  action('wizard-next'); await settle(() => native.wizard()?.step === 3, 'review step');
}
async function runDeployment() { const before = plane.store.list('operation').length; action('wizard-deploy'); await settle(() => plane.store.list('operation').length === before + 1, 'queued server deployment'); await plane.runNext(); await settle(() => d.querySelector('#modal h2')?.textContent === 'Deployment complete', 'observed successful deployment'); }
try {
  for (const script of manifest.scripts) w.eval(await readFile('public' + script.path, 'utf8'));
  for (const file of ['domains.js', 'mail-preview.js', 'console.js', 'applications.js', 'services.js', 'email.js', 'developer-access.js', 'live-workspace.js', 'platform.js']) w.eval(await readFile('public/workspace-enhancements/' + file, 'utf8'));
  await settle(() => !!d.querySelector('[data-platform-form=connect]'));
  await settle(() => d.getElementById('drevantaFirstRun').classList.contains('is-complete'));
  const connectForm = d.querySelector('[data-platform-form=connect]');
  connectForm.elements.endpoint.value = origin; connectForm.elements.username.value = 'owner'; connectForm.elements.password.value = 'Live-prototype-test-password-123';
  connectForm.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true }));
  await settle(() => w.DrevantaConnectedPlatform.connected());
  for (const tab of ['general', 'infrastructure', 'security', 'integrations', 'account']) {
    w.history.replaceState(null, '', '#settings/' + tab); w.dispatchEvent(new w.HashChangeEvent('hashchange'));
    await settle(() => d.querySelector('.set-grid') || d.querySelector('main'));
    await new Promise(r => setTimeout(r, 400));
    const main = d.querySelector('main');
    const grid = main.querySelector('.set-grid');
    const describe = host => [...host.children].map(node => (node.querySelector('h3,h2')?.textContent || node.className).slice(0, 40)).join(' | ');
    process.stdout.write('=== ' + tab + ' === ' + (grid ? 'MAIN[' + describe(grid.querySelector('.set-main')) + '] SIDE[' + describe(grid.querySelector('.set-side')) + ']' : 'NO-GRID') + '\n');
  }
  server.close(); plane.close(); await rm(directory, { recursive: true, force: true }); process.exit(0);
} catch (error) { process.stderr.write('ERR ' + error.message + '\n'); process.exit(1); }
