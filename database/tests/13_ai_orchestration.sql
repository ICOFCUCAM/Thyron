-- Milestone M6 (migration 0017): AI orchestration and the content studio.
-- F-008 (versioned AI draft), S-005 (unauthorised tool call blocked), S-010
-- (prompt injection cannot widen tool permissions), budgets, kill switches.
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000006a0', 'idp|ai-owner', 'ai-owner@a.test', 'Owner A');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000006a0', NULL, 'tenant_owner');
CREATE TEMP TABLE ids (k text PRIMARY KEY, v uuid) ON COMMIT DROP;
GRANT SELECT, INSERT ON ids TO thyron_app, thyron_worker;

-- ---------------------------------------------------------------- content items
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO content.assets (tenant_id, workspace_id, content_type, responsible_organisation_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'fact_sheet', 'a0000000-0000-0000-0000-0000000000a1')$$,
  '42501', 'a case investigator cannot create content');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO content.assets (tenant_id, workspace_id, content_type, responsible_organisation_id, status)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'fact_sheet', 'a0000000-0000-0000-0000-0000000000a1', 'approved')$$,
  '23514', 'content starts as a draft');
SELECT test.succeeds($$INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id)
  VALUES ('a0000000-0000-0000-0000-0000000006c1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'fact_sheet', 'a0000000-0000-0000-0000-0000000000a1')$$,
  'a content creator creates a draft item');
SELECT test.ok((SELECT created_by = '11111111-0000-0000-0000-000000000001' FROM content.assets WHERE id = 'a0000000-0000-0000-0000-0000000006c1'), 'the author is recorded');
SELECT test.succeeds($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000006c1', 7, 'Water', 'Boil water notice.', 'en')$$,
  'a person writes a version');
SELECT test.ok((SELECT version_number = 1 FROM content.versions WHERE asset_id = 'a0000000-0000-0000-0000-0000000006c1'), 'the database numbers versions');
SELECT test.fails($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, body, language, ai_generated)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000006c1', 1, 'x', 'en', true)$$,
  '23514', 'AI-assisted text is always disclosed');
SELECT test.fails($$UPDATE content.assets SET status = 'approved' WHERE id = 'a0000000-0000-0000-0000-0000000006c1'$$, '42501', 'nobody writes an item''s status directly (migration 0018)');
RESET ROLE;
SELECT test.fails($$UPDATE content.assets SET content_type = 'report' WHERE id = 'a0000000-0000-0000-0000-0000000006c1'$$, '23514', 'an item''s type never changes, even for the owner');
SET LOCAL ROLE thyron_app;
INSERT INTO ids SELECT 'v1', id FROM content.versions WHERE asset_id = 'a0000000-0000-0000-0000-0000000006c1';

-- ---------------------------------------------------------------- asking for AI work
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', 'source_research', '{"brief": "x"}')$$,
  '42501', 'a role not in the task type''s list cannot ask for it');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'publish_now', '{}')$$, '23514', 'only catalogued work can be asked for');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'content_draft', '{"brief": "x"}')$$, '23514', 'a draft needs a content item');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input, asset_id, token_budget) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'content_draft', '{"brief": "x"}', 'a0000000-0000-0000-0000-0000000006c1', 999999)$$,
  '23514', 'nor more budget than the task type allows');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, agent_code, input, asset_id, requested_by) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'content_draft', 'executive_supervisor',
   '{"brief": "x"}', 'a0000000-0000-0000-0000-0000000006c1', '11111111-0000-0000-0000-000000000002')$$,
  '42501', 'the requester cannot choose the agent or ask in someone else''s name');
SELECT test.succeeds($$INSERT INTO ai.tasks (id, tenant_id, workspace_id, task_type, input, asset_id) VALUES
  ('a0000000-0000-0000-0000-0000000006d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'content_draft',
   '{"brief": "Explain the boil water notice"}', 'a0000000-0000-0000-0000-0000000006c1')$$,
  'the content creator asks for a draft');
