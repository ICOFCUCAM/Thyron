-- THYRON database migration 0017: AI orchestration and the content studio
-- (M6, ADR-0029; F-008, S-005, S-010; specifications 03, 08 section 6).
--
--   * Task types: a catalogue saying which agent does what, under which
--     module, who may ask for it, its largest token budget and whether a
--     person reviews the result. Customers ask only for catalogued work.
--   * The task lifecycle by role: people create, cancel and review tasks;
--     only the worker executes them. A task runs only while its agent is
--     active, the customer's AI is not suspended, the module is enabled and
--     the model runs in a region the country allows for AI processing.
--   * Tools: an agent's tools are fixed by THYRON in global.ai_agents. A
--     step that uses a tool outside that list is refused by the database,
--     whatever the model asked for (S-005, S-010). No agent may publish.
--   * Budgets: every step is recorded with its tokens through one function,
--     which refuses work beyond the task's budget and the customer's
--     contracted monthly AI tokens.
--   * Kill switches: THYRON disables an agent or a task type everywhere; a
--     tenant owner suspends AI for the whole customer. Both stop running
--     tasks at their next step.
--   * Content: assets and versions written by people holding a content role
--     in the workspace, or by an AI task's own agent while it executes, never
--     both at once; version numbers assigned by the database; AI drafts
--     always disclosed and tied to their task. Sources start pending and only
--     people decide whether they are verified.
SET ROLE thyron_owner;

-- ---------------------------------------------------------------- who holds a role
RESET ROLE;
GRANT CREATE ON SCHEMA identity TO thyron_authn;
SET ROLE thyron_authn;
-- True when the caller holds one of the roles, for the whole tenant or in this workspace.
CREATE FUNCTION identity.actor_holds_role(p_tenant uuid, p_workspace uuid, p_roles text[]) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM identity.memberships m
                  WHERE m.tenant_id = p_tenant AND m.user_id = NULLIF(current_setting('app.actor_id', true), '')::uuid
                    AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
                    AND m.role_code = ANY (p_roles)
                    AND (m.workspace_id IS NULL OR m.workspace_id = p_workspace))
$$;
RESET ROLE;
REVOKE CREATE ON SCHEMA identity FROM thyron_authn;
SET ROLE thyron_owner;
REVOKE ALL ON FUNCTION identity.actor_holds_role(uuid, uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION identity.actor_holds_role(uuid, uuid, text[]) TO thyron_app, thyron_owner;

-- ---------------------------------------------------------------- task types
CREATE TABLE global.ai_task_types (
    code            text PRIMARY KEY CHECK (code ~ '^[a-z][a-z_]{2,40}$'),
    name            text NOT NULL,
    agent_code      text NOT NULL REFERENCES global.ai_agents(code),
    module_code     text NOT NULL REFERENCES global.service_modules(code),
    output_kind     text NOT NULL CHECK (output_kind IN ('draft', 'verification', 'review', 'research', 'plan')),
    -- The tool the agent's result is applied with (for example draft.write).
    primary_tool    text,
    requester_roles text[] NOT NULL CHECK (cardinality(requester_roles) >= 1),
    requires_asset  boolean NOT NULL DEFAULT false,
    requires_review boolean NOT NULL DEFAULT true,
    max_tokens      integer NOT NULL CHECK (max_tokens BETWEEN 1000 AND 2000000),
    status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
    CHECK (output_kind <> 'draft' OR requires_asset)
);

CREATE OR REPLACE FUNCTION global.check_task_type() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.primary_tool IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM global.ai_agents a WHERE a.code = NEW.agent_code AND NEW.primary_tool = ANY (a.allowed_tools)) THEN
    RAISE EXCEPTION 'the agent % does not hold the tool %', NEW.agent_code, NEW.primary_tool USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER ai_task_types_rules BEFORE INSERT OR UPDATE ON global.ai_task_types
  FOR EACH ROW EXECUTE FUNCTION global.check_task_type();

