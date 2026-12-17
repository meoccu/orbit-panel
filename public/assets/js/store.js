const listeners = new Set();

export const store = {
  session: null,
  meta: null,
  settings: null,
  dashboard: null,
  counts: { nodes: 0, inbounds: 0, clients: 0 },
  route: 'dashboard',
  user: null,
};

export function setState(patch) {
  Object.assign(store, patch);
  for (const fn of listeners) {
    try { fn(store, patch); } catch (err) { console.error(err); }
  }
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
