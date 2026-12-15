-- Stage 5 (local): the roads kept (MASTER_SPEC 3.4.1) and written for the tiler (OUT/roads.ndjson). Kept: motorway,
-- trunk, primary, secondary, tertiary, residential, living_street and unclassified (never dropped: the minor public
-- roads of the countryside), an unknown class when named; service and track only when named or within 40 m of a
-- seed (a long driveway, a village track); every railway, tramway and ferry. Pedestrian streets kept (class path);
-- footways, paths and cycleways only where they cross the water (class path); steps are dropped. Classes become OpenMapTiles' (the basemap
-- style's): motorway … tertiary, minor, service, track, path, rail, transit, ferry. Each is cut to the area grown by
-- 0.002 degrees (about 200 m) for the tiles; the whole segment is kept in local meters (gm0) for the address ranges.
-- Variables: DIR, OUT, KX, KY, LON0, LAT0
CREATE OR REPLACE TEMP TABLE ab AS SELECT ST_Buffer(geom, 0.002) AS buf FROM read_parquet('${DIR}/area.parquet');
CREATE OR REPLACE TABLE seg AS
SELECT id, name, subtype, class, subclass, src, lic, geometry AS g, loc(geometry) AS gm0,
  CASE WHEN subtype = 'rail' THEN (CASE WHEN class IN ('tram', 'subway', 'light_rail', 'monorail', 'funicular') THEN 'transit' ELSE 'rail' END)
       WHEN subtype = 'water' THEN 'ferry'
       WHEN class IN ('motorway', 'trunk', 'primary', 'secondary', 'tertiary') THEN class
       WHEN class IN ('residential', 'living_street', 'unclassified') THEN 'minor'
       WHEN class = 'unknown' AND name IS NOT NULL THEN 'minor'
       WHEN class IN ('service', 'track') THEN class
       WHEN class IN ('footway', 'pedestrian', 'cycleway', 'path', 'bridleway') THEN 'path' END AS omt,
  rail_flags, CAST(NULL AS VARCHAR) AS brunnel
FROM read_parquet('${DIR}/segments.parquet')
WHERE ST_GeometryType(geometry) = 'LINESTRING';
DELETE FROM seg WHERE omt IS NULL;
-- (2026-12-13, the city rivers) a footway, pedestrian street or cycleway only where it crosses the water: a
-- footbridge (Charles Bridge, the Pont des Arts), raised as a bridge by the map's worker; the rest dropped
CREATE OR REPLACE TEMP TABLE wpoly AS SELECT geometry AS w FROM read_parquet('${DIR}/water.parquet')
  WHERE ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON') AND subtype IN ('river', 'canal', 'water', 'lake', 'stream');
-- (2026-12-15) a pedestrian street is kept everywhere: a street with fronts on it (Athens's lanes, Lisbon's, Durbuy's),
-- class path, its own class kept for the basemap; the near detail's street fronts know it (roadAt)
DELETE FROM seg WHERE omt = 'path' AND class <> 'pedestrian' AND NOT EXISTS (SELECT 1 FROM wpoly WHERE ST_Intersects(seg.g, wpoly.w));
CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM seg WHERE omt = 'path' AND class <> 'pedestrian') AS footbridges, (SELECT count(*) FROM seg WHERE class = 'pedestrian') AS pedestrian FROM counts;

