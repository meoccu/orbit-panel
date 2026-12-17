import { h, svgIcon, clear } from './dom.js';
import { icon } from './icons.js';
import { api, setCsrf } from './api.js';
import { store, setState } from './store.js';
import { renderAuth } from './views/auth.js';
import { toast, openModal, field, qrSvg, copyButton, closeAllLayers } from './components.js';
import { copyText } from './format.js';
import Dashboard from './views/dashboard.js';
import Nodes from './views/nodes.js';
import Inbounds from './views/inbounds.js';
import Clients from './views/client-groups.js';
import Subscriptions from './views/subscriptions.js';
import Certificates from './views/certificates.js';
import Logs from './views/logs.js';
import Settings, { TABS } from './views/settings.js';

const VIEWS = { dashboard: Dashboard, nodes: Nodes, inbounds: Inbounds, clients: Clients, subscriptions: Subscriptions, certificates: Certificates, logs: Logs, settings: Settings };
const PAGE_META = {
  dashboard: '概览',
  nodes: '节点集群',
  inbounds: '入站节点',
  clients: '客户端与订阅',
  subscriptions: '共享订阅分组',
  certificates: '证书中心',
  logs: '运行日志',
  settings: '系统设置',
};
const NAV = [
  { route: 'dashboard', label: '概览', icon: 'dashboard' },
  { route: 'nodes', label: '节点集群', icon: 'nodes', count: 'nodes' },
  { route: 'inbounds', label: '入站节点', icon: 'server', count: 'inbounds' },
  { route: 'clients', label: '客户端与订阅', icon: 'users', count: 'clients' },
  { route: 'subscriptions', label: '共享订阅', icon: 'layers' },
  { route: 'certificates', label: '证书中心', icon: 'shield-check' },
  { route: 'logs', label: '运行日志', icon: 'terminal' },
  { route: 'settings', label: '系统设置', icon: 'settings' },
];

const state = { mounted: false, current: null, destroy: null, seq: 0, core: null, menuOpen: false };

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]').content = theme === 'dark' ? '#101012' : '#f5f5f7';
}

applyTheme(localStorage.getItem('orbit_theme') === 'dark' ? 'dark' : 'light');

function bootScreen() {
  return h('div', { class: 'boot-screen' },
    h('div', { class: 'orbit-loader' }, h('span')),
    h('p', null, '正在加载…'),
  );
}

function mountNode(node) {
  document.getElementById('app').replaceChildren(node);
}

function showAuth(mode, panelTitle = store.settings?.panel?.title) {
  state.seq++;
  state.destroy?.();
  closeAllLayers();
  state.menuOpen = false;
  shellRefs = {};
  setCsrf(null);
  setState({ user: null, session: null, settings: null, meta: null, dashboard: null, counts: {} });
  state.mounted = false;
  state.destroy = null;
  document.title = 'Orbit Panel';
  mountNode(renderAuth({ mode, panelTitle, onSuccess: () => boot() }));
}

function navItem(item) {
  const el = h('button', {
    class: 'nav-item', dataset: { route: item.route },
    on: { click: () => { location.hash = `#/${item.route}`; closeSidebar(); } },
  }, svgIcon(icon(item.icon, 18)), h('span', { class: 'nav-label' }, item.label));
  if (item.count) {
    const badge = h('span', { class: 'nav-badge hidden', dataset: { count: item.count } });
    el.appendChild(badge);
  }
  return el;
}

let shellRefs = {};

