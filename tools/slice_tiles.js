#!/usr/bin/env node
/* =====================================================================
   tools/slice_tiles.js : THE SLICE'S ARCHIVES (0.8.1, the slice track; notes/A_slice.md). The last stage of
   tools/slice_build.py: each area's stage output (NDJSON from tools/slice/07-08) becomes one .pmtiles archive of our
   own (tools/pmtiles_writer.js), and the three areas' manifest and search index one JSON.

     node tools/slice_tiles.js --data /home/claude/mapdata/overture/<release> --areas moore,durbuy,detroit
                               --release <release> [--out tools/fixtures/slice] [--index src/map/slice.js]

   AN AREA'S ARCHIVE (slice_<area>.pmtiles), zooms MINZOOM to its max zoom (adaptive, MASTER_SPEC 3.2.3: 14 where the
   seeds are urban, more than URBAN a km2, else 13; MapLibre overzooms each archive's source past its own), layers in
   OpenMapTiles' names where the basemap's style expects them:
     transportation       {class} roads (motorway … tertiary, minor, service, track), rail, transit, ferry; the major
                          roads from zoom 8, the minor from 12, service and track from 13
     (transportation: from 0.8.9 a named road's line carries its name, and at the max zoom lf, lt, rf, rt, the segment's
     address ranges, from zoom 11-13; before, a layer transportation_name had the same lines again)
     building             the landmarks' real footprints {render_height, class, name, g (GERS id)} (protected
                          buildings only), at the max zoom
     place                the settlements {name, class: city, town, village, hamlet, suburb, neighbourhood}
     water, waterway      lakes and ponds (polygons), rivers and streams (lines), from zoom 8 and 10
     seeds                one point a building at the max zoom (data/seed_format.js): d the uint16, f the form byte
                          (seed format 2: shape, aspect, roof hint), a the house
                          number, s the street (an index into the metadata's cw.streets), g the GERS id where the area's
                          budget has room (GERS_MAX seeds or fewer)
   Its metadata: vector_layers, attribution, and `cw` { area, label, style (the region's palette: us, be, su),
   seedFormat, release, streets, counts }.
   THE MANIFEST AND SEARCH INDEX (src/map/slice.js, a file beside the page: root.CW_SLICE = { release, seedFormat, areas: [{ id, label, file, bytes, bounds,
   center, minzoom, maxzoom, style, seeds, outline (a MultiPolygon's coordinates, simplified to about 50 m) }], places: [[name, class, lon, lat, area, chain (S6: the names above it, '|' between)]], streets: [[name, place, area, w,
   s, e, n, lo, hi]] } (MASTER_SPEC 3.4.3: the settlements and the (settlement, street) rows; JSON in a script, as the
   gazetteer is, so a page opened from the disk reads it; sys/slice_index.js). node tools/build.js puts the archives
   and it beside the page (dist/map/).
   ===================================================================== */
'use strict';
const fs = require('fs'), path = require('path'), zlib = require('zlib');
const W = require('./pmtiles_writer.js'), SF = require('../src/data/seed_format.js');
const ROOT = path.join(__dirname, '..');
const ARG = k => { const i = process.argv.indexOf('--' + k); return i >= 0 ? process.argv[i + 1] : null; };
const MINZOOM = 8, URBAN = 300, GERS_MAX = 20000, FORM_PACK = ARG('form-pack') || 'sep', SORTV = ARG('sort-values') !== 'off';
/* (0.8.9, G1: seed format 3, the seeds a packed block in each tile; --seed-format 2 writes them as MVT features, for
   comparisons) */
const SEED_FORMAT = +(ARG('seed-format') || SF.VERSION);
const RANGES = ARG('ranges') !== 'off';
/* (G1: the water's own simplification, × the zoom's: 2, a shore at most ~1.7 m from its line at zoom 13; Michigan's
   archives 4% smaller, 6.5% at 3; --water-tol 1 keeps the roads' tolerance) */
const WATER_TOL = +(ARG('water-tol') || 2);
/* (G1: a road's segments, cut by Overture at every crossing, joined into one line where they meet end to end with the
   same properties: --join off keeps them apart) */
const JOIN = ARG('join') !== 'off';
const ROAD_TOL = +(ARG('road-tol') || 1);   /* (the roads' own simplification, × the zoom's: measured, not changed) */
/* (G1b: the tiles in Brotli, ~10% under gzip; --tiles gzip for the old archives) */
const BROTLI = ARG('tiles') !== 'gzip';
/* (2026-12-24) a moored boat's middle line, 'x0,y0,x1,y1,w': the ends of its narrowest rectangle in billionths of the world's width, its breadth in centimeters: a boat over a tile's edge is
   drawn whole by the tile its middle is in (which holds only a part of the outline) */
function midline(foot, area) {
  const R = foot && (foot.type === 'Polygon' ? foot.coordinates[0] : foot.type === 'MultiPolygon' ? foot.coordinates[0][0] : null); if (!R || R.length < 4) return undefined;
  const P = R.map(c => W.lonLatToWorld(c[0], c[1])), m = 40075016.7 * Math.cos(R[0][1] * Math.PI / 180); let best = null;
  for (let i = 0; i + 1 < P.length; i++) {
    const dx = P[i + 1][0] - P[i][0], dy = P[i + 1][1] - P[i][1], l = Math.hypot(dx, dy); if (l * m < 0.3) continue;
    const ux = dx / l, uy = dy / l, U = P.map(q => q[0] * ux + q[1] * uy), V = P.map(q => q[1] * ux - q[0] * uy), u0 = Math.min(...U), u1 = Math.max(...U), v0 = Math.min(...V), v1 = Math.max(...V), A = (u1 - u0) * (v1 - v0);
    if (!best || A < best.A) best = { A, ux, uy, u0, u1, v0, v1 };
  }
  if (!best) return undefined;
  let { ux, uy, u0, u1, v0, v1 } = best; if (v1 - v0 > u1 - u0) { [ux, uy, u0, u1, v0, v1] = [-uy, ux, v0, v1, -u1, -u0]; }
  const c = (v0 + v1) / 2, at = u => [ux * u - uy * c, uy * u + ux * c].map(t => Math.round(t * 1e9)), L = (u1 - u0) * m, B = Math.min((v1 - v0) * m, (area || 1e9) / L * 1.06);
  return [...at(u0), ...at(u1), Math.round(B * 100)].join(',');
}
/* (G1b: the geometry kept past a tile's edge, in its 4096 units: 64 by default; --buffer to measure) */
const BUFFER = +(ARG('buffer') || 64);
/* (2026-12-23, notes/A_parks.md) the ground inside the parks (stage 10: walks, lawns, beds, playgrounds, pitches, gravel), a
   layer of its own at the max zoom: --parks off leaves it out (to measure) */
const PARKS = ARG('parks') !== 'off';
/* (2026-12-23, notes/A_airports.md) the airports' ground (stage 11), the layer 'aero': --airports off leaves it out (to measure) */
const AIR = ARG('airports') !== 'off';
/* the layers a metadata lists after the first eight: [name, its first zoom] (runways from zoom 11, the parks' ground at the max zoom) */
const moreLayers = (c, maxzoom) => (c.ground ? [['ground', maxzoom]] : []).concat(c.aero ? [['aero', AIRZ.r]] : []).concat(c.street ? [['street', maxzoom]] : []).concat(c.planting ? [['planting', maxzoom]] : []);
/* (2026-12-29, notes/A_ground.md) what is mapped on the streets (stage 12), the layer 'street' at the max zoom: --street off leaves it out (to measure) */
const STREETS = ARG('street') !== 'off';
const AIRZ = { r: 11, s: 12, a: 12, p: 12, t: 13, l: 13 };   /* (the rest at the max zoom only) */
/* (G1b: below the max zoom, water smaller than a quarter of a pixel left out (16 units², lines 8 units long), and a
   river's pieces joined end to end as the roads' are: --water-tiny 0 keeps every pond) */
const WATER_TINY = +(ARG('water-tiny') != null ? ARG('water-tiny') : 16);
/* lines [{ geom: [[x, y], …], props, minzoom, maxzoom }] → the same, the ones with the same props and zooms that meet at
   an end joined (where several meet, the first in order; each line used once; the order fixed by the input's) */
function joinLines(L) {
  const groups = new Map(), out = [];
  L.forEach(l => { const k = JSON.stringify([l.props, l.minzoom, l.maxzoom]); let g = groups.get(k); if (!g) groups.set(k, g = []); g.push(l); });
  const pk = p => p[0] + ',' + p[1];
  for (const g of groups.values()) {
    const at = new Map(), used = new Uint8Array(g.length);
    g.forEach((l, i) => [pk(l.geom[0]), pk(l.geom[l.geom.length - 1])].forEach(k => { const a = at.get(k); if (a) a.push(i); else at.set(k, [i]); }));
    /* (2026-12-23) a one-way street (ow) keeps its direction: joined head to tail only (end 0: the piece must start at k; 1: end there) */
    const dir = !!(g[0].props && (g[0].props.ow & 1 || g[0].props.ln)), tip = (m, end) => pk(m[end ? m.length - 1 : 0]);
    const next = (k, end) => { const a = at.get(k); if (!a) return -1; for (const j of a) if (!used[j] && (!dir || tip(g[j].geom, end) === k)) return j; return -1; };
    g.forEach((l, i) => {
      if (used[i]) return; used[i] = 1; let pts = l.geom.slice();
      for (let pass = 0; pass < 2; pass++) {
        for (;;) {
          const e = pk(pts[pts.length - 1]), j = next(e, pass); if (j < 0) break; used[j] = 1;
          const m = g[j].geom, fwd = dir ? pass === 0 : pk(m[0]) === e; pts = pts.concat((fwd ? m : m.slice().reverse()).slice(1));
        }
        pts.reverse();
      }
      out.push(Object.assign({}, l, { geom: pts }));
    });
  }
  return out;
}
/* a tile's bytes: its MVT layers, the seeds' block (format 3) appended as field SF.BLOCK_FIELD of the tile message */
function tileBytes(L, fmt) {
  const si = fmt >= 3 ? L.findIndex(l => l.name === 'seeds') : -1;
  if (si < 0) return W.mvt(L);
  const S = L[si], rest = L.filter((l, i) => i !== si);
  const blk = SF.packBlock(S.features.map(f => ({ x: f.geom[0], y: f.geom[1], d: f.props.d, f: f.props.f, s: f.props.s, a: f.props.a, g: f.props.g })));
  const head = []; let k = SF.BLOCK_FIELD * 8 + 2, n = blk.length;
  while (k > 127) { head.push((k % 128) + 128); k = Math.floor(k / 128); } head.push(k);
  while (n > 127) { head.push((n % 128) + 128); n = Math.floor(n / 128); } head.push(n);
  return Buffer.concat([rest.length ? W.mvt(rest) : Buffer.alloc(0), Buffer.from(head), Buffer.from(blk)]);
}
const AREAS = {
  moore: { label: 'Moore County, Tennessee', style: 'us', country: 'US', region: 'US-TN' },
  durbuy: { label: 'Durbuy, Belgium', style: 'be', country: 'BE', region: 'BE-WAL' },
  detroit: { label: 'Detroit, Michigan', style: 'us', country: 'US', region: 'US-MI' }
};
const OVERTURE = 'Overture Maps Foundation (overturemaps.org), release ';

function ndjson(f) { if (!fs.existsSync(f)) return []; return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)); }
const LORE = require('../src/data/lore_map.js');
/* (2026-12-23, data/fidelity.js GONE) parks and footbridges laid out after 1989 that this world never had: a shape that lies in such an outline whole is left out */
const GONE = (require('../src/data/fidelity.js').GONE || []).map(e => { const x = e.ring.map(p => p[0]), y = e.ring.map(p => p[1]); return { ring: e.ring, box: [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)] }; });
const inGone = pts => GONE.some(o => pts.every(p => { if (p[0] < o.box[0] || p[0] > o.box[2] || p[1] < o.box[1] || p[1] > o.box[3]) return false;
  let c = false; const R = o.ring; for (let i = 0, j = R.length - 1; i < R.length; j = i++) if ((R[i][1] > p[1]) !== (R[j][1] > p[1]) && p[0] < (R[j][0] - R[i][0]) * (p[1] - R[i][1]) / (R[j][1] - R[i][1]) + R[i][0]) c = !c; return c; }));
const LM_AREAS = require('../src/data/landmarks.js').AREAS || [];
/* (data/map_sites.js, 2026-12-13) the fields of ruins: a kept footprint there that the registry does not name is a ruin
   too (the Acropolis's unnamed foundations and sheds): its height in the field's range, its stone, ru (the page: no
   windows, flat) */
const FIDELITY = require('../src/data/fidelity.js');
const RUIN_FIELDS = (require('../src/data/map_sites.js').ENTRIES || []).filter(e => e.kind === 'ruins');
const inField = (lon, lat) => RUIN_FIELDS.find(e => { let c = false; const P = e.area; for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > lat) !== (P[j][1] > lat) && lon < (P[j][0] - P[i][0]) * (lat - P[i][1]) / (P[j][1] - P[i][1]) + P[i][0]) c = !c; return c; });
const h31 = g => { let h = 0; const s = String(g); for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) >>> 0; return h; };   /* (the page's footprint hash: the same palette pick on both sides) */
const sharePick = (list, r) => { let acc = 0; for (const e of list) { acc += e[0]; if (r < acc) return e; } return list[list.length - 1]; };
const LANDMARKS = require('../src/data/landmarks.js').entries().map(e => Object.assign({}, e, { re: e.name ? new RegExp(e.name, 'i') : null }));   /* (the parts' short building ids, which the lore's hiding reads) */
/* the parts' roof shapes and facade materials as small codes (Overture's values; the page's ui_map_slice reads them) */
/* the roofs raised as stacked tiers (each: tiers n, the profile s(t) of the footprint's scale at the roof's height t,
   the height h in footprint widths where the map gives none, at most max of the part's height) */
