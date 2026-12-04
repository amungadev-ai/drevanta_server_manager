/* Drevanta Mail: an owner-configured mailbox (any standard IMAP/SMTP server)
 * read and written with zero-dependency protocol clients, plus the mail DNS
 * records a managed zone needs so a domain can carry email. */
import { createConnection } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { generateKeyPairSync } from 'node:crypto';
import { domainState, model, save } from './domains.mjs';
import { ensure, owner, Problem } from './security.mjs';

class LineSocket {
  constructor(socket) { this.socket = socket; this.buffer = ''; this.waiters = []; socket.setEncoding('utf8'); socket.on('data', chunk => { this.buffer += chunk; this.drain(); }); socket.on('error', () => this.fail()); socket.on('close', () => this.fail()); }
  fail() { const pending = this.waiters.splice(0); for (const waiter of pending) waiter.reject(waiter.error || new Problem(502, 'The mailbox server closed the connection.', 'mailbox_connection_failed')); }
  drain() {
    for (let index = this.waiters.length - 1; index >= 0; index--) {
      const waiter = this.waiters[index];
      if (waiter.bytes !== undefined) { if (this.buffer.length < waiter.bytes) continue; const data = this.buffer.slice(0, waiter.bytes); this.buffer = this.buffer.slice(waiter.bytes); this.waiters.splice(index, 1); clearTimeout(waiter.timer); waiter.resolve(data); continue; }
      const position = this.buffer.indexOf('\r\n'); if (position < 0) continue;
      const line = this.buffer.slice(0, position); this.buffer = this.buffer.slice(position + 2); this.waiters.splice(index, 1); clearTimeout(waiter.timer); waiter.resolve(line);
    }
  }
  arm(waiter, timeout, error) { const timer = setTimeout(() => { const position = this.waiters.indexOf(waiter); if (position >= 0) { this.waiters.splice(position, 1); waiter.reject(error || new Problem(504, 'The mailbox server did not respond in time.', 'mailbox_timeout')); } }, timeout); waiter.timer = timer; this.waiters.push(waiter); this.drain(); }
  readLine(timeout = 15000, error) { return new Promise((resolve, reject) => this.arm({ resolve, reject, error }, timeout, error)); }
  readBytes(count, timeout = 20000) { return new Promise((resolve, reject) => { const waiter = { resolve, reject, bytes: count }; this.arm(waiter, timeout); this.drain(); }); }
  write(value) { return new Promise((resolve, reject) => this.socket.write(value, 'utf8', error => error ? reject(error) : resolve())); }
  end() { try { this.socket.end(); } catch {} }
}

async function openSocket(host, port, secure, timeout = 15000) {
  const socket = secure ? tlsConnect({ host, port, servername: host }) : createConnection({ host, port });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.destroy(); reject(new Problem(504, `Could not reach ${host}:${port} in time.`, 'mailbox_timeout')); }, timeout);
    socket.once(secure ? 'secureConnect' : 'connect', () => { clearTimeout(timer); resolve(new LineSocket(socket)); });
    socket.once('error', error => { clearTimeout(timer); reject(new Problem(502, `The mailbox server connection failed: ${error.message}`, 'mailbox_connection_failed')); });
  });
}

const escapeString = value => '"' + String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
export const decodeWords = value => {
  if (!value) return '';
  return String(value).replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (_, charset, encoding, data) => {
    try {
      if (/^b$/i.test(encoding)) return Buffer.from(data, 'base64').toString('utf8');
      return decodeURIComponent(String(data).replace(/_/g, '%20').replace(/=([0-9a-fA-F]{2})/g, '%$1'));
    } catch { return data; }
  });
};
export const splitAddressList = value => String(value || '').split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(entry => entry.trim()).filter(Boolean);

/* Walk a raw IMAP response containing inline literals and return the FETCH
 * blocks with their captured literal payloads. */
