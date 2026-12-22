-- Acceptance (ADR-0035, owner's decision): a subscription keeps running for
-- 30 days after its term ends, and only keeps what was running.
BEGIN;
SELECT test.ok(commercial.licence_standing('2026-01-01', '2027-01-01', '2026-12-31') = 'in_term', 'the last day of the term is in term');
SELECT test.ok(commercial.licence_standing('2026-01-01', '2027-01-01', '2027-01-01') = 'in_grace', 'the day the term ends starts the grace period');
SELECT test.ok(commercial.licence_standing('2026-01-01', '2027-01-01', '2027-01-30') = 'in_grace', 'the 30th day is still in grace');
SELECT test.ok(commercial.licence_standing('2026-01-01', '2027-01-01', '2027-01-31') = 'ended', 'the 31st day the licence has ended');
SELECT test.ok(commercial.licence_standing('2026-01-01', NULL, '2090-01-01') = 'in_term', 'a perpetual licence never ends');
SELECT test.ok(commercial.licence_standing('2026-01-01', '2027-01-01', '2025-12-31') = 'not_started', 'nor does a licence run before it starts');

-- Move tenant A's subscription so that it ended ten days ago (as the
-- superuser, past the licence rules, which keep dates fixed).
SET LOCAL session_replication_role = replica;
UPDATE commercial.licences SET term_start = (current_date - 10 - interval '12 months')::date, term_end = current_date - 10
 WHERE id = 'a0000000-0000-0000-0000-0000000e0001';
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000002', 'tenant');
SELECT test.ok(security.module_enabled('comms_ops'), 'ten days after the term, the modules still run');
SELECT test.ok(security.module_enabled_in('incident', 'a0000000-0000-0000-0000-00000000a002'), 'in every workspace');
RESET ROLE;
SELECT test.fails($$UPDATE commercial.module_entitlements SET enabled = false
                      WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000' AND module_code = 'evidence';
                    SET LOCAL ROLE thyron_commercial_admin;
                    UPDATE commercial.module_entitlements SET enabled = true
                      WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000' AND module_code = 'evidence'$$,
  '23514', 'but no module is newly activated under a licence in grace');
RESET ROLE;

SET LOCAL session_replication_role = replica;
UPDATE commercial.licences SET term_start = (current_date - 30 - interval '12 months')::date, term_end = current_date - 30
 WHERE id = 'a0000000-0000-0000-0000-0000000e0001';
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000002', 'tenant');
SELECT test.ok(NOT security.module_enabled('comms_ops'), '30 days after the term, the modules stop');
SELECT test.ok(NOT security.module_enabled_in('incident', 'a0000000-0000-0000-0000-00000000a002'), 'everywhere');
RESET ROLE;
ROLLBACK;
