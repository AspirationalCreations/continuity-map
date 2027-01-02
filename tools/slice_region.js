#!/usr/bin/env node
/* =====================================================================
   tools/slice_region.js : THE SCALE TEST'S ARCHIVES (after 0.8.6; notes/A_slice.md, the scale test plan, S2). A
   region's units (tools/slice_build.py --region: Michigan's counties, Belgium's arrondissements, each an area folder
   with its stage output) become two archives: the units whose seeds are urban (tools/slice_tiles.js's rule: more than
   URBAN a km2) at max zoom 14, the others at 13, as the slice's areas are; each a source of its own in the page.

     node tools/slice_region.js --region michigan --data <data>/<release> [--work <dir>] [--out <dir>]

   Memory and the creator's PC turning off: nothing holds a region whole.
     1. bucket   every unit's features go to the zoom-10 tiles they meet (grown by a margin), one folder of NDJSON a
                 tile (<work>/<group>/<x>_<y>/); the group's streets (one sorted list: the seeds' s), bounds, counts
                 and sources to <work>/<group>/group.json; then <work>/bucketed.json (redone whole if missing).
     2. tiles    each bucket's tiles from zoom 10 up, by tools/slice_tiles.js's make() (the same rules as an area's),
                 kept only inside the bucket, written to its tiles.bin; zooms 8-9 from one pass over the group's
                 major roads, water and places (low.bin). A bucket with its tiles.bin is skipped on a rerun.
     3. archive  the tiles into slice_<region>_<group>.pmtiles (leaf directories by tools/pmtiles_writer.js) and the
                 region's manifest slice_<region>.json (its areas, places and streets: build.js --regions adds them
                 to the page's map/slice.js), in --out (default <data>/archives: never the repository).
   ===================================================================== */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib'), { StringDecoder } = require('string_decoder');
const W = require('./pmtiles_writer.js'), ST = require('./slice_tiles.js'), SF = require('../src/data/seed_format.js');
const ARG = k => { const i = process.argv.indexOf('--' + k); return i >= 0 ? process.argv[i + 1] : null; };
const URBAN = 300, BZ = 10, LOWZ = 9;
const NOLOW = { landuse: 1, ground: 1, aero: 1, street: 1, planting: 1 };   /* (nothing of theirs at zooms 8-9) */
/* a city by what it is (G2, proving run 2: a Soviet city's large slabs are few seeds a km2): in the reach of a locality
   of CITY_POP people or more (a disc of CITY_DENSITY people a km2 around its point), a zoom-10 tile is a city when its
   large buildings (BIG_M2 or more) are at least BIG a km2 and BIG_SHARE of its seeds. Measured (A_g2.md): Novosibirsk's
   districts 6.7-18.5 large a km2, 5.8-12% of seeds; Benelux's suburbs under URBAN mostly 3.5-5% (they stay countryside) */
