import { h, svgIcon, clear } from '../dom.js';
import { icon } from '../icons.js';
import { api, download } from '../api.js';
import { bytes, duration, dateTime, relTime } from '../format.js';
import { toast, field, banner, openModal, openDrawer, confirmDialog, copyButton, qrSvg, switchEl, emptyState } from '../components.js';
import { store } from '../store.js';

const TABS = [
  ['general', '常规'],
  ['sub', '订阅'],
  ['dns', 'DNS'],
  ['traffic', '流量策略'],
  ['core', '内核'],
  ['routing', '出站与路由'],
  ['advanced', '高级'],
  ['security', '安全'],
  ['backup', '备份'],
  ['about', '关于'],
];

export default {
  async render(ctx, { sub } = {}) {
    let settings = ctx.settings || await api('/settings');
    ctx.setState({ settings });
    let coreInfo = { core: { state: 'stopped', version: null }, skipped: [] };
    try { coreInfo = await api('/core/status'); } catch { /* ignore */ }
    ctx.setCoreStatus(coreInfo.core);
    let systemInfo = null;
    try { systemInfo = await api('/system/info'); } catch { /* ignore */ }
    let inbounds = [];
    try { inbounds = await api('/inbounds'); } catch { /* ignore */ }
    let nodes = [];
    try { nodes = await api('/nodes'); } catch { /* ignore */ }

    let active = TABS.some(([k]) => k === sub) ? sub : 'general';
    const bodyEl = h('div', { class: 'stack gap-18' });
    const timers = [];
    let tokens = null;
    let routingDraft = null;
    let routingScope = 'global';

    const tabsEl = h('div', { class: 'tabs' },
      ...TABS.map(([key, label]) => {
        const b = h('button', { class: `tab ${active === key ? 'active' : ''}`, attrs: { type: 'button' } }, label);
        b.dataset.tab = key;
        b.addEventListener('click', () => {
          active = key;
          for (const x of tabsEl.children) x.classList.toggle('active', x.dataset.tab === key);
          draw();
        });
        return b;
      }),
    );

    const ctx2 = { ctx, settings, coreInfo, bodyEl, timers, tokens: () => tokens, setTokens: (v) => { tokens = v; } };

    function section(title, desc, children, footer = null) {
      return h('div', { class: 'fieldset', style: { padding: '18px' } },
        h('div', { class: 'stack gap-4' },
          h('div', { class: 'strong' }, title),
          desc ? h('div', { class: 'tiny faint' }, desc) : null,
        ),
        children,
        footer ? h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '4px' } }, footer) : null,
      );
    }

    function makeInput(value, opts = {}) {
      const input = h('input', { class: 'input', attrs: { type: opts.type || 'text', placeholder: opts.placeholder || '', ...(opts.attrs || {}) }, value: value ?? '' });
      if (opts.onInput) input.addEventListener('input', () => opts.onInput(input.value));
      return input;
    }

    function makeSelect(options, value, onChange) {
      const select = h('select', { class: 'select' }, ...options.map((o) => h('option', { value: o.value, selected: String(o.value) === String(value) }, o.label)));
      if (onChange) select.addEventListener('change', () => onChange(select.value));
      return select;
    }

    function switchRow(title, desc, checked, onChange) {
      return h('div', { class: 'row between', style: { padding: '10px 0' } },
        h('div', null, h('div', { class: 'small strong' }, title), desc ? h('div', { class: 'tiny faint' }, desc) : null),
        switchEl(checked, onChange),
      );
    }

    function saveRow(handler, label = '保存设置') {
      const btn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, label);
      const status = h('span', { class: 'badge ok hidden' }, '已保存');
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        status.classList.add('hidden');
        try {
          await handler();
          status.classList.remove('hidden');
        } catch (err) {
          toast('err', err.message);
        } finally { btn.disabled = false; }
      });
      return h('div', { class: 'row gap-8' }, btn, status);
    }

    async function saveSettings(patch, message = '设置已保存') {
      const res = await api('/settings', { method: 'PATCH', body: patch });
      settings = res.settings;
      ctx.updateSettings(settings);
      if (res.core) { coreInfo = { ...coreInfo, core: res.core }; ctx.setCoreStatus(res.core); }
      toast('ok', message);
      if (res.requiresRestart) {
        toast('info', '端口或监听地址已修改，重启面板进程后生效', '需要重启');
      }
      return res;
    }

    // ---------------------------------------------------------------- tabs

    function drawGeneral() {
      const title = makeInput(settings.panel.title, { attrs: { maxlength: '40' } });
      const publicUrl = makeInput(settings.panel.publicUrl, { placeholder: 'https://panel.example.com' });
      const listen = makeInput(settings.panel.listen, { placeholder: '0.0.0.0' });
      const port = makeInput(settings.panel.port, { type: 'number', attrs: { min: '1', max: '65535' } });
      const days = makeInput(settings.panel.sessionDays, { type: 'number', attrs: { min: '1', max: '30' } });
      bodyEl.append(
        section('面板信息', '显示在登录页、订阅标题与浏览器标签中', h('div', { class: 'form-grid' },
          field('面板标题', title),
          field('面板外部地址', publicUrl, { hint: '反向代理后的公开地址，用于生成订阅链接' }),
        )),
        section('监听与安全', '修改监听地址或端口需要重启面板进程后生效', h('div', { class: 'form-grid' },
          field('监听地址', listen, { hint: '0.0.0.0 表示所有网卡，建议配合防火墙' }),
          field('面板端口', port),
          field('登录会话有效期（天）', days),
        )),
        section('当前访问地址', '订阅与分享链接会优先使用面板外部地址', h('dl', { class: 'kv' },
          h('dt', null, '面板地址'), h('dd', { class: 'mono' }, settings.panel.publicUrl || window.location.origin),
          h('dt', null, '当前端口'), h('dd', null, String(settings.panel.port)),
          h('dt', null, '管理员'), h('dd', null, ctx.user?.username || '—'),
        )),
        h('div', { class: 'row' }, h('div', { class: 'spacer' }), saveRow(async () => {
          const res = await saveSettings({
            panel: {
              title: title.value.trim(),
              publicUrl: publicUrl.value.trim(),
              listen: listen.value.trim(),
              port: Number(port.value),
              sessionDays: Number(days.value),
            },
          });
          if (res.requiresRestart) {
            bodyEl.prepend(banner('warn', '需要重启面板', '监听地址或端口已修改，请手动重启 Orbit Panel 进程后生效。'));
          }
        })),
      );
    }

    function drawSub() {
      const host = makeInput(settings.sub.host, { placeholder: 'node.example.com 或 203.0.113.10, 2001:db8::10' });
      const ips = (ctx.meta?.networkIps || systemInfo?.networkIps || []);
      const ipValues = new Set(ips.map((x) => x.address));
      const hostOptions = [
        { value: '', label: '自动 / 使用各节点直连地址' },
        ...ips.map((x) => ({ value: x.address, label: `[${String(x.family || 'ipv4').toUpperCase()}] ${x.address} · ${x.interface}` })),
        ...(settings.sub.host && !ipValues.has(settings.sub.host) ? [{ value: settings.sub.host, label: `当前：${settings.sub.host}` }] : []),
        { value: '__custom', label: '自定义域名 / 多端点 IP…' },
      ];
      const ipSelect = makeSelect(hostOptions, settings.sub.host || '');
      ipSelect.addEventListener('change', () => {
        if (ipSelect.value === '__custom') { host.focus(); return; }
        host.value = ipSelect.value;
      });
      const hostsText = h('textarea', {
        class: 'textarea mono',
        attrs: { rows: '3', spellcheck: 'false', placeholder: '每行一个全局直连端点（支持 IPv4 / IPv6 / 标签），例如：\n203.0.113.10|IPv4主线\n2001:db8::10|IPv6直连' },
      }, (settings.sub.hosts || []).map((ep) => `${ep.host}${ep.port ? ':' + ep.port : ''}${ep.label ? '|' + ep.label : ''}`).join('\n'));

      const nameTemplate = makeInput(settings.sub.nameTemplate || '{remark} · {proto} · {tls}', { placeholder: '{remark} · {proto} · {tls}' });
      const namePreview = h('div', { class: 'badge info mono' });
      const updateNamePreview = () => {
        const tpl = (nameTemplate.value || '{remark} · {proto} · {tls}').trim();
        const sample = tpl
          .replace(/\{remark\}/g, '香港')
          .replace(/\{proto\}|\{protocol\}/g, 'VLESS')
          .replace(/\{tls\}|\{security\}/g, 'Reality')
          .replace(/\{transport\}/g, 'TCP')
          .replace(/\{family\}|\{label\}/g, 'IPv6')
          .replace(/\{port\}/g, '443')
          .replace(/\{host\}/g, '2001:db8::10');
        namePreview.textContent = `预览：${sample}`;
      };
      nameTemplate.addEventListener('input', updateNamePreview);
      updateNamePreview();

      const interval = makeInput(settings.sub.intervalHours, { type: 'number', attrs: { min: '1', max: '168' } });
      const infoNodes = { value: settings.sub.infoNodes !== false };
      const ipv6 = { value: settings.sub.ipv6 !== false };
      const autoDetectUa = { value: settings.sub.autoDetectUa !== false };
      const clash = { value: settings.sub.enableClash };
      const singbox = { value: settings.sub.enableSingbox };
      const surge = { value: settings.sub.enableSurge !== false };
      const json = { value: settings.sub.enableJson };

      bodyEl.append(
        section('直连多端点地址（IPv4 + IPv6）', '优先级：入站外部地址 → 所属服务器节点公网地址 → 此处全局多端点；确保客户端直连各节点 VPS', h('div', { class: 'stack gap-12' },
          h('div', { class: 'form-grid' },
            field('快速选择服务器 IP', ipSelect, { hint: ips.length ? `检测到 ${ips.length} 个网卡地址（含 IPv4 / IPv6）` : '可在「节点集群」配置每台 VPS 的直连公网 IP' }),
            field('默认订阅域名 / IP', host, { hint: '支持逗号分隔多地址' }),
            field('更新间隔（小时）', interval),
          ),
          field('全局多端点列表（每行一个，格式：地址|标签）', hostsText, { hint: '支持双栈 IPv4 + IPv6 同时下发，例如 2001:db8::10|IPv6直连' }),
        )),
        section('节点命名与信息展示', '解决订阅客户端节点信息显示单一的问题', h('div', { class: 'stack gap-10' },
          field('节点命名模板', nameTemplate, { hint: '可用变量：{remark} {proto} {tls} {transport} {family} {label} {port}' }),
          h('div', { class: 'row gap-8 wrap' },
            namePreview,
            ...['{remark} · {proto} · {tls}', '{remark} [{proto}/{family}]', '{remark}'].map((p) =>
              h('button', { class: 'chip', attrs: { type: 'button' }, on: { click: () => { nameTemplate.value = p; updateNamePreview(); } } }, p)),
          ),
          switchRow('注入状态信息节点', '在订阅列表顶部展示剩余流量与到期时间；账户过期/超额时明确展示原因而非返回 404', infoNodes.value, (v) => { infoNodes.value = v; }),
          switchRow('启用 IPv6 双栈节点与 DNS', '在 Clash / sing-box / Surge 配置中开启 ipv6: true 并下发 IPv6 端点', ipv6.value, (v) => { ipv6.value = v; }),
          switchRow('User-Agent 智能自适应', '同一 /sub/<token> 地址：浏览器打开显示精美订阅详情页，Clash/sing-box/Surge/Shadowrocket 自动下发对应格式', autoDetectUa.value, (v) => { autoDetectUa.value = v; }),
        )),
        section('订阅格式开关', '按需开启客户端格式；关闭后对应显式路径返回 404', h('div', { class: 'stack' },
          switchRow('Base64 通用订阅', 'v2rayN / v2rayNG / Shadowrocket / NekoBox（SS2022 遵循 SIP022）', true, () => {}),
          switchRow('Clash / Mihomo YAML', '结构化 YAML + IPv6 + httpupgrade + 自动测速/故障转移分组', clash.value, (v) => { clash.value = v; }),
          switchRow('sing-box 1.12+ JSON', 'selector + urltest + sniff + hijack-dns + DNS 策略', singbox.value, (v) => { singbox.value = v; }),
          switchRow('Surge 托管配置', 'Surge / 兼容客户端配置', surge.value, (v) => { surge.value = v; }),
          switchRow('JSON 结构化接口', '包含 userinfo / info / nodes 完整字段', json.value, (v) => { json.value = v; }),
        )),
        h('div', { class: 'row' }, h('div', { class: 'spacer' }), saveRow(async () => {
          const parsedHosts = hostsText.value.split(/\n+/).map((l) => l.trim()).filter(Boolean).map((line) => {
            const [hPart, label] = line.split(/[|#]/);
            return { host: (hPart || '').trim(), label: (label || '').trim(), enabled: true };
          }).filter((x) => x.host);
          await saveSettings({
            sub: {
              host: host.value.trim(),
              hosts: parsedHosts,
              intervalHours: Number(interval.value),
              nameTemplate: nameTemplate.value.trim() || '{remark} · {proto} · {tls}',
              infoNodes: infoNodes.value,
              ipv6: ipv6.value,
              autoDetectUa: autoDetectUa.value,
              enableClash: clash.value,
              enableSingbox: singbox.value,
              enableSurge: surge.value,
              enableJson: json.value,
            },
          });
        })),
      );
    }

    function drawDns() {
      const current = settings.dns || { enabled: false, servers: ['1.1.1.1'], hijack: true, strategy: 'prefer_ipv4' };
      const enabled = { v: Boolean(current.enabled) };
      const hijack = { v: current.hijack !== false };
      const servers = h('textarea', { class: 'textarea mono', attrs: { rows: '4', spellcheck: 'false', placeholder: '1.1.1.1\n8.8.8.8' } }, (current.servers || []).join('\n'));
      const strategy = makeSelect([
        { value: 'prefer_ipv4', label: 'prefer_ipv4（优先 IPv4）' },
        { value: 'prefer_ipv6', label: 'prefer_ipv6（优先 IPv6）' },
        { value: 'ipv4_only', label: 'ipv4_only（仅 IPv4）' },
        { value: 'ipv6_only', label: 'ipv6_only（仅 IPv6）' },
        { value: 'as_is', label: 'as_is（不改变）' },
        { value: '', label: '默认' },
      ], current.strategy || 'prefer_ipv4');
      const presets = [
        ['Google', '8.8.8.8'],
        ['Quad9', '9.9.9.9'],
        ['AliDNS', '223.5.5.5'],
        ['DNSPod', '119.29.29.29'],
        ['Quad9 DoT', 'tls://9.9.9.9'],
        ['Google DoH', 'https://dns.google/dns-query'],
      ].map(([label, value]) => {
        const b = h('button', { class: 'chip', attrs: { type: 'button' } }, label);
        b.addEventListener('click', () => { servers.value = value; });
        return b;
      });
      bodyEl.append(
        banner('info', 'DNS 解析', '启用后，sing-box 会用这里配置的上游解析代理目标域名，而不是 VPS 的 /etc/resolv.conf；开启「接管客户端 DNS」后，经代理进入的 53 端口查询也会被劫持到自定义 DNS。'),
        section('开关', '关闭时完全沿用系统 DNS 与当前行为', h('div', { class: 'stack' },
          switchRow('启用自定义 DNS', '代理出站域名解析使用下方服务器', enabled.v, (v) => { enabled.v = v; }),
          switchRow('接管客户端 DNS 查询', '对经代理进入的 DNS 请求执行 hijack-dns，不使用设备/系统 DNS', hijack.v, (v) => { hijack.v = v; }),
        )),
        section('DNS 上游', '每行一个，最多 5 个；支持 IP、udp://、tcp://、tls://、quic://、https://、h3:// 和 local', h('div', { class: 'stack gap-10' },
          servers,
          h('div', { class: 'row gap-6 wrap' }, ...presets),
          h('div', { class: 'hint' }, '示例：1.1.1.1 · 223.5.5.5 · tls://1.1.1.1 · https://dns.google/dns-query · local'),
          h('div', { class: 'hint' }, '列表第一项是默认解析器；其余条目不会自动 fallback。DoH/DoT 使用域名时需要本地 bootstrap，严格避免系统 DNS 请优先使用 IP 形式，如 tls://1.1.1.1。'),
        )),
        section('解析策略', '影响返回 IPv4/IPv6 的优先级', h('div', { class: 'form-grid' }, field('策略', strategy))),
        h('div', { class: 'row' }, h('div', { class: 'spacer' }), saveRow(async () => {
          const list = servers.value.split(/\n+/).map((v) => v.trim()).filter(Boolean);
          if (enabled.v && !list.length) throw new Error('启用自定义 DNS 时至少填写一个服务器');
          await saveSettings({ dns: { enabled: enabled.v, hijack: hijack.v, servers: list, strategy: strategy.value } });
        })),
      );
    }

    function drawTraffic() {
      const resetDay = makeSelect(
        Array.from({ length: 29 }, (_, i) => ({ value: String(i + 0), label: i === 0 ? '不自动重置' : `每月 ${i} 日` })),
        String(settings.traffic.resetDay),
      );
      const quotaAction = makeSelect([{ value: 'disable', label: '自动停用客户端' }, { value: 'keep', label: '仅标记，不停用' }], settings.traffic.quotaAction);
      const expireAction = makeSelect([{ value: 'disable', label: '自动停用客户端' }, { value: 'keep', label: '仅标记，不停用' }], settings.traffic.expireAction);
      const statsOk = coreInfo.core?.features?.v2rayApi;
      bodyEl.append(
        statsOk ? null : banner('warn', '当前内核不支持精确统计', 'sing-box 官方构建未包含 v2ray_api，无法按用户统计流量。请使用项目提供的 scripts/build-core.sh 编译带 with_v2ray_api 标签的内核，否则本机配额自动停用不会生效（远程节点依赖其各自内核）。'),
        section('配额与到期', '达到阈值后由面板自动从内核配置中移除客户端', h('div', { class: 'form-grid' },
          field('流量超额动作', quotaAction),
          field('到期动作', expireAction),
        )),
        section('每月自动重置', '在指定日期将全部客户端流量清零（每月只执行一次）', h('div', { class: 'form-grid' },
          field('重置日', resetDay, { hint: '建议设置在月初；0 表示关闭自动重置' }),
          field('说明', h('div', { class: 'code-block' }, '重置时会同时恢复因「流量超额」被自动停用的客户端；手动停用的客户端不会被恢复。')),
        )),
        h('div', { class: 'row' }, h('div', { class: 'spacer' }), saveRow(async () => {
          await saveSettings({
            traffic: {
              resetDay: Number(resetDay.value),
              quotaAction: quotaAction.value,
              expireAction: expireAction.value,
            },
          });
        })),
      );
    }

    function coreStatusCard() {
      const c = coreInfo.core;
      const features = c?.features || {};
      const dotClass = c?.state === 'running' ? 'ok' : c?.state === 'error' || c?.state === 'missing' ? 'err' : 'warn';
      const labels = { running: '运行中', stopped: '已停止', starting: '启动中', stopping: '停止中', error: '异常', missing: '未安装' };
      const bits = [
        ['v2ray_api', features.v2rayApi, '精确流量统计'],
        ['clash_api', features.clashApi, 'Clash API'],
        ['quic', features.quic, 'Hysteria2 / TUIC'],
        ['acme', features.acme, 'ACME 自动证书'],
        ['utls', features.utls, 'Reality / uTLS'],
      ];
      const restart = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('refresh', 14)), '重启内核');
      restart.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: '重启内核', message: '重启会短暂中断所有在线连接，确定继续吗？', confirmText: '重启' }))) return;
        restart.disabled = true;
        try {
          await api('/core/restart', { method: 'POST' });
          await refreshCore();
          toast('ok', '内核已重启');
          draw();
        } catch (err) { toast('err', err.message); } finally { restart.disabled = false; }
      });
      const toggle = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon(c?.state === 'running' ? 'stop' : 'play', 14)), c?.state === 'running' ? '停止' : '启动');
      toggle.addEventListener('click', async () => {
        toggle.disabled = true;
        try {
          if (c?.state === 'running') await api('/core/stop', { method: 'POST' });
          else await api('/core/start', { method: 'POST' });
          await refreshCore();
          draw();
          toast('ok', '操作完成');
        } catch (err) { toast('err', err.message); } finally { toggle.disabled = false; }
      });
      const configBtn = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, svgIcon(icon('file', 14)), '配置预览');
      configBtn.addEventListener('click', async () => {
        try {
          const res = await api('/core/config');
          const text = JSON.stringify(res.config, null, 2);
          openModal({
            title: 'sing-box 配置（脱敏）',
            subtitle: res.check?.ok ? '校验通过' : (res.check?.output || ''),
            body: h('pre', { class: 'code-block', style: { maxHeight: '60vh', overflow: 'auto' } }, text),
            footer: [copyButton(text, '配置已复制')],
            width: '780px',
          });
        } catch (err) { toast('err', err.message); }
      });
      return h('div', { class: 'card pad', style: { padding: '18px' } },
        h('div', { class: 'row gap-14' },
          h('div', { class: 'core-orb', style: { width: '64px', height: '64px' } }, h('div', { class: 'ring' }), h('div', { class: 'ring r2' }), h('div', { class: `core-dot ${dotClass}` })),
          h('div', { class: 'grow' },
            h('div', { class: 'row gap-8' }, h('div', { class: 'strong' }, `sing-box ${c?.version || ''}`), h('span', { class: `badge ${dotClass === 'ok' ? 'ok' : dotClass === 'err' ? 'danger' : 'warn'}` }, labels[c?.state] || c?.state)),
            h('div', { class: 'tiny faint mono' }, c?.binary || '未找到可执行文件'),
            h('div', { class: 'tiny faint' }, c?.binaryExists ? `进程 PID ${c.pid || '—'} · 运行 ${duration(c.uptimeMs)} · 重启 ${c.restarts || 0} 次` : '尚未安装 sing-box 内核'),
          ),
          h('div', { class: 'row gap-6' }, toggle, restart),
        ),
        h('div', { class: 'inline-list', style: { marginTop: '14px' } },
          ...bits.map(([name, ok, desc]) => h('span', { class: `badge ${ok ? 'ok' : 'danger'}`, attrs: { title: desc } }, `${name} ${ok ? '✓' : '✕'}`)),
        ),
        c?.lastError ? h('div', { class: 'banner danger', style: { marginTop: '12px' } }, svgIcon(icon('alert-triangle', 18)), h('div', { class: 'b-body' }, c.lastError)) : null,
        features.v2rayApi ? null : h('div', { class: 'banner warn', style: { marginTop: '12px' } }, svgIcon(icon('alert-triangle', 18)),
          h('div', { class: 'b-body' }, '当前内核缺少 with_v2ray_api，面板只能显示连接数，无法按用户统计流量。运行 scripts/build-core.sh 可编译带统计功能的内核。')),
        h('div', { class: 'row gap-6', style: { marginTop: '14px' } }, configBtn, h('div', { class: 'spacer' }),
          h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button', on: { click: () => ctx.navigate('logs') } } }, svgIcon(icon('terminal', 14)), '内核日志')),
      );
    }

    function drawCore() {
      const bin = makeInput(settings.core.binaryPath, { placeholder: '留空使用内置内核路径', attrs: { spellcheck: 'false' } });
      const logLevel = makeSelect(['trace', 'debug', 'info', 'warn', 'error', 'fatal'].map((l) => ({ value: l, label: l })), settings.core.logLevel);
      const clashPort = makeInput(settings.core.clashPort, { type: 'number' });
      const v2rayPort = makeInput(settings.core.v2rayPort, { type: 'number' });
      const autoStart = { value: settings.core.autoStart };
      const autoRestart = { value: settings.core.autoRestart };
      const progress = h('div', { class: 'hidden' });
      const latestInfo = h('span', { class: 'tiny faint' }, '');
      let installTimer = null;

      const checkBtn = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('refresh', 14)), '检查更新');
      checkBtn.addEventListener('click', async () => {
        checkBtn.disabled = true;
        try {
          const res = await api('/core/latest');
          latestInfo.textContent = `最新版本 ${res.latest || '未知'}${res.updateAvailable ? ' · 可更新' : ' · 已是最新'}`;
          toast(res.updateAvailable ? 'info' : 'ok', res.updateAvailable ? `发现新版本 ${res.latest}` : '当前已是最新版本');
        } catch (err) { toast('err', err.message); } finally { checkBtn.disabled = false; }
      });

      const installBtn = h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' } }, svgIcon(icon('download', 14)), '安装 / 更新内核');
      installBtn.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: '安装 sing-box 内核', message: '将从 GitHub Releases 下载官方 sing-box 内核并替换当前二进制。官方版本不含 v2ray_api，安装后精确流量统计会不可用；如需统计请使用自定义编译内核。', confirmText: '开始安装' }))) return;
        installBtn.disabled = true;
        try {
          await api('/core/install', { method: 'POST', body: {} });
          progress.classList.remove('hidden');
          clear(progress);
          progress.append(h('div', { class: 'small' }, '正在下载内核…'), h('div', { class: 'progress', style: { marginTop: '6px' } }, h('i', { style: { width: '0%' } })));
          const bar = progress.querySelector('.progress > i');
          const text = progress.querySelector('.small');
          installTimer = setInterval(async () => {
            try {
              const job = await api('/core/install/status');
              bar.style.width = `${job.progress || 0}%`;
              text.textContent = job.running ? `正在下载内核… ${job.progress || 0}% (${bytes(job.received || 0)} / ${bytes(job.total || 0)})` : (job.error ? `安装失败：${job.error}` : `安装完成：${job.version || ''}`);
              if (!job.running) {
                clearInterval(installTimer); installTimer = null;
                installBtn.disabled = false;
                if (job.error) toast('err', job.error); else toast('ok', '内核安装完成');
                await refreshCore();
                draw();
              }
            } catch (err) {
              clearInterval(installTimer); installTimer = null;
              installBtn.disabled = false;
              toast('err', err.message);
            }
          }, 1200);
          timers.push(installTimer);
        } catch (err) {
          installBtn.disabled = false;
          toast('err', err.message);
        }
      });

      bodyEl.append(
        coreStatusCard(),
        section('内核路径', '可指向自定义编译的 sing-box（建议包含 with_v2ray_api、with_quic、with_acme、with_utls）', h('div', { class: 'form-grid' },
          field('可执行文件路径', bin, { hint: `默认：${coreInfo.core?.binary || 'data/bin/sing-box'}` }),
          field('日志级别', logLevel),
        ), h('div', { class: 'row gap-6' }, checkBtn, installBtn, latestInfo)),
        section('内核接口', '仅供面板本机访问，请勿暴露到公网', h('div', { class: 'form-grid' },
          field('Clash API 端口', clashPort, { hint: '实时连接、在线用户与延迟信息' }),
          field('V2Ray 统计端口', v2rayPort, { hint: '需要内核包含 with_v2ray_api' }),
        )),
        section('运行策略', '面板启动时自动拉起内核；异常退出后自动重启', h('div', { class: 'stack' },
          switchRow('随面板自动启动', '面板启动后自动运行 sing-box', settings.core.autoStart, (v) => { autoStart.value = v; }),
          switchRow('异常自动重启', '进程崩溃或异常退出时自动重试', settings.core.autoRestart, (v) => { autoRestart.value = v; }),
        )),
        progress,
        h('div', { class: 'row' }, h('div', { class: 'spacer' }), saveRow(async () => {
          await saveSettings({
            core: {
              binaryPath: bin.value.trim(),
              logLevel: logLevel.value,
              clashPort: Number(clashPort.value),
              v2rayPort: Number(v2rayPort.value),
              autoStart: autoStart.value,
              autoRestart: autoRestart.value,
            },
          });
          await refreshCore();
        })),
        h('div', { class: 'banner info' },
          svgIcon(icon('info', 18)),
          h('div', { class: 'b-body' },
            h('div', { class: 'b-title' }, '为什么需要自定义内核？'),
            h('div', null, 'sing-box 官方 Releases 未编译 with_v2ray_api，面板只能读取 Clash API 的连接列表，但其中不包含用户信息。执行 scripts/build-core.sh 编译的内核会启用 V2Ray 统计接口，实现精确的每用户流量统计、配额与到期自动停用。'),
          ),
        ),
      );
    }

    async function refreshCore() {
      try {
        coreInfo = await api('/core/status');
        ctx.setCoreStatus(coreInfo.core);
      } catch { /* ignore */ }
    }

    function drawRouting() {
      if (!routingDraft) {
        routingDraft = JSON.parse(JSON.stringify(settings.routing || { final: 'direct', optimizeRelay: true, outbounds: [], rules: [], direct: { inet4: '', inet6: '', domainStrategy: '' }, byNode: {} }));
      }
      if (!routingDraft.direct) routingDraft.direct = { inet4: '', inet6: '', domainStrategy: '' };
      if (!routingDraft.byNode || typeof routingDraft.byNode !== 'object') routingDraft.byNode = {};

      const isNodeScope = routingScope !== 'global';
      const activeNode = isNodeScope ? nodes.find((n) => String(n.id) === String(routingScope)) : null;
      const hasNodeOverride = isNodeScope && Boolean(routingDraft.byNode[String(routingScope)]);
      const draft = hasNodeOverride ? routingDraft.byNode[String(routingScope)] : routingDraft;
      if (!draft.direct) draft.direct = { inet4: '', inet6: '', domainStrategy: '' };
      if (!Array.isArray(draft.outbounds)) draft.outbounds = [];
      if (!Array.isArray(draft.rules)) draft.rules = [];

      const scopeInbounds = isNodeScope
        ? inbounds.filter((ib) => String(ib.nodeId || 1) === String(routingScope))
        : inbounds;
      const baseIps = ctx.meta?.networkIps || systemInfo?.networkIps || [];
      const nodeDetectedIps = [];
      if (activeNode?.metrics?.ipv4) nodeDetectedIps.push({ address: activeNode.metrics.ipv4, interface: `${activeNode.name} IPv4` });
      const networkIps = isNodeScope ? nodeDetectedIps : baseIps;
      const tags = ['direct', 'block', ...draft.outbounds.map((o) => o.tag)];
      const finalSelect = makeSelect([...new Set(tags)].map((t) => ({ value: t, label: t })), draft.final || 'direct');
      finalSelect.addEventListener('change', () => { draft.final = finalSelect.value; });

      const scopePills = [
        { key: 'global', label: '全局默认规则' },
        ...nodes.map((n) => ({
          key: String(n.id),
          label: `${n.name}${n.region ? ` (${n.region})` : ''}${routingDraft.byNode[String(n.id)] ? ' · 独立' : ''}`,
        })),
      ];
      const scopeBar = h('div', { class: 'fieldset', style: { padding: '14px 16px' } },
        h('div', { class: 'row between wrap gap-10' },
          h('div', null,
            h('div', { class: 'strong small' }, '规则作用域（支持按节点分别配置出入站与路由）'),
            h('div', { class: 'tiny faint' }, '未启用独立规则的节点自动继承「全局默认规则」；启用独立规则后仅影响该节点本地 sing-box'),
          ),
          h('div', { class: 'row gap-6 wrap' }, ...scopePills.map((p) => {
            const b = h('button', {
              class: `chip ${String(routingScope) === p.key ? 'active' : ''}`,
              attrs: { type: 'button' },
            }, p.label);
            b.addEventListener('click', () => { routingScope = p.key; draw(); });
            return b;
          })),
        ),
      );

      function cloneBlock(src) {
        return {
          final: src.final || 'direct',
          optimizeRelay: src.optimizeRelay !== false,
          direct: { inet4: src.direct?.inet4 || '', inet6: src.direct?.inet6 || '', domainStrategy: src.direct?.domainStrategy || '' },
          outbounds: JSON.parse(JSON.stringify(src.outbounds || [])),
          rules: JSON.parse(JSON.stringify(src.rules || [])),
        };
      }

      function outboundRow(ob, index) {
        const edit = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '编辑' } }, svgIcon(icon('edit', 15)));
        edit.addEventListener('click', () => openOutboundForm(index));
        const del = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '删除' } }, svgIcon(icon('trash', 15)));
        del.addEventListener('click', () => {
          const tag = ob.tag;
          draft.outbounds.splice(index, 1);
          if (draft.final === tag) draft.final = 'direct';
          draft.rules = draft.rules.filter((r) => r.outbound !== tag);
          draw();
        });
        const target = ob.server ? `${ob.server}${ob.server_port ? `:${ob.server_port}` : ''}` : (ob.inet4_bind_address ? `挂载 ${ob.inet4_bind_address}` : '内置');
        return h('tr', null,
          h('td', null, h('div', { class: 'cell-main mono' }, ob.tag)),
          h('td', null, h('span', { class: 'badge' }, ob.type)),
          h('td', null, h('span', { class: 'small faint mono' }, target)),
          h('td', { class: 'right' }, h('div', { class: 'row gap-4', style: { justifyContent: 'flex-end' } }, edit, del)),
        );
      }

      function ruleActionLabel(rule) {
        if (rule.action === 'reject') return '拒绝';
        const tag = rule.outbound || 'direct';
        return `→ ${tag}`;
      }
      function ruleMatchLabel(rule) {
        const keys = Object.keys(rule).filter((k) => k !== 'action' && k !== 'outbound' && k !== 'invert');
        if (!keys.length) return '全部流量';
        return keys.map((k) => {
          let value = Array.isArray(rule[k]) ? rule[k].join(', ') : rule[k];
          if (k === 'inbound') {
            const names = (Array.isArray(rule[k]) ? rule[k] : [rule[k]]).map((tag) => {
              const ib = inbounds.find((x) => x.tag === tag);
              return ib ? `${ib.remark} (${tag})` : tag;
            });
            value = names.join(', ');
          }
          return `${k}: ${value}`;
        }).join(' · ');
      }
      function ruleRow(rule, index) {
        const up = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '上移' } }, '↑');
        up.disabled = index === 0;
        up.addEventListener('click', () => { [draft.rules[index - 1], draft.rules[index]] = [draft.rules[index], draft.rules[index - 1]]; draw(); });
        const down = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '下移' } }, '↓');
        down.disabled = index === draft.rules.length - 1;
        down.addEventListener('click', () => { [draft.rules[index + 1], draft.rules[index]] = [draft.rules[index], draft.rules[index + 1]]; draw(); });
        const edit = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '编辑' } }, svgIcon(icon('edit', 15)));
        edit.addEventListener('click', () => openRuleForm(index));
        const del = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '删除' } }, svgIcon(icon('trash', 15)));
        del.addEventListener('click', () => { draft.rules.splice(index, 1); draw(); });
        return h('tr', null,
          h('td', null, h('span', { class: 'small mono' }, ruleMatchLabel(rule))),
          h('td', null, h('span', { class: 'badge ' + (rule.action === 'reject' ? 'danger' : '') }, ruleActionLabel(rule))),
          h('td', { class: 'right' }, h('div', { class: 'row gap-2', style: { justifyContent: 'flex-end' } }, up, down, edit, del)),
        );
      }

      function openOutboundForm(index) {
        const existing = index === null
          ? { tag: '', type: 'socks', server: '', server_port: '', tls: { enabled: false } }
          : JSON.parse(JSON.stringify(draft.outbounds[index]));
        const known = new Set(['tag', 'type', 'server', 'server_port', 'username', 'password', 'method', 'uuid', 'flow', 'security', 'alter_id', 'tls', 'version', 'alpn', 'inet4_bind_address', 'inet6_bind_address']);
        const extra = Object.fromEntries(Object.entries(existing).filter(([k]) => !known.has(k)));
        const form = existing;
        const tagInput = makeInput(form.tag, { placeholder: '例如：upstream-socks' });
        const typeSelect = makeSelect([
          'socks', 'http', 'shadowsocks', 'vmess', 'vless', 'trojan', 'hysteria2', 'tuic', 'anytls', 'wireguard', 'direct', 'block',
        ].map((t) => ({ value: t, label: t })), form.type);
        const fields = h('div', { class: 'form-grid' });
        const tlsSwitch = h('input', { attrs: { type: 'checkbox', checked: form.tls?.enabled ? 'checked' : null } });
        const tlsFields = h('div', { class: 'form-grid' });
        const advanced = h('textarea', { class: 'textarea mono', attrs: { rows: '4', spellcheck: 'false', placeholder: '{ "multiplex": { "enabled": true } }' } }, Object.keys(extra).length ? JSON.stringify(extra, null, 2) : '');

        function renderTypeFields() {
          clear(fields);
          clear(tlsFields);
          const type = typeSelect.value;
          form.type = type;
          if (type !== 'direct' && type !== 'block') {
            fields.append(
              field('服务器', makeInput(form.server, { placeholder: '1.2.3.4 或 example.com', onInput: (v) => { form.server = v; } })),
              field('端口', makeInput(form.server_port, { type: 'number', attrs: { min: '1', max: '65535' }, onInput: (v) => { form.server_port = Number(v) || ''; } })),
            );
          }
          if (type === 'socks') {
            const version = makeSelect([{ value: '5', label: 'SOCKS5' }, { value: '4a', label: 'SOCKS4a' }, { value: '4', label: 'SOCKS4' }], form.version || '5', (v) => { form.version = v; });
            fields.append(field('版本', version), field('用户名（可选）', makeInput(form.username, { onInput: (v) => { form.username = v; } })), field('密码（可选）', makeInput(form.password, { type: 'password', onInput: (v) => { form.password = v; } })));
          } else if (type === 'direct') {
            const bindOptions = [
              { value: '', label: '不绑定（系统默认）' },
              ...networkIps.map((x) => ({ value: x.address, label: `${x.address} · ${x.interface}` })),
              ...(form.inet4_bind_address && !networkIps.some((x) => x.address === form.inet4_bind_address) ? [{ value: form.inet4_bind_address, label: `当前：${form.inet4_bind_address}` }] : []),
            ];
            const bind4 = makeSelect(bindOptions, form.inet4_bind_address || '', (v) => { form.inet4_bind_address = v; });
            const bind6 = makeInput(form.inet6_bind_address || '', { placeholder: '可选，例如 2001:db8::1', onInput: (v) => { form.inet6_bind_address = v.trim(); } });
            fields.append(
              field('挂载 IPv4', bind4, { hint: 'direct 出站发起连接时使用该源 IP；不绑定则由系统选择' }),
              field('挂载 IPv6（可选）', bind6, { hint: '服务器有 IPv6 时填写' }),
            );
          } else if (type === 'http') {
            fields.append(field('用户名（可选）', makeInput(form.username, { onInput: (v) => { form.username = v; } })), field('密码（可选）', makeInput(form.password, { type: 'password', onInput: (v) => { form.password = v; } })));
          } else if (type === 'shadowsocks') {
            fields.append(field('加密方式', makeInput(form.method, { placeholder: '2022-blake3-aes-128-gcm', onInput: (v) => { form.method = v; } })), field('密码 / PSK', makeInput(form.password, { type: 'password', onInput: (v) => { form.password = v; } })));
          } else if (type === 'vmess') {
            fields.append(field('UUID', makeInput(form.uuid, { attrs: { spellcheck: 'false' }, onInput: (v) => { form.uuid = v; } })), field('Security', makeSelect(['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none'].map((v) => ({ value: v, label: v })), form.security || 'auto', (v) => { form.security = v; })));
          } else if (type === 'vless') {
            const flow = makeSelect([{ value: '', label: '无' }, { value: 'xtls-rprx-vision', label: 'xtls-rprx-vision' }], form.flow || '', (v) => { form.flow = v; });
            fields.append(field('UUID', makeInput(form.uuid, { attrs: { spellcheck: 'false' }, onInput: (v) => { form.uuid = v; } })), field('Flow', flow));
          } else if (type === 'trojan') {
            fields.append(field('密码', makeInput(form.password, { type: 'password', onInput: (v) => { form.password = v; } })));
          } else if (type === 'tuic') {
            fields.append(field('UUID', makeInput(form.uuid, { attrs: { spellcheck: 'false' }, onInput: (v) => { form.uuid = v; } })), field('密码', makeInput(form.password, { type: 'password', onInput: (v) => { form.password = v; } })));
          } else if (type === 'hysteria2' || type === 'anytls') {
            fields.append(field('密码', makeInput(form.password, { type: 'password', onInput: (v) => { form.password = v; } })));
          } else if (type === 'wireguard') {
            fields.append(field('私钥', makeInput(form.private_key, { type: 'password', onInput: (v) => { form.private_key = v; } })), field('Peer 公钥', makeInput(form.peer_public_key, { onInput: (v) => { form.peer_public_key = v; } })));
          }
          if (type !== 'direct' && type !== 'block') {
            const tlsLabel = h('label', { class: 'row gap-8', style: { paddingTop: '6px' } }, tlsSwitch, h('span', { class: 'small strong' }, '启用 TLS'));
            tlsSwitch.onchange = () => { form.tls = { ...(form.tls || {}), enabled: tlsSwitch.checked }; renderTypeFields(); };
            tlsFields.append(tlsLabel);
            if (form.tls?.enabled) {
              tlsFields.append(
                field('TLS Server Name', makeInput(form.tls.server_name, { onInput: (v) => { form.tls.server_name = v; } })),
                field('跳过证书校验', switchEl(Boolean(form.tls.insecure), (v) => { form.tls.insecure = v; }), { hint: '仅测试环境建议开启' }),
              );
            }
          }
        }
        typeSelect.addEventListener('change', renderTypeFields);
        renderTypeFields();

        const modal = openModal({
          title: index === null ? '添加出站' : '编辑出站',
          subtitle: '支持常见代理协议；未列出的字段可用高级 JSON 补充',
          body: h('div', { class: 'stack gap-12' },
            h('div', { class: 'form-grid' }, field('标签', tagInput, { required: true }), field('类型', typeSelect)),
            fields,
            tlsFields,
            field('高级 JSON（可选）', advanced, { hint: '深度合并到出站对象；tag/type 仍以表单为准' }),
          ),
          footer: [h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => modal.close() } }, '取消'), h('button', { class: 'btn btn-primary', attrs: { type: 'button' }, on: { click: () => saveOutbound() } }, '保存')],
          width: '620px',
        });

        function saveOutbound() {
          try {
            const tag = tagInput.value.trim();
            if (!/^[A-Za-z0-9_.-]{1,64}$/.test(tag)) throw new Error('标签只能包含字母、数字、下划线、点和短横线');
            if (tag === 'direct' || tag === 'block') throw new Error('标签 direct / block 为内置保留标签');
            if (draft.outbounds.some((o, i) => i !== index && o.tag === tag)) throw new Error('标签已存在');
            const type = typeSelect.value;
            const out = { tag, type };
            if (type !== 'direct' && type !== 'block') {
              if (!form.server) throw new Error('请填写服务器地址');
              if (!form.server_port) throw new Error('请填写端口');
              out.server = form.server;
              out.server_port = Number(form.server_port);
              const copy = ['username', 'password', 'method', 'uuid', 'flow', 'security', 'version', 'private_key', 'peer_public_key'];
              for (const key of copy) if (form[key] !== undefined && form[key] !== '') out[key] = form[key];
              if (form.tls?.enabled) out.tls = { enabled: true, server_name: form.tls.server_name || undefined, insecure: Boolean(form.tls.insecure) };
            } else if (type === 'direct') {
              if (form.inet4_bind_address) out.inet4_bind_address = form.inet4_bind_address;
              if (form.inet6_bind_address) out.inet6_bind_address = form.inet6_bind_address;
            }
            const text = advanced.value.trim();
            if (text) {
              const parsed = JSON.parse(text);
              if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('高级 JSON 必须是对象');
              Object.assign(out, parsed);
              out.tag = tag;
              out.type = type;
            }
            if (index === null) draft.outbounds.push(out);
            else draft.outbounds[index] = out;
            modal.close();
            draw();
          } catch (err) { toast('err', err.message); }
        }
      }

      function openRuleForm(index) {
        const existing = index === null ? { action: 'route', outbound: 'direct' } : JSON.parse(JSON.stringify(draft.rules[index]));
        const matchKeys = ['inbound', 'ip_version', 'ip_cidr', 'ip_is_private', 'domain_suffix', 'domain_keyword', 'domain', 'port', 'protocol'];
        const matchKeyLabels = {
          inbound: 'inbound（按入站节点分流）',
          ip_version: 'ip_version（IPv4=4 / IPv6=6 直连分流）',
          ip_cidr: 'ip_cidr（IPv4 / IPv6 网段，如 ::/0, fc00::/7）',
          ip_is_private: 'ip_is_private（私有/局域网 IPv4+IPv6）',
          domain_suffix: 'domain_suffix（域名后缀）',
          domain_keyword: 'domain_keyword（域名关键词）',
          domain: 'domain（完整域名）',
          port: 'port（目标端口）',
          protocol: 'protocol（嗅探协议，如 bittorrent）',
        };
        let matchKey = matchKeys.find((k) => existing[k] !== undefined) || 'ip_version';
        let matchValue = existing[matchKey] !== undefined ? (Array.isArray(existing[matchKey]) ? existing[matchKey].join(', ') : String(existing[matchKey])) : '';
        const action = existing.action === 'reject' ? 'reject' : (existing.outbound || 'direct');
        const keySelect = makeSelect(matchKeys.map((k) => ({ value: k, label: matchKeyLabels[k] || k })), matchKey);
        const valueInput = makeInput(matchValue, { placeholder: '多个值用英文逗号分隔；IPv6 CIDR 示例 ::/0, fc00::/7, fe80::/10' });
        const ipVersionSelect = makeSelect([
          { value: '6', label: 'IPv6（全部 IPv6 流量）' },
          { value: '4', label: 'IPv4（全部 IPv4 流量）' },
        ], String(existing.ip_version || '6'));
        const privateSelect = makeSelect([{ value: 'true', label: '匹配全部私有 IPv4 + IPv6 地址' }], 'true');
        const inboundSelect = h('select', { class: 'select' },
          ...(scopeInbounds.length
            ? scopeInbounds.map((ib) => h('option', {
              value: ib.tag,
              selected: String((Array.isArray(existing.inbound) ? existing.inbound[0] : existing.inbound) || scopeInbounds[0].tag) === ib.tag ? 'selected' : null,
            }, `${ib.remark} · ${ib.protocol} :${ib.port}${ib.nodeName ? ` [${ib.nodeName}]` : ''}${ib.enabled ? '' : '（已停用）'}`))
            : [h('option', { value: '' }, isNodeScope ? '当前节点暂无入站，请先为该节点创建入站' : '暂无入站节点，请先创建入站')]),
        );
        const valueWrap = h('div', { class: 'grow' });
        function renderValue() {
          clear(valueWrap);
          if (keySelect.value === 'inbound') valueWrap.appendChild(inboundSelect);
          else if (keySelect.value === 'ip_version') valueWrap.appendChild(ipVersionSelect);
          else if (keySelect.value === 'ip_is_private') valueWrap.appendChild(privateSelect);
          else valueWrap.appendChild(valueInput);
        }
        keySelect.addEventListener('change', renderValue);
        renderValue();
        const actionSelect = makeSelect([{ value: 'reject', label: '拒绝（reject）' }, ...[...new Set(tags)].map((t) => ({ value: t, label: `路由到 ${t}${t === 'direct' ? '（节点直连）' : ''}` }))], action);
        const modal = openModal({
          title: index === null ? '添加出入站与路由规则' : '编辑路由规则',
          subtitle: '规则下发至各节点本地 sing-box 内核执行，不经过控制面中转',
          body: h('div', { class: 'stack gap-12' },
            h('div', { class: 'form-grid' },
              field('匹配字段', keySelect),
              field('匹配值', valueWrap, { hint: '支持 IPv4/IPv6 CIDR、按 IPv6 协议栈分流、按入站节点分流或按域名分流' }),
            ),
            field('动作', actionSelect),
          ),
          footer: [h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => modal.close() } }, '取消'), h('button', { class: 'btn btn-primary', attrs: { type: 'button' }, on: { click: () => saveRule() } }, '保存')],
          width: '600px',
        });
        function saveRule() {
          try {
            const rule = {};
            if (keySelect.value === 'inbound') {
              if (!inboundSelect.value) throw new Error('请先创建入站节点');
              rule.inbound = inboundSelect.value;
            } else if (keySelect.value === 'ip_version') {
              rule.ip_version = Number(ipVersionSelect.value);
            } else if (keySelect.value === 'ip_is_private') {
              rule.ip_is_private = true;
            } else {
              const values = valueInput.value.split(',').map((v) => v.trim()).filter(Boolean);
              if (!values.length) throw new Error('请填写匹配值');
              rule[keySelect.value] = keySelect.value === 'port' ? values.map(Number) : values;
            }
            if (actionSelect.value === 'reject') rule.action = 'reject';
            else { rule.action = 'route'; rule.outbound = actionSelect.value; }
            if (index === null) draft.rules.push(rule); else draft.rules[index] = rule;
            modal.close();
            draw();
          } catch (err) { toast('err', err.message); }
        }
      }

      const addOutbound = h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' } }, svgIcon(icon('plus', 14)), '添加出站');
      addOutbound.addEventListener('click', () => openOutboundForm(null));
      const addRule = h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' } }, svgIcon(icon('plus', 14)), '添加规则');
      addRule.addEventListener('click', () => openRuleForm(null));
      const saveBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, '保存并下发至节点');
      saveBtn.addEventListener('click', async () => {
        saveBtn.disabled = true;
        try {
          await saveSettings({ routing: routingDraft }, isNodeScope ? `节点「${activeNode?.name || routingScope}」路由规则已保存并下发` : '全局出站与路由规则已保存并下发');
          routingDraft = null;
          draw();
        } catch (err) { toast('err', err.message); }
        finally { saveBtn.disabled = false; }
      });
      const resetBtn = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, '放弃修改');
      resetBtn.addEventListener('click', () => { routingDraft = null; draw(); });

      const directIpOptions = [
        { value: '', label: '不绑定（系统默认）' },
        ...networkIps.map((x) => ({ value: x.address, label: `${x.address} · ${x.interface}` })),
        ...(draft.direct.inet4 && !networkIps.some((x) => x.address === draft.direct.inet4) ? [{ value: draft.direct.inet4, label: `当前：${draft.direct.inet4}` }] : []),
      ];
      const directIpSelect = makeSelect(directIpOptions, draft.direct.inet4 || '');
      directIpSelect.addEventListener('change', () => { draft.direct.inet4 = directIpSelect.value; });
      const directIp6 = makeInput(draft.direct.inet6 || '', { placeholder: activeNode?.metrics?.ipv6 ? `节点探测：${activeNode.metrics.ipv6}` : '可选，例如 2001:db8::1' });
      directIp6.addEventListener('input', () => { draft.direct.inet6 = directIp6.value.trim(); });
      const directStrategy = makeSelect([
        { value: '', label: '默认（跟随系统双栈）' },
        { value: 'prefer_ipv6', label: 'prefer_ipv6（优先 IPv6 直连）' },
        { value: 'prefer_ipv4', label: 'prefer_ipv4（优先 IPv4 直连）' },
        { value: 'as_is', label: 'as_is（保持原样）' },
        { value: 'ipv4_only', label: 'ipv4_only（仅 IPv4）' },
        { value: 'ipv6_only', label: 'ipv6_only（仅 IPv6）' },
      ], draft.direct.domainStrategy || '');
      directStrategy.addEventListener('change', () => { draft.direct.domainStrategy = directStrategy.value; });

      const quickIpv6Direct = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, '+ 一键直连全部 IPv6');
      quickIpv6Direct.addEventListener('click', () => {
        draft.rules.push({ ip_version: 6, action: 'route', outbound: 'direct' });
        draw();
      });
      const quickPrivateDirect = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, '+ 一键直连私有 IPv4/IPv6');
      quickPrivateDirect.addEventListener('click', () => {
        draft.rules.push({ ip_cidr: ['::1/128', 'fc00::/7', 'fe80::/10', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'], action: 'route', outbound: 'direct' });
        draw();
      });
      const quickRejectBt = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, '+ 一键屏蔽 BT 流量');
      quickRejectBt.addEventListener('click', () => {
        draft.rules.push({ protocol: ['bittorrent'], action: 'reject' });
        draw();
      });

      const diagWrap = h('div', { class: 'stack gap-8' });
      api(isNodeScope ? `/routing/analyze?nodeId=${encodeURIComponent(routingScope)}` : '/routing/analyze').then((diag) => {
        clear(diagWrap);
        if (!diag) return;
        if (diag.ok && (!diag.warnings || !diag.warnings.length)) {
          diagWrap.appendChild(banner('ok', '中转拓扑健康', '未检测到路由环路、过深多跳或高延迟封装问题。'));
          return;
        }
        for (const cyc of diag.cycles || []) {
          diagWrap.appendChild(banner('danger', '检测到中转环路', `环路路径：${cyc.join(' → ')}，请检查 detour 引用关系。`));
        }
        for (const w of diag.warnings || []) {
          diagWrap.appendChild(banner('warn', w.code || '中转延迟优化建议', w.message || String(w)));
        }
      }).catch(() => {});

      if (isNodeScope && !hasNodeOverride) {
        const enableNodeBtn = h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' } }, svgIcon(icon('plus', 14)), `为「${activeNode?.name || routingScope}」启用独立路由规则`);
        enableNodeBtn.addEventListener('click', () => {
          routingDraft.byNode[String(routingScope)] = cloneBlock(routingDraft);
          draw();
        });
        bodyEl.append(
          banner('info', '出入站与路由规则（仅在节点本地 sing-box 执行）', '所有出站、直连 IPv4/IPv6 策略与入站分流规则都编译下发到对应节点的本地 sing-box 执行，控制面不参与数据转发。'),
          scopeBar,
          section(`节点「${activeNode?.name || routingScope}」当前继承全局默认规则`, '启用独立规则后，可为该节点单独绑定直连源 IPv4/IPv6、中转出站和本节点的入站分流规则', h('div', { class: 'stack gap-12' },
            h('div', { class: 'row gap-8 wrap' },
              h('span', { class: 'badge info' }, `所属入站 ${scopeInbounds.length} 个`),
              activeNode?.metrics?.ipv4 ? h('span', { class: 'badge ok mono' }, `探测 IPv4: ${activeNode.metrics.ipv4}`) : null,
              activeNode?.metrics?.ipv6 ? h('span', { class: 'badge info mono' }, `探测 IPv6: ${activeNode.metrics.ipv6}`) : null,
            ),
            h('div', { class: 'row' }, enableNodeBtn),
          )),
        );
        return;
      }

      const disableNodeBtn = hasNodeOverride
        ? h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' }, style: { color: 'var(--rose)' } }, '恢复继承全局默认')
        : null;
      disableNodeBtn?.addEventListener('click', () => {
        routingDraft.byNode[String(routingScope)] = null;
        draw();
      });

      bodyEl.append(
        banner('info', '出入站与路由规则（仅在节点本地 sing-box 执行）', '这里的出站、直连 IPv4/IPv6 策略与入站分流规则会下发给对应节点的 sing-box 内核在本地执行，控制面不参与数据转发。'),
        scopeBar,
        hasNodeOverride ? h('div', { class: 'banner warn' },
          svgIcon(icon('nodes', 18)),
          h('div', { class: 'b-body' },
            h('div', { class: 'b-title' }, `正在编辑节点「${activeNode?.name || routingScope}」的独立规则`),
            h('div', null, `仅影响该节点的本地 sing-box 配置（当前节点下有 ${scopeInbounds.length} 个入站）；点击下方「保存并下发至节点」立即生效。`),
          ),
          disableNodeBtn,
        ) : null,
        diagWrap,
        section('默认出站、IPv4/IPv6 直连与中转优化', '未匹配任何规则时的出口；支持直连源 IPv4/IPv6 绑定与 IPv6 解析优先策略', h('div', { class: 'stack gap-12' },
          h('div', { class: 'form-grid' },
            field('未匹配流量', finalSelect),
            field('Direct 解析策略', directStrategy, { hint: '直连访问双栈域名时优先 IPv6 或 IPv4' }),
            field('Direct 源 IPv4', directIpSelect, { hint: '直连出站使用的源 IPv4（可选）' }),
            field('Direct 源 IPv6', directIp6, { hint: '服务器有 IPv6 时填写（可选）' }),
          ),
          switchRow('自动优化多跳中转出站（h2mux + TFO）', '对支持多路复用的中转出站自动注入 h2mux (max_connections=4, min_streams=4) 与 tcp_fast_open，大幅降低多跳转发首包延迟', draft.optimizeRelay !== false, (v) => { draft.optimizeRelay = v; }),
        )),
        section('出站列表', '添加 SOCKS、HTTP、Shadowsocks、VMess、VLESS、Trojan、Hysteria2、TUIC、AnyTLS、WireGuard 等出站', h('div', { class: 'stack gap-10' },
          draft.outbounds.length
            ? h('div', { class: 'table-wrap' }, h('table', { class: 'data' },
              h('thead', null, h('tr', null, ...['标签', '类型', '目标', ''].map((x) => h('th', { class: x === '' ? 'right' : '' }, x)))),
              h('tbody', null, ...draft.outbounds.map((ob, i) => outboundRow(ob, i))),
            ))
            : emptyState('route', '还没有自定义出站', '默认提供 direct（支持 IPv4/IPv6）与 block；自定义上游/中转出站从这里添加', null),
          h('div', { class: 'row' }, addOutbound),
        )),
        section('出入站与路由规则（支持 IPv6 直连）', '从上到下匹配，命中即停止；可按入站节点（inbound）、IPv6（ip_version=6）、IPv4/IPv6 CIDR 或域名分流', h('div', { class: 'stack gap-10' },
          draft.rules.length
            ? h('div', { class: 'table-wrap' }, h('table', { class: 'data' },
              h('thead', null, h('tr', null, ...['匹配', '动作', ''].map((x) => h('th', { class: x === '' ? 'right' : '' }, x)))),
              h('tbody', null, ...draft.rules.map((r, i) => ruleRow(r, i))),
            ))
            : emptyState('filter', '还没有路由规则', '点击下方快捷按钮一键添加 IPv6 直连规则，或点击「添加规则」按入站/域名/CIDR 精细分流', null),
          h('div', { class: 'row gap-8 wrap' }, addRule, quickIpv6Direct, quickPrivateDirect, quickRejectBt),
        )),
        h('div', { class: 'row between', style: { marginTop: '4px' } },
          h('span', { class: 'tiny faint' }, '修改只在点击「保存并应用」后生效，会短暂重载内核'),
          h('div', { class: 'row gap-8' }, resetBtn, saveBtn),
        ),
      );
    }

    function drawAdvanced() {
      const clashMode = makeSelect(
        [{ value: 'rule', label: 'rule（按规则）' }, { value: 'global', label: 'global（全局）' }, { value: 'direct', label: 'direct（直连）' }],
        settings.core.clashMode || 'rule',
      );
      const example = {
        dns: { servers: [{ type: 'tls', tag: 'dns-google', server: '8.8.8.8' }] },
        route: { rules: [{ action: 'reject', domain_suffix: ['.ads.example.com'] }] },
      };
      const ta = h('textarea', {
        class: 'textarea mono',
        style: { minHeight: '320px', fontSize: '12px' },
        attrs: { spellcheck: 'false' },
      }, JSON.stringify(settings.core.extraConfig || {}, null, 2));
      const err = h('div', { class: 'error-text hidden' });
      const formatBtn = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, '格式化');
      formatBtn.addEventListener('click', () => {
        try {
          ta.value = JSON.stringify(JSON.parse(ta.value || '{}'), null, 2);
          err.classList.add('hidden');
        } catch (e) {
          err.textContent = 'JSON 格式错误：' + e.message;
          err.classList.remove('hidden');
        }
      });
      const exampleBtn = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, '填入示例');
      exampleBtn.addEventListener('click', () => { ta.value = JSON.stringify(example, null, 2); err.classList.add('hidden'); });
      const clearBtn = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, '清空');
      clearBtn.addEventListener('click', () => { ta.value = '{}'; err.classList.add('hidden'); });

      bodyEl.append(
        banner('info', '高级根配置', '这里的 JSON 会合并到 sing-box 根配置的 dns / route / ntp / endpoints / services / certificate / http_clients 等字段。inbounds、outbounds、log、Clash API 与统计 API 由面板管理，不能被覆盖。保存时会先用 sing-box check 校验，失败不会写入。'),
        section('Clash API', '影响 Minecraft/Clash 客户端读取的连接模式；面板统计使用独立的连接接口，不受影响', h('div', { class: 'form-grid' },
          field('默认模式', clashMode),
        )),
        section('DNS / 路由 / 服务', '适合做 DNS 分流、广告拦截、自定义服务；格式必须符合当前 sing-box 版本', h('div', { class: 'stack gap-10' },
          ta,
          err,
          h('div', { class: 'row gap-6' }, formatBtn, exampleBtn, clearBtn, h('div', { class: 'spacer' }), h('span', { class: 'tiny faint' }, '合并顺序：面板生成 → 此 JSON 覆盖')),
        )),
        h('div', { class: 'row' }, h('div', { class: 'spacer' }), saveRow(async () => {
          let parsed;
          try { parsed = JSON.parse(ta.value || '{}'); } catch (e) {
            err.textContent = 'JSON 格式错误：' + e.message;
            err.classList.remove('hidden');
            throw new Error('JSON 格式错误');
          }
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('自定义配置必须是 JSON 对象');
          err.classList.add('hidden');
          await saveSettings({ core: { clashMode: clashMode.value, extraConfig: Object.keys(parsed).length ? parsed : null } });
          toast('ok', '已校验并应用高级配置');
          draw();
        })),
        section('示例与边界', '以下为当前内核可接受的写法（保存时会再次校验）', h('div', { class: 'stack gap-8' },
          h('div', { class: 'code-block' }, JSON.stringify(example, null, 2)),
          h('ul', { class: 'stack gap-6 small dim', style: { paddingLeft: '18px', listStyle: 'disc' } },
            h('li', null, 'dns.servers 需要 sing-box 1.11+ 的 typed server 写法（type/server/tag）'),
            h('li', null, 'route.rules 会与面板生成的路由规则合并，数组整体替换'),
            h('li', null, '不要在这里覆盖 inbounds / outbounds / log，面板必须管理这些字段'),
            h('li', null, '保存会触发内核重载，在线连接会短暂中断'),
          ),
        )),
      );
    }

    function drawSecurity() {
      const current = h('input', { class: 'input', attrs: { type: 'password', autocomplete: 'current-password' } });
      const next = h('input', { class: 'input', attrs: { type: 'password', autocomplete: 'new-password' } });
      const confirm = h('input', { class: 'input', attrs: { type: 'password', autocomplete: 'new-password' } });
      const pwBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, '修改密码');
      pwBtn.addEventListener('click', async () => {
        if (next.value !== confirm.value) { toast('err', '两次输入的新密码不一致'); return; }
        pwBtn.disabled = true;
        try {
          await api('/auth/password', { method: 'POST', body: { currentPassword: current.value, newPassword: next.value } });
          toast('ok', '密码已修改，其他会话已失效');
          current.value = ''; next.value = ''; confirm.value = '';
        } catch (err) { toast('err', err.message); } finally { pwBtn.disabled = false; }
      });

      const totpStatus = ctx.user?.totpEnabled;
      const totpBtn = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('shield-check', 14)), totpStatus ? '关闭两步验证' : '启用两步验证');
      totpBtn.addEventListener('click', () => openTotpFlow(() => draw()));

      const tokenBox = h('div');
      const tokenName = h('input', { class: 'input', attrs: { placeholder: '例如：自动化脚本', maxlength: '40' }, style: { maxWidth: '240px' } });
      const createToken = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('plus', 14)), '创建 Token');
      createToken.addEventListener('click', async () => {
        if (!tokenName.value.trim()) { toast('err', '请填写 Token 名称'); return; }
        createToken.disabled = true;
        try {
          const res = await api('/tokens', { method: 'POST', body: { name: tokenName.value.trim() } });
          tokenName.value = '';
          const modal = openModal({
            title: 'API Token 已创建',
            subtitle: 'Token 只显示这一次，请立即保存',
            body: h('div', { class: 'stack' },
              h('div', { class: 'banner warn' }, svgIcon(icon('alert-triangle', 18)), h('div', { class: 'b-body' }, '拥有此 Token 即可调用面板 API，请像密码一样保管。')),
              h('div', { class: 'link-value' }, h('code', null, res.token), copyButton(res.token, 'Token 已复制')),
              h('div', { class: 'hint' }, '使用方式：Authorization: Bearer <token>'),
            ),
            width: '520px',
          });
          void modal;
          await loadTokens();
        } catch (err) { toast('err', err.message); } finally { createToken.disabled = false; }
      });

      async function loadTokens() {
        try {
          tokens = await api('/tokens');
          clear(tokenBox);
          if (!tokens.length) {
            tokenBox.appendChild(emptyState('key', '还没有 API Token', '为自动化脚本创建只读或管理令牌'));
          } else {
            const table = h('table', { class: 'data' },
              h('thead', null, h('tr', null, ...['名称', '前缀', '创建时间', '最近使用', ''].map((x) => h('th', null, x)))),
              h('tbody', null, ...tokens.map((t) => {
                const del = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '删除' } }, svgIcon(icon('trash', 15)));
                del.addEventListener('click', async () => {
                  if (!(await confirmDialog({ title: '删除 Token', message: `删除「${t.name}」后使用它的脚本会立即失效。`, confirmText: '删除', danger: true }))) return;
                  try { await api(`/tokens/${t.id}`, { method: 'DELETE' }); toast('ok', 'Token 已删除'); loadTokens(); } catch (err) { toast('err', err.message); }
                });
                return h('tr', null,
                  h('td', null, h('div', { class: 'cell-main' }, t.name)),
                  h('td', null, h('code', { class: 'mono tiny faint' }, `${t.prefix}…`)),
                  h('td', null, h('span', { class: 'tiny faint' }, dateTime(t.createdAt))),
                  h('td', null, h('span', { class: 'tiny faint' }, t.lastUsedAt ? relTime(t.lastUsedAt) : '从未使用')),
                  h('td', null, h('div', { class: 'row-actions' }, del)),
                );
              })),
            );
            tokenBox.appendChild(h('div', { class: 'table-wrap' }, table));
          }
        } catch (err) { toast('err', err.message); }
      }
      loadTokens();

      const rateLimitInput = makeInput(settings.security.loginRateLimit, { type: 'number', attrs: { min: '3', max: '100' } });
      bodyEl.append(
        section('管理员密码', '修改后其他设备上的登录会话将立即失效', h('div', { class: 'form-grid' },
          field('当前密码', current),
          field('新密码', next, { hint: '至少 8 位' }),
          field('确认新密码', confirm),
        ), pwBtn),
        section('两步验证（TOTP）', '使用身份验证器应用生成动态验证码，防止密码泄露', h('div', { class: 'row between' },
          h('div', null, h('span', { class: `badge ${totpStatus ? 'ok' : ''}` }, totpStatus ? '已启用' : '未启用'), h('div', { class: 'tiny faint', style: { marginTop: '6px' } }, totpStatus ? '登录时需要输入 6 位动态验证码' : '强烈建议开启，支持 Google Authenticator 等应用')),
          totpBtn,
        )),
        section('登录保护', '限制暴力破解尝试；同时存在按 IP 的总量限制', h('div', { class: 'form-grid' },
          field('10 分钟尝试上限', rateLimitInput, { hint: '按 IP + 用户名计数，默认 8 次' }),
        ), saveRow(async () => {
          const value = Number(rateLimitInput.value);
          if (!Number.isInteger(value) || value < 3 || value > 100) throw new Error('登录尝试上限需在 3-100 之间');
          await saveSettings({ security: { loginRateLimit: value } });
        }, '保存登录限制')),
        section('API Token', '用于自动化脚本或第三方集成；Token 拥有与管理员相同的 API 权限', h('div', { class: 'stack' },
          h('div', { class: 'row gap-8' }, tokenName, createToken),
          tokenBox,
        )),
      );
    }

    async function openTotpFlow(after) {
      const enabled = ctx.user?.totpEnabled;
      if (enabled) {
        const password = h('input', { class: 'input', attrs: { type: 'password', placeholder: '登录密码' } });
        const code = h('input', { class: 'input mono', attrs: { placeholder: '6 位验证码', maxlength: '6' } });
        const modal = openModal({
          title: '关闭两步验证',
          subtitle: '需要验证密码与动态验证码',
          body: h('div', { class: 'stack' }, field('密码', password), field('验证码', code)),
          footer: [h('button', { class: 'btn btn-ghost', attrs: { type: 'button', on: { click: () => modal.close() } } }, '取消'),
            h('button', { class: 'btn btn-danger', attrs: { type: 'button', on: { click: async () => {
              try {
                await api('/auth/totp/disable', { method: 'POST', body: { password: password.value, code: code.value.trim() } });
                ctx.user.totpEnabled = false;
                toast('ok', '已关闭两步验证');
                modal.close();
                after?.();
              } catch (err) { toast('err', err.message); }
            } } } }, '关闭')],
          width: '440px',
        });
        return;
      }
      let setup;
      try { setup = await api('/auth/totp/setup', { method: 'POST' }); } catch (err) { toast('err', err.message); return; }
      const code = h('input', { class: 'input mono', attrs: { placeholder: '输入应用中的 6 位验证码', maxlength: '6' } });
      const modal = openModal({
        title: '启用两步验证',
        subtitle: '扫描二维码并输入验证码完成绑定',
        body: h('div', { class: 'stack gap-14' },
          h('div', { class: 'inline-media' },
            (() => { const b = h('div', { class: 'qr-box' }); b.innerHTML = qrSvg(setup.otpauth); return b; })(),
            h('div', { class: 'stack gap-8' },
              h('div', { class: 'tiny dim' }, '使用 Google Authenticator / 1Password / Microsoft Authenticator 扫描'),
              h('div', { class: 'link-value' }, h('code', null, setup.secret), copyButton(setup.secret, '密钥已复制')),
            ),
          ),
          field('动态验证码', code),
        ),
        footer: [h('button', { class: 'btn btn-ghost', attrs: { type: 'button', on: { click: () => modal.close() } } }, '取消'),
          h('button', { class: 'btn btn-primary', attrs: { type: 'button', on: { click: async () => {
            try {
              await api('/auth/totp/enable', { method: 'POST', body: { code: code.value.trim() } });
              ctx.user.totpEnabled = true;
              toast('ok', '两步验证已启用');
              modal.close();
              after?.();
            } catch (err) { toast('err', err.message); }
          } } } }, '启用')],
        width: '520px',
      });
    }

    function drawBackup() {
      const exportBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, svgIcon(icon('download', 15)), '导出备份');
      exportBtn.addEventListener('click', async () => {
        exportBtn.disabled = true;
        try { await download('/backup', `orbit-backup-${new Date().toISOString().slice(0, 10)}.json`); toast('ok', '备份已开始下载'); }
        catch (err) { toast('err', err.message); } finally { exportBtn.disabled = false; }
      });
      const fileInput = h('input', { attrs: { type: 'file', accept: 'application/json,.json' }, style: { display: 'none' } });
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file) return;
        try {
          const text = await file.text();
          const payload = JSON.parse(text);
          const ok = await confirmDialog({
            title: '恢复备份',
            message: `将用备份中的 ${payload.inbounds?.length || 0} 个入站、${payload.clients?.length || 0} 个客户端覆盖当前配置，现有入站和客户端将被删除。确定继续吗？`,
            confirmText: '恢复',
            danger: true,
          });
          if (!ok) { fileInput.value = ''; return; }
          await api('/restore', { method: 'POST', body: payload });
          toast('ok', '备份已恢复，页面即将刷新');
          setTimeout(() => location.reload(), 1200);
        } catch (err) {
          toast('err', err.message);
        } finally {
          fileInput.value = '';
        }
      });
      const importBtn = h('button', { class: 'btn', attrs: { type: 'button' } }, svgIcon(icon('upload', 15)), '导入备份');
      importBtn.addEventListener('click', () => fileInput.click());
      bodyEl.append(
        banner('warn', '备份包含敏感信息', '备份文件包含管理员密码哈希、TOTP 密钥、Reality 私钥与客户端凭证，请使用加密通道传输并妥善保管。'),
        section('导出', '下载包含入站、客户端、设置与流量历史的 JSON 备份', h('div', { class: 'row' }, exportBtn)),
        section('恢复', '恢复会覆盖现有入站与客户端配置，操作前建议先导出当前备份', h('div', { class: 'row gap-8' }, importBtn, fileInput)),
        section('数据存储', '所有数据保存在面板数据目录的 SQLite 数据库中', h('dl', { class: 'kv' },
          h('dt', null, '数据库'), h('dd', { class: 'mono' }, 'orbit.db (WAL)'),
          h('dt', null, '内核配置'), h('dd', { class: 'mono' }, 'core/config.json'),
          h('dt', null, '内核二进制'), h('dd', { class: 'mono' }, coreInfo.core?.binary || 'data/bin/sing-box'),
          h('dt', null, '每日备份'), h('dd', null, '建议使用 cron 定期执行 orbit backup'),
        )),
      );
    }

    function drawAbout() {
      const protocols = Object.entries(ctx.meta?.protocols || {});
      bodyEl.append(
        section('Orbit Panel', 'sing-box 驱动的自托管多节点 VPN 控制面', h('div', { class: 'grid cols-2', style: { gap: '16px' } },
          h('dl', { class: 'kv' },
            h('dt', null, '面板版本'), h('dd', null, `v${ctx.meta?.version || '2.0.0'}`),
            h('dt', null, '运行模式'), h('dd', null, '自托管 Node.js 控制面 + 多节点 Agent'),
            h('dt', null, 'sing-box'), h('dd', null, coreInfo.core?.version || '未安装'),
            h('dt', null, 'Node.js'), h('dd', null, systemInfo?.node || '—'),
          ),
          h('dl', { class: 'kv' },
            h('dt', null, '数据存储'), h('dd', null, 'SQLite (node:sqlite WAL)'),
            h('dt', null, '前端'), h('dd', null, '原生 ES Modules · 深浅双主题 · 零构建'),
            h('dt', null, '订阅引擎'), h('dd', null, 'UA 智能适配 + 浏览器订阅详情页 + IPv4/IPv6 双栈'),
            h('dt', null, '统计'), h('dd', null, coreInfo.core?.features?.v2rayApi ? 'V2Ray gRPC 持久连接池 + Agent 幂等上报' : 'Clash API 自适应轮询 + Agent 幂等上报'),
          ),
        )),
        section('协议支持', '由 sing-box 内核提供，面板负责配置与订阅生成', h('div', { class: 'inline-list' },
          ...protocols.map(([key, p]) => h('span', { class: `protocol-chip tone-${p.tone}` }, h('span', { class: 'pdot' }), p.label)),
        )),
        section('参考项目', '面板的数据模型与协议矩阵参考了这些优秀项目', h('div', { class: 'stack gap-8' },
          h('a', { attrs: { href: 'https://github.com/MHSanaei/3x-ui', target: '_blank', rel: 'noreferrer' } }, 'MHSanaei/3x-ui — Xray 多协议面板'),
          h('a', { attrs: { href: 'https://github.com/SagerNet/sing-box', target: '_blank', rel: 'noreferrer' } }, 'SagerNet/sing-box — 通用代理平台'),
        )),
        section('安全建议', '部署到公网前请确认', h('ul', { class: 'stack gap-6 small dim', style: { paddingLeft: '18px', listStyle: 'disc' } },
          h('li', null, '面板通过 HTTPS 暴露，或仅监听 127.0.0.1 并由 Nginx 反向代理'),
          h('li', null, '使用强密码并开启两步验证'),
          h('li', null, '订阅路径包含随机令牌，不要公开分享管理地址'),
          h('li', null, '定期备份数据库与 Reality 密钥'),
        )),
      );
    }

    function draw() {
      clear(bodyEl);
      if (active === 'general') drawGeneral();
      else if (active === 'sub') drawSub();
      else if (active === 'dns') drawDns();
      else if (active === 'traffic') drawTraffic();
      else if (active === 'core') drawCore();
      else if (active === 'routing') drawRouting();
      else if (active === 'advanced') drawAdvanced();
      else if (active === 'security') drawSecurity();
      else if (active === 'backup') drawBackup();
      else drawAbout();
    }

    draw();
    ctx.setPage({
      title: '系统设置',
      eyebrow: 'SETTINGS',
      actions: [
        h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button', on: { click: () => ctx.navigate('logs') } } }, svgIcon(icon('terminal', 14)), '日志'),
      ],
    });

    return {
      el: h('div', { class: 'view' },
        h('div', { class: 'card' }, h('div', { class: 'card-body' }, tabsEl, bodyEl)),
      ),
      destroy() {
        for (const t of timers) clearInterval(t);
      },
    };
  },
};

function withTimeout(promise, ms) {
  return Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error('请求超时')), ms))]);
}

void withTimeout;
void openDrawer;
void emptyState;
void store;
