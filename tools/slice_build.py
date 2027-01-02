#!/usr/bin/env python3
"""tools/slice_build.py : THE VERTICAL SLICE'S PIPELINE (0.8.1, the slice track; notes/A_slice.md).

Overture Maps (GeoParquet on its public S3 bucket) -> DuckDB (spatial, httpfs) -> per-area tables -> our own
.pmtiles archives (tools/slice_tiles.js, tools/pmtiles_writer.js). Python drives DuckDB because DuckDB's python
module is what the build machine has; every stage is a SQL file in tools/slice/ (NN_<stage>.sql), run in order with
${VAR}s filled in from the area's row below.

  python3 tools/slice_build.py [--stage extract|derive|tiles|all] [--areas moore,durbuy,detroit]
                               [--release 2026-11-18.0] [--data /home/claude/mapdata/overture]

  extract   (network; --themes places,water fetches only those files again) stages 01-02: the area's division boundary, then its raw extracts, one parquet a theme, in
            <data>/<release>/<area>/ (never in the repository). Every read filters on the bbox columns first: only
            the area's row groups are fetched. The bytes fetched are counted from DuckDB's HTTP log (extract.json).
            0.8.3 (B2): a US area also gets the Census Bureau's TIGER/Line address ranges of its county
            (tl_<year>_<fips>_addrfeat.zip from www2.census.gov, kept in <data>/tiger/<year>/), cut to the area as
            tiger.parquet (--themes tiger fetches only them).
            0.8.4 (B3): every area gets GHSL's built-up surface for 1975 and 2020 (the JRC's 10-degree tiles, kept in
            <data>/ghsl/R2023A/; needs rasterio), cut to the area as ghsl.csv (--themes ghsl fetches only it).
  derive    (local) stages 03-08 over those files: buildings, outbuildings folded, roads kept, address ranges, seeds
            packed (src/data/seed_format.js's layout), settlements and the search rows; written as NDJSON for the
            tiler in <data>/<release>/<area>/out/ (derive.json: the counts).
  tiles     node tools/slice_tiles.js: the archives and the search index into tools/fixtures/slice/ (committed;
            node tools/build.js copies them beside the page, dist/map/).

Needs: python3 with duckdb (2.x; the spatial and httpfs extensions install on first use), node. The bucket is read
anonymously (an empty S3 secret: the machine's own AWS keys, if any, are not for this bucket).
"""
import shutil
import argparse, collections, json, math, os, re, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SQL = os.path.join(ROOT, 'tools', 'slice')
BUCKET = 's3://overturemaps-us-west-2/release/'

# The three areas (MASTER_SPEC 7, phase 1). name/subtype/country select the division; lon/lat is a point inside it.
# style: the region's palette and grammar (src/data/seed_format.js: 'us', 'be', 'su').
AREAS = {
    'moore':   dict(label='Moore County, Tennessee', name='Moore County', subtype='county', country='US', region='US-TN',
                    lon=-86.3741, lat=35.2862, style='us', tiger='47127'),
    'durbuy':  dict(label='Durbuy, Belgium', name='Durbuy', subtype='locality', country='BE', region='BE-WAL',
                    lon=5.4566, lat=50.3527, style='be'),
    'detroit': dict(label='Detroit, Michigan', name='Detroit', subtype='locality', country='US', region='US-MI',
                    lon=-83.0458, lat=42.3314, style='us', tiger='26163'),
}
# tiger: the county's FIPS code (state and county) for TIGER/Line's address ranges (B2): Moore County TN, Wayne County MI

