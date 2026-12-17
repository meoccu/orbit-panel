import { h, svgIcon, clear } from '../dom.js';
import { icon } from '../icons.js';
import { api } from '../api.js';
import { bytes, labelOf, shortLabel, toneOf, expireText, expireTone, dateTime, pct, relTime } from '../format.js';
import { toast, openDrawer, openModal, field, banner, emptyState, copyButton, qrBox, confirmDialog, switchEl, protocolTag } from '../components.js';
import { openClientForm, openClientShare, openBulkClientForm } from './clients.js';
import { store } from '../store.js';

const TLS_LABELS = { none: '无 TLS', tls: 'TLS 证书', acme: 'ACME 自动签发', reality: 'Reality' };

function clone(obj) { return JSON.parse(JSON.stringify(obj || {})); }

function stateFromPreset(preset, defaultNodeId = null) {
  return {
    id: null,
    nodeId: defaultNodeId,
    protocol: preset.protocol,
    remark: preset.name,
    listen: '::',
    port: preset.port,
    externalHost: '',
    externalPort: '',
    tls: clone(preset.tls || { mode: 'none' }),
    transport: clone(preset.transport || { type: 'tcp' }),
    options: clone(preset.options || {}),
    advanced: {},
  };
}

function stateFromInbound(inbound) {
  const transport = clone(inbound.transport || { type: 'tcp' });
  if (['hysteria2', 'tuic'].includes(inbound.protocol)) transport.type = 'quic';
  else if (transport.type === 'quic') transport.type = 'tcp';
  return {
    id: inbound.id,
    nodeId: inbound.nodeId || 1,
    protocol: inbound.protocol,
    remark: inbound.remark,
    listen: inbound.listen,
    port: inbound.port,
    externalHost: inbound.externalHost || '',
    externalPort: inbound.externalPort || '',
    tls: clone(inbound.tls || { mode: 'none' }),
    transport,
    options: clone(inbound.options || {}),
    advanced: clone(inbound.advanced || {}),
  };
}

function modeLabel(mode) { return TLS_LABELS[mode] || mode; }

export default {
  async render(ctx, { sub } = {}) {
    let list = [];
    let meta = ctx.meta;
    if (!meta) {
      meta = await api('/meta');
      ctx.setState({ meta });
    }
    const grid = h('div', { class: 'inbound-grid' });
    const empty = h('div');
    const resultCount = h('span', { class: 'small faint' });
    const search = h('input', { class: 'input', attrs: { placeholder: '搜索名称、端口、节点或协议…', type: 'search' } });
    const filters = { status: 'all', nodeId: 'all', q: '' };
    let nodes = [];
    try { nodes = await api('/nodes'); } catch { nodes = meta?.nodes || []; }
    ctx.refreshCounts({ nodes: nodes.length });

    const nodeSelect = h('select', { class: 'select', style: { width: '170px', display: nodes.length > 1 ? '' : 'none' } },
      h('option', { value: 'all' }, '全部服务器节点'),
      ...nodes.map((n) => h('option', { value: String(n.id) }, `${n.name}${n.region ? ` (${n.region})` : ''}`)),
    );
    nodeSelect.addEventListener('change', () => { filters.nodeId = nodeSelect.value; paint(); });

    const chips = [
      ['all', '全部'], ['ready', '运行中'], ['empty', '无可用用户'], ['disabled', '已停用'],
    ].map(([key, label]) => {
      const el = h('button', { class: key === 'all' ? 'chip active' : 'chip', attrs: { type: 'button' }, dataset: { filter: key } }, label);
      el.addEventListener('click', () => {
        filters.status = key;
        for (const c of chips) c.classList.toggle('active', c.dataset.filter === key);
        paint();
      });
      return el;
    });

    const addBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, svgIcon(icon('plus', 16)), '新增入站');
    addBtn.addEventListener('click', () => openInboundForm(ctx, { nodes, onSaved: (inbound) => { load(); openInboundDetail(ctx, inbound, load); } }));

    const toolbar = h('div', { class: 'toolbar' },
      h('div', { class: 'search' }, svgIcon(icon('search', 15)), search),
      nodeSelect,
      h('div', { class: 'row gap-6 wrap' }, ...chips),
      h('div', { class: 'spacer' }),
      resultCount,
    );

    function filtered() {
      const q = filters.q.trim().toLowerCase();
      return list.filter((ib) => {
        if (filters.status !== 'all' && ib.status !== filters.status) return false;
        if (filters.nodeId !== 'all' && String(ib.nodeId || 1) !== filters.nodeId) return false;
        if (!q) return true;
        return `${ib.remark} ${ib.nodeName || ''} ${ib.port} ${ib.protocol} ${labelOf(ib.protocol)}`.toLowerCase().includes(q);
      });
    }

    function inboundCard(ib) {
      const enabledSwitch = switchEl(ib.enabled, async (value) => {
        try {
          await api(`/inbounds/${ib.id}/toggle`, { method: 'POST', body: { enabled: value } });
          toast('ok', value ? '入站已启用' : '入站已停用');
          load();
        } catch (err) { toast('err', err.message); load(); }
      });
      const tone = toneOf(ib.protocol);
      const card = h('div', { class: `card inbound-card` },
        h('div', { class: 'inbound-top' },
          h('div', { class: `inbound-icon tone-${tone}`, style: { background: 'rgba(99,102,241,.1)', border: '1px solid rgba(99,102,241,.2)' } }, shortLabel(ib.protocol)),
          h('div', { class: 'inbound-title grow' },
            h('h3', null, ib.remark, ib.nodeName ? h('span', { class: 'badge info' }, ib.nodeName) : null, ib.enabled ? null : h('span', { class: 'badge danger' }, '停用')),
            h('div', { class: 'sub' },
              h('span', { class: `protocol-chip tone-${tone}` }, h('span', { class: 'pdot' }), labelOf(ib.protocol)),
              h('span', null, `:${ib.port}`),
              ib.tls?.mode && ib.tls.mode !== 'none' ? h('span', null, TLS_LABELS[ib.tls.mode]) : null,
            ),
          ),
          enabledSwitch,
        ),
        h('div', { class: 'inbound-stats' },
          h('div', { class: 's' }, h('div', { class: 'k' }, '客户端'), h('div', { class: 'v' }, String(ib.clients.length))),
          h('div', { class: 's' }, h('div', { class: 'k' }, '在线'), h('div', { class: 'v', style: { color: ib.onlineCount ? 'var(--emerald)' : undefined } }, String(ib.onlineCount || 0))),
          h('div', { class: 's' }, h('div', { class: 'k' }, '流量'), h('div', { class: 'v tiny', style: { fontSize: '13px' } }, bytes(ib.usedBytes))),
        ),
        ib.clients.length === 0 ? h('div', { class: 'banner warn', style: { margin: '0 16px 10px' } },
          svgIcon(icon('alert-triangle', 17)),
          h('div', { class: 'b-body' }, h('div', { class: 'b-title' }, '还没有客户端'), h('div', null, '订阅不会包含这个节点，添加一个客户端后才能生成可用订阅。')),
          h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' }, on: { click: () => openBulkClientForm({ ctx, inbounds: [ib], onSaved: () => load() }) } }, '添加客户端'),
        ) : null,
        (!ib.externalHost && !ib.nodePublicHost && !ctx.settings?.sub?.host) ? h('div', { class: 'banner danger', style: { margin: '0 16px 10px' } },
          svgIcon(icon('alert-triangle', 17)),
          h('div', { class: 'b-body' },
            h('div', { class: 'b-title' }, '所属节点尚无直连公网地址'),
            h('div', null, `节点「${ib.nodeName || '#' + ib.nodeId}」未上线且未填写公网 IP，订阅中不会生成此节点！请点「编辑」切换到已上线节点，或在节点集群填写公网 IP。`),
          ),
        ) : null,
        h('div', { class: 'inbound-foot' },
          h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' } }, svgIcon(icon('users', 14)), '管理'),
          h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button', title: '编辑' } }, svgIcon(icon('edit', 14)), '编辑'),
          h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button', title: '测试节点' } }, svgIcon(icon('activity', 14)), '测试'),
          h('div', { class: 'spacer' }),
          h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '删除' } }, svgIcon(icon('trash', 15))),
        ),
      );
      const [manageBtn, editBtn, testBtn] = card.querySelectorAll('.btn');
      const delBtn = card.querySelector('.icon-btn');
      manageBtn.addEventListener('click', () => openInboundDetail(ctx, ib, load));
      editBtn.addEventListener('click', () => openInboundForm(ctx, { inbound: ib, onSaved: () => load() }));
      testBtn.addEventListener('click', () => openNodeTest(ctx, ib));
      delBtn.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: '删除入站', message: `确定删除「${ib.remark}」吗？该入站下的 ${ib.clients.length} 个客户端也会被删除，此操作不可恢复。`, confirmText: '删除', danger: true }))) return;
        try { await api(`/inbounds/${ib.id}`, { method: 'DELETE' }); toast('ok', '入站已删除'); load(); } catch (err) { toast('err', err.message); }
      });
      return card;
    }

    function paint() {
      const items = filtered();
      resultCount.textContent = `${items.length} / ${list.length} 个节点`;
      clear(grid);
      if (!items.length) {
        clear(empty);
        empty.appendChild(emptyState('server', list.length ? '没有匹配的入站' : '还没有入站节点', list.length ? '调整筛选条件试试' : '点按“新增入站”选择协议并设置端口。'));
        grid.appendChild(empty);
        return;
      }
      for (const ib of items) grid.appendChild(inboundCard(ib));
    }

    async function load(quiet = false) {
      try {
        list = await api('/inbounds');
        ctx.refreshCounts({ inbounds: list.length });
        paint();
      } catch (err) {
        if (!quiet) toast('err', err.message);
      }
    }

    search.addEventListener('input', () => { filters.q = search.value; paint(); });
    ctx.setPage({
      title: '入站节点',
      actions: [addBtn],
    });
    await load();
    const poll = setInterval(() => {
      if (document.hidden || document.querySelector('.drawer-backdrop, .modal-backdrop')) return;
      load(true);
    }, 6000);
    return {
      el: h('div', { class: 'view' }, toolbar, grid),
      activate() {
        if (!sub) return;
        history.replaceState(null, '', '#/inbounds');
        if (sub === 'new') return addBtn.click();
        const item = list.find((ib) => String(ib.id) === sub);
        if (item) openInboundDetail(ctx, item, load);
        else toast('err', '找不到该入站，请刷新列表');
      },
      destroy() { clearInterval(poll); },
    };
  },
};

