-- Milestone M21 workstream D (migration 0051): AI provider controls. The
-- deployment's offer is the upper bound; the staff's configuration is
-- proposed and approved by two different super administrators, may narrow
-- but never widen the offer, and is never edited; the customer chooses
-- among the platform's providers, and the database refuses a call to a
-- provider the customer has not chosen; kill switches carry their reason.
BEGIN;
SET LOCAL session_replication_role = replica;
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-0000000043a1', 'staff|d43-a', 'Super A', 'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-0000000043a2', 'staff|d43-b', 'Super B', 'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-0000000043a3', 'staff|d43-o', 'Operator', 'human', 'platform_operator', 'active');
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-0000000043f1', 'idp|d43-owner', 'owner43@a.test', 'Owner 43');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-0000000043f1', NULL, 'tenant_owner');
UPDATE national.environments SET ai_processing_regions = '{test-region,second-region}' WHERE id = 'e0000000-0000-0000-0000-000000000001';
INSERT INTO content.assets (id, tenant_id, workspace_id, content_type, responsible_organisation_id, created_by)
VALUES ('a0000000-0000-0000-0000-0000000043c1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'fact_sheet',
        'a0000000-0000-0000-0000-0000000000a1', '11111111-0000-0000-0000-000000000001');
INSERT INTO ai.tasks (id, tenant_id, workspace_id, task_type, agent_code, input, asset_id, token_budget, requested_by, status)
VALUES ('a0000000-0000-0000-0000-0000000043d1', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'content_draft', 'content',
        '{"brief": "Clinic hours"}', 'a0000000-0000-0000-0000-0000000043c1', 60000, '11111111-0000-0000-0000-000000000001', 'queued');
SET LOCAL session_replication_role = origin;

-- ---------------------------------------------------------------- the deployment's offer
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(global.register_ai_provider_offer($$[
  {"provider": "anthropic", "model": "m-a", "region": "test-region", "position": 1, "is_default": true, "key_configured": true, "streaming": true},
  {"provider": "openai", "model": "m-o", "region": "test-region", "position": 2, "is_default": true, "key_configured": true},
  {"provider": "openai", "model": "m-o2", "region": "second-region", "position": 2, "is_default": false, "key_configured": true},
  {"provider": "hetzner", "model": "m-h", "region": "outside-region", "position": 3, "is_default": true, "key_configured": false}
]$$::jsonb) = 4, 'the worker registers what the deployment offers (keys only as configured or not)');
SELECT test.fails($$INSERT INTO global.ai_provider_offer (provider, model, region, deployment_position, is_default, key_configured)
  VALUES ('openai', 'x', 'test-region', 9, false, true)$$, '42501', 'the offer is written only through its function');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.fails($$SELECT count(*) FROM global.ai_provider_offer$$, '42501', 'customers do not read the offer itself');
SELECT test.fails($$SELECT global.register_ai_provider_offer('[]')$$, '42501', 'and cannot register one');
SELECT test.ok((SELECT string_agg(chain_position || ':' || provider || ':' || region, ',' ORDER BY chain_position) FROM ai.platform_providers())
  = '1:anthropic:test-region,2:openai:test-region,3:hetzner:outside-region', 'with no staff configuration, customers see the deployment''s own chain');

-- ---------------------------------------------------------------- proposing and approving
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000043a3');
SELECT test.fails($$SELECT global.propose_ai_provider_config('custom', '[{"provider": "openai", "model": "m-o", "region": "test-region"}]', 'Operator proposal reason')$$,
  '42501', 'a platform operator does not propose the configuration');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000043a1');
SELECT test.fails($$SELECT global.propose_ai_provider_config('custom', '[{"provider": "mistery", "model": "m-x", "region": "test-region"}]', 'Add a provider not offered')$$,
  '23514', 'a provider the deployment does not offer is refused: the configuration never widens it');
