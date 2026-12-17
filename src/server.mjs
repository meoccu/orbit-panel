import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { HttpError, badRequest, notFound, oneOf, str, unauthorized } from './validate.mjs';
import {
  SESSION_COOKIE,
  clearCookie,
  clientIp,
  createSession,
  decryptSecret,
  encryptSecret,
  generateTotpSecret,
  hashPassword,
  otpauthUrl,
  parseCookies,
  passwordStrongEnough,
  requestIsSecure,
  sessionCookie,
  verifyCsrf,
  verifyPassword,
  verifySession,
  verifyTotp,
} from './auth.mjs';
import { randomToken, safeJson, sha256 } from './util.mjs';
import { analyzeRelayTopology } from './domain/relay.mjs';
import { configHash } from './agent/protocol.mjs';
import { wantsHtmlPage } from './core/sub-page.mjs';

const BODY_LIMIT = 16 * 1024 * 1024;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.map': 'application/json; charset=utf-8',
};

export function createHttpServer(app) {
  const routes = buildRoutes(app);
  const server = http.createServer((req, res) => {
    handle(app, routes, req, res).catch((err) => {
      if (res.headersSent) {
        try { res.end(); } catch { /* ignore */ }
        return;
      }
      if (err instanceof HttpError) {
        if (err.status >= 500) app.logger.error(`请求失败: ${err.message}`);
        sendJson(res, err.status, { error: { code: err.code, message: err.message, details: err.details } });
        return;
      }
      app.logger.error(`未处理异常: ${err.stack || err.message}`);
      sendJson(res, 500, { error: { code: 'INTERNAL', message: '服务器内部错误' } });
    });
  });
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 70000;
  return server;
}

async function handle(app, routes, req, res) {
  const started = Date.now();
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;
  res.on('finish', () => {
    if (pathname.startsWith('/sub/')) return; // do not log subscription tokens
    app.logger.debug(`${req.method} ${pathname} ${res.statusCode} ${Date.now() - started}ms`);
  });
  applySecurityHeaders(app, req, res);

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { Allow: 'GET, POST, PATCH, PUT, DELETE, HEAD, OPTIONS' });
    return res.end();
  }

  if (pathname.startsWith('/api/')) {
    return handleApi(app, routes, req, res, url, pathname);
  }
  if (pathname === '/agent/install.sh' || pathname === '/agent/orbit-agent.mjs') {
    return serveAgentAsset(app, req, res, pathname);
  }
  if (pathname.startsWith('/agent/v1/')) {
    return handleAgentApi(app, req, res, url, pathname);
  }
  if (pathname.startsWith('/sub/')) {
    return handleSubscription(app, req, res, url, pathname);
  }
  return serveStatic(app, req, res, pathname);
}

function applySecurityHeaders(app, req, res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'geolocation=(), microphone=(), camera=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; object-src 'none'",
  );
  if (requestIsSecure(req)) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

// ---------------------------------------------------------------- api

