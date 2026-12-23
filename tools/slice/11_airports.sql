-- Stage 11 (local; 2026-12-23, notes/A_airports.md): the airports' ground, written for the tiler (OUT/aero.ndjson, the archive's layer 'aero').
-- Lines: k 'r' a runway between its thresholds, 's' what lies past them (a displaced threshold's stretch, a stopway), 't' a taxiway, 'l' a taxilane;
--   w the width in m, s the surface. Areas: 'a' an apron, 'p' a runway or taxiway mapped as an area, 'h' a helipad, 'o' the airport's own ground
--   (never drawn: nothing is built and no tree planted on it). Points: 'n' a threshold (b the bearing one lands on, w and s the runway's, n its number where the
--   map names the pair, the end the nearer to the bearing), 'm' the middle of the aiming point's marks beyond it.
-- s: 1 asphalt, 2 concrete, 3 grass, 4 earth or gravel.
-- ASSUMED where the map is silent: a runway's width by its length (2,400 m 45, 1,200 m 30, 800 m 23, else 18; grass 30 or less by the same); a taxiway's by its nearest
--   runway's (45 m and more: 23; 30: 15; else 10), a taxilane four fifths of it; a runway's surface asphalt (grass under 700 m), an apron's and a pad's concrete, a taxiway's
--   asphalt; a pad given as a point 15 m across. Out of use (disused, abandoned): left out. Pads over a building's footprint or above the ground: left out.
-- Variables: DIR, OUT, AIRPORTS (stage 02's file, or none), KX, KY, LON0, LAT0 (unloc: stage 10)
CREATE OR REPLACE MACRO ap_w(t) AS CASE WHEN try_cast(regexp_extract(replace(t, ',', '.'), '[0-9]+(\.[0-9]+)?') AS DOUBLE) * CASE WHEN t LIKE '%ft%' OR t LIKE '%''%' THEN 0.3048 ELSE 1 END BETWEEN 5 AND 120
  THEN try_cast(regexp_extract(replace(t, ',', '.'), '[0-9]+(\.[0-9]+)?') AS DOUBLE) * CASE WHEN t LIKE '%ft%' OR t LIKE '%''%' THEN 0.3048 ELSE 1 END END;
CREATE OR REPLACE MACRO ap_s(t) AS CASE WHEN t IS NULL THEN NULL WHEN t LIKE 'concrete%' OR t IN ('paving_stones', 'metal') THEN 2 WHEN t IN ('grass', 'grass_paver', 'snow', 'ice') THEN 3
  WHEN t IN ('asphalt', 'paved', 'tarmac', 'chipseal', 'bitumen') THEN 1 ELSE 4 END;
CREATE OR REPLACE TEMP TABLE ap_env AS SELECT ST_Envelope(loc(geom)) AS e FROM read_parquet('${DIR}/area.parquet');
CREATE OR REPLACE TEMP TABLE ap0 AS
SELECT id, class, level, ref, part, ap_w(width) AS w, ap_s(surface) AS s, ST_GeometryType(geometry)::VARCHAR AS gt, loc(geometry) AS g FROM ${AIRPORTS} WHERE NOT disused;
-- the runways: their pieces joined where they meet (the same number), the stretches past the thresholds apart
CREATE OR REPLACE TEMP TABLE ap_rp AS SELECT * FROM ap0 WHERE class IN ('runway', 'airstrip') AND gt = 'LINESTRING' AND coalesce(part, '') NOT IN ('displaced_threshold', 'blast_pad', 'stopway');
CREATE OR REPLACE TEMP TABLE ap_rj AS
SELECT ref, d.geom AS g, row_number() OVER (ORDER BY ref, ST_XMin(d.geom), ST_YMin(d.geom), ST_Length(d.geom)) AS n
FROM (SELECT ref, unnest(ST_Dump(ST_LineMerge(ST_Collect(list(g ORDER BY id))))) AS d FROM ap_rp GROUP BY ref) WHERE ST_GeometryType(d.geom) = 'LINESTRING';
CREATE OR REPLACE TEMP TABLE ap_r AS
SELECT j.n, any_value(j.ref) AS ref, any_value(j.g) AS g, ST_Length(any_value(j.g)) AS len,
  coalesce(max(p.w), CASE WHEN ST_Length(any_value(j.g)) >= 2400 THEN 45 WHEN ST_Length(any_value(j.g)) >= 1200 THEN 30 WHEN ST_Length(any_value(j.g)) >= 800 THEN 23 ELSE 18 END) AS w,
  coalesce(min(p.s), CASE WHEN ST_Length(any_value(j.g)) < 700 THEN 3 ELSE 1 END) AS s
FROM ap_rj j LEFT JOIN ap_rp p ON p.ref IS NOT DISTINCT FROM j.ref AND ST_DWithin(ST_LineInterpolatePoint(p.g, 0.5), j.g, 1) GROUP BY j.n;
CREATE OR REPLACE TEMP TABLE ap_past AS
SELECT p.id, p.g, coalesce(p.w, arg_min(r.w, ST_Distance(r.g, p.g)), 30) AS w, coalesce(p.s, arg_min(r.s, ST_Distance(r.g, p.g)), 1) AS s
FROM (SELECT * FROM ap0 WHERE gt = 'LINESTRING' AND (class = 'stopway' OR (class IN ('runway', 'airstrip') AND id NOT IN (SELECT id FROM ap_rp)))) p LEFT JOIN ap_r r ON ST_DWithin(r.g, p.g, 400)
GROUP BY p.id, p.g, p.w, p.s;
CREATE OR REPLACE TEMP TABLE ap_t AS
SELECT t.id, t.class, t.g, coalesce(t.w, (CASE WHEN arg_min(r.w, ST_Distance(r.g, t.g)) >= 44 THEN 23 WHEN arg_min(r.w, ST_Distance(r.g, t.g)) >= 29 THEN 15 ELSE 10 END) * CASE WHEN t.class = 'taxilane' THEN 0.8 ELSE 1 END) AS w, coalesce(t.s, 1) AS s
FROM (SELECT * FROM ap0 WHERE gt = 'LINESTRING' AND class IN ('taxiway', 'taxilane')) t LEFT JOIN ap_r r ON ST_DWithin(r.g, t.g, 3000)
GROUP BY t.id, t.class, t.g, t.w, t.s;
-- the areas; a pad on a building's roof left out
CREATE OR REPLACE TEMP TABLE ap_pad AS
SELECT id, CASE WHEN gt = 'POINT' THEN ST_Buffer(g, 7.5, 2) ELSE ST_MakeValid(g) END AS g, coalesce(s, 2) AS s FROM ap0
WHERE class = 'helipad' AND gt IN ('POINT', 'POLYGON', 'MULTIPOLYGON') AND coalesce(level, 0) = 0;
CREATE OR REPLACE TEMP TABLE ap_roof AS SELECT DISTINCT p.id FROM ap_pad p JOIN (SELECT loc(geometry) AS g FROM read_parquet('${DIR}/buildings.parquet')) b ON ST_Intersects(b.g, ST_PointOnSurface(p.g));
CREATE OR REPLACE TEMP TABLE ap_a AS
SELECT CASE WHEN class = 'apron' THEN 'a' ELSE 'p' END AS k, id, ST_MakeValid(g) AS g, coalesce(s, CASE WHEN class = 'apron' THEN 2 ELSE 1 END) AS s FROM ap0
WHERE class IN ('apron', 'runway', 'taxiway', 'taxilane', 'stopway') AND gt IN ('POLYGON', 'MULTIPOLYGON')
UNION ALL SELECT 'h', id, g, s FROM ap_pad WHERE id NOT IN (SELECT id FROM ap_roof);
-- the grounds: the airports' outlines; round what lies in none (a private strip) its own
CREATE OR REPLACE TEMP TABLE ap_o AS SELECT id, ST_MakeValid(g) AS g FROM ap0 WHERE (class LIKE '%airport' OR class = 'heliport') AND gt IN ('POLYGON', 'MULTIPOLYGON');
CREATE OR REPLACE TEMP TABLE ap_own AS
SELECT ST_Union_Agg(g) AS g FROM (SELECT ST_Buffer(g, w / 2 + 25, 2, 'CAP_FLAT', 'JOIN_MITRE', 2) AS g FROM ap_r UNION ALL SELECT ST_Buffer(g, w / 2 + 10, 2, 'CAP_FLAT', 'JOIN_MITRE', 2) FROM ap_past
  UNION ALL SELECT ST_Buffer(g, w / 2 + 8, 2, 'CAP_FLAT', 'JOIN_MITRE', 2) FROM ap_t UNION ALL SELECT ST_Buffer(g, 5, 2) FROM ap_a) q WHERE NOT EXISTS (SELECT 1 FROM ap_o o WHERE ST_Intersects(o.g, ST_PointOnSurface(q.g)));
-- the thresholds of the paved runways of 15 m and more: each end, its bearing down the runway, its number
CREATE OR REPLACE TEMP TABLE ap_n0 AS
SELECT n, w, s, len, ref, e, CASE e WHEN 0 THEN ST_StartPoint(g) ELSE ST_EndPoint(g) END AS p, CASE e WHEN 0 THEN ST_EndPoint(g) ELSE ST_StartPoint(g) END AS q
FROM ap_r, (SELECT unnest([0, 1]) AS e) WHERE s IN (1, 2) AND w >= 15 AND len >= 300;
CREATE OR REPLACE TEMP TABLE ap_n AS
SELECT *, list_filter(string_split(upper(replace(replace(coalesce(ref, ''), '-', '/'), ' ', '')), '/'), lambda x: regexp_full_match(x, '(0?[1-9]|[12][0-9]|3[0-6])[LRC]?')) AS nn
FROM (SELECT *, (degrees(atan2(ST_X(q) - ST_X(p), ST_Y(q) - ST_Y(p))) + 360) % 360 AS b FROM ap_n0);
CREATE OR REPLACE MACRO ap_off(b, t) AS abs((b - 10 * CAST(regexp_extract(t, '[0-9]+') AS INTEGER) + 540) % 360 - 180);
CREATE OR REPLACE TEMP TABLE ap_th AS
SELECT n AS rn, e, w, s, len, b, p, q, CASE WHEN len(nn) <> 2 THEN NULL WHEN least(ap_off(b, nn[1]), ap_off(b, nn[2])) > 50 THEN NULL WHEN ap_off(b, nn[1]) <= ap_off(b, nn[2]) THEN nn[1] ELSE nn[2] END AS n FROM ap_n;

CREATE OR REPLACE TEMP TABLE ap_ln AS
SELECT k, w, s, d.geom AS g FROM (
  SELECT k, w, s, unnest(ST_Dump(ST_Intersection(ST_Simplify(g, 0.4), (SELECT e FROM ap_env)))) AS d FROM (
    SELECT 'r' AS k, w, s, g FROM ap_r UNION ALL SELECT 's', w, s, g FROM ap_past UNION ALL SELECT CASE WHEN class = 'taxilane' THEN 'l' ELSE 't' END, w, s, g FROM ap_t)
  WHERE ST_Intersects(g, (SELECT e FROM ap_env))) WHERE ST_GeometryType(d.geom) = 'LINESTRING' AND ST_Length(d.geom) > 0.5;
CREATE OR REPLACE TEMP TABLE ap_ar AS
SELECT k, s, d.geom AS g FROM (
  SELECT k, s, unnest(ST_Dump(ST_Intersection(ST_SimplifyPreserveTopology(g, CASE WHEN k = 'o' THEN 5 ELSE 0.5 END), (SELECT e FROM ap_env)))) AS d FROM (
    SELECT k, s, g FROM ap_a UNION ALL SELECT 'o', NULL, g FROM ap_o UNION ALL SELECT 'o', NULL, g FROM ap_own WHERE g IS NOT NULL)
  WHERE ST_Intersects(g, (SELECT e FROM ap_env))) WHERE ST_GeometryType(d.geom) = 'POLYGON' AND ST_Area(d.geom) >= 40;
CREATE OR REPLACE TEMP TABLE ap_pt AS
SELECT 'n' AS k, w, s, b, n, p AS g FROM ap_th
UNION ALL
SELECT 'm', w, s, b, NULL, ST_Point(ST_X(p) + (ST_X(q) - ST_X(p)) * a / len, ST_Y(p) + (ST_Y(q) - ST_Y(p)) * a / len) FROM (SELECT *, CASE WHEN len >= 2400 THEN 430 ELSE 330 END AS a FROM ap_th WHERE len >= 1200 AND w >= 28);
DELETE FROM ap_pt WHERE NOT ST_Intersects(g, (SELECT e FROM ap_env));

COPY (
  SELECT k, CAST(round(w) AS INTEGER) AS w, s, CAST(round(b, 1) AS DOUBLE) AS b, n, ST_AsGeoJSON(ST_ReducePrecision(unloc(g), 0.000001)) AS geom FROM (
    SELECT k, w, s, NULL AS b, NULL AS n, g FROM ap_ln UNION ALL SELECT k, NULL, s, NULL, NULL, g FROM ap_ar UNION ALL SELECT k, w, s, b, n, g FROM ap_pt)
  ORDER BY k, s, w, n, round(ST_XMin(g), 1), round(ST_YMin(g), 1), round(ST_XMax(g), 1), round(ST_YMax(g), 1)
) TO '${OUT}/aero.ndjson' (FORMAT json);
CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM ap_r) AS air_runways, (SELECT count(*) FROM ap_t) AS air_taxiways, (SELECT count(*) FROM ap_ar WHERE k = 'a') AS air_aprons,
  (SELECT count(*) FROM ap_ar WHERE k = 'h') AS air_pads, (SELECT count(*) FROM ap_pt WHERE k = 'n') AS air_thresholds FROM counts;
