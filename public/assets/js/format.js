import { store } from './store.js';

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
const TONES = { vless: 'violet', vmess: 'blue', trojan: 'rose', shadowsocks: 'amber', hysteria2: 'cyan', tuic: 'emerald', anytls: 'indigo' };
const LABELS = { vless: 'VLESS', vmess: 'VMess', trojan: 'Trojan', shadowsocks: 'SS', hysteria2: 'Hysteria2', tuic: 'TUIC', anytls: 'AnyTLS' };
const SHORT = { vless: 'VL', vmess: 'VM', trojan: 'TJ', shadowsocks: 'SS', hysteria2: 'HY', tuic: 'TU', anytls: 'AT' };

export function bytes(n, digits = 2) {
  n = Number(n) || 0;
  if (n < 1024) return `${Math.round(n)} B`;
  let i = 0;
  let v = n;
  while (v >= 1024 && i < UNITS.length - 1) { v /= 1024; i++; }
  const d = v >= 100 ? 0 : v >= 10 ? 1 : digits;
  return `${v.toFixed(d)} ${UNITS[i]}`;
}

export function rate(n) { return `${bytes(n, 1)}/s`; }

export function pct(part, total) {
  if (!total) return 0;
  return Math.max(0, Math.min(100, (part / total) * 100));
}

function pad(n) { return String(n).padStart(2, '0'); }

export function dateTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function dateShort(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dateInput(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function relTime(ts) {
  if (!ts) return '—';
  const diff = Date.now() - ts;
  if (diff < 0) return '刚刚';
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return `${sec} 秒前`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} 天前`;
  return dateShort(ts);
}

export function duration(ms) {
  if (!ms || ms < 0) return '—';
  const sec = Math.floor(ms / 1000);
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d} 天 ${h} 小时`;
  if (h > 0) return `${h} 小时 ${m} 分`;
  if (m > 0) return `${m} 分 ${sec % 60} 秒`;
  return `${sec} 秒`;
}

export function expireText(ts) {
  if (!ts) return '永不过期';
  const diff = ts - Date.now();
  if (diff <= 0) return '已过期';
  const days = Math.floor(diff / 86400000);
  if (days >= 1) return `${days} 天后到期`;
  return `${Math.max(1, Math.floor(diff / 3600000))} 小时后到期`;
}

export function expireTone(ts) {
  if (!ts) return '';
  const diff = ts - Date.now();
  if (diff <= 0) return 'danger';
  if (diff < 3 * 86400000) return 'warn';
  return '';
}

export function remainingQuota(client) {
  if (!client.quotaBytes) return null;
  return Math.max(0, client.quotaBytes - (client.usedUp + client.usedDown));
}

export function toneOf(protocol) {
  return store.meta?.protocols?.[protocol]?.tone || TONES[protocol] || 'violet';
}

export function labelOf(protocol) {
  return store.meta?.protocols?.[protocol]?.label || LABELS[protocol] || protocol;
}

export function shortLabel(protocol) {
  return SHORT[protocol] || labelOf(protocol).slice(0, 2).toUpperCase();
}

export function protocolChip(protocol, extra = '') {
  return `<span class="protocol-chip tone-${toneOf(protocol)}"><span class="pdot"></span>${labelOf(protocol)}${extra}</span>`;
}

export function shortUuid(value, len = 8) {
  if (!value) return '—';
  const s = String(value);
  return s.length > len + 6 ? `${s.slice(0, len)}…${s.slice(-4)}` : s;
}

export function timeShort(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function dayLabel(day) {
  const parts = String(day).split('-');
  return parts.length === 3 ? `${parts[1]}-${parts[2]}` : day;
}

export async function copyText(text, label = '已复制') {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
  }
  const { toast } = await import('./components.js');
  toast('ok', label);
}
