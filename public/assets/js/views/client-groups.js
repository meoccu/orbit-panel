import { h, svgIcon, clear } from '../dom.js';
import { icon } from '../icons.js';
import { api } from '../api.js';
import { bytes, expireText, dateTime } from '../format.js';
import { toast, openDrawer, openModal, field, banner, emptyState, confirmDialog, copyButton, qrBox, switchEl } from '../components.js';
import { openBulkClientForm } from './clients.js';

const STATUS = {
  active: ['正常', 'ok'],
  inactive: ['未启用', ''],
  disabled: ['已停用', 'danger'],
  expired: ['已过期', 'warn'],
  quota: ['流量超额', 'warn'],
};

function protocolBadge(node) {
  return h('span', { class: 'badge info', title: node.email }, `${node.inboundRemark || '未知节点'} :${node.port}`);
}

function groupStatus(group) {
  return STATUS[group.status] || ['未知', ''];
}

function openShare(ctx, group) {
  const autoUrl = group.urls.auto || group.urls.base64;
  const formats = [
    ['auto', '智能自适应（推荐）', autoUrl],
    ['clash', 'Clash / Mihomo', group.urls.clash],
    ['singbox', 'sing-box 1.12+', group.urls.singbox],
    ['base64', 'Base64 通用', group.urls.base64],
    ...(group.urls.surge ? [['surge', 'Surge', group.urls.surge]] : []),
    ['json', 'JSON 数据', group.urls.json],
  ];
  let current = formats[0];
  const input = h('input', { class: 'input mono', attrs: { readonly: 'readonly' }, value: current[2] });
  const qr = qrBox(current[2]);
  const copySlot = h('div');
  const detailPageLink = h('a', { class: 'btn btn-sm btn-primary', attrs: { href: autoUrl, target: '_blank', rel: 'noopener' } }, svgIcon(icon('external-link', 14)), '打开订阅详情页');
  const openLink = h('a', { class: 'btn btn-sm btn-ghost', attrs: { href: current[2], target: '_blank', rel: 'noopener' } }, '原始链接');
  const tabs = h('div', { class: 'row gap-8 wrap' });
  const body = h('div', { class: 'stack gap-12' });
  const modal = openModal({
    title: '客户端订阅',
    subtitle: `${group.name} · ${group.nodeCount} 个节点 · 浏览器打开显示精美订阅详情页`,
    body,
    footer: [h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => modal.close() } }, '关闭')],
    width: '720px',
  });
  const rotateBtn = h('button', { class: 'btn btn-sm btn-ghost' }, svgIcon(icon('refresh', 14)), '重置令牌');
  rotateBtn.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: '重置订阅令牌', message: '重置后旧订阅链接立即失效，需要重新导入客户端。确定继续吗？', confirmText: '重置', danger: true }))) return;
    try {
      const res = await api(`/client-groups/${group.token}/rotate`, { method: 'POST' });
      toast('ok', '订阅令牌已重置');
      modal.close();
      openShare(ctx, res.group);
      ctx.refresh?.();
    } catch (err) { toast('err', err.message); }
  });
  function paint() {
    clear(tabs);
    for (const f of formats) {
      const btn = h('button', { class: `btn btn-sm${f === current ? ' btn-primary' : ' btn-ghost'}`, attrs: { type: 'button' } }, f[1]);
      btn.addEventListener('click', () => { current = f; input.value = f[2]; openLink.href = f[2]; clear(qr); qr.appendChild(qrBox(f[2])); paint(); });
      tabs.appendChild(btn);
    }
    clear(copySlot);
    copySlot.appendChild(copyButton(current[2]));
  }
  paint();
  const remText = group.quotaBytes ? `剩余 ${bytes(group.remainingBytes ?? Math.max(0, group.quotaBytes - group.usedBytes))} / 共 ${bytes(group.quotaBytes)}` : `已用 ${bytes(group.usedBytes)} · 不限流量`;
  const liveNodesBox = h('div', { class: 'stack gap-6' }, h('div', { class: 'tiny faint' }, '正在检测直连节点地址…'));
  fetch(group.urls.json).then((r) => r.ok ? r.json() : null).then((subData) => {
    clear(liveNodesBox);
    if (!subData) return;
    if (!subData.nodes?.length) {
      liveNodesBox.appendChild(banner('danger', '当前订阅包含 0 个有效直连节点', '所绑定的入站所属服务器尚未上线或未填写公网 IPv4/IPv6！请前往「入站节点」将该入站切换到已在线节点，或在「节点集群」填写公网 IP 后再更新订阅。'));
    } else {
      liveNodesBox.appendChild(h('div', { class: 'row gap-6 wrap' },
        h('span', { class: 'badge ok' }, `${subData.nodes.length} 个有效直连节点`),
        ...subData.nodes.slice(0, 6).map((n) => h('span', { class: 'badge info mono' }, `${n.host}:${n.port}`)),
      ));
    }
  }).catch(() => { clear(liveNodesBox); });
  body.append(
    liveNodesBox,
    h('div', { class: 'banner info' }, svgIcon(icon('link', 18)), h('div', { class: 'b-body' }, h('div', { class: 'b-title' }, '浏览器打开看详情 · 客户端导入自动适配'), h('div', null, '在浏览器打开「智能自适应」链接可查看剩余流量、到期时间、一键导入按钮与直连节点列表；导入 Clash / sing-box / Shadowrocket / v2rayN 会自动识别 UA 下发对应配置。'))),
    tabs,
    h('div', { class: 'row gap-8' }, input, copySlot),
    h('div', { class: 'row gap-16 wrap', style: { alignItems: 'flex-start' } }, qr,
      h('div', { class: 'stack gap-8 grow' },
        h('div', { class: 'hint' }, `绑定节点：${(group.nodes || []).map((n) => `${n.inboundRemark || '节点'} :${n.port || ''}`).join('、') || `${group.nodeCount} 个节点`}`),
        h('div', { class: 'hint' }, `账户流量：${remText} · 到期：${group.expiresAt ? dateTime(group.expiresAt) : '永久有效'}`),
        h('div', { class: 'row gap-8 wrap' }, detailPageLink, openLink, rotateBtn),
      ),
    ),
  );
}

