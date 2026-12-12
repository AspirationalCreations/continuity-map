/* =====================================================================
   data/lore_map.js : THE LORE OVERRIDES ON THE MAP (2026-12-12; MASTER_SPEC 4.1.4, the curated lore registry;
   notes/A_landmarks.md) — CW.loreMap in the game, require('src/data/lore_map.js') in node.
   Data only, applied by the page when it draws (ui/ui_map_slice.js), never baked into the archives: an entry switched
   off (on: false) restores the real map with no rebuild. Each entry:
     id, label, on (drawn or not), status ('provisional': the creator's decision may change; 'decided'), why
     hide    Overture building ids (GERS) whose kept footprints and parts are not drawn (the real buildings on a site
             the lore rebuilds)
     clear   polygons [[lon, lat], …]: the seeds there (and the 2035 layer's buildings) are not raised
     build   the lore's buildings: { name, parts: [{ foot: [[lon, lat], …], h, h0, colour }] }, drawn as landmarks
   ACCESSORS: .entries() (those on) · .hidden() → [GERS ids] · .hiddenParts() → [short ids] (parts carry their building's
   short id, shortId(g)) · .table() → { clear: [[[x, y], …]] in world units (0..1) } for the worker · .geojson() → the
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
  function world(p) {
    var s = Math.sin(Math.max(-85.05, Math.min(85.05, p[1])) * Math.PI / 180);
    return [(p[0] + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
  }
  L.table = function () {
    var clear = [];
    L.entries().forEach(function (e) { (e.clear || []).forEach(function (pl) { clear.push(pl.map(world)); }); });
    return { clear: clear };
  };
  L.geojson = function () {
    var f = [];
    L.entries().forEach(function (e) {
      (e.build || []).forEach(function (b) {
        b.parts.forEach(function (p) {
          var ring = p.foot.concat([p.foot[0]]);
          f.push({ type: 'Feature', properties: { render_height: p.h, render_min_height: p.h0 || 0, colour: p.colour, name: b.name, lore: e.id },
            geometry: { type: 'Polygon', coordinates: [ring] } });
        });
      });
    });
    return { type: 'FeatureCollection', features: f };
  };

  if (root && root.CW) root.CW.loreMap = L;
  if (typeof module !== 'undefined' && module.exports) module.exports = L;
})(typeof window !== 'undefined' ? window : globalThis);
