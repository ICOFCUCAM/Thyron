-- M21 workstream B (migrations 0046, 0047; review items 137–140, 144, 145,
-- 147–150): redaction as derived evidence recorded in custody, forensic web
-- capture gated by the legal pack and run by the worker only, feed licences,
-- exports to customers' systems, the case assistant's need-to-know, briefing
-- notes through editorial approval, and renewals of legal authorisations.
BEGIN;
-- Migration 0058 (M22): the sensitive use cases of M21 also need an approved ethics review; these tests are about each capability's own rules.
INSERT INTO compliance.ethics_reviews (tenant_id, use_case, purpose, safeguards, reviewers, requested_by, status, decided_at)
SELECT 'a0000000-0000-0000-0000-000000000000', u, 'Approved before this test file runs (fixture)', 'Recorded by the fixture of this test file',
       '{11111111-0000-0000-0000-000000000002}', '11111111-0000-0000-0000-000000000001', 'approved', now()
  FROM unnest(ARRAY['coordinated_activity', 'forensic_web_capture', 'individual_watchlists', 'guest_access']) u;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000004001', 'idp|analyst40',  'analyst40@a.test',  'Analyst 40'),
  ('11111111-0000-0000-0000-000000004002', 'idp|outsider40', 'outsider40@a.test', 'Outsider 40'),
  ('11111111-0000-0000-0000-000000004003', 'idp|admin40',    'admin40@a.test',    'Admin 40'),
  ('11111111-0000-0000-0000-000000004004', 'idp|editor40',   'editor40@a.test',   'Editor 40');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004001', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004002', 'a0000000-0000-0000-0000-00000000a002', 'case_investigator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004003', 'a0000000-0000-0000-0000-00000000a002', 'client_admin'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000004004', 'a0000000-0000-0000-0000-00000000a002', 'editorial_manager');

CREATE FUNCTION pg_temp.act(u text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RESET ROLE;
  PERFORM test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', u::uuid);
END $$;
CREATE FUNCTION pg_temp.worker() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RESET ROLE;
  PERFORM set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true), set_config('app.actor_id', '', true), set_config('app.scope', '', true);
  SET LOCAL ROLE thyron_worker;
END $$;

-- A case led by the investigator, the custodian and the analyst contributing.
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, lead_investigator)
VALUES ('a0000000-0000-0000-0000-0000000ca400', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '2026-400',
        'disinformation', 'Ballot rumours', '11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.case_access_grants (tenant_id, workspace_id, case_id, user_id, access_level, granted_by, reason) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400',
   '11111111-0000-0000-0000-000000000004', 'contribute', '11111111-0000-0000-0000-000000000003', 'Evidence handling'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400',
   '11111111-0000-0000-0000-000000004001', 'contribute', '11111111-0000-0000-0000-000000000003', 'Analysis'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400',
   '11111111-0000-0000-0000-000000004004', 'contribute', '11111111-0000-0000-0000-000000000003', 'Briefing editor');
-- A second case the analyst cannot see.
INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, lead_investigator)
VALUES ('a0000000-0000-0000-0000-0000000ca401', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '2026-401',
        'threat_assessment', 'Other matter', '11111111-0000-0000-0000-000000000003');

-- ---------------------------------------------------------------- redaction
SELECT pg_temp.act('11111111-0000-0000-0000-000000000004');
INSERT INTO intelligence.evidence_items (id, tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, sha256, size_bytes,
  acquired_at, acquired_by, acquisition_method, media_type)
VALUES ('a0000000-0000-0000-0000-0000000e4000', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
        'a0000000-0000-0000-0000-0000000ca400', 'EV-400-1', 'Text of the post', 'worm://evidence/ev-400-1',
        encode(digest('original text', 'sha256'), 'hex'), 13, now() - interval '1 hour', '11111111-0000-0000-0000-000000000004', 'platform export', 'text/plain');
INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000e4000', 'sealed',
        '11111111-0000-0000-0000-000000000004', encode(digest('original text', 'sha256'), 'hex'), 'Sealed after acquisition', 0, '', '');
SELECT test.fails($$INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000e4000', 'redacted',
          '11111111-0000-0000-0000-000000000004', encode(digest('original text', 'sha256'), 'hex'), 'By hand', 0, '', '')$$,
  '23514', 'a redaction is never recorded by hand');
SELECT test.fails($$INSERT INTO intelligence.evidence_items (tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, sha256, size_bytes,
    acquired_at, acquired_by, acquisition_method, derived_from, derivation, derivation_detail)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400', 'EV-400-1-R1',
          'Redacted copy', 'worm://evidence/ev-400-1', encode(digest('original text', 'sha256'), 'hex'), 13, now(),
          '11111111-0000-0000-0000-000000000004', 'Redaction', 'a0000000-0000-0000-0000-0000000e4000', 'redaction', '{"spans": []}')$$,
  '23514', 'a redacted copy differs from its original');
