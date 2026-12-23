-- Acceptance (M15): the queue depths the worker autoscaler reads, and the
-- residency summary a regional data plane checks (migration 0031).
BEGIN;
-- Work waiting, written as the superuser past the tables' own rules (only the counts matter here).
SET LOCAL session_replication_role = replica;
INSERT INTO publishing.jobs (id, tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, status, created_by, created_at, updated_at, scheduled_at)
VALUES
  ('a0000000-0000-0000-0000-0000000031a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
   'm15-due-1', 'queued', '11111111-0000-0000-0000-000000000001', now() - interval '10 minutes', now(), NULL),
  ('a0000000-0000-0000-0000-0000000031a2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
   'm15-due-2', 'queued', '11111111-0000-0000-0000-000000000001', now() - interval '2 minutes', now(), NULL),
  ('a0000000-0000-0000-0000-0000000031a3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
   'm15-later', 'queued', '11111111-0000-0000-0000-000000000001', now(), now(), now() + interval '1 hour'),
  ('a0000000-0000-0000-0000-0000000031a4', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
   'm15-lease', 'started', '11111111-0000-0000-0000-000000000001', now() - interval '1 hour', now() - interval '20 minutes', NULL),
  ('a0000000-0000-0000-0000-0000000031a5', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
   'm15-running', 'started', '11111111-0000-0000-0000-000000000001', now() - interval '1 hour', now() - interval '1 minute', NULL);
INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, agent_code, status, requested_by, created_at)
VALUES ('b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', 'draft', 'content', 'queued', '11111111-0000-0000-0000-000000000001', now() - interval '30 seconds'),
       ('b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', 'draft', 'content', 'executing', '11111111-0000-0000-0000-000000000001', now());
SET LOCAL session_replication_role = origin;

-- The workers' login only, outside any tenant context.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000000002', 'tenant');
SELECT test.fails($$SELECT * FROM security.queue_depths()$$, '42501', 'the application cannot read the queue depths');
SELECT test.fails($$SELECT * FROM security.residency_summary('test-region')$$, '42501', 'nor the residency summary');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', NULL, NULL);
SELECT test.fails($$SELECT * FROM security.queue_depths()$$, '42501', 'a worker inside a tenant context cannot either');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT depth = 3 AND country = 'ZZ' AND oldest_due_at <= now() - interval '10 minutes' FROM security.queue_depths() WHERE queue = 'publishing'),
  'publishing: two due jobs and one past its lease, not the scheduled or running ones; the oldest fell due 10 minutes ago');
SELECT test.ok((SELECT depth = 1 FROM security.queue_depths() WHERE queue = 'ai_tasks'), 'AI tasks: the queued one only');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM security.queue_depths() WHERE queue = 'data_exports'), 'an empty queue has no row');

-- Residency: Testland's environment has no data region yet.
SELECT test.ok((SELECT tenants_unplaced = 2 AND tenants_elsewhere = 0 AND NOT deployment_registered FROM security.residency_summary('test-region')),
  'tenants of an environment with no data region are counted as unplaced');
RESET ROLE;
-- Placed on an active deployment in its region (past the version rules of migration 0013, which other tests cover).
SET LOCAL session_replication_role = replica;
INSERT INTO global.deployments (id, code, deployment_mode, region, status)
VALUES ('f0000000-0000-0000-0000-000000000031', 'shared-test-1', 'shared_cloud', 'test-region', 'active');
UPDATE national.environments SET data_region = 'test-region', deployment_id = 'f0000000-0000-0000-0000-000000000031'
 WHERE id = 'e0000000-0000-0000-0000-000000000001';
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT deployment_registered AND deployment_region = 'test-region' AND deployment_status = 'active' AND tenants_elsewhere = 0 AND tenants_unplaced = 0
                  FROM security.residency_summary('test-region', 'shared-test-1')), 'every tenant is homed on this data plane');
SELECT test.ok((SELECT tenants_elsewhere = 2 FROM security.residency_summary('other-region', 'shared-test-1')), 'a data plane in another region sees them as homed elsewhere');
SELECT test.ok((SELECT tenants_elsewhere = 2 AND NOT deployment_registered FROM security.residency_summary('test-region', 'another-deployment')),
  'and so does another deployment in the same region, which is not registered');
SELECT test.fails($$SELECT * FROM security.residency_summary('Not A Region')$$, '23514', 'a region code is required');
RESET ROLE;
ROLLBACK;