function buildRoutes(app) {
  const R = [];
  const add = (method, path, handler, { auth = true, mutate = null } = {}) => {
    R.push({ method, path, handler, auth, mutate: mutate ?? (method !== 'GET' && method !== 'HEAD') });
  };

  // ----- public auth
  add('GET', '/api/health', () => ({ ok: true, name: 'orbit-panel', version: app.config.version, time: Date.now() }), { auth: false });
  add('GET', '/api/auth/session', (ctx) => sessionInfo(app, ctx), { auth: false });
  add('POST', '/api/auth/setup', (ctx) => setupPanel(app, ctx), { auth: false, mutate: false });
  add('POST', '/api/auth/login', (ctx) => login(app, ctx), { auth: false, mutate: false });
  add('POST', '/api/auth/logout', (ctx) => {
    ctx.res.setHeader('Set-Cookie', clearCookie());
    return { ok: true };
  }, { auth: false, mutate: false });
  add('POST', '/api/auth/password', (ctx) => changePassword(app, ctx));
  add('POST', '/api/auth/totp/setup', (ctx) => totpSetup(app, ctx));
  add('POST', '/api/auth/totp/enable', (ctx) => totpEnable(app, ctx));
  add('POST', '/api/auth/totp/disable', (ctx) => totpDisable(app, ctx));

  // ----- meta
  add('GET', '/api/meta', () => {
    const { protocolMeta } = app.helpers;
    return {
      ...protocolMeta(),
      runtime: 'node',
      version: app.config.version,
      panelTitle: app.settings.get().panel.title,
      networkIps: app.service.networkAddresses(),
      certificates: app.service.listCertificates(),
      nodes: app.agentGateway.listNodesWithHealth(),
    };
  });

  // ----- dashboard / system
  add('GET', '/api/dashboard', () => app.service.dashboard());
  add('GET', '/api/system/info', () => app.service.systemInfo());
  add('GET', '/api/audit', (ctx) => app.store.listAudit(Number(ctx.query.get('limit') || 100)));

  // ----- settings
  add('GET', '/api/settings', () => app.service.publicSettings());
  add('PATCH', '/api/settings', (ctx) => app.service.updateSettings(ctx.body || {}, actx(ctx)));

  // ----- inbounds
  add('GET', '/api/inbounds', () => app.service.listInbounds());
  add('POST', '/api/inbounds/:id/test', (ctx) => app.service.testInbound(Number(ctx.params.id)));
  add('POST', '/api/inbounds', (ctx) => app.service.createInbound(ctx.body || {}, actx(ctx)));
  add('GET', '/api/inbounds/:id', (ctx) => app.service.getInbound(ctx.params.id));
  add('PATCH', '/api/inbounds/:id', (ctx) => app.service.updateInbound(Number(ctx.params.id), ctx.body || {}, actx(ctx)));
  add('DELETE', '/api/inbounds/:id', (ctx) => app.service.deleteInbound(Number(ctx.params.id), actx(ctx)));
  add('POST', '/api/inbounds/:id/toggle', (ctx) => app.service.toggleInbound(Number(ctx.params.id), Boolean(ctx.body?.enabled), actx(ctx)));

  // ----- clients
  add('GET', '/api/clients', (ctx) => app.service.listClients(ctx.query.get('search') || ''));
  add('GET', '/api/client-groups', (ctx) => app.service.listClientGroups(baseUrl(app, ctx.req)));
  add('POST', '/api/client-groups/merge', (ctx) => app.service.mergeClientGroups(ctx.body?.tokens || [], ctx.body || {}, actx(ctx), baseUrl(app, ctx.req)));
  add('GET', '/api/client-groups/:token', (ctx) => app.service.getClientGroup(ctx.params.token, baseUrl(app, ctx.req)));
  add('PATCH', '/api/client-groups/:token', (ctx) => app.service.updateClientGroup(ctx.params.token, ctx.body || {}, actx(ctx), baseUrl(app, ctx.req)));
  add('DELETE', '/api/client-groups/:token', (ctx) => app.service.deleteClientGroup(ctx.params.token, actx(ctx)));
  add('POST', '/api/client-groups/:token/nodes', (ctx) => app.service.addClientGroupNodes(ctx.params.token, ctx.body || {}, actx(ctx), baseUrl(app, ctx.req)));
  add('DELETE', '/api/client-groups/:token/nodes/:clientId', (ctx) => app.service.removeClientGroupNode(ctx.params.token, Number(ctx.params.clientId), actx(ctx), baseUrl(app, ctx.req)));
  add('POST', '/api/client-groups/:token/rotate', (ctx) => app.service.rotateClientGroupSubscription(ctx.params.token, actx(ctx), baseUrl(app, ctx.req)));
  add('POST', '/api/client-groups/:token/reset', (ctx) => app.service.resetClientGroup(ctx.params.token, actx(ctx), baseUrl(app, ctx.req)));
  add('POST', '/api/clients/bulk', (ctx) => app.service.createClients(ctx.body || {}, actx(ctx)));
  add('POST', '/api/inbounds/:id/clients', (ctx) => app.service.createClient(Number(ctx.params.id), ctx.body || {}, actx(ctx)));
  add('GET', '/api/clients/:id', (ctx) => app.service.getClient(Number(ctx.params.id)));
  add('PATCH', '/api/clients/:id', (ctx) => app.service.updateClient(Number(ctx.params.id), ctx.body || {}, actx(ctx)));
  add('DELETE', '/api/clients/:id', (ctx) => app.service.deleteClient(Number(ctx.params.id), actx(ctx)));
  add('POST', '/api/clients/:id/toggle', (ctx) => app.service.toggleClient(Number(ctx.params.id), Boolean(ctx.body?.enabled), actx(ctx)));
  add('POST', '/api/clients/:id/reset', (ctx) => app.service.resetClient(Number(ctx.params.id), actx(ctx)));
  add('POST', '/api/clients/:id/rotate-credential', (ctx) => app.service.rotateCredential(Number(ctx.params.id), actx(ctx)));
  add('POST', '/api/clients/:id/rotate-subscription', (ctx) => app.service.rotateSubscription(Number(ctx.params.id), actx(ctx)));
  add('GET', '/api/clients/:id/subscription', (ctx) => app.service.clientSubscription(Number(ctx.params.id), baseUrl(app, ctx.req), publicHost(app, ctx.req)));
  add('GET', '/api/subscriptions', (ctx) => app.service.subscriptionGroups(baseUrl(app, ctx.req)));
  add('GET', '/api/subscription-groups', (ctx) => app.service.customSubscriptionGroups(baseUrl(app, ctx.req)));
  add('POST', '/api/subscription-groups', (ctx) => app.service.createSubscriptionGroup(ctx.body || {}, baseUrl(app, ctx.req), actx(ctx)));
  add('PATCH', '/api/subscription-groups/:id', (ctx) => app.service.updateSubscriptionGroup(Number(ctx.params.id), ctx.body || {}, baseUrl(app, ctx.req), actx(ctx)));
  add('DELETE', '/api/subscription-groups/:id', (ctx) => app.service.deleteSubscriptionGroup(Number(ctx.params.id), actx(ctx)));
  add('POST', '/api/subscription-groups/:id/rotate', (ctx) => app.service.rotateSubscriptionGroup(Number(ctx.params.id), baseUrl(app, ctx.req), actx(ctx)));

  // ----- core
  add('GET', '/api/core/status', () => coreInfo(app));
  add('POST', '/api/core/start', async () => ({ core: await app.service.startCore() }));
  add('POST', '/api/core/stop', async () => ({ core: await app.service.stopCore() }));
  add('POST', '/api/core/restart', async () => ({ core: await app.service.restartCore() }));
  add('GET', '/api/core/config', () => app.service.previewConfig());
  add('POST', '/api/core/check', async () => ({ check: (await app.service.previewConfig()).check }));
  add('GET', '/api/core/latest', () => app.service.checkLatestCore());
  add('POST', '/api/core/install', (ctx) => startCoreInstall(app, ctx.body || {}));
  add('GET', '/api/core/install/status', () => app.installJob);

  // ----- logs
  add('GET', '/api/logs', (ctx) => {
    const source = ctx.query.get('source') === 'panel' ? 'panel' : 'core';
    const lines = Math.min(1000, Math.max(10, Number(ctx.query.get('lines') || 300)));
    if (source === 'panel') return { source, lines: app.logger.recent(lines).map((l) => ({ text: l.msg, level: l.level })) };
    return { source, lines: app.logTail.recent(lines) };
  });
  add('GET', '/api/logs/stream', (ctx) => streamLogs(app, ctx), { mutate: false });
  add('DELETE', '/api/logs', (ctx) => {
    const source = ctx.query.get('source') === 'panel' ? 'panel' : 'core';
    if (source === 'core') app.logTail.clear();
    return { ok: true };
  });

  // ----- backup / restore
  add('GET', '/api/backup', async (ctx) => {
    const data = await app.service.backup();
    const body = JSON.stringify(data, null, 2);
    ctx.res.setHeader('Content-Type', 'application/json; charset=utf-8');
    ctx.res.setHeader('Content-Disposition', `attachment; filename="orbit-backup-${new Date().toISOString().slice(0, 10)}.json"`);
    ctx.res.setHeader('Cache-Control', 'no-store');
    ctx.res.end(body);
    return undefined;
  });
  add('POST', '/api/restore', (ctx) => app.service.restore(ctx.body, actx(ctx)));

  // ----- api tokens
  add('GET', '/api/tokens', () => app.store.listTokens());
  add('POST', '/api/tokens', (ctx) => {
    const name = str(ctx.body?.name, 'Token 名称', { min: 1, max: 40 });
    const { raw, hash, prefix } = app.helpers.newApiToken();
    app.store.createToken({ name, hash, prefix });
    app.store.audit({ actor: ctx.actor, action: 'token.create', detail: { name }, ip: ctx.ip });
    return { token: raw, name, prefix };
  });
  add('DELETE', '/api/tokens/:id', (ctx) => {
    app.store.deleteToken(Number(ctx.params.id));
    app.store.audit({ actor: ctx.actor, action: 'token.delete', detail: { id: Number(ctx.params.id) }, ip: ctx.ip });
    return { ok: true };
  });

  // ----- nodes & multi-hop diagnostics
  add('GET', '/api/nodes', () => app.agentGateway.listNodesWithHealth());
  add('POST', '/api/nodes', (ctx) => {
    const body = ctx.body || {};
    const name = str(body.name, '节点名称', { min: 1, max: 40 });
    const region = str(body.region || '', '地区', { required: false, max: 40 });
    const publicHost = str(body.publicHost || '', '直连公网地址', { required: false, max: 400 }) || null;
    const res = app.agentGateway.createDirectNode({ name, region, publicHost, labels: body.labels || {} });
    const origin = baseUrl(app, ctx.req);
    app.store.audit({ actor: ctx.actor, action: 'node.create', detail: { id: res.node.id, name, region }, ip: ctx.ip });
    return { ...res, installCommand: `curl -fsSL ${origin}/agent/install.sh | sudo bash -s -- --panel ${origin} --token ${res.agentToken}` };
  });
  add('POST', '/api/nodes/:id/rotate-token', (ctx) => {
    const id = Number(ctx.params.id);
    const res = app.agentGateway.rotateNodeToken(id);
    const origin = baseUrl(app, ctx.req);
    app.store.audit({ actor: ctx.actor, action: 'node.rotate_token', detail: { id }, ip: ctx.ip });
    return { ...res, installCommand: `curl -fsSL ${origin}/agent/install.sh | sudo bash -s -- --panel ${origin} --token ${res.agentToken}` };
  });
  add('POST', '/api/nodes/enrollments', (ctx) => {
    const body = ctx.body || {};
    const name = str(body.name, '节点名称', { min: 1, max: 40 });
    const region = str(body.region || '', '地区', { required: false, max: 40 });
    const publicHost = str(body.publicHost || '', '公网地址', { required: false, max: 200 }) || null;
    const ttlMinutes = body.ttlMinutes ? Number(body.ttlMinutes) : 30;
    const res = app.agentGateway.createEnrollment({ name, region, publicHost, labels: body.labels || {}, ttlMinutes });
    app.store.audit({ actor: ctx.actor, action: 'node.enrollment_create', detail: { name, region }, ip: ctx.ip });
    return res;
  });
  add('PATCH', '/api/nodes/:id', (ctx) => {
    const id = Number(ctx.params.id);
    const existing = app.store.getNode(id);
    if (!existing) throw notFound('节点不存在');
    const patch = {};
    if (ctx.body?.name !== undefined) patch.name = str(ctx.body.name, '节点名称', { min: 1, max: 40 });
    if (ctx.body?.region !== undefined) patch.region = str(ctx.body.region, '地区', { required: false, max: 40 });
    if (ctx.body?.publicHost !== undefined) patch.publicHost = str(ctx.body.publicHost, '公网地址', { required: false, max: 200 }) || null;
    if (ctx.body?.status !== undefined) patch.status = oneOf(ctx.body.status, '节点状态', ['online', 'offline', 'maintenance', 'draining']);
    const updated = app.store.updateNode(id, patch);
    app.store.audit({ actor: ctx.actor, action: 'node.update', detail: { id, fields: Object.keys(patch) }, ip: ctx.ip });
    return { node: updated };
  });
  add('DELETE', '/api/nodes/:id', (ctx) => {
    const id = Number(ctx.params.id);
    if (id === 1) throw badRequest('不能删除本机节点');
    const changes = app.store.deleteNode(id);
    if (!changes) throw notFound('节点不存在');
    app.store.audit({ actor: ctx.actor, action: 'node.delete', detail: { id }, ip: ctx.ip });
    return { ok: true };
  });
  add('GET', '/api/nodes/:id/commands', (ctx) => app.store.listNodeCommands(Number(ctx.params.id), Number(ctx.query.get('limit') || 30)));
  add('POST', '/api/nodes/:id/commands', (ctx) => {
    const id = Number(ctx.params.id);
    const cmd = app.agentGateway.dispatchCommand(id, ctx.body?.type, ctx.body?.payload || {});
    app.store.audit({ actor: ctx.actor, action: 'node.command', detail: { nodeId: id, type: cmd.type, commandId: cmd.commandId }, ip: ctx.ip });
    return { command: cmd };
  });
  add('POST', '/api/nodes/:id/push-config', (ctx) => {
    const id = Number(ctx.params.id);
    const inbounds = [...app.service.inboundMapWithClients().values()];
    const { config } = app.service.buildConfig(inbounds, Date.now(), { nodeId: id });
    return app.agentGateway.pushConfig(id, config, { force: Boolean(ctx.body?.force) });
  });
  add('GET', '/api/routing/analyze', (ctx) => {
    const routing = app.settings.get().routing || {};
    const nodeId = ctx.query.get('nodeId');
    const block = nodeId && routing.byNode?.[String(nodeId)] ? routing.byNode[String(nodeId)] : routing;
    return analyzeRelayTopology(block.outbounds || []);
  });

  // ----- certificates
  add('GET', '/api/certificates', () => app.service.listCertificates());
  add('POST', '/api/certificates', (ctx) => app.service.importCertificate(ctx.body || {}, actx(ctx)));
  add('DELETE', '/api/certificates/:id', (ctx) => app.service.deleteCertificate(Number(ctx.params.id), actx(ctx)));

  // ----- tools
  add('GET', '/api/tools/reality-keypair', () => app.service.generateReality());
  add('POST', '/api/tools/tls-keypair', (ctx) => app.service.generateTls(str(ctx.body?.host || 'localhost', '域名', { max: 200 })));
  add('GET', '/api/tools/ss-key', (ctx) => {
    const method = oneOf(ctx.query.get('method') || '2022-blake3-aes-128-gcm', '加密方式', app.helpers.ssMethods);
    return { method, key: app.service.ssKey(method) };
  });

  return R;
}

