
/* Browser-local filesystem model for the file manager walkthrough. */
(() => {
  'use strict';
  const ROOT='/home/Drevanta/projects';
  const now=()=>new Date().toISOString();
  const id=()=>`file-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,8)}`;
  const fail=message=>{throw new Error(message);};
  function normalize(value){
    const input=String(value||'').trim().replaceAll('\\','/');
    if(!input.startsWith('/')||/[\u0000-\u001f\u007f]/.test(input)||input.split('/').includes('..'))fail('Choose an absolute folder path inside '+ROOT+'.');
    const result='/'+input.split('/').filter(part=>part&&part!=='.').join('/');
    if(result!==ROOT&&!result.startsWith(ROOT+'/'))fail('Choose a folder inside '+ROOT+'.');
    return result;
  }
  const parent=path=>path===ROOT?ROOT:path.slice(0,path.lastIndexOf('/'));
  const name=path=>path.slice(path.lastIndexOf('/')+1);
  const get=(store,path)=>store.entries.find(entry=>entry.path===path);
  function createStore(){return {version:1,root:ROOT,entries:[{id:id(),kind:'folder',name:'projects',path:ROOT,modified:now()}]};}
  function list(store,path=ROOT){const folder=normalize(path);return store.entries.filter(entry=>entry.path!==folder&&parent(entry.path)===folder).sort((a,b)=>(a.kind==='folder'?0:a.kind==='archive'?1:2)-(b.kind==='folder'?0:b.kind==='archive'?1:2)||a.name.localeCompare(b.name));}
  function folderPlan(store,path){
    const clean=normalize(path),map=new Map(store.entries.map(entry=>[entry.path,entry])),additions=[];
    let cursor=ROOT;
    for(const segment of clean.slice(ROOT.length).split('/').filter(Boolean)){
      cursor+='/'+segment;
      if(map.has(cursor)){if(map.get(cursor).kind!=='folder')fail('A file already exists at '+cursor+'.');continue;}
      const folder={id:id(),kind:'folder',name:segment,path:cursor,modified:now()};map.set(cursor,folder);additions.push(folder);
    }
    return {map,additions};
  }
  function createFolder(store,path){const plan=folderPlan(store,path);store.entries.push(...plan.additions);return get(store,normalize(path));}
  async function prepareArchive(file,directory=ROOT){
    const path=normalize(directory);const zip=await window.DrevantaZip.open(file);
    if(zip.roots.length>50)fail('This prototype can inspect up to 50 application folders in one ZIP.');
    const projects=[],projectErrors=[];
    for(const root of zip.roots){try{const detected=await zip.manifest(root);projects.push({root,...detected});}catch(error){projectErrors.push({root,message:error.message});}}
    const files=zip.allFiles||zip.files.map(fileName=>({name:fileName,size:0}));
    const first=files[0]?.name.split('/')[0];
    const stripPrefix=first&&files.every(entry=>entry.name.startsWith(first+'/'))?first+'/':'';
    return {id:id(),kind:'archive',name:file.name,path:path+'/'+file.name,size:file.size,modified:now(),archive:{files,projects,projectErrors,stripPrefix}};
  }
  function addArchive(store,entry){
    const directory=get(store,parent(normalize(entry.path)));if(!directory||directory.kind!=='folder')fail('The upload folder no longer exists.');
    const base=entry.name.replace(/\.zip$/i,'');let attempt=1,path=entry.path;
    while(get(store,path))path=directory.path+'/'+base+'-'+(++attempt)+'.zip';
    const saved={...entry,path,name:name(path)};store.entries.push(saved);return saved;
  }
  function suggestedDestination(store,entry){
    const base=parent(entry.path)+'/'+entry.name.replace(/\.zip$/i,'');let destination=base,index=2;
    while(get(store,destination))destination=base+'-'+index++;
    return destination;
  }
  function extract(store,archiveId,destination){
    const archive=store.entries.find(entry=>entry.id===archiveId&&entry.kind==='archive');if(!archive)fail('That ZIP archive could not be found.');
    const target=normalize(destination);const plan=folderPlan(store,target);const {map,additions}=plan;
    const ensureDirectory=path=>{
      if(map.has(path)){if(map.get(path).kind!=='folder')fail('A file blocks the folder '+path+'.');return;}
      ensureDirectory(parent(path));const entry={id:id(),kind:'folder',name:name(path),path,modified:now()};map.set(path,entry);additions.push(entry);
    };
    for(const file of archive.archive.files){
      const relative=archive.archive.stripPrefix?file.name.slice(archive.archive.stripPrefix.length):file.name;
      if(!relative||relative.startsWith('/')||relative.split('/').includes('..'))fail('The archive contains an invalid extraction path.');
      const path=normalize(target+'/'+relative);if(map.has(path))fail('A file or folder already exists at '+path+'. Choose a different extraction folder.');
      ensureDirectory(parent(path));const entry={id:id(),kind:'file',name:name(path),path,size:file.size||0,modified:now()};map.set(path,entry);additions.push(entry);
    }
    const rootPath=root=>{
      const prefix=archive.archive.stripPrefix.replace(/\/$/,'');
      const relative=root==='.'||root===prefix?'':archive.archive.stripPrefix&&root.startsWith(archive.archive.stripPrefix)?root.slice(archive.archive.stripPrefix.length):root;
      return normalize(target+(relative?'/'+relative:''));
    };
    const updates=[];
    for(const project of archive.archive.projects){const path=rootPath(project.root);ensureDirectory(path);updates.push({entry:map.get(path),project:{...project,rootFolder:path,files:project.files}});}
    for(const problem of archive.archive.projectErrors){const path=rootPath(problem.root);ensureDirectory(path);updates.push({entry:map.get(path),projectError:problem.message});}
    store.entries.push(...additions);
    for(const update of updates){if(update.project)update.entry.project=update.project;if(update.projectError)update.entry.projectError=update.projectError;}
    return {destination:target,projects:updates.filter(update=>update.project).map(update=>update.entry.path),fileCount:archive.archive.files.length};
  }
  function projectAt(store,value){
    const path=normalize(value),folder=get(store,path);
    if(!folder||folder.kind!=='folder')fail('That folder does not exist in File manager. Upload and extract your ZIP first.');
    if(folder.projectError)fail(folder.projectError);
    if(!folder.project)fail('No readable package.json was found in this folder. Choose the application folder inside it.');
    return folder.project;
  }
  window.DrevantaFiles=Object.freeze({ROOT,normalize,parent,name,get,list,createStore,createFolder,prepareArchive,addArchive,suggestedDestination,extract,projectAt});
})();

