import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { ControlPlane } from '../control-plane.mjs';
import { HostDriver } from '../host-driver.mjs';
import { dnssecKey, zoneFile, probeDNS, publishDNS } from '../dns-host.mjs';
import { pitrRestore } from '../database-host.mjs';
import { authenticate } from '../security.mjs';
import { createZip } from '../archive.mjs';

const testRoot = join(process.cwd(), 'var', 'tests'); await mkdir(testRoot, { recursive: true });

async function fixture(options = {}) {
  const directory = await mkdtemp(join(testRoot, 'drevanta-gap-'));
  const plane = new ControlPlane({ directory, publicURL: 'https://panel.example.com', ...options }); await plane.initialize('owner', 'Fixture-password-for-tests-123');
  const login = await plane.login('owner', 'Fixture-password-for-tests-123'), actor = authenticate(plane.store, login.token);
  return { directory, plane, actor, login, token: login.token, async close() { plane.close(); await rm(directory, { recursive: true, force: true }); } };
}
const header = () => ({ idempotencyKey: 'gap-' + Math.random().toString(36).slice(2, 14) });
const request = async (plane, actor, method, path, input = {}, context = {}) => { const response = await plane.dispatch(actor, method, path, input, context); return response && typeof response === 'object' && 'body' in response ? response.body : response; };

test('preview environments run an isolated container, expose an authenticated route, cap at three, expire and promote', async () => {
  const f = await fixture(); try {
    const p = await request(f.plane, f.actor, 'POST', '/projects', { name: 'School' });
    const app = await request(f.plane, f.actor, 'POST', '/applications', { projectId: p.id, name: 'School API' });
    const bytes = createZip([{ name: 'package.json', data: JSON.stringify({ name: 'school-api', scripts: { start: 'node server.js' } }) }, { name: 'server.js', data: 'console.log("fixture")' }]);
    const source = await request(f.plane, f.actor, 'POST', `/applications/${app.id}/sources`, bytes, { idempotencyKey: 'gap-source-' + Math.random().toString(36).slice(2, 10), raw: bytes });
    const stops = [];
    f.plane.driver = { enabled: true, preview: async context => ({ container: 'drevanta-preview-aaaaaaaaaaaa', image: 'drevanta/app-x:preview-aaaaaaaaaaaa', privatePort: 45678 }), previewStop: async context => { stops.push(context.job.input.container); return { stopped: true }; } };
    const created = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      const job = await request(f.plane, f.actor, 'POST', `/applications/${app.id}/previews`, {}, header(f.token));
      await f.plane.runNext(); created.push(job);
    }
    await assert.rejects(request(f.plane, f.actor, 'POST', `/applications/${app.id}/previews`, {}, header(f.token)), error => error.status === 409);
    const listed = await request(f.plane, f.actor, 'GET', `/applications/${app.id}/previews`, {}, header(f.token));
    assert.equal(listed.filter(item => item.state === 'ready').length, 3);
    assert.equal(listed[0].container, 'drevanta-preview-aaaaaaaaaaaa');
    assert.ok(Date.parse(listed[0].expiresAt) > Date.now() + 100 * 60_000);
    // Foreign scopes stay outside: a stranger token cannot even read the project.
    await assert.rejects(request(f.plane, { id: 'stranger', owner: false, scopes: [], projectIds: [] }, 'GET', '/overview', {}, {}), error => error.status === 403);
    // Stop retires the record and calls the driver.
    await request(f.plane, f.actor, 'DELETE', `/applications/${app.id}/previews/${listed[0].id}`, {}, header(f.token));
    await f.plane.runNext();
    assert.equal(f.plane.store.get('preview', listed[0].id).state, 'stopped');
    assert.deepEqual(stops, ['drevanta-preview-aaaaaaaaaaaa']);
    // Promotion reuses the preview's exact source snapshot in a normal deployment.
    const promote = await request(f.plane, f.actor, 'POST', `/applications/${app.id}/previews/${listed[0].id}/promote`, {}, header(f.token));
    assert.equal(promote.type, 'deployment.create'); assert.equal(promote.input.sourceId, source.id);
    // Expiry: a past TTL triggers the sweep on the next telemetry tick.
    const remaining = f.plane.store.list('preview').filter(item => item.state === 'ready');
    f.plane.store.put('preview', { ...remaining[0], expiresAt: new Date(Date.now() - 1000).toISOString() });
    f.plane.driver.previewStop = async context => { stops.push(context.job.input.container); return { stopped: true }; };
    await f.plane.expirePreviews();
    assert.equal(f.plane.store.get('preview', remaining[0].id).state, 'expired');
    assert.equal(stops.length, 2);
    await assert.rejects(request(f.plane, f.actor, 'POST', `/applications/${app.id}/previews`, { sourceId: 'source_missing' }, header(f.token)), error => error.status === 409);
  } finally { await f.close(); }
});

