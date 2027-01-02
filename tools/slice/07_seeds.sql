-- Stage 7 (local): the seeds classified (MASTER_SPEC 3.2.2) and written for the tiler (OUT/seeds.ndjson). This stage
-- names each seed's morphology and flags; the codes, the size classes, the story tiers and the packing into the
-- uint16 are src/data/seed_format.js's (the one layout the tool and the game both read), applied by the tiler.
-- Protected (not for sale): a school, a hospital, a house of worship, a government or civic building, a military
-- site, a monument (the footprint's own subtype or class, or a point of interest inside it); a historic site inside
-- a house does not protect the house. Pre-1976 core: Overture carries no construction dates, so only the historic and
-- heritage buildings have it here (the alternate history's layer decides the cores by zone: Part B).
-- A protected building is a landmark: its real footprint is kept (simplified to about 0.4 m) beside its seed.
-- B3 (0.8.4): r75, the share of the seed's GHSL cell (3 arc-seconds) built up by 1975: its built-up surface in 1975
-- over 2020's, at most 1 (0 where the cell had none in 2020); the tiler marks that share of a cell's seeds pre-1976.
-- Variables: OUT, GHSL (the area's cells, or an empty table), GX0, GY0, GRES (the cells' grid)
-- (2026-12-22) A PARK'S SMALL BUILDINGS: under 250 m2, no class (or a hut's), no address of its own (or a name, or low), its middle in a park,
-- a garden, a cemetery, a sports ground or a city's national park (under 6 km2: a big one holds real houses): a kiosk, a
-- pump room, a statue's base, not a house for sale (Washington's Mall was dotted with cottages)
CREATE OR REPLACE TEMP TABLE park_ground AS
SELECT geometry AS g FROM read_parquet('${DIR}/land_use.parquet')
WHERE (class IN ('park', 'garden', 'cemetery', 'grave_yard', 'recreation_ground', 'playground', 'pitch', 'dog_park', 'pedestrian', 'plaza')
    OR class = 'national_park' OR (subtype = 'managed' AND class = 'grass' AND ST_Area(geometry) * ${KX} * ${KY} > 2000))
  AND ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON') AND ST_Area(geometry) * ${KX} * ${KY} < 6e6;
