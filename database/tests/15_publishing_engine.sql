-- Milestone M8 (migration 0019): the publishing engine. F-010 (the job enters
-- a controlled queue), F-011 (the platform result recorded), S-004, and
-- "no duplicate publication": an ambiguous attempt is never retried blindly.
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000008b0', 'idp|publisher-8', 'publisher8@a.test', 'Publisher A8');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000008b0', 'a0000000-0000-0000-0000-00000000a001', 'publishing_operator');

-- An approved item (migration 0018).
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id)
SELECT 'a0000000-0000-0000-0000-0000000008e1', tenant_id, workspace_id, 'public_announcement', responsible_organisation_id
  FROM content.assets WHERE id = 'a0000000-0000-0000-0000-00000000c001';
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language)
VALUES ('a0000000-0000-0000-0000-0000000008f1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'a0000000-0000-0000-0000-0000000008e1', 1, 'Bridge closed', 'The north bridge is closed on Saturday.', 'en');
INSERT INTO editorial.review_requests (id, tenant_id, workspace_id, version_id)
VALUES ('a0000000-0000-0000-0000-0000000008a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'a0000000-0000-0000-0000-0000000008f1');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
INSERT INTO editorial.approvals (id, tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
SELECT 'a0000000-0000-0000-0000-0000000008c1', tenant_id, workspace_id, id, content_sha256, 'approved', 'a0000000-0000-0000-0000-0000000008a1'
  FROM content.versions WHERE id = 'a0000000-0000-0000-0000-0000000008f1';

-- ---------------------------------------------------------------- queueing (F-010)
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000008f1',
          'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000008c1', 'm8-editor-0001')$$,
  '42501', 'an editorial manager does not hold publishing.create');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000008b0');
SELECT test.succeeds($$INSERT INTO publishing.jobs (id, tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key)
  VALUES ('a0000000-0000-0000-0000-0000000008d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000008f1',
          'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000008c1', 'm8-job-0001')$$,
  'a publishing operator queues the approved version (F-010)');
SELECT test.ok((SELECT status = 'queued' AND attempts_made = 0 AND created_by = '11111111-0000-0000-0000-0000000008b0'
                  FROM publishing.jobs WHERE id = 'a0000000-0000-0000-0000-0000000008d1'), 'the job is queued, with who asked');
INSERT INTO publishing.jobs (id, tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, scheduled_at)
VALUES ('a0000000-0000-0000-0000-0000000008d2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000008f1',
        'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000008c1', 'm8-job-0002', now() + interval '2 days'),
       ('a0000000-0000-0000-0000-0000000008d3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000008f1',
        'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000008c1', 'm8-job-0003', NULL),
       ('a0000000-0000-0000-0000-0000000008d4', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000008f1',
        'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000008c1', 'm8-job-0004', NULL);
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, scheduled_at)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000008f1',
          'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000008c1', 'm8-job-late', now() + interval '2 years')$$,
  '23514', 'a schedule is at most a year ahead');
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000008f1',
          'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000008c1', 'm8-job-0001')$$,
  '23505', 'the same idempotency key cannot queue twice');
SELECT test.fails($$UPDATE publishing.jobs SET status = 'completed' WHERE id = 'a0000000-0000-0000-0000-0000000008d1'$$,
  '42501', 'people never record a job''s progress');
SELECT test.fails($$UPDATE publishing.jobs SET next_attempt_at = now() WHERE id = 'a0000000-0000-0000-0000-0000000008d1'$$,
  '42501', 'people cannot reschedule a queued job''s attempt');
SELECT test.fails($$INSERT INTO publishing.attempts (tenant_id, workspace_id, job_id, attempt_no)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000008d1', 1)$$,
  '42501', 'people never record an attempt');
SELECT test.fails($$SELECT * FROM publishing.start_attempt('a0000000-0000-0000-0000-0000000008d1')$$,
  '42501', 'the application cannot run the worker''s steps');

-- ---------------------------------------------------------------- campaigns
SELECT test.succeeds($$INSERT INTO publishing.campaigns (id, tenant_id, workspace_id, name, attribution_statement, created_by)
  VALUES ('a0000000-0000-0000-0000-0000000008aa', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
          'Road works', 'Published by the Ministry of Information', '11111111-0000-0000-0000-000000000001')$$, 'a publishing operator creates a campaign');