test('the preview proxy streams the loopback container only for authorized sessions and explains expired previews', async () => {
  const upstream = createServer((incoming, outgoing) => { outgoing.writeHead(200, { 'content-type': 'text/plain' }); outgoing.end('preview body'); });
  await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
  const f = await fixture(); try {
    const p = await request(f.plane, f.actor, 'POST', '/projects', { name: 'School' });
    const app = await request(f.plane, f.actor, 'POST', '/applications', { projectId: p.id, name: 'School API' });
    const port = upstream.address().port;
    f.plane.store.create('preview', { id: 'preview_11111111-2222-3333-4444-555555555555', appId: app.id, projectId: p.id, sourceId: null, container: 'drevanta-preview-aaaaaaaaaaaa', port, state: 'ready', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3600_000).toISOString() });
    const { previewHTTP } = await import('../previews-http.mjs');
    const call = async (headers = {}) => new Promise(async resolve => {
      let body = '';
      const response = { writeHead: (status, head) => { response.status = status; response.headers = head; }, end: value => { body = value; resolve({ status: response.status, body }); }, setHeader() {} };
      const request = { headers, method: 'GET', url: `/previews/preview_11111111-2222-3333-4444-555555555555/`, pipe: outgoing => outgoing.end(), on: () => {} };
      const handled = await previewHTTP(f.plane, request, response, { publicURL: 'https://panel.example.com' }, new URL(`https://panel.example.com/previews/preview_11111111-2222-3333-4444-555555555555/`)).catch(error => ({ status: error.status, body: error.message }));
      if (handled === true) resolve({ status: response.status ?? 'streaming', body: response.body }); else if (handled === false) resolve({ status: 'unmatched' }); else resolve(handled);
    });
    const anonymous = await call(); assert.equal(anonymous.status, 303);
    const authorized = await call({ authorization: 'Bearer ' + f.token }); assert.ok(authorized.status === 200 || authorized.status === 'streaming', 'the authorized proxy reaches the preview container');
    f.plane.store.put('preview', { ...f.plane.store.get('preview', 'preview_11111111-2222-3333-4444-555555555555'), state: 'expired' });
    const expired = await call({ authorization: 'Bearer ' + f.token }); assert.equal(expired.status, 404);
  } finally { upstream.closeAllConnections?.(); upstream.close(); await f.close(); }
});

