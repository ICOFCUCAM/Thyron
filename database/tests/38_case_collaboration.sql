-- M21 workstream B (migration 0045; review items 136, 141–143): case
-- templates and checklists, notes with threads, mentions and attachments,
-- tasks, structured analytic techniques, their notifications, need-to-know
-- on all of them, and custody records that nobody (not even the owner role)
-- updates or deletes.
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000003801', 'idp|analyst38',  'analyst38@a.test',  'Analyst 38'),
  ('11111111-0000-0000-0000-000000003802', 'idp|outsider38', 'outsider38@a.test', 'Outsider 38'),
  ('11111111-0000-0000-0000-000000003803', 'idp|admin38',    'admin38@a.test',    'Admin 38');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000003801', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000003802', 'a0000000-0000-0000-0000-00000000a002', 'case_investigator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000003803', 'a0000000-0000-0000-0000-00000000a002', 'client_admin');

CREATE FUNCTION pg_temp.act(u text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  RESET ROLE;
  PERFORM test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', u::uuid);
END $$;

-- ---------------------------------------------------------------- templates
SELECT pg_temp.act('11111111-0000-0000-0000-000000003801');
SELECT test.fails($$INSERT INTO intelligence.case_templates (tenant_id, workspace_id, case_type, name, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'disinformation', 'Rumour triage', '11111111-0000-0000-0000-000000003801')$$,
  '42501', 'an analyst does not keep case templates');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.succeeds($$INSERT INTO intelligence.case_templates (id, tenant_id, workspace_id, case_type, name, description, created_by)
  VALUES ('a0000000-0000-0000-0000-0000000d3801', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'disinformation',
          'Rumour triage', 'Steps for a disinformation case', '11111111-0000-0000-0000-000000003801')$$,
  'an investigator drafts a template');
SELECT test.ok((SELECT created_by = '11111111-0000-0000-0000-000000000003' AND status = 'draft' AND version = 1
                  FROM intelligence.case_templates WHERE id = 'a0000000-0000-0000-0000-0000000d3801'),
  'the database records the author; a template starts as a draft, version 1');
SELECT test.fails($$UPDATE intelligence.case_templates SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000000d3801'$$,
  '23514', 'a template without items is not activated');
INSERT INTO intelligence.case_template_items (tenant_id, workspace_id, template_id, position, item_key, label, required) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000d3801', 1, 'capture_source', 'Capture the original post', true),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000d3801', 2, 'check_reach', 'Estimate reach', true),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000d3801', 3, 'notify_comms', 'Tell communications', false);
SELECT test.succeeds($$UPDATE intelligence.case_templates SET status = 'active' WHERE id = 'a0000000-0000-0000-0000-0000000d3801'$$,
  'the template is activated');
SELECT test.fails($$UPDATE intelligence.case_templates SET name = 'Renamed' WHERE id = 'a0000000-0000-0000-0000-0000000d3801'$$,
  '23514', 'an active template is never edited');
SELECT test.fails($$UPDATE intelligence.case_template_items SET label = 'Changed label' WHERE template_id = 'a0000000-0000-0000-0000-0000000d3801' AND position = 1$$,
  '23514', 'nor are its items');
SELECT test.fails($$DELETE FROM intelligence.case_templates WHERE id = 'a0000000-0000-0000-0000-0000000d3801'$$,
  '42501', 'templates are never deleted');

-- ---------------------------------------------------------------- a case from a template
SELECT test.fails($$INSERT INTO intelligence.cases (tenant_id, workspace_id, case_number, case_type, title, lead_investigator, template_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '2026-380', 'threat_assessment', 'Wrong type',
          '11111111-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-0000000d3801')$$,
  '23514', 'a template serves only its own case type');
SELECT test.succeeds($$INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, lead_investigator, template_id)
  VALUES ('a0000000-0000-0000-0000-0000000ca380', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '2026-380',
          'disinformation', 'Flood rumours', '11111111-0000-0000-0000-000000000003', 'a0000000-0000-0000-0000-0000000d3801')$$,
  'a case opens from the active template');