INSERT INTO global.ai_task_types (code, name, agent_code, module_code, output_kind, primary_tool, requester_roles, requires_asset, requires_review, max_tokens) VALUES
  ('content_draft',      'Draft a content version',             'content',              'comms_ops', 'draft',        'draft.write',    '{content_creator,editorial_manager,client_admin,tenant_owner}', true,  true,  60000),
  ('policy_explainer',   'Explain a policy in plain language',  'policy_documentation', 'comms_ops', 'draft',        'draft.write',    '{content_creator,editorial_manager,client_admin,tenant_owner}', true,  true,  60000),
  ('enquiry_reply',      'Draft a factual reply to an enquiry', 'engagement',           'comms_ops', 'draft',        'draft.write',    '{content_creator,editorial_manager,client_admin,tenant_owner}', true,  true,  30000),
  ('source_research',    'Suggest public sources',              'research',             'comms_ops', 'research',     NULL,             '{content_creator,editorial_manager,client_admin,tenant_owner}', false, true,  40000),
  ('claim_verification', 'Check claims against the sources',    'verification',         'comms_ops', 'verification', 'claim.check',    '{content_creator,editorial_manager,client_admin,tenant_owner}', false, true,  40000),
  ('editorial_check',    'Check quality, sourcing, disclosure', 'editorial',            'comms_ops', 'review',       'review.comment', '{content_creator,editorial_manager,client_admin,tenant_owner}', true,  true,  40000),
  ('compliance_check',   'Flag platform and legal requirements (advisory)', 'compliance_advisory', 'comms_ops', 'review', 'rule.check', '{content_creator,editorial_manager,client_admin,tenant_owner}', true, true, 40000),
  ('content_package',    'Verify, draft and check a content item', 'executive_supervisor', 'comms_ops', 'plan',      'task.create',    '{content_creator,editorial_manager,client_admin,tenant_owner}', true,  true,  200000);

-- ---------------------------------------------------------------- customer kill switch
ALTER TABLE organisation.tenants
  ADD COLUMN ai_suspended        boolean NOT NULL DEFAULT false,
  ADD COLUMN ai_suspended_reason text CHECK (ai_suspended_reason IS NULL OR length(ai_suspended_reason) BETWEEN 5 AND 500);

