#!/usr/bin/env python3
"""tools/osm_lanes.py : OPENSTREETMAP'S LANES FOR A REGION'S STREETS (2026-12-29; notes/A_ground.md, Streets 3 and 4).

Overture has no lanes: no number, no turns, no bus lanes, no cycle lanes. Its segments name the OpenStreetMap ways they are made of (stage 02's
ways.parquet: `slice_build.py --region R --stage extract --themes ways`), so the lane tags join by id and nothing is matched by geometry.

  python3 tools/osm_lanes.py --region london [--release 2026-11-18.0] [--date 2026-11-10]

writes tools/fixtures/lanes/<region>.csv.gz (committed; the same bytes for the same answers): a line a way, sorted: its id, then its tags, k=v, parted by commas.
Which ways: those Overture's release names in the region's box (read from its public bucket). Their tags: ONE query of an Overpass server (made for such reading; --url another
one) as the map stood on --date. Trunk to tertiary roads and unclassified ones; residential streets are left out (few have lanes mapped). Only the tags
in KEEP are asked to be stored, never who mapped them. The Soviet Union's cities: what came after 1991 stays out (SOVIET): ways with a later start_date, and the bus lanes and painted cycle
lanes, which came there in the 2000s and 2010s.
slice_build.py reads all the files (table()) and stage 12 writes the lanes. --selftest: the tags' reading, no network. Data: OpenStreetMap contributors, ODbL-1.0.
"""
import argparse, glob, gzip, io, json, os, re, sys, time, urllib.error, urllib.parse, urllib.request

KEEP = re.compile(r'^(lanes|turn:lanes|bus:lanes|psv:lanes|lanes:bus|lanes:psv|busway|access:lanes|motor_vehicle:lanes|vehicle:lanes)(:(forward|backward|both_ways|left|right|both))?$|^oneway$|^bicycle:lanes(:(forward|backward))?$|^cycleway(:(left|right|both))?(:(lane|oneway|width))?$')
CLASSES = "('trunk', 'primary', 'secondary', 'tertiary', 'unclassified')"
LEFT = ('GB', 'IE', 'JP', 'AU', 'NZ', 'IN', 'ZA', 'MT', 'CY')   # (they drive on the left)
UA = 'continuity-asset-tool/0.1'
SOVIET = ('RU', 'BY', 'UA', 'KZ', 'UZ', 'GE', 'AM', 'AZ', 'LV', 'LT', 'EE', 'MD', 'KG', 'TJ', 'TM')
FIX = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fixtures', 'lanes')


TURN = {'through': 's', 'left': 'l', 'sharp_left': 'l', 'slight_left': 'l', 'right': 'r', 'sharp_right': 'r', 'slight_right': 'r'}