function actx(ctx) {
  return { actor: ctx.actor, ip: ctx.ip };
}

function publicAdmin(admin) {
  return {
    id: admin.id,
    username: admin.username,
    totpEnabled: Boolean(admin.totp_enabled),
    lastLoginAt: admin.last_login_at,
    createdAt: admin.created_at,
  };
}

function baseUrl(app, req) {
  const s = app.settings.get();
  if (s.panel.publicUrl) return s.panel.publicUrl.replace(/\/$/, '');
  const proto = requestIsSecure(req) ? 'https' : 'http';
  return `${proto}://${req.headers.host || 'localhost'}`;
}

/** Host clients should dial when no explicit node domain is configured. */
function publicHost(app, req) {
  const s = app.settings.get();
  if (s.sub.host) return s.sub.host;
  try {
    if (s.panel.publicUrl) return new URL(s.panel.publicUrl).hostname;
  } catch { /* ignore */ }
  const raw = String(req.headers.host || '').trim();
  if (!raw) return '127.0.0.1';
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    return end > 0 ? raw.slice(1, end) : raw;
  }
  return raw.replace(/:\d+$/, '') || '127.0.0.1';
}

function issueSession(app, req, res, admin) {
  const s = app.settings.get();
  const secrets = app.settings.secrets();
  const { token, payload } = createSession(admin, secrets.panelSecret, { days: s.panel.sessionDays });
  res.setHeader('Set-Cookie', sessionCookie(token, { maxAge: s.panel.sessionDays * 86400, secure: requestIsSecure(req) }));
  app.logger.info(`管理员 ${admin.username} 已登录`);
  return payload;
}