SELECT test.fails($$INSERT INTO intelligence.evidence_items (tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, sha256, size_bytes,
    acquired_at, acquired_by, acquisition_method, derived_from, derivation, derivation_detail)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca401', 'EV-401-R1',
          'Redacted copy', 'worm://evidence/ev-x', encode(digest('████████ text', 'sha256'), 'hex'), 13, now(),
          '11111111-0000-0000-0000-000000000004', 'Redaction', 'a0000000-0000-0000-0000-0000000e4000', 'redaction', '{"spans": []}')$$,
  '42501', 'nor is it derived into another case (here: one the custodian cannot even see)');
SELECT test.succeeds($$INSERT INTO intelligence.evidence_items (id, tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, sha256, size_bytes,
    acquired_at, acquired_by, acquisition_method, media_type, derived_from, derivation, derivation_detail)
  VALUES ('a0000000-0000-0000-0000-0000000e4001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
          'a0000000-0000-0000-0000-0000000ca400', 'EV-400-1-R1', 'Redacted copy for disclosure', 'worm://evidence/ev-400-1-r1',
          encode(digest('████████ text', 'sha256'), 'hex'), 15, now(), '11111111-0000-0000-0000-000000000004', 'Redaction of EV-400-1', 'text/plain',
          'a0000000-0000-0000-0000-0000000e4000', 'redaction', '{"kind": "text", "spans": [{"start": 0, "end": 8, "reason": "personal data"}]}')$$,
  'the custodian redacts a sealed item into a new, derived item');
SELECT test.ok((SELECT sha256 = encode(digest('original text', 'sha256'), 'hex') FROM intelligence.evidence_items WHERE id = 'a0000000-0000-0000-0000-0000000e4000'),
  'the original is untouched');
SELECT test.ok((SELECT action = 'redacted' AND observed_sha256 = encode(digest('original text', 'sha256'), 'hex') AND reason LIKE 'Redacted copy EV-400-1-R1%'
                  FROM intelligence.custody_events WHERE evidence_id = 'a0000000-0000-0000-0000-0000000e4000' ORDER BY seq DESC LIMIT 1),
  'the redaction is recorded in the original''s custody, with its unchanged hash');
SELECT test.ok((SELECT reason LIKE '%redacted copy of EV-400-1 (SHA-256 ' || encode(digest('original text', 'sha256'), 'hex') || ')%'
                  FROM intelligence.custody_events WHERE evidence_id = 'a0000000-0000-0000-0000-0000000e4001' AND action = 'registered'),
  'the copy''s registration names its original and the original''s hash');
SELECT test.ok(intelligence.verify_custody_chain('a0000000-0000-0000-0000-0000000e4000') IS NULL
               AND intelligence.verify_custody_chain('a0000000-0000-0000-0000-0000000e4001') IS NULL, 'both custody chains verify');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO intelligence.evidence_items (tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, sha256, size_bytes,
    acquired_at, acquired_by, acquisition_method, derived_from, derivation, derivation_detail)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400', 'EV-400-1-R2',
          'Redacted copy', 'worm://evidence/ev-r2', encode(digest('r2', 'sha256'), 'hex'), 2, now(),
          '11111111-0000-0000-0000-000000000003', 'Redaction', 'a0000000-0000-0000-0000-0000000e4000', 'redaction', '{"spans": []}')$$,
  '42501', 'only an evidence custodian redacts');

-- ---------------------------------------------------------------- forensic web capture: off by default
SELECT pg_temp.act('11111111-0000-0000-0000-000000000004');
SELECT test.ok(NOT intelligence.web_capture_permitted('a0000000-0000-0000-0000-000000000000'), 'no legal pack allows capture by default');
SELECT test.fails($$INSERT INTO intelligence.web_captures (tenant_id, workspace_id, case_id, url, reason, public_source_id, legal_rule, requested_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400',
          'https://news.zz.test/story/1', 'Preserve the original story', gen_random_uuid(), '{}', '11111111-0000-0000-0000-000000000004')$$,
  '42501', 'without the country''s legal pack allowing it, a capture is refused');
-- The legal pack of Testland allows it (approved by counsel), and the news site is an approved public source.
RESET ROLE;
SET LOCAL session_replication_role = replica;
INSERT INTO national.jurisdiction_profiles (jurisdiction_id, profile_type, version, rules, review_status, reviewed_by, reviewed_at, effective_from)
VALUES ('d0000000-0000-0000-0000-000000000001', 'evidence', 1, '{"forensic_web_capture": {"permitted": true, "basis": "Evidence Act s.9"}}',
        'approved', 'Counsel of record', now(), current_date);
