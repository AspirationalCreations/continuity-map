-- Stage 8 (local): the settlements, the search rows, the roads, the water; written for the tiler (OUT/*.ndjson).
-- Settlements: the division points inside the area (localities, hamlets, neighborhoods), for the map's place names
-- and the search. The search rows (MASTER_SPEC 3.4.3, a JSON beside the archive for the slice): one a (settlement,
-- street): every named road and every street a seed's address gives, its extent, its numbers (lowest, highest), the
-- nearest settlement to its middle. Roads carry their ranges (left_from, left_to, right_from, right_to) when stage 6
-- found any. Water: lakes, ponds and rivers meeting the area's envelope grown by 0.01 degree, cut to it.
-- Every file is written in a fixed order (along a Hilbert curve, then by id): the same release gives the same
-- archives, byte for byte, and neighbors sit together in a tile (smaller once gzipped).
-- Variables: DIR, OUT
CREATE OR REPLACE TABLE st AS
SELECT id, name, subtype, class, population, ${ST_TOWN} AS town, ${ST_CHAIN} AS chain, ST_X(geometry) AS lon, ST_Y(geometry) AS lat, loc(geometry) AS pm
FROM read_parquet('${DIR}/settlements.parquet') WHERE name IS NOT NULL;
COPY (SELECT id, name, subtype, class, population, round(lon, 6) AS lon, round(lat, 6) AS lat, chain FROM st ORDER BY coalesce(population, 0) DESC, name, id)
  TO '${OUT}/settlements.ndjson' (FORMAT json);

CREATE OR REPLACE TABLE rng AS
SELECT rid, max(CASE WHEN side = 1 THEN nf END) AS lf, max(CASE WHEN side = 1 THEN nt END) AS lt,
            max(CASE WHEN side = -1 THEN nf END) AS rf, max(CASE WHEN side = -1 THEN nt END) AS rt
FROM ranges GROUP BY rid;
COPY (SELECT r.id, r.name, r.omt AS class, r.brunnel, o.ow, p.sf, g.lf, g.lt, g.rf, g.rt, ST_AsGeoJSON(r.g) AS geom FROM roads r LEFT JOIN rng g ON g.rid = r.id
  LEFT JOIN (SELECT id, 1 AS ow FROM read_parquet('${DIR}/segments.parquet') WHERE oneway AND class <> 'motorway'
    -- (2026-12-23) a freeway's: 1 one way, 2 a ramp (subclass link), 3 both; the map knows no lane count (width_rules is empty)
    UNION ALL SELECT id, CASE WHEN oneway THEN 1 ELSE 0 END + CASE WHEN subclass = 'link' THEN 2 ELSE 0 END FROM read_parquet('${DIR}/segments.parquet') WHERE class = 'motorway' AND (oneway OR subclass = 'link')) o
    ON o.id = r.id AND (r.omt IN ('motorway', 'trunk', 'primary', 'secondary', 'tertiary')   -- (2026-12-23: the streets with markings)
      OR (r.omt = 'minor' AND NOT ${PINNED}))   -- (2026-12-29: the small streets too, for their signs; not in the areas the page carries itself, whose archives stay as they are)
  -- (2026-12-28) sf 1: paved with stone (setts, cobbles, slabs)
  LEFT JOIN (SELECT id, 1 AS sf FROM read_parquet('${DIR}/segments.parquet') WHERE setts AND subtype = 'road') p ON p.id = r.id AND r.omt NOT IN ('motorway', 'trunk')
  ORDER BY ST_Hilbert(ST_Centroid(r.g), ST_Extent(ST_MakeEnvelope(-180, -90, 180, 90))), r.id)
  TO '${OUT}/roads.ndjson' (FORMAT json);

-- S6 (the scale test's search): a row a (street, town): a county has many a Main Street. Each named road and each
-- numbered seed takes the town of the settlement nearest to it (its middle; ties by id); the row's place is that
-- town, its extent and numbers those of its own roads and seeds.
CREATE OR REPLACE TABLE rtown AS
SELECT r.id, r.name, r.g, (SELECT arg_min(st.town, (ST_Distance(st.pm, loc(ST_Centroid(r.g))), st.id)) FROM st) AS town
FROM roads r WHERE r.name IS NOT NULL AND r.omt NOT IN ('rail', 'transit', 'ferry');
CREATE OR REPLACE TABLE stown AS
SELECT n.id, n.street, n.n, s.g, (SELECT arg_min(st.town, (ST_Distance(st.pm, loc(ST_Point(s.lon, s.lat))), st.id)) FROM st) AS town
FROM snum n JOIN seeds s USING (id) WHERE n.street IS NOT NULL;
CREATE OR REPLACE TABLE streets AS
WITH n AS (
  SELECT name, town, ST_Extent_Agg(g) AS ext FROM rtown GROUP BY name, town
  UNION ALL
  SELECT street AS name, town, ST_Extent_Agg(g) AS ext FROM stown
  WHERE street NOT IN (SELECT name FROM roads WHERE name IS NOT NULL) GROUP BY street, town
), x AS (
  SELECT name, town, ST_XMin(ext) AS w, ST_YMin(ext) AS s, ST_XMax(ext) AS e, ST_YMax(ext) AS n FROM n
), nr AS (
  SELECT street, town, min(n) AS lo, max(n) AS hi FROM stown GROUP BY street, town
)
SELECT x.name, x.w, x.s, x.e, x.n, nr.lo, nr.hi, x.town AS place
FROM x LEFT JOIN nr ON nr.street = x.name AND nr.town IS NOT DISTINCT FROM x.town;
COPY (SELECT name, place, round(w, 6) AS w, round(s, 6) AS s, round(e, 6) AS e, round(n, 6) AS n, lo, hi FROM streets ORDER BY name, place NULLS FIRST, w, s)
  TO '${OUT}/streets.ndjson' (FORMAT json);

CREATE OR REPLACE TEMP TABLE env AS SELECT ST_Expand(ST_Envelope(geom), 0.01) AS e FROM read_parquet('${DIR}/area.parquet');
-- (2026-12-23) a canal under a vault (OSM's areas named "Voûte ...", Paris's Canal Saint-Martin under the Bastille and the boulevard: Overture has no
-- word for the tunnel): the area dropped, and its lines cut out where they run under it
CREATE OR REPLACE TEMP TABLE vault AS SELECT ST_Union_Agg(ST_Buffer(geometry, 0.00004)) AS v FROM read_parquet('${DIR}/water.parquet')
  WHERE ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON') AND regexp_matches(coalesce(name, ''), '^Voûte ');
CREATE OR REPLACE TEMP TABLE wat AS SELECT * EXCLUDE (geometry), CASE WHEN ST_GeometryType(geometry) IN ('LINESTRING', 'MULTILINESTRING') AND ST_Intersects(geometry, (SELECT v FROM vault))
    THEN ST_Difference(geometry, (SELECT v FROM vault)) ELSE geometry END AS geometry
  FROM read_parquet('${DIR}/water.parquet') WHERE NOT (ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON') AND regexp_matches(coalesce(name, ''), '^Voûte '));
COPY (
  SELECT id, name, subtype, class, ST_AsGeoJSON(ST_SimplifyPreserveTopology(ST_Intersection(geometry, (SELECT e FROM env)), 0.00001)) AS geom
  FROM wat
  WHERE NOT coalesce(is_intermittent, false) AND NOT ST_IsEmpty(geometry) AND ST_Intersects(geometry, (SELECT e FROM env))
  ORDER BY id
) TO '${OUT}/water.ndjson' (FORMAT json);

-- (B3, 2026-12-15) the metro's stations (Overture's places of category metro_station, confidence 0.5 and up; not
-- light_rail_and_subway_station, which also names streetcar and people-mover stops above ground), for the near
-- detail's entrances: the 'place' layer, class 'metro'
COPY (
  SELECT id, name, round(ST_X(geometry), 6) AS lon, round(ST_Y(geometry), 6) AS lat
  FROM read_parquet('${DIR}/places.parquet')
  WHERE tax = 'metro_station' AND name IS NOT NULL AND confidence >= 0.5 AND ST_Intersects(geometry, (SELECT geom FROM read_parquet('${DIR}/area.parquet')))
  ORDER BY ST_Hilbert(geometry, ST_Extent(ST_MakeEnvelope(-180, -90, 180, 90))), id
) TO '${OUT}/transit.ndjson' (FORMAT json);

-- the area's outline, simplified to about 50 m (the manifest's: which area a point is in, the tests' every-seed-inside)
COPY (SELECT ST_AsGeoJSON(ST_SimplifyPreserveTopology(geom, 0.0005)) AS geom FROM read_parquet('${DIR}/area.parquet')) TO '${OUT}/outline.ndjson' (FORMAT json);

CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM st) AS settlements, (SELECT count(*) FROM streets) AS streets,
  (SELECT count(*) FROM read_parquet('${DIR}/water.parquet')) AS water_features,
  (SELECT to_json(list(DISTINCT src || ' (' || lic || ')' ORDER BY src || ' (' || lic || ')')) FROM (SELECT src, lic FROM seeds UNION SELECT src, lic FROM roads UNION SELECT src, lic FROM ad)) AS sources
FROM counts;