const RAISED = {
  dome: { n: 6, h: 0.5, max: 0.6, s: t => Math.sqrt(Math.max(0, 1 - t * t)) },
  onion: { n: 7, h: 0.9, max: 0.6, s: t => Math.max(0, (1 + 0.35 * Math.sin(Math.PI * Math.min(1, t * 1.6))) * Math.pow(1 - t, 0.8)) },
  pyramidal: { n: 4, h: 0.6, max: 0.5, s: t => 1 - t },
  cone: { n: 5, h: 1.2, max: 0.6, s: t => 1 - t },
  spire: { n: 6, h: 3, max: 0.7, s: t => 1 - t }
};
const PITCHED = /^(gabled|hipped|half_hipped|gambrel|mansard|saltbox)$/;   /* (roofs the page lofts over a part's walls) */
const HUT = /^(|building|civic|commercial|retail|kiosk|service|shelter|roof|guardhouse|hut|shed|toilets|transportation|train_station|parking)$/;   /* (the classes of small footprints that may be huts; ui_map_slice.js has the same) */
const ROOF_SHAPES = { flat: 1, dome: 2, onion: 3, pyramidal: 4, cone: 5, spire: 5, round: 6, gabled: 7, hipped: 8, skillion: 9, gambrel: 10, mansard: 11, saltbox: 7, half_hipped: 8 };
/* roof materials (Overture's roof_material) as codes: the page's ui_map_slice maps them onto the atlas */
const ROOF_MATS = { roof_tiles: 1, tile: 1, tiles: 1, slate: 2, copper: 3, metal: 4, steel: 4, tin: 4, zinc: 4, concrete: 5, tar_paper: 5, asphalt: 5, gravel: 5, plastic: 5, glass: 6, grass: 7, thatch: 8, wood: 9, eternit: 10, stone: 11, solar_panels: 4 };
const MATERIALS = { stone: 1, brick: 2, concrete: 3, glass: 4, metal: 5, plaster: 6, wood: 7, marble: 1, sandstone: 1, limestone: 1, cement_block: 3, timber_framing: 7 };
/* a color as #rrggbb (Overture's are mostly that; a few names) or undefined */
/* (2026-12-22) a city whose mappers name roofs by a web color (data/landmarks.js AREAS' `tags`: London's 2,000 slate roofs tagged
   'lightslategray', a pale blue): the real material's color in its place, inside that city only */
const TAGGED = LM_AREAS.filter(a => a.tags || a.wallTags || a.mute);
function hexAt(c, lon, lat, k) {
  const h = hexOf(c); if (!h || !TAGGED.length) return h;
  /* (2026-12-23) the city's table goes by the color as it is tagged, before hexOf reads a pure one as a material (London's #ffff00 walls came out gold) */
  const w = String(c).trim().toLowerCase(), g = a => (a[k || 'tags'] || {})[w] || (a[k || 'tags'] || {})[h.toLowerCase()];
  const a = TAGGED.find(a => g(a) && Math.hypot((lon - a.at[0]) * 111320 * Math.cos(a.at[1] * Math.PI / 180), (lat - a.at[1]) * 111320) < a.r);
  if (a) return g(a);
  const m = TAGGED.find(a => a.mute && Math.hypot((lon - a.at[0]) * 111320 * Math.cos(a.at[1] * Math.PI / 180), (lat - a.at[1]) * 111320) < a.r);   /* (AREAS' mute: seed_format.js muted) */
  return m ? SF.muted(h, m.mute) : h;
}
/* (a roof tagged as tiles with no color: that city's own tile, AREAS' tile) */
function roofHexAt(c, rm, lon, lat) {
  const h = hexAt(c, lon, lat); if (h || !/^roof_?tiles$/.test(rm || '')) return h;
  const a = TAGGED.find(a => a.tile && Math.hypot((lon - a.at[0]) * 111320 * Math.cos(a.at[1] * Math.PI / 180), (lat - a.at[1]) * 111320) < a.r);
  return a ? a.tile : h;
}
function hexOf(c) {
  if (!c) return undefined; c = String(c).trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(c)) return SF.realColor(c);   /* (a name's pure CSS color read as its material: seed_format.js) */
  if (/^#[0-9a-f]{3}$/.test(c)) return SF.realColor('#' + c[1] + c[1] + c[2] + c[2] + c[3] + c[3]);
  const N = { white: '#ffffff', black: '#202020', grey: '#808080', gray: '#808080', red: '#a0402a', brown: '#7a5a40', beige: '#d8c8a8', yellow: '#d8c060', green: '#5a7a50', blue: '#4a6a90', silver: '#c0c0c0', tan: '#c8a878', cream: '#efe6cc', maroon: '#6a2a2a', orange: '#c87840' };
  return N[c];
}
function geo(j) { return typeof j === 'string' ? JSON.parse(j) : j; }
const R2 = v => Math.round(v * 1e6) / 1e6;

