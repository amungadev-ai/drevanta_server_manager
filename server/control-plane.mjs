import { randomUUID, randomBytes } from 'node:crypto';
import { mkdir, writeFile, readFile, readdir, lstat, realpath, unlink, rm, rename, cp } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { Store } from './store.mjs';
import { Problem, ensure, label, databaseName, relativePath, allow, owner, issueCredential, publicCredential, passwordHash, passwordMatches, newSecret, digest, SCOPES, githubRepository, sshPublicKey } from './security.mjs';
import { inspectZip, extractZip, createZip, projectEntries, SOURCE_LIMITS } from './archive.mjs';
import { GitHubIntegration } from './github.mjs';
import { Bootstrap } from './bootstrap.mjs';
import { verifyOwnerMfa } from './totp.mjs';
import { mfaRequest } from './mfa.mjs';
import { overview } from './overview.mjs';
import { domainOperations, checkDomain, publishAddress, removeAddress, syncApplicationDomain, syncDefaultAddress } from './domains.mjs';
import { platformDomainState, connectPlatformDomain, revertPlatformDomain } from './platform-domain.mjs';
import { databaseOperations, initialUser, assignInitial, migrateDatabaseUsers, permission } from './databases.mjs';
import { fileArchives, archiveBytes } from './file-archives.mjs';
import { Telemetry } from './telemetry.mjs';
import { CronJobs, runCronJob, parseCron } from './cron.mjs';
import { mailOperations, mailEnvironment, bindingVariableKeys } from './mail.mjs';
import { snapshotOperations, createSnapshotRecord } from './snapshots.mjs';
import { websiteOperations, runWebsiteOperation } from './websites.mjs';
import { serviceOperations, runServiceOperation } from './service-catalog.mjs';

