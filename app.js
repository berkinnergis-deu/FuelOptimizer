/* FuelOptimizer – screens and storage. Calculations live in core.js. */
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const nf = (n, d = 0) => Number.isFinite(n) ? n.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d }) : '–';
const eur = (n, d = 2) => '€' + nf(n, d);
const day = iso => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const priceHtml = p => { const s = nf(Math.round(p * 1000) / 1000, 3); return `<span class="price" aria-label="€${s}">${s.slice(0, -1)}<sup>${s.slice(-1)}</sup></span>`; };

/* ---------- storage: one record in this phone's own database ---------- */
const VERSION = '2.0', BUILT = '2026-12-29';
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
  cars: [{ id: 'car-1', name: 'My car', startOdo: null }], fills: [],
  settings: { car: 'car-1', key: '', fuel: 'diesel', litres: null, rad: 10, road: 1.3, cons: null, brand: '', minSave: 1, dest: '', backedUp: 0 },
  places: []
});
let S = fresh();
async function save() {
  try { await put('state', S); return true; }
  catch (e) { toast('Could not save on this phone: ' + (e?.message || 'storage is full')); return false; }
}

/* ---------- small helpers ---------- */
let toastT;
function toast(text, label, act) {
  const t = $('toast'); t.textContent = text; t.hidden = false; clearTimeout(toastT);
  if (label) { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { t.hidden = true; act(); }; t.append(b); }
  toastT = setTimeout(() => { t.hidden = true; }, label ? 8000 : 5000);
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
  if (!navigator.geolocation) return no(new Error('This device gives no location.'));
  navigator.geolocation.getCurrentPosition(p => ok({ lat: p.coords.latitude, lng: p.coords.longitude }),
    e => no(new Error(e.code === 1 ? 'Location is blocked. On the iPhone: Settings, Privacy & Security, Location Services, Safari Websites, then "While Using".' : 'No location found. Try again outdoors.')),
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

async function fetchPrices(pos) {
  if (waitS() > 0) return false;
  const where = area(pos);
  const q = new URLSearchParams({ lat: where.lat.toFixed(3), lng: where.lng.toFixed(3), rad: where.rad, sort: 'dist', type: 'all', apikey: S.settings.key });
  let d;
  try {
    const r = await fetch('https://creativecommons.tankerkoenig.de/json/list.php?' + q, { signal: AbortSignal.timeout(15000) });
    d = await r.json();
  } catch { throw new Error('The price service did not answer. Check your connection and try again.'); }
  if (!d.ok) throw new Error(/key/i.test(d.message || '') ? 'Tankerkönig rejected the API key. Check it in Settings.' : 'Tankerkönig: ' + (d.message || 'unknown error'));
  feed = { at: Date.now(), pos, area: where, list: d.stations || [] };
  await put('feed', feed).catch(() => {});
  return true;
}
async function refresh(manual) {
  if (busy) return;
  if (!S.settings.key) { drawTab(); if (manual) { show('settings'); $('key').focus(); toast('Enter your Tankerkönig API key to load live prices.'); } return; }
  busy = true; problem = ''; clearTimeout(retryT); drawTab();
  try {
    const pos = await locate();
    if (!await fetchPrices(pos)) {
      feed.pos = pos;
      if (!covers(area(pos))) { retryT = setTimeout(refresh, waitS() * 1000 + 500); toast(`Prices for this area load in ${waitS()} seconds.`); }
      else if (manual) toast('Prices load at most once a minute. Distances are updated.');
    }
  } catch (e) { problem = e.message; }
  busy = false; drawTab();
}
const drawTab = () => { if (tab === 'stations') drawStations(); else if (tab === 'compare') drawCompare(); };
const label = s => [s.brand || s.name, s.street].filter(Boolean).join(', ');
const maps = s => s.lat ? `https://maps.apple.com/?daddr=${Number(s.lat)},${Number(s.lng)}&dirflg=d` : '';
const litres = () => S.settings.litres ?? usualFill();
const cents = d => `${nf(Math.round(d * 100))} cent${Math.round(d * 100) === 1 ? '' : 's'}`;

function advice() {
  const o = S.settings, live = !!o.key, D = destination();
  const opt = { fuel: o.fuel, litres: litres(), consumption: consumption(), roadFactor: o.road, dest: D, me: live && feed ? feed.pos : null, reach: o.rad, minSave: o.minSave };
  const all = (live ? (feed ? placed(feed.pos) : []) : SAMPLE);
  return { A: Core.advise(all.filter(s => !o.brand || s.brand === o.brand), opt), opt, all, live, D };
}
function drawDest() {
  $('dest').innerHTML = '<option value="">There and back</option>' + (S.places || []).map(p => `<option value="${esc(p.id)}">To ${esc(p.name)}</option>`).join('') + '<option value="+">Add a place…</option>';
  $('dest').value = destination()?.id || '';
}
function drawStations() {
  drawDest(); $('refresh').disabled = busy;
  const { A, opt, live, D } = advice(), age = feed && live ? Math.round((Date.now() - feed.at) / 60000) : 0;
  let top = !live ? '<span class="tag">Sample prices</span>' : problem ? `<p class="age">${esc(problem)}</p>`
    : busy ? '<p class="age">Finding your location and prices…</p>' : feed && age >= 5 ? `<p class="age">${age < 90 ? `Prices from ${age} min ago` : 'Old prices from ' + new Date(feed.at).toLocaleString()}</p>` : '';
  const log = '<button class="line" id="add">I refuelled</button>';
  if (!A) {
    $('answer').innerHTML = top + (busy && !feed ? '' : `<h1>${problem ? 'No prices yet.' : 'No open station.'}</h1><p>${problem ? '' : 'Widen the distance or choose all brands.'}</p>`);
    $('acts').innerHTML = `<div class="two">${log}<button class="line" id="others">Adjust</button></div>`;
  } else {
    const p = A.pick, l = A.lowest, first = l.brand || l.name;
    const head = D ? (A.worth ? 'Worth the detour.' : p.extra <= 1 ? 'Refuel on your way.' : 'Smallest detour.') : A.worth ? 'Worth the drive.' : 'Take the nearest.';
    const where = D ? `In ${nf(p.along + p.extra / 2)} km, ${p.extra <= .3 ? 'no detour' : nf(p.extra, 1) + ' km detour'}.` : `${nf(p.dist, 1)} km away.`;
    let why;
    if (A.worth) why = `<b>Saves ${eur(A.saves)}</b> against ${esc(label(A.easy))}, with the ${D ? 'detour' : 'drive there and back'} already paid.`;
    else if (l.id !== p.id && p.price - l.price > .0005) {
      const s = p.cost - l.cost;
      why = `<b>Skip the lowest price.</b> ${esc(first)} is ${cents(p.price - l.price)} less, but ${nf(l.extra - p.extra)} km more driving. ${s > .005 ? `You would save ${eur(s)}.` : `It would cost you ${eur(-s)} more.`}`;
    } else why = '<b>No station nearby is cheaper.</b> There is nothing to gain by driving on.';
    $('answer').innerHTML = `${top}<h1>${head}</h1>${priceHtml(p.price)}<b>${esc(label(p))}</b><p>${where} ${nf(opt.litres)} litres cost ${eur(p.price * opt.litres)}${p.drive > .3 ? `, driving ${eur(p.drive)}` : ''}.</p>`;
    $('acts').innerHTML = `<p class="why">${why}</p>${maps(p) ? `<a class="cta" href="${maps(p)}">Directions</a>` : !live ? '<button class="cta" id="live">Load live prices</button>' : ''}<div class="two">${log}<button class="line" id="others">${D ? 'See the road' : 'Compare'}</button></div>`;
  }
  $('add').onclick = () => flow(A?.pick); $('others').onclick = () => show('compare'); if ($('live')) $('live').onclick = () => refresh(true);
}

function drawCompare() {
  const o = S.settings, { A, opt, all, D } = advice();
  $('litres').value = opt.litres; $('litresOut').textContent = nf(opt.litres) + ' L'; $('rad').value = o.rad; $('radLabel').textContent = D ? 'Detour up to' : 'Within';
  const brands = [...new Set(all.map(s => s.brand).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  if (o.brand && !brands.includes(o.brand)) brands.push(o.brand);
  $('brand').innerHTML = '<option value="">All brands</option>' + brands.map(b => `<option>${esc(b)}</option>`).join(''); $('brand').value = o.brand;
  $('basis').textContent = `Counted: the fuel burnt on ${D ? 'the detour' : 'the way there and back'} at ${nf(opt.consumption, 1)} L/100 km. Not counted: your time and wear on the car.`;
  $('road').innerHTML = $('even').innerHTML = $('list').innerHTML = '';
  if (!A) { $('cmpTitle').textContent = 'No open station'; $('cmpSub').textContent = 'Widen the distance or choose all brands.'; return; }
  if (D) {
    const L = A.list.slice(0, 8); if (!L.includes(A.pick)) L[L.length - 1] = A.pick;
    L.sort((a, b) => a.along - b.along);
    $('cmpTitle').textContent = 'To ' + D.name; $('cmpSub').textContent = `About ${nf(A.direct)} km. The side roads show the detour.`;
    $('road').innerHTML = `<div class="road">${L.map(s => { const m = maps(s), w = Math.min(64, Math.round(s.extra * 9)), t = m ? 'a' : 'div';
      return `<${t} class="stop${s === A.pick ? ' pick' : ''}"${m ? ` href="${m}"` : ''}><span>${nf(s.along, 1)}</span><span class="side"><svg width="${w}" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true"><path d="M0 0h1v1H0z"/></svg><span class="sign"><span class="name">${esc(label(s))}</span>${priceHtml(s.price)}<span class="small">${s.extra <= .3 ? 'No detour' : '+' + nf(s.extra, 1) + ' km'}</span><span class="small r">${eur(s.cost)} in total</span></span></span></${t}>`; }).join('')}<span class="endsign">${esc(D.name)}</span></div>`;
    return;
  }
  const n = A.list.filter(s => A.easy.cost - s.cost > .005).length;
  $('cmpTitle').textContent = n ? `${n} ${n > 1 ? 'stations beat' : 'station beats'} the nearest` : 'No station beats the nearest';
  $('cmpSub').textContent = 'Below the line, the lower price pays for the drive.';
  $('even').innerHTML = '<div class="chart" id="evenChart"></div>';
  even($('evenChart'), A, opt);
  $('list').innerHTML = A.list.slice(0, 20).map(s => { const m = maps(s), d = s.cost - A.pick.cost;
    return `<li><a ${m ? `href="${m}"` : ''}><span class="name">${esc(label(s))}</span>${priceHtml(s.price)}<span class="small">${nf(s.dist, 1)} km${s === A.easy ? ' · nearest' : ''}</span><span class="small r">${eur(s.cost)} in total${s === A.pick ? '' : `, ${d < 0 ? '−' : '+'}${eur(Math.abs(d))}`}</span></a></li>`; }).join('');
}
function even(host, A, o) {
  const W = host.clientWidth, H = 250, L = 44, R = 10, T = 12, B = 26, P = A.list, x1 = Math.max(5, o.reach), be = d => Core.breakEven(A.easy.cost, d, o);
  const lo = Math.min(...P.map(s => s.price), be(x1)) - .006, hi = Math.max(...P.map(s => s.price), be(0)) + .006;
  const X = d => L + d / x1 * (W - L - R), Y = p => T + (hi - p) / (hi - lo) * (H - T - B), line = Array.from({ length: 21 }, (_, i) => X(x1 * i / 20) + ' ' + Y(be(x1 * i / 20))).join('L');
  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Price against distance with the break-even line. The list below holds the same stations."><path class="worth" d="M${line}L${X(x1)} ${H - B}L${L} ${H - B}Z"/>` +
    ticks(lo, hi).map(v => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="0" y="${Y(v) + 4}">${nf(v, 2)}</text>`).join('') +
    ticks(0, x1).map(v => `<text x="${X(v)}" y="${H - 6}" text-anchor="${v === 0 ? 'start' : v >= x1 ? 'end' : 'middle'}">${nf(v, v % 1 ? 1 : 0)} km</text>`).join('') +
    P.filter(s => s !== A.pick).map(s => `<circle class="pt" r="4.5" cx="${X(s.dist)}" cy="${Y(s.price)}"/>`).join('') +
    `<path class="edge" d="M${line}"/><text class="wt" x="${L + 10}" y="${H - B - 12}">Worth the drive</text><circle class="me" r="8" cx="${X(A.pick.dist)}" cy="${Y(A.pick.price)}"/><g class="hv"></g></svg><div class="tip" hidden></div>`;
  const svg = host.firstChild, tip = host.lastChild, hv = svg.querySelector('.hv');
  svg.onpointermove = svg.onpointerdown = e => {
    const r = svg.getBoundingClientRect(), mx = e.clientX - r.left, my = e.clientY - r.top, s = P.reduce((a, b) => Math.hypot(X(b.dist) - mx, Y(b.price) - my) < Math.hypot(X(a.dist) - mx, Y(a.price) - my) ? b : a);
    hv.innerHTML = `<circle class="me" r="8" cx="${X(s.dist)}" cy="${Y(s.price)}"/>`; tip.textContent = `${s.brand || s.name} · €${nf(s.price, 3)} · ${nf(s.dist, 1)} km`; tip.hidden = false;
    tip.style.left = Math.max(0, Math.min(W - tip.offsetWidth, X(s.dist) - tip.offsetWidth / 2)) + 'px';
  };
  svg.onpointerleave = () => { hv.innerHTML = ''; tip.hidden = true; };
}
$('back').onclick = () => show('stations');
$('dest').onchange = e => {
  if (e.target.value === '+') { drawDest(); addPlace(); return; }
  set('dest', e.target.value); drawStations(); if (S.settings.key && feed && !covers(area(feed.pos))) refresh();
};

/* ---------- places ---------- */
let spot = null;
function addPlace() { spot = null; $('pName').value = $('pLink').value = $('pHint').textContent = ''; $('place').showModal(); }
$('placeClose').onclick = () => $('place').close(); $('addPlace').onclick = addPlace;
$('pHere').onclick = async () => { $('pHint').textContent = 'Finding your location…'; try { spot = await locate(); $('pLink').value = ''; $('pHint').textContent = 'Location taken.'; } catch (e) { $('pHint').textContent = e.message; } };
$('placeForm').onsubmit = async e => {
  e.preventDefault(); const name = $('pName').value.trim(), link = $('pLink').value.trim(), at = link ? Core.readPlace(link) : spot;
  if (!name) { $('pHint').textContent = 'Enter a name.'; return; }
  if (!at) { $('pHint').textContent = link ? 'No coordinates in this. Short map links hide them: open the link and copy the coordinates.' : 'Use your location, or paste coordinates.'; return; }
  const p = { id: 'p-' + Date.now(), name, lat: at.lat, lng: at.lng }; S.places = [...(S.places || []), p]; S.settings.dest = p.id;
  if (await save()) { $('place').close(); show('stations'); if (S.settings.key && (!feed || !covers(area(feed.pos)))) refresh(); }
};

/* ---------- log ---------- */
let onlyCheck = false;
const suspicious = f => f.gap || f.dateCheck || f.priceCheck;
function drawCars() {
  document.querySelectorAll('.carpick').forEach(e => {
    e.innerHTML = S.cars.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
    e.value = car().id; e.hidden = S.cars.length < 2;
  });
}
function drawLog() {
  const F = fills(), G = new Map(segs().map(s => [s.id, s])), last = F.at(-1);
  $('logTop').innerHTML = last ? `<div class="fig"><b>${nf(measured(), 1)} <small>L/100 km</small></b><span>last ${nf(5000)} km</span></div><div class="fig"><b>${nf(last.odo)} <small>km</small></b><span>on ${day(last.date)}</span></div>` : '';
  const odd = F.filter(suspicious).length, due = S.fills.length - S.settings.backedUp;
  if (!odd) onlyCheck = false;
  $('notice').innerHTML =
    (due >= 5 ? `<div class="note">${due} new fill-ups since your last backup.<button class="btn" id="nudge">Save a backup</button></div>` : '') +
    (odd ? `<div class="note">${odd} ${odd > 1 ? 'entries look' : 'entry looks'} wrong or incomplete. Tap one to correct it.<button class="btn plain" id="odd">${onlyCheck ? 'Show all entries' : 'Show only these'}</button></div>` : '');
  if ($('nudge')) $('nudge').onclick = backup;
  if ($('odd')) $('odd').onclick = () => { onlyCheck = !onlyCheck; drawLog(); };
  if (!F.length) { $('entries').innerHTML = '<p class="empty">No fill-ups yet. Tap "I refuelled" at the pump, or import your old records in Settings.</p>'; return; }
  let year = '', h = '';
  for (const f of F.filter(f => !onlyCheck || suspicious(f)).reverse()) {
    const y = new Date(f.date).getFullYear(); if (y !== year) { h += `<h2>${y}</h2>`; year = y; }
    const s = G.get(f.id), tags = [];
    if (s) tags.push(`<span>${nf(s.per100, 1)} L/100 km${s.n > 1 ? ` over ${s.n} fill-ups` : ''}</span>`);
    if (!f.full) tags.push('<span>Partial fill</span>');
    if (f.gap) tags.push('<span class="warn">Litres and distance don\'t match</span>');
    if (f.dateCheck) tags.push('<span class="warn">Check date</span>');
    if (f.priceCheck) tags.push('<span class="warn">Check price</span>');
    h += `<button class="entry" data-id="${esc(f.id)}"><span class="name">${esc(f.station || 'Station not noted')}</span><b class="r">${eur(f.total)}</b><span class="small">${day(f.date)} · ${nf(f.odo)} km</span><span class="small r">${nf(f.litres, 2)} L at ${nf(f.total / f.litres, 3)}</span><span class="flags">${tags.join('')}</span></button>`;
  }
  $('entries').innerHTML = h;
}
$('entries').onclick = e => { const b = e.target.closest('.entry'); if (b) edit(S.fills.find(f => f.id === b.dataset.id)); };

/* ---------- the refuel form ---------- */
let editing = null, odoShown = '';
const localTime = d => { const x = new Date(d); return new Date(x - x.getTimezoneOffset() * 6e4).toISOString().slice(0, 16); };
function edit(f) {
  editing = f;
  const v = (n, d) => n == null ? '' : n.toLocaleString(undefined, { useGrouping: false, maximumFractionDigits: d });
  $('fStation').value = f?.station || ''; $('fLitres').value = v(f?.litres, 3); $('fTotal').value = v(f?.total, 2);
  $('fOdo').value = odoShown = f ? v(Math.round(f.odo), 0) : ''; $('fOdo').placeholder = fills().at(-1) ? 'last: ' + nf(fills().at(-1).odo) : '';
  $('fDate').value = localTime(f?.date || Date.now()); $('fFull').checked = f ? f.full : true; $('fGap').checked = !!f?.gap;
  hint(); $('sheet').showModal(); $('sheet').scrollTop = 0;
}
function read() {
  const odo = editing && $('fOdo').value === odoShown ? editing.odo : Number($('fOdo').value.replace(/\D/g, ''));
  const d = new Date($('fDate').value);
  return { station: $('fStation').value.trim(), litres: Core.num($('fLitres').value), total: Core.num($('fTotal').value), odo, date: isNaN(d) ? null : d.toISOString(), full: $('fFull').checked, gap: $('fGap').checked };
}
function wrong(n) {
  if (!(n.litres > 0)) return 'Enter the litres.';
  if (!(n.total > 0)) return 'Enter the total you paid.';
  if (!(n.odo > 0)) return 'Enter the odometer reading.';
  if (!n.date) return 'Enter the date.';
  if (S.fills.some(f => f.car === car().id && f !== editing && f.odo === n.odo)) return 'There is already an entry with this odometer reading.';
  const last = fills().at(-1);
  if (!editing && last && n.odo < last.odo && n.date > last.date) return `The odometer is below your last entry (${nf(last.odo)} km).`;
  return '';
}
function hint(strict) {
  const n = read(), h = $('hint'), bad = wrong(n); h.className = strict && bad ? 'bad' : '';
  if (strict && bad) { h.textContent = bad; return false; }
  const p = n.total / n.litres, out = [];
  if (p > 0 && Number.isFinite(p)) out.push(`€${nf(p, 3)} per litre`);
  if (!bad) {
    const F = fills().filter(f => f !== editing), prev = F.filter(f => f.odo < n.odo).at(-1);
    if (prev) out.push(`${nf(n.odo - prev.odo)} km since the last one`);
    const seg = Core.segments([...F, { ...n, id: 'x' }], car().startOdo ?? undefined).find(s => s.id === 'x'), usual = measured();
    if (seg) {
      out.push(`${nf(seg.per100, 1)} L/100 km`);
      if (usual && seg.per100 < usual * .7) out.push('that is unusually low: partial fill, or a fill-up not logged?');
      if (usual && seg.per100 > usual * 1.4) out.push('that is unusually high: check litres and odometer');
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
  if (await save()) { $('sheet').close(); draw(); toast(editing ? 'Changes saved.' : 'Fill-up saved.'); } else S.fills = before;
};
$('del').onclick = async () => {
  const gone = editing; S.fills = S.fills.filter(f => f !== gone); await save(); $('sheet').close(); draw();
  toast('Entry deleted.', 'Undo', async () => { S.fills.push(gone); await save(); draw(); });
};
$('addLog').onclick = () => flow();


/* ---------- I refuelled: one question at a time ---------- */
let Q = null;
const inp = v => v.replace('.', decimal), decimal = (1.5).toLocaleString().replace(/\d/g, '') || '.';
function flow(suggested) {
  editing = null; Q = { step: 0, station: '', price: null, l: '', t: '', typed: false, on: 'l', odo: '', full: true, gap: false, date: localTime(Date.now()), near: [] };
  if (suggested && suggested.lat && suggested.dist < .5) Q.near = [{ name: label(suggested), price: suggested.price, sub: 'you are here' }];
  drawFlow(); $('flow').showModal(); findNear();
}
async function findNear() {
  if (!S.settings.key) return; const mine = Q;
  try {
    const pos = await locate(), cover = feed && feed.area && Core.km(pos.lat, pos.lng, feed.area.lat, feed.area.lng) < feed.area.rad - 3;
    if (!cover || Date.now() - feed.at > 6e5) await fetchPrices(pos);
    if (Q !== mine) return;
    Q.near = placed(pos).filter(s => s.dist < 3).slice(0, 4).map(s => ({ name: label(s), price: Number(s[S.settings.fuel]) || null, sub: s.dist < 1 ? nf(s.dist * 1000) + ' m away' : nf(s.dist, 1) + ' km away' }));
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
  $('step').textContent = `Question ${k + 1} of 3`; [...document.querySelectorAll('.prog i')].forEach((e, i) => e.classList.toggle('on', i <= k));
  $('q').textContent = ['Which station?', 'How many litres?', 'Odometer?'][k]; $('flowClose').textContent = k ? 'Back' : 'Cancel';
  if ($('keys').dataset.step !== String(k)) { $('keys').dataset.step = k;
    $('keys').innerHTML = k ? [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button data-k="${n}">${n}</button>`).join('') + (k === 1 ? `<button data-k="." aria-label="Decimal separator">${decimal}</button>` : '<span></span>') + '<button data-k="0">0</button><button data-k="<" aria-label="Delete"><svg viewBox="0 0 24 24"><path d="M9 5h11v14H9l-6-7zM12 9l5 6M17 9l-5 6"/></svg></button>' : ''; }
  $('next').textContent = ['Next: litres', 'Next: odometer', 'Save'][k]; $('next').disabled = false;
  if (k === 0) {
    const used = [...new Set(fills().map(f => f.station).filter(Boolean).reverse())].filter(n => !Q.near.some(x => x.name === n)).map(name => ({ name, sub: 'used before' }));
    const L = [...Q.near, ...used].slice(0, 5);
    B.innerHTML = L.map((s, i) => `<button class="pickst" data-i="${i}"><b>${esc(s.name)}</b><small>${esc(s.sub)}</small>${s.price ? priceHtml(s.price) : ''}</button>`).join('') + '<input id="qName" aria-label="Another station" placeholder="Another station" autocomplete="off">';
    $('qName').value = L.some(s => s.name === Q.station) ? '' : Q.station; $('qName').oninput = e => { Q.station = e.target.value.trim(); Q.price = null; };
    B.querySelectorAll('.pickst').forEach(b => { b.onclick = () => { const s = L[b.dataset.i]; Q.station = s.name; Q.price = s.price || null; Q.step = 1; sum(); drawFlow(); }; });
  } else if (k === 1) {
    const l = Core.num(Q.l), t = Core.num(Q.t), f = x => `class="big${Q.on === x ? '' : ' off'}" data-f="${x}" aria-pressed="${Q.on === x}"`;
    B.innerHTML = `<button ${f('l')}>${inp(Q.l) || '0'}<small>L</small></button><button ${f('t')}>€${inp(Q.t) || '0'}</button><p class="say">${l > 0 && t > 0 ? `€${nf(t / l, 3)} per litre. ` : ''}${Q.on === 'l' ? 'Tap the total to change it.' : 'Tap the litres to change them.'}</p>`;
    B.querySelectorAll('[data-f]').forEach(b => { b.onclick = () => { Q.on = b.dataset.f; Q.fresh = true; drawFlow(); }; });
    $('next').textContent = l > 0 && !(t > 0) ? 'Next: total' : 'Next: odometer'; $('next').disabled = !(l > 0);
  } else {
    const n = entry(), bad = Q.odo && wrong(n), j = Q.odo && !bad ? judge(n) : null, grow = last && n.odo < last.odo && Q.odo.length < String(Math.round(last.odo)).length;
    const say = !Q.odo || grow ? (last ? `Last time: ${nf(last.odo)} km` : 'As shown on your dashboard, in km.') : bad || [j.gone !== null && `${nf(j.gone)} km since the last fill-up`, j.per && `${nf(j.per, 1)} L/100 km`].filter(Boolean).join(' · ') + (j.low ? '. Unusually low. Did you forget to log a fill-up?' : j.high ? '. Unusually high. Check the litres and the odometer.' : '');
    B.innerHTML = `<div class="big odo">${Q.odo ? nf(n.odo) : '0'}</div><p class="say${!grow && (bad || j?.low || j?.high) ? ' bad' : ''}">${say}</p><label class="check"><input type="checkbox" id="qFull"><span>Filled to full</span></label>${j?.low || Q.gap ? '<label class="check"><input type="checkbox" id="qGap"><span>Yes, one is missing. Leave this stretch out of the average.</span></label>' : ''}<input type="datetime-local" id="qDate" aria-label="Date and time">`;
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
  if (await save()) { const j = segs().at(-1); $('flow').close(); show('log'); toast(`Saved.${j && n.full && !n.gap ? ` ${nf(j.per100, 1)} L/100 km.` : ''}`); } else S.fills = before;
};

/* ---------- stats ---------- */
const W4 = () => innerWidth > 360 ? 4 : 3;
function ticks(lo, hi, n = 4) {
  const raw = (hi - lo) / n || 1, p = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(m => m * p).find(s => s >= raw);
  const out = []; for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) out.push(Math.abs(v) < 1e-9 ? 0 : v); return out;
}
function chart(host, pts, o) {                 // pts: {x, y, tip}
  const W = host.clientWidth, H = 210, L = 38, R = 8, T = 14, B = 26;
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y), x0 = Math.min(...xs), x1 = Math.max(...xs);
  const y0 = Math.min(...ys, o.ref ?? Infinity), y1 = Math.max(...ys, o.ref ?? -Infinity), padY = (y1 - y0) * .1 || .5;
  const X = v => L + (v - x0) / (x1 - x0 || 1) * (W - L - R), Y = v => H - B - (v - y0 + padY) / (y1 - y0 + 2 * padY) * (H - T - B);
  const marks = pts.length <= 70 ? pts.map(p => p.odd ? `<circle class="odd" r="6" cx="${X(p.x)}" cy="${Y(p.y)}"/>` : `<circle class="dot" r="4" cx="${X(p.x)}" cy="${Y(p.y)}"/>`).join('') : '';
  const band = o.band ? `<rect class="normal" x="${L}" width="${W - L - R}" y="${Y(Math.min(o.band[1], y1 + padY))}" height="${Math.max(0, Y(Math.max(o.band[0], y0 - padY)) - Y(Math.min(o.band[1], y1 + padY)))}"/>` : '';
  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(o.aria)}">` + band +
    ticks(y0 - padY, y1 + padY).map(v => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="0" y="${Y(v) + 4}">${nf(v, o.dp)}</text>`).join('') +
    o.xt(x0, x1).map(t => `<text x="${X(t.v)}" y="${H - 5}" text-anchor="${X(t.v) > W - 30 ? 'end' : X(t.v) < 40 ? 'start' : 'middle'}">${esc(t.t)}</text>`).join('') +
    (o.ref ? `<line class="avg" x1="${L}" x2="${W - R}" y1="${Y(o.ref)}" y2="${Y(o.ref)}"/>` : '') +
    `<polyline class="ln" points="${pts.map(p => X(p.x) + ',' + Y(p.y)).join(' ')}"/>${marks}<g class="hv"></g></svg><div class="tip" hidden></div>`;
  const svg = host.firstChild, tip = host.lastChild, hv = svg.querySelector('.hv');
  svg.onpointermove = svg.onpointerdown = e => {
    const mx = e.clientX - svg.getBoundingClientRect().left, p = pts.reduce((a, b) => Math.abs(X(b.x) - mx) < Math.abs(X(a.x) - mx) ? b : a);
    hv.innerHTML = `<line class="hair" x1="${X(p.x)}" x2="${X(p.x)}" y1="${T}" y2="${H - B}"/><circle class="dot" r="6" cx="${X(p.x)}" cy="${Y(p.y)}"/>`;
    tip.textContent = p.tip; tip.hidden = false; tip.style.left = Math.max(0, Math.min(W - tip.offsetWidth, X(p.x) - tip.offsetWidth / 2)) + 'px';
  };
  svg.onpointerleave = () => { hv.innerHTML = ''; tip.hidden = true; };
}
function drawStats() {
  const F = fills(), G = segs();
  if (F.length < 2) { $('figures').innerHTML = ''; $('charts').innerHTML = '<p class="empty">Stats appear after your second fill-up.</p>'; return; }
  let d = 0, c = 0; for (let i = G.length - 1; i >= 0 && d < 5000; i--) { d += G[i].km; c += G[i].cost; }
  const N = Core.normal(G), end = G.at(-1), odd = s => N && (s.per100 < N.lo || s.per100 > N.hi), recent = G.slice(-20), nOdd = recent.filter(odd).length;
  const total = F.reduce((a, f) => a + f.total, 0), first = car().startOdo ?? F[0].odo;
  $('figures').innerHTML = [[nf(measured(), 1), 'L/100 km', `last ${nf(d)} km`], [eur(c / d * 100), '', 'fuel per 100 km'], [eur(total, 0), '', `${F.length} fill-ups`], [nf(F.at(-1).odo - first), 'km', 'recorded']]
    .map(([a, u, t]) => `<div class="fig"><b>${a} <small>${u}</small></b><span>${t}</span></div>`).join('');
  const dated = F.filter(f => !f.dateCheck && !f.priceCheck).sort((a, b) => a.date.localeCompare(b.date)), left = F.length - dated.length;
  const years = {}; let odo = first;
  for (const f of F) { const y = new Date(f.date).getFullYear(), r = years[y] ??= { km: 0, l: 0, e: 0 }; r.km += f.odo - odo; odo = f.odo; r.l += f.litres; r.e += f.total; }
  $('charts').innerHTML = `<h2>${!N ? 'Consumption' : odd(end) ? `Last tank: ${nf(end.per100, 1)} L/100 km, outside your normal range` : `Last tank: ${nf(end.per100, 1)} L/100 km, within your normal range`}</h2><p class="small">${N ? `Last ${N.n} full tanks. Shaded: average ± 2 SD, ${nf(N.lo, 1)} to ${nf(N.hi, 1)}.${nOdd ? ` Circled: ${nOdd} outside it.` : ''}` : 'Full tank to full tank, by odometer.'}</p><div class="chart" id="c1"></div>
    <h2>Price paid in € per litre</h2><p class="small">By date.${left ? ` ${left} ${left > 1 ? 'entries' : 'entry'} with a doubtful date or price left out.` : ''}</p><div class="chart" id="c2"></div>
    <h2>By year</h2><table><thead><tr><th>Year</th><th>km</th><th>Litres</th><th>Cost</th></tr></thead><tbody>${Object.keys(years).sort().reverse().map(y => `<tr><td>${y}</td><td>${nf(years[y].km)}</td><td>${nf(years[y].l)}</td><td>${eur(years[y].e, 0)}</td></tr>`).join('')}</tbody></table>`;
  if (G.length > 1) chart($('c1'), recent.map(s => ({ x: s.odo, y: s.per100, odd: odd(s), tip: `${nf(s.per100, 1)} L/100 km · ${nf(s.odo)} km` })), { dp: 1, ref: N ? N.mean : Core.average(G), band: N && [N.lo, N.hi], aria: 'Consumption over the odometer reading', xt: (a, b) => ticks(a, b, W4()).map(v => ({ v, t: nf(v) + ' km' })) });
  if (dated.length > 1) chart($('c2'), dated.map(f => ({ x: Date.parse(f.date), y: f.total / f.litres, tip: `€${nf(f.total / f.litres, 3)} · ${day(f.date)}` })), { dp: 2, aria: 'Price paid per litre over time', xt: (a, b) => [a, (a + b) / 2, b].map(v => ({ v, t: new Date(v).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) })) });
}

/* ---------- settings and files ---------- */
function drawSettings() {
  const o = S.settings, m = measured();
  $('minSave').value = nf(o.minSave, 2); $('version').textContent = `FuelOptimizer ${VERSION}, ${day(BUILT + 'T12:00')}`; drawPlaces();
  $('dataInfo').textContent = S.fills.length ? `${S.fills.length} fill-ups, ${S.cars.length} ${S.cars.length > 1 ? 'cars' : 'car'}, stored on this phone.` : 'No fill-ups stored yet.';
  $('key').value = o.key; $('fuel').value = o.fuel; $('carName').value = car().name; $('cons').value = o.cons ? nf(o.cons, 1) : ''; $('cons').placeholder = nf(consumption(), 1); $('rf').value = nf(o.road, 2);
  $('consInfo').textContent = m ? `Leave empty to use your measured value (${nf(m, 1)}, last ${nf(5000)} km).` : 'Without records the app assumes 6.0. It switches to your measured value once you have two full tanks.';
}
const drawPlaces = () => { $('places').innerHTML = (S.places || []).map(p => `<div class="prow"><span>${esc(p.name)}</span><button data-p="${esc(p.id)}">Remove</button></div>`).join('') || '<p class="small">No places yet.</p>'; };
$('places').onclick = async e => { const b = e.target.closest('button'); if (!b) return; const old = S.places, d = S.settings.dest; S.places = old.filter(p => p.id !== b.dataset.p); if (d === b.dataset.p) S.settings.dest = ''; await save(); drawPlaces(); toast('Place removed.', 'Undo', async () => { S.places = old; S.settings.dest = d; await save(); draw(); }); };
const set = (k, v) => { S.settings[k] = v; save(); };
$('key').onchange = e => { const k = e.target.value.trim(); if (k === S.settings.key) return; if (k && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(k)) { toast('That does not look like a complete API key.'); return; } feed = null; set('key', k); if (k) { toast('Key saved on this phone.'); refresh(); } };
$('fuel').onchange = e => { set('fuel', e.target.value); };
$('carName').onchange = e => { const n = e.target.value.trim(); if (n) { car().name = n; save(); draw(); } };
$('cons').onchange = e => { const n = Core.num(e.target.value); set('cons', n > 1 && n < 40 ? n : null); drawSettings(); };
$('rf').onchange = e => { const n = Core.num(e.target.value); set('road', n >= 1 && n <= 3 ? n : 1.3); drawSettings(); };
$('minSave').onchange = e => { const n = Core.num(e.target.value); set('minSave', n >= 0 && n <= 50 ? n : 1); drawSettings(); };
$('litres').oninput = e => { S.settings.litres = +e.target.value; drawCompare(); }; $('litres').onchange = save;
$('rad').onchange = e => { set('rad', +e.target.value); drawCompare(); };
$('brand').onchange = e => { set('brand', e.target.value); drawCompare(); };
$('refresh').onclick = () => refresh(true);
document.querySelectorAll('.carpick').forEach(e => { e.onchange = () => { S.settings.car = e.target?.value ?? e.value; S.settings.litres = null; save(); draw(); }; });

$('file').onchange = async e => {
  const file = e.target.files[0]; e.target.value = ''; if (!file) return;
  const old = structuredClone(S);
  try {
    if (file.size > 2e7) throw new Error('This file is too large to be a fuel log.');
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
    draw(); if (add.length) show('log');
    toast(add.length ? `${add.length} fill-ups imported.${r.dropped ? ` ${r.dropped} unusable left out.` : ''}` : 'Nothing new in this file.');
  } catch (x) { S = old; draw(); toast('Import failed: ' + (x instanceof SyntaxError || x.name === 'InvalidCharacterError' ? 'this file format is not supported.' : x.message)); }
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
$('wipe').onclick = async () => { if (await ask(`Delete all ${S.fills.length} fill-ups, your places, settings and the API key from this phone? This cannot be undone.`, 'Delete')) { S = fresh(); feed = null; await put('feed', null); await save(); draw(); toast('Everything deleted.'); } };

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
addEventListener('resize', () => { if (tab === 'stats') drawStats(); if (tab === 'compare') drawCompare(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && tab === 'stations' && S.settings.key && (!feed || Date.now() - feed.at > 3e5)) refresh(); });

(async () => {
  try {
    db = await open(); const s = await get('state'); if (s) S = { places: [], ...s, settings: { ...fresh().settings, ...s.settings } };
    feed = await get('feed') || null; navigator.storage?.persist?.();
  } catch { toast('This browser blocks storage, so nothing can be saved here.'); }
  show('stations'); refresh();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
}