function chooseInbounds(ctx, onDone) {
  const inbounds = ctx._groupsInbounds || [];
  if (!inbounds.length) { toast('err', '还没有入站节点，请先创建'); return; }
  const selected = new Set(inbounds.map((ib) => ib.id));
  const list = h('div', { class: 'pick-list' });
  for (const ib of inbounds) {
    const box = h('input', { attrs: { type: 'checkbox' }, checked: true });
    box.addEventListener('change', () => { if (box.checked) selected.add(ib.id); else selected.delete(ib.id); });
    list.appendChild(h('label', { class: 'pick-row' }, box,
      h('div', { class: 'grow' }, h('div', { class: 'pick-title' }, ib.remark), h('div', { class: 'pick-sub' }, `${ib.protocol.toUpperCase()} · :${ib.port} · ${ib.clients.length} 个客户端`)),
    ));
  }
  const modal = openModal({
    title: '选择节点',
    subtitle: '一个客户端可以同时包含多个节点，生成一个合并订阅',
    body: list,
    footer: [
      h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => modal.close() } }, '取消'),
      h('button', { class: 'btn btn-primary', attrs: { type: 'button' }, on: { click: () => {
        const picked = inbounds.filter((ib) => selected.has(ib.id));
        if (!picked.length) { toast('err', '请至少选择一个节点'); return; }
        modal.close();
        onDone(picked);
      } } }, '下一步'),
    ],
    width: '560px',
  });
}

