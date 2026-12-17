import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildClashConfig,
  buildClashProxy,
  buildLink,
  buildOutbound,
  buildSingboxClientConfig,
} from '../src/core/links.mjs';
import { buildBundle, subscriptionHeaders } from '../src/core/subscription.mjs';

const settings = { sub: { host: 'node.example.com' }, panel: { title: 'Orbit Panel' }, core: {} };
const baseClient = {
  id: 1,
  inboundId: 1,
  name: 'Alice',
  email: 'alice@node',
  uuid: '11111111-1111-4111-8111-111111111111',
  password: 'secret-pass',
  flow: '',
  enabled: true,
  quotaBytes: 1024 ** 3,
  usedUp: 100,
  usedDown: 200,
  expiresAt: Date.now() + 86400000,
};

function inbound(overrides = {}) {
  return {
    id: 1,
    tag: 'vless-443-1',
    remark: '香港',
    protocol: 'vless',
    listen: '::',
    port: 443,
    externalHost: null,
    externalPort: null,
    tls: {
      mode: 'reality',
      serverName: 'www.microsoft.com',
      alpn: ['h2', 'http/1.1'],
      reality: { publicKey: 'PUBKEY', shortIds: ['abcd1234'], handshakeServer: 'www.microsoft.com', handshakePort: 443, privateKey: 'PRIV' },
    },
    transport: { type: 'tcp' },
    options: { flow: 'xtls-rprx-vision' },
    ...overrides,
  };
}

test('vless reality share link', () => {
  const link = buildLink(inbound(), baseClient, settings);
  assert.match(link, /^vless:\/\/11111111-1111-4111-8111-111111111111@node\.example\.com:443\?/);
  const url = new URL(link);
  assert.equal(url.searchParams.get('security'), 'reality');
  assert.equal(url.searchParams.get('pbk'), 'PUBKEY');
  assert.equal(url.searchParams.get('sid'), 'abcd1234');
  assert.equal(url.searchParams.get('flow'), 'xtls-rprx-vision');
  assert.equal(url.searchParams.get('type'), 'tcp');
});

test('external host and port override subscription domain', () => {
  const link = buildLink(inbound({ externalHost: 'cdn.example.net', externalPort: 8443 }), baseClient, settings);
  const url = new URL(link);
  assert.equal(url.hostname, 'cdn.example.net');
  assert.equal(url.port, '8443');
});

test('websocket transport appears in the link', () => {
  const link = buildLink(inbound({ tls: { mode: 'tls', serverName: 'cdn.example.com' }, transport: { type: 'ws', path: '/ws', host: 'cdn.example.com' }, options: {} }), baseClient, settings);
  const url = new URL(link);
  assert.equal(url.searchParams.get('type'), 'ws');
  assert.equal(url.searchParams.get('path'), '/ws');
  assert.equal(url.searchParams.get('host'), 'cdn.example.com');
  assert.equal(url.searchParams.get('security'), 'tls');
});