SELECT test.ok((SELECT count(*) = 3 AND bool_and(status = 'open') AND bool_and(template_version = 1)
                  FROM intelligence.case_checklist_items WHERE case_id = 'a0000000-0000-0000-0000-0000000ca380'),
  'the case gets the template''s checklist, with its version, all open');
SELECT test.ok((SELECT count(*) = 3 FROM intelligence.case_checklist_history WHERE case_id = 'a0000000-0000-0000-0000-0000000ca380'),
  'each item''s creation is in the history');
-- Grants: the analyst may read and contribute; the custodian contributes.
INSERT INTO intelligence.case_access_grants (tenant_id, workspace_id, case_id, user_id, access_level, granted_by, reason) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380',
   '11111111-0000-0000-0000-000000003801', 'contribute', '11111111-0000-0000-0000-000000000003', 'Analysis support'),
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380',
   '11111111-0000-0000-0000-000000000004', 'contribute', '11111111-0000-0000-0000-000000000003', 'Evidence handling');

SELECT test.fails($$UPDATE intelligence.cases SET template_id = NULL WHERE id = 'a0000000-0000-0000-0000-0000000ca380'$$,
  '42501', 'the application cannot change a case''s template');
SELECT test.fails($$UPDATE intelligence.cases SET status = 'closed', status_reason = 'Nothing more to do' WHERE id = 'a0000000-0000-0000-0000-0000000ca380'$$,
  '23514', 'a case with open required checklist items is not closed');

-- ---------------------------------------------------------------- checklist
SELECT test.fails($$UPDATE intelligence.case_checklist_items SET status = 'not_applicable' WHERE case_id = 'a0000000-0000-0000-0000-0000000ca380' AND item_key = 'check_reach'$$,
  '23514', 'not applicable needs a reason');
SELECT test.fails($$UPDATE intelligence.case_checklist_items SET label = 'Another step' WHERE case_id = 'a0000000-0000-0000-0000-0000000ca380' AND item_key = 'check_reach'$$,
  '42501', 'the application cannot change an item''s wording');
SELECT test.succeeds($$UPDATE intelligence.case_checklist_items SET status = 'done' WHERE case_id = 'a0000000-0000-0000-0000-0000000ca380' AND item_key = 'capture_source'$$,
  'the lead completes an item');
SELECT test.ok((SELECT completed_by = '11111111-0000-0000-0000-000000000003' AND completed_at IS NOT NULL FROM intelligence.case_checklist_items
                 WHERE case_id = 'a0000000-0000-0000-0000-0000000ca380' AND item_key = 'capture_source'),
  'the database records who completed it and when');
SELECT test.fails($$DELETE FROM intelligence.case_checklist_items WHERE case_id = 'a0000000-0000-0000-0000-0000000ca380'$$,
  '42501', 'checklist items are never deleted');
SELECT pg_temp.act('11111111-0000-0000-0000-000000003801');
SELECT test.succeeds($$UPDATE intelligence.case_checklist_items SET status = 'not_applicable', note = 'The post was deleted before it spread'
  WHERE case_id = 'a0000000-0000-0000-0000-0000000ca380' AND item_key = 'check_reach'$$,
  'a contributor marks an item not applicable with a reason');
SELECT test.succeeds($$INSERT INTO intelligence.case_checklist_items (tenant_id, workspace_id, case_id, position, item_key, label, required)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380', 1, 'brief_minister', 'Brief the minister', true)$$,
  'a contributor adds an item to the case''s checklist');
SELECT test.ok((SELECT position = 4 AND template_id IS NULL AND added_by = '11111111-0000-0000-0000-000000003801' FROM intelligence.case_checklist_items
                 WHERE case_id = 'a0000000-0000-0000-0000-0000000ca380' AND item_key = 'brief_minister'),
  'an added item goes last, without a template, with its author');
