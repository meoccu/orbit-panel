import { h, svgIcon, clear } from '../dom.js';
import { icon } from '../icons.js';
import { api } from '../api.js';
import { bytes, duration, rate, relTime, protocolChip, toneOf, labelOf } from '../format.js';
import { trafficChart, renderSpark } from '../chart.js';
import { emptyState, spinner } from '../components.js';
import { store } from '../store.js';

function statCard({ iconName, label, value, meta, sparkId, color = '#22d3ee' }) {
  return h('div', { class: 'card stat' },
    h('div', { class: 'corner-glow' }),
    h('div', { class: 'row between' },
      h('div', { class: 'stat-icon' }, svgIcon(icon(iconName, 19))),
      h('span', { class: 'spark', id: sparkId }),
    ),
    h('div', { class: 'stat-label' }, label),
    h('div', { class: 'stat-value', id: `${sparkId}-value` }, value),
    h('div', { class: 'stat-meta', id: `${sparkId}-meta` }, meta),
  );
  void color;
}

export default {
  async render(ctx) {
    let data = await api('/dashboard');
    ctx.setCoreStatus(data.core);
    ctx.refreshCounts({ inbounds: data.totals.inbounds, clients: data.totals.clients });

    const statGrid = h('div', { class: 'grid cols-4' },
      statCard({ iconName: 'activity', label: '总流量', value: bytes(data.totals.totalUsed), meta: `↓ ${bytes(data.totals.down)} · ↑ ${bytes(data.totals.up)}`, sparkId: 'sparkTraffic', color: '#22d3ee' }),
      statCard({ iconName: 'wifi', label: '在线用户', value: String(data.totals.online), meta: `实时连接 ${data.connections.length} 个`, sparkId: 'sparkOnline', color: '#34d399' }),
      statCard({ iconName: 'server', label: '入站节点', value: String(data.totals.inbounds), meta: `启用 ${data.totals.enabledInbounds} 个`, sparkId: 'sparkInbound', color: '#8b5cf6' }),
      statCard({ iconName: 'users', label: '客户端', value: String(data.totals.clients), meta: `${data.totals.activeClients} 个可用 · 配额 ${bytes(data.totals.quotaAllocated)}`, sparkId: 'sparkClient', color: '#60a5fa' }),
    );

    const chartEl = h('div', { class: 'chart' });
    const trafficSub = h('div', { class: 'card-sub' });
    const chartCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'grow' },
          h('div', { class: 'card-title' }, svgIcon(icon('activity', 17)), '流量趋势'),
          trafficSub,
        ),
        h('div', { class: 'chart-legend hide-sm' },
          h('span', null, h('i', { class: 'legend-dot', style: { background: '#22d3ee' } }), '下行'),
          h('span', null, h('i', { class: 'legend-dot', style: { background: '#8b5cf6' } }), '上行'),
        ),
      ),
      h('div', { class: 'card-body' }, chartEl),
    );

    const coreDot = h('span', { class: 'core-dot' });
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
          h('div', { class: 'card-sub' }, 'sing-box 服务进程'),
        ),
        h('span', { class: 'dot ok', id: 'coreDotLive' }),
      ),
      h('div', { class: 'card-body stack gap-14' },
        h('div', { class: 'inline-media' },
          h('div', { class: 'core-orb' }, h('div', { class: 'ring' }), h('div', { class: 'ring r2' }), h('div', { class: 'ring r3' }), coreDot),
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
    const onlineCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'grow' }, h('div', { class: 'card-title' }, svgIcon(icon('wifi', 17)), '在线用户'), h('div', { class: 'card-sub' }, '来自 sing-box 实时统计')),
        h('span', { class: 'badge ok', id: 'onlineBadge' }, '0 在线'),
      ),
      h('div', { class: 'card-body', style: { paddingTop: '8px' } }, onlineBody),
    );

    const sysBody = h('div', { class: 'stack gap-14' });
    const sysCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'grow' }, h('div', { class: 'card-title' }, svgIcon(icon('cpu', 17)), '系统资源'), h('div', { class: 'card-sub', id: 'sysHost' }, '')),
      ),
      h('div', { class: 'card-body' }, sysBody),
    );

    const connBody = h('div');
    const connCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'grow' }, h('div', { class: 'card-title' }, svgIcon(icon('route', 17)), '实时连接'), h('div', { class: 'card-sub' }, '最近的活跃会话')),
        h('span', { class: 'badge', id: 'connBadge' }, '0'),
      ),
      h('div', { class: 'card-body', style: { paddingTop: '8px' } }, connBody),
    );

    const inboundBody = h('div', { class: 'stack gap-8' });
    const inboundCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'grow' }, h('div', { class: 'card-title' }, svgIcon(icon('server', 17)), '入站概览'), h('div', { class: 'card-sub' }, '端口与在线情况')),
        h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' }, on: { click: () => ctx.navigate('inbounds') } }, '全部', svgIcon(icon('chevron-right', 14))),
      ),
      h('div', { class: 'card-body' }, inboundBody),
    );

    const view = h('div', { class: 'view' },
      statGrid,
      h('div', { class: 'grid dash-main', style: { marginTop: '18px' } }, chartCard, coreCard),
      h('div', { class: 'grid cols-2', style: { marginTop: '18px' } }, onlineCard, sysCard),
      h('div', { class: 'grid cols-2', style: { marginTop: '18px' } }, connCard, inboundCard),
    );

    const refreshBtn = h('button', { class: 'btn btn-sm', attrs: { type: 'button', title: '刷新' } }, svgIcon(icon('refresh', 14)), '刷新');
    refreshBtn.addEventListener('click', () => load(true));
    ctx.setPage({
      title: '概览',
      eyebrow: 'OVERVIEW',
      actions: [
        h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button', on: { click: () => ctx.navigate('logs') } } }, svgIcon(icon('terminal', 14)), h('span', { class: 'btn-label' }, '日志')),
        h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button', on: { click: () => ctx.navigate('inbounds') } } }, svgIcon(icon('plus', 15)), h('span', { class: 'btn-label' }, '新增入站')),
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

      trafficSub.textContent = `近 30 天 · 实时 ↓ ${rate(d.rates.down)} ↑ ${rate(d.rates.up)}`;
      const seriesKey = JSON.stringify(d.series);
      if (seriesKey !== lastSeriesKey) {
        trafficChart(chartEl, d.series, { height: 246 });
        lastSeriesKey = seriesKey;
      }
      renderSpark(view.querySelector('#sparkTraffic'), (d.rateHistory || []).map((x) => x.down), '#22d3ee');
      renderSpark(view.querySelector('#sparkOnline'), (d.rateHistory || []).map((x) => x.up + x.down), '#34d399');
      renderSpark(view.querySelector('#sparkInbound'), d.series.map((x) => x.up), '#8b5cf6');
      renderSpark(view.querySelector('#sparkClient'), d.series.map((x) => x.down), '#60a5fa');

      // core
      const coreState = d.core.state;
      coreDot.className = 'core-dot';
      coreDot.classList.add(coreState === 'running' ? 'ok' : coreState === 'error' || coreState === 'missing' ? 'err' : '');
      const stateLabels = { running: '运行中', stopped: '已停止', starting: '启动中', stopping: '停止中', error: '异常', missing: '未安装' };
      coreStateText.textContent = stateLabels[coreState] || coreState;
      coreStateText.style.color = coreState === 'running' ? 'var(--emerald)' : coreState === 'error' ? 'var(--rose)' : 'var(--text)';
      coreSub.textContent = d.core.version ? `sing-box ${d.core.version}` : '尚未安装内核';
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
        coreWarn.appendChild(h('div', { class: 'banner warn' }, svgIcon(icon('alert-triangle', 18)), h('div', { class: 'b-body' }, '未安装 sing-box 内核，请前往「系统设置 → 内核」安装。')));
      } else if (d.config?.skipped?.length) {
        coreWarn.appendChild(h('div', { class: 'banner warn' }, svgIcon(icon('alert-triangle', 18)),
          h('div', { class: 'b-body' }, `${d.config.skipped.length} 个入站未生效：${d.config.skipped.map((s) => s.reason).filter((v, i, a) => a.indexOf(v) === i).join('、')}`)));
      } else if (d.core.lastError) {
        coreWarn.appendChild(h('div', { class: 'banner danger' }, svgIcon(icon('alert-triangle', 18)), h('div', { class: 'b-body' }, d.core.lastError)));
      }

      // online
      const onlineBadge = view.querySelector('#onlineBadge');
      onlineBadge.textContent = `${d.totals.online} 在线`;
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
      const connBadge = view.querySelector('#connBadge');
      connBadge.textContent = String(d.connections.length);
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
          sysBody.appendChild(h('div', null,
            h('div', { class: 'row between tiny faint', style: { marginBottom: '5px' } }, h('span', null, b.label), h('span', { class: 'num' }, b.extra)),
            h('div', { class: `progress ${b.percent > 88 ? 'danger' : b.percent > 70 ? 'warn' : ''}` }, h('i', { style: { width: `${Math.min(100, b.percent)}%` } })),
          ));
        }
        sysBody.appendChild(h('div', { class: 'divider' }));
        const remoteNodes = (d.nodes || []).filter((n) => !n.isLocal);
        const remoteOnline = remoteNodes.filter((n) => (n.effectiveStatus || n.status) === 'online').length;
        sysBody.appendChild(h('dl', { class: 'kv' },
          h('dt', null, '系统'), h('dd', null, `${d.system.platform} ${d.system.release}`),
          h('dt', null, 'CPU 核心'), h('dd', null, `${d.system.cores} · ${d.system.cpuModel || ''}`),
          h('dt', null, '面板运行'), h('dd', null, duration(d.system.panelUptime)),
          h('dt', null, 'Node.js'), h('dd', null, d.system.node),
          remoteNodes.length ? h('dt', null, '远程节点') : null,
          remoteNodes.length ? h('dd', null, `${remoteOnline} / ${remoteNodes.length} 在线`) : null,
        ));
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
        inboundBody.appendChild(emptyState('server', '还没有入站节点', '创建第一个节点，开始接受客户端连接', h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button', on: { click: () => ctx.navigate('inbounds') } }, style: { marginTop: '8px' } }, svgIcon(icon('plus', 14)), '创建入站')));
      } else {
        for (const ib of d.inbounds.slice(0, 5)) {
          const row = h('div', { class: 'mini-inbound', attrs: { role: 'button', tabindex: '0' } },
            h('span', { class: `protocol-chip tone-${toneOf(ib.protocol)}` }, h('span', { class: 'pdot' }), labelOf(ib.protocol)),
            h('div', { class: 'grow' },
              h('div', { class: 'name' }, ib.remark, ib.enabled ? null : h('span', { class: 'badge danger' }, '停用')),
              h('div', { class: 'sub' }, `:${ib.port} · ${ib.online} 在线 · ${bytes(ib.usedBytes)}`),
            ),
            ib.enabled ? h('span', { class: 'dot ok' }) : h('span', { class: 'dot' }),
          );
          row.addEventListener('click', () => ctx.navigate('inbounds'));
          inboundBody.appendChild(row);
        }
      }
    }

    async function load(silent = false) {
      try {
        data = await api('/dashboard');
        ctx.setCoreStatus(data.core);
        ctx.refreshCounts({ inbounds: data.totals.inbounds, clients: data.totals.clients });
        paint(data);
        if (!silent) ctx.toast('ok', '数据已刷新');
      } catch (err) {
        if (!silent) ctx.toast('err', err.message);
      }
    }

    paint(data);
    const timer = setInterval(() => { if (!document.hidden) load(true).catch(() => {}); }, 5000);
    return {
      el: view,
      destroy() { clearInterval(timer); },
    };
  },
};
