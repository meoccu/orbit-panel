import { EventEmitter } from 'node:events';
import { dayKey, now, randomToken, sha256, uuid } from '../util.mjs';
import { badRequest, notFound, unauthorized } from '../validate.mjs';
import {
  AGENT_PROTOCOL_VERSION,
  HEARTBEAT_INTERVAL_MS,
  NODE_OFFLINE_AFTER_MS,
  computeClockSkew,
  configHash,
  validateCommandType,
  validateHeartbeatPayload,
  validateStatsPayload,
} from './protocol.mjs';

/**
 * Multi-Node Agent Control Plane Gateway (docs/MULTI_NODE_AGENT.md §3-8).
 *
 * Key latency & efficiency properties:
 *  - Push-first delivery: active long-poll / stream waiters are woken immediately
 *    (<5ms) when a command or config revision is enqueued — zero 1s polling waste.
 *  - Config hash short-circuit & revision coalescing: unchanged configs are never
 *    re-pushed, and rapid consecutive edits supersede older pending revisions so
 *    the remote agent restarts only ONCE.
 *  - Idempotent `(node_id, sequence)` stats ingestion in a single SQLite tx.
 *  - Zero data-plane proxying through the control plane.
 */
export class AgentGateway extends EventEmitter {
  constructor({ store, logger, stats = null }) {
    super();
    this.store = store;
    this.logger = logger;
    this.stats = stats;
    // nodeId -> Set<resolveFn> for instant push wakeups on /agent/v1/sync
    this.waiters = new Map();
    // nodeId -> latest online user snapshot reported by remote agent
    this.remoteOnline = new Map();
  }

  /**
   * Direct one-server-one-token node creation: creates the node immediately
   * with a dedicated `orb_agent_*` bearer token so the VPS agent can connect
   * directly without a separate enrollment round-trip.
   */
  createDirectNode({ name, region = '', publicHost = null, labels = {} }) {
    const uid = `node-${uuid()}`;
    const agentToken = `orb_agent_${randomToken(32)}`;
    const node = this.store.createNode({
      nodeUid: uid,
      name,
      region,
      publicHost,
      labels,
      status: 'pending',
      tokenHash: sha256(agentToken),
    });
    this.logger.info(`已创建节点 ${node.name} (#${node.id}) 并分配独立 Agent Token`);
    return { node, agentToken, heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS };
  }

  rotateNodeToken(nodeId) {
    const node = this.store.getNode(nodeId);
    if (!node) throw notFound('节点不存在');
    const agentToken = `orb_agent_${randomToken(32)}`;
    const updated = this.store.updateNode(node.id, { tokenHash: sha256(agentToken) });
    this.logger.info(`已轮换节点 ${node.name} (#${node.id}) 的 Agent Token`);
    return { node: updated, agentToken };
  }

  createEnrollment({ name, region = '', publicHost = null, labels = {}, ttlMinutes = 30 }) {
    const rawToken = `orb_enroll_${randomToken(24)}`;
    const expiresAt = now() + Math.max(5, Math.min(1440, Number(ttlMinutes) || 30)) * 60 * 1000;
    const row = this.store.createNodeEnrollment({
      name,
      region,
      publicHost,
      labels,
      tokenHash: sha256(rawToken),
      expiresAt,
    });
    return { id: row.id, token: rawToken, name, region, publicHost, expiresAt };
  }

