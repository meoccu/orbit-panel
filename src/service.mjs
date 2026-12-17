import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import dns from 'node:dns';
import net from 'node:net';
import tls from 'node:tls';
import dgram from 'node:dgram';
import {
  buildCoreConfig,
  clientIsActive,
  defaultClientCredential,
  generateRealityKeypair,
  inboundTagFor,
  normalizeInboundInput,
  PROTOCOLS,
  ssKeyBytes,
} from './core/config.mjs';
import {
  aggregateQuota,
  base64Subscription,
  buildBundle,
  clashYaml,
  detectFormat,
  linksText,
  singboxJson,
  subscriptionHeaders,
  surgeConf,
} from './core/subscription.mjs';
import { ipv6Scope, isUsableIpv6 } from './domain/endpoints.mjs';
import { classifyCertExpiry, inspectCertificatePem } from './domain/cert.mjs';
import { renderSubscriptionPage } from './core/sub-page.mjs';
import { hashPassword } from './auth.mjs';
import { HttpError, badRequest, conflict, int, isBase64Key, isEmailLike, isUuid, notFound, str } from './validate.mjs';
import { now, parseSize, randomKey, randomToken, uuid } from './util.mjs';
import {
  accountIsActive,
  accountOf,
  accountStatus,
  accountUsed,
  isExpired,
  isOverQuota,
  remainingBytes,
  usagePercent,
} from './domain/account.mjs';

const RESERVED_PORTS = (settings) => [settings.panel.port, settings.core.clashPort, settings.core.v2rayPort];
const DEFER_RESTART_MS = 1800;

function slug(value) {
  return String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 18) || 'user';
}

function fillSeries(rows, days) {
  const map = new Map(rows.map((r) => [r.day, r]));
  const out = [];
  const today = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(today.getTime() - i * 86400000);
    const p = (n) => String(n).padStart(2, '0');
    const key = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    const row = map.get(key);
    out.push({ day: key, up: row?.up || 0, down: row?.down || 0 });
  }
  return out;
}

export class OrbitService {
  constructor({ config, store, settings, core, stats, logger, logTail, agentGateway = null }) {
    this.config = config;
    this.store = store;
    this.settings = settings;
    this.core = core;
    this.stats = stats;
    this.logger = logger;
    this.logTail = logTail;
    this.agentGateway = agentGateway;
    this.startedAt = now();
    this.cpuSnapshot = null;
    this.coreMeta = null;
    this.stats.setReloader(() => this.applyCore('自动策略触发'));
  }

  audit(ctx, action, detail) {
    this.store.audit({ actor: ctx?.actor || 'system', action, detail, ip: ctx?.ip });
  }

  // ------------------------------------------------------------- config

  inboundMapWithClients() {
    const map = new Map();
    for (const inbound of this.store.listInboundsWithCounts()) {
      map.set(inbound.id, { ...inbound, clients: this.store.listClientsByInbound(inbound.id) });
    }
    return map;
  }

  buildConfig(inbounds, at = now(), { nodeId = null } = {}) {
    return buildCoreConfig({
      inbounds,
      settings: this.settings.get(),
      secrets: this.settings.secrets(),
      paths: this.config.dirs,
      at,
      v2rayApi: nodeId && Number(nodeId) !== 1 ? true : this.core.supportsV2rayApi(),
      nodeId,
    });
  }

  nodeMap() {
    return new Map(this.store.listNodes().map((n) => [n.id, n]));
  }

  async preflight(inbounds, { nodeId = 1 } = {}) {
    if (Number(nodeId) !== 1) return { ok: true, skipped: true, output: '远程节点由 Agent 本地校验' };
    if (!(await this.core.exists())) return { ok: true, skipped: true, output: '内核未安装，跳过预校验' };
    const { config } = this.buildConfig(inbounds, now(), { nodeId: 1 });
    const res = await this.core.checkConfig(config);
    if (!res.ok) throw new HttpError(400, 'CORE_CONFIG_INVALID', `sing-box 校验失败：${res.output}`, res.output);
    return res;
  }

  pushRemoteNodes(inbounds, at = now()) {
    if (!this.agentGateway) return;
    for (const node of this.store.listNodes()) {
      if (node.id === 1 || node.nodeUid === 'local') continue;
      try {
        const { config } = this.buildConfig(inbounds, at, { nodeId: node.id });
        this.agentGateway.pushConfig(node.id, config);
      } catch (err) {
        this.logger.warn(`自动推送节点 ${node.name} 配置失败: ${err.message}`);
      }
    }
  }

  async applyCore(reason = '配置变更', { deferRestartMs = 0 } = {}) {
    const at = now();
    const inbounds = [...this.inboundMapWithClients().values()];
    const meta = this.buildConfig(inbounds, at, { nodeId: 1 });
    this.coreMeta = meta.meta;
    let status;
    try {
      status = await this.core.apply(meta.config, { reason, deferRestartMs });
    } catch (err) {
      this.logger.error(`应用配置失败: ${err.message}`);
      throw err;
    }
    this.pushRemoteNodes(inbounds, at);
    this.stats.refreshClients();
    return { status, meta: meta.meta };
  }

  async previewConfig({ nodeId = 1 } = {}) {
    const inbounds = [...this.inboundMapWithClients().values()];
    const meta = this.buildConfig(inbounds, now(), { nodeId });
    const check = Number(nodeId) === 1
      ? await this.core.checkConfig(meta.config)
      : { ok: true, output: `节点 #${nodeId} 配置预览（由远程 Agent 本地执行 sing-box check）` };
    return { config: maskConfig(meta.config), check, meta: meta.meta };
  }

  async startCore() {
    if (this.core.state === 'running') return this.core.status();
    await this.applyCore('手动启动');
    if (this.core.state === 'running') return this.core.status();
    return this.core.start();
  }

  async stopCore() {
    return this.core.stop();
  }

  async restartCore() {
    const { status } = await this.applyCore('手动重启');
    if (status?.state === 'running') return status;
    return this.core.start();
  }

  // ------------------------------------------------------------- inbounds

  clientView(client, onlineEmails) {
    const acc = accountOf(client);
    const used = (client.usedUp || 0) + (client.usedDown || 0);
    return {
      ...client,
      used,
      accountUsed: accountUsed(acc),
      accountEnabled: acc.enabled,
      accountAutoDisabled: acc.autoDisabled,
      disabledReason: acc.disabledReason,
      accountStatus: accountStatus(acc),
      active: clientIsActive(client),
      online: onlineEmails.has(client.email),
      remainingBytes: remainingBytes(acc),
      usagePercent: usagePercent(acc),
    };
  }

  listInbounds() {
    this.stats.markUiActive?.();
    const snap = this.stats.getSnapshot();
    const onlineByInbound = new Map();
    const onlineEmails = new Set(snap.online.map((o) => o.email));
    for (const o of snap.online) {
      if (!o.inboundId) continue;
      onlineByInbound.set(o.inboundId, (onlineByInbound.get(o.inboundId) || 0) + 1);
    }
    const nodes = this.nodeMap();
    const map = this.inboundMapWithClients();
    return [...map.values()].map((inbound) => {
      const node = nodes.get(inbound.nodeId || 1) || null;
      const clients = inbound.clients.map((c) => this.clientView(c, onlineEmails));
      const active = clients.filter((c) => c.active).length;
      return {
        ...inbound,
        nodeName: node?.name || '本机',
        nodePublicHost: node?.publicHost || null,
        nodeRegion: node?.region || '',
        nodeStatus: node?.status || 'online',
        clients,
        activeClients: active,
        onlineCount: onlineByInbound.get(inbound.id) || 0,
        usedBytes: clients.reduce((sum, c) => sum + c.used, 0),
        status: !inbound.enabled ? 'disabled' : active === 0 ? 'empty' : 'ready',
      };
    });
  }

  getInbound(id) {
    const inbound = this.listInbounds().find((i) => i.id === Number(id));
    if (!inbound) throw notFound('入站不存在');
    return inbound;
  }

  checkPort(port, listen, excludeId = null, nodeId = 1) {
    const targetNodeId = Number(nodeId) || 1;
    const settings = this.settings.get();
    if (targetNodeId === 1 && RESERVED_PORTS(settings).includes(port)) {
      throw conflict(`端口 ${port} 已被面板或内核 API 占用`, 'PORT_IN_USE');
    }
    const wildcard = listen === '0.0.0.0' || listen === '::';
    for (const other of this.store.listInbounds()) {
      if (other.id === excludeId || !other.enabled) continue;
      if ((other.nodeId || 1) !== targetNodeId) continue;
      if (other.port !== port) continue;
      const otherWildcard = other.listen === '0.0.0.0' || other.listen === '::';
      if (wildcard || otherWildcard || other.listen === listen) {
        throw conflict(`端口 ${port} 已被同节点入站「${other.remark}」占用`, 'PORT_IN_USE');
      }
    }
  }