const CITY_POP = 100000, CITY_DENSITY = 3000, BIG_M2 = 600, BIG = 6, BIG_SHARE = 0.05, CORE = 1000, CORE_Z = 13;
const REGIONS = {
  michigan: { label: 'Michigan', style: 'us', country: 'US', region: 'US-MI' },
  belgium: { label: 'Belgium', style: 'be', country: 'BE', region: 'BE' },
  benelux: { label: 'Belgium and the Netherlands', style: 'be', country: 'BE', region: 'BE' },   /* (G2: by cells; one look for both, a code a tile later) */
  novosibirsk: { label: 'Novosibirsk Oblast', style: 'su', country: 'RU', region: 'RU-NVS' },   /* (G2 proving run 2) */
  nile: { label: 'The Nile Delta', style: 'generic', country: 'EG', region: null },   /* (G2 proving run 3: dense) */
  sakha: { label: 'Sakha (Yakutia)', style: 'su', country: 'RU', region: 'RU-SA' },   /* (G2 proving run 3: sparse) */
  newyork: { label: 'New York State', style: 'us', country: 'US', region: 'US-NY' },   /* (the landmark cities, 2026-12-12) */
  dc: { label: 'Washington, DC', style: 'us', country: 'US', region: 'US-DC' },
  rome: { label: 'Rome', style: 'generic', country: 'IT', region: null },
  berlin: { label: 'Berlin', style: 'generic', country: 'DE', region: null },
  london: { label: 'London', style: 'generic', country: 'GB', region: null, city: true, parkRest: true },   /* (2026-12-22: notes/A_london.md; parkRest: a half mapped park's other ground is lawn, 10_parks.sql) */
  /* G5's test areas (a look each; tools/slice_build.py's REGIONS) */
  g5_concord: { label: 'Concord, Massachusetts', style: 'us', country: 'US', region: 'US-MA' },
  g5_athens: { label: 'Athens, Georgia', style: 'us', country: 'US', region: 'US-GA' },
  g5_paloalto: { label: 'Palo Alto, California', style: 'us', country: 'US', region: 'US-CA' },
  g5_tucson: { label: 'Tucson, Arizona', style: 'us', country: 'US', region: 'US-AZ' },
  g5_leeds: { label: 'Headingley, Leeds', style: 'generic', country: 'GB', region: null },
  g5_vernon: { label: 'Vernon, Normandy', style: 'generic', country: 'FR', region: 'FR-NOR' },
  g5_uppsala: { label: 'Uppsala', style: 'generic', country: 'SE', region: null },
  g5_freiburg: { label: 'Freiburg', style: 'generic', country: 'DE', region: null },
  g5_ibadan: { label: 'Ibadan', style: 'generic', country: 'NG', region: null },
  g5_nairobi: { label: 'Nairobi', style: 'generic', country: 'KE', region: null },
  g5_amman: { label: 'Amman', style: 'generic', country: 'JO', region: null },
  g5_jaipur: { label: 'Jaipur', style: 'generic', country: 'IN', region: null },
  g5_seoul: { label: 'The center of Seoul', style: 'generic', country: 'KR', region: null, city: true, parkRest: true },   /* South Korea (2026-12-29; notes/A_seoul.md) */
  g5_nerima: { label: 'Nerima, Tokyo', style: 'generic', country: 'JP', region: null },
  g5_tokyo: { label: 'The center of Tokyo', style: 'generic', country: 'JP', region: null, city: true, parkRest: true },   /* (Japan, 2026-12-29: notes/A_tokyo.md) */
  g5_tokyoasakusa: { label: 'Ueno and Asakusa, Tokyo', style: 'generic', country: 'JP', region: null, city: true, parkRest: true },
  g5_tokyowest: { label: 'Shinjuku and Shibuya, Tokyo', style: 'generic', country: 'JP', region: null, city: true, parkRest: true },
  g5_kyotowest: { label: 'Nijo castle and To-ji, Kyoto', style: 'generic', country: 'JP', region: null, city: true, parkRest: true },
  g5_kyoto: { label: 'Gion and Higashiyama, Kyoto', style: 'generic', country: 'JP', region: null, city: true, parkRest: true },
  g5_osakasouth: { label: 'Shinsekai, Tennoji and Shitenno-ji, Osaka', style: 'generic', country: 'JP', region: null, city: true, parkRest: true },
  g5_kyotostation: { label: 'Kyoto Station, Higashi Hongan-ji and Karasuma, Kyoto', style: 'generic', country: 'JP', region: null, city: true, parkRest: true },
  g5_kyotokinkaku: { label: 'Kinkaku-ji and Kinugasa, Kyoto', style: 'generic', country: 'JP', region: null, city: true, parkRest: true },
  g5_kyotoginkaku: { label: 'Ginkaku-ji and the Philosopher\'s Path, Kyoto', style: 'generic', country: 'JP', region: null, city: true, parkRest: true },
  g5_osaka: { label: 'Dotonbori to the castle, Osaka', style: 'generic', country: 'JP', region: null, city: true, parkRest: true },
  g5_coyoacan: { label: 'Coyoacan, Mexico City', style: 'generic', country: 'MX', region: null },
  g5_aix: { label: 'Aix-en-Provence', style: 'generic', country: 'FR', region: 'FR-PAC' },
  g5_paris: { label: 'Paris 15e', style: 'generic', country: 'FR', region: 'FR-IDF' },
  g5_almaty: { label: 'Almaty', style: 'generic', country: 'KZ', region: null },
  g5_harbin: { label: 'Harbin', style: 'generic', country: 'CN', region: 'CN-HL' },
  g5_rabat: { label: 'Rabat', style: 'generic', country: 'MA', region: null },
  g5_joburg: { label: 'Johannesburg', style: 'generic', country: 'ZA', region: null },
  g5_vienna: { label: 'Innere Stadt, Vienna', style: 'generic', country: 'AT', region: null, city: true },
  g5_viennagurtel: { label: 'Margareten, Meidling and Favoriten on the Gürtel, Vienna', style: 'generic', country: 'AT', region: null, city: true },
  g5_viennawest: { label: 'Neubau, Josefstadt, Ottakring and Hernals on the western Gürtel, Vienna', style: 'generic', country: 'AT', region: null, city: true },
  g5_viennabelvedere: { label: 'The Belvedere and the Schwarzenbergplatz\'s south, Vienna', style: 'generic', country: 'AT', region: null, city: true },
  g5_viennaeast: { label: 'Landstraße and the Leopoldstadt with the Prater, Vienna', style: 'generic', country: 'AT', region: null, city: true, parkRest: true },
  g5_viennaschoenbrunn: { label: 'Schönbrunn and Hietzing, Vienna', style: 'generic', country: 'AT', region: null, city: true },
  g5_innsbruck: { label: 'Innsbruck', style: 'generic', country: 'AT', region: null },
  g5_hallstatt: { label: 'Hallstatt', style: 'generic', country: 'AT', region: null },
  g5_whitehouse: { label: 'The White House, Washington', style: 'us', country: 'US', region: 'US-DC' },
  g5_wallst: { label: 'Wall Street, New York', style: 'us', country: 'US', region: 'US-NY' },
  g5_manhattan: { label: 'Lower and Midtown Manhattan, New York', style: 'us', country: 'US', region: 'US-NY', city: true },
  g5_toronto: { label: 'Toronto', style: 'us', country: 'CA', region: 'CA-ON', city: true, parkRest: true },   /* CANADA (notes/A_canada.md) */
  g5_montreal: { label: 'Montreal', style: 'us', country: 'CA', region: 'CA-QC', city: true, parkRest: true },
  g5_ottawa: { label: 'Ottawa', style: 'us', country: 'CA', region: 'CA-ON', city: true, parkRest: true },
  g5_prague: { label: 'Old Town and the Castle, Prague', style: 'generic', country: 'CZ', region: null },
  g5_london: { label: 'Westminster and the City, London', style: 'generic', country: 'GB', region: null },
  g5_berlin: { label: 'Mitte, Berlin', style: 'generic', country: 'DE', region: null },
  g5_budapest: { label: 'Budapest, the Parliament and the castle', style: 'generic', country: 'HU', region: null },
  g5_paris_lm: { label: 'The Louvre and the Cité, Paris', style: 'generic', country: 'FR', region: 'FR-IDF' },
  g5_pariscenter: { label: 'The center of Paris', style: 'generic', country: 'FR', region: 'FR-IDF', city: true },
  g5_kremlin: { label: 'The Kremlin and Red Square, Moscow', style: 'generic', country: 'RU', region: null },
  g5_gardenring: { label: 'Moscow within the Garden Ring', style: 'generic', country: 'RU', region: null, city: true, parkRest: true },
  g5_leninhills: { label: 'The Lenin Hills and Luzhniki, Moscow', style: 'generic', country: 'RU', region: null, city: true, parkRest: true },
  g5_spb: { label: 'The Winter Palace and the Spilled Blood, St. Petersburg', style: 'generic', country: 'RU', region: null },
  g5_leningrad: { label: 'The center of Leningrad', style: 'generic', country: 'RU', region: null, city: true, parkRest: true },
  g5_istanbul: { label: 'The old city of Istanbul, Galata', style: 'generic', country: 'TR', region: null },
  rome_centro: { label: 'The historic center of Rome', style: 'generic', country: 'IT', region: null, city: true, parkRest: true },   /* (2027-01-01: notes/A_rome.md) */
  g5_rome: { label: 'The Forum and the Palatine, Rome', style: 'generic', country: 'IT', region: null },
  g5_coruna: { label: 'A Coruna, the Marina and the old town', style: 'generic', country: 'ES', region: 'ES-GA' },
  g5_lisbon: { label: 'Lisbon, the Bairro Alto and the Chiado', style: 'generic', country: 'PT', region: null },
  g5_valletta: { label: 'Valletta, Merchants Street', style: 'generic', country: 'MT', region: null },
  g5_exarchia: { label: 'Exarchia, Athens', style: 'generic', country: 'GR', region: null },
  g5_islington: { label: 'Islington, London', style: 'generic', country: 'GB', region: null, city: true },
  g5_amsterdam: { label: 'Amsterdam, the Herengracht and the Jordaan', style: 'generic', country: 'NL', region: null, city: true },
  g5_helsinki: { label: 'Helsinki, the Senate Square and Kruununhaka', style: 'generic', country: 'FI', region: null, city: true },
  g5_giza: { label: 'The pyramids of Giza', style: 'generic', country: 'EG', region: null },
  /* (2027-01-01: notes/A_athens.md) */
  athens: { label: 'The center of Athens', style: 'generic', country: 'GR', region: null, city: true, parkRest: true },
  g5_cairo: { label: 'The center of Cairo', style: 'generic', country: 'EG', region: null, city: true, parkRest: true },   /* (2027-01-01: notes/A_cairo.md) */
  g5_acropolis: { label: 'The Acropolis and the Agora, Athens', style: 'generic', country: 'GR', region: null },
  g5_hanoi: { label: 'Hanoi', style: 'generic', country: 'VN', region: null },
  /* (New Zealand, 2026-12-29: notes/A_newzealand.md; parkRest: a half mapped park's other ground is lawn) */
  g5_auckland: { label: 'The center of Auckland', style: 'generic', country: 'NZ', region: 'NZ-AUK', city: true, parkRest: true },
  g5_wellington: { label: 'The center of Wellington', style: 'generic', country: 'NZ', region: 'NZ-WGN', city: true, parkRest: true },
  g5_christchurch: { label: 'The center of Christchurch', style: 'generic', country: 'NZ', region: 'NZ-CAN', city: true, parkRest: true },
  g5_sydney: { label: 'Central Sydney', style: 'generic', country: 'AU', region: 'AU-NSW', city: true, parkRest: true },   /* (Australia, 2026-12-29: notes/A_sydney.md) */
  g5_melbournecenter: { label: 'The center of Melbourne', style: 'generic', country: 'AU', region: 'AU-VIC', city: true, parkRest: true },   /* (Australia, 2026-12-29) */
  g5_melbourne: { label: 'Melbourne', style: 'generic', country: 'AU', region: null },
  g5_iowacity: { label: 'Iowa City, Iowa', style: 'us', country: 'US', region: 'US-IA' }
};
const GROUPS = { z14: { maxzoom: 14, label: 'cities' }, z13: { maxzoom: 13, label: 'countryside' } };

