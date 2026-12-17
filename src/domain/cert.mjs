import crypto from 'node:crypto';
import { badRequest } from '../validate.mjs';

/**
 * TLS Certificate parsing, cryptographic key-pair verification, SAN matching,
 * and expiry status classification (L1/L3).
 *
 * Runs natively on Node.js 22+ with zero external dependencies.
 */

export const CERT_WARN_DAYS = 30;

export function parseSanList(sanString) {
  if (!sanString) return [];
  const out = [];
  for (const part of String(sanString).split(',')) {
    const trimmed = part.trim();
    const m = trimmed.match(/^(?:DNS|IP Address):(.+)$/i);
    if (m) out.push(m[1].trim());
  }
  return [...new Set(out)];
}

export function extractCn(subject) {
  const m = String(subject || '').match(/(?:^|\n|,\s*)CN=([^\n,]+)/);
  return m ? m[1].trim() : '';
}

export function hostnameMatchesPattern(hostname, pattern) {
  const h = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  const p = String(pattern || '').trim().toLowerCase().replace(/\.$/, '');
  if (!h || !p) return false;
  if (h === p) return true;
  if (p.startsWith('*.')) {
    const suffix = p.slice(2);
    const dot = h.indexOf('.');
    return dot > 0 && h.slice(dot + 1) === suffix;
  }
  return false;
}

export function classifyCertExpiry(notAfterMs, at = Date.now()) {
  if (!Number.isFinite(notAfterMs) || notAfterMs <= 0) {
    return { status: 'unknown', daysRemaining: null };
  }
  const daysRemaining = Math.ceil((notAfterMs - at) / 86400_000);
  if (notAfterMs <= at) return { status: 'expired', daysRemaining };
  if (daysRemaining <= CERT_WARN_DAYS) return { status: 'expiring', daysRemaining };
  return { status: 'valid', daysRemaining };
}

/**
 * Inspect PEM certificate (and optionally verify private key match & SNI coverage).
 */
export function inspectCertificatePem(certPem, keyPem = null, { expectedDomain = '', at = Date.now() } = {}) {
  const certStr = String(certPem || '').trim();
  if (!certStr.includes('BEGIN CERTIFICATE') || !certStr.includes('END CERTIFICATE')) {
    throw badRequest('证书内容不是有效的 PEM 格式');
  }

  let x509;
  try {
    x509 = new crypto.X509Certificate(certStr);
  } catch (err) {
    throw badRequest(`证书解析失败：${err.message}`);
  }

  if (keyPem !== null && keyPem !== undefined && keyPem !== '') {
    const keyStr = String(keyPem).trim();
    if (!keyStr.includes('PRIVATE KEY')) {
      throw badRequest('私钥内容不是有效的 PEM 格式');
    }
    let privKey;
    try {
      privKey = crypto.createPrivateKey(keyStr);
    } catch (err) {
      throw badRequest(`私钥解析失败：${err.message}`);
    }
    let matched = false;
    try {
      const pubFromPriv = crypto.createPublicKey(privKey).export({ type: 'spki', format: 'der' });
      const pubFromCert = x509.publicKey.export({ type: 'spki', format: 'der' });
      matched = Buffer.compare(pubFromPriv, pubFromCert) === 0;
    } catch {
      matched = typeof x509.checkPrivateKey === 'function' ? x509.checkPrivateKey(privKey) : true;
    }
    if (!matched) {
      throw badRequest('证书与私钥不匹配，请确认上传的是同一对证书和私钥');
    }
  }

  const cn = extractCn(x509.subject);
  const san = parseSanList(x509.subjectAltName);
  if (cn && !san.includes(cn)) san.unshift(cn);

  const notBefore = Date.parse(x509.validFrom) || null;
  const notAfter = Date.parse(x509.validTo) || null;
  const expiry = classifyCertExpiry(notAfter, at);
  const domainMatches = expectedDomain
    ? san.some((pattern) => hostnameMatchesPattern(expectedDomain, pattern))
    : true;

  return {
    domain: expectedDomain || cn || san[0] || '',
    cn,
    san,
    issuer: String(x509.issuer || '').replace(/\n/g, ', ').slice(0, 180),
    notBefore,
    notAfter,
    daysRemaining: expiry.daysRemaining,
    status: expiry.status,
    domainMatches,
    fingerprint: x509.fingerprint256 || '',
  };
}
