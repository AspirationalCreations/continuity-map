#!/usr/bin/env python3
"""tools/osm_addresses.py : OPENSTREETMAP'S HOUSE NUMBERS FOR A REGION (G2, after proving run 2; notes/A_g2.md).

Overture's addresses theme has none where no open register feeds it (Russia: ~3 points in Novosibirsk Oblast), but
OpenStreetMap's mappers tag house numbers on buildings and entrances there (addr:housenumber with addr:street, or
addr:place in a village). This tool turns a Geofabrik extract into one address table for a region, in the addresses
theme's columns, so stage 02 adds its points to a cell's addresses.parquet and stage 06 numbers the seeds by them
(a point inside a footprint, else the ranges along its street) as it does Overture's.

  python3 tools/osm_addresses.py --region novosibirsk --out <data>/osm [--pbf <file>] [--keep]

  1. the region's Geofabrik extract (REGIONS[r]['osm'] in slice_build.py, e.g. russia/siberian-fed-district),
     fetched into <out>/pbf/ unless --pbf names one; its date is the file's own replication timestamp
  2. osmium: cut to the region's box, then the objects with addr:housenumber (nodes, ways, relations)
  3. osmium export to GeoJSON lines, then DuckDB: a point a feature (a building's point on its surface), the number,
     the street (addr:street, else addr:place), the unit, the postcode, the city; sorted by id
  4. <out>/<region>.parquet (id osm:n123 / osm:w123 / osm:r123, number, street, unit, postcode, postal_city, src,
     lic, geometry, bbox) and <out>/<region>.json (the extract's date and counts)

Same bytes on a rerun from the same extract (the order and every choice are fixed); a new extract is a new date in
the json. Needs osmium-tool and python3 with duckdb (2.x, spatial). Data: OpenStreetMap contributors, ODbL-1.0.
"""
import argparse, importlib.util, json, os, shutil, subprocess, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
GEOFABRIK = 'https://download.geofabrik.de/%s-latest.osm.pbf'


def regions():
    sp = importlib.util.spec_from_file_location('slice_build', os.path.join(HERE, 'slice_build.py'))
    sb = importlib.util.module_from_spec(sp); sp.loader.exec_module(sb)
    return sb.REGIONS


def sh(*cmd):
    print('  $ ' + ' '.join(cmd), flush=True)
    subprocess.run(cmd, check=True)