function buildShell() {
  const title = store.settings?.panel?.title || 'Orbit Panel';
  const search = h('input', { attrs: { type: 'search', placeholder: '搜索页面和设置', 'aria-label': '搜索页面和设置' } });
  const nav = h('nav', { class: 'nav', 'aria-label': '主导航' }, ...NAV.map(navItem));
  const settingsLinks = TABS.map(([key, label]) => navItem({ route: 'settings/' + key, label, icon: 'settings' }));
  const results = h('div', { class: 'nav-results', hidden: true }, ...settingsLinks);
  const noMatches = h('p', { class: 'muted small', hidden: true, role: 'status' }, '没有匹配的页面');
  function filterPages() {
    const query = search.value.trim().toLowerCase();
    nav.classList.toggle('filtered', !!query);
    results.hidden = !query;
    let matches = 0;
    for (const el of [...nav.children, ...settingsLinks]) {
      const label = el.querySelector('.nav-label').textContent;
      el.hidden = !label.toLowerCase().includes(query) && !el.dataset.route.includes(query);
      if (!el.hidden) matches++;
    }
    noMatches.hidden = matches > 0;
  }
  function resetSearch() { search.blur(); search.value = ''; filterPages(); }
  search.addEventListener('input', filterPages);
  search.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Enter') (nav.querySelector(':not([hidden]).nav-item') || results.querySelector('.nav-item:not([hidden])'))?.click();
    if (event.key === 'Escape' && search.value) { event.preventDefault(); resetSearch(); }
  });
  nav.addEventListener('click', resetSearch);
  results.addEventListener('click', resetSearch);
  const corePill = h('div', { class: 'core-pill', attrs: { role: 'button', tabindex: '0', title: '内核状态' } },
    h('span', { class: 'dot', id: 'coreDot' }),
    h('div', { class: 'meta' },
      h('div', { class: 'name' }, h('span', { id: 'coreName' }, 'sing-box'), h('span', { class: 'faint tiny', id: 'coreVersion' })),
      h('div', { class: 'sub', id: 'coreSub' }, '未连接'),
    ),
  );
  corePill.addEventListener('click', () => { location.hash = '#/settings/core'; closeSidebar(); });
  corePill.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); corePill.click(); } });

  const sidebar = h('aside', { class: 'sidebar', id: 'sidebar' },
    h('div', { class: 'brand' },
      h('img', { class: 'brand-mark', attrs: { src: '/assets/favicon.svg', alt: '' } }),
      h('div', { class: 'grow' },
        h('div', { class: 'brand-name', id: 'brandName' }, title),
      ),
    ),
    h('label', { class: 'nav-search' }, svgIcon(icon('search', 16)), search),
    nav, results, noMatches,
    h('div', { class: 'sidebar-foot' },
      corePill,
    ),
  );

  const pageTitle = h('h1', { class: 'page-title', id: 'pageTitle' }, '概览');
  const actions = h('div', { class: 'topbar-actions', id: 'topbarActions' });
  const savedTheme = document.documentElement.dataset.theme;
  const themeBtn = h('button', { class: 'icon-btn', attrs: { type: 'button', title: '切换深色/浅色主题', 'aria-label': '切换主题' } }, svgIcon(icon(savedTheme === 'light' ? 'moon' : 'sun', 17)));
  themeBtn.addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') || 'dark';
    const next = cur === 'dark' ? 'light' : 'dark';
    applyTheme(next);
    localStorage.setItem('orbit_theme', next);
    themeBtn.replaceChildren(svgIcon(icon(next === 'light' ? 'moon' : 'sun', 17)));
  });
  const menu = h('div', { class: 'menu hidden', id: 'userMenu' });
  const avatar = h('button', { class: 'avatar', attrs: { type: 'button', 'aria-label': '账户菜单', 'aria-expanded': 'false' } }, (store.user?.username || 'A').slice(0, 1).toUpperCase());
  avatar.addEventListener('click', (e) => { e.stopPropagation(); toggleUserMenu(); });
  const userMenuWrap = h('div', { class: 'user-menu' }, avatar, menu);

  const veil = h('div', { class: 'bg-veil', id: 'veil', style: { display: 'none' } });
  veil.addEventListener('click', closeSidebar);

  const topbar = h('header', { class: 'topbar' },
    h('button', { class: 'icon-btn mobile-menu', attrs: { type: 'button', 'aria-label': '切换侧栏', 'aria-controls': 'sidebar', title: '切换侧栏' }, on: { click: toggleSidebar } }, svgIcon(icon('sidebar', 20))),
    h('div', { class: 'topbar-left' }, pageTitle),
    actions,
    themeBtn,
    userMenuWrap,
  );
  const dock = h('nav', { class: 'dock', 'aria-label': '快捷导航' },
    ...NAV.slice(0, 4).map((item, i) => h('button', {
      dataset: { page: item.route }, on: { click: () => {
        if (location.hash === '#/' + item.route) window.scrollTo(0, 0);
        else location.hash = '#/' + item.route;
      } },
    }, svgIcon(icon(item.icon, 21)), ['概览', '节点', '入站', '客户端'][i])),
    h('button', { dataset: { page: 'more' }, 'aria-controls': 'sidebar', on: { click: toggleSidebar } },
      svgIcon(icon('more', 21)), '更多'),
  );
  const content = h('main', { class: 'content', id: 'content' });

  shellRefs = { sidebar, content, pageTitle, actions, menu, avatar, veil, coreDot: corePill.querySelector('#coreDot'), coreName: corePill.querySelector('#coreName'), coreVersion: corePill.querySelector('#coreVersion'), coreSub: corePill.querySelector('#coreSub'), brandName: sidebar.querySelector('#brandName') };
  document.title = `${title} · Orbit Panel`;
  return h('div', { class: localStorage.getItem('orbit_sidebar') === 'collapsed' ? 'shell collapsed' : 'shell' }, sidebar, veil, h('div', { class: 'main' }, topbar, content), dock);
}

