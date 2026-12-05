#!/usr/bin/env node
import { createInterface } from 'node:readline/promises';
import { resolve } from 'node:path';
import { DrevantaClient } from './client.mjs';
import { createZip, projectEntries } from './archive.mjs';

const [command, ...args] = process.argv.slice(2);
const option = name => { const index = args.indexOf('--' + name); return index < 0 ? undefined : args[index + 1]; };
async function hiddenPassword() {
  if (!process.stdin.isTTY) { const reader = createInterface({ input: process.stdin }); const value = await reader.question(''); reader.close(); return value; }
  process.stderr.write('Password: '); process.stdin.setRawMode(true); process.stdin.resume();
  return new Promise((resolvePromise, reject) => {
    let value = '';
    const finish = () => { process.stdin.setRawMode(false); process.stdin.pause(); process.stdin.off('data', consume); process.stderr.write('\n'); };
    const consume = bytes => { for (const char of bytes.toString('utf8')) { if (char === '\u0003') { finish(); reject(Error('Canceled.')); return; } if (char === '\r' || char === '\n') { finish(); resolvePromise(value); return; } if (char === '\u007f' || char === '\b') value = value.slice(0, -1); else if (char >= ' ') value += char; } };
    process.stdin.on('data', consume);
  });
}
try {
  if (!command || command === 'help') {
    console.log('Drevanta CLI\n\nSet DREVANTA_URL and DREVANTA_TOKEN for agent access. Tokens are never written to disk.\n\nCommands:\n  login --server https://panel.example.com --username admin\n  projects\n  applications\n  create-project --name school\n  create-app --project PROJECT_ID --name school-api\n  deploy --app APPLICATION_ID --path ./backend\n  deploy --app APPLICATION_ID --source SOURCE_ID\n  deploy --app APPLICATION_ID --github\n  logs --app APPLICATION_ID\n  operation --id OPERATION_ID\n\nUse --server to override DREVANTA_URL. login prints a short-lived owner session once. Create a restricted agent token in Settings for unattended use.');
    process.exit(0);
  }
  const client = new DrevantaClient({ url: option('server') || process.env.DREVANTA_URL || 'http://127.0.0.1:8787', token: process.env.DREVANTA_TOKEN });
  let outcome;
  if (command === 'login') outcome = await client.request('POST', '/login', { username: option('username') || 'admin', password: await hiddenPassword(), ...(option('mfa-code') ? { mfaCode: option('mfa-code') } : {}) });
  else {
    if (!process.env.DREVANTA_TOKEN) throw Error('Set DREVANTA_TOKEN to an owner session or a scoped agent token.');
    if (command === 'projects') outcome = await client.request('GET', '/projects');
    else if (command === 'applications') outcome = await client.request('GET', '/applications');
    else if (command === 'create-project') outcome = await client.request('POST', '/projects', { name: option('name') });
    else if (command === 'create-app') outcome = await client.request('POST', '/applications', { projectId: option('project'), name: option('name') });
    else if (command === 'logs') outcome = await client.request('GET', `/applications/${option('app')}/${args.includes('--deployment') ? 'logs' : 'runtime-logs'}`);
    else if (command === 'operation') outcome = await client.request('GET', `/operations/${option('id')}`);
    else if (command === 'deploy') {
      if (!option('app')) throw Error('Choose an application with --app.');
      const path = option('path'); if (!path && !option('source') && !args.includes('--github')) throw Error('Choose --path, --source or --github.');
      let previous = '';
      outcome = await client.deploy(option('app'), path ? createZip(await projectEntries(resolve(path))) : null, { sourceId: option('source'), wait: !args.includes('--no-wait'), onProgress: job => { const state = job.id + ':' + job.state; if (state !== previous) { process.stderr.write(`${job.id}: ${job.state}\n`); previous = state; } } });
    } else throw Error('Unknown command. Run: node server/cli.mjs help');
  }
  console.log(JSON.stringify(outcome, null, 2));
} catch (error) { console.error(error.message); process.exitCode = 1; }
