import { resolve4, resolve6 } from 'node:dns/promises';
import { isIP } from 'node:net';
import { timingSafeEqual } from 'node:crypto';
import { ensure, Problem, digest, newSecret, label, passwordHash } from './security.mjs';
import { newTotpSecret, verifyTotp, recoveryCodes, recoveryHash } from './totp.mjs';
const now = () => new Date().toISOString();
export const hostname = value => { ensure(typeof value === 'string' && /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(value), 'Enter a domain such as panel.example.com.'); return value; };
export class Bootstrap {
  constructor(plane, options = {}) {
    this.plane = plane; this.store = plane.store; this.options = options; this.running = false;
    if (options.recoverJobs !== false) for (const task of this.store.list('setupTask').filter(task => task.state === 'running')) this.store.put('setupTask', { ...task, state: 'recovery_required', error: 'Setup restarted while configuring HTTPS. Continue with the IP or retry the domain.', finishedAt: now() });
  }
  state() { return this.store.get('bootstrap', 'installation'); }
  complete() { return !!this.store.get('owner', 'owner'); }
  prepare({ serverIP, publicURL, hours = 24 }) {
    ensure(!this.complete(), 'This server already has an administrator. Use normal sign-in.', 409, 'already_claimed');
    ensure(isIP(serverIP) === 4 && new URL(publicURL).protocol === 'https:' && new URL(publicURL).hostname === serverIP, 'Use the server’s HTTPS IPv4 address.'); ensure(Number.isInteger(hours) && hours >= 1 && hours <= 48, 'Choose a claim lifetime of 1–48 hours.');
    const token = newSecret('dv_claim'), previous = this.state();
    this.store.transaction(() => { for (const session of this.store.list('setupSession')) this.store.put('setupSession', { ...session, revokedAt: now() }); this.store.put('bootstrap', { ...previous, id: 'installation', phase: 'unclaimed', serverIP, publicURL, claimHash: digest(token), claimExpiresAt: new Date(Date.now() + hours * 3600000).toISOString(), claimedAt: null, completedAt: null, addressMode: previous?.addressMode || 'ip', addressRevision: (previous?.addressRevision || 0) + 1, screen: previous?.pendingOwner ? Math.max(2, previous.screen || 2) : 1 }); this.store.audit({ id: 'local-installer' }, 'setup.claim.issue', 'installation'); });
    return { claimURL: publicURL.replace(/\/$/, '') + '/#claim=' + token, expiresAt: this.state().claimExpiresAt };
  }
  claim(token) {
    ensure(typeof token === 'string' && /^dv_claim_[A-Za-z0-9_-]{43}$/.test(token), 'Use the claim link printed by the installer.', 401, 'claim_invalid'); const secret = newSecret('dv_setup');
    const session = this.store.transaction(() => { const state = this.state(); ensure(!this.complete() && state?.phase === 'unclaimed' && state.claimHash && timingSafeEqual(Buffer.from(state.claimHash), Buffer.from(digest(token))) && Date.parse(state.claimExpiresAt) > Date.now(), 'This claim link is expired, used or replaced. Run “drevanta claim” over SSH to generate a new link.', 401, 'claim_invalid'); const session = this.store.create('setupSession', { hash: digest(secret), expiresAt: new Date(Date.now() + 7200000).toISOString(), maximumExpiresAt: new Date(Date.now() + 86400000).toISOString(), revokedAt: null }); this.store.put('bootstrap', { ...state, phase: 'in_progress', claimHash: null, claimedAt: now() }); this.store.audit(session, 'setup.claim.consume', 'installation'); return session; });
    return { secret, state: this.publicState(session) };
  }
  session(secret) {
    ensure(typeof secret === 'string' && secret.length < 200 && !this.complete(), 'Open a current installation claim link.', 401, 'setup_session_required'); const session = this.store.list('setupSession').find(session => session.hash === digest(secret));
    ensure(session && !session.revokedAt && Date.parse(session.expiresAt) > Date.now() && this.state()?.phase === 'in_progress', 'Your setup session expired. Run “drevanta claim” over SSH to resume.', 401, 'setup_session_expired');
    if (Date.parse(session.expiresAt) - Date.now() < 3600000) return this.store.put('setupSession', { ...session, expiresAt: new Date(Math.min(Date.now() + 7200000, Date.parse(session.maximumExpiresAt))).toISOString() }); return session;
  }
  assertSession(session) { const current = this.store.get('setupSession', session.id); ensure(current && !current.revokedAt && Date.parse(current.expiresAt) > Date.now() && !this.complete() && this.state()?.phase === 'in_progress', 'This setup session is no longer active.', 401, 'setup_session_expired'); }
  update(session, fields) { this.assertSession(session); return this.store.put('bootstrap', { ...this.state(), ...fields }); }
  publicState(session) {
    const state = this.state(), complete = this.complete();
    if (!session || complete) return { phase: complete ? 'complete' : state?.phase || 'awaiting_claim', initialized: complete, requiresClaim: !complete, serverIP: state?.serverIP || this.options.serverIP || null, publicURL: state?.publicURL || this.options.publicURL || null };
    const task = this.store.get('setupTask', state.domainTaskId);
    return { phase: state.phase, initialized: false, requiresClaim: false, serverIP: state.serverIP, publicURL: state.publicURL, screen: state.screen || 1, administrator: state.pendingOwner ? { username: state.pendingOwner.username, email: state.pendingOwner.email } : null, mfaEnabled: !!state.pendingOwner?.mfaEnabled, mfaDecided: !!state.mfaDecided, addressMode: state.addressMode || 'ip', addressSaved: !!state.addressSaved, domain: state.domain || '', domainVerified: !!state.domainVerified, preferredURL: state.addressMode === 'domain' && state.domainVerified ? 'https://' + state.domain : state.publicURL, domainTask: task ? { id: task.id, state: task.state, error: task.error, hostname: task.hostname } : null };
  }
  async administrator(session, input) {
    this.assertSession(session); const username = label(input.username, 50), email = String(input.email || '').trim(); ensure(username.length >= 3 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254, 'Enter a username of at least three characters and a valid email address.'); ensure(input.password === input.confirmPassword, 'The passwords do not match.'); const hash = await passwordHash(input.password); this.assertSession(session);
    this.update(session, { pendingOwner: { ...this.state().pendingOwner, id: 'owner', username, email, passwordHash: hash }, screen: 2 }); this.store.audit(session, 'setup.administrator.save', 'installation'); return this.publicState(session);
  }
  enrollment(session) {
    this.assertSession(session); const state = this.state(); ensure(state.pendingOwner, 'Create the administrator first.', 409); let reference = state.pendingOwner.mfaSecretRef;
    if (!reference) { reference = this.store.secret(newTotpSecret()); this.update(session, { pendingOwner: { ...state.pendingOwner, mfaSecretRef: reference } }); }
    const secret = this.store.reveal(reference); return { secret, uri: `otpauth://totp/${encodeURIComponent('Drevanta:' + state.pendingOwner.username)}?secret=${secret}&issuer=Drevanta&algorithm=SHA1&digits=6&period=30`, enabled: !!state.pendingOwner.mfaEnabled };
  }
  mfa(session, input) {
    this.assertSession(session); const state = this.state(); ensure(state.pendingOwner, 'Create the administrator first.', 409);
    if (input.enabled === false) { this.update(session, { pendingOwner: { ...state.pendingOwner, mfaEnabled: false, mfaRecoveryHashes: [] }, mfaDecided: true, screen: 3 }); return { state: this.publicState(session) }; }
    ensure(state.pendingOwner.mfaSecretRef, 'Open authenticator enrollment first.', 409); const counter = verifyTotp(this.store.reveal(state.pendingOwner.mfaSecretRef), input.code, { after: state.pendingOwner.mfaLastCounter ?? -1 }); ensure(counter !== null, 'Enter a current six-digit authenticator code that has not been used.', 400, 'mfa_invalid');
    const codes = recoveryCodes(); this.update(session, { pendingOwner: { ...state.pendingOwner, mfaEnabled: true, mfaLastCounter: counter, mfaRecoveryHashes: codes.map(recoveryHash) }, mfaDecided: true, screen: 2 }); this.store.audit(session, 'setup.mfa.enable', 'installation'); return { recoveryCodes: codes, state: this.publicState(session) };
  }
  async checkDomain(session, value) {
    this.assertSession(session); const domain = hostname(value); let addresses;
    try { addresses = await (this.options.resolve4 || resolve4)(domain); } catch { throw new Problem(409, 'This domain does not have a public A record yet. Point it to the server or continue with the IP.', 'dns_not_ready'); }
    ensure(addresses.length && addresses.every(address => address === this.state().serverIP), 'Every A record must point to this server’s public IP. You can continue using the IP while DNS updates.', 409, 'dns_mismatch');
    const ipv6 = await (this.options.resolve6 || resolve6)(domain).catch(() => []); ensure(!ipv6.length, 'This installation uses IPv4. Remove the domain’s AAAA record or continue using the server IP.', 409, 'dns_ipv6_mismatch'); this.assertSession(session); return { hostname: domain, addresses, matches: true };
  }
  async address(session, input) {
    this.assertSession(session); ensure(this.state().pendingOwner && this.state().mfaDecided, 'Complete the account and MFA choice first.', 409); ensure(['ip', 'domain'].includes(input.mode), 'Choose the server IP or a custom domain.');
    if (input.mode === 'ip' || input.pending) { this.update(session, { addressMode: 'ip', addressSaved: true, addressRevision: (this.state().addressRevision || 0) + 1, ...(input.domain ? { domain: hostname(input.domain), domainVerified: false } : {}), screen: 5 }); return { status: 200, body: this.publicState(session) }; }
    await this.checkDomain(session, input.domain); const revision = (this.state().addressRevision || 0) + 1, task = this.store.create('setupTask', { type: 'console.domain', hostname: input.domain, revision, state: 'queued', requestedAt: now(), actorId: session.id }); this.update(session, { addressMode: 'domain', addressSaved: false, domain: input.domain, domainVerified: false, domainTaskId: task.id, addressRevision: revision, screen: 4 }); this.store.audit(session, 'setup.domain.queue', task.id); return { status: 202, body: { operation: task, state: this.publicState(session) } };
  }
  async runNext() {
    if (this.running) return; const task = this.store.list('setupTask').find(task => task.state === 'queued'); if (!task) return;
    if (this.state().addressRevision !== task.revision || this.complete()) { this.store.put('setupTask', { ...task, state: 'canceled', finishedAt: now() }); return; }
    this.running = true; this.store.put('setupTask', { ...task, state: 'running', startedAt: now() });
    try { const actor = this.store.get('setupSession', task.actorId); this.assertSession(actor || {}); await this.checkDomain(actor, task.hostname); ensure(this.options.configureConsole, 'The HTTPS adapter is unavailable. Continue with the server IP or inspect the installer log.', 503); const receipt = await this.options.configureConsole(task.hostname); ensure(receipt?.tls && receipt.url === 'https://' + task.hostname, 'The custom domain’s HTTPS route did not verify.', 502); this.store.put('setupTask', { ...task, state: 'succeeded', result: receipt, finishedAt: now() }); if (!this.complete() && this.state().addressRevision === task.revision) this.store.put('bootstrap', { ...this.state(), domainVerified: true, addressSaved: true, screen: 5 }); }
    catch (error) { this.store.put('setupTask', { ...task, state: error.partial ? 'recovery_required' : error.status === 503 ? 'blocked' : 'failed', error: this.store.redact(error.message), finishedAt: now() }); }
    finally { this.running = false; }
  }
  finish(session) {
    this.assertSession(session); const account = this.store.transaction(() => { const state = this.state(); ensure(state.pendingOwner && state.mfaDecided && state.addressSaved, 'Complete the account, MFA choice and server address first.', 409); ensure(state.addressMode !== 'domain' || state.domainVerified, 'Wait for HTTPS or continue using the server IP.', 409); const account = this.store.put('owner', { ...state.pendingOwner, createdAt: now() }); this.store.put('installation', { id: 'server', serverIP: state.serverIP, publicURL: state.publicURL, preferredURL: state.addressMode === 'domain' ? 'https://' + state.domain : state.publicURL, domain: state.domain || null, completedAt: now() }); this.store.put('bootstrap', { ...state, phase: 'complete', pendingOwner: null, claimHash: null, completedAt: now(), screen: 6 }); for (const record of this.store.list('setupSession')) this.store.put('setupSession', { ...record, revokedAt: now() }); this.store.audit(session, 'setup.complete', 'installation'); return account; });
    const preferredURL = this.store.get('installation', 'server').preferredURL;
    this.plane.options.publicURL = preferredURL; this.plane.github.publicURL = preferredURL;
    return { ...this.plane.ownerSession(account), address: preferredURL, state: { phase: 'complete', screen: 6, username: account.username } };
  }
}
