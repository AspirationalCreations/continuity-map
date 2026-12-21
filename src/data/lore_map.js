/* =====================================================================
   data/lore_map.js : THE LORE OVERRIDES ON THE MAP (2026-12-12; MASTER_SPEC 4.1.4, the curated lore registry;
   notes/A_landmarks.md) — CW.loreMap in the game, require('src/data/lore_map.js') in node.
   Data only, applied by the page when it draws (ui/ui_map_slice.js), never baked into the archives: an entry switched
   off (on: false) restores the real map with no rebuild. Each entry:
     id, label, on (drawn or not), status ('provisional': the creator's decision may change; 'decided'), why
     hide    Overture building ids (GERS) whose kept footprints and parts are not drawn (the real buildings on a site
             the lore rebuilds)
     hideParts  Overture building part ids (GERS): those parts alone not drawn (what was never built in this world)
     clear   polygons [[lon, lat], …]: the seeds there (and the 2035 layer's buildings) are not raised
     lawn    polygons [[lon, lat], …]: the land up close drawn over the map's pavements there (a lawn paved in our world)
     build   the lore's buildings: { name, parts: [{ foot: [[lon, lat], …], h, h0, colour }] }, drawn as landmarks; with
             mesh: true also by the street-level mesh (walls, windows, roof) as a landmark entry lm ({ cls, wall, roof }: data/landmarks.js's)
    skyline districts where the lore's 2035 raised more towers than today's: [{ name, area: [[lon, lat], …], core: [lon,
            lat], r (m: the core's reach), share (of the area's raisable seeds: post-1976, not houses, at least minA m²),
            minA, floors: [low, high] (at the core; half the extra at the reach), towers (the share of the real towers of
            16-45 floors rebuilt taller, at least half again, from inside their footprints), keep: [[lon, lat, m, what]]
            (iconic lower buildings left as they are) }]: the worker raises those seeds, by their hash, into towers with
            setbacks (a pre-1976 row house never; a real tower over 45 floors never)
   ACCESSORS: .entries() (those on) · .hidden() → [GERS ids] · .hiddenParts() → [short ids] (parts carry their building's
   short id, shortId(g)) · .table() → { clear: [[[x, y], …]], sky: [{ area, core, r, share, minA, f0, f1 }] in world units (0..1) } for the worker · .geojson() → the
   built parts as a FeatureCollection (props: render_height, render_min_height, colour, name)
   · .shortId(g) → FNV-1a of the id in base 36 (tools/slice_tiles.js writes the same on each part as `b`)
   ===================================================================== */
