/* =====================================================================
   data/fidelity.js : THE FIDELITY ZONES (2026-12-12; notes/A_landmarks.md) — CW.fidelity in the game,
   require('src/data/fidelity.js') in node (tools/slice_build.py reads it). Data only.

   Elsewhere a building is a seed (data/seed_format.js: a point, a size class, an aspect, a floor tier) raised as its
   region's generic house or block: about 5 bytes a building, the Earth within its budget. In the historic centers
   of the famous cities that is not enough: the player knows their streets. Inside a zone every building keeps its
   real footprint (simplified to ~0.4 m) and its parts, as a landmark does: MapLibre raises them, the mesh dresses
   their walls in the look's facades (ui/ui_map_slice.js: a seed inside a kept footprint is not raised again; its
   home, its address and its sale are unchanged). Cost: about 25-40 bytes a building more (measured: A_landmarks.md).

   A ZONE: { id, label, box: [west, south, east, north] (degrees) }. Keep them to the centers: a zone is a few square
   kilometers, not a city. HOW TO ADD ONE: append it here, then rebuild the area's or region's archives
   (tools/slice_build.py --stage derive; slice_region.js / region.yml): an extract needs no refetch.
     .ZONES · .zoneAt(lon, lat) · .sql(lonExpr, latExpr) (the pipeline's predicate) · .validate()
   ===================================================================== */
(function (root) {
  'use strict';
  var F = {};
  F.ZONES = [
    { id: 'rome_centro', label: 'Rome: the centro storico, the Forum, the Palatine, Trastevere', box: [12.462, 41.882, 12.506, 41.912] },
    { id: 'vienna_innere', label: 'Vienna: the Innere Stadt and the Ring', box: [16.355, 48.199, 16.384, 48.218] },
    { id: 'paris_centre', label: 'Paris: the islands, the Louvre, the Marais, the Latin Quarter', box: [2.320, 48.846, 2.366, 48.866] },
    { id: 'london_core', label: 'London: Westminster, the Strand, the City', box: [-0.145, 51.497, -0.075, 51.520] },
    { id: 'berlin_mitte', label: 'Berlin: Mitte, the Museum Island, Unter den Linden', box: [13.372, 52.510, 13.415, 52.526] },
    { id: 'istanbul_old', label: 'Istanbul: Sultanahmet and the Grand Bazaar', box: [28.962, 41.000, 28.986, 41.016] },
    { id: 'moscow_center', label: 'Moscow: the Kremlin, Kitay-gorod, the Arbat', box: [37.592, 55.744, 37.636, 55.762] },
    { id: 'manhattan_core', label: 'New York: Lower and Midtown Manhattan', box: [-74.020, 40.700, -73.965, 40.770] },
    { id: 'budapest_core', label: 'Budapest: the Castle Hill, the Parliament, the Inner City', box: [19.030, 47.490, 19.062, 47.512] },
    { id: 'st_petersburg_core', label: 'Leningrad: the Winter Palace, Nevsky Prospekt', box: [30.300, 59.930, 30.345, 59.945] }
  ];
  F.zoneAt = function (lon, lat) {
    for (var i = 0; i < F.ZONES.length; i++) { var b = F.ZONES[i].box; if (lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3]) return F.ZONES[i]; }
    return null;
  };
  /* the pipeline's SQL predicate (07_seeds.sql): true where a building's point is in a zone */
  F.sql = function (lon, lat) {
    if (!F.ZONES.length) return 'FALSE';
    return '(' + F.ZONES.map(function (z) { var b = z.box; return '(' + lon + ' BETWEEN ' + b[0] + ' AND ' + b[2] + ' AND ' + lat + ' BETWEEN ' + b[1] + ' AND ' + b[3] + ')'; }).join(' OR ') + ')';
  };
  F.validate = function () {
    var bad = [], seen = {};
    F.ZONES.forEach(function (z) {
      var b = z.box || [];
      if (!z.id || seen[z.id]) bad.push('zone id: ' + z.id); seen[z.id] = 1;
      if (b.length !== 4 || !(b[0] < b[2] && b[1] < b[3])) bad.push(z.id + ': box');
      else if ((b[2] - b[0]) * (b[3] - b[1]) > 0.006) bad.push(z.id + ': larger than a center');
    });
    return bad;
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = F;
  if (root && root.CW) { root.CW.data = root.CW.data || {}; root.CW.fidelity = F; }
})(typeof window !== 'undefined' ? window : globalThis);
