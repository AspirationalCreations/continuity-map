#!/usr/bin/env python3
"""tools/world_cover.py : THE GLOBE'S LAND COVER AS IMAGE TILES (G3, 2026-12-12; notes/A_g3.md).

ESA WorldCover 2021 v200 (10 m, CC BY 4.0) is read where it lies, on AWS Open Data (bucket esa-worldcover,
eu-central-1, no account): 3-degree cloud-optimized GeoTIFFs with overviews to 1/64. Each zoom-MAXZ tile (256 px,
Web Mercator) takes its pixels from the overview about two source pixels to one, reprojected by the mode (the
commonest class wins); the zooms below are built from their four children (2x2 mode, a class over no data). A tile
is a paletted PNG (the class's color; no data and water transparent: the vector water draws water), written to
<out>/<z>/<x>/<y>.png; tools/world_cover_pack.js packs the folder into a PMTiles archive (tile type PNG).

    python3 tools/world_cover.py --box W,S,E,N --out DIR [--maxz 9] [--minz 0] [--shard i/n]

The land cover is a raster at heart (A_g3: as vectors its z8-10 would be ~20 GB Earth-wide); as images a land tile
of z9 is a few KB. --shard i/n takes every n-th zoom-MAXZ tile of the box (runners); the pyramid then runs once
over the whole folder (--pyramid-only).
"""
import argparse, io, math, os, sys, time, urllib.request, re

BUCKET = 'https://esa-worldcover.s3.eu-central-1.amazonaws.com'
PREFIX = 'v200/2021/map/'
# the classes (WorldCover's codes) and their colors (the game's muted earth tones; water and no data transparent)
CLASSES = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 95, 100]
COLORS = {10: (127, 154, 106), 20: (165, 173, 124), 30: (185, 194, 138), 40: (210, 207, 154), 50: (201, 195, 184),
          60: (217, 204, 176), 70: (242, 244, 245), 90: (159, 181, 154), 95: (111, 143, 104), 100: (189, 185, 160)}
CLEAR = {0, 80}


def tile_names(cache):
    """the bucket's 3-degree tiles (names like N48E003), listed once into cache"""
    if os.path.exists(cache):
        return set(open(cache).read().split())
    names, token = set(), None
    while True:
        u = BUCKET + '/?list-type=2&prefix=' + PREFIX + ('&continuation-token=' + urllib.parse.quote(token) if token else '')
        x = urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': 'continuity-world-cover'}), timeout=60).read().decode()
        names |= set(re.findall(r'ESA_WorldCover_10m_2021_v200_([NS]\d\d[EW]\d\d\d)_Map\.tif', x))
        m = re.search(r'<NextContinuationToken>([^<]+)</NextContinuationToken>', x)
        if not m: break
        token = m.group(1)
    os.makedirs(os.path.dirname(cache) or '.', exist_ok=True)
    open(cache, 'w').write('\n'.join(sorted(names)))
    return names


def name_of(lat0, lon0):
    return '%s%02d%s%03d' % ('N' if lat0 >= 0 else 'S', abs(lat0), 'E' if lon0 >= 0 else 'W', abs(lon0))


def merc_bounds(z, x, y):
    n = 2 ** z
    def lon(v): return v / n * 360 - 180
    def lat(v): return math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * v / n))))
    return lon(x), lat(y + 1), lon(x + 1), lat(y)


def tiles_of(box, z):
    w, s, e, n = box
    def tx(l): return int((l + 180) / 360 * 2 ** z)
    def ty(la):
        r = math.radians(max(-85.05, min(85.05, la)))
        return int((1 - math.log(math.tan(r) + 1 / math.cos(r)) / math.pi) / 2 * 2 ** z)
    return [(z, x, y) for x in range(tx(w), min(2 ** z - 1, tx(e)) + 1) for y in range(ty(n), min(2 ** z - 1, ty(s)) + 1)]


def render(z, x, y, names):
    """one tile's classes (256x256 uint8, 0 none) from the 3-degree sources it meets"""
    import numpy as np, rasterio
    from rasterio.warp import reproject, Resampling
    from rasterio.transform import from_bounds
    w, s, e, n = merc_bounds(z, x, y)
    R = 6378137.0
    mx0, mx1 = math.radians(w) * R, math.radians(e) * R
    my0, my1 = R * math.log(math.tan(math.pi / 4 + math.radians(s) / 2)), R * math.log(math.tan(math.pi / 4 + math.radians(n) / 2))
    dst = np.zeros((256, 256), np.uint8)
    dt = from_bounds(mx0, my0, mx1, my1, 256, 256)
    px_deg = (e - w) / 256                      # (a destination pixel in degrees of longitude)
    level = None
    for i, f in enumerate([2, 4, 8, 16, 32, 64]):
        if 8.333333333e-05 * f * 2 <= px_deg: level = i
    srcs = []
    for la in range(int(math.floor(s / 3) * 3), int(math.ceil(n / 3) * 3), 3):
        for lo in range(int(math.floor(w / 3) * 3), int(math.ceil(e / 3) * 3), 3):
            nm = name_of(la, lo)
            if nm in names: srcs.append(nm)
    for nm in srcs:
        u = '/vsicurl/%s/%sESA_WorldCover_10m_2021_v200_%s_Map.tif' % (BUCKET, PREFIX, nm)
        for t in range(4):
            try:
                with rasterio.open(u, overview_level=level) if level is not None else rasterio.open(u) as r:
                    part = np.zeros((256, 256), np.uint8)
                    reproject(rasterio.band(r, 1), part, dst_transform=dt, dst_crs='EPSG:3857', src_nodata=0, dst_nodata=0,
                              resampling=Resampling.mode)
                    dst = np.where(dst == 0, part, dst)
                break
            except Exception as x:
                if t == 3: raise
                time.sleep(5 * (t + 1))
    return dst


