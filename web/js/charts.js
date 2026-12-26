// One time-series chart: stacked columns or areas, plus lines, on a single axis.
const tip = $('tip');
function showTip(x, y, title, rows) {
  tip.replaceChildren(h('p', {}, title), ...rows.map(r => h('div', {}, h('i', { style: `background:${r.color || 'transparent'}` }), h('b', {}, r.value), h('span', {}, r.name))));
  tip.hidden = false;
  const b = tip.getBoundingClientRect();
  tip.style.left = Math.max(8, Math.min(x + 16, innerWidth - b.width - 8)) + 'px';
  tip.style.top = Math.max(8, y - b.height - 14 < 8 ? y + 18 : y - b.height - 14) + 'px';
}
const hideTip = () => { tip.hidden = true; };
addEventListener('scroll', hideTip, { passive: true });

function niceTicks(lo, hi, n = 4) {
  const raw = (hi - lo) / n || 1, mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(m => m >= raw);
  const out = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(+v.toFixed(10));
  if (out[out.length - 1] < hi - step * 1e-6) out.push(+(out[out.length - 1] + step).toFixed(10));
  return out;
}
const legend = (series, line) => h('ul', { class: 'keys' }, series.map(k => h('li', {}, h('i', { class: k.line || line ? 'l' : null, style: `background:${k.color}` }), k.name)));

const observers = new WeakMap();
function mount(id, render) {
  const el = typeof id === 'string' ? $(id) : id;
  observers.get(el)?.disconnect();
  let w = 0;
  const ro = new ResizeObserver(() => { if (el.clientWidth !== w && el.clientWidth) { w = el.clientWidth; render(el, w); } });
  observers.set(el, ro);
  w = el.clientWidth;
  if (w) render(el, w);
  ro.observe(el);
}

