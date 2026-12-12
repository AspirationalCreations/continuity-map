#!/usr/bin/env bash
# One shard of a region's cells, on a GitHub runner (cells.yml): each cell extracted from Overture and derived
# (tools/slice_build.py), its outputs kept (extract.json, derive.json or empty.json, area.parquet, out/*.ndjson.gz) in
# OUT/<release>/<cell>/ and its raw downloads deleted. Cells listed in DONE (one id a line) are skipped. New cells stop
# starting after BUDGET seconds, so the job ends inside GitHub's 6 hours. Shards are dealt by size (largest first),
# so they take about the same time.
#   run_cells.sh <region> <release> <shard> <shards> <data> <out> [done-file]
set -u
REGION=$1 RELEASE=$2 SHARD=$3 SHARDS=$4 DATA=$5 OUT=$6 DONE=${7:-/dev/null} BUDGET=${BUDGET:-18000}
mkdir -p "$DATA/$RELEASE/regions" "$OUT/$RELEASE"
cp "regions/$REGION.json" "$DATA/$RELEASE/regions/"
CELLS=$(python3 - "$DATA/$RELEASE/regions/$REGION.json" "$SHARD" "$SHARDS" "$DONE" <<'PY'
import json, os, sys
units = json.load(open(sys.argv[1]))['units']
done = set(l.strip() for l in open(sys.argv[4]) if l.strip()) if os.path.exists(sys.argv[4]) else set()
units.sort(key=lambda u: (-u.get('est_buildings', 0), u['id']))
print(' '.join(u['id'] for i, u in enumerate(units) if i % int(sys.argv[3]) == int(sys.argv[2]) and u['id'] not in done))
PY
) || { echo "could not list the shard's cells"; exit 1; }
echo "shard $SHARD/$SHARDS: ${CELLS:-nothing to do}"
FAILED=0
for c in $CELLS; do
  if [ "$SECONDS" -gt "$BUDGET" ]; then echo "time budget spent: $c and later left for the next run"; break; fi
  python3 -u tools/slice_build.py --region "$REGION" --only "$c" --release "$RELEASE" --data "$DATA" --min-free 0 2>&1 | grep -v '▕'
  d="$DATA/$RELEASE/$c"
  if [ -f "$d/derive.json" ] || [ -f "$d/empty.json" ]; then
    mkdir -p "$OUT/$RELEASE/$c"
    for f in extract.json derive.json empty.json area.parquet; do [ -f "$d/$f" ] && cp "$d/$f" "$OUT/$RELEASE/$c/"; done
    # (the stage outputs gzipped, ~5x smaller on Drive: slice_region.js reads .ndjson.gz as .ndjson)
    [ -d "$d/out" ] && cp -r "$d/out" "$OUT/$RELEASE/$c/" && gzip -6 "$OUT/$RELEASE/$c/out/"*.ndjson
    mkdir -p "$OUT/$RELEASE/_done" && : > "$OUT/$RELEASE/_done/$c"   # (cells.yml's list job reads these markers)
    echo "kept $c: $(du -sh "$OUT/$RELEASE/$c" | cut -f1)"
  else
    echo "FAILED $c (logged in regions/$REGION.log; retried on the next run)"; FAILED=$((FAILED + 1))
  fi
  rm -rf "$d"
done
cp "$DATA/$RELEASE/regions/$REGION.log" "$OUT/$RELEASE/$REGION.shard$SHARD.log" 2>/dev/null || true
[ "$FAILED" -eq 0 ] || { echo "$FAILED cells failed"; exit 1; }
