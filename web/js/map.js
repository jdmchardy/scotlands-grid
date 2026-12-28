// The map, in two views. "cost": the real power lines, orange where they cross one of the four limits and
// thicker where that limit cost more, and where wind was switched off. "now": every station sized by capacity, orange for the part switched off.
const GridMap = (() => {
  const paints = {}, css = n => paints[n] ??= colour(n, $('map'));
  const KIND = { wind_onshore: 'Onshore wind', wind_offshore: 'Offshore wind', hydro: 'Hydro', pumped: 'Pumped storage', battery: 'Battery', nuclear: 'Nuclear', gas: 'Gas', biomass: 'Biomass' };
  const isWind = k => k.startsWith('wind'), isStore = k => k === 'pumped' || k === 'battery';
  const groups = { wind: 'Wind', other: 'Hydro, nuclear, gas and biomass', store: 'Storage' };
  let map, layers, limits, lostLayer, land, streets, facts, jamLines, mode = 'cost', askMode = () => {}, fitted = null;
  const marks = new Map(), lostMarks = new Map(), jams = new Map(), sets = new Map(), hidden = new Set();
  const radius = mw => Math.max(3.5, Math.sqrt(Math.max(mw, 0)) * .62);
  const html = el => { const d = h('div'); d.append(el); return d; };

  function init(f, geo, grid, onMode) {
    facts = f; askMode = onMode; jamLines = grid.jam;
    map = L.map('map', { zoomControl: false, minZoom: 5, maxZoom: 11, zoomSnap: .25, scrollWheelZoom: false, dragging: !L.Browser.mobile });
    fit();
    map.attributionControl.setPrefix(false).addAttribution('Power lines © <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, via Overture Maps. Bottlenecks: NESO. Coast: OS data © Crown copyright.');
    L.control.zoom({ position: 'topright' }).addTo(map);
    land = L.geoJSON(geo, { interactive: false, style: x => ({ stroke: false, fillOpacity: 1, fillColor: css(x.properties.n === 'scotland' ? '--land' : '--far') }) }).addTo(map);
    streets = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 11, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' });
    for (const [kv, weight, opacity] of [['132', .8, .4], ['275', 1.3, .7], ['400', 2, .95]]) L.polyline(grid[kv], { color: css('--wire'), weight, opacity, interactive: false, smoothFactor: 1 }).addTo(map);
    for (const l of facts.links) L.polyline(l.line, { color: css(l.state === 'planned' ? '--cable' : '--wire'), weight: 2.2, opacity: .9, dashArray: l.state === 'planned' ? '2 7' : null, lineCap: 'round', smoothFactor: 0 })
      .bindTooltip(() => h('div', {}, h('b', {}, `${l.name}, ${l.gw} GW${l.state === 'planned' ? ' (being built)' : ''}`), h('br'), l.text), { sticky: true, className: 'wraptip' }).addTo(map);
    limits = L.layerGroup().addTo(map); lostLayer = L.layerGroup();
    layers = Object.fromEntries(Object.keys(groups).map(k => [k, L.layerGroup()]));
    map.on('popupopen', e => { if (e.popup.jam) light(e.popup.jam, true); setTimeout(clear, 320, e.popup); }).on('popupclose', e => { if (e.popup.jam) light(null, true); clear(); });
    addEventListener('keydown', e => { if (e.key === 'Escape') map.closePopup(); });
    new ResizeObserver(() => { map.invalidateSize(); fit(); }).observe($('map'));
    view(mode);
  }

  function view(m) {
    mode = m; map.closePopup(); held = null;
    const cost = m === 'cost', show = (l, on) => on ? l.addTo(map) : l.remove();
    show(lostLayer, cost && !hidden.has('lost')); limits.clearLayers();
    for (const [k, l] of Object.entries(layers)) show(l, !cost && !hidden.has(k));
    key(); fit(true);
  }
  function key() {
    const box = (id, name, color, k, layer) => h('label', { for: id }, h('input', { type: 'checkbox', id, checked: hidden.has(k) ? null : '', onchange: e => { e.target.checked ? (hidden.delete(k), layer.addTo(map)) : (hidden.add(k), layer.remove()); } }), color && h('span', { class: 'dot', style: `background:${color}` }), name);
    const line = (style, name) => h('span', { class: 'kl' }, h('i', { style }), name);
    const lines = line('height:2px;background:var(--wire)', 'Power lines, 132kV and up'), cut = line('height:2px;border-radius:0;background:repeating-linear-gradient(90deg,var(--ink) 0 5px,transparent 5px 9px)', 'Where NESO measures the limit');
    if (mode === 'cost') return fill('mapkey', line('height:7px;background:var(--off)', 'Power lines at a bottleneck (thicker cost more)'), lines, cut, line('height:0;border-top:3px dotted var(--cable)', 'Undersea cable being built'),
      box('k-lost', 'Wind switched off, by farm', 'color-mix(in srgb,var(--off) 70%,transparent)', 'lost', lostLayer));
    fill('mapkey', box('k-wind', groups.wind, 'var(--wind)', 'wind', layers.wind), box('k-other', groups.other, 'var(--hydro)', 'other', layers.other), box('k-store', groups.store, 'var(--store)', 'store', layers.store),
      !window.SNAPSHOT && h('label', { for: 'k-osm' }, h('input', { type: 'checkbox', id: 'k-osm', checked: map.hasLayer(streets) ? '' : null, onchange: e => { e.target.checked ? (streets.addTo(map), land.remove()) : (streets.remove(), land.addTo(map).bringToBack()); } }), 'Detailed map'),
      h('span', { class: 'kl' }, h('span', { class: 'dot', style: 'background:var(--off);margin-inline:4px 10px' }), 'Switched off by the grid operator'), line('height:5px;background:var(--off)', 'Power lines at a limit that is full'), cut);
  }
  function fit(force) {
    const w = $('map').clientWidth, wide = matchMedia('(min-width:1181px)').matches, id = `${mode}${w}${$('map').clientHeight}`;
    if (!force && id === fitted) return;
    fitted = id;
    map.fitBounds(wide ? [[53.75, -6.3], [58.75, .7]] : [[53.55, -6.0], [58.75, 2.6]], { paddingTopLeft: [wide ? Math.min(w * .3, 330) : 0, wide ? 10 : 235], paddingBottomRight: [wide ? 80 : w < 380 ? 14 : 0, 10], animate: false });
  }

  const at = (x, icon, size, popup) => L.marker([x.lat, x.lon], { icon: L.divIcon({ html: icon, className: '', iconSize: [size * 2, size * 2] }), title: x.name, alt: x.name, keyboard: true }).bindPopup(popup, { maxWidth: 320 });
  const canvas = (size, ...kids) => s('svg', { width: size * 2, height: size * 2, viewBox: `${-size} ${-size} ${size * 2} ${size * 2}` }, s('circle', { r: size, fill: 'transparent' }), kids);
  function stations(list, details) {
    for (const g of Object.values(layers)) g.clearLayers();
    marks.clear();
    for (const x of list.filter(x => x.lat != null && x.capacity > 0).sort((a, b) => b.capacity - a.capacity)) {
      const g = isWind(x.kind) ? 'wind' : isStore(x.kind) ? 'store' : 'other', R = radius(x.capacity), color = { wind: '--wind', other: '--hydro', store: '--store' }[g];
      const c = css(color), known = x.plan != null, size = Math.ceil(Math.max(R, 12) + 2);
      const run = Math.max(Math.abs(x.now || 0), 0), off = x.down > 1 ? x.down : 0, r1 = R * Math.sqrt(Math.min(1, (run + off) / x.capacity)), r2 = R * Math.sqrt(Math.min(1, run / x.capacity));
      const icon = canvas(size, s('circle', { r: R, fill: known ? '#fff' : c, 'fill-opacity': known ? .55 : .8, stroke: c, 'stroke-width': 1.25 }),
        off ? s('circle', { r: r1, fill: css('--off') }) : null, known && r2 > .5 ? s('circle', { r: r2, fill: c, stroke: off ? css('--sea') : null, 'stroke-width': 1 }) : null);
      const mk = at(x, icon, size, () => card(x, details(x.name)));
      mk.addTo(layers[g]); marks.set(x.name, mk);
    }
  }
  function lost(farms) {
    lostLayer.clearLayers(); lostMarks.clear();
    const list = farms.filter(f => isWind(f.kind) && f.lat != null && f.down > 0).sort((a, b) => b.down - a.down), top = Math.max(1, ...list.map(f => f.down));
    for (const f of list) {
      const R = Math.max(2.5, Math.sqrt(f.down / top) * 24), size = Math.ceil(Math.max(R, 12) + 1), mk = at(f, canvas(size, s('circle', { r: R, fill: css('--off'), 'fill-opacity': .5, stroke: css('--ink'), 'stroke-width': .6 })), size, () => card({ ...f, now: null, down: 0 }, f));
      mk.addTo(lostLayer); lostMarks.set(f.name, mk);
    }
  }
  function card(x, p) {
    const row = (a, b) => b != null && [h('dt', {}, a), h('dd', {}, b)];
    return h('div', {}, h('h3', {}, x.name), h('dl', {}, row('Type', KIND[x.kind]), row('Capacity', `${fmt(x.capacity)} MW`), x.now != null && row(x.now < 0 ? 'Charging now' : 'Running now', `${fmt(Math.abs(x.now))} MW`), x.down > 1 && row('Switched off now', `${fmt(x.down)} MW`),
      p && p.gen != null && row('Made, last 12 months', energy(p.gen)), p && isWind(x.kind) && [row('Switched off, last 12 months', energy(p.down)), p.down > 0 && row(p.gbp < 0 ? 'It paid to stop' : 'Paid to stop', money(Math.abs(p.gbp)))]));
  }
  const shape = b => b.line.filter(p => p[1] >= b.span[0] && p[1] <= b.span[1]);
  const label = (b, ...kids) => L.marker(b.label, { interactive: false, keyboard: false, icon: L.divIcon({ className: { 'SSEN-S': 'blabel up', SSHARN: 'blabel far' }[b.id] || 'blabel', iconSize: [0, 0], html: h('div', {}, kids) }) });

  // The real power lines that cross a limit, drawn over the plain ones, and the cut NESO measures across.
  const wires = (b, color, weight) => Object.entries({ 400: 1, 275: .8, 132: .5 }).map(([kv, k]) => L.polyline(jamLines[b.id][kv], { color, weight: Math.max(1.5, weight * k), opacity: 1, lineCap: 'round', smoothFactor: 0 }));
  const cut = b => L.polyline(shape(b), { color: css('--ink'), weight: 1.4, opacity: .75, dashArray: '5 6', smoothFactor: 0, interactive: false });

  // Pointing at a limit, by its lines, its label or its row in the list, lights it up and dims the other three.
  let held = null;
  function light(id, hold) {
    if (hold) held = id;
    id ??= held;
    for (const [k, x] of sets) {
      const hot = k === id, dim = id && !hot;
      for (const l of x.lines) { l.setStyle({ color: hot ? css('--ink') : l.base.color, weight: l.base.weight + (hot ? 2 : 0), opacity: hot ? 1 : dim ? Math.min(.3, l.base.opacity) : l.base.opacity }); if (hot) l.bringToFront(); }
      const tag = x.label.getElement()?.firstElementChild; tag?.classList.toggle('hot', hot); tag?.classList.toggle('dim', !!dim);
    }
    for (const el of document.querySelectorAll('[data-jam]')) el.classList.toggle('hot', el.dataset.jam === id);
  }
  // Draws one limit. Thin lines are hard to point at, so each has a wide clear one on top.
  function draw(b, color, weight, opacity, mk, tip, words) {
    const pop = L.popup({ maxWidth: 300, autoPanPaddingTopLeft: [10, 104], autoPanPaddingBottomRight: [10, 10] }).setContent(words); pop.jam = b.id;
    cut(b).addTo(limits);
    const lines = wires(b, color, weight).map(l => { l.options.interactive = false; l.setStyle({ opacity }); l.base = { color, weight: l.options.weight, opacity }; return l.addTo(limits); });
    mk.options.interactive = true; mk.addTo(limits); sets.set(b.id, { lines, label: mk });
    for (const l of [...wires(b, '#000', 1).map(l => l.setStyle({ opacity: 0, weight: 18 }).addTo(limits)), mk]) {
      l.on('mouseover', () => light(b.id)).on('mouseout', () => light(null));
      l.bindTooltip(tip, { sticky: l !== mk, opacity: 1, className: 'wraptip' }).bindPopup(pop);   // the pop-up is for touch screens, which have no pointer
    }
  }
  // The title sits over the map, so it steps aside when a pop-up needs the space.
  function clear(popup) {
    const box = popup?.isOpen() && popup.getElement()?.getBoundingClientRect(), wrap = $('map').parentElement;
    wrap.classList.toggle('covered', !!box && [...wrap.querySelectorAll('.overlay h1,.overlay p')].some(e => { const r = e.getBoundingClientRect(); return r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top; }));
  }

  // What each limit cost over the last 12 months.
  function costs(rows, words) {
    limits.clearLayers(); jams.clear(); sets.clear();
    const top = Math.max(1, ...rows.map(r => r.cost));
    for (const r of rows) {
      const b = facts.boundaries.find(b => b.id === r.id);
      const mk = label(b, h('b', {}, money(r.cost)), h('span', {}, b.short)); jams.set(r.id, mk);
      draw(b, css('--off'), 3 + 6 * Math.max(r.cost, 0) / top, 1, mk, () => h('div', {}, h('b', {}, `Bottleneck: ${b.short}`), h('br'), `${b.name}. Cost about ${money(r.cost)}${r.over_share != null ? `, over its limit ${pct(r.over_share)} of the time` : ''}. Select it for more.`), () => words(r));
    }
  }
  function boundaries(live) {
    limits.clearLayers(); sets.clear();
    for (const b of facts.boundaries) {
      const now = live && live[b.id], full = now?.limit ? now.flow / now.limit : null, over = full != null && full >= 1;
      const say = () => h('div', {}, h('b', {}, `Bottleneck: ${b.short}`), h('br'), `${b.name}. `, now ? `Forecast to want ${gw(now.flow)} GW through. ${now.limit ? `Limit now ${gw(now.limit)} GW.` : 'No limit applies now.'}` : `Built to carry ${b.gw} GW.`);
      draw(b, css('--off'), 5, over ? 1 : 0, label(b, h('b', {}, now ? (over ? 'Full' : full != null ? `${pct(full)} full` : 'No limit') : `${b.gw} GW`), h('span', {}, b.short)), say, say);
    }
  }
  function open(name) {
    if (mode === 'cost' && !lostMarks.has(name)) askMode('now');
    const m = (mode === 'cost' ? lostMarks : marks).get(name);
    if (m) { $('map').scrollIntoView({ block: 'start' }); map.setView(m.getLatLng(), Math.max(map.getZoom(), 7.5)); m.openPopup(); }
  }
  const openJam = id => jams.get(id)?.openPopup();
  return { init, view, stations, lost, costs, boundaries, open, openJam, light, KIND, has: n => marks.has(n) || lostMarks.has(n) };
})();
