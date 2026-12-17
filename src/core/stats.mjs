import http2 from 'node:http2';
import { EventEmitter } from 'node:events';
import { now, dayKey } from '../util.mjs';
import { isExpired, isOverQuota } from '../domain/account.mjs';

const TICK_MS = 1000;
const FLUSH_MS = 5000;
const ENFORCE_MS = 30000;
const ONLINE_TTL = 120000;

// ---------------------------------------------------------------- gRPC / protobuf

function readVarint(buf, pos) {
  let result = 0;
  let shift = 1;
  for (let i = 0; i < 10; i++) {
    if (pos >= buf.length) throw new Error('varint out of range');
    const b = buf[pos++];
    result += (b & 0x7f) * shift;
    if (!(b & 0x80)) return [result, pos];
    shift *= 128;
  }
  throw new Error('varint too long');
}

function parseFields(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const [key, p1] = readVarint(buf, pos);
    pos = p1;
    const field = Math.floor(key / 8);
    const wire = key & 7;
    if (wire === 0) {
      const [value, p2] = readVarint(buf, pos);
      pos = p2;
      fields.push({ field, wire, value });
    } else if (wire === 2) {
      const [len, p2] = readVarint(buf, pos);
      pos = p2;
      if (pos + len > buf.length) throw new Error('length out of range');
      fields.push({ field, wire, data: buf.subarray(pos, pos + len) });
      pos += len;
    } else if (wire === 5) {
      pos += 4;
    } else if (wire === 1) {
      pos += 8;
    } else {
      break;
    }
  }
  return fields;
}

function writeVarint(value) {
  const bytes = [];
  let v = Math.max(0, Math.floor(Number(value) || 0));
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

/** QueryStatsRequest { string pattern = 1; bool reset = 2; repeated string patterns = 3; bool regexp = 4; } */
export function encodeQuery(patterns, reset) {
  const parts = [];
  for (const p of patterns) {
    const b = Buffer.from(p, 'utf8');
    parts.push(Buffer.from([0x1a]), writeVarint(b.length), b);
  }
  if (reset) parts.push(Buffer.from([0x10, 0x01]));
  return Buffer.concat(parts);
}

function grpcFrame(message) {
  const head = Buffer.alloc(5);
  head.writeUInt32BE(message.length, 1);
  return Buffer.concat([head, message]);
}

export function parseStatsResponse(buf) {
  let body = buf;
  if (body.length >= 5 && body[0] === 0) body = body.subarray(5);
  const out = new Map();
  for (const f of parseFields(body)) {
    if (f.field !== 1 || f.wire !== 2) continue;
    let name = '';
    let value = 0;
    for (const sf of parseFields(f.data)) {
      if (sf.field === 1 && sf.wire === 2) name = sf.data.toString('utf8');
      else if (sf.field === 2 && sf.wire === 0) value = sf.value;
    }
    if (name) out.set(name, value);
  }
  return out;
}

/**
 * Reusable HTTP/2 client pool for local V2Ray gRPC stats queries.
 * Avoids creating & tearing down a fresh TCP+H2 connection every second (U7).
 */
class GrpcSessionPool {
  constructor() {
    this.port = null;
    this.session = null;
  }

  get(port) {
    if (this.session && !this.session.destroyed && !this.session.closed && this.port === port) {
      return this.session;
    }
    this.close();
    this.port = port;
    const s = http2.connect(`http://127.0.0.1:${port}`);
    s.on('error', () => { if (this.session === s) this.close(); });
    s.on('close', () => { if (this.session === s) this.session = null; });
    s.on('goaway', () => { if (this.session === s) this.close(); });
    this.session = s;
    return s;
  }

  close() {
    if (this.session) {
      try { this.session.close(); } catch { /* ignore */ }
      this.session = null;
    }
    this.port = null;
  }
}

async function queryStats(port, patterns, { timeoutMs = 3000, pool = null } = {}) {
  const ownSession = !pool;
  const session = pool ? pool.get(port) : http2.connect(`http://127.0.0.1:${port}`);
  let timer;
  try {
    return await new Promise((resolve, reject) => {
      let settled = false;
      const done = (err, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (err) {
          if (pool) pool.close();
          reject(err);
        } else {
          resolve(value);
        }
      };
      timer = setTimeout(() => {
        try { req.close(http2.constants.NGHTTP2_CANCEL); } catch { /* ignore */ }
        done(new Error('grpc timeout'));
      }, timeoutMs);
      const req = session.request({
        ':method': 'POST',
        ':path': '/v2ray.core.app.stats.command.StatsService/QueryStats',
        'content-type': 'application/grpc',
        te: 'trailers',
        'grpc-timeout': '3S',
      });
      const chunks = [];
      let grpcStatus = '0';
      let grpcMessage = '';
      req.on('trailers', (t) => {
        grpcStatus = String(t['grpc-status'] ?? '0');
        grpcMessage = String(t['grpc-message'] ?? '');
      });
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        if (grpcStatus !== '0') return done(new Error(`grpc ${grpcStatus} ${decodeURIComponent(grpcMessage)}`));
        try { done(null, parseStatsResponse(Buffer.concat(chunks))); } catch (err) { done(err); }
      });
      req.on('error', done);
      req.end(grpcFrame(encodeQuery(patterns, true)));
    });
  } finally {
    clearTimeout(timer);
    if (ownSession) {
      try { session.close(); } catch { /* ignore */ }
    }
  }
}

