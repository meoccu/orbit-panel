import { escapeHtml, formatBytes } from '../util.mjs';
import {
  ACCOUNT_STATUS,
  accountStatus,
  aggregateUserinfo,
} from '../domain/account.mjs';

/**
 * Browser-accessible Subscription Detail Page (L3 pure HTML renderer).
 *
 * Served when a user opens `/sub/:token` directly in a web browser (or passes
 * `?format=html` / `?view=page`). Completely self-contained (zero external CDN
 * dependencies) so it loads fast and reliably on every network.
 */

export function wantsHtmlPage({ accept = '', userAgent = '', pathFormat = '', queryFormat = '', view = '' } = {}) {
  const qf = String(queryFormat || pathFormat || '').trim().toLowerCase();
  if (qf === 'html' || String(view || '').toLowerCase() === 'page' || String(view || '').toLowerCase() === 'html') {
    return true;
  }
  if (qf) return false;
  const ua = String(userAgent || '').toLowerCase();
  // Never serve HTML to proxy clients or HTTP libraries even if they send Accept: text/html or */*.
  if (/clash|mihomo|stash|flclash|verge|sing-box|singbox|hiddify|karing|\bsfa\b|\bsfi\b|\bsfm\b|nekobox|nekoray|shadowrocket|shadowsocks|v2ray|surge|quantumult|loon|surfboard|sagernet|matsuri|exclave|subconverter|okhttp|dart\/|go-http-client|cfnetwork|alamofire|curl|wget|python|node|undici/.test(ua)) {
    return false;
  }
  // Only serve the HTML Subscription Detail Page to genuine interactive web browsers.
  const looksLikeBrowser = /mozilla\/5\.0/.test(ua) && /(applewebkit|gecko|chrome|safari|firefox|edg\/|opr\/)/.test(ua);
  return looksLikeBrowser && String(accept || '').toLowerCase().includes('text/html');
}

