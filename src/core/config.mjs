import crypto from 'node:crypto';
import path from 'node:path';
import { isIP } from 'node:net';
import { badRequest, bool, int, isBase64Key, isHostname, isPort, isTag, isUuid, oneOf, str } from '../validate.mjs';
import { randomKey, randomToken, uuid } from '../util.mjs';
import { clientIsActive as domainClientIsActive } from '../domain/account.mjs';
import { buildInboundMultiplex, optimizeRelayOutbound } from '../domain/relay.mjs';

/**
 * Protocol capability matrix. The WebUI reads this through /api/meta, so the
 * server stays the single source of truth for what can be configured.
 */
export const PROTOCOLS = {
  vless: {
    label: 'VLESS',
    tone: 'violet',
    auth: 'uuid',
    defaultPort: 443,
    tlsModes: ['none', 'tls', 'acme', 'reality'],
    transports: ['tcp', 'ws', 'grpc', 'httpupgrade'],
    flows: ['', 'xtls-rprx-vision'],
    description: '轻量无状态协议，配合 Reality 可获得极佳的抗封锁能力。',
  },
  vmess: {
    label: 'VMess',
    tone: 'blue',
    auth: 'uuid',
    defaultPort: 8443,
    tlsModes: ['none', 'tls', 'acme'],
    transports: ['tcp', 'ws', 'grpc', 'httpupgrade'],
    flows: [],
    description: '经典 VMess 协议，兼容所有主流客户端。',
  },
  trojan: {
    label: 'Trojan',
    tone: 'rose',
    auth: 'password',
    defaultPort: 443,
    tlsModes: ['tls', 'acme'],
    transports: ['tcp', 'ws', 'grpc'],
    flows: [],
    description: '伪装为正常 HTTPS 流量，需要 TLS 证书。',
  },
  shadowsocks: {
    label: 'Shadowsocks',
    tone: 'amber',
    auth: 'ss',
    defaultPort: 8388,
    tlsModes: ['none'],
    transports: ['tcp'],
    flows: [],
    methods: ['2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305'],
    description: 'Shadowsocks 2022 多用户，性能优秀、配置简单。',
  },
  hysteria2: {
    label: 'Hysteria 2',
    tone: 'cyan',
    auth: 'password',
    defaultPort: 443,
    tlsModes: ['tls', 'acme'],
    transports: ['quic'],
    flows: [],
    description: '基于 QUIC 的高速协议，弱网与高丢包环境下表现突出。',
  },
  tuic: {
    label: 'TUIC',
    tone: 'emerald',
    auth: 'tuic',
    defaultPort: 443,
    tlsModes: ['tls', 'acme'],
    transports: ['quic'],
    flows: [],
    description: '低延迟 QUIC 协议，支持 0-RTT 与多路复用。',
  },
  anytls: {
    label: 'AnyTLS',
    tone: 'indigo',
    auth: 'password',
    defaultPort: 443,
    tlsModes: ['tls', 'acme'],
    transports: ['tcp'],
    flows: [],
    description: '基于 TLS 的新一代协议，通过填充策略对抗流量分析。',
  },
};

const SS_KEY_BYTES = {
  '2022-blake3-aes-128-gcm': 16,
  '2022-blake3-aes-256-gcm': 32,
  '2022-blake3-chacha20-poly1305': 32,
};

export function protocolMeta() {
  return {
    protocols: PROTOCOLS,
    presets: PRESETS,
    ssMethods: Object.keys(SS_KEY_BYTES),
  };
}

