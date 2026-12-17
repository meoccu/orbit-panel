import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { analyzeRelayTopology, buildInboundMultiplex, optimizeRelayOutbound } from '../src/domain/relay.mjs';
import { resolveEndpoints } from '../src/domain/endpoints.mjs';
import { buildBundle, clashYaml } from '../src/core/subscription.mjs';
import { Store } from '../src/store.mjs';
import { AgentGateway } from '../src/agent/gateway.mjs';
import { OrbitAgentClient } from '../agent/src/client.mjs';
import { configHash } from '../src/agent/protocol.mjs';

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-agent-'));
  const store = new Store(path.join(dir, 'test.db'));
  return { store, dir, cleanup: () => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('relay: optimizeRelayOutbound enables TFO + h2mux for non-vision TCP relays and skips mux on vision/QUIC', () => {
  const ssRelay = optimizeRelayOutbound({ type: 'shadowsocks', tag: 'hop1', server: '1.2.3.4', server_port: 8388 });
  assert.equal(ssRelay.tcp_fast_open, true);
  assert.equal(ssRelay.multiplex.enabled, true);
  assert.equal(ssRelay.multiplex.protocol, 'h2mux');

  // VLESS Vision must NOT enable multiplex (incompatible in sing-box)
  const vision = optimizeRelayOutbound({ type: 'vless', tag: 'vis', server: '1.2.3.4', server_port: 443, flow: 'xtls-rprx-vision' });
  assert.equal(vision.tcp_fast_open, true);
  assert.equal(vision.multiplex, undefined);

  // Hysteria2 QUIC must NOT set tcp_fast_open or multiplex
  const hy2 = optimizeRelayOutbound({ type: 'hysteria2', tag: 'hy', server: '1.2.3.4', server_port: 443 });
  assert.equal(hy2.tcp_fast_open, undefined);
  assert.equal(hy2.multiplex, undefined);
  assert.equal(hy2.udp_fragment, false);

  const muxIn = buildInboundMultiplex({ enabled: true, padding: true, brutal: { upMbps: 200, downMbps: 500 } });
  assert.deepEqual(muxIn, { enabled: true, padding: true, brutal: { enabled: true, up_mbps: 200, down_mbps: 500 } });
});

test('relay: analyzeRelayTopology detects cycles, missing detours, excessive hops, and missing mux', () => {
  const diag = analyzeRelayTopology([
    { type: 'vless', tag: 'a', detour: 'b' },
    { type: 'vless', tag: 'b', detour: 'a' },
    { type: 'trojan', tag: 'c', detour: 'ghost' },
    { type: 'trojan', tag: 'hop3', detour: 'hop2', transport: { type: 'ws' } },
    { type: 'trojan', tag: 'hop2', detour: 'hop1' },
    { type: 'trojan', tag: 'hop1' },
  ]);
  assert.equal(diag.ok, false);
  assert.ok(diag.issues.some((i) => i.code === 'RELAY_CYCLE'));
  assert.ok(diag.issues.some((i) => i.code === 'RELAY_MISSING_DETOUR'));
  assert.ok(diag.issues.some((i) => i.code === 'RELAY_EXCESSIVE_HOPS'));
  assert.ok(diag.issues.some((i) => i.code === 'RELAY_NO_MUX'));
  assert.ok(diag.issues.some((i) => i.code === 'RELAY_WS_OVERHEAD'));
});

test('direct-connect: node publicHost overrides control-plane fallback so VPN traffic connects directly', () => {
  const nodeMap = new Map([
    [2, { id: 2, name: 'HK-Edge', publicHost: '203.0.113.20|香港主线, 2001:db8::20|香港IPv6', status: 'online' }],
  ]);
  const inbound = {
    id: 10, nodeId: 2, tag: 'vless-443-10', remark: '香港节点', protocol: 'vless', listen: '::', port: 443, enabled: true,
    tls: { mode: 'reality', serverName: 'www.microsoft.com', reality: { publicKey: 'PUB', shortIds: ['aa'] } },
    transport: { type: 'tcp' }, options: { flow: 'xtls-rprx-vision' },
  };
  const client = {
    id: 1, inboundId: 10, name: 'Bob', email: 'bob@hk', uuid: '11111111-1111-4111-8111-111111111111',
    subToken: 'tok_bob_1234567890', enabled: true,
    account: { token: 'tok_bob_1234567890', name: 'Bob', quotaBytes: 0, usedUp: 0, usedDown: 0, enabled: true },
  };
  const settings = { sub: { host: '', ipv6: true, infoNodes: true }, panel: { title: 'Orbit' } };

  // Fallback host is the control-plane domain — MUST NOT appear in generated proxy links!
  const entries = buildBundle([client], new Map([[10, inbound]]), settings, {
    fallbackHost: 'panel.example.net',
    nodeMap,
  });
  assert.equal(entries.length, 2);
  assert.equal(entries[0].endpoint.host, '203.0.113.20');
  assert.equal(entries[1].endpoint.host, '2001:db8::20');
  const yaml = clashYaml(entries);
  assert.doesNotMatch(yaml, /panel\.example\.net/);
  assert.match(yaml, /203\.0\.113\.20/);
  assert.match(yaml, /"2001:db8::20"/);

  // Draining node is automatically excluded from subscriptions
  nodeMap.get(2).status = 'draining';
  const drained = buildBundle([client], new Map([[10, inbound]]), settings, { fallbackHost: 'panel.example.net', nodeMap });
  assert.equal(drained.length, 0);
});

test('agent gateway: one-node-one-token auth, revision coalescing, hash short-circuit, and idempotent stats', async () => {
  const { store, cleanup } = tempStore();
  try {
    const logger = { info() {}, warn() {}, error() {}, debug() {} };
    const gw = new AgentGateway({ store, logger });

    const { node, agentToken } = gw.createDirectNode({ name: 'jp-01', region: 'JP', publicHost: '198.51.100.5' });
    assert.ok(agentToken.startsWith('orb_agent_'));
    const authed = gw.authenticateAgent(`Bearer ${agentToken}`);
    assert.equal(authed.id, node.id);

    // Token rotation invalidates old token immediately
    const rotated = gw.rotateNodeToken(node.id);
    assert.throws(() => gw.authenticateAgent(`Bearer ${agentToken}`));
    assert.equal(gw.authenticateAgent(`Bearer ${rotated.agentToken}`).id, node.id);

    // Push rev 1 and rev 2 rapidly -> rev 1 is superseded so agent restarts only ONCE
    const cfg1 = { inbounds: [{ tag: 'a' }] };
    const cfg2 = { inbounds: [{ tag: 'b' }] };
    const p1 = gw.pushConfig(node.id, cfg1);
    const p2 = gw.pushConfig(node.id, cfg2);
    assert.equal(p1.revision, 1);
    assert.equal(p2.revision, 2);

    const synced = await gw.syncCommands(store.getNode(node.id), { waitMs: 0 });
    assert.equal(synced.commands.length, 1);
    assert.equal(synced.commands[0].revision, 2);

    // Report command applied -> pushing identical cfg2 short-circuits
    gw.handleCommandResult(store.getNode(node.id), synced.commands[0].commandId, { ok: true, revision: 2 });
    const p3 = gw.pushConfig(node.id, cfg2);
    assert.equal(p3.skipped, true);

    // Idempotent stats ingestion keyed by sequence
    const ib = store.createInbound({ nodeId: node.id, tag: 'vless-jp', remark: 'JP', protocol: 'vless', port: 443, enabled: true, options: {}, tls: { mode: 'none' }, transport: { type: 'tcp' } });
    const cl = store.createClient({ inboundId: ib.id, name: 'U', email: 'u@jp', uuid: '11111111-1111-4111-8111-111111111111', subToken: 'tok_u_123456789012' });

    const s1 = gw.handleStats(store.getNode(node.id), { sequence: 1, users: [{ email: 'u@jp', up: 100, down: 500 }] });
    assert.equal(s1.duplicate, false);
    assert.equal(s1.appliedUsers, 1);
    // Retrying sequence 1 must NOT double-count
    const s1Dup = gw.handleStats(store.getNode(node.id), { sequence: 1, users: [{ email: 'u@jp', up: 100, down: 500 }] });
    assert.equal(s1Dup.duplicate, true);
    const refreshed = store.getClient(cl.id);
    assert.equal(refreshed.usedUp, 100);
    assert.equal(refreshed.usedDown, 500);
  } finally {
    cleanup();
  }
});

test('agent client: verifies config hash, rolls back on apply failure, and spools stats offline', async () => {
  let rollbackCalled = false;
  let shouldFail = false;
  const fakeCore = {
    async checkConfig() { return { ok: true, output: 'ok' }; },
    async apply() { if (shouldFail) throw new Error('boot crash'); },
    async rollback() { rollbackCalled = true; return { prev: true }; },
    async restart() {},
    status() { return { state: 'running' }; },
  };
  const sent = [];
  const agent = new OrbitAgentClient({
    panelUrl: 'https://panel.example.com',
    agentToken: 'orb_agent_test',
    core: fakeCore,
    logger: { warn() {} },
    maxSpool: 3,
    fetchImpl: async (url, init) => {
      sent.push(JSON.parse(init.body));
      return { ok: true };
    },
  });

  const cfg = { inbounds: [] };
  const ok1 = await agent.applyConfigCommand({ revision: 1, hash: configHash(cfg), config: cfg });
  assert.equal(ok1.ok, true);
  // Idempotent duplicate revision short-circuits
  const dup = await agent.applyConfigCommand({ revision: 1, hash: configHash(cfg), config: cfg });
  assert.equal(dup.skipped, true);

  // Bad hash rejected
  const badHash = await agent.applyConfigCommand({ revision: 2, hash: 'deadbeef', config: cfg });
  assert.equal(badHash.ok, false);

  // Apply crash triggers rollback to last-good
  shouldFail = true;
  const fail = await agent.applyConfigCommand({ revision: 2, hash: configHash(cfg), config: cfg });
  assert.equal(fail.ok, false);
  assert.equal(rollbackCalled, true);

  // Bounded spool keeps latest 3 when panel is offline, flushes in order
  for (let i = 0; i < 5; i++) agent.enqueueStats({ users: [{ email: 'a@b', up: i + 1, down: 0 }] });
  assert.equal(agent.spool.length, 3);
  const flushed = await agent.flushStats();
  assert.equal(flushed.sent, 3);
  assert.equal(flushed.remaining, 0);
  assert.deepEqual(sent.map((x) => x.sequence), [3, 4, 5]);
});
