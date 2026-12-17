import crypto from 'node:crypto';
import { badRequest, oneOf, str } from '../validate.mjs';

/**
 * Multi-Node Agent control-plane protocol definitions & validators (L1/L3).
 *
 * Implements docs/MULTI_NODE_AGENT.md §4 & §9:
 *  - Fixed command whitelist (zero arbitrary shell execution).
 *  - Deterministic config hashing so unchanged configs skip restarts.
 *  - Monotonic revision & `(node_id, sequence)` stats deduplication.
 *  - Clock-skew detection (>5 min warning).
 */

export const AGENT_PROTOCOL_VERSION = 1;
export const CLOCK_SKEW_WARN_MS = 5 * 60 * 1000;
export const HEARTBEAT_INTERVAL_MS = 10_000;
export const NODE_OFFLINE_AFTER_MS = 30_000;

export const ALLOWED_COMMANDS = Object.freeze([
  'apply_config',
  'restart_core',
  'stop_core',
  'start_core',
  'collect_diagnostics',
  'rotate_cert',
  'drain',
]);

export function configHash(config) {
  return crypto.createHash('sha256').update(canonicalJson(config)).digest('hex');
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function validateCommandType(type) {
  return oneOf(String(type || ''), 'Agent 命令类型', ALLOWED_COMMANDS);
}

export function validateHeartbeatPayload(body) {
  if (!body || typeof body !== 'object') throw badRequest('心跳负载无效');
  return {
    agentVersion: str(body.agentVersion || '0.0.0', 'agentVersion', { required: false, max: 32 }),
    coreVersion: str(body.coreVersion || '', 'coreVersion', { required: false, max: 32 }),
    coreState: oneOf(body.coreState || 'unknown', 'coreState', ['running', 'starting', 'stopping', 'stopped', 'error', 'missing', 'unknown']),
    revision: Number.isInteger(body.revision) && body.revision >= 0 ? body.revision : 0,
    configHash: str(body.configHash || '', 'configHash', { required: false, max: 128 }),
    cpu: Number.isFinite(Number(body.cpu)) ? Math.max(0, Math.min(100, Number(body.cpu))) : 0,
    memory: Number.isFinite(Number(body.memory)) ? Math.max(0, Math.min(100, Number(body.memory))) : 0,
    diskFree: Number.isFinite(Number(body.diskFree)) ? Math.max(0, Number(body.diskFree)) : 0,
    uptimeSeconds: Number.isFinite(Number(body.uptimeSeconds)) ? Math.max(0, Math.floor(Number(body.uptimeSeconds))) : 0,
    sentAt: Number.isFinite(Number(body.sentAt)) ? Number(body.sentAt) : null,
  };
}

export function validateStatsPayload(body) {
  if (!body || typeof body !== 'object') throw badRequest('统计负载无效');
  const sequence = Number(body.sequence);
  if (!Number.isInteger(sequence) || sequence < 0) throw badRequest('stats sequence 必须是非负整数');
  const users = Array.isArray(body.users) ? body.users : [];
  const normalizedUsers = [];
  for (const u of users) {
    if (!u || typeof u !== 'object' || !u.email) continue;
    const up = Math.max(0, Math.floor(Number(u.up) || 0));
    const down = Math.max(0, Math.floor(Number(u.down) || 0));
    if (up === 0 && down === 0) continue;
    normalizedUsers.push({ email: String(u.email), up, down });
  }
  const online = Array.isArray(body.online)
    ? body.online.filter((o) => o && o.email).map((o) => ({
      email: String(o.email),
      ip: String(o.ip || ''),
      connections: Math.max(0, Math.floor(Number(o.connections) || 0)),
      upload: Math.max(0, Math.floor(Number(o.upload) || 0)),
      download: Math.max(0, Math.floor(Number(o.download) || 0)),
    }))
    : [];
  return {
    sequence,
    sentAt: Number.isFinite(Number(body.sentAt)) ? Number(body.sentAt) : null,
    users: normalizedUsers,
    online,
  };
}

export function computeClockSkew(sentAt, receivedAt = Date.now()) {
  if (!Number.isFinite(sentAt) || sentAt <= 0) return { skewMs: 0, warning: false };
  const skewMs = sentAt - receivedAt;
  return { skewMs, warning: Math.abs(skewMs) > CLOCK_SKEW_WARN_MS };
}
