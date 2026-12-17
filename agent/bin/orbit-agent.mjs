#!/usr/bin/env node
/**
 * Orbit Panel Node Agent v2.0.0 — 100% Self-Contained Standalone VPS Daemon.
 *
 * Security & Architecture Guarantees:
 *  - ZERO WebUI code, ZERO admin credentials, ZERO database access.
 *  - Authenticates ONLY to `/agent/v1/*` with a single-node scoped Bearer token (`orb_agent_*`).
 *  - Whitelisted commands ONLY (`apply_config`, `restart_core`, `reload_core`, `collect_diagnostics`, `diagnostics`).
 *    No arbitrary shell execution exists anywhere in this daemon.
 *  - User VPN traffic connects DIRECTLY to this VPS's public IPv4 / IPv6 and NEVER
 *    traverses the control plane.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http2 from 'node:http2';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const AGENT_VERSION = '2.0.0';
const MAX_SPOOL_ITEMS = 720;

// ---------------------------------------------------------------- CLI args
const argv = process.argv.slice(2);
function flag(name, fallback = '') {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
  const pref = `--${name}=`;
  const hit = argv.find((a) => a.startsWith(pref));
  return hit ? hit.slice(pref.length) : fallback;
}

function readJsonSafe(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

const configFile = flag('config', process.env.ORBIT_AGENT_CONFIG || '');
const fileCfg = configFile ? (readJsonSafe(configFile, {}) || {}) : {};

const panelUrl = String(flag('panel', process.env.ORBIT_PANEL_URL || fileCfg.panelUrl || '')).replace(/\/$/, '');
const agentToken = String(flag('token', process.env.ORBIT_AGENT_TOKEN || fileCfg.agentToken || '')).trim();
const homeDir = path.resolve(flag('home', process.env.ORBIT_AGENT_HOME || fileCfg.homeDir || '/var/lib/orbit-agent'));
const coreBin = flag('core-bin', process.env.ORBIT_CORE_BIN || fileCfg.coreBin || path.join(homeDir, 'bin', 'sing-box'));
const coreMemLimit = String(flag('gomemlimit', process.env.GOMEMLIMIT || fileCfg.gomemlimit || '56MiB'));
const coreGoGc = String(flag('gogc', process.env.GOGC || fileCfg.gogc || '20'));

if (!panelUrl || !agentToken || !agentToken.startsWith('orb_agent_')) {
  console.error('Usage: orbit-agent --panel https://<control-plane> --token orb_agent_xxx [--home /var/lib/orbit-agent] [--core-bin /var/lib/orbit-agent/bin/sing-box]');
  process.exit(1);
}

const coreDir = path.join(homeDir, 'core');
const certDir = path.join(homeDir, 'certs');
const coreConfigPath = path.join(coreDir, 'config.json');
const coreBackupPath = path.join(coreDir, 'config.last-good.json');
const coreCheckPath = path.join(coreDir, 'config.check.json');

fs.mkdirSync(coreDir, { recursive: true });
fs.mkdirSync(certDir, { recursive: true });

function log(level, msg) {
  console.log(`${new Date().toISOString()} [${level.toUpperCase()}] [orbit-agent] ${msg}`);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of Object.keys(value).sort()) out[k] = canonicalize(value[k]);
    return out;
  }
  return value;
}

function computeConfigHash(config) {
  return crypto.createHash('sha256').update(JSON.stringify(canonicalize(config))).digest('hex');
}

function writeAtomic(filePath, content) {
  const tmp = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.renameSync(tmp, filePath);
}

// ---------------------------------------------------------------- IPv4 / IPv6 detection
function isPublicIpv4(ip) {
  if (net.isIP(ip) !== 4) return false;
  const p = ip.split('.').map(Number);
  if (p[0] === 10 || p[0] === 127 || p[0] === 0) return false;
  if (p[0] === 169 && p[1] === 254) return false;
  if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return false;
  if (p[0] === 192 && p[1] === 168) return false;
  if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return false;
  return true;
}

function isPublicIpv6(ip) {
  const clean = String(ip || '').split('%')[0].toLowerCase();
  if (net.isIP(clean) !== 6) return false;
  if (clean === '::1' || clean === '::') return false;
  if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('ff')) return false;
  return true;
}

function localInterfaceIps() {
  let v4 = '';
  let v6 = '';
  const ifaces = os.networkInterfaces();
  for (const list of Object.values(ifaces)) {
    for (const item of list || []) {
      if (item.internal) continue;
      if (!v4 && item.family === 'IPv4' && isPublicIpv4(item.address)) v4 = item.address;
      if (!v6 && item.family === 'IPv6' && isPublicIpv6(item.address)) v6 = item.address.split('%')[0];
    }
  }
  return { v4, v6 };
}

async function probePublicIp(url, expectedFamily) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3500) });
    if (!res.ok) return '';
    const ip = (await res.text()).trim();
    if (expectedFamily === 4 && isPublicIpv4(ip)) return ip;
    if (expectedFamily === 6 && isPublicIpv6(ip)) return ip;
  } catch { /* ignore when stack unavailable */ }
  return '';
}

