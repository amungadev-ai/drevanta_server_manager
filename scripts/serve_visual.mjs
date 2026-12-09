/* Visual-check runner: control server serving the built console export. */
import { mkdir } from 'node:fs/promises';
await mkdir('var/visual/data', { recursive: true });
process.env.DREVANTA_STATIC = 'out';
const { ControlPlane } = await import('../server/control-plane.mjs');
const { createControlServer } = await import('../server/http.mjs');
const { AIProviders } = await import('../server/ai.mjs');
const directory = 'var/visual/data';
const plane = new ControlPlane({ directory, ai: new AIProviders(), sshHome: 'var/visual/ssh-home', sshAccount: 'drevanta-ssh' });
if (!plane.store.get('installation', 'server')) await plane.initialize('owner', 'Visual-check-password-123');
const { resolve } = await import('node:path');
const server = createControlServer(plane, { log: () => {}, staticDirectory: resolve('out') });
server.listen(43193, '127.0.0.1', () => console.log('visual server on 43193'));
const worker = setInterval(() => plane.runNext().catch(() => {}), 1500);
process.on('SIGTERM', () => { clearInterval(worker); server.close(); plane.close(); process.exit(0); });