/* an area's stage output (its folder's out/*.ndjson, extract.json, derive.json) */
/* (2027-01-02) streets re-laid by hand where the map's line is a few straight pieces and the street is a curve: tools/fixtures/relaid/*.json, a segment's id -> its points (tools/ist/marcian_isle.py) */
/* (2027-01-02) and streets a photograph shows in setts where the map names no surface: tools/fixtures/paved/*.json, lists of segment ids (sf 1, as 08_places.sql gives the mapped ones) */
let RELAID = null, PAVED = null;
function relaid(R) {
  if (!RELAID) { RELAID = {}; const d = path.join(__dirname, 'fixtures', 'relaid'); if (fs.existsSync(d)) fs.readdirSync(d).filter(f => /\.json$/.test(f)).sort().forEach(f => Object.assign(RELAID, JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')))); }
  if (!PAVED) { PAVED = new Set(); const d = path.join(__dirname, 'fixtures', 'paved'); if (fs.existsSync(d)) fs.readdirSync(d).filter(f => /\.json$/.test(f)).sort().forEach(f => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8')).forEach(i => PAVED.add(i))); }
  R.forEach(r => { if (PAVED.has(r.id)) { r.sf = 1; R.hand = true; } });
  R.forEach(r => { if (r.k === 'c') { const q = geo(r.geom).coordinates; if (q && RELAID['c:' + q[0].join(',')] === 'stone') { r.m = 1; R.hand = true; } return; }   /* (a cycle track paved with stone that the release does not say, by its first point, as it has no id: istanbul.stone.json, OpenStreetMap's surface of 2027-01) */
    if (RELAID[r.id]) { const g = { type: 'LineString', coordinates: RELAID[r.id] }; r.geom = typeof r.geom === 'string' ? JSON.stringify(g) : g; R.hand = true; } }); return R;
}
function load(id, dir) {
  const out = path.join(dir, id, 'out');
  return { ex: JSON.parse(fs.readFileSync(path.join(dir, id, 'extract.json'), 'utf8')), der: JSON.parse(fs.readFileSync(path.join(dir, id, 'derive.json'), 'utf8')),
    seeds: ndjson(path.join(out, 'seeds.ndjson')), roads: relaid(ndjson(path.join(out, 'roads.ndjson'))), water: ndjson(path.join(out, 'water.ndjson')),
    sets: ndjson(path.join(out, 'settlements.ndjson')), streets: ndjson(path.join(out, 'streets.ndjson')),
    landuse: fs.existsSync(path.join(out, 'landuse.ndjson')) ? ndjson(path.join(out, 'landuse.ndjson')) : [],   /* (0.8.4, B3: stage 09) */
    ground: ndjson(path.join(out, 'ground.ndjson')),   /* (2026-12-23, stage 10: the ground inside the parks; none in an older output) */
    aero: ndjson(path.join(out, 'aero.ndjson')),   /* (2026-12-23, stage 11: the airports' ground; none in an older output) */
    street: relaid(ndjson(path.join(out, 'street.ndjson'))),   /* (2026-12-29, stage 12) */
    planting: ndjson(path.join(out, 'planting.ndjson')),   /* (2026-12-29, stage 10b: hedges, clipped rows, pitches, churchyards; none in an older output) */
    parts: ndjson(path.join(out, 'parts.ndjson')),   /* (the landmarks' parts, 2026-12-12: none before) */
    transit: fs.existsSync(path.join(out, 'transit.ndjson')) ? ndjson(path.join(out, 'transit.ndjson')) : [] };   /* (B3, 2026-12-15: the metro's stations) */
}
function build(id, dir, release, pin) { return make(id, AREAS[id], load(id, dir), release, pin, {}); }
/* the archive from an area's data D; o (the scale test's regions, tools/slice_region.js): maxzoom, names (the region's
   streets), bounds, keep(z, x, y) (only these tiles), tilesOnly (the tiles without an archive or their layers' bytes) */
function make(id, A, D, release, pin, o) {
  const { ex, der, roads, water, sets, streets, landuse } = D, UND = require('./slice_under.js').under(D.seeds, D.roads), seeds = UND.seeds, UG = new Set(UND.list.map(q => q[0]));   /* (2026-12-24: no building comes up through a viaduct's deck) */
  const parts = (D.parts || []).filter(q => !UG.has(q.b));
  /* (2026-12-23, notes/A_london.md) inner London: a tower counted by its floors whose height is an old survey's (36 floors, 7.5 m: some 300 blocks of five floors
     and more under 2.2 m a floor): the floors win, 3.1 m each; a part that only carried its building's height likewise. In this box only: elsewhere not a byte changes */
  const LOW = new Map(); let lowN = 0;
  seeds.forEach(s => { if (s.floors >= 5 && s.height > 0 && s.height < s.floors * 2.2 && s.lon > -0.21 && s.lon < -0.05 && s.lat > 51.47 && s.lat < 51.545) { LOW.set(s.g, [Math.round(s.height * 10) / 10, s.floors * 3.1]); s.height = s.floors * 3.1; lowN++; } });
  /* (Australia, 2026-12-29, notes/A_sydney.md) central Sydney likewise, from two floors up (829 buildings with both: a median of 2.3 m a floor, nine floors at 8.5 m): the floors win,
     at what the sound ones measure (3.2 m a floor, 3.9 in the office towers of twenty floors and more). In this box only */
  seeds.forEach(s => { if (s.floors >= 2 && s.height > 0 && s.height < s.floors * 2.2 && s.lon > 151.182 && s.lon < 151.244 && s.lat > -33.893 && s.lat < -33.836) { const w = s.floors * (s.floors >= 20 && !/^(apartments|residential)$/.test(s.class || '') ? 3.9 : 3.2); LOW.set(s.g, [Math.round(s.height * 10) / 10, w]); s.height = w; lowN++; } });
  if (lowN) { parts.forEach(q => { const w = LOW.get(q.b); if (w && Math.abs(q.h - w[0]) < 0.06) q.h = Math.round(w[1] * 10) / 10; }); }
  /* (2026-12-23) there too: what the map itself calls a terrace and is long and narrow is a row of houses, whatever its size made of it (a block, a slab, a villa) */
  seeds.forEach(s => { if (s.class === 'terrace' && s.len >= 12.5 && s.len >= 1.2 * s.wid && s.wid <= 24 && s.lon > -0.21 && s.lon < -0.05 && s.lat > 51.47 && s.lat < 51.545) s.morph = { perimeter_block: 'attached_rowhouse', modernist_slab: 'attached_rowhouse', suburban_detached: 'attached_rowhouse', suburban_detached_ob: 'attached_rowhouse_ob' }[s.morph] || s.morph; });
  const bounds = o.bounds || ex.bbox, km2 = ex.km2, maxzoom = o.maxzoom || (seeds.length / km2 > URBAN ? 14 : 13), gers = !o.maxzoom && seeds.length <= GERS_MAX;
  const T = new W.Tiler({ maxzoom, buffer: BUFFER, tol: 1 });
  ['water', 'waterway', 'transportation', 'building', 'building_part', 'place', 'seeds', 'landuse', 'ground', 'aero', 'street', 'planting'].forEach(n => T.layer(n, { noIds: true, sortValues: SORTV, tolMul: n === 'water' || n === 'waterway' ? WATER_TOL : n === 'transportation' ? ROAD_TOL : n === 'building_part' ? 0.25 : 1, extent: n === 'building_part' ? 16384 : undefined, tiny: n === 'water' || n === 'waterway' ? WATER_TINY : 0 }));   /* (value tables by frequency: Part B1) */
  /* the streets: every name a seed or a road gives, sorted; s is the index */
  const names = o.names || Array.from(new Set(streets.map(s => s.name).concat(seeds.map(s => s.st).filter(Boolean)))).sort();
  const SIX = new Map(names.map((n, i) => [n, i]));
  /* seeds: sorted along a Hilbert curve of their cell (neighbors near in the tile: small deltas) */
  const byMorph = {}, byShape = {}; let withA = 0, withS = 0;
  const pts = seeds.map(s => {
    const q = SF.quantize(s.lon, s.lat, maxzoom), size = SF.sizeClass(s.area), tier = s.floors > 0 ? SF.storyTier(s.floors) : SF.defaultTier(s.morph, A.style, s.area, A.country);
    const morph = SF.CODE[s.morph] != null ? SF.CODE[s.morph] : SF.CODE.commercial_retail;
    const d = SF.pack({ orient: SF.orientStep(s.ang), size, tier, morph, prot: s.prot, pre: s.pre });
    /* the form byte (version 2): the shape class the pipeline gave, the rotated rectangle's proportion, the roof hint
       (0.8.2, B1's second pass: the map's roof_shape, 0 where it has none: the region's rule then) */
    const form = SF.packForm({ shape: s.shape | 0, aspect: SF.aspectStep(s.wid > 0 ? s.len / s.wid : 1), roof: s.roof | 0 });
    byMorph[s.morph] = (byMorph[s.morph] || 0) + 1; byShape[SF.SHAPE[s.shape | 0]] = (byShape[SF.SHAPE[s.shape | 0]] || 0) + 1; if (s.a) withA++; if (s.st) withS++;
    return { s, q, d, form, h: 0 };
  });
  /* 0.8.3, ids kept across machines: a seed's grid point is its id, and a centroid on a cell's edge may fall either side
     with another machine's floating point (a rebuild on Windows moved 418 of 285,000 seeds by one unit). The previous
     archive's points pin them: a seed on a point the previous archive had keeps it; one on a new point next to a
     previous point that no seed now holds moves onto it (the 4 orthogonal neighbors first, then the diagonals). */
  let pinned = 0;
  if (pin && pin.z === maxzoom) {
    const G = p => [p.q.x * 4096 + p.q.px, p.q.y * 4096 + p.q.py], held = new Set(), loose = [];
    pts.forEach(p => { const k = G(p).join(','); if (pin.cells.has(k)) held.add(k); else loose.push(p); });
    loose.sort((a, b) => a.s.lon - b.s.lon || a.s.lat - b.s.lat || b.s.area - a.s.area);
    const NB = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];
    loose.forEach(p => {
      const [gx, gy] = G(p);
      for (const [dx, dy] of NB) {
        const k = (gx + dx) + ',' + (gy + dy); if (!pin.cells.has(k) || held.has(k)) continue;
        held.add(k); p.q = { x: Math.floor((gx + dx) / 4096), y: Math.floor((gy + dy) / 4096), px: (gx + dx) % 4096, py: (gy + dy) % 4096 }; pinned++; break;
      }
    });
  }
  /* B3 (0.8.4): the pre-1976 core from GHSL. A seed's cell (3 arc-seconds) built up r75 = 1975's built-up / 2020's (stage
     07, clipped to 1); that share of the cell's seeds were standing in 1975: a seed is if its id's hash (FNV-1a of its
     level-23 quadkey, after the pins: the id it keeps) falls under r75. The historic buildings keep the bit whatever
     the cell says. */
  const fnv = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193); return h >>> 0; };
  pts.forEach(p => {
    if (!(p.d & 0x8000) && p.s.r75 > 0 && fnv(SF.qkeyOf(maxzoom, p.q.x, p.q.y, p.q.px, p.q.py)) < p.s.r75 * 4294967296) p.d |= 0x8000;
  });
  const hil = p => hilbert(p.q.x * 4096 + p.q.px, p.q.y * 4096 + p.q.py, maxzoom + 12);
  pts.forEach(p => { p.h = hil(p); });
  pts.sort((a, b) => a.h - b.h || b.s.area - a.s.area);
  /* two footprints whose centroids share a cell of level 23 (3.5 m in Detroit: a building drawn twice by two sources,
     a shed inside a courtyard) would share an id: the larger is kept */
  let twins = 0;
  for (let i = pts.length - 1; i > 0; i--) { const a = pts[i], b = pts[i - 1]; if (SF.qkeyOf(maxzoom, a.q.x, a.q.y, a.q.px, a.q.py) === SF.qkeyOf(maxzoom, b.q.x, b.q.y, b.q.px, b.q.py)) { pts.splice(i, 1); twins++; } }
  /* the form byte: f, a property of its own (MVT's tags), on every seed. Measured against folding it into d (form << 16
     | d: more distinct values, longer indices) and against leaving out the area's commonest form: both larger in
     Detroit (notes/A_slice.md Part B1); --form-pack joined builds the first for the measurement */
  /* the landmarks' parts (notes/A_landmarks.md): each part of a kept building (protected, or a tower) stacked from its
     base (render_min_height) to its top (render_height), with its color where the map has one (#rrggbb) and its roof
     shape's code (ROOF_SHAPES: the mesh's domes, spires, pyramids) */
  /* (a building is drawn by its parts only where its parts standing on the ground cover most of it (60%): the
     Kunsthistorisches Museum's map has only its six domes as parts, its body the outline's) */
  const ringM2 = ring => { if (!ring || ring.length < 4) return 0; const ky = 111320, kx = ky * Math.cos(ring[0][1] * Math.PI / 180); let a = 0; for (let i = 0; i < ring.length - 1; i++) a += ring[i][0] * kx * ring[i + 1][1] * ky - ring[i + 1][0] * kx * ring[i][1] * ky; return Math.abs(a / 2); };
  /* (2026-12-13) a part on the ground with no height (the Hofburg's Neue Burg wing): its size's, as an outline's (25 m at
     most); the parts above it are drawn from their own */
  parts.forEach(q => { if (q.h > 0 || q.h0 > 0) return; const g = geo(q.foot), a = g ? (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).reduce((t, pl) => t + ringM2(pl[0]), 0) : 0; if (a >= 150) q.h = Math.round(Math.min(25, 6 + Math.sqrt(a) / 4) * 10) / 10; });
  const PCOV = new Map();
  /* (2026-12-13) a portico: its roof slab raised on its columns covers it from above (the White House's North Portico:
     12 columns and a slab at 16-17 m); raised parts count too where four and more parts stand on the ground */
  const PCOVR = new Map(), PGN = new Map();
  parts.forEach(q => { const g = geo(q.foot), polys = g && g.type === 'Polygon' ? [g.coordinates] : g && g.type === 'MultiPolygon' ? g.coordinates : [], a = polys.reduce((t, pl) => t + ringM2(pl[0]), 0);
    if ((q.h0 || 0) > 3) { PCOVR.set(q.b, (PCOVR.get(q.b) || 0) + a); return; }
    PCOV.set(q.b, (PCOV.get(q.b) || 0) + a); if (q.h > 0) PGN.set(q.b, (PGN.get(q.b) || 0) + 1); });
  const AREA = new Map(); pts.forEach(p => { if (p.s.foot) AREA.set(p.s.g, p.s.area || 0); });
  /* (data/landmarks.js: the registry's colors baked onto its buildings, so MapLibre's extrusions carry them below zoom 15
     too; the page matches the same entries again up close, kits and all) */
  const REG = new Map();
  if (LANDMARKS.length) pts.forEach(p => {
    if (!p.s.foot) return;
    let best = null;
    LANDMARKS.forEach(e => {
      const d = Math.hypot((p.s.lon - e.at[0]) * 111320 * Math.cos(e.at[1] * Math.PI / 180), (p.s.lat - e.at[1]) * 111320);
      if (e.re ? !(p.s.name && e.re.test(p.s.name) && d <= (e.r || 300)) : d > 40) return;
      if (!best || d < best.d) best = { d, e };
    });
    if (best && (!REG.has(p.s.g) || best.d < REG.get(p.s.g).d)) REG.set(p.s.g, best);
  });
  /* (2026-12-15) a train shed (07_seeds: class 'roof', 5,000 m2 and more): its one raised slab stands in its place */
  const CANOPY = new Set(); pts.forEach(p => { if (p.s.foot && p.s.class === 'roof' && (PCOVR.get(p.s.g) || 0) >= 0.6 * (p.s.area || 0)) CANOPY.add(p.s.g); });
  const HASP = { has: g => CANOPY.has(g) || PCOV.get(g) >= 0.6 * (AREA.get(g) || 0) || (PGN.get(g) >= 4 && (PCOV.get(g) || 0) + (PCOVR.get(g) || 0) >= 0.6 * (AREA.get(g) || 0)) };
  /* a polygon raised as its walls and, for a dome, an onion, a pyramid, a cone or a spire, tiers stacked over them, each
     its footprint shrunk about the middle by the shape's profile (MapLibre's extrusions are prisms: the stack reads as
     the roof at every zoom); the walls to layer `lay` (a kept outline's or a part's), the tiers to the parts */
  function raised(lay, pl, props, rs, top, base, rh0) {
    const ring = pl[0], RS = rs && rs.n ? rs : RAISED[rs];   /* (rs an object: a landmark's own `far`) */
    if (!RS || !ring || ring.length < 4) { T.add(lay, { type: 'polygon', geom: pl.map(r => r.map(c => W.lonLatToWorld(c[0], c[1]))), props, minzoom: maxzoom, maxzoom }); return; }
    const n = ring.length - 1, cx = ring.slice(0, n).reduce((a, c) => a + c[0], 0) / n, cy = ring.slice(0, n).reduce((a, c) => a + c[1], 0) / n;
    const mx = 111320 * Math.cos(cy * Math.PI / 180); let rmin = Infinity;
    for (let i = 0; i < n; i++) rmin = Math.min(rmin, Math.hypot((ring[i][0] - cx) * mx, (ring[i][1] - cy) * 111320));
    let rh = rs.n ? top - base : Math.min(rh0 > 0 ? rh0 : RS.h * rmin * 2, (top - base) * RS.max);
    if (rh0 >= 0.9 * (top - base)) rh = Math.max(0.3, Math.min(rh0, top - base) - 0.3);   /* (the map's roof the whole height: a pyramid on the ground (the Louvre's), its walls a curb) */
    /* (2026-12-13) a Gothic pinnacle: a slim pointed part (under 2.6 m across) standing 4 m and more, its spirelet
       about three and a half times its width (the map gives a few decimeters, or none) */
    if ((rs === 'pyramidal' || rs === 'cone' || rs === 'spire') && rmin * 2 <= 2.6 && top - base >= 4) rh = Math.max(rh, Math.min((top - base) * 0.45, Math.max(2.4, 3.5 * rmin * 2)));
    const wall = top - rh;
    T.add(lay, { type: 'polygon', geom: pl.map(r => r.map(c => W.lonLatToWorld(c[0], c[1]))), props: Object.assign({}, props, { render_height: +wall.toFixed(1), rr: +rh.toFixed(1) }), minzoom: maxzoom, maxzoom });   /* (rr: the raised roof's rise over the walls: the mesh draws it smooth up close) */
    for (let k = 0; k < RS.n; k++) {
      const t0 = k / RS.n, t1 = (k + 1) / RS.n, sc = RS.s((t0 + t1) / 2); if (sc <= 0.02) continue;
      const r2 = ring.map(c => W.lonLatToWorld(cx + (c[0] - cx) * sc, cy + (c[1] - cy) * sc));
      T.add('building_part', { type: 'polygon', geom: [r2], props: { b: props.b || LORE.shortId(props.g), pi: props.pi, render_height: +(wall + rh * t1).toFixed(1), render_min_height: +(wall + rh * t0).toFixed(1), tier: 1, colour: props.colour, rc: props.rc }, minzoom: maxzoom, maxzoom });
    }
  }
  /* (each building's body color and roof color: its parts' most common by area) */
  const BODY = new Map(), BODYR = new Map();
  { const A = new Map(), AR = new Map();
    parts.forEach(q => { const g = geo(q.foot); if (!g) return; const a = (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).reduce((t, pl) => t + ringM2(pl[0]), 0);
      if (q.fc) { const k = q.b + '|' + q.fc; A.set(k, (A.get(k) || 0) + a); } if (q.rc) { const k = q.b + '|' + q.rc; AR.set(k, (AR.get(k) || 0) + a); } });
    const top = (M, O) => { const best = new Map(); M.forEach((a, k) => { const i = k.indexOf('|'), b = k.slice(0, i); if (!best.has(b) || a > best.get(b)[1]) best.set(b, [k.slice(i + 1), a]); }); best.forEach((v, b) => O.set(b, v[0])); };
    top(A, BODY); top(AR, BODYR); }
  /* (the parts' outer rings by building, for the columns' test) */
  const PBOX = new Map();
  const inRing = (R, x, y) => { let c = false; for (let i = 0, j = R.length - 1; i < R.length; j = i++) { const a = R[i], b = R[j]; if ((a[1] > y) !== (b[1] > y) && x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]) c = !c; } return c; };
  parts.forEach(q => { const g = geo(q.foot); if (!g || !(q.h > 0)) return; (g.type === 'Polygon' ? [g.coordinates] : g.coordinates).forEach(pl => { const R = pl[0]; let bb = [1e9, 1e9, -1e9, -1e9]; R.forEach(c => { bb = [Math.min(bb[0], c[0]), Math.min(bb[1], c[1]), Math.max(bb[2], c[0]), Math.max(bb[3], c[1])]; }); if (!PBOX.has(q.b)) PBOX.set(q.b, []); PBOX.get(q.b).push({ ring: R, bb, h: q.h, h0: q.h0, q }); }); });
  /* (2026-12-13) a Gothic landmark's flying buttresses: slim long parts standing from the ground, as tall as the walls
     (Notre-Dame's, mapped as fins of 2 m by 13 and 33 m high), six and more in a building: fb, the page draws each one's
     pier, its pinnacle and its two arms up close, MapLibre's slab drops out */
  /* (2026-12-13) THE DOMES MAPPED AS SLICES: a building's thin parts (4.5 m and less, 6 m up and more), roundish (a square
     at least), four and more stacked on one middle (within 1.2 m), narrowing to the top (its last at most 0.6 of the widest)
     and 2.5 m tall at least: sl, the page draws the stack as one smooth surface of revolution, MapLibre's prisms drop out
     up close (St. Basil's onions, mapped a slice a half meter) */
  const SL = new Set();
  { const by = new Map();
    parts.forEach(q => {
      const sp = q.h - (q.h0 || 0); if (!(sp > 0 && sp <= 4.5 && (q.h0 || 0) >= 6)) return;
      const g = geo(q.foot); if (!g || g.type !== 'Polygon') return;
      const ring = g.coordinates[0], n = ring.length - 1; if (n < 4) return;
      const ky = 111320, kx = ky * Math.cos(ring[0][1] * Math.PI / 180), A = ringM2(ring); let P = 0, cx = 0, cy = 0;
      for (let i = 0; i < n; i++) { P += Math.hypot((ring[i + 1][0] - ring[i][0]) * kx, (ring[i + 1][1] - ring[i][1]) * ky); cx += ring[i][0] * kx / n; cy += ring[i][1] * ky / n; }
      if (!(P > 0) || 4 * Math.PI * A / (P * P) < 0.74) return;
      const L = by.get(q.b) || []; by.set(q.b, L); let hit = L.find(st => Math.hypot(st.cx - cx, st.cy - cy) < 1.2);
      if (!hit) { hit = { cx, cy, s: [] }; L.push(hit); }
      hit.s.push({ q, r: Math.sqrt(A / Math.PI), z0: q.h0 || 0, z1: q.h });
    });
    by.forEach(L => L.forEach(st => {
      if (st.s.length < 4) return;
      const rmax = Math.max(...st.s.map(e => e.r)), top = st.s.reduce((a, e) => e.z1 > a.z1 ? e : a), z0 = Math.min(...st.s.map(e => e.z0));
      if (top.r <= 0.6 * rmax && top.z1 - z0 >= 2.5) st.s.forEach(e => SL.add(e.q));
    }));
  }
  const FB = new Set(), FBN = new Map();
  parts.forEach(q => {
    const LE = REG.get(q.b), w = LE && LE.e.wall && LE.e.wall.win || '', rs = (LE && LE.e.roofFix && LE.e.roofFix[q.rs]) || q.rs;
    if (!/^(gothic|perp|nave)$/.test(w) || (q.h0 || 0) >= 3 || !(q.h - (q.h0 || 0) >= 12) || (rs && rs !== 'skillion' && rs !== 'flat')) return;
    const g = geo(q.foot); if (!g || g.type !== 'Polygon') return;
    const ring = g.coordinates[0], ky = 111320, kx = ky * Math.cos(ring[0][1] * Math.PI / 180), P = ring.map(c => [c[0] * kx, c[1] * ky]); let best = null;
    if (ringM2(ring) > 120) return;
    for (let i = 0; i + 1 < P.length; i++) {
      const ex = P[i + 1][0] - P[i][0], ey = P[i + 1][1] - P[i][1], el = Math.hypot(ex, ey); if (el < 0.5) continue;
      const ux = ex / el, uy = ey / el; let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
      P.forEach(c => { const u = c[0] * ux + c[1] * uy, v = -c[0] * uy + c[1] * ux; u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v); });
      const A = (u1 - u0) * (v1 - v0); if (!best || A < best.A) best = { A, L: Math.max(u1 - u0, v1 - v0), W: Math.min(u1 - u0, v1 - v0) };
    }
    if (best && best.W <= 3.2 && best.L >= 6 && best.L >= 2.5 * best.W) { FB.add(q); FBN.set(q.b, (FBN.get(q.b) || 0) + 1); }
  });
  parts.forEach(q => {
    let g = geo(q.foot), polys = g && g.type === 'Polygon' ? [g.coordinates] : g && g.type === 'MultiPolygon' ? g.coordinates : [];
    if (q.pid && FIDELITY.PART_KNOWN[q.pid.slice(0, 8)]) q.h = FIDELITY.PART_KNOWN[q.pid.slice(0, 8)];
    if (!(q.h > 0) || q.h <= (q.h0 || 0)) return;
    const LE = REG.get(q.b), LW = LE && LE.e.wall || {}, LR = LE && LE.e.roof || {};
    /* (2026-12-13) the registry's corrections to the map's roof shapes (Notre-Dame's chevet mapped as an onion: a cone) */
    const rs = (LE && LE.e.roofFix && LE.e.roofFix[q.rs]) || q.rs;
    const props = { b: LORE.shortId(q.b), pi: q.pid ? LORE.shortId(q.pid) : undefined, render_height: q.h, render_min_height: q.h0 > 0 ? q.h0 : undefined, colour: hexAt(q.fc, polys.length ? polys[0][0][0][0] : 0, polys.length ? polys[0][0][0][1] : 0, 'wallTags'), roof: ROOF_SHAPES[rs] || undefined, rh: q.rh > 0 ? q.rh : undefined, m: MATERIALS[q.fm] || undefined, rc: roofHexAt(q.rc, q.rm, polys.length ? polys[0][0][0][0] : 0, polys.length ? polys[0][0][0][1] : 0), rm: ROOF_MATS[q.rm] || undefined };
    /* (the registry's stone and metal on the building's body: the parts in its main color or none; a part the map gives
       another color keeps it (the Elizabeth Tower's gilding, its blue, its white dials)) */
    if (LW.col && (!q.fc || q.fc === BODY.get(q.b))) props.colour = LW.col; if (LR.col && (!q.rc || q.rc === BODYR.get(q.b))) props.rc = LR.col;
    /* (2026-12-13, the landmarks' columns) a slim tall part, one small ring (the White House's portico columns, a
       colonnade's shafts mapped one by one): cl, the page draws it round with its base and capital up close */
    /* (a part inside a taller one of its building standing on the ground is a chimney or a pinnacle, not a column; the
       column's own ring, a meter across, is below the tiles' grid: it goes as a square of 2.4 m at least, its radius in cr) */
    if (polys.length === 1 && !RAISED[rs]) {
      const ring = polys[0][0], ky = 111320, kx = ky * Math.cos(ring[0][1] * Math.PI / 180);
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; ring.forEach(c => { x0 = Math.min(x0, c[0] * kx); x1 = Math.max(x1, c[0] * kx); y0 = Math.min(y0, c[1] * ky); y1 = Math.max(y1, c[1] * ky); });
      const side = Math.max(x1 - x0, y1 - y0), span = q.h - (q.h0 || 0), a = ringM2(ring), cx = (x0 + x1) / 2 / kx, cy = (y0 + y1) / 2 / ky;
      if (q.rs === 'round' && side >= 1.5 && a / side < 1.7 && span >= 0.8 * side) props.dl = 1;   /* (a clock's dial: the page draws it round, MapLibre's slab drops out up close) */
      if (a <= 7 && side <= 3.2 && span >= 3 && span >= 2.5 * side && !(PBOX.get(q.b) || []).some(o => o.q !== q && (o.h0 || 0) <= 3 && o.h >= 0.6 * q.h && cx >= o.bb[0] && cx <= o.bb[2] && cy >= o.bb[1] && cy <= o.bb[3] && inRing(o.ring, cx, cy))) {
        const r = Math.sqrt(a / Math.PI), hs = Math.max(1.2, r);
        props.cl = 1; props.cr = +r.toFixed(2);
        /* (under a slab of its building (a portico's roof), the column ends at the slab's underside) */
        (PBOX.get(q.b) || []).forEach(o => { if (o.q !== q && (o.h0 || 0) > 3 && o.h0 < props.render_height && o.h0 > (q.h0 || 0) + 2 && cx >= o.bb[0] && cx <= o.bb[2] && cy >= o.bb[1] && cy <= o.bb[3] && inRing(o.ring, cx, cy)) props.render_height = o.h0; });
        polys = [[[[cx - hs / kx, cy - hs / ky], [cx + hs / kx, cy - hs / ky], [cx + hs / kx, cy + hs / ky], [cx - hs / kx, cy + hs / ky], [cx - hs / kx, cy - hs / ky]]]];
      }
      /* (2026-12-13) a Gothic landmark's flying buttress: a slim long part standing from the ground, as tall as the walls
         (Notre-Dame's, mapped as fins of 2 m by 13 and 33 m high): fb, the page draws its pier, its pinnacle and its two
         arms up close, MapLibre's slab drops out */
      else if (FBN.get(q.b) >= 6 && FB.has(q)) props.fb = 1;   /* (a building with six of them at least: a lean-to or a screen wall alone is not one) */
      else if (SL.has(q)) props.sl = 1;
    }
    /* (2026-12-13) a registry landmark's part of 2 m and more: lp, the page's mesh draws it whole up close (its walls, its
       flat top) and MapLibre's prism drops out under it: their faces, a few decimeters apart, fought over the depth
       (Trinity Church's tower: its stages' faces gray, their windows gone) */
    if (LE && q.h - (q.h0 || 0) >= 2 && !props.cl && !props.dl && !props.fb && !props.sl) props.lp = 1;
    /* (2026-12-23) a pitched part in a city whose parts' heights have the roof in them (data/fidelity.js PART_TOPS: Vienna, measured): its walls end under the roof the page puts on it */
    if (!LE && PITCHED.test(rs || '') && polys.length) {
      const c = polys[0][0][0], mx = 111320 * Math.cos(c[1] * Math.PI / 180); let len = 0;
      polys.forEach(pl => pl.forEach(r => { for (let i = 1; i < r.length; i++) len += Math.hypot((r[i][0] - r[i - 1][0]) * mx, (r[i][1] - r[i - 1][1]) * 111320); }));
      props.render_height = +FIDELITY.partWalls(c[0], c[1], q.h, q.h0, polys.reduce((t, pl) => t + ringM2(pl[0]), 0), len, q.rh).toFixed(1);
    }
    polys.forEach(pl => raised('building_part', pl, props, rs, q.h, q.h0 > 0 ? q.h0 : 0, q.rh));
  });
  pts.forEach(p => {
    const n = Math.pow(2, maxzoom), props = FORM_PACK === 'joined' ? { d: SF.join(p.d, p.form) } : { d: p.d, f: p.form };
    if (p.s.a) props.a = p.s.a;
    if (p.s.st && SIX.has(p.s.st)) props.s = SIX.get(p.s.st);
    if (gers) props.g = p.s.g;
    T.add('seeds', { type: 'point', geom: [(p.q.x * 4096 + p.q.px) / 4096 / n, (p.q.y * 4096 + p.q.py) / 4096 / n], props, minzoom: maxzoom, maxzoom });   /* (the floored grid point itself: its cell is the id) */
    if (p.s.foot) {
      const g = geo(p.s.foot), polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      /* (no height on the map: its floors' tier; a big landmark at least its size's (the Neue Burg: no height, 4,900 m2, 25 m)) */
      const LE0 = REG.get(p.s.g), hk = LE0 && LE0.e.h > 0 ? LE0.e.h : 0;   /* (the registry's own height: a plinth under its kit) */
      const RF = !hk && !REG.has(p.s.g) && !HASP.has(p.s.g) ? inField(p.s.lon, p.s.lat) : null;
      let h = hk || (p.s.height > 0 ? p.s.height : Math.max(SF.TIER_FLOORS[(p.d >> 7) & 7] * 3.6 + (p.s.morph === 'historic_heritage' ? 2 : 0), p.s.floors > 0 ? 0 : Math.min(25, 6 + Math.sqrt(p.s.area || 0) / 4)));
      /* (2026-12-23) a fidelity zone with heights of its own (data/fidelity.js: Paris, Vienna, Dupont Circle, measured): the floors the map counts, not their tier; a protected building with no floors keeps its guess */
      const FZ = !hk && !(p.s.height > 0) && (!p.s.prot || p.s.floors > 0) && !REG.has(p.s.g) ? FIDELITY.zoneAt(p.s.lon, p.s.lat) : null;
      if (FZ && FZ.heights) { const zh = FIDELITY.wallOf(FZ.heights, p.s.floors, p.s.area, ((h31(p.s.g) >>> 3) % 100) / 100); if (zh != null) h = zh; }
      /* (2026-12-23) a zone whose mapped heights are the roofs' tops (`heights.ridge`: Vienna, measured): the walls under the roof the page puts on them */
      if (!hk && p.s.height > 0 && p.s.rs !== 'flat' && !RAISED[p.s.rs] && !REG.has(p.s.g) && !HASP.has(p.s.g)) {
        const RZ = FIDELITY.zoneAt(p.s.lon, p.s.lat);
        if (RZ && RZ.heights && RZ.heights.ridge) {
          const mx = 111320 * Math.cos(p.s.lat * Math.PI / 180);
          let len = 0; polys.forEach(pl => pl.forEach(r => { for (let i = 1; i < r.length; i++) len += Math.hypot((r[i][0] - r[i - 1][0]) * mx, (r[i][1] - r[i - 1][1]) * 111320); }));
          h = FIDELITY.underRoof(RZ.heights, h, p.s.area, len, p.s.rh);
        }
      }
      /* (2026-12-23, AREAS' church: Moscow and Leningrad) a church the map gives no height and two floors at most, or none, is no house: walls by its size (an estimate: 60 m2 7.6 m, 500 m2 12.5, 1,000 m2 15.5) */
      if (!hk && !(p.s.height > 0) && !(p.s.floors > 2) && /^(church|cathedral|chapel)$/.test(p.s.class || '') && !REG.has(p.s.g) && !HASP.has(p.s.g) && LM_AREAS.some(a => a.church && Math.hypot((p.s.lon - a.at[0]) * 111320 * Math.cos(a.at[1] * Math.PI / 180), (p.s.lat - a.at[1]) * 111320) < a.r)) h = Math.min(18, 5 + Math.sqrt(p.s.area || 0) / 3);
      if (p.s.class === 'kiosk') h = p.s.height > 0 ? Math.min(h, p.s.height) : 3.6;   /* (stage 07: a park's small building) */
      /* (2026-12-23) a footprint under 25 m2 with no height and no word that it is a home: a kiosk, a shelter, a stair's head, a gate: one low storey, no house of 7 m */
      if (!hk && !(p.s.height > 0) && p.s.area > 0 && p.s.area < 25 && !p.s.role && !HASP.has(p.s.g) && HUT.test(p.s.class || '')) h = Math.min(h, 2.6 + Math.sqrt(p.s.area) / 8);
      /* (2026-12-23) a roof on posts with no height (a platform's, a filling station's, a carport): a canopy, no house of five floors; the great train sheds (5,000 m2 and more) keep theirs */
      if (!hk && !(p.s.height > 0) && (p.s.class === 'roof' || p.s.class === 'carport') && p.s.area < 5000 && !HASP.has(p.s.g)) h = Math.min(h, 4.4);
      if (!hk && !(p.s.height > 0) && FIDELITY.KNOWN[p.s.g.slice(0, 8)] && !REG.has(p.s.g)) h = FIDELITY.KNOWN[p.s.g.slice(0, 8)];   /* (2026-12-23: measured, building by building: data/fidelity.js) */
      if (p.s.class === 'boat') h = 1.2 + Math.sqrt(p.s.area || 0) / 14;   /* (stage 07: a moored boat: its deck; the page raises its cabin) */
      if (p.s.class === 'raft') h = 0.9;   /* (a pontoon: a deck; a floating garden's is green) */
      const OFF = p.s.class === 'office' && !REG.has(p.s.g) && (!p.s.role || p.s.role === 'civic') && (p.s.floors >= 5 || p.s.height >= 18);   /* (2026-12-22: an office block with a firm's name on it, no public monument: the city's ordinary block, not its landmarks' marble and copper) */
      if (RF) { const gh = h31(p.s.g); h = Math.min(h, RF.h[0] + (RF.h[1] - RF.h[0]) * ((gh >>> 3) % 100) / 100); }
      const hp = HASP.has(p.s.g) ? 1 : undefined;   /* (a building with parts: its parts are drawn in its place; its footprint stays for picking and the plan view) */
      /* (its map attributes, where it has them: the roof's shape code, height, color and material, the facade's color and
         material; a dome or a spire raised as tiers over its walls, as a part's) */
      const bp = { render_height: Math.round(h * 10) / 10, class: OFF ? 'office' : A.country === 'JP' && /^(temple|shrine)$/.test(p.s.class || '') ? p.s.class : p.s.role || p.s.class || (p.s.prot || p.s.morph === 'tower' ? 'civic' : 'building'), name: p.s.name || undefined, g: p.s.g, hp,
        roof: hk ? undefined : ROOF_SHAPES[p.s.rs] || undefined, rh: !hk && p.s.rh > 0 ? p.s.rh : undefined, rc: roofHexAt(p.s.rc, p.s.rm, p.s.lon, p.s.lat), rm: ROOF_MATS[p.s.rm] || undefined, colour: hexAt(p.s.fc, p.s.lon, p.s.lat, 'wallTags'), m: MATERIALS[p.s.fm] || undefined };
      if (p.s.class === 'raft') { bp.colour = '#5f584c'; bp.rc = /^(l['’]île|jardin|garden)/i.test(p.s.name || '') || p.s.g.slice(0, 8) === '3c651db4' ? '#7d9460' : '#8d8371'; }   /* (the id: the fifth of the Seine's gardens, unnamed) */
      if (p.s.class === 'boat') { bp.colour = bp.colour || ['#2b3138', '#1f3b4d', '#4a2a26', '#2f4536', '#3a3a3a'][h31(p.s.g) % 5]; bp.rc = bp.rc || '#8d8371'; bp.mid = midline(p.s.foot, p.s.area); }
      if (!REG.has(p.s.g) && p.s.prot && !OFF && !bp.colour) {   /* (a city's landmark palette: data/landmarks.js AREAS) */
        let ar = null, bd = Infinity;
        LM_AREAS.forEach(a => { const d = Math.hypot((p.s.lon - a.at[0]) * 111320 * Math.cos(a.at[1] * Math.PI / 180), (p.s.lat - a.at[1]) * 111320); if (d < a.r && d < bd) { bd = d; ar = a; } });
        if (ar) { const gh = h31(p.s.g); bp.colour = sharePick(ar.tall && (h >= 60 || p.s.floors >= 18) ? ar.tall : ar.wall, gh % 100)[1]; if (!bp.rc && !(ar.pitchedOwn && (/^(temple|shrine|pagoda)$/.test(p.s.class || '') || /^(gabled|hipped|pyramidal)$/.test(p.s.rs || '')))) bp.rc = sharePick(ar.roof, (gh >>> 8) % 100)[2]; }   /* (2027-01-01, pitchedOwn, Tokyo's: a temple's and any pitched roof keeps its look's tiles) */
      }
      if (RF) { bp.ru = 1; bp.roof = undefined; bp.rh = undefined; bp.colour = RF.colors[(h31(p.s.g) >>> 7) % RF.colors.length]; bp.rc = bp.colour; }
      const LE = REG.get(p.s.g); if (LE) { if (LE.e.wall && LE.e.wall.col) bp.colour = LE.e.wall.col; if (LE.e.roof && LE.e.roof.col) bp.rc = LE.e.roof.col; }
      polys.forEach(pl => hp ? T.add('building', { type: 'polygon', geom: pl.map(r => r.map(c => W.lonLatToWorld(c[0], c[1]))), props: bp, minzoom: maxzoom, maxzoom }) : LE && LE.e.far ? raised('building', pl, bp, { n: LE.e.far[0], s: t => 1 - t }, LE.e.far[1], 0, 0) : raised('building', pl, bp, hk || RF ? null : p.s.rs, h, 0, hk || RF ? 0 : p.s.rh));   /* (far, 2027-01-01: Giza's pyramids, stepped to their own height in the wide views, where no kit and no hero is drawn) */
    }
  });
  /* roads */
  const MZ = { motorway: 8, trunk: 8, primary: 8, rail: 9, ferry: 8, secondary: 10, tertiary: 10, transit: 11, minor: 12, service: 13, track: 13 };
  const NZ = { motorway: 11, trunk: 11, primary: 11, secondary: 12, tertiary: 12, minor: 13, service: 14, track: 14 };
  let ranged = 0; const RL = [], SLOPE = [];
  const addRoad = (f) => RL.push(f);
  const LW = STREETS && D.street ? require('./slice_lanes.js').laneWidths(D.street, roads) : new Map();   /* (2026-12-29: w, how many lanes wide a street is, where OpenStreetMap has them) */
  roads.forEach(r => {
    const g = geo(r.geom); if (!g) return;
    const lines = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : g.type === 'GeometryCollection' ? g.geometries.filter(x => x.type === 'LineString').map(x => x.coordinates) : [];
    lines.forEach(l => {
      if (l.length < 2 || inGone(l)) return;
      const w = l.map(c => W.lonLatToWorld(c[0], c[1]));
      const mz = Math.min(MZ[r.class] || 13, maxzoom);
      /* (2026-12-12, the railroads) a railway's piece on a bridge or in a tunnel says so (from zoom 13: the lines are joined
         by their props, so a lower zoom keeps one line) */
      /* (2026-12-21) a road's tunnel: class 'tunnel' from zoom 13, no street to front, cross or name (under it the road's
         class: the network whole from afar) */
      if (r.brunnel === 'tunnel' && r.class !== 'rail' && r.class !== 'transit') {
        if (mz < 13) addRoad({ type: 'line', geom: w, props: { class: r.class }, minzoom: mz, maxzoom: Math.min(12, maxzoom) });
        if (maxzoom >= 13) addRoad({ type: 'line', geom: w, props: { class: 'tunnel' }, minzoom: 13, maxzoom });
        return;
      }
      if (r.brunnel && (r.class === 'rail' || r.class === 'transit')) {
        if (mz < 13) addRoad({ type: 'line', geom: w, props: { class: r.class }, minzoom: mz, maxzoom: Math.min(12, maxzoom) });
        if (maxzoom >= 13) addRoad({ type: 'line', geom: w, props: { class: r.class, brunnel: r.brunnel }, minzoom: Math.max(13, mz), maxzoom });
        return;
      }
      /* (2026-12-23) a one-way street says so at the max zoom (ow: its markings; the lower zooms keep one line); a freeway: 1 one way, 2 a ramp, 3 both */
      const lw = LW.get(r.id), ow = r.ow || r.sf || lw ? Object.assign({}, r.ow ? { ow: r.ow } : null, r.sf ? { sf: 1 } : null, lw ? { w: lw } : null) : null;   /* (sf, 2026-12-28: a street paved with stone; the max zoom only, too) */
      /* (2026-12-23, tools/slice_levels.js) a freeway that leaves the ground: its line whole below the last zoom (nz), its pieces there (zp), each
         with its two heights (z); a sloping piece is joined to no other */
      if (r.zp) {
        const pr = { class: r.class }; if (r.name) pr.name = r.name; if (r.ow) pr.ow = r.ow; if (r.sf) pr.sf = 1; if (r.z != null) pr.z = r.z;
        if (r.class !== 'motorway' && RANGES) { ['lf', 'lt', 'rf', 'rt'].forEach(k => { if (r[k] != null) pr[k] = r[k]; }); if (r.lf != null || r.rf != null) ranged++; }   /* (an ordinary street's piece keeps its numbers) */
        const f = { type: 'line', geom: w, props: pr, minzoom: maxzoom, maxzoom }; if (r.z != null && (r.z >> 7 & 63) !== (r.z >> 1 & 63)) SLOPE.push(f); else addRoad(f); return;
      }
      if (r.nz) {
        const nz = r.name ? Math.max(mz, Math.min(NZ[r.class], maxzoom)) : maxzoom;
        if (mz < nz) addRoad({ type: 'line', geom: w, props: { class: r.class }, minzoom: mz, maxzoom: nz - 1 });
        if (nz < maxzoom) addRoad({ type: 'line', geom: w, props: { class: r.class, name: r.name }, minzoom: nz, maxzoom: maxzoom - 1 });
        return;
      }
      if (!(r.name && NZ[r.class] != null)) {
        if (ow) { if (mz < maxzoom) addRoad({ type: 'line', geom: w, props: { class: r.class }, minzoom: mz, maxzoom: maxzoom - 1 }); addRoad({ type: 'line', geom: w, props: Object.assign({ class: r.class }, ow), minzoom: maxzoom, maxzoom }); return; }
        addRoad({ type: 'line', geom: w, props: { class: r.class }, minzoom: mz, maxzoom }); return; }
      /* (0.8.9, G1: a named road's name on its own line in transportation, from the zoom its name shows: no second copy
         of the line in a layer of names; the address ranges at the max zoom) */
      const pr = { class: r.class, name: r.name }, full = Object.assign({}, pr, ow);
      if (RANGES) ['lf', 'lt', 'rf', 'rt'].forEach(k => { if (r[k] != null) full[k] = r[k]; });
      if (full.lf != null || full.rf != null) ranged++;
      const nz = Math.max(mz, Math.min(NZ[r.class], maxzoom));
      if (mz < nz) addRoad({ type: 'line', geom: w, props: { class: r.class }, minzoom: mz, maxzoom: nz - 1 });
      if (nz < maxzoom) addRoad({ type: 'line', geom: w, props: pr, minzoom: nz, maxzoom: maxzoom - 1 });
      addRoad({ type: 'line', geom: w, props: full, minzoom: maxzoom, maxzoom });
    });
  });
  const RJ = JOIN ? joinLines(RL) : RL;
  RJ.concat(SLOPE).forEach(f => T.add('transportation', f));
  /* water (the rivers' and streams' pieces joined, as the roads') */
  const WL = [];
  /* (2026-12-23, notes/A_london.md) inner London's buried rivers (sewers since the 19th century) and the canal's tunnel, which the map gives as plain
     streams: no blue line over the streets and Green Park. The extract has no tunnel flag, so by name, in this box only */
  const buried = (r, c) => c[0][0] > -0.21 && c[0][0] < -0.05 && c[0][1] > 51.47 && c[0][1] < 51.545 && (/^((River |The )?(Tyburn|Fleet|Walbrook|Neckinger|Effra|Westbourne)$|Islington Tunnel)/.test(r.name || '') || (r.subtype === 'stream' && !r.name))
    /* (Moscow's small rivers run in pipes: the Neglinnaya, the Rachka, the Sorochka, the Chernogryazka, the Olkhovets; an open one here is the Moskva, the Yauza or the canal) */
    || r.name === 'Пресня' && c[0][0] > 37.55 && c[0][0] < 37.59 && c[0][1] > 55.74 && c[0][1] < 55.80
    || c[0][0] > 37.56 && c[0][0] < 37.67 && c[0][1] > 55.728 && c[0][1] < 55.78 && (r.name === 'Неглинная' || r.subtype === 'stream' || r.class === 'drain');
  water.forEach(r => {
    const g = geo(r.geom); if (!g) return;
    const add = (t, c) => {
      if (t === 'Polygon' && inGone(c[0])) return;
      if (t === 'Polygon') T.add('water', { type: 'polygon', geom: c.map(rr => rr.map(p => W.lonLatToWorld(p[0], p[1]))), props: { class: r.subtype || 'lake' }, minzoom: 8, maxzoom });
      else if (t === 'LineString' && c.length > 1 && !buried(r, c)) WL.push({ type: 'line', geom: c.map(p => W.lonLatToWorld(p[0], p[1])), props: { class: r.subtype || 'river', name: r.name || undefined }, minzoom: r.subtype === 'river' ? 10 : 12, maxzoom });
    };
    if (g.type === 'Polygon' || g.type === 'LineString') add(g.type, g.coordinates);
    else if (g.type === 'MultiPolygon') g.coordinates.forEach(c => add('Polygon', c));
    else if (g.type === 'MultiLineString') g.coordinates.forEach(c => add('LineString', c));
    else if (g.type === 'GeometryCollection') g.geometries.forEach(x => { if (x.type === 'Polygon' || x.type === 'LineString') add(x.type, x.coordinates); else if (x.type === 'MultiPolygon') x.coordinates.forEach(c => add('Polygon', c)); else if (x.type === 'MultiLineString') x.coordinates.forEach(c => add('LineString', c)); });
  });
  (JOIN ? joinLines(WL) : WL).forEach(f => T.add('waterway', f));
  /* land use (0.8.4, B3): where the worker's 2035 infill may not build (k 'n') and builds first (k 'b'), at max zoom
     only (the worker reads the seeds' tiles; the map does not draw it) */
  landuse.forEach(r => {
    const g = geo(r.geom); if (!g || g.type !== 'Polygon') return;
    T.add('landuse', { type: 'polygon', geom: g.coordinates.map(rr => rr.map(p => W.lonLatToWorld(p[0], p[1]))), props: { k: r.k }, minzoom: maxzoom, maxzoom });
  });
  /* (2026-12-23) the ground inside the parks (stage 10, tools/slice/10_parks.sql): polygons k 'g' the gravel, 'l' a lawn, 'b' a
     bed, 'y' a playground, 't' a pitch, 'c' a small one (a court); the walks (k 'w') as lines, k 1 a path, 2 a footway, 3 a cycleway, 4 steps, joined
     end to end; in that order in a tile (the later over the earlier), at the max zoom only */
  let nGround = 0;
  if (PARKS && D.ground && D.ground.length) {
    const WK = []; nGround = D.ground.reduce((n, r) => n + (r.k !== 'p' && (r.k !== 'r' || o.rest) ? 1 : 0), 0);
    /* (2026-12-26, k 'p': measured paving the map lacks, tools/dc_walks.py; among the paved cells below) */
    D.ground.forEach(r => { if (r.k !== 'p') return; const g = geo(r.geom); if (g && g.type === 'Polygon') T.add('landuse', { type: 'polygon', geom: g.coordinates.map(rr => rr.map(p => W.lonLatToWorld(p[0], p[1]))), props: { k: 'p' }, minzoom: maxzoom, maxzoom }); });
    /* (k 'r', the rest of a half mapped park: a lawn under all else, only in a region with `parkRest`, tools/slice_region.js; left out elsewhere) */
    (o.rest ? 'grltcyb' : 'gltcyb').split('').forEach(k => D.ground.forEach(r => {
      if (r.k !== k) return; const g = geo(r.geom); if (!g) return;
      (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []).filter(pl => !inGone(pl[0])).forEach(pl => T.add('ground', { type: 'polygon', geom: pl.map(rr => rr.map(p => W.lonLatToWorld(p[0], p[1]))), props: { k: k === 'r' ? 'l' : k, y: r.c === 9 ? 1 : undefined }, minzoom: maxzoom, maxzoom }));
    }));
    D.ground.forEach(r => {
      if (r.k !== 'w') return; const g = geo(r.geom); if (!g) return;
      (g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []).forEach(l => { if (l.length > 1 && !inGone(l)) WK.push({ type: 'line', geom: l.map(p => W.lonLatToWorld(p[0], p[1])), props: { k: r.c }, minzoom: maxzoom, maxzoom }); });
    });
    joinLines(WK).forEach(f => T.add('ground', f));
  }
  /* (2026-12-29) what is planted in lines (stage 10b, tools/slice/10b_planting.sql says each k and its numbers), at the max zoom only */
  let nPlant = 0;
  if (PARKS && D.planting && D.planting.length) D.planting.forEach(r => {
    const g = geo(r.geom), pt = p => W.lonLatToWorld(p[0], p[1]), props = { k: r.k }; if (!g) return;
    ['h', 'w', 's', 'l', 'a'].forEach(q => { if (r[q] != null) props[q] = r[q]; }); nPlant++;
    if (g.type === 'Point') { if (!inGone([g.coordinates])) T.add('planting', { type: 'point', geom: pt(g.coordinates), props, minzoom: maxzoom, maxzoom }); return; }
    (g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []).forEach(l => { if (l.length > 1 && !inGone(l)) T.add('planting', { type: 'line', geom: l.map(pt), props, minzoom: maxzoom, maxzoom }); });
    (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []).forEach(pl => { if (!inGone(pl[0])) T.add('planting', { type: 'polygon', geom: pl.map(rr => rr.map(pt)), props, minzoom: maxzoom, maxzoom }); });
  });
  /* (2026-12-23) the airports' ground (stage 11, tools/slice/11_airports.sql says each k): the areas ('o' the airport's own ground first, never
     drawn), then the lines with their width w in m (joined end to end), then the thresholds and aiming points (b the bearing, n the number) */
  let nAero = 0;
  if (AIR && D.aero && D.aero.length) {
    const L = []; nAero = D.aero.length;
    'oapsltrhnm'.split('').forEach(k => D.aero.forEach(r => {
      if (r.k !== k) return; const g = geo(r.geom), mz = Math.min(maxzoom, AIRZ[k] || maxzoom), pt = p => W.lonLatToWorld(p[0], p[1]); if (!g) return;
      if (g.type === 'Point') { T.add('aero', { type: 'point', geom: pt(g.coordinates), props: Object.assign({ k, w: r.w, s: r.s, b: Math.round(r.b * 10) / 10 }, r.n ? { n: r.n } : {}), minzoom: mz, maxzoom }); return; }
      (g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []).forEach(pl => T.add('aero', { type: 'polygon', geom: pl.map(rr => rr.map(pt)), props: r.s ? { k, s: r.s } : { k }, minzoom: mz, maxzoom }));
      (g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : []).forEach(l => { if (l.length > 1) L.push({ type: 'line', geom: l.map(pt), props: { k, w: r.w, s: r.s }, minzoom: mz, maxzoom }); });
    }));
    joinLines(L).forEach(f => T.add('aero', f));
  }
  /* (2026-12-29) what is mapped on the streets (stage 12, tools/slice/12_street.sql says each k and m): the lines joined end to end, then the points */
  let nStreets = 0;
  if (STREETS && D.street && D.street.length) {
    const L = [], pt = p => W.lonLatToWorld(p[0], p[1]); nStreets = D.street.length;   /* (k 'r', ln: a street's lanes, its line the way they are told in) */
    D.street.forEach(r => { const g = geo(r.geom); if (g && g.type === 'LineString' && g.coordinates.length > 1) L.push({ type: 'line', geom: g.coordinates.map(pt), props: r.ln ? { k: r.k, ln: r.ln } : r.m ? { k: r.k, m: r.m } : { k: r.k }, minzoom: maxzoom, maxzoom }); });
    joinLines(L).forEach(f => T.add('street', f));
    D.street.forEach(r => { const g = geo(r.geom); if (g && g.type === 'Point') T.add('street', { type: 'point', geom: pt(g.coordinates), props: { k: r.k, m: r.m }, minzoom: maxzoom, maxzoom }); });
  }
  /* (2026-12-13) the paved ground: where the buildings crowd (their footprints over 40% of the land within 40 m), the
     town's pavement, not the suburb's lawn (the map's light look up close: ui/ui_map_slice.js). A grid of 16 m cells in
     world units at the area's middle latitude; each cell its seeds' footprint areas; a cell paved when its 5 x 5
     neighborhood's footprints cover PAVE of it; the paved cells' runs along each row as rectangles, k 'p', at max
     zoom only. Deterministic (no order of the seeds matters). */
  {
    const PAVE = 0.40, CELLM = 16, lat0 = bounds && bounds.length === 4 ? (bounds[1] + bounds[3]) / 2 : (seeds.length ? seeds[0].lat : 0);
    const cw = CELLM / (40075016.686 * Math.cos(lat0 * Math.PI / 180)), G = new Map();
    seeds.forEach(sd => {
      if (!(sd.area > 0) || sd.lon == null) return;
      const w = W.lonLatToWorld(sd.lon, sd.lat), ix = Math.floor(w[0] / cw), iy = Math.floor(w[1] / cw), k = ix + ',' + iy;
      G.set(k, (G.get(k) || 0) + sd.area);
    });
    const cellA = CELLM * CELLM, rows = new Map();
    const cand = new Set();
    G.forEach((v, k) => { const [ix, iy] = k.split(',').map(Number); for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) cand.add((ix + dx) + ',' + (iy + dy)); });
    cand.forEach(k => {
      const [ix, iy] = k.split(',').map(Number); let a = 0;
      for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) a += G.get((ix + dx) + ',' + (iy + dy)) || 0;
      if (a / (25 * cellA) < PAVE) return;
      if (!rows.has(iy)) rows.set(iy, []); rows.get(iy).push(ix);
    });
    /* (2026-12-23, notes/A_paris.md) a CITY's streets (slice_region's city archives; the areas built here keep the rule above): that rule credits a
       palace's whole footprint to the cell of its middle, and a boulevard, a quay or a square has no 40% beside it: bare lawn along the Palais de
       Justice and round the Opera. Here each footprint is spread over the cells it covers, and a cell is paved too where the buildings cover CORE
       of the land (the water left out) within some 140 m of it. Not the ground of a park, a school, a railway (the no-build land, k 'n'): a cell
       wholly inside one is left as it was; the parks' own lawns are drawn over the pavement (the layer 'ground'). */
    if (o && o.city) {
      /* (London, 2026-12-23: its terraces stand in back gardens, so outside the City and the West End only ground built over nearly half counts as a core) */
      const ldn = (ix, iy) => { const L = (ix + 0.5) * cw * 360 - 180, B = Math.atan(Math.sinh(Math.PI * (1 - 2 * (iy + 0.5) * cw))) * 180 / Math.PI; if (L > -77.13 && L < -76.90 && B > 38.78 && B < 39.0) return !(L > -77.052 && L < -77.008 && B > 38.893 && B < 38.9095);   /* (Washington's rowhouses likewise, outside its downtown) */
        return L > -0.21 && L < -0.05 && B > 51.47 && B < 51.545 && !(L > -0.155 && L < -0.072 && B > 51.505 && B < 51.5235); };
      const CORE = 0.27, CORE_L = 0.45, R = 8, F = new Map(), WET = new Set(), NB = new Map(), key = (x, y) => x + ',' + y;
      const cells = (pl, fn) => {   /* (the cells whose middles a polygon holds, its holes out: even-odd along each row) */
        const P = pl.map(r => r.map(q => { const w = W.lonLatToWorld(q[0], q[1]); return [w[0] / cw - 0.5, w[1] / cw - 0.5]; }));
        let y0 = Infinity, y1 = -Infinity; P[0].forEach(q => { y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); });
        for (let y = Math.ceil(y0); y <= y1; y++) {
          const X = []; P.forEach(r => { for (let i = 0; i + 1 < r.length; i++) { const p = r[i], q = r[i + 1]; if ((p[1] > y) !== (q[1] > y)) X.push(p[0] + (q[0] - p[0]) * (y - p[1]) / (q[1] - p[1])); } });
          X.sort((m, n) => m - n); for (let i = 0; i + 1 < X.length; i += 2) for (let x = Math.ceil(X[i]); x <= X[i + 1]; x++) fn(x, y);
        }
      };
      const polys = g => !g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : g.type === 'GeometryCollection' ? [].concat(...g.geometries.map(polys)) : [];
      seeds.forEach(sd => {
        if (!(sd.area > 0) || sd.lon == null) return;
        const C = []; if (sd.area > 2 * cellA && sd.foot) polys(geo(sd.foot)).forEach(pl => cells(pl, (x, y) => C.push(key(x, y))));
        if (!C.length) { const w = W.lonLatToWorld(sd.lon, sd.lat); C.push(key(Math.floor(w[0] / cw), Math.floor(w[1] / cw))); }
        C.forEach(k => F.set(k, (F.get(k) || 0) + sd.area / C.length));
      });
      water.forEach(r => polys(geo(r.geom)).forEach(pl => cells(pl, (x, y) => WET.add(key(x, y)))));
      landuse.forEach(r => { if (r.k === 'n' || r.k === 'y') polys(geo(r.geom)).forEach(pl => cells(pl, (x, y) => NB.set(key(x, y), 1))); });
      const have = new Set(); rows.forEach((xs, iy) => xs.forEach(ix => have.add(key(ix, iy))));
      const near = new Set(); F.forEach((v, k) => { const [ix, iy] = k.split(',').map(Number); for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++) near.add(key(ix + dx, iy + dy)); });
      const win = (ix, iy, r) => { let a = 0, n = 0; for (let dx = -r; dx <= r; dx++) for (let dy = -r; dy <= r; dy++) { const k = key(ix + dx, iy + dy); if (WET.has(k)) continue; n++; a += F.get(k) || 0; } return n ? a / (n * cellA) : 0; };
      near.forEach(k => {
        if (have.has(k)) return;
        const [ix, iy] = k.split(',').map(Number), inN = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].every(d => NB.has(key(ix + d[0], iy + d[1])));
        if (win(ix, iy, 2) < PAVE && (inN || win(ix, iy, R) < (ldn(ix, iy) ? CORE_L : CORE))) return;
        if (!rows.has(iy)) rows.set(iy, []); rows.get(iy).push(ix);
      });
    }
    let nPave = 0;
    /* (2026-12-29, notes/A_ground.md) DOWNTOWNS (data/fidelity.js): paved from wall to curb whatever their buildings cover (lots, plazas, forecourts): the ring whole, the parks' lawns and the water drawn over it as over the cells */
    (FIDELITY.DOWNTOWNS || []).forEach(R => { if (!bounds || bounds.length !== 4 || !R.every(q => q[0] > bounds[0] && q[0] < bounds[2] && q[1] > bounds[1] && q[1] < bounds[3])) return; T.add('landuse', { type: 'polygon', geom: [R.map(q => W.lonLatToWorld(q[0], q[1]))], props: { k: 'p' }, minzoom: maxzoom, maxzoom }); nPave++; });
    /* (2026-12-31) PLAZAS (data/fidelity.js): rings drawn as the map's own pedestrian areas are */
    (FIDELITY.PLAZAS || []).forEach(R => { if (!bounds || bounds.length !== 4 || !R.every(q => q[0] > bounds[0] && q[0] < bounds[2] && q[1] > bounds[1] && q[1] < bounds[3])) return; T.add('landuse', { type: 'polygon', geom: [R.map(q => W.lonLatToWorld(q[0], q[1]))], props: { k: 'q' }, minzoom: maxzoom, maxzoom }); });
    /* (2026-12-31, notes/A_ist2_check.md) OPEN LOTS (data/fidelity.js OPEN_LOTS: rings): inside them the ground nobody mapped, far from every house, street, water and mapped place (Galata's slopes), is worn open ground (k 'n'), not slabs.
       On a grid of 4 m: each cell's distance to the nearest built or mapped one; the patches that hold a middle 9 m clear and measure 350 m2 or more, cut along 6 m of that distance (marching squares) */
    (FIDELITY.OPEN_LOTS || []).forEach(R => {
      if (!bounds || bounds.length !== 4 || !R.every(q => q[0] > bounds[0] && q[0] < bounds[2] && q[1] > bounds[1] && q[1] < bounds[3])) return;
      const u = 4 / (40075016.686 * Math.cos(R[0][1] * Math.PI / 180)), P = R.map(q => W.lonLatToWorld(q[0], q[1])), x0 = Math.min(...P.map(q => q[0])), y0 = Math.min(...P.map(q => q[1])), w = Math.ceil((Math.max(...P.map(q => q[0])) - x0) / u) + 1, h = Math.ceil((Math.max(...P.map(q => q[1])) - y0) / u) + 1;
      const G4 = new Float32Array(w * h), BIG = 1e6, to = q => { const t = W.lonLatToWorld(q[0], q[1]); return [(t[0] - x0) / u - 0.5, (t[1] - y0) / u - 0.5]; };
      const rows4 = (rs, fn) => { let a = Infinity, b = -Infinity; rs.forEach(r => r.forEach(q => { a = Math.min(a, q[1]); b = Math.max(b, q[1]); })); for (let y = Math.max(0, Math.ceil(a)); y <= Math.min(h - 1, b); y++) { const X = []; rs.forEach(r => { for (let i = 0; i + 1 < r.length; i++) { const p = r[i], q = r[i + 1]; if ((p[1] > y) !== (q[1] > y)) X.push(p[0] + (q[0] - p[0]) * (y - p[1]) / (q[1] - p[1])); } }); X.sort((m, n) => m - n); for (let i = 0; i + 1 < X.length; i += 2) for (let x = Math.max(0, Math.ceil(X[i])); x <= Math.min(w - 1, X[i + 1]); x++) fn(y * w + x); } };
      const line = c => { for (let i = 0; i + 1 < c.length; i++) { const p = to(c[i]), q = to(c[i + 1]), n = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1])) || 1; for (let k = 0; k <= n; k++) { const x = Math.round(p[0] + (q[0] - p[0]) * k / n), y = Math.round(p[1] + (q[1] - p[1]) * k / n); if (x >= 0 && y >= 0 && x < w && y < h) G4[y * w + x] = 0; } } };
      const lines = g => !g ? [] : g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' || g.type === 'Polygon' ? g.coordinates : g.type === 'MultiPolygon' ? [].concat(...g.coordinates) : g.type === 'GeometryCollection' ? [].concat(...g.geometries.map(lines)) : [], areas = g => !g ? [] : g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : g.type === 'GeometryCollection' ? [].concat(...g.geometries.map(areas)) : [];
      rows4([P.map(q => [(q[0] - x0) / u - 0.5, (q[1] - y0) / u - 0.5])], c => { G4[c] = BIG; });
      const block = g => { areas(g).forEach(pl => rows4(pl.map(r => r.map(to)), c => { G4[c] = 0; })); lines(g).forEach(line); }, near = (lon, lat) => { const q = to([lon, lat]); return q[0] > -80 && q[1] > -80 && q[0] < w + 80 && q[1] < h + 80; };
      seeds.forEach(sd => { if (sd.lon == null || !near(sd.lon, sd.lat)) return; if (sd.foot) block(geo(sd.foot)); else line([[sd.lon, sd.lat], [sd.lon, sd.lat]]); });
      roads.forEach(r => { const g = geo(r.geom), c = lines(g)[0]; if (c && c.length && (near(c[0][0], c[0][1]) || near(c[c.length - 1][0], c[c.length - 1][1]))) lines(g).forEach(line); });
      [water, landuse, D.ground || []].forEach(L => L.forEach(r => { const g = geo(r.geom), c = lines(g)[0]; if (c && c.some(q => near(q[0], q[1]))) block(g); }));
      (() => { try { return require('../src/data/heroes.js').entries(); } catch (e) { return []; } })()   /* (the public map repository has no models) */
      .forEach(e => { if (e.at && near(e.at[0], e.at[1])) { const m = 45 / 111320, k = Math.cos(e.at[1] * Math.PI / 180), O = []; for (let i = 0; i <= 12; i++) O.push([e.at[0] + m / k * Math.cos(i * Math.PI / 6), e.at[1] + m * Math.sin(i * Math.PI / 6)]); block({ type: 'Polygon', coordinates: [O] }); } });   /* (a landmark's own court is no open lot) */
      for (let pass = 0; pass < 2; pass++) for (let i = 0; i < w * h; i++) { const c = pass ? w * h - 1 - i : i, x = c % w, y = (c - x) / w, s = pass ? 1 : -1; let v = G4[c]; if (!v) continue; if (x === 0 || y === 0 || x === w - 1 || y === h - 1) { G4[c] = 0; continue; } v = Math.min(v, G4[c + s] + 4, G4[c + s * w] + 4, G4[c + s * w + 1] + 5.66, G4[c + s * w - 1] + 5.66); G4[c] = v; }
      const CUT = 6, mark = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) if (G4[i] >= 9 && !mark[i]) { const st = [i], got = [i]; mark[i] = 1; while (st.length) { const c = st.pop(); [1, -1, w, -w].forEach(d => { if (!mark[c + d] && G4[c + d] >= CUT) { mark[c + d] = 1; st.push(c + d); got.push(c + d); } }); } if (got.length * 16 < 350) got.forEach(c => { mark[c] = 2; }); }
      const at = (x, y) => { const c = y * w + x; return mark[c] === 1 ? G4[c] : Math.min(G4[c], CUT - 0.01); }, put = Q => T.add('landuse', { type: 'polygon', geom: [Q.concat([Q[0]]).map(q => [x0 + (q[0] + 0.5) * u, y0 + (q[1] + 0.5) * u])], props: { k: 'n' }, minzoom: maxzoom, maxzoom });
      for (let y = 0; y + 1 < h; y++) for (let x = 0; x + 1 < w; x++) {
        const C = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]], v = C.map(q => at(q[0], q[1])); if (!v.some(q => q >= CUT)) continue;
        if (v.every(q => q >= CUT)) { let e = x; while (e + 2 < w && at(e + 2, y) >= CUT && at(e + 2, y + 1) >= CUT) e++; put([[x, y], [e + 1, y], [e + 1, y + 1], [x, y + 1]]); x = e; continue; }
        const Q = []; for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; if (v[i] >= CUT) Q.push(C[i]); if ((v[i] >= CUT) !== (v[j] >= CUT)) { const f = (CUT - v[i]) / (v[j] - v[i]); Q.push([C[i][0] + (C[j][0] - C[i][0]) * f, C[i][1] + (C[j][1] - C[i][1]) * f]); } } if (Q.length > 2) put(Q);
      }
    });
    /* (London, 2026-12-23, notes/A_london.md) inner London's pavement had the 16 m cells' hard edges: a checker of paved and green squares over Kensington's gardens.
       There the cells are a field instead: evened out twice over their neighbors (1 2 1), and drawn along its half value (marching squares: whole cells merged
       in runs, the edge cells cut), so lone cells and lone holes go and the edges run smooth. In London's box only: elsewhere not a byte changes */
    const LBOX = [-0.21, 51.47, -0.05, 51.545];
    if (o && o.city && bounds[0] < LBOX[2] && bounds[2] > LBOX[0] && bounds[1] < LBOX[3] && bounds[3] > LBOX[1]) {
      const p0 = W.lonLatToWorld(LBOX[0], LBOX[3]), p1 = W.lonLatToWorld(LBOX[2], LBOX[1]), lin = (x, y) => x * cw > p0[0] && x * cw < p1[0] && y * cw > p0[1] && y * cw < p1[1];
      let V = new Map(); rows.forEach((xs, iy) => { rows.set(iy, xs.filter(ix => { if (!lin(ix, iy)) return true; V.set(ix * 1e7 + iy, 1); return false; })); });
      for (let k = 0; k < 2; k++) { const N = new Map(); V.forEach((v, c) => { const iy = c % 1e7, ix = (c - iy) / 1e7; for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) { const q = (ix + dx) * 1e7 + iy + dy; N.set(q, (N.get(q) || 0) + v * (2 - Math.abs(dx)) * (2 - Math.abs(dy)) / 16); } }); V = N; }
      const HALF = 0.5, at = (x, y) => V.get(x * 1e7 + y) || 0, full = new Map(), put = R => { T.add('landuse', { type: 'polygon', geom: [R.concat([R[0]])], props: { k: 'p' }, minzoom: maxzoom, maxzoom }); nPave++; };
      const seen = new Set(); V.forEach((v, c) => { if (v < HALF) return; const iy = c % 1e7, ix = (c - iy) / 1e7; for (let dx = -1; dx <= 0; dx++) for (let dy = -1; dy <= 0; dy++) seen.add((ix + dx) * 1e7 + iy + dy); });
      [...seen].sort((p, q) => p - q).forEach(c => {
        const y = c % 1e7, x = (c - y) / 1e7, C = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]], v = C.map(q => at(q[0], q[1]));
        if (v.every(q => q >= HALF)) { if (!full.has(y)) full.set(y, []); full.get(y).push(x); return; }
        const R = []; for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; if (v[i] >= HALF) R.push(C[i]); if ((v[i] >= HALF) !== (v[j] >= HALF)) { const f = (HALF - v[i]) / (v[j] - v[i]); R.push([C[i][0] + (C[j][0] - C[i][0]) * f, C[i][1] + (C[j][1] - C[i][1]) * f]); } }
        if (R.length > 2) put(R.map(q => [(q[0] + 0.5) * cw, (q[1] + 0.5) * cw]));
      });
      [...full.keys()].sort((p, q) => p - q).forEach(y => { const xs = full.get(y); for (let i = 0; i < xs.length;) { let j = i; while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++; const x0 = (xs[i] + 0.5) * cw, x1 = (xs[j] + 1.5) * cw, y0 = (y + 0.5) * cw, y1 = (y + 1.5) * cw; put([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]); i = j + 1; } });
    }
    [...rows.keys()].sort((a, b) => a - b).forEach(iy => {
      const xs = rows.get(iy).sort((a, b) => a - b);
      for (let i = 0; i < xs.length;) {
        let j = i; while (j + 1 < xs.length && xs[j + 1] === xs[j] + 1) j++;
        const x0 = xs[i] * cw, x1 = (xs[j] + 1) * cw, y0 = iy * cw, y1 = (iy + 1) * cw;
        T.add('landuse', { type: 'polygon', geom: [[[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]], props: { k: 'p' }, minzoom: maxzoom, maxzoom }); nPave++;
        i = j + 1;
      }
    });
    if (o && o.stats) o.stats.paved = nPave;
  }
  /* settlements */
  const PZ ={ city: 8, town: 9, village: 11, hamlet: 12, suburb: 11, neighbourhood: 13 };
  const omtPlace = s => s.subtype === 'locality' || s.subtype === 'localadmin' ? (['city', 'town', 'village', 'hamlet'].indexOf(s.class) >= 0 ? s.class : 'village') : s.subtype === 'macrohood' ? 'suburb' : 'neighbourhood';
  sets.forEach(s => { const c = omtPlace(s); T.add('place', { type: 'point', geom: W.lonLatToWorld(s.lon, s.lat), props: { name: s.name, class: c }, minzoom: PZ[c] || 12, maxzoom }); });
  /* (B3, 2026-12-15) the metro's stations, at the archive's last zoom only: the near detail's entrances (no label: class
     'metro' is left out of the place labels) */
  (D.transit || []).forEach(s => T.add('place', { type: 'point', geom: W.lonLatToWorld(s.lon, s.lat), props: { name: s.name, class: 'metro' }, minzoom: maxzoom, maxzoom }));
  /* the tiles */
  const tiles = [], perZ = {}, layerBytes = {};
  for (let z = MINZOOM; z <= maxzoom; z++) {
    const ix = T.index(z), r = W.tileRange(bounds, z);
    for (let x = r.x0; x <= r.x1; x++) for (let y = r.y0; y <= r.y1; y++) {
      if (o.keep && !o.keep(z, x, y)) continue;
      const L = T.tile(z, x, y, ix); if (!L.length) continue;
      const data = tileBytes(L, SEED_FORMAT); tiles.push({ z, x, y, data }); perZ[z] = (perZ[z] || 0) + 1;
      if (!o.tilesOnly) L.forEach(l => { layerBytes[l.name] = (layerBytes[l.name] || 0) + zlib.gzipSync(tileBytes([l], SEED_FORMAT), { level: 9 }).length; });   /* (each layer alone, gzipped: its share) */
    }
  }
  if (o.tilesOnly) return { tiles, perZ, maxzoom, counts: { seeds: pts.length, twins, pre1976: pts.filter(p => p.d & 0x8000).length, numbered: withA, streeted: withS, ranged, morphology: byMorph, shapes: byShape, ...(nGround ? { ground: nGround } : {}), ...(nAero ? { aero: nAero } : {}), ...(nStreets ? { street: nStreets } : {}), ...(nPlant ? { planting: nPlant } : {}) } };
  const center = [R2((bounds[0] + bounds[2]) / 2), R2((bounds[1] + bounds[3]) / 2), maxzoom - 1];
  const srcs = (der.sources || []).join('; ');
  const meta = {
    name: 'Continuity slice: ' + A.label, format: 'pbf', type: 'overlay', version: '1', minzoom: MINZOOM, maxzoom,
    description: 'This world\'s archive for ' + A.label + ': roads, places, water, landmark footprints and building seeds (tools/slice_build.py)',
    attribution: '© ' + OVERTURE + release + ': OpenStreetMap contributors (ODbL), and ' + srcs +
      (ex.tiger ? '; house-number ranges: US Census Bureau, TIGER/Line ' + ex.tiger.file.replace(/\.zip$/, '') + ' (public domain)' : '') +   /* (0.8.3, B2) */
      (ex.ghsl ? '; building ages: GHS-BUILT-S R2023A, European Commission JRC (CC BY 4.0)' : ''),   /* (0.8.4, B3) */
    vector_layers: ['water', 'waterway', 'transportation', 'building', 'building_part', 'place', 'seeds', 'landuse'].map(id => ({ id, fields: {}, minzoom: id === 'seeds' || id === 'building' || id === 'building_part' || id === 'landuse' ? maxzoom : MINZOOM, maxzoom }))
      .concat(moreLayers({ ground: nGround, aero: nAero, street: nStreets, planting: nPlant }, maxzoom).map(l => ({ id: l[0], fields: {}, minzoom: l[1], maxzoom }))),
    bounds: bounds.map(R2), center,
    cw: { area: id, label: A.label, style: A.style, country: A.country, region: A.region, seedFormat: SEED_FORMAT, release, streets: names,
      counts: { seeds: pts.length, twins, pre1976: pts.filter(p => p.d & 0x8000).length, numbered: withA, streeted: withS, roads: roads.length, ranged, places: sets.length, streets: names.length, gers, morphology: byMorph, shapes: byShape } }
  };
  const buf = W.pmtiles(tiles, meta, { brotli: BROTLI });
  return { id, A, buf, meta, tiles: tiles.length, perZ, seeds, sets, streets, names, maxzoom, bounds, center, layerBytes, pinned };
}