test('generated Dockerfiles cache npm downloads and builds stay cached per source revision', async () => {
  const directory = await mkdtemp(join(testRoot, 'drevanta-build-'));
  try {
    const root = join(directory, 'project'); await mkdir(root, { recursive: true });
    await mkdir(join(directory, 'build'), { recursive: true });
    await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'school-api', scripts: { build: 'node build.js', start: 'node server.js' } }));
    await writeFile(join(root, 'package-lock.json'), '{}');
    const calls = [];
    let imageExists = false;
    const driver = new HostDriver({ enabled: true, execute: async (command, args) => { calls.push([command, ...args]); if (args[0] === 'image') { if (imageExists) return ''; const error = new Error('No such image.'); error.code = 'host_operation_failed'; throw error; } if (args[0] === 'build') imageExists = true; if (args[0] === 'port') return '127.0.0.1:45678'; return ''; } });
    const app = { id: 'application_x', framework: 'node', buildMode: 'auto', nodeVersion: '22', port: 3000, startCommand: 'npm start', buildEnvironment: {}, memoryMB: null, restartOnFailure: true, bindings: [] };
    const image = await driver.buildImage({ app, source: { sha256: 'a'.repeat(64) }, log: () => {}, signal: undefined, allowCachedImage: true }, { image: 'drevanta/app-x:preview-aaaaaaaaaaaa', root, directory: join(directory, 'build') });
    assert.equal(image, 'drevanta/app-x:preview-aaaaaaaaaaaa');
    const build = calls.find(call => call[1] === 'build'); assert.ok(build, 'docker build ran');
    assert.ok(build.includes('BUILDKIT_INLINE_CACHE=1'), 'inline cache metadata is kept for user Dockerfiles');
    const dockerfile = await readFile(join(directory, 'build', 'Dockerfile'), 'utf8');
    assert.ok(dockerfile.includes('--mount=type=cache,target=/home/node/.npm,uid=1000,gid=1000 npm ci'), 'npm ci runs from a cache mount');
    assert.ok(dockerfile.includes('ENV npm_config_cache=/home/node/.npm'), 'the cache directory is pinned for the node user');
    // A second build of the same image tag reuses the image instead of rebuilding.
    const inspect = calls.find(call => call[1] === 'image'); assert.ok(inspect, 'the builder asks docker for an existing image');
    const reused = await driver.buildImage({ app, source: { sha256: 'a'.repeat(64) }, log: () => {}, signal: undefined, allowCachedImage: true }, { image: 'drevanta/app-x:preview-aaaaaaaaaaaa', root, directory: join(directory, 'build2') });
    assert.ok(calls.filter(call => call[1] === 'build').length === 1, 'the second build of the same revision was skipped');
    assert.equal(reused, image);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test('MySQL point-in-time recovery restores the last full backup and replays binlogs into an untouched copy', async () => {
  const f = await fixture(); try {
    const p = await request(f.plane, f.actor, 'POST', '/projects', { name: 'School' });
    const dbRecord = f.plane.store.create('database', { projectId: p.id, engine: 'mysql', database: 'school', username: 'u_school', passwordRef: f.plane.store.secret('pitr-password-1234567890'), userId: null, state: 'ready', host: 'drevanta-mysql', port: 3306 });
    const user = f.plane.store.create('databaseUser', { projectId: p.id, engine: 'mysql', username: 'u_school', passwordRef: dbRecord.passwordRef, state: 'ready', grants: [{ databaseId: dbRecord.id, role: 'manager', privileges: Object.keys({ select: 1 }) }], appliedGrants: [] });
    f.plane.store.put('database', { ...dbRecord, userId: user.id });
    const finishedAt = new Date(Date.now() - 3 * 3600_000).toISOString();
    const backupId = 'operation_backup0000';
    const dump = '-- CHANGE REPLICATION SOURCE TO SOURCE_BINLOG=\'binlog.000004\', SOURCE_BINLOG_POS=517;\nCREATE TABLE t (id INT);';
    await mkdir(join(f.directory, 'backups'), { recursive: true });
    await writeFile(join(f.directory, 'backups', backupId + '.sql'), dump);
    f.plane.store.db.prepare('INSERT INTO idempotency(actor,key,digest,operation_id) VALUES(?,?,?,?)').run('seed', 'k1', 'd1', backupId);
    f.plane.store.create('operation', { id: backupId, type: 'database.backup', resourceId: dbRecord.id, projectId: p.id, actorId: 'system', input: {}, state: 'succeeded', logs: [], requestedAt: finishedAt, startedAt: finishedAt, finishedAt: new Date(Date.parse(finishedAt) + 60_000).toISOString(), result: { sha256: (await import('node:crypto')).createHash('sha256').update(dump).digest('hex'), bytes: dump.length } });
    const commands = [];
    const host = {
      service: async () => 'drevanta-mysql',
      admin: async (engine, sql, context) => {
        commands.push(sql);
        if (/SHOW BINARY LOGS/.test(sql)) return 'binlog.000003\t170\nbinlog.000004\t517\nbinlog.000005\t900\n';
        return '';
      },
      docker: async args => { commands.push('docker:' + args.join(' ')); return ''; },
    };
    const target = new Date(Date.now() - 60 * 60_000).toISOString();
    const result = await pitrRestore.call(host, { database: f.plane.store.get('database', dbRecord.id), store: f.plane.store, job: { input: { targetTime: target } }, log: () => {}, signal: undefined });
    assert.equal(result.binlogReplayed, true);
    assert.ok(result.database.startsWith('school_pitr'), 'the copy carries a pitr name: ' + result.database);
    const restore = commands.find(value => value.startsWith('docker:exec -i drevanta-mysql mysql --defaults-extra-file=/run/drevanta/root.cnf ' + result.database));
    assert.ok(restore, 'the dump was restored into the copy');
    const replay = commands.find(value => value.includes('mysqlbinlog'));
    assert.ok(replay, 'binlogs were replayed');
    assert.ok(replay.includes('--start-position=517'), 'replay starts at the recorded coordinates');
    assert.ok(replay.includes(`--rewrite-db='school->${result.database}'`), 'events are rewritten onto the copy');
    assert.ok(replay.includes('binlog.000004 binlog.000005'), 'only logs from the recorded file onward are used');
    assert.ok(replay.includes('--skip-gtids'), 'GTIDs are skipped on replay');
    const restored = f.plane.store.list('database').find(item => item.database === result.database);
    assert.equal(restored.pitrOf, dbRecord.id);
    assert.equal(restored.state, 'ready');
    const grants = f.plane.store.get('databaseUser', user.id).grants;
    assert.ok(grants.some(grant => grant.databaseId === restored.id), 'the original user can inspect the copy');
    await assert.rejects(pitrRestore.call(host, { database: { ...dbRecord, engine: 'postgres' }, store: f.plane.store, job: { input: { targetTime: target } }, log: () => {}, signal: undefined }), error => error.status === 409 && /base data/.test(error.message), 'PostgreSQL without base-backup data is refused');
    await assert.rejects(pitrRestore.call(host, { database: dbRecord, store: f.plane.store, job: { input: { targetTime: new Date(Date.now() + 3600_000).toISOString() } }, log: () => {}, signal: undefined }), error => error.status === 400);
    await assert.rejects(pitrRestore.call({ service: async () => 'drevanta-mysql' }, { database: { ...dbRecord, id: 'database_other', database: 'other' }, store: f.plane.store, job: { input: { targetTime: target } }, log: () => {}, signal: undefined }), error => error.status === 409);
  } finally { await f.close(); }
});

