// Small shared helpers. Data from feeds is only ever inserted as text.
const NS = 'http://www.w3.org/2000/svg';
function put(el, attrs, kids) {
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'style') el.style.cssText = v;
    else el.setAttribute(k, v);
  }
  for (const c of kids.flat(3)) if (c != null && c !== false) el.append(c);
  return el;
}
const h = (tag, attrs, ...kids) => put(document.createElement(tag), attrs, kids);
const s = (tag, attrs, ...kids) => put(document.createElementNS(NS, tag), attrs, kids);
const $ = id => document.getElementById(id);
const fill = (id, ...kids) => { const el = typeof id === 'string' ? $(id) : id; el.replaceChildren(...kids.flat(3).filter(x => x != null && x !== false)); return el; };

// What a colour token comes to in one part of the page, as hex, for the maps, which cannot read tokens themselves.
function colour(name, where) {
  const i = where.appendChild(h('i', { style: `color:var(${name});display:none` })), rgb = getComputedStyle(i).color.match(/[\d.]+/g).slice(0, 3); i.remove();
  return '#' + rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
}

const fmt = (v, d = 0) => v == null || !isFinite(v) ? '–' : v.toLocaleString('en-GB', { minimumFractionDigits: d, maximumFractionDigits: d });
function money(v) {
  if (v == null) return '–';
  const a = Math.abs(v), sign = v < 0 ? '−' : '';
  if (a >= 9.995e8) return `${sign}£${fmt(a / 1e9, 2)}bn`;
  if (a >= 1e6) return `${sign}£${fmt(a / 1e6, a < 1e7 ? 1 : 0)}m`;
  if (a >= 1e4) return `${sign}£${fmt(a / 1e3)}k`;
  return `${sign}£${fmt(a)}`;
}
const tidy = v => money(v).replace(/\.0+(?=bn|m)/, '').replace(/(\.\d)0(?=bn)/, '$1');
const price = v => v == null ? '–' : `${v < 0 ? '−' : ''}£${fmt(Math.abs(v))}`;
function energy(mwh) {
  if (mwh == null) return '–';
  const a = Math.abs(mwh);
  return a >= 1e6 ? `${fmt(mwh / 1e6, 1)} TWh` : a >= 1e3 ? `${fmt(mwh / 1e3, a < 1e4 ? 1 : 0)} GWh` : `${fmt(mwh)} MWh`;
}
const gw = mw => fmt(mw / 1000, 1);
const pence = (v, d = 1) => v == null ? '–' : `${fmt(v, d)}p`;
const pct = v => `${fmt(v * 100)}%`;
const LON = { timeZone: 'Europe/London' };
const clock = ts => new Date(ts * 1000).toLocaleTimeString('en-GB', { ...LON, hour: '2-digit', minute: '2-digit' });
const longDate = ts => new Date(ts * 1000).toLocaleDateString('en-GB', { ...LON, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const dayLabel = (iso, o = { day: 'numeric', month: 'short' }) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-GB', { ...LON, ...o });
function tickLabel(t, step) {
  if (step === 'year' || step === 'plain') return t;
  if (step === 'hh') return new Date(+t * 1000).toLocaleDateString('en-GB', { ...LON, day: 'numeric', month: 'short' });
  return step === 'day' ? dayLabel(t) : dayLabel(t + '-01', { month: 'short', year: '2-digit' });
}
function fullLabel(t, step) {
  if (step === 'plain') return t === 'Now' ? 'Last 12 months' : t;
  if (step === 'year') return t === 'Today' ? 'With today’s grid' : `With the grid planned for ${t}`;
  if (step === 'hh') return `${tickLabel(t, 'hh')}, ${clock(+t)}`;
  return step === 'day' ? dayLabel(t, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }) : dayLabel(t + '-01', { month: 'long', year: 'numeric' });
}
async function api(path) {
  if (window.SNAPSHOT) { const v = window.SNAPSHOT[path]; if (v) return v; throw new Error('Not part of this snapshot.'); }
  const r = await fetch(path);
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || `The server answered ${r.status}.`);
  return r.json();
}
const plural = (n, one, many = one + 's') => `${fmt(n)} ${n === 1 ? one : many}`;