/* lines of an NDJSON file, one at a time (no whole file in memory) */
function eachLine(f, fn) {
  /* (G2: a cell's out/*.ndjson may be gzipped, .ndjson.gz, as the Earth run keeps them on Drive; the text decoded
     across the chunks' edges: a letter of two or more bytes cut by an edge (Cyrillic) was spoiled before) */
  if (!fs.existsSync(f) && fs.existsSync(f + '.gz')) f += '.gz';
  if (!fs.existsSync(f)) return;
  const dec = new StringDecoder('utf8'); let rest = '';
  const take = (b, n) => { const parts = (rest + dec.write(n == null ? b : b.subarray(0, n))).split('\n'); rest = parts.pop(); for (const l of parts) if (l) fn(l); };
  if (f.endsWith('.gz')) { const b = zlib.gunzipSync(fs.readFileSync(f)); for (let i = 0; i < b.length; i += 1 << 22) take(b.subarray(i, i + (1 << 22))); }
  else {
    const fd = fs.openSync(f, 'r'), buf = Buffer.alloc(1 << 22); let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) take(buf, n);
    fs.closeSync(fd);
  }
  rest += dec.end();
  if (rest) fn(rest);
}
function bboxOf(g) {
  let x0 = 180, y0 = 90, x1 = -180, y1 = -90;
  const walk = c => { if (typeof c[0] === 'number') { if (c[0] < x0) x0 = c[0]; if (c[0] > x1) x1 = c[0]; if (c[1] < y0) y0 = c[1]; if (c[1] > y1) y1 = c[1]; } else c.forEach(walk); };
  if (g.type === 'GeometryCollection') g.geometries.forEach(x => walk(x.coordinates)); else walk(g.coordinates);
  return [x0, y0, x1, y1];
}
const tileX = (lon, z) => Math.floor((lon + 180) / 360 * Math.pow(2, z));
const tileY = (lat, z) => { const s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180); return Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * Math.pow(2, z)); };
function tileBounds(z, x, y) {
  const n = Math.pow(2, z), lon = v => v / n * 360 - 180, lat = v => Math.atan(Math.sinh(Math.PI * (1 - 2 * v / n))) * 180 / Math.PI;
  return [lon(x), lat(y + 1), lon(x + 1), lat(y)];
}
/* the buckets a bbox meets, grown by M of a bucket (a feature drawn in a tile's buffer: buffer 64 of 4096) */
const M = 1 / 32;
function bucketsOf(b) {
  const n = Math.pow(2, BZ);
  const fx0 = (b[0] + 180) / 360 * n, fx1 = (b[2] + 180) / 360 * n, out = [];
  const fy = lat => { const s = Math.sin(lat * Math.PI / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n; };
  const fy0 = fy(b[3]), fy1 = fy(b[1]);
  for (let x = Math.max(0, Math.floor(fx0 - M)); x <= Math.floor(fx1 + M); x++) for (let y = Math.max(0, Math.floor(fy0 - M)); y <= Math.floor(fy1 + M); y++) out.push(x + '_' + y);
  return out;
}

/* a large feature cut to the buckets it meets (Sakha, 2026-12-12: the Lena's and the tundra lakes' polygons, copied
   whole into each of thousands of buckets, starved the runner of memory): split by halves of the bucket range,
   clipped at each split to the half grown by M (Sutherland-Hodgman for rings, cut segments for lines), so each
   bucket gets only its own piece, in O(n log k); a bucket's tiles clip again within it, so the drawing is the same */
function cutHalf(g, ax, v, lo) {   /* keep the side ax <= v (lo) or ax >= v */
  const inn = p => lo ? p[ax] <= v : p[ax] >= v, at = (a, b) => { const t = (v - a[ax]) / (b[ax] - a[ax]), q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; q[ax] = v; return q; };
  const ring = r => {
    const o = [];
    for (let i = 0; i < r.length - 1; i++) { const a = r[i], b = r[i + 1], ia = inn(a), ib = inn(b); if (ia) o.push(a); if (ia !== ib) o.push(at(a, b)); }
    if (o.length < 3) return null; o.push(o[0]); return o;
  };
  const line = l => {
    const out = []; let cur = null;
    for (let i = 0; i < l.length; i++) {
      const b = l[i], ib = inn(b);
      if (i > 0) { const a = l[i - 1], ia = inn(a); if (ia !== ib) { const q = at(a, b); if (ia) { cur.push(q); out.push(cur); cur = null; } else cur = [q]; } }
      if (ib) { if (!cur) cur = []; cur.push(b); }
    }
    if (cur) out.push(cur); return out.filter(x => x.length > 1);
  };
  const polys = ps => ps.map(rs => { const o = ring(rs[0]); if (!o) return null; return [o].concat(rs.slice(1).map(ring).filter(Boolean)); }).filter(Boolean);
  if (g.type === 'Polygon' || g.type === 'MultiPolygon') { const ps = polys(g.type === 'Polygon' ? [g.coordinates] : g.coordinates); return ps.length ? (ps.length === 1 ? { type: 'Polygon', coordinates: ps[0] } : { type: 'MultiPolygon', coordinates: ps }) : null; }
  if (g.type === 'LineString' || g.type === 'MultiLineString') { const ls = [].concat(...(g.type === 'LineString' ? [g.coordinates] : g.coordinates).map(line)); return ls.length ? (ls.length === 1 ? { type: 'LineString', coordinates: ls[0] } : { type: 'MultiLineString', coordinates: ls }) : null; }
  return g;
}
const CUT = 9;   /* (a feature meeting more buckets than this is cut) */
function cutToBuckets(g, keys, emit) {
  const n = Math.pow(2, BZ), lonAt = x => x / n * 360 - 180, latAt = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
  const xs = keys.map(k => +k.split('_')[0]), ys = keys.map(k => +k.split('_')[1]), want = new Set(keys);
  const go = (g, x0, x1, y0, y1) => {
    if (!g) return;
    if (x0 === x1 && y0 === y1) { const k = x0 + '_' + y0; if (want.has(k)) emit(k, g); return; }
    if (x1 - x0 >= y1 - y0) { const m = (x0 + x1) >> 1; go(cutHalf(g, 0, lonAt(m + 1 + M), true), x0, m, y0, y1); go(cutHalf(g, 0, lonAt(m + 1 - M), false), m + 1, x1, y0, y1); }
    else { const m = (y0 + y1) >> 1; go(cutHalf(g, 1, latAt(m + 1 + M), false), x0, x1, y0, m); go(cutHalf(g, 1, latAt(m + 1 - M), true), x0, x1, m + 1, y1); }   /* (tile y grows southward) */
  };
  go(g, Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys));
}

