-- M21 workstream C (migration 0048): the structured document of a version
-- and its hash, the media library (rights, expiry, required alternative
-- text, the processing queue, renditions and captions), media on versions,
-- templates and the crisis kit with the two-person rule, and the style guide.
BEGIN;
-- ---------------------------------------------------------------- fixtures
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id)
VALUES ('41000000-0000-0000-0000-0000000000a1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'press_release',
        'a0000000-0000-0000-0000-0000000000a1');

-- ================================================================ 1. the document and its hash
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language, document)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '41000000-0000-0000-0000-0000000000a1', 1, 'T', 'x', 'en',
          '{"type":"doc","schema":1,"blocks":[{"id":"b1","type":"script","text":[]}]}')$$, '23514', 'an unknown node type is refused');
SELECT test.fails($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language, document)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '41000000-0000-0000-0000-0000000000a1', 1, 'T', 'x', 'en',
          '{"type":"doc","schema":1,"blocks":[{"id":"b1","type":"paragraph","text":[{"type":"text","text":"x","marks":[{"type":"link","href":"javascript:alert(1)"}]}]}]}')$$,
  '23514', 'a javascript: link is refused');
SELECT test.fails($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language, document)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '41000000-0000-0000-0000-0000000000a1', 1, 'T', 'x', 'en',
          '{"type":"doc","schema":1,"blocks":[{"id":"b1","type":"paragraph","html":"<b>x</b>","text":[]}]}')$$, '23514', 'raw HTML is refused');
SELECT test.fails($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language, document)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '41000000-0000-0000-0000-0000000000a1', 1, 'T', 'x', 'xx',
          '{"type":"doc","schema":1,"blocks":[]}')$$, '23514', 'a structured version is in one of the tenant''s configured languages');
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language, document)
VALUES ('41000000-0000-0000-0000-0000000000b1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        '41000000-0000-0000-0000-0000000000a1', 1, 'Notice', 'Boil water.', 'en',
        '{"type":"doc","schema":1,"blocks":[{"id":"b1","type":"paragraph","text":[{"type":"text","text":"Boil water.","marks":[{"type":"bold"}]}]}]}');
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language, document)
VALUES ('41000000-0000-0000-0000-0000000000b2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        '41000000-0000-0000-0000-0000000000a1', 1, 'Notice', 'Boil water.', 'en',
        '{"type":"doc","schema":1,"blocks":[{"id":"b1","type":"paragraph","text":[{"type":"text","text":"Boil water."}]}]}');
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language)
VALUES ('41000000-0000-0000-0000-0000000000b3', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001',
        '41000000-0000-0000-0000-0000000000a1', 1, 'Notice', 'Boil water.', 'en');
RESET ROLE;
SELECT test.ok((SELECT a.content_sha256 <> b.content_sha256 FROM content.versions a, content.versions b
                 WHERE a.id = '41000000-0000-0000-0000-0000000000b1' AND b.id = '41000000-0000-0000-0000-0000000000b2'),
  'the same text with different formatting has a different hash: an approval binds to the structure');
SELECT test.ok((SELECT content_sha256 = encode(digest('Notice' || E'\x1f' || 'Boil water.', 'sha256'), 'hex')
                  FROM content.versions WHERE id = '41000000-0000-0000-0000-0000000000b3'),
  'a version without a document keeps migration 0005''s hash');
SELECT test.ok((SELECT version_number = 3 FROM content.versions WHERE id = '41000000-0000-0000-0000-0000000000b3'), 'versions are still numbered by the database');

-- ================================================================ 2. the media library
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO content.media_assets (tenant_id, workspace_id, storage_key, media_type, content_sha256, title, rights_holder, licence, mime_type, size_bytes, storage_backend)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'k1', 'image', repeat('a', 64), 'Map', 'Ministry', 'Own work', 'image/png', 10, 'fs')$$,
  '23514', 'an image needs alternative text');