INSERT INTO national.public_sources (id, environment_id, code, name, publisher, source_type, collector_type, endpoint_url, allowed_hosts,
    legal_basis, terms_reference, terms_permit_automated, terms_reviewed_on, reliability, credibility_baseline, min_interval_seconds, max_requests_per_hour, status, approved_at)
VALUES ('f0000000-0000-0000-0000-0000000040f1', 'e0000000-0000-0000-0000-000000000001', 'news-site', 'News site', 'Testland News', 'news_media', 'web_page',
        'https://news.zz.test/', '{news.zz.test}', 'Public information act s.3', 'https://news.zz.test/terms', true, current_date, 'B', 3, 3600, 10, 'approved', now()),
       ('f0000000-0000-0000-0000-0000000040f2', 'e0000000-0000-0000-0000-000000000001', 'wire-feed', 'Wire feed', 'Testland Wire', 'licensed_feed', 'feed',
        'https://wire.zz.test/feed', '{wire.zz.test}', 'Licence agreement', 'https://wire.zz.test/terms', true, current_date, 'A', 2, 3600, 10, 'approved', now());
INSERT INTO intelligence.sources (id, tenant_id, workspace_id, source_type, name, access_terms, status, public_source_id)
VALUES ('a0000000-0000-0000-0000-0000000040a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'licensed_feed',
        'Wire feed', 'Licensed', 'active', 'f0000000-0000-0000-0000-0000000040f2');
SET LOCAL session_replication_role = origin;
SELECT pg_temp.act('11111111-0000-0000-0000-000000000004');
SELECT test.ok(intelligence.web_capture_permitted('a0000000-0000-0000-0000-000000000000'), 'the approved legal pack allows capture');
SELECT test.fails($$INSERT INTO intelligence.web_captures (tenant_id, workspace_id, case_id, url, reason, public_source_id, legal_rule, requested_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400',
          'https://elsewhere.zz.test/page', 'Preserve the page', gen_random_uuid(), '{}', '11111111-0000-0000-0000-000000000004')$$,
  '23514', 'a page whose host is not an approved public source is refused (its terms are unknown)');
SELECT test.fails($$INSERT INTO intelligence.web_captures (tenant_id, workspace_id, case_id, url, reason, public_source_id, legal_rule, requested_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400',
          'file:///etc/passwd', 'Preserve the page', gen_random_uuid(), '{}', '11111111-0000-0000-0000-000000000004')$$,
  '23514', 'only http(s) addresses are captured');
SELECT test.succeeds($$INSERT INTO intelligence.web_captures (id, tenant_id, workspace_id, case_id, url, reason, public_source_id, legal_rule, requested_by)
  VALUES ('a0000000-0000-0000-0000-0000000c4001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
          'a0000000-0000-0000-0000-0000000ca400', 'https://news.zz.test/story/1', 'Preserve the original story', gen_random_uuid(), '{}',
          '11111111-0000-0000-0000-000000000003')$$,
  'the custodian queues a capture of a page of an approved source');
SELECT test.ok((SELECT status = 'queued' AND public_source_id = 'f0000000-0000-0000-0000-0000000040f1' AND legal_rule ->> 'basis' = 'Evidence Act s.9'
                    AND requested_by = '11111111-0000-0000-0000-000000000004' FROM intelligence.web_captures WHERE id = 'a0000000-0000-0000-0000-0000000c4001'),
  'the capture records the source and the legal rule it runs under, and its requester');
SELECT test.fails($$UPDATE intelligence.web_captures SET status = 'captured' WHERE id = 'a0000000-0000-0000-0000-0000000c4001'$$,
  '42501', 'the application never records a capture''s result');
SELECT test.fails($$INSERT INTO intelligence.evidence_items (tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, sha256, size_bytes,
    acquired_at, acquired_by, acquisition_method, capture_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400', 'EV-FAKE',
          'Fake capture', 'worm://evidence/fake', encode(digest('fake', 'sha256'), 'hex'), 4, now(),
          '11111111-0000-0000-0000-000000000004', 'Capture', 'a0000000-0000-0000-0000-0000000c4001')$$,
  '42501', 'nor registers evidence as a capture');
SELECT test.fails($$SELECT * FROM intelligence.claim_web_captures(5)$$, '42501', 'the API cannot claim captures');
SELECT pg_temp.worker();
SELECT test.fails($$SELECT intelligence.finish_web_capture('a0000000-0000-0000-0000-0000000c4001', 'captured', NULL, NULL, 200, NULL, now(), NULL, NULL)$$,
  '23514', 'a capture that was not claimed is not finished');
