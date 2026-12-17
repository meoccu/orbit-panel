import {
  buildClashConfig,
  buildClashProxy,
  buildInfoClashProxy,
  buildInfoLink,
  buildInfoSingboxOutbound,
  buildLink,
  buildOutbound,
  buildSingboxClientConfig,
  buildSurgeConfig,
  buildSurgeProxy,
} from './links.mjs';
import { accountOf, aggregateUserinfo, clientIsActive, userinfoHeader } from '../domain/account.mjs';
import { resolveEndpoints } from '../domain/endpoints.mjs';
import { buildInfoNodes, renderNodeName, uniqueName } from '../domain/naming.mjs';

const FORMAT_ALIASES = {
  base64: 'base64',
  b64: 'base64',
  v2ray: 'base64',
  v2rayn: 'base64',
  shadowrocket: 'base64',
  plain: 'plain',
  raw: 'plain',
  uri: 'plain',
  clash: 'clash',
  mihomo: 'clash',
  meta: 'clash',
  stash: 'clash',
  singbox: 'singbox',
  'sing-box': 'singbox',
  sfa: 'singbox',
  sfi: 'singbox',
  sfm: 'singbox',
  surge: 'surge',
  json: 'json',
};

/**
 * Determine subscription output format from explicit path/query or client User-Agent.
 */
export function detectFormat({ pathFormat = '', queryFormat = '', userAgent = '', autoDetectUa = true } = {}) {
  const explicit = String(queryFormat || pathFormat || '').trim().toLowerCase();
  if (explicit) return FORMAT_ALIASES[explicit] || null;
  if (!autoDetectUa) return 'base64';

  const ua = String(userAgent || '').toLowerCase();
  if (!ua) return 'base64';
  if (/clash|mihomo|stash|flclash|verge/.test(ua)) return 'clash';
  if (/sing-box|singbox|hiddify|\bsfa\b|\bsfi\b|\bsfm\b|nekobox/.test(ua)) return 'singbox';
  if (/surge/.test(ua)) return 'surge';
  return 'base64';
}

/**
 * Build subscription entries across all clients & resolved endpoints (IPv4 + IPv6).
 *
 * Returns an array of proxy entries (preserving backward-compatible array return
 * for callers that expect `entries`), and attaches `.infoEntries` for display-only
 * traffic/expiry/status nodes.
 */
export function buildBundle(
  clients,
  inboundMap,
  settings,
  { fallbackHost = '', nodeMap = null, includeIpv6, includeInfoNodes, at = Date.now(), filterActive = false } = {},
) {
  const entries = [];
  const used = new Set();
  const template = settings?.sub?.nameTemplate || '';
  const allowIpv6 = includeIpv6 !== undefined ? Boolean(includeIpv6) : settings?.sub?.ipv6 !== false;

  let missingHostNodes = 0;
  for (const client of clients || []) {
    if (filterActive && !clientIsActive(client, at)) continue;
    const inbound = inboundMap.get(client.inboundId);
    if (!inbound || inbound.enabled === false) continue;

    const node = nodeMap ? nodeMap.get(inbound.nodeId || 1) : null;
    if (node && (node.status === 'maintenance' || node.status === 'draining')) continue;
    const nodePublicHost = node?.publicHost || '';

    const endpoints = resolveEndpoints(inbound, settings, { fallbackHost, nodePublicHost, includeIpv6: allowIpv6 });
    if (!endpoints.length) {
      missingHostNodes++;
      continue;
    }

    const multiEndpoint = endpoints.length > 1;
    for (const endpoint of endpoints) {
      const base = renderNodeName({ inbound, client, endpoint, multiEndpoint, template });
      const name = uniqueName(base, used);
      entries.push({
        client,
        inbound,
        node,
        endpoint,
        name,
        link: buildLink(inbound, client, settings, { name, endpoint }),
        clash: buildClashProxy(inbound, client, settings, name, { endpoint }),
        outbound: buildOutbound(inbound, client, settings, name, { endpoint }),
        surge: buildSurgeProxy(inbound, client, settings, name, { endpoint }),
      });
    }
  }

  const accounts = collectAccounts(clients);
  const wantInfo = includeInfoNodes !== undefined ? Boolean(includeInfoNodes) : settings?.sub?.infoNodes !== false;
  const infoSpecs = buildInfoNodes(accounts, { at, enabled: wantInfo });
  if (!entries.length && missingHostNodes > 0) {
    infoSpecs.unshift({
      kind: 'warning',
      name: '⚠️ 节点未配置公网IP/未上线：请在面板「节点集群」配置公网地址或切换至在线节点',
    });
  }
  const infoEntries = infoSpecs.map((spec) => {
    const name = uniqueName(spec.name, used);
    return {
      info: true,
      kind: spec.kind,
      name,
      link: buildInfoLink(name),
      clash: buildInfoClashProxy(name),
      outbound: buildInfoSingboxOutbound(name),
    };
  });

  entries.infoEntries = infoEntries;
  entries.missingHostNodes = missingHostNodes;
  return entries;
}

