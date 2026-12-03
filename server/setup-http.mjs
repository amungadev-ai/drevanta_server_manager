import { isIP } from 'node:net';
import { ensure, Problem } from './security.mjs';
import { writeSessionCookie } from './session-http.mjs';
export const remoteIP = request => { const remote = request.socket.remoteAddress || 'unknown', forwarded = request.headers['x-real-ip']; return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote) && isIP(forwarded || '') ? forwarded : remote; };
export async function setupHTTP(plane, request, response, options, path, send, attempts) {
  const setup = plane.bootstrap, secure = (options.publicURL || setup.state()?.publicURL || '').startsWith('https:'), name = secure ? '__Host-drevanta_setup' : 'drevanta_setup';
  const secret = (request.headers.cookie || '').split(';').map(item => item.trim().split('=')).find(([key]) => key === name)?.[1];
  const cookie = (value, expire = false) => `${name}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${expire ? 0 : 7200}${secure ? '; Secure' : ''}`;
  if (path === '/setup/status' && request.method === 'GET') { let session; if (secret) try { session = setup.session(secret); response.setHeader('Set-Cookie', cookie(secret)); } catch {} send(200, setup.publicState(session)); return; }
  const origin = request.headers.origin, address = options.publicURL || setup.state()?.publicURL;
  ensure(origin && (origin === address || (!address && /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(origin))), 'Open setup from this server’s own console address.', 403, 'setup_origin_denied');
  ensure(request.method === 'POST' && request.headers['content-type']?.split(';')[0] === 'application/json', 'Use a JSON setup request.', 415);
  const chunks = []; let size = 0; for await (const chunk of request) { size += chunk.length; ensure(size <= 16384, 'Setup input exceeds its limit.', 413); chunks.push(chunk); }
  const input = JSON.parse(Buffer.concat(chunks).toString('utf8')); ensure(input && !Array.isArray(input) && typeof input === 'object', 'Send a JSON object.');
  if (path === '/setup/claim') { const key = 'claim:' + remoteIP(request), timestamp = Date.now(); for (const [id, item] of attempts) if (item.until < timestamp) attempts.delete(id); const attempt = attempts.get(key) || { count: 0, until: timestamp + 60000 }; ensure(attempt.count < 10 && attempts.size < 10000, 'Too many claim attempts. Wait one minute.', 429); attempt.count++; attempts.set(key, attempt); const outcome = setup.claim(input.token); response.setHeader('Set-Cookie', cookie(outcome.secret)); send(200, outcome.state); return; }
  const session = setup.session(secret); response.setHeader('Set-Cookie', cookie(secret));
  if (path === '/setup/administrator') { send(200, await setup.administrator(session, input)); return; }
  if (path === '/setup/mfa/enrollment') { send(200, setup.enrollment(session)); return; }
  if (path === '/setup/mfa') { send(200, setup.mfa(session, input)); return; }
  if (path === '/setup/domain/check') { send(200, await setup.checkDomain(session, input.domain)); return; }
  if (path === '/setup/address') { const outcome = await setup.address(session, input); send(outcome.status, outcome.body); return; }
  if (path === '/setup/complete') { const outcome = setup.finish(session); response.setHeader('Set-Cookie', cookie('', true)); writeSessionCookie(plane, response, outcome.token, options); send(200, outcome); return; }
  throw new Problem(404, 'Setup operation not found.');
}
