/* =====================================================================
   data/fidelity.js : THE FIDELITY ZONES (2026-12-12; notes/A_landmarks.md) — CW.fidelity in the game,
   require('src/data/fidelity.js') in node (tools/slice_build.py reads it). Data only.

   Elsewhere a building is a seed (data/seed_format.js: a point, a size class, an aspect, a floor tier) raised as its
   region's generic house or block: about 5 bytes a building, the Earth within its budget. In the historic centers
   of the famous cities that is not enough: the player knows their streets. Inside a zone every building keeps its
   real footprint (simplified to ~0.4 m) and its parts, as a landmark does: the map raises them, the mesh dresses
   their walls in the look's facades (ui/ui_map_slice.js: a seed inside a kept footprint is not raised again; its
   home, its address and its sale are unchanged). Cost: about 25-40 bytes a building more (measured: A_landmarks.md).

   A ZONE: { id, label, box: [west, south, east, north] (degrees) }. Keep them to the centers: a zone is a few square
   kilometers, not a city. HOW TO ADD ONE: append it here, then rebuild the area's or region's archives
   (tools/slice_build.py --stage derive; slice_region.js / region.yml): an extract needs no refetch.
   heights (2026-12-23, read by tools/slice_tiles.js): the walls of a building the map gives no height, measured against the city's laser scan:
     { wall: [a, b]: a + b m a floor; none: [lo, hi] where it gives no floors either, by the building's hash; small: the same under 80 m2 }.
     (Vienna, Washington) floors: [h1, h2, ...] in place of wall: the walls' height by the count of floors, 3 m a floor over the last;
       area: [[m2, h], ...] in place of none and small: by the outline's area, straight lines between. What a zone leaves out stays as elsewhere.
     Without it a building is as tall as its floor tier (7 to 11 floors: 32 m), too tall where most stand at the tier's foot.
     (Vienna) ridge: m from a mapped height down to the walls, where the city's mapped heights were measured to be the roof's top (not all are: Paris's and
       Berlin's stop at the eaves, notes/A_heroes.md): the page puts its roof on the walls. Less under a narrow or a low house, the map's own roof height
       where it gives one; none under a flat roof.
     .KNOWN: single buildings' heights · .ZONES · .zoneAt(lon, lat) · .wallOf(heights, floors, area, r) · .underRoof(heights, h, area, perimeter, roofHeight) · .PART_TOPS · .PART_KNOWN · .partWalls(lon, lat, h, h0, area, perimeter, roofHeight) · .sql(lonExpr, latExpr) (the pipeline's predicate) · .validate()
   ===================================================================== */