let detectedIpv4 = '';
let detectedIpv6 = '';
let lastIpProbeAt = 0;

async function refreshPublicIps(force = false) {
  const ts = Date.now();
  if (!force && ts - lastIpProbeAt < 10 * 60 * 1000) return;
  lastIpProbeAt = ts;
  const local = localInterfaceIps();
  const [p4, p6] = await Promise.all([
    probePublicIp('https://api4.ipify.org', 4),
    probePublicIp('https://api6.ipify.org', 6),
  ]);
  detectedIpv4 = p4 || local.v4 || detectedIpv4;
  detectedIpv6 = p6 || local.v6 || detectedIpv6;
  log('info', `直连地址探测: IPv4=${detectedIpv4 || '无'} · IPv6=${detectedIpv6 || '无'}`);
}

// ---------------------------------------------------------------- sing-box process manager
class StandaloneCore {
  constructor(binaryPath) {
    this.binaryPath = binaryPath;
    this.child = null;
    this.state = 'stopped';
    this.versionStr = '';
    this.features = { v2rayApi: false, clashApi: false };
    this.startedAt = 0;
    this.restarts = 0;
    this.stopping = false;
  }

  exists() { return Boolean(this.binaryPath && fs.existsSync(this.binaryPath)); }

  runCapture(args, timeoutMs = 12000) {
    return new Promise((resolve) => {
      if (!this.exists()) return resolve({ ok: false, code: -1, output: `sing-box binary not found at ${this.binaryPath}` });
      const proc = spawn(this.binaryPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* ignore */ } }, timeoutMs);
      proc.stdout.on('data', (c) => { out += c.toString(); });
      proc.stderr.on('data', (c) => { out += c.toString(); });
      proc.on('error', (err) => { clearTimeout(timer); resolve({ ok: false, code: -1, output: err.message }); });
      proc.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, code, output: out.trim() }); });
    });
  }

  async detect() {
    if (!this.exists()) { this.state = 'missing'; return; }
    const res = await this.runCapture(['version']);
    if (!res.ok) return;
    const m = res.output.match(/sing-box version\s+([^\s]+)/i);
    if (m) this.versionStr = m[1];
    const tags = res.output.match(/Tags:\s*(.+)/i)?.[1] || '';
    this.features.v2rayApi = tags.includes('with_v2ray_api');
    this.features.clashApi = tags.includes('with_clash_api');
    log('info', `sing-box ${this.versionStr || 'unknown'} (v2ray_api=${this.features.v2rayApi}, clash_api=${this.features.clashApi})`);
  }

  async checkConfig(configObj) {
    writeAtomic(coreCheckPath, JSON.stringify(configObj, null, 2));
    try {
      return await this.runCapture(['check', '-c', coreCheckPath]);
    } finally {
      try { fs.unlinkSync(coreCheckPath); } catch { /* ignore */ }
    }
  }

  async start() {
    if (!this.exists()) throw new Error(`sing-box not found: ${this.binaryPath}`);
    if (!fs.existsSync(coreConfigPath)) throw new Error('sing-box config not written yet');
    if (this.child && this.state === 'running') return;
    this.stopping = false;
    this.state = 'starting';
    const child = spawn(this.binaryPath, ['run', '-c', coreConfigPath], {
      cwd: coreDir,
      env: { ...process.env, GOMEMLIMIT: coreMemLimit, GOGC: coreGoGc },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    this.startedAt = Date.now();
    child.stdout.on('data', (c) => {
      for (const line of c.toString().split(/\r?\n/).filter(Boolean)) log('info', `[sing-box] ${line}`);
    });
    child.stderr.on('data', (c) => {
      for (const line of c.toString().split(/\r?\n/).filter(Boolean)) log('warn', `[sing-box] ${line}`);
    });
    child.on('exit', (code, signal) => {
      if (this.child === child) this.child = null;
      if (this.stopping) {
        this.state = 'stopped';
        return;
      }
      this.state = 'error';
      log('warn', `sing-box exited unexpectedly (code=${code}, signal=${signal})`);
      this.restarts++;
      setTimeout(() => {
        if (!this.stopping && !this.child && fs.existsSync(coreConfigPath)) {
          this.start().catch((err) => log('error', `auto-restart failed: ${err.message}`));
        }
      }, 2000);
    });
    await sleep(600);
    if (!this.child || this.child.exitCode !== null) {
      this.state = 'error';
      throw new Error('sing-box exited immediately after start');
    }
    this.state = 'running';
  }

  async stop() {
    this.stopping = true;
    if (!this.child) { this.state = 'stopped'; return; }
    const child = this.child;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      child.once('exit', finish);
      try { child.kill('SIGTERM'); } catch { finish(); }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* ignore */ } finish(); }, 4000);
    });
    this.child = null;
    this.state = 'stopped';
  }

  async restart() {
    await this.stop();
    await this.start();
  }
}

