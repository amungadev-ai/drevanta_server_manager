import { mkdir, writeFile, readFile, chmod, rename } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { ensure, Problem } from './security.mjs';
import { privileges, permission, databaseOwnerRole } from './databases.mjs';

const name = value => { ensure(/^[a-z_][a-z0-9_]{0,47}$/.test(value), 'Invalid SQL identifier.'); return value; };
const quoted = value => "'" + value.replaceAll("'", "''") + "'";
const sleep = () => new Promise(resolve => setTimeout(resolve, 500));
/* Loaded by the phpMyAdmin image from /etc/phpmyadmin/config.user.inc.php.
 * The image's config.inc.php increments $i before including this file, so the
 * setting must target every configured server rather than trusting the index.
 * The four system catalogs are MySQL internals — they stay reachable by
 * typing a name under Server > Databases, just out of the navigation. */
const phpMyAdminConfig = `<?php
foreach (array_keys($cfg['Servers']) as $i) {
    $cfg['Servers'][$i]['hide_db'] = '^(information_schema|performance_schema|mysql|sys)$';
}
`;
async function writePhpMyAdminConfig(store) {
  const directory = join(store.directory, 'tool-secrets', 'mysql'); await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, 'config.user.inc.php');
  await writeFile(file, phpMyAdminConfig, { mode: 0o644 }); await chmod(file, 0o644); // the service umask can tighten writeFile's mode; the container reads this bind-mounted file
  return file;
}
async function postgresSQL(db, sql, context) { return this.docker(['exec', '-i', '--user', 'postgres', 'drevanta-postgres', 'psql', '--no-psqlrc', '--username=postgres', '--dbname', name(db.database), '--set=ON_ERROR_STOP=1'], context, { input: sql, log: () => {} }); }
export async function provisionDatabase(context) {
  const db = context.database; await this.service(db.engine, context); const identifier = name(db.database);
  if (db.engine === 'mysql') await this.admin('mysql', `CREATE DATABASE IF NOT EXISTS \`${identifier}\` CHARACTER SET utf8mb4;`, context, false);
  else {
    const existing = await this.admin('postgres', `SELECT datname FROM pg_database WHERE datname=${quoted(identifier)};`, context, false);
    if (!existing.trim()) await this.admin('postgres', `CREATE DATABASE "${identifier}";`, context, false);
  }
  await databaseUsers.call(this, { ...context, engine: db.engine });
  context.log('Database and database-scoped user privileges verified on the private network.');
  return { host: 'drevanta-' + db.engine, port: db.engine === 'mysql' ? 3306 : 5432 };
}
export async function databaseUsers(context) {
  const engine = context.engine || context.job.input.engine, { store } = context; await this.service(engine, context);
  const databases = store.list('database').filter(db => !db.external && db.engine === engine && (db.state === 'ready' || db.id === context.database?.id)), users = store.list('databaseUser').filter(user => user.engine === engine);
  for (const db of databases) if (engine === 'postgres') {
    const role = databaseOwnerRole(db), exists = await this.admin(engine, `SELECT rolname FROM pg_roles WHERE rolname=${quoted(role)};`, context, false);
    if (!exists.trim()) await this.admin(engine, `CREATE ROLE "${role}" NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;`, context, false);
    await this.admin(engine, `ALTER DATABASE "${name(db.database)}" OWNER TO "${role}"; REVOKE ALL ON DATABASE "${db.database}" FROM PUBLIC;`, context, false);
    await postgresSQL.call(this, db, `ALTER SCHEMA public OWNER TO "${role}"; REVOKE ALL ON SCHEMA public FROM PUBLIC;`, context);
  }
  for (const user of users) {
    const username = name(user.username), password = store.reveal(user.passwordRef);
    if (engine === 'mysql') {
      // NO_BACKSLASH_ESCAPES makes quoted secret values independent of SQL backslash rules.
      await this.admin(engine, `SET SESSION sql_mode='NO_BACKSLASH_ESCAPES'; CREATE USER IF NOT EXISTS ${quoted(username)}@'%' IDENTIFIED BY ${quoted(password)}; ALTER USER ${quoted(username)}@'%' IDENTIFIED BY ${quoted(password)}; REVOKE ALL PRIVILEGES, GRANT OPTION FROM ${quoted(username)}@'%';`, context, false);
    } else {
      const exists = await this.admin(engine, `SELECT rolname FROM pg_roles WHERE rolname=${quoted(username)};`, context, false);
      await this.admin(engine, `${exists.trim() ? 'ALTER' : 'CREATE'} ROLE "${username}" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD ${quoted(password)};`, context, false);
    }
    for (const db of databases) {
      const grant = user.grants.find(grant => grant.databaseId === db.id);
      if (engine === 'mysql') {
        if (grant) await this.admin(engine, `GRANT ${grant.privileges.map(value => privileges.mysql[value]).join(',')} ON \`${name(db.database)}\`.* TO ${quoted(username)}@'%';`, context, false);
      } else {
        const ownerRole = databaseOwnerRole(db);
        await this.admin(engine, `REVOKE "${ownerRole}" FROM "${username}"; REVOKE ALL ON DATABASE "${db.database}" FROM "${username}";`, context, false);
        await postgresSQL.call(this, db, `REASSIGN OWNED BY "${username}" TO "${ownerRole}"; REVOKE ALL ON SCHEMA public FROM "${username}"; REVOKE ALL ON ALL TABLES IN SCHEMA public FROM "${username}"; REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM "${username}";`, context);
        const creators = ['postgres', ownerRole, ...users.filter(item => item.grants.some(item => item.databaseId === db.id && item.role === 'manager')).map(item => item.username)];
        // Creators may not exist until their iteration. Defaults are applied again below.
        for (const creator of ['postgres', ownerRole]) await postgresSQL.call(this, db, `ALTER DEFAULT PRIVILEGES FOR ROLE "${creator}" IN SCHEMA public REVOKE ALL ON TABLES FROM "${username}"; ALTER DEFAULT PRIVILEGES FOR ROLE "${creator}" IN SCHEMA public REVOKE ALL ON SEQUENCES FROM "${username}";`, context);
        if (grant) {
          await this.admin(engine, `GRANT CONNECT ON DATABASE "${db.database}" TO "${username}";${grant.role === 'manager' ? ` GRANT "${ownerRole}" TO "${username}";` : ''}`, context, false);
          const tables = grant.privileges.filter(value => ['select', 'insert', 'update', 'delete'].includes(value)).map(value => privileges.postgres[value]);
          const sql = `GRANT USAGE${grant.privileges.includes('create') ? ',CREATE' : ''} ON SCHEMA public TO "${username}";` + (tables.length ? ` GRANT ${tables.join(',')} ON ALL TABLES IN SCHEMA public TO "${username}";` : '') + (grant.privileges.includes('sequences') ? ` GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO "${username}";` : '');
          await postgresSQL.call(this, db, sql, context);
        }
      }
    }
  }
  if (engine === 'postgres') for (const db of databases) {
    const creators = ['postgres', databaseOwnerRole(db), ...users.filter(user => user.grants.some(grant => grant.databaseId === db.id && grant.role === 'manager')).map(user => user.username)];
    for (const creator of creators) for (const user of users) {
      const grant = user.grants.find(grant => grant.databaseId === db.id), tables = grant?.privileges.filter(value => ['select', 'insert', 'update', 'delete'].includes(value)).map(value => privileges.postgres[value]) || [];
      let sql = `ALTER DEFAULT PRIVILEGES FOR ROLE "${creator}" IN SCHEMA public REVOKE ALL ON TABLES FROM "${user.username}"; ALTER DEFAULT PRIVILEGES FOR ROLE "${creator}" IN SCHEMA public REVOKE ALL ON SEQUENCES FROM "${user.username}";`;
      if (tables.length) sql += ` ALTER DEFAULT PRIVILEGES FOR ROLE "${creator}" IN SCHEMA public GRANT ${tables.join(',')} ON TABLES TO "${user.username}";`;
      if (grant?.privileges.includes('sequences')) sql += ` ALTER DEFAULT PRIVILEGES FOR ROLE "${creator}" IN SCHEMA public GRANT USAGE,SELECT ON SEQUENCES TO "${user.username}";`;
      await postgresSQL.call(this, db, sql, context);
    }
  }
  for (const user of users.filter(user => user.needsDisconnect)) {
    if (engine === 'postgres') await this.admin(engine, `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE usename=${quoted(user.username)} AND pid<>pg_backend_pid();`, context, false);
    else { const ids = await this.admin(engine, `SELECT ID FROM information_schema.PROCESSLIST WHERE USER=${quoted(user.username)};`, context, false); for (const id of ids.split(/\s+/).filter(id => /^\d+$/.test(id))) { try { await this.admin(engine, 'KILL ' + id + ';', context, false); } catch {} } }
  }
  for (const user of users) { const current = store.get('databaseUser', user.id); if (!current) continue; const unchanged = current.passwordRef === user.passwordRef && JSON.stringify(current.grants) === JSON.stringify(user.grants); store.put('databaseUser', { ...current, state: unchanged ? 'ready' : 'pending', needsDisconnect: unchanged ? false : current.needsDisconnect, appliedGrants: user.grants, appliedAt: new Date().toISOString() }); }
  return { users: users.length, engine, applied: true };
}
export async function databaseNetwork(context) {
  const engine = context.job.input.engine, mode = context.job.input.mode; await this.service(engine, context);
  const saved = context.store.get('engine', engine), container = 'drevanta-' + engine;
  if ((saved.remote?.mode || 'private') === mode) return { mode, tunnelPort: saved.tunnelPort || null };
  const inspected = JSON.parse(await this.docker(['inspect', container], context, { log: () => {} }))[0];
  ensure(inspected.Config.Labels?.['drevanta.database'] === engine, 'This database container is not owned by Drevanta.');
  const previous = container + '-network-' + context.job.id.slice(-12); let moved = false;
  try {
    await this.docker(['update', '--restart=no', container], context); await this.docker(['stop', container], context); await this.docker(['rename', container, previous], context); moved = true;
    context.store.put('engine', { ...saved, remote: { mode, allowedSources: [] } });
    await this.service(engine, { ...context, databaseImage: inspected.Config.Image });
    let tunnelPort = null;
    if (mode === 'ssh') { const mapping = await this.docker(['port', container, (engine === 'mysql' ? '3306' : '5432') + '/tcp'], context, { log: () => {} }); const match = /^127\.0\.0\.1:(\d+)$/m.exec(mapping); ensure(match, 'The SSH endpoint did not bind to loopback.'); tunnelPort = Number(match[1]); }
    context.store.put('engine', { ...context.store.get('engine', engine), remote: { mode, allowedSources: [] }, tunnelPort });
    await this.docker(['rm', previous], context); return { mode, tunnelPort };
  } catch (error) {
    if (moved) { try { await this.docker(['rm', '--force', container], { ...context, signal: undefined }); } catch {} await this.docker(['rename', previous, container], { ...context, signal: undefined }); await this.docker(['update', '--restart=unless-stopped', container], { ...context, signal: undefined }); await this.docker(['start', container], { ...context, signal: undefined }); }
    context.store.put('engine', saved); throw error;
  }
}
export async function databaseTool(context) {
  const engine = context.job.input.engine; await this.service(engine, context); const { store } = context, container = 'drevanta-' + (engine === 'mysql' ? 'phpmyadmin' : 'pgadmin'), existing = store.get('databaseTool', engine);
  let found = false;
  try { const label = await this.docker(['inspect', '--format', '{{index .Config.Labels "drevanta.tool"}}', container], context, { log: () => {} }); ensure(label === engine, 'An unmanaged container uses the admin tool name.'); found = true; } catch (error) { if (error.code !== 'host_operation_failed') throw error; }
  const rootURL = context.options.publicURL; ensure(rootURL?.startsWith('https://') || /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(rootURL || ''), 'Configure the console HTTPS address before opening database tools.', 409);
  let secretRef = existing?.secretRef, email = store.get('owner', 'owner')?.email || 'admin@example.com';
  if (found && engine === 'mysql') {
    const environment = await this.docker(['inspect', '--format', '{{json .Config.Env}}', container], context, { log: () => {} }).catch(() => '[]');
    const mounts = await this.docker(['inspect', '--format', '{{json .Mounts}}', container], context, { log: () => {} }).catch(() => '[]');
    if (environment.includes('PMA_USER=') || !mounts.includes('config.user.inc.php')) { await this.docker(['rm', '--force', container], context); found = false; }
  }
  if (found && engine === 'mysql') await writePhpMyAdminConfig(store); // the existing container bind-mounts this file, so content and permission fixes apply live
  if (!found) {
    // Cookie auth only: phpMyAdmin must always show its own login form. Ambient
    // root credentials (PMA_USER/PMA_PASSWORD) switch the image to config auth,
    // auto-login as root and defeat the per-session tool login.
    const environment = engine === 'mysql'
      ? ['--env', 'PMA_HOST=drevanta-mysql', '--env', 'PMA_ARBITRARY=0', '--env', 'PMA_ABSOLUTE_URI=' + rootURL + '/tools/mysql/']
      : [];
    const mounts = [];
    if (engine === 'mysql') {
      const file = await writePhpMyAdminConfig(store);
      mounts.push('--mount', `type=bind,src=${file},dst=/etc/phpmyadmin/config.user.inc.php,readonly`);
    }
    if (engine === 'postgres') {
      secretRef ||= store.secret(randomBytes(32).toString('base64url')); const directory = join(store.directory, 'tool-secrets', engine); await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(join(directory, 'password.next'), store.reveal(secretRef), { mode: 0o600 }); await chmod(join(directory, 'password.next'), 0o444); await rename(join(directory, 'password.next'), join(directory, 'password'));
      const namespace = this.options.volumeNamespace ? this.options.volumeNamespace + '-' : '';
      mounts.push('--mount', `type=bind,src=${directory}/password,dst=/run/drevanta-password,readonly`, '--mount', `type=volume,src=drevanta-${namespace}pgadmin-data,dst=/var/lib/pgadmin`);
      environment.push('--env', 'PGADMIN_DEFAULT_EMAIL=' + email, '--env', 'PGADMIN_DEFAULT_PASSWORD_FILE=/run/drevanta-password', '--env', 'PGADMIN_DISABLE_POSTFIX=1', '--env', 'SCRIPT_NAME=/tools/postgres', '--env', 'PGADMIN_CONFIG_ENHANCED_COOKIE_PROTECTION=True');
    }
    await this.docker(['run', '--detach', '--name', container, '--label', 'drevanta.managed=true', '--label', 'drevanta.tool=' + engine, '--network', 'drevanta-private', '--publish', '127.0.0.1::80', '--restart', 'unless-stopped', '--memory', engine === 'mysql' ? '256m' : '512m', ...environment, ...mounts, engine === 'mysql' ? this.options.phpMyAdminImage || 'phpmyadmin:5.2.3' : this.options.pgAdminImage || 'dpage/pgadmin4:9.19'], context, { timeout: 5 * 60_000 });
  } else await this.docker(['start', container], context);
  const mapping = await this.docker(['port', container, '80/tcp'], context, { log: () => {} }), match = /^127\.0\.0\.1:(\d+)$/m.exec(mapping); ensure(match, 'The database tool did not bind to loopback.');
  const port = Number(match[1]); let ready = false;
  const prefix = '/tools/' + engine, healthPath = engine === 'postgres' ? prefix + '/' : '/';
  for (let attempt = 0; attempt < 100; attempt++) { context.signal?.throwIfAborted(); try { const response = await fetch(`http://127.0.0.1:${port}${healthPath}`, { headers: { Host: new URL(rootURL).host, 'X-Script-Name': prefix, 'X-Scheme': new URL(rootURL).protocol.slice(0, -1) }, redirect: 'manual', signal: AbortSignal.timeout(1500) }); await response.body?.cancel(); if (response.status >= 200 && response.status < 400) { ready = true; break; } } catch {} await sleep(); }
  ensure(ready, 'The database administration tool did not pass its HTTP readiness check.', 502);
  store.put('databaseTool', { id: engine, state: 'ready', container, port, url: '/tools/' + engine + '/', ...(secretRef ? { secretRef, email } : {}), checkedAt: new Date().toISOString() });
  return { engine, url: '/tools/' + engine + '/', ready: true };
}
export async function databaseDelete(context) {
  const db = context.database; ensure(db && !db.external, 'Only managed databases are removed on the host.', 409);
  const { store } = context, engine = db.engine;
  if (engine === 'postgres' && db.pitrOf && db.host === 'drevanta-postgres-pitr') {
    // A recovered PostgreSQL copy lives in its own container and volume, not in the shared engine.
    const prefix = this.options?.volumeNamespace ? this.options.volumeNamespace + '-' : '', pitrVolume = `drevanta-${prefix}postgres-pitr`;
    const remaining = store.list('database').filter(item => item.id !== db.id && item.pitrOf && item.host === 'drevanta-postgres-pitr');
    if (!remaining.length) {
      try { await this.docker(['rm', '--force', 'drevanta-postgres-pitr'], context, { log: () => {} }); } catch (error) { context.log?.(`The recovery container could not be removed: ${error.message}`); }
      try { await this.docker(['volume', 'rm', '--force', pitrVolume], context, { log: () => {} }); } catch (error) { context.log?.(`The recovery volume could not be removed: ${error.message}`); }
    }
    return { removed: db.database, engine };
  }
  await this.service(engine, context);
  const users = store.list('databaseUser').filter(user => user.engine === engine && (user.grants || []).some(grant => grant.databaseId === db.id));
  if (engine === 'mysql') {
    // Privileges disappear with the database; the explicit revoke only tightens
    // the window while connections may still exist. MySQL has no REVOKE IF
    // EXISTS — a user without that grant errors — so revocation is best effort.
    for (const user of users) { try { await this.admin(engine, `REVOKE ALL PRIVILEGES, GRANT OPTION ON \`${name(db.database)}\`.* FROM ${quoted(name(user.username))}@'%';`, context, false); } catch (error) { context.log?.(`Revoking ${name(user.username)}'s privileges returned: ${error.message}`); } }
    if (db.userId) await this.admin(engine, `DROP USER IF EXISTS ${quoted(name(db.username))}@'%';`, context, false);
    await this.admin(engine, `DROP DATABASE IF EXISTS \`${name(db.database)}\`;`, context, false);
  } else {
    const role = databaseOwnerRole(db);
    for (const user of users) { try { await this.admin(engine, `REVOKE "${role}" FROM "${name(user.username)}";`, context, false); } catch (error) { context.log?.(`Revoking "${role}" from "${name(user.username)}" returned: ${error.message}`); } }
    await this.admin(engine, `DROP DATABASE IF EXISTS "${name(db.database)}" WITH (FORCE);`, context, false);
    try { await this.admin(engine, `DROP ROLE IF EXISTS "${role}";`, context, false); } catch (error) { if (db.userId || users.length) context.log?.(`The owning role "${role}" could not be dropped automatically: ${error.message}`); }
    if (db.userId) try { await this.admin(engine, `DROP ROLE IF EXISTS "${name(db.username)}";`, context, false); } catch (error) { context.log?.(`The database user "${name(db.username)}" could not be dropped automatically: ${error.message}`); }
  }
  return { removed: db.database, engine };
}
/* Point-in-time recovery for managed databases: restore the latest full backup
 * taken at or before the target time, then replay the write-ahead log up to the
 * target into an untouched copy. MySQL replays binary logs inside the engine;
 * PostgreSQL boots a temporary recovery cluster from a physical base backup and
 * lets the engine apply its archived WAL to the recovery target. The original
 * database is never touched. */