export async function openInboundDetail(ctx, inbound, onChanged) {
  let current = inbound;
  const clientsWrap = h('div', { class: 'stack gap-10' });
  const head = h('div');
  const body = h('div', { class: 'stack gap-16' });
  const addClient = h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' } }, svgIcon(icon('plus', 14)), '添加客户端');
  const editBtn = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, svgIcon(icon('edit', 14)), '编辑');
  const delBtn = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' }, style: { color: 'var(--rose)' } }, svgIcon(icon('trash', 14)), '删除');
  const configBtn = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, svgIcon(icon('file', 14)), '配置');

  const drawer = openDrawer({
    title: inbound.remark,
    subtitle: `${labelOf(inbound.protocol)} · ${inbound.listen}:${inbound.port}`,
    body,
    footer: [delBtn, h('div', { class: 'spacer' }), editBtn, addClient],
    width: '640px',
  });

  function renderHead() {
    clear(head);
    head.append(
      h('div', { class: 'row gap-8 wrap' },
        protocolTag(current.protocol),
        h('span', { class: 'badge' }, `:${current.port}`),
        current.tls?.mode && current.tls.mode !== 'none' ? h('span', { class: 'badge violet' }, TLS_LABELS[current.tls.mode]) : h('span', { class: 'badge' }, '无 TLS'),
        current.transport?.type && current.transport.type !== 'tcp' ? h('span', { class: 'badge info' }, current.transport.type.toUpperCase()) : null,
        current.enabled ? h('span', { class: 'badge ok' }, '已启用') : h('span', { class: 'badge danger' }, '已停用'),
        current.onlineCount ? h('span', { class: 'badge ok' }, `${current.onlineCount} 在线`) : null,
      ),
      h('div', { class: 'divider' }),
      h('dl', { class: 'kv' },
        current.nodeName ? h('dt', null, '所属服务器') : null,
        current.nodeName ? h('dd', null, `${current.nodeName}${current.nodeRegion ? ` (${current.nodeRegion})` : ''}`) : null,
        h('dt', null, '监听'), h('dd', null, `${current.listen}:${current.port}`),
        h('dt', null, '外部地址'), h('dd', null, current.externalHost ? `${current.externalHost}:${current.externalPort || current.port}` : '优先使用所属节点直连公网地址'),
        h('dt', null, '累计流量'), h('dd', null, bytes(current.usedBytes)),
        h('dt', null, '客户端'), h('dd', null, `${current.clients.length} 个 · ${current.activeClients} 个可用`),
        current.tls?.serverName ? h('dt', null, 'SNI') : null,
        current.tls?.serverName ? h('dd', { class: 'mono' }, current.tls.serverName) : null,
        current.tls?.mode === 'reality' ? h('dt', null, 'Reality 公钥') : null,
        current.tls?.mode === 'reality' ? h('dd', { class: 'mono' }, current.tls.reality?.publicKey || '—') : null,
        Object.keys(current.advanced || {}).length ? h('dt', null, '高级参数') : null,
        Object.keys(current.advanced || {}).length ? h('dd', null, `${Object.keys(current.advanced).length} 组覆盖 · 点击「编辑」调整`) : null,
      ),
      h('div', { class: 'row gap-8', style: { marginTop: '12px' } }, configBtn, h('div', { class: 'spacer' })),
    );
  }

  function clientRow(client) {
    const used = client.usedUp + client.usedDown;
    const quota = client.quotaBytes;
    const percent = quota ? Math.min(100, (used / quota) * 100) : 0;
    let status = h('span', { class: 'badge ok' }, '正常');
    if (!client.enabled) status = h('span', { class: 'badge danger' }, '已停用');
    else if (client.expiresAt && client.expiresAt <= Date.now()) status = h('span', { class: 'badge warn' }, '已过期');
    else if (quota && used >= quota) status = h('span', { class: 'badge warn' }, '流量超额');
    else if (client.online) status = h('span', { class: 'badge ok' }, '在线');
    const qrBtn = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '二维码 / 订阅' } }, svgIcon(icon('qr', 15)));
    const editClient = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '编辑' } }, svgIcon(icon('edit', 15)));
    const resetBtn = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '重置流量' } }, svgIcon(icon('refresh', 15)));
    const del = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '删除' } }, svgIcon(icon('trash', 15)));
    qrBtn.addEventListener('click', () => openClientShare(client.id, ctx));
    editClient.addEventListener('click', () => openClientForm({ ctx, inboundId: current.id, client, onSaved: refresh }));
    resetBtn.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: '重置流量', message: `将「${client.name}」的已用流量清零，并自动恢复因超额停用的账号。`, confirmText: '重置' }))) return;
      try { await api(`/clients/${client.id}/reset`, { method: 'POST' }); toast('ok', '流量已重置'); refresh(); } catch (err) { toast('err', err.message); }
    });
    del.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: '删除客户端', message: `确定删除「${client.name}」吗？`, confirmText: '删除', danger: true }))) return;
      try { await api(`/clients/${client.id}`, { method: 'DELETE' }); toast('ok', '客户端已删除'); refresh(); } catch (err) { toast('err', err.message); }
    });
    return h('div', { class: 'client-mini' },
      h('div', { class: 'avatar-sm' }, (client.name || 'U').slice(0, 1).toUpperCase()),
      h('div', { class: 'grow', style: { minWidth: 0 } },
        h('div', { class: 'row gap-8' }, h('span', { class: 'strong small' }, client.name), status, client.online ? h('span', { class: 'live-dot' }) : null),
        h('div', { class: 'tiny faint truncate' }, client.email),
        h('div', { class: 'traffic-cell', style: { marginTop: '6px' } },
          h('div', { class: 'nums' }, h('span', null, `${bytes(used)}${quota ? ' / ' + bytes(quota) : ''}`), h('span', null, client.expiresAt ? expireText(client.expiresAt) : '永久')),
          quota ? h('div', { class: `progress thin ${percent > 90 ? 'danger' : percent > 70 ? 'warn' : ''}` }, h('i', { style: { width: `${percent}%` } })) : null,
        ),
      ),
      h('div', { class: 'row gap-4' }, qrBtn, editClient, resetBtn, del),
    );
  }

  function renderClients() {
    clear(clientsWrap);
    if (!current.clients.length) {
      clientsWrap.appendChild(emptyState('users', '还没有客户端', '添加客户端后即可生成订阅链接和二维码'));
      return;
    }
    for (const client of current.clients) clientsWrap.appendChild(clientRow(client));
  }

  async function refresh() {
    try {
      current = await api(`/inbounds/${current.id}`);
      drawer.el.querySelector('.modal-title').textContent = current.remark;
      renderHead();
      renderClients();
      onChanged?.();
    } catch (err) {
      toast('err', err.message);
    }
  }

  addClient.addEventListener('click', () => openClientForm({ ctx, inboundId: current.id, inbound: current, onSaved: refresh }));
  editBtn.addEventListener('click', () => openInboundForm(ctx, { inbound: current, onSaved: (ib) => { current = ib; drawer.close(); onChanged?.(); setTimeout(() => openInboundDetail(ctx, ib, onChanged), 100); } }));
  configBtn.addEventListener('click', () => openConfigPreview(ctx, current));
  delBtn.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: '删除入站', message: `确定删除「${current.remark}」及其全部客户端吗？`, confirmText: '删除', danger: true }))) return;
    try {
      await api(`/inbounds/${current.id}`, { method: 'DELETE' });
      toast('ok', '入站已删除');
      drawer.close();
      onChanged?.();
    } catch (err) { toast('err', err.message); }
  });

  renderHead();
  renderClients();
  body.append(head, h('div', { class: 'divider' }), h('div', { class: 'row between' }, h('div', { class: 'card-title' }, '客户端'), h('span', { class: 'tiny faint' }, `${current.clients.length} 个`)), clientsWrap);
}