CREATE OR REPLACE FUNCTION organisation.set_ai_suspension(p_suspended boolean, p_reason text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id();
BEGIN
  IF t IS NULL OR NOT identity.actor_is_tenant_owner(t) THEN
    RAISE EXCEPTION 'only a tenant owner suspends or resumes AI' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
  END IF;
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a reason of 5 to 500 characters is required' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE organisation.tenants SET ai_suspended = p_suspended, ai_suspended_reason = p_reason WHERE id = t;
  RETURN p_suspended;
END
$$;
REVOKE ALL ON FUNCTION organisation.set_ai_suspension(boolean, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.set_ai_suspension(boolean, text) TO thyron_app;

-- Why AI cannot run for this task now, or NULL.
CREATE OR REPLACE FUNCTION ai.stopped_reason(p_tenant uuid, p_agent text, p_type text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE
    WHEN (SELECT status FROM global.ai_agents WHERE code = p_agent) <> 'active' THEN 'the agent is disabled'
    WHEN (SELECT status FROM global.ai_task_types WHERE code = p_type) <> 'active' THEN 'the task type is disabled'
    WHEN (SELECT ai_suspended OR status <> 'active' FROM organisation.tenants WHERE id = p_tenant) THEN 'AI is suspended for this customer'
  END
$$;
REVOKE ALL ON FUNCTION ai.stopped_reason(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.stopped_reason(uuid, text, text) TO thyron_app, thyron_worker;

-- ---------------------------------------------------------------- tasks
ALTER TABLE ai.tasks
  ADD COLUMN parent_task_id  uuid,
  ADD COLUMN asset_id        uuid,
  ADD COLUMN input           jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(input) = 'object' AND pg_column_size(input) <= 65536),
  ADD COLUMN output          jsonb CHECK (output IS NULL OR (jsonb_typeof(output) = 'object' AND pg_column_size(output) <= 262144)),
  ADD COLUMN requires_review boolean NOT NULL DEFAULT true,
  ADD COLUMN model_region    text,
  ADD COLUMN error           text CHECK (error IS NULL OR length(error) <= 1000),
  ADD COLUMN started_at      timestamptz,
  ADD COLUMN finished_at     timestamptz,
  ADD COLUMN reviewed_by     uuid REFERENCES identity.users(id),
  ADD COLUMN reviewed_at     timestamptz,
  ADD COLUMN review_note     text CHECK (review_note IS NULL OR length(review_note) <= 2000),
  ADD COLUMN cancelled_by    uuid REFERENCES identity.users(id),
  ADD CONSTRAINT tasks_parent_fk FOREIGN KEY (parent_task_id, tenant_id) REFERENCES ai.tasks(id, tenant_id),
  ADD CONSTRAINT tasks_asset_fk FOREIGN KEY (asset_id, tenant_id) REFERENCES content.assets(id, tenant_id),
  ADD CONSTRAINT tasks_type_fk FOREIGN KEY (task_type) REFERENCES global.ai_task_types(code),
  ADD CONSTRAINT tasks_usage_object CHECK (jsonb_typeof(usage) = 'object');
CREATE INDEX tasks_queue ON ai.tasks (status, created_at) WHERE status = 'queued';
CREATE INDEX tasks_children ON ai.tasks (parent_task_id) WHERE parent_task_id IS NOT NULL;

DROP TRIGGER tasks_transition ON ai.tasks;
CREATE OR REPLACE FUNCTION ai.check_task() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  tt record;
  parent record;
  stopped text;
  allowed text[];
  regions text[];
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO tt FROM global.ai_task_types WHERE code = NEW.task_type;
    IF tt.code IS NULL THEN
      RAISE EXCEPTION 'unknown task type %', NEW.task_type USING ERRCODE = 'check_violation', HINT = 'ai.unknown_task_type';
    END IF;
    NEW.agent_code := tt.agent_code;
    -- Authority first: the requester's role, or the executing supervisor's task.create.
    IF current_user = 'thyron_worker' THEN
      SELECT * INTO parent FROM ai.tasks p WHERE p.id = NEW.parent_task_id AND p.tenant_id = NEW.tenant_id;
      IF parent.id IS NULL OR parent.status <> 'executing' OR parent.workspace_id <> NEW.workspace_id
         OR NOT EXISTS (SELECT 1 FROM global.ai_agents g WHERE g.code = parent.agent_code AND 'task.create' = ANY (g.allowed_tools))
         OR (NEW.asset_id IS NOT NULL AND NEW.asset_id IS DISTINCT FROM parent.asset_id) THEN
        RAISE EXCEPTION 'only an executing supervisor creates sub-tasks, in its own workspace and content item'
          USING ERRCODE = 'insufficient_privilege', HINT = 'ai.tool_not_permitted';
      END IF;
    ELSIF current_user = 'thyron_app' AND (actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id, tt.requester_roles)) THEN
      RAISE EXCEPTION 'your role cannot ask for %', tt.code USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
    END IF;
    stopped := ai.stopped_reason(NEW.tenant_id, tt.agent_code, tt.code);
    IF stopped IS NOT NULL THEN
      RAISE EXCEPTION 'AI cannot run: %', stopped USING ERRCODE = 'check_violation', HINT = 'ai.stopped';
    END IF;
    IF NOT security.module_enabled_in(tt.module_code, NEW.workspace_id) THEN
      RAISE EXCEPTION 'the workspace does not hold the % module', tt.module_code USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
    END IF;
    IF NEW.token_budget IS NULL THEN
      NEW.token_budget := tt.max_tokens;
    ELSIF NEW.token_budget > tt.max_tokens THEN
      RAISE EXCEPTION 'the budget exceeds the task type''s % tokens', tt.max_tokens USING ERRCODE = 'check_violation', HINT = 'ai.budget_too_large';
    END IF;
    IF tt.requires_asset AND NEW.asset_id IS NULL THEN
      RAISE EXCEPTION 'this task type works on a content item' USING ERRCODE = 'check_violation', HINT = 'ai.asset_required';
    END IF;
    IF NEW.asset_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM content.assets a WHERE a.id = NEW.asset_id AND a.tenant_id = NEW.tenant_id
                                                   AND a.workspace_id = NEW.workspace_id AND a.status = 'draft') THEN
      RAISE EXCEPTION 'the content item must be a draft in the same workspace' USING ERRCODE = 'check_violation', HINT = 'ai.asset_not_draft';
    END IF;
    NEW.usage := '{}';
    NEW.output := NULL;
    NEW.created_at := now();
    NEW.updated_at := now();
    IF current_user = 'thyron_worker' THEN
      -- A sub-task of the executing supervisor (checked above).
      NEW.requested_by := parent.requested_by;
      NEW.status := 'queued';
      NEW.requires_review := false;
    ELSE
      IF current_user = 'thyron_app' THEN
        NEW.requested_by := actor;
        NEW.parent_task_id := NULL;
      END IF;
      IF NEW.status <> 'created' THEN
        RAISE EXCEPTION 'a task starts created' USING ERRCODE = 'check_violation';
      END IF;
      NEW.requires_review := tt.requires_review;
    END IF;
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.task_type <> OLD.task_type OR NEW.agent_code <> OLD.agent_code
     OR NEW.requested_by <> OLD.requested_by OR NEW.input <> OLD.input OR NEW.parent_task_id IS DISTINCT FROM OLD.parent_task_id
     OR NEW.asset_id IS DISTINCT FROM OLD.asset_id OR NEW.token_budget IS DISTINCT FROM OLD.token_budget
     OR NEW.requires_review <> OLD.requires_review OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a task''s request never changes' USING ERRCODE = 'check_violation', HINT = 'ai.immutable';
  END IF;
  IF NEW.status = OLD.status THEN
    IF current_user = 'thyron_worker' AND OLD.status = 'executing' THEN
      NEW.updated_at := now();
      RETURN NEW;   -- progress (usage, output) while executing
    END IF;
    IF current_user IN ('thyron_app', 'thyron_worker')
       AND (NEW.output IS DISTINCT FROM OLD.output OR NEW.usage <> OLD.usage OR NEW.model_name IS DISTINCT FROM OLD.model_name) THEN
      RAISE EXCEPTION 'only the executing worker records results' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
    END IF;
    RETURN NEW;
  END IF;
  allowed := CASE OLD.status
    WHEN 'created'         THEN ARRAY['validating', 'cancelled']
    WHEN 'validating'      THEN ARRAY['queued', 'failed', 'cancelled']
    WHEN 'queued'          THEN ARRAY['executing', 'failed', 'cancelled']
    WHEN 'executing'       THEN ARRAY['review_required', 'completed', 'failed', 'cancelled']
    WHEN 'review_required' THEN ARRAY['approved', 'rejected', 'cancelled']
    WHEN 'approved'        THEN ARRAY['completed']
    WHEN 'rejected'        THEN ARRAY['completed']
    ELSE ARRAY[]::text[] END;
  IF NOT NEW.status = ANY (allowed) THEN
    RAISE EXCEPTION 'AI task cannot move from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation', HINT = 'ai.task_transition';
  END IF;

  IF current_user = 'thyron_worker' THEN
    IF NOT (NEW.status IN ('executing', 'review_required', 'completed', 'failed') AND OLD.status IN ('queued', 'executing')) THEN
      RAISE EXCEPTION 'the worker only executes tasks' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
    END IF;
    IF NEW.status = 'executing' THEN
      stopped := ai.stopped_reason(NEW.tenant_id, NEW.agent_code, NEW.task_type);
      IF stopped IS NOT NULL THEN
        RAISE EXCEPTION 'AI cannot run: %', stopped USING ERRCODE = 'check_violation', HINT = 'ai.stopped';
      END IF;
      IF NOT security.module_enabled_in((SELECT module_code FROM global.ai_task_types WHERE code = NEW.task_type), NEW.workspace_id) THEN
        RAISE EXCEPTION 'the module is no longer enabled' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
      END IF;
      SELECT e.ai_processing_regions INTO regions FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id WHERE t.id = NEW.tenant_id;
      IF NEW.model_provider IS NULL OR NEW.model_name IS NULL OR NEW.model_region IS NULL OR NOT (NEW.model_region = ANY (COALESCE(regions, '{}'))) THEN
        RAISE EXCEPTION 'the model must run in a region the country allows for AI processing'
          USING ERRCODE = 'check_violation', HINT = 'ai.region_not_allowed';
      END IF;
      NEW.started_at := now();
    ELSIF NEW.status IN ('review_required', 'completed') THEN
      stopped := ai.stopped_reason(NEW.tenant_id, NEW.agent_code, NEW.task_type);
      IF stopped IS NOT NULL THEN
        RAISE EXCEPTION 'AI cannot run: %', stopped USING ERRCODE = 'check_violation', HINT = 'ai.stopped';
      END IF;
      IF NEW.status = 'completed' AND OLD.requires_review THEN
        RAISE EXCEPTION 'this task''s result needs a person''s review' USING ERRCODE = 'check_violation', HINT = 'ai.review_required';
      END IF;
      IF NEW.status = 'review_required' AND NOT OLD.requires_review THEN
        NEW.status := 'completed';
      END IF;
    END IF;
    IF NEW.status IN ('review_required', 'completed', 'failed') THEN
      NEW.finished_at := now();
    END IF;
  ELSIF current_user = 'thyron_app' THEN
    IF NEW.status IN ('executing', 'review_required') OR (NEW.status = 'completed' AND OLD.status = 'executing')
       OR (NEW.status = 'failed' AND OLD.status <> 'validating') THEN
      RAISE EXCEPTION 'only the worker executes tasks' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
    END IF;
    IF NEW.output IS DISTINCT FROM OLD.output OR NEW.usage <> OLD.usage OR NEW.model_name IS DISTINCT FROM OLD.model_name THEN
      RAISE EXCEPTION 'only the executing worker records results' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
    END IF;
    BEGIN
      IF actor IS NULL OR NOT (actor = OLD.requested_by
           OR identity.actor_holds_role(OLD.tenant_id, OLD.workspace_id, ARRAY['editorial_manager', 'client_admin', 'tenant_owner'])) THEN
        RAISE EXCEPTION 'only the requester or a workspace manager acts on a task' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
      END IF;
      IF NEW.status IN ('approved', 'rejected') THEN
        IF NOT identity.actor_holds_role(OLD.tenant_id, OLD.workspace_id,
                 (SELECT requester_roles FROM global.ai_task_types WHERE code = OLD.task_type)) THEN
          RAISE EXCEPTION 'your role cannot review this task' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
        END IF;
        NEW.reviewed_by := actor;
        NEW.reviewed_at := now();
      END IF;
      IF NEW.status = 'cancelled' THEN
        NEW.cancelled_by := actor;
      END IF;
    END;
  END IF;
  IF NEW.status IN ('cancelled', 'completed', 'failed') THEN
    NEW.finished_at := COALESCE(NEW.finished_at, now());
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER tasks_rules BEFORE INSERT OR UPDATE ON ai.tasks
  FOR EACH ROW EXECUTE FUNCTION ai.check_task();

-- Cancelling a task cancels its unfinished sub-tasks.
CREATE OR REPLACE FUNCTION ai.cascade_cancel() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN
    UPDATE ai.tasks SET status = 'cancelled' WHERE parent_task_id = NEW.id AND tenant_id = NEW.tenant_id
       AND status IN ('created', 'validating', 'queued', 'executing', 'review_required');
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER tasks_cascade_cancel AFTER UPDATE OF status ON ai.tasks
  FOR EACH ROW EXECUTE FUNCTION ai.cascade_cancel();
CREATE TRIGGER tasks_no_delete BEFORE DELETE ON ai.tasks
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- ---------------------------------------------------------------- tools and steps
CREATE OR REPLACE FUNCTION ai.tool_permitted(p_task uuid, p_tool text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM ai.tasks t JOIN global.ai_agents g ON g.code = t.agent_code
                  WHERE t.id = p_task AND t.tenant_id = security.current_tenant_id()
                    AND g.status = 'active' AND p_tool = ANY (g.allowed_tools))
$$;

ALTER TABLE ai.execution_logs
  ADD CONSTRAINT execution_logs_detail CHECK (jsonb_typeof(detail) = 'object' AND pg_column_size(detail) <= 16384),
  ADD CONSTRAINT execution_logs_tokens CHECK (COALESCE(input_tokens, 0) >= 0 AND COALESCE(output_tokens, 0) >= 0),
  ADD CONSTRAINT execution_logs_step CHECK (step ~ '^[a-z][a-z0-9_.]{1,60}$');

-- Records one step of an executing task. Refuses a tool the agent does not
-- hold, and any work beyond the task's budget or the customer's contracted
-- monthly AI tokens (hard limit). Returns the tokens left in the task's budget.
CREATE OR REPLACE FUNCTION ai.record_step(p_task uuid, p_step text, p_tool text, p_model text,
                                          p_input_tokens integer, p_output_tokens integer, p_outcome text, p_detail jsonb)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  t record;
  used bigint;
  month_used numeric;
  lim record;
  spent integer := COALESCE(p_input_tokens, 0) + COALESCE(p_output_tokens, 0);
BEGIN
  SELECT * INTO t FROM ai.tasks WHERE id = p_task AND tenant_id = security.current_tenant_id() FOR UPDATE;
  IF t.id IS NULL OR t.status <> 'executing' THEN
    RAISE EXCEPTION 'steps are recorded only for an executing task' USING ERRCODE = 'check_violation', HINT = 'ai.not_executing';
  END IF;
  IF ai.stopped_reason(t.tenant_id, t.agent_code, t.task_type) IS NOT NULL THEN
    RAISE EXCEPTION 'AI cannot run: %', ai.stopped_reason(t.tenant_id, t.agent_code, t.task_type) USING ERRCODE = 'check_violation', HINT = 'ai.stopped';
  END IF;
  IF p_outcome = 'ok' AND p_tool IS NOT NULL AND NOT ai.tool_permitted(p_task, p_tool) THEN
    RAISE EXCEPTION 'the % agent does not hold the tool %', t.agent_code, p_tool USING ERRCODE = 'insufficient_privilege', HINT = 'ai.tool_not_permitted';
  END IF;
  SELECT COALESCE(sum(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)), 0) INTO used FROM ai.execution_logs WHERE task_id = p_task;
  IF spent > 0 AND used >= t.token_budget THEN
    RAISE EXCEPTION 'the task''s budget of % tokens is spent', t.token_budget USING ERRCODE = 'check_violation', HINT = 'ai.budget_exceeded';
  END IF;
  IF spent > 0 THEN
    FOR lim IN SELECT u.contracted_limit FROM commercial.usage_limits u JOIN commercial.licences l ON l.id = u.licence_id
                WHERE u.tenant_id = t.tenant_id AND u.metric = 'ai_tokens' AND u.period = 'month' AND u.hard_limit AND l.status = 'active' LOOP
      SELECT COALESCE(sum(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0)), 0) INTO month_used
        FROM ai.execution_logs WHERE tenant_id = t.tenant_id AND created_at >= date_trunc('month', now());
      IF month_used >= lim.contracted_limit THEN
        RAISE EXCEPTION 'the contracted monthly AI tokens are spent' USING ERRCODE = 'check_violation', HINT = 'ai.usage_limit_reached';
      END IF;
    END LOOP;
  END IF;
  INSERT INTO ai.execution_logs (tenant_id, workspace_id, task_id, step, tool, model, input_tokens, output_tokens, outcome, detail)
  VALUES (t.tenant_id, t.workspace_id, p_task, p_step, p_tool, p_model, p_input_tokens, p_output_tokens, p_outcome, COALESCE(p_detail, '{}'));
  UPDATE ai.tasks SET usage = jsonb_build_object('input_tokens', COALESCE((usage->>'input_tokens')::bigint, 0) + COALESCE(p_input_tokens, 0),
                                                 'output_tokens', COALESCE((usage->>'output_tokens')::bigint, 0) + COALESCE(p_output_tokens, 0),
                                                 'steps', COALESCE((usage->>'steps')::int, 0) + 1)
   WHERE id = p_task;
  RETURN GREATEST(t.token_budget - used - spent, 0)::integer;