class Sink {   /* buffered appends to many files */
  constructor() { this.b = new Map(); this.size = 0; }
  add(f, line) { let a = this.b.get(f); if (!a) { a = []; this.b.set(f, a); } a.push(line); this.size += line.length; if (this.size > 64e6) this.flush(); }
  flush() { for (const [f, a] of this.b) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, a.join('\n') + '\n'); } this.b.clear(); this.size = 0; }
}

/* the group of a bucket (G2, after the cells: a unit is no longer a place, a cell may be a town and its farmland):
   each zoom-10 tile is a city (max zoom 14) when its own seeds are more than URBAN a km2 of the tile, or it lies in a
   large locality's reach (CITY_POP) with many large buildings (BIG, BIG_SHARE), or holds a compact core (a zoom-13 tile
   of more than CORE seeds a km2), else countryside */
function bucketKm2(k) {
  const [x, y] = k.split('_').map(Number), b = tileBounds(BZ, x, y), R = 6371.0088, rad = Math.PI / 180;
  return R * R * (b[2] - b[0]) * rad * Math.abs(Math.sin(b[3] * rad) - Math.sin(b[1] * rad));
}
function bucket(rg, dir, work) {
  const units = JSON.parse(fs.readFileSync(path.join(dir, 'regions', rg + '.json'), 'utf8')).units.filter(u => fs.existsSync(path.join(dir, u.id, 'derive.json')));
  fs.rmSync(work, { recursive: true, force: true }); fs.mkdirSync(work, { recursive: true });
  /* pass 1: the seeds of each bucket (its own, no margin) */
  const own = {}, big2 = {}, c13 = {}, n = Math.pow(2, BZ);
  units.forEach(u => eachLine(path.join(dir, u.id, 'out', 'seeds.ndjson'), l => { const s = JSON.parse(l), k = tileX(s.lon, BZ) + '_' + tileY(s.lat, BZ); own[k] = (own[k] || 0) + 1; if (s.area >= BIG_M2) big2[k] = (big2[k] || 0) + 1; const k13 = tileX(s.lon, CORE_Z) + '_' + tileY(s.lat, CORE_Z); c13[k13] = (c13[k13] || 0) + 1; }));
  /* (a compact core: a zoom-13 tile of more than CORE seeds a km2 makes its bucket a city, the zoom-10 mean however low:
     Washington's 274 a km2 hid a core of 1359, whose zoom-13 tile was 327 KB raw) */
  const coreOf = {}; for (const k13 of Object.keys(c13)) { const [x, y] = k13.split('_').map(Number), f = Math.pow(2, CORE_Z - BZ), b = tileBounds(CORE_Z, x, y), R = 6371.0088, rad = Math.PI / 180;
    const km2 = R * R * (b[2] - b[0]) * rad * Math.abs(Math.sin(b[3] * rad) - Math.sin(b[1] * rad)), k = Math.floor(x / f) + '_' + Math.floor(y / f); if (c13[k13] / km2 > CORE) coreOf[k] = true; }
  const big = new Map();
  units.forEach(u => eachLine(path.join(dir, u.id, 'out', 'settlements.ndjson'), l => {
    const s = JSON.parse(l);
    if ((s.subtype === 'locality' || s.subtype === 'localadmin') && s.population >= CITY_POP && !big.has(s.id)) big.set(s.id, s);
  }));
  const town = new Set();
  for (const s of [...big.values()].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const r = Math.sqrt(s.population / CITY_DENSITY / Math.PI), ky = 111.2, kx = ky * Math.cos(s.lat * Math.PI / 180);
    const x0 = tileX(s.lon - r / kx, BZ), x1 = tileX(s.lon + r / kx, BZ), y0 = tileY(s.lat + r / ky, BZ), y1 = tileY(s.lat - r / ky, BZ);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const b = tileBounds(BZ, x, y), dx = Math.max(b[0] - s.lon, 0, s.lon - b[2]) * kx, dy = Math.max(b[1] - s.lat, 0, s.lat - b[3]) * ky;
      if (dx * dx + dy * dy <= r * r) town.add(x + '_' + y);
    }
  }
  console.log('  ' + big.size + ' localities of ' + CITY_POP + ' or more: ' + town.size + ' zoom-10 tiles in their reach');
  const massive = k => town.has(k) && (big2[k] || 0) / bucketKm2(k) >= BIG && (big2[k] || 0) >= BIG_SHARE * (own[k] || 0);
  /* (2026-12-15) a test area a city's core (REGIONS' city: true): its few square km leave the zoom-10 means low, so it is said */
  const gOf = k => (REGIONS[rg] && REGIONS[rg].city) || (own[k] || 0) / bucketKm2(k) > URBAN || massive(k) || coreOf[k] ? 'z14' : 'z13';
  console.log('  ' + Object.keys(coreOf).filter(k => (own[k] || 0) / bucketKm2(k) <= URBAN && !massive(k)).length + ' cities by a compact core (a zoom-13 tile over ' + CORE + ' a km2)');
  console.log('  ' + [...town].filter(k => massive(k) && (own[k] || 0) / bucketKm2(k) <= URBAN).length + ' of them cities by their large buildings');
  const sink = new Sink(), G = {};
  for (const g of Object.keys(GROUPS)) G[g] = { names: new Set(), buckets: new Set(), km2: 0, units: new Set(), seeds: 0, sources: new Set(), tiger: 0, ghsl: 0 };
  units.forEach((u, i) => {
    const ex = JSON.parse(fs.readFileSync(path.join(dir, u.id, 'extract.json'), 'utf8')), der = JSON.parse(fs.readFileSync(path.join(dir, u.id, 'derive.json'), 'utf8'));
    const g0 = der.seeds / ex.km2 > URBAN ? 'z14' : 'z13', out = path.join(dir, u.id, 'out'), seen = new Set();   /* (g0: the unit's own, for its search rows) */
    const hit = g => { if (seen.has(g)) return; seen.add(g); const grp = G[g]; grp.units.add(u.id); (der.sources || []).forEach(s => grp.sources.add(s)); if (ex.tiger) grp.tiger++; if (ex.ghsl) grp.ghsl++; };
    const put = (kind, l, bb, low) => {
      const gs = new Set();
      for (const k of bucketsOf(bb)) { const g = gOf(k); gs.add(g); G[g].buckets.add(k); sink.add(path.join(work, g, k, kind + '.ndjson'), l); }
      gs.forEach(hit);
      if (low) sink.add(path.join(work, 'z13', 'low', kind + '.ndjson'), l);   /* (zooms 8-9: the countryside's archive alone, over the whole region) */
      return gs;
    };
    eachLine(path.join(out, 'seeds.ndjson'), l => { const s = JSON.parse(l), g = gOf(tileX(s.lon, BZ) + '_' + tileY(s.lat, BZ)); G[g].seeds++; put('seeds', l, [s.lon, s.lat, s.lon, s.lat]).forEach(gg => { if (s.st) G[gg].names.add(s.st); }); });
    eachLine(path.join(out, 'parts.ndjson'), l => { const r = JSON.parse(l), gg = ST.geo(r.foot); if (gg) put('parts', l, bboxOf(gg), false); });   /* (the landmarks' parts: a bucket each meets) */
    eachLine(path.join(out, 'transit.ndjson'), l => { const s = JSON.parse(l); put('transit', l, [s.lon, s.lat, s.lon, s.lat], false); });   /* (B3: the metro's stations) */
    for (const kind of ['roads', 'water', 'landuse', 'ground', 'aero', 'street', 'planting']) eachLine(path.join(out, kind + '.ndjson'), l => {
      const r = JSON.parse(l); if ((kind === 'roads' || kind === 'street') && ST.relaid([r]).hand) l = JSON.stringify(r);   /* (2027-01-02: a street re-laid by hand, tools/fixtures/relaid) */
      const gg = ST.geo(r.geom); if (!gg) return;
      const bb = bboxOf(gg), ks = gg.type === 'GeometryCollection' ? [] : bucketsOf(bb);
      if (ks.length <= CUT) { put(kind, l, bb, !NOLOW[kind]); return; }
      const gs = new Set();
      cutToBuckets(gg, ks, (k, piece) => { const g = gOf(k); gs.add(g); G[g].buckets.add(k); sink.add(path.join(work, g, k, kind + '.ndjson'), JSON.stringify(Object.assign({}, r, { geom: piece }))); });
      gs.forEach(hit);
      if (!NOLOW[kind]) sink.add(path.join(work, 'z13', 'low', kind + '.ndjson'), l);
    });
    eachLine(path.join(out, 'settlements.ndjson'), l => { const s = JSON.parse(l); put('settlements', l, [s.lon, s.lat, s.lon, s.lat], true); sink.add(path.join(work, g0, 'search', 'settlements.ndjson'), JSON.stringify(Object.assign({ unit: u.id }, s))); });
    hit(g0);
    eachLine(path.join(out, 'streets.ndjson'), l => { const s = JSON.parse(l); Object.keys(G).forEach(g => G[g].names.add(s.name)); sink.add(path.join(work, g0, 'search', 'streets.ndjson'), JSON.stringify(Object.assign({ unit: u.id }, s))); });
    let ol = null; eachLine(path.join(out, 'outline.ndjson'), l => { if (ol == null) ol = l; }); if (ol != null) sink.add(path.join(work, g0, 'search', 'outlines.ndjson'), ol);
    console.log('  bucket [' + (i + 1) + '/' + units.length + '] ' + u.id + ' (' + der.seeds + ' seeds)');
  });
  sink.flush();
  /* (a unit dense enough to count as a city whose tiles none is (Washington, Cairo by the large-building rule): no city
     archive; its search rows go to the countryside's) */
  for (const g of Object.keys(GROUPS)) {
    if (g === 'z13' || G[g].buckets.size) continue;
    const sd = path.join(work, g, 'search');
    if (fs.existsSync(sd)) for (const f of fs.readdirSync(sd)) { fs.mkdirSync(path.join(work, 'z13', 'search'), { recursive: true }); fs.appendFileSync(path.join(work, 'z13', 'search', f), fs.readFileSync(path.join(sd, f))); }
    G[g].units.forEach(u => G.z13.units.add(u)); G[g].units.clear();
  }
  const all = [180, 90, -180, -90];
  for (const g of Object.keys(G)) G[g].buckets.forEach(k => { const [x, y] = k.split('_').map(Number), b = tileBounds(BZ, x, y); all[0] = Math.min(all[0], b[0]); all[1] = Math.min(all[1], b[1]); all[2] = Math.max(all[2], b[2]); all[3] = Math.max(all[3], b[3]); });
  for (const g of Object.keys(G)) {
    const grp = G[g]; if (!grp.units.size && g !== 'z13') continue;
    const B = g === 'z13' ? all.slice() : [180, 90, -180, -90]; let km2 = 0;
    grp.buckets.forEach(k => { const [x, y] = k.split('_').map(Number), b = tileBounds(BZ, x, y); B[0] = Math.min(B[0], b[0]); B[1] = Math.min(B[1], b[1]); B[2] = Math.max(B[2], b[2]); B[3] = Math.max(B[3], b[3]); km2 += bucketKm2(k); });
    const j = { units: Array.from(grp.units).sort(), names: Array.from(grp.names).sort(), bounds: B, km2: Math.round(km2), seeds: grp.seeds, sources: Array.from(grp.sources).sort(), tiger: grp.tiger, ghsl: grp.ghsl };
    fs.writeFileSync(path.join(work, g, 'group.json'), JSON.stringify(j));
  }
  fs.writeFileSync(path.join(work, 'bucketed.json'), JSON.stringify({ region: rg, units: units.length, at: new Date().toISOString() }));
}