/* data: rows; x(row): key; series: [{key,name,color,line?}]; kind: 'bar' | 'area'; f: value format */
function timeChart(id, { rows, series, kind = 'bar', step, f, axis, height = 300, diverge }) {
  mount(id, (el, W) => {
    if (!rows.length) return fill(el, h('p', { class: 'empty' }, 'No data for this period yet.'));
    const stack = series.filter(k => !k.line), lines = series.filter(k => k.line);
    const val = (r, k) => { const v = typeof k.key === 'function' ? k.key(r) : r[k.key]; return v == null || !isFinite(v) ? null : v; };
    let hi = 0, lo = 0;
    for (const r of rows) {
      hi = Math.max(hi, stack.reduce((a, k) => a + Math.max(val(r, k) || 0, 0), 0), ...lines.map(k => val(r, k) || 0));
      if (diverge) lo = Math.min(lo, ...series.map(k => val(r, k) || 0));
    }
    const ticks = niceTicks(lo, hi || 1), top = Math.max(ticks[ticks.length - 1], hi), base = Math.min(ticks[0], lo);
    const m = { l: 52, r: 8, t: 22, b: 28 }, pw = W - m.l - m.r, ph = height - m.t - m.b;
    const y = v => m.t + ph * (1 - (v - base) / (top - base)), band = pw / rows.length, cx = i => m.l + band * (i + .5);
    const svg = s('svg', { viewBox: `0 0 ${W} ${height}`, height, role: 'img', tabindex: 0, 'aria-label': `${series.map(k => k.name).join(', ')}. Use the arrow keys to read values, or open the table below.` });
    for (const t of ticks) svg.append(s('line', { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t), stroke: t === 0 ? 'var(--axis)' : 'var(--line)' }), s('text', { x: m.l - 8, y: y(t) + 4, 'text-anchor': 'end' }, f.tick(t)));
    if (axis) svg.append(s('text', { x: 0, y: 11 }, axis));
    const starts = rows.map((r, i) => i).filter(i => step !== 'hh' || clock(+rows[i].t) === '00:00');
    const every = Math.ceil(starts.length / Math.max(2, Math.floor(pw / 74)));
    starts.filter((_, i) => i % every === 0).forEach(i => { const x = step === 'hh' ? m.l + band * i : cx(i); if (x < W - 30) svg.append(s('text', { x, y: height - 8, 'text-anchor': x < m.l + 18 ? 'start' : 'middle' }, tickLabel(rows[i].t, step))); });

    if (kind === 'bar') {
      const bw = Math.max(1, Math.min(24, band - 2));
      rows.forEach((r, i) => {
        let up = 0;
        const live = stack.filter(k => val(r, k));
        live.forEach((k, j) => {
          const v = val(r, k), y0 = v < 0 ? y(0) : y(up), y1 = v < 0 ? y(v) : y(up + v), last = j === live.length - 1;
          const a = Math.min(y0, y1), z = Math.max(y0, y1), hh = Math.max(z - a - (j ? 2 : 0), .5), x = cx(i) - bw / 2, R = last ? Math.min(4, bw / 2, hh) : 0;
          svg.append(s('path', { fill: k.color, d: v < 0 ? `M${x},${a}h${bw}v${hh - R}q0,${R} ${-R},${R}h${2 * R - bw}q${-R},0 ${-R},${-R}z` : `M${x},${a + hh}v${R - hh}q0,${-R} ${R},${-R}h${bw - 2 * R}q${R},0 ${R},${R}v${hh - R}z` }));
          if (v > 0) up += v;
        });
      });
    } else {
      const floor = rows.map(() => 0);
      for (const k of stack) {
        let run = [];
        const flush = () => { if (run.length) svg.append(s('path', { fill: k.color, stroke: 'var(--surface,var(--bg))', 'stroke-width': rows.length > 60 ? .5 : 1, d: 'M' + run.map(p => `${p[0]},${p[2]}`).join('L') + 'L' + run.slice().reverse().map(p => `${p[0]},${p[1]}`).join('L') + 'z' })); run = []; };
        rows.forEach((r, i) => { const v = val(r, k); if (v == null) { flush(); return; } const a = floor[i]; floor[i] = a + Math.max(v, 0); run.push([cx(i), y(a), y(floor[i])]); });
        flush();
      }
    }
    for (const k of lines) {
      let d = '', pen = false;
      rows.forEach((r, i) => { const v = val(r, k); if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${cx(i)},${y(v)}`; pen = true; });
      svg.append(s('path', { d, fill: 'none', stroke: 'var(--bg)', 'stroke-width': 5, 'stroke-linejoin': 'round' }), s('path', { d, fill: 'none', stroke: k.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    }
    const cross = s('line', { y1: m.t, y2: m.t + ph, stroke: 'var(--ink)', 'stroke-width': 1, visibility: 'hidden' });
    svg.append(cross);
    let at = rows.length - 1;
    const read = (i, px, py) => { at = Math.max(0, Math.min(rows.length - 1, i)); cross.setAttribute('x1', cx(at)); cross.setAttribute('x2', cx(at)); cross.setAttribute('visibility', 'visible'); showTip(px, py, fullLabel(rows[at].t, step), series.slice().reverse().map(k => ({ color: k.color, name: k.name, value: f.full(val(rows[at], k)) }))); };
    const off = () => { cross.setAttribute('visibility', 'hidden'); hideTip(); };
    svg.addEventListener('pointermove', e => { const b = svg.getBoundingClientRect(); read(Math.floor((e.clientX - b.left - m.l) / band), e.clientX, e.clientY); });
    svg.addEventListener('pointerleave', off); svg.addEventListener('blur', off);
    svg.addEventListener('keydown', e => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!d) return; e.preventDefault(); const b = svg.getBoundingClientRect(); read(at + d, b.left + cx(Math.max(0, Math.min(rows.length - 1, at + d))), b.top + 40); });
    fill(el, h('div', { class: 'chart' }, series.length > 1 && legend(series), svg), tableView(['', ...series.map(k => k.name)], () => rows.map(r => [fullLabel(r.t, step), ...series.map(k => f.full(val(r, k)))])));
  });
}

function tableView(head, body) {
  const d = h('details', { class: 'tv' }, h('summary', {}, 'Show as a table'));
  d.addEventListener('toggle', () => { if (d.open && !d.dataset.done) { d.dataset.done = 1; d.append(h('div', {}, h('table', {}, h('thead', {}, h('tr', {}, head.map(x => h('th', {}, x)))), h('tbody', {}, body().map(r => h('tr', {}, r.map(c => h('td', {}, c)))))))); } });
  return d;
}

/* Lines over a numeric axis, named at their ends. */
function curveChart(id, { xs, series, f, xname, height = 340, tick = f, say = v => `${v} GW added`, head = 'GW added', every = 1 }) {
  mount(id, (el, W) => {
    const hi = Math.max(1, ...series.flatMap(k => k.values)), ticks = niceTicks(0, hi), top = Math.max(hi, ticks[ticks.length - 1]);
    const m = { l: 52, r: W < 520 ? 112 : 150, t: 12, b: 44 }, pw = W - m.l - m.r, ph = height - m.t - m.b, minX = xs[0], maxX = xs[xs.length - 1];
    const x = v => m.l + pw * (v - minX) / (maxX - minX), y = v => m.t + ph * (1 - v / top);
    const svg = s('svg', { viewBox: `0 0 ${W} ${height}`, height, role: 'img', tabindex: 0, 'aria-label': `${series.map(k => k.name).join(', ')} by size. Use the arrow keys to read values, or open the table below.` });
    for (const t of ticks) svg.append(s('line', { x1: m.l, x2: m.l + pw, y1: y(t), y2: y(t), stroke: t ? 'var(--line)' : 'var(--axis)' }), s('text', { x: m.l - 8, y: y(t) + 4, 'text-anchor': 'end' }, tick(t)));
    for (const v of xs.filter(v => (v - minX) % every === 0)) svg.append(s('text', { x: x(v), y: height - 24, 'text-anchor': 'middle' }, v));
    if (xname) svg.append(s('text', { x: m.l + pw / 2, y: height - 5, 'text-anchor': 'middle' }, xname));
    const ends = series.map(k => ({ k, y: y(k.values[xs.length - 1]) })).sort((a, b) => a.y - b.y);
    ends.forEach((e, i) => { e.ty = i ? Math.max(e.y, ends[i - 1].ty + 34) : e.y; });
    const over = ends[ends.length - 1].ty - (m.t + ph); if (over > 0) ends.forEach(e => { e.ty -= over; });
    for (const { k, y: ey, ty } of ends) {
      svg.append(s('path', { d: 'M' + xs.map((v, i) => `${x(v)},${y(k.values[i])}`).join('L'), fill: 'none', stroke: k.color, 'stroke-width': 2.5, 'stroke-linejoin': 'round' }),
        s('circle', { cx: x(maxX), cy: ey, r: 5, fill: k.color, stroke: 'var(--bg)', 'stroke-width': 2 }), s('path', { d: `M${x(maxX) + 7},${ey}L${x(maxX) + 16},${ty}`, stroke: 'var(--axis)', fill: 'none' }),
        s('text', { class: 'dl', x: x(maxX) + 20, y: ty - 2 }, k.short || k.name), s('text', { x: x(maxX) + 20, y: ty + 14 }, f(k.values[xs.length - 1])));
    }
    const cross = s('line', { y1: m.t, y2: m.t + ph, stroke: 'var(--ink)', visibility: 'hidden' }); svg.append(cross);
    let at = 0;
    const read = (i, px, py) => { at = Math.max(0, Math.min(xs.length - 1, i)); for (const a of ['x1', 'x2']) cross.setAttribute(a, x(xs[at])); cross.setAttribute('visibility', 'visible'); showTip(px, py, say(xs[at]), series.map(k => ({ color: k.color, name: k.name, value: f(k.values[at]) }))); };
    const off = () => { cross.setAttribute('visibility', 'hidden'); hideTip(); };
    svg.addEventListener('pointermove', e => { const v = (e.clientX - svg.getBoundingClientRect().left - m.l) / pw * (maxX - minX) + minX; read(xs.reduce((b, q, i) => Math.abs(q - v) < Math.abs(xs[b] - v) ? i : b, 0), e.clientX, e.clientY); });
    svg.addEventListener('pointerleave', off); svg.addEventListener('blur', off);
    svg.addEventListener('keydown', e => { const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key]; if (!d) return; e.preventDefault(); const b = svg.getBoundingClientRect(), i = Math.max(0, Math.min(xs.length - 1, at + d)); read(i, b.left + x(xs[i]), b.top + 40); });
    fill(el, h('div', { class: 'chart' }, svg), tableView([head, ...series.map(k => k.name)], () => xs.map((v, i) => [String(v), ...series.map(k => f(k.values[i]))])));
  });
}
