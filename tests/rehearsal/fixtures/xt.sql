-- THYRON launch rehearsal: the rehearsal country XT ("Rehearsal Republic (XT)")
-- and its one invented customer. Synthetic data only; every name, rule,
-- address and figure below is invented for rehearsal and is not legal or tax
-- advice. What is configured and why: docs/pilot/rehearsal-country.md.
--
-- Loaded by the hosted test site (infra/test-site/core/start.sh) after the
-- shared fixtures, once per volume, recorded in public.thyron_test_fixtures;
-- also safe to load again by hand: every step checks first and writes only
-- what is missing (fixed identifiers, ON CONFLICT, NOT EXISTS). Loaded as the
-- superuser, like the other fixtures; it needs the helpers of
-- database/tests/fixtures/helpers.sql (test.as_actor).
--
-- Identifiers: 7e5 marks the rehearsal. The people are those of
-- tests/rehearsal/personas.json (same subjects, which are their Keycloak ids);
-- tests/rehearsal/personas.py creates them in Keycloak.
--
--   country      c7e50000-0000-4000-8000-000000000001  XT
--   environment  e7e50000-0000-4000-8000-000000000001  "Rehearsal Republic national"
--   tenant       a7e50000-0000-4000-8000-000000000000  "Lanternfield Public Information Office (rehearsal)"
--   workspace    a7e50000-0000-4000-8000-00000000a001  "Rehearsal operations"
--   customers    17e50000-0000-4000-8000-0000000000NN  (identity.users, subject = id)
--   staff        97e50000-0000-4000-8000-00000000000N  (global.platform_operators, subject = id)
\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN PERFORM set_config('app.change_reason', 'Rehearsal country XT (tests/rehearsal/fixtures/xt.sql): fictional national environment for the launch rehearsal', true); END $$;

-- ---------------------------------------------------------------- staff of the rehearsal (thyron-staff realm)
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('97e50000-0000-4000-8000-000000000001', '97e50000-0000-4000-8000-000000000001', 'Rehearsal Super Administrator A',      'human', 'platform_super_admin', 'active'),
  ('97e50000-0000-4000-8000-000000000002', '97e50000-0000-4000-8000-000000000002', 'Rehearsal Super Administrator B',      'human', 'platform_super_admin', 'active'),
  ('97e50000-0000-4000-8000-000000000003', '97e50000-0000-4000-8000-000000000003', 'Rehearsal Commercial Administrator A', 'human', 'commercial_admin',     'active'),
  ('97e50000-0000-4000-8000-000000000004', '97e50000-0000-4000-8000-000000000004', 'Rehearsal Commercial Administrator B', 'human', 'commercial_admin',     'active')
ON CONFLICT (id) DO NOTHING;

-- ---------------------------------------------------------------- the country
-- XT: ISO 3166-1 user-assigned (never given to a country). Not ZZ, XX or T1,
-- which risk-based sign-in treats as "unknown" (migration 0057).
INSERT INTO global.countries (id, iso_code, name, status)
VALUES ('c7e50000-0000-4000-8000-000000000001', 'XT', 'Rehearsal Republic (XT)', 'supported')
ON CONFLICT (iso_code) DO NOTHING;

