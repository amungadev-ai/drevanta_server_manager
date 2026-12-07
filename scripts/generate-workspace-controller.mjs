import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

// Keep the supplied source immutable. Only expose its existing controllers.
const path = 'public/unified-v1.7/workspace-runtime.js';
const source = readFileSync(path, 'utf8');
const manifest = JSON.parse(readFileSync('src/generated/unified-manifest.json', 'utf8'));
if (createHash('sha256').update(source).digest('hex') !== manifest.scripts.find(asset => asset.path.endsWith('/workspace-runtime.js')).sha256) throw Error('The workspace source changed.');
const end = source.lastIndexOf('})();');
if (end < 0 || source.slice(end).trim() !== '})();') throw Error('The original controller boundary changed.');
const bridge = `
  /* BEGIN DREVANTA CONTROLLER BRIDGE */
  window.DrevantaWorkspaceController=Object.freeze({
    state,ui,render,head,sectionTitle,appCard,appControls,startWizard,renderWizard,captureWizard,readProjectUpload,
    sampleProjectFile,selectServerFolder,openManagedFolder,repositories,
    setModal,closeModal,toast,icons:ic,escape:e,
    dnsDraft:()=>dnsDraft,reviewDnsChange,centralLogRows,

    wizard:()=>wizard,
    resetWizard:()=>{wizard=null;uploadedArchive=null;deploymentInProgress=false;fileOperationInProgress=false;},
    setBusy:value=>{deploymentInProgress=!!value;}
  });
  /* END DREVANTA CONTROLLER BRIDGE */
`;
writeFileSync('public/workspace-enhancements/workspace-controller.js', source.slice(0, end).replace("    main.querySelectorAll('[data-icon]')", "    window.DrevantaLiveWorkspace?.renderPage();\n    main.querySelectorAll('[data-icon]')") + bridge + source.slice(end));
const filesPath = '/unified-v1.7/file-system.js';
const files = readFileSync('public' + filesPath, 'utf8');
if (createHash('sha256').update(files).digest('hex') !== manifest.scripts.find(asset => asset.path === filesPath).sha256) throw Error('The filesystem source changed.');
const filesController = files.replace("const ROOT='/home/Drevanta/projects';", "let ROOT='/home/Drevanta/projects';").replace('Object.freeze({ROOT,', "Object.freeze({get ROOT(){return ROOT;},setRoot(value){if(typeof value!=='string'||!value.startsWith('/')||value.split('/').includes('..')||/[\\u0000-\\u001f]/.test(value))throw Error('Invalid workspace root.');ROOT=value.replace(/\\/$/,'');},");
writeFileSync('public/workspace-enhancements/file-system-controller.js', filesController);

const domainPath = '/unified-v1.7/domain-model.js', domainSource = readFileSync('public' + domainPath, 'utf8');
if (createHash('sha256').update(domainSource).digest('hex') !== manifest.scripts.find(asset => asset.path === domainPath).sha256) throw Error('The original domain model changed.');
writeFileSync('public/workspace-enhancements/domain-model-controller.js', domainSource.replace('function routeStatus(state,route){', 'function routeStatus(state,route){if(route.liveStatus)return route.liveStatus;').replace('function zoneStatus(state,zone){', 'function zoneStatus(state,zone){if(zone.liveStatus)return zone.liveStatus;'));
