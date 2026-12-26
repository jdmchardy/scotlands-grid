{
  const state = { from: null, to: null, days: 365, hours: 8, mode: 'cost', area: 'north', stage: 'permitted', year: null, period: null, live: null, facts: null, sort: 'gbp', all: false, req: 0 };
  const HOURS = [1, 2, 4, 8, 16, 32, 64, 128];
  const iso = d => new Intl.DateTimeFormat('en-CA', LON).format(d);
  const shift = (s0, n) => { const d = new Date(s0 + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const wind = k => k.startsWith('wind');
  const stat = (v, unit, name) => h('div', {}, h('dt', {}, name), h('dd', {}, v, unit && h('small', {}, ' ' + unit)));

  // ---- now ----------------------------------------------------------------------------
  const details = name => state.year?.farms.find(f => f.name === name);
  const side = (title, ...kids) => fill('side', h('h2', {}, title), kids);
  const facts = id => state.facts.boundaries.find(b => b.id === id);
  const ranked = p => Object.entries(p.jams.limits).map(([id, x]) => ({ id, ...facts(id), ...(p.bottlenecks.find(b => b.id === id) || {}), ...x })).sort((a, b) => b.cost - a.cost);
  const nextFix = id => state.facts.upgrades.projects.filter(x => x.fixes.includes(id)).sort((a, b) => a.due - b.due)[0];
  const times = m => Math.abs(m - 2) < .1 ? 'twice' : `${fmt(m, 1)} times`;
  const made = p => { const T = p.totals, gen = ['wind_onshore', 'wind_offshore', 'nuclear', 'hydro', 'gas', 'biomass'].reduce((a, k) => a + (T[k] || 0), 0); return T.gen_h && T.dem_h ? (gen / T.gen_h) / (T.demand / T.dem_h) : null; };

  function drawMapCost() {
    const p = state.year;
    if (state.mode !== 'cost' || !p) return;
    const rows = ranked(p), T = p.totals, all = (T.down_gbp || 0) + (T.repl_gbp || 0), top = Math.max(1, ...rows.map(r => r.cost));
    fill('headline', all > 0 ? `Where the lines fill up, and what each place cost` : 'No cost recorded for these dates yet');
    fill('asof', `Power going from Scotland to England passes up to four limits. The power lines that cross a limit are shown in orange. Point at one, or tap it, to see which bottleneck it is.`);
    const words = r => h('div', {}, h('h3', {}, r.name), h('p', { class: 'soft' }, r.what), h('dl', {}, [['Estimated cost', money(r.cost)], r.over_share != null && ['Over its limit', `${pct(r.over_share)} of the time`], ['Built to carry', `${gw(r.gw * 1000)} GW`], r.limit && ['Could carry, on average', `${gw(r.limit)} GW`], ['Weakest line', `${r.weak}, ${r.weak_kv}kV`], nextFix(r.id) && ['Next upgrade', `${nextFix(r.id).due}, ${nextFix(r.id).name}`]].filter(Boolean).map(([a, b]) => [h('dt', {}, a), h('dd', {}, b)])));
    GridMap.costs(rows, words); GridMap.lost(p.farms);
    const item = (name, v, sub, id) => h('li', {}, h(id ? 'button' : 'div', { type: id && 'button', 'data-jam': id, onclick: id && (() => GridMap.openJam(id)), onmouseenter: id && (() => GridMap.light(id)), onmouseleave: id && (() => GridMap.light(null)), onfocus: id && (() => GridMap.light(id)), onblur: id && (() => GridMap.light(null)) }, h('span', {}, name), h('b', {}, money(v)), h('i', {}, h('b', { style: `width:${Math.max(0, v / top * 100)}%${id ? '' : ';background:var(--grey)'}` })), sub && h('small', {}, sub)));
    side('Estimated cost at each limit', h('ol', { class: 'offlist jam' }, rows.map(r => item(r.short, r.cost, r.over_share != null ? `Over its limit ${pct(r.over_share)} of the time` : null, r.id)), item('No main limit was full', p.jams.other, 'Local lines, and balancing the whole system')),
      h('p', { class: 'soft' }, 'When several limits are full at once, the cost is shared between them.'));
  }
  function setMode(m) {
    state.mode = m;
    for (const b of document.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', String(b.dataset.mode === m));
    GridMap.view(m); m === 'cost' ? drawMapCost() : drawNow();
  }
  function drawNow() {
    const v = state.live;
    if (state.mode !== 'now') return;
    if (!v) {
      fill('headline', 'What Scotland’s grid is doing now'); fill('asof'); side('Switched off now', h('ol', { id: 'offlist', class: 'offlist' }));
      if (state.year) GridMap.stations(state.year.farms.map(f => ({ ...f, down: 0 })), details);
      GridMap.boundaries(null); fill('offlist', h('li', { class: 'none' }, 'Waiting for the first reading. This takes a few seconds after starting.'));
      return;
    }
    const off = v.sites.filter(x => wind(x.kind) && x.down > 1), parts = [`Scotland is making ${gw(v.generation)} GW`];
    if (v.demand != null) { parts.push(`using ${gw(v.demand)} GW`); parts.push(v.south >= 0 ? `sending ${gw(v.south)} GW to England` : `taking ${gw(-v.south)} GW from England`); }
    const line = parts.length > 1 ? parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1] : parts[0];
    fill('headline', `${line}.`);
    const stale = v.age > 1800 || window.SNAPSHOT;
    fill('asof', `${stale ? 'As it stood at' : 'At'} ${clock(v.at)} on ${longDate(v.at)}. ${off.length ? `${plural(off.length, 'wind farm')} ${off.length === 1 ? 'is' : 'are'} switched off or turned down.` : 'No wind farms are switched off.'}`);
    const w = (v.mix.wind_onshore || 0) + (v.mix.wind_offshore || 0);
    const stats = h('dl', { class: 'nowstats' }, stat(gw(v.down), 'GW', 'of wind switched off'), stat(gw(w), 'GW', 'of wind still running'),
      v.system_price && stat(`£${fmt(v.system_price.gbp)}`, null, `per MWh to balance the grid at ${clock(v.system_price.ts)}`),
      v.demand ? stat(pct(v.generation / v.demand), null, 'of Scottish demand met') : null);
    fill('side', stats, h('h2', {}, stale ? 'Switched off at that time' : 'Switched off now'), h('ol', { id: 'offlist', class: 'offlist' }));
    fill('offlist', off.length ? off.slice(0, 14).map(x => h('li', {}, h('button', { type: 'button', onclick: () => GridMap.open(x.name) }, h('span', {}, x.name), h('span', {}, `${fmt(x.down)} MW`), h('i', {}, h('b', { style: `width:${Math.min(100, x.down / Math.max(x.plan, x.down) * 100)}%` })))))
      : h('li', { class: 'none' }, 'No Scottish wind farm is switched off.'));
    if (off.length > 14) $('offlist').append(h('li', { class: 'none' }, `And ${off.length - 14} more on the map.`));
    GridMap.stations(v.sites, details); GridMap.boundaries(v.boundaries);
  }
  async function loadLive() {
    try { state.live = await api('/api/live'); } catch (e) { if (!state.live) { fill('headline', 'Where the lines fill up'); fill('asof', e.message); } }
    drawNow();
  }

  // ---- the chosen period -----------------------------------------------------------------
  const F = {
    money: { tick: tidy, full: v => v == null ? '–' : money(v) },
    gw: { tick: v => fmt(v, Math.abs(v) < 10 && v % 1 ? 1 : 0), full: v => v == null ? '–' : `${fmt(v, 2)} GW` },
  };
  const spanText = p => `${dayLabel(p.from, { day: 'numeric', month: 'short', year: p.from.slice(0, 4) === p.to.slice(0, 4) ? undefined : 'numeric' })} to ${dayLabel(p.to, { day: 'numeric', month: 'short', year: 'numeric' })}`;

  function drawCost(p) {
    const t = p.totals, paid = t.paid || 0, back = t.back || 0, repl = t.repl_gbp || 0, all = paid + back + repl;
    fill('costhead', `What the bottlenecks cost, ${spanText(p)}`);
    if (!p.coverage.balancing) {
      fill('costhero', '–'); fill('costsub', 'No payment data for these dates yet. It fills in from the most recent day backwards.');
      for (const x of ['costsplit', 'costchart', 'receipt']) fill(x); return;
    }
    fill('costhero', money(all));
    fill('costsub', `${p.pence != null ? `About ${fmt(p.pence, 1)}p on every unit of electricity used in Great Britain. ` : ''}${energy(t.down)} of Scottish wind was switched off${p.wind_lost_share ? `, ${pct(p.wind_lost_share)} of what it could have made` : ''}.`);
    const share = v => paid + repl ? v / (paid + repl) * 100 : 0;
    const SER = [{ key: 'paid', name: 'Paid to switch wind off', color: 'var(--off)' }, { key: 'repl_gbp', name: 'Replacement power (estimate)', color: 'var(--gas)' }], BACK = { key: 'back', name: 'Paid back by wind farms', color: 'var(--grey)' }, hasBack = back < -.005 * all;
    fill('costsplit', h('div', { class: 'split', role: 'img', 'aria-label': `Paid to switch off ${money(paid)}, replacement power ${money(repl)}` },
      h('span', { style: `width:${share(paid)}%;background:var(--off);color:var(--ink)` }, share(paid) > 14 ? money(paid) : ''), h('span', { style: `width:${share(repl)}%;background:var(--gas);color:var(--ink)` }, share(repl) > 14 ? money(repl) : '')),
      legend(SER.map((k, i) => ({ ...k, name: `${k.name}, ${money([paid, repl][i])}` }))),
      hasBack && h('p', { class: 'small' }, `Less ${money(-back)} from wind farms that paid to be switched off. Farms on fixed-price contracts normally return the difference when the market is above their price, but only on what they generate. When switched off they keep the sale, so part of it is taken back here instead.`));
    fill('costcap', `Cost by ${{ hh: 'half hour', day: 'day', month: 'month' }[p.step]}`);
    timeChart('costchart', { rows: p.series, step: p.step, f: F.money, height: 330, series: hasBack ? [...SER, BACK] : SER, kind: 'bar', diverge: hasBack });
    const w = p.worked;
    if (!w) return fill('receipt');
    const row = (a, b) => h('tr', {}, h('td', {}, a), h('td', {}, b));
    fill('receipt', h('div', {}, h('h3', {}, 'The costliest half hour'), h('p', { class: 'sub' }, `${clock(w.ts)} on ${longDate(w.ts)}. This is the half hour with the highest estimated cost in the period.`),
      p.check && h('p', { class: 'small' }, `Check on the total: for the ${plural(p.check.days, 'day')} up to ${dayLabel(p.check.to)} that NESO has published, it puts the cost of all full lines in Great Britain at ${money(p.check.neso)}. The method here gives ${money(p.check.ours)} for Scottish wind alone.`)),
      h('table', {}, h('tbody', {}, row(w.down_gbp < 0 ? `Switch off ${fmt(w.down)} MWh of Scottish wind. On balance the farms paid ${price(-w.down_gbp / w.down)} each` : `Switch off ${fmt(w.down)} MWh of Scottish wind, at ${price(w.down_gbp / w.down)} each`, price(w.down_gbp)), row(`Start up ${fmt(w.repl)} MWh beyond the full line, at £${fmt(w.repl_price)} each`, `£${fmt(w.repl_gbp)}`), row('Estimated cost of 30 minutes', `£${fmt(w.down_gbp + w.repl_gbp)}`))));
  }

  const link = x => h('a', { href: x.url, target: '_blank', rel: 'noopener' }, x.source);
  const bar = (name, value, share, color, sub) => h('div', { class: 'hbar' }, h('span', {}, name), h('b', {}, value), h('i', { style: `width:${Math.max(share * 100, .6)}%;background:${color}` }), sub && h('small', {}, sub));

  // ---- for households, always the last 12 months ------------------------------------------
  const region = () => { const R = state.facts.unit_price.regions; return R.find(r => r.id === (state.area === 'gb' ? 'north' : state.area)); };
  const area = () => region().id === 'north' ? 'the north of Scotland' : 'the south of Scotland';
  const cite = (...xs) => h('small', { class: 'cite' }, xs.length > 1 || xs[0].source2 ? 'Sources: ' : 'Source: ', xs.flatMap(x => [x, x.source2 && { source: x.source2, url: x.url2 }, x.source3 && { source: x.source3, url: x.url3 }]).filter(Boolean).map((x, i) => [i ? ', ' : '', link(x)]), '.');
  const fact = (title, ...kids) => h('div', { class: 'fact' }, h('h3', {}, title), kids);
  // A unit if the wholesale part moved in step with a Scottish price.
  const unitAt = (r, o, k) => r.rate - r.parts.energy * (1 - o[k].price / o.gb);

  const list = (id, ...items) => fill(id, items.filter(x => x && x[0]).map(([big, text, ref]) => h('li', {}, h('b', {}, big), h('p', {}, text), ref && h('small', { class: 'cite' }, ref))));
  const point = x => h('li', {}, x.text, x.source && [' ', h('span', { class: 'cite' }, '(', link(x), ')')]);
  const table = (id, cols, rows) => { const t = fill(id, h('thead', {}, h('tr', {}, cols.map(c => h('th', {}, c)))), h('tbody', {}, rows.map(r => h('tr', {}, r.map((c, i) => h('td', { 'data-l': cols[i] }, c)))))); for (const c of t.querySelectorAll('td')) if (c.textContent === '–') c.className = 'nil'; };

  // The grid today
  function drawGrid() {
    const p = state.year, T = p.totals, U = state.facts.unit_price, all = (T.down_gbp || 0) + (T.repl_gbp || 0), y30 = p.jams.by_year.find(x => x.year === 2030);
    fill('gridhead', 'Scotland’s grid over the last 12 months');
    list('gridfacts',
      made(p) && [made(p) > 1.95 && made(p) < 2.05 ? 'Twice' : `${fmt(made(p), 1)} times`, `Scotland’s large power stations made about ${times(made(p))} the electricity Scotland used. ${energy(T.south)} went to England and Wales.`],
      p.wind_lost_share && [energy(T.down), `of wind power was switched off, ${pct(p.wind_lost_share)} of what Scottish wind farms could have made. The usual reason is that the lines south were full.`],
      all > 0 && [money(all), `is the estimated cost of managing this: ${money(T.down_gbp)} paid to wind farms, and about ${money(T.repl_gbp)} to run other power stations in their place.`],
      p.pence != null && [`£${fmt(p.pence * U.kwh / 100)} a year`, `is how much this adds to a typical home’s electricity bill, about ${pence(p.pence)} on each unit. The cost is shared by every home and business in Great Britain.`],
      [String(y30.year), `is when most of the big upgrades are due. With last year’s wind farms and weather, they would have cut the cost to about ${money(y30.left)}.`]);
    fill('gridsource', `${spanText(p)}. Sources: `, h('a', { href: 'https://bmrs.elexon.co.uk/', target: '_blank', rel: 'noopener' }, 'Elexon'), ', ', h('a', { href: 'https://www.neso.energy/data-portal', target: '_blank', rel: 'noopener' }, 'NESO'), ', ', link(U), '. Replacement power is an estimate. ', h('a', { href: '#sources' }, 'How it is worked out'), '.');
    fill('bounds', state.facts.boundaries.map(b => ranked(p).find(k => k.id === b.id)).filter(Boolean).map(k => { const fix = nextFix(k.id), built = k.gw * 1000; return h('div', { class: 'bound' }, h('h3', {}, k.name), h('p', { class: 'big' }, money(k.cost)), h('p', { class: 'soft' }, k.what),
      k.limit != null && [h('div', { class: 'gauge', role: 'img', 'aria-label': `Built to carry ${k.gw} gigawatts, could carry ${gw(k.limit)} on average` }, h('i', { style: `width:${Math.min(1, k.limit / built) * 100}%` }), h('em', { style: 'left:0;transform:none' }, `Could carry ${gw(k.limit)} of the ${fmt(k.gw, 1)} GW it was built for`)),
        h('p', { class: 'soft' }, `More wanted to cross than would fit ${pct(k.over_share)} of the time.`)],
      h('p', { class: 'soft' }, `Weakest line: ${k.weak}, ${k.weak_kv}kV.${fix ? ` Next upgrade: ${fix.name}, due ${fix.due}.` : ''}`),
      k.neso_gbp != null && h('p', { class: 'soft' }, `NESO books ${money(k.neso_gbp)} against this limit alone.`)); }));
    fill('boundsource', 'Costs are estimates for the last 12 months. NESO’s own figures are lower because it books only part of its total to each limit. Sources: ', link(state.facts.boundaries[0]), ', ', h('a', { href: 'https://www.neso.energy/data-portal/day-ahead-constraint-flows-and-limits', target: '_blank', rel: 'noopener' }, 'NESO flows and limits'), '.');
  }

  // What’s coming
  const STAGE = { construction: 'Being built', consented: 'Has permission', planning: 'Applied for' }, BLUE = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)'];
  // A link to the projects map that also picks what it shows.
  const onMap = (text, act) => h('a', { href: '#projects', onclick: e => { e.preventDefault(); go('projects'); act(); } }, text);
  function drawPipeline() {
    const P = state.facts.pipeline, S = P.stages, G = v => fmt(v || 0, 1), all = k => (S.onshore[k] || 0) + (S.offshore[k] || 0), now = all('operational');
    timeChart('windchart', { rows: P.years.map((y, i) => ({ t: String(y), now, ...Object.fromEntries(Object.entries(P.by_year).map(([k, v]) => [k, v[i]])) })), step: 'plain', kind: 'bar', f: F.gw, height: 320, series: [{ key: 'now', name: 'Running now', color: BLUE[0] }, ...Object.keys(STAGE).map((k, i) => ({ key: k, name: STAGE[k], color: BLUE[i + 1] }))] });
    const KINDS = { onshore: 'Onshore wind', offshore: 'Offshore wind', battery: 'Batteries', pumped: 'Pumped storage', solar: 'Solar' };
    table('stages', ['', 'Running', ...Object.values(STAGE)], Object.entries(KINDS).map(([k, n]) => [n, G(S[k].operational), ...Object.keys(STAGE).map(x => S[k][x] ? G(S[k][x]) : '–')]));
    fill('stagenote', `Not everything here will be built. Of the onshore wind applied for between 2005 and 2017, ${pct(P.applied.running)} is running today and ${pct(P.applied.building)} is being built. Of what got permission, ${pct(P.granted.running)} is running. NESO’s January 2026 review of the queue to connect lists about ${fmt(P.queue.gw_2030 + P.queue.gw_2035)} GW of Scottish onshore wind as needed by 2035. Sources: `, link(P), ', ', link(P.queue), '. ', h('a', { href: '#planning' }, 'How long permission and building take'), '.');
    const span = w => { const y = w.joins.map(j => j[0]); return Math.min(...y) === Math.max(...y) ? String(y[0]) : `${Math.min(...y)} to ${Math.max(...y)}`; };
    table('biggest', ['Wind farm', 'Size', 'Due to connect'], P.wind.map(w => [[onMap(w.name, () => Projects.open(w.id)), h('small', {}, `${w.kind === 'offshore' ? 'Offshore' : 'Onshore'}. ${STAGE[w.stage]}`)], `${fmt(w.mw)} MW`, span(w)]));
    fill('bignote', `The ${P.wind.length} largest of ${P.wind.length + P.more} wind farms of 10 MW or more. `, onMap('See them all on the map', () => Projects.find({ types: ['onshore', 'offshore'], phases: ['planning', 'consented', 'construction'], min: 10 })), `. Years are the dates in NESO’s connection register, moved later where a project could not be built that fast. For the ${pct(1 - P.paired)} of onshore capacity not found in the register, the year comes from how long past projects took. ${P.after} GW is dated after 2035 and is not in the chart. Two demonstration projects at sea, 30 MW together, are on the map but not counted here. Sources: `, link(P), ', ', link({ source: P.source2, url: P.url2 }), '.');
  }

  function drawThrough() {
    const O = state.year?.outlook, P = state.facts.pipeline, S = P.stages;
    for (const b of document.querySelectorAll('[data-stage]')) b.setAttribute('aria-pressed', String(b.dataset.stage === state.stage));
    if (!O) return;
    const got = x => O.ran + O.held + x.new - x.held, at = (k, y) => O.years[k].find(x => x.year === y), rows = O.years[state.stage], y30 = at(state.stage, 2030), y35 = at(state.stage, 2035), sum = k => S.onshore[k] + S.offshore[k], used = state.year.totals.demand / 1e6, worst = rows.reduce((a, b) => b.held > a.held ? b : a);
    list('comingfacts',
      [`${fmt(sum('construction'), 1)} GW`, `of wind power is being built. About ${fmt(sum('operational'), 1)} GW is running.`],
      [`${fmt(sum('consented'), 1)} GW`, `more has permission, and ${fmt(sum('planning'), 1)} GW has applied. Some of it will not go ahead.`],
      [`+${fmt(got(at('building', 2030)) - O.ran)} to ${fmt(got(at('all', 2030)) - O.ran)} TWh`, `a year is how much more Scottish wind power could get through by 2030, if the new lines open on time. Scotland uses about ${fmt(used)} TWh a year.`],
      [String(2030), `is when most new lines are due. ${state.facts.upgrades.home.late} of ${state.facts.upgrades.home.of} key projects across Britain are forecast to finish after the year NESO says the grid needs them.`]);
    fill('throughtext', `In the last 12 months, ${fmt(O.ran)} TWh of Scottish wind power was used and ${fmt(O.held, 1)} TWh was switched off. With these wind farms and the planned lines, about ${fmt(got(y30))} TWh could get through in 2030 and ${fmt(got(y35))} TWh in 2035. ${worst.held > O.held && worst.year !== 2035 ? `The most would be held back in ${worst.year}, about ${fmt(worst.held)} TWh${worst.year < 2030 ? ', before the big new lines open' : ''}. By 2035 it would be ${fmt(y35.held)} TWh.` : `The amount held back would fall to ${y35.held < .5 ? 'almost nothing' : `${fmt(y35.held)} TWh`} by 2035.`}`);
    timeChart('throughchart', { rows: [{ t: 'Now', got: O.ran, held: O.held }, ...rows.map(x => ({ t: String(x.year), got: got(x), held: x.held }))], step: 'plain', kind: 'bar', height: 330, f: { tick: v => fmt(v), full: v => v == null ? '–' : `${fmt(v, 1)} TWh` }, series: [{ key: 'got', name: 'Gets through', color: 'var(--wind)' }, { key: 'held', name: 'Held back by full lines', color: 'var(--off)' }] });
    fill('throughnote', `An estimate, not a forecast. It replays the last 12 months with each year’s wind farms and lines added. Demand, weather and storage stay as they were, and Torness nuclear station closes in 2030. It shows what the lines could carry, not whether anyone would need the power at that moment. On last year’s grid it gives ${fmt(O.check, 1)} TWh held back, against ${fmt(O.held, 1)} TWh in reality. Sources: `, link(P), ', ', link({ source: P.source2, url: P.url2 }), ', ', link(state.facts.upgrades.grid), '. ', h('a', { href: '#sources' }, 'More on the method'), '.');
    fill('throughmethod', h('b', {}, 'Power from future wind farms.'), ` Each half hour of the last 12 months is replayed with planned wind farms added. They are assumed to make as much per MW as existing farms of the same type on the same side of Scotland, before any switching off. That is added to what wanted to cross each limit it sits behind, and the limits rise by what NESO plans. Farms not yet applied for are left out, and a few that replace older turbines are counted on top of them. On the windiest days in 2035 this has ${fmt(at('permitted', 2035).border)} GW wanting to cross the border with projects that have permission, and ${fmt(at('all', 2035).border)} GW with everything applied for. NESO’s own figure is ${fmt(state.facts.upgrades.grid.windy.SCOTEX.at(-1) / 1000)} GW.`);
  }

  // Permission and building. Bars show the typical years at each stage.
  function drawPlanning() {
    const N = state.facts.planning, T = N.times, D = N.decided, C = N.cost, A = N.applications, H = state.facts.upgrades.home, big = T.kinds[0], Y = v => fmt(v, 1), months = d => d == null ? '–' : d < 30 ? 'Under 1' : fmt(d / 30.44), share = ([a, b]) => a / b;
    const STEP = { scoping: ['Before applying, from scoping', 'var(--s1)'], decision: ['Waiting for a decision', 'var(--s3)'], start: ['Permission to start of building', 'var(--grey)'], build: ['Building', 'var(--new)'] };
    fill('planninghead', big.years.build < T.scoped.years ? 'Large onshore wind farms spend longer getting permission than being built' : 'Getting permission, and building');
    list('planningfacts',
      [`${Y(T.scoped.years)} years`, `is the typical time from a developer’s first formal request, called scoping, to getting permission for a large onshore wind farm.`],
      [`${Y(big.years.build)} years`, 'is the typical time to build one, once work starts.'],
      [String(N.waiting.n), `large onshore wind farm applications have waited more than ${N.waiting.years === 3 ? 'three' : N.waiting.years} years for a decision.`],
      ['£8bn a year', 'is what full power lines could cost Britain by the late 2020s if delays to permission and building carry on, the UK Government said in 2024. That is £80 a household.']);
    fill('planningsource', 'Sources: ', link(state.facts.pipeline), ', ', link(N.register), `, checked ${N.waiting.checked}, `, link(N.consultation), '.');
    const top = Math.max(...T.kinds.map(k => Object.values(k.years).reduce((a, b) => a + b)));
    fill('stagebars', T.kinds.map(k => { const parts = Object.entries(k.years), sum = parts.reduce((a, [, v]) => a + v, 0); return h('div', { class: 'hbar' }, h('span', {}, `${k.name}, from ${k.years.scoping ? 'scoping' : 'applying'}`), h('b', {}, `About ${fmt(sum)} years`),
      h('div', { class: 'steprow', style: `width:${sum / top * 100}%`, role: 'img', 'aria-label': parts.map(([s, v]) => `${STEP[s][0]}, ${Y(v)} years`).join('. ') }, parts.map(([s, v]) => h('span', { style: `flex:${v} 1 0` }, h('i', { style: `background:${STEP[s][1]}` }), Y(v))))); }));
    const total = Object.values(big.years).reduce((a, b) => a + b);
    fill('stagelede', `A large onshore wind farm takes roughly ${fmt(total)} years from first request to running. Building is about ${fmt(big.years.build)} of those years.`);
    fill('stagekey', legend(Object.values(STEP).map(([name, color]) => ({ name, color }))));
    fill('stagetable', tableView(['Typical years (projects counted)', ...T.kinds.map(k => k.name)], () => Object.entries(STEP).map(([s, [name]]) => [name, ...T.kinds.map(k => k.years[s] ? `${Y(k.years[s])} (${k.n[s]})` : 'Not measured')])));
    fill('stagesnote', `Typical means the middle project of those that finished each stage since ${T.since}. Scoping dates come from ${T.scoped.n} wind farms of 45 MW or more whose request could be matched in the register. They took from ${Y(T.scoped.least)} to ${Y(T.scoped.most)} years to get permission. Projects that were refused or are still waiting are left out, so the full picture is probably slower. Scoping dates for the other two groups were not collected. The offshore figures rest on ${Math.min(...Object.values(T.kinds[2].n))} to ${Math.max(...Object.values(T.kinds[2].n))} projects.`);
    fill('stagefacts',
      fact('What developers say', h('p', {}, `A study for the UK Government asked developers about the whole time before building starts. For 12 onshore wind farms the middle figure was ${C.years} years, from ${C.years_low} to ${C.years_high}, followed by about ${C.build_years} years to build.`), cite(N.arup)),
      fact('Not all of the wait is planning', h('p', {}, `After permission it is typically ${Y(big.years.start)} more years before building starts. In that time developers wait for a grid connection, meet conditions such as protecting radar, and secure a buyer for the power.`), cite(N.taskforce)));
    const ROW = { check: 'Checking the documents', consult: 'Consulting', inquiry: 'Inquiry or examination', decide: 'Deciding', all: 'Whole application' };
    table('decided', ['Average months', `No inquiry (${D.all - D.referred})`, `Sent to an inquiry (${D.referred})`], Object.entries(ROW).map(([k, n]) => [n, months(D.days.plain[k]), months(D.days.referred[k])]));
    fill('decidednote', `The ${D.all} large applications decided in ${D.year}. More than half were for batteries, and wind farms took the longest. For those sent to an inquiry, the published stages add up to less than the published total. Source: `, link(N.report), '.');
    fill('decidedfacts',
      fact('Extra time to reply', h('p', {}, `Councils that asked for longer got ${D.council_days} days on average, and other official bodies ${D.other_days}. Developers took ${D.developer_days} days on average to send information that was missing.`), cite(N.report)),
      fact('Public inquiries', h('p', {}, 'An inquiry has taken 18 months on average. About 30% of large onshore applications that needed a full environmental assessment since 2007 have had one.'), cite(N.consultation)),
      fact('The 12-month target', h('p', {}, `The Scottish Government aims to decide new wind farm applications made since 2025 within 12 months, or 24 with an inquiry. It received ${D.target_new} up to June 2026. None had been decided when it reported in October 2026, though some had been in for less than a year.`), cite(N.report)),
      fact('Power lines need permission too', h('p', {}, `The ${D.lines} approved in ${D.year} took ${D.lines_days} days on average. Many did not need a full environmental assessment. Those that did averaged 28 months in 2023. Three major SSEN lines, Spittal to Beauly, Beauly to Peterhead and Kintore to Tealing, have gone to public inquiry. Decisions are expected by March 2027.`), cite({ source: N.report.source, url: N.report.url.replace('/4/', '/5/') }, N.consultation)));
    const box = (big, title, text, ...src) => h('div', { class: 'bound' }, h('h3', {}, title), h('p', { class: 'big' }, big), h('p', { class: 'soft' }, text), cite(...src));
    fill('costboxes',
      box(`About ${pct(C.before / C.all)}`, 'Work before building', `of the upfront cost of an onshore wind farm goes on planning, surveys, design and any inquiry. That is £${C.before} of every £${fmt(C.all)} per kilowatt. It runs from ${pct(share(C.low))} to ${pct(share(C.high))}, depending on the site, planning hurdles and appeals.`, N.arup),
      box('Not known', 'Delay to a project', 'We found no official figure for what delay adds to the cost of a wind farm. The UK Government says delay costs developers more in staff, lawyers and contractors, stops them fixing prices early, and puts off the day the project earns money.', N.impact),
      box('£1.5bn', 'Delay to power lines', 'could be saved over ten years by getting permission for Scottish power lines two years sooner, because less wind would be switched off. The range is £0.8bn to £2.7bn. About £0.8bn of building costs would come earlier.', N.impact),
      box('£6.7bn a year', 'Seven key grid projects', `is what it could cost Britain if they are not finished by 2030, NESO estimates. Planning is one risk. Grid companies more often named skills and supplies.`, { source: 'National Audit Office, September 2026', url: H.url }));
    fill('whyslow', [
      { text: 'The process comes from a 1989 law. The UK Government says it was not designed for modern energy demands and technologies.', ...N.impact },
      { text: `Applications for large projects and power lines rose from ${A.first} in ${A.first_year} to ${A.last} in ${A.last_year}, then fell to ${A.latest} in ${A.latest_year}.`, ...N.report_before, source: N.report.source },
      { text: 'Councils, the public, and official bodies for nature, heritage and pollution all have a say before ministers decide.', ...N.report },
      { text: `Most large applications are approved: ${D.approved} of the ${D.all} decided in ${D.year}. All ${D.all - D.approved === 4 ? 'four' : D.all - D.approved} refusals were wind farms.`, ...N.report }].map(point));
    fill('changing', [
      { text: 'Since 18 February 2026 an objection from a council no longer forces a public inquiry. An independent reporter examines the application instead.', ...N.letter },
      { text: `The team that handles applications has grown from ${A.staff_first} people in ${A.first_year} to more than ${A.staff_now}.`, ...N.report_before, source: N.report.source },
      { text: 'The Scottish Government is developing proposals for clearer application rules, a formal check before an application is accepted, and better consultation.', source: N.report.source, url: N.report.url.replace('/4/', '/5/') }].map(point));
  }

  function drawSources() {
    const f = state.facts, U = f.upgrades, O = f.ownership, P = f.pipeline, S = (source, url, what) => h('li', {}, link({ source, url }), h('span', { class: 'soft' }, `. ${what}`));
    fill('sourcelist', S('Elexon', 'https://bmrs.elexon.co.uk/', 'Wind farm payments, energy switched off, metered output and prices.'), S('NESO data portal', 'https://www.neso.energy/data-portal', 'Demand, flows to England, line limits and official bottleneck costs.'),
      S(U.grid.source, U.grid.url, 'How much each limit can carry, now and to 2035.'), S(P.source2, P.url2, 'When projects are due to connect to the main grid.'), S(P.source, P.url, 'Every renewable project and its stage.'),
      S(f.planning.register.source, f.planning.register.url, 'Scoping dates and decisions for large projects.'), S(f.planning.report.source, f.planning.report.url, 'How long large applications took.'), S(f.planning.impact.source, f.planning.impact.url, 'What faster permission in Scotland could save.'),
      S(f.planning.arup.source, f.planning.arup.url, 'What onshore wind farms cost, and how long they take.'),
      S(f.unit_price.source, f.unit_price.url, 'What makes up the price of a unit.'), S('National Audit Office, September 2026', U.home.url, 'Upgrade costs, delays and the effect on bills.'), S('NESO transmission charges 2026/27', f.tnuos_avg.url, 'What wind farms pay to use the grid.'),
      S('Ofgem study of location-based prices', O.study.url, 'The effect of separate wholesale prices.'), S(O.networks.source, O.networks.url, 'What network shareholders earn.'), S('Government auction results, 2026', O.wind_cost.url, 'The prices new wind farms accept.'));
  }

  // Pricing and ownership
  function drawOwn() {
    const p = state.year, o = p?.own_price, O = state.facts.ownership, r = region(), kwh = state.facts.unit_price.kwh;
    if (!o) return;
    const a = unitAt(r, o, 'full'), b = unitAt(r, o, 'careful'), rest = r.rate - r.parts.energy, st = O.study, D = O.decision, gone = o.in_2030.full.share < .05, G = st;
    fill('ownlede', `Britain has one wholesale price. With a separate one, power in Scotland would be cheaper whenever the lines south are full. Replaying the last 12 months, a unit in ${area()} comes to ${fmt(a)}p to ${fmt(b)}p instead of ${fmt(r.rate)}p. That is £${fmt((r.rate - b) * kwh / 100)} to £${fmt((r.rate - a) * kwh / 100)} a year off a typical home’s bill. A ${st.year} study for Ofgem, the regulator, put the saving at £${st.home_scotland} a year by ${st.for_year}.`);
    fill('owncap', 'One unit, now and with a Scottish price');
    const both = (name, total, sub) => h('div', { class: 'hbar' }, h('span', {}, name), h('b', {}, pence(total)), h('div', { class: 'stackbar', role: 'img', 'aria-label': `${pence(total - rest)} for the electricity, ${pence(rest)} for everything else` }, h('i', { style: `width:${(total - rest) / r.rate * 100}%;background:var(--gas)` }), h('i', { style: `width:${rest / r.rate * 100}%;background:var(--grey)` })), sub && h('small', {}, sub));
    fill('ownbars', both('Now, one price for Britain', r.rate, `${pence(r.parts.energy)} of it buys the electricity`), both('Scottish price, smaller drop', b, `Falls to 4p wholesale when the border is full, ${pct(o.careful.share)} of the time`), both('Scottish price, bigger drop', a, `Falls to nothing wholesale when the border or the north of England is full, ${pct(o.full.share)} of the time`));
    fill('ownnote', legend([{ name: 'Buying the electricity', color: 'var(--gas)' }, { name: `Everything else, ${pence(rest)}`, color: 'var(--grey)' }]), h('span', { class: 'below' }, `An estimate for a home using ${fmt(kwh)} units a year. Wires, government schemes and supplier costs stay as they are now. `, h('a', { href: '#sources' }, 'How it is worked out'), '.'));
    fill('ownfacts',
      fact('Why the two estimates differ', h('p', {}, `The replay uses last year’s grid, wind and prices. The study looks ahead to ${st.for_year}, with new lines and lower prices that narrow the gap. It found a saving of at least £${fmt(st.home_least, 2)} a year in every part of Britain.`), cite(st)),
      gone && fact('New lines would narrow the gap', h('p', {}, `With the lines planned for 2030 and last year’s wind farms, the way south would be full ${o.in_2030.full.share < .005 ? 'less than 1%' : `about ${pct(o.in_2030.full.share)}`} of the time, so the two prices would be nearly the same. More wind farms would widen it again.`)),
      fact('Where it stands', h('p', {}, `The UK Government decided against it in ${D.when}. It is keeping one price and changing how it guides where new wind farms are built, called Reformed National Pricing.`), cite(D)));
    const ofgem = { source: 'Ofgem', url: st.url }, gov = { source: 'UK Government', url: D.url };
    fill('ownfor', [
      { text: 'The market would take account of full lines, so less would be spent on switching wind farms off and starting other plants.', ...ofgem },
      { text: 'Lower prices on windy days could encourage storage, heating and industry to use more power in Scotland, and new power stations to be built nearer demand.', ...ofgem },
      { text: 'Ofgem’s 2023 assessment put the benefit to consumers across Britain at up to £34bn over 2025 to 2040. A few large price zones would give about half as much as many small ones. It found no realistic case where consumers lost out overall.', ...ofgem }].map(point));
    fill('ownagainst', [
      { text: `The government says it would take about ${D.years} years, and that keeping one price is quicker and simpler.`, ...gov },
      { text: 'Wind farms could not be sure how much they would sell, or at what price. Investors might ask for more in return, which would add to the cost of new projects.', ...gov },
      { text: 'Prices would depend on where people live. The government says it found no simple way to make sure everyone would be better off.', ...gov },
      { text: 'The more lines are built, the smaller the benefit.', ...ofgem }].map(point));
  }

  function drawPublic() {
    const S = state.year?.sales, o = state.year?.own_price, O = state.facts.ownership, r = region(), kwh = state.facts.unit_price.kwh;
    if (!S || !S.gb_mwh) return;
    const N = O.networks, days = state.year.days, wind = Math.max(0, S.wind_left / S.used_mwh / 10), wires = (N.return_bn - N.equity_bn * N.public_rate) * 1e9 / (S.gb_mwh * 365 / days) / 10, prof = O.supplier_profit, all = wind + wires + prof, few = wires + prof, W = O.wind_cost, G = O.gbe;
    fill('publede', `The effect on bills would depend on what the state paid for the companies and what it then charged. If it paid full value for the wind farms, the saving comes to about ${fmt(few, 1)}p on a ${fmt(r.rate, 1)}p unit, or £${fmt(few * kwh / 100)} a year. If it had the wind farms for nothing and sold their power at cost, it could be up to ${fmt(all)}p, or £${fmt(all * kwh / 100)}.`);
    fill('pubcap', 'What a public owner might take off a unit');
    fill('pubbars', bar('Cheaper borrowing for pylons and wires', pence(wires), wires / wind, 'var(--new)', 'Shareholders’ return across Britain, less the interest the state would pay instead'), bar('No profit for the supplier', pence(prof), prof / wind, 'var(--new)', 'The profit Ofgem allows in the price cap'), bar('Selling Scottish wind power at cost', pence(wind), 1, 'var(--new)', 'Only if the state did not have to buy the farms, and all of the gain went to customers in Scotland'));
    fill('pubnote', `Estimates. They leave out the cost of changing over, and whether a public owner would run things better or worse. Nuclear, hydro and older subsidies aren’t counted, because costs for those stations aren’t published. ${o ? 'The wind part can’t be added to the saving from a Scottish price, because both come out of the same income. ' : ''}Sources: `, link(N), ', ', link(W), ', ', link(state.facts.unit_price), '.');
    fill('pubfacts',
      fact('What it would not change', h('p', {}, 'The lines would still fill up until they are upgraded. Other power would still be needed on still days. Wires, billing and government schemes would still have to be paid for.')),
      fact('What happens already', h('p', {}, `New wind farms get a fixed price and return anything above it. In the 2026 auction that was about ${pence(W.wind_onshore / 10)} a unit on land and ${pence(W.wind_offshore / 10)} at sea, in ${W.prices_of} prices.`), cite(W)),
      fact('Where it stands', h('p', {}, `The UK Government set up GB Energy, a public company based in Aberdeen. It plans to invest £${G.bn}bn in this parliament, usually as a part owner. It does not supply homes. Energy policy is mostly reserved to the UK Parliament, while the Scottish Parliament decides planning.`), cite(G, O.powers)));
    fill('pubfor', O.sides.for.map(point)); fill('pubagainst', O.sides.against.map(point));
    fill('abroad', O.abroad.map(x => h('div', { class: 'bound' }, h('h3', {}, x.name), h('p', {}, x.did), h('p', {}, x.home), cite(x))));
    fill('readlist', O.reading.map(x => h('li', {}, link({ source: x.title, url: x.url }), h('span', { class: 'soft' }, `. ${x.about}`))));
  }

  function drawSurplus() {
    const S = state.year?.sales, O = state.facts.ownership;
    if (!S) return;
    const top = Math.max(S.used, S.south);
    fill('soldbars', bar('Used in Scotland', money(S.used), S.used / top, 'var(--flow)'), bar('Sent to England and Wales', money(S.south), S.south / top, 'var(--flow)'), bar('Sent to Northern Ireland', money(S.ireland), S.ireland / top, 'var(--flow)'));
    fill('soldnote', 'Each half hour’s power, valued at the wholesale price at the time, over the last 12 months. The income goes to the power stations that made it. Many also get a subsidy or pay back income above a fixed price, which is not shown here.');
    table('owners', ['Offshore wind farm', 'Size', 'Owners'], O.owners.farms.map(f => [f.name, `${fmt(f.mw)} MW`, f.who]));
    fill('ownersnote', 'Offshore wind farms of more than 50 MW now running. Source: ', link(O.owners), '. Some owners belong to other countries’ governments: EDF to France, Vattenfall to Sweden, most of ESB to Ireland, and Red Rock Power to a Chinese state company, which was reported in 2025 to be considering a sale (', link({ source: 'Energy Connects', url: 'https://www.energyconnects.com/news/renewables/2025/september/china-s-sdic-is-said-to-weigh-selling-uk-renewable-energy-assets' }), ').');
  }

  function drawYear() {
    const c = state.year?.coverage, held = c && Math.min(c.demand, c.prices, c.flows, c.metered);
    if (!c) return;
    drawMapCost(); drawReasons(state.year); drawUpgrades(state.year);
    if (held >= 330) { drawGrid(); drawThrough(); drawOwn(); drawSurplus(); drawPublic(); return; }
    const wait = `This needs about a year of data, and ${plural(held, 'day')} ${held === 1 ? 'is' : 'are'} loaded so far. It fills in by itself.`;
    for (const id of ['gridfacts', 'comingfacts']) fill(id, h('li', {}, h('p', {}, wait)));
    for (const id of ['throughtext', 'ownlede', 'publede']) fill(id, wait);
  }

  function drawUnit() {
    const U = state.facts.unit_price, r = U.regions.find(x => x.id === state.area), max = Math.max(...Object.values(r.parts)), color = { energy: 'var(--gas)', balancing: 'var(--off)' };
    for (const b of document.querySelectorAll('[data-area]')) b.setAttribute('aria-pressed', String(b.dataset.area === state.area));
    fill('unithead', `What makes up a ${pence(r.rate)} unit`);
    fill('unitsub', `Buying the electricity is the largest part, ${pct(r.parts.energy / r.rate)} of the price. One unit is 1 kWh, about one wash in a washing machine. This is the price cap for ${U.label}, paying by direct debit. Source: `, link(U), '.');
    fill('unit', h('div', { class: 'hbars' }, U.order.map(k => bar(U.parts[k][0], pence(r.parts[k]), r.parts[k] / max, color[k] || 'var(--grey)', U.parts[k][1]))),
      h('p', { class: 'small' }, `On top of this, the daily standing charge includes £${fmt(r.pylons_year)} a year for the national pylons and cables. It is the same however little you use.`));
  }

  function drawReasons(p) {
    if (!p) return;
    const f = state.facts, U = f.unit_price, H = f.upgrades.home, by = Object.fromEntries(U.regions.map(r => [r.id, r])), g = p.glut, n = by.north, s0 = by.south, tn = f.tnuos_avg;
    const top = g && Math.max(g.plenty, g.short || 0), after = n.parts.energy - n.was_energy, change = n.rate - n.was;
    fill('reasons',
      fact('Gas often sets the wholesale price', h('p', {}, `The last power station needed sets the price for all of them. In 2025 that was gas about ${pct(H.gas_now)} of the time. Newer wind farms have fixed-price contracts and return anything above their price. `), cite(H)),
      fact('Britain has one wholesale price', g && g.short && h('div', { class: 'hbars tight' }, bar('Average when Scotland made at least double what it used', pence(g.plenty / 10), g.plenty / top, 'var(--wind)'), bar('Average when it made less than it used', pence(g.short / 10), g.short / top, 'var(--gas)')),
        g && h('p', {}, `Prices follow supply and demand across Great Britain, not Scotland alone. Scotland made at least double what it needed ${pct(g.plenty_share)} of the time.`)),
      fact(p.pence != null ? `Full power lines add about ${p.pence > .75 && p.pence < 1.25 ? 'a penny' : pence(p.pence)}` : 'Full power lines add to the price', h('p', {}, p.pence != null ? `Turning wind down and running other plants added about ${pence(p.pence)} to each unit in the last 12 months. It is part of “balancing the grid”. ` : 'Turning wind down and running other plants is part of “balancing the grid”. ', h('a', { href: '#grid' }, 'See where'))),
      n.parts.wires > s0.parts.wires && fact('Local wires cost more in the north', h('p', {}, `${pence(n.parts.wires)} a unit in the north of Scotland against ${pence(s0.parts.wires)} in the south. Fewer homes share longer lines.`)),
      fact('Wind farms further north pay more to use the grid', h('p', {}, `A 100 MW wind farm pays about ${money(tn.north * 1e5)} a year in the north of Scotland and ${money(tn.borders * 1e5)} in the Borders. In Cornwall it would be paid ${money(-tn.south_west_england * 1e5)}.`), cite(tn)),
      fact(`The ${U.label.split(' ')[0]} change`, h('p', {}, `A unit in the north goes from ${pence(n.was)} to ${pence(n.rate)}. ${Math.abs(change) < .05 ? '' : after * change <= 0 ? `Buying the electricity moved the other way, by ${pence(Math.abs(after))}.` : `Buying the electricity accounts for ${Math.abs(after) >= Math.abs(change) - .15 ? 'all of that' : `${pence(Math.abs(after))} of that`}.`}`), cite(U)));
  }

  function drawPaidTwice(p) {
    const t = p.totals, repl = p.replaced_mwh ? t.repl_gbp / p.replaced_mwh : null, stop = t.down ? t.down_gbp / t.down : null;
    const bars = [['Ordinary wholesale price', p.market_avg, 'var(--grey)'], [stop < 0 ? 'Paid to Scottish wind to stop (below zero: farms paid)' : 'Paid to Scottish wind to stop', stop, 'var(--off)'], ['Paid to plants beyond the full line to run', repl, 'var(--gas)']].filter(b => b[1] != null), top = Math.max(1, ...bars.map(b => b[1]));
    fill('pricebars', h('h3', {}, 'Average price of a unit'), h('div', { class: 'hbars' }, bars.map(([n, v, c]) => bar(n, pence(v / 10), Math.max(v / top, 0), c))),
      stop != null && repl != null && h('p', { class: 'small' }, `Together, each unit that could not get through cost about ${pence((t.down_gbp + t.repl_gbp) / t.down / 10)}.`));
  }

  function drawBounds(p) {
    const J = p.jams, best = J.all && ranked(p).sort((a, b) => b.alone - a.alone)[0], down = p.down_north + p.down_south;
    if (!J.all) { fill('queuetext', 'No line was over its limit in this period, or the limits are not published yet.'); fill('queue'); }
    else {
      fill('queuetext', `Power from the Highlands passes all four limits to reach the Midlands, and often several are full at once. When one is removed, the next one holds some of the power back. Removing one would have saved up to ${money(best.alone)}. Removing all four would have saved ${money(J.all)}.`);
      fill('queue', state.facts.boundaries.map(b => bar(`Only ${{ Highlands: 'the Highlands', 'The border': 'the border', 'Central belt': 'the central belt' }[b.short] || 'the north of England'}`, money(J.limits[b.id].alone), J.limits[b.id].alone / J.all, 'var(--new)')), bar('All four', money(J.all), 1, 'var(--new)'));
    }
    fill('lostwhere', down > 0 && [h('h3', {}, `${pct(p.down_north / down)} of the wind switched off was in the north`),
      h('div', { class: 'split', style: 'margin:10px 0' }, h('span', { style: `width:${p.down_north / down * 100}%;background:var(--off);color:var(--ink)` }, p.down_north / down > .3 ? `North ${energy(p.down_north)}` : ''), h('span', { style: `width:${p.down_south / down * 100}%;background:var(--grey);color:var(--ink)` }, p.down_south / down > .3 ? `South ${energy(p.down_south)}` : '')),
      h('p', { class: 'soft' }, `Power from the north passes every limit. Power from the south (${energy(p.down_south)}) passes only the last two.`)]);
  }

  function drawUpgrades(p) {
    const U = state.facts.upgrades, H = U.home, J = p.jams, base = J.by_year[0].left, y30 = J.by_year.find(x => x.year === 2030), G = U.grid;
    fill('home', bar('More for pylons and cables', `+£${H.pay} a year`, H.pay / 100, 'var(--grey)', `The grid part of the bill goes from £${H.pay_from} to £${H.pay_to} a year`), bar('Less spent on full lines', `−£${H.save_jam} a year`, H.save_jam / 100, 'var(--new)', 'Compared with leaving the grid as it is while wind farms are added'), bar('Less gas setting the price', `−£${H.save_gas} a year`, H.save_gas / 100, 'var(--new)', `From ${pct(H.gas_now)} of the time to about ${pct(H.gas_then)}`));
    fill('homenote', `Ofgem estimates the upgrades will add £${H.pay} a year to a typical bill by ${H.year.replace(' to 20', '–')} and save £${H.save_jam + H.save_gas}, a net £${H.net} a year lower than without them. It counts £${H.invest_bn}bn of work across Britain, and depends on finishing on time. ${H.late} of ${H.of} key projects are forecast to finish after the year NESO says the grid needs them. Source: `, link(H), '.');
    fill('replaycap', `The last 12 months’ ${money(base)}, replayed on each year’s planned grid`);
    timeChart('replay', { rows: J.by_year.map((x, i) => ({ t: i ? String(x.year) : 'Today', left: x.left })), step: 'year', kind: 'bar', height: 260, f: F.money, series: [{ key: 'left', name: 'Cost left', color: 'var(--off)' }] });
    fill('replaynote', `An estimate using last year’s wind farms and weather, so new wind farms would use up part of the room. The largest drop is in 2030, when two undersea cables and new lines in the north are due: ${money(base - y30.left)} a year less. Source: `, link(G), '.');
    const COL = ['Project', 'Expected completion', 'Stage', 'Cost', 'Would have saved last year', 'Years for savings to match cost'], stage = { building: 'Being built', planning: 'Seeking consent', early: 'Being designed' };
    const table = fill('projects-lines', h('thead', {}, h('tr', {}, COL.map(c => h('th', {}, c)))), h('tbody', {}, U.projects.map(x => { const save = x.id && J.projects[x.id]; return h('tr', {}, h('td', {}, x.name, h('small', {}, x.what)), h('td', {}, h('b', {}, String(x.due)), x.was && h('small', {}, `First planned for ${x.was}`)), h('td', {}, stage[x.status]), h('td', {}, x.cost_bn ? `£${fmt(x.cost_bn, 1)}bn` : x.cost_note || '–', x.cost_bn && x.cost_note && x.status !== 'building' && h('small', {}, x.cost_note)), h('td', {}, save ? money(save) : '–'), h('td', {}, save ? `About ${fmt(x.cost_bn * 1e9 / save)}` : '–')); })));
    for (const tr of table.tBodies[0].rows) [...tr.cells].forEach((c, i) => { c.dataset.l = COL[i]; if (c.textContent === '–') c.className = 'nil'; });
    const cost = U.projects.filter(x => x.id).reduce((a, x) => a + x.cost_bn, 0);
    fill('projectnote', `Expected completion is the current estimate, not a promise. Savings are estimates for that project alone on today’s grid. The onshore lines work as a set, so they are only counted in the chart below. Green Link 1 gets round the border only, so on its own the next limit holds some of the power back. The two links together cost about £${fmt(cost, 1)}bn and would have saved ${money(J.projects.together)} last year, so savings would match the cost in about ${fmt(cost * 1e9 / J.projects.together)} years. Green Link 1’s cost is £2.0bn in 2018/19 prices, scaled to today’s. Sources: `, link(H), ', ', link(U.projects[0]), ', ', h('a', { href: U.projects[2].url, target: '_blank', rel: 'noopener' }, 'NESO project list'), '.');
    const last = G.years.length - 1, b6 = G.fits.SCOTEX;
    fill('enough', `By ${G.years[last]} NESO expects the border to carry ${fmt(b6[last] / b6[0], 1)} times what it was built for today. It also expects more wind farms, so on the windiest days more power would still want to cross each limit than fits. This uses its ${G.scenario} scenario. Source: `, link(G), '.');
    fill('growth', state.facts.boundaries.map(b => { const box = h('div', {}); const fig = h('figure', {}, h('figcaption', {}, `${b.name}, GW`), box); requestAnimationFrame(() => curveChart(box, { xs: G.years, every: 5, height: 210, f: v => fmt(v / 1000), say: String, head: 'Year', series: [{ name: 'Wants to cross on the windiest days', short: 'Wants to cross', color: 'var(--wind)', values: G.windy[b.id] }, { name: 'Fits', color: 'var(--new)', values: G.fits[b.id] }] })); return fig; }));
  }

  async function drawFix() {
    const p = state.period, req = state.req;
    let r;
    try { r = await api(`/api/whatif?from=${p.from}&to=${p.to}&hours=${state.hours}`); } catch (e) { fill('fixchart', h('p', { class: 'empty' }, e.message)); fill('fixnotes'); return; }
    if (req !== state.req) return;
    if (!r.total_mwh) { fill('fixchart', h('p', { class: 'empty' }, 'No wind was switched off in this period.')); fill('fixnotes'); return; }
    const series = [{ key: 'line', name: 'More line south', short: 'More line', color: 'var(--new)' }, { key: 'store', name: 'Storage in Scotland', short: 'Storage', color: 'var(--store)' }, { key: 'use', name: 'Flexible demand in Scotland', short: 'Flexible use', color: 'var(--use)' }].map(k => ({ ...k, values: r.curves[k.key].map(x => x.gbp) }));
    curveChart('fixchart', { xs: r.sizes, series, f: money, tick: tidy, xname: 'Size of the fix, GW' });
    const two = k => r.curves[k][r.sizes.indexOf(2)], cut = k => pct(two(k).gbp / r.total_gbp), best = series.reduce((a, b) => two(a.key).gbp > two(b.key).gbp ? a : b);
    fill('fixhead', `Lines, storage or flexible demand: ${{ line: 'more line', store: 'storage', use: 'flexible demand' }[best.key]} would have saved the most`);
    const note = (k, text) => h('div', { class: 'fixnote' }, h('b', {}, h('i', { style: `background:${k.color}` }), `2 GW: ${money(two(k.key).gbp)}, ${cut(k.key)} of the cost`), h('p', {}, text));
    fill('fixnotes', note(series[0], 'More line lets the wind run and removes the need for replacement power, so it saves both payments. This assumes it relieves whichever bottleneck is full.'),
      note(series[1], `Storage saves the payment to the wind farm, but England still needs replacement power in that half hour. The longest spell of switch-offs lasted ${r.longest_run_h >= 48 ? `${fmt(r.longest_run_h / 24, 1)} days` : `${fmt(r.longest_run_h)} hours`}, so short storage fills up and waits.`),
      note(series[2], 'Heating, hydrogen or industry that switches on when wind would be switched off. It saves the payment to the wind farm. The value of the heat or goods it makes is not counted.'));
  }

  function drawSupply(p) {
    const avg = (r, keys, hrs) => { if (!r[hrs]) return null; return keys.reduce((a, k) => a + (r[k] || 0), 0) / r[hrs] / 1000; };
    const made = ['wind_onshore', 'wind_offshore', 'nuclear', 'hydro', 'gas', 'biomass'], T = p.totals, gen = made.reduce((a, k) => a + (T[k] || 0), 0);
    const gH = T.gen_h, dH = T.dem_h, w = (T.wind_onshore || 0) + (T.wind_offshore || 0);
    const st = (b, x) => h('div', {}, h('b', {}, b), h('span', {}, x));
    fill('supplystats', gH ? st(`${fmt(gen / gH / 1000, 1)} GW`, 'average generation') : null, gH ? st(pct(w / gen), 'of it from wind') : null, dH ? st(`${fmt(T.demand / dH / 1000, 1)} GW`, 'average demand') : null,
      dH ? st(`${fmt(Math.abs(T.south) / dH / 1000, 1)} GW`, T.south >= 0 ? 'average sent to England and Wales' : 'average taken from England and Wales') : null, dH && T.ireland != null ? st(`${fmt(Math.abs(T.ireland) / dH / 1000, 2)} GW`, T.ireland >= 0 ? 'average sent to Northern Ireland' : 'average taken from Northern Ireland') : null);
    fill('supplyhead', gH && dH ? `Large power stations made ${times((gen / gH) / (T.demand / dH))} the power Scotland used` : 'Supply and demand');
    timeChart('supplychart', { rows: p.series, step: p.step, kind: p.step === 'month' ? 'bar' : 'area', f: F.gw, axis: 'GW, average', height: 360, series: [
      { key: r => avg(r, ['gas', 'biomass'], 'gen_h'), name: 'Gas and biomass', color: 'var(--gas)' }, { key: r => avg(r, ['hydro'], 'gen_h'), name: 'Hydro', color: 'var(--hydro)' }, { key: r => avg(r, ['nuclear'], 'gen_h'), name: 'Nuclear', color: 'var(--nuclear)' },
      { key: r => avg(r, ['wind_onshore', 'wind_offshore'], 'gen_h'), name: 'Wind', color: 'var(--wind)' }, { key: r => r.gen_h ? avg(r, ['down'], 'bal_h') : null, name: 'Wind switched off', color: 'var(--off)' }, { key: r => avg(r, ['demand'], 'dem_h'), name: 'Scottish demand', color: 'var(--ink)', line: true }] });
    timeChart('exportchart', { rows: p.series.filter(r => r.dem_h), step: p.step, kind: 'bar', f: F.gw, axis: 'GW, average. Below zero means power coming north.', height: 220, diverge: true, series: [{ key: r => avg(r, ['south'], 'dem_h'), name: 'Sent south', color: 'var(--flow)' }] });
  }

  const COLS = [['name', 'Wind farm'], ['capacity', 'Capacity, MW'], ['gen', 'Made'], ['down', 'Switched off'], ['lost', 'Share lost'], ['gbp', 'Paid to stop'], ['price', '£ per MWh']];
  function drawFarms() {
    const p = state.period, q = $('find').value.trim().toLowerCase(), first = p.series.length, all = p.farms.filter(f => wind(f.kind) && f.capacity > 0).map(f => ({ ...f, price: f.down > 0 ? f.gbp / f.down : null, lost: f.gen > 0 || f.down > 0 ? f.down / (Math.max(f.gen || 0, 0) + f.down) : null, noGen: f.gen == null }));
    const paid = all.reduce((a, f) => a + Math.max(f.gbp, 0), 0), ten = [...all].sort((a, b) => b.gbp - a.gbp).slice(0, 10).reduce((a, f) => a + Math.max(f.gbp, 0), 0), payers = all.filter(f => f.gbp < -1000).length;
    fill('farmlede', paid > 0 && first ? `Ten sites took ${pct(ten / paid)} of the ${money(paid)} paid. Prices differ because each farm asks for the subsidy it gives up by stopping: older farms lose more, newer farms on fixed-price contracts often lose little.${payers ? ` ${plural(payers, 'farm')} paid to be switched off overall, shown below zero.` : ''}` : 'Every Scottish wind farm large enough to be metered by the national market.');
    const dir = state.sort === 'name' ? 1 : -1, rows = all.filter(f => f.name.toLowerCase().includes(q)).sort((a, b) => state.sort === 'name' ? a.name.localeCompare(b.name) : dir * ((a[state.sort] ?? -1) - (b[state.sort] ?? -1)));
    const few = innerWidth < 600 ? 8 : 20, cut = state.all || q ? rows : rows.slice(0, few);
    const table = fill('farmtable', h('thead', {}, h('tr', {}, COLS.map(([k, n]) => h('th', { 'aria-sort': state.sort === k ? (k === 'name' ? 'ascending' : 'descending') : null }, h('button', { type: 'button', onclick: () => { state.sort = k; drawFarms(); } }, n, state.sort === k ? ' ↓' : ''))))),
      h('tbody', {}, cut.map(f => h('tr', {}, h('td', {}, GridMap.has(f.name) ? h('a', { href: '#grid', onclick: e => { e.preventDefault(); go('grid'); GridMap.open(f.name); } }, f.name) : f.name, h('small', {}, `${GridMap.KIND[f.kind]}, ${f.zone === 'N' ? 'north' : 'south'}`)), h('td', {}, fmt(f.capacity)), h('td', {}, f.noGen ? '–' : energy(f.gen)), h('td', {}, energy(f.down)),
        h('td', {}, f.lost == null || f.noGen ? '–' : [pct(f.lost), h('span', { class: 'share', 'aria-hidden': 'true' }, h('i', { style: `width:${100 - f.lost * 100}%;background:var(--wind)` }), h('i', { style: `width:${f.lost * 100}%;background:var(--off)` }))]), h('td', {}, money(f.gbp)), h('td', {}, price(f.price))))));
    for (const tr of table.tBodies[0].rows) [...tr.cells].forEach((c, i) => { c.dataset.l = COLS[i][1]; });
    $('more').hidden = !!q || state.all || rows.length <= few; fill('more', `Show all ${rows.length}`);
  }

  function drawCoverage(p) {
    const c = p.coverage, gaps = [];
    if (c.balancing < p.days) gaps.push(`payments for ${c.balancing}`);
    if (c.metered < p.days) gaps.push(`metered output for ${c.metered}`);
    if (c.demand < p.days) gaps.push(`demand for ${c.demand}`);
    fill('coverage', gaps.length ? `Of ${plural(p.days, 'day')}, this has ${gaps.join(', ')}.${c.metered < p.days ? ' Metered output is published about a week late.' : ''}` : `Complete for all ${p.days} days.`);
  }

  async function loadPeriod() {
    const req = ++state.req;
    $('period').classList.add('busy');
    $('from').value = state.from; $('to').value = state.to;
    for (const b of document.querySelectorAll('[data-days]')) b.setAttribute('aria-pressed', String(+b.dataset.days === state.days));
    try {
      const p = await api(`/api/period?from=${state.from}&to=${state.to}`);
      if (req !== state.req) return;
      state.period = p;
      if (p.days >= 364 && p.days <= 366) { state.year = p; drawYear(); }
      drawCoverage(p); drawCost(p); drawPaidTwice(p); drawBounds(p); drawSupply(p); drawFarms();
      if (!state.live) drawNow();
      await drawFix();
    } catch (e) { if (req === state.req) fill('coverage', `Could not load this period. ${e.message}`); }
    finally { if (req === state.req) $('period').classList.remove('busy'); }
  }

  // The other tabs always show the last 12 months, so keep that fresh while it is still filling in.
  async function loadYear() {
    const y = state.year;
    if (!y || y.coverage.balancing >= y.days) return;
    try { state.year = await api(`/api/period?from=${y.from}&to=${y.to}`); drawYear(); } catch { /* try again next minute */ }
  }

  const SOURCE = { balancing: ['Payments and switch-offs', 'Elexon'], metered: ['Metered output', 'Elexon'], prices: ['Prices', 'Elexon'], live: ['Output now', 'Elexon'], units: ['List of power stations', 'Elexon'], demand: ['Demand and flows south', 'NESO'], flows: ['Line limits', 'NESO'], official_costs: ['Official bottleneck costs', 'NESO'] };
  async function loadStatus() {
    let r; try { r = await api('/api/status'); } catch { return; }
    const when = t => t ? new Date(t * 1000).toLocaleString('en-GB', { ...LON, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '–';
    fill('feeds', h('thead', {}, h('tr', {}, ['Data', 'From', 'What is held', 'Last checked'].map(x => h('th', {}, x)))), h('tbody', {}, Object.entries(SOURCE).map(([k, [n, who]]) => { const x = r.sources[k], y = r.stored[k], daily = ['balancing', 'metered', 'prices'].includes(k); return h('tr', {}, h('td', {}, n), h('td', {}, who), h('td', {}, daily && y ? plural(y.days, 'day') : '–'), h('td', {}, x?.error ? h('span', { title: x.error }, 'Failed, will retry') : when(x?.at || y?.at))); }),
      (r.updates || []).map(u => h('tr', {}, h('td', {}, u.name), h('td', {}, u.who), h('td', {}, u.edition), h('td', {}, u.error ? h('span', { title: u.error }, 'New data not usable, older kept') : when(u.at))))));
    fill('feednote', r.built ? `This page was put together at ${when(r.built)}. ` : 'Output now is checked every few minutes, and the rest between every hour and every week. ', 'New data is tested before it replaces the old.');
  }

  // ---- tabs ----------------------------------------------------------------------------
  const views = [...document.querySelectorAll('.view')], OLD = { answers: 'grid', now: 'grid', upgrades: 'coming', why: 'unit-price', ownprice: 'own-price', public: 'ownership', surplus: 'exports', detail: 'data', method: 'sources' };
  function route() {
    const id = location.hash.slice(1), at = $(OLD[id] || id) || views[0], view = at.closest('.view') || views[0];
    for (const v of views) v.hidden = v !== view;
    for (const a of document.querySelectorAll('.top nav a')) a.getAttribute('href') === `#${view.id}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
    hideTip();
    if (view.id === 'projects' && state.facts) Projects.tab();
    at === view ? scrollTo(0, 0) : at.scrollIntoView();
  }
  function go(id) { if (location.hash !== `#${id}`) history.pushState(null, '', `#${id}`); route(); }
  addEventListener('hashchange', route); addEventListener('popstate', route);
  // Links to the tab already open don’t change the address, so nothing else would move.
  document.addEventListener('click', e => { if (e.defaultPrevented) return; const a = e.target.closest?.('a[href^="#"]'); if (a && a.getAttribute('href') === location.hash) route(); });

  // ---- controls ------------------------------------------------------------------------
  function choose(days) { state.days = days; state.to = window.SNAPSHOT ? window.SNAPSHOT.to : shift(iso(new Date()), -1); state.from = shift(state.to, 1 - days); }
  for (const b of document.querySelectorAll('[data-days]')) b.addEventListener('click', () => { choose(+b.dataset.days); loadPeriod(); });
  $('range').addEventListener('submit', e => { e.preventDefault(); if (!$('from').value || !$('to').value) return; [state.from, state.to] = [$('from').value, $('to').value].sort(); state.days = null; loadPeriod(); });
  if (window.SNAPSHOT) $('range').remove(), document.body.append(h('input', { id: 'from', type: 'hidden' }), h('input', { id: 'to', type: 'hidden' }));
  for (const b of document.querySelectorAll('[data-mode]')) b.addEventListener('click', () => setMode(b.dataset.mode));
  for (const b of document.querySelectorAll('[data-area]')) b.addEventListener('click', () => { state.area = b.dataset.area; drawUnit(); if (state.year) drawYear(); });
  for (const b of document.querySelectorAll('[data-stage]')) b.addEventListener('click', () => { state.stage = b.dataset.stage; drawThrough(); });
  let wait; $('hours').addEventListener('input', e => { state.hours = HOURS[e.target.value]; fill('hoursout', String(state.hours)); clearTimeout(wait); wait = setTimeout(drawFix, 200); });
  $('find').addEventListener('input', drawFarms); $('more').addEventListener('click', () => { state.all = true; drawFarms(); });

  (async () => {
    const [facts, land, grid] = await Promise.all([api('/api/facts'), api('geo/land.json'), api('geo/grid.json')]);
    state.facts = facts; for (const e of document.querySelectorAll('[data-edition]')) e.textContent = facts.editions[e.dataset.edition].edition; GridMap.init(facts, land, grid, setMode); Projects.init({ facts, grid, farm: details, onStation: (name, ask) => { if (ask) return GridMap.has(name); go('grid'); GridMap.open(name); } }); drawUnit(); drawPipeline(); drawPlanning(); drawSources(); drawThrough(); route(); choose(365);
    await Promise.all([loadLive(), loadPeriod()]); drawNow(); loadStatus();
    if (!window.SNAPSHOT) { setInterval(loadLive, 60000); setInterval(loadStatus, 30000); setInterval(() => { if (state.period && state.period.coverage.balancing < state.period.days) loadPeriod(); if (state.days !== 365) loadYear(); }, 60000); }
  })().catch(e => { fill('headline', 'The page could not start'); fill('asof', e.message); });
}