SELECT test.ok((SELECT count(*) = 1 AND bool_and(url = 'https://news.zz.test/story/1' AND allowed_hosts = '{news.zz.test}' AND attempts = 1)
                  FROM intelligence.claim_web_captures(5)), 'the capture worker claims it, with the source''s hosts');
SELECT test.ok((SELECT (intelligence.finish_web_capture('a0000000-0000-0000-0000-0000000c4001', 'captured', NULL, 'robots.txt allows', 200,
                 'https://news.zz.test/story/1', now(),
                 jsonb_build_object('ref', 'worm://evidence/a0000000-0000-0000-0000-000000000000/' || encode(digest('warc', 'sha256'), 'hex'),
                                    'sha256', encode(digest('warc', 'sha256'), 'hex'), 'size', 4, 'backend', 'fs'),
                 jsonb_build_object('ref', 'worm://evidence/a0000000-0000-0000-0000-000000000000/' || encode(digest('png', 'sha256'), 'hex'),
                                    'sha256', encode(digest('png', 'sha256'), 'hex'), 'size', 3, 'backend', 'fs'))) ->> 'status' = 'captured'),
  'the worker registers the WARC and the screenshot');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000004');
SELECT test.ok((SELECT count(*) = 2 AND bool_and(e.capture_id = 'a0000000-0000-0000-0000-0000000c4001' AND e.acquired_by = '11111111-0000-0000-0000-000000000004'
                    AND x.action = 'registered' AND x.observed_sha256 = e.sha256)
                  FROM intelligence.evidence_items e JOIN intelligence.custody_events x ON x.evidence_id = e.id
                 WHERE e.capture_id IS NOT NULL), 'both are evidence of the case, hashed into custody at registration');
SELECT test.ok((SELECT status = 'captured' AND warc_evidence_id IS NOT NULL AND screenshot_evidence_id IS NOT NULL FROM intelligence.web_captures
                 WHERE id = 'a0000000-0000-0000-0000-0000000c4001'), 'the capture is finished');
SELECT test.ok((SELECT media_type FROM intelligence.evidence_items WHERE id = (SELECT warc_evidence_id FROM intelligence.web_captures
                 WHERE id = 'a0000000-0000-0000-0000-0000000c4001')) = 'application/warc', 'the WARC is recorded as such');
SELECT test.ok((SELECT count(*) FROM compliance.stored_objects WHERE purpose = 'evidence' AND ref LIKE 'worm://evidence/a0000000-0000-0000-0000-000000000000/%') >= 2,
  'its objects are recorded for retention and deletion');
-- The legal pack is withdrawn: a queued capture is refused when claimed.
INSERT INTO intelligence.web_captures (id, tenant_id, workspace_id, case_id, url, reason, public_source_id, legal_rule, requested_by)
VALUES ('a0000000-0000-0000-0000-0000000c4002', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
        'a0000000-0000-0000-0000-0000000ca400', 'https://news.zz.test/story/2', 'Preserve the follow-up', gen_random_uuid(), '{}', '11111111-0000-0000-0000-000000000004');
RESET ROLE;
SET LOCAL session_replication_role = replica;
UPDATE national.jurisdiction_profiles SET review_status = 'withdrawn' WHERE profile_type = 'evidence' AND jurisdiction_id = 'd0000000-0000-0000-0000-000000000001';
SET LOCAL session_replication_role = origin;
SELECT pg_temp.worker();
SELECT test.ok(NOT EXISTS (SELECT 1 FROM intelligence.claim_web_captures(5)), 'a capture the legal pack no longer allows is not run');
RESET ROLE;
SELECT test.ok((SELECT status = 'refused' AND reason_code = 'no_longer_permitted' FROM intelligence.web_captures WHERE id = 'a0000000-0000-0000-0000-0000000c4002'),
  'it is refused, with its reason');
SELECT pg_temp.act('11111111-0000-0000-0000-000000004002');
SELECT test.ok((SELECT count(*) FROM intelligence.web_captures) = 0, 'captures are case material: nobody without access sees them');

-- ---------------------------------------------------------------- feed licences
SELECT pg_temp.act('11111111-0000-0000-0000-000000004003');
SELECT test.fails($$UPDATE intelligence.sources SET collection_enabled = true WHERE id = 'a0000000-0000-0000-0000-0000000040a1'$$,
  '23514', 'collection from a licensed feed without a recorded licence is refused');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO intelligence.feed_licences (tenant_id, workspace_id, source_id, licensor, licence_reference, licence_terms, permitted_uses, valid_from, recorded_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000040a1', 'Testland Wire',
          'LIC-2026-7', 'Internal monitoring only', '{monitoring}', current_date, '11111111-0000-0000-0000-000000000003')$$,
  '42501', 'only the workspace''s administrators record licences');
