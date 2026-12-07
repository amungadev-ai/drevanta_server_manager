/* Owner-session webmail. Untrusted email content is rendered as text only. */
(() => {
  'use strict'; const query = new URLSearchParams(location.search), id = query.get('mailbox'), root = document.documentElement, list = document.getElementById('mail-message-list'), reader = document.querySelector('.reader'), hint = document.querySelector('.hint'), nav = document.querySelector('.nav');
  root.classList.toggle('dark', query.get('dark') === '1'); if (/^[a-z0-9-]{1,30}$/.test(query.get('palette') || '')) root.dataset.palette = query.get('palette');
  let mailbox, folder = 'INBOX', starred = false, search = '', selected, folders = [], messages = [], sequence = 0, messageSequence = 0, busy = false, composeOpen = false, attachments = [], draftKey = '', sendKey = '';
  const e = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
  function notice(message, error = false) { hint.textContent = message; hint.dataset.error = String(error); }
  async function api(path, method = 'GET', body, options = {}) {
    const binary = body instanceof Blob;
    const response = await fetch('/api/v1' + path, { method, credentials: 'same-origin', redirect: 'error', headers: { ...(body !== undefined ? { 'Content-Type': binary ? body.type || 'application/octet-stream' : 'application/json' } : {}), ...(['POST', 'PUT', 'DELETE'].includes(method) ? { 'Idempotency-Key': options.key || 'mail-client:' + crypto.randomUUID() } : {}), ...(binary ? { 'X-File-Name': encodeURIComponent(body.name) } : {}) }, ...(body !== undefined ? { body: binary ? body : JSON.stringify(body) } : {}), signal: AbortSignal.timeout(120000) });
    const value = await response.json(); if (!response.ok) { if (response.status === 401) { const error = Error('Sign in to the console, then refresh this mailbox.'); error.signIn = true; throw error; } throw Error(value.error?.message || 'The mail operation did not finish.'); } return value;
  }
  const path = action => '/email/mailboxes/' + encodeURIComponent(id) + '/' + action;
  const position = message => ({ folder: message.folder, uid: message.uid, uidValidity: message.uidValidity });
  const messageQuery = message => new URLSearchParams({ folder: message.folder, uid: String(message.uid), validity: message.uidValidity });
  async function operation(job) { while (['queued', 'running'].includes(job.state)) { await new Promise(resolve => setTimeout(resolve, 700)); job = await api('/operations/' + job.id); } if (job.state !== 'succeeded') throw Error(job.error || 'This operation needs review in the console.'); return job.result; }
  function paintNavigation() {
    const entries = [['INBOX', 'Inbox'], ['starred', 'Starred'], ['Drafts', 'Drafts'], ['Sent', 'Sent'], ['Archive', 'Archive'], ['Junk', 'Spam'], ['Trash', 'Trash']];
    const known = new Set(entries.map(([name]) => name.toLowerCase())); for (const item of folders) if (!known.has(item.name.toLowerCase()) && item.name !== 'Spam') entries.push([item.name, item.name]);
    nav.innerHTML = '<button type="button" class="mail-compose" data-mail-client="compose">Compose</button>' + entries.map(([name, label]) => { const entry = folders.find(item => item.name.toLowerCase() === name.toLowerCase()), current = starred ? name === 'starred' : !starred && name.toLowerCase() === folder.toLowerCase(); return `<button type="button" data-folder="${e(name)}" ${current ? 'aria-current="page"' : ''}>${e(label)}${entry?.unread ? ` <b>${entry.unread}</b>` : ''}</button>`; }).join('') + '<button type="button" data-mail-client="folder-create">New folder</button><button type="button" data-mail-client="refresh">Refresh</button>';
  }
  async function refreshFolders() { folders = (await api(path('folders'))).folders; paintNavigation(); }
  async function loadMessages() {
    const current = ++sequence; selected = null; messageSequence++; if (!composeOpen) reader.innerHTML = '<p>Select a message to read it.</p>';
    document.querySelector('.layout > section:not(.reader) h3').textContent = starred ? 'Starred' : folder === 'INBOX' ? 'Inbox' : folder;
    list.textContent = 'Loading messages…'; paintNavigation();
    if (!folders.some(item => item.name.toLowerCase() === folder.toLowerCase())) { list.textContent = 'This folder has no messages yet.'; return; }
    const result = await api(path('messages') + '?' + new URLSearchParams({ folder, ...(starred ? { starred: '1' } : {}), ...(search ? { search } : {}) })); if (current !== sequence) return;
    messages = result.messages;
    list.innerHTML = messages.map(message => `<button type="button" class="mail" data-uid="${message.uid}" data-seen="${message.seen}" aria-pressed="false"><strong>${message.starred ? '★ ' : ''}${e(message.subject || '(No subject)')}</strong><small>${e(message.from)} · ${e(message.date)}</small></button>`).join('') || '<p>No messages found.</p>';
    notice(`${result.total} matching messages · Showing up to ${result.limit} newest. SMTP acceptance and external delivery are separate checks.`);
  }
  async function readMessage(uid) {
    const message = messages.find(item => item.uid === uid); if (!message) return;
    const current = ++messageSequence; composeOpen = false; selected = message; reader.textContent = 'Loading message…';
    const body = await api(path('message') + '?' + messageQuery(message)); if (current !== messageSequence) return;
    reader.innerHTML = `<div class="mail-reader-actions"><button type="button" data-mail-client="reply">Reply</button><button type="button" data-mail-client="star">${message.starred ? 'Unstar' : 'Star'}</button><button type="button" data-mail-client="unread">Mark unread</button>${['Archive', 'Junk', 'Trash'].map(name => `<button type="button" data-move="${name}">${name === 'Junk' ? 'Spam' : name}</button>`).join('')}</div><h2>${e(body.subject || '(No subject)')}</h2><div class="mail-reader-meta">From ${e(body.from)}<br>To ${e(body.to)}<br>${e(body.date)}</div><pre class="mail-message-text"></pre><div class="mail-attachments">${body.attachments.map(item => `<a href="/api/v1${path('attachment')}?${e(messageQuery(message) + '&part=' + item.part)}" download="${e(item.filename)}">${e(item.filename)} (${item.size.toLocaleString()} bytes)</a>`).join('')}</div>`;
    reader.querySelector('.mail-message-text').textContent = body.text;
    list.querySelectorAll('[data-uid]').forEach(node => node.setAttribute('aria-pressed', String(Number(node.dataset.uid) === uid)));
    if (!message.seen) { await api(path('message'), 'PUT', { ...position(message), seen: true }); message.seen = true; const row = list.querySelector(`[data-uid="${uid}"]`); if (row) row.dataset.seen = 'true'; await refreshFolders(); }
  }
  function compose(reply) {
    composeOpen = true; messageSequence++; attachments = []; draftKey = ''; sendKey = '';
    let to = '', subject = '';
    if (reply && selected) { const from = selected.from, address = /<([^<>]+)>/.exec(from)?.[1] || from; if (/^[^\s<>]+@[^\s<>]+$/.test(address)) to = address; subject = /^re:/i.test(selected.subject) ? selected.subject : 'Re: ' + selected.subject; }
    reader.innerHTML = `<h2>Compose</h2><form id="mail-compose-form"><label for="mail-to">To</label><input id="mail-to" name="to" value="${e(to)}" placeholder="recipient@example.com" required><label for="mail-cc">Cc</label><input id="mail-cc" name="cc"><label for="mail-bcc">Bcc</label><input id="mail-bcc" name="bcc"><label for="mail-subject">Subject</label><input id="mail-subject" name="subject" value="${e(subject)}" maxlength="300"><label for="mail-text">Message</label><textarea id="mail-text" name="text" rows="12"></textarea><label for="mail-files">Attachments (10 MiB combined)</label><input id="mail-files" name="files" type="file" multiple><p id="mail-upload-status"></p><div class="mail-compose-actions"><button type="submit">Send</button><button type="button" data-mail-client="draft">Save draft</button><button type="button" data-mail-client="cancel-compose">Close compose</button></div></form>`;
    reader.querySelector('#mail-to').focus(); notice('Compose stays in this tab until you send it or save a draft.');
  }
  async function submit(draft) {
    const form = document.getElementById('mail-compose-form'); if (!form || !draft && !form.reportValidity()) return;
    const fields = new FormData(form), values = Object.fromEntries(fields), fingerprint = JSON.stringify([values.to, values.cc, values.bcc, values.subject, values.text, attachments]);
    const keyField = draft ? 'draft' : 'send'; let state = draft ? draftKey : sendKey;
    if (!state || state.fingerprint !== fingerprint) state = { fingerprint, key: 'mail-' + keyField + ':' + crypto.randomUUID() }; if (draft) draftKey = state; else sendKey = state;
    const job = await api(path(draft ? 'draft' : 'send'), 'POST', { to: values.to, cc: values.cc, bcc: values.bcc, subject: values.subject, text: values.text, attachmentIds: attachments }, { key: state.key });
    notice(draft ? 'Saving draft…' : 'Submitting through authenticated SMTP…'); const result = await operation(job);
    if (draft) notice('Draft saved to the mailbox.'); else { notice(result.refusedRecipients?.length ? 'SMTP accepted part of this message. Refused: ' + result.refusedRecipients.join(', ') + '. Review before retrying.' : 'SMTP accepted the message. External recipient delivery is not verified.' + (result.sentCopySaved ? '' : ' The Sent copy could not be saved.')); composeOpen = false; reader.innerHTML = '<p>Message submitted. Select a message to read it.</p>'; }
    attachments = []; if (draft) { draftKey = ''; form.querySelector('#mail-files').value = ''; form.querySelector('#mail-upload-status').textContent = ''; } await refreshFolders();
  }
  document.addEventListener('click', event => {
    const target = event.target.closest('[data-folder],[data-uid],[data-mail-client],[data-move]'); if (!target || !mailbox) return; event.preventDefault(); if (busy) return; busy = true;
    (async () => {
      if (target.dataset.folder) { if (composeOpen) { notice('Save or close the current compose form before switching folders.', true); return; } starred = target.dataset.folder === 'starred'; folder = starred ? 'INBOX' : target.dataset.folder; search = ''; document.getElementById('mail-query').value = ''; await loadMessages(); }
      else if (target.dataset.uid) { if (composeOpen) { notice('Save or close the current compose form before reading another message.', true); return; } await readMessage(Number(target.dataset.uid)); }
      else if (target.dataset.move && selected) { await api(path('message'), 'PUT', { ...position(selected), destination: target.dataset.move }); await refreshFolders(); await loadMessages(); }
      else {
        const action = target.dataset.mailClient;
        if (action === 'compose') { if (!composeOpen) compose(false); }
        else if (action === 'reply') compose(true);
        else if (action === 'cancel-compose') { composeOpen = false; reader.innerHTML = '<p>Select a message to read it.</p>'; notice('Compose closed. Unsaved changes were discarded.'); }
        else if (action === 'draft') await submit(true);
        else if (action === 'star' && selected) { await api(path('message'), 'PUT', { ...position(selected), starred: !selected.starred }); selected.starred = !selected.starred; await readMessage(selected.uid); }
        else if (action === 'unread' && selected) { await api(path('message'), 'PUT', { ...position(selected), seen: false }); await refreshFolders(); await loadMessages(); }
        else if (action === 'refresh') { await refreshFolders(); if (!composeOpen) await loadMessages(); }
        else if (action === 'folder-create') { if (composeOpen) { notice('Save or close the compose form first.', true); return; } reader.innerHTML = '<h2>New folder</h2><form id="mail-folder-form"><label for="mail-folder-name">Folder name</label><input id="mail-folder-name" name="name" maxlength="120" required><button type="submit">Create folder</button></form>'; }
      }
    })().catch(error => notice(error.message, true)).finally(() => { busy = false; });
  });
  document.addEventListener('submit', event => {
    if (!['mail-search', 'mail-compose-form', 'mail-folder-form'].includes(event.target.id)) return; event.preventDefault(); if (busy || !mailbox) return; busy = true;
    (async () => { if (event.target.id === 'mail-search') { search = new FormData(event.target).get('query'); await loadMessages(); } else if (event.target.id === 'mail-folder-form') { await api(path('folders'), 'POST', { name: new FormData(event.target).get('name') }); await refreshFolders(); reader.innerHTML = '<p>Folder created.</p>'; } else await submit(false); })().catch(error => notice(error.message, true)).finally(() => { busy = false; });
  });
  document.addEventListener('change', event => {
    if (event.target.id !== 'mail-files' || !mailbox || busy) return; busy = true;
    (async () => { const files = [...event.target.files]; if (files.length > 10 || files.reduce((total, file) => total + file.size, 0) > 10 * 1024 * 1024) throw Error('Choose at most ten attachments, no larger than 10 MiB combined.'); attachments = []; document.getElementById('mail-upload-status').textContent = 'Uploading attachments…'; for (const file of files) attachments.push((await api(path('uploads'), 'POST', file)).id); document.getElementById('mail-upload-status').textContent = files.map(file => file.name).join(', '); })().catch(error => notice(error.message, true)).finally(() => { busy = false; });
  });
  window.addEventListener('beforeunload', event => { if (composeOpen && (reader.querySelector('[name="text"]')?.value || reader.querySelector('[name="subject"]')?.value || busy)) { event.preventDefault(); event.returnValue = ''; } });
  (async () => { if (!/^mailbox_[a-zA-Z0-9-]+$/.test(id || '')) throw Error('Open this mailbox from its domain’s Email tab.'); const email = await api('/email'); mailbox = email.mailboxes.find(item => item.id === id); if (!mailbox || mailbox.state !== 'ready') throw Error('This mailbox is unavailable or its setup is still pending.'); document.querySelector('.top small').textContent = mailbox.address; document.title = mailbox.address + ' · Drevanta Mail'; await refreshFolders(); await loadMessages(); })().catch(error => { list.textContent = error.message; reader.textContent = ''; notice(error.message, true); if (error.signIn) { const link = document.createElement('a'); link.href = '/'; link.target = '_blank'; link.rel = 'noopener noreferrer'; link.textContent = ' Open console'; hint.append(link); } });
})();
