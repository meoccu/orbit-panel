import crypto from 'node:crypto';
import { isIP } from 'node:net';
import { randomKey } from './util.mjs';
import { badRequest, int, oneOf, str } from './validate.mjs';

export function deepMerge(base, patch) {
  if (Array.isArray(patch)) return patch.slice();
  if (!patch || typeof patch !== 'object') return patch;
  const out = Array.isArray(base) ? base.slice() : { ...(base || {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base && typeof base[k] === 'object' && !Array.isArray(base[k])) {
      out[k] = deepMerge(base[k], v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

export function defaultSettings(config) {
  return {
    panel: {
      title: 'Orbit Panel',
      listen: config.host,
      port: config.port,
      publicUrl: '',
      sessionDays: 7,
    },
    core: {
      binaryPath: '',
      logLevel: 'info',
      clashPort: 9090,
      v2rayPort: 9091,
      clashMode: 'rule',
      extraConfig: {},
      autoStart: true,
      autoRestart: true,
    },
    sub: {
      host: '',
      hosts: [],
      pathPrefix: 'sub',
      intervalHours: 12,
      nameTemplate: '{remark} · {proto} · {tls}',
      infoNodes: true,
      ipv6: true,
      autoDetectUa: true,
      enableClash: true,
      enableSingbox: true,
      enableSurge: true,
      enableJson: true,
    },
    dns: {
      enabled: false,
      servers: ['1.1.1.1'],
      hijack: true,
      strategy: 'prefer_ipv4',
    },
    traffic: {
      resetDay: 1,
      quotaAction: 'disable',
      expireAction: 'disable',
    },
    routing: {
      final: 'direct',
      outbounds: [],
      rules: [],
      direct: { inet4: '', inet6: '' },
    },
    security: {
      loginRateLimit: 8,
    },
    ui: {
      accent: 'aurora',
    },
  };
}

export class SettingsService {
  constructor(store, config) {
    this.store = store;
    this.config = config;
    this.defaults = defaultSettings(config);
    this.cache = null;
  }

  get() {
    if (this.cache) return this.cache;
    const stored = this.store.getJsonMeta('settings', {});
    this.cache = deepMerge(this.defaults, stored || {});
    return this.cache;
  }

  preview(input) {
    if (!input || typeof input !== 'object') throw badRequest('设置内容无效');
    const next = deepMerge(this.get(), input);
    this.validate(next);
    return next;
  }

  save(next) {
    this.store.setJsonMeta('settings', next);
    this.cache = next;
    return next;
  }

  patch(input) {
    return this.save(this.preview(input));
  }

  validate(s) {
    s.panel.title = str(s.panel.title, '面板标题', { min: 1, max: 40 });
    s.panel.listen = str(s.panel.listen, '监听地址', { min: 1, max: 64 });
    s.panel.port = int(s.panel.port, '面板端口', { min: 1, max: 65535 });
    s.panel.publicUrl = str(s.panel.publicUrl, '面板外部地址', { required: false, max: 200 });
    s.panel.sessionDays = int(s.panel.sessionDays, '会话有效期', { min: 1, max: 30 });
    if (s.panel.publicUrl && !/^https?:\/\/[^\s]+$/i.test(s.panel.publicUrl)) throw badRequest('面板外部地址必须以 http(s):// 开头');

    s.core.logLevel = oneOf(s.core.logLevel, '内核日志级别', ['trace', 'debug', 'info', 'warn', 'error', 'fatal']);
    s.core.clashPort = int(s.core.clashPort, 'Clash API 端口', { min: 1, max: 65535 });
    s.core.v2rayPort = int(s.core.v2rayPort, 'V2Ray 统计端口', { min: 1, max: 65535 });
    s.core.binaryPath = str(s.core.binaryPath, '内核路径', { required: false, max: 500 });
    s.core.clashMode = oneOf(s.core.clashMode || 'rule', 'Clash 默认模式', ['rule', 'global', 'direct']);
    if (s.core.extraConfig === undefined || s.core.extraConfig === null) s.core.extraConfig = {};
    if (typeof s.core.extraConfig !== 'object' || Array.isArray(s.core.extraConfig)) throw badRequest('自定义内核配置必须是 JSON 对象');
    for (const reserved of ['inbounds', 'outbounds', 'log']) {
      if (s.core.extraConfig[reserved] !== undefined) throw badRequest(`自定义配置不能覆盖 ${reserved}（由面板管理）`);
    }
    if (JSON.stringify(s.core.extraConfig).length > 200 * 1024) throw badRequest('自定义内核配置不能超过 200KB');
    s.core.autoStart = !!s.core.autoStart;
    s.core.autoRestart = !!s.core.autoRestart;
    if (s.core.clashPort === s.core.v2rayPort) throw badRequest('Clash API 端口与统计端口不能相同');

    if (!s.dns || typeof s.dns !== 'object' || Array.isArray(s.dns)) s.dns = { enabled: false, servers: ['1.1.1.1'], hijack: true, strategy: 'prefer_ipv4' };
    s.dns.enabled = !!s.dns.enabled;
    s.dns.hijack = !!s.dns.hijack;
    s.dns.strategy = oneOf(s.dns.strategy || 'prefer_ipv4', 'DNS 解析策略', ['', 'as_is', 'prefer_ipv4', 'prefer_ipv6', 'ipv4_only', 'ipv6_only']);
    if (!Array.isArray(s.dns.servers)) throw badRequest('DNS 服务器必须是数组');
    if (s.dns.servers.length > 5) throw badRequest('最多配置 5 个 DNS 服务器');
    s.dns.servers = s.dns.servers.map((item) => str(item, 'DNS 服务器', { min: 1, max: 200 })).map((item) => item.trim()).filter(Boolean);
    for (const server of s.dns.servers) {
      if (server !== 'local' && !/^(udp|tcp|tls|quic|https|h3):\/\/\S+$/i.test(server) && !/^[0-9A-Za-z.\-:\[\]]+$/.test(server)) {
        throw badRequest(`DNS 服务器格式不正确：${server}`);
      }
    }
    if (s.dns.enabled && !s.dns.servers.length) throw badRequest('启用自定义 DNS 时至少填写一个服务器');

    function validateRoutingBlock(block, labelPrefix = '') {
      if (!block || typeof block !== 'object' || Array.isArray(block)) {
        return { final: 'direct', optimizeRelay: true, outbounds: [], rules: [], direct: { inet4: '', inet6: '', domainStrategy: '' } };
      }
      if (!block.direct || typeof block.direct !== 'object' || Array.isArray(block.direct)) block.direct = { inet4: '', inet6: '', domainStrategy: '' };
      block.direct.inet4 = str(block.direct.inet4 || '', `${labelPrefix}直连绑定 IPv4`, { required: false, max: 64 });
      block.direct.inet6 = str(block.direct.inet6 || '', `${labelPrefix}直连绑定 IPv6`, { required: false, max: 64 });
      block.direct.domainStrategy = oneOf(block.direct.domainStrategy || '', `${labelPrefix}直连域名解析策略`, ['', 'prefer_ipv4', 'prefer_ipv6', 'ipv4_only', 'ipv6_only', 'as_is']);
      if (block.direct.inet4 && isIP(block.direct.inet4) !== 4) throw badRequest(`${labelPrefix}直连绑定 IPv4 格式不正确`);
      if (block.direct.inet6 && isIP(block.direct.inet6) !== 6) throw badRequest(`${labelPrefix}直连绑定 IPv6 格式不正确`);
      block.final = str(block.final || 'direct', `${labelPrefix}默认出站`, { min: 1, max: 64, pattern: /^[A-Za-z0-9_.-]+$/ });
      block.optimizeRelay = block.optimizeRelay !== false;
      if (!Array.isArray(block.outbounds)) throw badRequest(`${labelPrefix}出站列表必须是数组`);
      if (!Array.isArray(block.rules)) throw badRequest(`${labelPrefix}路由规则必须是数组`);
      if (block.outbounds.length > 50) throw badRequest(`${labelPrefix}出站数量不能超过 50 个`);
      if (block.rules.length > 200) throw badRequest(`${labelPrefix}路由规则不能超过 200 条`);
      const tags = new Set(['direct', 'block']);
      for (const outbound of block.outbounds) {
        if (!outbound || typeof outbound !== 'object' || Array.isArray(outbound)) throw badRequest(`${labelPrefix}出站必须是 JSON 对象`);
        const tag = str(outbound.tag, `${labelPrefix}出站标签`, { min: 1, max: 64, pattern: /^[A-Za-z0-9_.-]+$/ });
        if (tags.has(tag)) throw badRequest(`${labelPrefix}出站标签 ${tag} 重复或为内置标签`);
        tags.add(tag);
        if (typeof outbound.type !== 'string' || !outbound.type) throw badRequest(`${labelPrefix}出站 ${tag} 缺少类型`);
        if (JSON.stringify(outbound).length > 64 * 1024) throw badRequest(`${labelPrefix}出站 ${tag} 配置过大`);
      }
      if (!tags.has(block.final)) throw badRequest(`${labelPrefix}默认出站必须指向 direct、block 或已添加的出站`);
      for (const rule of block.rules) {
        if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw badRequest(`${labelPrefix}路由规则必须是 JSON 对象`);
        if (rule.action === 'route' && !tags.has(String(rule.outbound || ''))) throw badRequest(`${labelPrefix}路由规则指向了不存在的出站`);
        if (JSON.stringify(rule).length > 16 * 1024) throw badRequest(`${labelPrefix}单条路由规则过大`);
      }
      return block;
    }

    s.routing = validateRoutingBlock(s.routing);
    if (!s.routing.byNode || typeof s.routing.byNode !== 'object' || Array.isArray(s.routing.byNode)) {
      s.routing.byNode = {};
    } else {
      const cleanedByNode = {};
      for (const [nid, cfg] of Object.entries(s.routing.byNode)) {
        if (!/^\d+$/.test(String(nid))) continue;
        if (cfg === null || cfg === undefined) continue;
        cleanedByNode[String(nid)] = validateRoutingBlock(cfg, `节点 #${nid} `);
      }
      s.routing.byNode = cleanedByNode;
    }
    if (s.core.clashPort === s.panel.port || s.core.v2rayPort === s.panel.port) throw badRequest('内核 API 端口不能与面板端口相同');

    s.sub.host = str(s.sub.host, '订阅域名', { required: false, max: 400 });
    if (!Array.isArray(s.sub.hosts)) s.sub.hosts = [];
    if (s.sub.hosts.length > 20) throw badRequest('订阅端点最多配置 20 个');
    s.sub.hosts = s.sub.hosts
      .filter((item) => item && (typeof item === 'string' || typeof item === 'object'))
      .map((item) => {
        if (typeof item === 'string') return { host: str(item, '订阅端点', { min: 1, max: 200 }), label: '', enabled: true };
        const host = str(item.host, '订阅端点地址', { min: 1, max: 200 });
        const label = str(item.label || '', '端点标签', { required: false, max: 40 });
        const port = item.port !== undefined && item.port !== null && item.port !== ''
          ? int(item.port, '端点端口', { min: 1, max: 65535 })
          : undefined;
        const out = { host, label, enabled: item.enabled !== false };
        if (port !== undefined) out.port = port;
        return out;
      });
    s.sub.pathPrefix = str(s.sub.pathPrefix, '订阅路径前缀', { min: 1, max: 32, pattern: /^[a-zA-Z0-9_-]+$/ });
    s.sub.intervalHours = int(s.sub.intervalHours, '订阅更新间隔', { min: 1, max: 168 });
    s.sub.nameTemplate = str(s.sub.nameTemplate || '{remark} · {proto} · {tls}', '节点命名模板', { required: false, max: 120 });
    s.sub.infoNodes = s.sub.infoNodes !== false;
    s.sub.ipv6 = s.sub.ipv6 !== false;
    s.sub.autoDetectUa = s.sub.autoDetectUa !== false;
    s.sub.enableClash = !!s.sub.enableClash;
    s.sub.enableSingbox = !!s.sub.enableSingbox;
    s.sub.enableSurge = s.sub.enableSurge !== false;
    s.sub.enableJson = !!s.sub.enableJson;

    s.traffic.resetDay = int(s.traffic.resetDay, '流量重置日', { min: 0, max: 28 });
    s.traffic.quotaAction = oneOf(s.traffic.quotaAction, '超额动作', ['disable', 'keep']);
    s.traffic.expireAction = oneOf(s.traffic.expireAction, '过期动作', ['disable', 'keep']);

    s.security.loginRateLimit = int(s.security.loginRateLimit, '登录尝试上限', { min: 3, max: 100 });
    s.ui.accent = str(s.ui.accent, '主题强调色', { min: 1, max: 24 });
    return s;
  }

  ensureSecrets() {
    let secrets = this.store.getJsonMeta('secrets');
    if (!secrets || !secrets.panelSecret || !secrets.clashSecret) {
      secrets = {
        panelSecret: randomKey(32),
        clashSecret: randomKey(18),
        createdAt: Date.now(),
      };
      this.store.setJsonMeta('secrets', secrets);
    }
    return secrets;
  }

  secrets() {
    return this.ensureSecrets();
  }

  /** A sub-path token salt, kept stable so links stay valid. */
  subSalt() {
    const s = this.ensureSecrets();
    if (!s.subSalt) {
      s.subSalt = crypto.randomBytes(16).toString('base64url');
      this.store.setJsonMeta('secrets', s);
    }
    return s.subSalt;
  }
}
