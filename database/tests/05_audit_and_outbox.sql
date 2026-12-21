-- Acceptance S-007, F-009: tamper-evident audit log; outbox delivery rights.
BEGIN;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
                     '11111111-0000-0000-0000-000000000002');
INSERT INTO compliance.audit_events (tenant_id, workspace_id, actor_type, actor_id, action, object_type, object_id, outcome, seq, chain_id, prev_hash, row_hash)
SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'user', '11111111-0000-0000-0000-000000000002',
       act, 'content_version', 'a0000000-0000-0000-0000-00000000c101', 'success', 0, gen_random_uuid(), '', ''
  FROM unnest(ARRAY['content.version.created', 'content.version.approved', 'publishing.job.queued']) AS act;
SELECT test.fails($$SELECT count(*) FROM compliance.audit_events$$, '42501', 'the application cannot read the audit log');
SELECT test.fails($$UPDATE compliance.audit_events SET outcome = 'denied'$$, '42501', 'the application cannot change the audit log');
SELECT test.fails($$INSERT INTO compliance.audit_events (tenant_id, actor_type, action, object_type, outcome, seq, chain_id, prev_hash, row_hash)
  VALUES ('b0000000-0000-0000-0000-000000000000', 'user', 'x.y', 'x', 'success', 0, gen_random_uuid(), '', '')$$,
  '42501', 'the application cannot write audit events for another tenant');
SELECT test.succeeds($$INSERT INTO events.outbox (tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, payload)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'publishing.job.queued',
          'publishing_job', gen_random_uuid(), '{}')$$,
  'a service writes its event to the outbox in the same transaction');
SELECT test.fails($$SELECT count(*) FROM events.outbox$$, '42501', 'services cannot read the outbox');

SELECT test.as_actor('thyron_auditor', 'a0000000-0000-0000-0000-000000000000', NULL, NULL);
SELECT test.ok((SELECT count(*) FROM compliance.audit_events) = 3, 'the auditor reads the tenant chain');
SELECT test.ok((SELECT array_agg(seq ORDER BY seq) FROM compliance.audit_events) = '{1,2,3}', 'the database assigns the sequence');
SELECT test.ok(compliance.verify_audit_chain('a0000000-0000-0000-0000-000000000000') IS NULL, 'the audit chain verifies');
SELECT test.fails($$DELETE FROM compliance.audit_events$$, '42501', 'the auditor cannot delete audit events');

SELECT test.as_actor('thyron_relay', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) FROM events.outbox WHERE published_at IS NULL) = 1, 'the relay sees unpublished events');
SELECT test.succeeds($$UPDATE events.outbox SET published_at = now(), attempts = attempts + 1$$, 'the relay marks events published');
SELECT test.fails($$UPDATE events.outbox SET payload = '{"x":1}'$$, '42501', 'the relay cannot change an event payload');
RESET ROLE;

SELECT test.fails($$TRUNCATE compliance.audit_events$$, '42501', 'the audit log cannot be truncated');
ALTER TABLE compliance.audit_events DISABLE TRIGGER audit_events_append_only;
UPDATE compliance.audit_events SET outcome = 'denied' WHERE seq = 2;
ALTER TABLE compliance.audit_events ENABLE TRIGGER audit_events_append_only;
SELECT test.ok(compliance.verify_audit_chain('a0000000-0000-0000-0000-000000000000') = 2, 'an edited audit row is detected');
ROLLBACK;

BEGIN;
ALTER TABLE compliance.audit_events DISABLE TRIGGER audit_events_append_only;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
INSERT INTO compliance.audit_events (tenant_id, actor_type, action, object_type, outcome, seq, chain_id, prev_hash, row_hash)
SELECT 'a0000000-0000-0000-0000-000000000000', 'system', 'test.event', 'test', 'success', 0, gen_random_uuid(), '', ''
  FROM generate_series(1, 3);
RESET ROLE;
DELETE FROM compliance.audit_events WHERE seq = 3;
SELECT test.ok(compliance.verify_audit_chain('a0000000-0000-0000-0000-000000000000') = -1, 'a row removed from the end of the chain is detected');
ROLLBACK;
