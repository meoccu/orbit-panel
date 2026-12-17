import { h, svgIcon, clear } from '../dom.js';
import { icon } from '../icons.js';
import { api } from '../api.js';
import { relTime } from '../format.js';
import { toast, openModal, openDrawer, field, banner, emptyState, confirmDialog, copyButton } from '../components.js';

const STATUS_MAP = {
  online: ['在线', 'ok'],
  offline: ['离线', 'danger'],
  pending: ['待接入', 'warn'],
  maintenance: ['维护中', 'warn'],
  draining: ['排空中', 'warn'],
};

function parseEndpointsPreview(publicHost) {
  if (!publicHost) return [];
  return String(publicHost)
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((raw) => {
      const [addr, label] = raw.split(/[|#]/);
      const clean = (addr || '').trim();
      const isV6 = clean.includes(':') && !clean.match(/^[^[\]]+:\d+$/);
      const isV4 = /^\d{1,3}(\.\d{1,3}){3}(:\d+)?$/.test(clean);
      return { addr: clean, label: (label || '').trim(), isV6, isV4 };
    });
}

function splitPublicHost(publicHost) {
  const eps = parseEndpointsPreview(publicHost);
  let ipv4 = '';
  let ipv6 = '';
  const extra = [];
  for (const ep of eps) {
    if (ep.isV4 && !ipv4 && (!ep.label || ep.label === 'IPv4')) ipv4 = ep.addr;
    else if (ep.isV6 && !ipv6 && (!ep.label || ep.label === 'IPv6')) ipv6 = ep.addr.replace(/^\[|\]$/g, '');
    else extra.push(ep.label ? `${ep.addr}|${ep.label}` : ep.addr);
  }
  return { ipv4, ipv6, extra: extra.join('\n') };
}

function combinePublicHost(ipv4, ipv6, extra) {
  const out = [];
  if (ipv4.trim()) out.push(`${ipv4.trim()}|IPv4`);
  if (ipv6.trim()) out.push(`${ipv6.trim().replace(/^\[|\]$/g, '')}|IPv6`);
  for (const line of String(extra || '').split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean)) {
    out.push(line);
  }
  return out.join(', ');
}

function showTokenResultModal(res) {
  const origin = window.location.origin;
  const cmd = res.installCommand || `curl -fsSL ${origin}/agent/install.sh | sudo bash -s -- --panel ${origin} --token ${res.agentToken}`;
  const modal = openModal({
    title: `纯节点 Agent 凭据已生成 · ${res.node?.name || ''}`,
    subtitle: '该 Token 仅显示一次，请复制到目标 Linux VPS 执行（一机一 Token）',
    width: '700px',
    body: h('div', { class: 'stack gap-14' },
      banner('info', '最小权限隔离 + 直连零延迟', '此命令仅在 VPS 安装独立的 orbit-agent.mjs 与 sing-box，不包含任何 WebUI 源码或管理凭据；该 Token 仅限 /agent/v1/* 接口，无法访问任何 /api/* 管理接口，且用户 VPN 流量直连该节点 IPv4/IPv6，不经过控制面中转。'),
      field('节点专属 Agent Token（仅限本节点）', h('div', { class: 'link-value' }, h('code', { class: 'mono wrap' }, res.agentToken), copyButton(res.agentToken, 'Token 已复制'))),
      field('Linux 一键安装并启动纯节点 Agent（复制到 VPS 终端执行）', h('div', { class: 'stack gap-6' },
        h('div', { class: 'code-block mono wrap' }, cmd),
        h('div', { class: 'row between' },
          h('span', { class: 'tiny faint' }, '安装完成后回到本页点击「刷新检查 Agent 上线」即可看到在线状态与自动探测的 IPv4/IPv6'),
          copyButton(cmd, '安装命令已复制'),
        ),
      )),
    ),
    footer: [h('button', { class: 'btn btn-primary', attrs: { type: 'button' }, on: { click: () => modal.close() } }, '我已保存')],
  });
}

function openCreateNodeModal(onCreated) {
  const nameInput = h('input', { class: 'input', attrs: { placeholder: '例如 hk-01 / jp-edge', maxlength: '40' } });
  const regionInput = h('input', { class: 'input', attrs: { placeholder: '例如 HK / JP / US / SG', maxlength: '40' } });
  const v4Input = h('input', { class: 'input mono', attrs: { placeholder: '例如 203.0.113.10（留空可在 Agent 上线后自动探测）' } });
  const v6Input = h('input', { class: 'input mono', attrs: { placeholder: '例如 2001:db8::10（支持 IPv6 双栈直连，可留空自动探测）' } });
  const extraInput = h('textarea', {
    class: 'textarea mono',
    attrs: { rows: '2', placeholder: '可选：其他直连域名或带标签地址，例如 hk.example.com|域名直连' },
  });
  const saveBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, svgIcon(icon('plus', 15)), '创建并分配 Token');
  const modal = openModal({
    title: '新增服务器节点',
    subtitle: '每台 VPS 节点分配独立隔离 Token，支持 IPv4 / IPv6 双栈直连',
    width: '600px',
    body: h('div', { class: 'stack gap-14' },
      h('div', { class: 'form-grid' },
        field('节点名称', nameInput, { required: true }),
        field('地区标识', regionInput, { hint: '展示在订阅详情页与节点卡片' }),
      ),
      h('div', { class: 'form-grid' },
        field('直连 IPv4 地址（可选）', v4Input, { hint: '留空时 Agent 首次上线将自动探测并填入' }),
        field('直连 IPv6 地址（可选）', v6Input, { hint: '支持纯 IPv6 或双栈 VPS，留空自动探测' }),
      ),
      field('附加直连端点 / 域名（可选）', extraInput, {
        hint: '支持 地址|标签 或 地址:端口|标签，逗号或换行分隔；客户端将直连此处地址',
      }),
    ),
    footer: [
      h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => modal.close() } }, '取消'),
      saveBtn,
    ],
  });

  saveBtn.addEventListener('click', async () => {
    const name = nameInput.value.trim();
    if (!name) { toast('err', '请输入节点名称'); return; }
    saveBtn.disabled = true;
    try {
      const publicHost = combinePublicHost(v4Input.value, v6Input.value, extraInput.value);
      const res = await api('/nodes', {
        method: 'POST',
        body: { name, region: regionInput.value.trim(), publicHost },
      });
      modal.close();
      toast('ok', `节点 ${name} 已创建`);
      showTokenResultModal(res);
      onCreated?.();
    } catch (err) {
      toast('err', err.message);
    } finally {
      saveBtn.disabled = false;
    }
  });
}

