#!/usr/bin/env node
/**
 * Real end-to-end verification: starts a temporary panel, creates every
 * supported inbound type, then connects with a sing-box client through each
 * protocol and downloads a blob from a local origin.
 *
 * Requires a sing-box binary: set ORBIT_CORE_BIN or place one at
 * data/bin/sing-box(.exe). Build a stats-enabled core with scripts/build-core.sh.
 */
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import http from 'node:http';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.mjs';
import { createApp } from '../src/app.mjs';
import { buildOutbound, buildSingboxClientConfig } from '../src/core/links.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const CORE = path.resolve(process.env.ORBIT_CORE_BIN || path.join(ROOT, 'data', 'bin', process.platform === 'win32' ? 'sing-box.exe' : 'sing-box'));
if (!fs.existsSync(CORE)) {
  console.error(`未找到 sing-box 内核: ${CORE}`);
  console.error('请先运行: bash scripts/build-core.sh   或   node bin/orbit.mjs core install');
  process.exit(3);
}

const home = process.env.ORBIT_E2E_HOME
  ? path.resolve(process.env.ORBIT_E2E_HOME)
  : path.join(ROOT, '.tmp', `e2e-${process.pid}`);
fs.mkdirSync(home, { recursive: true });
const config = loadConfig({ ...process.env, ORBIT_HOME: home, ORBIT_CORE_BIN: CORE });
const app = await createApp({ config, autoStart: false, echo: false });
const svc = app.service;
const apiPorts = { clashPort: await freePort(), v2rayPort: await freePort() };
app.settings.patch({ sub: { host: '127.0.0.1' }, core: apiPorts });
const ctx = { actor: 'e2e', ip: '127.0.0.1' };
const children = new Set();
let origin = null;
let core = null;

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function waitPort(port, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const attempt = () => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(); });
      socket.once('error', () => {
        socket.destroy();
        if (Date.now() - started > timeout) reject(new Error(`端口 ${port} 未就绪`));
        else setTimeout(attempt, 100);
      });
    };
    attempt();
  });
}

function httpViaProxy(port, url) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method: 'GET', path: url, headers: { Host: new URL(url).host, Connection: 'close' } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, bytes: Buffer.concat(chunks).length }));
    });
    req.setTimeout(12000, () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
    req.end();
  });
}

function startClient(tag, cfg) {
  const file = path.join(home, `client-${tag}.json`);
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
  const log = fs.openSync(path.join(home, `client-${tag}.log`), 'a');
  const child = spawn(CORE, ['run', '-c', file], { stdio: ['ignore', log, log], windowsHide: true });
  children.add(child);
  child.on('exit', () => children.delete(child));
  return child;
}