(function (root) {
  'use strict';
  var F = {};
  /* (2026-12-29, notes/A_ground.md) DOWNTOWNS, rings [[lon, lat], ...]: the bare ground is pavement, the parks' lawns over it (tools/slice_tiles.js), and the 2035 layer's houses are city buildings (data/growth.js).
     Detroit's: inside the Lodge, Fisher and Chrysler freeways (their middles as mapped, some 40 m in) and the river */
  F.DOWNTOWNS = [[[-83.0500, 42.3245], [-83.0527, 42.3268], [-83.0546, 42.3275], [-83.0589, 42.3302], [-83.0600, 42.3315], [-83.0614, 42.3328], [-83.0635, 42.3349], [-83.0634, 42.3350], [-83.0595, 42.3359], [-83.0573, 42.3369], [-83.0546, 42.3385],
    [-83.0509, 42.3403], [-83.0480, 42.3415], [-83.0457, 42.3422], [-83.0441, 42.3416], [-83.0427, 42.3401], [-83.0404, 42.3386], [-83.0382, 42.3354], [-83.0366, 42.3325], [-83.0350, 42.3312], [-83.0345, 42.3285], [-83.0420, 42.3262], [-83.0500, 42.3245]],
    /* (2026-12-31, notes/A_ist_galata.md) Istanbul: Galata, Karakoy and Pera from the Golden Horn to Taksim: no lawn between the houses; the parks and the cemeteries keep theirs */
    [[28.96828, 41.02560], [28.96911, 41.02380], [28.97095, 41.02137], [28.97429, 41.02128], [28.97619, 41.02137], [28.98000, 41.02317], [28.98357, 41.02524], [28.98833, 41.02731], [28.98970, 41.02938], [28.98970, 41.03460], [28.98738, 41.03730], [28.98357, 41.03846], [28.97857, 41.03685], [28.97500, 41.03442], [28.97333, 41.03316], [28.97238, 41.03010], [28.97083, 41.02830], [28.96988, 41.02686], [28.96828, 41.02560]]];
  /* (2026-12-31, notes/A_ist2_check.md) OPEN_LOTS: rings of DOWNTOWNS where wide unmapped lots are worn open ground, not slabs (tools/slice_tiles.js): Galata's slopes */
  F.OPEN_LOTS = [
    /* (uphill of Tersane, Kemeralti and Meclis-i Mebusan avenues only: below them lie the paved quays and Galataport's squares) */
    [[28.96960, 41.02600], [28.97160, 41.02320], [28.97470, 41.02300], [28.97560, 41.02440], [28.97810, 41.02590], [28.98070, 41.02730], [28.98240, 41.02775], [28.98430, 41.02845], [28.98600, 41.02895], [28.98860, 41.03050], [28.98940, 41.03170], [28.98970, 41.03460], [28.98738, 41.03730], [28.98357, 41.03846], [28.97857, 41.03685], [28.97500, 41.03442], [28.97333, 41.03316], [28.97238, 41.03010], [28.97083, 41.02830], [28.96960, 41.02600]],
    /* (the old city west of 28.95 E: Samatya, Fatih, Fener and Balat, clear of the shores) */
    [[28.9215, 40.9935], [28.9300, 40.9965], [28.9420, 41.0015], [28.9500, 41.0035], [28.9500, 41.0205], [28.9515, 41.0205], [28.9515, 41.0280], [28.9480, 41.0330], [28.9425, 41.0375], [28.9385, 41.0395], [28.9300, 41.0350], [28.9215, 41.0230], [28.9215, 40.9935]]];
  /* (2026-12-31, notes/A_ist2_check.md) PLAZAS: squares and quays paved in life that the map draws as nothing (land use 'q', like a mapped pedestrian area): Karakoy's square and its ferry quay, off the shore and the streets as mapped */
  F.PLAZAS = [[[31.23275, 30.04355], [31.23455, 30.04335], [31.23640, 30.04335], [31.23640, 30.04475], [31.23500, 30.04640], [31.23275, 30.04640]],   /* (2027-01-01, Cairo: Tahrir with the cleared ground before the museum's street) */
    [[28.97665, 41.0229], [28.97669, 41.02284], [28.9771, 41.02261], [28.9771, 41.02199], [28.97689, 41.02188], [28.97675, 41.02185], [28.97689, 41.0214], [28.9766, 41.0214], [28.97645, 41.0218], [28.9757, 41.02164], [28.97516, 41.02157], [28.97466, 41.02177], [28.97474, 41.02187], [28.97496, 41.022], [28.97518, 41.02229], [28.97519, 41.02234], [28.97516, 41.02247], [28.97521, 41.02265], [28.97544, 41.02278], [28.97592, 41.02286], [28.9758, 41.0228], [28.9755, 41.02273], [28.97546, 41.02271], [28.97545, 41.02266], [28.97548, 41.02261], [28.97553, 41.02259], [28.97579, 41.02264], [28.97588, 41.0225], [28.97595, 41.02248], [28.97621, 41.02265], [28.97628, 41.0226], [28.97633, 41.02261], [28.97636, 41.02264], [28.97637, 41.02269], [28.97635, 41.02273], [28.97615, 41.0229], [28.97665, 41.0229]]];
  /* (2026-12-22) KEPT GROUNDS, boxes [west, south, east, north]: the 2035 layer (data/growth.js) adds nothing in them, whatever land the archive
     has there (Washington's Mall with the memorials and the Capitol's grounds; the White House's; the Navy Memorial; the park
     south of the Willard; Arlington's Air Force Memorial, the cemetery's southern expansion and Henderson Hall; London's royal parks, Parliament and the Tower); the pipeline takes their small unnamed buildings for huts (tools/slice/07_seeds.sql) */
  F.KEPT = [[31.1180, 29.9640, 31.1385, 29.9835], [31.2555, 30.0235, 31.2645, 30.0335],   /* (2027-01-01: the plateau of Giza; Cairo's Citadel) */
    [-77.056, 38.8785, -77.0035, 38.8935], [-77.0395, 38.8935, -77.0335, 38.9005], [-77.0237, 38.8934, -77.0221, 38.8944],
    [-77.0337, 38.8953, -77.0317, 38.8965],
    [-77.0765, 38.8675, -77.0610, 38.8725], [-77.0690, 38.8658, -77.0610, 38.8675],
    /* London: Buckingham Palace with its garden and the Mall, St James's Park, Horse Guards; Trafalgar Square; Parliament Square and the Abbey; the Tower */
    [-0.1510, 51.4990, -0.1290, 51.5060], [-0.1291, 51.5073, -0.1270, 51.5086], [-0.1300, 51.4970, -0.1235, 51.5012], [-0.0790, 51.5070, -0.0740, 51.5095],
    /* Paris: the Trocadero's gardens and the Eiffel Tower's; the Champ de Mars; the Etoile; the Esplanade des Invalides; the Concorde and the Tuileries to the Louvre */
    [2.2870, 48.8560, 2.2975, 48.8625], [2.2950, 48.8520, 2.3045, 48.8580], [2.2932, 48.8726, 2.2969, 48.8750], [2.3112, 48.8568, 2.3150, 48.8625], [2.3185, 48.8605, 2.3345, 48.8668]];
  /* (2026-12-23) GONE: outlines [[lon, lat], ...] of parks and footbridges laid out only after 1989 where this world went another way: the archive leaves out
     their walks, lawns, beds, ponds and paths (tools/slice_tiles.js; whatever lies in the outline whole). The buildings: heroes.js `drop`; the decks: NO_SPANS */
  F.GONE = [
    { id: 'liberty_park', label: 'Liberty Park, New York (2016): over the vehicle security center of the rebuilding, provisional with the towers (data/lore_map.js wtc_twin_towers)', ring: [[-74.01485, 40.71050], [-74.01462, 40.71135], [-74.01215, 40.71022], [-74.01224, 40.70945], [-74.01362, 40.70975], [-74.01400, 40.71012]] },
    { id: 'zaryadye', label: 'Zaryadye Park, Moscow (2017): the Hotel Rossiya\'s ground', ring: [[37.6248, 55.7523], [37.6250, 55.7487], [37.6322, 55.7487], [37.6330, 55.7521], [37.6312, 55.7525]] },
    { id: 'patriarch', label: 'The Patriarch\'s Bridge, Moscow (2004)', ring: [[37.6052, 55.7443], [37.6066, 55.7451], [37.6106, 55.7434], [37.6093, 55.7424]] },
    { id: 'patriarch_canal', label: 'The Patriarch\'s Bridge over the canal (2007)', ring: [[37.6080, 55.7418], [37.6093, 55.7424], [37.6119, 55.7408], [37.6109, 55.7401]] },
    { id: 'manege', label: 'The fountains and the mock Neglinnaya by the Alexander Garden, the lawns over the mall (1996-97): the open 50 Years of October Square', ring: [[37.6129, 55.7547], [37.6136, 55.7542], [37.6156, 55.7553], [37.6159, 55.7560], [37.6153, 55.7567], [37.6128, 55.7553]] },
    { id: 'europe', label: 'The Rape of Europa fountain by Kiev Station (2002)', ring: [[37.5688, 55.74285], [37.5701, 55.74285], [37.5701, 55.74352], [37.5688, 55.74352]] }
  ];
  /* (2026-12-23) KNOWN: walls (m) of kept buildings to which the map gives no height, by the first 8 digits of their id: New York's, measured
     (NYC Open Data's building footprints 5zhs-2jue, height_roof, matched by outline over 0.5; notes/A_nyc.md, round 5). Read by tools/slice_tiles.js; a height on the map wins */
  F.KNOWN = {
    '027c3056': 12.5, '04e6e75d': 55.5, '050fcb9c': 21, '0648dbe0': 20.7, '067299ee': 19.5, '087b791c': 100.6, '0a66e52d': 50.6, '0d9a5e69': 35.7, '0e56fc23': 22.9, '151dbdb4': 7.2, '18efed6a': 18.3,
    '1c9e2076': 20.1, '1ec5d193': 38.7, '29d9ca3a': 15, '2fd22ff0': 22.9, '364b244d': 37.4, '3d1af45d': 13.7, '4117d49c': 126.5, '44eeee18': 8.7, '4bd07d10': 97.5, '5226dc78': 20.8, '522764d3': 5.9,
    '538af350': 6.1, '62bb5f90': 23.8, '68183308': 19.2, '6a181f3a': 39.6, '6c5d527b': 22, '76f674fb': 34.4, '7dcf00d4': 63.1, '813c0d99': 6.4, '87ef0fd7': 41.1, '8ea89b1c': 7.6, '8ec60be9': 33.5,
    '993af6dc': 26.5, 'a7f0fb0b': 36.9, 'b3c6767b': 7.3, 'bf24c22b': 25.9, 'c1474b58': 35, 'c5586c4d': 137.2, 'ca35f621': 119.5, 'cf57049b': 50.6, 'd5fa9f52': 48.7, 'd63d6f82': 24.4, 'dbe7eaa0': 7.6,
    'dd1d1293': 32.9, 'dd7abde9': 138.7, 'e9dfc00d': 49.4, 'f6022465': 45.5
  };
  F.ZONES = [
    /* (2027-01-01, notes/A_rome.md: to the Aurelian walls; before: 12.462-12.506, 41.882-41.912) */
    { id: 'rome_centro', label: 'Rome: the historic center to the Aurelian walls, Trastevere, Castel Sant\'Angelo', box: [12.444, 41.874, 12.513, 41.916] },
    { id: 'vienna_innere', label: 'Vienna: the Innere Stadt and the Ring', box: [16.355, 48.199, 16.384, 48.218], heights: { floors: [2.9, 8, 11.5, 17, 22, 23, 23, 23], ridge: 3.6 } },
    /* (2026-12-24) the southern Gürtel's council blocks of the 1920s (Reumannhof, Metzleinstaler Hof, Matteottihof, Fuchsenfeldhof): their courts are their point; heights: the eaves of 2,016 houses there */
    { id: 'vienna_guertel', label: 'Vienna: the council blocks on the Margaretengürtel', box: [16.336, 48.1755, 16.356, 48.187], heights: { floors: [3.9, 7.5, 12.8, 17.2, 20.7, 21.1, 21.1, 21.1] } },
    /* (2026-12-24) the western Gürtel: the Stadtbahn's arches and stations by their outlines (as seeds: plain boxes), the houses on both sides; heights as on the southern Gürtel */
    { id: 'vienna_westguertel', label: 'Vienna: the Stadtbahn on the western Gürtel', box: [16.3355, 48.2030, 16.3455, 48.2195], heights: { floors: [3.9, 7.5, 12.8, 17.2, 20.7, 21.1, 21.1, 21.1] } },
    /* (2026-12-25) the districts round the Belvedere, the Prater and Schönbrunn: the inner city's and the outer districts' heights as above */
    { id: 'vienna_landstrasse', label: 'Vienna: the Belvedere and the Landstraße', box: [16.372, 48.183, 16.406, 48.199], heights: { floors: [2.9, 8, 11.5, 17, 22, 23, 23, 23], ridge: 3.6 } },
    { id: 'vienna_leopoldstadt', label: 'Vienna: the Leopoldstadt to the Prater', box: [16.384, 48.199, 16.406, 48.222], heights: { floors: [2.9, 8, 11.5, 17, 22, 23, 23, 23], ridge: 3.6 } },
    { id: 'vienna_hietzing', label: 'Vienna: Schönbrunn and Hietzing', box: [16.294, 48.176, 16.326, 48.192], heights: { floors: [3.9, 7.5, 12.8, 17.2, 20.7, 21.1, 21.1, 21.1] } },
    { id: 'paris_centre', label: 'Paris: the Eiffel Tower and the Etoile to the Opera, the Louvre, the islands, the Marais, the Latin Quarter, Montmartre, the Gare de Lyon', box: [2.285, 48.838, 2.378, 48.892], heights: { wall: [2.5, 2.4], none: [14, 18], small: [8.5, 13.5] } },   /* (2026-12-23; before: 2.320-2.366, 48.846-48.866) */
    { id: 'london_core', label: 'London: Westminster, the Strand, the City', box: [-0.160, 51.494, -0.070, 51.5235] },   /* (2026-12-22: Mayfair, Buckingham Palace, the British Museum, the Tower) */
    { id: 'london_kensington', label: 'London: Knightsbridge, South Kensington, Belgravia', box: [-0.200, 51.489, -0.160, 51.508] },
    { id: 'berlin_mitte', label: 'Berlin: Mitte, the Museum Island, Unter den Linden', box: [13.372, 52.510, 13.415, 52.526], heights: { floors: [4.9, 7.9, 15.3, 17, 20, 21.1, 23.4, 24.1] } },
    /* (2026-12-24) West Berlin's own zone, its tenements' courts and fire walls (data/vernacular.js `sides`); heights: the walls of 2,457 houses there by the city's LoD2 model, middle values by floors and, where the map counts none, by the outline's area */
    { id: 'berlin_citywest', label: 'West Berlin: the Kurfürstendamm, Savignyplatz, the Zoo, Wittenbergplatz', box: [13.303, 52.498, 13.345, 52.513], heights: { floors: [4.5, 8.3, 12.7, 18.8, 21.9, 21.9, 22.9, 24.3, 25.5, 31.7], area: [[80, 6.6], [150, 7.8], [260, 20.5], [600, 21.2]] } },
    { id: 'berlin_kleistpark', label: 'West Berlin: Kleistpark, its colonnades and the Control Council', box: [13.3535, 52.4895, 13.3630, 52.4940], heights: { floors: [4.5, 8.3, 12.7, 18.8, 21.9, 21.9, 22.9, 24.3, 25.5, 31.7], area: [[80, 6.6], [150, 7.8], [260, 20.5], [600, 21.2]] } },
    /* (2026-12-29, Japan, notes/A_tokyo.md) nearly every outline has the city model's measured height (tools/plateau.py); the rest: huts and new buildings, low */
    { id: 'tokyo_center', label: 'Tokyo: Marunouchi, the Palace, Ginza, Nagatacho, Shiba, Kanda', box: [139.735, 35.653, 139.785, 35.701], heights: { floors: [3.6, 6.4, 9.4, 12.4, 15.8, 19.8, 23.6, 27.4], area: [[25, 2.8], [80, 6], [300, 9], [1200, 13]] } },
    { id: 'tokyo_asakusa', label: 'Tokyo: Ueno, Asakusa, the Sumida', box: [139.765, 35.699, 139.817, 35.723], heights: { floors: [3.6, 6.4, 9.4, 12.4, 15.8, 19.8, 23.6, 27.4], area: [[25, 2.8], [80, 6], [300, 9], [1200, 13]] } },
    { id: 'tokyo_west', label: 'Tokyo: Shinjuku, Yoyogi, Harajuku, Shibuya', box: [139.685, 35.653, 139.710, 35.699], heights: { floors: [3.6, 6.4, 9.4, 12.4, 15.8, 19.8, 23.6, 27.4], area: [[25, 2.8], [80, 6], [300, 9], [1200, 13]] } },   /* (2027-01-01) */
    { id: 'osaka_center', label: 'Osaka: Dotonbori, Shinsaibashi, Honmachi, the castle', box: [135.495, 34.663, 135.533, 34.693], heights: { floors: [3.6, 6.4, 9.4, 12.4, 15.8, 19.8, 23.6, 27.4], area: [[25, 2.8], [80, 6], [300, 9], [1200, 13]] } },
    { id: 'kyoto_higashiyama', label: 'Kyoto: Shijo, Gion, Higashiyama', box: [135.761, 34.991, 135.788, 35.009], heights: { floors: [3.6, 6.4, 9.4, 12.4, 15.8, 19.8, 23.6, 27.4], area: [[25, 2.8], [80, 5.6], [300, 6.4], [1200, 9]] } },
    { id: 'kyoto_west', label: 'Kyoto: Nijo castle, Omiya, To-ji', box: [135.737, 34.975, 135.758, 35.021], heights: { floors: [3.6, 6.4, 9.4, 12.4, 15.8, 19.8, 23.6, 27.4], area: [[25, 2.8], [80, 5.6], [300, 6.4], [1200, 9]] } },
    { id: 'osaka_south', label: 'Osaka: Shinsekai, Tennoji and Shitenno-ji', box: [135.4995, 34.6415, 135.5215, 34.6645], heights: { floors: [3.6, 6.4, 9.4, 12.4, 15.8, 19.8, 23.6, 27.4], area: [[25, 2.8], [80, 6], [300, 9], [1200, 13]] } },
    { id: 'kyoto_station', label: 'Kyoto: Kyoto Station, Higashi Hongan-ji and Karasuma', box: [135.7565, 34.9815, 135.7625, 35.0085], heights: { floors: [3.6, 6.4, 9.4, 12.4, 15.8, 19.8, 23.6, 27.4], area: [[25, 2.8], [80, 5.6], [300, 6.4], [1200, 9]] } },
    { id: 'kyoto_kinkaku', label: 'Kyoto: Kinkaku-ji and Kinugasa', box: [135.7220, 35.0295, 135.7355, 35.0445], heights: { floors: [3.6, 6.4, 9.4, 12.4, 15.8, 19.8, 23.6, 27.4], area: [[25, 2.8], [80, 5.6], [300, 6.4], [1200, 9]] } },
    { id: 'kyoto_ginkaku', label: 'Kyoto: Ginkaku-ji and the Philosopher\'s Path', box: [135.7865, 35.0175, 135.8015, 35.0325], heights: { floors: [3.6, 6.4, 9.4, 12.4, 15.8, 19.8, 23.6, 27.4], area: [[25, 2.8], [80, 5.6], [300, 6.4], [1200, 9]] } },
    { id: 'istanbul_old', label: 'Istanbul: Sultanahmet and the Grand Bazaar', box: [28.962, 41.000, 28.986, 41.016] },
    { id: 'istanbul_west', label: 'Istanbul: the old city to the land walls', box: [28.911, 40.987, 28.962, 41.0425] },   /* (2026-12-30) */
    { id: 'istanbul_shore', label: 'Istanbul: Kadirga and the bazaars down to the Golden Horn', box: [28.962, 41.016, 28.9775, 41.0195] },
    /* (2026-12-31, notes/A_ist_galata.md) Galata and Pera to Taksim. Of 9,130 buildings the map gives 266 a count of floors and 44 a height; heights: the middle counts of those 266 by their outline's area, 3.3 m a floor and a tall
       ground floor (ESTIMATES); the iron dealers' lanes of Persembe Pazari by the water low */
    { id: 'istanbul_persembe', label: 'Istanbul: Persembe Pazari', box: [28.9688, 41.0205, 28.9750, 41.02285], heights: { floors: [4.4, 7.7, 11, 14.3, 17.6, 20.9, 24.2, 27.5], area: [[25, 4.5], [60, 7.5], [120, 9], [250, 10.5], [600, 12]] } },
    { id: 'istanbul_galata', label: 'Istanbul: Galata, Karakoy, Pera and the Golden Horn\'s north shore', box: [28.966, 41.0195, 28.990, 41.0385], heights: { floors: [4.4, 7.7, 11, 14.3, 17.6, 20.9, 24.2, 27.5], area: [[15, 4], [35, 10.5], [60, 13.2], [100, 15.4], [170, 17.4], [300, 19.4], [700, 20.5], [2000, 14], [5000, 12]] } },
    { id: 'moscow_center', label: 'Moscow: the Kremlin, Kitay-gorod, the Arbat', box: [37.592, 55.744, 37.636, 55.762] },
    { id: 'moscow_university', label: 'Moscow: the university on the Lenin Hills', box: [37.520, 55.697, 37.540, 55.709] },   /* (2026-12-23) */
    { id: 'moscow_novodevichy', label: 'Moscow: the Novodevichy Convent', box: [37.5525, 55.7245, 37.5595, 55.7280] },
    { id: 'moscow_stations', label: 'Moscow: the three stations on Komsomolskaya Square', box: [37.6500, 55.7710, 37.6620, 55.7785] },
    /* (Australia, 2026-12-29, notes/A_sydney.md) */
    { id: 'melbourne_centre', label: 'Melbourne: the grid, Southbank, Docklands, Carlton, Fitzroy, East Melbourne', box: [144.940, -37.832, 144.990, -37.792], heights: { wall: [0.6, 3.5], area: [[30, 3.2], [60, 6], [120, 6.9], [250, 6.9], [500, 8], [1000, 10], [2000, 12], [4000, 12]] } },   /* (from the council's measured roofs, for the outlines it leaves out, mostly the lower quarters outside its bounds, the big ones held under the medians: tools/melbourne_footprints.py) */
    { id: 'sydney_centre', label: 'Sydney: the harbor, the Rocks, the center, Darling Harbour, Kings Cross, Surry Hills, Paddington, Kirribilli', box: [151.182, -33.893, 151.244, -33.836], heights: { wall: [0.2, 3.4], area: [[30, 3.4], [60, 5.6], [120, 6.6], [250, 7.4], [500, 9.6], [1000, 13], [2000, 16], [4000, 13]] } },   /* (3.4 m a floor: the median of the map's sound heights; with no floors: the median count of the counted buildings of that size) */
    /* South Korea (2026-12-29; notes/A_seoul.md) */
    { id: 'seoul_core', label: 'Seoul: inside the old walls, the palaces, Bukchon, City Hall, Myeong-dong, Namsan, Seoul Station', box: [126.955, 37.545, 127.015, 37.592], heights: { floors: [4.2, 7.5, 9.8, 12.4, 15, 18.6, 22.5, 27.2], area: [[20, 3.2], [60, 4.4], [120, 8.5], [400, 13], [1500, 18]] } /* (floors: the city's building register, the median of its heights; area: ESTIMATE) */ },
    { id: 'manhattan_core', label: 'New York: Lower and Midtown Manhattan', box: [-74.020, 40.700, -73.965, 40.770] },
    { id: 'washington_mall', label: 'Washington: the White House, the Mall, the Capitol', box: [-77.054, 38.885, -77.000, 38.905] },
    { id: 'washington_tidal', label: 'Washington: the Tidal Basin, the Southwest', box: [-77.054, 38.876, -77.000, 38.885] },
    { id: 'washington_dupont', label: 'Washington: Dupont Circle, Logan Circle, Embassy Row', box: [-77.054, 38.905, -77.020, 38.920], heights: { area: [[35, 7.8], [60, 9.4], [100, 11.4], [150, 12.8], [300, 14.3]] } },
    { id: 'washington_georgetown', label: 'Washington: Georgetown', box: [-77.075, 38.900, -77.054, 38.916] },
    { id: 'washington_hill', label: 'Washington: Capitol Hill, Eastern Market', box: [-77.000, 38.878, -76.980, 38.900] },
    /* CANADA (2026-12-29, notes/A_canada.md): walls and roofs measured (tools/ca_heights.py) */
    { id: 'ottawa_center', label: 'Ottawa: Parliament Hill, the canal and the ByWard Market', box: [-75.708, 45.416, -75.685, 45.432] },
    { id: 'toronto_center', label: 'Toronto: the harbor front to the Annex and Casa Loma, Trinity Bellwoods to the Don', box: [-79.420, 43.632, -79.350, 43.682] },
    { id: 'montreal_center', label: 'Montreal: the old town, downtown, the Plateau', box: [-73.600, 45.490, -73.545, 45.532] },
    { id: 'budapest_core', label: 'Budapest: the Castle Hill, the Parliament, the Inner City', box: [19.030, 47.490, 19.062, 47.512] },
    { id: 'st_petersburg_core', label: 'Leningrad: the Winter Palace, the Spit, the fortress, Nevsky Prospekt to Vosstaniya Square', box: [30.270, 59.922, 30.368, 59.955] },   /* (2026-12-23; before: 30.300-30.345, 59.930-59.945) */
    /* (2026-12-13, with the countries' packs: the centers of the cities in them) */
    { id: 'vatican', label: 'The Vatican: Saint Peter\'s and its square', box: [12.445, 41.899, 12.462, 41.909] },
    { id: 'florence_centro', label: 'Florence: the Duomo, the Uffizi, the Ponte Vecchio, the Pitti', box: [11.244, 43.762, 11.266, 43.778] },
    { id: 'venice', label: 'Venice: San Marco, the Rialto, the Grand Canal', box: [12.310, 45.425, 12.367, 45.448] },
    { id: 'milan_centro', label: 'Milan: the Duomo, Brera, the Castello', box: [9.175, 45.458, 9.200, 45.475] },
    { id: 'siena_centro', label: 'Siena: the Campo and the Duomo', box: [11.325, 43.314, 11.338, 43.323] },
    { id: 'prague_core', label: 'Prague: the Old Town, the Lesser Town, the Castle', box: [14.388, 50.080, 14.430, 50.094] },
    { id: 'salzburg_altstadt', label: 'Salzburg: the Altstadt and the fortress', box: [13.038, 47.794, 13.052, 47.803] },
    { id: 'bern_altstadt', label: 'Bern: the Altstadt and the Federal Palace', box: [7.438, 46.945, 7.460, 46.952] },
    { id: 'zurich_altstadt', label: 'Zurich: the Altstadt on both banks', box: [8.536, 47.366, 8.548, 47.378] },
    { id: 'krakow_old', label: 'Krakow: the Old Town and the Wawel', box: [19.928, 50.050, 19.948, 50.067] },
    { id: 'ljubljana_old', label: 'Ljubljana: the old town and the castle', box: [14.500, 46.045, 14.512, 46.054] },
    { id: 'bratislava_old', label: 'Bratislava: the old town and the castle', box: [17.098, 48.139, 17.112, 48.147] },
    { id: 'zagreb_core', label: 'Zagreb: the Upper Town and the Lower Town', box: [15.968, 45.808, 15.982, 45.818] },
    { id: 'copenhagen_indre', label: 'Copenhagen: the Indre By, Christiansborg, Nyhavn', box: [12.565, 55.672, 12.595, 55.688] },
    { id: 'warsaw_old', label: 'Warsaw: the Old Town, the Royal Castle, the Royal Route', box: [21.005, 52.236, 21.020, 52.253] },
    { id: 'lisbon_baixa', label: 'Lisbon: the Baixa, the Chiado, the Alfama', box: [-9.145, 38.706, -9.125, 38.716] },
    { id: 'porto_ribeira', label: 'Porto: the Ribeira and the cathedral', box: [-8.618, 41.138, -8.605, 41.146] },
    { id: 'athens_center', label: 'Athens: the Acropolis, the Plaka, Syntagma, Kolonaki, Exarchia, the stadium', box: [23.7119, 37.9624, 23.7521, 37.9921] },   /* (wider 2027-01-01, notes/A_athens.md) */
    /* (2027-01-01, notes/A_cairo.md) heights: whole floors of 3.1 m, downtown's old blocks higher, ESTIMATES */
    { id: 'cairo_center', label: 'Cairo: Tahrir, downtown, Gezira, Islamic and Old Cairo', box: [31.212, 30.000, 31.272, 30.064], heights: { floors: [3.6, 6.7, 9.8, 16, 27, 46, 70, 110] } },
    { id: 'giza_plateau', label: 'Giza: the pyramids, the Sphinx, Nazlat al-Samman', box: [31.116, 29.964, 31.148, 29.988], heights: { floors: [3.6, 6.7, 9.8, 16, 24, 40, 60, 90] } },
    { id: 'dublin_core', label: 'Dublin: Trinity, Temple Bar, the Castle, O\'Connell Street', box: [-6.272, 53.338, -6.250, 53.352] },
    /* (New Zealand, 2026-12-29, notes/A_newzealand.md) */
    { id: 'auckland_center', label: 'Auckland: the waterfront, Queen Street, Ponsonby, the Domain, Parnell', box: [174.738, -36.868, 174.790, -36.832] },
    { id: 'christchurch_center', label: 'Christchurch: Cathedral Square, the Avon, Hagley Park, the Four Avenues', box: [172.616, -43.542, 172.655, -43.519] },
    { id: 'wellington_center', label: 'Wellington: Lambton Quay, Parliament, Thorndon, Te Aro, Mount Victoria', box: [174.764, -41.302, 174.796, -41.270] },
    { id: 'madrid_centro', label: 'Madrid: the Royal Palace, the Puerta del Sol, the Plaza Mayor', box: [-3.718, 40.410, -3.695, 40.422] },
    { id: 'barcelona_ciutat', label: 'Barcelona: the Gothic Quarter, the Born, the Rambla', box: [2.168, 41.378, 2.185, 41.390] },
    { id: 'barcelona_sagrada', label: 'Barcelona: the Sagrada Familia', box: [2.172, 41.402, 2.177, 41.405] },
    { id: 'seville_centro', label: 'Seville: the cathedral, the Alcazar, Santa Cruz', box: [-6.000, 37.380, -5.985, 37.392] }
  ];
  F.zoneAt = function (lon, lat) {
    for (var i = 0; i < F.ZONES.length; i++) { var b = F.ZONES[i].box; if (lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3]) return F.ZONES[i]; }
    return null;
  };
  /* the walls (m) of a building with no height, by a zone's `heights`: its floors (0 or null: none known), its outline's area (m2), r 0-1 of its id's hash; null: the zone has no rule for it */
  F.wallOf = function (Z, floors, area, r) {
    if (floors > 0) {
      if (Z.floors) { var n = Z.floors.length, f = Math.max(1, Math.round(floors)); return f <= n ? Z.floors[f - 1] : Z.floors[n - 1] + 3 * (f - n); }
      return Z.wall ? Z.wall[0] + Z.wall[1] * floors : null;
    }
    if (Z.area) {
      var A = Z.area, i = 0; if (!(area > A[0][0])) return A[0][1];
      while (i < A.length - 1 && area > A[i + 1][0]) i++;
      return i === A.length - 1 ? A[i][1] : A[i][1] + (A[i + 1][1] - A[i][1]) * (area - A[i][0]) / (A[i + 1][0] - A[i][0]);
    }
    var R = area < 80 ? Z.small : Z.none; return R ? R[0] + (R[1] - R[0]) * r : null;
  };
  /* the walls (m) under a mapped height h that has the roof in it (heights.ridge): its outline's area (m2) and length (m), rh the map's roof height or 0;
     walls of at least 3 m (the page's least for a pitched roof), and at least six tenths of the height; h itself where the zone has no such rule or no roof is drawn */
  F.underRoof = function (Z, h, area, len, rh) {
    if (!Z || !Z.ridge || !(h > 3) || h > 45) return h;
    return Math.max(3, h * 0.6, h - (rh > 0 ? rh : Math.min(Z.ridge, len > 0 ? 1.3 * area / len : Z.ridge)));
  };
  /* (2026-12-23) CITIES WHOSE MAPPED PARTS HAVE THEIR ROOF IN THEIR HEIGHT, boxes: measured against the city's LOD2 model, part by part (notes/A_heroes.md).
     Vienna: 39 of 51 pitched parts end at the ridge, and every one still drawn from the map (no hero in its place); Berlin's 25 say neither, so it has no box */
  F.PART_TOPS = [{ id: 'vienna', box: [16.350, 48.194, 16.390, 48.220], ridge: 3.6 }];
  /* single parts mapped at a wrong height (m, their top), by the first 8 digits of their id: the Lower Belvedere's middle, 28 m on the map, 20.7 in the city's LOD2 */
  F.PART_KNOWN = { 'dd0abbdc': 20.7 };
  /* the walls (m) under a pitched part standing at lon, lat with its top at h, its foot at h0; h itself elsewhere; 2.2 m of wall at least (the page draws none under 2) */
  F.partWalls = function (lon, lat, h, h0, area, len, rh) {
    var Z = F.PART_TOPS.filter(function (z) { var b = z.box; return lon >= b[0] && lon <= b[2] && lat >= b[1] && lat <= b[3]; })[0], b0 = h0 > 0 ? h0 : 0;
    return Z && h - b0 > 2.2 ? Math.max(b0 + 2.2, b0 + F.underRoof({ ridge: Z.ridge }, h - b0, area, len, rh)) : h;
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
      var Z = z.heights, up = function (a) { return a.every(function (v, i) { return v > 0 && (!i || v >= a[i - 1]); }); };
      if (Z && ((Z.floors && !up(Z.floors)) || (Z.area && !up(Z.area.map(function (q) { return q[0]; }))) || (Z.none && !Z.small) || (Z.ridge != null && !(Z.ridge > 0 && Z.ridge < 8)))) bad.push(z.id + ': heights');
    });
    return bad;
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = F;
  if (root && root.CW) { root.CW.data = root.CW.data || {}; root.CW.fidelity = F; }
})(typeof window !== 'undefined' ? window : globalThis);