-- A deployment of its own in the test site's region (the environment runs on an active deployment in its data region).
-- It runs the newest released product version (the test site's own fixtures release one).
INSERT INTO global.deployments (id, code, deployment_mode, region, product_version_id, status)
SELECT 'f7e50000-0000-4000-8000-000000000001', 'xt-rehearsal-1', 'shared_cloud', 'test-region',
       (SELECT v.id FROM global.product_versions v WHERE v.released_at IS NOT NULL AND (v.end_of_support IS NULL OR v.end_of_support >= current_date) ORDER BY v.released_at DESC LIMIT 1), 'planned'
ON CONFLICT (id) DO NOTHING;
UPDATE global.deployments SET status = 'active' WHERE id = 'f7e50000-0000-4000-8000-000000000001' AND status = 'planned';

-- One national environment, each value chosen to exercise the product (not to mirror a launch country):
--   en default, fr and ar additional (ar is right to left); currency XTS (ISO 4217's code for testing);
--   time zone Pacific/Chatham (UTC+12:45, +13:45 in summer: a quarter-hour offset with daylight saving,
--   whose day starts while it is still the previous day in UTC); everything in the test site's region.
INSERT INTO national.environments (id, country_id, name, default_language, additional_languages, default_currency, time_zones,
                                   data_region, processing_regions, ai_processing_regions, cross_border_transfers, security_requirements,
                                   configuration, status)
VALUES ('e7e50000-0000-4000-8000-000000000001', 'c7e50000-0000-4000-8000-000000000001', 'Rehearsal Republic national', 'en', '{fr,ar}', 'XTS',
        '{Pacific/Chatham}', 'test-region', '{test-region}', '{test-region}', 'prohibited',
        '{"session_timeout_minutes": 30, "phishing_resistant_mfa": false, "customer_managed_keys": false, "ip_allowlist_required": false}',
        $cfg${
  "rehearsal": {
    "fictional": true,
    "notice": "Rehearsal Republic (XT) is an invented country for THYRON's launch rehearsal on the hosted test site. Its rules, entity, tax wording and people are fictional and are not legal or tax advice.",
    "checklist": "docs/pilot/rehearsal-country.md"
  },
  "legal_review": {
    "status": "fictional_rehearsal_pack",
    "notice": "The rules of this environment were written for a rehearsal and approved by fictional counsel. No real country's law is represented."
  },
  "residency": {
    "primary_data_region": "test-region",
    "backup_region": null,
    "note": "Everything stays in the test site's one region; cross-border transfers are prohibited so that residency checks have something to refuse."
  },
  "feature_switches": {
    "risk_based_sign_in": true,
    "customer_managed_keys": true,
    "training_sandbox": true,
    "training_academy": true,
    "public_api": true,
    "briefing_links": true,
    "guest_access": true,
    "web_push": false,
    "passkeys": false
  },
  "feature_switch_reasons": {
    "risk_based_sign_in": "On: new-device step-up works on the test site; the unusual-country rule needs an edge country header, which the test site does not have, so it stays untested there.",
    "customer_managed_keys": "On: the test site's core-api may use the in-process key simulator (never in production); the full enable, rotate, revoke and restore cycle is rehearsed on it.",
    "training_sandbox": "On: needs no provider; publishes only to the sandbox's simulator.",
    "training_academy": "On: the English course is published; French and Arabic drafts wait for review.",
    "public_api": "On: API keys and the public API need no provider.",
    "briefing_links": "On: share links need no provider.",
    "guest_access": "On, behind its approved ethics review: guests need no provider.",
    "web_push": "Off: needs VAPID keys on the API and the browsers' push services, which the test site does not have.",
    "passkeys": "Off: needs the identity broker's credentials on the API and a WebAuthn policy in the realm; the test site has neither."
  },
  "ethics_review": { "reviewer_roles": ["compliance_officer", "auditor"], "min_reviewers": 2 },
  "languages_note": "en is the default and complete pack; fr is available; ar is a beta pack, written right to left, so every right-to-left screen is exercised.",
  "requirement_areas": ["privacy", "data_protection", "platform_rules", "accessibility", "records", "intelligence_law", "evidence"]
}$cfg$, 'pending')
ON CONFLICT (id) DO NOTHING;

-- Jurisdictions: the nation, two regions and a district (all invented).
INSERT INTO national.jurisdictions (id, environment_id, parent_id, code, name, level) VALUES
  ('d7e50000-0000-4000-8000-000000000001', 'e7e50000-0000-4000-8000-000000000001', NULL, 'XT', 'Rehearsal Republic (national)', 'national')
ON CONFLICT (id) DO NOTHING;
INSERT INTO national.jurisdictions (id, environment_id, parent_id, code, name, level) VALUES
  ('d7e50000-0000-4000-8000-000000000002', 'e7e50000-0000-4000-8000-000000000001', 'd7e50000-0000-4000-8000-000000000001', 'XT-AC', 'Ashfall Coast', 'region'),
  ('d7e50000-0000-4000-8000-000000000003', 'e7e50000-0000-4000-8000-000000000001', 'd7e50000-0000-4000-8000-000000000001', 'XT-LH', 'Lantern Highlands', 'region')
ON CONFLICT (id) DO NOTHING;
INSERT INTO national.jurisdictions (id, environment_id, parent_id, code, name, level) VALUES
  ('d7e50000-0000-4000-8000-000000000004', 'e7e50000-0000-4000-8000-000000000001', 'd7e50000-0000-4000-8000-000000000002', 'XT-AC-PM', 'Port Meridian', 'district')
ON CONFLICT (id) DO NOTHING;

-- The country's rules (jurisdiction profiles), approved by fictional counsel as a real country's would be once counsel signs.
-- The intelligence-law pack permits coordinated-activity detection (behind the tenant's ethics review); the evidence pack
-- does not permit forensic web capture: the test site runs no capture worker and no headless browser.
INSERT INTO national.jurisdiction_profiles (id, jurisdiction_id, profile_type, version, rules, review_status, reviewed_by, reviewed_at, effective_from)
SELECT ('d7e5a000-0000-4000-8000-0000000000' || lpad(to_hex(n), 2, '0'))::uuid, 'd7e50000-0000-4000-8000-000000000001', t, 1, r::jsonb, 'approved',
       'Rehearsal counsel (fictional)', now(), current_date - 1
  FROM (VALUES
    (1, 'data_protection', '{"fictional": true, "requirement_area": "Data protection: collection, retention, deletion and transfer of personal data", "checks": [], "retention_days_default": 365}'),
    (2, 'privacy', '{"fictional": true, "requirement_area": "Privacy of public-source monitoring", "checks": []}'),
    (3, 'intelligence_law', '{"fictional": true, "requirement_area": "Legal basis for public-source intelligence", "checks": [], "capabilities": {"coordinated_activity_detection": "permitted"}}'),
    (4, 'evidence', '{"fictional": true, "requirement_area": "Digital evidence: custody and court export", "checks": [], "forensic_web_capture": {"permitted": false, "reason": "no capture worker on the test site"}}'),
    (5, 'platform_rules', '{"fictional": true, "requirement_area": "Platform rules: no real platform is connected in the rehearsal", "checks": []}'),
    (6, 'accessibility', '{"fictional": true, "requirement_area": "Accessibility and language of published content: en, fr and ar", "checks": []}'),
    (7, 'records', '{"fictional": true, "requirement_area": "Public records retention", "checks": []}')
  ) v(n, t, r)
 WHERE NOT EXISTS (SELECT 1 FROM national.jurisdiction_profiles p WHERE p.jurisdiction_id = 'd7e50000-0000-4000-8000-000000000001' AND p.profile_type = v.t);

-- Module availability: every module is offered (the rehearsal exercises all of them); crime intelligence needs the
-- approved intelligence-law profile above. Platforms: none is verified; publishing goes to the sandbox's simulator.
INSERT INTO national.service_availability (environment_id, module_code, status)
SELECT 'e7e50000-0000-4000-8000-000000000001', code, 'available' FROM global.service_modules
ON CONFLICT (environment_id, module_code) DO NOTHING;
INSERT INTO national.platform_availability (environment_id, platform_id, status, note)
SELECT 'e7e50000-0000-4000-8000-000000000001', p.id, 'unverified', 'Rehearsal country: no real platform account is connected; publishing is rehearsed on the training sandbox''s simulator'
  FROM global.platforms p
ON CONFLICT (environment_id, platform_id) DO NOTHING;

-- One approved entry of the national registry of public sources (fictional host on the reserved .invalid domain: the
-- collectors are off on the test site, so it is never fetched; drafted by super administrator A, approved by B).
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM national.public_sources WHERE environment_id = 'e7e50000-0000-4000-8000-000000000001' AND code = 'meridian-gazette') THEN
    PERFORM set_config('app.actor_id', '97e50000-0000-4000-8000-000000000001', true);
    INSERT INTO national.public_sources (id, environment_id, code, name, publisher, source_type, collector_type, endpoint_url, allowed_hosts,
        legal_basis, terms_reference, terms_permit_automated, terms_reviewed_on, language, reliability, credibility_baseline,
        min_interval_seconds, max_requests_per_hour, created_by)
    VALUES ('b7e50000-0000-4000-8000-0000000000e1', 'e7e50000-0000-4000-8000-000000000001', 'meridian-gazette', 'Port Meridian Gazette (fictional)',
        'Port Meridian Gazette (fictional)', 'news_media', 'feed', 'https://feeds.meridian-gazette.invalid/rss.xml', '{feeds.meridian-gazette.invalid}',
        'Rehearsal: publicly available news, fictional legal basis', 'Rehearsal: fictional terms that permit automated collection', true,
        current_date - 1, 'en', 'B', 2, 3600, 4, '97e50000-0000-4000-8000-000000000001');
    PERFORM set_config('app.actor_id', '97e50000-0000-4000-8000-000000000002', true);
    UPDATE national.public_sources SET status = 'approved' WHERE id = 'b7e50000-0000-4000-8000-0000000000e1';
    PERFORM set_config('app.actor_id', '', true);
  END IF;
END $$;

-- Active: the country is supported and the data-protection profile is approved and in force.
UPDATE national.environments SET deployment_id = 'f7e50000-0000-4000-8000-000000000001'
 WHERE id = 'e7e50000-0000-4000-8000-000000000001' AND deployment_id IS NULL;
UPDATE national.environments SET status = 'active' WHERE id = 'e7e50000-0000-4000-8000-000000000001' AND status = 'pending';

-- ---------------------------------------------------------------- the customer
INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name, registration_country, status) VALUES
  ('a7e50000-0000-4000-8000-000000000000', 'e7e50000-0000-4000-8000-000000000001', 'government', 'national',
   'Lanternfield Public Information Office (rehearsal)', 'XT', 'active')
ON CONFLICT (id) DO NOTHING;
INSERT INTO organisation.organisations (id, tenant_id, organisation_type, legal_name, status) VALUES
  ('a7e50000-0000-4000-8000-0000000000a1', 'a7e50000-0000-4000-8000-000000000000', 'ministry', 'Lanternfield Public Information Office (rehearsal)', 'active')
ON CONFLICT (id) DO NOTHING;
INSERT INTO organisation.workspaces (id, tenant_id, organisation_id, name) VALUES
  ('a7e50000-0000-4000-8000-00000000a001', 'a7e50000-0000-4000-8000-000000000000', 'a7e50000-0000-4000-8000-0000000000a1', 'Rehearsal operations')
ON CONFLICT (id) DO NOTHING;

-- The rehearsal personas (tests/rehearsal/personas.json). The subject is the Keycloak user id.
INSERT INTO identity.users (id, external_identity_id, email, display_name, mfa_enrolled)
SELECT id::uuid, id, email, name, true FROM (VALUES
  ('17e50000-0000-4000-8000-000000000001', 'xt-owner@rehearsal.test',        'Rehearsal Owner'),
  ('17e50000-0000-4000-8000-000000000002', 'xt-clientadmin@rehearsal.test',  'Rehearsal Admin'),
  ('17e50000-0000-4000-8000-000000000003', 'xt-analyst@rehearsal.test',      'Rehearsal Analyst'),
  ('17e50000-0000-4000-8000-000000000004', 'xt-investigator@rehearsal.test', 'Rehearsal Investigator'),
  ('17e50000-0000-4000-8000-000000000005', 'xt-custodian@rehearsal.test',    'Rehearsal Custodian'),
  ('17e50000-0000-4000-8000-000000000006', 'xt-coordinator@rehearsal.test',  'Rehearsal Coordinator'),
  ('17e50000-0000-4000-8000-000000000007', 'xt-editor@rehearsal.test',       'Rehearsal Editor'),
  ('17e50000-0000-4000-8000-000000000008', 'xt-approver@rehearsal.test',     'Rehearsal Approver'),
  ('17e50000-0000-4000-8000-000000000009', 'xt-publisher@rehearsal.test',    'Rehearsal Publisher'),
  ('17e50000-0000-4000-8000-00000000000a', 'xt-billing@rehearsal.test',      'Rehearsal Billing'),
  ('17e50000-0000-4000-8000-00000000000b', 'xt-compliance@rehearsal.test',   'Rehearsal Compliance'),
  ('17e50000-0000-4000-8000-00000000000c', 'xt-auditor@rehearsal.test',      'Rehearsal Auditor')
) v(id, email, name)
ON CONFLICT (id) DO NOTHING;
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code)
SELECT 'a7e50000-0000-4000-8000-000000000000', u::uuid, w::uuid, r FROM (VALUES
  ('17e50000-0000-4000-8000-000000000001', NULL,                                   'tenant_owner'),
  ('17e50000-0000-4000-8000-000000000002', 'a7e50000-0000-4000-8000-00000000a001', 'client_admin'),
  ('17e50000-0000-4000-8000-000000000003', 'a7e50000-0000-4000-8000-00000000a001', 'analyst'),
  ('17e50000-0000-4000-8000-000000000004', 'a7e50000-0000-4000-8000-00000000a001', 'case_investigator'),
  ('17e50000-0000-4000-8000-000000000005', 'a7e50000-0000-4000-8000-00000000a001', 'evidence_custodian'),
  ('17e50000-0000-4000-8000-000000000006', 'a7e50000-0000-4000-8000-00000000a001', 'incident_coordinator'),
  ('17e50000-0000-4000-8000-000000000007', 'a7e50000-0000-4000-8000-00000000a001', 'content_creator'),
  ('17e50000-0000-4000-8000-000000000008', 'a7e50000-0000-4000-8000-00000000a001', 'editorial_manager'),
  ('17e50000-0000-4000-8000-000000000009', 'a7e50000-0000-4000-8000-00000000a001', 'publishing_operator'),
  ('17e50000-0000-4000-8000-00000000000a', NULL,                                   'contract_manager'),
  ('17e50000-0000-4000-8000-00000000000b', NULL,                                   'compliance_officer'),
  ('17e50000-0000-4000-8000-00000000000c', NULL,                                   'auditor')
) v(u, w, r)
WHERE NOT EXISTS (SELECT 1 FROM identity.memberships m WHERE m.tenant_id = 'a7e50000-0000-4000-8000-000000000000' AND m.user_id = v.u::uuid
                     AND m.role_code = v.r AND m.status <> 'revoked');

