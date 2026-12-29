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
             hero: 'id' the hero model (data/heroes.js) that draws it from zoom 15: this block stands for it from farther away;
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
    /* the Palast der Republik (Graffunder, 1976) for the Humboldt Forum: a hero model since 2026-12-22 (data/heroes.js
       ber_palast, tools/hero/ber_palast.py); no asbestos closure of 1990 in this world: it stands in use */
    { id: 'berlin_palast', label: 'The Palast der Republik, no Humboldt Forum', on: true, status: 'decided',
      why: 'The creator, 2026-12-13: Berlin is divided in 2035; the Palast stands, not the rebuilt palace.',
      hide: ['e4700c18-1e58-45dd-8aa6-a813dcc0832f'] },
    /* East Berlin's five wind turbines of 2014-2021 (West German makes, in the fields by Buch and Malchow): not in the GDR's capital */
    { id: 'berlin_turbines', label: 'East Berlin without the wind turbines of 2014-2021', on: true, status: 'provisional',
      why: 'The skill\'s section 0b: no rebuilding after 1991 in the Warsaw Pact\'s cities.',
      hide: ['21057601-3fc0-4b07-8152-8bd8ee4ac0d5', '67fc924a-656c-45e4-bd11-bf529dd93653', '38b20c1b-458d-4411-8cec-f074e287d25e', 'ab90a24c-c8f2-45e1-a60d-c3f9be6419b3', '3a899aa3-f236-4be1-9c34-74c6779b4916'] },
    /* (2026-12-24) round the Friedrichswerder Church: the GDR's Foreign Ministry of 1964-67 stands (a hero model, ber_aussenministerium); what our world built from
       1997 on its site and about it is gone. Every outline was laid on the city's aerial photographs of May 1, 1992 (frames 1992_03_16_563, 1992_03_17_466: DL-DE Zero 2.0):
       under it lay the ministry, its square, two lawns or a car park. The Bauakademie does not stand either (the map has none) */
    { id: 'berlin_aussenministerium', label: 'The GDR\'s Foreign Ministry, nothing of after 1989 round it', on: true, status: 'provisional',
      why: 'The skill\'s section 0b: East Berlin as the GDR left it.',
      hide: [   /* (the houses between Kurstrasse and Oberwallstrasse, the flats and offices west of the church, the blocks on Schinkelplatz with the Kommandantenhaus of 2003,
        the Foreign Office's new building d87a412c, the block west of it) */
        'b1a9db82-65c6-4757-b472-99d401c3bd96', '5384b7ee-5462-4373-ac4d-feb746e3fc7d', '6811318d-9554-4f48-b38a-8aa726e550ba', '0c24474e-ab21-4adb-8840-165e7a97e1c5',
        'abd0df00-2ef7-4ce1-8d87-33bf40294dc2', 'e3f3a763-9123-4efe-87cd-6af9a9abcb24', 'a4acbf53-4b60-4f1e-9f20-67243e1c2ff2', 'f0ada94e-ebc6-4058-b428-0e76e09202a5',
        'c9cc5ecb-5d93-4970-ae0d-3273fc6a65ee', '762ce4a7-096e-4ca9-9378-b1f575ec4f9c', '3eab880d-4135-4684-9151-3aa523d1c127', 'ae8e6db9-47b7-4b7b-8d78-902cda11f8c7',
        '85664d34-768b-40f6-8fa1-9c6dd9350c0e', '5e486064-d34e-477b-8b4a-944051989498', '8f931a48-636a-4867-9087-fe4b31d30bed', 'b9c75d21-c4d5-42ef-a827-9f487a30a3a4',
        'fb78c97c-0e84-459f-8efd-911e4cae0883', 'b3258dfd-63ca-4d6b-807f-90a01fe3dbc1', '3301989d-8151-4502-9bca-116567f24f88', '4c95bbe7-3dd3-4179-b6a9-5c5f168e03fc',
        'c0e76c1f-576b-4768-b281-2367e8c73be4', 'e2844cce-29aa-4644-a774-6e56252d75ac', '93d0c2b5-3c91-4552-9b7c-720cd7b44cfc', 'e762c845-9937-45c9-8082-5f8ade785a65',
        '6bb33bde-5d54-4512-8594-88b1095d44c3', '82688c8c-ad58-4ec4-97dd-21ebf4a8a41f', 'ef202417-259f-4735-8bea-e17386a0f57a', 'e6d77156-7158-41a6-9454-6634bf08b258',
        'd4063754-7081-4a05-b104-c68bf6cb4012', '11c8093a-19aa-4a0d-90ad-bed9d1887fc2', 'f1a3a60e-fa41-421b-bb68-98a643464fb1', '0c5a7925-851f-40de-9346-8e5fddebffb3',
        '780bbfc9-272e-41f0-b56a-2a3349b612a2', 'daaa24ff-1752-4451-b46e-caff7dcef574', 'db5609c0-1fce-4248-93b1-820574a0e88e', '11d40ccb-4337-4bad-9d1d-a84a487e5e6f',
        'ad135b7f-63e6-49f2-a255-c17eeeb1f20f', '967f5307-029d-40e3-aa5a-0f71498279b9', 'de7b508b-cd89-42a4-aa36-5ee48549e5b5', '5ac2e829-efcf-4615-91a5-0fe39a6e3a01',
        '92adbffb-f0b8-4122-8d34-1ad1bbb92e57', '28def186-bf62-4966-b057-af401b679371', '51fec80b-dbec-48e4-b5e8-1873c00cc2ef', 'd3cf0a6a-0f17-4733-bbdc-030510513baf',
        'dd9ee970-44ae-4558-be28-eca3d52d9912', '1835b022-8fcc-4acc-804f-e76d284260ed', '4e62afa7-42f1-4329-815f-35cbac74a49d', '0c192ffc-9671-4dac-9b56-7d0e62e56ea9',
        '37638637-62a1-4905-b351-2898a3bb2d99', 'fc7d5567-f32e-46d6-9203-4e58c501b66f', 'd87a412c-a83b-4953-9e4e-e9e3d790144b', '96cd5317-b606-4133-a98b-5fd14c0b2c6b',
        '0209866c-e808-45f8-b5de-84811ccd51eb', 'd5f4858a-4cde-4054-a4f8-85b729d48728', 'b3740b13-618e-4c10-8565-57b8c2734619', 'ca693579-b96e-47c1-91ef-f1b643c63e45',
        '759a619d-f02b-403c-8945-f1ac3661b269', '0f71ebd5-a6cd-4433-a783-b812261c8610',
        '4b42b3d4-2866-4cb2-b6f7-03c19771e26d', '1f7b2f8a-a3bf-4e7d-ae22-774bfe8676bb', '70669227-3e70-4b98-b56d-2c2f48841197'],   /* (the sample corner of the Bauakademie and the two halls beside it: under the ministry's slab) */
      clear: [[[13.39699, 52.514424], [13.397004, 52.514442], [13.39779, 52.514495], [13.398153, 52.514215], [13.398785, 52.513148], [13.398285, 52.512953], [13.398112, 52.513024], [13.397937, 52.513303], [13.397609, 52.513155], [13.397226, 52.513437]],
        [[13.396832, 52.515325], [13.396803, 52.515347], [13.396661, 52.516011], [13.397152, 52.516128], [13.397551, 52.515459], [13.397195, 52.515361]],
        [[13.397906, 52.515745], [13.397765, 52.51595], [13.397497, 52.517292], [13.398123, 52.517346], [13.398371, 52.515988], [13.398231, 52.51582]],
        [[13.398483, 52.51465], [13.398066, 52.515346], [13.398072, 52.515367], [13.399624, 52.5157], [13.400037, 52.515], [13.400025, 52.514982]],
        [[13.397021, 52.514445], [13.397002, 52.514456], [13.396855, 52.515145], [13.397837, 52.51531], [13.398137, 52.514788]],
        [[13.399327, 52.515906], [13.398139, 52.517219], [13.39766, 52.51717], [13.397668, 52.516769], [13.397564, 52.516362], [13.397922, 52.515966], [13.398116, 52.516032], [13.398527, 52.51582], [13.39903, 52.515805]]],   /* (the last: the ministry's own site) */
      lawn: [[[13.397216, 52.515192], [13.397895, 52.51531], [13.398148, 52.514804], [13.39754, 52.514617], [13.397362, 52.514705]], [[13.398247, 52.51535], [13.399493, 52.515613], [13.399916, 52.515025], [13.39852, 52.514765]]],   /* (the two lawns south of Werderstrasse) */
      build: [{ name: 'Ministry of Foreign Affairs', hero: 'ber_aussenministerium', parts: [
        { foot: [[13.399282, 52.515911], [13.398194, 52.517113], [13.397946, 52.517029], [13.399034, 52.515827]], h: 43, h0: 0, colour: '#dcdedb' },
        { foot: [[13.398516, 52.516287], [13.398324, 52.5165], [13.397964, 52.516377], [13.398156, 52.516165]], h: 8.5, h0: 0, colour: '#bdb9ae' }] }] },
    { id: 'wtc_twin_towers', label: 'The World Trade Center\'s Twin Towers', on: true, status: 'provisional',
      why: 'The creator, 2026-12-12 (provisional): the towers stand in 2035. Switch off to restore today\'s site.',
      hide: ['619188bb-d1a3-4dae-9399-b971a791a5d4',   /* One World Trade Center */
        '6b866d52-0bec-433a-b189-aa300a8b8426',   /* 2 World Trade Center */
        '9c51ed5b-ee69-49f8-828e-2fc5613359a9',   /* 3 World Trade Center */
        'cdb1d399-4595-4ccd-987a-abc5bb29c5fa',   /* 4 World Trade Center */
        'b63251e6-3c2b-44cb-8fb9-dd5de3984930',   /* the Oculus */
        '386b00c7-e5cc-484d-bed3-ccbb159b5409',   /* the 9/11 Memorial & Museum */
        '38c79aee-f277-48e8-9d49-7efd5d33e5a5',   /* the Perelman Center */
        'eeac1e1b-df53-4bc0-ba76-c3975430b8e2',   /* 7 World Trade Center of 2006 (that of 1987 stands: data/heroes.js nyc_7wtc) */
        '2d66dee8-1f6d-4086-b3f4-52a87b730f32',   /* the memorial's vent building on West Street */
        'c950eaba-4252-4e6f-bcce-96dd51f2659c',   /* (2026-12-23) the memorial's other vent building beside it */
        '572a852c-898f-4d36-9364-6b13e86f3193',   /* the entry pavilion of 2013 before the Winter Garden: the head of the passage under West Street of the rebuilding (archpaper.com, pcparch.com) */
        /* (2026-12-23, provisional with the towers: notes/A_nyc.md has the sources) what stands round the site only because they fell */
        'bd059042-f9ae-4599-af9e-027d86fd27ee',   /* St. Nicholas Church on its new site (2022) */
        '9120de48-346a-45d1-98e1-c9478b0d7453',   /* two stair heads of Liberty Park (2016, on the vehicle security center) */
        '416d2cee-9797-4ae4-bea2-30f706fac45c',
        '91145093-86cb-4420-9e80-18727796c8be',   /* the stair house of the Liberty Street footbridge at the park's west end (cars parked there in 1996) */
        'e0740fb6-2dab-4459-bc73-afcd0aa01557'],  /* Fiterman Hall, rebuilt 2012 */
      /* (the whole block, 1973's, from West Street to Church Street, Liberty Street to Vesey Street) */
      clear: [[[-74.01365, 40.71339], [-74.01382, 40.71198], [-74.01404, 40.71112], [-74.01302, 40.7105], [-74.01181, 40.71011], [-74.01148, 40.71053], [-74.01053, 40.71198], [-74.01252, 40.71306]],
        [[-74.01436, 40.71049], [-74.01425, 40.71079], [-74.01281, 40.71012], [-74.01290, 40.70985], [-74.01310, 40.70934], [-74.01384, 40.70952], [-74.01364, 40.71003]],   /* (Liberty Park, 130 Liberty Street) */
        [[-74.01152, 40.71367], [-74.01136, 40.71402], [-74.01074, 40.71383], [-74.01104, 40.71343]]],   /* (Fiterman Hall) */
      build: [
        { name: '1 World Trade Center (North Tower)', hero: 'nyc_wtc', parts: [
          { foot: [[-74.0133213, 40.7125267], [-74.0136869, 40.7120291], [-74.0130299, 40.7117517], [-74.0126643, 40.7122493]], h: 417, h0: 0, colour: SKIN },
          { foot: [[-74.013185, 40.7121641], [-74.0132084, 40.7121321], [-74.0131662, 40.7121143], [-74.0131428, 40.7121463]], h: 526, h0: 417, colour: '#d0d0d0' }] },
        { name: '2 World Trade Center (South Tower)', hero: 'nyc_wtc', parts: [
          { foot: [[-74.0132262, 40.7114171], [-74.0135918, 40.7109195], [-74.0129348, 40.7106421], [-74.0125692, 40.7111397]], h: 415, h0: 0, colour: SKIN }] },
        /* (2026-12-23) their neighbors of 2001, plain blocks traced from the city's orthophoto of 1996: the Bankers Trust building of 1974 at 130 Liberty Street (39 floors,
           157.6 m: the Council on Tall Buildings' page), the old Fiterman Hall of 1959 at 30 West Broadway (15 floors) and the old St. Nicholas Church at 155 Cedar Street.
           Estimates: the last two's heights, all three's colors and windows */
        { name: '130 Liberty Street', mesh: true, lm: { cls: 'office', wall: { col: '#4e5254', mat: 'glass', win: 'curtain', bay: 1.6, floor: 4 }, roof: { shape: 'flat', col: '#a9a59a', mat: 'membrane' } }, parts: [
          { foot: [[-74.013627, 40.710039], [-74.013815, 40.70953], [-74.013108, 40.709361], [-74.01292, 40.709879]], h: 157.6, h0: 0, colour: '#4e5254' }] },
        { name: 'Fiterman Hall', mesh: true, lm: { cls: 'office', wall: { col: '#a3978a', mat: 'brick_brown', win: 'ribbon', bay: 3, floor: 3.7 }, roof: { shape: 'flat', col: '#7a5f52', mat: 'membrane' } }, parts: [
          { foot: [[-74.011447, 40.713862], [-74.011502, 40.713669], [-74.011039, 40.713455], [-74.010762, 40.713829], [-74.011039, 40.71395], [-74.011089, 40.713886], [-74.011354, 40.714001]], h: 56, h0: 0, colour: '#a3978a' }] },
        { name: 'St. Nicholas Greek Orthodox Church', mesh: true, lm: { cls: 'church', wall: { col: '#dcd8cd', mat: 'plaster', win: 'small', bay: 2.6, floor: 3.4 }, roof: { shape: 'flat', col: '#b9b2a4', mat: 'membrane' } }, parts: [
          { foot: [[-74.014029, 40.710478], [-74.014123, 40.710342], [-74.01405, 40.710328], [-74.013956, 40.710464]], h: 10.7, h0: 0, colour: '#dcd8cd' }] },
        /* (2026-12-23) the paved ground about them, over the plazas and planting beds of Liberty Park (its edges off the map's own Liberty and Cedar Streets) */
        { name: '130 Liberty Street', mesh: true, lm: { cls: 'office', wall: { col: '#a8a49b', mat: 'plaster', win: 'none', bay: 4, floor: 4 }, roof: { shape: 'flat', col: '#a8a49b', mat: 'membrane' } }, parts: [
          { foot: [[-74.014555, 40.711109], [-74.013859, 40.710719], [-74.013206, 40.710438], [-74.012312, 40.710035], [-74.012372, 40.709605], [-74.012542, 40.709643], [-74.013594, 40.709871], [-74.013894, 40.710153], [-74.014300, 40.710330], [-74.014710, 40.710462]], h: 0.15, h0: 0, colour: '#a8a49b' }] }
      ] },
    /* the White House's East Wing: the 2025 ballroom (OpenStreetMap's "State Ballroom", its site from the East Wing to
       the south lawn's drive) never built in this world; the East Wing of 1942 (two storeys and its balustrade, the
       lower entrance hall on the east) stands as it did: a hero model, was_eastwing (data/heroes.js, 2026-12-23), as the East Colonnade is the White House's. Traced from the
       District of Columbia's 2023 orthophoto (8 cm, OCTO); heights from photos (the residence's 18 m, the West Wing's) */
    { id: 'wh_east_wing', label: 'The White House\'s East Wing of 1942 and its Rose Garden lawn, no ballroom', on: true, status: 'decided',
      why: 'The creator, 2026-12-13 (decided): no ballroom; the East Wing of 1942 stands in 2035.',
      hide: ['84101627-a8b4-4d6b-b506-be9a79a1b8d7'],   /* (the State Ballroom) */
      lawn: [[[-77.0372768, 38.8973484], [-77.0368847, 38.8973484], [-77.0368847, 38.8975967], [-77.0372768, 38.8975967]],   /* (the Rose Garden's lawn, paved in 2025) */
        [[-77.03607, 38.896937], [-77.035146, 38.896937], [-77.035146, 38.897655], [-77.03607, 38.897655]]]   /* (the East Garden and the lawn south of the East Wing: the archive paves the ballroom's crowd) */ },
    /* the skyline: the 2035 of this world built higher than ours (the creator, 2026-12-12: "even more impressive than it
       is today"); the areas follow today's tall districts and the lots likely to have gone up first */
    { id: 'nyc_skyline_2035', label: 'New York\'s 2035 skyline', on: true, status: 'provisional',
      why: 'The creator, 2026-12-12 (provisional): the skyline more impressive than today\'s. Switch off for today\'s heights.',
      skyline: [
        { name: 'Midtown', keep: [[-73.9867, 40.7572, 50, 'the Paramount Building'], [-73.9891, 40.7508, 115, 'Macy\'s'], [-73.9731, 40.7572, 50, 'St. Bartholomew\'s'], [-73.9874, 40.7413, 60, 'the Metropolitan Life Tower'], [-73.9838, 40.7528, 35, 'the American Radiator Building'], [-73.9959, 40.7515, 140, 'the General Post Office'], [-73.9897, 40.7411, 60, 'the Flatiron'], [-73.9727, 40.7594, 50, 'Lever House'], [-73.9722, 40.7583, 60, 'the Seagram'],
            [-73.9735, 40.7614, 50, '550 Madison'], [-73.9788, 40.7590, 230, 'Rockefeller Center'], [-73.9680, 40.7489, 120, 'the United Nations'],
            [-73.9772, 40.7527, 120, 'Grand Central and the Chrysler'], [-73.9857, 40.7484, 60, 'the Empire State'],
            [-73.9702, 40.7585, 75, 'the Citicorp Center'], [-73.9734, 40.7565, 75, 'the Waldorf-Astoria'], [-73.9745, 40.7645, 60, 'the Plaza'], [-73.9935, 40.7505, 100, 'Madison Square Garden']], area: [[-73.9990, 40.7530], [-73.9745, 40.7428], [-73.9605, 40.7610], [-73.9850, 40.7712]], core: [-73.9805, 40.7560], r: 1500, share: 0.30, minA: 250, floors: [40, 115], towers: 0.5 },
        { name: 'Financial District', keep: [[-74.0108, 40.7075, 45, '14 Wall Street'], [-74.0024, 40.7136, 60, 'the United States Courthouse'], [-74.0097, 40.7070, 45, '40 Wall Street'], [-74.0113, 40.7069, 60, 'the Stock Exchange'], [-74.0103, 40.7073, 40, 'Federal Hall'], [-74.0122, 40.7080, 60, 'Trinity Church'], [-74.0037, 40.7130, 65, 'the Municipal Building'],
            [-74.0060, 40.7127, 90, 'City Hall and its park'], [-74.0137, 40.7041, 60, 'the Custom House'], [-74.0042, 40.7136, 50, 'the Surrogate\'s Courthouse'], [-74.0092, 40.7113, 45, 'Saint Paul\'s Chapel']], area: [[-74.0170, 40.7030], [-74.0110, 40.7005], [-74.0040, 40.7040], [-73.9990, 40.7085], [-74.0050, 40.7150], [-74.0105, 40.7170], [-74.0160, 40.7140]], core: [-74.0090, 40.7075], r: 900, share: 0.30, minA: 250, floors: [40, 105], towers: 0.45 },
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
  /* THE NAMES OF THIS WORLD (2026-12-23; notes/A_names.md has each row's source): streets, squares and towns renamed after the divergence
     of 1989 for what did not happen here keep the name of that autumn; '' = a name first given since: no label, no search row. Each city's
     within its box [west, south, east, north] (divided Berlin's streets: data/berlin_wall.js). The labels (.nameExpr), an address (.nameAt), the search */
  L.NAMES = [
    { id: 'leningrad', box: [30.05, 59.80, 30.60, 60.10], names: {
      'Санкт-Петербург': 'Ленинград', 'Большая Морская улица': 'улица Герцена', 'Малая Морская улица': 'улица Гоголя', 'Гороховая улица': 'улица Дзержинского', 'Миллионная улица': 'улица Халтурина',
      'Большая Конюшенная улица': 'улица Желябова', 'Малая Конюшенная улица': 'улица Софьи Перовской', 'Итальянская улица': 'улица Ракова', 'Михайловская улица': 'улица Бродского', 'Казанская улица': 'улица Плеханова',
      'Галерная улица': 'Красная улица', 'Вознесенский проспект': 'проспект Майорова', 'Конногвардейский бульвар': 'бульвар Профсоюзов', 'Английская набережная': 'набережная Красного Флота',
      'Сенатская площадь': 'площадь Декабристов', 'Троицкий мост': 'Кировский мост', 'площадь Академика Сахарова': '',
      'Шпалерная улица': 'улица Воинова', 'Витебская улица': 'улица Войтика', 'Старо-Петергофский проспект': 'проспект Газа', 'Захарьевская улица': 'улица Каляева', 'Большой Сампсониевский проспект': 'проспект Карла Маркса',
      'Каменноостровский проспект': 'Кировский проспект', 'Никольская площадь': 'площадь Коммунаров', 'Кавалергардская улица': 'улица Красной Конницы', 'Кронверкский проспект': 'проспект Максима Горького', 'Графский переулок': 'улица Марии Ульяновой',
      'Сенная площадь': 'площадь Мира', 'Рижский проспект': 'проспект Огородникова', 'Введенская улица': 'улица Олега Кошевого', 'Фурштатская улица': 'улица Петра Лаврова', 'Почтамтский переулок': 'переулок Подбельского',
      'Троицкая площадь П.С.': 'площадь Революции', 'Большая Монетная улица': 'улица Скороходова', 'Караванная улица': 'улица Толмачёва', 'Малый проспект П.С.': 'проспект Щорса', 'Большой Казачий переулок': 'переулок Ильича',
      'Малый Казачий переулок': 'переулок Ильича', 'Атаманская улица': 'улица Красного Электрика', 'Английский проспект': 'проспект Маклина', 'Виленский переулок': 'улица Красной Связи', 'Замятин переулок': 'переулок Леонова',
      'Троицкий проспект': 'проспект Москвиной', 'Никольский переулок': 'улица Мясникова', 'Спасский переулок': 'улица Петра Алексеева', 'Столярный переулок': 'улица Пржевальского', 'Кирочная улица': 'улица Салтыкова-Щедрина',
      'Гагаринская улица': 'улица Фурманова', 'Кадетский переулок': 'Съездовский переулок', 'Румянцевская площадь': 'площадь Шевченко', 'Воскресенская набережная': 'набережная Робеспьера', 'Лафонская улица': 'улица Пролетарской Диктатуры',
      'Харламов мост': 'Комсомольский мост', 'Пантелеймоновский мост': 'мост Пестеля', 'Сампсониевский мост': 'мост Свободы', 'Зелёный мост': 'Народный мост', 'Благовещенский мост': 'мост Лейтенанта Шмидта',
      'Александровский парк': 'парк Ленина', 'Австрийская площадь': '',
      /* (2026-12-23) the municipal districts of the 1990s; and in Moscow the brands of housing built since */
      'Адмиралтейский округ': '', 'Введенский округ': '', 'Владимирский округ': '', 'Дворцовый округ': '', 'Литейный округ': '', 'Посадский округ': '', 'Сенной округ': '', 'округ Коломна': '', 'округ Кронверкское': '', 'округ Лиговка-Ямская': '', 'округ Семёновский': '', 'округ Смольнинское': '', 'округ № 7': '', 'округ № 78': '' } },
    { id: 'moscow', box: [37.30, 55.55, 37.90, 55.95], names: { 'площадь Свободной России': '', 'Площадь Свободной России': '',
      'Тверская улица': 'улица Горького', 'Моховая улица': 'проспект Маркса', 'улица Охотный Ряд': 'проспект Маркса', 'Театральный проезд': 'проспект Маркса', 'Лубянская площадь': 'площадь Дзержинского',
      'Манежная площадь': 'площадь 50-летия Октября', 'Никитский переулок': 'улица Белинского', 'Газетный переулок': 'улица Огарёва', 'Большой Кисловский переулок': 'улица Семашко', 'Романов переулок': 'улица Грановского',
      'Большая Никитская улица': 'улица Герцена', 'улица Большая Дмитровка': 'Пушкинская улица', 'улица Воздвиженка': 'проспект Калинина', 'улица Знаменка': 'улица Фрунзе', 'Никольская улица': 'улица 25 Октября',
      'улица Варварка': 'улица Разина', 'улица Ильинка': 'улица Куйбышева', 'Софийская набережная': 'набережная Мориса Тореза', 'Садовническая улица': 'улица Осипенко', 'площадь Васильевский Спуск': '', 'Кудринская площадь': 'площадь Восстания', 'площадь Галины Улановой': '',
      'Многофункциональный жилой комплекс "Золотой"': '' ,
      'Апарт-комплекс «Caméo Moscow Villas»': '', 'Жилой комплекс Lion Gate': '', 'Жилой комплекс «Cloud Nine»': '', 'Жилой комплекс «Dialog»': '', 'Жилой комплекс «I\'M на Садовом»': '', 'Жилой комплекс «Lake House»': '', 'Жилой комплекс «NV/9 Artkvartal»': '', 'Жилой комплекс «The Residences at Mandarin Oriental»': '', 'Жилой комплекс «Titul на Серебрянической»': '', 'Жилой комплекс «Вишневый сад»': '', 'Жилой комплекс «Волга»': '', 'Жилой комплекс «Клубный дом Долгоруковская 25»': '', 'Жилой комплекс «Меценат»': '', 'Жилой комплекс «Полянка/44»': '', 'Жилой комплекс «Пресня Сити»': '', 'Клубный дом «Depre»': '', 'Клубный дом «Ordynka»': '',
      'площадь Донецкой Народной Республики': '', 'площадь Луганской Народной Республики': '', 'улица Александра Солженицына': 'Большая Коммунистическая улица', 'проспект Академика Сахарова': 'Новокировский проспект',
      'Театральная площадь': 'площадь Свердлова', 'Триумфальная площадь': 'площадь Маяковского', 'улица Маросейка': 'улица Богдана Хмельницкого', 'улица Большая Якиманка': 'улица Димитрова', 'Большая Сухаревская площадь': 'Большая Колхозная площадь',
      'Малая Сухаревская площадь': 'Малая Колхозная площадь', 'улица Пречистенка': 'Кропоткинская улица', 'Малая Никитская улица': 'улица Качалова', 'Камергерский переулок': 'проезд Художественного Театра', 'площадь Мясницкие Ворота': 'площадь Кировские Ворота',
      'улица Станиславского': 'Малая Коммунистическая улица', 'Мясницкая улица': 'улица Кирова', 'улица Покровка': 'улица Чернышевского', 'Поварская улица': 'улица Воровского', 'Новинский бульвар': 'улица Чайковского',
      'улица Земляной Вал': 'улица Чкалова', 'улица Малая Дмитровка': 'улица Чехова', 'Долгоруковская улица': 'Каляевская улица', 'улица Спиридоновка': 'улица Алексея Толстого', 'Николоямская улица': 'Ульяновская улица',
      'Калужская площадь': 'Октябрьская площадь', 'Серпуховская площадь': 'Добрынинская площадь', 'Славянская площадь': 'площадь Ногина', 'Суворовская площадь': 'площадь Коммуны', 'Тверская площадь': 'Советская площадь',
      'площадь Тверская Застава': 'площадь Белорусского Вокзала', 'улица Большая Лубянка': 'улица Дзержинского', 'площадь Красные Ворота': 'Лермонтовская площадь', 'Никитский бульвар': 'Суворовский бульвар', 'улица Новый Арбат': 'проспект Калинина',
      'Денежный переулок': 'улица Веснина', 'Гранатный переулок': 'улица Щусева', 'Глинищевский переулок': 'улица Немировича-Данченко', 'Брюсов переулок': 'улица Неждановой', 'Вознесенский переулок': 'улица Станкевича',
      'площадь Евразии': '', 'площадь Европы': '' } },
    { id: 'berlin', box: [13.08, 52.33, 13.77, 52.69], names: { 'Platz des 9. November 1989': '' } },
    { id: 'seoul', box: [126.76, 37.43, 127.19, 37.70], names: { 'Berlin Square': '', '베를린광장': '', '베를린 광장': '' } },   /* (2026-12-29: the square round a piece of the Berlin Wall, given after its fall: here the Wall stands) */
    { id: 'prague', box: [14.22, 49.94, 14.71, 50.18], names: { 'náměstí Václava Havla': '', 'Náměstí Václava Havla': '' } },
    { id: 'london', box: [-0.52, 51.28, 0.34, 51.70], names: { 'Kyiv Road': 'Bayswater Road' } },
    { id: 'new_york', box: [-74.05, 40.68, -73.90, 40.88], names: { 'Liberty Park': '', 'Silverstein Family Park': '', '9/11 Memorial & Museum': '', 'The Queen Elizabeth II September 11th Garden': '' } },   /* (2026-12-23: provisional with the Twin Towers) */
    { id: 'washington', box: [-77.60, 38.55, -76.70, 39.20], names: { 'Boris Nemtsov Plaza': '', '9/11 National Memorial Trail': '' } }];
  var KNOWN = {}; L.NAMES.forEach(function (c) { Object.keys(c.names).forEach(function (n) { (KNOWN[n] = KNOWN[n] || []).push(c); }); });
  L.nameAt = function (name, lon, lat) {
    var c = Object.prototype.hasOwnProperty.call(KNOWN, name) ? KNOWN[name] : null;
    for (var i = 0; c && i < c.length; i++) { var b = c[i].box; if (lon > b[0] && lon < b[2] && lat > b[1] && lat < b[3]) return c[i].names[name]; }
    return name;
  };
  /* the name at a place as this world has it, divided Berlin's streets too */
  L.nameHere = function (name, lon, lat) {
    var n = L.nameAt(name, lon, lat), B = root && root.CW && root.CW.berlinWall;
    return n && B ? B.street(n, lon, lat) : n;
  };
  /* the same as a map style's expression for an archive within bounds (null: nothing to change); base: what the name is otherwise */
  L.nameExpr = function (b, base) {
    var e = ['case'];
    L.NAMES.forEach(function (c) {
      var x = c.box; if (!b || b[0] >= x[2] || b[2] <= x[0] || b[1] >= x[3] || b[3] <= x[1]) return;
      var m = ['match', ['get', 'name']]; Object.keys(c.names).forEach(function (n) { m.push(n, c.names[n]); }); m.push(base || ['get', 'name']);
      e.push(['within', { type: 'Polygon', coordinates: [[[x[0], x[1]], [x[2], x[1]], [x[2], x[3]], [x[0], x[3]], [x[0], x[1]]]] }], m);
    });
    if (e.length < 2) return base || null;
    e.push(base || ['get', 'name']); return e;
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
  /* (2026-12-23) the cleared sites' ground: no walk, lawn or tree of today's park there (ui/ui_map_slice.js noParks) */
  L.clearAreas = function () { var o = []; L.entries().forEach(function (e) { (e.clear || []).forEach(function (pl) { o.push(pl.map(world)); }); }); return o; };   /* (world units, as data/ruins.js gives them) */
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
          if (b.lm && b.lm.roof && b.lm.roof.col) pp.rc = b.lm.roof.col;   /* (its roof's color: the top the map still draws over the mesh's walls) */
          if (b.hero) pp.hero = b.hero;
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
