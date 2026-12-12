#!/usr/bin/env python3
"""tools/gar_houses.py : RUSSIA'S HOUSE REGISTER for a region (G2, notes/A_g2.md). The Federal Tax Service's state
address register (FIAS/GAR, open data) lists every house of a street with its number, but without coordinates. Stage 6
of the slice pipeline uses these lists to number the buildings that OpenStreetMap leaves without: a street's real
numbers, in order, along its unnumbered buildings (slice_build.py: gar_numbers).

  python3 tools/gar_houses.py --region novosibirsk --out <dir> [--date 2026.12.11]

The full register is one zip (~58 GB, a folder a subject of the federation): only the region's three files are read,
by HTTP byte ranges (~110 MB compressed for Novosibirsk): AS_ADDR_OBJ (the places and streets), AS_HOUSES (the
houses), AS_ADM_HIERARCHY (each house's path up through its street, its place and its district). Only the actual,
active records. Output: <out>/<region>_gar.parquet, one row a house: district, place (the nearest town or village
above it, with its type), plan (a garden association's or a quarter's name, when the street sits in one), street and
its type, number (as written: '12к2', '15/1', '2г') and n (its leading integer); ordered by district, place, plan,
street, n, number. And <out>/<region>_gar.json: the date, the counts.
"""
import argparse, collections, datetime, io, json, os, shutil, sys, time, urllib.error, urllib.request, zipfile
import xml.etree.ElementTree as ET

URL = 'https://fias-file.nalog.ru/downloads/%s/gar_xml.zip'
LEVEL_PLACE, LEVEL_PLAN, LEVEL_STREET = ('5', '6'), '7', '8'


class Ranged(io.RawIOBase):
    """A remote file read by HTTP byte ranges (zipfile seeks to its central directory, then to each member)."""
    def __init__(self, url):
        self.url, self.pos = url, 0
        self.size = int(urllib.request.urlopen(urllib.request.Request(url, method='HEAD'), timeout=60).headers['Content-Length'])
    def seekable(self): return True
    def readable(self): return True
    def tell(self): return self.pos
    def seek(self, o, whence=0):
        self.pos = o if whence == 0 else (self.pos + o if whence == 1 else self.size + o); return self.pos
    def readinto(self, b):
        n = min(len(b), self.size - self.pos)
        if n <= 0: return 0
        for k in range(6):
            try:
                r = urllib.request.Request(self.url, headers={'Range': 'bytes=%d-%d' % (self.pos, self.pos + n - 1)})
                d = urllib.request.urlopen(r, timeout=120).read(); break
            except (urllib.error.URLError, OSError) as e:
                if k == 5: raise
                print('  (retry: %r)' % e, flush=True); time.sleep(5 * (k + 1))
        b[:len(d)] = d; self.pos += len(d); return len(d)


def latest(date):
    """The newest full register on or before a date (published twice a week): the dated folder that has one."""
    d = datetime.date.today() if not date else datetime.date(*map(int, date.split('.')))
    for k in range(21):
        s = (d - datetime.timedelta(days=k)).strftime('%Y.%m.%d')
        try:
            urllib.request.urlopen(urllib.request.Request(URL % s, method='HEAD'), timeout=60); return s
        except urllib.error.HTTPError as e:
            if e.code != 404: raise
    raise SystemExit('no register found in the 21 days before %s' % d)


def records(f, tag):
    for _, e in ET.iterparse(f):
        if e.tag == tag: yield e.attrib; e.clear()


