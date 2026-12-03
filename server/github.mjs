import { createSign, createHmac, timingSafeEqual, randomBytes } from 'node:crypto';
import { ensure, Problem, githubRepository, privateKey, digest } from './security.mjs';
import { SOURCE_LIMITS, inspectZip } from './archive.mjs';

export class GitHubIntegration {
  constructor(store, { fetchImpl = fetch, publicURL = '' } = {}) { this.store = store; this.fetch = fetchImpl; this.publicURL = publicURL.replace(/\/$/, ''); }
  config() { return this.store.get('integration', 'github'); }
  publicConfig() {
    const config = this.config();
    return config ? { id: 'github', appId: config.appId, slug: config.slug, installationId: config.installationId, account: config.account, status: config.status, checkedAt: config.checkedAt, configured: !!(config.privateKeyRef && config.webhookSecretRef), webhookURL: this.publicURL ? `${this.publicURL}/api/v1/github/webhook` : null } : { id: 'github', configured: false, status: 'not_configured' };
  }
  save(input) {
    const existing = this.config() || { id: 'github' };
    ensure(/^\d+$/.test(String(input.appId || existing.appId || '')), 'Enter the GitHub App ID.');
    ensure(!input.installationId || /^\d+$/.test(String(input.installationId)), 'Enter a numeric installation ID.');
    const result = { ...existing, appId: String(input.appId || existing.appId), slug: String(input.slug || existing.slug || ''), installationId: String(input.installationId || existing.installationId || ''), status: 'configured' };
    if (result.appId !== existing.appId) { result.installationId = String(input.installationId || ''); delete result.account; delete result.checkedAt; ensure(input.privateKey && input.webhookSecret, 'Changing the GitHub App requires its own private key and webhook secret.'); }
    if (input.privateKey) result.privateKeyRef = this.store.secret(privateKey(input.privateKey), existing.privateKeyRef);
    if (input.webhookSecret) { ensure(input.webhookSecret.length >= 24, 'Use a webhook secret of at least 24 characters.'); result.webhookSecretRef = this.store.secret(input.webhookSecret, existing.webhookSecretRef); }
    ensure(result.privateKeyRef && result.webhookSecretRef, 'A GitHub App private key and webhook secret are required.');
    this.store.put('integration', result); return this.publicConfig();
  }
  jwt() {
    const config = this.config(); ensure(config?.privateKeyRef, 'Configure a GitHub App in Settings → Integrations.', 409, 'github_not_configured');
    const now = Math.floor(Date.now() / 1000), encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: config.appId })}`;
    const signature = createSign('RSA-SHA256').update(unsigned).sign(this.store.reveal(config.privateKeyRef), 'base64url');
    return `${unsigned}.${signature}`;
  }
  async request(path, { method = 'GET', body, jwt = false, token } = {}) {
    const response = await this.fetch(`https://api.github.com${path}`, { method, headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Drevanta', Authorization: `Bearer ${jwt ? this.jwt() : token || await this.installationToken()}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000), redirect: 'error' });
    ensure(response.ok, `GitHub returned ${response.status}. Check the App installation and repository permissions.`, 502, 'github_error');
    return response.status === 204 ? null : response.json();
  }
  async installationToken() {
    const config = this.config(); ensure(config?.installationId, 'Select a GitHub App installation first.', 409, 'github_not_configured');
    const result = await this.request(`/app/installations/${config.installationId}/access_tokens`, { method: 'POST', jwt: true, body: {} });
    return result.token;
  }
  async test() {
    const config = this.config(); ensure(config?.installationId, 'Enter the App installation ID.', 409);
    const installation = await this.request(`/app/installations/${config.installationId}`, { jwt: true });
    await this.installationToken();
    this.store.put('integration', { ...config, account: installation.account?.login, status: 'connected', checkedAt: new Date().toISOString() });
    return this.publicConfig();
  }
  async repositories() {
    const token = await this.installationToken(), result = [];
    for (let page = 1; page <= 5; page++) {
      const data = await this.request(`/installation/repositories?per_page=100&page=${page}`, { token });
      result.push(...data.repositories.map(repo => ({ id: repo.id, name: repo.full_name, private: repo.private, defaultBranch: repo.default_branch })));
      if (data.repositories.length < 100) break;
    }
    return result;
  }
  async branches(repository) { const repo = githubRepository(repository), data = await this.request(`/repos/${repo}/branches?per_page=100`); return data.map(branch => ({ name: branch.name, sha: branch.commit.sha })); }
  async archive(repository, ref) {
    const repo = githubRepository(repository); ensure(typeof ref === 'string' && ref.length < 250 && !/[\x00-\x1f]/.test(ref), 'Choose a branch or commit.');
    const token = await this.installationToken(), commit = await this.request(`/repos/${repo}/commits/${encodeURIComponent(ref)}`, { token });
    ensure(/^[a-f0-9]{40}$/.test(commit.sha), 'GitHub did not return an exact source commit.', 502);
    let response = await this.fetch(`https://api.github.com/repos/${repo}/zipball/${commit.sha}`, { headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'Drevanta', 'X-GitHub-Api-Version': '2022-11-28' }, redirect: 'manual', signal: AbortSignal.timeout(30000) });
    if ([301, 302, 303, 307].includes(response.status)) {
      const url = new URL(response.headers.get('location'));
      ensure(url.protocol === 'https:' && url.hostname === 'codeload.github.com' && !url.username && !url.password, 'Unexpected GitHub archive destination.', 502);
      response = await this.fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60000) });
    }
    ensure(response.ok && response.body, 'Could not download the GitHub source archive.', 502);
    const chunks = []; let size = 0;
    for await (const chunk of response.body) { size += chunk.length; ensure(size <= SOURCE_LIMITS.compressed, 'The repository archive exceeds the upload limit.', 413); chunks.push(chunk); }
    const bytes = Buffer.concat(chunks), inspected = inspectZip(bytes);
    const prefix = inspected.entries[0].name.split('/')[0] + '/';
    ensure(inspected.entries.every(entry => entry.name.startsWith(prefix)), 'Unexpected GitHub archive root.', 502);
    inspected.entries = inspected.entries.map(entry => ({ ...entry, name: entry.name.slice(prefix.length) }));
    return { bytes, inspected, commit: commit.sha, repository: repo };
  }
  async status(repository, sha, state, description, targetURL) {
    if (!/^[a-f0-9]{40}$/.test(sha || '')) return;
    await this.request(`/repos/${githubRepository(repository)}/statuses/${sha}`, { method: 'POST', body: { state, context: 'drevanta/deployment', description: description.slice(0, 140), ...(targetURL ? { target_url: targetURL } : {}) } });
  }
  verify(bytes, signature) {
    const config = this.config(); ensure(config?.webhookSecretRef, 'GitHub webhooks are not configured.', 503);
    ensure(/^sha256=[a-f0-9]{64}$/.test(signature || ''), 'Invalid webhook signature.', 401);
    const expected = 'sha256=' + createHmac('sha256', this.store.reveal(config.webhookSecretRef)).update(bytes).digest('hex');
    ensure(timingSafeEqual(Buffer.from(signature), Buffer.from(expected)), 'Invalid webhook signature.', 401);
  }
  manifest(actor) {
    ensure(this.publicURL.startsWith('https://'), 'Set DREVANTA_PUBLIC_URL to the console’s HTTPS address before creating a GitHub App.', 409);
    const state = randomBytes(32).toString('base64url');
    this.store.put('githubHandshake', { id: digest(state), actorId: actor.id, expiresAt: Date.now() + 3600_000, stage: 'manifest' });
    return { action: `https://github.com/settings/apps/new?state=${encodeURIComponent(state)}`, manifest: { name: 'Drevanta server manager ' + randomBytes(4).toString('hex'), url: this.publicURL, public: false, redirect_url: `${this.publicURL}/api/v1/github/manifest/callback`, setup_url: `${this.publicURL}/api/v1/github/setup`, hook_attributes: { url: `${this.publicURL}/api/v1/github/webhook`, active: true }, default_permissions: { contents: 'read', metadata: 'read', statuses: 'write' }, default_events: ['push'] } };
  }
  async completeManifest(code, state) {
    const handshake = this.store.get('githubHandshake', digest(state || ''));
    ensure(handshake?.stage === 'manifest' && handshake.expiresAt > Date.now(), 'This GitHub setup link has expired or was already used.', 400);
    const actor = this.store.get('credential', handshake.actorId); ensure(actor?.owner && !actor.revokedAt && Date.parse(actor.expiresAt) > Date.now(), 'The initiating owner session is no longer active.', 401);
    ensure(/^[A-Za-z0-9_-]{1,200}$/.test(code || ''), 'Missing GitHub manifest code.');
    this.store.put('githubHandshake', { ...handshake, stage: 'exchanging' });
    const response = await this.fetch(`https://api.github.com/app-manifests/${code}/conversions`, { method: 'POST', headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Drevanta', 'X-GitHub-Api-Version': '2022-11-28' }, redirect: 'error', signal: AbortSignal.timeout(20000) });
    ensure(response.ok, 'GitHub could not complete App registration. Start again from Integrations.', 502);
    const app = await response.json(); this.save({ appId: app.id, slug: app.slug, privateKey: app.pem, webhookSecret: app.webhook_secret });
    this.store.put('githubHandshake', { ...handshake, stage: 'installation' });
    this.store.audit(actor, 'github.manifest.complete', String(app.id));
    return `https://github.com/apps/${encodeURIComponent(app.slug)}/installations/new?state=${encodeURIComponent(state)}`;
  }
  async completeInstallation(installationId, state) {
    const handshake = this.store.get('githubHandshake', digest(state || ''));
    ensure(handshake?.stage === 'installation' && handshake.expiresAt > Date.now(), 'The installation handshake is not valid. Enter its installation ID in Integrations.', 400);
    const actor = this.store.get('credential', handshake.actorId); ensure(actor?.owner && !actor.revokedAt && Date.parse(actor.expiresAt) > Date.now(), 'The initiating owner session is no longer active.', 401);
    ensure(/^\d+$/.test(installationId || ''), 'Invalid installation ID.');
    this.store.put('integration', { ...this.config(), installationId }); await this.test(); this.store.remove('githubHandshake', handshake.id);
    return this.publicURL + '/#settings/integrations';
  }
}