SELECT test.ok((SELECT count(*) = 2 FROM intelligence.case_checklist_history h JOIN intelligence.case_checklist_items i ON i.id = h.item_id
                 WHERE i.case_id = 'a0000000-0000-0000-0000-0000000ca380' AND h.from_status IS NOT NULL),
  'each completion is recorded in the history');
SELECT test.fails($$UPDATE intelligence.case_checklist_history SET note = 'rewritten'$$, '42501', 'the history is never rewritten');
RESET ROLE;
SELECT test.fails($$UPDATE intelligence.case_checklist_history SET note = 'rewritten'$$, '42501', 'not even by the owner');

-- ---------------------------------------------------------------- notes, threads, mentions, attachments
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.succeeds($$INSERT INTO intelligence.case_notes (id, tenant_id, workspace_id, case_id, body, author_id)
  VALUES ('a0000000-0000-0000-0000-0000000e3801', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
          'a0000000-0000-0000-0000-0000000ca380', 'The first post came from a new account. @Analyst 38 can you check the network?', '11111111-0000-0000-0000-000000003801')$$,
  'the lead writes a note');
SELECT test.ok((SELECT author_id = '11111111-0000-0000-0000-000000000003' FROM intelligence.case_notes WHERE id = 'a0000000-0000-0000-0000-0000000e3801'),
  'the author is the person writing, whatever the request said');
SELECT test.succeeds($$INSERT INTO intelligence.case_note_mentions (tenant_id, workspace_id, case_id, note_id, user_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380',
          'a0000000-0000-0000-0000-0000000e3801', '11111111-0000-0000-0000-000000003801')$$,
  'the author mentions a colleague with access to the case');
SELECT test.fails($$INSERT INTO intelligence.case_note_mentions (tenant_id, workspace_id, case_id, note_id, user_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380',
          'a0000000-0000-0000-0000-0000000e3801', '11111111-0000-0000-0000-000000003802')$$,
  '23514', 'nobody without access to the case is mentioned (a mention never discloses the case)');
SELECT test.fails($$INSERT INTO intelligence.case_note_mentions (tenant_id, workspace_id, case_id, note_id, user_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380',
          'a0000000-0000-0000-0000-0000000e3801', '11111111-0000-0000-0000-000000000003')$$,
  '23514', 'nobody mentions themselves');
SELECT test.succeeds($$INSERT INTO intelligence.case_note_attachments (tenant_id, workspace_id, case_id, note_id, file_name, media_type, storage_ref, sha256, size_bytes)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380',
          'a0000000-0000-0000-0000-0000000e3801', 'network.png', 'image/png',
          'worm://evidence/a0000000-0000-0000-0000-000000000000/' || encode(digest('network', 'sha256'), 'hex'), encode(digest('network', 'sha256'), 'hex'), 7)$$,
  'the author attaches a file stored write-once');
SELECT test.fails($$INSERT INTO intelligence.case_note_attachments (tenant_id, workspace_id, case_id, note_id, file_name, media_type, storage_ref, sha256, size_bytes)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380',
          'a0000000-0000-0000-0000-0000000e3801', '../etc/passwd', 'text/plain',
          'worm://evidence/b0000000-0000-0000-0000-000000000000/' || encode(digest('x', 'sha256'), 'hex'), encode(digest('x', 'sha256'), 'hex'), 1)$$,
  '23514', 'an attachment names a plain file and an object of its own tenant');
SELECT pg_temp.act('11111111-0000-0000-0000-000000003801');
SELECT test.succeeds($$INSERT INTO intelligence.case_notes (id, tenant_id, workspace_id, case_id, parent_id, body, author_id)
  VALUES ('a0000000-0000-0000-0000-0000000e3802', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
          'a0000000-0000-0000-0000-0000000ca380', 'a0000000-0000-0000-0000-0000000e3801', 'Checked: three linked accounts.', '11111111-0000-0000-0000-000000003801')$$,
  'a contributor replies in the thread');
