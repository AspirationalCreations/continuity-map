/* BUILDINGS UNDER A VIADUCT (2026-12-24): what stands under a raised street, freeway or railroad (a cafe under Park Avenue's ramp, the
   market under the railroad on Park Avenue, shops in an elevated line's arches) must not come up through its deck. The page draws the
   decks at worked-out heights (tools/slice_levels.js; a railroad's bridge 5.5 m up, 30 m of ramp at its ends), the map gives the building's height, often the
   viaduct's own, read by a survey from above. The rule, for every region: of a building at most TALL high and not itself a part of the line (a
   station, a platform's roof, a bridge's own towers), two fifths and more of whose outline lie under open decks: its top at most 0.15 m under the lowest
   deck over it, flat, one floor. The same for a small stop on the line (a station under STOP m2: a great train hall stays) and for whatever up to MASS high lies under a deck by
   WHOLE of its outline (a bridge's anchorage: the deck would run into it). Where less than LOW is left (the end of a ramp), the building is not drawn. A taller building stands OVER the road (the
   hospitals over the East River's drive): untouched. In: an area's roads and seeds (tools/slice_tiles.js); the seeds come back changed. */
'use strict';
const TALL = 14, MASS = 45, LOW = 2.4, SHARE = 0.4, WHOLE = 0.9, ROADHW8 = { trunk: 1, primary: 1, secondary: 1 }, NOT = /^(bridge_structure|bridge|train_station|transportation|roof|hangar)$/, STOP = 1500;
const geo = g => typeof g === 'string' ? JSON.parse(g) : g;
const lines = g => { g = geo(g); return !g ? [] : g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []; };
/* a road's asphalt to one side of its line and its edge, as the page's (ui/ui_map_slice.js fwys, stF) */
const half = r => r.class === 'motorway' ? (!r.ow ? 5.5 : r.ow & 2 ? 4 : 7.5) + 0.5 : (r.ow ? 2 : ROADHW8[r.class] ? 4 : 2) * 1.7 + 1;
const inside = (R, x, y) => { let c = false; for (let i = 0, j = R.length - 1; i < R.length; j = i++) { const a = R[i], b = R[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };

function under(seeds, roads) {
  const D = [], CELL = 64; let KX = 0, G = new Map(); const KY = 110574;
  const EN = new Map(), key = c => c[0].toFixed(6) + ',' + c[1].toFixed(6);   /* (a railroad's bridge comes down only where no other piece of it goes on: slice_tiles.js joins them) */
  roads.forEach(r => { if (r.class === 'rail' && r.brunnel === 'bridge') lines(r.geom).forEach(l => [l[0], l[l.length - 1]].forEach(c => EN.set(key(c), (EN.get(key(c)) || 0) + 1))); });
  roads.forEach(r => {
    const rail = r.class === 'rail' && r.brunnel === 'bridge', z = r.zp && r.z != null && (r.z & 1) ? r.z : null; if (!rail && z == null) return;
    const z0 = z == null ? 0 : ((z >> 7) - 20) / 2, z1 = z == null ? 0 : ((z >> 1 & 63) - 20) / 2; if (!rail && !(z0 > 0.3 || z1 > 0.3)) return;
    lines(r.geom).forEach(l => {
      if (!KX) KX = 111320 * Math.cos(l[0][1] * Math.PI / 180);
      const P = l.map(c => [c[0] * KX, c[1] * KY]), S = [0]; for (let i = 1; i < P.length; i++) S.push(S[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]));
      const L = S[S.length - 1]; if (!(L > 0)) return;
      const e0 = EN.get(key(l[0])) > 1, e1 = EN.get(key(l[l.length - 1])) > 1;
      const at = rail ? (s => { const rp = e0 || e1 ? Math.min(30, L) : Math.min(30, L / 2); return 5.5 * Math.min(1, e0 ? 1 : s / rp, e1 ? 1 : (L - s) / rp) - 1.2; }) : (s => z0 + (z1 - z0) * s / L - 1.3), w = rail ? 2.6 : half(r);
      for (let i = 0; i + 1 < P.length; i++) {
        const k = D.push([P[i], P[i + 1], S[i], at, w]) - 1;
        for (let x = Math.floor((Math.min(P[i][0], P[i + 1][0]) - w) / CELL); x <= (Math.max(P[i][0], P[i + 1][0]) + w) / CELL; x++) for (let y = Math.floor((Math.min(P[i][1], P[i + 1][1]) - w) / CELL); y <= (Math.max(P[i][1], P[i + 1][1]) + w) / CELL; y++) { const q = x + ',' + y; if (!G.has(q)) G.set(q, []); G.get(q).push(k); }
      }
    });
  });
  const res = { capped: 0, gone: 0, list: [] }; if (!D.length) return Object.assign(res, { seeds });
  /* the lowest deck's underside over a point, or null */
  const deck = (x, y) => {
    let best = null; (G.get(Math.floor(x / CELL) + ',' + Math.floor(y / CELL)) || []).forEach(k => {
      const [a, b, s, at, w] = D[k], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy); if (!l) return;
      const t = ((x - a[0]) * dx + (y - a[1]) * dy) / l; if (t < 0 || t > l || Math.abs((x - a[0]) * dy - (y - a[1]) * dx) / l > w) return;
      const z = at(s + t); if (best === null || z < best) best = z;
    }); return best;
  };
  const out = seeds.filter(s => {
    const own = NOT.test(s.class || '') && !(s.class === 'train_station' && s.area < STOP), some = !own && !(s.height > TALL) && !(!(s.height > 0) && s.floors > 4);
    if (s.height > MASS || !G.has(Math.floor(s.lon * KX / CELL) + ',' + Math.floor(s.lat * KY / CELL))) return true;
    /* its outline, or its seed's rectangle, sampled 12 by 12 */
    let R; const g = s.foot && geo(s.foot);
    if (g) R = (g.type === 'Polygon' ? g.coordinates[0] : g.coordinates.map(p => p[0]).sort((a, b) => b.length - a.length)[0]).map(c => [c[0] * KX, c[1] * KY]);
    else { const w = Math.sqrt(s.area || 60) / 2, k = Math.sqrt(s.wid > 0 && s.len > 0 ? s.len / s.wid : 1), t = (s.ang || 0) * Math.PI / 180, c = Math.cos(t), n = Math.sin(t), x = s.lon * KX, y = s.lat * KY; R = [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(q => { const u = q[0] * w * k, v = q[1] * w / k; return [x + u * c - v * n, y + u * n + v * c]; }); }
    let x0 = 1e18, y0 = 1e18, x1 = -1e18, y1 = -1e18, n = 0, m = 0, low = 1e9; R.forEach(c => { x0 = Math.min(x0, c[0]); x1 = Math.max(x1, c[0]); y0 = Math.min(y0, c[1]); y1 = Math.max(y1, c[1]); });
    for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) { const x = x0 + (x1 - x0) * (i + 0.5) / 12, y = y0 + (y1 - y0) * (j + 0.5) / 12; if (!inside(R, x, y)) continue; n++; const z = deck(x, y); if (z !== null) { m++; low = Math.min(low, z); } }
    if (!n || m / n < (some ? SHARE : WHOLE)) return true;
    const cap = low - 0.15, was = s.height; if (cap < LOW) { res.gone++; res.list.push([s.g, +s.lon.toFixed(5), +s.lat.toFixed(5), was, 0, s.name || '']); return false; }
    if (s.height > 0 && s.height <= cap) return true;
    s.height = Math.round(cap * 10) / 10; s.floors = 1; s.rs = 'flat'; s.rh = null; s.roof = 1; res.capped++; res.list.push([s.g, +s.lon.toFixed(5), +s.lat.toFixed(5), was, s.height, s.name || '']); return true;
  });
  return Object.assign(res, { seeds: out });
}
module.exports = { under };
if (require.main === module) {   /* node tools/slice_under.js <area's out folder>: what the rule would change */
  const fs = require('fs'), rd = f => fs.readFileSync(process.argv[2] + '/' + f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)), r = under(rd('seeds.ndjson'), rd('roads.ndjson'));
  r.list.forEach(q => console.log(q.join(' '))); console.log('capped ' + r.capped + ', not drawn ' + r.gone + ' of ' + (r.seeds.length + r.gone));
}
