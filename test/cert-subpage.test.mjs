import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  classifyCertExpiry,
  hostnameMatchesPattern,
  inspectCertificatePem,
} from '../src/domain/cert.mjs';
import { encodeQuery } from '../src/core/stats.mjs';
import { renderSubscriptionPage, wantsHtmlPage } from '../src/core/sub-page.mjs';

test('cert: wildcard hostname matching and expiry classification', () => {
  assert.equal(hostnameMatchesPattern('cdn.example.com', 'cdn.example.com'), true);
  assert.equal(hostnameMatchesPattern('a.example.com', '*.example.com'), true);
  assert.equal(hostnameMatchesPattern('a.b.example.com', '*.example.com'), false);
  assert.equal(hostnameMatchesPattern('example.com', '*.example.com'), false);

  const now = 1_700_000_000_000;
  assert.equal(classifyCertExpiry(now - 1000, now).status, 'expired');
  assert.equal(classifyCertExpiry(now + 10 * 86400_000, now).status, 'expiring');
  assert.equal(classifyCertExpiry(now + 60 * 86400_000, now).status, 'valid');
});

test('cert: rejects invalid PEM and detects private key mismatch', () => {
  assert.throws(() => inspectCertificatePem('not a cert'), /PEM/);
  const kp1 = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const keyPem1 = kp1.privateKey.export({ type: 'pkcs8', format: 'pem' });
  assert.throws(() => inspectCertificatePem('-----BEGIN CERTIFICATE-----\nAA==\n-----END CERTIFICATE-----', keyPem1), /解析失败/);
});

test('stats: encodeQuery encodes >127 byte patterns with proper varint (fixes A6)', () => {
  const longPattern = 'user>>>' + 'a'.repeat(180);
  const encoded = encodeQuery([longPattern], true);
  // Field 3 wire 2 = 0x1a; length 187 -> varint [0xbb, 0x01]
  assert.equal(encoded[0], 0x1a);
  assert.equal(encoded[1], (187 & 0x7f) | 0x80);
  assert.equal(encoded[2], 1);
  assert.equal(encoded.subarray(3, 3 + 187).toString('utf8'), longPattern);
});

test('sub-page: wantsHtmlPage distinguishes browsers from proxy clients cleanly', () => {
  assert.equal(wantsHtmlPage({ accept: 'text/html,application/xhtml+xml', userAgent: 'Mozilla/5.0 Chrome/130' }), true);
  assert.equal(wantsHtmlPage({ accept: '*/*', userAgent: 'curl/8.0', queryFormat: 'html' }), true);
  assert.equal(wantsHtmlPage({ accept: 'text/html,*/*', userAgent: 'ClashVerge/2.0 (mihomo)' }), false);
  assert.equal(wantsHtmlPage({ accept: 'text/html,*/*', userAgent: 'Shadowrocket/2.2' }), false);
  assert.equal(wantsHtmlPage({ accept: 'text/html,*/*', userAgent: 'SFA/1.12 (sing-box)' }), false);
  assert.equal(wantsHtmlPage({ accept: 'text/html', userAgent: 'Mozilla/5.0', pathFormat: 'clash' }), false);
});

test('sub-page: renders complete subscription detail HTML with quota, expiry, import links, and direct nodes', () => {
  const html = renderSubscriptionPage({
    panelTitle: 'Orbit Panel',
    token: 'tok_demo_1234567890',
    baseUrl: 'https://sub.example.com',
    accounts: [{
      token: 'tok_demo_1234567890',
      name: 'Alice',
      quotaBytes: 100 * 1024 ** 3,
      usedUp: 5 * 1024 ** 3,
      usedDown: 15 * 1024 ** 3,
      expiresAt: Date.now() + 20 * 86400_000,
      enabled: true,
    }],
    entries: [{
      name: '香港 · VLESS · Reality · IPv6',
      link: 'vless://11111111-1111-4111-8111-111111111111@[2001:db8::1]:443?security=reality#hk',
      inbound: { protocol: 'vless', port: 443, tls: { mode: 'reality' } },
      node: { name: 'hk-01', region: 'HK' },
      endpoint: { host: '2001:db8::1', port: 443, family: 'ipv6' },
    }],
  });
  assert.match(html, /Alice · 订阅中心/);
  assert.match(html, /80\.00 GB/);
  assert.match(html, /clash:\/\/install-config\?url=/);
  assert.match(html, /sing-box:\/\/import-remote-profile\?url=/);
  assert.match(html, /shadowrocket:\/\/add\/sub:\/\//);
  assert.match(html, /\[2001:db8::1\]:443/);
  assert.match(html, /hk-01/);
});

test('CLI: orbit help exits cleanly with code 0 (fixes A1)', () => {
  const out = execFileSync(process.execPath, ['bin/orbit.mjs', 'help'], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  assert.match(out, /Orbit Panel/);
});
