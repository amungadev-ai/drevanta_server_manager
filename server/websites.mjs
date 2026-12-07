/* Traditional websites: nginx vhosts with PHP-FPM containers, static roots and a
 * guided WordPress installer. Files live under <store>/websites/<name>, which the
 * control plane edits directly and nginx/PHP-FPM serve from the same host path. */
import { mkdir, readdir, readFile, writeFile, rm, lstat, chmod, stat, rename } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { ensure, owner, label, databaseName, Problem } from './security.mjs';
import { privileges, username as dbUsername } from './databases.mjs';

const PHP_VERSIONS = ['8.2', '8.3', '8.4'], TYPES = ['php', 'static', 'wordpress'];
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

function slug(value) { ensure(/^[a-z0-9][a-z0-9-]{1,39}$/.test(value || ''), 'Use 2–40 lowercase letters, numbers or dashes for the website name.'); return value; }
function relativeRoot(value) { ensure(value === undefined || value === null || value === '' || value === '.' || (/^[\w][\w.-]*(?:\/[\w][\w.-]*){0,3}$/.test(value) && !value.split('/').includes('..')), 'Enter a document root folder such as "public", or leave the site root.'); return value && value !== '.' ? value : '.'; }
export function websiteRoot(plane, site) { return join(plane.store.directory, 'websites', site.name); }
export function documentRootPath(plane, site) { const root = websiteRoot(plane, site); return site.documentRoot && site.documentRoot !== '.' ? join(root, site.documentRoot) : root; }

function safeWebsite(site, plane) {
  const wordpress = site.wordpress ? { ...site.wordpress, adminPasswordRef: undefined } : undefined;
  return { ...site, wordpress, rootPath: websiteRoot(plane, site) };
}

async function directoryBytes(root, depth = 0) {
  let total = 0; if (depth > 8) return 0;
  let entries = []; try { entries = await readdir(root, { withFileTypes: true }); } catch { return null; }
  for (const entry of entries) { if (entry.isSymbolicLink()) continue; const path = join(root, entry.name); if (entry.isDirectory()) total += await directoryBytes(path, depth + 1) || 0; else { try { total += (await stat(path)).size; } catch {} } }
  return total;
}

async function websitePath(plane, site, relativePath) {
  const root = websiteRoot(plane, site);
  await mkdir(root, { recursive: true, mode: 0o755 });
  const target = resolve(root, relativePath === '.' ? '.' : relativePath);
  ensure(target === root || target.startsWith(root + sep), 'Enter a path inside this website.');
  let current = root;
  for (const part of target.slice(root.length + 1).split(sep).filter(Boolean)) { current = join(current, part); const info = await lstat(current).catch(() => null); ensure(!info || !info.isSymbolicLink(), 'Symbolic links are not editable here.'); }
  return target;
}

async function ensureIndex(root) {
  const entries = await readdir(root).catch(() => []);
  if (entries.some(name => /\.html?$/.test(name) || name === 'index.php')) return;
  await writeFile(join(root, 'index.html'), '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Website ready</title></head><body style="font-family:system-ui;max-width:40rem;margin:4rem auto;padding:0 1rem"><h1>Your website is live</h1><p>This placeholder is served by nginx on your Drevanta server. Replace it with your own index.html or PHP files through the console file manager.</p></body></html>', { mode: 0o644 });
}

