-- Stage 10 (local; 2026-12-23, notes/A_parks.md): the ground inside the parks, written for the tiler (OUT/ground.ndjson), at
-- the max zoom only. Hosts: parks, gardens of 400 m2 and more, cemeteries, recreation grounds, zoos and theme parks, and
-- the national parks and nature reserves under 0.5 km2 (Washington's squares are national parks; Rock Creek's trails stay out).
-- k 'w' (lines): the walks inside a host, c 1 a path, 2 a footway, 3 a cycleway, 4 steps; no sidewalk nor crossing, none
--   of stage 05's kept lines (footbridges, pedestrian streets), nothing on a street or its sidewalk (the near detail makes
--   those), none on a square's paving (the lines there only route) but across its lawns; stubs under 10 m left out.
-- k 'l' the lawns (grass) that lie in a host or a square, 'b' the flower beds (a small garden inside a park too), 'y' the
--   playgrounds, 't' the pitches, 'c' those under 1,200 m2 (a tennis, a basketball court); k 'g' the gravel: a host whose lawns are mapped one by one, so that the walks are what is
--   left between them (40% lawn at least, the walks off it, 9 m of ground a meter of walk at most): the host's outline less
--   its water goes under the lawns, and no line inside it.
-- Overture's land use has no pitch's sport nor a walk's surface in our extract: the page draws them by size and region.
-- Variables: DIR, OUT, KX, KY, LON0, LAT0
CREATE OR REPLACE MACRO unloc(g) AS ST_Affine(g, 1 / ${KX}, 0, 0, 1 / ${KY}, ${LON0}, ${LAT0});
CREATE OR REPLACE TEMP TABLE pk_lu AS
SELECT id, subtype, class, ST_MakeValid(loc(geometry)) AS g, ST_Area(ST_MakeValid(loc(geometry))) AS m2
FROM read_parquet('${DIR}/land_use.parquet')
WHERE (subtype IN ('park', 'cemetery', 'pedestrian') OR class IN ('garden', 'recreation_ground', 'zoo', 'theme_park', 'national_park', 'nature_reserve', 'grass', 'flowerbed', 'playground', 'pitch'))
  AND ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON')
  -- (2026-12-29: the Belvedere reaches into the inner city's archive too, which has none of its lawns: that one's walks and grass lay over the other's gravel. The archive its middle is in draws it)
  AND NOT (coalesce(name, '') IN ('Belvedere', 'Belvederegarten') AND NOT ST_Intersects(ST_Centroid(geometry), (SELECT geom FROM read_parquet('${DIR}/area.parquet'))));
-- (2026-12-29, Seoul: pk_own, the palaces' grounds and courts the map does not outline, tools/seoul_register.py; empty elsewhere)
INSERT INTO pk_lu SELECT 'own' || n, 'park', 'park', g, ST_Area(g) FROM pk_own WHERE k = 'h';
CREATE OR REPLACE TEMP TABLE pk_host AS
SELECT id, g, m2, subtype = 'protected' AS wild FROM pk_lu
WHERE subtype IN ('park', 'cemetery') OR class IN ('recreation_ground', 'zoo', 'theme_park') OR (class = 'garden' AND m2 >= 400)
  OR (class IN ('national_park', 'nature_reserve') AND m2 < 500000);
CREATE OR REPLACE TEMP TABLE pk_sq AS SELECT id, g FROM pk_lu WHERE subtype = 'pedestrian';
-- (2026-12-29, notes/A_ground.md, "Third batch": and the grass along a town's named streets, 40 m2 to 4,000, 13 m from one's middle at most: a promenade's strips under its trees, a boulevard's green. Unter den Linden's stood as bare paving)
CREATE OR REPLACE TEMP TABLE pk_st AS SELECT loc(geometry) AS g FROM read_parquet('${DIR}/segments.parquet') WHERE class IN ('trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street', 'pedestrian') AND name IS NOT NULL;
CREATE OR REPLACE TEMP TABLE pk_verge AS SELECT DISTINCT l.id FROM pk_lu l JOIN pk_st s ON l.class = 'grass' AND l.m2 BETWEEN 40 AND 4000 AND ST_DWithin(l.g, s.g, 13);
-- the areas: lawns only in a host, on a square or along a street; what stands in the water cut from them
CREATE OR REPLACE TEMP TABLE pk_wat AS SELECT ST_MakeValid(loc(geometry)) AS g FROM read_parquet('${DIR}/water.parquet')
  WHERE ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON') AND NOT regexp_matches(coalesce(name, ''), '^Voûte ');
CREATE OR REPLACE TEMP TABLE pk_area0 AS
SELECT l.id, CASE WHEN l.class = 'grass' THEN 'l' WHEN l.class = 'playground' THEN 'y' WHEN l.class = 'pitch' THEN (CASE WHEN l.m2 < 1200 THEN 'c' ELSE 't' END) ELSE 'b' END AS k, l.g, l.m2
FROM pk_lu l
WHERE (l.class = 'flowerbed' AND l.m2 >= 12) OR (l.class = 'playground' AND l.m2 >= 50) OR (l.class = 'pitch' AND l.m2 >= 100)
  OR (l.class = 'grass' AND l.m2 >= 60 AND EXISTS (SELECT 1 FROM (SELECT g FROM pk_host UNION ALL SELECT g FROM pk_sq) h WHERE ST_Contains(h.g, ST_PointOnSurface(l.g))))
  OR l.id IN (SELECT id FROM pk_verge)
  OR (l.class = 'garden' AND l.m2 BETWEEN 12 AND 1000 AND EXISTS (SELECT 1 FROM pk_host h WHERE h.id <> l.id AND h.m2 > 4 * l.m2 AND ST_Contains(h.g, ST_PointOnSurface(l.g))));
CREATE OR REPLACE TEMP TABLE pk_wet AS SELECT a.id, ST_Union_Agg(w.g) AS w FROM (SELECT id, g FROM pk_area0 UNION ALL SELECT id, g FROM pk_host) a JOIN pk_wat w ON ST_Intersects(a.g, w.g) GROUP BY a.id;
CREATE OR REPLACE TEMP TABLE pk_area AS
SELECT a.id, a.k, a.m2, CASE WHEN w.w IS NULL THEN a.g ELSE ST_Difference(a.g, w.w) END AS g FROM pk_area0 a LEFT JOIN pk_wet w ON w.id = a.id;
-- the walks: what is inside a host or on a square's lawn; the streets' ground cut away (a half width and the sidewalk)
CREATE OR REPLACE TEMP TABLE pk_w0 AS
SELECT s.id, s.class, loc(s.geometry) AS g FROM read_parquet('${DIR}/segments.parquet') s
WHERE s.class IN ('footway', 'path', 'cycleway', 'steps') AND s.subclass IS NULL AND ST_GeometryType(s.geometry) = 'LINESTRING'
  AND s.id NOT IN (SELECT id FROM roads);
CREATE OR REPLACE TEMP TABLE pk_in AS
SELECT w.id, any_value(w.class) AS class, ST_Union_Agg(ST_Intersection(w.g, h.g)) AS g
FROM pk_w0 w JOIN (SELECT id, g, wild FROM pk_host UNION ALL SELECT l.id, l.g, false FROM pk_area l WHERE l.k = 'l') h ON ST_Intersects(w.g, h.g)
WHERE NOT (h.wild AND w.class NOT IN ('footway', 'steps')) GROUP BY w.id;
-- (on a square's paving: out, but its lawns')
CREATE OR REPLACE TEMP TABLE pk_pave AS
SELECT q.id, ST_Difference(q.g, coalesce(l.g, ST_GeomFromText('POLYGON EMPTY'))) AS g
FROM pk_sq q LEFT JOIN (SELECT q.id, ST_Union_Agg(l.g) AS g FROM pk_sq q JOIN pk_area l ON l.k = 'l' AND ST_Intersects(q.g, l.g) GROUP BY q.id) l ON l.id = q.id;
CREATE OR REPLACE TEMP TABLE pk_clear AS
SELECT i.id, ST_Union_Agg(c.b) AS b FROM pk_in i JOIN (
    SELECT ST_Buffer(loc(g), CASE omt WHEN 'motorway' THEN 11 WHEN 'trunk' THEN 11 WHEN 'primary' THEN 10 WHEN 'secondary' THEN 8.5 WHEN 'tertiary' THEN 7.5
      WHEN 'minor' THEN 6.5 WHEN 'path' THEN 2.5 ELSE 2.5 END, 2) AS b
    FROM roads WHERE omt NOT IN ('rail', 'transit', 'ferry') AND brunnel IS NULL
    UNION ALL SELECT g FROM pk_pave) c ON ST_Intersects(i.g, c.b) GROUP BY i.id;
CREATE OR REPLACE TEMP TABLE pk_cut AS
SELECT i.id, i.class, CASE WHEN c.b IS NULL THEN i.g ELSE ST_Difference(i.g, c.b) END AS g FROM pk_in i LEFT JOIN pk_clear c ON c.id = i.id;
CREATE OR REPLACE TEMP TABLE pk_ln AS
SELECT id, class, d.geom AS g, row_number() OVER (ORDER BY id, ST_XMin(d.geom), ST_YMin(d.geom), ST_Length(d.geom)) AS n
FROM (SELECT id, class, unnest(ST_Dump(g)) AS d FROM pk_cut WHERE NOT ST_IsEmpty(g)) WHERE ST_GeometryType(d.geom) = 'LINESTRING' AND ST_Length(d.geom) > 0.5;
-- the hosts whose lawns leave their walks between them: the gravel
CREATE OR REPLACE TEMP TABLE pk_hl AS SELECT h.id, sum(ST_Area(ST_Intersection(h.g, a.g))) AS a, ST_Union_Agg(a.g) AS u
  FROM pk_host h JOIN pk_area a ON ST_Intersects(h.g, a.g) AND a.id <> h.id GROUP BY h.id;
CREATE OR REPLACE TEMP TABLE pk_hw AS SELECT h.id, sum(ST_Length(ST_Intersection(l.g, h.g))) AS len, sum(ST_Length(ST_Intersection(ST_Intersection(l.g, h.g), x.u))) AS onlawn
  FROM pk_host h JOIN pk_hl x ON x.id = h.id JOIN pk_ln l ON ST_Intersects(l.g, h.g) GROUP BY h.id;
CREATE OR REPLACE TEMP TABLE pk_gr AS
SELECT h.id, CASE WHEN w.w IS NULL THEN h.g ELSE ST_Difference(h.g, w.w) END AS g FROM pk_host h JOIN pk_hl x ON x.id = h.id JOIN pk_hw y ON y.id = h.id LEFT JOIN pk_wet w ON w.id = h.id
WHERE h.m2 < 500000 AND (x.a >= 0.4 * h.m2 AND y.onlawn <= 0.2 * y.len AND h.m2 - x.a <= 9 * y.len
  -- (2026-12-29: and the formal gardens whose groves stand on gravel, with under two fifths of them lawn; read off IGN's orthophoto, 2026-12-29. Their neighbors, the Champ de Mars, the Jardin des Plantes, the Champs-Elysees' squares, are lawn between walks)
  OR h.id IN (SELECT id FROM read_parquet('${DIR}/land_use.parquet') WHERE name IN ('Jardin des Tuileries', 'Jardin du Luxembourg', 'Petit Luxembourg', 'Jardin des Grands-Explorateurs Marco Polo et Robert Cavelier-de-la-Salle')
  -- (and Vienna's Belvedere, 2026-12-29, off the city's orthophoto: its parterres and bosquets stand in gravel. The Schwarzenberg garden and the botanical garden beside it are lawn; the Augarten, outside every region, too)
    OR (name = 'Belvederegarten' AND class = 'garden')));
INSERT INTO pk_gr SELECT 'own' || n, g FROM pk_own WHERE k = 'g';
CREATE OR REPLACE TEMP TABLE pk_gone AS SELECT DISTINCT l.n FROM pk_ln l JOIN pk_gr g ON ST_Intersects(l.g, g.g) WHERE ST_Length(ST_Intersection(l.g, g.g)) > 0.7 * ST_Length(l.g);
DELETE FROM pk_ln WHERE n IN (SELECT n FROM pk_gone);
-- the parks whose grass nobody mapped (under a tenth of them has a lawn, a bed or a field): their own ground is the lawn, less what is mapped on it, the water, a square's
-- paving (2026-12-23; not the national parks, a wood as often as a lawn, nor what is over 1 km2)
-- (2026-12-24: nor a "park" over half of which is a square's paving, New York's Pershing Square at the foot of the 42nd Street viaduct: what the paving leaves is sidewalk and roadway, no lawn)
CREATE OR REPLACE TEMP TABLE pk_paved AS SELECT h.id FROM pk_host h JOIN pk_sq q ON ST_Intersects(h.g, q.g) WHERE h.id NOT IN (SELECT x.id FROM pk_hl x JOIN pk_host y ON y.id = x.id WHERE x.a >= 0.1 * y.m2) GROUP BY h.id, h.m2 HAVING ST_Area(ST_Union_Agg(ST_Intersection(h.g, q.g))) > 0.5 * h.m2;
CREATE OR REPLACE TEMP TABLE pk_bare AS SELECT h.id, h.g FROM pk_host h LEFT JOIN pk_hl x ON x.id = h.id
WHERE NOT h.wild AND h.m2 BETWEEN 400 AND 1000000 AND coalesce(x.a, 0) < 0.1 * h.m2 AND h.id NOT IN (SELECT id FROM pk_gr) AND h.id NOT IN (SELECT id FROM pk_paved);
CREATE OR REPLACE TEMP TABLE pk_bcut AS SELECT b.id, ST_Union_Agg(c.g) AS g FROM pk_bare b JOIN (SELECT g FROM pk_area UNION ALL SELECT g FROM pk_wat UNION ALL SELECT g FROM pk_sq UNION ALL SELECT g FROM pk_gr) c   -- (pk_gr, 2026-12-29: a gravel garden inside a park, the Belvedere's)
  ON ST_Intersects(b.g, c.g) GROUP BY b.id;
CREATE OR REPLACE TEMP TABLE pk_self AS SELECT b.id, CASE WHEN c.g IS NULL THEN b.g ELSE ST_Difference(b.g, c.g) END AS g FROM pk_bare b LEFT JOIN pk_bcut c ON c.id = b.id;
-- k 'r' the rest (2026-12-23, notes/A_london.md): a park with only some of its grass mapped (under 60% of it a lawn, a bed or a field; the 1 km2 and more that pk_bare leaves too) showed
-- its lawns beside a paler green. Its whole ground less the water, the squares' paving and the gravel gardens goes under everything mapped. Only for the regions that ask for it
-- (slice_region.js `parkRest`: where the walks are paved, so what is left is grass; in Paris and Vienna it is gravel under trees): the tiler leaves it out elsewhere, not a byte changes
CREATE OR REPLACE TEMP TABLE pk_rest AS SELECT h.id, h.g FROM pk_host h LEFT JOIN pk_hl x ON x.id = h.id
WHERE NOT h.wild AND h.m2 >= 400 AND coalesce(x.a, 0) < 0.6 * h.m2 AND h.id NOT IN (SELECT id FROM pk_gr UNION ALL SELECT id FROM pk_bare UNION ALL SELECT id FROM pk_paved);
CREATE OR REPLACE TEMP TABLE pk_rcut AS SELECT b.id, ST_Union_Agg(c.g) AS g FROM pk_rest b JOIN (SELECT g FROM pk_wat UNION ALL SELECT g FROM pk_sq UNION ALL SELECT g FROM pk_gr) c
  ON ST_Intersects(b.g, c.g) GROUP BY b.id;
CREATE OR REPLACE TEMP TABLE pk_restg AS SELECT b.id, CASE WHEN c.g IS NULL THEN b.g ELSE ST_Difference(b.g, c.g) END AS g FROM pk_rest b LEFT JOIN pk_rcut c ON c.id = b.id;
-- the stubs: a piece under 10 m with a loose end
CREATE OR REPLACE TEMP TABLE pk_end AS SELECT n, round(ST_X(p), 1) AS x, round(ST_Y(p), 1) AS y FROM (SELECT n, ST_StartPoint(g) AS p FROM pk_ln UNION ALL SELECT n, ST_EndPoint(g) FROM pk_ln);
CREATE OR REPLACE TEMP TABLE pk_loose AS SELECT n FROM pk_end e JOIN (SELECT x, y FROM pk_end GROUP BY x, y HAVING count(*) = 1) o ON o.x = e.x AND o.y = e.y;
DELETE FROM pk_ln WHERE ST_Length(g) < 10 AND n IN (SELECT n FROM pk_loose);

CREATE OR REPLACE TEMP TABLE pk_out AS
SELECT 'w' AS k, CASE class WHEN 'path' THEN 1 WHEN 'footway' THEN 2 WHEN 'cycleway' THEN 3 ELSE 4 END AS c, id, ST_Simplify(g, 0.4) AS g FROM pk_ln
UNION ALL SELECT k, NULL, id, geom FROM (SELECT k, id, unnest(ST_Dump(ST_SimplifyPreserveTopology(g, 0.5))).geom AS geom FROM pk_area) WHERE ST_GeometryType(geom) = 'POLYGON' AND ST_Area(geom) >= 12
UNION ALL SELECT 'l', NULL, id, geom FROM (SELECT id, unnest(ST_Dump(ST_SimplifyPreserveTopology(g, 1))).geom AS geom FROM pk_self) WHERE ST_GeometryType(geom) = 'POLYGON' AND ST_Area(geom) >= 100
UNION ALL SELECT 'r', NULL, id, geom FROM (SELECT id, unnest(ST_Dump(ST_SimplifyPreserveTopology(g, 1))).geom AS geom FROM pk_restg) WHERE ST_GeometryType(geom) = 'POLYGON' AND ST_Area(geom) >= 100
UNION ALL SELECT 'g', NULL, id, geom FROM (SELECT id, unnest(ST_Dump(ST_SimplifyPreserveTopology(g, 0.5))).geom AS geom FROM pk_gr) WHERE ST_GeometryType(geom) = 'POLYGON' AND ST_Area(geom) >= 100
UNION ALL SELECT k, 9, id, geom FROM pk_yard WHERE ST_GeometryType(geom) = 'POLYGON';   -- (2026-12-23: stage 09b, New York's yards; empty elsewhere)
COPY (
  SELECT k, c, ST_AsGeoJSON(ST_ReducePrecision(unloc(g), 0.000001)) AS geom FROM pk_out
  ORDER BY k, id, round(ST_XMin(g), 1), round(ST_YMin(g), 1), round(ST_XMax(g), 1), round(ST_YMax(g), 1)
) TO '${OUT}/ground.ndjson' (FORMAT json);
CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM pk_out WHERE k = 'w') AS park_walks, (SELECT round(sum(ST_Length(g)) / 1000, 1) FROM pk_out WHERE k = 'w') AS park_walk_km,
  (SELECT count(*) FROM pk_out WHERE k = 'l') AS park_lawns, (SELECT count(*) FROM pk_out WHERE k = 'b') AS park_beds, (SELECT count(*) FROM pk_out WHERE k = 'y') AS park_playgrounds,
  (SELECT count(*) FROM pk_out WHERE k IN ('t', 'c')) AS park_pitches, (SELECT count(*) FROM pk_out WHERE k = 'g') AS park_gravel,
  (SELECT count(*) FROM pk_out WHERE k = 'r') AS park_rest FROM counts;
