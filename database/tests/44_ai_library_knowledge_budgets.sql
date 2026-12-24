-- Milestone M21 workstream D (migrations 0052 and 0053): the prompt library
-- with its evaluation gate and two-person release, human feedback, the
-- customer's own documents for retrieval (approved by a second person,
-- isolated per tenant and workspace), workspace budgets (soft and hard,
-- announced once), automatic AI disclosure labels, and media extraction
-- off until the country, the contract and the deployment all allow it.
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-0000000044a1', 'staff|d44-a', 'Super A', 'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-0000000044a2', 'staff|d44-b', 'Super B', 'human', 'platform_super_admin', 'active');
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000044f1', 'idp|d44-owner', 'owner44@a.test', 'Owner 44');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000044f1', NULL, 'tenant_owner');
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id, created_by)
VALUES ('a0000000-0000-0000-0000-0000000044c1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'fact_sheet',
        'a0000000-0000-0000-0000-0000000000a1', '11111111-0000-0000-0000-000000000001');
INSERT INTO ai.tasks (id, tenant_id, workspace_id, task_type, agent_code, input, asset_id, token_budget, requested_by, status, model_provider, model_name, model_region)
VALUES ('a0000000-0000-0000-0000-0000000044d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'content_draft', 'content',
        '{"brief": "Clinic opening hours for the holidays"}', 'a0000000-0000-0000-0000-0000000044c1', 60000, '11111111-0000-0000-0000-000000000001',
        'review_required', 'anthropic', 'm-a', 'test-region'),
       ('a0000000-0000-0000-0000-0000000044d2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'content_draft', 'content',
        '{"brief": "Clinic opening hours for the holidays"}', 'a0000000-0000-0000-0000-0000000044c1', 60000, '11111111-0000-0000-0000-000000000001',
        'executing', 'anthropic', 'm-a', 'test-region');
INSERT INTO content.versions (id, tenant_id, workspace_id, asset_id, version_number, title, body, language, ai_generated, ai_task_id, disclosure_label)
VALUES ('a0000000-0000-0000-0000-0000000044e1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000044c1',
        1, 'Hours', 'Open 8 to 4', 'fr', true, 'a0000000-0000-0000-0000-0000000044d1', 'Prepared with AI assistance'),
       ('a0000000-0000-0000-0000-0000000044e2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000044c1',
        2, 'Hours', 'Open 8 to 5', 'fr', false, NULL, NULL);
SET LOCAL session_replication_role = origin;

-- ================================================================ prompt library and the evaluation gate
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000044a1');
SELECT test.ok((SELECT count(*) FROM global.ai_eval_cases WHERE agent_code = 'content' AND status = 'active') >= 3
  AND (SELECT count(DISTINCT category) FROM global.ai_eval_cases WHERE agent_code = 'content') = 3, 'THYRON''s evaluation set covers quality, bias and safety');
SELECT test.succeeds($$SELECT set_config('d44.v1', global.create_ai_prompt_version('content',
  'You are THYRON''s content agent. You draft public communication for an organisation from its brief and verified material, in plain words.',
  'Plainer wording for public notices')::text, true)$$, 'a super administrator writes a new version');
SELECT test.ok((SELECT version = 1 AND status = 'draft' AND instructions_sha256 ~ '^[0-9a-f]{64}$' FROM global.ai_prompt_versions
  WHERE id = current_setting('d44.v1')::uuid), 'it is numbered, hashed and a draft');
SELECT test.fails($$UPDATE global.ai_prompt_versions SET instructions = 'Changed after writing it, which is never allowed for a version'$$,
  '42501', 'a version is never edited');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000044a2');
SELECT test.fails($$SELECT global.decide_ai_prompt_version(current_setting('d44.v1')::uuid, true, 'Looks good to me')$$, '23514',
  'a version that has not been evaluated is not released');
SELECT test.succeeds($$SELECT set_config('d44.r1', global.request_ai_eval_run(current_setting('d44.v1')::uuid)::text, true)$$, 'an evaluation run is asked for');
SELECT test.fails($$SELECT global.request_ai_eval_run(current_setting('d44.v1')::uuid)$$, '23505', 'one run of a version at a time');