END
$$;
REVOKE ALL ON FUNCTION ai.tool_permitted(uuid, text), ai.record_step(uuid, text, text, text, integer, integer, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.tool_permitted(uuid, text), ai.record_step(uuid, text, text, text, integer, integer, text, jsonb) TO thyron_worker;
GRANT EXECUTE ON FUNCTION ai.tool_permitted(uuid, text) TO thyron_app;

-- The worker's queue: the oldest queued top-level task of any customer,
-- locked so that two workers never take the same one. The worker then sets
-- that task's context and moves it to executing in the same transaction.
-- Sub-tasks are run by their supervisor, not taken from the queue.
-- RLS is forced for the owner too: this policy lets the queue function (owned
-- by thyron_owner) see and lock queued top-level tasks, only while no tenant
-- context is set, and never change them.
CREATE POLICY queue_read ON ai.tasks FOR SELECT TO thyron_owner
  USING (status = 'queued' AND parent_task_id IS NULL AND COALESCE(current_setting('app.tenant_id', true), '') = '');
CREATE POLICY queue_lock ON ai.tasks FOR UPDATE TO thyron_owner
  USING (status = 'queued' AND parent_task_id IS NULL AND COALESCE(current_setting('app.tenant_id', true), '') = '')
  WITH CHECK (false);
CREATE OR REPLACE FUNCTION ai.next_queued_task() RETURNS TABLE (task_id uuid, tenant_id uuid, workspace_id uuid, requested_by uuid)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT t.id, t.tenant_id, t.workspace_id, t.requested_by FROM ai.tasks t
   WHERE t.status = 'queued' AND t.parent_task_id IS NULL
   ORDER BY t.created_at, t.id
   LIMIT 1 FOR UPDATE SKIP LOCKED
$$;
REVOKE ALL ON FUNCTION ai.next_queued_task() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.next_queued_task() TO thyron_worker;

-- ---------------------------------------------------------------- content
CREATE OR REPLACE FUNCTION content.check_asset() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id,
           ARRAY['content_creator', 'editorial_manager', 'client_admin', 'tenant_owner']) THEN
        RAISE EXCEPTION 'your role cannot create content in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
      END IF;
      IF NOT security.module_enabled_in('comms_ops', NEW.workspace_id) THEN
        RAISE EXCEPTION 'the workspace does not hold the comms_ops module' USING ERRCODE = 'insufficient_privilege', HINT = 'commercial.module_not_enabled';
      END IF;
      IF NEW.status <> 'draft' THEN
        RAISE EXCEPTION 'content starts as a draft' USING ERRCODE = 'check_violation';
      END IF;
      NEW.created_by := actor;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.content_type <> OLD.content_type
     OR NEW.responsible_organisation_id <> OLD.responsible_organisation_id OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a content item''s workspace, type, organisation and author never change' USING ERRCODE = 'check_violation', HINT = 'content.immutable';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER assets_rules BEFORE INSERT OR UPDATE ON content.assets
  FOR EACH ROW EXECUTE FUNCTION content.check_asset();

