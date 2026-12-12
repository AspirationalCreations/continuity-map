#!/usr/bin/env node
/* =====================================================================
   tools/world_cover_pack.js : THE LAND COVER'S TILES INTO ONE ARCHIVE (G3, 2026-12-12; notes/A_g3.md). The folder
   tools/world_cover.py wrote (<dir>/<z>/<x>/<y>.png) into a PMTiles archive of PNG tiles (tile type 2, stored as
   they are), with its metadata: ESA WorldCover 2021 v200's credit, the classes and their colors.

     node tools/world_cover_pack.js <dir> <out.pmtiles>
   ===================================================================== */
'use strict';
const fs = require('fs'), path = require('path'), W = require('./pmtiles_writer.js');
const [dir, out] = process.argv.slice(2);
if (!dir || !out) { console.error('usage: node tools/world_cover_pack.js <dir> <out.pmtiles>'); process.exit(1); }
const tiles = []; let bytes = 0; const byZ = {};
for (const z of fs.readdirSync(dir).filter(n => /^\d+$/.test(n)).map(Number).sort((a, b) => a - b))
  for (const x of fs.readdirSync(path.join(dir, String(z))).filter(n => /^\d+$/.test(n)))
    for (const f of fs.readdirSync(path.join(dir, String(z), x)).filter(n => /^\d+\.png$/.test(n))) {
      const data = fs.readFileSync(path.join(dir, String(z), x, f));
      tiles.push({ z, x: +x, y: parseInt(f, 10), data }); bytes += data.length; byZ[z] = (byZ[z] || 0) + 1;
    }
const zs = tiles.map(t => t.z);
const meta = { name: 'continuity world cover', format: 'png', type: 'baselayer', minzoom: Math.min(...zs), maxzoom: Math.max(...zs),
  attribution: 'ESA WorldCover 2021 v200 (CC BY 4.0)', bounds: [-180, -85, 180, 85], center: [0, 20, 2],
  classes: { 10: 'tree cover', 20: 'shrubland', 30: 'grassland', 40: 'cropland', 50: 'built-up', 60: 'bare or sparse', 70: 'snow and ice', 80: 'water', 90: 'herbaceous wetland', 95: 'mangroves', 100: 'moss and lichen' } };
const buf = W.pmtiles(tiles, meta, { tileType: 2 });
fs.writeFileSync(out, buf);
console.log(out + ': ' + tiles.length + ' tiles ' + JSON.stringify(byZ) + ', ' + (buf.length / 1e6).toFixed(1) + ' MB (tiles ' + (bytes / 1e6).toFixed(1) + ' MB)');
