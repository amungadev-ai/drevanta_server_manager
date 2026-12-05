import { existsSync, readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';

const routes = ['/login/', '/', '/overview/', '/monitoring/', '/applications/', '/applications/portfolio/', '/applications/storefront/', '/applications/api-service/', '/applications/manage/', '/deployments/', '/domains/', '/databases/', '/settings/', '/design-system/', '/websites/', '/files/', '/storage/', '/cron/', '/services/', '/servers/', '/security/', '/backups/', '/developer/'];
let checked = 0;
for (const route of routes) {
  const file = path.join('out', route, 'index.html');
  assert.ok(existsSync(file), `Missing exported route: ${route}`);
  const html = readFileSync(file, 'utf8');
  assert.ok(/<html[^>]+lang="en"/.test(html), `${route}: document language`);
  assert.ok(html.includes('Skip to content'), `${route}: skip link`);
  assert.ok(/<main[^>]+id="main"/.test(html), `${route}: landmark`);
  if (html.includes('data-prototype-version="1.7"')) {
    for (const id of ['main','sidebar','modal','drevantaFirstRun','toast-region','breadcrumb-current']) assert.ok(html.includes(`id="${id}"`),`${route}: original shell anchor ${id}`);
    assert.ok(html.includes('Next.js') || html.includes('_next/'), `${route}: Next.js host`);
    assert.ok(html.includes('src="/workspace-enhancements/onboarding.html"'),`${route}: themed original setup`);
    assert.ok(html.includes('href="/workspace-enhancements/console.css"'),`${route}: console refinements`);
  } else assert.ok(/<h1\b/.test(html),`${route}: page title`);
  for (const [, href] of html.matchAll(/(?:href|src)="([^"#?]+)(?:[?#][^"]*)?"/g)) {
    if (!href.startsWith('/') || href.startsWith('//')) continue;
    const decoded = decodeURIComponent(href);
    const target = decoded.endsWith('/') ? `${decoded}index.html` : decoded;
    assert.ok(existsSync(path.join('out', target)), `${route}: broken local target ${href}`); checked++;
  }
}
function sourceFiles(dir) { return readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? sourceFiles(`${dir}/${entry.name}`) : [`${dir}/${entry.name}`]); }
for (const file of sourceFiles('src').filter(file => file.endsWith('.tsx'))) assert.ok(!/<iframe\b|dangerouslySetInnerHTML/.test(readFileSync(file, 'utf8')), `${file}: legacy HTML must not be injected`);
for (const file of ['out/reference/prototype-v1.7.html','out/reference/design-system-v1.html','out/design-system-v1.1.md','out/tokens-v1.1.json']) assert.ok(existsSync(file), `Missing reference/download ${file}`);
for (const file of ['out/workspace-enhancements/domains.js','out/workspace-enhancements/domains.css','out/parity/domain-views.json']) assert.ok(existsSync(file),`Missing Domains & DNS enhancement ${file}`);
for(const file of ['email.js','mail-client.js','mail-client.css','services.js','domain-model-controller.js','login.js','login-theme.js','login.css','console.js','console.css','applications.js','onboarding.html','onboarding-theme.js','onboarding.css','mail-preview.js','mail-preview.css','fonts.css'])assert.ok(existsSync('out/workspace-enhancements/'+file),`Missing console asset ${file}`);
assert.ok(existsSync('out/mail/index.html'),'Preserved native live Mail shell');assert.equal(readFileSync('out/email-workflow.md','utf8'),readFileSync('docs/EMAIL-WORKFLOW.md','utf8'),'Current Email workflow download');
for(const file of ['out/parity/console-review.json','out/console-ui-review.md','out/domain-flow-review.md'])assert.ok(existsSync(file),`Missing console review evidence ${file}`);
for(const file of ['out/workspace-enhancements/platform.js','out/workspace-enhancements/platform.css','out/workspace-enhancements/live-workspace.js','out/workspace-enhancements/workspace-controller.js','out/workspace-enhancements/file-system-controller.js','out/workspace-enhancements/onboarding-platform.js','out/vendor/qrcode.js','out/platform-setup.md','out/platform-api.md'])assert.ok(existsSync(file),`Missing connected platform asset ${file}`);
for(const file of ['platform-setup.md','platform-api.md'])assert.equal(readFileSync('out/'+file,'utf8'),readFileSync('public/'+file,'utf8'),`The connected-platform guide must be current: ${file}`);
assert.equal(readFileSync('out/domain-flow-review.md','utf8'),readFileSync('docs/DOMAIN-FLOW-REVIEW.md','utf8'),'The domain-flow review download must be current');
const setup=readFileSync('out/workspace-enhancements/onboarding.html','utf8');
for(const [,href]of setup.matchAll(/(?:href|src)="(\/[^"#?]+)(?:[?#][^"]*)?"/g))assert.ok(existsSync(path.join('out',href)),`Broken setup asset ${href}`);
const fontCss = readFileSync('src/styles/fonts.css', 'utf8');
assert.equal([...fontCss.matchAll(/@font-face/g)].length, 7, 'Preserve all supplied bundled font faces');
assert.ok(existsSync('docs/FONT-LICENSES.txt'), 'Font licenses');
const source = JSON.parse(readFileSync('src/design-system/tokens.json','utf8'));
assert.deepEqual(JSON.parse(readFileSync('out/tokens-v1.1.json','utf8')), source, 'Token download must match the implementation');
assert.equal(readFileSync('out/design-system-v1.1.md','utf8'), readFileSync('docs/design-system-v1.1.md','utf8'), 'Specification download must be current');
console.log(`Passed: ${routes.length} exported routes, ${checked} local link/asset references, original shell anchors, seven bundled fonts, current token/spec downloads.`);

assert.equal(readFileSync('out/implementation-checklist.md','utf8'),readFileSync('docs/IMPLEMENTATION-CHECKLIST.md','utf8'),'Current implementation checklist download');
