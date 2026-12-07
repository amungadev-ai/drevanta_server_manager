import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { ControlPlane } from '../control-plane.mjs';
import { authenticate } from '../security.mjs';

await mkdir('var/tests', { recursive: true });
async function fixture() {
  const directory = await mkdtemp('var/tests/websites-');
  const driverCalls = [];
  const driver = {
    enabled: true,
    async websitePrepare(context) { driverCalls.push(['prepare', context.website.name]); return { prepared: true }; },
    async websiteProvision(context) { driverCalls.push(['provision', context.website.name]); return { container: context.website.type === 'static' ? null : 'drevanta-web-' + context.website.name, phpPort: context.website.type === 'static' ? null : 45001 }; },
    async websitePublish(context) { driverCalls.push(['publish', context.website.hostname]); return { url: 'https://' + context.website.hostname }; },
    async websiteRemove(context) { driverCalls.push(['remove', context.website.id]); return { removed: true }; },
    async websiteLifecycle() { return { state: 'running' }; },
    async websiteCommand(context) { driverCalls.push(['command', context.args[0] + ' ' + context.args[1]]); return 'success'; },
    async websiteLogs() { return { access: ['1.2.3.4 - GET / 200'], error: [] }; },
    async database(context) { return { host: 'drevanta-mysql', port: 3306 }; },
    async admin() { return '1'; },
  };
  const plane = new ControlPlane({ directory, publicURL: 'https://panel.example.com', serverIP: '95.211.164.33', driver, websites: true });
  await plane.initialize('owner', 'Website-fixture-password-123');
  const { token } = await plane.login('owner', 'Website-fixture-password-123'), actor = authenticate(plane.store, token);
  let serial = 0;
  const request = async (method, path, input = {}, extra = {}) => (await plane.handle(actor, method, path, input, { idempotencyKey: 'website-test:' + ++serial, ...extra })).body;
  const runAll = async () => { while (await plane.runNext()); };
  return { plane, actor, request, driver, driverCalls, runAll, async close() { plane.close(); await rm(directory, { recursive: true, force: true }); } };
}

test('static websites provision, serve files through the console and delete cleanly', async () => {
  const f = await fixture(); try {
    const outcome = await f.request('POST', '/websites', { name: 'docs-site', type: 'static' });
    assert.equal(outcome.operation.type, 'website.provision');
    await f.runAll();
    const sites = await f.request('GET', '/websites');
    assert.equal(sites.length, 1); assert.equal(sites[0].status, 'ready'); assert.equal(sites[0].phpVersion, null); assert.equal(sites[0].type, 'static');
    const detail = await f.request('GET', '/websites/docs-site');
    assert.equal(detail.name, 'docs-site'); assert.ok(detail.rootPath.endsWith('/websites/docs-site'));
    await f.request('PUT', '/websites/docs-site/files', { path: 'about.html', content: '<h1>About</h1>' });
    const saved = await f.request('GET', '/websites/docs-site/files', { path: 'about.html' });
    assert.equal(saved.content, '<h1>About</h1>');
    const listing = await f.request('GET', '/websites/docs-site/files', { path: '.' });
    assert.ok(listing.entries.some(entry => entry.name === 'about.html' && entry.kind === 'file'));
    await f.request('PUT', '/websites/docs-site/files', { path: 'assets', directory: true });
    await assert.rejects(f.request('GET', '/websites/docs-site/files', { path: '../outside' }), /inside this website/);
    await f.request('DELETE', '/websites/docs-site/files', { path: 'about.html' });
    const after = await f.request('GET', '/websites/docs-site/files', { path: '.' });
    assert.equal(after.entries.some(entry => entry.name === 'about.html'), false);
  } finally { await f.close(); }
});