/* a bucket's data in make()'s shape */
function loadBucket(d) {
  const L = k => { const a = []; eachLine(path.join(d, k + '.ndjson'), l => a.push(JSON.parse(l))); return a; };
  return { seeds: L('seeds'), roads: L('roads'), water: L('water'), sets: L('settlements'), streets: [], landuse: L('landuse'), ground: L('ground'), aero: L('aero'), street: L('street'), planting: L('planting'), parts: L('parts'), transit: L('transit') };
}
function writeTiles(f, tiles) {
  const parts = [];
  for (const t of tiles) { const h = Buffer.alloc(13); h.writeUInt8(t.z, 0); h.writeUInt32LE(t.x, 1); h.writeUInt32LE(t.y, 5); h.writeUInt32LE(t.data.length, 9); parts.push(h, Buffer.from(t.data)); }
  fs.writeFileSync(f + '.part', Buffer.concat(parts)); fs.renameSync(f + '.part', f);
}
function readTiles(f) {
  const b = fs.readFileSync(f), out = []; let p = 0;
  while (p < b.length) { const z = b.readUInt8(p), x = b.readUInt32LE(p + 1), y = b.readUInt32LE(p + 5), n = b.readUInt32LE(p + 9); out.push({ z, x, y, data: b.subarray(p + 13, p + 13 + n) }); p += 13 + n; }
  return out;
}
const sum = (a, b) => { for (const k in b) { if (typeof b[k] === 'number') a[k] = (a[k] || 0) + b[k]; else if (b[k] && typeof b[k] === 'object') { a[k] = a[k] || {}; sum(a[k], b[k]); } } return a; };

