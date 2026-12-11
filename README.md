# continuity-map

The map pipeline of a browser game: open map data from [Overture Maps](https://overturemaps.org) turned into compact
vector tile archives (PMTiles), built cell by cell on GitHub Actions. Only the pipeline lives here; the game does not.

- `tools/slice_build.py` and `tools/slice/*.sql`: extract an area from Overture's GeoParquet (DuckDB, read
  anonymously from the public S3 bucket) and derive its buildings, roads, addresses, places and land use.
- `tools/earth_cells.py`: the Earth cut into cells of at most N buildings, from Overture's parquet footers.
- `tools/slice_tiles.js`, `tools/slice_region.js`, `tools/pmtiles_writer.js`: the tiles and the archives.
- `tools/osm_addresses.py`: a region's house numbers from OpenStreetMap (a Geofabrik extract, osmium), where
  Overture has none (Russia).
- `.github/workflows/cells.yml`: a region's cells on 20 runners at once (Actions → Cells → Run workflow);
  `region.yml`: its archives; `osm.yml`: its OpenStreetMap addresses (before cells.yml).

Map data © Overture Maps Foundation and its sources (ODbL, CDLA Permissive 2.0 and others: see overturemaps.org);
house numbers © OpenStreetMap contributors (ODbL).
This repository is a copy kept in step by a sync script; changes are made at the source.