SELECT test.fails($$SELECT global.propose_ai_provider_config('custom', '[{"provider": "openai", "model": "m-o", "region": "elsewhere-region"}]', 'Move OpenAI elsewhere')$$,
  '23514', 'nor a region the deployment does not offer for the provider');
SELECT test.fails($$SELECT global.propose_ai_provider_config('custom', '[{"provider": "openai", "model": "bigger-model", "region": "test-region"}]', 'Use another model')$$,
  '23514', 'nor a model the deployment does not offer');
SELECT test.fails($$SELECT global.propose_ai_provider_config('custom', '[{"provider": "hetzner", "model": "m-h", "region": "outside-region"}]', 'Hetzner only for a while')$$,
  '23514', 'nor a provider whose key is not configured in the deployment''s secrets');
SELECT test.fails($$SELECT global.propose_ai_provider_config('custom', '[{"provider": "openai", "model": "m-o", "region": "test-region"}, {"provider": "openai", "model": "m-o2", "region": "second-region"}]', 'OpenAI twice in the chain')$$,
  '23514', 'nor a provider listed twice');
SELECT test.fails($$SELECT global.propose_ai_provider_config('custom', '[{"provider": "openai", "model": "m-o", "region": "test-region", "key": "sk-123"}]', 'Entry with an extra field')$$,
  '23514', 'an entry holds only a provider, a model and a region: never a key');
SELECT test.fails($$SELECT global.propose_ai_provider_config('custom', '[{"provider": "openai", "model": "m-o", "region": "test-region"}]', 'short')$$,
  '23514', 'a proposal gives a reason');
SELECT test.succeeds($$SELECT set_config('d43.p1', global.propose_ai_provider_config('custom',
  '[{"provider": "openai", "model": "m-o2", "region": "second-region"}, {"provider": "anthropic", "model": "m-a", "region": "test-region"}]',
  'OpenAI first while the primary is degraded')::text, true)$$, 'a super administrator proposes a narrower order with another offered region');
SELECT test.fails($$SELECT global.propose_ai_provider_config('deployment', NULL, 'A second open proposal for the chain')$$,
  '23505', 'one proposal is open at a time');
SELECT test.ok((SELECT count(*) FROM global.staff_notifications WHERE kind = 'ai.provider_config.proposed') = 0,
  'the proposer''s own inbox is not notified (row-level security shows only the reader''s)');
SELECT test.fails($$SELECT global.decide_ai_provider_config(current_setting('d43.p1')::uuid, true, 'Approving my own')$$,
  '42501', 'the proposer cannot approve their own proposal (two-person rule)');
SELECT test.fails($$UPDATE global.ai_provider_configs SET status = 'active'$$, '42501', 'staff cannot change a configuration directly');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000043a2');
SELECT test.ok((SELECT count(*) FROM global.staff_notifications WHERE kind = 'ai.provider_config.proposed') = 1, 'the second super administrator is asked to decide');
SELECT test.succeeds($$SELECT global.decide_ai_provider_config(current_setting('d43.p1')::uuid, true, 'Checked against the outage report')$$,
  'a second super administrator approves it');
SELECT test.ok((SELECT status = 'active' AND decided_by = '99999999-0000-0000-0000-0000000043a2' AND version = 1 FROM global.ai_provider_configs
  WHERE id = current_setting('d43.p1')::uuid), 'the approved version is in force, with who approved it');
SELECT test.ok((SELECT count(*) FROM global.ai_provider_configs WHERE status = 'active') = 1, 'exactly one version is in force');
SELECT test.fails($$SELECT global.decide_ai_provider_config(current_setting('d43.p1')::uuid, false, 'Deciding twice')$$, '23514', 'a decided proposal is closed');
RESET ROLE;
SELECT test.fails($$UPDATE global.ai_provider_configs SET entries = '[]', mode = 'deployment' WHERE version = 1$$, '42501',
  'not even the owner edits what a version says: the table is the audit trail');
