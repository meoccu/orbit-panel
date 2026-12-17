import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const now = () => Date.now();

export function uuid() {
  return crypto.randomUUID();
}

export function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function randomKey(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64');
}

export function sha256(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function base64url(buf) {
  return Buffer.from(buf).toString('base64url');
}

export function fromBase64url(str) {
  return Buffer.from(str, 'base64url');
}

export function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

export function timingEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function safeJson(text, fallback = null) {
  try { return JSON.parse(text); } catch { return fallback; }
}

export function atomicWrite(file, data, mode = 0o600) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, data, { mode });
  try { fs.chmodSync(tmp, mode); } catch { /* windows */ }
  fs.renameSync(tmp, file);
}

export function atomicWriteJson(file, value, mode = 0o600) {
  atomicWrite(file, JSON.stringify(value, null, 2) + '\n', mode);
}

export function readJsonFile(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

export function dayKey(ts = Date.now()) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function daysAgoKey(days, from = Date.now()) {
  return dayKey(from - days * 86400000);
}

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function formatBytes(n) {
  n = Number(n) || 0;
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB', 'PB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(2)} ${units[i]}`;
}

export function parseSize(input) {
  if (input === null || input === undefined || input === '') return 0;
  if (typeof input === 'number') return Math.max(0, Math.floor(input));
  const m = String(input).trim().match(/^([\d.]+)\s*(b|kb|mb|gb|tb|k|m|g|t)?$/i);
  if (!m) return NaN;
  const mult = { b: 1, k: 1024, kb: 1024, m: 1024 ** 2, mb: 1024 ** 2, g: 1024 ** 3, gb: 1024 ** 3, t: 1024 ** 4, tb: 1024 ** 4 };
  return Math.floor(Number(m[1]) * (mult[(m[2] || 'b').toLowerCase()] || 1));
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