SELECT pg_temp.act('11111111-0000-0000-0000-000000004003');
SELECT test.succeeds($$INSERT INTO intelligence.feed_licences (id, tenant_id, workspace_id, source_id, licensor, licence_reference, licence_terms, permitted_uses,
    valid_from, valid_until, recorded_by)
  VALUES ('a0000000-0000-0000-0000-0000000f4001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
          'a0000000-0000-0000-0000-0000000040a1', 'Testland Wire', 'LIC-2026-7', 'Internal monitoring and case evidence; no redistribution',
          '{monitoring,case_evidence}', current_date, current_date + 365, '11111111-0000-0000-0000-000000000003')$$,
  'the administrator records the feed''s licence');
SELECT test.succeeds($$UPDATE intelligence.sources SET collection_enabled = true WHERE id = 'a0000000-0000-0000-0000-0000000040a1'$$,
  'collection is switched on under the licence');
SELECT test.fails($$UPDATE intelligence.feed_licences SET licence_terms = 'Anything goes' WHERE id = 'a0000000-0000-0000-0000-0000000f4001'$$,
  '42501', 'a licence is never edited');
SELECT test.fails($$UPDATE intelligence.feed_licences SET status = 'expired' WHERE id = 'a0000000-0000-0000-0000-0000000f4001'$$,
  '42501', 'licences expire by date, not by hand');
RESET ROLE;
INSERT INTO intelligence.collection_runs (tenant_id, workspace_id, source_id, public_source_id, collector_type, outcome, started_at)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000040a1',
        'f0000000-0000-0000-0000-0000000040f2', 'feed', 'collected', now() - interval '1 minute');
SELECT test.ok((SELECT bool_and(feed_licence_id = 'a0000000-0000-0000-0000-0000000f4001') FROM intelligence.collection_runs
                 WHERE source_id = 'a0000000-0000-0000-0000-0000000040a1'), 'each collection run records the licence it ran under');
SELECT pg_temp.act('11111111-0000-0000-0000-000000004003');
SELECT test.succeeds($$UPDATE intelligence.feed_licences SET status = 'revoked', revoke_reason = 'Agreement terminated by the licensor'
  WHERE id = 'a0000000-0000-0000-0000-0000000f4001'$$, 'the licence is revoked');
SELECT test.ok((SELECT NOT collection_enabled FROM intelligence.sources WHERE id = 'a0000000-0000-0000-0000-0000000040a1'),
  'and collection from the feed stops');

-- ---------------------------------------------------------------- exports to customers' systems
SELECT test.fails($$INSERT INTO intelligence.case_webhook_endpoints (tenant_id, workspace_id, name, system_kind, url, secret_ref, event_types, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'SIEM', 'siem', 'http://siem.example.test/hook',
          'vault://tenant-a/siem', '{intelligence.case.exported}', '11111111-0000-0000-0000-000000004003')$$,
  '23514', 'an endpoint is reached over https only');
SELECT test.fails($$INSERT INTO intelligence.case_webhook_endpoints (tenant_id, workspace_id, name, system_kind, url, secret_ref, event_types, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'SIEM', 'siem', 'https://siem.example.test/hook',
          'vault://tenant-a/siem', '{intelligence.case_note.mentioned}', '11111111-0000-0000-0000-000000004003')$$,
  '23514', 'only case events of the export vocabulary are sent');
SELECT test.succeeds($$INSERT INTO intelligence.case_webhook_endpoints (id, tenant_id, workspace_id, name, system_kind, url, secret_ref, event_types, created_by)
  VALUES ('a0000000-0000-0000-0000-0000000d4001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'SIEM', 'siem',
          'https://siem.example.test/hook', 'vault://tenant-a/siem', '{intelligence.case.exported,intelligence.evidence.integrity_failed}',
          '11111111-0000-0000-0000-000000000003')$$,
  'the administrator registers the SIEM endpoint, with a vault reference to its secret');
SELECT test.fails($$UPDATE intelligence.case_webhook_endpoints SET status = 'paused' WHERE id = 'a0000000-0000-0000-0000-0000000d4001'$$,
  '23514', 'pausing an endpoint needs a reason');
