'use strict';
/* tools/slice_lanes.js : THE STREETS' NUMBER OF LANES FOR THE TILER (2026-12-29, notes/A_ground.md, Streets 3).
   laneWidths(street, roads): stage 12's rows k 'r' ({ sid: the segment, ln: its lanes, tools/osm_lanes.py lanes() }) and the roads → Map(segment id → how many lanes its street is wide): the most lanes any piece
   has between two junctions, so that a street's curbs stand still from corner to corner though the lanes change on the way (as built: the room for a turning lane is parking or a bus stop further back). */
const DRIVE = { trunk: 1, primary: 1, secondary: 1, tertiary: 1, minor: 1 };
/* (a cycle lane, 'c' or 'd' and its decimeters, 1.6 m where it has none: its share of a lane's 3.2 m) */
const laneU = t => /^[cd]/.test(t) ? (+t.slice(1) || 16) / 32 : 1, nLanes = ln => Math.round(ln.split('/').reduce((n, d) => n + (d ? d.split('|').reduce((m, t) => m + laneU(t), 0) : 0), 0) * 100) / 100;
const linesOf = g => !g ? [] : g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : g.type === 'GeometryCollection' ? g.geometries.filter(x => x.type === 'LineString').map(x => x.coordinates) : [];
function laneWidths(street, roads) {
  const n = new Map(); street.forEach(r => { if (r.k === 'r') n.set(r.sid, Math.max(n.get(r.sid) || 0, nLanes(r.ln))); });
  if (!n.size) return n;
  const key = p => Math.round(p[0] * 1e7) + ',' + Math.round(p[1] * 1e7), deg = new Map(), ends = new Map(), up = new Map(), find = a => { while (up.get(a) !== a) a = up.get(a); return a; };
  roads.forEach(r => { if (!DRIVE[r.class] || r.brunnel === 'tunnel') return; linesOf(typeof r.geom === 'string' ? JSON.parse(r.geom) : r.geom).forEach(l => l.forEach((p, i) => {
    const k = key(p), e = i === 0 || i === l.length - 1; deg.set(k, (deg.get(k) || 0) + (e ? 1 : 2)); if (e && n.has(r.id)) { const a = ends.get(k); if (a) a.push(r); else ends.set(k, [r]); } })); });
  n.forEach((v, id) => up.set(id, id));
  ends.forEach((a, k) => { if (a.length === 2 && deg.get(k) === 2 && a[0].class === a[1].class && !!a[0].ow === !!a[1].ow) { const x = find(a[0].id), y = find(a[1].id); if (x !== y) up.set(x < y ? y : x, x < y ? x : y); } });
  const top = new Map(); n.forEach((v, id) => { const r = find(id); top.set(r, Math.max(top.get(r) || 0, v)); });
  const out = new Map(); n.forEach((v, id) => out.set(id, top.get(find(id)))); return out;
}
module.exports = { laneWidths, nLanes };
