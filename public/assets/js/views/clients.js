import { h, svgIcon, clear } from '../dom.js';
import { icon } from '../icons.js';
import { api } from '../api.js';
import { bytes, dateInput, dateTime, expireText, expireTone, labelOf, pct, relTime, shortUuid, toneOf, copyText } from '../format.js';
import { toast, openModal, openDrawer, openModal as _om, field, banner, emptyState, copyButton, qrBox, confirmDialog, switchEl, protocolTag } from '../components.js';

const PAGE_SIZE = 15;

function statusOf(client) {
  const used = client.usedUp + client.usedDown;
  if (!client.enabled) return { label: '已停用', tone: 'danger' };
  if (client.expiresAt && client.expiresAt <= Date.now()) return { label: '已过期', tone: 'warn' };
  if (client.quotaBytes && used >= client.quotaBytes) return { label: '流量超额', tone: 'warn' };
  if (client.online) return { label: '在线', tone: 'ok' };
  return { label: '正常', tone: 'ok' };
}

export function openClientShare(clientId, ctx) {
  const body = h('div', { class: 'stack gap-16' });
  const modal = openModal({ title: '客户端分享', subtitle: '二维码 / 分享链接 / 订阅地址', body, width: '640px' });
  let data = null;
  let client = null;
  let tab = 'links';
  let qrText = '';

  async function load() {
    try {
      [data, client] = await Promise.all([api(`/clients/${clientId}/subscription`), api(`/clients/${clientId}`)]);
      render();
    } catch (err) {
      clear(body);
      body.appendChild(banner('danger', '无法生成订阅', err.message));
    }
  }

  function tabBar() {
    const tabs = [['links', '节点链接'], ['sub', '订阅地址'], ['clash', 'Clash'], ['singbox', 'sing-box']];
    return h('div', { class: 'segmented' }, ...tabs.map(([key, label]) => {
      const b = h('button', { class: tab === key ? 'active' : '', attrs: { type: 'button' } }, label);
      b.addEventListener('click', () => { tab = key; render(); });
      return b;
    }));
  }

  function qrPanel(text) {
    const box = h('div', { class: 'qr-box' });
    box.innerHTML = qrSvgSafe(text);
    return h('div', { class: 'stack gap-8', style: { alignItems: 'center' } }, box, h('div', { class: 'tiny faint' }, '使用 v2rayN / Shadowrocket / sing-box 扫码导入'));
  }

  function qrSvgSafe(text) {
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    } catch { return ''; }
  }

  function linksPanel() {
    const wrap = h('div', { class: 'stack gap-12' });
    const entries = data?.entries || [];
    if (!entries.length) {
      wrap.appendChild(banner('warn', '没有可用节点', '该订阅下的入站可能已停用或没有启用节点。'));
      return wrap;
    }
    if (!qrText) qrText = entries[0].link;
    const qr = h('div');
    const renderQr = () => { clear(qr); qr.appendChild(qrPanel(qrText)); };
    for (const entry of entries) {
      const row = h('div', { class: 'card pad', style: { padding: '12px' } },
        h('div', { class: 'row between gap-8' },
          h('div', { class: 'row gap-8' }, protocolTag(entry.protocol), h('span', { class: 'small strong' }, entry.name)),
          h('div', { class: 'row gap-4' },
            h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button', on: { click: () => { qrText = entry.link; renderQr(); } } } }, svgIcon(icon('qr', 13)), '二维码'),
            copyButton(entry.link, '节点链接已复制'),
          ),
        ),
        h('div', { class: 'link-value', style: { marginTop: '8px' } }, h('code', { attrs: { title: entry.link } }, entry.link)),
      );
      wrap.appendChild(row);
    }
    wrap.appendChild(qr);
    renderQr();
    return wrap;
  }

  function subPanel(kind) {
    const urls = data?.urls || {};
    const url = kind === 'clash' ? urls.clash : kind === 'singbox' ? urls.singbox : urls.base64;
    const wrap = h('div', { class: 'stack gap-12' });
    if (kind === 'sub') {
      wrap.appendChild(banner('info', '订阅说明', '把订阅地址导入客户端，面板会自动返回全部可用节点。客户端会按订阅头中的流量与到期信息显示用量。'));
    }
    for (const [key, label] of [['base64', '通用 Base64'], ['clash', 'Clash / Mihomo'], ['singbox', 'sing-box']]) {
      const u = urls[key];
      wrap.appendChild(h('div', { class: 'stack gap-6' },
        h('div', { class: 'label' }, label),
        h('div', { class: 'link-value' },
          h('code', { attrs: { title: u } }, u),
          h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '打开' }, on: { click: () => window.open(u, '_blank', 'noopener') } }, svgIcon(icon('external-link', 14))),
          copyButton(u, '订阅地址已复制'),
        ),
      ));
    }
    qrText = url;
    wrap.appendChild(qrPanel(url));
    return wrap;
  }

  function render() {
    clear(body);
    const used = client ? client.usedUp + client.usedDown : 0;
    const quota = client?.quotaBytes || 0;
    body.append(
      h('div', { class: 'card pad', style: { padding: '14px 16px' } },
        h('div', { class: 'row gap-10' },
          h('div', { class: 'avatar' }, (client?.name || 'U').slice(0, 1).toUpperCase()),
          h('div', { class: 'grow' },
            h('div', { class: 'row gap-8' }, h('b', null, client?.name || ''), h('span', { class: 'badge ' + statusOf(client || {}).tone }, statusOf(client || {}).label)),
            h('div', { class: 'tiny faint mono' }, client?.email || ''),
          ),
          h('div', { class: 'right tiny' },
            h('div', { class: 'dim num' }, `${bytes(used)}${quota ? ' / ' + bytes(quota) : ' · 不限流量'}`),
            h('div', { class: 'faint' }, client?.expiresAt ? expireText(client.expiresAt) : '永久有效'),
          ),
        ),
      ),
      tabBar(),
      tab === 'links' ? linksPanel() : subPanel(tab),
    );
  }

  load();
  return modal;
}

