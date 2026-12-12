#!/usr/bin/env python3
"""tools/world_base.py : G3, THE WORLD BASE'S INPUTS FOR ONE ZOOM-4 TILE (notes/A_g3.md).

The globe's own vector base under the land cover's raster (tools/world_cover.py): Overture's water (the sea, lakes,
river polygons), waterways (rivers, canals) and main roads, clipped to one zoom-4 tile (grown by a margin, so the
tiles inside it are whole), cut into zoom bands and simplified per band in DuckDB, written as NDJSON for
tools/world_base.js (which tiles zooms 4-9 inside the tile; zooms 0-3 from every tile's coarse band at the merge).

  band z0-3: water polygons of 16 px or more at z3 (simplified at z3's pixel)
  band z4-6: water of 8 px at z6; named rivers; motorways and trunk roads
  band z7-9: water of 4 px at z9; rivers and canals of 4 px; motorways, trunks, primaries (secondaries at z9)

  python3 tools/world_base.py --tile 4/8/5 --out <dir> [--release 2026-11-18.0]
  python3 tools/world_base.py --list   (the zoom-4 tiles that meet land: one a line, for a workflow's matrix)
The bucket is read anonymously (as slice_build.py). Writes <dir>/base.ndjson and <dir>/base.json (counts)."""
import argparse, json, math, os, time
import duckdb

S3 = 's3://overturemaps-us-west-2/release/%s/theme=%s/type=%s/*.parquet'
MAXZ = 9


def px(z):
    """degrees a screen pixel at zoom z (512-px tiles, at the equator: an upper bound elsewhere)"""
    return 360.0 / 2 ** z / 512