export function linksText(entries, { includeInfo = true } = {}) {
  const info = includeInfo ? (entries.infoEntries || []) : [];
  return [...entries, ...info].map((e) => e.link).filter(Boolean).join('\n');
}

export function base64Subscription(entries, opts = {}) {
  return Buffer.from(linksText(entries, opts), 'utf8').toString('base64');
}

export function clashYaml(entries, { groupName = 'Orbit', ipv6 = true, includeInfo = true } = {}) {
  const infoProxies = includeInfo ? (entries.infoEntries || []).map((e) => e.clash) : [];
  return buildClashConfig(entries.map((e) => e.clash), { groupName, ipv6, infoProxies });
}

export function singboxJson(entries, { groupName = 'Orbit', ipv6 = true, includeInfo = true, bypassPrivate = true } = {}) {
  const infoOutbounds = includeInfo ? (entries.infoEntries || []).map((e) => e.outbound) : [];
  return buildSingboxClientConfig(entries.map((e) => e.outbound), { groupName, ipv6, infoOutbounds, bypassPrivate });
}

export function surgeConf(entries, { groupName = 'Orbit', ipv6 = true, includeInfo = true } = {}) {
  const proxyLines = entries.map((e) => e.surge).filter(Boolean);
  const infoNames = includeInfo ? (entries.infoEntries || []).map((e) => e.name) : [];
  return buildSurgeConfig(proxyLines, { groupName, ipv6, infoNames });
}

function collectAccounts(clients) {
  const byToken = new Map();
  for (const c of clients || []) {
    if (!c) continue;
    if (c.account) {
      byToken.set(c.account.token, c.account);
    } else {
      const a = accountOf(c);
      const prev = byToken.get(a.token);
      if (prev) {
        prev.usedUp += a.usedUp;
        prev.usedDown += a.usedDown;
        if (a.quotaBytes <= 0) prev.quotaBytes = 0;
        else if (prev.quotaBytes > 0) prev.quotaBytes = Math.max(prev.quotaBytes, a.quotaBytes);
        if (a.expiresAt) prev.expiresAt = prev.expiresAt ? Math.min(prev.expiresAt, a.expiresAt) : a.expiresAt;
      } else {
        byToken.set(a.token, { ...a });
      }
    }
  }
  return [...byToken.values()];
}

/** Aggregate quota / expiry for the subscription-userinfo header. */
export function aggregateQuota(clients) {
  return aggregateUserinfo(collectAccounts(clients));
}

export function subscriptionHeaders(clients, settings) {
  const q = aggregateQuota(clients);
  const title = Buffer.from(settings.panel.title || 'Orbit Panel').toString('base64');
  return {
    'subscription-userinfo': userinfoHeader(q),
    'profile-title': `base64:${title}`,
    'profile-update-interval': String(settings.sub.intervalHours || 12),
    'profile-web-page-url': settings.panel.publicUrl || '',
    'cache-control': 'no-store',
  };
}
