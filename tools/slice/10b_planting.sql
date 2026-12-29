-- Stage 10b (local; 2026-12-29, notes/A_ground.md, "Formal gardens"): what is planted in lines, written for the tiler (OUT/planting.ndjson; the archive's layer 'planting', at the max zoom only)
-- k 'h' a hedge: a line, or the outline of a broad one; h its height in dm: measured (tools/hedge_heights.py: Paris, Vienna), else the mapper's, else 1.2 m (the ordinary hedge's in both)
--   'r' a tree of a clipped row, cut with its neighbors to one long box: a point; h its height, w the box's width in dm, a the row's direction (tenths of a degree from east, counterclockwise). Only in the zones below, where IGN's and Vienna's orthophotos show rows cut to straight sides (everywhere
--       else a row's trees grow freely and are the survey's own): the mapped rows, and the lines through mapped single trees that stand 9 m apart at most. Heights: IGN's laser (MNH), the middle
--       of the row's; widths read off the orthophoto
--   's' a sports pitch: a point, its middle; s its sport (1 football, 2 tennis, 3 basketball and netball, 4 rugby, 5 hockey and handball, 6 volleyball, 7 American football, 8 baseball, 9 cricket, 0 any other or not told),
--       l and w its rectangle's sides in dm, a the long side's direction (tenths of a degree from east, counterclockwise). A pitch that is no rectangle (under 0.8 of the one round it) is left out
--   'z' a churchyard's or cemetery's ground
--   'l' a canal's lock: its line from the upper gate to the lower one
--   'n' a bench as mapped (2026-12-29): a point; a the direction one sits facing (tenths of a degree from east, counterclockwise): the mapper's, else to the nearest walk or street within 8 m; none: not told; s 1 without a back
-- Variables: DIR, OUT, PLANT (stage 02's planting, or none), HEDGES (the measured heights' files), KX, KY, LON0, LAT0
CREATE OR REPLACE TEMP TABLE pl_zone AS SELECT z, h, w, loc(ST_GeomFromText(wkt)) AS g FROM (VALUES
  ('tui_nw', 6.9, 5.5, 'POLYGON((2.322626 48.865202, 2.323376 48.866228, 2.324327 48.866228, 2.325365 48.865848, 2.325399 48.865544, 2.324904 48.865278, 2.324615 48.865297, 2.323116 48.865297, 2.322914 48.865108, 2.322626 48.865202))'),   -- the Tuileries: the Jeu de Paume's quarter
  ('tui_rivoli', 6.6, 5.5, 'POLYGON((2.325278 48.865867, 2.325365 48.865867, 2.329516 48.864538, 2.329458 48.864454, 2.325278 48.865761, 2.325278 48.865867))'),   -- the terrace along the Rue de Rivoli
  ('tui_sw', 6.9, 5.0, 'POLYGON((2.321790 48.864082, 2.322396 48.864918, 2.322684 48.864918, 2.322713 48.864576, 2.323549 48.863779, 2.323635 48.863684, 2.323416 48.863380, 2.323203 48.863703, 2.322367 48.864500, 2.322021 48.863987, 2.321790 48.864082))'),   -- the Orangerie's quarter
  ('tui_quai', 7.2, 5.5, 'POLYGON((2.321790 48.863949, 2.323635 48.863467, 2.325884 48.862772, 2.328478 48.861937, 2.328421 48.861842, 2.325768 48.862696, 2.323520 48.863342, 2.321790 48.863836, 2.321790 48.863949))'),   -- the terrace along the river
  ('lux_s', 11.0, 6.0, 'POLYGON((2.336396 48.845481, 2.337756 48.845481, 2.337699 48.844437, 2.336396 48.844437, 2.336396 48.845481))'),   -- the Luxembourg's southern alleys
  ('jdp_n', 10.0, 8.0, 'POLYGON((2.357150 48.842813, 2.363003 48.844291, 2.364658 48.844710, 2.364658 48.844458, 2.363003 48.844039, 2.357227 48.842565, 2.357150 48.842813))'),   -- the Jardin des Plantes' northern pair
  ('jdp_s', 10.0, 8.0, 'POLYGON((2.357035 48.842046, 2.357457 48.842298, 2.363003 48.843671, 2.364658 48.844064, 2.364658 48.843812, 2.363003 48.843423, 2.357150 48.841934, 2.357035 48.842046))'),   -- its southern pair
  ('bel', 5.9, 3.0, 'POLYGON((16.377200 48.197300, 16.380600 48.197300, 16.383800 48.191700, 16.379500 48.191400, 16.377200 48.197300))')   -- the Belvedere's rings of trees in the lower bosquets
) t(z, h, w, wkt);
CREATE OR REPLACE TEMP TABLE pl_in AS SELECT k, id, h, what, CASE WHEN k = 'r' AND ST_GeometryType(geometry) = 'POLYGON' THEN ST_ExteriorRing(loc(geometry)) ELSE loc(geometry) END AS g FROM ${PLANT};   -- (a closed row is a ring)
CREATE OR REPLACE TEMP TABLE pl_high AS SELECT id, max(h) AS h FROM read_csv('${HEDGES}', header = true, columns = {'id': 'VARCHAR', 'h': 'DOUBLE'}) GROUP BY id;
CREATE OR REPLACE TEMP TABLE pl_hedge AS SELECT i.id, coalesce(m.h, CASE WHEN i.h BETWEEN 0.2 AND 6 THEN i.h END, 1.2) AS h, i.g FROM pl_in i LEFT JOIN pl_high m ON m.id = i.id WHERE i.k = 'h';
-- the clipped rows: the mapped lines, then each zone's single trees strung together (its nearest, and the nearest on the other side of it)
CREATE OR REPLACE TEMP TABLE pl_row0 AS SELECT z.z, z.h, z.w, i.id, ST_Intersection(i.g, z.g) AS g FROM pl_in i JOIN pl_zone z ON i.k = 'r' AND ST_Intersects(i.g, z.g);
CREATE OR REPLACE TEMP TABLE pl_pt AS SELECT z.z, i.id, ST_X(i.g) AS x, ST_Y(i.g) AS y FROM pl_in i JOIN pl_zone z ON i.k = 't' AND ST_Intersects(i.g, z.g)
  WHERE z.z <> 'bel' AND NOT EXISTS (SELECT 1 FROM pl_row0 r WHERE r.z = z.z AND ST_DWithin(r.g, i.g, 2.5));
