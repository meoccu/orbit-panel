import { base64url } from '../util.mjs';
import { clientCoreSecret } from './config.mjs';
import { stringifyYaml, quoteYamlString } from './yaml.mjs';
import { formatHostForUri, resolveEndpoints, stripBrackets } from '../domain/endpoints.mjs';
import { renderNodeName } from '../domain/naming.mjs';

/** Resolve the primary address clients should connect to. */
export function endpointFor(inbound, settings, override = null) {
  if (override?.host) {
    return {
      host: stripBrackets(override.host),
      port: override.port || inbound.externalPort || inbound.port,
      label: override.label || '',
      family: override.family || 'domain',
    };
  }
  const eps = resolveEndpoints(inbound, settings);
  if (eps.length) return eps[0];
  return {
    host: stripBrackets(inbound.externalHost || settings?.sub?.host || ''),
    port: inbound.externalPort || inbound.port,
    label: '',
    family: 'domain',
  };
}

export function formatHost(host) {
  return formatHostForUri(host);
}

export function nodeName(inbound, client, suffix = '') {
  const base = inbound.remark || `${inbound.protocol}-${inbound.port}`;
  return `${base}${suffix ? ' ' + suffix : ''}`;
}

function tlsSecurity(inbound) {
  const mode = inbound.tls?.mode || 'none';
  if (mode === 'reality') return 'reality';
  if (mode === 'tls' || mode === 'acme') return 'tls';
  return 'none';
}

function transportQuery(inbound) {
  const t = inbound.transport || {};
  if (inbound.protocol === 'hysteria2' || inbound.protocol === 'tuic') return { type: 'quic' };
  if (inbound.protocol === 'shadowsocks' || inbound.protocol === 'anytls') return { type: 'tcp' };
  if (t.type === 'ws') {
    return { type: 'ws', path: t.path || '/', host: t.host || '' };
  }
  if (t.type === 'grpc') {
    return { type: 'grpc', serviceName: t.serviceName || 'orbit' };
  }
  if (t.type === 'httpupgrade') {
    return { type: 'httpupgrade', path: t.path || '/', host: t.host || '' };
  }
  return { type: 'tcp' };
}

function effectiveFlow(inbound, client) {
  if (inbound.protocol !== 'vless') return '';
  const tr = transportQuery(inbound);
  if (tr.type !== 'tcp') return '';
  if (client?.flow !== undefined && client?.flow !== null && client.flow !== '') return client.flow;
  return inbound.options?.flow || '';
}

function fingerprintOf(inbound) {
  return inbound.tls?.fingerprint || 'chrome';
}

/**
 * Build a standard share link (v2rayN / v2rayNG / Shadowrocket / NekoBox / Streisand).
 * Supports IPv6 bracket formatting and SIP022 for Shadowsocks 2022.
 */