SELECT test.ok((SELECT created_by = '11111111-0000-0000-0000-0000000008b0' FROM publishing.campaigns WHERE id = 'a0000000-0000-0000-0000-0000000008aa'),
  'recorded as created by the caller, whatever was sent');
SELECT test.fails($$UPDATE publishing.campaigns SET attribution_statement = 'Someone else' WHERE id = 'a0000000-0000-0000-0000-0000000008aa'$$,
  '42501', 'a campaign never changes');
SELECT test.fails($$INSERT INTO publishing.campaigns (tenant_id, workspace_id, name, attribution_statement, paid_advertising, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'Paid', 'By the Ministry', true, '11111111-0000-0000-0000-0000000008b0')$$,
  '23514', 'paid advertising needs a sponsor disclosure');

-- ---------------------------------------------------------------- the worker: retry, ambiguity, reconciliation (F-011)
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT job_id = 'a0000000-0000-0000-0000-0000000008d1' FROM publishing.next_job()), 'the worker takes the oldest job due');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL);
SELECT test.fails($$UPDATE publishing.jobs SET status = 'started' WHERE id = 'a0000000-0000-0000-0000-0000000008d1'$$,
  '42501', 'the worker too moves a job only through its functions');
SELECT test.ok((SELECT attempt_no = 1 AND reason IS NULL FROM publishing.start_attempt('a0000000-0000-0000-0000-0000000008d1')), 'attempt 1 starts');
SELECT test.fails($$SELECT * FROM publishing.start_attempt('a0000000-0000-0000-0000-0000000008d1')$$, '23514', 'a started job does not start again');
SELECT test.fails($$SELECT publishing.finish_attempt('a0000000-0000-0000-0000-0000000008d1', 'succeeded', NULL, NULL, NULL, NULL, NULL)$$,
  '23514', 'success needs the platform''s post id');
SELECT test.ok(publishing.finish_attempt('a0000000-0000-0000-0000-0000000008d1', 'failed', 'publishing.platform_unavailable', 'HTTP 503', true, NULL, NULL) = 'queued',
  'a failure the platform says may be retried queues the job again');
SELECT test.ok((SELECT status = 'queued' AND next_attempt_at > now() AND last_error = 'publishing.platform_unavailable'
                  FROM publishing.jobs WHERE id = 'a0000000-0000-0000-0000-0000000008d1'), 'with a backoff before the next attempt');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT job_id = 'a0000000-0000-0000-0000-0000000008d3' FROM publishing.next_job()), 'a job in backoff is not taken; the next due one is');
-- Time passes (the owner moves the backoff, as only the worker's functions otherwise may).
RESET ROLE;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true);
SELECT set_config('thyron.publishing_job', 'a0000000-0000-0000-0000-0000000008d1', true);
UPDATE publishing.jobs SET next_attempt_at = now() - interval '1 second' WHERE id = 'a0000000-0000-0000-0000-0000000008d1';
SELECT set_config('thyron.publishing_job', '', true);
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL);
SELECT test.ok((SELECT attempt_no = 2 FROM publishing.start_attempt('a0000000-0000-0000-0000-0000000008d1')), 'attempt 2 starts');
SELECT test.ok(publishing.finish_attempt('a0000000-0000-0000-0000-0000000008d1', 'ambiguous', 'publishing.timeout', 'no answer after sending', NULL, NULL, NULL) = 'ambiguous',
  'a timeout after sending is ambiguous');
SELECT test.fails($$SELECT * FROM publishing.start_attempt('a0000000-0000-0000-0000-0000000008d1')$$,
  '23514', 'an ambiguous job is never retried blindly');
SELECT test.ok(publishing.reconcile('a0000000-0000-0000-0000-0000000008d1', 'unknown', NULL, NULL, 'lookup timed out') = 'ambiguous',
  'an unknown answer leaves it ambiguous, to ask again later');
SELECT test.ok(publishing.reconcile('a0000000-0000-0000-0000-0000000008d1', 'not_found', NULL, NULL, 'no post with this key') = 'queued',
  'only a reconciliation that finds no post queues it again');