-- Contract (national edition, in the environment's currency XTS), a 12-month subscription licence and the modules.
INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, status, approval_authority, approved_by, signed_at, term_start, edition, currency)
VALUES ('a7e50000-0000-4000-8000-0000000c0001', 'a7e50000-0000-4000-8000-000000000000', 'XT-REHEARSAL-MSA-001', 'master_services', 'active',
        'commercial_and_legal', 'Rehearsal commercial and legal (fictional)', now(), current_date - 1, 'national', 'XTS')
ON CONFLICT (id) DO NOTHING;
-- The pilot that preceded it (a pilot record, its success criteria and their measurement live under a pilot contract).
INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, status, approval_authority, approved_by, signed_at, term_start, edition, currency)
VALUES ('a7e50000-0000-4000-8000-0000000c0002', 'a7e50000-0000-4000-8000-000000000000', 'XT-REHEARSAL-PILOT-001', 'pilot', 'active',
        'commercial_and_legal', 'Rehearsal commercial and legal (fictional)', now(), current_date - 1, 'national', 'XTS')
ON CONFLICT (id) DO NOTHING;
INSERT INTO commercial.licences (id, tenant_id, contract_id, licence_model, edition, licensed_entity, term_months, term_start, term_end)
VALUES ('a7e50000-0000-4000-8000-0000000e0001', 'a7e50000-0000-4000-8000-000000000000', 'a7e50000-0000-4000-8000-0000000c0001',
        'subscription', 'national', 'Lanternfield Public Information Office (rehearsal)', 12, current_date - 1, (current_date - 1 + interval '12 months')::date)