def png(a):
    """a paletted PNG: index = position in CLASSES; transparent where CLEAR"""
    import numpy as np
    from PIL import Image
    lut = np.zeros(256, np.uint8)
    for i, c in enumerate(CLASSES): lut[c] = i
    im = Image.fromarray(lut[a], 'P')
    pal = []
    for c in CLASSES: pal += list(COLORS.get(c, (0, 0, 0)))
    im.putpalette(pal + [0] * (768 - len(pal)))
    b = io.BytesIO()
    im.save(b, 'PNG', optimize=True, transparency=bytes(0 if c in CLEAR else 255 for c in CLASSES))
    return b.getvalue()


def unpng(data):
    import numpy as np
    from PIL import Image
    im = Image.open(io.BytesIO(data))
    return np.array(CLASSES, np.uint8)[np.array(im)]


def down(kids):
    """four 256-px children (or None) into one parent: 2x2 mode, a class over no data"""
    import numpy as np
    big = np.zeros((512, 512), np.uint8)
    for (dx, dy), k in kids.items():
        if k is not None: big[dy * 256:(dy + 1) * 256, dx * 256:(dx + 1) * 256] = k
    b = big.reshape(256, 2, 256, 2).transpose(0, 2, 1, 3).reshape(256, 256, 4)
    best = np.zeros((256, 256), np.uint8); bc = np.zeros((256, 256), np.int8)
    for c in CLASSES[1:]:
        cnt = (b == c).sum(2).astype(np.int8)
        m = cnt > bc
        best[m] = c; bc[m] = cnt[m]
    return best


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--box', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--maxz', type=int, default=9)
    ap.add_argument('--minz', type=int, default=0)
    ap.add_argument('--shard', default='0/1')
    ap.add_argument('--pyramid-only', action='store_true')
    ap.add_argument('--cache', default=os.path.join(os.path.expanduser('~'), '.cache', 'continuity', 'worldcover_tiles.txt'))
    a = ap.parse_args()
    box = [float(v) for v in a.box.split(',')]
    si, sn = (int(v) for v in a.shard.split('/'))
    import numpy as np
    t0 = time.time()
    if not a.pyramid_only:
        import rasterio
        names = tile_names(a.cache)
        land = set()   # (only the tiles a source meets: the oceans have none)
        for nm in names:
            la = int(nm[1:3]) * (1 if nm[0] == 'N' else -1); lo = int(nm[4:7]) * (1 if nm[3] == 'E' else -1)
            if lo + 3 > box[0] and lo < box[2] and la + 3 > box[1] and la < box[3]: land.update(tiles_of((lo, la, lo + 3, la + 3), a.maxz))
        inbox = set(tiles_of(box, a.maxz))
        todo = sorted(land & inbox)[si::sn]
        n = blank = 0; size = 0
        with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', CPL_VSIL_CURL_ALLOWED_EXTENSIONS='.tif', GDAL_HTTP_MAX_RETRY='6', GDAL_HTTP_RETRY_DELAY='5', GDAL_CACHEMAX=256):
            for (z, x, y) in todo:
                f = os.path.join(a.out, str(z), str(x), '%d.png' % y)
                if os.path.exists(f) or os.path.exists(f + '.none'): continue
                c = render(z, x, y, names)
                os.makedirs(os.path.dirname(f), exist_ok=True)
                if not (c[(c != 0) & (c != 80)]).size: open(f + '.none', 'w').close(); blank += 1; continue
                d = png(c); open(f, 'wb').write(d); n += 1; size += len(d)
        print('z%d: %d tiles (%d empty) of %d, %.1f MB, %.0f s' % (a.maxz, n, blank, len(todo), size / 1e6, time.time() - t0), flush=True)
    if si == 0 and (a.pyramid_only or sn == 1):
        for z in range(a.maxz - 1, a.minz - 1, -1):
            n = size = 0
            for (zz, x, y) in tiles_of(box, z):
                kids = {}
                for dx in (0, 1):
                    for dy in (0, 1):
                        f = os.path.join(a.out, str(z + 1), str(2 * x + dx), '%d.png' % (2 * y + dy))
                        kids[(dx, dy)] = unpng(open(f, 'rb').read()) if os.path.exists(f) else None
                if all(k is None for k in kids.values()): continue
                c = down(kids)
                if not (c[(c != 0) & (c != 80)]).size: continue
                f = os.path.join(a.out, str(z), str(x), '%d.png' % y)
                os.makedirs(os.path.dirname(f), exist_ok=True)
                d = png(c); open(f, 'wb').write(d); n += 1; size += len(d)
            print('z%d: %d tiles, %.2f MB' % (z, n, size / 1e6), flush=True)
    print('done in %.0f s' % (time.time() - t0))


if __name__ == '__main__':
    import urllib.parse
    main()
