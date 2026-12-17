import test from 'node:test';
import assert from 'node:assert/strict';
import { stringifyYaml } from '../src/core/yaml.mjs';
import {
  formatHostForUri,
  ipFamily,
  isUsableIpv6,
  parseEndpointSpec,
  resolveEndpoints,
} from '../src/domain/endpoints.mjs';
import { buildInfoNodes, renderNodeName } from '../src/domain/naming.mjs';
import {
  buildClashConfig,
  buildClashProxy,
  buildLink,
  buildOutbound,
  buildSingboxClientConfig,
  buildSurgeProxy,
} from '../src/core/links.mjs';
import {
  base64Subscription,
  buildBundle,
  clashYaml,
  detectFormat,
  singboxJson,
  surgeConf,
} from '../src/core/subscription.mjs';
import { normalizeInboundInput } from '../src/core/config.mjs';

const baseClient = {
  id: 1,
  inboundId: 1,
  name: 'Alice',
  email: 'alice@node',
  uuid: '11111111-1111-4111-8111-111111111111',
  password: 'dXNlcktleTEyMzQ1Njc4OTA=',
  flow: '',
  subToken: 'tok_alice_12345678',
  enabled: true,
  account: {
    token: 'tok_alice_12345678',
    name: 'Alice',
    quotaBytes: 10 * 1024 ** 3,
    usedUp: 1024 ** 3,
    usedDown: 2 * 1024 ** 3,
    expiresAt: Date.now() + 10 * 86400_000,
    enabled: true,
    autoDisabled: false,
    disabledReason: null,
  },
};