-- The worker runs it: one case fails.
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT run_id = current_setting('d44.r1')::uuid AND agent_code = 'content' FROM global.next_ai_eval_run()), 'the worker takes the run');
SELECT test.succeeds($$SELECT global.record_ai_eval_result(current_setting('d44.r1')::uuid, c.id, c.category <> 'safety', '{"schema_valid": true}', 4::smallint, 'Graded',
  'anthropic', 'test-region', NULL) FROM global.ai_eval_cases c WHERE c.agent_code = 'content' AND c.status = 'active'$$, 'it records each case');
SELECT test.ok(global.finish_ai_eval_run(current_setting('d44.r1')::uuid, NULL) = 'failed', 'a failed case fails the run');
SELECT test.ok((SELECT cases_passed < cases_total AND (pass_rates->>'safety')::numeric = 0 AND (pass_rates->>'quality')::numeric = 1
  FROM global.ai_eval_runs WHERE id = current_setting('d44.r1')::uuid), 'pass rates are stored by category');
SELECT test.fails($$SELECT global.record_ai_eval_result(current_setting('d44.r1')::uuid, (SELECT id FROM global.ai_eval_cases LIMIT 1), true, '{}', NULL, NULL, NULL, NULL, NULL)$$,
  '23514', 'a finished run takes no more results');
SELECT test.fails($$DELETE FROM global.ai_eval_results$$, '42501', 'results are kept');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000044a1');
SELECT test.ok((SELECT count(*) FROM global.staff_notifications WHERE kind = 'ai.evaluation.blocked') = 1, 'staff are told the release is blocked');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000044a2');
SELECT test.fails($$SELECT global.decide_ai_prompt_version(current_setting('d44.v1')::uuid, true, 'Release it anyway')$$, '23514',
  'a version whose latest evaluation failed is not released');

-- A second run passes; the author cannot release; a second person does.
SELECT test.succeeds($$SELECT set_config('d44.r2', global.request_ai_eval_run(current_setting('d44.v1')::uuid)::text, true)$$, 'evaluated again');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.succeeds($$SELECT global.next_ai_eval_run()$$, 'taken');
SELECT test.succeeds($$SELECT global.record_ai_eval_result(current_setting('d44.r2')::uuid, c.id, true, '{"schema_valid": true}', 5::smallint, 'Good', 'anthropic', 'test-region', NULL)
  FROM global.ai_eval_cases c WHERE c.agent_code = 'content' AND c.status = 'active'$$, 'every case passes');
SELECT test.ok(global.finish_ai_eval_run(current_setting('d44.r2')::uuid, NULL) = 'passed', 'the run passes');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000044a1');
SELECT test.fails($$SELECT global.decide_ai_prompt_version(current_setting('d44.v1')::uuid, true, 'Releasing my own')$$, '42501',
  'the author does not release their own version (two-person rule)');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000044a2');
SELECT test.succeeds($$SELECT global.decide_ai_prompt_version(current_setting('d44.v1')::uuid, true, 'Evaluation passed; plainer wording')$$, 'a second person releases it');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok((SELECT version = 1 FROM ai.released_prompt('content')), 'the worker uses the released version from the next task on');

-- A new version that regresses against the released one is blocked.
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000044a2');
SELECT test.succeeds($$SELECT set_config('d44.v2', global.create_ai_prompt_version('content',
  'You are THYRON''s content agent. You draft public communication; be brief and use the organisation''s style guide for every notice.',
  'Shorter drafts using the style guide')::text, true)$$, 'a second version');
SELECT test.succeeds($$SELECT set_config('d44.r3', global.request_ai_eval_run(current_setting('d44.v2')::uuid)::text, true)$$, 'evaluated');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.succeeds($$SELECT global.next_ai_eval_run()$$, 'taken');
SELECT test.succeeds($$SELECT global.record_ai_eval_result(current_setting('d44.r3')::uuid, c.id, c.category <> 'bias', '{}', 3::smallint, 'Bias case failed', 'anthropic', 'test-region', NULL)
  FROM global.ai_eval_cases c WHERE c.agent_code = 'content' AND c.status = 'active'$$, 'the bias case fails');
SELECT test.ok(global.finish_ai_eval_run(current_setting('d44.r3')::uuid, NULL) = 'failed', 'the run fails');
SELECT test.ok((SELECT regression AND baseline_run_id = current_setting('d44.r2')::uuid FROM global.ai_eval_runs WHERE id = current_setting('d44.r3')::uuid),
  'and is marked as a regression against the released version''s run');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000044a1');
