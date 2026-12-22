-- Milestone M7 (migration 0018): editorial governance. F-009 (approved version
-- recorded), S-004 (no unapproved publication), the status lifecycle, review
-- requests, decisions by authority on the exact text, corrections and
-- withdrawals.
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000007b0', 'idp|publisher', 'publisher@a.test', 'Publisher A');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000007b0', 'a0000000-0000-0000-0000-00000000a001', 'publishing_operator');

-- ---------------------------------------------------------------- a draft and its review
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id)
SELECT 'a0000000-0000-0000-0000-0000000007e1', tenant_id, workspace_id, 'press_release', responsible_organisation_id
  FROM content.assets WHERE id = 'a0000000-0000-0000-0000-00000000c001';
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language)
VALUES ('a0000000-0000-0000-0000-0000000007f1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'a0000000-0000-0000-0000-0000000007e1', 1, 'Water notice', 'Boil water in the north district until Friday.', 'en');
INSERT INTO content.sources (tenant_id, workspace_id, version_id, source_url, source_title)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007f1',
        'https://water.example/notice', 'Water authority notice');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000007b0');
SELECT test.fails($$INSERT INTO editorial.review_requests (tenant_id, workspace_id, version_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007f1')$$,
  '42501', 'a publishing operator cannot ask for a review (no content role)');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.succeeds($$INSERT INTO editorial.review_requests (id, tenant_id, workspace_id, version_id, note)
  VALUES ('a0000000-0000-0000-0000-0000000007a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
          'a0000000-0000-0000-0000-0000000007f1', 'Please check the dates')$$,
  'the author asks for a review of the latest version');
SELECT test.ok((SELECT status = 'in_review' FROM content.assets WHERE id = 'a0000000-0000-0000-0000-0000000007e1'), 'the item is in review');
SELECT test.ok((SELECT requested_by = '11111111-0000-0000-0000-000000000001' AND asset_id = 'a0000000-0000-0000-0000-0000000007e1'
                  FROM editorial.review_requests WHERE id = 'a0000000-0000-0000-0000-0000000007a1'), 'the database records the requester and the item');
SELECT test.ok((SELECT count(*) = 1 FROM content.status_history WHERE asset_id = 'a0000000-0000-0000-0000-0000000007e1'
                   AND from_status = 'draft' AND to_status = 'in_review' AND changed_by = '11111111-0000-0000-0000-000000000001'),
  'the change of status is in the history, with who made it');
SELECT test.fails($$INSERT INTO editorial.review_requests (tenant_id, workspace_id, version_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007f1')$$,
  '23514', 'one open review at a time');
SELECT test.fails($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, body, language)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007e1', 2, 'Changed in review', 'en')$$,
  '23514', 'no version is added while the item is in review');
SELECT test.fails($$INSERT INTO editorial.approvals (tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
  SELECT tenant_id, workspace_id, id, content_sha256, 'approved', 'a0000000-0000-0000-0000-0000000007a1'
    FROM content.versions WHERE id = 'a0000000-0000-0000-0000-0000000007f1'$$,
  '42501', 'a content creator does not hold approval.decide');
SELECT test.fails($$UPDATE editorial.review_requests SET status = 'decided' WHERE id = 'a0000000-0000-0000-0000-0000000007a1'$$,
  '42501', 'a review request is decided only by a decision');
SELECT test.fails($$UPDATE content.assets SET status = 'approved' WHERE id = 'a0000000-0000-0000-0000-0000000007e1'$$,
  '42501', 'the application cannot write a status');

-- ---------------------------------------------------------------- decisions
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.fails($$INSERT INTO editorial.approvals (tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
  SELECT tenant_id, workspace_id, id, content_sha256, 'approved', 'a0000000-0000-0000-0000-0000000007a1'
    FROM content.versions WHERE id = 'a0000000-0000-0000-0000-0000000007f1'$$,
  '23514', 'an approval waits until every source is verified');
SELECT test.fails($$INSERT INTO editorial.approvals (tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
  SELECT tenant_id, workspace_id, id, content_sha256, 'rejected', 'a0000000-0000-0000-0000-0000000007a1'
    FROM content.versions WHERE id = 'a0000000-0000-0000-0000-0000000007f1'$$,
  '23514', 'a rejection says why');
SELECT test.fails($$INSERT INTO editorial.approvals (tenant_id, workspace_id, version_id, version_sha256, reviewer_id, decision, review_request_id)
  SELECT tenant_id, workspace_id, id, content_sha256, '11111111-0000-0000-0000-000000000002', 'approved', 'a0000000-0000-0000-0000-0000000007a1'
    FROM content.versions WHERE id = 'a0000000-0000-0000-0000-0000000007f1'$$,
  '42501', 'the application cannot name the reviewer; the database takes the caller');
SELECT test.succeeds($$INSERT INTO editorial.approvals (tenant_id, workspace_id, version_id, version_sha256, decision, reviewer_comment, review_request_id)
  SELECT tenant_id, workspace_id, id, content_sha256, 'changes_requested', 'Give the end date and the source', 'a0000000-0000-0000-0000-0000000007a1'
    FROM content.versions WHERE id = 'a0000000-0000-0000-0000-0000000007f1'$$,
  'the editorial manager asks for changes, with a reason');
SELECT test.ok((SELECT status = 'draft' FROM content.assets WHERE id = 'a0000000-0000-0000-0000-0000000007e1'), 'asking for changes returns the item to draft');
SELECT test.ok((SELECT status = 'decided' AND decided_at IS NOT NULL FROM editorial.review_requests WHERE id = 'a0000000-0000-0000-0000-0000000007a1'),
  'the request is decided');
SELECT test.ok((SELECT reviewer_id = '11111111-0000-0000-0000-000000000002' FROM editorial.approvals WHERE review_request_id = 'a0000000-0000-0000-0000-0000000007a1'),
  'the decision records the reviewer');
SELECT test.fails($$INSERT INTO editorial.approvals (tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
  SELECT tenant_id, workspace_id, id, content_sha256, 'rejected', 'a0000000-0000-0000-0000-0000000007a1'
    FROM content.versions WHERE id = 'a0000000-0000-0000-0000-0000000007f1'$$,
  '23514', 'a decided request takes no second decision');

-- The author revises; the review is asked for on the new version only.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language)
VALUES ('a0000000-0000-0000-0000-0000000007f2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'a0000000-0000-0000-0000-0000000007e1', 2, 'Water notice', 'Boil water in the north district until Friday 18:00.', 'en');
INSERT INTO content.sources (tenant_id, workspace_id, version_id, source_url, source_title)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007f2',
        'https://water.example/notice', 'Water authority notice');
SELECT test.fails($$INSERT INTO editorial.review_requests (tenant_id, workspace_id, version_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007f1')$$,
  '23514', 'a review is asked for on the latest version only');
INSERT INTO editorial.review_requests (id, tenant_id, workspace_id, version_id)
VALUES ('a0000000-0000-0000-0000-0000000007a2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'a0000000-0000-0000-0000-0000000007f2');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
UPDATE content.sources SET verification_status = 'verified', verification_note = 'Matches the authority notice'
 WHERE version_id = 'a0000000-0000-0000-0000-0000000007f2';
SELECT test.fails($$INSERT INTO editorial.approvals (tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
  SELECT tenant_id, workspace_id, id, content_sha256, 'approved', 'a0000000-0000-0000-0000-0000000007a2'
    FROM content.versions WHERE id = 'a0000000-0000-0000-0000-0000000007f1'$$,
  '23514', 'a decision answers the request of its own version');
SELECT test.fails($$INSERT INTO editorial.approvals (tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007f2',
          repeat('b', 64), 'approved', 'a0000000-0000-0000-0000-0000000007a2')$$,
  '23514', 'an approval binds the exact text (SHA-256)');
SELECT test.succeeds($$INSERT INTO editorial.approvals (id, tenant_id, workspace_id, version_id, version_sha256, decision, reviewer_comment, review_request_id)
  SELECT 'a0000000-0000-0000-0000-0000000007c1', tenant_id, workspace_id, id, content_sha256, 'approved', 'Sources and disclosures checked', 'a0000000-0000-0000-0000-0000000007a2'
    FROM content.versions WHERE id = 'a0000000-0000-0000-0000-0000000007f2'$$,
  'the editorial manager approves version 2 (F-009)');
SELECT test.ok((SELECT status = 'approved' FROM content.assets WHERE id = 'a0000000-0000-0000-0000-0000000007e1'), 'the item is approved');
SELECT test.fails($$UPDATE content.sources SET verification_status = 'disputed' WHERE version_id = 'a0000000-0000-0000-0000-0000000007f2'$$,
  '23514', 'an approval stands on its sources: they are frozen once approved');
SELECT test.fails($$INSERT INTO content.sources (tenant_id, workspace_id, version_id, source_url)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007f2', 'https://late.example/')$$,
  '23514', 'no source is added to approved content');

-- ---------------------------------------------------------------- publishing gate
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000007b0');
SELECT test.succeeds($$INSERT INTO publishing.jobs (id, tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, created_by)
  VALUES ('a0000000-0000-0000-0000-0000000007d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
          'a0000000-0000-0000-0000-0000000007f2', 'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000007c1', 'm7-job-1',
          '11111111-0000-0000-0000-0000000007b0')$$,
  'the approved latest version is queued for publishing');
RESET ROLE;
SELECT test.fails($$UPDATE content.assets SET status = 'published' WHERE id = 'a0000000-0000-0000-0000-0000000007e1'$$,
  '42501', 'even the owner changes a status only through the workflow, so the history is whole');
SELECT test.fails($$UPDATE content.status_history SET reason = 'rewritten' WHERE asset_id = 'a0000000-0000-0000-0000-0000000007e1'$$,
  '42501', 'the status history is append-only');

-- ---------------------------------------------------------------- correction
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000007b0');
SELECT test.fails($$INSERT INTO editorial.corrections (tenant_id, workspace_id, asset_id, reason, public_notice)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007e1',
          'The end time is wrong', 'Corrected: the notice ends on Friday at 12:00.')$$,
  '42501', 'a publishing operator cannot open a correction');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO editorial.corrections (tenant_id, workspace_id, asset_id, reason, public_notice)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007e1', 'x', 'y')$$,
  '23514', 'a correction gives a reason and a public notice');
SELECT test.succeeds($$INSERT INTO editorial.corrections (id, tenant_id, workspace_id, asset_id, reason, public_notice)
  VALUES ('a0000000-0000-0000-0000-0000000007b1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007e1',
          'The end time is wrong', 'Corrected: the notice ends on Friday at 12:00.')$$,
  'the author opens a correction of approved content');
SELECT test.ok((SELECT status = 'draft' FROM content.assets WHERE id = 'a0000000-0000-0000-0000-0000000007e1'), 'a correction reopens the item as a draft');
SELECT test.ok((SELECT from_status = 'approved' AND opened_by = '11111111-0000-0000-0000-000000000001' FROM editorial.corrections
                 WHERE id = 'a0000000-0000-0000-0000-0000000007b1'), 'the correction records what it reopened and who opened it');
SELECT test.fails($$INSERT INTO editorial.corrections (tenant_id, workspace_id, asset_id, reason, public_notice)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007e1',
          'Another correction', 'Another public notice')$$,
  '23514', 'a draft is not corrected; it is edited');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000007b0');
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007f2',
          'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000007c1', 'm7-job-2', '11111111-0000-0000-0000-0000000007b0')$$,
  '23514', 'content under correction cannot be published on its earlier approval');
SELECT test.fails($$UPDATE editorial.corrections SET status = 'closed' WHERE id = 'a0000000-0000-0000-0000-0000000007b1'$$,
  '42501', 'a correction is closed only by the next approval');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language)
VALUES ('a0000000-0000-0000-0000-0000000007f3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'a0000000-0000-0000-0000-0000000007e1', 3, 'Water notice', 'Boil water in the north district until Friday 12:00.', 'en');
INSERT INTO editorial.review_requests (id, tenant_id, workspace_id, version_id)
VALUES ('a0000000-0000-0000-0000-0000000007a3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'a0000000-0000-0000-0000-0000000007f3');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
INSERT INTO editorial.approvals (id, tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
SELECT 'a0000000-0000-0000-0000-0000000007c3', tenant_id, workspace_id, id, content_sha256, 'approved', 'a0000000-0000-0000-0000-0000000007a3'
  FROM content.versions WHERE id = 'a0000000-0000-0000-0000-0000000007f3';
SELECT test.ok((SELECT status = 'closed' AND closed_approval_id = 'a0000000-0000-0000-0000-0000000007c3' FROM editorial.corrections
                 WHERE id = 'a0000000-0000-0000-0000-0000000007b1'), 'the next approval closes the correction');
SELECT test.ok((SELECT status = 'approved' FROM content.assets WHERE id = 'a0000000-0000-0000-0000-0000000007e1'), 'the corrected item is approved again');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000007b0');
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007f2',
          'a0000000-0000-0000-0000-00000000ac01', 'a0000000-0000-0000-0000-0000000007c1', 'm7-job-3', '11111111-0000-0000-0000-0000000007b0')$$,
  '23514', 'a superseded version cannot be published, even with its own approval');

-- ---------------------------------------------------------------- withdrawal
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO editorial.withdrawals (tenant_id, workspace_id, asset_id, reason, public_notice)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007e1',
          'The notice was lifted', 'Withdrawn: the boil-water notice has ended.')$$,
  '42501', 'a content creator cannot withdraw content');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.succeeds($$INSERT INTO editorial.withdrawals (id, tenant_id, workspace_id, asset_id, reason, public_notice)
  VALUES ('a0000000-0000-0000-0000-0000000007d9', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007e1',
          'The notice was lifted', 'Withdrawn: the boil-water notice has ended.')$$,
  'the editorial manager withdraws the item');