const HEAD = '/* =====================================================================\n   map/slice.js : this world\'s archive (the slice): its areas and its search index, a file beside the page, written by\n   tools/slice_tiles.js from Overture Maps (see each archive\'s attribution). Read by sys/slice_index.js.\n   ===================================================================== */\n';
function readIndex(f) { const t = fs.readFileSync(f, 'utf8'), i = t.indexOf('root.CW_SLICE = ') + 16, j = t.lastIndexOf('; })('); return JSON.parse(t.slice(i, j)); }
/* 0.8.3: the grid points of an archive's seeds at its max zoom ('gx,gy' in units of 2^-(z+12)), read back with the page's
   own library and a small MVT reader (the seeds layer: one point a feature) */
function pbf(buf) {
  let p = 0; const v = () => { let r = 0, s = 0, b; do { b = buf[p++]; r += (b & 0x7f) * Math.pow(2, s); s += 7; } while (b & 0x80); return r; };
  const out = [];
  while (p < buf.length) {
    const k = v(), f = Math.floor(k / 8), t = k & 7; let val = null;
    if (t === 0) val = v(); else if (t === 2) { const l = v(); val = buf.subarray(p, p + l); p += l; } else if (t === 1) p += 8; else if (t === 5) p += 4; else throw new Error('pbf: wire type ' + t);
    out.push([f, val]);
  }
  return out;
}
function packed(buf) { let p = 0; const o = []; while (p < buf.length) { let r = 0, s = 0, b; do { b = buf[p++]; r += (b & 0x7f) * Math.pow(2, s); s += 7; } while (b & 0x80); o.push(r); } return o; }
async function seedCells(buf) {
  const a = await W.open(buf), h = await a.getHeader(), z = h.maxZoom, n = Math.pow(2, z), cells = new Set();
  const yf = lat => Math.floor((1 - Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360)) / Math.PI) / 2 * n);
  for (let x = Math.floor((h.minLon + 180) / 360 * n); x <= Math.floor((h.maxLon + 180) / 360 * n); x++) for (let y = yf(h.maxLat); y <= yf(h.minLat); y++) {
    const r = await a.getZxy(z, x, y); if (!r || !r.data) continue;
    let b = Buffer.from(r.data); if (b[0] === 0x1f && b[1] === 0x8b) b = zlib.gunzipSync(b);
    for (const [f, L] of pbf(b)) {
      if (f === SF.BLOCK_FIELD) { const R = SF.unpackBlock(L); for (let i = 0; i < R.n; i++) cells.add((x * 4096 + R.x[i]) + ',' + (y * 4096 + R.y[i])); continue; }   /* (format 3) */
      if (f !== 3) continue; const fs3 = pbf(L), name = fs3.find(e => e[0] === 1); if (!name || name[1].toString() !== 'seeds') continue;
      fs3.forEach(([g, F]) => { if (g !== 2) return; const geo = pbf(F).find(e => e[0] === 4); if (!geo) return; const c = packed(geo[1]), zz = u => (u >>> 1) ^ -(u & 1);
        cells.add((x * 4096 + zz(c[1])) + ',' + (y * 4096 + zz(c[2]))); });
    }
  }
  return { z, cells };
}
/* the Hilbert index of a cell (order bits) */
function hilbert(x, y, order) {
  let d = 0;
  for (let s = Math.pow(2, order - 1); s >= 1; s /= 2) {
    const rx = (x & s) > 0 ? 1 : 0, ry = (y & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) { if (rx === 1) { x = s - 1 - x; y = s - 1 - y; } const t = x; x = y; y = t; }
  }
  return d;
}