// ---------------------------------------------------------------- Persistent gRPC stats reader
function encodeVarint(value) {
  const bytes = [];
  let v = BigInt(value);
  while (v >= 0x80n) { bytes.push(Number((v & 0x7fn) | 0x80n)); v >>= 7n; }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function readVarint(buf, offset) {
  let result = 0n; let shift = 0n; let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return [result, pos];
    shift += 7n;
  }
  return [result, pos];
}

function parseStatsResponse(frameBuf) {
  const out = new Map();
  if (frameBuf.length < 5) return out;
  const len = frameBuf.readUInt32BE(1);
  const body = frameBuf.subarray(5, 5 + len);
  let pos = 0;
  while (pos < body.length) {
    const [tag, p1] = readVarint(body, pos); pos = p1;
    const wire = Number(tag & 7n);
    const field = Number(tag >> 3n);
    if (wire === 2) {
      const [mLen, p2] = readVarint(body, pos); pos = p2;
      const sub = body.subarray(pos, pos + Number(mLen)); pos += Number(mLen);
      if (field === 1) {
        let sp = 0; let name = ''; let val = 0;
        while (sp < sub.length) {
          const [st, sp1] = readVarint(sub, sp); sp = sp1;
          const sw = Number(st & 7n); const sf = Number(st >> 3n);
          if (sf === 1 && sw === 2) {
            const [sl, sp2] = readVarint(sub, sp); sp = sp2;
            name = sub.subarray(sp, sp + Number(sl)).toString('utf8'); sp += Number(sl);
          } else if (sf === 2 && sw === 0) {
            const [sv, sp2] = readVarint(sub, sp); sp = sp2;
            val = Number(sv);
          } else break;
        }
        if (name) out.set(name, val);
      }
    } else break;
  }
  return out;
}

let grpcSession = null;
let grpcPort = 0;

function closeGrpc() {
  if (grpcSession) { try { grpcSession.close(); } catch { /* ignore */ } }
  grpcSession = null;
  grpcPort = 0;
}

