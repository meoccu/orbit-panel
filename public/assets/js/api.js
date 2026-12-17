let csrfToken = null;

export function setCsrf(token) { csrfToken = token || null; }
export function getCsrf() { return csrfToken; }

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function api(path, { method = 'GET', body, signal } = {}) {
  const headers = {};
  if (body !== undefined && body !== null) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && method !== 'HEAD' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  const idempotent = method === 'GET' || method === 'HEAD';
  let res;
  let lastErr;
  for (let attempt = 0; attempt < (idempotent ? 3 : 1); attempt++) {
    try {
      res = await fetch(`/api${path}`, {
        method,
        headers,
        credentials: 'same-origin',
        body: body !== undefined && body !== null ? JSON.stringify(body) : undefined,
        signal,
      });
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (err.name === 'AbortError') throw err;
      if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  if (!res) {
    throw new ApiError('无法连接面板服务，请检查网络或服务状态', 0, 'NETWORK');
  }
  if (res.status === 401) window.dispatchEvent(new CustomEvent('orbit:unauthorized'));
  if (res.status === 204) return null;
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  if (!res.ok) {
    const message = data?.error?.message || `请求失败（HTTP ${res.status}）`;
    throw new ApiError(message, res.status, data?.error?.code);
  }
  return data;
}

export async function download(path, filename) {
  const res = await fetch(`/api${path}`, { credentials: 'same-origin' });
  if (!res.ok) {
    let message = `下载失败（HTTP ${res.status}）`;
    try { const j = await res.json(); message = j?.error?.message || message; } catch { /* ignore */ }
    throw new ApiError(message, res.status);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function getJson(path, opts) { return api(path, opts); }
