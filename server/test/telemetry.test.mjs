import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ControlPlane } from '../control-plane.mjs';
import { Telemetry } from '../telemetry.mjs';

const testRoot = join(process.cwd(), 'var', 'tests'); await mkdir(testRoot, { recursive: true });

async function fixture() {
  const directory = await mkdtemp(join(testRoot, 'telemetry-'));
  const plane = new ControlPlane({ directory, publicURL: 'https://panel.example.com' });
  await plane.initialize('owner', 'Original-owner-password-1');
  return { plane, telemetry: new Telemetry(plane), async close() { plane.close(); await rm(directory, { recursive: true, force: true }); } };
}

const stopped = (name, appId) => ({ name, appId, oomKilled: false, running: false, exitCode: 137, restartCount: 0 });
const running = (name, appId) => ({ name, appId, oomKilled: false, running: true, exitCode: 0, restartCount: 0 });

test('alerts reflect only the latest sample and skip containers of deleted applications', async () => {
  const f = await fixture(); try {
    const app = f.plane.store.create('application', { name: 'fitness-studio' });
    const ghostName = 'dv-application_66f98800-ghost-35a01c1e678f', liveName = 'dv-application_e05d07cd-live';
    const samples = [
      { at: '2026-12-04T18:20:10.524Z', containers: [stopped(ghostName, 'application_66f98800-deleted-app')] },
      { at: '2026-12-04T18:21:10.524Z', containers: [running(ghostName, 'application_66f98800-deleted-app')] },
    ];
    assert.deepEqual(f.telemetry.alertsFrom(samples), [], 'a container that recovered, or whose app was deleted, raises no alert');
    const staleGhost = [{ at: '2026-12-04T18:20:10.524Z', containers: [stopped(ghostName, 'application_66f98800-deleted-app'), running(liveName, app.id)] }];
    assert.deepEqual(f.telemetry.alertsFrom(staleGhost), [], 'an exited container of a deleted application is not a ghost alert');
    const liveStopped = [{ at: '2026-12-04T19:00:00.000Z', containers: [running(liveName, app.id), stopped('dv-application_e05d07cd-35a01c1e678f', app.id)] }];
    const alerts = f.telemetry.alertsFrom(liveStopped);
    assert.equal(alerts.length, 1, 'exactly one alert for the stopped live-application container');
    assert.equal(alerts[0].type, 'exited');
    assert.equal(alerts[0].appId, app.id);
    assert.equal(alerts[0].at, '2026-12-04T19:00:00.000Z');
    assert.match(alerts[0].detail, /exit code 137/);
    const oomSample = [{ at: '2026-12-04T19:05:00.000Z', containers: [{ name: liveName, appId: app.id, oomKilled: true, running: false, exitCode: 137, restartCount: 0 }] }];
    const oom = f.telemetry.alertsFrom(oomSample);
    assert.equal(oom[0].type, 'oom');
    assert.match(oom[0].detail, /exceeded its memory limit/);
  } finally { await f.close(); }
});

test('container sampling records real per-container usage from docker stats', async () => {
  const f = await fixture(); try {
    const app = f.plane.store.create('application', { name: 'fitness-studio' });
    const docker = async args => {
      const [command] = args;
      if (command === 'ps') return 'id1\nid2\nid3\n';
      if (command === 'inspect') return ['/dv-application_x-live|' + app.id + '||false|true|0|2', '/drevanta-database-postgres||postgres|false|true|0|0', '/drevanta-phpmyadmin|||false|true|0|0'].join('\n');
      if (command === 'stats') return ['dv-application_x-live|2.14%|412.3MiB / 1.942GiB', 'drevanta-database-postgres|0.35%|88.2MiB / 512MiB', 'drevanta-phpmyadmin|0.10%|35.6MiB / 256MiB'].join('\n');
      throw new Error('unexpected docker command ' + command);
    };
    f.plane.driver = { enabled: true, docker };
    const sampled = await f.telemetry.containers({ log: () => {} });
    assert.equal(sampled.length, 3);
    const application = sampled.find(item => item.name === 'dv-application_x-live');
    assert.equal(application.appId, app.id);
    assert.equal(application.cpuPercent, Math.round(2.14 * 10) / 10);
    assert.equal(application.memoryBytes, Math.round(412.3 * 1024 ** 2));
    assert.equal(application.restartCount, 2);
    const database = sampled.find(item => item.name === 'drevanta-database-postgres');
    assert.equal(database.database, 'postgres');
    assert.equal(database.cpuPercent, 0.4);
    assert.equal(database.memoryBytes, Math.round(88.2 * 1024 ** 2));
    const tool = sampled.find(item => item.name === 'drevanta-phpmyadmin');
    assert.equal(tool.appId, null);
    assert.equal(tool.database, null);
    f.plane.driver = { enabled: true, docker: async args => args[0] === 'stats' ? Promise.reject(new Error('stats unavailable')) : docker(args) };
    const degraded = await f.telemetry.containers({ log: () => {} });
    assert.equal(degraded.length, 3, 'a failed stats call still returns the container rows');
    assert.equal(degraded[0].cpuPercent, null);
    assert.equal(degraded[0].memoryBytes, null);
    assert.equal(degraded[0].running, true);
  } finally { await f.close(); }
});