(function (root) {
  'use strict';
  var L = {};
  /* the Twin Towers: the footprints are the memorial pools' (Overture 2026-11-18.0: the North and South Pools, 54.3 m
     squares where the towers stood) grown to the towers' 63.4 m about their middles; heights 417 m and 415 m, the North
     Tower's antenna to 526 m; the aluminum skin */
  var SKIN = '#b9bec4';
  L.ENTRIES = [
    /* the Reichstag: in this world Germany stayed divided and the Bundestag never moved to Berlin, so the building stands
       as the 1960s left it (Baumgarten's restoration, flat roofs behind the four corner towers): no glass dome of 1999 */
    { id: 'reichstag_no_dome', label: 'The Reichstag without its 1999 dome', on: true, status: 'decided',
      why: 'The creator, 2026-12-12: the Reichstag without the new dome.',
      hideParts: ['12635a88-8043-3a2b-b582-f726e1ef432e'] },   /* (the glass dome, 25-48 m over the plenary hall) */
    /* the Palast der Republik (Graffunder, 1976): 180 by 85 m, 32 m high, two solid outer blocks and a middle piece
       (German Wikipedia, its coordinates too), its long side along the Spree; the front to Marx-Engels-Platz copper-brown
       mirrored glass (dpa). The blocks' lengths (62, 56, 62 m), the middle's 28 m and the white ends are ours. No asbestos closure of 1990 in this world: it stands in use */
    { id: 'berlin_palast', label: 'The Palast der Republik, no Humboldt Forum', on: true, status: 'decided',
      why: 'The creator, 2026-12-13: Berlin is divided in 2035; the Palast stands, not the rebuilt palace.',
      hide: ['e4700c18-1e58-45dd-8aa6-a813dcc0832f'],
      build: [
        { name: 'Palast der Republik', mesh: true, lm: { cls: 'civic', wall: { col: '#8a5f3c', mat: 'glass', win: 'curtain', floor: 4, ground: 5 }, roof: { shape: 'flat', mat: 'membrane', col: '#b9b6ae' } }, parts: [
          { foot: [[13.400881, 52.517887], [13.401400, 52.517449], [13.402417, 52.517896], [13.401899, 52.518334]], h: 32, h0: 0, colour: '#8a5f3c' },
          { foot: [[13.401883, 52.517041], [13.402401, 52.516603], [13.403419, 52.517050], [13.402901, 52.517488]], h: 32, h0: 0, colour: '#8a5f3c' },
          { foot: [[13.401429, 52.517462], [13.401913, 52.517054], [13.402871, 52.517475], [13.402387, 52.517883]], h: 28, h0: 0, colour: '#8a5f3c' }] },
        { name: 'Palast der Republik', mesh: true, lm: { cls: 'civic', wall: { col: '#efece4', mat: 'stone', win: 'none' }, roof: { shape: 'flat', mat: 'membrane', col: '#b9b6ae' } }, parts: [
          { foot: [[13.400864, 52.517901], [13.400881, 52.517887], [13.401899, 52.518334], [13.401882, 52.518348]], h: 32, h0: 0, colour: '#efece4' },
          { foot: [[13.402401, 52.516603], [13.402419, 52.516588], [13.403436, 52.517036], [13.403419, 52.517050]], h: 32, h0: 0, colour: '#efece4' }] }
      ] },
    { id: 'wtc_twin_towers', label: 'The World Trade Center\'s Twin Towers', on: true, status: 'provisional',
      why: 'The creator, 2026-12-12 (provisional): the towers stand in 2035. Switch off to restore today\'s site.',
      hide: ['619188bb-d1a3-4dae-9399-b971a791a5d4',   /* One World Trade Center */
        '6b866d52-0bec-433a-b189-aa300a8b8426',   /* 2 World Trade Center */
        '9c51ed5b-ee69-49f8-828e-2fc5613359a9',   /* 3 World Trade Center */
        'cdb1d399-4595-4ccd-987a-abc5bb29c5fa',   /* 4 World Trade Center */
        'b63251e6-3c2b-44cb-8fb9-dd5de3984930',   /* the Oculus */
        '386b00c7-e5cc-484d-bed3-ccbb159b5409',   /* the 9/11 Memorial & Museum */
        '38c79aee-f277-48e8-9d49-7efd5d33e5a5'],  /* the Perelman Center */
      clear: [[[-74.0138, 40.7102], [-74.0112, 40.7102], [-74.0112, 40.7128], [-74.0138, 40.7128]]],
      build: [
        { name: '1 World Trade Center (North Tower)', parts: [
          { foot: [[-74.0133213, 40.7125267], [-74.0136869, 40.7120291], [-74.0130299, 40.7117517], [-74.0126643, 40.7122493]], h: 417, h0: 0, colour: SKIN },
          { foot: [[-74.013185, 40.7121641], [-74.0132084, 40.7121321], [-74.0131662, 40.7121143], [-74.0131428, 40.7121463]], h: 526, h0: 417, colour: '#d0d0d0' }] },
        { name: '2 World Trade Center (South Tower)', parts: [
          { foot: [[-74.0132262, 40.7114171], [-74.0135918, 40.7109195], [-74.0129348, 40.7106421], [-74.0125692, 40.7111397]], h: 415, h0: 0, colour: SKIN }] }
      ] },
    /* the White House's East Wing: the 2025 ballroom (OpenStreetMap's "State Ballroom", its site from the East Wing to
       the south lawn's drive) never built in this world; the East Wing of 1942 (two storeys and its balustrade, the
       lower entrance hall on the east) and the East Colonnade to the residence stand as they did. Traced from the
       District of Columbia's 2023 orthophoto (8 cm, OCTO); heights from photos (the residence's 18 m, the West Wing's) */
    { id: 'wh_east_wing', label: 'The White House\'s East Wing of 1942 and its Rose Garden lawn, no ballroom', on: true, status: 'decided',
      why: 'The creator, 2026-12-13 (decided): no ballroom; the East Wing of 1942 stands in 2035.',
      hide: ['84101627-a8b4-4d6b-b506-be9a79a1b8d7'],   /* (the State Ballroom) */
      lawn: [[[-77.0372768, 38.8973484], [-77.0368847, 38.8973484], [-77.0368847, 38.8975967], [-77.0372768, 38.8975967]],   /* (the Rose Garden's lawn, paved in 2025) */
        [[-77.03607, 38.896937], [-77.035146, 38.896937], [-77.035146, 38.897655], [-77.03607, 38.897655]]],   /* (the East Garden and the lawn south of the East Wing: the archive paves the ballroom's crowd) */
      build: [
        { name: 'East Wing', mesh: true, lm: { cls: 'palace', wall: { col: '#fbfaf6', mat: 'plaster', win: 'classical', floor: 4.5, ground: 4.5 }, roof: { shape: 'flat', mat: 'metal_roof', col: '#c8cac6', bal: 1.0 } },
          parts: [
            { foot: [[-77.03579, 38.897772], [-77.03557, 38.897772], [-77.03557, 38.89739], [-77.03579, 38.89739]], h: 11, h0: 0, colour: '#fbfaf6' },
            { foot: [[-77.03557, 38.897737], [-77.035494, 38.897737], [-77.035494, 38.897432], [-77.03557, 38.897432]], h: 7.5, h0: 0, colour: '#fbfaf6' }] },
        { name: 'East Colonnade', mesh: true, lm: { cls: 'palace', wall: { col: '#f4f1ea', mat: 'plaster', win: 'tall', floor: 4.5 }, roof: { shape: 'flat', mat: 'membrane', col: '#a08274' } },
          parts: [
            { foot: [[-77.03625, 38.897705], [-77.03579, 38.897705], [-77.03579, 38.897545], [-77.03587, 38.897545], [-77.03587, 38.8976], [-77.03625, 38.8976]], h: 5, h0: 0, colour: '#f4f1ea' }] }
      ] },
    /* the skyline: the 2035 of this world built higher than ours (the creator, 2026-12-12: "even more impressive than it
       is today"); the areas follow today's tall districts and the lots likely to have gone up first */
    { id: 'nyc_skyline_2035', label: 'New York\'s 2035 skyline', on: true, status: 'provisional',
      why: 'The creator, 2026-12-12 (provisional): the skyline more impressive than today\'s. Switch off for today\'s heights.',
      skyline: [
        { name: 'Midtown', keep: [[-73.9897, 40.7411, 60, 'the Flatiron'], [-73.9727, 40.7594, 50, 'Lever House'], [-73.9722, 40.7583, 60, 'the Seagram'],
            [-73.9735, 40.7614, 50, '550 Madison'], [-73.9788, 40.7590, 230, 'Rockefeller Center'], [-73.9680, 40.7489, 120, 'the United Nations'],
            [-73.9772, 40.7527, 120, 'Grand Central and the Chrysler'], [-73.9857, 40.7484, 60, 'the Empire State']], area: [[-73.9990, 40.7530], [-73.9745, 40.7428], [-73.9605, 40.7610], [-73.9850, 40.7712]], core: [-73.9805, 40.7560], r: 1500, share: 0.30, minA: 250, floors: [40, 115], towers: 0.5 },
        { name: 'Financial District', area: [[-74.0170, 40.7030], [-74.0110, 40.7005], [-74.0040, 40.7040], [-73.9990, 40.7085], [-74.0050, 40.7150], [-74.0105, 40.7170], [-74.0160, 40.7140]], core: [-74.0090, 40.7075], r: 900, share: 0.30, minA: 250, floors: [40, 105], towers: 0.45 },
        { name: 'Hudson Yards', area: [[-74.0085, 40.7500], [-74.0015, 40.7470], [-73.9945, 40.7560], [-74.0020, 40.7600]], core: [-74.0010, 40.7535], r: 600, share: 0.40, minA: 250, floors: [45, 110], towers: 0.6 },
        { name: 'Jersey City', area: [[-74.0445, 40.7110], [-74.0310, 40.7110], [-74.0290, 40.7300], [-74.0420, 40.7310]], core: [-74.0350, 40.7190], r: 900, share: 0.25, minA: 250, floors: [35, 85], towers: 0.5 },
        { name: 'Long Island City', area: [[-73.9590, 40.7400], [-73.9395, 40.7400], [-73.9360, 40.7525], [-73.9520, 40.7565]], core: [-73.9440, 40.7475], r: 700, share: 0.25, minA: 250, floors: [35, 80], towers: 0.5 },
        { name: 'Downtown Brooklyn', area: [[-73.9935, 40.6865], [-73.9775, 40.6845], [-73.9765, 40.6965], [-73.9905, 40.6985]], core: [-73.9840, 40.6915], r: 700, share: 0.25, minA: 250, floors: [35, 85], towers: 0.5 }
      ] }
  ];

  L.entries = function () { return L.ENTRIES.filter(function (e) { return e.on; }); };
  L.shortId = function (g) {
    var h = 0x811c9dc5, s = String(g);
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(36);
  };
  L.hidden = function () { var o = []; L.entries().forEach(function (e) { (e.hide || []).forEach(function (g) { o.push(g); }); }); return o; };
  L.hiddenParts = function () { return L.hidden().map(L.shortId); };
  /* (single parts a lore entry takes away, by their own GERS ids: `hideParts` (the Reichstag's 1999 dome)) */
  L.hiddenPieces = function () { var o = []; L.entries().forEach(function (e) { (e.hideParts || []).forEach(function (g) { o.push(L.shortId(g)); }); }); return o; };
  function world(p) {
    var s = Math.sin(Math.max(-85.05, Math.min(85.05, p[1])) * Math.PI / 180);
    return [(p[0] + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
  }
  L.table = function () {
    var clear = [], sky = [], build = [];
    L.entries().forEach(function (e) {
      (e.clear || []).forEach(function (pl) { clear.push(pl.map(world)); });
      (e.build || []).forEach(function (b, bi) {   /* (a build marked mesh: its parts drawn by the street-level mesh too, with its own facade entry lm) */
        if (b.mesh) b.parts.forEach(function (p, pi) { build.push({ g: 'lore:' + e.id + ':' + bi + ':' + pi, name: b.name, ring: p.foot.map(world), h: p.h, h0: p.h0 || 0, colour: p.colour, lm: b.lm || null }); });
      });
      (e.skyline || []).forEach(function (d) {
        var c = world(d.core), mpw = 40075016.686 * Math.cos(d.core[1] * Math.PI / 180);   /* (meters a world unit at the core) */
        sky.push({ area: d.area.map(world), core: c, r: d.r / mpw, share: d.share, minA: d.minA, f0: d.floors[0], f1: d.floors[1], towers: d.towers || 0,
          keep: (d.keep || []).map(function (k) { var w = world(k); return [w[0], w[1], k[2] / mpw]; }) });
      });
    });
    return { clear: clear, sky: sky, build: build };
  };
  L.lawnGeoJSON = function () {
    var f = [];
    L.entries().forEach(function (e) { (e.lawn || []).forEach(function (pl) { f.push({ type: 'Feature', properties: { lore: e.id }, geometry: { type: 'Polygon', coordinates: [pl.concat([pl[0]])] } }); }); });
    return { type: 'FeatureCollection', features: f };
  };
  L.geojson = function () {
    var f = [];
    L.entries().forEach(function (e) {
      (e.build || []).forEach(function (b) {
        b.parts.forEach(function (p) {
          var ring = p.foot.concat([p.foot[0]]);
          var pp = { render_height: p.h, render_min_height: p.h0 || 0, colour: p.colour, name: b.name, lore: e.id };
          if (b.lm && b.lm.roof && b.lm.roof.col) pp.rc = b.lm.roof.col;   /* (its roof's color: the top MapLibre still draws over the mesh's walls) */
          f.push({ type: 'Feature', properties: pp,
            geometry: { type: 'Polygon', coordinates: [ring] } });
        });
      });
    });
    return { type: 'FeatureCollection', features: f };
  };

  if (root && root.CW) root.CW.loreMap = L;
  if (typeof module !== 'undefined' && module.exports) module.exports = L;
})(typeof window !== 'undefined' ? window : globalThis);
