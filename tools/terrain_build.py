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
        [--dem tinitaly]   (Italy: INGV's 10 m model, CC BY 4.0; with --maxz 14 for its detail)
        [--dem linz]   (New Zealand: LINZ's 1 m laser-scanned ground, CC BY 4.0, fetched by tools/linz_box.py --kinds dem into <data>/terrain/linz/<area>/)
        [--dem usgs --pads pads.json]   (the United States: 3DEP's ground, public domain, fetched by tools/usgs_dem.py; the landmarks' own level ground, tools/hero_pads.js)
        [--chunk 1 [--part i/n]]   (a country or a range: the deepest zoom by squares, the zooms above from it; n
                                     processes take a part each, then one run with --resume makes the zooms above)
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
EFFORT = (100, 6)    # WebP's lossless effort (quality, method); --effort 4: 28x faster, 8% more bytes (the Alps, 2026-12-13)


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
    part = '%s.%d.part' % (f, os.getpid())   # (several --part processes may fetch one tile at once)
    open(part, 'wb').write(data)
    os.replace(part, f)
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


TINITALY_CREDIT = 'TINITALY 1.1 (Tarquini et al., INGV, doi:10.13127/tinitaly/1.1; CC BY 4.0)'
USGS_CREDIT = 'USGS 3D Elevation Program (public domain)'
LINZ_CREDIT = 'Toitū Te Whenua Land Information New Zealand, 1 m elevation (CC BY 4.0)'


def mosaic_tinitaly(box, folder, margin, res_m=10.0, pattern=('*', '*.tif'), name='TINITALY'):
    """(--dem tinitaly) Italy's 10 m elevation model (INGV; UTM 32N GeoTIFFs, 50 km a tile, unzipped into
    <data>/terrain/tinitaly/<tile>/<tile>.tif from tinitaly.pi.ingv.it/data_1.1/) warped to a lon/lat grid of about
    res_m: (array, lon0, lat1, dlon, dlat), north up"""
    import glob
    import rasterio
    from rasterio.warp import reproject, Resampling
    W, S, E, N = box[0] - margin, box[1] - margin, box[2] + margin, box[3] + margin
    dlat = res_m / 111320.0
    dlon = res_m / (111320.0 * math.cos(math.radians((S + N) / 2)))
    nx, ny = int(math.ceil((E - W) / dlon)), int(math.ceil((N - S) / dlat))
    out = np.full((ny, nx), np.nan, np.float32)
    dst_t = rasterio.transform.from_origin(W, N, dlon, dlat)
    files = sorted(glob.glob(os.path.join(folder, *pattern)))
    if not files:
        raise SystemExit('no %s tiles in %s' % (name, folder))
    for f in files:
        with rasterio.open(f) as r:
            part = np.full((ny, nx), np.nan, np.float32)
            reproject(rasterio.band(r, 1), part, src_nodata=r.nodata, dst_transform=dst_t, dst_crs='EPSG:4326',
                      dst_nodata=np.nan, resampling=Resampling.bilinear)
            ok = np.isfinite(part)
            out[ok] = part[ok]
    miss = ~np.isfinite(out)
    if miss.any():
        print('  %s: %.2f%% of the grid without data (set to 0)' % (name, 100.0 * miss.mean()), flush=True)
        out[miss] = 0
    return out, W, N, dlon, dlat


def ground(dsm, lat, dlon, dlat):
    my = dlat * 111320.0
    mx = dlon * 111320.0 * math.cos(math.radians(lat))
    if WINDOW_M > 0:
        rx, ry = max(1, round(WINDOW_M / 2 / mx)), max(1, round(WINDOW_M / 2 / my))
        g = run_filter(run_filter(dsm, rx, ry, np.minimum), rx, ry, np.maximum)
        g = np.minimum(g, dsm)   # (never above the surface)
    else:
        g = dsm   # (a ground model: no opening, its plateaus' steep edges would part MapLibre's mesh from the buildings' ground)
    bx, by = max(1, round(BLUR_M / mx)), max(1, round(BLUR_M / my))
    return box_blur(g, bx, by)


def ground_by_houses(dsm, lat, lon0, lat1, dlon, dlat, parquet):
    """(2026-12-30, --buildings) a dense city's ground under a radar surface model, by its building outlines: about every cell a plane plus a height of buildings times
    the share of the cell they cover (weights within ~45 m; open cells count most, what stands far over the fit little: domes, trees), then the open cells' own heights
    given back. The opening and blur of `ground` left hilltops low and squares among tall buildings high: on made ground with houses, tall blocks and trees over
    it, 3.3 m rms against 1.7 m here (notes/A_istanbul.md). Outside the outlines' box: `ground`."""
    import duckdb, shapely
    import rasterio.features, rasterio.transform
    from scipy.ndimage import gaussian_filter
    c = duckdb.connect(); c.execute('LOAD spatial'); G = [shapely.from_wkb(bytes(q[0])) for q in c.execute("SELECT st_aswkb(geometry) FROM read_parquet(?) ORDER BY id", [parquet]).fetchall()]
    B = shapely.total_bounds(G); H, W = dsm.shape; K = 8; my, mx = dlat * 111320.0, dlon * 111320.0 * math.cos(math.radians(lat)); z = dsm.astype(float)
    m = rasterio.features.rasterize([(g, 1) for g in G], (H * K, W * K), transform=rasterio.transform.from_origin(lon0, lat1, dlon / K, dlat / K), dtype='uint8').astype(np.float32)
    cov = gaussian_filter(m, (12 / (my / K), 12 / (mx / K))).reshape(H, K, W, K).mean((1, 3)).astype(float)   # (12 m: about the radar's own blur)
    Y, X = np.mgrid[0:H, 0:W]; x, y = X * mx / 100, Y * my / 100; land = (z > 0.3) + 1e-4; SIG, H0, LAM = 45.0, 10.0, 0.05

    def fit(w):
        f = lambda a: gaussian_filter(a, (SIG / my, SIG / mx), mode='nearest')
        n = f(w); E = lambda a: f(w * a) / n; t = z - H0 * cov; ex, ey, ec, b0 = E(x), E(y), E(cov), E(t)
        A = np.zeros((H, W, 4, 4)); b = np.stack([b0, E(t * x) - x * b0, E(t * y) - y * b0, E(t * cov)], -1)   # (moments about the cell itself: the plane's height there is the answer)
        A[..., 0, 0] = 1; A[..., 0, 1] = A[..., 1, 0] = ex - x; A[..., 0, 2] = A[..., 2, 0] = ey - y; A[..., 0, 3] = A[..., 3, 0] = ec; A[..., 3, 3] = E(cov * cov) + LAM
        A[..., 1, 1] = E(x * x) - 2 * x * ex + x * x + 1e-5; A[..., 2, 2] = E(y * y) - 2 * y * ey + y * y + 1e-5; A[..., 1, 2] = A[..., 2, 1] = E(x * y) - x * ey - y * ex + x * y
        A[..., 1, 3] = A[..., 3, 1] = E(x * cov) - x * ec; A[..., 2, 3] = A[..., 3, 2] = E(y * cov) - y * ec
        s = np.linalg.solve(A, b[..., None])[..., 0]; return s[..., 0], H0 + s[..., 3]
    w0 = land / (0.12 + cov); w = w0
    for _ in range(3):
        g, h = fit(w); r = z - g - h * cov; w = w0 / (1 + np.maximum(0, r - 0.5) ** 2 / 4 + np.maximum(0, -r - 3) ** 2 / 9)
    r = z - g; o = np.clip(1 - cov / 0.12, 0, 1) / (1 + np.maximum(0, r - 0.5) ** 2 / 2); sg = lambda a: gaussian_filter(a, (28 / my, 28 / mx), mode='nearest')
    g = g + sg(o * r) / (sg(o) + 0.12); g = np.where(z > 0.3, np.maximum(g, 0.3), np.maximum(z, 0))   # (the radar's sea: down to -13 m)
    d = np.minimum(np.minimum(lon0 + (X + 0.5) * dlon - B[0], B[2] - lon0 - (X + 0.5) * dlon) * 111320 * math.cos(math.radians(lat)), np.minimum(lat1 - (Y + 0.5) * dlat - B[1], B[3] - lat1 + (Y + 0.5) * dlat) * 111320)
    k = np.clip((d - 60) / 240, 0, 1); old = ground(dsm, lat, dlon, dlat); out = (old * (1 - k) + g * k).astype(np.float32)
    print('  ground by %d outlines: %.1f m rms from the smoothed one, %.1f to +%.1f m' % (len(G), float(np.sqrt(np.mean((out - old)[k > 0] ** 2))), float((out - old).min()), float((out - old).max())), flush=True)
    return out


def ground_envelope(dsm, lat, dlon, dlat, high=None):
    """(2027-01-01, --envelope; Cairo) a flat city built wall to wall for kilometers, whose open squares alone show the ground: a stiff sheet drawn up from below (asymmetric least
    squares: a cell under the sheet pulls 50 times as hard as one over it), less stiff where the ground itself stands over `high` m (the Citadel's hill, the plateau of Giza).
    The opening and the fit by houses left downtown Cairo's ground 7-12 m too high (squares of known level: notes/A_cairo.md)."""
    from scipy.ndimage import gaussian_filter, grey_opening, maximum_filter, median_filter, minimum_filter, zoom
    from scipy.sparse import diags, identity, kron
    from scipy.sparse.linalg import cg
    wet = (maximum_filter(dsm, 3) - minimum_filter(dsm, 3)) < 0.01; wet = maximum_filter(wet, 7)   # (the radar's flattened water and its banks, half water: no ground; the land's sheet runs over it)
    f = dsm.astype(float); ro = gaussian_filter((f - gaussian_filter(f, 1.5)) ** 2, 2.0) ** 0.5   # (houses are rough to the radar, 1.5-5 m from cell to cell; a hill's bare ground is smooth and counts as ground however high it stands)
    H0, W0 = dsm.shape; pad = lambda a: np.pad(a, ((0, H0 % 2), (0, W0 % 2)), mode='edge'); half = lambda a: a.reshape(a.shape[0] // 2, 2, a.shape[1] // 2, 2)
    z = pad(median_filter(dsm.astype(float), 3)); wt = half(pad((~wet).astype(float))).max((1, 3)).ravel(); z = half(np.where(pad(wet), 1e4, z)).min((1, 3)); z = np.where(z > 9e3, 0, z)   # (cells two by two, the lowest of the four: 60 m)
    sm = np.clip((1.3 - half(pad(ro)).mean((1, 3))) / 0.5, 0, 1).ravel()
    H, W = z.shape; my, mx = 2 * dlat * 111320.0, 2 * dlon * 111320.0 * math.cos(math.radians(lat)); dr = np.where(z > 0, z, np.median(z[z > 0]))
    low = gaussian_filter(grey_opening(dr, size=(int(200 / my) | 1, int(200 / mx) | 1)), 1.5); k = np.clip((low - high) / 8, 0, 1).ravel() if high else np.zeros(H * W)
    L = lambda n, h: diags([1., -2., 1.], [-1, 0, 1], shape=(n, n)) / (h / 60.0) ** 2
    lap = kron(identity(H), L(W, mx)) + kron(L(H, my), identity(W)); D = diags(np.sqrt(20.0 * 0.0025 ** k)) @ lap; Q = (D.T @ D).tocsr(); g = low.ravel(); z = z.ravel()
    for _ in range(10):
        w = wt * np.where(z > g + 0.4, 1 / 50.0 + sm * 0.98, 1.0) + 1e-5; A = Q + diags(w); g = cg(A, w * np.where(wt > 0, z, g), x0=g, maxiter=400, rtol=1e-4, M=diags(1 / A.diagonal()))[0]
    return np.maximum(zoom(g.reshape(H, W), 2, order=1, grid_mode=True, mode='nearest')[:H0, :W0], 0.3).astype(np.float32)


FINE_WINDOW_M = 50.0  # (the ruin sites: open ground, only standing ruins and trees to take out)
FINE_BLUR_M = 12.0
FINE_FEATHER_M = 25.0


# (2026-12-13) the hills a landmark stands on, narrower than the opening's window (it would shave their tops): their
# ground by the fine opening too (lon, lat rings, the rock's foot with a margin)
HILLS = [
    {'name': 'the Acropolis, Athens', 'ring': [(23.7232, 37.9716), (23.7240, 37.9727), (23.7258, 37.9733), (23.7280, 37.9731),
                                               (23.7295, 37.9722), (23.7293, 37.9708), (23.7278, 37.9700), (23.7255, 37.9699),
                                               (23.7238, 37.9705)]},
    # (2027-01-01, notes/A_athens.md) Athens's other hills, `raw`: the surface itself, lightly blurred (low pines on bare rock; the opening cut 20 m off Lycabettus)
    {'name': 'Lycabettus, Athens', 'raw': True, 'ring': [(23.7395, 37.9818), (23.7412, 37.9838), (23.7440, 37.9846), (23.7468, 37.9842), (23.7482, 37.9826), (23.7470, 37.9808), (23.7440, 37.9800), (23.7412, 37.9804)]},
    {'name': 'Philopappos, Athens', 'raw': True, 'ring': [(23.7168, 37.9668), (23.7182, 37.9690), (23.7215, 37.9692), (23.7238, 37.9680), (23.7238, 37.9660), (23.7215, 37.9645), (23.7180, 37.9650)]},
    {'name': 'the Pnyx and the hill of the Nymphs, Athens', 'raw': True, 'ring': [(23.7160, 37.9722), (23.7172, 37.9742), (23.7190, 37.9738), (23.7200, 37.9722), (23.7202, 37.9702), (23.7182, 37.9696)]},
    {'name': 'the Areopagus, Athens', 'raw': True, 'ring': [(23.7222, 37.9724), (23.7232, 37.9732), (23.7243, 37.9727), (23.7241, 37.9719), (23.7228, 37.9717)]},
    {'name': 'Strefi, Athens', 'raw': True, 'ring': [(23.7362, 37.9890), (23.7376, 37.9905), (23.7396, 37.9904), (23.7404, 37.9892), (23.7394, 37.9878), (23.7374, 37.9878)]},
    {'name': 'Ardittos and the stadium, Athens', 'raw': True, 'ring': [(23.7372, 37.9672), (23.7392, 37.9696), (23.7420, 37.9702), (23.7438, 37.9690), (23.7436, 37.9668), (23.7412, 37.9650), (23.7384, 37.9652)]},
]


def fine_areas():
    """the open ground of src/data/ruins.js (its terrainAreas: lon, lat rings), through node"""
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    js = ("const R = require(%r); require(%r); process.stdout.write(JSON.stringify(R.terrainAreas()))"
          % (os.path.join(root, 'src', 'data', 'ruins.js'), os.path.join(root, 'src', 'data', 'ruins_rome.js')))
    import subprocess
    return json.loads(subprocess.run(['node', '-e', js], check=True, capture_output=True).stdout) + [{'ring': h['ring'], 'raw': h.get('raw', False)} for h in HILLS]


def with_fine(g, dsm, lat, glon0, glat1, dlon, dlat, rings):
    """inside the rings (feathered) the ground of a narrower opening: the Forum's floor, the Palatine's slopes"""
    from PIL import ImageDraw
    my = dlat * 111320.0
    mx = dlon * 111320.0 * math.cos(math.radians(lat))
    if FINE_WINDOW_M > 0:
        rx, ry = max(1, round(FINE_WINDOW_M / 2 / mx)), max(1, round(FINE_WINDOW_M / 2 / my))
        f = run_filter(run_filter(dsm, rx, ry, np.minimum), rx, ry, np.maximum)
        f = np.minimum(f, dsm)
    else:
        f = dsm
    f = box_blur(f, max(1, round(FINE_BLUR_M / mx)), max(1, round(FINE_BLUR_M / my)))
    def mask(R):
        im = Image.new('L', (g.shape[1], g.shape[0]), 0)
        pts = [((lon - glon0) / dlon - 0.5, (glat1 - la) / dlat - 0.5) for lon, la in R]
        if all(p[0] < 0 or p[0] > g.shape[1] or p[1] < 0 or p[1] > g.shape[0] for p in pts):
            return None
        ImageDraw.Draw(im).polygon(pts, fill=255)
        m = np.asarray(im, dtype=np.float32) / 255.0
        return box_blur(m, max(1, round(FINE_FEATHER_M / mx / 2)), max(1, round(FINE_FEATHER_M / my / 2)))
    n = 0
    mf = np.zeros(g.shape, np.float32)
    for A in rings:
        if A.get('level') is not None:
            continue
        m = mask(A['ring'])
        if m is not None and A.get('raw'):   # (2027-01-01)
            g = g * (1 - m) + box_blur(dsm, max(1, round(FINE_BLUR_M / mx)) if mx < 20 else 0, max(1, round(FINE_BLUR_M / my)) if my < 20 else 0) * m
            n += 1
            continue
        if m is not None:
            mf = np.maximum(mf, m)
            n += 1
    out = g * (1 - mf) + f * mf
    lv = 0
    for A in rings:
        if A.get('level') is None:
            continue
        m = mask(A['ring'])
        if m is not None:
            out = out * (1 - m) + float(A['level']) * m
            lv += 1
    print('  the fine ground in %d areas (%d cells), %d leveled' % (n, int((mf > 0.5).sum()), lv), flush=True)
    return out.astype(np.float32)


PAD_FEATHER_M = 24.0
FOOT_M = 6.0         # between two landmarks' feet (--feet)


def with_crisp(g, dsm, lat, glon0, glat1, dlon, dlat, areas):
    """(2026-12-30; the pads' file, entries with `crisp`) a terraced garden's own ground, sharp: the surface itself inside `ring`, a bank over 2.5 m drawn back behind its wall (the model's wall stands before the slope,
    not in it), `dig` [ring, m] the ground lowered under a model's own floors, smooth over 14 m at the edge"""
    from PIL import ImageDraw
    from scipy.ndimage import distance_transform_edt, gaussian_filter, maximum_filter, minimum_filter
    my, mx = dlat * 111320.0, dlon * 111320.0 * math.cos(math.radians(lat)); out = g.copy()
    for A in areas:
        F = lambda R: [((lon - glon0) / dlon - 0.5, (glat1 - la) / dlat - 0.5) for lon, la in R]
        P = F(A['ring']); x0, x1 = int(min(p[0] for p in P)) - 6, int(max(p[0] for p in P)) + 7; y0, y1 = int(min(p[1] for p in P)) - 6, int(max(p[1] for p in P)) + 7
        if x0 < 0 or y0 < 0 or x1 > g.shape[1] or y1 > g.shape[0]:
            continue
        def mask(Q):
            im = Image.new('L', (x1 - x0, y1 - y0), 0); ImageDraw.Draw(im).polygon([(p[0] - x0, p[1] - y0) for p in Q], fill=1); return np.asarray(im) > 0
        d = dsm[y0:y1, x0:x1]; lo = minimum_filter(d, 3); d = np.where(maximum_filter(d, 3) - lo > 2.5, lo, d)
        d = gaussian_filter(d, 0.8)   # (the walks' pieces sank at the sharpest bends)
        for R, by in A.get('dig', []):
            d = np.where(mask(F(R)), d - by, d)
        k = np.clip(distance_transform_edt(mask(P), sampling=(my, mx)) / 14.0, 0, 1); k = k * k * (3 - 2 * k)
        out[y0:y1, x0:x1] = out[y0:y1, x0:x1] * (1 - k) + d * k
        print('  crisp: %s, up to %.1f m off the smooth ground' % (A['id'], float((np.abs(d - g[y0:y1, x0:x1]) * k).max())), flush=True)
    return out.astype(np.float32)


def with_stage(g, lat, glon0, glat1, dlon, dlat, areas):
    """(2026-12-30; the pads' file, entries with `stage`) ground cut by a great retaining wall: `level` inside `ring`, outside it the heights `feet` [lon, lat, z] (each nearer one counts more), smooth back to the
    ground there over `reach` m. The step itself lies in the wall's own thickness, a grid cell wide"""
    from PIL import ImageDraw
    from scipy.ndimage import distance_transform_edt
    my, mx = dlat * 111320.0, dlon * 111320.0 * math.cos(math.radians(lat)); out = g.copy()
    for A in areas:
        F = lambda q: ((q[0] - glon0) / dlon - 0.5, (glat1 - q[1]) / dlat - 0.5)
        P = [F(q) for q in A['ring']]; px, py = int(A['reach'] / mx) + 3, int(A['reach'] / my) + 3
        x0, x1 = int(min(p[0] for p in P)) - px, int(max(p[0] for p in P)) + px; y0, y1 = int(min(p[1] for p in P)) - py, int(max(p[1] for p in P)) + py
        if x0 < 0 or y0 < 0 or x1 > g.shape[1] or y1 > g.shape[0]:
            continue
        im = Image.new('L', (x1 - x0, y1 - y0), 0); ImageDraw.Draw(im).polygon([(p[0] - x0, p[1] - y0) for p in P], fill=1); m = np.asarray(im) > 0
        if not m.any(): continue   # (2027-01-02: a ring that holds no cell of this grid cuts nothing)
        Y, X = np.mgrid[y0:y1, x0:x1]; num, den = np.zeros(m.shape), np.zeros(m.shape)
        for q in A['feet']:
            u, v = F(q); w = 1 / (((X - u) * mx) ** 2 + ((Y - v) * my) ** 2 + 9.0) ** 1.5; num += w * q[2]; den += w
        k = np.clip(1 - distance_transform_edt(~m, sampling=(my, mx)) / A['reach'], 0, 1); k = k * k * (3 - 2 * k); r = out[y0:y1, x0:x1].copy()   # (over the stages before it: two that touch keep both; 2026-12-31)
        L = A['level']
        if A.get('tops'):   # (2027-01-01) a terrace that is not level: heights [lon, lat, z] inside the ring, interpolated like the feet (the Acropolis, Athens)
            tn, td = np.zeros(m.shape), np.zeros(m.shape)
            for q in A['tops']:
                u, v = F(q); w = 1 / (((X - u) * mx) ** 2 + ((Y - v) * my) ** 2 + 9.0) ** 1.5; tn += w * q[2]; td += w
            L = tn / td
        out[y0:y1, x0:x1] = np.where(m, L, r * (1 - k) + num / den * k)
        print('  stage: %s at %.1f m, feet down to %.1f m, up to %.1f m off the smooth ground' % (A['id'], A['level'], min(q[2] for q in A['feet']), float(np.abs(out[y0:y1, x0:x1] - r).max())), flush=True)
    return out.astype(np.float32)


def with_pads(g, lat, glon0, glat1, dlon, dlat, pads):
    """(--pads, tools/hero_pads.js) level ground under each landmark, at the median of the ground there, the large ones first; the edge smooth over PAD_FEATHER_M outside the ring"""
    from PIL import ImageDraw
    from scipy.ndimage import distance_transform_edt
    my, mx = dlat * 111320.0, dlon * 111320.0 * math.cos(math.radians(lat))
    out, real, n, most, feet = g.copy(), g, 0, [], []
    px, py = int(PAD_FEATHER_M / mx) + 3, int(PAD_FEATHER_M / my) + 3
    for A in pads:
        P = [((lon - glon0) / dlon - 0.5, (glat1 - la) / dlat - 0.5) for lon, la in A['ring']]
        x0, x1 = int(min(p[0] for p in P)) - px, int(max(p[0] for p in P)) + px + 1
        y0, y1 = int(min(p[1] for p in P)) - py, int(max(p[1] for p in P)) + py + 1
        if x0 < 0 or y0 < 0 or x1 > g.shape[1] or y1 > g.shape[0]:
            continue
        im = Image.new('L', (x1 - x0, y1 - y0), 0)
        ImageDraw.Draw(im).polygon([(p[0] - x0, p[1] - y0) for p in P], fill=1)
        m = np.asarray(im) > 0
        if not m.any():
            continue
        r = real[y0:y1, x0:x1][m]
        lv = float(np.median(r))
        if A.get('front'):   # (level with the ground before its front)
            lv = float(np.median([real[int((glat1 - la) / dlat), int((lon - glon0) / dlon)] for lon, la in A['front']]))
        k = np.clip(1 - distance_transform_edt(~m, sampling=(my, mx)) / PAD_FEATHER_M, 0, 1)
        k = k * k * (3 - 2 * k)
        w = out[y0:y1, x0:x1]
        out[y0:y1, x0:x1] = w * (1 - k) + lv * k
        n += 1
        most.append((float(r.max() - r.min()), A['id'], lv))
        if A.get('foot'):
            feet.append((A['foot'], lv))
    # (2027-01-01, hero_pads.js --feet) where two landmarks' pads meet, each one's own foot back at its level, the small ones last; between two feet the ground falls over FOOT_M
    Q = []
    for R, lv in feet:
        P = [((lon - glon0) / dlon - 0.5, (glat1 - la) / dlat - 0.5) for lon, la in R]
        e = int(FOOT_M / min(mx, my)) + 2
        x0, x1, y0, y1 = int(min(p[0] for p in P)) - e, int(max(p[0] for p in P)) + e + 1, int(min(p[1] for p in P)) - e, int(max(p[1] for p in P)) + e + 1
        im = Image.new('L', (x1 - x0, y1 - y0), 0)
        ImageDraw.Draw(im).polygon([(p[0] - x0, p[1] - y0) for p in P], fill=1)
        Q.append((slice(y0, y1), slice(x0, x1), np.asarray(im) > 0, lv))
    for a, b, m, lv in Q:
        if m.any():
            k = np.clip(1 - distance_transform_edt(~m, sampling=(my, mx)) / FOOT_M, 0, 1)
            out[a, b] = out[a, b] * (1 - k) + lv * k
    for a, b, m, lv in Q:
        out[a, b][m] = lv
    most.sort(reverse=True)
    print('  %d landmarks leveled; the steepest: %s' % (n, ', '.join('%s %.1f m at %.0f' % (i, d, v) for d, i, v in most[:14])), flush=True)
    return out.astype(np.float32)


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
    Image.fromarray(rgb, 'RGB').save(b, 'WEBP', lossless=True, quality=EFFORT[0], method=EFFORT[1])
    return b.getvalue()


def whole(a, box, cache, margin):
    global WINDOW_M, BLUR_M, FINE_WINDOW_M, FINE_BLUR_M, CREDIT, QUANT
    lat_mid = (box[1] + box[3]) / 2
    if a.dem == 'tinitaly':
        # a ground model already (its buildings are 0.1 m on average): no opening (whose plateaus' steep edges part
        # MapLibre's mesh from the ruins' ground laid on it), a light blur, so the 10 m detail (the Palatine's slopes,
        # the Tiber's banks) stays
        WINDOW_M, BLUR_M, FINE_WINDOW_M, FINE_BLUR_M, CREDIT = 0.0, 15.0, 0.0, 10.0, TINITALY_CREDIT
        dsm, glon0, glat1, dlon, dlat = mosaic_tinitaly(box, os.path.join(a.data, 'terrain', 'tinitaly'), margin)
    elif a.dem == 'linz':   # (New Zealand, 2026-12-29: a laser scan's ground, the buildings out; the sea has no value: 0)
        WINDOW_M, BLUR_M, FINE_WINDOW_M, FINE_BLUR_M, CREDIT = 0.0, 40.0, 0.0, 10.0, LINZ_CREDIT   # (12 m kept every bank and the map engine's coarser ground came up through the streets)
        dsm, glon0, glat1, dlon, dlat = mosaic_tinitaly(box, os.path.join(a.data, 'terrain', 'linz', a.area), margin, 6.0, ('dem.tif',), 'LINZ')
    elif a.dem == 'usgs':   # (the United States, 2026-12-29: 3DEP's ground from its image service, GeoTIFFs in <data>/terrain/usgs/<area>/dem*.tif; Washington's: 16 of 1408 x 1670 px over -77.15,38.77,-76.89,39.01)
        WINDOW_M, BLUR_M, FINE_WINDOW_M, FINE_BLUR_M, CREDIT = 0.0, 40.0, 0.0, 10.0, USGS_CREDIT
        QUANT = 0.1   # (half-meter steps showed as wedges on the Potomac)
        dsm, glon0, glat1, dlon, dlat = mosaic_tinitaly(box, os.path.join(a.data, 'terrain', 'usgs', a.area), margin, 6.0, ('dem*.tif',), 'USGS')
    else:
        dsm, glon0, glat1, dlon, dlat = mosaic(box, cache, margin)
    dsm[~np.isfinite(dsm)] = 0
    dsm[dsm < -500] = 0
    if a.dem == 'usgs':   # (a tidal river: one level from bank to bank, 2 m, about its banks'; the 5% outside the scan's box is no water of the city's)
        dsm = np.where(dsm > 0.75, dsm, 2.0).astype(np.float32)
    if a.dem == 'linz':   # (2026-12-29: the blur drew the wharves below the sea; the water beside the land takes the land's level first, 3 m at most, as the map lays its water at the bank's level)
        land = (dsm > 0.6).astype(np.float32); rx, ry = (max(1, round(60 / (d * 111320.0))) for d in (dlon * math.cos(math.radians(lat_mid)), dlat)); w = box_blur(land, rx, ry)
        dsm = np.where(land > 0, dsm, np.minimum(3.0, box_blur(dsm * land, rx, ry) / np.maximum(w, 1e-3)) * np.clip(w / 0.08, 0, 1)).astype(np.float32)
    if a.buildings or a.envelope: QUANT = 0.1   # (2026-12-31: Istanbul's half-meter steps; the page lays its streets on heights smoothed over two pixels, and the ground came up through them at every step)
    g = ground_envelope(dsm, lat_mid, dlon, dlat, a.envelope) if a.envelope else ground_by_houses(dsm, lat_mid, glon0, glat1, dlon, dlat, a.buildings) if a.buildings else ground(dsm, lat_mid, dlon, dlat)
    if a.dem == 'usgs':   # (level to the water's edge: the blurred bank came up through the water)
        g = np.where(dsm == 2.0, 2.0, np.maximum(g, 2.0 * (dsm > 2.0))).astype(np.float32)
    if not a.no_fine:
        g = with_fine(g, dsm, lat_mid, glon0, glat1, dlon, dlat, fine_areas())
    if a.pads:
        if any(p.get('stage') for p in json.load(open(a.pads))) and dlat * 111320 > 10:   # (a cliff needs a finer grid than the source's 30 m: six times)
            from scipy.ndimage import map_coordinates
            n, (H_, W_) = 6, g.shape
            g = map_coordinates(g, np.meshgrid((np.arange(H_ * n) + 0.5) / n - 0.5, (np.arange(W_ * n) + 0.5) / n - 0.5, indexing='ij'), order=1, mode='nearest').astype(np.float32)
            dsm, dlon, dlat = g, dlon / n, dlat / n
        g = with_pads(g, lat_mid, glon0, glat1, dlon, dlat, [p for p in json.load(open(a.pads)) if not p.get('crisp') and not p.get('stage')])
        g = with_crisp(g, dsm, lat_mid, glon0, glat1, dlon, dlat, [p for p in json.load(open(a.pads)) if p.get('crisp')])
        g = with_stage(g, lat_mid, glon0, glat1, dlon, dlat, [p for p in json.load(open(a.pads)) if p.get('stage')])
    print('  grid %dx%d; surface %.0f-%.0f m, ground %.0f-%.0f m; buildings and trees taken out: mean %.1f m' % (
        g.shape[1], g.shape[0], dsm.min(), dsm.max(), g.min(), g.max(), float((dsm - g).mean())), flush=True)
    count = 0
    for z in range(a.minz, a.maxz + 1):
        count += write_tiles(a, box, g, glon0, glat1, dlon, dlat, z, tiles_over(box, z))
    return count


def write_tiles(a, box, g, glon0, glat1, dlon, dlat, z, tiles):
    """the tiles of zoom z read from the ground grid g (the box's fade outside it); the count written or kept"""
    ny, nx = g.shape
    cosl = math.cos(math.radians((box[1] + box[3]) / 2))
    count = 0
    for (x, y) in tiles:
        if a.resume and os.path.exists(os.path.join(a.out, str(z), str(x), '%d.webp' % y)):
            count += 1
            continue
        W, S, E, N = tile_bounds(z, x, y)
        n = 2.0 ** z
        px = np.arange(TS) / TS      # (2026-12-31: MapLibre and our worker put a pixel's height on its northwest corner; taken at its middle, as before, the ground was drawn half a cell too far northwest: 1.8 m at z14)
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
    return count


def decode(b):
    """a tile's heights back from its Terrain-RGB WebP"""
    rgb = np.asarray(Image.open(io.BytesIO(b)).convert('RGB')).astype(np.int64)
    return (-10000.0 + (rgb[..., 0] * 65536 + rgb[..., 1] * 256 + rgb[..., 2]) * 0.1).astype(np.float32)


def chunked(a, box, cache, margin):
    """(2026-12-13: a country or a range) the deepest zoom in squares of a.chunk degrees, each from its own mosaic grown
    by the margin (the opening and the blur see across the square's edge, so neighbors meet); a tile belongs to the
    square its middle is in. The zooms above: each tile the 2x2 means of its four children (a child not written: sea
    level), so the whole box's pyramid is one surface"""
    if a.dem != 'glo30':
        raise SystemExit('--chunk reads GLO-30 only')
    zt = a.maxz
    gb = [box[0] - margin, box[1] - margin, box[2] + margin, box[3] + margin]   # (the fade out of the box has tiles too)
    todo = tiles_over(gb, zt)
    def mid(t):
        W, S, E, N = tile_bounds(zt, t[0], t[1])   # (an edge tile's middle may lie out of the box: held to its edge)
        return min(max((W + E) / 2, gb[0]), gb[2]), min(max((S + N) / 2, gb[1]), gb[3])
    count, nx_ = 0, int(math.ceil((gb[2] - gb[0]) / a.chunk))
    ny_ = int(math.ceil((gb[3] - gb[1]) / a.chunk))
    pi, pn = (int(v) for v in a.part.split('/')) if a.part else (0, 1)
    for cy in range(ny_):
        for cx in range(nx_):
            if (cy * nx_ + cx) % pn != pi:
                continue
            cb = [gb[0] + cx * a.chunk, gb[1] + cy * a.chunk, min(gb[2], gb[0] + (cx + 1) * a.chunk), min(gb[3], gb[1] + (cy + 1) * a.chunk)]
            mine = [t for t in todo if cb[0] <= mid(t)[0] < cb[2] + (1e-9 if cx == nx_ - 1 else 0) and cb[1] <= mid(t)[1] < cb[3] + (1e-9 if cy == ny_ - 1 else 0)]
            if not mine:
                continue
            if a.resume and all(os.path.exists(os.path.join(a.out, str(zt), str(x), '%d.webp' % y)) for (x, y) in mine):
                count += len(mine)
                continue
            # (grown by a tile and the margin: every tile of the square lies inside its grid)
            tw = 360.0 / 2 ** zt
            try:
                dsm, glon0, glat1, dlon, dlat = mosaic([cb[0] - tw, cb[1] - tw, cb[2] + tw, cb[3] + tw], cache, margin)
            except SystemExit:
                continue   # (all sea)
            dsm[~np.isfinite(dsm)] = 0
            dsm[dsm < -500] = 0
            g = ground(dsm, (cb[1] + cb[3]) / 2, dlon, dlat)
            if not a.no_fine:
                g = with_fine(g, dsm, (cb[1] + cb[3]) / 2, glon0, glat1, dlon, dlat, fine_areas())
            n = write_tiles(a, box, g, glon0, glat1, dlon, dlat, zt, mine)
            count += n
            print('  square %s: %d tiles at z%d (grid %dx%d, ground %.0f-%.0f m)' % (['%.2f' % v for v in cb], n, zt, g.shape[1], g.shape[0], g.min(), g.max()), flush=True)
    for z in (range(zt - 1, a.minz - 1, -1) if not a.part else []):
        nz = 0
        for (x, y) in tiles_over(gb, z):
            f = os.path.join(a.out, str(z), str(x), '%d.webp' % y)
            if a.resume and os.path.exists(f):
                count += 1
                continue
            big, any_ = np.zeros((2 * TS, 2 * TS), np.float32), False
            for dx in (0, 1):
                for dy in (0, 1):
                    c = os.path.join(a.out, str(z + 1), str(2 * x + dx), '%d.webp' % (2 * y + dy))
                    if os.path.exists(c):
                        big[dy * TS:(dy + 1) * TS, dx * TS:(dx + 1) * TS] = decode(open(c, 'rb').read()); any_ = True
            if not any_:
                continue
            h = big.reshape(TS, 2, TS, 2).mean(axis=(1, 3))
            if not np.any(np.abs(h) > 0.05):
                continue
            os.makedirs(os.path.dirname(f), exist_ok=True)
            open(f, 'wb').write(encode(h))
            count += 1; nz += 1
        print('  z%d: %d tiles from z%d' % (z, nz, z + 1), flush=True)
    return count


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--area', required=True)
    ap.add_argument('--box', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--data', default=os.path.expanduser('~/mapdata'))
    ap.add_argument('--maxz', type=int, default=12)
    ap.add_argument('--minz', type=int, default=8)
    ap.add_argument('--dem', default='glo30', choices=['glo30', 'tinitaly', 'linz', 'usgs'],
                    help='the source: Copernicus GLO-30 (the world, a surface model) or TINITALY (Italy, 10 m, mostly the ground)')
    ap.add_argument('--resume', action='store_true', help='keep the tiles already in --out (a run stopped part way)')
    ap.add_argument('--no-fine', action='store_true', help='leave out the ruin sites\' fine ground (data/ruins.js)')
    ap.add_argument('--envelope', type=float, default=0, metavar='M', help='the ground as a stiff sheet under the surface model (a flat city built wall to wall: Cairo), softer where it stands over M meters')
    ap.add_argument('--buildings', help='a parquet of building outlines (id, geometry) over the box: the ground by them, not by the opening')
    ap.add_argument('--pads', default='', help='level ground under the landmarks: the JSON of tools/hero_pads.js (not with --chunk)')
    ap.add_argument('--chunk', type=float, default=0, help='a country or a range: the deepest zoom made in squares of this many degrees '
                    '(each its own mosaic, with its margin), the zooms above it from those tiles (2x2 means)')
    ap.add_argument('--effort', type=int, default=6, help='WebP\'s lossless method 0-6 (6: smallest, slowest)')
    ap.add_argument('--part', default='', help='with --chunk: i/n, only every n-th square from the i-th, and no zooms above '
                    '(n processes at once on one --out; then one run with --resume makes the zooms above)')
    a = ap.parse_args()
    box = [float(v) for v in a.box.split(',')]
    global EFFORT
    EFFORT = (100, 6) if a.effort >= 6 else (50, a.effort)
    cache = os.path.join(a.data, 'terrain', 'glo30')
    lat_mid = (box[1] + box[3]) / 2
    margin = FEATHER_M / 111320.0 / math.cos(math.radians(lat_mid)) + 0.01
    print('%s: the surface model over %s' % (a.area, box), flush=True)
    if a.chunk > 0:
        count = chunked(a, box, cache, margin)
    else:
        count = whole(a, box, cache, margin)
    json.dump({'area': a.area, 'box': box, 'minzoom': a.minz, 'maxzoom': a.maxz, 'tileSize': TS, 'encoding': 'mapbox',
               'attribution': CREDIT, 'dem': a.dem, 'window_m': WINDOW_M, 'blur_m': BLUR_M, 'feather_m': FEATHER_M, 'fine': not a.no_fine},
              open(os.path.join(a.out, 'terrain.json'), 'w'))
    print('  %d tiles, zooms %d-%d' % (count, a.minz, a.maxz), flush=True)


if __name__ == '__main__':
    main()
