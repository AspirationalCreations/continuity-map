-- Stage 5 (local): the roads kept (MASTER_SPEC 3.4.1) and written for the tiler (OUT/roads.ndjson). Kept: motorway,
-- trunk, primary, secondary, tertiary, residential, living_street and unclassified (never dropped: the minor public
-- roads of the countryside), an unknown class when named; service and track only when named or within 40 m of a
-- seed (a long driveway, a village track); every railway, tramway and ferry. Footways, paths, steps and cycleways
-- are dropped. Classes become OpenMapTiles' (the basemap style's): motorway … tertiary, minor, service, track, rail,
-- transit, ferry. Each is cut to the area grown by 0.002 degrees (about 200 m) for the tiles; the whole segment is
-- kept in local meters (gm0) for the address ranges.
-- Variables: DIR, OUT, KX, KY, LON0, LAT0
CREATE OR REPLACE TEMP TABLE ab AS SELECT ST_Buffer(geom, 0.002) AS buf FROM read_parquet('${DIR}/area.parquet');
CREATE OR REPLACE TABLE seg AS
SELECT id, name, subtype, class, subclass, src, lic, geometry AS g, loc(geometry) AS gm0,
  CASE WHEN subtype = 'rail' THEN (CASE WHEN class IN ('tram', 'subway', 'light_rail', 'monorail', 'funicular') THEN 'transit' ELSE 'rail' END)
       WHEN subtype = 'water' THEN 'ferry'
       WHEN class IN ('motorway', 'trunk', 'primary', 'secondary', 'tertiary') THEN class
       WHEN class IN ('residential', 'living_street', 'unclassified') THEN 'minor'
       WHEN class = 'unknown' AND name IS NOT NULL THEN 'minor'
       WHEN class IN ('service', 'track') THEN class END AS omt
FROM read_parquet('${DIR}/segments.parquet')
WHERE ST_GeometryType(geometry) = 'LINESTRING';
DELETE FROM seg WHERE omt IS NULL;

CREATE OR REPLACE TEMP TABLE anon AS SELECT id, gm0 FROM seg WHERE omt IN ('service', 'track') AND name IS NULL;
CREATE OR REPLACE TEMP TABLE scm AS SELECT id, cm FROM seeds0;
CREATE OR REPLACE TABLE nearseed AS
SELECT DISTINCT s.id FROM anon s JOIN scm b ON ST_DWithin(s.gm0, b.cm, 40);
CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM seg WHERE omt IN ('service', 'track') AND name IS NULL AND id NOT IN (SELECT id FROM nearseed)) AS service_track_dropped FROM counts;
DELETE FROM seg WHERE omt IN ('service', 'track') AND name IS NULL AND id NOT IN (SELECT id FROM nearseed);

CREATE OR REPLACE TABLE roads AS
SELECT id, name, omt, class, src, lic, gm0, CASE WHEN ST_Within(g, (SELECT buf FROM ab)) THEN g ELSE ST_Intersection(g, (SELECT buf FROM ab)) END AS g
FROM seg;
DELETE FROM roads WHERE ST_IsEmpty(g);
-- the named roads an address can lie on (not rail, not ferries), with their names normalized
CREATE OR REPLACE TABLE rd AS SELECT id, name, norm(name) AS ns, gm0 FROM roads WHERE name IS NOT NULL AND omt NOT IN ('rail', 'transit', 'ferry');

CREATE OR REPLACE TABLE counts AS SELECT *, (SELECT count(*) FROM roads) AS roads, (SELECT count(*) FROM rd) AS roads_named,
  (SELECT round(sum(ST_Length(loc(g))) / 1000, 1) FROM roads WHERE omt NOT IN ('rail', 'transit', 'ferry')) AS road_km FROM counts;
