import { mkdir, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectZip } from './archive.mjs';
import { ensure, label, digest } from './security.mjs';

const safe = ({ file, files, projects, ...record }) => ({ ...record, fileCount: files.length, projects: projects.map(({ files: names, ...project }) => project) });
export async function fileArchives(plane, actor, method, id, input, context) {
  if (method === 'GET' && !id) return { status: 200, body: plane.visible(actor, 'fileArchive', 'files:read').map(safe) };
  if (method === 'POST' && !id) {
    const project = plane.resource(actor, 'project', context.query?.get('projectId'), 'files:write');
    ensure(plane.store.list('fileArchive').filter(record => record.projectId === project.id).length < 100, 'This project has reached its saved ZIP archive limit.', 409);
    ensure(Buffer.isBuffer(context.raw) && context.raw.length, 'Choose a project ZIP.'); const zip = inspectZip(context.raw), files = zip.entries.map(entry => ({ name: entry.name, size: entry.data.length }));
    const projects = [], projectErrors = [];
    const packages = zip.entries.filter(entry => entry.name === 'package.json' || entry.name.endsWith('/package.json')); ensure(packages.length <= 50, 'Choose an archive containing at most 50 application folders.');
    for (const entry of packages) {
      const root = entry.name === 'package.json' ? '.' : entry.name.slice(0, -'/package.json'.length);
      try { const pkg = JSON.parse(entry.data.toString('utf8')); ensure(pkg && typeof pkg === 'object' && !Array.isArray(pkg), 'package.json must be an object.'); const prefix = root === '.' ? '' : root + '/', names = files.filter(file => file.name.startsWith(prefix)).map(file => file.name.slice(prefix.length)), startup = typeof pkg.main === 'string' ? pkg.main : names.includes('server.js') ? 'server.js' : 'index.js'; projects.push({ root, name: typeof pkg.name === 'string' ? pkg.name : '', framework: pkg.dependencies?.next || pkg.devDependencies?.next ? 'Next.js' : 'Node.js', nodeVersion: /^\^?22/.test(pkg.engines?.node || '') ? '22.x' : '24.x', startMethod: pkg.scripts?.start ? 'command' : 'file', startCommand: pkg.scripts?.start ? 'npm start' : 'node ' + startup, startupFile: startup, files: names }); } catch { projectErrors.push({ root, message: 'The package.json file could not be read.' }); }
    }
    const record = plane.store.create('fileArchive', { projectId: project.id, name: label(context.filename || 'project.zip', 120), bytes: context.raw.length, sha256: digest(context.raw), files, projects, projectErrors });
    const directory = join(plane.store.directory, 'projects'); await mkdir(directory, { recursive: true, mode: 0o700 }); const file = join(directory, record.id + '.zip');
    try { await writeFile(file, context.raw, { mode: 0o600, flag: 'wx' }); } catch (error) { plane.store.remove('fileArchive', record.id); throw error; }
    const stored = plane.store.put('fileArchive', { ...record, file }); plane.store.audit(actor, 'files.archive.upload', record.id);
    return { status: 201, body: safe(stored) };
  }
  throw Object.assign(Error('File archive operation not found.'), { status: 404 });
}
export async function archiveBytes(plane, actor, id, projectId) {
  const record = plane.resource(actor, 'fileArchive', id, 'files:read'); ensure(record.projectId === projectId, 'The archive belongs to another project.', 403); const bytes = await readFile(record.file); ensure(digest(bytes) === record.sha256, 'The saved ZIP failed its integrity check.', 409); return bytes;
}