async function writeWordPressConfig(plane, site) {
  const config = join(documentRootPath(plane, site), 'wp-config.php');
  try { await lstat(config); return; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const db = plane.store.get('database', site.wordpress?.databaseId); ensure(db, 'The WordPress database record is missing.', 500);
  const salt = () => randomBytes(32).toString('hex');
  const keys = ['AUTH_KEY', 'SECURE_AUTH_KEY', 'LOGGED_IN_KEY', 'NONCE_KEY', 'AUTH_SALT', 'SECURE_AUTH_SALT', 'LOGGED_IN_SALT', 'NONCE_SALT'];
  const defines = keys.map(key => `define('${key}', '${salt()}');`).join('\n');
  await writeFile(config, `<?php
// Managed by Drevanta. Credentials are stored encrypted on the server.
define('DB_NAME', '${db.database}');
define('DB_USER', '${db.username}');
define('DB_PASSWORD', '${JSON.stringify(plane.store.reveal(db.passwordRef)).slice(1, -1).replaceAll("'", "\\'")}');
define('DB_HOST', 'drevanta-mysql');
define('DB_CHARSET', 'utf8mb4');
define('DB_COLLATE', '');
${defines}
$table_prefix = 'wp_';
define('WP_DEBUG', false);
define('FS_METHOD', 'direct');
define('DISALLOW_FILE_EDIT', true);
if (!defined('ABSPATH')) define('ABSPATH', __DIR__ . '/');
require_once ABSPATH . 'wp-settings.php';
`, { mode: 0o644 });
}

export async function runWebsiteOperation(plane, context) {
  const job = context.job, input = context.job.input || {}, site = plane.store.get('website', job.resourceId);
  ensure(site, 'The website record is no longer present.', 404);
  const driver = plane.driver, log = context.log, root = websiteRoot(plane, site);
  if (job.type === 'website.provision') {
    ensure(driver?.websiteProvision, 'The website host adapter is not enabled. Configure the host worker and agent before creating websites.', 503, 'host_not_configured');
    await chmod(plane.store.directory, 0o711).catch(() => {});
    await mkdir(root, { recursive: true, mode: 0o755 }); await chmod(root, 0o755);
    if (site.type === 'static') await ensureIndex(documentRootPath(plane, site));
    if (site.type === 'wordpress') { await driver.websitePrepare?.({ ...context, website: site }); await writeWordPressConfig(plane, site); }
    const observed = await driver.websiteProvision({ ...context, website: site });
    if (site.type === 'wordpress') {
      const db = plane.store.get('database', site.wordpress?.databaseId);
      if (db && db.state !== 'ready') { const seen = await driver.database({ ...context, database: db }); plane.store.put('database', { ...plane.store.get('database', db.id), ...seen, state: 'ready' }); }
    }
    let url = null;
    if (site.hostname) { ensure(driver?.websitePublish, 'The website publishing adapter is not enabled.', 503, 'host_not_configured'); const published = await driver.websitePublish({ ...context, website: site, phpPort: observed.phpPort || null }); url = published.url; }
    const current = plane.store.get('website', site.id);
    plane.store.put('website', { ...current, status: 'ready', container: observed.container || null, phpPort: observed.phpPort || null, routeHostname: site.hostname || null, ssl: !!url, url, lastError: null });
    log('The website is ' + (url ? 'serving at ' + url : 'ready on the server. Attach a hostname to publish public HTTPS.') + (site.type === 'wordpress' ? ' Finish with the WordPress setup step to create the administrator account.' : ''));
    return { websiteId: site.id, ...(url ? { url } : {}) };
  }
  if (job.type === 'website.remove') {
    ensure(driver?.websiteRemove, 'The website host adapter is not enabled.', 503, 'host_not_configured');
    await driver.websiteRemove({ ...context, website: site });
    await rm(root, { recursive: true, force: true });
    plane.store.remove('website', site.id);
    if (site.wordpress?.adminPasswordRef) plane.store.forget(site.wordpress.adminPasswordRef);
    log('The website, its virtual host and its PHP container were removed.' + (site.wordpress ? ' Its WordPress database was kept — delete it from Databases if it is no longer needed.' : ''));
    return { removed: true };
  }
  if (job.type === 'website.restart') {
    ensure(driver?.websiteLifecycle, 'The website host adapter is not enabled.', 503, 'host_not_configured');
    const observed = await driver.websiteLifecycle({ ...context, website: site });
    const current = plane.store.get('website', site.id); plane.store.put('website', { ...current, status: 'ready', lastError: null });
    return observed;
  }
  if (job.type === 'website.wordpress-setup') {
    ensure(site.type === 'wordpress', 'This website is not a WordPress installation.', 409);
    const wp = { ...site.wordpress };
    if (input?.adminPassword) { wp.adminPasswordRef = plane.store.secret(String(input.adminPassword)); }
    if (input?.siteTitle) wp.siteTitle = label(input.siteTitle, 120);
    const password = plane.store.reveal(wp.adminPasswordRef);
    await driver.websiteCommand({ ...context, website: site, args: ['core', 'install', '--url=' + (site.url || 'https://' + site.hostname), '--title=' + wp.siteTitle, '--admin_user=' + wp.adminUser, '--admin_password=' + password, '--admin_email=' + wp.adminEmail, '--skip-email'] });
    plane.store.put('website', { ...plane.store.get('website', site.id), wordpress: { ...wp, installed: true } });
    log('WordPress is installed. Sign in at ' + (site.url || 'https://' + site.hostname) + '/wp-admin with the administrator credentials you provided.');
    return { installed: true };
  }
  throw new Problem(400, 'Unsupported website operation.');
}

export async function websiteOperations(plane, actor, method, parts, input, context) {
  const [collection, id, action] = parts, result = (body, status = 200) => ({ body, status });
  if (collection !== 'websites') return null;
  owner(actor);
  if (!['GET', 'HEAD'].includes(method)) ensure(context.idempotencyKey && /^[\w.:/-]{8,160}$/.test(context.idempotencyKey), 'Provide a unique Idempotency-Key header.', 428, 'idempotency_required');
  if (!id && method === 'GET') {
    const sites = [];
    for (const site of plane.store.list('website')) sites.push({ ...safeWebsite(site, plane), bytes: await directoryBytes(websiteRoot(plane, site)) });
    return result(sites);
  }
  if (!id && method === 'POST') {
    const name = slug(input.name);
    ensure(!plane.store.list('website').some(site => site.name === name), 'That website name is already in use.', 409);
    ensure(TYPES.includes(input.type), 'Choose PHP, static or WordPress hosting.');
    let hostname = null;
    if (input.hostname) { ensure(HOSTNAME.test(input.hostname), 'Enter a valid hostname.'); ensure(!plane.store.list('website').some(site => site.hostname === input.hostname), 'That hostname already serves a website.', 409); hostname = input.hostname.toLowerCase(); }
    const site = plane.store.create('website', { name, type: input.type, phpVersion: input.type === 'static' ? null : (PHP_VERSIONS.includes(input.phpVersion) ? input.phpVersion : '8.3'), documentRoot: relativeRoot(input.documentRoot), hostname, routeHostname: null, status: 'pending', container: null, phpPort: null, ssl: false, url: null, lastError: null, createdAt: new Date().toISOString() });
    if (input.type === 'wordpress') {
      const wp = input.wordpress || {};
      ensure(typeof wp.siteTitle === 'string' && wp.siteTitle.trim().length >= 1, 'Enter the WordPress site title.');
      ensure(/^[a-zA-Z0-9_.-]{1,60}$/.test(wp.adminUser || ''), 'Enter a WordPress administrator username (letters, numbers, dots, dashes).');
      ensure(/^.+@.+\..+$/.test(wp.adminEmail || ''), 'Enter the WordPress administrator email address.');
      ensure(typeof wp.adminPassword === 'string' && wp.adminPassword.length >= 12 && wp.adminPassword.length <= 200 && !/[\r\n\0]/.test(wp.adminPassword), 'Use a WordPress administrator password of 12–200 characters.');
      const dbName = databaseName('wp_' + name.replaceAll('-', '_'));
      ensure(!plane.store.list('database').some(db => !db.external && db.engine === 'mysql' && db.database === dbName), 'That WordPress database name is already in use.', 409);
      const user = plane.store.create('databaseUser', { projectId: null, engine: 'mysql', username: dbUsername('wp_' + name.replaceAll('-', '_').slice(0, 20) + '_' + randomBytes(3).toString('hex')), passwordRef: plane.store.secret(randomBytes(32).toString('base64url')), grants: [{ databaseId: null, role: 'manager', privileges: Object.keys(privileges.mysql) }], state: 'pending', appliedGrants: [] });
      const database = plane.store.create('database', { projectId: null, engine: 'mysql', database: dbName, username: user.username, passwordRef: user.passwordRef, userId: user.id, external: false, state: 'pending', hasData: false });
      plane.store.put('databaseUser', { ...user, grants: [{ databaseId: database.id, role: 'manager', privileges: Object.keys(privileges.mysql) }] });
      plane.store.put('website', { ...site, wordpress: { siteTitle: label(wp.siteTitle.trim(), 120), adminUser: wp.adminUser, adminEmail: wp.adminEmail, adminPasswordRef: plane.store.secret(wp.adminPassword), databaseId: database.id, installed: false } });
    }
    plane.store.audit(actor, 'website.create', site.id);
    return result({ website: safeWebsite(plane.store.get('website', site.id), plane), operation: plane.enqueue(actor, 'website.provision', { id: site.id, projectId: null }, {}, context.idempotencyKey, 'apps:write') }, 202);
  }
  const site = plane.store.list('website').find(item => item.id === id || item.name === id);
  ensure(site, 'Website not found.', 404);
  if (!action && method === 'GET') return result(safeWebsite(site, plane));
  if (action === 'files') {
    const path = await websitePath(plane, site, input.path || context.query?.get('path') || '.');
    if (method === 'GET') {
      const info = await lstat(path);
      if (info.isDirectory()) { const entries = []; for (const entry of await readdir(path, { withFileTypes: true })) if (!entry.isSymbolicLink() && entry.name !== '.env' && !entry.name.startsWith('.env.')) { const metadata = await lstat(join(path, entry.name)); entries.push({ name: entry.name, kind: entry.isDirectory() ? 'directory' : 'file', bytes: metadata.size, modifiedAt: metadata.mtime.toISOString() }); } return result({ path: input.path || context.query?.get('path') || '.', entries }); }
      ensure(info.isFile() && info.size <= 1024 * 1024, 'Only text files up to 1 MiB can be edited here.'); const bytes = await readFile(path); ensure(!bytes.includes(0), 'Use SFTP for binary files.'); return result({ content: bytes.toString('utf8') });
    }
    if (method === 'PUT') {
      ensure(path !== websiteRoot(plane, site), 'Choose a file or subfolder inside the website.');
      ensure(!/\/\.env(\..*)?$/.test(path) && !/(^|\/)\.git(\/|$)/.test(resolve(path, '.').slice(websiteRoot(plane, site).length)), 'This file is protected.');
      await mkdir(resolve(path, '..'), { recursive: true, mode: 0o755 });
      if (input.directory) await mkdir(path, { recursive: true, mode: 0o755 });
      else { ensure(typeof input.content === 'string' && Buffer.byteLength(input.content) <= 1024 * 1024, 'Enter text up to 1 MiB.'); await writeFile(path, input.content, { mode: 0o644 }); }
      plane.store.audit(actor, 'website.file.write', site.id); return result({ saved: true });
    }
    if (method === 'DELETE') {
      ensure(path !== websiteRoot(plane, site), 'The website root cannot be removed here.');
      const trash = join(plane.store.directory, 'trash', 'website-' + randomBytes(8).toString('hex'));
      await mkdir(resolve(trash, '..'), { recursive: true, mode: 0o700 }); await rename(path, trash);
      plane.store.audit(actor, 'website.file.trash', site.id); return result({ removed: true, retainedInTrash: true });
    }
  }
  if (action === 'logs' && method === 'GET') { owner(actor); ensure(plane.driver?.websiteLogs, 'Website log inspection is not enabled.', 503, 'host_not_configured'); return result(await plane.driver.websiteLogs({ website: site, log() {}, signal: AbortSignal.timeout(15000) })); }
  if (action === 'restart' && method === 'POST') { ensure(!plane.store.list('operation').some(item => item.resourceId === site.id && !['succeeded', 'failed', 'canceled', 'blocked', 'recovery_required'].includes(item.state)), 'Wait for queued or running website operations first.', 409); return result(plane.enqueue(actor, 'website.restart', { id: site.id, projectId: null }, {}, context.idempotencyKey, 'apps:write'), 202); }
  if (action === 'wordpress-setup' && method === 'POST') { ensure(site.type === 'wordpress' && site.wordpress && !site.wordpress.installed, 'WordPress is already installed on this website.', 409); if (input?.adminPassword) plane.store.put('website', { ...site, wordpress: { ...site.wordpress, adminPasswordRef: plane.store.secret(String(input.adminPassword).slice(0, 200)) } }); return result(plane.enqueue(actor, 'website.wordpress-setup', { id: site.id, projectId: null }, {}, context.idempotencyKey, 'apps:write'), 202); }
  if (!action && method === 'PATCH') {
    ensure(!plane.store.list('operation').some(item => item.resourceId === site.id && !['succeeded', 'failed', 'canceled', 'blocked', 'recovery_required'].includes(item.state)), 'Wait for queued or running website operations first.', 409);
    const fields = {};
    if (input.phpVersion !== undefined) { ensure(site.type !== 'static', 'Static websites have no PHP version.', 409); ensure(PHP_VERSIONS.includes(input.phpVersion), 'Choose PHP 8.2, 8.3 or 8.4.'); fields.phpVersion = input.phpVersion; }
    if (input.documentRoot !== undefined) fields.documentRoot = relativeRoot(input.documentRoot);
    if (input.hostname !== undefined) { if (input.hostname) { ensure(HOSTNAME.test(input.hostname), 'Enter a valid hostname.'); ensure(!plane.store.list('website').some(item => item.id !== site.id && item.hostname === input.hostname), 'That hostname already serves a website.', 409); } fields.hostname = input.hostname ? input.hostname.toLowerCase() : null; }
    const updated = plane.store.put('website', { ...site, ...fields, status: site.status === 'ready' ? 'pending' : site.status });
    plane.store.audit(actor, 'website.configure', site.id);
    return result({ website: safeWebsite(updated, plane), operation: plane.enqueue(actor, 'website.provision', { id: site.id, projectId: null }, {}, context.idempotencyKey, 'apps:write') }, 202);
  }
  if (!action && method === 'DELETE') {
    ensure(context.query?.get('confirm') === site.name, 'Type the exact website name to confirm deletion. Nothing was removed.', 409, 'confirm_required');
    ensure(!plane.store.list('operation').some(item => item.resourceId === site.id && !['succeeded', 'failed', 'canceled', 'blocked', 'recovery_required'].includes(item.state)), 'Wait for queued or running website operations first.', 409);
    ensure(plane.driver?.websiteRemove, 'The website host adapter is not enabled. The website was not removed.', 503, 'host_not_configured');
    plane.store.audit(actor, 'website.delete', site.id);
    return result(plane.enqueue(actor, 'website.remove', { id: site.id, projectId: null }, {}, context.idempotencyKey, 'apps:write'), 202);
  }
  return null;
}
