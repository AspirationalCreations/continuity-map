'use strict';
/* tools/slice_lanes.js : THE STREETS' NUMBER OF LANES FOR THE TILER (2026-12-29, notes/A_ground.md, Streets 3).
   laneWidths(street, roads): stage 12's rows k 'r' ({ sid: the segment, ln: its lanes, tools/osm_lanes.py lanes() }) and the roads → Map(segment id → how many lanes its street is wide): the most lanes any piece
   has between two junctions, so that a street's curbs stand still from corner to corner though the lanes change on the way (as built: the room for a turning lane is parking or a bus stop further back). */
/* (2027-01-01, tools/dc_curbs.py, notes/A_dc_round42.md) where a city's own survey gives the roadway from curb to curb (fixtures/curbs/<city>.csv.gz: segment, decimeters), that width goes before the lanes':
   the middle value from corner to corner, as the page's count of lanes (3.2 m each and 25 cm at a curb), in tenths. Only the survey's own segments: no other city changes. */
const fs = require('fs'), path = require('path'), zlib = require('zlib');
/* (2027-01-02, tools/ist/ist_curbs.py) EXACT: a city's file whose widths stand as they are, under the classes' least ones too (old Istanbul's lanes of 3 to 6 m): their count of lanes ends in 5 thousandths, the page's sign for it (laneRw) */
const EXACT = /^istanbul/;
let CURBS = null, EX = new Set();
const curbs = () => { if (CURBS) return CURBS; CURBS = new Map(); const d = path.join(__dirname, 'fixtures', 'curbs');
  (fs.existsSync(d) ? fs.readdirSync(d) : []).filter(f => /\.csv\.gz$/.test(f)).sort().forEach(f => zlib.gunzipSync(fs.readFileSync(path.join(d, f))).toString().split('\n').forEach(l => { const i = l.indexOf(','); if (i > 0) { CURBS.set(l.slice(0, i), +l.slice(i + 1) / 10); if (EXACT.test(f)) EX.add(l.slice(0, i)); } })); return CURBS; };
const DRIVE = { trunk: 1, primary: 1, secondary: 1, tertiary: 1, minor: 1 };
/* (a cycle lane, 'c' or 'd' and its decimeters, 1.6 m where it has none: its share of a lane's 3.2 m) */
const laneU = t => /^[cd]/.test(t) ? (+t.slice(1) || 16) / 32 : 1, nLanes = ln => Math.round(ln.split('/').reduce((n, d) => n + (d ? d.split('|').reduce((m, t) => m + laneU(t), 0) : 0), 0) * 100) / 100;
const linesOf = g => !g ? [] : g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : g.type === 'GeometryCollection' ? g.geometries.filter(x => x.type === 'LineString').map(x => x.coordinates) : [];
function laneWidths(street, roads) {
  const n = new Map(); street.forEach(r => { if (r.k === 'r') n.set(r.sid, Math.max(n.get(r.sid) || 0, nLanes(r.ln))); });
  const C = curbs(), cw = new Map(); roads.forEach(r => { const w = C.get(r.id); if (w && DRIVE[r.class] && r.brunnel !== 'tunnel') cw.set(r.id, w); });
  const out = chained(n, roads, a => Math.max(...a)); if (!cw.size) return out;
  chained(cw, roads, a => a.sort((x, y) => x - y)[a.length >> 1]).forEach((w, id) => out.set(id, EX.has(id) ? Math.round((w / 2 - 0.25) / 1.6 * 100) / 100 + 0.005 : Math.round(Math.max(1, (w / 2 - 0.25) / 1.6) * 10) / 10)); return out;
}
/* one value from corner to corner: pieces that meet end to end with nothing else there share pick(their values) */
function chained(n, roads, pick) {
  if (!n.size) return n;
  const key = p => Math.round(p[0] * 1e7) + ',' + Math.round(p[1] * 1e7), deg = new Map(), ends = new Map(), up = new Map(), find = a => { while (up.get(a) !== a) a = up.get(a); return a; };
  roads.forEach(r => { if (!DRIVE[r.class] || r.brunnel === 'tunnel') return; linesOf(typeof r.geom === 'string' ? JSON.parse(r.geom) : r.geom).forEach(l => l.forEach((p, i) => {
    const k = key(p), e = i === 0 || i === l.length - 1; deg.set(k, (deg.get(k) || 0) + (e ? 1 : 2)); if (e && n.has(r.id)) { const a = ends.get(k); if (a) a.push(r); else ends.set(k, [r]); } })); });
  n.forEach((v, id) => up.set(id, id));
  ends.forEach((a, k) => { if (a.length === 2 && deg.get(k) === 2 && a[0].class === a[1].class && !!a[0].ow === !!a[1].ow) { const x = find(a[0].id), y = find(a[1].id); if (x !== y) up.set(x < y ? y : x, x < y ? x : y); } });
  const top = new Map(); n.forEach((v, id) => { const r = find(id); const a = top.get(r); if (a) a.push(v); else top.set(r, [v]); });
  top.forEach((a, r) => top.set(r, pick(a))); const out = new Map(); n.forEach((v, id) => out.set(id, top.get(find(id)))); return out;
}
module.exports = { laneWidths, nLanes };
