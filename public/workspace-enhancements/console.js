/* Reviewed presentation changes around the unchanged v1.7 controllers. */
(() => {
  'use strict';
  if (window.DrevantaConsoleUI) return;
  const main=document.getElementById('main');
  if (!main) return;
  let nextTable=0, nameserverEditorOpen=false;
  const svgNS='http://www.w3.org/2000/svg';
  function lockIcon(active) {
    const svg=document.createElementNS(svgNS,'svg');
    for (const [key,value] of Object.entries({viewBox:'0 0 24 24',width:16,height:16,fill:'none',stroke:'currentColor','stroke-width':1.8,'stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true'})) svg.setAttribute(key,String(value));
    const rect=document.createElementNS(svgNS,'rect');
    for (const [key,value] of Object.entries({x:5,y:10,width:14,height:11,rx:2})) rect.setAttribute(key,String(value));
    const path=document.createElementNS(svgNS,'path');path.setAttribute('d',active?'M8 10V7a4 4 0 0 1 8 0v3':'M8 10V7a4 4 0 0 1 7.5-2');svg.append(rect,path);return svg;
  }
  function compactDomainCards() {
    for (const card of main.querySelectorAll('.domain-zone-card:not([data-console-compact])')) {
      card.dataset.consoleCompact='true';
      const status=card.querySelector('.domain-zone-status'),badge=status?.querySelector('.badge'),icon=card.querySelector('.domain-zone-icon');
      const label=badge?.textContent.trim() || 'Needs attention';
      const tone=label==='Connected'?'connected':badge?.classList.contains('red')||/expired|failed|error/i.test(label)?'error':'attention';
      card.dataset.connectionTone=tone;
      if (icon) {
        icon.setAttribute('aria-label',`${card.dataset.zoneName}: ${label}`);icon.removeAttribute('title');icon.dataset.tooltip=label;
        const tooltip=icon.querySelector('.domain-icon-tooltip');if(tooltip)tooltip.textContent=label;
      }
      status?.remove();
      const meta=card.querySelector('.domain-zone-meta');
      meta?.querySelector(':scope > span:not(.domain-meta-separator)')?.remove();
      meta?.querySelector('.domain-meta-separator')?.remove();
    }
  }
  function compactAddresses() {
    for (const table of main.querySelectorAll('.domain-address-table')) {
      if (!table.dataset.consoleCompact) {
        table.dataset.consoleCompact='true';
        const headings=[...table.querySelectorAll('thead th')];
        const connectionIndex=headings.findIndex(cell=>cell.textContent.trim()==='CONNECTION');
        for(const row of table.querySelectorAll('tbody tr')) {
          if(row.cells.length===1)continue;
          const badge=row.cells[connectionIndex]?.querySelector('.badge'),label=badge?.textContent.trim()||'Needs attention';
          const tone=label==='Connected'?'connected':badge?.classList.contains('red')||/expired|failed|error|disconnected/i.test(label)?'error':'attention';
          const indicator=document.createElement('span');indicator.className='address-connection-indicator';indicator.tabIndex=0;
          indicator.dataset.connectionTone=tone;indicator.dataset.tooltip=label;indicator.setAttribute('role','img');indicator.setAttribute('aria-label',`Connection: ${label}`);
          const cell=row.querySelector('.domain-name-cell'),icon=cell?.querySelector('.domain-table-icon');if(icon)icon.replaceWith(indicator);else cell?.prepend(indicator);
        }
        const remove=headings.map((cell,index)=>/^(TYPE|OPENS|CONNECTION)$/.test(cell.textContent.trim())?index:-1).filter(i=>i>=0).reverse();
        for (const index of remove) {
          for(const row of table.rows)row.cells[index]?.remove();
          table.querySelector('colgroup')?.children[index]?.remove();
        }
        const headers=[...table.querySelectorAll('thead th')];
        for(const row of table.querySelectorAll('tbody tr')) {
          if(row.cells.length===1){row.cells[0].colSpan=headers.length;continue;}
          for(let i=0;i<row.cells.length;i++)row.cells[i].dataset.label=headers[i]?.textContent.trim()||'Actions';
          const sslIndex=headers.findIndex(cell=>cell.textContent.trim()==='SSL'),cell=row.cells[sslIndex];
          if(cell) {
            const status=cell.textContent.trim(),active=status==='Active';
            const indicator=document.createElement('span');indicator.className='certificate-status';indicator.tabIndex=0;
            indicator.dataset.sslState=active?'active':status.toLowerCase();indicator.dataset.tooltip=`SSL ${status.toLowerCase()}`;
            indicator.setAttribute('role','img');indicator.setAttribute('aria-label',`SSL ${status.toLowerCase()}`);indicator.append(lockIcon(active));cell.replaceChildren(indicator);cell.classList.add('ssl-icon-cell');
          }
        }
        if(!table.id)table.id=`domain-addresses-${++nextTable}`;
        table.setAttribute('role','table');table.setAttribute('aria-label','Domain addresses');
        for(const group of table.querySelectorAll('thead,tbody'))group.setAttribute('role','rowgroup');
        for(const row of table.rows)row.setAttribute('role','row');
        for(const cell of table.querySelectorAll('th')){cell.setAttribute('role','columnheader');cell.scope='col';}
        for(const cell of table.querySelectorAll('td'))cell.setAttribute('role','cell');
        const toolbar=document.createElement('div');toolbar.className='address-view-toolbar';
        const count=document.createElement('span');count.className='address-view-count';
        const amount=table.querySelectorAll('tbody .domain-hostname').length;count.textContent=`${amount} ${amount===1?'address':'addresses'}`;
        toolbar.append(count,window.DrevantaDomainViews.createControls('Address layout',table.id));
        const wrap=table.closest('.table-wrap')||table;wrap.parentElement.insertBefore(toolbar,wrap);wrap.classList.add('address-view-region');
      }
      const view=window.DrevantaDomainViews.getView();
      if(table.dataset.addressView!==view)table.dataset.addressView=view;
      const wrap=table.closest('.address-view-region');if(wrap&&wrap.dataset.addressView!==view)wrap.dataset.addressView=view;
      const toolbar=(wrap||table).previousElementSibling;
      for(const button of toolbar?.querySelectorAll('button[data-domain-view]')||[]) {
        const selected=String(button.dataset.domainView===view);if(button.getAttribute('aria-pressed')!==selected)button.setAttribute('aria-pressed',selected);
      }
      const live=toolbar?.querySelector('.domain-view-live'),message=`Domain addresses in ${view} view.`;if(live&&live.textContent!==message)live.textContent=message;
    }
  }
  function simplifyNameservers() {
    const central=main.querySelector('.nameserver-central-panel');
    if(!central||central.dataset.consoleCompact)return;
    central.dataset.consoleCompact='true';
    const details=document.createElement('details');details.className='nameserver-config';details.open=nameserverEditorOpen;
    const summary=document.createElement('summary');summary.textContent='Server DNS settings';
    const note=document.createElement('span');note.textContent='Shared across domains';summary.append(note);details.append(summary);
    central.before(details);details.append(central);
    details.addEventListener('toggle',()=>{nameserverEditorOpen=details.open;});
    const preview=central.querySelector('.nameserver-live-preview>div');if(preview)preview.hidden=true;
    const heading=central.querySelector('form>.section-heading');if(heading)heading.hidden=true;
    const mode=main.querySelector('.nameserver-domain-mode');if(mode) {
      details.before(mode);
      const title=mode.querySelector('h2');if(title)title.textContent='DNS hosting';
      mode.querySelector('.section-heading>.badge')?.remove();
    }
    const grid=main.querySelector('.domain-detail-grid');
    if(grid&&grid.querySelector('.domain-nameservers')) {
      details.before(grid);
      const instructions=grid.querySelector('.dns-setup-steps');
      if(instructions){const disclosure=document.createElement('details');disclosure.className='registrar-steps';const label=document.createElement('summary');label.textContent='Registrar steps';instructions.before(disclosure);disclosure.append(label,instructions);}
      const duplicate=grid.querySelector('.nameserver-block-head');if(duplicate)duplicate.hidden=true;
      const title=grid.querySelector('.section-heading h2');if(title)title.textContent='Nameservers';
    } else {
      const next=details.nextElementSibling;
      if(next?.classList.contains('panel'))details.before(next);
    }
    main.querySelector('.nameserver-central-note')?.remove();
  }
  function mailboxActions() {
    const layout=main.querySelector('.email-layout');if(!layout)return;
    for(const row of layout.querySelectorAll('.mailbox-row')) {
      if(row.querySelector('[data-open-mailbox]'))continue;
      const address=row.querySelector('.mailbox-address')?.textContent.trim();if(!address)continue;
      const button=document.createElement('button');button.type='button';button.className='button small mailbox-open';button.dataset.openMailbox=address;
      button.setAttribute('aria-label',`Open Drevanta Mail for ${address}`);button.textContent='Open Mail';row.append(button);
    }
    layout.querySelector(':scope > aside.mail-feature')?.remove();layout.classList.add('mailbox-workspace');
  }
  function refresh(){compactDomainCards();compactAddresses();simplifyNameservers();mailboxActions();}
  main.addEventListener('click',event=>{
    const button=event.target.closest?.('button[data-open-mailbox]');if(!button||!main.contains(button))return;
    const address=button.dataset.openMailbox,domain=address.slice(address.lastIndexOf('@')+1);window.DrevantaMailPreview.open(domain,address);
  });
  main.addEventListener('drevanta:domain-view-change',refresh);
  const observer=new MutationObserver(refresh);observer.observe(main,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden']});
  window.DrevantaConsoleUI=Object.freeze({refresh});refresh();
})();
