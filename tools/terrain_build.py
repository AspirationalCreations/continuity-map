#!/usr/bin/env python3
"""tools/terrain_build.py : THE GROUND'S ELEVATION AS TERRAIN TILES (2026-12-12; notes/A_terrain.md).

Copernicus DEM GLO-30 (30 m, the European Union and ESA's Copernicus programme; free, with its credit) is read from
AWS Open Data (bucket copernicus-dem-30m, eu-central-1, no account): one-degree cloud-optimized GeoTIFFs, each
downloaded once into <data>/terrain/glo30/. GLO-30 is a surface model: it holds the buildings and the trees (Hagia
Sophia is a 50 m hill in it). The ground is taken back by a grey opening (the minimum over a window ~150 m wide, then
the maximum over the same window): whatever is narrower than the window (buildings, blocks, tree rows) is removed,
hills and valleys wider than it are kept; then a light blur. Outside the area's box the elevation fades to sea level
over FEATHER meters (an area's tiles are its own, not the world's; the box is a whole city wide).

Tiles: 512 px Web Mercator, zooms MINZ-MAXZ (z12 at 512 px: ~29 m a pixel at 41 degrees north, the source's own),
elevation in Mapbox's Terrain-RGB encoding (h = -10000 + (R * 65536 + G * 256 + B) * 0.1), rounded to QUANT, as
lossless WebP (half a PNG's bytes), written to <out>/<z>/<x>/<y>.webp with <out>/terrain.json (the box, the zooms, the credit); tools/terrain_pack.js packs
the folder into a PMTiles archive (tile type WebP) that build.js --terrain puts beside the page.

    python3 tools/terrain_build.py --area rome --box 12.23,41.65,12.86,42.10 --out DIR [--data D] [--maxz 12] [--minz 8]
"""
import argparse, io, json, math, os, sys, urllib.request

import numpy as np
from PIL import Image

BUCKET = 'https://copernicus-dem-30m.s3.amazonaws.com'
CREDIT = 'Copernicus DEM GLO-30 (European Union, ESA; © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018)'
TS = 512
WINDOW_M = 150.0     # the opening's window: wider than most buildings, narrower than a hill (Rome's Capitoline keeps its top)
BLUR_M = 45.0        # the blur after it (a box blur twice, about this radius)
FEATHER_M = 1500.0   # the fade to sea level outside the box
QUANT = 0.5          # meters


def tile_name(lat, lon):
    ns = ('N%02d' % lat) if lat >= 0 else ('S%02d' % -lat)
    ew = ('E%03d' % lon) if lon >= 0 else ('W%03d' % -lon)
    return 'Copernicus_DSM_COG_10_%s_00_%s_00_DEM' % (ns, ew)


def fetch(lat, lon, cache):
    n = tile_name(lat, lon)
    f = os.path.join(cache, n + '.tif')
    if os.path.exists(f):
        return f
    os.makedirs(cache, exist_ok=True)
    u = '%s/%s/%s.tif' % (BUCKET, n, n)
    try:
        data = urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'continuity-terrain'}), timeout=300).read()
    except urllib.error.HTTPError as e:
        if e.code in (403, 404):   # (the open sea: no tile)
            return None
        raise
    open(f + '.part', 'wb').write(data)
    os.replace(f + '.part', f)
    print('  fetched %s (%.1f MB)' % (n, len(data) / 1e6), flush=True)
    return f