function openEdit(ctx, group, onSaved) {
  const existing = new Set(group.nodes.map((n) => n.id));
  const currentInboundIds = new Set(group.nodes.map((n) => n.inboundId));
  const allInbounds = ctx._groupsInbounds || [];
  const addable = allInbounds.filter((ib) => !currentInboundIds.has(ib.id));
  const nodeChecks = new Map();
  const addChecks = new Map();
  const nameInput = h('input', { class: 'input', value: group.name });
  const quotaInput = h('input', { class: 'input', attrs: { type: 'number', min: '0', step: '1' }, value: group.quotaPerNode ? String(Math.round((group.quotaPerNode / 1024 ** 3) * 100) / 100) : '' , placeholder: group.quotaPerNode === null ? '各节点额度不同，留空保持不变' : '0 表示不限' });
  const limitInput = h('input', { class: 'input', attrs: { type: 'number', min: '0' }, value: String(group.limitIp || 0) });
  const noteInput = h('input', { class: 'input', value: group.note || '', placeholder: '备注（可选）' });
  const enabledInput = h('input', { attrs: { type: 'checkbox' }, checked: !!group.enabled });
  const expiryMode = h('select', { class: 'select' },
    h('option', { value: 'keep' }, '保持不变'),
    h('option', { value: 'never' }, '永久'),
    h('option', { value: '30' }, '30 天'),
    h('option', { value: '90' }, '90 天'),
    h('option', { value: 'custom' }, '指定日期'),
  );
  const expiryDate = h('input', { class: 'input', attrs: { type: 'date' }, value: group.expiresAt ? new Date(group.expiresAt).toISOString().slice(0, 10) : '' });
  expiryMode.addEventListener('change', () => { expiryDate.parentElement.style.display = expiryMode.value === 'custom' ? '' : 'none'; });

  const body = h('div', { class: 'stack gap-16' },
    h('div', { class: 'form-grid' },
      field('客户端名称', nameInput, { required: true }),
      field('账户总流量额度 (GB)', quotaInput, { hint: '整个账户跨所有节点共享此额度；0 表示不限' }),
      field('IP 限制', limitInput, { hint: '0 表示不限制' }),
      field('到期策略', expiryMode),
      field('到期日期', expiryDate),
      field('备注', noteInput),
    ),
    h('div', { class: 'row gap-8' }, h('span', { class: 'label' }, '启用'), switchEl(!!group.enabled, (v) => { enabledInput.checked = v; })),
    h('div', { class: 'divider' }),
    h('div', { class: 'card-title', style: { fontSize: '14px' } }, '已有节点'),
    h('div', { class: 'pick-list' },
      ...group.nodes.map((node) => {
        const box = h('input', { attrs: { type: 'checkbox', ...(group.nodes.length === 1 ? { disabled: 'disabled' } : {}) }, checked: true });
        nodeChecks.set(node.id, box);
        return h('label', { class: 'pick-row' }, box,
          h('div', { class: 'grow' }, h('div', { class: 'pick-title' }, node.inboundRemark), h('div', { class: 'pick-sub' }, `${String(node.protocol).toUpperCase()} · :${node.port} · ${node.email}`)),
          group.nodes.length === 1 ? h('span', { class: 'badge' }, '至少保留一个') : null,
        );
      }),
    ),
    addable.length ? h('div', { class: 'stack gap-8' },
      h('div', { class: 'card-title', style: { fontSize: '14px' } }, '添加节点'),
      h('div', { class: 'pick-list' },
        ...addable.map((ib) => {
          const box = h('input', { attrs: { type: 'checkbox' } });
          addChecks.set(ib.id, box);
          return h('label', { class: 'pick-row' }, box,
            h('div', { class: 'grow' }, h('div', { class: 'pick-title' }, ib.remark), h('div', { class: 'pick-sub' }, `${String(ib.protocol).toUpperCase()} · :${ib.port}`)),
          );
        }),
      ),
    ) : h('div', { class: 'hint' }, '所有入站都已加入该客户端。'),
    h('div', { class: 'hint' }, '取消勾选已有节点会在保存时移除该节点；至少保留一个节点。'),
  );
  expiryDate.parentElement.style.display = 'none';
  const drawer = openDrawer({
    title: '编辑客户端',
    subtitle: `${group.name} · ${group.nodeCount} 个节点`,
    body,
    footer: [
      h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => drawer.close() } }, '取消'),
      h('button', { class: 'btn btn-primary', attrs: { type: 'button' }, on: { click: save } }, '保存修改'),
    ],
    width: '640px',
  });
  async function save() {
    const remove = group.nodes.filter((n) => !nodeChecks.get(n.id).checked).map((n) => n.id);
    if (remove.length >= group.nodes.length) { toast('err', '至少保留一个节点'); return; }
    const add = addable.filter((ib) => addChecks.get(ib.id)?.checked).map((ib) => ib.id);
    const patch = { name: nameInput.value.trim(), limitIp: Number(limitInput.value || 0), note: noteInput.value.trim(), enabled: enabledInput.checked };
    if (!patch.name) { toast('err', '名称不能为空'); return; }
    if (quotaInput.value.trim() !== '') patch.quotaBytes = Math.round(Number(quotaInput.value) * 1024 ** 3);
    if (expiryMode.value === 'never') patch.expiresAt = null;
    else if (expiryMode.value === 'custom') {
      if (!expiryDate.value) { toast('err', '请选择到期日期'); return; }
      patch.expiresAt = new Date(`${expiryDate.value}T23:59:59`).getTime();
    } else if (expiryMode.value !== 'keep') patch.expiresInDays = Number(expiryMode.value);
    try {
      await api(`/client-groups/${group.token}`, { method: 'PATCH', body: patch });
      for (const id of remove) await api(`/client-groups/${group.token}/nodes/${id}`, { method: 'DELETE' });
      if (add.length) await api(`/client-groups/${group.token}/nodes`, { method: 'POST', body: {
        inboundIds: add,
        name: patch.name,
        quotaBytes: patch.quotaBytes !== undefined ? patch.quotaBytes : (group.quotaPerNode || 0),
        expiresAt: patch.expiresAt !== undefined ? patch.expiresAt : group.expiresAt,
        limitIp: patch.limitIp,
        note: patch.note,
        enabled: patch.enabled,
      } });
      toast('ok', '客户端已更新');
      drawer.close();
      onSaved?.();
    } catch (err) { toast('err', err.message); }
  }
}