ON CONFLICT (id) DO NOTHING;
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
SELECT 'a7e50000-0000-4000-8000-000000000000', 'a7e50000-0000-4000-8000-0000000e0001', m
  FROM unnest(ARRAY['comms_ops', 'analytics', 'governance', 'incident', 'psi', 'threat_detection', 'evidence', 'media_monitoring', 'integration']) m
 WHERE NOT EXISTS (SELECT 1 FROM commercial.module_entitlements e WHERE e.tenant_id = 'a7e50000-0000-4000-8000-000000000000' AND e.module_code = m);

-- ---------------------------------------------------------------- trust: ethics reviews of the sensitive switches
-- Asked by the tenant owner, decided by the compliance officer and the auditor (the environment's reviewer roles),
-- valid for one year. They allow the customer to switch guest access and coordinated-activity detection on; the
-- customer still switches each on itself. Forensic web capture and individual watchlists get none.
DO $$
DECLARE uc text; rid uuid;
BEGIN
  FOREACH uc IN ARRAY ARRAY['guest_access', 'coordinated_activity'] LOOP
    IF NOT EXISTS (SELECT 1 FROM compliance.ethics_reviews r WHERE r.tenant_id = 'a7e50000-0000-4000-8000-000000000000' AND r.use_case = uc) THEN
      PERFORM test.as_actor('thyron_app', 'a7e50000-0000-4000-8000-000000000000', NULL, '17e50000-0000-4000-8000-000000000001', 'tenant');
      rid := compliance.request_ethics_review(uc,
        'Rehearsal of ' || replace(uc, '_', ' ') || ' on synthetic data for the launch rehearsal of the Rehearsal Republic (XT).',
        'Synthetic data only; the rehearsal team reviews every use; switched off again after the rehearsal if not needed.',
        ARRAY['17e50000-0000-4000-8000-00000000000b', '17e50000-0000-4000-8000-00000000000c']::uuid[], current_date + 365);
      PERFORM test.as_actor('thyron_app', 'a7e50000-0000-4000-8000-000000000000', NULL, '17e50000-0000-4000-8000-00000000000b', 'tenant');
      PERFORM compliance.decide_ethics_review(rid, 'approve', 'Approved for the rehearsal on synthetic data.', NULL);
      PERFORM test.as_actor('thyron_app', 'a7e50000-0000-4000-8000-000000000000', NULL, '17e50000-0000-4000-8000-00000000000c', 'tenant');
      PERFORM compliance.decide_ethics_review(rid, 'approve', 'Approved for the rehearsal on synthetic data.', 'Review again before any real data is used.');
      RESET ROLE;
    END IF;
  END LOOP;
END $$;
RESET ROLE;

-- ---------------------------------------------------------------- commercial: invoicing in XT
-- An approved country configuration (fictional entity and tax wording, XTS), recorded by commercial administrator A
-- and approved by B, naming fictional counsel and accountant. Invoices for XT customers are issued under it only.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM global.invoice_country_configs WHERE country_code = 'XT') THEN
    PERFORM set_config('app.actor_id', '97e50000-0000-4000-8000-000000000003', true);
    INSERT INTO global.invoice_country_configs (id, country_code, national_environment_id, version, legal_entity, tax_identifiers, tax_rules, invoice_language,
        invoice_wording, contract_language, contract_wording, currencies, number_prefix, number_padding)
    VALUES ('f7e50000-0000-4000-8000-0000000000a1', 'XT', 'e7e50000-0000-4000-8000-000000000001', 1,
        '{"name": "THYRON Rehearsal Entity (fictional)", "address": "1 Lantern Quay, Port Meridian, Rehearsal Republic (fictional)"}',
        '[{"scheme": "XT-RTIN (fictional)", "value": "XT-000-REHEARSAL"}]',
        '[{"code": "xt_service_levy", "label": "Rehearsal service levy (fictional)", "rate_pct": "7.5", "applies_to": ["licence", "maintenance", "module", "implementation", "managed_service", "usage", "infrastructure", "training"]}]',
        'en', '{"title": "Invoice (rehearsal)", "lines": ["Rehearsal Republic (XT): fictional entity and tax wording for the launch rehearsal. Not a tax invoice."]}',
        'en', '{"lines": ["Rehearsal contract wording (fictional)."]}', '{XTS}', 'XT-RH', 6);
    PERFORM set_config('app.actor_id', '97e50000-0000-4000-8000-000000000004', true);
    UPDATE global.invoice_country_configs SET status = 'approved', counsel_confirmed_by = 'Rehearsal counsel (fictional)',
           accountant_confirmed_by = 'Rehearsal accountant (fictional)', confirmation_note = 'Fictional configuration for the launch rehearsal only.'
     WHERE id = 'f7e50000-0000-4000-8000-0000000000a1';
    PERFORM set_config('app.actor_id', '', true);
  END IF;