async function handleApi(app, routes, req, res, url, pathname) {
  let route = null;
  let params = {};
  for (const r of routes) {
    if (r.method !== req.method && !(req.method === 'HEAD' && r.method === 'GET')) continue;
    const m = matchPath(r.path, pathname);
    if (m) { route = r; params = m; break; }
  }
  if (!route) throw notFound('接口不存在');

  const ip = clientIp(req, app.config.trustProxy);
  const auth = resolveAuth(app, req, ip);
  const ctx = {
    app, req, res, url, params,
    query: url.searchParams,
    body: null,
    ip,
    actor: auth.actor,
    admin: auth.admin,
    token: auth.token,
    session: auth.session,
  };
  if (route.auth && !auth.actor) throw unauthorized();
  if (route.mutate && auth.session && !verifyCsrf(req, auth.session)) {
    throw new HttpError(403, 'CSRF_INVALID', '安全校验失败，请刷新页面后重试');
  }
  if (route.mutate && route.path !== '/api/auth/login' && route.path !== '/api/auth/setup') {
    // nothing extra; token and session are both accepted
  }

  if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) {
    const raw = await readBody(req);
    if (raw.length) {
      const type = String(req.headers['content-type'] || '');
      if (!type.includes('application/json')) throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求体必须是 JSON');
      ctx.body = safeJson(raw, undefined);
      if (ctx.body === undefined) throw badRequest('JSON 格式无效');
    } else {
      ctx.body = {};
    }
  }

  const result = await route.handler(ctx);
  if (res.writableEnded || res.headersSent) return;
  if (result === undefined) { res.writeHead(204); return res.end(); }
  sendJson(res, 200, result);
}

