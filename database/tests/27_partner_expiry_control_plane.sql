-- Milestone M16 (migration 0032): the partner-expiry check on the global
-- control plane. It runs with a login of its own (thyron_partner_expiry),
-- never the workers' one; once across every region (only on the writer, one
-- run at a time, at most once per spacing), recorded in the run log; and it
-- stays idempotent. Its login can do nothing else. The counts behind the
-- partner alerts THY-MON-26 and THY-MON-27 are read by the same login.
BEGIN;
CREATE ROLE thyron_test_partner_expiry LOGIN IN ROLE thyron_partner_expiry;
CREATE ROLE thyron_test_worker_login LOGIN IN ROLE thyron_worker;
CREATE ROLE thyron_test_app_login LOGIN IN ROLE thyron_app;

-- ---------------------------------------------------------------- fixtures (as the superuser, past the tables' own rules)
SET LOCAL session_replication_role = replica;
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000003201', 'staff|super32', 'Super 32', 'human', 'platform_super_admin', 'active');
INSERT INTO global.partners (id, code, legal_name, headquarters_country_id, status, commercial_terms_status, agreement_reference) VALUES
  ('f3200000-0000-0000-0000-000000000001', 'expiry-partner', 'Expiry Partner Ltd', 'c0000000-0000-0000-0000-000000000001', 'active', 'signed', 'PA-32');
INSERT INTO global.partner_countries (partner_id, country_id) VALUES ('f3200000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-000000000001');
INSERT INTO global.partner_certifications (id, partner_id, scope, level, support_tiers, valid_from, expires_on, evidence_reference, issuer, status, issued_at, issued_by) VALUES
  ('f3200000-0000-0000-0000-0000000000c1', 'f3200000-0000-0000-0000-000000000001', 'support', 'expert', '{standard}', current_date - 300, current_date + 10,
   'assessment://expiry/support', 'THYRON partner assurance', 'active', now(), '99999999-0000-0000-0000-000000003201'),
  ('f3200000-0000-0000-0000-0000000000c2', 'f3200000-0000-0000-0000-000000000001', 'installation', 'expert', '{}', current_date - 400, current_date - 1,
   'assessment://expiry/install', 'THYRON partner assurance', 'active', now(), '99999999-0000-0000-0000-000000003201');
INSERT INTO commercial.partner_support_arrangements (id, partner_id, environment_id, scopes, starts_on, status, activated_at, agreement_reference) VALUES
  ('f3200000-0000-0000-0000-0000000000a1', 'f3200000-0000-0000-0000-000000000001', 'e0000000-0000-0000-0000-000000000001', '{installation}', current_date - 30, 'active', now(), 'SA-32');
SET LOCAL session_replication_role = origin;

-- ---------------------------------------------------------------- who may run it
SET SESSION AUTHORIZATION thyron_test_worker_login;
SELECT test.fails($$SELECT * FROM global.run_partner_expiry_check(30, 'region-a', 0)$$, '42501', 'the workers'' login cannot run the scheduled check');
SELECT test.fails($$SELECT * FROM global.expire_partner_certifications(30)$$, '42501', 'nor the on-demand one: no data plane runs it any more');
SELECT test.fails($$SELECT * FROM global.partner_programme_health(30)$$, '42501', 'nor read the partner programme''s health');
SET SESSION AUTHORIZATION thyron_test_app_login;
SELECT test.fails($$SELECT * FROM global.run_partner_expiry_check(30, 'region-a', 0)$$, '42501', 'the application cannot run the scheduled check');
RESET SESSION AUTHORIZATION;

SET SESSION AUTHORIZATION thyron_test_partner_expiry;
SELECT test.fails($$SELECT count(*) FROM global.partner_certifications$$, '42501', 'the partner-expiry login reads no table');
SELECT test.fails($$SELECT count(*) FROM global.partner_expiry_runs$$, '42501', 'not even the run log');
SELECT test.fails($$SELECT count(*) FROM organisation.tenants$$, '42501', 'and no tenant');
SELECT test.fails($$SELECT * FROM global.expire_partner_certifications(30)$$, '42501', 'it cannot run the super administrators'' on-demand check');
SELECT test.fails($$SELECT * FROM security.queue_depths()$$, '42501', 'it does no worker''s work');
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true);
SELECT test.fails($$SELECT * FROM global.run_partner_expiry_check(30, 'region-a', 0)$$, '42501', 'not in a tenant''s context');
SELECT set_config('app.tenant_id', '', true), set_config('app.actor_id', '99999999-0000-0000-0000-000000003201', true);
SELECT test.fails($$SELECT * FROM global.run_partner_expiry_check(30, 'region-a', 0)$$, '42501', 'not in a staff member''s name');
SELECT set_config('app.actor_id', '', true);
SELECT test.fails($$SELECT * FROM global.run_partner_expiry_check(0, 'region-a', 0)$$, '23514', 'the notice period is at least a day');
SELECT test.fails($$SELECT * FROM global.run_partner_expiry_check(30, 'Region A', 0)$$, '23514', 'the region is a region code');
SELECT test.fails($$SELECT * FROM global.run_partner_expiry_check(30, 'region-a', -1)$$, '23514', 'the spacing is not negative');