END $$;

-- ---------------------------------------------------------------- trust: policies and transparency
-- The country's own policy summaries (privacy notice, acceptable use, AI use) in en, fr and ar, written by super
-- administrator A and approved by B. Transparency publishing is switched on (quarterly) on the test site: it publishes
-- only reports a second super administrator approved, computed from approved records, and none exists until staff
-- record one. This setting is site-wide; it was off.
DO $$
DECLARE k text; l text; pid uuid;
BEGIN
  FOREACH k IN ARRAY ARRAY['privacy', 'acceptable_use', 'ai_use'] LOOP
    FOREACH l IN ARRAY ARRAY['en', 'fr', 'ar'] LOOP
      IF NOT EXISTS (SELECT 1 FROM global.policy_documents d WHERE d.policy_kind = k AND d.language = l AND d.environment_id = 'e7e50000-0000-4000-8000-000000000001') THEN
        PERFORM set_config('app.actor_id', '97e50000-0000-4000-8000-000000000001', true);
        pid := global.write_policy_document(k, l, 'e7e50000-0000-4000-8000-000000000001',
          CASE l WHEN 'fr' THEN 'Texte juridique fictif pour la répétition (République de répétition, XT) : ' WHEN 'ar' THEN 'نص قانوني خيالي للتمرين (جمهورية التمرين، XT): '
                 ELSE 'Fictional legal text for the rehearsal (Rehearsal Republic, XT): ' END || replace(k, '_', ' ') || '. It is invented for the launch rehearsal on the test site, with synthetic data only, and binds no one.',
          CASE l WHEN 'fr' THEN 'Résumé en langage clair, fictif, pour la répétition.' WHEN 'ar' THEN 'ملخص بلغة واضحة، خيالي، من أجل التمرين فقط.'
                 ELSE 'Plain-language summary, fictional, for the rehearsal only.' END,
          current_date - 1);
        PERFORM set_config('app.actor_id', '97e50000-0000-4000-8000-000000000002', true);
        PERFORM global.approve_policy_document(pid);
      END IF;
    END LOOP;
  END LOOP;
  IF NOT (SELECT publishing_enabled FROM global.transparency_settings WHERE id = 1) THEN
    PERFORM set_config('app.actor_id', '97e50000-0000-4000-8000-000000000001', true);
    PERFORM global.set_transparency_publishing(true, 'quarterly', 'Launch rehearsal on the test site (synthetic data only): reports publish only approved records.');
  END IF;
  PERFORM set_config('app.actor_id', '', true);