test('PostgreSQL point-in-time recovery boots a recovery cluster from the base backup and replays archived WAL', async () => {
  const f = await fixture(); try {
    const p = await request(f.plane, f.actor, 'POST', '/projects', { name: 'School' });
    const dbRecord = f.plane.store.create('database', { projectId: p.id, engine: 'postgres', database: 'school', username: 'u_school', passwordRef: f.plane.store.secret('pitr-password-1234567890'), userId: null, state: 'ready', host: 'drevanta-postgres', port: 5432 });
    const user = f.plane.store.create('databaseUser', { projectId: p.id, engine: 'postgres', username: 'u_school', passwordRef: dbRecord.passwordRef, state: 'ready', grants: [{ databaseId: dbRecord.id, role: 'manager', privileges: Object.keys({ select: 1 }) }], appliedGrants: [] });
    f.plane.store.put('database', { ...dbRecord, userId: user.id });
    const finishedAt = new Date(Date.now() - 3 * 3600_000).toISOString();
    const backupId = 'operation_backuppg00';
    const dump = 'CREATE TABLE t (id INT);';
    await mkdir(join(f.directory, 'backups'), { recursive: true });
    await writeFile(join(f.directory, 'backups', backupId + '.sql'), dump);
    const baseBytes = Buffer.from('PG_BASE_BACKUP_TAR'.repeat(40));
    await writeFile(join(f.directory, 'backups', backupId + '.base.tar.gz'), baseBytes);
    const { createHash } = await import('node:crypto');
    f.plane.store.db.prepare('INSERT INTO idempotency(actor,key,digest,operation_id) VALUES(?,?,?,?)').run('seed', 'k2', 'd2', backupId);
    f.plane.store.create('operation', { id: backupId, type: 'database.backup', resourceId: dbRecord.id, projectId: p.id, actorId: 'system', input: {}, state: 'succeeded', logs: [], requestedAt: finishedAt, startedAt: finishedAt, finishedAt: new Date(Date.parse(finishedAt) + 60_000).toISOString(), result: { sha256: createHash('sha256').update(dump).digest('hex'), bytes: dump.length, baseBackup: backupId + '.base.tar.gz', baseSha256: createHash('sha256').update(baseBytes).digest('hex'), baseBytes: baseBytes.length } });
    const commands = [];
    const host = {
      options: { volumeNamespace: '' },
      service: async () => 'drevanta-postgres',
      admin: async (engine, sql) => { commands.push('admin:' + sql); return ''; },
      docker: async args => { commands.push('docker:' + args.join(' ')); return 'postgres:17-alpine\n'; },
    };
    const target = new Date(Date.now() - 60 * 60_000).toISOString();
    const result = await pitrRestore.call(host, { database: f.plane.store.get('database', dbRecord.id), store: f.plane.store, job: { id: 'operation_pitrpg00001', input: { targetTime: target } }, log: () => {}, signal: undefined });
    assert.equal(result.walReplayed, true);
    assert.ok(result.database.startsWith('school_pitr'), 'the copy carries a pitr name: ' + result.database);
    assert.equal(result.host, 'drevanta-postgres-pitr');
    assert.equal(result.port, 5432);
    assert.ok(commands.some(value => value.includes('pg_switch_wal')), 'the current WAL segment is archived before recovery');
    const script = await readFile(join(f.directory, 'backups', 'operation_pitrpg00001-recovery.sh'), 'utf8');
    assert.ok(script.includes("restore_command = 'cp /drevanta-wal/%f %p'"), 'the recovery script restores WAL from the archive');
    assert.ok(script.includes(`recovery_target_time = '${target.replace('T', ' ').replace(/\.\d{3}Z$/, '+00')}'`), 'the script targets the requested moment in PostgreSQL spelling');
    assert.ok(script.includes("recovery_target_action = 'promote'"), 'the copy promotes after reaching the target');
    assert.ok(script.includes('chown -R 70:70 /target'), 'the data directory is handed to the postgres user');
    const run = commands.find(value => value.includes('run --detach --name drevanta-postgres-pitr'));
    assert.ok(run, 'a detached recovery container starts');
    assert.ok(run.includes('type=volume,src=drevanta-postgres-pitr,dst=/var/lib/postgresql/data'), 'the recovered data volume is mounted');
    assert.ok(run.includes('type=volume,src=drevanta-postgres-wal,dst=/drevanta-wal,readonly'), 'the WAL archive is mounted read-only');
    assert.ok(run.includes('--network drevanta-private'), 'the copy stays on the private network');
    assert.ok(run.includes('--restart no'), 'the copy does not restart with the host');
    const seed = commands.find(value => value.includes('run --rm --entrypoint sh'));
    assert.ok(seed && seed.includes('type=volume,src=drevanta-postgres-pitr,dst=/target'), 'the base backup is unpacked into a fresh volume');
    assert.ok(commands.some(value => value.includes('exec --user postgres drevanta-postgres-pitr pg_isready')), 'readiness is probed on the copy');
    const rename = commands.find(value => value.includes('ALTER DATABASE "school" RENAME TO'));
    assert.ok(rename && rename.includes(result.database), 'the recovered database is renamed to the pitr name');
    const restored = f.plane.store.list('database').find(item => item.database === result.database);
    assert.equal(restored.pitrOf, dbRecord.id);
    assert.equal(restored.state, 'ready');
    const account = f.plane.store.get('databaseUser', user.id);
    assert.ok(account.grants.some(grant => grant.databaseId === restored.id), 'the user record can inspect the copy');
    assert.ok(account.appliedGrants.some(grant => grant.databaseId === restored.id), 'privileges already exist inside the recovered cluster');
    assert.ok(!commands.some(value => value.startsWith('docker:rm --force drevanta-postgres-pitr')), 'a successful recovery leaves its container running');
  } finally { await f.close(); }
});

