import { createServer } from 'node:http';
import { createReadStream, readFileSync } from 'node:fs';
import { readFile, stat, rm } from 'node:fs/promises';
import { resolve, join, extname, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { authenticate, ensure, Problem, digest } from './security.mjs';
import { setupHTTP, remoteIP } from './setup-http.mjs';
import { databaseToolHTTP } from './database-tools-http.mjs';
import { previewHTTP } from './previews-http.mjs';
import { cookieSession, consoleOrigin, requireCookieOrigin, writeSessionCookie } from './session-http.mjs';
import { webmailPage } from './webmail-page.mjs';

const RELEASE_VERSION = (() => { try { return readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim() || '0.6.0'; } catch { return '0.6.0'; } })();

const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon', '.md': 'text/markdown; charset=utf-8' };
async function body(request, limit) { const chunks = []; let bytes = 0; for await (const chunk of request) { bytes += chunk.length; ensure(bytes <= limit, 'Request body exceeds the upload limit.', 413); chunks.push(chunk); } return Buffer.concat(chunks); }
export function createControlServer(plane, options = {}) {
  const attempts = new Map(), origins = new Set(options.allowedOrigins || []), staticRoot = options.staticDirectory && resolve(options.staticDirectory);
  if (options.publicURL) origins.add(new URL(options.publicURL).origin);
  const server = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff'); response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('Cache-Control', 'no-store'); response.setHeader('X-Frame-Options', 'SAMEORIGIN');
    const send = (status, value) => { if (response.writableEnded) return; response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(value)); };
    try {
      const origin = request.headers.origin;
      if (origin) {
        const local = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
        const preferred = plane.store.get('installation', 'server')?.preferredURL;
        ensure(origins.has(origin) || local || (preferred && origin === new URL(preferred).origin), 'This browser origin is not allowed by the control plane.', 403, 'origin_denied');
        response.setHeader('Access-Control-Allow-Origin', origin); response.setHeader('Vary', 'Origin');
        response.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type,Idempotency-Key,X-File-Name');
        response.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      }
      if (request.method === 'OPTIONS') { response.writeHead(204); response.end(); return; }
      const url = new URL(request.url, 'http://localhost'), method = request.method;
      if (url.pathname.startsWith('/tools/') && await databaseToolHTTP(plane, request, response, options, url)) return;
      if (url.pathname.startsWith('/previews/') && await previewHTTP(plane, request, response, options, url)) return;
      if (url.pathname === '/healthz') { send(200, { status: 'ok', service: 'drevanta-control-plane' }); return; }
      if (!url.pathname.startsWith('/api/v1/')) {
        if (url.pathname === '/mail' && method === 'GET') {
          const session = !request.headers.authorization && cookieSession(plane, request, options);
          const actor = session ? (() => { try { return authenticate(plane.store, session); } catch { return null; } })() : null;
          if (!actor || !actor.owner || actor.kind !== 'session') { response.writeHead(303, { Location: '/login/?next=%2Fmail' }); response.end(); return; }
          const account = plane.store.get('setting', 'mailbox')?.account || null;
          const page = webmailPage(account ? String(account) : null);
          response.writeHead(200, { 'Content-Type': types['.html'], 'Content-Length': Buffer.byteLength(page), 'Cache-Control': 'no-store' });
          response.end(page); return;
        }
        if (!staticRoot || !['GET', 'HEAD'].includes(method)) throw new Problem(404, 'Not found.');
        let path = decodeURIComponent(url.pathname); ensure(!path.includes('\0'), 'Invalid path.');
        /* The reference prototype document is a build input, not product
           surface: keep it off the public static root. The /unified-v1.7/
           scripts and styles are the console's own modules and stay served. */
        ensure(!path.startsWith('/reference/'), 'Not found.', 404);
        let file = resolve(staticRoot, '.' + path); ensure(file === staticRoot || file.startsWith(staticRoot + sep), 'Not found.', 404);
        let information;
        try { information = await stat(file); if (information.isDirectory()) { file = join(file, 'index.html'); information = await stat(file); } } catch { throw new Problem(404, 'Not found.'); }
        ensure(information.isFile(), 'Not found.', 404);
        response.writeHead(200, { 'Content-Type': types[extname(file)] || 'application/octet-stream', 'Content-Length': information.size });
        if (method === 'HEAD') response.end(); else await pipeline(createReadStream(file), response); return;
      }
      const path = url.pathname.slice('/api/v1'.length);
      if (path.startsWith('/setup/')) { await setupHTTP(plane, request, response, options, path, send, attempts); return; }
      if (path.startsWith('/media/grants/') && method === 'GET') {
        const outcome = plane.accessGrant(path.slice('/media/grants/'.length)); const information = await stat(outcome.file);
        response.writeHead(200, { 'Content-Type': outcome.type, 'Content-Length': information.size, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(outcome.filename)}` }); await pipeline(createReadStream(outcome.file), response); return;
      }
      if (path === '/status' && method === 'GET') {
        const initialized = !!plane.store.get('owner', 'owner'), setup = plane.bootstrap.publicState();
        const publicURL = plane.options.publicURL || options.publicURL || null;
        if (initialized) send(200, { version: RELEASE_VERSION, initialized, setup: { phase: setup.phase, initialized: setup.initialized, requiresClaim: setup.requiresClaim }, publicURL, hostExecutionEnabled: plane.driver?.enabled === true, sshConfigured: !!plane.store.get('setting', 'ssh') || !!plane.options.sshHome, scannerConfigured: plane.options.scanner === 'clamdscan', websitesEnabled: plane.options.websites === true, sourceLimits: { compressedMiB: 50, expandedMiB: 250, entries: 5000 } });
        else send(200, { version: RELEASE_VERSION, initialized, setup, hostExecutionEnabled: plane.driver?.enabled === true, sshConfigured: !!plane.store.get('setting', 'ssh') || !!plane.options.sshHome, scannerConfigured: plane.options.scanner === 'clamdscan', websitesEnabled: plane.options.websites === true, sourceLimits: { compressedMiB: 50, expandedMiB: 250, entries: 5000 }, publicURL });
        return;
      }
      if (path === '/openapi.json' && method === 'GET') { const spec = JSON.parse(await readFile(new URL('./openapi.json', import.meta.url), 'utf8')); send(200, spec); return; }
      if (path === '/github/manifest/callback' && method === 'GET') { const location = await plane.github.completeManifest(url.searchParams.get('code'), url.searchParams.get('state')); response.writeHead(303, { Location: location }); response.end(); return; }
      if (path === '/github/setup' && method === 'GET') { const location = await plane.github.completeInstallation(url.searchParams.get('installation_id'), url.searchParams.get('state')); response.writeHead(303, { Location: location }); response.end(); return; }
      if (path === '/github/webhook' && method === 'POST') { const bytes = await body(request, 2 * 1024 * 1024); send(202, await plane.webhook(bytes, request.headers)); return; }
      if (path === '/login' && method === 'POST') {
        const ip = remoteIP(request), timestamp = Date.now();
        for (const [key, record] of attempts) if (record.until < timestamp) attempts.delete(key);
        const attempt = attempts.get(ip) || { count: 0, until: timestamp + 10 * 60_000 };
        ensure(attempt.count < 10 && attempts.size < 10000, 'Too many sign-in attempts. Try again after ten minutes.', 429, 'rate_limited'); attempt.count++; attempts.set(ip, attempt);
        const data = JSON.parse((await body(request, 8192)).toString('utf8')); ensure(data && typeof data === 'object' && !Array.isArray(data), 'Send a JSON sign-in object.');
        const outcome = await plane.login(data.username, data.password, data.mfaCode); attempts.delete(ip); if (consoleOrigin(plane, request, options)) writeSessionCookie(plane, response, outcome.token, options); send(200, outcome); return;
      }
      if (path === '/recover' && method === 'POST') {
        const ip = remoteIP(request), timestamp = Date.now();
        const attempt = attempts.get(ip) || { count: 0, until: timestamp + 10 * 60_000 };
        ensure(attempt.count < 10 && attempts.size < 10000, 'Too many attempts. Try again after ten minutes.', 429, 'rate_limited'); attempt.count++; attempts.set(ip, attempt);
        const data = JSON.parse((await body(request, 8192)).toString('utf8')); ensure(data && typeof data === 'object' && !Array.isArray(data), 'Send a JSON object.');
        const outcome = await plane.applyOwnerRecovery(data.token, data.password); attempts.delete(ip); send(200, outcome); return;
      }
      const match = /^Bearer (\S+)$/i.exec(request.headers.authorization || '');
      const browserSession = !request.headers.authorization && cookieSession(plane, request, options), credential = match?.[1] || browserSession;
      ensure(credential, 'Sign in or provide a bearer token.', 401, 'authentication_required');
      if (browserSession && !['GET', 'HEAD', 'OPTIONS'].includes(method)) requireCookieOrigin(plane, request, options);
      let actor;
      if (credential.startsWith('dv_media_')) { ensure(!browserSession, 'Use a browser sign-in session.', 401); const record = plane.store.list('mediaCredential').find(value => value.hash === digest(credential) && !value.revokedAt); ensure(record, 'Invalid storage credential.', 401); actor = { ...record, media: true }; ensure(path.startsWith('/storage/'), 'This credential only accesses its private storage bucket.', 403); }
      else { actor = authenticate(plane.store, credential); if (browserSession) ensure(actor.owner && actor.kind === 'session', 'Use an administrator sign-in session.', 401, 'authentication_required'); }
      const mailUpload = /^\/email\/mailboxes\/[^/]+\/uploads$/.test(path);
      const bytes = ['POST', 'PUT', 'PATCH'].includes(method) ? await body(request, (mailUpload ? 10 : 50) * 1024 * 1024) : Buffer.alloc(0);
      const contentType = request.headers['content-type'] || '', isJSON = !mailUpload && contentType.split(';')[0] === 'application/json';
      let input = {};
      if (isJSON && bytes.length) { const message = /^\/email\/mailboxes\/[^/]+\/(?:send|draft)$/.test(path); ensure(bytes.length <= (message ? 2 * 1024 * 1024 : 128 * 1024), 'JSON input exceeds this operation’s size limit.', 413); input = JSON.parse(bytes.toString('utf8')); ensure(input && !Array.isArray(input) && typeof input === 'object', 'Send a JSON object.'); }
      else if (bytes.length) ensure(mailUpload || /\/sources(?:\/folder)?$|\/files\/archive$|\/imports$|\/objects$|^\/file-archives$/.test(path), 'Send application/json for this operation.', 415);
      const outcome = await plane.handle(actor, method, path, input, { raw: !isJSON ? bytes : null, contentType, filename: request.headers['x-file-name'] ? decodeURIComponent(request.headers['x-file-name']) : null, idempotencyKey: request.headers['idempotency-key'], query: url.searchParams });
      if (path === '/session' && method === 'DELETE') writeSessionCookie(plane, response, '', options);
      if (outcome.file) { try { const information = await stat(outcome.file); response.writeHead(outcome.status, { 'Content-Type': outcome.type, 'Content-Length': information.size, 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(outcome.filename)}` }); await pipeline(createReadStream(outcome.file), response); } finally { if (outcome.cleanup) await rm(outcome.file, { force: true }); } }
      else send(outcome.status, outcome.body);
    } catch (error) {
      if (response.headersSent) { response.destroy(); return; }
      const status = error instanceof SyntaxError || error instanceof URIError ? 400 : error.status || (error.code === 'ENOENT' ? 404 : 500);
      send(status, { error: { code: error.code || (status === 400 ? 'invalid_request' : 'server_error'), message: status === 500 ? 'The control plane could not complete this request. Inspect its local logs.' : plane.store.redact(error.message) } });
      if (status === 500) options.log?.(plane.store.redact(error.stack || error.message));
    }
  });
  server.requestTimeout = 120000; server.headersTimeout = 20000;
  return server;
}
