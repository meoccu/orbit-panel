import { h, svgIcon, clear } from '../dom.js';
import { icon } from '../icons.js';
import { api } from '../api.js';
import { bytes, duration, rate, relTime, toneOf, labelOf } from '../format.js';
import { trafficChart } from '../chart.js';
import { emptyState } from '../components.js';

function statCard({ iconName, label, value, meta, sparkId }) {
  return h('div', { class: 'stat' },
    h('div', { class: 'stat-label' }, svgIcon(icon(iconName, 16)), label),
    h('div', { class: 'stat-value', id: `${sparkId}-value` }, value),
    h('div', { class: 'stat-meta', id: `${sparkId}-meta` }, meta),
  );
}

export default {
  async render(ctx) {
    let data = await api('/dashboard');
    ctx.setCoreStatus(data.core);
    ctx.refreshCounts({ inbounds: data.totals.inbounds, clients: data.totals.clients });

    const statGrid = h('div', { class: 'summary' },
      statCard({ iconName: 'activity', label: '总流量', value: bytes(data.totals.totalUsed), meta: `↓ ${bytes(data.totals.down)} · ↑ ${bytes(data.totals.up)}`, sparkId: 'sparkTraffic' }),
      statCard({ iconName: 'wifi', label: '在线用户', value: String(data.totals.online), meta: `实时连接 ${data.connections.length} 个`, sparkId: 'sparkOnline' }),
      statCard({ iconName: 'server', label: '入站节点', value: String(data.totals.inbounds), meta: `启用 ${data.totals.enabledInbounds} 个`, sparkId: 'sparkInbound' }),
      statCard({ iconName: 'users', label: '客户端', value: String(data.totals.clients), meta: `${data.totals.activeClients} 个可用 · 配额 ${bytes(data.totals.quotaAllocated)}`, sparkId: 'sparkClient' }),
    );

    const warning = h('p', { class: 'banner warn hidden', role: 'alert', style: { marginBottom: '16px' } });
    const chartEl = h('div', { class: 'chart' });
    const trafficSub = h('div', { class: 'card-sub' });
    let range = 30;
    const period = h('div', { class: 'segmented', role: 'group', 'aria-label': '流量统计周期' });
    function drawTraffic() {
      const days = data.series.slice(-range);
      const total = days.reduce((n, day) => n + Number(day.up || 0) + Number(day.down || 0), 0);
      trafficSub.textContent = '近 ' + range + ' 天共 ' + bytes(total);
      for (const btn of period.children) {
        const selected = Number(btn.value) === range;
        btn.classList.toggle('active', selected);
        btn.setAttribute('aria-pressed', String(selected));
      }
      trafficChart(chartEl, days, { height: chartEl.clientWidth < 480 ? 178 : 212 });
      if (!total) chartEl.append(h('span', { class: 'no-traffic' }, '暂无流量记录'));
    }
    for (const days of [7, 30]) {
      period.append(h('button', { value: days, on: { click: () => { range = days; drawTraffic(); } } }, days + ' 天'));
    }
    const speed = h('div', { class: 'chart-legend', 'aria-label': '当前速率' });
    const chartCard = h('div', { class: 'card traffic' },
      h('div', { class: 'card-head' },
        h('div', { class: 'grow' },
          h('div', { class: 'card-title' }, svgIcon(icon('activity', 17)), '流量趋势'),
          trafficSub,
        ),
        period,
      ),
      h('div', { class: 'card-body' }, chartEl),
      speed,
    );

    const coreStateText = h('div', { class: 'strong', id: 'coreStateText' });
    const coreSub = h('div', { class: 'tiny faint' });
    const coreMetrics = h('div', { class: 'core-metrics' });
    const coreWarn = h('div', { class: 'stack gap-8' });
    const restartBtn = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('refresh', 14)), '重启内核');
    restartBtn.addEventListener('click', async () => {
      if (!(await ctx.confirm({ title: '重启 sing-box', message: '重启会短暂中断所有在线连接，确定继续吗？', confirmText: '重启' }))) return;
      restartBtn.disabled = true;
      try {
        await api('/core/restart', { method: 'POST' });
        ctx.toast('ok', '内核已重启');
        await load(true);
      } catch (err) {
        ctx.toast('err', err.message);
      } finally { restartBtn.disabled = false; }
    });
    const coreCard = h('div', { class: 'card core-card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'grow' },
          h('div', { class: 'card-title' }, svgIcon(icon('box', 17)), '内核状态'),
        ),
      ),
      h('div', { class: 'card-body stack gap-14' },
        h('div', { class: 'inline-media' },
          h('div', { class: 'grow' }, coreStateText, coreSub),
        ),
        coreMetrics,
        coreWarn,
        h('div', { class: 'row gap-8' }, restartBtn,
          h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' }, on: { click: () => ctx.navigate('logs') } }, svgIcon(icon('terminal', 14)), '查看日志'),
          h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' }, on: { click: () => ctx.navigate('settings', 'core') } }, svgIcon(icon('settings', 14)), '内核设置'),
        ),
      ),
    );

    const onlineBody = h('div');
    const onlineCard = h('div', { class: 'activity-body' }, onlineBody);

    const sysBody = h('div', { class: 'meters' });
    const sysInfo = h('dl', { class: 'kv' });
    const sysDetails = h('details', { class: 'system-details' }, h('summary', null, '系统详情'), sysInfo);
    const sysCard = h('div', { class: 'card resources' },
      h('div', { class: 'card-head' },
        h('div', { class: 'grow' }, h('div', { class: 'card-title' }, svgIcon(icon('cpu', 17)), '系统资源'), h('div', { class: 'card-sub', id: 'sysHost' }, '')),
      ),
      h('div', { class: 'card-body' }, sysBody, sysDetails),
    );

    const connBody = h('div');
    const connCard = h('div', { class: 'activity-body' }, connBody);

    const inboundBody = h('div', { class: 'stack gap-8' });
    const inboundCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'grow' }, h('div', { class: 'card-title' }, svgIcon(icon('server', 17)), '入站概览'), h('div', { class: 'card-sub' }, '端口与在线情况')),
        h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' }, on: { click: () => ctx.navigate('inbounds') } }, '全部', svgIcon(icon('chevron-right', 14))),
      ),
      h('div', { class: 'card-body' }, inboundBody),
    );

    const activityPicker = h('div', { class: 'segmented', role: 'group', 'aria-label': '活动列表' });
    function showActivity(index) {
      onlineCard.hidden = index !== 0;
      connCard.hidden = index !== 1;
      [...activityPicker.children].forEach((btn, i) => {
        btn.classList.toggle('active', index === i);
        btn.setAttribute('aria-pressed', String(index === i));
      });
    }
    ['在线用户', '实时连接'].forEach((label, i) => activityPicker.append(
      h('button', { on: { click: () => showActivity(i) } }, label)));
    showActivity(0);
    const activity = h('section', { class: 'activity-list' }, activityPicker, onlineCard, connCard);
    const view = h('div', { class: 'view overview' }, warning, statGrid,
      h('div', { class: 'workspace' },
        h('div', { class: 'overview-column' }, chartCard, activity),
        h('div', { class: 'overview-column' }, sysCard, coreCard, inboundCard)),
    );

    const refreshBtn = h('button', { class: 'icon-btn', attrs: { type: 'button', title: '刷新', 'aria-label': '刷新' } }, svgIcon(icon('refresh', 17)));
    refreshBtn.addEventListener('click', () => load());
    ctx.setPage({
      title: '概览',
      actions: [
        h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button', on: { click: () => ctx.navigate('inbounds', 'new') } } }, svgIcon(icon('plus', 15)), h('span', { class: 'btn-label' }, '新增入站')),
        refreshBtn,
      ],
    });

    let lastSeriesKey = '';
    function paint(d) {
      // stats
      const trafficValue = view.querySelector('#sparkTraffic-value');
      if (trafficValue) trafficValue.textContent = bytes(d.totals.totalUsed);
      const trafficMeta = view.querySelector('#sparkTraffic-meta');
      if (trafficMeta) trafficMeta.innerHTML = `↓ ${bytes(d.totals.down)} · ↑ ${bytes(d.totals.up)}`;
      const onlineValue = view.querySelector('#sparkOnline-value');
      if (onlineValue) onlineValue.textContent = String(d.totals.online);
      const onlineMeta = view.querySelector('#sparkOnline-meta');
      if (onlineMeta) onlineMeta.textContent = `实时连接 ${d.connections.length} 个`;
      const inboundValue = view.querySelector('#sparkInbound-value');
      if (inboundValue) inboundValue.textContent = String(d.totals.inbounds);
      const inboundMeta = view.querySelector('#sparkInbound-meta');
      if (inboundMeta) inboundMeta.textContent = `启用 ${d.totals.enabledInbounds} 个`;
      const clientValue = view.querySelector('#sparkClient-value');
      if (clientValue) clientValue.textContent = String(d.totals.clients);
      const clientMeta = view.querySelector('#sparkClient-meta');
      if (clientMeta) clientMeta.textContent = `${d.totals.activeClients} 个可用 · 配额 ${bytes(d.totals.quotaAllocated)}`;

      speed.replaceChildren(...[['下行', 'down', 'cyan'], ['上行', 'up', 'emerald']].map(([label, key, color]) =>
        h('span', null, h('i', { class: 'legend-dot', style: { background: 'var(--' + color + ')' } }), label + '  ' + rate(d.rates[key]))));
      const seriesKey = JSON.stringify(d.series);
      if (seriesKey !== lastSeriesKey) {
        drawTraffic();
        lastSeriesKey = seriesKey;
      }

      // core
      const coreState = d.core.binaryExists === false && d.core.state === 'stopped' ? 'missing' : d.core.state;
      const stateLabels = { running: '运行中', stopped: '已停止', starting: '启动中', stopping: '停止中', error: '异常', missing: '未安装' };
      restartBtn.hidden = coreState === 'missing';
      coreMetrics.hidden = restartBtn.hidden;
      coreStateText.textContent = stateLabels[coreState] || coreState;
      coreStateText.style.color = coreState === 'error' ? 'var(--rose)' : 'var(--text)';
      coreSub.textContent = d.core.version ? `sing-box ${d.core.version}` : '';
      clear(coreMetrics);
      const metrics = [
        ['运行时长', d.core.uptimeMs ? duration(d.core.uptimeMs) : '—'],
        ['进程 PID', d.core.pid ? String(d.core.pid) : '—'],
        ['重启次数', String(d.core.restarts ?? 0)],
        ['配置时间', d.core.configUpdatedAt ? relTime(d.core.configUpdatedAt) : '—'],
      ];
      for (const [k, v] of metrics) coreMetrics.appendChild(h('div', { class: 'metric' }, h('div', { class: 'm-k' }, k), h('div', { class: 'm-v' }, v)));
      clear(coreWarn);
      if (coreState === 'missing') {
        coreWarn.appendChild(h('div', { class: 'banner warn' }, svgIcon(icon('alert-triangle', 18)), h('div', { class: 'b-body' }, '打开内核设置，安装或选择已有内核。')));
      } else if (d.config?.skipped?.length) {
        coreWarn.appendChild(h('div', { class: 'banner warn' }, svgIcon(icon('alert-triangle', 18)),
          h('div', { class: 'b-body' }, `${d.config.skipped.length} 个入站未生效：${d.config.skipped.map((s) => s.reason).filter((v, i, a) => a.indexOf(v) === i).join('、')}`)));
      } else if (d.core.lastError) {
        coreWarn.appendChild(h('div', { class: 'banner danger' }, svgIcon(icon('alert-triangle', 18)), h('div', { class: 'b-body' }, d.core.lastError)));
      }

      // online
      const onlineBadge = activityPicker.children[0];
      onlineBadge.textContent = '在线用户 ' + d.totals.online;
      clear(onlineBody);
      if (!d.online.length) {
        onlineBody.appendChild(emptyState('wifi', '暂无在线用户', '用户建立连接后将在这里实时显示'));
      } else {
        const wrap = h('div', { class: 'table-wrap' });
        const table = h('table', { class: 'data' },
          h('thead', null, h('tr', null, ...['用户', '入站', '来源 IP', '连接', '流量', '最近活跃'].map((x) => h('th', null, x)))),
        );
        const tbody = h('tbody');
        for (const user of d.online.slice(0, 8)) {
          tbody.appendChild(h('tr', null,
            h('td', null, h('div', { class: 'cell-main' }, user.name || user.email), h('div', { class: 'cell-sub mono' }, user.email)),
            h('td', null, user.inboundId ? h('span', { class: 'badge' }, user.inboundRemark || `#${user.inboundId}`) : h('span', { class: 'faint' }, '—')),
            h('td', null, h('span', { class: 'mono' }, user.ip || '—')),
            h('td', null, h('span', { class: 'num' }, String(user.connections || 0))),
            h('td', null, h('span', { class: 'tiny dim' }, `↓ ${bytes(user.download)} / ↑ ${bytes(user.upload)}`)),
            h('td', null, h('span', { class: 'tiny faint' }, relTime(user.lastSeen))),
          ));
        }
        table.appendChild(tbody);
        wrap.appendChild(table);
        onlineBody.appendChild(wrap);
      }

      // connections
      const connBadge = activityPicker.children[1];
      connBadge.textContent = '实时连接 ' + d.connections.length;
      clear(connBody);
      if (!d.connections.length) {
        connBody.appendChild(emptyState('route', '暂无活跃连接', '连接信息每 5 秒刷新一次'));
      } else {
        const table = h('table', { class: 'data' },
          h('thead', null, h('tr', null, ...['用户', '目标', '网络', '流量', '来源'].map((x) => h('th', null, x)))),
        );
        const tbody = h('tbody');
        for (const c of d.connections) {
          tbody.appendChild(h('tr', null,
            h('td', null, h('div', { class: 'cell-main' }, c.name || c.user || '未知')),
            h('td', null, h('div', { class: 'conn-host', attrs: { title: `${c.host}:${c.destinationPort}` } }, `${c.host || c.destinationIP}:${c.destinationPort || ''}`)),
            h('td', null, h('span', { class: 'badge', style: { textTransform: 'uppercase' } }, c.network || 'tcp')),
            h('td', null, h('span', { class: 'tiny dim num' }, `↓ ${bytes(c.download)} / ↑ ${bytes(c.upload)}`)),
            h('td', null, h('span', { class: 'mono tiny faint' }, c.sourceIP || '—')),
          ));
        }
        table.appendChild(tbody);
        connBody.appendChild(h('div', { class: 'table-wrap' }, table));
      }

      // system & cluster status
      clear(sysBody);
      sysCard.hidden = !d.system;
      if (d.system) {
        view.querySelector('#sysHost').textContent = `${d.system.hostname} · ${d.system.platform}/${d.system.arch}`;
        const memPct = Math.round((d.system.memory.used / Math.max(1, d.system.memory.total)) * 100);
        const diskPct = d.system.disk ? Math.round((d.system.disk.used / Math.max(1, d.system.disk.total)) * 100) : 0;
        const bars = [
          { label: 'CPU', percent: d.system.cpuPercent, extra: `${d.system.cpuPercent}%` },
          { label: '内存', percent: memPct, extra: `${bytes(d.system.memory.used)} / ${bytes(d.system.memory.total)}` },
          { label: '磁盘', percent: diskPct, extra: d.system.disk ? `${bytes(d.system.disk.used)} / ${bytes(d.system.disk.total)}` : '—' },
        ];
        for (const b of bars) {
          const pct = Math.max(0, Math.min(100, Math.round(b.percent)));
          const known = b.extra !== '—' && Number.isFinite(pct);
          const ring = h('div', { class: 'meter-ring', 'aria-hidden': 'true' });
          const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          svg.setAttribute('viewBox', '0 0 88 88');
          for (const value of [100, known ? pct : 0]) {
            const arc = document.createElementNS(svg.namespaceURI, 'circle');
            for (const [attr, val] of Object.entries({ cx: 44, cy: 44, r: 38, pathLength: 100, 'stroke-dasharray': value + ' 100' })) arc.setAttribute(attr, val);
            svg.append(arc);
          }
          const amount = known ? pct + '%' : '—';
          ring.append(svg, h('strong', null, amount));
          sysBody.append(h('div', { class: 'meter', 'aria-label': b.label + ' ' + amount,
            style: { color: !known ? 'var(--muted)' : pct > 88 ? 'var(--rose)' : pct > 70 ? 'var(--amber)' : 'var(--cyan)' } },
            ring, h('span', null, b.label), h('small', null, b.label === 'CPU' ? d.system.cores + ' 核心' : b.extra)));
        }
        const remoteNodes = (d.nodes || []).filter((n) => !n.isLocal);
        const remoteOnline = remoteNodes.filter((n) => (n.effectiveStatus || n.status) === 'online').length;
        sysInfo.replaceChildren(
          h('dt', null, '系统'), h('dd', null, `${d.system.platform} ${d.system.release}`),
          h('dt', null, 'CPU 核心'), h('dd', null, `${d.system.cores} · ${d.system.cpuModel || ''}`),
          h('dt', null, '面板运行'), h('dd', null, duration(d.system.panelUptime)),
          remoteNodes.length ? h('dt', null, '远程节点') : null,
          remoteNodes.length ? h('dd', null, `${remoteOnline} / ${remoteNodes.length} 在线`) : null,
        );
      }
      // Surface certificate expiry & multi-hop relay warnings right in the core card
      const expiringCerts = (d.certificates || []).filter((c) => c.status === 'expiring' || c.status === 'expired');
      if (expiringCerts.length) {
        coreWarn.appendChild(h('div', { class: 'banner warn' }, svgIcon(icon('shield-check', 18)),
          h('div', { class: 'b-body' }, `${expiringCerts.length} 张证书即将到期或已过期（${expiringCerts.map((c) => c.domain).join('、')}），请前往「证书中心」更新。`)));
      }
      if (d.relayDiagnostics?.issues?.length) {
        coreWarn.appendChild(h('div', { class: 'banner info' }, svgIcon(icon('route', 18)),
          h('div', { class: 'b-body' }, `中转拓扑提示：${d.relayDiagnostics.issues[0].message}`)));
      }

      // inbounds
      clear(inboundBody);
      if (!d.inbounds.length) {
        inboundBody.appendChild(h('p', { class: 'muted' }, '暂无入站节点'));
      } else {
        for (const ib of d.inbounds.slice(0, 5)) {
          const row = h('div', { class: 'mini-inbound', attrs: { role: 'button', tabindex: '0' } },
            h('span', { class: `protocol-chip tone-${toneOf(ib.protocol)}` }, h('span', { class: 'pdot' }), labelOf(ib.protocol)),
            h('div', { class: 'grow' },
              h('div', { class: 'name' }, ib.remark, ib.enabled ? null : h('span', { class: 'badge danger' }, '停用')),
              h('div', { class: 'sub' }, `:${ib.port} · ${ib.online} 在线 · ${bytes(ib.usedBytes)}`),
            ),
          );
          row.addEventListener('click', () => ctx.navigate('inbounds', ib.id));
          row.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); row.click(); }
          });
          inboundBody.appendChild(row);
        }
      }
    }

    let disposed = false;
    async function load(silent = false) {
      if (disposed || refreshBtn.disabled) return;
      refreshBtn.disabled = true;
      try {
        data = await api('/dashboard');
        if (disposed) return;
        warning.classList.add('hidden');
        ctx.setCoreStatus(data.core);
        ctx.refreshCounts({ inbounds: data.totals.inbounds, clients: data.totals.clients });
        paint(data);
        if (!silent) ctx.toast('ok', '数据已刷新');
      } catch (err) {
        if (disposed) return;
        warning.textContent = '刷新失败，当前显示上次的数据。' + err.message;
        warning.classList.remove('hidden');
      } finally {
        refreshBtn.disabled = false;
      }
    }

    paint(data);
    let chartWidth = 0;
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width !== chartWidth) {
        chartWidth = entry.contentRect.width;
        drawTraffic();
      }
    });
    observer.observe(chartEl);
    const timer = setInterval(() => { if (!document.hidden) load(true).catch(() => {}); }, 5000);
    return {
      el: view,
      destroy() { disposed = true; observer.disconnect(); clearInterval(timer); },
    };
  },
};
