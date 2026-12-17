/** Tiny DOM builder. User data always goes through textContent. */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  if (props && typeof props === 'object' && !(props instanceof Node) && !Array.isArray(props)) {
    for (const [key, value] of Object.entries(props)) {
      if (value === null || value === undefined || value === false) continue;
      if (key === 'class' || key === 'className') el.className = Array.isArray(value) ? value.filter(Boolean).join(' ') : String(value);
      else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
      else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key === 'on' && typeof value === 'object') {
        for (const [evt, fn] of Object.entries(value)) el.addEventListener(evt, fn);
      } else if (key === 'html') el.innerHTML = value;
      else if (key === 'text') el.textContent = value;
      else if (key === 'value' || key === 'checked' || key === 'disabled' || key === 'selected') el[key] = value;
      else if (key === 'attrs' && typeof value === 'object') {
        for (const [a, v] of Object.entries(value)) {
          if (v === null || v === undefined || v === false) continue;
          if (a === 'on' && typeof v === 'object') {
            for (const [evt, fn] of Object.entries(v)) if (typeof fn === 'function') el.addEventListener(evt, fn);
          } else {
            el.setAttribute(a, v);
          }
        }
      } else if (key === 'ref' && typeof value === 'function') value(el);
      else el.setAttribute(key, String(value));
    }
  } else if (props !== null && props !== undefined) {
    children.unshift(props);
  }
  append(el, children);
  return el;
}

export function append(parent, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return parent;
}

export function frag(...children) {
  const f = document.createDocumentFragment();
  append(f, children);
  return f;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function svgIcon(html, cls = '') {
  const span = document.createElement('span');
  span.className = cls;
  span.innerHTML = html;
  return span;
}

export function qs(sel, root = document) { return root.querySelector(sel); }
export function qsa(sel, root = document) { return [...root.querySelectorAll(sel)]; }

export function setChildren(el, ...children) {
  clear(el);
  append(el, children);
  return el;
}

export function debounce(fn, ms = 250) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export function observeVisibility(fn) {
  let visible = !document.hidden;
  const update = () => {
    const next = !document.hidden;
    if (next !== visible) { visible = next; fn(visible); }
  };
  document.addEventListener('visibilitychange', update);
  return () => document.removeEventListener('visibilitychange', update);
}
