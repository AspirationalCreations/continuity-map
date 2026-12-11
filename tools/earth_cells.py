#!/usr/bin/env python3
"""tools/earth_cells.py : THE EARTH'S WORK CELLS (G2, notes/A_g2.md). Splits the Earth (or a box) into cells, web-mercator
tiles from zoom 6 down, each holding at most --max buildings by the row groups' counts in Overture's parquet footers.

  python3 tools/earth_cells.py --data <data> [--release 2026-11-18.0] [--max 3000000] [--box x0,y0,x1,y1] [--out f.json]

1. density   each collection's row groups (file, row group, rows, bbox extent, bytes), read from the footers only,
             once a release: <data>/<release>/density_<collection>.parquet (building and segment: ~10 min, network).
2. cells     a row group's rows spread evenly over its bbox; a zoom-6 tile with more than --max split in four, down to
             zoom 12; the cells written in Hilbert order of their centers (neighbors near in the list), each with its
             buildings and road segments by estimate. Same input, same bytes out.
"""
import argparse, json, math, os, sys, time

STAC = 'https://stac.overturemaps.org/%s/collections.parquet'
Z0, ZMAX = 6, 12


def connect():
    import duckdb
    con = duckdb.connect()
    con.execute("INSTALL httpfs; LOAD httpfs;")
    con.execute("CREATE SECRET ov (TYPE s3, KEY_ID '', SECRET '', REGION 'us-west-2')")
    con.execute("SET threads = 4")
    return con


def density(con, data, rel, coll):
    """The collection's row groups from the footers (cached a release)."""
    d = os.path.join(data, rel); out = os.path.join(d, 'density_%s.parquet' % coll)
    if os.path.exists(out): return out
    idx = os.path.join(d, 'collections.parquet'); os.makedirs(d, exist_ok=True)
    if not os.path.exists(idx):
        con.execute("COPY (SELECT collection, assets.aws.alternate.s3.href AS href, bbox FROM read_parquet('%s')) TO '%s' (FORMAT parquet)" % (STAC % rel, idx))
    files = [r[0] for r in con.execute("SELECT href FROM read_parquet(?) WHERE collection = ? ORDER BY href", [idx, coll]).fetchall()]
    t, parts = time.time(), []
    for i in range(0, len(files), 16):
        con.execute("""CREATE OR REPLACE TABLE p%d AS SELECT file_name AS f, row_group_id AS g, any_value(row_group_num_rows) AS n,
          CAST(max(CASE WHEN path_in_schema = 'bbox, xmin' THEN stats_min END) AS DOUBLE) AS x0,
          CAST(max(CASE WHEN path_in_schema = 'bbox, xmax' THEN stats_max END) AS DOUBLE) AS x1,
          CAST(max(CASE WHEN path_in_schema = 'bbox, ymin' THEN stats_min END) AS DOUBLE) AS y0,
          CAST(max(CASE WHEN path_in_schema = 'bbox, ymax' THEN stats_max END) AS DOUBLE) AS y1,
          sum(total_compressed_size) AS bytes
          FROM parquet_metadata(%r) GROUP BY 1, 2""" % (i, files[i:i + 16]))
        parts.append('p%d' % i)
        print('  %s: %d of %d files, %.0f s' % (coll, min(i + 16, len(files)), len(files), time.time() - t), flush=True)
    con.execute("COPY (SELECT * FROM (%s) ORDER BY f, g) TO '%s.part' (FORMAT parquet)" % (' UNION ALL '.join('SELECT * FROM ' + p for p in parts), out))
    os.replace(out + '.part', out)
    return out


def tile_box(z, x, y):
    n = 2 ** z
    lon = lambda i: i / n * 360 - 180
    lat = lambda j: math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * j / n))))
    return lon(x), lat(y + 1), lon(x + 1), lat(y)


def tiles_of(z, b):
    """The zoom-z tiles a bbox (x0, y0, x1, y1) meets."""
    n = 2 ** z
    tx = lambda lon: min(n - 1, max(0, int((lon + 180) / 360 * n)))
    def ty(lat):
        lat = max(-85.0511, min(85.0511, lat)); s = math.sin(math.radians(lat))
        return min(n - 1, max(0, int((0.5 - math.log((1 + s) / (1 - s)) / (4 * math.pi)) * n)))
    return range(tx(b[0]), tx(b[2]) + 1), range(ty(b[3]), ty(b[1]) + 1)


