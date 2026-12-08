import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { resolve4, resolve6, resolveNs } from 'node:dns/promises';
import { isIP } from 'node:net';
import { X509Certificate, createPrivateKey } from 'node:crypto';
import { ensure, owner, Problem } from './security.mjs';

let source;
try { source = await readFile(new URL('../public/unified-v1.7/domain-model.js', import.meta.url), 'utf8'); }
catch { source = await readFile(new URL('../ui/unified-v1.7/domain-model.js', import.meta.url), 'utf8'); }
export function model(plane) {
  if (!plane.domainModel) { const sandbox = { window: {}, URL, TextEncoder, structuredClone, crypto: globalThis.crypto }; runInNewContext(source, sandbox, { timeout: 1000 }); plane.domainModel = sandbox.window.DrevantaDomains; }
  plane.domainModel.platform.ipv4 = plane.options.serverIP || ''; plane.domainModel.platform.ipv6 = plane.options.serverIPv6 || ''; return plane.domainModel;
}
/* The built-in IP address zone gives every application a real, resolvable
 * hostname (subdomain of sslip.io pointing at the VPS IP) so public HTTPS
 * works before the operator owns a domain. A real domain always takes over. */
export function builtinZoneName(serverIP) { return String(serverIP || '').trim().replaceAll('.', '-') + '.sslip.io'; }
export function domainState(plane) {
  return { apps: plane.store.list('application'), domainZones: plane.store.list('domainZone'), domains: plane.store.list('domainAddress'), dns: plane.store.list('dnsRecord'), dnsInfrastructure: plane.store.get('setting', 'dns') || { nameservers: [], ipv4: plane.options.serverIP || '', ipv6: '' } };
}
/* Zone fields computed by server jobs (domain.check, dns.publish); a state
 * round-tripped through the browser kernel must not wipe them. */
const SERVER_ZONE_FIELDS = ['delegationConfirmed', 'externalMatches', 'checkedAt', 'appliedSerial', 'dnsAppliedAt', 'liveStatus'];
export function save(plane, state) {
  plane.store.transaction(() => { for (const [kind, values] of [['domainZone', state.domainZones], ['domainAddress', state.domains], ['dnsRecord', state.dns]]) { const present = new Set(values.map(item => item.id)); for (const item of plane.store.list(kind)) if (!present.has(item.id)) plane.store.remove(kind, item.id); for (const item of values) { let merged = item; if (kind === 'domainZone') { const current = plane.store.get(kind, item.id); if (current) for (const field of SERVER_ZONE_FIELDS) if (merged[field] === undefined) merged = { ...merged, [field]: current[field] }; } plane.store.put(kind, merged); } } });
}
function destination(plane, value) {
  const kind = value?.kind || 'none'; ensure(['application', 'redirect', 'none', 'dns'].includes(kind), 'Private stored files retain their scoped storage API. A public storage-hostname adapter is not enabled.', 409, 'destination_unavailable');
  if (kind === 'application') ensure(plane.store.get('application', value.appId), 'Choose an existing application.');
  return value || { kind: 'none' };
}
/* Install an operator-provided certificate for selected addresses. The chain
 * and key are stored encrypted (store.secret) and handed to the host agent on
 * the authenticated local socket at publish time. */