export function buildLink(inbound, client, settings, { name, endpoint } = {}) {
  const ep = endpointFor(inbound, settings, endpoint);
  const host = ep.host;
  const port = ep.port;
  const h = formatHostForUri(host);
  const resolvedName = name || renderNodeName({ inbound, client, endpoint: ep, template: settings?.sub?.nameTemplate });
  const label = encodeURIComponent(resolvedName);
  const security = tlsSecurity(inbound);
  const sni = inbound.tls?.serverName || '';
  const alpn = (inbound.tls?.alpn || []).join(',');
  const tr = transportQuery(inbound);
  const fp = fingerprintOf(inbound);

  switch (inbound.protocol) {
    case 'vless': {
      const q = new URLSearchParams();
      q.set('encryption', 'none');
      q.set('type', tr.type);
      q.set('security', security);
      const flow = effectiveFlow(inbound, client);
      if (flow) q.set('flow', flow);
      if (sni) q.set('sni', sni);
      if (alpn) q.set('alpn', alpn);
      if (security === 'reality') {
        q.set('pbk', inbound.tls.reality.publicKey);
        q.set('sid', inbound.tls.reality.shortIds[0] || '');
        q.set('fp', fp);
        q.set('spx', '/');
      } else if (security === 'tls') {
        q.set('fp', fp);
      }
      if (tr.type === 'ws') {
        q.set('path', tr.path);
        if (tr.host) q.set('host', tr.host);
      } else if (tr.type === 'grpc') {
        q.set('serviceName', tr.serviceName);
        q.set('mode', 'gun');
      } else if (tr.type === 'httpupgrade') {
        q.set('path', tr.path);
        if (tr.host) q.set('host', tr.host);
      } else {
        q.set('headerType', 'none');
      }
      return `vless://${client.uuid}@${h}:${port}?${q.toString()}#${label}`;
    }
    case 'vmess': {
      const obj = {
        v: '2',
        ps: resolvedName,
        add: stripBrackets(host),
        port: String(port),
        id: client.uuid,
        aid: '0',
        scy: 'auto',
        net: tr.type,
        type: 'none',
        host: tr.host || sni || '',
        path: tr.type === 'grpc' ? tr.serviceName : (tr.path || ''),
        tls: security === 'tls' ? 'tls' : '',
        sni,
        alpn,
        fp: security === 'tls' ? fp : '',
      };
      return `vmess://${Buffer.from(JSON.stringify(obj), 'utf8').toString('base64')}`;
    }
    case 'trojan': {
      const q = new URLSearchParams();
      q.set('security', 'tls');
      if (sni) q.set('sni', sni);
      if (alpn) q.set('alpn', alpn);
      q.set('fp', fp);
      q.set('type', tr.type);
      if (tr.type === 'ws' || tr.type === 'httpupgrade') {
        q.set('path', tr.path);
        if (tr.host) q.set('host', tr.host);
      } else if (tr.type === 'grpc') {
        q.set('serviceName', tr.serviceName);
        q.set('mode', 'gun');
      }
      return `trojan://${encodeURIComponent(client.password)}@${h}:${port}?${q.toString()}#${label}`;
    }
    case 'shadowsocks': {
      const method = inbound.options.method;
      const combined = clientCoreSecret(client, inbound);
      // SIP022: Shadowsocks 2022 userinfo MUST be percent-encoded `method:password`, NOT base64.
      if (String(method).startsWith('2022-')) {
        const userinfo = encodeURIComponent(`${method}:${combined}`);
        return `ss://${userinfo}@${h}:${port}#${label}`;
      }
      const auth = base64url(Buffer.from(`${method}:${combined}`, 'utf8'));
      return `ss://${auth}@${h}:${port}#${label}`;
    }
    case 'hysteria2': {
      const q = new URLSearchParams();
      if (sni) q.set('sni', sni);
      q.set('alpn', 'h3');
      q.set('insecure', inbound.tls?.insecure ? '1' : '0');
      if (inbound.options.obfs?.password) {
        q.set('obfs', 'salamander');
        q.set('obfs-password', inbound.options.obfs.password);
      }
      return `hysteria2://${encodeURIComponent(client.password)}@${h}:${port}?${q.toString()}#${label}`;
    }
    case 'tuic': {
      const q = new URLSearchParams();
      if (sni) q.set('sni', sni);
      q.set('alpn', 'h3');
      if (inbound.tls?.insecure) q.set('allow_insecure', '1');
      q.set('congestion_control', inbound.options.congestionControl || 'bbr');
      q.set('udp_relay_mode', 'native');
      return `tuic://${client.uuid}:${encodeURIComponent(client.password)}@${h}:${port}?${q.toString()}#${label}`;
    }
    case 'anytls': {
      const q = new URLSearchParams();
      q.set('security', 'tls');
      q.set('type', 'tcp');
      if (sni) q.set('sni', sni);
      q.set('alpn', alpn || 'h2,http/1.1');
      q.set('fp', fp);
      q.set('insecure', inbound.tls?.insecure ? '1' : '0');
      return `anytls://${encodeURIComponent(client.password)}@${h}:${port}?${q.toString()}#${label}`;
    }
    default:
      return '';
  }
}

/** Display-only info node URI for Base64 / v2rayN / Shadowrocket clients. */
export function buildInfoLink(name) {
  return `vless://00000000-0000-0000-0000-000000000000@info.orbit.invalid:443?encryption=none&type=tcp&security=none#${encodeURIComponent(name)}`;
}

