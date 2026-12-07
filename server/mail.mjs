import { randomBytes, createHash } from 'node:crypto';
import { resolve4, resolveMx, resolveTxt, reverse } from 'node:dns/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ensure, owner } from './security.mjs';

export const MAIL_LIMITS = Object.freeze({ attachmentBytes: 10 * 1024 * 1024, textBytes: 1024 * 1024, recipients: 50 });
export const bindingVariableKeys = binding => binding.kind === 'mailbox' ? ['_HOST', '_PORT', '_SECURE', '_USER', '_PASSWORD', '_CONFIG'].map(suffix => binding.variable + suffix) : [binding.variable, binding.variable + '_CONFIG', binding.variable + '_URL'];
export function mailHostname(value) { ensure(typeof value === 'string' && value.length <= 253 && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value), 'Use a complete lowercase mail hostname, such as mail.example.com.'); return value; }
export function mailAddress(value, catchall = false) { ensure(typeof value === 'string' && value.length <= 254, 'Use a complete email address.'); const [local, domain, extra] = value.toLowerCase().split('@'); ensure(extra === undefined && typeof domain === 'string' && (local === '' && catchall || /^[a-z0-9][a-z0-9._+-]{0,63}$/.test(local)) && !/[.]$|[.][.]/.test(local), 'Use a mailbox name with letters, numbers, dots, underscores, plus or hyphen.'); mailHostname(domain); return local + '@' + domain; }
const safeMailbox = ({ passwordRef, appliedPasswordRef, hashRef, ...value }) => value;
const safeService = record => { const { relayPasswordRef, ...value } = record || {}; return { ...value, relayPasswordConfigured: !!relayPasswordRef }; };
const password = value => { ensure(typeof value === 'string' && value.length >= 16 && value.length <= 128 && !/[\r\n\x00|]/.test(value), 'Use a mailbox password of 16–128 characters, without line breaks or pipes.'); return value; };
const quota = value => { const bytes = Number(value ?? 5 * 1024 * 1024 * 1024); ensure(Number.isSafeInteger(bytes) && bytes >= 10 * 1024 * 1024 && bytes <= 1024 ** 4, 'Choose a quota between 10 MiB and 1 TiB.'); return bytes; };
function validateAliases(aliases, mailboxes) {
  const map = new Map(aliases.filter(item => !item.disabled).map(item => [item.address, item.destination])), accounts = new Set(mailboxes.filter(box => !box.disabled).map(box => box.address));
  const route = address => accounts.has(address) ? null : map.has(address) ? address : map.has('@' + address.split('@')[1]) ? '@' + address.split('@')[1] : null;
  for (const source of map.keys()) { const seen = new Set([source]); let next = route(map.get(source)); while (next) { ensure(!seen.has(next), 'This forwarder would create an email routing loop, including its catch-all.'); seen.add(next); next = route(map.get(next)); } }
}
function zoneFor(plane, id) { const zone = plane.store.get('domainZone', id); ensure(zone, 'Choose an existing domain.', 404); return zone; }
function mailboxFor(plane, id, ready = false) { const mailbox = plane.store.get('mailbox', id); ensure(mailbox, 'Mailbox not found.', 404); if (ready) ensure(mailbox.state === 'ready' && !mailbox.disabled && mailbox.appliedPasswordRef === mailbox.passwordRef, 'Wait for this mailbox configuration to finish.', 409, 'mail_not_ready'); return mailbox; }
function queue(plane, actor, key) { return plane.enqueue(actor, 'mail.reconcile', { id: 'mail', projectId: null }, {}, key, 'apps:write'); }

export function mailEnvironment(plane, mailbox) {
  const service = plane.store.get('setting', 'mail');
  ensure(service?.state === 'ready' && mailbox?.state === 'ready' && !mailbox.disabled && mailbox.passwordRef === mailbox.appliedPasswordRef, 'The bound mailbox is not ready. Configure Email and wait for its server operation.', 409, 'dependency_not_ready');
  return { host: service.hostname, port: 465, secure: true, auth: { user: mailbox.address, pass: plane.store.reveal(mailbox.passwordRef) } };
}