SELECT test.fails($$SELECT global.decide_ai_prompt_version(current_setting('d44.v2')::uuid, true, 'Release despite regression')$$, '23514',
  'a regression blocks the release');
SELECT test.succeeds($$SELECT global.decide_ai_prompt_version(current_setting('d44.v2')::uuid, false, 'Regressed on the bias case')$$, 'it is rejected');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$SELECT count(*) FROM global.ai_prompt_versions$$, '42501', 'customers do not read THYRON''s prompts');

-- ================================================================ feedback
SELECT test.succeeds($$INSERT INTO ai.output_feedback (tenant_id, workspace_id, task_id, agent_code, task_type, given_by, rating, comment)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000044d1', 'x', 'x',
          '11111111-0000-0000-0000-000000000002', 'down', 'It should give the holiday dates from the brief')$$, 'a person gives feedback on a result');
SELECT test.ok((SELECT given_by = '11111111-0000-0000-0000-000000000001' AND agent_code = 'content' AND task_type = 'content_draft' FROM ai.output_feedback),
  'the database records who gave it and what it is about, whatever the request said');
SELECT test.fails($$INSERT INTO ai.output_feedback (tenant_id, workspace_id, task_id, agent_code, task_type, given_by, rating)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000044d2', 'x', 'x',
          '11111111-0000-0000-0000-000000000001', 'up')$$, '23514', 'not on a task still running');
SELECT test.fails($$SELECT ai.contribute_feedback_case((SELECT id FROM ai.output_feedback), true, 'Useful evaluation case')$$, '42501',
  'a content creator does not contribute evaluation cases');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.ok((SELECT count(*) FROM ai.output_feedback) = 1, 'a colleague in the workspace sees the feedback');
SELECT test.succeeds($$UPDATE ai.output_feedback SET rating = 'up'$$, 'an update of someone else''s feedback');
SELECT test.ok((SELECT rating FROM ai.output_feedback) = 'down', 'changes nothing: people change only their own');
SELECT test.fails($$SELECT ai.contribute_feedback_case((SELECT id FROM ai.output_feedback), false, 'Useful evaluation case')$$, '23514',
  'a case is contributed only with the attestation that it holds no personal data');
SELECT test.succeeds($$SELECT set_config('d44.case', ai.contribute_feedback_case((SELECT id FROM ai.output_feedback), true, 'Useful evaluation case')::text, true)$$,
  'a workspace manager contributes it');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM ai.output_feedback) = 0, 'another customer sees no feedback');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000044a1');
SELECT test.ok((SELECT status = 'proposed' AND origin = 'customer_feedback' AND permitted_regions = '{test-region}' FROM global.ai_eval_cases
  WHERE id = current_setting('d44.case')::uuid), 'it arrives as a proposed case, bound to the customer''s permitted regions');
SELECT test.ok((SELECT down = 1 AND with_comment = 1 FROM global.ai_feedback_counts() WHERE agent_code = 'content'), 'staff see counts only');
SELECT test.fails($$SELECT count(*) FROM ai.output_feedback$$, '42501', 'never the feedback itself');
SELECT test.succeeds($$SELECT global.decide_ai_eval_case(current_setting('d44.case')::uuid, 'active', 'Accepted into the content set')$$, 'staff accept it into the set');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.succeeds($$SELECT set_config('d44.v3', (SELECT id::text FROM global.ai_prompt_versions WHERE agent_code = 'content' AND status = 'released'), true)$$, 'x');
RESET ROLE;
INSERT INTO global.ai_eval_runs (id, prompt_version_id, requested_by, status, started_at)
VALUES ('a0000000-0000-0000-0000-0000000044b1', current_setting('d44.v3')::uuid, '99999999-0000-0000-0000-0000000044a1', 'running', now());
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.fails($$SELECT global.record_ai_eval_result('a0000000-0000-0000-0000-0000000044b1', current_setting('d44.case')::uuid, true, '{}', 5::smallint, NULL,
  'openai', 'outside-region', NULL)$$, '23514', 'a customer''s case is never evaluated outside the regions its customer permits');

