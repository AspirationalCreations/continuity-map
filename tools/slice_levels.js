#!/usr/bin/env node
/* THE FREEWAYS' LEVELS (2026-12-23, after stage 11): which stretch of a freeway lies in a cut below the streets, which on a viaduct
   over them. The map says only which stretch of a road is a bridge (Overture's road_flags), never a height, so the heights
   here are WORKED OUT, not measured:
   - a street on a bridge over a freeway, with a crossing of its own within 90 m of the freeway: the houses stand at the
     street's level, so the freeway goes down (6 m); with no crossing near (an overpass in the fields, its street on a bank
     of its own) nothing is changed;
   - a freeway on a bridge over a street or a railroad: the freeway goes up (6 m);
   - of two freeways the one on the bridge is kept 6 m above the other;
   - a freeway comes back to the ground at 5% (a ramp 8%); where a ramp meets a street, and over the water, it is at
     the ground; between two crossings less than 700 m apart the main line stays down (or up); a tunnel's mouth is 6.5 m down.
     A crossing that these slopes cannot reach is left flat, as before.
   In: <out>/levels.ndjson (05_roads.sql: the freeways whole, and every road and railroad that meets one), roads.ndjson, water.ndjson.
   Out: roads.ndjson again: a freeway's row that changes level says `nz` (the last zoom takes its pieces instead), each piece a row
   with `zp` and, off the ground, `z`: ((2 z0 + 20) * 64 + (2 z1 + 20)) * 2 + (1: a bridge, open below); z0, z1 m at its two ends, straight between.
   Pieces end at the zoom 14 tiles' edges, so a tile holds whole pieces (but for its buffer).
   THE STREETS (the same evening; levels_st.ndjson): the same for the underpasses and viaducts of ordinary streets, by the flags alone, in every region:
   - a street's stretch flagged as a tunnel under another street goes 5.5 m down, whole (a tunnel under a park or a building stays as it was);
   - under a street's bridge the lower street goes down where the upper one has a junction of its own within 90 m along it, on the land (none within 40 m of water);
     where it cannot, or no junction is near, the upper one goes up if its bridge is 80 m long or more;
   - at 8% at the most, and level at every junction and 10 m from it, where a freeway crosses, over the water and where the map ends: a street whose
     junctions lie too near stays flat; two dips 120 m apart or less are one;
   - its level stretches stay ordinary streets with their share of the address ranges.
   MEASURED (2026-12-26, tools/slice/levels_measured.json): a street with a row there takes the heights of a laser scan instead (the ramps at the Queensboro
   Bridge's end in Queens, which meet one another in the air). Over 21.5 m a piece's `z` says + 8192: both its heights 16 m more than they read.
     node tools/slice_levels.js <area's out folder>                   Run twice, it changes nothing the second time. */
'use strict';
const fs = require('fs'), path = require('path');
const STEP = 12, NEARX = 90, Z = 14, LAND = 40, LONG = 80, CARS = ['trunk', 'primary', 'secondary', 'tertiary', 'minor'];
const read = f => fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const linesOf = g => { g = typeof g === 'string' ? JSON.parse(g) : g; return !g ? [] : g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : g.type === 'GeometryCollection' ? g.geometries.filter(x => x.type === 'LineString').map(x => x.coordinates) : []; };
const key = c => Math.round(c[0] * 1e7) + ',' + Math.round(c[1] * 1e7);