const results = [];
try {
  const tls = await svc.generateTls('orbit.e2e.local');
  const originServer = http.createServer((req, res) => {
    const body = Buffer.alloc(2048, 0x42);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(body.length) });
    res.end(body);
  });
  origin = await new Promise((resolve) => originServer.listen(0, '127.0.0.1', () => resolve(originServer)));
  const originPort = origin.address().port;

  const cases = [
    { protocol: 'vless', remark: 'vless-ws', tls: { mode: 'none' }, transport: { type: 'ws', path: '/ws' }, options: {} },
    { protocol: 'vmess', remark: 'vmess-ws', tls: { mode: 'none' }, transport: { type: 'ws', path: '/vm' }, options: {} },
    { protocol: 'shadowsocks', remark: 'ss2022', tls: { mode: 'none' }, transport: { type: 'tcp' }, options: { method: '2022-blake3-aes-128-gcm' } },
    { protocol: 'trojan', remark: 'trojan', tls: { mode: 'tls', serverName: 'orbit.e2e.local', certificate: tls.certificate, key: tls.key }, transport: { type: 'tcp' }, options: {} },
    { protocol: 'hysteria2', remark: 'hysteria2', tls: { mode: 'tls', serverName: 'orbit.e2e.local', certificate: tls.certificate, key: tls.key, alpn: ['h3'] }, transport: { type: 'quic' }, options: {} },
    { protocol: 'tuic', remark: 'tuic', tls: { mode: 'tls', serverName: 'orbit.e2e.local', certificate: tls.certificate, key: tls.key, alpn: ['h3'] }, transport: { type: 'quic' }, options: { congestionControl: 'bbr' } },
    { protocol: 'anytls', remark: 'anytls', tls: { mode: 'tls', serverName: 'orbit.e2e.local', certificate: tls.certificate, key: tls.key }, transport: { type: 'tcp' }, options: {} },
    { protocol: 'vless', remark: 'reality', tls: { mode: 'reality', serverName: 'www.microsoft.com', reality: { handshakeServer: 'www.microsoft.com', handshakePort: 443 } }, transport: { type: 'tcp' }, options: { flow: 'xtls-rprx-vision' } },
  ];

  const created = [];
  for (const item of cases) {
    const port = await freePort();
    const { inbound } = await svc.createInbound({ ...item, port, listen: '127.0.0.1' }, ctx);
    const { client } = await svc.createClient(inbound.id, { name: `${item.remark}-user` }, ctx);
    created.push({ item, inbound: svc.getInbound(inbound.id), client });
    console.log(`      inbound ${item.remark.padEnd(12)} 127.0.0.1:${port}`);
  }

  core = await app.core.start();
  if (core.state !== 'running') throw new Error(`内核启动失败: ${core.state} ${core.lastError || ''}`);
  await new Promise((r) => setTimeout(r, 1500));
  const coreLog = fs.readFileSync(config.coreLog, 'utf8');
  if (!coreLog.includes('sing-box started')) {
    console.error(coreLog.split('\n').slice(-20).join('\n'));
    throw new Error('sing-box 内核未能启动，请查看上方日志');
  }

  for (const entry of created) {
    const { item, inbound, client } = entry;
    const outbound = buildOutbound(inbound, client, app.settings.get(), item.remark);
    if (outbound.tls) outbound.tls.insecure = true;
    const proxyPort = await freePort();
    const cfg = buildSingboxClientConfig([outbound], { mixedPort: proxyPort });
    const child = startClient(item.remark, cfg);
    try {
      await waitPort(proxyPort);
      const res = await httpViaProxy(proxyPort, `http://127.0.0.1:${originPort}/blob`);
      const ok = res.status === 200 && res.bytes === 2048;
      results.push({ protocol: item.protocol, remark: item.remark, ok, status: res.status, bytes: res.bytes });
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${item.protocol.padEnd(13)} ${item.remark.padEnd(12)} HTTP ${res.status} ${res.bytes} bytes`);
    } catch (err) {
      results.push({ protocol: item.protocol, remark: item.remark, ok: false, error: err.message });
      console.log(`FAIL  ${item.protocol.padEnd(13)} ${item.remark.padEnd(12)} ${err.message}`);
    } finally {
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
      await new Promise((r) => setTimeout(r, 300));
    }
  }

  // Subscription output sanity checks
  const token = created[0].client.subToken;
  for (const format of ['base64', 'clash', 'singbox', 'json']) {
    const payload = svc.subscriptionPayload(token, format, '127.0.0.1');
    if (!payload.body || !payload.body.length) throw new Error(`订阅格式 ${format} 输出为空`);
  }
  console.log('PASS  subscriptions  base64 / clash / singbox / json');

  await new Promise((r) => setTimeout(r, 2500));
  app.stats.flush(true);
  const clients = svc.listClients();
  const trafficOk = clients.every((c) => c.usedUp + c.usedDown > 0);
  if (app.core.supportsV2rayApi()) {
    console.log(`${trafficOk ? 'PASS' : 'FAIL'}  per-user traffic accounting`);
    for (const c of clients) console.log(`       ${c.name.padEnd(20)} up=${c.usedUp} down=${c.usedDown}`);
    if (!trafficOk) results.push({ protocol: 'stats', ok: false, error: '流量统计为空' });
    else results.push({ protocol: 'stats', ok: true });
  } else {
    console.log('WARN  当前内核不含 with_v2ray_api，跳过精确流量断言');
  }
} catch (err) {
  console.error('E2E 运行失败:', err.stack || err.message);
  results.push({ protocol: 'harness', ok: false, error: err.message });
} finally {
  for (const child of children) {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
  if (origin) origin.close();
  try { await app.core.stop(); } catch { /* ignore */ }
  try { await app.close(); } catch { /* ignore */ }
  fs.rmSync(home, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
