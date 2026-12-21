-- Milestone M3: the national configuration engine. F-001, extended to two
-- independent countries; national administrators bound to their own
-- environment; every package change versioned; the country rules registry;
-- the activation gate (a country selection never grants legal permission).
BEGIN;
INSERT INTO global.countries (id, iso_code, name, status) VALUES
  ('c0000000-0000-0000-0000-0000000000a1', 'NO', 'Norway', 'supported'),
  ('c0000000-0000-0000-0000-0000000000a2', 'UG', 'Uganda', 'supported');
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code) VALUES
  ('99999999-0000-0000-0000-0000000000a1', 'staff|admin-1', 'Staff Admin 1', 'human', 'platform_super_admin'),
  ('99999999-0000-0000-0000-0000000000a2', 'staff|admin-2', 'Staff Admin 2', 'human', 'platform_super_admin');

-- THYRON creates the environments.
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000a1', true);
SELECT set_config('app.change_reason', '', true);
SELECT test.fails($$INSERT INTO national.environments (country_id, name, default_language) VALUES ('c0000000-0000-0000-0000-0000000000a1', 'Norway', 'nb')$$,
  '23514', 'creating an environment needs a reason');
SELECT set_config('app.change_reason', 'Signed national agreement', true);
SELECT test.fails($$INSERT INTO national.environments (country_id, name, default_language) VALUES ('c0000000-0000-0000-0000-0000000000a1', 'Norway', 'xx')$$,
  '23514', 'a language without a pack is refused');
SELECT test.fails($$INSERT INTO national.environments (country_id, name, default_language) VALUES ('c0000000-0000-0000-0000-0000000000a1', 'Norway', 'sw')$$,
  '23514', 'a beta pack cannot be the default language');
SELECT test.fails($$INSERT INTO national.environments (country_id, name, default_language, time_zones) VALUES ('c0000000-0000-0000-0000-0000000000a1', 'Norway', 'nb', '{Mars/Olympus}')$$,
  '23514', 'time zones must be IANA names');
SELECT test.succeeds($$INSERT INTO national.environments (id, country_id, name, default_language, additional_languages, default_currency, time_zones, data_region, status)
  VALUES ('e0000000-0000-0000-0000-0000000000a1', 'c0000000-0000-0000-0000-0000000000a1', 'Norway national', 'nb', '{en}', 'NOK', '{Europe/Oslo}', 'eu-north', 'pending_validation')$$,
  'Norway gets its own environment');
SELECT test.succeeds($$INSERT INTO national.environments (id, country_id, name, default_language, additional_languages, default_currency, time_zones, data_region, status)
  VALUES ('e0000000-0000-0000-0000-0000000000a2', 'c0000000-0000-0000-0000-0000000000a2', 'Uganda national', 'en', '{sw,lg}', 'UGX', '{Africa/Kampala}', 'af-east', 'pending_validation')$$,
  'Uganda gets its own, differently configured environment');
SELECT test.next_change();
SELECT test.ok((SELECT configuration -> 'languages' ->> 'default' = 'nb' AND change_reason = 'Signed national agreement' AND changed_by = '99999999-0000-0000-0000-0000000000a1'
                  FROM national.configuration_versions WHERE environment_id = 'e0000000-0000-0000-0000-0000000000a1' AND version = 1),
  'version 1 holds the whole package, who created it and why');
SELECT test.fails($$UPDATE national.environments SET status = 'active' WHERE id = 'e0000000-0000-0000-0000-0000000000a1'$$, '23514',
  'an environment without an approved data-protection profile cannot be activated');
RESET ROLE;

INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, environment_id) VALUES
  ('99999999-0000-0000-0000-0000000000b1', 'staff|no-admin', 'Norway administrator', 'human', 'national_admin', 'e0000000-0000-0000-0000-0000000000a1'),
  ('99999999-0000-0000-0000-0000000000b2', 'staff|ug-admin', 'Uganda administrator', 'human', 'national_admin', 'e0000000-0000-0000-0000-0000000000a2');