SELECT test.ok((SELECT status = 'withdrawn' FROM content.assets WHERE id = 'a0000000-0000-0000-0000-0000000007e1'), 'the item is withdrawn');
SELECT test.ok((SELECT status = 'cancelled' FROM publishing.jobs WHERE id = 'a0000000-0000-0000-0000-0000000007d1'), 'its queued publishing job is cancelled');
SELECT test.ok((SELECT jobs_cancelled = 1 AND from_status = 'approved' AND withdrawn_by = '11111111-0000-0000-0000-000000000002'
                  FROM editorial.withdrawals WHERE id = 'a0000000-0000-0000-0000-0000000007d9'), 'the withdrawal records what it stopped and who withdrew');
SELECT test.fails($$INSERT INTO editorial.withdrawals (tenant_id, workspace_id, asset_id, reason, public_notice)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007e1',
          'Again, withdrawn', 'Withdrawn twice')$$,
  '23514', 'a withdrawal is final');
SELECT test.fails($$UPDATE editorial.withdrawals SET reason = 'changed reason' WHERE id = 'a0000000-0000-0000-0000-0000000007d9'$$,
  '42501', 'a withdrawal record never changes');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, body, language)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007e1', 4, 'After withdrawal', 'en')$$,
  '23514', 'withdrawn content takes no new version');