ALTER TABLE content.versions
  ADD CONSTRAINT versions_title_length CHECK (title IS NULL OR length(title) <= 500),
  ADD CONSTRAINT versions_body_length CHECK (body IS NULL OR length(body) <= 200000),
  ADD CONSTRAINT versions_ai_task CHECK (ai_task_id IS NULL OR ai_generated),
  ADD CONSTRAINT versions_ai_task_fk FOREIGN KEY (ai_task_id, tenant_id) REFERENCES ai.tasks(id, tenant_id);

CREATE OR REPLACE FUNCTION content.check_version() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  a record;
  t record;
BEGIN
  SELECT * INTO a FROM content.assets WHERE id = NEW.asset_id AND tenant_id = NEW.tenant_id;
  IF a.workspace_id IS DISTINCT FROM NEW.workspace_id THEN
    RAISE EXCEPTION 'a version belongs to its content item''s workspace' USING ERRCODE = 'check_violation';
  END IF;
  IF current_user IN ('thyron_app', 'thyron_worker') AND a.status <> 'draft' THEN
    RAISE EXCEPTION 'new versions are written only while the item is a draft' USING ERRCODE = 'check_violation', HINT = 'content.not_draft';
  END IF;
  SELECT * INTO t FROM ai.tasks WHERE id = NEW.ai_task_id AND tenant_id = NEW.tenant_id;   -- no row when NULL
  IF current_user = 'thyron_worker' THEN
    IF t.id IS NULL OR t.status <> 'executing' OR t.asset_id IS DISTINCT FROM NEW.asset_id
       OR NOT ai.tool_permitted(t.id, 'draft.write') THEN
      RAISE EXCEPTION 'only an executing task whose agent holds draft.write writes a draft of its own content item'
        USING ERRCODE = 'insufficient_privilege', HINT = 'ai.tool_not_permitted';
    END IF;
    NEW.ai_generated := true;
    NEW.created_by := NULL;
  ELSIF current_user = 'thyron_app' THEN
    IF actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id,
         ARRAY['content_creator', 'editorial_manager', 'client_admin', 'tenant_owner']) THEN
      RAISE EXCEPTION 'your role cannot write content in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    IF NEW.ai_task_id IS NOT NULL AND (t.id IS NULL OR t.asset_id IS DISTINCT FROM NEW.asset_id
         OR t.status NOT IN ('review_required', 'approved', 'completed')) THEN
      RAISE EXCEPTION 'a version cites an AI task of the same item that has finished' USING ERRCODE = 'check_violation';
    END IF;
    NEW.created_by := actor;
  END IF;
  -- The database numbers versions: one after the last.
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.asset_id::text, 0));
  SELECT COALESCE(max(version_number), 0) + 1 INTO NEW.version_number FROM content.versions WHERE asset_id = NEW.asset_id;
  NEW.created_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER versions_rules BEFORE INSERT ON content.versions
  FOR EACH ROW EXECUTE FUNCTION content.check_version();