SELECT test.fails($$INSERT INTO global.platform_operators (external_identity_id, display_name, kind, role_code) VALUES ('staff|x', 'X', 'human', 'national_admin')$$,
  '23514', 'a national administrator is bound to one environment');

-- The Norwegian administrator configures Norway, and only Norway.
SET LOCAL ROLE thyron_national_admin;
SELECT set_config('app.environment_id', 'e0000000-0000-0000-0000-0000000000a1', true);
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000b1', true);
SELECT set_config('app.change_reason', 'Add Nynorsk for municipalities', true);
SELECT test.ok((SELECT count(*) FROM national.environments) = 1, 'a national administrator sees only its own environment');
UPDATE national.environments SET name = 'Hijacked' WHERE id = 'e0000000-0000-0000-0000-0000000000a2';
RESET ROLE;
SELECT test.ok((SELECT name FROM national.environments WHERE id = 'e0000000-0000-0000-0000-0000000000a2') = 'Uganda national',
  'another country''s environment cannot be changed');
SET LOCAL ROLE thyron_national_admin;
SELECT test.fails($$UPDATE national.environments SET status = 'active'$$, '42501', 'a national administrator cannot activate its environment');
SELECT test.fails($$UPDATE national.environments SET data_region = 'us-east'$$, '42501', 'a national administrator cannot move the data region');
SELECT test.fails($$UPDATE national.environments SET configuration_version = 99$$, '42501', 'nobody sets the configuration version');
SELECT test.succeeds($$UPDATE national.environments SET additional_languages = '{en,nn}'$$, 'the administrator adds a language');
SELECT test.next_change();
SELECT test.ok((SELECT configuration_version FROM national.environments) = 2, 'the change made version 2');
SELECT test.fails($$UPDATE national.environments SET security_requirements = '{"session_timeout_minutes": 1}'$$, '23514', 'unsafe security settings are refused');
SELECT test.fails($$UPDATE national.environments SET security_requirements = '{"mfa_required": false}'$$, '23514', 'multi-factor sign-in cannot be switched off');
SELECT test.succeeds($$UPDATE national.environments SET security_requirements = '{"session_timeout_minutes": 30, "phishing_resistant_mfa": true}'$$, 'stricter security settings are accepted');
SELECT test.next_change();

SELECT test.succeeds($$INSERT INTO national.jurisdictions (environment_id, code, name, level) VALUES ('e0000000-0000-0000-0000-0000000000a1', 'NO', 'Norway', 'national')$$,
  'the administrator adds the national jurisdiction');
SELECT test.next_change();
SELECT test.fails($$INSERT INTO national.jurisdictions (environment_id, code, name, level) VALUES ('e0000000-0000-0000-0000-0000000000a2', 'UG-X', 'Elsewhere', 'region')$$,
  '42501', 'but not a jurisdiction in another country');
SELECT test.succeeds($$INSERT INTO national.jurisdiction_profiles (jurisdiction_id, profile_type, version, rules, effective_from)
  SELECT id, 'data_protection', 1, '{"framework": "GDPR and the Norwegian Personal Data Act"}', current_date FROM national.jurisdictions WHERE code = 'NO'$$,
  'the administrator drafts a data-protection profile');
SELECT test.ok((SELECT created_by FROM national.jurisdiction_profiles) = '99999999-0000-0000-0000-0000000000b1', 'the database records the author');
SELECT test.fails($$INSERT INTO national.jurisdiction_profiles (jurisdiction_id, profile_type, version) SELECT id, 'data_protection', 3 FROM national.jurisdictions WHERE code = 'NO'$$,
  '23514', 'profile versions are consecutive');
SELECT test.fails($$INSERT INTO national.service_availability (environment_id, module_code, status) VALUES ('e0000000-0000-0000-0000-0000000000a1', 'crime_intel', 'available')$$,
  '23514', 'crime intelligence needs an approved intelligence-law profile');
