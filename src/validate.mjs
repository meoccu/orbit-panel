export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (msg, code = 'BAD_REQUEST', details) => new HttpError(400, code, msg, details);
export const unauthorized = (msg = '未登录或会话已过期') => new HttpError(401, 'UNAUTHORIZED', msg);
export const forbidden = (msg = '没有权限') => new HttpError(403, 'FORBIDDEN', msg);
export const notFound = (msg = '资源不存在') => new HttpError(404, 'NOT_FOUND', msg);
export const conflict = (msg, code = 'CONFLICT') => new HttpError(409, code, msg);
export const tooMany = (msg = '请求过于频繁，请稍后重试') => new HttpError(429, 'RATE_LIMITED', msg);

export function assert(cond, err) {
  if (!cond) throw err;
}

export function rec(v, name) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw badRequest(`${name} 必须是对象`);
  return v;
}

export function str(v, name, { min = 0, max = 256, required = true, pattern, trim = true } = {}) {
  if (v === undefined || v === null) {
    if (required) throw badRequest(`${name} 不能为空`);
    return '';
  }
  if (typeof v !== 'string') throw badRequest(`${name} 必须是字符串`);
  const s = trim ? v.trim() : v;
  if (s.length < min) throw badRequest(`${name} 长度不能少于 ${min}`);
  if (s.length > max) throw badRequest(`${name} 长度不能超过 ${max}`);
  if (pattern && !pattern.test(s)) throw badRequest(`${name} 格式不正确`);
  return s;
}

export function int(v, name, { min = -Infinity, max = Infinity, required = true, fallback } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw badRequest(`${name} 不能为空`);
    return fallback;
  }
  const n = Number(v);
  if (!Number.isFinite(n) || !Number.isInteger(n)) throw badRequest(`${name} 必须是整数`);
  if (n < min || n > max) throw badRequest(`${name} 必须在 ${min} 到 ${max} 之间`);
  return n;
}

export function bool(v, fallback = false) {
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'boolean') return v;
  if (v === 1 || v === '1' || v === 'true') return true;
  if (v === 0 || v === '0' || v === 'false') return false;
  return Boolean(v);
}

export function oneOf(v, name, allowed) {
  if (!allowed.includes(v)) throw badRequest(`${name} 只能是 ${allowed.join(' / ')}`);
  return v;
}

export const isPort = (n) => Number.isInteger(n) && n >= 1 && n <= 65535;
export const isHostname = (s) => /^(?=.{1,253}$)([a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(s);
export const isUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(s);
export const isBase64Key = (s, bytes) => {
  try {
    const b = Buffer.from(s, 'base64');
    return b.length === bytes && b.toString('base64') === s;
  } catch { return false; }
};
export const isEmailLike = (s) => /^[a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]{1,190}$/.test(s);
export const isTag = (s) => /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(s);