SELECT test.fails($$INSERT INTO content.media_assets (tenant_id, workspace_id, storage_key, media_type, content_sha256, title, alt_text, licence, mime_type, size_bytes, storage_backend)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'k1', 'image', repeat('a', 64), 'Map', 'A map', 'Own work', 'image/png', 10, 'fs')$$,
  '23514', 'media name their rights holder');
SELECT test.fails($$INSERT INTO content.media_assets (tenant_id, workspace_id, storage_key, media_type, content_sha256, title, alt_text, rights_holder, licence, mime_type, size_bytes, storage_backend)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'k1', 'image', repeat('a', 64), 'Logo', 'Logo', 'Ministry', 'Own work', 'image/svg+xml', 10, 'fs')$$,
  '23514', 'SVG (which can carry script) is not accepted');
SELECT test.fails($$INSERT INTO content.media_assets (tenant_id, workspace_id, storage_key, media_type, content_sha256, title, alt_text, rights_holder, licence, mime_type, size_bytes, storage_backend)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'k1', 'video', repeat('a', 64), 'Clip', 'Clip', 'Ministry', 'Own work', 'image/png', 10, 'fs')$$,
  '23514', 'the declared kind matches the sniffed type');
SELECT test.fails($$INSERT INTO content.media_assets (tenant_id, workspace_id, storage_key, media_type, content_sha256, title, alt_text, rights_holder, licence, rights_expires_at, mime_type, size_bytes, storage_backend)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'k1', 'image', repeat('a', 64), 'Map', 'A map', 'Agency', 'Licensed', now() - interval '1 day', 'image/png', 10, 'fs')$$,
  '23514', 'media whose rights have expired are not added');
INSERT INTO content.media_assets (id, tenant_id, workspace_id, storage_key, media_type, content_sha256, title, alt_text, tags, rights_holder, licence, rights_expires_at,
                                  mime_type, size_bytes, storage_backend)
VALUES ('41000000-0000-0000-0000-0000000000c1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'worm://media/x/1', 'image',
        repeat('b', 64), 'District map', 'Map of the north district', '{water,north}', 'Ministry of Water', 'Own work', now() + interval '1 hour', 'image/png', 2048, 'fs');
INSERT INTO content.media_assets (id, tenant_id, workspace_id, storage_key, media_type, content_sha256, title, alt_text, rights_holder, licence, mime_type, size_bytes, storage_backend)
VALUES ('41000000-0000-0000-0000-0000000000c2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'worm://media/x/2', 'video',
        repeat('c', 64), 'Briefing', 'The minister explains the notice', 'Ministry', 'Own work', 'video/mp4', 4096, 'fs');
SELECT test.ok((SELECT status = 'processing' AND width IS NULL AND uploaded_by = '11111111-0000-0000-0000-000000000001'
                  FROM content.media_assets WHERE id = '41000000-0000-0000-0000-0000000000c1'),
  'an upload starts processing, unmeasured, with the uploader recorded by the database');
SELECT test.fails($$UPDATE content.media_assets SET status = 'ready' WHERE id = '41000000-0000-0000-0000-0000000000c1'$$, '42501',
  'people do not mark media ready');
SELECT test.fails($$UPDATE content.media_assets SET storage_key = 'other' WHERE id = '41000000-0000-0000-0000-0000000000c1'$$, '42501',
  'the stored file never changes (no privilege)');
SELECT test.succeeds($$UPDATE content.media_assets SET tags = '{water,north,map}', alt_text = 'Map of the north district, affected streets shaded'
  WHERE id = '41000000-0000-0000-0000-0000000000c1'$$, 'tags and alternative text can be improved');
SELECT test.fails($$UPDATE content.media_assets SET alt_text = '' WHERE id = '41000000-0000-0000-0000-0000000000c1'$$, '23514',
  'alternative text cannot be removed');
