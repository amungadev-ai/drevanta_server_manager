import { mkdir, writeFile, readFile, rename, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import { generateKeyPairSync } from 'node:crypto';
import { ensure } from './security.mjs';

/* A DNSSEC key pair for one managed zone: ECDSA P-256 (algorithm 13), a KSK
 * (flags 257). CoreDNS signs responses on the fly when the dnssec plugin is
 * configured with the BIND-format key files written here. */
export function dnssecKey(zone) {
  ensure(/^[a-z0-9.-]+$/.test(zone), 'Invalid zone for DNSSEC key generation.');
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const point = spki.subarray(spki.length - 64); // uncompressed EC point: 04 || X(32) || Y(32)
  const sec1 = privateKey.export({ type: 'sec1', format: 'der' });
  const marker = sec1.indexOf(0x04, 2); // OCTET STRING header (0x04, 0x20) before the 32-byte scalar
  const scalar = sec1.subarray(marker + 2, marker + 34);
  ensure(point.length === 64 && scalar.length === 32, 'The generated DNSSEC key material has an unexpected shape.');
  const rdata = Buffer.concat([Buffer.from([0x01, 0x01, 0x03, 0x0d]), point]); // flags 257, protocol 3, algorithm 13
  let tag = 0;
  for (let index = 0; index < rdata.length; index++) tag += (index & 1) ? rdata[index] : rdata[index] << 8;
  const identifier = (tag + (tag >> 16) & 0xffff).toString(10).padStart(5, '0');
  return {
    identifier,
    keyFile: `K${zone}.+013+${identifier}`,
    keyLine: `${zone}. 3600 IN DNSKEY 257 3 13 ${point.toString('base64')}`,
    privateFile: `Private-key-format: v1.3\nAlgorithm: 13 (ECDSAP256SHA256)\nPrivateKey: ${scalar.toString('base64')}\n`,
  };
}

function text(value) {
  const chunks = []; let current = [], length = 0; for (const character of value) { const bytes = Buffer.from(character); if (length + bytes.length > 200) { chunks.push(Buffer.from(current)); current = []; length = 0; } current.push(...bytes); length += bytes.length; } if (current.length) chunks.push(Buffer.from(current)); const values = [];
  for (const bytes of chunks) values.push('"' + [...bytes].map(byte => byte >= 32 && byte <= 126 && byte !== 34 && byte !== 92 ? String.fromCharCode(byte) : '\\' + String(byte).padStart(3, '0')).join('') + '"');
  return values.join(' ');
}
export function zoneFile(zone, records, infrastructure, serial) {
  ensure(/^[a-z0-9.-]+$/.test(zone.name) && infrastructure.nameservers.length >= 2, 'Configure two nameserver hostnames first.', 409);
  let output = `$ORIGIN ${zone.name}.\n$TTL 3600\n@ IN SOA ${infrastructure.nameservers[0]}. hostmaster.${zone.name}. ${serial} 3600 600 1209600 300\n`;
  for (const ns of infrastructure.nameservers) output += `@ 3600 IN NS ${ns}.\n`;
  for (const ns of infrastructure.nameservers.filter(ns => ns.endsWith('.' + zone.name))) {
    if (!records.some(record => record.name + '.' + zone.name === ns && record.type === 'A')) output += `${ns.slice(0, -zone.name.length - 1)} 3600 IN A ${infrastructure.ipv4}\n`;
  }
  for (const record of records) {
    if (record.type === 'NS' && record.name === '@') continue;
    let value;
    if (['A', 'AAAA'].includes(record.type)) value = record.value;
    else if (['CNAME', 'NS'].includes(record.type)) value = record.value + '.';
    else if (record.type === 'MX') value = record.priority + ' ' + record.value + '.';
    else if (record.type === 'TXT') value = text(record.value);
    else if (record.type === 'CAA') { ensure(Buffer.byteLength(record.value) <= 255, 'CAA values may contain at most 255 bytes.'); value = record.flags + ' ' + record.tag + ' ' + text(record.value); }
    else if (record.type === 'SRV') value = `${record.priority} ${record.weight} ${record.port} ${record.value === '.' ? '.' : record.value + '.'}`;
    else throw Error('Unsupported DNS record type.');
    ensure(/^(?:@|[a-z0-9_*.-]+)$/.test(record.name) && Number.isInteger(record.ttl), 'Invalid DNS record owner or TTL.');
    output += `${record.name} ${record.ttl} IN ${record.type} ${value}\n`;
  }
  return output;
}
async function atomic(path, content) { const temporary = path + '.next'; await writeFile(temporary, content, { mode: 0o644 }); await rename(temporary, path); await chmod(path, 0o644).catch(() => {}); }
export async function publishDNS(context) {
  this.requireHost(); const { store } = context, zones = store.list('domainZone').filter(zone => zone.dnsMode === 'managed'), infrastructure = store.get('setting', 'dns');
  const container = 'drevanta-dns', address = this.options.dnsListenAddress || this.options.serverIP, port = this.options.dnsPort || 53;
  ensure(isIP(address) === 4 && Number.isInteger(port) && port >= 53 && port <= 65535, 'Configure the VPS DNS listen address.', 409);
  let exists = false;
  try { const label = await this.docker(['inspect', '--format', '{{index .Config.Labels "drevanta.dns"}}', container], context, { log: () => {} }); ensure(label === 'true', 'An unmanaged container uses the DNS service name.'); exists = true; } catch (error) { if (error.code !== 'host_operation_failed') throw error; }
  if (!zones.length) { if (exists) await this.docker(['stop', container], context); store.put('setting', { ...infrastructure, id: 'dns', state: 'configured', servedZones: 0 }); return { servedZones: 0, serviceStarted: false }; }
  ensure(infrastructure?.nameservers?.length >= 2 && isIP(infrastructure.ipv4) === 4, 'Configure the authoritative nameservers and their VPS address in the Nameservers tab first.', 409);
  const directory = join(store.directory, 'dns'); await mkdir(directory, { recursive: true, mode: 0o755 });
  await chmod(directory, 0o755).catch(() => {});
  const serial = Math.max(Math.floor(Date.now() / 1000), (infrastructure.serial || 0) + 1), staged = [], previous = new Map();
  const axfr = (infrastructure.allowAxfrTo || []).filter(address => /^(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?$/.test(address)).slice(0, 8);
  const keysDirectory = join(directory, 'keys');
  let corefile = '';
  for (const zone of zones) {
    ensure(/^[a-zA-Z0-9_-]+$/.test(zone.id), 'Invalid managed zone identifier.');
    const file = zone.id + '.zone'; staged.push([join(directory, file), zoneFile(zone, store.list('dnsRecord').filter(record => record.zoneId === zone.id), infrastructure, serial)]);
    let block = `${zone.name}:53 {\n errors\n file /zones/${file} ${zone.name} {\n  reload 1s\n }\n reload 2s 1s\n`;
    if (axfr.length) block += ` transfer {\n  to ${axfr.join(' ')}\n }\n`;
    if (infrastructure.dnssec === true) {
      // The hardened CoreDNS container drops CAP_DAC_OVERRIDE, so the service
      // user's files must be group/world readable inside this directory; the
      // parent control-plane directory (0700) is what actually gates access.
      const zoneKeys = join(keysDirectory, zone.id); await mkdir(zoneKeys, { recursive: true, mode: 0o755 });
      await chmod(keysDirectory, 0o755).catch(() => {});
      await chmod(zoneKeys, 0o755).catch(() => {});
      let key;
      try { const existing = await readFile(join(zoneKeys, 'key.txt'), 'utf8'); const parsed = JSON.parse(existing); ensure(parsed.keyLine && parsed.keyFile && parsed.identifier, 'The stored DNSSEC key is incomplete.'); key = parsed; }
      catch (error) { if (error.code !== 'ENOENT') throw error; key = dnssecKey(zone.name); await writeFile(join(zoneKeys, 'key.txt'), JSON.stringify(key), { mode: 0o644 }); }
      await chmod(join(zoneKeys, 'key.txt'), 0o644).catch(() => {});
      await atomic(join(zoneKeys, key.keyFile + '.key'), key.keyLine + '\n');
      await atomic(join(zoneKeys, key.keyFile + '.private'), key.privateFile);
      await chmod(join(zoneKeys, key.keyFile + '.key'), 0o644).catch(() => {});
      await chmod(join(zoneKeys, key.keyFile + '.private'), 0o644).catch(() => {});
      block += ` dnssec {\n  key file /zones/keys/${zone.id}/${key.keyFile}\n }\n`;
    }
    corefile += block + '}\n';
  }
  staged.push([join(directory, 'Corefile'), corefile]);
  for (const [path] of staged) { try { previous.set(path, await readFile(path, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; previous.set(path, null); } }
  try {
    for (const [path, content] of staged) await atomic(path, content);
    if (!exists) await this.docker(['run', '--detach', '--name', container, '--label', 'drevanta.managed=true', '--label', 'drevanta.dns=true', '--publish', `${address}:${port}:53/udp`, '--publish', `${address}:${port}:53/tcp`, '--mount', `type=bind,src=${directory},dst=/zones,readonly`, '--read-only', '--cap-drop', 'ALL', '--cap-add', 'NET_BIND_SERVICE', '--security-opt', 'no-new-privileges', '--memory', '96m', '--restart', 'unless-stopped', this.options.coreDNSImage || 'coredns/coredns:1.15.0', '-conf', '/zones/Corefile'], context, { timeout: 300000 });
    else await this.docker(['start', container], context);
    const resolver = new Resolver({ timeout: 1000, tries: 1 }); resolver.setServers([address + ':' + port]); let ready = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      context.signal?.throwIfAborted();
      try { const observed = await Promise.all(zones.map(zone => this.options.resolveSOA ? this.options.resolveSOA(zone.name) : resolver.resolveSoa(zone.name))); if (observed.every(answer => answer.serial === serial)) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    ensure(ready, 'The authoritative DNS service did not verify the new SOA serial. Inspect port 53 and the DNS container.', 502);
    for (const zone of zones) { const current = store.get('domainZone', zone.id); if (current?.dnsMode === 'managed') store.put('domainZone', { ...current, appliedSerial: serial, dnsAppliedAt: new Date().toISOString() }); }
    const latest = store.get('setting', 'dns'), unchanged = JSON.stringify(latest?.nameservers) === JSON.stringify(infrastructure.nameservers) && latest?.ipv4 === infrastructure.ipv4 && latest?.ipv6 === infrastructure.ipv6;
    store.put('setting', { ...latest, id: 'dns', state: unchanged ? 'ready' : 'pending', serial, servedZones: zones.length, checkedAt: new Date().toISOString() });
    context.log('The authoritative DNS listener answered the published SOA serial. Registrar delegation and external TCP/UDP reachability must be checked separately.');
    return { servedZones: zones.length, serial, listenerVerified: true, publicDelegationVerified: false };
  } catch (error) {
    for (const [path, content] of previous) if (content === null) await rm(path, { force: true }); else await atomic(path, content);
    if (!exists) try { await this.docker(['rm', '--force', container], { ...context, signal: undefined }); } catch {}
    error.partial = exists; throw error;
  }
}

/* Continuous listener probe: the telemetry sampler resolves each managed
 * zone's SOA at the published listener address and compares the serial with
 * the last applied publish. Consecutive failures raise a DNS alert. */
export async function probeDNS(plane) {
  const infrastructure = plane.store.get('setting', 'dns'), zones = plane.store.list('domainZone').filter(zone => zone.dnsMode === 'managed');
  const address = infrastructure?.ipv4 || plane.options.serverIP;
  if (!zones.length || !address || isIP(address) !== 4) return null;
  const resolver = new Resolver({ timeout: 1500, tries: 1 }); resolver.setServers([address + ':53']);
  const zoneResults = []; let ok = true;
  for (const zone of zones) {
    const started = Date.now(); let answered = false, serialMatch = false;
    try { const answers = plane.options.probeSOA ? await plane.options.probeSOA(zone.name, address) : await resolver.resolveSoa(zone.name); answered = true; serialMatch = answers.serial === zone.appliedSerial; } catch { /* The listener is down or slow; the probe records the failure. */ }
    if (!answered || !serialMatch) ok = false;
    zoneResults.push({ zone: zone.name, answered, serialMatch, ms: Date.now() - started });
  }
  const failures = ok ? 0 : (infrastructure.probe?.failures || 0) + 1;
  const probe = { at: new Date().toISOString(), ok, failures, zones: zoneResults };
  const latest = plane.store.get('setting', 'dns'); plane.store.put('setting', { ...latest, id: 'dns', probe });
  return probe;
}
