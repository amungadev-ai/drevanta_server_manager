/* Application snapshots: a reviewed point-in-time copy of the application's
 * workspace files with its deployment context, restorable after a bad change.
 * The newest five snapshots are retained per application. */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, stat, rename, cp } from 'node:fs/promises';
import { join } from 'node:path';
import { ensure, owner, Problem } from './security.mjs';

const RETAIN = 5;
const terminal = new Set(['succeeded', 'failed', 'canceled', 'blocked', 'recovery_required']);

function shell(binary, args, timeout = 120000) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', settled = false;
    const timer = setTimeout(() => { child.kill('SIGTERM'); }, timeout);
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { out += chunk; });
    child.on('error', error => { if (!settled) { settled = true; clearTimeout(timer); reject(error); } });
    child.on('close', code => { if (!settled) { settled = true; clearTimeout(timer); code === 0 ? resolvePromise(out) : reject(new Problem(502, `The snapshot step (${binary}) exited with status ${code}.`, 'snapshot_step_failed')); } });
  });
}

function snapshotsDirectory(plane, appId) { return join(plane.store.directory, 'projects', '.snapshots', appId); }

export function snapshotRecord(plane, snapshot) {
  return {
    id: snapshot.id, applicationId: snapshot.applicationId, createdAt: snapshot.createdAt, bytes: snapshot.bytes,
    sha256: snapshot.sha256, configRevision: snapshot.configRevision, activeReleaseId: snapshot.activeReleaseId || null,
    note: snapshot.note || null, files: snapshot.files ?? null,
  };
}

async function countFiles(directory) {
  let count = 0;
  const walk = async current => { for (const entry of await readdir(current, { withFileTypes: true })) { if (entry.name === 'node_modules' || entry.name === '.git') continue; count++; if (entry.isDirectory() && count < 20000) await walk(join(current, entry.name)); } };
  await walk(directory);
  return count;
}

export async function snapshotOperations(plane, actor, method, id, action, input, context) {
  owner(actor);
  if (method === 'GET' && !id) {
    const applicationId = String(context.query?.get('applicationId') || input?.applicationId || '');
    const app = plane.store.get('application', applicationId); ensure(app, 'Application not found.', 404);
    return { body: { snapshots: plane.store.list('appSnapshot').filter(item => item.applicationId === applicationId).sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '')).map(item => snapshotRecord(plane, item)), retain: RETAIN }, status: 200 };
  }
  if (method === 'POST' && !id) {
    const applicationId = String(input?.applicationId || '');
    const app = plane.store.get('application', applicationId); ensure(app, 'Application not found.', 404);
    ensure(!plane.store.list('operation').some(item => item.resourceId === applicationId && !terminal.has(item.state)), 'Wait for queued or running operations before snapshotting.', 409);
    const workspace = plane.workspace(applicationId);
    const directory = snapshotsDirectory(plane, applicationId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const archive = join(directory, `snapshot-${stamp}.tar.gz`);
    const files = await countFiles(workspace).catch(() => null);
    await shell('tar', ['--exclude=./node_modules', '--exclude=./.git', '-czf', archive, '-C', workspace, '.']);
    const information = await stat(archive), bytes = await readFile(archive);
    const record = plane.store.create('appSnapshot', {
      id: `snapshot_${stamp}`, applicationId, projectId: app.projectId, createdAt: new Date().toISOString(),
      bytes: information.size, sha256: createHash('sha256').update(bytes).digest('hex'),
      configRevision: app.configRevision, activeReleaseId: app.activeReleaseId || null, files, note: String(input?.note || '').slice(0, 200) || null,
      path: archive,
    });
    const stale = plane.store.list('appSnapshot').filter(item => item.applicationId === applicationId && item.id !== record.id).sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''));
    for (const old of stale.slice(0, Math.max(0, stale.length - RETAIN + 1))) { await rm(old.path, { force: true }); plane.store.remove('appSnapshot', old.id); }
    plane.store.audit(actor, 'application.snapshot', applicationId);
    return { body: snapshotRecord(plane, record), status: 201 };
  }
  ensure(id, 'Snapshot not found.', 404);
  const snapshot = plane.store.get('appSnapshot', id);
  ensure(snapshot, 'Snapshot not found.', 404);
  const applicationId = snapshot.applicationId;
  if (method === 'POST' && action === 'restore') {
    const app = plane.store.get('application', applicationId); ensure(app, 'The application was deleted; its snapshots are no longer restorable.', 404);
    ensure(!plane.store.list('operation').some(item => item.resourceId === applicationId && !terminal.has(item.state)), 'Wait for queued or running operations before restoring.', 409);
    const workspace = plane.workspace(applicationId);
    const directory = snapshotsDirectory(plane, applicationId);
    const staging = join(directory, `restore-${Date.now()}`);
    await mkdir(staging, { recursive: true, mode: 0o700 });
    try {
      await shell('tar', ['-xzf', snapshot.path, '-C', staging]);
      const backup = join(directory, `snapshot-auto-${Date.now()}.tar.gz`);
      await shell('tar', ['--exclude=./node_modules', '--exclude=./.git', '-czf', backup, '-C', workspace, '.']);
      const previous = plane.store.create('appSnapshot', {
        id: `snapshot_${new Date().toISOString().replace(/[:.]/g, '-')}`, applicationId, projectId: app.projectId, createdAt: new Date().toISOString(),
        bytes: (await stat(backup)).size, sha256: createHash('sha256').update(await readFile(backup)).digest('hex'),
        configRevision: app.configRevision, activeReleaseId: app.activeReleaseId || null, files: await countFiles(workspace).catch(() => null),
        note: 'Automatic safety snapshot before restore of ' + snapshot.id, path: backup,
      });
      for (const entry of await readdir(workspace, { withFileTypes: true })) await rm(join(workspace, entry.name), { recursive: true, force: true });
      await cp(staging, workspace, { recursive: true });
      plane.store.put('application', { ...plane.store.get('application', applicationId), configRevision: app.configRevision + 1 });
      plane.store.audit(actor, 'application.snapshot.restore', applicationId);
      return { body: { restored: snapshot.id, safetySnapshot: snapshotRecord(plane, previous), redeploy: 'Redeploy the application to serve the restored files.' }, status: 200 };
    } finally { await rm(staging, { recursive: true, force: true }); }
  }
  if (method === 'DELETE' && !action) {
    await rm(snapshot.path, { force: true });
    plane.store.remove('appSnapshot', snapshot.id);
    plane.store.audit(actor, 'application.snapshot.delete', applicationId);
    return { body: { removed: id }, status: 200 };
  }
  throw new Problem(404, 'Unknown snapshot request.');
}
