/* Dump the current Settings page DOM skeleton per tab (live workspace). */
import { readFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { ControlPlane } from '../server/control-plane.mjs';
import { createControlServer } from '../server/http.mjs';
import { AIProviders } from '../server/ai.mjs';

await mkdir('var/tests', { recursive: true });
const directory = await mkdtemp('var/tests/settings-probe-');
const plane = new ControlPlane({ directory, ai: new AIProviders(), sshHome: join(directory, 'ssh-home'), sshAccount: 'drevanta-ssh' });
await mkdir(join(directory, 'ssh-home'), { recursive: true });
await plane.initialize('owner', 'Probe-password-123');
const server = createControlServer(plane); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;

const manifest = JSON.parse(await readFile('src/generated/unified-manifest.json', 'utf8'));
const console_ = new VirtualConsole();
const dom = new JSDOM(await readFile('public/reference/prototype-v1.7.html', 'utf8'), { url: origin + '/#overview', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: console_ });
const w = dom.window, d = w.document;
let sessionCookie;
w.fetch = async (url, options = {}) => { const response = await fetch(url, { ...options, headers: { ...options.headers, Origin: origin, ...(sessionCookie ? { Cookie: sessionCookie } : {}) } }); for (const cookie of response.headers.getSetCookie()) if (/drevanta_session=/.test(cookie)) sessionCookie = cookie.split(';')[0]; return response; };
w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder; w.structuredClone = structuredClone; w.Blob = Blob; w.AbortSignal = AbortSignal;
Object.defineProperty(w, 'crypto', { value: (await import('node:crypto')).webcrypto });
w.scrollTo = () => {}; w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event('close')); };
for (const script of manifest.scripts) w.eval(await readFile('public' + (script.path.endsWith('/workspace-runtime.js') ? '/workspace-enhancements/workspace-controller.js' : script.path.endsWith('/domain-model.js') ? '/workspace-enhancements/domain-model-controller.js' : script.path.endsWith('/file-system.js') ? '/workspace-enhancements/file-system-controller.js' : script.path), 'utf8'));
for (const file of ['domains.js', 'mail-preview.js', 'console.js', 'applications.js', 'services.js', 'developer-access.js', 'live-workspace.js', 'platform.js']) w.eval(await readFile('public/workspace-enhancements/' + file, 'utf8'));
const settle = async p => { for (let i = 0; i < 300; i++) { if (p()) return; await new Promise(r => setTimeout(r, 15)); } };
await settle(() => w.DrevantaConnectedPlatform.connected());
process.stdout.write('AFTER-BOOT called=' + (w.__realignCalled || 0) + ' live=' + !!w.DrevantaLiveWorkspace + '\n');
for (const tab of ['general', 'infrastructure', 'security', 'integrations', 'account']) {
  w.history.replaceState(null, '', '#settings/' + tab);
  w.dispatchEvent(new w.HashChangeEvent('hashchange'));
  await new Promise(r => setTimeout(r, 250));
  await settle(() => d.querySelector('main')?.textContent.length > 50);
  const main = d.querySelector('main');
  const setGrid = main.querySelector('.set-grid');
  const wsGrid = main.querySelector('.workspace-settings-grid');
  const prefix = 'CALLED=' + (w.__realignCalled || 0) + ' route=' + (w.__realignRoute || '-') + ' err=' + (w.__realignError || '-') + ' | WS-GRID:' + (wsGrid ? 'yes children=' + wsGrid.children.length + ' classes=' + wsGrid.className : 'NO') + ' | ' + (setGrid ? 'SET-GRID main=' + setGrid.querySelector('.set-main')?.children.length + ' side=' + setGrid.querySelector('.set-side')?.children.length + '\n' : 'NO-SET-GRID\n');
  const skeleton = prefix + [...main.querySelectorAll('h1,h2,h3,.panel,.settings-section,.info-strip,.field,.setting-line,button')].slice(0, 40)
    .map(node => `${node.tagName.toLowerCase()}${node.className ? '.' + String(node.className).split(' ').join('.') : ''}: ${(node.textContent || '').trim().slice(0, 60).replace(/\s+/g, ' ')}`).join('\n');
  process.stdout.write(`\n===== ${tab} =====\n${skeleton}\n`);
}
server.close(); plane.close(); await rm(directory, { recursive: true, force: true }); process.exit(0);