export default {
  name: 'clients',
  async render(ctx) {
    let groups = [];
    let inbounds = [];
    const selected = new Set();
    const grid = h('div', { class: 'stack gap-12' });
    const search = h('input', { class: 'input', attrs: { type: 'search', placeholder: '搜索客户端、节点或订阅令牌…' } });
    let q = '';
    const addBtn = h('button', { class: 'btn btn-sm btn-primary' }, svgIcon(icon('plus', 15)), '新建客户端');
    const mergeBtn = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button', disabled: 'disabled' } }, '合并所选');
    mergeBtn.addEventListener('click', async () => {
      if (selected.size < 2) return;
      if (!(await confirmDialog({ title: '合并客户端', message: `把选中的 ${selected.size} 个客户端合并为一个客户端？节点会全部保留，订阅令牌使用第一个客户端。`, confirmText: '合并' }))) return;
      try {
        const res = await api('/client-groups/merge', { method: 'POST', body: { tokens: [...selected] } });
        toast('ok', '客户端已合并');
        selected.clear();
        await load();
        openShare(ctx, res.group);
      } catch (err) { toast('err', err.message); }
    });
    const sharedBtn = h('button', { class: 'btn btn-sm btn-ghost' }, svgIcon(icon('link', 14)), '共享分组');
    sharedBtn.addEventListener('click', () => ctx.navigate('subscriptions'));

    addBtn.addEventListener('click', async () => {
      try { inbounds = await api('/inbounds'); }
      catch (err) { toast('err', err.message); return; }
      if (!inbounds.length) {
        if (await ctx.confirm({ title: '需要先创建入站', message: '客户端需要至少一个入站节点。现在创建吗？', confirmText: '创建入站' })) ctx.navigate('inbounds', 'new');
        return;
      }
      ctx._groupsInbounds = inbounds;
      chooseInbounds(ctx, (picked) => {
        openBulkClientForm({ ctx, inbounds: picked, onSaved: (clients) => {
          const token = clients?.[0]?.subToken;
          load();
          if (token) {
            api(`/client-groups/${token}`).then((res) => openShare(ctx, res.group || res)).catch(() => {});
          }
        } });
      });
    });

    function row(group) {
      const [label, tone] = groupStatus(group);
      const action = h('button', { class: 'btn btn-sm btn-primary' }, svgIcon(icon('link', 14)), '订阅');
      action.addEventListener('click', async () => {
        try { const res = await api(`/client-groups/${group.token}`); openShare(ctx, res.group || res); }
        catch (err) { toast('err', err.message); }
      });
      const edit = h('button', { class: 'btn btn-sm btn-ghost' }, svgIcon(icon('edit', 14)), '编辑');
      edit.addEventListener('click', async () => {
        inbounds = await api('/inbounds').catch(() => []);
        ctx._groupsInbounds = inbounds;
        openEdit(ctx, group, () => load());
      });
      const resetBtn = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '重置账户流量' } }, svgIcon(icon('refresh', 14)));
      resetBtn.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: '重置账户流量', message: `清零「${group.name}」在全部 ${group.nodeCount} 个节点上的已用流量？`, confirmText: '重置' }))) return;
        try { await api(`/client-groups/${group.token}/reset`, { method: 'POST' }); toast('ok', '账户流量已重置'); load(); }
        catch (err) { toast('err', err.message); }
      });
      const detailLink = h('a', { class: 'icon-btn btn-sm', attrs: { href: group.urls.auto || group.urls.base64, target: '_blank', rel: 'noopener', title: '打开订阅详情页' } }, svgIcon(icon('external-link', 14)));
      const del = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '删除客户端' } }, svgIcon(icon('trash', 15)));
      del.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: '删除客户端', message: `删除「${group.name}」及其全部 ${group.nodeCount} 个节点？订阅链接会立即失效。`, confirmText: '删除', danger: true }))) return;
        try { await api(`/client-groups/${group.token}`, { method: 'DELETE' }); toast('ok', '客户端已删除'); load(); }
        catch (err) { toast('err', err.message); }
      });
      const nodes = group.nodes.slice(0, 4).map(protocolBadge);
      if (group.nodes.length > 4) nodes.push(h('span', { class: 'badge' }, `+${group.nodes.length - 4}`));
      const check = h('input', { attrs: { type: 'checkbox' }, checked: selected.has(group.token) });
      check.addEventListener('change', () => { if (check.checked) selected.add(group.token); else selected.delete(group.token); updateMerge(); });
      const pctUsed = group.quotaBytes ? Math.min(100, Math.round((group.usedBytes / group.quotaBytes) * 1000) / 10) : 0;
      const remLabel = group.quotaBytes ? `剩 ${bytes(group.remainingBytes ?? Math.max(0, group.quotaBytes - group.usedBytes))}` : '不限额度';
      return h('tr', null,
        h('td', null, check),
        h('td', { style: { minWidth: '185px' } }, h('div', { class: 'cell-main' }, group.name), h('div', { class: 'cell-sub' }, group.email), group.note ? h('div', { class: 'cell-sub faint' }, group.note) : null),
        h('td', null, h('div', { class: 'row gap-6 wrap' }, ...nodes), h('div', { class: 'cell-sub' }, `${group.nodeCount} 个节点 · ${group.onlineCount} 在线`)),
        h('td', { style: { whiteSpace: 'nowrap', minWidth: '150px' } },
          h('div', { class: 'num tiny' }, `${bytes(group.usedBytes)} / ${group.quotaBytes ? bytes(group.quotaBytes) : '不限'}`),
          h('div', { class: 'tiny faint' }, remLabel),
          group.quotaBytes ? h('div', { class: `quota-bar ${pctUsed >= 85 ? 'warn' : ''}` }, h('i', { style: { width: `${pctUsed}%` } })) : null,
        ),
        h('td', { style: { whiteSpace: 'nowrap' } }, h('span', { class: 'tiny' }, group.expiresAt ? expireText(group.expiresAt) : '永久')),
        h('td', { style: { whiteSpace: 'nowrap' } }, h('span', { class: 'badge ' + tone }, label)),
        h('td', null, h('div', { class: 'row gap-6' }, action, detailLink, edit, resetBtn, del)),
      );
    }

    function updateMerge() {
      mergeBtn.disabled = selected.size < 2;
      mergeBtn.textContent = selected.size >= 2 ? `合并所选 (${selected.size})` : '合并所选';
    }

    function paint() {
      clear(grid);
      for (const token of [...selected]) if (!groups.some((g) => g.token === token)) selected.delete(token);
      updateMerge();
      const filtered = groups.filter((g) => !q || `${g.name} ${g.email} ${g.nodes.map((n) => n.inboundRemark).join(' ')} ${g.token}`.toLowerCase().includes(q.toLowerCase()));
      if (!filtered.length) {
        grid.appendChild(h('div', { class: 'card' }, h('div', { class: 'card-body' }, emptyState('users', groups.length ? '没有匹配的客户端' : '还没有客户端', groups.length ? '换个关键词试试' : inbounds.length ? '新建客户端时可选择多个节点，生成一个订阅链接。' : '请先创建入站节点，再添加客户端。', !groups.length && !inbounds.length ? h('button', { class: 'btn btn-sm', on: { click: () => ctx.navigate('inbounds', 'new') } }, '创建入站') : null))));
        return;
      }
      const table = h('table', { class: 'data' },
        h('thead', null, h('tr', null, ...['', '客户端', '节点', '流量', '到期', '状态', '订阅'].map((x, i) => h('th', null, i === 0 ? h('input', { attrs: { type: 'checkbox', title: '全选' } }) : x)))),
        h('tbody', null, ...filtered.map(row)),
      );
      const all = table.querySelector('thead input');
      all.addEventListener('change', () => {
        if (all.checked) for (const g of filtered) selected.add(g.token);
        else for (const g of filtered) selected.delete(g.token);
        paint();
      });
      grid.appendChild(h('div', { class: 'card' }, h('div', { class: 'table-wrap' }, table)));
    }

    async function load(quiet = false) {
      try {
        [groups, inbounds] = await Promise.all([api('/client-groups'), api('/inbounds')]);
        ctx._groupsInbounds = inbounds;
        ctx.refreshCounts({ clients: groups.length, inbounds: inbounds.length });
        paint();
      } catch (err) { if (!quiet) toast('err', err.message); }
    }

    search.addEventListener('input', () => { q = search.value; paint(); });
    ctx.setPage({ title: '客户端与订阅', actions: [addBtn, sharedBtn] });
    await load();
    const poll = setInterval(() => {
      if (document.hidden || document.querySelector('.drawer-backdrop, .modal-backdrop')) return;
      load(true);
    }, 6000);
    return {
      destroy() { clearInterval(poll); },
      el: h('div', { class: 'view' },
        h('div', { class: 'toolbar' }, h('div', { class: 'grow' }, search), mergeBtn),
        grid,
      ),
    };
  },
};