const now = () => new Date().toISOString();
const terminal = new Set(['succeeded', 'failed', 'canceled', 'blocked', 'recovery_required']);
const envName = value => ensure(/^[_A-Za-z][_A-Za-z0-9]{0,99}$/.test(value || ''), 'Enter a valid environment variable name.');
const result = (body, status = 200) => ({ body, status });
export class ControlPlane {
  constructor(options) {
    this.options = options; this.store = new Store(options.directory); this.driver = options.driver; this.running = new Map(); migrateDatabaseUsers(this);
    this.telemetry = new Telemetry(this);
    this.cron = new CronJobs(this);
    this.github = new GitHubIntegration(this.store, options);
    this.bootstrap = new Bootstrap(this, { ...options, configureConsole: options.configureConsole || (this.driver?.configureConsole ? hostname => this.driver.configureConsole(hostname) : null) });
    if (options.recoverJobs !== false) for (const operation of this.store.list('operation').filter(item => item.state === 'running')) this.store.put('operation', { ...operation, state: 'recovery_required', finishedAt: now(), error: 'The worker restarted during execution. Inspect the observed resources before retrying.' });
  }
  async initialize(username, password) {
    if (this.store.get('owner', 'owner')) return;
    ensure(password, 'Set DREVANTA_OWNER_PASSWORD for the first start. It is not needed after the owner is created.');
    this.store.put('owner', { id: 'owner', username: label(username || 'admin', 50), passwordHash: await passwordHash(password) });
  }
  async login(username, password, mfaCode) {
    const account = this.store.get('owner', 'owner');
    const identifier = typeof username === 'string' ? username.trim().toLowerCase() : '';
    ensure(account && identifier && [account.username?.toLowerCase(), account.email?.toLowerCase()].filter(Boolean).includes(identifier) && await passwordMatches(password, account.passwordHash), 'Incorrect username or password.', 401, 'authentication_required');
    const current = this.store.get('owner', 'owner'); ensure(current.passwordHash === account.passwordHash, 'The account changed during sign-in. Try again.', 409);
    const verified = verifyOwnerMfa(this.store, current, mfaCode); this.store.put('owner', verified); return this.ownerSession(verified);
  }
  ownerSession(account) {
    const token = newSecret('dv_session'), credential = this.store.create('credential', { name: 'Owner session', owner: true, scopes: [], projectIds: [], hash: digest(token), kind: 'session', suffix: token.slice(-6), expiresAt: new Date(Date.now() + 8 * 3600_000).toISOString(), revokedAt: null });
    this.store.audit(credential, 'session.login', credential.id); return { token, expiresAt: credential.expiresAt, username: account.username };
  }
  /* Lost-password recovery: the local CLI (root on this VPS) issues a
     single-use token; the operator sets a fresh password through the console
     sign-in page within 15 minutes. All existing sessions are revoked. */
  async issueOwnerRecovery() {
    ensure(this.store.get('owner', 'owner'), 'No administrator exists on this server yet. Complete setup first.', 409);
    const token = newSecret('dv_recover'), record = this.store.create('recovery', { hash: digest(token), expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), usedAt: null });
    this.store.audit({ id: 'local-cli' }, 'owner.recovery.issued', record.id);
    return { token, expiresAt: record.expiresAt };
  }
  async applyOwnerRecovery(token, password) {
    ensure(typeof token === 'string' && token.length <= 200 && typeof password === 'string' && password.length >= 1, 'This recovery link is invalid or expired.', 403, 'recovery_denied');
    const record = this.store.list('recovery').find(item => item.hash === digest(token));
    ensure(record && !record.usedAt && Date.parse(record.expiresAt) > Date.now(), 'This recovery link is invalid, used or expired. Run drevanta recover again.', 403, 'recovery_denied');
    const owner = this.store.get('owner', 'owner'); ensure(owner, 'No administrator exists on this server yet.', 409);
    ensure(password.length >= 8, 'Use a password of at least 8 characters.', 409);
    this.store.put('owner', { ...owner, passwordHash: await passwordHash(password), mfaEnabled: false, mfaSecretRef: null, mfaRecoveryHashes: null, mfaLastCounter: null });
    for (const credential of this.store.list('credential').filter(item => item.kind === 'session' && !item.revokedAt)) this.store.put('credential', { ...credential, revokedAt: now() });
    this.store.put('recovery', { ...record, usedAt: now() });
    this.store.audit({ id: record.id }, 'owner.recovery.applied', record.id);
    return { reset: true };
  }
  resource(actor, kind, id, scope) { const item = this.store.get(kind, id); ensure(item, 'Resource not found.', 404); allow(actor, scope, item.projectId || (kind === 'project' ? item.id : null)); return item; }
  visible(actor, kind, scope) { ensure(actor.owner || actor.scopes.includes(scope), `Permission required: ${scope}.`, 403); return this.store.list(kind).filter(item => actor.owner || !(actor.projectIds || []).length || actor.projectIds.includes(item.projectId || item.id)); }
  safeApplication(app) { const active = this.store.get('release', app.activeReleaseId), latest = this.store.get('source', app.lastSourceId || active?.sourceId); return { ...app, env: app.env.map(entry => ({ key: entry.key, configured: true })), workspacePath: this.workspace(app.id), latestSource: latest ? this.safeSource(latest) : null, activeRelease: active ? { id: active.id, sourceId: active.sourceId, url: active.url, serving: active.serving, healthVerifiedAt: active.healthVerifiedAt } : null }; }
  safeDatabase(db) { const { passwordRef, caRef, ...safe } = db; return safe; }
  workspace(appId) { return join(this.store.directory, 'projects', appId); }
  /* Mirror the deployed source tree into the application workspace so the file
     manager, snapshots and workspace reads reflect what is actually running.
     Exclusions mirror filePath(): internals and secrets stay out of reach.
     The incoming tree is staged in full before anything is replaced, and the
     previous workspace is kept as an automatic restorable snapshot, so
     file-manager edits survive a ZIP or GitHub deployment and a failed copy
     never leaves a half-populated workspace behind. */
  async syncWorkspace(appId, sourceDirectory, rootDirectory) {
    const from = resolve(sourceDirectory, rootDirectory || '.');
    const info = await lstat(from).catch(() => null);
    if (!info?.isDirectory()) return false;
    const root = this.workspace(appId);
    const skip = new Set(['.git', '.ssh', 'node_modules']);
    const filter = path => {
      const rel = resolve(path).slice(resolve(from).length);
      if (!rel || rel === sep) return true;
      return !rel.split(sep).filter(Boolean).some(part => skip.has(part) || /^\.env/.test(part));
    };
    const holding = join(this.store.directory, 'projects', '.snapshots', appId);
    const staging = join(holding, `sync-${process.pid}-${randomBytes(4).toString('hex')}`);
    const displaced = join(holding, `replaced-${process.pid}-${randomBytes(4).toString('hex')}`);
    let replaced = false;
    try {
      await mkdir(staging, { recursive: true, mode: 0o700 });
      await cp(from, staging, { recursive: true, filter });
      const current = await readdir(root).catch(() => null);
      if (current?.length) {
        const app = this.store.get('application', appId);
        if (app) await createSnapshotRecord(this, app, root, 'Automatic safety snapshot taken before a deployment replaced the workspace');
      }
      try { await rename(root, displaced); replaced = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
      try { await rename(staging, root); } catch (error) { if (replaced) await rename(displaced, root); throw error; }
      return true;
    } finally { await rm(staging, { recursive: true, force: true }); await rm(displaced, { recursive: true, force: true }); }
  }
  async backfillWorkspaces() {
    for (const app of this.store.list('application')) {
      try {
        const release = this.store.get('release', app.activeReleaseId);
        const source = this.store.get('source', app.lastSourceId || release?.sourceId);
        if (!source || source.kind === 'folder') continue;
        const root = this.workspace(app.id);
        const entries = await readdir(root).catch(() => null);
        if (entries?.length) continue;
        if (await this.syncWorkspace(app.id, source.directory, app.rootDirectory || source.rootDirectory)) this.store.audit({ id: 'system' }, 'workspace.backfill', app.id);
      } catch (error) { console.error(`workspace backfill for ${app.id} skipped: ${error.message}`); }
    }
  }
  async filePath(appId, value) {
    const root = this.workspace(appId); await mkdir(root, { recursive: true, mode: 0o700 });
    const path = relativePath(value), target = resolve(root, path); ensure(target === root || target.startsWith(root + sep), 'Path leaves the application workspace.');
    let position = root;
    for (const part of path.split('/').filter(part => part !== '.')) {
      ensure(!['.git', '.ssh', 'node_modules', '.env'].includes(part) && !/^\.env\.(?!example$|sample$)/.test(part), 'Use Environment for secrets; repository and system internals are not editable here.');
      position = join(position, part);
      try { ensure(!(await lstat(position)).isSymbolicLink(), 'Symbolic links are not allowed in managed project paths.'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return target;
  }
  async source(actor, appId, bytes, kind = 'zip', extra = {}) {
    const app = this.resource(actor, 'application', appId, 'sources:write');
    return this.persistSource(app, bytes, kind, extra);
  }
  async persistSource(app, bytes, kind, extra = {}) {
    const filename = extra.filename ? label(extra.filename, 120) : null;
    const archive = extra.inspected || inspectZip(bytes), id = `source_${randomUUID()}`;
    const directory = join(this.store.directory, 'sources', id); await extractZip(archive, directory);
    const source = this.store.put('source', { id, appId: app.id, projectId: app.projectId, kind, sha256: archive.sha256, bytes: bytes.length, files: archive.entries.length, directory, createdAt: now(), ...(filename ? { filename } : {}), ...(extra.commit ? { commit: extra.commit, repository: extra.repository } : {}) });
    const current = this.store.get('application', app.id); if (current) this.store.put('application', { ...current, lastSourceId: source.id });
    const { directory: hidden, ...safe } = source; return safe;
  }
  safeSource(source) { const { directory, ...safe } = source; return safe; }
  enqueue(actor, type, resource, input, key, permission) {
    if (actor.id === 'system') ensure(permission == null, 'System-initiated operations do not carry permissions.');
    else allow(actor, permission, resource.projectId);
    ensure(key && /^[\w.:/-]{8,160}$/.test(key), 'Provide a unique Idempotency-Key header of 8–160 characters.', 428, 'idempotency_required');
    const fingerprint = digest(JSON.stringify({ type, id: resource.id, input }));
    return this.store.transaction(() => {
      const previous = this.store.db.prepare('SELECT * FROM idempotency WHERE actor=? AND key=?').get(actor.id, key);
      if (previous) { ensure(previous.digest === fingerprint, 'That idempotency key was already used for different input.', 409, 'idempotency_conflict'); return this.store.get('operation', previous.operation_id); }
      const job = this.store.create('operation', { type, resourceId: resource.id, projectId: resource.projectId, actorId: actor.id, permission, input, state: 'queued', logs: [], requestedAt: now() });
      this.store.db.prepare('INSERT INTO idempotency(actor,key,digest,operation_id) VALUES(?,?,?,?)').run(actor.id, key, fingerprint, job.id);
      this.store.audit(actor, type, resource.id); return job;
    });
  }
  log(jobId, message) { const job = this.store.get('operation', jobId); if (job) this.store.put('operation', { ...job, logs: [...job.logs.slice(-399), { at: now(), message: this.store.redact(message) }] }); }
  telemetryTick() { return this.telemetry.collect(); }
  /* Preview environments live for two hours: the sampler stops their containers
   * and retires the records once the TTL passes (or their application is gone). */
  async expirePreviews() {
    const liveApps = new Set(this.store.list('application').map(item => item.id));
    const expired = this.store.list('preview').filter(item => item.state === 'ready' && (Date.parse(item.expiresAt) <= Date.now() || !liveApps.has(item.appId)));
    for (const preview of expired) {
      if (this.driver?.previewStop && this.driver.enabled) { try { await this.driver.previewStop({ job: { input: { container: preview.container } }, log: () => {}, signal: undefined }); } catch { /* Best effort; the sweep retries next tick. */ } }
      this.store.put('preview', { ...preview, state: 'expired', container: null, port: null });
      this.store.audit({ id: 'system' }, 'preview.expire', preview.id);
    }
    return expired.length;
  }
  async runNext() {
    if (this.running.size) return false;
    const job = this.store.list('operation').find(item => item.state === 'queued'); if (!job) return false;
    const controller = new AbortController(); let deploymentSource; this.running.set(job.id, controller);
    this.store.put('operation', { ...job, state: 'running', startedAt: now() });
    try {
      const actor = job.actorId === 'system' ? { id: 'system', kind: 'system', scopes: [] } : this.store.get('credential', job.actorId);
      if (job.actorId !== 'system') {
        ensure(actor && !actor.revokedAt && Date.parse(actor.expiresAt) > Date.now(), 'The credential was revoked or expired before this operation started.', 403);
        allow(actor, job.permission, job.projectId);
      }
      const app = this.store.get('application', job.resourceId), database = this.store.get('database', job.resourceId);
      if (app && job.input.expectedRevision !== undefined) ensure(app.configRevision === job.input.expectedRevision, 'Application configuration changed after this operation was queued. Review and submit again.', 409, 'stale_revision');
      const log = message => this.log(job.id, message), context = { job, app, database, store: this.store, signal: controller.signal, log, options: this.options };
      if (job.type === 'ai.run') {
        ensure(this.options.ai, 'The AI provider adapter is not enabled.', 503);
        const response = await this.options.ai.handle(this, actor, 'POST', 'runs', null, { projectId: job.projectId, provider: job.input.provider, applicationId: job.input.applicationId, prompt: this.store.reveal(job.input.promptRef) }, { executing: true, signal: controller.signal });
        this.finish(job, 'succeeded', response.body);
      } else if (job.type === 'deployment.create') {
        let source = this.store.get('source', job.input.sourceId);
        if (job.input.githubCommit || (!source && app.source?.kind === 'github')) {
          log('Fetching the exact authorized GitHub revision.');
          const archive = await this.github.archive(app.source.repository, job.input.githubCommit || app.source.branch);
          const saved = await this.persistSource(app, archive.bytes, 'github', archive); source = this.store.get('source', saved.id);
        }
        ensure(source && source.appId === app.id, 'Choose a source snapshot for this application.', 409);
        deploymentSource = source;
        const root = resolve(source.directory, app.rootDirectory); ensure(root === source.directory || root.startsWith(source.directory + sep), 'Invalid application root.');
        ensure((await lstat(root)).isDirectory(), 'The selected project root is not a directory.');
        for (const binding of app.bindings) { const dependency = this.store.get(binding.kind, binding.resourceId); ensure(dependency?.state === 'ready', 'An application dependency is not ready. Review its database, storage or Email configuration.', 409, 'dependency_not_ready'); }
        ensure(this.driver?.deploy, 'The VPS execution adapter is not enabled. Configure the host worker before deploying.', 503, 'host_not_configured');
        if (source.kind === 'github') await this.feedback(source, 'pending', 'Deployment in progress', log);
        const release = await this.driver.deploy({ ...context, source, root, environment: this.environment(app) });
        if (!release.publicationCommitted) controller.signal.throwIfAborted();
        const record = this.store.create('release', { appId: app.id, projectId: app.projectId, sourceId: source.id, configRevision: app.configRevision, configuration: { env: app.env, bindings: app.bindings, port: app.port, startCommand: app.startCommand, rootDirectory: app.rootDirectory }, ...release });
        const current = this.store.get('application', app.id); this.store.put('application', { ...current, activeReleaseId: record.id, observedState: 'running', lastDeploymentAt: now() });
        if (source.kind !== 'folder') try { if (await this.syncWorkspace(app.id, source.directory, app.rootDirectory)) log('Synced the deployed source into the application workspace.'); } catch (error) { log(`Workspace sync skipped: ${error.message}`); }
        syncApplicationDomain(this, app, record);
        if (!this.store.list('domainAddress').some(address => address.destination?.appId === app.id)) syncDefaultAddress(this, this.store.get('application', app.id) || app);
        await this.driver.retirePrevious?.({ ...context, release });
        await this.pruneDeployments(context, record);
        if (source.kind === 'github') await this.feedback(source, 'success', 'Verified release is serving', log);
        this.finish(job, 'succeeded', { releaseId: record.id, sourceId: source.id, url: release.url });
      } else if (job.type === 'application.restart' || job.type === 'application.stop') {
        ensure(this.driver?.lifecycle, 'The host execution adapter is not enabled.', 503, 'host_not_configured');
        const observed = await this.driver.lifecycle(context);
        this.store.put('application', { ...app, observedState: observed.state }); this.finish(job, 'succeeded', observed);
      } else if (job.type === 'cron.run') {
        this.finish(job, 'succeeded', await runCronJob(this, context));
      } else if (job.type === 'dns.publish') { ensure(this.driver?.publishDNS, 'The authoritative DNS adapter is not configured.', 503, 'host_not_configured'); this.finish(job, 'succeeded', await this.driver.publishDNS(context));
      } else if (job.type === 'domain.check') { this.finish(job, 'succeeded', await checkDomain(this, job.input.zoneId));
      } else if (job.type === 'domain.publish') { this.finish(job, 'succeeded', await publishAddress(this, context));
      } else if (job.type === 'domain.ssl') { const addresses = []; try { for (const addressId of job.input.addressIds) addresses.push(await publishAddress(this, { ...context, job: { ...job, input: { addressId } } })); } catch (error) { if (addresses.length) error.partial = true; throw error; } this.finish(job, 'succeeded', { addresses });
      } else if (job.type === 'domain.remove') { this.finish(job, 'succeeded', await removeAddress(this, context));
      } else if (job.type === 'platform.domain') { this.finish(job, 'succeeded', await connectPlatformDomain(this, context));
      } else if (job.type === 'database.provision') {
        ensure(this.driver?.database, 'The database host adapter is not enabled.', 503, 'host_not_configured');
        let observed;
        try { observed = await this.driver.database(context); } catch (error) { if (error.status !== 503) error.partial = true; throw error; }
        this.store.put('database', { ...this.store.get('database', database.id), ...observed, state: 'ready' }); this.finish(job, 'succeeded', { databaseId: database.id });
      } else if (job.type === 'database.import' || job.type === 'database.backup' || job.type === 'database.test') {
        const action = job.type.split('.')[1]; ensure(this.driver?.[action], 'The database operation adapter is not enabled.', 503, 'host_not_configured');
        const observed = await this.driver[action](context);
        if (action === 'import') this.store.put('database', { ...this.store.get('database', database.id), hasData: true, lastImportAt: now() });
        if (action === 'test') this.store.put('database', { ...this.store.get('database', database.id), state: 'ready', testedAt: now() });
        this.finish(job, 'succeeded', observed);
      } else if (['database.users', 'database.network', 'database.tool'].includes(job.type)) {
        const action = { 'database.users': 'databaseUsers', 'database.network': 'databaseNetwork', 'database.tool': 'databaseTool' }[job.type]; ensure(this.driver?.[action], 'This database service adapter is not enabled.', 503, 'host_not_configured');
        const observed = await this.driver[action](context); this.finish(job, 'succeeded', observed);
      } else if (job.type === 'database.delete') {
        ensure(this.driver?.databaseDelete, 'The database host adapter is not enabled.', 503, 'host_not_configured');
        ensure(database, 'The database record is already gone.', 404);
        const observed = await this.driver.databaseDelete(context);
        this.store.remove('database', database.id); if (database.passwordRef) this.store.forget(database.passwordRef); if (database.caRef) this.store.forget(database.caRef);
        for (const user of this.store.list('databaseUser')) {
          if (user.id === database.userId) { this.store.remove('databaseUser', user.id); this.store.forget(user.passwordRef); }
          else if ((user.grants || []).some(grant => grant.databaseId === database.id)) this.store.put('databaseUser', { ...user, grants: user.grants.filter(grant => grant.databaseId !== database.id) });
        }
        this.finish(job, 'succeeded', observed);
      } else if (job.type === 'application.preview' || job.type === 'application.previewStop') {
        ensure(this.driver?.preview, 'The preview adapter is not enabled. Configure the host worker first.', 503, 'host_not_configured');
        if (job.type === 'application.previewStop') {
          const record = this.store.list('preview').find(item => item.id === job.input.previewId);
          if (record) this.store.put('preview', { ...record, state: 'stopped', container: null, port: null });
          this.finish(job, 'succeeded', await this.driver.previewStop(context));
        }
        else {
          const source = this.store.get('source', job.input.sourceId); ensure(source?.appId === app.id, 'Choose a source snapshot for this application.', 409);
          deploymentSource = source;
          const root = resolve(source.directory, app.rootDirectory); ensure(root === source.directory || root.startsWith(source.directory + sep), 'Invalid application root.');
          ensure((await lstat(root)).isDirectory(), 'The selected project root is not a directory.');
          const observed = await this.driver.preview({ ...context, source, root, environment: this.environment(app) });
          const preview = this.store.create('preview', { id: job.input.previewId, appId: app.id, projectId: app.projectId, sourceId: source.id, container: observed.container, port: observed.privatePort, state: 'ready', createdAt: now(), expiresAt: new Date(Date.now() + 2 * 3600_000).toISOString() });
          this.finish(job, 'succeeded', { previewId: preview.id, container: observed.container, expiresAt: preview.expiresAt });
        }
      } else if (job.type === 'database.pitr') {
        ensure(this.driver?.pitr, 'The recovery adapter is not enabled.', 503, 'host_not_configured');
        this.finish(job, 'succeeded', await this.driver.pitr(context));
      } else if (job.type === 'mail.reconcile') {
        ensure(this.driver?.mailReconcile, 'The mail execution adapter is not enabled.', 503, 'host_not_configured');
        this.finish(job, 'succeeded', await this.driver.mailReconcile(context));
      } else if (job.type === 'mail.send' || job.type === 'mail.draft') {
        const mailbox = this.store.get('mailbox', job.input.mailboxId); mailEnvironment(this, mailbox);
        ensure(this.driver?.mailClient, 'The mail execution adapter is not enabled.', 503, 'host_not_configured');
        const response = await this.driver.mailClient({ ...context, mailbox, request: { action: job.type === 'mail.send' ? 'send' : 'draft', message: JSON.parse(this.store.reveal(job.input.messageRef)) } });
        this.finish(job, 'succeeded', response);
      } else if (job.type === 'storage.scan') {
        ensure(this.driver?.scan, 'A malware scanner is not configured. The file remains quarantined.', 503, 'scanner_not_configured');
        const object = this.store.get('object', job.resourceId), observed = await this.driver.scan({ ...context, object });
        this.store.put('object', { ...object, state: observed.clean ? 'ready' : 'rejected', scannedAt: now() });
        ensure(observed.clean, 'The uploaded file did not pass its scan.', 422); this.finish(job, 'succeeded', { objectId: object.id });
      } else if (job.type === 'ssh.reconcile') {
        ensure(this.driver?.ssh, 'The managed SSH account is not configured on this host.', 503, 'host_not_configured');
        const observed = await this.driver.ssh(context); this.finish(job, 'succeeded', observed);
      } else if (job.type.startsWith('website.')) {
        ensure(this.options.websites === true, 'Website hosting is disabled on this server. Set DREVANTA_WEBSITES=1 to enable it.', 503, 'websites_disabled');
        this.finish(job, 'succeeded', await runWebsiteOperation(this, context));
      } else if (job.type.startsWith('service.')) {
        this.finish(job, 'succeeded', await runServiceOperation(this, context));
      } else throw new Problem(400, 'Unsupported operation.');
    } catch (error) {
      const state = error.partial ? 'recovery_required' : controller.signal.aborted ? 'canceled' : error.status === 503 ? 'blocked' : 'failed';
      const tail = error.output ? this.store.redact(String(error.output)).trim().split('\n').filter(Boolean).slice(-4).join(' | ').slice(-600) : '';
      const message = (error.message || 'Operation failed.') + (tail ? ' Output tail: ' + tail : '');
      this.log(job.id, message); this.finish(job, state, null, this.store.redact(message));
      if (job.type === 'database.provision') { const db = this.store.get('database', job.resourceId); if (db) this.store.put('database', { ...db, state }); }
      if (job.type.startsWith('website.')) { const site = this.store.get('website', job.resourceId); if (site) this.store.put('website', { ...site, status: state === 'recovery_required' ? 'blocked' : 'failed', lastError: this.store.redact(error.message || 'The website operation failed.') }); }
      if (job.type.startsWith('service.')) { const service = this.store.get('service', job.resourceId); if (service && job.type !== 'service.uninstall') this.store.put('service', { ...service, state: state === 'recovery_required' ? 'blocked' : 'failed', lastError: this.store.redact(error.message || 'The service operation failed.') }); }
      const source = deploymentSource || this.store.get('source', job.input.sourceId); if (source?.kind === 'github') await this.feedback(source, error.partial ? 'error' : 'failure', error.partial ? 'Publication needs administrator review' : 'Deployment did not publish a new release', message => this.log(job.id, message));
    } finally { if (job.type === 'ai.run') this.store.forget(job.input.promptRef); if (job.input.messageRef && this.store.get('operation', job.id)?.state !== 'recovery_required') { this.store.forget(job.input.messageRef); for (const id of job.input.attachmentIds || []) { const attachment = this.store.get('mailUpload', id); if (attachment) { this.store.forget(attachment.contentRef); this.store.remove('mailUpload', id); } } } this.running.delete(job.id); }
    return true;
  }
  finish(job, state, outcome, error) {
    const latest = this.store.get('operation', job.id); this.store.put('operation', { ...latest, state, ...(outcome ? { result: outcome } : {}), ...(error ? { error } : {}), finishedAt: now() });
    this.store.audit({ id: job.actorId }, job.type, job.resourceId, state);
  }
  async pruneDeployments(context, record) {
    const keep = 10;
    const releases = this.store.list('release').filter(item => item.appId === context.app.id).sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
    const keepIds = new Set(releases.slice(-keep).map(item => item.id)); keepIds.add(record.id);
    const stale = releases.filter(item => !keepIds.has(item.id));
    if (!stale.length) return;
    const keepTags = [...new Set(releases.slice(-keep).map(item => item.image).filter(Boolean))];
    let reclaimed = 0;
    try { if (this.driver?.pruneImages) reclaimed = await this.driver.pruneImages({ ...context, release: record }, keepTags); } catch { /* Image cleanup is best effort; it retries on the next deployment. */ }
    for (const item of stale) this.store.put('release', { ...item, state: 'pruned', image: null, container: null });
    this.log(context.job.id, `Retained the ${Math.min(keep, releases.length)} most recent releases. ${stale.length} older release record${stale.length === 1 ? '' : 's'} and ${reclaimed || 0} unused image${reclaimed === 1 ? '' : 's'} were reclaimed.`);
  }
  async feedback(source, state, description, log) { try { await this.github.status(source.repository, source.commit, state, description, this.options.publicURL ? `${this.options.publicURL}/#deployments` : null); } catch (error) { log('GitHub status delivery failed: ' + error.message); } }
  environment(app) {
    const env = Object.fromEntries(app.env.map(entry => [entry.key, this.store.reveal(entry.secretRef)]));
    for (const binding of app.bindings) {
      const resource = this.store.get(binding.kind, binding.resourceId); if (!resource) continue;
      if (binding.kind === 'database') {
        const protocol = resource.engine === 'mysql' ? 'mysql' : 'postgresql';
        const account = binding.userId ? this.store.get('databaseUser', binding.userId) : null; if (binding.userId) ensure(account?.state === 'ready' && account.grants.some(grant => grant.databaseId === resource.id), 'The bound database user is not ready or no longer has access.', 409, 'dependency_not_ready');
        const dbUsername = account?.username || resource.username;
        const host = resource.host || `drevanta-${resource.engine}`, password = this.store.reveal(account?.passwordRef || resource.passwordRef), port = resource.port || (resource.engine === 'mysql' ? 3306 : 5432), ssl = resource.external ? { rejectUnauthorized: true, ...(resource.caRef ? { ca: this.store.reveal(resource.caRef) } : {}) } : undefined;
        env[binding.variable] = `${protocol}://${encodeURIComponent(dbUsername)}:${encodeURIComponent(password)}@${host.includes(':') ? '[' + host + ']' : host}:${port}/${resource.database}${resource.external && resource.engine === 'postgres' ? '?sslmode=verify-full' : ''}`;
        env[binding.variable + '_CONFIG'] = JSON.stringify({ host, port, database: resource.database, user: dbUsername, password, ...(ssl ? { ssl } : {}) });
      } else if (binding.kind === 'mailbox') {
        const config = mailEnvironment(this, resource), prefix = binding.variable;
        Object.assign(env, { [prefix + '_HOST']: config.host, [prefix + '_PORT']: String(config.port), [prefix + '_SECURE']: 'true', [prefix + '_USER']: config.auth.user, [prefix + '_PASSWORD']: config.auth.pass, [prefix + '_CONFIG']: JSON.stringify(config) });
      } else if (binding.kind === 'bucket') {
        env[binding.variable] = this.store.reveal(binding.credentialRef);
        ensure(this.options.publicURL?.startsWith('https://'), 'A storage-bound backend needs the control plane’s reachable HTTPS address. Configure DREVANTA_PUBLIC_URL before deploying this binding.', 409, 'storage_endpoint_required');
        env[binding.variable + '_URL'] = `${this.options.publicURL}/api/v1/storage/${resource.id}/objects`;
      }
    }
    return env;
  }
  async webhook(bytes, headers) {
    this.github.verify(bytes, headers['x-hub-signature-256']); const delivery = headers['x-github-delivery'];
    ensure(typeof delivery === 'string' && /^[a-zA-Z0-9-]{1,120}$/.test(delivery), 'Missing GitHub delivery identifier.');
    const previous = this.store.db.prepare('SELECT * FROM deliveries WHERE id=?').get(delivery), hash = digest(bytes);
    if (previous) { ensure(previous.digest === hash, 'Delivery identifier reused for another payload.', 409); return JSON.parse(previous.result); }
    const payload = JSON.parse(bytes.toString()), config = this.github.config();
    ensure(String(payload.installation?.id) === config.installationId, 'The event belongs to another GitHub installation.', 403);
    const jobs = [];
    if (headers['x-github-event'] === 'installation' && ['deleted', 'suspend'].includes(payload.action)) {
      this.store.put('integration', { ...config, status: 'disconnected' });
      for (const actor of this.store.list('credential').filter(item => item.kind === 'github')) this.store.put('credential', { ...actor, revokedAt: now() });
    }
    if (headers['x-github-event'] === 'push' && !payload.deleted) {
      ensure(config.status !== 'disconnected', 'The GitHub App installation is disconnected. Reconnect and test it before accepting deployments.', 403);
      ensure(/^[a-f0-9]{40}$/.test(payload.after || ''), 'Missing exact GitHub commit.');
      for (const app of this.store.list('application').filter(item => item.source?.kind === 'github' && item.source.autoDeploy && item.source.repository === payload.repository?.full_name && payload.ref === `refs/heads/${item.source.branch}`)) {
        let actor = this.store.get('credential', `github_${app.id}`);
        if (!actor || actor.revokedAt) actor = this.store.put('credential', { id: `github_${app.id}`, kind: 'github', owner: false, scopes: ['apps:read', 'sources:write', 'deployments:write'], projectIds: [app.projectId], expiresAt: '2099-01-01T00:00:00.000Z', hash: digest(randomBytes(32)), revokedAt: null });
        for (const pending of this.store.list('operation').filter(item => item.resourceId === app.id && item.state === 'queued' && item.type === 'deployment.create' && item.input.githubCommit)) this.finish(pending, 'canceled', { reason: 'Superseded by a newer GitHub push.' });
        jobs.push(this.enqueue(actor, 'deployment.create', app, { githubCommit: payload.after, expectedRevision: app.configRevision }, `github:${delivery}:${app.id}`, 'deployments:write').id);
      }
    }
    const response = { accepted: true, operationIds: jobs };
    this.store.db.prepare('INSERT INTO deliveries(id,digest,result) VALUES(?,?,?)').run(delivery, hash, JSON.stringify(response)); return response;
  }
  async handle(actor, method, path, input = {}, context = {}) {
    const create = (path.startsWith('/email/') && !['GET', 'HEAD'].includes(method) && !path.endsWith('/credentials')) || method === 'POST' && (['/projects', '/applications', '/databases', '/storage', '/ai/runs', '/file-archives', '/database-users', '/domains', '/domain-addresses'].includes(path) || /^\/applications\/[^/]+\/(?:sources(?:\/folder)?|files\/archive)$/.test(path) || /^\/storage\/[^/]+\/objects$/.test(path));
    if (!create) return this.dispatch(actor, method, path, input, context);
    const key = context.idempotencyKey;
    ensure(key && /^[\w.:/-]{8,160}$/.test(key), 'Provide an Idempotency-Key header of 8–160 characters.', 428, 'idempotency_required');
    const id = digest(actor.id + ':' + key), fingerprint = digest(JSON.stringify({ method, path, input, ...(context.raw ? { raw: digest(context.raw) } : {}), ...(context.query?.size ? { query: context.query.toString() } : {}) })), previous = this.store.get('request', id);
    if (previous) {
      ensure(previous.fingerprint === fingerprint, 'That request key was already used for different input.', 409, 'idempotency_conflict');
      if (previous.response) return previous.response;
      if (previous.error) throw new Problem(previous.error.status, previous.error.message, previous.error.code);
      throw new Problem(409, 'The original request is still pending or needs recovery. Inspect existing resources before submitting a new request.', 'request_pending');
    }
    this.store.put('request', { id, fingerprint, state: 'pending', at: now() });
    try { const response = await this.dispatch(actor, method, path, input, context); this.store.put('request', { id, fingerprint, state: 'complete', response }); return response; }
    catch (error) { this.store.put('request', { id, fingerprint, state: 'failed', error: { status: error.status || 500, message: this.store.redact(error.message), code: error.code || 'request_failed' } }); throw error; }
  }
  async dispatch(actor, method, path, input = {}, context = {}) {
    const parts = path.split('/').filter(Boolean), [collection, id, action, detail] = parts, key = context.idempotencyKey;
    const domainResult = await domainOperations(this, actor, method, parts, input, context); if (domainResult) return domainResult;
    const databaseResult = await databaseOperations(this, actor, method, parts, input, context); if (databaseResult) return databaseResult;
    const mailResult = await mailOperations(this, actor, method, parts, input, context); if (mailResult) return mailResult;
    if (parts[0] === 'websites') ensure(this.options.websites === true, 'Website hosting is disabled on this server. Set DREVANTA_WEBSITES=1 to enable it.', 503, 'websites_disabled');
    const websiteResult = await websiteOperations(this, actor, method, parts, input, context); if (websiteResult) return websiteResult;
    const serviceResult = await serviceOperations(this, actor, method, parts, input, context); if (serviceResult) return serviceResult;
    if (collection === 'overview' && method === 'GET') return result(await overview(this, actor));
    if (collection === 'metrics' && method === 'GET') {
      owner(actor);
      const hours = Number(context.query?.get('hours') || 24), samples = this.telemetry.history(hours), recent = this.telemetry.history(24);
      return result({ retentionHours: 24, sampledAt: samples.at(-1)?.at || null, alerts: this.telemetry.alertsFrom(recent), samples });
    }
    if (collection === 'file-archives') return fileArchives(this, actor, method, id, input, context);
    if (collection === 'mfa') return mfaRequest(this, actor, method, id, input);
    if (collection === 'session') {
      if (method === 'GET') { const owner = actor.owner ? this.store.get('owner', 'owner') : null; return result({ owner: !!actor.owner, scopes: actor.owner ? SCOPES : actor.scopes, projectIds: actor.projectIds, expiresAt: actor.expiresAt, ...(owner ? { email: owner.email || null, username: owner.username || null } : {}) }); }
      if (method === 'DELETE') { this.store.put('credential', { ...actor, revokedAt: now() }); return result({ signedOut: true }); }
    }
    if (collection === 'projects') {
      if (method === 'GET') return result(this.visible(actor, 'project', 'apps:read'));
      owner(actor);
      if (method === 'POST') { const record = this.store.create('project', { name: label(input.name), aiPolicy: { allowDeploy: false } }); this.store.audit(actor, 'project.create', record.id); return result(record, 201); }
      if (method === 'PATCH') { const project = this.store.get('project', id); ensure(project, 'Project not found.', 404); const updated = this.store.put('project', { ...project, ...(input.name ? { name: label(input.name) } : {}), ...(input.aiPolicy ? { aiPolicy: { allowDeploy: input.aiPolicy.allowDeploy === true } } : {}) }); this.store.audit(actor, 'project.configure', id); return result(updated); }
    }
    if (collection === 'tokens') {
      owner(actor);
      if (method === 'GET') return result(this.store.list('credential').filter(value => value.kind === 'agent').map(publicCredential));
      if (method === 'POST') return result(issueCredential(this.store, actor, input), 201);
      if (method === 'DELETE') { const token = this.store.get('credential', id); ensure(token?.kind === 'agent', 'Token not found.', 404); if (token.revokedAt) { this.store.remove('credential', id); this.store.audit(actor, 'credential.delete', id); return result({ deleted: true }); } this.store.put('credential', { ...token, revokedAt: now() }); this.store.audit(actor, 'credential.revoke', id); return result({ revoked: true }); }
    }
    if (collection === 'audit' && method === 'GET') { owner(actor); return result(this.store.audits()); }
    if (collection === 'applications') {
      if (!id && method === 'GET') return result(this.visible(actor, 'application', 'apps:read').map(app => this.safeApplication(app)));
      if (!id && method === 'POST') {
        this.resource(actor, 'project', input.projectId, 'apps:write');
        ensure(this.store.list('application').filter(app => app.projectId === input.projectId).length < 50, 'This project has reached its application limit.', 409);
        const app = this.store.create('application', { projectId: input.projectId, name: label(input.name, 63), framework: 'node', rootDirectory: '.', port: 3000, buildCommand: '', startCommand: 'npm start', source: { kind: 'zip' }, env: [], bindings: [], configRevision: 1, observedState: 'draft', activeReleaseId: null });
        await mkdir(this.workspace(app.id), { recursive: true, mode: 0o700 }); this.store.audit(actor, 'application.create', app.id); syncDefaultAddress(this, app); return result(this.safeApplication(app), 201);
      }
      const readScope = ['sources', 'files', 'logs'].includes(action) ? action === 'files' ? 'files:read' : action === 'logs' ? 'logs:read' : 'apps:read' : 'apps:read';
      const app = this.resource(actor, 'application', id, method === 'GET' ? readScope : action === 'previews' ? 'deployments:write' : action === 'sources' ? 'sources:write' : action === 'files' ? 'files:write' : action === 'deployments' || ['restart', 'stop'].includes(action) ? 'deployments:write' : 'apps:write');
      if (!action && method === 'GET') return result(this.safeApplication(app));
      if (!action && method === 'PATCH') {
        ensure(input.expectedRevision === app.configRevision, 'The application changed. Refresh before saving.', 409, 'stale_revision');
        const fields = {};
        if (input.name !== undefined) fields.name = label(input.name, 63);
        if (input.rootDirectory !== undefined) fields.rootDirectory = relativePath(input.rootDirectory);
        if (input.folderPath !== undefined) fields.folderPath = relativePath(input.folderPath);
        if (input.publishDirectory !== undefined) fields.publishDirectory = relativePath(input.publishDirectory);
        if (input.healthPath !== undefined) { ensure(typeof input.healthPath === 'string' && /^\/(?!\/)[^\r\n\0]{0,250}$/.test(input.healthPath), 'Enter a local HTTP health path.'); fields.healthPath = input.healthPath; }
        if (input.hostname !== undefined) { ensure(!input.hostname || /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(input.hostname), 'Enter a valid hostname.'); ensure(!app.activeReleaseId || !app.hostname || input.hostname === app.hostname, 'A serving hostname cannot be removed or renamed until its existing route is migrated by the administrator.', 409, 'route_migration_required'); fields.hostname = input.hostname || null; }
        if (input.port !== undefined) { ensure(Number.isInteger(input.port) && input.port >= 1024 && input.port <= 65535, 'Choose an application port between 1024 and 65535.'); fields.port = input.port; }
        if (input.framework !== undefined) { ensure(['node', 'static', 'php'].includes(input.framework), 'Choose a supported runtime.'); fields.framework = input.framework; }
        if (input.nodeVersion !== undefined) { ensure(['22', '24'].includes(input.nodeVersion), 'Choose Node.js 22 or 24.'); fields.nodeVersion = input.nodeVersion; }
        if (input.buildMode !== undefined) { ensure(['auto', 'dockerfile'].includes(input.buildMode), 'Choose automatic or Dockerfile packaging.'); fields.buildMode = input.buildMode; }
        if (input.detectedFramework !== undefined) { ensure(['Node.js', 'Next.js', 'Static'].includes(input.detectedFramework), 'Choose a supported application type.'); fields.detectedFramework = input.detectedFramework; }
        if (input.memoryMB !== undefined) { ensure(Number.isInteger(input.memoryMB) && input.memoryMB >= 64 && input.memoryMB <= 8192, 'Choose a memory limit between 64 and 8192 MiB.'); fields.memoryMB = input.memoryMB; }
        if (input.restartOnFailure !== undefined) { ensure(typeof input.restartOnFailure === 'boolean', 'Choose whether to restart after failure.'); fields.restartOnFailure = input.restartOnFailure; }
        if (input.buildEnvironment !== undefined) {
          ensure(input.buildEnvironment && typeof input.buildEnvironment === 'object' && !Array.isArray(input.buildEnvironment) && Object.keys(input.buildEnvironment).length <= 30, 'Provide up to 30 public build variables.');
          for (const [key, value] of Object.entries(input.buildEnvironment)) { ensure(/^(?:NEXT_PUBLIC_|VITE_|PUBLIC_|REACT_APP_)[A-Z0-9_]+$/.test(key) && typeof value === 'string' && value.length <= 4096 && !/[\r\n\0]/.test(value), 'Build variables must have a public prefix and contain a single line. Keep secrets in Environment.'); }
          fields.buildEnvironment = input.buildEnvironment;
        }
        for (const field of ['buildCommand', 'startCommand']) if (input[field] !== undefined) { ensure(typeof input[field] === 'string' && input[field].length <= 500 && !input[field].includes('\0'), 'Invalid application command.'); fields[field] = input[field]; }
        if (input.source) { ensure(['github', 'zip', 'folder'].includes(input.source.kind), 'Choose GitHub, ZIP or File Manager.'); fields.source = input.source.kind === 'github' ? { kind: 'github', repository: githubRepository(input.source.repository), branch: label(input.source.branch || 'main', 200), autoDeploy: input.source.autoDeploy === true } : { kind: input.source.kind }; }
        const updated = this.store.put('application', { ...app, ...fields, configRevision: app.configRevision + 1 }); this.store.audit(actor, 'application.configure', id); return result(this.safeApplication(updated));
      }
      if (!action && method === 'DELETE') {
        ensure(context.query?.get('confirm') === app.name, 'Type the exact application name to confirm deletion. Nothing was removed.', 409, 'confirm_required');
        ensure(!this.store.list('operation').some(item => item.resourceId === id && !terminal.has(item.state)), 'Wait for queued or running operations to finish before deleting this application.', 409);
        ensure(this.driver?.destroy, 'The VPS execution adapter is not enabled. The application was not removed.', 503, 'host_not_configured');
        const observed = await this.driver.destroy({ app, store: this.store, log: () => {} });
        for (const address of this.store.list('domainAddress').filter(item => item.destination?.appId === id || item.routeId === id)) {
          const current = this.store.get('domainAddress', address.id); if (!current) continue;
          this.store.put('domainAddress', { ...current, destination: { kind: 'none' }, routeId: current.routeId === id ? null : current.routeId, ssl: false, certificate: { state: 'pending' }, liveStatus: { label: 'Choose destination', tone: 'gray', dnsReady: false, hint: 'The application was deleted. Assign a new destination, then publish.' } });
        }
        for (const credential of this.store.list('mediaCredential').filter(item => item.appId === id)) this.store.put('mediaCredential', { ...credential, revokedAt: now() });
        const githubCredential = this.store.get('credential', 'github_' + id); if (githubCredential) this.store.put('credential', { ...githubCredential, revokedAt: now() });
        for (const source of this.store.list('source').filter(item => item.appId === id)) { await rm(source.directory, { recursive: true, force: true }); this.store.remove('source', source.id); }
        for (const release of this.store.list('release').filter(item => item.appId === id)) this.store.remove('release', release.id);
        await rm(this.workspace(id), { recursive: true, force: true });
        for (const scheduled of this.store.list('cronJob').filter(item => item.applicationId === id)) this.store.put('cronJob', { ...scheduled, applicationId: null, enabled: false, nextRunAt: null, lastState: 'unassigned' });
        this.store.remove('application', id);
        this.store.audit(actor, 'application.delete', id, 'succeeded');
        return result({ deleted: true, ...observed });
      }
      if (action === 'environment' && method === 'PUT') {
        ensure(input.expectedRevision === app.configRevision, 'Refresh the application before changing its environment.', 409);
        envName(input.key); ensure(!['DREVANTA_MASTER_KEY', 'DREVANTA_OWNER_PASSWORD'].includes(input.key), 'That variable is reserved.');
        ensure(!app.bindings.some(binding => bindingVariableKeys(binding).includes(input.key)), 'This variable is supplied by a resource binding. Choose a different name.', 409);
        const existing = app.env.find(entry => entry.key === input.key); const env = app.env.filter(entry => entry.key !== input.key);
        if (!input.remove) { ensure(typeof input.value === 'string' && input.value.length <= 16000, 'Enter a value of at most 16,000 characters.'); env.push({ key: input.key, secretRef: this.store.secret(input.value) }); }
        const updated = this.store.put('application', { ...app, env, configRevision: app.configRevision + 1 }); this.store.audit(actor, 'application.environment', id); return result(this.safeApplication(updated));
      }
      if (action === 'bindings' && method === 'POST') {
        ensure(['database', 'bucket'].includes(input.kind), 'Choose a database or private storage resource.');
        const dependency = this.resource(actor, input.kind, input.resourceId, input.kind === 'database' ? 'databases:read' : 'storage:read'); ensure(dependency.projectId === app.projectId, 'Resources must belong to the same project.', 403);
        const variable = input.variable || (input.kind === 'database' ? 'DATABASE_URL' : 'DREVANTA_MEDIA_TOKEN'); envName(variable);
        ensure(!app.bindings.some(binding => binding.kind === 'mailbox' && bindingVariableKeys(binding).some(key => [variable, variable + '_CONFIG', variable + '_URL'].includes(key))), 'Choose a variable that does not collide with the mailbox SMTP binding.', 409);
        ensure(!app.env.some(entry => [variable, variable + '_CONFIG', variable + '_URL'].includes(entry.key)), 'Remove colliding manual environment values before binding this variable.', 409);
        const old = app.bindings.find(item => item.variable === variable);
        if (old?.kind === input.kind && old.resourceId === dependency.id && input.rotate !== true) return result(this.safeApplication(app));
        const binding = { kind: input.kind, resourceId: dependency.id, variable };
        if (input.kind === 'bucket') {
          const token = newSecret('dv_media'); binding.credentialRef = this.store.secret(token);
          const credential = this.store.create('mediaCredential', { hash: digest(token), appId: app.id, projectId: app.projectId, bucketId: dependency.id, revokedAt: null }); binding.credentialId = credential.id;
        }
        const updated = this.store.put('application', { ...app, bindings: [...app.bindings.filter(item => item.variable !== variable), binding], configRevision: app.configRevision + 1 }); this.store.audit(actor, 'application.bind', id);
        return result(this.safeApplication(updated), 201);
      }
      if (action === 'sources' && method === 'GET') return result(this.store.list('source').filter(item => item.appId === id).map(item => this.safeSource(item)));
      if (action === 'sources' && method === 'POST') {
        let bytes = context.raw;
        if (detail === 'folder') { const path = await this.filePath(id, input.path || '.'); bytes = createZip(await projectEntries(path)); }
        ensure(Buffer.isBuffer(bytes), 'Upload a source ZIP.', 400);
        return result(await this.source(actor, id, bytes, detail === 'folder' ? 'folder' : 'zip', { filename: context.filename }), 201);
      }
      if (action === 'files') {
        const path = await this.filePath(id, input.path || context.query?.get('path') || '.');
        if (method === 'POST' && detail === 'archive') {
          const bytes = context.query?.get('artifact') ? await archiveBytes(this, actor, context.query.get('artifact'), app.projectId) : context.raw;
          ensure(Buffer.isBuffer(bytes) && bytes.length, 'Upload a project ZIP.');
          ensure(path !== this.workspace(id), 'Extract into a new subfolder.');
          try { await lstat(path); throw new Problem(409, 'The extraction folder already exists. Choose a new folder.'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
          const archive = inspectZip(bytes); try { await extractZip(archive, path); } catch (error) { await rm(path, { recursive: true, force: true }); throw error; }
          this.store.audit(actor, 'project.archive.extract', id); return result({ path: input.path || context.query.get('path'), files: archive.entries.length, deployRequired: true }, 201);
        }
        if (method === 'GET') {
          const stat = await lstat(path);
          if (stat.isDirectory()) { const entries = []; for (const entry of await readdir(path, { withFileTypes: true })) if (!entry.isSymbolicLink() && entry.name !== '.env' && !entry.name.startsWith('.env.')) { const metadata = await lstat(join(path, entry.name)); entries.push({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file', bytes: metadata.size, modifiedAt: metadata.mtime.toISOString() }); } return result({ path: input.path || context.query?.get('path') || '.', entries }); }
          ensure(stat.isFile() && stat.size <= 1024 * 1024, 'Only text files up to 1 MiB can be edited here.'); const bytes = await readFile(path); ensure(!bytes.includes(0), 'Use source upload for binary files.'); return result({ content: bytes.toString('utf8') });
        }
        if (method === 'PUT') { ensure(path !== this.workspace(id), 'Choose a file or subfolder.'); await mkdir(resolve(path, '..'), { recursive: true, mode: 0o700 }); if (input.directory) await mkdir(path, { recursive: true, mode: 0o700 }); else { ensure(typeof input.content === 'string' && Buffer.byteLength(input.content) <= 1024 * 1024, 'Enter text up to 1 MiB.'); await writeFile(path, input.content, { mode: 0o600 }); } this.store.audit(actor, 'project.file.write', id); return result({ saved: true, deployRequired: true }); }
        if (method === 'DELETE') { ensure(path !== this.workspace(id), 'The application workspace itself cannot be removed.'); const trash = join(this.store.directory, 'trash', randomUUID()); await mkdir(resolve(trash, '..'), { recursive: true, mode: 0o700 }); await rename(path, trash); this.store.audit(actor, 'project.file.trash', id); return result({ removed: true, retainedInTrash: true, deployRequired: true }); }
      }
      if (action === 'deployments' && method === 'GET') return result(this.store.list('operation').filter(item => item.resourceId === id && item.type === 'deployment.create'));
      if (action === 'releases' && method === 'GET') return result(this.store.list('release').filter(item => item.appId === id).map(item => ({ ...item, state: item.id === app.activeReleaseId ? 'active' : item.state || 'retired' })).reverse());
      if (action === 'runtime-logs' && method === 'GET') { allow(actor, 'logs:read', app.projectId); ensure(this.driver?.runtimeLogs, 'Runtime log inspection is not enabled.', 503, 'host_not_configured'); return result(await this.driver.runtimeLogs({ app, store: this.store, signal: AbortSignal.timeout(15000), log() {} })); }
      if (action === 'logs' && method === 'GET') return result(this.store.list('operation').filter(item => item.resourceId === id).flatMap(item => item.logs.map(line => ({ operationId: item.id, ...line }))).slice(-400));
      if (action === 'deployments' && method === 'POST') {
        ensure(input.expectedRevision === app.configRevision, 'Refresh the application and provide its current expectedRevision.', 409, 'stale_revision');
        const source = input.sourceId && this.store.get('source', input.sourceId); ensure(source?.appId === id || (!input.sourceId && app.source.kind === 'github'), 'Choose an existing source snapshot or configured GitHub source.');
        return result(this.enqueue(actor, 'deployment.create', app, { ...(source ? { sourceId: source.id } : {}), expectedRevision: app.configRevision }, key, 'deployments:write'), 202);
      }
      if (action === 'previews') {
        if (!detail && method === 'GET') return result(this.store.list('preview').filter(item => item.appId === id).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')));
        if (!detail && method === 'POST') {
          ensure(this.store.list('preview').filter(item => item.appId === id && item.state === 'ready').length < 3, 'This application already runs three previews. Let one expire or stop it first.', 409);
          const sourceId = input.sourceId || app.lastSourceId || this.store.get('release', app.activeReleaseId)?.sourceId;
          const source = sourceId && this.store.get('source', sourceId); ensure(source?.appId === id, 'Upload or deploy a source snapshot before opening a preview.', 409);
          return result(this.enqueue(actor, 'application.preview', app, { sourceId: source.id, previewId: 'preview_' + randomUUID(), expectedRevision: app.configRevision }, key, 'deployments:write'), 202);
        }
        const preview = this.store.list('preview').find(item => item.id === detail && item.appId === id); ensure(preview, 'Preview not found.', 404);
        if (method === 'DELETE') { ensure(preview.state === 'ready', 'This preview is not running.', 409); return result(this.enqueue(actor, 'application.previewStop', app, { previewId: preview.id, container: preview.container }, key, 'deployments:write'), 202); }
        if (parts[4] === 'promote' && method === 'POST') { ensure(preview.sourceId && this.store.get('source', preview.sourceId)?.appId === id, 'The preview source snapshot is no longer available.', 409); return result(this.enqueue(actor, 'deployment.create', app, { sourceId: preview.sourceId, expectedRevision: app.configRevision }, key, 'deployments:write'), 202); }
        throw new Problem(404, 'Preview operation not found.');
      }
      if (['restart', 'stop'].includes(action) && method === 'POST') return result(this.enqueue(actor, `application.${action}`, app, { expectedRevision: app.configRevision }, key, 'deployments:write'), 202);
    }
    if (collection === 'databases') {
      if (!id && method === 'GET') return result(this.visible(actor, 'database', 'databases:read').map(db => this.safeDatabase(db)));
      if (!id && method === 'POST') {
        this.resource(actor, 'project', input.projectId, 'databases:write'); ensure(['mysql', 'postgres'].includes(input.engine), 'Choose MySQL or PostgreSQL.');
        const name = databaseName(input.database); ensure(!this.store.list('database').some(db => !db.external && db.engine === input.engine && db.database === name), 'That managed database name is already in use.', 409);
        const external = input.external === true; if (external) owner(actor);
        if (!external) permission(input.engine, input.role, input.privileges);
        const account = external ? null : initialUser(this, actor, input);
        const password = external ? input.password : this.store.reveal(account.passwordRef); ensure(typeof password === 'string' && password.length >= 1 && password.length <= 200, 'Enter the external database password.');
        const database = this.store.create('database', { projectId: input.projectId, engine: input.engine, database: name, username: external ? label(input.username, 100) : account.username, passwordRef: external ? this.store.secret(password) : account.passwordRef, ...(!external ? { userId: account.id } : {}), external, ...(external ? { host: label(input.host, 253), port: Number(input.port || (input.engine === 'mysql' ? 3306 : 5432)), ...(input.ca ? { caRef: this.store.secret(input.ca) } : {}) } : {}), state: external ? 'unverified' : 'pending', hasData: external });
        if (!external) assignInitial(this, database, account, input);
        const job = this.enqueue(actor, external ? 'database.test' : 'database.provision', database, {}, key, 'databases:write'); return result({ database: this.safeDatabase(database), operation: job }, 202);
      }
      const database = this.resource(actor, 'database', id, method === 'GET' ? 'databases:read' : 'databases:write');
      if (!action && method === 'GET') return result(this.safeDatabase(database));
      if (!action && method === 'DELETE') {
        const bound = this.store.list('application').filter(app => (app.bindings || []).some(binding => binding.kind === 'database' && binding.resourceId === id));
        ensure(!bound.length, 'Unlink the bound applications first: ' + bound.map(app => app.name).join(', ') + '.', 409);
        this.store.audit(actor, 'database.delete', id);
        if (database.external) { this.store.remove('database', id); this.store.forget(database.passwordRef); if (database.caRef) this.store.forget(database.caRef); return result({ removed: true }); }
        return result(this.enqueue(actor, 'database.delete', database, {}, key, 'databases:write'), 202);
      }
      if (action === 'test' && method === 'POST') return result(this.enqueue(actor, 'database.test', database, {}, key, 'databases:write'), 202);
      if (action === 'backups' && detail && method === 'GET') { const backup = this.store.get('operation', detail); ensure(backup?.resourceId === id && backup.type === 'database.backup' && backup.state === 'succeeded' && backup.result?.sha256, 'A completed backup for this database is required.', 404); return { status: 200, file: join(this.store.directory, 'backups', detail + '.sql'), type: 'application/sql', filename: database.database + '.sql' }; }
      if (action === 'backups' && method === 'POST') { ensure(!database.external, 'Back up an external database using its hosting provider first.'); return result(this.enqueue(actor, 'database.backup', database, {}, key, 'databases:write'), 202); }
      if (action === 'pitr' && method === 'POST') { ensure(!database.external && database.state === 'ready', 'Choose a ready managed database.', 409); ensure(['mysql', 'postgres'].includes(database.engine), 'Point-in-time recovery is available for managed MySQL and PostgreSQL databases.', 409); return result(this.enqueue(actor, 'database.pitr', database, { targetTime: String(input.targetTime || '') }, key, 'databases:write'), 202); }
      if (action === 'imports' && method === 'POST') {
        ensure(!database.external && database.state === 'ready', 'Choose a ready database managed by Drevanta.', 409);
        ensure(key && /^[\w.:/-]{8,160}$/.test(key), 'Provide an Idempotency-Key header of 8–160 characters.', 428, 'idempotency_required');
        let bytes = context.raw; ensure(bytes?.length, 'Upload an SQL dump.'); if (bytes[0] === 0x1f && bytes[1] === 0x8b) { try { bytes = gunzipSync(bytes, { maxOutputLength: 100 * 1024 * 1024 }); } catch { throw new Problem(400, 'The compressed SQL dump is corrupt or exceeds 100 MiB.'); } }
        ensure(bytes.length <= 100 * 1024 * 1024 && !bytes.includes(0), 'Upload a text SQL dump of at most 100 MiB.');
        const sql = bytes.toString('utf8');
        ensure(!/^\s*\\(?!\.$|N(?:\t|$)|(?:un)?restrict [a-zA-Z0-9]+$)/m.test(sql) && !/^\s*(system|source|tee|pager)\s/im.test(sql), 'Client-side commands are not accepted in SQL imports. Export a database-only SQL dump.');
        ensure(!/\b(?:CREATE\s+USER|ALTER\s+USER|GRANT\s|REVOKE\s|INTO\s+OUTFILE|INSTALL\s+PLUGIN|LOAD\s+DATA\s+LOCAL)\b/i.test(sql), 'Remove server accounts, global grants and filesystem commands from the dump.');
        const sha256 = digest(bytes), prior = this.store.db.prepare('SELECT operation_id FROM idempotency WHERE actor=? AND key=?').get(actor.id, key);
        if (prior) { const operation = this.store.get('operation', prior.operation_id); ensure(operation?.type === 'database.import' && operation.resourceId === id && operation.input.sha256 === sha256, 'That idempotency key was already used for different input.', 409, 'idempotency_conflict'); return result(operation, 202); }
        const backupId = context.query?.get('backup'), backup = this.store.get('operation', backupId), overwriteAuthorized = !!(actor.owner && context.query?.get('confirm') === database.database && backup?.type === 'database.backup' && backup.resourceId === id && backup.state === 'succeeded');
        if (database.hasData) ensure(overwriteAuthorized, 'Confirm the target database name and create a successful backup before importing into existing data.', 409);
        const artifactId = `import_${randomUUID()}`, path = join(this.store.directory, 'imports', artifactId + '.sql'); await mkdir(resolve(path, '..'), { recursive: true, mode: 0o700 }); await writeFile(path, bytes, { mode: 0o600, flag: 'wx' });
        return result(this.enqueue(actor, 'database.import', database, { artifactId, sha256, overwriteAuthorized, ...(overwriteAuthorized ? { backupId } : {}) }, key, 'databases:write'), 202);
      }
    }
    if (collection === 'storage') return this.storageRequest(actor, method, id, action, detail, input, { ...context, subaction: parts[4] });
    if (collection === 'operations') {
      if (!id && method === 'GET') return result(this.visible(actor, 'operation', 'jobs:read').slice(-100).reverse());
      const job = this.resource(actor, 'operation', id, method === 'GET' ? 'jobs:read' : 'jobs:cancel');
      if (method === 'GET') return result(job);
      if (method === 'DELETE') { ensure(!terminal.has(job.state), 'This operation has already finished.', 409); this.store.audit(actor, 'operation.cancel', id); if (job.state === 'queued') this.finish(job, 'canceled', { reason: 'Canceled before execution.' }); else { this.running.get(id)?.abort(); this.store.put('operation', { ...job, cancelRequestedAt: now() }); } return result({ cancelRequested: true }); }
    }
    if (collection === 'integrations' && id === 'github') {
      owner(actor);
      if (method === 'GET' && !action) return result(this.github.publicConfig());
      if (method === 'PUT') { const data = this.github.save(input); this.store.audit(actor, 'github.configure', 'github'); return result(data); }
      if (method === 'POST' && action === 'test') return result(await this.github.test());
      if (method === 'GET' && action === 'repositories') return result(await this.github.repositories());
      if (method === 'GET' && action === 'branches') return result(await this.github.branches(context.query?.get('repository')));
      if (method === 'POST' && action === 'manifest') return result(this.github.manifest(actor));
    }
    if (collection === 'ssh-keys') {
      owner(actor);
      if (method === 'GET') return result({ ...this.store.get('setting', 'ssh'), account: this.store.get('setting', 'ssh')?.account || this.options.sshAccount || null, host: this.options.serverIP || null, available: !!this.options.proxySocket || !!this.options.sshHome, configured: !!this.store.get('setting', 'ssh') || !!this.options.sshHome, keys: this.store.list('sshKey').map(({ key: hidden, ...record }) => record) });
      if (method === 'POST') { const parsed = sshPublicKey(input.publicKey); const activeKeys = this.store.list('sshKey'); ensure(activeKeys.length < 25 && Buffer.byteLength(JSON.stringify([...activeKeys.map(record => record.key), parsed.key])) < 30000, 'This managed SSH account supports up to 25 keys and 30 KiB of public-key data.'); ensure(!activeKeys.some(record => record.fingerprint === parsed.fingerprint), 'This key is already registered.', 409); const record = this.store.create('sshKey', { name: label(input.name), ...parsed, authorized: input.authorized !== false, source: input.source === 'uploaded' ? 'uploaded' : 'pasted' }); const job = this.enqueue(actor, 'ssh.reconcile', { id: 'ssh', projectId: null }, {}, key, 'apps:write'); this.store.audit(actor, 'ssh.key.add', record.id); return result({ key: { id: record.id, name: record.name, fingerprint: record.fingerprint, authorized: record.authorized }, operation: job }, 202); }
      if (method === 'PUT') { const record = this.store.get('sshKey', id); ensure(record, 'SSH key not found.', 404); const authorized = input.authorized === true; if (record.authorized !== authorized) { this.store.put('sshKey', { ...record, authorized }); this.store.audit(actor, authorized ? 'ssh.key.authorize' : 'ssh.key.deauthorize', id); } const job = this.enqueue(actor, 'ssh.reconcile', { id: 'ssh', projectId: null }, {}, key, 'apps:write'); return result({ key: { id: record.id, name: record.name, fingerprint: record.fingerprint, authorized }, operation: job }, 202); }
      if (method === 'DELETE') { const record = this.store.get('sshKey', id); ensure(record, 'SSH key not found.', 404); this.store.remove('sshKey', id); this.store.audit(actor, 'ssh.key.delete', id); return result(this.enqueue(actor, 'ssh.reconcile', { id: 'ssh', projectId: null }, {}, key, 'apps:write'), 202); }
    }
    if (collection === 'ssh-key-pairs') {
      owner(actor);
      if (method === 'GET' && !id) return result({ pairs: this.store.list('sshKeyPair').map(({ secretRef, ...pair }) => pair) });
      if (method === 'GET') { const pair = this.store.get('sshKeyPair', id); ensure(pair, 'Key pair not found.', 404); return result({ ...pair, privateKey: this.store.reveal(pair.secretRef) }); }
      if (method === 'POST') { ensure(this.driver?.generateSshKey, 'This host cannot generate key pairs. The managed SSH adapter is not configured.', 503, 'host_not_configured'); const name = label(input.name); const type = ['ed25519', 'rsa-4096', 'rsa-2048'].includes(input.type) ? input.type : 'ed25519'; const comment = String(input.comment || '').slice(0, 128); const observed = await this.driver.generateSshKey({ type, comment }); ensure(observed?.privateKey && observed?.publicKey, 'The host did not return a usable key pair.', 502); const parsed = sshPublicKey(observed.publicKey); const existing = this.store.list('sshKey'); ensure(existing.length < 25 && !existing.some(record => record.fingerprint === parsed.fingerprint), 'This key is already registered.', 409); const secretRef = this.store.secret(observed.privateKey, 'sshpair_' + randomUUID()); const pair = this.store.create('sshKeyPair', { name, comment, type, fingerprint: parsed.fingerprint, algorithm: parsed.algorithm, publicKey: parsed.key, fileName: name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'key', secretRef }); const keyRecord = this.store.create('sshKey', { name, ...parsed, authorized: input.authorized !== false, source: 'generated', pairId: pair.id }); const job = this.enqueue(actor, 'ssh.reconcile', { id: 'ssh', projectId: null }, {}, key, 'apps:write'); this.store.audit(actor, 'ssh.pair.generate', pair.id); return result({ pair: { ...pair, secretRef: undefined }, key: { id: keyRecord.id, name: keyRecord.name, fingerprint: keyRecord.fingerprint, authorized: keyRecord.authorized }, operation: job }, 202); }
      if (method === 'DELETE') { const pair = this.store.get('sshKeyPair', id); ensure(pair, 'Key pair not found.', 404); for (const key of this.store.list('sshKey').filter(item => item.pairId === id)) this.store.remove('sshKey', key.id); this.store.remove('sshKeyPair', id); this.store.forget(pair.secretRef); this.store.audit(actor, 'ssh.pair.delete', id); return result(this.enqueue(actor, 'ssh.reconcile', { id: 'ssh', projectId: null }, {}, key, 'apps:write'), 202); }
    }
    if (collection === 'cron-jobs') {
      if (method === 'GET' && !id) {
        if (!actor.owner) { ensure(actor.scopes.includes('jobs:read'), 'Permission required: jobs:read.', 403, 'permission_denied'); return result(this.store.list('cronJob').filter(item => actor.projectIds.includes(item.projectId)).map(job => this.cron.safe(job))); }
        return result(this.store.list('cronJob').map(job => this.cron.safe(job)));
      }
      owner(actor);
      if (method === 'POST' && !id) {
        const schedule = String(input.schedule || '').trim(); ensure(parseCron(schedule), 'Enter a valid five-part cron expression, such as 0 2 * * *.', 400, 'invalid_schedule');
        const command = String(input.command || '').trim(); ensure(command && command.length <= 2000, 'Enter the command to run (up to 2000 characters).', 400);
        const app = this.store.get('application', input.applicationId); ensure(app, 'Choose the application this job runs in.', 400);
        const job = this.store.create('cronJob', { projectId: app.projectId, applicationId: app.id, name: label(input.name, 70), command, schedule, enabled: input.enabled === true, createdAt: now(), nextRunAt: null, lastRunAt: null, lastState: null, lastDurationMs: null, lastExitCode: null });
        this.store.audit(actor, 'cron.create', job.id);
        return result(this.cron.safe(job), 201);
      }
      const cronJob = this.store.get('cronJob', id); ensure(cronJob, 'Cron job not found.', 404);
      if (method === 'PATCH') {
        const fields = {};
        if (input.schedule !== undefined) { ensure(parseCron(input.schedule), 'Enter a valid five-part cron expression, such as 0 2 * * *.', 400, 'invalid_schedule'); fields.schedule = String(input.schedule).trim(); fields.nextRunAt = null; }
        if (input.command !== undefined) { const command = String(input.command).trim(); ensure(command && command.length <= 2000, 'Enter the command to run.', 400); fields.command = command; }
        if (input.name !== undefined) fields.name = label(input.name, 70);
        if (input.enabled !== undefined) { fields.enabled = input.enabled === true; fields.nextRunAt = null; }
        if (input.applicationId !== undefined) { const app = this.store.get('application', input.applicationId); ensure(app, 'Choose an existing application.', 400); fields.applicationId = app.id; fields.projectId = app.projectId; fields.nextRunAt = null; }
        this.store.put('cronJob', { ...cronJob, ...fields });
        this.store.audit(actor, 'cron.configure', cronJob.id);
        return result(this.cron.safe(this.store.get('cronJob', id)));
      }
      if (method === 'DELETE') { this.store.remove('cronJob', id); this.store.audit(actor, 'cron.delete', id); return result({ deleted: true }); }
      if (action === 'runs' && method === 'GET') return result(this.store.list('operation').filter(item => item.type === 'cron.run' && item.input?.cronJobId === id).slice(-15).map(({ input, ...safe }) => safe));
      if (action === 'run' && method === 'POST') {
        const app = this.store.get('application', cronJob.applicationId); ensure(app, 'Assign an application before running this job.', 409);
        ensure(app.observedState === 'running', 'The application is not running. Start it, then run the job.', 409);
        return result(this.enqueue(actor, 'cron.run', app, { cronJobId: cronJob.id, source: 'manual' }, context.idempotencyKey, null), 202);
      }
    }
    if (collection === 'platform-domain') {
      owner(actor);
      if (method === 'GET' && !id) return result(platformDomainState(this));
      if (method === 'POST' && id === 'revert') return result(revertPlatformDomain(this, actor));
      if (method === 'POST' && !id) {
        ensure(this.store.get('installation', 'server')?.completedAt, 'Finish onboarding before changing the platform address.', 409);
        const job = this.enqueue(actor, 'platform.domain', { id: 'server' }, { hostname: String(input.hostname || input.domain || '').trim().toLowerCase() }, key, null);
        return result({ operation: job, state: platformDomainState(this) }, 202);
      }
      throw new Problem(405, 'Use POST to connect a platform domain or POST /platform-domain/revert to use the server IP.');
    }
    if (collection === 'infrastructure') {
      owner(actor);
      if (method !== 'GET') throw new Problem(405, 'Read-only infrastructure status.');
      const summary = { hostExecutionEnabled: this.driver?.enabled === true, scannerConfigured: this.options.scanner === 'clamdscan', sshConfigured: !!this.store.get('setting', 'ssh') || !!this.options.sshHome, health: null };
      if (this.driver?.health) { try { summary.health = await this.driver.health({ store: this.store, log: () => {} }); } catch (error) { summary.healthError = error.message; } }
      const backups = this.store.list('operation').filter(item => item.type === 'database.backup' && item.state === 'succeeded').map(item => item.finishedAt || item.startedAt).sort();
      summary.lastBackupAt = backups.at(-1) || null; summary.backupCount = backups.length;
      this.store.audit(actor, 'infrastructure.view', 'infrastructure');
      return result(summary);
    }
    if (collection === 'account' && id === 'password' && method === 'POST') {
      owner(actor);
      const account = this.store.get('owner', 'owner'); ensure(account, 'Complete initial setup first.', 409);
      ensure(await passwordMatches(input.currentPassword, account.passwordHash), 'The current password is incorrect.', 401, 'authentication_required');
      const password = String(input.newPassword || ''); ensure(password.length >= 12 && password.length <= 200, 'Use a password of at least 12 characters.', 400);
      ensure(password !== input.currentPassword, 'Choose a password you have not used on this account before.', 400);
      const next = this.store.get('owner', 'owner'); ensure(next.passwordHash === account.passwordHash && next.mfaSecretRef === account.mfaSecretRef, 'The account changed. Try again.', 409);
      this.store.put('owner', { ...next, passwordHash: await passwordHash(password) });
      let revoked = 0;
      for (const credential of this.store.list('credential').filter(item => item.kind === 'session' && !item.revokedAt && item.id !== actor.id)) { this.store.put('credential', { ...credential, revokedAt: now() }); revoked++; }
      this.store.audit(actor, 'account.password', 'owner');
      return result({ changed: true, otherSessionsRevoked: revoked });
    }
    if (collection === 'sessions') {
      owner(actor);
      if (method === 'GET') return result(this.store.list('credential').filter(item => item.kind === 'session' && !item.revokedAt && Date.parse(item.expiresAt) > Date.now()).map(({ hash, ...safe }) => ({ ...safe, current: safe.id === actor.id })).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')));
      if (method === 'DELETE') {
        const credential = this.store.get('credential', id);
        ensure(credential?.kind === 'session' && !credential.revokedAt, 'That session no longer exists.', 404);
        ensure(credential.id !== actor.id, 'Use sign out to end this session.', 409);
        this.store.put('credential', { ...credential, revokedAt: now() });
        this.store.audit(actor, 'session.revoke', id);
        return result({ revoked: id });
      }
    }
    if (collection === 'preferences') {
      owner(actor);
      const stored = this.store.get('setting', 'preferences');
      const defaults = { id: 'preferences', notifications: { security: true, deployments: true, backups: true, ssl: true }, security: { failedLoginAlerts: true, confirmSensitive: true, sslExpiryAlerts: true }, general: { workspaceName: 'My workspace', displayName: 'Server admin', contactEmail: null, timezone: 'UTC', language: 'en', dateFormat: 'DD MMM YYYY' }, resourceAlerts: { cpu: 80, memory: 85, disk: 85 } };
      if (method === 'GET' && !id) return result({ ...(stored ? { ...defaults, ...stored } : defaults), alertDelivery: this.store.get('setting', 'alerts') || { enabled: false, webhookUrl: null, mailboxId: null, notifyEmail: null } });
      if (method === 'PUT' && !id) {
        const flags = (base, values, keys) => { const out = { ...(base || {}) }; for (const key of keys) if (values?.[key] !== undefined) out[key] = values[key] === true; return out; };
        const general = { ...(defaults.general), ...(stored?.general || {}), ...(input.general || {}) };
        general.workspaceName = label(general.workspaceName || 'My workspace', 60);
        general.displayName = label(general.displayName || 'Server admin', 60);
        general.contactEmail = general.contactEmail ? String(general.contactEmail).trim() : null;
        general.timezone = /^[/\w+-]{2,40}$/.test(general.timezone || 'UTC') ? general.timezone : 'UTC';
        general.language = ['en', 'sw'].includes(general.language) ? general.language : 'en';
        general.dateFormat = ['DD MMM YYYY', 'YYYY-MM-DD', 'MM/DD/YYYY'].includes(general.dateFormat) ? general.dateFormat : 'DD MMM YYYY';
        const alerts = { ...(defaults.resourceAlerts), ...(stored?.resourceAlerts || {}) };
        for (const key of ['cpu', 'memory', 'disk']) if (input.resourceAlerts?.[key] !== undefined) { const value = Number(input.resourceAlerts[key]); ensure(Number.isInteger(value) && value >= 50 && value <= 99, 'Set alert thresholds between 50 and 99 percent.', 400); alerts[key] = value; }
        const preferences = { id: 'preferences', notifications: flags(stored?.notifications ?? defaults.notifications, input.notifications, ['security', 'deployments', 'backups', 'ssl']), security: flags(stored?.security ?? defaults.security, input.security, ['failedLoginAlerts', 'confirmSensitive', 'sslExpiryAlerts']), general, resourceAlerts: alerts };
        this.store.put('setting', preferences); this.store.audit(actor, 'preferences.update', 'preferences');
        if (input.alertDelivery) {
          const next = { ...(this.store.get('setting', 'alerts') || { id: 'alerts', enabled: false }), };
          const value = input.alertDelivery;
          if (value.enabled !== undefined) next.enabled = value.enabled === true;
          if (value.webhookUrl !== undefined) { const url = String(value.webhookUrl || '').trim(); ensure(!url || /^https?:\/\/\S{4,500}$/.test(url), 'Enter a valid webhook URL (http or https).'); next.webhookUrl = url || null; }
          if (value.mailboxId !== undefined) { if (value.mailboxId) ensure(this.store.get('mailbox', value.mailboxId), 'Choose an existing mailbox for alert email delivery.', 409); next.mailboxId = value.mailboxId || null; }
          if (value.notifyEmail !== undefined) { const email = String(value.notifyEmail || '').trim(); ensure(!email || /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email), 'Enter a valid notification email address.'); next.notifyEmail = email || null; }
          this.store.put('setting', next); this.store.audit(actor, 'alerts.configure', 'alerts');
        }
        return result({ ...preferences, alertDelivery: this.store.get('setting', 'alerts') || { enabled: false, webhookUrl: null, mailboxId: null, notifyEmail: null } });
      }
    }
    if (collection === 'snapshots') { const response = await snapshotOperations(this, actor, method, id, action, input, context); return result(response.body, response.status); }
    if (collection === 'ai' && this.options.ai) return this.options.ai.handle(this, actor, method, id, action, input, context);
    throw new Problem(404, 'API operation not found.');
  }
  async storageRequest(actor, method, bucketId, action, objectId, input, context) {
    if (!bucketId && method === 'GET') return result(this.visible(actor, 'bucket', 'storage:read'));
    if (!bucketId && method === 'POST') { this.resource(actor, 'project', input.projectId, 'storage:write'); const bucket = this.store.create('bucket', { projectId: input.projectId, name: label(input.name), purpose: ['photos', 'documents', 'general'].includes(input.purpose) ? input.purpose : 'general', state: 'ready', access: 'private' }); this.store.audit(actor, 'storage.create', bucket.id); return result(bucket, 201); }
    let bucket;
    if (actor.media) { bucket = this.store.get('bucket', bucketId); ensure(bucket && actor.bucketId === bucketId && !actor.revokedAt, 'This storage credential cannot access that bucket.', 403); }
    else bucket = this.resource(actor, 'bucket', bucketId, method === 'GET' ? 'storage:read' : 'storage:write');
    if (action === 'credentials') {
      ensure(!actor.media, 'Use a project management credential to manage backend storage access.', 403);
      if (method === 'GET') return result(this.store.list('mediaCredential').filter(item => item.bucketId === bucket.id).map(({ hash, ...safe }) => safe));
      if (method === 'POST') {
        const permissions = Array.isArray(input.permissions) ? input.permissions.filter(value => ['read', 'write'].includes(value)) : [];
        ensure(permissions.length > 0, 'Choose at least one permission for this credential.');
        const token = newSecret('dv_media');
        const credential = this.store.create('mediaCredential', { name: label(input.name || 'Stored files credential', 60), projectId: bucket.projectId, bucketId: bucket.id, hash: digest(token), suffix: token.slice(-6), permissions, expiresAt: '2099-01-01T00:00:00.000Z', revokedAt: null });
        this.store.audit(actor, 'storage.credential.create', credential.id);
        const { hash, ...safe } = credential;
        return result({ credential: safe, token }, 201);
      }
      if (method === 'DELETE') { const credential = this.store.get('mediaCredential', objectId); ensure(credential?.bucketId === bucket.id, 'Storage credential not found.', 404); this.store.put('mediaCredential', { ...credential, revokedAt: now() }); this.store.audit(actor, 'storage.credential.revoke', credential.id); return result({ revoked: true }); }
    }
    if (action === 'grants') {
      if (method === 'GET') return result(this.store.list('grant').filter(grant => grant.bucketId === bucket.id).map(({ hash, ...safe }) => safe));
      if (method === 'POST') {
        const object = this.store.get('object', input.objectId); ensure(object?.bucketId === bucket.id && object.state === 'ready', 'Choose a scanned file in this storage area.', 409);
        const seconds = Number(input.seconds || 300); ensure(Number.isInteger(seconds) && seconds >= 30 && seconds <= 900, 'Access links must expire in 30–900 seconds.');
        const token = newSecret('dv_download'), grant = this.store.create('grant', { bucketId: bucket.id, objectId: object.id, projectId: bucket.projectId, hash: digest(token), expiresAt: new Date(Date.now() + seconds * 1000).toISOString(), singleUse: input.singleUse !== false, consumedAt: null, revokedAt: null });
        this.store.audit(actor, 'storage.grant.create', grant.id);
        return result({ grant: { id: grant.id, expiresAt: grant.expiresAt, singleUse: grant.singleUse }, accessPath: `/api/v1/media/grants/${token}` }, 201);
      }
      if (method === 'DELETE') { const grant = this.store.get('grant', objectId); ensure(grant?.bucketId === bucket.id, 'Grant not found.', 404); this.store.put('grant', { ...grant, revokedAt: now() }); this.store.audit(actor, 'storage.grant.revoke', grant.id); return result({ revoked: true }); }
    }
    if (action === 'objects' && !objectId && method === 'GET') return result(this.store.list('object').filter(item => item.bucketId === bucket.id).map(({ path, ...safe }) => safe));
    if (action === 'objects' && !objectId && method === 'POST') {
      const bytes = context.raw; ensure(bytes?.length > 0 && bytes.length <= 20 * 1024 * 1024, 'Choose a file between 1 byte and 20 MiB.');
      const type = bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'image/jpeg' : bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ? 'image/png' : bytes.subarray(0, 4).toString() === '%PDF' ? 'application/pdf' : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP' ? 'image/webp' : null;
      ensure(type && (!context.contentType || context.contentType.split(';')[0] === type || context.contentType === 'application/octet-stream'), 'Only matching JPEG, PNG, WebP and PDF uploads are accepted.');
      ensure(bucket.purpose !== 'photos' || type.startsWith('image/'), 'This bucket accepts photographs only.');
      const name = label(context.filename || 'upload', 160), id = `object_${randomUUID()}`, path = join(this.store.directory, 'objects', id);
      await mkdir(resolve(path, '..'), { recursive: true, mode: 0o700 }); await writeFile(path, bytes, { mode: 0o600, flag: 'wx' });
      const object = this.store.put('object', { id, projectId: bucket.projectId, bucketId: bucket.id, name, type, bytes: bytes.length, sha256: digest(bytes), path, state: 'quarantined', createdAt: now() });
      let scanningActor = actor;
      if (actor.media) { scanningActor = this.store.get('credential', `scanner_${bucket.id}`) || this.store.put('credential', { id: `scanner_${bucket.id}`, kind: 'scanner', scopes: ['storage:write'], projectIds: [bucket.projectId], expiresAt: '2099-01-01T00:00:00.000Z', revokedAt: null }); }
      const operation = this.enqueue(scanningActor, 'storage.scan', object, {}, `scan:${id}`, 'storage:write');
      const { path: hidden, ...safe } = object; return result({ object: safe, operation }, 202);
    }
    if (action === 'objects' && objectId) {
      const object = this.store.get('object', objectId); ensure(object?.bucketId === bucket.id, 'File not found.', 404);
      if (method === 'POST' && context.subaction === 'scan') { ensure(!actor.media && object.state === 'quarantined', 'Use a project management credential to rescan a quarantined file.', 409); return result(this.enqueue(actor, 'storage.scan', object, {}, context.idempotencyKey, 'storage:write'), 202); }
      if (method === 'GET') { ensure(object.state === 'ready', 'This file has not passed its required scan.', 423, 'file_quarantined'); this.store.audit(actor, 'storage.object.read', object.id); return { status: 200, file: object.path, type: object.type, filename: object.name }; }
      if (method === 'DELETE') { ensure(!actor.media, 'Use a project management credential to remove a stored file.', 403); await unlink(object.path); this.store.remove('object', object.id); for (const grant of this.store.list('grant').filter(item => item.objectId === object.id)) this.store.remove('grant', grant.id); this.store.audit(actor, 'storage.object.delete', object.id); return result({ deleted: true }); }
    }
    throw new Problem(404, 'Storage operation not found.');
  }
  accessGrant(token) {
    return this.store.transaction(() => {
      const grant = this.store.list('grant').find(item => item.hash === digest(token));
      ensure(grant && !grant.revokedAt && Date.parse(grant.expiresAt) > Date.now() && (!grant.singleUse || !grant.consumedAt), 'The access link is invalid, expired, consumed or revoked.', 403, 'grant_denied');
      const object = this.store.get('object', grant.objectId); ensure(object?.state === 'ready', 'File unavailable.', 404);
      if (grant.singleUse) this.store.put('grant', { ...grant, consumedAt: now() });
      this.store.audit({ id: grant.id }, 'storage.grant.read', object.id); return { status: 200, file: object.path, type: object.type, filename: object.name };
    });
  }
  close() { for (const controller of this.running.values()) controller.abort(); this.store.close(); }
}