END $$;

-- ---------------------------------------------------------------- intelligence: a source, a task, a rule and observations
-- The workspace's source, linked to the approved registry entry; a collection task of public-source intelligence;
-- a saved search with a severity (an alert rule) of the analyst; then synthetic observations in en, fr and ar,
-- recorded as the collector would (intelligence.record_observation). The enrichment worker indexes them and raises
-- the saved search's alerts (SAV-01) after the site starts.
DO $$
DECLARE ws uuid := 'a7e50000-0000-4000-8000-00000000a001'; tn uuid := 'a7e50000-0000-4000-8000-000000000000';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM intelligence.sources WHERE id = 'b7e50000-0000-4000-8000-0000000000f1') THEN
    PERFORM test.as_actor('thyron_app', tn, ws, '17e50000-0000-4000-8000-000000000002', 'workspace');
    INSERT INTO intelligence.sources (id, tenant_id, workspace_id, source_type, name, access_terms, reliability, created_by, public_source_id)
    VALUES ('b7e50000-0000-4000-8000-0000000000f1', tn, ws, 'news_media', 'Port Meridian Gazette (fictional)', 'Rehearsal: fictional public news feed', 'B',
            '17e50000-0000-4000-8000-000000000002', 'b7e50000-0000-4000-8000-0000000000e1');
    PERFORM test.as_actor('thyron_app', tn, ws, '17e50000-0000-4000-8000-000000000004', 'workspace');
    INSERT INTO intelligence.collection_tasks (id, tenant_id, workspace_id, module_code, purpose, query_definition, targets_individuals, ends_at, created_by)
    VALUES ('b7e50000-0000-4000-8000-0000000000f2', tn, ws, 'psi', 'Rehearsal: public information about the Port Meridian water supply',
            '{"topics": ["water", "harbour"]}', false, now() + interval '360 days', '17e50000-0000-4000-8000-000000000004');
    UPDATE intelligence.collection_tasks SET status = 'active' WHERE id = 'b7e50000-0000-4000-8000-0000000000f2';
    PERFORM test.as_actor('thyron_app', tn, ws, '17e50000-0000-4000-8000-000000000003', 'workspace');
    INSERT INTO intelligence.saved_searches (tenant_id, workspace_id, name, query, kinds, alert_severity)
    VALUES (tn, ws, 'Rehearsal: reservoir', 'reservoir', '{observation}', 'high');
    RESET ROLE;
    PERFORM test.as_actor('thyron_worker', tn, ws, NULL, 'workspace');
    PERFORM intelligence.record_observation('b7e50000-0000-4000-8000-0000000000f2', 'b7e50000-0000-4000-8000-0000000000f1', now() - (n || ' hours')::interval, lang,
              'rehearsal://xt/observation/' || n, encode(sha256(convert_to('xt-rehearsal-' || n || txt, 'UTF8')), 'hex'), txt, 3::smallint, false)
      FROM (VALUES
        (1, 'en', 'Port Meridian reservoir levels are normal, says the Ashfall Coast water board (fictional).'),
        (2, 'en', 'Rumour that the Port Meridian reservoir is contaminated spreads on the harbour forum (fictional).'),
        (3, 'fr', 'Le réservoir de Port Meridian reste ouvert au public, selon la mairie (fictif).'),
        (4, 'ar', 'شائعة عن تلوث خزان بورت ميريديان في منتدى الميناء (خيالي).'),
        (5, 'en', 'Lantern Highlands ferry timetable changes for the harbour festival (fictional).'),
        (6, 'en', 'Harbour authority denies reservoir rumour and publishes water test results (fictional).')
      ) o(n, lang, txt);
    RESET ROLE;
  END IF;
END $$;
RESET ROLE;

COMMIT;
