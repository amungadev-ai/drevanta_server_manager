/* One-click managed services: hardened containers on the private network with
 * persistent volumes, loopback ports, optional published HTTPS hostnames and
 * an uninstall path. Engines such as MySQL/PostgreSQL live in Databases, and
 * admin tools open from there — this catalogue never duplicates them. */
import { randomBytes } from 'node:crypto';
import { ensure, owner, Problem } from './security.mjs';

const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export const CATALOG = [
  { id: 'redis', label: 'Redis', icon: 'database', description: 'Cache, sessions and queues for your applications on the private network.', image: 'redis:7-alpine', port: 6379, dataPath: '/data', memory: '256m', probe: { kind: 'exec' }, secret: true, connection: 'redis://drevanta-redis:6379 — use the managed password (AUTH) from your application.' },
  { id: 'n8n', label: 'n8n', icon: 'webhook', description: 'Workflow automation with a visual editor, webhooks and 400+ integrations.', image: 'docker.n8n.io/n8nio/n8n:1', port: 5678, dataPath: '/home/node/.n8n', memory: '512m', probe: { kind: 'http', path: '/healthz' }, encryptionKey: true, connection: 'Web UI on its published port; webhooks use the attached hostname.' },
  { id: 'uptime-kuma', label: 'Uptime Kuma', icon: 'activity', description: 'Self-hosted status page and uptime monitors for your sites and services.', image: 'louislam/uptime-kuma:1', port: 3001, dataPath: '/app/data', memory: '384m', probe: { kind: 'http', path: '/' }, connection: 'Web UI on its published port; create the admin user on first open.' },
];

export function catalogEntry(id) { return CATALOG.find(item => item.id === id) || null; }

function safeService(service) {
  const { credentialRef, ...safe } = service;
  return { ...safe, hasCredential: !!credentialRef, connection: catalogEntry(service.catalogId)?.connection || '' };
}

export async function runServiceOperation(plane, context) {
  const job = context.job, service = plane.store.get('service', job.resourceId);
  ensure(service, 'The service record is no longer present.', 404);
  const driver = plane.driver, entry = catalogEntry(service.catalogId) || {};
  if (job.type === 'service.install') {
    ensure(driver?.installService, 'The service host adapter is not enabled. Configure the host worker and agent before installing services.', 503, 'host_not_configured');
    const observed = await driver.installService({ ...context, service, entry });
    plane.store.put('service', { ...plane.store.get('service', service.id), state: 'ready', ...observed, lastError: null });
    context.log(service.name + ' is running on the private network as drevanta-' + entry.id + '.');
    return observed;
  }
  if (job.type === 'service.stop' || job.type === 'service.start') {
    ensure(driver?.serviceLifecycle, 'The service host adapter is not enabled.', 503, 'host_not_configured');
    const observed = await driver.serviceLifecycle({ ...context, service, entry });
    plane.store.put('service', { ...plane.store.get('service', service.id), state: observed.state === 'running' ? 'ready' : 'stopped', lastError: null });
    return observed;
  }
  if (job.type === 'service.uninstall') {
    ensure(driver?.serviceUninstall, 'The service host adapter is not enabled.', 503, 'host_not_configured');
    await driver.serviceUninstall({ ...context, service, entry });
    plane.store.remove('service', service.id);
    if (service.credentialRef) plane.store.forget(service.credentialRef);
    context.log(service.name + ' was removed. Its data volume was kept — delete it manually if it is no longer needed.');
    return { removed: true };
  }
  if (job.type === 'service.publish') {
    ensure(driver?.servicePublish, 'The service publishing adapter is not enabled.', 503, 'host_not_configured');
    const hostname = job.input.hostname || null;
    if (service.hostname && service.hostname !== hostname) await driver.serviceUnpublish({ ...context, service, entry });
    if (!hostname) { plane.store.put('service', { ...plane.store.get('service', service.id), hostname: null, url: null }); return { detached: true }; }
    const published = await driver.servicePublish({ ...context, service, entry, hostname });
    plane.store.put('service', { ...plane.store.get('service', service.id), hostname, url: published.url, ssl: true, lastError: null });
    context.log(service.name + ' is published at ' + published.url + ' with a verified certificate.');
    return published;
  }
  throw new Problem(400, 'Unsupported service operation.');
}

