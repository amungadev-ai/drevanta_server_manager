import assert from 'node:assert/strict';
import { readFile, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { JSDOM, VirtualConsole } from 'jsdom';
import { ControlPlane } from '../server/control-plane.mjs';
import { createControlServer } from '../server/http.mjs';
import { newTotpSecret, recoveryHash } from '../server/totp.mjs';

await mkdir('var/tests', { recursive: true });
const directory = await mkdtemp('var/tests/login-ui-'), password = 'Login-ui-fixture-password-123';
const plane = new ControlPlane({ directory }); await plane.initialize('owner', password);
plane.store.put('owner', { ...plane.store.get('owner', 'owner'), email: 'owner@example.com' });
const server = createControlServer(plane); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port, errors = [], requests = [];
const html = await readFile('public/login/index.html', 'utf8'), script = await readFile('public/workspace-enhancements/login.js', 'utf8');
const windows = [];
async function fixture({ next = '/#applications', preview = false, mfa = false } = {}) {
  const virtualConsole = new VirtualConsole(); let navigated = false, cookie;
  virtualConsole.on('jsdomError', error => { if (error.message.includes('navigation')) navigated = true; else if (error.type !== 'css parsing') errors.push(error.message); });
  const dom = new JSDOM(html, { url: origin + '/login/?next=' + encodeURIComponent(next), runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
  windows.push(dom); const w = dom.window, d = w.document; w.AbortSignal = AbortSignal;
  w.fetch = async (path, options = {}) => {
    if (preview) return new Response('<html>Preview</html>', { status: 404, headers: { 'Content-Type': 'text/html' } });
    const response = await fetch(new URL(path, origin), { ...options, headers: { ...options.headers, Origin: origin, ...(cookie ? { Cookie: cookie } : {}) } });
    for (const header of response.headers.getSetCookie()) if (header.startsWith('drevanta_session=')) cookie = header.split(';')[0];
    requests.push({ path, body: options.body }); return response;
  };
  if (mfa) plane.store.put('owner', { ...plane.store.get('owner', 'owner'), mfaEnabled: true, mfaSecretRef: plane.store.secret(newTotpSecret()), mfaLastCounter: -1, mfaRecoveryHashes: [recoveryHash('unused-recovery-code')] });
  w.eval(await readFile('public/workspace-enhancements/login-theme.js', 'utf8')); d.dispatchEvent(new w.Event('DOMContentLoaded')); w.eval(script);
  await new Promise(resolve => setTimeout(resolve, 40));
  return { w, d, dom, cookie: () => cookie, navigated: () => navigated, submit: () => d.getElementById('login-form').dispatchEvent(new w.Event('submit', { bubbles: true, cancelable: true })) };
}
async function settle(predicate, label) { for (let i = 0; i < 500; i++) { if (predicate()) return; await new Promise(resolve => setTimeout(resolve, 10)); } throw Error('Login did not reach ' + label); }
function fill(f, username = 'owner@example.com', value = password) { f.d.getElementById('login-username').value = username; f.d.getElementById('login-password').value = value; }
try {
  const f = await fixture(); assert.equal(f.d.querySelectorAll('h1').length, 1); assert.equal(f.d.querySelector('[name="endpoint"]'), null); assert.equal(f.d.querySelector('[name="apiToken"]'), null);
  fill(f, 'owner@example.com', 'wrong'); f.submit(); await settle(() => f.d.getElementById('login-error').textContent.includes('Incorrect'), 'password error'); assert.equal(f.cookie(), undefined);
  fill(f); f.d.getElementById('login-reveal').click(); assert.equal(f.d.getElementById('login-password').type, 'text'); assert.equal(f.d.getElementById('login-reveal').getAttribute('aria-label'), 'Hide password');
  f.d.getElementById('login-mode').click(); assert.ok(f.d.documentElement.classList.contains('dark')); f.d.getElementById('login-help-toggle').click(); assert.equal(f.d.getElementById('login-help').hidden, false);
  f.submit(); await settle(() => f.navigated() && !!f.cookie(), 'successful cookie sign-in'); assert.equal(f.d.getElementById('login-password').value, '');
  assert.equal((await fetch(origin + '/api/v1/session', { headers: { Cookie: f.cookie() } })).status, 200);
  for (const storage of [f.w.localStorage, f.w.sessionStorage]) { const values = Array.from({ length: storage.length }, (_, i) => storage.getItem(storage.key(i))).join(''); assert.ok(!values.includes(password)); assert.ok(!values.includes('dv_session_')); }
  assert.ok(!f.w.location.href.includes('dv_session_')); assert.ok(!f.d.cookie.includes('dv_session_'));
  const m = await fixture({ mfa: true }); fill(m); m.submit(); await settle(() => !m.d.getElementById('login-mfa').hidden, 'separate MFA step'); assert.equal(m.cookie(), undefined); assert.equal(m.d.getElementById('login-password').value, '');
  m.d.getElementById('login-code').value = 'invalid'; m.submit(); await settle(() => m.d.getElementById('login-error').textContent.includes('invalid'), 'factor error'); assert.equal(m.d.getElementById('login-mfa').hidden, false);
  m.d.getElementById('login-recovery').click(); assert.equal(m.d.getElementById('login-code').inputMode, 'text'); m.d.getElementById('login-code').value = 'unused-recovery-code'; m.submit(); await settle(() => m.navigated() && !!m.cookie(), 'recovery-code sign-in');
  const preview = await fixture({ preview: true }); await settle(() => !preview.d.getElementById('login-preview').hidden, 'truthful static preview'); assert.equal(preview.d.getElementById('login-form').hidden, true);
  // Evaluate the exact redirect policy with navigation captured, without allowing jsdom to browse.
  for (const next of ['//evil.example.com', '/\\evil.example.com', '/login/', '/api/v1/projects', '/#claim=secret', '/#token=secret', 'https://evil.example.com']) {
    const virtualConsole = new VirtualConsole(), dom = new JSDOM(html, { url: origin + '/login/?next=' + encodeURIComponent(next), runScripts: 'outside-only', virtualConsole }); windows.push(dom);
    dom.window.AbortSignal = AbortSignal; dom.window.fetch = async () => new Response(JSON.stringify({ initialized: true }), { headers: { 'Content-Type': 'application/json' } });
    let target; dom.window.captureLoginNavigation = value => { target = value; }; dom.window.eval(script.replace('location.replace(path);', 'window.captureLoginNavigation(path);')); await settle(() => !!target, 'safe destination'); assert.equal(target, '/#overview');
  }
  assert.deepEqual(errors, []); process.stdout.write('Passed login UI/API: username/email, wrong-password feedback, separate MFA and recovery, private session handoff, theme/help controls, safe return paths and truthful preview.\n');
} finally { for (const dom of windows) { dom.window.dispatchEvent(new dom.window.Event('pagehide')); dom.window.close(); } await new Promise(resolve => server.close(resolve)); plane.close(); await rm(directory, { recursive: true, force: true }); }