SELECT test.ok((SELECT attempt_no = 3 FROM publishing.start_attempt('a0000000-0000-0000-0000-0000000008d1')), 'attempt 3 starts');
SELECT test.ok(publishing.finish_attempt('a0000000-0000-0000-0000-0000000008d1', 'succeeded', NULL, NULL, NULL, 'post-1001', 'https://social.example/p/1001') = 'completed',
  'the platform confirms the publication');
SELECT test.ok((SELECT j.status = 'completed' AND r.external_post_id = 'post-1001' AND r.takedown_status = 'none'
                  FROM publishing.jobs j JOIN publishing.receipts r ON r.job_id = j.id WHERE j.id = 'a0000000-0000-0000-0000-0000000008d1'),
  'a receipt records the platform result (F-011)');
SELECT test.ok((SELECT status = 'published' FROM content.assets WHERE id = 'a0000000-0000-0000-0000-0000000008e1'), 'the item is published');
SELECT test.ok((SELECT array_agg(outcome ORDER BY attempt_no) = '{failed,ambiguous,succeeded}' FROM publishing.attempts
                 WHERE job_id = 'a0000000-0000-0000-0000-0000000008d1'), 'every attempt is kept');
SELECT test.ok((SELECT array_agg(result ORDER BY checked_at, result DESC) = '{unknown,not_found}' FROM publishing.reconciliations
                 WHERE job_id = 'a0000000-0000-0000-0000-0000000008d1'), 'every reconciliation is kept');
SELECT test.fails($$SELECT publishing.finish_attempt('a0000000-0000-0000-0000-0000000008d1', 'succeeded', NULL, NULL, NULL, 'post-1002', NULL)$$,
  '23514', 'a completed job records no second publication');
SELECT test.fails($$UPDATE publishing.reconciliations SET result = 'found' WHERE job_id = 'a0000000-0000-0000-0000-0000000008d1'$$,
  '42501', 'reconciliations are append-only');

-- A failure the platform says is final.
SELECT test.ok((SELECT attempt_no = 1 FROM publishing.start_attempt('a0000000-0000-0000-0000-0000000008d4')), 'another job starts');
SELECT test.ok(publishing.finish_attempt('a0000000-0000-0000-0000-0000000008d4', 'failed', 'publishing.content_rejected', 'too long for the platform', false, NULL, NULL) = 'failed',
  'a failure that may not be retried fails the job');

-- ---------------------------------------------------------------- rate limits and the kill switch
RESET ROLE;
INSERT INTO global.platform_rate_limits (platform_id, scope, operation, window_seconds, max_requests, source)
SELECT platform_id, 'per_account', 'publish', 3600, 4, 'Test limit: 4 posts an hour' FROM accounts.social_accounts WHERE id = 'a0000000-0000-0000-0000-00000000ac01';
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(NOT EXISTS (SELECT 1 FROM publishing.next_job()), 'at the platform''s limit (4 attempts in the hour) no job of the account is taken');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL);
SELECT test.ok((SELECT attempt_no IS NULL AND reason = 'publishing.rate_limited' FROM publishing.start_attempt('a0000000-0000-0000-0000-0000000008d3')),
  'nor started: it waits');
RESET ROLE;
DELETE FROM global.platform_rate_limits WHERE source = 'Test limit: 4 posts an hour';
UPDATE accounts.social_accounts SET publishing_limits = '{"posts_per_day": 4}' WHERE id = 'a0000000-0000-0000-0000-00000000ac01';
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(NOT EXISTS (SELECT 1 FROM publishing.next_job()), 'the customer''s own posts_per_day is respected too');
RESET ROLE;
UPDATE accounts.social_accounts SET publishing_limits = '{}', publishing_suspended = true WHERE id = 'a0000000-0000-0000-0000-00000000ac01';
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(NOT EXISTS (SELECT 1 FROM publishing.next_job()), 'a suspended account''s jobs are not taken');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL);
SELECT test.ok((SELECT attempt_no IS NULL AND reason = 'publishing.held' FROM publishing.start_attempt('a0000000-0000-0000-0000-0000000008d3')),
  'the kill switch holds the job');
SELECT test.ok((SELECT status = 'queued' FROM publishing.jobs WHERE id = 'a0000000-0000-0000-0000-0000000008d3'), 'held, not failed or deleted');
RESET ROLE;
UPDATE accounts.social_accounts SET publishing_suspended = false WHERE id = 'a0000000-0000-0000-0000-00000000ac01';

