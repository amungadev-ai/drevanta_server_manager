(() => {
  'use strict'; const $ = id => document.getElementById(id), form = $('login-form'), submit = $('login-submit'); let credentials, recovery = false, expiry;
  function destination() { try { const value = new URL(location.href).searchParams.get('next') || '/#overview'; if (!value.startsWith('/') || value.startsWith('//') || /[\\\r\n]/.test(value)) return '/#overview'; const url = new URL(value, location.origin); if (url.origin !== location.origin || url.pathname.startsWith('/login') || url.pathname.startsWith('/api/') || /(?:claim|token)=/.test(url.hash)) return '/#overview'; return url.pathname + url.search + url.hash; } catch { return '/#overview'; } }
  function navigate(path) { location.replace(path); }
  async function request(path, body) { const response = await fetch('/api/v1' + path, { method: body ? 'POST' : 'GET', credentials: 'same-origin', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, redirect: 'error', signal: AbortSignal.timeout(20000) }); if (!response.headers.get('content-type')?.includes('application/json')) throw Object.assign(Error('This preview has no server account.'), { preview: true }); const result = await response.json(); if (!response.ok) throw Object.assign(Error(result.error?.message || 'Sign-in could not complete.'), { code: result.error?.code, preview: response.status === 404 }); return result; }
  function firstStep(message = '') { credentials = null; clearTimeout(expiry); $('login-password').value = ''; $('login-code').value = ''; $('login-credentials').hidden = false; $('login-mfa').hidden = true; $('login-back').hidden = true; $('login-password').required = true; $('login-code').required = false; $('login-title').textContent = 'Sign in to Drevanta'; $('login-description').textContent = 'Use your administrator account.'; submit.textContent = 'Sign in'; $('login-error').textContent = message; $('login-password').focus(); }
  function secondStep() { $('login-password').value = ''; $('login-password').required = false; $('login-credentials').hidden = true; $('login-mfa').hidden = false; $('login-back').hidden = false; $('login-code').required = true; $('login-title').textContent = 'Verify it’s you'; $('login-description').textContent = 'Complete your two-step verification.'; $('login-identity').textContent = credentials.username; submit.textContent = 'Verify and sign in'; $('login-code').focus(); clearTimeout(expiry); expiry = setTimeout(() => firstStep('Please enter your password again.'), 300000); }
  form.addEventListener('submit', async event => { event.preventDefault(); if (submit.disabled || resetMode) return; $('login-error').textContent = ''; if (!credentials) credentials = { username: $('login-username').value.trim(), password: $('login-password').value }; const challenge = !$('login-mfa').hidden; submit.disabled = true; submit.textContent = challenge ? 'Verifying…' : 'Signing in…';
    try { await request('/login', { ...credentials, ...(challenge ? { mfaCode: $('login-code').value.trim() } : {}) }); credentials = null; form.reset(); clearTimeout(expiry); navigate(destination()); }
    catch (error) { if (error.preview) { $('login-preview').hidden = false; form.hidden = true; } else if (error.code === 'mfa_required') secondStep(); else { $('login-error').textContent = error.message || 'Unable to reach Drevanta. Try again.'; if (!challenge) credentials = null; $('login-code').value = ''; (challenge ? $('login-code') : $('login-password')).focus(); } }
    finally { submit.disabled = false; submit.textContent = $('login-mfa').hidden ? 'Sign in' : 'Verify and sign in'; }
  });
  $('login-reveal').addEventListener('click', () => { const show = $('login-password').type === 'password'; $('login-password').type = show ? 'text' : 'password'; $('login-reveal').setAttribute('aria-label', show ? 'Hide password' : 'Show password'); $('login-reveal').setAttribute('aria-pressed', String(show)); });
  $('login-recovery').addEventListener('click', () => { recovery = !recovery; $('login-code').value = ''; $('login-code').inputMode = recovery ? 'text' : 'numeric'; $('login-code').autocomplete = recovery ? 'off' : 'one-time-code'; $('login-code-label').textContent = recovery ? 'Recovery code' : 'Authenticator code'; $('login-code-help').textContent = recovery ? 'Enter one of the unused recovery codes you saved during setup.' : 'Enter the current six-digit code from your authenticator.'; $('login-recovery').textContent = recovery ? 'Use an authenticator code' : 'Use a recovery code'; $('login-code').focus(); });
  $('login-back').addEventListener('click', () => firstStep()); $('login-help-toggle').addEventListener('click', () => { const open = $('login-help').hidden; $('login-help').hidden = !open; $('login-help-toggle').setAttribute('aria-expanded', String(open)); });
  let resetMode = false;
  const recoverMatch = /^#recover=([A-Za-z0-9_-]{8,200})$/.exec(location.hash || '');
  if (recoverMatch) {
    resetMode = true; const token = recoverMatch[1];
    const usernameField = $('login-username')?.closest('.field'); if (usernameField) usernameField.hidden = true;
    const passwordField = $('login-password').closest('.field'), clone = passwordField.cloneNode(true), input = clone.querySelector('input'), label = clone.querySelector('label');
    clone.querySelectorAll('#login-reveal').forEach(node => node.remove());
    input.id = 'login-confirm'; input.name = 'confirm'; input.value = ''; input.setAttribute('autocomplete', 'new-password'); label.setAttribute('for', 'login-confirm'); label.textContent = 'Repeat the new password';
    passwordField.after(clone);
    $('login-mfa').hidden = true; $('login-code').required = false;
    $('login-title').textContent = 'Set a new password';
    $('login-description').textContent = 'This one-time link resets the administrator account and signs out every existing session.';
    submit.textContent = 'Save new password';
    form.addEventListener('submit', async event => {
      if (!resetMode || submit.disabled) return; $('login-error').textContent = '';
      const password = $('login-password').value;
      if (password !== $('login-confirm').value) { $('login-error').textContent = 'The two passwords do not match.'; return; }
      submit.disabled = true; submit.textContent = 'Saving…';
      try { await request('/recover', { token, password }); resetMode = false; form.reset(); history.replaceState(null, '', '/login/'); navigate(destination()); }
      catch (error) { $('login-error').textContent = error.message || 'The reset could not complete. Generate a fresh link with drevanta recover.'; }
      finally { submit.disabled = false; submit.textContent = 'Save new password'; }
    });
  }
  $('login-server').textContent = location.host;
  request('/status').then(async status => { if (!status.initialized) { navigate('/' + (/^#(?:claim|token)=/.test(location.hash) ? location.hash : '')); return; } try { await request('/session'); navigate(destination()); } catch {} }).catch(error => { if (error.preview) { $('login-preview').hidden = false; form.hidden = true; } else $('login-error').textContent = 'Unable to reach Drevanta. Try again in a moment.'; });
  window.addEventListener('pagehide', () => { credentials = null; clearTimeout(expiry); form.reset(); });
})();