# The scale test's regions (after 0.8.6): a region is run unit by unit (its counties or arrondissements), each unit an
# area of its own (id <prefix>_<name>), listed once from Overture's division_area into <data>/<release>/regions/.
REGIONS = {
    'michigan': dict(label='Michigan', country='US', region='US-MI', subtype='county', style='us', prefix='mi', fips='26',
                     box=(-90.45, 41.68, -82.1, 48.3)),
    'belgium':  dict(label='Belgium', country='BE', region=None, subtype='localadmin', style='be', prefix='be',
                     box=(2.5, 49.45, 6.45, 51.55)),
    # G2 (notes/A_g2.md): a region by cells: web-mercator tiles from tools/earth_cells.py (at most MAX buildings each,
    # by Overture's footers), each cut to the box; the area of a cell is its rectangle, not a division
    'benelux':  dict(label='Belgium and the Netherlands', country='BE', region=None, subtype='cell', style='be', prefix='bx',
                     box=(2.5, 49.45, 7.25, 53.6), cells=1000000),
    # G2 proving run 2: a Soviet region (large blocks, few named streets, Cyrillic names); the box is the oblast's;
    # osm: its Geofabrik extract, whose house numbers tools/osm_addresses.py adds (Overture has none in Russia); gar: its
    # subject's code in Russia's house register (tools/gar_houses.py: each street's numbers, for the buildings OSM leaves)
    'novosibirsk': dict(label='Novosibirsk Oblast', country='RU', region='RU-NVS', subtype='cell', style='su', prefix='nv',
                        box=(75.05, 53.25, 85.15, 57.25), cells=1000000, osm='russia/siberian-fed-district', gar='54'),
    # G2 proving run 3: the dense and the sparse end. The Nile delta (Cairo to the sea: Overture's machine-traced
    # footprints, villages wall to wall) and Sakha (Yakutia) (3 M km2, a few hundred thousand buildings)
    'nile':     dict(label='The Nile Delta', country='EG', region=None, subtype='cell', style='generic', prefix='nd',
                     box=(29.7, 29.8, 32.4, 31.65), cells=1000000),
    'sakha':    dict(label='Sakha (Yakutia)', country='RU', region='RU-SA', subtype='cell', style='su', prefix='sa',
                     box=(105.5, 55.4, 162.9, 77.2), cells=1000000, osm='russia/far-eastern-fed-district', gar='14'),
    # The landmark cities (2026-12-12): New York State (the city's towers to the farms; the box takes edges of New
    # Jersey, Pennsylvania, New England and Ontario), Washington DC with its inner suburbs, Rome (Roma Capitale)
    'newyork':  dict(label='New York State', country='US', region='US-NY', subtype='cell', style='us', prefix='ny',
                     box=(-79.77, 40.48, -71.85, 45.02), cells=1000000),
    'dc':       dict(label='Washington, DC', country='US', region='US-DC', subtype='cell', style='us', prefix='dc',
                     box=(-77.25, 38.78, -76.88, 39.02), cells=1000000),
    'rome':     dict(label='Rome', country='IT', region=None, subtype='cell', style='generic', prefix='ro',
                     box=(12.23, 41.65, 12.86, 42.10), cells=1000000),
    # (2026-12-21) divided Berlin whole: the ring of the Wall (13.11-13.63, 52.38-52.66) and the city about it, Potsdam's edge
    'berlin':   dict(label='Berlin', country='DE', region=None, subtype='cell', style='generic', prefix='bl',
                     box=(13.08, 52.33, 13.77, 52.69), cells=1000000),
    'london':   dict(label='London', country='GB', region=None, subtype='cell', style='generic', prefix='ld',   # (2026-12-22; notes/A_london.md)
                     box=(-0.205, 51.479, -0.060, 51.538), cells=1000000),
    # G5 (notes/PLAN_GLOBAL_MAP.md: every region's look): a small test area per look, outputs outside the repository,
    # screenshots for the creator's review (the USA first: its sub-regions)
    'g5_concord':  dict(label='Concord, Massachusetts (us_northeast)', country='US', region='US-MA', subtype='cell', style='us', prefix='gc',
                        box=(-71.40, 42.43, -71.30, 42.49), cells=1000000),
    'g5_athens':   dict(label='Athens, Georgia (us_south)', country='US', region='US-GA', subtype='cell', style='us', prefix='ga',
                        box=(-83.42, 33.93, -83.34, 33.98), cells=1000000),
    'g5_paloalto': dict(label='Palo Alto, California (us_west)', country='US', region='US-CA', subtype='cell', style='us', prefix='pa',
                        box=(-122.17, 37.40, -122.08, 37.46), cells=1000000),
    'g5_tucson':   dict(label='Tucson, Arizona (us_west: the Southwest)', country='US', region='US-AZ', subtype='cell', style='us', prefix='tu',
                        box=(-110.99, 32.20, -110.92, 32.26), cells=1000000),
    'g5_leeds':    dict(label='Headingley, Leeds (uk)', country='GB', region=None, subtype='cell', style='generic', prefix='le',
                        box=(-1.60, 53.81, -1.55, 53.83), cells=1000000),
    'g5_vernon':   dict(label='Vernon, Normandy (france_north)', country='FR', region='FR-NOR', subtype='cell', style='generic', prefix='vn',
                        box=(1.47, 49.08, 1.5, 49.1), cells=1000000),
    'g5_uppsala':  dict(label='Uppsala (nordic)', country='SE', region=None, subtype='cell', style='generic', prefix='up',
                        box=(17.61, 59.855, 17.645, 59.872), cells=1000000),
    'g5_freiburg': dict(label='Freiburg (central_europe)', country='DE', region=None, subtype='cell', style='generic', prefix='fr',
                        box=(7.845, 47.98, 7.875, 47.995), cells=1000000),
    'g5_ibadan':   dict(label='Ibadan (africa_west)', country='NG', region=None, subtype='cell', style='generic', prefix='ib',
                        box=(3.88, 7.37, 3.91, 7.39), cells=1000000),
    'g5_nairobi':  dict(label='Nairobi (africa_east)', country='KE', region=None, subtype='cell', style='generic', prefix='nb',
                        box=(36.78, -1.3, 36.81, -1.28), cells=1000000),
    'g5_amman':    dict(label='Amman (middle_east)', country='JO', region=None, subtype='cell', style='generic', prefix='am',
                        box=(35.9, 31.94, 35.93, 31.96), cells=1000000),
    'g5_jaipur':   dict(label='Jaipur (south_asia)', country='IN', region=None, subtype='cell', style='generic', prefix='jp',
                        box=(75.8, 26.9, 75.83, 26.92), cells=1000000),
    # South Korea (2026-12-29; notes/A_seoul.md): Seoul inside its old walls, Gyeongbokgung to Namsan, Seoul Station to Dongdaemun
    'g5_seoul':    dict(label='The center of Seoul: Gyeongbokgung, Bukchon, City Hall, Myeong-dong, Namsan (the landmarks)', country='KR', region=None, subtype='cell', style='generic', prefix='sl',
                        box=(126.955, 37.545, 127.015, 37.592), cells=1000000),
    'g5_nerima':   dict(label='Nerima, Tokyo (east_asia)', country='JP', region=None, subtype='cell', style='generic', prefix='nr',
                        box=(139.63, 35.73, 139.66, 35.75), cells=1000000),
    # Japan (2026-12-29; notes/A_tokyo.md): the city's center and, joined to its northeast, Ueno, Asakusa and the Sumida
    'g5_tokyo':    dict(label='Marunouchi, the palace grounds, Ginza, Nagatacho and Shiba, Tokyo (the landmarks)', country='JP', region=None, subtype='cell', style='generic', prefix='tk',
                        box=(139.736, 35.654, 139.784, 35.700), cells=1000000),
    'g5_tokyoasakusa': dict(label='Ueno, Asakusa and the Sumida, Tokyo', country='JP', region=None, subtype='cell', style='generic', prefix='ta',
                        box=(139.766, 35.700, 139.816, 35.722), cells=1000000),
    'g5_tokyowest': dict(label='Shinjuku, Yoyogi, Harajuku and Shibuya, Tokyo', country='JP', region=None, subtype='cell', style='generic', prefix='tw',
                        box=(139.686, 35.654, 139.709, 35.698), cells=1000000),
    # (2026-12-29, Japan: the old town east of the Kamo and the shopping streets west of it; wooden houses, temples)
    'g5_kyoto':    dict(label='Gion, Higashiyama and Shijo, Kyoto', country='JP', region=None, subtype='cell', style='generic', prefix='ky',
                        box=(135.762, 34.992, 135.787, 35.008), cells=1000000),
    'g5_kyotowest': dict(label='Nijo castle, Omiya and To-ji, Kyoto', country='JP', region=None, subtype='cell', style='generic', prefix='kw',   # (2027-01-01)
                        box=(135.738, 34.976, 135.757, 35.020), cells=1000000),
    'g5_osakasouth': dict(label='Shinsekai, Tennoji and Shitenno-ji, Osaka', country='JP', region=None, subtype='cell', style='generic', prefix='oz',   # (2027-01-01)
                        box=(135.5, 34.642, 135.521, 34.664), cells=1000000),
    'g5_kyotostation': dict(label='Kyoto Station, Higashi Hongan-ji and Karasuma, Kyoto', country='JP', region=None, subtype='cell', style='generic', prefix='kt',   # (2027-01-01)
                        box=(135.757, 34.982, 135.762, 35.008), cells=1000000),
    'g5_kyotokinkaku': dict(label='Kinkaku-ji and Kinugasa, Kyoto', country='JP', region=None, subtype='cell', style='generic', prefix='kk',   # (2027-01-01)
                        box=(135.7225, 35.03, 135.735, 35.044), cells=1000000),
    'g5_kyotoginkaku': dict(label='Ginkaku-ji and the Philosopher\'s Path, Kyoto', country='JP', region=None, subtype='cell', style='generic', prefix='kg',   # (2027-01-01)
                        box=(135.787, 35.018, 135.801, 35.032), cells=1000000),
    'g5_osaka':    dict(label='Dotonbori, Shinsaibashi, Honmachi and the castle, Osaka', country='JP', region=None, subtype='cell', style='generic', prefix='os',
                        box=(135.496, 34.664, 135.532, 34.692), cells=1000000),
    'g5_coyoacan': dict(label='Coyoacan, Mexico City (latin_america)', country='MX', region=None, subtype='cell', style='generic', prefix='co',
                        box=(-99.175, 19.34, -99.15, 19.36), cells=1000000),
    'g5_aix':      dict(label='Aix-en-Provence (france_south)', country='FR', region='FR-PAC', subtype='cell', style='generic', prefix='ax',
                        box=(5.43, 43.52, 5.46, 43.535), cells=1000000),
    'g5_paris':    dict(label='Paris 15e (france_paris)', country='FR', region='FR-IDF', subtype='cell', style='generic', prefix='ps',
                        box=(2.285, 48.835, 2.31, 48.85), cells=1000000),
    'g5_almaty':   dict(label='Almaty (ussr_central_asia)', country='KZ', region=None, subtype='cell', style='generic', prefix='al',
                        box=(76.9, 43.23, 76.94, 43.25), cells=1000000),
    'g5_harbin':   dict(label='Harbin (china_ssr)', country='CN', region='CN-HL', subtype='cell', style='generic', prefix='hb',
                        box=(126.6, 45.74, 126.64, 45.76), cells=1000000),
    'g5_rabat':    dict(label='Rabat (africa_north)', country='MA', region=None, subtype='cell', style='generic', prefix='rb',
                        box=(-6.86, 34.0, -6.83, 34.02), cells=1000000),
    'g5_joburg':   dict(label='Johannesburg (africa_southern)', country='ZA', region=None, subtype='cell', style='generic', prefix='jb',
                        box=(28.0, -26.17, 28.03, -26.15), cells=1000000),
    'g5_vienna':   dict(label='Innere Stadt, Vienna (central_europe: the Hofburg)', country='AT', region=None, subtype='cell', style='generic', prefix='vi',
                        box=(16.352, 48.1965, 16.386, 48.216), cells=1000000),
    'g5_viennagurtel': dict(label='Margareten, Meidling and Favoriten on the G\u00fcrtel, Vienna (vienna_outer: tenements and the council blocks of the 1920s)', country='AT', region=None, subtype='cell', style='generic', prefix='vg',
                        box=(16.336, 48.172, 16.372, 48.1905), cells=1000000),
    'g5_viennawest': dict(label='Neubau, Josefstadt, Ottakring and Hernals on the western G\u00fcrtel, Vienna (the Stadtbahn\'s elevated stations and arches)', country='AT', region=None, subtype='cell', style='generic', prefix='vw',
                        box=(16.330, 48.196, 16.3525, 48.222), cells=1000000),
    'g5_viennabelvedere': dict(label='The Belvedere and the Schwarzenbergplatz\'s south, Vienna', country='AT', region=None, subtype='cell', style='generic', prefix='vb',
                        box=(16.372, 48.183, 16.386, 48.1965), cells=1000000),
    'g5_viennaeast': dict(label='Landstra\u00dfe and the Leopoldstadt with the Prater, Vienna', country='AT', region=None, subtype='cell', style='generic', prefix='ve',
                        box=(16.386, 48.183, 16.412, 48.222), cells=1000000),
    'g5_viennaschoenbrunn': dict(label='Sch\u00f6nbrunn and Hietzing, Vienna', country='AT', region=None, subtype='cell', style='generic', prefix='vs',
                        box=(16.294, 48.176, 16.326, 48.192), cells=1000000),
    'g5_innsbruck': dict(label='Innsbruck (central_europe: the Alps\' terrain)', country='AT', region=None, subtype='cell', style='generic', prefix='ib',
                        box=(11.36, 47.25, 11.43, 47.28), cells=1000000),
    'g5_hallstatt': dict(label='Hallstatt (central_europe: a village under a mountain)', country='AT', region=None, subtype='cell', style='generic', prefix='hs',
                        box=(13.63, 47.55, 13.67, 47.57), cells=1000000),
    'g5_whitehouse': dict(label='The White House and Lafayette Square, Washington (the landmarks)', country='US', region='US-DC', subtype='cell', style='us', prefix='wh',
                        box=(-77.044, 38.893, -77.028, 38.903), cells=1000000),
    'g5_wallst':   dict(label='Wall Street and Trinity Church, New York (the landmarks)', country='US', region='US-NY', subtype='cell', style='us', prefix='ws',
                        box=(-74.016, 40.703, -74.005, 40.712), cells=1000000),
    # (2026-12-23, notes/A_nyc.md: the hero models' page; Manhattan below 72nd Street, the bridges, the Statue of Liberty)
    'g5_manhattan': dict(label='Manhattan below 125th Street and the Statue of Liberty, New York (the heroes)', country='US', region='US-NY', subtype='cell', style='us', prefix='mh',
                        box=(-74.050, 40.684, -73.930, 40.816), cells=1000000),
    # CANADA (2026-12-29; notes/A_canada.md): the centers of Toronto and Montreal
    'g5_toronto':  dict(label='Toronto: the harbor front to the Annex and Casa Loma, Trinity Bellwoods to the Don', country='CA', region='CA-ON', subtype='cell', style='us', prefix='yt',
                        box=(-79.420, 43.632, -79.350, 43.682), cells=1000000),
    'g5_montreal': dict(label='Montreal: the old town, downtown and the Plateau', country='CA', region='CA-QC', subtype='cell', style='us', prefix='ym',
                        box=(-73.600, 45.490, -73.545, 45.532), cells=1000000),
    'g5_ottawa':   dict(label='Ottawa: Parliament Hill, the canal and the ByWard Market', country='CA', region='CA-ON', subtype='cell', style='us', prefix='yw',
                        box=(-75.708, 45.416, -75.685, 45.432), cells=1000000),
    'g5_prague':   dict(label='Old Town and the Castle, Prague (central_europe: a countries-pack zone)', country='CZ', region=None, subtype='cell', style='generic', prefix='pq',
                        box=(14.386, 50.078, 14.442, 50.096), cells=1000000),
    # (the landmarks' test areas: Westminster and the City, Berlin's Mitte, Budapest's Parliament and castle, Paris, the Kremlin, Leningrad, Giza)
    'g5_london':   dict(label='Westminster and the City, London (the landmarks)', country='GB', region=None, subtype='cell', style='generic', prefix='lo',
                        box=(-0.180, 51.494, -0.095, 51.516), cells=1000000),
    'g5_berlin':   dict(label='Mitte, Berlin (the landmarks)', country='DE', region=None, subtype='cell', style='generic', prefix='be',
                        box=(13.365, 52.508, 13.415, 52.525), cells=1000000),
    'g5_budapest': dict(label='Budapest, the Parliament and the castle (the landmarks)', country='HU', region=None, subtype='cell', style='generic', prefix='bu',
                        box=(19.030, 47.490, 19.065, 47.512), cells=1000000),
    'g5_paris_lm': dict(label='The Louvre and the Cité, Paris (the landmarks)', country='FR', region='FR-IDF', subtype='cell', style='generic', prefix='pl',
                        box=(2.325, 48.850, 2.355, 48.865), cells=1000000),
    'g5_pariscenter': dict(label='The center of Paris: the Eiffel Tower and the Etoile to the Marais, Montmartre to the Val-de-Grace and the Gare de Lyon (the landmarks)', country='FR', region='FR-IDF', subtype='cell', style='generic', prefix='pc',
                        box=(2.285, 48.838, 2.378, 48.892), cells=1000000),
    'g5_kremlin':  dict(label='The Kremlin and Red Square, Moscow (the landmarks)', country='RU', region=None, subtype='cell', style='generic', prefix='kr',
                        box=(37.608, 55.747, 37.628, 55.757), cells=1000000),
    'g5_gardenring': dict(label='Moscow within the Garden Ring (the landmarks beyond the Kremlin)', country='RU', region=None, subtype='cell', style='generic', prefix='mw',
                        box=(37.562, 55.729, 37.662, 55.7795), cells=1000000),   # (2026-12-23: the three stations on Komsomolskaya Square whole)
    'g5_leninhills': dict(label='The university on the Lenin Hills, Luzhniki, the Novodevichy Convent, Moscow (the landmarks)', country='RU', region=None, subtype='cell', style='generic', prefix='lh',
                        box=(37.508, 55.692, 37.562, 55.729), cells=1000000),
    'g5_spb':      dict(label='The Winter Palace and the Spilled Blood, Leningrad (the landmarks)', country='RU', region=None, subtype='cell', style='generic', prefix='sp',
                        box=(30.300, 59.932, 30.335, 59.944), cells=1000000),
    'g5_leningrad': dict(label='The center of Leningrad: the fortress, the Spit, Nevsky Prospect to Vosstaniya Square, Smolny (the landmarks)', country='RU', region=None, subtype='cell', style='generic', prefix='ln',
                        box=(30.270, 59.915, 30.402, 59.960), cells=1000000),
    'g5_istanbul': dict(label='The old city of Istanbul within the land walls, Galata (the landmarks)', country='TR', region=None, subtype='cell', style='generic', prefix='is',
                        box=(28.911, 40.985, 28.990, 41.046), cells=1000000),
    'g5_rome':     dict(label='The Forum, the Palatine and the Capitoline, Rome (the landmarks, the terrain)', country='IT', region=None, subtype='cell', style='generic', prefix='rf',
                        box=(12.468, 41.882, 12.500, 41.902), cells=1000000),
    # (Rome, 2027-01-01; notes/A_rome.md) the historic center: about the Aurelian walls, the Vatican, Trastevere
    'rome_centro': dict(label='The historic center of Rome, the Vatican and Trastevere', country='IT', region=None, subtype='cell', style='generic', prefix='rc',
                        box=(12.444, 41.874, 12.513, 41.916), cells=1000000),
    'g5_coruna':   dict(label='A Coruna, the Marina and the old town (spain: the galleries)', country='ES', region='ES-GA', subtype='cell', style='generic', prefix='ac',
                        box=(-8.4045, 43.3635, -8.3905, 43.3725), cells=1000000),
    'g5_lisbon':   dict(label='Lisbon, the Bairro Alto and the Chiado (portugal: the tiled fronts)', country='PT', region=None, subtype='cell', style='generic', prefix='lx',
                        box=(-9.1500, 38.7085, -9.1385, 38.7150), cells=1000000),
    'g5_valletta': dict(label='Valletta, Merchants Street (malta: the gallarija)', country='MT', region=None, subtype='cell', style='generic', prefix='vt',
                        box=(14.5060, 35.8955, 14.5175, 35.9020), cells=1000000),
    'g5_exarchia': dict(label='Exarchia, Athens (greece: the polykatoikia)', country='GR', region=None, subtype='cell', style='generic', prefix='ex',
                        box=(23.7300, 37.9840, 23.7420, 37.9900), cells=1000000),
    'g5_amsterdam': dict(label='Amsterdam, the Herengracht and the Jordaan (the canal houses: gable tops, hoist beams)', country='NL', region=None, subtype='cell', style='generic', prefix='ad',
                        box=(4.8800, 52.3700, 4.8950, 52.3780), cells=1000000),
    'g5_islington': dict(label='Islington, London: Barnsbury and Canonbury (the Georgian and Victorian terraces: bay windows)', country='GB', region=None, subtype='cell', style='generic', prefix='is2',
                        box=(-0.1150, 51.5350, -0.1010, 51.5420), cells=1000000),
    'g5_helsinki': dict(label='Helsinki, the Senate Square, Kruununhaka and the Esplanadi, the Central Station and its tracks to Toolo Bay (finland; the cathedrals)', country='FI', region=None, subtype='cell', style='generic', prefix='hl',
                        box=(24.9300, 60.1630, 24.9620, 60.1800), cells=1000000),
    # Athens, the center (2027-01-01; notes/A_athens.md): the Acropolis, the Agora, Plaka, Syntagma, Kolonaki, Lycabettus, Exarchia, the stadium
    'athens':      dict(label='The center of Athens', country='GR', region=None, subtype='cell', style='generic', prefix='ah',
                        box=(23.7120, 37.9625, 23.7520, 37.9920), cells=1000000),
    'g5_acropolis': dict(label='The Acropolis and the Agora, Athens (the landmarks)', country='GR', region=None, subtype='cell', style='generic', prefix='ap',
                        box=(23.715, 37.966, 23.735, 37.978), cells=1000000),
    # Cairo and Giza (2027-01-01; notes/A_cairo.md): the plateau with its cemeteries, causeways and the village at its foot (the box was the three pyramids only until then); the center and the old city
    'g5_giza':     dict(label='The pyramids of Giza (the landmarks)', country='EG', region=None, subtype='cell', style='generic', prefix='gz',
                        box=(31.116, 29.964, 31.148, 29.988), cells=1000000),
    'g5_cairo':    dict(label='The center of Cairo: Tahrir, downtown, Gezira, Islamic Cairo to the Citadel and Ibn Tulun, Old Cairo (the landmarks)', country='EG', region=None, subtype='cell', style='generic', prefix='ca',
                        box=(31.212, 30.000, 31.272, 30.064), cells=1000000),
    'g5_hanoi':    dict(label='Hanoi (southeast_asia)', country='VN', region=None, subtype='cell', style='generic', prefix='hn',
                        box=(105.82, 21.02, 105.85, 21.04), cells=1000000),
    # (New Zealand, 2026-12-29, notes/A_newzealand.md: the two centers)
    'g5_auckland': dict(label='The center of Auckland: the waterfront and Queen Street, Ponsonby, Parnell, the Domain, Mount Eden (new_zealand)', country='NZ', region='NZ-AUK', subtype='cell', style='generic', prefix='ak',
                        box=(174.732, -36.888, 174.796, -36.826), cells=1000000),
    'g5_wellington': dict(label='The center of Wellington: the harbor, Lambton Quay, Parliament, Mount Victoria, Thorndon, Kelburn, Te Aro (new_zealand)', country='NZ', region='NZ-WGN', subtype='cell', style='generic', prefix='wn',
                        box=(174.755, -41.312, 174.802, -41.266), cells=1000000),
    'g5_christchurch': dict(label='The center of Christchurch: Cathedral Square, the Avon, Hagley Park, the Four Avenues (new_zealand)', country='NZ', region='NZ-CAN', subtype='cell', style='generic', prefix='ch',
                        box=(172.607, -43.548, 172.662, -43.512), cells=1000000),
    # (Australia, 2026-12-29, notes/A_sydney.md)
    'g5_sydney':   dict(label='Central Sydney: the harbor from North Sydney and Kirribilli to Surry Hills and Paddington (oceania_sydney)', country='AU', region='AU-NSW', subtype='cell', style='generic', prefix='sy',
                        box=(151.182, -33.893, 151.244, -33.836), cells=1000000),
    # (Australia, 2026-12-29, notes/A_melbourne.md)
    'g5_melbournecenter': dict(label='The center of Melbourne: the grid and its laneways, Southbank, Carlton, Fitzroy, East Melbourne (oceania_melbourne)', country='AU', region='AU-VIC', subtype='cell', style='generic', prefix='mc',
                        box=(144.940, -37.832, 144.990, -37.792), cells=1000000),
    'g5_melbourne': dict(label='Melbourne (oceania)', country='AU', region=None, subtype='cell', style='generic', prefix='mb',
                        box=(145.0, -37.81, 145.03, -37.79), cells=1000000),
    'g5_iowacity': dict(label='Iowa City, Iowa (us_midwest_urban)', country='US', region='US-IA', subtype='cell', style='us', prefix='ia',
                        box=(-91.56, 41.64, -91.50, 41.68), cells=1000000),
}
PARTS_NONE = ("(SELECT NULL::VARCHAR AS id, NULL::VARCHAR AS building_id, NULL::DOUBLE AS height, NULL::DOUBLE AS min_height, "
              "NULL::INTEGER AS num_floors, NULL::INTEGER AS min_floor, NULL::VARCHAR AS roof_shape, NULL::DOUBLE AS roof_height, "
              "NULL::VARCHAR AS roof_material, NULL::VARCHAR AS roof_color, NULL::VARCHAR AS facade_material, NULL::VARCHAR AS facade_color, "
              "NULL::GEOMETRY AS geometry WHERE false)")
ADDRESSES_NONE = ("(SELECT NULL::VARCHAR AS id, NULL::VARCHAR AS number, NULL::VARCHAR AS street, NULL::VARCHAR AS src, "
                  "NULL::VARCHAR AS lic, NULL::GEOMETRY('OGC:CRS84') AS geometry WHERE false)")
PLANT_NONE = "(SELECT NULL::VARCHAR AS k, NULL::VARCHAR AS id, NULL::DOUBLE AS h, NULL::VARCHAR AS what, NULL::GEOMETRY('OGC:CRS84') AS geometry WHERE false)"
INFRA_NONE = "(SELECT NULL::VARCHAR AS id, NULL::VARCHAR AS subtype, NULL::VARCHAR AS class, NULL::INTEGER AS level, NULL::GEOMETRY('OGC:CRS84') AS geometry WHERE false)"
LANES_NONE = '(SELECT NULL::VARCHAR AS id, NULL::DOUBLE AS a0, NULL::DOUBLE AS a1, NULL::VARCHAR AS ln WHERE false)'
STREET_NONE = ("(SELECT NULL::VARCHAR AS id, NULL::VARCHAR AS k, NULL::VARCHAR AS a, NULL::VARCHAR AS mk, NULL::VARCHAR AS sg, NULL::VARCHAR AS rf, NULL::GEOMETRY('OGC:CRS84') AS geometry WHERE false)")
AIRPORTS_NONE = ("(SELECT NULL::VARCHAR AS id, NULL::VARCHAR AS class, NULL::INTEGER AS level, NULL::VARCHAR AS surface, NULL::VARCHAR AS ref, NULL::VARCHAR AS width, "
                 "NULL::VARCHAR AS part, false AS disused, NULL::GEOMETRY('OGC:CRS84') AS geometry WHERE false)")