function resolveAuth(app, req, ip) {
  const secrets = app.settings.secrets();
  const cookies = parseCookies(req.headers.cookie || '');
  const payload = verifySession(cookies[SESSION_COOKIE], secrets.panelSecret);
  if (payload) {
    const admin = app.store.getAdmin(payload.aid);
    if (admin && admin.session_version === payload.ver) {
      return { session: payload, admin, actor: admin.username, token: null };
    }
  }
  const header = String(req.headers.authorization || '');
  // Strict privilege isolation: node Agent/Enrollment tokens can NEVER authenticate to /api/* Admin routes.
  if (header.startsWith('Bearer orb_agent_') || header.startsWith('Bearer orb_enroll_')) {
    return { session: null, admin: null, actor: null, token: null };
  }
  if (header.startsWith('Bearer orb_')) {
    const raw = header.slice(7).trim();
    const row = app.store.findTokenByHash(sha256(raw));
    if (row) {
      app.store.touchToken(row.id);
      return { session: null, admin: null, actor: `token:${row.name}`, token: row };
    }
  }
  return { session: null, admin: null, actor: null, token: null };
}

function sessionInfo(app, ctx) {
  const setupRequired = app.store.countAdmins() === 0;
  const s = app.settings.get();
  const panel = { title: s.panel.title, version: app.config.version };
  if (setupRequired) return { authenticated: false, setupRequired: true, panel };
  if (!ctx.session || !ctx.admin) return { authenticated: false, setupRequired: false, panel };
  return {
    authenticated: true,
    setupRequired: false,
    admin: publicAdmin(ctx.admin),
    csrf: ctx.session.csrf,
    panel,
  };
}

async function setupPanel(app, ctx) {
  const ip = ctx.ip;
  const limit = app.limiter.hit(`setup:${ip}`, 8, 60 * 60 * 1000);
  if (!limit.allowed) throw new HttpError(429, 'RATE_LIMITED', '初始化尝试过于频繁，请稍后再试');
  if (app.store.countAdmins() > 0) throw new HttpError(409, 'ALREADY_SETUP', '面板已完成初始化');
  const body = ctx.body || {};
  const username = str(body.username, '用户名', { min: 3, max: 32, pattern: /^[A-Za-z0-9_.-]+$/ });
  const password = str(body.password, '密码', { min: 8, max: 128 });
  if (!passwordStrongEnough(password)) throw badRequest('密码至少 8 位，建议包含字母与数字');
  const admin = app.service.setup({ username, password, title: body.title }, { actor: username, ip });
  const payload = issueSession(app, ctx.req, ctx.res, admin);
  return { authenticated: true, admin: publicAdmin(admin), csrf: payload.csrf, panel: { title: app.settings.get().panel.title, version: app.config.version } };
}