async function queryLocalV2rayStats(port) {
  if (!grpcSession || grpcSession.closed || grpcSession.destroyed || grpcPort !== port) {
    closeGrpc();
    grpcSession = http2.connect(`http://127.0.0.1:${port}`);
    grpcPort = port;
    grpcSession.on('error', closeGrpc);
    grpcSession.on('close', () => { if (grpcPort === port) grpcSession = null; });
  }
  const pat = Buffer.from('user>>>', 'utf8');
  const msg = Buffer.concat([Buffer.from([0x1a]), encodeVarint(pat.length), pat, Buffer.from([0x10, 0x01])]);
  const frame = Buffer.alloc(5 + msg.length);
  frame.writeUInt32BE(msg.length, 1);
  msg.copy(frame, 5);
  return new Promise((resolve, reject) => {
    const req = grpcSession.request({
      ':method': 'POST',
      ':path': '/v2ray.core.app.stats.command.StatsService/QueryStats',
      'content-type': 'application/grpc',
      te: 'trailers',
      'grpc-timeout': '3S',
    });
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try { resolve(parseStatsResponse(Buffer.concat(chunks))); } catch (e) { reject(e); }
    });
    req.on('error', (err) => { closeGrpc(); reject(err); });
    req.end(frame);
  });
}

// ---------------------------------------------------------------- Agent runtime loop
const core = new StandaloneCore(coreBin);
let running = true;
let lastRevision = 0;
let lastConfigHash = '';
let clashPort = 9090;
let v2rayPort = 9091;
let clashSecret = '';
let statsSeq = 0;
const statsSpool = [];
let cpuSnap = null;
let applyQueue = Promise.resolve();

function sampleCpu() {
  const cpus = os.cpus();
  let idle = 0; let total = 0;
  for (const c of cpus) {
    for (const [k, v] of Object.entries(c.times)) { total += v; if (k === 'idle') idle += v; }
  }
  let pct = 0;
  if (cpuSnap) {
    const dt = total - cpuSnap.total;
    const di = idle - cpuSnap.idle;
    if (dt > 0) pct = Math.max(0, Math.min(100, Math.round(((dt - di) / dt) * 1000) / 10));
  }
  cpuSnap = { idle, total };
  return pct;
}

function sampleMetrics() {
  const totalMem = os.totalmem();
  const usedMem = totalMem - os.freemem();
  let diskFree = 0;
  try {
    const st = fs.statfsSync(homeDir);
    diskFree = st.bavail * st.bsize;
  } catch { /* ignore */ }
  return {
    cpu: sampleCpu(),
    memory: totalMem ? Math.round((usedMem / totalMem) * 1000) / 10 : 0,
    diskFree,
    uptimeSeconds: Math.floor(os.uptime()),
  };
}

function updatePortsFromConfig(cfg) {
  const clashCtrl = cfg?.experimental?.clash_api?.external_controller || '';
  const cm = clashCtrl.match(/:(\d+)$/);
  if (cm) clashPort = Number(cm[1]);
  if (cfg?.experimental?.clash_api?.secret) clashSecret = cfg.experimental.clash_api.secret;
  const v2Ctrl = cfg?.experimental?.v2ray_api?.listen || '';
  const vm = v2Ctrl.match(/:(\d+)$/);
  if (vm) v2rayPort = Number(vm[1]);
}

function sanitizeConfigForNode(cfg) {
  const clone = JSON.parse(JSON.stringify(cfg));
  // Remove v2ray_api block if local sing-box binary was not compiled with with_v2ray_api
  if (!core.features.v2rayApi && clone.experimental?.v2ray_api) {
    delete clone.experimental.v2ray_api;
  }
  return clone;
}

