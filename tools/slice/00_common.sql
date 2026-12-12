-- Stage 0 (local): the macros every later stage uses.
-- loc(g): lon/lat to local meters about the area's middle (KX, KY meters a degree there; LON0, LAT0 the middle)
-- norm(s): a street name normalized for matching (lower case, no accents or punctuation, abbreviations spelled out;
--   letters of the non-Latin scripts kept: before G2 run 2 a Cyrillic name normalized to nothing, and every Russian
--   address matched every named road)
-- initcap_words(s): 'BARTLETT HOLLOW Road' -> 'Bartlett Hollow Road'
-- Variables: KX, KY, LON0, LAT0
CREATE OR REPLACE MACRO loc(g) AS ST_Affine(g, ${KX}, 0, 0, ${KY}, -${KX} * ${LON0}, -${KY} * ${LAT0});
CREATE OR REPLACE MACRO norm(s) AS array_to_string(list_filter(list_transform(
  string_split(trim(regexp_replace(lower(strip_accents(coalesce(s, ''))), '[^a-z0-9\p{Cyrillic}\p{Greek}\p{Arabic}\p{Hebrew}\p{Armenian}\p{Georgian}\p{Devanagari}\p{Bengali}\p{Thai}\p{Hangul}\p{Hiragana}\p{Katakana}\p{Han}]+', ' ', 'g')), ' '),
  lambda w: CASE w WHEN 'rd' THEN 'road' WHEN 'st' THEN 'street' WHEN 'ave' THEN 'avenue' WHEN 'av' THEN 'avenue'
    WHEN 'dr' THEN 'drive' WHEN 'ln' THEN 'lane' WHEN 'ct' THEN 'court' WHEN 'blvd' THEN 'boulevard'
    WHEN 'hwy' THEN 'highway' WHEN 'pkwy' THEN 'parkway' WHEN 'pl' THEN 'place' WHEN 'cir' THEN 'circle'
    WHEN 'ter' THEN 'terrace' WHEN 'trl' THEN 'trail' WHEN 'cv' THEN 'cove' WHEN 'mt' THEN 'mount'
    WHEN 'n' THEN 'north' WHEN 's' THEN 'south' WHEN 'e' THEN 'east' WHEN 'w' THEN 'west' ELSE w END),
  lambda w: w <> ''), ' ');
CREATE OR REPLACE MACRO initcap_words(s) AS array_to_string(list_transform(string_split(lower(s), ' '),
  lambda w: upper(w[1]) || w[2:]), ' ');