export async function openConfigPreview(ctx, inbound) {
  const modal = openModal({ title: 'sing-box 配置预览', subtitle: inbound ? `入站 ${inbound.remark}` : '完整配置（敏感字段已脱敏）', body: h('div', { class: 'stack' }, h('div', { class: 'boot-screen', style: { minHeight: '120px' } }, h('div', { class: 'orbit-loader' }, h('span'), h('span'), h('span')))), width: '760px' });
  try {
    const res = await api('/core/config');
    const cfg = inbound ? { ...res.config, inbounds: res.config.inbounds.filter((i) => i.tag === inbound.tag) } : res.config;
    const text = JSON.stringify(cfg, null, 2);
    clear(modal.bodyEl);
    modal.bodyEl.append(
      h('div', { class: 'row between' },
        h('span', { class: 'badge ' + (res.check?.ok ? 'ok' : 'danger') }, res.check?.ok ? '配置校验通过' : '配置校验失败'),
        copyButton(text, '配置已复制'),
      ),
      res.check?.ok ? null : h('div', { class: 'banner danger' }, svgIcon(icon('alert-triangle', 18)), h('div', { class: 'b-body' }, res.check?.output || '未知错误')),
      h('pre', { class: 'code-block', style: { maxHeight: '56vh', overflow: 'auto' } }, text),
      res.meta?.skipped?.length ? h('div', { class: 'banner warn' }, svgIcon(icon('alert-triangle', 18)), h('div', { class: 'b-body' }, `未生效入站：${res.meta.skipped.map((s) => `#${s.id} ${s.reason}`).join('；')}`)) : null,
    );
  } catch (err) {
    clear(modal.bodyEl);
    modal.bodyEl.appendChild(h('div', { class: 'banner danger' }, svgIcon(icon('alert-triangle', 18)), h('div', { class: 'b-body' }, err.message)));
  }
}

export async function openNodeTest(ctx, inbound) {
  const retest = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, '重新测试');
  const modal = openModal({
    title: '节点测试',
    subtitle: `${inbound.remark} · ${labelOf(inbound.protocol)} :${inbound.port}`,
    body: h('div', { class: 'boot-screen', style: { minHeight: '120px' } }, h('div', { class: 'orbit-loader' }, h('span'), h('span'), h('span'))),
    footer: [h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => modal.close() } }, '关闭'), retest],
    width: '620px',
  });
  const run = async () => {
    clear(modal.bodyEl);
    modal.bodyEl.append(h('div', { class: 'boot-screen', style: { minHeight: '120px' } }, h('div', { class: 'orbit-loader' }, h('span'), h('span'), h('span'))));
    try {
      const res = await api(`/inbounds/${inbound.id}/test`, { method: 'POST' });
      clear(modal.bodyEl);
      if (res.mode === 'agent') {
        modal.bodyEl.append(
          h('div', { class: 'stack gap-14' },
            banner(res.available ? 'ok' : 'warn', res.available ? '节点 Agent 在线' : '节点 Agent 当前离线', res.message || '已向目标服务器 Agent 派发诊断命令，结果将在节点集群命令历史中回传。'),
            h('dl', { class: 'kv' },
              h('dt', null, '目标直连地址'), h('dd', { class: 'mono' }, `${res.target?.host || '未配置'}:${res.target?.port || inbound.port}`),
              h('dt', null, '所属节点'), h('dd', null, res.node?.name || `#${inbound.nodeId || 1}`),
              h('dt', null, '节点状态'), h('dd', null, res.node?.effectiveStatus || res.node?.status || 'unknown'),
              h('dt', null, '可用客户端'), h('dd', null, String(res.activeClients ?? 0)),
              res.command?.commandId ? h('dt', null, '诊断任务 ID') : null,
              res.command?.commandId ? h('dd', { class: 'mono tiny' }, res.command.commandId) : null,
            ),
            h('div', { class: 'hint' }, '控制面不会中转 VPN 数据；实际连通性由各服务器上的 orbit-agent 直接探测并回报。'),
          ),
        );
        return;
      }
      const ms = (v) => (v?.ok ? `${v.ms} ms` : (v?.error || '失败'));
      const tone = (v) => (v?.ok ? 'ok' : 'danger');
      const tls = res.camouflage;
      modal.bodyEl.append(
        h('div', { class: 'stack gap-14' },
          banner(res.available ? 'ok' : 'warn', res.available ? '节点可用' : '节点状态异常', res.available ? '本地监听与内核状态正常' : `core=${res.core} · 本地监听=${res.tcpLocal?.ok || res.udpLocal?.listening ? '是' : '否'}`),
          h('dl', { class: 'kv' },
            h('dt', null, '目标'), h('dd', { class: 'mono' }, `${res.target.host}:${res.target.port}`),
            h('dt', null, '传输'), h('dd', null, res.transport.toUpperCase()),
            h('dt', null, 'DNS'), h('dd', null, `${ms(res.dns)}${res.dns.addresses?.length ? ` · ${res.dns.addresses.map((a) => a.address).join(', ')}` : ''}`),
            res.tcpPublic ? h('dt', null, '公网 TCP') : null,
            res.tcpPublic ? h('dd', null, h('span', { class: 'badge ' + tone(res.tcpPublic) }, ms(res.tcpPublic))) : null,
            res.tcpLocal ? h('dt', null, '本地 TCP') : null,
            res.tcpLocal ? h('dd', null, h('span', { class: 'badge ' + tone(res.tcpLocal) }, ms(res.tcpLocal))) : null,
            res.udpLocal ? h('dt', null, '本地 UDP') : null,
            res.udpLocal ? h('dd', null, res.udpLocal.listening ? h('span', { class: 'badge ok' }, '监听中') : h('span', { class: 'badge danger' }, res.udpLocal.error || '未监听')) : null,
            tls ? h('dt', null, '伪装域名 TLS') : null,
            tls ? h('dd', null, `${tls.host}:${tls.port} · ${ms(tls)}${tls.protocol ? ` · ${tls.protocol}` : ''}${tls.subject ? ` · ${tls.subject}` : ''}`) : null,
            h('dt', null, '可用客户端'), h('dd', null, String(res.activeClients)),
            h('dt', null, '检测时间'), h('dd', null, new Date(res.checkedAt).toLocaleString()),
          ),
          res.transport === 'udp' ? banner('info', 'UDP 节点说明', '服务器侧只能验证本地 UDP 监听；公网 UDP 是否可达需要客户端实际连接测试。') : null,
          h('div', { class: 'hint' }, '以上为服务器侧探测结果：公网 TCP 可能受回环/NAT 影响，仅作参考。'),
        ),
      );
    } catch (err) {
      clear(modal.bodyEl);
      modal.bodyEl.appendChild(banner('danger', '测试失败', err.message));
    }
  };
  retest.addEventListener('click', run);
  run();
}