export function openClientForm({ ctx, inboundId, inbound = null, client = null, onSaved } = {}) {
  const isEdit = Boolean(client);
  if (!inbound) {
    toast('err', '缺少入站信息');
    return;
  }
  const protocol = inbound.protocol;
  const meta = ctx.meta;
  const errBox = h('div', { class: 'hidden' });
  const body = h('div', { class: 'stack gap-14' });

  const nameInput = h('input', { class: 'input', attrs: { placeholder: '例如：张三', maxlength: '40' }, value: client?.name || '' });
  const emailInput = h('input', { class: 'input', attrs: { placeholder: '留空自动生成', spellcheck: 'false' }, value: client?.email || '' });
  const quotaGB = client ? (client.quotaBytes ? client.quotaBytes / 1024 ** 3 : 0) : 0;
  const quotaInput = h('input', { class: 'input', attrs: { type: 'number', min: '0', step: '0.1' }, value: quotaGB ? String(Number(quotaGB.toFixed(2))) : '0' });
  const limitInput = h('input', { class: 'input', attrs: { type: 'number', min: '0', placeholder: '0 表示不限制' }, value: String(client?.limitIp || 0) });
  const noteInput = h('textarea', { class: 'textarea', attrs: { rows: '2', placeholder: '可选备注' } }, client?.note || '');

  const flowOptions = meta?.protocols?.vless?.flows || ['', 'xtls-rprx-vision'];
  const flowSelect = h('select', { class: 'select' }, ...flowOptions.map((f) => h('option', { value: f, selected: (client?.flow || inbound.options?.flow || '') === f }, f || '无（默认）')));

  const expirySelect = h('select', { class: 'select' },
    ...[['never', '永久有效'], ['7', '7 天'], ['30', '30 天'], ['90', '90 天'], ['180', '180 天'], ['365', '365 天'], ['custom', '自定义日期']]
      .map(([v, l]) => h('option', { value: v }, l)),
  );
  const expiryDate = h('input', { class: 'input', attrs: { type: 'date' }, value: dateInput(client?.expiresAt) });
  if (client?.expiresAt) expirySelect.value = 'custom';
  else expirySelect.value = isEdit ? 'never' : '30';
  const expiryDateField = field('到期日期', expiryDate, { hint: '到期当天 23:59 失效' });
  const syncExpiryMode = () => {
    expiryDateField.classList.toggle('hidden', expirySelect.value !== 'custom');
  };
  expirySelect.addEventListener('change', syncExpiryMode);
  syncExpiryMode();

  const enabledInput = h('input', { attrs: { type: 'checkbox' }, checked: client ? client.enabled : true });
  const subTokenInput = h('input', { class: 'input mono', attrs: { placeholder: client ? '留空保持不变' : '留空生成新的订阅令牌' }, value: client?.subToken || '' });
  const supportsUuid = ['vless', 'vmess', 'tuic'].includes(protocol);
  const supportsPassword = ['trojan', 'shadowsocks', 'hysteria2', 'tuic', 'anytls'].includes(protocol);
  const uuidInput = supportsUuid
    ? h('input', { class: 'input mono', attrs: { placeholder: '留空自动生成', spellcheck: 'false' }, value: client?.uuid || '' })
    : null;
  const passwordInput = supportsPassword
    ? h('input', { class: 'input mono', attrs: { placeholder: '留空自动生成', spellcheck: 'false' }, value: client?.password || '' })
    : null;
  const credentialHint = protocol === 'shadowsocks'
    ? 'Shadowsocks 用户密钥（Base64）；客户端密码为 serverPSK:userPSK'
    : (isEdit ? '修改后旧客户端会断开，需要重新分发订阅' : '留空自动生成随机凭证');

  const quotaChips = [0, 10, 50, 100, 200, 500].map((gb) => {
    const b = h('button', { class: 'chip', attrs: { type: 'button' } }, gb ? `${gb} GB` : '不限');
    b.addEventListener('click', () => { quotaInput.value = String(gb); for (const x of quotaChips) x.classList.remove('active'); b.classList.add('active'); });
    if ((Number(quotaInput.value) || 0) === gb) b.classList.add('active');
    return b;
  });

  const advanced = h('details', { class: 'fieldset', style: { padding: '12px 14px' } },
    h('summary', { style: { cursor: 'pointer', color: 'var(--muted)', fontSize: '12.5px' } }, '高级与凭证'),
    h('div', { class: 'stack gap-12', style: { marginTop: '12px' } },
      protocol === 'vless' ? field('Flow', flowSelect, { hint: 'xtls-rprx-vision 需要 Reality / TLS 入站' }) : null,
      uuidInput ? field('UUID', uuidInput, { hint: credentialHint }) : null,
      passwordInput ? field(protocol === 'shadowsocks' ? '用户密钥（PSK）' : '密码', passwordInput, { hint: credentialHint }) : null,
      field('订阅令牌', subTokenInput, { hint: isEdit ? '修改会改变该客户端的订阅地址；留空保持不变' : '填写已有令牌可与其它节点合并订阅，留空生成新令牌' }),
      field('备注', noteInput),
    ),
  );

  function showError(msg) {
    clear(errBox);
    errBox.className = 'banner danger';
    errBox.append(svgIcon(icon('alert-triangle', 18)), h('div', { class: 'b-body' }, msg));
    if (!errBox.parentNode) body.prepend(errBox);
  }

  body.append(
    errBox,
    h('div', { class: 'fieldset' },
      h('legend', null, '基本信息'),
      h('div', { class: 'form-grid' },
        field('名称', nameInput, { required: true }),
        field('邮箱标识', emailInput, { hint: '用于流量统计与订阅，留空自动生成' }),
      ),
    ),
    h('div', { class: 'fieldset' },
      h('legend', null, '流量与有效期'),
      h('div', { class: 'stack gap-8' },
        field('流量额度（GB）', quotaInput, { hint: '0 表示不限制；超额后自动停用' }),
        h('div', { class: 'row gap-6 wrap' }, ...quotaChips),
      ),
      h('div', { class: 'form-grid' },
        field('有效期', expirySelect),
        expiryDateField,
        field('IP 限制', limitInput, { hint: '目前仅记录，不在内核层强制' }),
      ),
    ),
    h('div', { class: 'fieldset' },
      h('legend', null, '状态'),
      h('div', { class: 'row between' },
        h('div', null, h('div', { class: 'small strong' }, '启用客户端'), h('div', { class: 'tiny faint' }, '停用后将从内核配置中移除，连接立即中断')),
        switchEl(client ? client.enabled : true, (v) => { enabledInput.checked = v; }),
      ),
    ),
    advanced,
  );

  const saveBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, isEdit ? '保存修改' : '添加客户端');
  const resetBtn = isEdit ? h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, svgIcon(icon('refresh', 14)), '重置流量') : null;
  const footer = [h('div', { class: 'row gap-8' }, resetBtn || null, h('div', { class: 'spacer' })), h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => drawer.close() } }, '取消'), saveBtn];
  const drawer = openDrawer({
    title: isEdit ? '编辑客户端' : '添加客户端',
    subtitle: `${inbound.remark} · ${labelOf(protocol)}`,
    body,
    footer,
    width: '580px',
  });

  if (resetBtn) {
    resetBtn.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: '重置流量', message: `将「${client.name}」的已用流量清零？`, confirmText: '重置' }))) return;
      try { await api(`/clients/${client.id}/reset`, { method: 'POST' }); toast('ok', '流量已重置'); onSaved?.(); drawer.close(); } catch (err) { showError(err.message); }
    });
  }

  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    if (errBox.parentNode) errBox.remove();
    try {
      if (!nameInput.value.trim()) throw new Error('请填写客户端名称');
      const quotaValue = Number(quotaInput.value || 0);
      if (quotaValue < 0) throw new Error('流量额度不能为负数');
      const limitIp = Number(limitInput.value || 0);
      const payload = {
        name: nameInput.value.trim(),
        email: emailInput.value.trim() || undefined,
        quotaBytes: Math.round(quotaValue * 1024 ** 3),
        limitIp: Number.isFinite(limitIp) ? limitIp : 0,
        note: noteInput.value.trim(),
        enabled: enabledInput.checked,
      };
      if (protocol === 'vless') payload.flow = flowSelect.value;
      if (uuidInput?.value.trim()) payload.uuid = uuidInput.value.trim();
      if (passwordInput?.value.trim()) payload.password = passwordInput.value.trim();
      if (expirySelect.value === 'never') payload.expiresAt = null;
      else if (expirySelect.value === 'custom') {
        if (!expiryDate.value) throw new Error('请选择到期日期');
        payload.expiresAt = new Date(`${expiryDate.value}T23:59:59`).getTime();
      } else {
        payload.expiresInDays = Number(expirySelect.value);
      }
      if (subTokenInput.value.trim()) payload.subToken = subTokenInput.value.trim();
      const res = isEdit
        ? await api(`/clients/${client.id}`, { method: 'PATCH', body: payload })
        : await api(`/inbounds/${inboundId}/clients`, { method: 'POST', body: payload });
      toast('ok', isEdit ? '客户端已更新' : '客户端已添加');
      drawer.close();
      onSaved?.(res.client);
    } catch (err) {
      showError(err.message);
    } finally {
      saveBtn.disabled = false;
    }
  });
  requestAnimationFrame(() => nameInput.focus());
}