-- ---------------------------------------------------------------- the counts behind THY-MON-26 and THY-MON-27
SELECT test.ok((SELECT certifications_expiring = 1 AND certifications_overdue = 1 AND arrangements_with_gaps = 1 AND last_run_at IS NULL
                  FROM global.partner_programme_health(30)),
               'before any run: one certification expiring within the notice period, one overdue, one live arrangement with a cover gap');

-- ---------------------------------------------------------------- once across the regions
CREATE TEMP TABLE run1 ON COMMIT DROP AS SELECT * FROM global.run_partner_expiry_check(30, 'region-a', 3600);
SELECT test.ok((SELECT run_status = 'ran' AND run_id IS NOT NULL AND jsonb_array_length(results) = 2 FROM run1), 'the first region''s run does the work');
SELECT test.ok((SELECT results -> 0 ->> 'certification_id' = 'f3200000-0000-0000-0000-0000000000c2' AND results -> 0 ->> 'outcome' = 'expired'
                       AND (results -> 0 ->> 'live_arrangements')::int = 1 FROM run1), 'the overdue certification is expired, with the live arrangement it supported');
SELECT test.ok((SELECT results -> 1 ->> 'outcome' = 'expiring' FROM run1), 'the other is announced as expiring');
CREATE TEMP TABLE run2 ON COMMIT DROP AS SELECT * FROM global.run_partner_expiry_check(30, 'region-b', 3600);
SELECT test.ok((SELECT run_status = 'recent' AND run_id = (SELECT run_id FROM run1) AND results = '[]'::jsonb FROM run2),
               'another region within the spacing changes nothing and names the run that did');
CREATE TEMP TABLE run3 ON COMMIT DROP AS SELECT * FROM global.run_partner_expiry_check(30, 'region-b', 0);
SELECT test.ok((SELECT run_status = 'ran' AND results = '[]'::jsonb FROM run3), 'a later run is idempotent: nothing is announced or expired twice');
SELECT test.ok((SELECT certifications_expiring = 1 AND certifications_overdue = 0 AND arrangements_with_gaps = 1 AND last_run_at IS NOT NULL
                  FROM global.partner_programme_health(30)), 'after the run nothing is overdue; the arrangement''s gap stays for the commercial administrator');
SELECT test.succeeds($$INSERT INTO compliance.audit_events (tenant_id, actor_type, action, object_type, outcome, details, chain_id, seq, prev_hash, row_hash)
  VALUES (NULL, 'service', 'global.partner.expiry_checked', 'partner_certification', 'success', '{}', '00000000-0000-0000-0000-000000000000', 0, '', '')$$,
  'it writes the platform audit record of its run');
SELECT test.fails($$INSERT INTO compliance.audit_events (tenant_id, actor_type, action, object_type, outcome, details, chain_id, seq, prev_hash, row_hash)
  VALUES (NULL, 'service', 'global.partner.registered', 'partner', 'success', '{}', '00000000-0000-0000-0000-000000000000', 0, '', '')$$,
  '42501', 'and no other');
SELECT test.fails($$INSERT INTO compliance.audit_events (tenant_id, actor_type, action, object_type, outcome, details, chain_id, seq, prev_hash, row_hash)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'service', 'global.partner.expiry_checked', 'partner_certification', 'success', '{}', '00000000-0000-0000-0000-000000000000', 0, '', '')$$,
  '42501', 'and never in a tenant''s chain');
RESET SESSION AUTHORIZATION;

-- ---------------------------------------------------------------- what was recorded
SELECT test.ok((SELECT array_agg(region ORDER BY id) = '{region-a,region-b}' AND sum(expired) = 1 AND sum(expiring) = 1 AND sum(lapsed_live) = 1
                  FROM global.partner_expiry_runs), 'the run log holds each run that did the work, with its region and counts');
SELECT test.ok((SELECT status FROM global.partner_certifications WHERE id = 'f3200000-0000-0000-0000-0000000000c2') = 'expired', 'the record reads as expired');
SELECT test.ok((SELECT count(*) FROM events.outbox WHERE tenant_id IS NULL AND aggregate_id IN ('f3200000-0000-0000-0000-0000000000c1', 'f3200000-0000-0000-0000-0000000000c2')) = 2,
               'one platform event per certification');
SELECT test.ok((SELECT status FROM commercial.partner_support_arrangements WHERE id = 'f3200000-0000-0000-0000-0000000000a1') = 'active',
               'the arrangement is flagged, never ended by the check');
SELECT test.fails($$UPDATE global.partner_expiry_runs SET expired = 0$$, '42501', 'the run log is append-only');
SET LOCAL ROLE thyron_platform_admin;
SELECT test.ok((SELECT count(*) FROM global.partner_expiry_runs) = 2, 'THYRON staff read the run log');
RESET ROLE;
SET LOCAL ROLE thyron_app;
SELECT test.fails($$SELECT count(*) FROM global.partner_expiry_runs$$, '42501', 'customers do not');
RESET ROLE;
ROLLBACK;
