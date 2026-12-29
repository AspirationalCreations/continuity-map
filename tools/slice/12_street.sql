-- Stage 12 (local; 2026-12-29, notes/A_ground.md, Streets 2): what is mapped on the streets, written for the tiler (OUT/street.ndjson, the archive's layer 'street').
-- Points: k 'x' a crossing for people on foot: m its paint (0 none, 1 bars across: a zebra, 2 rows of studs or dots, 3 two lines or dashes, 9 marked, the map does not say how), + 10 with signals; the page's near
--   detail paints them where they are mapped and leaves its own guesses out. k 'b' a bus stop: m 1 with a shelter, 2 with none, 0 the map does not say.
-- Lines: k 'c' a cycle track of its own beside a street (Overture's class cycleway; in a park it is a walk, stage 10), 'y' its stretch across a street; k 'l' a lane or street for buses only (motor vehicles
--   kept out, buses let in, over most of it, at any hour): Paris's bus lanes behind a curb are ways of their own. Overture has no lanes otherwise: a bus lane that is a mere tag of its street is not here.
--   m 1 on 'c' and 'l': paved with stone (setts, slabs): the page lays no asphalt there.
-- k 'r' a street's lanes, ln as tools/osm_lanes.py writes them (forward/backward along the line), sid its segment: a row a stretch between two changes; not in a tunnel.
-- On the ground only: nothing on a bridge or in a tunnel.
-- Variables: DIR, OUT, STREET (stage 02's file, or none), KX, KY, LON0, LAT0 (loc: stage 00, unloc: stage 10)
CREATE OR REPLACE TEMP TABLE sr0 AS SELECT id, k, a, mk, sg, rf, loc(geometry) AS g FROM ${STREET};
CREATE OR REPLACE TEMP TABLE sr_st AS SELECT id, loc(g) AS g FROM roads WHERE omt IN ('trunk', 'primary', 'secondary', 'tertiary', 'minor');
CREATE OR REPLACE TEMP TABLE sr_x AS
SELECT id, CASE WHEN mk IN ('no', 'surface', 'pictograms') OR a = 'unmarked' THEN 0 WHEN mk LIKE 'zebra%' OR mk LIKE 'ladder%' THEN 1 WHEN mk LIKE 'dots%' THEN 2 WHEN mk LIKE 'lines%' OR mk LIKE 'dashes%' THEN 3
    WHEN mk IS NOT NULL OR a = 'marked' THEN 9 WHEN rf = 'zebra' OR a = 'zebra' THEN 1 WHEN a = 'traffic_signals' OR sg = 'yes' THEN 9 WHEN a = 'uncontrolled' THEN 9 END
  + CASE WHEN a = 'traffic_signals' OR (sg IS NOT NULL AND sg <> 'no') THEN 10 ELSE 0 END AS m, g
FROM sr0 WHERE k = 'x';
CREATE OR REPLACE TEMP TABLE sr_pt AS
SELECT DISTINCT 'x' AS k, x.id, x.m, x.g FROM sr_x x JOIN sr_st s ON ST_DWithin(x.g, s.g, 1) WHERE x.m IS NOT NULL
UNION ALL SELECT DISTINCT 'b', b.id, CASE a WHEN 'yes' THEN 1 WHEN 'no' THEN 2 ELSE 0 END, b.g FROM sr0 b JOIN sr_st s ON ST_DWithin(b.g, s.g, 25) WHERE b.k = 'b';
-- (a cycle track less what stage 10 laid as a park's walk)
CREATE OR REPLACE TEMP TABLE sr_pk AS SELECT c.id, ST_Union_Agg(ST_Buffer(p.g, 1, 2)) AS g FROM sr0 c JOIN pk_ln p ON p.class = 'cycleway' AND ST_DWithin(c.g, p.g, 0.5) WHERE c.k IN ('c', 'y') GROUP BY c.id;
CREATE OR REPLACE TEMP TABLE sr_ln AS
SELECT k, id, CASE WHEN k <> 'y' AND id IN (SELECT id FROM read_parquet('${DIR}/segments.parquet') WHERE setts) THEN 1 END AS m, d.geom AS g FROM (SELECT c.k, c.id, unnest(ST_Dump(CASE WHEN p.g IS NULL THEN c.g ELSE ST_Difference(c.g, p.g) END)) AS d FROM sr0 c LEFT JOIN sr_pk p ON p.id = c.id WHERE c.k IN ('c', 'y', 'l'))
WHERE ST_GeometryType(d.geom) = 'LINESTRING' AND ST_Length(d.geom) >= 3;
CREATE OR REPLACE TEMP TABLE sr_la AS
SELECT s.id, l.a0, l.ln, loc(CASE WHEN l.a0 <= 0 AND l.a1 >= 1 THEN s.geometry ELSE ST_LineSubstring(s.geometry, l.a0, l.a1) END) AS g FROM ${LANES} l JOIN read_parquet('${DIR}/segments.parquet') s ON s.id = l.id
WHERE l.a1 - l.a0 > 1e-6 AND s.id IN (SELECT id FROM roads WHERE omt IN ('trunk', 'primary', 'secondary', 'tertiary', 'minor') AND brunnel IS NULL);
COPY (
  SELECT k, m, ln, sid, ST_AsGeoJSON(ST_ReducePrecision(unloc(g), 0.000001)) AS geom FROM (SELECT k, id, m, NULL AS ln, NULL AS sid, g FROM sr_pt UNION ALL SELECT k, id, m, NULL, NULL, ST_Simplify(g, 0.3) FROM sr_ln
    UNION ALL SELECT 'r', id, NULL, ln, id, g FROM sr_la WHERE ST_Length(g) >= 1)
  ORDER BY k, m, id, round(ST_XMin(g), 1), round(ST_YMin(g), 1), round(ST_XMax(g), 1), round(ST_YMax(g), 1)
) TO '${OUT}/street.ndjson' (FORMAT json);
CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM sr_pt WHERE k = 'x') AS st_crossings, (SELECT count(*) FROM sr_pt WHERE k = 'x' AND m % 10 > 0) AS st_marked, (SELECT count(*) FROM sr_pt WHERE k = 'b') AS st_stops,
  (SELECT count(*) FROM sr_pt WHERE k = 'b' AND m = 1) AS st_shelters, (SELECT round(sum(ST_Length(g)) / 1000, 1) FROM sr_ln WHERE k = 'c') AS st_cycle_km, (SELECT round(sum(ST_Length(g)) / 1000, 1) FROM sr_ln WHERE k = 'l') AS st_bus_km,
  (SELECT round(sum(ST_Length(g)) / 1000, 1) FROM sr_la) AS st_lanes_km FROM counts;