async function login(app, ctx) {
  const body = ctx.body || {};
  const username = str(body.username, '用户名', { min: 1, max: 64 });
  const password = str(body.password, '密码', { min: 1, max: 256 });
  if (app.store.countAdmins() === 0) throw new HttpError(409, 'SETUP_REQUIRED', '请先完成面板初始化');
  const ip = ctx.ip;
  const limit = app.settings.get().security.loginRateLimit;
  const keyed = app.limiter.hit(`login:${ip}:${username.toLowerCase()}`, limit, 10 * 60 * 1000);
  const byIp = app.limiter.hit(`login-ip:${ip}`, limit * 4, 10 * 60 * 1000);
  if (!keyed.allowed || !byIp.allowed) {
    throw new HttpError(429, 'RATE_LIMITED', `登录尝试过于频繁，请 ${keyed.retryAfter || byIp.retryAfter} 秒后再试`);
  }
  const admin = app.store.getAdminByName(username);
  if (!admin || !verifyPassword(password, admin.password_hash)) {
    app.store.audit({ actor: username, action: 'admin.login_failed', detail: '密码错误或用户不存在', ip });
    await new Promise((r) => setTimeout(r, 180));
    throw new HttpError(401, 'INVALID_CREDENTIALS', '用户名或密码错误');
  }
  if (admin.totp_enabled) {
    const secret = decryptSecret(admin.totp_secret, app.settings.secrets().panelSecret);
    const code = String(body.totp || '').trim();
    if (!code) throw new HttpError(401, 'TOTP_REQUIRED', '请输入两步验证码');
    if (!verifyTotp(secret, code)) {
      app.store.audit({ actor: username, action: 'admin.login_failed', detail: '两步验证码错误', ip });
      throw new HttpError(401, 'TOTP_INVALID', '两步验证码错误');
    }
  }
  app.limiter.reset(`login:${ip}:${username.toLowerCase()}`);
  app.store.touchAdminLogin(admin.id);
  app.store.audit({ actor: admin.username, action: 'admin.login', ip });
  const payload = issueSession(app, ctx.req, ctx.res, admin);
  return { authenticated: true, admin: publicAdmin(app.store.getAdmin(admin.id)), csrf: payload.csrf };
}

async function changePassword(app, ctx) {
  const body = ctx.body || {};
  const current = str(body.currentPassword, '当前密码', { min: 1, max: 256 });
  const next = str(body.newPassword, '新密码', { min: 8, max: 128 });
  const admin = app.store.getAdmin(ctx.admin.id);
  if (!verifyPassword(current, admin.password_hash)) throw new HttpError(400, 'INVALID_PASSWORD', '当前密码不正确');
  const version = (admin.session_version || 1) + 1;
  app.store.updateAdmin(admin.id, { password_hash: hashPassword(next), session_version: version });
  app.store.audit({ actor: admin.username, action: 'admin.password_change', ip: ctx.ip });
  const updated = app.store.getAdmin(admin.id);
  const payload = issueSession(app, ctx.req, ctx.res, updated);
  return { ok: true, csrf: payload.csrf };
}

async function totpSetup(app, ctx) {
  const admin = app.store.getAdmin(ctx.admin.id);
  const secret = generateTotpSecret();
  app.store.updateAdmin(admin.id, { totp_secret: encryptSecret(secret, app.settings.secrets().panelSecret), totp_enabled: 0 });
  return { secret, otpauth: otpauthUrl({ secret, account: admin.username, issuer: app.settings.get().panel.title }), enabled: false };
}

async function totpEnable(app, ctx) {
  const admin = app.store.getAdmin(ctx.admin.id);
  const secret = decryptSecret(admin.totp_secret, app.settings.secrets().panelSecret);
  if (!secret) throw badRequest('请先生成两步验证密钥');
  if (!verifyTotp(secret, String(ctx.body?.code || ''))) throw new HttpError(400, 'TOTP_INVALID', '验证码不正确，请检查时间同步');
  app.store.updateAdmin(admin.id, { totp_enabled: 1 });
  app.store.audit({ actor: admin.username, action: 'admin.totp_enable', ip: ctx.ip });
  return { enabled: true };
}

async function totpDisable(app, ctx) {
  const admin = app.store.getAdmin(ctx.admin.id);
  const password = str(ctx.body?.password, '密码', { min: 1, max: 256 });
  if (!verifyPassword(password, admin.password_hash)) throw new HttpError(400, 'INVALID_PASSWORD', '密码不正确');
  const secret = decryptSecret(admin.totp_secret, app.settings.secrets().panelSecret);
  if (secret && !verifyTotp(secret, String(ctx.body?.code || ''))) throw new HttpError(400, 'TOTP_INVALID', '验证码不正确');
  app.store.updateAdmin(admin.id, { totp_enabled: 0, totp_secret: null });
  app.store.audit({ actor: admin.username, action: 'admin.totp_disable', ip: ctx.ip });
  return { enabled: false };
}

function coreInfo(app) {
  return {
    core: app.core.status(),
    install: app.installJob,
    skipped: app.service.coreMeta?.skipped || [],
  };
}