export const PRESETS = [
  {
    id: 'vless-reality',
    name: 'VLESS · Reality',
    protocol: 'vless',
    port: 443,
    tag: 'reality',
    tls: { mode: 'reality', serverName: 'www.microsoft.com', alpn: ['h2', 'http/1.1'], reality: { handshakeServer: 'www.microsoft.com', handshakePort: 443, shortIds: [] } },
    transport: { type: 'tcp' },
    options: { flow: 'xtls-rprx-vision' },
    description: '推荐方案：无需域名与证书，SNI 借用真实站点，抗封锁能力强。',
  },
  {
    id: 'vless-ws-tls',
    name: 'VLESS · WebSocket + TLS',
    protocol: 'vless',
    port: 443,
    tag: 'vless-ws',
    tls: { mode: 'tls', serverName: '', alpn: ['h2', 'http/1.1'] },
    transport: { type: 'ws', path: '/orbit' },
    options: { flow: '' },
    description: '标准 WebSocket + TLS，可配合反代或 CDN 使用。',
  },
  {
    id: 'vmess-ws',
    name: 'VMess · WebSocket',
    protocol: 'vmess',
    port: 8080,
    tag: 'vmess-ws',
    tls: { mode: 'none' },
    transport: { type: 'ws', path: '/vmess' },
    options: {},
    description: '兼容性最好的组合，建议放在 Nginx / CDN 之后。',
  },
  {
    id: 'trojan-tls',
    name: 'Trojan · TLS',
    protocol: 'trojan',
    port: 443,
    tag: 'trojan',
    tls: { mode: 'tls', serverName: '', alpn: ['h2', 'http/1.1'] },
    transport: { type: 'tcp' },
    options: {},
    description: '标准 TLS 伪装，需要为域名签发证书。',
  },
  {
    id: 'ss-2022',
    name: 'Shadowsocks · 2022 多用户',
    protocol: 'shadowsocks',
    port: 8388,
    tag: 'ss',
    tls: { mode: 'none' },
    transport: { type: 'tcp' },
    options: { method: '2022-blake3-aes-128-gcm' },
    description: '无 TLS 的高性能方案，适合作为备用线路。',
  },
  {
    id: 'hysteria2',
    name: 'Hysteria 2 · 弱网优化',
    protocol: 'hysteria2',
    port: 443,
    tag: 'hy2',
    tls: { mode: 'tls', serverName: '', alpn: ['h3'] },
    transport: { type: 'quic' },
    options: { upMbps: 0, downMbps: 0 },
    description: 'QUIC 加速，弱网首选，需要证书与 UDP 端口放行。',
  },
  {
    id: 'tuic',
    name: 'TUIC · v5 低延迟',
    protocol: 'tuic',
    port: 443,
    tag: 'tuic',
    tls: { mode: 'tls', serverName: '', alpn: ['h3'] },
    transport: { type: 'quic' },
    options: { congestionControl: 'bbr' },
    description: '0-RTT QUIC 协议，延迟敏感场景表现优秀。',
  },
  {
    id: 'anytls',
    name: 'AnyTLS · TLS 复用',
    protocol: 'anytls',
    port: 443,
    tag: 'anytls',
    tls: { mode: 'tls', serverName: '', alpn: ['h2', 'http/1.1'] },
    transport: { type: 'tcp' },
    options: {},
    description: 'TLS 内套多路复用，填充策略降低指纹特征。',
  },
];

const LISTENS = new Set(['0.0.0.0', '::', '127.0.0.1', '::1']);

export function normalizeListen(value) {
  const s = str(value || '::', '监听地址', { max: 64 });
  if (LISTENS.has(s)) return s;
  if (/^(\d{1,3}\.){3}\d{1,3}$/.test(s) || s.includes(':')) return s;
  throw badRequest('监听地址必须是 IP 地址（如 0.0.0.0 或 ::）');
}

export function ssKeyBytes(method) {
  return SS_KEY_BYTES[method] || 32;
}

// ---------------------------------------------------------------- inbound input

/**
 * Validate and normalize an inbound payload coming from the WebUI / API.
 * Unknown fields are dropped; protocol-specific defaults are injected.
 */
export function normalizeInboundInput(input, existing = null) {
  if (!input || typeof input !== 'object') throw badRequest('入站配置无效');
  const protocol = oneOf(input.protocol ?? existing?.protocol, '协议', Object.keys(PROTOCOLS));
  const meta = PROTOCOLS[protocol];

  const remark = str(input.remark ?? existing?.remark ?? meta.label, '名称', { min: 1, max: 40 });
  const listen = normalizeListen(input.listen ?? existing?.listen ?? '::');
  const port = int(input.port ?? existing?.port ?? meta.defaultPort, '端口', { min: 1, max: 65535 });
  if (!isPort(port)) throw badRequest('端口不合法');

  const rawTls = { ...(existing?.tls || {}), ...(input.tls || {}) };
  const tls = normalizeTls(rawTls, protocol, meta, existing);
  const transport = normalizeTransport({ ...(existing?.transport || {}), ...(input.transport || {}) }, protocol, meta, tls);
  const options = normalizeOptions({ ...(existing?.options || {}), ...(input.options || {}) }, protocol, existing);
  const externalHost = input.externalHost !== undefined ? str(input.externalHost, '外部地址', { required: false, max: 200 }) : (existing?.externalHost ?? null);
  const externalPort = input.externalPort !== undefined && input.externalPort !== null && input.externalPort !== ''
    ? int(input.externalPort, '外部端口', { min: 1, max: 65535 })
    : (existing?.externalPort ?? null);

  return {
    protocol,
    remark,
    listen,
    port,
    enabled: input.enabled !== undefined ? bool(input.enabled) : (existing?.enabled ?? true),
    tls,
    transport,
    options,
    externalHost: externalHost || null,
    externalPort: externalPort || null,
  };
}

