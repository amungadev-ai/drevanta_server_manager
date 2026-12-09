'use client';

import { useEffect, useState, type ReactNode } from 'react';
import manifest from '@/generated/unified-manifest.json';

declare global { interface Window { __drevantaUnifiedBoot?:Promise<void>; } }

function loadScript(src:string) {
  return new Promise<void>((resolve,reject) => {
    const script=document.createElement('script'); script.src=src; script.async=false;
    script.dataset.drevantaSource='1.7'; script.onload=()=>resolve(); script.onerror=()=>reject(new Error(`Unable to load ${src}`)); document.body.appendChild(script);
  });
}

export function UnifiedWorkspace({ children, initialRoute='' }:{children:ReactNode;initialRoute?:string}) {
  const [loaded,setLoaded]=useState(false),[error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    document.documentElement.classList.add('dv-unified');
    // Real document navigation keeps original document-scoped listeners and state isolated.
    if (!window.__drevantaUnifiedBoot) {
      window.__drevantaUnifiedBoot=(async()=>{
        if (initialRoute && !location.hash) history.replaceState(null,'',location.pathname+location.search+'#'+initialRoute);
        for (const asset of manifest.scripts) await loadScript(asset.path.endsWith('/workspace-runtime.js') ? '/workspace-enhancements/workspace-controller.js' : asset.path.endsWith('/domain-model.js') ? '/workspace-enhancements/domain-model-controller.js' : asset.path.endsWith('/file-system.js') ? '/workspace-enhancements/file-system-controller.js' : asset.path);
        await loadScript('/workspace-enhancements/domains.js');
        await loadScript('/workspace-enhancements/mail-preview.js');
        await loadScript('/workspace-enhancements/console.js');
        await loadScript('/workspace-enhancements/applications.js');
        await loadScript('/workspace-enhancements/services.js');
        await loadScript('/workspace-enhancements/email.js');
        await loadScript('/workspace-enhancements/developer-access.js');
        await loadScript('/workspace-enhancements/live-workspace.js');
        await loadScript('/workspace-enhancements/platform.js');
        const frame=document.getElementById('drevantaFirstRun');
        // The source claim bridge can load after the already-parsed setup iframe in a React host.
        // Replaying its load notification delivers an existing installer claim without changing the setup code.
        frame?.dispatchEvent(new Event('load'));
      })();
    }
    window.__drevantaUnifiedBoot.then(()=>{if(active)setLoaded(true);}).catch(e=>{if(active)setError(e instanceof Error?e.message:'Unable to initialize the workspace.');});
    return ()=>{active=false;};
  },[initialRoute]);
  return <div className="unified-host" data-prototype-version="1.7">
    {manifest.styles.map((style,index)=><link key={style.path} rel="stylesheet" href={style.path} precedence={`unified-source-${index}`} />)}
    <link rel="stylesheet" href="/unified-v1.7/design-tokens.css" precedence="unified-tokens" />
    <link rel="stylesheet" href="/unified-v1.7/design-refinement.css" precedence="unified-refinement" />
    <link rel="stylesheet" href="/workspace-enhancements/domains.css" precedence="domain-workspace-refinement" />
    <link rel="stylesheet" href="/workspace-enhancements/console.css" precedence="console-refinement" />
    <link rel="stylesheet" href="/workspace-enhancements/platform.css" precedence="platform-refinement" />
    <link rel="stylesheet" href="/workspace-enhancements/developer-access.css" precedence="developer-access-refinement" />
    {children}
    {!loaded && <div className="unified-bootstrap" role={error?'alert':'status'}>{error?<><strong>The workspace could not load.</strong><span>{error}</span><button onClick={()=>location.reload()}>Retry</button></>:'Loading Drevanta…'}</div>}
  </div>;
}