  enroll({ token, nodeUid, agentVersion = '1.0.0', coreVersion = '', certFingerprint = null, certExpiresAt = null }) {
    if (!token) throw unauthorized('缺少注册令牌');
    const enrollment = this.store.findEnrollmentByTokenHash(sha256(String(token).trim()));
    if (!enrollment) throw unauthorized('注册令牌无效');
    if (enrollment.used_at) throw badRequest('注册令牌已被使用');
    if (enrollment.expires_at <= now()) throw badRequest('注册令牌已过期');

    const uid = nodeUid || `node-${uuid()}`;
    const agentToken = `orb_agent_${randomToken(32)}`;
    const node = this.store.createNode({
      nodeUid: uid,
      name: enrollment.name,
      region: enrollment.region,
      publicHost: enrollment.public_host,
      labels: JSON.parse(enrollment.labels || '{}'),
      status: 'online',
      agentVersion,
      coreVersion,
      tokenHash: sha256(agentToken),
      certFingerprint,
      certExpiresAt,
    });
    this.store.markEnrollmentUsed(enrollment.id, node.id);
    this.logger.info(`远程节点已注册: ${node.name} (#${node.id}, ${node.nodeUid})`);
    return {
      protocolVersion: AGENT_PROTOCOL_VERSION,
      node,
      agentToken,
      heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
    };
  }

  authenticateAgent(authHeader) {
    const raw = String(authHeader || '').trim();
    if (!raw.startsWith('Bearer orb_agent_')) throw unauthorized('无效的 Agent 凭据');
    const token = raw.slice(7).trim();
    const node = this.store.findNodeByTokenHash(sha256(token));
    if (!node) throw unauthorized('未知的 Agent 凭据');
    return node;
  }

  handleHeartbeat(node, body) {
    const hb = validateHeartbeatPayload(body);
    const ts = now();
    const skew = computeClockSkew(hb.sentAt, ts);
    if (skew.warning) {
      this.logger.warn(`节点 ${node.name} 时钟偏差 ${Math.round(skew.skewMs / 1000)}s`);
    }
    const updated = this.store.updateNode(node.id, {
      status: node.status === 'draining' || node.status === 'maintenance' ? node.status : 'online',
      agentVersion: hb.agentVersion || node.agentVersion,
      coreVersion: hb.coreVersion || node.coreVersion,
      coreState: hb.coreState,
      lastSeenAt: ts,
      lastRevision: Math.max(node.lastRevision || 0, hb.revision),
      clockSkewMs: skew.skewMs,
      metrics: { cpu: hb.cpu, memory: hb.memory, diskFree: hb.diskFree, uptimeSeconds: hb.uptimeSeconds, updatedAt: ts },
    });
    return {
      ok: true,
      serverTime: ts,
      clockSkewWarning: skew.warning,
      desiredRevision: updated.desiredRevision,
      heartbeatIntervalMs: HEARTBEAT_INTERVAL_MS,
      pendingCommands: this.store.listPendingNodeCommands(node.id, 10).length,
    };
  }

  /**
   * Push a full sing-box config revision to a remote node.
   * Short-circuits if the canonical hash matches the already-applied config,
   * and supersedes any older pending apply_config commands so rapid edits only
   * cause a single restart on the agent.
   */
  pushConfig(nodeId, config, { force = false } = {}) {
    const node = this.store.getNode(nodeId);
    if (!node) throw notFound('节点不存在');
    const hash = configHash(config);
    if (!force && node.configHash === hash && node.lastRevision >= node.desiredRevision && node.desiredRevision > 0) {
      return { skipped: true, reason: 'unchanged', hash, revision: node.lastRevision };
    }
    const nextRevision = Math.max(node.desiredRevision || 0, node.lastRevision || 0) + 1;
    const commandId = uuid();
    const cmd = this.store.enqueueNodeCommand({
      commandId,
      nodeId: node.id,
      type: 'apply_config',
      payload: { config, hash, revision: nextRevision },
      revision: nextRevision,
      supersedePending: true,
    });
    this.store.updateNode(node.id, { configHash: hash, desiredRevision: nextRevision });
    this.wakeNode(node.id);
    return { skipped: false, command: cmd, hash, revision: nextRevision };
  }

  dispatchCommand(nodeId, type, payload = {}) {
    const node = this.store.getNode(nodeId);
    if (!node) throw notFound('节点不存在');
    const validType = validateCommandType(type);
    const cmd = this.store.enqueueNodeCommand({
      commandId: uuid(),
      nodeId: node.id,
      type: validType,
      payload,
      supersedePending: validType === 'restart_core',
    });
    this.wakeNode(node.id);
    return cmd;
  }

