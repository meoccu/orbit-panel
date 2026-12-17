import { h, svgIcon, clear } from '../dom.js';
import { icon } from '../icons.js';
import { api } from '../api.js';
import { toast, confirmDialog } from '../components.js';

const LEVEL_WEIGHT = { trace: 0, debug: 1, info: 2, warn: 3, error: 4, fatal: 5 };

function normalize(line) {
  if (typeof line === 'string') return { text: line, level: 'info' };
  const text = line.text || line.msg || '';
  const level = String(line.level || 'info').toLowerCase();
  return { text, level };
}

export default {
  async render(ctx) {
    const state = { source: 'core', level: 'info', q: '', paused: false, lines: [] };
    const logEl = h('div', { class: 'log-view' });
    const statusEl = h('span', { class: 'badge' }, '连接中…');
    const countEl = h('span', { class: 'tiny faint' });
    const search = h('input', { class: 'input', attrs: { placeholder: '过滤日志…', type: 'search' }, style: { height: '34px', width: '240px' } });
    const levelSelect = h('select', { class: 'select', style: { height: '34px', width: '130px' } },
      h('option', { value: 'info' }, 'INFO 及以上'),
      h('option', { value: 'all' }, '全部级别'),
      h('option', { value: 'warn' }, 'WARN 及以上'),
      h('option', { value: 'error' }, '仅错误'),
    );
    const pauseBtn = h('button', { class: 'btn btn-sm', attrs: { type: 'button' } }, svgIcon(icon('stop', 13)), '暂停');
    const clearBtn = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, svgIcon(icon('trash', 13)), '清空');
    const downloadBtn = h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button' } }, svgIcon(icon('download', 13)), '导出');
    let sse = null;
    let raf = null;

    const sourceTabs = [['core', '内核日志'], ['panel', '面板日志']].map(([key, label]) => {
      const b = h('button', { class: state.source === key ? 'active' : '', attrs: { type: 'button' } }, label);
      b.addEventListener('click', () => {
        if (state.source === key) return;
        state.source = key;
        for (const x of sourceTabs) x.classList.toggle('active', x.dataset.source === key);
        b.classList.toggle('active', true);
        state.lines = [];
        connect();
      });
      b.dataset.source = key;
      return b;
    });

    function matches(line) {
      const need = state.level === 'all' ? -1 : LEVEL_WEIGHT[state.level] ?? 2;
      if (need > 0 || state.level === 'info') {
        const w = LEVEL_WEIGHT[line.level] ?? 2;
        if (state.level === 'info' && w < 2) return false;
        if (state.level === 'warn' && w < 3) return false;
        if (state.level === 'error' && w < 4) return false;
      }
      if (state.q && !line.text.toLowerCase().includes(state.q.toLowerCase())) return false;
      return true;
    }

    function mark(text) {
      if (!state.q) return [text];
      const lower = text.toLowerCase();
      const q = state.q.toLowerCase();
      const parts = [];
      let i = 0;
      while (i < text.length) {
        const idx = lower.indexOf(q, i);
        if (idx < 0) { parts.push(text.slice(i)); break; }
        if (idx > i) parts.push(text.slice(i, idx));
        parts.push(h('mark', null, text.slice(idx, idx + q.length)));
        i = idx + q.length;
      }
      return parts;
    }

    function lineNode(line) {
      return h('div', { class: `log-line lvl-${line.level}` },
        h('span', { class: 'lvl' }, (line.level || 'info').toUpperCase()),
        h('span', { class: 'msg' }, ...mark(line.text)),
      );
    }

    function scrollIfNeeded(force = false) {
      const atBottom = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 60;
      if (force || atBottom) logEl.scrollTop = logEl.scrollHeight;
    }

    function appendLine(line) {
      if (state.paused) { state.lines.push(line); trim(); countEl.textContent = `${state.lines.length} 行 · 已暂停`; return; }
      state.lines.push(line);
      trim();
      countEl.textContent = `${state.lines.length} 行`;
      if (!matches(line)) return;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = null;
        logEl.appendChild(lineNode(line));
        while (logEl.childNodes.length > 1500) logEl.firstChild.remove();
        scrollIfNeeded();
      });
    }

    function trim() {
      if (state.lines.length > 2500) state.lines.splice(0, state.lines.length - 2500);
    }

    function renderAll() {
      clear(logEl);
      const filtered = state.lines.filter(matches);
      if (!filtered.length) {
        logEl.appendChild(h('div', { class: 'log-empty' }, state.lines.length ? '没有匹配的日志' : '暂无日志'));
      } else {
        for (const line of filtered.slice(-1500)) logEl.appendChild(lineNode(line));
      }
      countEl.textContent = `${state.lines.length} 行${state.paused ? ' · 已暂停' : ''}`;
      scrollIfNeeded(true);
    }

    async function loadInitial() {
      try {
        const res = await api(`/logs?source=${state.source}&lines=300`);
        state.lines = (res.lines || []).map(normalize);
        renderAll();
      } catch (err) {
        toast('err', err.message);
      }
    }

    function connect() {
      if (sse) { sse.close(); sse = null; }
      statusEl.textContent = '连接中…';
      statusEl.className = 'badge';
      clear(logEl);
      loadInitial().then(() => {
        const url = `/api/logs/stream?source=${state.source}`;
        sse = new EventSource(url);
        sse.addEventListener('init', (ev) => {
          try {
            const data = JSON.parse(ev.data);
            if (Array.isArray(data.lines) && !state.lines.length) {
              state.lines = data.lines.map(normalize);
              renderAll();
            }
          } catch { /* ignore */ }
          statusEl.textContent = '实时';
          statusEl.className = 'badge ok';
        });
        sse.addEventListener('line', (ev) => {
          try { appendLine(normalize(JSON.parse(ev.data))); } catch { /* ignore */ }
        });
        sse.addEventListener('reset', () => {
          state.lines = [];
          renderAll();
        });
        sse.onerror = () => {
          statusEl.textContent = '重连中…';
          statusEl.className = 'badge warn';
        };
      });
    }

    pauseBtn.addEventListener('click', () => {
      state.paused = !state.paused;
      pauseBtn.innerHTML = '';
      pauseBtn.append(svgIcon(icon(state.paused ? 'play' : 'stop', 13)), state.paused ? '继续' : '暂停');
      if (!state.paused) { renderAll(); }
      countEl.textContent = `${state.lines.length} 行${state.paused ? ' · 已暂停' : ''}`;
    });

    clearBtn.addEventListener('click', async () => {
      if (!(await confirmDialog({ title: '清空日志', message: '确认清空当前日志显示？内核日志文件也会被截断。', confirmText: '清空', danger: true }))) return;
      try {
        await api(`/logs?source=${state.source}`, { method: 'DELETE' });
        state.lines = [];
        renderAll();
        toast('ok', '日志已清空');
      } catch (err) { toast('err', err.message); }
    });

    downloadBtn.addEventListener('click', () => {
      const text = state.lines.map((l) => `[${l.level}] ${l.text}`).join('\n');
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `orbit-${state.source}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.log`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });

    levelSelect.addEventListener('change', () => { state.level = levelSelect.value; renderAll(); });
    let searchTimer;
    search.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => { state.q = search.value; renderAll(); }, 180);
    });

    ctx.setPage({
      title: '运行日志',
      eyebrow: 'LOGS',
      actions: [
        h('span', { class: 'tiny faint hide-sm' }, '自动刷新 · SSE'),
        downloadBtn,
      ],
    });

    const view = h('div', { class: 'view' },
      h('div', { class: 'log-toolbar' },
        h('div', { class: 'segmented' }, ...sourceTabs),
        levelSelect,
        h('div', { class: 'search', style: { position: 'relative' } }, search),
        h('div', { class: 'spacer' }),
        statusEl,
        countEl,
        pauseBtn,
        clearBtn,
      ),
      logEl,
      h('div', { class: 'row gap-8', style: { marginTop: '10px' } },
        h('span', { class: 'tiny faint' }, '内核日志来自 sing-box 进程输出；面板日志记录 API 与系统事件。'),
        h('div', { class: 'spacer' }),
        h('button', { class: 'btn btn-sm btn-ghost', attrs: { type: 'button', on: { click: () => ctx.navigate('settings', 'core') } } }, svgIcon(icon('settings', 13)), '内核设置'),
      ),
    );

    connect();
    return {
      el: view,
      destroy() {
        if (sse) sse.close();
        if (raf) cancelAnimationFrame(raf);
        clearTimeout(searchTimer);
      },
    };
  },
};