export default {
  async render(ctx) {
    let clients = [];
    let inbounds = [];
    let meta = ctx.meta;
    const page = { n: 1, q: '', inbound: 'all', status: 'all' };
    const tbody = h('tbody');
    const pager = h('div', { class: 'row between', style: { marginTop: '14px' } });
    const tableCard = h('div', { class: 'card' },
      h('div', { class: 'card-body', style: { padding: '0' } }, h('div', { class: 'table-wrap' },
        h('table', { class: 'data' },
          h('thead', null, h('tr', null,
            ...['客户端', '入站', '凭证', '流量', '到期', '状态', '操作'].map((x) => h('th', { class: x === '操作' ? 'right' : '' }, x)),
          )),
          tbody,
        ),
      )),
    );

    const search = h('input', { class: 'input', attrs: { placeholder: '搜索名称 / 邮箱…', type: 'search' } });
    const inboundFilter = h('select', { class: 'select', style: { width: '180px' } }, h('option', { value: 'all' }, '全部入站'));
    const statusFilter = h('select', { class: 'select', style: { width: '140px' } },
      h('option', { value: 'all' }, '全部状态'),
      h('option', { value: 'active' }, '正常'),
      h('option', { value: 'online' }, '在线'),
      h('option', { value: 'disabled' }, '已停用'),
      h('option', { value: 'expired' }, '已过期'),
      h('option', { value: 'over' }, '流量超额'),
    );
    const countEl = h('span', { class: 'small faint' });

    const addBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, svgIcon(icon('plus', 16)), '添加客户端');
    addBtn.addEventListener('click', async () => {
      if (!inbounds.length) { toast('err', '请先创建入站节点'); ctx.navigate('inbounds'); return; }
      const selected = await pickInbounds(inbounds);
      if (!selected.length) return;
      if (selected.length === 1) {
        openClientForm({ ctx, inboundId: selected[0].id, inbound: selected[0], onSaved: load });
      } else {
        openBulkClientForm({ ctx, inbounds: selected, onSaved: load });
      }
    });

    const toolbar = h('div', { class: 'toolbar' },
      h('div', { class: 'search' }, svgIcon(icon('search', 15)), search),
      inboundFilter,
      statusFilter,
      h('div', { class: 'spacer' }),
      countEl,
      addBtn,
    );

    function matches(client) {
      if (page.inbound !== 'all' && String(client.inboundId) !== page.inbound) return false;
      if (page.q) {
        const q = page.q.toLowerCase();
        if (!`${client.name} ${client.email} ${client.inboundRemark || ''}`.toLowerCase().includes(q)) return false;
      }
      const used = client.usedUp + client.usedDown;
      if (page.status === 'active' && (!client.enabled || (client.quotaBytes && used >= client.quotaBytes))) return false;
      if (page.status === 'online' && !client.online) return false;
      if (page.status === 'disabled' && client.enabled) return false;
      if (page.status === 'expired' && !(client.expiresAt && client.expiresAt <= Date.now())) return false;
      if (page.status === 'over' && !(client.quotaBytes && used >= client.quotaBytes)) return false;
      return true;
    }

    function row(client) {
      const used = client.usedUp + client.usedDown;
      const quota = client.quotaBytes;
      const percent = quota ? Math.min(100, (used / quota) * 100) : 0;
      const st = statusOf(client);
      const credential = client.uuid || client.password || '';
      const share = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '二维码 / 订阅' } }, svgIcon(icon('qr', 15)));
      const edit = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '编辑' } }, svgIcon(icon('edit', 15)));
      const reset = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '重置流量' } }, svgIcon(icon('refresh', 15)));
      const del = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '删除' } }, svgIcon(icon('trash', 15)));
      share.addEventListener('click', () => openClientShare(client.id, ctx));
      edit.addEventListener('click', () => {
        const inbound = inbounds.find((i) => i.id === client.inboundId);
        if (!inbound) return;
        openClientForm({ ctx, inboundId: inbound.id, inbound, client, onSaved: load });
      });
      reset.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: '重置流量', message: `将「${client.name}」的已用流量清零，并恢复因超额停用的状态？`, confirmText: '重置' }))) return;
        try { await api(`/clients/${client.id}/reset`, { method: 'POST' }); toast('ok', '流量已重置'); load(); } catch (err) { toast('err', err.message); }
      });
      del.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: '删除客户端', message: `确定删除「${client.name}」吗？对应订阅将立即失效。`, confirmText: '删除', danger: true }))) return;
        try { await api(`/clients/${client.id}`, { method: 'DELETE' }); toast('ok', '客户端已删除'); load(); } catch (err) { toast('err', err.message); }
      });
      return h('tr', null,
        h('td', null,
          h('div', { class: 'cell-main' }, h('span', { class: 'avatar-sm', style: { width: '24px', height: '24px', display: 'inline-grid', placeItems: 'center', borderRadius: '7px', background: 'rgba(99,102,241,.15)', color: '#c7d2fe', fontSize: '10px' } }, (client.name || 'U').slice(0, 1).toUpperCase()), client.name, client.online ? h('span', { class: 'live-dot' }) : null),
          h('div', { class: 'cell-sub mono truncate' }, client.email),
        ),
        h('td', null,
          h('div', { class: 'row gap-6' }, protocolTag(client.protocol), h('span', { class: 'tiny dim' }, client.inboundRemark)),
        ),
        h('td', null,
          h('div', { class: 'row gap-6' }, h('code', { class: 'mono tiny faint' }, credential ? shortUuid(credential, 10) : '—'), credential ? copyButton(credential, '凭证已复制') : null),
        ),
        h('td', null,
          h('div', { class: 'traffic-cell' },
            h('div', { class: 'nums' }, h('span', null, bytes(used)), h('span', null, quota ? `/ ${bytes(quota)}` : '不限')),
            quota ? h('div', { class: `progress thin ${percent > 90 ? 'danger' : percent > 70 ? 'warn' : ''}` }, h('i', { style: { width: `${percent}%` } })) : null,
          ),
        ),
        h('td', null,
          h('div', { class: 'tiny' }, client.expiresAt ? dateTime(client.expiresAt) : '永久'),
          client.expiresAt ? h('div', { class: 'tiny', style: { color: expireTone(client.expiresAt) === 'danger' ? 'var(--rose)' : expireTone(client.expiresAt) === 'warn' ? 'var(--amber)' : 'var(--faint)' } }, expireText(client.expiresAt)) : null,
        ),
        h('td', null, h('span', { class: `badge ${st.tone}` }, st.label)),
        h('td', null, h('div', { class: 'row-actions' }, share, edit, reset, del)),
      );
    }

    function paint() {
      const items = clients.filter(matches);
      const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
      page.n = Math.min(page.n, totalPages);
      const slice = items.slice((page.n - 1) * PAGE_SIZE, page.n * PAGE_SIZE);
      clear(tbody);
      if (!slice.length) {
        tbody.appendChild(h('tr', null, h('td', { attrs: { colspan: '7' } }, emptyState('users', '没有匹配的客户端', clients.length ? '调整筛选条件试试' : '添加客户端后即可生成订阅和二维码'))));
      } else {
        for (const c of slice) tbody.appendChild(row(c));
      }
      countEl.textContent = `${items.length} 个客户端`;
      clear(pager);
      pager.append(
        h('span', { class: 'tiny faint' }, `第 ${page.n} / ${totalPages} 页`),
        h('div', { class: 'row gap-6' },
          h('button', { class: 'btn btn-sm', attrs: { type: 'button', ...(page.n <= 1 ? { disabled: 'disabled' } : {}) }, on: { click: () => { page.n--; paint(); } } }, '上一页'),
          h('button', { class: 'btn btn-sm', attrs: { type: 'button', ...(page.n >= totalPages ? { disabled: 'disabled' } : {}) }, on: { click: () => { page.n++; paint(); } } }, '下一页'),
        ),
      );
    }

    async function load(quiet = false) {
      try {
        const [c, ib] = await Promise.all([api('/clients'), api('/inbounds')]);
        clients = c;
        inbounds = ib;
        ctx.refreshCounts({ clients: clients.length, inbounds: inbounds.length });
        const selected = page.inbound;
        inboundFilter.replaceChildren(
          h('option', { value: 'all' }, '全部入站'),
          ...inbounds.map((x) => h('option', { value: String(x.id), selected: String(x.id) === selected ? 'selected' : null }, `${x.remark} (${x.port})`)),
        );
        if (selected !== 'all' && inbounds.some((x) => String(x.id) === selected)) inboundFilter.value = selected;
        else { inboundFilter.value = 'all'; page.inbound = 'all'; }
        paint();
      } catch (err) {
        if (!quiet) toast('err', err.message);
      }
    }

    search.addEventListener('input', () => { page.q = search.value; page.n = 1; paint(); });
    inboundFilter.addEventListener('change', () => { page.inbound = inboundFilter.value; page.n = 1; paint(); });
    statusFilter.addEventListener('change', () => { page.status = statusFilter.value; page.n = 1; paint(); });

    ctx.setPage({ title: '客户端', eyebrow: 'CLIENTS', actions: [addBtn] });
    await load();
    const poll = setInterval(() => {
      if (document.hidden || document.querySelector('.drawer-backdrop, .modal-backdrop')) return;
      load(true);
    }, 6000);
    if (!inbounds.length) {
      return {
        el: h('div', { class: 'view' }, toolbar, h('div', { class: 'card' }, h('div', { class: 'card-body' }, emptyState('server', '还没有入站节点', '先创建入站，才能给客户端分配节点', h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button', on: { click: () => ctx.navigate('inbounds') } }, style: { marginTop: '8px' } }, '去创建入站'))))),
        destroy() { clearInterval(poll); },
      };
    }
    return { el: h('div', { class: 'view' }, toolbar, tableCard, pager), destroy() { clearInterval(poll); } };
  },
};

function pickInbounds(inbounds) {
  return new Promise((resolve) => {
    const selected = new Set();
    const next = h('button', { class: 'btn btn-primary', attrs: { type: 'button', disabled: 'disabled' } }, '下一步');
    const rows = inbounds.map((ib) => {
      const box = h('input', { attrs: { type: 'checkbox', value: String(ib.id) } });
      box.addEventListener('change', () => {
        if (box.checked) selected.add(ib.id); else selected.delete(ib.id);
        next.disabled = selected.size === 0;
        next.textContent = selected.size > 1 ? `批量添加 ${selected.size} 个` : '下一步';
      });
      const row = h('label', { class: 'pick-row' },
        box,
        h('div', { class: 'pick-main' },
          h('div', { class: 'small strong' }, ib.remark),
          h('div', { class: 'tiny faint' }, `${labelOf(ib.protocol)} · :${ib.port} · ${ib.clientCount || 0} 个客户端`),
        ),
        protocolTag(ib.protocol),
      );
      return row;
    });
    let settled = false;
    const finish = (value) => { if (settled) return; settled = true; modal.close(); resolve(value); };
    const selectAll = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, '全选');
    selectAll.addEventListener('click', () => {
      const all = selected.size !== inbounds.length;
      for (const box of modal.bodyEl.querySelectorAll('input[type="checkbox"]')) {
        box.checked = all;
        const id = Number(box.value);
        if (all) selected.add(id); else selected.delete(id);
      }
      next.disabled = selected.size === 0;
      next.textContent = selected.size > 1 ? `批量添加 ${selected.size} 个` : '下一步';
      selectAll.textContent = all ? '清空' : '全选';
    });
    const modal = openModal({
      title: '选择入站',
      subtitle: '可选多个入站，为同一个用户批量创建客户端',
      body: h('div', { class: 'stack gap-10' },
        h('div', { class: 'row between' }, h('span', { class: 'hint' }, '勾选多个入站后，将使用同一订阅令牌合并订阅'), selectAll),
        h('div', { class: 'pick-list' }, ...rows),
      ),
      footer: [
        h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => finish([]) } }, '取消'),
        next,
      ],
      width: '520px',
      onClose: () => { if (!settled) { settled = true; resolve([]); } },
    });
    next.addEventListener('click', () => finish(inbounds.filter((ib) => selected.has(ib.id))));
  });
}