SELECT test.fails($$INSERT INTO intelligence.case_notes (tenant_id, workspace_id, case_id, parent_id, body, author_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380',
          'a0000000-0000-0000-0000-0000000e3802', 'A reply to a reply', '11111111-0000-0000-0000-000000003801')$$,
  '23514', 'threads are one level deep: a reply answers the note that starts the thread');
SELECT test.fails($$INSERT INTO intelligence.case_note_mentions (tenant_id, workspace_id, case_id, note_id, user_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380',
          'a0000000-0000-0000-0000-0000000e3801', '11111111-0000-0000-0000-000000000004')$$,
  '42501', 'only a note''s author adds its mentions');
SELECT test.fails($$UPDATE intelligence.case_notes SET body = 'Rewritten' WHERE id = 'a0000000-0000-0000-0000-0000000e3801'$$,
  '42501', 'a note''s text is never edited');
SELECT test.fails($$UPDATE intelligence.case_notes SET retract_reason = 'I disagree with this note' WHERE id = 'a0000000-0000-0000-0000-0000000e3801'$$,
  '42501', 'only the author or a manager retracts a note');
SELECT test.fails($$DELETE FROM intelligence.case_notes WHERE id = 'a0000000-0000-0000-0000-0000000e3802'$$,
  '42501', 'notes are never deleted');
SELECT test.succeeds($$UPDATE intelligence.case_notes SET retract_reason = 'Miscounted; see the next note' WHERE id = 'a0000000-0000-0000-0000-0000000e3802'$$,
  'the author retracts their reply with a reason');
SELECT test.ok((SELECT body = 'Checked: three linked accounts.' AND retracted_by = '11111111-0000-0000-0000-000000003801' FROM intelligence.case_notes
                 WHERE id = 'a0000000-0000-0000-0000-0000000e3802'), 'a retracted note keeps its text');

-- ---------------------------------------------------------------- tasks
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO intelligence.case_tasks (tenant_id, workspace_id, case_id, title, assignee_id, due_on, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380', 'Map the network',
          '11111111-0000-0000-0000-000000003802', current_date + 3, '11111111-0000-0000-0000-000000000003')$$,
  '23514', 'a task is not assigned to someone without access to the case');
SELECT test.succeeds($$INSERT INTO intelligence.case_tasks (id, tenant_id, workspace_id, case_id, title, assignee_id, due_on, priority, created_by)
  VALUES ('a0000000-0000-0000-0000-0000000b3801', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
          'a0000000-0000-0000-0000-0000000ca380', 'Map the network', '11111111-0000-0000-0000-000000003801', current_date + 3, 'high',
          '11111111-0000-0000-0000-000000000004')$$,
  'the lead assigns a task with a due date');
SELECT test.ok((SELECT created_by = '11111111-0000-0000-0000-000000000003' AND status = 'open' FROM intelligence.case_tasks WHERE id = 'a0000000-0000-0000-0000-0000000b3801'),
  'the creator is recorded and the task starts open');
SELECT test.ok((SELECT array_agg(change ORDER BY id) = '{created,assigned}' FROM intelligence.case_task_history WHERE task_id = 'a0000000-0000-0000-0000-0000000b3801'),
  'creation and assignment are in the task''s history');
SELECT test.fails($$UPDATE intelligence.case_tasks SET status = 'cancelled' WHERE id = 'a0000000-0000-0000-0000-0000000b3801'$$,
  '23514', 'cancelling a task needs a reason');
SELECT test.succeeds($$UPDATE intelligence.case_tasks SET due_on = current_date + 5 WHERE id = 'a0000000-0000-0000-0000-0000000b3801'$$,
  'the lead moves the due date');
SELECT pg_temp.act('11111111-0000-0000-0000-000000003801');
SELECT test.succeeds($$UPDATE intelligence.case_tasks SET status = 'done' WHERE id = 'a0000000-0000-0000-0000-0000000b3801'$$,
  'the assignee completes their task');
SELECT test.fails($$UPDATE intelligence.case_tasks SET title = 'Something else' WHERE id = 'a0000000-0000-0000-0000-0000000b3801'$$,
  '23514', 'a finished task is reopened before it is changed');
