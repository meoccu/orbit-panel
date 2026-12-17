import { bytes, dayLabel } from './format.js';

function pathFrom(points) {
  return points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
}

// Download and upload by day, sized to the available width.
export function trafficChart(el, days, { height = 240 } = {}) {
  if (!el) return;
  el.classList.add('chart');
  el.innerHTML = '';
  const w = Math.max(240, el.clientWidth);
  const h = height;
  const pl = 52;
  const pr = 18;
  const pt = 14;
  const pb = 28;
  const list = days && days.length ? days : [{ day: '', up: 0, down: 0 }];
  const n = list.length;
  const peak = Math.max(0, ...list.map((d) => Math.max(Number(d.up) || 0, Number(d.down) || 0)));
  const max = peak || 1;
  const step = n > 1 ? (w - pl - pr) / (n - 1) : 0;
  const xs = (i) => (n === 1 ? (pl + w - pr) / 2 : pl + i * step);
  const ys = (v) => pt + (1 - (Number(v) || 0) / max) * (h - pt - pb);

  const series = [
    { key: 'down', color: 'var(--cyan)' },
    { key: 'up', color: 'var(--emerald)' },
  ];
  const grid = [];
  const axisLabel = (v) => {
    if (!peak && v) return '';
    if (!v) return '0';
    if (v < 1024) return `${v < 10 ? v.toFixed(1) : Math.round(v)} B`;
    return bytes(v, 0);
  };
  for (let k = 0; k <= 4; k++) {
    const y = pt + ((h - pt - pb) * k) / 4;
    grid.push(`<line x1="${pl}" y1="${y.toFixed(1)}" x2="${w - pr}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="3 5"/>`);
    grid.push(`<text x="${pl - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" fill="var(--muted)" font-size="11">${axisLabel(max * (1 - k / 4))}</text>`);
  }
  const xLabels = [];
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(w / 80))));
  for (let i = 0; i < n; i += labelEvery) {
    xLabels.push(`<text x="${xs(i).toFixed(1)}" y="${h - 8}" text-anchor="middle" fill="var(--muted)" font-size="11">${dayLabel(list[i].day)}</text>`);
  }

  let lines = '';
  for (const s of series) {
    const pts = list.map((d, i) => ({ x: xs(i), y: ys(d[s.key]) }));
    const line = pathFrom(pts);
    if (peak) lines += `<path d="${line}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
  }

  el.innerHTML = `<svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="流量趋势">
    ${grid.join('')}
    ${lines}
    ${xLabels.join('')}
    <line class="crosshair" x1="0" y1="${pt}" x2="0" y2="${h - pb}" stroke="rgba(148,163,184,.35)" stroke-dasharray="3 4" style="display:none"/>
    ${series.map((s) => `<circle class="dot-${s.key}" cx="0" cy="0" r="3.5" fill="var(--surface)" stroke="${s.color}" stroke-width="2" style="display:none"/>`).join('')}
    <rect class="hover" x="${pl}" y="${pt}" width="${w - pl - pr}" height="${h - pt - pb}" fill="transparent"/>
  </svg>`;

  const tip = document.createElement('div');
  tip.className = 'chart-tip';
  el.appendChild(tip);
  const svg = el.querySelector('svg');
  const hover = svg.querySelector('.hover');
  const cross = svg.querySelector('.crosshair');
  const dots = { down: svg.querySelector('.dot-down'), up: svg.querySelector('.dot-up') };

  const hide = () => {
    tip.style.opacity = '0';
    cross.style.display = 'none';
    dots.down.style.display = 'none';
    dots.up.style.display = 'none';
  };
  hover.addEventListener('pointermove', (ev) => {
    const rect = svg.getBoundingClientRect();
    const relX = ((ev.clientX - rect.left) / rect.width) * w;
    let idx = n === 1 ? 0 : Math.round((relX - pl) / step);
    idx = Math.max(0, Math.min(n - 1, idx));
    const d = list[idx];
    const x = xs(idx);
    cross.setAttribute('x1', x);
    cross.setAttribute('x2', x);
    cross.style.display = '';
    for (const s of series) {
      const dot = dots[s.key];
      dot.setAttribute('cx', x);
      dot.setAttribute('cy', ys(d[s.key]));
      dot.style.display = '';
    }
    tip.innerHTML = `<div class="mb-8"><b>${d.day}</b></div>
      <div class="row gap-6"><span class="legend-dot" style="background:var(--cyan)"></span>下行 <b class="num">${bytes(d.down)}</b></div>
      <div class="row gap-6 mt-4"><span class="legend-dot" style="background:var(--emerald)"></span>上行 <b class="num">${bytes(d.up)}</b></div>`;
    const topY = Math.min(ys(d.down), ys(d.up));
    const half = tip.offsetWidth / 2;
    tip.style.left = Math.max(half, Math.min(w - half, x)) + 'px';
    tip.style.top = Math.max(tip.offsetHeight + 12, topY) + 'px';
    tip.style.opacity = '1';
  });
  hover.addEventListener('pointerleave', hide);
}

export function usageBars(el, items) {
  if (!el) return;
  el.innerHTML = '';
  for (const item of items) {
    const pct = Math.max(0, Math.min(100, item.percent));
    const row = document.createElement('div');
    row.className = 'usage-row';
    row.innerHTML = `<span class="u-label">${item.label}</span>
      <div class="progress ${item.tone || ''}"><i style="width:${pct.toFixed(1)}%"></i></div>
      <span class="u-val">${Math.round(pct)}%</span>`;
    el.appendChild(row);
  }
}