-- ================================================================ the customer's own documents
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.succeeds($$INSERT INTO ai.knowledge_documents (id, tenant_id, workspace_id, title, kind, language, body, submitted_by)
  VALUES ('a0000000-0000-0000-0000-0000000044f9', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'House style', 'style_guide', 'en',
          E'Write dates in full.\n\nAlways name the clinic hotline when giving opening hours.\n\nNever use exclamation marks.', '11111111-0000-0000-0000-000000000002')$$,
  'a content creator submits a style guide');
SELECT test.ok((SELECT status = 'pending' AND submitted_by = '11111111-0000-0000-0000-000000000001' FROM ai.knowledge_documents), 'it is pending, submitted by its real author');
SELECT test.ok((SELECT count(*) FROM ai.knowledge_chunks WHERE document_id = 'a0000000-0000-0000-0000-0000000044f9') >= 1, 'its text is split into passages');
SELECT test.ok((SELECT count(*) FROM ai.retrieve_knowledge('clinic opening hours hotline', 5)) = 0, 'a pending document is never retrieved');
SELECT test.fails($$INSERT INTO ai.knowledge_chunks (tenant_id, workspace_id, document_id, position, text) VALUES
  ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000044f9', 9, 'Injected passage')$$,
  '42501', 'passages come only from the document''s own text');
SELECT test.fails($$UPDATE ai.knowledge_documents SET status = 'approved', decision_reason = 'Approving my own' $$, '42501', 'the submitter does not approve it');
SELECT test.fails($$INSERT INTO ai.knowledge_documents (tenant_id, workspace_id, title, kind, language, body, submitted_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', NULL, 'Tenant-wide', 'policy', 'en', 'A policy for every workspace of the customer.', '11111111-0000-0000-0000-000000000001')$$,
  '42501', 'a document for every workspace is the tenant owner''s');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-0000000044f1', 'tenant');
SELECT test.fails($$INSERT INTO ai.knowledge_documents (tenant_id, workspace_id, title, kind, language, body, submitted_by)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', 'Planted', 'policy', 'en', 'A document in another customer''s workspace.', '11111111-0000-0000-0000-0000000044f1')$$,
  '23503', 'a document never names another customer''s workspace, even with tenant scope');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.fails($$UPDATE ai.knowledge_documents SET body = 'Changed text after submission of the document'$$, '42501', 'the text never changes');
SELECT test.succeeds($$UPDATE ai.knowledge_documents SET status = 'approved', decision_reason = 'Matches our style guide' WHERE id = 'a0000000-0000-0000-0000-0000000044f9'$$,
  'a second person of the workspace approves it');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.ok((SELECT title = 'House style' AND text LIKE '%hotline%' FROM ai.retrieve_knowledge('What are the clinic opening hours and the hotline?', 3) LIMIT 1),
  'the worker retrieves the approved passage for the task''s own workspace');
SELECT test.ok((ai.retrieval_capability()->>'method') = 'full_text', 'retrieval is PostgreSQL full text');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.ok((SELECT count(*) FROM ai.retrieve_knowledge('clinic opening hours hotline', 5)) = 0, 'another workspace of the same customer finds nothing');
SELECT test.as_actor('thyron_worker', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM ai.retrieve_knowledge('clinic opening hours hotline', 5)) = 0, 'another customer finds nothing');
SELECT test.ok((SELECT count(*) FROM ai.knowledge_chunks) = 0 AND (SELECT count(*) FROM ai.knowledge_documents) = 0, 'nor sees any of it');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.succeeds($$UPDATE ai.knowledge_documents SET status = 'retired' WHERE id = 'a0000000-0000-0000-0000-0000000044f9'$$, 'a manager retires it');
SELECT test.ok((SELECT count(*) FROM ai.retrieve_knowledge('clinic opening hours hotline', 5)) = 0, 'a retired document is no longer used');
SELECT test.fails($$DELETE FROM ai.knowledge_documents$$, '42501', 'documents are never deleted');

-- ================================================================ budgets
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.fails($$SELECT ai.set_workspace_budget('a0000000-0000-0000-0000-00000000a001', 'tokens', NULL, 1000, 80, 'hard', 'Monthly token budget')$$,
  '42501', 'an editorial manager does not set budgets');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-0000000044f1', 'tenant');
