import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { parse } from 'parse5';
import ts from 'typescript';
import { JSDOM } from 'jsdom';

const sourcePath = 'public/reference/prototype-v1.7.html';
const source = readFileSync(sourcePath, 'utf8');
const sha = text => createHash('sha256').update(text).digest('hex');
const expectedHash = 'e3571d2a838ae1420e3a46bb2a121ee5d4f48f6cef229e55f5deca7ad979b833';
if (sha(source) !== expectedHash) throw Error('The authoritative v1.7 source changed. Review that change explicitly before extracting it.');
const document = parse(source, { sourceCodeLocationInfo: true });
const assetDirectory = 'public/unified-v1.7';
mkdirSync(assetDirectory, { recursive: true }); mkdirSync('src/generated', { recursive: true }); mkdirSync('docs/parity', { recursive: true });
const names = ['first-run-bridge','zip-inspector','sample-archive','file-system','database-model','domain-model','platform-model','workspace-runtime'];
const scripts = [], styles = []; let body, frameSource, documentTitle, iconHref;
function visit(node) {
  if (node.tagName === 'body') body = node;
  if (node.tagName === 'title') documentTitle=(node.childNodes||[]).map(n=>n.value||'').join('');
  if (node.tagName === 'link' && node.attrs.some(a=>a.name==='rel'&&a.value==='icon')) iconHref=node.attrs.find(a=>a.name==='href')?.value;
  if (node.tagName === 'iframe' && node.attrs.some(a => a.name === 'id' && a.value === 'drevantaFirstRun')) frameSource = node.attrs.find(a => a.name === 'src')?.value;
  if (node.tagName === 'script' || node.tagName === 'style') {
    const text = source.slice(node.sourceCodeLocation.startTag.endOffset, node.sourceCodeLocation.endTag.startOffset);
    const collection = node.tagName === 'script' ? scripts : styles;
    const name = node.tagName === 'script' ? `${names[collection.length]}.js` : `source-${collection.length}.css`;
    writeFileSync(`${assetDirectory}/${name}`, text);
    collection.push({ path: `/unified-v1.7/${name}`, sha256: sha(text), bytes: Buffer.byteLength(text), sourceStartLine: node.sourceCodeLocation.startLine });
  }
  for (const child of node.childNodes || []) visit(child);
}
visit(document);
if (scripts.length !== 8 || styles.length !== 5 || !body || !frameSource) throw Error('Unexpected source structure; extraction stopped.');

// Convert the static shell to a React tree. Product behavior remains in the exact original scripts.
const cssDocument = new JSDOM('').window.document;
const namesMap = { 'stroke-width':'strokeWidth','stroke-linejoin':'strokeLinejoin','stroke-linecap':'strokeLinecap','fill-rule':'fillRule','clip-rule':'clipRule',class:'className', for:'htmlFor', tabindex:'tabIndex', readonly:'readOnly', autocomplete:'autoComplete', maxlength:'maxLength', colspan:'colSpan', rowspan:'rowSpan', spellcheck:'spellCheck', srcdoc:'srcDoc', allowfullscreen:'allowFullScreen', autofocus:'autoFocus', crossorigin:'crossOrigin' };
const booleans = new Set(['hidden','disabled','required','multiple','readOnly','autoFocus','checked','selected','open','allowFullScreen','inert']);
function convert(node) {
  if (node.nodeName === '#text') return node.value;
  if (!node.tagName || ['script','style'].includes(node.tagName)) return null;
  const props = {};
  for (const attr of node.attrs || []) {
    const key = namesMap[attr.name] || attr.name;
    if (/^on/i.test(key)) throw Error(`Inline event in the parent shell requires explicit treatment: ${key}`);
    if (key === 'style') {
      const style = cssDocument.createElement('span').style; style.cssText = attr.value; const object = {};
      for (let i=0;i<style.length;i++) { const property = style[i]; const reactName = property.startsWith('--') ? property : property.replace(/-([a-z])/g, (_,letter) => letter.toUpperCase()); object[reactName] = style.getPropertyValue(property); }
      props.style = object;
    } else props[key] = booleans.has(key) ? true : attr.value;
  }
  return { tag:node.tagName, props, children:(node.childNodes || []).map(convert).filter(n => n !== null) };
}
const shell = body.childNodes.map(convert).filter(n => n !== null);
writeFileSync('src/generated/unified-shell.json', JSON.stringify(shell));
const firstRun = Buffer.from(frameSource.split(',')[1], 'base64').toString('utf8');
writeFileSync(`${assetDirectory}/first-run-source.html`, firstRun);