export async function serviceOperations(plane, actor, method, parts, input, context) {
  const [collection, id, action] = parts, result = (body, status = 200) => ({ body, status });
  if (collection !== 'services') return null;
  owner(actor);
  if (!['GET', 'HEAD'].includes(method)) ensure(context.idempotencyKey && /^[\w.:/-]{8,160}$/.test(context.idempotencyKey), 'Provide a unique Idempotency-Key header.', 428, 'idempotency_required');
  if (!id && method === 'GET') {
    const catalog = CATALOG.map(entry => { const { image, dataPath, probe, ...publicEntry } = entry; return publicEntry; });
    return result({ catalog, installed: plane.store.list('service').map(safeService) });
  }
  if (!id) return null;
  if (method === 'POST' && !action) {
    const entry = catalogEntry(id);
    ensure(entry, 'Choose a service from the catalogue.', 404);
    ensure(!plane.store.list('service').some(service => service.catalogId === id), 'This service is already installed. Manage it below.', 409);
    ensure(plane.driver?.installService, 'The service host adapter is not enabled.', 503, 'host_not_configured');
    const credentialRef = entry.secret || entry.encryptionKey ? plane.store.secret(randomBytes(32).toString('base64url')) : null;
    const service = plane.store.create('service', { catalogId: id, name: entry.label, state: 'pending', hostname: null, url: null, container: null, port: entry.port, credentialRef, lastError: null, createdAt: new Date().toISOString() });
    plane.store.audit(actor, 'service.install', service.id);
    return result({ service: safeService(service), operation: plane.enqueue(actor, 'service.install', { id: service.id, projectId: null }, { catalogId: id }, context.idempotencyKey, 'apps:write') }, 202);
  }
  const service = plane.store.get('service', id);
  ensure(service, 'Service not found.', 404);
  const busy = () => plane.store.list('operation').some(item => item.resourceId === service.id && !['succeeded', 'failed', 'canceled', 'blocked', 'recovery_required'].includes(item.state));
  if (['stop', 'start'].includes(action) && method === 'POST') { ensure(!busy(), 'Wait for queued or running service operations first.', 409); return result(plane.enqueue(actor, 'service.' + action, { id: service.id, projectId: null }, {}, context.idempotencyKey, 'apps:write'), 202); }
  if (action === 'credentials' && method === 'POST') { ensure(service.credentialRef, 'This service has no managed credential.', 409); ensure(service.state === 'ready', 'Install the service before reading its credentials.', 409); plane.store.audit(actor, 'service.credentials.read', service.id); return result({ credential: plane.store.reveal(service.credentialRef), connection: catalogEntry(service.catalogId)?.connection || '' }); }
  if (action === 'publish' && method === 'PUT') {
    ensure(!busy(), 'Wait for queued or running service operations first.', 409);
    let hostname = null;
    if (input.hostname) { ensure(HOSTNAME.test(input.hostname), 'Enter a valid hostname.'); ensure(!plane.store.list('service').some(item => item.id !== service.id && item.hostname === input.hostname) && !plane.store.list('website').some(item => item.hostname === input.hostname), 'That hostname is already published.', 409); hostname = input.hostname.toLowerCase(); }
    return result(plane.enqueue(actor, 'service.publish', { id: service.id, projectId: null }, { hostname }, context.idempotencyKey, 'apps:write'), 202);
  }
  if (!action && method === 'DELETE') {
    ensure(context.query?.get('confirm') === service.name, 'Type the exact service name to confirm uninstallation. Nothing was removed.', 409, 'confirm_required');
    ensure(!busy(), 'Wait for queued or running service operations first.', 409);
    ensure(plane.driver?.serviceUninstall, 'The service host adapter is not enabled. The service was not removed.', 503, 'host_not_configured');
    plane.store.audit(actor, 'service.uninstall', service.id);
    return result(plane.enqueue(actor, 'service.uninstall', { id: service.id, projectId: null }, {}, context.idempotencyKey, 'apps:write'), 202);
  }
  return null;
}
