import { h, svgIcon, clear } from '../dom.js';
import { icon } from '../icons.js';
import { api } from '../api.js';
import { dateTime } from '../format.js';
import { toast, openDrawer, field, banner, emptyState, confirmDialog } from '../components.js';

const CERT_STATUS = {
  valid: ['正常有效', 'ok'],
  expiring: ['即将到期', 'warn'],
  expired: ['已过期', 'danger'],
  unknown: ['未知', ''],
};

function openImportCertDrawer(onSaved) {
  const domainInput = h('input', { class: 'input', attrs: { placeholder: '留空自动从证书 CN/SAN 读取，例如 node.example.com' } });
  const certInput = h('textarea', { class: 'textarea mono', attrs: { rows: '7', spellcheck: 'false', placeholder: '-----BEGIN CERTIFICATE-----\n...\n-----END CERTIFICATE-----' } });
  const keyInput = h('textarea', { class: 'textarea mono', attrs: { rows: '7', spellcheck: 'false', placeholder: '-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----' } });
  const saveBtn = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, svgIcon(icon('shield-check', 15)), '校验并保存证书');

  function makeFileLoader(targetTextarea, label) {
    const fileInput = h('input', { attrs: { type: 'file', accept: '.pem,.crt,.cer,.key' }, style: { display: 'none' } });
    fileInput.addEventListener('change', async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      targetTextarea.value = await f.text();
      toast('info', `已载入 ${f.name}`);
    });
    const btn = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, svgIcon(icon('upload', 13)), label);
    btn.addEventListener('click', () => fileInput.click());
    return h('div', { class: 'row gap-6' }, btn, fileInput);
  }

  const drawer = openDrawer({
    title: '导入 TLS 证书',
    subtitle: '系统会自动校验 PEM 格式、证书与私钥密码学配对、SAN 域名覆盖及到期时间',
    width: '640px',
    body: h('div', { class: 'stack gap-14' },
      banner('info', '自动下发给远程节点', '保存在控制面的证书会在生成节点 sing-box 配置时自动注入给匹配的 TLS/Hysteria2/TUIC/AnyTLS 入站，无需手动在每台 VPS 配置证书路径。'),
      field('域名（可选）', domainInput, { hint: '如填写域名，系统会校验其是否在证书 CN/SAN 覆盖范围内' }),
      field('证书链 PEM（fullchain.pem）', h('div', { class: 'stack gap-6' }, makeFileLoader(certInput, '从文件载入证书'), certInput), { required: true }),
      field('私钥 PEM（privkey.pem）', h('div', { class: 'stack gap-6' }, makeFileLoader(keyInput, '从文件载入私钥'), keyInput), { required: true }),
    ),
    footer: [
      h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => drawer.close() } }, '取消'),
      saveBtn,
    ],
  });

  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    try {
      const res = await api('/certificates', {
        method: 'POST',
        body: { domain: domainInput.value.trim(), certPem: certInput.value.trim(), keyPem: keyInput.value.trim() },
      });
      toast('ok', `证书 ${res.certificate?.domain || ''} 校验通过并已保存`);
      drawer.close();
      onSaved?.();
    } catch (err) {
      toast('err', err.message);
    } finally { saveBtn.disabled = false; }
  });
}

export default {
  name: 'certificates',
  async render(ctx) {
    let certs = [];
    const kpiRow = h('div', { class: 'grid cols-4' });
    const tableWrap = h('div');
    const addBtn = h('button', { class: 'btn btn-sm btn-primary', attrs: { type: 'button' } }, svgIcon(icon('plus', 15)), '导入证书');
    const refreshBtn = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('refresh', 14)), '刷新');

    addBtn.addEventListener('click', () => openImportCertDrawer(() => load()));
    refreshBtn.addEventListener('click', () => load());

    function paint() {
      clear(kpiRow);
      const valid = certs.filter((c) => c.status === 'valid').length;
      const expiring = certs.filter((c) => c.status === 'expiring').length;
      const expired = certs.filter((c) => c.status === 'expired').length;
      for (const [label, val, tone] of [
        ['证书总数', certs.length, ''],
        ['正常有效', valid, 'var(--emerald)'],
        ['30天内到期', expiring, expiring ? 'var(--amber)' : ''],
        ['已过期', expired, expired ? 'var(--rose)' : ''],
      ]) {
        kpiRow.appendChild(h('div', { class: 'card stat' },
          h('div', { class: 'stat-label' }, label),
          h('div', { class: 'stat-value num', style: tone ? { color: tone } : {} }, String(val)),
        ));
      }

      clear(tableWrap);
      if (!certs.length) {
        tableWrap.appendChild(h('div', { class: 'card' }, h('div', { class: 'card-body' },
          emptyState('shield-check', '暂无托管证书', '导入证书后可自动校验私钥配对、监控到期并在新建 TLS/Hysteria2/TUIC 入站时一键选用', addBtn))));
        return;
      }

      const table = h('table', { class: 'data' },
        h('thead', null, h('tr', null, ...['域名 / SAN', '签发机构', '来源', '到期时间', '状态', '操作'].map((t) => h('th', null, t)))),
        h('tbody', null, ...certs.map((c) => {
          const [sLabel, sTone] = CERT_STATUS[c.status] || ['未知', ''];
          const del = c.id ? h('button', { class: 'icon-btn btn-sm', attrs: { type: 'button', title: '删除证书' } }, svgIcon(icon('trash', 15))) : null;
          del?.addEventListener('click', async () => {
            if (!(await confirmDialog({ title: '删除证书', message: `确定删除「${c.domain}」的托管证书吗？`, confirmText: '删除', danger: true }))) return;
            try { await api(`/certificates/${c.id}`, { method: 'DELETE' }); toast('ok', '证书已删除'); load(); } catch (err) { toast('err', err.message); }
          });
          return h('tr', null,
            h('td', null,
              h('div', { class: 'cell-main mono' }, c.domain),
              c.san?.length ? h('div', { class: 'cell-sub mono tiny' }, c.san.slice(0, 4).join(', ')) : null,
            ),
            h('td', { class: 'tiny dim' }, c.issuer || '—'),
            h('td', null, h('span', { class: `badge ${c.source === 'uploaded' ? 'info' : ''}` }, c.source === 'uploaded' ? '控制面托管' : '本地同步')),
            h('td', { class: 'nowrap tiny num' },
              h('div', null, c.notAfter ? dateTime(c.notAfter) : '—'),
              c.daysRemaining !== null && c.daysRemaining !== undefined
                ? h('div', { class: 'faint' }, c.daysRemaining <= 0 ? '已过期' : `剩余 ${c.daysRemaining} 天`)
                : null,
            ),
            h('td', null, h('span', { class: `badge ${sTone}` }, sLabel)),
            h('td', null, del || h('span', { class: 'tiny faint' }, '只读')),
          );
        })),
      );
      tableWrap.appendChild(h('div', { class: 'card' }, h('div', { class: 'table-wrap' }, table)));
    }

    async function load() {
      try {
        certs = await api('/certificates');
        paint();
      } catch (err) {
        toast('err', err.message);
      }
    }

    ctx.setPage({ title: '证书中心', eyebrow: 'CERTIFICATES', actions: [addBtn, refreshBtn] });
    await load();
    return { el: h('div', { class: 'view stack gap-16' }, kpiRow, tableWrap) };
  },
};