def mosaic(box, cache, margin):
    """the source grid over the box grown by margin degrees: (array, lon0, lat1, dlon, dlat), north up"""
    import rasterio
    from rasterio.windows import from_bounds
    W, S, E, N = box[0] - margin, box[1] - margin, box[2] + margin, box[3] + margin
    lat0, lat1 = math.floor(S), math.floor(N)
    lon0, lon1 = math.floor(W), math.floor(E)
    # GLO-30's longitude spacing widens toward the poles (1" to 50 degrees, 1.5" to 60, ...): the box's own row
    rows = []
    dlon = None
    for la in range(lat1, lat0 - 1, -1):
        row = []
        for lo in range(lon0, lon1 + 1):
            f = fetch(la, lo, cache)
            if f is None:
                row.append(None)
                continue
            with rasterio.open(f) as r:
                a = r.read(1).astype(np.float32)
                t = r.transform
                dlon = t.a
                row.append(a[:-1, :-1] if a.shape[0] == 3601 else a)   # (the tiles share their edge pixel)
        rows.append(row)
    ny = None
    for row in rows:
        for a in row:
            if a is not None:
                ny = a.shape[0]
                nxs = a.shape[1]
    if ny is None:
        raise SystemExit('no elevation tiles over the box')
    full = np.vstack([np.hstack([a if a is not None else np.zeros((ny, nxs), np.float32) for a in row]) for row in rows])
    dlat = 1.0 / ny
    dlon = 1.0 / nxs
    gl0, gN = lon0, lat1 + 1
    # crop to the grown box
    c0 = max(0, int((W - gl0) / dlon) - 2)
    c1 = min(full.shape[1], int((E - gl0) / dlon) + 3)
    r0 = max(0, int((gN - N) / dlat) - 2)
    r1 = min(full.shape[0], int((gN - S) / dlat) + 3)
    return full[r0:r1, c0:c1], gl0 + c0 * dlon, gN - r0 * dlat, dlon, dlat


def run_filter(a, rx, ry, fn):
    """a separable running min or max over (2ry+1) x (2rx+1) cells, edges clamped"""
    out = a
    if rx > 0:
        p = np.pad(out, ((0, 0), (rx, rx)), mode='edge')
        acc = p[:, 0:out.shape[1]].copy()
        for i in range(1, 2 * rx + 1):
            acc = fn(acc, p[:, i:i + out.shape[1]])
        out = acc
    if ry > 0:
        p = np.pad(out, ((ry, ry), (0, 0)), mode='edge')
        acc = p[0:out.shape[0], :].copy()
        for i in range(1, 2 * ry + 1):
            acc = fn(acc, p[i:i + out.shape[0], :])
        out = acc
    return out


def box_blur(a, rx, ry):
    out = a
    for _ in range(2):
        if rx > 0:
            p = np.pad(out, ((0, 0), (rx, rx)), mode='edge')
            c = np.cumsum(np.pad(p, ((0, 0), (1, 0))), axis=1)
            out = (c[:, 2 * rx + 1:] - c[:, :-2 * rx - 1]) / (2 * rx + 1)
        if ry > 0:
            p = np.pad(out, ((ry, ry), (0, 0)), mode='edge')
            c = np.cumsum(np.pad(p, ((1, 0), (0, 0))), axis=0)
            out = (c[2 * ry + 1:, :] - c[:-2 * ry - 1, :]) / (2 * ry + 1)
    return out.astype(np.float32)


def ground(dsm, lat, dlon, dlat):
    my = dlat * 111320.0
    mx = dlon * 111320.0 * math.cos(math.radians(lat))
    rx, ry = max(1, round(WINDOW_M / 2 / mx)), max(1, round(WINDOW_M / 2 / my))
    g = run_filter(run_filter(dsm, rx, ry, np.minimum), rx, ry, np.maximum)
    g = np.minimum(g, dsm)   # (never above the surface)
    bx, by = max(1, round(BLUR_M / mx)), max(1, round(BLUR_M / my))
    return box_blur(g, bx, by)


def tile_bounds(z, x, y):
    n = 2.0 ** z
    def lat(t):
        return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * t / n))))
    return x / n * 360 - 180, lat(y + 1), (x + 1) / n * 360 - 180, lat(y)


