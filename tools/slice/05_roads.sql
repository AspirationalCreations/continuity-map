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
  CASE WHEN subtype = 'rail' THEN (CASE WHEN class IN ('tram', 'subway', 'light_rail', 'monorail', 'funicular')
      -- (2027-01-01, notes/A_dc_round42.md) Washington's closed streetcar and Georgetown's old trolley rails, kept in the paving of their streets: mapped as disused rail of no class, they came out as a ballasted railway
      OR class = 'unknown' AND (name IN ('H St/Benning Road Streetcar', 'DC Streetcar')
        OR id IN ('03f1ee3a-2d3f-4af6-931c-f7d3f3936d9c', '4f82bb94-bc19-4437-b9ef-79d0255e6abe', '66e5685c-251f-4574-aa31-3c5491faca3b')) THEN 'transit' ELSE 'rail' END)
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
-- (2026-12-21) a railway of class unknown that is neither disused nor abandoned is only planned or being built (OSM's
-- proposed and construction: Rome's tram "in progettazione", the Helsinki-Tallinn tunnel, Berlin's tram on Leipziger Strasse): none
CREATE OR REPLACE TEMP TABLE planned AS SELECT id FROM seg WHERE subtype = 'rail' AND class = 'unknown'
  AND NOT coalesce(list_has_any(flatten(list_transform(rail_flags, lambda x: x.values)), ['is_disused', 'is_abandoned']), false);
DELETE FROM seg WHERE id IN (SELECT id FROM planned);
-- (2026-12-13, the city rivers) a footway, pedestrian street or cycleway only where it crosses the water: a
-- footbridge (Charles Bridge, the Pont des Arts), raised as a bridge by the map's worker; the rest dropped
CREATE OR REPLACE TEMP TABLE wpoly AS SELECT geometry AS w FROM read_parquet('${DIR}/water.parquet')
  WHERE ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON') AND subtype IN ('river', 'canal', 'water', 'lake', 'stream')
    AND NOT regexp_matches(coalesce(name, ''), '^Voûte ');   -- (stage 08: a vaulted canal, under the street)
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
-- (2026-12-21) the road tunnels: a stretch flagged is_tunnel of 60 m or more, or one that touches such a stretch (a
-- tunnel's lines end at its junctions), leaves the street network: its own row (brunnel 'tunnel', no name: the tiler
-- makes its class 'tunnel' from zoom 13), the segment keeps what lies open, and for the address ranges its longest open
-- piece. Shorter ones stay streets: an underpass below a railway, a passage through a house
CREATE OR REPLACE TEMP TABLE tf AS SELECT id, coalesce(f.between[1], 0.0::DOUBLE) AS a0, coalesce(f.between[2], 1.0::DOUBLE) AS a1
  FROM (SELECT p.id, unnest(p.road_flags) AS f FROM read_parquet('${DIR}/segments.parquet') p WHERE p.road_flags IS NOT NULL AND len(p.road_flags) > 0)
  WHERE list_contains(f.values, 'is_tunnel') AND id IN (SELECT id FROM seg WHERE omt NOT IN ('rail', 'transit', 'ferry'));
CREATE OR REPLACE TEMP TABLE tu0 AS SELECT t.id, t.a0, t.a1, ST_LineSubstring(s.g, t.a0, t.a1) AS g, ST_Length(loc(ST_LineSubstring(s.g, t.a0, t.a1))) AS m
  FROM (SELECT DISTINCT * FROM tf WHERE a1 - a0 > 1e-6) t JOIN seg s ON s.id = t.id;
CREATE OR REPLACE TEMP TABLE tu AS SELECT * FROM tu0 t WHERE m >= 60 OR EXISTS (SELECT 1 FROM tu0 l WHERE l.m >= 60 AND l.id <> t.id AND ST_Distance(l.g, t.g) < 1e-7);
CREATE OR REPLACE TEMP TABLE ob AS SELECT id, list_sort(list_distinct(list_concat([0.0::DOUBLE, 1.0::DOUBLE], list(a0), list(a1)))) AS b FROM tu GROUP BY id;
CREATE OR REPLACE TEMP TABLE op AS SELECT p.id, p.a0, ST_LineSubstring(s.g, p.a0, p.a1) AS g
  FROM (SELECT id, b[i] AS a0, b[i + 1] AS a1 FROM (SELECT id, b, unnest(range(1, len(b))) AS i FROM ob)) p JOIN seg s ON s.id = p.id
  WHERE p.a1 - p.a0 > 1e-6 AND NOT EXISTS (SELECT 1 FROM tu WHERE tu.id = p.id AND (p.a0 + p.a1) / 2 BETWEEN tu.a0 AND tu.a1);