def share(rg, box):
    """The part of a row group's rows inside a box (its bbox's area share; a point-like bbox all or nothing)."""
    x0, y0, x1, y1 = max(rg[0], box[0]), max(rg[1], box[1]), min(rg[2], box[2]), min(rg[3], box[3])
    if x0 > x1 or y0 > y1: return 0.0
    w, h = rg[2] - rg[0], rg[3] - rg[1]
    fx = (x1 - x0) / w if w > 0 else 1.0
    fy = (y1 - y0) / h if h > 0 else 1.0
    return fx * fy


def hilbert(x, y, order):
    d, s = 0, 1 << (order - 1)
    while s:
        rx, ry = 1 if x & s else 0, 1 if y & s else 0
        d += s * s * ((3 * rx) ^ ry)
        if ry == 0:
            if rx: x, y = s - 1 - x, s - 1 - y
            x, y = y, x
        s >>= 1
    return d


def cells(B, S, mx, box):
    """B, S: row groups (bbox, rows) of buildings and segments; the cells [(z, x, y, buildings, segments)]."""
    out = []
    def count(R, b): return sum(r[4] * share(r, b) for r in R)
    def visit(z, x, y, RB, RS):
        b = tile_box(z, x, y)
        if box and (b[2] < box[0] or b[0] > box[2] or b[3] < box[1] or b[1] > box[3]): return
        RB = [r for r in RB if share(r, b) > 0]; RS = [r for r in RS if share(r, b) > 0]
        nb = count(RB, b)
        if nb < 1: return
        if nb > mx and z < ZMAX:
            for dx in (0, 1):
                for dy in (0, 1): visit(z + 1, 2 * x + dx, 2 * y + dy, RB, RS)
            return
        out.append((z, x, y, int(round(nb)), int(round(count(RS, b)))))
    n0 = 2 ** Z0
    for x in range(n0):
        b0 = tile_box(Z0, x, 0)
        col = [r for r in B if r[2] >= b0[0] and r[0] <= b0[2]]; cs = [r for r in S if r[2] >= b0[0] and r[0] <= b0[2]]
        for y in range(n0): visit(Z0, x, y, col, cs)
    def key(c):
        z, x, y = c[:3]; s = 1 << (ZMAX - z)
        return hilbert(x * s + s // 2, y * s + s // 2, ZMAX + 1)
    return sorted(out, key=key)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data', required=True); ap.add_argument('--release', default='2026-11-18.0')
    ap.add_argument('--max', type=int, default=3000000); ap.add_argument('--box'); ap.add_argument('--out')
    a = ap.parse_args()
    con = connect()
    fb, fs = density(con, a.data, a.release, 'building'), density(con, a.data, a.release, 'segment')
    q = "SELECT x0, y0, x1, y1, n FROM read_parquet(?) WHERE x0 IS NOT NULL ORDER BY f, g"
    B, S = con.execute(q, [fb]).fetchall(), con.execute(q, [fs]).fetchall()
    box = [float(v) for v in a.box.split(',')] if a.box else None
    t = time.time(); C = cells(B, S, a.max, box)
    out = a.out or os.path.join(a.data, a.release, 'cells_%d%s.json' % (a.max, '_box' if box else ''))
    doc = dict(release=a.release, max=a.max, box=box, buildings=sum(c[3] for c in C), segments=sum(c[4] for c in C),
               cells=[dict(z=c[0], x=c[1], y=c[2], b=c[3], s=c[4]) for c in C])
    with open(out + '.part', 'w') as f: json.dump(doc, f, separators=(',', ':'))
    os.replace(out + '.part', out)
    by = {}
    for c in C: by[c[0]] = by.get(c[0], 0) + 1
    print('%d cells (%s), %d buildings, %d road segments, %.0f s -> %s' % (len(C), ', '.join('z%d %d' % kv for kv in sorted(by.items())),
          doc['buildings'], doc['segments'], time.time() - t, out))


if __name__ == '__main__':
    main()
