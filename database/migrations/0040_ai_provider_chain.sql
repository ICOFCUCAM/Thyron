-- THYRON database migration 0040: the AI provider chain (milestone M19, D-37).
--
-- A deployment configures an ordered chain of AI providers (the primary, then
-- its fallbacks), each with its own model and processing region; nothing names
-- a provider by default. The worker moves to the next provider only on an
-- outage, and never sends a task to a provider whose region the customer's
-- country and deployment registration do not allow (services/core-api,
-- src/ai/gateway.ts). This migration gives the database its part:
--
--   * ai.permitted_ai_regions(): the regions where the current tenant's AI
--     tasks may be processed: the national environment's AI processing regions
--     (migration 0017), narrowed to the AI locations of the customer's live
--     deployment registrations when it has any (migration 0023). The worker
--     asks it before the first call and offers a task only to providers in
--     these regions;
--   * ai.national_environment_code(): the tenant's country code, for the
--     worker's metrics labels;
--   * ai.provider_calls: every provider asked, or passed over, for each model
--     call of a task, in chain order, with the outcome (served, outage,
--     failed, refused, not_permitted), for audit and for the customer's own
--     view of who processed its work. Append-only, isolated per tenant and
--     workspace, written only through ai.record_provider_call;
--   * ai.record_provider_call(): records one entry for an executing task of
--     the current tenant. A call recorded as sent to a provider (any outcome
--     but not_permitted) must be in a permitted region, or nothing is recorded
--     and the call is refused (fail closed: the worker then fails the task). A
--     served call also records that provider, model and region on the task
--     itself (ai.tasks.model_provider, model_name, model_region), so the task
--     names the provider that actually did the work;
--   * a check that the serving region of an executing task can change only to
--     a region the country allows. Before, migration 0017 checked the region
--     only when a task started, and migration 0023 the registered locations on
--     any change; the national rule now holds for a change mid-task too.
--
-- No provider, model or region is named here: they are deployment settings.
SET ROLE thyron_owner;

-- ------------------------------------------------------------ permitted regions
CREATE OR REPLACE FUNCTION ai.permitted_ai_regions() RETURNS text[]
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE tn uuid := security.current_tenant_id(); national_regions text[]; registered text[];
BEGIN
  IF tn IS NULL THEN
    RETURN '{}';
  END IF;
  SELECT e.ai_processing_regions INTO national_regions
    FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id WHERE t.id = tn;
  registered := commercial.registered_ai_regions(tn);
  RETURN ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(national_regions, '{}')) x
                WHERE registered IS NULL OR x = ANY (registered) ORDER BY 1);
END
$$;
REVOKE ALL ON FUNCTION ai.permitted_ai_regions() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.permitted_ai_regions() TO thyron_worker, thyron_app;

-- The current tenant's country code (ISO 3166-1), the `national_environment`
-- label of the worker's AI metrics (infra/monitoring/METRICS.md). NULL without a tenant context.
CREATE OR REPLACE FUNCTION ai.national_environment_code() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.iso_code FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id
    JOIN global.countries c ON c.id = e.country_id WHERE t.id = security.current_tenant_id()
$$;
REVOKE ALL ON FUNCTION ai.national_environment_code() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.national_environment_code() TO thyron_worker;

-- ------------------------------------------------------------ the serving region mid-task
CREATE OR REPLACE FUNCTION ai.check_serving_region() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE regions text[];
BEGIN
  IF OLD.status = 'executing' AND NEW.status = 'executing'
     AND (NEW.model_region IS DISTINCT FROM OLD.model_region OR NEW.model_provider IS DISTINCT FROM OLD.model_provider
          OR NEW.model_name IS DISTINCT FROM OLD.model_name) THEN
    SELECT e.ai_processing_regions INTO regions FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id WHERE t.id = NEW.tenant_id;
    IF NEW.model_provider IS NULL OR NEW.model_name IS NULL OR NEW.model_region IS NULL OR NOT (NEW.model_region = ANY (COALESCE(regions, '{}'))) THEN
      RAISE EXCEPTION 'the model must run in a region the country allows for AI processing'
        USING ERRCODE = 'check_violation', HINT = 'ai.region_not_allowed';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tasks_serving_region BEFORE UPDATE ON ai.tasks
  FOR EACH ROW EXECUTE FUNCTION ai.check_serving_region();