async function apiJson(pathname, { method = 'GET', body = undefined, timeoutMs = 20000 } = {}) {
  // Strictly scoped to /agent/v1/* only
  if (!pathname.startsWith('/agent/v1/')) throw new Error(`Disallowed control-plane path: ${pathname}`);
  const res = await fetch(`${panelUrl}${pathname}`, {
    method,
    headers: {
      authorization: `Bearer ${agentToken}`,
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(data?.error?.message || `HTTP ${res.status}`);
  return data;
}

function enqueueApply(fn) {
  const next = applyQueue.then(fn, fn);
  applyQueue = next.catch(() => {});
  return next;
}

async function applyConfig({ revision = 1, hash = '', config }) {
  return enqueueApply(async () => {
    const actualHash = computeConfigHash(config);
    if (hash && actualHash !== hash) {
      return { ok: false, revision: lastRevision, error: `配置校验失败：SHA-256 哈希不匹配` };
    }
    if (actualHash === lastConfigHash && core.state === 'running') {
      lastRevision = Math.max(lastRevision, revision);
      return { ok: true, skipped: true, revision: lastRevision, hash: actualHash };
    }
    const localConfig = sanitizeConfigForNode(config);
    if (core.exists()) {
      const check = await core.checkConfig(localConfig);
      if (!check.ok) {
        return { ok: false, revision: lastRevision, error: `sing-box check 失败: ${check.output}` };
      }
    }
    const prevRaw = fs.existsSync(coreConfigPath) ? fs.readFileSync(coreConfigPath, 'utf8') : null;
    if (prevRaw) writeAtomic(coreBackupPath, prevRaw);
    updatePortsFromConfig(localConfig);
    writeAtomic(coreConfigPath, JSON.stringify(localConfig, null, 2));
    try {
      if (core.exists()) {
        if (localConfig.inbounds?.length) await core.restart();
        else await core.stop();
      }
      lastConfigHash = actualHash;
      lastRevision = Math.max(lastRevision, revision);
      log('info', `已应用配置 rev#${lastRevision} (inbounds=${localConfig.inbounds?.length || 0})`);
      return { ok: true, revision: lastRevision, hash: actualHash };
    } catch (err) {
      log('error', `配置启动失败，正在回滚至上一版本: ${err.message}`);
      if (prevRaw) {
        writeAtomic(coreConfigPath, prevRaw);
        await core.restart().catch(() => {});
      }
      return { ok: false, revision: lastRevision, error: err.message };
    }
  });
}

async function pullAndApplyConfig() {
  const data = await apiJson('/agent/v1/config');
  if (!data?.config) return;
  const hash = data.hash || computeConfigHash(data.config);
  if (hash === lastConfigHash && (data.revision || 0) <= lastRevision && core.state === 'running') return;
  const out = await applyConfig({ revision: data.revision || 1, hash, config: data.config });
  if (!out.ok) log('error', `拉取配置应用失败: ${out.error}`);
}

async function executeCommand(cmd) {
  if (cmd.type === 'apply_config') {
    return applyConfig({
      revision: cmd.revision || cmd.payload?.revision || 1,
      hash: cmd.payload?.hash || '',
      config: cmd.payload?.config,
    });
  }
  if (cmd.type === 'restart_core' || cmd.type === 'reload_core') {
    try {
      await core.restart();
      return { ok: true, revision: lastRevision, result: { state: core.state } };
    } catch (err) {
      return { ok: false, revision: lastRevision, error: err.message };
    }
  }
  if (cmd.type === 'collect_diagnostics' || cmd.type === 'diagnostics') {
    await refreshPublicIps(true);
    return {
      ok: true,
      revision: lastRevision,
      result: {
        agentVersion: AGENT_VERSION,
        coreVersion: core.versionStr,
        coreState: core.state,
        features: core.features,
        detectedIpv4,
        detectedIpv6,
        metrics: sampleMetrics(),
      },
    };
  }
  return { ok: false, revision: lastRevision, error: `不支持的命令类型: ${cmd.type}` };
}

async function sampleAndFlushStats() {
  const users = [];
  const online = [];
  if (core.state === 'running') {
    if (core.features.v2rayApi) {
      try {
        const statsMap = await queryLocalV2rayStats(v2rayPort);
        const byEmail = new Map();
        for (const [name, value] of statsMap) {
          if (!value) continue;
          const m = name.match(/^user>>>(.+?)>>>traffic>>>(uplink|downlink)$/);
          if (!m) continue;
          const e = byEmail.get(m[1]) || { email: m[1], up: 0, down: 0 };
          if (m[2] === 'uplink') e.up += value; else e.down += value;
          byEmail.set(m[1], e);
        }
        users.push(...byEmail.values());
      } catch { /* ignore */ }
    }
    if (core.features.clashApi) {
      try {
        const res = await fetch(`http://127.0.0.1:${clashPort}/connections`, {
          headers: clashSecret ? { Authorization: `Bearer ${clashSecret}` } : {},
          signal: AbortSignal.timeout(2000),
        });
        if (res.ok) {
          const json = await res.json();
          const byUser = new Map();
          for (const c of json.connections || []) {
            const u = c.metadata?.user;
            if (!u) continue;
            const prev = byUser.get(u) || { email: u, ip: c.metadata?.sourceIP || '', connections: 0, upload: 0, download: 0 };
            prev.connections++;
            prev.upload += Number(c.upload) || 0;
            prev.download += Number(c.download) || 0;
            if (c.metadata?.sourceIP) prev.ip = c.metadata.sourceIP;
            byUser.set(u, prev);
          }
          online.push(...byUser.values());
        }
      } catch { /* ignore */ }
    }
  }

  if (users.length || online.length) {
    statsSeq += 1;
    statsSpool.push({ sequence: statsSeq, sentAt: Date.now(), users, online });
    while (statsSpool.length > MAX_SPOOL_ITEMS) statsSpool.shift();
  }

  while (statsSpool.length) {
    const batch = statsSpool[0];
    try {
      await apiJson('/agent/v1/stats', { method: 'POST', body: batch, timeoutMs: 12000 });
      statsSpool.shift();
    } catch {
      break;
    }
  }
}

async function main() {
  log('info', `Orbit Node Agent v${AGENT_VERSION} 启动中，控制面: ${panelUrl}`);
  await core.detect();
  await refreshPublicIps(true);

  let backoff = 1000;
  let lastHeartbeat = 0;
  let lastStats = 0;

  try {
    await pullAndApplyConfig();
  } catch (err) {
    log('warn', `首次拉取配置失败（将保留本地配置并重试）: ${err.message}`);
    if (core.exists() && fs.existsSync(coreConfigPath)) await core.start().catch(() => {});
  }

  while (running) {
    try {
      const nowMs = Date.now();
      await refreshPublicIps(false);

      if (nowMs - lastHeartbeat >= 8_000) {
        lastHeartbeat = nowMs;
        const hb = await apiJson('/agent/v1/heartbeat', {
          method: 'POST',
          body: {
            agentVersion: AGENT_VERSION,
            coreVersion: core.versionStr || '',
            coreState: core.state,
            revision: lastRevision,
            configHash: lastConfigHash,
            sentAt: nowMs,
            detectedIpv4,
            detectedIpv6,
            ...sampleMetrics(),
          },
        });
        if (hb.desiredRevision > lastRevision) {
          await pullAndApplyConfig();
        }
      }

      if (nowMs - lastStats >= 5_000) {
        lastStats = nowMs;
        await sampleAndFlushStats();
      }

      const sync = await apiJson('/agent/v1/sync', { timeoutMs: 12000 });
      for (const cmd of sync.commands || []) {
        const res = await executeCommand(cmd);
        await apiJson(`/agent/v1/commands/${encodeURIComponent(cmd.commandId)}/result`, {
          method: 'POST',
          body: res,
        }).catch(() => {});
      }

      backoff = 1000;
      await sleep(3000);
    } catch (err) {
      log('warn', `控制面通信异常（${backoff}ms 后重试，本地 VPN 转发不受影响）: ${err.message}`);
      await sleep(backoff);
      backoff = Math.min(30_000, backoff * 2);
    }
  }
}

const shutdown = async () => {
  running = false;
  closeGrpc();
  await core.stop().catch(() => {});
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

main().catch((err) => {
  log('error', `致命错误: ${err.stack || err.message}`);
  process.exit(1);
});