function normalizeTls(tls, protocol, meta, existing) {
  const mode = oneOf(tls.mode || existing?.tls?.mode || (meta.tlsModes.includes('none') ? 'none' : 'tls'), 'TLS 模式', meta.tlsModes);
  const serverName = str(tls.serverName || '', 'SNI / 域名', { required: false, max: 253 });
  const alpn = Array.isArray(tls.alpn) ? tls.alpn.filter((x) => typeof x === 'string').slice(0, 4) : (tls.alpn ? [String(tls.alpn)] : []);
  if (mode === 'none') return { mode: 'none' };

  if (mode === 'reality') {
    if (protocol !== 'vless') throw badRequest('Reality 仅支持 VLESS 协议');
    const r = tls.reality || {};
    const handshakeServer = str(r.handshakeServer || serverName || 'www.microsoft.com', 'Reality 伪装站点', { max: 253 });
    if (!isHostname(handshakeServer)) throw badRequest('Reality 伪装站点必须是域名');
    if (!serverName) throw badRequest('Reality 需要填写 SNI（通常与伪装站点相同）');
    if (!isHostname(serverName)) throw badRequest('SNI 必须是合法域名');
    const keys = ensureRealityKeypair(r);
    let shortIds = Array.isArray(r.shortIds) ? r.shortIds : [];
    shortIds = shortIds.map((s) => String(s).trim()).filter(Boolean);
    if (!shortIds.length) shortIds = [crypto.randomBytes(4).toString('hex')];
    for (const sid of shortIds) {
      if (!/^[0-9a-f]{0,16}$/i.test(sid)) throw badRequest('Reality Short ID 必须是 1-16 位十六进制字符串');
    }
    return {
      mode: 'reality',
      serverName,
      alpn: alpn.length ? alpn : ['h2', 'http/1.1'],
      reality: {
        handshakeServer,
        handshakePort: int(r.handshakePort || 443, 'Reality 伪装端口', { min: 1, max: 65535 }),
        privateKey: keys.privateKey,
        publicKey: keys.publicKey,
        shortIds,
      },
    };
  }

  if (mode === 'acme') {
    if (!serverName || !isHostname(serverName)) throw badRequest('ACME 模式需要填写要签发证书的域名');
    return { mode: 'acme', serverName, alpn: alpn.length ? alpn : defaultAlpn(protocol, tls) };
  }

  // tls: certificate files or inline PEM
  const out = { mode: 'tls', serverName, alpn: alpn.length ? alpn : defaultAlpn(protocol, tls), ...(tls.insecure ? { insecure: true } : {}) };
  const cert = str(tls.certificatePath || '', '证书路径', { required: false, max: 500 });
  const key = str(tls.keyPath || '', '私钥路径', { required: false, max: 500 });
  const certPem = str(tls.certificate || '', '证书内容', { required: false, max: 20000, trim: false });
  const keyPem = str(tls.key || '', '私钥内容', { required: false, max: 20000, trim: false });
  if (certPem && keyPem) {
    if (!certPem.includes('BEGIN CERTIFICATE')) throw badRequest('证书内容不是有效的 PEM');
    if (!keyPem.includes('PRIVATE KEY')) throw badRequest('私钥内容不是有效的 PEM');
    out.certificate = certPem;
    out.key = keyPem;
  } else if (!cert && !key && serverName) {
    // Control-plane Certificate Center managed cert (PEM hydrated per-node on config build)
    out.managedCert = true;
  } else {
    if (!cert || !key) throw badRequest('TLS 模式需要提供证书与私钥（路径、PEM 内容或证书中心域名）');
    out.certificatePath = cert;
    out.keyPath = key;
  }
  return out;
}