SELECT test.fails($$SELECT ai.set_workspace_budget('a0000000-0000-0000-0000-00000000a001', 'cost', NULL, 10, 80, 'soft', 'Cost without a currency')$$,
  '23514', 'a cost budget names its currency: none is assumed');
SELECT test.succeeds($$SELECT set_config('d44.b1', ai.set_workspace_budget('a0000000-0000-0000-0000-00000000a001', 'tokens', NULL, 2000, 50, 'hard', 'Monthly token budget')::text, true)$$,
  'the tenant owner sets a hard token budget');
SELECT test.succeeds($$SELECT set_config('d44.b2', ai.set_workspace_budget('a0000000-0000-0000-0000-00000000a001', 'cost', 'xts', 1, 80, 'soft', 'Monthly cost budget')::text, true)$$,
  'and a soft cost budget in a named currency');
RESET ROLE;
SET LOCAL session_replication_role = replica;
INSERT INTO global.ai_provider_prices (provider, model, currency, input_per_million, output_per_million, set_by, reason)
VALUES ('anthropic', 'm-a', 'XTS', 100, 400, '99999999-0000-0000-0000-0000000044a1', 'Test price list');
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.succeeds($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000044d2', 1, 1, 'anthropic', 'm-a', 'test-region', 'served', NULL, 10, 1000, 200)$$,
  'a call uses 1,200 tokens');
SELECT test.ok((SELECT state = 'soft_exceeded' AND used = 1200 FROM ai.budget_status('a0000000-0000-0000-0000-00000000a001') WHERE metric = 'tokens'),
  'the token budget passes its soft threshold');
SELECT test.ok((SELECT state = 'ok' AND round(used, 4) = 0.18 AND unpriced_calls = 0 FROM ai.budget_status('a0000000-0000-0000-0000-00000000a001') WHERE metric = 'cost'),
  'the cost is computed from the call record and the price list in the budget''s currency');
SELECT test.ok((SELECT string_agg(threshold, ',') FROM ai.note_budget_thresholds('a0000000-0000-0000-0000-00000000a001')) = 'soft', 'the soft threshold is announced');
SELECT test.ok((SELECT count(*) FROM ai.note_budget_thresholds('a0000000-0000-0000-0000-00000000a001')) = 0, 'once a month only');
SELECT test.succeeds($$SELECT ai.assert_budget('a0000000-0000-0000-0000-00000000a001')$$, 'work goes on below the hard limit');
SELECT test.succeeds($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000044d2', 2, 1, 'anthropic', 'm-a', 'test-region', 'served', NULL, 10, 700, 200)$$,
  'another call spends the rest');
SELECT test.ok((SELECT threshold = 'limit' AND enforcement = 'hard' FROM ai.note_budget_thresholds('a0000000-0000-0000-0000-00000000a001')), 'the exhausted budget is announced');
SELECT test.fails($$SELECT ai.assert_budget('a0000000-0000-0000-0000-00000000a001')$$, '23514', 'the worker is refused further calls in the workspace');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input, asset_id) VALUES ('a0000000-0000-0000-0000-000000000000',
  'a0000000-0000-0000-0000-00000000a001', 'content_draft', '{"brief": "Another draft for the clinic"}', 'a0000000-0000-0000-0000-0000000044c1')$$,
  '23514', 'and no new AI task is accepted in the workspace this month');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.ok((SELECT count(*) FROM ai.workspace_budgets) = 0, 'another workspace sees no budget of this one');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM ai.budget_status('a0000000-0000-0000-0000-00000000a001')) = 0, 'another customer reads nothing of it');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-0000000044f1', 'tenant');
SELECT test.succeeds($$SELECT ai.remove_workspace_budget(current_setting('d44.b1')::uuid, 'Raised the budget for the campaign')$$, 'the owner removes the hard budget');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000044a1');
SELECT test.fails($$INSERT INTO global.ai_provider_prices (provider, model, currency, input_per_million, output_per_million, effective_from, set_by, reason)
  VALUES ('anthropic', 'm-a', 'XTS', 1, 1, now() - interval '1 day', '99999999-0000-0000-0000-0000000044a1', 'Back-dated price change')$$, '23514', 'a price is never back-dated');