function toggleSidebar() {
  if (!matchMedia('(max-width: 980px)').matches) {
    const collapsed = shellRefs.sidebar.closest('.shell').classList.toggle('collapsed');
    localStorage.setItem('orbit_sidebar', collapsed ? 'collapsed' : 'expanded');
    return;
  }
  const open = !shellRefs.sidebar.classList.contains('open');
  shellRefs.sidebar.classList.toggle('open', open);
  shellRefs.veil.style.display = open ? 'block' : 'none';
  document.querySelector('.main').inert = open;
  document.querySelector('.dock').inert = open;
  if (open) shellRefs.sidebar.querySelector('.nav-item.active')?.focus({ preventScroll: true });
}
function closeSidebar() {
  if (shellRefs.sidebar?.classList.contains('open')) {
    document.querySelector('.main').inert = false;
    document.querySelector('.dock').inert = false;
    document.querySelector('.mobile-menu').focus({ preventScroll: true });
  }
  shellRefs.sidebar?.classList.remove('open');
  if (shellRefs.veil) shellRefs.veil.style.display = 'none';
}

function toggleUserMenu(force) {
  const menu = shellRefs.menu;
  if (!menu) return;
  const open = force === undefined ? menu.classList.contains('hidden') : force;
  menu.classList.toggle('hidden', !open);
  shellRefs.avatar.setAttribute('aria-expanded', String(open));
  state.menuOpen = open;
  if (open) renderUserMenu();
}

function renderUserMenu() {
  const menu = shellRefs.menu;
  const admin = store.user || store.session?.admin || {};
  clear(menu);
  menu.append(
    h('div', { style: { padding: '10px 10px 8px' } },
      h('div', { class: 'strong' }, admin.username || 'admin'),
      h('div', { class: 'tiny faint' }, admin.totpEnabled ? '已启用两步验证' : '未启用两步验证'),
    ),
    h('div', { class: 'divider', style: { margin: '4px 0 6px' } }),
    h('button', { attrs: { type: 'button' }, on: { click: () => { toggleUserMenu(false); openPasswordModal(); } } }, svgIcon(icon('lock', 15)), '修改密码'),
    h('button', { attrs: { type: 'button' }, on: { click: () => { toggleUserMenu(false); openTotpModal(); } } }, svgIcon(icon('shield-check', 15)), '两步验证'),
    h('div', { class: 'divider', style: { margin: '6px 0' } }),
    h('button', { class: 'danger', attrs: { type: 'button' }, on: { click: logout } }, svgIcon(icon('log-out', 15)), '退出登录'),
  );
}

