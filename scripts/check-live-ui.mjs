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
  const manifest = JSON.parse(await readFile('src/generated/unified-manifest.json', 'utf8'));
  for (const script of manifest.scripts) { const path = script.path.endsWith('/workspace-runtime.js') ? '/workspace-enhancements/workspace-controller.js' : script.path.endsWith('/file-system.js') ? '/workspace-enhancements/file-system-controller.js' : script.path.endsWith('/domain-model.js') ? '/workspace-enhancements/domain-model-controller.js' : script.path; w.eval(await readFile('public' + path, 'utf8')); }
  for (const file of ['domains.js', 'mail-preview.js', 'console.js', 'applications.js', 'services.js', 'developer-access.js', 'live-workspace.js', 'platform.js']) w.eval(await readFile('public/workspace-enhancements/' + file, 'utf8'));
  native = w.DrevantaWorkspaceController;
  await settle(() => w.DrevantaConnectedPlatform.connected() && d.documentElement.dataset.authState === 'ready' && !!d.querySelector('.live-server-status'), 'overview after sign-in');
  assert.equal(d.querySelector('[data-platform-form="connect"]'), null);
  assert.equal(w.localStorage.getItem('drevanta-token'), null);
  assert.equal(d.querySelectorAll('.metric-card').length, 0);
  assert.equal(d.querySelectorAll('.dashboard-lower > .panel').length, 2);
  assert.equal(d.querySelector('[data-page="applications"]').getAttribute('href'), '#projects');
  await route('monitoring');
  assert.equal(d.querySelectorAll('.live-metrics .panel').length, 3);
  assert.equal(d.querySelector('.monitoring-charts'), null);
  assert.equal(d.querySelector('.section-title .count-badge').textContent, '0');
  const monitoringHead = d.querySelector('.data-table thead').textContent;
  for (const column of ['Container', 'Type', 'CPU', 'Memory', 'Status']) assert.ok(monitoringHead.includes(column), 'monitoring table shows the ' + column + ' column');
  assert.equal(d.querySelector('.data-table tbody').textContent.trim(), 'No managed containers yet.');

  await route('projects');
  async function createProject(name) {
    click('main [data-live-action="create-project"]');
    const form = d.getElementById('live-create-project');
    form.elements.name.value = name;
    submit(form);
    await settle(() => d.querySelector('main h1')?.textContent === name && !d.getElementById('modal').open, 'project created');
    return plane.store.list('project').find(project => project.name === name).id;
  }
  const otherProject = await createProject('First project');
  await route('projects');
  const selectedProject = await createProject('Deployment project');
  click('main [data-live-action="project-new-app"]'); await settle(() => !!native.wizard());
  // Select the existing ZIP source control, then the original sample upload.
  click('#modal [data-action="deployment-source"][data-source="zip"]'); action('sample-project'); await settle(() => !!native.wizard()?.archive, 'ZIP inspected');
  const sample = native.sampleProjectFile(), sampleBytes = Buffer.from(await sample.arrayBuffer());
  await review('native-zip-backend', 'test-app.billucsolutions.co.ke'); await runDeployment();
  assert.equal(deployments[0].kind, 'zip');
  assert.equal(plane.store.list('application')[0].projectId, selectedProject); assert.equal(plane.store.list('application')[0].hostname, 'test-app.billucsolutions.co.ke');
  click('#modal [data-live-action="manage-app"]'); await settle(() => !!d.querySelector('.app-detail-header'), 'original application details'); assert.equal(d.querySelector('.platform-form'), null);
  assert.equal(d.querySelector('main .back-link').getAttribute('href'), '#projects/' + selectedProject);
  await route('projects/' + otherProject);
  assert.equal(d.querySelector('.app-card'), null);
  await route('projects/' + selectedProject);
  assert.equal(d.querySelectorAll('.app-card').length, 1);
  await route('applications/' + plane.store.list('application')[0].id + '/environment'); click('[data-action="add-env"]'); await settle(() => !!d.getElementById('env-form')); const environment = d.getElementById('env-form'); environment.elements.key.value = 'SCHOOL_SECRET'; environment.elements.value.value = 'Native-private-secret-123'; submit(environment);
  await settle(() => plane.store.list('application')[0].env.some(item => item.key === 'SCHOOL_SECRET') && !d.getElementById('modal').open, 'protected environment saved'); assert.equal(d.querySelector('main').textContent.includes('Native-private-secret-123'), false); assert.equal([...Array(w.localStorage.length)].map((_, i) => w.localStorage.getItem(w.localStorage.key(i))).join('').includes('Native-private-secret-123'), false);
  await route('files'); assert.ok(d.querySelector('.fm-layout')); assert.equal(d.querySelector('main .platform-workspace'), null);
  const upload = d.getElementById('fm-upload'); Object.defineProperty(upload, 'files', { value: [sample], configurable: true }); upload.dispatchEvent(new w.Event('change', { bubbles: true }));
  await settle(() => plane.store.list('fileArchive').length === 1 && !!d.querySelector('#modal [data-action="fm-extract"]'), 'File Manager ZIP stored on server'); native.closeModal(); await w.DrevantaConnectedPlatform.refresh(); await route('files'); click('main [data-action="fm-extract"]'); await settle(() => !!d.getElementById('fm-extract-form')); submit(d.getElementById('fm-extract-form'));
  await settle(() => !!d.querySelector('#modal [data-live-action="deploy-folder"]'), 'server archive extraction'); click('#modal [data-live-action="deploy-folder"]'); await settle(() => native.wizard()?.source === 'folder', 'original folder deployment wizard');
  await review('native-folder-backend'); await runDeployment(); assert.equal(deployments[1].kind, 'folder'); assert.ok(plane.store.list('application').find(app => app.name === 'native-folder-backend').folderPath.startsWith('project'));
  native.closeModal(); await route('files'); const folderApp = plane.store.list('application').find(app => app.name === 'native-folder-backend'); const folderPath = plane.workspace(folderApp.id) + '/' + folderApp.folderPath; const folderButton = d.querySelector('[data-action="fm-open"][data-path="' + plane.workspace(folderApp.id) + '"]'); assert.ok(folderButton); folderButton.click(); await settle(() => !!d.querySelector('[data-action="fm-open"]')); await route('files'); const folders=native.state.fileManager.entries.filter(entry=>entry.kind==='folder'&&folderPath.startsWith(entry.path)&&entry.path!==plane.workspace(folderApp.id)).sort((a,b)=>a.path.length-b.path.length); for(const folder of folders){ const button=d.querySelector('[data-action="fm-open"][data-path="'+folder.path+'"]'); if(button){button.click();await new Promise(resolve=>setTimeout(resolve,80));} } await settle(() => !!d.querySelector('[data-live-action="edit-file"]')); click('[data-live-action="edit-file"]'); await settle(() => !!d.getElementById('live-project-file')); assert.ok(d.getElementById('live-project-file').elements.content.value); native.closeModal();
  const githubEntries = inspectZip(sampleBytes).entries, prefix = githubEntries.find(entry => entry.name.endsWith('package.json')).name.replace(/package.json$/, '');
  const githubBytes = createZip(githubEntries.filter(entry => entry.name.startsWith(prefix) && entry.name.length > prefix.length).map(entry => ({ ...entry, name: entry.name.slice(prefix.length) })));
  plane.github.publicConfig = () => ({ status: 'connected', appId: '1', installationId: '2' }); plane.github.repositories = async () => [{ name: 'school-owner/school-api', private: true, defaultBranch: 'main' }]; plane.github.branches = async () => ['main', 'release/school']; plane.github.archive = async () => ({ bytes: githubBytes, repository: 'school-owner/school-api', commit: 'b'.repeat(40) }); plane.github.status = async () => {};
  await w.DrevantaConnectedPlatform.refresh(); await route('projects/' + selectedProject); click('main [data-live-action="project-new-app"]'); await settle(() => !!d.querySelector('[data-repo="school-owner/school-api"]'), 'authorized repositories'); click('[data-repo="school-owner/school-api"]'); await settle(() => [...d.getElementById('deploy-branch').options].some(option => option.value === 'release/school'), 'real branches'); assert.equal(d.querySelector('#modal').textContent.includes('my-workspace/'), false);
  await review('native-github-backend'); await runDeployment(); assert.equal(deployments[2].kind, 'github');
  // Websites: the server-backed page replaces the prototype samples end to end.
  await route('websites'); await settle(() => d.querySelector('main').textContent.includes('Create website') && !d.querySelector('main').textContent.includes('sample records'), 'websites page is server-backed');
  click('main [data-live-action="website-create"]'); await settle(() => !!d.getElementById('website-create-form'), 'website creation modal');
  const websiteForm = d.getElementById('website-create-form'); websiteForm.elements.name.value = 'live-site'; websiteForm.elements.type.value = 'static'; websiteForm.elements.type.dispatchEvent(new w.Event('change', { bubbles: true })); submit(websiteForm);
  await settle(() => plane.store.list('website').length === 1, 'website operation queued'); await plane.runNext(); await w.DrevantaConnectedPlatform.refresh();
  await settle(() => d.querySelector('main').textContent.includes('live-site') && d.querySelector('main').textContent.includes('Ready'), 'website listed after provisioning');
  await route('websites/' + plane.store.list('website')[0].id); await settle(() => d.querySelector('main').textContent.includes('Danger zone'), 'website detail page');
  await route('services'); await settle(() => d.querySelector('main').textContent.includes('Install n8n') && !d.querySelector('main').textContent.includes('MinIO'), 'services catalogue is real');
  click('main [data-live-action="service-install"][data-id="n8n"]'); await settle(() => plane.store.list('service').length === 1, 'service install queued'); await plane.runNext(); await w.DrevantaConnectedPlatform.refresh();
  await settle(() => d.querySelector('main').textContent.includes('Running · drevanta-n8n'), 'service card shows running state');
  /* Settings → Server address: the onboarding IP → custom domain switch. */
  await route('settings/general'); await settle(() => d.querySelector('.live-address-note'), 'general address pointer');
  assert.equal([...d.querySelectorAll('.workspace-settings-grid h3')].some(node => node.textContent === 'Custom domains'), false, 'General manages workspace identity only; application domains live in Domains & DNS');
  await route('settings/infrastructure'); await settle(() => d.querySelector('.live-server-address [data-platform-form=platform-domain]'), 'server address panel');
  assert.ok(d.querySelector('.live-server-address').textContent.includes('Server address'));
  assert.equal(d.querySelector('.live-server-address [data-platform-action=platform-domain-revert]'), null, 'no revert offer while the console uses the server IP');
  const installation = plane.store.get('installation', 'server');
  plane.options.resolve4 = async () => [installation.serverIP];
  const addressForm = d.querySelector('[data-platform-form=platform-domain]');
  addressForm.elements.domain.value = 'console.example.com';
  submit(addressForm);
  await settle(() => plane.store.list('operation').some(op => op.type === 'platform.domain'), 'platform domain job queued');
  await plane.runNext();
  await settle(() => plane.store.get('installation', 'server').preferredURL === 'https://console.example.com', 'platform domain job ran');
  await settle(() => d.querySelector('.live-server-address [data-platform-action=platform-domain-revert]'), 'panel shows the connected domain');
  assert.equal(plane.options.publicURL, 'https://console.example.com');
  click('.live-server-address [data-platform-action=platform-domain-revert]');
  await settle(() => d.querySelector('.live-server-address [data-platform-form=platform-domain]') && !d.querySelector('.live-server-address [data-platform-action=platform-domain-revert]'), 'reverted to the server IP');
  assert.equal(plane.store.get('installation', 'server').preferredURL, 'https://203.0.113.10');
  assert.equal(d.querySelector('[data-platform-form=platform-domain] [type=submit]').textContent, 'Add custom address', 'IP mode button copy');
  /* Realtime: closing the operation dialog early must still update the page. */
  const reconnectForm = d.querySelector('[data-platform-form=platform-domain]');
  reconnectForm.elements.domain.value = 'console2.example.com';
  submit(reconnectForm);
  await settle(() => plane.store.list('operation').filter(op => op.type === 'platform.domain').length === 2, 'reconnect queued');
  await settle(() => d.querySelector('dialog[open] [data-platform-action=close-dialog]'), 'reconnect dialog');
  d.querySelector('dialog[open] [data-platform-action=close-dialog]').click();
  await plane.runNext();
  process.stderr.write('PROBE audits: ' + JSON.stringify(plane.store.audits().slice(-4).map(a => a.action)) + '\n');
  await settle(() => d.querySelector('.live-server-address [data-platform-action=platform-domain-revert]'), 'panel updated without a manual refresh after closing the dialog');
  assert.equal(plane.store.get('installation', 'server').preferredURL, 'https://console2.example.com');
  assert.equal(d.querySelector('[data-platform-form=platform-domain] [type=submit]').textContent, 'Replace domain', 'domain mode button copy');
  click('.live-server-address [data-platform-action=platform-domain-revert]');
  await settle(() => !d.querySelector('.live-server-address [data-platform-action=platform-domain-revert]'), 'reverted to the IP again');
  /* Developer access: the shared prototype tab — tokens and SSH keys. */
  await route('settings/api'); await settle(() => d.querySelector('.dev-access-root .dev-seg'), 'developer access tab renders');
  assert.ok(d.querySelector('.dev-access-root').textContent.includes('Two ways in: scoped API tokens drive automation, SSH keys drive the shell.'));
  assert.equal([...d.querySelectorAll('main .panel h3')].some(node => node.textContent === 'Workspace API tokens'), false, 'the demo token panel is gone');
  const devClick = action => { const element = d.querySelector('#modal [data-dev-action="' + action + '"]') || d.querySelector('.dev-access-root [data-dev-action="' + action + '"]'); assert.ok(element, 'dev action ' + action); element.click(); };
  /* Create a workspace token through the dialog; the secret is shown once. */
  devClick('token-create'); await settle(() => !!d.querySelector('[data-dev-form=dev-token]'), 'create token dialog');
  const tokenForm = d.querySelector('[data-dev-form=dev-token]');
  tokenForm.elements.name.value = 'Journey workspace token';
  tokenForm.elements.days.value = '7';
  devClick('token-submit');
  await settle(() => !!d.querySelector('[data-dev-secret]'), 'show-once secret');
  const secret = d.querySelector('[data-dev-secret]').textContent; assert.ok(secret.startsWith('dv_agent_'));
  devClick('modal-close');
  await settle(() => plane.store.list('credential').filter(item => item.kind === 'agent' && !item.revokedAt).length === 1, 'workspace token stored');
  await settle(() => !!d.querySelector('.dev-access-root [data-dev-action=token-revoke]'), 'token row rendered');
  /* Workspace tokens see every project: the API proves it with the shown secret. */
  const workspaceGet = await fetch(origin + '/api/v1/applications', { headers: { Authorization: 'Bearer ' + secret } });
  assert.equal(workspaceGet.status, 200, 'workspace token reads across projects');
  devClick('token-revoke'); await settle(() => !!d.querySelector('#modal [data-dev-action=confirm-accept]'), 'revoke confirmation');
  d.querySelector('#modal [data-dev-action=confirm-accept]').click();
  await settle(() => plane.store.list('credential').every(item => item.kind !== 'agent' || item.revokedAt), 'token revoked');
  await settle(() => !!d.querySelector('.dev-access-root [data-dev-action=show-revoked]'), 'revoked footer link');
  devClick('show-revoked');
  await settle(() => !!d.querySelector('.dev-access-root [data-dev-action=token-delete]'), 'delete offered for revoked token');
  devClick('token-delete'); await settle(() => !!d.querySelector('#modal [data-dev-action=confirm-accept]'), 'delete confirmation');
  d.querySelector('#modal [data-dev-action=confirm-accept]').click();
  await settle(() => plane.store.list('credential').every(item => item.kind !== 'agent'), 'revoked token record deleted');
  /* SSH manager: connection template, tabs, paste with live format feedback, authorize/deauthorize. */
  d.querySelector('.dev-access-root [data-dev-action=seg][data-dev-pane=ssh]').click();
  await settle(() => d.querySelector('.dev-access-root [data-dev-pane-ssh]')?.classList.contains('active'), 'ssh pane opens');
  assert.ok(d.querySelector('.dev-access-root [data-dev-pane-ssh]').textContent.includes('Connection template'));
  assert.ok(d.querySelector('.dev-access-root [data-dev-pane-ssh]').textContent.includes('no root · no sudo · no docker'));
  devClick('ssh-paste'); await settle(() => !!d.querySelector('[data-dev-form=dev-ssh-paste]'), 'paste dialog');
  const pasteForm = d.querySelector('[data-dev-form=dev-ssh-paste]');
  const rawKey = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), webcrypto.getRandomValues(new Uint8Array(32))]);
  pasteForm.elements.publicKey.value = 'not-a-key';
  pasteForm.elements.publicKey.dispatchEvent(new w.Event('input', { bubbles: true }));
  await settle(() => d.querySelector('[data-dev-fmt]')?.classList.contains('err'), 'live format rejection');
  pasteForm.elements.publicKey.value = 'ssh-ed25519 ' + rawKey.toString('base64') + ' journey@test';
  pasteForm.elements.publicKey.dispatchEvent(new w.Event('input', { bubbles: true }));
  await settle(() => d.querySelector('[data-dev-fmt]')?.classList.contains('ok'), 'live format acceptance');
  pasteForm.elements.name.value = 'Journey laptop';
  devClick('ssh-paste-submit');
  await settle(() => plane.store.list('sshKey').some(key => key.name === 'Journey laptop' && key.authorized !== false), 'ssh key stored');
  await plane.runNext();
  await w.DrevantaConnectedPlatform.refresh();
  await settle(() => d.querySelector('.dev-access-root [data-dev-pane-ssh]')?.textContent.includes('Journey laptop'), 'ssh panel shows the pasted key');
  await settle(() => !!d.querySelector('.dev-access-root [data-dev-action=key-deauthorize]'), 'deauthorize offered');
  devClick('key-deauthorize');
  await settle(() => plane.store.list('sshKey').every(key => key.authorized === false), 'key deauthorized');
  await plane.runNext();
  await w.DrevantaConnectedPlatform.refresh();
  await settle(() => !!d.querySelector('.dev-access-root [data-dev-action=key-authorize]'), 'authorize offered after deauthorize');
  devClick('key-authorize');
  await settle(() => plane.store.list('sshKey').every(key => key.authorized !== false), 'key reauthorized');
  await plane.runNext();
  await w.DrevantaConnectedPlatform.refresh();
  /* Generate a pair on the server; the private half is shown once and downloadable. */
  w.URL.createObjectURL = () => 'blob:journey'; w.URL.revokeObjectURL = () => {};
  devClick('ssh-generate'); await settle(() => !!d.querySelector('[data-dev-form=dev-ssh-generate]'), 'generate dialog');
  const genForm = d.querySelector('[data-dev-form=dev-ssh-generate]');
  genForm.elements.name.value = 'ci-deploy';
  devClick('ssh-generate-submit');
  await settle(() => plane.store.list('sshKeyPair').length === 1, 'pair generated');
  await plane.runNext();
  try { await settle(() => !!d.querySelector('#modal .dev-conn-mini'), 'pair result modal'); }
  catch (e) { process.stderr.write('PAIR-MODAL: open=' + d.getElementById('modal')?.open + ' watch=' + JSON.stringify(w.__devWatch || null) + ' started=' + (w.__refreshStarted || 0) + ' done=' + (w.__refreshDone || 0) + ' phase=' + (w.__loadPhase || '-') + '\n'); throw e; }
  assert.ok(d.querySelector('#modal').textContent.includes('ssh -i ~/.ssh/ci-deploy'));
  devClick('modal-close');
  await settle(() => !!d.querySelector('.dev-access-root [data-dev-action=pair-download]'), 'private keys row offered');
  devClick('pair-download');
  await settle(() => plane.store.list('sshKey').some(key => key.source === 'generated' && key.pairId), 'generated public half registered');
  devClick('key-deauthorize');
  await settle(() => plane.store.list('sshKey').every(key => key.authorized === false || !key.pairId), 'generated key deauthorized');
  await plane.runNext();
  devClick('pair-delete'); await settle(() => !!d.querySelector('#modal [data-dev-action=confirm-accept]'), 'pair delete confirmation');
  d.querySelector('#modal [data-dev-action=confirm-accept]').click();
  await settle(() => plane.store.list('sshKeyPair').length === 0 && plane.store.list('sshKey').length === 1 && !plane.store.list('sshKey')[0].pairId, 'pair deleted with its public half');
  await plane.runNext();
  /* Security hands SSH over with a pointer. */
  await route('settings/security'); await settle(() => [...d.querySelectorAll('main .mini-note')].some(node => node.textContent.includes('SSH access moved')), 'security pointer');
  assert.equal([...d.querySelectorAll('.security-item h3')].some(node => node.textContent === 'SSH keys'), false, 'SSH card removed from Security');
  /* Tokens are a real access path: bearer auth without cookies or Origin. */
  const tokenCreate = await fetch(origin + '/api/v1/tokens', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: sessionCookie, Origin: origin, 'Idempotency-Key': 'ui-token-journey' }, body: JSON.stringify({ name: 'Journey agent', scopes: ['apps:read'], projectIds: [plane.store.list('project')[0].id], days: 7 }) });
  assert.equal(tokenCreate.status, 201, 'token created');
  const { token } = await tokenCreate.json();
  assert.ok(/^dv_agent_/.test(token), 'secret returned once');
  const bearerGet = await fetch(origin + '/api/v1/applications', { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(bearerGet.status, 200, 'bearer token works without Origin or cookies');
  const denied = await fetch(origin + '/api/v1/applications', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': 'ui-token-denied' }, body: JSON.stringify({ name: 'Nope', projectId: plane.store.list('project')[0].id }) });
  assert.equal(denied.status, 403, 'apps:read token cannot create applications');
  const anon = await fetch(origin + '/api/v1/applications');
  assert.equal(anon.status, 401, 'anonymous API access stays closed');
  assert.deepEqual(errors, []); process.stdout.write('Passed original connected UI: compact overview, measured monitoring, project-scoped application wizard, ZIP/folder/GitHub API jobs, protected environment, server File Manager extraction and file editing, the server-address IP→domain→IP switch with realtime updates after closing the dialog, the Developer access prototype tab (workspace tokens with show-once secrets and record deletion, SSH paste with live format validation, deauthorize/reauthorize, server-side key-pair generation with a downloadable private half), and scoped bearer access. Host execution uses a test adapter here.\n');
} finally { w.dispatchEvent(new w.Event('pagehide')); dom.window.close(); await new Promise(resolve => server.close(resolve)); plane.close(); await rm(directory, { recursive: true, force: true }); }