def lanes(t, left_hand):
    """a way's lanes from its tags: 'forward/backward', each direction's lanes parted by '|' from its driver's left: the arrows' letters (l, s, r), '.' none
    painted, '-' the map does not say; + 'b' a bus lane; a cycle lane painted on the roadway is one of its own: 'c' (a whole line) or 'd' (an advisory one, dashed) and its width in
    decimeters where tagged ('c18'); None where the tags do not say how many each way has. Nothing is guessed but one rule: an even number is
    shared equally, and a bus lane tagged without its place is the curb's. A street with a cycle lane and no number of lanes: one each way, or one (an ESTIMATE)"""
    num = lambda k: int(t[k]) if re.fullmatch(r'[1-9]', t.get(k, '')) else None
    ow = t.get('oneway'); one = ow in ('yes', '1', 'true', '-1', 'reverse'); split = lambda k: t[k].split('|') if k in t else None
    N, n = num('lanes'), {'f': num('lanes:forward'), 'b': num('lanes:backward')}
    arr = lambda base, d: split('%s:%s' % (base, 'forward' if d == 'f' else 'backward')) or (split(base) if one and d == 'f' else None)
    side = lambda s: next((t[k] for k in ('busway:' + s, 'busway:both', 'busway') if k in t), None)
    near, far = ('left', 'right') if left_hand else ('right', 'left')   # (the curbs of the forward and of the backward traffic)
    # the cycle lanes by side: (its letter and width, against the traffic of a one-way street); by the lanes' own list (bicycle:lanes) where it counts them
    def cyc(s):
        ks = ['cycleway:' + s, 'cycleway:both'] + (['cycleway'] if not one or s == (far if t.get('cycleway') == 'opposite_lane' else near) else [])
        k = next((k for k in ks if k in t), None)
        if not k or t[k] not in ('lane', 'opposite_lane') or t.get(k + ':lane') in ('pictogram', 'shared_lane', 'no'): return None
        w = t.get(k + ':width', ''); w = float(w) if re.fullmatch(r'[0-9]([.][0-9]+)?', w) else 0
        return ('d' if t.get(k + ':lane') in ('advisory', 'soft_lane') else 'c') + ('%d' % round(min(w, 3) * 10) if w >= 1 else ''), one and (t[k] == 'opposite_lane' or t.get(k + ':oneway') == '-1')
    CY = {'near': cyc(near), 'far': cyc(far)}
    if (CY['near'] or CY['far']) and not any(re.match('lanes|turn:|bus|psv', k) for k in t): N = 1 if one else 2
    if one:
        opp = 'opposite_lane' in (side('left'), side('right')) or n['b'] or num('lanes:psv:backward') or num('lanes:bus:backward')
        n['b'] = (n['b'] or 1) if opp else 0
        n['f'] = n['f'] or (max(1, N - n['b']) if N else len(arr('turn:lanes', 'f') or arr('bus:lanes', 'f') or arr('psv:lanes', 'f') or []) or None)
    else:
        for d in 'fb': n[d] = n[d] or len(arr('turn:lanes', d) or arr('bus:lanes', d) or arr('psv:lanes', d) or []) or None
        mid = num('lanes:both_ways') or 0
        if N and mid: return None   # (a middle lane for both: not drawn yet)
        if N and n['f'] and not n['b'] and N > n['f']: n['b'] = N - n['f']
        elif N and n['b'] and not n['f'] and N > n['b']: n['f'] = N - n['b']
        elif N and not n['f'] and not n['b']:
            if N % 2 == 0: n['f'] = n['b'] = N // 2
            elif N > 1:   # (an odd number: the direction with the only bus lane has one more)
                b = [any(num('%s:%s' % (k, w)) for k in ('lanes:psv', 'lanes:bus')) or side(c) == 'lane' for w, c in (('forward', near), ('backward', far))]
                if b[0] != b[1]: n['f'], n['b'] = (N // 2 + 1, N // 2) if b[0] else (N // 2, N // 2 + 1)
    if not n['f'] or n['b'] is None or n['f'] + n['b'] > 9: return None
    out = []
    for d in 'fb':
        w, c = ('forward', near) if d == 'f' else ('backward', far); bus = [False] * n[d]
        C = [CY[x][0] for x in ('near', 'far') if CY[x] and CY[x][1]] if one and d == 'b' else []
        if not n[d]: out.append('|'.join(C)); continue
        # (bicycle:lanes with more places than lanes: the cycle lanes lie among them, the other lists count them too)
        BL = arr('bicycle:lanes', d); at_c = [i for i, x in enumerate(BL) if x == 'designated'] if BL else []
        if not at_c or len(BL) != n[d] + len(at_c): at_c = []
        arr1 = lambda base: (lambda a: [x for i, x in enumerate(a) if i not in at_c] if a and at_c and len(a) == len(BL) else a)(arr(base, d))
        A = [a for a in (arr1('bus:lanes'), arr1('psv:lanes')) if a and len(a) == n[d]]
        if A: bus = [any(a[i] in ('designated', 'only') for a in A) for i in range(n[d])]
        else:
            k = num('lanes:psv:' + w) or num('lanes:bus:' + w) or (num('lanes:psv') or num('lanes:bus') if one and d == 'f' else None) or 0
            v = side(c) if d == 'f' or not one else 'lane' if 'opposite_lane' in (side('left'), side('right')) else None
            at = 0 if left_hand else -1
            if one and d == 'f' and v != 'lane' and side(far) == 'lane': v, at = 'lane', -1 - at   # (a one-way street's bus lane on its other side)
            if k or v == 'lane':
                if not A and v == 'lane' and d == 'f' and n[d] == 1 and not k: n[d] = 2; bus = [False, False]   # (one lane and a bus lane beside it)
                k = min(max(k, 1), n[d])
                for i in range(k): bus[i if at == 0 else -1 - i] = True
        T = arr1('turn:lanes'); T = T if T and len(T) == n[d] else None
        L = [(('' if T is None else ''.join(x for x in 'lsr' if x in [TURN.get(y) for y in T[i].split(';')])) or ('-' if T is None else '.')) + ('b' if bus[i] else '') for i in range(n[d])]
        if at_c:
            for i in at_c: L.insert(i, 'c')
        elif one and d == 'f':   # (each on its own side)
            for x in ('near', 'far'):
                if CY[x] and not CY[x][1]: L.insert(0 if (x == 'near') == left_hand else len(L), CY[x][0])
        elif not one and CY['near' if d == 'f' else 'far']: L.insert(0 if left_hand else len(L), CY['near' if d == 'f' else 'far'][0])
        out.append('|'.join(L + C))
    if ow in ('-1', 'reverse'): out.reverse()
    return '/'.join(out)


def selftest():
    for t, lh, want in [
        ({'lanes': '2', 'oneway': 'yes'}, 0, '-|-/'), ({'lanes': '4'}, 0, '-|-/-|-'), ({'lanes': '3'}, 0, None), ({'lanes': '1'}, 0, None), ({}, 0, None),
        ({'lanes': '3', 'lanes:forward': '2', 'turn:lanes:forward': 'left|through;right'}, 0, 'l|sr/-'),
        ({'lanes': '3', 'oneway': 'yes', 'psv:lanes': 'yes|yes|designated', 'turn:lanes': 'none|through|right'}, 0, '.|s|rb/'),
        ({'lanes': '3', 'busway:left': 'lane'}, 1, '-b|-/-'), ({'lanes': '3', 'busway:right': 'lane'}, 1, '-/-b|-'), ({'lanes': '3', 'busway:right': 'lane'}, 0, '-|-b/-'),
        ({'lanes': '2', 'oneway': 'yes', 'busway:left': 'lane'}, 1, '-b|-/'), ({'lanes': '2', 'oneway': 'yes', 'busway:left': 'lane'}, 0, '-b|-/'), ({'lanes': '2', 'oneway': 'yes', 'busway:left': 'opposite_lane'}, 0, '-/-b'),
        ({'lanes': '2', 'oneway': '-1'}, 0, '/-|-'), ({'lanes': '2', 'oneway': 'yes', 'turn:lanes': 'left|through|right'}, 0, '-|-/'), ({'lanes': '3', 'lanes:both_ways': '1'}, 0, None),
        ({'lanes': '2', 'cycleway:both': 'lane', 'cycleway:both:lane': 'advisory'}, 0, '-|d/-|d'), ({'lanes': '2', 'cycleway:right': 'lane', 'cycleway:right:width': '1.8'}, 0, '-|c18/-'), ({'lanes': '2', 'cycleway:left': 'lane'}, 1, 'c|-/-'),
        ({'oneway': 'yes', 'cycleway:left': 'lane', 'cycleway:left:oneway': '-1', 'cycleway:right': 'lane'}, 0, '-|c/c'), ({'oneway': 'yes', 'cycleway': 'opposite_lane'}, 0, '-/c'), ({'lanes': '2', 'oneway': 'yes', 'cycleway:left': 'lane'}, 0, 'c|-|-/'),
        ({'cycleway:both': 'lane'}, 0, '-|c/-|c'), ({'lanes': '2', 'cycleway:right': 'lane', 'cycleway:right:lane': 'pictogram'}, 0, '-/-'), ({'lanes': '2', 'cycleway:right': 'track'}, 0, '-/-'),
        ({'lanes': '2', 'oneway': 'yes', 'turn:lanes': 'through|none|right', 'bicycle:lanes': 'no|designated|no', 'cycleway:right': 'lane'}, 0, 's|c|r/')]:
        got = lanes(t, lh)
        if got != want: raise SystemExit('selftest: %s (%s): %s, not %s' % (t, 'left' if lh else 'right', got, want))
    assert tags({'lanes': '2', 'cycleway:right': 'separate', 'oneway': 'no', 'name': 'x', 'busway': 'lane'}, 'AT') == {'busway': 'lane', 'lanes': '2'}
    assert tags({'lanes': '2', 'cycleway:right': 'lane', 'busway': 'lane', 'lanes:bus': '1', 'turn:lanes': 'left|right'}, 'RU') == {'lanes': '2', 'turn:lanes': 'left|right'} and tags({'lanes': '6', 'start_date': '2003'}, 'RU') == {}
    assert read_line(line(12, {'lanes': '2', 'turn:lanes': 'left;through|right'})) == (12, {'lanes': '2', 'turn:lanes': 'left;through|right'})
    print('selftest: passed')


def tags(t, country):
    """the tags kept of a way's: KEEP's, less what says nothing (no, separate) and, in the Soviet Union, what came after 1991"""
    k = {k: v for k, v in sorted(t.items()) if KEEP.match(k) and v not in ('no', 'separate', 'none') and not re.search(r'[,=\n]', v) and len(v) < 200}
    k = {a: v for a, v in k.items() if not a.startswith('cycleway') or re.search(':(lane|oneway|width)$', a) or v in ('lane', 'opposite_lane')}
    sub = [a for a in k if re.match(r'cycleway.*:(lane|oneway|width)$', a) and re.sub(':(lane|oneway|width)$', '', a) not in k]
    for a in sub: del k[a]
    if country in SOVIET:
        y = re.search(r'\b(1[6-9]|20)[0-9][0-9]\b', t.get('start_date', ''))
        if y and int(y.group(0)) > 1991: return {}
        k = {a: v for a, v in k.items() if not re.search('bus|psv|cycle', a)}
    return k if set(k) - {'oneway'} else {}


def line(way, k): return ','.join([str(way)] + ['%s=%s' % e for e in k.items()])


def read_line(l): p = l.rstrip('\n').split(','); return int(p[0]), dict(x.split('=', 1) for x in p[1:])


def table(country, ways=None):
    """every region's file read: [(way, ln)] for the ways asked for (a set; None: all), read as the country drives"""
    out = {}
    for f in sorted(glob.glob(os.path.join(FIX, '*.csv.gz'))):
        for l in gzip.open(f, 'rt', encoding='utf-8'):
            if ways is not None and int(l[:l.index(',')]) not in ways: continue
            w, k = read_line(l); ln = lanes(k, country in LEFT)
            if ln: out[w] = ln
    return sorted(out.items())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--region'); ap.add_argument('--selftest', action='store_true'); ap.add_argument('--release', default='2026-11-18.0'); ap.add_argument('--date', default='2026-11-10')
    ap.add_argument('--url', default='https://overpass.private.coffee/api/interpreter'); ap.add_argument('--ways', default='', help='a parquet file with the release\'s ways (way), in place of reading the bucket')
    ap.add_argument('--area', default='', help='the area.parquet of an area the page carries itself (Detroit, Moore County, Durbuy)'); a = ap.parse_args()
    if a.selftest: return selftest()
    if not a.region: ap.error('--region')
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); from slice_build import REGIONS, AREAS
    import duckdb; R = REGIONS.get(a.region) or AREAS[a.region]; b, m = R.get('box'), 0.004
    if not b: b = duckdb.execute('SELECT min(xmin), min(ymin), max(xmax), max(ymax) FROM read_parquet(?)', [a.area]).fetchone()   # (2026-12-29: an area the page carries itself has no box here: its area.parquet, --area)
    if a.ways: want = set(x[0] for x in duckdb.execute('SELECT DISTINCT way FROM read_parquet(?)', [a.ways]).fetchall())
    else:
        con = duckdb.connect(); con.execute("INSTALL spatial; LOAD spatial; INSTALL httpfs; LOAD httpfs; CREATE SECRET (TYPE s3, KEY_ID '', SECRET '', REGION 'us-west-2')")
        want = set(x[0] for x in con.execute("""SELECT DISTINCT CAST(regexp_extract(s.record_id, '^w([0-9]+)@', 1) AS BIGINT) FROM (SELECT unnest(sources) AS s
            FROM read_parquet('s3://overturemaps-us-west-2/release/%s/theme=transportation/type=segment/*.parquet') WHERE bbox.xmin <= %r AND bbox.xmax >= %r AND bbox.ymin <= %r AND bbox.ymax >= %r AND subtype = 'road' AND class IN %s)
            WHERE s.dataset = 'OpenStreetMap' AND regexp_matches(s.record_id, '^w[0-9]+@')""" % (a.release, b[2] + m, b[0] - m, b[3] + m, b[1] - m, CLASSES)).fetchall())
    q = '[out:json][timeout:170][date:"%sT00:00:00Z"];way[highway~"^(trunk|primary|secondary|tertiary|unclassified)(_link)?$"][~"^(lanes|turn|busway|bus|psv|cycleway|bicycle:lanes)"~"."](%r,%r,%r,%r);out tags;' % (a.date, b[1] - m, b[0] - m, b[3] + m, b[2] + m)
    for go in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(a.url, data=urllib.parse.urlencode({'data': q}).encode(), headers={'User-Agent': UA}), timeout=240) as r: d = json.loads(r.read().decode('utf-8', 'replace'))   # (a broken byte in a name, seen over Kyoto; the tags kept are plain ASCII)
            if d.get('remark'): raise SystemExit('the server: ' + d['remark'])   # (a query cut short answers in part)
            break
        except urllib.error.HTTPError as e:
            if e.code not in (429, 500, 502, 503, 504) or go == 3: raise
            time.sleep(60 * (go + 1))
    rows = {e['id']: tags(e.get('tags', {}), R['country']) for e in d['elements'] if e['id'] in want}; rows = sorted((w, k) for w, k in rows.items() if k)
    os.makedirs(FIX, exist_ok=True); out = os.path.join(FIX, a.region + '.csv.gz'); buf = io.BytesIO()
    with gzip.GzipFile(filename='', mode='wb', fileobj=buf, compresslevel=9, mtime=0) as z: z.write(''.join(line(w, k) + '\n' for w, k in rows).encode())
    open(out, 'wb').write(buf.getvalue()); L = [lanes(k, R['country'] in LEFT) or '' for _, k in rows]; c = lambda q: sum(1 for l in L if re.search(q, l))
    print('  %s: %d ways of the release, %d with lane tags, %d read (turns %d, bus %d, cycle lanes %d), %d KB' % (a.region, len(want), len(rows), c('/'), c('[lsr]'), c('b'), c('[cd]'), len(buf.getvalue()) // 1024))


if __name__ == '__main__': main()