// ---------------------------------------------------------------- service

/**
 * Statistics come from two sources:
 *  - V2Ray API (gRPC) when the installed core is built `with_v2ray_api`:
 *    exact per-user traffic counters (reset on read).
 *  - Clash API for live connections, source IPs and fallback rates.
 * Official sing-box builds omit the V2Ray API, so the panel degrades to
 * connection-level statistics and the UI explains that quota accounting is off.
 */
export class StatsService extends EventEmitter {
  constructor({ store, settings, logger, core = null }) {
    super();
    this.store = store;
    this.settings = settings;
    this.logger = logger;
    this.core = core;
    this.timer = null;
    this.lastFlush = 0;
    this.lastEnforce = 0;
    this.lastMonthly = 0;
    this.lastClientRefresh = 0;
    this.lastSeenWrite = 0;
    this.busy = false;
    this.pending = new Map();
    this.rates = { up: 0, down: 0 };
    this.rateHistory = [];
    this.online = new Map();
    this.connections = [];
    this.clashOk = false;
    this.statsOk = false;
    this.connDeltas = new Map();
    this.clientByEmail = new Map();
    this.clientById = new Map();
    this.lastError = null;
    this.lastClashError = '';
    this.lastStatsError = '';
    this.reloader = null;
    this.updatedAt = null;
    this.grpcPool = new GrpcSessionPool();
    this.lastUiAccess = 0;
    this.lastClashPoll = 0;
  }

  markUiActive() { this.lastUiAccess = now(); }

  setReloader(fn) { this.reloader = fn; }

  start() {
    if (this.timer) return;
    this.refreshClients();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.timer.unref?.();
    this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.grpcPool.close();
    this.flush(true);
  }

