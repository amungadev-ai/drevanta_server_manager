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
  const actionButton = (text, action, id = '', tone = 'primary') => `<button class="button ${tone}" data-live-action="${action}" data-id="${e(id)}">${e(text)}</button>`;
  const report = error => { if (context && document?.body) native.toast(error.message || String(error), 'error'); };
  function errorIn(element, error) { let node = element?.querySelector('.field-error'); if (!node && element) { node = document.createElement('p'); node.className = 'field-error'; node.setAttribute('role', 'alert'); element.prepend(node); } if (node) node.textContent = error.message || String(error); else report(error); }
  function sourceApp(path) { return context.data.apps.find(app => path === app.workspacePath || path.startsWith(app.workspacePath + '/')); }
  function relative(app, path) { return path === app.workspacePath ? '.' : path.slice(app.workspacePath.length + 1); }
  async function projectId() { if (context.data.projects[0]) return context.data.projects[0].id; if (!projectPromise) projectPromise = context.request('/projects', 'POST', { name: native.state.workspace.name || 'My workspace' }).then(project => { context.data.projects.push(project); return project.id; }).finally(() => { projectPromise = null; }); return projectPromise; }
  async function createDraft(name, key) { const app = await context.request('/applications', 'POST', { projectId: await projectId(), name }, key ? { key } : {}); context.data.apps.push(app); return app; }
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
    window.DrevantaServices?.sync(context);
    const previous = state.fileManager?.entries || [], directories = previous.filter(entry => entry.path !== fs.ROOT && sourceApp(entry.path));
    state.fileManager = { version: 1, root: fs.ROOT, entries: [{ id: 'workspace-root', kind: 'folder', name: 'projects', path: fs.ROOT, modified: new Date().toISOString() }, ...data.apps.map(app => ({ id: app.id, kind: 'folder', name: app.name, path: app.workspacePath, modified: app.updatedAt })), ...directories.filter(entry => !data.apps.some(app => app.workspacePath === entry.path))] };
    for (const archive of data.archives || []) state.fileManager.entries.push({ id: archive.id, kind: 'archive', name: archive.name, path: fs.ROOT + '/' + archive.id + '.zip', size: archive.bytes, modified: archive.createdAt, archive: { resourceId: archive.id, files: Array(archive.fileCount), projects: archive.projects, projectErrors: archive.projectErrors, stripPrefix: '' } });
    if (!fs.get(state.fileManager, native.ui.filePath)) native.ui.filePath = fs.ROOT;
  }
  function text(node, value) { if (node && node.textContent !== value) node.textContent = value; }
  function decorateMain() {
    window.DrevantaServices?.decorate();
    const server = context.data.overview?.server, telemetry = context.data.overview?.telemetry, backup = context.data.overview?.backup;
    if (route()[0] === 'overview' || !route()[0]) {
      const description = main.querySelector('.banner-description');
      if (description && server) { const spans = description.querySelectorAll('span:not(.separator)'); [server.name, server.cpuCount + ' vCPU', gib(server.memory.totalBytes) + ' GiB RAM', gib(server.disk?.totalBytes) + ' GB storage'].forEach((value, index) => text(spans[index], value)); }
      const status = main.querySelector('.banner-status'); if (status) { const dot = status.querySelector('i'); if (status.dataset.liveStatus !== '1') { status.replaceChildren(...(dot ? [dot] : []), document.createTextNode('Control plane online')); status.dataset.liveStatus = '1'; } }
      const alerts = telemetry?.alerts || [];
      let strip = main.querySelector('.live-alert-strip');
      if (alerts.length) {
        if (!strip) { strip = document.createElement('div'); strip.className = 'live-alert-strip'; strip.setAttribute('role', 'alert'); strip.setAttribute('aria-live', 'assertive'); const anchor = main.querySelector('.metric-card')?.closest('section, .panel, .content-grid, .page-body, main section') || description?.parentElement; if (anchor?.parentElement) anchor.parentElement.insertBefore(strip, anchor); }
        const key = alerts.map(alert => alert.container + ':' + alert.at + ':' + alert.detail).join('|');
        if (strip && strip.dataset.liveAlerts !== key) {
          strip.dataset.liveAlerts = key;
          strip.innerHTML = '<div class="live-alert-head">' + ic('alert-circle') + '<strong>' + e(alerts.length === 1 ? '1 container needs attention' : alerts.length + ' containers need attention') + '</strong></div>' + alerts.map(alert => { const app = context.data.apps?.find(item => item.id === alert.appId); const suffix = String(alert.container || '').split('-').at(-1); return '<div class="live-alert-card"><div class="live-alert-copy"><strong>' + e(app ? app.name : 'A container') + ' stopped unexpectedly</strong><p>' + e(alert.detail) + (suffix ? ' Container <span class="mono">…' + e(suffix) + '</span>.' : '') + '</p></div>' + (app ? '<div class="live-alert-actions"><a class="button ghost small" href="#applications/' + e(app.id) + '/logs">Open logs</a><button class="button small" data-live-action="app-restart" data-id="' + e(app.id) + '">Restart</button></div>' : '<p class="mini-note">Run drevanta doctor on the server for the full check list.</p>') + '</div>'; }).join('');
        }
      } else if (strip) strip.remove();
      const cards = main.querySelectorAll('.metric-card');
      const values = [server?.cpuPercent == null ? '—' : server.cpuPercent.toFixed(1), gib(server?.memory.usedBytes), gib(server?.disk?.usedBytes)];
      const limits = [server ? server.cpuCount + ' vCPU' : 'Unavailable', server ? gib(server.memory.totalBytes) + ' GiB total' : 'Unavailable', server?.disk ? gib(server.disk.totalBytes) + ' GB total' : 'Unavailable'];
      const notes = [server?.cpuPercent == null ? 'Waiting for the next CPU sample' : 'Measured CPU utilization', server ? (100 * server.memory.usedBytes / server.memory.totalBytes).toFixed(0) + '% of physical memory' : 'Measurement unavailable', server?.disk ? gib(server.disk.availableBytes) + ' GB available' : 'Measurement unavailable'];
      cards.forEach((card, index) => { const value = card.querySelector('.metric-value'); if (value?.firstChild?.nodeType === 3 && value.firstChild.nodeValue !== values[index]) value.firstChild.nodeValue = values[index]; text(card.querySelector('.metric-limit'), limits[index]); const foot = card.querySelector('.metric-foot'); if (foot && foot.dataset.liveMetric !== notes[index]) { const icon = foot.querySelector('svg'); foot.replaceChildren(...(icon ? [icon] : []), document.createTextNode(notes[index])); foot.dataset.liveMetric = notes[index]; } card.querySelectorAll('.sparkline polygon,.sparkline polyline').forEach(node => { if (node.getAttribute('points') !== '0,36 100,36') node.setAttribute('points', '0,36 100,36'); }); });
    }
    main.querySelectorAll('.text-button[data-action="deployment-logs"]').forEach(button => {
      const entry = native.state.deployments.find(item => item.id === button.dataset.id);
      if (!entry?.sourceId || button.parentElement.querySelector('[data-live-action="rollback-deploy"]')) return;
      const rollback = document.createElement('button');
      rollback.className = 'text-button'; rollback.setAttribute('data-live-action', 'rollback-deploy'); rollback.setAttribute('data-id', entry.id);
      rollback.textContent = 'Roll back';
      button.parentElement.insertBefore(rollback, button);
    });
    if (route().join('/') === 'settings/general') {
      const grid = main.querySelector('.workspace-settings-grid');
      if (grid && !main.querySelector('.live-domain-panel')) {
        const panel = document.createElement('section');
        panel.className = 'panel live-domain-panel';
        panel.innerHTML = '<div class="settings-section"><div class="section-heading"><div><h3>Custom domains</h3><p>Point a domain at this VPS, then let applications ride on it. Without a domain, applications use the built-in IP address zone automatically.</p></div><span class="badge">' + e((context.data.domainState?.domainZones || []).length) + ' connected</span></div><form id="settings-domain-form"><div class="field"><label for="settings-domain-name">Domain name</label><input id="settings-domain-name" name="domain" placeholder="example.com" required spellcheck="false"></div><div class="field"><label for="settings-domain-mode">DNS hosting</label><select id="settings-domain-mode" name="dnsMode"><option value="managed">Move DNS hosting to this server (managed)</option><option value="external">Keep my DNS provider (external)</option></select></div><button class="button primary" type="submit">Add domain</button></form><div class="live-domain-list"></div></div>';
        grid.prepend(panel);
      }
      const list = main.querySelector('.live-domain-list');
      if (list) {
        const zones = context.data.domainState?.domainZones || [];
        const value = zones.map(zone => zone.name + (zone.builtin ? '~ip' : '')).join('|');
        if (list.dataset.zones !== value) {
          list.dataset.zones = value;
          list.innerHTML = zones.map(zone => '<div class="setting-readonly-row"><span>' + e(zone.name) + (zone.builtin ? ' <span class="badge">built-in IP zone</span>' : '') + '</span><strong>' + e(zone.liveStatus?.label || 'Needs setup') + '</strong></div>').join('') || '<p class="mini-note">No domains yet. Applications receive an address under the built-in IP zone automatically, and can be published with HTTPS without owning a domain.</p>';
        }
      }
    }
    if (route()[0] === 'applications' && !route()[1]) {
      const header = main.querySelector('.page-header');
      if (header && !main.querySelector('.live-projects-panel') && (context.data.projects || []).length) {
        const section = document.createElement('section');
        section.className = 'panel live-projects-panel';
        const rows = context.data.projects.map(project => { const apps = context.data.apps.filter(app => app.projectId === project.id).length; const databases = (context.data.databases || []).filter(db => db.projectId === project.id).length; const buckets = (context.data.buckets || []).filter(bucket => bucket.projectId === project.id).length; return '<div class="setting-readonly-row"><span>' + e(project.name) + '</span><strong>' + apps + ' application' + (apps === 1 ? '' : 's') + ' · ' + databases + ' database' + (databases === 1 ? '' : 's') + ' · ' + buckets + ' storage bucket' + (buckets === 1 ? '' : 's') + '</strong></div>'; }).join('');
        section.innerHTML = '<div class="settings-section"><div class="section-heading"><div><h3>Projects</h3><p>Group a full-stack effort — frontend, backend, databases and storage — into one project instead of scattered applications.</p></div><button class="button primary small" data-live-action="new-project">New project</button></div>' + rows + '</div>';
        const anchor = header.nextElementSibling;
        header.parentElement.insertBefore(section, anchor);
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
    if (route().join('/') === 'settings/api') {
      const apiStrip = [...main.querySelectorAll('.info-strip')].find(node => node.textContent.includes('demo tokens'));
      if (apiStrip) apiStrip.innerHTML = ic('info') + '<span>These tokens authenticate real API requests with exactly the scopes granted. Revoke any token immediately if it leaks.</span>';
    }
    if (route().join('/') === 'settings/infrastructure') {
      const infrastructure = context.data.infrastructure, health = infrastructure?.health;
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
      const healthButton = [...healthPanel?.querySelectorAll('button') || []].find(node => node.textContent.includes('Run health checks'));
      if (healthButton && !healthButton.dataset.liveBound) { healthButton.dataset.liveBound = '1'; healthButton.addEventListener('click', () => { delete healthPanel.dataset.liveHealth; decorateMain(); }); }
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
    if (route().join('/') === 'settings/infrastructure') {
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
    }
    const caption = main.querySelector('.fm-tree-caption'); if (caption?.firstChild?.nodeType === 3) caption.firstChild.nodeValue = 'Server workspace';    text(main.querySelector('.fm-bottom-bar span:last-child'), 'Files are stored in this server workspace.');
    const folders = native.state.fileManager.entries.filter(item => item.kind === 'folder' && item.path !== fs.ROOT && !item.path.includes('.zip')).length;
    const folderBadge = main.querySelector('.fm-intro .badge'); if (folderBadge) text(folderBadge, folders + (folders === 1 ? ' app folder' : ' app folders'));
    main.querySelectorAll('.fm-breadcrumbs button').forEach(button => { const entry = native.state.fileManager.entries.find(item => item.path === button.dataset.path); if (entry) text(button, entry.path === fs.ROOT ? 'projects' : entry.name); });
    main.querySelectorAll('.fm-entry').forEach(row => { const entry = native.state.fileManager.entries.find(item => item.name.toLowerCase() === row.dataset.fileName && fs.parent(item.path) === native.ui.filePath); const label = row.querySelector('.cell-title strong'); if (entry?.kind === 'file' && label && label.dataset.liveFile !== '1') { label.dataset.liveFile = '1'; label.tabIndex = 0; label.setAttribute('role', 'button'); label.dataset.liveAction = 'edit-file'; label.dataset.id = entry.path; } });
    main.querySelectorAll('[data-action="reveal-env"]').forEach(button => { button.title = 'Stored values stay protected. Replace a value to change it.'; });
    const note = main.querySelector('.application-log-page .log-view-note'); if (note) text(note, native.ui.logSource === 'deployment' ? 'Observed build and deployment output from the server.' : 'Runtime log streaming will be connected separately. Deployment logs show actual operation output.');
    main.querySelectorAll('.detail-stat').forEach(stat => { if (/CPU|Memory/.test(stat.querySelector('span')?.textContent || '')) text(stat.querySelector('strong'), '—'); });
    if (route().join('/') === 'settings/api') { main.querySelectorAll('.info-strip,.mini-note').forEach(node => { if (/demo tokens|design previews|Demo only/.test(node.textContent)) text(node, 'Tokens authenticate the scoped API and can be revoked here. Store them in your agent’s protected environment.'); }); }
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
    if (!app) { app = await createDraft(settings.name, key + ':application'); settings._draftId = app.id; }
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
    if (action === 'new-app') { zipFile = null; return false; }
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
    if (live) { event.preventDefault(); event.stopImmediatePropagation(); const action = live.dataset.liveAction; (async () => { if (action === 'edit-file') await editFile(live.dataset.id); else if (action === 'copy-path') await navigator.clipboard.writeText(live.dataset.id); else if (action === 'rollback-deploy') await rollbackConfirm(live.dataset.id); else if (action === 'create-snapshot') { await context.request('/snapshots', 'POST', { applicationId: live.dataset.id }); await context.refresh(); decorateMain(); native.toast('Snapshot created.'); } else if (action === 'restore-snapshot') restoreSnapshotConfirm(live.dataset.id); else if (action === 'close-operation') { clearTimeout(operationTimer); native.closeModal(); } else if (action === 'manage-app') { native.closeModal(); location.hash = '#applications/' + live.dataset.id; } else if (action === 'view-folder') { native.closeModal(); native.openManagedFolder(live.dataset.id); } else if (action === 'deploy-folder') { native.closeModal(); await directory(live.dataset.id, false); native.startWizard(); native.wizard().source = 'folder'; native.selectServerFolder(live.dataset.id); } })().catch(report); return; }
    const target = event.target.closest?.('[data-action]'); if (!target) return; const action = target.dataset.action;
    if (['new-app', 'sample-project', 'fm-sample'].includes(action)) { if (action === 'new-app') zipFile = null; if (action === 'sample-project') zipFile = native.sampleProjectFile(); if (action === 'fm-sample') managerFile = native.sampleProjectFile(); return; }
    if (!handled.has(action) && !/^confirm-/.test(action)) return;
    event.preventDefault(); event.stopImmediatePropagation(); if (operating) return; operating = true;
    if (action === 'wizard-deploy') { native.setBusy(true); target.disabled = true; const close = modal.querySelector('.modal-close'); if (close) close.disabled = true; }
    Promise.resolve(click(action, target)).catch(error => errorIn(modal.open ? modal.querySelector('.modal-body') : null, error)).finally(() => { operating = false; native.setBusy(false); if (target.isConnected) target.disabled = false; const close = modal.querySelector('.modal-close'); if (close) close.disabled = false; decorateWizard(); });
  }, true);
  document.addEventListener('submit', event => {
    if (!context) return; const form = event.target; if (form.matches('[data-platform-form]')) return;
    if (['global-search-form'].includes(form.id)) return;
    event.preventDefault(); event.stopImmediatePropagation(); if (operating) return; operating = true; const values = Object.fromEntries(new FormData(form));
    (async () => {
      if (form.id === 'fm-address-form') await directory(values.path);
      else if (form.id === 'fm-extract-form') await extract(form, values);
      else if (form.id === 'fm-folder-form') { const parent = form.dataset.parent || native.ui.filePath; if (parent === fs.ROOT) { const app = await createDraft(values.name); await context.refresh(); await directory(app.workspacePath); } else { const app = sourceApp(parent); await context.request(`/applications/${app.id}/files`, 'PUT', { path: relative(app, parent + '/' + values.name), directory: true }); await directory(parent); } native.closeModal(); }
      else if (form.id === 'live-project-file') { const app = sourceApp(form.dataset.path); await context.request(`/applications/${app.id}/files`, 'PUT', { path: relative(app, form.dataset.path), content: values.content }); native.closeModal(); await directory(fs.parent(form.dataset.path)); }
      else if (form.id === 'env-form') { const app = await context.request('/applications/' + form.dataset.id); await context.request(`/applications/${app.id}/environment`, 'PUT', { expectedRevision: app.configRevision, key: values.key, value: values.value }); form.reset(); native.closeModal(); await context.refresh(); }
      else if (form.id === 'api-token-form') { const outcome = await context.request('/tokens', 'POST', { name: values.name, days: Number(values.days), scopes: new FormData(form).getAll('scopes'), projectIds: [await projectId()] }); native.setModal('API token created', 'Copy this token now. It will not be displayed again.', `<div class="api-token-output" data-ephemeral-token><div class="copy-box"><span>${e(outcome.token)}</span><button class="icon-button" data-action="copy-value" data-value="${e(outcome.token)}" aria-label="Copy API token">${ic('copy')}</button></div><p class="mini-note">${e(outcome.credential.scopes.join(' · '))}</p></div>`, '<button class="button primary" data-action="close-modal">Done</button>'); await context.refresh(); }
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
      else if (form.id === 'settings-domain-form') {
        const domain = String(values.domain || '').trim().replace(/^https?:\/\//, '').replace(/\/$/, '');
        const zone = await context.request('/domains', 'POST', { name: domain, dnsMode: values.dnsMode || 'managed' });
        native.toast('Domain added.' + (zone.zone?.dnsMode === 'managed' ? ' Open Domains & DNS to publish its nameservers and records.' : ' Add the A record at your provider, then publish addresses from Domains & DNS.'));
        await context.refresh();
      }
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
      else throw Error('This service form has not been connected to the VPS yet. Its settings were not changed.');
    })().catch(error => errorIn(form, error)).finally(() => { operating = false; });
  }, true);
  document.addEventListener('change', event => { if (!context) return; if (event.target.id === 'project-upload') zipFile = event.target.files?.[0]; if (event.target.id === 'fm-upload') managerFile = event.target.files?.[0]; }, true);
  document.addEventListener('drop', event => { if (!context) return; if (event.target.closest?.('#project-dropzone')) zipFile = event.dataTransfer?.files?.[0]; if (event.target.closest?.('#fm-dropzone')) managerFile = event.dataTransfer?.files?.[0]; }, true);
  new MutationObserver(() => { if (context) decorateWizard(); }).observe(modal, { childList: true, subtree: true });
  modal.addEventListener('close', () => modal.querySelectorAll('[data-ephemeral-token]').forEach(node => node.replaceChildren()));
  window.DrevantaLiveWorkspace = Object.freeze({ async present(value) { context = value; if (seenRevision !== value.revision) { seenRevision = value.revision; sync(); native.render(); } decorateMain(); decorateWizard(); if (native.state.github && !repositoriesLoaded) { repositoriesLoaded = true; context.request('/integrations/github/repositories').then(repos => { native.repositories.splice(0, native.repositories.length, ...repos.map(repo => ({ name: repo.name.split('/').at(-1), repo: repo.name, framework: 'Node.js', description: repo.private ? 'Private repository' : 'Public repository', defaultBranch: repo.defaultBranch }))); const wizard = native.wizard(); if (wizard?.source === 'github' && wizard.step === 0) native.renderWizard(); }).catch(error => { repositoriesLoaded = false; report(error); }); } } });
  const refreshTimer = setInterval(() => { if (context && !operating && !modal.open && document.visibilityState !== 'hidden' && !document.activeElement?.matches('input,textarea,select')) context.refresh().catch(report); }, 30000);
  window.addEventListener('pagehide', () => { context = null; clearTimeout(operationTimer); clearInterval(refreshTimer); });
})();