-- ------------------------------------------------------------ provider calls
CREATE TABLE ai.provider_calls (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    task_id      uuid NOT NULL,
    -- Which model call of the task (a reply that does not match the schema is asked for once more).
    call_no      integer NOT NULL CHECK (call_no BETWEEN 1 AND 100),
    -- The provider's place in the deployment's chain: 1 is the primary.
    position     integer NOT NULL CHECK (position BETWEEN 1 AND 10),
    provider     text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,40}$'),
    model        text NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
    region       text NOT NULL CHECK (region ~ '^[a-z0-9][a-z0-9-]{1,40}$'),
    outcome      text NOT NULL CHECK (outcome IN ('served', 'outage', 'failed', 'refused', 'not_permitted')),
    reason       text CHECK (reason IS NULL OR reason IN ('refused', 'truncated', 'invalid_output', 'unavailable')),
    duration_ms  integer NOT NULL DEFAULT 0 CHECK (duration_ms BETWEEN 0 AND 86400000),
    created_at   timestamptz NOT NULL DEFAULT now(),
    CHECK ((outcome = 'served') = (reason IS NULL) OR outcome = 'not_permitted'),
    FOREIGN KEY (task_id, tenant_id) REFERENCES ai.tasks(id, tenant_id)
);
CREATE INDEX provider_calls_task ON ai.provider_calls (tenant_id, task_id, id);
CREATE TRIGGER provider_calls_append_only BEFORE UPDATE OR DELETE ON ai.provider_calls
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

ALTER TABLE ai.provider_calls ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai.provider_calls FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai.provider_calls AS PERMISSIVE FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
REVOKE ALL ON ai.provider_calls FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON ai.provider_calls TO thyron_app, thyron_worker;

CREATE OR REPLACE FUNCTION ai.record_provider_call(p_task uuid, p_call integer, p_position integer, p_provider text, p_model text, p_region text,
                                                   p_outcome text, p_reason text, p_duration_ms integer)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t record; regions text[];
BEGIN
  SELECT id, tenant_id, workspace_id, status INTO t FROM ai.tasks WHERE id = p_task AND tenant_id = security.current_tenant_id() FOR UPDATE;
  IF t.id IS NULL OR t.status <> 'executing' THEN
    RAISE EXCEPTION 'provider calls are recorded only for an executing task' USING ERRCODE = 'check_violation', HINT = 'ai.not_executing';
  END IF;
  regions := ai.permitted_ai_regions();
  IF p_outcome = 'not_permitted' THEN
    IF p_region = ANY (regions) THEN
      RAISE EXCEPTION 'the provider''s region is permitted for this task' USING ERRCODE = 'check_violation', HINT = 'ai.invalid_provider_call';
    END IF;
  ELSIF p_region IS NULL OR NOT (p_region = ANY (regions)) THEN
    RAISE EXCEPTION 'a task is never sent to a provider whose region the customer''s country and registration do not allow'
      USING ERRCODE = 'check_violation', HINT = 'ai.region_not_allowed';
  END IF;
  INSERT INTO ai.provider_calls (tenant_id, workspace_id, task_id, call_no, position, provider, model, region, outcome, reason, duration_ms)
  VALUES (t.tenant_id, t.workspace_id, p_task, p_call, p_position, p_provider, p_model, p_region, p_outcome,
          CASE WHEN p_outcome IN ('served', 'not_permitted') THEN NULL ELSE p_reason END, GREATEST(COALESCE(p_duration_ms, 0), 0));
  IF p_outcome = 'served' THEN
    UPDATE ai.tasks SET model_provider = p_provider, model_name = p_model, model_region = p_region WHERE id = p_task;
  END IF;
END
$$;
REVOKE ALL ON FUNCTION ai.record_provider_call(uuid, integer, integer, text, text, text, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.record_provider_call(uuid, integer, integer, text, text, text, text, text, integer) TO thyron_worker;
RESET ROLE;