SELECT test.fails($$INSERT INTO content.media_renditions (tenant_id, workspace_id, media_id, target, mime_type, size_bytes, storage_key, content_sha256)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '41000000-0000-0000-0000-0000000000c1', 'x', 'image/jpeg', 1, 'k', repeat('d', 64))$$,
  '42501', 'people do not write renditions');
SELECT test.fails($$SELECT * FROM content.next_media_job(60)$$, '42501', 'nor take processing jobs');
RESET ROLE;
SELECT test.ok((SELECT count(*) = 2 FROM content.media_jobs WHERE media_id IN ('41000000-0000-0000-0000-0000000000c1', '41000000-0000-0000-0000-0000000000c2')
                   AND status = 'queued'), 'each upload queues one processing job');

-- the worker processes the image
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
CREATE TEMP TABLE j41 AS SELECT * FROM content.next_media_job(60);
GRANT SELECT ON j41 TO PUBLIC;
SELECT test.ok((SELECT count(*) = 1 AND min(attempts) = 1 FROM j41), 'the worker leases the oldest job');
SELECT test.ok((SELECT count(*) = 1 FROM content.next_media_job(60)), 'a second worker gets the next job, never the leased one');
RESET ROLE;
SELECT test.ok((SELECT count(*) = 2 FROM content.media_jobs WHERE status = 'running' AND tenant_id = 'a0000000-0000-0000-0000-000000000000'),
  'both jobs are running');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', NULL);
SELECT test.succeeds($$INSERT INTO content.media_renditions (tenant_id, workspace_id, media_id, target, mime_type, width, height, size_bytes, storage_key, content_sha256)
  SELECT tenant_id, workspace_id, media_id, 'instagram', 'image/jpeg', 1080, 1080, 900, 'worm://media/x/r1', repeat('e', 64) FROM j41$$,
  'the worker records a rendition while the media are processed');
SELECT test.fails($$UPDATE content.media_assets SET alt_text = 'changed by worker' FROM j41 WHERE content.media_assets.id = j41.media_id$$, '42501',
  'the worker cannot change what people described (no privilege)');
SELECT test.succeeds($$UPDATE content.media_assets SET status = 'ready', width = 2000, height = 1400 FROM j41 WHERE content.media_assets.id = j41.media_id$$,
  'the worker marks the media ready with their measurements');
SELECT test.ok((SELECT content.finish_media_job(job_id, true, NULL) = 'done' FROM j41), 'and ends the job');
SELECT test.fails($$INSERT INTO content.media_renditions (tenant_id, workspace_id, media_id, target, mime_type, size_bytes, storage_key, content_sha256)
  SELECT tenant_id, workspace_id, media_id, 'x', 'image/jpeg', 1, 'k', repeat('f', 64) FROM j41$$, '23514', 'no rendition after processing ended');
RESET ROLE;
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT queued = 1 AND oldest_seconds >= 0 FROM content.media_queue_stats()), 'the queue counts what is left, for the alert');
RESET ROLE;

-- captions
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO content.media_captions (tenant_id, workspace_id, media_id, language, kind, cue_count, size_bytes, storage_key, content_sha256)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', (SELECT media_id FROM j41), 'en', 'captions', 1, 10, 'k', repeat('1', 64))$$,
  '23514', 'captions belong to a video');
SELECT test.fails($$INSERT INTO content.media_captions (tenant_id, workspace_id, media_id, language, kind, cue_count, size_bytes, storage_key, content_sha256)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '41000000-0000-0000-0000-0000000000c2', 'de', 'subtitles', 1, 10, 'k', repeat('1', 64))$$,
  '23514', 'subtitles are in one of the tenant''s configured languages');
SELECT test.succeeds($$INSERT INTO content.media_captions (tenant_id, workspace_id, media_id, language, kind, cue_count, size_bytes, storage_key, content_sha256)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '41000000-0000-0000-0000-0000000000c2', 'en', 'captions', 12, 800, 'k', repeat('1', 64))$$,
  'captions in a configured language are added to the video');

