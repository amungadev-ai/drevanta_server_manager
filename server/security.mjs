import { randomBytes, createHash, scrypt as scryptCallback, timingSafeEqual, createPrivateKey } from 'node:crypto';
import { promisify } from 'node:util';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

const scrypt = promisify(scryptCallback);
export const SCOPES = Object.freeze(['apps:read', 'apps:write', 'sources:write', 'deployments:write', 'logs:read', 'jobs:read', 'jobs:cancel', 'databases:read', 'databases:write', 'storage:read', 'storage:write', 'files:read', 'files:write', 'ai:run']);
export class Problem extends Error { constructor(status, message, code = 'invalid_request') { super(message); this.status = status; this.code = code; } }
export const ensure = (condition, message, status = 400, code) => { if (!condition) throw new Problem(status, message, code); };
export const digest = value => createHash('sha256').update(value).digest('hex');
export const newSecret = prefix => `${prefix}_${randomBytes(32).toString('base64url')}`;
export function label(value, max = 80) { const result = String(value || '').trim(); ensure(result.length > 0 && result.length <= max && !/[\x00-\x1f]/.test(result), `Enter a name between 1 and ${max} characters.`); return result; }
export function databaseName(value) { ensure(/^[a-z][a-z0-9_]{0,47}$/.test(value || ''), 'Use up to 48 lowercase letters, numbers or underscores, starting with a letter.'); return value; }
export function relativePath(value = '.') {
  ensure(typeof value === 'string' && value.length < 512 && !value.includes('\\') && !value.includes('\0') && !value.startsWith('/') && !/^[a-z]:/i.test(value), 'Choose a relative project path.');
  const parts = value.split('/'); ensure(!parts.includes('..'), 'A project path cannot leave its source root.');
  return parts.filter(part => part && part !== '.').join('/') || '.';
}
export async function passwordHash(password) { ensure(typeof password === 'string' && password.length >= 14 && password.length <= 200, 'Use an owner password between 14 and 200 characters.'); const salt = randomBytes(16).toString('hex'); return `${salt}:${(await scrypt(password, salt, 64)).toString('hex')}`; }
export async function passwordMatches(password, hash) { try { const [salt, expected] = hash.split(':'); const actual = await scrypt(String(password).slice(0, 200), salt, 64); return timingSafeEqual(actual, Buffer.from(expected, 'hex')); } catch { return false; } }
export function authenticate(store, token) {
  ensure(typeof token === 'string' && token.length <= 512, 'Sign in or provide an API token.', 401, 'authentication_required');
  const hash = digest(token), actor = store.list('credential').find(value => value.hash === hash);
  ensure(actor && !actor.revokedAt && Date.parse(actor.expiresAt) > Date.now(), 'This credential is invalid, expired or revoked.', 401, 'authentication_required');
  if (!actor.lastUsedAt || Date.now() - Date.parse(actor.lastUsedAt) > 60_000) store.put('credential', { ...actor, lastUsedAt: new Date().toISOString() });
  return actor;
}
export function allow(actor, scope, projectId) {
  ensure(actor && (actor.owner || actor.scopes?.includes(scope)), `Permission required: ${scope}.`, 403, 'permission_denied');
  if (!actor.owner) ensure(projectId && actor.projectIds?.includes(projectId), 'This resource is outside the credential’s projects.', 403, 'project_denied');
}
export function owner(actor) { ensure(actor?.owner, 'An owner session is required for access and integration settings.', 403, 'owner_required'); }
export function publicCredential(value) { const { hash, ...result } = value; return result; }
export function issueCredential(store, actor, input) {
  owner(actor); const name = label(input.name), scopes = [...new Set(input.scopes || [])], projectIds = [...new Set(input.projectIds || [])];
  ensure(scopes.length && scopes.every(value => SCOPES.includes(value)), 'Choose valid permissions.');
  // An empty projectIds list is a deliberate workspace-wide token: it sees every
  // project through visible(). Only listed projects must exist.
  ensure(projectIds.every(value => store.get('project', value)), 'Choose an existing project.');
  const days = Number(input.days || 30); ensure(Number.isInteger(days) && days >= 1 && days <= 90, 'Expiry must be between 1 and 90 days.');
  const token = newSecret('dv_agent');
  const record = store.create('credential', { name, scopes, projectIds, hash: digest(token), suffix: token.slice(-6), owner: false, kind: 'agent', expiresAt: new Date(Date.now() + days * 86400_000).toISOString(), revokedAt: null });
  store.audit(actor, 'credential.create', record.id); return { credential: publicCredential(record), token };
}
export function githubRepository(value) { ensure(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value || '') && !value.includes('..'), 'Use a GitHub repository in owner/name format.'); return value; }
export function sshPublicKey(value) {
  const line = String(value || '').trim(); ensure(line.length < 16000 && !/[\r\n]/.test(line), 'Enter one SSH public key.');
  const parts = line.split(/\s+/); ensure(['ssh-ed25519', 'ssh-rsa'].includes(parts[0]) && /^[A-Za-z0-9+/]+={0,2}$/.test(parts[1] || ''), 'Use an Ed25519 or RSA public key, without authorized_keys options.');
  const data = Buffer.from(parts[1], 'base64'); let offset = 0;
  const field = () => { ensure(offset + 4 <= data.length, 'Invalid SSH public key.'); const length = data.readUInt32BE(offset); offset += 4; ensure(length <= data.length - offset, 'Invalid SSH public key.'); const result = data.subarray(offset, offset + length); offset += length; return result; };
  ensure(field().toString() === parts[0], 'SSH key type does not match its contents.');
  if (parts[0] === 'ssh-ed25519') ensure(field().length === 32, 'Invalid Ed25519 public key.');
  else { field(); const modulus = field(); ensure(modulus.length >= 257, 'Use an RSA key of at least 2048 bits.'); }
  ensure(offset === data.length, 'Unexpected SSH key data.');
  return { key: `${parts[0]} ${parts[1]}`, fingerprint: `SHA256:${createHash('sha256').update(data).digest('base64').replace(/=+$/, '')}`, algorithm: parts[0] };
}
export function privateKey(value) { try { const key = createPrivateKey(value); ensure(key.asymmetricKeyType === 'rsa', 'GitHub App authentication requires an RSA private key.'); } catch (error) { if (error instanceof Problem) throw error; throw new Problem(400, 'Enter a valid GitHub App RSA private key in PEM format.'); } return value; }
export async function externalHost(host, trustedHosts = []) {
  ensure(typeof host === 'string' && /^[A-Za-z0-9.:-]{1,253}$/.test(host), 'Enter a database hostname or IP address.');
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  ensure(addresses.length, 'The database hostname did not resolve.');
  for (const { address } of addresses) {
    const privateAddress = /^(127\.|0\.|10\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::|fc|fd|fe80:)/i.test(address) || address.includes('::ffff:');
    ensure(!privateAddress || trustedHosts.includes(host), 'Private database hosts must first be allowed in the server’s trusted-host configuration.', 403);
  }
  return addresses;
}