async function logout() {
  toggleUserMenu(false);
  try { await api('/auth/logout', { method: 'POST' }); } catch (err) {
    if (state.mounted) toast('err', '退出失败，请重试。' + err.message);
    return;
  }
  location.hash = '';
  showAuth('login');
}

async function openPasswordModal() {
  const current = h('input', { class: 'input', attrs: { type: 'password', autocomplete: 'current-password' } });
  const next = h('input', { class: 'input', attrs: { type: 'password', autocomplete: 'new-password' } });
  const confirm = h('input', { class: 'input', attrs: { type: 'password', autocomplete: 'new-password' } });
  const err = h('div', { class: 'error-text hidden' });
  const save = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, '保存');
  const modal = openModal({
    title: '修改密码',
    subtitle: '修改后其他设备上的登录会话将立即失效',
    body: h('div', { class: 'stack' },
      field('当前密码', current, { required: true }),
      field('新密码', next, { required: true, hint: '至少 8 位字符' }),
      field('确认新密码', confirm, { required: true }),
      err,
    ),
    footer: [h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => modal.close() } }, '取消'), save],
    width: '460px',
  });
  save.addEventListener('click', async () => {
    err.classList.add('hidden');
    if (next.value !== confirm.value) { err.textContent = '两次输入的新密码不一致'; err.classList.remove('hidden'); return; }
    save.disabled = true;
    save.textContent = '保存中…';
    try {
      const res = await api('/auth/password', { method: 'POST', body: { currentPassword: current.value, newPassword: next.value } });
      setCsrf(res.csrf);
      toast('ok', '密码已更新');
      modal.close();
    } catch (e) {
      err.textContent = e.message;
      err.classList.remove('hidden');
    } finally {
      save.disabled = false;
      save.textContent = '保存';
    }
  });
}

async function openTotpModal() {
  const admin = store.user || store.session?.admin;
  const body = h('div', { class: 'stack' });
  const modal = openModal({ title: '两步验证', subtitle: '使用 TOTP 应用保护面板登录', body, width: '480px' });
  if (admin?.totpEnabled) {
    const password = h('input', { class: 'input', attrs: { type: 'password', autocomplete: 'current-password' } });
    const code = h('input', { class: 'input mono', attrs: { inputmode: 'numeric', maxlength: '6', placeholder: '6 位验证码' } });
    const err = h('div', { class: 'error-text hidden' });
    const disable = h('button', { class: 'btn btn-danger', attrs: { type: 'button' } }, '关闭两步验证');
    body.append(
      h('div', { class: 'banner info' }, svgIcon(icon('shield-check', 18)), h('div', { class: 'b-body' }, '当前账号已启用两步验证。关闭前需要确认密码与动态验证码。')),
      field('登录密码', password),
      field('动态验证码', code),
      err,
      h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, disable),
    );
    disable.addEventListener('click', async () => {
      err.classList.add('hidden');
      disable.disabled = true;
      try {
        await api('/auth/totp/disable', { method: 'POST', body: { password: password.value, code: code.value.trim() } });
        admin.totpEnabled = false;
        toast('ok', '已关闭两步验证');
        modal.close();
      } catch (e) {
        err.textContent = e.message;
        err.classList.remove('hidden');
      } finally { disable.disabled = false; }
    });
    return;
  }
  let setup;
  try {
    setup = await api('/auth/totp/setup', { method: 'POST' });
  } catch (e) {
    body.append(h('div', { class: 'error-text' }, e.message));
    return;
  }
  const code = h('input', { class: 'input mono', attrs: { inputmode: 'numeric', maxlength: '6', placeholder: '输入应用中的 6 位验证码' } });
  const err = h('div', { class: 'error-text hidden' });
  const enable = h('button', { class: 'btn btn-primary', attrs: { type: 'button' } }, '启用');
  body.append(
    h('div', { class: 'inline-media' },
      (() => { const b = h('div', { class: 'qr-box' }); b.innerHTML = qrSvg(setup.otpauth); return b; })(),
      h('div', { class: 'stack gap-10' },
        h('div', { class: 'small dim' }, '1. 打开 Google Authenticator、1Password 或 Microsoft Authenticator'),
        h('div', { class: 'small dim' }, '2. 扫描左侧二维码，或手动输入密钥'),
        h('div', { class: 'link-value' }, h('code', null, setup.secret), copyButton(setup.secret, '密钥已复制')),
      ),
    ),
    field('验证码', code),
    err,
    h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, enable),
  );
  enable.addEventListener('click', async () => {
    err.classList.add('hidden');
    enable.disabled = true;
    try {
      await api('/auth/totp/enable', { method: 'POST', body: { code: code.value.trim() } });
      admin.totpEnabled = true;
      toast('ok', '两步验证已启用');
      modal.close();
    } catch (e) {
      err.textContent = e.message;
      err.classList.remove('hidden');
    } finally { enable.disabled = false; }
  });
}