function openNodeDetailDrawer(ctx, node, onChanged) {
  const split = splitPublicHost(node.publicHost);
  const nameInput = h('input', { class: 'input', value: node.name });
  const regionInput = h('input', { class: 'input', value: node.region || '' });
  const v4Input = h('input', { class: 'input mono', value: split.ipv4, attrs: { placeholder: '例如 203.0.113.10' } });
  const v6Input = h('input', { class: 'input mono', value: split.ipv6, attrs: { placeholder: '例如 2001:db8::10' } });
  const extraInput = h('textarea', { class: 'textarea mono', attrs: { rows: '2', placeholder: '附加直连域名或带标签地址，例如 hk.example.com|主线' } }, split.extra);
  const statusSelect = h('select', { class: 'select' },
    ...['online', 'offline', 'pending', 'maintenance', 'draining'].map((s) =>
      h('option', { value: s, selected: node.status === s }, (STATUS_MAP[s] || [s])[0])),
  );

  const detectedV4 = node.metrics?.ipv4 || '';
  const detectedV6 = node.metrics?.ipv6 || '';
  const adoptBtn = (detectedV4 || detectedV6)
    ? h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, svgIcon(icon('globe', 14)), '一键采用探测到的 v4/v6')
    : null;
  adoptBtn?.addEventListener('click', () => {
    if (detectedV4) v4Input.value = detectedV4;
    if (detectedV6) v6Input.value = detectedV6;
    toast('ok', '已填入 Agent 自动探测的 IPv4 / IPv6，点击保存即可生效');
  });

  const cmdWrap = h('div', { class: 'stack gap-8' }, h('div', { class: 'tiny faint' }, '加载命令历史中…'));
  const saveBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, '保存节点信息');

  async function refreshCommands() {
    try {
      const cmds = await api(`/nodes/${node.id}/commands?limit=15`);
      clear(cmdWrap);
      if (!cmds.length) {
        cmdWrap.appendChild(h('div', { class: 'tiny faint' }, '暂无远程命令记录'));
        return;
      }
      const table = h('table', { class: 'data' },
        h('thead', null, h('tr', null, ...['命令', 'Revision', '状态', '时间'].map((t) => h('th', null, t)))),
        h('tbody', null, ...cmds.map((c) => h('tr', null,
          h('td', { class: 'mono tiny' }, c.type),
          h('td', { class: 'num tiny' }, c.revision ? `#${c.revision}` : '—'),
          h('td', null, h('span', { class: `badge ${c.status === 'applied' ? 'ok' : c.status === 'failed' ? 'danger' : 'warn'}` }, c.status),
            c.lastError ? h('div', { class: 'tiny', style: { color: 'var(--rose)' } }, c.lastError) : null),
          h('td', { class: 'tiny faint' }, relTime(c.createdAt)),
        ))),
      );
      cmdWrap.appendChild(h('div', { class: 'table-wrap' }, table));
    } catch (err) {
      clear(cmdWrap);
      cmdWrap.appendChild(h('div', { class: 'tiny', style: { color: 'var(--rose)' } }, err.message));
    }
  }

  const pushBtn = h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' } }, svgIcon(icon('upload', 14)), '立即推送配置');
  const restartBtn = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('refresh', 14)), '重启远程内核');
  const diagBtn = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('activity', 14)), '收集诊断与探测 IP');
  const rotateBtn = h('button', { class: 'btn btn-sm btn-danger', attrs: { type: 'button' } }, svgIcon(icon('key', 14)), '轮换 Token / 重获命令');

  pushBtn.addEventListener('click', async () => {
    try {
      const res = await api(`/nodes/${node.id}/push-config`, { method: 'POST', body: { force: true } });
      toast('ok', res.skipped ? '配置无变化，已跳过重启' : `已下发配置 rev#${res.revision}`);
      refreshCommands();
      onChanged?.();
    } catch (err) { toast('err', err.message); }
  });
  restartBtn.addEventListener('click', async () => {
    try {
      await api(`/nodes/${node.id}/commands`, { method: 'POST', body: { type: 'restart_core' } });
      toast('ok', '已下发重启 sing-box 命令');
      refreshCommands();
    } catch (err) { toast('err', err.message); }
  });
  diagBtn.addEventListener('click', async () => {
    try {
      await api(`/nodes/${node.id}/commands`, { method: 'POST', body: { type: 'collect_diagnostics' } });
      toast('ok', '已下发诊断与 IPv4/IPv6 探测命令');
      refreshCommands();
    } catch (err) { toast('err', err.message); }
  });
  rotateBtn.addEventListener('click', async () => {
    if (!(await confirmDialog({ title: '轮换节点 Token', message: `轮换后「${node.name}」的旧 Token 立即失效，将生成新的纯节点安装命令。确定继续吗？`, confirmText: '轮换', danger: true }))) return;
    try {
      const res = await api(`/nodes/${node.id}/rotate-token`, { method: 'POST' });
      showTokenResultModal(res);
      onChanged?.();
    } catch (err) { toast('err', err.message); }
  });

  const drawer = openDrawer({
    title: `节点详情 · ${node.name}`,
    subtitle: `${node.nodeUid} · rev#${node.lastRevision || 0} / desired#${node.desiredRevision || 0}`,
    width: '680px',
    body: h('div', { class: 'stack gap-16' },
      h('div', { class: 'row gap-8 wrap' }, pushBtn, restartBtn, diagBtn, rotateBtn),
      (detectedV4 || detectedV6) ? h('div', { class: 'banner info' },
        svgIcon(icon('globe', 18)),
        h('div', { class: 'b-body' },
          h('div', { class: 'b-title' }, 'Agent 自动探测到的公网直连地址'),
          h('div', { class: 'row gap-8 wrap', style: { marginTop: '6px' } },
            detectedV4 ? h('span', { class: 'badge ok mono' }, `IPv4: ${detectedV4}`) : h('span', { class: 'badge' }, 'IPv4: 未探测到'),
            detectedV6 ? h('span', { class: 'badge info mono' }, `IPv6: ${detectedV6}`) : h('span', { class: 'badge' }, 'IPv6: 未探测到'),
            adoptBtn,
          ),
        ),
      ) : null,
      h('div', { class: 'form-grid' },
        field('节点名称', nameInput, { required: true }),
        field('地区标识', regionInput),
        field('运营状态', statusSelect, { hint: '设为「维护中」或「排空中」会自动从客户端订阅剔除' }),
      ),
      h('div', { class: 'form-grid' },
        field('直连 IPv4 地址', v4Input),
        field('直连 IPv6 地址', v6Input),
      ),
      field('附加直连端点 / 域名（可选）', extraInput, { hint: '格式：地址|标签 或 地址:端口|标签，逗号或换行分隔' }),
      h('div', { class: 'divider' }),
      h('div', { class: 'strong small' }, '远程命令下发历史'),
      cmdWrap,
    ),
    footer: [
      h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => drawer.close() } }, '关闭'),
      saveBtn,
    ],
  });

  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    try {
      const publicHost = combinePublicHost(v4Input.value, v6Input.value, extraInput.value);
      await api(`/nodes/${node.id}`, {
        method: 'PATCH',
        body: {
          name: nameInput.value.trim(),
          region: regionInput.value.trim(),
          publicHost,
          status: statusSelect.value,
        },
      });
      toast('ok', '节点配置已保存');
      drawer.close();
      onChanged?.();
    } catch (err) {
      toast('err', err.message);
    } finally { saveBtn.disabled = false; }
  });

  refreshCommands();
}

