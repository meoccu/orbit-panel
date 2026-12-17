import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RateLimiter,
  base32Decode,
  base32Encode,
  createSession,
  decryptSecret,
  encryptSecret,
  generateTotpSecret,
  hashPassword,
  newApiToken,
  totpCode,
  verifyPassword,
  verifySession,
  verifyTotp,
} from '../src/auth.mjs';

test('password hashing roundtrip', () => {
  const hash = hashPassword('correct horse battery staple');
  assert.match(hash, /^scrypt\$/);
  assert.equal(verifyPassword('correct horse battery staple', hash), true);
  assert.equal(verifyPassword('wrong', hash), false);
  assert.notEqual(hashPassword('same'), hashPassword('same'));
});

test('session token roundtrip, tampering and expiry', () => {
  const admin = { id: 7, session_version: 2 };
  const { token, payload } = createSession(admin, 'secret-key', { days: 1 });
  const verified = verifySession(token, 'secret-key');
  assert.equal(verified.aid, 7);
  assert.equal(verified.ver, 2);
  assert.equal(verified.csrf, payload.csrf);
  assert.equal(verifySession(token, 'other-key'), null);
  assert.equal(verifySession(token.slice(0, -2) + 'xx', 'secret-key'), null);
  const expired = createSession(admin, 'secret-key', { days: -1 });
  assert.equal(verifySession(expired.token, 'secret-key'), null);
});

test('base32 and TOTP RFC 6238 vector', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode(secret), Buffer.from('12345678901234567890'));
  assert.equal(totpCode(secret, 1), '287082');
  assert.equal(totpCode(secret, 2), '359152');
});

test('verifyTotp accepts current code only', () => {
  const secret = generateTotpSecret();
  const counter = Math.floor(Date.now() / 30000);
  assert.equal(verifyTotp(secret, totpCode(secret, counter)), true);
  assert.equal(verifyTotp(secret, '000000'), false);
  assert.equal(verifyTotp(secret, '12345'), false);
});

test('TOTP secrets are encrypted at rest', () => {
  const secret = generateTotpSecret();
  const panelSecret = 'panel-secret';
  const enc = encryptSecret(secret, panelSecret);
  assert.match(enc, /^v1:/);
  assert.equal(decryptSecret(enc, panelSecret), secret);
  assert.equal(decryptSecret(enc, 'wrong'), null);
  assert.equal(decryptSecret('garbage', panelSecret), null);
});

test('rate limiter blocks after the limit and resets', () => {
  const limiter = new RateLimiter();
  assert.equal(limiter.hit('k', 2, 60000).allowed, true);
  assert.equal(limiter.hit('k', 2, 60000).allowed, true);
  const blocked = limiter.hit('k', 2, 60000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfter > 0);
  limiter.reset('k');
  assert.equal(limiter.hit('k', 2, 60000).allowed, true);
});

test('API tokens have a prefix and hash', () => {
  const token = newApiToken();
  assert.match(token.raw, /^orb_/);
  assert.equal(token.prefix, token.raw.slice(0, 12));
  assert.equal(token.hash.length, 64);
});
