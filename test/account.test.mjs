import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  ACCOUNT_STATUS,
  accountIsActive,
  accountStatus,
  accountUsed,
  aggregateUserinfo,
  clientIsActive,
  deriveAccountFromRows,
  isExpired,
  isOverQuota,
  remainingBytes,
  usagePercent,
  userinfoHeader,
} from '../src/domain/account.mjs';
import { Store } from '../src/store.mjs';
import { aggregateQuota, subscriptionHeaders } from '../src/core/subscription.mjs';
import { buildCoreConfig } from '../src/core/config.mjs';
import { StatsService } from '../src/core/stats.mjs';
import { SettingsService } from '../src/settings.mjs';
import { loadConfig } from '../src/config.mjs';

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-acc-'));
  const store = new Store(path.join(dir, 'test.db'));
  return {
    store,
    dir,
    cleanup: () => {
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

test('domain: account status, remaining bytes, and active checks', () => {
  const t = 1_700_000_000_000;
  const active = { token: 't1', quotaBytes: 1000, usedUp: 200, usedDown: 300, expiresAt: t + 60000, enabled: true };
  assert.equal(accountUsed(active), 500);
  assert.equal(remainingBytes(active), 500);
  assert.equal(usagePercent(active), 50);
  assert.equal(accountStatus(active, t), ACCOUNT_STATUS.ACTIVE);
  assert.equal(accountIsActive(active, t), true);
  assert.equal(clientIsActive({ enabled: true, account: active }, t), true);
  assert.equal(clientIsActive({ enabled: false, account: active }, t), false);

  const over = { ...active, usedDown: 800 };
  assert.equal(remainingBytes(over), 0);
  assert.equal(isOverQuota(over), true);
  assert.equal(accountStatus(over, t), ACCOUNT_STATUS.QUOTA);
  assert.equal(clientIsActive({ enabled: true, account: over }, t), false);

  const expired = { ...active, expiresAt: t - 1 };
  assert.equal(isExpired(expired, t), true);
  assert.equal(accountStatus(expired, t), ACCOUNT_STATUS.EXPIRED);

  const autoQuota = { ...active, enabled: false, autoDisabled: true, disabledReason: 'quota' };
  assert.equal(accountStatus(autoQuota, t), ACCOUNT_STATUS.QUOTA);

  const manualDisabled = { ...active, enabled: false, autoDisabled: false, disabledReason: null };
  assert.equal(accountStatus(manualDisabled, t), ACCOUNT_STATUS.DISABLED);

  const unlimited = { token: 't2', quotaBytes: 0, usedUp: 999999, usedDown: 0, expiresAt: null, enabled: true };
  assert.equal(remainingBytes(unlimited), null);
  assert.equal(usagePercent(unlimited), 0);
  assert.equal(accountStatus(unlimited, t), ACCOUNT_STATUS.ACTIVE);
});

test('domain: aggregateUserinfo deduplicates by account token and handles custom groups', () => {
  const accA = { token: 'a', quotaBytes: 1000, usedUp: 100, usedDown: 200, expiresAt: 1_800_000_000_000 };
  const accB = { token: 'b', quotaBytes: 2000, usedUp: 50, usedDown: 150, expiresAt: 1_750_000_000_000 };
  const accUnlim = { token: 'c', quotaBytes: 0, usedUp: 10, usedDown: 20, expiresAt: null };

  // Same account passed twice (e.g. 2 nodes) must NOT double quota or usage
  const single = aggregateUserinfo([accA, accA]);
  assert.deepEqual(single, { upload: 100, download: 200, total: 1000, expire: 1_800_000_000 });
  assert.equal(userinfoHeader(single), 'upload=100; download=200; total=1000; expire=1800000000');

  // Two limited accounts in one custom group sum quotas and take earliest expiry
  const two = aggregateUserinfo([accA, accB]);
  assert.deepEqual(two, { upload: 150, download: 350, total: 3000, expire: 1_750_000_000 });

  // Mixing limited and unlimited returns total=0 (unlimited)
  const mixed = aggregateUserinfo([accA, accUnlim]);
  assert.deepEqual(mixed, { upload: 110, download: 220, total: 0, expire: 1_800_000_000 });
});

test('domain: deriveAccountFromRows migrates v1.1 multi-node rows cleanly', () => {
  const t = 1_700_000_000_000;
  const acc = deriveAccountFromRows([
    { id: 2, sub_token: 'tok', name: 'Bob', quota_bytes: 1024, expires_at: t + 50000, enabled: 1, auto_disabled: 0, created_at: 200 },
    { id: 1, sub_token: 'tok', name: 'Bob', quota_bytes: 2048, expires_at: t + 10000, enabled: 1, auto_disabled: 0, created_at: 100 },
  ], t);
  assert.equal(acc.token, 'tok');
  assert.equal(acc.quotaBytes, 2048);
  assert.equal(acc.expiresAt, t + 10000);
  assert.equal(acc.enabled, true);
  assert.equal(acc.createdAt, 100);

  // Auto-disabled expired rows infer disabledReason='expired'
  const exp = deriveAccountFromRows([
    { id: 1, sub_token: 'tok2', name: 'Old', quota_bytes: 1024, expires_at: t - 5000, enabled: 0, auto_disabled: 1 },
  ], t);
  assert.equal(exp.enabled, false);
  assert.equal(exp.autoDisabled, true);
  assert.equal(exp.disabledReason, 'expired');
});

test('store: multi-node account shares one quota across nodes (fixes N*quota bug)', () => {
  const { store, cleanup } = tempStore();
  try {
    const ib1 = store.createInbound({ tag: 'vless-1', remark: 'HK', protocol: 'vless', port: 14431, enabled: true, options: {}, tls: { mode: 'none' }, transport: { type: 'tcp' } });
    const ib2 = store.createInbound({ tag: 'vless-2', remark: 'JP', protocol: 'vless', port: 14432, enabled: true, options: {}, tls: { mode: 'none' }, transport: { type: 'tcp' } });
    const token = 'shared_token_12345678';
    const c1 = store.createClient({ inboundId: ib1.id, name: 'Alice', email: 'alice1@node', uuid: '11111111-1111-4111-8111-111111111111', subToken: token, quotaBytes: 1000 });
    const c2 = store.createClient({ inboundId: ib2.id, name: 'Alice', email: 'alice2@node', uuid: '11111111-1111-4111-8111-111111111111', subToken: token, quotaBytes: 1000 });

    // Traffic split across two nodes: 400 + 600 = 1000 == account quota
    store.addTraffic(c1.id, 100, 300, '2026-12-09');
    store.addTraffic(c2.id, 200, 400, '2026-12-09');

    const acc = store.getAccount(token);
    assert.equal(acc.quotaBytes, 1000);
    assert.equal(acc.usedUp, 300);
    assert.equal(acc.usedDown, 700);
    assert.equal(acc.nodeCount, 2);
    assert.equal(store.totals().quotaAllocated, 1000); // NOT 2000

    const members = store.listClientsByToken(token);
    // Subscription header reports total=1000 (NOT 2000) and combined up/down
    const q = aggregateQuota(members);
    assert.deepEqual(q, { upload: 300, download: 700, total: 1000, expire: 0 });
    const headers = subscriptionHeaders(members, { panel: { title: 'Orbit' }, sub: { intervalHours: 12 } });
    assert.equal(headers['subscription-userinfo'], 'upload=300; download=700; total=1000; expire=0');

    // Both nodes become inactive in core config once combined account usage hits quota
    const built = buildCoreConfig({
      inbounds: [
        { ...ib1, clients: store.listClientsByInbound(ib1.id) },
        { ...ib2, clients: store.listClientsByInbound(ib2.id) },
      ],
      settings: { core: { clashPort: 9090, v2rayPort: 9091 }, sub: {}, routing: {}, dns: {} },
      secrets: { clashSecret: 'secret' },
      paths: { core: '/tmp', certs: '/tmp' },
    });
    assert.equal(built.config.inbounds.length, 0);
    assert.equal(built.meta.skipped.length, 2);
  } finally {
    cleanup();
  }
});

test('store: monthly traffic reset re-enables quota-disabled accounts ONLY, never expired or manual', () => {
  const { store, cleanup } = tempStore();
  try {
    const ib = store.createInbound({ tag: 'vless-1', remark: 'HK', protocol: 'vless', port: 14431, enabled: true, options: {}, tls: { mode: 'none' }, transport: { type: 'tcp' } });
    const future = Date.now() + 86400_000 * 30;
    const past = Date.now() - 86400_000;

    const cQuota = store.createClient({ inboundId: ib.id, name: 'OverQuota', email: 'q@node', uuid: '11111111-1111-4111-8111-111111111111', subToken: 'tok_quota_12345678', quotaBytes: 100, expiresAt: future });
    const cExp = store.createClient({ inboundId: ib.id, name: 'Expired', email: 'e@node', uuid: '22222222-2222-4222-8222-222222222222', subToken: 'tok_exp_1234567890', quotaBytes: 100, expiresAt: past });
    const cManual = store.createClient({ inboundId: ib.id, name: 'Manual', email: 'm@node', uuid: '33333333-3333-4333-8333-333333333333', subToken: 'tok_man_1234567890', quotaBytes: 100, expiresAt: future });

    store.addTraffic(cQuota.id, 60, 60, '2026-12-09');
    store.updateAccount('tok_quota_12345678', { enabled: false, auto_disabled: true, disabled_reason: 'quota' });
    store.updateAccount('tok_exp_1234567890', { enabled: false, auto_disabled: true, disabled_reason: 'expired' });
    store.updateAccount('tok_man_1234567890', { enabled: false, auto_disabled: false, disabled_reason: null });

    store.resetAllTraffic(1);

    const aQuota = store.getAccount('tok_quota_12345678');
    const aExp = store.getAccount('tok_exp_1234567890');
    const aManual = store.getAccount('tok_man_1234567890');

    assert.equal(aQuota.enabled, true);
    assert.equal(aQuota.autoDisabled, false);
    assert.equal(aQuota.disabledReason, null);
    assert.equal(aQuota.usedUp + aQuota.usedDown, 0);

    // Expired & manually disabled accounts must remain disabled!
    assert.equal(aExp.enabled, false);
    assert.equal(aExp.disabledReason, 'expired');
    assert.equal(aManual.enabled, false);
    assert.equal(aManual.disabledReason, null);
  } finally {
    cleanup();
  }
});

test('store: restoring legacy v1.1 backup without accounts backfills accounts automatically', () => {
  const { store, cleanup } = tempStore();
  try {
    store.replaceAll({
      inbounds: [{ id: 1, tag: 'vless-1', remark: 'HK', protocol: 'vless', listen: '::', port: 443, enabled: 1, options: {}, tls: {}, transport: {}, advanced: {} }],
      clients: [
        { id: 1, inbound_id: 1, name: 'Legacy', email: 'legacy1@node', uuid: '11111111-1111-4111-8111-111111111111', sub_token: 'legacy_token_12345', quota_bytes: 5000, used_up: 100, used_down: 200, enabled: 1 },
      ],
    });
    const acc = store.getAccount('legacy_token_12345');
    assert.ok(acc);
    assert.equal(acc.name, 'Legacy');
    assert.equal(acc.quotaBytes, 5000);
    assert.equal(acc.usedUp, 100);
    assert.equal(acc.usedDown, 200);
  } finally {
    cleanup();
  }
});

test('store: renameAccountToken, mergeAccounts, resetAccountTraffic, and orphan pruning', () => {
  const { store, cleanup } = tempStore();
  try {
    const ib = store.createInbound({ tag: 'vless-1', remark: 'HK', protocol: 'vless', port: 14431, enabled: true, options: {}, tls: { mode: 'none' }, transport: { type: 'tcp' } });
    const c1 = store.createClient({ inboundId: ib.id, name: 'A', email: 'a@node', uuid: '11111111-1111-4111-8111-111111111111', subToken: 'tok_a_123456789012', quotaBytes: 500 });
    const c2 = store.createClient({ inboundId: ib.id, name: 'B', email: 'b@node', uuid: '22222222-2222-4222-8222-222222222222', subToken: 'tok_b_123456789012', quotaBytes: 800 });

    store.mergeAccounts(['tok_a_123456789012', 'tok_b_123456789012'], { name: 'Merged' });
    assert.equal(store.getAccount('tok_b_123456789012'), null);
    const merged = store.getAccount('tok_a_123456789012');
    assert.equal(merged.name, 'Merged');
    assert.equal(merged.nodeCount, 2);

    store.renameAccountToken('tok_a_123456789012', 'tok_new_1234567890');
    assert.equal(store.getAccount('tok_a_123456789012'), null);
    assert.equal(store.getAccount('tok_new_1234567890').nodeCount, 2);

    store.addTraffic(c1.id, 300, 300, '2026-12-09');
    store.updateAccount('tok_new_1234567890', { enabled: false, auto_disabled: true, disabled_reason: 'quota' });
    store.resetAccountTraffic('tok_new_1234567890');
    const afterReset = store.getAccount('tok_new_1234567890');
    assert.equal(afterReset.enabled, true);
    assert.equal(afterReset.usedUp + afterReset.usedDown, 0);

    store.deleteClient(c1.id);
    assert.ok(store.getAccount('tok_new_1234567890'));
    store.deleteClient(c2.id);
    assert.equal(store.getAccount('tok_new_1234567890'), null);
  } finally {
    cleanup();
  }
});

test('stats: enforce disables multi-node account on combined quota and records disabled_reason', async () => {
  const { store, dir, cleanup } = tempStore();
  try {
    const config = loadConfig({ ...process.env, ORBIT_HOME: dir });
    const settings = new SettingsService(store, config);
    const logger = { info() {}, warn() {}, error() {}, debug() {} };
    const stats = new StatsService({ store, settings, logger });
    let reloaded = 0;
    stats.setReloader(async () => { reloaded++; });

    const ib1 = store.createInbound({ tag: 'vless-1', remark: 'HK', protocol: 'vless', port: 14431, enabled: true, options: {}, tls: { mode: 'none' }, transport: { type: 'tcp' } });
    const ib2 = store.createInbound({ tag: 'vless-2', remark: 'JP', protocol: 'vless', port: 14432, enabled: true, options: {}, tls: { mode: 'none' }, transport: { type: 'tcp' } });
    const c1 = store.createClient({ inboundId: ib1.id, name: 'Multi', email: 'm1@node', uuid: '11111111-1111-4111-8111-111111111111', subToken: 'tok_multi_12345678', quotaBytes: 1000 });
    const c2 = store.createClient({ inboundId: ib2.id, name: 'Multi', email: 'm2@node', uuid: '11111111-1111-4111-8111-111111111111', subToken: 'tok_multi_12345678', quotaBytes: 1000 });
    store.addTraffic(c1.id, 300, 300, '2026-12-09');
    store.addTraffic(c2.id, 200, 250, '2026-12-09');

    await stats.enforce();
    const acc = store.getAccount('tok_multi_12345678');
    assert.equal(acc.enabled, false);
    assert.equal(acc.autoDisabled, true);
    assert.equal(acc.disabledReason, 'quota');
    assert.equal(reloaded, 1);
  } finally {
    cleanup();
  }
});
