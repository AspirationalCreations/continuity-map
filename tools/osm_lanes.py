#!/usr/bin/env python3
"""tools/osm_lanes.py : OPENSTREETMAP'S LANES FOR A REGION'S STREETS (2026-12-29; notes/A_ground.md, Streets 3).

Overture has no lanes: no number, no turns, no bus lanes. Its segments name the OpenStreetMap ways they are made of and the
version it took (stage 02's ways.parquet: `slice_build.py --region R --stage extract --themes ways`), so their lane tags join by id
and nothing is matched by geometry.

  python3 tools/osm_lanes.py --region london --data <data> [--release 2026-11-18.0] [--pbf <a Geofabrik extract>]

  without --pbf: the OpenStreetMap API, the very versions Overture names (a rerun gives the same table): one request at a time, 500
    ways each, a second between them, the answers kept in <data>/osm/lanes_cache/. For a city's box only: that server is for mappers
  --selftest: the tags' reading checked, no network
  with --pbf: a Geofabrik extract read by osmium-tool, for whole regions (the ways as they stand on the extract's day)

Writes <data>/osm/<region>_lanes.parquet (way, k its kept tags as JSON, ln its lanes: see lanes(); sorted by way) and .json (counts). Trunk to tertiary roads
and unclassified ones; residential streets are left out (few have lanes mapped). Only the tags in KEEP are stored, never who mapped
them. slice_build.py's stage 12 writes the lanes. Data: OpenStreetMap contributors, ODbL-1.0.
"""
import argparse, json, os, re, subprocess, sys, time, urllib.error, urllib.request

KEEP = re.compile(r'^(lanes|turn:lanes|bus:lanes|psv:lanes|lanes:bus|lanes:psv|busway|access:lanes|motor_vehicle:lanes|vehicle:lanes)(:(forward|backward|both_ways|left|right|both))?$|^oneway$')
CLASSES = "('trunk', 'primary', 'secondary', 'tertiary', 'unclassified')"
LEFT = ('GB', 'IE', 'JP', 'AU', 'NZ', 'IN', 'ZA', 'MT', 'CY')   # (they drive on the left)
UA = 'continuity-asset-tool/0.1'


TURN = {'through': 's', 'left': 'l', 'sharp_left': 'l', 'slight_left': 'l', 'right': 'r', 'sharp_right': 'r', 'slight_right': 'r'}


def lanes(t, left_hand):
    """a way's lanes from its tags: 'forward/backward', each direction's lanes parted by '|' from its driver's left: the arrows' letters (l, s, r), '.' none
    painted, '-' the map does not say; + 'b' a bus lane; None where the tags do not say how many each way has. Nothing is guessed but one rule: an even number is
    shared equally, and a bus lane tagged without its place is the curb's"""
    num = lambda k: int(t[k]) if re.fullmatch(r'[1-9]', t.get(k, '')) else None
    ow = t.get('oneway'); one = ow in ('yes', '1', 'true', '-1', 'reverse'); split = lambda k: t[k].split('|') if k in t else None
    N, n = num('lanes'), {'f': num('lanes:forward'), 'b': num('lanes:backward')}
    arr = lambda base, d: split('%s:%s' % (base, 'forward' if d == 'f' else 'backward')) or (split(base) if one and d == 'f' else None)
    side = lambda s: next((t[k] for k in ('busway:' + s, 'busway:both', 'busway') if k in t), None)
    near, far = ('left', 'right') if left_hand else ('right', 'left')   # (the curbs of the forward and of the backward traffic)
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
        if not n[d]: out.append(''); continue
        A = [a for a in (arr('bus:lanes', d), arr('psv:lanes', d)) if a and len(a) == n[d]]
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
        T = arr('turn:lanes', d); T = T if T and len(T) == n[d] else None
        out.append('|'.join((('' if T is None else ''.join(x for x in 'lsr' if x in [TURN.get(y) for y in T[i].split(';')])) or ('-' if T is None else '.')) + ('b' if bus[i] else '') for i in range(n[d])))
    if ow in ('-1', 'reverse'): out.reverse()
    return '/'.join(out)


def selftest():
    for t, lh, want in [
        ({'lanes': '2', 'oneway': 'yes'}, 0, '-|-/'), ({'lanes': '4'}, 0, '-|-/-|-'), ({'lanes': '3'}, 0, None), ({'lanes': '1'}, 0, None), ({}, 0, None),
        ({'lanes': '3', 'lanes:forward': '2', 'turn:lanes:forward': 'left|through;right'}, 0, 'l|sr/-'),
        ({'lanes': '3', 'oneway': 'yes', 'psv:lanes': 'yes|yes|designated', 'turn:lanes': 'none|through|right'}, 0, '.|s|rb/'),
        ({'lanes': '3', 'busway:left': 'lane'}, 1, '-b|-/-'), ({'lanes': '3', 'busway:right': 'lane'}, 1, '-/-b|-'), ({'lanes': '3', 'busway:right': 'lane'}, 0, '-|-b/-'),
        ({'lanes': '2', 'oneway': 'yes', 'busway:left': 'lane'}, 1, '-b|-/'), ({'lanes': '2', 'oneway': 'yes', 'busway:left': 'lane'}, 0, '-b|-/'), ({'lanes': '2', 'oneway': 'yes', 'busway:left': 'opposite_lane'}, 0, '-/-b'),
        ({'lanes': '2', 'oneway': '-1'}, 0, '/-|-'), ({'lanes': '2', 'oneway': 'yes', 'turn:lanes': 'left|through|right'}, 0, '-|-/'), ({'lanes': '3', 'lanes:both_ways': '1'}, 0, None)]:
        got = lanes(t, lh)
        if got != want: raise SystemExit('selftest: %s (%s): %s, not %s' % (t, 'left' if lh else 'right', got, want))
    assert opl('w12 v1 dV Tlanes=2,name=a%20%b%2c%c Nn1,n2') == (12, {'lanes': '2', 'name': 'a b,c'})
    print('selftest: passed')