def fetch(url, f):
    if os.path.exists(f): return
    os.makedirs(os.path.dirname(f), exist_ok=True); t = time.time()
    if shutil.which('curl'):
        # (curl tries the host's IPv4 and IPv6 addresses both and resumes: a runner without an IPv6 route failed in urllib)
        subprocess.run(['curl', '-fsSL', '--retry', '6', '--retry-all-errors', '--retry-delay', '10', '--connect-timeout', '30',
                        '-C', '-', '-A', 'continuity-map-pipeline', '-o', f + '.part', url], check=True)
    else:
        req = urllib.request.Request(url, headers={'User-Agent': 'continuity-map-pipeline'})
        with urllib.request.urlopen(req, timeout=600) as r, open(f + '.part', 'wb') as o:
            while True:
                b = r.read(1 << 22)
                if not b: break
                o.write(b)
    os.replace(f + '.part', f)
    print('  fetched %s: %.0f MB in %.0f s' % (url, os.path.getsize(f) / 1e6, time.time() - t), flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--region', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--pbf', default='', help='an extract already on disk (else Geofabrik\'s, by the region\'s osm key)')
    ap.add_argument('--keep', action='store_true', help='keep the intermediate files')
    a = ap.parse_args()
    R = regions().get(a.region)
    if not R: raise SystemExit('unknown region ' + a.region)
    if not a.pbf and not R.get('osm'): raise SystemExit('region %s has no osm extract (REGIONS[...]["osm"])' % a.region)
    t0 = time.time(); os.makedirs(a.out, exist_ok=True)
    pbf = a.pbf or os.path.join(a.out, 'pbf', R['osm'].replace('/', '_') + '.osm.pbf')
    if not a.pbf: fetch(GEOFABRIK % R['osm'], pbf)
    head = subprocess.run(['osmium', 'fileinfo', '-g', 'header.option.osmosis_replication_timestamp', pbf], capture_output=True, text=True).stdout.strip()
    work = os.path.join(a.out, 'work_' + a.region); os.makedirs(work, exist_ok=True)
    x0, y0, x1, y1 = R['box']
    cut, adr, gj = os.path.join(work, 'cut.osm.pbf'), os.path.join(work, 'addr.osm.pbf'), os.path.join(work, 'addr.geojsonseq')
    sh('osmium', 'extract', '--bbox', '%r,%r,%r,%r' % (x0, y0, x1, y1), '--strategy', 'complete_ways', '--overwrite', '-o', cut, pbf)
    sh('osmium', 'tags-filter', '--overwrite', '-o', adr, cut, 'nwr/addr:housenumber')
    sh('osmium', 'export', '--overwrite', '-f', 'geojsonseq', '-x', 'print_record_separator=false', '-a', 'type,id',
       '--geometry-types', 'point,polygon', '-o', gj, adr)
    import duckdb
    con = duckdb.connect(); con.execute('INSTALL spatial; LOAD spatial; SET geometry_always_xy = true;')
    out = os.path.join(a.out, a.region + '.parquet')
    P = lambda k: "nullif(trim(properties->>'%s'), '')" % k
    con.execute("""CREATE TABLE f AS SELECT
        'osm:' || left(properties->>'@type', 1) || (properties->>'@id') AS id, %s AS number, coalesce(%s, %s) AS street,
        %s AS unit, %s AS postcode, %s AS postal_city, ST_GeomFromGeoJSON(geometry::VARCHAR) AS g
      FROM read_json('%s', format = 'newline_delimited', columns = {properties: 'JSON', geometry: 'JSON'})""" % (
        P('addr:housenumber'), P('addr:street'), P('addr:place'), P('addr:unit'), P('addr:postcode'), P('addr:city'), gj.replace('\\', '/')))
    con.execute("""COPY (
        SELECT id, number, street, unit, postcode, postal_city, 'OpenStreetMap' AS src, 'ODbL-1.0' AS lic, p AS geometry,
               {'xmin': ST_X(p), 'ymin': ST_Y(p), 'xmax': ST_X(p), 'ymax': ST_Y(p)} AS bbox
        FROM (SELECT *, ST_SetCRS(CASE WHEN ST_GeometryType(g) = 'POINT' THEN g ELSE ST_PointOnSurface(g) END, 'OGC:CRS84') AS p FROM f
              WHERE number IS NOT NULL AND street IS NOT NULL AND NOT ST_IsEmpty(g))
        WHERE ST_X(p) BETWEEN %r AND %r AND ST_Y(p) BETWEEN %r AND %r
        ORDER BY id) TO '%s.part' (FORMAT parquet, COMPRESSION zstd)""" % (x0, x1, y0, y1, out.replace('\\', '/')))
    os.replace(out + '.part', out)
    c = con.execute("""SELECT count(*), count(*) FILTER (WHERE id LIKE 'osm:n%%'), count(*) FILTER (WHERE id LIKE 'osm:w%%'),
                              count(DISTINCT street), (SELECT count(*) FROM f WHERE number IS NOT NULL AND street IS NULL)
                       FROM read_parquet('%s')""" % out.replace('\\', '/')).fetchone()
    meta = dict(region=a.region, source='OpenStreetMap (%s)' % (os.path.basename(a.pbf) if a.pbf else 'Geofabrik ' + R['osm']), lic='ODbL-1.0',
                date=head, box=list(R['box']), addresses=c[0], nodes=c[1], ways=c[2], streets=c[3], no_street=c[4],
                bytes=os.path.getsize(out), seconds=round(time.time() - t0, 1))
    json.dump(meta, open(os.path.join(a.out, a.region + '.json'), 'w'), indent=1)
    print('  ' + json.dumps(meta), flush=True)
    if not a.keep:
        import shutil; shutil.rmtree(work)


if __name__ == '__main__':
    main()