/** sing-box outbound object for the client subscription. */
export function buildOutbound(inbound, client, settings, tag, { endpoint } = {}) {
  const ep = endpointFor(inbound, settings, endpoint);
  const host = stripBrackets(ep.host);
  const port = ep.port;
  const tls = inbound.tls || {};
  const security = tlsSecurity(inbound);
  const tr = transportQuery(inbound);
  const fp = fingerprintOf(inbound);
  const out = { type: inbound.protocol, tag, server: host, server_port: port };

  if (inbound.protocol === 'vless') {
    out.uuid = client.uuid;
    const flow = effectiveFlow(inbound, client);
    if (flow) out.flow = flow;
  } else if (inbound.protocol === 'vmess') {
    out.uuid = client.uuid;
    out.security = 'auto';
  } else if (inbound.protocol === 'trojan') {
    out.password = client.password;
  } else if (inbound.protocol === 'shadowsocks') {
    out.method = inbound.options.method;
    out.password = clientCoreSecret(client, inbound);
  } else if (inbound.protocol === 'hysteria2') {
    out.password = client.password;
    if (inbound.options.upMbps) out.up_mbps = inbound.options.upMbps;
    if (inbound.options.downMbps) out.down_mbps = inbound.options.downMbps;
    if (inbound.options.obfs?.password) out.obfs = { type: 'salamander', password: inbound.options.obfs.password };
  } else if (inbound.protocol === 'tuic') {
    out.uuid = client.uuid;
    out.password = client.password;
    out.congestion_control = inbound.options.congestionControl || 'bbr';
    out.udp_relay_mode = 'native';
  } else if (inbound.protocol === 'anytls') {
    out.password = client.password;
  }

  if (!['hysteria2', 'tuic', 'anytls', 'shadowsocks'].includes(inbound.protocol)) {
    if (tr.type === 'ws') {
      out.transport = { type: 'ws', path: tr.path };
      if (tr.host) out.transport.headers = { Host: tr.host };
    } else if (tr.type === 'grpc') {
      out.transport = { type: 'grpc', service_name: tr.serviceName };
    } else if (tr.type === 'httpupgrade') {
      out.transport = { type: 'httpupgrade', path: tr.path };
      if (tr.host) out.transport.host = tr.host;
    }
  }

  const allowInsecure = Boolean(tls.insecure);
  if (inbound.protocol === 'hysteria2' || inbound.protocol === 'tuic') {
    out.tls = { enabled: true, server_name: tls.serverName || undefined, alpn: ['h3'], insecure: allowInsecure };
    return out;
  }
  if (inbound.protocol === 'anytls') {
    out.tls = {
      enabled: true,
      server_name: tls.serverName || undefined,
      insecure: allowInsecure,
      alpn: tls.alpn?.length ? tls.alpn : ['h2', 'http/1.1'],
      utls: { enabled: true, fingerprint: fp },
    };
    return out;
  }
  if (security === 'none') return out;

  out.tls = {
    enabled: true,
    server_name: tls.serverName || undefined,
    insecure: allowInsecure,
    alpn: tls.alpn?.length ? tls.alpn : undefined,
    utls: { enabled: true, fingerprint: fp },
  };
  if (security === 'reality') {
    out.tls.reality = {
      enabled: true,
      public_key: tls.reality.publicKey,
      short_id: tls.reality.shortIds[0] || '',
    };
  }
  return out;
}

export function buildInfoSingboxOutbound(name) {
  return { type: 'socks', tag: name, server: 'info.orbit.invalid', server_port: 443 };
}

