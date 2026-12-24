-- Stage 09b (local; 2026-12-23, notes/A_nyc.md, round 5): the yards behind New York's row houses and tenements, which stage 10 writes as lawns and
-- beds of its ground. Run only where an area meets a box of YARDS (tools/slice_build.py): elsewhere pk_yard stays empty and nothing changes.
-- (2026-12-24) The lots reach to the middle of the block: 16 m behind a house (before: 9, the block's middle bare pavement), parted at the rear line: halfway
-- to the building behind, 15.4 m at most (New York's lots of 100 ft with houses of 45 to 55 ft: an ESTIMATE of the line, no lot map read). `c` 9 marks a yard for the page (its fences and trees).
-- A yard: the ground within 16 m of a house in a row or a tenement (up to seven floors, under 700 m2) that no building, street, sidewalk, park, field,
-- square or parking lot takes, at least 3 m across, with a building between it and every street; parted between the lots by a paved strip along each house's side lines, drawn 16 m out (the
-- fences' and paths' place). Whether a lot is planted is not known: by the hash of its place, 58 in 100 a lawn, 20 a bed, the rest paved; in the
-- boxes of offices, markets and lofts (OFFICE) 8 and 6. ESTIMATES all, no survey.
-- Variables: BOX (a predicate on lon, lat), OFFICE (likewise), DIR, INFRA
CREATE OR REPLACE TEMP TABLE yd_c AS SELECT *, 160.0::DOUBLE AS s FROM (
  SELECT b.id, b.gm, b.cm, b.ang, b.len, b.wid, CAST(floor(ST_X(b.cm) / 160) AS INTEGER) AS ix, CAST(floor(ST_Y(b.cm) / 160) AS INTEGER) AS iy
  FROM seeds b WHERE (${BOX}) AND morph IN ('attached_rowhouse', 'attached_rowhouse_ob', 'perimeter_block') AND area BETWEEN 25 AND 700 AND coalesce(floors, 3) <= 7);
CREATE OR REPLACE TEMP TABLE yd_cell AS SELECT DISTINCT ix + dx AS ix, iy + dy AS iy, ST_MakeEnvelope((ix + dx) * s, (iy + dy) * s, (ix + dx + 1) * s, (iy + dy + 1) * s) AS e
  FROM yd_c, (SELECT unnest([-1, 0, 1]) AS dx), (SELECT unnest([-1, 0, 1]) AS dy);
CREATE OR REPLACE TEMP TABLE yd_reach0 AS SELECT ST_Buffer(gm, 16, 2) AS g FROM yd_c;
CREATE OR REPLACE TEMP TABLE yd_reach AS SELECT c.ix, c.iy, ST_Intersection(ST_Union_Agg(r.g), any_value(c.e)) AS g FROM yd_cell c JOIN yd_reach0 r ON ST_Intersects(c.e, r.g) GROUP BY c.ix, c.iy;
CREATE OR REPLACE TEMP TABLE yd_not0 AS
  SELECT ST_Buffer(ST_MakeValid(loc(geometry)), 0.9, 1) AS g FROM read_parquet('${DIR}/buildings.parquet')
  UNION ALL SELECT ST_Buffer(g, CASE WHEN omt IN ('motorway', 'trunk', 'primary') THEN 17 WHEN omt = 'secondary' THEN 16 WHEN omt = 'tertiary' THEN 13 WHEN omt = 'minor' THEN 10.5 WHEN omt = 'service' THEN 3.5 ELSE 3 END, 2)
    FROM (SELECT gm0 AS g, omt FROM roads WHERE omt NOT IN ('transit', 'ferry') AND brunnel IS DISTINCT FROM 'tunnel')
  UNION ALL SELECT ST_Buffer(ST_MakeValid(loc(geometry)), 1, 1) FROM read_parquet('${DIR}/land_use.parquet')
    WHERE ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON') AND (subtype IN ('park', 'cemetery', 'pedestrian', 'recreation', 'education', 'medical') OR class IN ('garden', 'recreation_ground', 'playground', 'pitch', 'school', 'flowerbed', 'grass'))
  UNION ALL SELECT ST_Buffer(ST_MakeValid(loc(geometry)), 1, 1) FROM ${INFRA} WHERE class = 'parking' AND ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON')
  UNION ALL SELECT ST_MakeValid(loc(geometry)) FROM read_parquet('${DIR}/water.parquet') WHERE ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON');
CREATE OR REPLACE TEMP TABLE yd_not AS SELECT r.ix, r.iy, ST_Union_Agg(n.g) AS g FROM yd_reach r JOIN yd_not0 n ON ST_Intersects(r.g, n.g) GROUP BY r.ix, r.iy;
CREATE OR REPLACE TEMP TABLE yd_open AS SELECT r.ix, r.iy, ST_MakeValid(ST_Buffer(ST_MakeValid(ST_Buffer(CASE WHEN n.g IS NULL THEN r.g ELSE ST_Difference(r.g, n.g) END, -1.4, 1, 'CAP_FLAT', 'JOIN_MITRE', 3.0)), 1.4, 1, 'CAP_FLAT', 'JOIN_MITRE', 3.0)) AS g
  FROM yd_reach r LEFT JOIN yd_not n USING (ix, iy);
-- the lots' side lines, 16 m out at both ends
CREATE OR REPLACE TEMP TABLE yd_side AS
  SELECT ST_Buffer(ST_MakeLine(ST_Point(x + a * ux - o * uy, y + a * uy + o * ux), ST_Point(x + (a + 16 * sign(a)) * ux - o * uy, y + (a + 16 * sign(a)) * uy + o * ux)), 0.3, 1, 'CAP_FLAT', 'JOIN_MITRE', 2.0) AS g
    FROM (SELECT ST_X(cm) AS x, ST_Y(cm) AS y, cos(radians(ang)) AS ux, sin(radians(ang)) AS uy, unnest([len / 2, -len / 2]) AS a, wid / 2 AS w FROM yd_c WHERE len >= 1.2 * wid AND wid < 16),
      LATERAL (SELECT unnest([w, -w]) AS o);
-- the rear lines, across the lot: a ray from the middle of each end to the building behind
CREATE OR REPLACE TEMP TABLE yd_ray AS SELECT row_number() OVER (ORDER BY id, a) AS n, id, x, y, ux, uy, a, w, ST_Point(x + a * ux, y + a * uy) AS p, ST_MakeLine(ST_Point(x + (a + 0.5 * sign(a)) * ux, y + (a + 0.5 * sign(a)) * uy), ST_Point(x + (a + 40 * sign(a)) * ux, y + (a + 40 * sign(a)) * uy)) AS l
  FROM (SELECT id, ST_X(cm) AS x, ST_Y(cm) AS y, cos(radians(ang)) AS ux, sin(radians(ang)) AS uy, unnest([len / 2, -len / 2]) AS a, wid / 2 AS w FROM yd_c WHERE len >= 1.2 * wid AND wid < 16);
CREATE OR REPLACE TEMP TABLE yd_hit0 AS SELECT r.n, r.id, q.id AS qid, ST_Distance(r.p, ST_Intersection(r.l, q.gm)) AS d FROM yd_ray r JOIN (SELECT id, gm FROM b) q ON ST_Intersects(r.l, q.gm);   -- (the ids compared after: a second condition would keep DuckDB from its spatial join)
CREATE OR REPLACE TEMP TABLE yd_hit AS SELECT n, min(d) AS d FROM yd_hit0 WHERE qid <> id GROUP BY n;
INSERT INTO yd_side SELECT ST_Buffer(ST_MakeLine(ST_Point(x + (a + e) * ux - (w + 0.3) * uy, y + (a + e) * uy + (w + 0.3) * ux), ST_Point(x + (a + e) * ux + (w + 0.3) * uy, y + (a + e) * uy - (w + 0.3) * ux)), 0.3, 1, 'CAP_FLAT', 'JOIN_MITRE', 2.0)
  FROM (SELECT r.*, sign(a) * least(coalesce(h.d, 99) / 2, 15.4) AS e, h.d FROM yd_ray r LEFT JOIN yd_hit h USING (n)) WHERE coalesce(d, 99) >= 11;
CREATE OR REPLACE TEMP TABLE yd_cut AS SELECT r.ix, r.iy, ST_Union_Agg(n.g) AS g FROM yd_open r JOIN yd_side n ON ST_Intersects(r.g, n.g) GROUP BY r.ix, r.iy;
CREATE OR REPLACE TEMP TABLE yd_free0 AS SELECT r.ix, r.iy, unnest(ST_Dump(CASE WHEN n.g IS NULL THEN r.g ELSE ST_Difference(r.g, n.g) END)).geom AS g FROM yd_open r LEFT JOIN yd_cut n USING (ix, iy);
CREATE OR REPLACE TEMP TABLE yd_piece AS SELECT row_number() OVER (ORDER BY ix, iy, ST_XMin(g), ST_YMin(g), ST_Area(g)) AS n, g, ST_PointOnSurface(g) AS p FROM yd_free0 WHERE ST_GeometryType(g) = 'POLYGON' AND ST_Area(g) >= 18;
-- not on a street's side: no building between it and a street within 34 m
CREATE OR REPLACE TEMP TABLE yd_st AS SELECT gm0 AS g FROM roads WHERE omt IN ('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor') AND brunnel IS DISTINCT FROM 'tunnel';
CREATE OR REPLACE TEMP TABLE yd_see AS SELECT n, ST_ShortestLine(y.p, s.g) AS l FROM (SELECT n, p, ST_Buffer(p, 34, 2) AS e FROM yd_piece) y JOIN yd_st s ON ST_Intersects(y.e, s.g);
CREATE OR REPLACE TEMP TABLE yd_hid AS SELECT DISTINCT l.n, ST_AsText(l.l) AS k FROM yd_see l JOIN (SELECT gm FROM b) q ON ST_Intersects(l.l, q.gm);
CREATE OR REPLACE TEMP TABLE yd_free AS SELECT g FROM yd_piece WHERE n NOT IN (SELECT l.n FROM yd_see l LEFT JOIN yd_hid h ON h.n = l.n AND h.k = ST_AsText(l.l) WHERE h.n IS NULL);
CREATE OR REPLACE TEMP TABLE pk_yard AS
SELECT 'yard' AS id, CASE WHEN h < CASE WHEN off THEN 8 ELSE 58 END THEN 'l' ELSE 'b' END AS k, g AS geom FROM (
  SELECT g, h, (${OFFICE}) AS off FROM (
    SELECT ST_SimplifyPreserveTopology(g, 0.7) AS g, ${LON0} + ST_X(ST_Centroid(g)) / ${KX} AS lon, ${LAT0} + ST_Y(ST_Centroid(g)) / ${KY} AS lat,
      CAST(('0x' || substr(md5(CAST(CAST(round(ST_X(ST_Centroid(g))) AS INTEGER) AS VARCHAR) || ',' || CAST(CAST(round(ST_Y(ST_Centroid(g))) AS INTEGER) AS VARCHAR)), 1, 6)) AS INTEGER) % 100 AS h
    FROM yd_free))
WHERE h < CASE WHEN off THEN 14 ELSE 78 END;
CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM pk_yard) AS yards FROM counts;
