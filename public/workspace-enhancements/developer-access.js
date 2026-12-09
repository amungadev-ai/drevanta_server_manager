/* Developer access — the shared renderer for Settings → Developer access.
 * One implementation serves both the live workspace and the platform fallback:
 * the adapter supplies transport, modal, toasts and refresh so the markup and
 * behaviour stay identical everywhere. Faithful to the agreed prototype:
 * a segmented API tokens / SSH access switch, token scope cards with search and
 * state filters, a show-once secret reveal, and the SSH manager with a
 * connection template, public/private key tabs and server-side key generation. */
(() => {
  'use strict';

  const SCOPES = [
    ['apps:read', 'List applications and read permitted configuration'],
    ['apps:write', 'Create and configure applications, set runtime environment'],
    ['sources:write', 'Upload ZIP snapshots or snapshot File Manager folders'],
    ['deployments:write', 'Queue deployments, stop or restart'],
    ['jobs:read', 'Observe operations'],
    ['jobs:cancel', 'Cancel queued operations'],
    ['logs:read', 'Read redacted operation logs'],
    ['databases:read', 'Read databases'],
    ['databases:write', 'Provision, test, back up and import databases'],
    ['storage:read', 'Read stored files'],
    ['storage:write', 'Manage stored files and buckets'],
    ['files:read', 'Read managed project files'],
    ['files:write', 'Edit managed project files'],
    ['ai:run', 'Submit bounded AI work']
  ];
  const READ_DEFAULT = ['apps:read', 'jobs:read', 'logs:read', 'databases:read', 'storage:read', 'files:read'];
  const KEY_RE = /^(ssh-ed25519|ssh-rsa)\s+/;
  const DAY = 86400000;

  const ICONS = {
    copy: '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
    search: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
    plus: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    workspace: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
    agent: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="7" width="16" height="12" rx="3"/><path d="M12 3v4M9 13h.01M15 13h.01"/></svg>',
    info: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>'
  };

  const state = new Map();
  let current = null;

  const e = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const algorithmLabel = value => value === 'ssh-rsa' ? 'RSA' : 'ED25519';
  const shortFp = fp => fp.length > 30 ? fp.slice(0, 18) + '…' + fp.slice(-6) : fp;
  const fmtDate = iso => iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
  function relText(iso) {
    const days = Math.ceil((new Date(iso).getTime() - Date.now()) / DAY);
    if (days < 0) return { text: 'expired', cls: '' };
    if (days === 0) return { text: 'expires today', cls: 'warn' };
    if (days === 1) return { text: 'expires tomorrow', cls: 'warn' };
    return { text: `expires in ${days} days`, cls: days <= 7 ? 'warn' : '' };
  }
  async function copyText(text) {
    try { await navigator.clipboard.writeText(text); }
    catch {
      const area = document.createElement('textarea');
      area.value = text; area.style.position = 'fixed'; area.style.opacity = '0';
      document.body.append(area); area.select();
      try { document.execCommand('copy'); } catch { /* jsdom and hardened browsers refuse; the value stays selected */ }
      area.remove();
    }
  }
  const projectLabel = (adapter, id) => (adapter.data.projects || []).find(project => project.id === id)?.name || id;

  /* ---------------- tokens ---------------- */
  function visibleTokens(tokens, memo) {
    const q = (memo.q || '').trim().toLowerCase();
    return tokens
      .filter(token => memo.stateFilter === 'all' || (memo.stateFilter === 'active' ? !token.revokedAt : !!token.revokedAt))
      .filter(token => !memo.scope || (memo.scope === 'workspace' ? !(token.projectIds || []).length : (token.projectIds || []).length > 0))
      .filter(token => !q || `${token.name} ${token.suffix || ''} ${((token.projectIds || []).map(id => memo.projectNames[id] || id).join(' '))}`.toLowerCase().includes(q))
      .sort((a, b) => (!!a.revokedAt) - (!!b.revokedAt) || String(a.expiresAt).localeCompare(String(b.expiresAt)));
  }

  function tokenRow(adapter, token) {
    const rel = relText(token.expiresAt), revoked = !!token.revokedAt;
    const projectIds = token.projectIds || [];
    return `<div class="dev-row">
      <div><div class="dev-name" title="${e(token.name)}">${e(token.name)}</div><div class="dev-sub mono">dv_agent_••••••${e(token.suffix || '')}</div></div>
      <div><span class="dev-tag ${projectIds.length ? 'agent' : 'workspace'}">${projectIds.length ? 'Agent' : 'Workspace'}</span></div>
      <div>${projectIds.length ? `<span class="dev-tag mono" title="${e(projectIds.join(', '))}">${e(projectIds.map(id => projectLabel(adapter, id)).join(', '))}</span>` : '<span class="dev-dim">—</span>'}</div>
      <div class="dev-exp">${fmtDate(token.expiresAt)}<span class="dev-rel ${rel.cls}">${rel.text}</span></div>
      <div><span class="dev-pill ${revoked ? 'revoked' : 'active'}">${revoked ? 'Revoked' : 'Active'}</span></div>
      <div class="dev-row-actions">${revoked
        ? `<button type="button" class="dev-btn danger-ghost sm" data-dev-action="token-delete" data-dev-id="${e(token.id)}">Delete</button>`
        : `<button type="button" class="dev-btn danger-ghost sm" data-dev-action="token-revoke" data-dev-id="${e(token.id)}">Revoke</button>`}</div>
    </div>`;
  }

  function renderTokensPane(adapter, tokens, memo, root) {
    const active = tokens.filter(token => !token.revokedAt).length;
    memo.projectNames = Object.fromEntries((adapter.data.projects || []).map(project => [project.id, project.name]));
    const revokedCount = tokens.filter(token => token.revokedAt).length;
    const counts = ['workspace', 'agent'].map(scope => {
      const all = tokens.filter(token => (scope === 'agent') === ((token.projectIds || []).length > 0));
      const act = all.filter(token => !token.revokedAt).length;
      return { scope, act, rev: all.length - act };
    });
    const list = visibleTokens(tokens, memo);
    const rows = list.length ? list.map(token => tokenRow(adapter, token)).join('')
      : `<div class="dev-empty"><strong>No tokens match these filters</strong>Try a different scope, state or search term.<div><button type="button" class="dev-btn sm" data-dev-action="clear-filters">Clear filters</button></div></div>`;
    const foot = memo.stateFilter === 'active' && revokedCount ? `<span>${revokedCount} revoked token${revokedCount === 1 ? '' : 's'} hidden</span><div class="dev-foot-actions"><button type="button" class="dev-link" data-dev-action="show-revoked">Show revoked</button><button type="button" class="dev-link danger" data-dev-action="delete-all-revoked">Delete all revoked</button></div>`
      : memo.stateFilter === 'revoked' && revokedCount ? `<span>${revokedCount} revoked token${revokedCount === 1 ? '' : 's'}</span><div class="dev-foot-actions"><button type="button" class="dev-link danger" data-dev-action="delete-all-revoked">Delete all revoked</button></div>` : '';
    const origin = adapter.origin || location.origin;
    root.innerHTML = `
      <div class="dev-head"><div><h2 class="dev-title">Developer access</h2><p class="dev-lede">Two ways in: scoped API tokens drive automation, SSH keys drive the shell.</p></div><a class="dev-btn ghost sm" href="/platform-api.md" target="_blank" rel="noopener noreferrer">API guide ↗</a></div>
      <div class="dev-seg" data-active="${memo.pane === 'ssh' ? 1 : 0}" role="tablist" aria-label="Developer access areas">
        <span class="dev-seg-thumb" aria-hidden="true"></span>
        <button type="button" class="dev-seg-btn ${memo.pane === 'tokens' ? 'active' : ''}" role="tab" aria-selected="${memo.pane === 'tokens'}" data-dev-action="seg" data-dev-pane="tokens">API tokens <span class="dev-count">${active}</span></button>
        <button type="button" class="dev-seg-btn ${memo.pane === 'ssh' ? 'active' : ''}" role="tab" aria-selected="${memo.pane === 'ssh'}" data-dev-action="seg" data-dev-pane="ssh">SSH access <span class="dev-count">${memo.authorizedCount}</span></button>
      </div>
      <section class="dev-pane ${memo.pane === 'tokens' ? 'active' : ''}" data-dev-pane-tokens>
        <div class="dev-scope-row">
          ${counts.map(({ scope, act, rev }) => `<button type="button" class="dev-scope-card" data-dev-action="scope" data-dev-scope="${scope}" aria-pressed="${memo.scope === scope}">
            <span class="dev-scope-top"><span class="dev-scope-ico">${ICONS[scope]}</span>${scope === 'workspace' ? 'Workspace tokens' : 'Agent tokens'}</span>
            <span class="dev-scope-desc">${scope === 'workspace' ? 'Credentials that see every project — applications, logs and deployments.' : 'Credentials restricted to one project. Permissions, expiry and revocation are enforced by the server.'}</span>
            <span class="dev-scope-stats"><b>${act}</b> active <span class="dev-dim">· ${rev} revoked</span></span>
          </button>`).join('')}
        </div>
        <div class="dev-card">
          <div class="dev-toolbar">
            <label class="dev-search">${ICONS.search}<input type="text" data-dev-input="token-search" placeholder="Search tokens, projects…" autocomplete="off" value="${e(memo.q || '')}"></label>
            <div class="dev-chips" role="group" aria-label="Token state">${['all', 'active', 'revoked'].map(filter => `<button type="button" class="${memo.stateFilter === filter ? 'active' : ''}" data-dev-action="chip" data-dev-filter="${filter}">${filter[0].toUpperCase() + filter.slice(1)}</button>`).join('')}</div>
            ${adapter.owner ? `<button type="button" class="dev-btn primary" data-dev-action="token-create">${ICONS.plus}Create token</button>` : ''}
          </div>
          <div class="dev-tbl">${rows}</div>
          ${foot ? `<div class="dev-tbl-foot">${foot}</div>` : ''}
        </div>
        <div class="dev-card">
          <div class="dev-card-head"><div><h3>Direct agent deployment</h3><p>GitHub is optional. All adapters submit the same resource and deployment operations.</p></div><a class="dev-btn ghost sm" href="/platform-api.md" target="_blank" rel="noopener noreferrer">API reference ↗</a></div>
          <div class="dev-snippets">
            ${[['CLI', 'node server/cli.mjs help'], ['MCP adapter', 'node server/mcp.mjs'], ['Protected env', `DREVANTA_URL=${origin}\nDREVANTA_TOKEN=dv_agent_…\nDREVANTA_AGENT_ROOT=./src`]].map(([label, code]) => `<div class="dev-snippet"><div class="dev-snippet-head"><span>${label}</span><button type="button" class="dev-copy-mini" data-dev-copy="${e(code)}">copy</button></div><pre><code>${e(code)}</code></pre></div>`).join('')}
          </div>
        </div>
      </section>
      <section class="dev-pane ${memo.pane === 'ssh' ? 'active' : ''}" data-dev-pane-ssh>${sshPane(adapter, memo)}</section>`;
    const search = root.querySelector('[data-dev-input=token-search]');
    search.addEventListener('input', () => { memo.q = search.value; renderListOnly(adapter, memo, root); });
  }

  function renderListOnly(adapter, memo, root) {
    const wrap = root.querySelector('[data-dev-pane-tokens] .dev-tbl');
    if (!wrap) return;
    const list = visibleTokens(memo.tokens, memo);
    const revokedCount = memo.tokens.filter(token => token.revokedAt).length;
    wrap.innerHTML = list.length ? list.map(token => tokenRow(adapter, token)).join('')
      : `<div class="dev-empty"><strong>No tokens match these filters</strong>Try a different scope, state or search term.<div><button type="button" class="dev-btn sm" data-dev-action="clear-filters">Clear filters</button></div></div>`;
    const card = wrap.closest('.dev-card');
    card.querySelector('.dev-tbl-foot')?.remove();
    const foot = memo.stateFilter === 'active' && revokedCount ? `<span>${revokedCount} revoked token${revokedCount === 1 ? '' : 's'} hidden</span><div class="dev-foot-actions"><button type="button" class="dev-link" data-dev-action="show-revoked">Show revoked</button><button type="button" class="dev-link danger" data-dev-action="delete-all-revoked">Delete all revoked</button></div>`
      : memo.stateFilter === 'revoked' && revokedCount ? `<span>${revokedCount} revoked token${revokedCount === 1 ? '' : 's'}</span><div class="dev-foot-actions"><button type="button" class="dev-link danger" data-dev-action="delete-all-revoked">Delete all revoked</button></div>` : '';
    if (foot) card.insertAdjacentHTML('beforeend', `<div class="dev-tbl-foot">${foot}</div>`);
  }

  /* ---------------- ssh ---------------- */
  function sshPane(adapter, memo) {
    const ssh = adapter.data.ssh || {};
    const account = ssh.account || 'drevanta-ssh';
    const host = ssh.host || adapter.host || location.hostname;
    const command = `ssh -i ~/.ssh/<key> ${ssh.port && ssh.port !== 22 ? '-p ' + ssh.port + ' ' : ''}${account}@${host}`;
    const keys = ssh.keys || [], pairs = memo.pairs || [];
    const publicRows = keys.length ? keys.map(key => keyRow(adapter, key)).join('')
      : `<div class="dev-empty"><strong>No public keys yet</strong>Paste, upload or generate one above.</div>`;
    const privateRows = pairs.length ? pairs.map(pair => pairRow(adapter, pair, keys)).join('')
      : `<div class="dev-empty"><strong>No generated key pairs</strong>Use Generate key pair to create one with a downloadable private key.</div>`;
    return `
      <div class="dev-card">
        <div class="dev-card-head"><div><h3>SSH keys</h3><p>Generate a pair on the server, paste a public key, or upload a <code>.pub</code> file. Only public keys can be authorized — private keys never leave your machine.</p></div>
          <div class="dev-actions">${adapter.owner ? `<button type="button" class="dev-btn" data-dev-action="ssh-paste">Paste key</button><button type="button" class="dev-btn" data-dev-action="ssh-upload">Upload key</button><button type="button" class="dev-btn primary" data-dev-action="ssh-generate">Generate key pair</button>` : ''}</div></div>
        <div class="dev-conn-strip"><span class="dev-label">Connection template</span><code>${e(command)}</code><button type="button" class="dev-icon-btn" data-dev-copy="${e(command)}" title="Copy template" aria-label="Copy template">${ICONS.copy}</button><span class="dev-spacer"></span><span class="dev-badge">key-only</span><span class="dev-badge">no root · no sudo · no docker</span></div>
        <div class="dev-conn-hint">The endpoint <code>${e(account)}@${e(host)}</code> is fixed for every key — it identifies the server, not you. Replace <code>&lt;key&gt;</code> with a private-key filename from the <strong>Private keys</strong> tab. Your identity comes entirely from the private key you present.</div>
        ${(ssh.hostKeyFingerprints || []).length ? `<p class="dev-hostkeys mono">${(ssh.hostKeyFingerprints || []).map(value => e(value)).join('<br>')}</p>` : ''}
        <div class="dev-keys-tabs" role="tablist" aria-label="SSH key collections">
          <button type="button" class="dev-keys-tab ${memo.keysPane === 'public' ? 'active' : ''}" role="tab" aria-selected="${memo.keysPane === 'public'}" data-dev-action="keys-tab" data-dev-keys-pane="public">Public keys <span class="dev-count">${keys.length}</span></button>
          <button type="button" class="dev-keys-tab ${memo.keysPane === 'private' ? 'active' : ''}" role="tab" aria-selected="${memo.keysPane === 'private'}" data-dev-action="keys-tab" data-dev-keys-pane="private">Private keys <span class="dev-count">${pairs.length}</span></button>
        </div>
        <div class="dev-keys-pane ${memo.keysPane === 'public' ? 'active' : ''}" data-dev-keys-public>
          <div class="dev-keys-desc">The only keys the server trusts. Includes pasted and uploaded public keys, plus the public halves of generated pairs. <strong>Authorize</strong> adds the key to the managed block in <code>authorized_keys</code>; <strong>Deauthorize</strong> removes it without deleting the entry.</div>
          <div data-dev-list="public">${publicRows}</div>
        </div>
        <div class="dev-keys-pane ${memo.keysPane === 'private' ? 'active' : ''}" data-dev-keys-private>
          <div class="dev-keys-desc">Key pairs generated on this server. Download the private half and connect with <code>ssh -i</code>. Authorization of the public half is managed in <strong>Public keys</strong>.</div>
          <div data-dev-list="private">${privateRows}</div>
        </div>
        <div class="dev-callout">${ICONS.info}<span>Deauthorizing or deleting a key updates the server's managed block on the next reconciliation. Existing sessions and separately added keys require separate review. Root SSH access is unchanged.</span></div>
        <input type="file" data-dev-input="upload" accept=".pub,text/plain" hidden>
      </div>`;
  }

  function keyRow(adapter, key) {
    const authorized = key.authorized !== false;
    return `<div class="dev-key-row" data-dev-id="${e(key.id)}">
      <div>
        <div class="dev-key-name">${e(key.name)}<span class="dev-tag">${e(key.algorithm === 'ssh-rsa' ? 'RSA' : 'ED25519')}</span>${key.source === 'generated' ? '<span class="dev-tag">From pair</span>' : key.source === 'uploaded' ? '<span class="dev-tag">Uploaded</span>' : '<span class="dev-tag">Pasted</span>'}
          <span class="dev-pill ${authorized ? 'active' : 'pending'}">${authorized ? 'Authorized' : 'Not authorized'}</span></div>
        <div class="dev-key-fp"><code title="${e(key.fingerprint)}">${e(shortFp(key.fingerprint))}</code><button type="button" class="dev-icon-btn" data-dev-copy="${e(key.fingerprint)}" title="Copy fingerprint" aria-label="Copy fingerprint">${ICONS.copy}</button><span class="dev-dim">· added ${fmtDate(key.createdAt)}</span></div>
      </div>
      <div class="dev-key-actions">
        ${adapter.owner ? (authorized
          ? `<button type="button" class="dev-btn ghost sm" data-dev-action="key-deauthorize" data-dev-id="${e(key.id)}">Deauthorize</button>`
          : `<button type="button" class="dev-btn primary sm" data-dev-action="key-authorize" data-dev-id="${e(key.id)}">Authorize</button>`) : ''}
        <button type="button" class="dev-btn ghost sm" data-dev-action="key-details" data-dev-id="${e(key.id)}">Details</button>
        ${adapter.owner ? `<button type="button" class="dev-btn danger-ghost sm" data-dev-action="key-delete" data-dev-id="${e(key.id)}">Delete</button>` : ''}
      </div>
    </div>`;
  }

  function pairRow(adapter, pair, keys) {
    const twin = keys.find(key => key.pairId === pair.id);
    const ready = twin && twin.authorized !== false;
    return `<div class="dev-key-row" data-dev-id="${e(pair.id)}">
      <div>
        <div class="dev-key-name">${e(pair.name)}<span class="dev-tag">${e(pair.type === 'rsa-4096' ? 'RSA 4096' : pair.type === 'rsa-2048' ? 'RSA 2048' : 'ED25519')}</span>
          <span class="dev-pill ${ready ? 'active' : 'pending'}">${ready ? 'Ready' : 'Awaiting authorization'}</span></div>
        <div class="dev-key-fp"><code title="${e(pair.fingerprint)}">${e(shortFp(pair.fingerprint))}</code><button type="button" class="dev-icon-btn" data-dev-copy="${e(pair.fingerprint)}" title="Copy fingerprint" aria-label="Copy fingerprint">${ICONS.copy}</button><span class="dev-dim">· created ${fmtDate(pair.createdAt)}</span></div>
      </div>
      <div class="dev-key-actions">
        <button type="button" class="dev-btn ghost sm" data-dev-action="pair-download" data-dev-id="${e(pair.id)}">Download</button>
        <button type="button" class="dev-btn ghost sm" data-dev-action="pair-details" data-dev-id="${e(pair.id)}">Details</button>
        ${adapter.owner ? `<button type="button" class="dev-btn danger-ghost sm" data-dev-action="pair-delete" data-dev-id="${e(pair.id)}">Delete</button>` : ''}
      </div>
    </div>`;
  }

  /* ---------------- modals ---------------- */
  function modalShell(adapter, title, sub, body, actions) { adapter.modal.set(title, sub, body, actions); }

  function confirmModal(adapter, pending, title, body, label, run) {
    current.pending = { run };
    modalShell(adapter, title, body, '', `<button type="button" class="dev-btn ghost" data-dev-action="confirm-cancel">Cancel</button><button type="button" class="dev-btn danger" data-dev-action="confirm-accept">${e(label)}</button>`);
  }

  function openCreateToken(adapter) {
    const projects = adapter.data.projects || [];
    const body = `<form data-dev-form="dev-token">
      <div class="dev-field"><label for="dev-token-name">Name</label><input id="dev-token-name" name="name" type="text" placeholder="e.g. deploy-agent-prod" autocomplete="off" required maxlength="80"></div>
      <div class="dev-field"><span class="dev-field-label">Scope</span>
        <div class="dev-radio-row">
          <label class="dev-radio-card"><input type="radio" name="scope" value="workspace" checked><span>Workspace<small>All projects · sees everything the permissions allow</small></span></label>
          <label class="dev-radio-card"><input type="radio" name="scope" value="agent"><span>Agent<small>Restricted to one project</small></span></label>
        </div></div>
      <div class="dev-field" data-dev-proj hidden><label for="dev-token-project">Project</label><select id="dev-token-project" name="projectId">${projects.map(project => `<option value="${e(project.id)}">${e(project.name)}</option>`).join('')}</select></div>
      <div class="dev-field"><span class="dev-field-label">Permissions</span>
        <div class="dev-perm-grid">${SCOPES.map(([scope, description]) => `<label class="dev-perm" title="${e(description)}"><input type="checkbox" name="scopes" value="${scope}" ${READ_DEFAULT.includes(scope) ? 'checked' : ''}><span>${scope}</span></label>`).join('')}</div>
        <span class="dev-hint">Start narrow. Read scopes are preselected; write scopes let an agent change things.</span></div>
      <div class="dev-field"><label for="dev-token-days">Expires</label><select id="dev-token-days" name="days"><option value="7">In 7 days</option><option value="30" selected>In 30 days</option><option value="90">In 90 days</option></select></div>
    </form>`;
    const actions = `<button type="button" class="dev-btn ghost" data-dev-action="modal-close">Cancel</button><button type="button" class="dev-btn primary" data-dev-action="token-submit">Create token</button>`;
    modalShell(adapter, 'Create API token', 'The token is shown once. Store it in the agent\u2019s protected environment — never in source control.', body, actions);
    const modalNode = adapter.modal.node();
    modalNode.querySelectorAll('input[name=scope]').forEach(radio => radio.addEventListener('change', () => { const field = modalNode.querySelector('[data-dev-proj]'); if (field) field.hidden = modalNode.querySelector('input[name=scope]:checked').value !== 'agent'; }));
  }

  async function submitCreateToken(adapter) {
    const modalNode = adapter.modal.node();
    const form = modalNode.querySelector('[data-dev-form=dev-token]');
    const scopes = [...form.querySelectorAll('input[name=scopes]:checked')].map(box => box.value);
    const scope = form.querySelector('input[name=scope]:checked').value;
    if (!scopes.length) { adapter.toast('Choose at least one permission.', true); return; }
    const outcome = await adapter.request('/tokens', 'POST', { name: form.elements.name.value, scopes, projectIds: scope === 'agent' ? [form.elements.projectId.value] : [], days: Number(form.elements.days.value) });
    adapter.refresh();
    modalShell(adapter, 'Copy your token', 'This is the only time the full token is shown. Store it in the agent\u2019s protected environment.', `<div class="dev-reveal"><code data-dev-secret>${e(outcome.token)}</code><button type="button" class="dev-btn sm" data-dev-copy="${e(outcome.token)}">Copy</button></div>`, `<button type="button" class="dev-btn primary" data-dev-action="modal-close">Done</button>`);
    adapter.toast('Token created.');
  }

  async function revokeToken(adapter, id) {
    const token = (memo().tokens || []).find(item => item.id === id);
    confirmModal(adapter, {}, `Revoke ${token ? '\u201C' + token.name + '\u201D' : 'this token'}?`, `Any application or agent using this token loses access immediately. This can\u2019t be undone.`, 'Revoke token', async () => {
      await adapter.request('/tokens/' + id, 'DELETE', {});
      adapter.toast('Token revoked.');
      await adapter.refresh();
    });
  }

  function deleteToken(adapter, id) {
    const token = (memo().tokens || []).find(item => item.id === id);
    confirmModal(adapter, {}, `Delete ${token ? '\u201C' + token.name + '\u201D' : 'this token'}?`, 'This permanently removes the revoked token\u2019s record. No live access is lost — the token was already revoked.', 'Delete token', async () => {
      await adapter.request('/tokens/' + id, 'DELETE', {});
      adapter.toast('Token deleted.');
      await adapter.refresh();
    });
  }

  async function deleteAllRevoked(adapter) {
    const revoked = (memo().tokens || []).filter(token => token.revokedAt);
    if (!revoked.length) return;
    confirmModal(adapter, {}, `Delete ${revoked.length} revoked token${revoked.length === 1 ? '' : 's'}?`, 'This permanently removes the revoked tokens\u2019 records. Revoked tokens grant no access, so nothing live loses anything.', `Delete ${revoked.length} token${revoked.length === 1 ? '' : 's'}`, async () => {
      for (const token of revoked) await adapter.request('/tokens/' + token.id, 'DELETE', {});
      adapter.toast(`Deleted ${revoked.length} token${revoked.length === 1 ? '' : 's'}.`);
      await adapter.refresh();
    });
  }

  function openPasteKey(adapter, options = {}) {
    const upload = options.mode === 'upload';
    const body = `<form data-dev-form="dev-ssh-paste">
      <div class="dev-field"><label for="dev-key-name">Key name</label><input id="dev-key-name" name="name" type="text" placeholder="e.g. my-laptop" autocomplete="off" maxlength="80" value="${e(options.name || '')}"></div>
      <div class="dev-field"><label for="dev-key-value">Public key</label><textarea id="dev-key-value" name="publicKey" rows="4" placeholder="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5\u2026 user@host">${e(options.value || '')}</textarea><div class="dev-fmt-hint" data-dev-fmt aria-live="polite"></div><span class="dev-hint">Private keys never leave your computer.</span></div>
      <label class="dev-radio-card"><input type="checkbox" name="authorized" checked><span>Authorize this key immediately<small>Adds it to the server\u2019s managed authorized_keys block</small></span></label>
    </form>`;
    const actions = `<button type="button" class="dev-btn ghost" data-dev-action="modal-close">Cancel</button><button type="button" class="dev-btn primary" data-dev-action="ssh-paste-submit">${upload ? 'Upload key' : 'Add key'}</button>`;
    modalShell(adapter, upload ? 'Upload public key' : 'Paste public key', upload ? 'Choose a <code>.pub</code> file from your machine. The private half never leaves your computer.' : 'Paste the public key you want to add. It starts with <code>ssh-ed25519</code> or <code>ssh-rsa</code>.', body, actions);
    const area = adapter.modal.node().querySelector('[data-dev-form=dev-ssh-paste] [name=publicKey]');
    const validate = () => { const hint = adapter.modal.node().querySelector('[data-dev-fmt]'); if (!hint) return; const value = area.value.trim(); if (!value) { hint.className = 'dev-fmt-hint'; hint.textContent = ''; } else if (KEY_RE.test(value)) { hint.className = 'dev-fmt-hint show ok'; hint.textContent = '\u2713 Looks like a valid public key.'; } else { hint.className = 'dev-fmt-hint show err'; hint.textContent = '\u2715 The key should start with ssh-ed25519 or ssh-rsa.'; } };
    area.addEventListener('input', validate);
    if (options.value) validate();
  }

  async function submitPasteKey(adapter, source) {
    const form = adapter.modal.node().querySelector('[data-dev-form=dev-ssh-paste]');
    const publicKey = form.elements.publicKey.value.trim();
    if (!KEY_RE.test(publicKey)) { adapter.toast('That does not look like a public key.', true); return; }
    const outcome = await adapter.request('/ssh-keys', 'POST', { name: form.elements.name.value || publicKey.split(/\s+/).pop() || 'Untitled key', publicKey, authorized: form.elements.authorized.checked, source });
    adapter.modal.close();
    await adapter.watch(outcome.operation, 'Apply SSH public key');
  }

  function openGenerateKey(adapter) {
    const body = `<form data-dev-form="dev-ssh-generate">
      <div class="dev-field"><label for="dev-gen-name">Key name</label><input id="dev-gen-name" name="name" type="text" placeholder="e.g. ci-deploy" autocomplete="off" maxlength="63" required><span class="dev-hint">This becomes the private-key filename: <code>~/.ssh/&lt;name&gt;</code>.</span></div>
      <div class="dev-field"><label for="dev-gen-comment">Comment (optional)</label><input id="dev-gen-comment" name="comment" type="text" placeholder="admin@yourdomain.com" maxlength="128" autocomplete="off"></div>
      <div class="dev-field"><label for="dev-gen-type">Key type</label><select id="dev-gen-type" name="type"><option value="ed25519" selected>ED25519 (recommended)</option><option value="rsa-4096">RSA 4096</option><option value="rsa-2048">RSA 2048</option></select></div>
      <label class="dev-radio-card"><input type="checkbox" name="authorized" checked><span>Authorize the public half immediately<small>Adds it to the server\u2019s managed authorized_keys block</small></span></label>
    </form>`;
    modalShell(adapter, 'Generate key pair', 'The host agent generates the pair with <code>ssh-keygen</code>. The public half is added to <strong>Public keys</strong>, where you can authorize it; the private half is shown once and can be re-downloaded.', body,
      `<button type="button" class="dev-btn ghost" data-dev-action="modal-close">Cancel</button><button type="button" class="dev-btn primary" data-dev-action="ssh-generate-submit">Generate</button>`);
  }

  async function submitGenerateKey(adapter) {
    const form = adapter.modal.node().querySelector('[data-dev-form=dev-ssh-generate]');
    const name = form.elements.name.value.trim();
    if (!name) { adapter.toast('Key name is required.', true); return; }
    const outcome = await adapter.request('/ssh-key-pairs', 'POST', { name, comment: form.elements.comment.value, type: form.elements.type.value, authorized: form.elements.authorized.checked });
    adapter.modal.close();
    await adapter.watch(outcome.operation, 'Generate key pair', async () => {
      const full = await adapter.request('/ssh-key-pairs/' + outcome.pair.id);
      showPairCreated(adapter, full);
    });
  }

  function showPairCreated(adapter, pair) {
    const command = `ssh -i ~/.ssh/${e(pair.fileName)} ${e((adapter.data.ssh || {}).account || 'drevanta-ssh')}@${e((adapter.data.ssh || {}).host || adapter.host || location.hostname)}`;
    modalShell(adapter, 'Key pair created', `The public half has been added to Public keys${pair.authorized !== false ? ' and is <strong>authorized</strong> — you can connect right away.' : ' but is <strong>not yet authorized</strong> — open the Public keys tab to authorize it before connecting.'}`,
      `<div class="dev-field"><span class="dev-field-label">Connect with this key</span><div class="dev-conn-mini"><code>${e(command)}</code><button type="button" class="dev-icon-btn" data-dev-copy="${e(command)}" title="Copy command" aria-label="Copy command">${ICONS.copy}</button></div><span class="dev-hint">Save the downloaded key as <code>~/.ssh/${e(pair.fileName)}</code>, then run the command above.</span></div>
       <div class="dev-field"><span class="dev-field-label">Private key</span><div class="dev-key-block">${e(pair.privateKey)}</div><span class="dev-hint">Handle with care — this is the private half.</span></div>
       <div class="dev-field"><span class="dev-field-label">Public key</span><div class="dev-key-block">${e(pair.publicKey)}</div></div>`,
      `<button type="button" class="dev-btn" data-dev-action="pair-download" data-dev-id="${e(pair.id)}">Download private key</button><button type="button" class="dev-btn primary" data-dev-action="modal-close">Done</button>`);
    adapter.toast('Key pair generated.');
  }

  async function downloadPrivate(adapter, id) {
    const pair = await adapter.request('/ssh-key-pairs/' + id);
    const blob = new Blob([pair.privateKey], { type: 'application/x-pem-file' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = pair.fileName || 'generated_key';
    document.body.append(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    adapter.toast('Private key downloaded.');
  }

  async function pairDetails(adapter, id) {
    const pair = await adapter.request('/ssh-key-pairs/' + id);
    const twin = (memo().pairs || []).length ? (adapter.data.ssh.keys || []).find(key => key.pairId === id) : null;
    const ready = twin ? twin.authorized !== false : false;
    const command = `ssh -i ~/.ssh/${e(pair.fileName)} ${e((adapter.data.ssh || {}).account || 'drevanta-ssh')}@${e((adapter.data.ssh || {}).host || adapter.host || location.hostname)}`;
    modalShell(adapter, pair.name, 'Private key pair. The private half is yours; the public half is what the server trusts.',
      `<div class="dev-field"><span class="dev-field-label">Status</span><div class="dev-tag-row"><span class="dev-tag">${e(pair.type === 'rsa-4096' ? 'RSA 4096' : pair.type === 'rsa-2048' ? 'RSA 2048' : 'ED25519')}</span><span class="dev-pill ${ready ? 'active' : 'pending'}">${ready ? 'Ready' : 'Awaiting authorization'}</span></div></div>
       <div class="dev-field"><span class="dev-field-label">Fingerprint</span><div class="dev-key-block">${e(pair.fingerprint)}</div></div>
       <div class="dev-field"><span class="dev-field-label">Connect with this key</span><div class="dev-conn-mini"><code>${e(command)}</code><button type="button" class="dev-icon-btn" data-dev-copy="${e(command)}" title="Copy command" aria-label="Copy command">${ICONS.copy}</button></div><span class="dev-hint">Save the downloaded key as <code>~/.ssh/${e(pair.fileName)}</code>, then run the command above.</span></div>
       <div class="dev-field"><span class="dev-field-label">Public key</span><div class="dev-key-block">${e(pair.publicKey)}</div></div>
       <div class="dev-field"><span class="dev-field-label">Private key</span><div class="dev-key-block">${e(pair.privateKey)}</div><span class="dev-hint">Handle with care — this is the private half.</span></div>`,
      `<button type="button" class="dev-btn ghost" data-dev-action="modal-close">Close</button><button type="button" class="dev-btn" data-dev-action="pair-download" data-dev-id="${e(pair.id)}">Download private key</button><button type="button" class="dev-btn primary" data-dev-copy="${e(pair.publicKey)}">Copy public key</button>`);
  }

  function keyDetails(adapter, key) {
    const authorized = key.authorized !== false;
    const ssh = adapter.data.ssh || {};
    modalShell(adapter, key.name, authorized ? 'Authorized — can log in as <code>drevanta-ssh</code> with its private half.' : 'Not authorized. Authorize to allow login.',
      `<div class="dev-field"><span class="dev-field-label">Status</span><div class="dev-tag-row"><span class="dev-tag">${e(key.algorithm === 'ssh-rsa' ? 'RSA' : 'ED25519')}</span><span class="dev-tag">${key.source === 'generated' ? 'From pair' : key.source === 'uploaded' ? 'Uploaded' : 'Pasted'}</span><span class="dev-pill ${authorized ? 'active' : 'pending'}">${authorized ? 'Authorized' : 'Not authorized'}</span></div></div>
       <div class="dev-field"><span class="dev-field-label">Fingerprint</span><div class="dev-key-block">${e(key.fingerprint)}</div></div>
       <div class="dev-field"><span class="dev-field-label">Public key</span><div class="dev-key-block">${e(key.fingerprint)}</div></div>
       <div class="dev-field"><span class="dev-field-label">Connect</span><div class="dev-conn-mini"><code>ssh -i ~/.ssh/&lt;your-key&gt; ${e(ssh.account || 'drevanta-ssh')}@${e(ssh.host || adapter.host || location.hostname)}</code></div><span class="dev-hint">Use the private half that matches this public key. The endpoint is fixed — your identity comes from the private key.</span></div>`,
      `<button type="button" class="dev-btn ghost" data-dev-action="modal-close">Close</button>${adapter.owner ? (authorized
        ? `<button type="button" class="dev-btn ghost" data-dev-action="key-deauthorize" data-dev-id="${e(key.id)}">Deauthorize</button>`
        : `<button type="button" class="dev-btn ghost" data-dev-action="key-authorize" data-dev-id="${e(key.id)}">Authorize</button>`) : ''}<button type="button" class="dev-btn primary" data-dev-copy="${e(key.fingerprint)}">Copy fingerprint</button>`);
  }

  function authorizeKey(adapter, id, authorized) {
    current.pending = { run: async () => {
      const outcome = await adapter.request('/ssh-keys/' + id, 'PUT', { authorized });
      await adapter.watch(outcome.operation, authorized ? 'Authorize SSH key' : 'Deauthorize SSH key');
    } };
    (current.pending.run)().catch(error => adapter.toast(error.message, true));
    current.pending = null;
  }

  function deleteKey(adapter, id) {
    const key = (adapter.data.ssh.keys || []).find(item => item.id === id);
    confirmModal(adapter, {}, `Delete ${key ? '\u201C' + key.name + '\u201D' : 'this key'}?`, 'This removes the public key entry and updates the server\u2019s managed block. Existing sessions require separate review. Root SSH access is unchanged.', 'Delete key', async () => {
      const outcome = await adapter.request('/ssh-keys/' + id, 'DELETE', {});
      await adapter.watch(outcome.operation, 'Delete SSH key');
    });
  }

  function deletePair(adapter, id) {
    const pair = (memo().pairs || []).find(item => item.id === id);
    confirmModal(adapter, {}, `Delete ${pair ? '\u201C' + pair.name + '\u201D' : 'this key pair'}?`, 'This removes the key pair — the private half and its public entry. Existing sessions require separate review. Root SSH access is unchanged.', 'Delete key pair', async () => {
      const outcome = await adapter.request('/ssh-key-pairs/' + id, 'DELETE', {});
      await adapter.watch(outcome.operation, 'Delete key pair');
    });
  }

  /* ---------------- render + events ---------------- */
  function memo() { return state.get(current?.stateKey || 'default'); }

  /* Skip fills for roots detached by a newer render, so overlapping refreshes
   * never leave a stale or half-written panel behind. */
  async function render(root, adapter) {
    current = { root, adapter, stateKey: adapter.stateKey || 'dev-access', pending: null };
    const memoData = state.get(current.stateKey) || { pane: 'tokens', stateFilter: 'active', scope: null, q: '', keysPane: 'public' };
    state.set(current.stateKey, memoData);
    adapter.data.projects = adapter.data.projects || [];
    memoData.projectNames = Object.fromEntries(adapter.data.projects.map(project => [project.id, project.name]));
    memoData.authorizedCount = (adapter.data.ssh?.keys || []).filter(key => key.authorized !== false).length;
    /* Paint the last known state immediately so the panel never sits empty,
     * then repaint with fresh collections once the requests land. */
    if (memoData.tokens) renderTokensPane(adapter, memoData.tokens, memoData, root);
    if (!root.isConnected) return;
    let tokens = [], pairs = [];
    try { const tokensOut = await adapter.request('/tokens'); tokens = tokensOut.tokens || tokensOut; } catch { tokens = memoData.tokens || []; }
    try { const pairsOut = await adapter.request('/ssh-key-pairs'); pairs = pairsOut.pairs || []; } catch { pairs = memoData.pairs || []; }
    if (!root.isConnected) return;
    if (!adapter.data.ssh) { try { adapter.data.ssh = await adapter.request('/ssh-keys'); } catch { adapter.data.ssh = { keys: memoData.sshKeys || [] }; } }
    memoData.tokens = tokens; memoData.pairs = pairs; memoData.sshKeys = adapter.data.ssh.keys || [];
    memoData.authorizedCount = (adapter.data.ssh.keys || []).filter(key => key.authorized !== false).length;
    memoData.authorizedCount = (adapter.data.ssh?.keys || []).filter(key => key.authorized !== false).length;
    adapter.data.projects = adapter.data.projects || [];
    renderTokensPane(adapter, tokens, memoData, root);
    window.__devFill = { len: root.innerHTML.length, live: root.isConnected, rev: root.dataset?.devRevision, pane: memoData.pane, sshLen: (adapter.data.ssh?.keys || []).length, tokens: memoData.tokens ? memoData.tokens.length : -1 };
  }

  function rerender() {
    if (!current) return;
    render(current.root, current.adapter).catch(error => { window.__devRenderError = error.message; current.adapter.toast(error.message, true); });
  }

  document.addEventListener('click', event => {
    if (!current || !document.body.contains(current.root)) return;
    const actionNode = event.target.closest?.('[data-dev-action]');
    const copyNode = event.target.closest?.('[data-dev-copy]');
    if (copyNode) { event.preventDefault(); copyText(copyNode.dataset.devCopy); current.adapter.toast('Copied to clipboard.'); return; }
    if (!actionNode) return;
    const action = actionNode.dataset.devAction, id = actionNode.dataset.devId, adapter = current.adapter, m = memo();
    const runner = {
      seg: () => { m.pane = actionNode.dataset.devPane; rerender(); },
      chip: () => { m.stateFilter = actionNode.dataset.devFilter; rerender(); },
      scope: () => { m.scope = m.scope === actionNode.dataset.devScope ? null : actionNode.dataset.devScope; rerender(); },
      'clear-filters': () => { m.stateFilter = 'all'; m.scope = null; m.q = ''; rerender(); },
      'show-revoked': () => { m.stateFilter = 'revoked'; rerender(); },
      'token-create': () => openCreateToken(adapter),
      'token-submit': () => submitCreateToken(adapter).catch(error => adapter.toast(error.message, true)),
      'token-revoke': () => revokeToken(adapter, id),
      'token-delete': () => deleteToken(adapter, id),
      'delete-all-revoked': () => deleteAllRevoked(adapter),
      'ssh-paste': () => openPasteKey(adapter, { mode: 'paste' }),
      'ssh-upload': () => current.root.querySelector('[data-dev-input=upload]')?.click(),
      'ssh-paste-submit': () => submitPasteKey(adapter, actionNode.textContent.trim().startsWith('Upload') ? 'uploaded' : 'pasted').catch(error => adapter.toast(error.message, true)),
      'ssh-generate': () => openGenerateKey(adapter),
      'ssh-generate-submit': () => submitGenerateKey(adapter).catch(error => adapter.toast(error.message, true)),
      'keys-tab': () => { m.keysPane = actionNode.dataset.devKeysPane; rerender(); },
      'key-authorize': () => authorizeKey(adapter, id, true),
      'key-deauthorize': () => authorizeKey(adapter, id, false),
      'key-details': () => keyDetails(adapter, (adapter.data.ssh.keys || []).find(key => key.id === id)),
      'key-delete': () => deleteKey(adapter, id),
      'pair-download': () => downloadPrivate(adapter, id).catch(error => adapter.toast(error.message, true)),
      'pair-details': () => pairDetails(adapter, id).catch(error => adapter.toast(error.message, true)),
      'pair-delete': () => deletePair(adapter, id),
      'modal-close': () => adapter.modal.close(),
      'confirm-cancel': () => { current.pending = null; adapter.modal.close(); },
      'confirm-accept': () => { const run = current.pending?.run; current.pending = null; adapter.modal.close(); if (run) run().catch(error => adapter.toast(error.message, true)); }
    }[action];
    if (runner) { event.preventDefault(); runner(); }
  });

  document.addEventListener('change', event => {
    if (!current || !document.body.contains(current.root)) return;
    if (event.target.closest?.('[data-dev-input=upload]') && event.target.files?.[0]) {
      const file = event.target.files[0];
      const reader = new FileReader();
      reader.onload = () => { openPasteKey(current.adapter, { mode: 'upload', name: file.name.replace(/\.pub$/i, ''), value: String(reader.result || '') }); };
      reader.readAsText(file);
      event.target.value = '';
    }
  });

  window.addEventListener('pagehide', () => { current = null; });
  window.DrevantaDeveloperAccess = Object.freeze({ render });
})();