test('a failed PostgreSQL recovery cleans up its container and volume', async () => {
  const f = await fixture(); try {
    const p = await request(f.plane, f.actor, 'POST', '/projects', { name: 'School' });
    const dbRecord = f.plane.store.create('database', { projectId: p.id, engine: 'postgres', database: 'school', username: 'u_school', passwordRef: f.plane.store.secret('pitr-password-1234567890'), userId: null, state: 'ready', host: 'drevanta-postgres', port: 5432 });
    const finishedAt = new Date(Date.now() - 3 * 3600_000).toISOString();
    const backupId = 'operation_backuppg01';
    await mkdir(join(f.directory, 'backups'), { recursive: true });
    const baseBytes = Buffer.from('PG_BASE_BACKUP_TAR');
    await writeFile(join(f.directory, 'backups', backupId + '.base.tar.gz'), baseBytes);
    const { createHash } = await import('node:crypto');
    f.plane.store.db.prepare('INSERT INTO idempotency(actor,key,digest,operation_id) VALUES(?,?,?,?)').run('seed', 'k3', 'd3', backupId);
    f.plane.store.create('operation', { id: backupId, type: 'database.backup', resourceId: dbRecord.id, projectId: p.id, actorId: 'system', input: {}, state: 'succeeded', logs: [], requestedAt: finishedAt, startedAt: finishedAt, finishedAt: new Date(Date.parse(finishedAt) + 60_000).toISOString(), result: { sha256: 'x'.repeat(64), bytes: 1, baseBackup: backupId + '.base.tar.gz', baseSha256: createHash('sha256').update(baseBytes).digest('hex'), baseBytes: baseBytes.length } });
    const commands = [];
    const host = {
      options: { volumeNamespace: '' },
      service: async () => 'drevanta-postgres',
      admin: async () => '',
      docker: async args => { commands.push('docker:' + args.join(' ')); if (args[0] === 'run' && args.includes('--detach')) throw Error('the recovery cluster never became consistent'); return 'postgres:17-alpine'; },
    };
    const target = new Date(Date.now() - 60 * 60_000).toISOString();
    await assert.rejects(pitrRestore.call(host, { database: dbRecord, store: f.plane.store, job: { id: 'operation_pitrpg00002', input: { targetTime: target } }, log: () => {}, signal: undefined }), /never became consistent/);
    assert.ok(commands.some(value => value.includes('rm --force drevanta-postgres-pitr')), 'the recovery container is removed after a failure');
    assert.ok(commands.some(value => value.includes('volume rm --force drevanta-postgres-pitr')), 'the recovery volume is removed after a failure');
  } finally { await f.close(); }
});