function defaultAlpn(protocol) {
  if (protocol === 'hysteria2' || protocol === 'tuic') return ['h3'];
  return ['h2', 'http/1.1'];
}

function normalizeTransport(transport, protocol, meta, tls) {
  // Protocols with fixed transport (fixes S11: editing hy2/tuic failed when
  // legacy rows stored transport.type='tcp').
  if (protocol === 'hysteria2' || protocol === 'tuic') return { type: 'quic' };
  if (protocol === 'shadowsocks' || protocol === 'anytls') return { type: 'tcp' };
  const type = oneOf(transport.type || meta.transports[0] || 'tcp', '传输方式', meta.transports);
  if (type === 'ws') {
    const p = str(transport.path || '/', 'WebSocket 路径', { min: 1, max: 200 });
    if (!p.startsWith('/')) throw badRequest('WebSocket 路径必须以 / 开头');
    return { type, path: p, host: str(transport.host || '', 'WebSocket Host', { required: false, max: 200 }) || undefined };
  }
  if (type === 'grpc') {
    return { type, serviceName: str(transport.serviceName || 'orbit', 'gRPC 服务名', { min: 1, max: 100 }) };
  }
  if (type === 'httpupgrade') {
    const p = str(transport.path || '/', 'HTTPUpgrade 路径', { min: 1, max: 200 });
    if (!p.startsWith('/')) throw badRequest('HTTPUpgrade 路径必须以 / 开头');
    return { type, path: p, host: str(transport.host || '', 'HTTPUpgrade Host', { required: false, max: 200 }) || undefined };
  }
  return { type: 'tcp' };
}

function normalizeOptions(options, protocol, existing) {
  if (protocol === 'vless') {
    const flow = oneOf(options.flow || '', 'VLESS Flow', PROTOCOLS.vless.flows);
    return { flow };
  }
  if (protocol === 'shadowsocks') {
    const method = oneOf(options.method || existing?.options?.method || '2022-blake3-aes-128-gcm', '加密方式', Object.keys(SS_KEY_BYTES));
    const bytes = ssKeyBytes(method);
    const serverKey = options.serverKey || existing?.options?.serverKey;
    if (serverKey && (!isBase64Key(serverKey, bytes))) throw badRequest('Shadowsocks 服务端密钥格式不正确');
    return { method, serverKey: serverKey || randomKey(bytes) };
  }
  if (protocol === 'hysteria2') {
    const obfs = options.obfs && typeof options.obfs === 'object' ? options.obfs : null;
    const password = obfs?.password ? str(obfs.password, '混淆密码', { min: 1, max: 128 }) : '';
    return {
      upMbps: int(options.upMbps || 0, '上行带宽', { min: 0, max: 100000 }),
      downMbps: int(options.downMbps || 0, '下行带宽', { min: 0, max: 100000 }),
      masquerade: str(options.masquerade || '', '伪装站点', { required: false, max: 300 }),
      obfs: password ? { type: 'salamander', password } : null,
    };
  }
  if (protocol === 'tuic') {
    return { congestionControl: oneOf(options.congestionControl || 'bbr', '拥塞控制', ['cubic', 'new_reno', 'bbr']) };
  }
  if (protocol === 'anytls') {
    return {};
  }
  return {};
}

// ---------------------------------------------------------------- credentials

export function defaultClientCredential(protocol, inbound) {
  if (protocol === 'shadowsocks') return { password: randomKey(ssKeyBytes(inbound?.options?.method)) };
  if (protocol === 'tuic') return { uuid: uuid(), password: randomToken(18) };
  if (protocol === 'vless' || protocol === 'vmess') return { uuid: uuid() };
  return { password: randomToken(18) };
}

export function clientCoreSecret(client, inbound) {
  if (!inbound) return null;
  if (inbound.protocol === 'shadowsocks') {
    const serverKey = inbound.options?.serverKey;
    return `${serverKey}:${client.password}`;
  }
  return null;
}

export function ensureRealityKeypair(reality = {}) {
  if (reality.privateKey && reality.publicKey) {
    return { privateKey: reality.privateKey, publicKey: reality.publicKey };
  }
  if (reality.privateKey && !reality.publicKey) {
    const publicKey = deriveRealityPublicKey(reality.privateKey);
    if (!publicKey) throw badRequest('Reality 私钥无效，请重新生成密钥对');
    return { privateKey: reality.privateKey, publicKey };
  }
  return generateRealityKeypair();
}

