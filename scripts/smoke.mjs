import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const BASE = (process.env.ORBIT_URL || 'http://127.0.0.1:8080').replace(/\/$/, '');
const USER = process.env.ORBIT_USER || '';
const PASS = process.env.ORBIT_PASS || '';
void ROOT;

const checks = [];
const ok = (name, cond, detail = '') => {
  checks.push({ name, ok: !!cond, detail });
  console.log(`${cond ? '✔' : '✘'} ${name}${detail ? '  ' + detail : ''}`);
};

async function main() {
  const health = await fetch(`${BASE}/api/health`).catch((e) => ({ ok: false, status: 0, error: e.message }));
  if (!health.ok) {
    console.error(`✘ 无法连接 ${BASE}: ${health.error || health.status}`);
    process.exit(1);
  }
  const healthJson = await health.json();
  ok('health', healthJson.ok === true, healthJson.version);

  const home = await fetch(`${BASE}/`);
  ok('static SPA', home.ok && (await home.text()).includes('Orbit Panel'));

  let cookie = '';
  let csrf = '';
  if (USER && PASS) {
    const login = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: USER, password: PASS }),
    });
    const setCookie = login.headers.getSetCookie?.() || [];
    for (const item of setCookie) if (item.startsWith('orbit_session=')) cookie = item.split(';')[0];
    const body = await login.json().catch(() => ({}));
    csrf = body.csrf || '';
    ok('login', login.ok && Boolean(csrf), login.ok ? '' : body?.error?.message || String(login.status));
    if (!login.ok) process.exit(1);
  }

  async function api(pathname) {
    const res = await fetch(`${BASE}/api${pathname}`, { headers: cookie ? { cookie } : {} });
    const data = await res.json().catch(() => null);
    return { res, data };
  }

  if (cookie) {
    for (const [name, pathname] of [
      ['meta', '/meta'], ['dashboard', '/dashboard'], ['inbounds', '/inbounds'],
      ['clients', '/clients'], ['subscriptions', '/subscriptions'],
      ['settings', '/settings'], ['core status', '/core/status'],
    ]) {
      const { res, data } = await api(pathname);
      ok(name, res.ok && data !== null, res.status === 200 ? '' : String(res.status));
    }
    const session = await api('/auth/session');
    ok('session', session.data?.authenticated === true);
  } else {
    console.log('ℹ 未提供 ORBIT_USER / ORBIT_PASS，跳过需要登录的接口检查');
  }

  const sub = await fetch(`${BASE}/sub/not-a-real-token`).catch(() => null);
  ok('subscription 404', sub ? sub.status === 404 : false);

  const failed = checks.filter((c) => !c.ok);
  console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
