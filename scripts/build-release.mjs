import { cp, copyFile, mkdir, readFile, readdir, realpath, rm, writeFile, lstat, chmod } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
const args=process.argv.slice(2), option=name=>{const index=args.indexOf('--'+name);return index<0?undefined:args[index+1];};
const version=(await readFile('VERSION','utf8')).trim(),commit=option('commit')||process.env.GITHUB_SHA;
if(!/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9.]+)?$/.test(version)||!/^[a-f0-9]{40}$/.test(commit||''))throw Error('Choose a release version and full source commit.');
if(process.platform!=='linux'||process.arch!=='x64')throw Error('This release target is Linux x64.');
const output=resolve(option('output')||'var/releases'),runtime=await realpath(option('runtime')||process.execPath),license=option('node-license')||resolve(dirname(runtime),'..','LICENSE'),stage=join(output,'package');
await mkdir(output,{recursive:true});await rm(stage,{recursive:true,force:true});await mkdir(stage);await cp('out',join(stage,'ui'),{recursive:true});await mkdir(join(stage,'server'));
for(const name of await readdir('server'))if(name.endsWith('.mjs')||['openapi.json','host-agent.py','console_tls.py','ssh_host.py','mail_tls.py','mail_client.py','mail-image.json'].includes(name))await copyFile(join('server',name),join(stage,'server',name));
if(process.env.DREVANTA_MAIL_IMAGE){if(!/^ghcr\.io\/docker-mailserver\/docker-mailserver@sha256:[a-f0-9]{64}$/.test(process.env.DREVANTA_MAIL_IMAGE))throw Error('Use the tested mail service digest.');await writeFile(join(stage,'server/mail-image.json'),JSON.stringify({image:process.env.DREVANTA_MAIL_IMAGE})+'\n');}
await mkdir(join(stage,'deploy'));for(const name of ['install.py','management.py','update.py','fresh.py','release_payload.py','control_backup.py'])await copyFile(join('deploy',name),join(stage,'deploy',name));
await mkdir(join(stage,'runtime/bin'),{recursive:true});await copyFile(runtime,join(stage,'runtime/bin/node'));await chmod(join(stage,'runtime/bin/node'),0o755);
await mkdir(join(stage,'licenses'));await copyFile(license,join(stage,'licenses/NODE-LICENSE.txt'));await copyFile('docs/FONT-LICENSES.txt',join(stage,'licenses/FONT-LICENSES.txt'));await copyFile('docs/THIRD-PARTY-LICENSES.txt',join(stage,'licenses/THIRD-PARTY-LICENSES.txt'));await copyFile('VERSION',join(stage,'VERSION'));
const files={};async function checksum(path){const hash=createHash('sha256');for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest('hex');}
async function inventory(directory){for(const name of(await readdir(directory)).sort()){const path=join(directory,name),stat=await lstat(path);if(stat.isSymbolicLink())throw Error('Release symlinks are not allowed.');if(stat.isDirectory())await inventory(path);else if(stat.isFile())files[relative(stage,path)]=await checksum(path);else throw Error('Releases can only contain regular files.');}}
await inventory(stage);const certbotImage=process.env.DREVANTA_CERTBOT_IMAGE||'docker.io/certbot/certbot:v5.10.0';if(!/^(?:docker.io\/)?certbot\/certbot(?:@sha256:[a-f0-9]{64}|:v5\.10\.0)$/.test(certbotImage))throw Error('Use the verified ACME image.');
await writeFile(join(stage,'release.json'),JSON.stringify({version,platform:'linux-x64',sourceCommit:commit,nodeVersion:process.version,certbotImage,files},null,2)+'\n');
const archive=join(output,`drevanta-${version}-linux-x64.tar.gz`);await new Promise((resolvePromise,reject)=>{const command=spawn('tar',['--sort=name','--mtime=@0','--owner=0','--group=0','--numeric-owner','--format=posix','--pax-option=delete=atime,delete=ctime','-czf',archive,'-C',stage,'.'],{stdio:['ignore','inherit','inherit']});command.on('error',reject);command.on('exit',code=>code===0?resolvePromise():reject(Error('Release packaging failed.')));});
await writeFile(join(output,'SHA256SUMS'),await checksum(archive)+'  '+archive.split('/').pop()+'\n');console.log(JSON.stringify({version,archive,sourceCommit:commit,files:Object.keys(files).length}));
