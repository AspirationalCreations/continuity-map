-- Stage 09c (local; 2026-12-23, notes/A_paris.md, the fifth pass): the green ground behind Paris's houses, which stage 10 writes as lawns ('l') and
-- planted ground under trees ('b'). Measured, no rule: tools/tree_cover.py par takes it from IGN's infrared orthophoto (leaves; Etalab 2.0) where the map
-- has no building, street, park or water, and keeps it in tools/fixtures/green/par.csv.gz. Run only for the areas of slice_build.py's GREEN.
-- Variables: GREEN (the file), DIR
CREATE OR REPLACE TEMP TABLE gr_0 AS SELECT k, wkt, ST_MakeValid(loc(ST_GeomFromText(wkt))) AS g FROM read_csv('${GREEN}', delim = ';', header = true, columns = {'k': 'VARCHAR', 'wkt': 'VARCHAR'});
INSERT INTO pk_yard SELECT 'green' AS id, k, geom FROM (SELECT k, wkt, unnest(ST_Dump(g)).geom AS geom FROM gr_0) WHERE ST_GeometryType(geom) = 'POLYGON' AND ST_Area(geom) >= 20 ORDER BY wkt, ST_Area(geom);
CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM pk_yard WHERE id = 'green') AS greens FROM counts;
