import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { finished, pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { createConnection } from 'node:net';
import { mkdir, writeFile, readFile, lstat, rename, chmod, realpath, unlink, stat, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { databaseOwnerRole } from './databases.mjs';
import { mailReconcile, mailClient } from './mail-host.mjs';
import { publishDNS } from './dns-host.mjs';
import { provisionDatabase, databaseUsers, databaseNetwork, databaseTool, databaseDelete, pitrRestore } from './database-host.mjs';
import { ensure, Problem, digest, externalHost } from './security.mjs';

export async function execute(command, args, { input, env, signal, timeout = 120000, log = () => {}, stdoutFile } = {}) {
  return new Promise((resolvePromise, reject) => {
    let text = '', settled = false, pendingLine = '';
    const process = spawn(command, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...globalThis.process.env, ...env }, signal });
    const file = stdoutFile ? createWriteStream(stdoutFile, { flags: 'wx', mode: 0o600 }) : null;
    if (file) { file.on('error', () => process.kill('SIGTERM')); process.stdout.pipe(file); }
    const timer = setTimeout(() => { process.kill('SIGTERM'); setTimeout(() => { if (!settled) process.kill('SIGKILL'); }, 5000); }, timeout);
    const consume = bytes => { const value = bytes.toString('utf8'); text = (text + value).slice(-2 * 1024 * 1024); pendingLine += value; const lines = pendingLine.split(/\r?\n/); pendingLine = lines.pop(); for (const line of lines) log(line); if (pendingLine.length > 1000000) { process.kill('SIGTERM'); } };
    if (!file) process.stdout.on('data', consume); process.stderr.on('data', consume);
    process.on('error', error => { if (!settled) { settled = true; clearTimeout(timer); reject(error); } });
    process.on('close', async code => { if (!settled) { settled = true; clearTimeout(timer); try { if (pendingLine) log(pendingLine); if (file) await finished(file); if (code === 0) resolvePromise(text.trim()); else { const error = new Problem(502, `The ${command} operation exited with status ${code}. Inspect its redacted job logs.`, 'host_operation_failed'); error.exitCode = code; error.output = text; reject(error); } } catch (error) { reject(error); } } });
    process.stdin.on('error', () => {}); process.stdin.end(input);
  });
}
const sqlName = value => { ensure(/^[a-z][a-z0-9_]{0,47}$/.test(value), 'Invalid managed database identifier.'); return value; };
const quote = value => "'" + String(value).replace(/'/g, "''") + "'";
const wait = signal => new Promise((resolvePromise, reject) => { const timer = setTimeout(resolvePromise, 500); signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true }); });
export class HostDriver {
  constructor(options = {}) { this.options = options; this.enabled = options.enabled === true; this.run = options.execute || execute; this.connect = options.createConnection || createConnection; }
  requireHost() { ensure(this.enabled, 'Host execution is disabled. Enable the local worker after completing the VPS preflight.', 503, 'host_not_configured'); }
  async mailReconcile(context) { return mailReconcile.call(this, context); }
  async mailClient(context) { return mailClient.call(this, context); }
  async docker(args, context, extra = {}) { this.requireHost(); try { return await this.run('docker', args, { signal: context.signal, log: context.log, ...extra }); } catch (error) { if (error.code === 'ENOENT') throw new Problem(503, 'Docker is not installed or available to this worker.', 'host_not_configured'); throw error; } }
  async network(context) { try { await this.docker(['network', 'inspect', 'drevanta-private'], context, { log: () => {} }); } catch { await this.docker(['network', 'create', '--label', 'drevanta.managed=true', 'drevanta-private'], context); } }
  /* Build (or reuse) the application image. Generated Node Dockerfiles mount a
   * per-application cache volume for npm so repeated builds skip re-downloads;
   * user Dockerfile builds keep inline cache metadata for the same reason. */
  async buildImage(context, { image, root, directory }) {
    const { app, source, signal, log } = context;
    // Only previews reuse a cached image tag: their turnaround is the point, and
    // their inputs (source revision) are fully encoded in the tag. Release builds
    // always rebuild so BuildKit layer caches and the npm cache volume do the work.
    if (app.buildMode !== 'dockerfile' && context.allowCachedImage === true) {
      let reused = false;
      try { await this.docker(['image', 'inspect', image], { ...context, log: () => {} }, { log: () => {} }); reused = true; log('Reusing the previously built image for this source revision.'); } catch { /* Build it below. */ }
      if (reused) return image;
    }
    let dockerfile = join(root, 'Dockerfile');
    try { ensure((await lstat(dockerfile)).isFile(), 'Dockerfile must be a regular file.'); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      ensure(app.buildMode !== 'dockerfile', 'The selected application root does not contain a Dockerfile.', 409, 'runtime_configuration_required');
      ensure(app.framework !== 'php', 'PHP applications currently require their own production Dockerfile. A native PHP-FPM recipe is not enabled.', 409, 'runtime_configuration_required');
      let install = '', detectedBuild = '';
      try { const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')); ensure(!pkg.packageManager || pkg.packageManager.startsWith('npm@'), 'Provide a Dockerfile for Yarn or pnpm projects.'); if (typeof pkg.scripts?.build === 'string' && pkg.scripts.build.trim()) detectedBuild = 'npm run build'; try { await lstat(join(root, 'package-lock.json')); install = 'RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 npm ci\n'; } catch { install = 'RUN --mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 npm install\n'; } } catch (error) { if (error.code !== 'ENOENT') throw error; ensure(app.framework === 'static', 'A Node application needs package.json or a Dockerfile.'); }
      const buildCommand = app.buildCommand || detectedBuild;
      const build = buildCommand ? `RUN ${JSON.stringify(['sh', '-lc', buildCommand])}\n` : '';
      const publicArguments = Object.keys(app.buildEnvironment || {}).map(key => `ARG ${key}\nENV ${key}=$${key}\n`).join('');
      const nodeVersion = ['22', '24'].includes(app.nodeVersion) ? app.nodeVersion : '24';
      const base = `FROM node:${nodeVersion}-bookworm-slim AS build\nWORKDIR /app\nENV npm_config_cache=/home/node/.npm\nRUN chown node:node /app\nCOPY --chown=node:node . .\nUSER node\n${publicArguments}${install}${build}`;
      const content = app.framework === 'static' ? `${base}\nFROM caddy:2-alpine\nCOPY --from=build --chown=1000:1000 ${JSON.stringify(['/app/' + (app.publishDirectory || '.'), '/srv'])}\nUSER 1000:1000\nCMD ${JSON.stringify(['caddy', 'file-server', '--root', '/srv', '--listen', ':' + app.port])}\n` : `${base}\nENV NODE_ENV=production\nEXPOSE ${app.port}\nCMD ${JSON.stringify(['sh', '-lc', app.startCommand])}\n`;
      dockerfile = join(directory, 'Dockerfile'); await writeFile(dockerfile, content, { mode: 0o600 });
    }
    log('Building the source snapshot. Existing application traffic remains on the prior release.');
    await this.docker(['build', '--build-arg', 'BUILDKIT_INLINE_CACHE=1', '--label', `drevanta.application=${app.id}`, '--label', `drevanta.source=${source.sha256}`, ...Object.entries(app.buildEnvironment || {}).flatMap(([key, value]) => ['--build-arg', `${key}=${value}`]), '--file', dockerfile, '--tag', image, root], context, { timeout: 15 * 60_000, env: { DOCKER_BUILDKIT: '1', BUILDKIT_PROGRESS: 'plain' } });
    return image;
  }
  async deploy(context) {
    this.requireHost(); const { app, source, root, store, job, signal, log, environment } = context;
    if (app.hostname) ensure(this.options.proxySocket, 'Configure the local reverse-proxy host agent before publishing a hostname.', 503, 'host_not_configured');
    await this.network(context);
    const image = `drevanta/app-${app.id.replaceAll('_', '-').toLowerCase()}:${source.sha256.slice(0, 16)}-${app.configRevision}`;
    const name = `dv-${app.id}-${job.id.slice(-12)}`, directory = join(store.directory, 'builds', job.id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await this.buildImage(context, { image, root, directory });
    signal.throwIfAborted();
    const envFile = join(directory, 'runtime.env');
    for (const value of Object.values(environment)) ensure(!/[\r\n\0]/.test(value), 'Multiline environment values require an application secret file adapter.');
    await writeFile(envFile, Object.entries({ ...environment, PORT: String(app.port), NODE_ENV: environment.NODE_ENV || 'production' }).map(([key, value]) => `${key}=${value}`).join('\n'), { mode: 0o600 });
    let committed = false;
    try {
      await this.docker(['run', '--detach', '--name', name, '--label', `drevanta.application=${app.id}`, '--label', 'drevanta.managed=true', '--network', 'drevanta-private', '--add-host', 'host.docker.internal:host-gateway', '--publish', `127.0.0.1::${app.port}`, '--env-file', envFile, '--cpus', String(this.options.appCPUs || 1), '--memory', app.memoryMB ? app.memoryMB + 'm' : this.options.appMemory || '512m', '--pids-limit', '256', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--restart', app.restartOnFailure === false ? 'no' : 'unless-stopped', image], context);
      const mapping = await this.docker(['port', name, `${app.port}/tcp`], context, { log: () => {} });
      const match = /^127\.0\.0\.1:(\d+)$/m.exec(mapping); ensure(match, 'The candidate did not receive a private host port.', 502);
      const port = Number(match[1]), health = app.healthPath || '/';
      let ready = false;
      for (let attempt = 0; attempt < 60; attempt++) {
        signal.throwIfAborted();
        try { const response = await fetch(`http://127.0.0.1:${port}${health}`, { redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) }); if (response.status >= 200 && response.status < 400) { await response.body?.cancel(); ready = true; break; } await response.body?.cancel(); } catch { /* Readiness may wait for application initialization. */ }
        await wait(signal);
      }
      if (!ready) { try { log(await this.docker(['logs', '--tail', '60', name], context, { log: () => {} })); } catch {} throw new Problem(502, 'The candidate failed its health check. The previous release is retained.', 'health_check_failed'); }
      let publication = null;
      if (app.hostname) {
        log('The candidate passed readiness. Validating the owned Nginx route and HTTPS certificate.');
        publication = await this.publish(app, port, signal); committed = true;
        for (const address of store.list('domainAddress').filter(address => address.destination?.appId === app.id && address.name !== app.hostname)) { await this.publish({ ...app, hostname: address.name }, port, signal); }
      }
      log('The candidate passed its health check. Activating the release record.');
      return { container: name, image, privatePort: port, url: publication?.url || null, certificateExpiresAt: publication?.certificateExpiresAt || null, publicationCommitted: !!publication, serving: publication ? 'https_proxy' : 'private_only', healthVerifiedAt: new Date().toISOString() };
    } catch (error) { if (committed) error.partial = true; if (!error.partial) { try { await this.docker(['rm', '--force', name], { ...context, signal: undefined }, { log: () => {} }); } catch {} } else log('Publication is uncertain. The candidate was retained for reconciliation; inspect the local proxy agent before retrying.'); throw error; }
    finally { await unlink(envFile).catch(() => {}); }
  }
  async publish(app, port, signal) {
    signal.throwIfAborted();
    return this.agent({ action: 'proxy.publish', applicationId: app.id, hostname: app.hostname, port, healthPath: app.healthPath || '/' }, `https://${app.hostname}`);
  }
  async configureConsole(hostname) { ensure(this.options.proxySocket, 'The local HTTPS adapter is not configured.', 503); return this.agent({ action: 'console.domain', hostname }, 'https://' + hostname); }
  async agent(payload, expectedURL) {
    return new Promise((resolvePromise, reject) => {
      const socket = this.connect(this.options.proxySocket); let output = '', complete = false, submitted = false;
      const timer = setTimeout(() => socket.destroy(Error('The reverse-proxy operation timed out.')), 240000);
      const cleanup = () => clearTimeout(timer);
      socket.on('connect', () => { submitted = true; socket.write(JSON.stringify(payload) + '\n'); });
      socket.on('data', chunk => { output += chunk.toString(); if (output.length > 16000) socket.destroy(Error('Invalid host-agent response.')); if (output.includes('\n') && !complete) { complete = true; cleanup(); socket.end(); try { const result = JSON.parse(output.split('\n')[0]); if (!result.ok || expectedURL && (!result.tls || result.url !== expectedURL)) { const error = new Problem(502, result.error || 'The host agent did not verify publication.'); error.partial = !!result.recoveryRequired; throw error; } resolvePromise(result); } catch (error) { if (error.partial === undefined) error.partial = submitted; reject(error); } } });
      socket.on('error', error => { if (!complete) { complete = true; cleanup(); error.partial = submitted; reject(error); } });
      socket.on('close', () => { if (!complete) { complete = true; cleanup(); const error = Error('The local host agent closed without a result.'); error.partial = submitted; reject(error); } });
    });
  }
  /* Preview environments: the same build pipeline publishes a candidate to a
   * loopback-only container that is reachable through the authenticated
   * console preview route. No public route, no release record, TTL enforced. */
  async preview(context) {
    this.requireHost(); const { app, source, root, store, job, signal, log, environment } = context, previewId = job.input.previewId;
    await this.network(context);
    const hash = source.sha256.slice(0, 12), image = `drevanta/app-${app.id.replaceAll('_', '-').toLowerCase()}:preview-${hash}`, name = 'drevanta-preview-' + hash, directory = join(store.directory, 'builds', 'preview-' + job.id);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await this.buildImage({ ...context, allowCachedImage: true }, { image, root, directory });
    signal.throwIfAborted();
    const envFile = join(directory, 'runtime.env');
    for (const value of Object.values(environment)) ensure(!/[\r\n\0]/.test(value), 'Multiline environment values require an application secret file adapter.');
    await writeFile(envFile, Object.entries({ ...environment, PORT: String(app.port), NODE_ENV: environment.NODE_ENV || 'production' }).map(([key, value]) => `${key}=${value}`).join('\n'), { mode: 0o600 });
    try {
      await this.docker(['rm', '--force', name], { ...context, signal: undefined, log: () => {} }).catch(() => {});
      await this.docker(['run', '--detach', '--name', name, '--label', `drevanta.application=${app.id}`, '--label', 'drevanta.preview=' + previewId, '--label', 'drevanta.managed=true', '--network', 'drevanta-private', '--add-host', 'host.docker.internal:host-gateway', '--publish', '127.0.0.1::' + app.port, '--env-file', envFile, '--cpus', String(this.options.appCPUs || 1), '--memory', app.memoryMB ? app.memoryMB + 'm' : this.options.appMemory || '512m', '--pids-limit', '256', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--restart', 'no', image], context);
      const mapping = await this.docker(['port', name, `${app.port}/tcp`], context, { log: () => {} });
      const match = /^127\.0\.0\.1:(\d+)$/m.exec(mapping); ensure(match, 'The preview did not receive a private host port.', 502);
      const port = Number(match[1]), health = app.healthPath || '/';
      let ready = false;
      for (let attempt = 0; attempt < 60; attempt++) { signal.throwIfAborted(); try { const response = await fetch(`http://127.0.0.1:${port}${health}`, { redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]) }); if (response.status >= 200 && response.status < 400) { await response.body?.cancel(); ready = true; break; } await response.body?.cancel(); } catch { /* Readiness may wait for application initialization. */ } await wait(signal); }
      ensure(ready, 'The preview failed its health check.', 502, 'health_check_failed');
      log('The preview passed its health check. It is reachable through the authenticated console preview route until it expires.');
      return { container: name, image, privatePort: port, previewId };
    } catch (error) { try { await this.docker(['rm', '--force', name], { ...context, signal: undefined, log: () => {} }); } catch { /* Nothing to clean up. */ } throw error; }
    finally { await unlink(envFile).catch(() => {}); }
  }
  async previewStop(context) {
    this.requireHost(); const container = context.job?.input?.container;
    ensure(typeof container === 'string' && /^drevanta-preview-[0-9a-f]{12}$/.test(container), 'Invalid preview container.');
    try { await this.docker(['rm', '--force', container], context); } catch { /* The container was already absent. */ }
    return { stopped: true };
  }
  async retirePrevious(context) {
    const previous = context.app.activeReleaseId && context.store.get('release', context.app.activeReleaseId);
    if (!previous?.container) return;
    try { await this.docker(['rm', '--force', previous.container], context); } catch { context.log('The new release is active, but the old container needs cleanup.'); }
  }
  async destroy(context) {
    this.requireHost(); const { app, log } = context, removed = { containers: [], images: [], route: null };
    if (app.hostname && this.options.proxySocket) {
      await this.agent({ action: 'proxy.remove', applicationId: app.id, hostname: app.hostname });
      removed.route = app.hostname; log('The published HTTPS route was removed from the local proxy agent.');
    }
    let ids = [];
    try { ids = (await this.docker(['ps', '-aq', '--filter', 'label=drevanta.application=' + app.id], { ...context, log: () => {} })).split('\n').filter(Boolean); } catch {}
    if (ids.length) { await this.docker(['rm', '--force', ...ids], context); removed.containers = ids; }
    try {
      const listing = await this.docker(['images', '--format', '{{.Repository}}:{{.Tag}}', `drevanta/app-${app.id.replaceAll('_', '-').toLowerCase()}`], { ...context, log: () => {} });
      const tags = listing.split('\n').filter(tag => tag && !tag.includes('<none>'));
      if (tags.length) { await this.docker(['rmi', '--force', ...tags], { ...context, log: () => {} }); removed.images = tags; }
    } catch (error) { log('The application images could not be reclaimed automatically: ' + error.message); }
    return removed;
  }
  async pruneImages(context, keepTags = []) {
    this.requireHost(); const { app } = context, keep = new Set(keepTags);
    const listing = await this.docker(['images', '--format', '{{.Repository}}:{{.Tag}}|{{.ID}}', `drevanta/app-${app.id.replaceAll('_', '-').toLowerCase()}`], { ...context, log: () => {} });
    const stale = listing.split('\n').filter(Boolean).map(line => line.split('|')).filter(([tag, id]) => tag && id && !tag.includes('<none>') && !keep.has(tag));
    let removed = 0;
    for (const [, id] of stale.slice(0, 20)) { try { await this.docker(['rmi', '--force', id], { ...context, log: () => {} }); removed++; } catch { /* In use or already removed; it retries on the next deployment. */ } }
    return removed;
  }
  async runtimeLogs(context) { const release = context.store.get('release', context.app.activeReleaseId); ensure(release?.container, 'Deploy the application before reading runtime logs.', 409); const value = await this.docker(['logs', '--timestamps', '--tail', '200', release.container], context, { log: () => {} }); return value.split(/\r?\n/).filter(Boolean).slice(-200).map(line => { const match = /^(\d{4}-\d\d-\d\dT\S+) (.*)$/.exec(line); return { time: match?.[1] || '', message: context.store.redact(match?.[2] || line), level: 'info' }; }); }
  async health(context) {
    this.requireHost();
    return this.agent({ action: 'health' });
  }
  async execInContainer(context) {
    this.requireHost(); const { container, command } = context;
    try {
      const output = await this.docker(['exec', container, 'sh', '-c', command], { ...context, log: () => {} });
      return { exitCode: 0, output: String(output || '') };
    } catch (error) {
      if (error.exitCode !== undefined) return { exitCode: error.exitCode, output: String(error.output || '') };
      throw error;
    }
  }
  async lifecycle(context) {
    const release = context.store.get('release', context.app.activeReleaseId); ensure(release?.container, 'This application has no active release.', 409);
    const action = context.job.type === 'application.stop' ? 'stop' : 'restart';
    await this.docker([action, release.container], context);
    const actual = await this.docker(['inspect', '--format', '{{.State.Running}}', release.container], context, { log: () => {} });
    ensure((actual === 'true') === (action === 'restart'), 'The observed runtime state did not match the operation.', 502);
    return { state: actual === 'true' ? 'running' : 'stopped' };
  }
  async service(engine, context) {
    this.requireHost(); ensure(!this.options.volumeNamespace || /^[a-f0-9]{16}$/.test(this.options.volumeNamespace), 'Invalid database volume namespace.'); await this.network(context);
    const volume = `drevanta-${this.options.volumeNamespace ? this.options.volumeNamespace + '-' : ''}${engine}-data`;
    const walVolume = `drevanta-${this.options.volumeNamespace ? this.options.volumeNamespace + '-' : ''}postgres-wal`;
    const name = `drevanta-${engine}`, secretDirectory = join(context.store.directory, 'database-secrets', engine);
    await mkdir(secretDirectory, { recursive: true, mode: 0o700 });
    const saved = context.store.get('engine', engine);
    if (engine === 'postgres') await this.prepareWalArchive(walVolume, saved, context);
    let rootRef = saved?.passwordRef;
    if (!rootRef) rootRef = context.store.secret(randomBytes(32).toString('base64url'));
    const rootPassword = context.store.reveal(rootRef);
    await writeFile(join(secretDirectory, 'root-password'), rootPassword, { mode: 0o600 });
    if (engine === 'mysql') await writeFile(join(secretDirectory, 'root.cnf'), `[client]\nuser=root\npassword=${rootPassword}\n`, { mode: 0o600 });
    let exists = false;
    try { const label = await this.docker(['inspect', '--format', '{{index .Config.Labels "drevanta.database"}}', name], context, { log: () => {} }); ensure(label === engine, 'A database container with this name exists outside Drevanta.'); exists = true; } catch (error) { if (error.code !== 'host_operation_failed') throw error; }
    if (!exists) {
      const image = context.databaseImage || (engine === 'mysql' ? this.options.mysqlImage || 'mysql:8.4' : this.options.postgresImage || 'postgres:17-alpine');
      const environment = engine === 'mysql' ? ['--env', 'MYSQL_ROOT_PASSWORD_FILE=/run/drevanta/root-password'] : ['--env', 'POSTGRES_PASSWORD_FILE=/run/drevanta/root-password'];
      // PostgreSQL keeps continuous WAL archiving in a dedicated volume so point-in-time recovery can replay up to any recent moment.
      const runArgs = ['run', '--detach', '--name', name, '--label', `drevanta.database=${engine}`, '--network', 'drevanta-private', ...(saved?.remote?.mode === 'ssh' ? ['--publish', '127.0.0.1::' + (engine === 'mysql' ? 3306 : 5432)] : []), '--restart', 'unless-stopped', '--mount', `type=bind,src=${secretDirectory},dst=/run/drevanta,readonly`, '--mount', `type=volume,src=${volume},dst=${engine === 'mysql' ? '/var/lib/mysql' : '/var/lib/postgresql/data'}`, ...(engine === 'postgres' ? ['--mount', `type=volume,src=${walVolume},dst=/drevanta-wal`] : []), ...environment, image, ...(engine === 'mysql' ? ['--performance-schema=OFF', '--mysqlx=OFF'] : engine === 'postgres' ? ['-c', 'wal_level=replica', '-c', 'archive_mode=on', '-c', 'archive_command=test ! -f /drevanta-wal/%f && cp %p /drevanta-wal/%f', '-c', 'archive_timeout=60s'] : [])];
      try { await this.docker(runArgs, context, { timeout: 5 * 60_000 }); }
      catch (error) {
        // A transient docker failure may leave the container created but stopped, or absent: reconcile once instead of surfacing a half-state.
        let owned = false;
        try { owned = (await this.docker(['inspect', '--format', '{{index .Config.Labels "drevanta.database"}}', name], { ...context, log: () => {} }, { log: () => {} })) === engine; } catch { /* Still absent. */ }
        if (owned) await this.docker(['start', name], context, { log: () => {} });
        else { await wait(context.signal); await this.docker(runArgs, context, { timeout: 5 * 60_000 }); }
      }
    } else await this.docker(['start', name], context, { log: () => {} });
    context.store.put('engine', { ...saved, id: engine, passwordRef: rootRef, container: name });
    let ready = false;
    for (let attempt = 0; attempt < 80; attempt++) {
      try {
        if (engine === 'postgres') await this.docker(['exec', '--user', 'postgres', name, 'pg_isready', '--host=127.0.0.1', '--username=postgres', '--dbname=postgres'], context, { log: () => {} });
        else await this.docker(['exec', name, 'mysqladmin', '--defaults-extra-file=/run/drevanta/root.cnf', '--host=127.0.0.1', '--protocol=TCP', 'ping'], context, { log: () => {} });
        await this.admin(engine, 'SELECT 1;', context, false); ready = true; break; } catch { await wait(context.signal); }
    }
    ensure(ready, 'The database service did not become ready.', 502);
    if (engine === 'postgres') context.store.put('engine', { ...context.store.get('engine', engine), id: engine, walReady: true });
    return name;
  }
  async prepareWalArchive(volume, saved, context) {
    // The WAL archive volume starts root-owned; the postgres user (uid 70 in the alpine image)
    // must be able to write archived segments or archiving stalls and point-in-time recovery
    // waits forever. One prepared marker per engine keeps the helper off the hot path.
    if (saved?.walReady) return;
    const image = this.options.postgresImage || 'postgres:17-alpine';
    await this.docker(['run', '--rm', '--entrypoint', 'sh', '--mount', `type=volume,src=${volume},dst=/drevanta-wal`, image, '-c', 'chown -R 70:70 /drevanta-wal'], context, { timeout: 180_000 });
    context.log('The WAL archive volume was prepared for continuous archiving.');
  }
  async admin(engine, sql, context, logOutput = true) {
    const args = engine === 'mysql' ? ['exec', '-i', 'drevanta-mysql', 'mysql', '--defaults-extra-file=/run/drevanta/root.cnf', '--batch', '--skip-column-names'] : ['exec', '-i', '--user', 'postgres', 'drevanta-postgres', 'psql', '--no-psqlrc', '--username=postgres', '--set=ON_ERROR_STOP=1', '--tuples-only'];
    return this.docker(args, context, { input: sql, ...(logOutput ? {} : { log: () => {} }) });
  }
  async databaseSize(db, context) {
    try {
      if (db.external) return null;
      const out = db.engine === 'mysql'
        ? await this.admin('mysql', `SELECT COALESCE(SUM(data_length+index_length),0) FROM information_schema.tables WHERE table_schema='${sqlName(db.database)}';`, context, false)
        : await this.admin('postgres', `SELECT pg_database_size('${sqlName(db.database)}');`, context, false);
      const value = Number(out.trim().split('\n').at(-1));
      return Number.isFinite(value) && value >= 0 ? value : null;
    } catch { return null; }
  }
  async publishDNS(context) { return publishDNS.call(this, context); }
  async removeAddress(context) { const address = context.address, applicationId = address.routeId || address.destination?.appId; if (!applicationId) return { removed: true }; return this.agent({ action: 'proxy.remove', applicationId, hostname: address.name }); }
  async publishAddress(context) {
    const address = context.address;
    const custom = address.certificate?.kind === 'custom' && address.certificate.certRef && address.certificate.keyRef
      ? { certificate: context.store.reveal(address.certificate.certRef), privateKey: context.store.reveal(address.certificate.keyRef), ...(address.certificate.chainRef ? { chain: context.store.reveal(address.certificate.chainRef) } : {}) } : {};
    if (address.destination.kind === 'none') return this.removeAddress(context);
    if (address.destination.kind === 'application') { const app = context.store.get('application', address.destination.appId), release = app && context.store.get('release', app.activeReleaseId); ensure(release?.privatePort && app.observedState === 'running', 'Deploy and start the application before connecting this address.', 409); return { ...await this.agent({ action: address.routeId && address.routeId !== app.id ? 'proxy.reassign' : 'proxy.publish', ...(address.routeId && address.routeId !== app.id ? { previousApplicationId: address.routeId } : {}), applicationId: app.id, hostname: address.name, port: release.privatePort, healthPath: app.healthPath || '/', ...custom }, 'https://' + address.name), routeId: app.id }; }
    if (address.destination.kind === 'redirect') { const routeId = address.routeId || 'application_' + randomUUID(); context.store.put('domainAddress', { ...address, routeId }); const url = address.destination.url.replace(/["\\$;{}]/g, value => '%' + value.charCodeAt(0).toString(16).toUpperCase()); return { ...await this.agent({ action: 'proxy.publish', applicationId: routeId, hostname: address.name, port: 1024, healthPath: '/', redirect: { url, status: address.destination.status }, ...custom }, 'https://' + address.name), routeId }; }
    throw new Problem(409, 'This destination needs an installed host adapter.');
  }
  async database(context) { return provisionDatabase.call(this, context); }
  async databaseUsers(context) { return databaseUsers.call(this, context); }
  async databaseNetwork(context) { return databaseNetwork.call(this, context); }
  async databaseTool(context) { return databaseTool.call(this, context); }
  async databaseDelete(context) { return databaseDelete.call(this, context); }
  async pitr(context) { return pitrRestore.call(this, context); }
  async backup(context) {
    const db = context.database; ensure(!db.external, 'External backups require the source provider.');
    const directory = join(context.store.directory, 'backups'); await mkdir(directory, { recursive: true, mode: 0o700 });
    const args = db.engine === 'mysql' ? ['exec', 'drevanta-mysql', 'mysqldump', '--defaults-extra-file=/run/drevanta/root.cnf', '--single-transaction', '--source-data=2', '--routines', '--events', '--triggers', '--no-tablespaces', sqlName(db.database)] : ['exec', '--user', 'postgres', 'drevanta-postgres', 'pg_dump', '--username=postgres', '--format=plain', '--no-owner', '--no-privileges', sqlName(db.database)];
    const id = context.job.id, path = join(directory, id + '.sql');
    await this.docker(args, context, { log: () => {}, timeout: 15 * 60_000, stdoutFile: path });
    let bytes = 0; const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) { bytes += chunk.length; hash.update(chunk); }
    ensure(bytes > 0, 'The database tool returned an empty backup.', 502);
    const result = { backupId: id, sha256: hash.digest('hex'), bytes, restoreVerified: false };
    if (db.engine === 'postgres') {
      // A physical base backup plus the archived WAL is what makes point-in-time recovery possible.
      await this.admin('postgres', 'CHECKPOINT;', context, false);
      await this.docker(['exec', 'drevanta-postgres', 'sh', '-c', 'rm -rf /tmp/drevanta-base && pg_basebackup --username=postgres --format=tar --wal-method=none --checkpoint=fast --label=drevanta -D /tmp/drevanta-base'], context, { log: () => {}, timeout: 15 * 60_000 });
      const plainPath = join(directory, id + '.base.tar'), gzPath = join(directory, id + '.base.tar.gz');
      try {
        await this.docker(['cp', 'drevanta-postgres:/tmp/drevanta-base/base.tar', plainPath], context, { log: () => {} });
        await pipeline(createReadStream(plainPath), createGzip(), createWriteStream(gzPath));
        const baseHash = createHash('sha256'); for await (const chunk of createReadStream(gzPath)) baseHash.update(chunk);
        result.baseBackup = id + '.base.tar.gz'; result.baseSha256 = baseHash.digest('hex'); result.baseBytes = (await stat(gzPath)).size;
        context.log('A physical base backup for point-in-time recovery was checksummed alongside the SQL dump.');
      } finally { await rm(plainPath, { force: true }); await this.docker(['exec', 'drevanta-postgres', 'sh', '-c', 'rm -rf /tmp/drevanta-base'], context, { log: () => {} }); }
      await this.admin('postgres', 'SELECT pg_switch_wal();', context, false);
    }
    context.log('A private SQL backup was written and checksummed. A restore test is still required.'); return result;
  }
  async import(context) {
    const { database: db, store, job, log } = context, sql = await readFile(join(store.directory, 'imports', job.input.artifactId + '.sql'));
    ensure(digest(sql) === job.input.sha256, 'The import artifact changed after review.', 409);
    const count = db.engine === 'mysql' ? await this.admin('mysql', `SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=${quote(db.database)};`, context, false) : await this.docker(['exec', '-i', '--user', 'postgres', 'drevanta-postgres', 'psql', '--no-psqlrc', '--username=postgres', '--dbname', sqlName(db.database), '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1'], context, { input: "SELECT COUNT(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg_toast%' AND c.relkind IN ('r','p','v','m','S','f');", log: () => {} });
    ensure(/^\d+$/.test(count.trim()), 'Could not verify whether the target database is empty.', 502);
    if (Number(count.trim()) > 0) {
      const backup = store.get('operation', job.input.backupId);
      ensure(job.input.overwriteAuthorized && backup?.type === 'database.backup' && backup.resourceId === db.id && backup.state === 'succeeded' && backup.result?.sha256, 'The database contains objects. Stop application writes, make a backup, and confirm this target as the owner before importing.', 409);
      const hash = createHash('sha256'); for await (const chunk of createReadStream(join(store.directory, 'backups', backup.id + '.sql'))) hash.update(chunk);
      ensure(hash.digest('hex') === backup.result.sha256, 'The recovery backup is unavailable or changed.', 409);
    }
    const username = `i_${randomBytes(10).toString('hex')}`, password = randomBytes(32).toString('base64url'), name = sqlName(db.database);
    const secretDirectory = join(store.directory, 'database-secrets', db.engine), fileName = job.id + '.cnf';
    try {
      if (db.engine === 'mysql') {
        await this.admin('mysql', `CREATE USER ${quote(username)}@'localhost' IDENTIFIED BY ${quote(password)}; GRANT ALL PRIVILEGES ON \`${name}\`.* TO ${quote(username)}@'localhost';`, context, false);
        await writeFile(join(secretDirectory, fileName), `[client]\nuser=${username}\npassword=${password}\n`, { mode: 0o600 });
        await this.docker(['exec', '-i', 'drevanta-mysql', 'mysql', `--defaults-extra-file=/run/drevanta/${fileName}`, '--binary-mode=1', '--database', name], context, { input: sql, log: () => {}, timeout: 15 * 60_000 });
      } else {
        await this.admin('postgres', `CREATE ROLE "${username}" LOGIN PASSWORD ${quote(password)}; GRANT CONNECT ON DATABASE "${name}" TO "${username}";`, context, false);
        await this.docker(['exec', '-i', '--user', 'postgres', 'drevanta-postgres', 'psql', '--no-psqlrc', '--username=postgres', '--dbname', name, '--set=ON_ERROR_STOP=1'], context, { input: `GRANT USAGE,CREATE ON SCHEMA public TO "${username}";`, log: () => {} });
        await this.docker(['exec', '-i', 'drevanta-postgres', 'psql', '--no-psqlrc', '--username', username, '--dbname', name, '--set=ON_ERROR_STOP=1'], context, { input: sql, log: () => {}, timeout: 15 * 60_000 });
        await this.docker(['exec', '-i', '--user', 'postgres', 'drevanta-postgres', 'psql', '--no-psqlrc', '--username=postgres', '--dbname', name, '--set=ON_ERROR_STOP=1'], context, { input: `REASSIGN OWNED BY "${username}" TO "${databaseOwnerRole(db)}"; DROP OWNED BY "${username}";`, log: () => {} });
      }
      await this.database(context);
      log('The SQL tool completed the import. Verify application behavior, records and separately transferred files before switching production traffic.');
      return { databaseId: db.id, sha256: job.input.sha256, applicationVerificationRequired: true };
    } catch (error) { error.partial = true; throw error; }
    finally {
      try { await this.admin(db.engine, db.engine === 'mysql' ? `DROP USER IF EXISTS ${quote(username)}@'localhost';` : `DROP ROLE IF EXISTS "${username}";`, { ...context, signal: undefined }, false); } catch { log('The temporary import account needs administrator cleanup.'); }
      await unlink(join(secretDirectory, fileName)).catch(() => {});
    }
  }
  async test(context) {
    const db = context.database;
    if (!db.external) { await this.admin(db.engine, 'SELECT 1;', context, false); return { connected: true, transport: 'private' }; }
    this.requireHost(); await externalHost(db.host, this.options.trustedDatabaseHosts || []);
    ensure(Number.isInteger(db.port) && db.port > 0 && db.port <= 65535, 'Invalid database port.');
    const directory = join(context.store.directory, 'connection-tests', context.job.id); await mkdir(directory, { recursive: true, mode: 0o700 });
    const ca = db.caRef ? join(directory, 'ca.pem') : null; if (ca) await writeFile(ca, context.store.reveal(db.caRef), { mode: 0o600 });
    try {
      const password = context.store.reveal(db.passwordRef);
      if (db.engine === 'mysql') {
        ensure(!/[\r\n]/.test(password), 'The external client configuration does not support multiline passwords.');
        const file = join(directory, 'client.cnf'); await writeFile(file, `[client]\nuser=${db.username}\npassword="${password.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"\nhost=${db.host}\nport=${db.port}\nssl-mode=VERIFY_IDENTITY\n${ca ? `ssl-ca=${ca}\n` : ''}`, { mode: 0o600 });
        await this.run('mysql', [`--defaults-extra-file=${file}`, '--connect-timeout=8', '--database', db.database, '--execute', 'SELECT 1'], { signal: context.signal, log: () => {}, timeout: 15000 }); await unlink(file);
      } else await this.run('psql', ['--no-psqlrc', '--set=ON_ERROR_STOP=1', '--command', 'SELECT 1'], { signal: context.signal, env: { PGHOST: db.host, PGPORT: String(db.port), PGDATABASE: db.database, PGUSER: db.username, PGPASSWORD: password, PGSSLMODE: 'verify-full', PGCONNECT_TIMEOUT: '8', ...(ca ? { PGSSLROOTCERT: ca } : {}) }, log: () => {}, timeout: 15000 });
      context.log('External database credentials and the verified TLS connection passed SELECT 1.'); return { connected: true, transport: 'verified_tls' };
    } finally { await unlink(join(directory, 'client.cnf')).catch(() => {}); if (ca) await unlink(ca).catch(() => {}); }
  }
  async scan(context) {
    ensure(this.options.scanner === 'clamdscan', 'Configure clamdscan before private uploads can leave quarantine.', 503, 'scanner_not_configured');
    try { await this.run('clamdscan', ['--fdpass', '--no-summary', context.object.path], { signal: context.signal, log: () => {}, timeout: 60000 }); context.log('The configured malware scanner accepted the file.'); return { clean: true }; }
    catch (error) { if (error.code === 'ENOENT') throw new Problem(503, 'clamdscan is unavailable; the file remains quarantined.', 'scanner_not_configured'); if (error.exitCode === 1) return { clean: false }; throw error; }
  }
  async generateSshKey(input) {
    ensure(this.options.proxySocket, 'Key pair generation needs the local host agent.', 503, 'host_not_configured');
    return this.agent({ action: 'ssh.generate', type: input.type, comment: input.comment || '' });
  }
  async ssh(context) {
    const snapshot = context.store.list('sshKey'), keys = snapshot.filter(key => key.authorized !== false);
    const markApplied = () => { for (const key of snapshot) { const current = context.store.get('sshKey', key.id); if (!current || current.key !== key.key || current.revokedAt !== key.revokedAt || (current.authorized === false) !== (key.authorized === false)) continue; context.store.put('sshKey', { ...current, appliedAt: current.authorized === false ? null : new Date().toISOString() }); } };
    if (!this.options.sshHome && !this.options.sshAccount && this.options.proxySocket) { const observed = await this.agent({ action: 'ssh.reconcile', keys: keys.map(key => key.key) }); markApplied(); context.store.put('setting', { id: 'ssh', ...observed, checkedAt: new Date().toISOString() }); context.log('Applied public keys to the key-only unprivileged SSH account. Root access and unmanaged keys were preserved.'); return observed; }
    ensure(this.options.sshHome && this.options.sshAccount, 'Configure the managed SSH account and its home directory before applying keys.', 503, 'host_not_configured');
    const home = await realpath(this.options.sshHome), directory = join(home, '.ssh'), target = join(directory, 'authorized_keys');
    await mkdir(directory, { recursive: true, mode: 0o700 }); ensure(!(await lstat(directory)).isSymbolicLink(), 'The managed .ssh directory cannot be a symbolic link.');
    let previous = '';
    try { ensure(!(await lstat(target)).isSymbolicLink(), 'authorized_keys cannot be a symbolic link.'); previous = await readFile(target, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const start = '# BEGIN DREVANTA MANAGED KEYS', end = '# END DREVANTA MANAGED KEYS';
    ensure((previous.includes(start) && previous.includes(end)) || (!previous.includes(start) && !previous.includes(end)), 'Repair the incomplete managed SSH key block before applying changes.');
    const unmanaged = previous.replace(new RegExp(`${start}[\\s\\S]*?${end}\\n?`, 'g'), '').trimEnd();
    const content = `${unmanaged}${unmanaged ? '\n' : ''}${start}\n${keys.map(key => key.key + ' drevanta:' + key.id).join('\n')}\n${end}\n`;
    const temporary = join(directory, `.drevanta-${randomBytes(8).toString('hex')}`);
    await writeFile(temporary, content, { mode: 0o600, flag: 'wx' }); await rename(temporary, target); await chmod(directory, 0o700); await chmod(target, 0o600);
    markApplied();
    context.log('Updated Drevanta’s key block while preserving unmanaged authorized keys. Existing shell sessions are not terminated.');
    return { account: this.options.sshAccount, activeKeys: keys.length };
  }
  /* Traditional websites: nginx serves static roots directly; PHP sites run a
   * per-site php-fpm container bound to the same host path. WordPress support
   * uses the official wordpress:cli image against the managed MySQL engine. */
  async websiteRoot(site, context) { return join(context.store.directory, 'websites', site.name) + (site.documentRoot && site.documentRoot !== '.' ? '/' + site.documentRoot : ''); }
  async websitePrepare(context) {
    this.requireHost(); await this.network(context);
    const root = await this.websiteRoot(context.website, context);
    await this.docker(['run', '--rm', '--network', 'drevanta-private', '--mount', `type=bind,src=${root},dst=/var/www/html`, 'wordpress:cli', 'core', 'download', '--allow-root'], context, { timeout: 10 * 60_000 });
    return { prepared: true };
  }
  async websiteProvision(context) {
    this.requireHost(); await this.network(context);
    const site = context.website;
    if (site.type === 'static') return { container: null, phpPort: null };
    const name = 'drevanta-web-' + site.name, root = await this.websiteRoot(site, context);
    let found = false;
    try { const labelValue = await this.docker(['inspect', '--format', '{{index .Config.Labels "drevanta.website"}}', name], context, { log: () => {} }); ensure(labelValue === site.id, 'A website container with this name exists outside Drevanta.'); found = true; } catch (error) { if (error.code !== 'host_operation_failed') throw error; }
    if (found && site.phpVersion !== String(await this.docker(['inspect', '--format', '{{index .Config.Labels "drevanta.php"}}', name], context, { log: () => {} })).trim()) { await this.docker(['rm', '--force', name], context); found = false; }
    if (!found) await this.docker(['run', '--detach', '--name', name, '--label', 'drevanta.website=' + site.id, '--label', 'drevanta.php=' + site.phpVersion, '--label', 'drevanta.managed=true', '--network', 'drevanta-private', '--add-host', 'host.docker.internal:host-gateway', '--publish', '127.0.0.1::9000', '--restart', 'unless-stopped', '--pids-limit', '256', '--memory', '256m', '--cpus', '1', '--mount', `type=bind,src=${root},dst=/var/www/html`, `php:${site.phpVersion}-fpm-bookworm`], context, { timeout: 10 * 60_000 });
    else await this.docker(['start', name], context, { log: () => {} });
    const mapping = await this.docker(['port', name, '9000/tcp'], context, { log: () => {} });
    const match = /^127\.0\.0\.1:(\d+)$/m.exec(mapping); ensure(match, 'The PHP service did not bind to loopback.');
    return { container: name, phpPort: Number(match[1]) };
  }
  async websitePublish(context) {
    const site = context.website;
    ensure(site.hostname, 'The website has no hostname to publish.', 409);
    return this.agent({ action: 'website.publish', websiteId: site.id, hostname: site.hostname, kind: site.type === 'static' ? 'static' : 'php', phpPort: context.phpPort || null, root: await this.websiteRoot(site, context) }, 'https://' + site.hostname);
  }
  async websiteRemove(context) {
    this.requireHost(); const site = context.website;
    if (site.hostname) { try { await this.agent({ action: 'website.remove', websiteId: site.id, hostname: site.hostname }); } catch (error) { context.log('The website route removal reported: ' + error.message); } }
    try { await this.docker(['rm', '--force', 'drevanta-web-' + site.name], { ...context, log: () => {} }); } catch { /* The PHP container was already absent. */ }
    return { removed: true };
  }
  async websiteLifecycle(context) {
    this.requireHost(); const site = context.website;
    if (site.type === 'static') return { state: 'ready' };
    const name = 'drevanta-web-' + site.name;
    await this.docker(['restart', name], context);
    const actual = await this.docker(['inspect', '--format', '{{.State.Running}}', name], context, { log: () => {} });
    ensure(actual === 'true', 'The PHP container did not come back up.', 502);
    return { state: 'running' };
  }
  async websiteCommand(context) {
    this.requireHost(); await this.network(context);
    const root = await this.websiteRoot(context.website, context);
    ensure(Array.isArray(context.args) && context.args.length <= 40 && context.args.every(value => typeof value === 'string' && value.length <= 300 && !/[\r\n\0]/.test(value)), 'Invalid wp-cli arguments.');
    return this.docker(['run', '--rm', '--network', 'drevanta-private', '--mount', `type=bind,src=${root},dst=/var/www/html`, 'wordpress:cli', ...context.args], context, { timeout: 5 * 60_000 });
  }
  async websiteLogs(context) {
    this.requireHost();
    const result = await this.agent({ action: 'website.logs', websiteId: context.website.id, lines: 200 });
    return { access: result.access || [], error: result.error || [] };
  }
  /* One-click services: catalogued containers with persistent volumes, a
   * loopback port and optional published HTTPS hostnames. */
  async installService(context) {
    this.requireHost(); ensure(!this.options.volumeNamespace || /^[a-f0-9]{16}$/.test(this.options.volumeNamespace), 'Invalid volume namespace.');
    const { service, entry } = context, namespace = this.options.volumeNamespace ? this.options.volumeNamespace + '-' : '';
    const name = 'drevanta-' + entry.id, volume = `drevanta-${namespace}${entry.id}-data`;
    await this.network(context);
    let found = false;
    try { const labelValue = await this.docker(['inspect', '--format', '{{index .Config.Labels "drevanta.service"}}', name], context, { log: () => {} }); ensure(labelValue === entry.id, 'A container named ' + name + ' exists outside Drevanta.'); found = true; } catch (error) { if (error.code !== 'host_operation_failed') throw error; }
    if (!found) {
      const run = ['run', '--detach', '--name', name, '--label', 'drevanta.service=' + entry.id, '--label', 'drevanta.managed=true', '--network', 'drevanta-private', '--add-host', 'host.docker.internal:host-gateway', '--publish', '127.0.0.1::' + entry.port, '--restart', 'unless-stopped', '--memory', entry.memory, '--mount', `type=volume,src=${volume},dst=${entry.dataPath}`];
      if (entry.id === 'redis') {
        const directory = join(context.store.directory, 'service-secrets', entry.id); await mkdir(directory, { recursive: true, mode: 0o700 });
        await writeFile(join(directory, 'password'), context.store.reveal(service.credentialRef), { mode: 0o600 });
        run.push('--env', 'REDIS_PASSWORD_FILE=/run/drevanta/password', '--mount', `type=bind,src=${directory},dst=/run/drevanta,readonly`, '--entrypoint', 'sh', entry.image, '-c', 'exec redis-server --appendonly yes --requirepass "$(cat /run/drevanta/password)"');
      } else if (entry.id === 'n8n') {
        run.push('--env', 'N8N_ENCRYPTION_KEY=' + context.store.reveal(service.credentialRef), ...(this.options.publicURL ? ['--env', 'WEBHOOK_URL=' + this.options.publicURL + '/'] : []), '--env', 'GENERIC_TIMEZONE=UTC', entry.image);
      } else run.push(entry.image);
      await this.docker(run, context, { timeout: 10 * 60_000 });
    } else await this.docker(['start', name], context, { log: () => {} });
    const mapping = await this.docker(['port', name, entry.port + '/tcp'], context, { log: () => {} });
    const match = /^127\.0\.0\.1:(\d+)$/m.exec(mapping); ensure(match, 'The service did not bind to loopback.');
    const port = Number(match[1]);
    let ready = false;
    for (let attempt = 0; attempt < 60; attempt++) {
      try {
        if (entry.probe.kind === 'exec') { const out = await this.docker(['exec', name, 'sh', '-c', 'redis-cli --no-auth-warning -a "$(cat /run/drevanta/password)" ping'], context, { log: () => {} }); if (String(out).includes('PONG')) { ready = true; break; } }
        else { await this.run('curl', ['-sf', '--max-time', '5', 'http://127.0.0.1:' + port + entry.probe.path], { signal: context.signal, log: () => {}, timeout: 10000 }); ready = true; break; }
      } catch { await wait(context.signal); }
    }
    ensure(ready, entry.label + ' did not become ready on its published loopback port.', 502);
    return { container: name, port };
  }
  async serviceLifecycle(context) {
    this.requireHost(); const { service, entry } = context, name = 'drevanta-' + entry.id;
    const action = context.job.type === 'service.stop' ? 'stop' : 'start';
    await this.docker([action, name], context);
    const actual = await this.docker(['inspect', '--format', '{{.State.Running}}', name], context, { log: () => {} });
    ensure((actual === 'true') === (action === 'start'), 'The observed service state did not match the operation.', 502);
    return { state: actual === 'true' ? 'running' : 'stopped' };
  }
  async serviceUninstall(context) {
    this.requireHost(); const { service, entry } = context;
    if (service.hostname && this.options.proxySocket) { try { await this.agent({ action: 'proxy.remove', applicationId: service.id, hostname: service.hostname }); } catch (error) { context.log('The published service route removal reported: ' + error.message); } }
    try { await this.docker(['rm', '--force', 'drevanta-' + entry.id], { ...context, log: () => {} }); } catch { /* The container was already absent. */ }
    return { removed: true };
  }
  async servicePublish(context) {
    const { service } = context, hostname = context.hostname || service.hostname;
    return this.agent({ action: 'proxy.publish', applicationId: service.id, hostname, port: service.port, healthPath: '/' }, 'https://' + hostname);
  }
  async serviceUnpublish(context) {
    const { service } = context;
    return this.agent({ action: 'proxy.remove', applicationId: service.id, hostname: service.hostname });
  }
}