SELECT test.fails($$DELETE FROM global.ai_provider_configs$$, '42501', 'and versions are never deleted');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.ok((SELECT string_agg(chain_position || ':' || provider || ':' || region, ',' ORDER BY chain_position) FROM ai.platform_providers())
  = '1:openai:second-region,2:anthropic:test-region', 'customers see the configured order at once');
SELECT test.fails($$SELECT count(*) FROM global.ai_provider_configs$$, '42501', 'customers do not read staff proposals');
SELECT test.ok((SELECT version = 1 AND mode = 'custom' FROM ai.active_provider_config()), 'the configuration in force is readable through its function');

-- The deployment narrows later: the active configuration still names an entry, but a new approval re-checks the offer.
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000043a1');
SELECT test.succeeds($$SELECT set_config('d43.p2', global.propose_ai_provider_config('custom',
  '[{"provider": "anthropic", "model": "m-a", "region": "test-region"}]', 'Back to the primary alone')::text, true)$$, 'a second proposal');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(global.register_ai_provider_offer($$[
  {"provider": "openai", "model": "m-o", "region": "test-region", "position": 1, "is_default": true, "key_configured": true}
]$$::jsonb) = 1, 'the deployment is redeployed without the primary');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000043a2');
SELECT test.fails($$SELECT global.decide_ai_provider_config(current_setting('d43.p2')::uuid, true, 'Approving after the change')$$,
  '23514', 'approval checks the offer again: a provider the deployment dropped cannot be approved');
SELECT test.succeeds($$SELECT global.decide_ai_provider_config(current_setting('d43.p2')::uuid, false, 'No longer offered here')$$, 'it is refused instead');
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000043a1');
SELECT test.succeeds($$SELECT set_config('d43.p3', global.propose_ai_provider_config('deployment', NULL, 'Use the deployment''s own chain again')::text, true)$$,
  'a proposal to go back to the deployment''s own settings');
SELECT test.succeeds($$SELECT global.withdraw_ai_provider_config(current_setting('d43.p3')::uuid, 'Proposed by mistake')$$, 'its proposer withdraws it');
SELECT test.ok((SELECT string_agg(version || ':' || status, ',' ORDER BY version) FROM global.ai_provider_configs) = '1:active,2:refused,3:withdrawn',
  'every version stays, with its outcome');
SELECT test.as_actor('thyron_worker', NULL, NULL, NULL);
SELECT test.ok(global.register_ai_provider_offer($$[
  {"provider": "anthropic", "model": "m-a", "region": "test-region", "position": 1, "is_default": true, "key_configured": true, "streaming": true},
  {"provider": "openai", "model": "m-o", "region": "test-region", "position": 2, "is_default": true, "key_configured": true},
  {"provider": "openai", "model": "m-o2", "region": "second-region", "position": 2, "is_default": false, "key_configured": true}
]$$::jsonb) = 3, 'the deployment is back');

-- ---------------------------------------------------------------- the customer's choice
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000002');
SELECT test.fails($$SELECT ai.set_provider_choice('{anthropic}', 'Only Claude for us')$$, '42501', 'an editorial manager does not choose the providers');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-0000000043f1', 'tenant');
SELECT test.ok(ai.permitted_ai_providers() IS NULL, 'with no choice, every provider the platform offers may process the customer''s work');
SELECT test.fails($$SELECT ai.set_provider_choice('{hetzner}', 'A provider THYRON does not offer')$$, '23514', 'only a provider the platform offers');
SELECT test.fails($$SELECT ai.set_provider_choice('{}', 'No provider at all')$$, '23514', 'at least one: stopping AI is the kill switch''s job');
SELECT test.succeeds($$SELECT ai.set_provider_choice('{anthropic}', 'Board decision on AI providers')$$, 'the tenant owner chooses');
SELECT test.ok(ai.permitted_ai_providers() = '{anthropic}', 'the choice is in force');
SELECT test.fails($$UPDATE ai.provider_choices SET providers = '{openai}'$$, '42501', 'the choice changes only through its function');
SELECT test.fails($$DELETE FROM ai.provider_choice_history$$, '42501', 'its history is append-only');
SELECT test.ok((SELECT count(*) FROM ai.provider_choice_history) = 1, 'the history records who chose what and why');