SELECT test.succeeds($$INSERT INTO national.service_availability (environment_id, module_code, status) VALUES ('e0000000-0000-0000-0000-0000000000a1', 'comms_ops', 'available')$$,
  'communications operations are made available');
SELECT test.next_change();
SELECT test.succeeds($$INSERT INTO national.platform_availability (environment_id, platform_id, status)
  SELECT 'e0000000-0000-0000-0000-0000000000a1', id, 'verified_available' FROM global.platforms WHERE code = 'linkedin'$$, 'LinkedIn is verified locally');
SELECT test.ok((SELECT verified_by = '99999999-0000-0000-0000-0000000000b1' AND verified_at IS NOT NULL FROM national.platform_availability),
  'the database records who verified it and when');
SELECT test.next_change();
SELECT test.ok((SELECT configuration_version FROM national.environments) = 6 AND (SELECT count(*) FROM national.configuration_versions) = 6,
  'every committed change made one new version, with its snapshot');
-- Several changes in one transaction (one API request) are one version.
UPDATE national.environments SET name = 'Norway national (Noreg)';
INSERT INTO national.service_availability (environment_id, module_code, status) VALUES ('e0000000-0000-0000-0000-0000000000a1', 'analytics', 'available');
SELECT test.next_change();
SELECT test.ok((SELECT max(version) FROM national.configuration_versions) = 7
               AND (SELECT configuration ->> 'name' FROM national.configuration_versions WHERE version = 7) = 'Norway national (Noreg)'
               AND (SELECT jsonb_array_length(configuration -> 'service_availability') FROM national.configuration_versions WHERE version = 7) = 2,
  'several changes in one transaction form one version holding the final state');
UPDATE national.jurisdiction_profiles SET review_status = 'under_review';
SELECT test.fails($$UPDATE national.jurisdiction_profiles SET rules = '{"framework": "changed"}'$$, '23514', 'a submitted profile cannot be edited');
SELECT test.fails($$UPDATE national.jurisdiction_profiles SET review_status = 'approved', reviewed_by = 'Counsel'$$, '42501', 'a national administrator cannot record counsel''s review');
SELECT test.fails($$UPDATE national.jurisdiction_profiles SET review_status = 'approved'$$, '42501', 'a national administrator cannot approve rules');
SELECT test.fails($$DELETE FROM national.configuration_versions$$, '42501', 'the configuration history cannot be deleted');
RESET ROLE;

-- The Ugandan administrator cannot see Norway's rules or history.
SET LOCAL ROLE thyron_national_admin;
SELECT set_config('app.environment_id', 'e0000000-0000-0000-0000-0000000000a2', true);
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000b2', true);
SELECT test.ok((SELECT count(*) FROM national.jurisdiction_profiles) = 0 AND (SELECT count(*) FROM national.configuration_versions) = 1,
  'countries are independent: one administrator sees nothing of another country');
SELECT set_config('app.environment_id', '', true);
SELECT test.ok((SELECT count(*) FROM national.environments) = 0, 'without an environment context nothing is visible (fail closed)');
RESET ROLE;

-- THYRON approves the rules, recording the counsel who reviewed them, then activates Norway.
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000a1', true);
SELECT set_config('app.change_reason', 'Counsel review completed', true);
SELECT test.next_change();
SELECT test.succeeds($$UPDATE national.jurisdiction_profiles SET review_status = 'approved', reviewed_by = 'Advokatfirma Example AS' WHERE jurisdiction_id = (SELECT id FROM national.jurisdictions WHERE environment_id = 'e0000000-0000-0000-0000-0000000000a1')$$,
  'a super administrator approves the reviewed profile');
