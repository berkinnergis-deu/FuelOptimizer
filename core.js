/* FuelOptimizer – calculations and file reading. No screen code in here,
   so every number the app shows can be tested on its own. */
const Core = (() => {
  const median = a => {
    if (!a.length) return NaN;
    const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const byOdo = (a, b) => a.odo - b.odo || a.date.localeCompare(b.date);

  /* ---------- numbers typed on a German or English keyboard ---------- */
  function num(v) {
    if (typeof v === 'number') return v;
    let s = String(v ?? '').replace(/[^\d.,-]/g, '');
    if (!s) return NaN;
    const c = s.lastIndexOf(','), d = s.lastIndexOf('.');
    if (c > -1 && d > -1) s = c > d ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if (c > -1) s = s.replace(',', '.');
    return Number(s);
  }

  /* odometer: 116.864 and 116,864 both mean 116864 */
  const odoNum = v => { const s = String(v ?? '').replace(/[^\d.,]/g, ''); return /^\d{1,3}([.,]\d{3})+$/.test(s) ? Number(s.replace(/[.,]/g, '')) : num(s); };

  /* ---------- distance and true cost ---------- */
  function km(aLat, aLng, bLat, bLng) {
    const r = Math.PI / 180, dLat = (bLat - aLat) * r, dLng = (bLng - aLng) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * r) * Math.cos(bLat * r) * Math.sin(dLng / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(h));
  }

  /* True cost = fuel you buy + fuel you burn for the extra driving.
     No destination: extra = there and back. With one: extra = only the detour.
     Distances are straight lines stretched by roadFactor.
     pick = the easy station (nearest, or on the way) unless another one saves
     at least minSave euros after the drive is paid for. */
  function advise(stations, o) {
    const rf = o.roadFactor, D = o.dest, direct = D ? (o.me ? km(o.me.lat, o.me.lng, D.lat, D.lng) * rf : 10) : 0;
    const list = [];
    for (const s of stations) {
      const price = Number(s[o.fuel]);
      if (!s.isOpen || !(price > 0)) continue;
      let extra = s.dist * rf * 2, along = 0;
      if (D && s.sample) { extra = s.sample[0]; along = s.sample[1]; }
      else if (D) {
        extra = Math.max(0, (s.dist + km(s.lat, s.lng, D.lat, D.lng)) * rf - direct);
        const c = Math.cos(o.me.lat * Math.PI / 180), dx = (D.lng - o.me.lng) * c, dy = D.lat - o.me.lat;
        const t = ((s.lng - o.me.lng) * c * dx + (s.lat - o.me.lat) * dy) / (dx * dx + dy * dy || 1);
        along = Math.min(1, Math.max(0, t)) * direct;
      }
      if (extra > (D ? o.reach : o.reach * rf * 2) + 1e-9) continue;
      const drive = extra * o.consumption / 100 * price;
      list.push({ ...s, price, extra, along, drive, cost: price * o.litres + drive });
    }
    if (!list.length) return null;
    const min = (a, f) => a.reduce((x, y) => (f(y) < f(x) ? y : x));
    list.sort((a, b) => a.cost - b.cost);
    const onWay = D ? list.filter(s => s.extra <= 1) : [];
    const easy = D ? (onWay.length ? onWay[0] : min(list, s => s.extra)) : min(list, s => s.dist);
    const best = list[0], pick = easy.cost - best.cost >= o.minSave ? best : easy;
    const lowest = min(list, s => s.price * 1e6 + s.cost);
    return { list, easy, best, pick, lowest, direct, worth: pick !== easy, saves: easy.cost - pick.cost };
  }
  /* highest price at which a station dist km away still matches a given total cost */
  const breakEven = (cost, dist, o) => cost / (o.litres + dist * o.roadFactor * 2 * o.consumption / 100);

  /* a place from coordinates or a long Apple/Google/OpenStreetMap link */
  function readPlace(text) {
    let t = String(text || '').trim(); try { t = decodeURIComponent(t); } catch { /* keep as typed */ }
    const n = '(-?\\d{1,3}\\.\\d+)';
    const m = t.match(new RegExp('!3d' + n + '!4d' + n)) || t.match(new RegExp('(?:coordinate|daddr|destination|ll|q)=' + n + ',\\s*\\+?' + n))
      || t.match(new RegExp('@' + n + ',' + n)) || t.match(new RegExp('#map=\\d+/' + n + '/' + n)) || t.match(new RegExp('^\\(?' + n + '\\s*°?\\s*N?\\s*[,; ]\\s*' + n));
    if (!m) return null;
    const p = { lat: Number(m[1]), lng: Number(m[2]) };
    return Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180 ? p : null;
  }

  /* normal range of the last fill-ups: average ± 2 standard deviations */
  function normal(segs, n = 20) {
    const y = segs.slice(-n).map(s => s.per100); if (y.length < 5) return null;
    const mean = y.reduce((a, b) => a + b, 0) / y.length, sd = Math.sqrt(y.reduce((a, b) => a + (b - mean) ** 2, 0) / (y.length - 1));
    return { n: y.length, mean, lo: mean - 2 * sd, hi: mean + 2 * sd };
  }

  /* ---------- consumption: full tank to full tank ---------- */
  function segments(fills, startOdo) {
    const out = [];
    let from = Number.isFinite(startOdo) ? startOdo : null, litres = 0, cost = 0, n = 0;
    for (const f of [...fills].sort(byOdo)) {
      if (f.gap) from = null;               // something is missing before this one
      litres += f.litres; cost += f.total; n++;
      if (!f.full) continue;                // partial fill: carry on to the next full tank
      if (from !== null && f.odo > from) {
        const d = f.odo - from;
        out.push({ id: f.id, date: f.date, odo: f.odo, km: d, litres, cost, n, per100: litres / d * 100 });
      }
      from = f.odo; litres = 0; cost = 0; n = 0;
    }
    return out;
  }
  function average(segs, lastKm = Infinity) {
    let d = 0, l = 0;
    for (let i = segs.length - 1; i >= 0 && d < lastKm; i--) { d += segs[i].km; l += segs[i].litres; }
    return d ? l / d * 100 : NaN;
  }

  /* ---------- old records don't say "full" or "partial": work it out ----------
     Finds the grouping of fill-ups whose litres per 100 km fit the car's usual
     value best. A fill-up that fits no grouping is marked as a gap. */
  function classify(fills, startOdo) {
    const F = [...fills].sort(byOdo), n = F.length;
    if (!n) return F;
    const prev = i => (i ? F[i - 1].odo : startOdo);
    const raw = F.map((f, i) => f.litres / (f.odo - prev(i)) * 100).filter(x => x > 0 && Number.isFinite(x));
    const usual = median(raw);
    const best = Array(n + 1).fill(Infinity), from = Array(n + 1), gap = Array(n + 1);
    best[0] = 0;
    for (let j = 1; j <= n; j++) {
      let l = 0;
      for (let i = j; i >= 1 && j - i < 7; i--) {
        l += F[i - 1].litres;
        const x = Math.log(l / (F[j - 1].odo - prev(i - 1)) * 100 / usual);
        if (Math.abs(x) < 0.22) {
          const c = best[i - 1] + (x / 0.15) ** 2 + 2 * (j - i);
          if (c < best[j]) { best[j] = c; from[j] = i; gap[j] = false; }
        }
        if (i === j && best[i - 1] + 5 < best[j]) { best[j] = best[i - 1] + 5; from[j] = i; gap[j] = true; }
      }
    }
    F.forEach(f => { f.full = false; f.gap = false; });
    for (let j = n; j > 0; j = from[j] - 1) { F[j - 1].full = true; F[j - 1].gap = gap[j]; }
    return F;
  }

  /* records whose date or price can't be right */
  function flag(F) {
    F.forEach((f, i) => {
      const t = Date.parse(f.date);
      f.dateCheck = [F[i - 1], F[i + 1]].some(o =>
        o && Math.abs(Date.parse(o.date) - t) < 6e5 && Math.abs(o.odo - f.odo) > 50);
      const near = F.slice(Math.max(0, i - 3), i + 4).filter(o => o !== f).map(o => o.total / o.litres);
      f.priceCheck = near.length > 2 && Math.abs(f.total / f.litres / median(near) - 1) > 0.25;
    });
    return F;
  }

  /* ---------- reading files ---------- */
  const utf8 = bin => new TextDecoder().decode(Uint8Array.from(bin, c => c.charCodeAt(0)));

  function readMtbkp(text) {                 // base64 written back to front
    const r = [...text.trim()].reverse().join('');
    const d = JSON.parse(utf8(atob(r.replace(/=+$/, ''))));
    if (!Array.isArray(d.cars)) throw new Error('No cars found in this backup.');
    const cars = [], fills = [];
    let dropped = 0;
    for (const c of d.cars) {
      const id = 'mt-' + Date.parse(c.timestamp);
      cars.push({ id, name: String(c.name), startOdo: Number(c.startKilometrage) });
      const own = [];
      for (const r of c.refills || []) {
        if (!(r.fuelAmount >= 1) || !(r.costs > 0)) { dropped++; continue; }   // test entries
        own.push({
          id: id + '-' + r.timestampLong, car: id, date: new Date(r.timestampLong).toISOString(),
          odo: Number(r.kilometrage), litres: Number(r.fuelAmount), total: Number(r.costs),
          station: String(r.stationName || '').trim()
        });
      }
      fills.push(...flag(classify(own, Number(c.startKilometrage))));
    }
    return { cars, fills, dropped };
  }

  const COLS = {
    date: /^(date|datum|tarih|zeit)/, odo: /^(odo|km|kilomet|mileage)/, litres: /^(lit|liter|menge|amount|volume)/,
    total: /^(total|cost|betrag|kosten|gesamt|sum|tutar)/, station: /^(station|tankstelle|istasyon)/,
    full: /^(full|voll)/, gap: /^(gap|missed)/
  };
  function parseDate(s) {
    s = String(s).trim();
    const g = s.match(/^(\d{1,2})[.\/](\d{1,2})[.\/](\d{4})(?:[ ,T]+(\d{1,2}):(\d{2}))?/);
    const d = g ? new Date(+g[3], g[2] - 1, +g[1], +(g[4] || 12), +(g[5] || 0))
      : new Date(/^\d{4}-\d\d-\d\d$/.test(s) ? s + 'T12:00' : s);
    return isNaN(d) ? null : d.toISOString();
  }
  function csvRow(line, sep) {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) { if (c === '"') { if (line[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; }
      else if (c === '"') q = true;
      else if (c === sep) { out.push(cur); cur = ''; }
      else cur += c;
    }
    return [...out, cur].map(x => x.trim());
  }
  function readCsv(text, car) {
    const lines = text.replace(/^\ufeff/, '').split(/\r?\n/).filter(l => l.trim());
    const sep = [';', '\t', ','].reduce((a, b) => (lines[0].split(b).length > lines[0].split(a).length ? b : a));
    const head = csvRow(lines[0], sep).map(h => h.toLowerCase()), at = {};
    for (const k in COLS) { const i = head.findIndex(h => COLS[k].test(h)); if (i > -1) at[k] = i; }
    for (const k of ['date', 'odo', 'litres', 'total'])
      if (!(k in at)) throw new Error('The file needs columns for date, odometer, litres and total.');
    const yes = v => /^(1|yes|ja|true|x|full|voll)$/i.test(v || '');
    let dropped = 0; const fills = [];
    for (const l of lines.slice(1)) {
      const c = csvRow(l, sep), date = parseDate(c[at.date]);
      const f = { car: car.id, date, odo: odoNum(c[at.odo]), litres: num(c[at.litres]), total: num(c[at.total]), station: c[at.station] || '' };
      if (!date || !(f.odo > 0) || !(f.litres > 0) || !(f.total > 0)) { dropped++; continue; }
      f.id = 'csv-' + car.id + '-' + f.odo + '-' + f.litres;
      if ('full' in at) { f.full = yes(c[at.full]); f.gap = yes(c[at.gap]); }
      fills.push(f);
    }
    fills.sort(byOdo);
    if (!('full' in at)) classify(fills, car.startOdo ?? undefined);
    return { cars: [], fills: flag(fills), dropped };
  }
  function toCsv(fills, cars) {
    const name = Object.fromEntries(cars.map(c => [c.id, c.name]));
    const q = v => '"' + String(v ?? '').replace(/^([=+@-])/, "'$1").replace(/"/g, '""') + '"';
    return ['Date;Odometer;Litres;Total;Station;Full;Gap;Car', ...[...fills].sort((a, b) => a.date.localeCompare(b.date))
      .map(f => [f.date, f.odo, f.litres, f.total, q(f.station), f.full ? 1 : 0, f.gap ? 1 : 0, q(name[f.car])].join(';'))].join('\n');
  }

  function readFile(text, car) {
    const t = text.trim();
    if (t[0] === '{') {
      const d = JSON.parse(t);
      if (d.app !== 'fueloptimizer') throw new Error('This is not a FuelOptimizer backup.');
      return { cars: d.cars, fills: d.fills, places: d.places || [], settings: d.settings, dropped: 0, backup: true };
    }
    if (/^[A-Za-z0-9+/=\s]+$/.test(t)) return readMtbkp(t);
    return readCsv(t, car);
  }

  return { median, num, km, advise, breakEven, readPlace, normal, segments, average, classify, flag, readMtbkp, readCsv, toCsv, readFile, parseDate, byOdo };
})();
if (typeof module !== 'undefined') module.exports = Core;