CREATE OR REPLACE TEMP TABLE pl_near AS SELECT a.z, a.id AS a, b.id AS b, a.x, a.y, b.x - a.x AS dx, b.y - a.y AS dy, sqrt((b.x - a.x) ** 2 + (b.y - a.y) ** 2) AS d
  FROM pl_pt a JOIN pl_pt b ON a.z = b.z AND a.id <> b.id AND abs(a.x - b.x) < 9 AND abs(a.y - b.y) < 9;
CREATE OR REPLACE TEMP TABLE pl_one AS SELECT * FROM pl_near WHERE d BETWEEN 1 AND 9 QUALIFY row_number() OVER (PARTITION BY a ORDER BY d, b) = 1;
CREATE OR REPLACE TEMP TABLE pl_two AS SELECT n.* FROM pl_near n JOIN pl_one o ON o.a = n.a WHERE n.d BETWEEN 1 AND 9 AND n.d < 1.7 * o.d AND n.dx * o.dx + n.dy * o.dy < -0.92 * n.d * o.d QUALIFY row_number() OVER (PARTITION BY n.a ORDER BY n.d, n.b) = 1;
CREATE OR REPLACE TEMP TABLE pl_link AS SELECT z, least(a, b) AS a, greatest(a, b) AS b, count(*) AS n FROM (SELECT z, a, b FROM pl_one UNION ALL SELECT z, a, b FROM pl_two) GROUP BY ALL;
CREATE OR REPLACE TEMP TABLE pl_line AS SELECT l.z, ST_MakeLine(ST_Point(p.x, p.y), ST_Point(q.x, q.y)) AS g, l.a FROM pl_link l JOIN pl_pt p ON p.id = l.a AND p.z = l.z JOIN pl_pt q ON q.id = l.b AND q.z = l.z WHERE l.n = 2;
CREATE OR REPLACE TEMP TABLE pl_row AS SELECT z, h, w, id, unnest(ST_Dump(g)).geom AS g FROM pl_row0
  UNION ALL SELECT m.z, z.h, z.w, m.id, unnest(ST_Dump(ST_LineMerge(m.g))).geom FROM (SELECT z, min(a) AS id, ST_Collect(list(g ORDER BY a, ST_XMin(g), ST_YMin(g))) AS g FROM pl_line GROUP BY z) m JOIN pl_zone z ON z.z = m.z;
