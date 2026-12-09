import { readFile, mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { webcrypto } from 'node:crypto';
import { JSDOM, VirtualConsole } from 'jsdom';
import { ControlPlane } from '../server/control-plane.mjs';
import { createControlServer } from '../server/http.mjs';

await mkdir('var/tests', { recursive: true });
const directory = await mkdtemp('var/tests/settings-dump-'), plane = new ControlPlane({ directory });
await plane.initialize('owner', 'Settings-dump-password-123');
const server = createControlServer(plane); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const address = 'http://127.0.0.1:' + server.address().port;
const original = await readFile('public/reference/prototype-v1.7.html', 'utf8'), manifest = JSON.parse(await readFile('src/generated/unified-manifest.json', 'utf8'));
const console_ = new VirtualConsole();
const dom = new JSDOM(original, { url: address + '/#settings/infrastructure', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: console_ }), w = dom.window, document = w.document;
w.fetch = fetch; w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder; w.structuredClone = structuredClone; w.Blob = Blob; w.File = File; w.AbortSignal = AbortSignal;
Object.defineProperty(w, 'crypto', { value: webcrypto });
w.scrollTo = () => {}; w.matchMedia = query => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }); w.HTMLElement.prototype.scrollIntoView = () => {};
w.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
w.HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new w.Event('close')); };
const settle = async predicate => { for (let attempt = 0; attempt < 100; attempt++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 15)); } throw Error('UI did not reach the expected state.'); };
const submit = (name, values) => { const form = document.querySelector(`[data-platform-form="${name}"]`); for (const [key, value] of Object.entries(values)) form.elements.namedItem(key).value = value; form.dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })); };
try {
  for (const script of manifest.scripts) w.eval(await readFile('public' + script.path, 'utf8'));
  for (const file of ['domains.js', 'mail-preview.js', 'console.js', 'applications.js', 'platform.js']) w.eval(await readFile('public/workspace-enhancements/' + file, 'utf8'));
  await settle(() => !!document.querySelector('[data-platform-form=connect]'));
  submit('connect', { endpoint: address, username: 'owner', password: 'Settings-dump-password-123' });
  await settle(() => w.DrevantaConnectedPlatform.connected() && !!document.querySelector('.tabs[role=tablist] .tab.active'));
  const main = document.getElementById('main');
  const headings = [...main.querySelectorAll('h1,h2,h3')].map(node => node.textContent.trim());
  console.log('SETTINGS / INFRASTRUCTURE headings:', JSON.stringify(headings));
  const tabs = [...main.querySelectorAll('.tabs .tab')].map(node => `${node.tagName}:${node.textContent.trim()}${node.classList.contains('active') ? '*' : ''}`);
  console.log('TABS:', JSON.stringify(tabs));
  console.log('domain-list card present:', !!main.textContent.match(/Move DNS hosting to this server/));
  console.log('server address form present:', !!document.querySelector('[data-platform-form=platform-domain]'));
  console.log('field label:', document.querySelector('[data-platform-form=platform-domain] label')?.textContent);
  /* General section keeps the preserved controller layout with the restyled strip. */
  w.history.replaceState(null, '', '#settings/general'); w.dispatchEvent(new w.HashChangeEvent('hashchange'));
  await settle(() => !!document.getElementById('workspace-general-form'));
  console.log('GENERAL tab strip:', JSON.stringify([...document.querySelectorAll('.tabs .tab')].map(node => `${node.tagName}:${node.textContent.trim()}`)));
} finally { await new Promise(resolve => server.close(resolve)); plane.close(); await rm(directory, { recursive: true, force: true }); }