SELECT test.ok((SELECT approved_by = '99999999-0000-0000-0000-0000000000a1' AND reviewed_at IS NOT NULL FROM national.jurisdiction_profiles WHERE jurisdiction_id = (SELECT id FROM national.jurisdictions WHERE environment_id = 'e0000000-0000-0000-0000-0000000000a1')),
  'the approver and review time are recorded');
SELECT test.succeeds($$UPDATE national.environments SET status = 'active' WHERE id = 'e0000000-0000-0000-0000-0000000000a1'$$,
  'with an approved, effective data-protection profile, Norway can be activated');
SELECT test.next_change();
SELECT test.ok((SELECT status FROM national.environments WHERE id = 'e0000000-0000-0000-0000-0000000000a2') = 'pending_validation',
  'Uganda is unaffected');
SELECT test.ok((SELECT configuration -> 'jurisdictions' -> 0 -> 'approved_profiles' -> 0 ->> 'type' FROM national.configuration_versions
                 WHERE environment_id = 'e0000000-0000-0000-0000-0000000000a1' ORDER BY version DESC LIMIT 1) = 'data_protection',
  'the approved rules are part of the current package version');
INSERT INTO national.jurisdiction_profiles (jurisdiction_id, profile_type, version, rules, effective_from)
  SELECT id, 'data_protection', 2, '{"framework": "updated"}', current_date FROM national.jurisdictions WHERE environment_id = 'e0000000-0000-0000-0000-0000000000a1';
UPDATE national.jurisdiction_profiles SET review_status = 'under_review' WHERE version = 2 AND jurisdiction_id = (SELECT id FROM national.jurisdictions WHERE environment_id = 'e0000000-0000-0000-0000-0000000000a1');
SELECT test.fails($$UPDATE national.jurisdiction_profiles SET review_status = 'approved', reviewed_by = 'Counsel' WHERE version = 2 AND jurisdiction_id = (SELECT id FROM national.jurisdictions WHERE environment_id = 'e0000000-0000-0000-0000-0000000000a1')$$,
  '23514', 'nobody approves their own profile');
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-0000000000a2', true);
SELECT test.succeeds($$UPDATE national.jurisdiction_profiles SET review_status = 'approved', reviewed_by = 'Counsel' WHERE version = 2 AND jurisdiction_id = (SELECT id FROM national.jurisdictions WHERE environment_id = 'e0000000-0000-0000-0000-0000000000a1')$$,
  'a second administrator approves version 2');
SELECT test.ok((SELECT review_status FROM national.jurisdiction_profiles WHERE version = 1 AND jurisdiction_id = (SELECT id FROM national.jurisdictions WHERE environment_id = 'e0000000-0000-0000-0000-0000000000a1')) = 'superseded', 'approving version 2 supersedes version 1');
SELECT test.fails($$UPDATE national.environments SET data_region = 'us-east' WHERE id = 'e0000000-0000-0000-0000-0000000000a1'$$,
  '23514', 'data residency is fixed once the environment has been active');
SELECT test.fails($$UPDATE national.environments SET status = 'pending' WHERE id = 'e0000000-0000-0000-0000-0000000000a1'$$, '23514',
  'an active environment cannot go back to pending');
SELECT test.fails($$UPDATE global.countries SET status = 'withdrawn' WHERE iso_code = 'NO'$$, '23514', 'Norway cannot be withdrawn while its environment is live');
SELECT test.succeeds($$UPDATE national.environments SET status = 'suspended' WHERE id = 'e0000000-0000-0000-0000-0000000000a1'$$, 'an environment can be suspended');
RESET ROLE;

-- The application reads the catalogue but cannot change it.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.fails($$UPDATE national.environments SET name = 'x'$$, '42501', 'the customer application cannot change national configuration');
SELECT test.ok((SELECT count(*) FROM national.environments) >= 3, 'the customer application still reads the national catalogue');
SELECT test.ok((SELECT count(*) FROM global.language_packs WHERE status = 'available') >= 10, 'language packs are published');
RESET ROLE;
ROLLBACK;