export default {
  name: 'nodes',
  async render(ctx) {
    let list = [];
    const grid = h('div', { class: 'inbound-grid' });
    const statusStrip = h('div', { class: 'row gap-8 wrap' });
    const addBtn = h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' } }, svgIcon(icon('plus', 15)), '新增节点');
    const refreshBtn = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('refresh', 14)), '刷新检查 Agent 上线');

    addBtn.addEventListener('click', () => openCreateNodeModal(() => load(false)));
    refreshBtn.addEventListener('click', async () => {
      refreshBtn.disabled = true;
      try {
        await load(false, true);
      } finally {
        refreshBtn.disabled = false;
      }
    });

    function nodeCard(n) {
      const eff = n.effectiveStatus || n.status || 'pending';
      const [label, tone] = STATUS_MAP[eff] || [eff, ''];
      const eps = parseEndpointsPreview(n.publicHost);
      const metrics = n.metrics || {};

      const manageBtn = h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' } }, svgIcon(icon('settings', 14)), '管理 / v4v6');
      const pushBtn = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, svgIcon(icon('upload', 14)), '推送配置');
      const delBtn = n.isLocal ? null : h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '删除节点' } }, svgIcon(icon('trash', 15)));

      manageBtn.addEventListener('click', () => openNodeDetailDrawer(ctx, n, () => load(true)));
      pushBtn.addEventListener('click', async () => {
        try {
          const res = await api(`/nodes/${n.id}/push-config`, { method: 'POST', body: { force: false } });
          toast('ok', res.skipped ? `${n.name} 配置已是最新` : `已推送 rev#${res.revision} 至 ${n.name}`);
          load(true);
        } catch (err) { toast('err', err.message); }
      });
      delBtn?.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: '删除节点', message: `确定删除节点「${n.name}」？删除后该节点 Agent 凭据立即失效。`, confirmText: '删除', danger: true }))) return;
        try { await api(`/nodes/${n.id}`, { method: 'DELETE' }); toast('ok', '节点已删除'); load(true); } catch (err) { toast('err', err.message); }
      });

      const hasV4 = eps.some((e) => e.isV4) || Boolean(metrics.ipv4);
      const hasV6 = eps.some((e) => e.isV6) || Boolean(metrics.ipv6);

      return h('div', { class: 'card inbound-card node-cluster-card' },
        h('div', { class: 'inbound-top' },
          h('div', { class: 'stat-icon' }, svgIcon(icon('nodes', 19))),
          h('div', { class: 'inbound-title grow' },
            h('h3', null, n.name, n.region ? h('span', { class: 'badge info' }, n.region) : null, h('span', { class: `badge ${tone}` }, label)),
            h('div', { class: 'sub' },
              h('span', null, n.coreVersion ? `sing-box ${n.coreVersion}` : (n.isLocal ? '本机直管节点' : '等待 Agent 连接')),
              h('span', null, n.lastSeenAt ? `心跳 ${relTime(n.lastSeenAt)}` : '尚未上报心跳'),
            ),
          ),
          h('span', { class: `dot ${tone === 'ok' ? 'ok' : tone === 'danger' ? 'err' : 'warn'}` }),
        ),
        h('div', { class: 'inbound-stats' },
          h('div', { class: 's' }, h('div', { class: 'k' }, '配置版本'), h('div', { class: 'v num' }, `r${n.lastRevision || 0}/${n.desiredRevision || 0}`)),
          h('div', { class: 's' }, h('div', { class: 'k' }, 'CPU'), h('div', { class: 'v num' }, metrics.cpu !== undefined ? `${metrics.cpu}%` : '—')),
          h('div', { class: 's' }, h('div', { class: 'k' }, '内存'), h('div', { class: 'v num' }, metrics.memory !== undefined ? `${metrics.memory}%` : '—')),
        ),
        h('div', { style: { padding: '0 16px 12px' } },
          h('div', { class: 'row gap-6 wrap' },
            h('span', { class: `badge ${hasV4 ? 'ok' : ''}` }, hasV4 ? `IPv4 ✓` : 'IPv4 未配置'),
            h('span', { class: `badge ${hasV6 ? 'info' : ''}` }, hasV6 ? `IPv6 ✓` : 'IPv6 未配置'),
            ...eps.map((ep) =>
              h('span', { class: `badge ${ep.isV6 ? 'info' : 'ok'} mono`, title: ep.addr }, ep.addr)),
          ),
          (!eps.length && (metrics.ipv4 || metrics.ipv6))
            ? h('div', { class: 'tiny faint mt-4 mono' }, `Agent 探测：${[metrics.ipv4, metrics.ipv6].filter(Boolean).join(' · ')}`)
            : (!eps.length ? h('div', { class: 'tiny mt-4', style: { color: 'var(--amber)' } }, '等待 Agent 上线自动探测 IPv4/IPv6，或点击「管理 / v4v6」手动填写') : null),
          n.revisionLag > 0 ? h('div', { class: 'tiny mt-4', style: { color: 'var(--amber)' } }, `待同步：落后控制面 ${n.revisionLag} 个版本`) : null,
          n.clockSkewWarning ? h('div', { class: 'tiny mt-4', style: { color: 'var(--rose)' } }, `时钟偏差过大 (${Math.round(n.clockSkewMs / 1000)}s)`) : null,
        ),
        h('div', { class: 'inbound-foot' }, manageBtn, pushBtn, h('div', { class: 'spacer' }), delBtn),
      );
    }

    function paint() {
      const online = list.filter((n) => (n.effectiveStatus || n.status) === 'online').length;
      const pending = list.filter((n) => (n.effectiveStatus || n.status) === 'pending').length;
      const offline = list.length - online - pending;
      clear(statusStrip);
      statusStrip.append(
        h('span', { class: `badge ${online > 0 ? 'ok' : 'warn'}` }, `在线 ${online} 台`),
        pending ? h('span', { class: 'badge warn' }, `待接入 ${pending} 台`) : null,
        offline ? h('span', { class: 'badge danger' }, `离线 ${offline} 台`) : null,
        h('span', { class: 'tiny faint' }, `最近检查：${new Date().toLocaleTimeString()} · 每 5 秒自动检测 Agent 上线`),
      );
      clear(grid);
      if (!list.length) {
        grid.appendChild(emptyState('nodes', '还没有服务器节点', '点击右上角「新增节点」，为每台 VPS 分配独立隔离 Token 与 IPv4/IPv6 直连地址', addBtn));
        return;
      }
      for (const n of list) grid.appendChild(nodeCard(n));
    }

    async function load(quiet = false, announce = false) {
      try {
        list = await api('/nodes');
        ctx.refreshCounts({ nodes: list.length });
        paint();
        if (announce) {
          const online = list.filter((n) => (n.effectiveStatus || n.status) === 'online').length;
          const pending = list.filter((n) => (n.effectiveStatus || n.status) === 'pending').length;
          const offline = list.length - online - pending;
          toast(online > 0 ? 'ok' : 'info', `Agent 上线检查完成：${online} 台在线 · ${pending} 台待接入 · ${offline} 台离线`);
        }
      } catch (err) {
        if (!quiet) toast('err', err.message);
      }
    }

    ctx.setPage({ title: '节点集群', eyebrow: 'AGENT NODES', actions: [refreshBtn, addBtn] });
    await load();
    const poll = setInterval(() => {
      if (document.hidden || document.querySelector('.drawer-backdrop, .modal-backdrop')) return;
      load(true);
    }, 5000);
    return {
      destroy() { clearInterval(poll); },
      el: h('div', { class: 'view stack gap-14' },
        banner('info', '直连多节点 Agent 架构（权限严格隔离）', '每台 VPS 运行独立纯节点 orbit-agent（无 WebUI 源码，Token 仅限 /agent/v1/*，无法访问面板管理 API）；用户拉取订阅后直连节点公网 IPv4/IPv6，控制面不参与数据面转发。'),
        statusStrip,
        grid,
      ),
    };
  },
};
