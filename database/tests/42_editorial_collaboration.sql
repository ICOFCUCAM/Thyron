-- M21 workstream C (migrations 0049 and 0050): co-editing through appended
-- CRDT updates and presence, comments and suggestions resolved before
-- review, claims linked to sources, language variants reviewed together,
-- approvals still bound to the exact version after co-editing, the
-- campaign planner, scheduled token refresh, the social inbox and
-- corrections at the platforms.
BEGIN;
-- ---------------------------------------------------------------- fixtures (as the superuser)
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000004201', 'idp|operator42', 'operator42@a.test', 'Operator 42'),
  ('11111111-0000-0000-0000-000000004202', 'idp|outsider42', 'outsider42@a.test', 'Outsider 42');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004201', 'a0000000-0000-0000-0000-00000000a001', 'publishing_operator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004202', 'a0000000-0000-0000-0000-00000000a002', 'case_investigator');
UPDATE national.environments SET additional_languages = '{fr}' WHERE id = 'e0000000-0000-0000-0000-000000000001';
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id) VALUES
  ('42000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'press_release', 'a0000000-0000-0000-0000-0000000000a1'),
  ('42000000-0000-0000-0000-0000000000a2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'public_statement', 'a0000000-0000-0000-0000-0000000000a1'),
  ('42000000-0000-0000-0000-0000000000a3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'public_statement', 'a0000000-0000-0000-0000-0000000000a1'),
  ('42000000-0000-0000-0000-0000000000a4', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'public_statement', 'a0000000-0000-0000-0000-0000000000a1');

-- ================================================================ 1. co-editing
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.succeeds($$INSERT INTO content.draft_updates (tenant_id, workspace_id, asset_id, update_data, client_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000a1', '\x0102', 'client-author-1')$$,
  'the author appends a change to the working draft');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.succeeds($$INSERT INTO content.draft_updates (tenant_id, workspace_id, asset_id, update_data, client_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000a1', '\x0304', 'client-editor-1')$$,
  'the editor appends a concurrent change: both are kept, in order');
SELECT test.ok((SELECT array_agg(author_id ORDER BY seq) = ARRAY['11111111-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002']::uuid[]
                  FROM content.draft_updates WHERE asset_id = '42000000-0000-0000-0000-0000000000a1'), 'each change records its author, set by the database');
SELECT test.fails($$UPDATE content.draft_updates SET update_data = '\x00' WHERE asset_id = '42000000-0000-0000-0000-0000000000a1'$$, '42501',
  'an appended change is never rewritten');
SELECT test.fails($$DELETE FROM content.draft_updates WHERE asset_id = '42000000-0000-0000-0000-0000000000a1'$$, '42501', 'nor deleted directly');
SELECT test.fails($$INSERT INTO content.drafts (asset_id, tenant_id, workspace_id, state) VALUES ('42000000-0000-0000-0000-0000000000a1',
  'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '\x00')$$, '42501', 'the snapshot is written only by compaction');
SELECT test.ok(content.compact_draft('42000000-0000-0000-0000-0000000000a1',
  (SELECT min(seq) FROM content.draft_updates WHERE asset_id = '42000000-0000-0000-0000-0000000000a1'), '\x01020304') IS NOT NULL,
  'compaction folds the first change into the snapshot');
SELECT test.ok((SELECT count(*) = 1 FROM content.draft_updates WHERE asset_id = '42000000-0000-0000-0000-0000000000a1')
               AND (SELECT state = '\x01020304'::bytea FROM content.drafts WHERE asset_id = '42000000-0000-0000-0000-0000000000a1'),
  'the later change is kept after the snapshot');
SELECT test.succeeds($$INSERT INTO content.draft_presence (asset_id, user_id, tenant_id, workspace_id, client_id, cursor)
  VALUES ('42000000-0000-0000-0000-0000000000a1', '11111111-0000-0000-0000-000000000002', 'a0000000-0000-0000-0000-000000000000',
          'a0000000-0000-0000-0000-00000000a001', 'client-editor-1', '{"block_id":"b1","offset":4}')$$, 'presence is a heartbeat with a position, never text');
SELECT test.fails($$INSERT INTO content.draft_presence (asset_id, user_id, tenant_id, workspace_id, client_id)
  VALUES ('42000000-0000-0000-0000-0000000000a1', '11111111-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-000000000000',
          'a0000000-0000-0000-0000-00000000a001', 'client-forged-1')$$, '42501', 'presence is one''s own');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000004201');
SELECT test.fails($$INSERT INTO content.draft_updates (tenant_id, workspace_id, asset_id, update_data, client_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000a1', '\x05', 'client-operator')$$,
  '42501', 'a publishing operator does not edit content');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL);
SELECT test.fails($$INSERT INTO content.draft_updates (tenant_id, workspace_id, asset_id, update_data, client_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000a1', '\x05', 'client-worker-1')$$,
  '42501', 'nor does the worker');
RESET ROLE;

-- ================================================================ 2. a version with a claim, comments and suggestions
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language, document)
VALUES ('42000000-0000-0000-0000-0000000000b1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        '42000000-0000-0000-0000-0000000000a1', 1, 'Water notice', 'Boil water. 12,000 homes are affected.', 'en',
        '{"type":"doc","schema":1,"blocks":[{"id":"b1","type":"paragraph","text":[{"type":"text","text":"Boil water. "},
          {"type":"text","text":"12,000 homes are affected.","marks":[{"type":"claim","claim_id":"claim-0001"}]}]}]}');
RESET ROLE;   -- the application cannot choose a source's id; the fixture does
INSERT INTO content.sources (id, tenant_id, workspace_id, version_id, source_url, source_title)
VALUES ('42000000-0000-0000-0000-0000000001f1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        '42000000-0000-0000-0000-0000000000b1', 'https://water.example/count', 'Water authority count');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.ok(content.unsourced_claims('42000000-0000-0000-0000-0000000000b1') = '{claim-0001}', 'the marked claim has no source yet');

SELECT test.fails($$INSERT INTO content.comments (tenant_id, workspace_id, asset_id, kind, anchor, body)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000a1', 'suggestion',
          '{"block_id":"b1","start":0,"end":11,"quote":"Boil water."}', 'Say how long')$$, '23514', 'a suggestion proposes replacement text');
INSERT INTO content.comments (id, tenant_id, workspace_id, asset_id, version_id, kind, anchor, body)
VALUES ('42000000-0000-0000-0000-0000000000c1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        '42000000-0000-0000-0000-0000000000a1', '42000000-0000-0000-0000-0000000000b1', 'comment',
        '{"block_id":"b1","start":12,"end":38,"quote":"12,000 homes are affected."}', 'Is this the latest count?');
INSERT INTO content.comments (id, tenant_id, workspace_id, asset_id, version_id, kind, anchor, body, suggested_text)
VALUES ('42000000-0000-0000-0000-0000000000c2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        '42000000-0000-0000-0000-0000000000a1', '42000000-0000-0000-0000-0000000000b1', 'suggestion',
        '{"block_id":"b1","start":0,"end":11,"quote":"Boil water."}', 'Say until when', 'Boil water until Friday.');
SELECT test.ok((SELECT created_by = '11111111-0000-0000-0000-000000000001' AND status = 'open' FROM content.comments WHERE id = '42000000-0000-0000-0000-0000000000c1'),
  'a comment opens, with its author recorded by the database');
SELECT test.fails($$UPDATE content.comments SET body = 'edited' WHERE id = '42000000-0000-0000-0000-0000000000c1'$$, '42501', 'a comment never changes');
SELECT test.fails($$INSERT INTO editorial.review_requests (tenant_id, workspace_id, version_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000b1')$$,
  '23514', 'no review while comments or suggestions are open');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.succeeds($$INSERT INTO content.comments (tenant_id, workspace_id, asset_id, parent_id, kind, body)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000a1',
          '42000000-0000-0000-0000-0000000000c1', 'comment', 'Yes: the authority confirmed it this morning')$$, 'a reviewer replies');
SELECT test.fails($$UPDATE content.comments SET status = 'resolved' WHERE id = '42000000-0000-0000-0000-0000000000c2'$$, '23514',
  'a suggestion is accepted or rejected, not merely resolved');
SELECT test.succeeds($$UPDATE content.comments SET status = 'rejected', resolution_note = 'The end date is not confirmed' WHERE id = '42000000-0000-0000-0000-0000000000c2'$$,
  'the suggestion is rejected with a note');
SELECT test.succeeds($$UPDATE content.comments SET status = 'resolved' WHERE id = '42000000-0000-0000-0000-0000000000c1'$$, 'the comment is resolved');
SELECT test.ok((SELECT resolved_by = '11111111-0000-0000-0000-000000000002' AND resolved_at IS NOT NULL FROM content.comments
                 WHERE id = '42000000-0000-0000-0000-0000000000c1'), 'who resolved it is recorded');
SELECT test.fails($$UPDATE content.comments SET status = 'open' WHERE id = '42000000-0000-0000-0000-0000000000c1'$$, '23514', 'a resolved comment stays resolved');

-- claims
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO editorial.review_requests (tenant_id, workspace_id, version_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000b1')$$,
  '23514', 'no review while a claim has no source');
SELECT test.fails($$INSERT INTO content.claim_sources (tenant_id, workspace_id, version_id, claim_id, source_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000b1', 'claim-9999',
          '42000000-0000-0000-0000-0000000001f1')$$, '23514', 'only a claim the version marks is linked');
SELECT test.succeeds($$INSERT INTO content.claim_sources (tenant_id, workspace_id, version_id, claim_id, source_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000b1', 'claim-0001',
          '42000000-0000-0000-0000-0000000001f1')$$, 'the claim is linked to the version''s source');
SELECT test.ok(content.unsourced_claims('42000000-0000-0000-0000-0000000000b1') = '{}', 'every claim has a source');
SELECT test.succeeds($$INSERT INTO editorial.review_requests (id, tenant_id, workspace_id, version_id)
  VALUES ('42000000-0000-0000-0000-0000000001f2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000b1')$$,
  'with comments resolved and claims sourced, the review is asked for');
SELECT test.fails($$DELETE FROM content.claim_sources WHERE version_id = '42000000-0000-0000-0000-0000000000b1'$$, '23514',
  'a claim''s source cannot be removed once the item is in review');
SELECT test.succeeds($$INSERT INTO content.draft_updates (tenant_id, workspace_id, asset_id, update_data, client_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000a1', '\x0607', 'client-author-1')$$,
  'co-editing of the working draft goes on during the review');

-- ================================================================ 3. the approval stays bound to the exact version
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
UPDATE content.sources SET verification_status = 'verified' WHERE id = '42000000-0000-0000-0000-0000000001f1';
SELECT test.fails($$INSERT INTO editorial.approvals (tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000b1',
          encode(digest('Water notice' || E'\x1f' || 'Boil water. 12,000 homes are affected.', 'sha256'), 'hex'), 'approved', '42000000-0000-0000-0000-0000000001f2')$$,
  '23514', 'a hash of the text alone does not match: the hash covers the document');
SELECT test.succeeds($$INSERT INTO editorial.approvals (id, tenant_id, workspace_id, version_id, version_sha256, decision, review_request_id)
  SELECT '42000000-0000-0000-0000-0000000001f3', tenant_id, workspace_id, id, content_sha256, 'approved', '42000000-0000-0000-0000-0000000001f2'
    FROM content.versions WHERE id = '42000000-0000-0000-0000-0000000000b1'$$, 'the reviewer approves the exact version');
SELECT test.succeeds($$INSERT INTO content.draft_updates (tenant_id, workspace_id, asset_id, update_data, client_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000a1', '\x0809', 'client-editor-1')$$,
  'the working draft can still be edited after approval');
SELECT test.fails($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000a1', 2, 'Water notice', 'Changed', 'en')$$,
  '23514', 'but no new version is written while the item is approved: a change needs a correction and a new approval');
SELECT test.ok((SELECT p.version_sha256 = v.content_sha256 AND v.version_number = (SELECT max(version_number) FROM content.versions WHERE asset_id = v.asset_id)
                  FROM editorial.approvals p JOIN content.versions v ON v.id = p.version_id WHERE p.id = '42000000-0000-0000-0000-0000000001f3'),
  'after co-editing the approval still matches the approved, latest version');
SELECT test.ok((SELECT status = 'approved' FROM content.assets WHERE id = '42000000-0000-0000-0000-0000000000a1'), 'and the item is approved');

-- ================================================================ 4. language variants, reviewed together
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language) VALUES
  ('42000000-0000-0000-0000-0000000000b2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000a2', 1, 'Notice', 'Boil water.', 'en'),
  ('42000000-0000-0000-0000-0000000000b3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000a3', 1, 'Avis', 'Faites bouillir l''eau.', 'fr');
INSERT INTO content.variant_groups (id, tenant_id, workspace_id, name)
VALUES ('42000000-0000-0000-0000-0000000001f4', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'Boil-water notice');
SELECT test.fails($$INSERT INTO content.variants (tenant_id, workspace_id, group_id, asset_id, language)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000001f4', '42000000-0000-0000-0000-0000000000a2', 'de')$$,
  '23514', 'a variant is in one of the tenant''s configured languages (nothing is assumed)');
SELECT test.succeeds($$INSERT INTO content.variants (tenant_id, workspace_id, group_id, asset_id, language) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000001f4', '42000000-0000-0000-0000-0000000000a2', 'en'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000001f4', '42000000-0000-0000-0000-0000000000a3', 'fr')$$,
  'the English and French items are linked as variants of one message');
SELECT test.fails($$INSERT INTO content.variants (tenant_id, workspace_id, group_id, asset_id, language)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000001f4', '42000000-0000-0000-0000-0000000000a4', 'en')$$,
  '23505', 'one item per language in a group');
DO $$
BEGIN
  BEGIN
    INSERT INTO editorial.review_requests (tenant_id, workspace_id, version_id)
    VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000b2');
    SET CONSTRAINTS editorial.review_requests_variants IMMEDIATE;
    RAISE EXCEPTION 'FAIL: one variant was submitted alone';
  EXCEPTION WHEN check_violation THEN
    RAISE NOTICE 'ok   a variant is not submitted alone: the others are reviewed with it [%]', SQLERRM;
  END;
END
$$;
SET CONSTRAINTS ALL DEFERRED;
DO $$
BEGIN
  INSERT INTO editorial.review_requests (tenant_id, workspace_id, version_id) VALUES
    ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000b2'),
    ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000b3');
  SET CONSTRAINTS editorial.review_requests_variants IMMEDIATE;
  RAISE NOTICE 'ok   all variants are submitted together';
END
$$;
SET CONSTRAINTS ALL DEFERRED;
SELECT test.ok((SELECT count(*) = 2 FROM content.assets WHERE id IN ('42000000-0000-0000-0000-0000000000a2', '42000000-0000-0000-0000-0000000000a3') AND status = 'in_review'),
  'both variants are in review');

-- ================================================================ 5. the campaign planner
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000004201');
INSERT INTO publishing.campaigns (id, tenant_id, workspace_id, name, attribution_statement, created_by)
VALUES ('42000000-0000-0000-0000-0000000000e1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'Safe water',
        'Published by the Ministry of Information', '11111111-0000-0000-0000-000000004201');
SELECT test.fails($$INSERT INTO publishing.campaign_plans (campaign_id, tenant_id, workspace_id, audiences)
  VALUES ('42000000-0000-0000-0000-0000000000e1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
          '[{"name":"Residents","user_ids":["u1","u2"]}]')$$, '23514', 'an audience is a described group, never a list of people');
SELECT test.fails($$INSERT INTO publishing.campaign_plans (campaign_id, tenant_id, workspace_id, objectives)
  VALUES ('42000000-0000-0000-0000-0000000000e1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
          '[{"text":"Persuade","metric":"votes"}]')$$, '23514', 'an objective is measured by a metric THYRON reports');
SELECT test.succeeds($$INSERT INTO publishing.campaign_plans (campaign_id, tenant_id, workspace_id, objectives, audiences, starts_on, ends_on, status)
  VALUES ('42000000-0000-0000-0000-0000000000e1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
          '[{"text":"Reach the affected district","metric":"reach","target":20000}]', '[{"name":"Residents of the north district","description":"Households on the affected network"}]',
          current_date, current_date + 14, 'active')$$, 'the operator plans the campaign with objectives and audiences');
SELECT test.succeeds($$INSERT INTO publishing.campaign_content (tenant_id, workspace_id, campaign_id, asset_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000e1', '42000000-0000-0000-0000-0000000000a1')$$,
  'and links the notice to it');
SELECT test.succeeds($$UPDATE publishing.campaign_plans SET status = 'completed' WHERE campaign_id = '42000000-0000-0000-0000-0000000000e1'$$, 'the campaign completes');
SELECT test.fails($$UPDATE publishing.campaign_plans SET status = 'active' WHERE campaign_id = '42000000-0000-0000-0000-0000000000e1'$$, '23514', 'a completed plan is final');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO publishing.campaign_content (tenant_id, workspace_id, campaign_id, asset_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000e1', '42000000-0000-0000-0000-0000000000a2')$$,
  '42501', 'a content creator does not plan campaigns');
RESET ROLE;

-- ================================================================ 6. scheduled token refresh
-- The account's platform is available globally and in Testland (as a refresh reconnects the account).
UPDATE global.platforms SET status = 'available' WHERE id = (SELECT platform_id FROM accounts.social_accounts WHERE id = 'a0000000-0000-0000-0000-00000000ac01');
INSERT INTO national.platform_availability (environment_id, platform_id, status)
SELECT 'e0000000-0000-0000-0000-000000000001', platform_id, 'restricted' FROM accounts.social_accounts WHERE id = 'a0000000-0000-0000-0000-00000000ac01'
ON CONFLICT (environment_id, platform_id) DO UPDATE SET status = 'restricted';
INSERT INTO accounts.authorisations (id, tenant_id, workspace_id, account_id, token_reference, scopes, expires_at)
VALUES ('42000000-0000-0000-0000-0000000001f5', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        'a0000000-0000-0000-0000-00000000ac01', 'vault://accounts/ac01/one', '{publish}', now() + interval '10 minutes');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.fails($$SELECT * FROM accounts.next_token_refresh(3600, 60)$$, '42501', 'the application does not take refreshes');
SELECT test.fails($$UPDATE accounts.social_accounts SET needs_attention = true WHERE id = 'a0000000-0000-0000-0000-00000000ac01'$$, '42501',
  'nor write the refresh state');
RESET ROLE;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT authorisation_id = '42000000-0000-0000-0000-0000000001f5' AND token_reference LIKE 'vault://%'
                  FROM accounts.next_token_refresh(3600, 60)), 'the worker takes the account whose token expires within the window');
SELECT test.ok((SELECT count(*) = 0 FROM accounts.next_token_refresh(3600, 60)), 'leased: no second worker takes it');
SELECT test.ok(NOT accounts.fail_token_refresh('a0000000-0000-0000-0000-00000000ac01', 'accounts.refresh_unreachable', false, 60), 'a first transient failure is retried');
SELECT test.ok(NOT accounts.fail_token_refresh('a0000000-0000-0000-0000-00000000ac01', 'accounts.refresh_unreachable', false, 60), 'a second too');
SELECT test.ok(accounts.fail_token_refresh('a0000000-0000-0000-0000-00000000ac01', 'accounts.refresh_unreachable', false, 60),
  'the third failure in a row marks the account as needing attention');
SELECT test.fails($$SELECT accounts.fail_token_refresh('a0000000-0000-0000-0000-00000000ac01', 'the token was abc123', true, 60)$$, '23514',
  'the reason is a code: nothing else (no token) can be recorded');
SELECT test.ok((SELECT needing_attention >= 1 FROM accounts.token_refresh_stats()), 'the alert counts it');
SELECT test.ok((SELECT count(*) = 0 FROM accounts.next_token_refresh(3600, 60)), 'an account needing attention is not retried automatically');
SELECT test.ok(accounts.complete_token_refresh('a0000000-0000-0000-0000-00000000ac01', '42000000-0000-0000-0000-0000000001f5',
  'vault://accounts/ac01/two', '{publish}', now() + interval '2 hours') IS NOT NULL, 'a refresh is recorded');
RESET ROLE;
SELECT test.ok((SELECT status = 'expired' FROM accounts.authorisations WHERE id = '42000000-0000-0000-0000-0000000001f5')
               AND (SELECT count(*) = 1 FROM accounts.authorisations WHERE account_id = 'a0000000-0000-0000-0000-00000000ac01' AND status = 'active'
                       AND token_reference = 'vault://accounts/ac01/two'),
  'the old authorisation expires and the new one, a vault reference, is the only active one');
SELECT test.ok((SELECT connection_status = 'connected' AND NOT needs_attention AND refresh_failures = 0 AND last_refresh_at IS NOT NULL
                  FROM accounts.social_accounts WHERE id = 'a0000000-0000-0000-0000-00000000ac01'), 'the account is connected and healthy again');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.fails($$SELECT accounts.complete_token_refresh('a0000000-0000-0000-0000-00000000ac01', '42000000-0000-0000-0000-0000000001f5',
  'vault://accounts/x/three', '{publish}', now() + interval '2 hours')$$, '23514', 'a stale refresh (the authorisation was replaced) is refused');
RESET ROLE;

-- ================================================================ 7. the social inbox
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000004201');
SELECT test.fails($$INSERT INTO accounts.inbox_items (tenant_id, workspace_id, account_id, platform_item_id, kind, text, received_at, retention_until)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000ac01', 'p-1', 'reply', 'x', now(), now() + interval '1 day')$$,
  '42501', 'inbox items come from the platform through the worker, never typed in');
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL);
SELECT test.succeeds($$INSERT INTO accounts.inbox_items (id, tenant_id, workspace_id, account_id, platform_item_id, kind, text, author_handle, received_at, retention_until)
  VALUES ('42000000-0000-0000-0000-0000000001f6', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000ac01',
          'p-1', 'reply', 'When will the water be safe?', 'resident_handle', now() - interval '2 days', now() - interval '1 day')$$,
  'the worker records a reply to the official account');
SELECT test.succeeds($$INSERT INTO accounts.inbox_items (id, tenant_id, workspace_id, account_id, platform_item_id, kind, text, author_handle, received_at, retention_until)
  VALUES ('42000000-0000-0000-0000-0000000001f7', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000ac01',
          'p-2', 'mention', 'Thanks for the update', 'another_handle', now(), now() + interval '30 days')$$, 'and a mention');
SELECT test.fails($$INSERT INTO accounts.inbox_items (tenant_id, workspace_id, account_id, platform_item_id, kind, text, received_at, retention_until)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000ac01', 'p-1', 'reply', 'again', now(), now() + interval '1 day')$$,
  '23505', 'an item the platform reported twice is recorded once');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000004201');
SELECT test.fails($$UPDATE accounts.inbox_items SET status = 'assigned' WHERE id = '42000000-0000-0000-0000-0000000001f7'$$, '23514', 'an assigned item names who');
SELECT test.fails($$UPDATE accounts.inbox_items SET status = 'assigned', assigned_to = '11111111-0000-0000-0000-000000004202' WHERE id = '42000000-0000-0000-0000-0000000001f7'$$,
  '23514', 'only to a member of the workspace');
SELECT test.succeeds($$UPDATE accounts.inbox_items SET status = 'assigned', assigned_to = '11111111-0000-0000-0000-000000000002' WHERE id = '42000000-0000-0000-0000-0000000001f7'$$,
  'the operator assigns the item to the editor');
SELECT test.ok((SELECT changed_by = '11111111-0000-0000-0000-000000004201' FROM accounts.inbox_items WHERE id = '42000000-0000-0000-0000-0000000001f7'), 'who changed it is recorded');
SELECT test.fails($$UPDATE accounts.inbox_items SET text = 'rewritten' WHERE id = '42000000-0000-0000-0000-0000000001f7'$$, '42501', 'what the platform reported is never edited');
SELECT test.fails($$UPDATE accounts.inbox_items SET status = 'dismissed' WHERE id = '42000000-0000-0000-0000-0000000001f6'$$, '23514', 'dismissing says why');
SELECT test.succeeds($$UPDATE accounts.inbox_items SET status = 'answered', assigned_to = '11111111-0000-0000-0000-000000000002', reply_asset_id = '42000000-0000-0000-0000-0000000000a1'
  WHERE id = '42000000-0000-0000-0000-0000000001f6'$$, 'an item is answered by an approved content item');
RESET ROLE;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(accounts.anonymise_inbox(100) >= 1, 'at the end of retention the worker removes the text and the handle');
RESET ROLE;
SELECT test.ok((SELECT text IS NULL AND author_handle IS NULL AND NOT contains_personal_data AND anonymised_at IS NOT NULL AND status = 'answered'
                  FROM accounts.inbox_items WHERE id = '42000000-0000-0000-0000-0000000001f6'), 'the handling record stays, without personal data');
SELECT test.ok((SELECT text IS NOT NULL FROM accounts.inbox_items WHERE id = '42000000-0000-0000-0000-0000000001f7'), 'items still within retention keep their text');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) = 0 FROM accounts.inbox_items) AND (SELECT count(*) = 0 FROM content.comments) AND (SELECT count(*) = 0 FROM content.draft_updates)
               AND (SELECT count(*) = 0 FROM publishing.campaign_plans) AND (SELECT count(*) = 0 FROM content.variants),
  'tenant B sees none of tenant A''s inbox, comments, drafts, plans or variants');
RESET ROLE;

-- ================================================================ 8. corrections at the platforms
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
INSERT INTO editorial.corrections (id, tenant_id, workspace_id, asset_id, reason, public_notice)
VALUES ('42000000-0000-0000-0000-0000000001f8', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000a1',
        'The count was revised', 'Corrected: the number of homes affected was revised.');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000004201');
SELECT test.fails($$INSERT INTO publishing.jobs (tenant_id, workspace_id, version_id, account_id, approval_id, idempotency_key, correction_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '42000000-0000-0000-0000-0000000000b1', 'a0000000-0000-0000-0000-00000000ac01',
          '42000000-0000-0000-0000-0000000001f3', 'correction-42:ac01', '42000000-0000-0000-0000-0000000001f8')$$,
  '23514', 'a correction is published only once it has been approved');
SELECT test.fails($$SELECT publishing.queue_correction_takedown('42000000-0000-0000-0000-0000000001f8', gen_random_uuid())$$, '23514',
  'and earlier posts are taken down only for an approved correction');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$SELECT publishing.queue_correction_takedown('42000000-0000-0000-0000-0000000001f8', gen_random_uuid())$$, '42501',
  'a content creator does not take posts down');
RESET ROLE;
ROLLBACK;