SELECT test.fails($$DELETE FROM intelligence.case_tasks WHERE id = 'a0000000-0000-0000-0000-0000000b3801'$$, '42501', 'tasks are never deleted');
SELECT test.ok((SELECT array_agg(change ORDER BY id) = '{created,assigned,due_changed,status_changed}' FROM intelligence.case_task_history
                 WHERE task_id = 'a0000000-0000-0000-0000-0000000b3801'), 'every change is in the history');
SELECT test.fails($$DELETE FROM intelligence.case_task_history$$, '42501', 'the task history is append-only');

-- ---------------------------------------------------------------- structured analytic techniques
SELECT test.succeeds($$INSERT INTO intelligence.case_analyses (id, tenant_id, workspace_id, case_id, technique, title, created_by)
  VALUES ('a0000000-0000-0000-0000-0000000a3801', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
          'a0000000-0000-0000-0000-0000000ca380', 'competing_hypotheses', 'Who started the rumour?', '11111111-0000-0000-0000-000000003801')$$,
  'a contributor starts an analysis of competing hypotheses');
SELECT test.fails($$INSERT INTO intelligence.case_analysis_versions (tenant_id, workspace_id, case_id, analysis_id, version, content, content_sha256, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380',
          'a0000000-0000-0000-0000-0000000a3801', 1, '{"hypotheses": [{"id": "h1"}]}', repeat('0', 64), '11111111-0000-0000-0000-000000003801')$$,
  '23514', 'a version holds the shape of its technique (at least two hypotheses)');
SELECT test.fails($$UPDATE intelligence.case_analyses SET status = 'final' WHERE id = 'a0000000-0000-0000-0000-0000000a3801'$$,
  '23514', 'an analysis without a saved version is not final');
SELECT test.succeeds($$INSERT INTO intelligence.case_analysis_versions (tenant_id, workspace_id, case_id, analysis_id, version, content, content_sha256, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380',
          'a0000000-0000-0000-0000-0000000a3801', 7,
          '{"hypotheses": [{"id": "h1", "label": "Coordinated"}, {"id": "h2", "label": "Organic"}], "evidence": [{"id": "e1", "label": "New accounts"}], "matrix": {"e1": {"h1": "consistent", "h2": "inconsistent"}}}',
          repeat('0', 64), '11111111-0000-0000-0000-000000000003')$$,
  'the analyst saves a version');
SELECT test.ok((SELECT version = 1 AND content_sha256 = encode(digest(content::text, 'sha256'), 'hex') AND created_by = '11111111-0000-0000-0000-000000003801'
                  FROM intelligence.case_analysis_versions WHERE analysis_id = 'a0000000-0000-0000-0000-0000000a3801'),
  'the database numbers, hashes and attributes the version, whatever the request said');
SELECT test.ok((SELECT current_version = 1 FROM intelligence.case_analyses WHERE id = 'a0000000-0000-0000-0000-0000000a3801'), 'the analysis counts its versions');
SELECT test.fails($$UPDATE intelligence.case_analyses SET current_version = 5 WHERE id = 'a0000000-0000-0000-0000-0000000a3801'$$,
  '42501', 'the application cannot renumber versions');
SELECT test.fails($$UPDATE intelligence.case_analysis_versions SET content = '{}'$$, '42501', 'a saved version never changes');
SELECT test.succeeds($$UPDATE intelligence.case_analyses SET status = 'final' WHERE id = 'a0000000-0000-0000-0000-0000000a3801'$$, 'the analysis is made final');
SELECT test.fails($$INSERT INTO intelligence.case_analysis_versions (tenant_id, workspace_id, case_id, analysis_id, version, content, content_sha256, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380',
          'a0000000-0000-0000-0000-0000000a3801', 2, '{"hypotheses": [{"id": "h1"}, {"id": "h2"}], "evidence": [], "matrix": {}}', repeat('0', 64),
          '11111111-0000-0000-0000-000000003801')$$,
  '23514', 'a final analysis takes no new version');