COUNTY_LIST = 'https://www2.census.gov/geo/docs/reference/codes2020/national_county2020.txt'


def slug(s):
    import unicodedata
    s = unicodedata.normalize('NFKD', s).encode('ascii', 'ignore').decode().lower()
    s = re.sub(r'\b(county|arrondissement|administrative|de|du|van|d)\b', ' ', s)
    return re.sub(r'[^a-z0-9]+', '_', s).strip('_')


def cell_units(rg, R, rel, data):
    """G2: a region's cells (tools/earth_cells.py over the footers' density, at most R['cells'] buildings each), each
    cut to the region's box: id, its tile, its box, a point inside, km2, the buildings and road segments estimated."""
    import importlib.util
    sp = importlib.util.spec_from_file_location('earth_cells', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'earth_cells.py'))
    EC = importlib.util.module_from_spec(sp); sp.loader.exec_module(EC)
    con = EC.connect()
    fb, fs = EC.density(con, data, rel, 'building'), EC.density(con, data, rel, 'segment')
    q = "SELECT x0, y0, x1, y1, n FROM read_parquet(?) WHERE x0 IS NOT NULL ORDER BY f, g"
    bx = R['box']
    C = EC.cells(con.execute(q, [fb]).fetchall(), con.execute(q, [fs]).fetchall(), R['cells'], list(bx))
    units = []
    for (z, x, y, nb, ns) in C:
        t = EC.tile_box(z, x, y)
        b = (max(t[0], bx[0]), max(t[1], bx[1]), min(t[2], bx[2]), min(t[3], bx[3]))
        if b[0] >= b[2] or b[1] >= b[3]: continue
        my = meters_per_degree((b[1] + b[3]) / 2)
        units.append(dict(id='%s_%d_%d_%d' % (R['prefix'], z, x, y), name='cell %d/%d/%d' % (z, x, y), cell=[z, x, y], box=[round(v, 7) for v in b],
                          lon=(b[0] + b[2]) / 2, lat=(b[1] + b[3]) / 2, km2=round((b[2] - b[0]) * my[0] * (b[3] - b[1]) * my[1] / 1e6, 1),
                          region=R['region'] or '', est_buildings=nb, est_segments=ns))
    return units


def region_units(rg, rel, data):
    """The region's units, listed once (regions/<region>.json): division id, name, region code, a point inside, km2;
    a US unit's FIPS code from the Census Bureau's county list (for TIGER). A region by cells (G2): cell_units."""
    f = os.path.join(data, rel, 'regions', rg + '.json')
    if os.path.exists(f):
        j = json.load(open(f))
        # (G2: an Earth pack's or the Earth's list carries its own REGIONS entry, tools/earth_packs.py)
        if j.get('meta') and rg not in REGIONS: REGIONS[rg] = j['meta']
        return j
    R = REGIONS[rg]
    if R.get('cells'):
        units = cell_units(rg, R, rel, data)
        os.makedirs(os.path.dirname(f), exist_ok=True)
        json.dump(dict(region=rg, release=rel, units=units), open(f + '.part', 'w'), indent=1); os.replace(f + '.part', f)
        print('  %s: %d cells, %.0f km2, ~%d buildings' % (rg, len(units), sum(u['km2'] for u in units), sum(u['est_buildings'] for u in units)), flush=True)
        return json.load(open(f))
    con = connect(True); idx = stac_index(con, rel, data); x0, y0, x1, y1 = R['box']
    F = files_for(con, idx, 'division_area', x0, y0, x1, y1)
    rows = con.execute("""SELECT id, names.primary, region, ST_X(p), ST_Y(p), km2 FROM (
        SELECT id, names, region, ST_PointOnSurface(geometry) AS p, ST_Area_Spheroid(geometry) / 1e6 AS km2 FROM read_parquet(%s)
        WHERE country = '%s' AND subtype = '%s' AND class = 'land' %s
          AND bbox.xmin >= %r AND bbox.xmax <= %r AND bbox.ymin >= %r AND bbox.ymax <= %r)
      ORDER BY names.primary, id""" % (F, R['country'], R['subtype'], ("AND region = '%s'" % R['region']) if R['region'] else '', x0, x1, y0, y1)).fetchall()
    fips = {}
    if R.get('fips'):
        import urllib.request
        req = urllib.request.Request(COUNTY_LIST, headers={'User-Agent': 'continuity-slice-build'})
        with urllib.request.urlopen(req, timeout=120) as r: txt = r.read().decode('utf-8', 'replace')
        for line in txt.splitlines()[1:]:
            c = line.split('|')
            if len(c) > 4 and c[1] == R['fips']: fips[re.sub(r'^St\. ', 'Saint ', c[4])] = c[1] + c[2]
    units, seen = [], set()
    for (i, name, reg, lon, lat, km2) in rows:
        u = R['prefix'] + '_' + slug(name)
        while u in seen: u += '_2'
        seen.add(u)
        unit = dict(id=u, division=i, name=name, region=reg or R['region'], lon=lon, lat=lat, km2=round(km2, 1))
        if R.get('fips'):
            if name not in fips: print('  (no FIPS code for %s: no TIGER ranges)' % name)
            else: unit['tiger'] = fips[name]
        units.append(unit)
    os.makedirs(os.path.dirname(f), exist_ok=True)
    json.dump(dict(region=rg, release=rel, units=units), open(f + '.part', 'w'), indent=1); os.replace(f + '.part', f)
    print('  %s: %d units, %.0f km2' % (rg, len(units), sum(u['km2'] for u in units)), flush=True)
    return json.load(open(f))


def region_areas(rg, rel, data):
    units = region_units(rg, rel, data)['units']; R = REGIONS[rg]; out = {}   # (an Earth pack's entry: read with its list)
    for u in units:
        A = dict(label='%s, %s' % (u['name'], R['label']), name=u['name'], subtype=R['subtype'], country=R['country'],
                 region=u['region'], lon=u['lon'], lat=u['lat'], style=R['style'], division=u.get('division', ''), unit_of=rg)
        if u.get('box'): A['box'] = u['box']   # (G2: a cell)
        if u.get('tiger'): A['tiger'] = u['tiger']
        out[u['id']] = A
    return out
TIGER_YEAR = '2026'
TIGER_URL = 'https://www2.census.gov/geo/tiger/TIGER%s/ADDRFEAT/tl_%s_%s_addrfeat.zip'


def sql_file(name, V):
    text = open(os.path.join(SQL, name), encoding='utf8').read()
    def sub(m):
        k = m.group(1)
        if k not in V: raise KeyError('%s: no value for ${%s}' % (name, k))
        return str(V[k])
    return re.sub(r'\$\{(\w+)\}', sub, text)


def typed(con, d):
    """G2 (proving run 3): an area's empty files whose geometry reads as a BLOB (a parquet of no rows keeps no geo
    metadata: a Nile cell at sea has no settlement), each read as its rows with the geometry typed: {path: SQL}."""
    out = {}
    for f in sorted(os.listdir(d)):
        if not f.endswith('.parquet'): continue
        q = "read_parquet('%s')" % os.path.join(d, f).replace('\\', '/')
        cols = dict((r[0], r[1]) for r in con.execute('DESCRIBE SELECT * FROM ' + q).fetchall())
        if cols.get('geometry') == 'BLOB': out[q] = '(SELECT * REPLACE (ST_GeomFromWKB(geometry) AS geometry) FROM %s)' % q
        # (2026-12-12) a cell extracted before the railroads' flags: none (its rail drawn as before, no bridge or tunnel)
        # (2026-12-21: nor the roads' flags: its road tunnels drawn as streets, as before; --themes segments fetches them)
        # (2026-12-22: an extract without the platforms' levels: all on the ground, as before; --themes infrastructure)
        if f == 'infrastructure.parquet' and 'level' not in cols: out[q] = '(SELECT *, CAST(NULL AS INTEGER) AS level FROM %s)' % out.get(q, q)
        if f == 'segments.parquet':
            for k in ('rail_flags', 'road_flags'):
                if k not in cols: out[q] = '(SELECT *, CAST(NULL AS STRUCT("values" VARCHAR[], "between" DOUBLE[])[]) AS %s FROM %s)' % (k, out.get(q, q))
            # (2026-12-23: an extract without the one-way streets: none known, their markings as before; --themes segments)
            if 'oneway' not in cols: out[q] = '(SELECT *, false AS oneway FROM %s)' % out.get(q, q)
            if 'setts' not in cols: out[q] = '(SELECT *, false AS setts FROM %s)' % out.get(q, q)   # (2026-12-28: nor the stone-paved: all asphalt, as before)
            if d.replace('\\', '/').rstrip('/').rsplit('/', 1)[-1] in STONE:   # (2026-12-31: streets whose surface nobody mapped, in a quarter paved with stone)
                w, no = STONE[d.replace('\\', '/').rstrip('/').rsplit('/', 1)[-1]]; out[q] = "(SELECT * REPLACE (setts OR (subtype = 'road' AND class IN ('residential', 'living_street') AND coalesce(name, '') NOT IN (%s) AND ST_Contains(ST_GeomFromText('%s'), ST_Centroid(geometry))) AS setts) FROM %s)" % (', '.join("'%s'" % n for n in no), w, out.get(q, q))
    return out


# (2026-12-31, notes/A_ist_fener.md) quarters where a residential street with no mapped surface is paved with stone, by cell: (its outline, the streets mapped as asphalt).
# Istanbul's Fener, Balat and Ayvansaray: of the 44 such streets there whose surface OpenStreetMap has, 41 are setts or slabs; the other 200 an ESTIMATE by them
# (2026-12-31, notes/A_ist2_suleymaniye.md) and the lanes round the Suleymaniye and of Zeyrek: of 11 there with a mapped surface 7 are stone, of Zeyrek's 11 nine; the other 126 an ESTIMATE by them
# (Rome, 2027-01-01, notes/A_rome.md) the old quarters' streets nobody mapped a surface for: sampietrini, an ESTIMATE; those mapped as paved otherwise stay asphalt
# (2027-01-02, notes/A_ist3_fatih.md) and the lanes of Carsamba round Manyasizade street: 18 of 20 there with a mapped surface are stone. Four streets by the land walls are asphalt (KartaView's pictures of 2018, looked at)
STONE = {'rc_8_136_95': ('POLYGON((12.4655 41.9025, 12.4690 41.9015, 12.4745 41.9035, 12.4750 41.9095, 12.4770 41.9105, 12.4840 41.9065, 12.4880 41.9030, 12.4900 41.8985, 12.4950 41.8950, 12.4930 41.8925, 12.4860 41.8935, 12.4810 41.8900, 12.4780 41.8880, 12.4775 41.8850, 12.4710 41.8845, 12.4690 41.8870, 12.4655 41.8905, 12.4660 41.8950, 12.4625 41.9000, 12.4655 41.9025))', ('Corso Vittorio Emanuele II', 'Corso Vittorio Emanuele Secondo', 'Largo Carlo Goldoni', 'Largo Chigi', 'Largo Visconti Venosta', 'Largo del Teatro Valle', 'Lungotevere degli Anguillara', 'Piazza Pasquale Paoli', 'Piazza di San Claudio', 'Piazza di San Pantaleo', 'Salita del Buon Pastore', 'Via Antonio Canova', 'Via Bartolomeo Filipperi', 'Via Cavour', 'Via Ferrara', 'Via Goffredo Mameli', 'Via Marco Minghetti', 'Via Paola', 'Via Parma', 'Via Piacenza', 'Via Tomacelli', 'Via degli Astalli', 'Via dei Condotti', 'Via dei Sabini', 'Via dei Sediari', 'Via dei Serpenti', 'Via dei Serviti', 'Via del Plebiscito', 'Via del Sudario', 'Via del Teatro Valle', 'Via del Tempio', 'Via del Tritone', 'Via delle Sette Sale', 'Via di Gesù e Maria', 'Via di Propaganda', 'Via di San Pantaleo', 'Via di San Sebastianello', "Via di Sant''Andrea delle Fratte", 'Via di Santa Maria in Via')),
         'is_7_74_47': ('MULTIPOLYGON(((28.95286 41.02785, 28.95286 41.02965, 28.95084 41.03235, 28.94786 41.03460, 28.94489 41.03864, 28.94072 41.04044, 28.93858 41.03730, 28.94012 41.03370, 28.94310 41.03235, 28.94310 41.02785, 28.95286 41.02785)), ((28.9592 41.0135, 28.9637 41.0135, 28.9655 41.0155, 28.9672 41.0172, 28.9655 41.02, 28.9601 41.0196, 28.9588 41.0184, 28.9585 41.0165, 28.9592 41.0135)), ((28.9535 41.0172, 28.9583 41.0186, 28.9581 41.0216, 28.954 41.0222, 28.9525 41.0205, 28.9535 41.0172)), ((28.94512 41.02784, 28.94512 41.02641, 28.94715 41.02560, 28.95084 41.02560, 28.95262 41.02560, 28.95274 41.02784, 28.94512 41.02784)))', ('Mercimek Sokağı', 'haci isa', 'Hacı İsa Mektebi Sokağı', 'Bodrum Sokağı', 'Saatçi Yokuşu Sokağı', 'Hayriye Hanım Sokağı', 'Siyavuş Paşa Sokağı', 'Kırbacı Sokağı', 'Hacı Ömerpaşa Sokağı', 'Eğrikapı Caddesi', 'Albayrak Sokağı', 'Hoca Çakir Caddesi', 'Hoca Çakır Caddesi', 'Eğrikapı Maslağı Sokağı', 'Kopça Sokağı', 'Paytak Sokağı', 'Kızak Sokağı', 'Yavuz Selim Caddesi'))}


# (2027-01-01, Sultanahmet to Eminonu; notes/A_ist3_sultanahmet.md) the lanes of the first district: of the 109 residential and living streets round the Blue Mosque and Cagaloglu whose surface OpenStreetMap has, 103 are setts or slabs,
# of Eminonu's 17 nine; the other 153 an ESTIMATE by them, but for the streets mapped as asphalt
STONE['is_7_74_47'] = (STONE['is_7_74_47'][0][:-1] + ', ((28.9640 41.0015, 28.9865 41.0015, 28.9890 41.0070, 28.9870 41.0110, 28.9800 41.0180, 28.9674 41.0180, 28.9674 41.0134, 28.9640 41.0134, 28.9640 41.0015)))', STONE['is_7_74_47'][1] + (
    'Tacirhane Sokağı', 'Tavukhane Sokağı', 'Katip Sinan Camii Sokağı', 'Yusuf Aşkın Sokağı', 'Semaver Sokağı', 'Havancı Sokağı', 'Nargileci Sokağı', 'Şamdancı Sokağı', 'Tatlıkuyu Sokağı', 'Balipaşa Yokuşu', 'Paye Sokağı'))


