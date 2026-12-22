-- Milestone M14 (Ghana, the candidate second launch country): the language
-- packs of migration 0029 exist, and a national configuration for Ghana
-- accepts them under the rules of migration 0014 (default language from an
-- available pack; additional languages from available or beta packs).
BEGIN;
SELECT test.ok((SELECT name = 'English (Ghana)' AND direction = 'ltr' AND completeness = 100 AND status = 'available'
                  FROM global.language_packs WHERE code = 'en-GH'),
  'en-GH is an available, complete, left-to-right pack');
SELECT test.ok((SELECT count(*) FROM global.language_packs
                 WHERE code IN ('ak', 'ee', 'gaa', 'dag') AND status = 'beta' AND completeness = 0 AND direction = 'ltr') = 4,
  'Akan, Ewe, Ga and Dagbani are beta packs with no interface text yet');
SELECT test.ok((SELECT bool_and(code ~ '^[a-z]{2,3}(-[A-Z]{2})?$') FROM global.language_packs WHERE code IN ('en-GH', 'ak', 'ee', 'gaa', 'dag')),
  'the new tags are BCP 47 language tags (ISO 639 language, optional ISO 3166 region)');
SELECT test.ok((SELECT count(*) FROM global.language_packs WHERE code = 'fr' AND status = 'available') = 1
           AND (SELECT count(*) FROM global.language_packs WHERE code = 'en' AND status = 'available') = 1,
  'the earlier packs are unchanged');

INSERT INTO global.countries (id, iso_code, name, status) VALUES
  ('c0000000-0000-0000-0000-0000000000c1', 'GH', 'Ghana', 'supported');
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code) VALUES
  ('99999999-0000-0000-0000-0000000000c1', 'staff|gh-admin-1', 'Staff Admin GH', 'human', 'platform_super_admin');

SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000c1', true);
SELECT set_config('app.change_reason', 'Ghana national configuration (tools/pilot/countries/gh.json)', true);
SELECT test.ok((SELECT count(*) FROM global.language_packs WHERE code IN ('en-GH', 'ak', 'ee', 'gaa', 'dag')) = 5,
  'THYRON super administrators read the packs');
SELECT test.fails($$INSERT INTO national.environments (country_id, name, default_language, default_currency, time_zones, data_region)
  VALUES ('c0000000-0000-0000-0000-0000000000c1', 'Ghana national', 'ak', 'GHS', '{Africa/Accra}', 'af-south-1')$$,
  '23514', 'a beta pack (Akan) cannot be the default language');
SELECT test.fails($$INSERT INTO national.environments (country_id, name, default_language, additional_languages, default_currency, time_zones, data_region)
  VALUES ('c0000000-0000-0000-0000-0000000000c1', 'Ghana national', 'en-GH', '{tw-GH-xx-invalid}', 'GHS', '{Africa/Accra}', 'af-south-1')$$,
  '23514', 'an additional language without a pack is still refused');
SELECT test.succeeds($$INSERT INTO national.environments (id, country_id, name, default_language, additional_languages, default_currency, time_zones,
                         data_region, processing_regions, ai_processing_regions, cross_border_transfers, status)
  VALUES ('e0000000-0000-0000-0000-0000000000c1', 'c0000000-0000-0000-0000-0000000000c1', 'Ghana national', 'en-GH', '{}', 'GHS', '{Africa/Accra}',
          'af-south-1', '{af-south-1}', '{af-south-1}', 'with_safeguards', 'pending_validation')$$,
  'a Ghana environment takes en-GH as its default language');
SELECT test.next_change();
SELECT test.ok((SELECT configuration -> 'languages' ->> 'default' = 'en-GH'
                  FROM national.configuration_versions WHERE environment_id = 'e0000000-0000-0000-0000-0000000000c1' AND version = 1),
  'the configuration package records en-GH as the default language');
SELECT test.succeeds($$UPDATE national.environments SET additional_languages = '{ak,ee,gaa,dag}' WHERE id = 'e0000000-0000-0000-0000-0000000000c1'$$,
  'the beta packs can be listed as additional languages');
SELECT test.next_change();
SELECT test.ok((SELECT configuration -> 'languages' -> 'additional' = '["ak", "ee", "gaa", "dag"]'::jsonb AND version = 2
                  FROM national.configuration_versions WHERE environment_id = 'e0000000-0000-0000-0000-0000000000c1' AND version = 2),
  'the change is a new configuration version holding the additional languages');
SELECT test.fails($$UPDATE national.environments SET default_language = 'gaa' WHERE id = 'e0000000-0000-0000-0000-0000000000c1'$$,
  '23514', 'a beta pack (Ga) cannot replace the default language');
SELECT test.fails($$UPDATE global.language_packs SET code = 'en-XX' WHERE code = 'en-GH'$$,
  '42501', 'a pack''s code cannot be changed');
RESET ROLE;

-- A national administrator bound to the Ghana environment reads the packs and
-- may change the languages of that environment only.
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, environment_id) VALUES
  ('99999999-0000-0000-0000-0000000000c2', 'staff|gh-national', 'Ghana administrator', 'human', 'national_admin', 'e0000000-0000-0000-0000-0000000000c1');
SET LOCAL ROLE thyron_national_admin;
SELECT set_config('app.environment_id', 'e0000000-0000-0000-0000-0000000000c1', true);
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000c2', true);
SELECT set_config('app.change_reason', 'Ewe and Dagbani only until translations exist', true);
SELECT test.ok((SELECT count(*) FROM global.language_packs WHERE code = 'en-GH') = 1, 'the national administrator reads the packs');
SELECT test.succeeds($$UPDATE national.environments SET additional_languages = '{ee,dag}'$$, 'the national administrator changes the additional languages');
SELECT test.fails($$UPDATE national.environments SET additional_languages = '{ee,xx}'$$, '23514', 'but not to a language without a pack');
SELECT test.fails($$INSERT INTO global.language_packs (code, name) VALUES ('fat', 'Fante')$$, '42501', 'and does not create packs');
RESET ROLE;
ROLLBACK;