ALTER TABLE content.sources
  ADD COLUMN ai_task_id    uuid,
  ADD COLUMN added_by      uuid REFERENCES identity.users(id),
  ADD COLUMN verified_at   timestamptz,
  ADD COLUMN verification_note text CHECK (verification_note IS NULL OR length(verification_note) <= 2000),
  ADD CONSTRAINT sources_url_https CHECK (source_url IS NULL OR source_url ~ '^https?://' AND length(source_url) <= 2000),
  ADD CONSTRAINT sources_title_length CHECK (source_title IS NULL OR length(source_title) <= 500),
  ADD CONSTRAINT sources_ai_task_fk FOREIGN KEY (ai_task_id, tenant_id) REFERENCES ai.tasks(id, tenant_id);

CREATE OR REPLACE FUNCTION content.check_source() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  actor uuid := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  ws uuid;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT workspace_id INTO ws FROM content.versions WHERE id = NEW.version_id AND tenant_id = NEW.tenant_id;
    IF ws IS DISTINCT FROM NEW.workspace_id THEN
      RAISE EXCEPTION 'a source belongs to its version''s workspace' USING ERRCODE = 'check_violation';
    END IF;
    IF current_user = 'thyron_app' THEN
      IF actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id,
           ARRAY['content_creator', 'editorial_manager', 'client_admin', 'tenant_owner']) THEN
        RAISE EXCEPTION 'your role cannot add sources in this workspace' USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
      END IF;
      NEW.added_by := actor;
    ELSIF current_user = 'thyron_worker' THEN
      IF NEW.ai_task_id IS NULL OR NOT EXISTS (SELECT 1 FROM ai.tasks t WHERE t.id = NEW.ai_task_id AND t.tenant_id = NEW.tenant_id AND t.status = 'executing')
         OR NOT (ai.tool_permitted(NEW.ai_task_id, 'source.search') OR ai.tool_permitted(NEW.ai_task_id, 'draft.write')) THEN
        RAISE EXCEPTION 'only an executing research or drafting task records sources' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.tool_not_permitted';
      END IF;
    END IF;
    IF current_user IN ('thyron_app', 'thyron_worker') THEN
      NEW.verification_status := 'pending';
      NEW.verified_by := NULL;
      NEW.verified_at := NULL;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id <> OLD.workspace_id OR NEW.version_id <> OLD.version_id
     OR NEW.source_url IS DISTINCT FROM OLD.source_url OR NEW.source_title IS DISTINCT FROM OLD.source_title
     OR NEW.publisher IS DISTINCT FROM OLD.publisher OR NEW.ai_task_id IS DISTINCT FROM OLD.ai_task_id OR NEW.added_by IS DISTINCT FROM OLD.added_by THEN
    RAISE EXCEPTION 'a source''s citation never changes' USING ERRCODE = 'check_violation', HINT = 'content.immutable';
  END IF;
  IF NEW.verification_status <> OLD.verification_status THEN
    IF current_user <> 'thyron_app' OR actor IS NULL OR NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id,
         ARRAY['content_creator', 'editorial_manager', 'client_admin', 'tenant_owner']) THEN
      RAISE EXCEPTION 'only a person with a content role decides whether a source is verified'
        USING ERRCODE = 'insufficient_privilege', HINT = 'content.not_permitted';
    END IF;
    NEW.verified_by := actor;
    NEW.verified_at := now();
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER sources_rules BEFORE INSERT OR UPDATE ON content.sources
  FOR EACH ROW EXECUTE FUNCTION content.check_source();