# (2026-12-29, South Korea; notes/A_seoul.md) a city's building register joined to the outlines (tools/seoul_register.py)
REGISTER = {'g5_seoul': 'seoul/register.csv.gz'}
GROUNDS = {'g5_osakasouth': 'osakasouth/grounds.csv.gz', 'g5_kyotostation': 'kyotostation/grounds.csv.gz', 'g5_kyotokinkaku': 'kyotokinkaku/grounds.csv.gz', 'g5_kyotoginkaku': 'kyotoginkaku/grounds.csv.gz', 'g5_kyoto': 'kyoto/grounds.csv.gz', 'g5_kyotowest': 'kyotowest/grounds.csv.gz', 'g5_osaka': 'osaka/grounds.csv.gz', 'g5_tokyo': 'tokyo/grounds.csv.gz', 'g5_tokyoasakusa': 'tokyoasakusa/grounds.csv.gz', 'g5_tokyowest': 'tokyowest/grounds.csv.gz'}   # (Japan, 2026-12-29: tools/japan_grounds.py: the wooded hills, the temples' gravel, the castle's inner court)


def registered(con, A, d, ty):
    """a region with a building register: its buildings.parquet read with the register's floors, height, roof, walls, use where the map gives none. A tiled timber house's walls are
    plaster (a hanok: a hipped roof of dark tile), a brick one's brick; what the register calls concrete keeps the look's own wall. A palace's
    hall takes one brown for its posts, plaster and doors, whatever the map's color (some corridors are tagged a bright red)."""
    f = REGISTER.get(A.get('unit_of') or '')
    if not f: return
    q = "read_parquet('%s')" % os.path.join(d, 'buildings.parquet').replace('\\', '/')
    ty[q] = """(SELECT b.* REPLACE (
        CASE WHEN b.height IS NULL AND b.num_floors IS NULL THEN r.h / 10.0 ELSE b.height END AS height, CASE WHEN b.height IS NULL THEN coalesce(b.num_floors, r.floors) ELSE b.num_floors END AS num_floors,
        CASE WHEN r.src = 'k' AND (b.class IS NULL OR b.class = 'roof') THEN 'palace' ELSE coalesce(b.class, CASE WHEN b.subtype IS NULL THEN CASE r.use WHEN 'h' THEN 'house' WHEN 'f' THEN 'apartments' WHEN 'o' THEN 'office' WHEN 's' THEN 'retail' END END) END AS class,
        coalesce(b.roof_shape, CASE WHEN r.roof = 't' AND (r.wall = 'w' OR r.floors <= 2) THEN CASE WHEN r.wall = 'w' THEN 'hipped' ELSE 'gabled' END END) AS roof_shape,
        coalesce(b.facade_material, CASE WHEN r.src = 'k' THEN 'plaster' WHEN r.wall = 'w' THEN 'plaster' WHEN r.wall = 'b' THEN 'brick' END) AS facade_material,
        CASE WHEN r.src = 'k' THEN '#80604f' ELSE coalesce(b.facade_color, CASE WHEN r.wall = 'w' THEN (['#e6dfd0', '#ddd5c4', '#d3c7b2', '#ebe6da'])[1 + ascii(b.id[3]) %% 4] WHEN r.wall = 'b' THEN (['#96604d', '#9f6b57', '#8a5746', '#a57662', '#7d5043', '#b08a72', '#cbbca4', '#b8a78f'])[1 + ascii(b.id[3]) %% 8] END) END AS facade_color)
      FROM (SELECT * FROM %s UNION ALL BY NAME SELECT id, false AS is_underground, false AS has_parts, 'register' AS src, ST_SetCRS(ST_GeomFromText(wkt), 'OGC:CRS84') AS geometry FROM read_csv('%s', header = true, delim = ';')) b LEFT JOIN read_csv('%s', header = true) r ON r.id = b.id[1:8] AND (r.src = 'k' OR b.class IS DISTINCT FROM 'roof'))""" % (ty.get(q, q), os.path.join(ROOT, 'tools', 'fixtures', *f.replace('register', 'made').split('/')).replace('\\', '/'), os.path.join(ROOT, 'tools', 'fixtures', *f.split('/')).replace('\\', '/'))
    p = "read_parquet('%s')" % os.path.join(d, 'building_parts.parquet').replace('\\', '/')     # (a palace hall's parts: the same brown)
    ty[p] = """(SELECT b.* REPLACE (CASE WHEN r.id IS NOT NULL THEN '#80604f' ELSE b.facade_color END AS facade_color) FROM %s b LEFT JOIN read_csv('%s', header = true) r ON r.id = b.building_id[1:8] AND r.src = 'k')""" % (ty.get(p, p), os.path.join(ROOT, 'tools', 'fixtures', *f.split('/')).replace('\\', '/'))


def run(con, name, V, quiet=False):
    t = time.time()
    sql = sql_file(name, V)
    for q, r in V.get('_TYPED', {}).items(): sql = sql.replace(q, r)
    if V.get('MDIR'): sql = sql.replace('%s/buildings.parquet' % V['DIR'], '%s/buildings.parquet' % V['MDIR'])   # (MEASURED)
    con.execute(sql)
    if not quiet: print('  %-22s %6.1f s' % (name, time.time() - t), flush=True)


def connect(network):
    import duckdb
    con = duckdb.connect()
    con.execute("INSTALL spatial; LOAD spatial; SET geometry_always_xy = true;")
    if network:
        con.execute("INSTALL httpfs; LOAD httpfs;")
        con.execute("CREATE SECRET ov (TYPE s3, KEY_ID '', SECRET '', REGION 'us-west-2')")
        con.execute("CALL enable_logging('HTTP')")
    con.execute("SET threads = 2; SET memory_limit = '3GB'; SET preserve_insertion_order = false;")
    return con


def http_bytes(con):
    r = con.execute("""SELECT count(*), coalesce(sum(TRY_CAST(response.headers['Content-Length'] AS BIGINT)), 0)
                       FROM duckdb_logs_parsed('HTTP') WHERE request.type = 'GET'""").fetchone()
    return int(r[0]), int(r[1])


def meters_per_degree(lat):
    p = math.radians(lat)
    return (111412.84 * math.cos(p) - 93.5 * math.cos(3 * p), 111132.954 - 559.822 * math.cos(2 * p) + 1.175 * math.cos(4 * p))


STAC = 'https://stac.overturemaps.org/%s/collections.parquet'
THEMES = []


def stac_index(con, rel, data):
    """The release's STAC index (one row a file: its collection, s3 href and extent), fetched once a release."""
    f = os.path.join(data, rel, 'collections.parquet')
    if not os.path.exists(f):
        os.makedirs(os.path.dirname(f), exist_ok=True)
        # (G2: twenty shards at once draw HTTP 429 from the STAC host: tried again after a wait, spread by a random part)
        import random
        for tries in range(8):
            try:
                con.execute("COPY (SELECT collection, assets.aws.alternate.s3.href AS href, bbox FROM read_parquet('%s')) TO '%s' (FORMAT parquet)" % (STAC % rel, f + '.part'))
                os.replace(f + '.part', f); break
            except Exception as x:
                if tries == 7 or '429' not in str(x) and '503' not in str(x): raise
                w = 15 * (tries + 1) + random.uniform(0, 30)
                print('  STAC index: %s, again in %d s' % (str(x).split('\n')[0][:120], w), flush=True); time.sleep(w)
    return f


def files_for(con, index, coll, x0, y0, x1, y1):
    rows = con.execute("SELECT href FROM read_parquet('%s') WHERE collection = '%s' AND bbox.xmin <= %r AND bbox.xmax >= %r AND bbox.ymin <= %r AND bbox.ymax >= %r ORDER BY href"
                       % (index, coll, x1, x0, y1, y0)).fetchall()
    if not rows:
        # (G2, proving run 3: Overture has no address file near Egypt: the collection's first file, whose bbox
        #  filter then reads no row, keeps the stage's columns typed; an area with no file at all is still an error)
        rows = con.execute("SELECT href FROM read_parquet('%s') WHERE collection = '%s' ORDER BY href LIMIT 1" % (index, coll)).fetchall()
        if not rows: raise SystemExit('no %s file in the release' % coll)
        print('  (no %s file meets the area: none of its rows)' % coll, flush=True)
    return '[' + ', '.join("'%s'" % r[0] for r in rows) + ']'


def extract(area, A, rel, data):
    d = os.path.join(data, rel, area); os.makedirs(d, exist_ok=True)
    con = connect(True); t0 = time.time()
    index = stac_index(con, rel, data)
    V = dict(DIR=d, NAME=A['name'].replace("'", "''"), SUBTYPE=A['subtype'], COUNTRY=A['country'], LON=A['lon'], LAT=A['lat'], ID=A.get('division', ''))
    if A.get('box'):
        # (G2: a cell's area is its rectangle; no division asked for)
        x0, y0, x1, y1 = A['box']
        con.execute("""CREATE OR REPLACE TABLE area AS SELECT '%s' AS id, '%s' AS name, 'cell' AS subtype, '%s' AS country, NULL::VARCHAR AS region,
                       ST_SetCRS(ST_MakeEnvelope(%r, %r, %r, %r), 'OGC:CRS84') AS geom, %r::DOUBLE AS xmin, %r::DOUBLE AS ymin, %r::DOUBLE AS xmax, %r::DOUBLE AS ymax"""
                    % (area, V['NAME'], A['country'], x0, y0, x1, y1, x0, y0, x1, y1))
        con.execute("COPY area TO '%s/area.parquet' (FORMAT parquet)" % d.replace('\\', '/'))
    else:
        V['F_DIVISION_AREA'] = files_for(con, index, 'division_area', A['lon'], A['lat'], A['lon'], A['lat'])
        run(con, '01_area.sql', V)
    row = con.execute("SELECT id, name, xmin, ymin, xmax, ymax, ST_Area_Spheroid(geom) / 1e6 FROM area").fetchone()
    if not row: raise SystemExit('no division found for ' + area)
    print('  area %s %s bbox %.4f %.4f %.4f %.4f, %.1f km2' % (row[0], row[1], row[2], row[3], row[4], row[5], row[6]))
    B = 0.002
    V.update(X0=row[2], Y0=row[3], X1=row[4], Y1=row[5], B=B)
    for coll in ['building', 'building_part', 'segment', 'address', 'place', 'division', 'water', 'land_use', 'infrastructure', 'land']:
        V['F_' + coll.upper()] = files_for(con, index, coll, row[2] - B, row[3] - B, row[4] + B, row[5] + B)
    per = {}
    body = '\n'.join(l for l in sql_file('02_extract.sql', V).split('\n') if not l.lstrip().startswith('--'))
    for stmt in [x for x in body.split(';') if re.search(r'\bCOPY\b|\bCREATE\b', x)]:
        m = re.search(r"/(\w+)\.parquet' \(FORMAT", stmt)
        if m and THEMES and m.group(1) not in THEMES: continue   # (--themes: only those files fetched again)
        b0 = http_bytes(con)[1]; con.execute(stmt)
        if m: per[m.group(1)] = round((http_bytes(con)[1] - b0) / 1e6, 1)
    print('  02_extract.sql MB by file: %s' % per)
    om = osm_addresses(A, d, data, row[2:6], B) if not THEMES or 'addresses' in THEMES else None
    tg = None
    if A.get('tiger') and (not THEMES or 'tiger' in THEMES):
        tg = tiger(A, d, data, row[2:6], B)
        print('  TIGER/Line %s: %d records in the area (%.1f MB fetched)' % (tg['file'], tg['records'], tg['fetched_mb']))
    gh = None
    if not THEMES or 'ghsl' in THEMES:
        gh = ghsl(d, data, row[2:6], B)
        print('  GHSL %s: %d cells, built-up %.2f km2 in 1975, %.2f in 2020 (%.1f MB fetched)' % (gh['tile'], gh['cells'], gh['built75_km2'], gh['built20_km2'], gh['fetched_mb']))
    n, b = http_bytes(con)
    prev =json.load(open(os.path.join(d, 'extract.json'))) if THEMES and os.path.exists(os.path.join(d, 'extract.json')) else None
    if prev: n, b = n + prev['requests'], b + prev['bytes']   # (a partial fetch adds to the area's total)
    counts = {}
    for t in ['buildings', 'segments', 'addresses', 'places', 'settlements', 'water']:
        counts[t] = con.execute("SELECT count(*) FROM read_parquet('%s/%s.parquet')" % (d, t)).fetchone()[0]
    out = dict(area=area, release=rel, division=row[0], name=row[1], bbox=list(row[2:6]), km2=round(row[6], 1),
               requests=n, bytes=b, seconds=round(time.time() - t0, 1), counts=counts)
    if tg: out['tiger'] = tg
    elif prev and prev.get('tiger'): out['tiger'] = prev['tiger']
    if om: out['osm'] = om
    elif prev and prev.get('osm'): out['osm'] = prev['osm']
    if gh: out['ghsl'] = gh
    elif prev and prev.get('ghsl'): out['ghsl'] = prev['ghsl']
    json.dump(out, open(os.path.join(d, 'extract.json'), 'w'), indent=1)
    print('  fetched %.1f MB in %d requests, %.0f s; %s' % (b / 1e6, n, time.time() - t0, counts), flush=True)
    return out


def tiger(A, d, data, bbox, B):
    """B2 (0.8.3): the county's TIGER/Line address ranges (ADDRFEAT: one record an edge's ranges, the left and right
    sides' first and last house numbers from the edge's first vertex), cut to the area grown by B into tiger.parquet.
    The zip is fetched once into <data>/tiger/<year>/ (6.5 MB for Wayne County) and read in place by GDAL (/vsizip/).
    TIGER is in NAD83 (EPSG:4269); it is labeled as Overture's WGS 84 lon/lat (OGC:CRS84) without a transformation: the
    two differ by about a meter in the United States, under TIGER's own positional accuracy."""
    import urllib.request
    name = 'tl_%s_%s_addrfeat' % (TIGER_YEAR, A['tiger'])
    z = os.path.join(data, 'tiger', TIGER_YEAR, name + '.zip'); fetched = 0
    if not os.path.exists(z):
        os.makedirs(os.path.dirname(z), exist_ok=True)
        req = urllib.request.Request(TIGER_URL % (TIGER_YEAR, TIGER_YEAR, A['tiger']), headers={'User-Agent': 'continuity-slice-build'})
        with urllib.request.urlopen(req, timeout=300) as r: b = r.read()
        with open(z + '.part', 'wb') as f: f.write(b)
        os.replace(z + '.part', z); fetched = len(b)
    con = connect(False); x0, y0, x1, y1 = bbox
    out = os.path.join(d, 'tiger.parquet').replace('\\', '/')
    con.execute("""COPY (
      SELECT TLID AS tlid, FULLNAME AS street, TRY_CAST(LFROMHN AS INTEGER) AS lf, TRY_CAST(LTOHN AS INTEGER) AS lt,
             TRY_CAST(RFROMHN AS INTEGER) AS rf, TRY_CAST(RTOHN AS INTEGER) AS rt, ST_SetCRS(geom, 'OGC:CRS84') AS geometry
      FROM ST_Read('/vsizip/%s/%s.shp')
      WHERE ST_Intersects(geom, ST_MakeEnvelope(%r, %r, %r, %r))
      ORDER BY tlid, lf NULLS LAST, rf NULLS LAST, lt NULLS LAST, rt NULLS LAST
    ) TO '%s' (FORMAT parquet, COMPRESSION zstd)""" % (z.replace('\\', '/'), name, x0 - B, y0 - B, x1 + B, y1 + B, out))
    n = con.execute("SELECT count(*) FROM read_parquet('%s')" % out).fetchone()[0]
    return dict(file=name + '.zip', fetched_mb=round(fetched / 1e6, 1), records=n)


