import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';

const tokens = JSON.parse(readFileSync('src/design-system/tokens.json', 'utf8'));
const themes = Object.entries(tokens.themes), expected = Object.keys(themes[0][1].tokens).sort();
assert.equal(themes.length, 10, 'Five palettes must each provide two modes');
for (const [name, theme] of themes) assert.deepEqual(Object.keys(theme.tokens).sort(), expected, `${name}: incomplete theme roles`);
function files(dir) { return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`]); }
const css = files('src').filter(file => file.endsWith('.css')).map(file => readFileSync(file, 'utf8')).join('\n');
const definitions = new Set([...css.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1]));
for (const match of css.matchAll(/var\((--[\w-]+)/g)) assert.ok(definitions.has(match[1]), `Undefined token: ${match[1]}`);
assert.ok(!/zoom\s*:/.test(readFileSync('src/app/globals.css','utf8')), 'Density must not use zoom');
function luminance(color) {
  assert.ok(/^#[\da-f]{3}(?:[\da-f]{3})?$/i.test(color), `Unsupported contrast input ${color}`);
  const hex = color.length === 4 ? [...color.slice(1)].map(c => c + c).join('') : color.slice(1);
  const rgb = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
}
function contrast(a, b) { const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y); return (high + .05) / (low + .05); }
const pairs = [['--text','--overlay'],['--secondary','--overlay'],['--muted','--overlay'],['--muted','--raised'],['--link','--overlay'],['--action-text','--action-fill'],['--action-text','--action-hover'],['--action-text','--action-pressed'],['--on-selected','--surface-selected'],['--success','--success-bg'],['--warning','--warning-bg'],['--danger','--danger-bg'],['--info','--info-bg'],['--danger-text','--danger-fill'],['--danger-text','--danger-hover'],['--danger-text','--danger-pressed'],['--placeholder','--overlay'],['--text','--raised'],['--secondary','--raised'],['--link','--raised'],['--muted','--sunken'],['--secondary','--sunken'],['--text','--surface-hover'],['--muted','--surface-hover'],['--secondary','--surface-hover'],['--link','--surface-hover'],['--success','--surface-selected'],['--text','--surface-selected'],['--secondary','--surface-selected'],['--link','--surface-selected']];
for (const [name, theme] of themes) for (const [fg, bg] of pairs) assert.ok(contrast(theme.tokens[fg],theme.tokens[bg]) >= 4.5, `${name} ${fg}/${bg}: ${contrast(theme.tokens[fg],theme.tokens[bg]).toFixed(2)}`);
const sidebarPairs=[['--sidebar-text','--sidebar-bg'],['--sidebar-muted','--sidebar-bg'],['--sidebar-accent','--sidebar-bg'],['--sidebar-active-text','--sidebar-active-bg'],['--sidebar-text','--sidebar-hover-bg'],['--sidebar-muted','--sidebar-hover-bg']];
for(const [name,theme] of themes)for(const [fg,bg]of sidebarPairs)assert.ok(contrast(theme.tokens[fg],theme.tokens[bg])>=4.5,`${name} ${fg}/${bg}: ${contrast(theme.tokens[fg],theme.tokens[bg]).toFixed(2)}`);
for (const [name, theme] of themes) for (const fg of ['--control-border','--focus-ring']) assert.ok(contrast(theme.tokens[fg],theme.tokens['--overlay']) >= 3, `${name}: ${fg} control contrast`);
console.log(`Passed: ${themes.length} complete themes, ${themes.length * (pairs.length + sidebarPairs.length)} text contrast pairs, ${themes.length * 2} control contrast pairs, all CSS variable references, no layout zoom.`);
