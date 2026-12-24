/* =====================================================================
   data/seed_format.js : THE BUILDING SEED'S FORMAT (0.8.1, the slice track; 0.8.2 Part B1: the form byte, its roof bits;
   notes/A_slice.md; MASTER_SPEC 3.2) — CW.seedFormat in the game, require('src/data/seed_format.js') in node. The one
   definition of what a building seed carries in our archives: the pipeline (tools/slice_tiles.js) packs with it, the
   game unpacks with it (the worker that raises the 3D buildings, the homes on the map). Change a code here and both
   follow; an archive says its layout in its metadata (`cw.seedFormat`, VERSION below). VERSION 2 (0.8.2) adds the
   form byte; a version 1 archive (0.8.1) is still read: its seeds have no form byte and are raised as rectangles of
   their morphology's proportion (formOf: V1_FORM); any other version is refused.

   THE uint16 (bit 0 the lowest; unchanged from version 1):
     bits  0-3   orientation   the long side of the footprint's minimum rotated rectangle, 0-180 degrees counter-
                               clockwise from east, in 16 steps of 11.25 (step = round(angle / 11.25) mod 16)
     bits  4-6   size class    by the footprint's area (m2): under 75, 120, 200, 350, 700, 1600, 5000, more
                               (nominal 55, 95, 150, 260, 450, 1000, 2500, 6000: a cabin … a mega-complex)
     bits  7-9   story tier    1, 2, 3-4, 5-6, 7-11, 12-24, 25-45, 46+ floors (nominal 1, 2, 3, 5, 9, 16, 32, 50); the
                               floors from the map, else the region's default for the morphology (defaultTier)
     bits 10-13  morphology    the codes in MORPH below. HAS_OUTBUILDINGS is the low bit (bit 10) of the three house
                               types 0-5: each comes as a pair (rural detached 0 / farmstead 1, suburban detached 2 / with
                               outbuildings 3, rowhouse 4 / with outbuildings 5): outbuildings under 38 m2 within 25 m
                               folded into their primary building (MASTER_SPEC 3.2.1's "farmstead with the outbuilding
                               bit"); MASTER_SPEC's twelve archetypes, the agricultural one added, fill 6-14; 15 a tower (50 m or
                               16 floors or more: its real footprint and parts are kept, as a landmark's, and it stays for sale;
                               notes/A_landmarks.md)
     bit  14     protected     not for sale: schools, hospitals, houses of worship, government and civic buildings,
                               military sites, monuments (its real footprint is kept as a landmark)
     bit  15     pre-1976 core the historic cores the alternate history keeps (kept per seed: Overture has no dates, so
                               the slice sets it on historic and heritage buildings only; Part B3 sets it at build time
                               from GHSL's 1975 built-up per 100 m cell)

   THE FORM BYTE (uint8, version 2), from the real footprint (tools/slice/03_buildings.sql classifies it):
     bits  0-2   shape         0 rectangle, 1 L, 2 T, 3 U or courtyard, 4 H or two wings, 5 multi-part (several
                               parts, or blocks offset: a Z), 6 irregular-compact, 7 round or other (SHAPE)
     bits  3-5   aspect        the minimum rotated rectangle's long side / short side, the nearest of 1, 1.25, 1.5, 2,
                               2.5, 3, 4, 6+ (ASPECT; nearest in ratio: the bounds are the steps' geometric means)
     bits  6-7   roof hint     (filled since 0.8.2's second pass; the layout as reserved in B1, format 2 unchanged)
                               0 the region's rule (data/vernacular.js: by region, morphology, era and size; it also
                               draws mansard, gambrel, skillion and dome roofs, which have no code), 1 flat, 2 gabled
                               (the map's gabled, saltbox), 3 hipped (hipped, half-hipped, pyramidal) (ROOF): from
                               Overture's roof_shape where the map has one (tools/slice/03_buildings.sql), else 0
   SEED FORMAT 3 (0.8.9, the global map's G1: notes/PLAN_GLOBAL_MAP.md): the same uint16 and form byte, but a tile's
   seeds are no longer MVT features. They are one packed block in the tile's protobuf message, field BLOCK_FIELD (16:
   the MVT spec's extension range, skipped by every MVT reader), the other layers unchanged; about half
   the bytes (Michigan and Belgium: 4.9-5.2 bytes a seed gzipped, against 10.9-11.1 as features). The block:
     varint 3 (its version), varint n, varint flags (1: GERS ids as 16 bytes each, 2: as strings)
     n pairs of zigzag varints: x, y in the tile's 4096 extent (the buffer's points included, as the layer had them),
       each the change from the one before (the first from 0, 0)
     n uint16 d, little-endian; n bytes f (the form byte)
     n zigzag varints: the street index + 1 (0: none), each the change from the one before
     n zigzag varints: the house number (0: none), each the change from the one before
     GERS ids, if flagged: 16 bytes each, or a varint length and UTF-8 each
   The seeds are in the order (street, number, x, y): a street's numbers then run in small steps. packBlock and
   unpackBlock below are the definition; the worker's kernel (ui/ui_map_slice.js) mirrors unpackBlock.
   IN THE ARCHIVE (formats 1-2) the byte is the seed's property `f` beside `d` (measured smaller than one integer form << 16 | d,
   whose distinct values MVT's value table must each store: notes/A_slice.md Part B1; join/split are that
   alternative's, kept for the measurement).

   THE SEED'S POINT AND ID. A seed is a point feature of the `seeds` layer at the archive's max zoom (13 rural, 14
   urban), its tile coordinates the centroid FLOORED onto the tile's 4096 grid (quantize). A cell of level 23 is
   exactly 8 grid units at zoom 14 and 4 at zoom 13, so the level-23 quadkey of the centroid (the game's building id,
   sys/residences.js's RS.qkey) is recovered exactly from the point (qkeyOf): no id is stored, none can drift.
   Its other properties: f (the form byte, version 2), a (the house number), s (the street: an index into the archive's metadata `cw.streets`),
   g (the Overture GERS id, where the area's budget has room).

     .VERSION · .READS (the versions read) · .MORPH (names by code) · .CODE (codes by name) · .SIZE_MAX · .SIZE_M2
     .TIER_MAX · .TIER_FLOORS · .SHAPE · .SHAPE_CODE · .ASPECT · .ROOF · .V1_ASPECT (by morphology, for version 1)
     .pack({ orient, size, tier, morph, prot, pre }) → uint16 · .unpack(d) → those fields and .ob (has outbuildings)
     .packForm({ shape, aspect, roof }) → uint8 · .unpackForm(f) → those fields and .ratio · .aspectStep(long/short)
     .join(d, form) → form << 16 | d, .split(v) → { d, form } (the measured alternative, not in the archives)
     .formOf(f, version, d) → the form's fields (version 1: a rectangle of the morphology's proportion)
     .orientStep(deg) · .orientDeg(step) · .sizeClass(m2) · .storyTier(floors) · .defaultTier(morphName, style, m2, country)
     .hasOutbuildings(d) · .protectedOf(d) · .kindOf(d) → a building record's kind for sys/residences.js
     .mercX(lon) · .mercY(lat) · .quantize(lon, lat, z) → { x, y, px, py } · .qkeyOf(z, x, y, px, py) · .qkey(lon, lat)
     .pointOf(z, x, y, px, py) → [lon, lat] (the grid cell's middle)
   Pure arithmetic: no DOM, no map engine.
   ===================================================================== */
