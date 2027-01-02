-- Stage 9 (local; 0.8.4, B3): where the 2035 infill may and may not build, written for the tiler (OUT/landuse.ndjson).
-- k 'n' (never built on): parks and village greens, golf, cemeteries, sports and recreation grounds, nature reserves
-- and national parks (not the protected landscapes, which in Belgium hold whole villages), military land, rail
-- land, school, hospital and church grounds, theme parks, landfills, quarries, campgrounds. k 'b' (built on first):
-- brownfields and greenfield construction sites, the planned districts' land. k 'q' (2026-12-13): pedestrian areas
-- and plazas, paved in the style and never built on (the worker reads them as 'n'). k 'f' and 'a': platforms and
-- parking lots (stage 02's infrastructure). Each kind is merged into one shape
-- (the golf course's tees and greens inside it vanish), cut to the area's envelope grown by 0.01 degree, split into
-- its parts, those under 400 m2 dropped, simplified to about 2 m. Mowed grass, farmland and residential land stay
-- open: Detroit's vacant lots are mapped as grass and urban farms, and they are where the city builds again.
-- Variables: DIR, OUT, INFRA (stage 02 infrastructure, or none), KX, KY, YARDK
-- (2026-12-25) a platform with no level in the map, 60 m long and more, every track within 8 m of it in a tunnel: under the ground (Vienna's U1
-- lay on Stephansplatz as a gray slab); a shorter one is a bus stop's or a tram's above the tunnel. seg: stage 05's lines, the railways cut at their tunnels
CREATE OR REPLACE TEMP TABLE plat_under AS
WITH p AS (SELECT id, geometry AS g FROM ${INFRA} WHERE class = 'platform' AND level IS NULL
    AND sqrt(pow((ST_XMax(geometry) - ST_XMin(geometry)) * ${KX}, 2) + pow((ST_YMax(geometry) - ST_YMin(geometry)) * ${KY}, 2)) >= 60),
  r AS (SELECT p.id, s.brunnel IS NOT DISTINCT FROM 'tunnel' AS under FROM p JOIN seg s ON s.omt IN ('rail', 'transit') AND ST_DWithin(s.g, p.g, 8 / ${KX}))
SELECT id FROM r GROUP BY id HAVING bool_and(under);
-- (2026-12-31) a reserve that holds a town is no lawn: the Sea of Marmara's special zone takes in all of Istanbul's shore, whose bare ground came out
-- green. 2,000 buildings and more in this area inside it: left out
CREATE OR REPLACE TEMP TABLE lu_town AS
SELECT l.id FROM read_parquet('${DIR}/land_use.parquet') l JOIN read_parquet('${DIR}/buildings.parquet') b ON ST_Intersects(l.geometry, ST_PointOnSurface(b.geometry))
WHERE l.subtype = 'protected' AND l.class IN ('nature_reserve', 'national_park') GROUP BY l.id HAVING count(*) >= 2000;
-- (2027-01-02) railway land that is an underground platform's own outline (Istanbul's metro: one shape tagged as both): under the ground too. It lay as
-- ballast on the squares over the stations, and left holes in their paving
CREATE OR REPLACE TEMP TABLE lu_plat AS
SELECT DISTINCT l.id FROM read_parquet('${DIR}/land_use.parquet') l JOIN ${INFRA} i ON ST_Intersects(l.geometry, i.geometry)
WHERE l.class = 'railway' AND i.class = 'platform' AND ST_GeometryType(i.geometry) <> 'LINESTRING' AND (i.level < 0 OR i.id IN (SELECT id FROM plat_under))
  AND ST_Area(ST_Intersection(ST_MakeValid(l.geometry), ST_MakeValid(i.geometry))) > 0.95 * greatest(ST_Area(l.geometry), ST_Area(i.geometry));
CREATE OR REPLACE TEMP TABLE lu AS
SELECT CASE
    WHEN id IN (SELECT id FROM lu_plat) THEN NULL
    WHEN subtype = 'pedestrian' THEN 'q'
    -- (2027-01-02) a town whose mosques' and schools' yards are paved (YARDK 'y': Istanbul; else 'n' like the rest): the schools' under 3 ha and the mosques' under 10 (Fatih's, Suleymaniye's) by themselves, no building land either
    WHEN '${YARDK}' = 'y' AND subtype IN ('education', 'religious') AND ST_Area(geometry) * ${KX} * ${KY} < CASE subtype WHEN 'religious' THEN 100000 ELSE 30000 END THEN 'y'
    WHEN subtype IN ('park', 'golf', 'cemetery', 'recreation', 'military', 'transportation', 'education', 'medical',
                     'religious', 'entertainment', 'landfill', 'resource_extraction', 'campground') THEN 'n'
    WHEN subtype = 'protected' AND class IN ('nature_reserve', 'national_park') AND id NOT IN (SELECT id FROM lu_town) THEN 'n'
    WHEN class IN ('brownfield', 'greenfield') OR subtype = 'construction' THEN 'b'
  END AS k, geometry
FROM read_parquet('${DIR}/land_use.parquet')
UNION ALL
-- (2026-12-29) k 'h': the railways' land once more by itself (it is in 'n' too), drawn as ballast and dust: Berlin's yards were lawn
SELECT 'h' AS k, geometry FROM read_parquet('${DIR}/land_use.parquet') WHERE class = 'railway' AND id NOT IN (SELECT id FROM lu_plat)
UNION ALL
-- (2026-12-13) k 'f': the transit platforms (a platform mapped as a line grown to about 4.4 m wide), raised by the
-- style beside the tracks; k 'a': the parking lots, asphalt in the style (the infill may build on them)
SELECT CASE WHEN class = 'platform' THEN 'f' ELSE 'a' END AS k,
  CASE WHEN ST_GeometryType(geometry) = 'LINESTRING' THEN ST_Buffer(geometry, 2.2 / sqrt(${KX} * ${KY}), 2) ELSE geometry END AS geometry
FROM ${INFRA} i
WHERE (class = 'platform' AND coalesce(level, 0) >= 0 AND NOT EXISTS (SELECT 1 FROM plat_under u WHERE u.id = i.id))   -- (2026-12-22: a subway's platform is not on the street)
  OR (class = 'parking' AND coalesce(level, 0) = 0 AND ST_GeometryType(geometry) <> 'LINESTRING')   -- (nor a garage's under it, nor a roof's)
;

CREATE OR REPLACE TEMP TABLE lu_env AS SELECT ST_Expand(ST_Envelope(geom), 0.01) AS e FROM read_parquet('${DIR}/area.parquet');

CREATE OR REPLACE TEMP TABLE lu_parts AS
WITH merged AS (
  SELECT k, ST_Intersection(ST_Union_Agg(ST_MakeValid(geometry)), (SELECT e FROM lu_env)) AS g
  FROM lu WHERE k IS NOT NULL AND ST_Intersects(geometry, (SELECT e FROM lu_env)) GROUP BY k
), parts AS (SELECT k, unnest(ST_Dump(g)).geom AS g FROM merged)
SELECT k, ST_SimplifyPreserveTopology(g, 0.00002) AS g
FROM parts
WHERE ST_GeometryType(g) = 'POLYGON' AND ST_Area_Spheroid(g) >= 400;

COPY (
  SELECT k, ST_AsGeoJSON(g) AS geom FROM lu_parts
  ORDER BY k, round(ST_XMin(g), 6), round(ST_YMin(g), 6), round(ST_Area_Spheroid(g), 1)
) TO '${OUT}/landuse.ndjson' (FORMAT json);

CREATE OR REPLACE TABLE counts AS SELECT *,
  (SELECT count(*) FROM lu_parts WHERE k = 'n') AS nobuild_parts, (SELECT round(sum(ST_Area_Spheroid(g)) / 1e6, 2) FROM lu_parts WHERE k = 'n') AS nobuild_km2,
  (SELECT count(*) FROM lu_parts WHERE k = 'b') AS brownfield_parts, (SELECT round(sum(ST_Area_Spheroid(g)) / 1e6, 2) FROM lu_parts WHERE k = 'b') AS brownfield_km2
FROM counts;