SELECT test.succeeds($$INSERT INTO intelligence.case_analyses (id, tenant_id, workspace_id, case_id, technique, title, created_by)
  VALUES ('a0000000-0000-0000-0000-0000000a3802', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
          'a0000000-0000-0000-0000-0000000ca380', 'key_assumptions', 'Assumptions behind the assessment', '11111111-0000-0000-0000-000000003801')$$,
  'a key assumptions check is started');
SELECT test.succeeds($$INSERT INTO intelligence.case_analysis_versions (tenant_id, workspace_id, case_id, analysis_id, version, content, content_sha256, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380',
          'a0000000-0000-0000-0000-0000000a3802', 1, '{"assumptions": [{"statement": "The accounts are linked", "rating": "supported"}]}', repeat('0', 64),
          '11111111-0000-0000-0000-000000003801')$$,
  'and saved');

-- ---------------------------------------------------------------- need-to-know
SELECT pg_temp.act('11111111-0000-0000-0000-000000003802');
SELECT test.ok((SELECT count(*) FROM intelligence.case_checklist_items) + (SELECT count(*) FROM intelligence.case_checklist_history)
             + (SELECT count(*) FROM intelligence.case_notes) + (SELECT count(*) FROM intelligence.case_note_mentions)
             + (SELECT count(*) FROM intelligence.case_note_attachments) + (SELECT count(*) FROM intelligence.case_tasks)
             + (SELECT count(*) FROM intelligence.case_task_history) + (SELECT count(*) FROM intelligence.case_analyses)
             + (SELECT count(*) FROM intelligence.case_analysis_versions) = 0,
  'an investigator of the same workspace without access to the case sees none of its checklist, notes, tasks or analyses');
SELECT test.fails($$INSERT INTO intelligence.case_notes (tenant_id, workspace_id, case_id, body, author_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'a0000000-0000-0000-0000-0000000ca380', 'Let me in', '11111111-0000-0000-0000-000000003802')$$,
  '42501', 'nor writes in it');
SELECT test.ok((SELECT count(*) = 1 FROM intelligence.case_templates), 'templates are workspace guidance, visible to the workspace');
SELECT pg_temp.act('11111111-0000-0000-0000-000000003803');
SELECT test.ok((SELECT count(*) FROM intelligence.case_notes) = 0, 'a workspace administrator without a grant does not read case notes either');
SELECT test.succeeds($$INSERT INTO intelligence.case_templates (tenant_id, workspace_id, case_type, name, supersedes, created_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'disinformation', 'Ignored', 'a0000000-0000-0000-0000-0000000d3801',
          '11111111-0000-0000-0000-000000003803')$$,
  'a workspace administrator drafts the next version of a template');
SELECT test.ok((SELECT version = 2 AND name = 'Rumour triage' FROM intelligence.case_templates WHERE supersedes = 'a0000000-0000-0000-0000-0000000d3801'),
  'a new version keeps the name and is numbered by the database');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, NULL, 'tenant');
SELECT test.ok((SELECT count(*) FROM intelligence.case_templates) + (SELECT count(*) FROM intelligence.case_notes) = 0, 'another tenant sees nothing');
RESET ROLE;

-- ---------------------------------------------------------------- notifications
-- As the fan-out calls it: in the event's tenant, tenant scope.
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true), set_config('app.scope', 'tenant', true),
       set_config('app.workspace_id', '', true), set_config('app.actor_id', '', true);
SELECT test.ok((SELECT array_agg(user_id) = '{11111111-0000-0000-0000-000000003801}' FROM notifications.recipients('note_mentions',
                  'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
                  '{"note_id": "a0000000-0000-0000-0000-0000000e3801"}', '11111111-0000-0000-0000-000000000003')),
  'a mention notifies the person mentioned');
