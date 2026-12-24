-- THYRON database migration 0051: AI provider controls (milestone M21,
-- workstream D "AI controls"; review items 171, 172, 185; spec 03 §6.3 and §6.11).
--
-- M19 made the AI provider chain a deployment setting (migration 0040). M21
-- lets THYRON staff order and narrow it in the staff console, and each
-- customer choose which of THYRON's providers may process its work, without
-- either ever widening what the deployment and the country allow:
--
--   * global.ai_provider_offer: what the deployment offers, registered by the
--     AI worker at start-up from its own configuration (the providers of its
--     chain, each with the models and regions the deployment allows, and
--     whether the provider's key is configured: a yes or no, never the key).
--     It is the upper bound: nothing configured here can name a provider,
--     model or region the deployment does not offer. Written only through
--     global.register_ai_provider_offer (the worker);
--   * global.ai_provider_configs: the staff's configuration, as numbered
--     versions: the order of the providers and, for each, one of the models
--     and regions the offer holds, or "the deployment's own settings".
--     Proposed by a THYRON super administrator with a reason, and approved by
--     a second one (never the proposer), checked again against the offer at
--     approval; the approved version replaces the previous one at once, with
--     no restart (the worker reads it when each task starts). Versions are
--     never edited or deleted: the table is the audit trail, and every step
--     is also written to the platform audit chain by the API;
--   * ai.provider_choices: a customer's own choice of the providers that may
--     process its work, made by a tenant owner with a reason; history in the
--     append-only ai.provider_choice_history. No choice: every provider the
--     platform offers. The country's permitted regions
--     (ai.permitted_ai_regions, migration 0040) still apply on top;
--   * ai.record_provider_call is replaced: a provider the customer has not
--     chosen is passed over (not_permitted) and never sent the task, and the
--     database refuses to record a call sent to it; each call also records
--     the tokens it used (for budgets, migration 0053);
--   * kill-switch status for customers: the reason and time an agent or a
--     task type was switched off are kept on the switch, so customers see why
--     (ai.kill_switch_status).
--
-- No provider, model or region is named here.
SET ROLE thyron_owner;

-- ======================================================================
-- 1. What the deployment offers (the upper bound)
-- ======================================================================
CREATE TABLE global.ai_provider_offer (
    provider            text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,40}$'),
    model               text NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
    region              text NOT NULL CHECK (region ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
    -- The provider's place in the deployment's own chain (1 is the primary).
    deployment_position integer NOT NULL CHECK (deployment_position BETWEEN 1 AND 10),
    -- The deployment's own model and region for this provider (AI_MODEL / AI_<PROVIDER>_MODEL and region).
    is_default          boolean NOT NULL,
    -- Whether the provider's key is present in the deployment's secrets. Never the key.
    key_configured      boolean NOT NULL,
    -- Whether the provider streams its answers here (spec 03 §6.6).
    streaming           boolean NOT NULL DEFAULT false,
    -- Media work the deployment allows this provider to do (spec 03 §6.10); empty: none.
    media_capabilities  text[] NOT NULL DEFAULT '{}' CHECK (media_capabilities <@ ARRAY['speech_to_text', 'image_text']),
    registered_at       timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, model, region)
);
CREATE UNIQUE INDEX ai_provider_offer_one_default ON global.ai_provider_offer (provider) WHERE is_default;
REVOKE ALL ON global.ai_provider_offer FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON global.ai_provider_offer TO thyron_platform_admin, thyron_national_admin, thyron_worker;