export function openBulkClientForm({ ctx, inbounds, onSaved } = {}) {
  const errBox = h('div', { class: 'hidden' });
  const nameInput = h('input', { class: 'input', attrs: { placeholder: '例如：张三', maxlength: '40' } });
  const emailInput = h('input', { class: 'input', attrs: { placeholder: '留空自动生成', maxlength: '60' } });
  const quotaInput = h('input', { class: 'input', attrs: { type: 'number', min: '0', step: '0.1', value: '0' } });
  const limitInput = h('input', { class: 'input', attrs: { type: 'number', min: '0', value: '0' } });
  const noteInput = h('textarea', { class: 'textarea', attrs: { rows: '2', placeholder: '可选备注' } });
  const enabledInput = h('input', { attrs: { type: 'checkbox', checked: 'checked' } });
  const expirySelect = h('select', { class: 'select' },
    ...[['never', '永久'], ['7', '7 天'], ['30', '30 天'], ['90', '90 天'], ['180', '180 天'], ['365', '365 天'], ['custom', '自定义日期']].map(([v, l]) => h('option', { value: v, selected: v === '30' ? 'selected' : null }, l)),
  );
  const expiryDate = h('input', { class: 'input hidden', attrs: { type: 'date' } });
  const syncExpiry = () => expiryDate.classList.toggle('hidden', expirySelect.value !== 'custom');
  expirySelect.addEventListener('change', syncExpiry);
  const uuidInput = h('input', { class: 'input mono', attrs: { placeholder: '留空按协议自动生成', spellcheck: 'false' } });
  const passwordInput = h('input', { class: 'input mono', attrs: { placeholder: '留空按协议自动生成', spellcheck: 'false' } });

  const body = h('div', { class: 'stack gap-16' },
    errBox,
    banner('info', `将为 ${inbounds.length} 个节点创建同一个客户端`, `所有节点共用一个订阅令牌；客户端列表显示为一个账户，订阅链接会自动包含全部直连节点，总流量额度与到期时间在账户级统一共享统计。`),
    h('div', { class: 'pick-summary' }, ...inbounds.map((ib) => h('span', { class: 'badge' }, `${ib.remark} · ${labelOf(ib.protocol)}`))),
    h('div', { class: 'fieldset' },
      h('legend', null, '基本信息'),
      h('div', { class: 'form-grid' },
        field('名称', nameInput, { required: true }),
        field('邮箱标识', emailInput, { hint: '留空自动生成；多入站会添加唯一后缀' }),
      ),
    ),
    h('div', { class: 'fieldset' },
      h('legend', null, '流量与有效期'),
      h('div', { class: 'form-grid' },
        field('账户总流量额度（GB）', quotaInput, { hint: '0 表示不限制，跨所有节点共享此额度' }),
        field('有效期', expirySelect),
        expiryDate,
        field('IP 限制', limitInput, { hint: '目前仅记录' }),
      ),
    ),
    h('div', { class: 'fieldset' },
      h('legend', null, '状态'),
      h('div', { class: 'row between' },
        h('div', null, h('div', { class: 'small strong' }, '启用客户端'), h('div', { class: 'tiny faint' }, '批量创建后立即生效')),
        switchEl(true, (v) => { enabledInput.checked = v; }),
      ),
    ),
    h('details', { class: 'fieldset', style: { padding: '12px 14px' } },
      h('summary', { style: { cursor: 'pointer', color: 'var(--muted)', fontSize: '12.5px' } }, '高级与凭证'),
      h('div', { class: 'stack gap-12', style: { marginTop: '12px' } },
        field('UUID（可选）', uuidInput, { hint: '仅 VLESS / VMess / TUIC 使用' }),
        field('密码 / 用户密钥（可选）', passwordInput, { hint: '仅密码类协议使用；SS 会自动按密钥长度生成' }),
        field('备注', noteInput),
      ),
    ),
  );

  const saveBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, `创建客户端（${inbounds.length} 个节点）`);
  const drawer = openDrawer({
    title: '批量添加客户端',
    subtitle: `${inbounds.length} 个入站 · 同一订阅`,
    body,
    footer: [h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => drawer.close() } }, '取消'), saveBtn],
    width: '600px',
  });

  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    if (errBox.parentNode) errBox.remove();
    clear(errBox);
    errBox.className = 'banner danger';
    try {
      if (!nameInput.value.trim()) throw new Error('请填写客户端名称');
      const quota = Number(quotaInput.value || 0);
      if (quota < 0) throw new Error('流量额度不能为负数');
      const payload = {
        inboundIds: inbounds.map((ib) => ib.id),
        name: nameInput.value.trim(),
        email: emailInput.value.trim() || undefined,
        quotaBytes: Math.round(quota * 1024 ** 3),
        limitIp: Number(limitInput.value || 0),
        note: noteInput.value.trim(),
        enabled: enabledInput.checked,
      };
      if (uuidInput.value.trim()) payload.uuid = uuidInput.value.trim();
      if (passwordInput.value.trim()) payload.password = passwordInput.value.trim();
      if (expirySelect.value === 'never') payload.expiresAt = null;
      else if (expirySelect.value === 'custom') {
        if (!expiryDate.value) throw new Error('请选择到期日期');
        payload.expiresAt = new Date(`${expiryDate.value}T23:59:59`).getTime();
      } else {
        payload.expiresInDays = Number(expirySelect.value);
      }
      const res = await api('/clients/bulk', { method: 'POST', body: payload });
      toast('ok', `客户端已创建，包含 ${res.clients.length} 个节点`);
      drawer.close();
      onSaved?.(res.clients);
    } catch (err) {
      errBox.append(svgIcon(icon('alert-triangle', 18)), h('div', { class: 'b-body' }, err.message));
      body.prepend(errBox);
    } finally {
      saveBtn.disabled = false;
    }
  });
}