  refreshClients() {
    const rows = this.store.all('SELECT id, name, email, inbound_id, enabled, used_up, used_down, quota_bytes, expires_at FROM clients');
    this.clientByEmail = new Map();
    this.clientById = new Map();
    for (const r of rows) {
      const c = {
        id: r.id,
        name: r.name,
        email: r.email,
        inboundId: r.inbound_id,
        enabled: !!r.enabled,
        usedUp: r.used_up,
        usedDown: r.used_down,
        quotaBytes: r.quota_bytes,
        expiresAt: r.expires_at,
      };
      this.clientByEmail.set(r.email, c);
      this.clientById.set(r.id, c);
    }
    this.lastClientRefresh = now();
  }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      if (now() - this.lastClientRefresh > 15000) this.refreshClients();
      // Adaptive Clash polling: 1s while UI is active (last 30s), 5s when idle (U7).
      const clashInterval = now() - this.lastUiAccess < 30_000 ? 1000 : 5000;
      if (now() - this.lastClashPoll >= clashInterval) {
        this.lastClashPoll = now();
        await this.pollClash();
      }
      await this.pollStats();
      this.pruneOnline();
      if (now() - this.lastFlush >= FLUSH_MS) this.flush();
      if (now() - this.lastEnforce >= ENFORCE_MS) await this.enforce();
      if (now() - this.lastMonthly >= 3600000) this.monthlyReset();
      this.updatedAt = now();
      this.emit('tick', this.getSnapshot());
    } catch (err) {
      this.lastError = err.message;
    } finally {
      this.busy = false;
    }
  }

  async clashFetch(pathname) {
    const { core } = this.settings.get();
    const secrets = this.settings.secrets();
    const res = await fetch(`http://127.0.0.1:${core.clashPort}${pathname}`, {
      headers: { Authorization: `Bearer ${secrets.clashSecret}` },
      signal: AbortSignal.timeout(2500),
    });
    if (!res.ok) throw new Error(`clash api HTTP ${res.status}`);
    return res.json();
  }

  touchOnline(email, patch) {
    const client = this.clientByEmail.get(email);
    const entry = this.online.get(email) || {
      email,
      clientId: client?.id || null,
      name: client?.name || email,
      inboundId: client?.inboundId || null,
      ip: '',
      connections: 0,
      download: 0,
      upload: 0,
      lastSeen: now(),
    };
    if (patch) Object.assign(entry, patch);
    entry.lastSeen = now();
    entry.clientId = entry.clientId || client?.id || null;
    this.online.set(email, entry);
    return entry;
  }

  async pollClash() {
    try {
      const data = await this.clashFetch('/connections');
      this.clashOk = true;
      this.lastClashError = '';
      const list = Array.isArray(data.connections) ? data.connections : [];
      const seen = new Set();
      let deltaUp = 0;
      let deltaDown = 0;
      const dt = TICK_MS / 1000;
      for (const conn of list) {
        const meta = conn.metadata || {};
        const up = Number(conn.upload) || 0;
        const down = Number(conn.download) || 0;
        const prev = this.connDeltas.get(conn.id);
        if (prev) {
          deltaUp += Math.max(0, up - prev.up);
          deltaDown += Math.max(0, down - prev.down);
        }
        this.connDeltas.set(conn.id, { up, down });
        seen.add(conn.id);
        if (meta.user) {
          this.touchOnline(meta.user, { ip: meta.sourceIP || '', connections: 0 });
        }
      }
      for (const id of this.connDeltas.keys()) if (!seen.has(id)) this.connDeltas.delete(id);
      this.connections = list;
      if (!this.statsOk) {
        this.rates = { up: deltaUp / dt, down: deltaDown / dt };
        this.pushRate();
      }
    } catch (err) {
      if (this.clashOk) this.logger.warn(`Clash API 不可用: ${err.message}`);
      this.clashOk = false;
      this.lastClashError = err.message;
      this.connections = [];
      this.connDeltas.clear();
    }
  }

  async pollStats() {
    const { core } = this.settings.get();
    if (!core.v2rayPort) return;
    if (this.core && !this.core.supportsV2rayApi()) {
      this.statsOk = false;
      return;
    }
    try {
      const stats = await queryStats(core.v2rayPort, ['user>>>'], { pool: this.grpcPool });
      this.statsOk = true;
      this.lastStatsError = '';
      const dt = TICK_MS / 1000;
      let up = 0;
      let down = 0;
      for (const [name, value] of stats) {
        if (!value) continue;
        const m = name.match(/^user>>>(.+?)>>>traffic>>>(uplink|downlink)$/);
        if (!m) continue;
        const email = m[1];
        const client = this.clientByEmail.get(email);
        if (!client) continue;
        const entry = this.pending.get(client.id) || { up: 0, down: 0 };
        const online = this.touchOnline(email, { lastTrafficAt: now() });
        if (m[2] === 'uplink') { entry.up += value; up += value; online.upload = (online.upload || 0) + value; }
        else { entry.down += value; down += value; online.download = (online.download || 0) + value; }
        this.pending.set(client.id, entry);
      }
      this.rates = { up: up / dt, down: down / dt };
      this.pushRate();
    } catch (err) {
      const wasOk = this.statsOk;
      this.statsOk = false;
      this.lastStatsError = err.message;
      if (wasOk) this.logger.warn(`流量统计接口不可用: ${err.message}`);
    }
  }

  pruneOnline() {
    const cutoff = now() - ONLINE_TTL;
    for (const [email, entry] of this.online) {
      if (entry.lastSeen < cutoff) this.online.delete(email);
    }
    // Connection counts / per-user totals from the live connection list.
    const byUser = new Map();
    for (const conn of this.connections) {
      const user = conn.metadata?.user;
      if (!user) continue;
      const e = byUser.get(user) || { connections: 0, upload: 0, download: 0 };
      e.connections++;
      e.upload += Number(conn.upload) || 0;
      e.download += Number(conn.download) || 0;
      byUser.set(user, e);
    }
    for (const [email, e] of byUser) {
      const entry = this.touchOnline(email);
      entry.connections = e.connections;
      if (!this.statsOk) {
        entry.upload = e.upload;
        entry.download = e.download;
      }
    }
    for (const [email, entry] of this.online) {
      if (!byUser.has(email)) entry.connections = 0;
    }
  }

  pushRate() {
    this.rateHistory.push({ t: now(), up: Math.round(this.rates.up), down: Math.round(this.rates.down) });
    if (this.rateHistory.length > 90) this.rateHistory.splice(0, this.rateHistory.length - 90);
  }

  flush(force = false) {
    if (!this.pending.size) { this.lastFlush = now(); return; }
    if (!force && now() - this.lastFlush < FLUSH_MS) return;
    const day = dayKey();
    const ts = now();
    try {
      this.store.tx(() => {
        for (const [clientId, delta] of this.pending) {
          this.store.addTraffic(clientId, Math.round(delta.up), Math.round(delta.down), day);
          const c = this.clientById.get(clientId);
          if (c) { c.usedUp += Math.round(delta.up); c.usedDown += Math.round(delta.down); }
        }
        const ids = [...this.pending.keys()];
        if (ids.length) this.store.touchSeen(ids, ts);
      });
      this.pending.clear();
      this.lastFlush = now();
    } catch (err) {
      this.logger.error(`写入流量失败: ${err.message}`);
    }
  }

  async enforce() {
    this.lastEnforce = now();
    const s = this.settings.get();
    if (s.traffic.quotaAction !== 'disable' && s.traffic.expireAction !== 'disable') return;
    // Flush pending counters before evaluating quota so enforcement never lags behind.
    if (this.pending.size) this.flush(true);
    const accounts = this.store.listAccounts().filter((a) => a.enabled);
    const disabled = [];
    const ts = now();
    for (const acc of accounts) {
      const expired = s.traffic.expireAction === 'disable' && isExpired(acc, ts);
      const overQuota = s.traffic.quotaAction === 'disable' && isOverQuota(acc);
      if (!expired && !overQuota) continue;
      // Expiry takes precedence over quota so monthly traffic reset will never
      // re-enable an expired account.
      const reason = expired ? 'expired' : 'quota';
      this.store.updateAccount(acc.token, { enabled: false, auto_disabled: true, disabled_reason: reason });
      this.store.audit({ actor: 'system', action: 'account.auto_disable', detail: { token: acc.token, name: acc.name, reason } });
      disabled.push({ name: acc.name, reason: reason === 'expired' ? '已过期' : '流量超额' });
    }
    if (disabled.length) {
      this.refreshClients();
      this.logger.warn(`自动停用 ${disabled.length} 个账户: ${disabled.map((d) => d.name).slice(0, 5).join(', ')}${disabled.length > 5 ? '…' : ''}`);
      try { await this.reloader?.('账户到期/超额'); } catch (err) { this.logger.error(`应用自动停用失败: ${err.message}`); }
    }
  }

  monthlyReset() {
    this.lastMonthly = now();
    const s = this.settings.get();
    if (!s.traffic.resetDay) return;
    const d = new Date();
    const monthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    const last = this.store.getMeta('lastTrafficReset');
    if (!last) {
      this.store.setMeta('lastTrafficReset', monthKey);
      return;
    }
    if (last === monthKey) return;
    if (d.getDate() < s.traffic.resetDay) return;
    this.store.resetAllTraffic(s.traffic.resetDay);
    this.store.setMeta('lastTrafficReset', monthKey);
    this.store.audit({ actor: 'system', action: 'traffic.monthly_reset', detail: { month: monthKey } });
    this.logger.info(`每月流量重置完成 (${monthKey})，已恢复因超额停用的客户端`);
    this.reloader?.('每月流量重置').catch(() => {});
  }

  getSnapshot() {
    const connections = (this.connections || [])
      .map((c) => {
        const m = c.metadata || {};
        const info = m.user ? this.clientByEmail.get(m.user) : null;
        return {
          id: c.id,
          user: m.user || '',
          name: info?.name || m.user || '未知',
          clientId: info?.id || null,
          host: m.host || m.sniffHost || m.destinationIP || '',
          destinationIP: m.destinationIP || '',
          destinationPort: m.destinationPort || 0,
          network: m.network || '',
          inbound: m.inboundTag || m.inbound || '',
          sourceIP: m.sourceIP || '',
          upload: Number(c.upload) || 0,
          download: Number(c.download) || 0,
          start: c.start || '',
        };
      })
      .sort((a, b) => (b.upload + b.download) - (a.upload + a.download))
      .slice(0, 40);
    return {
      updatedAt: this.updatedAt,
      available: { clash: this.clashOk, stats: this.statsOk },
      rate: { up: Math.round(this.rates.up), down: Math.round(this.rates.down) },
      rateHistory: this.rateHistory.slice(-60),
      online: [...this.online.values()]
        .filter((e) => e.lastSeen > now() - ONLINE_TTL)
        .sort((a, b) => (b.lastSeen - a.lastSeen) || ((b.download + b.upload) - (a.download + a.upload))),
      onlineCount: this.online.size,
      connections,
      lastError: this.lastError || this.lastClashError || this.lastStatsError || null,
    };
  }
}
