import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../src/store.mjs';

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-store-'));
  const store = new Store(path.join(dir, 'test.db'));
  return { store, dir, cleanup: () => { store.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('store CRUD for inbounds and clients', () => {
  const { store, cleanup } = tempStore();
  try {
    const inbound = store.createInbound({
      tag: 'vless-443-1', remark: 'test', protocol: 'vless', listen: '::', port: 443, enabled: true,
      options: { flow: 'xtls-rprx-vision' }, tls: { mode: 'reality' }, transport: { type: 'tcp' },
    });
    assert.equal(inbound.id, 1);
    assert.equal(inbound.tls.mode, 'reality');
    assert.equal(inbound.enabled, true);

    const client = store.createClient({
      inboundId: inbound.id, name: 'Alice', email: 'alice@node', uuid: '11111111-1111-4111-8111-111111111111',
      subToken: 'token_alice_123456', quotaBytes: 1000,
    });
    assert.equal(client.name, 'Alice');
    assert.equal(store.getClientByToken('token_alice_123456').id, client.id);
    assert.equal(store.listClientsByInbound(inbound.id).length, 1);

    store.updateClient(client.id, { enabled: false, auto_disabled: true });
    assert.equal(store.getClient(client.id).enabled, false);
    assert.equal(store.getClient(client.id).autoDisabled, true);

    store.resetClientTraffic(client.id);
    assert.equal(store.getClient(client.id).usedUp, 0);
  } finally {
    cleanup();
  }
});

test('traffic accounting and series', () => {
  const { store, cleanup } = tempStore();
  try {
    const inbound = store.createInbound({ tag: 'vless-1', remark: 'x', protocol: 'vless', port: 8443, enabled: true, options: {}, tls: {}, transport: {} });
    const client = store.createClient({ inboundId: inbound.id, name: 'u', email: 'u@node', subToken: 'token_u_12345678', uuid: '11111111-1111-4111-8111-111111111111' });
    store.addTraffic(client.id, 100, 200, '2026-01-01');
    store.addTraffic(client.id, 50, 50, '2026-01-01');
    store.addTraffic(client.id, 1, 2, '2026-01-02');
    const c = store.getClient(client.id);
    assert.equal(c.usedUp, 151);
    assert.equal(c.usedDown, 252);
    const series = store.trafficSeries(30);
    assert.ok(series.every((s) => s.day));
    const totals = store.totals();
    assert.equal(totals.clients, 1);
    assert.equal(totals.up, 151);
    assert.equal(totals.down, 252);
    store.resetAllTraffic(1);
    assert.equal(store.getClient(client.id).usedUp, 0);
  } finally {
    cleanup();
  }
});

test('backup export and replace', () => {
  const { store, cleanup } = tempStore();
  try {
    const inbound = store.createInbound({ tag: 'vless-1', remark: 'x', protocol: 'vless', port: 8443, enabled: true, options: {}, tls: {}, transport: {} });
    store.createClient({ inboundId: inbound.id, name: 'u', email: 'u@node', subToken: 'token_u_12345678', uuid: '11111111-1111-4111-8111-111111111111' });
    const dump = store.exportAll();
    assert.equal(dump.inbounds.length, 1);
    assert.equal(dump.clients.length, 1);
    store.deleteInbound(inbound.id);
    assert.equal(store.listInbounds().length, 0);
    store.replaceAll(dump);
    assert.equal(store.listInbounds().length, 1);
    assert.equal(store.listClients().length, 1);
    assert.equal(store.listClients()[0].subToken, 'token_u_12345678');
  } finally {
    cleanup();
  }
});

test('settings meta and audit', () => {
  const { store, cleanup } = tempStore();
  try {
    store.setJsonMeta('settings', { a: 1 });
    assert.deepEqual(store.getJsonMeta('settings'), { a: 1 });
    store.audit({ actor: 'admin', action: 'test', detail: { x: 1 }, ip: '127.0.0.1' });
    const logs = store.listAudit(10);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].actor, 'admin');
    assert.equal(logs[0].action, 'test');
  } finally {
    cleanup();
  }
});
