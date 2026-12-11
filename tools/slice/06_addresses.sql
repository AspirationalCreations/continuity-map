-- Stage 6 (local): address ranges projected onto the segments (MASTER_SPEC 3.4.2) and a house number for each seed.
-- Address points (a source whose license is not open, such as one marked proprietary, is left out) are joined to
-- the nearest named road within 60 m, a road of the same street name first (names compared normalized: lower case,
-- no accents, the usual abbreviations spelled out); the side is the sign of the cross product of the road's
-- direction at the foot with the point's offset (+1 left, -1 right). Only same-name matches make the ranges: per
-- segment and side, the numbers at the first and last foot along it (left_from, left_to, right_from, right_to).
-- A seed's number: an address point inside its footprint; else the range of its nearest named road (within 60 m) on
-- its side, interpolated at its foot and given the side's parity; else (0.8.3, B2: US areas) the Census Bureau's
-- TIGER/Line range on its side of the nearest TIGER edge (within 60 m) whose street is its nearest road's, interpolated
-- the same way; else none. A number found before B2 is kept (homes keep their addresses): TIGER only numbers seeds
-- that had none. Its street: that address's street (spelled as the road's name when they match; a point of
-- interest's street only then), else the road's name.
-- ADDRESSES: read_parquet of addresses.parquet, or a typed empty table where the area has none (an empty file's
-- geometry is a BLOB; the scale test's Michigan counties have no address points)
-- Variables: TIGER (read_parquet of the area's tiger.parquet, or an empty table) (tables seeds0, rd)
CREATE OR REPLACE TABLE ad AS
SELECT id, street, number, TRY_CAST(regexp_extract(number, '^\s*([0-9]+)', 1) AS INTEGER) AS n, norm(street) AS ns, loc(geometry) AS gm, src, lic, false AS poi
FROM ${ADDRESSES}
WHERE lic NOT ILIKE '%proprietary%'
UNION ALL
-- the points of interest's street addresses ('1234 Woodward Ave'), where they say one: anchors along the roads they
-- front (the addresses theme has no points for some places: Detroit's county gives none under an open license)
SELECT id, trim(regexp_extract(addr, '^\s*[0-9]+[A-Za-z]?\s+([^,]+)', 1)) AS street, regexp_extract(addr, '^\s*([0-9]+)', 1) AS number,
       TRY_CAST(regexp_extract(addr, '^\s*([0-9]+)', 1) AS INTEGER) AS n, norm(trim(regexp_extract(addr, '^\s*[0-9]+[A-Za-z]?\s+([^,]+)', 1))) AS ns,
       loc(geometry) AS gm, src, lic, true AS poi
FROM read_parquet('${DIR}/places.parquet')
WHERE confidence >= 0.6 AND regexp_matches(coalesce(addr, ''), '^\s*[0-9]+[A-Za-z]?\s+[A-Za-z]');
DELETE FROM ad WHERE street = '';
DELETE FROM ad WHERE n IS NULL OR n <= 0 OR street IS NULL;

CREATE OR REPLACE MACRO side_of(line, t, p) AS (
  WITH q AS (SELECT least(0.05, 2.0 / greatest(ST_Length(line), 1)) AS e)
  SELECT sign((ST_X(ST_LineInterpolatePoint(line, least(1.0, t + e))) - ST_X(ST_LineInterpolatePoint(line, greatest(0.0, t - e)))) * (ST_Y(p) - ST_Y(ST_LineInterpolatePoint(line, t)))
            - (ST_Y(ST_LineInterpolatePoint(line, least(1.0, t + e))) - ST_Y(ST_LineInterpolatePoint(line, greatest(0.0, t - e)))) * (ST_X(p) - ST_X(ST_LineInterpolatePoint(line, t))))::INT
  FROM q
);

CREATE OR REPLACE TABLE adseg AS
SELECT aid, n, rid, same, t, side_of(gm0, t, gm) AS side FROM (
  SELECT a.id AS aid, a.n, r.id AS rid, (a.ns = r.ns) AS same, ST_LineLocatePoint(r.gm0, a.gm) AS t, a.gm, r.gm0,
         row_number() OVER (PARTITION BY a.id ORDER BY (a.ns = r.ns) DESC, ST_Distance(a.gm, r.gm0), r.id) AS k
  FROM ad a JOIN rd r ON ST_DWithin(a.gm, r.gm0, 60)
) WHERE k = 1;

CREATE OR REPLACE TABLE ranges AS
SELECT rid, side, (array_agg(n ORDER BY t, n))[1] AS nf, (array_agg(n ORDER BY t DESC, n DESC))[1] AS nt, min(t) AS tf, max(t) AS tt, count(*) AS cnt
FROM adseg WHERE same AND side <> 0 GROUP BY rid, side;

-- seeds: the address inside, the nearest named road and the interpolated number
CREATE OR REPLACE TABLE sin AS
SELECT s.id, min(a.n) AS n, (array_agg(a.street ORDER BY a.n, a.poi, a.street, a.id))[1] AS street, (array_agg(a.ns ORDER BY a.n, a.poi, a.street, a.id))[1] AS ns,
       (array_agg(a.poi ORDER BY a.n, a.poi, a.street, a.id))[1] AS poi
FROM seeds0 s JOIN ad a ON ST_Contains(s.gm, a.gm) GROUP BY s.id;

CREATE OR REPLACE TABLE sroad AS
SELECT id, rid, name, ns, t, side_of(gm0, t, cm) AS side FROM (
  SELECT s.id, r.id AS rid, r.name, r.ns, r.gm0, s.cm, ST_LineLocatePoint(r.gm0, s.cm) AS t,
         row_number() OVER (PARTITION BY s.id ORDER BY ST_Distance(s.cm, r.gm0), r.id) AS k
  FROM seeds0 s JOIN rd r ON ST_DWithin(s.cm, r.gm0, 60)
) WHERE k = 1;

CREATE OR REPLACE TABLE sinterp AS
SELECT r.id, CASE WHEN g.tt > g.tf THEN g.nf + (g.nt - g.nf) * least(1.0, greatest(0.0, (r.t - g.tf) / (g.tt - g.tf))) ELSE g.nf END AS x, g.nf % 2 AS par
FROM sroad r JOIN ranges g ON g.rid = r.rid AND g.side = r.side
WHERE r.t BETWEEN g.tf - 0.1 AND g.tt + 0.1;

-- B2 (0.8.3): TIGER/Line's ranges. Each record an edge (its geometry from the from-node) with a range a side, as
-- TIGER gives it (potential ranges: 100-198 on a block that has 112-170); "left" by the edge's direction, as side_of
-- reads it (+1). A seed takes the nearest edge within 60 m of its street (its nearest named road's, names normalized),
-- its side's range interpolated at its foot along the edge, with the side's parity (the from-number's).
CREATE OR REPLACE TABLE tg AS
SELECT tlid, street, norm(street) AS ns, lf, lt, rf, rt, loc(geometry) AS gm FROM ${TIGER}
WHERE geometry IS NOT NULL AND ST_GeometryType(geometry) = 'LINESTRING';
DELETE FROM tg WHERE ns = '' OR (lf IS NULL AND rf IS NULL);
CREATE OR REPLACE TABLE stiger AS
SELECT id, CASE WHEN side > 0 THEN lf ELSE rf END AS nf, CASE WHEN side > 0 THEN lt ELSE rt END AS nt, t FROM (
  SELECT r.id, g.lf, g.lt, g.rf, g.rt, ST_LineLocatePoint(g.gm, r.cm) AS t, side_of(g.gm, ST_LineLocatePoint(g.gm, r.cm), r.cm) AS side,
         row_number() OVER (PARTITION BY r.id ORDER BY ST_Distance(r.cm, g.gm), g.tlid, g.lf, g.rf) AS k
  FROM (SELECT s.id, s.cm, sr.ns FROM seeds0 s JOIN sroad sr USING (id)) r JOIN tg g ON g.ns = r.ns AND ST_DWithin(r.cm, g.gm, 60)
) WHERE k = 1 AND side <> 0;
CREATE OR REPLACE TABLE stg AS
SELECT id, greatest(1, (2 * round((x - par) / 2) + par)::INT) AS n FROM (
  SELECT id, nf + (nt - nf) * t AS x, ((nf % 2) + 2) % 2 AS par FROM stiger WHERE nf IS NOT NULL AND nt IS NOT NULL AND nf > 0 AND nt > 0
);

-- one spelling a street: the road's name when an address street matches one, else the address's own words
CREATE OR REPLACE TABLE spell AS SELECT ns, min(name) AS name FROM rd GROUP BY ns;
CREATE OR REPLACE TABLE snum AS
SELECT s.id,
  coalesce(i.n, CASE WHEN p.x IS NOT NULL THEN greatest(1, (2 * round((p.x - p.par) / 2) + p.par)::INT) END, tn.n) AS n,
  CASE WHEN i.n IS NOT NULL THEN 'in' WHEN p.x IS NOT NULL THEN 'range' WHEN tn.n IS NOT NULL THEN 'tiger' END AS how,
  coalesce(CASE WHEN i.n IS NOT NULL THEN coalesce((SELECT name FROM spell WHERE spell.ns = i.ns), CASE WHEN NOT i.poi THEN initcap_words(i.street) END) END, r.name) AS street
FROM seeds0 s LEFT JOIN sin i USING (id) LEFT JOIN sroad r USING (id) LEFT JOIN sinterp p USING (id) LEFT JOIN stg tn USING (id);

CREATE OR REPLACE TABLE counts AS SELECT *,
  (SELECT count(*) FROM ad) AS address_points, (SELECT count(*) FROM adseg WHERE same) AS addresses_on_roads,
  (SELECT count(DISTINCT rid) FROM ranges) AS segments_with_ranges,
  (SELECT count(*) FROM snum WHERE how = 'in') AS seeds_number_inside, (SELECT count(*) FROM snum WHERE how = 'range') AS seeds_number_range,
  (SELECT count(*) FROM tg) AS tiger_edges, (SELECT count(*) FROM stiger) AS seeds_near_tiger, (SELECT count(*) FROM snum WHERE how = 'tiger') AS seeds_number_tiger,
  (SELECT count(*) FROM snum WHERE street IS NOT NULL) AS seeds_with_street FROM counts;