test('PostgreSQL backups capture a checksummed physical base backup for point-in-time recovery', async () => {
  const f = await fixture(); try {
    const p = await request(f.plane, f.actor, 'POST', '/projects', { name: 'School' });
    const dbRecord = f.plane.store.create('database', { projectId: p.id, engine: 'postgres', database: 'school', username: 'u_school', passwordRef: f.plane.store.secret('pitr-password-1234567890'), userId: null, state: 'ready', host: 'drevanta-postgres', port: 5432 });
    const dump = 'CREATE TABLE t (id INT);';
    const { createHash } = await import('node:crypto');
    const commands = [];
    const host = {
      admin: async (engine, sql) => { commands.push('admin:' + sql); return ''; },
      docker: async (args, context, options) => {
        commands.push('docker:' + args.join(' '));
        if (args.includes('pg_dump') && options?.stdoutFile) await writeFile(options.stdoutFile, dump);
        if (args[0] === 'cp') await writeFile(args[2], Buffer.from('PGTAR'.repeat(100)));
        return '';
      },
    };
    const jobId = 'operation_backuppg02';
    const result = await HostDriver.prototype.backup.call(host, { database: dbRecord, store: f.plane.store, job: { id: jobId }, log: () => {}, signal: undefined });
    assert.ok(result.sha256, 'the SQL dump is checksummed');
    assert.equal(result.baseBackup, jobId + '.base.tar.gz', 'a base backup artifact is recorded');
    const gz = await readFile(join(f.directory, 'backups', jobId + '.base.tar.gz'));
    assert.equal(gz.length, result.baseBytes);
    assert.equal(result.baseSha256, createHash('sha256').update(gz).digest('hex'), 'the checksum covers the stored artifact');
    assert.ok(commands.some(value => value.includes('pg_basebackup --username=postgres --format=tar --wal-method=none')), 'pg_basebackup runs with WAL pulled from the archive');
    assert.ok(commands.some(value => value.includes('CHECKPOINT')), 'a checkpoint precedes the base backup');
    assert.ok(commands.some(value => value.includes('pg_switch_wal')), 'WAL is switched so the backup segment is archived');
    await assert.rejects(readFile(join(f.directory, 'backups', jobId + '.base.tar')), /ENOENT/, 'the plain tar never stays on disk');
  } finally { await f.close(); }
});