export async function installCustomCertificate(plane, state, zoneId, input, enqueue) {
  const certificate = String(input.certificate || '').trim(), privateKey = String(input.privateKey || '').trim(), chain = String(input.chain || '').trim();
  ensure(certificate.includes('-----BEGIN CERTIFICATE-----') && (privateKey.includes('-----BEGIN PRIVATE KEY') || privateKey.includes('-----BEGIN RSA PRIVATE KEY-----')), 'Paste the certificate and its private key in PEM format.');
  const pems = certificate.split(/(?=-----BEGIN CERTIFICATE-----)/).map(part => part.trim()).filter(part => part.startsWith('-----BEGIN CERTIFICATE-----'));
  ensure(pems.length >= 1, 'Paste a valid PEM certificate.');
  let parsed; try { parsed = new X509Certificate(pems[0]); } catch { throw new Problem(409, 'The certificate could not be parsed. Check the PEM content.'); }
  let key; try { key = createPrivateKey(privateKey); } catch { throw new Problem(409, 'The private key could not be parsed. Check the PEM content.'); }
  ensure(parsed.checkKey(key), 'The private key does not match this certificate.');
  const addresses = state.domains.filter(address => address.zoneId === zoneId && ['application', 'redirect'].includes(address.destination.kind) && (!Array.isArray(input.addressIds) || input.addressIds.includes(address.id)));
  ensure(addresses.length > 0, 'Choose addresses with destinations in this domain.');
  const covered = host => {
    const lower = String(host || '').toLowerCase();
    const sans = (parsed.subjectAltName || '').toLowerCase();
    const wildcard = '*.' + lower.split('.').slice(1).join('.');
    return sans.includes('dns:' + lower) || parsed.subject.toLowerCase().includes('cn=' + lower) || (lower.includes('.') && sans.includes('dns:' + wildcard));
  };
  for (const address of addresses) ensure(covered(address.name) || parsed.subjectAltName?.toLowerCase().includes('*.' + address.name.split('.').slice(1).join('.')), `The certificate does not cover ${address.name}.`);
  const expiresAt = new Date(parsed.validTo).toISOString();
  const certRef = plane.store.secret(pems.join('\n') + (chain ? '\n' + chain.trim() : '')), keyRef = plane.store.secret(privateKey);
  for (const address of addresses) {
    const previous = address.certificate;
    if (previous?.certRef && previous.certRef !== certRef) plane.store.forget(previous.certRef);
    if (previous?.keyRef && previous.keyRef !== keyRef) plane.store.forget(previous.keyRef);
    if (previous?.chainRef && previous.chainRef !== certRef) plane.store.forget(previous.chainRef);
    address.certificate = { state: 'active', kind: 'custom', source: 'custom', certRef, keyRef, autoRenew: false, expiresAt, uploadedAt: new Date().toISOString() };
    address.ssl = true;
    plane.store.put('domainAddress', address);
    plane.store.audit({ id: 'owner' }, 'certificate.custom', address.id);
  }
  return { addresses: addresses.map(address => address.name), expiresAt, operation: enqueue('domain.ssl', state.domainZones.find(zone => zone.id === zoneId), { addressIds: addresses.map(address => address.id) }) };
}
export function syncApplicationDomain(plane, app, release) {
  if (!app.hostname) return;
  const state = domainState(plane), kernel = model(plane); let zone = kernel.bestZone(state, app.hostname);
  if (!zone) zone = kernel.addZone(state, { name: app.hostname, dnsMode: 'external' });
  const address = kernel.attachHostname(state, app.hostname, { kind: 'application', appId: app.id });
  const custom = address.certificate?.kind === 'custom' ? address.certificate : null;
  address.liveStatus = release?.url ? { label: 'Connected', tone: 'green', dnsReady: true, hint: 'The public HTTPS route was verified by the host agent.' } : { label: 'Needs setup', tone: 'amber', dnsReady: false, hint: 'Deploy this application and verify its public URL.' };
  address.certificate = custom ? { ...custom, state: 'active', checkedAt: release?.healthVerifiedAt || new Date().toISOString() } : release?.url ? { state: 'active', source: 'automatic', issuer: "Let's Encrypt", autoRenew: true, checkedAt: release.healthVerifiedAt, expiresAt: release.certificateExpiresAt || null } : { state: 'pending' };
  address.ssl = !!release?.url; if (release?.url) for (const alias of state.domains.filter(value => value.destination?.appId === app.id && value.id !== address.id)) { alias.routeId = app.id; alias.liveStatus = { label: 'Connected', tone: 'green', dnsReady: true, hint: 'The deployed HTTPS route was verified by the host agent.' }; alias.ssl = true; alias.certificate = alias.certificate?.kind === 'custom' ? { ...alias.certificate, state: 'active', checkedAt: release.healthVerifiedAt } : { ...alias.certificate, state: 'active', source: 'automatic', autoRenew: true, checkedAt: release.healthVerifiedAt }; } save(plane, state);
}
async function domainOperationsInternal(plane, actor, method, parts, input, context) {
  const [collection, id, action, recordId] = parts; if (!['domains', 'domain-addresses', 'dns-settings'].includes(collection)) return null;
  owner(actor); if (!['GET', 'HEAD'].includes(method)) ensure(context.idempotencyKey && /^[\w.:/-]{8,160}$/.test(context.idempotencyKey), 'Provide a unique Idempotency-Key header.', 428, 'idempotency_required'); const kernel = model(plane), state = domainState(plane), result = (body, status = 200) => ({ body, status });
  function primaryAddress(address) { if (address.destination.kind !== 'application') return; const app = plane.store.get('application', address.destination.appId); if (app && (input.primary || !app.hostname)) plane.store.put('application', { ...app, hostname: address.name, configRevision: app.configRevision + 1 }); }
  const enqueue = (type, resource, data = {}) => plane.enqueue(actor, type, { id: resource?.id || 'dns', projectId: null }, data, context.idempotencyKey, 'apps:write');
  if (collection === 'dns-settings') {
    if (method === 'GET') return result(state.dnsInfrastructure);
    if (method === 'PUT') {
      const reserved = /\.(example|invalid|localhost|test|local)$/i;
      for (const value of [input.ns1, input.ns2]) ensure(typeof value === 'string' && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(value.trim()) && !reserved.test(value.trim()), 'Use real, registrable nameserver hostnames — reserved TLDs such as .example cannot be delegated.', 422);
      ensure(isIP(input.ipv4) === 4 && input.ipv4 === plane.options.serverIP, 'Use this VPS’s public IPv4 address for the local nameserver.');
      if (input.ipv6) ensure(isIP(input.ipv6) === 6 && input.ipv6 === plane.options.serverIPv6, 'Configure this VPS’s IPv6 address before using it for DNS.');
      const extras = {};
      if (input.allowAxfrTo !== undefined) { ensure(Array.isArray(input.allowAxfrTo) && input.allowAxfrTo.length <= 8 && input.allowAxfrTo.every(value => /^(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?$/.test(value)), 'Secondary nameserver transfer sources must be IPv4 addresses or CIDR ranges.'); extras.allowAxfrTo = [...new Set(input.allowAxfrTo)]; }
      if (input.dnssec !== undefined) { ensure(input.dnssec === true || input.dnssec === false, 'Choose whether DNSSEC signing is enabled.'); extras.dnssec = input.dnssec === true; }
      kernel.saveNameserverInfrastructure(state, input); plane.store.put('setting', { ...plane.store.get('setting', 'dns'), ...state.dnsInfrastructure, ...extras, id: 'dns', state: 'pending' }); save(plane, state);
      return result(enqueue('dns.publish'), 202);
    }
  }
  if (collection === 'domains') {
    if (!id && method === 'GET') {
      for (const app of state.apps.filter(app => app.hostname).sort((a, b) => Number(!!plane.store.get('release', b.activeReleaseId)?.url) - Number(!!plane.store.get('release', a.activeReleaseId)?.url))) if (!plane.store.list('domainAddress').some(address => address.name === app.hostname)) syncApplicationDomain(plane, app, plane.store.get('release', app.activeReleaseId));
      for (const app of state.apps.filter(app => !state.domains.some(address => address.destination?.appId === app.id))) syncDefaultAddress(plane, app);
      const safeState = domainState(plane);
      safeState.domains = safeState.domains.map(({ certificate, ...rest }) => certificate ? { ...rest, certificate: { ...certificate, certRef: undefined, keyRef: undefined, chainRef: undefined } } : rest);
      return result(safeState);
    }
    if (!id && method === 'POST') {
      const zone = kernel.addZone(state, { name: input.name, dnsMode: input.dnsMode || 'managed', destination: destination(plane, input.destination), www: input.www === true }); save(plane, state); plane.store.audit(actor, 'domain.create', zone.id);
      const attached = [];
      for (const app of plane.store.list('application').filter(item => !state.domains.some(address => address.destination?.appId === item.id))) { const address = syncDefaultAddress(plane, app); if (address) attached.push(address.name); }
      return result({ zone, ...(attached.length ? { defaultAddresses: attached } : {}), ...(zone.dnsMode === 'managed' && state.dnsInfrastructure.nameservers.length >= 2 ? { operation: enqueue('dns.publish', zone) } : {}) }, 201);
    }
    const zone = state.domainZones.find(zone => zone.id === id); ensure(zone, 'Domain not found.', 404);
    if (!action && method === 'PUT') { kernel.setDnsMode(state, id, input.dnsMode); save(plane, state); return result(enqueue('dns.publish', zone), 202); }
    if (!action && method === 'DELETE') { ensure(!plane.store.list('mailbox').some(mailbox => mailbox.zoneId === id) && !plane.store.list('mailAlias').some(alias => alias.zoneId === id && !alias.disabled), 'This domain has retained mailboxes or active forwarders. Mail migration or permanent deletion requires administrator review; the domain was preserved.', 409); ensure(!state.domains.some(address => address.zoneId === id && address.liveStatus?.label === 'Connected' && address.destination.kind !== 'none'), 'Detach active destinations before removing this domain.', 409); for (const address of state.domains.filter(item => item.zoneId === id)) { if (address.certificate?.certRef) plane.store.forget(address.certificate.certRef); if (address.certificate?.keyRef) plane.store.forget(address.certificate.keyRef); } kernel.removeZone(state, id); save(plane, state); return result(enqueue('dns.publish'), 202); }
    if (action === 'certificates' && method === 'POST') { ensure(Array.isArray(input.addressIds) && input.addressIds.length > 0 && input.addressIds.length <= 50 && input.addressIds.every(value => state.domains.some(address => address.id === value && address.zoneId === id && ['application', 'redirect'].includes(address.destination.kind))), 'Choose addresses with destinations in this domain.'); return result(enqueue('domain.ssl', zone, { addressIds: [...new Set(input.addressIds)] }), 202); }
    if (action === 'certificates' && recordId === 'custom' && method === 'POST') return result(await installCustomCertificate(plane, state, id, input, enqueue), 202);
    if (action === 'check' && method === 'POST') return result(enqueue('domain.check', zone, { zoneId: id }), 202);
    if (action === 'subdomains' && method === 'POST') { const address = kernel.addSubdomain(state, id, input.label, destination(plane, input.destination)); save(plane, state); return result({ address, ...(zone.dnsMode === 'managed' ? { operation: enqueue('dns.publish', zone) } : {}) }, 201); }
    if (action === 'records') {
      ensure(zone.dnsMode === 'managed', 'Edit records at the external DNS provider, or select Drevanta DNS hosting first.', 409);
      if (method === 'POST' || method === 'PUT') kernel.saveRecord(state, { ...input, zoneId: id }, recordId || '');
      else if (method === 'DELETE') { ensure(state.dns.some(record => record.id === recordId && record.zoneId === id), 'DNS record not found.', 404); kernel.removeRecord(state, recordId); }
      else return null;
      save(plane, state); plane.store.audit(actor, 'dns.record.' + method.toLowerCase(), id); return result(enqueue('dns.publish', zone), 202);
    }
  }
  if (collection === 'domain-addresses') {
    if (!id && method === 'POST') {
      const hostname = kernel.hostname(input.name); let zone = kernel.bestZone(state, hostname); if (!zone) zone = kernel.addZone(state, { name: hostname, dnsMode: 'external' });
      ensure(!state.domains.some(address => address.name === hostname && address.destination.kind !== 'none'), 'This hostname already has a destination.', 409);
      const address = kernel.attachHostname(state, hostname, destination(plane, input.destination)); primaryAddress(address); save(plane, state);
      return result({ address, ...(!['none', 'dns'].includes(address.destination.kind) ? { operation: enqueue('domain.publish', address, { addressId: address.id, primary: input.primary === true }) } : {}) }, 201);
    }
    const address = state.domains.find(address => address.id === id); ensure(address, 'Domain address not found.', 404);
    if (method === 'PUT') {
      // Adopting a reserved default address: automatic drafts stay unassigned
      // until the owner assigns them, then they behave like ordinary addresses.
      const reserved = state.domains.find(address => address.id === id);
      if (reserved?.automatic && reserved.destination?.kind === 'none') reserved.automatic = false;
      const next = destination(plane, input.destination); kernel.assign(state, id, next); primaryAddress(address);
      if (next.kind === 'dns') { address.liveStatus = { label: 'DNS only', tone: 'green', dnsReady: true, hint: 'This address serves DNS records only. Run a check to verify its records.' }; address.certificate = { state: 'pending' }; address.ssl = false; save(plane, state); return result({ address, note: 'DNS-only address: no HTTPS route is published.' }, 202); }
      address.liveStatus = { label: 'Pending', tone: 'amber', dnsReady: false, hint: 'Waiting for the server to verify this destination.' }; address.certificate = { state: 'pending' }; save(plane, state);
      return result(enqueue('domain.publish', address, { addressId: id, primary: input.primary === true }), 202);
    }
    if (action === 'repair' && method === 'POST') { kernel.repairAddress(state, id); save(plane, state); return result(enqueue('dns.publish', address), 202); }
    if (action === 'publish' && method === 'POST') return result(enqueue('domain.publish', address, { addressId: id, primary: input.primary === true }), 202);
    if (method === 'DELETE') return result(enqueue('domain.remove', address, { addressId: id }), 202);
  }
  return null;
}
export async function checkDomain(plane, zoneId) {
  const state = domainState(plane), zone = state.domainZones.find(zone => zone.id === zoneId); ensure(zone, 'Domain not found.', 404);
  let delegation = [];
  try { delegation = await (plane.options.resolveNs || resolveNs)(zone.name); } catch {}
  const expected = state.dnsInfrastructure.nameservers || [];
  zone.delegationConfirmed = expected.length >= 2 && expected.every(name => delegation.map(value => value.toLowerCase().replace(/\.$/, '')).includes(name));
  let all = true;
  for (const address of state.domains.filter(address => address.zoneId === zone.id)) {
    let ipv4 = [], ipv6 = [];
    try { ipv4 = await (plane.options.resolve4 || resolve4)(address.name); } catch {}
    try { ipv6 = await (plane.options.resolve6 || resolve6)(address.name); } catch {}
    const dnsOnly = address.destination.kind === 'dns';
    const dnsReady = ipv4.length + ipv6.length > 0 && (dnsOnly || (ipv4.every(value => value === plane.options.serverIP) && ipv6.every(value => value === plane.options.serverIPv6)));
    let serving = false;
    if (dnsReady && ['application', 'redirect'].includes(address.destination.kind)) {
      try { const app = plane.store.get('application', address.destination.appId), response = await (plane.options.fetch || fetch)('https://' + address.name + (app?.healthPath || '/'), { redirect: 'manual', signal: AbortSignal.timeout(10000) }); serving = response.status >= 200 && response.status < 400 && response.headers.get('x-drevanta-application') === (app?.id || address.routeId); await response.body?.cancel(); } catch {}
    }
    address.liveStatus = { label: !dnsReady ? 'Needs DNS' : dnsOnly ? 'DNS only' : address.destination.kind === 'none' ? 'Choose destination' : serving ? 'Connected' : 'Needs setup', tone: serving || (dnsOnly && dnsReady) ? 'green' : 'amber', dnsReady, hint: serving ? 'Public DNS and the HTTPS serving path were verified.' : !dnsReady ? dnsOnly ? 'No public record answers for this address yet.' : 'Public DNS does not point only to this VPS.' : dnsOnly ? 'Public DNS serves this address; its records may point anywhere.' : 'Choose a destination and publish its HTTPS route.' };
    if (!serving) { address.ssl = false; address.certificate = { ...address.certificate, state: 'pending' }; }
    else { address.ssl = true; address.certificate = { ...address.certificate, state: 'active', checkedAt: new Date().toISOString() }; }
    all &&= dnsReady;
  }
  zone.externalMatches = all; zone.checkedAt = new Date().toISOString(); zone.liveStatus = { label: (zone.dnsMode === 'managed' ? zone.delegationConfirmed && zone.appliedSerial : all) ? 'Connected' : 'Needs DNS', tone: (zone.dnsMode === 'managed' ? zone.delegationConfirmed && zone.appliedSerial : all) ? 'green' : 'amber' };
  save(plane, state); return { zoneId, delegation, delegationConfirmed: zone.delegationConfirmed, addresses: state.domains.filter(address => address.zoneId === zoneId).map(address => ({ name: address.name, ...address.liveStatus })) };
}
export async function publishAddress(plane, context) {
  const address = plane.store.get('domainAddress', context.job.input.addressId); ensure(address, 'Address not found.', 404);
  if (address.destination.kind === 'dns') return { skipped: true, addressId: address.id, note: 'DNS-only address: no HTTPS route to publish.' };
  ensure(plane.driver?.publishAddress, 'The domain HTTPS adapter is not enabled.', 503, 'host_not_configured');
  const observed = await plane.driver.publishAddress({ ...context, address });
  if (address.destination.kind === 'none') { detachPrimary(plane, address); plane.store.put('domainAddress', { ...address, ssl: false, certificate: { state: 'pending' }, liveStatus: { label: 'Choose destination', tone: 'gray', dnsReady: false, hint: 'The previous public route was detached.' } }); return { detached: true }; }
  if (address.routeId && (address.destination.kind !== 'application' || address.destination.appId !== address.routeId)) detachPrimary(plane, address);
  const current = plane.store.get('domainAddress', address.id);
  plane.store.put('domainAddress', { ...current, ...observed, ssl: true, forceHTTPS: true, certificate: { state: 'active', source: 'automatic', issuer: "Let's Encrypt", autoRenew: true, expiresAt: observed.certificateExpiresAt || null, checkedAt: new Date().toISOString() }, liveStatus: { label: 'Connected', tone: 'green', dnsReady: true, hint: 'The server verified the HTTPS serving path.' } });
  if (context.job.input.primary && address.destination.kind === 'application') { const app = plane.store.get('application', address.destination.appId), release = plane.store.get('release', app.activeReleaseId); plane.store.put('application', { ...app, hostname: address.name, configRevision: app.configRevision + 1 }); if (release) plane.store.put('release', { ...release, url: 'https://' + address.name, serving: 'https_proxy' }); }
  return { addressId: address.id, url: 'https://' + address.name, tls: true };
}

export async function domainOperations(...args) { try { return await domainOperationsInternal(...args); } catch (error) { if (!error.status) error.status = 400; throw error; } }

export async function removeAddress(plane, context) {
  const address = plane.store.get('domainAddress', context.job.input.addressId); ensure(address, 'Address not found.', 404); ensure(plane.driver?.removeAddress, 'The route-removal adapter is not configured.', 503, 'host_not_configured'); await plane.driver.removeAddress({ ...context, address }); detachPrimary(plane, address); const state = domainState(plane); model(plane).removeRoute(state, address.id); save(plane, state); if (state.domainZones.find(zone => zone.id === address.zoneId)?.dnsMode === 'managed') await plane.driver.publishDNS(context); return { removed: true };
}

function detachPrimary(plane, address) {
 const app = plane.store.get('application', address.routeId || address.destination?.appId); if (!app || app.hostname !== address.name) return;
 const alternate = plane.store.list('domainAddress').find(item => item.id !== address.id && item.destination?.appId === app.id && item.liveStatus?.label === 'Connected');
 plane.store.put('application', { ...app, hostname: alternate?.name || null, configRevision: app.configRevision + 1 }); const release = plane.store.get('release', app.activeReleaseId); if (release) plane.store.put('release', { ...release, url: alternate ? 'https://' + alternate.name : null, serving: alternate ? 'https_proxy' : 'private_only' });
}

/* Every application receives a reserved default address under the first known
 * zone. The draft stays unassigned until the owner publishes it, so a missing
 * DNS record can never break a deployment. */
export function syncDefaultAddress(plane, app) {
  try {
    const state = domainState(plane), kernel = model(plane);
    if (!app || state.domainZones.length === 0 && !plane.options.serverIP) return null;
    let zone = state.domainZones.filter(item => item.name).sort((a, b) => a.name.length - b.name.length)[0];
    let builtin = false;
    if (!zone && plane.options.serverIP) {
      const name = builtinZoneName(plane.options.serverIP);
      try { zone = kernel.addZone(state, { name, dnsMode: 'external', destination: { kind: 'none' } }); } catch { zone = state.domainZones.find(item => item.name === name); }
      if (zone) { zone.builtin = true; builtin = true; }
    }
    if (!zone) return null;
    const base = String(app.name || 'application').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'app';
    let hostname;
    try { hostname = kernel.hostname(`${base}.${zone.name}`); } catch { return null; }
    if (state.domains.some(address => address.destination?.appId === app.id || (address.automatic && address.name === hostname))) return null;
    for (let attempt = 0; attempt < 5; attempt++) {
      const label = attempt ? `${base}-${attempt + 1}` : base;
      try { hostname = kernel.hostname(`${label}.${zone.name}`); } catch { return null; }
      if (state.domains.some(address => address.name === hostname && !(address.automatic && address.destination?.kind === 'none'))) continue;
      const existing = state.domains.find(address => address.name === hostname);
      if (existing) return existing;
      const address = kernel.attachHostname(state, hostname, { kind: 'none' }, { automatic: true });
      address.zoneId = zone.id;
      address.liveStatus = { label: 'Needs setup', tone: 'amber', dnsReady: false, hint: builtin ? 'The built-in IP address zone resolves automatically. Assign the application as its destination, then publish to verify HTTPS.' : zone.dnsMode === 'managed' ? 'The default address was reserved with a DNS record. Assign the application as its destination, then publish to verify HTTPS.' : 'Point this hostname at the VPS at your DNS provider, assign the application as its destination, then publish to verify HTTPS.' };
      address.certificate = { state: 'pending' };
      if (zone.dnsMode === 'managed' && !builtin && plane.options.serverIP) {
        try { kernel.saveRecord(state, { zoneId: zone.id, type: 'A', name: kernel.relative(zone, hostname), value: plane.options.serverIP, ttl: 3600, origin: 'application' }); } catch { /* The record may already exist; the reserved address draft remains. */ }
      }
      save(plane, state);
      plane.store.audit({ id: 'system' }, 'domain.default.attach', app.id);
      return address;
    }
    return null;
  } catch { return null; }
}