export function openInboundForm(ctx, { inbound = null, nodes: initialNodes = null, onSaved } = {}) {
  if (!ctx.meta) {
    toast('err', '元数据尚未加载');
    return;
  }
  const meta = ctx.meta;
  const isEdit = Boolean(inbound);
  let nodes = Array.isArray(initialNodes) && initialNodes.length ? initialNodes : (meta.nodes || []);
  const pickBestNode = (list) => (
    list.find((n) => (n.effectiveStatus || n.status) === 'online' && n.publicHost)
    || list.find((n) => (n.effectiveStatus || n.status) === 'online')
    || list.find((n) => n.publicHost)
    || list[0]
  );
  const defaultNodeId = pickBestNode(nodes)?.id || 1;
  const state = inbound ? stateFromInbound(inbound) : stateFromPreset(meta.presets[0], defaultNodeId);
  let certificates = meta.certificates || [];
  const preferredCert = () => {
    const host = ctx.settings?.sub?.host || '';
    return certificates.find((c) => c.domain === host) || certificates[0] || null;
  };
  const applyCert = (cert) => {
    if (!cert) return false;
    state.tls.certMode = 'path';
    if (cert.inline || !cert.certPath) {
      state.tls.certificatePath = '';
      state.tls.keyPath = '';
      state.tls.serverName = cert.domain;
    } else {
      state.tls.certificatePath = cert.certPath;
      state.tls.keyPath = cert.keyPath;
      state.tls.serverName = cert.domain;
    }
    return true;
  };
  if (state.tls.mode === 'tls' && state.tls.certMode !== 'pem' && !state.tls.certificatePath && !state.tls.serverName) {
    applyCert(preferredCert());
  }
  if (state.tls.mode === 'acme' && !state.tls.serverName) {
    state.tls.serverName = ctx.settings?.sub?.host || certificates[0]?.domain || '';
  }
  const errBox = h('div', { class: 'hidden' });
  const body = h('div', { class: 'stack gap-16' });
  const saveBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, isEdit ? '保存修改' : '创建入站');
  const autoClientInput = h('input', { attrs: { type: 'checkbox', checked: 'checked' } });
  const drawer = openDrawer({
    title: isEdit ? '编辑入站' : '新增入站',
    subtitle: isEdit ? `${inbound.remark} · ${labelOf(inbound.protocol)}` : '选择预设或手动配置协议参数',
    body,
    footer: [h('button', { class: 'btn btn-ghost', attrs: { type: 'button', on: { click: () => drawer.close() } } }, '取消'), saveBtn],
    width: '660px',
  });

  function showError(message) {
    clear(errBox);
    errBox.className = 'banner danger';
    errBox.append(svgIcon(icon('alert-triangle', 18)), h('div', { class: 'b-body' }, message));
  }

  function textField(label, value, onChange, opts = {}) {
    const input = h('input', { class: 'input', attrs: { type: opts.type || 'text', placeholder: opts.placeholder || '', ...(opts.attrs || {}) }, value: value ?? '' });
    input.addEventListener('input', () => onChange(input.value));
    return field(label, input, { hint: opts.hint, required: opts.required });
  }

  function selectField(label, options, value, onChange, opts = {}) {
    const select = h('select', { class: 'select', attrs: { ...(opts.attrs || {}) } },
      ...options.map((o) => h('option', { value: o.value, selected: String(o.value) === String(value) }, o.label)),
    );
    select.addEventListener('change', () => onChange(select.value));
    return field(label, select, { hint: opts.hint });
  }

  // ---------------------------------------------------------- advanced params

  function advGet(path) {
    return path.split('.').reduce((obj, key) => (obj && typeof obj === 'object' ? obj[key] : undefined), state.advanced);
  }

  function advPrune(obj) {
    for (const [key, value] of Object.entries(obj)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        advPrune(value);
        if (!Object.keys(value).length) delete obj[key];
      }
    }
  }

  function advSet(path, value) {
    const keys = path.split('.');
    let node = state.advanced;
    for (let i = 0; i < keys.length - 1; i++) {
      if (!node[keys[i]] || typeof node[keys[i]] !== 'object' || Array.isArray(node[keys[i]])) node[keys[i]] = {};
      node = node[keys[i]];
    }
    const last = keys[keys.length - 1];
    if (value === undefined || value === null || value === '') delete node[last];
    else node[last] = value;
    advPrune(state.advanced);
  }

  function advCount(obj = state.advanced) {
    let count = 0;
    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object' && !Array.isArray(value)) count += advCount(value);
      else count += 1;
    }
    return count;
  }

  function advText(label, path, opts = {}) {
    const input = h('input', {
      class: `input${opts.mono ? ' mono' : ''}`,
      attrs: { type: opts.type || 'text', placeholder: opts.placeholder || '' },
      value: advGet(path) ?? '',
    });
    input.addEventListener('input', () => {
      const raw = input.value.trim();
      if (opts.type === 'number') advSet(path, raw === '' ? undefined : Number(raw));
      else advSet(path, raw);
    });
    return field(label, input, { hint: opts.hint });
  }

  function advList(label, path, opts = {}) {
    const input = h('input', { class: 'input mono', attrs: { placeholder: opts.placeholder || '' }, value: (advGet(path) || []).join(',') });
    input.addEventListener('input', () => {
      const list = input.value.split(',').map((s) => s.trim()).filter(Boolean);
      advSet(path, list.length ? list : undefined);
    });
    return field(label, input, { hint: opts.hint });
  }

  function advSelect(label, path, options, opts = {}) {
    const select = h('select', { class: 'select' },
      ...options.map((o) => h('option', { value: o.value, selected: String(advGet(path) ?? '') === String(o.value) }, o.label)),
    );
    select.addEventListener('change', () => advSet(path, select.value || undefined));
    return field(label, select, { hint: opts.hint });
  }

  function advSwitch(label, path, hint = '') {
    return h('div', { class: 'row between', style: { padding: '7px 0' } },
      h('div', null, h('div', { class: 'small strong' }, label), hint ? h('div', { class: 'tiny faint' }, hint) : null),
      switchEl(Boolean(advGet(path)), (value) => advSet(path, value || undefined)),
    );
  }

  function advGroup(title, children) {
    return h('div', { class: 'stack gap-10' },
      h('div', { class: 'nav-section', style: { padding: '0', fontSize: '10px' } }, title),
      ...children,
    );
  }

  function advancedSection() {
    const protocol = state.protocol;
    const tlsMode = state.tls.mode;
    const commonSwitches = [
      advSwitch('TCP Fast Open', 'tcp_fast_open', '减少握手往返，Linux 需内核支持'),
      advSwitch('TCP Multi Path', 'tcp_multi_path', 'MPTCP，需要内核开启'),
      advSwitch('UDP Fragment', 'udp_fragment', 'UDP 分片，一般保持开启'),
      advSwitch('地址复用（reuse_addr）', 'reuse_addr', '同端口多 socket 复用'),
    ];
    const commonFields = [
      advText('UDP 超时', 'udp_timeout', { placeholder: '5m', hint: '例如 30s / 5m' }),
      advText('TCP Keepalive', 'tcp_keep_alive', { placeholder: '5m' }),
      advText('Keepalive 间隔', 'tcp_keep_alive_interval', { placeholder: '75s' }),
    ];
    const tlsFields = [];
    if (tlsMode !== 'none') {
      tlsFields.push(
        advSelect('最低 TLS 版本', 'tls.min_version', [
          { value: '', label: '默认' }, { value: '1.0', label: '1.0' }, { value: '1.1', label: '1.1' }, { value: '1.2', label: '1.2' }, { value: '1.3', label: '1.3' },
        ]),
        advSelect('最高 TLS 版本', 'tls.max_version', [
          { value: '', label: '默认' }, { value: '1.1', label: '1.1' }, { value: '1.2', label: '1.2' }, { value: '1.3', label: '1.3' },
        ]),
        advList('Cipher Suites', 'tls.cipher_suites', { placeholder: 'TLS_AES_128_GCM_SHA256,…' }),
        advList('Curve 偏好', 'tls.curve_preferences', { placeholder: 'X25519,P256' }),
        advText('TLS 握手超时', 'tls.handshake_timeout', { placeholder: '5s' }),
      );
      if (tlsMode === 'reality') {
        tlsFields.push(advText('Reality 时间差容忍', 'tls.reality.max_time_difference', { placeholder: '1m', hint: '默认 1 分钟，客户端时钟偏差大时可放宽' }));
      }
    }
    const transportFields = [];
    if (state.transport.type === 'ws') {
      transportFields.push(
        advText('max_early_data', 'transport.max_early_data', { type: 'number', hint: '0 表示禁用 0-RTT' }),
        advText('early_data_header_name', 'transport.early_data_header_name', { placeholder: 'Sec-WebSocket-Protocol' }),
      );
    } else if (state.transport.type === 'grpc') {
      transportFields.push(
        advText('空闲超时', 'transport.idle_timeout', { placeholder: '15s' }),
        advText('Ping 超时', 'transport.ping_timeout', { placeholder: '5s' }),
        advSwitch('允许无流连接', 'transport.permit_without_stream'),
      );
    }
    const protocolFields = [];
    if (['vless', 'vmess', 'trojan'].includes(protocol)) {
      protocolFields.push(
        advSwitch('启用多路复用（Mux）', 'multiplex.enabled'),
        advSwitch('Mux 填充', 'multiplex.padding', '减少流量特征（对 mux 生效）'),
      );
    }
    if (protocol === 'hysteria2') {
      protocolFields.push(
        advSwitch('忽略客户端带宽', 'ignore_client_bandwidth', '使用服务端带宽上限'),
        advSelect('BBR 配置', 'bbr_profile', [{ value: '', label: '默认' }, { value: 'standard', label: 'standard' }, { value: 'conservative', label: 'conservative' }, { value: 'aggressive', label: 'aggressive' }]),
        advText('空闲超时', 'idle_timeout', { placeholder: '30s' }),
        advText('Keepalive 周期', 'keep_alive_period', { placeholder: '10s' }),
        advText('流接收窗口', 'stream_receive_window', { type: 'number' }),
        advText('连接接收窗口', 'connection_receive_window', { type: 'number' }),
        advText('最大并发流', 'max_concurrent_streams', { type: 'number' }),
        advText('初始包大小', 'initial_packet_size', { type: 'number' }),
        advSwitch('禁用路径 MTU 发现', 'disable_path_mtu_discovery'),
      );
    } else if (protocol === 'tuic') {
      protocolFields.push(
        advSwitch('0-RTT 握手', 'zero_rtt_handshake'),
        advText('认证超时', 'auth_timeout', { placeholder: '3s' }),
        advText('心跳', 'heartbeat', { placeholder: '10s' }),
        advText('空闲超时', 'idle_timeout', { placeholder: '30s' }),
        advText('Keepalive 周期', 'keep_alive_period', { placeholder: '10s' }),
        advText('流接收窗口', 'stream_receive_window', { type: 'number' }),
        advText('连接接收窗口', 'connection_receive_window', { type: 'number' }),
        advText('最大并发流', 'max_concurrent_streams', { type: 'number' }),
        advText('初始包大小', 'initial_packet_size', { type: 'number' }),
        advSwitch('禁用路径 MTU 发现', 'disable_path_mtu_discovery'),
      );
    } else if (protocol === 'shadowsocks') {
      const current = advGet('network');
      const value = Array.isArray(current) ? 'both' : (current || 'both');
      protocolFields.push(advSelect('网络', 'network', [{ value: 'both', label: 'TCP + UDP' }, { value: 'tcp', label: '仅 TCP' }, { value: 'udp', label: '仅 UDP' }], {
        hint: '读取时按数组处理；保存为 both 时写入 ["tcp","udp"]',
      }));
      const select = protocolFields[protocolFields.length - 1].querySelector('select');
      select.value = value;
      select.addEventListener('change', () => {
        advSet('network', select.value === 'both' ? ['tcp', 'udp'] : select.value);
      });
    } else if (protocol === 'anytls') {
      const ta = h('textarea', { class: 'textarea mono', attrs: { rows: '3', placeholder: 'stop=8\n0=30-30\n1=100-400' } }, (advGet('padding_scheme') || []).join('\n'));
      ta.addEventListener('input', () => {
        const list = ta.value.split('\n').map((s) => s.trim()).filter(Boolean);
        advSet('padding_scheme', list.length ? list : undefined);
      });
      protocolFields.push(field('Padding Scheme', ta, { hint: '每行一条 AnyTLS 填充规则' }));
    }
    const hasProtocolFields = protocolFields.length > 0;

    const jsonBtn = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('file', 14)), 'JSON 高级覆盖');
    jsonBtn.addEventListener('click', openAdvancedJson);

    return h('details', { class: 'fieldset', style: { padding: '14px 16px' } },
      h('summary', { style: { cursor: 'pointer', color: 'var(--text-dim)', fontSize: '13px', fontWeight: '600' } },
        `高级参数（内核级）${advCount() ? ` · 已覆盖 ${advCount()} 项` : ''}`),
      h('div', { class: 'stack gap-14', style: { marginTop: '14px' } },
        h('div', { class: 'row between gap-10' },
          h('div', { class: 'hint' }, '这些参数会深度合并到 sing-box 入站配置；未列出的字段请使用 JSON 覆盖。'),
          jsonBtn,
        ),
        advGroup('监听与性能', [...commonSwitches, h('div', { class: 'form-grid' }, ...commonFields)]),
        tlsFields.length ? advGroup('TLS 细节', [h('div', { class: 'form-grid' }, ...tlsFields)]) : null,
        transportFields.length ? advGroup('传输细节', [...transportFields]) : null,
        hasProtocolFields ? advGroup(`${labelOf(protocol)} 细节`, protocolFields) : null,
      ),
    );
  }

  function openAdvancedJson() {
    const ta = h('textarea', {
      class: 'textarea mono',
      style: { minHeight: '340px', fontSize: '12px' },
      attrs: { spellcheck: 'false' },
    }, JSON.stringify(state.advanced, null, 2));
    const err = h('div', { class: 'error-text hidden' });
    const apply = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, '应用覆盖');
    const format = h('button', { class: 'btn btn-ghost', attrs: { type: 'button' } }, '格式化');
    const modal = openModal({
      title: '高级参数 JSON',
      subtitle: '深度合并到生成的 sing-box 入站；type / tag / listen / listen_port / users 由面板管理',
      body: h('div', { class: 'stack gap-12' },
        banner('info', '内核级参数', '这里的字段会原样传给 sing-box。保存入站时会执行 sing-box check，非法配置不会写入数据库。'),
        h('pre', { class: 'code-block' }, `示例：
{
  "multiplex": { "enabled": true, "padding": true },
  "tls": { "min_version": "1.3", "reality": { "max_time_difference": "1m" } },
  "transport": { "max_early_data": 2048 }
}`),
        ta,
        err,
      ),
      footer: [format, h('div', { class: 'spacer' }), h('button', { class: 'btn btn-ghost', attrs: { type: 'button', on: { click: () => modal.close() } } }, '取消'), apply],
      width: '680px',
    });
    format.addEventListener('click', () => {
      try { ta.value = JSON.stringify(JSON.parse(ta.value), null, 2); err.classList.add('hidden'); }
      catch (e) { err.textContent = 'JSON 格式错误：' + e.message; err.classList.remove('hidden'); }
    });
    apply.addEventListener('click', () => {
      try {
        const obj = JSON.parse(ta.value || '{}');
        if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error('必须是一个 JSON 对象');
        for (const key of ['type', 'tag', 'listen', 'listen_port', 'users']) {
          if (obj[key] !== undefined) throw new Error(`不能覆盖 ${key}（由面板管理）`);
        }
        state.advanced = obj;
        modal.close();
        rebuild();
        toast('ok', '高级参数已更新');
      } catch (e) {
        err.textContent = e.message;
        err.classList.remove('hidden');
      }
    });
  }


  function baseSection() {
    const statusLabel = (n) => ((n.effectiveStatus || n.status) === 'online' ? '在线' : (n.effectiveStatus || n.status) === 'pending' ? '待接入' : '离线');
    const nodeOptions = nodes.length
      ? nodes.map((n) => ({
        value: String(n.id),
        label: `${n.name}${n.region ? ` (${n.region})` : ''} · ${statusLabel(n)}${n.publicHost ? ` · ${n.publicHost.split(/[,\n]/)[0].split('|')[0].trim()}` : ' · 未配置公网IP'}`,
      }))
      : [{ value: String(state.nodeId || 1), label: `默认节点 #${state.nodeId || 1}` }];
    const selectedNode = nodes.find((n) => String(n.id) === String(state.nodeId));
    const missingHostWarn = selectedNode && !selectedNode.publicHost && !state.externalHost && !ctx.settings?.sub?.host
      ? banner('warn', `节点「${selectedNode.name}」尚未配置直连公网 IP`, '建议切换到已上线的在线节点，或在下方「外部直连地址」中手动填写公网 IP/域名，否则订阅将不会包含此节点。')
      : null;
    return h('div', { class: 'fieldset' },
      h('legend', null, '基础信息'),
      missingHostWarn,
      h('div', { class: 'form-grid' },
        textField('名称', state.remark, (v) => { state.remark = v; }, { required: true, placeholder: '例如：香港·Reality' }),
        selectField('所属服务器节点', nodeOptions, String(state.nodeId || nodes[0]?.id || 1), (v) => { state.nodeId = Number(v) || 1; rebuild(); }, { hint: '客户端订阅将直连该节点的公网 IPv4/IPv6，零控制面中转延迟' }),
        selectField('协议', Object.entries(meta.protocols).map(([key, p]) => ({ value: key, label: p.label })), state.protocol, (v) => {
          if (isEdit) return;
          state.protocol = v;
          state.tls = { mode: meta.protocols[v].tlsModes.includes('none') ? 'none' : 'tls' };
          state.transport = { type: meta.protocols[v].transports[0] || 'tcp' };
          state.options = {};
          state.advanced = {};
          state.port = meta.protocols[v].defaultPort || state.port;
          rebuild();
        }, { hint: isEdit ? '编辑时不可更换协议' : '不同协议的参数会随之变化', attrs: isEdit ? { disabled: 'disabled' } : {} }),
        textField('监听地址', state.listen, (v) => { state.listen = v; }, { required: true, placeholder: ':: 或 0.0.0.0', hint: ':: 表示同时监听 IPv4 / IPv6' }),
        textField('端口', state.port, (v) => { state.port = v; }, { required: true, type: 'number', attrs: { min: '1', max: '65535' } }),
        textField('外部直连地址（可选）', state.externalHost, (v) => { state.externalHost = v; }, { placeholder: '支持逗号分隔 IPv4, IPv6 或域名', hint: '留空则优先使用所属节点的直连公网地址', attrs: { list: 'orbit-server-ips' } }),
        textField('外部端口（可选）', state.externalPort, (v) => { state.externalPort = v; }, { placeholder: String(state.port), type: 'number', hint: '端口转发或套 CDN 时填写' }),
      ),
      h('datalist', { id: 'orbit-server-ips' }, ...(meta.networkIps || []).map((x) => h('option', { value: x.address }, x.interface))),
    );
  }

  function transportSection() {
    const p = meta.protocols[state.protocol];
    if (!p.transports.some((t) => ['ws', 'grpc', 'httpupgrade'].includes(t))) return null;
    const types = p.transports.filter((t) => ['tcp', 'ws', 'grpc', 'httpupgrade'].includes(t));
    const fields = [];
    if (state.transport.type === 'ws' || state.transport.type === 'httpupgrade') {
      fields.push(textField('路径', state.transport.path || '/', (v) => { state.transport.path = v; }, { required: true, placeholder: '/orbit' }));
      fields.push(textField('Host 头（可选）', state.transport.host || '', (v) => { state.transport.host = v; }, { placeholder: 'cdn.example.com' }));
    } else if (state.transport.type === 'grpc') {
      fields.push(textField('gRPC 服务名', state.transport.serviceName || 'orbit', (v) => { state.transport.serviceName = v; }, { required: true }));
    }
    return h('div', { class: 'fieldset' },
      h('legend', null, '传输方式'),
      h('div', { class: 'form-grid' },
        selectField('类型', types.map((t) => ({ value: t, label: t === 'tcp' ? 'TCP（直连）' : t.toUpperCase() })), state.transport.type || 'tcp', (v) => {
          state.transport = { type: v };
          if (state.advanced) delete state.advanced.transport;
          if (v === 'ws' || v === 'httpupgrade') state.transport.path = '/orbit';
          if (v === 'grpc') state.transport.serviceName = 'orbit';
          rebuild();
        }),
      ),
      fields.length ? h('div', { class: 'form-grid' }, ...fields) : null,
    );
  }

  function tlsSection() {
    const p = meta.protocols[state.protocol];
    const modes = p.tlsModes;
    const fields = [];
    if (state.tls.mode === 'tls') {
      if (state.tls.certMode === 'pem') {
        const cert = h('textarea', { class: 'textarea mono', attrs: { rows: '4', placeholder: '-----BEGIN CERTIFICATE-----' }, value: state.tls.certificate || '' });
        const key = h('textarea', { class: 'textarea mono', attrs: { rows: '4', placeholder: '-----BEGIN PRIVATE KEY-----' }, value: state.tls.key || '' });
        cert.addEventListener('input', () => { state.tls.certificate = cert.value; });
        key.addEventListener('input', () => { state.tls.key = key.value; });
        fields.push(field('证书 PEM', cert), field('私钥 PEM', key));
        const genHost = h('input', { class: 'input', placeholder: '证书域名，如 node.example.com', value: state.tls.serverName || '' });
        genHost.addEventListener('input', () => { state.tls.serverName = genHost.value; });
        const genBtn = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('shield', 14)), '生成自签证书');
        genBtn.addEventListener('click', async () => {
          genBtn.disabled = true;
          try {
            const res = await api('/tools/tls-keypair', { method: 'POST', body: { host: genHost.value.trim() || 'localhost' } });
            state.tls.certificate = res.certificate;
            state.tls.key = res.key;
            toast('ok', '自签证书已生成，客户端需允许不安全证书');
            rebuild();
          } catch (err) { toast('err', err.message); }
          finally { genBtn.disabled = false; }
        });
        fields.push(h('div', { class: 'row gap-8' }, genHost, genBtn));
      } else {
        if (certificates.length) {
          const certKey = (c) => (c.inline || !c.certPath ? `inline:${c.domain}` : `path:${c.certPath}`);
          const current = certificates.find((c) => (c.certPath && c.certPath === state.tls.certificatePath) || ((c.inline || !c.certPath) && !state.tls.certificatePath && c.domain === state.tls.serverName));
          fields.push(selectField('使用证书中心 / 托管证书', [
            { value: '', label: '手动填写路径' },
            ...certificates.map((c) => ({
              value: certKey(c),
              label: `${c.domain}${c.inline ? ' [控制面托管]' : ' [本地文件]'} · 到期 ${c.notAfter ? new Date(c.notAfter).toLocaleDateString() : '—'}`,
            })),
          ], current ? certKey(current) : '', (v) => {
            if (!v) return;
            const cert = certificates.find((c) => certKey(c) === v);
            if (cert) { applyCert(cert); rebuild(); }
          }, { hint: '控制面证书中心上传的证书在向 Agent 下发配置时会自动注入 PEM，无需在每台 VPS 手动复制文件' }));
          if (current && (current.inline || !current.certPath)) {
            fields.push(h('div', { class: 'badge ok', style: { alignSelf: 'center' } }, `已绑定证书中心：${current.domain}（自动下发）`));
          }
        } else {
          fields.push(h('div', { class: 'hint' }, '未发现托管证书。可前往「证书中心」上传，或使用下方 ACME 自动签发 / 手动填写路径。'));
        }
        fields.push(textField('证书域名 / SNI', state.tls.serverName || '', (v) => { state.tls.serverName = v; }, { placeholder: 'node.example.com' }));
        fields.push(textField('证书路径（本地文件模式）', state.tls.certificatePath || '', (v) => { state.tls.certificatePath = v; }, { placeholder: '使用证书中心自动下发时可留空' }));
        fields.push(textField('私钥路径（本地文件模式）', state.tls.keyPath || '', (v) => { state.tls.keyPath = v; }, { placeholder: '使用证书中心自动下发时可留空' }));
      }
    }
    if (state.tls.mode === 'acme') {
      fields.push(textField('证书域名', state.tls.serverName || '', (v) => { state.tls.serverName = v; }, { required: true, placeholder: 'node.example.com', hint: '需要域名解析到本机，并放行 80 / 443 端口完成 ACME 校验；已有证书可直接切换到 TLS 模式使用' }));
      fields.push(textField('ACME 邮箱（可选）', state.tls.acmeEmail || '', (v) => { state.tls.acmeEmail = v; }, { placeholder: 'admin@example.com', hint: '证书到期提醒' }));
      fields.push(selectField('证书密钥类型', [
        { value: 'p256', label: 'P-256（推荐）' },
        { value: 'p384', label: 'P-384' },
        { value: 'rsa2048', label: 'RSA 2048' },
        { value: 'rsa4096', label: 'RSA 4096' },
        { value: 'ed25519', label: 'Ed25519' },
      ], state.tls.acmeKeyType || 'p256', (v) => { state.tls.acmeKeyType = v; }));
      fields.push(textField('HTTP-01 端口（可选）', state.tls.acmeAlternativeHttpPort || '', (v) => { state.tls.acmeAlternativeHttpPort = v ? Number(v) : undefined; }, { type: 'number', placeholder: '80', hint: '端口转发场景可改用其他端口' }));
      fields.push(textField('TLS-ALPN 端口（可选）', state.tls.acmeAlternativeTlsPort || '', (v) => { state.tls.acmeAlternativeTlsPort = v ? Number(v) : undefined; }, { type: 'number', placeholder: '443' }));
    }
    if (state.tls.mode === 'reality') {
      fields.push(textField('SNI（伪装域名）', state.tls.serverName || '', (v) => { state.tls.serverName = v; }, { required: true, placeholder: 'www.microsoft.com' }));
      fields.push(textField('伪装站点', state.tls.reality?.handshakeServer || '', (v) => { state.tls.reality = { ...(state.tls.reality || {}), handshakeServer: v }; }, { required: true, placeholder: 'www.microsoft.com' }));
      fields.push(textField('伪装端口', state.tls.reality?.handshakePort || 443, (v) => { state.tls.reality = { ...(state.tls.reality || {}), handshakePort: Number(v) || 443 }; }, { type: 'number' }));
      const shortId = h('input', { class: 'input mono', value: (state.tls.reality?.shortIds || []).join(',') || '', placeholder: '自动生成' });
      shortId.addEventListener('input', () => { state.tls.reality = { ...(state.tls.reality || {}), shortIds: shortId.value.split(',').map((s) => s.trim()).filter(Boolean) }; });
      fields.push(field('Short ID', shortId, { hint: '多个用英文逗号分隔，留空自动生成' }));
      const pub = h('input', { class: 'input mono', value: state.tls.reality?.publicKey || '', placeholder: '保存时自动生成' });
      pub.addEventListener('input', () => { state.tls.reality = { ...(state.tls.reality || {}), publicKey: pub.value }; });
      const genReality = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('key', 14)), '重新生成密钥');
      genReality.addEventListener('click', async () => {
        genReality.disabled = true;
        try {
          const res = await api('/tools/reality-keypair');
          state.tls.reality = { ...(state.tls.reality || {}), privateKey: res.privateKey, publicKey: res.publicKey, shortIds: state.tls.reality?.shortIds?.length ? state.tls.reality.shortIds : [Math.random().toString(16).slice(2, 10)] };
          toast('ok', 'Reality 密钥已生成');
          rebuild();
        } catch (err) { toast('err', err.message); }
        finally { genReality.disabled = false; }
      });
      fields.push(field('公钥（客户端使用）', pub), h('div', { class: 'row' }, genReality, h('span', { class: 'hint' }, '私钥与公钥配对，创建后请勿随意更换')));
    }
    fields.push(textField('ALPN（可选）', (state.tls.alpn || []).join(','), (v) => { state.tls.alpn = v.split(',').map((s) => s.trim()).filter(Boolean); }, { placeholder: 'h2,http/1.1 或 h3', hint: '留空使用默认值' }));

    return h('div', { class: 'fieldset' },
      h('legend', null, 'TLS 安全'),
      h('div', { class: 'form-grid' },
        selectField('模式', modes.map((m) => ({ value: m, label: modeLabel(m) })), state.tls.mode || 'none', (v) => {
          state.tls = { mode: v };
          if (v === 'reality') state.tls.serverName = 'www.microsoft.com';
          if (v === 'tls') applyCert(preferredCert());
          if (v === 'acme' && !state.tls.serverName) state.tls.serverName = ctx.settings?.sub?.host || certificates[0]?.domain || '';
          if (v === 'none' && state.advanced) delete state.advanced.tls;
          rebuild();
        }),
        state.tls.mode === 'tls' ? selectField('证书来源', [{ value: 'path', label: '文件路径' }, { value: 'pem', label: 'PEM 内容 / 自签' }], state.tls.certMode || 'path', (v) => { state.tls.certMode = v; rebuild(); }) : h('div'),
      ),
      fields.length ? h('div', { class: 'form-grid' }, ...fields) : null,
      state.tls.mode === 'tls' && state.tls.certMode !== 'pem' ? h('div', { class: 'hint' }, '提示：也可以切换到「PEM 内容 / 自签」直接粘贴证书或一键生成自签证书。') : null,
    );
  }

  function optionsSection() {
    const protocol = state.protocol;
    const fields = [];
    if (protocol === 'vless') {
      fields.push(selectField('Flow', (meta.protocols.vless.flows || ['']).map((f) => ({ value: f, label: f || '无（默认）' })), state.options.flow || '', (v) => { state.options.flow = v; }, { hint: 'xtls-rprx-vision 需要 Reality 或 TLS' }));
    } else if (protocol === 'shadowsocks') {
      const methods = meta.ssMethods || [];
      fields.push(selectField('加密方式', methods.map((m) => ({ value: m, label: m })), state.options.method || methods[0], (v) => {
        state.options.method = v;
        state.options.serverKey = '';
        rebuild();
      }));
      const keyInput = h('input', { class: 'input mono', value: state.options.serverKey || '', placeholder: '保存时自动生成' });
      keyInput.addEventListener('input', () => { state.options.serverKey = keyInput.value; });
      const regen = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('refresh', 14)), '重新生成');
      regen.addEventListener('click', async () => {
        try {
          const res = await api(`/tools/ss-key?method=${encodeURIComponent(state.options.method)}`);
          state.options.serverKey = res.key;
          rebuild();
          toast('ok', '服务端密钥已生成');
        } catch (err) { toast('err', err.message); }
      });
      fields.push(field('服务端密钥', h('div', { class: 'input-group' }, keyInput, regen), { hint: 'Shadowsocks 2022 多用户模式，客户端密码为「服务端密钥:用户密钥」' }));
    } else if (protocol === 'hysteria2') {
      fields.push(textField('上行带宽 Mbps', state.options.upMbps ?? 0, (v) => { state.options.upMbps = Number(v) || 0; }, { type: 'number', attrs: { min: '0' }, hint: '0 表示不限制' }));
      fields.push(textField('下行带宽 Mbps', state.options.downMbps ?? 0, (v) => { state.options.downMbps = Number(v) || 0; }, { type: 'number', attrs: { min: '0' } }));
      fields.push(textField('Salamander 混淆密码（可选）', state.options.obfs?.password || '', (v) => { state.options.obfs = v ? { type: 'salamander', password: v } : null; }, { placeholder: '留空关闭混淆' }));
      fields.push(textField('伪装站点（可选）', state.options.masquerade || '', (v) => { state.options.masquerade = v; }, { placeholder: 'https://example.com' }));
    } else if (protocol === 'tuic') {
      fields.push(selectField('拥塞控制', ['bbr', 'cubic', 'new_reno'].map((c) => ({ value: c, label: c.toUpperCase() })), state.options.congestionControl || 'bbr', (v) => { state.options.congestionControl = v; }));
    } else {
      return null;
    }
    return h('div', { class: 'fieldset' }, h('legend', null, '协议参数'), h('div', { class: 'form-grid' }, ...fields));
  }

  function presetsSection() {
    return h('div', { class: 'fieldset' },
      h('legend', null, '快速预设'),
      h('div', { class: 'preset-grid' },
        ...meta.presets.map((preset) => {
          const btn = h('button', { class: 'preset', attrs: { type: 'button' } },
            h('div', { class: 'p-name' }, h('span', { class: `protocol-chip tone-${toneOf(preset.protocol)}` }, h('span', { class: 'pdot' }), labelOf(preset.protocol)), (() => {
              const cleaned = preset.name.replace(/^.*?·\s*/, '').replace(new RegExp(`^${labelOf(preset.protocol)}\\s*`, 'i'), '').trim();
              return cleaned || preset.name;
            })()),
            h('div', { class: 'p-desc' }, preset.description),
          );
          btn.addEventListener('click', () => {
            const keepNodeId = state.nodeId;
            Object.assign(state, stateFromPreset(preset, keepNodeId));
            if (state.tls.mode === 'tls' && state.tls.certMode !== 'pem') applyCert(preferredCert());
            if (state.tls.mode === 'acme' && !state.tls.serverName) state.tls.serverName = ctx.settings?.sub?.host || certificates[0]?.domain || '';
            rebuild();
          });
          return btn;
        }),
      ),
    );
  }

  function rebuild() {
    clear(body);
    if (!isEdit) body.appendChild(presetsSection());
    body.append(baseSection(), tlsSection());
    const tr = transportSection();
    if (tr) body.appendChild(tr);
    const opt = optionsSection();
    if (opt) body.appendChild(opt);
    body.appendChild(advancedSection());
    if (!isEdit) {
      body.appendChild(h('div', { class: 'fieldset', style: { padding: '12px 14px' } },
        h('label', { class: 'row gap-8', style: { alignItems: 'center', cursor: 'pointer' } },
          autoClientInput,
          h('span', null, h('span', { class: 'small strong' }, '创建后自动生成默认客户端'), h('span', { class: 'hint', style: { marginLeft: '6px' } }, '推荐；避免节点创建后没有客户端、订阅为空')),
        ),
      ));
      body.appendChild(banner('info', '创建后还需要客户端', '如果取消自动客户端，请到「客户端与订阅」给该节点添加客户端，否则订阅不会包含这个节点。'));
      if (['hysteria2', 'tuic'].includes(state.protocol)) {
        body.appendChild(banner('warn', 'UDP 端口', 'Hysteria2 / TUIC 使用 UDP；除了放行本机端口，还必须在云厂商安全组中放行对应 UDP 端口，否则客户端会连接超时。'));
      }
    }
    if (errBox.innerHTML) body.prepend(errBox);
  }

  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    if (errBox.parentNode) errBox.remove();
    try {
      if (!state.remark.trim()) throw new Error('请填写入站名称');
      const payload = {
        nodeId: state.nodeId ? Number(state.nodeId) : undefined,
        protocol: state.protocol,
        remark: state.remark.trim(),
        listen: state.listen,
        port: Number(state.port),
        externalHost: state.externalHost || null,
        externalPort: state.externalPort ? Number(state.externalPort) : null,
        tls: cleanTls(state.tls),
        transport: state.transport,
        options: state.options,
        advanced: state.advanced,
      };
      if (!isEdit) payload.autoClient = autoClientInput.checked;
      const res = isEdit
        ? await api(`/inbounds/${inbound.id}`, { method: 'PATCH', body: payload })
        : await api('/inbounds', { method: 'POST', body: payload });
      toast('ok', isEdit ? '入站已更新' : (res.client ? '入站已创建，默认客户端已生成' : '入站已创建'));
      drawer.close();
      onSaved?.(res.inbound);
    } catch (err) {
      showError(err.message);
      body.prepend(errBox);
    } finally {
      saveBtn.disabled = false;
    }
  });

  rebuild();
  Promise.all([
    api('/nodes').catch(() => null),
    api('/certificates').catch(() => null),
  ]).then(([freshNodes, freshCerts]) => {
    let changed = false;
    if (Array.isArray(freshNodes) && freshNodes.length) {
      nodes = freshNodes;
      if (!state.nodeId) state.nodeId = nodes[0].id;
      changed = true;
    }
    if (Array.isArray(freshCerts)) {
      certificates = freshCerts;
      changed = true;
    }
    if (changed) rebuild();
  });
}