(function (root) {
  'use strict';
  var M = Math, SF = {};
  SF.VERSION = 3;
  SF.READS = [1, 2, 3];
  SF.BLOCK_FIELD = 16;
  SF.MORPH = ['rural_detached', 'farmstead', 'suburban_detached', 'suburban_detached_ob', 'attached_rowhouse', 'attached_rowhouse_ob',
    'courtyard_compound', 'perimeter_block', 'modernist_slab', 'main_street', 'commercial_retail', 'heavy_industrial',
    'civic_institutional', 'historic_heritage', 'agricultural', 'tower'];
  SF.CODE = {}; SF.MORPH.forEach(function (n, i) { SF.CODE[n] = i; });
  SF.SIZE_MAX = [75, 120, 200, 350, 700, 1600, 5000, Infinity];
  SF.SIZE_M2 = [55, 95, 150, 260, 450, 1000, 2500, 6000];
  SF.TIER_MAX = [1, 2, 4, 6, 11, 24, 45, Infinity];
  SF.TIER_FLOORS = [1, 2, 3, 5, 9, 16, 32, 50];

  /* the form byte (version 2) */
  SF.SHAPE = ['rectangle', 'L', 'T', 'U', 'H', 'multi', 'irregular', 'round'];
  SF.SHAPE_CODE = {}; SF.SHAPE.forEach(function (n, i) { SF.SHAPE_CODE[n] = i; });
  SF.ASPECT = [1, 1.25, 1.5, 2, 2.5, 3, 4, 6];
  SF.ROOF = ['rule', 'flat', 'gabled', 'hipped'];
  /* version 1's proportion by morphology (Part A's boxes): its seeds read as rectangles of it */
  SF.V1_ASPECT = [1.35, 1.4, 1.3, 1.3, 1.7, 1.7, 1.05, 2.4, 2.8, 1.7, 1.5, 1.7, 1.4, 1.3, 2.6, 1.4];
  SF.aspectStep = function (r) {
    r = +r > 1 ? +r : 1;
    for (var i = 0; i < 7; i++) if (r < M.sqrt(SF.ASPECT[i] * SF.ASPECT[i + 1])) return i;
    return 7;
  };
  SF.packForm = function (o) { return ((o.shape & 7) | ((o.aspect & 7) << 3) | ((o.roof & 3) << 6)) >>> 0; };
  SF.unpackForm = function (f) { f = f & 255; return { shape: f & 7, aspect: (f >> 3) & 7, roof: (f >> 6) & 3, ratio: SF.ASPECT[(f >> 3) & 7] }; };
  SF.split = function (v) { v = +v || 0; return { d: v % 65536, form: M.floor(v / 65536) & 255 }; };
  SF.join = function (d, form) { return (form & 255) * 65536 + (d & 65535); };
  /* a seed's form: version 2 its byte f; version 1 (no byte) a rectangle of its morphology's proportion */
  SF.formOf = function (f, version, d) {
    if (version === 1) { var r = SF.V1_ASPECT[((d | 0) >> 10) & 15]; return { shape: 0, aspect: SF.aspectStep(r), roof: 0, ratio: r }; }
    return SF.unpackForm(f | 0);
  };

  SF.orientStep = function (deg) { var a = ((+deg % 180) + 180) % 180; return M.round(a / 11.25) % 16; };
  SF.orientDeg = function (step) { return (step & 15) * 11.25; };
  SF.sizeClass = function (m2) { for (var i = 0; i < 8; i++) if (m2 < SF.SIZE_MAX[i]) return i; return 7; };
  SF.storyTier = function (floors) { var f = M.max(1, M.round(+floors || 1)); for (var i = 0; i < 8; i++) if (f <= SF.TIER_MAX[i]) return i; return 7; };
  /* floors where the map gives none: the region's houses (US frame houses of one floor, or two when large; Belgian
     houses of two), its blocks and its works; (2026-12-15) country: Malta's terraces of three floors (its houses of two):
     Valletta's footprints carry almost no floors in Overture */
  SF.TALL_ROWS = { MT: 1 };
  SF.defaultTier = function (morph, style, m2, country) {
    var c = typeof morph === 'number' ? morph : SF.CODE[morph];
    if (country && SF.TALL_ROWS[country] && c <= 5) return c <= 3 ? 1 : 2;
    if (c <= 1) return style === 'be' ? 1 : (m2 >= 160 ? 1 : 0);
    if (c <= 3) return style === 'be' ? 1 : (m2 >= 120 ? 1 : 0);
    if (c <= 5) return 1;
    if (c === 6 || c === 7) return 2;
    if (c === 8) return style === 'su' ? 3 : 2;
    if (c === 9) return 1;
    if (c === 12 || c === 13) return 1;
    return 0;
  };

  SF.pack = function (o) {
    return ((o.orient & 15) | ((o.size & 7) << 4) | ((o.tier & 7) << 7) | ((o.morph & 15) << 10) | ((o.prot ? 1 : 0) << 14) | ((o.pre ? 1 : 0) << 15)) >>> 0;
  };
  SF.unpack = function (d) {
    var m = (d >> 10) & 15;
    return { orient: d & 15, size: (d >> 4) & 7, tier: (d >> 7) & 7, morph: m, prot: !!((d >> 14) & 1), pre: !!((d >> 15) & 1), ob: m < 6 && (m & 1) === 1 };
  };
  SF.hasOutbuildings = function (d) { var m = (d >> 10) & 15; return m < 6 && (m & 1) === 1; };
  SF.protectedOf = function (d) { return !!((d >> 14) & 1); };
  /* the kind a building record gives sys/residences.js (its homes: a house, row houses, flats, or none) */
  var KIND = ['house', 'farm', 'house', 'house', 'terrace', 'terrace', 'residential', 'apartments', 'apartments', 'apartments', 'commercial',
    'industrial', 'civic', 'civic', 'barn', 'apartments'];
  SF.kindOf = function (d) { return SF.protectedOf(d) ? 'civic' : KIND[(d >> 10) & 15]; };

  /* ---------------------------------------------------------------- the point and the id */
  var D2R = M.PI / 180, QL = 23;
  SF.mercX = function (lon) { return (lon + 180) / 360; };
  SF.mercY = function (lat) { var s = M.sin(M.max(-85.05, M.min(85.05, lat)) * D2R); return 0.5 - M.log((1 + s) / (1 - s)) / (4 * M.PI); };
  /* the centroid floored onto zoom z's tile grid of 4096 (the tile, and the point in it) */
  SF.quantize = function (lon, lat, z) {
    var n = M.pow(2, z + 12), gx = M.floor(SF.mercX(lon) * n), gy = M.floor(SF.mercY(lat) * n);
    return { x: M.floor(gx / 4096), y: M.floor(gy / 4096), px: gx % 4096, py: gy % 4096 };
  };
  function keyOf(tx, ty) { var s = ''; for (var i = QL - 1; i >= 0; i--) s += String(((tx >>> i) & 1) + 2 * ((ty >>> i) & 1)); return s; }
  /* the level-23 quadkey of a seed's point (z 11-23: the grid's unit divides a level-23 cell exactly) */
  SF.qkeyOf = function (z, x, y, px, py) {
    var sh = M.pow(2, z + 12 - QL), gx = x * 4096 + px, gy = y * 4096 + py;
    return keyOf(M.floor(gx / sh), M.floor(gy / sh));
  };
  SF.qkey = function (lon, lat) { var n = M.pow(2, QL); return keyOf(M.min(n - 1, M.floor(SF.mercX(lon) * n)), M.min(n - 1, M.floor(SF.mercY(lat) * n))); };
  SF.pointOf = function (z, x, y, px, py) {
    var n = M.pow(2, z) * 4096, X = (x * 4096 + px + 0.5) / n, Y = (y * 4096 + py + 0.5) / n;
    return [X * 360 - 180, M.atan(Math.sinh(M.PI * (1 - 2 * Y))) / D2R];
  };

  /* ---- format 3's block (see the header): packBlock(seeds [{ x, y, d, f, s (street index, -1 or none), a (number,
     0 or none), g (GERS id or none) }]) → Uint8Array; unpackBlock(bytes) → { n, x, y (Int32Array), d (Uint16Array), f
     (Uint8Array), s (Int32Array, -1 none), a (Int32Array, 0 none), g (strings, or null) } in the block's order */
  var UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  function zz(v) { return v < 0 ? -2 * v - 1 : 2 * v; }
  function unzz(u) { return u % 2 ? -(u + 1) / 2 : u / 2; }
  function put(o, v) { while (v > 127) { o.push((v % 128) + 128); v = M.floor(v / 128); } o.push(v); }
  SF.packBlock = function (seeds) {
    var S = seeds.map(function (p) { return { x: p.x | 0, y: p.y | 0, d: p.d & 65535, f: p.f & 255, s: p.s == null || p.s < 0 ? 0 : p.s + 1, a: p.a > 0 ? p.a | 0 : 0, g: p.g || null }; });
    S.sort(function (a, b) { return a.s - b.s || a.a - b.a || a.x - b.x || a.y - b.y; });
    var gers = S.some(function (p) { return p.g; }), flag = !gers ? 0 : S.every(function (p) { return p.g && UUID.test(p.g); }) ? 1 : 2;
    var o = [], i, px = 0, py = 0, ps = 0, pa = 0;
    put(o, 3); put(o, S.length); put(o, flag);
    for (i = 0; i < S.length; i++) { put(o, zz(S[i].x - px)); put(o, zz(S[i].y - py)); px = S[i].x; py = S[i].y; }
    for (i = 0; i < S.length; i++) o.push(S[i].d & 255, S[i].d >> 8);
    for (i = 0; i < S.length; i++) o.push(S[i].f);
    for (i = 0; i < S.length; i++) { put(o, zz(S[i].s - ps)); ps = S[i].s; }
    for (i = 0; i < S.length; i++) { put(o, zz(S[i].a - pa)); pa = S[i].a; }
    if (flag === 1) S.forEach(function (p) { var h = p.g.replace(/-/g, ''); for (var k = 0; k < 32; k += 2) o.push(parseInt(h.substr(k, 2), 16)); });
    else if (flag === 2) S.forEach(function (p) { var b = unescape(encodeURIComponent(String(p.g || ''))); put(o, b.length); for (var k = 0; k < b.length; k++) o.push(b.charCodeAt(k)); });
    return new Uint8Array(o);
  };
  SF.unpackBlock = function (b) {
    var q = 0, i;
    function get() { var r = 0, m = 1, c; do { c = b[q++]; r += (c & 127) * m; m *= 128; } while (c & 128); return r; }
    if (get() !== 3) return null;
    var n = get(), flag = get(), R = { n: n, x: new Int32Array(n), y: new Int32Array(n), d: new Uint16Array(n), f: new Uint8Array(n), s: new Int32Array(n), a: new Int32Array(n), g: null };
    var px = 0, py = 0, ps = 0, pa = 0;
    for (i = 0; i < n; i++) { px += unzz(get()); py += unzz(get()); R.x[i] = px; R.y[i] = py; }
    for (i = 0; i < n; i++) { R.d[i] = b[q] | (b[q + 1] << 8); q += 2; }
    for (i = 0; i < n; i++) R.f[i] = b[q++];
    for (i = 0; i < n; i++) { ps += unzz(get()); R.s[i] = ps - 1; }
    for (i = 0; i < n; i++) { pa += unzz(get()); R.a[i] = pa; }
    if (flag === 1) { R.g = []; for (i = 0; i < n; i++) { var h = ''; for (var k = 0; k < 16; k++) { h += (b[q] < 16 ? '0' : '') + b[q].toString(16); q++; } R.g.push(h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20)); } }
    else if (flag === 2) { R.g = []; for (i = 0; i < n; i++) { var L = get(), t = ''; for (var j = 0; j < L; j++) t += String.fromCharCode(b[q++]); R.g.push(decodeURIComponent(escape(t))); } }
    return R;
  };

  /* (2026-12-13) THE MAP'S PURE COLORS: OpenStreetMap's roof:colour and building:colour come through Overture as the
     CSS color of a name ("red" #ff0000, "green" #008000): a tower's cap drawn pure red. Each is read as the material
     the mapper meant (terracotta, a copper's patina, slate, limewash). Used by tools/slice_tiles.js hexOf (new
     archives) and mirrored in ui/ui_map_slice.js (the kernel's REALC and the style's match: archives already built). */
  SF.REAL_COLOR = { '#ff0000': '#a5503a', '#008000': '#6f9a85', '#00ff00': '#6f9a85', '#0000ff': '#4f5d70', '#ffff00': '#d8c060',
    '#ffa500': '#c87840', '#a52a2a': '#7a4a35', '#8b4513': '#6e4a36', '#800000': '#6a2a2a', '#000000': '#2a2a2c', '#ffffff': '#e8e4da', '#00ffff': '#8fb3b0',
    '#ff00ff': '#8a5a6a', '#800080': '#5e4a5e', '#000080': '#3e4a60', '#008080': '#5f8a85', '#808000': '#7a7650', '#ffc0cb': '#d8b0a8', '#43b3ae': '#6f9a85', '#33a192': '#6f9a85', '#e96b39': '#b0603f' };
  SF.realColor = function (c) { if (typeof c !== 'string') return c; var k = c.toLowerCase(); return SF.REAL_COLOR[k] || c; };

  /* (2026-12-23) a city whose mappers gave towers web colors by eye (New York: aquamarine and light sea green glass, crimson, coral): data/landmarks.js
     AREAS' `mute` caps a color's chroma there, the warm hues of brick and stone at `mute`, those nearer yellow (a buff stone, a bronze) down to 0.55 of it, all others at about a third; its lightness stays */
  SF.muted = function (c, cap) {
    if (typeof c !== 'string' || !/^#[0-9a-f]{6}$/i.test(c) || !cap) return c;
    var v = parseInt(c.slice(1), 16), r = v >> 16, g = (v >> 8) & 255, b = v & 255, hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo;
    var k = 255 * cap * (r === hi && g >= b && g - b >= 0.15 * d ? Math.max(0.55, Math.min(1, 1.9 - 1.8 * (g - b) / d)) : 0.35), l = 0.3 * r + 0.55 * g + 0.15 * b; if (!d || d <= k) return c;
    k /= d; return '#' + [r, g, b].map(function (x) { return ('0' + Math.max(0, Math.min(255, Math.round(l + (x - l) * k))).toString(16)).slice(-2); }).join('');
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = SF;
  if (root && root.CW) root.CW.seedFormat = SF;
})(typeof window !== 'undefined' ? window : globalThis);
