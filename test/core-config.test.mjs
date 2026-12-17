import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCoreConfig, clientIsActive, generateRealityKeypair, normalizeInboundInput } from '../src/core/config.mjs';

const settings = {
  core: { logLevel: 'info', clashPort: 9090, v2rayPort: 9091 },
  sub: { host: 'node.example.com' },
};
const secrets = { clashSecret: 'test-clash-secret' };
const paths = { core: '/tmp/orbit/core', certs: '/tmp/orbit/certs' };

function client(overrides = {}) {
  return {
    id: 1,
    email: 'user@node',
    enabled: true,
    usedUp: 0,
    usedDown: 0,
    quotaBytes: 0,
    expiresAt: null,
    uuid: '11111111-1111-4111-8111-111111111111',
    password: 'user-password',
    flow: null,
    ...overrides,
  };
}

function inbound(overrides = {}) {
  return {
    id: 1,
    tag: 'vless-443-1',
    remark: 'Reality',
    protocol: 'vless',
    listen: '::',
    port: 443,
    enabled: true,
    options: { flow: 'xtls-rprx-vision' },
    tls: {
      mode: 'reality',
      serverName: 'www.microsoft.com',
      alpn: ['h2', 'http/1.1'],
      reality: {
        handshakeServer: 'www.microsoft.com',
        handshakePort: 443,
        privateKey: 'cHJpdmF0ZQ',
        publicKey: 'cHVibGlj',
        shortIds: ['abcd1234'],
      },
    },
    transport: { type: 'tcp' },
    clients: [client()],
    ...overrides,
  };
}

test('vless reality config', () => {
  const { config, meta } = buildCoreConfig({ inbounds: [inbound()], settings, secrets, paths });
  assert.equal(config.inbounds.length, 1);
  const ib = config.inbounds[0];
  assert.equal(ib.type, 'vless');
  assert.equal(ib.listen_port, 443);
  assert.equal(ib.users[0].uuid, client().uuid);
  assert.equal(ib.users[0].flow, 'xtls-rprx-vision');
  assert.equal(ib.tls.reality.private_key, 'cHJpdmF0ZQ');
  assert.deepEqual(ib.tls.reality.short_id, ['abcd1234']);
  assert.equal(config.experimental.clash_api.secret, 'test-clash-secret');
  assert.equal(meta.activeClientIds.length, 1);
});

test('v2ray api is added only when the core supports it', () => {
  const without = buildCoreConfig({ inbounds: [inbound()], settings, secrets, paths }).config;
  assert.equal(without.experimental.v2ray_api, undefined);
  const withApi = buildCoreConfig({ inbounds: [inbound()], settings, secrets, paths, v2rayApi: true }).config;
  assert.ok(withApi.experimental.v2ray_api);
  assert.deepEqual(withApi.experimental.v2ray_api.stats.users, ['user@node']);
  assert.deepEqual(withApi.experimental.v2ray_api.stats.inbounds, ['vless-443-1']);
  assert.equal(withApi.experimental.v2ray_api.listen, '127.0.0.1:9091');
});

test('inactive clients are filtered and empty inbounds skipped', () => {
  const expired = client({ id: 2, email: 'expired@node', expiresAt: Date.now() - 1000 });
  const over = client({ id: 3, email: 'over@node', quotaBytes: 100, usedUp: 50, usedDown: 60 });
  const disabled = client({ id: 4, email: 'disabled@node', enabled: false });
  const { config, meta } = buildCoreConfig({
    inbounds: [inbound({ clients: [client(), expired, over, disabled] })],
    settings, secrets, paths,
  });
  assert.deepEqual(config.inbounds[0].users.map((u) => u.name), ['user@node']);
  assert.equal(config.inbounds[0].users.length, 1);
  assert.deepEqual(meta.activeClientIds, [1]);

  const { config: empty, meta: emptyMeta } = buildCoreConfig({
    inbounds: [inbound({ id: 9, clients: [expired, over, disabled] })],
    settings, secrets, paths,
  });
  assert.equal(empty.inbounds.length, 0);
  assert.equal(emptyMeta.skipped.length, 1);
  assert.match(emptyMeta.skipped[0].reason, /没有可用客户端/);
});

test('shadowsocks 2022 uses per-user PSK on the server', () => {
  const ib = inbound({
    id: 5, protocol: 'shadowsocks', options: { method: '2022-blake3-aes-128-gcm', serverKey: 'c2VydmVyS2V5MTIzNDU2Nzg=' },
    tls: { mode: 'none' }, transport: { type: 'tcp' },
    clients: [client({ password: 'dXNlcktleTEyMzQ1Njc4OTA=' })],
  });
  const { config } = buildCoreConfig({ inbounds: [ib], settings, secrets, paths });
  const out = config.inbounds[0];
  assert.equal(out.type, 'shadowsocks');
  assert.equal(out.method, '2022-blake3-aes-128-gcm');
  assert.equal(out.password, 'c2VydmVyS2V5MTIzNDU2Nzg=');
  assert.equal(out.users[0].password, 'dXNlcktleTEyMzQ1Njc4OTA=');
});

