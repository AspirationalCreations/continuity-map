#!/usr/bin/env node
/* =====================================================================
   tools/pmtiles_writer.js : OUR VECTOR TILES AND PMTILES ARCHIVES (0.8.1, the slice track; notes/A_slice.md). Grown
   from tools/pmtiles_fixture.js (0.7.2), which now takes its encoder and writer from here. Plain node, no package.

   MVT (github.com/mapbox/vector-tile-spec, 2.1): Tile { repeated Layer layers = 3 }; Layer { version = 15 (2),
   name = 1, features = 2, keys = 3, values = 4, extent = 5 (4096) }; Feature { id = 1 (left out when null),
   tags = 2 (packed key/value index pairs), type = 3 (1 point, 2 line, 3 polygon), geometry = 4 (packed commands:
   MoveTo 1, LineTo 2, ClosePath 7, each (id | count << 3), then zigzagged deltas) }; an exterior ring has a positive
   area in tile coordinates (y down), a hole a negative one. Values: strings, booleans, unsigned and signed integers,
   doubles; a layer's keys and values are written once each (a value shared by many features costs one index each).

   PMTILES v3 (github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md): a 127-byte header, the root directory, the
   metadata (JSON), the leaf directories, the tiles. Tiles are addressed by a tile id along a Hilbert curve
   (zxyToTileId); a directory is its entries' count, then their tile id deltas, run lengths, lengths and offsets (0
   when a tile follows the one before it, else offset + 1), as varints, gzipped. When the root would pass 16 KB
   (the first read a client makes is 16 KB), the entries go to leaf directories of LEAF entries each and the root
   points at them (run length 0). Identical tiles are stored once (their entries share an offset). Tiles and
   directories are gzipped (compression 2: MapLibre in a browser reads it), tiles are MVT (type 1).

   THE TILER (Tiler): features are added in Web Mercator's unit square (x, y in 0..1, y down) with the zooms they
   show at; tile(z, x, y) cuts each to the tile grown by BUFFER units (lines by Liang-Barsky, polygons by Sutherland-
   Hodgman against the square: a ring cut along the buffer's edge, which the buffer hides), simplifies lines and rings
   by Douglas-Peucker to `tol` units of the tile (more at lower zooms) and rounds to the 4096 grid.

   Exports: mvt(layers) · pmtiles(tiles, meta) · zxyToTileId(z, x, y) · lonLatToWorld(lon, lat) · Tiler · tileRange(bounds, z)
            · check(buf, probes) (reads an archive back with the page's own PMTiles library)
   ===================================================================== */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), vm = require('vm'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..');

/* ---------------------------------------------------------------- protobuf */
function varint(out, n) { n = Number(n); while (n > 127) { out.push((n % 128) | 128); n = Math.floor(n / 128); } out.push(n); }
function zz(n) { return n < 0 ? -2 * n - 1 : 2 * n; }
function key(out, field, wire) { varint(out, field * 8 + wire); }
function bytes(out, field, buf) { key(out, field, 2); varint(out, buf.length); for (let i = 0; i < buf.length; i++) out.push(buf[i]); }
function str(out, field, s) { bytes(out, field, Buffer.from(String(s), 'utf8')); }
function packed(out, field, ints) { const b = []; ints.forEach(v => varint(b, v)); bytes(out, field, b); }

/* ---------------------------------------------------------------- MVT */
/* a layer: { name, extent (4096), features: [{ id?, type: 'point' | 'line' | 'polygon', geom, props }] }; geom in tile
   coordinates: a point [x, y] (or a multipoint [[x, y], …] with type 'points'); a line [[x, y], …] (or a multiline
   [[[x, y], …], …] with type 'lines'); a polygon [ring, …] (the first exterior, the rest holes) */
function geometry(type, g) {
  const cmd = [], cur = [0, 0];
  const move = (pts, close) => {
    cmd.push(1 | (1 << 3), zz(pts[0][0] - cur[0]), zz(pts[0][1] - cur[1])); cur[0] = pts[0][0]; cur[1] = pts[0][1];
    const rest = pts.slice(1); if (!rest.length) return;
    cmd.push(2 | (rest.length << 3));
    rest.forEach(p => { cmd.push(zz(p[0] - cur[0]), zz(p[1] - cur[1])); cur[0] = p[0]; cur[1] = p[1]; });
    if (close) cmd.push(7 | (1 << 3));
  };
  if (type === 'point') move([g]);
  else if (type === 'points') { cmd.push(1 | (g.length << 3)); g.forEach(p => { cmd.push(zz(p[0] - cur[0]), zz(p[1] - cur[1])); cur[0] = p[0]; cur[1] = p[1]; }); }
  else if (type === 'line') move(g);
  else if (type === 'lines') g.forEach(l => move(l));
  else g.forEach((ring, i) => {
    let r = ring.slice(); if (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r.pop();
    let a = 0; for (let k = 0; k < r.length; k++) { const p = r[k], q = r[(k + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; }
    if ((i === 0) !== (a > 0)) r = r.reverse();   /* the exterior positive, holes negative (y down) */
    move(r, true);
  });
  return cmd;
}
const GTYPE = { point: 1, points: 1, line: 2, lines: 2, polygon: 3 };
function mvt(layers) {
  const out = [];
  layers.forEach(L => {
    const lb = [], keys = [], vals = [], ki = {}, vi = {};
    /* sortValues: the layer's value table by frequency (the commonest values get the one-byte indices; ties in the
       order first met, so the same features give the same bytes) */
    if (L.sortValues) {
      const cnt = new Map();
      L.features.forEach(f => Object.keys(f.props || {}).forEach(k => { const v = f.props[k]; if (v == null) return; const vk = typeof v + ':' + v, c = cnt.get(vk); if (c) c.n++; else cnt.set(vk, { n: 1, v, o: cnt.size }); }));
      Array.from(cnt.entries()).sort((a, b) => b[1].n - a[1].n || a[1].o - b[1].o).forEach(([vk, c]) => { vi[vk] = vals.length; vals.push(c.v); });
    }
    varint(lb, 15 * 8); varint(lb, 2);   /* version 2 */
    str(lb, 1, L.name);
    L.features.forEach((f, n) => {
      const fb = [], tags = [];
      if (f.id !== null && !(L.noIds && f.id == null)) { varint(fb, 1 * 8); varint(fb, f.id != null ? f.id : n + 1); }
      Object.keys(f.props || {}).forEach(k => {
        const v = f.props[k]; if (v == null) return;
        if (!(k in ki)) { ki[k] = keys.length; keys.push(k); }
        const vk = typeof v + ':' + v;
        if (!(vk in vi)) { vi[vk] = vals.length; vals.push(v); }
        tags.push(ki[k], vi[vk]);
      });
      if (tags.length) packed(fb, 2, tags);
      varint(fb, 3 * 8); varint(fb, GTYPE[f.type]);
      packed(fb, 4, geometry(f.type, f.geom));
      bytes(lb, 2, fb);
    });
    keys.forEach(k => str(lb, 3, k));
    vals.forEach(v => {
      const vb = [];
      if (typeof v === 'string') str(vb, 1, v);
      else if (typeof v === 'boolean') { varint(vb, 7 * 8); varint(vb, v ? 1 : 0); }
      else if (Number.isInteger(v) && v >= 0) { varint(vb, 5 * 8); varint(vb, v); }
      else if (Number.isInteger(v)) { varint(vb, 6 * 8); varint(vb, zz(v)); }
      else { key(vb, 3, 1); const d = Buffer.alloc(8); d.writeDoubleLE(v); for (const b of d) vb.push(b); }
      bytes(lb, 4, vb);
    });
    varint(lb, 5 * 8); varint(lb, L.extent || 4096);
    bytes(out, 3, lb);
  });
  return Buffer.from(out);
}

/* ---------------------------------------------------------------- PMTiles v3 */
function zxyToTileId(z, x, y) {
  let acc = 0; for (let t = 0; t < z; t++) acc += Math.pow(4, t);
  const xy = [x, y]; let d = 0;
  for (let s = Math.pow(2, z) / 2; s >= 1; s /= 2) {
    const rx = (xy[0] & s) > 0 ? 1 : 0, ry = (xy[1] & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) { if (rx === 1) { xy[0] = s - 1 - xy[0]; xy[1] = s - 1 - xy[1]; } const t = xy[0]; xy[0] = xy[1]; xy[1] = t; }
  }
  return acc + d;
}
function directory(entries) {
  const b = [];
  varint(b, entries.length);
  let last = 0; entries.forEach(e => { varint(b, e.tileId - last); last = e.tileId; });
  entries.forEach(e => varint(b, e.runLength));
  entries.forEach(e => varint(b, e.length));
  entries.forEach((e, i) => { const p = entries[i - 1]; varint(b, i > 0 && e.offset === p.offset + p.length ? 0 : e.offset + 1); });
  return gz(Buffer.from(b));
}
/* gzip at level 9 with the header's OS byte (offset 9) always 3, Unix: zlib writes the building machine's own (10 on
   Windows), so an archive would differ by a byte a blob between machines (0.8.3: rebuilt byte for byte anywhere) */
const own = o => o.buffer.byteLength > o.length + 64 ? Buffer.from(o) : o;   /* zlib's sync result is a view of a 16 KB chunk at least: a copy, so the many small tiles held in memory hold only themselves (Sakha's region job ran out of 16 GB, 2026-12-12) */
function gz(buf) { const z = own(zlib.gzipSync(buf, { level: 9 })); z[9] = 3; return z; }
/* (0.8.10, G1b) Brotli at its best (quality 11): ~10% under gzip 9 on the regions; the page reads it with
   src/vendor/brotli-dec.js. The window fitted to the tile (the smallest that holds it, 2^10 to 2^24): a decoder
   allocates its ring buffer by the window, so a 16 MB window cost 16 MB a tile decoded (test_slice's heap). The same
   bytes on every run (no timestamps in Brotli) */
function br(buf) {
  let w = 10; while (w < 24 && (1 << w) - 16 < buf.length) w++;
  return own(zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_LGWIN]: w, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }));
}
const ROOT_MAX = 16384 - 127, LEAF = 4096;
/* tiles: [{ z, x, y, data (an uncompressed MVT Buffer) }]; meta: the metadata object (name, vector_layers, …) and the
   header's bounds and center ({ bounds: [w, s, e, n], center: [lon, lat, z] }) */
function pmtiles(tiles, meta, o) {
  const ROOT = (o && o.rootMax) || ROOT_MAX, LEAF0 = (o && o.leaf) || LEAF;   /* (o: a smaller root and leaf, for the tests) */
  const TT = (o && o.tileType) || 1, IMG = TT !== 1;   /* (o.tileType: 1 MVT, 2 PNG, 3 JPEG, 4 WebP: images stored as they are) */
  const BR = !IMG && !!(o && o.brotli), pack = IMG || (o && o.packed) ? (b => b) : BR ? br : gz;   /* (o.brotli: the tiles in Brotli, PMTiles' compression 3; o.packed: the tiles already compressed by packTile) */
  const list = tiles.filter(t => t.data && t.data.length).map(t => ({ tileId: zxyToTileId(t.z, t.x, t.y), z: t.z, data: pack(t.data) })).sort((a, b) => a.tileId - b.tileId);
  const seen = new Map(), blobs = []; let off = 0;
  const entries = list.map(t => {
    const h = crypto.createHash('sha1').update(t.data).digest('hex');
    if (seen.has(h)) { const s = seen.get(h); return { tileId: t.tileId, offset: s.offset, length: s.length, runLength: 1 }; }
    const e = { tileId: t.tileId, offset: off, length: t.data.length, runLength: 1 }; seen.set(h, e); blobs.push(t.data); off += t.data.length; return e;
  });
  /* consecutive tile ids with the same content: one entry with a run length */
  const runs = [];
  entries.forEach(e => { const p = runs[runs.length - 1]; if (p && p.offset === e.offset && p.tileId + p.runLength === e.tileId) p.runLength++; else runs.push(Object.assign({}, e)); });
  let root = directory(runs), leaves = Buffer.alloc(0);
  /* (0.8.9, G1: leaves of LEAF entries, doubled until the root fits: an Earth-wide archive's millions of tiles too, as
     the reference writer does) */
  for (let leaf = LEAF0; root.length > ROOT; leaf *= 2) {
    if (leaf > (1 << 24)) throw new Error('root directory too large: ' + root.length);
    const roots = [], parts = []; let lo = 0;
    for (let i = 0; i < runs.length; i += leaf) {
      const d = directory(runs.slice(i, i + leaf)); roots.push({ tileId: runs[i].tileId, offset: lo, length: d.length, runLength: 0 }); parts.push(d); lo += d.length;
    }
    const r2 = directory(roots); leaves = Buffer.concat(parts);
    if (r2.length <= ROOT) { root = r2; break; }
  }
  const M = Object.assign({}, meta); delete M.bounds; delete M.center;
  const md = gz(Buffer.from(JSON.stringify(M), 'utf8')), data = Buffer.concat(blobs);
  const h = Buffer.alloc(127);
  h.write('PMTiles', 0, 'ascii'); h.writeUInt8(3, 7);
  const u64 = (v, at) => h.writeBigUInt64LE(BigInt(v), at);
  const dirOff = 127, mdOff = dirOff + root.length, leafOff = mdOff + md.length, dataOff = leafOff + leaves.length;
  u64(dirOff, 8); u64(root.length, 16); u64(mdOff, 24); u64(md.length, 32); u64(leafOff, 40); u64(leaves.length, 48);
  u64(dataOff, 56); u64(data.length, 64); u64(list.length, 72); u64(runs.length, 80); u64(blobs.length, 88);
  h.writeUInt8(1, 96); h.writeUInt8(2, 97); h.writeUInt8(IMG ? 1 : BR ? 3 : 2, 98); h.writeUInt8(TT, 99);   /* clustered, gzip directories, the tiles' gzip or Brotli (images: none), the tile type */
  const zs = list.map(t => t.z);
  h.writeUInt8(meta.minzoom != null ? meta.minzoom : Math.min(...zs), 100); h.writeUInt8(meta.maxzoom != null ? meta.maxzoom : Math.max(...zs), 101);
  const e7 = v => Math.round(v * 1e7), b = meta.bounds || [-180, -85, 180, 85], c = meta.center || [0, 0, 0];
  h.writeInt32LE(e7(b[0]), 102); h.writeInt32LE(e7(b[1]), 106); h.writeInt32LE(e7(b[2]), 110); h.writeInt32LE(e7(b[3]), 114);
  h.writeUInt8(c[2], 118); h.writeInt32LE(e7(c[0]), 119); h.writeInt32LE(e7(c[1]), 123);
  return Buffer.concat([h, root, md, leaves, data]);
}

/* ---------------------------------------------------------------- the tiler */
/* Web Mercator: a point's position in zoom-0 "world" units 0..1 */
function lonLatToWorld(lon, lat) {
  const s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180);
  return [(lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
}
function tileRange(bounds, z) {
  const n = Math.pow(2, z), a = lonLatToWorld(bounds[0], bounds[3]), b = lonLatToWorld(bounds[2], bounds[1]);
  return { x0: Math.floor(a[0] * n), y0: Math.floor(a[1] * n), x1: Math.min(n - 1, Math.floor(b[0] * n)), y1: Math.min(n - 1, Math.floor(b[1] * n)) };
}
/* Douglas-Peucker on [[x, y], …] */
function simplify(pts, tol) {
  if (pts.length < 3 || tol <= 0) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]], t2 = tol * tol;
  while (st.length) {
    const [a, b] = st.pop(); let md = -1, mi = -1;
    const ax = pts[a][0], ay = pts[a][1], dx = pts[b][0] - ax, dy = pts[b][1] - ay, L = dx * dx + dy * dy;
    for (let i = a + 1; i < b; i++) {
      let px = pts[i][0] - ax, py = pts[i][1] - ay, d;
      if (L > 0) { const t = Math.max(0, Math.min(1, (px * dx + py * dy) / L)); px -= t * dx; py -= t * dy; }
      d = px * px + py * py; if (d > md) { md = d; mi = i; }
    }
    if (md > t2) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return pts.filter((p, i) => keep[i]);
}
/* a line cut to the box [x0, y0, x1, y1]: its parts inside (Liang-Barsky on each segment) */
function clipLine(pts, x0, y0, x1, y1) {
  const parts = []; let cur = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    let ax = pts[i][0], ay = pts[i][1], bx = pts[i + 1][0], by = pts[i + 1][1], t0 = 0, t1 = 1;
    const dx = bx - ax, dy = by - ay, P = [-dx, dx, -dy, dy], Q = [ax - x0, x1 - ax, ay - y0, y1 - ay];
    let ok = true;
    for (let k = 0; k < 4 && ok; k++) {
      if (P[k] === 0) { if (Q[k] < 0) ok = false; }
      else { const r = Q[k] / P[k]; if (P[k] < 0) { if (r > t1) ok = false; else if (r > t0) t0 = r; } else { if (r < t0) ok = false; else if (r < t1) t1 = r; } }
    }
    if (!ok) { if (cur) { parts.push(cur); cur = null; } continue; }
    const p = [ax + t0 * dx, ay + t0 * dy], q = [ax + t1 * dx, ay + t1 * dy];
    if (!cur) cur = [p];
    cur.push(q);
    if (t1 < 1) { parts.push(cur); cur = null; }
  }
  if (cur) parts.push(cur);
  return parts.filter(p => p.length > 1);
}
/* a ring cut to the box (Sutherland-Hodgman, one edge of the box at a time) */
function clipRing(ring, x0, y0, x1, y1) {
  const edge = (pts, inside, cross) => {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length], pi = inside(p), qi = inside(q);
      if (pi) out.push(p);
      if (pi !== qi) out.push(cross(p, q));
    }
    return out;
  };
  const lerpX = (p, q, x) => [x, p[1] + (q[1] - p[1]) * (x - p[0]) / (q[0] - p[0])], lerpY = (p, q, y) => [p[0] + (q[0] - p[0]) * (y - p[1]) / (q[1] - p[1]), y];
  let r = ring;
  r = edge(r, p => p[0] >= x0, (p, q) => lerpX(p, q, x0)); if (!r.length) return r;
  r = edge(r, p => p[0] <= x1, (p, q) => lerpX(p, q, x1)); if (!r.length) return r;
  r = edge(r, p => p[1] >= y0, (p, q) => lerpY(p, q, y0)); if (!r.length) return r;
  r = edge(r, p => p[1] <= y1, (p, q) => lerpY(p, q, y1));
  return r;
}
function dedupe(pts) { const o = []; pts.forEach(p => { const l = o[o.length - 1]; if (!l || l[0] !== p[0] || l[1] !== p[1]) o.push(p); }); return o; }
function ringArea(r) { let a = 0; for (let k = 0; k < r.length; k++) { const p = r[k], q = r[(k + 1) % r.length]; a += p[0] * q[1] - q[0] * p[1]; } return a / 2; }

