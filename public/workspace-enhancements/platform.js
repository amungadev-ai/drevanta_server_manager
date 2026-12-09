/* Connected single-VPS workspace. Original v1.7 controllers remain unchanged. */
(() => {
  'use strict';
  if (window.DrevantaConnectedPlatform) return;
  const main = document.getElementById('main'); if (!main) return;
  const escape = value => String(value ?? '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
  const safeRead = key => { try { return localStorage.getItem(key); } catch { return null; } };
  const safeWrite = (key, value) => { try { localStorage.setItem(key, value); } catch {} };
  let endpoint = window.DrevantaWorkspaceController ? location.origin : safeRead('drevanta-control-url') || location.origin, token = '', session = null, status = null, data = {}, renderKey = '', busy = false, fieldId = 0;
  let jobTimer, cookieSession = false, booting = true, navigating = false;
  const normalConsole = !!window.DrevantaWorkspaceController, authenticated = () => !!token || cookieSession;
  if (normalConsole) document.documentElement.dataset.authState = 'checking';
  function signIn() { if (navigating) return; navigating = true; const hash = /^#(?:claim|token)=/.test(location.hash) ? '#overview' : location.hash; location.replace('/login/?next=' + encodeURIComponent(location.pathname + location.search + hash)); }
  let selectedProject = safeRead('drevanta-project') || '', currentJob = null, dialog = null, revision = 0, lastError = '', filesTab = 'projects', fileApp = '', filePath = '.';
  const route = () => location.hash.replace(/^#/, '').split('/');
  const button = (text, action, id = '', tone = '') => `<button type="button" class="button ${tone}" data-platform-action="${escape(action)}" data-id="${escape(id)}">${escape(text)}</button>`;
  const link = (text, hash) => `<a class="button" href="#${escape(hash)}">${escape(text)}</a>`;
  const state = value => `<span class="platform-state" data-state="${escape(value)}">${escape(String(value || 'unknown').replaceAll('_', ' '))}</span>`;
  const field = (text, name, value = '', type = 'text', help = '') => { const id = `platform-field-${++fieldId}`; return `<div class="field"><label for="${id}">${escape(text)}</label><input id="${id}" name="${escape(name)}" type="${type}" value="${type === 'password' ? '' : escape(value)}" ${type === 'password' ? 'autocomplete="new-password"' : ''}>${help ? `<small>${escape(help)}</small>` : ''}</div>`; };
  const select = (text, name, values, selected = '') => { const id = `platform-field-${++fieldId}`; return `<div class="field"><label for="${id}">${escape(text)}</label><select id="${id}" name="${name}">${values.map(([value, label]) => `<option value="${escape(value)}" ${value === selected ? 'selected' : ''}>${escape(label)}</option>`).join('')}</select></div>`; };
  const textArea = (text, name, value = '', help = '') => { const id = `platform-field-${++fieldId}`; return `<div class="field"><label for="${id}">${escape(text)}</label><textarea id="${id}" name="${name}" rows="4" spellcheck="false">${escape(value)}</textarea>${help ? `<small>${escape(help)}</small>` : ''}</div>`; };
  const form = (name, content, label, id = '') => `<form class="platform-form" data-platform-form="${name}" data-id="${escape(id)}">${content}<p class="platform-error" role="alert" data-platform-error></p><div class="platform-form-actions"><button class="button primary" type="submit">${escape(label)}</button></div></form>`;
  const empty = (text, action = '') => `<div class="platform-empty"><p>${escape(text)}</p>${action}</div>`;
  const panel = (title, description, content, controls = '') => `<section class="panel platform-panel"><div class="platform-panel-heading"><div><h2>${escape(title)}</h2>${description ? `<p>${escape(description)}</p>` : ''}</div>${controls}</div>${content}</section>`;
  const table = (headers, rows) => `<div class="table-wrap" tabindex="0"><table class="data-table"><thead><tr>${headers.map(header => `<th scope="col">${escape(header)}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>`;
  const projectOptions = () => (data.projects || []).map(project => [project.id, project.name]);
  const scoped = collection => (data[collection] || []).filter(value => !selectedProject || value.projectId === selectedProject);
  const currentProject = () => (data.projects || []).find(value => value.id === selectedProject);
  function validateEndpoint(value) {
    const url = new URL(value); if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) throw Error('Use HTTPS, or a localhost address reached through an SSH tunnel.');
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw Error('Enter the server origin without a path or embedded credentials.'); return url.origin;
  }
  async function request(path, method = 'GET', body, options = {}) {
    const binary = body instanceof Blob || body instanceof ArrayBuffer;
    const response = await fetch(endpoint + '/api/v1' + path, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body !== undefined ? { 'Content-Type': binary ? options.type || 'application/octet-stream' : 'application/json' } : {}), ...(['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? { 'Idempotency-Key': options.key || 'console:' + crypto.randomUUID() } : {}), ...(options.filename ? { 'X-File-Name': encodeURIComponent(options.filename) } : {}) }, body: body === undefined ? undefined : binary ? body : JSON.stringify(body), credentials: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(120000) });
    let outcome; try { outcome = await response.json(); } catch { const error = Error('This address is not serving the Drevanta control API.'); error.preview = response.status === 404 || response.headers.get('content-type')?.includes('text/html'); throw error; }
    if (!response.ok) { if (response.status === 401 && authenticated() && outcome.error?.code === 'authentication_required') { token = ''; cookieSession = false; session = null; data = {}; renderKey = ''; if (normalConsole && status?.initialized && !booting) signIn(); } const error = Error(outcome.error?.message || `The server returned ${response.status}.`); error.code = outcome.error?.code; error.status = response.status; error.preview = response.status === 404; throw error; }
    return outcome;
  }
  function toast(message, error = false) { const root = document.getElementById('toast-region'); if (!root) return; const element = document.createElement('div'); element.className = 'toast' + (error ? ' error' : ''); element.setAttribute('role', error ? 'alert' : 'status'); element.textContent = message; root.append(element); setTimeout(() => element.remove(), 6000); }
  function modal(title, content) {
    closeModal(); dialog = document.createElement('dialog'); dialog.className = 'platform-dialog';
    dialog.innerHTML = `<div class="platform-dialog-heading"><h2>${escape(title)}</h2>${button('Close', 'close-dialog', '', 'ghost')}</div><div class="platform-dialog-body">${content}</div>`;
    document.body.append(dialog); dialog.addEventListener('close', () => { dialog?.remove(); dialog = null; }); dialog.showModal();
  }
  /* Closing a dialog must not stop an in-flight operation watcher: the poll
   * continues in the background and re-renders the page when the job finishes. */
  function closeModal() { if (dialog) { const old = dialog; dialog = null; old.close(); old.remove(); } }
  function connection() {
    if (authenticated()) return `<div class="platform-connection"><div><strong>Connected to your VPS</strong><span>${escape(endpoint)} · ${session?.owner ? 'Owner session' : 'Scoped agent credential'}</span></div><div>${button('Refresh', 'refresh', '', 'small')}${button('Disconnect', 'disconnect', '', 'small ghost')}</div></div>`;
    return panel('Connect your server', 'Use the server address or your optional custom hostname. Credentials stay in memory for this browser session.', form('connect', field('Control-plane address', 'endpoint', endpoint, 'url', 'HTTPS for a remote server. HTTP localhost is supported through an SSH tunnel.') + field('Username', 'username', 'admin') + field('Password', 'password', '', 'password') + field('Authenticator or recovery code (if enabled)', 'mfaCode') + `<details><summary>Connect with an agent token instead</summary>${field('API token', 'apiToken', '', 'password')}</details>`, 'Connect'), `<a class="text-button" href="/platform-setup.md" target="_blank" rel="noopener">Setup guide</a>`);
  }
  function heading(title, description, actions = '') {
    return `<div class="page-header"><div><h1>${escape(title)}</h1><p>${escape(description)}</p></div><div class="page-header-actions">${actions}</div></div>${connection()}<div class="platform-project-filter">${select('Project', 'selectedProject', [['', 'All projects'], ...projectOptions()], selectedProject)}${session?.owner ? button('New project', 'new-project', '', 'small') : ''}</div>${lastError ? `<p class="platform-error" role="alert">${escape(lastError)}</p>` : ''}`;
  }
  function projectCreation() { modal('Create a project', form('project', field('Project name', 'name', '', 'text', 'Group this application’s backend, database and private files.'), 'Create project')); }
  async function load() {
    if (!authenticated()) return;
    session = await request('/session');
    const collections = [['projects', '/projects'], ['apps', '/applications'], ['databases', '/databases'], ['buckets', '/storage'], ['jobs', '/operations'], ['archives', '/file-archives'], ['dbUsers', '/database-users'], ['websites', '/websites'], ['services', '/services']];
    const results = await Promise.allSettled(collections.map(([, path]) => request(path)));
    const failed = [];
    results.forEach((outcome, index) => { const name = collections[index][0]; if (outcome.status === 'fulfilled') data[name] = outcome.value; else { failed.push(name); if (data[name] === undefined) data[name] = []; } });
    if (selectedProject && !data.projects.some(project => project.id === selectedProject)) selectedProject = '';
    if (!selectedProject && data.projects.length === 1) selectedProject = data.projects[0].id;
    if (session.owner) { const extra = await Promise.allSettled([request('/database-services'), request('/database-tools'), request('/domains'), request('/ssh-keys'), request('/cron-jobs'), request('/preferences'), request('/sessions'), request('/mfa'), request('/infrastructure'), request('/email'), request('/platform-domain')]); [['dbServices', []], ['dbTools', []], ['domainState', null], ['ssh', null], ['cronJobs', []], ['preferences', null], ['sessions', []], ['mfa', null], ['infrastructure', null], ['email', null], ['platformDomain', null]].forEach(([name, fallback], index) => { if (extra[index].status === 'fulfilled') data[name] = extra[index].value; else { failed.push(name); if (data[name] === undefined) data[name] = fallback; } }); const results = await Promise.allSettled([request('/overview'), request('/integrations/github'), request('/tokens')]); [['overview', null], ['github', null], ['tokens', []]].forEach(([name, fallback], index) => { if (results[index].status === 'fulfilled') data[name] = results[index].value; else { failed.push(name); if (data[name] === undefined) data[name] = fallback; } }); }
    lastError = failed.length ? 'Some server data could not be loaded (' + [...new Set(failed)].join(', ') + '). The values below may be out of date — refresh to try again.' : '';
    revision++;
  }
  function appList() {
    const apps = scoped('apps');
    return heading('Applications', 'Deploy from GitHub, ZIP or a managed project folder.', button('New application', 'new-app', '', 'primary')) + panel('Your applications', 'Database and file bindings persist across code deployments.', apps.length ? table(['Application', 'Source', 'Runtime', 'State', ''], apps.map(app => `<tr><td><a href="#applications/${escape(app.id)}"><strong>${escape(app.name)}</strong></a><small>${escape(app.id)}</small></td><td>${escape(app.source.kind)}</td><td>${escape(app.framework)}</td><td>${state(app.observedState)}</td><td>${link('Manage', 'applications/' + app.id)}</td></tr>`)) : empty('Create an application draft, then connect its database and storage before the first deployment.', button('Create application', 'new-app')));
  }
  async function appDetail(id) {
    const app = await request('/applications/' + id), sources = await request(`/applications/${id}/sources`); data.currentApp = app; data.currentSources = sources;
    const db = (data.databases || []).filter(value => value.projectId === app.projectId), buckets = (data.buckets || []).filter(value => value.projectId === app.projectId);
    const bindings = app.bindings.map(binding => `<div class="platform-resource-row"><div><strong>${escape(binding.variable)}</strong><small>${escape((binding.kind === 'database' ? data.databases : data.buckets).find(resource => resource.id === binding.resourceId)?.database || (binding.kind === 'bucket' ? data.buckets.find(value => value.id === binding.resourceId)?.name : '') || binding.resourceId)}</small></div>${state(binding.kind === 'database' ? data.databases.find(value => value.id === binding.resourceId)?.state : 'private')}${binding.kind === 'bucket' ? button('Rotate credential', 'rotate-media', binding.variable, 'small ghost') : ''}</div>`).join('');
    const setup = form('app-config', `<div class="platform-fields">${field('Application name', 'name', app.name)}${select('Runtime', 'framework', [['node', 'Node.js / Next.js'], ['static', 'Static website'], ['php', 'PHP · Dockerfile required']], app.framework)}${select('Source', 'sourceKind', [['github', 'GitHub'], ['zip', 'ZIP upload'], ['folder', 'File Manager']], app.source.kind)}${field('Repository', 'repository', app.source.repository || '', 'text', 'owner/repository')}${field('Branch', 'branch', app.source.branch || 'main')}${field('Root directory', 'rootDirectory', app.rootDirectory)}${field('Build command', 'buildCommand', app.buildCommand || '', 'text', 'Runs inside the build container.')}${field('Start command', 'startCommand', app.startCommand)}${field('Application port', 'port', app.port, 'number')}${field('Health path', 'healthPath', app.healthPath || '/')}${field('Static publish directory', 'publishDirectory', app.publishDirectory || '.')}${field('Hostname (optional)', 'hostname', app.hostname || '', 'text', 'DNS, reverse proxy and TLS must be configured before public traffic can reach it.')}</div>${textArea('Public build variables', 'buildEnvironment', Object.entries(app.buildEnvironment || {}).map(([key, value]) => key + '=' + value).join('\n'), 'One NAME=value per line. NEXT_PUBLIC_, VITE_, PUBLIC_ and REACT_APP_ values are public in browser bundles. Keep secrets in Environment.')}<label class="checkbox-label"><input type="checkbox" name="autoDeploy" ${app.source.autoDeploy ? 'checked' : ''}>Automatically deploy pushes to this branch</label>`, 'Save configuration', id);
    const deploy = form('deploy', select('Source snapshot', 'sourceId', [['', app.source.kind === 'github' ? 'Fetch configured GitHub revision' : 'Choose a snapshot'], ...sources.slice().reverse().map(source => [source.id, `${source.kind} · ${source.commit?.slice(0, 8) || source.sha256.slice(0, 10)} · ${source.files} files`])]), 'Deploy selected source', id);
    return heading(app.name, 'Configure dependencies, prepare source, then deploy a verified release.', `${link('All applications', 'applications')}${button('Logs', 'app-logs', id)}${button('Restart', 'restart', id)}${button('Stop', 'stop', id)}`) + `<div class="platform-status-row">${state(app.observedState)}<span>Configuration revision ${app.configRevision}</span><span>${app.activeReleaseId ? 'Active release recorded' : 'No active release'}</span></div><div class="platform-two-columns">${panel('Source & deployment', 'Source uploads are immutable. Project-folder edits take effect in a new deployment.', `${form('source-upload', field('Source ZIP', 'file', '', 'file'), 'Upload source', id)}${form('source-folder', field('File Manager subfolder', 'path', '.'), 'Snapshot project folder', id)}${deploy}`)}${panel('Connected resources', 'Bindings inject protected credentials into this backend. Redeploy to apply changes.', bindings + form('bind', select('Database', 'resourceId', [['', 'Choose database'], ...db.map(value => [value.id, `${value.database} · ${value.state}`])]) + '<input type="hidden" name="kind" value="database">' + field('Variable', 'variable', 'DATABASE_URL'), 'Connect database', id) + form('bind', select('Private storage', 'resourceId', [['', 'Choose storage'], ...buckets.map(value => [value.id, value.name])]) + '<input type="hidden" name="kind" value="bucket">' + field('Variable', 'variable', 'DREVANTA_MEDIA_TOKEN'), 'Connect storage', id))}</div>${panel('Environment', 'Values are encrypted on the server and never returned as ordinary page data.', app.env.length ? app.env.map(entry => `<div class="platform-resource-row"><strong>${escape(entry.key)}</strong><span>Protected value configured</span>${button('Remove', 'remove-env', entry.key, 'ghost small')}</div>`).join('') : '<p class="small muted">No manual values configured.</p>')}${form('environment', `<div class="platform-fields">${field('Variable name', 'key')}${field('Value', 'value', '', 'password')}</div>`, 'Save protected value', id)}<details class="platform-disclosure"><summary>Runtime and source configuration</summary>${setup}</details>`;
  }
  function databaseList() {
    const databases = scoped('databases');
    return heading('Databases', 'Managed engines and verified external connections.', button('Create database', 'new-database', '', 'primary') + (session.owner ? button('Connect external', 'external-database') : '')) + panel('Database resources', 'Remote database connections are distinct from exposing a managed database to external clients.', databases.length ? table(['Database', 'Engine', 'Location', 'State', ''], databases.map(db => `<tr><td><strong>${escape(db.database)}</strong><small>${escape(db.username)}</small></td><td>${escape(db.engine)}</td><td>${db.external ? escape(db.host) : 'Private Docker network'}</td><td>${state(db.state)}</td><td><div class="platform-row-actions">${button('Test', 'test-database', db.id, 'small')}${!db.external ? button('Import / migrate', 'import-database', db.id, 'small') + button('Backup', 'backup-database', db.id, 'small ghost') : ''}</div></td></tr>`)) : empty('Create a database and connect it to an application draft.'));
  }
  async function fileList() {
    const buckets = scoped('buckets');
    const apps = scoped('apps'); if (!apps.some(app => app.id === fileApp)) { fileApp = apps[0]?.id || ''; filePath = '.'; }
    const tab = route()[0] === 'storage' ? 'storage' : filesTab;
    const tabs = `<div class="tabs"><button class="tab ${tab === 'projects' ? 'active' : ''}" data-platform-action="files-tab" data-id="projects">Projects</button><button class="tab ${tab === 'storage' ? 'active' : ''}" data-platform-action="files-tab" data-id="storage">Stored files</button></div>`;
    let content;
    if (tab === 'storage') content = panel('Private storage', 'Files remain quarantined until the configured scanner accepts them.', buckets.length ? table(['Storage', 'Purpose', 'Access', ''], buckets.map(bucket => `<tr><td><strong>${escape(bucket.name)}</strong><small>${escape(bucket.id)}</small></td><td>${escape(bucket.purpose)}</td><td>${state('private')}</td><td>${button('Open files', 'open-bucket', bucket.id, 'small')}${button('Backend access', 'bucket-access', bucket.id, 'small ghost')}</td></tr>`)) : empty('Create a private storage area for student photographs or documents.'));
    else if (!fileApp) content = empty('Create an application draft to prepare its project files.', button('Create application', 'new-app'));
    else {
      const listing = await request(`/applications/${fileApp}/files?path=${encodeURIComponent(filePath)}`), app = apps.find(value => value.id === fileApp);
      content = panel('Project files', 'These are editable source files. Snapshot and deploy this folder to update the running application.', select('Application workspace', 'fileApp', apps.map(value => [value.id, value.name]), fileApp) + `<div class="platform-resource-row"><code>${escape(filePath)}</code><div class="platform-row-actions">${filePath !== '.' ? button('Parent folder', 'parent-folder', '', 'small') : ''}${button('Upload ZIP', 'project-archive', fileApp, 'small')}${button('New file / folder', 'project-files', fileApp, 'small')}${button('Deploy this folder', 'deploy-folder', fileApp, 'primary small')}</div></div>` + (listing.entries?.length ? table(['Name', 'Type', ''], listing.entries.map(entry => { const path = (filePath === '.' ? '' : filePath + '/') + entry.name; return `<tr><td><button class="text-button" data-platform-action="open-project-file" data-id="${escape(fileApp + '|' + path)}">${escape(entry.name)}</button></td><td>${escape(entry.kind)}</td><td>${button('Remove', 'remove-project-file', fileApp + '|' + path, 'small ghost')}</td></tr>`; })) : empty('Upload an archive or create project files.')) + `<p class="small muted">SSH workspace: <code>${escape(app.workspacePath)}</code></p>`);
    }
    return heading('File Manager', 'Project source and private application files have separate access paths.', button('New private storage', 'new-bucket', '', 'primary')) + tabs + content;
  }
  function jobsList(withHeading = true) {
    const jobs = scoped('jobs');
    return (withHeading ? heading('Deployments & jobs', 'Observed results, recoverable errors, and operation history.', button('Refresh', 'refresh')) : '') + panel('Operations', 'Queued, blocked and running states are not reported as successful deployments.', jobs.length ? table(['Operation', 'Type', 'State', 'Requested', ''], jobs.map(job => `<tr><td><strong>${escape(job.id.slice(-12))}</strong></td><td>${escape(job.type)}</td><td>${state(job.state)}</td><td>${escape(new Date(job.requestedAt).toLocaleString())}</td><td>${button('Inspect', 'open-job', job.id, 'small')}</td></tr>`)) : empty('Operations appear here when source is deployed, a database is provisioned, or a file is scanned.'));
  }
  async function githubSettings() {
    const github = await request('/integrations/github');
    return panel('GitHub', 'Connect an owner-controlled GitHub App for repository access and automatic deployments.', `<div class="platform-status-row">${state(github.status)}<span>${escape(github.account || 'No installation verified')}</span></div>${github.webhookURL ? `<p class="small">Webhook: <code>${escape(github.webhookURL)}</code></p>` : ''}<div class="platform-row-actions">${button('Register GitHub App', 'github-manifest')}${button('Test connection', 'github-test')}${button('Browse repositories', 'github-repositories')}</div><details class="platform-disclosure"><summary>Use an existing GitHub App</summary>${form('github', `<div class="platform-fields">${field('App ID', 'appId', github.appId || '')}${field('Installation ID', 'installationId', github.installationId || '')}${field('App slug', 'slug', github.slug || '')}${field('Webhook secret', 'webhookSecret', '', 'password', github.configured ? 'Leave blank to retain the saved secret.' : 'At least 24 characters.')}</div>${textArea('App private key (PEM)', 'privateKey', '', github.configured ? 'Leave blank to retain the protected key.' : 'Saved encrypted on the control plane.')}`, 'Save GitHub connection')}</details>`);
  }
  async function providerSettings() {
    const providers = await request('/ai/providers');
    return panel('AI providers', 'DeepSeek and OpenAI can use bounded platform tools. Gemini currently supports protected credentials and model testing.', table(['Provider', 'Model', 'Connection', ''], providers.map(provider => `<tr><td>${escape(provider.id)} · …${escape(provider.suffix)}</td><td>${escape(provider.model)}</td><td>${state(provider.status)}</td><td>${button('Test model', 'provider-test', provider.id, 'small')}${button('Remove', 'provider-remove', provider.id, 'small ghost')}</td></tr>`)) + `<details class="platform-disclosure" ${providers.length ? '' : 'open'}><summary>Configure a provider</summary>${form('provider', `<div class="platform-fields">${select('Provider', 'provider', [['deepseek', 'DeepSeek'], ['openai', 'OpenAI'], ['gemini', 'Gemini']])}${field('Model ID', 'model', '', 'text', 'Use a model available to your provider account.')}${field('API key', 'key', '', 'password', 'The saved key is never returned to the browser.')}</div>`, 'Save provider')}</details>`);
  }
  async function accessSettings() {
    const tokens = await request('/tokens');
    return panel('Agent API tokens', 'Project restrictions, permissions, expiry and revocation are enforced by the server.', tokens.length ? table(['Name', 'Projects', 'Expires', 'State', ''], tokens.map(item => `<tr><td><strong>${escape(item.name)}</strong><small>…${escape(item.suffix)}</small></td><td>${escape(item.projectIds.map(id => data.projects.find(project => project.id === id)?.name || id).join(', '))}</td><td>${escape(new Date(item.expiresAt).toLocaleDateString())}</td><td>${state(item.revokedAt ? 'revoked' : Date.parse(item.expiresAt) < Date.now() ? 'expired' : 'active')}</td><td>${!item.revokedAt ? button('Revoke', 'revoke-token', item.id, 'small ghost') : ''}</td></tr>`)) : empty('Create a restricted token for your coding agent, CLI or integration.'), button('Create token', 'new-token', '', 'primary')) + panel('Direct agent deployment', 'GitHub is optional. All adapters submit the same resource and deployment operations.', `<div class="platform-resource-row"><strong>CLI</strong><code>node server/cli.mjs help</code></div><div class="platform-resource-row"><strong>MCP adapter</strong><code>node server/mcp.mjs</code></div><p class="small muted">Set DREVANTA_URL and DREVANTA_TOKEN in the agent’s protected environment. DREVANTA_AGENT_ROOT restricts local source uploads.</p><a class="text-button" href="/platform-api.md" target="_blank" rel="noopener">API and agent guide</a>`);
  }
  async function mfaSettings() {
    const mfa = await request('/mfa');
    return panel('Administrator MFA', 'Protect future sign-ins with an authenticator. Recovery codes each work once.', `<div class="platform-status-row">${state(mfa.enabled ? 'enabled' : 'disabled')}<span>${mfa.enabled ? mfa.recoveryCodesRemaining + ' recovery codes remaining' : 'Password sign-in'}</span></div><div class="platform-row-actions">${mfa.enabled ? button('Replace recovery codes', 'mfa-manage', 'recovery') + button('Disable MFA', 'mfa-manage', 'disable', 'ghost') : button('Set up authenticator', 'mfa-manage', 'enrollment')}</div>`);
  }
  async function sshSettings() {
    const ssh = await request('/ssh-keys');
    return panel('SSH access', 'SSH grants the configured operating-system account’s permissions. API project restrictions do not restrict its shell.', `<div class="platform-status-row">${state(ssh.configured ? 'configured' : 'not_configured')}<span>${escape(ssh.account || 'No managed OS account')}</span></div>${table(['Key', 'Fingerprint', 'Applied', ''], ssh.keys.map(key => `<tr><td><strong>${escape(key.name)}</strong></td><td><code>${escape(key.fingerprint)}</code></td><td>${state(key.revokedAt ? 'revoked' : key.appliedAt ? 'applied' : 'pending')}</td><td>${!key.revokedAt ? button('Revoke', 'revoke-ssh', key.id, 'small ghost') : ''}</td></tr>`))}<details class="platform-disclosure"><summary>Add a public key</summary>${form('ssh', field('Key name', 'name') + textArea('SSH public key', 'publicKey', '', 'Ed25519 or RSA. Keep the private key with your agent or SSH client.'), 'Register public key')}</details>`);
  }
  function platformDomainPanel() {
    const current = data.platformDomain, connected = current?.mode === 'domain';
    const facts = connected
      ? `<div class="platform-resource-row"><strong>Platform address</strong><code>${escape(current.preferredURL || '')}</code></div><div class="platform-resource-row"><strong>Certificate</strong>${state('active')} <span class="small muted">${current.expiresAt ? 'Let’s Encrypt · renews automatically · expires ' + escape(new Date(current.expiresAt).toLocaleDateString()) : 'Let’s Encrypt · renews automatically'}</span></div>`
      : `<div class="platform-resource-row"><strong>Platform address</strong><code>${escape(current?.preferredURL || 'Not configured')}</code></div><div class="platform-resource-row"><strong>Server IP address</strong><code>${escape(current?.serverIP || 'Unknown')}</code></div>`;
    return panel('Server address', 'Serve this console on your own domain — the same choice onboarding offered — or on the server IP, with an automatic Let’s Encrypt certificate. Application domains are managed separately in Domains & DNS.', facts + (connected ? button('Use the server IP address instead', 'platform-domain-revert', '', 'ghost') : '') + form('platform-domain', field('Server domain', 'domain', connected ? current.domain || '' : current.suggestedDomain || '', 'text', 'The hostname needs an A record pointing at ' + escape(current?.serverIP || 'this server’s IP') + '. Issuing the certificate takes up to a minute; the console keeps serving throughout.'), connected ? 'Replace domain' : 'Add custom address'));
  }
  function settingsTabs(section) { return `<div class="tabs" role="tablist">${[['general', 'General'], ['infrastructure', 'Infrastructure'], ['security', 'Security & backups'], ['integrations', 'Integrations'], ['api', 'Developer access'], ['account', 'Account & access']].map(([id, title]) => `<button type="button" class="tab ${id === section ? 'active' : ''}" role="tab" aria-selected="${id === section}" data-platform-action="settings-section" data-id="${id}">${title}</button>`).join('')}</div>`; }
  async function settingsPage(section) {
    let content = '';
    if (section === 'integrations') content = await githubSettings() + await providerSettings();
    if (section === 'api') content = await accessSettings() + await sshSettings();
    if (section === 'security') content = await mfaSettings();
    if (section === 'infrastructure') content = platformDomainPanel() + panel('Local control plane', 'Host execution and optional services are activated on your VPS.', `<div class="platform-resource-row"><strong>API</strong>${state('connected')}</div><div class="platform-resource-row"><strong>Host execution</strong>${state(status?.hostExecutionEnabled ? 'enabled' : 'disabled')}</div><div class="platform-resource-row"><strong>File scanning</strong>${state(status?.scannerConfigured ? 'configured' : 'not_configured')}</div><div class="platform-resource-row"><strong>SSH account</strong>${state(status?.sshConfigured ? 'configured' : 'not_configured')}</div><p class="small muted">These are configuration states. Individual jobs verify actual outcomes. The server address remains usable independently of an optional custom hostname.</p><a class="text-button" href="/platform-setup.md" target="_blank" rel="noopener">VPS setup and recovery</a>`);
    return '<div class="page-header"><div><h1>Settings</h1><p>Connected integration and access settings.</p></div></div>' + settingsTabs(section) + content;
  }
  function assistant() {
    const project = currentProject();
    return panel('AI assistance', 'Read permitted metadata and redacted logs. Deployments require the owner’s standing project policy.', form('ai', select('Project', 'projectId', projectOptions(), selectedProject) + select('Provider', 'provider', [['deepseek', 'DeepSeek'], ['openai', 'OpenAI']]) + textArea('Task', 'prompt', '', 'Describe the application and outcome. Do not paste private keys or student documents.'), 'Run assistance') + (session.owner && project ? form('ai-policy', `<label class="checkbox-label"><input type="checkbox" name="allowDeploy" ${project.aiPolicy?.allowDeploy ? 'checked' : ''}>Allow AI to deploy existing source snapshots in this project</label><p class="small muted">This grants standing deployment authority. It does not grant a root shell, database deletion, or permission to change access.</p>`, 'Save project policy', project.id) : ''));
  }
  async function render() {
    if (busy || booting && normalConsole) return; const path = route(), key = path.join('/') + ':' + revision + ':' + authenticated();
    if (main.querySelector('[data-platform-render]')?.dataset.platformRender === key) return;
    if (!authenticated()) {
      if (normalConsole) { if (status?.initialized) signIn(); return; }
      if (status?.initialized) { main.innerHTML = `<div class="platform-workspace" data-platform-render="${escape(key)}"><div class="page-header"><div><h1>Connect your server</h1><p>Sign in to view your server’s applications and resources.</p></div></div>${connection()}</div>`; return; }
      if (!main.querySelector('#platform-connect-entry') && (path[0] === 'settings' || path[0] === 'developer')) { const section = document.createElement('div'); section.id = 'platform-connect-entry'; section.className = 'platform-workspace'; section.innerHTML = connection(); main.prepend(section); }
      return;
    }
    if (window.DrevantaLiveWorkspace) {
      await window.DrevantaLiveWorkspace.present({ request, refresh, data, session, status, revision, endpoint, showJob });
      return;
    }
    const owned = ['overview', 'applications', 'databases', 'files', 'storage', 'deployments', 'developer'].includes(path[0] || 'overview') || path[0] === 'settings' && ['integrations', 'api', 'security', 'infrastructure'].includes(path[1]);
    if (!owned) { if (!main.querySelector('.platform-connection')) { const banner = document.createElement('div'); banner.className = 'platform-workspace'; banner.innerHTML = connection() + '<p class="platform-prototype-note">This section retains its original prototype controls. Its infrastructure actions are not connected to the host worker.</p>'; main.prepend(banner); } return; }
    busy = true;
    try {
      let html;
      if (path[0] === 'applications') html = path[1] ? await appDetail(path[1]) : appList();
      else if (path[0] === 'databases') html = databaseList();
      else if (['files', 'storage'].includes(path[0])) html = await fileList();
      else if (path[0] === 'deployments') html = jobsList();
      else if (path[0] === 'settings') html = await settingsPage(path[1]);
      else if (path[0] === 'developer') html = heading('Developer Console', 'Agent tools, jobs and protected API access.', link('Agent access', 'settings/api')) + assistant() + panel('API reference', 'The CLI and MCP adapter call this same authenticated API.', `<a class="text-button" href="/platform-api.md" target="_blank" rel="noopener">Read the agent guide</a>`) + jobsList(false);
      else html = heading('Overview', 'Your connected application resources and observed jobs.', button('New application', 'new-app', '', 'primary')) + `<div class="platform-summary">${[['Applications', scoped('apps').length], ['Databases', scoped('databases').length], ['Private storage', scoped('buckets').length], ['Jobs needing attention', scoped('jobs').filter(job => ['failed', 'blocked', 'recovery_required'].includes(job.state)).length]].map(([text, count]) => `<div><strong>${count}</strong><span>${text}</span></div>`).join('')}</div>` + assistant();
      if (route().join('/') !== path.join('/')) return;
      main.innerHTML = `<div class="platform-workspace" data-platform-render="${escape(key)}">${html}</div>`; renderKey = key;
    } catch (error) { main.innerHTML = `<div class="platform-workspace" data-platform-render="${escape(key)}">${connection()}<p class="platform-error" role="alert">${escape(error.message)}</p>${link('Applications', 'applications')}${button('Retry', 'refresh')}</div>`; }
    finally { busy = false; if (route().join('/') !== path.join('/')) setTimeout(() => render(), 0); }
  }
  async function refresh() { await load(); renderKey = ''; await render(); }
  async function showJob(id, automatic = false) {
    const job = await request('/operations/' + id); if (automatic && currentJob !== id) return;
    const content = `<div class="platform-status-row">${state(job.state)}<span>${escape(job.type)}</span></div>${job.error ? `<p class="platform-error">${escape(job.error)}</p>` : ''}<pre class="platform-log">${escape(job.logs.map(line => `${line.at} ${line.message}`).join('\n') || 'Waiting for worker output.')}</pre>${job.result ? `<pre class="platform-log">${escape(JSON.stringify(job.result, null, 2))}</pre>` : ''}<div class="platform-row-actions">${button('Refresh status', 'open-job', id)}${['queued', 'running'].includes(job.state) ? button('Cancel operation', 'cancel-job', id, 'ghost') : ''}</div>`;
    if (automatic && dialog && dialog.dataset.job === id) dialog.querySelector('.platform-dialog-body').innerHTML = content; else if (!automatic) { modal('Operation ' + job.id.slice(-12), content); dialog.dataset.job = id; }
    currentJob = id; clearTimeout(jobTimer);
    if (['queued', 'running'].includes(job.state)) { jobTimer = setTimeout(() => showJob(id, true).catch(error => toast(error.message, true)), 1500); return; }
    /* Final state: tell the user and re-render the page whether or not the
     * dialog is still open. Closing the dialog early keeps the watcher running. */
    currentJob = null;
    if (job.state === 'succeeded') { if (dialog) dialog.close(); toast('Operation completed.'); }
    else toast(job.error || 'The operation finished with ' + job.state + '.', true);
    await refresh();
  }
  function tokenForm() {
    const scopes = session?.scopes || [];
    modal('Create agent token', form('token', field('Token name', 'name') + select('Project', 'projectId', projectOptions(), selectedProject) + select('Expires after', 'days', [['7', '7 days'], ['30', '30 days'], ['90', '90 days']], '30') + `<fieldset class="platform-permissions"><legend>Permissions</legend>${scopes.map(scope => `<label class="checkbox-label"><input type="checkbox" name="scopes" value="${escape(scope)}" ${['apps:read', 'sources:write', 'deployments:write', 'logs:read', 'jobs:read'].includes(scope) ? 'checked' : ''}>${escape(scope)}</label>`).join('')}</fieldset><p class="small muted">Add application, database and storage write permissions only if this agent should create or configure those resources.</p>`, 'Create token'));
  }
  document.addEventListener('submit', async event => {
    const element = event.target.closest?.('[data-platform-form]'); if (!element) return; event.preventDefault(); event.stopImmediatePropagation();
    const output = element.querySelector('[data-platform-error]'), submit = element.querySelector('[type=submit]'); if (submit.disabled) return;
    submit.disabled = true; output.textContent = ''; const values = Object.fromEntries(new FormData(element)), id = element.dataset.id;
    try {
      let operation;
      switch (element.dataset.platformForm) {
        case 'connect': endpoint = validateEndpoint(values.endpoint); safeWrite('drevanta-control-url', endpoint); status = await request('/status'); if (values.apiToken) token = values.apiToken; else token = (await request('/login', 'POST', { username: values.username, password: values.password, mfaCode: values.mfaCode })).token; session = await request('/session'); document.getElementById('drevantaFirstRun')?.classList.add('is-complete'); closeModal(); await refresh(); toast('Connected to the control plane.'); return;
        case 'project': await request('/projects', 'POST', { name: values.name }); break;
        case 'app': { const app = await request('/applications', 'POST', { name: values.name, projectId: values.projectId }); closeModal(); await load(); location.hash = '#applications/' + app.id; await render(); return; }
        case 'app-config': await request('/applications/' + id, 'PATCH', { ...values, expectedRevision: data.currentApp.configRevision, buildEnvironment: Object.fromEntries((values.buildEnvironment || '').split(/\r?\n/).filter(line => line.trim()).map(line => { const index = line.indexOf('='); if (index < 1) throw Error('Enter public build variables as NAME=value.'); return [line.slice(0, index).trim(), line.slice(index + 1)]; })), port: Number(values.port), source: { kind: values.sourceKind, repository: values.repository, branch: values.branch, autoDeploy: values.autoDeploy === 'on' } }); break;
        case 'environment': await request(`/applications/${id}/environment`, 'PUT', { key: values.key, value: values.value, expectedRevision: data.currentApp.configRevision }); break;
        case 'bind': await request(`/applications/${id}/bindings`, 'POST', { kind: values.kind, resourceId: values.resourceId, variable: values.variable }); break;
        case 'source-upload': { const file = new FormData(element).get('file'); if (!(file instanceof File) || !file.size) throw Error('Choose a source ZIP.'); await request(`/applications/${id}/sources`, 'POST', file, { type: 'application/zip' }); break; }
        case 'source-folder': await request(`/applications/${id}/sources/folder`, 'POST', { path: values.path }); break;
        case 'deploy': operation = await request(`/applications/${id}/deployments`, 'POST', { expectedRevision: data.currentApp.configRevision, ...(values.sourceId ? { sourceId: values.sourceId } : {}) }); break;
        case 'database': { const outcome = await request('/databases', 'POST', { projectId: values.projectId, database: values.database, engine: values.engine, ...(values.external === 'true' ? { external: true, host: values.host, port: Number(values.port), username: values.username, password: values.password, ca: values.ca } : {}) }); operation = outcome.operation; break; }
        case 'database-import': { const file = new FormData(element).get('file'); if (!(file instanceof File) || !file.size) throw Error('Choose an SQL dump.'); const query = new URLSearchParams({ confirm: values.confirm || '', backup: values.backup || '' }); operation = await request(`/databases/${id}/imports?${query}`, 'POST', file, { type: 'application/sql' }); break; }
        case 'bucket': await request('/storage', 'POST', { projectId: values.projectId, name: values.name, purpose: values.purpose }); break;
        case 'media-upload': { const file = new FormData(element).get('file'); if (!(file instanceof File) || !file.size) throw Error('Choose a photograph or document.'); const outcome = await request(`/storage/${id}/objects`, 'POST', file, { type: file.type || 'application/octet-stream', filename: file.name }); operation = outcome.operation; break; }
        case 'project-file': await request(`/applications/${values.applicationId}/files`, 'PUT', { path: values.path, content: values.content, directory: values.directory === 'on' }); break;
        case 'project-archive': { const file = new FormData(element).get('file'); if (!(file instanceof File) || !file.size) throw Error('Choose a project ZIP.'); await request(`/applications/${values.applicationId}/files/archive?path=${encodeURIComponent(values.path)}`, 'POST', file, { type: 'application/zip' }); fileApp = values.applicationId; filePath = values.path; filesTab = 'projects'; break; }
        case 'token': { const outcome = await request('/tokens', 'POST', { name: values.name, projectIds: [values.projectId], scopes: new FormData(element).getAll('scopes'), days: Number(values.days) }); modal('Copy the token now', `<p>This token is shown once. Store it in your agent’s protected environment.</p><pre class="platform-secret" data-platform-secret>${escape(outcome.token)}</pre>${button('Copy token', 'copy-secret')}<p class="small muted">${escape(outcome.credential.projectIds.map(value => data.projects.find(project => project.id === value)?.name || value).join(', '))} · expires ${escape(new Date(outcome.credential.expiresAt).toLocaleDateString())}</p>`); await load(); return; }
        case 'github': await request('/integrations/github', 'PUT', values); break;
        case 'platform-domain': { const outcome = await request('/platform-domain', 'POST', { mode: 'domain', hostname: (values.domain || '').trim().toLowerCase() }); await showJob(outcome.operation.id); await refresh(); return; }
        case 'mfa': {
          const outcome = await request('/mfa/' + id, 'POST', { password: values.password, code: values.code });
          if (id === 'enrollment') {
            if (!window.qrcode) await new Promise((resolve, reject) => { const script = document.createElement('script'); script.src = '/vendor/qrcode.js'; script.onload = resolve; script.onerror = reject; document.head.append(script); }).catch(() => {});
            let svg = ''; if (window.qrcode) { const code = window.qrcode(0, 'M'); code.addData(outcome.uri, 'Byte'); code.make(); svg = code.createSvgTag({ cellSize: 3, margin: 4 }); }
            modal('Verify authenticator', `<div class="platform-authenticator-qr">${svg}</div><p class="small muted">Scan the code, or enter this private setup key.</p><pre class="platform-secret">${escape(outcome.secret)}</pre>` + form('mfa', field('Authenticator code', 'code'), 'Verify and enable', 'enable')); return;
          }
          await refresh();
          if (outcome.recoveryCodes) modal('Save recovery codes', '<p>Save these codes now. Each works once and is shown only here.</p>' + `<pre class="platform-secret" data-platform-secret>${escape(outcome.recoveryCodes.join('\n'))}</pre>` + button('Copy recovery codes', 'copy-secret'));
          else { closeModal(); toast('Administrator MFA updated.'); } return;
        }
        case 'provider': await request('/ai/providers/' + values.provider, 'PUT', { key: values.key, model: values.model }); break;
        case 'ssh': { const outcome = await request('/ssh-keys', 'POST', { name: values.name, publicKey: values.publicKey }); operation = outcome.operation; break; }
        case 'ai-policy': await request('/projects/' + id, 'PATCH', { aiPolicy: { allowDeploy: values.allowDeploy === 'on' } }); break;
        case 'ai': operation = await request('/ai/runs', 'POST', { projectId: values.projectId, provider: values.provider, prompt: values.prompt }); break;
      }
      if (operation) { await refresh(); await showJob(operation.id); }
      else { closeModal(); await refresh(); toast('Saved on the control plane.'); }
    } catch (error) { output.textContent = error.message; }
    finally { submit.disabled = false; for (const input of element.querySelectorAll('input[type=password],textarea[name=privateKey]')) input.value = ''; }
  }, true);
  document.addEventListener('click', async event => {
    const target = event.target.closest?.('[data-platform-action]'); if (!target) return; event.preventDefault(); event.stopImmediatePropagation();
    const action = target.dataset.platformAction, id = target.dataset.id;
    try {
      switch (action) {
        case 'close-dialog': closeModal(); return;
        case 'disconnect': if (authenticated() && session?.owner) await request('/session', 'DELETE').catch(() => {}); token = ''; cookieSession = false; session = null; data = {}; closeModal(); location.reload(); return;
        case 'refresh': await refresh(); return;
        case 'new-project': projectCreation(); return;
        case 'new-app': if (!data.projects?.length) { projectCreation(); return; } modal('Create application draft', form('app', select('Project', 'projectId', projectOptions(), selectedProject) + field('Application name', 'name') + '<p class="small muted">Connect dependencies and choose GitHub, ZIP or File Manager before its first deployment.</p>', 'Create application')); return;
        case 'new-token': tokenForm(); return;
        case 'copy-secret': await navigator.clipboard.writeText(dialog.querySelector('[data-platform-secret]').textContent); toast('Token copied.'); return;
        case 'revoke-token': await request('/tokens/' + id, 'DELETE'); break;
        case 'platform-domain-revert': await request('/platform-domain/revert', 'POST', {}); await refresh(); toast('The console uses the server IP address again. The custom hostname stays reachable.'); return;
        case 'settings-section': location.hash = '#settings/' + id; return;
        case 'new-database': case 'external-database': modal(action === 'new-database' ? 'Create private database' : 'Connect external database', form('database', select('Project', 'projectId', projectOptions(), selectedProject) + field('Database name', 'database') + select('Engine', 'engine', [['mysql', 'MySQL'], ['postgres', 'PostgreSQL']]) + (action === 'external-database' ? `<input type="hidden" name="external" value="true">${field('Hostname', 'host')}${field('Port', 'port', '3306', 'number')}${field('Database username', 'username')}${field('Database password', 'password', '', 'password')}${textArea('CA certificate (optional)', 'ca', '', 'Server certificate and hostname verification are required.')}` : '<p class="small muted">The database service is installed on demand. Public database ports remain closed.</p>'), action === 'new-database' ? 'Create database' : 'Save and test connection')); return;
        case 'test-database': case 'backup-database': { const job = await request(`/databases/${id}/${action === 'test-database' ? 'test' : 'backups'}`, 'POST', {}); await refresh(); await showJob(job.id); return; }
        case 'import-database': { const db = data.databases.find(value => value.id === id), backups = data.jobs.filter(job => job.resourceId === id && job.type === 'database.backup' && job.state === 'succeeded'); modal('Import / migrate ' + db.database, form('database-import', field('Database-only SQL dump', 'file', '', 'file', 'SQL or gzip, up to 50 MiB uploaded / 100 MiB expanded.') + field('Confirm target database name', 'confirm', '', 'text', db.database) + select('Successful backup', 'backup', [['', 'Choose a completed backup'], ...backups.map(job => [job.id, job.id.slice(-12)])]) + '<p class="small muted">Confirmation and a completed backup are required if the target contains data. Stop source writes for the final transfer. Photographs and documents need a separate file transfer.</p>', 'Queue reviewed import', id)); return; }
        case 'new-bucket': modal('Create private storage', form('bucket', select('Project', 'projectId', projectOptions(), selectedProject) + field('Storage name', 'name') + select('Purpose', 'purpose', [['photos', 'Photographs'], ['documents', 'Documents'], ['general', 'Photographs & documents']]), 'Create storage')); return;
        case 'files-tab': filesTab = id; if (route()[0] === 'storage' && id === 'projects') location.hash = '#files'; revision++; await render(); return;
        case 'parent-folder': filePath = filePath.split('/').slice(0, -1).join('/') || '.'; revision++; await render(); return;
        case 'open-project-file': { const separator = id.indexOf('|'), appId = id.slice(0, separator), path = id.slice(separator + 1), content = await request(`/applications/${appId}/files?path=${encodeURIComponent(path)}`); if (content.entries) { fileApp = appId; filePath = path; revision++; await render(); } else modal('Edit ' + path, form('project-file', `<input type="hidden" name="applicationId" value="${escape(appId)}">${field('Relative path', 'path', path)}${textArea('File contents', 'content', content.content)}`, 'Save project file')); return; }
        case 'remove-project-file': { const separator = id.indexOf('|'); await request(`/applications/${id.slice(0, separator)}/files?path=${encodeURIComponent(id.slice(separator + 1))}`, 'DELETE'); toast('Moved to the server’s private trash. Deploy a new snapshot to apply the change.'); break; }
        case 'project-archive': modal('Upload and extract a project ZIP', form('project-archive', `<input type="hidden" name="applicationId" value="${escape(id)}">${field('New destination folder', 'path', 'project')}${field('Source ZIP', 'file', '', 'file')}<p class="small muted">Extraction never overwrites an existing folder. Deploy from this folder when it is ready.</p>`, 'Upload and extract')); return;
        case 'deploy-folder': { const source = await request(`/applications/${id}/sources/folder`, 'POST', { path: filePath }), app = await request('/applications/' + id); const job = await request(`/applications/${id}/deployments`, 'POST', { sourceId: source.id, expectedRevision: app.configRevision }); await refresh(); await showJob(job.id); return; }
        case 'open-bucket': { const objects = await request(`/storage/${id}/objects`); modal('Private files', form('media-upload', field('Photograph or document', 'file', '', 'file', 'JPEG, PNG, WebP or PDF. Files stay quarantined until scanning succeeds.'), 'Upload file', id) + table(['File', 'Size', 'State', ''], objects.map(object => `<tr><td>${escape(object.name)}</td><td>${Math.ceil(object.bytes / 1024)} KB</td><td>${state(object.state)}</td><td>${object.state === 'ready' ? button('Download', 'download-object', `${id}/${object.id}`, 'small') + button('Access link', 'object-grant', `${id}/${object.id}`, 'small ghost') : object.state === 'quarantined' ? button('Retry scan', 'rescan-object', `${id}/${object.id}`, 'small') : ''}</td></tr>`))); return; }
        case 'bucket-access': { const credentials = await request(`/storage/${id}/credentials`); modal('Backend storage access', '<p class="small muted">Rotate a binding in application settings, deploy with the replacement, then revoke the old credential. Revocation takes effect immediately.</p>' + table(['Application', 'Credential', ''], credentials.map(item => `<tr><td>${escape(data.apps.find(app => app.id === item.appId)?.name || item.appId)}</td><td>${escape(item.id.slice(-12))}</td><td>${item.revokedAt ? state('revoked') : button('Revoke', 'revoke-media', `${id}/${item.id}`, 'small ghost')}</td></tr>`))); return; }
        case 'revoke-media': await request(`/storage/${id.split('/')[0]}/credentials/${id.split('/')[1]}`, 'DELETE'); closeModal(); toast('Backend storage access revoked.'); return;
        case 'rescan-object': { const job = await request(`/storage/${id.split('/')[0]}/objects/${id.split('/')[1]}/scan`, 'POST', {}); await showJob(job.id); return; }
        case 'object-grant': { const [bucketId, objectId] = id.split('/'), outcome = await request(`/storage/${bucketId}/grants`, 'POST', { objectId, seconds: 300, singleUse: true }); modal('Temporary file access', `<p>This link expires in five minutes and can be used once. It grants access to this file only.</p><pre class="platform-secret" data-platform-secret>${escape(endpoint + outcome.accessPath)}</pre>${button('Copy access link', 'copy-secret')}`); return; }
        case 'download-object': { const response = await fetch(endpoint + '/api/v1/storage/' + id.split('/')[0] + '/objects/' + id.split('/')[1], { headers: token ? { Authorization: 'Bearer ' + token } : {}, credentials: 'same-origin', redirect: 'error' }); if (!response.ok) throw Error('The file is unavailable or access was denied.'); const blobURL = URL.createObjectURL(await response.blob()), anchor = document.createElement('a'); anchor.href = blobURL; anchor.download = 'private-file'; anchor.click(); setTimeout(() => URL.revokeObjectURL(blobURL), 5000); return; }
        case 'project-files': modal('Project files', form('project-file', select('Application', 'applicationId', scoped('apps').map(app => [app.id, app.name])) + field('Relative path', 'path', 'server.js') + textArea('File contents', 'content', '', 'Writes update the editable workspace. Deploy a snapshot to publish changes.') + '<label class="checkbox-label"><input type="checkbox" name="directory">Create a folder instead</label>', 'Save project file')); return;
        case 'app-logs': { const logs = await request(`/applications/${id}/logs`); modal('Application operation logs', `<pre class="platform-log">${escape(logs.map(line => `${line.at} ${line.message}`).join('\n') || 'No operation output yet.')}</pre>`); return; }
        case 'restart': case 'stop': { const job = await request(`/applications/${id}/${action}`, 'POST', {}); await refresh(); await showJob(job.id); return; }
        case 'rotate-media': { const binding = data.currentApp.bindings.find(value => value.variable === id); await request(`/applications/${data.currentApp.id}/bindings`, 'POST', { kind: binding.kind, resourceId: binding.resourceId, variable: id, rotate: true }); toast('Replacement credential saved. Deploy it before revoking the previous credential.'); break; }
        case 'remove-env': await request(`/applications/${data.currentApp.id}/environment`, 'PUT', { key: id, remove: true, expectedRevision: data.currentApp.configRevision }); break;
        case 'open-job': await showJob(id); return;
        case 'cancel-job': await request('/operations/' + id, 'DELETE'); await showJob(id); return;
        case 'github-test': await request('/integrations/github/test', 'POST', {}); break;
        case 'github-repositories': { const repositories = await request('/integrations/github/repositories'); modal('Authorized repositories', repositories.length ? table(['Repository', 'Visibility', 'Default branch'], repositories.map(repo => `<tr><td>${escape(repo.name)}</td><td>${repo.private ? 'Private' : 'Public'}</td><td>${escape(repo.defaultBranch)}</td></tr>`)) : empty('No repositories were granted to this App installation.')); return; }
        case 'github-manifest': { const outcome = await request('/integrations/github/manifest', 'POST', {}), formElement = document.createElement('form'); formElement.method = 'POST'; formElement.action = outcome.action; formElement.target = '_blank'; const input = document.createElement('input'); input.type = 'hidden'; input.name = 'manifest'; input.value = JSON.stringify(outcome.manifest); formElement.append(input); document.body.append(formElement); formElement.submit(); formElement.remove(); return; }
        case 'mfa-manage': modal(id === 'enrollment' ? 'Set up authenticator' : id === 'disable' ? 'Disable administrator MFA' : 'Replace recovery codes', form('mfa', field('Administrator password', 'password', '', 'password') + (id === 'enrollment' ? '' : field('Authenticator or recovery code', 'code')), id === 'enrollment' ? 'Continue' : 'Confirm', id)); return;
        case 'provider-test': await request('/ai/providers/' + id, 'POST', {}); break;
        case 'provider-remove': await request('/ai/providers/' + id, 'DELETE'); break;
        case 'revoke-ssh': { const job = await request('/ssh-keys/' + id, 'DELETE'); await refresh(); await showJob(job.id); return; }
      }
      await refresh(); toast('Updated on the control plane.');
    } catch (error) { toast(error.message, true); }
  }, true);
  document.addEventListener('change', async event => { if (event.target.name === 'selectedProject') { selectedProject = event.target.value; safeWrite('drevanta-project', selectedProject); revision++; await render(); } if (event.target.name === 'fileApp') { fileApp = event.target.value; filePath = '.'; revision++; await render(); } });
  const observer = new MutationObserver(() => { if (!busy) render().catch(() => {}); }); observer.observe(main, { childList: true });
  window.addEventListener('hashchange', () => setTimeout(() => render().catch(error => toast(error.message, true)), 0));
  window.addEventListener('message', async event => {
    const frame = document.getElementById('drevantaFirstRun');
    if (!frame || event.source !== frame.contentWindow || event.origin !== location.origin || event.data?.type !== 'drevanta-live-setup-complete') return;
    try {
      endpoint = location.origin; safeWrite('drevanta-control-url', endpoint);
      if (event.data.session?.token) {
        if (!/^dv_session_[A-Za-z0-9_-]{43}$/.test(event.data.session.token)) throw Error('Sign in to continue.');
        token = event.data.session.token; session = await request('/session'); await load();
      }
      status = await request('/status'); if (!status.initialized) return;
      booting = false; document.documentElement.dataset.authState = 'ready'; frame.classList.add('is-complete'); frame.setAttribute('aria-hidden', 'true');
      history.replaceState(null, '', location.pathname + location.search + (authenticated() ? '#overview' : '#settings/infrastructure'));
      window.dispatchEvent(new HashChangeEvent('hashchange')); await render();
    } catch (error) { token = ''; session = null; toast(error.message, true); }
  });
  window.DrevantaConnectedPlatform = Object.freeze({ refresh, connected: authenticated, serverAddressPanel: async () => { try { await load(); } catch { /* serve the last known state */ } return platformDomainPanel(); }, tokenPanel: async () => { try { await load(); } catch { /* serve the last known state */ } return accessSettings(); } });
  render();
  request('/status').then(async value => { status = value; if (value.initialized) { document.getElementById('drevantaFirstRun')?.classList.add('is-complete'); if (normalConsole) { endpoint = location.origin; try { session = await request('/session'); cookieSession = true; await load(); } catch { signIn(); return; } if (!location.hash) history.replaceState(null, '', location.pathname + location.search + '#overview'); } else if (!location.hash) location.hash = '#settings/infrastructure'; } booting = false; document.documentElement.dataset.authState = 'ready'; await render(); }).catch(error => { booting = false; if (normalConsole && !error.preview) { signIn(); return; } document.documentElement.dataset.authState = 'ready'; render(); });
})();
