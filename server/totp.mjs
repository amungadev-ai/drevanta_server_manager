import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { ensure, digest } from './security.mjs';
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(bytes) { let bits = 0, value = 0, result = ''; for (const byte of bytes) { value = (value << 8) | byte; bits += 8; while (bits >= 5) { result += alphabet[(value >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) result += alphabet[(value << (5 - bits)) & 31]; return result; }
function decode(text) { let bits = 0, value = 0; const bytes = []; for (const char of text.toUpperCase().replace(/=+$/, '')) { const digit = alphabet.indexOf(char); ensure(digit >= 0, 'Invalid authenticator configuration.'); value = (value << 5) | digit; bits += 5; if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(bytes); }
// RFC 6238, SHA-1, 30-second counters. The tests include the published RFC vectors.
export function totp(secret, timestamp = Date.now(), digits = 6) { const message = Buffer.alloc(8); message.writeBigUInt64BE(BigInt(Math.floor(timestamp / 30000))); const hash = createHmac('sha1', decode(secret)).update(message).digest(), offset = hash[hash.length - 1] & 15; return String((hash.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits).padStart(digits, '0'); }
export function verifyTotp(secret, code, { timestamp = Date.now(), after = -1 } = {}) { if (!/^\d{6}$/.test(String(code || ''))) return null; const counter = Math.floor(timestamp / 30000); for (const delta of [0, -1, 1]) { const value = counter + delta; if (value > after && value >= 0 && timingSafeEqual(Buffer.from(totp(secret, value * 30000)), Buffer.from(String(code)))) return value; } return null; }
export const newTotpSecret = () => base32(randomBytes(20));
export const recoveryCodes = () => Array.from({ length: 10 }, () => randomBytes(12).toString('hex').match(/.{1,6}/g).join('-'));
export const recoveryHash = code => digest(String(code || '').replace(/[-\s]/g, '').toLowerCase());
export function verifyOwnerMfa(store, account, code) {
  if (!account.mfaEnabled) return account;
  ensure(code, 'Enter an authenticator or recovery code.', 401, 'mfa_required');
  const match = account.mfaRecoveryHashes?.indexOf(recoveryHash(code)) ?? -1;
  if (match >= 0) { store.audit({ id: 'owner' }, 'mfa.recovery.used', 'owner'); return { ...account, mfaRecoveryHashes: account.mfaRecoveryHashes.filter((_, index) => index !== match) }; }
  const counter = verifyTotp(store.reveal(account.mfaSecretRef), code, { after: account.mfaLastCounter ?? -1 });
  ensure(counter !== null, 'The authenticator or recovery code is invalid or was already used.', 401, 'mfa_invalid'); return { ...account, mfaLastCounter: counter };
}
