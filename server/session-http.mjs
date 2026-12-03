import { ensure } from './security.mjs';

function secure(plane, options) { return (options.publicURL || plane.bootstrap.state()?.publicURL || plane.options.publicURL || '').startsWith('https:'); }
export function sessionCookieName(plane, options = {}) { return secure(plane, options) ? '__Host-drevanta_session' : 'drevanta_session'; }
export function cookieSession(plane, request, options = {}) {
  const name = sessionCookieName(plane, options);
  return (request.headers.cookie || '').split(';').map(item => item.trim().split('=')).find(([key]) => key === name)?.[1];
}
export function consoleOrigin(plane, request, options = {}) {
  const origin = request.headers.origin; if (!origin || origin === 'null') return false;
  const addresses = [options.publicURL, plane.options.publicURL, plane.bootstrap.state()?.publicURL, plane.store.get('installation', 'server')?.preferredURL].filter(Boolean);
  if (addresses.some(address => new URL(address).origin === origin)) return true;
  if (addresses.length) return false;
  try { const url = new URL(origin); return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.host === request.headers.host; } catch { return false; }
}
export function requireCookieOrigin(plane, request, options = {}) { ensure(consoleOrigin(plane, request, options), 'Open this action from your own Drevanta console.', 403, 'session_origin_denied'); }
export function writeSessionCookie(plane, response, token, options = {}) {
  const value = `${sessionCookieName(plane, options)}=${token || ''}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${token ? 28800 : 0}${secure(plane, options) ? '; Secure' : ''}`;
  const previous = response.getHeader('Set-Cookie'); response.setHeader('Set-Cookie', [...(previous ? Array.isArray(previous) ? previous : [previous] : []), value]);
}