-- (2026-12-12, the railroads) a railway cut where its flags change (Overture's rail_flags: each a list of values over a
-- stretch of the line, `between` its fractions; none: the whole line): each piece a bridge or a tunnel (brunnel, as
-- OpenMapTiles names it) or neither; the abandoned and the unbuilt pieces dropped. The roads are not cut (their
-- address ranges go by the whole segment).
CREATE OR REPLACE TEMP TABLE rf AS SELECT id, unnest(rail_flags) AS f FROM seg WHERE omt IN ('rail', 'transit') AND rail_flags IS NOT NULL AND len(rail_flags) > 0;
CREATE OR REPLACE TEMP TABLE bp AS SELECT id, list_sort(list_distinct(list_concat([0.0::DOUBLE, 1.0::DOUBLE], flatten(list(coalesce(f.between, [0.0::DOUBLE, 1.0::DOUBLE])))))) AS b FROM rf GROUP BY id;
CREATE OR REPLACE TEMP TABLE pc AS SELECT id, b[i] AS a0, b[i + 1] AS a1 FROM (SELECT id, b, unnest(range(1, len(b))) AS i FROM bp) WHERE b[i + 1] - b[i] > 1e-9;
CREATE OR REPLACE TEMP TABLE pf AS
SELECT p.id, p.a0, p.a1, coalesce(list_distinct(flatten(list(r.f.values) FILTER (WHERE r.f.between IS NULL OR ((p.a0 + p.a1) / 2 BETWEEN r.f.between[1] AND r.f.between[2])))), []) AS fl
FROM pc p JOIN rf r ON r.id = p.id GROUP BY p.id, p.a0, p.a1;
CREATE OR REPLACE TEMP TABLE pieces AS
SELECT s.id, s.name, s.subtype, s.class, s.subclass, s.src, s.lic, ST_LineSubstring(s.g, p.a0, p.a1) AS g, NULL AS gm0, s.omt, NULL AS rail_flags,
  CASE WHEN list_contains(p.fl, 'is_tunnel') THEN 'tunnel' WHEN list_contains(p.fl, 'is_bridge') THEN 'bridge' END AS brunnel,
  list_contains(p.fl, 'is_abandoned') OR list_contains(p.fl, 'is_under_construction') AS gone, p.a0
FROM seg s JOIN pf p ON p.id = s.id;
CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(DISTINCT id) FROM pieces) AS rail_cut, (SELECT count(*) FROM pieces WHERE gone) AS rail_gone,
  (SELECT count(*) FROM pieces WHERE brunnel = 'bridge' AND NOT gone) AS rail_bridges, (SELECT count(*) FROM pieces WHERE brunnel = 'tunnel' AND NOT gone) AS rail_tunnels FROM counts;
DELETE FROM seg WHERE id IN (SELECT id FROM pieces);
INSERT INTO seg SELECT id, name, subtype, class, subclass, src, lic, g, loc(g), omt, NULL, brunnel FROM pieces WHERE NOT gone AND NOT ST_IsEmpty(g) ORDER BY id, a0;

CREATE OR REPLACE TEMP TABLE anon AS SELECT id, gm0 FROM seg WHERE omt IN ('service', 'track') AND name IS NULL;
CREATE OR REPLACE TEMP TABLE scm AS SELECT id, cm FROM seeds0;
CREATE OR REPLACE TABLE nearseed AS
SELECT DISTINCT s.id FROM anon s JOIN scm b ON ST_DWithin(s.gm0, b.cm, 40);
CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM seg WHERE omt IN ('service', 'track') AND name IS NULL AND id NOT IN (SELECT id FROM nearseed)) AS service_track_dropped FROM counts;
DELETE FROM seg WHERE omt IN ('service', 'track') AND name IS NULL AND id NOT IN (SELECT id FROM nearseed);

CREATE OR REPLACE TABLE roads AS
SELECT id, name, omt, class, src, lic, gm0, brunnel, CASE WHEN ST_Within(g, (SELECT buf FROM ab)) THEN g ELSE ST_Intersection(g, (SELECT buf FROM ab)) END AS g
FROM seg;
DELETE FROM roads WHERE ST_IsEmpty(g);
-- the named roads an address can lie on (not rail, not ferries), with their names normalized
CREATE OR REPLACE TABLE rd AS SELECT id, name, norm(name) AS ns, gm0 FROM roads WHERE name IS NOT NULL AND omt NOT IN ('rail', 'transit', 'ferry', 'path');

CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM roads) AS roads, (SELECT count(*) FROM rd) AS roads_named,
  (SELECT round(sum(ST_Length(loc(g))) / 1000, 1) FROM roads WHERE omt NOT IN ('rail', 'transit', 'ferry', 'path')) AS road_km FROM counts;