SELECT test.ok((SELECT content.archive_item('a0000000-0000-0000-0000-0000000007e1', 'Notice period over') = 'withdrawn'), 'withdrawn content is archived');
SELECT test.fails($$SELECT content.archive_item('a0000000-0000-0000-0000-0000000007e1', 'Archive again')$$,
  '23514', 'archiving is final');
SELECT test.ok((SELECT array_agg(to_status ORDER BY id) = '{in_review,draft,in_review,approved,draft,in_review,approved,withdrawn,archived}'
                  FROM content.status_history WHERE asset_id = 'a0000000-0000-0000-0000-0000000007e1'), 'the history shows the whole life of the item');

-- ---------------------------------------------------------------- cancelling a review; archiving a draft
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id)
SELECT 'a0000000-0000-0000-0000-0000000007e2', tenant_id, workspace_id, 'public_statement', responsible_organisation_id
  FROM content.assets WHERE id = 'a0000000-0000-0000-0000-00000000c001';
SELECT test.fails($$INSERT INTO editorial.withdrawals (tenant_id, workspace_id, asset_id, reason, public_notice)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000007e2', 'Never published', 'Nothing to notice')$$,
  '42501', 'a content creator cannot withdraw (and a draft is archived, not withdrawn)');
SELECT test.fails($$INSERT INTO editorial.review_requests (tenant_id, workspace_id, version_id)
  SELECT tenant_id, workspace_id, 'a0000000-0000-0000-0000-0000000007f3' FROM content.assets WHERE id = 'a0000000-0000-0000-0000-0000000007e2'$$,
  '23514', 'a review cannot be asked for on withdrawn or archived content');
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, body, language)
VALUES ('a0000000-0000-0000-0000-0000000007f4', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'a0000000-0000-0000-0000-0000000007e2', 1, 'A short statement.', 'en');
INSERT INTO editorial.review_requests (id, tenant_id, workspace_id, version_id)
VALUES ('a0000000-0000-0000-0000-0000000007a4', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'a0000000-0000-0000-0000-0000000007f4');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000007b0');
SELECT test.fails($$UPDATE editorial.review_requests SET status = 'cancelled' WHERE id = 'a0000000-0000-0000-0000-0000000007a4'$$,
  '42501', 'only the requester or a workspace manager cancels a review');