function toBase64Utf8(text) {
  if (typeof Buffer !== 'undefined') return Buffer.from(String(text), 'utf8').toString('base64');
  const bytes = new TextEncoder().encode(String(text));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function formatDate(ts) {
  if (!ts) return '永久有效';
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function statusMeta(accounts, at) {
  const list = [...new Map((accounts || []).filter(Boolean).map((a) => [a.token, a])).values()];
  if (!list.length) return { label: '不可用', tone: 'danger', desc: '暂无绑定账户信息' };
  const statuses = list.map((a) => accountStatus(a, at));
  if (statuses.includes(ACCOUNT_STATUS.ACTIVE)) {
    const info = aggregateUserinfo(list);
    if (info.expire > 0 && info.expire * 1000 - at <= 7 * 86400_000) {
      return { label: '即将到期', tone: 'warn', desc: '服务正常，请及时联系管理员续期' };
    }
    return { label: '正常运行', tone: 'ok', desc: '节点直连 · 流量不经过控制面中转' };
  }
  if (statuses.every((s) => s === ACCOUNT_STATUS.EXPIRED)) {
    return { label: '已过期', tone: 'danger', desc: '订阅已超过有效期，请联系管理员续费' };
  }
  if (statuses.every((s) => s === ACCOUNT_STATUS.QUOTA)) {
    return { label: '流量已用尽', tone: 'warn', desc: '当前周期流量已达上限，请等待重置或联系扩容' };
  }
  return { label: '已停用', tone: 'danger', desc: '该订阅账户当前处于停用状态' };
}

export function renderSubscriptionPage({
  panelTitle = 'Orbit Panel',
  token,
  baseUrl = '',
  accounts = [],
  entries = [],
  at = Date.now(),
} = {}) {
  const base = String(baseUrl || '').replace(/\/$/, '');
  const info = aggregateUserinfo(accounts);
  const used = info.upload + info.download;
  const total = info.total;
  const remaining = total > 0 ? Math.max(0, total - used) : null;
  const pct = total > 0 ? Math.min(100, Math.round((used / total) * 1000) / 10) : 0;
  const expMs = info.expire > 0 ? info.expire * 1000 : null;
  const daysLeft = expMs ? Math.ceil((expMs - at) / 86400_000) : null;
  const st = statusMeta(accounts, at);

  const primaryName = accounts[0]?.name || '我的订阅';
  const urls = {
    auto: `${base}/sub/${token}`,
    clash: `${base}/sub/${token}/clash`,
    singbox: `${base}/sub/${token}/singbox`,
    base64: `${base}/sub/${token}/base64`,
    surge: `${base}/sub/${token}/surge`,
    json: `${base}/sub/${token}/json`,
  };

  const titleEnc = encodeURIComponent(`${panelTitle} - ${primaryName}`);
  const importLinks = [
    { label: 'Clash / Mihomo / Verge', sub: '一键导入 YAML', href: `clash://install-config?url=${encodeURIComponent(urls.clash)}&name=${titleEnc}` },
    { label: 'sing-box / SFA / SFI', sub: '导入 1.12+ 配置', href: `sing-box://import-remote-profile?url=${encodeURIComponent(urls.singbox)}#${titleEnc}` },
    { label: 'Shadowrocket 小火箭', sub: '一键添加订阅', href: `shadowrocket://add/sub://${toBase64Utf8(urls.base64)}?remark=${titleEnc}` },
    { label: 'Stash', sub: '一键导入配置', href: `stash://install-config?url=${encodeURIComponent(urls.clash)}&name=${titleEnc}` },
    { label: 'Surge', sub: '导入托管配置', href: `surge:///install-config?url=${encodeURIComponent(urls.surge)}` },
  ];

  const v4Count = entries.filter((e) => e.endpoint?.family === 'ipv4').length;
  const v6Count = entries.filter((e) => e.endpoint?.family === 'ipv6').length;
  const domainCount = entries.filter((e) => e.endpoint?.family === 'domain').length;

  const nodeRowsHtml = entries.length
    ? entries.map((e, idx) => {
      const fam = e.endpoint?.family || 'domain';
      const famBadge = fam === 'ipv6'
        ? '<span class="chip chip-v6">IPv6</span>'
        : fam === 'ipv4'
          ? '<span class="chip chip-v4">IPv4</span>'
          : '<span class="chip chip-dom">域名直连</span>';
      const serverName = e.node?.name ? `<span class="chip chip-srv">${escapeHtml(e.node.name)}${e.node.region ? ' · ' + escapeHtml(e.node.region) : ''}</span>` : '';
      const tlsMode = e.inbound?.tls?.mode && e.inbound.tls.mode !== 'none'
        ? `<span class="chip">${escapeHtml(e.inbound.tls.mode.toUpperCase())}</span>`
        : '';
      const hostPort = `${fam === 'ipv6' ? `[${e.endpoint?.host || ''}]` : (e.endpoint?.host || '')}:${e.endpoint?.port || e.inbound?.port || ''}`;
      return `<article class="node-card" data-proto="${escapeHtml(e.inbound?.protocol || '')}" data-family="${escapeHtml(fam)}" data-name="${escapeHtml(e.name.toLowerCase())}">
        <div class="node-main">
          <div class="node-title">${escapeHtml(e.name)}</div>
          <div class="node-meta">
            ${serverName}
            <span class="chip chip-proto">${escapeHtml(String(e.inbound?.protocol || '').toUpperCase())}</span>
            ${tlsMode}
            ${famBadge}
            <span class="mono addr">${escapeHtml(hostPort)}</span>
          </div>
        </div>
        <div class="node-actions">
          <button class="btn-sm" type="button" data-copy="${escapeHtml(e.link)}" title="复制单节点链接">复制链接</button>
        </div>
      </article>`;
    }).join('\n')
    : `<div class="empty-state">
        <div class="empty-title">${escapeHtml(st.label)}</div>
        <div class="empty-sub">${escapeHtml(st.desc)}</div>
      </div>`;

  const subCardsHtml = [
    ['智能自适应（推荐）', '自动识别 Clash / sing-box / Surge / Base64', urls.auto],
    ['Clash / Mihomo', '含 IPv6、DNS 与自动测速分组', urls.clash],
    ['sing-box 1.12+', '含 selector / urltest / sniff', urls.singbox],
    ['Base64 通用', 'v2rayN / v2rayNG / Shadowrocket / NekoBox', urls.base64],
    ['Surge', 'Surge / 兼容客户端托管配置', urls.surge],
    ['JSON 详情', '结构化节点与配额数据', urls.json],
  ].map(([name, desc, u]) => `<div class="sub-item">
    <div class="sub-head">
      <div><strong>${escapeHtml(name)}</strong><span class="sub-desc">${escapeHtml(desc)}</span></div>
      <button class="btn-sm primary" type="button" data-copy="${escapeHtml(u)}">复制</button>
    </div>
    <div class="sub-url mono">${escapeHtml(u)}</div>
  </div>`).join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(primaryName)} · ${escapeHtml(panelTitle)} 订阅详情</title>
  <style>
    :root {
      --bg: #0b0f19;
      --bg-grad: radial-gradient(1200px 600px at 15% -10%, rgba(99,102,241,.24), transparent 60%), radial-gradient(900px 500px at 85% 0%, rgba(6,182,212,.18), transparent 55%);
      --card: rgba(17, 24, 39, 0.78);
      --card-solid: #111827;
      --border: rgba(148, 163, 184, 0.16);
      --text: #f1f5f9;
      --muted: #94a3b8;
      --accent: #6366f1;
      --accent-2: #06b6d4;
      --ok: #10b981;
      --warn: #f59e0b;
      --danger: #f43f5e;
      --radius: 16px;
    }
    @media (prefers-color-scheme: light) {
      :root:not([data-theme="dark"]) {
        --bg: #f4f6fb;
        --bg-grad: radial-gradient(1200px 600px at 15% -10%, rgba(99,102,241,.14), transparent 60%), radial-gradient(900px 500px at 85% 0%, rgba(6,182,212,.12), transparent 55%);
        --card: rgba(255, 255, 255, 0.88);
        --card-solid: #ffffff;
        --border: rgba(15, 23, 42, 0.1);
        --text: #0f172a;
        --muted: #64748b;
      }
    }
    :root[data-theme="light"] {
      --bg: #f4f6fb;
      --bg-grad: radial-gradient(1200px 600px at 15% -10%, rgba(99,102,241,.14), transparent 60%), radial-gradient(900px 500px at 85% 0%, rgba(6,182,212,.12), transparent 55%);
      --card: rgba(255, 255, 255, 0.88);
      --card-solid: #ffffff;
      --border: rgba(15, 23, 42, 0.1);
      --text: #0f172a;
      --muted: #64748b;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0; min-height: 100vh; background: var(--bg); background-image: var(--bg-grad);
      color: var(--text); font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      line-height: 1.5; -webkit-font-smoothing: antialiased;
    }
    .wrap { max-width: 1040px; margin: 0 auto; padding: 28px 18px 64px; }
    .topbar { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 22px; flex-wrap: wrap; }
    .brand { display: flex; align-items: center; gap: 12px; }
    .logo {
      width: 40px; height: 40px; border-radius: 12px;
      background: linear-gradient(135deg, var(--accent), var(--accent-2));
      display: grid; place-items: center; color: #fff; font-weight: 800; font-size: 18px;
      box-shadow: 0 8px 24px rgba(99,102,241,.35);
    }
    .brand h1 { margin: 0; font-size: 20px; font-weight: 700; letter-spacing: -.01em; }
    .brand .sub { font-size: 13px; color: var(--muted); }
    .pill {
      display: inline-flex; align-items: center; gap: 7px; padding: 6px 12px; border-radius: 999px;
      font-size: 12px; font-weight: 600; border: 1px solid var(--border); background: var(--card);
    }
    .dot { width: 8px; height: 8px; border-radius: 50%; }
    .tone-ok .dot { background: var(--ok); box-shadow: 0 0 0 4px rgba(16,185,129,.2); }
    .tone-warn .dot { background: var(--warn); box-shadow: 0 0 0 4px rgba(245,158,11,.2); }
    .tone-danger .dot { background: var(--danger); box-shadow: 0 0 0 4px rgba(244,63,94,.2); }
    .grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; margin-bottom: 18px; }
    @media (max-width: 780px) { .grid { grid-template-columns: 1fr; } }
    .card {
      background: var(--card); backdrop-filter: blur(14px); border: 1px solid var(--border);
      border-radius: var(--radius); padding: 18px 20px; box-shadow: 0 10px 30px rgba(0,0,0,.14);
    }
    .kpi-label { font-size: 12px; color: var(--muted); text-transform: uppercase; letter-spacing: .04em; margin-bottom: 8px; }
    .kpi-val { font-size: 26px; font-weight: 700; font-variant-numeric: tabular-nums; letter-spacing: -.02em; }
    .kpi-sub { font-size: 12px; color: var(--muted); margin-top: 6px; display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .bar { height: 8px; border-radius: 999px; background: rgba(148,163,184,.18); overflow: hidden; margin-top: 12px; }
    .bar > i { display: block; height: 100%; border-radius: 999px; background: linear-gradient(90deg, var(--accent), var(--accent-2)); transition: width .3s ease; }
    .bar.warn > i { background: linear-gradient(90deg, var(--warn), var(--danger)); }
    .section { margin-top: 18px; }
    .sec-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 12px; flex-wrap: wrap; }
    .sec-head h2 { margin: 0; font-size: 16px; font-weight: 700; }
    .import-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(175px, 1fr)); gap: 10px; }
    .import-btn {
      display: flex; flex-direction: column; gap: 2px; padding: 12px 14px; border-radius: 12px;
      border: 1px solid var(--border); background: rgba(99,102,241,.08); color: var(--text);
      text-decoration: none; transition: transform .15s, border-color .15s, background .15s;
    }
    .import-btn:hover { transform: translateY(-2px); border-color: var(--accent); background: rgba(99,102,241,.16); }
    .import-btn strong { font-size: 13px; }
    .import-btn span { font-size: 11px; color: var(--muted); }
    .sub-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
    @media (max-width: 780px) { .sub-grid { grid-template-columns: 1fr; } }
    .sub-item { border: 1px solid var(--border); border-radius: 12px; padding: 12px 14px; background: rgba(148,163,184,.05); }
    .sub-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
    .sub-head strong { font-size: 13px; display: block; }
    .sub-desc { font-size: 11px; color: var(--muted); }
    .sub-url { font-size: 11px; color: var(--muted); word-break: break-all; padding: 6px 8px; border-radius: 8px; background: rgba(0,0,0,.18); }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }
    .btn-sm {
      border: 1px solid var(--border); background: var(--card-solid); color: var(--text);
      padding: 6px 12px; border-radius: 8px; font-size: 12px; font-weight: 600; cursor: pointer;
      transition: background .15s, border-color .15s;
    }
    .btn-sm:hover { border-color: var(--accent); }
    .btn-sm.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    .filters { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
    .filter-input {
      background: var(--card-solid); color: var(--text); border: 1px solid var(--border);
      border-radius: 9px; padding: 7px 11px; font-size: 12px; min-width: 180px; outline: none;
    }
    .filter-input:focus { border-color: var(--accent); }
    .node-list { display: grid; gap: 10px; }
    .node-card {
      display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap;
      padding: 13px 16px; border-radius: 12px; border: 1px solid var(--border);
      background: rgba(148,163,184,.05); transition: border-color .15s;
    }
    .node-card:hover { border-color: rgba(99,102,241,.5); }
    .node-title { font-weight: 600; font-size: 14px; margin-bottom: 6px; }
    .node-meta { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .chip { font-size: 11px; padding: 2px 8px; border-radius: 6px; background: rgba(148,163,184,.14); color: var(--text); font-weight: 500; }
    .chip-proto { background: rgba(99,102,241,.18); color: #a5b4fc; }
    .chip-v6 { background: rgba(6,182,212,.18); color: #67e8f9; }
    .chip-v4 { background: rgba(16,185,129,.16); color: #6ee7b7; }
    .chip-srv { background: rgba(245,158,11,.15); color: #fcd34d; }
    .addr { font-size: 12px; color: var(--muted); }
    .empty-state { text-align: center; padding: 34px 16px; color: var(--muted); }
    .empty-title { font-size: 16px; font-weight: 700; color: var(--text); margin-bottom: 6px; }
    .toast {
      position: fixed; right: 20px; bottom: 20px; padding: 10px 16px; border-radius: 10px;
      background: var(--accent); color: #fff; font-size: 13px; font-weight: 600;
      box-shadow: 0 12px 28px rgba(0,0,0,.35); opacity: 0; transform: translateY(8px);
      pointer-events: none; transition: all .2s ease;
    }
    .toast.show { opacity: 1; transform: translateY(0); }
    .notice {
      margin-top: 16px; padding: 11px 14px; border-radius: 10px; font-size: 12px; color: var(--muted);
      border: 1px dashed var(--border); display: flex; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    }
  </style>
</head>
<body>
  <div class="wrap">
    <header class="topbar">
      <div class="brand">
        <div class="logo">◎</div>
        <div>
          <h1>${escapeHtml(primaryName)} · 订阅中心</h1>
          <div class="sub">${escapeHtml(panelTitle)} · ${escapeHtml(st.desc)}</div>
        </div>
      </div>
      <div style="display:flex;gap:8px;align-items:center">
        <span class="pill tone-${st.tone}"><span class="dot"></span>${escapeHtml(st.label)}</span>
        <button class="btn-sm" id="themeBtn" type="button">切换主题</button>
      </div>
    </header>

    <section class="grid">
      <div class="card">
        <div class="kpi-label">剩余可用流量</div>
        <div class="kpi-val">${remaining !== null ? escapeHtml(formatBytes(remaining)) : '不限流量'}</div>
        <div class="kpi-sub">
          <span>已用 ${escapeHtml(formatBytes(used))}${total > 0 ? ' / ' + escapeHtml(formatBytes(total)) : ''}</span>
          <span>↑ ${escapeHtml(formatBytes(info.upload))} · ↓ ${escapeHtml(formatBytes(info.download))}</span>
        </div>
        ${total > 0 ? `<div class="bar ${pct >= 85 ? 'warn' : ''}"><i style="width:${pct}%"></i></div>` : ''}
      </div>

      <div class="card">
        <div class="kpi-label">服务有效期</div>
        <div class="kpi-val">${expMs ? (daysLeft <= 0 ? '已过期' : `剩余 ${daysLeft} 天`) : '永久有效'}</div>
        <div class="kpi-sub">
          <span>到期时间：${escapeHtml(formatDate(expMs))}</span>
        </div>
      </div>

      <div class="card">
        <div class="kpi-label">可用直连节点</div>
        <div class="kpi-val">${entries.length} 个端点</div>
        <div class="kpi-sub">
          <span>IPv4: ${v4Count} · IPv6: ${v6Count} · 域名: ${domainCount}</span>
          <span>直连零中转</span>
        </div>
      </div>
    </section>

    <section class="card section">
      <div class="sec-head">
        <h2>一键导入客户端</h2>
        <button class="btn-sm primary" type="button" data-copy="${escapeHtml(urls.auto)}">复制通用订阅链接</button>
      </div>
      <div class="import-grid">
        ${importLinks.map((item) => `<a class="import-btn" href="${escapeHtml(item.href)}"><strong>${escapeHtml(item.label)}</strong><span>${escapeHtml(item.sub)}</span></a>`).join('\n')}
      </div>
    </section>

    <section class="card section">
      <div class="sec-head">
        <h2>各客户端订阅地址</h2>
        <span class="sub-desc">同一个「智能自适应」地址即可自动识别 Clash / sing-box / Surge / Shadowrocket</span>
      </div>
      <div class="sub-grid">
        ${subCardsHtml}
      </div>
    </section>

    <section class="card section">
      <div class="sec-head">
        <h2>直连节点列表（${entries.length}）</h2>
        <div class="filters">
          <input class="filter-input" id="nodeSearch" type="search" placeholder="筛选节点名 / 协议 / IPv6..." />
          <button class="btn-sm" type="button" data-filter="all">全部</button>
          <button class="btn-sm" type="button" data-filter="ipv4">IPv4</button>
          <button class="btn-sm" type="button" data-filter="ipv6">IPv6</button>
        </div>
      </div>
      <div class="node-list" id="nodeList">
        ${nodeRowsHtml}
      </div>
    </section>

    <div class="notice">
      <span>说明：本订阅页由控制面生成，所有 VPN 连接均由客户端直连对应节点服务器，绝不经过控制面中转，保障最低延迟与最高带宽。</span>
      <span>请妥善保管本链接，切勿公开分享。</span>
    </div>
  </div>
  <div class="toast" id="toast">已复制到剪贴板</div>
  <script>
    (function () {
      const toastEl = document.getElementById('toast');
      let t = null;
      function showToast(msg) {
        toastEl.textContent = msg || '已复制';
        toastEl.classList.add('show');
        clearTimeout(t);
        t = setTimeout(() => toastEl.classList.remove('show'), 2200);
      }
      document.addEventListener('click', (ev) => {
        const btn = ev.target.closest('[data-copy]');
        if (btn) {
          const val = btn.getAttribute('data-copy');
          if (navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(val).then(() => showToast('已复制到剪贴板')).catch(() => showToast('复制失败，请手动选择'));
          } else {
            const ta = document.createElement('textarea');
            ta.value = val; document.body.appendChild(ta); ta.select();
            try { document.execCommand('copy'); showToast('已复制到剪贴板'); } catch { showToast('复制失败'); }
            ta.remove();
          }
          return;
        }
        const f = ev.target.closest('[data-filter]');
        if (f) {
          activeFam = f.getAttribute('data-filter');
          applyFilter();
        }
      });
      let activeFam = 'all';
      const search = document.getElementById('nodeSearch');
      function applyFilter() {
        const q = (search?.value || '').trim().toLowerCase();
        document.querySelectorAll('#nodeList .node-card').forEach((el) => {
          const famOk = activeFam === 'all' || el.getAttribute('data-family') === activeFam;
          const qOk = !q || el.textContent.toLowerCase().includes(q);
          el.style.display = famOk && qOk ? '' : 'none';
        });
      }
      search?.addEventListener('input', applyFilter);
      const themeBtn = document.getElementById('themeBtn');
      const saved = localStorage.getItem('orbit_sub_theme');
      if (saved) document.documentElement.setAttribute('data-theme', saved);
      themeBtn?.addEventListener('click', () => {
        const cur = document.documentElement.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
        const next = cur === 'dark' ? 'light' : 'dark';
        document.documentElement.setAttribute('data-theme', next);
        localStorage.setItem('orbit_sub_theme', next);
      });
    })();
  </script>
</body>
</html>`;
}