/** Clash / Mihomo proxy object for the YAML subscription. */
export function buildClashProxy(inbound, client, settings, name, { endpoint } = {}) {
  const ep = endpointFor(inbound, settings, endpoint);
  const host = stripBrackets(ep.host);
  const port = ep.port;
  const tls = inbound.tls || {};
  const security = tlsSecurity(inbound);
  const tr = transportQuery(inbound);
  const fp = fingerprintOf(inbound);
  const p = { name, type: inbound.protocol, server: host, port, udp: true };

  if (inbound.protocol === 'vless') {
    p.uuid = client.uuid;
    const flow = effectiveFlow(inbound, client);
    if (flow) p.flow = flow;
    p.network = tr.type === 'httpupgrade' ? 'ws' : tr.type;
    if (security !== 'none') {
      p.tls = true;
      if (tls.serverName) p.servername = tls.serverName;
      p['client-fingerprint'] = fp;
      if (tls.alpn?.length) p.alpn = tls.alpn;
      if (security === 'tls') p['skip-cert-verify'] = Boolean(tls.insecure);
    }
    if (security === 'reality') {
      p['reality-opts'] = { 'public-key': tls.reality.publicKey, 'short-id': tls.reality.shortIds[0] || '' };
    }
  } else if (inbound.protocol === 'vmess') {
    p.uuid = client.uuid;
    p.alterId = 0;
    p.cipher = 'auto';
    p.network = tr.type === 'httpupgrade' ? 'ws' : tr.type;
    if (security !== 'none') {
      p.tls = true;
      if (tls.serverName) p.servername = tls.serverName;
      p['client-fingerprint'] = fp;
      if (tls.alpn?.length) p.alpn = tls.alpn;
      p['skip-cert-verify'] = Boolean(tls.insecure);
    }
  } else if (inbound.protocol === 'trojan') {
    p.password = client.password;
    if (tls.serverName) p.sni = tls.serverName;
    p['skip-cert-verify'] = Boolean(tls.insecure);
    p['client-fingerprint'] = fp;
    p.network = tr.type === 'httpupgrade' ? 'ws' : tr.type;
    if (tls.alpn?.length) p.alpn = tls.alpn;
  } else if (inbound.protocol === 'shadowsocks') {
    p.type = 'ss';
    p.cipher = inbound.options.method;
    p.password = clientCoreSecret(client, inbound);
  } else if (inbound.protocol === 'hysteria2') {
    p.password = client.password;
    if (tls.serverName) p.sni = tls.serverName;
    p.alpn = ['h3'];
    p['skip-cert-verify'] = Boolean(tls.insecure);
    if (inbound.options.upMbps) p.up = `${inbound.options.upMbps} Mbps`;
    if (inbound.options.downMbps) p.down = `${inbound.options.downMbps} Mbps`;
    if (inbound.options.obfs?.password) {
      p.obfs = 'salamander';
      p['obfs-password'] = inbound.options.obfs.password;
    }
  } else if (inbound.protocol === 'tuic') {
    p.uuid = client.uuid;
    p.password = client.password;
    if (tls.serverName) p.sni = tls.serverName;
    p.alpn = ['h3'];
    p['congestion-controller'] = inbound.options.congestionControl || 'bbr';
    p['udp-relay-mode'] = 'native';
    p['skip-cert-verify'] = Boolean(tls.insecure);
  } else if (inbound.protocol === 'anytls') {
    p.password = client.password;
    if (tls.serverName) p.sni = tls.serverName;
    p.alpn = tls.alpn?.length ? tls.alpn : ['h2', 'http/1.1'];
    p['client-fingerprint'] = fp;
    p['skip-cert-verify'] = Boolean(tls.insecure);
  }

  if (!['hysteria2', 'tuic', 'anytls', 'shadowsocks'].includes(inbound.protocol)) {
    if (tr.type === 'ws') {
      p.network = 'ws';
      p['ws-opts'] = { path: tr.path };
      if (tr.host) p['ws-opts'].headers = { Host: tr.host };
    } else if (tr.type === 'grpc') {
      p.network = 'grpc';
      p['grpc-opts'] = { 'grpc-service-name': tr.serviceName };
    } else if (tr.type === 'httpupgrade') {
      // Mihomo represents V2Ray HTTPUpgrade via ws + v2ray-http-upgrade: true
      p.network = 'ws';
      p['ws-opts'] = { path: tr.path, 'v2ray-http-upgrade': true };
      if (tr.host) p['ws-opts'].headers = { Host: tr.host };
    }
  }

  return p;
}

export function buildInfoClashProxy(name) {
  return { name, type: 'socks5', server: 'info.orbit.invalid', port: 443 };
}

export function yamlString(value) {
  return quoteYamlString(value);
}

/**
 * Full Clash / Mihomo YAML configuration rendered through the structured YAML
 * serializer (IPv6-enabled, DNS configured, select + url-test + fallback groups,
 * info proxies kept out of url-test/fallback).
 */
