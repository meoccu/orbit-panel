import { isIP } from 'node:net';

/**
 * Endpoint parsing and dual-stack (IPv4 / IPv6 / domain) resolution (L1 pure).
 *
 * Supports:
 *   - Bare IPv4 / IPv6 / hostname
 *   - Bracketed IPv6 with optional port: [2001:db8::1]:8443
 *   - Host with port: node.example.com:8443, 1.2.3.4:8443
 *   - Optional label suffix via `|` or `#`: 2001:db8::1|IPv6, 1.2.3.4:443|电信
 *   - Structured endpoint objects: { host, port?, label?, enabled? }
 */

export function stripBrackets(host) {
  const s = String(host || '').trim();
  if (s.startsWith('[') && s.endsWith(']')) return s.slice(1, -1);
  return s;
}

export function ipFamily(host) {
  const clean = stripBrackets(host);
  const v = isIP(clean);
  if (v === 4) return 'ipv4';
  if (v === 6) return 'ipv6';
  return 'domain';
}

export function formatHostForUri(host) {
  const clean = stripBrackets(host);
  if (!clean) return '';
  return clean.includes(':') ? `[${clean}]` : clean;
}

/** Parse one host specification (string or object) into a normalized endpoint. */
export function parseEndpointSpec(spec, defaultPort = null) {
  if (!spec) return null;
  if (typeof spec === 'object') {
    if (spec.enabled === false) return null;
    const parsed = parseEndpointSpec(spec.host, spec.port ?? defaultPort);
    if (!parsed) return null;
    return {
      host: parsed.host,
      port: spec.port ? Number(spec.port) : parsed.port,
      label: String(spec.label ?? parsed.label ?? '').trim(),
      family: parsed.family,
    };
  }

  let raw = String(spec).trim();
  if (!raw) return null;

  let label = '';
  const sepIdx = raw.search(/[|#]/);
  if (sepIdx >= 0) {
    label = raw.slice(sepIdx + 1).trim();
    raw = raw.slice(0, sepIdx).trim();
  }
  if (!raw) return null;

  let host = raw;
  let port = defaultPort;

  if (raw.startsWith('[')) {
    const close = raw.indexOf(']');
    if (close > 0) {
      host = raw.slice(1, close).trim();
      const rest = raw.slice(close + 1).trim();
      if (rest.startsWith(':')) {
        const p = Number(rest.slice(1));
        if (Number.isInteger(p) && p >= 1 && p <= 65535) port = p;
      }
    }
  } else if (isIP(raw) === 6) {
    // Bare IPv6 address (contains multiple colons)
    host = raw;
  } else {
    const colonCount = (raw.match(/:/g) || []).length;
    if (colonCount === 1) {
      const [h, pStr] = raw.split(':');
      const p = Number(pStr);
      if (h && Number.isInteger(p) && p >= 1 && p <= 65535) {
        host = h.trim();
        port = p;
      }
    }
  }

  host = stripBrackets(host);
  if (!host) return null;
  return {
    host,
    port,
    label,
    family: ipFamily(host),
  };
}

/** Split a comma/semicolon/newline separated host string into specs. */
export function splitHostList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  return String(value)
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Determine which IP families an inbound's listen address can actually serve. */
export function listenCapabilities(listen) {
  const s = stripBrackets(listen || '::');
  if (s === '::' || s === '') return { ipv4: true, ipv6: true };
  if (s === '0.0.0.0') return { ipv4: true, ipv6: false };
  const v = isIP(s);
  if (v === 4) return { ipv4: true, ipv6: false };
  if (v === 6) return { ipv4: false, ipv6: true };
  return { ipv4: true, ipv6: true };
}

/**
 * Resolve all client-facing direct-connect endpoints for an inbound.
 *
 * Priority (guarantees VPN traffic connects DIRECTLY to VPS nodes and NEVER
 * through a separate control-plane hostname):
 *  1. inbound.externalHost (explicit per-inbound override; may list multiple hosts)
 *  2. nodePublicHost (the assigned server node's public IPv4/IPv6/domain list)
 *  3. settings.sub.hosts (structured multi-endpoint list, e.g. IPv4 + IPv6)
 *  4. settings.sub.host (single or comma-separated legacy subscription host)
 *  5. fallbackHost (local dev fallback only)
 */
export function resolveEndpoints(inbound, settings, { fallbackHost = '', nodePublicHost = '', includeIpv6 } = {}) {
  const sub = settings?.sub || {};
  const allowIpv6 = includeIpv6 !== undefined ? Boolean(includeIpv6) : sub.ipv6 !== false;
  const defaultPort = inbound?.externalPort || inbound?.port || 443;
  const caps = listenCapabilities(inbound?.listen);

  let rawSpecs = [];
  let explicit = false;
  if (inbound?.externalHost) {
    rawSpecs = splitHostList(inbound.externalHost);
    explicit = true;
  } else if (nodePublicHost) {
    rawSpecs = splitHostList(nodePublicHost);
  } else if (Array.isArray(sub.hosts) && sub.hosts.length) {
    rawSpecs = sub.hosts;
  } else if (sub.host) {
    rawSpecs = splitHostList(sub.host);
  } else if (fallbackHost) {
    rawSpecs = splitHostList(fallbackHost);
  }

  const out = [];
  const seen = new Set();
  for (const spec of rawSpecs) {
    const ep = parseEndpointSpec(spec, defaultPort);
    if (!ep) continue;
    if (ep.family === 'ipv6' && !allowIpv6) continue;
    // If not explicitly overridden per-inbound, skip IP families the socket cannot accept.
    if (!explicit) {
      if (ep.family === 'ipv6' && !caps.ipv6) continue;
      if (ep.family === 'ipv4' && !caps.ipv4) continue;
    }
    const key = `${ep.host.toLowerCase()}|${ep.port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(ep);
  }

  // Fallback: if filtering dropped everything (e.g. IPv4-only inbound with only IPv6 in sub.hosts),
  // fall back to sub.host or fallbackHost so we never silently produce 0 nodes when a host exists.
  if (!out.length && !explicit) {
    const fb = parseEndpointSpec(sub.host || fallbackHost, defaultPort);
    if (fb && (fb.family !== 'ipv6' || allowIpv6)) out.push(fb);
  }

  return out;
}

/** Classify a local interface IPv6 address (skip link-local/loopback). */
export function isUsableIpv6(address) {
  const s = stripBrackets(address).toLowerCase();
  if (isIP(s) !== 6) return false;
  if (s === '::' || s === '::1') return false;
  if (s.startsWith('fe80:') || s.startsWith('fe8') || s.startsWith('fe9') || s.startsWith('fea') || s.startsWith('feb')) return false;
  if (s.startsWith('ff')) return false; // multicast
  return true;
}

export function ipv6Scope(address) {
  const s = stripBrackets(address).toLowerCase();
  if (s.startsWith('fc') || s.startsWith('fd')) return 'private';
  return 'global';
}
