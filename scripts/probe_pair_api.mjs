/* Probe: POST /ssh-key-pairs then GET one — confirm the endpoint round-trips. */
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { ControlPlane } from '../server/control-plane.mjs';
import { createControlServer } from '../server/http.mjs';
import { AIProviders } from '../server/ai.mjs';

const directory = await mkdtemp('var/tests/pair-probe-');
const plane = new ControlPlane({ directory, ai: new AIProviders(), driver: { async generateSshKey(input) {
  const raw = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), Buffer.alloc(32, 7)]);
  return { privateKey: '-----BEGIN-----\n' + raw.toString('base64') + '\n-----END-----', publicKey: 'ssh-ed25519 ' + raw.toString('base64') + ' ' + (input.comment || input.type), fingerprint: 'SHA256:probe', keyType: input.type };
}, async ssh() { return { reconciled: true }; } } });
await plane.initialize('owner', 'Pair-probe-password-123');
const server = createControlServer(plane); await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const login = await fetch(origin + '/api/v1/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'Pair-probe-password-123' }) });
const loginBody = await login.json(); console.log('LOGIN', login.status, JSON.stringify(loginBody).slice(0, 120));
const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + loginBody.token };
const post = await fetch(origin + '/api/v1/ssh-key-pairs', { method: 'POST', headers, body: JSON.stringify({ name: 'ci-deploy', type: 'ed25519' }) });
console.log('POST', post.status, JSON.stringify(await post.json()).slice(0, 200));
await plane.runNext();
const list = await fetch(origin + '/api/v1/ssh-key-pairs', { headers }); const listBody = await list.json();
console.log('LIST', list.status, JSON.stringify(listBody).slice(0, 220));
const id = listBody.pairs?.[0]?.id;
const one = await fetch(origin + '/api/v1/ssh-key-pairs/' + id, { headers });
console.log('GET', one.status, JSON.stringify(await one.json()).slice(0, 260));
server.close(); plane.close(); await rm(directory, { recursive: true, force: true });
process.exit(0);
