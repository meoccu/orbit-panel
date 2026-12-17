import { h, svgIcon, clear } from '../dom.js';
import { icon } from '../icons.js';
import { api } from '../api.js';
import { toast, openModal, field, banner, emptyState, copyButton, qrBox, confirmDialog } from '../components.js';
import { copyText } from '../format.js';

export default {
  async render(ctx) {
    let settings = ctx.settings || await api('/settings');
    let personalGroups = await api('/subscriptions');
    let customGroups = await api('/subscription-groups');
    let clients = await api('/clients');
    ctx.setState({ settings });

    const hostInput = h('input', { class: 'input', attrs: { placeholder: 'node.example.com', value: settings.sub?.host || '' } });
    const saveHost = h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' } }, '保存');
    const hostHint = h('div', { class: 'hint' });
    const customBody = h('div');
    const groupBody = h('div');
    const stats = h('div', { class: 'row gap-14 wrap' });

    const publicBase = settings.panel?.publicUrl || window.location.origin;

    const hostCard = h('div', { class: 'card' },
      h('div', { class: 'card-head' },
        h('div', { class: 'grow' },
          h('div', { class: 'card-title' }, svgIcon(icon('globe', 17)), '订阅域名'),
          h('div', { class: 'card-sub' }, '生成分享链接时使用的节点地址；留空则自动使用当前面板域名'),
        ),
        h('span', { class: 'badge' }, 'Sub Host'),
      ),
      h('div', { class: 'card-body stack gap-12' },
        h('div', { class: 'row gap-8', style: { alignItems: 'flex-start' } },
          h('div', { class: 'grow' }, hostInput, hostHint),
          saveHost,
        ),
        h('div', { class: 'grid cols-3', style: { gap: '10px' } },
          h('div', { class: 'kpi' }, h('div', { class: 'grow' }, h('div', { class: 'k' }, '更新间隔'), h('div', { class: 'v' }, `${settings.sub?.intervalHours || 12} 小时`))),
          h('div', { class: 'kpi' }, h('div', { class: 'grow' }, h('div', { class: 'k' }, '订阅格式'), h('div', { class: 'v tiny', style: { fontSize: '12.5px' } }, [settings.sub?.enableClash && 'Clash', settings.sub?.enableSingbox && 'sing-box', settings.sub?.enableJson && 'JSON'].filter(Boolean).join(' · ') || '仅 Base64'))),
          h('div', { class: 'kpi' }, h('div', { class: 'grow' }, h('div', { class: 'k' }, '面板地址'), h('div', { class: 'v tiny mono', style: { fontSize: '11.5px' } }, publicBase.replace(/^https?:\/\//, '')))),
        ),
        h('div', { class: 'row gap-8' },
          h('span', { class: 'tiny faint' }, '订阅路径：'),
          h('code', { class: 'mono tiny faint' }, `/sub/<token>`),
          h('span', { class: 'tiny faint' }, '· 支持 `subscription-userinfo` 流量与到期头信息'),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' }, on: { click: () => ctx.navigate('settings', 'sub') } }, svgIcon(icon('settings', 14)), '订阅设置'),
        ),
      ),
    );

    function updateHostHint() {
      const host = hostInput.value.trim();
      hostHint.textContent = host ? `订阅链接中的节点地址将使用 ${host}（可被入站级外部地址覆盖）` : `未设置时使用面板域名 ${location.hostname}；如果面板与节点不在同一台机器，请务必填写节点域名。`;
    }
    hostInput.addEventListener('input', updateHostHint);
    updateHostHint();

    saveHost.addEventListener('click', async () => {
      saveHost.disabled = true;
      try {
        const res = await api('/settings', { method: 'PATCH', body: { sub: { host: hostInput.value.trim() } } });
        settings = res.settings;
        ctx.updateSettings(settings);
        ctx.setState({ settings });
        toast('ok', '订阅域名已保存');
        [personalGroups, customGroups] = await Promise.all([api('/subscriptions'), api('/subscription-groups')]);
        paint();
        updateHostHint();
      } catch (err) {
        toast('err', err.message);
      } finally { saveHost.disabled = false; }
    });

    function copyBtn(url, label) {
      const b = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button', title: label } }, svgIcon(icon('copy', 13)), label);
      b.addEventListener('click', () => copyText(url, `${label} 已复制`));
      return b;
    }

    function openQr(url, title, subtitle) {
      openModal({
        title: '订阅二维码',
        subtitle: subtitle || title,
        body: h('div', { class: 'stack gap-12', style: { alignItems: 'center' } },
          qrBox(url),
          h('div', { class: 'link-value', style: { width: '100%' } }, h('code', null, url)),
          h('div', { class: 'row gap-8' }, copyButton(url, '订阅地址已复制')),
          h('div', { class: 'tiny faint' }, '将订阅地址导入 v2rayN / Shadowrocket / Clash Verge 即可'),
        ),
        width: '460px',
      });
    }

    function openGroupForm(group = null) {
      const isEdit = Boolean(group);
      const selected = new Set(group?.memberIds || []);
      const nameInput = h('input', { class: 'input', attrs: { placeholder: '例如：家庭共享、香港节点', maxlength: '40' }, value: group?.name || '' });
      const list = h('div', { class: 'pick-list' });
      const selectedLabel = h('span', { class: 'tiny faint' }, `已选 ${selected.size} 个`);
      const rows = clients.map((client) => {
        const box = h('input', { attrs: { type: 'checkbox', checked: selected.has(client.id) ? 'checked' : null } });
        box.addEventListener('change', () => {
          if (box.checked) selected.add(client.id); else selected.delete(client.id);
          selectedLabel.textContent = `已选 ${selected.size} 个`;
        });
        const row = h('label', { class: 'pick-row' },
          box,
          h('div', { class: 'pick-main' },
            h('div', { class: 'small strong' }, client.name),
            h('div', { class: 'tiny faint' }, `${client.inboundRemark || ''} · ${client.email}`),
          ),
          client.enabled ? h('span', { class: 'badge ok' }, '正常') : h('span', { class: 'badge danger' }, '停用'),
        );
        return row;
      });
      if (rows.length) list.append(...rows);
      else list.appendChild(emptyState('users', '还没有客户端', '请先在客户端页创建客户端'));

      const save = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, isEdit ? '保存分组' : '创建分组');
      const modal = openModal({
        title: isEdit ? `编辑分组 · ${group.name}` : '新建订阅分组',
        subtitle: '自由组合客户端；同一客户端可以属于多个分组',
        body: h('div', { class: 'stack gap-12' },
          banner('info', '自定义组合', '分组只决定订阅包含哪些客户端，不会修改客户端的个人订阅；增删成员后重新拉取订阅即可。'),
          field('分组名称', nameInput, { required: true }),
          h('div', { class: 'row between' }, h('span', { class: 'small strong' }, '包含的客户端'), selectedLabel),
          rows.length ? h('div', { class: 'pick-list', style: { maxHeight: '38vh' } }, ...rows) : emptyState('users', '还没有客户端', '请先在客户端页创建客户端'),
        ),
        footer: [h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => modal.close() } }, '取消'), save],
        width: '620px',
      });
      save.addEventListener('click', async () => {
        save.disabled = true;
        try {
          if (!nameInput.value.trim()) throw new Error('请填写分组名称');
          if (!selected.size) throw new Error('请至少选择一个客户端');
          const body = { name: nameInput.value.trim(), clientIds: [...selected] };
          if (isEdit) await api(`/subscription-groups/${group.id}`, { method: 'PATCH', body });
          else await api('/subscription-groups', { method: 'POST', body });
          toast('ok', isEdit ? '分组已更新' : '分组已创建');
          modal.close();
          customGroups = await api('/subscription-groups');
          paint();
        } catch (err) {
          toast('err', err.message);
        } finally { save.disabled = false; }
      });
    }

    function customRow(group) {
      const qr = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '二维码' } }, svgIcon(icon('qr', 15)));
      qr.addEventListener('click', () => openQr(group.urls.base64, '订阅二维码', group.name));
      const edit = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '编辑 / 增删客户端' } }, svgIcon(icon('edit', 15)));
      edit.addEventListener('click', async () => { clients = await api('/clients'); openGroupForm(group); });
      const rotate = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '重置令牌' } }, svgIcon(icon('refresh', 15)));
      rotate.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: '重置分组令牌', message: `「${group.name}」的旧订阅地址会立即失效，确定继续？`, confirmText: '重置', danger: true }))) return;
        try {
          await api(`/subscription-groups/${group.id}/rotate`, { method: 'POST' });
          customGroups = await api('/subscription-groups');
          paint();
          toast('ok', '分组令牌已重置');
        } catch (err) { toast('err', err.message); }
      });
      const del = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '删除分组' } }, svgIcon(icon('trash', 15)));
      del.addEventListener('click', async () => {
        if (!(await confirmDialog({ title: '删除分组', message: `删除「${group.name}」只会移除该分组，不会删除客户端。`, confirmText: '删除', danger: true }))) return;
        try {
          await api(`/subscription-groups/${group.id}`, { method: 'DELETE' });
          customGroups = await api('/subscription-groups');
          paint();
          toast('ok', '分组已删除');
        } catch (err) { toast('err', err.message); }
      });
      return h('tr', null,
        h('td', null,
          h('div', { class: 'cell-main' }, group.name),
          h('div', { class: 'cell-sub mono' }, `${group.token.slice(0, 10)}… · ${group.clients.length} 个客户端`),
        ),
        h('td', null,
          h('div', { class: 'small' }, group.clients.map((c) => c.name).join('、') || '—'),
          h('div', { class: 'cell-sub' }, [...new Set(group.clients.map((c) => c.inboundRemark).filter(Boolean))].join('、')),
        ),
        h('td', null, group.enabled ? h('span', { class: 'badge ok' }, '可用') : h('span', { class: 'badge danger' }, '全部停用')),
        h('td', { style: { maxWidth: '320px' } }, h('div', { class: 'link-value' }, h('code', null, group.urls.base64))),
        h('td', null, h('div', { class: 'row-actions' }, qr, copyBtn(group.urls.base64, 'Base64'), copyBtn(group.urls.clash, 'Clash'), copyBtn(group.urls.singbox, 'sing-box'), edit, rotate, del)),
      );
    }

    function paintCustom() {
      clear(customBody);
      if (!customGroups.length) {
        customBody.appendChild(emptyState('layers', '还没有自定义分组', '从已有客户端中自由组合，生成一个可增删成员的订阅地址', h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' }, on: { click: () => openGroupForm() }, style: { marginTop: '8px' } }, '新建分组')));
        return;
      }
      customBody.appendChild(h('div', { class: 'table-wrap' }, h('table', { class: 'data' },
        h('thead', null, h('tr', null, ...['分组', '客户端 / 节点', '状态', '订阅地址', ''].map((x) => h('th', { class: x === '' ? 'right' : '' }, x)))),
        h('tbody', null, ...customGroups.map(customRow)),
      )));
    }

    function groupRow(group) {
      const urls = group.urls;
      const qr = h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '二维码' } }, svgIcon(icon('qr', 15)));
      qr.addEventListener('click', () => openQr(urls.base64, '订阅二维码', group.names.join('、')));
      return h('tr', null,
        h('td', null,
          h('div', { class: 'cell-main mono' }, `${group.token.slice(0, 10)}…`),
          h('div', { class: 'cell-sub' }, `${group.clients} 个客户端`),
        ),
        h('td', null,
          h('div', { class: 'small' }, group.names.join('、')),
          h('div', { class: 'cell-sub' }, group.inbounds.join('、')),
        ),
        h('td', null, group.enabled ? h('span', { class: 'badge ok' }, '可用') : h('span', { class: 'badge danger' }, '已停用')),
        h('td', { style: { maxWidth: '320px' } }, h('div', { class: 'link-value' }, h('code', null, urls.base64))),
        h('td', null, h('div', { class: 'row-actions' }, qr, copyBtn(urls.base64, 'Base64'), copyBtn(urls.clash, 'Clash'), copyBtn(urls.singbox, 'sing-box'))),
      );
    }

    function paintPersonal() {
      clear(groupBody);
      if (!personalGroups.length) {
        groupBody.appendChild(emptyState('link', '还没有客户端订阅', '创建客户端后会自动生成独立订阅令牌',
          h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' }, on: { click: () => ctx.navigate('clients') }, style: { marginTop: '8px' } }, '去创建客户端')));
        return;
      }
      groupBody.appendChild(h('div', { class: 'table-wrap' }, h('table', { class: 'data' },
        h('thead', null, h('tr', null, ...['令牌', '客户端 / 节点', '状态', '订阅地址', ''].map((x) => h('th', { class: x === '' ? 'right' : '' }, x)))),
        h('tbody', null, ...personalGroups.map(groupRow)),
      )));
    }

    function paint() {
      clear(stats);
      stats.append(
        h('span', { class: 'badge violet' }, `${customGroups.length} 个自定义分组`),
        h('span', { class: 'badge' }, `${personalGroups.length} 个客户端订阅`),
        h('span', { class: 'badge ' + (settings.sub?.host ? 'ok' : 'warn') }, settings.sub?.host ? `节点地址 ${settings.sub.host}` : '未设置节点地址'),
      );
      paintCustom();
      paintPersonal();
    }

    paint();
    const poll = setInterval(async () => {
      if (document.hidden || document.querySelector('.modal-backdrop')) return;
      try {
        [personalGroups, customGroups] = await Promise.all([api('/subscriptions'), api('/subscription-groups')]);
        paint();
      } catch { /* transient reconnect */ }
    }, 6000);
    const createBtn = h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' } }, svgIcon(icon('plus', 14)), '新建分组');
    createBtn.addEventListener('click', async () => { clients = await api('/clients'); openGroupForm(); });
    ctx.setPage({
      title: '订阅服务',
      eyebrow: 'SUBSCRIPTIONS',
      actions: [createBtn, h('button', { class: 'btn btn-sm', attrs: { type: 'button' }, on: { click: () => ctx.navigate('settings', 'sub') } }, svgIcon(icon('settings', 14)), '订阅设置')],
    });

    return {
      destroy() { clearInterval(poll); },
      el: h('div', { class: 'view' },
        hostCard,
        h('div', { class: 'card', style: { marginTop: '18px' } },
          h('div', { class: 'card-head' },
            h('div', { class: 'grow' },
              h('div', { class: 'card-title' }, svgIcon(icon('box', 17)), '自定义订阅分组'),
              h('div', { class: 'card-sub' }, '从客户端中自由组合，支持随时增删成员；同一客户端可属于多个分组'),
            ),
            stats,
          ),
          h('div', { class: 'card-body', style: { paddingTop: '10px' } }, customBody),
        ),
        h('div', { class: 'card', style: { marginTop: '18px' } },
          h('div', { class: 'card-head' },
            h('div', { class: 'grow' },
              h('div', { class: 'card-title' }, svgIcon(icon('link', 17)), '客户端订阅'),
              h('div', { class: 'card-sub' }, '每个客户端独立令牌；同一客户端合并多个节点可通过自定义分组实现'),
            ),
          ),
          h('div', { class: 'card-body', style: { paddingTop: '10px' } }, groupBody),
        ),
        h('div', { class: 'banner info', style: { marginTop: '18px' } },
          svgIcon(icon('info', 18)),
          h('div', { class: 'b-body' },
            h('div', { class: 'b-title' }, '客户端导入说明'),
            h('div', null, '复制 Base64 订阅地址到 v2rayN / v2rayNG / Shadowrocket；Clash 地址用于 Clash Verge / Mihomo；sing-box 地址返回可直接运行的客户端配置。订阅响应包含 upload / download / total / expire 头信息。'),
          ),
        ),
      ),
    };
  },
};