GHSL_URL = ('https://jeodpp.jrc.ec.europa.eu/ftp/jrc-opendata/GHSL/GHS_BUILT_S_GLOBE_R2023A/'
            'GHS_BUILT_S_%s_GLOBE_R2023A_4326_3ss/V1-0/tiles/%s.zip')
GHSL_EPOCHS = ('E1975', 'E2020')
GHSL_COG = 'https://jrc-ghsl.s3.eu-central-1.amazonaws.com/ghs-built-s/r2023a/4326/3asec/%s/GHS_BUILT_S_%s_GLOBE_R2023A_4326_3ss_V1_0.tif'


def osm_addresses(A, d, data, bbox, B):
    """G2 (after proving run 2): a region with an OpenStreetMap extract (REGIONS[r]['osm']) has its house numbers in
    <data>/osm/<region>.parquet (tools/osm_addresses.py); the points in the area grown by B join the area's
    addresses.parquet, after Overture's, in the same columns (stage 06 takes them alike)."""
    rg = A.get('unit_of')
    if not rg or not REGIONS.get(rg, {}).get('osm'): return None
    f = os.path.join(data, 'osm', rg + '.parquet').replace('\\', '/')
    if not os.path.exists(f): raise SystemExit('%s: no OpenStreetMap addresses (%s): run tools/osm_addresses.py --region %s' % (rg, f, rg))
    x0, y0, x1, y1 = bbox; af = os.path.join(d, 'addresses.parquet').replace('\\', '/')
    con = connect(False)
    osm = ("SELECT id, number, street, unit, postcode, postal_city, src, lic, geometry FROM read_parquet('%s') "
           "WHERE bbox.xmin BETWEEN %r AND %r AND bbox.ymin BETWEEN %r AND %r" % (f, x0 - B, x1 + B, y0 - B, y1 + B))
    have = con.execute("SELECT count(*) FROM read_parquet('%s')" % af).fetchone()[0]
    q = ("SELECT * FROM read_parquet('%s') UNION ALL BY NAME (%s ORDER BY id)" % (af, osm)) if have else osm + ' ORDER BY id'
    con.execute("COPY (%s) TO '%s.part' (FORMAT parquet, COMPRESSION zstd)" % (q, af)); os.replace(af + '.part', af)
    n = con.execute("SELECT count(*) FROM (%s)" % osm).fetchone()[0]
    meta = json.load(open(os.path.join(data, 'osm', rg + '.json')))
    print('  OpenStreetMap: %d address points in the area (extract of %s)' % (n, meta.get('date') or '?'), flush=True)
    return dict(points=n, date=meta.get('date'), source=meta.get('source'))


SPLIT_M = 400   # (m: a street's seeds farther apart than this, with none between, are two streets)
PLACE_KM = 30   # (a register place's settlement point within this of a street's middle: Novosibirsk's own streets reach ~25 km)
RU_TYPES = set('''улица ул переулок пер проспект пр пр-кт просп площадь пл бульвар б-р бул шоссе ш проезд пр-д тупик туп
набережная наб микрорайон мкр квартал кв-л кв тракт аллея ал линия лн тер территория снт днт тсн дорога дор спуск сп заезд
разъезд въезд километр км парк сквер село деревня поселок пос'''.split())


def street_key(s):
    """A street's name for matching the register's to the map's: lower case, ё as е, its type words dropped ('улица',
    'пер.'), the rest sorted ('Береговая 1-я' = '1-я Береговая')."""
    if not s: return ''
    w = re.sub(r'[^\w\-]+', ' ', s.lower().replace('ё', 'е')).split()
    return ' '.join(sorted(x.strip('-') for x in w if x.strip('-') and x.strip('.-') not in RU_TYPES))


def street_numbers(con, A, d, data, V):
    """G2 (after proving run 2): the numbers of a region whose own addresses are sparse (REGIONS[r]['gar']: Russia),
    after stage 06 and before stage 07, for the seeds stage 06 left without one but near a named road.
    A street is a road name in a town (the settlement nearest to the road's middle, as stage 08's search rows), split
    where its seeds part by more than SPLIT_M. A street's seeds are put in order along it (the main axis of their centers), oriented by their known numbers where
    two or more differ, else from the end nearer the town's point (a Russian street is numbered from the center);
    each seed's side is its nearest road's side, turned to the street's direction; a side's parity by its known
    numbers, else odd on the left. Known numbers (an address point inside the footprint) stay and bound the rest.
    (1) A street in the house register (tools/gar_houses.py: of the register's places with a street of that name, the
        one with a settlement of its name nearest, within PLACE_KM, if one district alone has the street there): the
        register's numbers of the side's parity that no known number has, between each two known numbers, are spread
        over the unnumbered seeds there in order; with fewer numbers than seeds the largest seeds take them (sheds and
        garages have none). how 'gar'. (2) Any other named street: stage 06's interpolated number where it found one;
        else numbers made, between two known numbers evenly, past the last one by 2 a seed, from 1 or 2 on a street
        with none. how 'gen'. The same input gives the same numbers."""
    rg = A.get('unit_of'); R = REGIONS.get(rg or '', {})
    if 'gar' not in R: return {}
    gf = os.path.join(data, 'osm', rg + '_gar.parquet').replace('\\', '/')
    if not os.path.exists(gf): raise SystemExit('%s: no house register (%s): run tools/gar_houses.py --region %s' % (rg, gf, rg))
    sf = os.path.join(d, 'settlements.parquet').replace('\\', '/')
    con.execute("""CREATE OR REPLACE TABLE gst AS SELECT id, name, %s AS town, coalesce(population, 0) AS pop, loc(geometry) AS pm
                   FROM %s WHERE name IS NOT NULL""" % (V['ST_TOWN'], V.get('_TYPED', {}).get("read_parquet('%s')" % sf, "read_parquet('%s')" % sf)))
    con.execute("""CREATE OR REPLACE TABLE grt AS
      SELECT r.id AS rid, (SELECT arg_min(st.town, (ST_Distance(st.pm, ST_Centroid(r.gm0)), st.id)) FROM gst st) AS town,
             ST_X(ST_StartPoint(r.gm0)) AS ax, ST_Y(ST_StartPoint(r.gm0)) AS ay, ST_X(ST_EndPoint(r.gm0)) AS bx, ST_Y(ST_EndPoint(r.gm0)) AS by
      FROM rd r WHERE r.id IN (SELECT rid FROM sroad)""")
    towns = {t: (x, y) for t, x, y in con.execute("""SELECT town, ST_X(arg_max(pm, (pop, id))), ST_Y(arg_max(pm, (pop, id)))
                                                     FROM gst WHERE name = town GROUP BY town""").fetchall()}
    rows = con.execute("""SELECT s.id, ST_X(s.cm), ST_Y(s.cm), s.area, r.name, r.side, t.town, t.ax, t.ay, t.bx, t.by, n.n, n.how, n.street
      FROM seeds0 s JOIN sroad r USING (id) JOIN grt t USING (rid) JOIN snum n USING (id) ORDER BY t.town, r.name, s.id""").fetchall()
    # the register's streets by (place, street): its numbers, the districts that have it; a place's points: the
    # settlements of its name in the area (Overture's names; a street's own town is often a city district or a rural
    # council, the register's a town or a village)
    pkey = lambda s: (s or '').lower().replace('ё', 'е').strip()
    reg = collections.defaultdict(set); dist = collections.defaultdict(set); cand = collections.defaultdict(set)
    for district, place, street, n in con.execute("""SELECT district, place, street, n FROM read_parquet('%s')
            WHERE place IS NOT NULL AND street IS NOT NULL AND n > 0""" % gf).fetchall():
        k = (pkey(place), street_key(street)); reg[k].add(n); dist[k].add(district); cand[k[1]].add(k[0])
    pts = collections.defaultdict(list)
    for name, x, y in con.execute("SELECT name, ST_X(pm), ST_Y(pm) FROM gst ORDER BY id").fetchall(): pts[pkey(name)].append((x, y))
    streets = collections.defaultdict(list)
    for r in rows:
        k = (r[6] or '', street_key(r[4]))
        # (a seed numbered by an address of another street, a corner's, is that street's: not this one's)
        if k[1] and not (r[12] == 'in' and street_key(r[13]) != k[1]): streets[k].append(r)
    # a name's seeds in one town split where they part by more than SPLIT_M (two villages' Центральная, a street's
    # namesake across the city): grid cells of SPLIT_M joined to their 8 neighbors
    split = {}
    for k in sorted(streets):
        cell = collections.defaultdict(list)
        for r in streets[k]: cell[(math.floor(r[1] / SPLIT_M), math.floor(r[2] / SPLIT_M))].append(r)
        up = {c: c for c in cell}
        def root(c):
            while up[c] != c: up[c] = up[up[c]]; c = up[c]
            return c
        for (cx, cy) in sorted(cell):
            for dx in (-1, 0, 1):
                for dy in (-1, 0, 1):
                    o = (cx + dx, cy + dy)
                    if o in cell: a, b = root((cx, cy)), root(o); up[max(a, b)] = min(a, b)
        parts = collections.defaultdict(list)
        for c in sorted(cell): parts[root(c)].extend(cell[c])
        for j, rt in enumerate(sorted(parts)): split[k + (j,)] = parts[rt]
    streets = split

    def register(k, S):
        """The register's street for a map street: of the places that have a street of its name, the nearest (by a
        settlement point of the place's name, within PLACE_KM), when one district alone has it there."""
        mx = sum(r[1] for r in S) / len(S); my = sum(r[2] for r in S) / len(S); best = None
        for pk in sorted(cand.get(k[1], ())):
            for x, y in pts.get(pk, ()):
                dd = math.hypot(x - mx, y - my)
                if dd <= PLACE_KM * 1000 and (best is None or dd < best[0]): best = (dd, pk)
        if best is None: return None
        g = (best[1], k[1])   # (k: town, street, part)
        return sorted(reg[g]) if len(dist[g]) == 1 else None

    def place(R2, C):
        """C's numbers over the seeds R2 (in order): spread evenly; with fewer numbers, the largest seeds take them."""
        if len(C) >= len(R2): return [(r[0], C[min(len(C) - 1, int((i + 0.5) * len(C) / len(R2)))]) for i, r in enumerate(R2)]
        big = set(x[0] for x in sorted(R2, key=lambda r: (-r[3], r[0]))[:len(C)])
        it = iter(C)
        return [(r[0], next(it) if r[0] in big else None) for r in R2]

    out, c = [], collections.Counter()
    for k in sorted(streets):
        S = streets[k]
        gar = register(k, S)
        c['streets_register' if gar else 'streets_made'] += 1
        known = (lambda r: r[12] == 'in') if gar else (lambda r: r[12] is not None)
        # the street's axis: the main direction of its seeds' centers
        mx = sum(r[1] for r in S) / len(S); my = sum(r[2] for r in S) / len(S)
        sxx = sum((r[1] - mx) ** 2 for r in S); syy = sum((r[2] - my) ** 2 for r in S); sxy = sum((r[1] - mx) * (r[2] - my) for r in S)
        th = 0.5 * math.atan2(2 * sxy, sxx - syy); ux, uy = math.cos(th), math.sin(th)
        p = {r[0]: (r[1] - mx) * ux + (r[2] - my) * uy for r in S}
        kn = [(p[r[0]], r[11]) for r in S if known(r)]
        if len({n for _, n in kn}) >= 2:
            m = sum(q for q, _ in kn) / len(kn); flip = sum((q - m) * n for q, n in kn) < 0
        else:
            tp = towns.get(k[0]); lo_end, hi_end = min(p.values()), max(p.values())
            if tp: q = (tp[0] - mx) * ux + (tp[1] - my) * uy; flip = abs(q - hi_end) < abs(q - lo_end)
            else: flip = False
        if flip: ux, uy = -ux, -uy; p = {i: -v for i, v in p.items()}
        sides = {1: [], -1: []}
        for r in S:
            sd = r[5] * (1 if (r[9] - r[7]) * ux + (r[10] - r[8]) * uy >= 0 else -1)
            if sd: sides[sd].append(r)
        par = {}
        for sd, L in sides.items():
            ks = [r[11] % 2 for r in L if known(r)]
            if ks and max(ks.count(0), ks.count(1)) >= 0.7 * len(ks): par[sd] = 1 if ks.count(1) > ks.count(0) else 0
        if len(par) == 1: sd = next(iter(par)); par[-sd] = 1 - par[sd]
        elif len(par) == 0 or par[1] == par[-1]: par = {1: 1, -1: 0}
        used = {r[11] for r in S if known(r)}
        for sd, L in sides.items():
            L.sort(key=lambda r: (p[r[0]], r[0]))
            runs, cur, lo = [], [], 0
            for r in L:
                if known(r):
                    if r[11] > lo: runs.append((lo, r[11], cur)); cur, lo = [], r[11]
                else: cur.append(r)
            runs.append((lo, None, cur))
            for lo, hi, R2 in runs:
                if not R2: continue
                if gar: C = [n for n in gar if n % 2 == par[sd] and n > lo and (hi is None or n < hi) and n not in used]
                else:
                    s0 = lo + 1 if (lo + 1) % 2 == par[sd] else lo + 2
                    C = list(range(s0, hi, 2)) if hi is not None else [s0 + 2 * i for i in range(len(R2))]
                for i, n in place(R2, C): out.append((i, n, ('gar' if gar else 'gen') if n else None))
    f = os.path.join(d, 'numbers_made.csv')
    with open(f, 'w', encoding='utf-8') as o:
        o.write('id,n,how\n')
        for i, n, h in sorted(out): o.write('%s,%s,%s\n' % (i, '' if n is None else n, h or ''))
    con.execute("""CREATE OR REPLACE TABLE gmade AS SELECT * FROM read_csv('%s', header = true,
                   columns = {'id': 'VARCHAR', 'n': 'INTEGER', 'how': 'VARCHAR'})""" % f.replace('\\', '/'))
    os.remove(f)
    con.execute("UPDATE snum SET n = g.n, how = g.how FROM gmade g WHERE snum.id = g.id")
    c['seeds_number_register'] = sum(1 for x in out if x[2] == 'gar'); c['seeds_number_made'] = sum(1 for x in out if x[2] == 'gen')
    c['register_streets'] = len(reg)
    con.execute("CREATE OR REPLACE TABLE counts AS SELECT *, %s FROM counts" % ', '.join('%d AS %s' % (v, k) for k, v in sorted(c.items())))
    return dict(c)