async function main() {
  const dir = ARG('data'), out = ARG('out') || path.join(ROOT, 'tools', 'fixtures', 'slice'), release = ARG('release') || path.basename(dir);
  const IDX = ARG('index') || path.join(ROOT, 'src', 'map', 'slice.js');
  const ids = (ARG('areas') || 'moore,durbuy,detroit').split(',').filter(Boolean);
  fs.mkdirSync(out, { recursive: true });
  const man = { release, seedFormat: SEED_FORMAT, areas: [], places: [], streets: [] };
  const old = fs.existsSync(IDX) ? readIndex(IDX) : null;
  const order = Object.keys(AREAS);
  for (const id of order) {
    if (ids.indexOf(id) < 0) {   /* an area not rebuilt: its rows kept from the manifest before */
      if (old) { const ai = old.areas.findIndex(a => a.id === id); if (ai >= 0) { const k = man.areas.length; man.areas.push(old.areas[ai]); const pm = {}; old.places.forEach((p, i) => { if (p[4] === ai) { pm[i] = man.places.length; man.places.push([p[0], p[1], p[2], p[3], k].concat(p.slice(5))); } }); old.streets.forEach(s => { if (s[2] === ai) man.streets.push([s[0], pm[s[1]] != null ? pm[s[1]] : -1, k].concat(s.slice(3))); }); } }
      continue;
    }
    const t0 = Date.now(), file = 'slice_' + id + '.pmtiles', prev = path.join(out, file);
    const pin = ARG('pin') !== 'off' && fs.existsSync(prev) ? await seedCells(fs.readFileSync(prev)) : null;   /* (0.8.3: the previous archive's ids) */
    const r = build(id, dir, release, pin);
    fs.writeFileSync(path.join(out, file), r.buf);
    const chk = await W.check(r.buf, []);
    const k = man.areas.length;
    const ol = ndjson(path.join(dir, id, 'out', 'outline.ndjson'))[0], og = ol ? geo(ol.geom) : null;
    const outline = og ? (og.type === 'Polygon' ? [og.coordinates] : og.coordinates).map(pl => pl.map(r => r.map(c => [Math.round(c[0] * 1e5) / 1e5, Math.round(c[1] * 1e5) / 1e5]))) : null;
    man.areas.push({ id, label: r.A.label, file, bytes: r.buf.length, bounds: r.meta.bounds, center: r.center, minzoom: MINZOOM, maxzoom: r.maxzoom, style: r.A.style, seeds: r.meta.cw.counts.seeds, tiles: r.tiles, outline });
    const PI = {};
    /* (S6: a place's chain, the names above it; a street's place is its town, the most populous of that name) */
    r.sets.forEach(s => { if (PI[s.name] == null) PI[s.name] = man.places.length; man.places.push([s.name, s.subtype === 'locality' || s.subtype === 'localadmin' ? (s.class || 'village') : 'neighbourhood', R2(s.lon), R2(s.lat), k, s.chain || '']); });
    r.streets.forEach(s => man.streets.push([s.name, PI[s.place] != null ? PI[s.place] : -1, k, s.w, s.s, s.e, s.n, s.lo == null ? 0 : s.lo, s.hi == null ? 0 : s.hi]));
    console.log(id + ': ' + file + ' ' + (r.buf.length / 1e6).toFixed(2) + ' MB, ' + r.tiles + ' tiles (z' + MINZOOM + '-' + r.maxzoom + ': ' + JSON.stringify(r.perZ) + '), ' + r.meta.cw.counts.seeds + ' seeds (' + r.meta.cw.counts.twins + ' twins dropped, ' + r.meta.cw.counts.pre1976 + ' pre-1976), ' +
      r.meta.cw.counts.numbered + ' numbered, layers ' + JSON.stringify(Object.fromEntries(Object.entries(r.layerBytes).map(([k, v]) => [k, Math.round(v / 1e3) + ' KB']))) + ', ' + r.meta.cw.counts.ranged + ' named segments with ranges, ' + r.names.length + ' streets, ' + (pin ? r.pinned + ' seeds pinned to the previous archive\'s ids' : 'no previous archive to pin to') + '; read back ' + JSON.stringify(chk) + ' (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)');
  }
  fs.writeFileSync(IDX, HEAD + '(function (root) { root.CW_SLICE = ' + JSON.stringify(man) + '; })(typeof window !== \'undefined\' ? window : globalThis);\n');
  await require('./slice_far.js').builtin(out, IDX);   /* (2026-12-29: the greens at the lower zooms, the open ground; in both files) */
  console.log(path.relative(ROOT, IDX) + ': ' + man.areas.length + ' areas, ' + man.places.length + ' places, ' + man.streets.length + ' streets, ' + (fs.statSync(IDX).size / 1e3).toFixed(0) + ' KB');
}
if (require.main === module) main().catch(e => { console.error(e && e.stack || e); process.exit(1); });
module.exports = { joinLines, moreLayers, BROTLI, build, make, load, ndjson, hilbert, AREAS, readIndex, MINZOOM, OVERTURE, R2, geo, relaid };