export function mailDNSProposal(plane, zone) {
  const service = plane.store.get('setting', 'mail'); ensure(service?.hostname, 'Configure the mail service first.', 409);
  const entries = [], host = service.hostname, ip = plane.options.serverIP;
  if (host === zone.name || host.endsWith('.' + zone.name)) entries.push({ type: 'A', name: host === zone.name ? '@' : host.slice(0, -zone.name.length - 1), value: ip, ttl: 3600 });
  entries.push({ type: 'MX', name: '@', priority: 10, value: host, ttl: 3600 });
  if (!service.relayHost) entries.push({ type: 'TXT', name: '@', value: 'v=spf1 mx -all', ttl: 3600 });
  const dkim = plane.store.get('mailDkim', zone.id);
  if (dkim?.value) entries.push({ type: 'TXT', name: dkim.selector + '._domainkey', value: dkim.value, ttl: 3600 });
  entries.push({ type: 'TXT', name: '_dmarc', value: 'v=DMARC1; p=none', ttl: 3600 });
  const records = plane.store.list('dnsRecord').filter(item => item.zoneId === zone.id);
  return { zoneId: zone.id, dnsMode: zone.dnsMode, external: zone.dnsMode !== 'managed', relaySPFRequired: !!service.relayHost, records: entries.map(entry => {
    const same = records.some(record => record.name === entry.name && record.type === entry.type && record.value === entry.value && (record.priority || 0) === (entry.priority || 0));
    const conflict = !same && records.some(record => record.name === entry.name && (record.type === 'CNAME' || record.type === entry.type && (entry.type !== 'TXT' || entry.name !== '@' || /^v=spf1/i.test(record.value))));
    return { ...entry, status: same ? 'present' : conflict ? 'conflict' : 'add' };
  }) };
}

export async function checkMailDNS(plane, zoneId) {
  const zone = zoneFor(plane, zoneId), service = plane.store.get('setting', 'mail'); ensure(service?.hostname, 'Configure Email first.', 409);
  const txt = async name => { try { return (await (plane.options.resolveTxt || resolveTxt)(name)).map(parts => parts.join('')); } catch { return []; } };
  let mx = [], addresses = [], ptr = [];
  try { mx = await (plane.options.resolveMx || resolveMx)(zone.name); } catch {}
  try { addresses = await (plane.options.resolve4 || resolve4)(service.hostname); } catch {}
  try { ptr = await (plane.options.reverseDNS || reverse)(plane.options.serverIP); } catch {}
  const spf = await txt(zone.name), dmarc = await txt('_dmarc.' + zone.name), dkim = plane.store.get('mailDkim', zone.id);
  const publicKey = dkim ? await txt(dkim.selector + '._domainkey.' + zone.name) : [];
  const normalized = value => value.replace(/\s/g, '').replace(/;$/, '');
  const checks = { mx: mx.some(record => record.exchange.toLowerCase().replace(/\.$/, '') === service.hostname), hostAddress: addresses.includes(plane.options.serverIP), spfRecordPresent: spf.some(value => /^v=spf1\b/i.test(value)), spfPolicyEvaluated: false, dkim: !!dkim && publicKey.some(value => normalized(value) === normalized(dkim.value)), dmarcRecordPresent: dmarc.some(value => /^v=DMARC1;/i.test(value)), reverseDNS: ptr.some(value => value.toLowerCase().replace(/\.$/, '') === service.hostname), externalDeliveryVerified: false, checkedAt: new Date().toISOString() };
  plane.store.put('mailDNS', { id: zoneId, ...checks }); return checks;
}

function cleanMessage(plane, mailbox, input, draft = false) {
  const addresses = value => { const values = Array.isArray(value) ? value : String(value || '').split(',').map(item => item.trim()).filter(Boolean); ensure(values.length <= 50, 'Use at most 50 recipients.'); return values.map(value => mailAddress(value)); };
  const to = addresses(input.to), cc = addresses(input.cc), bcc = addresses(input.bcc);
  ensure(to.length + cc.length + bcc.length <= 50 && (draft || to.length + cc.length + bcc.length), 'Choose between one and 50 recipients.');
  ensure(typeof (input.subject || '') === 'string' && (input.subject || '').length <= 300 && !/[\r\n]/.test(input.subject || ''), 'Use a subject of up to 300 characters without line breaks.');
  ensure(typeof (input.text || '') === 'string' && Buffer.byteLength(input.text || '') <= MAIL_LIMITS.textBytes, 'Message text exceeds 1 MiB.');
  ensure(Array.isArray(input.attachmentIds || []) && (input.attachmentIds || []).length <= 10, 'Choose at most ten attachments.');
  let bytes = 0; const attachments = (input.attachmentIds || []).map(id => { const item = plane.store.get('mailUpload', id); ensure(item?.mailboxId === mailbox.id && Date.parse(item.expiresAt) > Date.now(), 'This attachment is missing, expired or belongs to another mailbox.', 409); bytes += item.bytes; return { filename: item.filename, type: item.type, content: plane.store.reveal(item.contentRef) }; });
  ensure(bytes <= MAIL_LIMITS.attachmentBytes, 'Attachments exceed 10 MiB.');
  return { to, cc, bcc, subject: input.subject || '', text: input.text || '', attachments, draft, messageId: '<' + randomBytes(24).toString('hex') + '@' + mailbox.address.split('@')[1] + '>' };
}