  /**
   * Long-poll / push-waiter sync endpoint: returns immediately if commands are
   * pending, otherwise parks up to `waitMs` and wakes in <5ms upon enqueue.
   */
  async syncCommands(node, { waitMs = 20_000 } = {}) {
    this.store.updateNode(node.id, {
      lastSeenAt: now(),
      status: node.status === 'draining' || node.status === 'maintenance' ? node.status : 'online',
    });
    let pending = this.store.listPendingNodeCommands(node.id, 10);
    if (!pending.length && waitMs > 0) {
      await this.waitForWake(node.id, Math.min(30_000, waitMs));
      pending = this.store.listPendingNodeCommands(node.id, 10);
    }
    for (const cmd of pending) this.store.markCommandDispatched(cmd.commandId);
    return { commands: pending, serverTime: now() };
  }

  handleCommandResult(node, commandId, { ok, error = null, result = null, revision = null }) {
    const updated = this.store.completeNodeCommand(commandId, { ok: Boolean(ok), error, result, revision });
    if (!updated) throw notFound('命令不存在');
    if (updated.nodeId !== node.id) throw unauthorized('无权上报该命令');
    this.emit('command_result', { node, command: updated });
    return { ok: true, command: updated };
  }

  /**
   * Idempotent stats ingestion keyed by `(node_id, sequence)`.
   * Duplicate or out-of-order already-processed sequences are safely acked
   * without double-counting user traffic.
   */
  handleStats(node, body) {
    const payload = validateStatsPayload(body);
    const ts = now();
    const skew = computeClockSkew(payload.sentAt, ts);
    if (payload.sequence <= (node.lastStatsSeq || 0)) {
      return { ok: true, duplicate: true, ackSequence: node.lastStatsSeq, clockSkewWarning: skew.warning };
    }
    const day = dayKey(ts);
    let appliedUsers = 0;
    this.store.tx(() => {
      for (const u of payload.users) {
        const client = this.store.getClientByEmail(u.email);
        if (!client) continue;
        this.store.addTraffic(client.id, u.up, u.down, day);
        this.store.touchSeen([client.id], ts);
        appliedUsers++;
      }
      this.store.updateNode(node.id, { lastStatsSeq: payload.sequence, lastSeenAt: ts, clockSkewMs: skew.skewMs });
    });
    this.remoteOnline.set(node.id, { at: ts, online: payload.online });
    return { ok: true, duplicate: false, ackSequence: payload.sequence, appliedUsers, clockSkewWarning: skew.warning };
  }

  listNodesWithHealth() {
    const ts = now();
    return this.store.listNodes().map((n) => {
      const isLocal = n.id === 1 || n.nodeUid === 'local';
      const offline = !isLocal && (!n.lastSeenAt || ts - n.lastSeenAt > NODE_OFFLINE_AFTER_MS);
      const effectiveStatus = offline && n.status === 'online' ? 'offline' : n.status;
      return {
        ...n,
        isLocal,
        effectiveStatus,
        revisionLag: Math.max(0, (n.desiredRevision || 0) - (n.lastRevision || 0)),
        clockSkewWarning: Math.abs(n.clockSkewMs || 0) > 5 * 60 * 1000,
      };
    });
  }

  waitForWake(nodeId, timeoutMs) {
    return new Promise((resolve) => {
      let set = this.waiters.get(nodeId);
      if (!set) { set = new Set(); this.waiters.set(nodeId, set); }
      const done = () => {
        clearTimeout(timer);
        set.delete(done);
        if (!set.size) this.waiters.delete(nodeId);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      timer.unref?.();
      set.add(done);
    });
  }

  wakeNode(nodeId) {
    const set = this.waiters.get(nodeId);
    if (!set) return;
    for (const fn of [...set]) fn();
  }

  close() {
    for (const set of this.waiters.values()) {
      for (const fn of [...set]) fn();
    }
    this.waiters.clear();
  }
}