RESET ROLE;
INSERT INTO events.outbox (id, tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
VALUES ('a0000000-0000-0000-0000-0000000eb401', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'intelligence.case.exported',
        'case', 'a0000000-0000-0000-0000-0000000ca400', 'user', '11111111-0000-0000-0000-000000000003',
        '{"case_id": "a0000000-0000-0000-0000-0000000ca400", "export_id": "a0000000-0000-0000-0000-0000000ee401", "item_count": 2, "purpose": "Court disclosure for the hearing"}'),
       ('a0000000-0000-0000-0000-0000000eb402', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'intelligence.case.opened',
        'case', 'a0000000-0000-0000-0000-0000000ca400', 'user', '11111111-0000-0000-0000-000000000003', '{"case_id": "a0000000-0000-0000-0000-0000000ca400"}');
SELECT pg_temp.worker();
SELECT test.ok(intelligence.enqueue_case_webhooks('a0000000-0000-0000-0000-0000000eb401') = 1
               AND intelligence.enqueue_case_webhooks('a0000000-0000-0000-0000-0000000eb401') = 0
               AND intelligence.enqueue_case_webhooks('a0000000-0000-0000-0000-0000000eb402') = 0,
  'an event the endpoint wants is queued once; others are not');
CREATE TEMP TABLE d40 AS SELECT * FROM intelligence.claim_case_webhooks(10);
SELECT test.ok((SELECT count(*) = 1 AND bool_and(payload -> 'data' = '{"case_id": "a0000000-0000-0000-0000-0000000ca400", "export_id": "a0000000-0000-0000-0000-0000000ee401", "item_count": 2}'
                    AND secret_ref = 'vault://tenant-a/siem') FROM d40), 'the delivery carries identifiers and counts, never free text such as the purpose');
SELECT test.ok(NOT EXISTS (SELECT 1 FROM intelligence.claim_case_webhooks(10)), 'a claimed delivery is not claimed twice at once');
SELECT test.ok(intelligence.record_case_webhook_attempt((SELECT delivery_id FROM d40), 503, 'unavailable', NULL) = 'retry', 'a 5xx answer is retried');
SELECT test.ok(intelligence.record_case_webhook_attempt((SELECT delivery_id FROM d40), 400, 'bad request', NULL) = 'given_up', 'a 4xx answer is given up');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.fails($$SELECT intelligence.enqueue_case_webhooks('a0000000-0000-0000-0000-0000000eb401')$$, '42501', 'but not by the API');
RESET ROLE;

-- ---------------------------------------------------------------- the case assistant
SET LOCAL session_replication_role = replica;
INSERT INTO intelligence.findings (id, tenant_id, workspace_id, case_id, statement, confidence, consequential, status, created_by, reviewed_by, reviewed_at)
VALUES ('a0000000-0000-0000-0000-0000000f4401', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400',
        'The rumour started from three linked accounts.', 'moderate', true, 'released', '11111111-0000-0000-0000-000000004001', '11111111-0000-0000-0000-000000000003', now()),
       ('a0000000-0000-0000-0000-0000000f4402', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400',
        'Unreviewed idea.', 'low', true, 'draft', '11111111-0000-0000-0000-000000004001', NULL, NULL),
       ('a0000000-0000-0000-0000-0000000f4403', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca401',
        'Another case''s finding.', 'high', true, 'released', '11111111-0000-0000-0000-000000000003', '11111111-0000-0000-0000-000000004001', now());
SET LOCAL session_replication_role = origin;
SELECT pg_temp.act('11111111-0000-0000-0000-000000004001');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'case_question', '{"brief": "Who started the rumour?", "case_id": "a0000000-0000-0000-0000-0000000ca401"}')$$,
  '23514', 'the assistant is never asked about a case the requester cannot see');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'briefing_note', '{"brief": "Brief the minister", "case_id": "a0000000-0000-0000-0000-0000000ca400", "finding_ids": ["a0000000-0000-0000-0000-0000000f4402"]}')$$,
  '23514', 'a briefing draft uses released findings only');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'briefing_note', '{"brief": "Brief the minister", "case_id": "a0000000-0000-0000-0000-0000000ca400", "finding_ids": ["a0000000-0000-0000-0000-0000000f4403"]}')$$,
  '23514', 'nor findings of another case');
SELECT test.succeeds($$INSERT INTO ai.tasks (id, tenant_id, workspace_id, task_type, input)
  VALUES ('a0000000-0000-0000-0000-0000000a4001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'case_question', '{"brief": "Who started the rumour?", "case_id": "a0000000-0000-0000-0000-0000000ca400"}')$$,
  'an analyst with access asks the case a question');
SELECT test.ok((SELECT case_id = 'a0000000-0000-0000-0000-0000000ca400' AND requires_review FROM ai.tasks WHERE id = 'a0000000-0000-0000-0000-0000000a4001'),
  'the task is bound to its case and its answer needs review');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'observation_summary', '{"brief": "Summarise", "collection_task_id": "a0000000-0000-0000-0000-000000000099", "case_id": "a0000000-0000-0000-0000-0000000ca400"}')$$,
  '23514', 'other task types never name a case');
