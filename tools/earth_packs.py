#!/usr/bin/env python3
"""tools/earth_packs.py : THE EARTH'S PACKS (G2 step 3, notes/A_g2.md). The Earth's cells (tools/earth_cells.py) given to
packs: a pack is a country (its archive the player downloads), a large country split into parts of at most --pack
buildings, contiguous along the cells' Hilbert order. A cell goes to the country under its middle (Natural Earth's
countries, 1:50 m, public domain; at sea the nearest). Every pack's cells are world cells (id w_<z>_<x>_<y>, the whole
tile, not cut to a box): a cell is built once (cells.yml, region 'earth') and any pack's archive takes it (region.yml).

  python3 tools/earth_packs.py --cells <data>/<release>/cells_1000000.json --out <dir> [--pack 30000000]

Writes <out>/earth.json (every cell: the region cells.yml builds), <out>/w-<pack>.json (one a pack, with its meta:
label, country, style, the region tools' REGIONS entry) and <out>/packs.json (the list: id, label, cells, buildings).
"""
import argparse, json, math, os, sys, time, urllib.request

NE = 'https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_50m_admin_0_countries.geojson'
# the looks' styles by country (data/vernacular.js BY_STYLE; G5 adds looks: the country code picks them, not the style)
STYLE = dict(US='us', BE='be', NL='be', LU='be')
STYLE.update({c: 'su' for c in 'RU UA BY KZ UZ TM KG TJ AM AZ GE MD LT LV EE'.split()})


def tile_box(z, x, y):
    n = 2 ** z
    lat = lambda j: math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * j / n))))
    return x / n * 360 - 180, lat(y + 1), (x + 1) / n * 360 - 180, lat(y)


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--cells', required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--pack', type=int, default=30000000, help='the most buildings a pack (a country larger is split)')
    ap.add_argument('--countries', default='', help='a copy of the Natural Earth file (default: fetched once beside --cells)')
    a = ap.parse_args()
    doc = json.load(open(a.cells)); rel = doc['release']; t0 = time.time()
    ne = a.countries or os.path.join(os.path.dirname(os.path.abspath(a.cells)), os.path.basename(NE))
    if not os.path.exists(ne):
        urllib.request.urlretrieve(NE, ne + '.part'); os.replace(ne + '.part', ne)
    import duckdb
    con = duckdb.connect(); con.execute('INSTALL spatial; LOAD spatial;')
    con.execute("""CREATE TABLE co AS SELECT CASE WHEN ISO_A2_EH <> '-99' THEN ISO_A2_EH ELSE ADM0_A3 END AS cc, NAME AS name, geom
                   FROM ST_Read('%s')""" % ne.replace('\\', '/'))
    units = []
    for c in doc['cells']:
        b = tile_box(c['z'], c['x'], c['y'])
        my = (111132.92 - 559.82 * math.cos(2 * math.radians((b[1] + b[3]) / 2)), 111412.84 * math.cos(math.radians((b[1] + b[3]) / 2)))
        units.append(dict(id='w_%d_%d_%d' % (c['z'], c['x'], c['y']), name='cell %d/%d/%d' % (c['z'], c['x'], c['y']), cell=[c['z'], c['x'], c['y']],
                          box=[round(v, 7) for v in b], lon=(b[0] + b[2]) / 2, lat=(b[1] + b[3]) / 2,
                          km2=round((b[2] - b[0]) * my[1] * (b[3] - b[1]) * my[0] / 1e6, 1), region='', est_buildings=c['b'], est_segments=c['s']))
    con.execute('CREATE TABLE pt (i INTEGER, lon DOUBLE, lat DOUBLE)')
    con.executemany('INSERT INTO pt VALUES (?, ?, ?)', [(i, u['lon'], u['lat']) for i, u in enumerate(units)])
    # the country under the middle, else the nearest (a coast's cell centered at sea); ties by code
    got = dict(con.execute("""SELECT i, arg_min(cc, (d, cc)) FROM (SELECT p.i, c.cc, ST_Distance(c.geom, ST_Point(p.lon, p.lat)) AS d
                              FROM pt p, co c WHERE ST_DWithin(c.geom, ST_Point(p.lon, p.lat), 8)) GROUP BY i""").fetchall())
    names = dict(con.execute('SELECT cc, min(name) FROM co GROUP BY cc').fetchall())
    by = {}
    for i, u in enumerate(units): by.setdefault(got.get(i, 'XX'), []).append(u)
    os.makedirs(a.out, exist_ok=True)
    meta = lambda label, cc: dict(label=label, country=cc, region=None, subtype='cell', style=STYLE.get(cc, 'generic'), prefix='w', cells=a.pack)
    packs = []
    for cc in sorted(by):
        L = by[cc]; tot = sum(u['est_buildings'] for u in L); parts = max(1, math.ceil(tot / a.pack)); cur, acc, k = [], 0, 1
        for j, u in enumerate(L):   # (the cells file's order is Hilbert's: a part is a compact piece of the country)
            cur.append(u); acc += u['est_buildings']
            if j == len(L) - 1 or (acc >= tot / parts * k and k < parts):
                pid = 'w-%s' % cc.lower() + ('-%d' % k if parts > 1 else '')
                label = names.get(cc, cc) + (' (part %d of %d)' % (k, parts) if parts > 1 else '')
                json.dump(dict(region=pid, release=rel, meta=meta(label, cc), units=cur), open(os.path.join(a.out, pid + '.json'), 'w'), indent=1)
                packs.append(dict(id=pid, label=label, country=cc, cells=len(cur), buildings=sum(x['est_buildings'] for x in cur)))
                cur, k = [], k + 1
    json.dump(dict(region='earth', release=rel, meta=meta('The Earth', 'XX'), units=units), open(os.path.join(a.out, 'earth.json'), 'w'), separators=(',', ':'))
    json.dump(dict(release=rel, pack=a.pack, packs=packs), open(os.path.join(a.out, 'packs.json'), 'w'), indent=1)
    print('%d cells, %d countries, %d packs (largest %s: %d buildings), %.0f s -> %s' % (len(units), len(by), len(packs),
          max(packs, key=lambda p: p['buildings'])['id'], max(p['buildings'] for p in packs), time.time() - t0, a.out))


if __name__ == '__main__':
    main()
