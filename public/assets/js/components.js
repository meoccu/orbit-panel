import { h, svgIcon } from './dom.js';
import { icon } from './icons.js';
import { copyText, labelOf, toneOf } from './format.js';

const layers = [];
let keyBound = false;
function bindKeys() {
  if (keyBound) return;
  keyBound = true;
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !layers.length) return;
    e.preventDefault();
    const top = layers[layers.length - 1];
    if (top && top.close) top.close();
  });
}
bindKeys();

export function closeAllLayers() {
  while (layers.length) {
    const layer = layers[layers.length - 1];
    try { layer.close(); } catch { layers.pop(); }
  }
}

export function toast(type, message, title = '') {
  const root = document.getElementById('toasts');
  if (!root) return;
  const typeClass = type === 'ok' ? 'ok' : type === 'err' ? 'err' : 'info';
  const iconName = type === 'ok' ? 'check' : type === 'err' ? 'alert-triangle' : 'info';
  const el = h('div', { class: `toast ${typeClass}`, role: 'status' },
    svgIcon(icon(iconName, 18), 'ico'),
    h('div', { class: 'grow' }, title ? h('b', null, title) : null, h('span', null, message)),
    h('button', { class: 'toast-x', attrs: { type: 'button', 'aria-label': '关闭' } }, svgIcon(icon('x', 16))),
  );
  root.appendChild(el);
  const kill = () => el.remove();
  el.addEventListener('click', kill);
  setTimeout(kill, type === 'err' ? 10000 : 3500);
  return el;
}

function syncLayers() {
  document.getElementById('app').inert = layers.length > 0;
  const root = document.getElementById('modal-root');
  for (const el of root.children) el.inert = el !== root.lastElementChild;
}

function closeButton(onClick) {
  return h('button', {
    class: 'icon-btn',
    attrs: { type: 'button', 'aria-label': '关闭' },
    on: { click: onClick },
  }, svgIcon(icon('x', 17)));
}

export function openModal({ title, subtitle = '', body, footer = null, width = '', onClose = null } = {}) {
  const root = document.getElementById('modal-root');
  const backdrop = h('div', { class: 'modal-backdrop' });
  const previous = document.activeElement;
  const modal = h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1', style: width ? { width } : undefined });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    backdrop.remove();
    const idx = layers.indexOf(layer);
    if (idx >= 0) layers.splice(idx, 1);
    syncLayers();
    if (previous?.isConnected) previous.focus();
    if (typeof onClose === 'function') onClose();
  };
  const head = h('div', { class: 'modal-head' },
    h('div', { class: 'grow' }, h('div', { class: 'modal-title' }, title), subtitle ? h('div', { class: 'modal-sub' }, subtitle) : null),
    closeButton(close),
  );
  const content = h('div', { class: 'modal-body' }, body);
  modal.append(head, content);
  if (footer) modal.append(h('div', { class: 'modal-foot' }, footer));
  backdrop.appendChild(modal);
  root.appendChild(backdrop);
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(); });
  const layer = { close };
  layers.push(layer);
  syncLayers();
  requestAnimationFrame(() => {
    const focusable = modal.querySelector('input, textarea, select, button.btn-primary');
    if (!closed) (focusable || modal).focus();
  });
  return { el: modal, bodyEl: content, close };
}

export function openDrawer({ title, subtitle = '', body, footer = null, width = '', onClose = null } = {}) {
  const root = document.getElementById('modal-root');
  const backdrop = h('div', { class: 'drawer-backdrop' });
  const previous = document.activeElement;
  const drawer = h('div', { class: 'drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1', style: width ? { width } : undefined });
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    backdrop.remove();
    const idx = layers.indexOf(layer);
    if (idx >= 0) layers.splice(idx, 1);
    syncLayers();
    if (previous?.isConnected) previous.focus();
    if (typeof onClose === 'function') onClose();
  };
  const head = h('div', { class: 'drawer-head' },
    h('div', { class: 'grow' }, h('div', { class: 'modal-title' }, title), subtitle ? h('div', { class: 'modal-sub' }, subtitle) : null),
    closeButton(close),
  );
  const content = h('div', { class: 'drawer-body' }, body);
  drawer.append(head, content);
  if (footer) drawer.append(h('div', { class: 'drawer-foot' }, footer));
  backdrop.appendChild(drawer);
  root.appendChild(backdrop);
  backdrop.addEventListener('mousedown', (e) => { if (e.target === backdrop) close(); });
  const layer = { close };
  layers.push(layer);
  syncLayers();
  requestAnimationFrame(() => {
    const focusable = drawer.querySelector('.preset, input:not([type=hidden]), textarea, select');
    if (!closed) (focusable || drawer).focus({ preventScroll: true });
  });
  return { el: drawer, bodyEl: content, close };
}