-- (each straight run of a row its trees, one a box's width nearly, so that their crowns touch; placed here, not in the page, so that two tiles agree)
CREATE OR REPLACE TEMP TABLE pl_run AS SELECT id, h, w, i, ST_PointN(g, i) AS p, ST_PointN(g, i + 1) AS q, ST_Distance(ST_PointN(g, i), ST_PointN(g, i + 1)) AS len FROM
  (SELECT id, h, w, g, CAST(unnest(generate_series(1, ST_NPoints(g) - 1)) AS INTEGER) AS i FROM (SELECT id, h, w, ST_Simplify(g, 0.6) AS g FROM pl_row WHERE ST_GeometryType(g) = 'LINESTRING' AND ST_Length(g) >= 8));
CREATE OR REPLACE TEMP TABLE pl_tree AS SELECT id, h, w, round((degrees(atan2(ST_Y(q) - ST_Y(p), ST_X(q) - ST_X(p))) + 360) % 180, 1) AS a, ST_Point(ST_X(p) + (ST_X(q) - ST_X(p)) * (j + 0.5) / n, ST_Y(p) + (ST_Y(q) - ST_Y(p)) * (j + 0.5) / n) AS g FROM
  (SELECT *, unnest(generate_series(0, n - 1)) AS j FROM (SELECT *, CAST(greatest(1, round(len / (0.94 * w))) AS INTEGER) AS n FROM pl_run WHERE len > 1));
-- the pitches: the rectangle round each (stage 10's pitches, wherever the map has one)
CREATE OR REPLACE TEMP TABLE pl_box AS SELECT l.id, l.m2, ST_MinimumRotatedRectangle(l.g) AS r, i.what FROM (SELECT * FROM pk_lu WHERE class = 'pitch' AND m2 >= 100) l LEFT JOIN (SELECT id, any_value(what) AS what FROM pl_in WHERE k = 's' GROUP BY id) i ON i.id = l.id;
CREATE OR REPLACE TEMP TABLE pl_side AS SELECT id, what, m2, r, ST_PointN(ST_ExteriorRing(r), 1) AS a, ST_PointN(ST_ExteriorRing(r), 2) AS b, ST_PointN(ST_ExteriorRing(r), 3) AS c FROM pl_box WHERE ST_GeometryType(r) = 'POLYGON';
CREATE OR REPLACE TEMP TABLE pl_pitch AS SELECT id, what, ST_Centroid(r) AS g, greatest(ab, bc) AS l, least(ab, bc) AS w, round((degrees(CASE WHEN ab >= bc THEN atan2(ST_Y(b) - ST_Y(a), ST_X(b) - ST_X(a)) ELSE atan2(ST_Y(c) - ST_Y(b), ST_X(c) - ST_X(b)) END) + 360) % 180, 1) AS a
  FROM (SELECT *, ST_Distance(a, b) AS ab, ST_Distance(b, c) AS bc FROM pl_side) WHERE m2 >= 0.8 * ab * bc AND least(ab, bc) >= 6;
CREATE OR REPLACE TEMP TABLE pl_out AS
SELECT 'h' AS k, CAST(round(h * 10) AS INTEGER) AS h, NULL::INTEGER AS w, NULL::INTEGER AS s, NULL::INTEGER AS l, NULL::DOUBLE AS a, id, ST_SimplifyPreserveTopology(g, 0.15) AS g FROM pl_hedge
UNION ALL SELECT 'r', CAST(round(h * 10) AS INTEGER), CAST(round(w * 10) AS INTEGER), NULL, NULL, a, id, g FROM pl_tree
UNION ALL SELECT 's', NULL, CAST(round(w * 10) AS INTEGER), CASE WHEN what LIKE 'soccer%' OR what LIKE 'basketball;soccer%' AND l > 60 THEN 1 WHEN what LIKE 'tennis%' OR what LIKE 'padel%' THEN 2 WHEN what LIKE '%basketball%' OR what LIKE '%netball%' THEN 3 WHEN what LIKE 'rugby%' THEN 4
    WHEN what LIKE '%hockey%' OR what LIKE '%handball%' THEN 5 WHEN what LIKE '%volleyball%' THEN 6 WHEN what LIKE 'american_football%' THEN 7 WHEN what LIKE 'baseball%' OR what LIKE 'softball%' THEN 8 WHEN what LIKE 'cricket%' THEN 9 ELSE 0 END,
  CAST(round(l * 10) AS INTEGER), a, id, g FROM pl_pitch
UNION ALL SELECT 'z', NULL, NULL, NULL, NULL, NULL, id, geom FROM (SELECT id, unnest(ST_Dump(ST_SimplifyPreserveTopology(g, 0.8))).geom AS geom FROM (SELECT id, ST_MakeValid(g) AS g FROM pl_in WHERE k = 'c')) WHERE ST_GeometryType(geom) = 'POLYGON' AND ST_Area(geom) >= 200;
INSERT INTO pl_out (k, id, g) SELECT 'l', id, g FROM pl_in WHERE k = 'l';
CREATE OR REPLACE TEMP TABLE pl_bw AS SELECT id, loc(geometry) AS g FROM read_parquet('${DIR}/segments.parquet') WHERE subtype = 'road' AND coalesce(subclass, '') <> 'crosswalk' AND ST_GeometryType(geometry) = 'LINESTRING';
CREATE OR REPLACE TEMP TABLE pl_bn AS SELECT b.id, ST_X(b.g) AS x, ST_Y(b.g) AS y, ST_EndPoint(ST_ShortestLine(b.g, w.g)) AS p FROM pl_in b JOIN pl_bw w ON b.k = 'n' AND ST_DWithin(b.g, w.g, 8) WHERE ST_Distance(b.g, w.g) > 0.3
  QUALIFY row_number() OVER (PARTITION BY b.id ORDER BY round(ST_Distance(b.g, w.g), 2), w.id) = 1;
INSERT INTO pl_out (k, id, s, a, g) SELECT 'n', b.id, CASE WHEN b.what = 'no' THEN 1 END, round(((CASE WHEN b.h BETWEEN 0 AND 360 THEN 90 - b.h ELSE degrees(atan2(ST_Y(n.p) - n.y, ST_X(n.p) - n.x)) END) + 720) % 360, 0), b.g
  FROM pl_in b LEFT JOIN pl_bn n ON n.id = b.id WHERE b.k = 'n';
-- (each in the archive its middle is in: the extracts of two that lie side by side overlap, and a hedge would stand twice)
DELETE FROM pl_out WHERE NOT ST_Intersects(ST_Centroid(ST_Envelope(g)), (SELECT loc(geom) FROM read_parquet('${DIR}/area.parquet')));
COPY (
  SELECT k, h, w, s, l, a, ST_AsGeoJSON(ST_ReducePrecision(unloc(g), 0.0000005)) AS geom FROM pl_out
  ORDER BY k, id, round(ST_XMin(g), 1), round(ST_YMin(g), 1), round(ST_XMax(g), 1), round(ST_YMax(g), 1)
) TO '${OUT}/planting.ndjson' (FORMAT json);
CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM pl_out WHERE k = 'h') AS hedges, (SELECT count(*) FROM pl_out WHERE k = 'r') AS clipped_trees, (SELECT count(*) FROM pl_out WHERE k = 's') AS pitch_boxes, (SELECT count(*) FROM pl_out WHERE k = 'z') AS cemeteries, (SELECT count(*) FROM pl_out WHERE k = 'l') AS locks, (SELECT count(*) FROM pl_out WHERE k = 'n') AS benches FROM counts;
