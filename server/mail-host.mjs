import { readFile, writeFile, mkdir, rename, unlink, lstat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { ensure, Problem } from './security.mjs';
import { mailHostname, mailAddress } from './mail.mjs';

const name = 'drevanta-mail';
const defaults = JSON.parse(await readFile(new URL('./mail-image.json', import.meta.url), 'utf8'));
const sleep = signal => new Promise((resolve, reject) => { const timer = setTimeout(resolve, 500); signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true }); });
async function atomic(path, text) { const temporary = path + '.' + randomBytes(8).toString('hex'); await writeFile(temporary, text, { mode: 0o600, flag: 'wx' }); try { await rename(temporary, path); } finally { await unlink(temporary).catch(() => {}); } }
const same = (current, desired) => current?.passwordRef === desired.passwordRef && current?.quotaBytes === desired.quotaBytes && current?.disabled === desired.disabled;
async function owned(context) {
  try { const value = JSON.parse(await this.docker(['inspect', name], context, { log() {} }))[0]; ensure(value.Config.Labels?.['drevanta.mail'] === 'true' && value.Config.Labels?.['drevanta.managed'] === 'true', 'An unmanaged container uses the mail service name. It was preserved.', 409); return value; }
  catch (error) { if (error.code === 'host_operation_failed') return null; throw error; }
}
async function mapping(context, port) { const value = await this.docker(['port', name, port + '/tcp'], context, { log() {} }); const match = /^127\.0\.0\.1:(\d+)$/m.exec(value); ensure(match, 'The mail service has no private loopback port.', 502); return Number(match[1]); }

export async function mailClient(context) {
  this.requireHost();
  const { store, mailbox, request } = context, service = store.get('setting', 'mail');
  ensure(service?.hostname && !mailbox.disabled, 'This mailbox is unavailable.', 409);
  ensure(request.action === 'authenticate' || service.state === 'ready' && mailbox.state === 'ready' && mailbox.passwordRef === mailbox.appliedPasswordRef, 'Wait for the mailbox configuration operation.', 409);
  await owned.call(this, context).then(value => ensure(value?.State.Running, 'The managed mail service is stopped.', 503));
  const ports = { smtpPort: await mapping.call(this, context, 465), imapPort: await mapping.call(this, context, 993) };
  ensure(!this.options.mailTestCA || process.env.CI, 'Test mail trust is restricted to CI.');
  const directory = join(store.directory, 'mail-bridge'); await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, randomBytes(20).toString('hex') + '.json');
  const input = { ...request, hostname: mailHostname(service.hostname), connectHost: '127.0.0.1', ...ports, username: mailAddress(mailbox.address), password: store.reveal(mailbox.passwordRef), ...(this.options.mailTestCA ? { caFile: this.options.mailTestCA } : {}) };
  try {
    await this.run('/usr/bin/python3', [fileURLToPath(new URL('./mail_client.py', import.meta.url))], { input: JSON.stringify(input), signal: context.signal, timeout: 120000, stdoutFile: file, log() {} });
    const stat = await lstat(file); ensure(stat.isFile() && stat.size <= 22 * 1024 * 1024, 'The mail bridge response is too large.', 502);
    const response = JSON.parse(await readFile(file, 'utf8'));
    if (!response.ok) { const error = new Problem(502, response.error || 'The mail operation failed.', response.code || 'mail_operation_failed'); if (response.code === 'delivery_uncertain') error.partial = true; throw error; }
    return response;
  } finally { await unlink(file).catch(() => {}); }
}

