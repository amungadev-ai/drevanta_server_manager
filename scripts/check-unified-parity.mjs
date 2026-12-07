import { readFileSync,writeFileSync,mkdirSync } from 'node:fs';
import { createHash,webcrypto } from 'node:crypto';
import assert from 'node:assert/strict';
import { JSDOM,VirtualConsole } from 'jsdom';
import { parse } from 'parse5';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import './generate-workspace-controller.mjs';

const source=readFileSync('public/reference/prototype-v1.7.html','utf8');
const manifest=JSON.parse(readFileSync('src/generated/unified-manifest.json','utf8'));
const tree=JSON.parse(readFileSync('src/generated/unified-shell.json','utf8'));
const hash=text=>createHash('sha256').update(text).digest('hex');
assert.equal(hash(source),manifest.sourceSha256);
const originalScripts=[];
function collect(node){if(node.tagName==='script')originalScripts.push(source.slice(node.sourceCodeLocation.startTag.endOffset,node.sourceCodeLocation.endTag.startOffset));for(const child of node.childNodes||[])collect(child);}
collect(parse(source,{sourceCodeLocationInfo:true}));
assert.equal(originalScripts.length,manifest.scripts.length);
const preservedScripts=manifest.scripts.map((asset,index)=>{const code=readFileSync('public'+asset.path,'utf8');assert.equal(hash(code),asset.sha256);assert.equal(code,originalScripts[index]);return code;});
const controllerScripts=manifest.scripts.map((asset,index)=>asset.path.endsWith('/workspace-runtime.js')?readFileSync('public/workspace-enhancements/workspace-controller.js','utf8'):asset.path.endsWith('/file-system.js')?readFileSync('public/workspace-enhancements/file-system-controller.js','utf8'):preservedScripts[index]);
const stripGenerated=(code)=>code.replace(/\n  \/\* BEGIN DREVANTA CONTROLLER BRIDGE \*\/[\s\S]*?\/\* END DREVANTA CONTROLLER BRIDGE \*\/\n/,'').replace(/\n    window\.DrevantaLiveWorkspace\?\.renderPage\(\);/,'');
assert.equal(stripGenerated(controllerScripts.at(-1)),preservedScripts.at(-1),'The runtime bridge may only expose existing controllers.');
for(const asset of manifest.styles)assert.equal(hash(readFileSync('public'+asset.path,'utf8')),asset.sha256);
const renderNode=(node,index)=>typeof node==='string'?node:React.createElement(node.tag,{...node.props,key:index},...node.children.map(renderNode));
const restoredHtml=readFileSync('out/index.html','utf8');
assert.ok(restoredHtml.includes('data-prototype-version="1.7"'),'Build the actual unified Next.js export before checking parity.');
const sourceLimitations=[],results=[],coveredActions=new Set(),coveredForms=new Set();
const nativeImmediate=()=>new Promise(resolve=>setImmediate(resolve));
async function settle(){for(let i=0;i<5;i++)await Promise.resolve();await nativeImmediate();for(let i=0;i<5;i++)await Promise.resolve();}