test('the managed PostgreSQL engine archives WAL from creation', async () => {
  const f = await fixture(); try {
    const created = [];
    const host = {
      options: { volumeNamespace: 'abc123def4567890' },
      requireHost: () => {},
      network: async () => {},
      prepareWalArchive: HostDriver.prototype.prepareWalArchive,
      admin: async () => '',
      docker: async args => { created.push(args); if (args[0] === 'inspect') { const error = new Error('No such container'); error.code = 'host_operation_failed'; throw error; } return ''; },
    };
    await HostDriver.prototype.service.call(host, 'postgres', { store: f.plane.store, signal: undefined, log: () => {} });
    const runArgs = created.find(args => args[0] === 'run' && args.includes('--detach'));
    assert.ok(runArgs, 'the engine container is created');
    assert.ok(runArgs.some(arg => String(arg).includes('postgres-wal')), 'a dedicated WAL archive volume is mounted');
    assert.ok(runArgs.includes('archive_mode=on'), 'WAL archiving is enabled from creation');
    assert.ok(runArgs.includes('wal_level=replica'), 'the WAL level keeps recovery information');
    assert.ok(runArgs.includes('archive_command=test ! -f /drevanta-wal/%f && cp %p /drevanta-wal/%f'), 'archived segments are kept once');
    assert.ok(runArgs.includes('archive_timeout=60s'), 'low-traffic engines still archive every minute');
    const prepare = created.find(args => args[0] === 'run' && args.some(arg => String(arg).includes('chown -R 70:70 /drevanta-wal')));
    assert.ok(prepare, 'the WAL archive volume is made writable for the postgres user before first use');
    assert.equal(f.plane.store.get('engine', 'postgres').walReady, true, 'the prepared volume is remembered so the helper stays off the hot path');
  } finally { await f.close(); }
});

test('DNSSEC keys are valid algorithm-13 KSKs; zones publish AXFR restrictions and signing keys', async () => {
  const key = dnssecKey('school.example');
  assert.match(key.identifier, /^\d{5}$/);
  assert.ok(key.keyLine.startsWith('school.example. 3600 IN DNSKEY 257 3 13 '));
  const publicKey = Buffer.from(key.keyLine.split(' ').at(-1), 'base64');
  assert.equal(publicKey.length, 64, 'an ECDSA P-256 public point is 64 bytes');
  assert.equal(key.privateFile.startsWith('Private-key-format: v1.3\nAlgorithm: 13 (ECDSAP256SHA256)\n'), true);
  const privateScalar = Buffer.from(key.privateFile.split('PrivateKey: ')[1].trim(), 'base64');
  assert.equal(privateScalar.length, 32);
  const infrastructure = { nameservers: ['ns1.school.example', 'ns2.school.example'], ipv4: '192.0.2.10', allowAxfrTo: ['198.51.100.7'], dnssec: true };
  const zone = { id: 'zone1', name: 'school.example', dnsMode: 'managed' };
  const file = zoneFile(zone, [{ id: 'r1', zoneId: 'zone1', type: 'A', name: 'www', value: '192.0.2.10', ttl: 3600 }], infrastructure, 1764500000);
  assert.match(file, /@ IN SOA ns1\.school\.example\. hostmaster\.school\.example\. 1764500000 3600 600 1209600 300/);
  const f = await fixture(); try {
    f.plane.store.put('setting', { id: 'dns', nameservers: ['ns1.school.example', 'ns2.school.example'], ipv4: '192.0.2.10', allowAxfrTo: ['198.51.100.7'], dnssec: true, serial: 1764499999 });
    f.plane.store.put('domainZone', { id: 'zone1', name: 'school.example', dnsMode: 'managed' });
    f.plane.store.put('dnsRecord', { id: 'r1', zoneId: 'zone1', type: 'A', name: '@', value: '192.0.2.10', ttl: 3600 });
    const commands = [];
    const driver = new HostDriver({ enabled: true, serverIP: '192.0.2.10', execute: async (command, args) => { commands.push([command, ...args]); if (args[0] === 'inspect') { const error = new Error('No such container.'); error.code = 'host_operation_failed'; throw error; } return 'true'; } });
    driver.options.resolveSOA = async () => ({ serial: Math.floor(Date.now() / 1000) });
    const context = { store: f.plane.store, log: () => {}, signal: undefined };
    const outcome = await publishDNS.call(driver, context);
    assert.equal(outcome.listenerVerified, true);
    const corefile = await readFile(join(f.directory, 'dns', 'Corefile'), 'utf8');
    assert.ok(corefile.includes('transfer {\n  to 198.51.100.7\n }'), 'AXFR is restricted to the secondary address');
    assert.ok(corefile.includes('dnssec {\n  key file /zones/keys/zone1/Kschool.example.+013+'), 'the zone is signed with a stored key');
    const storedKey = JSON.parse(await readFile(join(f.directory, 'dns', 'keys', 'zone1', 'key.txt'), 'utf8'));
    const keyText = await readFile(join(f.directory, 'dns', 'keys', 'zone1', storedKey.keyFile + '.key'), 'utf8');
    assert.match(keyText, /IN DNSKEY 257 3 13 /);
    const run = commands.find(call => call[1] === 'run');
    assert.ok(run && run.join(' ').includes('coredns/coredns'), 'the hardened CoreDNS container was launched');
    // The probe reports serial mismatches and consecutive failures raise a DNS alert.
    f.plane.options.probeSOA = async () => ({ serial: 1 });
    const probe = await probeDNS(f.plane);
    assert.equal(probe.ok, false); assert.equal(probe.failures, 1);
    const sample = { at: new Date().toISOString(), dns: { ok: false, failures: 2 } };
    const alerts = f.plane.telemetry.alertsFrom([sample]);
    assert.equal(alerts.some(alert => alert.type === 'dns'), true);
  } finally { await f.close(); }
});

