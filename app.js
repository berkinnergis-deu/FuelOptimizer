/* FuelOptimizer – screens and storage. Calculations live in core.js. */
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
/* ---------- language and numbers ---------- */
const phone = (navigator.language || 'en').slice(0, 2).toLowerCase();
let lang = TEXT[phone] ? phone : 'en';
const t = (k, ...a) => { const v = TEXT[lang][k] ?? TEXT.en[k] ?? k; return typeof v === 'function' ? v(...a) : v; };
const loc = () => LOCALE[lang];
const nf = (n, d = 0) => Number.isFinite(n) ? n.toLocaleString(loc(), { minimumFractionDigits: d, maximumFractionDigits: d }) : '–';
const money = x => lang === 'en' ? '€' + x : x + '\u00a0€';
const eur = (n, d = 2) => money(nf(n, d));
const day = iso => new Date(iso).toLocaleDateString(loc(), { day: 'numeric', month: 'short', year: 'numeric' });
const priceHtml = p => { const s = nf(Math.round(p * 1000) / 1000, 3); return `<span class="price" aria-label="${money(s)}">${s.slice(0, -1)}<sup>${s.slice(-1)}</sup></span>`; };
function speak() {
  lang = TEXT[S.settings.lang] ? S.settings.lang : TEXT[phone] ? phone : 'en'; document.documentElement.lang = lang;
  document.querySelectorAll('[data-t]').forEach(e => { e.textContent = t(e.dataset.t); });
  document.querySelectorAll('[data-l]').forEach(e => e.setAttribute('aria-label', t(e.dataset.l)));
  document.querySelectorAll('[data-p]').forEach(e => { e.placeholder = t(e.dataset.p); });
  $('source').innerHTML = t('source').replace('{a}', '<a href="https://creativecommons.tankerkoenig.de" target="_blank" rel="noopener">Tankerkönig</a>');
  $('keys').dataset.step = '';
}

/* ---------- brands ---------- */
const brandMemo = new Map();
function brandOf(s) {
  const raw = String(s.brand || s.name || '').trim(); if (brandMemo.has(raw)) return named(brandMemo.get(raw));
  const hit = BRANDS.find(b => b[0].test(raw)); let b;
  if (hit) b = { key: hit[1], name: hit[2], fill: hit[3], ring: hit[4] };
  else { const n = raw || '?', c = EXTRA[[...n.toLowerCase().slice(0, 8)].reduce((h, x) => (h * 31 + x.codePointAt(0)) >>> 0, 7) % EXTRA.length]; b = { key: n.toLowerCase(), name: n, fill: c[0], ring: c[1] }; }
  brandMemo.set(raw, b); return named(b);
}
const named = b => b.key === 'market' ? { ...b, name: t('market') } : b;
const dot = (b, r = 6) => `<svg class="bd" width="${2 * r + 4}" height="${2 * r + 4}" aria-hidden="true"><circle cx="${r + 2}" cy="${r + 2}" r="${r}" fill="${b.fill}" stroke="${b.ring}" stroke-width="3"/></svg>`;

