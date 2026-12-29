#!/usr/bin/env python3
"""tools/roof_measure.py : EVERY BUILDING'S WALLS, ROOF AND ROOF COLOR, MEASURED FROM THE AIR (2026-12-29; notes/A_newzealand.md).

Where the map gives almost no heights (Auckland: 316 of 33,959 buildings), a laser scan does. For each building outline, and each
building part, of a derived cell: a surface and a ground raster of 1 m (tools/linz_box.py) and, if given, an aerial photograph:
  wall   the walls' height: the surface over the ground 1-2 m inside the outline (the median; a tall building: its main roof)
  rise   how far the roof stands over its walls (the fitted slope up to its ridge; 0: flat)
  shape  f flat, h hipped, g gabled (whichever roof fits the scan's cells better)
  color  the roof's color in the photograph (the median of its cells, the shaded half left out), as the nearest of PALETTE
Written as a gzip CSV: id (the first 13 digits of the map's id), wall, rise, shape, palette letter; sorted, so it rebuilds byte for byte.
slice_build.py (MEASURED) puts them in where the map itself is silent; nothing else of a cell changes.

    python3 tools/roof_measure.py --cell <data>/<release>/<cell> --dem dem.tif --dsm dsm.tif [--ortho photo.png,LAT,LON,RADIUS,RES] --out tools/fixtures/measured/<name>.csv.gz
"""
import argparse, gzip, io, math, os
import numpy as np
import duckdb, rasterio
from rasterio.features import rasterize
from rasterio.warp import transform
from scipy import ndimage

# the photograph's roofs in the game's day light: long-run steel's usual colors, tile, membrane, concrete (chosen by eye off the photographs' groups)
PALETTE = {'a': '#e4e4df', 'b': '#c9cbc8', 'c': '#aab0b2', 'd': '#8b9298', 'e': '#6d747a', 'f': '#53585e', 'g': '#40444a', 'h': '#a9bccb', 'i': '#7f95a8',
           'j': '#8fa394', 'k': '#5f7a68', 'l': '#b5533f', 'm': '#8c4438', 'n': '#c98463', 'o': '#a08a74', 'p': '#cfc3ac', 'q': '#74675d'}


def lab(rgb):
    c = np.asarray(rgb, float) / 255; c = np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)
    X = c @ np.array([[0.4124, 0.2126, 0.0193], [0.3576, 0.7152, 0.1192], [0.1805, 0.0722, 0.9505]]) / np.array([0.9505, 1.0, 1.089])
    f = np.where(X > 0.008856, np.cbrt(X), 7.787 * X + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)