-- Replaces the offer with the worker's configuration: [{provider, model, region, position, is_default, key_configured, streaming, media_capabilities}].
CREATE OR REPLACE FUNCTION global.register_ai_provider_offer(p_offer jsonb) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer;
BEGIN
  IF jsonb_typeof(p_offer) <> 'array' OR jsonb_array_length(p_offer) > 200 THEN
    RAISE EXCEPTION 'the offer is a list of at most 200 entries' USING ERRCODE = 'check_violation', HINT = 'ai.invalid_offer';
  END IF;
  DELETE FROM global.ai_provider_offer;
  INSERT INTO global.ai_provider_offer (provider, model, region, deployment_position, is_default, key_configured, streaming, media_capabilities)
  SELECT e->>'provider', e->>'model', e->>'region', (e->>'position')::integer, COALESCE((e->>'is_default')::boolean, false),
         COALESCE((e->>'key_configured')::boolean, false), COALESCE((e->>'streaming')::boolean, false),
         COALESCE(ARRAY(SELECT jsonb_array_elements_text(COALESCE(e->'media_capabilities', '[]'))), '{}')
    FROM jsonb_array_elements(p_offer) e;
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION global.register_ai_provider_offer(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.register_ai_provider_offer(jsonb) TO thyron_worker;

-- ======================================================================
-- 2. The staff's configuration: proposed, approved by a second person
-- ======================================================================
CREATE TABLE global.ai_provider_configs (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    version         integer NOT NULL UNIQUE CHECK (version >= 1),
    -- custom: the entries, in order; deployment: the deployment's own chain as configured.
    mode            text NOT NULL CHECK (mode IN ('custom', 'deployment')),
    entries         jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(entries) = 'array' AND jsonb_array_length(entries) <= 10),
    reason          text NOT NULL CHECK (length(reason) BETWEEN 10 AND 1000),
    proposed_by     uuid NOT NULL REFERENCES global.platform_operators(id),
    proposed_at     timestamptz NOT NULL DEFAULT now(),
    status          text NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed', 'active', 'refused', 'withdrawn', 'superseded')),
    decided_by      uuid REFERENCES global.platform_operators(id),
    decided_at      timestamptz,
    decision_reason text CHECK (decision_reason IS NULL OR length(decision_reason) BETWEEN 5 AND 500),
    activated_at    timestamptz,
    superseded_at   timestamptz,
    -- Two people: the approver is never the proposer.
    CHECK (decided_by IS NULL OR decided_by <> proposed_by),
    CHECK ((mode = 'custom') = (jsonb_array_length(entries) >= 1)),
    CHECK ((status = 'proposed') = (decided_at IS NULL)),
    CHECK ((status IN ('active', 'superseded')) = (activated_at IS NOT NULL)),
    CHECK ((status = 'superseded') = (superseded_at IS NOT NULL))
);
CREATE UNIQUE INDEX ai_provider_configs_one_active ON global.ai_provider_configs ((true)) WHERE status = 'active';
CREATE UNIQUE INDEX ai_provider_configs_one_open ON global.ai_provider_configs ((true)) WHERE status = 'proposed';

-- What a version says is fixed once proposed; only its decision is written later.
CREATE OR REPLACE FUNCTION global.check_ai_provider_config() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'provider configuration versions are never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.config_immutable';
  END IF;
  IF NEW.version <> OLD.version OR NEW.mode <> OLD.mode OR NEW.entries <> OLD.entries OR NEW.reason <> OLD.reason
     OR NEW.proposed_by <> OLD.proposed_by OR NEW.proposed_at <> OLD.proposed_at THEN
    RAISE EXCEPTION 'a proposed configuration is never edited; propose a new version' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.config_immutable';
  END IF;
  IF NOT ((OLD.status = 'proposed' AND NEW.status IN ('active', 'refused', 'withdrawn')) OR (OLD.status = 'active' AND NEW.status = 'superseded')
          OR OLD.status = NEW.status) THEN
    RAISE EXCEPTION 'a configuration cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation', HINT = 'ai.config_transition';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER ai_provider_configs_rules BEFORE UPDATE OR DELETE ON global.ai_provider_configs
  FOR EACH ROW EXECUTE FUNCTION global.check_ai_provider_config();
REVOKE ALL ON global.ai_provider_configs FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON global.ai_provider_configs TO thyron_platform_admin, thyron_national_admin;