export async function mailOperations(plane, actor, method, parts, input, context) {
  if (parts[0] !== 'email') return null; owner(actor);
  const [, resource, id, action] = parts, result = (body, status = 200) => ({ body, status }), key = context.idempotencyKey;
  if (!['GET', 'HEAD'].includes(method)) ensure(key && /^[\w.:/-]{8,160}$/.test(key), 'Provide a unique Idempotency-Key header.', 428, 'idempotency_required');
  if (!resource && method === 'GET') return result({ service: safeService(plane.store.get('setting', 'mail')), mailboxes: plane.store.list('mailbox').map(safeMailbox), aliases: plane.store.list('mailAlias'), dns: plane.store.list('mailDNS') });
  if (resource === 'configure' && method === 'POST') {
    const current = plane.store.get('setting', 'mail'), hostname = mailHostname(input.hostname);
    ensure(!current?.hostname || current.hostname === hostname, 'Changing the mail hostname requires a separate migration. Existing mail settings were preserved.', 409);
    ensure(!plane.store.list('application').some(app => app.hostname === hostname) && !plane.store.list('domainAddress').some(item => item.name === hostname && item.destination?.kind !== 'none'), 'Choose a dedicated mail hostname that is not serving an application.', 409);
    let relayHost = '', relayPort = 587, relayUser = '', relayPasswordRef;
    if (input.relayHost) { relayHost = mailHostname(input.relayHost); relayPort = Number(input.relayPort || 587); ensure([465, 587, 2525].includes(relayPort), 'Use relay port 465, 587 or 2525.'); relayUser = String(input.relayUser || ''); ensure(relayUser && relayUser.length <= 200 && !/[\s:\x00-\x1f]/.test(relayUser), 'Use a relay username without whitespace or colons.'); if (input.relayPassword) ensure(!/\s/.test(input.relayPassword), 'Use a relay password without whitespace.'); relayPasswordRef = input.relayPassword ? plane.store.secret(password(input.relayPassword)) : current?.relayPasswordRef; ensure(relayPasswordRef && (input.relayPassword || current?.relayHost === relayHost && current?.relayUser === relayUser), 'Provide the relay password for this provider.'); }
    plane.store.put('setting', { ...current, id: 'mail', hostname, relayHost, relayPort, relayUser, relayPasswordRef, revision: (current?.revision || 0) + 1, state: 'pending' });
    plane.store.audit(actor, 'mail.configure', 'mail'); return result({ service: safeService(plane.store.get('setting', 'mail')), operation: queue(plane, actor, key) }, 202);
  }
  if (resource === 'reconcile' && method === 'POST') return result(queue(plane, actor, key), 202);
  if (resource === 'domains') {
    const zone = zoneFor(plane, id);
    if (action === 'records' && method === 'GET') return result(mailDNSProposal(plane, zone));
    if (action === 'check' && method === 'POST') return result(await checkMailDNS(plane, id));
    if (action === 'records' && method === 'POST') {
      const proposal = mailDNSProposal(plane, zone); ensure(!proposal.external, 'Apply these records at the external DNS provider.', 409);
      ensure(input.review === true, 'Review the mail DNS records before applying them.', 409);
      const selected = proposal.records.filter(record => record.status === 'add');
      for (const record of selected) { const { status, ...value } = record; await plane.dispatch(actor, 'POST', '/domains/' + zone.id + '/records', value, { ...context, idempotencyKey: key + ':' + createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12) }); }
      return result({ added: selected.length, conflicts: proposal.records.filter(record => record.status === 'conflict'), preservedExistingRecords: true });
    }
  }
  if (resource === 'aliases') {
    if (!id && method === 'POST') {
      const zone = zoneFor(plane, input.zoneId), address = mailAddress(input.address, true), destination = mailAddress(input.destination);
      ensure(address.split('@')[1] === zone.name && address !== destination, 'Choose a source address in this domain and a different destination.');
      ensure(!plane.store.list('mailbox').some(item => item.address === address) && !plane.store.list('mailAlias').some(item => item.address === address && !item.disabled), 'This address is already a mailbox or forwarder.', 409);
      ensure(plane.store.get('setting', 'mail')?.hostname, 'Configure the mail service first.', 409);
      validateAliases([...plane.store.list('mailAlias'), { address, destination }], plane.store.list('mailbox'));
      const alias = plane.store.create('mailAlias', { zoneId: zone.id, address, destination, disabled: false, state: 'pending' }); return result({ alias, operation: queue(plane, actor, key) }, 202);
    }
    if (id && method === 'DELETE') { const alias = plane.store.get('mailAlias', id); ensure(alias, 'Forwarder not found.', 404); validateAliases(plane.store.list('mailAlias').map(item => item.id === id ? { ...item, disabled: true } : item), plane.store.list('mailbox')); plane.store.put('mailAlias', { ...alias, disabled: true, state: 'pending' }); return result(queue(plane, actor, key), 202); }
  }
  if (resource === 'mailboxes') {
    if (!id && method === 'POST') {
      const zone = zoneFor(plane, input.zoneId); plane.resource(actor, 'project', input.projectId, 'apps:write');
      ensure(plane.store.get('setting', 'mail')?.hostname, 'Configure the shared mail hostname first.', 409);
      const address = mailAddress(input.address); ensure(address.split('@')[1] === zone.name, 'Use an address in this domain.');
      ensure(!plane.store.list('mailbox').some(item => item.address === address) && !plane.store.list('mailAlias').some(item => item.address === address && !item.disabled), 'This email address already exists.', 409);
      ensure(plane.store.list('mailbox').length < 500, 'This server has reached its managed mailbox limit.', 409);
      const mailbox = plane.store.create('mailbox', { zoneId: zone.id, projectId: input.projectId, address, passwordRef: plane.store.secret(password(input.password)), quotaBytes: quota(input.quotaBytes), disabled: false, state: 'pending' });
      plane.store.audit(actor, 'mailbox.create', mailbox.id); return result({ mailbox: safeMailbox(mailbox), operation: queue(plane, actor, key) }, 202);
    }
    const mailbox = mailboxFor(plane, id);
    if (!action && method === 'PUT') {
      const changed = { ...mailbox, ...(input.password ? { passwordRef: plane.store.secret(password(input.password)) } : {}), ...(input.quotaBytes !== undefined ? { quotaBytes: quota(input.quotaBytes) } : {}), ...(typeof input.disabled === 'boolean' ? { disabled: input.disabled } : {}), state: 'pending' };
      validateAliases(plane.store.list('mailAlias'), plane.store.list('mailbox').map(box => box.id === id ? changed : box));
      plane.store.put('mailbox', changed);
      for (const app of plane.store.list('application').filter(app => app.bindings.some(binding => binding.kind === 'mailbox' && binding.resourceId === id))) plane.store.put('application', { ...app, configRevision: app.configRevision + 1 });
      plane.store.audit(actor, 'mailbox.configure', id); return result(queue(plane, actor, key), 202);
    }
    if (action === 'binding' && method === 'POST') {
      mailboxFor(plane, id, true); const app = plane.resource(actor, 'application', input.appId, 'apps:write'); ensure(app.projectId === mailbox.projectId, 'Choose an application in this mailbox’s project.');
      const prefix = input.prefix || 'SMTP'; ensure(/^[A-Z][A-Z0-9_]{0,40}$/.test(prefix), 'Use an uppercase SMTP variable prefix.');
      const keys = bindingVariableKeys({ kind: 'mailbox', variable: prefix });
      ensure(!app.env.some(entry => keys.includes(entry.key)) && !app.bindings.some(binding => !(binding.kind === 'mailbox' && binding.variable === prefix) && bindingVariableKeys(binding).some(key => keys.includes(key))), 'Remove colliding environment values or choose a different SMTP prefix before binding.', 409);
      plane.store.put('application', { ...app, bindings: [...app.bindings.filter(item => item.variable !== prefix), { kind: 'mailbox', resourceId: id, variable: prefix }], configRevision: app.configRevision + 1 }); plane.store.audit(actor, 'mailbox.bind', app.id); return result({ bound: true, redeployRequired: true });
    }
    if (action === 'credentials' && method === 'POST') { const config = mailEnvironment(plane, mailbox); plane.store.audit(actor, 'mailbox.credentials', id); return result({ host: config.host, smtpPort: 465, submissionPort: 587, imapPort: 993, username: mailbox.address, password: config.auth.pass, tls: true }); }
    if (action === 'uploads' && method === 'POST') {
      mailboxFor(plane, id, true); const raw = context.raw; ensure(raw?.length && raw.length <= MAIL_LIMITS.attachmentBytes, 'Choose an attachment no larger than 10 MiB.', 413);
      const filename = context.filename; ensure(typeof filename === 'string' && filename.length <= 180 && filename && !/[\x00-\x1f\x7f/\\]/.test(filename), 'Invalid attachment filename.');
      for (const expired of plane.store.list('mailUpload').filter(item => Date.parse(item.expiresAt) < Date.now())) { plane.store.forget(expired.contentRef); plane.store.remove('mailUpload', expired.id); }
      ensure(plane.store.list('mailUpload').filter(item => item.mailboxId === id).length < 20, 'This mailbox has too many pending attachments.', 409);
      const type = context.contentType?.split(';')[0] || 'application/octet-stream'; ensure(/^[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+$/.test(type), 'Invalid content type.');
      const upload = plane.store.create('mailUpload', { mailboxId: id, filename, type, bytes: raw.length, contentRef: plane.store.secret(raw.toString('base64')), expiresAt: new Date(Date.now() + 86400_000).toISOString() }); const { contentRef, ...safe } = upload; return result(safe, 201);
    }
    mailboxFor(plane, id, true); ensure(plane.driver?.mailClient, 'The mail execution adapter is unavailable.', 503, 'host_not_configured');
    if (['send', 'draft'].includes(action) && method === 'POST') {
      const message = cleanMessage(plane, mailbox, input, action === 'draft'), messageRef = plane.store.secret(JSON.stringify(message));
      const operation = plane.enqueue(actor, 'mail.' + action, mailbox, { mailboxId: id, messageRef, attachmentIds: input.attachmentIds || [] }, key, 'apps:write'); return result(operation, 202);
    }
    const query = context.query || new URLSearchParams(), request = { folder: query.get('folder') || input.folder || 'INBOX', uid: Number(query.get('uid') || input.uid || 0), uidValidity: query.get('validity') || input.uidValidity };
    let operation;
    if (action === 'folders' && method === 'GET') operation = { action: 'folders' };
    else if (action === 'folders' && method === 'POST') operation = { action: 'folder-create', folder: input.name };
    else if (action === 'messages' && method === 'GET') operation = { action: 'list', folder: request.folder, search: query.get('search') || '', starred: query.get('starred') === '1' };
    else if (action === 'message' && method === 'GET') operation = { ...request, action: 'get' };
    else if (action === 'message' && method === 'PUT') operation = input.destination ? { ...request, action: 'move', destination: input.destination } : { ...request, action: 'flags', ...(input.seen !== undefined ? { seen: input.seen } : {}), ...(input.starred !== undefined ? { starred: input.starred } : {}) };
    else if (action === 'attachment' && method === 'GET') operation = { ...request, action: 'attachment', part: Number(query.get('part')) };
    if (operation) {
      const response = await plane.driver.mailClient({ store: plane.store, mailbox, request: operation, log() {}, options: plane.options });
      if (operation.action === 'attachment') { const directory = join(plane.store.directory, 'mail-downloads'); await mkdir(directory, { recursive: true, mode: 0o700 }); const file = join(directory, randomBytes(24).toString('hex')); await writeFile(file, Buffer.from(response.content, 'base64'), { mode: 0o600 }); return { status: 200, file, cleanup: true, filename: response.filename, type: response.type }; }
      return result(response);
    }
  }
  return null;
}