  async createInbound(input, ctx) {
    const norm = normalizeInboundInput(input);
    const nodeId = input.nodeId !== undefined && input.nodeId !== null ? int(input.nodeId, '节点 ID', { min: 1 }) : 1;
    if (!this.store.getNode(nodeId)) throw notFound('所属节点不存在');
    const advanced = this.normalizeAdvanced(input.advanced);
    this.checkPort(norm.port, norm.listen, null, nodeId);
    const map = this.inboundMapWithClients();
    const tag = this.uniqueTag(norm.protocol, norm.port, map);
    const candidate = { ...norm, nodeId, advanced, tag, id: 0, clients: [this.syntheticClient(norm)] };
    map.set(0, candidate);
    await this.preflight([...map.values()], { nodeId });
    const created = this.store.createInbound({ ...norm, nodeId, advanced, tag });
    this.audit(ctx, 'inbound.create', { id: created.id, nodeId, remark: created.remark, protocol: created.protocol, port: created.port });
    let status;
    let defaultClient = null;
    try {
      if (input.autoClient) {
        defaultClient = (await this.createClient(created.id, { name: 'default', note: '创建入站时自动生成' }, ctx, { deferApply: true })).client;
      }
      status = (await this.applyCore(`新增入站 ${created.remark}`, { deferRestartMs: DEFER_RESTART_MS })).status;
    } catch (err) {
      this.store.deleteInbound(created.id);
      await this.applyCore('回滚新增入站').catch(() => {});
      throw err;
    }
    return { inbound: this.getInbound(created.id), client: defaultClient, core: status };
  }

  syntheticClient(inbound) {
    const credential = defaultClientCredential(inbound.protocol, inbound);
    return {
      id: -1,
      name: '__preflight__',
      email: `preflight-${Math.random().toString(36).slice(2, 8)}@orbit.local`,
      uuid: credential.uuid || uuid(),
      password: inbound.protocol === 'shadowsocks' ? randomKey(ssKeyBytes(inbound.options?.method)) : (credential.password || randomToken(18)),
      flow: inbound.options?.flow || null,
      enabled: true,
      quotaBytes: 0,
      usedUp: 0,
      usedDown: 0,
      expiresAt: null,
      limitIp: 0,
    };
  }

  uniqueTag(protocol, port, map) {
    let tag = inboundTagFor(0, protocol, port).replace(/-0$/, '');
    let n = 1;
    const used = new Set([...map.values()].map((i) => i.tag));
    while (Array.from(used).includes(tag)) tag = `${protocol}-${port}-${++n}`;
    return tag;
  }

  normalizeAdvanced(value) {
    if (value === undefined || value === null || value === '') return {};
    let obj = value;
    if (typeof value === 'string') {
      try { obj = JSON.parse(value); } catch { throw badRequest('高级参数必须是合法 JSON 对象'); }
    }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw badRequest('高级参数必须是 JSON 对象');
    const text = JSON.stringify(obj);
    if (text.length > 200 * 1024) throw badRequest('高级参数不能超过 200KB');
    const stack = [obj];
    while (stack.length) {
      const current = stack.pop();
      for (const [key, val] of Object.entries(current)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') throw badRequest('高级参数包含非法字段名');
        if (val && typeof val === 'object' && !Array.isArray(val)) stack.push(val);
      }
    }
    for (const reserved of ['type', 'tag', 'listen', 'listen_port', 'users']) {
      if (obj[reserved] !== undefined) throw badRequest(`高级参数不能覆盖 ${reserved}（由面板管理）`);
    }
    return JSON.parse(text);
  }

  async updateInbound(id, input, ctx) {
    const existing = this.store.getInbound(id);
    if (!existing) throw notFound('入站不存在');
    if (input.protocol && input.protocol !== existing.protocol && this.store.listClientsByInbound(id).length) {
      throw badRequest('该入站已有客户端，不能更换协议；请新建入站');
    }
    const nodeId = input.nodeId !== undefined && input.nodeId !== null ? int(input.nodeId, '节点 ID', { min: 1 }) : (existing.nodeId || 1);
    if (!this.store.getNode(nodeId)) throw notFound('所属节点不存在');
    const norm = normalizeInboundInput(input, existing);
    const advanced = input.advanced !== undefined ? this.normalizeAdvanced(input.advanced) : (existing.advanced || {});
    this.checkPort(norm.port, norm.listen, existing.id, nodeId);
    const map = this.inboundMapWithClients();
    const current = map.get(existing.id);
    if (!current) throw notFound('入站不存在');
    const candidate = { ...current, ...norm, nodeId, advanced, id: existing.id };
    if (!candidate.clients.length) candidate.clients = [this.syntheticClient(candidate)];
    map.set(existing.id, candidate);
    await this.preflight([...map.values()], { nodeId });
    this.store.updateInbound(id, {
      node_id: nodeId,
      remark: norm.remark,
      protocol: norm.protocol,
      listen: norm.listen,
      port: norm.port,
      enabled: norm.enabled,
      options: norm.options,
      tls: norm.tls,
      transport: norm.transport,
      advanced,
      external_host: norm.externalHost,
      external_port: norm.externalPort,
    });
    this.audit(ctx, 'inbound.update', { id, nodeId, remark: norm.remark, protocol: norm.protocol, port: norm.port, advancedKeys: Object.keys(advanced) });
    let status;
    try {
      status = (await this.applyCore(`更新入站 ${norm.remark}`, { deferRestartMs: DEFER_RESTART_MS })).status;
    } catch (err) {
      this.store.updateInbound(id, {
        node_id: existing.nodeId || 1,
        remark: existing.remark, protocol: existing.protocol, listen: existing.listen, port: existing.port,
        enabled: existing.enabled, options: existing.options, tls: existing.tls, transport: existing.transport,
        advanced: existing.advanced,
        external_host: existing.externalHost, external_port: existing.externalPort,
      });
      throw err;
    }
    return { inbound: this.getInbound(id), core: status };
  }

  async deleteInbound(id, ctx) {
    const existing = this.store.getInbound(id);
    if (!existing) throw notFound('入站不存在');
    this.store.deleteInbound(id);
    this.audit(ctx, 'inbound.delete', { id, remark: existing.remark });
    const { status } = await this.applyCore(`删除入站 ${existing.remark}`, { deferRestartMs: DEFER_RESTART_MS });
    return { core: status };
  }

  async toggleInbound(id, enabled, ctx) {
    const existing = this.store.getInbound(id);
    if (!existing) throw notFound('入站不存在');
    if (enabled) this.checkPort(existing.port, existing.listen, existing.id, existing.nodeId || 1);
    this.store.updateInbound(id, { enabled: !!enabled });
    this.audit(ctx, 'inbound.toggle', { id, remark: existing.remark, enabled: !!enabled });
    const { status } = await this.applyCore(`${enabled ? '启用' : '停用'}入站 ${existing.remark}`, { deferRestartMs: DEFER_RESTART_MS });
    return { inbound: this.getInbound(id), core: status };
  }

  // ------------------------------------------------------------- clients

  listClients(search = '') {
    const snap = this.stats.getSnapshot();
    const online = new Set(snap.online.map((o) => o.email));
    return this.store.listClients({ search }).map((c) => this.clientView(c, online));
  }

  clientGroupView(members, baseUrl = '') {
    const snap = this.stats.getSnapshot();
    const online = new Set(snap.online.map((o) => o.email));
    const inboundById = new Map(this.store.listInbounds().map((ib) => [ib.id, ib]));
    const views = members.map((c) => {
      const ib = inboundById.get(c.inboundId);
      return this.clientView({
        ...c,
        inboundRemark: c.inboundRemark || ib?.remark,
        protocol: c.protocol || ib?.protocol,
        port: c.port || ib?.port,
      }, online);
    });
    const first = views[0];
    const token = first.subToken;
    const acc = first.account || this.store.getAccount(token) || accountOf(first);
    const base = (baseUrl || '').replace(/\/$/, '');
    const usedBytes = accountUsed(acc);
    const accActive = accountIsActive(acc);
    const anyNodeEnabled = views.some((c) => c.enabled);
    const anyActive = accActive && anyNodeEnabled;
    const status = !acc.enabled || !anyNodeEnabled
      ? (acc.autoDisabled && acc.disabledReason ? acc.disabledReason : 'disabled')
      : accountStatus(acc);
    return {
      token,
      name: acc.name || first.name,
      email: first.email,
      names: [...new Set(views.map((c) => c.name))],
      emails: views.map((c) => c.email),
      enabled: Boolean(acc.enabled),
      autoDisabled: Boolean(acc.autoDisabled),
      disabledReason: acc.disabledReason || null,
      active: anyActive,
      online: views.some((c) => c.online),
      onlineCount: views.filter((c) => c.online).length,
      nodeCount: views.length,
      nodes: views.map((c) => ({
        id: c.id,
        inboundId: c.inboundId,
        inboundRemark: c.inboundRemark,
        protocol: c.protocol,
        port: c.port,
        email: c.email,
        enabled: c.enabled,
        autoDisabled: c.autoDisabled,
        online: c.online,
        usedBytes: c.used,
        quotaBytes: acc.quotaBytes,
        expiresAt: acc.expiresAt,
      })),
      quotaBytes: acc.quotaBytes,
      // Kept for legacy UI compatibility; quota is now strictly per-account.
      quotaPerNode: acc.quotaBytes,
      usedBytes,
      usedUp: acc.usedUp || 0,
      usedDown: acc.usedDown || 0,
      remainingBytes: remainingBytes(acc),
      usagePercent: usagePercent(acc),
      expiresAt: acc.expiresAt,
      limitIp: acc.limitIp || 0,
      note: acc.note || '',
      createdAt: acc.createdAt || Math.min(...views.map((c) => c.createdAt)),
      status,
      urls: {
        auto: `${base}/sub/${token}`,
        base64: `${base}/sub/${token}/base64`,
        clash: `${base}/sub/${token}/clash`,
        singbox: `${base}/sub/${token}/singbox`,
        surge: `${base}/sub/${token}/surge`,
        json: `${base}/sub/${token}/json`,
      },
    };
  }