/** X25519 keypair in the exact base64url format sing-box expects. */
export function generateRealityKeypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const priv = privateKey.export({ format: 'der', type: 'pkcs8' });
  const pub = publicKey.export({ format: 'der', type: 'spki' });
  // PKCS#8: 16-byte header + 32-byte scalar; SPKI: 12-byte header + 32-byte key
  return {
    privateKey: priv.subarray(priv.length - 32).toString('base64url'),
    publicKey: pub.subarray(pub.length - 32).toString('base64url'),
  };
}

export function deriveRealityPublicKey(privateKeyB64) {
  try {
    const raw = Buffer.from(privateKeyB64, 'base64url');
    if (raw.length !== 32) return null;
    const der = Buffer.concat([Buffer.from('302e020100300506032b656e04220420', 'hex'), raw]);
    const key = crypto.createPrivateKey({ key: der, format: 'der', type: 'pkcs8' });
    const pub = crypto.createPublicKey(key).export({ format: 'der', type: 'spki' });
    return pub.subarray(pub.length - 32).toString('base64url');
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- sing-box config

export function clientIsActive(client, at = Date.now()) {
  return domainClientIsActive(client, at);
}

/**
 * Translate panel entities into a sing-box configuration.
 * Inbounds with zero active clients are skipped (sing-box rejects empty users),
 * and every skipped inbound is reported so the UI can explain why.
 */
export function buildCoreConfig({ inbounds, settings, secrets, paths, at = Date.now(), v2rayApi = false, nodeId = null }) {
  const coreInbounds = [];
  const certificateProviders = [];
  const skipped = [];
  const activeClientIds = [];
  const userEmails = new Set();
  const inboundTags = [];

  const filteredInbounds = nodeId ? inbounds.filter((i) => (i.nodeId || 1) === Number(nodeId)) : inbounds;
  for (const inbound of filteredInbounds) {
    if (!inbound.enabled) {
      skipped.push({ id: inbound.id, reason: '已禁用' });
      continue;
    }
    const active = inbound.clients.filter((c) => clientIsActive(c, at));
    if (!active.length) {
      skipped.push({ id: inbound.id, reason: '没有可用客户端（已禁用 / 过期 / 超额）' });
      continue;
    }
    const built = buildInbound(inbound, active, { settings, paths, certificateProviders });
    coreInbounds.push(built);
    inboundTags.push(built.tag);
    activeClientIds.push(...active.map((c) => c.id));
    for (const c of active) userEmails.add(c.email);
  }

  const globalRouting = settings.routing || {};
  const nodeOverride = nodeId && globalRouting.byNode ? globalRouting.byNode[String(nodeId)] : null;
  const routing = nodeOverride || globalRouting;
  const directOutbound = { type: 'direct', tag: 'direct' };
  if (routing.direct?.inet4) directOutbound.inet4_bind_address = routing.direct.inet4;
  if (routing.direct?.inet6) directOutbound.inet6_bind_address = routing.direct.inet6;
  if (routing.direct?.domainStrategy) directOutbound.domain_strategy = routing.direct.domainStrategy;
  const outbounds = [directOutbound, { type: 'block', tag: 'block' }];
  const optimizeRelay = routing.optimizeRelay !== false;
  for (const outbound of routing.outbounds || []) {
    if (!outbound || typeof outbound !== 'object' || Array.isArray(outbound)) continue;
    if (!outbound.tag || outbound.tag === 'direct' || outbound.tag === 'block') continue;
    const cloned = JSON.parse(JSON.stringify(outbound));
    // Auto-optimize relay hops (detour/multi-hop outbounds) with TFO + h2mux unless explicitly configured.
    outbounds.push(optimizeRelay && cloned.detour ? optimizeRelayOutbound(cloned) : cloned);
  }
  const finalTag = outbounds.some((o) => o.tag === routing.final) ? routing.final : 'direct';
  const activeInboundTagSet = new Set(inboundTags);
  const routeRules = [];
  for (const rawRule of JSON.parse(JSON.stringify(routing.rules || []))) {
    // Filter out inbound-scoped rules referencing foreign nodes' inbounds so per-node sing-box check never fails.
    if (rawRule.inbound !== undefined && nodeId) {
      const list = Array.isArray(rawRule.inbound) ? rawRule.inbound : [rawRule.inbound];
      const kept = list.filter((t) => activeInboundTagSet.has(t));
      if (!kept.length) continue;
      rawRule.inbound = Array.isArray(rawRule.inbound) ? kept : kept[0];
    }
    routeRules.push(rawRule);
  }

  const dnsSettings = settings.dns || {};
  let dnsConfig = null;
  let dnsTag = null;
  if (dnsSettings.enabled) {
    const servers = (dnsSettings.servers || []).map((value, index) => parseDnsServer(value, index)).filter(Boolean);
    if (servers.length) {
      // DoH/DoT servers addressed by hostname need a bootstrap resolver;
      // prefer another IP-based upstream, otherwise fall back to local DNS.
      let bootstrap = servers.find((server) => server.type !== 'local' && isIP(server.server));
      if (!bootstrap && servers.some((server) => server.type !== 'local' && !isIP(server.server))) {
        bootstrap = { type: 'local', tag: 'orbit-dns-bootstrap' };
        servers.push(bootstrap);
      }
      for (const server of servers) {
        if (server.type !== 'local' && !isIP(server.server)) server.domain_resolver = bootstrap.tag;
      }
      dnsConfig = { servers, final: servers[0].tag };
      if (dnsSettings.strategy) dnsConfig.strategy = dnsSettings.strategy;
      dnsTag = servers[0].tag;
      if (dnsSettings.hijack) routeRules.unshift({ protocol: 'dns', action: 'hijack-dns' });
    }
  }

  const experimental = {
    clash_api: {
      external_controller: `127.0.0.1:${settings.core.clashPort}`,
      secret: secrets.clashSecret,
      default_mode: settings.core.clashMode || 'rule',
    },
    cache_file: { enabled: true, path: path.join(paths.core, 'cache.db') },
  };
  if (v2rayApi) {
    // Official sing-box builds omit this service; only enable it when the
    // installed core advertises the with_v2ray_api build tag.
    experimental.v2ray_api = {
      listen: `127.0.0.1:${settings.core.v2rayPort}`,
      stats: {
        enabled: true,
        users: [...userEmails],
        inbounds: inboundTags,
        outbounds: outbounds.map((o) => o.tag),
      },
    };
  }

  const config = {
    log: { level: settings.core.logLevel || 'info', timestamp: true },
    inbounds: coreInbounds,
    outbounds,
    route: dnsTag ? { rules: routeRules, final: finalTag, default_domain_resolver: { server: dnsTag } } : { rules: routeRules, final: finalTag },
    experimental,
  };
  if (dnsConfig) config.dns = dnsConfig;
  if (certificateProviders.length) config.certificate_providers = certificateProviders;
  applyExtraConfig(config, settings.core.extraConfig);

  return {
    config,
    meta: {
      generatedAt: at,
      v2rayApi,
      inbounds: coreInbounds.map((i) => ({ tag: i.tag, type: i.type, port: i.listen_port, users: (i.users || []).length })),
      skipped,
      activeClientIds,
    },
  };
}

export function buildInbound(inbound, activeClients, ctx) {
  const base = {
    type: inbound.protocol === 'shadowsocks' ? 'shadowsocks' : inbound.protocol,
    tag: inbound.tag,
    listen: inbound.listen,
    listen_port: inbound.port,
  };
  // QUIC protocols do not accept the TCP Fast Open option.
  if (!['hysteria2', 'tuic'].includes(inbound.protocol)) base.tcp_fast_open = true;
  const users = activeClients.map((c) => coreUser(inbound, c));
  const out = { ...base, users };
  if (inbound.protocol === 'shadowsocks') {
    out.method = inbound.options.method;
    out.password = inbound.options.serverKey;
    out.users = activeClients.map((c) => ({ name: c.email, password: c.password }));
  }
  const tls = buildTls(inbound, ctx);
  if (tls) out.tls = tls;
  const transport = buildTransport(inbound);
  if (transport) out.transport = transport;
  if (inbound.options?.multiplex?.enabled && ['vless', 'vmess', 'trojan', 'shadowsocks'].includes(inbound.protocol)) {
    const mux = buildInboundMultiplex(inbound.options.multiplex);
    if (mux) out.multiplex = mux;
  }
  if (inbound.protocol === 'hysteria2') {
    if (inbound.options.upMbps) out.up_mbps = inbound.options.upMbps;
    if (inbound.options.downMbps) out.down_mbps = inbound.options.downMbps;
    if (inbound.options.obfs?.password) out.obfs = inbound.options.obfs;
    if (inbound.options.masquerade) out.masquerade = inbound.options.masquerade;
  }
  if (inbound.protocol === 'tuic') {
    out.congestion_control = inbound.options.congestionControl || 'bbr';
  }
  if (inbound.protocol === 'anytls') {
    // anytls only has tls + users, nothing extra
  }
  return mergeInboundAdvanced(out, inbound.advanced);
}

function coreUser(inbound, client) {
  const p = inbound.protocol;
  if (p === 'vless') {
    const user = { name: client.email, uuid: client.uuid };
    const flow = client.flow !== undefined && client.flow !== null ? client.flow : (inbound.options?.flow || '');
    if (flow) user.flow = flow;
    return user;
  }
  if (p === 'vmess') return { name: client.email, uuid: client.uuid };
  if (p === 'tuic') return { name: client.email, uuid: client.uuid, password: client.password };
  return { name: client.email, password: client.password };
}

function buildTls(inbound, { paths, certificateProviders }) {
  const tls = inbound.tls || {};
  if (!tls.mode || tls.mode === 'none') return null;
  const out = { enabled: true, server_name: tls.serverName || undefined };
  if (tls.alpn?.length) out.alpn = tls.alpn;
  if (tls.mode === 'reality') {
    out.reality = {
      enabled: true,
      handshake: { server: tls.reality.handshakeServer, server_port: tls.reality.handshakePort },
      private_key: tls.reality.privateKey,
      short_id: tls.reality.shortIds,
    };
    return out;
  }
  if (tls.mode === 'acme') {
    const tag = `acme-${inbound.id}`;
    const provider = {
      type: 'acme',
      tag,
      domain: [tls.serverName],
      data_directory: path.join(paths.certs, 'acme', String(inbound.id)),
      key_type: tls.acmeKeyType || 'p256',
    };
    if (tls.acmeEmail) provider.email = tls.acmeEmail;
    if (tls.acmeProvider) provider.provider = tls.acmeProvider;
    if (tls.acmeAlternativeHttpPort) provider.alternative_http_port = Number(tls.acmeAlternativeHttpPort);
    if (tls.acmeAlternativeTlsPort) provider.alternative_tls_port = Number(tls.acmeAlternativeTlsPort);
    if (tls.acmeDisableHttpChallenge) provider.disable_http_challenge = true;
    if (tls.acmeDisableTlsAlpnChallenge) provider.disable_tls_alpn_challenge = true;
    certificateProviders.push(provider);
    out.certificate_provider = tag;
    return out;
  }
  // tls: inline PEM or file paths
  if (tls.certificate && tls.key) {
    out.certificate = tls.certificate;
    out.key = tls.key;
  } else {
    out.certificate_path = tls.certificatePath;
    out.key_path = tls.keyPath;
  }
  return out;
}

function buildTransport(inbound) {
  const t = inbound.transport || {};
  if (!t.type || t.type === 'tcp' || inbound.protocol === 'shadowsocks') return null;
  if (inbound.protocol === 'hysteria2' || inbound.protocol === 'tuic' || inbound.protocol === 'anytls') return null;
  if (t.type === 'ws') {
    const ws = { type: 'ws', path: t.path || '/' };
    if (t.host) ws.headers = { Host: t.host };
    return ws;
  }
  if (t.type === 'grpc') return { type: 'grpc', service_name: t.serviceName || 'orbit' };
  if (t.type === 'httpupgrade') {
    const hu = { type: 'httpupgrade', path: t.path || '/' };
    if (t.host) hu.host = t.host;
    return hu;
  }
  return null;
}

export function inboundTagFor(id, protocol, port) {
  const tag = `${protocol}-${port}-${id}`;
  return isTag(tag) ? tag : `${protocol}-${port}`;
}

/** Deep merge where arrays and scalars replace, plain objects merge. */
/**
 * Translate a user-entered DNS upstream into a sing-box typed DNS server.
 * Accepts bare IPs/hostnames, udp://, tcp://, tls://, quic://, https:// and h3://.
 */
function parseDnsServer(value, index) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const tag = `orbit-dns-${index + 1}`;
  if (raw === 'local') return { type: 'local', tag };

  const schemeMatch = raw.match(/^([a-z0-9]+):\/\/(.+)$/i);
  const scheme = schemeMatch ? schemeMatch[1].toLowerCase() : 'udp';
  const rest = schemeMatch ? schemeMatch[2] : raw;
  if (!['udp', 'tcp', 'tls', 'quic', 'https', 'h3'].includes(scheme)) {
    throw new Error(`不支持的 DNS 协议：${scheme}`);
  }

  if (scheme === 'https' || scheme === 'h3') {
    let url;
    try { url = new URL(raw); } catch { throw new Error(`DNS 地址无效：${raw}`); }
    if (!url.hostname) throw new Error(`DNS 地址无效：${raw}`);
    return {
      type: scheme,
      tag,
      server: url.hostname,
      server_port: url.port ? Number(url.port) : 443,
      path: url.pathname && url.pathname !== '/' ? url.pathname : '/dns-query',
    };
  }

  let host = rest;
  let port = null;
  if (host.startsWith('[')) {
    const end = host.indexOf(']');
    if (end < 0) throw new Error(`DNS 地址无效：${raw}`);
    const suffix = host.slice(end + 1);
    host = host.slice(1, end);
    if (suffix.startsWith(':')) port = Number(suffix.slice(1));
  } else {
    const parts = host.split(':');
    if (parts.length === 2) {
      host = parts[0];
      port = Number(parts[1]);
    }
  }
  if (!host) throw new Error(`DNS 地址无效：${raw}`);
  if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) throw new Error(`DNS 端口无效：${raw}`);
  const defaultPort = scheme === 'tls' || scheme === 'quic' ? 853 : 53;
  return { type: scheme, tag, server: host, server_port: port || defaultPort };
}

