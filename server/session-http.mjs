import { ensure } from './security.mjs';

function secure(plane, options) { return (options.publicURL || plane.bootstrap.state()?.publicURL || plane.options.publicURL || '').startsWith('https:'); }
export function sessionCookieName(plane, options = {}) { return secure(plane, options) ? '__Host-drevanta_session' : 'drevanta_session'; }
export function cookieSession(plane, request, options = {}) {
  const name = sessionCookieName(plane, options);
  return (request.headers.cookie || '').split(';').map(item => item.trim().split('=')).find(([key]) => key === name)?.[1];
}
/* A browser origin may talk to the console when it is one of the console's own
 * addresses: the configured public URL, the current platform address, an
 * address recorded during onboarding, a previously connected platform domain,
 * or — for any hostname the console's nginx routes actually serve — the
 * request's own TLS origin (the standard same-origin check). Cross-site
 * origins never match because their Origin header names the attacker's site. */
export function browserOriginAllowed(plane, request, options = {}, origin) {
  if (!origin || origin === 'null') return false;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return true;
  const installation = plane.store.get('installation', 'server') || {};
  const bootstrap = plane.bootstrap?.state?.();
  const candidates = [options.publicURL, plane.options.publicURL, bootstrap?.publicURL, installation.preferredURL, installation.publicURL, installation.domain ? 'https://' + installation.domain : null].filter(Boolean);
  if (candidates.some(address => { try { return new URL(address).origin === origin; } catch { return false; } })) return true;
  try { const target = new URL(origin); return target.protocol === 'https:' && !!request.headers.host && target.host === request.headers.host; } catch { return false; }
}
export function consoleOrigin(plane, request, options = {}) {
  const origin = request.headers.origin;
  if (browserOriginAllowed(plane, request, options, origin)) return true;
  if (!origin || origin === 'null') return false;
  const addresses = [options.publicURL, plane.options.publicURL, plane.bootstrap.state()?.publicURL, plane.store.get('installation', 'server')?.preferredURL].filter(Boolean);
  if (addresses.length) return false;
  try { const url = new URL(origin); return url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) && url.host === request.headers.host; } catch { return false; }
}
export function requireCookieOrigin(plane, request, options = {}) { ensure(consoleOrigin(plane, request, options), 'Open this action from your own Drevanta console.', 403, 'session_origin_denied'); }
export function writeSessionCookie(plane, response, token, options = {}) {
  const value = `${sessionCookieName(plane, options)}=${token || ''}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${token ? 28800 : 0}${secure(plane, options) ? '; Secure' : ''}`;
  const previous = response.getHeader('Set-Cookie'); response.setHeader('Set-Cookie', [...(previous ? Array.isArray(previous) ? previous : [previous] : []), value]);
}