function levels(LV, roads, water, ST) {   /* (ST: the ordinary streets, the freeways only as what they cross) */
  const H = ST ? 5.5 : 6, MIN = ST ? 4.4 : 4.7, SM = ST ? 0.08 : 0.05, SL = 0.08, HOLD = ST ? 60 : 350;
  const M = LV.filter(r => (r.c === 'motorway') === !ST), O = LV.filter(r => (r.c === 'motorway') === !!ST);
  if (!M.length || !M.some(r => r.fl && r.fl.length) && !O.some(r => r.fl && r.fl.length)) return null;
  const lat0 = linesOf(M[0].geom)[0][0][1], KX = 111320 * Math.cos(lat0 * Math.PI / 180), KY = 110574;
  const D = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY);
  /* flags: [[value, from, to], …] over a line's length */
  const on = (r, v, f) => (r.fl || []).some(q => q[0] === v && f >= q[1] - 1e-9 && f <= q[2] + 1e-9);
  const prep = r => { const c = linesOf(r.geom)[0], s = [0]; for (let i = 1; i < c.length; i++) s.push(s[i - 1] + D(c[i - 1], c[i])); return Object.assign(r, { co: c, s, len: s[s.length - 1] }); };
  M.forEach(prep); O.forEach(prep);
  /* the nodes: every vertex, and one each 12 m at most between them */
  const N = [], AT = new Map(), node = c => { const k = key(c); let i = AT.get(k); if (i === undefined) { i = N.length; AT.set(k, i); N.push({ c, e: [], main: false }); } return i; };
  M.forEach(r => {
    r.n = []; const main = ST || !r.link;
    r.co.forEach((c, i) => {
      if (i) { const a = r.co[i - 1], d = r.s[i] - r.s[i - 1], k = Math.max(1, Math.ceil(d / STEP)); for (let j = 1; j < k; j++) r.n.push([N.push({ c: [a[0] + (c[0] - a[0]) * j / k, a[1] + (c[1] - a[1]) * j / k], e: [], main }) - 1, r.s[i - 1] + d * j / k]); }
      const q = node(c); if (main) N[q].main = true; r.n.push([q, r.s[i]]);
    });
    for (let i = 1; i < r.n.length; i++) { const a = r.n[i - 1], b = r.n[i], d = b[1] - a[1]; N[a[0]].e.push([b[0], d * (main ? SM : SL), d, main]); N[b[0]].e.push([a[0], d * (main ? SM : SL), d, main]); }
  });
  const n = N.length, L = new Float64Array(n).fill(-1e9), U = new Float64Array(n).fill(1e9);
  /* a bound let out from a node along the network, a little less strict each meter (sg 1: at least v, -1: at most v) */
  const spread = (i, v, sg) => {
    const A = sg > 0 ? L : U, B = sg > 0 ? v : -v, get = j => sg > 0 ? A[j] : -A[j], set = (j, x) => { A[j] = sg > 0 ? x : -x; };
    if (get(i) >= B) return; set(i, B); const q = [i];
    while (q.length) { const j = q.shift(), x = get(j); N[j].e.forEach(e => { const y = x - e[1]; if (y > -12 && y > get(e[0]) + 1e-9) { set(e[0], y); q.push(e[0]); } }); }
  };
  const pin = (I, v, sg) => {   /* (every node of I or none; as much as the slopes allow, MIN at least) */
    let w = v; I.forEach(i => { w = sg > 0 ? Math.min(w, U[i]) : Math.max(w, L[i]); });
    if (Math.abs(w) < MIN || w * v < 0) return false; I.forEach(i => spread(i, w, sg)); return true;
  };
  const zOf = i => Math.max(L[i], Math.min(U[i], 0));
  const cnt = ST ? { sunk: 0, raised: 0, flat: 0, far: 0, water: 0 } : { sunk: 0, raised: 0, over: 0, flat: 0, far: 0 };
  /* (how many streets' ends meet at a point: 3 and more, a junction) */
  const DEG = new Map(); roads.forEach(r => { if (['motorway', 'rail', 'transit', 'ferry', 'path', 'service', 'track'].indexOf(r.class) >= 0 || r.brunnel) return; linesOf(r.geom).forEach(l => l.forEach((c, i) => { const k = key(c); DEG.set(k, (DEG.get(k) || 0) + (i === 0 || i === l.length - 1 ? 1 : 2)); })); });
  /* the ground: where a ramp meets a street (not a police crossover, a yard's gate: service lanes) */
  const SV = new Set(); O.forEach(r => { if (r.rail || r.c === 'service' || r.c === 'track') return; r.co.forEach(c => SV.add(key(c))); });
  if (ST) AT.forEach((i, k) => { if ((DEG.get(k) || 0) >= 3 || N[i].e.length < 2) SV.add(k); });
  SV.forEach(k => { const i = AT.get(k); if (i !== undefined) { spread(i, 0, 1); spread(i, 0, -1); N[i].fix = 1; } });
  /* (a street's: its corners' curbs and crosswalk, 10 m, on the level) */
  const reach = (src, far, fn) => { const d = new Map([[src, 0]]), q = [src]; while (q.length) { const j = q.shift(); N[j].e.forEach(e => { const y = d.get(j) + e[2]; if (y <= far && y < (d.has(e[0]) ? d.get(e[0]) : 1e9) - 1e-6) { d.set(e[0], y); q.push(e[0]); } }); } return fn ? [...d.keys()].some(fn) : [...d.keys()]; };
  if (ST) N.forEach((a, i) => { if (a.fix) reach(i, 10).forEach(j => { spread(j, 0, 1); spread(j, 0, -1); }); });
  /* the water: each bank and all between */
  const WP = []; water.forEach(w => { if (['river', 'canal', 'water', 'lake', 'ocean', 'stream'].indexOf(w.subtype || 'lake') < 0) return; const g = typeof w.geom === 'string' ? JSON.parse(w.geom) : w.geom; if (!g) return;
    (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []).forEach(p => { let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; p[0].forEach(c => { x0 = Math.min(x0, c[0]); x1 = Math.max(x1, c[0]); y0 = Math.min(y0, c[1]); y1 = Math.max(y1, c[1]); }); WP.push({ p, x0, y0, x1, y1 }); }); });
  const wet = c => WP.some(w => { if (c[0] < w.x0 || c[0] > w.x1 || c[1] < w.y0 || c[1] > w.y1) return false; let I = false; w.p.forEach(R => { for (let i = 0, j = R.length - 1; i < R.length; j = i++) if ((R[i][1] > c[1]) !== (R[j][1] > c[1]) && c[0] < (R[j][0] - R[i][0]) * (c[1] - R[i][1]) / (R[j][1] - R[i][1]) + R[i][0]) I = !I; }); return I; });
  M.forEach(r => r.n.forEach(q => { const i = q[0]; if (N[i].w === undefined) { N[i].w = wet(N[i].c); if (N[i].w && !on(r, 'is_tunnel', q[1] / r.len)) { spread(i, 0, 1); spread(i, 0, -1); } } }));
  /* the tunnels of 60 m and more (stage 05 takes them off the map): their mouths down */
  if (!ST) M.forEach(r => (r.fl || []).forEach(f => { if (f[0] !== 'is_tunnel' || (f[2] - f[1]) * r.len < 60) return; const I = r.n.filter(q => q[1] >= f[1] * r.len - 0.5 && q[1] <= f[2] * r.len + 0.5).map(q => q[0]); if (I.length) pin(I, -6.5, -1); }));
  /* the crossings, by a grid of 100 m cells */
  const G = new Map(), CELL = 100, cells = (a, b, fn) => { const x0 = Math.floor(Math.min(a[0], b[0]) * KX / CELL), x1 = Math.floor(Math.max(a[0], b[0]) * KX / CELL), y0 = Math.floor(Math.min(a[1], b[1]) * KY / CELL), y1 = Math.floor(Math.max(a[1], b[1]) * KY / CELL); for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) fn(x + ',' + y); };
  M.forEach((r, ri) => { for (let i = 0; i + 1 < r.co.length; i++) cells(r.co[i], r.co[i + 1], k => { const g = G.get(k); if (g) g.push([ri, i]); else G.set(k, [[ri, i]]); }); });
  const X = [], cross = (r, self) => {
    const seen = new Set();
    for (let i = 0; i + 1 < r.co.length; i++) cells(r.co[i], r.co[i + 1], k => (G.get(k) || []).forEach(([mi, j]) => {
      const id = i + '|' + mi + '|' + j; if (seen.has(id)) return; seen.add(id); const m = M[mi]; if (m === r || (self != null && mi <= self)) return;
      const a = r.co[i], b = r.co[i + 1], c = m.co[j], d = m.co[j + 1], ux = b[0] - a[0], uy = b[1] - a[1], vx = d[0] - c[0], vy = d[1] - c[1], den = ux * vy - uy * vx; if (!den) return;
      const t = ((c[0] - a[0]) * vy - (c[1] - a[1]) * vx) / den, s = ((c[0] - a[0]) * uy - (c[1] - a[1]) * ux) / den; if (t < 0 || t > 1 || s < 0 || s > 1) return;
      const p = [a[0] + ux * t, a[1] + uy * t]; if ([a, b].some(q => D(p, q) < 0.3 && [c, d].some(w => key(w) === key(q)))) return;   /* (they meet there: no crossing) */
      X.push({ r, sr: r.s[i] + (r.s[i + 1] - r.s[i]) * t, m, sm: m.s[j] + (m.s[j + 1] - m.s[j]) * s });
    }));
  };
  O.forEach(r => cross(r)); const nO = X.length; M.forEach((r, i) => cross(r, i));
  /* a street's own crossings: the points where three streets' ends or more meet */
  const JX = new Map(); DEG.forEach((v, k) => { if (v < 3) return; const p = k.split(',').map(q => q / 1e7), g = Math.floor(p[0] * KX / CELL) + ',' + Math.floor(p[1] * KY / CELL), a = JX.get(g); if (a) a.push(p); else JX.set(g, [p]); });
  const jNear = p => { const x = Math.floor(p[0] * KX / CELL), y = Math.floor(p[1] * KY / CELL); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) if ((JX.get((x + i) + ',' + (y + j)) || []).some(q => D(p, q) < NEARX)) return true; return false; };
  const about = (m, s, w) => { let I = m.n.filter(q => Math.abs(q[1] - s) <= w).map(q => q[0]); if (!I.length) { let b = m.n[0]; m.n.forEach(q => { if (Math.abs(q[1] - s) < Math.abs(b[1] - s)) b = q; }); I = [b[0]]; } return I; };
  const ptOf = (r, s) => { let i = 0; while (i < r.s.length - 2 && r.s[i + 1] < s) i++; const f = (s - r.s[i]) / ((r.s[i + 1] - r.s[i]) || 1); return [r.co[i][0] + (r.co[i + 1][0] - r.co[i][0]) * f, r.co[i][1] + (r.co[i + 1][1] - r.co[i][1]) * f]; };
  const core = { 1: [], '-1': [] };
  if (ST) {
    X.slice(0, nO).forEach(x => about(x.m, x.sm, 15).forEach(i => { spread(i, 0, 1); spread(i, 0, -1); }));   /* (a freeway: its own pass has taken the street as level) */
    const run = (r, v, s) => { let a = 1e9, b = -1e9; (r.fl || []).forEach(q => { if (q[0] === v && s >= q[1] * r.len - 1e-6 && s <= q[2] * r.len + 1e-6) { a = Math.min(a, q[1] * r.len); b = Math.max(b, q[2] * r.len); } }); return b > a ? [a, b] : null; };
    const dry = p => ![[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [0.7, 0.7], [-0.7, 0.7], [0.7, -0.7], [-0.7, -0.7]].some(d => wet([p[0] + d[0] * LAND / KX, p[1] + d[1] * LAND / KY]));
    /* (a bridge that goes on over the water: it has its own deck) */
    const BR = new Set(); M.forEach(r => r.n.forEach(q => { if (on(r, 'is_bridge', q[1] / r.len)) BR.add(q[0]); }));
    const river = i => { const d = new Set([i]), q = [i]; while (q.length && d.size < 600) { const j = q.shift(); if (N[j].w) return true; N[j].e.forEach(e => { if (BR.has(e[0]) && !d.has(e[0])) { d.add(e[0]); q.push(e[0]); } }); } return false; };
    const near = (r, s) => reach(about(r, s, 0)[0], NEARX, i => N[i].fix), DONE = new Map();
    const T = X.slice(nO).map(x => {
      const A = { r: x.r, s: x.sr, t: run(x.r, 'is_tunnel', x.sr), b: run(x.r, 'is_bridge', x.sr) }, B = { r: x.m, s: x.sm, t: run(x.m, 'is_tunnel', x.sm), b: run(x.m, 'is_bridge', x.sm) };
      if (!!A.t !== !!B.t) return { lo: A.t ? A : B, up: A.t ? B : A, t: 1 }; if (!!A.b !== !!B.b && !A.t) return { lo: A.b ? B : A, up: A.b ? A : B, t: 0 }; return null; }).filter(Boolean).sort((a, b) => b.t - a.t);
    T.forEach(x => {
      const lo = x.lo, up = x.up;
      if (x.t) { const k = lo.r.id + lo.t[0]; if (!DONE.has(k)) { const I = [...new Set(about(lo.r, (lo.t[0] + lo.t[1]) / 2, (lo.t[1] - lo.t[0]) / 2 + 1).concat(about(lo.r, lo.s, 13)))], ok = pin(I, -H, -1); DONE.set(k, ok); cnt[ok ? 'sunk' : 'flat']++; if (ok) core[-1].push(...I); } return; }
      const p = ptOf(lo.r, lo.s), nr = near(up.r, up.s), dr = dry(p); if (!dr) { cnt.water++; return; }
      if (nr) { const I = about(lo.r, lo.s, 13); if (pin(I, -H, -1)) { cnt.sunk++; core[-1].push(...I); return; } }
      if (up.b[1] - up.b[0] >= LONG && river(about(up.r, up.s, 0)[0])) { cnt.water++; return; }
      if (up.b[1] - up.b[0] >= LONG) { const I = about(up.r, up.s, 13); if (I.every(i => zOf(i) > MIN)) { cnt.raised++; return; } const W = about(up.r, (up.b[0] + up.b[1]) / 2, (up.b[1] - up.b[0]) / 2); if (pin(W.concat(I), H, 1) || pin(I, H, 1)) { cnt.raised++; core[1].push(...I); return; } }   /* (the whole bridge, or as much as fits) */
      cnt[nr ? 'flat' : 'far']++;
    });
  }
  const C = ST ? [] : X.slice(0, nO).sort((a, b) => (a.m.link ? 1 : 0) - (b.m.link ? 1 : 0));
  C.forEach(x => {
    const rb = x.r.rail ? x.r.b === 'bridge' : on(x.r, 'is_bridge', x.sr / x.r.len), mb = on(x.m, 'is_bridge', x.sm / x.m.len), mt = on(x.m, 'is_tunnel', x.sm / x.m.len);
    if (x.r.rail && (rb || x.r.b === 'tunnel')) return; if (!x.r.rail && on(x.r, 'is_tunnel', x.sr / x.r.len)) return;
    const down = mt || rb && !mb, up = mb && !rb; if (!down && !up) return;
    const I = about(x.m, x.sm, 13);
    if (down && !mt && !jNear(ptOf(x.r, x.sr))) { cnt.far++; return; }
    if (pin(I, down ? -H : H, down ? -1 : 1)) { cnt[down ? 'sunk' : 'raised']++; if (!x.m.link) core[down ? -1 : 1].push(...I); } else cnt.flat++;
  });
  /* the main line stays down (up) between two crossings: what lies within HOLD of one, less what lies within HOLD of the rest */
  const dist = src => { const d = new Float64Array(n).fill(1e9), q = src.slice(); src.forEach(i => { d[i] = 0; }); while (q.length) { const j = q.shift(); N[j].e.forEach(e => { if (!e[3]) return; const y = d[j] + e[2]; if (y <= HOLD * 1.02 && y < d[e[0]] - 1e-6) { d[e[0]] = y; q.push(e[0]); } }); } return d; };
  [-1, 1].forEach(sg => {
    if (!core[sg].length) return; const d = dist(core[sg]), out = []; for (let i = 0; i < n; i++) if (N[i].main && d[i] > HOLD) out.push(i);
    N.forEach((a, i) => { if (a.main && a.e.filter(e => e[3]).length < 2 && d[i] < 1e9) out.push(i); });   /* (a line's end: nothing holds beyond it) */
    const e = dist(out); for (let i = 0; i < n; i++) if (N[i].main && d[i] <= HOLD && e[i] >= HOLD - 1 && d[i] > 0) { const v = sg > 0 ? Math.min(H, U[i]) : Math.max(-H, L[i]); if (sg * v > 0) spread(i, v, sg); }
  });
  /* freeway over freeway: the upper raised, or the lower put down, until 6 m part them */
  const MM = ST ? [] : X.slice(nO).map(x => { const a = on(x.r, 'is_bridge', x.sr / x.r.len), b = on(x.m, 'is_bridge', x.sm / x.m.len), ta = on(x.r, 'is_tunnel', x.sr / x.r.len), tb = on(x.m, 'is_tunnel', x.sm / x.m.len);
    if (a === b && ta === tb) return null; const rUp = ta !== tb ? tb : a; return { up: about(rUp ? x.r : x.m, rUp ? x.sr : x.sm, 13), lo: about(rUp ? x.m : x.r, rUp ? x.sm : x.sr, 13) }; }).filter(Boolean);
  for (let round = 0; round < 8; round++) {
    let done = true;
    MM.forEach(x => {
      if (x.off) return; const zu = Math.min(...x.up.map(zOf)), zl = Math.max(...x.lo.map(zOf)), lack = H - (zu - zl); if (lack < 0.3) return; done = false;
      const upRoom = Math.min(...x.up.map(i => U[i])) - zu, dnRoom = zl - Math.max(...x.lo.map(i => L[i]));
      const u = Math.min(lack, upRoom), d = Math.min(lack - u, dnRoom); if (u + d < lack - (H - MIN)) { x.off = true; return; }
      if (u > 0) x.up.forEach(i => spread(i, zu + u, 1)); if (d > 0) x.lo.forEach(i => spread(i, zl - d, -1));
    });
    if (done) break;
  }
  MM.forEach(x => { if (Math.min(...x.up.map(zOf)) - Math.max(...x.lo.map(zOf)) >= MIN) { cnt.over++; x.up.forEach(i => { N[i].span = 1; }); } else cnt.flat++; });
  /* each freeway's profile: [[s, z], …] with what lies on a line left out, the heights to the half meter; its bridges; the tiles' edges */
  const PROF = new Map();
  M.forEach(r => {
    const P = r.n.map(q => [q[1], zOf(q[0])]); if (!P.some(p => Math.abs(p[1]) > 0.3) && !r.n.some(q => N[q[0]].span)) return;
    const keep = [0, P.length - 1], cut = (a, b) => { let w = 0.2, at = -1; for (let i = a + 1; i < b; i++) { const e = Math.abs(P[i][1] - (P[a][1] + (P[b][1] - P[a][1]) * (P[i][0] - P[a][0]) / ((P[b][0] - P[a][0]) || 1))); if (e > w) { w = e; at = i; } } if (at > 0) { keep.push(at); cut(a, at); cut(at, b); } };
    cut(0, P.length - 1); const K = keep.sort((a, b) => a - b).filter((v, i, a) => !i || v !== a[i - 1]).map(i => [P[i][0], Math.round(P[i][1] * 2) / 2]);
    const zAt = s => { let i = 0; while (i < K.length - 2 && K[i + 1][0] < s) i++; const f = (s - K[i][0]) / ((K[i + 1][0] - K[i][0]) || 1); return K[i][1] + (K[i + 1][1] - K[i][1]) * Math.max(0, Math.min(1, f)); };
    const B = []; (r.fl || []).forEach(f => { if (f[0] !== 'is_bridge') return; const a = f[1] * r.len, b = f[2] * r.len, mid = zAt((a + b) / 2); if (mid >= 1.5 || mid > -0.3 && r.n.some(q => N[q[0]].span && q[1] >= a - 1 && q[1] <= b + 1)) B.push([a, b]); });
    PROF.set(r.id, { r, K, zAt, B });
  });
  return { PROF, cnt, D, KX, KY };
}
/* the streets with measured heights: their profiles, in place of the worked-out ones */
const MEAS = (() => { const f = path.join(__dirname, 'slice', 'levels_measured.json'); return fs.existsSync(f) ? new Map(JSON.parse(fs.readFileSync(f, 'utf8')).roads.map(r => [r.id, Object.assign(r.pts, r.ow ? { ow: r.ow } : null)])) : new Map(); })();
function measured(LS, T, tab) {
  tab = tab || MEAS; if (!tab.size) return T; let n = 0, R = T;
  LS.forEach(r => {
    const pts = tab.get(r.id); if (!pts) return; const co = linesOf(r.geom)[0]; if (!co) return;
    if (!R || !R.D) { const KX = 111320 * Math.cos(co[0][1] * Math.PI / 180), KY = 110574; R = { PROF: new Map(), cnt: {}, KX, KY, D: (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY) }; }
    const s = [0]; for (let i = 1; i < co.length; i++) s.push(s[i - 1] + R.D(co[i - 1], co[i])); const len = s[s.length - 1], q = Object.assign({}, r, { co, s, len });
    let from = 0; const K = pts.map(p => { let bd = 1e18, bs = 0; for (let i = 0; i + 1 < co.length; i++) { const vx = (co[i + 1][0] - co[i][0]) * R.KX, vy = (co[i + 1][1] - co[i][1]) * R.KY, wx = (p[0] - co[i][0]) * R.KX, wy = (p[1] - co[i][1]) * R.KY, ll = vx * vx + vy * vy || 1, t = Math.max(0, Math.min(1, (wx * vx + wy * vy) / ll)), d = Math.hypot(wx - vx * t, wy - vy * t), at = s[i] + Math.sqrt(ll) * t; if (at >= from - 5 && d < bd - 0.05) { bd = d; bs = at; } } if (bd > 6) return null; from = Math.max(from, bs); return [from, Math.round(p[2] * 2) / 2]; }).filter(Boolean);
    if (K.length < 2) return; const a = K[0], b = K[K.length - 1]; if (a[0] > 1) { if (a[1]) K.unshift([a[0] - 0.6, 0]); K.unshift([0, 0]); } if (b[0] < len - 1) { if (b[1]) K.push([b[0] + 0.6, 0]); K.push([len, 0]); }
    const zAt = v => { let i = 0; while (i < K.length - 2 && K[i + 1][0] < v) i++; const f = (v - K[i][0]) / ((K[i + 1][0] - K[i][0]) || 1); return K[i][1] + (K[i + 1][1] - K[i][1]) * Math.max(0, Math.min(1, f)); };
    /* (open below where it stands 2 m and more over the ground: a wall's two sides under that) */
    const B = []; for (let i = 0; i + 1 < K.length; i++) { const [p, u] = K[i], [q, v] = K[i + 1]; if (u < 2 && v < 2) continue; const x = f => q - p < 1 ? (u < v ? p : q) : p + (q - p) * f, e = [u >= 2 ? p : x((2 - u) / (v - u)), v >= 2 ? q : x((2 - u) / (v - u))], l = B[B.length - 1]; if (l && l[1] >= e[0] - 0.01) l[1] = e[1]; else B.push(e); }
    R.PROF.set(r.id, { r: q, K, zAt, B, ow: pts.ow }); n++;
  });
  if (n) R.cnt.measured = n; return R;
}
/* a row's line cut into its pieces */
function piecesOf(l, V, T) {
  const { r, K, zAt, B } = V;
  const sAt = (c, from) => { let bd = 1e18, bs = 0; for (let i = 0; i + 1 < r.co.length; i++) { const a = r.co[i], b = r.co[i + 1], vx = (b[0] - a[0]) * T.KX, vy = (b[1] - a[1]) * T.KY, ll = vx * vx + vy * vy || 1, t = Math.max(0, Math.min(1, ((c[0] - a[0]) * T.KX * vx + (c[1] - a[1]) * T.KY * vy) / ll)), d = Math.hypot((c[0] - a[0]) * T.KX - vx * t, (c[1] - a[1]) * T.KY - vy * t), s = r.s[i] + Math.sqrt(ll) * t; if (d < bd - 0.05 && s >= from - 0.01) { bd = d; bs = s; } } return bs; };
  const S = []; l.forEach((c, i) => S.push(i ? Math.max(S[i - 1], sAt(c, S[i - 1])) : sAt(c, 0)));
  const s0 = S[0], s1 = S[S.length - 1]; if (s1 - s0 < 0.5) return null;
  const at = s => { let i = 0; while (i < S.length - 2 && S[i + 1] < s) i++; const f = Math.max(0, Math.min(1, (s - S[i]) / ((S[i + 1] - S[i]) || 1))); return [l[i][0] + (l[i + 1][0] - l[i][0]) * f, l[i][1] + (l[i + 1][1] - l[i][1]) * f]; };
  const cuts = [s0, s1], n = Math.pow(2, Z), tx = c => (c[0] + 180) / 360 * n, ty = c => (1 - Math.asinh(Math.tan(c[1] * Math.PI / 180)) / Math.PI) / 2 * n;
  K.forEach(k => cuts.push(k[0])); B.forEach(b => cuts.push(b[0], b[1]));
  for (let i = 0; i + 1 < l.length; i++) [tx, ty].forEach(f => { const a = f(l[i]), b = f(l[i + 1]); for (let v = Math.ceil(Math.min(a, b)); v <= Math.max(a, b); v++) if (a !== b) cuts.push(S[i] + (S[i + 1] - S[i]) * (v - a) / (b - a)); });
  const Q = cuts.filter(s => s >= s0 && s <= s1).sort((a, b) => a - b).filter((v, i, a) => !i || v - a[i - 1] > 0.5); if (s1 - Q[Q.length - 1] > 1e-6) { if (Q.length > 1) Q[Q.length - 1] = s1; else Q.push(s1); }
  const out = [], r7 = c => [Math.round(c[0] * 1e7) / 1e7, Math.round(c[1] * 1e7) / 1e7];
  for (let i = 0; i + 1 < Q.length; i++) {
    const a = Q[i], b = Q[i + 1], hi = Math.max(zAt(a), zAt(b)) > 21.5 ? 1 : 0, h = v => Math.max(0, Math.min(63, Math.round(v * 2) + 20 - 32 * hi)), za = h(zAt(a)), zb = h(zAt(b)), op = B.some(q => (a + b) / 2 > q[0] && (a + b) / 2 < q[1]) ? 1 : 0;
    const g = [i ? r7(at(a)) : l[0]]; S.forEach((s, j) => { if (s > a + 0.01 && s < b - 0.01) g.push(l[j]); }); g.push(i + 2 < Q.length ? r7(at(b)) : l[l.length - 1]);
    out.push({ g, z: za === 20 && zb === 20 && !op && !hi ? undefined : (za * 64 + zb) * 2 + op + 8192 * hi });
  }
  return out.some(p => p.z !== undefined) ? out : null;
}
/* a piece's share of its street's address ranges (f0 to f1 of the whole), each number on its own side's parity */
const share = (r, o, f0, f1) => [['lf', 'lt'], ['rf', 'rt']].forEach(([a, b]) => { if (r[a] == null || r[b] == null) return; const v = f => r[a] + 2 * Math.round((r[b] - r[a]) / 2 * f); o[a] = v(f0); o[b] = f1 >= 1 ? r[b] : v(f1); });
function run(dir) {
  const LV = read(path.join(dir, 'levels.ndjson')), LS = read(path.join(dir, 'levels_st.ndjson')), f = path.join(dir, 'roads.ndjson'); if (!LV.length && !LS.length) return { none: true };
  const roads = read(f).filter(r => !r.zp).map(r => { delete r.nz; return r; }), water = read(path.join(dir, 'water.ndjson')), T = levels(LV, roads, water), T2 = measured(LS, levels(LS, roads, water, true));
  if (!T && !(T2 && T2.PROF.size)) return T2 ? { none: true, streets: T2.cnt } : { none: true };
  const out = [], done = new Set(); let np = 0, ns = 0;
  roads.forEach(r => {
    const Q = r.class === 'motorway' ? T : CARS.indexOf(r.class) >= 0 ? T2 : null, V = Q && !r.brunnel && Q.PROF.get(r.id); if (!V) { out.push(r); return; } if (V.ow) r = Object.assign({}, r, { ow: V.ow });
    const L = linesOf(r.geom).filter(l => l.length > 1).map(l => [l, piecesOf(l, V, Q)]); if (!L.some(q => q[1])) { out.push(r); return; }
    out.push(Object.assign({}, r, { nz: 1 })); if (Q === T2) done.add(r.id);
    const len = g => g.reduce((s, c, i) => i ? s + Q.D(g[i - 1], c) : 0, 0), all = L.reduce((s, q) => s + len(q[0]), 0) || 1; let at = 0;
    L.forEach(q => (q[1] || [{ g: q[0] }]).forEach(p => { if (Q === T) np++; else ns++; const o = Object.assign({}, r, { zp: 1, geom: { type: 'LineString', coordinates: p.g } }), l = len(p.g); if (Q === T2) share(r, o, at / all, Math.min(1, (at + l) / all + 1e-6)); at += l; if (p.z !== undefined) o.z = p.z; out.push(o); }));
  });
  fs.writeFileSync(f, out.map(r => JSON.stringify(r)).join('\n') + '\n');
  return Object.assign(T ? Object.assign({ freeways: LV.filter(r => r.c === 'motorway').length, leveled: T.PROF.size, pieces: np }, T.cnt) : {}, T2 && T2.PROF.size ? { streets: Object.assign({ leveled: done.size, pieces: ns }, T2.cnt) } : {});
}
module.exports = { levels, measured, piecesOf, run };
if (require.main === module) { const r = run(process.argv[2]); console.log('levels: ' + JSON.stringify(r)); }