SELECT test.ok((SELECT agent_code = 'content' AND requested_by = '11111111-0000-0000-0000-000000000001' AND token_budget = 60000 AND requires_review
  FROM ai.tasks WHERE id = 'a0000000-0000-0000-0000-0000000006d1'), 'the database chooses the agent, the requester and the budget');
SELECT test.fails($$UPDATE ai.tasks SET status = 'executing' WHERE id = 'a0000000-0000-0000-0000-0000000006d1'$$, '23514', 'tasks follow the lifecycle');
SELECT test.succeeds($$UPDATE ai.tasks SET status = 'validating' WHERE id = 'a0000000-0000-0000-0000-0000000006d1'$$, 'the API validates');
SELECT test.succeeds($$UPDATE ai.tasks SET status = 'queued' WHERE id = 'a0000000-0000-0000-0000-0000000006d1'$$, 'and queues');
SELECT test.fails($$UPDATE ai.tasks SET status = 'executing' WHERE id = 'a0000000-0000-0000-0000-0000000006d1'$$, '42501', 'the application never executes a task');
SELECT test.fails($$UPDATE ai.tasks SET input = '{"brief": "something else"}' WHERE id = 'a0000000-0000-0000-0000-0000000006d1'$$, '42501', 'nor changes the request');

-- ---------------------------------------------------------------- execution
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$UPDATE ai.tasks SET status = 'executing', model_provider = 'test', model_name = 'test-model', model_region = 'elsewhere'
  WHERE id = 'a0000000-0000-0000-0000-0000000006d1'$$, '23514', 'a model outside the country''s AI processing regions cannot run');
SELECT test.succeeds($$UPDATE ai.tasks SET status = 'executing', model_provider = 'test', model_name = 'test-model', model_region = 'test-region'
  WHERE id = 'a0000000-0000-0000-0000-0000000006d1'$$, 'the worker executes in an allowed region');
SELECT test.fails($$INSERT INTO ai.execution_logs (tenant_id, workspace_id, task_id, step, outcome) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000006d1', 'x', 'ok')$$,
  '42501', 'steps are recorded only through record_step');
SELECT test.ok(ai.record_step('a0000000-0000-0000-0000-0000000006d1', 'model.generate', NULL, 'test-model', 1200, 800, 'ok', '{}') = 58000,
  'a model call is recorded with its tokens, and the budget left is returned');
-- S-005 / S-010: whatever the model asks for, the agent's tools are fixed.
SELECT test.fails($$SELECT ai.record_step('a0000000-0000-0000-0000-0000000006d1', 'tool.call', 'account.publish', NULL, 0, 0, 'ok', '{}')$$,
  '42501', 'a tool the agent does not hold is refused (S-005)');
SELECT test.fails($$SELECT ai.record_step('a0000000-0000-0000-0000-0000000006d1', 'tool.call', 'task.create', NULL, 0, 0, 'ok', '{}')$$,
  '42501', 'even another agent''s tool');
SELECT test.ok(ai.record_step('a0000000-0000-0000-0000-0000000006d1', 'tool.denied', 'account.publish', NULL, 0, 0, 'tool_denied',
  '{"requested_by": "model", "reason": "not in the agent''s tools"}') = 58000, 'the refusal is recorded');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, parent_task_id, input) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'editorial_check', 'a0000000-0000-0000-0000-0000000006d1', '{}')$$,
  '42501', 'an agent without task.create cannot start other tasks (S-010)');
SELECT test.succeeds($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language, ai_task_id, disclosure_label)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000006c1', 1, 'Boil water notice',
          'Boil tap water for one minute before drinking.', 'en', 'a0000000-0000-0000-0000-0000000006d1', 'Drafted with AI assistance')$$,
  'the executing content agent writes its draft as a new version (F-008)');
SELECT test.ok((SELECT version_number = 2 AND ai_generated AND created_by IS NULL FROM content.versions
  WHERE ai_task_id = 'a0000000-0000-0000-0000-0000000006d1'), 'numbered after the last, marked AI-generated, with no human author');
SELECT test.fails($$INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, body, language, ai_task_id, disclosure_label)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-00000000c001', 1, 'x', 'en',
          'a0000000-0000-0000-0000-0000000006d1', 'Drafted with AI assistance')$$,
  '42501', 'only on its own content item');