export function setCoreStatus(core) {
  if (core?.binaryExists === false && core.state === 'stopped') core = { ...core, state: 'missing' };
  state.core = core;
  if (!shellRefs.coreDot) return;
  const dot = shellRefs.coreDot;
  dot.className = 'dot';
  if (core?.state === 'running') dot.classList.add('ok');
  else if (core?.state === 'error' || core?.state === 'missing') dot.classList.add('err');
  else dot.classList.add('warn');
  shellRefs.coreName.textContent = 'sing-box';
  shellRefs.coreVersion.textContent = core?.version ? `v${core.version}` : '';
  const labels = { running: '运行中', stopped: '已停止', starting: '启动中', stopping: '停止中', error: '异常', missing: '未安装' };
  shellRefs.coreSub.textContent = core ? `${labels[core.state] || core.state}${core.uptimeMs ? ' · ' + Math.floor(core.uptimeMs / 60000) + ' 分钟' : ''}` : '未连接';
}

function updateCounts() {
  for (const el of document.querySelectorAll('.nav-badge[data-count]')) {
    const key = el.dataset.count;
    const value = store.counts?.[key] || 0;
    el.textContent = value;
    el.classList.toggle('hidden', !value);
  }
}

function setPage({ title, actions = [] }) {
  if (!shellRefs.pageTitle) return;
  shellRefs.pageTitle.textContent = title;
  clear(shellRefs.actions);
  for (const action of actions) if (action) shellRefs.actions.appendChild(action);
  document.title = `${title} · ${store.settings?.panel?.title || 'Orbit Panel'}`;
}

function updateNav(route) {
  const page = NAV.slice(0, 4).some(item => item.route === route) ? route : 'more';
  for (const el of document.querySelectorAll('.dock button')) {
    if (el.dataset.page === page) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }
  for (const el of document.querySelectorAll('.nav-item')) {
    const active = el.dataset.route === route;
    el.classList.toggle('active', active);
    if (active) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }
}

function errorView(err) {
  return h('div', { class: 'card pad', style: { maxWidth: '560px', margin: '40px auto' } },
    h('div', { class: 'stack' },
      h('div', { class: 'row', style: { color: 'var(--rose)' } }, svgIcon(icon('alert-triangle', 20)), h('b', null, '页面加载失败')),
      h('p', { class: 'muted' }, err?.message || '未知错误'),
      h('button', { class: 'btn btn-sm', attrs: { type: 'button' }, on: { click: () => state.mounted ? renderRoute(true) : boot() } }, svgIcon(icon('refresh', 14)), '重试'),
    ),
  );
}

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [name, ...rest] = raw.split('/');
  return { name: Object.hasOwn(VIEWS, name) ? name : 'dashboard', sub: rest[0] || '' };
}