def ghsl(d, data, bbox, B):
    """B3 (0.8.4): the European Commission JRC's Global Human Settlement Layer, built-up surface (GHS-BUILT-S R2023A),
    for 1975 and 2020 at 3 arc-seconds (about 90 by 65 m at Detroit's latitude): each cell's built-up square meters.
    The 10-degree tile holding the area (rows from 89.1 N, columns from 180.0 W, both about 0.008 degrees off the
    round numbers: the grid is read from the tile's own transform) is fetched once a year into <data>/ghsl/R2023A/
    (31-65 MB each) and read in place (rasterio over GDAL's /vsizip/); the area's window grown by B goes to ghsl.csv
    (cells with built-up in either year: ix, iy from the window's top-left corner, b75, b20) and its grid to the
    result (x0, y0, res): stage 07 finds a seed's cell by floor((lon - x0) / res), floor((y0 - lat) / res)."""
    import urllib.request, rasterio
    from rasterio.windows import from_bounds
    x0, y0, x1, y1 = bbox; x0 -= B; y0 -= B; x1 += B; y1 += B
    def tile_of(lon, lat): return 'R%d_C%d' % (int((89.1 - lat) // 10) + 1, int((lon + 180.0) // 10) + 1)
    tile = tile_of((x0 + x1) / 2, (y0 + y1) / 2)
    # (S4: an area across a tile's edge, Gogebic County on 89.1 W, reads every tile under its corners onto the center tile's grid)
    tiles = [tile] + sorted({tile_of(x, y) for x in (x0, x1) for y in (y0, y1)} - {tile})
    grids, fetched = {}, 0
    # (2026-12-12: the JRC's host down for hours: where a tile is not cached, the area's window is read from the same
    # product's cloud-optimized global GeoTIFF on AWS Open Data (bucket jrc-ghsl, eu-central-1, no account), by HTTP
    # ranges: the same values on the same grid (the origin 2.5e-9 degrees off), no 31-65 MB zip; the JRC last)
    have = all(os.path.exists(os.path.join(data, 'ghsl', 'R2023A', 'GHS_BUILT_S_%s_GLOBE_R2023A_4326_3ss_V1_0_%s.zip' % (e, t)))
               for e in GHSL_EPOCHS for t in tiles)
    if not have and os.environ.get('CW_GHSL_COG', '1') != '0':
        try:
            with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN='EMPTY_DIR', CPL_VSIL_CURL_ALLOWED_EXTENSIONS='.tif', GDAL_HTTP_MAX_RETRY='6', GDAL_HTTP_RETRY_DELAY='10'):
                for e in GHSL_EPOCHS:
                    with rasterio.open('/vsicurl/' + GHSL_COG % (e[1:], e)) as r:
                        w = from_bounds(x0, y0, x1, y1, r.transform).round_offsets().round_lengths()
                        res = r.transform.a
                        gx0, gy0 = r.transform.c + w.col_off * res, r.transform.f - w.row_off * res
                        grids[e] = r.read(1, window=w)
            tiles = ['cog']
        except Exception as x:   # (rasterio's errors are not OSErrors)
            print('  GHSL: the AWS copy failed (%s): the JRC\'s tiles' % x, flush=True); grids = {}
    for e in (GHSL_EPOCHS if not grids else ()):
        for k, t in enumerate(tiles):
            name = 'GHS_BUILT_S_%s_GLOBE_R2023A_4326_3ss_V1_0_%s' % (e, t)
            z = os.path.join(data, 'ghsl', 'R2023A', name + '.zip')
            if not os.path.exists(z):
                os.makedirs(os.path.dirname(z), exist_ok=True)
                req = urllib.request.Request(GHSL_URL % (e, name), headers={'User-Agent': 'continuity-slice-build'})
                for tries in range(4):   # (G2: the JRC's host times out now and then from the runners: tried again)
                    try:
                        with urllib.request.urlopen(req, timeout=900) as r, open(z + '.part', 'wb') as f:
                            while True:
                                b = r.read(1 << 20)
                                if not b: break
                                f.write(b); fetched += len(b)
                        break
                    except OSError as x:
                        if tries == 3: raise
                        print('  GHSL %s: %s, again in %d s' % (name, x, 30 * (tries + 1)), flush=True); time.sleep(30 * (tries + 1))
                os.replace(z + '.part', z)
            with rasterio.open('/vsizip/%s/%s.tif' % (z.replace('\\', '/'), name)) as r:
                if k == 0:
                    w = from_bounds(x0, y0, x1, y1, r.transform).round_offsets().round_lengths()
                    res = r.transform.a; ref = r.transform
                    gx0, gy0 = r.transform.c + w.col_off * res, r.transform.f - w.row_off * res
                    if len(tiles) == 1:
                        grids[e] = r.read(1, window=w); continue
                    import numpy as np
                    from rasterio.windows import Window
                    grids[e] = r.read(1, window=w, boundless=True, fill_value=0)
                    continue
                dc, dr = round((r.transform.c - ref.c) / res), round((ref.f - r.transform.f) / res)
                part = r.read(1, window=Window(w.col_off - dc, w.row_off - dr, w.width, w.height), boundless=True, fill_value=0)
                grids[e] = np.maximum(grids[e], part)
    a, b20 = grids['E1975'], grids['E2020']
    out = os.path.join(d, 'ghsl.csv')
    n = 0
    with open(out, 'w', newline='\n') as f:
        f.write('ix,iy,b75,b20\n')
        for iy in range(a.shape[0]):
            for ix in range(a.shape[1]):
                if a[iy, ix] or b20[iy, ix]:
                    f.write('%d,%d,%d,%d\n' % (ix, iy, a[iy, ix], b20[iy, ix])); n += 1
    return dict(tile='+'.join(tiles), x0=gx0, y0=gy0, res=res, cols=int(a.shape[1]), rows=int(a.shape[0]), cells=n,
                built75_km2=round(float(a.sum()) / 1e6, 2), built20_km2=round(float(b20.sum()) / 1e6, 2),
                fetched_mb=round(fetched / 1e6, 1))


# a table of TIGER's columns with no rows: an area outside the United States (or extracted before 0.8.3) has no ranges
TIGER_NONE = ("(SELECT NULL::BIGINT AS tlid, NULL::VARCHAR AS street, NULL::INTEGER AS lf, NULL::INTEGER AS lt, "
              "NULL::INTEGER AS rf, NULL::INTEGER AS rt, NULL::GEOMETRY AS geometry WHERE false)")

GHSL_NONE = "(SELECT NULL::INTEGER AS ix, NULL::INTEGER AS iy, NULL::DOUBLE AS b75, NULL::DOUBLE AS b20 WHERE false)"

DERIVE = ['00_common.sql', '03_buildings.sql', '04_outbuildings.sql', '05_roads.sql', '06_addresses.sql', '07_seeds.sql', '08_places.sql', '09_landuse.sql', '09b_yards.sql', '09c_green.sql', '10_parks.sql', '10b_planting.sql', '11_airports.sql', '12_street.sql']

# (2026-12-23, notes/A_nyc.md, round 5) the yards of stage 09b: where the rows and tenements stand with their backs to a yard: Manhattan with inner Brooklyn (data/vernacular.js's box of us_newyork);
# within it, OFFICE: Midtown, the Financial District with Tribeca and Chinatown, SoHo: mostly paved
YARDS = [(-74.026, 40.660, -73.915, 40.880)]
YARDS_OFFICE = [(-74.010, 40.747, -73.965, 40.764), (-74.022, 40.700, -73.996, 40.7185), (-74.006, 40.7185, -73.9965, 40.7255)]

# (2026-12-23, notes/A_paris.md) the green ground behind the houses, measured from the air (stage 09c): region -> tools/fixtures/green/<file>
# (2026-12-29, Japan, notes/A_tokyo.md) heights, floors and uses measured by a city's official 3D model, for the outlines the map gives none (stage 03): region -> tools/fixtures/heights/<file>
# (tools/plateau.py heights: its header; the use codes are PLATEAU's Building_usage)
HEIGHTS = {'g5_osakasouth': 'osakasouth.csv.gz', 'g5_kyotostation': 'kyotostation.csv.gz', 'g5_kyotokinkaku': 'kyotokinkaku.csv.gz', 'g5_kyotoginkaku': 'kyotoginkaku.csv.gz', 'g5_tokyo': 'tokyo.csv.gz', 'g5_tokyoasakusa': 'tokyo.csv.gz', 'g5_kyoto': 'kyoto.csv.gz', 'g5_kyotowest': 'kyotowest.csv.gz', 'g5_osaka': 'osaka.csv.gz', 'g5_tokyowest': 'tokyowest.csv.gz', 'g5_cairo': 'cairo.csv.gz'}
STEPS = {'g5_osakasouth': 'osakasouth_parts.csv.gz', 'g5_kyotostation': 'kyotostation_parts.csv.gz', 'g5_kyotokinkaku': 'kyotokinkaku_parts.csv.gz', 'g5_kyotoginkaku': 'kyotoginkaku_parts.csv.gz', 'g5_tokyo': 'tokyo_parts.csv.gz', 'g5_tokyoasakusa': 'tokyo_parts.csv.gz', 'g5_kyoto': 'kyoto_parts.csv.gz', 'g5_kyotowest': 'kyotowest_parts.csv.gz', 'g5_osaka': 'osaka_parts.csv.gz', 'g5_tokyowest': 'tokyowest_parts.csv.gz', 'g5_melbournecenter': 'melbourne_roofs.csv.gz', 'g5_sydney': 'sydney_roofs.csv.gz'}   # (the same survey's steps, a tower over its podium, for the buildings the map holds as one outline: tools/plateau.py parts) (Australia: roofs on posts alone, tools/platform_roofs.py)
HEIGHTS = {'g5_cairo': 'cairo.csv.gz', 'g5_giza': 'giza.csv.gz', 'g5_tokyo': 'tokyo.csv.gz', 'g5_tokyoasakusa': 'tokyo.csv.gz', 'g5_kyoto': 'kyoto.csv.gz', 'g5_osaka': 'osaka.csv.gz', 'g5_tokyowest': 'tokyowest.csv.gz'}
# (2027-01-01, notes/A_cairo.md) houses laid out by rule in the real blocks of a city whose traced outlines leave most of it out (tools/cairo_fabric.py): region -> tools/fixtures/heights/<file>
INFILL = {'g5_cairo': 'cairo_infill.csv.gz'}


def infill(con, d, name):
    """the cell's buildings with the made houses among them, as <d>/infill/buildings.parquet; their ids from their places, always the same"""
    import gzip, hashlib
    o = os.path.join(d, 'infill'); os.makedirs(o, exist_ok=True); L = gzip.open(os.path.join(ROOT, 'tools', 'fixtures', 'heights', name), 'rt').read().split('\n'); lon, lat, kx, ky = map(float, L[0].split(';')); rows = []
    for r in L[1:]:
        if not r: continue
        h, g = r.split(';'); R = []
        for q in g.split('/'):
            v = [int(x) for x in q.split()]; x = y = 0; P = []
            for i in range(0, len(v), 2): x += v[i]; y += v[i + 1]; P.append('%.7f %.7f' % (lon + x / 10 / kx, lat + y / 10 / ky))
            R.append('(%s)' % ', '.join(P + P[:1]))
        m = hashlib.md5(('infill ' + R[0]).encode()).hexdigest(); rows.append('%s-%s-%s-%s-%s\t%.1f\tPOLYGON (%s)' % (m[:8], m[8:12], m[12:16], m[16:20], m[20:], int(h) / 10, ', '.join(R)))
    f = os.path.join(o, 'made.tsv'); open(f, 'w').write('\n'.join(rows) + '\n'); q = lambda p: p.replace('\\', '/')
    con.execute("COPY (SELECT * FROM read_parquet('%s/buildings.parquet') UNION ALL BY NAME SELECT id, h AS height, 'Continuity' AS src, 'ODbL-1.0' AS lic, ST_SetCRS(ST_GeomFromText(w), 'OGC:CRS84') AS geometry FROM read_csv('%s', delim = '\t', header = false, columns = {'id': 'VARCHAR', 'h': 'DOUBLE', 'w': 'VARCHAR'})) TO '%s/buildings.parquet' (FORMAT parquet)" % (q(d), q(f), q(o)))
    return o


STEPS_SQL = ("(SELECT * FROM read_parquet('%s') UNION ALL BY NAME SELECT 'step' || row_number() OVER (ORDER BY c.id, c.h0, c.wkt) AS id, b.id AS building_id, c.h / 10.0::DOUBLE AS height, c.h0 / 10.0::DOUBLE AS min_height, "
             "CASE c.kind WHEN 'c' THEN '#a9adac' WHEN 'o' THEN '#8b908f' WHEN 'p' THEN '#a39f96' END AS facade_color, CASE c.kind WHEN 'c' THEN '#b4b7b5' WHEN 'o' THEN '#8b908f' WHEN 'p' THEN '#aeaaa1' END AS roof_color, "
             "ST_GeomFromText(c.wkt) AS geometry FROM read_csv('%s', delim = ';', header = true, columns = {'id': 'VARCHAR', 'h0': 'INTEGER', 'h': 'INTEGER', 'wkt': 'VARCHAR', 'kind': 'VARCHAR'}) c "
             "JOIN (SELECT id FROM read_parquet('%s')) b ON b.id[1:11] = c.id)")
HEIGHTS_NONE = '(SELECT NULL::VARCHAR AS vid, NULL::DOUBLE AS h, NULL::INTEGER AS fl, NULL::VARCHAR AS cls, NULL::VARCHAR AS rsh, NULL::DOUBLE AS rh WHERE false)'
HEIGHTS_SQL = ("(SELECT id AS vid, h / 10.0::DOUBLE AS h, nullif(fl, 0) AS fl, CASE WHEN use IN ('412', '414') THEN 'apartments' WHEN use IN ('411', '413', '415') THEN CASE WHEN wood IN ('w', 'm') THEN 'house' ELSE 'residential' END "
               "WHEN use = '401' THEN 'office' WHEN use IN ('402', '404') THEN 'retail' WHEN use = '403' THEN 'hotel' WHEN use = '431' THEN 'warehouse' WHEN use = '441' THEN 'industrial' END AS cls, "
               "CASE roof WHEN 'f' THEN 'flat' WHEN 'g' THEN 'gabled' WHEN 'h' THEN 'hipped' END AS rsh, rh / 10.0::DOUBLE AS rh "
               "FROM read_csv('%s', columns = {'id': 'VARCHAR', 'h': 'INTEGER', 'fl': 'INTEGER', 'use': 'VARCHAR', 'wood': 'VARCHAR', 'roof': 'VARCHAR', 'rh': 'INTEGER'}, header = true))")

GREEN = {'g5_toronto': 'tor.csv.gz', 'g5_montreal': 'mtl.csv.gz', 'g5_auckland': 'akl.csv.gz', 'g5_wellington': 'wlg.csv.gz', 'g5_christchurch': 'chc.csv.gz', 'dc': 'dc.csv.gz', 'g5_pariscenter': 'par.csv.gz', 'g5_vienna': 'vie.csv.gz', 'g5_viennabelvedere': 'vie_belvedere.csv.gz', 'g5_viennaeast': 'vie_east.csv.gz', 'g5_viennaschoenbrunn': 'vie_schoenbrunn.csv.gz'}   # (2026-12-24: Vienna's by tools/tree_cover.py vie --cell; 2026-12-26: Washington's paving, k 'p', by tools/dc_walks.py)

# (New Zealand, 2026-12-29, notes/A_newzealand.md) walls, roofs and roof colors measured from the air (tools/roof_measure.py) where the map has next to none: region -> tools/fixtures/measured/<file>
MEASURED = {'rome_centro': 'rome.csv.gz', 'g5_auckland': 'auckland.csv.gz', 'g5_wellington': 'wellington.csv.gz', 'g5_christchurch': 'christchurch.csv.gz', 'g5_melbournecenter': 'melbourne.csv.gz'}
# (Australia, 2026-12-29, notes/A_melbourne.md) and building parts from a council's measured slabs (tools/melbourne_footprints.py), for outlines without parts of their own
MEASURED_PARTS = {'rome_centro': 'rome_parts.csv.gz', 'g5_melbournecenter': 'melbourne_parts.csv.gz'}


def measured(con, d, name):
    """The cell's buildings and building parts with the measured walls, roof shape, rise and color in them, as parquet files of their own in <d>/measured:
    a building's height is the scan's; its roof's shape, rise and color, and all of a part's, only where the map gives none
    (the page draws no pitched roof on walls under 3 m: a lower eave is lifted to that, its ridge kept; an orange roof is one of tiles)."""
    import ast   # (its table of colors read, not the tool imported: it needs scipy)
    src = open(os.path.join(ROOT, 'tools', 'roof_measure.py')).read(); i = src.index('PALETTE = ') + 10; pal = ast.literal_eval(src[i:src.index('}', i) + 1]); pal.update(l='#96604f', m='#7d4c42', n='#b28e78')   # (drawn a little grayer than the photograph's palette: the page's own light and steel add to a red)
    o = os.path.join(d, 'measured'); os.makedirs(o, exist_ok=True)
    con.execute("CREATE OR REPLACE TEMP TABLE me AS SELECT id AS k, CASE WHEN shape <> 'f' THEN greatest(wall, 3) ELSE wall END AS wall, CASE WHEN shape <> 'f' AND wall < 3 THEN greatest(0.8, rise + wall - 3) ELSE rise END AS rise, shape, col FROM read_csv('%s', header = true, columns = {'id': 'VARCHAR', 'wall': 'DOUBLE', 'rise': 'DOUBLE', 'shape': 'VARCHAR', 'col': 'VARCHAR'})"
                % os.path.join(ROOT, 'tools', 'fixtures', 'measured', name).replace('\\', '/'))
    hexa = "CASE m.col " + ' '.join("WHEN '%s' THEN '%s'" % kv for kv in sorted(pal.items())) + ' END'
    shp = "CASE m.shape WHEN 'h' THEN 'hipped' WHEN 'g' THEN 'gabled' WHEN 'f' THEN 'flat' END"
    for f, h in (('buildings', 'coalesce(m.wall, b.height)'), ('building_parts', 'CASE WHEN b.height IS NULL AND b.num_floors IS NULL THEN m.wall ELSE b.height END')):
        p = os.path.join(d, f + '.parquet')
        if not os.path.exists(p): continue
        con.execute(("COPY (SELECT b.* REPLACE (%s AS height, coalesce(b.roof_shape, %s) AS roof_shape, coalesce(b.roof_height, CASE WHEN b.roof_shape IS NULL AND m.rise > 0 THEN m.rise END) AS roof_height, coalesce(b.roof_color, %s) AS roof_color, coalesce(b.roof_material, CASE WHEN m.col = 'n' AND m.shape <> 'f' THEN 'roof_tiles' END) AS roof_material) "
                     "FROM read_parquet('%s') b LEFT JOIN me m ON m.k = b.id[1:13] ORDER BY b.id) TO '%s' (FORMAT parquet)") % (h, shp, hexa, p, os.path.join(o, f + '.parquet')))
    if name in MEASURED.values() and any(MEASURED[k] == name for k in MEASURED_PARTS):
        q = os.path.join(ROOT, 'tools', 'fixtures', 'measured', next(v for k, v in MEASURED_PARTS.items() if MEASURED[k] == name)).replace('\\', '/')
        b, t = os.path.join(o, 'buildings.parquet'), os.path.join(o, 'building_parts.parquet')
        con.execute("CREATE OR REPLACE TEMP TABLE mp AS SELECT row_number() OVER () AS n, id, h, h0, roof, rise, wkt FROM read_csv('%s', header = true, columns = {'id': 'VARCHAR', 'h': 'DOUBLE', 'h0': 'DOUBLE', 'roof': 'VARCHAR', 'rise': 'DOUBLE', 'wkt': 'VARCHAR'})" % q)
        con.execute("COPY (SELECT * REPLACE (coalesce(has_parts, false) OR id IN (SELECT id FROM mp) AS has_parts) FROM read_parquet('%s') ORDER BY id) TO '%s' (FORMAT parquet)" % (b, b + '.new')); os.replace(b + '.new', b)
        con.execute(("COPY (SELECT * FROM (SELECT * FROM read_parquet('%s') UNION ALL BY NAME SELECT b.id || '-m' || lpad(m.n::VARCHAR, 5, '0') AS id, b.id AS building_id, m.h AS height, m.h0 AS min_height, m.roof AS roof_shape, m.rise AS roof_height, "
                     "b.facade_color, b.roof_color, ST_GeomFromText(m.wkt)::%s AS geometry FROM mp m JOIN read_parquet('%s') b ON b.id = m.id) ORDER BY id) TO '%s' (FORMAT parquet)") % (t, con.execute("SELECT column_type FROM (DESCRIBE SELECT geometry FROM read_parquet('%s'))" % t).fetchone()[0], b, t + '.new')); os.replace(t + '.new', t)
    return o.replace('\\', '/')

# (2026-12-29, notes/A_canada.md) walls and roofs measured building by building (stage 03): region -> tools/fixtures/heights/<file>
MEASURED_CA = {'g5_toronto': 'tor.csv.gz', 'g5_montreal': 'mtl.csv.gz', 'g5_ottawa': 'ott.csv.gz',
               'dc': 'dc.csv.gz',   # (2027-01-01, notes/A_dc_round42.md: the District whole, off its scan of 2024: tools/dc_heights.py)
               'athens': 'athens.csv.gz',   # (2027-01-01: floors by the counted neighbors', ESTIMATES: tools/athens_quarters.py)
               'g5_istanbul': 'istanbul.*csv.gz'}   # (2026-12-30: the small buildings of Topkapi's courts, by area, ESTIMATES: notes/A_istanbul.md; 2026-12-31: Balat's row houses, tools/ist/fen_heights.py, ESTIMATES)

# (2026-12-31, notes/A_istanbul.md) each roof's kind as seen from above (stage 03): region -> tools/fixtures/heights/<file>, made by tools/iss_photo.py; a kind -> shape, material, color (the look's own palette)
SEEN = {'g5_istanbul': 'istanbul_roofs.csv.gz'}
SEEN_KINDS = {'a': ('hipped', 'roof_tiles', '#a86a50'), 'b': ('hipped', 'roof_tiles', '#97583f'), 'c': ('hipped', 'roof_tiles', '#875242'), 'd': ('hipped', 'roof_tiles', '#734a40'),
              'p': ('flat', 'concrete', '#c3baa9'), 'w': ('flat', 'concrete', '#dedbd2'), 'g': ('flat', 'concrete', '#a09d97'), 'k': ('flat', 'concrete', '#7f7c77'), 'm': ('flat', 'metal', '#9aa1a5'), 'v': ('flat', 'copper', '#7fae95')}

def keep_zone_sql():
    """src/data/fidelity.js's zones as a predicate on the seeds' s.lon, s.lat (07_seeds.sql), through node"""
    import subprocess
    js = "process.stdout.write(require(%r).sql('s.lon', 's.lat'))" % os.path.join(ROOT, 'src', 'data', 'fidelity.js')
    return subprocess.run(['node', '-e', js], check=True, capture_output=True, text=True).stdout


def kept_sql():
    """src/data/fidelity.js's kept grounds as a predicate on lon, lat (07_seeds.sql: their small huts), through node"""
    import subprocess
    js = "process.stdout.write(JSON.stringify(require(%r).KEPT || []))" % os.path.join(ROOT, 'src', 'data', 'fidelity.js')
    B = json.loads(subprocess.run(['node', '-e', js], check=True, capture_output=True, text=True).stdout)
    return ' OR '.join('(lon BETWEEN %r AND %r AND lat BETWEEN %r AND %r)' % (b[0], b[2], b[1], b[3]) for b in B) or 'false'


def derive(area, A, rel, data):
    d = os.path.join(data, rel, area); o = os.path.join(d, 'out'); os.makedirs(o, exist_ok=True)
    ex = json.load(open(os.path.join(d, 'extract.json')))
    con = connect(False); t0 = time.time()
    x0, y0, x1, y1 = ex['bbox']; lon0, lat0 = (x0 + x1) / 2, (y0 + y1) / 2
    kx, ky = meters_per_degree(lat0)
    tf = os.path.join(d, 'tiger.parquet')
    V = dict(DIR=d, OUT=o, LON0=lon0, LAT0=lat0, KX=kx, KY=ky, STYLE=A['style'], PINNED='true' if area in AREAS else 'false',   # (PINNED: its seeds stay 0.8.1's, homes in saves stand on them)
             TIGER=("read_parquet('%s')" % tf.replace('\\', '/')) if A.get('tiger') and os.path.exists(tf) else TIGER_NONE)
    if A.get('box'):
        # (G2: a cell's round tile edges give a short middle (3.515625) that DuckDB reads as a DECIMAL, and its product
        #  with a 16-digit KX overflows; a division's long middle is read as a DOUBLE: so a cell's are cast)
        for k in ('LON0', 'LAT0', 'KX', 'KY'): V[k] = '(%r::DOUBLE)' % V[k]
    gf, g = os.path.join(d, 'ghsl.csv'), ex.get('ghsl')   # (B3: the area's GHSL cells; none before 0.8.4's extract)
    V.update(GHSL=("read_csv('%s', columns = {'ix': 'INTEGER', 'iy': 'INTEGER', 'b75': 'DOUBLE', 'b20': 'DOUBLE'}, header = true)" % gf.replace('\\', '/'))
             if g and os.path.exists(gf) else GHSL_NONE, GX0=repr(g['x0']) if g else 0, GY0=repr(g['y0']) if g else 0, GRES=repr(g['res']) if g else 1)
    # (S6: a settlement's town and chain; an extract from before 0.8.8 has neither: its own name and none)
    sc = [r[0] for r in con.execute("DESCRIBE SELECT * FROM read_parquet('%s')" % os.path.join(d, 'settlements.parquet').replace('\\', '/')).fetchall()]
    V.update(ST_TOWN='town' if 'town' in sc else 'name', ST_CHAIN='chain' if 'chain' in sc else "''")
    af = os.path.join(d, 'addresses.parquet').replace('\\', '/')
    V['ADDRESSES'] = ("read_parquet('%s')" % af) if con.execute("SELECT count(*) FROM read_parquet('%s')" % af).fetchone()[0] else ADDRESSES_NONE
    # (the landmarks: an extract from before 2026-12-12 has no parts: none)
    pf = os.path.join(d, 'building_parts.parquet').replace('\\', '/')
    V['PARTS'] = ("read_parquet('%s')" % pf) if os.path.exists(pf) else PARTS_NONE
    stp = os.path.join(ROOT, 'tools', 'fixtures', 'heights', STEPS.get(A.get('unit_of'), '-')).replace('\\', '/')
    if A.get('unit_of') in STEPS and os.path.exists(stp) and os.path.exists(pf): V['PARTS'] = STEPS_SQL % (pf, stp, os.path.join(d, 'buildings.parquet').replace('\\', '/'))
    # (2026-12-13: the platforms and the parking lots; an extract from before has none)
    inf = os.path.join(d, 'infrastructure.parquet').replace('\\', '/')
    V['YARDK'] = 'y' if A.get('unit_of') == 'g5_istanbul' else 'n'   # (2027-01-02: its mosques' and schools' yards, paved)
    V['INFRA'] = ("read_parquet('%s')" % inf) if os.path.exists(inf) else INFRA_NONE
    # (2026-12-29: the hedges, the tree rows and single trees, the pitches' sport; an extract from before has none; --themes planting)
    pf = os.path.join(d, 'planting.parquet').replace('\\', '/')
    V['PLANT'] = ("read_parquet('%s')" % pf) if os.path.exists(pf) else PLANT_NONE
    V['HEDGES'] = os.path.join(ROOT, 'tools', 'fixtures', 'green', 'hedges_*.csv').replace('\\', '/')
    # (2026-12-23, notes/A_airports.md: the airports' ground; an extract from before has none; --themes airports)
    af = os.path.join(d, 'airports.parquet').replace('\\', '/')
    V['AIRPORTS'] = ("read_parquet('%s')" % af) if os.path.exists(af) else AIRPORTS_NONE
    hf = os.path.join(ROOT, 'tools', 'fixtures', 'heights', HEIGHTS.get(A.get('unit_of'), '-')).replace('\\', '/')
    # (Kyoto: the survey's use 422, culture and welfare, under a pitched or unmeasured roof and of 2 floors at most is a temple's or a shrine's building here, its schools having flat roofs: an ESTIMATE)
    hsql = HEIGHTS_SQL.replace("WHEN use = '401'", "WHEN use = '422' AND coalesce(roof, '') <> 'f' AND coalesce(fl, 0) <= 2 THEN 'temple' WHEN use = '401'") if A.get('unit_of') in ('g5_kyoto', 'g5_kyotowest', 'g5_kyotostation', 'g5_kyotokinkaku', 'g5_kyotoginkaku') else HEIGHTS_SQL
    if A.get('unit_of') in ('g5_tokyo', 'g5_tokyoasakusa', 'g5_tokyowest', 'g5_osaka', 'g5_osakasouth'):   # (there a measured pitched roof and 3 floors at most: 9 in 10 of 45 names drawn at random were temples, shrines or their gates)
        hsql = HEIGHTS_SQL.replace("WHEN use = '401'", "WHEN use = '422' AND roof IN ('g', 'h') AND coalesce(fl, 0) <= 3 THEN 'temple' WHEN use = '401'")
    V['HEIGHTS'] = hsql % hf if os.path.exists(hf) and A.get('unit_of') in HEIGHTS else HEIGHTS_NONE
    # (2026-12-29, notes/A_ground.md: the crossings, bus stops, cycle tracks and bus lanes; an extract from before has none; --themes street)
    af = os.path.join(d, 'street.parquet').replace('\\', '/')
    V['STREET'] = ("read_parquet('%s')" % af) if os.path.exists(af) else STREET_NONE
    # (2026-12-29, notes/A_ground.md, Streets 3: the streets' lanes: the segments' OpenStreetMap ways (--themes ways) and their tags (tools/osm_lanes.py, tools/fixtures/lanes/); none without both)
    af = os.path.join(d, 'ways.parquet').replace('\\', '/'); V['LANES'] = LANES_NONE
    if (A.get('unit_of') or area in AREAS) and os.path.exists(af):
        import osm_lanes
        T = osm_lanes.table(A['country'], set(x[0] for x in con.execute("SELECT DISTINCT way FROM read_parquet('%s')" % af).fetchall()))
        if T: con.execute('CREATE OR REPLACE TEMP TABLE osm_ln (way BIGINT, ln VARCHAR)'); con.executemany('INSERT INTO osm_ln VALUES (?, ?)', T); V['LANES'] = "(SELECT w.id, w.a0, w.a1, l.ln FROM read_parquet('%s') w JOIN osm_ln l ON l.way = w.way)" % af
    V['_TYPED'] = typed(con, d)
    registered(con, A, d, V['_TYPED'])   # (2026-12-29: Seoul's building register)
    V['MEAS'] = "(SELECT NULL::VARCHAR AS id8, NULL::INTEGER AS wall, NULL::INTEGER AS roof, NULL::VARCHAR AS shape WHERE false)"
    V['MEAS_FLOORS'] = 'CASE WHEN ms.wall < 160 THEN (ms.wall - 25) / 27.0 ELSE (ms.wall - 10) / 32.0 END' if A.get('unit_of') == 'dc' else 'ms.wall / 32.0'   # (a measured wall's floors: Washington's houses 2.5 m and 2.7 a floor, fitted to the scan in A_dc.md)
    V['SEEN'] = "(SELECT NULL::VARCHAR AS id8, NULL::VARCHAR AS shape, NULL::VARCHAR AS mat, NULL::VARCHAR AS color WHERE false)"
    if A.get('unit_of') in SEEN: V['SEEN'] = "(SELECT id8, k.shape, k.mat, k.color FROM read_csv('%s', columns = {'id8': 'VARCHAR', 'kind': 'VARCHAR'}, header = true) f JOIN (VALUES %s) k(kind, shape, mat, color) USING (kind))" % (os.path.join(ROOT, 'tools', 'fixtures', 'heights', SEEN[A['unit_of']]).replace('\\', '/'), ', '.join("('%s', '%s', '%s', '%s')" % ((k,) + v) for k, v in SEEN_KINDS.items()))
    if A.get('unit_of') in MEASURED_CA: V['MEAS'] = "read_csv('%s', columns = {'id8': 'VARCHAR', 'wall': 'INTEGER', 'roof': 'INTEGER', 'shape': 'VARCHAR'}, header = true)" % os.path.join(ROOT, 'tools', 'fixtures', 'heights', MEASURED_CA[A['unit_of']]).replace('\\', '/')
    V['KEEP_ZONE'] = keep_zone_sql()   # (2026-12-12: the fidelity zones, data/fidelity.js: every footprint kept there)
    V['KEPT'] = kept_sql()   # (2026-12-22: data/fidelity.js's kept grounds)
    bx = lambda B: ' OR '.join('(lon BETWEEN %r AND %r AND lat BETWEEN %r AND %r)' % (b[0], b[2], b[1], b[3]) for b in B)
    V.update(BOX=bx(YARDS), OFFICE=bx(YARDS_OFFICE))
    yards = A.get('region') == 'US-NY' and any(x0 < b[2] and x1 > b[0] and y0 < b[3] and y1 > b[1] for b in YARDS)
    if A.get('unit_of') in MEASURED:
        V['MDIR'] = measured(con, d, MEASURED[A['unit_of']]); V['PARTS'] = "read_parquet('%s/building_parts.parquet')" % V['MDIR']
        if A['unit_of'] in STEPS and os.path.exists(stp): V['PARTS'] = STEPS_SQL % (V['MDIR'] + '/building_parts.parquet', stp, V['MDIR'] + '/buildings.parquet')   # (Australia: Melbourne has both)
    if A.get('unit_of') in INFILL: V['MDIR'] = infill(con, d, INFILL[A['unit_of']])
    for s in DERIVE:
        if s == '09b_yards.sql' and not yards:
            con.execute('CREATE OR REPLACE TEMP TABLE pk_yard (id VARCHAR, k VARCHAR, geom GEOMETRY)'); continue
        if s == '09c_green.sql':
            if A.get('unit_of') not in GREEN: continue
            V['GREEN'] = os.path.join(ROOT, 'tools', 'fixtures', 'green', GREEN[A['unit_of']]).replace('\\', '/')
        if s == '10_parks.sql':   # (2026-12-29: Seoul's palace grounds and courts)
            own = os.path.join(ROOT, 'tools', 'fixtures', GROUNDS.get(A.get('unit_of')) or os.path.join(os.path.dirname(REGISTER.get(A.get('unit_of'), '')), 'grounds.csv.gz')).replace('\\', '/')
            con.execute('CREATE OR REPLACE TEMP TABLE pk_own (n INTEGER, k VARCHAR, g GEOMETRY)')
            if A.get('unit_of') in REGISTER or A.get('unit_of') in GROUNDS: con.execute("INSERT INTO pk_own SELECT row_number() OVER (), k, ST_MakeValid(loc(ST_GeomFromText(wkt))) FROM read_csv('%s', delim = ';', header = true, columns = {'k': 'VARCHAR', 'wkt': 'VARCHAR'})" % own)
        run(con, s, V)
        if s == '06_addresses.sql': street_numbers(con, A, d, data, V)   # (G2: Russia's numbers by the register and made)
    counts = json.loads(con.execute("SELECT to_json(c) FROM counts c").fetchone()[0])
    # (2026-12-23) the freeways' cuts and viaducts: roads.ndjson rewritten where one changes level (tools/slice_levels.js)
    counts['levels'] = json.loads(subprocess.run(['node', os.path.join(ROOT, 'tools', 'slice_levels.js'), o], check=True, capture_output=True, text=True).stdout.split('levels: ')[1])
    counts['seconds'] = round(time.time() - t0, 1)
    json.dump(counts, open(os.path.join(d, 'derive.json'), 'w'), indent=1)
    print('  ' + json.dumps(counts), flush=True)
    return counts


def tiles(areas, rel, data):
    cmd = ['node', os.path.join(ROOT, 'tools', 'slice_tiles.js'), '--data', os.path.join(data, rel), '--areas', ','.join(areas),
           '--release', rel, '--out', os.path.join(ROOT, 'tools', 'fixtures', 'slice')]
    subprocess.run(cmd, check=True)


def selftest():
    """The numbering and the matching on a made street (tools/test_numbers.js runs it; DuckDB with its spatial
    extension, no network data): street_key, norm() on Cyrillic, an empty file's typed geometry, street_numbers by the
    register (a known number in the middle bounds the rest; odd on the left from the town) and made (no register)."""
    import tempfile
    T = tempfile.mkdtemp(prefix='cw_numbers_'); d = os.path.join(T, 'rel', 'cell'); os.makedirs(d); os.makedirs(os.path.join(T, 'osm'))
    con = connect(False); fails = []
    def ok(c, what):
        print(('  ok   ' if c else '  FAIL ') + what, flush=True)
        if not c: fails.append(what)
    ok(street_key('улица Ленина') == street_key('Ленина ул.') == 'ленина' and street_key('Береговая 1-я') == street_key('1-я Береговая')
       and street_key('проспект Карла Маркса') == street_key('Карла Маркса пр-кт'), 'street_key drops the type words and sorts the rest')
    V = dict(KX=1, KY=1, LON0=0, LAT0=0, DIR=d, ST_TOWN='town')
    run(con, '00_common.sql', V, quiet=True)
    ok(con.execute("SELECT norm('улица Лёнина') = 'улица ленина', norm('Main St') = 'main street'").fetchone() == (True, True), "norm() keeps Cyrillic (ё as е), spells out St")
    con.execute("COPY (SELECT 'x' AS id, 'n' AS name, 'x' AS town, 0 AS population, ST_Point(0, 0) AS geometry WHERE false) TO '%s/settlements.parquet' (FORMAT parquet)" % d)
    ty = typed(con, d)
    ok(len(ty) == 1 and con.execute('SELECT count(*) FROM %s' % list(ty.values())[0]).fetchone()[0] == 0, 'an empty file read with its geometry typed')
    con.execute("COPY (SELECT 's1' AS id, 'Тестовск' AS name, 'Тестовск' AS town, 5000 AS population, ST_Point(-100, 0) AS geometry) TO '%s/settlements.parquet' (FORMAT parquet)" % d)
    # two streets: Тестовая (in the register: odd 1-25, even 2-30) along y = 0, x 0-1000; Новая (not in it) along y = 500
    reg = [('Тестовый р-н', 'Тестовск', 'Тестовая', n) for n in list(range(1, 26, 2)) + list(range(2, 31, 2))]
    con.execute("CREATE TABLE gr (district VARCHAR, place VARCHAR, street VARCHAR, n INTEGER)")
    con.executemany('INSERT INTO gr VALUES (?, ?, ?, ?)', reg)
    con.execute("COPY gr TO '%s/osm/selftest_gar.parquet' (FORMAT parquet)" % T)
    con.execute("CREATE TABLE rd AS SELECT * FROM (VALUES ('r1', 'улица Тестовая', ST_GeomFromText('LINESTRING (0 0, 1000 0)')), ('r2', 'Новая улица', ST_GeomFromText('LINESTRING (1000 500, 0 500)'))) t(id, name, gm0)")
    rows = []
    for k in range(10):
        x = 50 + 100 * k
        rows += [('a%02d' % k, x, 20, 'r1', 1), ('b%02d' % k, x, -20, 'r1', -1), ('c%02d' % k, x, 520, 'r2', -1)]
    con.execute("CREATE TABLE seeds0 (id VARCHAR, cm GEOMETRY, area DOUBLE)")
    con.executemany('INSERT INTO seeds0 VALUES (?, ST_Point(?, ?), 100)', [(i, x, y) for i, x, y, _, _ in rows])
    con.execute("CREATE TABLE sroad (id VARCHAR, rid VARCHAR, name VARCHAR, t DOUBLE, side INTEGER)")
    con.executemany("INSERT INTO sroad VALUES (?, ?, (SELECT name FROM rd WHERE id = ?), 0, ?)", [(i, r, r, sd) for i, x, y, r, sd in rows])
    con.execute("CREATE TABLE snum AS SELECT s.id, CASE WHEN s.id = 'a04' THEN 9 END AS n, CASE WHEN s.id = 'a04' THEN 'in' END AS how, r.name AS street FROM sroad s JOIN rd r ON r.id = s.rid")
    con.execute("CREATE TABLE counts AS SELECT 0 AS seeds")
    REGIONS['selftest'] = dict(gar='--')
    c = street_numbers(con, dict(unit_of='selftest'), d, T, V)
    got = dict(con.execute('SELECT id, n FROM snum').fetchall()); how = dict(con.execute('SELECT id, how FROM snum').fetchall())
    a = [got['a%02d' % k] for k in range(10)]; b = [got['b%02d' % k] for k in range(10)]; cc = [got['c%02d' % k] for k in range(10)]
    ok(a[:4] == [1, 3, 5, 7] and a[4] == 9, 'the left side below the known 9: the register\'s 1, 3, 5, 7 %r' % a)
    ok(all(x % 2 == 1 for x in a) and a == sorted(a) and len(set(a)) == 10 and max(a) <= 25, 'the left side odd, rising, from the register %r' % a)
    ok(all(x % 2 == 0 for x in b) and b == sorted(b) and len(set(b)) == 10 and max(b) <= 30, 'the right side even, rising, from the register %r' % b)
    ok(all(how['b%02d' % k] == 'gar' for k in range(10)) and how['a04'] == 'in', 'how: the register\'s, the known number kept')
    ok(set(cc) == set(range(1, 20, 2)) and all(how['c%02d' % k] == 'gen' for k in range(10)), 'a street not in the register: made, 1-19 odd on its one side %r' % cc)
    ok(c.get('streets_register') == 1 and c.get('streets_made') == 1, 'one street by the register, one made %r' % c)
    del REGIONS['selftest']; shutil.rmtree(T, ignore_errors=True)
    print('selftest: %d failed' % len(fails)); return not fails


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--stage', default='all')
    ap.add_argument('--areas', default='moore,durbuy,detroit')
    ap.add_argument('--release', default='2026-11-18.0')
    ap.add_argument('--data', default='/home/claude/mapdata/overture')
    ap.add_argument('--themes', default='', help='extract only these files again (e.g. places,water)')
    ap.add_argument('--region', default='', help='the scale test: run a region unit by unit (michigan, belgium); resumable')
    ap.add_argument('--limit', type=int, default=0, help='with --region: only the first N units')
    ap.add_argument('--only', default='', help='with --region: only these units (ids)')
    ap.add_argument('--min-free', type=float, default=15, help='with --region: stop when the system disk has fewer GB free')
    ap.add_argument('--selftest', action='store_true', help='the numbering and matching on a made street (tools/test_numbers.js)')
    a = ap.parse_args()
    if a.selftest: sys.exit(0 if selftest() else 1)
    global THEMES
    THEMES = [x for x in a.themes.split(',') if x]
    if a.region:
        return run_region(a)
    areas = [x for x in a.areas.split(',') if x]
    for x in areas:
        if x not in AREAS: raise SystemExit('unknown area ' + x)
    t0 = time.time()
    for x in areas:
        if a.stage in ('extract', 'all'): print(x + ': extract', flush=True); extract(x, AREAS[x], a.release, a.data)
        if a.stage in ('derive', 'all'): print(x + ': derive', flush=True); derive(x, AREAS[x], a.release, a.data)
    if a.stage in ('tiles', 'all'): tiles(areas, a.release, a.data)
    print('done in %.0f s' % (time.time() - t0))



def run_region(a):
    """Each unit's extract and derive in turn; a unit whose derive.json exists is done (skipped), one whose
    extract.json exists is derived only; a unit that fails is logged (regions/<region>.log) and the run goes on.
    With --themes (S6: --themes settlements), every unit has those files fetched again and is derived again; a unit
    done so is marked (refresh_<themes>.done) and skipped by a rerun."""
    if a.region not in REGIONS and not os.path.exists(os.path.join(a.data, a.release, 'regions', a.region + '.json')):
        raise SystemExit('unknown region ' + a.region)
    t0 = time.time(); AR = region_areas(a.region, a.release, a.data); ids = list(AR)
    if a.only: ids = [x for x in a.only.split(',') if x in AR]
    if a.limit: ids = ids[:a.limit]
    log = os.path.join(a.data, a.release, 'regions', a.region + '.log'); done = failed = 0
    for n, x in enumerate(ids):
        d = os.path.join(a.data, a.release, x)
        mark = os.path.join(d, 'refresh_%s.done' % '_'.join(THEMES)) if THEMES else None
        if os.path.exists(mark if mark else os.path.join(d, 'derive.json')) or os.path.exists(os.path.join(d, 'empty.json')): done += 1; continue
        free = shutil.disk_usage(os.path.expanduser('~')).free / 1e9
        if free < a.min_free:
            # (G2: the data folder may be a cloud drive whose local cache sits on the system disk: stop, resume later)
            print('stopping: %.1f GB free on the system disk (< --min-free %g); rerun to resume' % (free, a.min_free), flush=True); break
        print('[%d/%d] %s (%s)' % (n + 1, len(ids), x, AR[x]['name']), flush=True)
        try:
            if mark or not os.path.exists(os.path.join(d, 'extract.json')): extract(x, AR[x], a.release, a.data)
            ex = json.load(open(os.path.join(d, 'extract.json')))
            if not ex['counts']['buildings']:
                # (G2: a cell with no building, open sea or a cell's corner past the coast, has nothing to draw at the
                #  zooms of our archive: marked done, its extract kept, no derive; the tiler reads only derived units)
                json.dump(dict(area=x, empty=True, counts=ex['counts']), open(os.path.join(d, 'empty.json'), 'w'))
                print('  empty: no building, skipped', flush=True); done += 1; continue
            derive(x, AR[x], a.release, a.data); done += 1
            if mark: open(mark, 'w').close()
        except BaseException as e:
            if isinstance(e, KeyboardInterrupt): raise
            failed += 1
            with open(log, 'a') as f: f.write('%s %s: %s\n' % (time.strftime('%Y-%m-%dT%H:%M:%S'), x, repr(e)[:400]))
            print('  FAILED %s: %r' % (x, e), flush=True)
    print('%s: %d of %d units done, %d failed, %.0f s' % (a.region, done, len(ids), failed, time.time() - t0))


if __name__ == '__main__':
    main()