SELECT test.as_actor('thyron_worker', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.succeeds($$UPDATE ai.tasks SET status = 'executing', model_provider = 'anthropic', model_name = 'm-a', model_region = 'test-region'
  WHERE id = 'a0000000-0000-0000-0000-0000000043d1'$$, 'the task starts');
SELECT test.fails($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000043d1', 1, 1, 'openai', 'm-o', 'test-region', 'served', NULL, 10, 100, 50)$$,
  '23514', 'a call served by a provider the customer has not chosen is refused, even in a permitted region');
SELECT test.succeeds($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000043d1', 1, 1, 'openai', 'm-o', 'test-region', 'not_permitted', NULL, 0, 0, 0)$$,
  'it is recorded as passed over');
SELECT test.fails($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000043d1', 1, 2, 'anthropic', 'm-a', 'test-region', 'not_permitted', NULL, 0, 0, 0)$$,
  '23514', 'a chosen provider in a permitted region is not recorded as passed over');
SELECT test.succeeds($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000043d1', 1, 2, 'anthropic', 'm-a', 'test-region', 'served', NULL, 900, 1200, 300)$$,
  'the chosen provider serves the call, with its tokens');
SELECT test.ok((SELECT string_agg(provider || ':' || outcome || ':' || input_tokens || '+' || output_tokens, ',' ORDER BY id) FROM ai.provider_calls
  WHERE task_id = 'a0000000-0000-0000-0000-0000000043d1') = 'openai:not_permitted:0+0,anthropic:served:1200+300', 'the record holds each call''s tokens');
SELECT test.succeeds($$SELECT ai.record_provider_call('a0000000-0000-0000-0000-0000000043d1', 2, 2, 'anthropic', 'm-a', 'test-region', 'served', NULL, 10)$$,
  'the M19 form without tokens still works');

SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-0000000043f1', 'tenant');
SELECT test.succeeds($$SELECT ai.set_provider_choice(NULL, 'Back to every provider THYRON offers')$$, 'the owner clears the choice');
SELECT test.ok(ai.permitted_ai_providers() IS NULL AND (SELECT count(*) FROM ai.provider_choice_history) = 2, 'cleared, and recorded');
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', 'b0000000-0000-0000-0000-00000000b001', '22222222-0000-0000-0000-000000000001');
SELECT test.ok((SELECT count(*) FROM ai.provider_choice_history) = 0, 'another customer sees none of it');

-- ---------------------------------------------------------------- kill switches with their reason
SELECT test.as_actor('thyron_platform_admin', NULL, NULL, '99999999-0000-0000-0000-0000000043a1');
SELECT test.succeeds($$UPDATE global.ai_agents SET status = 'disabled', status_reason = 'Under review after a quality report', status_changed_at = now()
  WHERE code = 'research'$$, 'staff switch an agent off with a reason customers will see');
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', '11111111-0000-0000-0000-000000000001');
SELECT test.ok((SELECT NOT active AND reason = 'Under review after a quality report' FROM ai.kill_switch_status() WHERE scope = 'agent' AND code = 'research'),
  'the customer sees the switch, off, with its reason');
SELECT test.ok((SELECT active AND reason IS NULL FROM ai.kill_switch_status() WHERE scope = 'customer'), 'and that its own AI is on');
SELECT test.as_actor('thyron_app', NULL, NULL, NULL);
SELECT test.ok((SELECT count(*) FROM ai.kill_switch_status()) = 0, 'without a customer context, nothing');
ROLLBACK;
