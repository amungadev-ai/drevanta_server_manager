import { randomUUID } from 'node:crypto';
export class DrevantaClient {
  constructor({ url, token, fetchImpl = fetch }) {
    const parsed = new URL(url); if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))) throw Error('Use HTTPS, or a loopback address reached through an SSH tunnel.');
    if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') throw Error('Use the installation origin without credentials or a path.');
    this.url = parsed.origin; this.token = token; this.fetch = fetchImpl;
  }
  async request(method, path, data, options = {}) {
    const binary = Buffer.isBuffer(data);
    const response = await this.fetch(this.url + '/api/v1' + path, { method, headers: { ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}), ...(data !== undefined ? { 'Content-Type': binary ? 'application/zip' : 'application/json' } : {}), ...(['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? { 'Idempotency-Key': `request:${randomUUID()}` } : {}), ...options.headers }, body: data === undefined ? undefined : binary ? data : JSON.stringify(data), signal: options.signal || AbortSignal.timeout(120000), redirect: 'error' });
    const value = await response.json(); if (!response.ok) { const error = Error(value.error?.message || `Drevanta returned ${response.status}.`); error.status = response.status; error.code = value.error?.code; throw error; } return value;
  }
  async deploy(appId, bytes, { sourceId, onProgress = () => {}, wait = true } = {}) {
    const app = await this.request('GET', `/applications/${appId}`);
    if (bytes) { const source = await this.request('POST', `/applications/${appId}/sources`, bytes); sourceId = source.id; }
    let operation = await this.request('POST', `/applications/${appId}/deployments`, { expectedRevision: app.configRevision, ...(sourceId ? { sourceId } : {}) }, { headers: { 'Idempotency-Key': `client:${randomUUID()}` } });
    if (!wait) return operation;
    for (let poll = 0; poll < 1800; poll++) {
      onProgress(operation);
      if (['succeeded', 'failed', 'blocked', 'canceled', 'recovery_required'].includes(operation.state)) { if (operation.state !== 'succeeded') throw Error(operation.error || `Deployment ${operation.state}.`); return operation; }
      await new Promise(resolvePromise => setTimeout(resolvePromise, 500)); operation = await this.request('GET', `/operations/${operation.id}`);
    }
    throw Error('The client stopped waiting. The deployment remains visible in job history.');
  }
}