export function confirmDialog({ title = '确认操作', message = '', confirmText = '确认', cancelText = '取消', danger = false } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      close();
      resolve(value);
    };
    const footer = [
      h('button', { class: 'btn btn-ghost', attrs: { type: 'button' }, on: { click: () => finish(false) } }, cancelText),
      h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, attrs: { type: 'button' }, on: { click: () => finish(true) } }, confirmText),
    ];
    const { close } = openModal({
      title,
      body: h('p', { class: 'dim', style: { lineHeight: '1.7' } }, message),
      footer,
      width: '440px',
      onClose: () => { if (!settled) { settled = true; resolve(false); } },
    });
  });
}

export function qrSvg(text) {
  if (typeof window.qrcode !== 'function') return '';
  try {
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    return qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true, alt: '节点二维码' });
  } catch {
    return '';
  }
}

export function qrBox(text) {
  const box = h('div', { class: 'qr-box' });
  box.innerHTML = qrSvg(text);
  return box;
}

export function copyButton(text, label = '已复制') {
  return h('button', {
    class: 'copy-btn',
    attrs: { type: 'button', title: '复制', 'aria-label': '复制' },
    on: { click: () => copyText(text, label) },
  }, svgIcon(icon('copy', 13)));
}

export function field(label, control, { hint = '', required = false } = {}) {
  return h('label', { class: 'field' },
    h('span', { class: 'label' }, label, required ? h('span', { class: 'req' }, '*') : null),
    control,
    hint ? h('span', { class: 'hint' }, hint) : null,
  );
}

export function switchEl(checked, onChange, { small = false } = {}) {
  const input = h('input', { attrs: { type: 'checkbox' }, checked: !!checked });
  input.addEventListener('change', () => onChange(input.checked));
  return h('label', { class: `switch${small ? ' sm' : ''}` }, input, h('i'));
}

export function banner(type, title, body, action = null) {
  const iconName = type === 'warn' ? 'alert-triangle' : type === 'danger' ? 'alert-triangle' : 'info';
  return h('div', { class: `banner ${type}` },
    svgIcon(icon(iconName, 18)),
    h('div', { class: 'grow' }, h('div', { class: 'b-title' }, title), body ? h('div', { class: 'b-body' }, body) : null),
    action ? h('div', { class: 'b-action' }, action) : null,
  );
}

export function emptyState(iconName, title, desc, action = null) {
  return h('div', { class: 'empty' },
    h('div', { class: 'empty-icon' }, svgIcon(icon(iconName, 24))),
    h('h4', null, title),
    desc ? h('p', null, desc) : null,
    action || null,
  );
}

export function protocolTag(protocol) {
  const span = h('span', { class: `protocol-chip tone-${toneOf(protocol)}` });
  span.innerHTML = `<span class="pdot"></span>${labelOf(protocol)}`;
  return span;
}

export function badgeEl(text, tone = '') {
  return h('span', { class: `badge ${tone}` }, text);
}

export function spinner(size = 16) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', size);
  svg.setAttribute('height', size);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.4');
  svg.setAttribute('stroke-linecap', 'round');
  svg.innerHTML = '<path d="M21 12a9 9 0 1 1-6.2-8.56" opacity=".9"><animateTransform attributeName="transform" type="rotate" from="0 12 12" to="360 12 12" dur=".9s" repeatCount="indefinite"/></path>';
  return svg;
}