function createWindow(html,scripts,firstRun=false){
  const errors=[],popups=[],clipboard=[];const virtualConsole=new VirtualConsole();
  virtualConsole.on('error',(...args)=>errors.push(args.map(String).join(' ')));
  virtualConsole.on('jsdomError',error=>{if(error.type!=='css parsing')errors.push(error.message);});
  const dom=new JSDOM(html,{url:'https://drevanta.test/'+(firstRun?'setup/':'')+'#overview',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole});
  const w=dom.window;let seed=1327,uuid=0,id=0,now=0;const timers=new Map();
  const random=()=>{seed=(seed*16807)%2147483647;return(seed-1)/2147483646;};
  w.Math.random=random;
  const NativeDate=Date,epoch=Date.parse('2026-12-03T09:00:00Z');
  w.Date=class extends NativeDate{constructor(...args){super(...(args.length?args:[epoch+now]));}static now(){return epoch+now;}};
  Object.defineProperty(w,'crypto',{value:{subtle:webcrypto.subtle,randomUUID:()=>`00000000-0000-4000-8000-${String(++uuid).padStart(12,'0')}`,getRandomValues:array=>{for(let i=0;i<array.length;i++)array[i]=Math.floor(random()*256);return array;}}});
  w.TextEncoder=TextEncoder;w.TextDecoder=TextDecoder;w.structuredClone=structuredClone;w.Blob=Blob;w.File=File;
  w.setTimeout=(fn,delay=0,...args)=>{const timer=++id;timers.set(timer,{fn,args,due:now+Math.max(0,Number(delay)||0),interval:0});return timer;};
  w.clearTimeout=timer=>timers.delete(timer);
  w.setInterval=(fn,delay=1,...args)=>{const timer=++id;timers.set(timer,{fn,args,due:now+Math.max(1,Number(delay)||1),interval:Math.max(1,Number(delay)||1)});return timer;};
  w.clearInterval=w.clearTimeout;
  w.requestAnimationFrame=fn=>w.setTimeout(()=>fn(now),16);w.cancelAnimationFrame=w.clearTimeout;
  w.scrollTo=()=>{};w.HTMLElement.prototype.scrollIntoView=()=>{};
  w.matchMedia=query=>({matches:false,media:query,onchange:null,addEventListener(){},removeEventListener(){},addListener(){},removeListener(){},dispatchEvent(){return true;}});
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  w.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new w.Event('close'));};
  w.document.execCommand=()=>true;
  Object.defineProperty(w.navigator,'clipboard',{value:{writeText:async text=>clipboard.push(text)}});
  w.URL.createObjectURL=()=>`blob:drevanta-test-${++id}`;w.URL.revokeObjectURL=()=>{};
  w.open=()=>{const popup=new JSDOM('',{url:'https://drevanta.test/popup/',virtualConsole});popups.push(popup);return popup.window;};
  for(let i=0;i<scripts.length;i++)w.eval(scripts[i]+`\n//# sourceURL=parity-source-${i}.js`);
  async function tick(ms=0){const until=now+ms;let safety=0;while(true){await settle();const due=[...timers.entries()].filter(([,t])=>t.due<=until).sort((a,b)=>a[1].due-b[1].due||a[0]-b[0])[0];if(!due)break;if(++safety>10000)throw Error('Timer loop in parity test');const [key,timer]=due;timers.delete(key);now=timer.due;if(timer.interval)timers.set(key,{...timer,due:now+timer.interval});if(typeof timer.fn==='function')timer.fn(...timer.args);else w.eval(String(timer.fn));}now=until;await settle();}
  return {w,dom,errors,clipboard,popups,tick,close(){for(const popup of popups)popup.window.close();dom.window.close();}};
}
const pair={original:createWindow(source,originalScripts),restored:createWindow(restoredHtml,controllerScripts)};
function normalize(html){return html.replaceAll(/blob:drevanta-test-\d+/g,'blob:parity').replace(/\s+/g,' ').trim();}
function snapshot(ctx){const d=ctx.w.document;return {title:d.title,hash:ctx.w.location.hash,main:normalize(d.querySelector('#main')?.innerHTML||''),modal:normalize(d.querySelector('#modal')?.innerHTML||''),modalOpen:!!d.querySelector('#modal')?.open,values:[...d.querySelectorAll('#main input,#main select,#main textarea,#modal input,#modal select,#modal textarea')].map(e=>({id:e.id,name:e.name,value:e.value,checked:e.checked,disabled:e.disabled})),state:ctx.w.localStorage.getItem('Drevanta-prototype-v1'),clipboard:ctx.clipboard,popups:ctx.popups.map(p=>normalize(p.window.document.body.innerHTML)),errors:ctx.errors};}
async function check(name,action,verify){
  const outputs=[];
  for(const [kind,ctx]of Object.entries(pair)){await action?.(ctx);await settle();if(verify)verify(ctx);outputs.push(snapshot(ctx));}
  assert.deepEqual(outputs[1],outputs[0],`Behavior differs from v1.7: ${name}`);
  assert.deepEqual(pair.original.errors,[],`Original runtime error in ${name}: ${pair.original.errors.join('; ')}`);
  results.push({name,status:'passed'});
}
async function route(ctx,hash){ctx.w.history.replaceState(null,'','#'+hash);ctx.w.dispatchEvent(new ctx.w.HashChangeEvent('hashchange'));await ctx.tick(0);}
function button(ctx,action,extra=''){const d=ctx.w.document;return d.querySelector(`#modal[open] [data-action="${action}"]${extra}`)||d.querySelector(`[data-action="${action}"]${extra}`);}
async function click(ctx,action,extra=''){const b=button(ctx,action,extra);assert.ok(b,`Missing source control ${action}${extra}; hash=${ctx.w.location.hash}; available=${[...ctx.w.document.querySelectorAll('[data-action]')].map(n=>n.dataset.action).slice(-35).join(',')}`);coveredActions.add(action);b.click();await ctx.tick(0);}
function input(ctx,selector,value,event='input'){const el=ctx.w.document.querySelector(selector);assert.ok(el,`Missing source field ${selector}`);if(el.type==='checkbox')el.checked=!!value;else el.value=value;el.dispatchEvent(new ctx.w.Event(event,{bubbles:true}));return el;}
async function submit(ctx,id,values={}){const f=ctx.w.document.getElementById(id);assert.ok(f,`Missing source form ${id}`);for(const [name,value]of Object.entries(values)){const el=f.elements.namedItem(name);assert.ok(el,`${id}: missing field ${name}`);if(el.type==='checkbox')el.checked=!!value;else el.value=value;}coveredForms.add(id);f.dispatchEvent(new ctx.w.Event('submit',{bubbles:true,cancelable:true}));await ctx.tick(0);}
async function close(ctx){if(ctx.w.document.querySelector('#modal')?.open)await click(ctx,'close-modal');}