def bounds(z, x, y, grow=0.0):
    n = 2 ** z
    lon = lambda v: v / n * 360 - 180
    lat = lambda v: math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * v / n))))
    return [lon(x - grow), max(-85.06, lat(y + 1 + grow)), lon(x + 1 + grow), min(85.06, lat(y - grow))]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--tile')
    ap.add_argument('--out')
    ap.add_argument('--release', default='2026-11-18.0')
    ap.add_argument('--list', action='store_true')
    ap.add_argument('--db', default='', help='a DuckDB file keeping the read (a rerun reads nothing)')
    a = ap.parse_args()
    if a.list:   # (every zoom-4 tile but the polar rows: Overture's water covers the oceans, so all can hold features)
        for x in range(16):
            for y in range(16):
                print('4/%d/%d' % (x, y))
        return
    z, x, y = [int(v) for v in a.tile.split('/')]
    b = bounds(z, x, y, 1.0 / 64)
    os.makedirs(a.out, exist_ok=True)
    con = duckdb.connect(a.db)
    for e in ('spatial', 'httpfs'):
        con.execute('INSTALL %s; LOAD %s' % (e, e))
    con.execute("CREATE SECRET (TYPE S3, KEY_ID '', SECRET '', REGION 'us-west-2')")
    con.execute("SET memory_limit = '%s'" % os.environ.get('CW_DUCK_MEM', '10GB'))
    W = 'bbox.xmin < %f AND bbox.xmax > %f AND bbox.ymin < %f AND bbox.ymax > %f' % (b[2], b[0], b[3], b[1])
    clip = 'ST_MakeEnvelope(%f, %f, %f, %f)' % tuple(b)
    t0 = time.time()
    have = {r[0] for r in con.execute("SELECT table_name FROM information_schema.tables").fetchall()}
    if 'rd' not in have: con.execute("""CREATE TABLE wa AS SELECT subtype, class, names.primary IS NOT NULL named, ST_Intersection(geometry, %s) g
        FROM read_parquet('%s') WHERE %s AND (ST_Dimension(geometry) = 2 OR subtype IN ('river', 'canal'))"""
                % (clip, S3 % (a.release, 'base', 'water'), W))
    if 'rd' not in have: con.execute("""CREATE TABLE rd AS SELECT class, ST_Intersection(geometry, %s) g FROM read_parquet('%s')
        WHERE %s AND subtype = 'road' AND class IN ('motorway', 'trunk', 'primary', 'secondary')"""
                % (clip, S3 % (a.release, 'transportation', 'segment'), W))
    print('read %d s' % (time.time() - t0), flush=True)
    wcls = "CASE WHEN subtype = 'ocean' THEN 'ocean' WHEN subtype IN ('river', 'canal', 'stream') THEN 'river' ELSE 'lake' END"
    poly = lambda z0, z1, k: ("""SELECT 'water|' || %s lk, ST_SimplifyPreserveTopology(g, %r) g, %d mn, %d mx FROM wa
        WHERE ST_Dimension(g) = 2 AND ST_Area(g) > %r""" % (wcls, px(z1), z0, z1, (k * px(z1)) ** 2))
    # (lines: Overture's segments are short pieces, each under a pixel at low zooms; merged into long lines a class
    #  and grid cell (cell degrees), simplified at the band's top pixel, then pieces under k pixels dropped)
    def merged(layer, cls, tab, where, z0, z1, cell, k=0):
        return """SELECT lk, g, %d mn, %d mx FROM (SELECT lk, ST_SimplifyPreserveTopology(ST_LineMerge(ST_Collect(list(g))), %r) g FROM (
              SELECT '%s|%s' lk, floor(ST_X(ST_Centroid(g)) / %r) gx, floor(ST_Y(ST_Centroid(g)) / %r) gy, g FROM %s WHERE %s)
            GROUP BY lk, gx, gy) WHERE ST_Length(g) > %r""" % (z0, z1, px(z1), layer, cls, cell, cell, tab, where, k * px(z1))
    jobs = [
        poly(0, 3, 16), poly(4, 6, 8), poly(7, MAXZ, 4),
        merged('waterway', 'river', 'wa', "ST_Dimension(g) = 1 AND subtype = 'river' AND named", 4, 6, 4.0),
        merged('waterway', "' || subtype || '", 'wa', "ST_Dimension(g) = 1 AND subtype IN ('river', 'canal')", 7, MAXZ, 1.0, 4),
        merged('transportation', "' || class || '", 'rd', "class IN ('motorway', 'trunk')", 4, 6, 4.0),
        merged('transportation', "' || class || '", 'rd', "class IN ('motorway', 'trunk', 'primary')", 7, MAXZ, 1.0),
        merged('transportation', 'secondary', 'rd', "class = 'secondary'", MAXZ, MAXZ, 1.0),
    ]
    counts = {}
    with open(os.path.join(a.out, 'base.ndjson'), 'w') as f:
        for sql in jobs:
            t = time.time()
            rows = con.execute("SELECT lk, ST_AsGeoJSON(g), ST_NPoints(g), mn, mx FROM (%s) WHERE NOT ST_IsEmpty(g) ORDER BY lk, ST_XMin(g), ST_YMin(g)" % sql).fetchall()
            for lk, gj, n, mn, mx in rows:
                layer, cls = lk.split('|')
                f.write(json.dumps({'layer': layer, 'class': cls, 'minzoom': mn, 'maxzoom': mx, 'geom': json.loads(gj)}, separators=(',', ':')) + '\n')
                c = counts.setdefault('z%d-%d %s' % (mn, mx, layer), [0, 0]); c[0] += 1; c[1] += n
            print('  %d rows (%d s)' % (len(rows), time.time() - t), flush=True)
    for k in sorted(counts):
        print('%-24s %8d features %10d points' % (k, counts[k][0], counts[k][1]))
    json.dump({'tile': a.tile, 'box': b, 'maxzoom': MAXZ, 'release': a.release, 'counts': counts}, open(os.path.join(a.out, 'base.json'), 'w'))
    print('done in %d s' % (time.time() - t0))


if __name__ == '__main__':
    main()
