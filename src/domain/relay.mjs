/**
 * Multi-hop relay & low-latency outbound optimization rules (L1 pure module).
 *
 * Addresses U6 / S9 (multi-hop forwarding latency):
 *  - Builds low-latency relay outbounds with persistent multiplexing (h2mux/smux),
 *    TCP Fast Open, and clean detour chaining so each client TCP/TLS connection
 *    does NOT pay repeated handshake RTTs across every intermediate hop.
 *  - Analyzes outbound detour graphs for cycles, broken references, excessive hop
 *    depth (>2), and missing multiplex / suboptimal transport pairings.
 */

const MUX_SUPPORTED_PROTOCOLS = new Set(['vless', 'vmess', 'trojan', 'shadowsocks']);
const QUIC_PROTOCOLS = new Set(['hysteria2', 'tuic']);

export const DEFAULT_RELAY_MUX = Object.freeze({
  enabled: true,
  protocol: 'h2mux',
  max_connections: 4,
  min_streams: 4,
  padding: false,
});

/**
 * Enhance or construct a sing-box outbound tuned for low-latency relay forwarding.
 * Never mutates the input object.
 */
export function optimizeRelayOutbound(outbound, { enableMux = true, enableTfo = true, muxProtocol = 'h2mux', maxConnections = 4, minStreams = 4, padding = false } = {}) {
  if (!outbound || typeof outbound !== 'object') return outbound;
  const out = JSON.parse(JSON.stringify(outbound));
  const type = String(out.type || '').toLowerCase();

  if (type === 'direct' || type === 'block' || type === 'dns') {
    if (type === 'direct' && enableTfo && out.tcp_fast_open === undefined) {
      out.tcp_fast_open = true;
    }
    return out;
  }

  // TCP Fast Open shaves 1 RTT on TCP-based relay hops (not valid for QUIC).
  if (enableTfo && !QUIC_PROTOCOLS.has(type) && out.tcp_fast_open === undefined) {
    out.tcp_fast_open = true;
  }

  // Persistent multiplexing amortizes TCP+TLS handshakes across concurrent streams.
  // Note: VLESS with xtls-rprx-vision cannot be combined with multiplex in sing-box.
  const usesVision = type === 'vless' && String(out.flow || '').includes('vision');
  if (enableMux && MUX_SUPPORTED_PROTOCOLS.has(type) && !usesVision && out.multiplex === undefined) {
    out.multiplex = {
      enabled: true,
      protocol: muxProtocol,
      max_connections: maxConnections,
      min_streams: minStreams,
      padding: Boolean(padding),
    };
  }

  // Prefer UDP-over-TCP only when needed; avoid accidental fragmentation issues on QUIC.
  if (QUIC_PROTOCOLS.has(type) && out.udp_fragment === undefined) {
    out.udp_fragment = false;
  }

  return out;
}

/**
 * Build a server-side inbound multiplex block so landing nodes accept multiplexed
 * relay streams from edge / jump-host nodes.
 */
export function buildInboundMultiplex({ enabled = true, padding = false, brutal = null } = {}) {
  if (!enabled) return null;
  const mux = { enabled: true, padding: Boolean(padding) };
  if (brutal && brutal.upMbps > 0 && brutal.downMbps > 0) {
    mux.brutal = { enabled: true, up_mbps: Number(brutal.upMbps), down_mbps: Number(brutal.downMbps) };
  }
  return mux;
}

/**
 * Inspect a full list of sing-box outbounds and diagnose multi-hop forwarding
 * latency bottlenecks, broken detours, and routing loops.
 */
export function analyzeRelayTopology(outbounds = []) {
  const byTag = new Map();
  for (const o of outbounds) {
    if (o && typeof o === 'object' && o.tag) byTag.set(o.tag, o);
  }

  const issues = [];
  const chains = [];

  for (const o of outbounds) {
    if (!o || !o.tag) continue;
    if (o.type === 'direct' || o.type === 'block') continue;

    const path = [o.tag];
    const visited = new Set([o.tag]);
    let cur = o;
    let cycle = false;
    let missing = null;

    while (cur?.detour) {
      const nextTag = String(cur.detour);
      if (visited.has(nextTag)) {
        cycle = true;
        path.push(nextTag);
        break;
      }
      const next = byTag.get(nextTag);
      if (!next) {
        missing = nextTag;
        path.push(nextTag);
        break;
      }
      visited.add(nextTag);
      path.push(nextTag);
      cur = next;
    }

    const hops = path.length;
    chains.push({ tag: o.tag, path, hops, cycle, missing });

    if (cycle) {
      issues.push({
        severity: 'error',
        code: 'RELAY_CYCLE',
        tag: o.tag,
        message: `出站「${o.tag}」存在 detour 环路：${path.join(' → ')}`,
      });
    }
    if (missing) {
      issues.push({
        severity: 'error',
        code: 'RELAY_MISSING_DETOUR',
        tag: o.tag,
        message: `出站「${o.tag}」指向不存在的上游 detour「${missing}」`,
      });
    }
    if (!cycle && !missing && hops > 2) {
      issues.push({
        severity: 'warn',
        code: 'RELAY_EXCESSIVE_HOPS',
        tag: o.tag,
        hops,
        message: `出站「${o.tag}」经过 ${hops} 跳转发（${path.join(' → ')}），建议合并至 1-2 跳以降低 RTT 与抖动`,
      });
    }

    const type = String(o.type || '').toLowerCase();
    const usesVision = type === 'vless' && String(o.flow || '').includes('vision');
    if (MUX_SUPPORTED_PROTOCOLS.has(type) && !usesVision && !o.multiplex?.enabled && (hops > 1 || o.detour)) {
      issues.push({
        severity: 'info',
        code: 'RELAY_NO_MUX',
        tag: o.tag,
        message: `中转出站「${o.tag}」未启用 multiplex（建议 h2mux），每次新建连接都会产生额外握手延迟`,
      });
    }
    if (!QUIC_PROTOCOLS.has(type) && o.tcp_fast_open !== true && (hops > 1 || o.detour)) {
      issues.push({
        severity: 'info',
        code: 'RELAY_NO_TFO',
        tag: o.tag,
        message: `中转出站「${o.tag}」未开启 tcp_fast_open，开启可减少首包 1 RTT`,
      });
    }
    if (o.transport?.type === 'ws' && hops > 1) {
      issues.push({
        severity: 'info',
        code: 'RELAY_WS_OVERHEAD',
        tag: o.tag,
        message: `中转出站「${o.tag}」使用 WebSocket 承载中转，非 CDN 场景建议改用原生 TCP+h2mux / Reality / Hysteria2 降低帧开销`,
      });
    }
  }

  const cycles = chains.filter((c) => c.cycle).map((c) => c.path);
  const warnings = issues.filter((i) => i.severity !== 'error');
  return {
    ok: !issues.some((i) => i.severity === 'error'),
    chains,
    issues,
    cycles,
    warnings,
  };
}
