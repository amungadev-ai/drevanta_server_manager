import { resolve } from 'node:path';
import { ControlPlane } from './control-plane.mjs';
const [command, ...args] = process.argv.slice(2), option = name => { const index = args.indexOf('--' + name); return index < 0 ? undefined : args[index + 1]; };
process.umask(0o077);
const plane = new ControlPlane({ directory: resolve(option('directory') || process.env.DREVANTA_DATA || '/var/lib/drevanta/control-plane'), recoverJobs: false });
try { if (command === 'claim') { const state = plane.bootstrap.state(), install = plane.store.get('installation', 'server'), serverIP = option('server-ip') || state?.serverIP || install?.serverIP, publicURL = option('public-url') || state?.publicURL || install?.publicURL || (serverIP ? 'https://' + serverIP : ''); console.log(plane.bootstrap.prepare({ serverIP, publicURL }).claimURL); } else if (command === 'status') console.log(JSON.stringify(plane.bootstrap.publicState()));
  else if (command === 'recover') { const install = plane.store.get('installation', 'server'), publicURL = install?.publicURL || plane.options.publicURL || ''; const outcome = await plane.issueOwnerRecovery(); console.log((publicURL || '') + '/login/#recover=' + outcome.token); console.error('Open this link within 15 minutes to set a new administrator password. All existing sessions are signed out.'); }
  else throw Error('Usage: drevanta claim | status | recover'); }
catch (error) { console.error(error.message); process.exitCode = 1; } finally { plane.close(); }