SELECT test.fails($$INSERT INTO intelligence.case_notes (tenant_id, workspace_id, case_id, body, author_id, ai_task_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400',
          'Accepted answer', '11111111-0000-0000-0000-000000004001', 'a0000000-0000-0000-0000-0000000a4001')$$,
  '23514', 'an answer not yet approved is not accepted into the case');
SELECT pg_temp.act('11111111-0000-0000-0000-000000004002');
SELECT test.ok((SELECT count(*) FROM ai.tasks WHERE case_id IS NOT NULL) = 0, 'a task about a case is invisible to anyone without access to the case');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.ok((SELECT count(*) FROM ai.tasks WHERE id = 'a0000000-0000-0000-0000-0000000a4001') = 1, 'and visible to the case''s lead');
-- The runner reads as the requester: as the worker in the requester's context, only this case's records are visible.
RESET ROLE;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000004001');
SELECT test.ok((SELECT count(*) FROM intelligence.findings WHERE case_id = 'a0000000-0000-0000-0000-0000000ca401') = 0
               AND (SELECT count(*) FROM intelligence.findings WHERE case_id = 'a0000000-0000-0000-0000-0000000ca400') = 2,
  'retrieval for the requester never reaches another case');
RESET ROLE;
-- A case under an authorisation for named individuals is not sent to AI.
INSERT INTO intelligence.legal_authorisations (id, tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose,
  permitted_modules, permits_individuals, subject_scope, valid_from, valid_until, status, recorded_by, verified_by, verified_at, document_ref)
VALUES ('a0000000-0000-0000-0000-0000000f0401', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
        'WARRANT-40', 'Statute 12 s.4', 'High Court', 'Investigate threats', '{crime_intel,evidence}', true, 'Named suspects',
        current_date - 10, current_date + 20, 'active', '11111111-0000-0000-0000-000000000003', '11111111-0000-0000-0000-000000000004', now(), 'vault://docs/warrant-40');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, authorisation_id, lead_investigator)
VALUES ('a0000000-0000-0000-0000-0000000ca402', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '2026-402',
        'crime_intelligence', 'Threats', 'a0000000-0000-0000-0000-0000000f0401', '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'case_summary', '{"brief": "Summarise the case", "case_id": "a0000000-0000-0000-0000-0000000ca402"}')$$,
  '23514', 'a case under an authorisation for named individuals is not sent to an AI provider');

-- ---------------------------------------------------------------- briefing notes
SELECT pg_temp.act('11111111-0000-0000-0000-000000004001');
SELECT test.fails($$INSERT INTO intelligence.briefing_notes (tenant_id, workspace_id, case_id, title, finding_ids, body, body_sha256, language, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400', 'Briefing',
          '{a0000000-0000-0000-0000-0000000f4402}', 'A briefing from a draft finding', repeat('0', 64), 'en', '11111111-0000-0000-0000-000000004001')$$,
  '23514', 'a briefing note is drafted from released findings only');
SELECT test.succeeds($$INSERT INTO intelligence.briefing_notes (id, tenant_id, workspace_id, case_id, title, finding_ids, body, body_sha256, language, created_by)
  VALUES ('a0000000-0000-0000-0000-0000000b4001', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca400',
          'Ballot rumours: briefing', '{a0000000-0000-0000-0000-0000000f4401}', 'The rumour started from three linked accounts.', repeat('0', 64), 'en',
          '11111111-0000-0000-0000-000000004001')$$,
  'an analyst drafts a briefing note from a released finding');
SELECT test.ok((SELECT body_sha256 = encode(digest('The rumour started from three linked accounts.', 'sha256'), 'hex') AND status = 'draft'
                  FROM intelligence.briefing_notes WHERE id = 'a0000000-0000-0000-0000-0000000b4001'), 'the database hashes its text');
SELECT test.fails($$UPDATE intelligence.briefing_notes SET status = 'submitted' WHERE id = 'a0000000-0000-0000-0000-0000000b4001'$$,
  '23514', 'a briefing note is submitted only with its report version and review request');
-- The editor creates the report item and asks for review (as the content endpoints do).
SELECT pg_temp.act('11111111-0000-0000-0000-000000004004');
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id) VALUES
  ('a0000000-0000-0000-0000-0000000a5401', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'report', 'a0000000-0000-0000-0000-0000000000a1');
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language) VALUES
  ('a0000000-0000-0000-0000-0000000a5402', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000a5401', 1,
   'Ballot rumours: briefing', 'The rumour started from three linked accounts.', 'en');
