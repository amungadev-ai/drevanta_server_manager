import { mkdir, writeFile, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Resolver } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ensure } from './security.mjs';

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
async function atomic(path, content) { const temporary = path + '.next'; await writeFile(temporary, content, { mode: 0o644 }); await rename(temporary, path); }
export async function publishDNS(context) {
  this.requireHost(); const { store } = context, zones = store.list('domainZone').filter(zone => zone.dnsMode === 'managed'), infrastructure = store.get('setting', 'dns');
  const container = 'drevanta-dns', address = this.options.dnsListenAddress || this.options.serverIP, port = this.options.dnsPort || 53;
  ensure(isIP(address) === 4 && Number.isInteger(port) && port >= 53 && port <= 65535, 'Configure the VPS DNS listen address.', 409);
  let exists = false;
  try { const label = await this.docker(['inspect', '--format', '{{index .Config.Labels "drevanta.dns"}}', container], context, { log: () => {} }); ensure(label === 'true', 'An unmanaged container uses the DNS service name.'); exists = true; } catch (error) { if (error.code !== 'host_operation_failed') throw error; }
  if (!zones.length) { if (exists) await this.docker(['stop', container], context); store.put('setting', { ...infrastructure, id: 'dns', state: 'configured', servedZones: 0 }); return { servedZones: 0, serviceStarted: false }; }
  ensure(infrastructure?.nameservers?.length >= 2 && isIP(infrastructure.ipv4) === 4, 'Configure the authoritative nameservers and their VPS address in the Nameservers tab first.', 409);
  const directory = join(store.directory, 'dns'); await mkdir(directory, { recursive: true, mode: 0o755 });
  const serial = Math.max(Math.floor(Date.now() / 1000), (infrastructure.serial || 0) + 1), staged = [], previous = new Map();
  let corefile = '';
  for (const zone of zones) {
    ensure(/^[a-zA-Z0-9_-]+$/.test(zone.id), 'Invalid managed zone identifier.');
    const file = zone.id + '.zone'; staged.push([join(directory, file), zoneFile(zone, store.list('dnsRecord').filter(record => record.zoneId === zone.id), infrastructure, serial)]);
    corefile += `${zone.name}:53 {\n errors\n file /zones/${file} ${zone.name} {\n  reload 1s\n }\n reload 2s 1s\n}\n`;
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