-- Each entry must be offered by the deployment, with its key configured; no provider twice.
CREATE OR REPLACE FUNCTION global.check_ai_provider_entries(p_entries jsonb) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE e jsonb; seen text[] := '{}';
BEGIN
  IF jsonb_typeof(p_entries) <> 'array' OR jsonb_array_length(p_entries) NOT BETWEEN 1 AND 10 THEN
    RAISE EXCEPTION 'a custom configuration lists 1 to 10 providers' USING ERRCODE = 'check_violation', HINT = 'ai.invalid_config';
  END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(p_entries) x LOOP
    IF jsonb_typeof(e) <> 'object' OR NOT (e ? 'provider' AND e ? 'model' AND e ? 'region')
       OR (SELECT count(*) FROM jsonb_object_keys(e)) <> 3 THEN
      RAISE EXCEPTION 'each entry names a provider, a model and a region, and nothing else' USING ERRCODE = 'check_violation', HINT = 'ai.invalid_config';
    END IF;
    IF (e->>'provider') = ANY (seen) THEN
      RAISE EXCEPTION 'the provider % is listed twice', e->>'provider' USING ERRCODE = 'check_violation', HINT = 'ai.invalid_config';
    END IF;
    seen := seen || (e->>'provider');
    IF NOT EXISTS (SELECT 1 FROM global.ai_provider_offer o
                    WHERE o.provider = e->>'provider' AND o.model = e->>'model' AND o.region = e->>'region') THEN
      RAISE EXCEPTION 'the deployment does not offer % with that model in region %; the configuration may narrow the deployment''s settings, never widen them',
        e->>'provider', e->>'region' USING ERRCODE = 'check_violation', HINT = 'ai.not_offered';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM global.ai_provider_offer o WHERE o.provider = e->>'provider' AND o.key_configured) THEN
      RAISE EXCEPTION 'the key of % is not configured in the deployment''s secrets', e->>'provider' USING ERRCODE = 'check_violation', HINT = 'ai.key_not_configured';
    END IF;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION global.check_ai_provider_entries(jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION global.propose_ai_provider_config(p_mode text, p_entries jsonb, p_reason text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; new_id uuid; v integer;
BEGIN
  IF NOT global.actor_is_operator('platform_super_admin') THEN
    RAISE EXCEPTION 'only a THYRON super administrator proposes the AI provider configuration' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  IF p_mode NOT IN ('custom', 'deployment') THEN
    RAISE EXCEPTION 'the mode is custom or deployment' USING ERRCODE = 'check_violation', HINT = 'ai.invalid_config';
  END IF;
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 10 AND 1000 THEN
    RAISE EXCEPTION 'a proposal gives a reason of 10 to 1000 characters' USING ERRCODE = 'check_violation', HINT = 'global.reason_required';
  END IF;
  IF p_mode = 'custom' THEN
    PERFORM global.check_ai_provider_entries(p_entries);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM global.platform_operators o
                  WHERE o.status = 'active' AND o.kind = 'human' AND o.role_code = 'platform_super_admin' AND o.id <> actor) THEN
    RAISE EXCEPTION 'no second super administrator can approve this proposal' USING ERRCODE = 'check_violation', HINT = 'global.access_no_approver';
  END IF;
  IF EXISTS (SELECT 1 FROM global.ai_provider_configs WHERE status = 'proposed') THEN
    RAISE EXCEPTION 'another proposal is open; decide or withdraw it first' USING ERRCODE = 'unique_violation', HINT = 'ai.config_proposal_open';
  END IF;
  SELECT COALESCE(max(version), 0) + 1 INTO v FROM global.ai_provider_configs;
  INSERT INTO global.ai_provider_configs (version, mode, entries, reason, proposed_by)
  VALUES (v, p_mode, CASE WHEN p_mode = 'custom' THEN p_entries ELSE '[]' END, p_reason, actor) RETURNING ai_provider_configs.id INTO new_id;
  PERFORM global.notify_operators('ai.provider_config.proposed', 'warning', 'ai_provider_config', new_id,
    jsonb_build_object('version', v, 'mode', p_mode), ARRAY['platform_super_admin'], actor);
  RETURN new_id;
END
$$;

CREATE OR REPLACE FUNCTION global.decide_ai_provider_config(p_id uuid, p_approve boolean, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; c global.ai_provider_configs;
BEGIN
  IF NOT global.actor_is_operator('platform_super_admin') THEN
    RAISE EXCEPTION 'only a THYRON super administrator decides the AI provider configuration' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  SELECT * INTO c FROM global.ai_provider_configs WHERE id = p_id FOR UPDATE;
  IF c.id IS NULL THEN RAISE EXCEPTION 'no such configuration' USING ERRCODE = 'no_data_found', HINT = 'global.not_found'; END IF;
  IF c.proposed_by = actor THEN
    RAISE EXCEPTION 'a configuration is approved by a second person, never its proposer' USING ERRCODE = 'insufficient_privilege', HINT = 'global.two_person_rule';
  END IF;
  IF c.status <> 'proposed' OR c.proposed_at < now() - interval '7 days' THEN
    RAISE EXCEPTION 'the proposal is no longer open (decided, or older than 7 days)' USING ERRCODE = 'check_violation', HINT = 'ai.config_not_open';
  END IF;
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a decision gives a reason of 5 to 500 characters' USING ERRCODE = 'check_violation', HINT = 'global.reason_required';
  END IF;
  IF p_approve AND c.mode = 'custom' THEN
    -- The deployment may have changed since the proposal: check against what it offers now.
    PERFORM global.check_ai_provider_entries(c.entries);
  END IF;
  IF p_approve THEN
    UPDATE global.ai_provider_configs SET status = 'superseded', superseded_at = now() WHERE status = 'active';
  END IF;
  UPDATE global.ai_provider_configs
     SET status = CASE WHEN p_approve THEN 'active' ELSE 'refused' END, decided_by = actor, decided_at = now(), decision_reason = p_reason,
         activated_at = CASE WHEN p_approve THEN now() END
   WHERE id = p_id;
  INSERT INTO global.staff_notifications (operator_id, kind, severity, subject_type, subject_id, params)
  VALUES (c.proposed_by, CASE WHEN p_approve THEN 'ai.provider_config.approved' ELSE 'ai.provider_config.refused' END, 'info', 'ai_provider_config', c.id,
          jsonb_build_object('version', c.version)) ON CONFLICT DO NOTHING;
END
$$;

CREATE OR REPLACE FUNCTION global.withdraw_ai_provider_config(p_id uuid, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid; c global.ai_provider_configs;
BEGIN
  SELECT * INTO c FROM global.ai_provider_configs WHERE id = p_id FOR UPDATE;
  IF c.id IS NULL THEN RAISE EXCEPTION 'no such configuration' USING ERRCODE = 'no_data_found', HINT = 'global.not_found'; END IF;
  IF c.proposed_by <> actor OR NOT global.actor_is_operator('platform_super_admin') THEN
    RAISE EXCEPTION 'only its proposer withdraws a proposal' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  IF c.status <> 'proposed' THEN
    RAISE EXCEPTION 'only an open proposal is withdrawn' USING ERRCODE = 'check_violation', HINT = 'ai.config_not_open';
  END IF;
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a withdrawal gives a reason of 5 to 500 characters' USING ERRCODE = 'check_violation', HINT = 'global.reason_required';
  END IF;
  UPDATE global.ai_provider_configs SET status = 'withdrawn', decided_at = now(), decision_reason = p_reason WHERE id = p_id;
END
$$;
REVOKE ALL ON FUNCTION global.propose_ai_provider_config(text, jsonb, text), global.decide_ai_provider_config(uuid, boolean, text),
  global.withdraw_ai_provider_config(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION global.propose_ai_provider_config(text, jsonb, text), global.decide_ai_provider_config(uuid, boolean, text),
  global.withdraw_ai_provider_config(uuid, text) TO thyron_platform_admin;

-- The configuration in force, for the worker (each task start) and customers' view: NULL row values mean "the deployment's own chain".
CREATE OR REPLACE FUNCTION ai.active_provider_config() RETURNS TABLE (version integer, mode text, entries jsonb, activated_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.version, c.mode, c.entries, c.activated_at FROM global.ai_provider_configs c WHERE c.status = 'active'
$$;
REVOKE ALL ON FUNCTION ai.active_provider_config() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.active_provider_config() TO thyron_worker, thyron_app;

-- The chain customers may choose from: the active configuration's entries, or the deployment's chain; with its streaming support.
CREATE OR REPLACE FUNCTION ai.platform_providers() RETURNS TABLE (chain_position integer, provider text, model text, region text, streaming boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH cfg AS (SELECT c.mode, c.entries FROM global.ai_provider_configs c WHERE c.status = 'active')
  SELECT x.ordinality::integer, x.e->>'provider', x.e->>'model', x.e->>'region', COALESCE(o.streaming, false)
    FROM cfg, jsonb_array_elements(cfg.entries) WITH ORDINALITY x(e, ordinality)
    LEFT JOIN global.ai_provider_offer o ON o.provider = x.e->>'provider' AND o.model = x.e->>'model' AND o.region = x.e->>'region'
   WHERE cfg.mode = 'custom'
  UNION ALL
  SELECT o.deployment_position, o.provider, o.model, o.region, o.streaming FROM global.ai_provider_offer o
   WHERE o.is_default AND NOT EXISTS (SELECT 1 FROM cfg WHERE cfg.mode = 'custom')
  ORDER BY 1
$$;
REVOKE ALL ON FUNCTION ai.platform_providers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.platform_providers() TO thyron_worker, thyron_app;

-- ======================================================================
-- 3. The customer's choice of providers
-- ======================================================================
CREATE TABLE ai.provider_choices (
    tenant_id  uuid PRIMARY KEY REFERENCES organisation.tenants(id),
    -- The providers that may process the customer's work, by code. No row: every provider the platform offers.
    providers  text[] NOT NULL CHECK (cardinality(providers) BETWEEN 1 AND 10
                                      AND array_to_string(providers, ',') ~ '^[a-z][a-z0-9_]{1,40}(,[a-z][a-z0-9_]{1,40})*$'),
    reason     text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
    changed_by uuid NOT NULL REFERENCES identity.users(id),
    changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ai.provider_choice_history (
    id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id  uuid NOT NULL REFERENCES organisation.tenants(id),
    -- NULL: the choice was cleared (every provider the platform offers).
    providers  text[],
    reason     text NOT NULL,
    changed_by uuid NOT NULL REFERENCES identity.users(id),
    changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX provider_choice_history_tenant ON ai.provider_choice_history (tenant_id, id);
CREATE TRIGGER provider_choice_history_append_only BEFORE UPDATE OR DELETE ON ai.provider_choice_history
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
ALTER TABLE ai.provider_choices ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai.provider_choices FORCE ROW LEVEL SECURITY;
ALTER TABLE ai.provider_choice_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai.provider_choice_history FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai.provider_choices FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id());
CREATE POLICY tenant_isolation ON ai.provider_choice_history FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id());
REVOKE ALL ON ai.provider_choices, ai.provider_choice_history FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON ai.provider_choices, ai.provider_choice_history TO thyron_app, thyron_worker;

-- A tenant owner sets (or, with NULL, clears) the customer's choice. Providers must be ones the platform offers.
CREATE OR REPLACE FUNCTION ai.set_provider_choice(p_providers text[], p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); actor uuid := security.current_actor_id(); p text;
BEGIN
  IF t IS NULL OR NOT identity.actor_is_tenant_owner(t) THEN
    RAISE EXCEPTION 'only a tenant owner chooses the customer''s AI providers' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
  END IF;
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a reason of 5 to 500 characters is required' USING ERRCODE = 'check_violation', HINT = 'ai.reason_required';
  END IF;
  IF p_providers IS NULL THEN
    DELETE FROM ai.provider_choices WHERE tenant_id = t;
  ELSE
    IF cardinality(p_providers) = 0 THEN
      RAISE EXCEPTION 'choose at least one provider; to stop all AI work, use the AI kill switch' USING ERRCODE = 'check_violation', HINT = 'ai.invalid_choice';
    END IF;
    FOREACH p IN ARRAY p_providers LOOP
      IF NOT EXISTS (SELECT 1 FROM ai.platform_providers() x WHERE x.provider = p) THEN
        RAISE EXCEPTION 'THYRON does not offer the provider %', p USING ERRCODE = 'check_violation', HINT = 'ai.not_offered';
      END IF;
    END LOOP;
    INSERT INTO ai.provider_choices (tenant_id, providers, reason, changed_by)
    VALUES (t, ARRAY(SELECT DISTINCT x FROM unnest(p_providers) x ORDER BY 1), p_reason, actor)
    ON CONFLICT (tenant_id) DO UPDATE SET providers = EXCLUDED.providers, reason = EXCLUDED.reason, changed_by = EXCLUDED.changed_by, changed_at = now();
  END IF;
  INSERT INTO ai.provider_choice_history (tenant_id, providers, reason, changed_by)
  VALUES (t, CASE WHEN p_providers IS NULL THEN NULL ELSE ARRAY(SELECT DISTINCT x FROM unnest(p_providers) x ORDER BY 1) END, p_reason, actor);
END
$$;
REVOKE ALL ON FUNCTION ai.set_provider_choice(text[], text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.set_provider_choice(text[], text) TO thyron_app;

-- The providers the current customer allows, or NULL for every provider the platform offers.
CREATE OR REPLACE FUNCTION ai.permitted_ai_providers() RETURNS text[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.providers FROM ai.provider_choices c WHERE c.tenant_id = security.current_tenant_id()
$$;
REVOKE ALL ON FUNCTION ai.permitted_ai_providers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.permitted_ai_providers() TO thyron_worker, thyron_app;

-- ======================================================================
-- 4. Provider calls: the customer's choice, and the tokens of each call
-- ======================================================================
ALTER TABLE ai.provider_calls
  ADD COLUMN input_tokens  integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  ADD COLUMN output_tokens integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0);
CREATE INDEX provider_calls_period ON ai.provider_calls (tenant_id, workspace_id, created_at);

CREATE OR REPLACE FUNCTION ai.record_provider_call(p_task uuid, p_call integer, p_position integer, p_provider text, p_model text, p_region text,
                                                   p_outcome text, p_reason text, p_duration_ms integer, p_input_tokens integer, p_output_tokens integer)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t record; regions text[]; chosen text[]; allowed boolean;
BEGIN
  SELECT id, tenant_id, workspace_id, status INTO t FROM ai.tasks WHERE id = p_task AND tenant_id = security.current_tenant_id() FOR UPDATE;
  IF t.id IS NULL OR t.status <> 'executing' THEN
    RAISE EXCEPTION 'provider calls are recorded only for an executing task' USING ERRCODE = 'check_violation', HINT = 'ai.not_executing';
  END IF;
  regions := ai.permitted_ai_regions();
  chosen := ai.permitted_ai_providers();
  allowed := p_region IS NOT NULL AND p_region = ANY (regions) AND (chosen IS NULL OR p_provider = ANY (chosen));
  IF p_outcome = 'not_permitted' THEN
    IF allowed THEN
      RAISE EXCEPTION 'the provider is permitted for this task' USING ERRCODE = 'check_violation', HINT = 'ai.invalid_provider_call';
    END IF;
  ELSIF NOT (p_region IS NOT NULL AND p_region = ANY (regions)) THEN
    RAISE EXCEPTION 'a task is never sent to a provider whose region the customer''s country and registration do not allow'
      USING ERRCODE = 'check_violation', HINT = 'ai.region_not_allowed';
  ELSIF NOT allowed THEN
    RAISE EXCEPTION 'a task is never sent to a provider the customer has not chosen' USING ERRCODE = 'check_violation', HINT = 'ai.provider_not_chosen';
  END IF;
  INSERT INTO ai.provider_calls (tenant_id, workspace_id, task_id, call_no, position, provider, model, region, outcome, reason, duration_ms, input_tokens, output_tokens)
  VALUES (t.tenant_id, t.workspace_id, p_task, p_call, p_position, p_provider, p_model, p_region, p_outcome,
          CASE WHEN p_outcome IN ('served', 'not_permitted') THEN NULL ELSE p_reason END, GREATEST(COALESCE(p_duration_ms, 0), 0),
          CASE WHEN p_outcome = 'not_permitted' THEN 0 ELSE GREATEST(COALESCE(p_input_tokens, 0), 0) END,
          CASE WHEN p_outcome = 'not_permitted' THEN 0 ELSE GREATEST(COALESCE(p_output_tokens, 0), 0) END);
  IF p_outcome = 'served' THEN
    UPDATE ai.tasks SET model_provider = p_provider, model_name = p_model, model_region = p_region WHERE id = p_task;
  END IF;
END
$$;
-- The M19 form, without tokens.
CREATE OR REPLACE FUNCTION ai.record_provider_call(p_task uuid, p_call integer, p_position integer, p_provider text, p_model text, p_region text,
                                                   p_outcome text, p_reason text, p_duration_ms integer)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT ai.record_provider_call(p_task, p_call, p_position, p_provider, p_model, p_region, p_outcome, p_reason, p_duration_ms, 0, 0)
$$;
REVOKE ALL ON FUNCTION ai.record_provider_call(uuid, integer, integer, text, text, text, text, text, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.record_provider_call(uuid, integer, integer, text, text, text, text, text, integer, integer, integer) TO thyron_worker;

-- ======================================================================
-- 5. Kill switches with their reason, for customers
-- ======================================================================
ALTER TABLE global.ai_agents
  ADD COLUMN status_reason     text CHECK (status_reason IS NULL OR length(status_reason) BETWEEN 5 AND 500),
  ADD COLUMN status_changed_at timestamptz;
ALTER TABLE global.ai_task_types
  ADD COLUMN status_reason     text CHECK (status_reason IS NULL OR length(status_reason) BETWEEN 5 AND 500),
  ADD COLUMN status_changed_at timestamptz;
GRANT UPDATE (status_reason, status_changed_at) ON global.ai_agents, global.ai_task_types TO thyron_platform_admin;

-- Every switch that stops AI work for the current customer, with its reason: the customer's own, and THYRON's agents and task types.
CREATE OR REPLACE FUNCTION ai.kill_switch_status() RETURNS TABLE (scope text, code text, name text, active boolean, reason text, changed_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT 'customer', NULL::text, NULL::text, NOT (t.ai_suspended OR t.status <> 'active'),
         CASE WHEN t.ai_suspended THEN t.ai_suspended_reason WHEN t.status <> 'active' THEN 'the customer account is not active' END, NULL::timestamptz
    FROM organisation.tenants t WHERE t.id = security.current_tenant_id()
  UNION ALL
  SELECT 'agent', a.code, a.name, a.status = 'active', CASE WHEN a.status <> 'active' THEN a.status_reason END, a.status_changed_at
    FROM global.ai_agents a WHERE security.current_tenant_id() IS NOT NULL
  UNION ALL
  SELECT 'task_type', y.code, y.name, y.status = 'active', CASE WHEN y.status <> 'active' THEN y.status_reason END, y.status_changed_at
    FROM global.ai_task_types y WHERE security.current_tenant_id() IS NOT NULL
$$;
REVOKE ALL ON FUNCTION ai.kill_switch_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.kill_switch_status() TO thyron_app;
RESET ROLE;