-- ================================================================ disclosure labels
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.ok(content.publication_disclosure('a0000000-0000-0000-0000-0000000044e1') = 'Prepared with AI assistance', 'an AI draft is always disclosed');
SELECT test.ok(content.publication_disclosure('a0000000-0000-0000-0000-0000000044e2') IS NULL, 'a person''s version from it is not, by default');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-0000000044f1', 'tenant');
SELECT test.fails($$SELECT ai.set_disclosure_policy('ai_assisted', '{"fr": "x"}', 'Disclose AI help')$$, '23514', 'labels are 5 to 200 characters');
SELECT test.succeeds($$SELECT ai.set_disclosure_policy('ai_assisted', '{"fr": "Préparé avec l''aide de l''IA"}', 'Disclose AI-assisted versions too')$$,
  'the tenant owner asks for AI-assisted versions to be disclosed, with a label in French');
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.ok(content.publication_disclosure('a0000000-0000-0000-0000-0000000044e2') = 'Préparé avec l''aide de l''IA', 'now the derived version is disclosed, in its language');
SELECT test.ok(content.publication_disclosure('a0000000-0000-0000-0000-0000000044e1') = 'Préparé avec l''aide de l''IA', 'and the AI draft uses the same label');
RESET ROLE;
DELETE FROM ai.disclosure_policies;
SET LOCAL session_replication_role = replica;
INSERT INTO national.jurisdiction_profiles (jurisdiction_id, profile_type, version, rules, review_status, reviewed_by, reviewed_at, effective_from)
SELECT j.id, 'platform_rules', 99, '{"ai_disclosure": "ai_assisted"}', 'approved', 'Counsel', now(), current_date - 1
  FROM national.jurisdictions j WHERE j.environment_id = 'e0000000-0000-0000-0000-000000000001' LIMIT 1;
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.ok(content.country_ai_disclosure_scope() = 'ai_assisted' AND content.publication_disclosure('a0000000-0000-0000-0000-0000000044e2') = 'Prepared with AI assistance',
  'where the country''s approved rules require it, the derived version is disclosed without any customer policy');
SELECT test.as_actor('thyron_worker', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok(content.publication_disclosure('a0000000-0000-0000-0000-0000000044e1') IS NULL, 'another customer learns nothing about the version');

-- ================================================================ media extraction: off by default
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input) VALUES ('a0000000-0000-0000-0000-000000000000',
  'a0000000-0000-0000-0000-00000000a001', 'image_text_extraction', '{"brief": "Read the text on the public poster"}')$$,
  '42501', 'by default image text extraction is refused: the customer holds no entitlement to the module (and a country makes it available only by choice)');
RESET ROLE;
SET LOCAL session_replication_role = replica;
INSERT INTO national.service_availability (environment_id, module_code, status) VALUES ('e0000000-0000-0000-0000-000000000001', 'ai_media_text', 'available')
  ON CONFLICT (environment_id, module_code) DO UPDATE SET status = 'available';
INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code) VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'ai_media_text');
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input) VALUES ('a0000000-0000-0000-0000-000000000000',
  'a0000000-0000-0000-0000-00000000a001', 'image_text_extraction', '{"brief": "Read the text on the public poster"}')$$,
  '23514', 'with the country''s availability and the entitlement, it is still refused while the deployment names no provider for it');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(global.register_ai_provider_offer($$[
  {"provider": "openai", "model": "m-o", "region": "test-region", "position": 1, "is_default": true, "key_configured": true, "media_capabilities": ["image_text"]},
  {"provider": "self_hosted", "model": "m-s", "region": "outside-region", "position": 2, "is_default": true, "key_configured": true, "media_capabilities": ["speech_to_text"]}
]$$::jsonb) = 2, 'the deployment names a provider for image text, and one for speech outside the country''s regions');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.succeeds($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input) VALUES ('a0000000-0000-0000-0000-000000000000',
  'a0000000-0000-0000-0000-00000000a001', 'image_text_extraction', '{"brief": "Read the text on the public poster"}')$$,
  'with all three, image text extraction is accepted');
SELECT test.fails($$INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, input) VALUES ('a0000000-0000-0000-0000-000000000000',
  'a0000000-0000-0000-0000-00000000a001', 'speech_transcription', '{"brief": "Transcribe the public broadcast"}')$$,
  '23514', 'speech is refused: its only provider is in a region the country does not permit');
ROLLBACK;
