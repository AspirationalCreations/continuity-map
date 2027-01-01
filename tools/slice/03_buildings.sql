-- Stage 3 (local): the buildings measured. Geometry in local meters (gm): an equirectangular projection about the
-- area's middle (KX, KY meters a degree of longitude and latitude there; an error under 0.5% across an area). A
-- building belongs to the area when its centroid is inside (no building in two areas). Per building: the footprint's
-- area (m2), the centroid (lon, lat: the game's id is the level-23 quadkey of it), the orientation of the minimum
-- rotated rectangle's long side (0-180 degrees from east), the floors (num_floors, else height / 3.2 m), whether it
-- shares a wall (touch: another footprint within 0.5 m), the built density about it and whether a point of interest
-- inside makes it protected (a school, a hospital, a house of worship, a government office, a monument, a theater, an
-- embassy). Its map attributes ride along for the landmarks (roof shape, colors, materials: notes/A_landmarks.md).
-- Variables: DIR (loc() from 00_common.sql)
CREATE OR REPLACE TEMP TABLE a AS SELECT geom FROM read_parquet('${DIR}/area.parquet');


-- (2026-12-25) a shape a machine found on aerial pictures whose middle lies in a mapped park, square, lawn or playground is left out: of ten looked at in Paris nine were empty ground or a tent
-- (Notre-Dame's restoration site stood as eleven houses). Gardens and cemeteries stay: in Berlin's private gardens three of four were there (sheds, a greenhouse).
-- Not in the areas the page carries itself (PINNED): homes in saves stand on their seeds.
CREATE OR REPLACE TEMP TABLE open_land AS
SELECT ST_MakeValid(geometry) AS g FROM read_parquet('${DIR}/land_use.parquet')
WHERE class IN ('park', 'grass', 'plaza', 'pedestrian', 'playground') AND ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON');
CREATE OR REPLACE TEMP TABLE machine AS
SELECT id, ST_Centroid(geometry) AS p FROM read_parquet('${DIR}/buildings.parquet') WHERE NOT ${PINNED} AND (src LIKE 'Microsoft%' OR src LIKE 'Google%');
CREATE OR REPLACE TEMP TABLE phantom AS SELECT DISTINCT m.id FROM machine m JOIN open_land o ON ST_Contains(o.g, m.p);

-- (2026-12-29) walls and roofs measured building by building (slice_build.py MEASURED: Canada, tools/ca_heights.py) over the map's own; none elsewhere: MEAS is empty and nothing changes
CREATE OR REPLACE TABLE b AS
WITH r AS (
  SELECT id, name, subtype, coalesce(class, v.cls) AS class, coalesce(ms.wall / 10.0, height, v.h) AS height, CASE WHEN ms.wall IS NULL THEN coalesce(num_floors, v.fl) WHEN num_floors > 0 AND ms.wall / 10.0 / num_floors BETWEEN 2.6 AND 5 THEN num_floors ELSE greatest(1, round(${MEAS_FLOORS}))::INTEGER END AS num_floors, coalesce(roof_shape, v.rsh, CASE ms.shape WHEN 'g' THEN 'gabled' WHEN 'f' THEN 'flat' END, sn.shape) AS roof_shape, coalesce(roof_color, CASE WHEN roof_material IS NULL AND (roof_shape IS NULL OR roof_shape = sn.shape) THEN sn.color END) AS roof_color, coalesce(roof_material, CASE WHEN roof_color IS NULL AND (roof_shape IS NULL OR roof_shape = sn.shape) THEN sn.mat END) AS roof_material, coalesce(CASE WHEN ms.shape = 'g' THEN ms.roof / 10.0 END, CASE WHEN roof_shape IS NULL THEN coalesce(roof_height, v.rh) ELSE roof_height END) AS roof_height, facade_color, facade_material,
         coalesce(has_parts, false) AS has_parts, src, lic, geometry AS g, loc(geometry) AS gm
  FROM read_parquet('${DIR}/buildings.parquet')
  LEFT JOIN ${HEIGHTS} v ON v.vid = id[1:11]   -- (2026-12-29, Japan: a survey's heights, floors and uses where the map gives none: tools/plateau.py)
  LEFT JOIN ${MEAS} ms ON ms.id8 = left(id, 8)   -- (2026-12-29, Canada: walls and roofs measured off a surface model: notes/A_canada.md)
  LEFT JOIN ${SEEN} sn ON sn.id8 = left(id, 8)   -- (2026-12-31, Istanbul: each roof's kind and color read off NASA's photographs from the ISS: tools/iss_photo.py)
  WHERE NOT coalesce(is_underground, false) AND ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON')
    AND id NOT IN (SELECT id FROM phantom)
), m AS (
  SELECT r.*, ST_Area(gm) AS area, ST_Centroid(g) AS c, ST_Centroid(gm) AS cm, ST_MinimumRotatedRectangle(gm) AS mrr,
         CASE WHEN ST_GeometryType(g) = 'POLYGON' THEN ST_NumInteriorRings(g) ELSE 0 END AS holes
  FROM r
)
SELECT m.* EXCLUDE (c, mrr), ST_X(c) AS lon, ST_Y(c) AS lat,
       CASE WHEN ST_GeometryType(mrr) = 'POLYGON' THEN ST_ExteriorRing(mrr) END AS mr
FROM m WHERE ST_Contains((SELECT geom FROM a), c);

-- the long side of the rectangle: its angle and the two sides' lengths
CREATE OR REPLACE TABLE b AS
WITH p AS (
  SELECT * EXCLUDE (mr),
    ST_X(ST_PointN(mr, 2)) - ST_X(ST_PointN(mr, 1)) AS ux, ST_Y(ST_PointN(mr, 2)) - ST_Y(ST_PointN(mr, 1)) AS uy,
    ST_X(ST_PointN(mr, 3)) - ST_X(ST_PointN(mr, 2)) AS vx, ST_Y(ST_PointN(mr, 3)) - ST_Y(ST_PointN(mr, 2)) AS vy
  FROM b
)
SELECT * EXCLUDE (ux, uy, vx, vy),
  coalesce(CASE WHEN sqrt(ux * ux + uy * uy) >= sqrt(vx * vx + vy * vy) THEN (degrees(atan2(uy, ux)) + 360) % 180 ELSE (degrees(atan2(vy, vx)) + 360) % 180 END, 0) AS ang,
  coalesce(greatest(sqrt(ux * ux + uy * uy), sqrt(vx * vx + vy * vy)), 0) AS len, coalesce(least(sqrt(ux * ux + uy * uy), sqrt(vx * vx + vy * vy)), 0) AS wid,
  coalesce(num_floors, CASE WHEN height > 0 THEN greatest(1, round(height / 3.2)) END) AS floors
FROM p;

-- points of interest that make a building protected (or say what it is)
CREATE OR REPLACE TABLE poi AS
SELECT id, name, cat, loc(geometry) AS pm,
  CASE
    WHEN cat SIMILAR TO '.*(place_of_worship|religious_organization)' THEN 'worship'
    WHEN cat IN ('elementary_school', 'high_school', 'middle_school', 'preschool', 'place_of_learning', 'college_university', 'school_district_office') THEN 'school'
    WHEN cat SIMILAR TO '(general_|specialty_)?hospital' THEN 'hospital'
    WHEN cat IN ('government_office', 'government_department', 'community_and_government', 'courthouse', 'police_station', 'fire_station', 'library', 'post_office') THEN 'civic'
    WHEN cat IN ('military_site') THEN 'military'
    WHEN cat IN ('monument', 'museum', 'castle', 'palace', 'religious_landmark', 'landmark_and_historical_building') THEN 'historic'
    WHEN cat IN ('theatre_venue', 'theatre', 'performing_arts_theater', 'opera_and_ballet', 'concert_hall', 'music_venue_concert_hall', 'embassy', 'town_hall', 'city_hall', 'stock_exchange') THEN 'culture'
    WHEN cat IN ('historic_site') THEN 'historic_site'
  END AS role
FROM read_parquet('${DIR}/places.parquet') WHERE confidence >= 0.5;
DELETE FROM poi WHERE role IS NULL;

CREATE OR REPLACE TABLE broles AS
SELECT b.id, min(p.role) AS role, (array_agg(p.name ORDER BY p.role, p.name, p.id))[1] AS pname   -- (0.8.3: the role's own place, first by name: the same on every machine; any_value was not)
FROM b JOIN poi p ON ST_Contains(b.gm, p.pm) GROUP BY b.id;

-- shared walls: another footprint of 25 m2 or more within half a meter (a plain join of two tables on ST_DWithin
-- runs as DuckDB's spatial join, an R-tree; an id inequality in it would make it a nested loop, so a building's
-- count includes itself and one is taken off)
CREATE OR REPLACE TEMP TABLE bx AS SELECT id, gm FROM b WHERE area >= 25;
CREATE OR REPLACE TABLE touch AS
SELECT x.id, count(*) - 1 AS touch FROM bx x JOIN bx y ON ST_DWithin(x.gm, y.gm, 0.5) GROUP BY x.id;

-- the built density: footprints of 38 m2 or more in the 3x3 cells of 100 m about a building's cell (per hectare)
CREATE OR REPLACE TABLE cell AS
SELECT floor(ST_X(cm) / 100)::INT AS cx, floor(ST_Y(cm) / 100)::INT AS cy, count(*) AS n FROM b WHERE area >= 38 GROUP BY ALL;
CREATE OR REPLACE TABLE dens AS
SELECT c.cx, c.cy, sum(d.n) / 9.0 AS per_ha
FROM cell c JOIN cell d ON d.cx BETWEEN c.cx - 1 AND c.cx + 1 AND d.cy BETWEEN c.cy - 1 AND c.cy + 1 GROUP BY ALL;

CREATE OR REPLACE TABLE b AS
SELECT b.*, coalesce(t.touch, 0) AS touch, coalesce(d.per_ha, 0) AS per_ha, r.role, r.pname
FROM b
LEFT JOIN touch t USING (id)
LEFT JOIN dens d ON d.cx = floor(ST_X(b.cm) / 100)::INT AND d.cy = floor(ST_Y(b.cm) / 100)::INT
LEFT JOIN broles r USING (id);

-- the footprint's form (seed format v2's form byte; src/data/seed_format.js, notes/A_slice.md Part B1): its shape
-- class from the real polygon (local meters). The measures: the area against its minimum rotated rectangle's (len x
-- wid: rect) and against its convex hull's (conv); its holes (the area its exterior ring holds beyond its own: a
-- courtyard); its parts; its roundness (4 pi area / perimeter^2) and vertex count; and the hull's missing pieces (the
-- convex hull minus the footprint, cut into its pieces; a piece counts when it is 6% of the area or more and 3 m2):
-- an L's notch leaves one triangle (a piece filling about half its own rotated rectangle), a U's one rectangle
-- (filling it: 0.72 or more), a T's two triangles, an H's two rectangles, a Z's two triangles at opposite corners
-- (opposite sides of both axes about the centroid). The codes:
--   0 rectangle (no piece, rect >= 0.80)  1 L  2 T  3 U or courtyard (a hole of 3% and 8 m2, or one rectangular piece)
--   4 H or two wings (two rectangular pieces)  5 multi-part (two parts or more, or a Z: blocks offset)
--   6 irregular-compact (no piece but rect < 0.80, or three pieces and more with conv >= 0.75)
--   7 round or other (roundness >= 0.86 with 9 vertices or more; else the sprawling rest)
-- A second piece under a quarter of the first's area is ignored (a porch's nook beside an L's notch).
CREATE OR REPLACE TABLE fm AS
WITH v AS (
  SELECT id, area, ang, cm, holes, len * wid AS mrra, CASE WHEN ST_IsValid(gm) THEN gm ELSE ST_MakeValid(gm) END AS gv FROM b
), m AS (
  SELECT id, area, ang, cm, mrra, gv, ST_ConvexHull(gv) AS hull, ST_NumGeometries(gv) AS parts, ST_Perimeter(gv) AS per, ST_NPoints(gv) AS np,
    CASE WHEN ST_GeometryType(gv) = 'POLYGON' AND holes > 0 THEN ST_Area(ST_MakePolygon(ST_ExteriorRing(gv))) - ST_Area(gv) ELSE 0 END AS holea
  FROM v
), pc AS (
  SELECT id, list(struct_pack(pa := pa, pf := pf, su := su, sv := sv) ORDER BY pa DESC) AS pcs FROM (
    SELECT id, ST_Area(d.geom) AS pa, ST_Area(d.geom) / nullif(ST_Area(ST_MinimumRotatedRectangle(d.geom)), 0) AS pf,
      sign((ST_X(ST_Centroid(d.geom)) - ST_X(cm)) * cos(radians(ang)) + (ST_Y(ST_Centroid(d.geom)) - ST_Y(cm)) * sin(radians(ang))) AS su,
      sign(-(ST_X(ST_Centroid(d.geom)) - ST_X(cm)) * sin(radians(ang)) + (ST_Y(ST_Centroid(d.geom)) - ST_Y(cm)) * cos(radians(ang))) AS sv, area
    FROM (SELECT id, area, ang, cm, unnest(ST_Dump(ST_Difference(hull, gv))) AS d FROM m WHERE ST_Area(hull) - area > greatest(0.06 * area, 3))
  ) WHERE pa >= greatest(0.06 * area, 3) GROUP BY id
), f AS (
  SELECT m.id, m.area, m.parts, m.np, m.holea, m.area / nullif(m.mrra, 0) AS rect, m.area / nullif(ST_Area(m.hull), 0) AS conv,
    4 * pi() * m.area / nullif(m.per * m.per, 0) AS circ, coalesce(pc.pcs, []) AS pcs
  FROM m LEFT JOIN pc USING (id)
)
SELECT id, CASE
    WHEN parts >= 2 THEN 5
    WHEN holea >= greatest(0.03 * area, 8) THEN 3
    WHEN circ >= 0.86 AND np >= 9 THEN 7
    WHEN len(pcs) = 0 THEN CASE WHEN coalesce(rect, 1) >= 0.80 THEN 0 ELSE 6 END
    WHEN len(pcs) = 1 OR pcs[2].pa < 0.25 * pcs[1].pa THEN CASE WHEN pcs[1].pf >= 0.72 THEN 3 ELSE 1 END
    WHEN len(pcs) = 2 OR pcs[3].pa < 0.25 * pcs[2].pa THEN
      CASE WHEN pcs[1].pf >= 0.72 AND pcs[2].pf >= 0.72 THEN 4 WHEN pcs[1].su * pcs[2].su < 0 AND pcs[1].sv * pcs[2].sv < 0 THEN 5 ELSE 2 END
    WHEN conv >= 0.75 THEN 6 ELSE 7 END AS shape
FROM f;
CREATE OR REPLACE TABLE b AS SELECT b.*, coalesce(fm.shape, 0) AS shape FROM b LEFT JOIN fm USING (id);

-- the roof hint (the form byte's bits 6-7; 0.8.2, B1's second pass): the map's own roof_shape where it has one, else 0
-- (the region's rule decides at runtime, data/vernacular.js): 1 flat, 2 gabled (and saltbox), 3 hipped (and half-hipped,
-- pyramidal). Mansard, gambrel, skillion, dome, round, onion, sawtooth, spherical: 0 (the region's rules draw them)
CREATE OR REPLACE TABLE b AS SELECT * EXCLUDE (roof_shape), roof_shape AS rsh,
  CASE roof_shape WHEN 'flat' THEN 1 WHEN 'gabled' THEN 2 WHEN 'saltbox' THEN 2 WHEN 'hipped' THEN 3 WHEN 'half_hipped' THEN 3
                  WHEN 'pyramidal' THEN 3 ELSE 0 END AS roof
FROM b;