function tiles(rg, work, release) {
  const R = REGIONS[rg];
  for (const g of Object.keys(GROUPS)) {
    const gd = path.join(work, g); if (!fs.existsSync(path.join(gd, 'group.json'))) continue;
    const grp = JSON.parse(fs.readFileSync(path.join(gd, 'group.json'), 'utf8')), maxzoom = GROUPS[g].maxzoom, A = { label: R.label, style: R.style, country: R.country, region: R.region };
    const ks = fs.readdirSync(gd).filter(k => /^\d+_\d+$/.test(k)).sort();
    let n = 0, t0 = Date.now();
    for (const k of ks) {
      const f = path.join(gd, k, 'tiles.bin'); n++;
      if (fs.existsSync(f)) continue;
      const [bx, by] = k.split('_').map(Number), tb = tileBounds(BZ, bx, by);
      const bounds = [Math.max(tb[0], grp.bounds[0]), Math.max(tb[1], grp.bounds[1]), Math.min(tb[2], grp.bounds[2]), Math.min(tb[3], grp.bounds[3])];
      const keep = (z, x, y) => z >= BZ && (x >> (z - BZ)) === bx && (y >> (z - BZ)) === by;
      const D = loadBucket(path.join(gd, k)); D.ex = { bbox: bounds, km2: 1 }; D.der = {};
      const r = ST.make(rg + '_' + g, A, D, release, null, { maxzoom, names: grp.names, bounds, keep, tilesOnly: true, city: g === 'z14', rest: !!REGIONS[rg].parkRest });
      writeTiles(f, r.tiles); fs.writeFileSync(path.join(gd, k, 'counts.json'), JSON.stringify(r.counts));
      if (n % 25 === 0 || n === ks.length) console.log('  ' + g + ': ' + n + '/' + ks.length + ' buckets, ' + Math.round((Date.now() - t0) / 1000) + ' s');
    }
    const lf = path.join(gd, 'low.bin');
    if (!fs.existsSync(lf)) {
      const D = loadBucket(path.join(gd, 'low'));
      D.roads = D.roads.filter(r => ['motorway', 'trunk', 'primary', 'rail', 'ferry'].indexOf(r.class) >= 0);
      D.ex = { bbox: grp.bounds, km2: 1 }; D.der = {};
      const r = ST.make(rg + '_' + g, A, D, release, null, { maxzoom, names: grp.names, bounds: grp.bounds, keep: z => z <= LOWZ, tilesOnly: true });
      writeTiles(lf, r.tiles); console.log('  ' + g + ': zooms 8-' + LOWZ + ', ' + r.tiles.length + ' tiles');
    }
  }
}