test('websocket transport and TLS files', () => {
  const ib = inbound({
    id: 6, protocol: 'vmess', tls: { mode: 'tls', serverName: 'cdn.example.com', certificatePath: '/certs/fullchain.pem', keyPath: '/certs/key.pem' },
    transport: { type: 'ws', path: '/ws', host: 'cdn.example.com' }, options: {},
  });
  const { config } = buildCoreConfig({ inbounds: [ib], settings, secrets, paths });
  const out = config.inbounds[0];
  assert.deepEqual(out.transport, { type: 'ws', path: '/ws', headers: { Host: 'cdn.example.com' } });
  assert.equal(out.tls.certificate_path, '/certs/fullchain.pem');
  assert.equal(out.tls.key_path, '/certs/key.pem');
  assert.equal(out.tls.alpn, undefined);
});

test('acme certificate provider', () => {
  const ib = inbound({
    id: 7, protocol: 'trojan', tls: { mode: 'acme', serverName: 'trojan.example.com' },
    transport: { type: 'tcp' }, options: {}, clients: [client({ password: 'pw123456' })],
  });
  const { config } = buildCoreConfig({ inbounds: [ib], settings, secrets, paths });
  assert.equal(config.certificate_providers[0].type, 'acme');
  assert.equal(config.certificate_providers[0].tag, 'acme-7');
  assert.equal(config.inbounds[0].tls.certificate_provider, 'acme-7');
});

test('hysteria2 options and QUIC protocols omit transport', () => {
  const ib = inbound({
    id: 8, protocol: 'hysteria2', tls: { mode: 'tls', serverName: 'hy.example.com', certificate: 'CERT', key: 'KEY' },
    transport: { type: 'quic' }, options: { upMbps: 100, downMbps: 200, obfs: { type: 'salamander', password: 'obfs' }, masquerade: 'https://example.com' },
    clients: [client({ password: 'hy-pass' })],
  });
  const { config } = buildCoreConfig({ inbounds: [ib], settings, secrets, paths });
  const out = config.inbounds[0];
  assert.equal(out.transport, undefined);
  assert.equal(out.up_mbps, 100);
  assert.equal(out.down_mbps, 200);
  assert.deepEqual(out.obfs, { type: 'salamander', password: 'obfs' });
  assert.equal(out.users[0].password, 'hy-pass');
  assert.equal(out.tls.certificate, 'CERT');
});

test('advanced inbound parameters are deep merged', () => {
  const ib = inbound({
    advanced: {
      tcp_fast_open: true,
      tcp_multi_path: true,
      udp_timeout: '5m',
      tls: { min_version: '1.3', reality: { max_time_difference: '1m' } },
      transport: { max_early_data: 2048 },
    },
  });
  const { config } = buildCoreConfig({ inbounds: [ib], settings, secrets, paths });
  const out = config.inbounds[0];
  assert.equal(out.tcp_fast_open, true);
  assert.equal(out.tcp_multi_path, true);
  assert.equal(out.udp_timeout, '5m');
  assert.equal(out.tls.min_version, '1.3');
  assert.equal(out.tls.reality.max_time_difference, '1m');
  assert.equal(out.tls.reality.private_key, 'cHJpdmF0ZQ');
  assert.equal(out.type, 'vless');
  assert.equal(out.users[0].name, 'user@node');
});

test('advanced cannot replace identity fields', () => {
  const ib = inbound({ advanced: { tag: 'hacked', type: 'shadowsocks', listen_port: 1, listen: '1.2.3.4', users: [] } });
  const { config } = buildCoreConfig({ inbounds: [ib], settings, secrets, paths });
  const out = config.inbounds[0];
  assert.equal(out.tag, 'vless-443-1');
  assert.equal(out.type, 'vless');
  assert.equal(out.listen_port, 443);
  assert.equal(out.listen, '::');
  assert.equal(out.users.length, 1);
});

test('extra root config merges dns/route and keeps panel fields', () => {
  const custom = {
    ...settings,
    core: {
      ...settings.core,
      clashMode: 'global',
      extraConfig: {
        dns: { servers: [{ type: 'tls', tag: 'dns-google', server: '8.8.8.8' }] },
        route: { rules: [{ action: 'reject', domain_suffix: ['.ads.example.com'] }] },
        inbounds: [{ type: 'direct', tag: 'evil' }],
        log: { level: 'debug' },
      },
    },
  };
  const { config } = buildCoreConfig({ inbounds: [inbound()], settings: custom, secrets, paths });
  assert.equal(config.dns.servers[0].server, '8.8.8.8');
  assert.equal(config.route.rules.length, 1);
  assert.equal(config.route.final, 'direct');
  assert.equal(config.inbounds.length, 1);
  assert.equal(config.inbounds[0].type, 'vless');
  assert.equal(config.log.level, 'info');
  assert.equal(config.experimental.clash_api.default_mode, 'global');
  assert.equal(config.experimental.clash_api.secret, 'test-clash-secret');
});

