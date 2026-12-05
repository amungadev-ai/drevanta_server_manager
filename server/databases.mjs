import { randomBytes } from 'node:crypto';
import { ensure, owner, databaseName, label, digest } from './security.mjs';

export const privileges = Object.freeze({
  mysql: { select: 'SELECT', insert: 'INSERT', update: 'UPDATE', delete: 'DELETE', alter: 'ALTER', alter_routine: 'ALTER ROUTINE', create: 'CREATE', create_routine: 'CREATE ROUTINE', create_temp_table: 'CREATE TEMPORARY TABLES', create_view: 'CREATE VIEW', drop: 'DROP', event: 'EVENT', execute: 'EXECUTE', index: 'INDEX', lock_tables: 'LOCK TABLES', references: 'REFERENCES', show_view: 'SHOW VIEW', trigger: 'TRIGGER' },
  postgres: { select: 'SELECT', insert: 'INSERT', update: 'UPDATE', delete: 'DELETE', create: 'CREATE', sequences: 'USAGE' }
});
export function permission(engine, role = 'writer', selected = []) {
  ensure(privileges[engine] && ['reader', 'writer', 'manager', 'custom'].includes(role), 'Choose a valid database access level.');
  const values = role === 'reader' ? ['select'] : role === 'writer' ? ['select', 'insert', 'update', 'delete', ...(engine === 'postgres' ? ['sequences'] : [])] : role === 'manager' ? Object.keys(privileges[engine]) : [...new Set(selected)];
  ensure(values.length && values.every(value => privileges[engine][value]), 'Choose supported database privileges.');
  return { role, privileges: values };
}
export function username(value) { ensure(/^[a-z_][a-z0-9_]{0,31}$/.test(value || ''), 'Use up to 32 lowercase letters, numbers or underscores for the database username.'); return value; }
function password(value) { ensure(typeof value === 'string' && value.length >= 14 && value.length <= 200 && !/[\r\n\0]/.test(value), 'Use a database password of 14–200 characters without line breaks.'); return value; }
export function safeUser(user) { const { passwordRef, ...safe } = user; return safe; }
export function migrateDatabaseUsers(plane) {
  for (const db of plane.store.list('database').filter(db => !db.external)) {
    if (db.userId && plane.store.get('databaseUser', db.userId)) continue;
    let user = plane.store.list('databaseUser').find(user => user.engine === db.engine && user.username === db.username);
    if (!user) user = plane.store.create('databaseUser', { projectId: db.projectId, engine: db.engine, username: db.username, passwordRef: db.passwordRef, state: db.state === 'ready' ? 'ready' : 'pending', grants: [], appliedGrants: [] });
    const grants = [...user.grants.filter(grant => grant.databaseId !== db.id), { databaseId: db.id, ...permission(db.engine) }];
    plane.store.put('databaseUser', { ...user, grants, appliedGrants: db.state === 'ready' ? grants : user.appliedGrants });
    plane.store.put('database', { ...db, userId: user.id });
  }
}
export function initialUser(plane, actor, input) {
  migrateDatabaseUsers(plane);
  if (input.userId) { const user = plane.resource(actor, 'databaseUser', input.userId, 'databases:write'); ensure(user.engine === input.engine && user.projectId === input.projectId, 'Choose a user in this project and database engine.'); return user; }
  const name = username(input.username || 'u_' + randomBytes(10).toString('hex'));
  ensure(!plane.store.list('databaseUser').some(user => user.engine === input.engine && user.username === name), 'That database username already exists.', 409);
  return plane.store.create('databaseUser', { projectId: input.projectId, engine: input.engine, username: name, passwordRef: plane.store.secret(password(input.password || randomBytes(32).toString('base64url'))), grants: [], appliedGrants: [], state: 'pending' });
}
export function assignInitial(plane, db, user, input) { plane.store.put('databaseUser', { ...user, grants: [...user.grants, { databaseId: db.id, ...permission(db.engine, input.role, input.privileges) }], state: 'pending' }); }
export function databaseOwnerRole(db) { return 'd_owner_' + digest(db.id).slice(0, 16); }
export function connection(plane, actor, db, input = {}) {
  owner(actor); migrateDatabaseUsers(plane);
  const user = plane.store.get('databaseUser', input.userId || db.userId); ensure(user && user.state === 'ready' && user.grants.some(grant => grant.databaseId === db.id), 'Choose a ready database user with access to this database.', 409);
  const engine = plane.store.get('engine', db.engine), method = input.method || 'internal'; ensure(['internal', 'ssh'].includes(method), 'Use the private network or an SSH tunnel. Direct database access is not enabled.', 409, 'direct_access_unavailable');
  if (method === 'ssh') ensure(engine?.remote?.mode === 'ssh' && engine.tunnelPort, 'Enable SSH tunnel access for this database engine first.', 409);
  const host = method === 'ssh' ? '127.0.0.1' : db.host || 'drevanta-' + db.engine, port = method === 'ssh' ? db.engine === 'mysql' ? 13306 : 15432 : db.port || (db.engine === 'mysql' ? 3306 : 5432);
  const secret = plane.store.reveal(user.passwordRef), protocol = db.engine === 'mysql' ? 'mysql' : 'postgresql';
  plane.store.audit(actor, 'database.connection.read', db.id);
  return { host, port, database: db.database, username: user.username, url: `${protocol}://${encodeURIComponent(user.username)}:${encodeURIComponent(secret)}@${host}:${port}/${db.database}`, ...(method === 'ssh' ? { ssh: `ssh -N -L ${port}:127.0.0.1:${engine.tunnelPort} drevanta-ssh@${plane.options.serverIP}` } : {}) };
}
export async function databaseOperations(plane, actor, method, parts, input, context) {
  const [collection, id, action] = parts, result = (body, status = 200) => ({ body, status });
  if (!['database-users', 'database-services', 'database-tools'].includes(collection) && !(collection === 'databases' && ['connection', 'binding'].includes(action))) return null;
  migrateDatabaseUsers(plane);
  if (!['GET', 'HEAD'].includes(method)) ensure(context.idempotencyKey && /^[\w.:/-]{8,160}$/.test(context.idempotencyKey), 'Provide a unique Idempotency-Key header.', 428, 'idempotency_required');
  if (collection === 'databases') {
    const db = plane.resource(actor, 'database', id, 'databases:write');
    if (action === 'connection' && method === 'POST') return result(connection(plane, actor, db, input));
    if (action === 'binding' && method === 'POST') {
      const user = plane.resource(actor, 'databaseUser', input.userId || db.userId, 'databases:write'), app = plane.resource(actor, 'application', input.appId, 'apps:write');
      ensure(user.state === 'ready' && app.projectId === db.projectId && user.projectId === db.projectId && user.grants.some(grant => grant.databaseId === db.id), 'Choose an application and permitted database user in the same project.', 409);
      const variable = input.variable || 'DATABASE_URL'; ensure(/^[_A-Za-z][_A-Za-z0-9]{0,99}$/.test(variable), 'Choose a valid environment variable name.');
      const bindings = [...app.bindings.filter(binding => binding.variable !== variable), { kind: 'database', resourceId: db.id, userId: user.id, variable }];
      plane.store.put('application', { ...app, bindings, configRevision: app.configRevision + 1 }); plane.store.audit(actor, 'database.application.bind', app.id); return result({ bound: true, redeployRequired: true });
    }
  }
  if (collection === 'database-users') {
    if (!id && method === 'GET') return result(plane.visible(actor, 'databaseUser', 'databases:read').map(safeUser));
    owner(actor);
    if (!id && method === 'POST') {
      plane.resource(actor, 'project', input.projectId, 'databases:write'); ensure(privileges[input.engine], 'Choose MySQL or PostgreSQL.');
      if (input.databaseId) { const db = plane.resource(actor, 'database', input.databaseId, 'databases:write'); ensure(db.projectId === input.projectId && db.engine === input.engine, 'Choose a database in this project and engine.'); permission(db.engine, input.role, input.privileges); }
      const user = initialUser(plane, actor, input); if (input.databaseId) assignInitial(plane, plane.store.get('database', input.databaseId), user, input);
      return result({ user: safeUser(plane.store.get('databaseUser', user.id)), operation: plane.enqueue(actor, 'database.users', user, { engine: user.engine }, context.idempotencyKey, 'databases:write') }, 202);
    }
    const user = plane.resource(actor, 'databaseUser', id, 'databases:write');
    if (action === 'password' && method === 'PUT') {
      const passwordRef = plane.store.secret(password(input.password)); plane.store.put('databaseUser', { ...user, passwordRef, state: 'pending', needsDisconnect: true });
      for (const db of plane.store.list('database').filter(db => db.userId === user.id)) plane.store.put('database', { ...db, passwordRef });
      for (const app of plane.store.list('application').filter(app => app.bindings.some(binding => binding.userId === user.id || !binding.userId && plane.store.get('database', binding.resourceId)?.userId === user.id))) plane.store.put('application', { ...app, configRevision: app.configRevision + 1 });
    } else if (action === 'grants' && method === 'PUT') {
      ensure(Array.isArray(input.grants) && input.grants.length <= 100, 'Send database grants.'); const seen = new Set();
      const grants = input.grants.map(grant => { const db = plane.resource(actor, 'database', grant.databaseId, 'databases:write'); ensure(!db.external && db.projectId === user.projectId && db.engine === user.engine && !seen.has(db.id), 'Each grant must name a different managed database in this project and engine.'); seen.add(db.id); return { databaseId: db.id, ...permission(user.engine, grant.role, grant.privileges) }; });
      plane.store.put('databaseUser', { ...user, grants, state: 'pending', needsDisconnect: user.grants.some(old => { const next = grants.find(grant => grant.databaseId === old.databaseId); return !next || old.role === 'manager' && next.role !== 'manager' || old.privileges.some(value => !next.privileges.includes(value)); }) });
    } else return null;
    plane.store.audit(actor, 'database.user.' + action, user.id);
    return result(plane.enqueue(actor, 'database.users', user, { engine: user.engine }, context.idempotencyKey, 'databases:write'), 202);
  }
  if (collection === 'database-services') {
    owner(actor);
    if (!id && method === 'GET') return result(['mysql', 'postgres'].map(engine => { const saved = plane.store.get('engine', engine); return { id: engine, state: saved?.state || (saved?.container ? 'ready' : 'not_installed'), remote: saved?.remote || { mode: 'private', allowedSources: [] }, tunnelPort: saved?.tunnelPort || null }; }));
    ensure(privileges[id], 'Choose MySQL or PostgreSQL.');
    if (method === 'PUT') { ensure(['private', 'ssh'].includes(input.mode), 'Direct access requires a separate verified TLS and firewall adapter; it is not enabled. Use an SSH tunnel.', 409, 'direct_access_unavailable'); return result(plane.enqueue(actor, 'database.network', { id, projectId: null }, { engine: id, mode: input.mode }, context.idempotencyKey, 'databases:write'), 202); }
  }
  if (collection === 'database-tools') {
    owner(actor);
    if (!id && method === 'GET') return result(plane.store.list('databaseTool').map(({ secretRef, ...safe }) => safe));
    ensure(privileges[id], 'Choose MySQL or PostgreSQL.');
    if (method === 'POST' && action === 'access') { const tool = plane.store.get('databaseTool', id); ensure(tool?.state === 'ready', 'Open the admin tool after its installation finishes.', 409); plane.store.audit(actor, 'database.tool.access', id); return result({ url: tool.url, ...(tool.secretRef ? { email: tool.email, password: plane.store.reveal(tool.secretRef) } : {}) }); }
    if (method === 'POST') return result(plane.enqueue(actor, 'database.tool', { id, projectId: null }, { engine: id }, context.idempotencyKey, 'databases:write'), 202);
  }
  return null;
}