function archive(rg, work, out, release) {
  const R = REGIONS[rg], man = { region: rg, release, areas: [], places: [], streets: [] };
  fs.mkdirSync(out, { recursive: true });
  for (const g of Object.keys(GROUPS)) {
    const gd = path.join(work, g); if (!fs.existsSync(path.join(gd, 'group.json'))) continue;
    const grp = JSON.parse(fs.readFileSync(path.join(gd, 'group.json'), 'utf8')), maxzoom = GROUPS[g].maxzoom;
    /* (Sakha, 2026-12-12: each bucket's tiles compressed as they are read, the raw bytes freed bucket by bucket: holding
       them all, then their compressed copies, then the file, starved a runner of memory) */
    const ks = fs.readdirSync(gd).filter(k => /^\d+_\d+$/.test(k)).sort(), all = [], counts = {}, perZ = {}, mb = () => Math.round(process.memoryUsage().rss / 1048576) + ' MB';
    let big = null, raw = 0;
    const take = f => readTiles(f).forEach(t => { perZ[t.z] = (perZ[t.z] || 0) + 1; raw += t.data.length; if (t.z === maxzoom && (!big || t.data.length > big.len)) big = { z: t.z, x: t.x, y: t.y, len: t.data.length };   /* (G2: the heaviest tile, what a phone decodes at once) */
      all.push({ z: t.z, x: t.x, y: t.y, data: W.packTile(t.data, ST.BROTLI) }); });
    take(path.join(gd, 'low.bin'));
    ks.forEach((k, i) => { take(path.join(gd, k, 'tiles.bin')); sum(counts, JSON.parse(fs.readFileSync(path.join(gd, k, 'counts.json'), 'utf8'))); if ((i + 1) % 2000 === 0) console.log('  ' + g + ': ' + (i + 1) + '/' + ks.length + ' buckets packed, ' + (raw / 1e6).toFixed(0) + ' MB raw, rss ' + mb()); });
    console.log('  ' + g + ': ' + all.length + ' tiles, ' + (raw / 1e6).toFixed(0) + ' MB raw, rss ' + mb());
    const id = rg + '_' + g, label = R.label + ' (' + GROUPS[g].label + ')', file = 'slice_' + id + '.pmtiles', bounds = grp.bounds.map(ST.R2);
    const center = [ST.R2((bounds[0] + bounds[2]) / 2), ST.R2((bounds[1] + bounds[3]) / 2), maxzoom - 1];
    const meta = {
      name: 'Continuity slice: ' + label, format: 'pbf', type: 'overlay', version: '1', minzoom: ST.MINZOOM, maxzoom,
      description: 'This world\'s archive for ' + label + ' (the scale test: ' + grp.units.length + ' units; tools/slice_region.js)',
      attribution: '© ' + ST.OVERTURE + release + ': OpenStreetMap contributors (ODbL), and ' + grp.sources.join('; ') +
        (grp.tiger ? '; house-number ranges: US Census Bureau, TIGER/Line (public domain)' : '') + (grp.ghsl ? '; building ages: GHS-BUILT-S R2023A, European Commission JRC (CC BY 4.0)' : ''),
      vector_layers: ['water', 'waterway', 'transportation', 'building', 'building_part', 'place', 'seeds', 'landuse'].map(l => ({ id: l, fields: {}, minzoom: l === 'seeds' || l === 'building' || l === 'building_part' || l === 'landuse' ? maxzoom : ST.MINZOOM, maxzoom }))
        .concat(ST.moreLayers(counts, maxzoom).map(l => ({ id: l[0], fields: {}, minzoom: l[1], maxzoom }))),
      bounds, center,
      cw: { area: id, label, style: R.style, country: R.country, region: R.region, seedFormat: SF.VERSION, release, streets: grp.names, counts: Object.assign({ units: grp.units.length, km2: grp.km2, streets: grp.names.length, gers: false }, counts) }
    };
    const t0 = Date.now(), buf = W.pmtiles(all, meta, { brotli: ST.BROTLI, packed: true });
    fs.writeFileSync(path.join(out, file), buf);
    const k = man.areas.length, outline = [];
    eachLine(path.join(gd, 'search', 'outlines.ndjson'), l => { const og = ST.geo(JSON.parse(l).geom); if (!og) return; (og.type === 'Polygon' ? [og.coordinates] : og.coordinates).forEach(pl => outline.push(pl.map(r => r.map(c => [Math.round(c[0] * 1e4) / 1e4, Math.round(c[1] * 1e4) / 1e4])))); });
    man.areas.push({ id, label, file, bytes: buf.length, bounds, center, minzoom: ST.MINZOOM, maxzoom, style: R.style, seeds: counts.seeds, tiles: all.length, outline, units: grp.units,
      fmt: SF.VERSION, country: R.country, region: R.region || '' });   /* (G2: enough for a page to open the archive only when its view comes: no header read before) */
    const PI = {};
    eachLine(path.join(gd, 'search', 'settlements.ndjson'), l => { const s = JSON.parse(l); const i = man.places.length; if (PI[s.unit + '|' + s.name] == null) PI[s.unit + '|' + s.name] = i; if (PI[s.name] == null) PI[s.name] = i; man.places.push([s.name, s.subtype === 'locality' || s.subtype === 'localadmin' ? (s.class || 'village') : 'neighbourhood', ST.R2(s.lon), ST.R2(s.lat), k, s.chain || '']); });
    eachLine(path.join(gd, 'search', 'streets.ndjson'), l => { const s = JSON.parse(l); const pi = PI[s.unit + '|' + s.place] != null ? PI[s.unit + '|' + s.place] : PI[s.place]; man.streets.push([s.name, pi != null ? pi : -1, k, s.w, s.s, s.e, s.n, s.lo == null ? 0 : s.lo, s.hi == null ? 0 : s.hi]); });
    console.log(id + ': ' + file + ' ' + (buf.length / 1e6).toFixed(1) + ' MB, ' + all.length + ' tiles ' + JSON.stringify(perZ) + ', ' + counts.seeds + ' seeds, ' + grp.units.length + ' units, ' + grp.km2 + ' km2, ' + grp.names.length + ' streets, largest tile ' + (big ? big.z + '/' + big.x + '/' + big.y + ' ' + Math.round(big.len / 1024) + ' KB raw' : '-') + ' (' + Math.round((Date.now() - t0) / 1000) + ' s)');
  }
  fs.writeFileSync(path.join(out, 'slice_' + rg + '.json'), JSON.stringify(man));
  console.log('slice_' + rg + '.json: ' + man.areas.length + ' archives, ' + man.places.length + ' places, ' + man.streets.length + ' streets');
}