/* ---------- storage: one record in this phone's own database ---------- */
const VERSION = '3.0', BUILT = '2026-12-30';
const DB = 'fueloptimizer';
const open = () => new Promise((ok, no) => {
  const r = indexedDB.open(DB, 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
let db;
const get = k => new Promise((ok, no) => { const r = db.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const put = (k, v) => new Promise((ok, no) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error); });

const fresh = () => ({
  cars: [{ id: 'car-1', name: '', startOdo: null }], fills: [],
  settings: { car: 'car-1', key: '', fuel: 'diesel', litres: null, rad: 10, road: 1.3, cons: null, brand: '', minSave: 1, dest: '', lang: '', backedUp: 0 },
  places: []
});
let S = fresh();
async function save() {
  try { await put('state', S); return true; }
  catch (e) { toast(t('e_save', e?.message || t('e_full'))); return false; }
}

/* ---------- small helpers ---------- */
let toastT;
function toast(text, label, act) {
  const box = $('toast'); box.textContent = text; box.hidden = false; clearTimeout(toastT);
  if (label) { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { box.hidden = true; act(); }; box.append(b); }
  toastT = setTimeout(() => { box.hidden = true; }, label ? 8000 : 5000);
}
function ask(text, yes) {
  $('askText').textContent = text; $('askYes').textContent = yes; $('ask').showModal();
  return new Promise(ok => { $('askYes').onclick = () => { $('ask').close(); ok(true); }; $('askNo').onclick = () => $('ask').close(); $('ask').onclose = () => ok(false); });
}
const car = () => S.cars.find(c => c.id === S.settings.car) || S.cars[0];
const fills = (id = car().id) => S.fills.filter(f => f.car === id).sort(Core.byOdo);
const segs = () => Core.segments(fills(), car().startOdo ?? undefined);
const measured = () => Core.average(segs(), 5000);
const consumption = () => S.settings.cons || measured() || 6;
const usualFill = () => { const m = Core.median(fills().filter(f => f.full && !f.gap).slice(-15).map(f => f.litres)); return Math.min(60, Math.max(5, Math.round(m || 40))); };

/* ---------- stations ---------- */
/* sample: [detour km, share of the way] when a destination is set */
const SAMPLE = [['Station A', .9, 2.099, .4, .1], ['Station B', 2.4, 2.059, 0, .35], ['Station C', 4.1, 1.989, 3, .5], ['Station D', 6.8, 1.979, 5.2, .7], ['Station E', 9.5, 1.969, 8.4, .95]]
  .map(([brand, dist, p, x, w], i) => ({ id: 's' + i, brand, name: brand, street: '', dist, sample: [x, w * 10], diesel: p, e5: p + .06, e10: p - .01, isOpen: true }));
let feed = null, busy = false, problem = '', retryT;

const locate = () => new Promise((ok, no) => {
  if (!navigator.geolocation) return no(new Error(t('e_nogeo')));
  navigator.geolocation.getCurrentPosition(p => ok({ lat: p.coords.latitude, lng: p.coords.longitude }),
    e => no(new Error(e.code === 1 ? t('e_blocked') : t('e_noloc'))),
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
});
const destination = () => (S.places || []).find(p => p.id === S.settings.dest) || null;
const placed = pos => feed.list.map(s => ({ ...s, dist: Core.km(pos.lat, pos.lng, s.lat, s.lng) })).sort((a, b) => a.dist - b.dist);
/* where to search: around you, or up to 15 km ahead towards the destination */
function area(pos) {
  const d = destination(); if (!d) return { lat: pos.lat, lng: pos.lng, rad: 15 };
  const far = Core.km(pos.lat, pos.lng, d.lat, d.lng), f = far ? Math.min(far / 2, 15) / far : 0;
  return { lat: pos.lat + (d.lat - pos.lat) * f, lng: pos.lng + (d.lng - pos.lng) * f, rad: 25 };
}
const covers = a => feed && feed.area && Core.km(a.lat, a.lng, feed.area.lat, feed.area.lng) <= Math.max(1, feed.area.rad - a.rad + 1);
const waitS = () => feed ? Math.ceil(61 - (Date.now() - feed.at) / 1000) : 0;    // free service: one request a minute

/* price history per station, built only from the moments you load prices */
let hist = {};
function remember() {
  const now = Date.now(), old = now - 14 * 864e5;
  for (const s of feed.list) {
    if (!s.isOpen || Core.km(feed.pos.lat, feed.pos.lng, s.lat, s.lng) > 15) continue;
    const h = hist[s.id] ??= [], l = h.at(-1), p = [now, s.diesel || 0, s.e5 || 0, s.e10 || 0];
    if (!l || l[1] !== p[1] || l[2] !== p[2] || l[3] !== p[3]) h.push(p);
  }
  for (const id in hist) { hist[id] = hist[id].filter(p => p[0] > old).slice(-80); if (!hist[id].length) delete hist[id]; }
  put('hist', hist).catch(() => {});
}
async function fetchPrices(pos) {
  if (waitS() > 0) return false;
  const where = area(pos);
  const q = new URLSearchParams({ lat: where.lat.toFixed(3), lng: where.lng.toFixed(3), rad: where.rad, sort: 'dist', type: 'all', apikey: S.settings.key });
  let d;
  try {
    const r = await fetch('https://creativecommons.tankerkoenig.de/json/list.php?' + q, { signal: AbortSignal.timeout(15000) });
    d = await r.json();
  } catch { throw new Error(t('e_net')); }
  if (!d.ok) throw new Error(/key/i.test(d.message || '') ? t('e_key') : t('e_api', d.message || t('unknown')));
  feed = { at: Date.now(), pos, area: where, list: d.stations || [] };
  remember(); await put('feed', feed).catch(() => {});
  return true;
}
async function refresh(manual) {
  if (busy) return;
  if (!S.settings.key) { drawTab(); if (manual) { show('settings'); $('key').focus(); toast(t('needKey')); } return; }
  busy = true; problem = ''; clearTimeout(retryT); drawTab();
  try {
    const pos = await locate();
    if (!await fetchPrices(pos)) {
      feed.pos = pos;
      if (!covers(area(pos))) { retryT = setTimeout(refresh, waitS() * 1000 + 500); toast(t('soon', waitS())); }
      else if (manual) toast(t('minute'));
    }
  } catch (e) { problem = e.message; }
  busy = false; drawTab();
}
/* redraw without moving the page under the reader's finger */
function keep(fn) { const y = scrollY; fn(); if (Math.abs(scrollY - y) > 1) scrollTo(0, y); }
const drawTab = () => { if (tab === 'stations') keep(drawStations); else if (tab === 'compare' && !busy) keep(drawCompare); };
const label = s => [s.brand ? brandOf(s).name : s.name, s.street].filter(Boolean).join(', ');
const short = s => s.brand || s.name ? brandOf(s).name : t('other');
const maps = s => s.lat ? `https://maps.apple.com/?daddr=${Number(s.lat)},${Number(s.lng)}&dirflg=d` : '';
const litres = () => S.settings.litres ?? usualFill();

function advice() {
  const o = S.settings, live = !!o.key, D = destination();
  const opt = { fuel: o.fuel, litres: litres(), consumption: consumption(), roadFactor: o.road, dest: D, me: live && feed ? feed.pos : null, reach: o.rad, minSave: o.minSave };
  const all = (live ? (feed ? placed(feed.pos) : []) : SAMPLE), want = o.brand ? brandOf({ brand: o.brand }).key : '';
  return { A: Core.advise(want ? all.filter(s => brandOf(s).key === want) : all, opt), full: Core.advise(all, opt), opt, live, D, want };
}
function drawDest() {
  $('dest').innerHTML = `<option value="">${t('roundtrip')}</option>` + (S.places || []).map(p => `<option value="${esc(p.id)}">${esc(t('to', p.name))}</option>`).join('') + `<option value="+">${t('addPlaceDots')}</option>`;
  $('dest').value = destination()?.id || '';
}
function drawStations() {
  drawDest(); $('refresh').disabled = busy;
  const { A, opt, live, D } = advice(), age = feed && live ? Math.round((Date.now() - feed.at) / 60000) : 0;
  const top = !live ? `<span class="tag">${t('sample')}</span>` : problem ? `<p class="age">${esc(problem)}</p>`
    : busy ? `<p class="age">${t('finding')}</p>` : feed && age >= 5 ? `<p class="age">${age < 90 ? t('minAgo', age) : t('oldFrom', new Date(feed.at).toLocaleString(loc(), { dateStyle: 'medium', timeStyle: 'short' }))}</p>` : '';
  const log = `<button class="line" id="add">${t('refuelled')}</button>`;
  if (!A) {
    $('answer').innerHTML = top + (busy && !feed ? '' : `<h1>${problem ? t('noPrices') : t('noOpen')}</h1><p>${problem ? '' : t('widen')}</p>`);
    $('acts').innerHTML = `<div class="two">${log}<button class="line" id="others">${t('adjust')}</button></div>`;
  } else {
    const p = A.pick, l = A.lowest, b = brandOf(p);
    const head = t(D ? (A.worth ? 'h_detour' : p.extra <= 1 ? 'h_way' : 'h_small') : A.worth ? 'h_drive' : 'h_near');
    const where = D ? t('inKm', nf(p.along + p.extra / 2), p.extra <= .3 ? '' : nf(p.extra, 1)) : t('away', nf(p.dist, 1));
    let why = t('nothing');
    if (A.worth) why = t('saves', eur(A.saves), esc(label(A.easy)), !!D);
    else if (l.id !== p.id && p.price - l.price > .0005) { const x = p.cost - l.cost; why = t('skip', esc(short(l)), nf(Math.round((p.price - l.price) * 100)), nf(l.extra - p.extra), eur(Math.abs(x)), x > .005); }
    $('answer').innerHTML = `${top}<h1>${head}</h1>${priceHtml(p.price)}<button class="stn" id="pickBtn">${dot(b, 9)}<b>${esc(label(p))}</b><span class="chev">${t('details')} ›</span></button><p>${where} ${t('costs', nf(opt.litres), eur(p.price * opt.litres), p.drive > .3 ? eur(p.drive) : '')}</p>`;
    $('acts').innerHTML = `<p class="why">${why}</p>${maps(p) ? `<a class="cta" href="${maps(p)}">${t('directions')}</a>` : !live ? `<button class="cta" id="live">${t('goLive')}</button>` : ''}<div class="two">${log}<button class="line" id="others">${D ? t('seeRoad') : t('compare')}</button></div>`;
    $('pickBtn').onclick = () => station(p, A, opt);
  }
  $('add').onclick = () => flow(A?.pick); $('others').onclick = () => show('compare'); if ($('live')) $('live').onclick = () => refresh(true);
}

/* ---------- compare: ranking bars, road, dot chart ---------- */
let all20 = false, chosen = null, now = null;      // now = what the screen shows, for taps
const delta = (s, A) => { const d = s.cost - A.easy.cost; return s === A.easy ? `<span class="ref">${t('ref')}</span>` : Math.abs(d) < .005 ? `<span class="ref">${t('same')}</span>` : `<span class="${d < 0 ? 'less' : 'more'}">${t(d < 0 ? 'cheaper' : 'dearer', eur(Math.abs(d)))}</span>`; };
const near = (s, A, D) => (D ? (s.extra <= .3 ? t('noDetour') : '+' + nf(s.extra, 1) + ' km') : nf(s.dist, 1) + ' km') + (s === A.easy ? ' · ' + t(D ? 'onWay' : 'nearest') : '');
function rankHtml(A, D) {
  const L = A.list.slice(0, all20 ? 40 : 6); if (!L.includes(A.easy)) L.push(A.easy);
  const d = L.map(s => s.cost - A.easy.cost), lo = Math.min(0, ...d), hi = Math.max(lo + 3, ...d), span = hi - lo,   // at least 3 euros wide, so cents stay small
     zero = -lo / span * 100;
  return `<h2>${t('rankH')}</h2><p class="small">${t('rankSub', !!D)}</p><div class="rank">${L.map((s, i) => { const x = d[i], w = Math.max(Math.abs(x) / span * 100, .8);
    return `<button class="rk" data-s="${esc(s.id)}">${dot(brandOf(s))}<span class="name">${esc(label(s))}</span>${priceHtml(s.price)}<svg class="bar" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="track" width="100" height="8"/>${s === A.easy ? '' : `<rect class="${x < 0 ? 'bless' : 'bmore'}" x="${x < 0 ? zero - w : zero}" width="${w}" height="8"/>`}<rect class="zero" x="${Math.min(99.4, Math.max(0, zero - .3))}" width=".6" height="8"/></svg><span class="small">${near(s, A, D)}</span><span class="small r">${delta(s, A)}</span></button>`; }).join('')}</div>` +
    (A.list.length > 6 ? `<button class="btn plain" id="more">${all20 ? t('showLess') : t('showAll', A.list.length)}</button>` : '');
}
function roadHtml(A, D) {
  const L = A.list.slice(0, 7); if (!L.includes(A.pick)) L[L.length - 1] = A.pick; L.sort((a, b) => a.along - b.along);
  return `<h2>${t('roadH')}</h2><p class="small">${t('roadSub', nf(A.direct))}</p><div class="road">${L.map(s => `<button class="stop${s === A.pick ? ' pick' : ''}" data-s="${esc(s.id)}"><span>${nf(s.along, 1)}</span><span class="side"><svg width="${Math.min(56, Math.round(s.extra * 8))}" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0h1v1H0z"/></svg><span class="sign">${dot(brandOf(s))}<span class="name">${esc(label(s))}</span>${priceHtml(s.price)}<span class="small">${s.extra <= .3 ? t('noDetour') : '+' + nf(s.extra, 1) + ' km'}</span><span class="small r">${t('total', eur(s.cost))}</span></span></span></button>`).join('')}<span class="endsign">${esc(D.name)}</span></div>`;
}
function drawCompare() {
  const o = S.settings, { A, full, opt, D, want } = advice();
  $('litres').value = opt.litres; $('litresOut').textContent = nf(opt.litres) + ' L'; $('rad').value = o.rad; $('radLabel').textContent = t(D ? 'detourUpTo' : 'within');
  $('basis').textContent = t('basis', !!D, nf(opt.consumption, 1));
  const G = new Map(); for (const s of full?.list || []) { const b = brandOf(s); G.set(b.key, { b, n: (G.get(b.key)?.n || 0) + 1 }); }
  if (want && !G.has(want)) G.set(want, { b: brandOf({ brand: o.brand }), n: 0 });
  const chips = `<button data-b="" aria-pressed="${!want}">${t('allBrands')}</button>` + [...G.values()].sort((a, b) => b.n - a.n).map(({ b, n }) => `<button data-b="${esc(b.key)}" aria-pressed="${want === b.key}">${dot(b, 5)}${esc(b.name)} <small>${n}</small></button>`).join('');
  if ($('chips').dataset.h !== chips) { const x = $('chips').scrollLeft; $('chips').innerHTML = chips; $('chips').dataset.h = chips; $('chips').scrollLeft = x; }
  now = { A, opt, D };
  if (!A) { $('cmpTitle').textContent = t('noOpen'); $('cmpSub').textContent = t('widen'); $('cmpBody').innerHTML = ''; return; }
  const n = A.list.filter(s => A.easy.cost - s.cost > .005).length;
  $('cmpTitle').textContent = n ? t(D ? 'beatWay' : 'beat', n) : t(D ? 'noBeatWay' : 'noBeat'); $('cmpSub').textContent = t('cmpSub', nf(opt.litres));
  if (!A.list.some(s => s.id === chosen)) chosen = A.pick.id;
  $('cmpBody').innerHTML = (D ? roadHtml(A, D) : '') + rankHtml(A, D) + `<h2>${t('mapH')}</h2><p class="small">${t('mapSub', !!D)}</p>${dotsHtml(A, opt, D)}<div id="picked"></div>`;
  wireDots(A, opt, D);
}
$('cmpBody').onclick = e => {
  if (e.target.closest('#more')) { all20 = !all20; keep(drawCompare); return; }
  const b = e.target.closest('[data-s]'), s = b && now?.A && now.A.list.find(x => String(x.id) === b.dataset.s); if (s) station(s, now.A, now.opt);
};
$('chips').onclick = e => { const b = e.target.closest('button'); if (!b) return; set('brand', b.dataset.b === S.settings.brand ? '' : b.dataset.b); keep(drawCompare); };

let plot = null;
function dotsHtml(A, o, D) {
  const W = Math.min(640, innerWidth) - 32, H = 250, L = 38, R = 8, T = 20, B = 36, P = A.list, x1 = o.reach, xv = s => D ? s.extra : s.dist, be = x => Core.breakEven(A.easy.cost, x, o);
  const lo = Math.min(...P.map(s => s.price), be(x1)) - .008, hi = Math.max(...P.map(s => s.price), be(0)) + .008;
  const X = x => L + x / x1 * (W - L - R), Y = p => T + (hi - p) / (hi - lo) * (H - T - B), line = Array.from({ length: 21 }, (_, i) => X(x1 * i / 20) + ' ' + Y(be(x1 * i / 20))).join('L');
  plot = { X, Y, xv, W, H };
  return `<div class="chart" id="dots"><svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="${esc(t('mapAria'))}"><rect class="bad" x="${L}" y="${T}" width="${W - L - R}" height="${H - T - B}"/><path class="worth" d="M${line}L${X(x1)} ${H - B}L${L} ${H - B}Z"/>` +
    ticks(lo, hi).map(v => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="0" y="${Y(v) + 4}">${nf(v, 2)}</text>`).join('') + `<text x="0" y="11">€/L</text>` +
    ticks(0, x1, 3).map(v => `<text x="${X(v)}" y="${H - 20}" text-anchor="${v === 0 ? 'start' : v >= x1 ? 'end' : 'middle'}">${nf(v, v % 1 ? 1 : 0)}</text>`).join('') + `<text x="${(L + W - R) / 2}" y="${H - 4}" text-anchor="middle">${t(D ? 'xDetour' : 'xDist')}</text>` +
    `<path class="edge" d="M${line}"/><text class="wt" x="${L + 8}" y="${H - B - 9}">${t('worth')}</text><text class="nt" x="${W - R}" y="13" text-anchor="end">${t('notWorth')}</text>` +
    P.map(s => { const b = brandOf(s); return `<circle r="5" cx="${X(xv(s))}" cy="${Y(s.price)}" fill="${b.fill}" stroke="${b.ring}" stroke-width="2.5"/>`; }).join('') + `<g id="focus"><circle class="halo" r="12"/><circle r="7" stroke-width="3" id="fdot"/></g></svg></div>`;
}
function wireDots(A, o, D) {
  const P = A.list, { X, Y, xv } = plot, pts = P.map(s => [X(xv(s)), Y(s.price)]);
  const pick = i => { const s = P[i], b = brandOf(s); chosen = s.id; $('focus').setAttribute('transform', `translate(${pts[i][0]} ${pts[i][1]})`); $('fdot').setAttribute('fill', b.fill); $('fdot').setAttribute('stroke', b.ring);
    $('picked').innerHTML = `<button class="rk card" data-s="${esc(s.id)}">${dot(b, 8)}<span class="name">${esc(label(s))}</span>${priceHtml(s.price)}<span class="small">${near(s, A, D)}</span><span class="small r">${delta(s, A)} ›</span></button>`; };
  pick(Math.max(0, P.findIndex(s => s.id === chosen)));
  drag($('dots').firstChild, (x, y) => { let k = 0, m = 1e9; pts.forEach((p, i) => { const d = (p[0] - x) ** 2 + (p[1] - y) ** 2; if (d < m) { m = d; k = i; } }); return k; }, pick);
}
/* finger or mouse along a chart: once per screen frame, only when the point changes */
function drag(svg, find, show, hide) {
  let box, last = -1, wait = 0, x = 0, y = 0;
  const go = () => { wait = 0; const i = find(x, y); if (i !== last) { last = i; show(i); } };
  const move = e => { x = e.clientX - box.left; y = e.clientY - box.top; if (!wait) wait = requestAnimationFrame(go); };
  svg.onpointerdown = e => { box = svg.getBoundingClientRect(); try { svg.setPointerCapture(e.pointerId); } catch { /* mouse without capture */ } move(e); };
  svg.onpointermove = e => { if (e.pointerType !== 'mouse' && !e.buttons && !e.pressure) return; box = svg.getBoundingClientRect(); move(e); };
  svg.onpointerleave = e => { if (hide && e.pointerType === 'mouse') { last = -1; hide(); } };
}

/* ---------- one station ---------- */
function station(s, A, o) {
  const b = brandOf(s), D = !!o.dest, d = s.cost - A.easy.cost, k = { diesel: 1, e5: 2, e10: 3 }[o.fuel], h = (hist[s.id] || []).filter(p => p[k] > 0).map(p => ({ x: p[0], y: p[k] }));
  const own = fills().filter(f => f.station && f.station === label(s)), last = own.at(-1), addr = [[s.street, s.houseNumber].filter(Boolean).join(' '), [s.postCode ? String(s.postCode).padStart(5, '0') : '', s.place].filter(Boolean).join(' ')].filter(Boolean);
  if (h.length) h.push({ x: Math.max(feed?.at || 0, h.at(-1).x), y: h.at(-1).y });
  $('stBody').innerHTML = `<div class="sthead"><svg class="stripe" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect width="100" height="7" fill="${b.fill}"/><rect y="7" width="100" height="3" fill="${b.ring}"/></svg>
    <div class="row">${dot(b, 12)}<div class="grow"><h2>${esc(s.brand ? b.name : s.name)}</h2><p class="small sel">${addr.map(esc).join('<br>')}</p></div><button class="ghost dark" id="stClose">${t('close')}</button></div></div>
    <p class="status">${s.isOpen ? `<span class="less">${t('open')}</span>` : `<span class="more">${t('closed')}</span>`} · ${near(s, A, D)}</p>
    <div class="fuels">${[['diesel', 'Diesel'], ['e5', 'Super E5'], ['e10', 'Super E10']].map(([f, n]) => `<div class="f-${f}${f === o.fuel ? ' on' : ''}"><small>${n}</small>${Number(s[f]) > 0 ? priceHtml(Number(s[f])) : `<span class="small">${t('noPrice')}</span>`}</div>`).join('')}</div>
    <dl><div><dt>${t('fuelCost', nf(o.litres), eur(s.price, 3))}</dt><dd>${eur(s.price * o.litres)}</dd></div><div><dt>${t('driveCost', nf(s.extra, 1))}</dt><dd>${eur(s.drive)}</dd></div><div class="tot"><dt>${t('sum')}</dt><dd>${eur(s.cost)}</dd></div></dl>
    <p class="verdict ${s === A.easy || Math.abs(d) < .005 ? 'v0' : d < 0 ? 'v1' : 'v2'}">${s === A.easy ? t('isRef', D) : Math.abs(d) < .005 ? t('same') : t('vsRef', eur(Math.abs(d)), d < 0, D)}</p>
    ${last ? `<p class="small">${t('visits', own.length, day(last.date))}</p>` : ''}
    ${s.lat ? `<h3>${t('histH')}</h3>${h.length > 2 ? `<p class="small">${t('histSub')}</p><div class="chart" id="hc"></div>` : `<p class="small">${t('histNone')}</p>`}` : ''}
    <div class="two">${maps(s) ? `<a class="btn" href="${maps(s)}">${t('directions')}</a>` : ''}<button class="btn plain" id="stLog">${t('here')}</button></div>`;
  $('station').showModal(); $('station').scrollTop = 0; $('stClose').onclick = () => $('station').close(); $('stLog').onclick = () => { $('station').close(); flow(s, true); };
  if (h.length > 2) chart($('hc'), h.map(p => ({ ...p, tip: `${eur(p.y, 3)} · ${new Date(p.x).toLocaleString(loc(), { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` })), { H: 130, dp: 2, step: true, aria: t('histH'), xt: (a, c) => [a, c].map(v => ({ v, t: new Date(v).toLocaleDateString(loc(), { day: 'numeric', month: 'short' }) })) });
}
$('station').onclick = e => { const r = $('station').getBoundingClientRect(); if (e.target === $('station') && (e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right)) $('station').close(); };
$('back').onclick = () => show('stations');
$('dest').onchange = e => {
  chosen = null;
  if (e.target.value === '+') { drawDest(); addPlace(); return; }
  set('dest', e.target.value); drawStations(); if (S.settings.key && feed && !covers(area(feed.pos))) refresh();
};

/* ---------- places ---------- */
let spot = null;
function addPlace() { spot = null; $('pName').value = $('pLink').value = $('pHint').textContent = ''; $('place').showModal(); }
$('placeClose').onclick = () => $('place').close(); $('addPlace').onclick = addPlace;
$('pHere').onclick = async () => { $('pHint').textContent = t('locating'); try { spot = await locate(); $('pLink').value = ''; $('pHint').textContent = t('gotSpot'); } catch (e) { $('pHint').textContent = e.message; } };
$('placeForm').onsubmit = async e => {
  e.preventDefault(); const name = $('pName').value.trim(), link = $('pLink').value.trim(), at = link ? Core.readPlace(link) : spot;
  if (!name) { $('pHint').textContent = t('needName'); return; }
  if (!at) { $('pHint').textContent = link ? t('noCoords') : t('needSpot'); return; }
  const p = { id: 'p-' + Date.now(), name, lat: at.lat, lng: at.lng }; S.places = [...(S.places || []), p]; S.settings.dest = p.id; chosen = null;
  if (await save()) { $('place').close(); show('stations'); if (S.settings.key && (!feed || !covers(area(feed.pos)))) refresh(); }
};

/* ---------- log ---------- */
let onlyCheck = false;
/* colour of a consumption value: below or above average, or outside the normal range */
const tone = (s, N) => !N ? '' : s.per100 < N.lo || s.per100 > N.hi ? 't-odd' : s.per100 <= N.mean ? 't-low' : 't-high';
const suspicious = f => f.gap || f.dateCheck || f.priceCheck;
function drawCars() {
  document.querySelectorAll('.carpick').forEach(e => {
    e.innerHTML = S.cars.map(c => `<option value="${esc(c.id)}">${esc(c.name || t('myCar'))}</option>`).join('');
    e.value = car().id; e.hidden = S.cars.length < 2;
  });
}
function drawLog() {
  const F = fills(), G = new Map(segs().map(s => [s.id, s])), last = F.at(-1);
  $('logTop').innerHTML = last ? `<div class="fig c1"><b>${nf(measured(), 1)} <small>L/100 km</small></b><span>${t('lastKm', nf(5000))}</span></div><div class="fig c4"><b>${nf(last.odo)} <small>km</small></b><span>${t('on', day(last.date))}</span></div>` : '';
  const odd = F.filter(suspicious).length, due = S.fills.length - S.settings.backedUp;
  if (!odd) onlyCheck = false;
  $('notice').innerHTML =
    (due >= 5 ? `<div class="note">${t('due', due)}<button class="btn" id="nudge">${t('saveBackup')}</button></div>` : '') +
    (odd ? `<div class="note">${t('odd', odd)}<button class="btn plain" id="odd">${onlyCheck ? t('showEntries') : t('onlyThese')}</button></div>` : '');
  if ($('nudge')) $('nudge').onclick = backup;
  if ($('odd')) $('odd').onclick = () => { onlyCheck = !onlyCheck; drawLog(); };
  if (!F.length) { $('entries').innerHTML = `<p class="empty">${t('empty')}</p>`; return; }
  const N = Core.normal(segs()); let year = '', h = '';
  for (const f of F.filter(f => !onlyCheck || suspicious(f)).reverse()) {
    const y = new Date(f.date).getFullYear(); if (y !== year) { h += `<h2>${y}</h2>`; year = y; }
    const s = G.get(f.id), tags = [];
    if (s) tags.push(`<span class="${tone(s, N)}">${nf(s.per100, 1)} L/100 km${s.n > 1 ? t('over', s.n) : ''}</span>`);
    if (!f.full) tags.push(`<span>${t('partial')}</span>`);
    if (f.gap) tags.push(`<span class="warn">${t('mismatch')}</span>`);
    if (f.dateCheck) tags.push(`<span class="warn">${t('checkDate')}</span>`);
    if (f.priceCheck) tags.push(`<span class="warn">${t('checkPrice')}</span>`);
    h += `<button class="entry" data-id="${esc(f.id)}"><span class="name">${dot(brandOf({ brand: f.station }), 5)}${esc(f.station || t('noStation'))}</span><b class="r">${eur(f.total)}</b><span class="small">${day(f.date)} · ${nf(f.odo)} km</span><span class="small r">${t('at', nf(f.litres, 2), nf(f.total / f.litres, 3))}</span><span class="flags">${tags.join('')}</span></button>`;
  }
  $('entries').innerHTML = h;
}
$('entries').onclick = e => { const b = e.target.closest('.entry'); if (b) edit(S.fills.find(f => f.id === b.dataset.id)); };

/* ---------- the refuel form ---------- */
let editing = null, odoShown = '';
const localTime = d => { const x = new Date(d); return new Date(x - x.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };
function edit(f) {
  editing = f;
  const v = (n, d) => n == null ? '' : n.toLocaleString(loc(), { useGrouping: false, maximumFractionDigits: d });
  $('fStation').value = f?.station || ''; $('fLitres').value = v(f?.litres, 3); $('fTotal').value = v(f?.total, 2);
  $('fOdo').value = odoShown = f ? v(Math.round(f.odo), 0) : ''; $('fOdo').placeholder = fills().at(-1) ? t('last', nf(fills().at(-1).odo)) : '';
  $('fDate').value = localTime(f?.date || Date.now()); $('fFull').checked = f ? f.full : true; $('fGap').checked = !!f?.gap;
  hint(); $('sheet').showModal(); $('sheet').scrollTop = 0;
}
function read() {
  const odo = editing && $('fOdo').value === odoShown ? editing.odo : Number($('fOdo').value.replace(/\D/g, ''));
  const d = new Date($('fDate').value);
  return { station: $('fStation').value.trim(), litres: Core.num($('fLitres').value), total: Core.num($('fTotal').value), odo, date: isNaN(d) ? null : d.toISOString(), full: $('fFull').checked, gap: $('fGap').checked };
}
function wrong(n) {
  if (!(n.litres > 0)) return t('w_l');
  if (!(n.total > 0)) return t('w_t');
  if (!(n.odo > 0)) return t('w_o');
  if (!n.date) return t('w_d');
  if (S.fills.some(f => f.car === car().id && f !== editing && f.odo === n.odo)) return t('w_dup');
  const last = fills().at(-1);
  if (!editing && last && n.odo < last.odo && n.date > last.date) return t('w_low', nf(last.odo));
  return '';
}
function hint(strict) {
  const n = read(), h = $('hint'), bad = wrong(n); h.className = strict && bad ? 'bad' : '';
  if (strict && bad) { h.textContent = bad; return false; }
  const p = n.total / n.litres, out = [];
  if (p > 0 && Number.isFinite(p)) out.push(t('perL', eur(p, 3)));
  if (!bad) {
    const F = fills().filter(f => f !== editing), prev = F.filter(f => f.odo < n.odo).at(-1);
    if (prev) out.push(t('since', nf(n.odo - prev.odo)));
    const seg = Core.segments([...F, { ...n, id: 'x' }], car().startOdo ?? undefined).find(s => s.id === 'x'), usual = measured();
    if (seg) {
      out.push(`${nf(seg.per100, 1)} L/100 km`);
      if (usual && seg.per100 < usual * .7) out.push(t('low'));
      if (usual && seg.per100 > usual * 1.4) out.push(t('high'));
    }
  } else if (n.odo > 0 && n.litres > 0 && n.total > 0) { h.className = 'bad'; out.length = 0; out.push(bad); }
  h.textContent = out.join(' · '); return true;
}
for (const id of ['fLitres', 'fTotal', 'fOdo', 'fFull', 'fGap', 'fDate']) $(id).addEventListener('input', () => { hint(); });
$('close').onclick = () => $('sheet').close();
$('form').onsubmit = async e => {
  e.preventDefault(); if (!hint(true)) return;
  const n = read(), before = S.fills;
  const f = { ...(editing || { id: 'f-' + Date.now(), car: car().id }), ...n, dateCheck: editing && editing.dateCheck && n.date.slice(0, 16) === editing.date.slice(0, 16), priceCheck: editing && editing.priceCheck && n.total === editing.total && n.litres === editing.litres };
  S.fills = editing ? S.fills.map(x => x === editing ? f : x) : [...S.fills, f];
  if (await save()) { $('sheet').close(); draw(); toast(t('saved')); } else S.fills = before;
};
$('del').onclick = async () => {
  const gone = editing; S.fills = S.fills.filter(f => f !== gone); await save(); $('sheet').close(); draw();
  toast(t('deleted'), t('undo'), async () => { S.fills.push(gone); await save(); draw(); });
};
$('addLog').onclick = () => flow();


/* ---------- I refuelled: one question at a time ---------- */
let Q = null;
const inp = v => v.replace('.', point()), point = () => (1.5).toLocaleString(loc()).replace(/\d/g, '') || '.';
function flow(suggested, sure) {
  editing = null; Q = { step: 0, station: '', price: null, l: '', t: '', typed: false, on: 'l', odo: '', full: true, gap: false, date: localTime(Date.now()), near: [] };
  if (suggested && suggested.lat && suggested.dist < .5) Q.near = [{ name: label(suggested), price: suggested.price, sub: t('hereNow') }];
  if (sure) { Q.station = label(suggested); Q.price = suggested.price; Q.step = 1; }
  drawFlow(); $('flow').showModal(); if (!sure) findNear();
}
async function findNear() {
  if (!S.settings.key) return; const mine = Q;
  try {
    const pos = await locate(), cover = feed && feed.area && Core.km(pos.lat, pos.lng, feed.area.lat, feed.area.lng) < feed.area.rad - 3;
    if (!cover || Date.now() - feed.at > 6e5) await fetchPrices(pos);
    if (Q !== mine) return;
    Q.near = placed(pos).filter(s => s.dist < 3).slice(0, 4).map(s => ({ name: label(s), price: Number(s[S.settings.fuel]) || null, sub: s.dist < 1 ? t('mAway', nf(s.dist * 1000)) : t('kmAway', nf(s.dist, 1)) }));
    if (Q.step === 0 && !$('qName').value) drawFlow();
  } catch { /* the stations used before stay on offer */ }
}
const entry = () => { const d = new Date(Q.date); return { station: Q.station, litres: Core.num(Q.l), total: Core.num(Q.t), odo: Number(Q.odo), date: isNaN(d) ? null : d.toISOString(), full: Q.full, gap: Q.gap }; };
function judge(n) {
  const F = fills(), prev = F.filter(f => f.odo < n.odo).at(-1), usual = measured(), seg = Core.segments([...F, { ...n, id: 'x' }], car().startOdo ?? undefined).find(s => s.id === 'x');
  return { gone: prev ? n.odo - prev.odo : null, per: seg?.per100, low: usual && seg && seg.per100 < usual * .7, high: usual && seg && seg.per100 > usual * 1.4 };
}
function drawFlow() {
  const k = Q.step, B = $('flowBody'), last = fills().at(-1);
  $('step').textContent = t('step', k + 1); [...document.querySelectorAll('.prog i')].forEach((e, i) => e.classList.toggle('on', i <= k));
  $('q').textContent = t('q')[k]; $('flowClose').textContent = k ? t('back') : t('cancel');
  if ($('keys').dataset.step !== String(k)) { $('keys').dataset.step = k;
    $('keys').innerHTML = k ? [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button data-k="${n}">${n}</button>`).join('') + (k === 1 ? `<button data-k="." aria-label="${t('sep')}">${point()}</button>` : '<span></span>') + `<button data-k="0">0</button><button data-k="<" aria-label="${t('del')}"><svg viewBox="0 0 24 24"><path d="M9 5h11v14H9l-6-7zM12 9l5 6M17 9l-5 6"/></svg></button>` : ''; }
  $('next').textContent = [t('nextL'), t('nextO'), t('save')][k]; $('next').disabled = false;
  if (k === 0) {
    const used = [...new Set(fills().map(f => f.station).filter(Boolean).reverse())].filter(n => !Q.near.some(x => x.name === n)).map(name => ({ name, sub: t('used') }));
    const L = [...Q.near, ...used].slice(0, 5);
    B.innerHTML = L.map((s, i) => `<button class="pickst" data-i="${i}">${dot(brandOf({ brand: s.name }), 7)}<b>${esc(s.name)}</b><small>${esc(s.sub)}</small>${s.price ? priceHtml(s.price) : ''}</button>`).join('') + `<input id="qName" aria-label="${t('another')}" placeholder="${t('another')}" autocomplete="off">`;
    $('qName').value = L.some(s => s.name === Q.station) ? '' : Q.station; $('qName').oninput = e => { Q.station = e.target.value.trim(); Q.price = null; };
    B.querySelectorAll('.pickst').forEach(b => { b.onclick = () => { const s = L[b.dataset.i]; Q.station = s.name; Q.price = s.price || null; Q.step = 1; sum(); drawFlow(); }; });
  } else if (k === 1) {
    const l = Core.num(Q.l), e = Core.num(Q.t), f = x => `class="big${Q.on === x ? '' : ' off'}" data-f="${x}" aria-pressed="${Q.on === x}"`;
    B.innerHTML = `<button ${f('l')}>${inp(Q.l) || '0'}<small>L</small></button><button ${f('t')}>${money(inp(Q.t) || '0')}</button><p class="say">${l > 0 && e > 0 ? t('perL', eur(e / l, 3)) + '. ' : ''}${Q.on === 'l' ? t('tapT') : t('tapL')}</p>`;
    B.querySelectorAll('[data-f]').forEach(b => { b.onclick = () => { Q.on = b.dataset.f; Q.fresh = true; drawFlow(); }; });
    $('next').textContent = l > 0 && !(e > 0) ? t('nextT') : t('nextO'); $('next').disabled = !(l > 0);
  } else {
    const n = entry(), bad = Q.odo && wrong(n), j = Q.odo && !bad ? judge(n) : null, grow = last && n.odo < last.odo && Q.odo.length < String(Math.round(last.odo)).length;
    const say = !Q.odo || grow ? (last ? t('lastTime', nf(last.odo)) : t('dash')) : bad || [j.gone !== null && t('since', nf(j.gone)), j.per && `${nf(j.per, 1)} L/100 km`].filter(Boolean).join(' · ') + (j.low ? '. ' + t('low') : j.high ? '. ' + t('high') : '');
    B.innerHTML = `<div class="big odo">${Q.odo ? nf(n.odo) : '0'}</div><p class="say${!grow && (bad || j?.low || j?.high) ? ' bad' : ''}">${say}</p><label class="check"><input type="checkbox" id="qFull"><span>${t('full')}</span></label>${j?.low || Q.gap ? `<label class="check"><input type="checkbox" id="qGap"><span>${t('yesGap')}</span></label>` : ''}<input type="datetime-local" id="qDate" aria-label="${t('date')}">`;
    $('qFull').checked = Q.full; $('qFull').onchange = e => { Q.full = e.target.checked; drawFlow(); }; if ($('qGap')) { $('qGap').checked = Q.gap; $('qGap').onchange = e => { Q.gap = e.target.checked; drawFlow(); }; }
    $('qDate').value = Q.date; $('qDate').onchange = e => { Q.date = e.target.value; drawFlow(); }; $('next').disabled = !!wrong(n);
  }
}
function sum() { const l = Core.num(Q.l); if (!Q.typed && Q.price) Q.t = l > 0 ? (l * Q.price).toFixed(2) : ''; }
function press(k) {
  if (!Q || !Q.step) return;
  const f = Q.step === 2 ? 'odo' : Q.on; let v = Q.fresh ? '' : Q[f]; if (k !== '<' || !Q.fresh) { if (k === '<') v = v.slice(0, -1); else if (k === '.') { if (f !== 'odo' && !v.includes('.')) v = (v || '0') + '.'; } else if (v.replace('.', '').length < (f === 'odo' ? 7 : 6) && !(/\.\d\d$/.test(v))) v = v === '0' ? k : v + k; }
  Q.fresh = false; Q[f] = v; if (f === 't') Q.typed = !!v; if (f === 'l') sum(); drawFlow();
}
$('keys').onclick = e => { const b = e.target.closest('button'); if (b) press(b.dataset.k); };
document.addEventListener('keydown', e => { if (!$('flow').open || (e.target.tagName === 'INPUT' && e.target.type !== 'checkbox')) return; const k = e.key === 'Backspace' ? '<' : e.key === ',' ? '.' : e.key; if (/^[\d.<]$/.test(k)) { e.preventDefault(); press(k); } });
$('flow').addEventListener('cancel', e => { if (Q.step) { e.preventDefault(); Q.step--; drawFlow(); } });
$('flowClose').onclick = () => { if (Q.step) { Q.step--; drawFlow(); } else $('flow').close(); };
$('next').onclick = async () => {
  if (Q.step === 0) { Q.step = 1; drawFlow(); return; }
  if (Q.step === 1) { if (Core.num(Q.t) > 0) Q.step = 2; else { Q.on = 't'; Q.fresh = true; } drawFlow(); return; }
  const n = entry(); if (wrong(n)) return;
  const before = S.fills; S.fills = [...S.fills, { id: 'f-' + Date.now(), car: car().id, ...n, dateCheck: false, priceCheck: false }];
  if (await save()) { const j = segs().at(-1); $('flow').close(); show('log'); toast(t('savedNew', j && n.full && !n.gap ? nf(j.per100, 1) : '')); } else S.fills = before;
};

/* ---------- stats ---------- */
function ticks(lo, hi, n = 4) {
  const raw = (hi - lo) / n || 1, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * p).find(s => s >= raw);
  const out = []; for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) out.push(Math.abs(v) < 1e-9 ? 0 : v); return out;
}
function chart(host, pts, o) {                 // pts: {x, y, tip, c}
  const W = host.clientWidth, H = o.H || 200, L = 36, R = 10, T = 30, B = 24;
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y), x0 = Math.min(...xs), x1 = Math.max(...xs);
  const y0 = Math.min(...ys, o.ref ?? Infinity), y1 = Math.max(...ys, o.ref ?? -Infinity), padY = (y1 - y0) * .12 || .02;
  const X = v => L + (v - x0) / (x1 - x0 || 1) * (W - L - R), Y = v => H - B - (v - y0 + padY) / (y1 - y0 + 2 * padY) * (H - T - B), clip = v => Math.min(H - B, Math.max(T, Y(v)));
  const P = pts.map(p => [X(p.x), Y(p.y)]), path = P.map((p, i) => i && o.step ? `H${p[0]}V${p[1]}` : (i ? 'L' : 'M') + p[0] + ' ' + p[1]).join('');
  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" height="${H}" role="img" aria-label="${esc(o.aria)}">` +
    (o.band ? `<rect class="normal" x="${L}" width="${W - L - R}" y="${clip(o.band[1])}" height="${clip(o.band[0]) - clip(o.band[1])}"/>` : '') +
    ticks(y0 - padY, y1 + padY, o.H ? 2 : 4).map(v => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="0" y="${Y(v) + 4}">${nf(v, o.dp)}</text>`).join('') +
    o.xt(x0, x1).map(k => `<text x="${X(k.v)}" y="${H - 5}" text-anchor="${X(k.v) > W - 32 ? 'end' : X(k.v) < 60 ? 'start' : 'middle'}">${esc(k.t)}</text>`).join('') +
    (o.ref ? `<line class="avg" x1="${L}" x2="${W - R}" y1="${Y(o.ref)}" y2="${Y(o.ref)}"/>` : '') +
    `<path class="ln" d="${path}"/>${o.step ? '' : pts.map((p, i) => `<circle class="dot ${p.c || ''}" r="4.5" cx="${P[i][0]}" cy="${P[i][1]}"/>`).join('')}<g class="hv" visibility="hidden"><line class="hair" y1="${T - 4}" y2="${H - B}"/><circle class="dot big1" r="7"/></g></svg><div class="tip" hidden></div>`;
  const svg = host.firstChild, tip = host.lastChild, hv = svg.querySelector('.hv'), ln = hv.firstChild, c = hv.lastChild;
  drag(svg, x => { let k = 0; P.forEach((p, i) => { if (Math.abs(p[0] - x) < Math.abs(P[k][0] - x)) k = i; }); return k; }, i => {
    hv.setAttribute('visibility', 'visible'); hv.setAttribute('transform', `translate(${P[i][0]} 0)`); c.setAttribute('cy', P[i][1]); c.setAttribute('class', 'dot big1 ' + (pts[i].c || ''));
    tip.textContent = pts[i].tip; tip.hidden = false; tip.style.transform = `translateX(${Math.max(0, Math.min(W - tip.offsetWidth, P[i][0] - tip.offsetWidth / 2))}px)`;
  }, () => { hv.setAttribute('visibility', 'hidden'); tip.hidden = true; });
}
const legend = L => `<p class="keyrow">${L.map(([c, x]) => `<span><svg width="12" height="12" aria-hidden="true"><circle class="dot ${c}" cx="6" cy="6" r="5"/></svg>${x}</span>`).join('')}</p>`;
function drawStats() {
  const F = fills(), G = segs();
  if (F.length < 2) { $('figures').innerHTML = ''; $('charts').innerHTML = `<p class="empty">${t('statsEmpty')}</p>`; return; }
  let d = 0, c = 0; for (let i = G.length - 1; i >= 0 && d < 5000; i--) { d += G[i].km; c += G[i].cost; }
  const N = Core.normal(G), end = G.at(-1), recent = G.slice(-20);
  const total = F.reduce((a, f) => a + f.total, 0), first = car().startOdo ?? F[0].odo;
  $('figures').innerHTML = [['c1', nf(measured(), 1), 'L/100 km', t('lastKm', nf(d))], ['c2', eur(c / d * 100), '', t('f_cost')], ['c3', eur(total, 0), '', t('f_n', F.length)], ['c4', nf(F.at(-1).odo - first), 'km', t('f_km')]]
    .map(([k, a, u, x]) => `<div class="fig ${k}"><b>${a} <small>${u}</small></b><span>${x}</span></div>`).join('');
  const dated = F.filter(f => !f.dateCheck && !f.priceCheck).sort((a, b) => a.date.localeCompare(b.date)), left = F.length - dated.length;
  const pr = dated.map(f => f.total / f.litres), so = [...pr].sort((a, b) => a - b), q1 = so[Math.floor(so.length / 3)], q2 = so[Math.floor(so.length * 2 / 3)];
  const years = {}; let odo = first;
  for (const f of F) { const y = new Date(f.date).getFullYear(), r = years[y] ??= { km: 0, l: 0, e: 0 }; r.km += f.odo - odo; odo = f.odo; r.l += f.litres; r.e += f.total; }
  const most = Math.max(...Object.values(years).map(y => y.e));
  $('charts').innerHTML = `<h2>${N && end ? t(tone(end, N) === 't-odd' ? 'tankOut' : 'tankIn', nf(end.per100, 1)) : t('consH')}</h2><p class="small">${N ? t('consSub', N.n, nf(N.lo, 1), nf(N.hi, 1)) : t('consSub0')}</p>${N ? legend([['t-low', t('k_low')], ['t-high', t('k_high')], ['t-odd', t('k_odd')]]) : ''}<div class="chart" id="c1"></div>
    <h2>${t('priceH')}</h2><p class="small">${t('priceSub', left)}</p>${legend([['p-low', t('p_low')], ['p-mid', t('p_mid')], ['p-high', t('p_high')]])}<div class="chart" id="c2"></div>
    <h2>${t('yearH')}</h2><p class="small">${t('yearSub')}</p><div class="years">${Object.keys(years).sort().reverse().map(y => `<div><b>${y}</b><svg class="bar" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="track" width="100" height="8"/><rect class="yr" width="${years[y].e / most * 100}" height="8"/></svg><b class="r">${eur(years[y].e, 0)}</b><span class="small">${nf(years[y].km)} km · ${nf(years[y].l)} L</span></div>`).join('')}</div>`;
  if (G.length > 1) chart($('c1'), recent.map(s => ({ x: s.odo, y: s.per100, c: tone(s, N), tip: `${nf(s.per100, 1)} L/100 km · ${nf(s.odo)} km` })), { dp: 1, ref: N ? N.mean : Core.average(G), band: N && [N.lo, N.hi], aria: t('aCons'), xt: (a, b) => ticks(a, b, 3).map(v => ({ v, t: nf(v) + ' km' })) });
  if (dated.length > 1) chart($('c2'), dated.map((f, i) => ({ x: Date.parse(f.date), y: pr[i], c: pr[i] < q1 ? 'p-low' : pr[i] < q2 ? 'p-mid' : 'p-high', tip: `${eur(pr[i], 3)} · ${day(f.date)}` })), { dp: 2, aria: t('aPrice'), xt: (a, b) => [a, (a + b) / 2, b].map(v => ({ v, t: new Date(v).toLocaleDateString(loc(), { month: 'short', year: 'numeric' }) })) });
}

/* ---------- settings and files ---------- */
function drawSettings() {
  const o = S.settings, m = measured();
  $('minSave').value = nf(o.minSave, 2); $('version').textContent = t('version', VERSION, day(BUILT + 'T12:00')); $('lang').value = o.lang || ''; drawPlaces();
  $('dataInfo').textContent = t('dataInfo', S.fills.length, S.cars.length);
  $('key').value = o.key; $('fuel').value = o.fuel; $('carName').value = car().name || t('myCar'); $('cons').value = o.cons ? nf(o.cons, 1) : ''; $('cons').placeholder = nf(consumption(), 1); $('rf').value = nf(o.road, 2);
  $('consInfo').textContent = t('consInfo', m ? nf(m, 1) : '', nf(5000));
}
const drawPlaces = () => { $('places').innerHTML = (S.places || []).map(p => `<div class="prow"><span>${esc(p.name)}</span><button data-p="${esc(p.id)}">${t('remove')}</button></div>`).join('') || `<p class="small">${t('noPlaces')}</p>`; };
$('places').onclick = async e => { const b = e.target.closest('button'); if (!b) return; const old = S.places, d = S.settings.dest; S.places = old.filter(p => p.id !== b.dataset.p); if (d === b.dataset.p) S.settings.dest = ''; await save(); drawPlaces(); toast(t('placeGone'), t('undo'), async () => { S.places = old; S.settings.dest = d; await save(); draw(); }); };
const set = (k, v) => { S.settings[k] = v; save(); };
$('key').onchange = e => { const k = e.target.value.trim(); if (k === S.settings.key) return; if (k && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(k)) { toast(t('badKey')); return; } feed = null; set('key', k); if (k) { toast(t('keySaved')); refresh(); } };
$('lang').onchange = e => { set('lang', e.target.value); speak(); keep(draw); };
$('fuel').onchange = e => { set('fuel', e.target.value); };
$('carName').onchange = e => { const n = e.target.value.trim(); if (n) { car().name = n; save(); draw(); } };
$('cons').onchange = e => { const n = Core.num(e.target.value); set('cons', n > 1 && n < 40 ? n : null); drawSettings(); };
$('rf').onchange = e => { const n = Core.num(e.target.value); set('road', n >= 1 && n <= 3 ? n : 1.3); drawSettings(); };
$('minSave').onchange = e => { const n = Core.num(e.target.value); set('minSave', n >= 0 && n <= 50 ? n : 1); drawSettings(); };
let slide = 0;
$('litres').oninput = e => { S.settings.litres = +e.target.value; $('litresOut').textContent = nf(S.settings.litres) + ' L'; if (!slide) slide = requestAnimationFrame(() => { slide = 0; keep(drawCompare); }); }; $('litres').onchange = save;
$('rad').onchange = e => { set('rad', +e.target.value); keep(drawCompare); };
$('refresh').onclick = () => refresh(true);
document.querySelectorAll('.carpick').forEach(e => { e.onchange = () => { S.settings.car = e.target?.value ?? e.value; S.settings.litres = null; save(); draw(); }; });

$('file').onchange = async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  const old = structuredClone(S);
  try {
    if (file.size > 2e7) throw new Error('e_big');
    const r = Core.readFile(await file.text(), car()), empty = !S.fills.length;
    const have = new Set(S.fills.map(f => f.id)), add = r.fills.filter(f => f && !have.has(f.id) && f.litres > 0 && f.total > 0 && f.odo > 0 && f.date);
    if (empty && r.cars.length) { S.cars = []; if (r.settings) S.settings = { ...S.settings, ...r.settings, key: S.settings.key }; }
    if (r.places) S.places = [...(S.places || []), ...r.places.filter(p => p && p.id && p.name && Number.isFinite(p.lat) && Number.isFinite(p.lng) && !(S.places || []).some(x => x.id === p.id))];
    for (const c of r.cars) if (!S.cars.some(x => x.id === c.id)) S.cars.push(c);
    S.fills.push(...add);
    if (empty) S.settings.backedUp = S.fills.length;
    if (r.cars.length && !r.settings && add.length) S.settings.car = S.fills.reduce((a, b) => (b.date > a.date ? b : a)).car;
    if (!S.cars.some(c => c.id === S.settings.car)) S.settings.car = S.cars[0].id;
    if (!await save()) { S = old; return; }
    speak(); draw(); if (add.length) show('log');
    toast(add.length ? t('imported', add.length, r.dropped) : t('nothingNew'));
  } catch (x) { S = old; draw(); toast(t('e_import', t(TEXT.en[x.message] ? x.message : 'e_format'))); }
};
async function hand(name, text, type) {
  const f = new File([text], name, { type });
  if (navigator.canShare?.({ files: [f] })) { try { await navigator.share({ files: [f] }); return true; } catch (e) { if (e.name === 'AbortError') return false; } }
  const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4); return true;
}
const stamp = () => localTime(Date.now()).slice(0, 10);
async function backup() {
  const { key, ...settings } = S.settings;                      // the API key never leaves the phone
  if (await hand(`fuel-backup-${stamp()}.json`, JSON.stringify({ app: 'fueloptimizer', version: 1, cars: S.cars, fills: S.fills, places: S.places || [], settings }), 'application/json')) { set('backedUp', S.fills.length); draw(); }
}
$('backup').onclick = backup;
$('csv').onclick = () => hand(`fuel-log-${stamp()}.csv`, '\ufeff' + Core.toCsv(S.fills, S.cars), 'text/csv');
$('wipe').onclick = async () => { if (await ask(t('wipeAsk', S.fills.length), t('del'))) { S = fresh(); feed = null; hist = {}; await put('feed', null); await put('hist', {}); await save(); speak(); draw(); toast(t('wiped')); } };

/* ---------- navigation and start ---------- */
let tab = 'stations';
const views = { stations: drawStations, compare: drawCompare, log: drawLog, stats: drawStats, settings: drawSettings };
function draw() { drawCars(); views[tab](); }
function show(t) {
  tab = t; for (const v in views) $(v).hidden = v !== t;
  document.querySelectorAll('nav button').forEach(b => b.dataset.tab === (t === 'compare' ? 'stations' : t) ? b.setAttribute('aria-current', 'page') : b.removeAttribute('aria-current'));
  document.body.classList.toggle('on-petrol', t === 'stations');
  draw(); scrollTo(0, 0);
}
document.querySelector('nav').onclick = e => { const b = e.target.closest('button'); if (b) show(b.dataset.tab); };
/* Safari fires 'resize' whenever its bars slide away while scrolling. Only a new width needs a redraw. */
let wide = innerWidth;
addEventListener('resize', () => { if (innerWidth === wide) return; wide = innerWidth; if (tab === 'stats' || tab === 'compare') keep(views[tab]); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && tab === 'stations' && S.settings.key && (!feed || Date.now() - feed.at > 3e5)) refresh(); });

(async () => {
  try {
    db = await open(); const s = await get('state'); if (s) S = { places: [], ...s, settings: { ...fresh().settings, ...s.settings } };
    feed = await get('feed') || null; hist = await get('hist') || {}; navigator.storage?.persist?.();
  } catch { toast(t('e_store')); }
  speak(); show('stations'); refresh();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
}
