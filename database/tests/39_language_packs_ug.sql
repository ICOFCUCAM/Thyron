-- Milestone M18 (Uganda, the first launch country chosen by the owner, D-32):
-- the language packs of migration 0039 exist, Swahili keeps its earlier pack,
-- and a national configuration for Uganda accepts them under the rules of
-- migration 0014 (default language from an available pack; additional
-- languages from available or beta packs). Uganda is data like any other
-- country: the checks at the end show it is not a default anywhere.
BEGIN;
SELECT test.ok((SELECT name = 'English (Uganda)' AND direction = 'ltr' AND completeness = 100 AND status = 'available'
                  FROM global.language_packs WHERE code = 'en-UG'),
  'en-UG is an available, complete, left-to-right pack');
SELECT test.ok((SELECT count(*) FROM global.language_packs
                 WHERE code IN ('nyn', 'xog', 'teo', 'ach') AND status = 'beta' AND completeness = 0 AND direction = 'ltr') = 4,
  'Runyankore, Lusoga, Ateso and Acholi are beta packs with no interface text yet');
SELECT test.ok((SELECT bool_and(code ~ '^[a-z]{2,3}(-[A-Z]{2})?$') FROM global.language_packs WHERE code IN ('en-UG', 'nyn', 'xog', 'teo', 'ach')),
  'the new tags are BCP 47 language tags (ISO 639 language, optional ISO 3166 region)');
SELECT test.ok((SELECT status = 'beta' AND completeness = 70 FROM global.language_packs WHERE code = 'sw')
           AND (SELECT status = 'beta' AND completeness = 40 AND name = 'Luganda' FROM global.language_packs WHERE code = 'lg'),
  'Swahili (the other official language) and Luganda keep their beta packs of migration 0014 (not overwritten)');
SELECT test.ok((SELECT count(*) FROM global.language_packs WHERE code IN ('en', 'fr', 'en-GH') AND status = 'available') = 3,
  'the earlier packs are unchanged');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM information_schema.columns
                            WHERE table_schema = 'national' AND table_name = 'environments'
                              AND column_name IN ('default_language', 'default_currency', 'time_zones', 'data_region')
                              AND (column_default ILIKE '%en-UG%' OR column_default ILIKE '%UGX%' OR column_default ILIKE '%Kampala%')),
  'Uganda is not a column default of national environments');

INSERT INTO global.countries (id, iso_code, name, status) VALUES
  ('c0000000-0000-0000-0000-0000000000d1', 'UG', 'Uganda', 'supported');
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code) VALUES
  ('99999999-0000-0000-0000-0000000000d1', 'staff|ug-admin-1', 'Staff Admin UG', 'human', 'platform_super_admin');

SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000d1', true);
SELECT set_config('app.change_reason', 'Uganda national configuration (tools/pilot/countries/ug.json)', true);
SELECT test.ok((SELECT count(*) FROM global.language_packs WHERE code IN ('en-UG', 'sw', 'lg', 'nyn', 'xog', 'teo', 'ach')) = 7,
  'THYRON super administrators read the packs');
SELECT test.fails($$INSERT INTO national.environments (country_id, name, default_language, default_currency, time_zones, data_region)
  VALUES ('c0000000-0000-0000-0000-0000000000d1', 'Uganda national', 'sw', 'UGX', '{Africa/Kampala}', 'ug-location-1')$$,
  '23514', 'a beta pack (Swahili) cannot be the default language until its translation is complete');
SELECT test.fails($$INSERT INTO national.environments (country_id, name, default_language, default_currency, time_zones, data_region)
  VALUES ('c0000000-0000-0000-0000-0000000000d1', 'Uganda national', 'lg', 'UGX', '{Africa/Kampala}', 'ug-location-1')$$,
  '23514', 'a beta pack (Luganda) cannot be the default language');
SELECT test.fails($$INSERT INTO national.environments (country_id, name, default_language, additional_languages, default_currency, time_zones, data_region)
  VALUES ('c0000000-0000-0000-0000-0000000000d1', 'Uganda national', 'en-UG', '{lg-UG-xx-invalid}', 'UGX', '{Africa/Kampala}', 'ug-location-1')$$,
  '23514', 'an additional language without a pack is still refused');
SELECT test.succeeds($$INSERT INTO national.environments (id, country_id, name, default_language, additional_languages, default_currency, time_zones,
                         data_region, processing_regions, ai_processing_regions, cross_border_transfers, status)
  VALUES ('e0000000-0000-0000-0000-0000000000d1', 'c0000000-0000-0000-0000-0000000000d1', 'Uganda national', 'en-UG', '{sw}', 'UGX', '{Africa/Kampala}',
          'ug-location-1', '{ug-location-1}', '{ug-location-1}', 'with_safeguards', 'pending_validation')$$,
  'a Uganda environment takes en-UG as its default language and Swahili as an additional language');
SELECT test.next_change();
SELECT test.ok((SELECT configuration -> 'languages' ->> 'default' = 'en-UG' AND configuration -> 'languages' -> 'additional' = '["sw"]'::jsonb
                  FROM national.configuration_versions WHERE environment_id = 'e0000000-0000-0000-0000-0000000000d1' AND version = 1),
  'the configuration package records en-UG as the default language and sw as additional');
SELECT test.succeeds($$UPDATE national.environments SET additional_languages = '{sw,lg,nyn,xog,teo,ach}' WHERE id = 'e0000000-0000-0000-0000-0000000000d1'$$,
  'the beta packs can be listed as additional languages');
SELECT test.next_change();
SELECT test.ok((SELECT configuration -> 'languages' -> 'additional' = '["sw", "lg", "nyn", "xog", "teo", "ach"]'::jsonb
                  FROM national.configuration_versions WHERE environment_id = 'e0000000-0000-0000-0000-0000000000d1' AND version = 2),
  'the change is a new configuration version holding the additional languages');
SELECT test.fails($$UPDATE national.environments SET default_language = 'ach' WHERE id = 'e0000000-0000-0000-0000-0000000000d1'$$,
  '23514', 'a beta pack (Acholi) cannot replace the default language');
SELECT test.fails($$UPDATE global.language_packs SET code = 'en-XX' WHERE code = 'en-UG'$$,
  '42501', 'a pack''s code cannot be changed');
RESET ROLE;

-- A national administrator bound to the Uganda environment reads the packs and
-- may change the languages of that environment only.
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, environment_id) VALUES
  ('99999999-0000-0000-0000-0000000000d2', 'staff|ug-national', 'Uganda administrator', 'human', 'national_admin', 'e0000000-0000-0000-0000-0000000000d1');
SET LOCAL ROLE thyron_national_admin;
SELECT set_config('app.environment_id', 'e0000000-0000-0000-0000-0000000000d1', true);
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000d2', true);
SELECT set_config('app.change_reason', 'Swahili and Luganda only until translations exist', true);
SELECT test.ok((SELECT count(*) FROM global.language_packs WHERE code = 'en-UG') = 1, 'the national administrator reads the packs');
SELECT test.succeeds($$UPDATE national.environments SET additional_languages = '{sw,lg}'$$, 'the national administrator changes the additional languages');
SELECT test.fails($$UPDATE national.environments SET additional_languages = '{sw,xx}'$$, '23514', 'but not to a language without a pack');
SELECT test.fails($$INSERT INTO global.language_packs (code, name) VALUES ('lgg', 'Lugbara')$$, '42501', 'and does not create packs');
RESET ROLE;
ROLLBACK;
