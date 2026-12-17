/**
 * Account domain rules (pure functions, no IO).
 *
 * An *account* is one logical user identified by its subscription token. It
 * owns quota, expiry, enable state and auto-disable reason. Each `clients` row
 * is a *node binding* (credential on one inbound) with its own on/off switch and
 * raw traffic counters. Account usage is always DERIVED as the sum of its
 * nodes' counters, so it can never drift.
 *
 * Every "remaining / expired / over quota / active" decision in the codebase
 * must go through this module. See docs/REMAKE_BLUEPRINT.md ADR-1.
 */

export const ACCOUNT_STATUS = Object.freeze({
  ACTIVE: 'active',
  DISABLED: 'disabled',
  EXPIRED: 'expired',
  QUOTA: 'quota',
});

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * Normalize anything account-like to the canonical shape. Accepts the joined
 * `client.account` object or (for legacy callers / tests) a bare client row.
 */
export function accountOf(client) {
  if (!client) return null;
  if (client.account) return client.account;
  return {
    token: client.subToken ?? client.sub_token ?? `client-${client.id}`,
    name: client.name ?? '',
    quotaBytes: num(client.quotaBytes ?? client.quota_bytes),
    expiresAt: client.expiresAt ?? client.expires_at ?? null,
    enabled: client.enabled === undefined ? true : Boolean(client.enabled),
    autoDisabled: Boolean(client.autoDisabled ?? client.auto_disabled),
    disabledReason: client.disabledReason ?? null,
    limitIp: num(client.limitIp ?? client.limit_ip),
    note: client.note ?? null,
    usedUp: num(client.usedUp ?? client.used_up),
    usedDown: num(client.usedDown ?? client.used_down),
  };
}

export function accountUsed(account) {
  return num(account?.usedUp) + num(account?.usedDown);
}

/** Bytes left, or null when unlimited. Never negative. */
export function remainingBytes(account) {
  const quota = num(account?.quotaBytes);
  if (quota <= 0) return null;
  return Math.max(0, quota - accountUsed(account));
}

export function isExpired(account, at = Date.now()) {
  const exp = account?.expiresAt;
  return Boolean(exp) && Number(exp) <= at;
}

export function isOverQuota(account) {
  const quota = num(account?.quotaBytes);
  return quota > 0 && accountUsed(account) >= quota;
}

/**
 * Status precedence: an explicitly disabled account reports its auto-disable
 * reason when there is one, otherwise `disabled`; then expiry; then quota.
 */
export function accountStatus(account, at = Date.now()) {
  if (!account) return ACCOUNT_STATUS.DISABLED;
  if (!account.enabled) {
    if (account.autoDisabled && account.disabledReason === 'expired') return ACCOUNT_STATUS.EXPIRED;
    if (account.autoDisabled && account.disabledReason === 'quota') return ACCOUNT_STATUS.QUOTA;
    return ACCOUNT_STATUS.DISABLED;
  }
  if (isExpired(account, at)) return ACCOUNT_STATUS.EXPIRED;
  if (isOverQuota(account)) return ACCOUNT_STATUS.QUOTA;
  return ACCOUNT_STATUS.ACTIVE;
}

export function accountIsActive(account, at = Date.now()) {
  return accountStatus(account, at) === ACCOUNT_STATUS.ACTIVE;
}

/** A node binding is pushed to the core only if the node AND its account are usable. */
export function clientIsActive(client, at = Date.now()) {
  if (!client || !client.enabled) return false;
  return accountIsActive(accountOf(client), at);
}

export function usagePercent(account) {
  const quota = num(account?.quotaBytes);
  if (quota <= 0) return 0;
  return Math.min(100, Math.round((accountUsed(account) / quota) * 1000) / 10);
}

/**
 * Values for the `subscription-userinfo` header across one or more accounts
 * (custom subscription groups may span several accounts):
 *  - upload/download: summed;
 *  - total: summed when every account is limited, otherwise 0 (= unlimited);
 *  - expire: earliest non-empty expiry in UNIX seconds, 0 when never.
 */
export function aggregateUserinfo(accounts) {
  const unique = new Map();
  for (const a of accounts || []) if (a) unique.set(a.token, a);
  let upload = 0;
  let download = 0;
  let total = 0;
  let unlimited = unique.size === 0;
  let expire = 0;
  for (const a of unique.values()) {
    upload += num(a.usedUp);
    download += num(a.usedDown);
    const quota = num(a.quotaBytes);
    if (quota > 0) total += quota; else unlimited = true;
    if (a.expiresAt) expire = expire ? Math.min(expire, Number(a.expiresAt)) : Number(a.expiresAt);
  }
  return {
    upload: Math.max(0, Math.floor(upload)),
    download: Math.max(0, Math.floor(download)),
    total: unlimited ? 0 : Math.floor(total),
    expire: expire ? Math.floor(expire / 1000) : 0,
  };
}

export function userinfoHeader(info) {
  return `upload=${info.upload}; download=${info.download}; total=${info.total}; expire=${info.expire}`;
}

/**
 * Build an account from legacy per-row data (migration from v1.1 where quota
 * and expiry lived on every clients row of a shared sub_token).
 *  - quota: max of rows when every row is limited, else unlimited. (v1.1 group
 *    edits replicated one value to every node, so max == intended value.)
 *  - expiry: earliest non-empty (matches what clients previously displayed).
 *  - enabled: any row enabled. Auto-disabled when every disabled row was auto.
 */
export function deriveAccountFromRows(rows, at = Date.now()) {
  const list = (rows || []).slice().sort((a, b) => num(a.id) - num(b.id));
  if (!list.length) return null;
  const first = list[0];
  const quotas = list.map((r) => num(r.quota_bytes ?? r.quotaBytes));
  const quota = quotas.every((q) => q > 0) ? Math.max(...quotas) : 0;
  const exps = list.map((r) => r.expires_at ?? r.expiresAt).filter(Boolean).map(Number);
  const expiresAt = exps.length ? Math.min(...exps) : null;
  const enabledRows = list.filter((r) => Boolean(r.enabled));
  const disabledRows = list.filter((r) => !r.enabled);
  const allAuto = disabledRows.length > 0 && disabledRows.every((r) => Boolean(r.auto_disabled ?? r.autoDisabled));
  const enabled = enabledRows.length > 0;
  let disabledReason = null;
  if (!enabled && allAuto) disabledReason = expiresAt && expiresAt <= at ? 'expired' : 'quota';
  return {
    token: first.sub_token ?? first.subToken,
    name: first.name || 'client',
    quotaBytes: quota,
    expiresAt,
    enabled,
    autoDisabled: !enabled && allAuto,
    disabledReason,
    limitIp: num(first.limit_ip ?? first.limitIp),
    note: first.note ?? null,
    createdAt: Math.min(...list.map((r) => num(r.created_at ?? r.createdAt) || at)),
  };
}