CREATE OR REPLACE TEMP TABLE ow AS SELECT id, name, omt, class, src, lic FROM roads WHERE id IN (SELECT id FROM tu);
DELETE FROM roads WHERE id IN (SELECT id FROM ow);
INSERT INTO roads SELECT w.id, w.name, w.omt, w.class, w.src, w.lic, loc(o.lg), NULL, ST_Intersection(o.g, (SELECT buf FROM ab))
  FROM ow w JOIN (SELECT id, ST_Collect(list(g ORDER BY a0)) AS g, arg_max(g, (ST_Length(g), -a0)) AS lg FROM op GROUP BY id) o ON o.id = w.id ORDER BY w.id;
INSERT INTO roads SELECT w.id, NULL, w.omt, w.class, w.src, w.lic, NULL, 'tunnel', ST_Intersection(t.g, (SELECT buf FROM ab)) FROM ow w JOIN tu t ON t.id = w.id ORDER BY w.id, t.a0;
DELETE FROM roads WHERE ST_IsEmpty(g);
CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM tu) AS road_tunnels, (SELECT count(*) FROM planned) AS rail_planned FROM counts;
-- (2026-12-23, tools/slice_levels.js, after stage 11) the freeways whole and every road and railroad that meets one, with the
-- stretches flagged as a bridge or a tunnel (fl: [[flag, from, to], …], fractions of the line): which freeway lies below the streets
CREATE OR REPLACE TEMP TABLE mw AS SELECT id, g FROM seg WHERE omt = 'motorway';
CREATE OR REPLACE TEMP TABLE lvf AS SELECT id, to_json(list([to_json(v), to_json(coalesce(f.between[1], 0.0::DOUBLE)), to_json(coalesce(f.between[2], 1.0::DOUBLE))] ORDER BY v, f.between[1])) AS fl
  FROM (SELECT id, f, unnest(f.values) AS v FROM (SELECT p.id, unnest(p.road_flags) AS f FROM read_parquet('${DIR}/segments.parquet') p WHERE p.road_flags IS NOT NULL AND len(p.road_flags) > 0))
  WHERE v IN ('is_bridge', 'is_tunnel') GROUP BY id;
COPY (SELECT s.id, s.omt AS c, s.omt = 'motorway' AND s.subclass = 'link' AS link, s.omt IN ('rail', 'transit') AS rail, s.brunnel AS b, f.fl, ST_AsGeoJSON(s.g) AS geom
  FROM seg s LEFT JOIN lvf f ON f.id = s.id
  WHERE s.omt = 'motorway' OR (s.omt NOT IN ('ferry', 'path') AND s.id IN (SELECT o.id FROM seg o JOIN mw ON ST_Intersects(o.g, mw.g) WHERE o.omt <> 'motorway'))
  ORDER BY s.id, ST_XMin(s.g), ST_YMin(s.g)) TO '${OUT}/levels.ndjson' (FORMAT json);
-- (2026-12-23) the same for the ordinary streets: those flagged as a bridge or a tunnel, every street that meets one, every street that meets those
-- (a ramp may run on into them), and the freeways that cross them
CREATE OR REPLACE TEMP TABLE s0 AS SELECT s.id, s.g FROM seg s JOIN lvf f ON f.id = s.id WHERE s.omt IN ('trunk', 'primary', 'secondary', 'tertiary', 'minor');
CREATE OR REPLACE TEMP TABLE s1 AS SELECT s.id, s.g FROM seg s WHERE s.omt IN ('trunk', 'primary', 'secondary', 'tertiary', 'minor') AND s.id IN (SELECT o.id FROM seg o JOIN s0 ON ST_Intersects(o.g, s0.g));
COPY (SELECT s.id, s.omt AS c, s.subclass = 'link' AS link, f.fl, ST_AsGeoJSON(s.g) AS geom
  FROM seg s LEFT JOIN lvf f ON f.id = s.id
  WHERE s.omt IN ('motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor') AND s.id IN (SELECT o.id FROM seg o JOIN s1 ON ST_Intersects(o.g, s1.g))
  ORDER BY s.id, ST_XMin(s.g), ST_YMin(s.g)) TO '${OUT}/levels_st.ndjson' (FORMAT json);
-- the named roads an address can lie on (not rail, not ferries), with their names normalized
CREATE OR REPLACE TABLE rd AS SELECT id, name, norm(name) AS ns, gm0 FROM roads WHERE name IS NOT NULL AND omt NOT IN ('rail', 'transit', 'ferry', 'path');

CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM roads) AS roads, (SELECT count(*) FROM rd) AS roads_named,
  (SELECT round(sum(ST_Length(loc(g))) / 1000, 1) FROM roads WHERE omt NOT IN ('rail', 'transit', 'ferry', 'path')) AS road_km FROM counts;
