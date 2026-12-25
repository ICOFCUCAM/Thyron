-- Fixtures for the agency portal's end-to-end tests, applied by
-- tests/e2e/support/agency-portal.ts on top of database/tests/fixtures/seed.sql
-- (as the superuser, like that file). Idempotent: every spec file applies it.
--   Owner A (idp|agency-owner, tools/dev-idp/users.json): tenant owner of
--   tenant A, and publishing operator in its Communications workspace, so the
--   Campaign Calendar can read that workspace's jobs (listPublishingJobs does
--   not accept tenant roles, see apps/agency-portal/README.md).
--   One approved version, queued for publication two days ahead at 10:00 UTC.
-- Synthetic data only.
-- Test workers apply this file at the same time: one at a time, so its "if not there yet" checks hold.
SELECT pg_advisory_lock(hashtext('tests/e2e/fixtures/agency-portal/seed.sql'));
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email, display_name)
VALUES ('11111111-0000-0000-0000-0000000013a0', 'idp|agency-owner', 'owner@a.test', 'Owner A')
ON CONFLICT DO NOTHING;
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000013a0', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000013a0', 'a0000000-0000-0000-0000-00000000a001', 'publishing_operator')
ON CONFLICT DO NOTHING;
COMMIT;

-- The scheduled publication, written as the application would (its triggers check the approval and the publisher).
BEGIN;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
INSERT INTO editorial.review_requests (id, tenant_id, workspace_id, version_id)
SELECT 'a0000000-0000-0000-0000-0000000013a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000c102'
WHERE NOT EXISTS (SELECT 1 FROM editorial.review_requests WHERE id = 'a0000000-0000-0000-0000-0000000013a1');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
INSERT INTO editorial.approvals (id, tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
SELECT 'a0000000-0000-0000-0000-0000000013a2', tenant_id, workspace_id, id, content_sha256, 'approved', 'a0000000-0000-0000-0000-0000000013a1'
  FROM content.versions WHERE id = 'a0000000-0000-0000-0000-00000000c102'
   AND NOT EXISTS (SELECT 1 FROM editorial.approvals WHERE id = 'a0000000-0000-0000-0000-0000000013a2');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000013a0');
INSERT INTO publishing.jobs (id, tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, scheduled_at)
SELECT 'a0000000-0000-0000-0000-0000000013a3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
       'a0000000-0000-0000-0000-00000000c102', 'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000013a2',
       'e2e-agency-portal-0001', date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' + interval '2 days 10 hours'
WHERE NOT EXISTS (SELECT 1 FROM publishing.jobs WHERE id = 'a0000000-0000-0000-0000-0000000013a3');
COMMIT;
SELECT pg_advisory_unlock(hashtext('tests/e2e/fixtures/agency-portal/seed.sql'));
