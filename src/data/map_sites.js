/* =====================================================================
   data/map_sites.js : THE MAP'S CURATED REAL SITES (2026-12-12; notes/A_landmarks.md, tier 4) — CW.mapSites in the
   game, require('src/data/map_sites.js') in node. The real world as it stands (not the lore: data/lore_map.js holds
   what this world's history changed), where the map's data cannot say it: Overture has no class for ruins, so the
   Roman Forum's temple remains would be raised as houses with tiled roofs.
   Each entry: id, label, kind ('ruins'), area [[lon, lat], …], h [low, high] (m: each seed's height by its hash),
   colors (the stone's). The worker (ui/ui_map_slice.js) draws an unprotected seed inside as a ruin: its height in
   that range (never above its own), a flat top, stone walls with no windows or doors, the site's stone. Protected
   seeds (kept footprints: the churches, the named temples with parts) are not touched.
   ACCESSORS: .entries() · .table() → { ruins: [{ area: [[x, y], …] in world units (0..1), h0, h1, colors }] }
   ===================================================================== */
(function (root) {
  'use strict';
  var S = {};
  var MARBLE = ['#ddd2b8', '#d3c6a8', '#e4dbc6', '#cbbd9c'];   /* (Pentelic marble, weathered) */
  var TRAVERTINE = ['#d9cdb5', '#cdbfa2', '#e2d8c4', '#c2b293', '#d4c3a3'];
  S.ENTRIES = [
    { id: 'athens_acropolis', label: 'The Acropolis (its top)', kind: 'ruins', h: [0.6, 3], colors: MARBLE,
      area: [[23.7247, 37.9714], [23.7252, 37.9722], [23.7266, 37.9726], [23.7282, 37.9724], [23.7287, 37.9716], [23.7280, 37.9709], [23.7262, 37.9706], [23.7250, 37.9709]] },
    { id: 'athens_agora', label: 'The Ancient Agora of Athens', kind: 'ruins', h: [0.6, 4], colors: MARBLE,
      area: [[23.7204, 37.9746], [23.7209, 37.9756], [23.7225, 37.9757], [23.7238, 37.9756], [23.7245, 37.9741], [23.7230, 37.9738], [23.7212, 37.9739]] },
    /* (2027-01-01) Giza's tombs in the wide views; up close data/ruins.js draws them: heights ESTIMATES */
    { id: 'giza_west', label: 'The western cemetery, Giza', kind: 'ruins', h: [1.6, 4.8], colors: ['#bfa67c', '#b29a70', '#c9b189', '#a8906a', '#b8a078'],
      area: [[31.1256, 29.9826], [31.1274, 29.9830], [31.1290, 29.9816], [31.1330, 29.9816], [31.1330, 29.9764], [31.1268, 29.9778], [31.1256, 29.9800]] },
    { id: 'giza_east', label: 'The eastern cemetery, Giza', kind: 'ruins', h: [1.6, 4.8], colors: ['#bfa67c', '#b29a70', '#c9b189', '#a8906a', '#b8a078'],
      area: [[31.1330, 29.9816], [31.1364, 29.9806], [31.1380, 29.9797], [31.1386, 29.9786], [31.1385, 29.9764], [31.1330, 29.9764]] },
    { id: 'giza_south', label: 'The central field, Giza', kind: 'ruins', h: [1.6, 4.8], colors: ['#bfa67c', '#b29a70', '#c9b189', '#a8906a', '#b8a078'],
      area: [[31.1256, 29.9778], [31.1330, 29.9764], [31.1385, 29.9764], [31.1388, 29.9744], [31.1379, 29.9734], [31.1374, 29.9716], [31.1320, 29.9708], [31.1256, 29.9708]] },
    { id: 'rome_forum', label: 'The Roman Forum', kind: 'ruins', h: [2, 12], colors: TRAVERTINE,
      area: [[12.4836, 41.8925], [12.4846, 41.8936], [12.4870, 41.8937], [12.4894, 41.8917], [12.4889, 41.8905], [12.4868, 41.8907], [12.4849, 41.8915]] },
    { id: 'rome_palatine', label: 'The Palatine Hill', kind: 'ruins', h: [3, 16], colors: TRAVERTINE,
      area: [[12.4853, 41.8889], [12.4872, 41.8906], [12.4893, 41.8903], [12.4906, 41.8893], [12.4893, 41.8870], [12.4868, 41.8868]] },
    { id: 'rome_fora_trajan', label: 'The Fora of Trajan and Augustus', kind: 'ruins', h: [2, 14], colors: TRAVERTINE,
      area: [[12.4838, 41.8952], [12.4850, 41.8963], [12.4868, 41.8958], [12.4880, 41.8945], [12.4870, 41.8937], [12.4848, 41.8940]] },
    { id: 'rome_circus_maximus', label: 'The Circus Maximus', kind: 'ruins', h: [1, 6], colors: TRAVERTINE,
      area: [[12.4840, 41.8870], [12.4878, 41.8853], [12.4870, 41.8840], [12.4831, 41.8858]] }
  ];
  S.entries = function () { return S.ENTRIES; };
  function world(p) {
    var s = Math.sin(Math.max(-85.05, Math.min(85.05, p[1])) * Math.PI / 180);
    return [(p[0] + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)];
  }
  S.table = function () {
    return { ruins: S.ENTRIES.filter(function (e) { return e.kind === 'ruins'; }).map(function (e) { return { area: e.area.map(world), h0: e.h[0], h1: e.h[1], colors: e.colors }; }) };
  };
  if (root && root.CW) root.CW.mapSites = S;
  if (typeof module !== 'undefined' && module.exports) module.exports = S;
})(typeof window !== 'undefined' ? window : globalThis);