try{
await check('Initial overview, source shell and navigation',null,ctx=>{assert.equal(ctx.w.document.querySelectorAll('#sidebar [data-page]').length,12);assert.ok(ctx.w.document.querySelector('#drevantaFirstRun'));});
for(const page of [...Object.keys(manifest.pages),'storage'])await check(`Page: ${page}`,ctx=>route(ctx,page),ctx=>assert.ok(ctx.w.document.querySelector('#main').textContent.trim()));
for(const tab of manifest.applicationTabs)await check(`Application detail tab: ${tab}`,ctx=>route(ctx,'applications/portfolio/'+tab));
for(const section of Object.keys(manifest.workspaceSections))await check(`Workspace settings section: ${section}`,ctx=>route(ctx,'settings/'+section));
for(const tab of ['users','remote','databases'])await check(`Database collection tab: ${tab}`,async ctx=>{await route(ctx,'databases');await click(ctx,'db-main-tab',`[data-value="${tab}"]`);});
for(const id of ['db-store','db-api'])await check(`Database detail: ${id}`,ctx=>route(ctx,'databases/'+id));
for(const tab of ['users','connections','remote','overview'])await check(`Database detail subtab: ${tab}`,async ctx=>{await route(ctx,'databases/db-store');const tabButton=button(ctx,'db-detail-tab',`[data-value="${tab}"]`);if(tabButton)await click(ctx,'db-detail-tab',`[data-value="${tab}"]`);else throw Error('Unknown source tab '+tab);});
await check('Four-stage deployment opens with three sources',async ctx=>{await route(ctx,'applications');await click(ctx,'new-app');},ctx=>{assert.equal(ctx.w.document.querySelectorAll('.source-option').length,3);assert.equal(ctx.w.document.querySelectorAll('.wizard-step').length,4);});
await check('GitHub source → configure',ctx=>click(ctx,'wizard-next'),ctx=>assert.ok(ctx.w.document.querySelector('#deploy-name')));
await check('Configure validation is retained',async ctx=>{input(ctx,'#deploy-name','INVALID NAME');await click(ctx,'wizard-next');},ctx=>assert.ok(ctx.w.document.querySelector('.field-error')));
await check('Configure variables and advanced runtime fields',async ctx=>{input(ctx,'#deploy-name','parity-app');await click(ctx,'wizard-add-env');input(ctx,'[data-env-key="1"]','API_BASE');input(ctx,'[data-env-value="1"]','https://api.example.com');await click(ctx,'wizard-next');},ctx=>assert.ok(ctx.w.document.querySelector('#deploy-prefix')));
await check('Automatic URL plus optional custom domain',async ctx=>{input(ctx,'#deploy-prefix','parity-app');input(ctx,'#add-custom-domain',true,'change');input(ctx,'#deploy-domain','custom.parity.test');await click(ctx,'wizard-next');},ctx=>assert.ok(ctx.w.document.querySelector('.review-box')));
await check('Back retains configured values',ctx=>click(ctx,'wizard-back'),ctx=>assert.equal(ctx.w.document.querySelector('#deploy-domain').value,'custom.parity.test'));
await check('Deploy review',ctx=>click(ctx,'wizard-next'));
await check('Deployment stages, completion and state mutation',async ctx=>{await click(ctx,'wizard-deploy');await ctx.tick(15000);},ctx=>assert.ok(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).apps.some(a=>a.name==='parity-app')));
await check('Complete deployment management handoff',ctx=>click(ctx,'finish-deploy'));
await check('ZIP source and real bundled sample inspection',async ctx=>{await route(ctx,'applications');await click(ctx,'new-app');await click(ctx,'deployment-source','[data-source="zip"]');await click(ctx,'sample-project');await ctx.tick(0);},ctx=>assert.ok(ctx.w.document.querySelector('.archive-summary,.project-upload-summary,.upload-project-summary')||ctx.w.document.querySelector('#modal').textContent.includes('demo-node-backend.zip')));
await check('ZIP detected project → configuration',ctx=>click(ctx,'wizard-next'),ctx=>assert.ok(ctx.w.document.querySelector('#deploy-name')));
await check('ZIP wizard cancellation',ctx=>close(ctx));
await check('File manager sample archive upload',async ctx=>{await route(ctx,'files');await click(ctx,'file-section','[data-section="projects"]');await click(ctx,'fm-sample');await ctx.tick(10000);},ctx=>assert.ok(ctx.w.document.querySelector('#main').textContent.includes('demo-node-backend.zip')));
await check('File extraction review',ctx=>click(ctx,'fm-extract'),ctx=>assert.ok(ctx.w.document.querySelector('#fm-extract-form')));
await check('Extract archive into existing server file store',async ctx=>{await submit(ctx,'fm-extract-form');await ctx.tick(10000);},ctx=>assert.ok(ctx.w.document.querySelector('#main').textContent.includes('demo-node-backend')));
await check('Server-folder deployment opens with detected project',ctx=>click(ctx,'fm-new-app'),ctx=>assert.ok(ctx.w.document.querySelector('#deploy-name')));
await check('Server-folder runtime configuration',async ctx=>{input(ctx,'#deploy-name','folder-parity');await click(ctx,'wizard-next');},ctx=>assert.ok(ctx.w.document.querySelector('#deploy-prefix')));
await check('Server-folder URL review',ctx=>click(ctx,'wizard-next'),ctx=>assert.ok(ctx.w.document.querySelector('.review-box')));
await check('Server-folder deployment preserves its file-manager reference',async ctx=>{await click(ctx,'wizard-deploy');await ctx.tick(15000);},ctx=>assert.ok(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).apps.some(a=>a.name==='folder-parity'&&a.source==='folder'&&a.serverPath)));
await check('Server-folder deployment completion',ctx=>click(ctx,'finish-deploy'));
await check('Create folder modal',async ctx=>{await close(ctx);await route(ctx,'files');await click(ctx,'fm-new-folder');},ctx=>assert.ok(ctx.w.document.querySelector('#fm-folder-form')));
await check('Create folder validates path',ctx=>submit(ctx,'fm-folder-form',{name:'../bad'}),ctx=>assert.ok(ctx.w.document.querySelector('.field-error')));
await check('Create folder persists',ctx=>submit(ctx,'fm-folder-form',{name:'parity-folder'}),ctx=>assert.ok(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).fileManager.entries.some(e=>e.name==='parity-folder')));
await check('Database creation flow',async ctx=>{await route(ctx,'databases');await click(ctx,'new-db');},ctx=>assert.ok(ctx.w.document.querySelector('#new-db-form')));
await check('Database and user created together',async ctx=>{await submit(ctx,'new-db-form',{name:'parity_db',username:'parity_user',password:'Sample-Password-123!'});},ctx=>assert.ok(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).databases.some(d=>d.database==='parity_db')));
await check('Database connection modal close',ctx=>close(ctx));
await check('Database users and privileges editor',async ctx=>{await route(ctx,'databases');await click(ctx,'db-main-tab','[data-value="users"]');await click(ctx,'db-user-access');},ctx=>assert.ok(ctx.w.document.querySelector('#db-user-access-form')));
await check('Save database access',ctx=>submit(ctx,'db-user-access-form'));
await check('Add domain flow',async ctx=>{await route(ctx,'domains');await click(ctx,'new-domain');},ctx=>assert.ok(ctx.w.document.querySelector('#new-domain-form')));
await check('Add managed domain',ctx=>submit(ctx,'new-domain-form',{name:'parity.test'}),ctx=>assert.ok(ctx.w.document.querySelector('#main').textContent.includes('parity.test')));
for(const tab of ['subdomains','dns','nameservers','email','ssl','settings','overview'])await check(`Domain detail tab: ${tab}`,ctx=>click(ctx,'domain-zone-tab',`[data-value="${tab}"]`));
await check('Add subdomain flow',ctx=>click(ctx,'domain-add-subdomain'),ctx=>assert.ok(ctx.w.document.querySelector('#subdomain-form')));
await check('Create subdomain preserves destination setup',ctx=>submit(ctx,'subdomain-form',{label:'api'}),ctx=>assert.ok(ctx.w.document.querySelector('#main').textContent.includes('api.parity.test')));
await check('DNS record editor',async ctx=>{await click(ctx,'domain-zone-tab','[data-value="dns"]');await click(ctx,'dns-add-record');},ctx=>assert.ok(ctx.w.document.querySelector('#dns-record-form')));
await check('DNS change review before commit',ctx=>submit(ctx,'dns-record-form',{type:'A',name:'test',value:'192.0.2.11'}),ctx=>{assert.ok(ctx.w.document.querySelector('#modal').textContent.includes('Review DNS change'));assert.ok(!JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).dns.some(r=>r.name==='test'&&r.value==='192.0.2.11'));});
await check('DNS commit updates only reviewed record',ctx=>click(ctx,'dns-apply-change'),ctx=>assert.ok(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).dns.some(r=>r.name==='test'&&r.value==='192.0.2.11')));
await check('Cron creation flow',async ctx=>{await route(ctx,'cron');await click(ctx,'new-cron');},ctx=>assert.ok(ctx.w.document.querySelector('#new-cron-form')));
await check('Invalid cron rejected',ctx=>submit(ctx,'new-cron-form',{name:'Parity job',command:'npm run check',schedule:'bad'}),ctx=>assert.ok(ctx.w.document.querySelector('.field-error')));
await check('Cron creation persists',ctx=>submit(ctx,'new-cron-form',{name:'Parity job',command:'npm run check',schedule:'0 3 * * *',app:'portfolio'}),ctx=>assert.ok(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).jobs.some(j=>j.name==='Parity job')));
await check('Cron pause',ctx=>click(ctx,'toggle-cron'));
await check('Cron run result',async ctx=>{await click(ctx,'run-cron');await ctx.tick(10000);} );
await check('Environment variable creation',async ctx=>{await route(ctx,'applications/portfolio/environment');await click(ctx,'add-env');await submit(ctx,'env-form',{key:'PARITY_CHECK',value:'retained'});},ctx=>assert.ok(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).apps.find(a=>a.id==='portfolio').env.some(e=>e.key==='PARITY_CHECK')));
await check('Stop application',async ctx=>{await route(ctx,'applications/portfolio');await click(ctx,'app-stop');await ctx.tick(10000);},ctx=>assert.equal(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).apps.find(a=>a.id==='portfolio').status,'Stopped'));
await check('Start application',async ctx=>{await click(ctx,'app-start');await ctx.tick(10000);},ctx=>assert.notEqual(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).apps.find(a=>a.id==='portfolio').status,'Stopped'));
await check('Logs from same application runtime',ctx=>route(ctx,'applications/portfolio/logs'));
await check('Application deletion confirmation and invalid name',async ctx=>{await route(ctx,'applications/portfolio/settings');await click(ctx,'app-delete');await submit(ctx,'app-delete-form',{confirmation:'wrong-name'});},ctx=>assert.ok(ctx.w.document.querySelector('.field-error')));
await check('Cancel deletion retains application',ctx=>close(ctx));
await check('API token creation flow',async ctx=>{await route(ctx,'settings/api');await click(ctx,'api-token-new');},ctx=>assert.ok(ctx.w.document.querySelector('#api-token-form')));
await check('Scoped API token creation',ctx=>submit(ctx,'api-token-form',{name:'Parity token'}),ctx=>assert.ok(ctx.w.document.querySelector('#modal').textContent.includes('demo_')));
await check('API token close',ctx=>close(ctx));
for(const pageAction of [{page:'websites',action:'website-create'},{page:'services',action:'service-plan'},{page:'servers',action:'server-register'},{page:'backups',action:'backup-create'},{page:'overview',action:'ai-assistant'},{page:'overview',action:'help'},{page:'overview',action:'notifications'},{page:'settings/security',action:'access-management'},{page:'settings/security',action:'mfa-setup'}])await check(`Original preview remains explicit: ${pageAction.action}`,async ctx=>{await route(ctx,pageAction.page);if(['access-management','mfa-setup'].includes(pageAction.action)&&!button(ctx,pageAction.action)){if(!sourceLimitations.some(x=>x.action===pageAction.action))sourceLimitations.push({action:pageAction.action,location:pageAction.page,reason:'The original settings renderer overwrites its earlier MFA/member-management block. The handler is preserved but its control is not reachable in the original UI.'});return;}await click(ctx,pageAction.action);assert.ok(ctx.w.document.querySelector('#modal').open);await close(ctx);});