test('alert delivery posts new alerts to the webhook and email, then only re-delivers after recovery', async () => {
  const f = await fixture(); try {
    const deliveries = [];
    f.plane.options.fetch = async (url, init) => { deliveries.push({ url, body: JSON.parse(init.body) }); return { ok: true, body: { cancel: async () => {} } }; };
    f.plane.store.put('setting', { id: 'alerts', enabled: true, webhookUrl: 'https://hooks.example.com/drevanta', mailboxId: null, notifyEmail: 'owner@example.com' });
    const alert = [{ type: 'exited', container: 'dv-app', appId: null, at: new Date().toISOString(), detail: 'The container stopped unexpectedly with exit code 1.' }];
    await f.plane.telemetry.deliverAlerts(alert);
    assert.equal(deliveries.length, 1); assert.equal(deliveries[0].body.alert.type, 'exited');
    await f.plane.telemetry.deliverAlerts(alert);
    assert.equal(deliveries.length, 1, 'the same raised alert is not re-delivered');
    await f.plane.telemetry.deliverAlerts([]);
    await f.plane.telemetry.deliverAlerts(alert);
    assert.equal(deliveries.length, 2, 'recovery clears the deduplication and re-delivers');
    const audits = f.plane.store.audits().filter(item => item.action?.startsWith('alert.deliver'));
    assert.ok(audits.length >= 2);
    // Configuration validates URLs and mailboxes.
    await request(f.plane, f.actor, 'PUT', '/preferences', { alertDelivery: { enabled: true, webhookUrl: 'not-a-url' } }, header(f.token)).catch(error => assert.equal(error.status, 400));
    const saved = await request(f.plane, f.actor, 'PUT', '/preferences', { alertDelivery: { enabled: true, webhookUrl: 'https://hooks.example.com/x', notifyEmail: 'ops@example.com' } }, header(f.token));
    assert.equal(saved.alertDelivery.enabled, true);
    assert.equal(saved.alertDelivery.notifyEmail, 'ops@example.com');
    await assert.rejects(request(f.plane, f.actor, 'PUT', '/preferences', { alertDelivery: { mailboxId: 'mailbox_missing' } }, header(f.token)), error => error.status === 409);
  } finally { await f.close(); }
});
