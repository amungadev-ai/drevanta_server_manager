/* The Drevanta Mail client: a self-contained, responsive webmail page served by
 * the control plane for the owner's browser session. It follows the design
 * language of the preserved prototype mail client (deep-green header, light
 * accent, card layout) and talks to /api/v1/mailbox with the console cookie. */
const STYLE = `body{margin:0;font:14px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;background:#f4f7f4;color:#263d32}
.top{height:64px;background:#163e35;color:#fff;display:flex;align-items:center;justify-content:space-between;padding:0 clamp(14px,3vw,25px);gap:12px}
.top strong{font-size:clamp(17px,2.4vw,21px)}
.top small{color:#c4d8ca}
.top .actions{display:flex;gap:8px}
button{font:inherit;cursor:pointer}
.ghost{background:rgba(255,255,255,.14);border:1px solid rgba(255,255,255,.25);color:#fff;border-radius:8px;padding:7px 13px}
.ghost:hover{background:rgba(255,255,255,.22)}
.layout{max-width:1240px;margin:24px auto;padding:0 clamp(10px,3vw,18px);display:grid;grid-template-columns:190px minmax(260px,330px) minmax(0,1fr);gap:14px}
.box{background:#fff;border:1px solid #e4e9e3;border-radius:10px;padding:15px;min-width:0}
.nav button{display:block;border:0;background:transparent;padding:10px;width:100%;text-align:left;color:#52675a;border-radius:6px}
.nav button:hover{background:#f2f6ef}
.nav button.active{background:#edf4e9;color:#244c38;font-weight:600}
.mail{padding:13px 4px;border-bottom:1px solid #edf0ed;cursor:pointer}
.mail:hover{background:#fafdf9}
.mail.active{background:#f0f7ec}
.mail strong{display:block;color:#263d32;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mail small{color:#7b8980}
.mail p{margin:4px 0 0;color:#52675a;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mail.unseen strong{color:#14432f}
.mail .dot{display:inline-block;width:8px;height:8px;border-radius:50%;background:#2f9e5f;margin-right:6px}
.reader h2{font-size:clamp(18px,2.2vw,22px);margin:0 0 5px;overflow-wrap:anywhere}
.reader .meta{color:#68786e;font-size:13px;margin-bottom:14px}
.reader .body{white-space:pre-wrap;overflow-wrap:anywhere;color:#33493c}
.reader iframe{width:100%;min-height:380px;border:1px solid #e4e9e3;border-radius:8px;background:#fff}
.tag{font-size:11px;background:#fff3dc;color:#916a25;border-radius:20px;padding:4px 8px}
.tag.ok{background:#e7f6e9;color:#1e6b3c}
.tag.bad{background:#fdeaea;color:#8f2f2f}
.hint{max-width:1240px;margin:0 auto;padding:0 18px;color:#7b8980;font-size:12px}
.search{width:100%;box-sizing:border-box;border:1px solid #dfe5dc;border-radius:8px;padding:8px 10px;font:inherit;background:#fbfcfa}
.center{display:flex;align-items:center;justify-content:center;min-height:50vh;padding:20px}
.card{max-width:460px;width:100%;background:#fff;border:1px solid #e4e9e3;border-radius:12px;padding:26px}
.card h1{margin:0 0 6px;font-size:22px;color:#163e35}
.card p{color:#52675a;margin:6px 0}
.field{margin:14px 0}
.field label{display:block;font-size:13px;color:#52675a;margin-bottom:5px}
.field input{width:100%;box-sizing:border-box;border:1px solid #dfe5dc;border-radius:8px;padding:9px 11px;font:inherit}
.row{display:flex;gap:10px}
.row .field{flex:1}
.primary{background:#244c38;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-weight:600}
.primary:hover{background:#1c3d2c}
.danger{background:#8f2f2f;color:#fff;border:0;border-radius:8px;padding:9px 16px}
.overlay{position:fixed;inset:0;background:rgba(22,62,53,.45);display:flex;align-items:center;justify-content:center;padding:16px}
.overlay .card{max-width:520px}
textarea{width:100%;box-sizing:border-box;border:1px solid #dfe5dc;border-radius:8px;padding:10px;font:inherit;min-height:170px;resize:vertical}
.error{background:#fdeaea;color:#8f2f2f;border-radius:8px;padding:9px 12px;font-size:13px;margin:10px 0}
.empty{color:#7b8980;text-align:center;padding:26px 8px}
.toolbar{display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:8px}
.list-head{font-size:12px;color:#7b8980;margin:0 0 8px}
@media(max-width:800px){.layout{grid-template-columns:1fr}.nav{display:flex;overflow:auto}.nav button{white-space:nowrap;width:auto}}`;

