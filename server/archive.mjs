import { inflateRawSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { mkdir, writeFile, readdir, lstat, readFile, realpath } from 'node:fs/promises';
import { resolve, join, relative, sep } from 'node:path';
import { ensure, relativePath } from './security.mjs';

export const SOURCE_LIMITS = Object.freeze({ compressed: 50 * 1024 * 1024, expanded: 250 * 1024 * 1024, entries: 5000, file: 40 * 1024 * 1024 });
const table = Array.from({ length: 256 }, (_, value) => { for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; return value >>> 0; });
export function crc32(data) { let crc = 0xffffffff; for (const byte of data) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8); return (crc ^ 0xffffffff) >>> 0; }
export function inspectZip(bytes, limits = SOURCE_LIMITS) {
  ensure(bytes.length >= 22 && bytes.length <= limits.compressed, 'The ZIP exceeds the source upload limit or is incomplete.');
  let end = -1;
  for (let pos = bytes.length - 22; pos >= Math.max(0, bytes.length - 65557); pos--) if (bytes.readUInt32LE(pos) === 0x06054b50 && pos + 22 + bytes.readUInt16LE(pos + 20) === bytes.length) { end = pos; break; }
  ensure(end >= 0, 'A complete standard ZIP archive is required.');
  const count = bytes.readUInt16LE(end + 10), centralSize = bytes.readUInt32LE(end + 12), start = bytes.readUInt32LE(end + 16);
  ensure(bytes.readUInt16LE(end + 4) === 0 && bytes.readUInt16LE(end + 6) === 0 && count === bytes.readUInt16LE(end + 8), 'Multi-disk archives are not supported.');
  ensure(count > 0 && count <= limits.entries && start + centralSize === end, 'ZIP64, empty, oversized or malformed archives are not supported.');
  let cursor = start, total = 0; const entries = [], names = new Set(), ranges = [];
  for (let index = 0; index < count; index++) {
    ensure(cursor + 46 <= end && bytes.readUInt32LE(cursor) === 0x02014b50, 'Malformed ZIP directory.');
    const flags = bytes.readUInt16LE(cursor + 8), method = bytes.readUInt16LE(cursor + 10), crc = bytes.readUInt32LE(cursor + 16), packed = bytes.readUInt32LE(cursor + 20), size = bytes.readUInt32LE(cursor + 24), nameLength = bytes.readUInt16LE(cursor + 28), extra = bytes.readUInt16LE(cursor + 30), comment = bytes.readUInt16LE(cursor + 32), offset = bytes.readUInt32LE(cursor + 42);
    ensure(cursor + 46 + nameLength + extra + comment <= end && !(flags & 1) && [0, 8].includes(method), 'Encrypted or unsupported ZIP entries are not allowed.');
    ensure(((bytes.readUInt32LE(cursor + 38) >>> 16) & 0xf000) !== 0xa000, 'Source archives cannot contain symbolic links.');
    const name = bytes.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8');
    ensure(name && !/[\x00-\x1f\ufffd]/.test(name) && !name.startsWith('/') && !name.includes('\\') && !/^[a-z]:/i.test(name), 'Invalid archive path.');
    const normalized = relativePath(name); ensure(normalized !== '.' && !names.has(normalized.toLowerCase()), 'Duplicate or empty archive paths are not allowed.'); names.add(normalized.toLowerCase());
    ensure(!name.split('/').some(part => part === '.git' || part === '.ssh' || part === 'node_modules' || part === '.env' || /^\.env\.(?!example$|sample$)/.test(part)), 'Remove repository internals, dependency folders and secret environment files before uploading.');
    ensure(offset + 30 <= start && bytes.readUInt32LE(offset) === 0x04034b50, 'Invalid ZIP local header.');
    const localNameLength = bytes.readUInt16LE(offset + 26), localExtra = bytes.readUInt16LE(offset + 28), dataOffset = offset + 30 + localNameLength + localExtra;
    ensure(bytes.subarray(offset + 30, offset + 30 + localNameLength).toString('utf8') === name && bytes.readUInt16LE(offset + 8) === method && bytes.readUInt16LE(offset + 6) === flags, 'ZIP headers disagree.');
    ensure(dataOffset + packed <= start && size <= limits.file && total + size <= limits.expanded, 'ZIP entry exceeds the extraction limit.');
    ensure(!ranges.some(([a, b]) => offset < b && dataOffset + packed > a), 'Overlapping ZIP entries are not supported.'); ranges.push([offset, dataOffset + packed]);
    let data; try { data = method === 0 ? bytes.subarray(dataOffset, dataOffset + packed) : inflateRawSync(bytes.subarray(dataOffset, dataOffset + packed), { maxOutputLength: Math.max(1, size) }); } catch { ensure(false, 'Corrupt or oversized compressed entry.'); }
    ensure(data.length === size && crc32(data) === crc, 'Archive integrity check failed.'); total += size;
    ensure(!/\.(?:p12|pfx|key)$/i.test(name) && !/(?:^|\/)id_(?:rsa|ed25519|ecdsa|dsa)$/.test(name) && !/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/.test(data.toString('utf8')), 'Remove private keys from source uploads. Configure protected credentials separately.');
    if (!name.endsWith('/')) entries.push({ name: normalized, data: Buffer.from(data) });
    cursor += 46 + nameLength + extra + comment;
  }
  ensure(cursor === end && entries.length, 'The archive has no deployable files.');
  for (const entry of entries) ensure(!entries.some(other => other !== entry && other.name.startsWith(entry.name + '/')), 'A ZIP file cannot also be a directory.');
  return { entries, size: total, sha256: createHash('sha256').update(bytes).digest('hex') };
}
export async function extractZip(archive, directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  for (const entry of archive.entries) { const target = resolve(directory, entry.name); ensure(target.startsWith(resolve(directory) + sep), 'Source extraction left its root.'); await mkdir(resolve(target, '..'), { recursive: true, mode: 0o700 }); await writeFile(target, entry.data, { mode: 0o600, flag: 'wx' }); }
}
export function createZip(entries) {
  const locals = [], central = []; let offset = 0;
  ensure(entries.length > 0 && entries.length <= SOURCE_LIMITS.entries, 'Choose a bounded, nonempty project directory.');
  for (const entry of entries) {
    const name = Buffer.from(relativePath(entry.name)), data = Buffer.from(entry.data), crc = crc32(data);
    const header = Buffer.alloc(30); header.writeUInt32LE(0x04034b50); header.writeUInt16LE(20, 4); header.writeUInt16LE(0x800, 6); header.writeUInt32LE(crc, 14); header.writeUInt32LE(data.length, 18); header.writeUInt32LE(data.length, 22); header.writeUInt16LE(name.length, 26);
    const item = Buffer.alloc(46); item.writeUInt32LE(0x02014b50); item.writeUInt16LE(20, 4); item.writeUInt16LE(20, 6); item.writeUInt16LE(0x800, 8); item.writeUInt32LE(crc, 16); item.writeUInt32LE(data.length, 20); item.writeUInt32LE(data.length, 24); item.writeUInt16LE(name.length, 28); item.writeUInt32LE(offset, 42);
    locals.push(header, name, data); central.push(item, name); offset += header.length + name.length + data.length;
  }
  const centralBytes = Buffer.concat(central), end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(centralBytes.length, 12); end.writeUInt32LE(offset, 16);
  const result = Buffer.concat([...locals, centralBytes, end]); inspectZip(result); return result;
}
export async function projectEntries(directory) {
  const root = await realpath(directory), entries = []; let size = 0;
  async function visit(folder) {
    for (const item of await readdir(folder, { withFileTypes: true })) {
      if (['.git', '.ssh', 'node_modules', '.next', 'out', '.env', 'var', '.openai'].includes(item.name) || /^\.env\.(?!example$|sample$)/.test(item.name)) continue;
      const path = join(folder, item.name), stat = await lstat(path); ensure(!stat.isSymbolicLink(), 'Project snapshots cannot contain symbolic links.');
      if (stat.isDirectory()) await visit(path);
      else { ensure(stat.isFile() && stat.size <= SOURCE_LIMITS.file && entries.length < SOURCE_LIMITS.entries, 'Project snapshot limit exceeded.'); size += stat.size; ensure(size <= SOURCE_LIMITS.compressed - 1024 * 1024, 'Project snapshot is too large.'); entries.push({ name: relative(root, path).split(sep).join('/'), data: await readFile(path) }); }
    }
  }
  await visit(root); return entries;
}
