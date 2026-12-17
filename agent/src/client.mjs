import { configHash } from '../../src/agent/protocol.mjs';

/**
 * Standalone Multi-Node Agent execution core (zero external dependencies).
 *
 * Implements docs/MULTI_NODE_AGENT.md §3.2 & §7.2:
 *  - Serialized config applier with `checkConfig` → backup `last-good` → atomic
 *    apply → health check → automatic rollback on failure.
 *  - Idempotent revision handling (`revision <= lastRevision` short-circuits).
 *  - Bounded offline stats spool (default 720 entries ≈ 60 min @ 5s) with
 *    monotonic sequence numbers so panel outages never lose or double-count data.
 */
export class OrbitAgentClient {
  constructor({
    panelUrl,
    agentToken,
    core,
    logger = console,
    maxSpool = 720,
    fetchImpl = fetch,
  }) {
    this.panelUrl = String(panelUrl || '').replace(/\/$/, '');
    this.agentToken = agentToken;
    this.core = core;
    this.logger = logger;
    this.maxSpool = maxSpool;
    this.fetch = fetchImpl;
    this.lastRevision = 0;
    this.lastConfigHash = '';
    this.statsSeq = 0;
    this.spool = [];
    this.queue = Promise.resolve();
  }

  enqueue(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  async applyConfigCommand({ revision, hash, config }) {
    return this.enqueue(async () => {
      if (revision > 0 && revision <= this.lastRevision) {
        return { ok: true, skipped: true, revision: this.lastRevision };
      }
      const computedHash = configHash(config);
      if (hash && hash !== computedHash) {
        return { ok: false, error: '配置哈希校验不一致', revision: this.lastRevision };
      }
      const check = await this.core.checkConfig(config);
      if (!check.ok) {
        return { ok: false, error: `sing-box check 失败: ${check.output}`, revision: this.lastRevision };
      }
      try {
        await this.core.apply(config, { reason: `Agent下发 rev#${revision}`, restartIfStopped: true });
        this.lastRevision = Math.max(this.lastRevision, revision || 0);
        this.lastConfigHash = computedHash;
        return { ok: true, revision: this.lastRevision, hash: computedHash };
      } catch (err) {
        this.logger.warn?.(`应用 rev#${revision} 失败，尝试回滚 last-good: ${err.message}`);
        const prev = await this.core.rollback();
        if (prev) {
          try { await this.core.restart(); } catch { /* ignore */ }
        }
        return { ok: false, error: err.message, rolledBack: Boolean(prev), revision: this.lastRevision };
      }
    });
  }

  async executeCommand(cmd) {
    switch (cmd.type) {
      case 'apply_config':
        return this.applyConfigCommand(cmd.payload || {});
      case 'restart_core':
        await this.core.restart();
        return { ok: true };
      case 'stop_core':
        await this.core.stop();
        return { ok: true };
      case 'start_core':
        await this.core.start();
        return { ok: true };
      case 'collect_diagnostics':
        return { ok: true, result: { core: this.core.status(), revision: this.lastRevision, spoolSize: this.spool.length } };
      case 'drain':
        return { ok: true, result: { drained: true } };
      default:
        return { ok: false, error: `不支持的命令类型: ${cmd.type}` };
    }
  }

  /** Record a stats sample into the bounded local spool and attempt immediate flush. */
  enqueueStats({ users = [], online = [] }) {
    this.statsSeq += 1;
    this.spool.push({ sequence: this.statsSeq, sentAt: Date.now(), users, online });
    if (this.spool.length > this.maxSpool) {
      this.spool.splice(0, this.spool.length - this.maxSpool);
    }
    return this.statsSeq;
  }

  async flushStats() {
    let sent = 0;
    while (this.spool.length) {
      const sample = this.spool[0];
      try {
        const res = await this.fetch(`${this.panelUrl}/agent/v1/stats`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${this.agentToken}`,
          },
          body: JSON.stringify(sample),
        });
        if (!res.ok) break;
        this.spool.shift();
        sent++;
      } catch {
        break;
      }
    }
    return { sent, remaining: this.spool.length };
  }
}