export async function pitrRestore(context) {
  const db = context.database;
  ensure(db && !db.external && (db.engine === 'mysql' || db.engine === 'postgres'), 'Point-in-time recovery restores managed MySQL or PostgreSQL databases.', 409);
  return db.engine === 'mysql' ? mysqlPitr.call(this, context) : postgresPitr.call(this, context);
}

/* PostgreSQL point-in-time recovery: a fresh volume is seeded from the latest
 * checksummed base backup, a recovery.signal plus restore_command replays the
 * archived WAL up to the target, and the cluster is promoted into its own
 * short-lived container on the private network for comparison. */
async function postgresPitr(context) {
  const db = context.database, { store, job, log } = context;
  await this.service('postgres', context);
  const target = Date.parse(job.input.targetTime);
  ensure(Number.isFinite(target) && target > 0 && target < Date.now(), 'Choose a UTC timestamp in the past.', 400);
  const backups = store.list('operation').filter(item => item.type === 'database.backup' && item.resourceId === db.id && item.state === 'succeeded' && item.result?.baseSha256 && Date.parse(item.finishedAt || item.startedAt) <= target).sort((a, b) => (a.finishedAt || '').localeCompare(b.finishedAt || ''));
  ensure(backups.length, 'No completed backup with point-in-time base data exists at or before the target time. Create a backup, then restore to a point after it.', 409);
  const base = backups.at(-1), baseFile = join(store.directory, 'backups', base.result.baseBackup);
  const hash = createHash('sha256'); for await (const chunk of createReadStream(baseFile)) hash.update(chunk);
  ensure(hash.digest('hex') === base.result.baseSha256, 'The recovery base backup is unavailable or changed.', 409);
  const stamp = new Date(target).toISOString().replace(/[-:T]/g, '').slice(0, 12), targetName = name(db.database.slice(0, 40) + '_pitr' + stamp);
  ensure(!store.list('database').some(item => !item.external && item.engine === 'postgres' && item.database === targetName), 'A recovered copy with this name already exists. Remove it, then retry.', 409);
  const prefix = this.options?.volumeNamespace ? this.options.volumeNamespace + '-' : '';
  const walVolume = `drevanta-${prefix}postgres-wal`, pitrVolume = `drevanta-${prefix}postgres-pitr`, container = 'drevanta-postgres-pitr', backupsDirectory = join(store.directory, 'backups');
  let image = 'postgres:17-alpine';
  try { image = (await this.docker(['inspect', '--format', '{{.Config.Image}}', 'drevanta-postgres'], context, { log: () => {} })).trim() || image; } catch { /* The default image still matches a fresh engine. */ }
  try { await this.admin('postgres', 'SELECT pg_switch_wal();', context, false); } catch { /* The archive already holds every completed segment. */ }
  const scriptPath = join(backupsDirectory, job.id + '-recovery.sh');
  // PostgreSQL wants its own timestamp spelling (2026-12-07 17:52:00+00), not the ISO Z suffix.
  const recoveryTarget = new Date(target).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, '+00');
  await writeFile(scriptPath, [
    '#!/bin/sh',
    'gunzip -c /src/' + base.result.baseBackup + ' | tar -xf - -C /target',
    'chmod 700 /target',
    'touch /target/recovery.signal',
    // A quoted heredoc keeps the %f/%p placeholders literal; printf would eat them as format specifiers.
    "printf '\\n' >> /target/postgresql.auto.conf",
    'cat >> /target/postgresql.auto.conf <<\'DREVANTA_RECOVERY\'',
    "restore_command = 'cp /drevanta-wal/%f %p'",
    `recovery_target_time = '${recoveryTarget}'`,
    "recovery_target_action = 'promote'",
    "recovery_target_timeline = 'latest'",
    'DREVANTA_RECOVERY',
    'chown -R 70:70 /target',
    '',
  ].join('\n'), { mode: 0o644 });
  try {
    await this.docker(['volume', 'rm', '--force', pitrVolume], context, { log: () => {} });
    await this.docker(['run', '--rm', '--entrypoint', 'sh', '--mount', `type=bind,src=${backupsDirectory},dst=/src,readonly`, '--mount', `type=volume,src=${pitrVolume},dst=/target`, image, '/src/' + job.id + '-recovery.sh'], context, { timeout: 15 * 60_000 });
    log('The base backup was restored into a fresh recovery cluster.');
    await this.docker(['run', '--detach', '--name', container, '--label', 'drevanta.database=pitr', '--label', 'drevanta.managed=true', '--network', 'drevanta-private', '--mount', `type=volume,src=${pitrVolume},dst=/var/lib/postgresql/data`, '--mount', `type=volume,src=${walVolume},dst=/drevanta-wal,readonly`, '--restart', 'no', image], context, {});
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      try {
        await this.docker(['exec', '--user', 'postgres', container, 'pg_isready', '--host=127.0.0.1', '--username=postgres', '--dbname=postgres'], context, { log: () => {} });
        await this.docker(['exec', '-i', '--user', 'postgres', container, 'psql', '--no-psqlrc', '--username=postgres', '--dbname=postgres', '--tuples-only', '--no-align', '--set=ON_ERROR_STOP=1', '--command', 'SELECT 1;'], context, { log: () => {} });
        ready = true; break;
      } catch { await sleep(); }
    }
    ensure(ready, 'The recovered PostgreSQL copy did not finish replaying to the target time in time.', 502);
    log('Archived WAL was replayed up to the target time and the copy was promoted.');
    await this.docker(['exec', '-i', '--user', 'postgres', container, 'psql', '--no-psqlrc', '--username=postgres', '--dbname=postgres', '--set=ON_ERROR_STOP=1', '--command', `ALTER DATABASE "${name(db.database)}" RENAME TO "${targetName}"`], context, { log: () => {} });
    const restored = store.create('database', { projectId: db.projectId, engine: 'postgres', database: targetName, username: db.username, passwordRef: db.passwordRef, userId: db.userId, state: 'ready', host: container, port: 5432, pitrOf: db.id, pitrTargetAt: new Date(target).toISOString(), restoredFromBackupId: base.id });
    const user = store.get('databaseUser', db.userId);
    if (user) { const grant = { databaseId: restored.id, ...permission('postgres', 'manager') }; store.put('databaseUser', { ...user, grants: [...user.grants, grant], appliedGrants: [...(user.appliedGrants || []), grant] }); }
    log('The recovered copy runs as its own container. Compare its data with pgAdmin or a connection string, then keep or discard it.');
    return { databaseId: restored.id, database: targetName, backupId: base.id, walReplayed: true, targetTime: new Date(target).toISOString(), host: container, port: 5432 };
  } catch (error) {
    try { await this.docker(['rm', '--force', container], { ...context, signal: undefined }, { log: () => {} }); } catch { /* Cleanup is best effort. */ }
    try { await this.docker(['volume', 'rm', '--force', pitrVolume], { ...context, signal: undefined }, { log: () => {} }); } catch { /* Cleanup is best effort. */ }
    throw error;
  } finally { await chmod(scriptPath, 0o600).catch(() => {}); }
}