async function renderRoute(force = false) {
  if (!state.mounted) return;
  closeAllLayers();
  const { name, sub } = parseHash();
  const seq = ++state.seq;
  const meta = PAGE_META[name] || PAGE_META.dashboard;
  setPage({ title: meta });
  updateNav(name);
  if (state.current !== name) window.scrollTo(0, 0);
  state.current = name;
  if (state.destroy) { try { state.destroy(); } catch { /* ignore */ } state.destroy = null; }
  const content = shellRefs.content;
  clear(content);
  content.appendChild(h('div', { class: 'boot-screen', style: { minHeight: '40vh' } }, h('div', { class: 'orbit-loader' }, h('span'))));
  try {
    const view = VIEWS[name];
    // A slow response from the previous route must not replace the active toolbar.
    const scoped = Object.create(ctx);
    for (const key of ['setPage', 'setCoreStatus', 'refreshCounts']) {
      scoped[key] = (...args) => { if (seq === state.seq) ctx[key](...args); };
    }
    const result = await view.render(scoped, { sub });
    if (seq !== state.seq) { result?.destroy?.(); return; }
    clear(content);
    if (result && result.el instanceof Node) content.appendChild(result.el);
    else if (result instanceof Node) content.appendChild(result);
    if (result?.activate) result.activate();
    if (result?.destroy) {
      const cleanup = result.destroy;
      state.destroy = () => { try { cleanup(); } catch { /* ignore */ } };
    }
  } catch (err) {
    if (seq !== state.seq) return;
    console.error(err);
    clear(content);
    content.appendChild(errorView(err));
  }
  void force;
}

const ctx = {
  get session() { return store.session; },
  get user() { return store.user; },
  get meta() { return store.meta; },
  get settings() { return store.settings; },
  api,
  toast,
  navigate(route, sub) { location.hash = `#/${route}${sub ? '/' + sub : ''}`; },
  setPage,
  setCoreStatus,
  setState,
  refresh() { return renderRoute(true); },
  updateSettings(settings) {
    setState({ settings });
    if (shellRefs.brandName && settings?.panel?.title) shellRefs.brandName.textContent = settings.panel.title;
  },
  refreshCounts(partial) { setState({ counts: { ...store.counts, ...partial } }); updateCounts(); },
  confirm: async (opts) => {
    const { confirmDialog } = await import('./components.js');
    return confirmDialog(opts);
  },
};

async function boot() {
  document.getElementById('app').replaceChildren(bootScreen());
  let session;
  try {
    session = await api('/auth/session');
  } catch (err) {
    console.error(err);
    document.getElementById('app').replaceChildren(errorView(err));
    return;
  }
  if (session.setupRequired) { showAuth('setup'); return; }
  if (!session.authenticated) { showAuth('login', session.panel?.title); return; }
  setCsrf(session.csrf);
  setState({ session, user: session.admin });
  try {
    const [meta, settings] = await Promise.all([api('/meta'), api('/settings')]);
    setState({ meta, settings });
    if (Array.isArray(meta?.nodes)) {
      setState({ counts: { ...store.counts, nodes: meta.nodes.length } });
    }
  } catch (err) {
    console.error('加载面板元数据失败', err);
  }
  mountNode(buildShell());
  state.mounted = true;
  updateCounts();
  window.removeEventListener('hashchange', onHash);
  window.addEventListener('hashchange', onHash);

  await renderRoute();
  refreshCore();
}

document.addEventListener('click', (event) => {
  if (state.menuOpen && !event.target.closest('.user-menu')) toggleUserMenu(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  if (state.menuOpen) { toggleUserMenu(false); shellRefs.avatar.focus(); }
  closeSidebar();
});
matchMedia('(max-width: 980px)').addEventListener('change', closeSidebar);

function onHash() { renderRoute(); }

async function refreshCore() {
  try {
    const res = await api('/core/status');
    setCoreStatus(res.core);
  } catch { /* ignore */ }
}

window.addEventListener('orbit:unauthorized', () => {
  if (!state.mounted) return;
  state.mounted = false;
  toast('err', '登录会话已失效，请重新登录');
  showAuth('login');
});

setInterval(() => {
  if (!state.mounted || document.hidden) return;
  refreshCore();
}, 15000);

boot();
