/* Authored Domains & DNS presentation controls. The v1.7 models and actions remain unchanged. */
(() => {
  'use strict';
  if (window.DrevantaDomainViews) return;
  const main = document.getElementById('main');
  if (!main) return;
  const storageKey = 'drevanta-domains-layout-v1';
  let view = 'list';
  try { if (localStorage.getItem(storageKey) === 'grid') view = 'grid'; } catch { /* The view still works without storage. */ }
  const ns = 'http://www.w3.org/2000/svg';

  function icon(kind) {
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '16'); svg.setAttribute('height', '16');
    svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.8');
    svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round'); svg.setAttribute('aria-hidden', 'true');
    if (kind === 'grid') {
      for (const [x,y] of [[3,3],[14,3],[3,14],[14,14]]) {
        const rect = document.createElementNS(ns, 'rect');
        for (const [key,value] of Object.entries({x,y,width:7,height:7,rx:1.5})) rect.setAttribute(key,String(value));
        svg.append(rect);
      }
    } else {
      const path = document.createElementNS(ns, 'path'); path.setAttribute('d','M9 5h12M9 12h12M9 19h12M3 5h.01M3 12h.01M3 19h.01'); svg.append(path);
    }
    return svg;
  }

  function controls(label = 'Address layout', collectionId = 'domain-collection', dataKey = 'domainView') {
    const group = document.createElement('div');
    group.className = 'domain-view-toggle'; group.setAttribute('role','group'); group.setAttribute('aria-label',label);
    for (const value of ['list','grid']) {
      const button = document.createElement('button'); button.type = 'button'; button.dataset[dataKey] = value;
      button.setAttribute('aria-controls',collectionId); button.append(icon(value),document.createTextNode(value === 'list' ? 'List' : 'Grid'));
      group.append(button);
    }
    const live = document.createElement('span'); live.className = 'domain-view-live'; live.setAttribute('role','status'); live.setAttribute('aria-live','polite'); live.setAttribute('aria-atomic','true');
    group.append(live); return group;
  }

  function refresh() {
    const list = main.querySelector('.domain-zone-list');
    const toolbar = main.querySelector('.domain-list-toolbar');
    if (!list || !toolbar) { main.classList.remove('domain-workspace'); return; }
    main.classList.add('domain-workspace');
    if (list.id !== 'domain-collection') list.id = 'domain-collection';
    if (list.dataset.domainLayout !== 'list') list.dataset.domainLayout = 'list';
    let actions = toolbar.querySelector('.domain-toolbar-actions');
    if (!actions) {
      actions = document.createElement('div'); actions.className = 'domain-toolbar-actions';
      const search = toolbar.querySelector('.domain-search-field'); if (search) actions.append(search);
      const live=document.createElement('span');live.className='domain-view-live';live.setAttribute('role','status');live.setAttribute('aria-live','polite');live.setAttribute('aria-atomic','true');actions.append(live);toolbar.append(actions);
    }
    const cards = [...list.querySelectorAll('.domain-zone-card')];
    const visible = cards.filter(card => !card.hidden).length;
    const message = `Showing ${visible} of ${cards.length} ${cards.length === 1 ? 'domain' : 'domains'}.`;
    const live = actions.querySelector('.domain-view-live'); if (live && live.textContent !== message) live.textContent = message;
    const domainStat = main.querySelector('.domain-overview-strip > span');
    const total = domainStat?.querySelector('strong')?.textContent;
    const label = domainStat?.lastChild;
    if (label?.nodeType === Node.TEXT_NODE) {
      const text = total === '1' ? ' domain' : ' domains'; if (label.textContent !== text) label.textContent = text;
    }
  }

  function setView(next) {
    if (next !== 'grid' && next !== 'list') return;
    view = next;
    try { localStorage.setItem(storageKey,view); } catch { /* Keep the user's selection for this session. */ }
    refresh();
    main.dispatchEvent(new CustomEvent('drevanta:domain-view-change',{bubbles:true,detail:{view}}));
  }

  function onClick(event) {
    const button = event.target.closest?.('button[data-domain-view]');
    if (!button || !main.contains(button)) return;
    setView(button.dataset.domainView);
  }
  const observer = new MutationObserver(refresh);
  observer.observe(main,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
  main.addEventListener('click',onClick);
  window.DrevantaDomainViews = Object.freeze({ refresh, getView:()=>view, setView, createControls:controls });
  refresh();
})();