SELECT test.ok((SELECT array_agg(user_id) = '{11111111-0000-0000-0000-000000003801}' FROM notifications.recipients('task_assignee',
                  'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
                  '{"task_id": "a0000000-0000-0000-0000-0000000b3801"}', '11111111-0000-0000-0000-000000000003')),
  'an assignment notifies the assignee');
SELECT pg_temp.act('11111111-0000-0000-0000-000000000003');
UPDATE intelligence.case_access_grants SET revoked_at = now(), revoke_reason = 'Analysis finished'
 WHERE case_id = 'a0000000-0000-0000-0000-0000000ca380' AND user_id = '11111111-0000-0000-0000-000000003801';
RESET ROLE;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true), set_config('app.scope', 'tenant', true),
       set_config('app.workspace_id', '', true), set_config('app.actor_id', '', true);
SELECT test.ok(NOT EXISTS (SELECT 1 FROM notifications.recipients('note_mentions', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
                  '{"note_id": "a0000000-0000-0000-0000-0000000e3801"}', '11111111-0000-0000-0000-000000000003')),
  'nobody who has lost access to the case is notified');
SELECT test.ok((SELECT notifications.safe_params('{"note_id": "x", "case_id": "y", "body": "secret text", "task_id": "z", "due_on": "2026-12-31"}')
                 = '{"note_id": "x", "case_id": "y", "task_id": "z", "due_on": "2026-12-31"}'::jsonb),
  'a notification carries identifiers, never the note''s text');
SELECT test.ok((SELECT count(*) = 2 FROM notifications.rules WHERE event_type IN ('intelligence.case_note.mentioned', 'intelligence.case_task.assigned')),
  'the mention and assignment rules exist');

-- ---------------------------------------------------------------- custody records are immutable
SELECT pg_temp.act('11111111-0000-0000-0000-000000000004');
INSERT INTO intelligence.evidence_items (id, tenant_id, workspace_id, case_id, evidence_number, description, storage_ref, sha256, size_bytes,
  acquired_at, acquired_by, acquisition_method)
VALUES ('a0000000-0000-0000-0000-0000000e3880', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
        'a0000000-0000-0000-0000-0000000ca380', 'EV-380-1', 'Screenshot of the post', 'worm://evidence/ev-380-1',
        encode(digest('ev 380 1', 'sha256'), 'hex'), 8, now() - interval '1 hour', '11111111-0000-0000-0000-000000000004', 'platform export');
SELECT test.fails($$UPDATE intelligence.custody_events SET reason = 'edited' WHERE evidence_id = 'a0000000-0000-0000-0000-0000000e3880'$$,
  '42501', 'the application cannot update a custody record');
SELECT test.fails($$DELETE FROM intelligence.custody_events WHERE evidence_id = 'a0000000-0000-0000-0000-0000000e3880'$$,
  '42501', 'nor delete one');
RESET ROLE;
SET LOCAL ROLE thyron_owner;
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true), set_config('app.scope', 'tenant', true);
SELECT test.fails($$UPDATE intelligence.custody_events SET reason = 'edited' WHERE evidence_id = 'a0000000-0000-0000-0000-0000000e3880'$$,
  '42501', 'the owner role cannot update a custody record');
SELECT test.fails($$DELETE FROM intelligence.custody_events WHERE evidence_id = 'a0000000-0000-0000-0000-0000000e3880'$$,
  '42501', 'nor delete one');
SELECT test.fails($$UPDATE intelligence.evidence_items SET sha256 = repeat('0', 64) WHERE id = 'a0000000-0000-0000-0000-0000000e3880'$$,
  '42501', 'nor change an evidence item');
RESET ROLE;
SELECT test.fails($$UPDATE intelligence.custody_events SET reason = 'edited' WHERE evidence_id = 'a0000000-0000-0000-0000-0000000e3880'$$,
  '42501', 'not even the superuser, while triggers are in force');
SELECT test.ok(intelligence.verify_custody_chain('a0000000-0000-0000-0000-0000000e3880') IS NULL, 'the chain verifies');

ROLLBACK;