-- ---------------------------------------------------------------- the gate is checked again at the start
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
INSERT INTO editorial.corrections (tenant_id, workspace_id, asset_id, reason, public_notice)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000008e1',
        'Wrong day', 'Corrected: the bridge is closed on Sunday.');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL);
SELECT test.ok((SELECT attempt_no IS NULL AND reason = 'publishing.not_approved_item' FROM publishing.start_attempt('a0000000-0000-0000-0000-0000000008d3')),
  'content under correction is not published, even from a job queued before');
SELECT test.ok((SELECT status = 'failed' AND last_error = 'publishing.not_approved_item' FROM publishing.jobs WHERE id = 'a0000000-0000-0000-0000-0000000008d3'),
  'the job fails with the reason');

-- ---------------------------------------------------------------- cancelling
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$UPDATE publishing.jobs SET status = 'cancelled' WHERE id = 'a0000000-0000-0000-0000-0000000008d2'$$,
  '42501', 'a content creator cannot cancel publishing');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.fails($$UPDATE publishing.jobs SET status = 'cancelled' WHERE id = 'a0000000-0000-0000-0000-0000000008d1'$$,
  '23514', 'a completed job cannot be cancelled');
SELECT test.succeeds($$UPDATE publishing.jobs SET status = 'cancelled' WHERE id = 'a0000000-0000-0000-0000-0000000008d2'$$,
  'an editorial manager cancels a scheduled job');
SELECT test.ok((SELECT cancelled_by = '11111111-0000-0000-0000-000000000002' AND cancelled_at IS NOT NULL FROM publishing.jobs
                 WHERE id = 'a0000000-0000-0000-0000-0000000008d2'), 'with who and when');

-- ---------------------------------------------------------------- withdrawal takes the post down
SELECT test.succeeds($$INSERT INTO editorial.withdrawals (tenant_id, workspace_id, asset_id, reason, public_notice)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000008e1',
          'The closure was cancelled', 'Withdrawn: the bridge stays open.')$$, 'the editorial manager withdraws the published item');
SELECT test.ok((SELECT takedown_status = 'pending' FROM publishing.receipts WHERE job_id = 'a0000000-0000-0000-0000-0000000008d1'),
  'its live post is to be taken down');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) = 1 FROM publishing.next_takedown()), 'the worker finds the takedown');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL);
SELECT test.succeeds($$SELECT publishing.record_takedown((SELECT id FROM publishing.receipts WHERE job_id = 'a0000000-0000-0000-0000-0000000008d1'), 'removed', NULL)$$,
  'the platform removed the post');
SELECT test.ok((SELECT takedown_status = 'removed' AND withdrawn_at IS NOT NULL FROM publishing.receipts WHERE job_id = 'a0000000-0000-0000-0000-0000000008d1'),
  'the receipt records when it was taken down');
SELECT test.fails($$SELECT publishing.record_takedown((SELECT id FROM publishing.receipts WHERE job_id = 'a0000000-0000-0000-0000-0000000008d1'), 'removed', NULL)$$,
  '23514', 'a takedown is recorded once');
RESET ROLE;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true);
SELECT set_config('thyron.publishing_job', 'a0000000-0000-0000-0000-0000000008d1', true);
SELECT test.fails($$UPDATE publishing.receipts SET external_post_id = 'post-9999' WHERE job_id = 'a0000000-0000-0000-0000-0000000008d1'$$,
  '23514', 'a receipt''s platform result never changes, even for the owner');
SELECT set_config('thyron.publishing_job', '', true);
SELECT test.fails($$DELETE FROM publishing.jobs WHERE id = 'a0000000-0000-0000-0000-0000000008d2'$$, '42501', 'jobs are never deleted');

-- ---------------------------------------------------------------- isolation
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM publishing.jobs) + (SELECT count(*) FROM publishing.attempts) + (SELECT count(*) FROM publishing.receipts)
             + (SELECT count(*) FROM publishing.reconciliations) = 0, 'another tenant sees none of it');
SELECT test.as_actor('thyron_worker', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', NULL);
SELECT test.fails($$SELECT * FROM publishing.start_attempt('a0000000-0000-0000-0000-0000000008d4')$$,
  '23514', 'the worker acts on a job only in its own tenant''s context');
ROLLBACK;