test('shadowsocks 2022 link follows SIP022 percent-encoded userinfo', () => {
  const ib = inbound({
    protocol: 'shadowsocks', tls: { mode: 'none' }, transport: { type: 'tcp' },
    options: { method: '2022-blake3-aes-128-gcm', serverKey: 'c2VydmVyS2V5MTIzNDU2Nzg=' },
  });
  const link = buildLink(ib, { ...baseClient, password: 'dXNlcktleTEyMzQ1Njc4OTA=' }, settings);
  assert.match(link, /^ss:\/\//);
  const auth = link.slice(5).split('#')[0].split('@')[0];
  const payload = decodeURIComponent(auth);
  assert.equal(payload, '2022-blake3-aes-128-gcm:c2VydmVyS2V5MTIzNDU2Nzg=:dXNlcktleTEyMzQ1Njc4OTA=');
});

test('vmess link is base64 JSON', () => {
  const link = buildLink(inbound({ protocol: 'vmess', tls: { mode: 'none' }, transport: { type: 'ws', path: '/vm' }, options: {} }), baseClient, settings);
  assert.match(link, /^vmess:\/\//);
  const json = JSON.parse(Buffer.from(link.slice(8), 'base64').toString('utf8'));
  assert.equal(json.add, 'node.example.com');
  assert.equal(json.id, baseClient.uuid);
  assert.equal(json.net, 'ws');
  assert.equal(json.path, '/vm');
});

test('hysteria2, tuic and anytls links', () => {
  const hy2 = buildLink(inbound({ protocol: 'hysteria2', tls: { mode: 'tls', serverName: 'hy.example.com' }, options: { obfs: { type: 'salamander', password: 'obfs' } } }), baseClient, settings);
  assert.match(hy2, /^hysteria2:\/\/secret-pass@node\.example\.com:443\?/);
  assert.match(hy2, /obfs-password=obfs/);

  const tuic = buildLink(inbound({ protocol: 'tuic', tls: { mode: 'tls', serverName: 'tuic.example.com' }, options: { congestionControl: 'bbr' } }), baseClient, settings);
  assert.match(tuic, /^tuic:\/\/11111111-1111-4111-8111-111111111111:secret-pass@/);

  const anytls = buildLink(inbound({ protocol: 'anytls', tls: { mode: 'tls', serverName: 'any.example.com' }, options: {} }), baseClient, settings);
  assert.match(anytls, /^anytls:\/\/secret-pass@/);
});

test('sing-box outbound carries transport before TLS', () => {
  const out = buildOutbound(inbound({ tls: { mode: 'none' }, transport: { type: 'ws', path: '/ws' }, options: {} }), baseClient, settings, 'node');
  assert.equal(out.type, 'vless');
  assert.deepEqual(out.transport, { type: 'ws', path: '/ws' });
  assert.equal(out.tls, undefined);
});

test('sing-box outbound reality fields', () => {
  const out = buildOutbound(inbound(), baseClient, settings, 'node');
  assert.equal(out.tls.enabled, true);
  assert.equal(out.tls.reality.public_key, 'PUBKEY');
  assert.equal(out.tls.utls.fingerprint, 'chrome');
});

test('clash yaml is generated with proxies and groups', () => {
  const proxy = buildClashProxy(inbound(), baseClient, settings, '香港');
  const yaml = buildClashConfig([proxy]);
  assert.match(yaml, /proxies:/);
  assert.match(yaml, /type: vless/);
  assert.match(yaml, /reality-opts:/);
  assert.match(yaml, /proxy-groups:/);
  assert.match(yaml, /MATCH,Orbit/);
  assert.match(yaml, /'香港'|"香港"|香港/);
});

test('bundle and subscription headers aggregate quota', () => {
  const map = new Map([[1, inbound()]]);
  const entries = buildBundle([baseClient], map, settings);
  assert.equal(entries.length, 1);
  assert.match(entries[0].link, /^vless:\/\//);
  const headers = subscriptionHeaders([baseClient], settings);
  assert.match(headers['subscription-userinfo'], /upload=100; download=200; total=1073741824; expire=\d+/);
  assert.match(headers['profile-title'], /^base64:/);
});

test('sing-box client config routes through selector group with direct fallback', () => {
  const out = buildOutbound(inbound(), baseClient, settings, '香港');
  const cfg = buildSingboxClientConfig([out], { mixedPort: 2080 });
  assert.equal(cfg.inbounds[0].listen_port, 2080);
  assert.equal(cfg.route.final, 'Orbit');
  assert.equal(cfg.outbounds[0].type, 'selector');
  assert.equal(cfg.outbounds[0].default, '香港');
  assert.equal(cfg.outbounds.at(-1).type, 'direct');
});

test('clash proxy preserves tls.insecure across tuic, hy2, trojan, anytls', () => {
  for (const protocol of ['tuic', 'hysteria2', 'trojan', 'anytls']) {
    const ib = inbound({
      protocol,
      tls: { mode: 'tls', serverName: 'self.example.com', insecure: true },
      transport: { type: protocol === 'tuic' || protocol === 'hysteria2' ? 'quic' : 'tcp' },
      options: protocol === 'tuic' ? { congestionControl: 'bbr' } : {},
    });
    const p = buildClashProxy(ib, baseClient, settings, `node-${protocol}`);
    assert.equal(p['skip-cert-verify'], true, `${protocol} must preserve skip-cert-verify: true`);
  }
});
