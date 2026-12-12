#!/usr/bin/env node
/* =====================================================================
   tools/terrain_pack.js : THE TERRAIN'S TILES INTO ONE ARCHIVE (2026-12-12; notes/A_terrain.md). The folders
   tools/terrain_build.py wrote (<dir>/<z>/<x>/<y>.webp, Terrain-RGB at 512 px, and <dir>/terrain.json) into one
   PMTiles archive of WebP tiles (tile type 4, stored as they are); several areas' folders join (a tile two areas share,
   at the low zooms, is taken from the first that has it). Metadata: the areas, their boxes, the encoding, the credit.

     node tools/terrain_pack.js <out.pmtiles> <dir>…
   ===================================================================== */
'use strict';
const fs = require('fs'), path = require('path'), W = require('./pmtiles_writer.js');
const [out, ...dirs] = process.argv.slice(2);
if (!out || !dirs.length) { console.error('usage: node tools/terrain_pack.js <out.pmtiles> <dir>…'); process.exit(1); }
const seen = new Map(), areas = []; let tileSize = 512, attribution = '';
for (const dir of dirs) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'terrain.json'), 'utf8'));
  areas.push({ area: j.area, box: j.box, minzoom: j.minzoom, maxzoom: j.maxzoom }); tileSize = j.tileSize; if (attribution.indexOf(j.attribution) < 0) attribution = attribution ? attribution + '; ' + j.attribution : j.attribution;
  for (const z of fs.readdirSync(dir).filter(n => /^\d+$/.test(n)).map(Number))
    for (const x of fs.readdirSync(path.join(dir, String(z))).filter(n => /^\d+$/.test(n)))
      for (const f of fs.readdirSync(path.join(dir, String(z), x)).filter(n => /^\d+\.webp$/.test(n))) {
        const k = z + '/' + x + '/' + parseInt(f, 10); if (seen.has(k)) continue;
        seen.set(k, { z, x: +x, y: parseInt(f, 10), data: fs.readFileSync(path.join(dir, String(z), x, f)) });
      }
}
const tiles = [...seen.values()], zs = tiles.map(t => t.z);
/* (MapLibre asks every area for the archive's deepest zoom: an area built shallower would draw flat there) */
if (new Set(areas.map(a => a.maxzoom)).size > 1) { console.error('terrain_pack: the areas\' maxzoom differ (' + areas.map(a => a.area + ' ' + a.maxzoom).join(', ') + '): build them to the same --maxz'); process.exit(1); }
const bounds = [Math.min(...areas.map(a => a.box[0])), Math.min(...areas.map(a => a.box[1])), Math.max(...areas.map(a => a.box[2])), Math.max(...areas.map(a => a.box[3]))];
const meta = { name: 'continuity terrain', format: 'webp', type: 'baselayer', encoding: 'mapbox', tileSize, minzoom: Math.min(...zs), maxzoom: Math.max(...zs),
  attribution, bounds, areas };
const buf = W.pmtiles(tiles, meta, { tileType: 4, bounds });
fs.writeFileSync(out, buf);
console.log(out + ': ' + tiles.length + ' tiles from ' + areas.map(a => a.area).join(', ') + ', ' + (buf.length / 1e6).toFixed(1) + ' MB');
