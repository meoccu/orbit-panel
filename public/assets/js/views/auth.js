import { h, svgIcon } from '../dom.js';
import { icon } from '../icons.js';
import { api, setCsrf } from '../api.js';
import { setState } from '../store.js';

const VERSION = '1.0.0';

function passwordInput(name, placeholder, autocomplete) {
  const input = h('input', { class: 'input', attrs: { type: 'password', name, placeholder, autocomplete, required: 'required', spellcheck: 'false' } });
  const toggle = h('button', {
    class: 'icon-btn', attrs: { type: 'button', 'aria-label': '显示密码', tabindex: '-1' },
    on: { click: () => {
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      toggle.replaceChildren(svgIcon(icon(show ? 'eye-off' : 'eye', 17)));
    } },
  }, svgIcon(icon('eye', 17)));
  const wrap = h('div', { class: 'input-affix' }, input, h('span', { class: 'affix' }, toggle));
  return { input, wrap };
}

export function renderAuth({ mode = 'login', onSuccess }) {
  const isSetup = mode === 'setup';
  const title = isSetup ? '初始化面板' : '欢迎回来';
  const sub = isSetup ? '创建第一个管理员账号，开启你的节点控制台' : '登录以管理你的 sing-box 节点';
  const errBox = h('div', { class: 'auth-error hidden' });
  const submit = h('button', { class: 'btn btn-primary', attrs: { type: 'submit' }, style: { height: '42px', width: '100%' } }, isSetup ? '创建并进入' : '登 录');

  const username = h('input', { class: 'input', attrs: { name: 'username', placeholder: 'admin', autocomplete: 'username', required: 'required', spellcheck: 'false' } });
  const pw = passwordInput('password', isSetup ? '至少 8 位字符' : '输入密码', isSetup ? 'new-password' : 'current-password');
  const confirm = passwordInput('confirm', '再次输入密码', 'new-password');
  const panelTitle = h('input', { class: 'input', attrs: { name: 'title', placeholder: 'Orbit Panel', maxlength: '40' } });
  const totp = h('input', { class: 'input mono', attrs: { name: 'totp', placeholder: '6 位动态验证码', inputmode: 'numeric', maxlength: '6', autocomplete: 'one-time-code' } });
  const totpField = h('label', { class: 'field hidden' }, h('span', { class: 'label' }, '两步验证码'), totp);

  const form = h('form', { class: 'auth-form', attrs: { novalidate: 'novalidate' } },
    h('label', { class: 'field' }, h('span', { class: 'label' }, '用户名'), username),
    h('label', { class: 'field' }, h('span', { class: 'label' }, '密码'), pw.wrap),
    isSetup ? h('label', { class: 'field' }, h('span', { class: 'label' }, '确认密码'), confirm.wrap) : null,
    isSetup ? h('label', { class: 'field' }, h('span', { class: 'label' }, '面板名称'), panelTitle) : null,
    totpField,
    errBox,
    submit,
  );

  const showError = (msg) => {
    errBox.textContent = msg;
    errBox.classList.remove('hidden');
  };

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    errBox.classList.add('hidden');
    submit.disabled = true;
    submit.textContent = isSetup ? '正在初始化…' : '正在登录…';
    try {
      let result;
      if (isSetup) {
        if (pw.input.value !== confirm.input.value) throw new Error('两次输入的密码不一致');
        if (pw.input.value.length < 8) throw new Error('密码至少 8 位');
        result = await api('/auth/setup', {
          method: 'POST',
          body: { username: username.value.trim(), password: pw.input.value, title: panelTitle.value.trim() || undefined },
        });
      } else {
        result = await api('/auth/login', {
          method: 'POST',
          body: { username: username.value.trim(), password: pw.input.value, totp: totp.value.trim() || undefined },
        });
      }
      setCsrf(result.csrf);
      setState({ session: { authenticated: true, admin: result.admin, csrf: result.csrf, panel: result.panel }, user: result.admin });
      onSuccess?.();
    } catch (err) {
      if (err.code === 'TOTP_REQUIRED') {
        totpField.classList.remove('hidden');
        totp.focus();
      }
      showError(err.message || '操作失败');
    } finally {
      submit.disabled = false;
      submit.textContent = isSetup ? '创建并进入' : '登 录';
    }
  });

  const card = h('div', { class: 'auth-card' },
    h('div', { class: 'auth-logo' },
      h('img', { attrs: { src: '/assets/favicon.svg', width: '58', height: '58', alt: 'Orbit Panel' } }),
      h('h1', null, title),
      h('p', null, sub),
    ),
    isSetup ? h('div', { class: 'banner info', style: { marginBottom: '18px' } },
      svgIcon(icon('shield', 18)),
      h('div', { class: 'b-body' }, '数据保存在本机 SQLite 中，面板仅监听你配置的地址。'),
    ) : null,
    form,
    h('div', { class: 'auth-foot' },
      `Orbit Panel v${VERSION}`,
      h('span', { class: 'dot-sep' }, '·'),
      h('a', { attrs: { href: 'https://github.com/SagerNet/sing-box', target: '_blank', rel: 'noreferrer' } }, 'sing-box'),
    ),
  );

  const el = h('div', { class: 'auth-wrap' }, h('div', { class: 'auth-glow' }), card);
  requestAnimationFrame(() => username.focus());
  return el;
}
