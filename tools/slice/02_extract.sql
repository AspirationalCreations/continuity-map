-- Stage 2 (network): the area's raw extracts, one parquet a theme, written OUTSIDE the repository
-- (/home/claude/mapdata/overture/<release>/<area>/). Every read filters on the bbox struct columns FIRST, with
-- literal bounds, so DuckDB prunes the row groups by their statistics and fetches only the area's (Overture sorts
-- each file spatially); the exact test against the area's polygon comes after. The files themselves are chosen
-- first from the release's STAC index (collections.parquet: each file's extent), so only their footers are read.
-- Variables: F_<COLLECTION> (a SQL list of the files whose extent meets the area), DIR, X0 Y0 X1 Y1 (the area's bbox), B (a buffer in degrees for roads, about 200 m), AREA_WKT
CREATE OR REPLACE TEMP TABLE a AS SELECT geom FROM read_parquet('${DIR}/area.parquet');

-- buildings: footprints whose polygon meets the area (stage 3 keeps those whose centroid is inside); their roof and
-- facade fields where the map has them (0.8.2, B1's second pass: roof_shape fills the form byte's roof bits)
COPY (
  SELECT id, names.primary AS name, subtype, class, height, num_floors, is_underground, has_parts,
         roof_shape, roof_material, roof_color, roof_direction, roof_orientation, roof_height, facade_material, facade_color,
         sources[1].dataset AS src, sources[1].license AS lic, geometry
  FROM read_parquet(${F_BUILDING})
  WHERE bbox.xmin <= ${X1} AND bbox.xmax >= ${X0} AND bbox.ymin <= ${Y1} AND bbox.ymax >= ${Y0}
    AND ST_Intersects(geometry, (SELECT geom FROM a))
) TO '${DIR}/buildings.parquet' (FORMAT parquet, COMPRESSION zstd);

-- building parts (the landmarks' 3D parts: OSM's mappers model the famous buildings part by part, each with its own
-- height, base, roof shape and colors): the parts whose polygon meets the area; stage 7 keeps those of the buildings
-- whose footprint is kept (protected, or a tower) (notes/A_landmarks.md)
COPY (
  SELECT id, building_id, height, min_height, num_floors, min_floor, roof_shape, roof_height, roof_material, roof_color,
         facade_material, facade_color, geometry
  FROM read_parquet(${F_BUILDING_PART})
  WHERE bbox.xmin <= ${X1} AND bbox.xmax >= ${X0} AND bbox.ymin <= ${Y1} AND bbox.ymax >= ${Y0}
    AND ST_Intersects(geometry, (SELECT geom FROM a))
) TO '${DIR}/building_parts.parquet' (FORMAT parquet, COMPRESSION zstd);

-- transportation segments: roads, rail and ferries meeting the area grown by B (the roads that cross its edge)
COPY (
  SELECT id, names.primary AS name, subtype, class, subclass, sources[1].dataset AS src, sources[1].license AS lic, geometry,
    rail_flags,   -- (2026-12-12, the railroads: the stretches of a line on a bridge, in a tunnel, abandoned)
    road_flags,   -- (2026-12-21, the roads' tunnels: stage 05)
    -- (2026-12-23) a one-way street: no vehicle may go against the line's own direction, at any hour, over most of it
    coalesce(len(list_filter(access_restrictions, lambda x: x.access_type = 'denied' AND x."when".heading IS NOT NULL AND x."when".during IS NULL
      AND x."when"."using" IS NULL AND x."when".vehicle IS NULL AND x."when".recognized IS NULL
      AND (x."when"."mode" IS NULL OR list_has_any(x."when"."mode", ['vehicle', 'motor_vehicle']))
      AND (x."between" IS NULL OR x."between"[2] - x."between"[1] > 0.5))) > 0, false) AS oneway,
    -- (2026-12-28) a road of setts, cobbles or slabs (Overture's paving_stones) over most of it
    coalesce(len(list_filter(road_surface, lambda x: x.value = 'paving_stones' AND (x."between" IS NULL OR x."between"[2] - x."between"[1] > 0.5))) > 0, false) AS setts
  FROM read_parquet(${F_SEGMENT})
  WHERE bbox.xmin <= ${X1} + ${B} AND bbox.xmax >= ${X0} - ${B} AND bbox.ymin <= ${Y1} + ${B} AND bbox.ymax >= ${Y0} - ${B}
    AND ST_Intersects(geometry, ST_Buffer((SELECT geom FROM a), ${B}))
) TO '${DIR}/segments.parquet' (FORMAT parquet, COMPRESSION zstd);

-- addresses: the points inside the area grown by B
COPY (
  SELECT id, number, street, unit, postcode, postal_city, sources[1].dataset AS src, sources[1].license AS lic, geometry
  FROM read_parquet(${F_ADDRESS})
  WHERE bbox.xmin <= ${X1} + ${B} AND bbox.xmax >= ${X0} - ${B} AND bbox.ymin <= ${Y1} + ${B} AND bbox.ymax >= ${Y0} - ${B}
    AND ST_Intersects(geometry, ST_Buffer((SELECT geom FROM a), ${B}))
) TO '${DIR}/addresses.parquet' (FORMAT parquet, COMPRESSION zstd);

-- places (points of interest): what a building is when the footprint does not say (a school, a church…), and their
-- street addresses (stage 6 takes them as address points where the addresses theme has none)
COPY (
  SELECT id, names.primary AS name, basic_category AS cat, taxonomy.primary AS tax, confidence, addresses[1].freeform AS addr,
         sources[1].dataset AS src, sources[1].license AS lic, geometry
  FROM read_parquet(${F_PLACE})
  WHERE bbox.xmin <= ${X1} AND bbox.xmax >= ${X0} AND bbox.ymin <= ${Y1} AND bbox.ymax >= ${Y0}
    AND ST_Intersects(geometry, (SELECT geom FROM a))
) TO '${DIR}/places.parquet' (FORMAT parquet, COMPRESSION zstd);

-- settlements: the division points (localities, neighborhoods, hamlets) inside the area (a street's settlement is
-- the nearest: their polygons cost forty times the bytes); S6: each its chain (the names above it, the country left
-- out: "Wallonie|Luxembourg|Marche-en-Famenne|Durbuy") and its town (the deepest locality in its hierarchy, itself
-- if it is one but a hamlet: a Detroit neighborhood's town is Detroit, a hamlet's its village)
COPY (
  SELECT id, names.primary AS name, subtype, class, population, sources[1].dataset AS src, sources[1].license AS lic,
         coalesce(array_to_string([h.name FOR h IN hierarchies[1][2:] IF h.division_id <> id], '|'), '') AS chain,
         coalesce(([h.name FOR h IN hierarchies[1] IF h.subtype = 'locality' AND (class IS DISTINCT FROM 'hamlet' OR h.division_id <> id)])[-1], names.primary) AS town, geometry
  FROM read_parquet(${F_DIVISION})
  WHERE bbox.xmin <= ${X1} AND bbox.xmax >= ${X0} AND bbox.ymin <= ${Y1} AND bbox.ymax >= ${Y0}
    AND subtype IN ('locality', 'localadmin', 'macrohood', 'neighborhood', 'microhood')
    AND ST_Intersects(geometry, (SELECT geom FROM a))
) TO '${DIR}/settlements.parquet' (FORMAT parquet, COMPRESSION zstd);

-- water: lakes, rivers and ponds meeting the area's bbox (cut to it when tiled)
COPY (
  SELECT id, names.primary AS name, subtype, class, is_intermittent, sources[1].dataset AS src, sources[1].license AS lic, geometry
  FROM read_parquet(${F_WATER})
  WHERE bbox.xmin <= ${X1} AND bbox.xmax >= ${X0} AND bbox.ymin <= ${Y1} AND bbox.ymax >= ${Y0}
    AND ST_Intersects(geometry, ST_Envelope((SELECT geom FROM a)))
) TO '${DIR}/water.parquet' (FORMAT parquet, COMPRESSION zstd);

-- land use (0.8.4, B3): the polygons where the 2035 infill must not build (parks, cemeteries, golf, sports grounds,
-- airports, military land, rail yards, protected areas) meeting the area's bbox; stage 09 keeps and simplifies them
COPY (
  SELECT id, names.primary AS name, subtype, class, sources[1].dataset AS src, sources[1].license AS lic, geometry
  FROM read_parquet(${F_LAND_USE})
  WHERE bbox.xmin <= ${X1} AND bbox.xmax >= ${X0} AND bbox.ymin <= ${Y1} AND bbox.ymax >= ${Y0}
    AND ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON')
    AND ST_Intersects(geometry, ST_Envelope((SELECT geom FROM a)))
) TO '${DIR}/land_use.parquet' (FORMAT parquet, COMPRESSION zstd);

-- infrastructure (2026-12-13): the transit platforms (polygons and lines) and the parking lots meeting the area's
-- bbox; stage 09 raises the platforms beside the tracks and paves the lots (level: 2026-12-22, those under the ground)
COPY (
  SELECT id, subtype, class, level, geometry
  FROM read_parquet(${F_INFRASTRUCTURE})
  WHERE bbox.xmin <= ${X1} AND bbox.xmax >= ${X0} AND bbox.ymin <= ${Y1} AND bbox.ymax >= ${Y0}
    AND subtype = 'transit' AND class IN ('platform', 'parking')
    AND ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON', 'LINESTRING')
    AND ST_Intersects(geometry, ST_Envelope((SELECT geom FROM a)))
) TO '${DIR}/infrastructure.parquet' (FORMAT parquet, COMPRESSION zstd);


-- airports (2026-12-23, notes/A_airports.md; its own file: --themes airports fetches it alone, an area without it builds as before): the runways, taxiways,
-- aprons, helipads and the grounds' outlines meeting the area's bbox grown by B (a runway's ends just past a cell's edge), whole; stage 11 draws them.
-- Overture gives surface; the width, the number (ref), a displaced threshold and what is out of use are OpenStreetMap's tags (source_tags)
COPY (
  SELECT id, class, level, surface, source_tags['ref'] AS ref, source_tags['width'] AS width, source_tags['runway'] AS part,
    coalesce(source_tags['disused'] = 'yes' OR source_tags['abandoned'] = 'yes' OR source_tags['disused:aeroway'] IS NOT NULL OR source_tags['abandoned:aeroway'] IS NOT NULL, false) AS disused, geometry
  FROM read_parquet(${F_INFRASTRUCTURE})
  WHERE bbox.xmin <= ${X1} + ${B} AND bbox.xmax >= ${X0} - ${B} AND bbox.ymin <= ${Y1} + ${B} AND bbox.ymax >= ${Y0} - ${B}
    AND subtype = 'airport' AND (class IN ('runway', 'taxiway', 'taxilane', 'stopway', 'apron', 'helipad', 'heliport', 'airstrip') OR class LIKE '%airport')
    AND ST_Intersects(geometry, ST_Buffer(ST_Envelope((SELECT geom FROM a)), ${B}))
) TO '${DIR}/airports.parquet' (FORMAT parquet, COMPRESSION zstd);

-- streets (2026-12-29, notes/A_ground.md, Streets 2; its own file: --themes street fetches it alone, an area without it builds as before): the crossings for people on foot and the bus stops with
-- OpenStreetMap's tags of their paint, signals and shelters; the cycle tracks and the ways for buses only, on the ground. Stage 12 writes them
COPY (
  SELECT id, CASE class WHEN 'crossing' THEN 'x' ELSE 'b' END AS k, coalesce(CASE class WHEN 'crossing' THEN source_tags['crossing'] ELSE source_tags['shelter'] END, '') AS a, source_tags['crossing:markings'] AS mk,
    source_tags['crossing:signals'] AS sg, regexp_extract(source_tags['crossing_ref'], '^[a-z_]+') AS rf, geometry
  FROM read_parquet(${F_INFRASTRUCTURE})
  WHERE bbox.xmin <= ${X1} + ${B} AND bbox.xmax >= ${X0} - ${B} AND bbox.ymin <= ${Y1} + ${B} AND bbox.ymax >= ${Y0} - ${B}
    AND ((subtype = 'transportation' AND class = 'crossing') OR (subtype = 'transit' AND class = 'bus_stop')) AND ST_GeometryType(geometry) = 'POINT' AND coalesce(level, 0) = 0
    AND coalesce(source_tags['level'], '0') NOT LIKE '-%'
  UNION ALL
  SELECT id, CASE WHEN class = 'cycleway' THEN CASE WHEN subclass = 'cycle_crossing' THEN 'y' ELSE 'c' END ELSE 'l' END, class, NULL, NULL, NULL, geometry
  FROM read_parquet(${F_SEGMENT})
  WHERE bbox.xmin <= ${X1} + ${B} AND bbox.xmax >= ${X0} - ${B} AND bbox.ymin <= ${Y1} + ${B} AND bbox.ymax >= ${Y0} - ${B}
    AND subtype = 'road' AND ST_GeometryType(geometry) = 'LINESTRING'
    AND (class = 'cycleway' OR (class IN ('trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'service')
      AND len(list_filter(access_restrictions, lambda x: x.access_type IN ('allowed', 'designated') AND list_contains(x."when"."mode", 'bus') AND x."when"."using" IS NULL AND x."when".during IS NULL
        AND (x."between" IS NULL OR x."between"[2] - x."between"[1] > 0.5))) > 0
      AND len(list_filter(access_restrictions, lambda x: x.access_type = 'denied' AND x."when".during IS NULL AND x."when".vehicle IS NULL AND x."when".heading IS NULL AND x."when"."using" IS NULL AND x."when".recognized IS NULL
        AND (x."when"."mode" IS NULL OR list_has_any(x."when"."mode", ['motor_vehicle', 'vehicle'])) AND (x."between" IS NULL OR x."between"[2] - x."between"[1] > 0.5))) > 0))
    AND NOT coalesce(list_has_any(flatten(list_transform(road_flags, lambda x: x.values)), ['is_bridge', 'is_tunnel', 'is_covered', 'is_under_construction', 'is_abandoned']), false)
    AND len(list_filter(coalesce(level_rules, []), lambda x: x.value <> 0)) = 0
) TO '${DIR}/street.parquet' (FORMAT parquet, COMPRESSION zstd);

-- the OpenStreetMap ways a street is made of (2026-12-29, notes/A_ground.md, Streets 3; --themes ways): each with the version Overture took and its stretch of the segment (a0 to a1, fractions; both 0 to 1: all of it).
-- tools/osm_lanes.py asks for their lanes; an area without it builds as before
COPY (
  SELECT id, class, CAST(regexp_extract(s.record_id, '^w([0-9]+)@', 1) AS BIGINT) AS way, CAST(regexp_extract(s.record_id, '@([0-9]+)$', 1) AS INTEGER) AS ver, coalesce(s."between"[1], 0.0::DOUBLE) AS a0, coalesce(s."between"[2], 1.0::DOUBLE) AS a1
  FROM (SELECT id, class, unnest(sources) AS s FROM read_parquet(${F_SEGMENT})
    WHERE bbox.xmin <= ${X1} + ${B} AND bbox.xmax >= ${X0} - ${B} AND bbox.ymin <= ${Y1} + ${B} AND bbox.ymax >= ${Y0} - ${B}
      AND subtype = 'road' AND class IN ('trunk', 'primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street'))
  WHERE s.dataset = 'OpenStreetMap' AND coalesce(s.property, '') = '' AND regexp_matches(s.record_id, '^w[0-9]+@[0-9]+$')
  ORDER BY id, a0, way
) TO '${DIR}/ways.parquet' (FORMAT parquet, COMPRESSION zstd);

-- planting (2026-12-29, notes/A_ground.md, "Formal gardens"): what the map knows of planted things. k 'h' the hedges (the infrastructure's barriers: lines, and outlines of broad ones), 'r' the tree rows and 't' the
-- single trees (the land's; their height and genus where a mapper gave one), 's' the pitches' sport, 'c' the churchyards and cemeteries (the land use's), 'l' the canals' locks (the water's: a line from gate to gate, downstream), 'n' the benches (the infrastructure's: h the compass direction one sits facing, where a mapper gave it; what 'no' without a back). Stage 10 reads it; an extract from before has none
COPY (
  SELECT 'h' AS k, id, TRY_CAST(source_tags['height'] AS DOUBLE) AS h, NULL::VARCHAR AS what, geometry FROM read_parquet(${F_INFRASTRUCTURE})
  WHERE bbox.xmin <= ${X1} AND bbox.xmax >= ${X0} AND bbox.ymin <= ${Y1} AND bbox.ymax >= ${Y0} AND subtype = 'barrier' AND class = 'hedge' AND ST_GeometryType(geometry) IN ('LINESTRING', 'POLYGON')
  UNION ALL SELECT CASE class WHEN 'tree' THEN 't' ELSE 'r' END, id, TRY_CAST(source_tags['height'] AS DOUBLE), lower(coalesce(source_tags['genus'], split_part(source_tags['species'], ' ', 1), split_part(source_tags['taxon'], ' ', 1), source_tags['leaf_type'])), geometry
  FROM read_parquet(${F_LAND}) WHERE bbox.xmin <= ${X1} AND bbox.xmax >= ${X0} AND bbox.ymin <= ${Y1} AND bbox.ymax >= ${Y0} AND subtype = 'tree' AND ((class = 'tree' AND ST_GeometryType(geometry) = 'POINT') OR (class = 'tree_row' AND ST_GeometryType(geometry) IN ('LINESTRING', 'POLYGON')))
  UNION ALL SELECT CASE class WHEN 'pitch' THEN 's' ELSE 'c' END, id, NULL, lower(source_tags['sport']), geometry
  FROM read_parquet(${F_LAND_USE}) WHERE bbox.xmin <= ${X1} AND bbox.xmax >= ${X0} AND bbox.ymin <= ${Y1} AND bbox.ymax >= ${Y0} AND ((class = 'pitch' AND source_tags['sport'] IS NOT NULL) OR subtype = 'cemetery')
    AND ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON')
  UNION ALL SELECT 'n', id, TRY_CAST(source_tags['direction'] AS DOUBLE), source_tags['backrest'], geometry FROM read_parquet(${F_INFRASTRUCTURE})
  WHERE bbox.xmin <= ${X1} AND bbox.xmax >= ${X0} AND bbox.ymin <= ${Y1} AND bbox.ymax >= ${Y0} AND class = 'bench' AND ST_GeometryType(geometry) = 'POINT' AND coalesce(level, 0) = 0
  UNION ALL SELECT 'l', id, NULL, source_tags['lock_name'], geometry
  FROM read_parquet(${F_WATER}) WHERE bbox.xmin <= ${X1} AND bbox.xmax >= ${X0} AND bbox.ymin <= ${Y1} AND bbox.ymax >= ${Y0} AND source_tags['lock'] = 'yes' AND ST_GeometryType(geometry) = 'LINESTRING'
  ORDER BY 1, 2
) TO '${DIR}/planting.parquet' (FORMAT parquet, COMPRESSION zstd);