function startCoreInstall(app, body) {
  if (app.installJob?.running) throw new HttpError(409, 'INSTALL_RUNNING', '内核正在安装中，请稍候');
  const version = body.version ? str(body.version, '版本', { max: 32, pattern: /^[0-9]+\.[0-9]+\.[0-9]+$/ }) : null;
  app.installJob = { running: true, progress: 0, received: 0, total: 0, version, error: null, startedAt: Date.now(), finishedAt: null };
  const job = app.installJob;
  app.service.installCore({
    version,
    onProgress: ({ received, total }) => {
      job.received = received;
      job.total = total;
      job.progress = total ? Math.min(99, Math.round((received / total) * 100)) : 0;
    },
  }).then((result) => {
    job.running = false;
    job.progress = 100;
    job.version = result.version;
    job.finishedAt = Date.now();
    app.logger.info(`内核安装完成: ${result.version}`);
  }).catch((err) => {
    job.running = false;
    job.error = err.message;
    job.finishedAt = Date.now();
    app.logger.error(`内核安装失败: ${err.message}`);
  });
  return { started: true };
}

function streamLogs(app, ctx) {
  const res = ctx.res;
  const source = ctx.query.get('source') === 'panel' ? 'panel' : 'core';
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.write(`event: init\ndata: ${JSON.stringify({ lines: source === 'core' ? app.logTail.recent(200) : app.logger.recent(200) })}\n\n`);
  const onLine = (entry) => {
    try { res.write(`event: line\ndata: ${JSON.stringify(entry)}\n\n`); } catch { /* ignore */ }
  };
  const emitter = source === 'core' ? app.logTail : app.logger;
  emitter.on(source === 'core' ? 'line' : 'log', onLine);
  const onReset = () => {
    try { res.write('event: reset\ndata: {}\n\n'); } catch { /* ignore */ }
  };
  if (source === 'core') app.logTail.on('reset', onReset);
  const heartbeat = setInterval(() => {
    try { res.write(': ping\n\n'); } catch { /* ignore */ }
  }, 15000);
  heartbeat.unref?.();
  const cleanup = () => {
    clearInterval(heartbeat);
    emitter.off(source === 'core' ? 'line' : 'log', onLine);
    if (source === 'core') app.logTail.off('reset', onReset);
  };
  ctx.req.on('close', cleanup);
  ctx.req.on('error', cleanup);
  res.on('close', cleanup);
  return undefined;
}

// ---------------------------------------------------------------- agent assets

async function serveAgentAsset(app, req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  const fileMap = {
    '/agent/install.sh': { file: path.join(app.config.root, 'scripts', 'install-agent.sh'), type: 'text/x-shellscript; charset=utf-8' },
    '/agent/orbit-agent.mjs': { file: path.join(app.config.root, 'agent', 'bin', 'orbit-agent.mjs'), type: 'text/javascript; charset=utf-8' },
  };
  const target = fileMap[pathname];
  if (!target) throw notFound('文件不存在');
  let data;
  try { data = await fs.promises.readFile(target.file); } catch { throw notFound('文件不存在'); }
  res.writeHead(200, {
    'Content-Type': target.type,
    'Cache-Control': 'no-cache',
    'Content-Length': data.length,
  });
  if (req.method === 'HEAD') return res.end();
  return res.end(data);
}

// ---------------------------------------------------------------- agent v1 API

async function handleAgentApi(app, req, res, url, pathname) {
  let body = {};
  if (['POST', 'PUT', 'PATCH'].includes(req.method)) {
    const raw = await readBody(req);
    if (raw.length) {
      body = safeJson(raw, undefined);
      if (body === undefined) throw badRequest('JSON 格式无效');
    }
  }
  if (req.method === 'POST' && pathname === '/agent/v1/enroll') {
    const out = app.agentGateway.enroll(body);
    return sendJson(res, 200, out);
  }
  const node = app.agentGateway.authenticateAgent(req.headers.authorization);
  if (req.method === 'POST' && pathname === '/agent/v1/heartbeat') {
    return sendJson(res, 200, app.agentGateway.handleHeartbeat(node, body));
  }
  if (req.method === 'GET' && pathname === '/agent/v1/sync') {
    const waitMs = Math.max(0, Math.min(30_000, Number(url.searchParams.get('wait') ?? 15_000)));
    const out = await app.agentGateway.syncCommands(node, { waitMs });
    return sendJson(res, 200, out);
  }
  if (req.method === 'GET' && pathname === '/agent/v1/config') {
    const inbounds = [...app.service.inboundMapWithClients().values()];
    const { config } = app.service.buildConfig(inbounds, Date.now(), { nodeId: node.id });
    const hash = configHash(config);
    return sendJson(res, 200, { nodeId: node.id, revision: node.desiredRevision || 1, hash, config });
  }
  if (req.method === 'POST' && pathname === '/agent/v1/stats') {
    return sendJson(res, 200, app.agentGateway.handleStats(node, body));
  }
  const cmdMatch = matchPath('/agent/v1/commands/:commandId/result', pathname);
  if (req.method === 'POST' && cmdMatch) {
    return sendJson(res, 200, app.agentGateway.handleCommandResult(node, cmdMatch.commandId, body));
  }
  throw notFound('Agent 接口不存在');
}