CREATE OR REPLACE TEMP TABLE park_hut AS
WITH small AS (
  SELECT id, name, lon, lat, area, class, coalesce(height, 0) AS h, id IN (SELECT id FROM snum WHERE how = 'in') AS addressed FROM seeds0
  WHERE area < 250 AND NOT has_parts AND coalesce(floors, 1) <= 2 AND coalesce(height, 0) < 9
    -- (2026-12-29: a cafe, a shop, a stand too: the Tuileries' cafe, mapped with no height, stood as a house of five floors)
    AND (subtype IS NULL OR subtype IN ('service', 'outbuilding', 'commercial')) AND coalesce(class, '') IN ('', 'service', 'guardhouse', 'hut', 'shed', 'roof', 'toilets', 'transformer_tower', 'commercial', 'retail', 'kiosk'))
SELECT DISTINCT s.id FROM small s JOIN park_ground p ON ST_Contains(p.g, ST_Point(s.lon, s.lat))
WHERE NOT s.addressed OR s.name IS NOT NULL OR (s.h > 0 AND s.h < 5.5) OR s.area < 60          -- (a park's own kiosks have address points too)
UNION
SELECT id FROM small WHERE class = 'guardhouse'          -- (a guard's booth is one anywhere: the White House's gates)
UNION
-- (data/fidelity.js's kept grounds, where the map may have no park outline: the Mall's huts)
SELECT id FROM small WHERE area < 60 AND name IS NULL AND class IS NULL AND NOT addressed AND (${KEPT})
UNION
SELECT id FROM small WHERE regexp_matches(lower(coalesce(name, '')), '(gate ?house|guard ?house|comfort station|restroom|public toilet|refreshments|air vent|information|kiosk|ticket booth|pump house|monument$|memorial$|statue)');

-- (2026-12-23) THE MOORED BOATS: a houseboat, or a long slim shape (3 times its width) of no kind lying whole in a river,
-- a canal or a dock with no height of its own: class 'boat', its outline kept, drawn as a hull with its cabin (London's
-- Embankment and Chelsea Reach were rows of brick houses in the river). A pier's or a station's building stays one.
-- The river fire brigades and lifeboats lie on pontoons (2026-12-23: Paris's at the Monnaie was a house with a mansard).
CREATE OR REPLACE TEMP TABLE boat AS
SELECT s.id FROM seeds0 s WHERE s.id NOT IN (SELECT building_id FROM ${PARTS} WHERE building_id IS NOT NULL AND (height IS NOT NULL OR num_floors IS NOT NULL OR min_height IS NOT NULL)) AND (s.class = 'houseboat' OR (s.class IS NULL AND coalesce(s.subtype, 'commercial') IN ('commercial', 'entertainment', 'civic')
  AND s.height IS NULL AND s.area BETWEEN 60 AND 3000 AND s.len >= 3 * s.wid AND (NOT regexp_matches(lower(coalesce(s.name, '')), 'station|pier\b') OR regexp_matches(lower(s.name), 'river fire|fireboat|lifeboat'))
  AND EXISTS (SELECT 1 FROM wpoly WHERE ST_Contains(wpoly.w, s.g)))
  -- (2026-12-24) a ship by its name, whatever height, floors or use the map gives it (Berlin's hostel and concert ships, Vienna's Badeschiff, New York's lightship Frying Pan
  -- were houses in the river): twice its width at least, whole in the water, no parts of its own (Berlin's two hostel ships and Paris's floating gallery by their full names)
  OR (coalesce(s.class, 'retail') = 'retail' AND s.area BETWEEN 60 AND 3000 AND s.len >= 2 * s.wid
  AND regexp_matches(lower(coalesce(s.name, '')), '^(ms|mv|hms|lightship) |schiff\b|p[ée]niche|^bateau |hausboot|houseboat|\bbarge\b|^(eastern|western) comfort$|^fluctuart$')
  AND EXISTS (SELECT 1 FROM wpoly WHERE ST_Contains(wpoly.w, s.g)))
  -- (2027-01-01, notes/A_cairo.md) the Nile's moored restaurants at Cairo, broader or nearer the quay than the rules ask
  OR left(s.id, 8) IN ('32776590', '42808e26', 'db6ff26e', '5500bc9a', 'da9a5ae9', '4ce5dd56', '09d1da85', 'c14803fc'));

-- (2026-12-23) THE PONTOONS: another shape of no kind, no parts and no height lying whole in a river, a canal or a dock: class 'raft', a low deck
-- (Paris's five floating gardens on the Seine were apartment houses). A named station or pier stays a building.
CREATE OR REPLACE TEMP TABLE raft AS
SELECT s.id FROM seeds0 s WHERE s.class IS NULL AND s.subtype IS NULL AND NOT s.has_parts AND s.height IS NULL AND s.floors IS NULL AND s.area BETWEEN 60 AND 3000 AND s.id NOT IN (SELECT id FROM boat)
  AND NOT regexp_matches(lower(coalesce(s.name, '')), 'station|pier\b') AND EXISTS (SELECT 1 FROM wpoly WHERE ST_Contains(wpoly.w, s.g));

CREATE OR REPLACE TABLE seeds AS
WITH f AS (
  SELECT *,
    (role IN ('worship', 'school', 'hospital', 'civic', 'military', 'historic', 'culture')
      OR subtype IN ('civic', 'education', 'medical', 'military', 'religious')
      OR coalesce(class, '') IN ('church', 'cathedral', 'chapel', 'mosque', 'synagogue', 'temple', 'school', 'college', 'university',
                                 'kindergarten', 'hospital', 'government', 'fire_station', 'post_office', 'library', 'civic', 'public', 'castle',
                                 'monastery', 'shrine', 'religious', 'presbytery', 'bunker', 'museum', 'palace')
      -- (the landmarks: a named building its mappers modeled in 3D, its parts or its roof's shape, is a known one)
      OR (name IS NOT NULL AND area >= 250 AND (has_parts OR coalesce(rsh, 'flat') NOT IN ('flat')))
      OR (role = 'historic_site' AND coalesce(class, '') NOT IN ('house', 'detached', 'bungalow', 'residential', 'semidetached_house', 'terrace', 'apartments', 'garage'))
    ) AS prot
  FROM seeds0
)
SELECT *,
  CASE
    WHEN role IN ('historic', 'historic_site') AND prot OR coalesce(class, '') IN ('castle') THEN 'historic_heritage'
    WHEN prot THEN 'civic_institutional'
    WHEN id IN (SELECT id FROM park_hut) THEN 'commercial_retail'
    -- (2026-12-24) a moored boat or a pontoon is no house (London had some 90 for sale); a lived-in houseboat neither: the game has no home of that kind
    WHEN id IN (SELECT id FROM boat) OR id IN (SELECT id FROM raft) THEN 'heavy_industrial'
    -- (2026-12-23) what the map names as no house is none, however many floors it has: no home for sale in a parking garage, a station or a shed
    WHEN coalesce(class, '') IN ('train_station', 'transportation', 'stadium', 'grandstand', 'sports_hall', 'sports_centre', 'pavilion', 'toilets', 'dormitory') THEN 'civic_institutional'
    WHEN coalesce(class, '') IN ('parking', 'garage', 'garages', 'carport', 'roof', 'service', 'shed', 'shelter', 'outbuilding', 'boathouse', 'bridge_structure', 'transformer_tower') THEN 'heavy_industrial'
    -- (2026-12-23) an office block or a hotel is no housing either, tall or in a row; nor is a tall works, silo or shop
    WHEN coalesce(class, '') IN ('office', 'hotel') THEN 'commercial_retail'
    WHEN (coalesce(height, 0) >= 50 OR coalesce(floors, 0) >= 16) AND (subtype = 'commercial' OR coalesce(class, '') IN ('commercial', 'retail', 'supermarket')) THEN 'commercial_retail'
    WHEN (coalesce(height, 0) >= 50 OR coalesce(floors, 0) >= 16) AND coalesce(subtype, '') NOT IN ('industrial', 'agricultural') AND coalesce(class, '') NOT IN ('industrial', 'warehouse', 'storage_tank', 'hangar', 'silo') THEN 'tower'
    WHEN subtype = 'industrial' OR coalesce(class, '') IN ('industrial', 'warehouse', 'storage_tank', 'hangar') THEN 'heavy_industrial'
    WHEN subtype = 'agricultural' OR coalesce(class, '') IN ('barn', 'farm_auxiliary', 'greenhouse', 'stable', 'cowshed', 'silo') THEN 'agricultural'
    WHEN subtype = 'commercial' OR coalesce(class, '') IN ('commercial', 'retail', 'office', 'supermarket', 'hotel', 'kiosk') THEN
      CASE WHEN coalesce(floors, 1) >= 2 AND touch > 0 THEN 'main_street' ELSE 'commercial_retail' END
    WHEN coalesce(class, '') = 'apartments' OR coalesce(floors, 0) >= 5 THEN
      CASE WHEN touch > 0 AND coalesce(floors, 0) < 9 THEN 'perimeter_block' ELSE 'modernist_slab' END
    WHEN holes > 0 AND area >= 300 THEN 'courtyard_compound'
    WHEN touch > 0 AND area < 400 THEN CASE WHEN has_ob THEN 'attached_rowhouse_ob' ELSE 'attached_rowhouse' END
    WHEN touch > 0 AND coalesce(floors, 0) >= 3 THEN 'perimeter_block'
    WHEN area >= 1500 AND subtype IS NULL THEN CASE WHEN per_ha < 1.5 THEN 'agricultural' WHEN area >= 5000 THEN 'heavy_industrial' ELSE 'commercial_retail' END
    WHEN per_ha < 1.5 THEN CASE WHEN has_ob THEN 'farmstead' ELSE 'rural_detached' END
    ELSE CASE WHEN has_ob THEN 'suburban_detached_ob' ELSE 'suburban_detached' END
  END AS morph
FROM f;

COPY (
  SELECT s.id AS g, round(s.lon, 7) AS lon, round(s.lat, 7) AS lat, round(s.area, 1) AS area, round(s.ang, 1) AS ang,
         round(s.len, 1) AS len, round(s.wid, 1) AS wid, s.shape, s.roof, s.floors, s.height, s.morph, s.prot, s.has_ob,
         (s.morph = 'historic_heritage') AS pre,
         -- (2026-12-13: and a building its mappers modeled in parts, named or not: the White House's North Portico, its
         -- columns and its slab, is a building of its own; a seed in its place hid them)
         CASE WHEN coalesce(gh.b20, 0) > 0 THEN round(least(1.0, gh.b75 / gh.b20), 4) ELSE 0 END AS r75, n.n AS a, n.street AS st, n.how, coalesce(s.name, s.pname) AS name, s.role, CASE WHEN s.id IN (SELECT id FROM boat) THEN 'boat' WHEN s.id IN (SELECT id FROM raft) THEN 'raft' WHEN s.id IN (SELECT id FROM park_hut) THEN 'kiosk' ELSE s.class END AS class,
         CASE WHEN s.prot OR s.morph = 'tower' OR s.height >= 50 OR s.floors >= 16 OR s.has_parts OR ${KEEP_ZONE} OR s.id IN (SELECT id FROM boat) OR s.id IN (SELECT id FROM raft) OR (coalesce(s.class, '') = 'roof' AND s.area >= 5000) THEN ST_AsGeoJSON(ST_SimplifyPreserveTopology(s.g, 0.000004)) END AS foot,
         -- (a kept footprint's map attributes: its roof's shape, height, color and material, its facade's color and material)
         CASE WHEN s.prot OR s.morph = 'tower' OR s.height >= 50 OR s.floors >= 16 OR s.has_parts OR ${KEEP_ZONE} OR (coalesce(s.class, '') = 'roof' AND s.area >= 5000) THEN s.rsh END AS rs, CASE WHEN s.prot OR s.morph = 'tower' OR s.height >= 50 OR s.floors >= 16 OR s.has_parts OR ${KEEP_ZONE} OR (coalesce(s.class, '') = 'roof' AND s.area >= 5000) THEN round(s.roof_height, 1) END AS rh,
         CASE WHEN s.prot OR s.morph = 'tower' OR s.height >= 50 OR s.floors >= 16 OR s.has_parts OR ${KEEP_ZONE} OR (coalesce(s.class, '') = 'roof' AND s.area >= 5000) THEN s.roof_color END AS rc, CASE WHEN s.prot OR s.morph = 'tower' OR s.height >= 50 OR s.floors >= 16 OR s.has_parts OR ${KEEP_ZONE} OR (coalesce(s.class, '') = 'roof' AND s.area >= 5000) THEN s.roof_material END AS rm,
         CASE WHEN s.prot OR s.morph = 'tower' OR s.height >= 50 OR s.floors >= 16 OR s.has_parts OR ${KEEP_ZONE} OR (coalesce(s.class, '') = 'roof' AND s.area >= 5000) THEN s.facade_color END AS fc, CASE WHEN s.prot OR s.morph = 'tower' OR s.height >= 50 OR s.floors >= 16 OR s.has_parts OR ${KEEP_ZONE} OR (coalesce(s.class, '') = 'roof' AND s.area >= 5000) THEN s.facade_material END AS fm
  FROM seeds s LEFT JOIN snum n USING (id)
    LEFT JOIN ${GHSL} gh ON gh.ix = floor((s.lon - ${GX0}) / ${GRES}) AND gh.iy = floor((${GY0} - s.lat) / ${GRES})
  ORDER BY s.id
) TO '${OUT}/seeds.ndjson' (FORMAT json);

-- The kept buildings' parts (notes/A_landmarks.md): for each protected building or tower, its building parts (OSM's 3D
-- mapping) with their heights, bases, roof shapes and colors, ordered from the ground up; the tiler draws a building's
-- parts in place of its footprint. A part's height missing: from its floors, else the building's.
COPY (
  SELECT * EXCLUDE (k0) FROM (
  SELECT p.building_id AS b, p.id AS pid, coalesce(p.min_height, p.min_floor * 3.2, 0) AS k0, round(coalesce(p.height, p.num_floors * 3.2, s.height), 1) AS h,
         round(coalesce(p.min_height, p.min_floor * 3.2, 0), 1) AS h0, p.roof_shape AS rs, round(p.roof_height, 1) AS rh,
         p.facade_color AS fc, p.roof_color AS rc, p.facade_material AS fm, p.roof_material AS rm,
         -- (2026-12-13) a part thinner than about half a meter (a clock's dial, a gablet, a pinnacle: the Elizabeth Tower's
         -- are mapped to the decimeter) is thickened to it, or the tiles' grid (~0.3 m at zoom 13) drops it
         ST_AsGeoJSON(ST_SimplifyPreserveTopology(CASE WHEN ST_IsEmpty(ST_Buffer(p.geometry, -0.0000025)) THEN ST_Buffer(p.geometry, 0.0000025, 2) ELSE p.geometry END, 0.000004)) AS foot
  FROM ${PARTS} p JOIN seeds s ON s.id = p.building_id
  WHERE (s.prot OR s.morph = 'tower' OR s.height >= 50 OR s.floors >= 16 OR s.has_parts OR ${KEEP_ZONE} OR (coalesce(s.class, '') = 'roof' AND s.area >= 5000)) AND p.geometry IS NOT NULL AND s.id NOT IN (SELECT id FROM boat)   -- (a boat's parts have no heights)
  UNION ALL
  -- (2026-12-15, Helsinki) a train shed: a footprint of class 'roof' (an open roof on posts) of 5,000 m2 and more with
  -- no parts of its own is its own raised part, a 0.5 m slab at its height (7.5 m where the map gives none, 4-25 m):
  -- the tracks and platforms under it stay open (it was a walled block of flats over Helsinki's platforms); the
  -- canopies of filling stations and markets (under 5,000 m2) stay as before
  SELECT s.id AS b, NULL AS pid, least(25, greatest(4, coalesce(s.height, 7.5))) - 0.5 AS k0, round(least(25, greatest(4, coalesce(s.height, 7.5))), 1) AS h,
         round(least(25, greatest(4, coalesce(s.height, 7.5))) - 0.5, 1) AS h0, NULL AS rs, NULL AS rh,
         NULL AS fc, s.roof_color AS rc, NULL AS fm, s.roof_material AS rm,
         ST_AsGeoJSON(ST_SimplifyPreserveTopology(s.g, 0.000004)) AS foot
  FROM seeds s WHERE coalesce(s.class, '') = 'roof' AND s.area >= 5000 AND NOT s.has_parts AND s.id NOT IN (SELECT building_id FROM ${PARTS} WHERE id LIKE 'step%')   -- (Japan's have theirs: tools/plateau.py canopies)
  ) ORDER BY b, k0, pid
) TO '${OUT}/parts.ndjson' (FORMAT json);

CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM seeds WHERE prot) AS landmarks, (SELECT count(*) FROM seeds WHERE morph = 'tower') AS towers,
  (SELECT count(*) FROM seeds WHERE has_ob) AS seeds_with_outbuildings,
  (SELECT count(*) FROM seeds WHERE floors IS NOT NULL) AS seeds_with_floors,
  (SELECT to_json(map(list(morph), list(n))) FROM (SELECT morph, count(*) AS n FROM seeds GROUP BY 1)) AS morphology,
  (SELECT to_json(map(list(shape), list(n))) FROM (SELECT shape, count(*) AS n FROM seeds GROUP BY 1 ORDER BY 1)) AS shapes,
  (SELECT to_json(map(list(roof), list(n))) FROM (SELECT roof, count(*) AS n FROM seeds GROUP BY 1 ORDER BY 1)) AS roofs
FROM counts;