def shapes(con, f, what):
    rows = con.execute("SELECT id, ST_AsGeoJSON(geometry) FROM read_parquet('%s') WHERE ST_GeometryType(geometry) IN ('POLYGON', 'MULTIPOLYGON') ORDER BY %s" % (f, what)).fetchall()
    import json
    out = []
    for i, g in rows:
        g = json.loads(g); out.append((i, [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']))
    return out


def main():
    ap = argparse.ArgumentParser()
    for k in ('cell', 'dem', 'dsm', 'out'): ap.add_argument('--' + k, required=True)
    ap.add_argument('--ortho', default=''); ap.add_argument('--gain', type=float, default=1.08); ap.add_argument('--sat', type=float, default=1.45)   # (the haze of a photograph from the air)
    a = ap.parse_args()
    D = rasterio.open(a.dem); Z = rasterio.open(a.dsm); g = D.read(1); s = Z.read(1); T = D.transform; crs = D.crs.to_string()
    g = np.where(g < -900, 0, g); s = np.where(s < -900, g, s); H = np.maximum(s - g, 0).astype(np.float32); Ny, Nx = H.shape
    if a.ortho:
        from PIL import Image
        Image.MAX_IMAGE_PIXELS = None
        f, la, lo, R, res = a.ortho.split(','); P = np.asarray(Image.open(f).convert('RGB')); R, res = float(R), float(res)
        x, y = transform('EPSG:4326', crs, [float(lo)], [float(la)]); px0, py1 = x[0] - R, y[0] + R
    PK = sorted(PALETTE); PL = lab([[int(PALETTE[k][i:i + 2], 16) for i in (1, 3, 5)] for k in PK])
    con = duckdb.connect(); con.execute('LOAD spatial')
    out = []; stats = {}
    for name in ('buildings', 'building_parts'):
        f = os.path.join(a.cell, name + '.parquet')
        if not os.path.exists(f): continue
        for bid, polys in shapes(con, f, 'id'):
            ll = [c for pl in polys for r in pl for c in r]; X, Y = transform('EPSG:4326', crs, [c[0] for c in ll], [c[1] for c in ll])
            i = 0; mp = []
            for pl in polys:
                q = []
                for r in pl: q.append(list(zip(X[i:i + len(r)], Y[i:i + len(r)]))); i += len(r)
                mp.append(q)
            c0, c1 = int((min(X) - T.c) // 1) - 1, int((max(X) - T.c) // 1) + 2; r0, r1 = int((T.f - max(Y)) // 1) - 1, int((T.f - min(Y)) // 1) + 2
            if c0 < 0 or r0 < 0 or c1 > Nx or r1 > Ny: continue
            # half-meter cells, so narrow roofs keep a middle
            t2 = rasterio.transform.from_origin(T.c + c0, T.f - r0, 0.5, 0.5); sh = ((r1 - r0) * 2, (c1 - c0) * 2)
            m = rasterize([({'type': 'MultiPolygon', 'coordinates': mp}, 1)], out_shape=sh, transform=t2, fill=0, dtype='uint8').astype(bool)
            area = m.sum() / 4
            if area < 9: continue
            h = np.repeat(np.repeat(H[r0:r1, c0:c1], 2, 0), 2, 1); d = ndimage.distance_transform_edt(m) / 2; dm = d.max()
            ring = m & (d >= 1.0) & (d <= 2.0); core = m & (d >= 1.0)
            if ring.sum() < 8: ring = core = m & (d >= min(0.8, dm * 0.5))
            wall = float(np.median(h[ring])); allm = float(np.median(h[core])); top = float(np.percentile(h[core], 92)); q85 = np.percentile(h[ring], 88)
            rise = max(0.0, top - wall); shape = 'f'
            if wall > 14 or area > 1500: wall, rise = max(allm, wall), 0.0   # (a tall or a large building: its main roof's level)
            elif dm >= 2.2 and rise > 0.4:
                # two roofs tried against the scan: hipped (height by the distance from the nearest edge) and gabled (from the two long sides);
                # each a straight slope up to its ridge, fitted; the one the cells stray from less is the building's
                k = core; ys, xs = np.nonzero(k); hk = h[k]; best = None
                w0 = np.asarray(max(mp, key=lambda q: len(q[0]))[0]); e = np.diff(w0, axis=0); L = np.hypot(e[:, 0], e[:, 1]); an = np.arctan2(e[:, 1], e[:, 0])
                th = 0.5 * math.atan2((L * L * np.sin(4 * an)).sum(), (L * L * np.cos(4 * an)).sum()) / 2   # (the walls' own direction, a quarter turn aside)
                px, py = xs / 2, -ys / 2; fits = [('h', np.minimum(d[k], 7.0))]
                for t in (th, th + math.pi / 2):
                    v = -px * math.sin(t) + py * math.cos(t); lo, hi = np.percentile(v, [0.5, 99.5]); lo -= 1.0; hi += 1.0
                    fits.append(('g', np.minimum((hi - lo) / 2 - np.abs(v - (lo + hi) / 2), 9.0)))
                for sh_, x_ in fits:
                    A = np.stack([x_, np.ones_like(x_)], 1); q_ = np.linalg.lstsq(A, hk, rcond=None)[0]
                    for _ in range(3):   # (a stack, a crown, a lean-to left out)
                        r_ = np.abs(hk - A @ q_); ok_ = r_ <= max(0.35, 1.8 * float(np.median(r_))); q_ = np.linalg.lstsq(A[ok_], hk[ok_], rcond=None)[0]
                    er = float(np.minimum(np.abs(hk - A @ q_), 1.5).mean())
                    if q_[0] > 0.07 and (best is None or er < best[0] - (0.02 if sh_ == 'g' else 0)): best = (er, sh_, q_[0], q_[1], float(np.percentile(x_, 98)))
                if best and best[2] * best[4] > 0.5:
                    shape = best[1]; r1 = min(best[2], 1.1) * best[4]
                    if rise > 1.0 and r1 < 0.6 * rise and area < 500: wall, rise = max(1.8, wall - 0.4), min(rise + 0.4, dm)   # (a villa's roof round a valley: neither model's slope; its own top)
                    else: wall, rise = min(wall, max(1.8, best[3])), r1
                elif rise > 1.0 and area < 500: shape, wall, rise = 'h', max(1.8, wall - 0.4), min(rise + 0.4, dm)
                else: rise = 0.0
            else: rise = 0.0
            if wall < 1.6 and rise < 1: continue   # (no longer there, or not yet: the scan of 2024 has open ground)
            col = ''
            if a.ortho:
                cx, cy = np.nonzero(m & (d >= min(1.0, dm * 0.5)))[::-1]; E, N = T.c + c0 + (cx + .5) / 2, T.f - r0 - (cy + .5) / 2
                u, v = ((E - px0) / res).astype(int), ((py1 - N) / res).astype(int); ok = (u >= 0) & (v >= 0) & (u < P.shape[1]) & (v < P.shape[0])
                if ok.sum() > 10:
                    p = P[v[ok], u[ok]].astype(float); L = p.sum(1); p = p[L >= np.percentile(L, 45)]; c = np.median(p, 0) * a.gain; c = np.clip(c.mean() + (c - c.mean()) * a.sat, 0, 255)
                    if not (c[1] > c[0] * 1.12 and c[1] > c[2] * 1.18 and c.mean() < 120):   # (green: a crown over it)
                        q = lab(c); dd = np.sqrt((.75 * (PL[:, 0] - q[0])) ** 2 + (1.5 * (PL[:, 1] - q[1])) ** 2 + (1.5 * (PL[:, 2] - q[2])) ** 2); col = PK[int(dd.argmin())]
            out.append('%s,%.1f,%.1f,%s,%s' % (bid[:13], wall, rise, shape, col))
            if name == 'buildings': k = (shape,); stats[k] = stats.get(k, 0) + 1; stats[col] = stats.get(col, 0) + 1
    out.sort(); os.makedirs(os.path.dirname(a.out) or '.', exist_ok=True)
    b = io.BytesIO()
    with gzip.GzipFile(fileobj=b, mode='wb', mtime=0, filename='') as z: z.write(('id,wall,rise,shape,col\n' + '\n'.join(out) + '\n').encode())
    open(a.out, 'wb').write(b.getvalue()); print(len(out), 'rows', len(b.getvalue()) // 1024, 'KB', len(set(o[:13] for o in out)), 'ids', stats)


if __name__ == '__main__':
    main()
