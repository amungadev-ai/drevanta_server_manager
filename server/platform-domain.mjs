import { resolve4, resolve6 } from 'node:dns/promises';
import { ensure, Problem } from './security.mjs';
import { hostname } from './bootstrap.mjs';
const now = () => new Date().toISOString();
/* The platform (console) address is a server-level setting, separate from the
 * Domains & DNS collection that routes application traffic. Connecting one
 * provisions the console HTTPS route through the local host agent and then
 * points the control plane's public URL at it. */
export function platformDomainState(plane) {
  const installation = plane.store.get('installation', 'server') || {};
  const record = plane.store.get('setting', 'platformDomain');
  const preferredURL = plane.options.publicURL || null, ipURL = installation.publicURL || null;
  const mode = preferredURL && ipURL && preferredURL !== ipURL ? 'domain' : 'ip';
  return { mode, domain: installation.domain || null, preferredURL, publicURL: ipURL, serverIP: installation.serverIP || null, suggestedDomain: mode === 'ip' ? plane.bootstrap?.state?.()?.domain || null : null, certificate: record?.certificate || null, expiresAt: record?.expiresAt || null, connectedAt: record?.connectedAt || null };
}
async function verifyDNS(plane, name) {
  const installation = plane.store.get('installation', 'server');
  ensure(installation?.serverIP, 'The server IP address is unknown. Complete onboarding first.', 409);
  let addresses;
  try { addresses = await (plane.options.resolve4 || resolve4)(name); } catch { throw new Problem(409, 'This hostname does not have a public A record yet. Point it at ' + installation.serverIP + ' first, then try again.', 'dns_not_ready'); }
  ensure(addresses.length && addresses.every(address => address === installation.serverIP), 'Every A record for ' + name + ' must point to this server’s IP ' + installation.serverIP + '.', 409, 'dns_mismatch');
  const ipv6 = await (plane.options.resolve6 || resolve6)(name).catch(() => []);
  ensure(!ipv6.length, 'This installation uses IPv4 only. Remove the AAAA record for ' + name + ' or keep using the server IP.', 409, 'dns_ipv6_mismatch');
  return installation;
}
export async function connectPlatformDomain(plane, context) {
  const name = hostname(context.job.input.hostname);
  const installation = await verifyDNS(plane, name);
  const conflicting = plane.store.list('domainAddress').find(address => address.name === name && address.destination?.kind && address.destination.kind !== 'none');
  ensure(!conflicting, 'This hostname is already connected to an application in Domains & DNS. Detach it there first; the platform address is a separate setting.', 409);
  const configure = plane.options.configureConsole || (plane.driver?.configureConsole ? hostnameValue => plane.driver.configureConsole(hostnameValue) : null);
  ensure(configure, 'The local HTTPS adapter is unavailable. Enable the host worker before connecting a platform domain.', 503, 'host_not_configured');
  context.log('DNS verified for ' + name + '. Requesting the console certificate; the console keeps serving throughout.');
  const receipt = await configure(name);
  ensure(receipt?.tls && receipt.url === 'https://' + name, 'The platform domain’s HTTPS route did not verify.', 502);
  plane.store.put('installation', { ...installation, preferredURL: 'https://' + name, domain: name });
  plane.store.put('setting', { id: 'platformDomain', hostname: name, certificate: receipt.certificate || null, expiresAt: receipt.expiresAt || null, connectedAt: now() });
  plane.options.publicURL = 'https://' + name;
  if (plane.github) plane.github.publicURL = plane.options.publicURL;
  context.log('The console now serves ' + plane.options.publicURL + ' with an automatically renewed certificate.');
  return { mode: 'domain', url: 'https://' + name, certificate: receipt.certificate || null, expiresAt: receipt.expiresAt || null };
}
export function revertPlatformDomain(plane, actor) {
  const installation = plane.store.get('installation', 'server');
  ensure(installation?.publicURL, 'No server IP address is recorded to fall back to.', 409);
  plane.store.put('installation', { ...installation, preferredURL: installation.publicURL });
  plane.options.publicURL = installation.publicURL;
  if (plane.github) plane.github.publicURL = plane.options.publicURL;
  plane.store.audit(actor, 'platform.domain.revert', 'server');
  return { ...platformDomainState(plane), reverted: true };
}