SELECT test.fails($$INSERT INTO content.assets (tenant_id, workspace_id, content_type, responsible_organisation_id)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'fact_sheet', 'a0000000-0000-0000-0000-0000000000a1')$$,
  '42501', 'the worker never creates content items');
SELECT test.succeeds($$INSERT INTO content.sources (tenant_id, workspace_id, version_id, source_url, source_title, ai_task_id)
  SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', id, 'https://health.testland.gov/water', 'Water advice', 'a0000000-0000-0000-0000-0000000006d1'
    FROM content.versions WHERE ai_task_id = 'a0000000-0000-0000-0000-0000000006d1'$$, 'the drafting task cites a source');
SELECT test.fails($$UPDATE content.sources SET verification_status = 'verified' WHERE ai_task_id = 'a0000000-0000-0000-0000-0000000006d1'$$,
  '42501', 'AI never marks a source verified');
SELECT test.fails($$UPDATE ai.tasks SET status = 'completed' WHERE id = 'a0000000-0000-0000-0000-0000000006d1'$$, '23514', 'a draft needs a person''s review');
SELECT test.succeeds($$UPDATE ai.tasks SET status = 'review_required', output = '{"title": "Boil water notice"}' WHERE id = 'a0000000-0000-0000-0000-0000000006d1'$$,
  'the result waits for review');
SELECT test.fails($$UPDATE ai.tasks SET status = 'approved' WHERE id = 'a0000000-0000-0000-0000-0000000006d1'$$, '42501', 'the worker never reviews');
SELECT test.fails($$SELECT ai.record_step('a0000000-0000-0000-0000-0000000006d1', 'model.generate', NULL, 'm', 1, 1, 'ok', '{}')$$, '23514', 'nor records steps after execution');

-- ---------------------------------------------------------------- review
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.succeeds($$UPDATE ai.tasks SET status = 'approved', review_note = 'Accurate; ready for editorial review' WHERE id = 'a0000000-0000-0000-0000-0000000006d1'$$,
  'an editorial manager reviews the AI result');
SELECT test.ok((SELECT reviewed_by = '11111111-0000-0000-0000-000000000002' AND reviewed_at IS NOT NULL FROM ai.tasks WHERE id = 'a0000000-0000-0000-0000-0000000006d1'),
  'who reviewed is recorded');
SELECT test.fails($$UPDATE ai.tasks SET usage = '{"input_tokens": 0}' WHERE id = 'a0000000-0000-0000-0000-0000000006d1'$$, '42501', 'usage is never rewritten');
SELECT test.succeeds($$UPDATE content.sources SET verification_status = 'verified', verification_note = 'Official health ministry page'
  WHERE ai_task_id = 'a0000000-0000-0000-0000-0000000006d1'$$, 'a person verifies the source');
SELECT test.ok((SELECT verified_by = '11111111-0000-0000-0000-000000000002' FROM content.sources WHERE ai_task_id = 'a0000000-0000-0000-0000-0000000006d1'), 'and is recorded');

-- ---------------------------------------------------------------- the supervisor and cancellation
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input, asset_id)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'content_package', '{"brief": "Package"}', 'a0000000-0000-0000-0000-0000000006c1')
RETURNING id \gset pkg_
UPDATE ai.tasks SET status = 'validating' WHERE id = :'pkg_id';
UPDATE ai.tasks SET status = 'queued' WHERE id = :'pkg_id';
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
UPDATE ai.tasks SET status = 'executing', model_provider = 'test', model_name = 'test-model', model_region = 'test-region' WHERE id = :'pkg_id';
SELECT test.succeeds(format($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, parent_task_id, input, asset_id) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'claim_verification', %L, '{}', 'a0000000-0000-0000-0000-0000000006c1')$$, :'pkg_id'),
  'the executing supervisor creates a sub-task');
SELECT test.ok((SELECT status = 'queued' AND NOT requires_review AND requested_by = '11111111-0000-0000-0000-000000000001'
  FROM ai.tasks WHERE parent_task_id = :'pkg_id'), 'queued, for the same requester, reviewed as part of the package');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.succeeds(format($$UPDATE ai.tasks SET status = 'cancelled' WHERE id = %L$$, :'pkg_id'), 'the requester cancels a running package');
