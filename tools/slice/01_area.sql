-- Stage 1 (network): the area, cut by its Overture division boundary (divisions/division_area, the land variant).
-- The division whose name, subtype and country match and which contains the hint point; its geometry and bbox are
-- kept locally (area.parquet) so the later stages never ask the network again.
-- (The scale test's units name their division's id: ID; '' for the slice's areas.)
-- Variables: F_DIVISION_AREA (the files whose extent holds the point: the release's STAC index), NAME, SUBTYPE, COUNTRY, LON, LAT (a point inside), DIR (the area's folder)
CREATE OR REPLACE TABLE area AS
SELECT id, names.primary AS name, subtype, country, region, geometry AS geom,
       bbox.xmin AS xmin, bbox.ymin AS ymin, bbox.xmax AS xmax, bbox.ymax AS ymax
FROM read_parquet(${F_DIVISION_AREA})
WHERE bbox.xmin <= ${LON} AND bbox.xmax >= ${LON} AND bbox.ymin <= ${LAT} AND bbox.ymax >= ${LAT}
  AND names.primary = '${NAME}' AND subtype = '${SUBTYPE}' AND country = '${COUNTRY}' AND class = 'land'
  AND ('${ID}' = '' OR id = '${ID}')
  AND ST_Contains(geometry, ST_Point(${LON}, ${LAT}))
ORDER BY ST_Area(geometry) DESC
LIMIT 1;
COPY area TO '${DIR}/area.parquet' (FORMAT parquet);
