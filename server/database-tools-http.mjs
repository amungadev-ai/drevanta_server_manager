import { request as httpRequest } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { ensure, authenticate, owner } from './security.mjs';
import { cookieSession, requireCookieOrigin } from './session-http.mjs';

/* Transparent pgAdmin sign-in: the console session is the only credential the
 * operator enters; the proxy completes pgAdmin's CSRF login server-side and
 * attaches the resulting session so no second password page appears. */
function toolProbe({ port, method, path, headers, body = null, timeout = 20000 }) {
  return new Promise((resolve, reject) => {
    const upstream = httpRequest({ host: '127.0.0.1', port, method, path, headers, timeout }, incoming => {
      let raw = '';
      incoming.on('data', chunk => { raw += chunk; });
      incoming.on('end', () => resolve({ status: incoming.statusCode, headers: incoming.headers, body: raw }));
      incoming.on('error', reject);
    });
    upstream.on('error', reject);
    if (body) upstream.write(body);
    upstream.end();
  });
}
async function pgAdminSession(plane, tool, port, prefix, origin) {
  try {
    const first = await toolProbe({ port, method: 'GET', path: prefix + '/login', headers: { Host: origin.host, 'X-Script-Name': prefix, 'X-Scheme': origin.protocol.slice(0, -1) } });
    const cookie = (first.headers['set-cookie'] || []).map(value => value.split(';')[0]).join('; ');
    const token = /name="cstoken"[^>]*value="([^"]+)"/.exec(first.body)?.[1] || /name="csrf_token"[^>]*value="([^"]+)"/.exec(first.body)?.[1] || '';
    const form = new URLSearchParams({ email: tool.email || '', password: plane.store.reveal(tool.secretRef), language: 'en', internal_button: 'login', emptyPassword: 'false', ...(token ? { cstoken: token } : {}) }).toString();
    const second = await toolProbe({ port, method: 'POST', path: prefix + '/authenticate/login', headers: { Host: origin.host, 'X-Script-Name': prefix, 'X-Scheme': origin.protocol.slice(0, -1), 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form), ...(cookie ? { Cookie: cookie } : {}) } }, form);
    const session = (second.headers['set-cookie'] || []).map(value => value.split(';')[0]).join('; ');
    if (second.status >= 200 && second.status < 400) return session || cookie;
    return '';
  } catch { return ''; }
}

export async function databaseToolHTTP(plane, request, response, options, url) {
  const match = /^\/tools\/(mysql|postgres)(\/.*)?$/.exec(url.pathname); if (!match) return false;
  const prefix = '/tools/' + match[1], authorization = /^Bearer (\S+)$/i.exec(request.headers.authorization || ''), cookie = !request.headers.authorization && cookieSession(plane, request, options);
  if (!authorization && !cookie && request.method === 'GET') { response.writeHead(303, { Location: '/login/?next=' + encodeURIComponent(prefix + '/' + url.search) }); response.end(); return true; }
  const actor = authenticate(plane.store, authorization?.[1] || cookie); owner(actor);
  if (cookie) { ensure(actor.kind === 'session', 'Use an administrator browser session.', 401); if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) requireCookieOrigin(plane, request, options); }
  if (!match[2]) { response.writeHead(308, { Location: prefix + '/' + url.search }); response.end(); return true; }
  const tool = plane.store.get('databaseTool', match[1]); ensure(tool?.state === 'ready' && Number.isInteger(tool.port) && tool.port >= 1024 && tool.port <= 65535, 'Install this database administration tool from its database page first.', 409);
  const limit = Number(request.headers['content-length'] || 0); ensure(Number.isFinite(limit) && limit <= 20 * 1024 * 1024, 'Tool uploads are limited to 20 MiB.', 413);
  const headers = {};
  for (const [key, value] of Object.entries(request.headers)) {
    const normalized = key.toLowerCase().replaceAll('_', '-');
    if (['authorization', 'cookie', 'connection', 'proxy-connection', 'forwarded', 'host', 'x-scheme'].includes(normalized) || /^(?:x-forwarded-|x-script-name|x-pgadmin-|remote-user|x-remote-user|x-real-ip)/.test(normalized)) continue;
    headers[key] = value;
  }
  const origin = new URL(options.publicURL || plane.options.publicURL);
  headers.host = origin.host; headers['x-forwarded-proto'] = origin.protocol.slice(0, -1); headers['x-forwarded-host'] = origin.host; headers['x-script-name'] = prefix; headers['x-forwarded-prefix'] = prefix; headers['x-scheme'] = origin.protocol.slice(0, -1);
  headers.cookie = (request.headers.cookie || '').split(';').filter(value => !/^\s*(?:__Host-)?drevanta[_-]/i.test(value)).join(';');
  if (match[1] === 'postgres' && cookie && request.method === 'GET' && (match[2] === '/' || match[2] === '/index.html') && !/pga4_session/i.test(headers.cookie)) {
    const injected = await pgAdminSession(plane, tool, tool.port, prefix, origin);
    if (injected) headers.cookie = headers.cookie ? headers.cookie + '; ' + injected : injected;
  }
  await new Promise((resolve, reject) => {
    // Gunicorn validates SCRIPT_NAME against the incoming path before pgAdmin runs.
    const upstream = httpRequest({ host: '127.0.0.1', port: tool.port, method: request.method, path: (match[1] === 'postgres' ? url.pathname : match[2]) + url.search, headers, timeout: 120000 }, incoming => {
      try {
      const output = {};
      for (const [key, value] of Object.entries(incoming.headers)) if (!['connection', 'transfer-encoding', 'set-cookie', 'location', 'cache-control', 'x-frame-options', 'referrer-policy'].includes(key)) output[key] = value;
      if (incoming.headers['set-cookie']) output['set-cookie'] = incoming.headers['set-cookie'].filter(value => !/^(?:__Host-)?drevanta[_-]/i.test(value)).map(value => {
        let result = value.replace(/;\s*Domain=[^;]*/ig, '').replace(/;\s*Path=[^;]*/ig, '').replace(/;\s*SameSite=[^;]*/ig, '');
        return result + '; Path=' + prefix + '/; SameSite=Strict' + (origin.protocol === 'https:' && !/;\s*Secure/i.test(result) ? '; Secure' : '');
      });
      if (incoming.headers.location) {
        const location = new URL(incoming.headers.location, origin);
        ensure(['http:', 'https:'].includes(location.protocol), 'The administration tool returned an invalid redirect.', 502);
        output.Location = origin.origin + (location.pathname === prefix ? prefix + '/' : location.pathname.startsWith(prefix + '/') ? location.pathname : prefix + (location.pathname.startsWith('/') ? '' : '/') + location.pathname) + location.search + location.hash;
      }
      output['Cache-Control'] = 'no-store'; output['X-Frame-Options'] = 'SAMEORIGIN'; output['Referrer-Policy'] = 'no-referrer';
      response.writeHead(incoming.statusCode, output); pipeline(incoming, response).then(resolve, reject);
      } catch (error) { incoming.destroy(); reject(error); }
    });
    upstream.on('timeout', () => upstream.destroy(Error('The database tool timed out.'))); upstream.on('error', reject);
    let received = 0; request.on('data', chunk => { received += chunk.length; if (received > 20 * 1024 * 1024) upstream.destroy(Error('The tool upload exceeds 20 MiB.')); }); request.on('aborted', () => upstream.destroy()); request.pipe(upstream);
  });
  return true;
}
