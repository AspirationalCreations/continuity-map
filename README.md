# continuity-map

The map pipeline of a browser game: open map data from [Overture Maps](https://overturemaps.org) turned into compact
vector tile archives (PMTiles), built cell by cell on GitHub Actions. Only the pipeline lives here; the game does not.

- `tools/slice_build.py` and `tools/slice/*.sql`: extract an area from Overture's GeoParquet (DuckDB, read
  anonymously from the public S3 bucket) and derive its buildings, roads, addresses, places and land use.
- `tools/earth_cells.py`: the Earth cut into cells of at most N buildings, from Overture's parquet footers.
- `tools/slice_tiles.js`, `tools/slice_region.js`, `tools/pmtiles_writer.js`: the tiles and the archives.
- `tools/osm_lanes.py`: the lane tags of a region's streets from OpenStreetMap, kept in `tools/fixtures/lanes/`.
- `tools/osm_addresses.py`: a region's house numbers from OpenStreetMap (a Geofabrik extract, osmium), where
  Overture has none (Russia).
- `.github/workflows/cells.yml`: a region's cells on 20 runners at once (Actions → Cells → Run workflow);
  `region.yml`: its archives; `osm.yml`: its OpenStreetMap addresses (before cells.yml).

Map data © Overture Maps Foundation and its sources (ODbL, CDLA Permissive 2.0 and others: see overturemaps.org);
house numbers and the streets' lanes (`tools/fixtures/lanes/`) © OpenStreetMap contributors (ODbL).
Derived tables in `tools/fixtures/`: Istanbul's roof kinds, read off astronaut photographs (public domain; courtesy of the Earth Science and Remote Sensing
Unit, NASA Johnson Space Center); Tokyo's, Kyoto's and Osaka's building heights and uses, processed from Project PLATEAU, Ministry of Land,
Infrastructure, Transport and Tourism, Japan (www.mlit.go.jp/plateau; Public Data License 1.0); Auckland's, Wellington's and Christchurch's
walls, roofs and green ground, measured from Toitū Te Whenua Land Information New Zealand's elevation models and aerial
photographs (CC BY 4.0); Melbourne's roofs and building parts, from the City of Melbourne's Open Data (2023 Building Footprints, data.melbourne.vic.gov.au, CC BY 4.0); Seoul's building register, from the Seoul Metropolitan Government's Seoul Open Data Plaza (data.seoul.go.kr, OA-22424);
Toronto's, Montreal's and Ottawa's walls, roofs and green ground, from Natural Resources Canada's elevation models and the two cities' open data (contains information licensed under the Open Government Licence – Canada
and – Toronto; Ville de Montréal, CC BY 4.0).
This repository is a copy kept in step by a sync script; changes are made at the source.