test('php websites publish hostnames, change PHP version and verify logs and restart', async () => {
  const f = await fixture(); try {
    const created = await f.request('POST', '/websites', { name: 'company-site', type: 'php', phpVersion: '8.2', hostname: 'www.example.com' });
    await f.runAll();
    let site = await f.request('GET', '/websites/company-site');
    assert.equal(site.status, 'ready'); assert.equal(site.phpVersion, '8.2'); assert.equal(site.ssl, true); assert.equal(site.url, 'https://www.example.com'); assert.equal(site.container, 'drevanta-web-company-site'); assert.equal(site.phpPort, 45001);
    assert.ok(f.driverCalls.some(([kind, value]) => kind === 'publish' && value === 'www.example.com'));
    const patched = await f.request('PATCH', '/websites/company-site', { phpVersion: '8.3', hostname: 'company.example.net' });
    assert.equal(patched.operation.type, 'website.provision');
    await f.runAll();
    site = await f.request('GET', '/websites/company-site');
    assert.equal(site.phpVersion, '8.3'); assert.equal(site.hostname, 'company.example.net'); assert.equal(site.url, 'https://company.example.net');
    assert.ok(f.driverCalls.some(([kind, value]) => kind === 'publish' && value === 'company.example.net'));
    const logs = await f.request('GET', '/websites/company-site/logs');
    assert.deepEqual(logs.access, ['1.2.3.4 - GET / 200']);
    await f.request('POST', '/websites/company-site/restart');
    await f.runAll();
    assert.ok((await f.request('GET', '/websites/company-site')).status, 'ready after restart');
    await assert.rejects(f.request('POST', '/websites', { name: 'company-site', type: 'php' }), /already in use/);
    await assert.rejects(f.request('POST', '/websites', { name: 'other-site', type: 'php', hostname: 'company.example.net' }), /already serves a website/);
  } finally { await f.close(); }
});

test('wordpress installs a managed database, configures wp-config and completes the guided setup', async () => {
  const f = await fixture(); try {
    const outcome = await f.request('POST', '/websites', { name: 'blog', type: 'wordpress', wordpress: { siteTitle: 'My blog', adminUser: 'blogadmin', adminEmail: 'admin@example.com', adminPassword: 'WordPress-pass-123456' } });
    assert.ok(outcome.website.wordpress.databaseId);
    await f.runAll();
    const site = await f.request('GET', '/websites/blog');
    assert.equal(site.status, 'ready'); assert.equal(site.wordpress.installed, false);
    assert.equal(JSON.stringify(site).includes('WordPress-pass-123456'), false);
    const database = f.plane.store.get('database', site.wordpress.databaseId);
    assert.equal(database.engine, 'mysql'); assert.equal(database.state, 'ready'); assert.ok(database.database.startsWith('wp_blog'));
    assert.ok(f.driverCalls.some(([kind, value]) => kind === 'prepare' && value === 'blog'));
    const wpConfig = await f.request('GET', '/websites/blog/files', { path: 'wp-config.php' });
    assert.ok(wpConfig.content.includes('drevanta-mysql') && wpConfig.content.includes("define('DB_NAME'"));
    await f.request('POST', '/websites/blog/wordpress-setup', { adminPassword: 'WordPress-pass-654321' });
    await f.runAll();
    assert.equal((f.plane.store.get('website', site.id)).wordpress.installed, true);
    assert.ok(f.driverCalls.some(([kind, value]) => kind === 'command' && value.startsWith('core install')));
    await assert.rejects(f.request('POST', '/websites/blog/wordpress-setup', {}), /already installed/);
    await assert.rejects(f.request('DELETE', '/websites/blog'), /confirm/);
    await f.request('DELETE', '/websites/blog', {}, { query: new URLSearchParams({ confirm: 'blog' }) });
    await f.runAll();
    assert.equal((await f.request('GET', '/websites')).length, 0);
    assert.ok(f.plane.store.get('database', site.wordpress.databaseId), 'the WordPress database survives website deletion by design');
  } finally { await f.close(); }
});
