-- Acceptance S-004, F-005, F-006: approval of the exact version, two-person rule,
-- verified accounts, licensed module, idempotency, kill switch, immutable versions.
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email) VALUES ('11111111-0000-0000-0000-0000000002b0', 'idp|pub-02', 'pub02@a.test');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code)
  VALUES ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000002b0', 'a0000000-0000-0000-0000-00000000a001', 'publishing_operator');
-- The author asks for a review of the latest version (migration 0018: a decision answers an open request).
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
                     '11111111-0000-0000-0000-000000000001');
INSERT INTO editorial.review_requests (id, tenant_id, workspace_id, version_id)
VALUES ('a0000000-0000-0000-0000-0000000ee001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'a0000000-0000-0000-0000-00000000c102');
RESET ROLE;   -- the two-person rule holds for everyone, not only for the application
SELECT test.fails($$INSERT INTO editorial.approvals (tenant_id, workspace_id, version_id, version_sha256, reviewer_id, decision)
  SELECT tenant_id, workspace_id, id, content_sha256, '11111111-0000-0000-0000-000000000001', 'approved'
    FROM content.versions WHERE id = 'a0000000-0000-0000-0000-00000000c102'$$,
  '42501', 'the author cannot approve their own version');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
                     '11111111-0000-0000-0000-000000000002');
SELECT test.fails($$INSERT INTO editorial.approvals (tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
          'a0000000-0000-0000-0000-00000000c102', repeat('a', 64), 'approved', 'a0000000-0000-0000-0000-0000000ee001')$$,
  '23514', 'an approval must carry the hash of the exact version text');
SELECT test.succeeds($$INSERT INTO editorial.approvals (id, tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
  SELECT 'a0000000-0000-0000-0000-0000000a0001', tenant_id, workspace_id, id, content_sha256, 'approved', 'a0000000-0000-0000-0000-0000000ee001'
    FROM content.versions WHERE id = 'a0000000-0000-0000-0000-00000000c102'$$,
  'a second person approves version 2');
SELECT test.fails($$UPDATE content.versions SET body = 'changed after approval' WHERE id = 'a0000000-0000-0000-0000-00000000c102'$$,
  '42501', 'an approved version cannot be edited');
SELECT test.fails($$UPDATE editorial.approvals SET decision = 'rejected' WHERE id = 'a0000000-0000-0000-0000-0000000a0001'$$,
  '42501', 'an approval cannot be changed');
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000c102',
          'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000a0001', 'job-by-editor', '11111111-0000-0000-0000-000000000002')$$,
  '42501', 'an editorial manager approves but does not queue publishing (publishing.create, migration 0019)');
-- A publishing operator queues the jobs.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
                     '11111111-0000-0000-0000-0000000002b0');
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000c101',
          'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000a0001', 'job-v0002', '11111111-0000-0000-0000-000000000002')$$,
  '42501', 'the approval of version 2 cannot publish version 1');
SELECT test.succeeds($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000c102',
          'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000a0001', 'job-0001', '11111111-0000-0000-0000-000000000002')$$,
  'an approved version publishes to a verified, connected account');
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000c102',
          'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000a0001', 'job-0001', '11111111-0000-0000-0000-000000000002')$$,
  '23505', 'a retried request with the same idempotency key cannot publish twice');
-- Platform events, simulated as the owner (the application cannot set these, migration 0016).
RESET ROLE;
UPDATE accounts.social_accounts SET connection_status = 'expired' WHERE id = 'a0000000-0000-0000-0000-00000000ac01';
SET LOCAL ROLE thyron_app;
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000c102',
          'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000a0001', 'job-0002', '11111111-0000-0000-0000-000000000002')$$,
  '23514', 'an account whose token expired cannot publish');
RESET ROLE;
UPDATE accounts.social_accounts SET publishing_suspended = true WHERE id = 'a0000000-0000-0000-0000-00000000ac01';
SET LOCAL ROLE thyron_app;
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000c102',
          'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000a0001', 'job-0003', '11111111-0000-0000-0000-000000000002')$$,
  '42501', 'the emergency kill switch stops publishing');
RESET ROLE;   -- the CHECK holds for everyone, not only for the application
SELECT test.fails($$INSERT INTO accounts.authorisations (tenant_id, workspace_id, account_id, token_reference, scopes)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000ac01',
          'EAABwzLixnjYBO1234rawtoken', '{publish}')$$,
  '23514', 'a raw token cannot be stored; only a vault reference');
SELECT test.fails($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, body, language, ai_generated)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000c001',
          3, 'Drafted by an agent', 'en', true)$$,
  '23514', 'AI-generated content must carry a disclosure label');
SET LOCAL ROLE thyron_app;
SELECT test.fails($$INSERT INTO publishing.campaigns (tenant_id, workspace_id, name, attribution_statement, paid_advertising, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'Flood safety',
          'Paid for by the Ministry of Information', true, '11111111-0000-0000-0000-000000000002')$$,
  '23514', 'paid advertising needs a sponsor disclosure');
ROLLBACK;

-- No AI agent can ever be given publishing rights.
BEGIN;
SELECT test.fails($$UPDATE global.ai_agents SET may_publish = true WHERE code = 'executive_supervisor'$$,
  '23514', 'no AI agent may publish, even if an administrator tries');
ROLLBACK;

-- Tenant B holds no comms_ops entitlement.
BEGIN;
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, body, language, created_by)
VALUES ('b0000000-0000-0000-0000-00000000c101', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001',
        'b0000000-0000-0000-0000-00000000c001', 1, 'Quarterly statement', 'en', '22222222-0000-0000-0000-000000000001');
INSERT INTO identity.users (id, external_identity_id, email) VALUES ('22222222-0000-0000-0000-000000000002', 'idp|b-rev', 'rev@b.test');
INSERT INTO editorial.approvals (id, tenant_id, workspace_id, version_id, version_sha256, reviewer_id, decision)
SELECT 'b0000000-0000-0000-0000-0000000a0001', tenant_id, workspace_id, id, content_sha256, '22222222-0000-0000-0000-000000000002', 'approved'
  FROM content.versions WHERE id = 'b0000000-0000-0000-0000-00000000c101';
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code)
  VALUES ('b0000000-0000-0000-0000-000000000000', '22222222-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-00000000b001', 'publishing_operator');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001',
                     '22222222-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, created_by)
  VALUES ('b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', 'b0000000-0000-0000-0000-00000000c101',
          'b0000000-0000-0000-0000-00000000bc01', 'b0000000-0000-0000-0000-0000000a0001', 'b-job-0001', '22222222-0000-0000-0000-000000000001')$$,
  '42501', 'an unlicensed module is refused by the database, not only the interface');
ROLLBACK;