export async function mailReconcile(context) {
  this.requireHost();
  const { store, log } = context, service = store.get('setting', 'mail');
  ensure(service?.hostname, 'Configure the mail hostname first.', 409);
  const hostname = mailHostname(service.hostname), boxes = store.list('mailbox'), aliases = store.list('mailAlias');
  if (!boxes.length) { store.put('setting', { ...service, state: 'configured', detail: 'Add the mail hostname DNS record, then create the first mailbox to activate this optional service.' }); return { configured: true, running: false, firstMailboxRequired: true }; }
  ensure(!this.options.volumeNamespace || /^[a-f0-9]{16}$/.test(this.options.volumeNamespace), 'Invalid mail volume namespace.');
  ensure(!this.options.mailTestPorts || process.env.CI, 'Test mail port mappings are restricted to CI.');
  const directory = join(store.directory, 'mail-config'); await mkdir(directory, { recursive: true, mode: 0o700 });
  // Only rewrite accounts that belong to this control-plane store.
  try { const accounts = await readFile(join(directory, 'postfix-accounts.cf'), 'utf8'); const addresses = new Set(boxes.map(box => box.address)); ensure(accounts.split('\n').filter(line => line.trim() && !line.startsWith('#')).every(line => addresses.has(line.split('|')[0])), 'Unmanaged mailbox accounts were found. Their configuration was preserved.', 409); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const existing = await owned.call(this, context);
  const image = this.options.mailImage || defaults.image;
  ensure(/^ghcr\.io\/docker-mailserver\/docker-mailserver(?::17\.0\.0|@sha256:[a-f0-9]{64})$/.test(image), 'Use the tested mail service image.');
  let changedHost = false;
  try {
    if (!boxes.some(box => !box.disabled)) {
      if (existing) { await this.docker(['stop', name], context, { log() {} }); changedHost = true; }
      await atomic(join(directory, 'postfix-accounts.cf'), '\n');
      for (const box of boxes) { const current = store.get('mailbox', box.id); if (same(current, box)) store.put('mailbox', { ...current, state: 'disabled', appliedPasswordRef: box.passwordRef }); }
      const current = store.get('setting', 'mail'); if (current.revision === service.revision) store.put('setting', { ...current, state: 'configured', detail: 'Enable a mailbox to start the optional mail service.' });
      return { configured: true, running: false, mailDataPreserved: true };
    }
    let certificate;
    if (this.options.mailTestCertificate) { ensure(process.env.CI, 'Test certificates are restricted to CI.'); certificate = this.options.mailTestCertificate; }
    else { ensure(this.options.proxySocket, 'The local certificate agent is unavailable.', 503); certificate = await this.agent({ action: 'mail.certificate', hostname }); }
    const hashes = [];
    for (const box of boxes.filter(box => !box.disabled)) {
      mailAddress(box.address);
      let hash;
      if (box.hashRef && box.appliedPasswordRef === box.passwordRef) hash = store.reveal(box.hashRef);
      else { hash = (await this.run('/usr/bin/openssl', ['passwd', '-6', '-stdin'], { input: store.reveal(box.passwordRef) + '\n', signal: context.signal, log() {} })).trim(); ensure(/^\$6\$[./a-zA-Z0-9]+\$[./a-zA-Z0-9]+$/.test(hash), 'Mailbox password hashing failed.', 502); }
      hashes.push([box, hash]);
    }
    const relay = service.relayHost ? `[${mailHostname(service.relayHost)}]:${service.relayPort}` : '';
    const postfix = '# Drevanta managed relay transport\n' + (relay ? `relayhost = ${relay}\nsmtp_sasl_auth_enable = yes\nsmtp_sasl_password_maps = texthash:/tmp/docker-mailserver/postfix-sasl-password.cf\nsmtp_sasl_security_options = noanonymous\nsmtp_tls_security_level = verify\nsmtp_tls_CAfile = /etc/ssl/certs/ca-certificates.crt\nsmtp_tls_wrappermode = ${service.relayPort === 465 ? 'yes' : 'no'}\n` : 'relayhost =\nsmtp_sasl_auth_enable = no\nsmtp_tls_security_level = may\nsmtp_tls_wrappermode = no\n');
    const files = {
      'postfix-accounts.cf': hashes.map(([box, hash]) => box.address + '|{SHA512-CRYPT}' + hash).join('\n') + '\n',
      'dovecot-quotas.cf': boxes.filter(box => !box.disabled).map(box => box.address + ':' + box.quotaBytes).join('\n') + '\n',
      'postfix-virtual.cf': aliases.filter(alias => !alias.disabled).map(alias => mailAddress(alias.address, true) + ' ' + mailAddress(alias.destination)).join('\n') + '\n',
      'postfix-main.cf': postfix,
      'postfix-sasl-password.cf': relay ? `${relay} ${service.relayUser}:${store.reveal(service.relayPasswordRef)}\n` : '',
    };
    const fingerprint = createHash('sha256').update(JSON.stringify({ hostname, image, files, certificate })).digest('hex');
    for (const [file, text] of Object.entries(files)) await atomic(join(directory, file), text);
    await this.network(context);
    const namespace = this.options.volumeNamespace ? this.options.volumeNamespace + '-' : '';
    const mounts = ['--mount', `type=bind,src=${directory},dst=/tmp/docker-mailserver`, '--mount', `type=volume,src=drevanta-${namespace}mail-data,dst=/var/mail`, '--mount', `type=volume,src=drevanta-${namespace}mail-state,dst=/var/mail-state`];
    if (this.options.mailTestCertificate) mounts.push('--mount', `type=bind,src=${this.options.mailTestCertificate.directory},dst=/run/drevanta-tls,readonly`);
    else mounts.push('--mount', 'type=bind,src=/etc/letsencrypt,dst=/etc/letsencrypt,readonly');
    if (existing) { await this.docker(['rm', '--force', name], context, { log() {} }); changedHost = true; }
    const published = this.options.mailTestPorts ? [25, 465, 587, 993].flatMap(port => ['--publish', '127.0.0.1::' + port]) : [25, 465, 587, 993].flatMap(port => ['--publish', `${this.options.serverIP}:${port}:${port}`]).concat(['--publish', '127.0.0.1::465', '--publish', '127.0.0.1::993']);
    if (!this.options.mailTestPorts) ensure(/^(\d{1,3}\.){3}\d{1,3}$/.test(this.options.serverIP || ''), 'Configure the public server IPv4 address before activating Email.', 409);
    log('Starting the optional Postfix, Dovecot and Rspamd service. Existing mail volumes are preserved.');
    await this.docker(['run', '--detach', '--name', name, '--hostname', hostname, '--label', 'drevanta.managed=true', '--label', 'drevanta.mail=true', '--label', 'drevanta.mail-config=' + fingerprint, '--network', 'drevanta-private', '--network-alias', hostname, '--restart', 'unless-stopped', ...published, ...mounts,
      '--env', 'SSL_TYPE=manual', '--env', 'SSL_CERT_PATH=' + certificate.certificatePath, '--env', 'SSL_KEY_PATH=' + certificate.keyPath, '--env', 'ENABLE_RSPAMD=1', '--env', 'ENABLE_CLAMAV=0', '--env', 'ENABLE_AMAVIS=0', '--env', 'ENABLE_SPAMASSASSIN=0', '--env', 'ENABLE_OPENDKIM=0', '--env', 'ENABLE_OPENDMARC=0', '--env', 'ENABLE_POLICYD_SPF=0', '--env', 'ENABLE_FAIL2BAN=0', '--env', 'ENABLE_QUOTAS=1', '--env', 'ACCOUNT_PROVISIONER=FILE', '--env', 'SPOOF_PROTECTION=1', '--env', 'LOG_LEVEL=warn', image], context, { timeout: 300000 });
    changedHost = true;
    // Restarting the owned container also closes sessions using a rotated or disabled password.
    for (const [box] of hashes) {
      let ready = false;
      for (let attempt = 0; attempt < 180; attempt++) {
        context.signal?.throwIfAborted();
        try { await mailClient.call(this, { ...context, mailbox: box, request: { action: 'authenticate' } }); ready = true; break; } catch { await sleep(context.signal); }
      }
      ensure(ready, 'Mailbox TLS authentication did not become ready. Inspect the mail service and DNS before retrying.', 502);
    }
    for (const zoneId of new Set(boxes.filter(box => !box.disabled).map(box => box.zoneId))) {
      const zone = store.get('domainZone', zoneId); if (!zone) continue;
      const path = `/tmp/docker-mailserver/rspamd/dkim/${zone.name}-mail.public.dns.txt`;
      let value;
      try { value = await this.docker(['exec', name, 'cat', path], context, { log() {} }); }
      catch { await this.docker(['exec', name, 'setup', 'config', 'dkim', 'domain', zone.name], context, { log() {} }); value = await this.docker(['exec', name, 'cat', path], context, { log() {} }); }
      value = value.trim(); ensure(/^v=DKIM1;/.test(value) && /p=[a-zA-Z0-9+/=]+/.test(value), 'The generated DKIM public record could not be verified.', 502); store.put('mailDkim', { id: zoneId, selector: 'mail', value });
    }
    for (const box of boxes) { const current = store.get('mailbox', box.id); if (same(current, box)) { const hash = hashes.find(([item]) => item.id === box.id)?.[1]; const hashRef = hash ? store.secret(hash, box.hashRef) : box.hashRef; store.put('mailbox', { ...current, hashRef, appliedPasswordRef: box.passwordRef, state: box.disabled ? 'disabled' : 'ready', configuredAt: new Date().toISOString() }); } }
    for (const alias of aliases) { const current = store.get('mailAlias', alias.id); if (current?.updatedAt === alias.updatedAt) store.put('mailAlias', { ...current, state: current.disabled ? 'disabled' : 'ready' }); }
    const current = store.get('setting', 'mail'); if (current.revision === service.revision) store.put('setting', { ...current, state: 'ready', configuredAt: new Date().toISOString(), certificateExpiresAt: certificate.certificateExpiresAt || null, detail: '', externalDeliveryVerified: false });
    log('Mailbox TLS authentication verified. Public DNS, PTR and external delivery require their separate checks.');
    return { running: true, mailboxes: hashes.length, aliases: aliases.filter(alias => !alias.disabled).length, tlsAuthenticationVerified: true, externalDeliveryVerified: false };
  } catch (error) { const current = store.get('setting', 'mail'); if (current?.revision === service.revision) store.put('setting', { ...current, state: changedHost ? 'recovery_required' : 'blocked', detail: 'Mail configuration did not finish. Review its operation log; existing mail volumes were retained.' }); if (changedHost) error.partial = true; throw error; }
}