function cleanTls(tls) {
  const out = { mode: tls.mode || 'none' };
  if (out.mode === 'none') return out;
  if (tls.serverName) out.serverName = tls.serverName;
  if (tls.alpn?.length) out.alpn = tls.alpn;
  if (out.mode === 'reality') {
    out.reality = {
      handshakeServer: tls.reality?.handshakeServer || tls.serverName,
      handshakePort: Number(tls.reality?.handshakePort) || 443,
      privateKey: tls.reality?.privateKey || '',
      publicKey: tls.reality?.publicKey || '',
      shortIds: tls.reality?.shortIds || [],
    };
  } else if (out.mode === 'tls') {
    if (tls.certMode === 'pem') {
      out.certificate = tls.certificate || '';
      out.key = tls.key || '';
    } else {
      out.certificatePath = tls.certificatePath || '';
      out.keyPath = tls.keyPath || '';
    }
  } else if (out.mode === 'acme') {
    if (tls.acmeEmail) out.acmeEmail = tls.acmeEmail;
    if (tls.acmeKeyType) out.acmeKeyType = tls.acmeKeyType;
    if (tls.acmeAlternativeHttpPort) out.acmeAlternativeHttpPort = Number(tls.acmeAlternativeHttpPort);
    if (tls.acmeAlternativeTlsPort) out.acmeAlternativeTlsPort = Number(tls.acmeAlternativeTlsPort);
    if (tls.acmeDisableHttpChallenge) out.acmeDisableHttpChallenge = true;
    if (tls.acmeDisableTlsAlpnChallenge) out.acmeDisableTlsAlpnChallenge = true;
  }
  return out;
}
