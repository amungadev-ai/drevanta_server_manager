import { resolve } from 'node:path';
import { ControlPlane } from './control-plane.mjs';
import { HostDriver } from './host-driver.mjs';
import { AIProviders } from './ai.mjs';
import { createControlServer } from './http.mjs';

process.umask(0o077);
const options = {
  directory: resolve(process.env.DREVANTA_DATA || 'var/control-plane'),
  staticDirectory: resolve(process.env.DREVANTA_STATIC || 'out'),
  publicURL: (process.env.DREVANTA_PUBLIC_URL || '').replace(/\/$/, ''),
  serverIP: process.env.DREVANTA_SERVER_IP || '',
  allowedOrigins: (process.env.DREVANTA_CORS_ORIGINS || '').split(',').filter(Boolean),
  enabled: process.env.DREVANTA_ENABLE_HOST === '1',
  scanner: process.env.DREVANTA_SCANNER || '',
  volumeNamespace: process.env.DREVANTA_VOLUME_NAMESPACE || '',
  sshHome: process.env.DREVANTA_SSH_HOME || '', sshAccount: process.env.DREVANTA_SSH_ACCOUNT || '',
  proxySocket: process.env.DREVANTA_PROXY_SOCKET || '',
  trustedDatabaseHosts: (process.env.DREVANTA_TRUSTED_DATABASE_HOSTS || '').split(',').filter(Boolean),
  appMemory: process.env.DREVANTA_APP_MEMORY || '512m', appCPUs: Number(process.env.DREVANTA_APP_CPUS || 1),
  mysqlImage: process.env.DREVANTA_MYSQL_IMAGE || 'mysql:8.4', postgresImage: process.env.DREVANTA_POSTGRES_IMAGE || 'postgres:17-alpine'
};
options.websites = process.env.DREVANTA_WEBSITES === '1';
const driver = new HostDriver(options), plane = new ControlPlane({ ...options, driver, ai: new AIProviders() });
try { if (process.env.DREVANTA_OWNER_PASSWORD) await plane.initialize(process.env.DREVANTA_OWNER_USERNAME || 'admin', process.env.DREVANTA_OWNER_PASSWORD); }
catch (error) { console.error(error.message); plane.close(); process.exit(1); }
delete process.env.DREVANTA_OWNER_PASSWORD;
const installation = plane.store.get('installation', 'server');
if (installation?.preferredURL) { plane.options.publicURL = installation.preferredURL; plane.github.publicURL = installation.preferredURL; }
plane.backfillWorkspaces().catch(error => console.error(`workspace backfill skipped: ${error.message}`));
const server = createControlServer(plane, { ...options, log: value => console.error(value) });
const port = Number(process.env.PORT || 8787), host = process.env.HOST || '127.0.0.1';
server.listen(port, host, () => console.log(`Drevanta control plane listening on ${host}:${server.address().port}. Host execution ${options.enabled ? 'enabled' : 'disabled'}.`));
const worker = setInterval(() => { plane.runNext().catch(error => console.error(plane.store.redact(error.message))); plane.bootstrap.runNext().catch(error => console.error(plane.store.redact(error.message))); }, 500);
plane.telemetryTick().catch(() => {});
plane.cron.tick();
const sampler = setInterval(() => { plane.telemetryTick().catch(() => {});
plane.cron.tick(); }, 60000);
async function stop() { clearInterval(worker); clearInterval(sampler); server.close(); for (const controller of plane.running.values()) controller.abort(); while (plane.running.size || plane.bootstrap.running) await new Promise(resolvePromise => setTimeout(resolvePromise, 100)); plane.close(); process.exit(0); }
process.once('SIGTERM', stop); process.once('SIGINT', stop);