class Tiler {
  /* o: { buffer (units of the 4096 extent, default 64), tol (simplification at max zoom, units), maxzoom } */
  constructor(o) { this.o = Object.assign({ buffer: 64, tol: 1, maxzoom: 14 }, o || {}); this.layers = {}; this.order = []; }
  layer(name, opts) { if (!this.layers[name]) { this.layers[name] = Object.assign({ name, feats: [] }, opts || {}); this.order.push(name); } return this.layers[name]; }
  /* f: { type: 'point' | 'line' | 'polygon', geom in world units (point [x, y]; line [[x, y], …]; polygon [ring, …]),
     props, minzoom, maxzoom, id? }; the bbox is kept for the tile search */
  add(layer, f) {
    const L = this.layer(layer), pts = f.type === 'point' ? [f.geom] : f.type === 'line' ? f.geom : f.geom[0];
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    pts.forEach(p => { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; });
    f.bb = [x0, y0, x1, y1]; L.feats.push(f);
  }
  /* an index per layer and zoom: the features by the tiles their bbox meets */
  index(z) {
    const n = Math.pow(2, z), b = this.o.buffer / 4096 / n, ix = {};
    this.order.forEach(name => {
      const m = new Map(); ix[name] = m;
      this.layers[name].feats.forEach((f, i) => {
        if (z < (f.minzoom || 0) || z > (f.maxzoom != null ? f.maxzoom : 99)) return;
        const tx0 = Math.floor((f.bb[0] - b) * n), tx1 = Math.floor((f.bb[2] + b) * n), ty0 = Math.floor((f.bb[1] - b) * n), ty1 = Math.floor((f.bb[3] + b) * n);
        if (f.type === 'point') { const k = Math.floor(f.bb[0] * n) + ',' + Math.floor(f.bb[1] * n); if (!m.has(k)) m.set(k, []); m.get(k).push(i); return; }
        for (let x = tx0; x <= tx1; x++) for (let y = ty0; y <= ty1; y++) { const k = x + ',' + y; if (!m.has(k)) m.set(k, []); m.get(k).push(i); }
      });
    });
    return ix;
  }
  /* the tile (z, x, y) as MVT layers (empty layers left out) */
  tile(z, x, y, ix) {
    const n = Math.pow(2, z), k = x + ',' + y;
    const tol0 = this.o.tol * Math.pow(2, Math.max(0, Math.min(3, (this.o.maxzoom - z)))) * (z < this.o.maxzoom ? 1.5 : 1);
    const R = p => [Math.round(p[0]), Math.round(p[1])];
    const out = [];
    this.order.forEach(name => {
      /* (2026-12-13) a layer's own extent (the building parts' 16384 at the max zoom: a clock's dial, a pinnacle, a
         column of a meter, at ~0.2 m in London; tol stays in units of 4096, scaled) */
      const L = this.layers[name], E = z >= this.o.maxzoom && L.extent ? L.extent : 4096, B = this.o.buffer * E / 4096, T = p => [(p[0] * n - x) * E, (p[1] * n - y) * E];
      const ids = (ix[name] && ix[name].get(k)) || [], feats = [], tol = tol0 * (L.tolMul || 1) * E / 4096;
      /* (0.8.11, G1b: a layer's tiny: below the max zoom, polygons smaller and lines shorter than this many units (of
         the 4096) left out: under a quarter of a pixel on a 512-pixel tile, unseen; the max zoom keeps them all) */
      const tiny = z < this.o.maxzoom ? (L.tiny || 0) : 0;   /* (a layer's tolMul: its own simplification, × the zoom's) */
      ids.forEach(i => {
        const f = L.feats[i];
        if (f.type === 'point') { const p = R(T(f.geom)); feats.push({ id: f.id, type: 'point', geom: p, props: f.props }); return; }
        if (f.type === 'line') {
          const pts = f.geom.map(T);
          clipLine(pts, -B, -B, E + B, E + B).forEach(part => {
            const s = dedupe(simplify(part, tol).map(R)); if (s.length < 2) return;
            if (tiny) { let len = 0; for (let i = 1; i < s.length && len < Math.sqrt(tiny) * 2; i++) len += Math.hypot(s[i][0] - s[i - 1][0], s[i][1] - s[i - 1][1]); if (len < Math.sqrt(tiny) * 2) return; }
            feats.push({ id: f.id, type: 'line', geom: s, props: f.props });
          });
          return;
        }
        const rings = [];
        f.geom.forEach((ring, ri) => {
          let r = ring.map(T); if (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r = r.slice(0, -1);
          r = clipRing(r, -B, -B, E + B, E + B); if (r.length < 3) return;
          r = dedupe(simplify(r.concat([r[0]]), tol).map(R)); if (r.length > 1 && r[0][0] === r[r.length - 1][0] && r[0][1] === r[r.length - 1][1]) r.pop();
          if (r.length < 3 || Math.abs(ringArea(r)) < Math.max(1, tiny)) { if (ri === 0) rings.length = 0; return; }
          if (ri === 0 || rings.length) rings.push(r);
        });
        if (rings.length) feats.push({ id: f.id, type: 'polygon', geom: rings, props: f.props });
      });
      if (L.sort) feats.sort(L.sort);
      if (feats.length) out.push({ name, features: feats, noIds: L.noIds, sortValues: L.sortValues, extent: E !== 4096 ? E : undefined });
    });
    return out;
  }
}

/* ---------------------------------------------------------------- reading it back with the page's own library */
async function open(buf) {
  const ctx = { console, TextDecoder, DecompressionStream: globalThis.DecompressionStream, Response: globalThis.Response, Blob: globalThis.Blob, fetch: globalThis.fetch, Headers: globalThis.Headers, setTimeout, clearTimeout, AbortController, Uint8Array, ArrayBuffer, DataView };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src', 'vendor', 'pmtiles.js'), 'utf8') + '\n;this.pmtiles = pmtiles;', ctx);
  const src = { getKey: () => 'archive', getBytes: async (off, len) => { const b = buf.subarray(off, off + len); return { data: b.buffer.slice(b.byteOffset, b.byteOffset + b.length) }; } };
  /* (Brotli tiles by node's own zlib; the rest by PMTiles' default) */
  const P0 = new ctx.pmtiles.PMTiles(src), def = P0.decompress;
  return new ctx.pmtiles.PMTiles(src, undefined, (b, c) => c === 3 ? Promise.resolve((u => u.buffer.slice(u.byteOffset, u.byteOffset + u.length))(zlib.brotliDecompressSync(Buffer.from(b)))) : def(b, c));
}
/* probes: [[z, x, y], …] → how many came back with data */
async function check(buf, probes) {
  const p = await open(buf), h = await p.getHeader(), md = await p.getMetadata();
  const out = { minZoom: h.minZoom, maxZoom: h.maxZoom, tiles: h.numAddressedTiles, layers: (md.vector_layers || []).map(l => l.id), found: 0 };
  for (const t of probes || []) { const r = await p.getZxy(t[0], t[1], t[2]); if (r && r.data && r.data.byteLength > 20) out.found++; }
  return out;
}

/* a tile compressed as pmtiles() would (for a caller that frees the raw bytes as it goes: o.packed) */
function packTile(data, brotli) { return brotli ? br(data) : gz(data); }
module.exports = { packTile, mvt, pmtiles, zxyToTileId, lonLatToWorld, tileRange, simplify, clipLine, clipRing, Tiler, open, check, varint };
