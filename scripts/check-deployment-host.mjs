import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import assert from 'node:assert/strict';
import { ControlPlane } from '../server/control-plane.mjs';
import { HostDriver, execute } from '../server/host-driver.mjs';
import { createZip } from '../server/archive.mjs';
import { authenticate } from '../server/security.mjs';

await execute('docker', ['info'], { timeout: 20000 });
await mkdir('var/tests', { recursive: true }); const directory = resolve(await mkdtemp('var/tests/docker-acceptance-'));
const driver = new HostDriver({ enabled: true }), plane = new ControlPlane({ directory, driver });
await plane.initialize('owner', 'Docker-acceptance-password-123'); const session = await plane.login('owner', 'Docker-acceptance-password-123'), actor = authenticate(plane.store, session.token);
const request = async (method, path, input = {}, raw) => (await plane.handle(actor, method, path, input, { idempotencyKey: 'docker-test:' + crypto.randomUUID(), ...(raw ? { raw } : {}) })).body;
const project = await request('POST', '/projects', { name: 'Docker acceptance' });
const entries = [{ name: 'package.json', data: Buffer.from(JSON.stringify({ name: 'drevanta-host-acceptance', private: true, version: '1.0.0', scripts: { start: 'node server.mjs', build: 'node build.mjs' } })) }, { name: 'build.mjs', data: Buffer.from('import {writeFileSync} from "node:fs";writeFileSync("build-proof.json",JSON.stringify({built:true}));console.log("build-step-verified");') }, { name: 'server.mjs', data: Buffer.from('import http from "node:http";import {readFileSync} from "node:fs";const buildVerified=JSON.parse(readFileSync(new URL("./build-proof.json",import.meta.url),"utf8")).built;http.createServer((req,res)=>{res.setHeader("Content-Type","application/json");res.end(JSON.stringify({service:"drevanta-host-acceptance",path:req.url,stage:process.env.ACCEPTANCE_STAGE,buildVerified}));}).listen(Number(process.env.PORT),"0.0.0.0");') }];
const bytes = createZip(entries), apps = [];
plane.github.archive = async () => ({ bytes, repository: 'acceptance/fixture', commit: 'c'.repeat(40) }); plane.github.status = async () => {};
try {
  for (const kind of ['zip', 'folder', 'github']) {
    let app = await request('POST', '/applications', { projectId: project.id, name: 'acceptance-' + kind }); apps.push(app.id);
    app = await request('PATCH', '/applications/' + app.id, { expectedRevision: app.configRevision, source: kind === 'github' ? { kind, repository: 'acceptance/fixture', branch: 'main' } : { kind }, startCommand: 'npm start', healthPath: '/health', nodeVersion: '24' });
    app = await request('PUT', `/applications/${app.id}/environment`, { expectedRevision: app.configRevision, key: 'ACCEPTANCE_STAGE', value: kind });
    let source;
    if (kind === 'zip') source = await request('POST', `/applications/${app.id}/sources`, {}, bytes);
    if (kind === 'folder') { for (const entry of entries) await request('PUT', `/applications/${app.id}/files`, { path: 'project/' + entry.name, content: entry.data.toString('utf8') }); source = await request('POST', `/applications/${app.id}/sources/folder`, { path: 'project' }); }
    const job = await request('POST', `/applications/${app.id}/deployments`, { expectedRevision: app.configRevision, ...(source ? { sourceId: source.id } : {}) });
    await plane.runNext(); const completed = await request('GET', '/operations/' + job.id); assert.equal(completed.state, 'succeeded', completed.error || completed.logs.map(line => line.message).join('\n'));
    const live = plane.store.get('application', app.id), release = plane.store.get('release', live.activeReleaseId), response = await fetch('http://127.0.0.1:' + release.privatePort + '/health'), body = await response.json();
    assert.equal(body.service, 'drevanta-host-acceptance'); assert.equal(body.stage, kind); assert.equal(release.serving, 'private_only'); assert.equal(release.url, null); assert.equal(body.buildVerified, true);
    const inspect = JSON.parse(await execute('docker', ['inspect', release.container])); assert.equal(inspect[0].HostConfig.PortBindings['3000/tcp'][0].HostIp, '127.0.0.1');
    process.stdout.write('Passed real Docker deployment from ' + kind + ': automatic build, environment, readiness, isolated port and observed release.\n');
  }
} finally {
  for (const release of plane.store.list('release')) { try { await execute('docker', ['rm', '-f', release.container]); } catch {} try { await execute('docker', ['image', 'rm', release.image]); } catch {} }
  plane.close(); await rm(directory, { recursive: true, force: true });
}