const runtime = readFileSync(assetDirectory+'/workspace-runtime.js','utf8');
const ast = ts.createSourceFile('workspace-runtime.js', runtime, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
if (ast.parseDiagnostics.length) throw Error('Original workspace script failed syntax analysis.');
let actions=[], forms=[], pages={}, workspaceSections={}, applicationTabs=[];
function literal(node) {
  if (ts.isStringLiteral(node)) return node.text;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
  if (ts.isObjectLiteralExpression(node)) return Object.fromEntries(node.properties.filter(ts.isPropertyAssignment).map(p => [p.name.text || p.name.getText(ast),literal(p.initializer)]));
}
function inspect(node) {
  if (ts.isSwitchStatement(node)) {
    const values = node.caseBlock.clauses.filter(ts.isCaseClause).map(c => literal(c.expression));
    if (node.expression.getText(ast) === 'name') actions=values;
    if (node.expression.getText(ast) === 'form.id') forms=values;
  }
  if (ts.isVariableDeclaration(node) && node.initializer) {
    const key=node.name.getText(ast);
    if (key==='pageTitles') pages=literal(node.initializer);
    if (key==='workspaceSections') workspaceSections=literal(node.initializer);
    if (key==='appTabs') applicationTabs=literal(node.initializer);
  }
  ts.forEachChild(node,inspect);
}
inspect(ast);
const firstRunDocument = parse(firstRun);
const firstRunHandlers = new Set(); const firstRunScreens = [];
function inspectFirstRun(node) {
  for (const attr of node.attrs || []) {
    if (/^on/.test(attr.name)) firstRunHandlers.add(attr.value);
    if (attr.name==='id' && /^screen\d+$/.test(attr.value)) firstRunScreens.push(attr.value);
  }
  for (const child of node.childNodes || []) inspectFirstRun(child);
}
inspectFirstRun(firstRunDocument);
const delegatedFormHandlers=[...runtime.matchAll(/form\.classList\.contains\('([^']+)'\)/g)].map(m=>m[1]);
const unresolvedStandaloneReferences=[...new Set([...runtime.matchAll(/href=["']([^"']+\.html)["']/g)].map(m=>m[1]))];
const manifest = { documentTitle,iconHref,source:sourcePath, sourceSha256:sha(source), scripts, styles, pages, aliases:{ storage:'files / Stored files' }, applicationTabs, workspaceSections, actionHandlers:actions, formHandlers:[...forms,'change-password-form'], delegatedFormHandlers, unresolvedStandaloneReferences, firstRun:{sha256:sha(firstRun),screens:firstRunScreens,inlineHandlers:[...firstRunHandlers]}, approach:'Original v1.7 behavior modules preserved verbatim in a Next.js host; React component extraction is ongoing.' };
writeFileSync('src/generated/unified-manifest.json', JSON.stringify(manifest,null,2)+'\n');
writeFileSync('docs/parity/source-inventory.json',JSON.stringify(manifest,null,2)+'\n');
console.log(`Extracted verbatim: ${scripts.length} scripts, ${styles.length} styles, ${Object.keys(pages).length} pages, ${actions.length} action branches, ${forms.length+1} forms, ${firstRunScreens.length} setup screens.`);