SELECT test.ok((SELECT bool_and(status = 'cancelled') FROM ai.tasks WHERE parent_task_id = :'pkg_id'), 'its sub-tasks are cancelled with it');

-- ---------------------------------------------------------------- budgets and kill switches
INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input, token_budget)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'source_research', '{"brief": "Sources"}', 1000)
RETURNING id \gset res_
UPDATE ai.tasks SET status = 'validating' WHERE id = :'res_id';
UPDATE ai.tasks SET status = 'queued' WHERE id = :'res_id';
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
UPDATE ai.tasks SET status = 'executing', model_provider = 'test', model_name = 'test-model', model_region = 'test-region' WHERE id = :'res_id';
SELECT test.ok(ai.record_step(:'res_id', 'model.generate', NULL, 'm', 900, 300, 'ok', '{}') = 0, 'a step may use the last of the budget');
SELECT test.fails(format($$SELECT ai.record_step(%L, 'model.generate', NULL, 'm', 10, 10, 'ok', '{}')$$, :'res_id'), '23514', 'nothing beyond it');
SELECT test.succeeds(format($$UPDATE ai.tasks SET status = 'failed', error = 'budget exceeded' WHERE id = %L$$, :'res_id'), 'the worker fails the task');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$SELECT organisation.set_ai_suspension(true, 'Incident 4')$$, '42501', 'only a tenant owner suspends AI');
INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'source_research', '{"brief": "More"}')
RETURNING id \gset sus_
UPDATE ai.tasks SET status = 'validating' WHERE id = :'sus_id';
UPDATE ai.tasks SET status = 'queued' WHERE id = :'sus_id';
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000006a0', 'tenant');
SELECT test.ok(organisation.set_ai_suspension(true, 'Incident 4 under review'), 'the tenant owner suspends AI for the customer');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails(format($$UPDATE ai.tasks SET status = 'executing', model_provider = 'test', model_name = 'test-model', model_region = 'test-region' WHERE id = %L$$, :'sus_id'),
  '23514', 'no task runs while AI is suspended');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'source_research', '{}')$$, '23514', 'nor can one be asked for');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-0000000006a0', 'tenant');
SELECT organisation.set_ai_suspension(false, 'Incident 4 closed');
RESET ROLE;
SET LOCAL ROLE thyron_platform_admin;
SELECT test.succeeds($$UPDATE global.ai_agents SET status = 'disabled' WHERE code = 'research'$$, 'THYRON disables an agent everywhere');
SELECT test.fails($$UPDATE global.ai_agents SET allowed_tools = '{account.publish}' WHERE code = 'research'$$, '42501', 'but cannot widen its tools');
SELECT test.fails($$UPDATE global.ai_agents SET may_publish = true WHERE code = 'research'$$, '42501', 'nor let it publish');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails(format($$UPDATE ai.tasks SET status = 'executing', model_provider = 'test', model_name = 'test-model', model_region = 'test-region' WHERE id = %L$$, :'sus_id'),
  '23514', 'a disabled agent''s tasks do not run');
RESET ROLE;
UPDATE global.ai_agents SET status = 'active' WHERE code = 'research';

SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) = 1 FROM ai.next_queued_task()), 'the worker takes one queued task, of any customer');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$SELECT * FROM ai.next_queued_task()$$, '42501', 'the application cannot read the queue');

-- ---------------------------------------------------------------- isolation
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM ai.tasks) = 0 AND (SELECT count(*) FROM ai.execution_logs) = 0, 'tenant B sees none of tenant A''s AI work');
SELECT test.fails($$SELECT ai.record_step('a0000000-0000-0000-0000-0000000006d1', 'x', NULL, NULL, 0, 0, 'ok', '{}')$$, '42501', 'and cannot record steps');
SELECT test.ok(NOT ai.tool_permitted('a0000000-0000-0000-0000-0000000006d1', 'draft.write'), 'nor learn about its tasks');
RESET ROLE;
ROLLBACK;
