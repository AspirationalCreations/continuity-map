-- Stage 4 (local): outbuildings folded (MASTER_SPEC 3.2.1). An outbuilding is a footprint under 38 m2 (a shed, a
-- silo, a detached garage), or one the map names a garage, shed, carport, hut or roof under 120 m2, that nothing
-- marks protected or named. One within 25 m of a primary building (any other footprint) is folded into the nearest
-- primary's has_outbuildings flag and stored no more; one farther from any is dropped when under 38 m2 (a lone shed
-- in a field) and kept as a seed of its own otherwise (a lone garage).
-- Variables: none
CREATE OR REPLACE TABLE b AS
SELECT *, (role IS NULL AND name IS NULL AND (area < 38 OR (coalesce(class, '') IN ('garage', 'garages', 'shed', 'carport', 'hut', 'roof') AND area < 120))) AS isob
FROM b;

CREATE OR REPLACE TEMP TABLE obs AS SELECT id, gm FROM b WHERE isob;
CREATE OR REPLACE TEMP TABLE prim AS SELECT id, gm FROM b WHERE NOT isob;
CREATE OR REPLACE TABLE fold AS
SELECT oid, pid FROM (
  SELECT o.id AS oid, p.id AS pid, row_number() OVER (PARTITION BY o.id ORDER BY ST_Distance(o.gm, p.gm), p.id) AS k
  FROM obs o JOIN prim p ON ST_DWithin(o.gm, p.gm, 25)
) WHERE k = 1;

CREATE OR REPLACE TABLE seeds0 AS
SELECT b.* EXCLUDE (isob), (b.id IN (SELECT pid FROM fold)) AS has_ob
FROM b WHERE NOT isob OR (b.id NOT IN (SELECT oid FROM fold) AND area >= 38);

CREATE OR REPLACE TABLE counts AS
SELECT (SELECT count(*) FROM read_parquet('${DIR}/buildings.parquet')) AS footprints_read,
       (SELECT count(*) FROM b) AS footprints_in_area,
       (SELECT count(*) FROM fold) AS outbuildings_folded,
       (SELECT count(*) FROM b WHERE isob) - (SELECT count(*) FROM fold) - (SELECT count(*) FROM b WHERE isob AND area >= 38 AND id NOT IN (SELECT oid FROM fold)) AS small_dropped,
       (SELECT count(*) FROM seeds0) AS seeds;