export function buildClashConfig(
  entries,
  { groupName = 'Orbit', mixedPort = 7890, ipv6 = true, infoProxies = [] } = {},
) {
  const realNames = entries.map((p) => p.name);
  const infoNames = infoProxies.map((p) => p.name);
  const allProxies = [...entries, ...infoProxies];

  const autoGroupName = '⚡ 自动选择';
  const fallbackGroupName = '♻️ 故障转移';

  const selectMembers = [];
  if (realNames.length > 1) selectMembers.push(autoGroupName, fallbackGroupName);
  else if (realNames.length === 1) selectMembers.push(autoGroupName);
  selectMembers.push(...realNames);
  selectMembers.push(...infoNames);
  selectMembers.push('DIRECT');

  const proxyGroups = [
    {
      name: groupName,
      type: 'select',
      proxies: selectMembers,
    },
  ];

  if (realNames.length > 0) {
    proxyGroups.push({
      name: autoGroupName,
      type: 'url-test',
      url: 'https://www.gstatic.com/generate_204',
      interval: 300,
      tolerance: 50,
      proxies: realNames,
    });
  }
  if (realNames.length > 1) {
    proxyGroups.push({
      name: fallbackGroupName,
      type: 'fallback',
      url: 'https://www.gstatic.com/generate_204',
      interval: 300,
      proxies: realNames,
    });
  }

  const doc = {
    'mixed-port': mixedPort,
    'allow-lan': false,
    mode: 'rule',
    'log-level': 'info',
    ipv6: Boolean(ipv6),
    'unified-delay': true,
    'tcp-concurrent': true,
    'find-process-mode': 'strict',
    dns: {
      enable: true,
      ipv6: Boolean(ipv6),
      'enhanced-mode': 'fake-ip',
      'fake-ip-range': '198.18.0.1/16',
      'default-nameserver': ['223.5.5.5', '1.1.1.1'],
      nameserver: ['https://dns.alidns.com/dns-query', 'https://dns.google/dns-query'],
    },
    proxies: allProxies,
    'proxy-groups': proxyGroups,
    rules: [
      'IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
      'IP-CIDR,10.0.0.0/8,DIRECT,no-resolve',
      'IP-CIDR,172.16.0.0/12,DIRECT,no-resolve',
      'IP-CIDR,192.168.0.0/16,DIRECT,no-resolve',
      'IP-CIDR6,::1/128,DIRECT,no-resolve',
      'IP-CIDR6,fc00::/7,DIRECT,no-resolve',
      `MATCH,${groupName}`,
    ],
  };

  return stringifyYaml(doc);
}

/** Surge / Shadowrocket-compatible proxy line (returns null for unsupported protocols). */
export function buildSurgeProxy(inbound, client, settings, name, { endpoint } = {}) {
  const ep = endpointFor(inbound, settings, endpoint);
  const host = stripBrackets(ep.host);
  const port = ep.port;
  const tls = inbound.tls || {};
  const tr = transportQuery(inbound);
  const safeName = String(name).replace(/[=,\r\n]/g, ' ').trim();

  switch (inbound.protocol) {
    case 'trojan': {
      const parts = [`trojan`, host, port, `password=${client.password}`, `skip-cert-verify=false`, `udp-relay=true`];
      if (tls.serverName) parts.push(`sni=${tls.serverName}`);
      if (tr.type === 'ws') {
        parts.push('ws=true', `ws-path=${tr.path}`);
        if (tr.host) parts.push(`ws-headers=Host:${tr.host}`);
      }
      return `${safeName} = ${parts.join(', ')}`;
    }
    case 'vmess': {
      const parts = [`vmess`, host, port, `username=${client.uuid}`, `vmess-aead=true`, `udp-relay=true`];
      if (tlsSecurity(inbound) === 'tls') {
        parts.push('tls=true', 'skip-cert-verify=false');
        if (tls.serverName) parts.push(`sni=${tls.serverName}`);
      }
      if (tr.type === 'ws') {
        parts.push('ws=true', `ws-path=${tr.path}`);
        if (tr.host) parts.push(`ws-headers=Host:${tr.host}`);
      }
      return `${safeName} = ${parts.join(', ')}`;
    }
    case 'shadowsocks': {
      const combined = clientCoreSecret(client, inbound);
      return `${safeName} = ss, ${host}, ${port}, encrypt-method=${inbound.options.method}, password=${combined}, udp-relay=true`;
    }
    case 'hysteria2': {
      const parts = ['hysteria2', host, port, `password=${client.password}`, `skip-cert-verify=${tls.insecure ? 'true' : 'false'}`];
      if (tls.serverName) parts.push(`sni=${tls.serverName}`);
      if (inbound.options.downMbps) parts.push(`download-bandwidth=${inbound.options.downMbps}`);
      return `${safeName} = ${parts.join(', ')}`;
    }
    case 'tuic': {
      const parts = ['tuic-v5', host, port, `uuid=${client.uuid}`, `password=${client.password}`, `skip-cert-verify=${tls.insecure ? 'true' : 'false'}`];
      if (tls.serverName) parts.push(`sni=${tls.serverName}`);
      return `${safeName} = ${parts.join(', ')}`;
    }
    case 'anytls': {
      const parts = ['anytls', host, port, `password=${client.password}`, 'skip-cert-verify=false'];
      if (tls.serverName) parts.push(`sni=${tls.serverName}`);
      return `${safeName} = ${parts.join(', ')}`;
    }
    default:
      return null;
  }
}

