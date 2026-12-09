/* Wire server records and operations into the supplied v1.7 controllers. */
(() => {
  'use strict';
  const native = window.DrevantaWorkspaceController, fs = window.DrevantaFiles;
  if (!native || !fs?.setRoot || window.DrevantaLiveWorkspace) return;
  const main = document.getElementById('main'), modal = document.getElementById('modal'), $ = id => document.getElementById(id), e = native.escape, ic = native.icons;
  let context, seenRevision = -1, zipFile, managerFile, operating = false, operationTimer, logKey = '', repositoriesLoaded = false, projectPromise;
  const archives = new Map(), branchLists = new Map();
  const route = () => location.hash.replace(/^#/, '').split('/');
  const stateLabel = value => ({ draft: 'Pending', queued: 'Pending', running: 'Running', stopped: 'Stopped', succeeded: 'Ready', failed: 'Failed', blocked: 'Failed', canceled: 'Stopped', recovery_required: 'Failed' }[value] || 'Pending');
  const age = value => value ? new Date(value).toLocaleString() : 'Never';
  const gib = value => value == null ? '—' : (value / 1073741824).toFixed(1);
  const bytes = value => value == null ? '—' : value >= 1073741824 ? (value / 1073741824).toFixed(1) + ' GiB' : Math.max(1, Math.round(value / 1048576)) + ' MiB';
  const actionButton = (text, action, id = '', tone = 'primary') => `<button class="button ${tone}" data-live-action="${action}" data-id="${e(id)}">${['create-project', 'project-new-app'].includes(action) ? ic('plus') : ''}${e(text)}</button>`;
  const report = error => { if (context && document?.body) native.toast(error.message || String(error), 'error'); };
  function errorIn(element, error) { let node = element?.querySelector('.field-error'); if (!node && element) { node = document.createElement('p'); node.className = 'field-error'; node.setAttribute('role', 'alert'); element.prepend(node); } if (node) node.textContent = error.message || String(error); else report(error); }
  function sourceApp(path) { return context.data.apps.find(app => path === app.workspacePath || path.startsWith(app.workspacePath + '/')); }
  function relative(app, path) { return path === app.workspacePath ? '.' : path.slice(app.workspacePath.length + 1); }
  async function projectId() { if (context.data.projects[0]) return context.data.projects[0].id; if (!projectPromise) projectPromise = context.request('/projects', 'POST', { name: native.state.workspace.name || 'My workspace' }).then(project => { context.data.projects.push(project); return project.id; }).finally(() => { projectPromise = null; }); return projectPromise; }
  async function createDraft(name, key, selectedProject) { const app = await context.request('/applications', 'POST', { projectId: selectedProject || await projectId(), name }, key ? { key } : {}); context.data.apps.push(app); return app; }
  const projectPath = id => '#projects/' + encodeURIComponent(id);
  const activeProject = () => context.data.projects.find(project => projectPath(project.id) === location.hash);
  function projectsPage(project) {
    if (project) {
      const ids = new Set(context.data.apps.filter(app => app.projectId === project.id).map(app => app.id));
      const apps = native.state.apps.filter(app => ids.has(app.id));
      return `<a class="back-link" href="#projects">${ic('arrowLeft')}All projects</a>`
        + native.head(project.name, 'Manage the applications in this project.', actionButton('New Application', 'project-new-app', project.id))
        + (apps.length ? native.sectionTitle('Applications', apps.length) + native.appControls()
          + `<div class="app-grid" id="app-grid">${apps.map(native.appCard).join('')}<div class="no-results" id="app-no-results" hidden>No applications match your search.</div></div>`
          : `<section class="panel empty-state">${ic('rocket')}<h2>No applications yet</h2><p>Deploy from GitHub, a ZIP file or a prepared server folder.</p></section>`);
    }
    if (route()[0] === 'projects' && route()[1]) return native.head('Project not found', 'Choose a project from your workspace.') + '<a href="#projects" class="button">All projects</a>';
    const create = context.session?.owner === false ? '' : actionButton('Create project', 'create-project');
    const cards = context.data.projects.map(item => {
      const count = context.data.apps.filter(app => app.projectId === item.id).length;
      return `<a href="${projectPath(item.id)}" class="panel project-card"><span class="infra-icon">${ic('folder')}</span><div><h3>${e(item.name)}</h3><p>${count} ${count === 1 ? 'application' : 'applications'}</p></div>${ic('arrowRight')}</a>`;
    });
    return native.head('Projects', 'Organize related applications in one project.', create) + (cards.length
      ? `<div class="app-grid project-grid">${cards.join('')}</div>`
      : `<section class="panel empty-state">${ic('folder')}<h2>No projects yet</h2><p>Create a project to deploy your first application.</p></section>`);
  }
  function renderPage() {
    if (!context) return;
    const [page, id] = route(), breadcrumb = $('breadcrumb-current');
    main.classList.toggle('live-refined', ['', 'overview', 'projects', 'monitoring', 'databases'].includes(page) || page === 'applications' && !id);
    if (page === 'projects' || (page === 'applications' && !id)) {
      const project = activeProject();
      main.innerHTML = projectsPage(project);
      text(breadcrumb, project ? 'Projects / ' + project.name : 'Projects');
      document.title = (project?.name || 'Projects') + ' — Drevanta';
    }
    const nav = document.querySelector('[data-page="applications"]');
    if (nav) {
      nav.href = '#projects'; nav.title = 'Projects'; nav.setAttribute('aria-label', 'Projects');
      text(nav.querySelector('.nav-item-label'), 'Projects');
      text($('app-count'), String(context.data.projects.length));
      const selected = page === 'projects' || page === 'applications';
      nav.classList.toggle('active', selected);
      if (selected) nav.setAttribute('aria-current', 'page'); else nav.removeAttribute('aria-current');
    }
    if (page === 'applications' && id) {
      const app = context.data.apps.find(item => item.id === id);
      const project = context.data.projects.find(item => item.id === app?.projectId);
      const back = main.querySelector('.back-link');
      if (back && project) {
        back.href = projectPath(project.id);
        back.replaceChildren(back.querySelector('svg') || '', document.createTextNode(project.name));
        text(breadcrumb, breadcrumb.textContent.replace(/^Applications/, () => 'Projects / ' + project.name));
      }
    }
    if (breadcrumb) breadcrumb.title = breadcrumb.textContent;
    renderInfrastructure(page, id);
  }
  function monitoringPage() {
    const server = context.data.overview?.server;
    const metrics = server ? [
      ['CPU usage', server.cpuPercent == null ? '—' : server.cpuPercent.toFixed(1) + '%', server.cpuCount + ' vCPU'],
      ['Memory', gib(server.memory.usedBytes) + ' GiB', gib(server.memory.totalBytes) + ' GiB total'],
      ['Storage', server.disk ? gib(server.disk.usedBytes) + ' GiB' : '—', server.disk ? gib(server.disk.totalBytes) + ' GiB total' : 'Measurement unavailable']
    ] : [];
    const sampled = context.data.overview?.telemetry?.containers || [];
    const usage = match => { const container = sampled.find(match); return [container?.cpuPercent == null ? '—' : container.cpuPercent.toFixed(1) + '%', bytes(container?.memoryBytes)]; };
    const workloads = [
      ...context.data.apps.filter(app => app.activeRelease || ['running', 'stopped'].includes(app.observedState)).map(app => { const [cpu, memory] = usage(item => item.appId === app.id); return [app.name, 'Application', app.observedState, cpu, memory]; }),
      ...(context.data.dbServices || []).filter(service => service.state !== 'not_installed').map(service => { const [cpu, memory] = usage(item => item.database === service.engine); return [service.engine === 'mysql' ? 'MySQL' : 'PostgreSQL', 'Database service', service.state, cpu, memory]; })
    ];
    return native.head('Monitoring', 'Current resource usage on your server.')
      + (metrics.length ? `<div class="metrics-grid live-metrics">${metrics.map(([label, value, detail]) => `<section class="panel pad"><h2>${label}</h2><p class="live-metric-value">${value}</p><p class="muted">${detail}</p></section>`).join('')}</div>` : '<p class="info-strip neutral">Server measurements are unavailable.</p>')
      + native.sectionTitle('Containers', workloads.length)
      + `<section class="panel"><div class="table-wrap"><table class="data-table"><thead><tr><th scope="col">Container</th><th scope="col">Type</th><th scope="col">CPU</th><th scope="col">Memory</th><th scope="col">Status</th></tr></thead><tbody>${workloads.map(([name, type, health, cpu, memory]) => `<tr><th scope="row">${e(name)}</th><td>${type}</td><td>${cpu}</td><td>${memory}</td><td><span class="badge ${['ready', 'running'].includes(health) ? 'green' : 'gray'}">${e(health ? health.replaceAll('_', ' ') : 'Unknown')}</span></td></tr>`).join('') || '<tr><td colspan="5">No managed containers yet.</td></tr>'}</tbody></table></div></section>`;
  }
  function renderInfrastructure(page, id) {
    if (!page || page === 'overview') {
      const header = main.querySelector('.page-header');
      header.querySelector('p')?.remove();
      header.querySelector('.page-header-actions').innerHTML = `<a class="button primary" href="#projects">View projects ${ic('arrowRight')}</a>`;
      main.querySelector('.server-banner')?.remove();
      const metrics = main.querySelector('.metrics-grid');
      const name = context.data.overview?.server?.name;
      metrics?.insertAdjacentHTML('beforebegin', `<section class="panel pad live-server-status" aria-label="Server status"><span class="infra-icon">${ic('server')}</span><div><h2>Server status</h2>${name ? `<p class="mono muted">${e(name)}</p>` : ''}</div><span class="badge ${name ? 'green' : 'gray'}">${name ? 'Control plane online' : 'Status unavailable'}</span><a class="text-button" href="#monitoring">View server details ${ic('arrowRight')}</a></section>`);
      metrics?.remove();
    }
    if (page === 'monitoring') main.innerHTML = monitoringPage();
    if (page !== 'databases') return;
    const tabs = main.querySelector('.tabs');
    const settings = tabs?.querySelector('[data-value="remote"]');
    if (!id) { settings?.remove(); return; }
    if (settings) text(settings, 'Settings');
    if (tabs) {
      tabs.setAttribute('aria-label', 'Database sections');
      const panel = document.createElement('div');
      panel.id = 'live-database-panel';
      panel.setAttribute('role', 'tabpanel');
      panel.tabIndex = 0;
      tabs.querySelectorAll('[role="tab"]').forEach(tab => {
        tab.id = 'live-database-tab-' + tab.dataset.value;
        tab.setAttribute('aria-controls', panel.id);
        tab.tabIndex = tab.getAttribute('aria-selected') === 'true' ? 0 : -1;
        if (tab.tabIndex === 0) panel.setAttribute('aria-labelledby', tab.id);
      });
      tabs.addEventListener('keydown', event => {
        const items = Array.from(tabs.querySelectorAll('[role="tab"]'));
        const index = items.indexOf(event.target);
        const positions = { ArrowRight: (index + 1) % items.length, ArrowLeft: (index + items.length - 1) % items.length, Home: 0, End: items.length - 1 };
        if (index < 0 || !Object.hasOwn(positions, event.key)) return;
        event.preventDefault();
        items.forEach((tab, position) => { tab.tabIndex = position === positions[event.key] ? 0 : -1; });
        items[positions[event.key]].focus();
      });
      tabs.addEventListener('click', event => {
        const tab = event.target.closest('[role="tab"]');
        if (tab) queueMicrotask(() => $(tab.id)?.focus());
      });
      while (tabs.nextSibling) panel.append(tabs.nextSibling);
      tabs.after(panel);
    }
    const db = context.data.databases.find(item => item.id === id);
    if (!db) return;
    const detail = native.ui.dbDetailTab;
    const subtitle = main.querySelector('.detail-heading p');
    if (subtitle) {
      subtitle.replaceChildren(document.createTextNode(db.engine === 'mysql' ? 'MySQL ' : 'PostgreSQL '));
      const badge = document.createElement('span');
      badge.className = 'badge ' + (db.state === 'ready' ? 'green' : 'gray');
      badge.textContent = db.state === 'ready' ? 'Ready' : db.state?.replaceAll('_', ' ') || 'Unknown';
      subtitle.append(badge);
    }
    if (detail === 'overview') {
      const grid = main.querySelector('.content-grid');
      grid?.nextElementSibling?.remove();
      const details = grid?.querySelector('section');
      if (details) {
        const storage = Array.from(details.querySelectorAll('.detail-row')).find(row => row.querySelector('span')?.textContent === 'Storage used');
        details.innerHTML = '<h2>Storage</h2>';
        if (storage) details.append(storage);
      }
    }
    if (detail === 'connections') {
      main.querySelector('.setting-line [data-action="db-link-app"]')?.remove();
      const field = main.querySelector('#db-connection-url');
      const summary = field?.closest('.panel')?.querySelector('.review-box');
      summary?.querySelectorAll('.detail-row').forEach(row => {
        if (row.querySelector('span')?.textContent === 'Database') row.remove();
      });
    }
    if (detail === 'remote') {
      const form = main.querySelector('.db-remote-form');
      const sameEngine = context.data.databases.filter(item => item.engine === db.engine);
      form?.insertAdjacentHTML('beforebegin', `<h2>Remote access</h2><p class="muted">These settings apply to the shared database service. Affected databases: ${e(sameEngine.map(item => item.database).join(', '))}.</p>`);
    }
  }
  function createProjectDialog() {
    native.setModal('Create project', 'Give related applications a place in your workspace.',
      '<form id="live-create-project"><div class="field"><label for="live-project-name">Project name</label><input id="live-project-name" name="name" maxlength="80" required autofocus></div></form>',
      '<button class="button" type="button" data-action="close-modal">Cancel</button><button class="button primary" type="submit" form="live-create-project">Create project</button>');
    $('live-project-name').focus();
  }
  function startProjectApplication(project) {
    zipFile = null;
    native.startWizard();
    native.wizard()._projectId = project.id;
    decorateWizard();
  }
  function sync() {
    const data = context.data, state = native.state, root = data.overview?.workspaceRoot;
    const addresses = data.domainState?.domains || [];
    const appAddress = app => addresses.find(item => item.destination?.appId === app.id);
    const appDomain = app => { const address = appAddress(app); return app.activeRelease?.url?.replace(/^https:\/\//, '') || app.hostname || (address ? address.name + (address.destination?.kind === 'none' ? ' · default address, publish to connect' : '') : 'Address not configured'); };
    if (root && fs.ROOT !== root) { fs.setRoot(root); state.fileManager = fs.createStore(); native.ui.filePath = root; }
    state.github = data.github?.status === 'connected';
    const preferences = data.preferences;
    if (preferences) { state.preferences = { ...state.preferences, displayName: preferences.general?.displayName || state.preferences.displayName, contactEmail: preferences.general?.contactEmail || '', timezone: preferences.general?.timezone || 'UTC', language: preferences.general?.language || 'en', dateFormat: preferences.general?.dateFormat || 'DD MMM YYYY', notifications: preferences.notifications || state.preferences.notifications, security: preferences.security || state.preferences.security }; state.resourceAlerts = preferences.resourceAlerts || { cpu: 80, memory: 85, disk: 85 }; }
    state.mfaEnabled = data.mfa?.enabled === true;
    if (data.overview?.administrator) { state.preferences.displayName = data.overview.administrator.username; state.preferences.contactEmail = data.overview.administrator.email || ''; }
    state.serverName = data.overview?.server?.name || context.status?.setup?.serverIP || 'Drevanta server';
    state.apps = data.apps.map(app => ({ id: app.id, name: app.name, source: app.source.kind, framework: app.detectedFramework || (app.framework === 'static' ? 'Static' : 'Node.js'), repo: app.source.repository || '', branch: app.source.branch || '', domain: appDomain(app), defaultDomain: app.hostname || appAddress(app)?.name || '', status: stateLabel(app.observedState), time: age(app.lastDeploymentAt), commit: app.activeRelease ? 'Verified deployment' : 'No deployment yet', env: app.env.map(item => ({ key: item.key, value: '••••••••', protected: true })), nodeVersion: (app.nodeVersion || '24') + '.x', rootFolder: app.rootDirectory || '.', startCommand: app.startCommand, startMethod: 'command', startupFile: '', buildMode: app.buildMode || 'auto', serverPath: app.source.kind === 'folder' ? app.workspacePath + (app.folderPath ? '/' + app.folderPath : '') : '', autoDeploy: !!app.source.autoDeploy, runtimePolicy: { port: app.port, healthPath: app.healthPath || '/', memoryMB: app.memoryMB || 512, restartOnFailure: app.restartOnFailure !== false }, runtimeLogs: [], archive: { fileName: app.latestSource?.filename || app.source.filename || 'Project ZIP' } }));
    const jobs = data.jobs.filter(job => job.type === 'deployment.create');
    state.deployments = jobs.slice().reverse().map(job => ({ id: job.id, appId: job.resourceId, app: data.apps.find(app => app.id === job.resourceId)?.name || 'Removed application', branch: data.apps.find(app => app.id === job.resourceId)?.source.branch || '', source: data.apps.find(app => app.id === job.resourceId)?.source.kind || 'zip', hash: job.result?.sourceId?.slice(-7) || job.id.slice(-7), commit: job.error || job.result?.url || job.state.replaceAll('_', ' '), status: stateLabel(job.state), time: age(job.requestedAt), duration: job.finishedAt ? Math.max(0, Math.round((Date.parse(job.finishedAt) - Date.parse(job.requestedAt)) / 1000)) + 's' : '—', logs: (job.logs || []).map(line => line.message), sourceId: job.input?.sourceId || job.result?.sourceId || null }));
    state.activity = data.jobs.slice(-15).reverse().map(job => ({ icon: job.type.startsWith('deployment') ? 'rocket' : 'activity', subject: data.apps.find(app => app.id === job.resourceId)?.name || job.type, text: job.state.replaceAll('_', ' '), detail: job.error || job.type, time: age(job.finishedAt || job.requestedAt) }));
    const cronResult = value => value === 'succeeded' ? 'Ready' : value === 'failed' ? 'Failed' : ['app_stopped', 'unassigned', 'invalid'].includes(value) ? 'Paused' : 'Pending';
    state.jobs = (data.cronJobs || []).map(job => ({ id: job.id, applicationId: job.applicationId || null, name: job.name, app: job.app || '', command: job.command, schedule: job.schedule, label: job.label, last: job.lastRunAt ? new Date(job.lastRunAt).toLocaleString() : 'Never', result: job.lastState === 'failed' ? 'Failed' : cronResult(job.lastState), enabled: !!job.enabled, project: job.project }));
    state.media = []; state.domains = []; state.dns = []; state.domainZones = []; state.domainRoutes = []; state.storageKeys = [];
    state.databases = []; state.databaseUsers = []; state.databaseServices = [];
    const websiteLabel = site => ({ php: 'PHP website', static: 'Static', wordpress: 'WordPress' }[site.type] || site.type);
    state.websites = (data.websites || []).map(site => ({ id: site.id, name: site.name, domain: site.hostname || 'Not connected', type: websiteLabel(site), php: site.phpVersion || '—', documentRoot: site.rootPath, status: site.status === 'ready' ? 'Ready' : site.status, hostname: site.hostname, url: site.url }));
    state.services = (data.services?.installed || []).map(service => ({ ...service }));
    state.serviceCatalog = data.services?.catalog || [];
    window.DrevantaServices?.sync(context);
    window.DrevantaEmail?.sync(context);
    const previous = state.fileManager?.entries || [], directories = previous.filter(entry => entry.path !== fs.ROOT && sourceApp(entry.path));
    state.fileManager = { version: 1, root: fs.ROOT, entries: [{ id: 'workspace-root', kind: 'folder', name: 'projects', path: fs.ROOT, modified: new Date().toISOString() }, ...data.apps.map(app => ({ id: app.id, kind: 'folder', name: app.name, path: app.workspacePath, modified: app.updatedAt })), ...directories.filter(entry => !data.apps.some(app => app.workspacePath === entry.path))] };
    for (const archive of data.archives || []) state.fileManager.entries.push({ id: archive.id, kind: 'archive', name: archive.name, path: fs.ROOT + '/' + archive.id + '.zip', size: archive.bytes, modified: archive.createdAt, archive: { resourceId: archive.id, files: Array(archive.fileCount), projects: archive.projects, projectErrors: archive.projectErrors, stripPrefix: '' } });
    if (!fs.get(state.fileManager, native.ui.filePath)) native.ui.filePath = fs.ROOT;
  }
  function text(node, value) { if (node && node.textContent !== value) node.textContent = value; }
  const websiteLabel = site => ({ php: 'PHP website', static: 'Static', wordpress: 'WordPress' }[site.type] || site.type);
  const badge = (label, tone = '') => `<span class="badge ${tone}">${e(label)}</span>`;
  function watch(job, title, done) {
    clearTimeout(operationTimer);
    const terminal = ['succeeded', 'failed', 'blocked', 'canceled', 'recovery_required'].includes(job.state), success = job.state === 'succeeded';
    /* A newer watcher owns the dialog when the user started another operation;
     * this chain still reports the outcome but never touches the newer dialog. */
    const mine = !modal.dataset.operation || modal.dataset.operation === job.id;
    if (modal.open && mine) native.setModal(title, 'Observed server operation · ' + job.state.replaceAll('_', ' '), `<pre class="terminal-content">${e((job.logs || []).map(line => line.message).join('\n') || 'Waiting for the server worker…')}</pre>${job.error ? `<p class="field-error" role="alert">${e(job.error)}</p>` : ''}`, actionButton('Close', 'close-operation', '', 'ghost'), true);
    if (mine) { modal.dataset.operation = job.id; modal.dataset.operationTitle = title; delete modal.dataset.reconciling; }
    /* The watcher outlives the dialog: closing it early still ends with a toast and a refreshed page once the server reaches a final state. */
    if (terminal) { if (mine) modal.dataset.reconciled = '1'; (async () => { if (success) { native.toast(title + ' completed.'); if (done) await done(job); else if (mine) native.closeModal(); } else native.toast(job.error || title + ' did not complete.', 'error'); await context.refresh(); })().catch(report); return; }
    operationTimer = setTimeout(async () => { try { const next = await context.request('/operations/' + job.id); if (modal.dataset.operation && modal.dataset.operation !== job.id) return; watch(next, title, done); } catch (error) { report(error); } }, 900);
  }
  function renderWebsitesPage() {
    const sites = context.data.websites || [], key = 'websites:' + context.revision + ':' + sites.map(site => site.id + site.status + (site.hostname || '') + (site.bytes || 0)).join('|');
    if (main.dataset.liveWebsites === key) return;
    main.dataset.liveWebsites = key;
    const ssl = sites.filter(site => site.ssl).length, bytes = sites.reduce((total, site) => total + (site.bytes || 0), 0), count = type => sites.filter(site => site.type === type).length;
    main.innerHTML = `<div class="page-header"><div><h1>Websites</h1><p>Traditional hosting for PHP, static sites and WordPress — nginx serves every site with automatic certificates.</p></div><div class="page-header-actions"><button class="button primary" data-live-action="website-create">Create website</button></div></div>
<div class="metrics-grid"><div class="metric-card"><div class="metric-heading">${ic('globe')}Websites</div><div class="metric-body"><strong class="metric-value">${sites.length}</strong></div><div class="metric-foot">${sites.length ? [count('php') ? count('php') + ' PHP' : '', count('static') ? count('static') + ' static' : '', count('wordpress') ? count('wordpress') + ' WordPress' : ''].filter(Boolean).join(' · ') : 'No websites yet'}</div></div><div class="metric-card"><div class="metric-heading">${ic('shield')}SSL protected</div><div class="metric-body"><strong class="metric-value">${ssl}</strong></div><div class="metric-foot">${ssl ? 'Verified certificates with automatic renewal' : 'Publish a hostname to enable HTTPS'}</div></div><div class="metric-card"><div class="metric-heading">${ic('drive')}Disk used</div><div class="metric-body"><strong class="metric-value">${Math.round(bytes / 1048576)}<small> MB</small></strong></div><div class="metric-foot">Measured website storage</div></div></div>
<div class="module-toolbar"><div><h2>Your websites</h2><p>Manage document roots, PHP versions, domains, logs and settings.</p></div><span class="service-status">Nginx + PHP-FPM live</span></div>
<section class="module-table"><div class="table-wrap" tabindex="0"><table class="data-table"><thead><tr><th>WEBSITE</th><th>TYPE</th><th>PHP</th><th>DOCUMENT ROOT</th><th>STATUS</th><th></th></tr></thead><tbody>${sites.map(site => `<tr><td><strong>${e(site.name)}</strong><small class="muted" style="display:block">${e(site.hostname || 'no hostname attached')}</small></td><td>${e(websiteLabel(site))}</td><td>${site.phpVersion ? e(site.phpVersion) : '—'}</td><td><code>${e('websites/' + site.name + (site.documentRoot && site.documentRoot !== '.' ? '/' + site.documentRoot : ''))}</code></td><td>${badge(site.status === 'ready' ? 'Ready' : site.status)}</td><td><a class="text-button" href="#websites/${e(site.id)}">Manage ${ic('arrowRight')}</a></td></tr>`).join('') || '<tr><td colspan="6">No websites yet. Create one to provision nginx, PHP and SSL together.</td></tr>'}</tbody></table></div><div class="table-note">Website pages include Overview, Files, PHP, Domains, Logs and Settings. WordPress installs in one guided step with a managed MySQL database.</div></section>
<div class="module-grid"><article class="module-card"><div class="module-icon">${ic('file')}</div><h3>PHP website</h3><p>A dedicated PHP-FPM container behind nginx with a per-site document root and verified publication.</p></article><article class="module-card"><div class="module-icon">${ic('image')}</div><h3>Static website</h3><p>HTML, CSS and assets served by nginx with compression and cache headers.</p></article><article class="module-card"><div class="module-icon">${ic('layers')}</div><h3>WordPress</h3><p>Guided installer that provisions the site, a managed MySQL database, domain and SSL together.</p></article></div>`;
  }
  async function loadWebsitePanel(site, kind) {
    const target = main.querySelector(`[data-live-website-panel="${kind}"]`);
    if (!target || target.dataset.liveLoaded === context.revision + ':' + site.id) return;
    target.dataset.liveLoaded = context.revision + ':' + site.id;
    try {
      if (kind === 'files') {
        const listing = await context.request(`/websites/${site.id}/files?path=.`);
        if (!target.isConnected) return;
        target.innerHTML = listing.entries.length ? '<div class="table-wrap" tabindex="0"><table class="data-table"><thead><tr><th>NAME</th><th>TYPE</th><th>SIZE</th><th></th></tr></thead><tbody>' + listing.entries.map(entry => `<tr><td>${entry.kind === 'file' ? `<button class="text-button" data-live-action="edit-website-file" data-id="${e(site.id)}" data-path="${e(entry.name)}">${e(entry.name)}</button>` : e(entry.name)}</td><td>${entry.kind === 'directory' ? 'folder' : 'file'}</td><td>${entry.kind === 'file' ? Math.max(1, Math.round(entry.bytes / 1024)) + ' KiB' : '—'}</td><td>${entry.kind === 'file' ? `<button class="text-button" data-live-action="website-delete-file" data-id="${e(site.id)}" data-path="${e(entry.name)}">Delete</button>` : ''}</td></tr>`).join('') + '</tbody></table></div>' : '<p class="mini-note">No files yet. Add an index.html or PHP files here.</p>';
      } else if (kind === 'logs') {
        const logs = await context.request(`/websites/${site.id}/logs`);
        if (!target.isConnected) return;
        target.innerHTML = '<h3 style="margin-bottom:8px">Access log · last ' + logs.access.length + ' lines</h3><pre class="terminal-content">' + e(logs.access.join('\n') || 'No requests recorded yet.') + '</pre><h3 style="margin:14px 0 8px">Error log · last ' + logs.error.length + ' lines</h3><pre class="terminal-content">' + e(logs.error.join('\n') || 'No errors recorded.') + '</pre>';
      }
    } catch (error) { if (target.isConnected) target.innerHTML = '<p class="mini-note">' + e(error.message) + '</p>'; }
  }
  function renderWebsiteDetail() {
    const site = (context.data.websites || []).find(item => item.id === route()[1] || item.name === route()[1]);
    if (!site) { main.innerHTML = '<div class="error-page"><h1>Website not found</h1><p>This website is no longer hosted on the server.</p><a class="button primary" href="#websites">Back to websites</a></div>'; return; }
    const wp = site.wordpress, key = 'website:' + site.id + ':' + context.revision + ':' + site.status + ':' + (site.hostname || '');
    loadWebsitePanel(site, 'files'); loadWebsitePanel(site, 'logs');
    if (main.dataset.liveWebsite === key) return;
    main.dataset.liveWebsite = key;
    main.innerHTML = `<div class="page-header"><div><h1>${e(site.name)}</h1><p>${e(websiteLabel(site))} · ${e(site.hostname || 'no hostname attached yet')}</p></div><div class="page-header-actions">${site.url ? `<a class="button small" href="${e(site.url)}" target="_blank" rel="noopener noreferrer">Open website ${ic('external')}</a>` : ''}<button class="button small" data-live-action="website-restart" data-id="${e(site.id)}">Restart</button></div></div>
${site.lastError ? `<div class="info-strip" role="alert">${ic('alert-circle')}<span>${e(site.lastError)}</span></div>` : ''}
<div class="panel pad"><div class="section-heading"><div><h2>Overview</h2><p>Live status of the nginx virtual host${site.type === 'static' ? '' : ' and the PHP container'} serving this site.</p></div>${badge(site.status === 'ready' ? 'Ready' : site.status, site.status === 'ready' ? 'green' : 'amber')}</div>
<div class="setting-readonly-row"><span>Type</span><strong>${e(websiteLabel(site))}</strong></div>
${site.type === 'static' ? '' : `<div class="setting-readonly-row"><span>PHP version</span><strong>${e(site.phpVersion)}</strong></div>`}
<div class="setting-readonly-row"><span>Document root</span><strong class="mono">${e('websites/' + site.name + (site.documentRoot && site.documentRoot !== '.' ? '/' + site.documentRoot : ''))}</strong></div>
<div class="setting-readonly-row"><span>Public address</span><strong>${site.url ? `<a href="${e(site.url)}" target="_blank" rel="noopener noreferrer">${e(site.url)}</a>` : 'Not published — attach a hostname under Domains'}</strong></div>
<div class="setting-readonly-row"><span>Certificate</span><strong>${site.ssl ? 'Let\u2019s Encrypt · automatic renewal' : 'Issued when a hostname is published'}</strong></div></div>
${wp ? `<div class="panel pad"><div class="section-heading"><div><h2>WordPress</h2><p>Guided installation on the managed MySQL engine.</p></div>${badge(wp.installed ? 'Installed' : 'Awaiting setup', wp.installed ? 'green' : 'amber')}</div>
<div class="setting-readonly-row"><span>Site title</span><strong>${e(wp.siteTitle)}</strong></div>
<div class="setting-readonly-row"><span>Administrator</span><strong>${e(wp.adminUser)}</strong></div>
<div class="setting-readonly-row"><span>Database</span><strong class="mono">${e(wp.databaseId)}</strong></div>
${wp.installed ? `<div class="setting-readonly-row"><span>Sign-in</span><strong><a href="${e((site.url || 'https://' + site.hostname) + '/wp-admin')}" target="_blank" rel="noopener noreferrer">${e((site.url || 'https://' + site.hostname) + '/wp-admin')}</a></strong></div>` : `<form id="website-wordpress-form" data-id="${e(site.id)}"><div class="field"><label for="wp-password">Administrator password</label><input id="wp-password" name="adminPassword" type="password" required minlength="12" autocomplete="new-password"><small>The username and email below were chosen at creation. Finish here to install WordPress.</small></div><div class="field"><label for="wp-email">Administrator email</label><input id="wp-email" name="adminEmail" type="email" value="${e(wp.adminEmail)}" required></div><button class="button primary" type="submit">Install WordPress</button></form>`}</div>` : ''}
<div class="panel pad"><div class="section-heading"><div><h2>Files</h2><p>Website documents served by nginx. Static edits go live immediately; PHP runs from the same folder.</p></div><button class="button primary small" data-live-action="website-new-file" data-id="${e(site.id)}">New file</button></div><div data-live-website-panel="files"><p class="mini-note">Loading files…</p></div></div>
<div class="panel pad"><div class="section-heading"><div><h2>Domains</h2><p>Attach a hostname to publish this website with HTTPS and automatic certificates.</p></div></div><form id="website-settings-form" data-id="${e(site.id)}"><div class="field"><label for="website-hostname">Hostname</label><input id="website-hostname" name="hostname" value="${e(site.hostname || '')}" placeholder="www.example.com" spellcheck="false"><small>Leave empty to keep the site private on the server. The hostname must point at this VPS.</small></div></form></div>
${site.type !== 'static' ? `<div class="panel pad"><div class="section-heading"><div><h2>PHP</h2><p>Changing the version recreates this site's PHP-FPM container.</p></div></div><div class="field"><label for="website-php">PHP version</label><select id="website-php" name="phpVersion" form="website-settings-form">${['8.2', '8.3', '8.4'].map(version => `<option ${version === site.phpVersion ? 'selected' : ''}>${version}</option>`).join('')}</select></div></div>` : ''}
<div class="panel pad"><div class="section-heading"><div><h2>Logs</h2><p>nginx access and error output for this website.</p></div></div><div data-live-website-panel="logs"><p class="mini-note">Loading logs…</p></div></div>
<div class="panel pad"><div class="section-heading"><div><h2>Settings</h2><p>Document root and advanced options.</p></div></div><div class="field"><label for="website-docroot">Document root folder</label><input id="website-docroot" name="documentRoot" form="website-settings-form" value="${e(site.documentRoot || '.')}" placeholder="public"><small>A subfolder of the site root, useful for frameworks that keep a public directory.</small></div><button class="button primary" form="website-settings-form" type="submit">Save settings</button></div>
<div class="panel pad app-danger-panel"><div class="section-heading"><div><h2>Danger zone</h2><p>Removing the website deletes its nginx virtual host, its PHP container and its files.${wp ? ' The WordPress database is kept — delete it from Databases if it is no longer needed.' : ''}</p></div></div><form id="website-delete-form" data-id="${e(site.id)}" data-name="${e(site.name)}"><div class="field"><label for="website-delete-confirm">Type ${e(site.name)} to confirm</label><input id="website-delete-confirm" name="confirm" autocomplete="off" required></div><button class="button danger" type="submit">Delete website</button></form></div>`;
  }
  function renderServicesPage() {
    const data = context.data.services || { catalog: [], installed: [] };
    const key = 'services:' + context.revision + ':' + data.installed.map(service => service.id + service.state + (service.hostname || '')).join('|');
    if (main.dataset.liveServices === key) return;
    main.dataset.liveServices = key;
    main.innerHTML = `<div class="page-header"><div><h1>Services</h1><p>Optional infrastructure installed on demand as hardened containers on the private network. Databases and their admin tools stay in Databases; private storage stays in Files.</p></div></div>
<div class="module-toolbar"><div><h2>Available services</h2><p>Each service keeps its data in a named volume and can be stopped, published or removed at any time.</p></div><span class="badge">${data.catalog.length} catalogue entries</span></div>
<div class="module-grid">${data.catalog.map(entry => { const service = data.installed.find(item => item.catalogId === entry.id); return `<article class="module-card"><div class="module-icon">${ic(entry.icon || 'external')}</div><h3>${e(entry.label)}</h3><p>${e(entry.description)}</p><div class="module-meta">${service ? (service.state === 'ready' ? 'Running · drevanta-' + e(entry.id) : e(service.state)) : 'Not installed'}</div>${service ? `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">${service.url ? `<a class="button small" href="${e(service.url)}" target="_blank" rel="noopener noreferrer">Open ${ic('external')}</a>` : ''}<button class="button small" data-live-action="service-credentials" data-id="${e(service.id)}">Credentials</button>${service.state === 'ready' ? `<button class="button small ghost" data-live-action="service-stop" data-id="${e(service.id)}">Stop</button>` : `<button class="button small" data-live-action="service-start" data-id="${e(service.id)}">Start</button>`}<button class="button small ghost" data-live-action="service-publish" data-id="${e(service.id)}">${service.hostname ? 'Domain' : 'Publish'}</button><button class="button small danger" data-live-action="service-uninstall" data-id="${e(service.id)}">Remove</button></div>${service.hostname ? `<p class="mini-note">Published at ${e(service.url || 'https://' + service.hostname)}</p>` : `<p class="mini-note">Private only · ${e(service.connection || '')}</p>`}` : `<div style="margin-top:10px"><button class="button primary small" data-live-action="service-install" data-id="${e(entry.id)}">Install ${e(entry.label)}</button></div>`}</article>`; }).join('')}</div>
<section class="panel pad"><h2>How services run</h2><p class="small muted" style="margin-top:6px">Services are containers with dedicated volumes, loopback-only ports and health-checked startup. Applications reach them over the private network — for example redis://drevanta-redis:6379 with the managed password. Publishing a hostname adds a verified HTTPS route with automatic certificate renewal.</p></section>`;
  }
  function decorateMain() {
    /* Reconcile a watch dialog that outlived its watcher: once the tagged
       operation reaches a final state, close the dialog and refresh the page. */
    const openModal = document.getElementById('modal');
    if (openModal?.open && openModal.dataset.operation && !openModal.dataset.reconciling && !openModal.dataset.reconciled) {
      openModal.dataset.reconciling = '1';
      const opId = openModal.dataset.operation, title = openModal.dataset.operationTitle || 'Operation';
      context.request('/operations/' + opId).then(async job => {
        if (!['succeeded', 'failed', 'blocked', 'canceled', 'recovery_required'].includes(job.state)) { delete openModal.dataset.reconciling; return; }
        if (job.state === 'succeeded') { native.toast(title + ' completed.'); native.closeModal(); } else native.toast(job.error || title + ' did not complete.', 'error');
        await context.refresh();
      }).catch(() => { delete openModal.dataset.reconciling; });
    }
    window.DrevantaServices?.decorate();
    window.DrevantaEmail?.decorate();
    const sitesDisabled = context.status && context.status.websitesEnabled === false;
    const siteNav = document.querySelector('[data-page="websites"]');
    if (siteNav) siteNav.hidden = !!sitesDisabled;
    if (sitesDisabled && route()[0] === 'websites') { main.innerHTML = '<div class="page-header"><div><h1>Websites</h1><p>Website hosting is disabled on this server. Applications, databases, automation and file management remain fully available.</p></div></div>'; return; }
    const caption = main.querySelector('.fm-tree-caption'); if (caption?.firstChild?.nodeType === 3) caption.firstChild.nodeValue = 'Server workspace';
    text(main.querySelector('.fm-bottom-bar span:last-child'), 'Files are stored in this server workspace.');
    main.querySelectorAll('.fm-entry').forEach(row => { const entry = native.state.fileManager.entries.find(item => item.name.toLowerCase() === row.dataset.fileName && fs.parent(item.path) === native.ui.filePath); const label = row.querySelector('.cell-title strong'); if (entry?.kind === 'file' && label && label.dataset.liveFile !== '1') { label.dataset.liveFile = '1'; label.tabIndex = 0; label.setAttribute('role', 'button'); label.dataset.liveAction = 'edit-file'; label.dataset.id = entry.path; } });
    const folders = native.state.fileManager.entries.filter(item => item.kind === 'folder' && item.path !== fs.ROOT && !item.path.includes('.zip')).length;
    const folderBadge = main.querySelector('.fm-intro .badge'); if (folderBadge) text(folderBadge, folders + (folders === 1 ? ' app folder' : ' app folders'));
    main.querySelectorAll('.fm-breadcrumbs button').forEach(button => { const entry = native.state.fileManager.entries.find(item => item.path === button.dataset.path); if (entry) text(button, entry.path === fs.ROOT ? 'projects' : entry.name); });
    main.querySelectorAll('[data-action="reveal-env"]').forEach(button => { button.title = 'Stored values stay protected. Replace a value to change it.'; });
    const note = main.querySelector('.application-log-page .log-view-note'); if (note) text(note, native.ui.logSource === 'deployment' ? 'Observed build and deployment output from the server.' : 'Runtime log streaming will be connected separately. Deployment logs show actual operation output.');
    const measured = route()[0] === 'applications' && route()[1] ? (context.data.overview?.telemetry?.containers || []).find(item => item.appId === route()[1]) : null;
    main.querySelectorAll('.detail-stat').forEach(stat => { const label = stat.querySelector('span')?.textContent || ''; if (!/CPU|Memory/.test(label)) return; const strong = stat.querySelector('strong'); if (/CPU/.test(label) && measured?.cpuPercent != null) text(strong, measured.cpuPercent.toFixed(1) + '%'); else if (/Memory/.test(label) && measured?.memoryBytes != null) text(strong, bytes(measured.memoryBytes)); else text(strong, '—'); });
    if (route()[0] === 'websites' && !route()[1]) renderWebsitesPage();
    else if (route()[0] === 'websites' && route()[1]) renderWebsiteDetail();
    else if (route()[0] === 'services') renderServicesPage();
    if (route()[0] === 'overview' || !route()[0]) {
      const alerts = context.data.overview?.telemetry?.alerts || [];
      let strip = main.querySelector('.live-alert-strip');
      if (alerts.length) {
        if (!strip) { strip = document.createElement('div'); strip.className = 'live-alert-strip'; strip.setAttribute('role', 'alert'); strip.setAttribute('aria-live', 'assertive'); const anchor = main.querySelector('.live-server-status'); if (anchor?.parentElement) anchor.parentElement.insertBefore(strip, anchor); else main.prepend(strip); }
        const key = alerts.map(alert => alert.container + ':' + alert.at + ':' + alert.detail).join('|');
        if (strip.dataset.liveAlerts !== key) {
          strip.dataset.liveAlerts = key;
          strip.innerHTML = '<div class="live-alert-head">' + ic('alert-circle') + '<strong>' + e(alerts.length === 1 ? '1 container needs attention' : alerts.length + ' containers need attention') + '</strong></div>' + alerts.map(alert => { const app = context.data.apps?.find(item => item.id === alert.appId); const suffix = String(alert.container || '').split('-').at(-1); return '<div class="live-alert-card"><div class="live-alert-copy"><strong>' + e(app ? app.name : 'A container') + ' stopped unexpectedly</strong><p>' + e(alert.detail) + (suffix ? ' Container <span class="mono">…' + e(suffix) + '</span>.' : '') + '</p></div>' + (app ? '<div class="live-alert-actions"><a class="button ghost small" href="#applications/' + e(app.id) + '/logs">Open logs</a><button class="button small" data-live-action="app-restart" data-id="' + e(app.id) + '">Restart</button></div>' : '<p class="mini-note">Run drevanta doctor on the server for the full check list.</p>') + '</div>'; }).join('');
        }
      } else if (strip) strip.remove();
    }
    if (route()[0] === 'applications' && route()[2] === 'settings') {
      const appId = route()[1], danger = main.querySelector('.app-danger-panel');
      if (danger && !main.querySelector('.live-snapshot-panel')) {
        const panel = document.createElement('section');
        panel.className = 'panel live-snapshot-panel';
        panel.innerHTML = '<div class="settings-section"><div class="section-heading"><div><h3>Snapshots</h3><p>Point-in-time copies of this application on the server. Restore after a bad change; the newest five are kept.</p></div><span class="badge" data-snapshot-count>—</span></div><div class="live-snapshot-rows"><p class="mini-note">Loading snapshots…</p></div><button class="button primary" data-live-action="create-snapshot" data-id="' + e(appId) + '">Create snapshot</button></div>';
        danger.parentElement.insertBefore(panel, danger);
        context.request('/snapshots?applicationId=' + encodeURIComponent(appId)).then(({ snapshots }) => {
          const rows = panel.querySelector('.live-snapshot-rows'), count = panel.querySelector('[data-snapshot-count]');
          if (count) text(count, snapshots.length + ' kept');
          if (!snapshots.length) rows.innerHTML = '<p class="mini-note">No snapshots yet. Create one before large file changes.</p>';
          else rows.innerHTML = snapshots.map(snapshot => '<div class="setting-readonly-row"><span>' + e(new Date(snapshot.createdAt).toLocaleString()) + '<small>' + e(Math.max(1, Math.round(snapshot.bytes / 1024)) + ' KiB') + ' · revision ' + e(snapshot.configRevision) + '</small></span><button class="text-button" data-live-action="restore-snapshot" data-id="' + e(snapshot.id) + '">Restore</button></div>').join('');
        }).catch(error => { const rows = panel.querySelector('.live-snapshot-rows'); if (rows) rows.innerHTML = '<p class="mini-note">' + e(error.message) + '</p>'; });
      }
    }
    /* Settings realignment: restructure the rendered settings page into the agreed
     * prototype's two-column card anatomy. Panels are moved, never rebuilt, so every
     * wired form, live binding and patch keeps working. Unknown panels append to the
     * main column so nothing is ever lost. */
    const realignSettings = tab => {
      const grid = main.querySelector('.workspace-settings-grid');
      if (!grid || grid.dataset.setRealigned === tab) return;
      const headingOf = node => node.querySelector('h1, h2, h3')?.textContent.trim() || '';
      /* The v1.7 layout nests panels at varying depths: collect the outermost
       * panels (not contained by another panel) so each can be placed whole. */
      const all = [...grid.querySelectorAll('.panel, aside, .settings-section')].filter(node => !node.closest('.set-grid'));
      const panels = all.filter(node => !all.some(other => other !== node && other.contains(node)));
      const byTitle = new Map();
      for (const node of panels) { const title = headingOf(node); if (title && !byTitle.has(title)) byTitle.set(title, node); }
      const take = title => { const node = byTitle.get(title); if (node) byTitle.delete(title); return node; };
      const wrapFoot = panel => {
        const section = panel.querySelector('.settings-section') || panel;
        const buttons = [...section.children].filter(node => node.classList.contains('button') || node.classList.contains('text-button'));
        if (!buttons.length) return;
        const foot = document.createElement('div'); foot.className = 'set-foot';
        section.insertBefore(foot, buttons[0]);
        for (const button of buttons) foot.append(button);
      };
      const layouts = {
        general: { callout: 'The console\u2019s own address \u2014 the server IP or your own domain with HTTPS \u2014 is managed under <strong><a href="#settings/infrastructure">Infrastructure \u2192 Server address</a></strong>. Application domains are added in <strong>Domains &amp; DNS</strong>.', main: ['Workspace identity', 'Account profile', 'Regional preferences', 'Notifications', 'Resource alerts'], side: ['My workspace', 'Navigation density', 'Activity & audit log'] },
        security: { intro: [['Security', 'Protect server access and keep an auditable record of changes.']], main: ['Security', 'Security preferences', 'Administrator MFA'], side: ['Backup & recovery', 'Backups', 'Backup history'], sideIntro: [['Backup & recovery', 'Retention, schedules and restore points.']] },
        integrations: { intro: [['GitHub', 'Repository access and automatic deployment.']], main: ['GitHub'], side: ['Event webhooks'], sideIntro: [['Event webhooks', 'Configure a destination for deployment and application events.']] },
        account: { intro: [['Change password', 'Update the password used to access your Drevanta account.']], main: ['Change password'], side: ['Active sessions', 'Account security checklist'], sideIntro: [['Active sessions', 'Review signed-in devices and revoke sessions you no longer trust.']] }
      }[tab];
      if (!layouts) return;
      /* Merge passes: fold secondary panels into a primary card (infrastructure Server). */
      for (const [primaryTitle, secondaryTitle, newTitle, newLede] of layouts.merge || []) {
        const primary = take(primaryTitle), secondary = take(secondaryTitle);
        if (!primary) continue;
        if (secondary) {
          const primaryBody = primary.querySelector('.settings-section') || primary;
          const secondaryBody = secondary.querySelector('.settings-section') || secondary;
          const divider = document.createElement('hr'); divider.className = 'set-divider';
          primaryBody.append(divider);
          for (const child of [...secondaryBody.children]) if (!/^h[1-3]$/.test(child.tagName.toLowerCase()) && !child.classList.contains('set-foot')) primaryBody.append(child);
          secondary.remove();
        }
        const primaryBody = primary.querySelector('.settings-section') || primary;
        const heading = primaryBody.querySelector('h3');
        if (heading && newTitle) heading.textContent = newTitle;
        const lede = primaryBody.querySelector('h3 + p');
        if (lede && newLede) lede.textContent = newLede;
        byTitle.set(newTitle, primary);
      }
      const column = className => { const node = document.createElement('div'); node.className = className; return node; };
      const wrap = document.createElement('div'); wrap.className = 'set-grid' + (layouts.sticky === false ? '' : ' has-sticky');
      const mainCol = column('set-main'), sideCol = column('set-side');
      if (layouts.callout) { const callout = document.createElement('div'); callout.className = 'set-callout'; callout.innerHTML = layouts.callout; mainCol.append(callout); }
      const buildIntro = host => { for (const [title, lede] of layouts.intro || []) { if (title !== host) continue; const intro = document.createElement('div'); intro.className = 'set-intro'; intro.innerHTML = '<h2>' + e(title) + '</h2><p>' + e(lede) + '</p>'; return intro; } return null; };
      const place = (titles, host) => {
        for (const title of titles) {
          if (layouts.intro?.some(([introTitle]) => introTitle === title)) { const intro = buildIntro(title); if (intro) host.append(intro); }
          if (layouts.sideIntro?.some(([introTitle]) => introTitle === title)) { const intro = document.createElement('div'); intro.className = 'set-intro'; const [, lede] = layouts.sideIntro.find(([introTitle]) => introTitle === title); intro.innerHTML = '<h2>' + e(title) + '</h2><p>' + e(lede) + '</p>'; host.append(intro); }
          const panel = take(title);
          if (panel) { wrapFoot(panel); host.append(panel); }
        }
      };
      place(layouts.main, mainCol);
      place(layouts.side || [], sideCol);
      for (const title of layouts.full || []) { const panel = take(title); if (panel) { wrapFoot(panel); mainCol.append(panel); } }
      for (const [title, node] of byTitle) { wrapFoot(node); mainCol.append(node); }
      for (const node of [...grid.querySelectorAll('.panel, .settings-section, aside')]) {
        if (node.closest('.set-grid') || node.parentElement.closest('.panel, aside') || mainCol.contains(node) || sideCol.contains(node)) continue;
        wrapFoot(node); mainCol.append(node);
      }


      wrap.append(mainCol);
      if (sideCol.childNodes.length) wrap.append(sideCol);
      grid.append(wrap);
      grid.classList.add('set-realigned');
      grid.dataset.setRealigned = tab;
    };
    window.__realignCalled = (window.__realignCalled || 0) + 1; window.__realignRoute = route().join('/');
    if (route()[0] === 'settings' && route()[1] !== 'api') { try { realignSettings(route()[1]); } catch (error) { window.__realignError = error.message; } }
    if (route().join('/') === 'settings/general') {
      const grid = main.querySelector('.workspace-settings-grid');
      /* Application domains are managed in Domains & DNS; the console's own
         address (server IP or a custom domain) lives in the Infrastructure tab. */
      if (grid && !grid.dataset.setRealigned && !main.querySelector('.live-address-note')) {
        const note = document.createElement('p');
        note.className = 'mini-note live-address-note';
        note.innerHTML = 'The console’s own address — the server IP or your own domain with HTTPS — is managed under <a href="#settings/infrastructure">Infrastructure → Server address</a>. Application domains are added in Domains & DNS.';
        grid.prepend(note);
      }
    }
    if (route().join('/') === 'settings/account') {
      const target = [...main.querySelectorAll('.settings-section')].find(node => node.querySelector('h3')?.textContent === 'Active sessions');
      if (target && !target.querySelector('.live-sessions')) {
        const sessions = context.data.sessions || [];
        const list = document.createElement('div');
        list.className = 'live-sessions';
        list.innerHTML = sessions.map(session => '<div class="setting-readonly-row"><span>Session …' + e(session.suffix || '') + (session.current ? ' <span class="badge">this browser</span>' : '') + '<small>Started ' + e(new Date(session.createdAt).toLocaleString()) + '</small></span>' + (session.current ? '<strong>Active</strong>' : '<button class="text-button" data-live-action="revoke-session" data-id="' + e(session.id) + '">Revoke</button>') + '</div>').join('') || '<p class="mini-note">No active sessions found.</p>';
        target.querySelector('p')?.after(list);
        for (const row of [...target.querySelectorAll('.setting-readonly-row')]) if (row.textContent.includes('Current session · Demo')) row.remove();
      }
      const passwordNote = [...main.querySelectorAll('.mini-note')].find(node => node.textContent.includes('no password is transmitted'));
      if (passwordNote) passwordNote.textContent = 'Changing the password revokes every other signed-in browser and agent session on the server.';
      const passwordCopy = [...main.querySelectorAll('.settings-section p')].find(node => node.textContent.includes('Authentication is not connected in this prototype'));
      if (passwordCopy) passwordCopy.textContent = 'Update the password used to sign in to this console. The change applies on the server immediately.';
    }
    if (route().join('/') === 'settings/security') {
      /* SSH access moved to Developer access: the card here becomes a pointer tile
       * with the prototype's link button. */
      const sshCard = [...main.querySelectorAll('.security-item')].find(node => node.querySelector('h3')?.textContent === 'SSH keys');
      if (sshCard) { const tile = document.createElement('div'); tile.className = 'security-item set-tile-link'; tile.innerHTML = '<h3>SSH access</h3><p>Moved to Developer access, next to the API tokens that automate the server.</p><a class="text-button" href="#settings/api">Open Developer access \u2192</a>'; sshCard.replaceWith(tile); }
      const mfaEnabled = context.data.mfa?.enabled === true;
      for (const row of main.querySelectorAll('.setting-readonly-row')) {
        const label = row.querySelector('span')?.textContent || '';
        if (label.startsWith('Authenticator app')) text(row.querySelector('strong'), mfaEnabled ? 'Enabled' : 'Not set up');
        if (label.startsWith('Recovery codes')) text(row.querySelector('strong'), mfaEnabled ? (context.data.mfa?.recoveryCodesRemaining ?? 0) + ' remaining' : 'Not configured');
      }
      const optional = [...main.querySelectorAll('.badge')].find(node => node.textContent === 'Optional');
      if (optional && mfaEnabled) text(optional, 'Enabled');
      const note = [...main.querySelectorAll('.mini-note')].find(node => node.textContent.includes('No real enrollment occurs'));
      if (note) note.textContent = 'Enrollment uses the server-side TOTP store with real QR setup; recovery codes are shown once when MFA is enabled.';
    }
    if (route().join('/') === 'settings/infrastructure') {
      /* The console's own address: switch between the server IP and a custom
         domain exactly as onboarding offered. Rendered by the platform layer. */
      const addressGrid = main.querySelector('.workspace-settings-grid');
      if (addressGrid && !addressGrid.querySelector('.live-server-address')) {
        const holder = document.createElement('div');
        holder.className = 'live-server-address';
        holder.innerHTML = '<section class="panel"><div class="settings-section"><h3>Server address</h3><p class="mini-note">Loading the console address…</p></div></section>';
        addressGrid.prepend(holder);
        window.DrevantaConnectedPlatform?.serverAddressPanel?.().then(html => { holder.innerHTML = html; }).catch(error => { holder.innerHTML = '<section class="panel"><div class="settings-section"><h3>Server address</h3><p class="mini-note">' + e(error.message) + '</p></div></section>'; });
      }
      const infrastructure = context.data.infrastructure, health = infrastructure?.health, server = context.data.overview?.server, telemetry = context.data.overview?.telemetry, backup = context.data.overview?.backup;
      const percent = (available, total) => total ? Math.round(100 * (total - available) / total) + '% used' : 'Unavailable';
      const healthPanel = [...main.querySelectorAll('.panel')].find(node => node.querySelector('h3')?.textContent === 'System health checks');
      if (healthPanel && health && !healthPanel.dataset.liveHealth) {
        healthPanel.dataset.liveHealth = '1';
        const badge = healthPanel.querySelector('.badge'); if (badge) text(badge, 'Live');
        const rows = healthPanel.querySelectorAll('.setting-readonly-row');
        const values = [health.nginx === 'ok' ? 'Healthy' : String(health.nginx), health.docker && health.docker !== 'unavailable' ? 'Running · ' + health.docker : 'Unavailable', 'Measured by Docker', health.disk ? percent(health.disk.availableBytes, health.disk.totalBytes) : 'Unavailable', infrastructure.sshConfigured ? 'Configured' : 'Not configured', infrastructure.scannerConfigured ? 'Configured' : 'Not configured'];
        rows.forEach((row, index) => text(row.querySelector('strong'), values[index] ?? '—'));
        const timers = health.timers || {}, backupTimer = timers['drevanta-backup.timer'] || {}, renewTimer = timers['drevanta-renew.timer'] || {};
        const list = document.createElement('div'); list.className = 'live-infra-rows';
        list.innerHTML = [['Memory', health.memory ? percent(health.memory.availableBytes, health.memory.totalBytes) : 'Unavailable'], ['Server uptime', health.uptimeSeconds ? Math.round(health.uptimeSeconds / 3600) + ' h' : '—'], ['Firewall (ufw)', health.firewall ? health.firewall.state + (health.firewall.rules ? ' · ' + health.firewall.rules + ' rules' : '') : 'Not installed'], ['Database backups', infrastructure.lastBackupAt ? 'Last ' + e(new Date(infrastructure.lastBackupAt).toLocaleString()) + ' · ' + infrastructure.backupCount + ' completed' : 'None recorded yet'], ['Backup schedule', backupTimer.ActiveState ? e(backupTimer.LastTrigger) + ' · next ' + e(backupTimer.NextElapse) : 'Timer states unavailable'], ['TLS renewal', renewTimer.ActiveState ? e(renewTimer.LastTrigger) + ' · next ' + e(renewTimer.NextElapse) : 'Timer states unavailable']].map(([label, value]) => '<div class="setting-readonly-row"><span>' + label + '</span><strong>' + value + '</strong></div>').join('');
        healthPanel.querySelector('.settings-section')?.append(list);
      }
      const resourcePanel = [...main.querySelectorAll('.panel')].find(node => node.querySelector('h3')?.textContent === 'Resource target');
      if (resourcePanel && health?.disk && !resourcePanel.dataset.liveTarget) {
        resourcePanel.dataset.liveTarget = '1';
        const values = { 'Memory': health.memory ? gib(health.memory.availableBytes) + ' GiB free of ' + gib(health.memory.totalBytes) : 'Unavailable', 'Storage': gib(health.disk.availableBytes) + ' GB free of ' + gib(health.disk.totalBytes), 'Deployment engine': health.docker && health.docker !== 'unavailable' ? 'Docker ' + health.docker : 'Docker' };
        for (const row of resourcePanel.querySelectorAll('.setting-readonly-row')) { const label = row.querySelector('span')?.textContent; if (values[label] !== undefined) text(row.querySelector('strong'), values[label]); }
        const note = resourcePanel.querySelector('.mini-note'); if (note) note.textContent = 'Memory and storage are measured live by the host agent; CPU count and the provider label come from the server plan.';
      }
      const rows = main.querySelectorAll('.setting-readonly-row');
      rows.forEach(row => {
        const label = row.querySelector('span')?.textContent || '', value = row.querySelector('strong');
        if (!value) return;
        if (label === 'Docker engine' && telemetry) text(value, telemetry.containers.length ? telemetry.containers.filter(item => item.running).length + ' of ' + telemetry.containers.length + ' managed containers running' : 'No managed containers yet');
        else if (label === 'Disk space' && server?.disk) text(value, Math.round(100 * server.disk.usedBytes / server.disk.totalBytes) + '% used, ' + gib(server.disk.availableBytes) + ' GB available');
        else if (/Nginx|MySQL|DNS resolution/.test(label) && !value.dataset.liveChecked) { text(value, 'Not monitored on this host yet'); value.dataset.liveChecked = '1'; }
      });
      const note = main.querySelector('.workspace-settings-grid .mini-note'); if (note && /sample data/.test(note.textContent)) text(note, 'Docker and disk are measured live by the console. Run drevanta doctor over SSH for the full check list.');
      const backupPanel = [...main.querySelectorAll('section.panel, .panel')].find(panel => /Backup restore verification/.test(panel.querySelector('h3')?.textContent || ''));
      if (backupPanel) {
        const badge = backupPanel.querySelector('.badge'); if (badge) text(badge, backup?.state === 'succeeded' ? 'Scheduled daily' : 'Daily timer installed');
        const state = backupPanel.querySelector('.setting-readonly-row strong');
        if (state) text(state, backup?.at ? (backup.state === 'succeeded' ? 'Last backup ' + new Date(backup.at).toLocaleString() + (backup.target ? ' · mirrored off-VPS' : ' · local retention only') : 'Needs attention: ' + (backup.error || backup.state)) : 'The daily timer will create the first backup');
        const backupNote = backupPanel.querySelector('.mini-note'); if (backupNote && /isolated target/.test(backupNote.textContent)) text(backupNote, 'Backups run daily on the server and retain 14 archives. Set DREVANTA_BACKUP_TARGET in server.env to mirror them off-VPS, and test restores in isolation.');
      }
      const healthButton = [...healthPanel?.querySelectorAll('button') || []].find(node => node.textContent.includes('Run health checks'));
      if (healthButton && !healthButton.dataset.liveBound) { healthButton.dataset.liveBound = '1'; healthButton.removeAttribute('data-action'); healthButton.addEventListener('click', () => { delete healthPanel.dataset.liveHealth; decorateMain(); }); }
    }
    if (route().join('/') === 'settings/api') {
      main.querySelectorAll('.info-strip,.mini-note').forEach(node => { if (/design previews|Demo only/.test(node.textContent)) node.hidden = true; });
      let holder = main.querySelector('.dev-access-root');
      if (!holder && window.DrevantaDeveloperAccess) {
        holder = document.createElement('div'); holder.className = 'dev-access-root';
        const apiPanel = [...main.querySelectorAll('.panel')].find(node => node.querySelector('h3')?.textContent === 'Workspace API tokens');
        if (apiPanel) apiPanel.replaceWith(holder); else main.prepend(holder);
      }
      if (holder && window.DrevantaDeveloperAccess && holder.dataset.devRevision !== String(context.revision)) {
        holder.dataset.devRevision = String(context.revision);
        /* The Developer access flows watch operations to their terminal state
         * directly: toasts plus a refreshed page, without dialog ownership races. */
        const watchDevOperation = async (operation, title, done) => {
          let job = typeof operation === 'string' ? await context.request('/operations/' + operation) : operation;
          const terminal = ['succeeded', 'failed', 'blocked', 'canceled', 'recovery_required'];
          while (!terminal.includes(job.state)) { await new Promise(r => setTimeout(r, 300)); job = await context.request('/operations/' + job.id); }
          if (job.state === 'succeeded') native.toast(title + ' completed.'); else native.toast(job.error || title + ' did not complete.', 'error');
          await context.refresh();
          if (done && job.state === 'succeeded') await done(job);
          return job;
        };
        window.DrevantaDeveloperAccess.render(holder, {
          request: (path, method, body) => context.request(path, method, body),
          watch: (operation, title, done) => watchDevOperation(operation, title, done),
          modal: { set: (title, sub, body, actions) => { const node = document.getElementById('modal'); if (node) { delete node.dataset.operation; delete node.dataset.reconciled; } native.setModal(title, sub, body, actions || '', true); }, close: () => native.closeModal(), node: () => document.getElementById('modal') },
          toast: (message, isError) => native.toast(message, isError ? 'error' : 'success'),
          refresh: () => context.refresh(),
          escape: e,
          owner: context.session?.owner !== false,
          data: { projects: context.data.projects || [], ssh: context.data.ssh },
          origin: location.origin, host: location.hostname, stateKey: 'live'
        }).catch(() => { holder.innerHTML = '<div class="dev-empty"><strong>Developer access could not load</strong>Reconnect your server session and try again.</div>'; });
      }
    }
    main.querySelectorAll('.terminal-bar span').forEach(node => { if (node.textContent.includes('simulated')) text(node, node.textContent.replace(' · simulated', '')); });
    if (route()[0] === 'files' && native.ui.filesSection === 'storage') decorateStored();
  }
  const humanBytes = value => value == null ? '—' : value >= 1073741824 ? (value / 1073741824).toFixed(1) + ' GiB' : value >= 1048576 ? (value / 1048576).toFixed(1) + ' MiB' : Math.max(1, Math.round(value / 1024)) + ' KiB';
  const storedObjects = new Map();
  async function decorateStored() {
    const main = document.querySelector('main');
    const buckets = (context.data.buckets || []).filter(bucket => !bucket.revokedAt);
    if (!buckets.length) return;
    const bucketId = storedObjects.get('_bucket') && buckets.some(item => item.id === storedObjects.get('_bucket')) ? storedObjects.get('_bucket') : buckets[0].id;
    if (!storedObjects.has(bucketId)) storedObjects.set(bucketId, null);
    const storedInput = document.getElementById('stored-upload-input') || (() => { const input = document.createElement('input'); input.type = 'file'; input.id = 'stored-upload-input'; input.hidden = true; document.body.append(input); return input; })();
    if (!storedInput.dataset.liveBound) { storedInput.dataset.liveBound = '1'; storedInput.addEventListener('change', async () => { const file = storedInput.files?.[0]; storedInput.value = ''; if (!file || !storedObjects.get('_bucket')) return; try { await context.request('/storage/' + storedObjects.get('_bucket') + '/objects', 'POST', file, { type: file.type || 'application/octet-stream', filename: file.name, key: 'stored-upload:' + crypto.randomUUID() }); await context.refresh(); storedObjects.set(storedObjects.get('_bucket'), null); decorateMain(); native.toast('File uploaded — it stays private until a scan passes.'); } catch (error) { report(error); } }); }
    storedObjects.set('_bucket', bucketId);
    const load = async () => { const cached = storedObjects.get(bucketId); if (cached) return cached; const list = await context.request(`/storage/${bucketId}/objects`); storedObjects.set(bucketId, list); return list; };
    const objects = await load().catch(error => { report(error); return []; });
    const grid = main.querySelector('#media-grid'), cards = main.querySelector('.summary-cards'), pills = main.querySelector('.section-toolbar .pill'), zone = main.querySelector('#upload-zone');
    const usable = objects.filter(item => !item.revokedAt), term = (native.ui.mediaSearch || '').toLowerCase();
    const shown = usable.filter(item => item.name.toLowerCase().includes(term));
    if (grid) grid.innerHTML = shown.map(item => `<article class="media-card" data-name="${e(item.name.toLowerCase())}"><div class="media-preview">${ic('file')}</div><div class="media-card-body"><h3 title="${e(item.name)}">${e(item.name)}</h3><p>${e(humanBytes(item.bytes))} <span class="footer-dot">·</span> ${e(item.type || 'file')}</p><div class="media-card-bottom"><span class="badge gray">${item.state === 'ready' ? ic('lock') + 'Private' : 'Scanning'}</span><button class="text-button" data-action="media-link" data-id="${e(item.id)}" ${item.state === 'ready' ? '' : 'disabled'}>Get link ${ic('arrowUpRight')}</button></div></div></article>`).join('') || '<div class="no-results">No files in this bucket yet.</div>';
    if (cards) cards.innerHTML = `<div class="summary-card"><span>${ic('folder')}Your files</span><strong>${usable.length}</strong><p>Documents &amp; images</p></div><div class="summary-card"><span>${ic('drive')}Storage used</span><strong>${e(humanBytes(usable.reduce((total, item) => total + (item.bytes || 0), 0)))}</strong><p>Private bucket storage</p></div><div class="summary-card"><span>${ic('lock')}Default access</span><strong style="font-size:22px">Private</strong><p>Share using expiring tokens</p></div>`;
    if (pills) text(pills, `All files ${usable.length}`);
    if (zone && !zone.dataset.liveBound) { zone.dataset.liveBound = '1'; zone.addEventListener('click', () => storedInput.click()); }
    const search = main.querySelector('#media-search'); if (search && !search.dataset.liveBound) { search.dataset.liveBound = '1'; search.addEventListener('input', () => { native.ui.mediaSearch = search.value; decorateStored(); }); }
  }
  async function storageAccessModal(bucketId) {
    const buckets = (context.data.buckets || []).filter(bucket => !bucket.revokedAt);
    if (!buckets.length) { native.setModal('Stored files API access', 'This server keeps private documents and media in project buckets.', '<p class="small muted">No stored-files buckets exist yet. Open Stored files and upload the first protected file to create one.</p>', '<button class="button ghost" type="button" data-action="close-modal">Close</button>', true); return; }
    const bucket = buckets.find(item => item.id === bucketId) || buckets[0];
    const credentials = await context.request(`/storage/${bucket.id}/credentials`);
    native.setModal('Stored files API access', `Application credentials are scoped to the "${bucket.name}" bucket only.`, `<div class="storage-api-keys">${credentials.map(key => `<div class="storage-api-key"><div><strong>${e(key.name)}</strong><small>${e((key.permissions || []).join(' · '))} · ${key.revokedAt ? 'Revoked' : 'Active'}</small></div>${key.revokedAt ? '<span class="badge gray">Revoked</span>' : `<button class="button ghost small" data-action="storage-revoke" data-id="${e(key.id)}" data-bucket="${e(bucket.id)}">Revoke</button>`}</div>`).join('') || '<p class="small muted">No API credentials yet.</p>'}</div><form id="storage-key-form" data-bucket="${e(bucket.id)}" style="margin-top:22px"><div class="field"><label for="storage-key-name">Credential name</label><input id="storage-key-name" name="name" placeholder="My backend" maxlength="60" required></div><div class="db-privilege-grid"><label><input type="checkbox" name="permissions" value="read" checked><span><strong>Read files</strong><small>Download and create temporary links</small></span></label><label><input type="checkbox" name="permissions" value="write"><span><strong>Upload files</strong><small>Add files to protected storage</small></span></label></div><div class="info-strip neutral">${ic('lock')}Credentials authenticate against the private storage API for this bucket only.</div><div id="storage-key-output" aria-live="polite"></div></form>`, '<button class="button ghost" type="button" data-action="close-modal">Close</button><button class="button primary" form="storage-key-form" type="submit">Create credential</button>', true);
  }
  async function mediaLinkModal(objectId) {
    const bucketId = storedObjects.get('_bucket'); if (!bucketId) throw Error('Open Stored files before requesting a link.');
    native.setModal('Create an access link', 'Share a private file with a short-lived link.', `<form id="media-link-form" data-id="${e(objectId)}" data-bucket="${e(bucketId)}"><div class="info-strip" style="margin:0 0 20px">${ic('lock')}Files are private. An access token gives temporary access to a single-use link.</div><div class="field"><label for="link-expiry">Link expires in</label><select id="link-expiry" name="expiry"><option value="60">60 seconds</option><option value="300" selected>5 minutes</option><option value="900">15 minutes</option></select></div><p class="mini-note">The server issues a real single-use token and the link stops working after the first download or when it expires.</p><div id="token-output" class="token-output" aria-live="polite"></div></form>`, '<button class="button ghost" type="button" data-action="close-modal">Cancel</button><button type="submit" form="media-link-form" class="button primary">' + ic('key') + 'Generate link</button>', true);
  }
  function decorateWizard() {
    if (!context || !modal.open) return;
    const wizard = native.wizard();
    for (const archive of native.state.fileManager.entries.filter(entry => entry.kind === 'archive')) if (!archive.archive.resourceId && !archives.has(archive.id) && managerFile) {
      const pending = { file: managerFile }; archives.set(archive.id, pending);
      pending.promise = (async () => { const project = sourceApp(fs.parent(archive.path)), id = project?.projectId || await projectId(), saved = await context.request('/file-archives?projectId=' + encodeURIComponent(id), 'POST', pending.file, { type: 'application/zip', filename: pending.file.name, key: 'fm-archive:' + archive.id }), oldPath = archive.path; archive.archive.resourceId = saved.id; archive.path = fs.ROOT + '/' + saved.id + '.zip'; context.data.archives.push(saved); modal.querySelectorAll('[data-action="copy-value"]').forEach(button => { if (button.dataset.value === oldPath) button.dataset.value = archive.path; }); modal.querySelectorAll('.copy-box span').forEach(node => { if (node.textContent === oldPath) text(node, archive.path); }); native.render(); decorateWizard(); return saved; })(); pending.promise.catch(report);
    }
    if (!wizard) { modal.querySelectorAll('.mini-note').forEach(node => { if (node.dataset.liveArchiveNote || /browser|No files have been uploaded/.test(node.textContent)) { node.dataset.liveArchiveNote = '1'; const pending = native.state.fileManager.entries.some(entry => entry.kind === 'archive' && !entry.archive.resourceId); text(node, pending ? 'Uploading the ZIP privately to this server…' : 'The ZIP is saved privately on this server. Extract it to prepare the application folder.'); } }); return; }
    const connect = modal.querySelector('[data-action="wizard-connect"]'); if (connect) text(connect, 'Connect GitHub');
    if (wizard.step === 0 && wizard.source === 'github' && native.state.github) {
      text(modal.querySelector('.source-detection-summary span'), 'Runtime settings are checked from your repository at build time.');
      const line = modal.querySelector('.connected-line'); if (line?.childNodes[1]?.nodeType === 3) line.childNodes[1].nodeValue = ' GitHub App installation ';
      const branches = branchLists.get(wizard.repo), select = $('deploy-branch');
      if (select && branches) { const value = JSON.stringify(branches); if (select.dataset.liveBranches !== value) { select.innerHTML = branches.map(name => `<option ${name === wizard.branch ? 'selected' : ''}>${e(name)}</option>`).join(''); select.dataset.liveBranches = value; } }
      if (!branchLists.has(wizard.repo) && wizard.repo) { branchLists.set(wizard.repo, []); context.request('/integrations/github/branches?repository=' + encodeURIComponent(wizard.repo)).then(values => { branchLists.set(wizard.repo, values.map(item => typeof item === 'string' ? item : item.name)); decorateWizard(); }).catch(error => errorIn(modal.querySelector('.wizard-body'), error)); }
    }
    modal.querySelectorAll('.mini-note').forEach(node => { const value = node.textContent; if (/Sample repositories/.test(value)) text(node, 'Only repositories granted to your GitHub App installation are listed.'); else if (/inspected in this browser/.test(value)) text(node, 'The ZIP is inspected here, then uploaded to this VPS when you deploy.'); else if (/Example URLs and SSL/.test(value)) text(node, 'A custom domain must point to this VPS. Without a domain, the verified release remains private.'); else if (/simulates the deployment/.test(value)) text(node, 'Deploying queues a real build. The current release remains active until the candidate passes its health check.'); });
    if (wizard.step === 2) {
      text(modal.querySelector('.automatic-url-intro h3'), 'Choose your application address.');
      text(modal.querySelector('.automatic-url-intro p'), 'Connect a custom domain, or prepare a private release first.');
      const suffix = modal.querySelector('.url-prefix-input span'); text(suffix, '.apps.your-domain');
      const help = $('deploy-prefix')?.closest('.field')?.querySelector('small'); text(help, 'Automatic application domains are not configured on this server.');
      text($('automatic-url-preview'), wizard.customEnabled && wizard.customDomain ? 'https://' + wizard.customDomain : 'Private release until a domain is connected');
      text(modal.querySelector('.automatic-url-preview .badge'), 'Verification required');
    }
    if (wizard.step === 3) modal.querySelectorAll('.review-box .detail-row').forEach(row => { const name = row.querySelector('span')?.textContent; if (name === 'App URL') text(row.querySelector('strong'), wizard.customEnabled ? 'https://' + wizard.customDomain : 'Private release'); if (name === 'SSL') text(row.querySelector('strong'), wizard.customEnabled ? 'Verified before publication' : 'No public address'); });
  }
  async function directory(path, repaint = true) {
    if (path === fs.ROOT) { native.ui.filePath = path; if (repaint) native.render(); return; }
    const app = sourceApp(path); if (!app) throw Error('Choose a managed application workspace.');
    const listing = await context.request(`/applications/${app.id}/files?path=${encodeURIComponent(relative(app, path))}`);
    if (!listing.entries) throw Error('Choose a folder.');
    const entries = native.state.fileManager.entries.filter(entry => fs.parent(entry.path) !== path || entry.path === path);
    for (const item of listing.entries) entries.push({ id: app.id + ':' + path + '/' + item.name, kind: item.kind === 'directory' ? 'folder' : 'file', name: item.name, path: path + '/' + item.name, modified: item.modifiedAt || app.updatedAt, size: item.bytes || 0 });
    native.state.fileManager.entries = entries;
    if (listing.entries.some(item => item.name === 'package.json')) {
      try { const response = await context.request(`/applications/${app.id}/files?path=${encodeURIComponent(relative(app, path + '/package.json'))}`), pkg = JSON.parse(response.content), names = listing.entries.map(item => item.name), startup = pkg.main || (names.includes('server.js') ? 'server.js' : 'index.js'); const folder = fs.get(native.state.fileManager, path); folder.project = { name: pkg.name || app.name, framework: pkg.dependencies?.next || pkg.devDependencies?.next ? 'Next.js' : 'Node.js', nodeVersion: /^\^?22/.test(pkg.engines?.node || '') ? '22.x' : '24.x', rootFolder: path, startMethod: pkg.scripts?.start ? 'command' : 'file', startCommand: pkg.scripts?.start ? 'npm start' : 'node ' + startup, startupFile: startup, files: [...names, startup] }; } catch { const folder = fs.get(native.state.fileManager, path); if (folder) folder.projectError = 'The package.json file could not be read. Check it before deploying.'; }
    }
    native.ui.filePath = path; if (repaint) native.render();
  }
  async function github() {
    const outcome = await context.request('/integrations/github/manifest', 'POST', {}), element = document.createElement('form'), input = document.createElement('input'); element.method = 'POST'; element.action = outcome.action; element.target = '_blank'; input.type = 'hidden'; input.name = 'manifest'; input.value = JSON.stringify(outcome.manifest); element.append(input); document.body.append(element); element.submit(); element.remove();
  }
  function progress(job, appId, kind = 'Deployment') {
    clearTimeout(operationTimer);
    const terminal = ['succeeded', 'failed', 'blocked', 'canceled', 'recovery_required'].includes(job.state), success = job.state === 'succeeded';
    const stages = kind === 'Deployment' ? ['Prepare source', 'Build image', 'Start container', 'Verify publication'] : ['Assign application', 'Run in container', 'Observe exit code'];
    native.setModal(success ? kind + ' complete' : terminal ? kind + ' needs attention' : kind + ' in progress', success ? 'The server verified this release.' : 'Observed server operation · ' + job.state.replaceAll('_', ' '), `<div class="deploy-stage-list">${stages.map((name, index) => `<div class="deploy-stage ${success ? 'done' : !terminal && index === 0 ? 'running' : ''}">${ic(success ? 'check' : 'clock')}<span>${name}</span></div>`).join('')}</div><div class="progress-track"><span style="width:${success ? 100 : 0}%"></span></div><div class="deploy-current-status" aria-live="polite"><pre class="terminal-content">${e((job.logs || []).map(line => line.message).join('\n') || 'Waiting for the server worker…')}</pre></div>${job.error ? `<p class="field-error" role="alert">${e(job.error)}</p>` : ''}${success ? `<div class="review-box"><div class="detail-row"><span>Application URL</span><strong>${e(job.result?.url || 'Private release · no public hostname')}</strong></div></div>` : ''}`, terminal ? (success && job.result?.url ? `<a class="button" href="${e(job.result.url)}" target="_blank" rel="noopener noreferrer">Open application ${ic('external')}</a>` : '') + actionButton('Manage application', 'manage-app', appId) : actionButton('Close', 'close-operation', '', 'ghost'), true);
    if (!terminal) operationTimer = setTimeout(async () => { try { const value = await context.request('/operations/' + job.id); if (modal.open) progress(value, appId); if (['succeeded', 'failed', 'blocked', 'canceled', 'recovery_required'].includes(value.state)) await context.refresh(); } catch (error) { report(error); } }, 1000);
  }
  async function deploy(existingId) {
    const wizard = native.wizard(); if (wizard) native.captureWizard();
    const settings = wizard || native.state.apps.find(app => app.id === existingId); if (!settings) throw Error('Open an application or deployment wizard.');
    const key = settings._requestKey ||= 'ui-deployment:' + crypto.randomUUID();
    let app = context.data.apps.find(value => value.id === (existingId || settings.updateId || settings._draftId));
    if (!app && settings.source === 'folder') app = sourceApp(settings.serverPath || settings.rootFolder);
    if (app && settings._projectId && app.projectId !== settings._projectId) throw Error('Choose a folder from this project.');
    if (!app) { app = await createDraft(settings.name, key + ':application', settings._projectId); settings._draftId = app.id; }
    app = await context.request('/applications/' + app.id);
    const folder = settings.source === 'folder' ? settings.serverPath || settings.rootFolder : null;
    if (folder && sourceApp(folder)?.id !== app.id) throw Error('Choose the prepared folder belonging to this application.');
    const hostname = wizard ? settings.customEnabled ? settings.customDomain : app.hostname || null : app.hostname || null;
    if (wizard) {
      app = await context.request('/applications/' + app.id, 'PATCH', { expectedRevision: app.configRevision, name: settings.name, framework: 'node', detectedFramework: settings.framework === 'Next.js' ? 'Next.js' : 'Node.js', rootDirectory: folder ? '.' : settings.rootFolder || '.', ...(folder ? { folderPath: relative(app, folder) } : {}), nodeVersion: (settings.nodeVersion || '24.x').split('.')[0], buildMode: settings.buildMode || 'auto', startCommand: settings.startMethod === 'file' ? 'node ' + settings.startupFile : settings.startCommand || 'npm start', port: Number(settings.env.find(item => item.key === 'PORT')?.value || app.port || 3000), hostname, source: settings.source === 'github' ? { kind: 'github', repository: settings.repo, branch: settings.branch, autoDeploy: settings.autoDeploy } : { kind: settings.source } });
      for (const variable of settings.env || []) if (variable.key && variable.value !== '••••••••') app = await context.request(`/applications/${app.id}/environment`, 'PUT', { expectedRevision: app.configRevision, key: variable.key, value: variable.value });
    }
    let source;
    if (settings.source === 'zip' && wizard) { if (!zipFile) throw Error('Choose the ZIP again before deploying.'); source = await context.request(`/applications/${app.id}/sources`, 'POST', zipFile, { key: key + ':source', type: 'application/zip', filename: zipFile.name }); }
    else if (folder) source = await context.request(`/applications/${app.id}/sources/folder`, 'POST', { path: relative(app, folder) }, { key: key + ':source' });
    else if (settings.source !== 'github') { const sources = await context.request(`/applications/${app.id}/sources`); source = sources.at(-1); if (!source) throw Error('Upload a source ZIP first.'); }
    const job = await context.request(`/applications/${app.id}/deployments`, 'POST', { expectedRevision: app.configRevision, ...(source ? { sourceId: source.id } : {}) }, { key: key + ':deploy' });
    native.resetWizard(); zipFile = null; await context.refresh(); progress(job, app.id);
  }
  async function extract(form, values) {
    const entry = native.state.fileManager.entries.find(entry => entry.id === form.dataset.id), pending = archives.get(form.dataset.id), saved = pending?.promise ? await pending.promise : null, artifact = saved?.id || entry?.archive?.resourceId; if (!artifact) throw Error('Wait for the ZIP upload to complete, or upload it again.');
    const roots = entry?.archive?.projects.map(project => project.root) || [];
    let app = sourceApp(values.path), path;
    if (app) path = relative(app, values.path); else { app = await createDraft(fs.name(values.path)); path = 'project'; }
    await context.request(`/applications/${app.id}/files/archive?path=${encodeURIComponent(path)}&artifact=${encodeURIComponent(artifact)}`, 'POST', {}); archives.delete(form.dataset.id); managerFile = null;
    await context.refresh(); const destination = app.workspacePath + '/' + path; await directory(app.workspacePath, false); await directory(destination, false); const projects = [];
    for (const root of roots) { const folder = root === '.' ? destination : destination + '/' + root; await directory(folder, false); if (fs.get(native.state.fileManager, folder)?.project) projects.push(folder); }
    native.ui.filePath = destination; native.render(); native.closeModal();
    native.setModal('Your files are ready', 'Choose the application folder and give it a home.', `<p class="small muted" style="margin-bottom:17px">Your files were extracted on this server.</p>${projects.map(folder => `<div class="fm-ready-project"><div><span class="badge">${ic('check')}Application folder</span><p>${e(folder)}</p></div><div>${actionButton('Copy path', 'copy-path', folder, '')}${actionButton('Create application', 'deploy-folder', folder)}</div></div>`).join('') || '<div class="info-strip neutral">No readable package.json was found. Browse the extracted files before deploying.</div>'}`, actionButton('View folder', 'view-folder', destination, 'ghost'), true);
  }
  async function editFile(path) { const app = sourceApp(path); if (!app) throw Error('Choose a managed project file.'); const response = await context.request(`/applications/${app.id}/files?path=${encodeURIComponent(relative(app, path))}`); native.setModal('Edit ' + fs.name(path), 'Save the source file, then deploy a new snapshot to update the running application.', `<form id="live-project-file" data-path="${e(path)}"><div class="field"><label for="live-file-contents">File contents</label><textarea id="live-file-contents" name="content" rows="18" class="mono" spellcheck="false">${e(response.content)}</textarea></div></form>`, '<button class="button primary" type="submit" form="live-project-file">Save file</button>', true); }
  async function rollbackConfirm(jobId) {
    const entry = native.state.deployments.find(item => item.id === jobId);
    if (!entry?.sourceId) throw Error('This deployment has no source snapshot to roll back to.');
    const app = await context.request('/applications/' + entry.appId);
    native.setModal('Roll back to this deployment?', 'A new deployment job rebuilds this exact source. The current release keeps serving until the candidate passes its health check.', `<form id="rollback-form" data-id="${e(entry.id)}"><div class="review-box"><div class="detail-row"><span>Application</span><strong>${e(entry.app)}</strong></div><div class="detail-row"><span>Source snapshot</span><strong class="mono">${e(entry.sourceId)}</strong></div><div class="detail-row"><span>Deployed</span><strong>${e(entry.time)}</strong></div></div><p class="mini-note">Public routes follow the active release automatically after the rollback passes verification.</p></form>`, '<button class="button ghost" type="button" data-action="close-modal">Cancel</button><button class="button primary" type="submit" form="rollback-form">Roll back</button>', true);
  }
  async function mfaFlow() {
    const status = context.data.mfa || { enabled: false };
    native.setModal(status.enabled ? 'Disable authenticator MFA?' : 'Set up authenticator MFA', status.enabled ? 'Disabling requires your administrator password and a current authenticator or recovery code.' : 'Enter your administrator password to begin authenticator enrollment.', `<form id="mfa-settings-form"><div class="field"><label for="mfa-password">Administrator password</label><input id="mfa-password" name="password" type="password" required autocomplete="current-password"></div>${status.enabled ? '<div class="field"><label for="mfa-code">Authenticator or recovery code</label><input id="mfa-code" name="code" required inputmode="numeric"></div>' : ''}</form>`, '<button class="button ghost" type="button" data-action="close-modal">Cancel</button><button class="button primary" type="submit" form="mfa-settings-form">' + (status.enabled ? 'Disable MFA' : 'Begin enrollment') + '</button>', true);
  }
  async function runCron(jobId) {
    const entry = native.state.jobs.find(item => item.id === jobId); if (!entry) return;
    const job = await context.request(`/cron-jobs/${jobId}/run`, 'POST', {});
    await context.refresh(); progress(job, entry.applicationId, 'Cron job');
  }
  function restoreSnapshotConfirm(snapshotId) {
    native.setModal('Restore this snapshot?', 'The application files on the server are replaced with this snapshot. A safety snapshot of the current files is taken first.', `<form id="restore-snapshot-form" data-id="${e(snapshotId)}"><div class="review-box"><div class="detail-row"><span>Snapshot</span><strong class="mono">${e(snapshotId)}</strong></div></div><p class="mini-note">After restoring, redeploy the application to serve the restored files.</p></form>`, '<button class="button ghost" type="button" data-action="close-modal">Cancel</button><button class="button primary" type="submit" form="restore-snapshot-form">Restore snapshot</button>', true);
  }
  async function click(action, target) {
    const id = target.dataset.id;
    if (action === 'website-create') {
      native.setModal('Create website', 'Provisioning wires nginx, PHP, SSL and — for WordPress — a managed database together.', `<form id="website-create-form"><div class="field"><label for="website-name">Website name</label><input id="website-name" name="name" required placeholder="company-site" pattern="[a-z0-9][a-z0-9-]{1,39}"><small>Lowercase letters, numbers and dashes. Files live under websites/&lt;name&gt; on the server.</small></div><div class="field"><label for="website-type">Hosting type</label><select id="website-type" name="type"><option value="php">PHP website — nginx + PHP-FPM</option><option value="static">Static website — nginx</option><option value="wordpress">WordPress — guided installer + MySQL</option></select></div><div class="field"><label for="website-php">PHP version</label><select id="website-php" name="phpVersion"><option>8.3</option><option>8.2</option><option>8.4</option></select></div><div id="website-wordpress-fields"></div><div class="field"><label for="website-host">Hostname (optional)</label><input id="website-host" name="hostname" placeholder="www.example.com" spellcheck="false"><small>Must point at this VPS. A Let\u2019s Encrypt certificate is issued before the site goes live.</small></div><div class="field"><label for="website-docroot">Document root (optional)</label><input id="website-docroot" name="documentRoot" placeholder="public"></div></form>`, `${actionButton('Cancel', 'close-operation', '', 'ghost')}<button class="button primary" type="submit" form="website-create-form">Create website</button>`, true);
      document.getElementById('website-type')?.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    if (action === 'website-restart') { watch(await context.request(`/websites/${id}/restart`, 'POST', {}), 'Restart website'); return true; }
    if (action === 'website-new-file') { native.setModal('New website file', 'Creates a file at the top of the document root.', `<form id="website-file-form" data-id="${e(id)}"><div class="field"><label for="wf-path">File name</label><input id="wf-path" name="path" required placeholder="index.html"></div><div class="field"><label for="wf-content">Contents</label><textarea id="wf-content" name="content" rows="14" class="mono" spellcheck="false"></textarea></div></form>`, `${actionButton('Cancel', 'close-operation', '', 'ghost')}<button class="button primary" type="submit" form="website-file-form">Save file</button>`, true); return true; }
    if (action === 'edit-website-file') { const response = await context.request(`/websites/${id}/files?path=${encodeURIComponent(target.dataset.path)}`); native.setModal('Edit ' + target.dataset.path, 'nginx serves the saved content immediately.', `<form id="website-file-form" data-id="${e(id)}" data-path="${e(target.dataset.path)}"><div class="field"><label for="wf-content">File contents</label><textarea id="wf-content" name="content" rows="18" class="mono" spellcheck="false">${e(response.content)}</textarea></div></form>`, `${actionButton('Cancel', 'close-operation', '', 'ghost')}<button class="button primary" type="submit" form="website-file-form">Save file</button>`, true); return true; }
    if (action === 'website-delete-file') { await context.request(`/websites/${id}/files?path=${encodeURIComponent(target.dataset.path)}`, 'DELETE'); await context.refresh(); native.toast('File moved to the server trash.'); return true; }
    if (action === 'service-install') { watch(await context.request('/services/' + id, 'POST', {}), 'Install service', async () => { native.closeModal(); decorateMain(); }); return true; }
    if (action === 'service-credentials') { const outcome = await context.request(`/services/${id}/credentials`, 'POST', {}); native.setModal('Service credential', 'Copy this value now. It is stored encrypted on the server and revealed only here.', `<div class="copy-box"><span>${e(outcome.credential)}</span><button class="icon-button" data-action="copy-value" data-value="${e(outcome.credential)}" aria-label="Copy credential">${ic('copy')}</button></div><p class="mini-note">${e(outcome.connection || '')}</p>`, actionButton('Done', 'close-operation', '', 'ghost'), true); return true; }
    if (action === 'service-stop' || action === 'service-start') { watch(await context.request(`/services/${id}/${action === 'service-stop' ? 'stop' : 'start'}`, 'POST', {}), action === 'service-stop' ? 'Stop service' : 'Start service'); return true; }
    if (action === 'service-publish') { const service = (context.data.services?.installed || []).find(item => item.id === id); native.setModal(service?.hostname ? 'Service domain' : 'Publish service', 'Publishes a verified HTTPS route with an automatic certificate for this service.', `<form id="service-publish-form" data-id="${e(id)}"><div class="field"><label for="service-hostname">Hostname</label><input id="service-hostname" name="hostname" value="${e(service?.hostname || '')}" placeholder="n8n.example.com" spellcheck="false"><small>Leave empty to detach the current hostname. The hostname must point at this VPS.</small></div></form>`, `${actionButton('Cancel', 'close-operation', '', 'ghost')}<button class="button primary" type="submit" form="service-publish-form">Apply</button>`, true); return true; }
    if (action === 'service-uninstall') { const service = (context.data.services?.installed || []).find(item => item.id === id); native.setModal('Remove ' + (service?.name || 'service') + '?', 'The container is removed; its data volume is kept for safety.', `<form id="service-uninstall-form" data-id="${e(id)}" data-name="${e(service?.name || '')}"><div class="field"><label for="service-confirm">Type ${e(service?.name || '')} to confirm</label><input id="service-confirm" name="confirm" autocomplete="off" required></div></form>`, `${actionButton('Cancel', 'close-operation', '', 'ghost')}<button class="button danger" type="submit" form="service-uninstall-form">Remove service</button>`, true); return true; }
    if (action === 'wizard-deploy' || action === 'redeploy') { await deploy(action === 'redeploy' ? id : null); return true; }
    if (['app-start', 'app-stop', 'app-restart'].includes(action)) { const job = await context.request(`/applications/${id}/${action === 'app-stop' ? 'stop' : 'restart'}`, 'POST', {}); await context.refresh(); progress(job, id); return true; }
    if (action === 'wizard-connect' || action === 'github-toggle') { await github(); return true; }
    if (action === 'fm-open') { await directory(target.dataset.path); return true; }
    if (action === 'fm-new-app' || action === 'select-server-folder' || action === 'select-server-path') { const path = target.dataset.path || $('server-root-path')?.value; if (path) { await directory(path, false); if (action === 'fm-new-app') { native.startWizard(); native.wizard().source = 'folder'; native.selectServerFolder(path); } else native.selectServerFolder(path); } return true; }
    if (action === 'sample-project') { zipFile = native.sampleProjectFile(); return false; }
    if (action === 'fm-sample') { managerFile = native.sampleProjectFile(); return false; }
    if (action === 'reveal-env') { native.toast('Values remain protected. Replace a variable to change it.'); return true; }
    if (action === 'remove-env') { let app = await context.request('/applications/' + id); const variable = native.state.apps.find(value => value.id === id)?.env[Number(target.dataset.index)]; if (variable) await context.request(`/applications/${id}/environment`, 'PUT', { expectedRevision: app.configRevision, key: variable.key, remove: true }); await context.refresh(); return true; }
    if (action === 'logout' || action === 'profile') { await context.request('/session', 'DELETE'); location.reload(); return true; }
    if (action === 'revoke-session') { await context.request('/sessions/' + id, 'DELETE'); await context.refresh(); decorateMain(); native.toast('Session revoked.'); return true; }
    if (action === 'save-resource-alerts') { const read = name => Number(document.getElementById(name)?.value); await context.request('/preferences', 'PUT', { resourceAlerts: { cpu: read('alert-cpu'), memory: read('alert-memory'), disk: read('alert-disk') } }); await context.refresh(); native.toast('Alert thresholds saved.'); return true; }
    if (action === 'mfa-setup') { await mfaFlow(); return true; }
    if (action === 'new-project') { native.setModal('Create a project', 'Group a full-stack effort — frontend, backend, databases and storage — into one project.', `<form id="new-project-form"><div class="field"><label for="new-project-name">Project name</label><input id="new-project-name" name="name" placeholder="Fullstack store" maxlength="60" required></div></form>`, '<button class="button ghost" type="button" data-action="close-modal">Cancel</button><button class="button primary" type="submit" form="new-project-form">Create project</button>', true); return true; }
    if (action === 'api-token-revoke') { await context.request('/tokens/' + id, 'DELETE'); await context.refresh(); return true; }
    if (action === 'toggle-cron') { const entry = native.state.jobs.find(item => item.id === id); if (!entry?.app) { native.toast('Assign an application before enabling this job.', 'error'); return true; } await context.request('/cron-jobs/' + id, 'PATCH', { enabled: !entry.enabled }); await context.refresh(); return true; }
    if (action === 'run-cron') { await runCron(id); return true; }
    if (action === 'delete-cron') { await context.request('/cron-jobs/' + id, 'DELETE'); await context.refresh(); native.toast('Cron job removed.'); return true; }
    if (action === 'mail-open') { window.open('/mail', '_blank', 'noopener'); return true; }
    if (action === 'dns-apply-change') { const draft = native.dnsDraft(); if (!draft) return true; const zoneId = draft.kind === 'remove' ? native.state.dns.find(item => item.id === draft.recordId)?.zoneId : draft.record?.zoneId; if (!zoneId) throw Error('Choose the zone for this record first.'); if (draft.kind === 'remove') await context.request(`/domains/${zoneId}/records/${draft.recordId}`, 'DELETE'); else await context.request('/domains/' + zoneId + '/records' + (draft.recordId ? '/' + draft.recordId : ''), draft.recordId ? 'PUT' : 'POST', { type: draft.record.type, name: draft.record.name, value: draft.record.value, ttl: draft.record.ttl }); await context.refresh(); native.closeModal(); native.toast('DNS change saved. The zone publishes now.'); return true; }
    if (action === 'storage-api') { await storageAccessModal(storedObjects.get('_bucket')); return true; }
    if (action === 'storage-revoke') { await context.request(`/storage/${target.dataset.bucket || storedObjects.get('_bucket')}/credentials/${id}`, 'DELETE'); await storageAccessModal(target.dataset.bucket || storedObjects.get('_bucket')); native.toast('Storage credential revoked.'); return true; }
    if (action === 'media-link') { await mediaLinkModal(id); return true; }
    return false;
  }
  const handled = new Set(['new-app', 'wizard-deploy', 'redeploy', 'app-start', 'app-stop', 'app-restart', 'wizard-connect', 'github-toggle', 'fm-open', 'fm-new-app', 'select-server-folder', 'select-server-path', 'sample-project', 'fm-sample', 'reveal-env', 'remove-env', 'logout', 'api-token-revoke', 'toggle-cron', 'run-cron', 'delete-cron', 'mail-open', 'profile', 'revoke-session', 'save-resource-alerts', 'mfa-setup', 'new-project', 'dns-apply-change', 'storage-api', 'storage-revoke', 'media-link']);
  document.addEventListener('click', event => {
    if (!context) return; const live = event.target.closest?.('[data-live-action]');
    if (live) { event.preventDefault(); event.stopImmediatePropagation(); const action = live.dataset.liveAction; (async () => { if (action === 'create-project') createProjectDialog(); else if (action === 'project-new-app') { const project = activeProject(); if (project) startProjectApplication(project); } else if (action === 'edit-file') await editFile(live.dataset.id); else if (action === 'copy-path') await navigator.clipboard.writeText(live.dataset.id); else if (action === 'rollback-deploy') await rollbackConfirm(live.dataset.id); else if (action === 'create-snapshot') { await context.request('/snapshots', 'POST', { applicationId: live.dataset.id }); await context.refresh(); decorateMain(); native.toast('Snapshot created.'); } else if (action === 'restore-snapshot') restoreSnapshotConfirm(live.dataset.id); else if (action === 'close-operation') { clearTimeout(operationTimer); native.closeModal(); } else if (action === 'manage-app') { native.closeModal(); location.hash = '#applications/' + live.dataset.id; } else if (action === 'view-folder') { native.closeModal(); native.openManagedFolder(live.dataset.id); } else if (action === 'deploy-folder') { native.closeModal(); await directory(live.dataset.id, false); native.startWizard(); native.wizard().source = 'folder'; native.selectServerFolder(live.dataset.id); } else await click(action, live); })().catch(report); return; }
    const target = event.target.closest?.('[data-action]'); if (!target) return; const action = target.dataset.action;
    if (['new-app', 'sample-project', 'fm-sample'].includes(action)) { if (action === 'new-app') { event.preventDefault(); event.stopImmediatePropagation(); const project = activeProject(); if (project) startProjectApplication(project); else location.hash = '#projects'; return; } if (action === 'sample-project') zipFile = native.sampleProjectFile(); if (action === 'fm-sample') managerFile = native.sampleProjectFile(); return; }
    if (!handled.has(action) && !/confirm-|^dns-delete|^cron-toggle|^storage-revoke|^app-delete|^sample-request/.test(action)) return;
    event.preventDefault(); event.stopImmediatePropagation(); if (operating) return; operating = true;
    if (action === 'wizard-deploy') { native.setBusy(true); target.disabled = true; const close = modal.querySelector('.modal-close'); if (close) close.disabled = true; }
    Promise.resolve(click(action, target)).catch(error => errorIn(modal.open ? modal.querySelector('.modal-body') : null, error)).finally(() => { operating = false; native.setBusy(false); if (target.isConnected) target.disabled = false; const close = modal.querySelector('.modal-close'); if (close) close.disabled = false; decorateWizard(); });
  }, true);
  document.addEventListener('submit', event => {
    if (!context) return; const form = event.target; if (form.matches('[data-platform-form]')) return;
    if (['global-search-form'].includes(form.id)) return;
    event.preventDefault(); event.stopImmediatePropagation(); if (operating) return; operating = true; const values = Object.fromEntries(new FormData(form));
    (async () => {
      if (form.id === 'live-create-project') {
        const submit = modal.querySelector('[form="live-create-project"]'), name = values.name.trim();
        submit.setAttribute('aria-busy', 'true');
        submit.setAttribute('aria-disabled', 'true');
        submit.textContent = 'Creating…';
        if (form.dataset.requestName !== name) {
          form.dataset.requestName = name;
          form.dataset.requestKey = 'ui-project:' + crypto.randomUUID();
        }
        try {
          const project = await context.request('/projects', 'POST', { name }, { key: form.dataset.requestKey });
          if (!context.data.projects.some(item => item.id === project.id)) context.data.projects.push(project);
          native.closeModal(); location.hash = projectPath(project.id);
        } finally {
          submit.removeAttribute('aria-busy'); submit.removeAttribute('aria-disabled'); submit.textContent = 'Create project';
        }
      }
      else if (form.id === 'fm-address-form') await directory(values.path);
      else if (form.id === 'fm-extract-form') await extract(form, values);
      else if (form.id === 'fm-folder-form') { const parent = form.dataset.parent || native.ui.filePath; if (parent === fs.ROOT) { const app = await createDraft(values.name); await context.refresh(); await directory(app.workspacePath); } else { const app = sourceApp(parent); await context.request(`/applications/${app.id}/files`, 'PUT', { path: relative(app, parent + '/' + values.name), directory: true }); await directory(parent); } native.closeModal(); }
      else if (form.id === 'live-project-file') { const app = sourceApp(form.dataset.path); await context.request(`/applications/${app.id}/files`, 'PUT', { path: relative(app, form.dataset.path), content: values.content }); native.closeModal(); await directory(fs.parent(form.dataset.path)); }
      else if (form.id === 'env-form') { const app = await context.request('/applications/' + form.dataset.id); await context.request(`/applications/${app.id}/environment`, 'PUT', { expectedRevision: app.configRevision, key: values.key, value: values.value }); form.reset(); native.closeModal(); await context.refresh(); }
      else if (form.id === 'api-token-form') { if (context.data.projects.length > 1) throw Error('Several projects exist. Create the token from the platform console instead, where its project scope is chosen explicitly, so it is not silently narrowed to one project.'); const outcome = await context.request('/tokens', 'POST', { name: values.name, days: Number(values.days), scopes: new FormData(form).getAll('scopes'), projectIds: [await projectId()] }); native.setModal('API token created', 'Copy this token now. It will not be displayed again.', `<div class="api-token-output" data-ephemeral-token><div class="copy-box"><span>${e(outcome.token)}</span><button class="icon-button" data-action="copy-value" data-value="${e(outcome.token)}" aria-label="Copy API token">${ic('copy')}</button></div><p class="mini-note">${e(outcome.credential.scopes.join(' · '))}</p></div>`, '<button class="button primary" data-action="close-modal">Done</button>'); await context.refresh(); }
      else if (form.id === 'runtime-settings') { const app = await context.request('/applications/' + form.dataset.id); await context.request('/applications/' + app.id, 'PATCH', { expectedRevision: app.configRevision, nodeVersion: (values.nodeVersion || '24.x').split('.')[0], startCommand: values.startMethod === 'file' ? 'node ' + values.startupFile : values.startCommand, ...(app.source.kind === 'folder' ? { folderPath: relative(app, values.rootFolder), rootDirectory: '.' } : { rootDirectory: values.rootFolder }) }); native.closeModal(); await context.refresh(); }
      else if (['app-general-form', 'app-policy-form', 'app-settings'].includes(form.id)) { const app = await context.request('/applications/' + form.dataset.id); await context.request('/applications/' + app.id, 'PATCH', { expectedRevision: app.configRevision, ...(form.id === 'app-general-form' ? { name: values.name } : form.id === 'app-settings' ? { source: { kind: 'github', repository: values.repo, branch: values.branch, autoDeploy: !!values.autoDeploy } } : { port: Number(values.port), healthPath: values.healthPath, memoryMB: Number(values.memoryMB), restartOnFailure: values.restartOnFailure === 'on' }) }); await context.refresh(); native.toast('Application settings saved.'); }
      else if (form.id === 'app-delete-form') {
        const confirmation = String(values.confirmation || '').trim();
        await context.request('/applications/' + form.dataset.id + '?confirm=' + encodeURIComponent(confirmation), 'DELETE');
        native.closeModal(); await context.refresh(); native.toast('Application deleted. Containers, images, sources and its default address were reclaimed.');
        location.hash = '#applications';
      }
      else if (form.id === 'rollback-form') {
        const entry = native.state.deployments.find(item => item.id === form.dataset.id);
        if (!entry?.sourceId) throw Error('This deployment has no source snapshot to roll back to.');
        const app = await context.request('/applications/' + entry.appId);
        const job = await context.request(`/applications/${entry.appId}/deployments`, 'POST', { expectedRevision: app.configRevision, sourceId: entry.sourceId }, { key: 'ui-rollback:' + crypto.randomUUID() });
        native.closeModal(); await context.refresh(); progress(job, entry.appId);
      }
      else if (form.id === 'new-cron-form') {
        const app = native.state.apps.find(item => item.name === values.app); if (!app) throw Error('Create an application before scheduling jobs for it.');
        const job = await context.request('/cron-jobs', 'POST', { name: values.name, applicationId: app.id, command: values.command, schedule: values.schedule });
        native.closeModal(); await context.refresh(); native.toast('Scheduled "' + job.name + '" — it runs in the ' + app.name + ' container (UTC).');
      }
      else if (form.id === 'storage-key-form') {
        const outcome = await context.request(`/storage/${form.dataset.bucket}/credentials`, 'POST', { name: values.name, permissions: new FormData(form).getAll('permissions') });
        native.setModal('Credential created', 'Copy this token now. It will not be displayed again.', `<div class="api-token-output" data-ephemeral-token><div class="copy-box"><span>${e(outcome.token)}</span><button class="icon-button" data-action="copy-value" data-value="${e(outcome.token)}" aria-label="Copy storage credential">${ic('copy')}</button></div><p class="mini-note">Send it as the Bearer token on /api/v1/storage requests — it reaches this bucket only.</p></div>`, '<button class="button primary" data-action="close-modal">Done</button>', true);
        await context.refresh();
      }
      else if (form.id === 'media-link-form') {
        const outcome = await context.request(`/storage/${form.dataset.bucket}/grants`, 'POST', { objectId: form.dataset.id, seconds: Number(values.expiry || 300), singleUse: true });
        native.setModal('Access link ready', 'This single-use link downloads the file once, then stops working.', `<div class="api-token-output" data-ephemeral-token><div class="copy-box"><span>${e(location.origin + outcome.accessPath)}</span><button class="icon-button" data-action="copy-value" data-value="${e(location.origin + outcome.accessPath)}" aria-label="Copy access link">${ic('copy')}</button></div><p class="mini-note">Expires at ${e(new Date(outcome.grant.expiresAt).toLocaleString())}.</p></div>`, '<button class="button primary" data-action="close-modal">Done</button>', true);
      }
      else if (form.id === 'cron-assign-form') { await context.request('/cron-jobs/' + form.dataset.id, 'PATCH', { applicationId: values.appId, enabled: true }); native.closeModal(); await context.refresh(); }
      else if (form.id === 'restore-snapshot-form') {
        const outcome = await context.request('/snapshots/' + form.dataset.id + '/restore', 'POST', {});
        native.closeModal(); await context.refresh(); native.toast('Snapshot restored' + (outcome.safetySnapshot ? ' — the previous files were kept as ' + outcome.safetySnapshot.id.slice(0, 22) + '…' : '') + '. Redeploy to serve the restored files.');
      }
      else if (form.id === 'workspace-general-form') { const preferences = await context.request('/preferences', 'PUT', { general: { workspaceName: values.name } }); native.state.workspace.name = preferences.general.workspaceName; native.toast('Workspace name saved.'); }
      else if (form.id === 'general-preferences-form') {
        const formData = new FormData(form), keys = ['security', 'deployments', 'backups', 'ssl'], notifications = {};
        for (const key of keys) notifications[key] = formData.getAll('notifications').includes(key);
        const preferences = await context.request('/preferences', 'PUT', { general: { displayName: values.displayName, contactEmail: values.contactEmail, timezone: values.timezone, language: values.language, dateFormat: values.dateFormat }, notifications });
        native.state.preferences = { ...native.state.preferences, displayName: preferences.general.displayName, contactEmail: preferences.general.contactEmail || '', timezone: preferences.general.timezone, language: preferences.general.language, dateFormat: preferences.general.dateFormat, notifications: preferences.notifications };
        native.toast('Profile and notification preferences saved on the server.');
      }
      else if (form.id === 'security-preferences-form') {
        const formData = new FormData(form), keys = ['failedLoginAlerts', 'confirmSensitive', 'sslExpiryAlerts'], security = {};
        for (const key of keys) security[key] = formData.getAll('security').includes(key);
        await context.request('/preferences', 'PUT', { security });
        await context.refresh(); native.toast('Security preferences saved on the server.');
      }
      else if (form.id === 'mfa-settings-form') {
        const outcome = context.data.mfa?.enabled ? await context.request('/mfa/disable', 'POST', { password: values.password, code: values.code }) : await context.request('/mfa/enrollment', 'POST', { password: values.password });
        if (outcome.uri) {
          if (!window.qrcode) await new Promise((resolve, reject) => { const script = document.createElement('script'); script.src = '/vendor/qrcode.js'; script.onload = resolve; script.onerror = reject; document.head.append(script); }).catch(() => {});
          let svg = ''; if (window.qrcode) { const qrCode = window.qrcode(0, 'M'); qrCode.addData(outcome.uri, 'Byte'); qrCode.make(); svg = qrCode.createSvgTag({ cellSize: 3, margin: 4 }); }
          native.setModal('Scan with your authenticator', 'Add the entry, then confirm the current code to finish enrollment.', `<div class="live-mfa-qr">${svg}</div><p class="mini-note">Or enter this setup key manually.</p><code class="mono">${e(outcome.secret)}</code><form id="mfa-verify-form"><div class="field"><label for="mfa-verify-code">Current 6-digit code</label><input id="mfa-verify-code" name="code" required inputmode="numeric" autocomplete="one-time-code"></div></form>`, '<button class="button ghost" type="button" data-action="close-modal">Cancel</button><button class="button primary" type="submit" form="mfa-verify-form">Verify and enable</button>', true);
          return;
        }
        context.data.mfa = { enabled: false }; native.closeModal(); await context.refresh(); native.toast('Administrator MFA updated.');
      }
      else if (form.id === 'mfa-verify-form') {
        const outcome = await context.request('/mfa/enable', 'POST', { code: values.code });
        context.data.mfa = { enabled: true, recoveryCodesRemaining: outcome.recoveryCodes.length };
        native.closeModal(); await context.refresh();
        native.setModal('Save your recovery codes', 'Each code works once and is shown only here.', `<pre class="mono">${e(outcome.recoveryCodes.join('\n'))}</pre>`, '<button class="button primary" type="button" data-action="close-modal">Done</button>', true);
      }
      else if (form.id === 'new-project-form') { const project = await context.request('/projects', 'POST', { name: values.name }); native.closeModal(); await context.refresh(); native.toast('Project "' + project.name + '" created — group applications, databases and storage inside it.'); }
      else if (form.id === 'website-create-form') {
        const payload = { name: String(values.name || '').trim(), type: values.type, phpVersion: values.phpVersion, hostname: String(values.hostname || '').trim(), documentRoot: String(values.documentRoot || '').trim() };
        if (values.type === 'wordpress') payload.wordpress = { siteTitle: values.siteTitle, adminUser: values.adminUser, adminEmail: values.adminEmail, adminPassword: values.adminPassword };
        const outcome = await context.request('/websites', 'POST', payload);
        await watch(outcome.operation, 'Provision website', async () => { native.closeModal(); location.hash = '#websites/' + outcome.website.id; });
      }
      else if (form.id === 'website-settings-form') { const outcome = await context.request('/websites/' + form.dataset.id, 'PATCH', { ...(values.phpVersion ? { phpVersion: values.phpVersion } : {}), documentRoot: values.documentRoot, hostname: String(values.hostname || '').trim() || null }); await watch(outcome.operation, 'Apply website settings'); }
      else if (form.id === 'website-wordpress-form') { const outcome = await context.request(`/websites/${form.dataset.id}/wordpress-setup`, 'POST', { adminPassword: values.adminPassword, adminEmail: values.adminEmail }); await watch(outcome, 'Install WordPress', async () => { native.closeModal(); await context.refresh(); decorateMain(); }); }
      else if (form.id === 'website-file-form') { await context.request(`/websites/${form.dataset.id}/files`, 'PUT', { path: form.dataset.path || values.path, content: values.content }); native.closeModal(); await context.refresh(); decorateMain(); native.toast('Saved. nginx serves the new content immediately.'); }
      else if (form.id === 'website-delete-form') { const site = (context.data.websites || []).find(item => item.id === form.dataset.id); if (values.confirm !== site?.name) throw Error('Type the exact website name to confirm deletion.'); const outcome = await context.request('/websites/' + form.dataset.id + '?confirm=' + encodeURIComponent(site.name), 'DELETE'); await watch(outcome, 'Remove website', async () => { native.closeModal(); location.hash = '#websites'; }); }
      else if (form.id === 'service-publish-form') { const outcome = await context.request(`/services/${form.dataset.id}/publish`, 'PUT', { hostname: String(values.hostname || '').trim() }); await watch(outcome, values.hostname ? 'Publish service' : 'Detach service domain', async () => { native.closeModal(); decorateMain(); }); }
      else if (form.id === 'service-uninstall-form') { const service = (context.data.services?.installed || []).find(item => item.id === form.dataset.id); if (values.confirm !== service?.name) throw Error('Type the exact service name to confirm.'); const outcome = await context.request('/services/' + form.dataset.id + '?confirm=' + encodeURIComponent(service.name), 'DELETE'); await watch(outcome, 'Remove service', async () => { native.closeModal(); decorateMain(); }); }
      else throw Error('This service form has not been connected to the VPS yet. Its settings were not changed.');
    })().catch(error => errorIn(form, error)).finally(() => { operating = false; });
  }, true);
  document.addEventListener('change', event => { if (!context) return; if (event.target.id === 'project-upload') zipFile = event.target.files?.[0]; if (event.target.id === 'fm-upload') managerFile = event.target.files?.[0]; if (event.target.id === 'website-type') { const box = document.getElementById('website-wordpress-fields'); if (box) box.innerHTML = event.target.value === 'wordpress' ? `<div class="field"><label for="wp-title">WordPress site title</label><input id="wp-title" name="siteTitle" required placeholder="Company site"></div><div class="field"><label for="wp-admin">Administrator username</label><input id="wp-admin" name="adminUser" required value="owner"></div><div class="field"><label for="wp-admin-email">Administrator email</label><input id="wp-admin-email" name="adminEmail" type="email" required></div><div class="field"><label for="wp-admin-password">Administrator password</label><input id="wp-admin-password" name="adminPassword" type="password" required minlength="12" autocomplete="new-password"><small>Stored encrypted; used once by the guided installer.</small></div>` : ''; } }, true);
  document.addEventListener('drop', event => { if (!context) return; if (event.target.closest?.('#project-dropzone')) zipFile = event.dataTransfer?.files?.[0]; if (event.target.closest?.('#fm-dropzone')) managerFile = event.dataTransfer?.files?.[0]; }, true);
  new MutationObserver(() => { if (context) decorateWizard(); }).observe(modal, { childList: true, subtree: true });
  modal.addEventListener('close', () => modal.querySelectorAll('[data-ephemeral-token]').forEach(node => node.replaceChildren()));
  window.DrevantaLiveWorkspace = Object.freeze({ renderPage, async present(value) { context = value; if (seenRevision !== value.revision) { seenRevision = value.revision; sync(); native.render(); } decorateMain(); decorateWizard(); if (native.state.github && !repositoriesLoaded) { repositoriesLoaded = true; context.request('/integrations/github/repositories').then(repos => { native.repositories.splice(0, native.repositories.length, ...repos.map(repo => ({ name: repo.name.split('/').at(-1), repo: repo.name, framework: 'Node.js', description: repo.private ? 'Private repository' : 'Public repository', defaultBranch: repo.defaultBranch }))); const wizard = native.wizard(); if (wizard?.source === 'github' && wizard.step === 0) native.renderWizard(); }).catch(error => { repositoriesLoaded = false; report(error); }); } } });
  const refreshTimer = setInterval(() => { if (context && !operating && !modal.open && document.visibilityState !== 'hidden' && !document.activeElement?.matches('input,textarea,select')) context.refresh().catch(report); }, 30000);
  window.addEventListener('pagehide', () => { context = null; clearTimeout(operationTimer); clearInterval(refreshTimer); });
})();