const SCRIPT = `const api = (method, path, body) => fetch('/api/v1/mailbox' + path, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined }).then(async r => { const data = await r.json().catch(() => ({})); if (!r.ok) throw Error(data.error?.message || ('Request failed (' + r.status + ')')); return data; });
const e = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let state = { status: null, folder: 'INBOX', messages: [], selected: null, query: '' };
const $ = id => document.getElementById(id);
function toast(message, ok) { const node = $('toast'); node.textContent = message; node.className = 'hint ' + (ok ? 'tag ok' : 'tag bad'); node.style.display = 'inline-block'; setTimeout(() => { node.style.display = 'none'; }, 5000); }
async function boot() {
  state.status = await api('GET', '');
  if (!state.status.configured) return renderSetup();
  render(); loadFolders(); loadMessages();
}
function renderSetup() {
  document.querySelector('main').innerHTML = '<div class="center"><div class="card"><h1>Connect your mailbox</h1><p>Drevanta Mail reads any standard IMAP mailbox and sends through its SMTP submission server. Your mailbox on your own domain works the moment its DNS points at a mail host.</p><div class="row"><div class="field"><label>IMAP host</label><input id="imapHost" placeholder="mail.example.com"></div><div class="field"><label>IMAP port</label><input id="imapPort" value="993"></div></div><div class="field"><label>Mailbox address (IMAP user)</label><input id="user" placeholder="hello@example.com"></div><div class="field"><label>IMAP password</label><input id="pass" type="password"></div><div class="row"><div class="field"><label>SMTP host</label><input id="smtpHost" placeholder="mail.example.com"></div><div class="field"><label>SMTP port</label><input id="smtpPort" value="587"></div></div><div class="field"><label>SMTP password (optional, falls back to IMAP)</label><input id="smtpPass" type="password"></div><div id="error" class="error" style="display:none"></div><button class="primary" id="save">Connect mailbox</button></div></div>';
  $('save').onclick = async () => {
    try {
      await api('PUT', '', { imap: { host: $('imapHost').value, port: Number($('imapPort').value) || 993, secure: true, user: $('user').value, password: $('pass').value }, smtp: { host: $('smtpHost').value, port: Number($('smtpPort').value) || 587, secure: false, user: $('user').value, password: $('smtpPass').value || undefined } });
      toast('Mailbox connected.', true); state.status = await api('GET', ''); render(); loadFolders(); loadMessages();
    } catch (error) { const node = $('error'); node.textContent = error.message; node.style.display = 'block'; }
  };
}
function render() {
  document.querySelector('main').innerHTML = '<div class="layout"><aside class="box nav" id="folders"><button class="active" data-f="INBOX">Inbox</button><div class="empty">Loading folders…</div></aside><section class="box"><div class="toolbar"><input class="search" id="query" placeholder="Search this folder…"><button class="ghost" style="background:#edf4e9;border-color:#d7e6cf;color:#244c38" id="refresh">↻</button></div><div id="list"><div class="empty">Loading messages…</div></div></section><section class="box reader" id="reader"><div class="empty">Select a message to read it here.</div></section></div>';
  $('refresh').onclick = () => loadMessages();
  let timer; $('query').oninput = () => { clearTimeout(timer); timer = setTimeout(() => { state.query = $('query').value; loadMessages(); }, 400); };
}
async function loadFolders() {
  try { const { folders } = await api('GET', '/folders'); $('folders').innerHTML = folders.map(f => '<button data-f="' + e(f.name) + '" class="' + (f.name === state.folder ? 'active' : '') + '">' + e(f.name.replace(/^INBOX$/, 'Inbox')) + '</button>').join('');
    for (const button of $('folders').querySelectorAll('button')) button.onclick = () => { state.folder = button.dataset.f; for (const other of $('folders').querySelectorAll('button')) other.classList.toggle('active', other === button); state.selected = null; $('reader').innerHTML = '<div class="empty">Select a message to read it here.</div>'; loadMessages(); };
  } catch (error) { $('folders').innerHTML = '<div class="empty">' + e(error.message) + '</div>'; }
}
async function loadMessages() {
  try {
    const query = state.query ? '&query=' + encodeURIComponent(state.query) : '';
    const { messages } = await api('GET', '/messages?folder=' + encodeURIComponent(state.folder) + '&limit=30' + query);
    state.messages = messages;
    $('list').innerHTML = messages.length ? messages.map(m => '<div class="mail ' + (m.seen ? '' : 'unseen') + ' ' + (state.selected === m.uid ? 'active' : '') + '" data-uid="' + m.uid + '">' + (m.seen ? '' : '<span class="dot"></span>') + '<strong>' + e(m.subject) + '</strong><small>' + e(m.from || '') + ' · ' + e(prettyDate(m.date)) + '</small></div>').join('') : '<div class="empty">No messages' + (state.query ? ' for “' + e(state.query) + '”' : '') + '.</div>';
    for (const row of $('list').querySelectorAll('.mail')) row.onclick = () => openMessage(Number(row.dataset.uid));
  } catch (error) { $('list').innerHTML = '<div class="empty">' + e(error.message) + '</div>'; }
}
function prettyDate(value) { const time = value ? new Date(value) : null; return time && !isNaN(time) ? time.toLocaleString() : ''; }
async function openMessage(uid) {
  state.selected = uid; try { const message = await api('GET', '/' + uid + '?folder=' + encodeURIComponent(state.folder)); renderReader(message); loadMessages(); } catch (error) { $('reader').innerHTML = '<div class="empty">' + e(error.message) + '</div>'; }
}
function renderReader(message) {
  const body = message.html ? '<iframe sandbox srcdoc="' + e(message.html) + '"></iframe>' : '<div class="body">' + e(message.text) + '</div>';
  $('reader').innerHTML = '<div class="toolbar"><span class="tag ok">' + e(state.folder) + '</span><button class="ghost" style="background:#edf4e9;border-color:#d7e6cf;color:#244c38" id="reply">Reply</button></div><h2>' + e(message.subject) + '</h2><div class="meta">' + e(message.from || '') + ' → ' + e(message.to || '') + ' · ' + e(prettyDate(message.date)) + '</div>' + body;
  $('reply').onclick = () => compose({ to: (message.from || '').match(/<([^>]+)>/)?.[1] || message.from || '', subject: /^re:/i.test(message.subject) ? message.subject : 'Re: ' + message.subject });
}
function compose(prefill = {}) {
  const overlay = document.createElement('div'); overlay.className = 'overlay';
  overlay.innerHTML = '<div class="card"><h1 style="font-size:19px">New message</h1><div class="field"><label>To</label><input id="to" value="' + e(prefill.to || '') + '"></div><div class="field"><label>Subject</label><input id="subject" value="' + e(prefill.subject || '') + '"></div><div class="field"><label>Message</label><textarea id="text"></textarea></div><div id="error" class="error" style="display:none"></div><div style="display:flex;gap:10px;justify-content:flex-end"><button class="ghost" style="background:#f0f4ee;border-color:#d7e6cf;color:#33493c" id="cancel">Cancel</button><button class="primary" id="send">Send</button></div></div>';
  document.body.appendChild(overlay);
  overlay.querySelector('#cancel').onclick = () => overlay.remove();
  overlay.querySelector('#send').onclick = async () => {
    try { await api('POST', '/send', { to: overlay.querySelector('#to').value, subject: overlay.querySelector('#subject').value, text: overlay.querySelector('#text').value }); overlay.remove(); toast('Message sent.', true); loadMessages(); }
    catch (error) { const node = overlay.querySelector('#error'); node.textContent = error.message; node.style.display = 'block'; }
  };
}
const header = document.querySelector('.top .actions');
if (header) { const composeButton = document.createElement('button'); composeButton.className = 'ghost'; composeButton.textContent = 'Compose'; composeButton.onclick = () => compose(); header.prepend(composeButton); }
boot();
`;

export function webmailPage(account) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Drevanta Mail</title>
<style>${STYLE}</style>
</head>
<body>
<header class="top"><div><strong>Drevanta<span style="color:#d1f5a4">.</span> mail</strong><small> ${account ? '· ' + account : ''}</small></div><div class="actions"><button class="ghost" id="logout">Sign out</button></div></header>
<main></main>
<p class="hint" style="display:none" id="toast"></p>
<p class="hint">Drevanta Mail connects to your own IMAP/SMTP mailbox over TLS where the server supports it. Mail DNS records are managed on the Domains page.</p>
<script>${SCRIPT}</script>
</body>
</html>`;
}