-- ================================================================ 3. media on versions
SELECT test.fails($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language, document)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '41000000-0000-0000-0000-0000000000a1', 1, 'T', 'x', 'en',
          '{"type":"doc","schema":1,"blocks":[{"id":"m1","type":"media","media_id":"41000000-0000-0000-0000-0000000000c2","alt":"Clip"}]}')$$,
  '23514', 'media still processing cannot go on a version');
SELECT test.fails($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language, document)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '41000000-0000-0000-0000-0000000000a1', 1, 'T', 'x', 'en',
          '{"type":"doc","schema":1,"blocks":[{"id":"m1","type":"media","media_id":"41000000-0000-0000-0000-0000000000c1","alt":"  "}]}')$$,
  '23514', 'an image on a version has alternative text');
SELECT test.succeeds($$INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language, document)
  VALUES ('41000000-0000-0000-0000-0000000000b4', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '41000000-0000-0000-0000-0000000000a1', 1,
          'Notice', 'Boil water.', 'en',
          '{"type":"doc","schema":1,"blocks":[{"id":"b1","type":"paragraph","text":[{"type":"text","text":"Boil water."}]},{"id":"m1","type":"media","media_id":"41000000-0000-0000-0000-0000000000c1","alt":"Map of the north district"}]}')$$,
  'a ready image with alternative text goes on a version');
SELECT test.ok((SELECT count(*) = 1 AND min(position) = 1 AND min(media_sha256) = repeat('b', 64) AND min(block_id) = 'm1'
                  FROM content.version_media WHERE version_id = '41000000-0000-0000-0000-0000000000b4'),
  'the version''s media are recorded from its document, with the file''s hash');
SELECT test.fails($$DELETE FROM content.version_media WHERE version_id = '41000000-0000-0000-0000-0000000000b4'$$, '42501', 'and never removed');

-- ================================================================ 4. templates and the crisis kit
SELECT test.fails($$INSERT INTO content.templates (tenant_id, workspace_id, kind, name, language, document, body)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'holding_statement', 'Flood', 'en',
          '{"type":"doc","schema":1,"blocks":[]}', 'We are aware')$$, '23514', 'a holding statement names its crisis scenario');
SELECT test.succeeds($$INSERT INTO content.templates (id, tenant_id, workspace_id, kind, name, scenario, language, title, document, body)
  VALUES ('41000000-0000-0000-0000-0000000000d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'holding_statement',
          'Flooding: first hour', 'Flooding', 'en', 'Flooding in the district',
          '{"type":"doc","schema":1,"blocks":[{"id":"b1","type":"paragraph","text":[{"type":"text","text":"We are aware of flooding and will update within the hour."}]}]}',
          'We are aware of flooding and will update within the hour.')$$, 'the author writes a holding statement for a scenario');
SELECT test.ok((SELECT status = 'draft' AND created_by = '11111111-0000-0000-0000-000000000001' FROM content.templates WHERE id = '41000000-0000-0000-0000-0000000000d1'),
  'it starts as a draft');
SELECT test.fails($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language, template_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '41000000-0000-0000-0000-0000000000a1', 1, 'T', 'x', 'en',
          '41000000-0000-0000-0000-0000000000d1')$$, '23514', 'content is not made from a template that is not approved');
SELECT test.fails($$UPDATE content.templates SET status = 'approved' WHERE id = '41000000-0000-0000-0000-0000000000d1'$$, '42501',
  'a content creator does not approve templates');
SELECT test.fails($$UPDATE content.templates SET body = 'changed' WHERE id = '41000000-0000-0000-0000-0000000000d1'$$, '42501',
  'a template''s text never changes (no privilege)');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.succeeds($$UPDATE content.templates SET status = 'approved' WHERE id = '41000000-0000-0000-0000-0000000000d1'$$,
  'a second person holding approval.decide approves it');
