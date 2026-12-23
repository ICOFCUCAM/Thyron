-- Milestone M19 (migration 0040): the AI provider chain. The regions a task
-- may be processed in, the provider calls recorded per task, the provider
-- that served it recorded on the task, and no call recorded (or served) in a
-- region the country and the registration do not allow.
BEGIN;
-- Setup as the superuser: Testland allows a second AI region, so that a
-- registration can narrow the choice; triggers are set aside for the setup only.
SET LOCAL session_replication_role = replica;
UPDATE national.environments SET ai_processing_regions = '{test-region,second-region}' WHERE id = 'e0000000-0000-0000-0000-000000000001';
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id, created_by)
VALUES ('a0000000-0000-0000-0000-0000000034c1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'fact_sheet',
        'a0000000-0000-0000-0000-0000000000a1', '11111111-0000-0000-0000-000000000001');
INSERT INTO ai.tasks (id, tenant_id, workspace_id, task_type, agent_code, input, asset_id, token_budget, requested_by, status)
VALUES ('a0000000-0000-0000-0000-0000000034d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'content_draft', 'content',
        '{"brief": "Clinic hours"}', 'a0000000-0000-0000-0000-0000000034c1', 60000, '11111111-0000-0000-0000-000000000001', 'queued'),
       ('a0000000-0000-0000-0000-0000000034d2', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'content_draft', 'content',
        '{"brief": "Clinic hours"}', 'a0000000-0000-0000-0000-0000000034c1', 60000, '11111111-0000-0000-0000-000000000001', 'queued');
SET LOCAL session_replication_role = origin;

-- ---------------------------------------------------------------- permitted regions
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.ok(ai.permitted_ai_regions() = '{second-region,test-region}', 'without a registration, the country''s AI processing regions are permitted');
SELECT test.ok(ai.national_environment_code() = 'ZZ', 'the worker learns the customer''s country code for its metrics');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(ai.permitted_ai_regions() = '{}', 'with no tenant context, no region is permitted');
RESET ROLE;
SET LOCAL session_replication_role = replica;
INSERT INTO commercial.deployment_registrations (tenant_id, licence_id, deployment_model, technical_mode, data_storage_locations, processing_locations,
  backup_locations, access_locations, ai_processing_locations, status, activated_at)
VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-0000000e0001', 'vendor_operated', 'dedicated_cloud', '{zz-9}', '{zz-9}', '{zz-9}',
        '{ZZ}', '{test-region}', 'active', now());
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.ok(ai.permitted_ai_regions() = '{test-region}', 'a live registration narrows them to its AI processing locations');

-- ---------------------------------------------------------------- recording provider calls
SELECT test.fails($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000034d1', 1, 1, 'anthropic', 'model-a', 'test-region', 'served', NULL, 10)$$,
  '23514', 'calls are recorded only for an executing task');
SELECT test.succeeds($$UPDATE ai.tasks SET status = 'executing', model_provider = 'anthropic', model_name = 'model-a', model_region = 'test-region'
  WHERE id = 'a0000000-0000-0000-0000-0000000034d1'$$, 'the worker starts the task on the first permitted provider');
SELECT test.fails($$INSERT INTO ai.provider_calls (tenant_id, workspace_id, task_id, call_no, position, provider, model, region, outcome)
  VALUES ('a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'a0000000-0000-0000-0000-0000000034d1', 1, 1, 'x', 'y', 'test-region', 'served')$$,
  '42501', 'calls are recorded only through ai.record_provider_call');
SELECT test.fails($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000034d1', 1, 1, 'openai', 'model-b', 'second-region', 'outage', 'unavailable', 5)$$,
  '23514', 'a call to a provider in a region the registration does not list is refused, even though the country allows it');
SELECT test.fails($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000034d1', 1, 1, 'openai', 'model-b', 'elsewhere', 'served', NULL, 5)$$,
  '23514', 'and a call served in a region the country does not allow');
SELECT test.fails($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000034d1', 1, 1, 'anthropic', 'model-a', 'test-region', 'not_permitted', NULL, 0)$$,
  '23514', 'a permitted provider is not recorded as passed over');
SELECT test.succeeds($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000034d1', 1, 1, 'anthropic', 'model-a', 'test-region', 'outage', 'unavailable', 1200)$$,
  'the primary''s outage is recorded');
SELECT test.succeeds($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000034d1', 1, 2, 'hetzner', 'model-c', 'second-region', 'not_permitted', NULL, 0)$$,
  'a fallback in a region not permitted is recorded as passed over');
SELECT test.succeeds($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000034d1', 1, 3, 'self_hosted', 'model-d', 'test-region', 'served', 'unavailable', 800)$$,
  'the fallback that served is recorded');
SELECT test.ok((SELECT model_provider = 'self_hosted' AND model_name = 'model-d' AND model_region = 'test-region' FROM ai.tasks
  WHERE id = 'a0000000-0000-0000-0000-0000000034d1'), 'the task names the provider that served it');
SELECT test.ok((SELECT string_agg(position || ':' || provider || ':' || outcome || ':' || COALESCE(reason, '-'), ',' ORDER BY id) FROM ai.provider_calls
  WHERE task_id = 'a0000000-0000-0000-0000-0000000034d1') = '1:anthropic:outage:unavailable,2:hetzner:not_permitted:-,3:self_hosted:served:-',
  'every provider asked or passed over is recorded in chain order; a served call carries no failure reason');
SELECT test.fails($$UPDATE ai.provider_calls SET outcome = 'failed'$$, '42501', 'the record is append-only for the worker');
SELECT test.fails($$DELETE FROM ai.provider_calls$$, '42501', 'and cannot be deleted');
SELECT test.fails($$UPDATE ai.tasks SET model_region = 'elsewhere' WHERE id = 'a0000000-0000-0000-0000-0000000034d1'$$,
  '23514', 'the serving region of an executing task cannot move outside the country''s AI regions');
RESET ROLE;
SELECT test.fails($$UPDATE ai.provider_calls SET outcome = 'failed'$$, '42501', 'not even the owner changes a recorded call');
SET LOCAL session_replication_role = replica;
DELETE FROM commercial.deployment_registrations WHERE tenant_id = 'a0000000-0000-0000-0000-000000000000';
SET LOCAL session_replication_role = origin;
SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.succeeds($$UPDATE ai.tasks SET model_region = 'second-region' WHERE id = 'a0000000-0000-0000-0000-0000000034d1'$$,
  'without the registration, another of the country''s regions is allowed mid-task');

-- ---------------------------------------------------------------- customers' view and isolation
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM ai.provider_calls WHERE task_id = 'a0000000-0000-0000-0000-0000000034d1') = 3, 'the customer sees who processed its task');
SELECT test.fails($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000034d1', 1, 1, 'anthropic', 'model-a', 'test-region', 'served', NULL, 1)$$,
  '42501', 'the application cannot record provider calls');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000000003');
SELECT test.ok((SELECT count(*) FROM ai.provider_calls) = 0, 'another workspace of the same customer sees none of them');
SELECT test.as_actor('thyron_worker', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM ai.provider_calls) = 0, 'nor does another customer');
SELECT test.fails($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000034d2', 1, 1, 'anthropic', 'model-a', 'test-region', 'served', NULL, 1)$$,
  '23514', 'and it cannot record calls for another customer''s task');
RESET ROLE;
ROLLBACK;
