import { readFileSync, writeFileSync, copyFileSync } from 'node:fs';

const tokens = JSON.parse(readFileSync('src/design-system/tokens.json', 'utf8'));
let css = '/* Generated from src/design-system/tokens.json. Edit tokens, then regenerate. */\n';
function block(selector, properties) {
  css += selector + ' {\n' + Object.entries(properties).map(([key, value]) => `  ${key}: ${value};`).join('\n') + '\n}\n';
}
block(':root', tokens.foundation);
for (const [key, theme] of Object.entries(tokens.themes)) {
  block(key === 'original-light' ? ':root' : `:root[data-palette="${theme.palette}"][data-mode="${theme.mode}"]`, { 'color-scheme': theme.mode, ...theme.tokens });
}
block(':root', tokens.semantic);
block(':root[data-density="comfortable"]', tokens.density.comfortable);
writeFileSync('src/styles/tokens.css', css);
copyFileSync('src/design-system/tokens.json', 'public/tokens-v1.1.json');
copyFileSync('docs/design-system-v1.1.md', 'public/design-system-v1.1.md');
console.log(`Generated ${Object.keys(tokens.themes).length} themes and specification downloads.`);