INSERT INTO editorial.review_requests (id, tenant_id, workspace_id, version_id, note) VALUES
  ('a0000000-0000-0000-0000-0000000a5403', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000a5402',
   'Briefing note from case 2026-400');
SELECT test.succeeds($$UPDATE intelligence.briefing_notes SET status = 'submitted', asset_id = 'a0000000-0000-0000-0000-0000000a5401',
    version_id = 'a0000000-0000-0000-0000-0000000a5402', review_request_id = 'a0000000-0000-0000-0000-0000000a5403' WHERE id = 'a0000000-0000-0000-0000-0000000b4001'$$,
  'the briefing note is submitted for editorial approval');
SELECT test.fails($$UPDATE intelligence.briefing_notes SET status = 'draft' WHERE id = 'a0000000-0000-0000-0000-0000000b4001'$$,
  '23514', 'a submitted note does not go back to draft');
SELECT test.fails($$UPDATE intelligence.briefing_notes SET body = 'Rewritten' WHERE id = 'a0000000-0000-0000-0000-0000000b4001'$$,
  '42501', 'a briefing note''s text never changes');

-- ---------------------------------------------------------------- renewals
RESET ROLE;
SELECT test.fails($$INSERT INTO intelligence.legal_authorisations (tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose,
    permitted_modules, permits_individuals, subject_scope, valid_from, valid_until, recorded_by, document_ref, renews_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'WARRANT-40-R0', 'Statute 12 s.4', 'High Court', 'Investigate threats',
          '{crime_intel,evidence}', true, 'Named suspects', current_date + 20, current_date + 10, '11111111-0000-0000-0000-000000000003',
          'vault://docs/warrant-40-r0', 'a0000000-0000-0000-0000-0000000f0401')$$,
  '23514', 'a renewal ends after what it renews');
INSERT INTO intelligence.legal_authorisations (id, tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose,
  permitted_modules, permits_individuals, subject_scope, valid_from, valid_until, recorded_by, document_ref, renews_id)
VALUES ('a0000000-0000-0000-0000-0000000f0402', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'WARRANT-40-R1',
        'Statute 12 s.4', 'High Court', 'Investigate threats', '{crime_intel,evidence}', true, 'Named suspects', current_date + 20, current_date + 110,
        '11111111-0000-0000-0000-000000000003', 'vault://docs/warrant-40-r1', 'a0000000-0000-0000-0000-0000000f0401');
SELECT test.fails($$INSERT INTO intelligence.legal_authorisations (tenant_id, workspace_id, reference, legal_basis, issuing_authority, purpose,
    permitted_modules, permits_individuals, subject_scope, valid_from, valid_until, recorded_by, document_ref, renews_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'WARRANT-40-R2', 'Statute 12 s.4', 'High Court', 'Investigate threats',
          '{crime_intel,evidence}', true, 'Named suspects', current_date + 20, current_date + 110, '11111111-0000-0000-0000-000000000003',
          'vault://docs/warrant-40-r2', 'a0000000-0000-0000-0000-0000000f0401')$$,
  '23514', 'one open renewal at a time');
SELECT pg_temp.worker();
SELECT test.ok((SELECT intelligence.check_authorisation_expiry() @> '[{"authorisation_id": "a0000000-0000-0000-0000-0000000f0401", "threshold_days": 30}]'),
  'a pending renewal does not stop the reminders');
RESET ROLE;
SET LOCAL session_replication_role = replica;
UPDATE intelligence.legal_authorisations SET status = 'active', verified_by = '11111111-0000-0000-0000-000000000004', verified_at = now()
 WHERE id = 'a0000000-0000-0000-0000-0000000f0402';
DELETE FROM intelligence.authorisation_expiry_notices WHERE authorisation_id = 'a0000000-0000-0000-0000-0000000f0401';
SET LOCAL session_replication_role = origin;
SELECT pg_temp.worker();
SELECT test.ok(NOT (SELECT intelligence.check_authorisation_expiry() @> '[{"authorisation_id": "a0000000-0000-0000-0000-0000000f0401"}]'),
  'an active renewal covering the end date stops the reminders');
RESET ROLE;
SELECT test.fails($$UPDATE intelligence.legal_authorisations SET renews_id = NULL, status = 'revoked', revoke_reason = 'Detach the renewal'
  WHERE id = 'a0000000-0000-0000-0000-0000000f0402'$$, '23514', 'what a renewal renews never changes');

ROLLBACK;