def tiles_over(box, z):
    n = 2 ** z
    def tx(lon): return int((lon + 180) / 360 * n)
    def ty(lat):
        r = math.radians(lat)
        return int((1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * n)
    return [(x, y) for x in range(tx(box[0]), tx(box[2]) + 1) for y in range(ty(box[3]), ty(box[1]) + 1)]


def encode(h):
    h = np.round(h / QUANT) * QUANT   # (half a meter: the source's own vertical accuracy is a few meters; a third smaller)
    v = np.clip(np.round((h + 10000.0) * 10.0), 0, 16777215).astype(np.uint32)
    rgb = np.stack([(v >> 16) & 255, (v >> 8) & 255, v & 255], axis=-1).astype(np.uint8)
    b = io.BytesIO()
    Image.fromarray(rgb, 'RGB').save(b, 'WEBP', lossless=True, quality=100, method=6)
    return b.getvalue()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--area', required=True)
    ap.add_argument('--box', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--data', default=os.path.expanduser('~/mapdata'))
    ap.add_argument('--maxz', type=int, default=12)
    ap.add_argument('--minz', type=int, default=8)
    a = ap.parse_args()
    box = [float(v) for v in a.box.split(',')]
    cache = os.path.join(a.data, 'terrain', 'glo30')
    lat_mid = (box[1] + box[3]) / 2
    margin = FEATHER_M / 111320.0 / math.cos(math.radians(lat_mid)) + 0.01
    print('%s: the surface model over %s' % (a.area, box), flush=True)
    dsm, glon0, glat1, dlon, dlat = mosaic(box, cache, margin)
    dsm[~np.isfinite(dsm)] = 0
    dsm[dsm < -500] = 0
    g = ground(dsm, lat_mid, dlon, dlat)
    print('  grid %dx%d; surface %.0f-%.0f m, ground %.0f-%.0f m; buildings and trees taken out: mean %.1f m' % (
        g.shape[1], g.shape[0], dsm.min(), dsm.max(), g.min(), g.max(), float((dsm - g).mean())), flush=True)
    ny, nx = g.shape
    cosl = math.cos(math.radians(lat_mid))
    count = 0
    for z in range(a.minz, a.maxz + 1):
        for (x, y) in tiles_over(box, z):
            W, S, E, N = tile_bounds(z, x, y)
            n = 2.0 ** z
            px = (np.arange(TS) + 0.5) / TS
            lons = (x + px) / n * 360 - 180
            lats = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * (y + px) / n))))
            LON, LAT = np.meshgrid(lons, lats)
            fx = (LON - glon0) / dlon - 0.5
            fy = (glat1 - LAT) / dlat - 0.5
            inside = (fx >= 0) & (fx <= nx - 1) & (fy >= 0) & (fy <= ny - 1)
            fxc, fyc = np.clip(fx, 0, nx - 1.001), np.clip(fy, 0, ny - 1.001)
            i0, j0 = fxc.astype(np.int64), fyc.astype(np.int64)
            tx_, ty_ = fxc - i0, fyc - j0
            h = (g[j0, i0] * (1 - tx_) * (1 - ty_) + g[j0, i0 + 1] * tx_ * (1 - ty_) +
                 g[j0 + 1, i0] * (1 - tx_) * ty_ + g[j0 + 1, i0 + 1] * tx_ * ty_)
            # the fade outside the box: meters out of it
            ox = np.maximum(0, np.maximum(box[0] - LON, LON - box[2])) * 111320.0 * cosl
            oy = np.maximum(0, np.maximum(box[1] - LAT, LAT - box[3])) * 111320.0
            k = np.clip(1 - np.hypot(ox, oy) / FEATHER_M, 0, 1)
            k = k * k * (3 - 2 * k)
            h = np.where(inside, h * k, 0).astype(np.float32)
            if not np.any(np.abs(h) > 0.05):
                continue
            d = os.path.join(a.out, str(z), str(x))
            os.makedirs(d, exist_ok=True)
            open(os.path.join(d, '%d.webp' % y), 'wb').write(encode(h))
            count += 1
    json.dump({'area': a.area, 'box': box, 'minzoom': a.minz, 'maxzoom': a.maxz, 'tileSize': TS, 'encoding': 'mapbox',
               'attribution': CREDIT, 'window_m': WINDOW_M, 'blur_m': BLUR_M, 'feather_m': FEATHER_M},
              open(os.path.join(a.out, 'terrain.json'), 'w'))
    print('  %d tiles, zooms %d-%d' % (count, a.minz, a.maxz), flush=True)


if __name__ == '__main__':
    main()