def main():
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from slice_build import REGIONS
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--region', required=True); ap.add_argument('--out', required=True)
    ap.add_argument('--date', default='', help='YYYY.MM.DD: the newest register on or before it (default: today)')
    ap.add_argument('--keep', action='store_true', help='keep the XML files')
    a = ap.parse_args()
    R = REGIONS[a.region]
    if 'gar' not in R: raise SystemExit('%s has no gar code (the subject of the federation) in slice_build.py' % a.region)
    t0 = time.time(); date = latest(a.date); x = os.path.join(a.out, 'gar_' + a.region); os.makedirs(x, exist_ok=True)
    z = zipfile.ZipFile(io.BufferedReader(Ranged(URL % date), 1 << 22))
    files = {}
    for i in z.infolist():
        for k in ('ADDR_OBJ', 'HOUSES', 'ADM_HIERARCHY'):
            if i.filename.startswith('%s/AS_%s_2' % (R['gar'], k)):
                files[k] = os.path.join(x, k + '.XML')
                with z.open(i) as f, open(files[k], 'wb') as o: shutil.copyfileobj(f, o, 1 << 22)
                print('  %s: %.0f MB (%.0f MB fetched), %.0f s' % (i.filename, i.file_size / 1e6, i.compress_size / 1e6, time.time() - t0), flush=True)
    if len(files) < 3: raise SystemExit('the register %s has no files for subject %s' % (date, R['gar']))
    obj = {}
    for r in records(files['ADDR_OBJ'], 'OBJECT'):
        if r.get('ISACTUAL') == '1' and r.get('ISACTIVE') == '1': obj[r['OBJECTID']] = (r['LEVEL'], r.get('TYPENAME', ''), r.get('NAME', ''))
    houses = {}
    for r in records(files['HOUSES'], 'HOUSE'):
        if r.get('ISACTUAL') == '1' and r.get('ISACTIVE') == '1' and r.get('HOUSENUM'): houses[r['OBJECTID']] = r['HOUSENUM'].strip()
    rows, lev = [], collections.Counter()
    for r in records(files['ADM_HIERARCHY'], 'ITEM'):
        h = r['OBJECTID']
        if r.get('ISACTIVE') != '1' or h not in houses: continue
        up = [obj[i] for i in r.get('PATH', '').split('.')[:-1] if i in obj]
        dist = next((o for o in up if o[0] in ('2', '3')), ('', '', ''))
        place = next((o for o in reversed(up) if o[0] in LEVEL_PLACE), None)
        plan = next((o for o in reversed(up) if o[0] == LEVEL_PLAN), None)
        street = next((o for o in reversed(up) if o[0] == LEVEL_STREET), None)
        lev[(place is not None, plan is not None, street is not None)] += 1
        num = houses.pop(h)
        n = int(num[:len(num) - len(num.lstrip('0123456789'))] or 0) if num[:1].isdigit() else None
        rows.append((dist[2], place[2] if place else None, place[1] if place else None, plan[2] if plan else None, plan[1] if plan else None,
                     street[2] if street else None, street[1] if street else None, num, n))
    import csv, duckdb
    cf = os.path.join(x, 'houses.csv')   # (DuckDB reads a CSV in a moment; row by row inserts take minutes)
    with open(cf, 'w', newline='', encoding='utf-8') as o: csv.writer(o).writerows(rows)
    con = duckdb.connect()
    con.execute("""CREATE TABLE g AS SELECT * FROM read_csv('%s', header = false, quote = '"', columns = {'district': 'VARCHAR',
                   'place': 'VARCHAR', 'place_type': 'VARCHAR', 'plan': 'VARCHAR', 'plan_type': 'VARCHAR', 'street': 'VARCHAR',
                   'street_type': 'VARCHAR', 'number': 'VARCHAR', 'n': 'INTEGER'})""" % cf.replace('\\', '/'))
    out = os.path.join(a.out, a.region + '_gar.parquet')
    con.execute("""COPY (SELECT * FROM g ORDER BY district, place NULLS FIRST, plan NULLS FIRST, street NULLS FIRST, n NULLS FIRST, number)
                   TO '%s' (FORMAT parquet, COMPRESSION zstd)""" % out.replace('\\', '/'))
    c = dict(houses=len(rows), on_streets=sum(v for k, v in lev.items() if k[2]), in_places=sum(v for k, v in lev.items() if k[0]),
             numbered=con.execute('SELECT count(*) FROM g WHERE n > 0').fetchone()[0],
             streets=con.execute('SELECT count(*) FROM (SELECT DISTINCT district, place, plan, street FROM g WHERE street IS NOT NULL)').fetchone()[0])
    json.dump(dict(region=a.region, subject=R['gar'], register=date, source='FIAS/GAR (Federal Tax Service of Russia)', counts=c,
                   seconds=round(time.time() - t0)), open(os.path.join(a.out, a.region + '_gar.json'), 'w'), indent=1)
    if not a.keep: shutil.rmtree(x)
    print('%s: register %s, %s, %.1f MB, %.0f s' % (a.region, date, json.dumps(c), os.path.getsize(out) / 1e6, time.time() - t0))


if __name__ == '__main__':
    main()
