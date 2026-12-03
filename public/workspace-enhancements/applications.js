/* Application collection views reuse the original cards, links, search and framework filters. */
(() => {
  'use strict';
  if(window.DrevantaApplicationViews)return;
  const main=document.getElementById('main');if(!main)return;
  const key='drevanta-applications-layout-v1';let view='grid';
  try{if(localStorage.getItem(key)==='list')view='list';}catch{}
  function refresh(){
    const collection=main.querySelector('#app-grid'),search=main.querySelector('#app-search'),toolbar=search?.closest('.section-toolbar');
    main.classList.toggle('application-workspace',!!collection);
    if(!collection||!toolbar)return;
    collection.setAttribute('aria-label','Applications');collection.setAttribute('role','region');
    if(collection.dataset.applicationLayout!==view)collection.dataset.applicationLayout=view;
    let actions=toolbar.querySelector('.application-toolbar-actions');
    if(!actions){
      actions=document.createElement('div');actions.className='application-toolbar-actions';actions.append(search.closest('.search-field'));
      const controls=window.DrevantaDomainViews.createControls('Application layout',collection.id,'appView');controls.classList.add('application-view-toggle');actions.append(controls);toolbar.append(actions);
    }
    for(const button of actions.querySelectorAll('[data-app-view]')){
      const selected=String(button.dataset.appView===view);if(button.getAttribute('aria-pressed')!==selected)button.setAttribute('aria-pressed',selected);
    }
    const cards=[...collection.querySelectorAll('.app-card')],visible=cards.filter(card=>!card.hidden).length;
    const live=actions.querySelector('.domain-view-live'),message=`Showing ${visible} of ${cards.length} applications in ${view} view.`;
    if(live&&live.textContent!==message)live.textContent=message;
  }
  function setView(next){
    if(next!=='list'&&next!=='grid')return;view=next;
    try{localStorage.setItem(key,view);}catch{}refresh();
  }
  main.addEventListener('click',event=>{const button=event.target.closest?.('button[data-app-view]');if(button&&main.contains(button))setView(button.dataset.appView);});
  new MutationObserver(refresh).observe(main,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
  window.DrevantaApplicationViews=Object.freeze({refresh,setView,getView:()=>view});refresh();
})();
