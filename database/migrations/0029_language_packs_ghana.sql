-- THYRON database migration 0029: language packs for Ghana, the candidate
-- second launch country (milestone M14; D-25: THYRON is a global platform).
--
-- Migration 0014 publishes the language packs a national environment may use:
-- the default language needs an `available` pack, an additional language an
-- `available` or `beta` pack (national.language_unavailable). The Ghana
-- national configuration (tools/pilot/countries/gh.json) used the generic
-- `en` pack; this migration adds:
--
--   * `en-GH`, English (Ghana): available, complete. It shares the English
--     interface text; the region subtag lets dates, numbers and currency be
--     formatted for Ghana (M13 formats come from the national environment);
--   * packs for Ghanaian languages in wide use, as `beta` with completeness 0:
--     no interface text exists for them yet. A national configuration may
--     list them as additional languages; none can be a default language until
--     its translation is complete and a THYRON super administrator marks it
--     available. `ak` is the ISO 639 code for Akan, which covers Twi and
--     Fante; `ee` Ewe; `gaa` Ga; `dag` Dagbani.
--
-- Every tag is a valid BCP 47 language tag (ISO 639-1 where a two-letter code
-- exists, ISO 639-3 otherwise). Which languages publications or interfaces
-- must offer in Ghana is a question for counsel (accessibility profile;
-- docs/legal-review/jurisdictions/gh/questions.md GH-7.3), not decided here.
--
-- A pack that a THYRON super administrator has already created with the same
-- code is left as it is (the table is theirs to maintain after this point).
SET ROLE thyron_owner;

INSERT INTO global.language_packs (code, name, direction, completeness, status) VALUES
  ('en-GH', 'English (Ghana)', 'ltr', 100, 'available'),
  ('ak',    'Akan (Twi, Fante)', 'ltr',  0, 'beta'),
  ('ee',    'Ewe',               'ltr',  0, 'beta'),
  ('gaa',   'Ga',                'ltr',  0, 'beta'),
  ('dag',   'Dagbani',           'ltr',  0, 'beta')
ON CONFLICT (code) DO NOTHING;

RESET ROLE;