SELECT test.ok((SELECT approved_by = '11111111-0000-0000-0000-000000000002' AND approved_at IS NOT NULL FROM content.templates
                 WHERE id = '41000000-0000-0000-0000-0000000000d1'), 'the approver is recorded by the database');
SELECT test.succeeds($$INSERT INTO content.templates (id, tenant_id, workspace_id, kind, name, scenario, language, document, body, supersedes_id)
  VALUES ('41000000-0000-0000-0000-0000000000d2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'holding_statement',
          'Flooding: first hour (2)', 'Flooding', 'en', '{"type":"doc","schema":1,"blocks":[]}', 'We are aware of flooding.', '41000000-0000-0000-0000-0000000000d1')$$,
  'the editorial manager drafts a replacement');
SELECT test.fails($$UPDATE content.templates SET status = 'approved' WHERE id = '41000000-0000-0000-0000-0000000000d2'$$, '42501',
  'the author of a template cannot approve it (two-person rule)');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.succeeds($$INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language, document, template_id)
  SELECT '41000000-0000-0000-0000-0000000000b5', tenant_id, workspace_id, '41000000-0000-0000-0000-0000000000a1', 1, title, body, language, document, id
    FROM content.templates WHERE id = '41000000-0000-0000-0000-0000000000d1'$$, 'content is made from the approved holding statement');
SELECT test.ok((SELECT status = 'draft' FROM content.assets WHERE id = '41000000-0000-0000-0000-0000000000a1'),
  'and is still a draft: it goes through review and approval before publication');
SELECT test.fails($$UPDATE content.templates SET status = 'retired' WHERE id = '41000000-0000-0000-0000-0000000000d1'$$, '23514',
  'retiring a template says why');
SELECT test.succeeds($$UPDATE content.templates SET status = 'retired', retired_reason = 'The scenario plan changed' WHERE id = '41000000-0000-0000-0000-0000000000d1'$$,
  'a template is retired with a reason');

-- ================================================================ 5. the style guide
SELECT test.fails($$INSERT INTO content.style_guides (tenant_id, workspace_id, name, rules)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'House style', '{}')$$, '42501',
  'a content creator does not set the style guide');
SELECT test.succeeds($$INSERT INTO content.style_checks (tenant_id, workspace_id, version_id, result, error_count, warning_count)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '41000000-0000-0000-0000-0000000000b4', '{"issues":[]}', 0, 0)$$,
  'but records a style check of a version');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.succeeds($$INSERT INTO content.style_guides (tenant_id, workspace_id, name, rules)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'House style', '{"max_sentence_words": 25}')$$,
  'the editorial manager sets it');
SELECT test.succeeds($$INSERT INTO content.style_guides (tenant_id, workspace_id, name, rules)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'House style', '{"max_sentence_words": 20}')$$,
  'and changes it');
SELECT test.ok((SELECT array_agg(revision ORDER BY revision) = '{1,2}' FROM content.style_guides WHERE workspace_id = 'a0000000-0000-0000-0000-00000000a001'),
  'each change is a new revision, numbered by the database');

-- ================================================================ 6. isolation
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) = 0 FROM content.media_assets) AND (SELECT count(*) = 0 FROM content.templates)
               AND (SELECT count(*) = 0 FROM content.media_jobs) AND (SELECT count(*) = 0 FROM content.version_media),
  'tenant B sees none of tenant A''s media, templates, jobs or version media');
SELECT test.fails($$INSERT INTO content.media_assets (tenant_id, workspace_id, storage_key, media_type, content_sha256, title, alt_text, rights_holder, licence, mime_type, size_bytes, storage_backend)
  VALUES ('b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', 'k', 'image', repeat('a', 64), 'x', 'x', 'x', 'x', 'image/png', 1, 'fs')$$,
  '42501', 'a workspace without comms_ops adds no media');
RESET ROLE;
ROLLBACK;
