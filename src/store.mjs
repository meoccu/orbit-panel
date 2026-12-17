import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { now } from './util.mjs';
import { deriveAccountFromRows } from './domain/account.mjs';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admins (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  username        TEXT NOT NULL UNIQUE,
  password_hash   TEXT NOT NULL,
  totp_secret     TEXT,
  totp_enabled    INTEGER NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  last_login_at   INTEGER,
  session_version INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS nodes (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  node_uid         TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  region           TEXT NOT NULL DEFAULT '',
  labels           TEXT NOT NULL DEFAULT '{}',
  public_host      TEXT,
  status           TEXT NOT NULL DEFAULT 'pending',
  agent_version    TEXT,
  core_version     TEXT,
  core_state       TEXT DEFAULT 'unknown',
  last_seen_at     INTEGER,
  last_revision    INTEGER NOT NULL DEFAULT 0,
  desired_revision INTEGER NOT NULL DEFAULT 0,
  config_hash      TEXT,
  token_hash       TEXT UNIQUE,
  cert_fingerprint TEXT,
  cert_expires_at  INTEGER,
  clock_skew_ms    INTEGER NOT NULL DEFAULT 0,
  last_stats_seq   INTEGER NOT NULL DEFAULT 0,
  metrics          TEXT NOT NULL DEFAULT '{}',
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS node_enrollments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT NOT NULL,
  region      TEXT NOT NULL DEFAULT '',
  public_host TEXT,
  labels      TEXT NOT NULL DEFAULT '{}',
  token_hash  TEXT NOT NULL UNIQUE,
  expires_at  INTEGER NOT NULL,
  used_at     INTEGER,
  node_id     INTEGER REFERENCES nodes(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS node_commands (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  command_id   TEXT NOT NULL UNIQUE,
  node_id      INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
  type         TEXT NOT NULL,
  payload      TEXT NOT NULL DEFAULT '{}',
  revision     INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'pending',
  attempts     INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT,
  result       TEXT,
  created_at   INTEGER NOT NULL,
  completed_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_node_commands_node_status ON node_commands(node_id, status);

CREATE TABLE IF NOT EXISTS inbounds (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  node_id       INTEGER NOT NULL DEFAULT 1,
  tag           TEXT NOT NULL UNIQUE,
  remark        TEXT NOT NULL,
  protocol      TEXT NOT NULL,
  listen        TEXT NOT NULL DEFAULT '::',
  port          INTEGER NOT NULL,
  enabled       INTEGER NOT NULL DEFAULT 1,
  options       TEXT NOT NULL DEFAULT '{}',
  tls           TEXT NOT NULL DEFAULT '{}',
  transport     TEXT NOT NULL DEFAULT '{}',
  advanced      TEXT NOT NULL DEFAULT '{}',
  external_host TEXT,
  external_port INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS clients (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  inbound_id   INTEGER NOT NULL REFERENCES inbounds(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  email        TEXT NOT NULL UNIQUE,
  uuid         TEXT,
  password     TEXT,
  flow         TEXT,
  sub_token    TEXT NOT NULL,
  quota_bytes  INTEGER NOT NULL DEFAULT 0,
  used_up      INTEGER NOT NULL DEFAULT 0,
  used_down    INTEGER NOT NULL DEFAULT 0,
  expires_at   INTEGER,
  enabled      INTEGER NOT NULL DEFAULT 1,
  auto_disabled INTEGER NOT NULL DEFAULT 0,
  limit_ip     INTEGER NOT NULL DEFAULT 0,
  note         TEXT,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  last_seen_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_clients_inbound ON clients(inbound_id);
CREATE INDEX IF NOT EXISTS idx_clients_sub_token ON clients(sub_token);

-- One logical user per subscription token. Single source of truth for quota,
-- expiry, account on/off and auto-disable reason (docs/REMAKE_BLUEPRINT.md ADR-1).
-- Usage is derived from SUM(clients.used_*) and never stored here.
CREATE TABLE IF NOT EXISTS accounts (
  token           TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  quota_bytes     INTEGER NOT NULL DEFAULT 0,
  expires_at      INTEGER,
  enabled         INTEGER NOT NULL DEFAULT 1,
  auto_disabled   INTEGER NOT NULL DEFAULT 0,
  disabled_reason TEXT,
  limit_ip        INTEGER NOT NULL DEFAULT 0,
  note            TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS subscription_groups (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  token      TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS subscription_group_members (
  group_id  INTEGER NOT NULL REFERENCES subscription_groups(id) ON DELETE CASCADE,
  client_id INTEGER NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  position  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (group_id, client_id)
);
CREATE INDEX IF NOT EXISTS idx_group_members_client ON subscription_group_members(client_id);

CREATE TABLE IF NOT EXISTS traffic_daily (
  day       TEXT NOT NULL,
  client_id INTEGER NOT NULL,
  up        INTEGER NOT NULL DEFAULT 0,
  down      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, client_id)
);

CREATE TABLE IF NOT EXISTS certificates (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  domain      TEXT NOT NULL UNIQUE,
  cert_pem    TEXT NOT NULL,
  key_pem     TEXT NOT NULL,
  san         TEXT NOT NULL DEFAULT '[]',
  issuer      TEXT NOT NULL DEFAULT '',
  not_before  INTEGER,
  not_after   INTEGER,
  fingerprint TEXT NOT NULL DEFAULT '',
  source      TEXT NOT NULL DEFAULT 'uploaded',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  ts     INTEGER NOT NULL,
  actor  TEXT,
  action TEXT NOT NULL,
  detail TEXT,
  ip     TEXT
);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts);

CREATE TABLE IF NOT EXISTS api_tokens (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  prefix       TEXT NOT NULL,
  created_at   INTEGER NOT NULL,
  last_used_at INTEGER
);
`;

const INBOUND_FIELDS = ['node_id', 'tag', 'remark', 'protocol', 'listen', 'port', 'enabled', 'options', 'tls', 'transport', 'advanced', 'external_host', 'external_port'];
const CLIENT_FIELDS = ['inbound_id', 'name', 'email', 'uuid', 'password', 'flow', 'sub_token', 'quota_bytes', 'used_up', 'used_down', 'expires_at', 'enabled', 'auto_disabled', 'limit_ip', 'note', 'last_seen_at'];

function mapInbound(row) {
  if (!row) return null;
  return {
    ...row,
    nodeId: row.node_id || 1,
    enabled: !!row.enabled,
    options: JSON.parse(row.options || '{}'),
    tls: JSON.parse(row.tls || '{}'),
    transport: JSON.parse(row.transport || '{}'),
    advanced: JSON.parse(row.advanced || '{}'),
    externalHost: row.external_host,
    externalPort: row.external_port,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapNode(row) {
  if (!row) return null;
  return {
    id: row.id,
    nodeUid: row.node_uid,
    name: row.name,
    region: row.region || '',
    labels: JSON.parse(row.labels || '{}'),
    publicHost: row.public_host || null,
    status: row.status,
    agentVersion: row.agent_version || null,
    coreVersion: row.core_version || null,
    coreState: row.core_state || 'unknown',
    lastSeenAt: row.last_seen_at ?? null,
    lastRevision: row.last_revision || 0,
    desiredRevision: row.desired_revision || 0,
    configHash: row.config_hash || null,
    certFingerprint: row.cert_fingerprint || null,
    certExpiresAt: row.cert_expires_at ?? null,
    clockSkewMs: row.clock_skew_ms || 0,
    lastStatsSeq: row.last_stats_seq || 0,
    metrics: JSON.parse(row.metrics || '{}'),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapNodeCommand(row) {
  if (!row) return null;
  return {
    id: row.id,
    commandId: row.command_id,
    nodeId: row.node_id,
    type: row.type,
    payload: JSON.parse(row.payload || '{}'),
    revision: row.revision || 0,
    status: row.status,
    attempts: row.attempts || 0,
    lastError: row.last_error || null,
    result: row.result ? JSON.parse(row.result) : null,
    createdAt: row.created_at,
    completedAt: row.completed_at ?? null,
  };
}

function mapClient(row) {
  if (!row) return null;
  const {
    a_token: aToken, a_name: aName, a_quota: aQuota, a_expires: aExpires, a_enabled: aEnabled, a_auto: aAuto,
    a_reason: aReason, a_limit_ip: aLimitIp, a_note: aNote, a_up: aUp, a_down: aDown, a_created: aCreated, ...rest
  } = row;
  const account = aToken ? {
    token: aToken,
    name: aName,
    quotaBytes: aQuota || 0,
    expiresAt: aExpires ?? null,
    enabled: !!aEnabled,
    autoDisabled: !!aAuto,
    disabledReason: aReason || null,
    limitIp: aLimitIp || 0,
    note: aNote ?? null,
    usedUp: aUp || 0,
    usedDown: aDown || 0,
    createdAt: aCreated,
  } : null;
  return {
    ...rest,
    // Account-level fields win over the deprecated per-row copies.
    name: account?.name ?? rest.name,
    quota_bytes: account ? account.quotaBytes : rest.quota_bytes,
    expires_at: account ? account.expiresAt : rest.expires_at,
    limit_ip: account ? account.limitIp : rest.limit_ip,
    note: account ? account.note : rest.note,
    enabled: !!rest.enabled,
    autoDisabled: !!rest.auto_disabled,
    quotaBytes: account ? account.quotaBytes : rest.quota_bytes,
    // usedUp / usedDown are the node's own counters (raw data).
    usedUp: rest.used_up,
    usedDown: rest.used_down,
    expiresAt: account ? account.expiresAt : rest.expires_at,
    limitIp: account ? account.limitIp : rest.limit_ip,
    subToken: rest.sub_token,
    inboundId: rest.inbound_id,
    lastSeenAt: rest.last_seen_at,
    createdAt: rest.created_at,
    updatedAt: rest.updated_at,
    account,
  };
}

function mapAccount(row) {
  if (!row) return null;
  return {
    token: row.token,
    name: row.name,
    quotaBytes: row.quota_bytes || 0,
    expiresAt: row.expires_at ?? null,
    enabled: !!row.enabled,
    autoDisabled: !!row.auto_disabled,
    disabledReason: row.disabled_reason || null,
    limitIp: row.limit_ip || 0,
    note: row.note ?? null,
    usedUp: row.used_up || 0,
    usedDown: row.used_down || 0,
    nodeCount: row.node_count || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Client rows joined with their account and the account's derived usage.
const CLIENT_SELECT = `SELECT c.*,
    a.token AS a_token, a.name AS a_name, a.quota_bytes AS a_quota, a.expires_at AS a_expires,
    a.enabled AS a_enabled, a.auto_disabled AS a_auto, a.disabled_reason AS a_reason,
    a.limit_ip AS a_limit_ip, a.note AS a_note, a.created_at AS a_created,
    u.up AS a_up, u.down AS a_down
  FROM clients c
  LEFT JOIN accounts a ON a.token = c.sub_token
  LEFT JOIN (SELECT sub_token, COALESCE(SUM(used_up),0) AS up, COALESCE(SUM(used_down),0) AS down FROM clients GROUP BY sub_token) u
    ON u.sub_token = c.sub_token`;

const ACCOUNT_SELECT = `SELECT a.*,
    COALESCE(u.up,0) AS used_up, COALESCE(u.down,0) AS used_down, COALESCE(u.n,0) AS node_count
  FROM accounts a
  LEFT JOIN (SELECT sub_token, SUM(used_up) AS up, SUM(used_down) AS down, COUNT(*) AS n FROM clients GROUP BY sub_token) u
    ON u.sub_token = a.token`;

const ACCOUNT_FIELDS = ['name', 'quota_bytes', 'expires_at', 'enabled', 'auto_disabled', 'disabled_reason', 'limit_ip', 'note'];

export class Store {
  constructor(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.file = file;
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA journal_mode = WAL');
    this.db.exec('PRAGMA foreign_keys = ON');
    this.db.exec('PRAGMA busy_timeout = 5000');
    this.db.exec('PRAGMA synchronous = NORMAL');
    this.db.exec(SCHEMA);
    this.stmts = new Map();
    this.txDepth = 0;
    this.migrate();
  }

  migrate() {
    const columns = this.all('PRAGMA table_info(inbounds)').map((c) => c.name);
    if (!columns.includes('advanced')) {
      this.db.exec("ALTER TABLE inbounds ADD COLUMN advanced TEXT NOT NULL DEFAULT '{}'");
    }
    if (!columns.includes('node_id')) {
      this.db.exec('ALTER TABLE inbounds ADD COLUMN node_id INTEGER NOT NULL DEFAULT 1');
    }
    this.ensureLocalNode();
    this.backfillAccounts();
  }

  ensureLocalNode() {
    const existing = this.get('SELECT id FROM nodes WHERE id = 1 OR node_uid = ?', 'local');
    if (existing) return;
    const ts = now();
    this.run(
      `INSERT INTO nodes(id, node_uid, name, region, labels, status, core_state, last_seen_at, created_at, updated_at)
       VALUES(1, 'local', '本机', 'local', '{"role":"local"}', 'online', 'unknown', ?, ?, ?)`,
      ts, ts, ts,
    );
  }

  /**
   * v1.1 -> v1.2: create an account for every sub_token that has none, deriving
   * quota/expiry/state from the legacy per-row columns. Idempotent. Rows whose
   * disable state was moved to the account get their node switch turned back on.
   */
  backfillAccounts(at = now()) {
    const tokens = this.all('SELECT DISTINCT sub_token AS token FROM clients WHERE sub_token NOT IN (SELECT token FROM accounts)');
    if (!tokens.length) return 0;
    this.tx(() => {
      for (const { token } of tokens) {
        const rows = this.all('SELECT * FROM clients WHERE sub_token = ?', token);
        const acc = deriveAccountFromRows(rows, at);
        if (!acc) continue;
        this.run(
          `INSERT INTO accounts(token, name, quota_bytes, expires_at, enabled, auto_disabled, disabled_reason, limit_ip, note, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
          token, acc.name, acc.quotaBytes, acc.expiresAt, acc.enabled ? 1 : 0, acc.autoDisabled ? 1 : 0,
          acc.disabledReason, acc.limitIp, acc.note, acc.createdAt || at, at,
        );
        if (acc.autoDisabled) {
          // The account now carries the auto-disable; node switches go back on.
          this.run('UPDATE clients SET enabled = 1, auto_disabled = 0 WHERE sub_token = ? AND auto_disabled = 1', token);
        }
      }
    });
    return tokens.length;
  }

  stmt(sql) {
    let s = this.stmts.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  get(sql, ...params) { return this.stmt(sql).get(...params); }
  all(sql, ...params) { return this.stmt(sql).all(...params); }
  run(sql, ...params) { return this.stmt(sql).run(...params); }

  tx(fn) {
    // Re-entrant: nested calls join the outer transaction.
    if (this.txDepth > 0) {
      this.txDepth++;
      try { return fn(); } finally { this.txDepth--; }
    }
    this.db.exec('BEGIN IMMEDIATE');
    this.txDepth = 1;
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    } finally {
      this.txDepth = 0;
    }
  }

  close() { try { this.db.close(); } catch { /* ignore */ } }

  // ---------- meta ----------
  getMeta(key) {
    const row = this.get('SELECT value FROM meta WHERE key = ?', key);
    return row ? row.value : null;
  }

  setMeta(key, value) {
    this.run('INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(value));
  }

  getJsonMeta(key, fallback = null) {
    const raw = this.getMeta(key);
    if (!raw) return fallback;
    try { return JSON.parse(raw); } catch { return fallback; }
  }

  setJsonMeta(key, value) {
    this.setMeta(key, JSON.stringify(value));
  }

  // ---------- admins ----------
  countAdmins() { return this.get('SELECT COUNT(*) AS n FROM admins').n; }

  getAdmin(id) { return this.get('SELECT * FROM admins WHERE id = ?', id) || null; }

  getAdminByName(username) { return this.get('SELECT * FROM admins WHERE username = ?', username) || null; }

  createAdmin({ username, passwordHash, totpSecret = null, totpEnabled = 0 }) {
    const ts = now();
    const r = this.run(
      'INSERT INTO admins(username, password_hash, totp_secret, totp_enabled, created_at) VALUES(?,?,?,?,?)',
      username, passwordHash, totpSecret, totpEnabled ? 1 : 0, ts,
    );
    return this.getAdmin(r.lastInsertRowid);
  }

  updateAdmin(id, patch) {
    const map = { username: 'username', password_hash: 'password_hash', totp_secret: 'totp_secret', totp_enabled: 'totp_enabled', last_login_at: 'last_login_at', session_version: 'session_version' };
    const sets = [];
    const vals = [];
    for (const [k, v] of Object.entries(patch)) {
      if (!map[k]) continue;
      sets.push(`${map[k]} = ?`);
      vals.push(v);
    }
    if (!sets.length) return;
    vals.push(id);
    this.run(`UPDATE admins SET ${sets.join(', ')} WHERE id = ?`, ...vals);
  }

  touchAdminLogin(id) {
    this.run('UPDATE admins SET last_login_at = ? WHERE id = ?', now(), id);
  }

  // ---------- inbounds ----------
  listInbounds() {
    return this.all('SELECT * FROM inbounds ORDER BY id').map(mapInbound);
  }

  listInboundsWithCounts() {
    const rows = this.all(`
      SELECT i.*,
        (SELECT COUNT(*) FROM clients c WHERE c.inbound_id = i.id) AS client_count,
        (SELECT COALESCE(SUM(c.used_up + c.used_down), 0) FROM clients c WHERE c.inbound_id = i.id) AS used_bytes
      FROM inbounds i ORDER BY i.id
    `);
    return rows.map((r) => ({ ...mapInbound(r), clientCount: r.client_count, usedBytes: r.used_bytes }));
  }

  getInbound(id) { return mapInbound(this.get('SELECT * FROM inbounds WHERE id = ?', id)); }

  getInboundByTag(tag) { return mapInbound(this.get('SELECT * FROM inbounds WHERE tag = ?', tag)); }

  createInbound(data) {
    const ts = now();
    const r = this.run(
      `INSERT INTO inbounds(node_id, tag, remark, protocol, listen, port, enabled, options, tls, transport, advanced, external_host, external_port, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      data.nodeId || data.node_id || 1,
      data.tag, data.remark, data.protocol, data.listen || '::', data.port, data.enabled ? 1 : 0,
      JSON.stringify(data.options || {}), JSON.stringify(data.tls || {}), JSON.stringify(data.transport || {}), JSON.stringify(data.advanced || {}),
      data.externalHost || null, data.externalPort || null, ts, ts,
    );
    return this.getInbound(r.lastInsertRowid);
  }

  updateInbound(id, patch) {
    const sets = [];
    const vals = [];
    for (const [k, v] of Object.entries(patch)) {
      if (!INBOUND_FIELDS.includes(k)) continue;
      sets.push(`${k} = ?`);
      if (k === 'options' || k === 'tls' || k === 'transport' || k === 'advanced') vals.push(JSON.stringify(v || {}));
      else if (k === 'enabled') vals.push(v ? 1 : 0);
      else vals.push(v ?? null);
    }
    if (!sets.length) return this.getInbound(id);
    sets.push('updated_at = ?');
    vals.push(now(), id);
    this.run(`UPDATE inbounds SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return this.getInbound(id);
  }

  deleteInbound(id) {
    return this.tx(() => {
      const changes = this.run('DELETE FROM inbounds WHERE id = ?', id).changes;
      if (changes) this.pruneOrphanAccounts();
      return changes;
    });
  }

  // ---------- accounts ----------
  listAccounts() {
    return this.all(`${ACCOUNT_SELECT} ORDER BY a.created_at DESC, a.token`).map(mapAccount);
  }

  getAccount(token) {
    return mapAccount(this.get(`${ACCOUNT_SELECT} WHERE a.token = ?`, token));
  }

  ensureAccount({ token, name, quotaBytes = 0, expiresAt = null, enabled = true, autoDisabled = false, disabledReason = null, limitIp = 0, note = null }) {
    const existing = this.getAccount(token);
    if (existing) return existing;
    const ts = now();
    this.run(
      `INSERT INTO accounts(token, name, quota_bytes, expires_at, enabled, auto_disabled, disabled_reason, limit_ip, note, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      token, name || 'client', quotaBytes || 0, expiresAt ?? null, enabled ? 1 : 0, autoDisabled ? 1 : 0,
      disabledReason || null, limitIp || 0, note ?? null, ts, ts,
    );
    return this.getAccount(token);
  }

  updateAccount(token, patch) {
    const aliases = {
      quotaBytes: 'quota_bytes',
      expiresAt: 'expires_at',
      autoDisabled: 'auto_disabled',
      disabledReason: 'disabled_reason',
      limitIp: 'limit_ip',
    };
    const sets = [];
    const vals = [];
    let newName = undefined;
    for (const [rawKey, v] of Object.entries(patch || {})) {
      const k = aliases[rawKey] || rawKey;
      if (!ACCOUNT_FIELDS.includes(k)) continue;
      sets.push(`${k} = ?`);
      if (k === 'enabled' || k === 'auto_disabled') vals.push(v ? 1 : 0);
      else vals.push(v ?? null);
      if (k === 'name') newName = v;
    }
    if (!sets.length) return this.getAccount(token);
    const ts = now();
    sets.push('updated_at = ?');
    vals.push(ts, token);
    this.tx(() => {
      this.run(`UPDATE accounts SET ${sets.join(', ')} WHERE token = ?`, ...vals);
      if (newName !== undefined) {
        this.run('UPDATE clients SET name = ?, updated_at = ? WHERE sub_token = ?', newName, ts, token);
      }
    });
    return this.getAccount(token);
  }

  renameAccountToken(oldToken, newToken) {
    if (oldToken === newToken) return this.getAccount(oldToken);
    return this.tx(() => {
      const acc = this.get('SELECT * FROM accounts WHERE token = ?', oldToken);
      const ts = now();
      if (acc) {
        this.run(
          `INSERT INTO accounts(token, name, quota_bytes, expires_at, enabled, auto_disabled, disabled_reason, limit_ip, note, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
          newToken, acc.name, acc.quota_bytes, acc.expires_at, acc.enabled, acc.auto_disabled,
          acc.disabled_reason, acc.limit_ip, acc.note, acc.created_at, ts,
        );
      }
      this.run('UPDATE clients SET sub_token = ?, updated_at = ? WHERE sub_token = ?', newToken, ts, oldToken);
      if (acc) this.run('DELETE FROM accounts WHERE token = ?', oldToken);
      else this.backfillAccounts(ts);
      return this.getAccount(newToken);
    });
  }

  mergeAccounts(tokens, { name = null } = {}) {
    const list = [...new Set(tokens)].filter(Boolean);
    if (list.length < 2) return list[0] ? this.getAccount(list[0]) : null;
    const target = list[0];
    const others = list.slice(1);
    return this.tx(() => {
      const ts = now();
      const targetAcc = this.getAccount(target);
      const finalName = name || targetAcc?.name || 'client';
      if (targetAcc && finalName !== targetAcc.name) {
        this.run('UPDATE accounts SET name = ?, updated_at = ? WHERE token = ?', finalName, ts, target);
      }
      for (const other of others) {
        this.run('UPDATE clients SET sub_token = ?, name = ?, updated_at = ? WHERE sub_token = ?', target, finalName, ts, other);
      }
      this.run('UPDATE clients SET name = ?, updated_at = ? WHERE sub_token = ?', finalName, ts, target);
      this.pruneOrphanAccounts();
      return this.getAccount(target);
    });
  }

  deleteAccount(token) {
    return this.tx(() => {
      const clientsDeleted = this.run('DELETE FROM clients WHERE sub_token = ?', token).changes;
      this.run('DELETE FROM accounts WHERE token = ?', token);
      return clientsDeleted;
    });
  }

  resetAccountTraffic(token) {
    return this.tx(() => {
      const ts = now();
      this.run('UPDATE clients SET used_up = 0, used_down = 0, updated_at = ? WHERE sub_token = ?', ts, token);
      this.run(
        `UPDATE accounts SET enabled = 1, auto_disabled = 0, disabled_reason = NULL, updated_at = ?
         WHERE token = ? AND auto_disabled = 1 AND disabled_reason = 'quota' AND (expires_at IS NULL OR expires_at > ?)`,
        ts, token, ts,
      );
      this.run('UPDATE clients SET enabled = 1, auto_disabled = 0, updated_at = ? WHERE sub_token = ? AND auto_disabled = 1', ts, token);
      return this.getAccount(token);
    });
  }

  pruneOrphanAccounts() {
    this.run('DELETE FROM accounts WHERE token NOT IN (SELECT DISTINCT sub_token FROM clients)');
  }

  // ---------- clients ----------
  listClients({ inboundId = null, search = '' } = {}) {
    const where = [];
    const vals = [];
    if (inboundId) { where.push('c.inbound_id = ?'); vals.push(inboundId); }
    if (search) {
      where.push('(COALESCE(a.name, c.name) LIKE ? OR c.email LIKE ?)');
      vals.push(`%${search}%`, `%${search}%`);
    }
    const sql = `SELECT c.*, i.remark AS inbound_remark, i.protocol AS protocol, i.port AS port,
        a.token AS a_token, a.name AS a_name, a.quota_bytes AS a_quota, a.expires_at AS a_expires,
        a.enabled AS a_enabled, a.auto_disabled AS a_auto, a.disabled_reason AS a_reason,
        a.limit_ip AS a_limit_ip, a.note AS a_note, a.created_at AS a_created,
        u.up AS a_up, u.down AS a_down
      FROM clients c
      JOIN inbounds i ON i.id = c.inbound_id
      LEFT JOIN accounts a ON a.token = c.sub_token
      LEFT JOIN (SELECT sub_token, COALESCE(SUM(used_up),0) AS up, COALESCE(SUM(used_down),0) AS down FROM clients GROUP BY sub_token) u
        ON u.sub_token = c.sub_token
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY c.id DESC`;
    return this.all(sql, ...vals).map((r) => ({ ...mapClient(r), inboundRemark: r.inbound_remark, protocol: r.protocol, port: r.port }));
  }

  getClient(id) { return mapClient(this.get(`${CLIENT_SELECT} WHERE c.id = ?`, id)); }

  listClientsByToken(token) {
    return this.all(`${CLIENT_SELECT} WHERE c.sub_token = ? ORDER BY c.id`, token).map(mapClient);
  }

  getClientByToken(token) { return mapClient(this.get(`${CLIENT_SELECT} WHERE c.sub_token = ? ORDER BY c.id LIMIT 1`, token)); }

  getClientByEmail(email) { return mapClient(this.get(`${CLIENT_SELECT} WHERE c.email = ?`, email)); }

  listClientsByInbound(inboundId) {
    return this.all(`${CLIENT_SELECT} WHERE c.inbound_id = ? ORDER BY c.id`, inboundId).map(mapClient);
  }

  createClient(data) {
    return this.tx(() => {
      const ts = now();
      this.ensureAccount({
        token: data.subToken,
        name: data.name,
        quotaBytes: data.quotaBytes || 0,
        expiresAt: data.expiresAt || null,
        enabled: data.enabled !== false,
        limitIp: data.limitIp || 0,
        note: data.note || null,
      });
      const r = this.run(
        `INSERT INTO clients(inbound_id, name, email, uuid, password, flow, sub_token, quota_bytes, used_up, used_down, expires_at, enabled, limit_ip, note, created_at, updated_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        data.inboundId, data.name, data.email, data.uuid || null, data.password || null, data.flow || null,
        data.subToken, data.quotaBytes || 0, data.usedUp || 0, data.usedDown || 0, data.expiresAt || null,
        data.enabled === false ? 0 : 1, data.limitIp || 0, data.note || null, ts, ts,
      );
      return this.getClient(r.lastInsertRowid);
    });
  }

  updateClient(id, patch) {
    const sets = [];
    const vals = [];
    let newSubToken = null;
    for (const [k, v] of Object.entries(patch)) {
      if (!CLIENT_FIELDS.includes(k)) continue;
      sets.push(`${k} = ?`);
      if (k === 'enabled' || k === 'auto_disabled') vals.push(v ? 1 : 0);
      else if (typeof v === 'boolean') vals.push(v ? 1 : 0);
      else vals.push(v ?? null);
      if (k === 'sub_token' && v) newSubToken = v;
    }
    if (!sets.length) return this.getClient(id);
    sets.push('updated_at = ?');
    vals.push(now(), id);
    return this.tx(() => {
      const before = newSubToken ? this.getClient(id) : null;
      this.run(`UPDATE clients SET ${sets.join(', ')} WHERE id = ?`, ...vals);
      if (newSubToken && before && before.subToken !== newSubToken) {
        const src = before.account || before;
        this.ensureAccount({
          token: newSubToken,
          name: src.name,
          quotaBytes: src.quotaBytes || 0,
          expiresAt: src.expiresAt ?? null,
          enabled: src.enabled !== false,
          autoDisabled: Boolean(src.autoDisabled),
          disabledReason: src.disabledReason || null,
          limitIp: src.limitIp || 0,
          note: src.note ?? null,
        });
        this.pruneOrphanAccounts();
      }
      return this.getClient(id);
    });
  }

  deleteClient(id) {
    return this.tx(() => {
      const changes = this.run('DELETE FROM clients WHERE id = ?', id).changes;
      if (changes) this.pruneOrphanAccounts();
      return changes;
    });
  }

  resetClientTraffic(id) {
    this.run('UPDATE clients SET used_up = 0, used_down = 0, updated_at = ? WHERE id = ?', now(), id);
  }

  resetAllTraffic(resetDay) {
    this.tx(() => {
      const ts = now();
      this.run('UPDATE clients SET used_up = 0, used_down = 0, updated_at = ? WHERE used_up > 0 OR used_down > 0', ts);
      if (resetDay !== undefined) {
        this.run(
          `UPDATE accounts SET enabled = 1, auto_disabled = 0, disabled_reason = NULL, updated_at = ?
           WHERE auto_disabled = 1 AND disabled_reason = 'quota' AND (expires_at IS NULL OR expires_at > ?)`,
          ts, ts,
        );
        this.run('UPDATE clients SET enabled = 1, auto_disabled = 0, updated_at = ? WHERE auto_disabled = 1', ts);
      }
    });
  }

  addTraffic(clientId, up, down, day) {
    if (up <= 0 && down <= 0) return;
    this.run('UPDATE clients SET used_up = used_up + ?, used_down = used_down + ? WHERE id = ?', Math.max(0, up), Math.max(0, down), clientId);
    this.run(
      `INSERT INTO traffic_daily(day, client_id, up, down) VALUES(?,?,?,?)
       ON CONFLICT(day, client_id) DO UPDATE SET up = up + excluded.up, down = down + excluded.down`,
      day, clientId, Math.max(0, up), Math.max(0, down),
    );
  }

  touchSeen(ids, ts = now()) {
    const stmt = this.stmt('UPDATE clients SET last_seen_at = ? WHERE id = ?');
    for (const id of ids) stmt.run(ts, id);
  }

  trafficSeries(days = 30) {
    const since = new Date(Date.now() - (days - 1) * 86400000);
    const p = (n) => String(n).padStart(2, '0');
    const key = `${since.getFullYear()}-${p(since.getMonth() + 1)}-${p(since.getDate())}`;
    return this.all(
      `SELECT day, COALESCE(SUM(up),0) AS up, COALESCE(SUM(down),0) AS down
       FROM traffic_daily WHERE day >= ? GROUP BY day ORDER BY day`, key,
    );
  }

  topClients(limit = 5) {
    return this.all(`
      SELECT c.id, c.name, c.email, c.used_up AS usedUp, c.used_down AS usedDown,
             i.remark AS inboundRemark, i.protocol AS protocol
      FROM clients c JOIN inbounds i ON i.id = c.inbound_id
      ORDER BY (c.used_up + c.used_down) DESC LIMIT ?`, limit);
  }

  totals() {
    const clients = this.get('SELECT COUNT(*) AS n, COALESCE(SUM(used_up),0) AS up, COALESCE(SUM(used_down),0) AS down FROM clients');
    const accounts = this.get('SELECT COUNT(*) AS n, COALESCE(SUM(enabled),0) AS active, COALESCE(SUM(quota_bytes),0) AS quota FROM accounts');
    const inbounds = this.get('SELECT COUNT(*) AS n, COALESCE(SUM(enabled),0) AS enabled FROM inbounds');
    const active = this.get('SELECT COUNT(*) AS n FROM clients c LEFT JOIN accounts a ON a.token = c.sub_token WHERE c.enabled = 1 AND COALESCE(a.enabled, 1) = 1');
    return {
      clients: clients.n,
      activeClients: active.n,
      accounts: accounts.n,
      activeAccounts: accounts.active,
      quotaAllocated: accounts.quota,
      up: clients.up,
      down: clients.down,
      inbounds: inbounds.n,
      enabledInbounds: inbounds.enabled,
    };
  }

  // ---------- backup / restore ----------
  exportAdmins() {
    return this.all('SELECT id, username, password_hash, totp_secret, totp_enabled, created_at, last_login_at, session_version FROM admins ORDER BY id');
  }

  exportTokens() {
    return this.all('SELECT id, name, token_hash, prefix, created_at, last_used_at FROM api_tokens ORDER BY id');
  }

  replaceAdmins(rows = []) {
    if (!rows.length) return;
    this.tx(() => {
      this.run('DELETE FROM admins');
      for (const a of rows) {
        this.run(
          `INSERT INTO admins(id, username, password_hash, totp_secret, totp_enabled, created_at, last_login_at, session_version)
           VALUES(?,?,?,?,?,?,?,?)`,
          a.id, a.username, a.password_hash, a.totp_secret || null, a.totp_enabled ? 1 : 0,
          a.created_at || now(), a.last_login_at || null, a.session_version || 1,
        );
      }
    });
  }

  replaceTokens(rows = []) {
    this.tx(() => {
      this.run('DELETE FROM api_tokens');
      for (const t of rows) {
        this.run('INSERT INTO api_tokens(id, name, token_hash, prefix, created_at, last_used_at) VALUES(?,?,?,?,?,?)',
          t.id, t.name, t.token_hash, t.prefix, t.created_at || now(), t.last_used_at || null);
      }
    });
  }

  exportAll() {
    return {
      inbounds: this.all('SELECT * FROM inbounds ORDER BY id'),
      clients: this.all('SELECT * FROM clients ORDER BY id'),
      accounts: this.all('SELECT * FROM accounts ORDER BY created_at, token'),
      trafficDaily: this.all('SELECT * FROM traffic_daily'),
      subscriptionGroups: this.exportGroups(),
    };
  }

  replaceAll({ inbounds = [], clients = [], accounts = [], trafficDaily = [], subscriptionGroups = [] }) {
    this.tx(() => {
      this.run('DELETE FROM subscription_groups');
      this.run('DELETE FROM traffic_daily');
      this.run('DELETE FROM clients');
      this.run('DELETE FROM accounts');
      this.run('DELETE FROM inbounds');
      for (const i of inbounds) {
        this.run(
          `INSERT INTO inbounds(id, tag, remark, protocol, listen, port, enabled, options, tls, transport, advanced, external_host, external_port, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          i.id, i.tag, i.remark, i.protocol, i.listen, i.port, i.enabled ? 1 : 0,
          typeof i.options === 'string' ? i.options : JSON.stringify(i.options || {}),
          typeof i.tls === 'string' ? i.tls : JSON.stringify(i.tls || {}),
          typeof i.transport === 'string' ? i.transport : JSON.stringify(i.transport || {}),
          typeof i.advanced === 'string' ? i.advanced : JSON.stringify(i.advanced || {}),
          i.external_host || i.externalHost || null, i.external_port || i.externalPort || null,
          i.created_at || i.createdAt || now(), i.updated_at || i.updatedAt || now(),
        );
      }
      for (const a of accounts) {
        this.run(
          `INSERT INTO accounts(token, name, quota_bytes, expires_at, enabled, auto_disabled, disabled_reason, limit_ip, note, created_at, updated_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
          a.token, a.name || 'client', a.quota_bytes ?? a.quotaBytes ?? 0, a.expires_at ?? a.expiresAt ?? null,
          a.enabled === false || a.enabled === 0 ? 0 : 1, (a.auto_disabled ?? a.autoDisabled) ? 1 : 0,
          a.disabled_reason ?? a.disabledReason ?? null, a.limit_ip ?? a.limitIp ?? 0, a.note ?? null,
          a.created_at || a.createdAt || now(), a.updated_at || a.updatedAt || now(),
        );
      }
      for (const c of clients) {
        this.run(
          `INSERT INTO clients(id, inbound_id, name, email, uuid, password, flow, sub_token, quota_bytes, used_up, used_down, expires_at, enabled, auto_disabled, limit_ip, note, created_at, updated_at, last_seen_at)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
          c.id, c.inbound_id ?? c.inboundId, c.name, c.email, c.uuid || null, c.password || null, c.flow || null,
          c.sub_token ?? c.subToken, c.quota_bytes ?? c.quotaBytes ?? 0, c.used_up ?? c.usedUp ?? 0, c.used_down ?? c.usedDown ?? 0,
          c.expires_at ?? c.expiresAt ?? null, c.enabled ? 1 : 0, (c.auto_disabled ?? c.autoDisabled) ? 1 : 0,
          c.limit_ip ?? c.limitIp ?? 0, c.note || null,
          c.created_at || c.createdAt || now(), c.updated_at || c.updatedAt || now(), c.last_seen_at ?? c.lastSeenAt ?? null,
        );
      }
      this.backfillAccounts();
      this.pruneOrphanAccounts();
      for (const t of trafficDaily) {
        this.run('INSERT INTO traffic_daily(day, client_id, up, down) VALUES(?,?,?,?) ON CONFLICT(day, client_id) DO UPDATE SET up = up + excluded.up, down = down + excluded.down',
          t.day, t.client_id ?? t.clientId, t.up || 0, t.down || 0);
      }
      for (const g of subscriptionGroups) {
        this.run('INSERT INTO subscription_groups(id, name, token, created_at, updated_at) VALUES(?,?,?,?,?)',
          g.id, g.name, g.token, g.created_at || now(), g.updated_at || now());
        for (const [index, clientId] of (g.members || []).entries()) {
          this.run('INSERT OR IGNORE INTO subscription_group_members(group_id, client_id, position) VALUES(?,?,?)', g.id, clientId, index);
        }
      }
    });
  }

  // ---------- subscription groups ----------
  listSubscriptionGroups() {
    const groups = this.all('SELECT * FROM subscription_groups ORDER BY id DESC');
    return groups.map((g) => ({ ...g, memberIds: this.all('SELECT client_id FROM subscription_group_members WHERE group_id = ? ORDER BY position, client_id', g.id).map((r) => r.client_id) }));
  }

  getSubscriptionGroup(id) {
    const g = this.get('SELECT * FROM subscription_groups WHERE id = ?', id);
    if (!g) return null;
    return { ...g, memberIds: this.all('SELECT client_id FROM subscription_group_members WHERE group_id = ? ORDER BY position, client_id', id).map((r) => r.client_id) };
  }

  getSubscriptionGroupByToken(token) { return this.get('SELECT * FROM subscription_groups WHERE token = ?', token) || null; }

  listGroupClients(id) {
    return this.all(`SELECT c.*,
        a.token AS a_token, a.name AS a_name, a.quota_bytes AS a_quota, a.expires_at AS a_expires,
        a.enabled AS a_enabled, a.auto_disabled AS a_auto, a.disabled_reason AS a_reason,
        a.limit_ip AS a_limit_ip, a.note AS a_note, a.created_at AS a_created,
        u.up AS a_up, u.down AS a_down
      FROM clients c
      JOIN subscription_group_members m ON m.client_id = c.id
      LEFT JOIN accounts a ON a.token = c.sub_token
      LEFT JOIN (SELECT sub_token, COALESCE(SUM(used_up),0) AS up, COALESCE(SUM(used_down),0) AS down FROM clients GROUP BY sub_token) u
        ON u.sub_token = c.sub_token
      WHERE m.group_id = ? ORDER BY m.position, c.id`, id).map(mapClient);
  }

  setGroupMembers(id, clientIds) {
    this.run('DELETE FROM subscription_group_members WHERE group_id = ?', id);
    const unique = [...new Set(clientIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    unique.forEach((clientId, index) => {
      this.run('INSERT OR IGNORE INTO subscription_group_members(group_id, client_id, position) VALUES(?,?,?)', id, clientId, index);
    });
  }

  createSubscriptionGroup({ name, token, clientIds }) {
    const ts = now();
    const r = this.run('INSERT INTO subscription_groups(name, token, created_at, updated_at) VALUES(?,?,?,?)', name, token, ts, ts);
    this.setGroupMembers(r.lastInsertRowid, clientIds);
    return this.getSubscriptionGroup(r.lastInsertRowid);
  }

  updateSubscriptionGroup(id, { name, clientIds }) {
    this.run('UPDATE subscription_groups SET name = ?, updated_at = ? WHERE id = ?', name, now(), id);
    if (clientIds) this.setGroupMembers(id, clientIds);
    return this.getSubscriptionGroup(id);
  }

  rotateSubscriptionGroup(id, token) {
    this.run('UPDATE subscription_groups SET token = ?, updated_at = ? WHERE id = ?', token, now(), id);
    return this.getSubscriptionGroup(id);
  }

  deleteSubscriptionGroup(id) { return this.run('DELETE FROM subscription_groups WHERE id = ?', id).changes; }

  exportGroups() {
    return this.listSubscriptionGroups().map((g) => ({ id: g.id, name: g.name, token: g.token, created_at: g.created_at, updated_at: g.updated_at, members: g.memberIds }));
  }

  // ---------- nodes & agent commands ----------
  listNodes() {
    return this.all('SELECT * FROM nodes ORDER BY id').map(mapNode);
  }

  getNode(id) {
    return mapNode(this.get('SELECT * FROM nodes WHERE id = ?', id));
  }

  getNodeByUid(uid) {
    return mapNode(this.get('SELECT * FROM nodes WHERE node_uid = ?', uid));
  }

  findNodeByTokenHash(tokenHash) {
    return mapNode(this.get('SELECT * FROM nodes WHERE token_hash = ?', tokenHash));
  }

  createNode(data) {
    const ts = now();
    const r = this.run(
      `INSERT INTO nodes(node_uid, name, region, labels, public_host, status, agent_version, core_version, core_state, last_seen_at, token_hash, cert_fingerprint, cert_expires_at, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      data.nodeUid, data.name, data.region || '', JSON.stringify(data.labels || {}), data.publicHost || null,
      data.status || 'online', data.agentVersion || null, data.coreVersion || null, data.coreState || 'unknown',
      data.lastSeenAt ?? ts, data.tokenHash || null, data.certFingerprint || null, data.certExpiresAt ?? null, ts, ts,
    );
    return this.getNode(r.lastInsertRowid);
  }

  updateNode(id, patch) {
    const allowed = {
      name: 'name', region: 'region', labels: 'labels', publicHost: 'public_host', public_host: 'public_host',
      status: 'status', agentVersion: 'agent_version', coreVersion: 'core_version', coreState: 'core_state',
      lastSeenAt: 'last_seen_at', lastRevision: 'last_revision', desiredRevision: 'desired_revision',
      configHash: 'config_hash', tokenHash: 'token_hash', certFingerprint: 'cert_fingerprint',
      certExpiresAt: 'cert_expires_at', clockSkewMs: 'clock_skew_ms', lastStatsSeq: 'last_stats_seq', metrics: 'metrics',
    };
    const sets = [];
    const vals = [];
    for (const [k, v] of Object.entries(patch || {})) {
      const col = allowed[k];
      if (!col) continue;
      sets.push(`${col} = ?`);
      if (col === 'labels' || col === 'metrics') vals.push(typeof v === 'string' ? v : JSON.stringify(v || {}));
      else vals.push(v ?? null);
    }
    if (!sets.length) return this.getNode(id);
    sets.push('updated_at = ?');
    vals.push(now(), id);
    this.run(`UPDATE nodes SET ${sets.join(', ')} WHERE id = ?`, ...vals);
    return this.getNode(id);
  }

  deleteNode(id) {
    if (Number(id) === 1) return 0;
    return this.tx(() => {
      this.run('UPDATE inbounds SET node_id = 1 WHERE node_id = ?', id);
      return this.run('DELETE FROM nodes WHERE id = ?', id).changes;
    });
  }

  createNodeEnrollment({ name, region = '', publicHost = null, labels = {}, tokenHash, expiresAt }) {
    const ts = now();
    const r = this.run(
      `INSERT INTO node_enrollments(name, region, public_host, labels, token_hash, expires_at, created_at)
       VALUES(?,?,?,?,?,?,?)`,
      name, region, publicHost, JSON.stringify(labels || {}), tokenHash, expiresAt, ts,
    );
    return this.get('SELECT * FROM node_enrollments WHERE id = ?', r.lastInsertRowid);
  }

  findEnrollmentByTokenHash(tokenHash) {
    return this.get('SELECT * FROM node_enrollments WHERE token_hash = ?', tokenHash) || null;
  }

  markEnrollmentUsed(id, nodeId) {
    this.run('UPDATE node_enrollments SET used_at = ?, node_id = ? WHERE id = ?', now(), nodeId, id);
  }

  enqueueNodeCommand({ commandId, nodeId, type, payload = {}, revision = 0, supersedePending = false }) {
    return this.tx(() => {
      const ts = now();
      if (supersedePending) {
        this.run(
          `UPDATE node_commands SET status = 'superseded', completed_at = ?
           WHERE node_id = ? AND type = ? AND status IN ('pending', 'dispatched')`,
          ts, nodeId, type,
        );
      }
      this.run(
        `INSERT INTO node_commands(command_id, node_id, type, payload, revision, status, attempts, created_at)
         VALUES(?,?,?,?,?,'pending',0,?)`,
        commandId, nodeId, type, JSON.stringify(payload || {}), revision, ts,
      );
      if (revision > 0) {
        this.run('UPDATE nodes SET desired_revision = MAX(desired_revision, ?), updated_at = ? WHERE id = ?', revision, ts, nodeId);
      }
      return mapNodeCommand(this.get('SELECT * FROM node_commands WHERE command_id = ?', commandId));
    });
  }

  listPendingNodeCommands(nodeId, limit = 10) {
    return this.all(
      `SELECT * FROM node_commands WHERE node_id = ? AND status IN ('pending', 'dispatched') ORDER BY id ASC LIMIT ?`,
      nodeId, limit,
    ).map(mapNodeCommand);
  }

  listNodeCommands(nodeId, limit = 30) {
    return this.all('SELECT * FROM node_commands WHERE node_id = ? ORDER BY id DESC LIMIT ?', nodeId, limit).map(mapNodeCommand);
  }

  markCommandDispatched(commandId) {
    this.run("UPDATE node_commands SET status = 'dispatched', attempts = attempts + 1 WHERE command_id = ? AND status = 'pending'", commandId);
  }

  completeNodeCommand(commandId, { ok, error = null, result = null, revision = null }) {
    return this.tx(() => {
      const cmd = this.get('SELECT * FROM node_commands WHERE command_id = ?', commandId);
      if (!cmd) return null;
      const ts = now();
      this.run(
        `UPDATE node_commands SET status = ?, last_error = ?, result = ?, completed_at = ? WHERE command_id = ?`,
        ok ? 'applied' : 'failed', error, result ? JSON.stringify(result) : null, ts, commandId,
      );
      if (ok && revision !== null && revision > 0) {
        this.run('UPDATE nodes SET last_revision = MAX(last_revision, ?), updated_at = ? WHERE id = ?', revision, ts, cmd.node_id);
      }
      return mapNodeCommand(this.get('SELECT * FROM node_commands WHERE command_id = ?', commandId));
    });
  }

  // ---------- certificates ----------
  listCertificates() {
    return this.all('SELECT * FROM certificates ORDER BY domain').map((r) => ({
      id: r.id,
      domain: r.domain,
      certPem: r.cert_pem,
      keyPem: r.key_pem,
      san: JSON.parse(r.san || '[]'),
      issuer: r.issuer || '',
      notBefore: r.not_before ?? null,
      notAfter: r.not_after ?? null,
      fingerprint: r.fingerprint || '',
      source: r.source || 'uploaded',
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  getCertificate(id) {
    const r = this.get('SELECT * FROM certificates WHERE id = ?', id);
    if (!r) return null;
    return {
      id: r.id, domain: r.domain, certPem: r.cert_pem, keyPem: r.key_pem,
      san: JSON.parse(r.san || '[]'), issuer: r.issuer || '',
      notBefore: r.not_before ?? null, notAfter: r.not_after ?? null,
      fingerprint: r.fingerprint || '', source: r.source || 'uploaded',
      createdAt: r.created_at, updatedAt: r.updated_at,
    };
  }

  upsertCertificate({ domain, certPem, keyPem, san = [], issuer = '', notBefore = null, notAfter = null, fingerprint = '', source = 'uploaded' }) {
    const ts = now();
    this.run(
      `INSERT INTO certificates(domain, cert_pem, key_pem, san, issuer, not_before, not_after, fingerprint, source, created_at, updated_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(domain) DO UPDATE SET
         cert_pem = excluded.cert_pem, key_pem = excluded.key_pem, san = excluded.san,
         issuer = excluded.issuer, not_before = excluded.not_before, not_after = excluded.not_after,
         fingerprint = excluded.fingerprint, source = excluded.source, updated_at = excluded.updated_at`,
      domain, certPem, keyPem, JSON.stringify(san || []), issuer, notBefore, notAfter, fingerprint, source, ts, ts,
    );
    const row = this.get('SELECT id FROM certificates WHERE domain = ?', domain);
    return this.getCertificate(row.id);
  }

  deleteCertificate(id) {
    return this.run('DELETE FROM certificates WHERE id = ?', id).changes;
  }

  // ---------- audit ----------
  audit({ actor, action, detail, ip }) {
    this.run('INSERT INTO audit_log(ts, actor, action, detail, ip) VALUES(?,?,?,?,?)',
      now(), actor || null, action, detail ? (typeof detail === 'string' ? detail : JSON.stringify(detail)) : null, ip || null);
  }

  listAudit(limit = 100) {
    return this.all('SELECT * FROM audit_log ORDER BY id DESC LIMIT ?', limit);
  }

  // ---------- api tokens ----------
  listTokens() { return this.all('SELECT id, name, prefix, created_at AS createdAt, last_used_at AS lastUsedAt FROM api_tokens ORDER BY id DESC'); }

  createToken({ name, hash, prefix }) {
    const r = this.run('INSERT INTO api_tokens(name, token_hash, prefix, created_at) VALUES(?,?,?,?)', name, hash, prefix, now());
    return r.lastInsertRowid;
  }

  deleteToken(id) { return this.run('DELETE FROM api_tokens WHERE id = ?', id).changes; }

  findTokenByHash(hash) { return this.get('SELECT * FROM api_tokens WHERE token_hash = ?', hash) || null; }

  touchToken(id) { this.run('UPDATE api_tokens SET last_used_at = ? WHERE id = ?', now(), id); }
}