export function buildSurgeConfig(proxyLines, { groupName = 'Orbit', ipv6 = true, infoNames = [] } = {}) {
  const realNames = proxyLines.map((line) => line.split('=')[0].trim()).filter(Boolean);
  const infoLines = infoNames.map((n) => `${n.replace(/[=,\r\n]/g, ' ').trim()} = socks5, info.orbit.invalid, 443`);
  const allInfoNames = infoLines.map((line) => line.split('=')[0].trim());
  const selectMembers = [...(realNames.length ? ['⚡ 自动选择'] : []), ...realNames, ...allInfoNames, 'DIRECT'];

  const out = [
    '[General]',
    `ipv6 = ${ipv6 ? 'true' : 'false'}`,
    'dns-server = 223.5.5.5, 1.1.1.1',
    '',
    '[Proxy]',
    ...proxyLines,
    ...infoLines,
    '',
    '[Proxy Group]',
    `${groupName} = select, ${selectMembers.join(', ')}`,
  ];
  if (realNames.length) {
    out.push(`⚡ 自动选择 = url-test, ${realNames.join(', ')}, url=https://www.gstatic.com/generate_204, interval=300, tolerance=50`);
  }
  out.push('', '[Rule]', 'IP-CIDR,127.0.0.0/8,DIRECT,no-resolve', 'IP-CIDR,192.168.0.0/16,DIRECT,no-resolve', `FINAL,${groupName}`);
  return out.join('\n') + '\n';
}

/**
 * Full sing-box 1.12+ client configuration used by /sub/:token/singbox.
 * Includes selector + urltest, IPv6-ready DNS, and sniff/hijack-dns rules.
 */
export function buildSingboxClientConfig(
  outbounds,
  { groupName = 'Orbit', mixedPort = 2080, ipv6 = true, infoOutbounds = [], bypassPrivate = false } = {},
) {
  const realTags = outbounds.map((o) => o.tag);
  const infoTags = infoOutbounds.map((o) => o.tag);

  if (!realTags.length && !infoTags.length) {
    return {
      log: { level: 'info', timestamp: true },
      inbounds: [{ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: mixedPort }],
      outbounds: [{ type: 'direct', tag: 'direct' }],
      route: { rules: [], final: 'direct' },
    };
  }

  const selectorMembers = [];
  if (realTags.length > 1) selectorMembers.push('auto', ...realTags);
  else if (realTags.length === 1) selectorMembers.push(...realTags);
  selectorMembers.push(...infoTags, 'direct');

  const builtOutbounds = [
    {
      type: 'selector',
      tag: groupName,
      outbounds: selectorMembers,
      default: realTags.length > 1 ? 'auto' : (realTags[0] || 'direct'),
    },
  ];
  if (realTags.length > 1) {
    builtOutbounds.push({
      type: 'urltest',
      tag: 'auto',
      outbounds: realTags,
      url: 'https://www.gstatic.com/generate_204',
      interval: '5m',
      tolerance: 50,
    });
  }
  builtOutbounds.push(...outbounds, ...infoOutbounds, { type: 'direct', tag: 'direct' });

  const rules = [
    { action: 'sniff' },
    { protocol: 'dns', action: 'hijack-dns' },
  ];
  if (bypassPrivate) rules.push({ ip_is_private: true, outbound: 'direct' });

  return {
    log: { level: 'info', timestamp: true },
    dns: {
      servers: [
        { tag: 'dns-remote', type: 'https', server: '1.1.1.1', detour: realTags.length ? groupName : 'direct' },
        { tag: 'dns-local', type: 'local' },
      ],
      final: 'dns-remote',
      strategy: ipv6 ? 'prefer_ipv4' : 'ipv4_only',
    },
    inbounds: [
      { type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: mixedPort },
    ],
    outbounds: builtOutbounds,
    route: {
      rules,
      final: realTags.length ? groupName : 'direct',
      default_domain_resolver: 'dns-local',
    },
  };
}