async function main() {
  const rg = ARG('region'), dir = ARG('data'), release = ARG('release') || path.basename(dir);
  /* (G2: an Earth pack's list carries its own entry, tools/earth_packs.py) */
  const lf = dir ? path.join(dir, 'regions', (rg || '') + '.json') : null;
  if (rg && !REGIONS[rg] && lf && fs.existsSync(lf)) { const m = JSON.parse(fs.readFileSync(lf, 'utf8')).meta; if (m) REGIONS[rg] = { label: m.label, style: m.style, country: m.country, region: m.region }; }
  if (!REGIONS[rg] || !dir) throw new Error('usage: --region michigan|belgium --data <data>/<release>');
  const work = ARG('work') || path.join(dir, 'regions', rg + '_work'), out = ARG('out') || path.join(dir, 'archives'), t0 = Date.now();
  if (!fs.existsSync(path.join(work, 'bucketed.json'))) { console.log(rg + ': bucket'); bucket(rg, dir, work); }
  console.log(rg + ': tiles'); tiles(rg, work, release);
  console.log(rg + ': archive'); archive(rg, work, out, release);
  await require('./slice_far.js').region('slice_' + rg + '.json', out, out);   /* (2026-12-28: the greens at the lower zooms) */
  console.log('done in ' + Math.round((Date.now() - t0) / 1000) + ' s');
}
if (require.main === module) main().catch(e => { console.error(e && e.stack || e); process.exit(1); });
module.exports = { bucketsOf, tileBounds, cutToBuckets, REGIONS };