test('routing outbounds and rules are generated', () => {
  const custom = {
    ...settings,
    routing: {
      final: 'upstream',
      outbounds: [{ type: 'socks', tag: 'upstream', server: '127.0.0.1', server_port: 1080, version: '5' }],
      rules: [
        { domain_suffix: ['.example.com'], action: 'route', outbound: 'upstream' },
        { ip_cidr: ['203.0.113.0/24'], action: 'reject' },
      ],
    },
  };
  const { config } = buildCoreConfig({ inbounds: [inbound()], settings: custom, secrets, paths, v2rayApi: true });
  assert.deepEqual(config.outbounds.map((o) => o.tag), ['direct', 'block', 'upstream']);
  assert.equal(config.route.final, 'upstream');
  assert.equal(config.route.rules.length, 2);
  assert.equal(config.route.rules[0].outbound, 'upstream');
  assert.deepEqual(config.experimental.v2ray_api.stats.outbounds, ['direct', 'block', 'upstream']);
});

test('extra route rules append to structured routing rules', () => {
  const custom = {
    ...settings,
    routing: { final: 'direct', outbounds: [], rules: [{ domain_suffix: ['.one.example'], action: 'reject' }] },
    core: { ...settings.core, extraConfig: { route: { rules: [{ domain_keyword: ['two'], action: 'reject' }] } } },
  };
  const { config } = buildCoreConfig({ inbounds: [inbound()], settings: custom, secrets, paths });
  assert.equal(config.route.rules.length, 2);
  assert.equal(config.route.rules[0].domain_suffix[0], '.one.example');
  assert.equal(config.route.rules[1].domain_keyword[0], 'two');
});

test('direct outbound can bind a source IP', () => {
  const custom = {
    ...settings,
    routing: { final: 'direct', outbounds: [], rules: [], direct: { inet4: '203.0.113.10', inet6: '2001:db8::1' } },
  };
  const { config } = buildCoreConfig({ inbounds: [inbound()], settings: custom, secrets, paths });
  assert.equal(config.outbounds[0].tag, 'direct');
  assert.equal(config.outbounds[0].inet4_bind_address, '203.0.113.10');
  assert.equal(config.outbounds[0].inet6_bind_address, '2001:db8::1');
});

test('custom DNS enables upstream resolution and hijack-dns', () => {
  const custom = {
    ...settings,
    dns: { enabled: true, servers: ['1.1.1.1', 'https://dns.google/dns-query'], hijack: true, strategy: 'prefer_ipv4' },
  };
  const { config } = buildCoreConfig({ inbounds: [inbound()], settings: custom, secrets, paths });
  assert.equal(config.dns.servers[0].type, 'udp');
  assert.equal(config.dns.servers[0].server, '1.1.1.1');
  assert.equal(config.dns.servers[1].type, 'https');
  assert.equal(config.dns.servers[1].domain_resolver, 'orbit-dns-1');
  assert.equal(config.dns.final, 'orbit-dns-1');
  assert.equal(config.route.default_domain_resolver.server, 'orbit-dns-1');
  assert.deepEqual(config.route.rules[0], { protocol: 'dns', action: 'hijack-dns' });
});

test('custom DNS disabled leaves DNS untouched', () => {
  const { config } = buildCoreConfig({ inbounds: [inbound()], settings, secrets, paths });
  assert.equal(config.dns, undefined);
  assert.equal(config.route.default_domain_resolver, undefined);
});

test('normalizeInboundInput validates and generates defaults', () => {
  const norm = normalizeInboundInput({ protocol: 'vless', remark: 'x', port: 8443, tls: { mode: 'none' }, transport: { type: 'ws', path: '/ws' }, options: { flow: '' } });
  assert.equal(norm.port, 8443);
  assert.equal(norm.listen, '::');
  assert.equal(norm.transport.path, '/ws');
  assert.throws(() => normalizeInboundInput({ protocol: 'nope', remark: 'x', port: 1 }), /协议/);
  assert.throws(() => normalizeInboundInput({ protocol: 'trojan', remark: 'x', port: 443, tls: { mode: 'none' } }), /TLS/);
  assert.throws(() => normalizeInboundInput({ protocol: 'vless', remark: 'x', port: 443, tls: { mode: 'reality' } }), /SNI/);
});

test('reality keypair is a valid x25519 pair', () => {
  const pair = generateRealityKeypair();
  assert.equal(Buffer.from(pair.privateKey, 'base64url').length, 32);
  assert.equal(Buffer.from(pair.publicKey, 'base64url').length, 32);
});

test('clientIsActive handles expiry and quota', () => {
  assert.equal(clientIsActive(client()), true);
  assert.equal(clientIsActive(client({ enabled: false })), false);
  assert.equal(clientIsActive(client({ expiresAt: Date.now() - 1 })), false);
  assert.equal(clientIsActive(client({ quotaBytes: 10, usedUp: 10 })), false);
  assert.equal(clientIsActive(client({ quotaBytes: 10, usedUp: 9 })), true);
});
