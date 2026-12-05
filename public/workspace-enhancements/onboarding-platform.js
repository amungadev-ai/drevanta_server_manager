/* Live setup uses the preserved screens; the offline prototype stays unchanged. */
(() => {
  'use strict'; if (typeof fetch !== 'function') return;
  let checking = true, live = false, state, session, codes = [], generation = 0, enrolling;
  const $ = id => document.getElementById(id), nativeGo = window.go, nativeAddress = window.addressMode;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const post = (type, data = {}) => { if (window.parent !== window) window.parent.postMessage({ type, ...data }, location.origin); };
  function clearClaim() { const url = new URL(location.href); url.hash = ''; url.searchParams.delete('claim'); url.searchParams.delete('token'); history.replaceState(null, '', url.pathname + url.search); post('drevanta-claim-accepted'); }
  async function request(path, body) {
    const response = await fetch('/api/v1/setup/' + path, { method: body === undefined ? 'GET' : 'POST', credentials: 'same-origin', headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (response.status === 404 || !response.headers.get('content-type')?.includes('application/json')) { const error = Error('This is the design preview.'); error.preview = true; throw error; }
    const result = await response.json(); if (!response.ok) { const error = Error(result.error?.message || 'Setup could not complete this step.'); error.code = result.error?.code; throw error; } return result;
  }
  async function action(button, errorId, label, task) {
    let error = $(errorId); if (error?.closest('.panel')?.classList.contains('hidden')) error = document.querySelector('.panel:not(.hidden) .error'); if (error) error.textContent = '';
    if (button?.disabled) return; const old = button?.textContent; if (button) { button.disabled = true; button.textContent = label; button.classList.add('is-busy'); }
    try { await task(); } catch (failure) { if (error) error.textContent = failure.message; if (failure.code?.startsWith('setup_session')) { $('claimError').textContent = failure.message; nativeGo(0); } }
    finally { if (button?.isConnected) { button.disabled = false; if (button.textContent === label) button.textContent = old; button.classList.remove('is-busy'); } }
  }
  function fields() {
    document.querySelector('#screen0 .notice').textContent = 'This claim expires after 24 hours and can be used once. Verification consumes it immediately and saves your setup session in this browser.';
    if (state.serverIP) $('dnsIp').textContent = state.serverIP;
    if (state.administrator) { $('username').value = state.administrator.username; $('email').value = state.administrator.email; }
    $('domain').value = state.domain || ''; const mode = state.addressMode || 'ip'; nativeAddress(mode); document.querySelector(`input[name=address][value=${mode}]`).checked = true;
    document.querySelector('#screen5 .sumrow .status').textContent = 'Verified'; $('password').minLength = 14; $('confirm').minLength = 14; document.querySelector('#screen1 .hint').textContent = 'Use at least 14 characters. A password manager is recommended.';
    const notice = document.querySelector('#mfaSetup .notice'); notice.classList.remove('warn'); notice.textContent = 'Scan your private setup code and enter the current authenticator code. Save the recovery codes shown after verification.';
  }
  function reviewState() { $('reviewAdmin').textContent = state.administrator?.username || '—'; $('reviewEmail').textContent = state.administrator?.email || '—'; $('reviewMfa').textContent = state.mfaEnabled ? 'Enabled' : 'Not configured'; $('reviewAddress').textContent = state.preferredURL || state.publicURL; $('reviewDomain').textContent = state.domain ? `${state.domainVerified ? 'Verified' : 'Pending'}: ${state.domain}` : 'Not configured'; $('reviewHttps').textContent = 'Verified HTTPS'; }
  function showCodes() {
    const qr = $('fakeqr'); qr.replaceChildren(); qr.classList.add('verified'); qr.textContent = '✓'; qr.setAttribute('aria-label', 'Authenticator verified'); const text = document.querySelector('#mfaSetup .qrtext'); text.innerHTML = '<b>Authenticator enabled</b><p>Save your recovery codes. Each works once.</p>';
    if (codes.length) { const pre = document.createElement('pre'); pre.className = 'setup-recovery-codes'; pre.textContent = codes.join('\n'); text.append(pre); const button = document.createElement('button'); button.type = 'button'; button.className = 'btn'; button.textContent = 'Download recovery codes'; button.addEventListener('click', () => { const url = URL.createObjectURL(new Blob(['Drevanta recovery codes\n\n' + codes.join('\n') + '\n'], { type: 'text/plain' })); const link = document.createElement('a'); link.href = url; link.download = 'drevanta-recovery-codes.txt'; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); }); text.append(button); }
    else { const note = document.createElement('p'); note.textContent = 'Use the codes saved during verification. Enter a new authenticator code below to replace lost recovery codes.'; text.append(note); }
    document.querySelector('#screen2 .actions .primary').textContent = 'Continue';
  }
  async function enrollment() {
    if (state.mfaEnabled) { showCodes(); return; } if (enrolling) return enrolling;
    enrolling = (async () => { const result = await request('mfa/enrollment', {}), qr = $('fakeqr'); qr.classList.remove('verified'); qr.replaceChildren(); qr.setAttribute('aria-label', 'Scan with your authenticator app'); if (typeof window.qrcode === 'function') { const code = window.qrcode(0, 'M'); code.addData(result.uri, 'Byte'); code.make(); qr.innerHTML = code.createSvgTag({ cellSize: 3, margin: 4, scalable: true }); } document.querySelector('#mfaSetup .qrtext').innerHTML = `<b>Connect an authenticator app</b><p>Scan the QR code, or enter this private setup key.</p><code class="setup-authenticator-key">${escape(result.secret)}</code>`; document.querySelector('#screen2 .actions .primary').textContent = 'Verify & enable MFA'; })();
    try { await enrolling; } finally { enrolling = null; }
  }
  function go(n) { if (state && !state.requiresClaim && n === 0) n = 1; nativeGo(n); if (n === 2) enrollment().catch(error => { $('mfaError').textContent = error.message; }); }
  async function pollDomain(id) { for (let attempt = 0; attempt < 240 && id === generation; attempt++) { state = await request('status'); if (id !== generation) return; if (state.domainTask?.state === 'succeeded' && state.domainVerified) { fields(); go(5); return; } if (['failed', 'blocked', 'recovery_required', 'canceled'].includes(state.domainTask?.state)) throw Error(state.domainTask.error || 'Continue with the server IP or retry domain setup.'); await new Promise(resolve => setTimeout(resolve, 1000)); } if (id === generation) throw Error('HTTPS is still being configured. You can continue with the IP and check the domain later.'); }
  function activate() {
    live = true; document.documentElement.dataset.liveSetup = 'true'; fields(); window.go = go; window.review = reviewState;
    window.verifyClaimToken = button => action(button, 'claimError', 'Verifying…', async () => { state = await request('claim', { token: $('token').value.trim() }); $('token').value = ''; clearClaim(); fields(); go(state.screen || 1); });
    window.createAdminAccount = button => action(button, 'adminError', 'Saving account…', async () => { state = await request('administrator', { username: $('username').value, email: $('email').value, password: $('password').value, confirmPassword: $('confirm').value }); $('password').value = ''; $('confirm').value = ''; fields(); go(2); });
    window.completeMfa = (enabled, button) => { if (enabled && state.mfaEnabled && !$('mfaCode').value.trim()) { go(3); return; } return action(button, 'mfaError', enabled ? 'Verifying…' : 'Saving…', async () => { const result = await request('mfa', { enabled, ...(enabled ? { code: $('mfaCode').value.trim() } : {}) }); state = result.state; $('mfaCode').value = ''; if (enabled) { codes = result.recoveryCodes; showCodes(); } else { codes = []; go(3); } }); };
    window.continueAddressChoice = () => { if (document.querySelector('input[name=address]:checked').value === 'domain') go(4); else return window.useServerIpInstead(); };
    window.checkDomainDns = button => action(button, 'domainError', 'Checking DNS…', async () => { const result = await request('domain/check', { domain: $('domain').value.trim().toLowerCase() }); $('dnsIp').textContent = state.serverIP; $('dnsHost').textContent = result.hostname.split('.').length > 2 ? result.hostname.split('.').slice(0, -2).join('.') : '@'; $('dnsStatus').className = 'dns-status verified'; $('dnsStatus').textContent = 'DNS points to this server. Continue to configure and verify HTTPS.'; $('dnsStatus').dataset.checkedDomain = result.hostname; });
    window.saveAddress = () => action(document.querySelector('#screen4 .actions .primary'), 'domainError', 'Configuring HTTPS…', async () => { const domain = $('domain').value.trim().toLowerCase(), pending = $('dnsStatus').dataset.checkedDomain !== domain, result = await request('address', { mode: 'domain', domain, pending }); state = result.state || result; if (pending) { fields(); go(5); } else { $('dnsStatus').textContent = 'Configuring trusted HTTPS. Your IP address remains available.'; await pollDomain(++generation); } });
    window.useServerIpInstead = () => action(null, 'domainError', '', async () => { generation++; state = await request('address', { mode: 'ip', ...($('domain').value.trim() ? { domain: $('domain').value.trim().toLowerCase() } : {}) }); fields(); go(5); });
    window.finishSetup = button => action(button, 'setupFinishError', 'Completing setup…', async () => { session = await request('complete', {}); codes = []; $('fakeqr').replaceChildren(); document.querySelector('#mfaSetup .qrtext').replaceChildren(); $('finalAddress').textContent = session.address; $('finalOwner').textContent = 'Signed in as ' + session.username; nativeGo(6); });
    window.enterDashboard = () => { if (window.parent !== window) post('drevanta-live-setup-complete', session ? { session } : {}); else location.replace('/'); };
    const error = document.createElement('div'); error.id = 'setupFinishError'; error.className = 'error'; document.querySelector('#screen5 .actions').before(error);
    if (state.phase === 'complete') { post('drevanta-live-setup-complete'); return; }
    if (state.requiresClaim) { nativeGo(0); if (state.phase === 'in_progress') $('claimError').textContent = 'Setup is active in another browser. Use that browser, or run “drevanta claim” over SSH to resume here.'; }
    else { clearClaim(); go(Math.min(5, state.screen || 1)); if (['queued', 'running'].includes(state.domainTask?.state)) { go(4); pollDomain(++generation).catch(error => { $('domainError').textContent = error.message; }); } }
  }
  document.addEventListener('click', event => { if (checking && event.target.closest?.('[onclick]')) { event.preventDefault(); event.stopImmediatePropagation(); $('claimError').textContent = 'Connecting to the setup service…'; } }, true);
  async function connect() { try { state = await request('status'); activate(); checking = false; } catch (error) { if (error.preview && !live) checking = false; else { $('claimError').textContent = 'Unable to reach the setup service. Retrying…'; setTimeout(connect, 3000); } } }
  connect();
})();
