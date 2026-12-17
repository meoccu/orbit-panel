import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.mjs';
import { createApp, listen } from '../src/app.mjs';

test('HTTP API end-to-end (without a proxy core)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-api-'));
  const config = loadConfig({
    ...process.env,
    ORBIT_HOME: dir,
    ORBIT_CORE_BIN: path.join(dir, 'not-installed', process.platform === 'win32' ? 'sing-box.exe' : 'sing-box'),
  });
  const app = await createApp({ config, autoStart: false, echo: false });
  const { server, url } = await listen(app, { host: '127.0.0.1', port: 0 });
  let cookie = '';
  let csrf = '';

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  async function call(pathname, { method = 'GET', body, headers = {}, withCsrf = true, raw = false } = {}) {
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    if (body !== undefined) h['content-type'] = 'application/json';
    if (method !== 'GET' && withCsrf && csrf) h['x-csrf-token'] = csrf;
    const res = await fetch(url + pathname, { method, headers: h, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      if (c.startsWith('orbit_session=')) cookie = c.split(';')[0];
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (raw) return { status: res.status, text, headers: res.headers };
    return { status: res.status, data, headers: res.headers };
  }

  let r = await call('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);

  r = await call('/api/auth/session');
  assert.equal(r.data.setupRequired, true);

  r = await call('/api/inbounds');
  assert.equal(r.status, 401);

  r = await call('/api/auth/setup', { method: 'POST', body: { username: 'admin', password: 'OrbitTest123', title: 'Test Panel' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  csrf = r.data.csrf;
  assert.ok(csrf);
  assert.equal(r.data.authenticated, true);

  r = await call('/api/auth/session');
  assert.equal(r.data.authenticated, true);
  assert.equal(r.data.admin.username, 'admin');

  r = await call('/api/meta');
  assert.equal(r.status, 200);
  assert.ok(r.data.protocols.vless);
  assert.ok(r.data.presets.length >= 8);

  // CSRF protection
  r = await call('/api/inbounds', { method: 'POST', withCsrf: false, body: { protocol: 'vless', remark: 'csrf', port: 28081, tls: { mode: 'none' }, transport: { type: 'tcp' }, options: {} } });
  assert.equal(r.status, 403);
  assert.equal(r.data.error.code, 'CSRF_INVALID');

  // Create an inbound
  r = await call('/api/inbounds', {
    method: 'POST',
    body: { protocol: 'vless', remark: 'API 测试', port: 28080, tls: { mode: 'none' }, transport: { type: 'ws', path: '/ws' }, options: { flow: '' } },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const inbound = r.data.inbound;
  assert.equal(inbound.port, 28080);

  // Port conflicts are rejected
  r = await call('/api/inbounds', {
    method: 'POST',
    body: { protocol: 'vmess', remark: 'conflict', port: 28080, tls: { mode: 'none' }, transport: { type: 'tcp' }, options: {} },
  });
  assert.equal(r.status, 409);

  // Create a client
  r = await call(`/api/inbounds/${inbound.id}/clients`, { method: 'POST', body: { name: 'Alice', quotaBytes: 1024 ** 3, expiresInDays: 30 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const client = r.data.client;
  assert.equal(client.name, 'Alice');
  assert.ok(client.uuid);
  assert.ok(client.subToken);

  r = await call('/api/inbounds');
  assert.equal(r.data.length, 1);
  assert.equal(r.data[0].clients.length, 1);
  assert.equal(r.data[0].clients[0].enabled, true);

  r = await call('/api/dashboard');
  assert.equal(r.status, 200);
  assert.equal(r.data.totals.clients, 1);
  assert.equal(r.data.series.length, 30);

  // Subscription output
  const sub = await call(`/sub/${client.subToken}`, { raw: true });
  assert.equal(sub.status, 200);
  const decoded = Buffer.from(sub.text, 'base64').toString('utf8');
  assert.match(decoded, /^vless:\/\//);
  assert.ok(sub.headers.get('subscription-userinfo').includes('total=1073741824'));
  assert.equal((await call(`/sub/${client.subToken}/clash`, { raw: true })).status, 200);
  assert.equal((await call(`/sub/${client.subToken}/singbox`, { raw: true })).status, 200);

  // Client update, reset, share metadata
  r = await call(`/api/clients/${client.id}`, { method: 'PATCH', body: { name: 'Alice 2', quotaBytes: 2 * 1024 ** 3 } });
  assert.equal(r.data.client.name, 'Alice 2');
  r = await call(`/api/clients/${client.id}/reset`, { method: 'POST' });
  assert.equal(r.status, 200);
  r = await call(`/api/clients/${client.id}/subscription`);
  assert.equal(r.status, 200);
  assert.ok(r.data.urls.clash.endsWith('/clash'));

  // Settings
  r = await call('/api/settings', { method: 'PATCH', body: { panel: { title: 'Renamed' }, sub: { host: 'node.example.com' } } });
  assert.equal(r.status, 200);
  assert.equal(r.data.settings.panel.title, 'Renamed');
  assert.equal(r.data.settings.core.clashPort, 9090);

  // Tokens can authenticate without CSRF
  r = await call('/api/tokens', { method: 'POST', body: { name: 'ci' } });
  assert.equal(r.status, 200);
  const token = r.data.token;
  r = await call('/api/inbounds', { headers: { authorization: `Bearer ${token}` }, withCsrf: false });
  assert.equal(r.status, 200);

  // Core preview + config are served even without a binary
  r = await call('/api/core/config');
  assert.equal(r.status, 200);
  assert.equal(r.data.config.inbounds.length, 1);
  assert.equal(r.data.check.ok, false);
  r = await call('/api/core/status');
  assert.equal(r.status, 200);
  assert.equal(r.data.core.binaryExists, false);

  // Backup includes admins and API tokens
  r = await call('/api/backup');
  assert.equal(r.status, 200);
  const backup = r.data;
  assert.equal(backup.admins.length, 1);
  assert.ok(backup.apiTokens.length >= 1);
  assert.equal(backup.inbounds.length, 1);

  // Advanced inbound parameters pass through to the generated config
  r = await call(`/api/inbounds/${inbound.id}`, { method: 'PATCH', body: { advanced: { tcp_fast_open: true, udp_timeout: '5m' } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.inbound.advanced.tcp_fast_open, true);
  r = await call('/api/core/config');
  assert.equal(r.data.config.inbounds[0].tcp_fast_open, true);
  assert.equal(r.data.config.inbounds[0].udp_timeout, '5m');

  // Bulk client creation across multiple inbounds shares one subscription token
  r = await call('/api/inbounds', { method: 'POST', body: { protocol: 'vless', remark: 'Bulk node', port: 24443, tls: { mode: 'none' }, transport: { type: 'tcp' }, options: {} } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const second = r.data.inbound;
  r = await call('/api/clients/bulk', { method: 'POST', body: { inboundIds: [inbound.id, second.id], name: 'Bulk', expiresInDays: 7 } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.clients.length, 2);
  assert.equal(r.data.clients[0].subToken, r.data.clients[1].subToken);
  assert.notEqual(r.data.clients[0].email, r.data.clients[1].email);
  const bulkIds = r.data.clients.map((c) => c.id);

  // Custom subscription groups combine arbitrary clients and can be edited
  r = await call('/api/subscription-groups', { method: 'POST', body: { name: 'Team', clientIds: bulkIds } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const group = r.data.group;
  assert.equal(group.clients.length, 2);
  r = await call(`/sub/${group.token}?info=0`, { raw: true });
  const groupSub = Buffer.from(r.text, 'base64').toString('utf8');
  assert.equal((groupSub.match(/vless:\/\//g) || []).length, 2);
  // With default info nodes enabled, includes traffic + expiry info nodes as well
  r = await call(`/sub/${group.token}`, { raw: true });
  const groupSubWithInfo = Buffer.from(r.text, 'base64').toString('utf8');
  assert.match(decodeURIComponent(groupSubWithInfo), /剩余流量|已用流量/);
  assert.match(decodeURIComponent(groupSubWithInfo), /到期时间/);
  // UA auto-detection: Clash UA returns YAML, sing-box UA returns JSON
  r = await call(`/sub/${group.token}`, { raw: true, headers: { 'user-agent': 'ClashVerge/2.0 (mihomo)' } });
  assert.match(r.headers.get('content-type'), /text\/yaml/);
  assert.match(r.text, /ipv6: true/);
  r = await call(`/sub/${group.token}`, { raw: true, headers: { 'user-agent': 'SFA/1.12.0 (sing-box)' } });
  assert.match(r.headers.get('content-type'), /application\/json/);
  assert.equal(JSON.parse(r.text).route.final, 'Orbit');
  r = await call(`/api/subscription-groups/${group.id}`, { method: 'PATCH', body: { name: 'Team 2', clientIds: [bulkIds[0]] } });
  assert.equal(r.status, 200);
  assert.equal(r.data.group.clients.length, 1);
  r = await call('/api/backup');
  assert.equal(r.data.subscriptionGroups.length, 1);
  assert.equal(r.data.subscriptionGroups[0].members.length, 1);
  r = await call('/api/meta');
  assert.ok(Array.isArray(r.data.networkIps));
  await call(`/api/subscription-groups/${group.id}`, { method: 'DELETE' });
  assert.equal((await call(`/sub/${group.token}`, { raw: true })).status, 404);

  for (const id of bulkIds) await call(`/api/clients/${id}`, { method: 'DELETE' });
  await call(`/api/inbounds/${second.id}`, { method: 'DELETE' });

  // DNS settings are rendered into the core config
  r = await call('/api/settings', { method: 'PATCH', body: { dns: { enabled: true, servers: ['1.1.1.1'], hijack: true, strategy: 'prefer_ipv4' } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await call('/api/core/config');
  assert.equal(r.data.config.dns.servers[0].server, '1.1.1.1');
  assert.equal(r.data.config.route.default_domain_resolver.server, 'orbit-dns-1');
  assert.equal(r.data.config.route.rules[0].action, 'hijack-dns');
  await call('/api/settings', { method: 'PATCH', body: { dns: { enabled: false, servers: ['1.1.1.1'], hijack: true, strategy: 'prefer_ipv4' } } });

  // Routing and outbounds are stored in settings and rendered into the config
  r = await call('/api/settings', { method: 'PATCH', body: { routing: {
    final: 'upstream',
    outbounds: [{ type: 'socks', tag: 'upstream', server: '127.0.0.1', server_port: 1080, version: '5' }],
    rules: [{ domain_suffix: ['.example.com'], action: 'route', outbound: 'upstream' }, { ip_cidr: ['203.0.113.0/24'], action: 'reject' }],
    direct: { inet4: '127.0.0.1', inet6: '' },
  } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await call('/api/core/config');
  assert.deepEqual(r.data.config.outbounds.map((o) => o.tag), ['direct', 'block', 'upstream']);
  assert.equal(r.data.config.outbounds[0].inet4_bind_address, '127.0.0.1');
  assert.equal(r.data.config.route.final, 'upstream');
  assert.equal(r.data.config.route.rules.length, 2);
  await call('/api/settings', { method: 'PATCH', body: { routing: { final: 'direct', outbounds: [], rules: [], direct: { inet4: '', inet6: '' } } } });

  // Custom root fragments (DNS/route) are merged; reserved roots are rejected
  r = await call('/api/settings', { method: 'PATCH', body: { core: { extraConfig: { inbounds: [{ type: 'direct' }] } } } });
  assert.equal(r.status, 400);
  r = await call('/api/settings', { method: 'PATCH', body: { core: { extraConfig: { dns: { servers: [{ type: 'tls', tag: 'dns-google', server: '8.8.8.8' }] } } } } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await call('/api/core/config');
  assert.equal(r.data.config.dns.servers[0].server, '8.8.8.8');
  assert.equal(r.data.config.inbounds.length, 1);
  await call('/api/settings', { method: 'PATCH', body: { core: { extraConfig: null } } });

  // Client credentials and subscription tokens can be edited
  const newUuid = '22222222-2222-4222-8222-222222222222';
  r = await call(`/api/clients/${client.id}`, { method: 'PATCH', body: { uuid: newUuid } });
  assert.equal(r.status, 200);
  assert.equal(r.data.client.uuid, newUuid);
  const subLink = await call(`/sub/${client.subToken}`, { raw: true });
  const subText = Buffer.from(subLink.text, 'base64').toString('utf8');
  assert.match(subText, new RegExp(newUuid));

  // Multi-node direct agent endpoints & isolation
  r = await call('/api/nodes', { method: 'POST', body: { name: 'hk-01', region: 'HK', publicHost: '203.0.113.10, 2001:db8::10' } });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const remoteNode = r.data.node;
  const agentToken = r.data.agentToken;
  assert.ok(agentToken.startsWith('orb_agent_'));
  assert.match(r.data.installCommand, /\/agent\/install\.sh/);

  // Agent token MUST be rejected by /api/* admin endpoints
  const rejected = await fetch(`${url}/api/inbounds`, { headers: { authorization: `Bearer ${agentToken}` } });
  assert.equal(rejected.status, 401);

  // Agent install script & daemon served directly from repo without public/agent duplicates
  const installSh = await fetch(`${url}/agent/install.sh`);
  assert.equal(installSh.status, 200);
  assert.match(await installSh.text(), /orbit-agent/);
  const agentJs = await fetch(`${url}/agent/orbit-agent.mjs`);
  assert.equal(agentJs.status, 200);

  // Creating an inbound on remoteNode with the SAME port as local inbound succeeds (per-node port scope)
  r = await call('/api/inbounds', {
    method: 'POST',
    body: { nodeId: remoteNode.id, protocol: 'vless', remark: 'HK Remote', port: 28080, tls: { mode: 'none' }, transport: { type: 'tcp' }, options: {}, autoClient: true },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.inbound.nodeId, remoteNode.id);
  assert.equal(r.data.inbound.nodeName, 'hk-01');

  // Remote agent pulls its own config with valid sha256 hash
  const agentCfgRes = await fetch(`${url}/agent/v1/config`, { headers: { authorization: `Bearer ${agentToken}` } });
  assert.equal(agentCfgRes.status, 200);
  const agentCfg = await agentCfgRes.json();
  assert.equal(agentCfg.nodeId, remoteNode.id);
  assert.match(agentCfg.hash, /^[0-9a-f]{64}$/);
  assert.equal(agentCfg.config.inbounds.length, 1);

  // Routing analyze returns cycles & warnings shape expected by WebUI
  r = await call('/api/routing/analyze');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.ok(Array.isArray(r.data.cycles));
  assert.ok(Array.isArray(r.data.warnings));

  // Browser Accept: text/html on /sub/:token renders HTML detail page
  const htmlSub = await fetch(`${url}/sub/${r.data ? client.subToken : ''}`, {
    headers: { accept: 'text/html,application/xhtml+xml', 'user-agent': 'Mozilla/5.0 Chrome/130.0' },
  });
  assert.equal(htmlSub.status, 200);
  assert.match(htmlSub.headers.get('content-type'), /text\/html/);

  // Clean up remote node & its inbound before delete/restore assertion
  await call(`/api/nodes/${remoteNode.id}`, { method: 'DELETE' });
  const allIbs = (await call('/api/inbounds')).data;
  for (const ib of allIbs) {
    if (ib.id !== inbound.id) await call(`/api/inbounds/${ib.id}`, { method: 'DELETE' });
  }

  // Delete the client and inbound
  r = await call(`/api/clients/${client.id}`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  r = await call(`/api/inbounds/${inbound.id}`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  r = await call('/api/inbounds');
  assert.equal(r.data.length, 0);

  // Restore brings everything back, including the admin session
  r = await call('/api/restore', { method: 'POST', body: backup });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await call('/api/inbounds');
  assert.equal(r.data.length, 1);
  assert.equal(r.data[0].clients.length, 1);
  r = await call('/api/auth/session');
  assert.equal(r.data.authenticated, true);
  assert.equal(r.data.admin.username, 'admin');

  // Static SPA
  const home = await fetch(url + '/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Orbit Panel/);
  const css = await fetch(url + '/assets/app.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);

  // Logout
  r = await call('/api/auth/logout', { method: 'POST' });
  assert.equal(r.status, 200);
  cookie = '';
  r = await call('/api/auth/session');
  assert.equal(r.data.authenticated, false);
});
