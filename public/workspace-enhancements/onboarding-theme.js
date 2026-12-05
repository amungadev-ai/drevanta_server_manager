/* Appearance only: all original claim, admin, MFA, DNS and completion handlers remain unchanged. */
(() => {
  'use strict';
  const root=document.documentElement,palettes=['original','slate','sand','sage','mauve'],labels={original:'Original',slate:'Slate',sand:'Sand',sage:'Sage',mauve:'Mauve'};
  let palette='original',dark=false,hostRoot=null;
  root.classList.add('dv-unified','dv-onboarding');
  try{const saved=JSON.parse(sessionStorage.getItem('drevanta-theme')||'{}');if(palettes.includes(saved.palette))palette=saved.palette;dark=!!saved.dark;}catch{}
  try{if(window.parent!==window)hostRoot=window.parent.document.documentElement;}catch{}
  function apply(){root.classList.toggle('dark',dark);if(palette==='original')root.removeAttribute('data-palette');else root.dataset.palette=palette;
    const button=document.getElementById('onboarding-palette');if(button)button.textContent=labels[palette];
    const mode=document.getElementById('onboarding-mode');if(mode){mode.textContent=dark?'Light':'Dark';mode.setAttribute('aria-label',`Switch to ${dark?'light':'dark'} mode`);}
  }
  function sync(){if(hostRoot){palette=palettes.includes(hostRoot.dataset.palette)?hostRoot.dataset.palette:'original';dark=hostRoot.classList.contains('dark');}apply();}
  function change(kind){
    if(hostRoot){const target=window.parent.document.getElementById(kind==='palette'?'dv-palette-cycle':'dv-mode-toggle');if(target){target.click();sync();return;}}
    if(kind==='palette')palette=palettes[(palettes.indexOf(palette)+1)%palettes.length];else dark=!dark;
    try{sessionStorage.setItem('drevanta-theme',JSON.stringify({palette,dark}));}catch{}apply();
  }
  function ready(){
    const main=document.querySelector('main.main');if(!main||document.getElementById('onboarding-theme-tools'))return;
    const header=document.createElement('header');header.className='onboarding-header';
    const title=document.createElement('span');title.className='onboarding-header-label';title.textContent='Drevanta setup';header.append(title);
    const tools=document.createElement('div');tools.id='onboarding-theme-tools';tools.className='onboarding-theme-tools';tools.setAttribute('role','group');tools.setAttribute('aria-label','Setup appearance');
    const paletteButton=document.createElement('button');paletteButton.type='button';paletteButton.id='onboarding-palette';paletteButton.setAttribute('aria-label','Cycle color palette');paletteButton.addEventListener('click',()=>change('palette'));
    const mode=document.createElement('button');mode.type='button';mode.id='onboarding-mode';mode.addEventListener('click',()=>change('mode'));tools.append(paletteButton,mode);header.append(tools);main.prepend(header);sync();
    if(hostRoot)new MutationObserver(sync).observe(hostRoot,{attributes:true,attributeFilter:['class','data-palette']});
  }
  apply();if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',ready,{once:true});else ready();
})();
