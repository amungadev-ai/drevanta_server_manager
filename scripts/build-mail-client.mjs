import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import ts from 'typescript';
import { JSDOM } from 'jsdom';
const source = readFileSync('public/unified-v1.7/workspace-runtime.js', 'utf8'), ast = ts.createSourceFile('mail-source.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS); let template;
function locate(node) {
  if (ts.isFunctionDeclaration(node) && node.name?.text === 'openMailClient') {
    function visit(child) { if (ts.isCallExpression(child) && child.expression.getText(ast) === 'doc.write') template = child.arguments[0].getText(ast).slice(1, -1); ts.forEachChild(child, visit); }
    visit(node);
  }
  ts.forEachChild(node, locate);
}
locate(ast); if (!template || !template.includes('Prototype preview')) throw Error('The original native Mail shell could not be found.');
const dom = new JSDOM(template.replaceAll('${e(domain)}', 'Mailbox')), document = dom.window.document;
document.documentElement.className = 'dv-unified'; document.title = 'Drevanta Mail'; document.querySelector('.top small').textContent = 'Connecting mailbox…';
const list = document.querySelector('.layout > section:not(.reader)'); list.innerHTML = '<h3>Inbox</h3><form id="mail-search"><label class="sr-only" for="mail-query">Search messages</label><input id="mail-query" name="query" type="search" placeholder="Search mail…" maxlength="200"><button type="submit">Search</button></form><div id="mail-message-list" aria-live="polite">Connecting…</div>';
document.querySelector('.reader').innerHTML = '<p>Select a message to read it.</p>';
document.querySelector('.nav').insertAdjacentHTML('afterbegin', '<button type="button" class="mail-compose" data-mail-client="compose">Compose</button>');
document.querySelector('.hint').textContent = 'Connecting through your Drevanta administrator session…'; document.querySelector('.hint').setAttribute('role', 'status');
for (const href of ['/workspace-enhancements/fonts.css', '/unified-v1.7/design-tokens.css', '/workspace-enhancements/mail-preview.css', '/workspace-enhancements/mail-client.css']) { const link = document.createElement('link'); link.rel = 'stylesheet'; link.href = href; document.head.append(link); }
const script = document.createElement('script'); script.src = '/workspace-enhancements/mail-client.js'; script.defer = true; document.head.append(script);
mkdirSync('public/mail', { recursive: true }); writeFileSync('public/mail/index.html', '<!DOCTYPE html>\n' + document.documentElement.outerHTML + '\n'); dom.window.close();
console.log('Generated the live Mail page from the original v1.7 native Mail shell, without illustrative messages.');