def tags(t): return {k: v for k, v in sorted(t.items()) if KEEP.match(k)}


def from_api(want, cache):
    os.makedirs(cache, exist_ok=True); out, n = {}, 0
    for i in range(0, len(want), 500):
        part = want[i:i + 500]; f = os.path.join(cache, '%d_%d_%d.json' % (part[0][0], part[-1][0], len(part)))
        if not os.path.exists(f):
            u = 'https://api.openstreetmap.org/api/0.6/ways.json?ways=' + ','.join('%dv%d' % w for w in part)
            for go in range(4):
                try:
                    with urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': UA}), timeout=120) as r: d = json.load(r)
                    break
                except urllib.error.HTTPError as e:
                    if e.code not in (429, 500, 502, 503, 504) or go == 3: raise
                    time.sleep(30 * (go + 1))
            json.dump({str(e['id']): tags(e.get('tags', {})) for e in d['elements']}, open(f + '.part', 'w')); os.replace(f + '.part', f); n += 1; time.sleep(1)
        out.update({int(k): v for k, v in json.load(open(f)).items()})
    print('  %d requests, the rest from the cache' % n); return out


def opl(line):
    """an OPL line of a way: its id and its tags (osmium's %xx% escapes)"""
    p = line.rstrip('\n').split(' '); T = [x[1:] for x in p if x[:1] == 'T']; dec = lambda s: re.sub(r'%([0-9a-fA-F]+)%', lambda m: chr(int(m.group(1), 16)), s)
    return int(p[0][1:]), dict([dec(y) for y in x.split('=', 1)] for x in (T[0].split(',') if T and T[0] else []))


def from_pbf(want, pbf):
    ids = set(w[0] for w in want); out = {}
    P = subprocess.Popen(['osmium', 'tags-filter', '-R', '-f', 'opl', '-o', '-', pbf, 'w/lanes', 'w/lanes:*', 'w/turn:lanes*', 'w/bus:lanes*', 'w/psv:lanes*', 'w/busway*'], stdout=subprocess.PIPE, text=True)
    for l in P.stdout:
        if l[0] == 'w':
            i, t = opl(l)
            if i in ids: out[i] = tags(t)
    if P.wait(): raise SystemExit('osmium failed')
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--region'); ap.add_argument('--data'); ap.add_argument('--selftest', action='store_true'); ap.add_argument('--release', default='2026-11-18.0'); ap.add_argument('--pbf', default='')
    a = ap.parse_args()
    if a.selftest: return selftest()
    if not a.region or not a.data: ap.error('--region and --data')
    import duckdb; sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    from slice_build import REGIONS
    lh = REGIONS[a.region]['country'] in LEFT
    rel = os.path.join(a.data, a.release); units = [u['id'] for u in json.load(open(os.path.join(rel, 'regions', a.region + '.json')))['units']]
    fs = [f for f in (os.path.join(rel, u, 'ways.parquet') for u in units) if os.path.exists(f)]
    if not fs: raise SystemExit('no ways.parquet: slice_build.py --region %s --stage extract --themes ways' % a.region)
    want = duckdb.execute('SELECT way, max(ver) FROM read_parquet(?) WHERE class IN %s GROUP BY way ORDER BY way' % CLASSES, [fs]).fetchall()
    got = from_pbf(want, a.pbf) if a.pbf else from_api(want, os.path.join(a.data, 'osm', 'lanes_cache'))
    rows = [(w, json.dumps(got[w], ensure_ascii=False), lanes(got[w], lh)) for w, _ in want if set(got.get(w, {})) - {'oneway'}]
    out = os.path.join(a.data, 'osm', a.region + '_lanes.parquet'); os.makedirs(os.path.dirname(out), exist_ok=True)
    nd = out + '.ndjson'; open(nd, 'w').write(''.join(json.dumps({'way': w, 'k': k, 'ln': l}, ensure_ascii=False) + '\n' for w, k, l in rows))
    duckdb.execute("COPY (SELECT way, k, ln FROM read_json('%s', format = 'newline_delimited', columns = {way: 'BIGINT', k: 'VARCHAR', ln: 'VARCHAR'}) ORDER BY way) TO '%s' (FORMAT parquet, COMPRESSION zstd)" % (nd, out)); os.remove(nd)
    c = lambda q: sum(1 for w, k, l in rows if re.search(q, l or ''))
    meta = dict(region=a.region, source='OpenStreetMap (%s)' % (os.path.basename(a.pbf) if a.pbf else "the API, Overture's versions"), lic='ODbL-1.0', ways=len(want), with_lanes=len(rows), read=c('/'), turns=c('[lsr]'), bus=c('b'))
    json.dump(meta, open(out.replace('.parquet', '.json'), 'w'), indent=1); print('  ' + json.dumps(meta))


if __name__ == '__main__': main()