async function mysqlPitr(context) {
  const db = context.database, { store, job, log } = context;
  await this.service('mysql', context);
  const target = Date.parse(job.input.targetTime);
  ensure(Number.isFinite(target) && target > 0 && target < Date.now(), 'Choose a UTC timestamp in the past.', 400);
  const backups = store.list('operation').filter(item => item.type === 'database.backup' && item.resourceId === db.id && item.state === 'succeeded' && Date.parse(item.finishedAt || item.startedAt) <= target).sort((a, b) => (a.finishedAt || '').localeCompare(b.finishedAt || ''));
  ensure(backups.length, 'No completed backup exists at or before the target time. Create a backup, then restore to a point after it.', 409);
  const base = backups.at(-1), backupFile = join(store.directory, 'backups', base.id + '.sql');
  const hash = createHash('sha256'); for await (const chunk of createReadStream(backupFile)) hash.update(chunk);
  ensure(hash.digest('hex') === base.result?.sha256, 'The recovery backup is unavailable or changed.', 409);
  const stamp = new Date(target).toISOString().replace(/[-:T]/g, '').slice(0, 12), targetName = name(db.database.slice(0, 40) + '_pitr' + stamp);
  ensure(!store.list('database').some(item => !item.external && item.engine === 'mysql' && item.database === targetName), 'A recovered copy with this name already exists. Remove it, then retry.', 409);
  await this.admin('mysql', `CREATE DATABASE IF NOT EXISTS \`${targetName}\` CHARACTER SET utf8mb4;`, context, false);
  const dump = await readFile(backupFile, 'utf8');
  try {
    await this.docker(['exec', '-i', 'drevanta-mysql', 'mysql', '--defaults-extra-file=/run/drevanta/root.cnf', targetName], context, { input: dump, log: () => {}, timeout: 15 * 60_000 });
    log('The full backup was restored into the recovered copy.');
    let replayed = false;
    const coordinates = /CHANGE (?:MASTER|REPLICATION SOURCE) TO (?:MASTER_LOG_FILE|SOURCE_BINLOG|SOURCE_LOG_FILE)='([^']+)', (?:MASTER_LOG_POS|SOURCE_BINLOG_POS|SOURCE_LOG_POS)=(\d+)/.exec(dump.slice(0, 8000));
    if (coordinates) {
      const listing = await this.admin('mysql', 'SHOW BINARY LOGS;', context, false);
      const files = listing.split('\n').map(line => line.split('\t')[0]).filter(Boolean).filter(file => file >= coordinates[1]);
      if (files.length) {
        const stop = new Date(target).toISOString().replace('T', ' ').slice(0, 19);
        const command = `mysqlbinlog --defaults-extra-file=/run/drevanta/root.cnf --start-position=${coordinates[2]} --stop-datetime='${stop}' --rewrite-db='${db.database}->${targetName}' --skip-gtids ${files.join(' ')} | mysql --defaults-extra-file=/run/drevanta/root.cnf ${targetName}`;
        await this.docker(['exec', '-i', 'drevanta-mysql', 'sh', '-c', command], context, { log: () => {}, timeout: 15 * 60_000 });
        replayed = true;
        log(`Binary log events were replayed from ${coordinates[1]} at position ${coordinates[2]} up to ${stop} into the recovered copy.`);
      }
    }
    if (!replayed) log('The backup carried no replication coordinates, so recovery stops at the backup moment. Verify the copy before switching data.');
    const restored = store.create('database', { projectId: db.projectId, engine: 'mysql', database: targetName, username: db.username, passwordRef: db.passwordRef, userId: db.userId, state: 'pending', pitrOf: db.id, pitrTargetAt: new Date(target).toISOString(), restoredFromBackupId: base.id });
    const user = store.get('databaseUser', db.userId);
    if (user) store.put('databaseUser', { ...user, grants: [...user.grants, { databaseId: restored.id, ...permission('mysql', 'manager') }], state: 'pending' });
    await databaseUsers.call(this, { ...context, engine: 'mysql' });
    store.put('database', { ...store.get('database', restored.id), state: 'ready', host: 'drevanta-mysql', port: 3306, testedAt: new Date().toISOString() });
    log('The recovered copy is ready. Compare its data in the database tools, then keep or discard it.');
    return { databaseId: restored.id, database: targetName, backupId: base.id, binlogReplayed: replayed, targetTime: new Date(target).toISOString() };
  } catch (error) { try { await this.admin('mysql', `DROP DATABASE IF EXISTS \`${targetName}\`;`, { ...context, signal: undefined }, false); } catch { /* Cleanup is best effort. */ } throw error; }
}