  listClientGroups(baseUrl = '') {
    const groups = new Map();
    for (const client of this.store.listClients({})) {
      if (!groups.has(client.subToken)) groups.set(client.subToken, []);
      groups.get(client.subToken).push(client);
    }
    return [...groups.values()].map((members) => this.clientGroupView(members, baseUrl))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  getClientGroup(token, baseUrl = '') {
    const members = this.store.listClientsByToken(token);
    if (!members.length) throw notFound('客户端不存在');
    return this.clientGroupView(members, baseUrl);
  }

  async updateClientGroup(token, input, ctx, baseUrl = '') {
    const members = this.store.listClientsByToken(token);
    if (!members.length) throw notFound('客户端不存在');
    const acc = this.store.getAccount(token) || accountOf(members[0]);
    const patch = {};
    if (input.name !== undefined) patch.name = str(input.name, '名称', { min: 1, max: 40 });
    if (input.quotaBytes !== undefined) patch.quota_bytes = this.parseQuota(input.quotaBytes);
    if (input.expiresInDays !== undefined && input.expiresInDays !== '' && input.expiresInDays !== null) {
      patch.expires_at = parseExpiryDays(input.expiresInDays);
    } else if (input.expiresAt !== undefined) {
      patch.expires_at = parseExpiryAt(input.expiresAt);
    }
    if (input.limitIp !== undefined) patch.limit_ip = int(input.limitIp, 'IP 限制', { min: 0, max: 10000 });
    if (input.note !== undefined) patch.note = input.note ? str(input.note, '备注', { required: false, max: 200 }) : null;
    if (input.enabled !== undefined) {
      const enabled = Boolean(input.enabled);
      patch.enabled = enabled ? 1 : 0;
      if (enabled) {
        const candidate = {
          ...acc,
          quotaBytes: patch.quota_bytes !== undefined ? patch.quota_bytes : acc.quotaBytes,
          expiresAt: patch.expires_at !== undefined ? patch.expires_at : acc.expiresAt,
        };
        if (isExpired(candidate, now())) throw badRequest('该账户已过期，请先修改到期时间再启用');
        if (isOverQuota(candidate)) throw badRequest('该账户流量已超额，请先重置流量或提高额度再启用');
        patch.auto_disabled = 0;
        patch.disabled_reason = null;
      } else {
        patch.auto_disabled = 0;
        patch.disabled_reason = null;
      }
    }
    if (!Object.keys(patch).length) return { group: this.getClientGroup(token, baseUrl) };
    this.store.updateAccount(token, patch);
    if (patch.enabled === 1) {
      // Ensure legacy auto-disabled node rows are cleared when re-enabling the account.
      for (const member of members) {
        if (member.autoDisabled) this.store.updateClient(member.id, { enabled: true, auto_disabled: 0 });
      }
    }
    this.audit(ctx, 'client_group.update', { token, fields: Object.keys(patch), nodes: members.length });
    const { status } = await this.applyCore(`更新客户端 ${patch.name || acc.name}（${members.length} 个节点）`, { deferRestartMs: DEFER_RESTART_MS });
    return { group: this.getClientGroup(token, baseUrl), core: status };
  }

  async resetClientGroup(token, ctx, baseUrl = '') {
    const members = this.store.listClientsByToken(token);
    if (!members.length) throw notFound('客户端不存在');
    const acc = this.store.resetAccountTraffic(token);
    this.audit(ctx, 'client_group.reset', { token, name: acc?.name || members[0].name, nodes: members.length });
    const { status } = await this.applyCore(`重置账户流量 ${acc?.name || members[0].name}`, { deferRestartMs: DEFER_RESTART_MS });
    return { group: this.getClientGroup(token, baseUrl), core: status };
  }

  async addClientGroupNodes(token, input, ctx, baseUrl = '') {
    const members = this.store.listClientsByToken(token);
    if (!members.length) throw notFound('客户端不存在');
    const current = new Set(members.map((c) => c.inboundId));
    const ids = [...new Set((Array.isArray(input.inboundIds) ? input.inboundIds : []).map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
    const add = ids.filter((id) => !current.has(id));
    if (!add.length) throw badRequest('请选择尚未加入该客户端的入站');
    await this.createClients({ ...input, subToken: token, inboundIds: add }, ctx);
    return { group: this.getClientGroup(token, baseUrl) };
  }

  async removeClientGroupNode(token, clientId, ctx, baseUrl = '') {
    const members = this.store.listClientsByToken(token);
    const target = members.find((c) => c.id === Number(clientId));
    if (!target) throw notFound('该节点不属于此客户端');
    if (members.length <= 1) throw badRequest('客户端至少需要保留一个节点；如需删除请直接删除客户端');
    this.store.deleteClient(target.id);
    this.audit(ctx, 'client_group.node_remove', { token, clientId: target.id, inboundId: target.inboundId });
    const { status } = await this.applyCore(`移除客户端 ${target.name} 的节点 ${target.inboundRemark || target.inboundId}`, { deferRestartMs: DEFER_RESTART_MS });
    return { group: this.getClientGroup(token, baseUrl), core: status };
  }

  async deleteClientGroup(token, ctx) {
    const members = this.store.listClientsByToken(token);
    if (!members.length) throw notFound('客户端不存在');
    this.store.deleteAccount(token);
    this.audit(ctx, 'client_group.delete', { token, nodes: members.length, emails: members.map((c) => c.email) });
    const { status } = await this.applyCore(`删除客户端 ${members[0].name}（${members.length} 个节点）`, { deferRestartMs: DEFER_RESTART_MS });
    return { core: status };
  }

  rotateClientGroupSubscription(token, ctx, baseUrl = '') {
    const members = this.store.listClientsByToken(token);
    if (!members.length) throw notFound('客户端不存在');
    const next = this.newGroupToken();
    this.store.renameAccountToken(token, next);
    this.audit(ctx, 'client_group.rotate_subscription', { token, next, nodes: members.length });
    return { group: this.getClientGroup(next, baseUrl) };
  }

  mergeClientGroups(tokens, input = {}, ctx, baseUrl = '') {
    const list = [...new Set(Array.isArray(tokens) ? tokens : [])].filter(Boolean);
    if (list.length < 2) throw badRequest('请选择至少两个客户端进行合并');
    const target = list[0];
    const members = list.flatMap((token) => this.store.listClientsByToken(token));
    if (!members.length) throw notFound('客户端不存在');
    const name = input.name ? str(input.name, '名称', { min: 1, max: 40 }) : members[0].name;
    this.store.mergeAccounts(list, { name });
    this.audit(ctx, 'client_group.merge', { from: list, target, nodes: members.length, name });
    return { group: this.getClientGroup(target, baseUrl) };
  }

  getClient(id) {
    const client = this.store.getClient(id);
    if (!client) throw notFound('客户端不存在');
    const inbound = this.store.getInbound(client.inboundId);
    const snap = this.stats.getSnapshot();
    const view = this.clientView(client, new Set(snap.online.map((o) => o.email)));
    return { ...view, inbound };
  }

  async createClient(inboundId, input, ctx, opts = {}) {
    const inbound = this.store.getInbound(inboundId);
    if (!inbound) throw notFound('入站不存在');
    const name = str(input.name, '客户端名称', { min: 1, max: 40 });
    const email = input.email ? str(input.email, '邮箱标识', { min: 5, max: 190 }) : this.uniqueEmail(name, inbound.tag);
    if (!isEmailLike(email)) throw badRequest('邮箱标识格式不正确，例如 user@node');
    if (this.store.getClientByEmail(email)) throw conflict('邮箱标识已存在', 'EMAIL_EXISTS');

    const credential = this.normalizeCredential(inbound, input, defaultClientCredential(inbound.protocol, inbound));

    let flow = input.flow !== undefined ? str(input.flow, 'Flow', { required: false, max: 40 }) : (inbound.protocol === 'vless' ? inbound.options.flow || '' : '');
    if (flow && inbound.protocol !== 'vless') throw badRequest('只有 VLESS 支持 Flow');
    if (flow === 'xtls-rprx-vision' && inbound.tls.mode === 'none') throw badRequest('xtls-rprx-vision 需要 TLS 或 Reality');

    let subToken;
    if (input.subToken) {
      const token = str(input.subToken, '订阅令牌', { min: 16, max: 64, pattern: /^[A-Za-z0-9_-]+$/ });
      if (!this.store.listClientsByToken(token).length) throw badRequest('指定的订阅令牌不存在');
      subToken = token;
    } else {
      subToken = randomToken(18);
    }

    const quotaBytes = this.parseQuota(input.quotaBytes ?? input.quotaGb);
    const expiresAt = input.expiresInDays !== undefined && input.expiresInDays !== '' && input.expiresInDays !== null
      ? parseExpiryDays(input.expiresInDays)
      : parseExpiryAt(input.expiresAt);
    const limitIp = input.limitIp === undefined ? 0 : int(input.limitIp, 'IP 限制', { min: 0, max: 10000 });

    const client = {
      inboundId, name, email,
      uuid: credential.uuid || null,
      password: credential.password || null,
      flow: flow || null,
      subToken,
      quotaBytes,
      expiresAt,
      enabled: input.enabled === undefined ? true : !!input.enabled,
      limitIp,
      note: input.note ? str(input.note, '备注', { required: false, max: 200 }) : null,
    };

    const map = this.inboundMapWithClients();
    const target = map.get(inboundId);
    target.clients = [...target.clients, { ...client, id: -1, usedUp: 0, usedDown: 0, createdAt: now(), updatedAt: now() }];
    await this.preflight([...map.values()]);

    const created = this.store.createClient(client);
    this.audit(ctx, 'client.create', { id: created.id, email, inbound: inbound.remark });
    if (opts.deferApply) return { client: this.getClient(created.id) };
    const { status } = await this.applyCore(`新增客户端 ${name}`, { deferRestartMs: DEFER_RESTART_MS });
    return { client: this.getClient(created.id), core: status };
  }

  /** Create the same logical user across several inbounds in one core reload. */
  async createClients(input, ctx) {
    const ids = [...new Set((Array.isArray(input.inboundIds) ? input.inboundIds : []).map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))];
    if (!ids.length) throw badRequest('请选择至少一个入站');
    if (ids.length > 20) throw badRequest('单次最多选择 20 个入站');
    const inbounds = ids.map((id) => {
      const inbound = this.store.getInbound(id);
      if (!inbound) throw notFound(`入站 #${id} 不存在`);
      return inbound;
    });
    const name = str(input.name, '客户端名称', { min: 1, max: 40 });
    const base = { ...input };
    delete base.inboundIds;
    base.name = name;
    if (input.email) {
      const email = str(input.email, '邮箱标识', { min: 5, max: 190 });
      if (!isEmailLike(email)) throw badRequest('邮箱标识格式不正确');
      base.email = email;
    }
    const multi = inbounds.length > 1;
    const uuidProtocols = new Set(['vless', 'vmess', 'tuic']);
    const passwordProtocols = new Set(['trojan', 'shadowsocks', 'hysteria2', 'tuic', 'anytls']);
    const sharedUuid = input.uuid || (inbounds.some((ib) => uuidProtocols.has(ib.protocol)) ? uuid() : undefined);
    const sharedPassword = input.password || (inbounds.some((ib) => passwordProtocols.has(ib.protocol)) ? randomToken(18) : undefined);
    const created = [];
    let subToken = input.subToken || undefined;
    try {
      for (const inbound of inbounds) {
        const payload = { ...base };
        if (multi && base.email) {
          const [local, domain] = base.email.split('@');
          payload.email = `${local}+${inbound.id}@${domain}`;
        } else if (multi) {
          delete payload.email;
        }
        if (subToken) payload.subToken = subToken;
        if (uuidProtocols.has(inbound.protocol)) payload.uuid = sharedUuid;
        else delete payload.uuid;
        if (passwordProtocols.has(inbound.protocol)) {
          if (inbound.protocol === 'shadowsocks') {
            const bytes = ssKeyBytes(inbound.options?.method);
            if (input.password && isBase64Key(input.password, bytes)) payload.password = input.password;
            else delete payload.password;
          } else {
            payload.password = sharedPassword;
          }
        } else {
          delete payload.password;
        }
        if (inbound.protocol !== 'vless') delete payload.flow;
        const result = await this.createClient(inbound.id, payload, ctx, { deferApply: true });
        created.push(result.client);
        if (!subToken) subToken = result.client.subToken;
      }
      const { status } = await this.applyCore(`批量新增客户端 ${name}（${created.length} 个入站）`, { deferRestartMs: DEFER_RESTART_MS });
      return { clients: created, core: status };
    } catch (err) {
      for (const client of created) {
        try { this.store.deleteClient(client.id); } catch { /* ignore */ }
      }
      await this.applyCore('回滚批量新增客户端').catch(() => {});
      throw err;
    }
  }

  normalizeCredential(inbound, input, base = {}) {
    const protocol = inbound.protocol;
    const out = { ...base };
    if (input.uuid !== undefined && input.uuid !== null && input.uuid !== '') {
      if (!['vless', 'vmess', 'tuic'].includes(protocol)) throw badRequest(`该协议不支持 UUID`);
      const value = String(input.uuid).trim();
      if (!isUuid(value)) throw badRequest('UUID 格式不正确');
      out.uuid = value;
    }
    if (input.password !== undefined && input.password !== null && input.password !== '') {
      if (!['trojan', 'shadowsocks', 'hysteria2', 'tuic', 'anytls'].includes(protocol)) throw badRequest('该协议不支持密码凭证');
      const value = String(input.password);
      if (protocol === 'shadowsocks') {
        const bytes = ssKeyBytes(inbound.options?.method);
        if (!isBase64Key(value, bytes)) throw badRequest(`Shadowsocks 用户密钥必须是 ${bytes} 字节的 Base64`);
      } else if (value.length < 6) {
        throw badRequest('密码至少 6 位');
      }
      out.password = value;
    }
    return out;
  }

  uniqueEmail(name, tag) {
    let candidate;
    let i = 0;
    do {
      candidate = `${slug(name)}-${Math.random().toString(36).slice(2, 6)}@${tag}`;
    } while (this.store.getClientByEmail(candidate) && ++i < 20);
    return candidate;
  }

  parseQuota(value) {
    if (value === undefined || value === null || value === '') return 0;
    const bytes = typeof value === 'string' ? parseSize(value) : Number(value);
    if (!Number.isFinite(bytes) || bytes < 0) throw badRequest('流量额度格式不正确');
    return Math.floor(bytes);
  }

  async updateClient(id, input, ctx) {
    const existing = this.store.getClient(id);
    if (!existing) throw notFound('客户端不存在');
    const inbound = this.store.getInbound(existing.inboundId);
    const acc = existing.account || this.store.getAccount(existing.subToken) || accountOf(existing);
    const patch = {};
    const accountPatch = {};
    if (input.name !== undefined) {
      const name = str(input.name, '名称', { min: 1, max: 40 });
      patch.name = name;
      accountPatch.name = name;
    }
    if (input.email !== undefined) {
      const email = str(input.email, '邮箱标识', { min: 5, max: 190 });
      if (!isEmailLike(email)) throw badRequest('邮箱标识格式不正确');
      const other = this.store.getClientByEmail(email);
      if (other && other.id !== existing.id) throw conflict('邮箱标识已被其他客户端使用', 'EMAIL_EXISTS');
      patch.email = email;
    }
    if (input.quotaBytes !== undefined || input.quotaGb !== undefined) {
      accountPatch.quota_bytes = this.parseQuota(input.quotaBytes ?? input.quotaGb);
    }
    if (input.expiresInDays !== undefined && input.expiresInDays !== '' && input.expiresInDays !== null) {
      accountPatch.expires_at = parseExpiryDays(input.expiresInDays);
    } else if (input.expiresAt !== undefined) {
      accountPatch.expires_at = parseExpiryAt(input.expiresAt);
    }
    if (input.limitIp !== undefined) accountPatch.limit_ip = int(input.limitIp, 'IP 限制', { min: 0, max: 10000 });
    if (input.note !== undefined) accountPatch.note = input.note ? str(input.note, '备注', { required: false, max: 200 }) : null;
    if (input.flow !== undefined) {
      const flow = str(input.flow, 'Flow', { required: false, max: 40 });
      if (flow && inbound.protocol !== 'vless') throw badRequest('只有 VLESS 支持 Flow');
      if (flow === 'xtls-rprx-vision' && inbound.tls.mode === 'none') throw badRequest('xtls-rprx-vision 需要 TLS 或 Reality');
      patch.flow = flow || null;
    }
    if (input.subToken !== undefined) {
      const token = str(input.subToken, '订阅令牌', { min: 16, max: 64, pattern: /^[A-Za-z0-9_-]+$/ });
      patch.sub_token = token;
    }
    const credentialPatch = this.normalizeCredential(inbound, input, {});
    if (credentialPatch.uuid) patch.uuid = credentialPatch.uuid;
    if (credentialPatch.password) patch.password = credentialPatch.password;
    let enableRequested = false;
    if (input.enabled !== undefined) {
      patch.enabled = !!input.enabled;
      if (patch.enabled) { patch.auto_disabled = 0; enableRequested = true; }
    } else if ((existing.autoDisabled || acc.autoDisabled) && input.clearAutoDisable) {
      patch.auto_disabled = 0;
      patch.enabled = true;
      enableRequested = true;
    }

    const nextAccount = {
      ...acc,
      name: accountPatch.name ?? acc.name,
      quotaBytes: accountPatch.quota_bytes ?? acc.quotaBytes,
      expiresAt: accountPatch.expires_at !== undefined ? accountPatch.expires_at : acc.expiresAt,
      enabled: enableRequested && !acc.enabled ? true : acc.enabled,
      autoDisabled: enableRequested ? false : acc.autoDisabled,
      disabledReason: enableRequested ? null : acc.disabledReason,
    };
    if (enableRequested && isExpired(nextAccount, now())) {
      throw badRequest('该账户已过期，请先修改到期时间再启用');
    }
    if (enableRequested && isOverQuota(nextAccount)) {
      throw badRequest('该账户流量已超额，请先重置流量或提高额度再启用');
    }
    if (enableRequested && !acc.enabled) {
      accountPatch.enabled = 1;
      accountPatch.auto_disabled = 0;
      accountPatch.disabled_reason = null;
    }

    const merged = {
      ...existing,
      name: patch.name ?? existing.name,
      email: patch.email ?? existing.email,
      enabled: patch.enabled ?? existing.enabled,
      flow: patch.flow !== undefined ? patch.flow : existing.flow,
      uuid: patch.uuid ?? existing.uuid,
      password: patch.password ?? existing.password,
      account: nextAccount,
    };

    const map = this.inboundMapWithClients();
    const target = map.get(existing.inboundId);
    target.clients = target.clients.map((c) => (c.id === id ? { ...c, ...merged } : c));
    await this.preflight([...map.values()]);

    const targetToken = patch.sub_token || existing.subToken;
    const updated = this.store.updateClient(id, patch);
    if (Object.keys(accountPatch).length) {
      this.store.updateAccount(targetToken, accountPatch);
    }
    const fresh = this.store.getClient(id);
    this.audit(ctx, 'client.update', { id, email: fresh.email, fields: [...Object.keys(patch), ...Object.keys(accountPatch)] });
    if (fresh.inboundId) {
      const { status } = await this.applyCore(`更新客户端 ${fresh.name}`, { deferRestartMs: DEFER_RESTART_MS });
      return { client: this.getClient(id), core: status };
    }
    return { client: this.getClient(id) };
  }

  async deleteClient(id, ctx) {
    const existing = this.store.getClient(id);
    if (!existing) throw notFound('客户端不存在');
    this.store.deleteClient(id);
    this.audit(ctx, 'client.delete', { id, email: existing.email });
    const { status } = await this.applyCore(`删除客户端 ${existing.name}`, { deferRestartMs: DEFER_RESTART_MS });
    return { core: status };
  }

  async toggleClient(id, enabled, ctx) {
    const existing = this.store.getClient(id);
    if (!existing) throw notFound('客户端不存在');
    const acc = existing.account || this.store.getAccount(existing.subToken) || accountOf(existing);
    if (enabled) {
      if (isExpired(acc, now())) throw badRequest('该账户已过期，请先修改到期时间');
      if (isOverQuota(acc)) throw badRequest('该账户流量已超额，请先重置流量');
      this.store.updateClient(id, { enabled: true, auto_disabled: 0 });
      if (!acc.enabled) {
        this.store.updateAccount(existing.subToken, { enabled: true, auto_disabled: false, disabled_reason: null });
      }
    } else {
      this.store.updateClient(id, { enabled: false, auto_disabled: 0 });
    }
    this.audit(ctx, 'client.toggle', { id, email: existing.email, enabled: !!enabled });
    const { status } = await this.applyCore(`${enabled ? '启用' : '停用'}客户端 ${existing.name}`, { deferRestartMs: DEFER_RESTART_MS });
    return { client: this.getClient(id), core: status };
  }

  async resetClient(id, ctx) {
    const existing = this.store.getClient(id);
    if (!existing) throw notFound('客户端不存在');
    this.store.resetClientTraffic(id);
    if (existing.autoDisabled) this.store.updateClient(id, { enabled: true, auto_disabled: 0 });
    const acc = this.store.getAccount(existing.subToken);
    if (acc && acc.autoDisabled && acc.disabledReason === 'quota' && !isOverQuota(acc) && !isExpired(acc, now())) {
      this.store.updateAccount(acc.token, { enabled: true, auto_disabled: false, disabled_reason: null });
    }
    this.audit(ctx, 'client.reset', { id, email: existing.email });
    const { status } = await this.applyCore(`重置流量 ${existing.name}`, { deferRestartMs: DEFER_RESTART_MS });
    return { client: this.getClient(id), core: status };
  }

  async rotateCredential(id, ctx) {
    const existing = this.store.getClient(id);
    if (!existing) throw notFound('客户端不存在');
    const inbound = this.store.getInbound(existing.inboundId);
    const credential = defaultClientCredential(inbound.protocol, inbound);
    const patch = {
      uuid: credential.uuid || null,
      password: credential.password || null,
    };
    const map = this.inboundMapWithClients();
    const target = map.get(existing.inboundId);
    target.clients = target.clients.map((c) => (c.id === id ? { ...c, uuid: patch.uuid, password: patch.password } : c));
    await this.preflight([...map.values()]);
    this.store.updateClient(id, patch);
    this.audit(ctx, 'client.rotate_credential', { id, email: existing.email });
    const { status } = await this.applyCore(`重置客户端密钥 ${existing.name}`, { deferRestartMs: DEFER_RESTART_MS });
    return { client: this.getClient(id), core: status };
  }

  async rotateSubscription(id, ctx) {
    const existing = this.store.getClient(id);
    if (!existing) throw notFound('客户端不存在');
    const token = randomToken(18);
    this.store.updateClient(id, { sub_token: token });
    this.audit(ctx, 'client.rotate_subscription', { id, email: existing.email });
    return { client: this.getClient(id) };
  }

  // ------------------------------------------------------------- subscriptions

  newGroupToken() {
    let token;
    do { token = randomToken(18); } while (this.store.getSubscriptionGroupByToken(token) || this.store.listClientsByToken(token).length);
    return token;
  }

  normalizeGroupInput(input, existing = null) {
    const name = str(input.name ?? existing?.name, '分组名称', { min: 1, max: 40 });
    const clientIds = [...new Set((Array.isArray(input.clientIds) ? input.clientIds : (existing?.memberIds || [])).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (!clientIds.length) throw badRequest('订阅分组至少需要选择一个客户端');
    if (clientIds.length > 500) throw badRequest('单个分组最多 500 个客户端');
    for (const id of clientIds) if (!this.store.getClient(id)) throw badRequest(`客户端 #${id} 不存在`);
    return { name, clientIds };
  }

  customSubscriptionGroups(baseUrl) {
    const base = (baseUrl || '').replace(/\/$/, '');
    return this.store.listSubscriptionGroups().map((group) => {
      const clients = this.store.listGroupClients(group.id);
      return {
        id: group.id,
        name: group.name,
        token: group.token,
        createdAt: group.created_at,
        memberIds: group.memberIds,
        clients: clients.map((c) => {
          const inbound = this.store.getInbound(c.inboundId);
          return { id: c.id, name: c.name, email: c.email, inboundId: c.inboundId, inboundRemark: inbound?.remark || '', enabled: c.enabled };
        }),
        enabled: clients.some((c) => c.enabled),
        urls: {
          base64: `${base}/sub/${group.token}`,
          clash: `${base}/sub/${group.token}/clash`,
          singbox: `${base}/sub/${group.token}/singbox`,
          json: `${base}/sub/${group.token}/json`,
        },
      };
    });
  }

  async createSubscriptionGroup(input, baseUrl, ctx) {
    const { name, clientIds } = this.normalizeGroupInput(input);
    const group = this.store.createSubscriptionGroup({ name, token: this.newGroupToken(), clientIds });
    this.audit(ctx, 'subscription_group.create', { id: group.id, name, clients: clientIds.length });
    return { group: this.customSubscriptionGroups(baseUrl).find((g) => g.id === group.id) };
  }

  async updateSubscriptionGroup(id, input, baseUrl, ctx) {
    const existing = this.store.getSubscriptionGroup(id);
    if (!existing) throw notFound('订阅分组不存在');
    const { name, clientIds } = this.normalizeGroupInput(input, existing);
    const group = this.store.updateSubscriptionGroup(id, { name, clientIds });
    this.audit(ctx, 'subscription_group.update', { id, name, clients: clientIds.length });
    return { group: this.customSubscriptionGroups(baseUrl).find((g) => g.id === group.id) };
  }

  async deleteSubscriptionGroup(id, ctx) {
    const existing = this.store.getSubscriptionGroup(id);
    if (!existing) throw notFound('订阅分组不存在');
    this.store.deleteSubscriptionGroup(id);
    this.audit(ctx, 'subscription_group.delete', { id, name: existing.name });
    return { ok: true };
  }

  async rotateSubscriptionGroup(id, baseUrl, ctx) {
    const existing = this.store.getSubscriptionGroup(id);
    if (!existing) throw notFound('订阅分组不存在');
    this.store.rotateSubscriptionGroup(id, this.newGroupToken());
    this.audit(ctx, 'subscription_group.rotate', { id, name: existing.name });
    return { group: this.customSubscriptionGroups(baseUrl).find((g) => g.id === id) };
  }

  /** Links must contain a reachable address: fall back to the request host. */
  linkSettings(host) {
    const s = this.settings.get();
    if (s.sub.host || (Array.isArray(s.sub.hosts) && s.sub.hosts.length) || !host) return s;
    return { ...s, sub: { ...s.sub, host } };
  }

  subscription(token, host, { includeIpv6, includeInfoNodes } = {}) {
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(token || '')) throw notFound('订阅不存在');
    const group = this.store.getSubscriptionGroupByToken(token);
    let clients;
    if (group) {
      clients = this.store.listGroupClients(group.id);
      if (!clients.length) throw notFound('订阅分组为空');
    } else {
      clients = this.store.listClientsByToken(token);
      if (!clients.length) throw notFound('订阅不存在');
    }
    const map = this.inboundMapWithClients();
    const nodes = this.nodeMap();
    // Filter out inactive nodes/accounts from real proxies while preserving
    // status/traffic/expiry info nodes so expired or over-quota clients see a
    // clear explanation instead of an opaque 404 failure (fixes A3).
    const entries = buildBundle(clients, map, this.linkSettings(host), {
      fallbackHost: host,
      nodeMap: nodes,
      includeIpv6,
      includeInfoNodes,
      filterActive: true,
    });
    return { clients, entries };
  }

  subscriptionPayload(token, format, host, { userAgent = '', queryFormat = '', includeIpv6, includeInfoNodes } = {}) {
    const settings = this.settings.get();
    const resolved = detectFormat({
      pathFormat: format,
      queryFormat,
      userAgent,
      autoDetectUa: settings.sub.autoDetectUa !== false,
    });
    if (!resolved) throw notFound('不支持的订阅格式');
    if (resolved === 'clash' && !settings.sub.enableClash) throw notFound('未启用 Clash 订阅');
    if (resolved === 'singbox' && !settings.sub.enableSingbox) throw notFound('未启用 sing-box 订阅');
    if (resolved === 'surge' && settings.sub.enableSurge === false) throw notFound('未启用 Surge 订阅');
    if (resolved === 'json' && !settings.sub.enableJson) throw notFound('未启用 JSON 订阅');

    const { clients, entries } = this.subscription(token, host, { includeIpv6, includeInfoNodes });
    const headers = subscriptionHeaders(clients, settings);
    const hasAnything = entries.length > 0 || (entries.infoEntries?.length || 0) > 0;
    if (!hasAnything) throw notFound('订阅没有可用节点');

    const ipv6 = includeIpv6 !== undefined ? Boolean(includeIpv6) : settings.sub.ipv6 !== false;
    const includeInfo = includeInfoNodes !== undefined ? Boolean(includeInfoNodes) : settings.sub.infoNodes !== false;
    const groupName = 'Orbit';

    if (resolved === 'clash') {
      return { body: clashYaml(entries, { groupName, ipv6, includeInfo }), type: 'text/yaml; charset=utf-8', headers, filename: 'orbit.yaml', format: resolved };
    }
    if (resolved === 'singbox') {
      return { body: JSON.stringify(singboxJson(entries, { groupName, ipv6, includeInfo }), null, 2), type: 'application/json; charset=utf-8', headers, filename: 'orbit-singbox.json', format: resolved };
    }
    if (resolved === 'surge') {
      return { body: surgeConf(entries, { groupName, ipv6, includeInfo }), type: 'text/plain; charset=utf-8', headers, filename: 'orbit.conf', format: resolved };
    }
    if (resolved === 'plain') {
      return { body: linksText(entries, { includeInfo }), type: 'text/plain; charset=utf-8', headers, filename: 'orbit-links.txt', format: resolved };
    }
    if (resolved === 'json') {
      return {
        body: JSON.stringify({
          userinfo: aggregateQuota(clients),
          info: (entries.infoEntries || []).map((e) => ({ kind: e.kind, name: e.name })),
          nodes: entries.map((e) => ({
            name: e.name,
            protocol: e.inbound.protocol,
            host: e.endpoint?.host || '',
            port: e.endpoint?.port || e.inbound.port,
            family: e.endpoint?.family || 'domain',
            link: e.link,
          })),
          links: entries.map((e) => e.link),
          names: entries.map((e) => e.name),
        }, null, 2),
        type: 'application/json; charset=utf-8',
        headers,
        filename: 'orbit.json',
        format: resolved,
      };
    }
    return { body: base64Subscription(entries, { includeInfo }), type: 'text/plain; charset=utf-8', headers, filename: 'orbit.txt', format: resolved };
  }

  subscriptionPage(token, baseUrl, host, { includeIpv6 } = {}) {
    const { clients, entries } = this.subscription(token, host, { includeIpv6 });
    const settings = this.settings.get();
    const headers = subscriptionHeaders(clients, settings);
    const accounts = [...new Map(clients.map((c) => {
      const a = c.account || accountOf(c);
      return [a.token, a];
    })).values()];
    const html = renderSubscriptionPage({
      panelTitle: settings.panel.title || 'Orbit Panel',
      token,
      baseUrl: baseUrl || settings.panel.publicUrl || '',
      accounts,
      entries,
    });
    return { body: html, type: 'text/html; charset=utf-8', headers };
  }

  clientSubscription(id, baseUrl, host) {
    const client = this.store.getClient(id);
    if (!client) throw notFound('客户端不存在');
    const { entries } = this.subscriptionForToken(client.subToken, host);
    const base = (baseUrl || '').replace(/\/$/, '');
    const token = client.subToken;
    return {
      token,
      entries: entries.map((e) => ({
        name: e.name,
        link: e.link,
        inboundId: e.inbound.id,
        protocol: e.inbound.protocol,
        host: e.endpoint?.host || '',
        port: e.endpoint?.port || e.inbound.port,
        family: e.endpoint?.family || 'domain',
      })),
      info: (entries.infoEntries || []).map((e) => ({ kind: e.kind, name: e.name })),
      urls: {
        auto: `${base}/sub/${token}`,
        base64: `${base}/sub/${token}/base64`,
        clash: `${base}/sub/${token}/clash`,
        singbox: `${base}/sub/${token}/singbox`,
        surge: `${base}/sub/${token}/surge`,
        json: `${base}/sub/${token}/json`,
      },
    };
  }

  subscriptionForToken(token, host) {
    const clients = this.store.listClientsByToken(token);
    if (!clients.length) throw notFound('订阅不存在');
    const map = this.inboundMapWithClients();
    return { clients, entries: buildBundle(clients, map, this.linkSettings(host), { fallbackHost: host, filterActive: true }) };
  }

  subscriptionGroups(baseUrl) {
    const groups = new Map();
    for (const client of this.store.listClients({})) {
      const token = client.subToken;
      if (!groups.has(token)) groups.set(token, { token, clients: [], inbounds: new Set() });
      const g = groups.get(token);
      g.clients.push(client);
      g.inbounds.add(client.inboundRemark);
    }
    return [...groups.values()].map((g) => ({
      token: g.token,
      clients: g.clients.length,
      names: g.clients.map((c) => c.name),
      inbounds: [...g.inbounds],
      enabled: g.clients.some((c) => c.enabled),
      urls: {
        base64: `${(baseUrl || '').replace(/\/$/, '')}/sub/${g.token}`,
        clash: `${(baseUrl || '').replace(/\/$/, '')}/sub/${g.token}/clash`,
        singbox: `${(baseUrl || '').replace(/\/$/, '')}/sub/${g.token}/singbox`,
      },
    }));
  }

  // ------------------------------------------------------------- settings / system

  publicSettings() {
    return {
      ...this.settings.get(),
      setupComplete: this.store.countAdmins() > 0,
      coreInstalled: fs.existsSync(this.core.binaryPath()),
    };
  }

  async updateSettings(patch, ctx) {
    const input = JSON.parse(JSON.stringify(patch || {}));
    if (input.core && input.core.extraConfig && typeof input.core.extraConfig === 'object' && !Array.isArray(input.core.extraConfig) && Object.keys(input.core.extraConfig).length === 0) {
      input.core.extraConfig = null;
    }
    const before = this.settings.get();
    const next = this.settings.preview(input);
    const requiresRestart = before.panel.port !== next.panel.port || before.panel.listen !== next.panel.listen;
    if (before.core.binaryPath !== next.core.binaryPath) {
      this.core.versionCache = null;
      await this.core.detectFeatures(true);
    }
    const extraChanged = JSON.stringify(before.core.extraConfig || {}) !== JSON.stringify(next.core.extraConfig || {});
    const routingChanged = JSON.stringify(before.routing || {}) !== JSON.stringify(next.routing || {});
    const dnsChanged = JSON.stringify(before.dns || {}) !== JSON.stringify(next.dns || {});
    const coreChanged = extraChanged || routingChanged || dnsChanged || ['logLevel', 'clashPort', 'v2rayPort', 'clashMode', 'binaryPath'].some((k) => before.core[k] !== next.core[k]);

    // Validate the candidate settings against the real core before persisting,
    // so a broken DNS/route fragment never replaces a working configuration.
    if (coreChanged && (await this.core.exists())) {
      const inbounds = [...this.inboundMapWithClients().values()];
      const candidate = buildCoreConfig({
        inbounds,
        settings: next,
        secrets: this.settings.secrets(),
        paths: this.config.dirs,
        v2rayApi: this.core.supportsV2rayApi(),
      });
      const check = await this.core.checkConfig(candidate.config);
      if (!check.ok) throw new HttpError(400, 'CORE_CONFIG_INVALID', `sing-box 校验失败：${check.output}`, check.output);
    }

    this.settings.save(next);
    let core = null;
    if (coreChanged) {
      core = (await this.applyCore('更新系统设置', { deferRestartMs: DEFER_RESTART_MS })).status;
    }
    this.audit(ctx, 'settings.update', { fields: Object.keys(patch), requiresRestart, extraChanged });
    return { settings: this.publicSettings(), requiresRestart, core };
  }

  async testInbound(id) {
    const inbound = this.store.getInbound(id);
    if (!inbound) throw notFound('入站不存在');
    const settings = this.settings.get();
    let publicHost = inbound.externalHost || settings.sub.host || '';
    if (!publicHost) {
      try { publicHost = new URL(settings.panel.publicUrl).hostname; } catch { publicHost = '127.0.0.1'; }
    }
    const publicPort = inbound.externalPort || inbound.port;
    const udpProtocol = ['hysteria2', 'tuic'].includes(inbound.protocol);
    const dnsResult = await probeDns(publicHost);
    const [tcpPublic, tcpLocal, udpLocal] = await Promise.all([
      udpProtocol ? null : probeTcp(publicHost, publicPort),
      udpProtocol ? null : probeTcp('127.0.0.1', publicPort),
      udpProtocol ? probeUdp(publicPort) : null,
    ]);
    let camouflage = null;
    if (inbound.tls?.mode === 'reality') {
      const host = inbound.tls.reality?.handshakeServer || inbound.tls.serverName;
      const port = Number(inbound.tls.reality?.handshakePort) || 443;
      camouflage = await probeTls(host, port, inbound.tls.serverName || host, inbound.tls.alpn);
    } else if (inbound.tls?.mode === 'tls' || inbound.tls?.mode === 'acme') {
      camouflage = await probeTls(publicHost, publicPort, inbound.tls.serverName || publicHost, inbound.tls.alpn);
    }
    const core = this.core.status().state;
    const localUp = udpProtocol ? Boolean(udpLocal?.listening) : Boolean(tcpLocal?.ok);
    const publicReachable = udpProtocol ? null : Boolean(tcpPublic?.ok);
    const available = inbound.enabled && core === 'running' && localUp;
    return {
      inboundId: inbound.id,
      remark: inbound.remark,
      protocol: inbound.protocol,
      port: inbound.port,
      enabled: inbound.enabled,
      transport: udpProtocol ? 'udp' : 'tcp',
      target: { host: publicHost, port: publicPort },
      dns: dnsResult,
      tcpPublic,
      tcpLocal,
      udpLocal,
      camouflage,
      publicReachable,
      available,
      status: available ? 'available' : (inbound.enabled && core === 'running' ? 'degraded' : 'down'),
      activeClients: this.store.listClientsByInbound(inbound.id).length,
      core,
      checkedAt: now(),
    };
  }

  listCertificates() {
    const out = [];
    const seenDomains = new Set();
    // 1) Uploaded / control-plane managed certificates in SQLite
    for (const row of this.store.listCertificates()) {
      const expiry = classifyCertExpiry(row.notAfter);
      seenDomains.add(row.domain);
      out.push({
        id: row.id,
        domain: row.domain,
        san: row.san,
        issuer: row.issuer,
        notBefore: row.notBefore,
        notAfter: row.notAfter,
        daysRemaining: expiry.daysRemaining,
        status: expiry.status,
        fingerprint: row.fingerprint,
        source: row.source,
        inline: true,
      });
    }
    // 2) Local filesystem managed certificates (certs/managed/<domain>)
    const root = path.join(this.config.dirs.certs, 'managed');
    let domains = [];
    try { domains = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { domains = []; }
    for (const domain of domains) {
      const certPath = path.join(root, domain, 'fullchain.pem');
      const keyPath = path.join(root, domain, 'privkey.pem');
      try {
        if (!fs.existsSync(certPath) || !fs.existsSync(keyPath)) continue;
        const info = inspectCertificatePem(fs.readFileSync(certPath, 'utf8'));
        out.push({
          id: null,
          domain,
          certPath,
          keyPath,
          san: info.san,
          notBefore: info.notBefore,
          notAfter: info.notAfter,
          daysRemaining: info.daysRemaining,
          status: info.status,
          issuer: info.issuer,
          fingerprint: info.fingerprint,
          source: 'managed',
          inline: false,
        });
      } catch { /* ignore unreadable cert */ }
    }
    return out.sort((a, b) => a.domain.localeCompare(b.domain));
  }

  importCertificate({ domain = '', certPem, keyPem }, ctx) {
    const info = inspectCertificatePem(certPem, keyPem, { expectedDomain: domain });
    const finalDomain = str(domain || info.domain, '证书域名', { min: 1, max: 253 });
    if (domain && !info.domainMatches) {
      throw badRequest(`证书 SAN/CN（${info.san.join(', ') || '无'}）未覆盖域名 ${domain}`);
    }
    const saved = this.store.upsertCertificate({
      domain: finalDomain,
      certPem: String(certPem).trim(),
      keyPem: String(keyPem).trim(),
      san: info.san,
      issuer: info.issuer,
      notBefore: info.notBefore,
      notAfter: info.notAfter,
      fingerprint: info.fingerprint,
      source: 'uploaded',
    });
    this.audit(ctx, 'cert.import', { id: saved.id, domain: finalDomain, daysRemaining: info.daysRemaining });
    return {
      certificate: {
        id: saved.id,
        domain: saved.domain,
        san: saved.san,
        issuer: saved.issuer,
        notBefore: saved.notBefore,
        notAfter: saved.notAfter,
        daysRemaining: info.daysRemaining,
        status: info.status,
        fingerprint: saved.fingerprint,
        source: saved.source,
      },
    };
  }

  deleteCertificate(id, ctx) {
    const existing = this.store.getCertificate(id);
    if (!existing) throw notFound('证书不存在');
    this.store.deleteCertificate(id);
    this.audit(ctx, 'cert.delete', { id, domain: existing.domain });
    return { ok: true };
  }

  networkAddresses() {
    const out = [];
    const seen = new Set();
    for (const [name, list] of Object.entries(os.networkInterfaces())) {
      for (const addr of list || []) {
        if (addr.internal) continue;
        if (addr.family === 'IPv4') {
          if (seen.has(addr.address)) continue;
          seen.add(addr.address);
          const priv = /^(10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(addr.address);
          out.push({ address: addr.address, family: 'ipv4', interface: name, scope: priv ? 'private' : 'global' });
        } else if (addr.family === 'IPv6' && isUsableIpv6(addr.address)) {
          const clean = addr.address.split('%')[0];
          if (seen.has(clean)) continue;
          seen.add(clean);
          out.push({ address: clean, family: 'ipv6', interface: name, scope: ipv6Scope(clean) });
        }
      }
    }
    // Sort global addresses first, then IPv4 before IPv6.
    return out.sort((a, b) => (a.scope === b.scope ? 0 : a.scope === 'global' ? -1 : 1) || a.family.localeCompare(b.family));
  }

  systemInfo() {
    const cpus = os.cpus();
    let idle = 0;
    let total = 0;
    for (const cpu of cpus) {
      for (const [k, v] of Object.entries(cpu.times)) {
        total += v;
        if (k === 'idle') idle += v;
      }
    }
    let cpuPercent = 0;
    if (this.cpuSnapshot) {
      const dTotal = total - this.cpuSnapshot.total;
      const dIdle = idle - this.cpuSnapshot.idle;
      if (dTotal > 0) cpuPercent = Math.max(0, Math.min(100, Math.round(((dTotal - dIdle) / dTotal) * 1000) / 10));
    }
    this.cpuSnapshot = { idle, total };
    let disk = null;
    try {
      const st = fs.statfsSync(this.config.dataDir);
      const totalBytes = st.blocks * st.bsize;
      const freeBytes = st.bavail * st.bsize;
      disk = { total: totalBytes, free: freeBytes, used: totalBytes - freeBytes };
    } catch { /* ignore */ }
    return {
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      release: os.release(),
      uptime: os.uptime(),
      node: process.version,
      panel: this.config.version,
      cores: cpus.length,
      cpuModel: cpus[0]?.model || '',
      cpuPercent,
      loadavg: os.loadavg(),
      memory: { total: os.totalmem(), free: os.freemem(), used: os.totalmem() - os.freemem() },
      disk,
      panelUptime: now() - this.startedAt,
      networkIps: this.networkAddresses(),
    };
  }

  dashboard() {
    this.stats.markUiActive?.();
    const snap = this.stats.getSnapshot();
    const totals = this.store.totals();
    const series = fillSeries(this.store.trafficSeries(30), 30);
    const inbounds = this.listInbounds();
    const online = snap.online.map((o) => {
      const inbound = o.inboundId ? inbounds.find((i) => i.id === o.inboundId) : null;
      return { ...o, inboundRemark: inbound?.remark || '', protocol: inbound?.protocol || '' };
    });
    return {
      core: this.core.status(),
      config: this.coreMeta ? { skipped: this.coreMeta.skipped } : null,
      totals: {
        ...totals,
        online: snap.onlineCount,
        totalUsed: totals.up + totals.down,
        quotaAllocated: totals.quotaAllocated,
      },
      rates: snap.rate,
      rateHistory: snap.rateHistory,
      series,
      online,
      connections: snap.connections.slice(0, 8),
      available: snap.available,
      inbounds: inbounds.map((i) => ({
        id: i.id, nodeId: i.nodeId, nodeName: i.nodeName, remark: i.remark, protocol: i.protocol, port: i.port, enabled: i.enabled,
        clients: i.clients.length, activeClients: i.activeClients, online: i.onlineCount, usedBytes: i.usedBytes,
        status: i.status, tls: i.tls.mode,
      })),
      nodes: this.agentGateway ? this.agentGateway.listNodesWithHealth() : this.store.listNodes(),
      certificates: this.listCertificates(),
      topClients: this.store.topClients(5),
      system: this.systemInfo(),
      audit: this.store.listAudit(6),
    };
  }

  /** Compute a lightweight mtime signature for managed filesystem certs. */
  managedCertSignature() {
    const root = path.join(this.config.dirs.certs, 'managed');
    try {
      const domains = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
      return domains.map((d) => {
        const c = path.join(root, d, 'fullchain.pem');
        const k = path.join(root, d, 'privkey.pem');
        try {
          return `${d}:${fs.statSync(c).mtimeMs}:${fs.statSync(k).mtimeMs}`;
        } catch {
          return `${d}:0`;
        }
      }).join('|');
    } catch {
      return '';
    }
  }

  startCertWatcher(intervalMs = 60_000) {
    if (this._certWatchTimer) return;
    this._certSig = this.managedCertSignature();
    this._certWatchTimer = setInterval(() => {
      const next = this.managedCertSignature();
      if (next !== this._certSig) {
        this._certSig = next;
        this.logger.info('检测到托管证书文件更新，自动热应用 sing-box 配置');
        this.applyCore('证书自动热更新', { deferRestartMs: DEFER_RESTART_MS }).catch((err) => {
          this.logger.error(`证书热更新失败: ${err.message}`);
        });
      }
    }, intervalMs);
    this._certWatchTimer.unref?.();
  }

  stopCertWatcher() {
    if (this._certWatchTimer) {
      clearInterval(this._certWatchTimer);
      this._certWatchTimer = null;
    }
  }

  async backup() {
    const data = this.store.exportAll();
    return {
      meta: { app: 'orbit-panel', version: this.config.version, exportedAt: new Date().toISOString() },
      settings: this.settings.get(),
      lastTrafficReset: this.store.getMeta('lastTrafficReset'),
      secrets: this.settings.secrets(),
      admins: this.store.exportAdmins(),
      inbounds: data.inbounds,
      clients: data.clients,
      accounts: data.accounts,
      trafficDaily: data.trafficDaily,
      apiTokens: this.store.exportTokens(),
      subscriptionGroups: data.subscriptionGroups,
    };
  }

  async restore(payload, ctx) {
    if (!payload || typeof payload !== 'object') throw badRequest('备份文件格式无效');
    if (!Array.isArray(payload.inbounds) || !Array.isArray(payload.clients)) throw badRequest('备份文件缺少 inbounds / clients');
    if (payload.meta?.app && payload.meta.app !== 'orbit-panel') throw badRequest('这不是 Orbit Panel 的备份文件');
    const validProtocols = new Set(Object.keys(PROTOCOLS));
    const inbounds = payload.inbounds.map((i, idx) => {
      if (!validProtocols.has(i.protocol)) throw badRequest(`第 ${idx + 1} 个入站协议不受支持`);
      if (!Number.isInteger(i.port) || i.port <= 0) throw badRequest(`第 ${idx + 1} 个入站端口无效`);
      return i;
    });
    const ids = new Set(inbounds.map((i) => i.id));
    for (const c of payload.clients) {
      if (!ids.has(c.inbound_id ?? c.inboundId)) throw badRequest(`客户端 ${c.email} 对应的入站不存在`);
    }
    if (payload.settings) {
      const restored = JSON.parse(JSON.stringify(payload.settings));
      if (restored.core && restored.core.extraConfig && typeof restored.core.extraConfig === 'object' && !Object.keys(restored.core.extraConfig).length) {
        restored.core.extraConfig = null;
      }
      this.settings.patch(restored);
    }
    if (payload.secrets?.panelSecret && payload.secrets?.clashSecret) {
      this.store.setJsonMeta('secrets', payload.secrets);
    }
    if (payload.lastTrafficReset) this.store.setMeta('lastTrafficReset', String(payload.lastTrafficReset));
    if (Array.isArray(payload.admins) && payload.admins.length) {
      this.store.replaceAdmins(payload.admins);
    }
    this.store.replaceAll({ inbounds: payload.inbounds, clients: payload.clients, accounts: payload.accounts || [], trafficDaily: payload.trafficDaily || [], subscriptionGroups: payload.subscriptionGroups || [] });
    if (Array.isArray(payload.apiTokens)) this.store.replaceTokens(payload.apiTokens);
    this.audit(ctx, 'backup.restore', { inbounds: payload.inbounds.length, clients: payload.clients.length });
    const result = await this.applyCore('恢复备份');
    return result;
  }

  async installCore({ version = null, onProgress } = {}) {
    const result = await this.core.installCore({ version, onProgress });
    const { status } = await this.applyCore('内核安装完成');
    if (this.settings.get().core.autoStart && !status?.warning) await this.core.start();
    return { ...result, core: this.core.status() };
  }

  async checkLatestCore() {
    const latest = await this.core.latestVersion();
    const current = this.core.status().version;
    return { latest, current, updateAvailable: Boolean(latest && current && latest !== current) };
  }

  async generateReality() {
    const fromCore = await this.core.generateRealityKeypair();
    return fromCore || generateRealityKeypair();
  }

  async generateTls(host) {
    return this.core.generateTlsKeypair(host);
  }

  ssKey(method) {
    const bytes = method === '2022-blake3-aes-128-gcm' ? 16 : 32;
    return randomKey(bytes);
  }

  // ------------------------------------------------------------- setup / admin

  setup({ username, password, title }, ctx) {
    if (this.store.countAdmins() > 0) throw conflict('面板已完成初始化', 'ALREADY_SETUP');
    const name = str(username, '用户名', { min: 3, max: 32, pattern: /^[A-Za-z0-9_.-]+$/ });
    if (typeof password !== 'string' || password.length < 8) throw badRequest('密码至少 8 位');
    const admin = this.store.createAdmin({ username: name, passwordHash: hashPassword(password) });
    this.settings.ensureSecrets();
    if (title) {
      try { this.settings.patch({ panel: { title: str(title, '面板标题', { min: 1, max: 40 }) } }); } catch { /* ignore */ }
    }
    this.audit({ ...ctx, actor: name }, 'admin.setup', { username: name });
    return admin;
  }
}

function parseExpiryAt(value) {
  if (value === undefined || value === null || value === '' || value === 0) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value < 1e11 ? Math.floor(value * 1000) : Math.floor(value);
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) return parseExpiryAt(Number(value));
  const ts = Date.parse(value);
  if (!Number.isFinite(ts)) throw badRequest('到期时间格式不正确');
  return ts;
}

function parseExpiryDays(value) {
  const days = Number(value);
  if (!Number.isFinite(days) || days < 0) throw badRequest('有效期天数不正确');
  if (days === 0) return null;
  return now() + Math.round(days * 86400000);
}

function probeDns(host) {
  if (net.isIP(host)) return Promise.resolve({ ok: true, ms: 0, addresses: [{ address: host, family: net.isIP(host) }], literal: true });
  const start = Date.now();
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ ok: false, ms: Date.now() - start, addresses: [], error: 'DNS 超时' }), 4000);
    dns.promises.lookup(host, { all: true })
      .then((addresses) => { clearTimeout(timer); resolve({ ok: true, ms: Date.now() - start, addresses }); })
      .catch((err) => { clearTimeout(timer); resolve({ ok: false, ms: Date.now() - start, addresses: [], error: err.code || err.message }); });
  });
}

