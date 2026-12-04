import { ensure, owner, passwordMatches } from './security.mjs';
import { newTotpSecret, verifyTotp, verifyOwnerMfa, recoveryCodes, recoveryHash } from './totp.mjs';
export async function mfaRequest(plane, actor, method, action, input) {
  owner(actor); const store = plane.store; let account = store.get('owner', 'owner'); ensure(account, 'Complete initial setup first.', 409);
  if (method === 'GET' && !action) return { status: 200, body: { enabled: !!account.mfaEnabled, recoveryCodesRemaining: account.mfaRecoveryHashes?.length || 0 } };
  ensure(method === 'POST', 'MFA operation not found.', 404);
  if (action === 'enrollment') {
    ensure(!account.mfaEnabled, 'Disable the existing authenticator before enrolling a replacement.', 409); ensure(await passwordMatches(input.password, account.passwordHash), 'The administrator password is incorrect.', 401); const current = store.get('owner', 'owner'); ensure(!current.mfaEnabled && current.passwordHash === account.passwordHash, 'The account changed. Try again.', 409);
    const old = store.get('mfaEnrollment', actor.id); if (old?.secretRef) store.forget(old.secretRef); const secret = newTotpSecret(), record = store.put('mfaEnrollment', { id: actor.id, secretRef: store.secret(secret), passwordHash: current.passwordHash, expiresAt: Date.now() + 600000, attempts: 0 }); store.audit(actor, 'mfa.enrollment.begin', 'owner');
    return { status: 200, body: { secret, uri: `otpauth://totp/${encodeURIComponent('Drevanta:' + account.username)}?secret=${secret}&issuer=Drevanta&algorithm=SHA1&digits=6&period=30`, expiresAt: record.expiresAt } };
  }
  if (action === 'enable') {
    const record = store.get('mfaEnrollment', actor.id); ensure(record && record.expiresAt > Date.now() && !account.mfaEnabled && record.passwordHash === account.passwordHash && record.attempts < 5, 'Start authenticator enrollment again.', 409); const counter = verifyTotp(store.reveal(record.secretRef), input.code); store.put('mfaEnrollment', { ...record, attempts: record.attempts + 1 }); ensure(counter !== null, 'Enter the current authenticator code.', 400, 'mfa_invalid');
    const codes = recoveryCodes(); store.put('owner', { ...account, mfaEnabled: true, mfaSecretRef: record.secretRef, mfaLastCounter: counter, mfaRecoveryHashes: codes.map(recoveryHash) }); store.remove('mfaEnrollment', actor.id); store.audit(actor, 'mfa.enable', 'owner'); return { status: 200, body: { enabled: true, recoveryCodes: codes } };
  }
  ensure(['disable', 'recovery'].includes(action) && account.mfaEnabled, 'MFA operation not available.', 409); ensure(await passwordMatches(input.password, account.passwordHash), 'The administrator password is incorrect.', 401); const current = store.get('owner', 'owner'); ensure(current.passwordHash === account.passwordHash && current.mfaSecretRef === account.mfaSecretRef && current.mfaEnabled, 'The account changed. Try again.', 409); account = verifyOwnerMfa(store, current, input.code);
  if (action === 'disable') { const reference = account.mfaSecretRef; store.put('owner', { ...account, mfaEnabled: false, mfaSecretRef: null, mfaRecoveryHashes: [], mfaLastCounter: null }); store.forget(reference); store.audit(actor, 'mfa.disable', 'owner'); return { status: 200, body: { enabled: false } }; }
  const codes = recoveryCodes(); store.put('owner', { ...account, mfaRecoveryHashes: codes.map(recoveryHash) }); store.audit(actor, 'mfa.recovery.replace', 'owner'); return { status: 200, body: { recoveryCodes: codes } };
}