await check('File manager path/address form',async ctx=>{await route(ctx,'files');await click(ctx,'file-section','[data-section="projects"]');await submit(ctx,'fm-address-form',{path:JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).fileManager.root});});
await check('Database user creation',async ctx=>{await route(ctx,'databases');await click(ctx,'db-main-tab','[data-value="users"]');await click(ctx,'db-new-user');await submit(ctx,'db-user-form',{name:'parity_reader'});},ctx=>assert.ok(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).databaseUsers.some(u=>u.name==='parity_reader')));
await check('Database grant existing user',async ctx=>{await route(ctx,'databases/db-store');await click(ctx,'db-assign-user');const state=JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1'));const user=state.databaseUsers.find(u=>u.name==='parity_reader');await submit(ctx,'db-assign-form',{userId:user.id,role:'reader'});});
await check('Database scoped privilege editing',async ctx=>{await route(ctx,'databases/db-store');await click(ctx,'db-permissions');await submit(ctx,'db-permission-form',{role:'reader'});});
await check('Database password reset',async ctx=>{await route(ctx,'databases');await click(ctx,'db-main-tab','[data-value="users"]');await click(ctx,'db-password');await submit(ctx,'db-password-form',{password:'Changed-Sample-Password-123!'});});
await check('Database application connection variable',async ctx=>{await route(ctx,'databases/db-store');await click(ctx,'db-link-app');await submit(ctx,'db-link-form',{appId:'portfolio',variable:'PARITY_DATABASE_URL'});},ctx=>assert.ok(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).apps.find(a=>a.id==='portfolio').env.some(e=>e.key==='PARITY_DATABASE_URL')));
await check('Database service remote-access form',async ctx=>{await route(ctx,'databases');await click(ctx,'db-main-tab','[data-value="remote"]');const form=ctx.w.document.querySelector('.db-remote-form');await submit(ctx,form.id);});
await check('Domain routing assignment',async ctx=>{const state=JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')),zone=state.domainZones.find(z=>z.name==='parity.test');await route(ctx,'domains/'+zone.id);await click(ctx,'domain-zone-tab','[data-value="settings"]');await submit(ctx,'domain-routing-form',{kind:'application',appId:'portfolio'});});
await check('Subdomain destination assignment',async ctx=>{await click(ctx,'domain-zone-tab','[data-value="subdomains"]');await click(ctx,'domain-destination');await submit(ctx,'domain-destination-form',{kind:'application',appId:'storefront'});});
await check('Nameserver infrastructure form',async ctx=>{await click(ctx,'domain-zone-tab','[data-value="nameservers"]');await submit(ctx,'dns-infrastructure-form');});
await check('Per-domain DNS hosting preference',ctx=>submit(ctx,'domain-settings-form',{dnsMode:'managed'}));
await check('SSL selection and automatic request form',async ctx=>{await click(ctx,'domain-zone-tab','[data-value="ssl"]');await click(ctx,'ssl-select-all');await submit(ctx,'ssl-request-form');});
await check('Custom SSL form rejects arbitrary certificate material',async ctx=>{await click(ctx,'ssl-custom');await submit(ctx,'ssl-custom-form',{certificate:'not-a-certificate',privateKey:'not-a-key'});},ctx=>assert.ok(ctx.w.document.querySelector('#ssl-custom-form .field-error')));
await check('Custom SSL accepts real PEM material',async ctx=>{const {execFileSync}=await import('node:child_process');const {mkdtempSync}=await import('node:fs');const {join}=await import('node:path');const {tmpdir}=await import('node:os');const directory=mkdtempSync(join(tmpdir(),'parity-'));const keyPath=join(directory,'key.pem');execFileSync('/usr/bin/openssl',['genpkey','-algorithm','RSA','-pkeyopt','rsa_keygen_bits:2048','-out',keyPath]);const key=execFileSync('/usr/bin/openssl',['pkey','-in',keyPath],{encoding:'utf8'});const certificate=execFileSync('/usr/bin/openssl',['req','-new','-x509','-key',keyPath,'-subj','/CN=parity.example.com','-days','30'],{encoding:'utf8'});await click(ctx,'ssl-select-all');await submit(ctx,'ssl-custom-form',{certificate,privateKey:key});});
await check('Custom SSL modal closes and clears PEM inputs',ctx=>close(ctx));
await check('Storage API scoped credential creation',async ctx=>{await route(ctx,'storage');await click(ctx,'storage-api');await submit(ctx,'storage-key-form',{name:'Parity storage reader'});},ctx=>assert.ok(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).storageKeys.some(k=>k.name==='Parity storage reader')));
await check('Storage API credential revocation',async ctx=>{await close(ctx);await click(ctx,'storage-api');await click(ctx,'storage-revoke');});
await check('Storage API dialog close',ctx=>close(ctx));
await check('Stored-file expiring link generation',async ctx=>{await click(ctx,'media-link');await submit(ctx,'media-link-form');},ctx=>assert.ok(ctx.w.document.querySelector('#token-output').textContent.includes('expires=')));
await check('Stored-file link close',ctx=>close(ctx));
await check('Application source preferences',async ctx=>{await route(ctx,'applications/portfolio/settings');await submit(ctx,'app-settings',{branch:'main'});});
await check('Application runtime configuration',ctx=>submit(ctx,'runtime-settings'));
await check('Application health, network and limits',ctx=>submit(ctx,'app-policy-form',{port:'3000',memoryMB:'512',healthPath:'/health'}));
await check('Application rename preserves automatic URL',async ctx=>{ctx.originalDomain=JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).apps.find(a=>a.id==='portfolio').defaultDomain;await submit(ctx,'app-general-form',{name:'portfolio-renamed'});},ctx=>assert.equal(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).apps.find(a=>a.id==='portfolio').defaultDomain,ctx.originalDomain));
await check('Workspace identity form',async ctx=>{await route(ctx,'settings/general');await submit(ctx,'workspace-general-form',{name:'Parity workspace'});},ctx=>assert.equal(JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1')).workspace.name,'Parity workspace'));
await check('General profile and regional preferences',ctx=>submit(ctx,'general-preferences-form',{displayName:'Parity Admin',contactEmail:''}));
await check('Server identity form',async ctx=>{await route(ctx,'settings/infrastructure');await submit(ctx,'server-settings',{serverName:'Parity server'});});
await check('Security preference form',async ctx=>{await route(ctx,'settings/security');await submit(ctx,'security-preferences-form');});
await check('Webhook preferences stay local',async ctx=>{await route(ctx,'settings/integrations');await submit(ctx,'workspace-webhook-form',{url:'https://hooks.example.test/events',enabled:false});});
await check('Account password mismatch feedback',async ctx=>{await route(ctx,'settings/account');await submit(ctx,'change-password-form',{currentPassword:'Old-Demo-Password',newPassword:'New-Demo-Password-123!',confirmPassword:'does-not-match'});},ctx=>assert.ok(ctx.w.document.querySelector('#toast-region').textContent.includes('do not match')));
await check('Account password preview validation',ctx=>submit(ctx,'change-password-form',{currentPassword:'Old-Demo-Password',newPassword:'New-Demo-Password-123!',confirmPassword:'New-Demo-Password-123!'}));
await check('Delete application typed confirmation and dependent resources',async ctx=>{await route(ctx,'applications/portfolio/settings');await click(ctx,'app-delete');await submit(ctx,'app-delete-form',{confirmation:'portfolio-renamed'});},ctx=>{const state=JSON.parse(ctx.w.localStorage.getItem('Drevanta-prototype-v1'));assert.ok(!state.apps.some(a=>a.id==='portfolio'));assert.ok(state.databases.some(d=>d.id==='db-store'));assert.ok(state.fileManager.entries.length);});
await check('Paused orphan cron job reassignment',async ctx=>{await route(ctx,'cron');await click(ctx,'cron-assign');await submit(ctx,'cron-assign-form',{appId:'storefront'});});
await check('Source palette cycle',async ctx=>{ctx.w.document.getElementById('dv-palette-cycle').click();await ctx.tick(0);},ctx=>assert.equal(ctx.w.document.documentElement.dataset.palette,'slate'));
await check('Source dark-mode toggle',async ctx=>{ctx.w.document.getElementById('dv-mode-toggle').click();await ctx.tick(0);},ctx=>assert.ok(ctx.w.document.documentElement.classList.contains('dark')));
await check('Sidebar collapse preference',ctx=>click(ctx,'sidebar-collapse'),ctx=>assert.ok(ctx.w.document.body.classList.contains('sidebar-collapsed')));
await check('Original setup completion handoff',async ctx=>{const frame=ctx.w.document.getElementById('drevantaFirstRun');ctx.w.dispatchEvent(new ctx.w.MessageEvent('message',{source:frame.contentWindow,data:{type:'drevanta-setup-complete'}}));},ctx=>assert.ok(ctx.w.document.getElementById('drevantaFirstRun').classList.contains('is-complete')));
for(const hash of ['not-a-page','applications/not-an-app','domains/not-a-domain','databases/not-a-db'])await check(`Original missing-resource behavior: ${hash}`,ctx=>route(ctx,hash));

const originalFirstRun=Buffer.from(pair.original.w.document.getElementById('drevantaFirstRun').getAttribute('src').split(',')[1],'base64').toString('utf8');
const extractedFirstRun=readFileSync('public/unified-v1.7/first-run-source.html','utf8');assert.equal(originalFirstRun,extractedFirstRun);
function setupCodes(html){const doc=new JSDOM(html);const codes=[...doc.window.document.scripts].map(s=>s.textContent);doc.window.close();return codes;}
const setupPair=[createWindow(originalFirstRun,setupCodes(originalFirstRun),true),createWindow(extractedFirstRun,setupCodes(extractedFirstRun),true)];
async function setupCheck(name,action,verify){for(const ctx of setupPair){await action(ctx);await ctx.tick(0);verify(ctx);}assert.equal(normalize(setupPair[0].w.document.body.innerHTML),normalize(setupPair[1].w.document.body.innerHTML));results.push({name,status:'passed'});}
const visibleScreen=ctx=>[...ctx.w.document.querySelectorAll('[id^="screen"]')].find(el=>!el.classList.contains('hidden'))?.id;
await setupCheck('Setup: invalid claim token',async ctx=>{ctx.w.document.getElementById('token').value='short';ctx.w.verifyClaimToken(ctx.w.document.querySelector('#screen0 .btn.primary'));},ctx=>assert.ok(ctx.w.document.getElementById('claimError').textContent));
await setupCheck('Setup: token claim → admin creation',async ctx=>{ctx.w.document.getElementById('token').value='demo-claim-token-123456';ctx.w.verifyClaimToken(ctx.w.document.querySelector('#screen0 .btn.primary'));await ctx.tick(10000);},ctx=>assert.equal(visibleScreen(ctx),'screen1'));
await setupCheck('Setup: account validation',async ctx=>{ctx.w.createAdminAccount(ctx.w.document.querySelector('#screen1 .btn.primary'));},ctx=>assert.ok(ctx.w.document.getElementById('adminError').textContent));
await setupCheck('Setup: administrator creation',async ctx=>{for(const [id,value]of Object.entries({username:'serveradmin',email:'admin@example.test',password:'Example-Password-123!',confirm:'Example-Password-123!'}))ctx.w.document.getElementById(id).value=value;ctx.w.createAdminAccount(ctx.w.document.querySelector('#screen1 .btn.primary'));await ctx.tick(10000);},ctx=>assert.equal(visibleScreen(ctx),'screen2'));
await setupCheck('Setup: MFA validation',async ctx=>{ctx.w.document.getElementById('mfaCode').value='123';ctx.w.completeMfa(true,ctx.w.document.querySelector('#screen2 .btn.primary'));},ctx=>assert.ok(ctx.w.document.getElementById('mfaError').textContent));
await setupCheck('Setup: MFA enabled',async ctx=>{ctx.w.document.getElementById('mfaCode').value='123456';ctx.w.completeMfa(true,ctx.w.document.querySelector('#screen2 .btn.primary'));await ctx.tick(10000);},ctx=>assert.equal(visibleScreen(ctx),'screen3'));
await setupCheck('Setup: custom domain choice',async ctx=>{ctx.w.addressMode('domain');ctx.w.continueAddressChoice();},ctx=>assert.equal(visibleScreen(ctx),'screen4'));
await setupCheck('Setup: DNS check and review',async ctx=>{ctx.w.document.getElementById('domain').value='panel.example.test';ctx.w.checkDomainDns(ctx.w.document.getElementById('checkDnsBtn'));await ctx.tick(10000);ctx.w.saveAddress();},ctx=>{assert.equal(visibleScreen(ctx),'screen5');assert.equal(ctx.w.document.getElementById('reviewAddress').textContent,'https://panel.example.test');});
await setupCheck('Setup: finish installation',async ctx=>{ctx.w.finishSetup(ctx.w.document.querySelector('#screen5 .btn.primary'));await ctx.tick(10000);},ctx=>assert.equal(visibleScreen(ctx),'screen6'));
for(const ctx of setupPair)ctx.close();

const missingFixedFormHandlers=manifest.formHandlers.filter(name=>!coveredForms.has(name));
assert.deepEqual(missingFixedFormHandlers,[],'Every original fixed form handler needs a submitted comparison scenario.');
const report={fixedFormsCompared:manifest.formHandlers.length,missingFixedFormHandlers,sourceLimitations,sourceSha256:manifest.sourceSha256,verbatimScripts:manifest.scripts.length,verbatimStyles:manifest.styles.length,sourceInventory:{pages:Object.keys(manifest.pages).length,actionBranches:manifest.actionHandlers.length,forms:manifest.formHandlers.length,setupScreens:manifest.firstRun.screens.length},differentialScenarios:results.length,actionsExercised:[...coveredActions].sort(),formsSubmitted:[...coveredForms].sort(),results,limits:['DOM-level differential tests use the same dialog, clipboard, clock and browser API polyfills for both versions.','Actual browser rendering, native focus/dialog integration, responsive layout, file-picker and assistive-technology behavior remain unverified.','Preserving original preview behavior does not implement the prototype’s planned backend or missing standalone pages.']};
mkdirSync('docs/parity',{recursive:true});writeFileSync('docs/parity/verification.json',JSON.stringify(report,null,2)+'\n');
console.log(`Passed ${results.length} differential scenarios; ${manifest.scripts.length} scripts and ${manifest.styles.length} styles are byte-identical to v1.7. Exercised ${coveredActions.size} action names and ${coveredForms.size} form handlers.`);
}catch(error){console.error('Parity check stopped after',results.length,'passing scenarios.');throw error;}finally{for(const ctx of Object.values(pair))ctx.close();}
