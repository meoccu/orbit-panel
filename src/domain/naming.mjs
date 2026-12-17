import { formatBytes } from '../util.mjs';
import {
  ACCOUNT_STATUS,
  accountStatus,
  accountUsed,
  aggregateUserinfo,
  remainingBytes,
} from './account.mjs';

/**
 * Node naming template & client-friendly status info nodes (L1 pure module).
 *
 * Solves two core issues:
 *  - U2: Clients previously saw only bare `inbound.remark`, lacking protocol,
 *    TLS/Reality, transport, IPv4/IPv6 or remaining quota/expiry visibility.
 *  - A3: Expired / over-quota / disabled accounts previously got 404, leaving
 *    subscription clients with a vague "update failed" error instead of an
 *    actionable status message.
 */

const PROTO_LABELS = {
  vless: 'VLESS',
  vmess: 'VMess',
  trojan: 'Trojan',
  shadowsocks: 'SS2022',
  hysteria2: 'Hy2',
  tuic: 'TUIC',
  anytls: 'AnyTLS',
};

const TLS_LABELS = {
  reality: 'Reality',
  tls: 'TLS',
  acme: 'TLS',
  none: '',
};

const TRANSPORT_LABELS = {
  tcp: '',
  quic: '',
  ws: 'WS',
  grpc: 'gRPC',
  httpupgrade: 'HTTPUpgrade',
};

export const DEFAULT_NAME_TEMPLATE = '{remark} · {proto} · {tls}';

export function protocolLabel(protocol) {
  return PROTO_LABELS[protocol] || String(protocol || '').toUpperCase();
}

export function tlsLabel(inbound) {
  return TLS_LABELS[inbound?.tls?.mode || 'none'] || '';
}

export function transportLabel(inbound) {
  return TRANSPORT_LABELS[inbound?.transport?.type || 'tcp'] || '';
}

/**
 * Render a rich, readable node name from a template and automatically attach
 * endpoint tags (custom label or IPv4/IPv6) when an inbound expands to
 * multiple endpoints or uses IPv6.
 */
export function renderNodeName({
  inbound,
  client = null,
  endpoint = null,
  multiEndpoint = false,
  template = '',
} = {}) {
  const remark = inbound?.remark || `${protocolLabel(inbound?.protocol)}-${inbound?.port || ''}`;
  const proto = protocolLabel(inbound?.protocol);
  const tls = tlsLabel(inbound);
  const transport = transportLabel(inbound);
  const familyTag = endpoint?.family === 'ipv6' ? 'IPv6' : endpoint?.family === 'ipv4' ? 'IPv4' : '';
  const epLabel = endpoint?.label || (multiEndpoint ? familyTag : (endpoint?.family === 'ipv6' ? 'IPv6' : ''));
  const port = String(endpoint?.port || inbound?.externalPort || inbound?.port || '');
  const host = endpoint?.host || '';

  const remarkLower = remark.toLowerCase();
  const protoOut = proto && remarkLower.includes(proto.toLowerCase()) ? '' : proto;
  const tlsOut = tls && remarkLower.includes(tls.toLowerCase()) ? '' : tls;
  const transportOut = transport && remarkLower.includes(transport.toLowerCase()) ? '' : transport;

  const tpl = String(template || '').trim() || DEFAULT_NAME_TEMPLATE;
  const vars = {
    remark,
    proto: protoOut,
    protocol: protoOut,
    tls: tlsOut,
    security: tlsOut || (tls ? '' : 'None'),
    transport: transportOut,
    port,
    host,
    family: familyTag,
    label: epLabel,
    client: client?.name || '',
  };

  let rendered = tpl.replace(/\{([a-zA-Z0-9_]+)\}/g, (_, key) => vars[key] ?? '');

  // Clean up dangling separators left by empty tokens (e.g. SS2022 with no TLS)
  rendered = rendered
    .replace(/\s*[·|]\s*(?=[·|]|$)/g, '')
    .replace(/^[·|\s-]+|[·|\s-]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!rendered) rendered = remark;

  // If the template didn't explicitly place {label}/{family}/{host}, append the
  // endpoint tag whenever there are multiple endpoints or a custom label/IPv6.
  const hasEndpointVar = /\{(label|family|host)\}/.test(tpl);
  if (!hasEndpointVar && epLabel && !rendered.includes(epLabel)) {
    rendered = `${rendered} · ${epLabel}`;
  }

  return rendered;
}

export function uniqueName(base, usedSet) {
  let name = base;
  let i = 2;
  while (usedSet.has(name)) {
    name = `${base} #${i++}`;
  }
  usedSet.add(name);
  return name;
}

function formatDate(ts) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * Build display-only info node names for subscription clients (shown at the top
 * of node lists in v2rayN / Shadowrocket / Clash / sing-box).
 *
 * Returns an array of `{ name, kind }` items.
 */
export function buildInfoNodes(accounts, { at = Date.now(), enabled = true, inactiveOnly = false } = {}) {
  const list = [...new Map((accounts || []).filter(Boolean).map((a) => [a.token, a])).values()];
  if (!list.length) return [];

  const statuses = list.map((a) => accountStatus(a, at));
  const anyActive = statuses.includes(ACCOUNT_STATUS.ACTIVE);

  if (!enabled && anyActive) return [];

  const nodes = [];

  if (!anyActive) {
    if (statuses.every((s) => s === ACCOUNT_STATUS.EXPIRED)) {
      nodes.push({ name: '⚠️ 订阅已过期 · 请联系管理员续费', kind: 'status' });
    } else if (statuses.every((s) => s === ACCOUNT_STATUS.QUOTA)) {
      nodes.push({ name: '⚠️ 流量已用尽 · 请联系管理员重置或扩容', kind: 'status' });
    } else {
      nodes.push({ name: '⛔ 账户已停用 · 暂无可用节点', kind: 'status' });
    }
  } else if (inactiveOnly) {
    return [];
  }

  const info = aggregateUserinfo(list);
  const used = info.upload + info.download;
  if (info.total > 0) {
    const left = Math.max(0, info.total - used);
    nodes.push({ name: `📊 剩余流量：${formatBytes(left)} / ${formatBytes(info.total)}`, kind: 'traffic' });
  } else {
    nodes.push({ name: `📊 已用流量：${formatBytes(used)} · 不限流量`, kind: 'traffic' });
  }

  if (info.expire > 0) {
    const expMs = info.expire * 1000;
    const days = Math.ceil((expMs - at) / 86400000);
    const suffix = days <= 0 ? '已过期' : `剩 ${days} 天`;
    nodes.push({ name: `📅 到期时间：${formatDate(expMs)}（${suffix}）`, kind: 'expiry' });
  } else {
    nodes.push({ name: '📅 到期时间：永久有效', kind: 'expiry' });
  }

  return nodes;
}