-- ---------------------------------------------------------------- privileges
REVOKE INSERT, UPDATE ON ai.tasks, ai.execution_logs, content.sources FROM thyron_app, thyron_worker;
GRANT INSERT (id, tenant_id, workspace_id, task_type, input, asset_id, token_budget) ON ai.tasks TO thyron_app;
GRANT UPDATE (status, review_note) ON ai.tasks TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, task_type, parent_task_id, input, asset_id, token_budget, requested_by) ON ai.tasks TO thyron_worker;
GRANT UPDATE (status, model_provider, model_name, model_region, output, error) ON ai.tasks TO thyron_worker;
GRANT INSERT (tenant_id, workspace_id, version_id, source_url, source_title, publisher, retrieved_at) ON content.sources TO thyron_app;
GRANT UPDATE (verification_status, verification_note) ON content.sources TO thyron_app;
GRANT INSERT (tenant_id, workspace_id, version_id, source_url, source_title, publisher, retrieved_at, ai_task_id) ON content.sources TO thyron_worker;
-- The worker writes drafts only; it never creates or changes content items.
REVOKE INSERT, UPDATE ON content.assets FROM thyron_worker;
GRANT SELECT ON global.ai_task_types TO thyron_app, thyron_worker, thyron_platform_admin, thyron_national_admin;
GRANT UPDATE (status) ON global.ai_agents, global.ai_task_types TO thyron_platform_admin;
GRANT SELECT ON global.ai_agents TO thyron_platform_admin;
REVOKE ALL ON global.ai_task_types FROM PUBLIC;

RESET ROLE;
