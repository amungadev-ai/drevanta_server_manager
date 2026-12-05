import { readFileSync,writeFileSync } from 'node:fs';
const system=JSON.parse(readFileSync('src/design-system/tokens.json','utf8'));
let css='/* Design tokens scoped to the preserved v1.7 interface. No behavior changes. */\n';
function block(selector,values){css+=selector+' {\n'+Object.entries(values).map(([k,v])=>`  ${k}: ${v};`).join('\n')+'\n}\n';}
block('html.dv-unified',system.foundation);
for (const theme of Object.values(system.themes)) {
  const prefix='html.dv-unified';
  const palette=theme.palette==='original' ? ':not([data-palette])' : `[data-palette="${theme.palette}"]`;
  block(prefix+(theme.mode==='dark'?'.dark':':not(.dark)')+palette,{'color-scheme':theme.mode,...theme.tokens});
}
block('html.dv-unified',{'--paper':'var(--raised)','--surface':'var(--overlay)','--ink':'var(--text)','--line':'var(--border)','--forest':'var(--sidebar-bg)','--accent':'var(--link)','--font':'var(--font-ui)','--mono':'var(--font-code)','--dv-font-ui':'var(--font-ui)','--dv-font-code':'var(--font-code)'});
writeFileSync('public/unified-v1.7/design-tokens.css',css);
console.log('Generated the design-token bridge for the original v1.7 theme selectors.');
