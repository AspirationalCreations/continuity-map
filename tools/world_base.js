#!/usr/bin/env node
/* =====================================================================
   tools/world_base.js : G3, THE WORLD BASE ARCHIVE (notes/A_g3.md). Two steps:

     node tools/world_base.js --in <dir>          a zoom-4 tile's NDJSON (tools/world_base.py) → <dir>/tiles.bin
                                                  (its tiles z4-9, MVT, each inside the tile) and <dir>/low.ndjson
                                                  (its features for zooms 0-3)
     node tools/world_base.js --merge <out.pmtiles> <dir> [<dir> …]
                                                  every dir's tiles.bin, and zooms 0-3 from every low.ndjson, into one
                                                  PMTiles archive with Brotli tiles (layers water, waterway,
                                                  transportation in the OpenMapTiles schema's names, field class)

   tiles.bin: records of [z u8][x u32][y u32][length u32][MVT bytes], little-endian.
   ===================================================================== */
'use strict';
const fs = require('fs'), path = require('path');
const W = require('./pmtiles_writer');
const LAYERS = ['water', 'waterway', 'transportation'], MAXZ = 9;

function tiler(maxzoom) {
  const T = new W.Tiler({ maxzoom, buffer: 16, tol: 1 });
  LAYERS.forEach(n => T.layer(n, { noIds: true, sortValues: true, tiny: 16 }));
  return T;
}
function addRow(T, r) {
  const g = r.geom, props = { class: r.class };
  const ring = rr => rr.map(p => W.lonLatToWorld(p[0], p[1]));
  const poly = p => T.add(r.layer, { type: 'polygon', geom: p.map(ring), props, minzoom: r.minzoom, maxzoom: r.maxzoom, id: null });
  const line = p => T.add(r.layer, { type: 'line', geom: ring(p), props, minzoom: r.minzoom, maxzoom: r.maxzoom, id: null });
  const one = h => { if (h.type === 'Polygon') poly(h.coordinates); else if (h.type === 'MultiPolygon') h.coordinates.forEach(poly);
    else if (h.type === 'LineString') line(h.coordinates); else if (h.type === 'MultiLineString') h.coordinates.forEach(line);
    else if (h.type === 'GeometryCollection') h.geometries.forEach(one); };
  one(g);
}
function eachLine(file, fn) {
  if (!fs.existsSync(file)) return;
  const fd = fs.openSync(file, 'r'), buf = Buffer.alloc(1 << 24); let rest = '', n;
  while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) { const s = rest + buf.toString('utf8', 0, n), ls = s.split('\n'); rest = ls.pop(); ls.forEach(l => { if (l) fn(l); }); }
  fs.closeSync(fd); if (rest) fn(rest);
}

function shard(dir) {
  const info = JSON.parse(fs.readFileSync(path.join(dir, 'base.json'), 'utf8')), [tz, tx, ty] = info.tile.split('/').map(Number);
  const T = tiler(MAXZ), low = fs.openSync(path.join(dir, 'low.ndjson'), 'w'), t0 = Date.now(); let n = 0;
  eachLine(path.join(dir, 'base.ndjson'), l => { const r = JSON.parse(l); if (r.minzoom < tz) fs.writeSync(low, l + '\n'); if (r.maxzoom >= tz) addRow(T, Object.assign(r, { minzoom: Math.max(r.minzoom, tz) })); n++; });
  fs.closeSync(low);
  const out = fs.openSync(path.join(dir, 'tiles.bin'), 'w'), perZ = {}; let bytes = 0;
  for (let z = tz; z <= MAXZ; z++) {
    const ix = T.index(z), f = Math.pow(2, z - tz); perZ[z] = 0;
    for (let x = tx * f; x < (tx + 1) * f; x++) for (let y = ty * f; y < (ty + 1) * f; y++) {
      const L = T.tile(z, x, y, ix); if (!L.length) continue;
      const data = W.mvt(L), h = Buffer.alloc(13); h.writeUInt8(z, 0); h.writeUInt32LE(x, 1); h.writeUInt32LE(y, 5); h.writeUInt32LE(data.length, 9);
      fs.writeSync(out, h); fs.writeSync(out, data); perZ[z]++; bytes += data.length;
    }
  }
  fs.closeSync(out);
  console.log(info.tile + ': ' + n + ' rows, tiles ' + JSON.stringify(perZ) + ', ' + (bytes / 1e6).toFixed(1) + ' MB raw (' + Math.round((Date.now() - t0) / 1000) + ' s)');
}

function merge(out, dirs) {
  const tiles = [], T = tiler(3), t0 = Date.now(); let release = '';
  dirs.forEach(d => {
    const bin = path.join(d, 'tiles.bin');
    if (fs.existsSync(path.join(d, 'base.json'))) release = JSON.parse(fs.readFileSync(path.join(d, 'base.json'), 'utf8')).release;
    eachLine(path.join(d, 'low.ndjson'), l => addRow(T, JSON.parse(l)));
    if (!fs.existsSync(bin)) return;
    const b = fs.readFileSync(bin);
    for (let o = 0; o < b.length;) { const z = b.readUInt8(o), x = b.readUInt32LE(o + 1), y = b.readUInt32LE(o + 5), len = b.readUInt32LE(o + 9); tiles.push({ z, x, y, data: b.subarray(o + 13, o + 13 + len) }); o += 13 + len; }
  });
  for (let z = 0; z <= 3; z++) {
    const ix = T.index(z), n = Math.pow(2, z);
    for (let x = 0; x < n; x++) for (let y = 0; y < n; y++) { const L = T.tile(z, x, y, ix); if (L.length) tiles.push({ z, x, y, data: W.mvt(L) }); }
  }
  const meta = { name: 'Continuity world base', format: 'pbf', type: 'baselayer', version: '1', minzoom: 0, maxzoom: MAXZ, bounds: [-180, -85.05, 180, 85.05], center: [0, 20, 2],
    attribution: '© Overture Maps Foundation ' + release + ': OpenStreetMap contributors (ODbL), Daylight, TomTom, Esri Community Maps contributors and others',
    vector_layers: LAYERS.map(id => ({ id, fields: { class: 'String' }, minzoom: 0, maxzoom: MAXZ })) };
  const buf = W.pmtiles(tiles, meta, { brotli: true });
  fs.writeFileSync(out, buf);
  const perZ = {}; tiles.forEach(t => { perZ[t.z] = (perZ[t.z] || 0) + 1; });
  console.log(out + ': ' + tiles.length + ' tiles ' + JSON.stringify(perZ) + ', ' + (buf.length / 1e6).toFixed(1) + ' MB (' + Math.round((Date.now() - t0) / 1000) + ' s)');
}

if (require.main === module) {
  const a = process.argv.slice(2);
  if (a[0] === '--in' && a[1]) shard(a[1]);
  else if (a[0] === '--merge' && a.length > 2) merge(a[1], a.slice(2));
  else { console.error('usage: --in <dir> | --merge <out.pmtiles> <dir>…'); process.exit(1); }
}