function mergeDeep(base, patch) {  if (Array.isArray(patch)) return patch.slice();
  if (!patch || typeof patch !== 'object') return patch;
  const out = base && typeof base === 'object' && !Array.isArray(base) ? { ...base } : {};
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    out[key] = value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])
      ? mergeDeep(out[key], value)
      : value;
  }
  return out;
}

/**
 * Merge the per-inbound "advanced" JSON into the generated object. Identity
 * fields (type/tag/listen/port/users) stay panel-controlled; everything else
 * (multiplex, udp_timeout, tls.reality.max_time_difference, transport early
 * data, protocol knobs, ...) can be tuned per node.
 */
function mergeInboundAdvanced(out, advanced) {
  if (!advanced || typeof advanced !== 'object' || Array.isArray(advanced)) return out;
  const merged = mergeDeep(out, advanced);
  merged.type = out.type;
  merged.tag = out.tag;
  merged.listen = out.listen;
  merged.listen_port = out.listen_port;
  merged.users = out.users;
  return merged;
}

const EXTRA_ROOT_KEYS = ['dns', 'route', 'ntp', 'endpoints', 'services', 'certificate', 'certificate_providers', 'http_clients', 'network_namespaces', 'experimental'];

/**
 * Merge user-supplied root config fragments (DNS, routing, services, ...).
 * The panel-owned Clash/V2Ray API endpoints and inbounds/outbounds stay
 * untouchable so statistics and node definitions cannot be accidentally lost.
 */
function applyExtraConfig(config, extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return;
  const fragments = JSON.parse(JSON.stringify(extra));
  if (fragments.experimental && typeof fragments.experimental === 'object') {
    delete fragments.experimental.clash_api;
    delete fragments.experimental.v2ray_api;
  }
  delete fragments.inbounds;
  delete fragments.outbounds;
  delete fragments.log;
  delete fragments.route?.final;
  for (const key of EXTRA_ROOT_KEYS) {
    const value = fragments[key];
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      if (key === 'certificate_providers') config.certificate_providers = [...(config.certificate_providers || []), ...value];
      else config[key] = value;
    } else if (typeof value === 'object') {
      if (key === 'route') {
        const { rules, ...rest } = value;
        config.route = mergeDeep(config.route || {}, rest);
        if (Array.isArray(rules)) config.route.rules = [...(config.route.rules || []), ...rules];
      } else {
        config[key] = mergeDeep(config[key] || {}, value);
      }
    }
  }
}