export function parseFetchBlocks(raw) {
  const blocks = [];
  const finder = /\* \d+ FETCH \(/g;
  let match;
  while ((match = finder.exec(raw))) {
    let index = match.index + match[0].length, depth = 1, literals = [], token = '';
    while (index < raw.length && depth > 0) {
      const character = raw[index];
      if (character === '{') {
        const literal = /^\{(\d+)\}\r\n/.exec(raw.slice(index));
        if (literal) { literals.push({ token: token.trim(), value: raw.slice(index + literal[0].length, index + literal[0].length + Number(literal[1])) }); index += literal[0].length + Number(literal[1]); token = ''; continue; }
      }
      if (character === '(') depth++;
      if (character === ')') { depth--; if (depth === 0) break; }
      token += character;
      index++;
    }
    blocks.push({ header: raw.slice(match.index, index + 1), literals });
  }
  return blocks;
}
const headerValue = (text, name) => decodeWords((new RegExp(`^${name}:\\s*([^\\r\\n]*(?:\\r\\n[ \\t][^\\r\\n]*)*)`, 'im').exec(text)?.[1] || '').trim());

export class ImapClient {
  constructor(config) { this.config = config; this.tag = 0; }
  async open() { this.socket = await openSocket(this.config.host, Number(this.config.port) || 993, this.config.secure !== false); const greeting = await this.socket.readLine(); ensure(!/^BYE|^\* BYE/i.test(greeting), 'The IMAP server refused the connection.', 502, 'mailbox_connection_failed'); }
  async command(body, { timeout = 20000 } = {}) {
    const tag = `D${++this.tag}`;
    await this.socket.write(`${tag} ${body}\r\n`);
    let raw = '';
    for (;;) {
      let line = await this.socket.readLine(timeout);
      raw += line + '\r\n';
      while (/\{(\d+)\}$/.test(line)) {
        const bytes = await this.socket.readBytes(Number(/\{(\d+)\}$/.exec(line)[1]), timeout);
        raw += bytes;
        line = await this.socket.readLine(timeout);
        raw += line + '\r\n';
      }
      if (line.startsWith(tag)) return { line, raw };
    }
  }
  async login() {
    const status = await this.command(`LOGIN ${escapeString(this.config.user)} ${escapeString(this.config.password)}`);
    ensure(!/ BAD | NO /i.test(' ' + status.line + ' '), 'The IMAP server rejected these credentials.', 401, 'mailbox_credentials_rejected');
    return status;
  }
  async folders() {
    const status = await this.command('LIST "" "*"');
    const result = [];
    for (const match of status.raw.matchAll(/\* LIST \(([^)]*)\) (?:"([^"]*)"|(\S+)) (?:"([^"]*)"|(\S+))/g)) {
      const name = match[4] !== undefined ? match[4] : match[5] || '';
      const separator = match[2] !== undefined ? match[2] : match[3] || '';
      if (!name) continue;
      result.push({ name: separator && name.endsWith(separator) ? name.slice(0, -separator.length) : name, selectable: !/\\Noselect/i.test(match[1]) });
    }
    return result;
  }
  async examine(folder) {
    const status = await this.command(`EXAMINE ${escapeString(folder || 'INBOX')}`);
    ensure(!/ BAD | NO /i.test(' ' + status.line + ' '), 'That mail folder could not be opened.', 400, 'mailbox_folder_unavailable');
    return { exists: Number(/(\d+) EXISTS/.exec(status.raw)?.[1] || 0), unseen: Number(/UNSEEN (\d+)/.exec(status.raw)?.[1] || 0) };
  }
  async search(folder, query, limit = 30) {
    await this.examine(folder);
    const status = await this.command(query ? `UID SEARCH TEXT ${escapeString(query)}` : 'UID SEARCH ALL');
    ensure(!/ BAD | NO /i.test(' ' + status.line + ' '), 'The mailbox search failed.', 400, 'mailbox_search_failed');
    const uids = (/\* SEARCH ([^\r\n]*)/.exec(status.raw)?.[1] || '').trim().split(/\s+/).filter(value => /^\d+$/.test(value)).map(Number);
    return uids.slice(-limit);
  }
  async fetchHeaders(folder, uids) {
    if (!uids.length) return [];
    await this.examine(folder);
    const status = await this.command(`UID FETCH ${uids.join(',')} (UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (DATE FROM TO SUBJECT)])`);
    ensure(!/ BAD | NO /i.test(' ' + status.line + ' '), 'The mailbox listing failed.', 400, 'mailbox_search_failed');
    return parseFetchBlocks(status.raw).map(block => {
      const uid = Number(/UID (\d+)/.exec(block.header)?.[1] || 0);
      const flags = (/FLAGS \(([^)]*)\)/.exec(block.header)?.[1] || '').trim().split(/\s+/).filter(Boolean);
      const text = block.literals.find(item => item.token.includes('BODY[HEADER'))?.value || '';
      if (!uid || !text) return null;
      return {
        uid,
        subject: headerValue(text, 'Subject') || '(no subject)',
        from: headerValue(text, 'From'),
        to: headerValue(text, 'To'),
        date: headerValue(text, 'Date') || null,
        flags,
        seen: flags.includes('\\Seen'),
      };
    }).filter(Boolean);
  }
  async fetchMessage(folder, uid) {
    await this.examine(folder);
    const status = await this.command(`UID FETCH ${Number(uid)} (BODY.PEEK[])`);
    ensure(!/ BAD | NO /i.test(' ' + status.line + ' '), 'That message could not be read.', 404, 'mailbox_message_unavailable');
    const block = parseFetchBlocks(status.raw).find(item => item.literals.some(literal => literal.token.includes('BODY[')));
    ensure(block, 'The mailbox returned an unreadable message.', 502, 'mailbox_unparseable');
    const rawMessage = block.literals.find(literal => literal.token.includes('BODY['))?.value || '';
    const separator = /\r?\n\r?\n/.exec(rawMessage);
    const headerText = separator ? rawMessage.slice(0, separator.index) : rawMessage;
    const body = separator ? rawMessage.slice(separator.index + separator[0].length) : '';
    const contentType = headerValue(headerText, 'Content-Type');
    const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
    let text = body, html = null;
    if (boundary && /multipart/i.test(contentType)) {
      const parts = body.split('--' + boundary).slice(1, -1);
      for (const part of parts) {
        const partHeaders = part.split(/\r?\n\r?\n/)[0] || '';
        const bodyIndex = part.indexOf('\r\n\r\n');
        const partBody = bodyIndex >= 0 ? part.slice(bodyIndex + 4).replace(/\r?\n$/, '') : '';
        if (/text\/html/i.test(partHeaders) && html === null) html = /base64/i.test(partHeaders) ? Buffer.from(partBody.replace(/\s+/g, ''), 'base64').toString('utf8') : partBody;
        if (/text\/plain/i.test(partHeaders) && text === body) text = /base64/i.test(partHeaders) ? Buffer.from(partBody.replace(/\s+/g, ''), 'base64').toString('utf8') : partBody;
      }
    } else if (/base64/i.test(contentType)) text = Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8');
    else if (/quoted-printable/i.test(contentType)) text = body.replace(/=\r?\n/g, '').replace(/=([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    return { uid: Number(uid), subject: headerValue(headerText, 'Subject') || '(no subject)', from: headerValue(headerText, 'From'), to: headerValue(headerText, 'To'), date: headerValue(headerText, 'Date') || null, text, html };
  }
  async close() { try { await this.command('LOGOUT'); } catch {} this.socket?.end(); }
}

export class SmtpClient {
  constructor(config) { this.config = config; }
  async open() {
    this.socket = await openSocket(this.config.host, Number(this.config.port) || 587, this.config.secure === true);
    const greeting = await this.socket.readLine();
    ensure(/^\d{3}[ -]/.test(greeting) && greeting.startsWith('2'), 'The SMTP server refused the connection.', 502, 'mailbox_connection_failed');
    const capabilities = await this.command('EHLO drevanta-console');
    if (this.config.secure !== true && /STARTTLS/i.test(capabilities)) {
      await this.command('STARTTLS', { expect: /^2/ });
      const upgraded = await tlsConnect({ socket: this.socket.socket, servername: this.config.host });
      await new Promise((resolve, reject) => { upgraded.once('secureConnect', resolve); upgraded.once('error', reject); });
      this.socket = new LineSocket(upgraded);
      await this.command('EHLO drevanta-console');
    }
  }
  async command(value, { expect = /^2/, timeout = 20000 } = {}) {
    await this.socket.write(value + '\r\n');
    let line = await this.socket.readLine(timeout);
    while (/^\d{3}-/.test(line)) line = await this.socket.readLine(timeout);
    ensure(expect.test(line), `The SMTP server rejected a step: ${line}`, line.startsWith('5') ? 400 : 502, 'mailbox_send_rejected');
    return line;
  }
  async send({ from, to, subject, text }) {
    const user = this.config.user ?? this.config.fromUser;
    if (user && this.config.password) await this.command('AUTH PLAIN ' + Buffer.from(`\0${user}\0${this.config.password}`).toString('base64'));
    await this.command(`MAIL FROM:<${from}>`);
    for (const recipient of to) await this.command(`RCPT TO:<${recipient}>`);
    await this.command('DATA', { expect: /^3/ });
    const header = ['From: ' + from, 'To: ' + to.join(', '), 'Subject: ' + String(subject || '').replace(/[\r\n]+/g, ' '), 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', 'Date: ' + new Date().toUTCString(), `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@drevanta>`, '', ''];
    const body = String(text || '').replace(/\r?\n/g, '\r\n').replace(/(^|\r\n)\./g, '$1..');
    await this.socket.write(header.join('\r\n') + body + '\r\n.\r\n');
    let line = await this.socket.readLine();
    while (/^\d{3}-/.test(line)) line = await this.socket.readLine();
    ensure(/^2/.test(line), `The message was not accepted: ${line}`, 502, 'mailbox_send_rejected');
    try { await this.command('QUIT'); } catch {}
    return line;
  }
  close() { this.socket?.end(); }
}

function mailboxConfig(plane) { return plane.store.get('setting', 'mailbox') || null; }
function configSecret(plane, ref) { try { return ref ? plane.store.reveal(ref) : null; } catch { return null; } }

export function mailboxState(plane) {
  const stored = mailboxConfig(plane);
  if (!stored) return { configured: false };
  return {
    configured: true,
    account: stored.account || stored.user,
    imap: { host: stored.imapHost, port: stored.imapPort, secure: stored.imapSecure !== false },
    smtp: { host: stored.smtpHost, port: stored.smtpPort, secure: stored.smtpSecure === true, user: stored.smtpUser || stored.user },
    lastCheckedAt: stored.lastCheckedAt || null, lastError: stored.lastError || null, lastState: stored.lastState || null,
  };
}

export async function mailboxOperations(plane, actor, method, id, action, input, context) {
  owner(actor);
  if (method === 'GET' && !id) return { body: mailboxState(plane), status: 200 };
  if (method === 'PUT' && !id) {
    const imap = input.imap || {}, smtp = input.smtp || {};
    const host = String(imap.host || '').trim(); ensure(/^[\w.-]+$/.test(host), 'Enter the IMAP server host.', 400);
    ensure(String(imap.user || '').includes('@'), 'Enter the mailbox address as the IMAP user.', 400);
    const previous = mailboxConfig(plane);
    const stored = {
      id: 'mailbox',
      account: String(input.account || imap.user || '').trim() || null,
      imapHost: host, imapPort: Number(imap.port) || 993, imapSecure: imap.secure !== false,
      smtpHost: String(smtp.host || imap.host).trim() || host, smtpPort: Number(smtp.port) || 587, smtpSecure: smtp.secure === true,
      smtpUser: String(smtp.user || '').trim() || null,
      user: String(imap.user || '').trim(),
    };
    for (const [field, ref] of [['imapSecretRef', previous?.imapSecretRef], ['smtpSecretRef', previous?.smtpSecretRef]]) if (ref) stored[field] = ref;
    if (input.imap?.password) stored.imapSecretRef = plane.store.secret(String(input.imap.password));
    if (input.smtp?.password) stored.smtpSecretRef = plane.store.secret(String(input.smtp.password));
    else if (stored.smtpUser && input.smtp?.password === undefined && !stored.smtpSecretRef && stored.imapSecretRef) stored.smtpSecretRef = stored.imapSecretRef;
    plane.store.put('setting', stored); plane.store.audit(actor, 'mailbox.configure', 'mailbox');
    return { body: mailboxState(plane), status: 200 };
  }
  if (method === 'POST' && id === 'test') {
    const stored = mailboxConfig(plane); ensure(stored, 'Configure a mailbox before testing it.', 409, 'mailbox_unconfigured');
    const imap = new ImapClient({ host: stored.imapHost, port: stored.imapPort, secure: stored.imapSecure, user: stored.user, password: configSecret(plane, stored.imapSecretRef) });
    try {
      await imap.open(); await imap.login(); const folders = await imap.folders();
      let smtpState = 'not-configured';
      if (stored.smtpHost) {
        const smtp = new SmtpClient({ host: stored.smtpHost, port: stored.smtpPort, secure: stored.smtpSecure, user: stored.smtpUser || stored.user, password: configSecret(plane, stored.smtpSecretRef || stored.imapSecretRef) });
        try { await smtp.open(); smtpState = 'reachable'; } catch (error) { smtpState = 'unreachable: ' + error.message; } finally { smtp.close(); }
      }
      plane.store.put('setting', { ...stored, lastCheckedAt: new Date().toISOString(), lastState: 'ok', lastError: null });
      return { body: { state: 'ok', folders: folders.slice(0, 20), smtpState }, status: 200 };
    } catch (error) {
      plane.store.put('setting', { ...stored, lastCheckedAt: new Date().toISOString(), lastState: 'failed', lastError: error.message });
      throw error;
    } finally { await imap.close().catch(() => {}); }
  }
  const stored = mailboxConfig(plane); ensure(stored, 'Configure the mailbox connection first.', 409, 'mailbox_unconfigured');
  const imapConfig = { host: stored.imapHost, port: stored.imapPort, secure: stored.imapSecure, user: stored.user, password: configSecret(plane, stored.imapSecretRef) };
  if (method === 'GET' && id === 'folders') {
    const imap = new ImapClient(imapConfig);
    try { await imap.open(); await imap.login(); return { body: { folders: await imap.folders() }, status: 200 }; } finally { await imap.close().catch(() => {}); }
  }
  if (method === 'GET' && id === 'messages') {
    const folder = String(context.query?.get('folder') || 'INBOX'), query = context.query?.get('query') || '', limit = Math.min(50, Number(context.query?.get('limit')) || 25);
    const imap = new ImapClient(imapConfig);
    try {
      await imap.open(); await imap.login();
      const uids = await imap.search(folder, query, limit);
      const messages = await imap.fetchHeaders(folder, uids);
      return { body: { folder, messages: messages.reverse() }, status: 200 };
    } finally { await imap.close().catch(() => {}); }
  }
  if (method === 'GET' && /^\d+$/.test(id || '')) {
    const folder = String(context.query?.get('folder') || 'INBOX');
    const imap = new ImapClient(imapConfig);
    try { await imap.open(); await imap.login(); return { body: await imap.fetchMessage(folder, id), status: 200 }; } finally { await imap.close().catch(() => {}); }
  }
  if (method === 'POST' && id === 'send') {
    const recipients = splitAddressList(input.to || '').map(address => address.replace(/^.*</, '').replace(/>.*$/, '').trim()).filter(value => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
    ensure(recipients.length && recipients.length <= 20, 'Enter valid recipient addresses.', 400);
    ensure(String(input.subject || '').length <= 300, 'Keep the subject under 300 characters.', 400);
    ensure(String(input.text || '').length <= 100000 && String(input.text || '').trim(), 'Write a message body.', 400);
    const fromAddress = stored.account || stored.user;
    const smtp = new SmtpClient({ host: stored.smtpHost, port: stored.smtpPort, secure: stored.smtpSecure, user: stored.smtpUser || stored.user, password: configSecret(plane, stored.smtpSecretRef || stored.imapSecretRef) });
    try {
      await smtp.open();
      await smtp.send({ from: fromAddress, to: recipients, subject: input.subject, text: input.text });
      plane.store.audit(actor, 'mailbox.send', fromAddress);
      return { body: { sent: true, from: fromAddress, to: recipients }, status: 200 };
    } finally { smtp.close(); }
  }
  throw new Problem(404, 'Unknown mailbox request.');
}

/* Mail DNS for a zone: MX, SPF and DMARC are applied to managed zones; the
 * DKIM key pair is generated either way and returned as copy-ready values. */
export function mailOperations(plane, actor, method, id, action, input, context) {
  owner(actor);
  if (method === 'GET' && !id) {
    const state = domainState(plane);
    return { body: { zones: state.domainZones.map(zone => ({ id: zone.id, name: zone.name, dnsMode: zone.dnsMode, mail: mailZoneSummary(plane, state, zone) })) }, status: 200 };
  }
  if (method === 'POST' && !action) {
    const state = domainState(plane), kernel = model(plane), zone = state.domainZones.find(zone => zone.id === id);
    ensure(zone, 'Domain not found.', 404);
    const domain = zone.name.replace(/^www\./, '');
    let dkim = plane.store.get('setting', 'mailDKIM_' + zone.id);
    if (!dkim) {
      const pair = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
      dkim = { id: 'mailDKIM_' + zone.id, zoneId: zone.id, selector: 'drevanta', publicKey: pair.publicKey, privateKeyRef: plane.store.secret(pair.privateKey) };
      plane.store.put('setting', dkim);
    }
    let applied = [];
    if (zone.dnsMode === 'managed') {
      const add = values => { try { const record = kernel.saveRecord(state, values); applied.push({ type: record.type, name: record.name, value: record.value }); } catch { /* The record already exists. */ } };
      add({ zoneId: zone.id, type: 'MX', name: '@', value: `mail.${domain}`, priority: 10, origin: 'application' });
      add({ zoneId: zone.id, type: 'TXT', name: '@', value: 'v=spf1 mx a ~all', origin: 'application' });
      add({ zoneId: zone.id, type: 'TXT', name: '_dmarc', value: `v=DMARC1; p=none; rua=mailto:postmaster@${domain}`, origin: 'application' });
      save(plane, state);
      plane.store.audit(actor, 'mail.records', zone.id);
      if (plane.driver?.publishDNS) plane.enqueue(actor, 'dns.publish', { id: zone.id, projectId: null }, {}, context.idempotencyKey, 'apps:write');
    }
    const pubkey = dkim.publicKey.replace(/-----(?:BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s+/g, '');
    return { body: { zoneId: zone.id, dnsMode: zone.dnsMode, applied, instructions: { dkimSelector: dkim.selector, dkimRecord: { name: `${dkim.selector}._domainkey`, value: `v=DKIM1; k=rsa; p=${pubkey}` } }, note: 'These records prepare the domain for email. DKIM signing activates when the self-hosted mail transport is enabled; until then point MX at your mail provider if it manages DNS itself.' }, status: 200 };
  }
  throw new Problem(404, 'Unknown mail request.');
}

function mailZoneSummary(plane, state, zone) {
  const records = state.dns.filter(record => record.zoneId === zone.id);
  return { mx: records.some(record => record.type === 'MX'), spf: records.some(record => record.type === 'TXT' && /v=spf1/.test(record.value)), dmarc: records.some(record => record.type === 'TXT' && /v=DMARC1/.test(record.value)), dkim: !!plane.store.get('setting', 'mailDKIM_' + zone.id) };
}
