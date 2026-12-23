-- THYRON database migration 0039: language packs for Uganda, the first launch
-- country chosen by the owner (D-32, 2026-12-23; milestone M18). Uganda is data
-- like any other country: nothing here is a default for the platform.
--
-- Migration 0014 publishes the language packs a national environment may use:
-- the default language needs an `available` pack, an additional language an
-- `available` or `beta` pack (national.language_unavailable). Uganda's
-- national configuration (tools/pilot/countries/ug.json) needs:
--
--   * `en-UG`, English (Uganda): available, complete. It shares the English
--     interface text; the region subtag lets dates, numbers and currency be
--     formatted for Uganda (formats come from the national environment, M13).
--     English is an official language of Uganda;
--   * Swahili, the other official language, and Luganda already have packs
--     from migration 0014 (`sw` and `lg`, both beta); they are left as they
--     are. No Uganda-specific Swahili pack is added: whether Ugandan usage
--     needs one (`sw-UG`) is open until translators review the text. Note: the
--     completeness recorded for `sw` and `lg` in 0014 is not matched by
--     message catalogues in the applications (apps/*/src/messages hold en, fr
--     and ar only), so both stay beta;
--   * packs for further Ugandan languages in wide use, as `beta` with
--     completeness 0: no interface text exists for them yet. A national
--     configuration may list them as additional languages; none can be a
--     default language until its translation is complete and a THYRON super
--     administrator marks it available. `nyn` Runyankore (Nyankole); `xog`
--     Lusoga (Soga); `teo` Ateso (Teso); `ach` Acholi (Luo). The selection is
--     a working list for translators and counsel, not a statement of which
--     languages matter most.
--
-- Every tag is a valid BCP 47 language tag (ISO 639-1 where a two-letter code
-- exists, ISO 639-3 otherwise). Which languages publications or interfaces
-- must offer in Uganda is a question for counsel (accessibility and language;
-- docs/legal-review/jurisdictions/ug/questions.md UG-7.3), not decided here.
--
-- A pack that a THYRON super administrator has already created with the same
-- code is left as it is (the table is theirs to maintain after this point).
SET ROLE thyron_owner;

INSERT INTO global.language_packs (code, name, direction, completeness, status) VALUES
  ('en-UG', 'English (Uganda)',      'ltr', 100, 'available'),
  ('nyn',   'Runyankore (Nyankole)', 'ltr',   0, 'beta'),
  ('xog',   'Lusoga (Soga)',         'ltr',   0, 'beta'),
  ('teo',   'Ateso (Teso)',          'ltr',   0, 'beta'),
  ('ach',   'Acholi (Luo)',          'ltr',   0, 'beta')
ON CONFLICT (code) DO NOTHING;

RESET ROLE;
