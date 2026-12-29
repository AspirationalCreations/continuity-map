#!/usr/bin/env node
/* =====================================================================
   tools/slice_far.js : THE GREENS SEEN FROM AFAR (2026-12-28; notes/A_ground.md, Green 4). An archive has its parks' ground
   (the layer 'ground') at its max zoom only, so below it the map was bare paper. This adds, from what the archive holds:
     ground   at zooms 10 to max - 1: the lawns (k 'l': lawns, sports fields and beds together), generalized
     wood     where the trees stand (a city's own, tools/fixtures/trees; none elsewhere yet): k 'w' close together, at zooms 10 to max;
              k 's' scattered as in a park (the woods with them), 12 to max
   Generalized by area, not by feature: each zoom's tile is a grid of 256 x 256 cells, a cell's value the share of it that is
   green; the outlines run where that share is a half (marching squares), simplified to about a pixel. So many small
   lawns near each other count for what they cover, and none has to be merged or dropped by a rule.

     node tools/slice_far.js <archive.pmtiles> <out.pmtiles>          one archive (all else in it byte for byte)
     node tools/slice_far.js --dir <archives> --out <new folder>      a folder of region archives and their slice_<region>.json
   slice_region.js calls it on what it has written; run again on its own output it changes nothing (what it finds of its own
   is taken out first). A manifest's area gets far: 1 (the page then draws the greens from zoom 10: ui_map_slice.js layersOf).
   ===================================================================== */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), W = require('./pmtiles_writer.js');
const ROOT = path.join(__dirname, '..'), Z0 = 10, G = 256, E = 4096;
/* [the crowns' share of the ground from which it is a wood, seen over 5 cells of a tree file's (~75 m)] and its smallest area in the tile's units squared: ESTIMATES, by eye */
const WOOD = 0.34, GROVE = 0.15, GROVEZ = 12, TINY = 900, TOL = 11;

