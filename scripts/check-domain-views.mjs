import { readFileSync,writeFileSync,mkdirSync } from 'node:fs';
import { webcrypto,createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { JSDOM,VirtualConsole } from 'jsdom';
import postcss from 'postcss';

const manifest=JSON.parse(readFileSync('src/generated/unified-manifest.json','utf8'));
const scripts=manifest.scripts.map(asset=>readFileSync('public'+asset.path,'utf8'));
const extension=readFileSync('public/workspace-enhancements/domains.js','utf8');
const refinements=['mail-preview.js','console.js'].map(file=>readFileSync('public/workspace-enhancements/'+file,'utf8'));
const stylesheet=readFileSync('public/workspace-enhancements/domains.css','utf8');
const reviewedStylesheet=readFileSync('public/workspace-enhancements/console.css','utf8');
const css=postcss.parse(stylesheet+'\n'+reviewedStylesheet);
const source=readFileSync('public/reference/prototype-v1.7.html','utf8');
const checks=[];
const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
async function settle(){await tick();await tick();}
function boot(preference){
  const errors=[],console=new VirtualConsole();console.on('error',(...args)=>errors.push(args.map(String).join(' ')));console.on('jsdomError',error=>{if(error.type!=='css parsing')errors.push(error.message);});
  const dom=new JSDOM(source,{url:'https://drevanta.test/#domains',runScripts:'outside-only',pretendToBeVisual:true,virtualConsole:console});
  const w=dom.window;w.TextEncoder=TextEncoder;w.TextDecoder=TextDecoder;w.structuredClone=structuredClone;w.Blob=Blob;w.File=File;
  Object.defineProperty(w,'crypto',{value:webcrypto});w.scrollTo=()=>{};w.HTMLElement.prototype.scrollIntoView=()=>{};
  w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};w.HTMLDialogElement.prototype.close=function(){this.open=false;};
  w.matchMedia=query=>({matches:false,media:query,addEventListener(){},removeEventListener(){}});
  if(preference!==undefined)w.localStorage.setItem('drevanta-domains-layout-v1',preference);
  for(const script of scripts)w.eval(script);
  const stateBefore=w.localStorage.getItem('Drevanta-prototype-v1');w.eval(extension);for(const script of refinements)w.eval(script);
  return {w,dom,errors,stateBefore};
}
const ctx=boot();const d=ctx.w.document;
async function check(name,run){await run();await settle();assert.deepEqual(ctx.errors,[],`Runtime errors in ${name}`);checks.push({name,status:'passed'});}
async function route(hash){ctx.w.history.replaceState(null,'','#'+hash);ctx.w.dispatchEvent(new ctx.w.HashChangeEvent('hashchange'));await settle();}
function choose(view){ctx.w.DrevantaDomainViews.setView(view);}
function sourceClick(action,extra=''){const button=d.querySelector(`#modal[open] [data-action="${action}"]${extra}`)||d.querySelector(`[data-action="${action}"]${extra}`);assert.ok(button,`Missing original control ${action}`);button.click();}
async function addDomain(name){sourceClick('new-domain');const form=d.getElementById('new-domain-form');assert.ok(form);form.elements.namedItem('name').value=name;form.dispatchEvent(new ctx.w.Event('submit',{bubbles:true,cancelable:true}));await settle();await route('domains');}
function rule(selector,property){const values=[];css.walkRules(r=>{if(r.parent.type==='root'&&r.selector===selector)for(const node of r.nodes)if(node.type==='decl'&&node.prop===property)values.push(node.value);});return values.at(-1);}
try{
await check('Domain overview stays a compact list without a view toggle',async()=>{assert.equal(d.querySelector('.domain-zone-list').dataset.domainLayout,'list');assert.equal(d.querySelectorAll('.domain-view-toggle').length,0);assert.ok(d.getElementById('domain-search'));});
await check('Initial enhancement does not write the original application state',async()=>{assert.equal(ctx.w.localStorage.getItem('Drevanta-prototype-v1'),ctx.stateBefore);});
await check('Statistics retain source values and use the singular domain label',async()=>{const stats=d.querySelector('.domain-overview-strip');assert.ok(stats.textContent.includes('1 domain'));assert.ok(!stats.textContent.includes('1 domains'));assert.equal(stats.querySelector('strong').textContent,'1');});
await check('Address view preference does not change domain overview layout or links',async()=>{const cards=[...d.querySelectorAll('.domain-zone-card')],links=cards.map(card=>card.querySelector('.domain-manage-button').getAttribute('href'));choose('grid');assert.equal(d.querySelector('.domain-zone-list').dataset.domainLayout,'list');assert.equal(ctx.w.localStorage.getItem('drevanta-domains-layout-v1'),'grid');assert.deepEqual([...d.querySelectorAll('.domain-zone-card')],cards);assert.deepEqual(cards.map(card=>card.querySelector('.domain-manage-button').getAttribute('href')),links);});
await check('Original Add domain workflow remains available',async()=>{await addDomain('alpha.test');assert.equal(d.querySelector('.domain-zone-list').dataset.domainLayout,'list');assert.ok(d.querySelector('[data-zone-name="alpha.test"]'));});
await check('Multiple domains and a 60-character label are preserved',async()=>{await addDomain('beta.test');await addDomain('a'.repeat(60)+'.test');assert.equal(d.querySelectorAll('.domain-zone-card').length,4);assert.equal(d.querySelector('[data-zone-name="'+('a'.repeat(60)+'.test')+'"] .domain-zone-title').textContent,'a'.repeat(60)+'.test');});
await check('Search filters the original domain cards',async()=>{const input=d.getElementById('domain-search');input.value='beta';input.dispatchEvent(new ctx.w.Event('input',{bubbles:true}));await settle();let visible=[...d.querySelectorAll('.domain-zone-card')].filter(c=>!c.hidden);assert.deepEqual(visible.map(c=>c.dataset.zoneName),['beta.test']);choose('list');assert.equal(input.value,'beta');assert.deepEqual([...d.querySelectorAll('.domain-zone-card')].filter(c=>!c.hidden).map(c=>c.dataset.zoneName),['beta.test']);assert.ok(d.querySelector('.domain-view-live').textContent.includes('Showing 1 of 4 domains'));});
await check('Status filters retain a compact list without recreating the toggle',async()=>{d.getElementById('domain-search').value='';d.getElementById('domain-search').dispatchEvent(new ctx.w.Event('input',{bubbles:true}));sourceClick('domain-filter','[data-value="connected"]');await settle();assert.equal(d.querySelector('.domain-zone-list').dataset.domainLayout,'list');for(const card of d.querySelectorAll('.domain-zone-card'))assert.equal(card.hidden,card.dataset.zoneStatus!=='connected');assert.equal(d.querySelectorAll('.domain-view-toggle').length,0);});
await check('No-match state survives view changes',async()=>{sourceClick('domain-filter','[data-value="all"]');await settle();const input=d.getElementById('domain-search');input.value='no-such-domain.invalid';input.dispatchEvent(new ctx.w.Event('input',{bubbles:true}));await settle();assert.equal(d.getElementById('domain-no-results').hidden,false);choose('grid');assert.equal(d.getElementById('domain-no-results').hidden,false);assert.ok([...d.querySelectorAll('.domain-zone-card')].every(card=>card.hidden));});
await check('Returning from details retains the root list and original DNS controls',async()=>{await route('domains/zone-example');assert.ok(!d.getElementById('main').classList.contains('domain-workspace'));assert.equal(d.querySelector('.domain-view-toggle'),null);sourceClick('domain-zone-tab','[data-value="dns"]');await settle();assert.ok(d.querySelector('.dns-record-table'));assert.ok(d.querySelector('[data-action="dns-add-record"]'));await route('domains');assert.equal(d.querySelector('.domain-zone-list').dataset.domainLayout,'list');assert.equal(d.querySelectorAll('.domain-view-toggle').length,0);});
await check('Enhancement stays out of unrelated pages',async()=>{await route('databases');assert.equal(d.querySelector('.domain-view-toggle'),null);assert.equal(d.getElementById('main').classList.contains('domain-workspace'),false);await route('domains');assert.equal(d.querySelector('.domain-zone-list').dataset.domainLayout,'list');});
await check('Stored address preference does not bring back the root toggle',async()=>{const saved=boot('grid');try{assert.equal(saved.w.document.querySelector('.domain-zone-list').dataset.domainLayout,'list');assert.equal(saved.w.document.querySelector('.domain-view-toggle'),null);assert.equal(saved.w.DrevantaDomainViews.getView(),'grid');assert.deepEqual(saved.errors,[]);}finally{saved.dom.window.close();}});
await check('An invalid saved preference falls back to list',async()=>{const invalid=boot('unexpected');try{assert.equal(invalid.w.document.querySelector('.domain-zone-list').dataset.domainLayout,'list');}finally{invalid.dom.window.close();}});
await check('Storage failure does not block toggling',async()=>{const prototype=Object.getPrototypeOf(ctx.w.localStorage),original=prototype.setItem;try{prototype.setItem=()=>{throw Error('storage unavailable');};choose('list');assert.equal(d.querySelector('.domain-zone-list').dataset.domainLayout,'list');}finally{prototype.setItem=original;}});
await check('Repeated initialization cannot recreate removed controls',async()=>{ctx.w.eval(extension);ctx.w.DrevantaDomainViews.refresh();assert.equal(d.querySelectorAll('.domain-view-toggle').length,0);});
await check('Desktop row allocates icon, identity and action without a status column',async()=>{const selector='html.dv-unified main.domain-workspace .domain-zone-card-top';assert.equal(rule(selector,'grid-template-areas'),'"icon identity manage"');assert.equal(rule(selector,'grid-template-columns'),'32px minmax(0,1fr) auto');assert.equal(d.querySelector('.domain-zone-status'),null);});
await check('Stats, summary, and tab counters have explicit spacing',async()=>{assert.equal(rule('.dv-unified .domain-workspace .domain-overview-strip','gap'),'12px 20px');assert.equal(rule('.dv-unified .domain-workspace .domain-filter-tabs .tab','gap'),'8px');assert.equal(rule('.dv-unified .domain-workspace .domain-list-summary','gap'),'8px 12px');});
await check('Responsive layouts retain the action and long-name wrapping',async()=>{assert.ok(rule('.dv-unified .domain-workspace .domain-zone-title','overflow-wrap')==='anywhere');const queryRules=[];css.walkAtRules('container',r=>queryRules.push(r.params));assert.ok(queryRules.includes('domains-workspace (max-width:760px)'));assert.ok(queryRules.includes('domains-workspace (max-width:520px)'));assert.equal(rule('.dv-unified .domain-workspace .domain-zone-list>.domain-zone-card[hidden],.dv-unified .domain-workspace #domain-no-results[hidden]','display'),'none');});
await check('DNS row padding is compact and touch targets are retained',async()=>{assert.equal(rule('.dv-unified main .dns-record-table td','padding'),'6px 12px');assert.equal(rule('.dv-unified main .dns-record-table th','padding'),'8px 12px');let touchTarget=false;css.walkAtRules('media',at=>{if(at.params==='(pointer:coarse)')at.walkRules(r=>{if(r.selector==='.dv-unified main .dns-record-table .icon-button')touchTarget=r.nodes.some(n=>n.prop==='min-height'&&n.value==='44px');});});assert.ok(touchTarget);});
const report={stylesheetSha256:createHash('sha256').update(stylesheet+'\n'+reviewedStylesheet).digest('hex'),sourceSha256:manifest.sourceSha256,enhancementSha256:createHash('sha256').update([extension,...refinements].join('\n')).digest('hex'),checks:checks.length,results:checks,limits:['Interaction tests use jsdom and native-dialog polyfills.','Responsive rules and spacing are checked as CSS contracts; actual browser layout and native focus rendering remain unverified because the preview relay is unavailable.']};
mkdirSync('docs/parity',{recursive:true});writeFileSync('docs/parity/domain-views.json',JSON.stringify(report,null,2)+'\n');
console.log(`Passed ${checks.length} Domains & DNS checks: compact root list, source workflows, filters, address preferences, layout rules and DNS density.`);
}finally{ctx.dom.window.close();}