// ---------------------------------------------------------------- subscription

async function handleSubscription(app, req, res, url, pathname) {
  const ip = clientIp(req, app.config.trustProxy);
  const limit = app.limiter.hit(`sub:${ip}`, 300, 60 * 1000);
  if (!limit.allowed) {
    res.writeHead(429, { 'Content-Type': 'text/plain; charset=utf-8', 'Retry-After': String(limit.retryAfter) });
    return res.end('Too many requests');
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  const parts = pathname.split('/').filter(Boolean); // ['sub', token, format?]
  if (parts.length < 2) throw notFound('订阅不存在');
  const token = decodeURIComponent(parts[1]);
  const pathFormat = parts[2] || '';
  const queryFormat = url.searchParams.get('format') || url.searchParams.get('target') || '';
  const view = url.searchParams.get('view') || '';
  const ipv6Param = url.searchParams.get('ipv6');
  const infoParam = url.searchParams.get('info');
  const includeIpv6 = ipv6Param === null ? undefined : !['0', 'false', 'no'].includes(ipv6Param.toLowerCase());
  const includeInfoNodes = infoParam === null ? undefined : !['0', 'false', 'no'].includes(infoParam.toLowerCase());
  const userAgent = String(req.headers['user-agent'] || '');

  // Browser access to /sub/:token renders a self-contained subscription detail page.
  if (wantsHtmlPage({ accept: String(req.headers.accept || ''), userAgent, pathFormat, queryFormat, view })) {
    const page = app.service.subscriptionPage(token, baseUrl(app, req), publicHost(app, req), { includeIpv6 });
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'");
    res.writeHead(200, {
      'Content-Type': page.type,
      'Cache-Control': 'no-store',
      Vary: 'Accept, User-Agent',
      ...page.headers,
    });
    if (req.method === 'HEAD') return res.end();
    return res.end(page.body);
  }

  const payload = app.service.subscriptionPayload(token, pathFormat, publicHost(app, req), {
    userAgent,
    queryFormat,
    includeIpv6,
    includeInfoNodes,
  });
  const headers = {
    'Content-Type': payload.type,
    'Cache-Control': 'no-store',
    'Content-Disposition': `inline; filename="${payload.filename}"`,
    Vary: 'User-Agent',
    ...payload.headers,
  };
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  return res.end(payload.body);
}

// ---------------------------------------------------------------- static

const gzipCache = new Map();

async function serveStatic(app, req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    return res.end();
  }
  let rel = pathname;
  try { rel = decodeURIComponent(pathname); } catch { /* ignore */ }
  if (rel === '/' || rel === '') rel = '/index.html';
  const full = path.resolve(app.config.publicDir, '.' + rel);
  const root = path.resolve(app.config.publicDir) + path.sep;
  if (!(full + path.sep).startsWith(root) && full !== path.resolve(app.config.publicDir)) {
    throw notFound('文件不存在');
  }
  let stat;
  try { stat = await fs.promises.stat(full); } catch { throw notFound('文件不存在'); }
  if (!stat.isFile()) throw notFound('文件不存在');

  const ext = path.extname(full).toLowerCase();
  const type = MIME[ext] || 'application/octet-stream';
  const etag = `W/"${stat.size.toString(16)}-${stat.mtimeMs.toString(16)}"`;
  const headers = {
    'Content-Type': type,
    // Code assets revalidate on every load so panel updates never serve stale JS.
    'Cache-Control': rel === '/index.html' || /\.(js|mjs|css)$/.test(rel) ? 'no-cache' : 'public, max-age=3600',
    ETag: etag,
    'Last-Modified': new Date(stat.mtimeMs).toUTCString(),
  };
  if (req.headers['if-none-match'] === etag) {
    res.writeHead(304, headers);
    return res.end();
  }
  let data = await fs.promises.readFile(full);
  const gzip = String(req.headers['accept-encoding'] || '').includes('gzip') && data.length > 1024 && /text|javascript|json|svg/.test(type);
  if (gzip) {
    const key = `${full}:${stat.mtimeMs}:${stat.size}`;
    let compressed = gzipCache.get(key);
    if (!compressed) {
      compressed = zlib.gzipSync(data, { level: 6 });
      gzipCache.set(key, compressed);
      if (gzipCache.size > 60) gzipCache.delete(gzipCache.keys().next().value);
    }
    data = compressed;
    headers['Content-Encoding'] = 'gzip';
    headers.Vary = 'Accept-Encoding';
  }
  headers['Content-Length'] = data.length;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  return res.end(data);
}

// ---------------------------------------------------------------- helpers

function matchPath(pattern, pathname) {
  const a = pattern.split('/').filter(Boolean);
  const b = pathname.split('/').filter(Boolean);
  if (a.length !== b.length) return null;
  const params = {};
  for (let i = 0; i < a.length; i++) {
    if (a[i].startsWith(':')) {
      params[a[i].slice(1)] = decodeURIComponent(b[i]);
    } else if (a[i] !== b[i]) {
      return null;
    }
  }
  return params;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

export { sendJson };