function probeTcp(host, port) {
  const start = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* ignore */ }
      resolve({ ms: Date.now() - start, ...result });
    };
    const socket = net.connect({ host, port });
    socket.setTimeout(5000);
    socket.once('connect', () => finish({ ok: true }));
    socket.once('timeout', () => finish({ ok: false, error: '连接超时' }));
    socket.once('error', (err) => finish({ ok: false, error: err.code || err.message }));
  });
}

function probeTls(host, port, servername, alpn) {
  const start = Date.now();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch { /* ignore */ }
      resolve({ host, port, servername, ms: Date.now() - start, ...result });
    };
    const options = {
      host,
      port,
      rejectUnauthorized: false,
      ALPNProtocols: Array.isArray(alpn) && alpn.length ? alpn : ['h2', 'http/1.1'],
      timeout: 6000,
    };
    if (servername && net.isIP(servername) === 0) options.servername = servername;
    const socket = tls.connect(options);
    socket.setTimeout(6000);
    socket.once('secureConnect', () => {
      const cert = socket.getPeerCertificate() || {};
      finish({
        ok: true,
        protocol: socket.getProtocol(),
        alpn: socket.alpnProtocol || '',
        subject: cert.subject?.CN || '',
        issuer: cert.issuer?.CN || '',
        validTo: cert.valid_to || '',
      });
    });
    socket.once('timeout', () => finish({ ok: false, error: 'TLS 握手超时' }));
    socket.once('error', (err) => finish({ ok: false, error: err.code || err.message }));
  });
}

