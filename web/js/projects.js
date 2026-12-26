// The projects map: every renewable scheme in Scotland, with filters, a list, and each wind farm's turbines
// on the hills. It loads its own files, from the projects folder, the first time its tab opens.
const Projects = (() => {
  // Name, then its colour token in style.css. The phases use the same blue steps as the chart of wind farms on the way.
  const TYPES = {
    onshore: ['Onshore wind', '--wind'], offshore: ['Offshore wind', '--gas'], solar: ['Solar', '--nuclear'], battery: ['Battery storage', '--store'],
    hydro: ['Hydro and pumped storage', '--hydro'], marine: ['Wave and tidal', '--aqua'], bio: ['Bioenergy and waste', '--new'], other: ['Hydrogen and other', '--red'],
  };
  // Name, how solid the marker is when coloured by type, then the token used when colouring by phase.
  const PHASES = {
    scoping: ['Scoping', .06, '--axis'], planning: ['In planning', .2, '--s4'], consented: ['Consented, not yet built', .5, '--s3'], construction: ['Under construction', .75, '--s2'],
    operational: ['Operational', 1, '--s1'], ended: ['Refused, withdrawn, replaced or closed', 0, '--grey'], unknown: ['Phase not given', .35, '--grey'],
  };
  const FILES = {
    repd: { file: 'repd_scotland.csv', name: 'Planning database', by: 'UK Government', mw: true },
    heat: { file: 'heatmap_supply.csv', name: 'Heat Map supply points', by: 'Scottish Government, November 2023' },
    nature: { file: 'naturescot_windfarms.csv', name: 'Onshore wind farm sites', by: 'NatureScot. Includes scoping' },
    turb: { file: 'layouts.csv', name: 'Wind turbine layouts', by: 'Councils and planning case files' },
  };
  const COUNCIL_LAYOUTS = {
    h: ['Highland Council wind turbine locations, to 31 December 2025', 'https://www.spatialdata.gov.scot/geonetwork/srv/api/records/1ab6d829-9f6d-4fee-bd4a-f267d01bb292'],
    n: ['North Ayrshire Council approved wind turbines', 'https://maps-north-ayrshire.opendata.arcgis.com/datasets/38a6767372514e9a9362abb5dbabbe8a_0'],
  };
  const TOWNS = [['Glasgow', 55.862, -4.239, 5], ['Edinburgh', 55.948, -3.219, 5], ['Aberdeen', 57.145, -2.105, 5], ['Inverness', 57.467, -4.233, 5], ['Dundee', 56.47, -3, 6.5], ['Perth', 56.393, -3.436, 7], ['Stirling', 56.117, -3.937, 7.5], ['Fort William', 56.816, -5.112, 6.5], ['Oban', 56.415, -5.472, 7], ['Ayr', 55.45, -4.617, 7], ['Dumfries', 55.067, -3.55, 6.5],
    ['Stranraer', 54.904, -5.026, 7], ['Galashiels', 55.617, -2.807, 7.5], ['Stornoway', 58.209, -6.387, 6], ['Portree', 57.413, -6.194, 7], ['Ullapool', 57.895, -5.161, 7], ['Wick', 58.433, -3.083, 6.5], ['Kirkwall', 58.967, -2.95, 6], ['Lerwick', 60.15, -1.15, 5], ['Elgin', 57.649, -3.315, 7.5], ['Peterhead', 57.508, -1.784, 7.5], ['Campbeltown', 55.424, -5.605, 7.5]];
  const HOME = [[54.65, -8.1], [60.85, .6]], PAGE = 60;
  const START = () => ({ src: 'repd', types: Object.keys(TYPES), phases: Object.keys(PHASES).filter(p => p !== 'ended'), council: '', decider: '', min: 0, q: '', pos: false, colour: 'type', tab: 'filters', foot: false, lines: true, only: false, sort: 'mw' });

  let st = START(), opts, map, base = [], foot = null, turbines = null, relief = null, items = [], shown = [], limit = PAGE, site = null, ring = null, popup, scale, started = null;
  let marks, sites, land, names, lines, plot, tags, shade, canvas, Mark, Rotor;
  const data = {}, el = id => $('pj-' + id), put = (id, ...kids) => fill('pj-' + id, ...kids);

  const power = m => m >= 1000 ? `${(m / 1000).toLocaleString('en-GB', { maximumFractionDigits: 1 })} GW` : `${m.toLocaleString('en-GB', { maximumFractionDigits: m < 10 ? 2 : m < 100 ? 1 : 0 })} MW`;
  const day = d => d ? dayLabel(d, { day: 'numeric', month: 'short', year: 'numeric' }) : '';
  const apart = (a, b) => { const d = (Date.parse(b) - Date.parse(a)) / 864e5; return !(d >= 0) ? null : d < 340 ? plural(Math.max(1, Math.round(d / 30.4)), 'month') : `${fmt(d / 365.25, 1).replace('.0', '')} ${Math.abs(d / 365.25 - 1) < .05 ? 'year' : 'years'}`; };
  const count = n => plural(+n, 'turbine'), isWind = r => r.type === 'onshore' || r.type === 'offshore', sum = a => a.reduce((t, r) => t + (r.mw || 0), 0);
  const paints = {}, css = name => paints[name] ??= colour(name, el('map'));
  const mix = (a, b, t) => '#' + [1, 3, 5].map(i => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('');
  const button = (text, act, cls = 'link') => h('button', { type: 'button', class: cls, onclick: e => { e.stopPropagation(); act(e); } }, text);
  const out = (url, text) => h('a', { href: url, target: '_blank', rel: 'noopener' }, text);
  const rows = (...pairs) => h('dl', {}, pairs.filter(p => p[1]).map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]));

  // ---- markers: one shape per type, so colour is never the only clue ---------------------
  const ngon = (n, R, turn) => Array.from({ length: n }, (_, i) => { const a = turn + i * 2 * Math.PI / n; return [R * Math.cos(a), R * Math.sin(a)]; }), UP = -Math.PI / 2;
  const plus = (a, b) => [[-b, -a], [b, -a], [b, -b], [a, -b], [a, b], [b, b], [b, a], [-b, a], [-b, b], [-a, b], [-a, -b], [-b, -b]];
  const SHAPE = { onshore: null, offshore: ngon(3, 1.45, UP), solar: ngon(4, 1.25, UP), battery: ngon(4, 1.25, Math.PI / 4), hydro: ngon(3, 1.45, -UP), marine: ngon(5, 1.18, UP), bio: ngon(6, 1.12, 0), other: plus(1.12, .45) };
  function paint(type, phase, by = st.colour) {
    const fill = css(by === 'type' ? TYPES[type][1] : PHASES[phase][2]), alpha = by === 'type' ? PHASES[phase][1] : phase === 'ended' ? .15 : .85;
    return { fill, alpha, line: mix(fill, css('--ink'), phase === 'ended' ? .1 : .35) };
  }
  function icon(type, phase, by) {
    const c = paint(type, phase, by), look = { fill: c.fill, 'fill-opacity': c.alpha, stroke: c.line, 'stroke-width': 1.6 };
    return s('svg', { viewBox: '-11 -11 22 22', width: 22, height: 22, 'aria-hidden': 'true' }, SHAPE[type] ? s('polygon', { points: SHAPE[type].map(p => p.map(x => (x * 7.5).toFixed(1))).join(' '), ...look }) : s('circle', { r: 7.5, ...look }));
  }

  // ---- files ------------------------------------------------------------------------------
  function parse(text) {
    const all = []; let row = [], v = '', quoted = false; text = text.replace(/^\ufeff/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) { if (c !== '"') v += c; else if (text[i + 1] === '"') { v += '"'; i++; } else quoted = false; }
      else if (c === '"') quoted = true;
      else if (c === ',') { row.push(v); v = ''; }
      else if (c === '\n') { row.push(v.replace(/\r$/, '')); all.push(row); row = []; v = ''; }
      else v += c;
    }
    if (v || row.length) { row.push(v); all.push(row); }
    const keys = all.shift().map(x => x.trim());
    return all.filter(r => r.length > 1).map(r => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? ''])));
  }
  const number = v => { const x = String(v ?? '').replace(/[,\s]/g, ''); return x && isFinite(x) ? +x : null; };
  function ready(r) {
    r.mw = number(r.mw); r.lat = number(r.lat); r.lon = number(r.lon);
    r.find = [r.name, r.operator, r.council, r.ref, r.tech, r.authority].join(' ').toLowerCase();
    r.has = /(^|\|)\d/.test(r.layouts || '');
    r.who = /S36/.test(r.authority || '') ? 'min' : /Marine|Crown Estate/.test(r.authority || '') ? 'sea' : 'loc';
    return r;
  }
  const wait = text => { el('wait').hidden = !text; put('wait', text || ''); };
  async function get(file, kind) {
    const r = await fetch('projects/' + file); if (!r.ok) throw new Error(`${file}: ${r.status}`);
    const reader = r.body.getReader(), parts = []; let n = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); n += value.length; wait(`Loading, ${fmt(n / 1024)} KB`); }
    const text = await new Blob(parts).text();
    return kind === 'csv' ? parse(text).map(ready) : kind === 'text' ? text : JSON.parse(text);
  }
  const failed = e => { console.error(e); wait(''); put('read', location.protocol === 'file:' ? 'This map needs the page to come from a web server, so its files can load.' : 'The project files did not load. Reload the page to try again.'); };

  // British National Grid to latitude and longitude. gridscot/projects.py has the same sums.
  function latLon(E, N) {
    const D = Math.PI / 180, a = 6377563.396, b = 6356256.909, F = .9996012717, p0 = 49 * D, n = (a - b) / (a + b), e2 = 1 - b * b / (a * a), n2 = n * n, n3 = n2 * n; let p = p0, M = 0, tries = 0;
    do {
      p += (N + 100000 - M) / (a * F); const d = p - p0, t = p + p0;
      M = b * F * ((1 + n + 1.25 * n2 + 1.25 * n3) * d - (3 * n + 3 * n2 + 21 / 8 * n3) * Math.sin(d) * Math.cos(t) + (15 / 8 * n2 + 15 / 8 * n3) * Math.sin(2 * d) * Math.cos(2 * t) - 35 / 24 * n3 * Math.sin(3 * d) * Math.cos(3 * t));
    } while (Math.abs(N + 100000 - M) > 1e-5 && tries++ < 50);
    const S = Math.sin(p), C = Math.cos(p), T = S / C, nu = a * F / Math.sqrt(1 - e2 * S * S), rho = a * F * (1 - e2) / (1 - e2 * S * S) ** 1.5, et = nu / rho - 1, d = E - 400000, T2 = T * T, T4 = T2 * T2;
    const la = p - T / (2 * rho * nu) * d ** 2 + T / (24 * rho * nu ** 3) * (5 + 3 * T2 + et - 9 * T2 * et) * d ** 4 - T / (720 * rho * nu ** 5) * (61 + 90 * T2 + 45 * T4) * d ** 6;
    const lo = -2 * D + d / (C * nu) - d ** 3 / (6 * C * nu ** 3) * (nu / rho + 2 * T2) + d ** 5 / (120 * C * nu ** 5) * (5 + 28 * T2 + 24 * T4);
    const v = a / Math.sqrt(1 - e2 * Math.sin(la) ** 2), x = v * Math.cos(la) * Math.cos(lo), y = v * Math.cos(la) * Math.sin(lo), z = (1 - e2) * v * Math.sin(la), q = 1 - 20.4894e-6, w = D / 3600, rx = .1502 * w, ry = .247 * w, rz = .8421 * w;
    const X = 446.448 + x * q - y * rz + z * ry, Y = -125.157 + x * rz + y * q - z * rx, Z = 542.06 - x * ry + y * rx + z * q, A = 6378137, B = 6356752.314245, G = 1 - B * B / (A * A), P = Math.hypot(X, Y); let L = Math.atan2(Z, P * (1 - G));
    for (let i = 0; i < 6; i++) L = Math.atan2(Z + G * A / Math.sqrt(1 - G * Math.sin(L) ** 2) * Math.sin(L), P);
    return [L / D, Math.atan2(Y, X) / D];
  }
  const inRing = (la, lo, ring) => { let c = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) if ((ring[i][1] > la) !== (ring[j][1] > la) && lo < (ring[j][0] - ring[i][0]) * (la - ring[i][1]) / (ring[j][1] - ring[i][1]) + ring[i][0]) c = !c; return c; };
  const within = (la, lo, g) => (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).some(shape => inRing(la, lo, shape[0]));

  // Someone's own CSV: guess which column is which from the headings.
  function adopt(list) {
    const keys = Object.keys(list[0] || {}), pick = (...tests) => { for (const t of tests) { const k = keys.find(x => t.test(x)); if (k) return k; } };
    const c = { name: pick(/^site name$/i, /name|title|site/i), tech: pick(/^technology type$/i, /tech|energy.?type|^type$/i, /type/i), mw: pick(/^installed capacity/i, /capacity|\bmw\b/i), status: pick(/^development status$/i, /status|phase|stage/i), who: pick(/operator|applicant|developer/i), x: pick(/^x.?coord/i, /easting/i, /^x$/i), y: pick(/^y.?coord/i, /northing/i, /^y$/i), lat: pick(/^lat/i), lon: pick(/^lon|^lng/i), au: pick(/planning authority|local.?auth/i), ref: pick(/planning application ref/i, /ref/i), geo: pick(/geom|shape|wkt/i) };
    const phase = t => { t = t.toLowerCase(); return /refus|reject|withdr|expire|abandon|revis|decom|lapsed|no application/.test(t) ? 'ended' : /scop/.test(t) ? 'scoping' : /await|not built|approv|consent|grant|permitted/.test(t) ? 'consented' : /construct/.test(t) ? 'construction' : /operat|install|complete|existing/.test(t) ? 'operational' : /submit|pending|applic|planning|proposed/.test(t) ? 'planning' : 'unknown'; };
    const type = t => { t = t.toLowerCase(); return /offshore/.test(t) ? 'offshore' : /wind|turbine/.test(t) ? 'onshore' : /solar|photo|pv/.test(t) ? 'solar' : /pumped|hydro(?!gen)/.test(t) ? 'hydro' : /batter|storage|bess/.test(t) ? 'battery' : /tidal|wave|marine/.test(t) ? 'marine' : /bio|waste|landfill|anaerobic|conversion/.test(t) ? 'bio' : 'other'; };
    const date = t => { const m = /(\d\d)\/(\d\d)\/(\d{4})/.exec(t || ''); return m ? `${m[3]}-${m[2]}-${m[1]}` : ''; }, get = (r, k) => (r[c[k]] || '').trim();
    return list.filter(r => r.Country === undefined || r.Country.trim() === 'Scotland').map(r => {
      let la = c.lat && number(r[c.lat]), lo = c.lon && number(r[c.lon]), x = c.x && number(r[c.x]), y = c.y && number(r[c.y]);
      if (la == null && x == null && c.geo) { const m = /(-?[\d.]+)[ ,]+(-?[\d.]+)/.exec(r[c.geo]); if (m) { x = +m[1]; y = +m[2]; } }
      if ((la == null || lo == null) && x != null && y != null) [la, lo] = Math.abs(x) <= 180 && Math.abs(y) <= 90 ? [y, x] : latLon(x, y);
      const ok = la > 54 && la < 62 && lo > -12 && lo < 4, area = ok && base.find(f => f.properties.n && within(la, lo, f.geometry));
      return ready({ name: get(r, 'name') || 'Unnamed', type: type(get(r, 'tech')), tech: get(r, 'tech') || 'Type not given', mw: r[c.mw], phase: phase(get(r, 'status')), status: get(r, 'status'), operator: get(r, 'who'), authority: get(r, 'au'), ref: get(r, 'ref'), lat: ok ? la : '', lon: ok ? lo : '', council: !ok ? 'Not located' : area ? area.properties.n : 'Offshore',
        submitted: date(r['Planning Application Submitted']), granted: date(r['Planning Permission  Granted']), construction: date(r['Under Construction']), operational: date(r['Operational']) });
    });
  }
  async function ownFile() {
    const f = el('file').files[0], say = t => put('filenote', t); if (!f) return;
    try {
      const b = await f.arrayBuffer(); let t; try { t = new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { t = new TextDecoder('windows-1252').decode(b); }
      const own = adopt(parse(t)); if (!own.length) throw new Error('no Scottish rows'); if (!own.some(r => r.lat != null)) throw new Error('no coordinates');
      data.own = own; data.own.title = f.name; say(`Showing ${plural(own.length, 'row')} from ${f.name}.`); st.types = Object.keys(TYPES); st.council = ''; use('own');
    } catch (e) { say(`That file could not be shown (${e.message}). It needs a row of headings, with a name, a status, and either latitude and longitude or British National Grid coordinates.`); }
  }

  // ---- the map ----------------------------------------------------------------------------
  function build() {
    map = L.map('pj-map', { preferCanvas: true, zoomSnap: .25, zoomDelta: .75, minZoom: 5, maxZoom: 15, maxBounds: [[51.5, -17], [63.5, 8]], zoomControl: false, attributionControl: false });
    L.control.attribution({ position: 'bottomright', prefix: false }).addAttribution('Boundaries: ONS, OS, Natural Earth. Lines: OpenStreetMap').addTo(map); L.control.zoom({ position: 'bottomright' }).addTo(map); map.fitBounds(HOME);
    for (const [name, z] of [['land', 210], ['relief', 250], ['wires', 300], ['sites', 350], ['marks', 420], ['turbines', 430]]) { const p = map.createPane(name); p.style.zIndex = z; p.style.pointerEvents = 'none'; }
    canvas = Object.fromEntries(['land', 'wires', 'sites', 'marks', 'turbines'].map(n => [n, L.canvas({ pane: n, padding: .35 })]));
    Mark = L.CircleMarker.extend({ _updatePath() { const r = this._renderer; if (!r._drawing || this._empty()) return; const c = r._ctx, p = this._point, R = this._radius, q = this.options.shape; c.beginPath(); if (q) { q.forEach((v, i) => c[i ? 'lineTo' : 'moveTo'](p.x + v[0] * R, p.y + v[1] * R)); c.closePath(); } else c.arc(p.x, p.y, R, 0, 7); r._fillStroke(c, this); } });
    Rotor = L.CircleMarker.extend({ _updatePath() { const r = this._renderer; if (!r._drawing || this._empty()) return; const c = r._ctx, p = this._point, R = this._radius; c.beginPath(); c.arc(p.x, p.y, R, 0, 7); r._fillStroke(c, this); c.save(); c.globalAlpha = 1; c.strokeStyle = '#fff'; c.lineWidth = Math.max(1.6, R * .24); c.lineCap = 'round'; c.beginPath(); for (let i = 0; i < 3; i++) { const a = UP + i * 2 * Math.PI / 3; c.moveTo(p.x, p.y); c.lineTo(p.x + Math.cos(a) * R * .68, p.y + Math.sin(a) * R * .68); } c.stroke(); c.restore(); } });
    [land, lines, sites, marks, names] = Array.from({ length: 5 }, () => L.layerGroup().addTo(map)); plot = L.layerGroup(); tags = L.layerGroup(); scale = L.control.scale({ imperial: false, position: 'bottomleft', maxWidth: 160 });
    const Shade = L.GridLayer.extend({ createTile(c) { const k = `${c.x}_${c.y}`, img = h('img', { alt: '', src: relief.has(k) ? `projects/relief/${k}.webp` : null }); img.onerror = () => img.remove(); return img; } });
    shade = new Shade({ pane: 'relief', tileSize: 1024, minNativeZoom: 12, maxNativeZoom: 12, minZoom: 9, maxZoom: 15 });
    popup = L.popup({ maxWidth: 320, minWidth: 230, autoPanPadding: [20, 20] });

    map.on('popupclose', () => { circle(null); el('stage').classList.remove('busy'); }).on('mouseout', () => { el('tip').hidden = true; });
    map.on('zoomend', () => { drawMarks(); drawNames(); if (site) drawSite(); });
    map.on('click', e => { el('tip').hidden = true; if (site) { const t = turbineAt(e.containerPoint); return t ? pickTurbine(t) : map.closePopup(); } const near = at(e.containerPoint); near.length ? show(near) : map.closePopup(); });
    map.on('mousemove', e => {
      const tip = el('tip'), near = site ? [turbineAt(e.containerPoint)].filter(Boolean) : at(e.containerPoint), x = near[0]; map.getContainer().style.cursor = x ? 'pointer' : '';
      if (!x || matchMedia('(hover:none)').matches) { tip.hidden = true; return; }
      if (site) fill(tip, h('b', {}, x.no || 'Turbine'), [x.tip && `${x.tip} m to blade tip`, x.kw && power(x.kw / 1000)].filter(Boolean).join(', ') || `${x.e}, ${x.n}`);
      else fill(tip, h('b', {}, x.name), [x.mw != null ? power(x.mw) : x.size, x.tech, PHASES[x.phase][0]].filter(Boolean).join(', '), near.length > 1 && h('span', {}, ` and ${near.length - 1} more here`));
      tip.hidden = false; const w = el('stage').clientWidth, p = e.containerPoint;
      tip.style.left = `${Math.max(4, Math.min(p.x + 14, w - tip.offsetWidth - 6))}px`; tip.style.top = `${p.y + tip.offsetHeight + 24 > el('stage').clientHeight ? p.y - tip.offsetHeight - 10 : p.y + 14}px`;
    });
    new ResizeObserver(() => {
      if (!el('stage').clientWidth) return; const w = map.getSize().x; map.invalidateSize({ animate: false });
      if (site) fitSite(); else if (!st.council && !popup.isOpen() && Math.abs(map.getSize().x - w) > 40) map.fitBounds(HOME, { animate: false });
    }).observe(el('stage'));
  }

  const grow = () => Math.min(2.1, Math.max(.8, .8 + (map.getZoom() - 6) * .24)), radius = m => Math.min(27, m == null ? 3.6 : 3.2 + Math.sqrt(m) * .38) * grow();
  function drawLand() {
    const near = css(site ? '--slope' : '--land'), far = css('--far'), color = css('--edge'); land.clearLayers();
    L.geoJSON(base, { renderer: canvas.land, pane: 'land', interactive: false, style: f => ({ color, weight: f.properties.n ? .8 : .5, fillColor: f.properties.n ? near : far, fillOpacity: 1 }) }).addTo(land);
  }
  function drawLines() {
    lines.clearLayers(); if (!st.lines) return;
    const plain = css('--wire'), full = css('--off'), line = (at, color, weight, opacity) => L.polyline(at, { renderer: canvas.wires, pane: 'wires', interactive: false, color, weight, opacity, smoothFactor: 1 }).addTo(lines);
    for (const [kv, w, o] of [['132', .7, .3], ['275', 1.2, .5], ['400', 1.8, .7]]) line(opts.grid[kv], plain, w, o);
    for (const j of Object.values(opts.grid.jam)) for (const [kv, w] of [['132', 1.8], ['275', 2.8], ['400', 3.6]]) line(j[kv], full, w, 1);
  }
  function drawNames() {
    names.clearLayers(); if (site) return;
    const z = map.getZoom(), put = (text, where, cls, anchor) => L.marker(where, { interactive: false, keyboard: false, icon: L.divIcon({ className: cls, html: h('span', {}, text), iconSize: null, iconAnchor: anchor }) }).addTo(names);
    for (const [n, a, b, from] of TOWNS) if (z >= from) put(n, [a, b], 'pj-town', [-6, 6]);
    if (z >= 8.25) for (const f of base) if (f.properties.n) put(f.properties.n, f.properties.c, 'pj-area', [0, 0]);
    if (st.lines && z >= 6.5) for (const b of opts.facts.boundaries) put(`${b.short} bottleneck`, b.label, 'pj-jam', [0, 0]);
  }
  function drawSites() {
    sites.clearLayers(); const own = st.src === 'nature' && !site; if (!foot || !(own || st.foot || site)) return;
    const ids = new Set(own ? shown.map(r => +r.id) : []), ink = css('--ink');
    L.geoJSON(own ? foot.filter(f => ids.has(f.properties.i)) : foot, { renderer: canvas.sites, pane: 'sites', interactive: false, style: f => { if (!own) return { color: ink, weight: 1, opacity: .55, fillOpacity: .05, fillColor: ink }; const c = paint('onshore', f.properties.p); return { color: c.line, weight: 1.2, fillColor: c.fill, fillOpacity: Math.max(.12, c.alpha * .75) }; } }).addTo(sites);
  }
  function drawMarks() {
    marks.clearLayers(); if (site) return; const area = st.src === 'nature';
    for (const r of shown) if (r.lat != null) {
      const c = paint(r.type, r.phase); r.r = area ? 2.6 * grow() : radius(st.src === 'turb' ? r.turbines * 4 : r.mw);
      marks.addLayer(new Mark([r.lat, r.lon], { renderer: canvas.marks, pane: 'marks', interactive: false, radius: r.r, shape: SHAPE[r.type], color: c.line, weight: r.phase === 'ended' ? .9 : 1.2, fillColor: c.fill, fillOpacity: c.alpha * .92 }));
    }
    if (!hasMW()) return put('size', area ? 'Shaded areas are site boundaries' : st.src === 'turb' ? 'Bigger markers have more turbines' : 'All one size: this file has no MW');
    const sizes = [10, 100, 1000], R = sizes.map(radius), top = Math.max(...R); let x = 0;
    const kids = sizes.map((v, i) => { const w = Math.max(2 * R[i], 54) + 6; x += w; return [s('circle', { cx: x - w / 2, cy: 2 * top + 2 - R[i], r: R[i], fill: 'none', stroke: 'currentColor', 'stroke-width': 1.3 }), s('text', { x: x - w / 2, y: 2 * top + 18, 'text-anchor': 'middle' }, `${fmt(v)} MW`)]; });
    put('size', s('svg', { width: x, height: 2 * top + 23, role: 'img', 'aria-label': 'Marker size shows capacity' }, kids));
  }
  const at = pt => shown.filter(r => r.lat != null).map(r => ({ r, d: map.latLngToContainerPoint([r.lat, r.lon]).distanceTo(pt) })).filter(x => x.d <= Math.max(11, x.r.r + 2)).sort((a, b) => a.d - b.d).map(x => x.r);
  function circle(r) { ring?.remove(); ring = r && L.circleMarker([r.lat, r.lon], { pane: 'markerPane', interactive: false, radius: (r.r || 5) * (SHAPE[r.type] ? 1.4 : 1) + 5, color: css('--ink'), weight: 3, fill: false }).addTo(map); }

  // ---- one project --------------------------------------------------------------------------
  // What the rest of the page knows about it: when it joins the grid, the bottlenecks in its way, and its metered output.
  function onGrid(r) {
    const j = st.src === 'repd' && opts.facts.projects.joins[r.id], f = r.station && opts.farm(r.station), kids = [];
    if (j) {
      const [from, to, most, least, guess] = j, pass = opts.facts.boundaries.slice(opts.facts.boundaries.length - most).map(b => b.short);
      kids.push(rows([guess ? 'Likely to connect' : 'Due to connect', guess ? `About ${from}` : from === to ? String(from) : `${from} to ${to}`], ['Bottlenecks', most ? `${pass.join(', ')}, on the way south${least < most ? ' (part of its power)' : ''}` : 'None. It connects in England']), !!guess && h('p', { class: 'soft' }, 'The year is an estimate from how long past projects took.'));
    }
    if (f) kids.push(rows(['Made, last 12 months', f.gen > 0 && energy(f.gen)], ['Switched off', f.gen != null && energy(f.down)], ['Paid to switch off', f.down > 0 && money(f.gbp)]), f.capacity > 1.25 * (r.mw || 0) && h('p', { class: 'soft' }, `These are for ${fmt(f.capacity)} MW metered together as ${r.station}, which can include other phases.`));
    if (r.station && opts.onStation(r.station, true)) kids.push(h('p', {}, button('See it on the grid map', () => opts.onStation(r.station))));
    return kids.length > 0 && [h('h4', {}, 'On the grid'), kids];
  }
  function detail(r) {
    const ecu = /ECU\d{8}/.exec(r.ref || ''), n = +r.turbines, layouts = st.src === 'turb', after = (d, from) => d && [day(d), apart(from, d) && h('span', { class: 'soft' }, ` after ${apart(from, d)}`)];
    return h('div', { class: 'pj-one' }, h('h3', {}, r.name), h('p', { class: 'mw' }, layouts ? count(n) : r.mw != null ? power(r.mw) : r.size || (r.hectares ? `${fmt(+r.hectares)} ha site` : 'MW not published')), h('p', { class: 'soft' }, `${r.tech}. ${r.status || PHASES[r.phase][0]}`),
      isWind(r) && (r.lat != null || r.has) && h('p', {}, button(r.has || layouts ? 'Open site and turbines' : 'Open site view', () => openSite(r), 'go')),
      rows(['Developer', r.operator], ['Location', r.council === 'Not located' ? 'No coordinates published' : r.council], ['Decided by', r.authority === 'Scottish Government (S36)' ? 'Scottish Ministers (section 36)' : r.authority], ['Reference', r.ref !== 'NA' && r.ref], ['Turbines', n && !layouts ? `${n}${+r.height ? `, up to ${+r.height} m` : ''}` : ''],
        ['Applied', day(r.submitted)], ['Waiting', r.phase === 'planning' && r.submitted && data.asOf && `${apart(r.submitted, data.asOf)} by ${dayLabel(data.asOf, { month: 'long', year: 'numeric' })}`], ['Consented', after(r.granted, r.submitted)], ['Build began', after(r.construction, r.granted)], ['Operational', after(r.operational, r.construction)]),
      onGrid(r),
      ecu && h('p', {}, out(`https://energyconsents.scot/ApplicationDetails.aspx?cr=${ecu[0]}`, 'Case file on the Energy Consents portal')),
      r.council === 'Offshore' && !/offshore|marine/.test(r.type) && h('p', { class: 'soft' }, 'The published coordinates are off the coast, so this position may be wrong.'),
      r.lat != null && h('p', {}, out(`https://www.openstreetmap.org/?mlat=${r.lat}&mlon=${r.lon}#map=14/${r.lat}/${r.lon}`, 'See the location on OpenStreetMap')));
  }
  function show(list) {
    const stage = el('stage'), one = r => { const d = detail(r); if (list.length > 1) d.append(button(`Back to ${list.length} projects here`, all)); popup.setContent(d); circle(r); };
    const all = () => { popup.setContent(h('div', { class: 'pj-one many' }, h('h3', {}, `${list.length} projects here`), list.slice(0, 40).map(r => button([r.name, h('small', {}, [r.mw != null && power(r.mw), r.tech, r.status].filter(Boolean).join(', '))], () => one(r), 'pick')))); circle(list[0]); };
    popup.options.maxHeight = Math.min(600, stage.clientHeight - (stage.clientWidth < 600 ? 90 : 120));
    popup.setLatLng([list[0].lat, list[0].lon]).openOn(map); stage.classList.add('busy'); list.length > 1 ? all() : one(list[0]);
  }
  const narrow = () => matchMedia('(max-width:900px)').matches, toStage = () => { if (narrow()) el('stage').scrollIntoView({ block: 'start' }); };
  function visit(r) { map.setView([r.lat, r.lon], Math.max(map.getZoom(), 9.5), { animate: false }); show([r]); toStage(); }

  // ---- one wind farm, turbine by turbine --------------------------------------------------------
  const km = (a, b) => Math.hypot((a.lat - b.lat) * 111.3, (a.lon - b.lon) * 111.3 * Math.cos(a.lat * Math.PI / 180));
  async function loadSites() {
    data.turb ??= await get(FILES.turb.file, 'csv'); data.repd ??= await get(FILES.repd.file, 'csv'); foot ??= await get('naturescot_footprints.json'); relief ??= new Set(await get('relief.json').catch(() => []));
    if (!turbines) {
      const all = {}; for (const r of parse(await get('turbines.csv', 'text'))) { const [lat, lon] = latLon(+r.e, +r.n); (all[r.layout] ??= []).push({ ...r, tip: number(r.tip), hub: number(r.hub), rotor: number(r.rotor), kw: number(r.kw), lat, lon }); }
      turbines = all;
    }
    wait('');
  }
  async function openSite(r) {
    try { await loadSites(); } catch (e) { return failed(e); }
    const all = data.turb, from = st.src, main = [], maybe = [], twin = from === 'heat' && data.repd.find(x => x.name.toLowerCase() === r.name.toLowerCase() && isWind(x) && x.lat != null && km(x, r) < 3);
    if (from === 'turb') main.push(+r.id);
    else for (const v of ((twin || r).layouts || '').split('|').filter(Boolean)) v[0] === '~' ? maybe.push(+v.slice(1)) : main.push(+v);
    if (from === 'nature') {
      const g = foot.find(f => f.properties.i === +r.id)?.geometry;
      if (g) main.push(...all.filter(l => l.phase !== 'ended' && km(l, r) < 25 && turbines[l.id].filter(t => within(t.lat, t.lon, g)).length >= .6 * turbines[l.id].length).sort((a, b) => (b.phase === r.phase) - (a.phase === r.phase) || b.turbines - a.turbines).map(l => +l.id));
    }
    const centre = main.length ? all[main[0]] : r; if (centre.lat == null) return;
    const seen = new Set([...main, ...maybe]), close = all.filter(l => !seen.has(+l.id) && +l.turbines > 1 && km(l, centre) < 5).sort((a, b) => km(a, centre) - km(b, centre)).slice(0, 8).map(l => +l.id);
    map.closePopup(); el('tip').hidden = true;
    site = { r, from, main, other: [...maybe.filter(i => km(all[i], centre) < 30), ...close], sel: main[0] ?? null, maybe: maybe.length, ghost: true, centre, off: main.length && r.lat != null && from === 'repd' ? Math.min(...turbines[main[0]].map(t => km(t, r))) : 0 };
    $('pj').classList.add('insite'); el('site').hidden = false; el('panel').scrollTop = 0;
    for (const l of [shade, plot, tags, scale]) l.addTo(map);
    drawLand(); drawMarks(); drawNames(); drawSites(); fitSite(); drawSite(); sitePanel(); toStage();
  }
  function closeSite(quiet) {
    const r = site.r; site = null; $('pj').classList.remove('insite'); el('site').hidden = true; map.closePopup(); for (const l of [shade, plot, tags, scale]) l.remove(); drawLand();
    if (quiet) return; draw(); r.lat != null ? map.setView([r.lat, r.lon], 8.5, { animate: false }) : zoomTo();
  }
  const picked = () => site.sel == null ? [] : turbines[site.sel];
  function fitSite() { const T = picked(), b = T.length ? L.latLngBounds(T.map(t => [t.lat, t.lon])) : L.latLng(site.centre.lat, site.centre.lon).toBounds(5000); map.fitBounds(b.pad(.12), { animate: false, maxZoom: 14.5, padding: [30, 30] }); }
  function drawSite() {
    const T = picked(), layout = data.turb[site.sel], z = map.getZoom(), R = Math.max(5, Math.min(12, 3 + (z - 10) * 2.3)), soft = css('--soft'), bg = css('--bg'), on = { renderer: canvas.turbines, pane: 'turbines', interactive: false };
    plot.clearLayers(); tags.clearLayers();
    put('read', T.length ? [h('b', {}, fmt(T.length)), T.length === 1 ? ' turbine shown' : ' turbines shown'] : 'No turbine positions for this site');
    if (site.ghost) for (const i of [...site.main, ...site.other]) if (i !== site.sel) for (const t of turbines[i]) plot.addLayer(L.circleMarker([t.lat, t.lon], { ...on, radius: Math.max(2.5, R * .42), color: soft, weight: 1.4, fillColor: bg, fillOpacity: .75 }));
    if (!T.length && site.r.lat != null) { const c = paint(site.r.type, site.r.phase); plot.addLayer(L.circleMarker([site.r.lat, site.r.lon], { ...on, radius: 9, color: c.line, weight: 2, fillColor: c.fill, fillOpacity: .6 })); }
    for (const t of T) {
      if (t.rotor) plot.addLayer(L.circle([t.lat, t.lon], { ...on, radius: t.rotor / 2, color: css(TYPES[layout.type][1]), weight: 1, fillOpacity: .12 }));
      plot.addLayer(new Rotor([t.lat, t.lon], { ...on, radius: R, color: '#fff', weight: 1.5, fillColor: css('--wind'), fillOpacity: 1 }));
    }
    if (z < 12 || T.length > 130) return;
    const used = [];
    for (const t of T) if (t.no) {
      const p = map.latLngToContainerPoint([t.lat, t.lon]), w = t.no.length * 8 + R + 6; if (used.some(u => Math.abs(u.y - p.y) < 14 && p.x < u.x + u.w && p.x + w > u.x)) continue;
      used.push({ x: p.x, y: p.y, w }); L.marker([t.lat, t.lon], { interactive: false, keyboard: false, icon: L.divIcon({ className: 'pj-no', html: h('span', {}, t.no), iconSize: null, iconAnchor: [-R - 3, 6] }) }).addTo(tags);
    }
  }
  function turbineAt(pt) { let best = null, least = 18; for (const t of picked()) { const d = map.latLngToContainerPoint([t.lat, t.lon]).distanceTo(pt); if (d < least) { least = d; best = t; } } return best; }
  function pickTurbine(t, go) {
    if (go && !map.getBounds().pad(-.1).contains([t.lat, t.lon])) map.setView([t.lat, t.lon], map.getZoom(), { animate: false });
    const la = t.lat.toFixed(5), lo = t.lon.toFixed(5); popup.options.maxHeight = Math.min(340, el('stage').clientHeight - 90);
    popup.setContent(h('div', { class: 'pj-one' }, h('h3', {}, t.no ? `Turbine ${t.no}` : 'Turbine'), rows(['Tip height', t.tip && `${t.tip} m`], ['Hub height', t.hub && `${t.hub} m`], ['Rotor', t.rotor && `${t.rotor} m across`], ['Capacity', t.kw && power(t.kw / 1000)], ['Status', { 'U Construction': 'Under construction', 'Scoping Screening': 'Scoping or screening' }[t.status] || t.status], ['Easting, northing', `${t.e}, ${t.n}`], ['Lat, long', `${la}, ${lo}`]), h('p', {}, out(`https://www.openstreetmap.org/?mlat=${la}&mlon=${lo}#map=16/${la}/${lo}`, 'See the location on OpenStreetMap')))).setLatLng([t.lat, t.lon]).openOn(map);
    el('stage').classList.add('busy'); circle({ lat: t.lat, lon: t.lon, r: 9, type: 'onshore' });
    for (const tr of el('site').querySelectorAll('tr.on')) tr.className = '';
    const tr = el('site').querySelectorAll('tbody tr')[picked().indexOf(t)]; if (tr) { tr.className = 'on'; if (!go && !narrow()) tr.scrollIntoView({ block: 'nearest' }); }
    if (go) toStage();
  }
  const cell = v => /[",\n]/.test(v = v ?? '') ? `"${String(v).replace(/"/g, '""')}"` : v;
  async function copy(b, list, done) { const was = b.textContent; try { await navigator.clipboard.writeText(list.map(r => r.map(cell).join(',')).join('\n')); b.textContent = done; } catch { b.textContent = 'Copying was blocked'; } setTimeout(() => { b.textContent = was; }, 2500); }
  function sitePanel() {
    const { r, main, other, sel } = site, all = data.turb, layout = all[sel], T = picked(), n = site.from === 'turb' ? 0 : +r.turbines || 0, ecu = /ECU\d{8}/.exec(r.ref || ''), warn = (...t) => h('p', { class: 'warn' }, ...t);
    const choice = (i, named) => { const x = all[i]; return h('label', { class: 'src' }, h('input', { type: 'radio', name: 'pj-layout', checked: i === sel ? '' : null, onchange: () => { site.sel = i; map.closePopup(); fitSite(); drawSite(); sitePanel(); el('site').querySelector('input:checked')?.focus(); } }),
      h('span', {}, h('b', {}, `${count(x.turbines)}, ${x.src === 'e' ? `${+x.early ? 'early scoping layout' : +x.revised ? 'revised layout' : 'layout filed'} ${x.date}` : x.status.toLowerCase()}`), named ? `${x.name}, ${x.ref}` : x.src === 'e' ? 'Environmental report' : `${x.src === 'h' ? 'Highland' : 'North Ayrshire'} Council, ${x.ref}`)); };
    const cols = [['No.', t => t.no], ['Easting', t => t.e], ['Northing', t => t.n], ['Tip m', t => t.tip], ['Rotor m', t => t.rotor], ['MW', t => t.kw && t.kw / 1000]].filter(([, f], i) => i < 3 || T.some(f));
    put('site', button('Back to all projects', () => closeSite()), h('h2', {}, r.name), h('p', {}, [r.mw != null && power(r.mw), r.status || PHASES[r.phase][0], r.operator, +r.height > 0 && `Up to ${+r.height} m to blade tip`].filter(Boolean).join('. ') + '.'),
      !main.length && warn(n === 1 ? 'No separate turbine position is published. This is a single turbine, so the project’s own point is the best available location.' : other.length ? `${site.maybe ? 'No layout could be matched to this project with certainty' : 'No published turbine positions were found for this project'}${n ? ` (the database lists ${count(n)})` : ''}. ${site.maybe ? 'Layouts with a similar name, and others nearby, are listed below.' : 'Layouts from nearby schemes are listed below.'}` : `No published turbine positions were found for this site${n ? `, which has ${count(n)} in the database` : ''}. The map shows the project’s point and any known site boundary.`),
      main.length > 0 && h('h3', {}, main.length > 1 ? 'Turbine layouts for this site' : 'Turbine layout'), main.map(i => choice(i)),
      !!layout && main.includes(sel) && (+layout.early > 0 || (n > 0 && T.length !== n)) && warn(n && T.length !== n ? `The planning database lists ${count(n)}, but this layout has ${T.length}. ` : '', +layout.early ? 'This is an early scoping layout, not the submitted application.' : T.length > n ? 'It may be an earlier version of the scheme.' : 'The scheme may have been revised.'),
      layout && (layout.src === 'e' ? h('p', { class: 'soft' }, `Read automatically from “${layout.doc}”, around page ${layout.page}. `, out(`https://energyconsents.scot/ApplicationDetails.aspx?cr=${layout.ref}&T=0`, 'Check it in the case file'), '.') : h('p', { class: 'soft' }, out(COUNCIL_LAYOUTS[layout.src][1], COUNCIL_LAYOUTS[layout.src][0]), '. Positions come from planning submissions and can move slightly when built.')),
      site.off > 5 && warn(`The planning database puts this project ${Math.round(site.off)} km from these turbines, so its marker on the main map is in the wrong place.`),
      other.length > 0 && h('h3', {}, 'Other layouts nearby'), other.map(i => choice(i, true)),
      main.length + other.length > 1 && h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: site.ghost ? '' : null, onchange: e => { site.ghost = e.target.checked; drawSite(); } }), 'Show the other layouts as small rings'),
      T.length > 0 && [h('h3', {}, `Turbine positions (${T.length})`), button('Copy positions as CSV', e => copy(e.target, [['site', 'reference', 'turbine', 'easting', 'northing', 'latitude', 'longitude', 'tip_m', 'hub_m', 'rotor_m', 'kw'], ...T.map(t => [r.name, layout.ref, t.no, t.e, t.n, t.lat.toFixed(6), t.lon.toFixed(6), t.tip, t.hub, t.rotor, t.kw])], `Copied ${count(T.length)}`), 'go'),
        h('table', {}, h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, c[0])))), h('tbody', {}, T.map(t => h('tr', { onclick: () => pickTurbine(t, true) }, cols.map(([, f], i) => h('td', {}, i ? f(t) || '' : h('button', { type: 'button', class: 'link' }, t.no || 'View'))))))),
        h('p', { class: 'soft' }, `${T.some(t => !t.no) ? 'Some turbines have no number in the source. ' : ''}Eastings and northings are on the British National Grid.`)],
      ecu && layout?.src !== 'e' && h('p', {}, out(`https://energyconsents.scot/ApplicationDetails.aspx?cr=${ecu[0]}`, 'Case file on the Energy Consents portal')), h('p', { class: 'soft' }, 'Shaded outlines are NatureScot site boundaries. Contours are every 50 m.'));
  }

  // ---- filters and list ---------------------------------------------------------------------------
  const hasMW = () => st.src === 'own' ? items.some(r => r.mw != null) : !!FILES[st.src].mw;
  const pass = (r, skip) => (skip === 'type' || st.types.includes(r.type)) && (skip === 'phase' || st.phases.includes(r.phase)) && (!st.council || r.council === st.council) && (!st.decider || st.src !== 'repd' || r.who === st.decider) && (!st.pos || st.src !== 'repd' || r.has) && (!st.min || !hasMW() || (r.mw ?? -1) >= st.min) && (!st.q || st.q.toLowerCase().split(/\s+/).every(w => r.find.includes(w)));
  const amount = a => h('span', { class: 'n' }, h('span', {}, fmt(a.length)), hasMW() && h('b', {}, !a.length ? '' : a.some(r => r.mw != null) ? power(sum(a)) : 'not given'));
  const columns = () => h('p', { class: 'n cols', 'aria-hidden': 'true' }, h('span', {}, st.src === 'turb' ? 'Layouts' : 'Projects'), hasMW() && h('b', {}, 'Capacity'));
  const flip = (key, v) => { st[key] = st[key].includes(v) ? st[key].filter(x => x !== v) : [...st[key], v]; draw(); el(`${key}-${v}`)?.focus(); };
  const tick = (key, v) => h('input', { type: 'checkbox', id: `pj-${key}-${v}`, checked: st[key].includes(v) ? '' : null, onchange: () => flip(key, v) });
  function drawFilters() {
    const size = hasMW() ? sum : a => a.length, byType = items.filter(r => pass(r, 'type')), types = Object.keys(TYPES).filter(t => items.some(r => r.type === t)).map(t => [t, byType.filter(r => r.type === t)]), top = Math.max(1, ...types.map(x => size(x[1])));
    put('types', columns(), types.map(([t, a]) => h('label', { class: `row${st.types.includes(t) ? '' : ' off'}` }, tick('types', t), icon(t, 'operational', 'type'), TYPES[t][0], amount(a),
      h('span', { class: 'bar' }, Object.keys(PHASES).map(p => { const v = size(a.filter(r => r.phase === p)), c = paint(t, p, 'type'); return v > 0 && h('i', { title: `${PHASES[p][0]}: ${hasMW() ? power(v) : fmt(v)}`, style: `width:${v / top * 100}%;background:color-mix(in srgb,${c.fill} ${Math.max(18, c.alpha * 100)}%,var(--bg))` }); })))));
    const byPhase = items.filter(r => pass(r, 'phase'));
    put('phases', columns(), Object.keys(PHASES).filter(p => items.some(r => r.phase === p)).map(p => h('label', { class: `row${st.phases.includes(p) ? '' : ' off'}` }, tick('phases', p), icon('onshore', p), PHASES[p][0], amount(byPhase.filter(r => r.phase === p)))));
    const last = c => /^(Offshore|Not loc)/.test(c), councils = [...new Set(items.map(r => r.council))].sort((a, b) => last(a) - last(b) || a.localeCompare(b));
    put('council', h('option', { value: '' }, 'All of Scotland'), councils.map(c => h('option', { value: c }, c))); el('council').value = st.council;
  }
  const waited = r => r.phase === 'planning' && r.submitted ? r.submitted : '9';
  const SORT = { mw: (a, b) => (st.src === 'turb' ? b.turbines - a.turbines : (b.mw ?? -1) - (a.mw ?? -1)) || a.name.localeCompare(b.name), wait: (a, b) => waited(a).localeCompare(waited(b)), new: (a, b) => (b.submitted || '').localeCompare(a.submitted || ''), az: (a, b) => a.name.localeCompare(b.name) };
  const listed = () => shown.filter(r => !st.only || r.lat == null).sort(SORT[st.sort]);
  function drawList() {
    const a = listed(); put('note', !a.length ? 'No projects match. Try resetting the filters.' : (a.length === 1 ? '1 project matches the filters.' : `${fmt(a.length)} projects match the filters.`) + (st.sort === 'wait' ? ' Some old applications may have been decided or dropped since, without the database being updated.' : '')); el('more').hidden = a.length <= limit;
    put('items', a.slice(0, limit).map(r => {
      const li = h('li', {}, h('button', { type: 'button', onclick: () => { if (r.lat != null) return visit(r); map.closePopup(); const open = li.querySelector('.pj-one'); open ? open.remove() : li.append(detail(r)); } }, icon(r.type, r.phase),
        h('span', {}, h('b', {}, r.name), [r.tech, PHASES[r.phase][0], st.sort === 'wait' && r.phase === 'planning' && r.submitted ? `waiting ${apart(r.submitted, data.asOf)}` : r.lat == null ? 'no coordinates published' : r.council, r.has && 'turbine positions'].filter(Boolean).join(', ')), h('em', {}, st.src === 'turb' ? count(r.turbines) : r.mw != null ? power(r.mw) : r.hectares ? `${fmt(+r.hectares)} ha` : '')));
      return li;
    }));
  }
  function draw() {
    shown = items.filter(r => pass(r)).sort((a, b) => (b.mw ?? 0) - (a.mw ?? 0)); const lost = shown.filter(r => r.lat == null), planned = st.src === 'repd';
    put('read', h('b', {}, fmt(shown.length)), st.src === 'turb' ? ' layouts' : shown.length === 1 ? ' project' : ' projects', hasMW() ? [', ', h('b', {}, power(sum(shown))), ' of capacity'] : ' shown');
    el('lost').hidden = !lost.length; put('lost', `${plural(lost.length, 'project')} here${hasMW() ? ` (${power(sum(lost))})` : ''} ${lost.length === 1 ? 'has' : 'have'} no published coordinates. `, h('u', {}, 'List them'));
    drawFilters(); for (const b of el('colour').children) b.setAttribute('aria-pressed', String(b.dataset.v === st.colour));
    el('minbox').hidden = !hasMW(); el('deciderbox').hidden = el('posbox').hidden = !planned; el('footbox').hidden = st.src === 'nature';
    for (const k of ['min', 'decider', 'q', 'sort']) el(k).value = st[k]; for (const k of ['foot', 'pos', 'only', 'lines']) el(k).checked = st[k];
    for (const t of ['filters', 'list']) { el(t).hidden = st.tab !== t; el('tab-' + t).setAttribute('aria-selected', String(st.tab === t)); }
    limit = PAGE; drawMarks(); drawSites(); drawList(); if (site) drawSite();
  }
  function drawFiles() {
    put('files', [...Object.entries(FILES), ...(data.own ? [['own', { name: data.own.title, by: 'Your file, in this browser only' }]] : [])].map(([k, f]) => h('label', { class: 'src' }, h('input', { type: 'radio', name: 'pj-src', checked: st.src === k ? '' : null, onchange: () => use(k) }), h('span', {}, h('b', {}, f.name), f.by + (data[k] ? `. ${fmt(data[k].length)} records` : '')))));
  }
  async function use(k) {
    try { map.closePopup(); data[k] ??= await get(FILES[k].file, 'csv'); if (k === 'nature' || st.foot) foot ??= await get('naturescot_footprints.json'); } catch (e) { failed(e); return false; }
    if (k === 'repd') data.asOf ??= data.repd.reduce((a, r) => r.updated > a ? r.updated : a, '');
    if (site) closeSite(true); st.src = k; items = data[k]; if (!items.some(r => r.council === st.council)) st.council = '';
    wait(''); drawFiles(); draw(); return true;
  }
  function zoomTo() { map.closePopup(); const f = st.council && base.find(x => x.properties.n === st.council); map.fitBounds(f ? L.geoJSON(f).getBounds() : HOME, { animate: false, padding: f ? [24, 24] : [0, 0] }); }
  function controls() {
    const on = (id, type, act) => el(id).addEventListener(type, act);
    on('council', 'change', e => { st.council = e.target.value; draw(); zoomTo(); }); on('min', 'change', e => { st.min = +e.target.value; draw(); }); on('decider', 'change', e => { st.decider = e.target.value; draw(); });
    on('q', 'input', e => { st.q = e.target.value; draw(); }); on('sort', 'change', e => { st.sort = e.target.value; limit = PAGE; drawList(); }); on('only', 'change', e => { st.only = e.target.checked; limit = PAGE; drawList(); }); on('pos', 'change', e => { st.pos = e.target.checked; draw(); });
    on('lines', 'change', e => { st.lines = e.target.checked; drawLines(); drawNames(); }); on('foot', 'change', async e => { st.foot = e.target.checked; try { foot ??= await get('naturescot_footprints.json'); wait(''); } catch (x) { return failed(x); } drawSites(); });
    on('more', 'click', () => { limit += PAGE; drawList(); }); on('all', 'click', () => { st.types = Object.keys(TYPES); draw(); }); on('lost', 'click', () => { st.tab = 'list'; st.only = true; draw(); if (narrow()) el('panel').scrollIntoView({ block: 'start' }); });
    on('reset', 'click', () => { const { src, tab, colour, foot: outline, lines: wires } = st; st = { ...START(), src, tab, colour, foot: outline, lines: wires }; draw(); zoomTo(); });
    for (const b of el('colour').children) b.addEventListener('click', () => { st.colour = b.dataset.v; draw(); }); for (const t of ['filters', 'list']) on('tab-' + t, 'click', () => { st.tab = t; draw(); });
    on('copy', 'click', e => { const a = listed(), keys = ['name', 'tech', 'mw', 'phase', 'status', 'operator', 'council', 'authority', 'ref', 'submitted', 'granted', 'construction', 'operational', 'lat', 'lon'].filter(k => items.some(r => r[k] != null && r[k] !== '')); copy(e.target, [keys, ...a.map(r => keys.map(k => r[k]))], `Copied ${plural(a.length, 'row')}`); }); on('file', 'change', ownFile);
  }

  // ---- used by the rest of the page ------------------------------------------------------------------
  // o: { facts, grid, farm(name) for a station's last 12 months, onStation(name, ask) to open the grid map }
  function init(o) { opts = o; FILES.repd.by += `, ${o.facts.editions.projects.edition}`; }
  function start() {
    return started ??= (async () => {
      if (!map) { build(); controls(); drawFiles(); }
      if (!base.length) { base = await get('base.json'); drawLand(); drawLines(); drawNames(); }
      if (!await use(st.src)) throw new Error('The projects did not load');
    })().catch(e => { started = null; failed(e); throw e; });
  }
  const tab = () => { start().catch(() => {}); if (map) map.invalidateSize({ animate: false }); };
  const bring = () => $('pj').scrollIntoView({ block: 'start' });
  async function open(id) {
    bring();
    try { await start(); if (st.src !== 'repd') await use('repd'); } catch { return; }
    const r = data.repd.find(x => x.id === id); if (!r) return; if (site) closeSite(true);
    if (!pass(r)) st = { ...START(), lines: st.lines, colour: st.colour, foot: st.foot }; if (!pass(r)) st.phases = Object.keys(PHASES); draw();
    if (r.lat != null) return visit(r);
    st = { ...st, tab: 'list', only: true, q: r.name }; draw(); zoomTo(); el('items').querySelector('button')?.click(); if (narrow()) el('panel').scrollIntoView({ block: 'start' });
  }
  async function find(want) { bring(); try { await start(); } catch { return; } if (st.src !== 'repd') await use('repd'); if (site) closeSite(true); st = { ...START(), lines: st.lines, ...want }; draw(); zoomTo(); }
  return { init, tab, open, find };
})();