function fields(buf) {   /* a protobuf message: [[field, value or bytes, start, end]] */
  let p = 0; const v = () => { let r = 0, s = 0, b; do { b = buf[p++]; r += (b & 0x7f) * Math.pow(2, s); s += 7; } while (b & 0x80); return r; }, out = [];
  while (p < buf.length) { const a = p, k = v(), t = k & 7; let x = null; if (t === 0) x = v(); else if (t === 2) { const l = v(); x = buf.subarray(p, p + l); p += l; } else p += t === 1 ? 8 : 4; out.push([Math.floor(k / 8), x, a, p]); }
  return out;
}
function ints(buf) { let p = 0; const o = []; while (p < buf.length) { let r = 0, s = 0, b; do { b = buf[p++]; r += (b & 0x7f) * Math.pow(2, s); s += 7; } while (b & 0x80); o.push(r); } return o; }
const nameOf = L => { const n = L.find(e => e[0] === 1); return n ? n[1].toString() : ''; };
/* the green polygons of a tile's layer 'ground': rings in the tile's units */
function greens(tile) {
  const out = [];
  fields(tile).forEach(([f, b]) => {
    if (f !== 3) return; const L = fields(b); if (nameOf(L) !== 'ground') return;
    const keys = L.filter(e => e[0] === 3).map(e => e[1].toString()), vals = L.filter(e => e[0] === 4).map(e => { const q = fields(e[1])[0]; return q && q[0] === 1 ? q[1].toString() : null; }), ex = L.find(e => e[0] === 5), s = E / (ex ? ex[1] : E);
    L.forEach(([g, F]) => {
      if (g !== 2) return; const Q = fields(F), ty = Q.find(e => e[0] === 3); if (!ty || ty[1] !== 3) return;
      const tg = Q.find(e => e[0] === 2), T = tg ? ints(tg[1]) : []; let k = null; for (let i = 0; i < T.length; i += 2) if (keys[T[i]] === 'k') k = vals[T[i + 1]];
      if (!/^[ltb]$/.test(k || '')) return;
      const c = ints(Q.find(e => e[0] === 4)[1]), R = []; let x = 0, y = 0, i = 0, r = null; const zz = u => (u >>> 1) ^ -(u & 1);
      while (i < c.length) { const id = c[i] & 7, n = c[i] >> 3; i++; if (id === 7) continue; for (let q = 0; q < n; q++) { x += zz(c[i++]); y += zz(c[i++]); if (id === 1) R.push(r = []); r.push([x * s, y * s]); } }
      out.push(R);
    });
  });
  return out;
}
/* the polygons on a grid of n x n cells, 4 lines a cell: each cell's share */
function raster(polys, n) {
  const A = new Float32Array(n * n), SUB = 4, H = n * SUB, u = E / H, row = new Uint8Array(H), rows = Array.from({ length: H }, () => []);
  polys.forEach((R, pi) => R.forEach(r => r.forEach((p, i) => {
    const q = r[(i + 1) % r.length], a = p[1] < q[1] ? p : q, b = a === p ? q : p; if (a[1] === b[1]) return;
    for (let j = Math.max(0, Math.ceil(a[1] / u - 0.5)); j < H && (j + 0.5) * u < b[1]; j++) rows[j].push([pi, (a[0] + (b[0] - a[0]) * ((j + 0.5) * u - a[1]) / (b[1] - a[1])) / u]);
  })));
  rows.forEach((X, j) => {
    if (!X.length) return; row.fill(0); X.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (let i = 0; i + 1 < X.length; i += 2) { if (X[i][0] !== X[i + 1][0]) { i--; continue; } for (let x = Math.max(0, Math.ceil(X[i][1] - 0.5)); x < H && x + 0.5 < X[i + 1][1]; x++) row[x] = 1; }
    const o = (j >> 2) * n; for (let x = 0; x < H; x++) if (row[x]) A[o + (x >> 2)] += 1 / (SUB * SUB);
  });
  return A;
}
/* the outlines of { V >= t } over a grid with its first cell's middle at (x0, y0), cells of u: rings with the inside on one side, closed (the grid's rim counts as outside) */
function contours(V, w, h, t, x0, y0, u) {
  const at = (i, j) => (i <= 0 || j <= 0 || i >= w - 1 || j >= h - 1 ? 0 : V[j * w + i]) - t, next = new Map(), key = (i, j, d) => (j * w + i) * 2 + d, P = new Map();
  const pt = (i, j, d) => { const k = key(i, j, d); if (!P.has(k)) { const a = at(i, j), b = d ? at(i, j + 1) : at(i + 1, j), f = Math.max(0.02, Math.min(0.98, a / (a - b))); P.set(k, [x0 + (i + (d ? 0 : f)) * u, y0 + (j + (d ? f : 0)) * u]); } return k; };
  for (let j = 0; j + 1 < h; j++) for (let i = 0; i + 1 < w; i++) {
    const a = at(i, j) >= 0, b = at(i + 1, j) >= 0, c = at(i + 1, j + 1) >= 0, d = at(i, j + 1) >= 0, m = (a ? 1 : 0) | (b ? 2 : 0) | (c ? 4 : 0) | (d ? 8 : 0); if (!m || m === 15) continue;
    const T = () => pt(i, j, 0), B = () => pt(i, j + 1, 0), L = () => pt(i, j, 1), R = () => pt(i + 1, j, 1), go = (p, q) => next.set(p, q);
    /* (the inside to the right of the way: clockwise on the screen, an outer ring of the tile's) */
    ({ 1: () => go(T(), L()), 2: () => go(R(), T()), 3: () => go(R(), L()), 4: () => go(B(), R()), 5: () => { go(T(), L()); go(B(), R()); }, 6: () => go(B(), T()), 7: () => go(B(), L()), 8: () => go(L(), B()),
      9: () => go(T(), B()), 10: () => { go(R(), T()); go(L(), B()); }, 11: () => go(R(), B()), 12: () => go(L(), R()), 13: () => go(T(), R()), 14: () => go(L(), T()) })[m]();
  }
  const rings = [];
  while (next.size) { const s = next.keys().next().value, r = []; let k = s; while (next.has(k)) { const q = next.get(k); next.delete(k); r.push(P.get(k)); k = q; } if (r.length > 2) rings.push(r); }
  return rings;
}
const area = r => { let a = 0; r.forEach((p, i) => { const q = r[(i + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; }); return a / 2; };
const inside = (r, p) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) if ((r[i][1] > p[1]) !== (r[j][1] > p[1]) && p[0] < (r[j][0] - r[i][0]) * (p[1] - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) c = !c; return c; };
/* rings → polygons of the tile, simplified; the holes with the outer ring about them */
function polygons(rings, tiny) {
  const O = [], H = [];
  rings.forEach(r => {
    const A = area(r); if (Math.abs(A) < tiny) return; const m = r.length >> 1, half = (a, b) => W.simplify(r.slice(a, b).concat([r[b % r.length]]), TOL).slice(0, -1);
    const q = half(0, m).concat(half(m, r.length)).map(p => [Math.round(p[0]), Math.round(p[1])]).filter((p, i, L) => i === 0 || p[0] !== L[i - 1][0] || p[1] !== L[i - 1][1]); if (q.length < 3 || Math.abs(area(q)) < tiny / 2) return;
    (A > 0 ? O : H).push({ r: q, a: Math.abs(A), p: r[0] });
  });
  O.sort((a, b) => a.a - b.a); O.forEach(o => { o.h = []; });
  H.forEach(h => { const o = O.find(o => o.a > h.a && inside(o.r, h.p)); if (o) o.h.push(h.r); });
  return O.reverse().map(o => [o.r].concat(o.h));
}
/* a zoom's grids, { 'x/y': Float32Array(G * G) } → the zoom below it */
function halve(M) {
  const o = new Map();
  M.forEach((A, k) => {
    const [x, y] = k.split('/').map(Number), pk = (x >> 1) + '/' + (y >> 1); let B = o.get(pk); if (!B) o.set(pk, B = new Float32Array(G * G));
    const ox = (x & 1) * G / 2, oy = (y & 1) * G / 2; for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) if (A[j * G + i]) B[(oy + (j >> 1)) * G + ox + (i >> 1)] += A[j * G + i] / 4;
  });
  return o;
}
/* a tile's polygons from its zoom's grids (its neighbors' cells four deep about it, so that both sides of an edge agree) */
function outlines(M, x, y, t, tiny) {
  const PAD = 4, n = G + 2 * PAD, V = new Float32Array(n * n); let any = false;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    const A = M.get((x + dx) + '/' + (y + dy)); if (!A) continue;
    for (let j = Math.max(0, PAD + dy * G); j < Math.min(n, PAD + (dy + 1) * G); j++) for (let i = Math.max(0, PAD + dx * G); i < Math.min(n, PAD + (dx + 1) * G); i++) { const v = A[(j - PAD - dy * G) * G + i - PAD - dx * G]; if (v) { V[j * n + i] = v; any = true; } }
  }
  return any ? polygons(contours(V, n, n, t, (0.5 - PAD) * E / G, (0.5 - PAD) * E / G, E / G), tiny) : [];
}
/* where the trees stand close: each city's cells of its tree file (128 a zoom-14 tile), the crowns' share over 5 x 5 of them → grids of zoom 14 */
function woods(box) {
  const dir = path.join(ROOT, 'tools', 'fixtures', 'trees'), o = new Map(), TC = path.join(ROOT, 'src', 'data', 'tree_cover.js'), D = fs.existsSync(TC) && fs.existsSync(dir) ? require(TC).ENTRIES || [] : [], N = 128;   /* (the public map repository has neither: no woods) */
  D.forEach(e => {
    const f = path.join(dir, e.id + '.bin'); if (!fs.existsSync(f)) return; const u = fs.readFileSync(f), hl = u.readUInt32LE(4), H = JSON.parse(u.subarray(8, 8 + hl).toString()), C = new Map();
    H.tiles.forEach((t, i) => {
      if (t[0] < box[0] - 1 || t[0] > box[2] + 1 || t[1] < box[1] - 1 || t[1] > box[3] + 1) return; const a = 8 + hl + 2048 * i + t[2], S = new Float32Array(N * N), lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * (t[1] + 0.5) / 16384))), m2 = Math.pow(40075016.7 * Math.cos(lat) / 16384 / N, 2); let k = a + 2048;
      for (let c = 0; c < N * N; c++) if (u[a + (c >> 3)] >> (c & 7) & 1) { const r = e.r[u[k++] >> 6], R = (r[0] + r[1]) / 2; S[c] = Math.PI * R * R / m2; }
      C.set(t[0] + '/' + t[1], S);
    });
    C.forEach((S, key) => {
      const [x, y] = key.split('/').map(Number), at = (i, j) => { const q = i < 0 ? -1 : i >= N ? 1 : 0, w = j < 0 ? -1 : j >= N ? 1 : 0, A = q || w ? C.get((x + q) + '/' + (y + w)) : S; return A ? Math.min(1.6, A[(j - w * N) * N + i - q * N]) : 0; };
      const B = new Float32Array(N * N); for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) { let s = 0; for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) s += at(i + a, j + b); B[j * N + i] = Math.min(1, s / 25); }
      const A = o.get(key) || new Float32Array(G * G); for (let j = 0; j < G; j++) for (let i = 0; i < G; i++) { const v = B[(j >> 1) * N + (i >> 1)]; if (v > A[j * G + i]) A[j * G + i] = v; } o.set(key, A);
    });
  });
  return o;
}
/* the archive's bytes → its bytes with the far greens */
async function far(buf) {
  const br = b => zlib.brotliDecompressSync(b), P = await W.open(buf), h = await P.getHeader(), meta = await P.getMetadata(), BR = h.tileCompression === 3, mz = h.maxZoom, dec = b => (BR ? br(b) : zlib.gunzipSync(b));
  const list = await tilesOf(buf, h), Tm = new Map(); list.forEach(t => Tm.set(t.z + '/' + t.x + '/' + t.y, t));
  let M = new Map(); list.forEach(t => { if (t.z !== mz) return; const g = greens(t.raw = dec(t.data)); if (g.length) M.set(t.x + '/' + t.y, raster(g, G)); });
  const top = list.filter(t => t.z === mz), s14 = Math.pow(2, 14 - mz), box = top.reduce((b, t) => [Math.min(b[0], t.x * s14), Math.min(b[1], t.y * s14), Math.max(b[2], (t.x + 1) * s14 - 1), Math.max(b[3], (t.y + 1) * s14 - 1)], [1e9, 1e9, -1e9, -1e9]);
  let WD = woods(box); for (let z = 14; z > mz; z--) WD = halve(WD);
  let add = 0; const count = {};
  for (let z = mz; z >= Z0; z--) {
    if (z < mz) { M = halve(M); WD = halve(WD); }
    list.forEach(t => {
      if (t.z !== z) return; const L = [], feats = (polys, k) => polys.map(g => ({ type: 'polygon', geom: g, props: { k } }));
      const lawn = z < mz ? outlines(M, t.x, t.y, 0.5, TINY) : [], wood = outlines(WD, t.x, t.y, WOOD, TINY * 2), grove = z >= GROVEZ ? outlines(WD, t.x, t.y, GROVE, TINY * 4) : [];
      if (lawn.length) L.push({ name: 'ground', noIds: true, features: feats(lawn, 'l') }); if (wood.length || grove.length) L.push({ name: 'wood', noIds: true, features: feats(grove, 's').concat(feats(wood, 'w')) });
      const raw = t.raw || dec(t.data), own = [], F = fields(raw); let had = false;
      F.forEach(([f, b, a, e]) => { if (f === 3) { const n = nameOf(fields(b)); if (n === 'wood' || (n === 'ground' && z < mz)) { had = true; return; } } own.push(raw.subarray(a, e)); });
      delete t.raw; if (!L.length && !had) return;
      const m = L.length ? W.mvt(L) : Buffer.alloc(0); add += m.length; count[z] = [(count[z] || [0, 0])[0] + lawn.length, (count[z] || [0, 0])[1] + wood.length];
      t.data = W.packTile(Buffer.concat(own.concat([m])), BR);
    });
  }
  const cw = Object.assign({}, meta.cw, { far: 1 }), vl = (meta.vector_layers || []).filter(l => l.id !== 'wood' && l.id !== 'ground'); vl.push({ id: 'ground', fields: {}, minzoom: Z0, maxzoom: mz }, { id: 'wood', fields: {}, minzoom: Z0, maxzoom: mz });
  const m2 = Object.assign({}, JSON.parse(JSON.stringify(meta)), { cw, vector_layers: vl, minzoom: h.minZoom, maxzoom: mz, bounds: [h.minLon, h.minLat, h.maxLon, h.maxLat], center: [h.centerLon, h.centerLat, h.centerZoom] });
  return { buf: W.pmtiles(list, m2, { brotli: BR, packed: true }), add, count };
}
/* every tile of an archive as it is stored: { z, x, y, data } */
async function tilesOf(buf, h) {
  const out = [], n = z => Math.pow(2, z), yf = (lat, z) => Math.floor((1 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) / Math.PI) / 2 * n(z)), P = await W.open(buf); P.decompress = b => Promise.resolve(b);   /* (the tiles as they lie in the file) */
  /* (the header's bounds are rounded: a tile more each way) */
  for (let z = h.minZoom; z <= h.maxZoom; z++) for (let x = Math.max(0, Math.floor((h.minLon + 180) / 360 * n(z)) - 1); x <= Math.min(n(z) - 1, Math.floor((h.maxLon + 180) / 360 * n(z)) + 1); x++) for (let y = Math.max(0, yf(h.maxLat, z) - 1); y <= Math.min(n(z) - 1, yf(h.minLat, z) + 1); y++) {
    const r = await P.getZxy(z, x, y); if (r && r.data) out.push({ z, x, y, data: Buffer.from(r.data) });
  }
  if (out.length !== h.numAddressedTiles) throw new Error('slice_far: ' + out.length + ' tiles read of ' + h.numAddressedTiles);
  return out;
}
/* a region's archives in place, and their manifest */
async function region(man, dir, out) {
  const m = JSON.parse(fs.readFileSync(path.join(dir, man), 'utf8'));
  for (const a of m.areas) {
    const b = fs.readFileSync(path.join(dir, a.file)), r = await far(b); fs.writeFileSync(path.join(out, a.file), r.buf); a.bytes = r.buf.length; a.far = 1;
    console.log(a.file + ': ' + (b.length / 1e3).toFixed(0) + ' → ' + (r.buf.length / 1e3).toFixed(0) + ' KB (+' + ((r.buf.length / b.length - 1) * 100).toFixed(1) + '%), [lawns, woods] by zoom ' + JSON.stringify(r.count));
  }
  fs.writeFileSync(path.join(out, man), JSON.stringify(m));
}
async function main() {
  const A = k => { const i = process.argv.indexOf('--' + k); return i >= 0 ? process.argv[i + 1] : null; }, dir = A('dir'), out = A('out');
  if (dir && out) { fs.mkdirSync(out, { recursive: true }); for (const f of fs.readdirSync(dir).filter(f => /^slice_.*\.json$/.test(f)).sort()) await region(f, dir, out); return; }
  if (process.argv.length < 4) throw new Error('usage: slice_far.js <in.pmtiles> <out.pmtiles> | --dir D --out O');
  const r = await far(fs.readFileSync(process.argv[2])); fs.writeFileSync(process.argv[3], r.buf); console.log(process.argv[3] + ': ' + r.buf.length + ' bytes, [lawns, woods] by zoom ' + JSON.stringify(r.count));
}
if (require.main === module) main().catch(e => { console.error(e && e.stack || e); process.exit(1); });
module.exports = { far, region, raster, contours, polygons, greens, fields };