function probeUdp(port) {
  return new Promise((resolve) => {
    const socket = dgram.createSocket('udp4');
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      try { socket.close(); } catch { /* ignore */ }
      resolve(result);
    };
    socket.once('error', (err) => finish({ listening: err.code === 'EADDRINUSE', error: err.code || err.message }));
    socket.bind({ port, address: '0.0.0.0', exclusive: true }, () => finish({ listening: false }));
    setTimeout(() => finish({ listening: false, error: 'UDP 探测超时' }), 2500);
  });
}

function maskConfig(config) {
  const clone = JSON.parse(JSON.stringify(config));
  if (clone.experimental?.clash_api?.secret) clone.experimental.clash_api.secret = '••••••••';
  for (const inbound of clone.inbounds || []) {
    if (inbound.tls?.reality?.private_key) inbound.tls.reality.private_key = '••••••••';
    if (inbound.tls?.key) inbound.tls.key = '••••••••';
    for (const user of inbound.users || []) {
      if (user.password) user.password = '••••••••';
      if (user.uuid) user.uuid = maskUuid(user.uuid);
    }
  }
  return clone;
}

function maskUuid(uuidValue) {
  const s = String(uuidValue);
  return s.length > 12 ? `${s.slice(0, 8)}…${s.slice(-4)}` : '••••';
}