SELECT test.fails($$SELECT content.archive_item('a0000000-0000-0000-0000-0000000007e2', 'Not needed any more')$$,
  '42501', 'a publishing operator cannot archive content');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$SELECT content.archive_item('a0000000-0000-0000-0000-0000000007e2', 'Not needed any more')$$,
  '23514', 'an item in review is not archived; the review is cancelled first');
SELECT test.succeeds($$UPDATE editorial.review_requests SET status = 'cancelled' WHERE id = 'a0000000-0000-0000-0000-0000000007a4'$$,
  'the requester cancels the review');
SELECT test.ok((SELECT r.cancelled_by = '11111111-0000-0000-0000-000000000001' AND a.status = 'draft'
                  FROM editorial.review_requests r JOIN content.assets a ON a.id = r.asset_id WHERE r.id = 'a0000000-0000-0000-0000-0000000007a4'),
  'cancelling records who cancelled and returns the item to draft');
SELECT test.fails($$UPDATE editorial.review_requests SET status = 'open' WHERE id = 'a0000000-0000-0000-0000-0000000007a4'$$,
  '23514', 'a cancelled review stays cancelled');
SELECT test.fails($$SELECT content.archive_item('a0000000-0000-0000-0000-0000000007e2', 'no')$$,
  '23514', 'archiving needs a reason');
SELECT test.ok((SELECT content.archive_item('a0000000-0000-0000-0000-0000000007e2', 'Not needed any more') = 'draft'), 'an unneeded draft is archived');

-- ---------------------------------------------------------------- isolation
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM editorial.withdrawals) + (SELECT count(*) FROM editorial.corrections)
             + (SELECT count(*) FROM content.status_history) + (SELECT count(*) FROM editorial.review_requests) = 0,
  'another tenant sees none of these records');
SELECT test.fails($$INSERT INTO editorial.review_requests (tenant_id, workspace_id, version_id)
  VALUES ('b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', 'b0000000-0000-0000-0000-00000000c101')$$,
  '23514', 'a version of another tenant cannot be put up for review');
ROLLBACK;