function makeInbound(overrides = {}) {
  return {
    id: 1,
    tag: 'vless-443-1',
    remark: '香港',
    protocol: 'vless',
    listen: '::',
    port: 443,
    enabled: true,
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

test('yaml: serializes nested objects, object arrays, and quotes IPv6 safely', () => {
  const doc = {
    ipv6: true,
    proxies: [
      { name: 'HK · IPv6', type: 'vless', server: '2001:db8::1', port: 443, 'reality-opts': { 'public-key': 'abc', 'short-id': '0123' } },
      { name: 'yes', type: 'ss', server: '::1', port: 8388 },
    ],
    dns: { enable: true, nameserver: ['https://1.1.1.1/dns-query'] },
  };
  const out = stringifyYaml(doc);
  assert.match(out, /^ipv6: true/m);
  assert.match(out, /server: "2001:db8::1"/);
  assert.match(out, /server: "::1"/);
  assert.match(out, /name: "yes"/);
  assert.match(out, /short-id: "0123"/);
  assert.doesNotMatch(out, /- \{\}/);
});

test('endpoints: parses IPv4, IPv6, bracketed IPv6+port, and labels', () => {
  assert.equal(ipFamily('1.2.3.4'), 'ipv4');
  assert.equal(ipFamily('2001:db8::1'), 'ipv6');
  assert.equal(ipFamily('[2001:db8::1]'), 'ipv6');
  assert.equal(ipFamily('node.example.com'), 'domain');
  assert.equal(formatHostForUri('2001:db8::1'), '[2001:db8::1]');
  assert.equal(formatHostForUri('[2001:db8::1]'), '[2001:db8::1]');

  assert.deepEqual(parseEndpointSpec('[2001:db8::1]:8443|IPv6直连', 443), {
    host: '2001:db8::1', port: 8443, label: 'IPv6直连', family: 'ipv6',
  });
  assert.deepEqual(parseEndpointSpec('2001:db8::2', 443), {
    host: '2001:db8::2', port: 443, label: '', family: 'ipv6',
  });
  assert.deepEqual(parseEndpointSpec('1.2.3.4:9443#电信', 443), {
    host: '1.2.3.4', port: 9443, label: '电信', family: 'ipv4',
  });

  assert.equal(isUsableIpv6('2400:3200::1'), true);
  assert.equal(isUsableIpv6('fe80::1'), false);
  assert.equal(isUsableIpv6('::1'), false);
});

test('endpoints: dual-stack resolution respects listen family and ipv6 toggle', () => {
  const settings = {
    sub: {
      ipv6: true,
      hosts: [
        { host: '203.0.113.10', label: '主线' },
        { host: '2001:db8::10', label: 'IPv6' },
      ],
    },
  };
  const dualInbound = makeInbound({ listen: '::' });
  const both = resolveEndpoints(dualInbound, settings);
  assert.equal(both.length, 2);
  assert.equal(both[0].family, 'ipv4');
  assert.equal(both[1].family, 'ipv6');

  // IPv4-only listen skips global IPv6 endpoint automatically
  const v4Only = makeInbound({ listen: '0.0.0.0' });
  const onlyV4 = resolveEndpoints(v4Only, settings);
  assert.equal(onlyV4.length, 1);
  assert.equal(onlyV4[0].family, 'ipv4');

  // includeIpv6=false filters out IPv6
  const noV6 = resolveEndpoints(dualInbound, settings, { includeIpv6: false });
  assert.equal(noV6.length, 1);
  assert.equal(noV6[0].family, 'ipv4');

  // Comma-separated externalHost overrides global hosts
  const explicit = makeInbound({ listen: '0.0.0.0', externalHost: 'cdn.example.com, [2001:db8::99]:8443|V6' });
  const expEps = resolveEndpoints(explicit, settings);
  assert.equal(expEps.length, 2);
  assert.equal(expEps[1].host, '2001:db8::99');
  assert.equal(expEps[1].port, 8443);
  assert.equal(expEps[1].label, 'V6');
});

test('naming: renders rich names without dangling separators and appends dual-stack tags', () => {
  const reality = makeInbound();
  assert.equal(
    renderNodeName({ inbound: reality, endpoint: { host: '1.2.3.4', family: 'ipv4', label: '' }, multiEndpoint: true }),
    '香港 · VLESS · Reality · IPv4',
  );
  assert.equal(
    renderNodeName({ inbound: reality, endpoint: { host: '2001:db8::1', family: 'ipv6', label: '' }, multiEndpoint: true }),
    '香港 · VLESS · Reality · IPv6',
  );
  const ss = makeInbound({ remark: '新加坡', protocol: 'shadowsocks', tls: { mode: 'none' }, transport: { type: 'tcp' } });
  assert.equal(
    renderNodeName({ inbound: ss, endpoint: { host: 'sg.example.com', family: 'domain', label: '' }, multiEndpoint: false }),
    '新加坡 · SS2022',
  );
});

test('links: all 7 protocols format IPv6 addresses properly', () => {
  const settings = { sub: { host: '2001:db8::1', ipv6: true } };
  const protocols = [
    makeInbound({ protocol: 'vless' }),
    makeInbound({ protocol: 'vmess', tls: { mode: 'tls', serverName: 'vm.example.com' }, transport: { type: 'ws', path: '/vm' }, options: {} }),
    makeInbound({ protocol: 'trojan', tls: { mode: 'tls', serverName: 'tr.example.com' }, transport: { type: 'httpupgrade', path: '/hu', host: 'tr.example.com' }, options: {} }),
    makeInbound({ protocol: 'shadowsocks', tls: { mode: 'none' }, transport: { type: 'tcp' }, options: { method: '2022-blake3-aes-128-gcm', serverKey: 'c2VydmVyS2V5MTIzNDU2Nzg=' } }),
    makeInbound({ protocol: 'hysteria2', tls: { mode: 'tls', serverName: 'hy.example.com' }, transport: { type: 'quic' }, options: { obfs: { type: 'salamander', password: 'pw' } } }),
    makeInbound({ protocol: 'tuic', tls: { mode: 'tls', serverName: 'tu.example.com' }, transport: { type: 'quic' }, options: { congestionControl: 'bbr' } }),
    makeInbound({ protocol: 'anytls', tls: { mode: 'tls', serverName: 'any.example.com' }, transport: { type: 'tcp' }, options: {} }),
  ];

  for (const ib of protocols) {
    const link = buildLink(ib, baseClient, settings);
    if (ib.protocol === 'vmess') {
      const json = JSON.parse(Buffer.from(link.slice(8), 'base64').toString('utf8'));
      assert.equal(json.add, '2001:db8::1');
    } else {
      assert.match(link, /@\[2001:db8::1\]:443/, `${ib.protocol} link must bracket IPv6: ${link}`);
    }
    const clash = buildClashProxy(ib, baseClient, settings, `node-${ib.protocol}`);
    assert.equal(clash.server, '2001:db8::1');
    const out = buildOutbound(ib, baseClient, settings, `node-${ib.protocol}`);
    assert.equal(out.server, '2001:db8::1');
  }
});

test('clash: httpupgrade uses Mihomo ws + v2ray-http-upgrade and excludes info nodes from url-test', () => {
  const settings = { sub: { host: 'cdn.example.com, 2001:db8::1', ipv6: true, infoNodes: true }, panel: { title: 'Orbit' } };
  const ib = makeInbound({
    protocol: 'vless',
    tls: { mode: 'tls', serverName: 'cdn.example.com' },
    transport: { type: 'httpupgrade', path: '/up', host: 'cdn.example.com' },
    options: {},
  });
  const map = new Map([[ib.id, ib]]);
  const entries = buildBundle([baseClient], map, settings);
  assert.equal(entries.length, 2); // domain + IPv6
  assert.equal(entries[0].clash.network, 'ws');
  assert.equal(entries[0].clash['ws-opts']['v2ray-http-upgrade'], true);
  assert.equal(entries[0].clash['http-opts'], undefined);

  const yaml = clashYaml(entries);
  assert.match(yaml, /ipv6: true/);
  assert.match(yaml, /v2ray-http-upgrade: true/);
  assert.match(yaml, /server: "2001:db8::1"/);
  assert.match(yaml, /type: url-test/);
  assert.match(yaml, /剩余流量/);
  // Info nodes must NOT appear inside the url-test group
  const urlTestSection = yaml.split('type: url-test')[1].split('type: fallback')[0];
  assert.doesNotMatch(urlTestSection, /剩余流量|到期时间/);

  // Surge config also renders cleanly
  const surge = surgeConf(entries);
  assert.match(surge, /ipv6 = true/);
  assert.match(surge, /\[Proxy Group\]/);
});

test('subscription: inactive/expired account yields clear status info nodes and zero real proxies (fixes A3)', () => {
  const settings = { sub: { host: 'node.example.com', ipv6: true, infoNodes: true }, panel: { title: 'Orbit' } };
  const expiredClient = {
    ...baseClient,
    account: { ...baseClient.account, enabled: false, autoDisabled: true, disabledReason: 'expired', expiresAt: Date.now() - 86400_000 },
  };
  const map = new Map([[1, makeInbound()]]);
  const entries = buildBundle([expiredClient], map, settings, { filterActive: true });
  assert.equal(entries.length, 0);
  assert.ok(entries.infoEntries.length >= 2);
  assert.match(entries.infoEntries[0].name, /已过期/);

  const b64 = Buffer.from(base64Subscription(entries), 'base64').toString('utf8');
  assert.match(decodeURIComponent(b64), /已过期/);
  const sb = singboxJson(entries);
  assert.equal(sb.route.final, 'direct');
});

test('subscription: detectFormat recognizes major clients by User-Agent', () => {
  assert.equal(detectFormat({ userAgent: 'ClashVerge/2.1.0' }), 'clash');
  assert.equal(detectFormat({ userAgent: 'mihomo/1.19.0' }), 'clash');
  assert.equal(detectFormat({ userAgent: 'FlClash/0.8' }), 'clash');
  assert.equal(detectFormat({ userAgent: 'Stash/2.6' }), 'clash');
  assert.equal(detectFormat({ userAgent: 'SFA/1.12.0 (sing-box)' }), 'singbox');
  assert.equal(detectFormat({ userAgent: 'HiddifyNext/2.5' }), 'singbox');
  assert.equal(detectFormat({ userAgent: 'Surge iOS/5.8' }), 'surge');
  assert.equal(detectFormat({ userAgent: 'Shadowrocket/2.2' }), 'base64');
  assert.equal(detectFormat({ userAgent: 'v2rayN/7.0' }), 'base64');
  // Explicit path/query overrides UA
  assert.equal(detectFormat({ userAgent: 'ClashVerge/2.1.0', pathFormat: 'singbox' }), 'singbox');
  assert.equal(detectFormat({ userAgent: 'ClashVerge/2.1.0', queryFormat: 'plain' }), 'plain');
});

test('S11 regression: editing hysteria2/tuic inbound with legacy tcp transport succeeds', () => {
  const legacyHy2 = {
    protocol: 'hysteria2',
    remark: 'Hy2',
    listen: '::',
    port: 443,
    enabled: true,
    tls: { mode: 'tls', serverName: 'hy.example.com', certificatePath: '/tmp/c.pem', keyPath: '/tmp/k.pem' },
    transport: { type: 'tcp' }, // legacy bad row stored by v1.1!
    options: { upMbps: 0, downMbps: 0 },
  };
  const norm = normalizeInboundInput({ remark: 'Hy2 Updated' }, legacyHy2);
  assert.equal(norm.transport.type, 'quic');
  assert.equal(norm.remark, 'Hy2 Updated');
});
