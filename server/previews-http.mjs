import { request as httpRequest } from 'node:http';
import { ensure, authenticate, allow } from './security.mjs';
import { cookieSession, requireCookieOrigin } from './session-http.mjs';

/* Authenticated preview proxy: preview environments publish only on the host
 * loopback. The console (browser session or scoped token) streams them at
 * /previews/<id>/ with an owner or same-project application scope, so a
 * candidate release is reviewable without any public route. */
function probePreview(port, head) {
  return new Promise(resolve => {
    const upstream = httpRequest({ host: '127.0.0.1', port, method: head ? 'HEAD' : 'GET', path: '/', timeout: 3000 }, incoming => { incoming.resume(); incoming.on('end', () => resolve({ status: incoming.statusCode || 502 })); incoming.on('error', () => resolve({ status: 502 })); });
    upstream.on('error', () => resolve({ status: 502 })); upstream.end();
  });
}
function previewNotice(preview) {
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Preview unavailable</title><body style="font-family:system-ui,sans-serif;max-width:34rem;margin:4rem auto;padding:0 1rem;color:#1a2b40"><h1 style="font-size:1.2rem">This preview is not serving</h1><p style="line-height:1.6">Preview <code>${preview.id}</code> has expired or stopped. Open the application in the Drevanta console to start a fresh preview or promote its source snapshot.</p></body></html>`;
}
export async function previewHTTP(plane, request, response, options, url) {
  const match = /^\/previews\/(preview_[0-9a-f-]{14,60})(\/.*)?$/.exec(url.pathname); if (!match) return false;
  const authorization = /^Bearer (\S+)$/i.exec(request.headers.authorization || ''), cookie = !request.headers.authorization && cookieSession(plane, request, options);
  if (!authorization && !cookie) { response.writeHead(303, { Location: '/login/?next=' + encodeURIComponent(url.pathname) }); response.end(); return true; }
  const actor = authenticate(plane.store, authorization?.[1] || cookie);
  const preview = plane.store.get('preview', match[1]); ensure(preview && preview.state === 'ready', 'This preview is not running. It may have expired or been stopped.', 404);
  ensure(Number.isInteger(preview.port) && preview.port >= 1024 && preview.port <= 65535, 'The preview has an invalid loopback port.');
  allow(actor, 'apps:read', preview.projectId);
  if (cookie && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) requireCookieOrigin(plane, request, options);
  if ((match[2] === '/' || !match[2]) && ['GET', 'HEAD'].includes(request.method)) {
    const root = await probePreview(preview.port, request.method === 'HEAD');
    if (root.status >= 400) { response.writeHead(root.status >= 500 ? 200 : 200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); response.end(previewNotice(preview)); return true; }
    if (root.status >= 300 && root.status < 400) { response.writeHead(302, { Location: '/previews/' + preview.id + '/' }); response.end(); return true; }
  }
  const headers = {};
  for (const [key, value] of Object.entries(request.headers)) {
    const normalized = key.toLowerCase();
    if (['authorization', 'cookie', 'connection', 'host', 'forwarded'].includes(normalized) || /^x-forwarded-/.test(normalized)) continue;
    headers[key] = value;
  }
  headers.host = '127.0.0.1:' + preview.port; headers['x-forwarded-proto'] = 'https'; headers['x-forwarded-prefix'] = '/previews/' + preview.id;
  await new Promise(resolve => {
    const upstream = httpRequest({ host: '127.0.0.1', port: preview.port, method: request.method, path: (match[2] || '/') + url.search, headers, timeout: 120000 }, incoming => {
      try { response.writeHead(incoming.statusCode || 502, incoming.headers); incoming.pipe(response); incoming.on('end', resolve); incoming.on('error', resolve); } catch { resolve(); }
    });
    upstream.on('error', () => { if (!response.headersSent) { response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); response.end(previewNotice(preview)); } resolve(); });
    request.pipe(upstream); request.on('error', () => upstream.destroy());
  });
  return true;
}
