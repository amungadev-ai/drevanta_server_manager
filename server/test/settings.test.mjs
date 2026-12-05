import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { ControlPlane } from '../control-plane.mjs';
import { createControlServer } from '../http.mjs';
import { DrevantaClient } from '../client.mjs';
import { authenticate } from '../security.mjs';

const testRoot = join(process.cwd(), 'var', 'tests'); await mkdir(testRoot, { recursive: true });

async function fixture(options = {}) {
  const directory = await mkdtemp(join(testRoot, 'settings-'));
  const plane = new ControlPlane({ directory, publicURL: 'https://panel.example.com', ...options }); await plane.initialize('owner', 'Original-owner-password-1');
  const login = await plane.login('owner', 'Original-owner-password-1'), actor = authenticate(plane.store, login.token);
  const server = createControlServer(plane); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const client = new DrevantaClient({ url: 'http://127.0.0.1:' + server.address().port, token: login.token });
  return { directory, plane, actor, login, server, client, async close() { await new Promise(resolve => server.close(resolve)); plane.close(); await rm(directory, { recursive: true, force: true }); } };
}

test('account password change verifies the current password, revokes other sessions and keeps this one', async () => {
  const f = await fixture(); try {
    const secondLogin = await f.plane.login('owner', 'Original-owner-password-1');
    await assert.rejects(f.client.request('POST', '/account/password', { currentPassword: 'wrong-password-123', newPassword: 'Replacement-password-2' }), error => error.status === 401, 'the current password is verified');
    await assert.rejects(f.client.request('POST', '/account/password', { currentPassword: 'Original-owner-password-1', newPassword: 'short' }), error => error.status === 400, 'short passwords are rejected');
    await assert.rejects(f.client.request('POST', '/account/password', { currentPassword: 'Original-owner-password-1', newPassword: 'Original-owner-password-1' }), error => error.status === 400, 'the same password is rejected');
    const outcome = await f.client.request('POST', '/account/password', { currentPassword: 'Original-owner-password-1', newPassword: 'Replacement-password-2' });
    assert.equal(outcome.changed, true);
    assert.ok(outcome.otherSessionsRevoked >= 1, 'other sessions were revoked');
    const revoked = f.plane.store.get('credential', secondLogin.credential?.id || (f.plane.store.list('credential').find(item => item.kind === 'session' && item.revokedAt)?.id));
    assert.ok(revoked?.revokedAt, 'the older session credential is revoked');
    const renewed = await f.plane.login('owner', 'Replacement-password-2');
    assert.ok(renewed.token, 'the new password authenticates');
    await assert.rejects(f.plane.login('owner', 'Original-owner-password-1'), error => error.status === 401, 'the old password no longer authenticates');
    const audits = f.plane.store.audits().map(item => item.action);
    assert.ok(audits.includes('account.password'));
  } finally { await f.close(); }
});

test('active sessions list real browser sessions and revoke any but the current one', async () => {
  const f = await fixture(); try {
    const other = await f.plane.login('owner', 'Original-owner-password-1');
    const sessions = await f.client.request('GET', '/sessions');
    assert.equal(sessions.length, 2, 'both owner sessions are listed');
    const current = sessions.find(item => item.current), foreign = sessions.find(item => !item.current);
    assert.ok(current && foreign, 'the current session is marked');
    assert.equal(JSON.stringify(sessions).includes('hash'), false, 'credential hashes are never returned');
    await assert.rejects(f.client.request('DELETE', '/sessions/' + current.id), error => error.status === 409, 'the current session is revoked through sign-out only');
    await f.client.request('DELETE', '/sessions/' + foreign.id);
    const after = await f.client.request('GET', '/sessions');
    assert.equal(after.length, 1);
    assert.equal(after[0].current, true);
  } finally { await f.close(); }
});

test('preferences persist notification, security, general and resource-alert settings with validation', async () => {
  const f = await fixture(); try {
    const defaults = await f.client.request('GET', '/preferences');
    assert.equal(defaults.notifications.security, true);
    assert.equal(defaults.resourceAlerts.memory, 85);
    await f.client.request('PUT', '/preferences', { notifications: { backups: false }, security: { confirmSensitive: false }, general: { displayName: 'Server Admin', contactEmail: 'owner@example.com', timezone: 'Africa/Nairobi' }, resourceAlerts: { memory: 90 } });
    const stored = await f.client.request('GET', '/preferences');
    assert.equal(stored.notifications.backups, false);
    assert.equal(stored.notifications.security, true, 'untouched flags keep their defaults');
    assert.equal(stored.security.confirmSensitive, false);
    assert.equal(stored.general.timezone, 'Africa/Nairobi');
    assert.equal(stored.resourceAlerts.memory, 90);
    assert.equal(stored.resourceAlerts.cpu, 80);
    await assert.rejects(f.client.request('PUT', '/preferences', { resourceAlerts: { memory: 20 } }), error => error.status === 400, 'thresholds stay within 50–99');
    f.plane.store.db.exec('PRAGMA wal_checkpoint(FULL)');
  } finally { await f.close(); }
});

test('infrastructure reports real host states, timers, firewall and the last backup when the adapter is enabled', async () => {
  const f = await fixture({ driver: {
    enabled: true,
    async health() { return { nginx: 'ok', docker: '27.0.3', disk: { totalBytes: 107374182400, availableBytes: 53687091200 }, memory: { totalBytes: 6442450944, availableBytes: 3221225472 }, uptimeSeconds: 86400, firewall: { present: true, state: 'active', rules: 6 }, timers: { 'drevanta-backup.timer': { LastTrigger: '1 hour ago', NextElapse: 'in 23 hours', ActiveState: 'active' } } }; },
  } }); try {
    const summary = await f.client.request('GET', '/infrastructure');
    assert.equal(summary.hostExecutionEnabled, true);
    assert.equal(summary.health.nginx, 'ok');
    assert.equal(summary.health.firewall.state, 'active');
    assert.equal(summary.health.timers['drevanta-backup.timer'].ActiveState, 'active');
    assert.equal(summary.lastBackupAt, null, 'no backup has run in this fixture yet');
  } finally { await f.close(); }
});

test('infrastructure degrades gracefully without a host adapter', async () => {
  const f = await fixture(); try {
    const summary = await f.client.request('GET', '/infrastructure');
    assert.equal(summary.health, null);
    assert.equal(summary.hostExecutionEnabled, false);
    assert.equal(summary.sshConfigured, false);
  } finally { await f.close(); }
});
