import crypto from 'node:crypto';
import { base64url, fromBase64url, hmac, timingEqual, uuid } from './util.mjs';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

// ---------------------------------------------------------------- passwords

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(password, stored) {
  try {
    const [scheme, N, r, p, saltB64, hashB64] = String(stored).split('$');
    if (scheme !== 'scrypt') return false;
    const salt = Buffer.from(saltB64, 'base64');
    const expected = Buffer.from(hashB64, 'base64');
    const actual = crypto.scryptSync(String(password), salt, expected.length, { N: Number(N), r: Number(r), p: Number(p) });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function passwordStrongEnough(password) {
  return typeof password === 'string' && password.length >= 8 && password.length <= 128;
}

// ---------------------------------------------------------------- sessions

export const SESSION_COOKIE = 'orbit_session';

export function createSession(admin, secret, { days = 7, csrf = null } = {}) {
  const payload = {
    aid: admin.id,
    ver: admin.session_version || 1,
    csrf: csrf || crypto.randomBytes(16).toString('base64url'),
    iat: Date.now(),
    exp: Date.now() + days * 86400000,
  };
  const body = base64url(JSON.stringify(payload));
  const sig = base64url(hmac(secret, body));
  return { token: `${body}.${sig}`, payload };
}

export function verifySession(token, secret) {
  if (typeof token !== 'string' || !token.includes('.')) return null;
  const idx = token.lastIndexOf('.');
  const body = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  try {
    const expected = base64url(hmac(secret, body));
    if (!timingEqual(sig, expected)) return null;
    const payload = JSON.parse(fromBase64url(body).toString('utf8'));
    if (!payload || typeof payload !== 'object') return null;
    if (!payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    let v = part.slice(i + 1).trim();
    if (v.startsWith('"') && v.endsWith('"')) v = v.slice(1, -1);
    try { out[k] = decodeURIComponent(v); } catch { out[k] = v; }
  }
  return out;
}

export function sessionCookie(token, { maxAge = 7 * 86400, secure = false } = {}) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAge))}`,
  ];
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function clearCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
}

export function requestIsSecure(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (proto) return proto === 'https';
  return Boolean(req.socket && req.socket.encrypted);
}

// ---------------------------------------------------------------- csrf

export function verifyCsrf(req, payload) {
  const token = req.headers['x-csrf-token'];
  if (!token || !payload || !payload.csrf) return false;
  return timingEqual(String(token), String(payload.csrf));
}

// ---------------------------------------------------------------- TOTP

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('invalid base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret() {
  return base32Encode(crypto.randomBytes(20));
}

export function totpCode(secret, counter) {
  const key = base32Decode(secret);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac('sha1', key).update(buf).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const bin = ((digest[offset] & 0x7f) << 24) | (digest[offset + 1] << 16) | (digest[offset + 2] << 8) | digest[offset + 3];
  return String(bin % 1000000).padStart(6, '0');
}

export function verifyTotp(secret, code, window = 1) {
  if (!secret || !/^\d{6}$/.test(String(code || '').trim())) return false;
  const counter = Math.floor(Date.now() / 30000);
  const input = String(code).trim();
  for (let i = -window; i <= window; i++) {
    if (timingEqual(totpCode(secret, counter + i), input)) return true;
  }
  return false;
}

export function otpauthUrl({ secret, account, issuer = 'Orbit Panel' }) {
  const label = encodeURIComponent(`${issuer}:${account}`);
  const params = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: '6', period: '30' });
  return `otpauth://totp/${label}?${params.toString()}`;
}

// ---------------------------------------------------------------- at-rest encryption

function deriveKey(secret) {
  return crypto.createHash('sha256').update(`orbit-totp:${secret}`).digest();
}

export function encryptSecret(plain, panelSecret) {
  if (!plain) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(panelSecret), iv);
  const ct = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;
}

export function decryptSecret(blob, panelSecret) {
  if (!blob) return null;
  try {
    const [v, iv, tag, ct] = String(blob).split(':');
    if (v !== 'v1') return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(panelSecret), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(ct, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- rate limiting

export class RateLimiter {
  constructor() {
    this.buckets = new Map();
    this.timer = setInterval(() => this.prune(), 60000);
    this.timer.unref?.();
  }

  hit(key, limit, windowMs) {
    const t = Date.now();
    let list = this.buckets.get(key);
    if (!list) { list = []; this.buckets.set(key, list); }
    while (list.length && t - list[0] > windowMs) list.shift();
    if (list.length >= limit) {
      return { allowed: false, retryAfter: Math.max(1, Math.ceil((windowMs - (t - list[0])) / 1000)) };
    }
    list.push(t);
    return { allowed: true, remaining: limit - list.length };
  }

  reset(key) { this.buckets.delete(key); }

  prune() {
    const t = Date.now();
    for (const [k, list] of this.buckets) {
      if (!list.length || t - list[list.length - 1] > 3600000) this.buckets.delete(k);
    }
  }
}

// ---------------------------------------------------------------- API tokens

export function newApiToken() {
  const raw = `orb_${crypto.randomBytes(24).toString('base64url')}`;
  return { raw, hash: crypto.createHash('sha256').update(raw).digest('hex'), prefix: raw.slice(0, 12) };
}

export function clientIp(req, trustProxy) {
  if (trustProxy) {
    const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (fwd) return fwd;
  }
  return (req.socket && req.socket.remoteAddress) || 'unknown';
}

export { uuid };
