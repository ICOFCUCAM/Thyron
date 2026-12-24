-- THYRON database migration 0053: retrieval over each customer's own
-- approved documents, citations and confidence, cost budgets, automatic AI
-- disclosure labels, and governed speech and image text extraction
-- (milestone M21, workstream D; review items 175–177, 182–184; spec 03
-- §6.7–§6.11).
--
--   * ai.knowledge_documents and ai.knowledge_chunks: a customer's own
--     policies, style guides and glossaries, submitted by a content role and
--     approved by a second person of the workspace (never the submitter)
--     before any AI task may use them. Isolated per customer and workspace by
--     row-level security; a document for every workspace is the tenant
--     owner's. Text is never edited (a new document replaces an old one,
--     which is retired). Retrieval is PostgreSQL full-text search with the
--     language-neutral 'simple' configuration (ai.retrieve_knowledge), run
--     by the worker under the task's own tenant and workspace context, so a
--     task can only ever find its own customer's approved text. No external
--     search or vector service is used; ai.retrieval_capability says
--     whether the pgvector extension is installed (it is not used until an
--     embedding provider is chosen, an open owner decision);
--   * ai.tasks gains the citations and the confidence of its result, written
--     by the worker, shown to people with every output;
--   * cost budgets per workspace (ai.workspace_budgets), in tokens or in a
--     named currency, monthly, soft (notify) or hard (refuse new AI work),
--     counted from the provider-call record (ai.provider_calls, migrations
--     0040 and 0051) with THYRON's price list (global.ai_provider_prices,
--     each price in its own currency: nothing is converted). A threshold
--     crossed is announced once per budget and month (ai.budget_alerts),
--     through the notifications service;
--   * automatic AI disclosure labels: content.publication_disclosure gives
--     the label a version is published with: always for an AI draft, and
--     also for a person's version derived from one when the customer's
--     policy (ai.disclosure_policies) or the country's approved rules (an
--     approved jurisdiction profile whose rules hold "ai_disclosure":
--     "ai_assisted") require it, in the version's language where the
--     customer gave a label for it;
--   * speech-to-text and image text extraction for public media, through the
--     provider chain: OFF unless (1) the country makes the ai_media_text
--     module available, (2) the customer is entitled to it, and (3) the
--     deployment names a provider able to do it, in a region the country
--     permits. The database refuses such a task otherwise.
SET ROLE thyron_owner;

-- ======================================================================
-- 1. The customer's own documents
-- ======================================================================
CREATE TABLE ai.knowledge_documents (
    id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id         uuid NOT NULL REFERENCES organisation.tenants(id),
    -- NULL: for every workspace of the customer (the tenant owner's).
    workspace_id      uuid,
    title             text NOT NULL CHECK (length(title) BETWEEN 3 AND 300),
    kind              text NOT NULL CHECK (kind IN ('policy', 'style_guide', 'glossary', 'reference', 'other')),
    language          text NOT NULL CHECK (language ~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'),
    body              text NOT NULL CHECK (length(body) BETWEEN 20 AND 200000),
    body_sha256       char(64) GENERATED ALWAYS AS (encode(digest(body, 'sha256'), 'hex')) STORED,
    status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'retired')),
    submitted_by      uuid NOT NULL REFERENCES identity.users(id),
    decided_by        uuid REFERENCES identity.users(id),
    decided_at        timestamptz,
    decision_reason   text CHECK (decision_reason IS NULL OR length(decision_reason) BETWEEN 5 AND 500),
    retired_at        timestamptz,
    created_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (id, tenant_id),
    -- Two people: a document is approved by someone other than its submitter.
    CHECK (decided_by IS NULL OR decided_by <> submitted_by),
    CHECK ((status = 'pending') = (decided_at IS NULL)),
    CHECK ((status = 'retired') = (retired_at IS NOT NULL))
);
CREATE INDEX knowledge_documents_tenant ON ai.knowledge_documents (tenant_id, workspace_id, status);

CREATE TABLE ai.knowledge_chunks (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid,
    document_id  uuid NOT NULL,
    position     integer NOT NULL CHECK (position >= 1),
    text         text NOT NULL CHECK (length(text) BETWEEN 1 AND 4000),
    tsv          tsvector GENERATED ALWAYS AS (to_tsvector('simple', text)) STORED,
    UNIQUE (document_id, position),
    FOREIGN KEY (document_id, tenant_id) REFERENCES ai.knowledge_documents(id, tenant_id)
);
CREATE INDEX knowledge_chunks_tsv ON ai.knowledge_chunks USING gin (tsv);
CREATE INDEX knowledge_chunks_tenant ON ai.knowledge_chunks (tenant_id, document_id);
CREATE TRIGGER knowledge_chunks_append_only BEFORE UPDATE OR DELETE ON ai.knowledge_chunks
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

CREATE OR REPLACE FUNCTION ai.check_knowledge_document() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE actor uuid := security.current_actor_id();
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'documents are retired, never deleted' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.document_immutable';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'thyron_app' THEN
      NEW.submitted_by := actor;
      NEW.status := 'pending';
      NEW.decided_by := NULL; NEW.decided_at := NULL; NEW.decision_reason := NULL; NEW.retired_at := NULL;
      IF NEW.workspace_id IS NULL AND NOT identity.actor_is_tenant_owner(NEW.tenant_id) THEN
        RAISE EXCEPTION 'a document for every workspace is submitted by a tenant owner' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
      END IF;
      IF NEW.workspace_id IS NOT NULL AND NOT identity.actor_holds_role(NEW.tenant_id, NEW.workspace_id,
           ARRAY['content_creator', 'editorial_manager', 'client_admin', 'tenant_owner']) THEN
        RAISE EXCEPTION 'a content role of the workspace submits documents' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
      END IF;
    END IF;
    NEW.created_at := now();
    RETURN NEW;
  END IF;
  -- UPDATE: only the decision and the retirement.
  IF NEW.tenant_id <> OLD.tenant_id OR NEW.workspace_id IS DISTINCT FROM OLD.workspace_id OR NEW.title <> OLD.title OR NEW.kind <> OLD.kind
     OR NEW.language <> OLD.language OR NEW.body <> OLD.body OR NEW.submitted_by <> OLD.submitted_by OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'a document''s text never changes; submit a new document' USING ERRCODE = 'check_violation', HINT = 'ai.document_immutable';
  END IF;
  IF NOT ((OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected')) OR (OLD.status IN ('approved', 'pending') AND NEW.status = 'retired')
          OR OLD.status = NEW.status) THEN
    RAISE EXCEPTION 'a document cannot go from % to %', OLD.status, NEW.status USING ERRCODE = 'check_violation', HINT = 'ai.document_transition';
  END IF;
  IF NEW.status <> OLD.status AND current_user = 'thyron_app' THEN
    IF NOT identity.actor_holds_role(OLD.tenant_id, OLD.workspace_id, ARRAY['editorial_manager', 'client_admin', 'tenant_owner'])
       OR (OLD.workspace_id IS NULL AND NOT identity.actor_is_tenant_owner(OLD.tenant_id)) THEN
      RAISE EXCEPTION 'a workspace manager decides on documents' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
    END IF;
    IF NEW.status IN ('approved', 'rejected') THEN
      IF actor = OLD.submitted_by THEN
        RAISE EXCEPTION 'a document is approved by a second person, never its submitter' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.two_person_rule';
      END IF;
      IF NEW.decision_reason IS NULL THEN
        RAISE EXCEPTION 'a decision gives a reason' USING ERRCODE = 'check_violation', HINT = 'ai.reason_required';
      END IF;
      NEW.decided_by := actor;
      NEW.decided_at := now();
    ELSE
      NEW.retired_at := now();
      IF OLD.status = 'pending' THEN NEW.decided_at := now(); NEW.decided_by := NULL; END IF;
    END IF;
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER knowledge_documents_rules BEFORE INSERT OR UPDATE OR DELETE ON ai.knowledge_documents
  FOR EACH ROW EXECUTE FUNCTION ai.check_knowledge_document();

-- Splits a new document into passages of about 1,500 characters at paragraph breaks, for retrieval and citation.
CREATE OR REPLACE FUNCTION ai.chunk_knowledge_document() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE para text; buf text := ''; pos integer := 0;
BEGIN
  FOR para IN SELECT btrim(p) FROM regexp_split_to_table(NEW.body, E'\\n\\s*\\n') p WHERE btrim(p) <> '' LOOP
    WHILE length(para) > 3000 LOOP
      IF buf <> '' THEN pos := pos + 1; INSERT INTO ai.knowledge_chunks (tenant_id, workspace_id, document_id, position, text) VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id, pos, buf); buf := ''; END IF;
      pos := pos + 1;
      INSERT INTO ai.knowledge_chunks (tenant_id, workspace_id, document_id, position, text) VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id, pos, left(para, 3000));
      para := substr(para, 3001);
    END LOOP;
    IF buf <> '' AND length(buf) + length(para) > 1500 THEN
      pos := pos + 1;
      INSERT INTO ai.knowledge_chunks (tenant_id, workspace_id, document_id, position, text) VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id, pos, buf);
      buf := '';
    END IF;
    buf := CASE WHEN buf = '' THEN para ELSE buf || E'\n\n' || para END;
  END LOOP;
  IF buf <> '' THEN
    pos := pos + 1;
    INSERT INTO ai.knowledge_chunks (tenant_id, workspace_id, document_id, position, text) VALUES (NEW.tenant_id, NEW.workspace_id, NEW.id, pos, left(buf, 4000));
  END IF;
  RETURN NULL;
END
$$;
CREATE TRIGGER knowledge_documents_chunks AFTER INSERT ON ai.knowledge_documents
  FOR EACH ROW EXECUTE FUNCTION ai.chunk_knowledge_document();

ALTER TABLE ai.knowledge_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai.knowledge_documents FORCE ROW LEVEL SECURITY;
ALTER TABLE ai.knowledge_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai.knowledge_chunks FORCE ROW LEVEL SECURITY;
-- The customer's own documents: its workspace's, and those for every workspace.
CREATE POLICY tenant_isolation ON ai.knowledge_documents FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (workspace_id IS NULL OR security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (workspace_id IS NULL OR security.tenant_scope() OR workspace_id = security.current_workspace_id()));
CREATE POLICY tenant_isolation ON ai.knowledge_chunks FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (workspace_id IS NULL OR security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (workspace_id IS NULL OR security.tenant_scope() OR workspace_id = security.current_workspace_id()));
REVOKE ALL ON ai.knowledge_documents, ai.knowledge_chunks FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON ai.knowledge_documents, ai.knowledge_chunks TO thyron_app, thyron_worker;
GRANT INSERT (id, tenant_id, workspace_id, title, kind, language, body, submitted_by) ON ai.knowledge_documents TO thyron_app;
GRANT UPDATE (status, decision_reason) ON ai.knowledge_documents TO thyron_app;

-- The approved passages that best match the query, for the current tenant and workspace only (row-level security).
CREATE OR REPLACE FUNCTION ai.retrieve_knowledge(p_query text, p_limit integer)
RETURNS TABLE (chunk_id bigint, document_id uuid, title text, kind text, language text, chunk_position integer, text text, rank real)
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = pg_catalog, pg_temp AS $$
DECLARE q tsquery; lex text; n integer := 0;
BEGIN
  FOR lex IN SELECT x FROM unnest(tsvector_to_array(to_tsvector('simple', left(COALESCE(p_query, ''), 8000)))) x WHERE length(x) >= 3 LOOP
    n := n + 1;
    EXIT WHEN n > 64;
    q := CASE WHEN q IS NULL THEN plainto_tsquery('simple', lex) ELSE q || plainto_tsquery('simple', lex) END;
  END LOOP;
  IF q IS NULL THEN RETURN; END IF;
  RETURN QUERY
    SELECT c.id, d.id, d.title, d.kind, d.language, c.position, c.text, ts_rank_cd(c.tsv, q, 32)
      FROM ai.knowledge_chunks c JOIN ai.knowledge_documents d ON d.id = c.document_id
     WHERE d.status = 'approved' AND c.tsv @@ q
     ORDER BY ts_rank_cd(c.tsv, q, 32) DESC, c.id
     LIMIT LEAST(GREATEST(COALESCE(p_limit, 5), 1), 20);
END
$$;
REVOKE ALL ON FUNCTION ai.retrieve_knowledge(text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.retrieve_knowledge(text, integer) TO thyron_worker, thyron_app;

-- How retrieval works here: full text always; whether pgvector is installed (not used without an embedding provider).
CREATE OR REPLACE FUNCTION ai.retrieval_capability() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT jsonb_build_object('method', 'full_text', 'text_search_configuration', 'simple',
                            'vector_extension_installed', EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector'),
                            'vector_in_use', false)
$$;
REVOKE ALL ON FUNCTION ai.retrieval_capability() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.retrieval_capability() TO thyron_app, thyron_worker;

-- ======================================================================
-- 2. Citations and confidence on every result
-- ======================================================================
ALTER TABLE ai.tasks
  ADD COLUMN confidence        text CHECK (confidence IS NULL OR confidence IN ('low', 'medium', 'high')),
  ADD COLUMN confidence_reason text CHECK (confidence_reason IS NULL OR length(confidence_reason) <= 500),
  -- [{kind: source|document|observation|item, ref, title, note}] checked by the worker against the material given.
  ADD COLUMN citations         jsonb CHECK (citations IS NULL OR (jsonb_typeof(citations) = 'array' AND jsonb_array_length(citations) <= 100));
GRANT UPDATE (confidence, confidence_reason, citations) ON ai.tasks TO thyron_worker;

-- ======================================================================
-- 3. Cost budgets per workspace
-- ======================================================================
CREATE TABLE global.ai_provider_prices (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    provider           text NOT NULL CHECK (provider ~ '^[a-z][a-z0-9_]{1,40}$'),
    model              text NOT NULL CHECK (length(model) BETWEEN 1 AND 200),
    currency           char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    input_per_million  numeric(14, 6) NOT NULL CHECK (input_per_million >= 0),
    output_per_million numeric(14, 6) NOT NULL CHECK (output_per_million >= 0),
    effective_from     timestamptz NOT NULL DEFAULT now(),
    set_by             uuid NOT NULL REFERENCES global.platform_operators(id),
    reason             text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
    UNIQUE (provider, model, currency, effective_from)
);
CREATE TRIGGER ai_provider_prices_append_only BEFORE UPDATE OR DELETE ON global.ai_provider_prices
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();
REVOKE ALL ON global.ai_provider_prices FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON global.ai_provider_prices TO thyron_platform_admin;
GRANT INSERT (provider, model, currency, input_per_million, output_per_million, effective_from, set_by, reason) ON global.ai_provider_prices TO thyron_platform_admin;

CREATE OR REPLACE FUNCTION global.check_ai_price() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT global.actor_is_operator('platform_super_admin') THEN
    RAISE EXCEPTION 'only a THYRON super administrator sets AI prices' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  NEW.set_by := NULLIF(current_setting('app.actor_id', true), '')::uuid;
  IF NEW.effective_from < now() - interval '1 minute' THEN
    RAISE EXCEPTION 'a price is never back-dated' USING ERRCODE = 'check_violation', HINT = 'ai.price_backdated';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER ai_provider_prices_rules BEFORE INSERT ON global.ai_provider_prices
  FOR EACH ROW EXECUTE FUNCTION global.check_ai_price();

CREATE TABLE ai.workspace_budgets (
    id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id              uuid NOT NULL REFERENCES organisation.tenants(id),
    workspace_id           uuid NOT NULL,
    metric                 text NOT NULL CHECK (metric IN ('tokens', 'cost')),
    -- The currency of a cost budget: only prices in this currency count (nothing is converted).
    currency               char(3) CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$'),
    monthly_limit          numeric(18, 4) NOT NULL CHECK (monthly_limit > 0),
    soft_threshold_percent smallint NOT NULL CHECK (soft_threshold_percent BETWEEN 1 AND 100),
    -- soft: notify only; hard: also refuse new AI work in the workspace until the next month.
    enforcement            text NOT NULL CHECK (enforcement IN ('soft', 'hard')),
    reason                 text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
    set_by                 uuid NOT NULL REFERENCES identity.users(id),
    updated_at             timestamptz NOT NULL DEFAULT now(),
    UNIQUE (workspace_id, metric),
    CHECK ((metric = 'cost') = (currency IS NOT NULL))
);
CREATE TABLE ai.budget_alerts (
    id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id    uuid NOT NULL,
    workspace_id uuid NOT NULL,
    budget_id    uuid NOT NULL REFERENCES ai.workspace_budgets(id) ON DELETE CASCADE,
    period       date NOT NULL,
    threshold    text NOT NULL CHECK (threshold IN ('soft', 'limit')),
    used         numeric(20, 6) NOT NULL,
    monthly_limit numeric(18, 4) NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (budget_id, period, threshold)
);
-- Every workspace named belongs to the row's own tenant (a document for every workspace has none).
ALTER TABLE ai.knowledge_documents ADD FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id);
ALTER TABLE ai.knowledge_chunks    ADD FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id);
ALTER TABLE ai.workspace_budgets   ADD FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id);
ALTER TABLE ai.budget_alerts       ADD FOREIGN KEY (workspace_id, tenant_id) REFERENCES organisation.workspaces(id, tenant_id);
ALTER TABLE ai.workspace_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai.workspace_budgets FORCE ROW LEVEL SECURITY;
ALTER TABLE ai.budget_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai.budget_alerts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai.workspace_budgets FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
CREATE POLICY tenant_isolation ON ai.budget_alerts FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()))
  WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()));
REVOKE ALL ON ai.workspace_budgets, ai.budget_alerts FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON ai.workspace_budgets, ai.budget_alerts TO thyron_app, thyron_worker;

CREATE OR REPLACE FUNCTION ai.set_workspace_budget(p_workspace uuid, p_metric text, p_currency text, p_limit numeric, p_soft_percent integer,
                                                   p_enforcement text, p_reason text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); new_id uuid;
BEGIN
  IF t IS NULL OR NOT EXISTS (SELECT 1 FROM organisation.workspaces w WHERE w.id = p_workspace AND w.tenant_id = t) THEN
    RAISE EXCEPTION 'no such workspace' USING ERRCODE = 'no_data_found', HINT = 'ai.not_found';
  END IF;
  IF NOT identity.actor_holds_role(t, p_workspace, ARRAY['tenant_owner', 'client_admin']) THEN
    RAISE EXCEPTION 'a tenant owner or the workspace''s client administrator sets AI budgets' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
  END IF;
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a reason of 5 to 500 characters is required' USING ERRCODE = 'check_violation', HINT = 'ai.reason_required';
  END IF;
  INSERT INTO ai.workspace_budgets (tenant_id, workspace_id, metric, currency, monthly_limit, soft_threshold_percent, enforcement, reason, set_by)
  VALUES (t, p_workspace, p_metric, CASE WHEN p_metric = 'cost' THEN upper(p_currency) END, p_limit, p_soft_percent, p_enforcement, p_reason,
          security.current_actor_id())
  ON CONFLICT (workspace_id, metric) DO UPDATE SET currency = EXCLUDED.currency, monthly_limit = EXCLUDED.monthly_limit,
     soft_threshold_percent = EXCLUDED.soft_threshold_percent, enforcement = EXCLUDED.enforcement, reason = EXCLUDED.reason,
     set_by = EXCLUDED.set_by, updated_at = now()
  RETURNING workspace_budgets.id INTO new_id;
  RETURN new_id;
END
$$;

CREATE OR REPLACE FUNCTION ai.remove_workspace_budget(p_budget uuid, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE b ai.workspace_budgets;
BEGIN
  SELECT * INTO b FROM ai.workspace_budgets WHERE id = p_budget AND tenant_id = security.current_tenant_id();
  IF b.id IS NULL THEN RAISE EXCEPTION 'no such budget' USING ERRCODE = 'no_data_found', HINT = 'ai.not_found'; END IF;
  IF NOT identity.actor_holds_role(b.tenant_id, b.workspace_id, ARRAY['tenant_owner', 'client_admin']) THEN
    RAISE EXCEPTION 'a tenant owner or the workspace''s client administrator removes AI budgets' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
  END IF;
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a reason of 5 to 500 characters is required' USING ERRCODE = 'check_violation', HINT = 'ai.reason_required';
  END IF;
  DELETE FROM ai.workspace_budgets WHERE id = p_budget;
END
$$;
REVOKE ALL ON FUNCTION ai.set_workspace_budget(uuid, text, text, numeric, integer, text, text), ai.remove_workspace_budget(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.set_workspace_budget(uuid, text, text, numeric, integer, text, text), ai.remove_workspace_budget(uuid, text) TO thyron_app;

-- Each budget of a workspace with this month's use, from the provider-call record and the price list.
CREATE OR REPLACE FUNCTION ai.budget_status(p_workspace uuid)
RETURNS TABLE (budget_id uuid, metric text, currency text, monthly_limit numeric, soft_threshold_percent smallint, enforcement text,
               used numeric, unpriced_calls bigint, state text, period_start date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  WITH b AS (SELECT * FROM ai.workspace_budgets WHERE workspace_id = p_workspace AND tenant_id = security.current_tenant_id()),
  calls AS (SELECT c.provider, c.model, c.input_tokens, c.output_tokens, c.created_at FROM ai.provider_calls c
             WHERE c.workspace_id = p_workspace AND c.tenant_id = security.current_tenant_id() AND c.outcome <> 'not_permitted'
               AND c.created_at >= date_trunc('month', now())),
  priced AS (
    SELECT b.id, sum(CASE WHEN p.id IS NULL THEN 0 ELSE c.input_tokens * p.input_per_million / 1000000 + c.output_tokens * p.output_per_million / 1000000 END) AS cost,
           count(*) FILTER (WHERE p.id IS NULL) AS unpriced
      FROM b JOIN calls c ON b.metric = 'cost'
      LEFT JOIN LATERAL (SELECT x.* FROM global.ai_provider_prices x WHERE x.provider = c.provider AND x.model = c.model AND x.currency = b.currency
                          AND x.effective_from <= c.created_at ORDER BY x.effective_from DESC LIMIT 1) p ON true
     GROUP BY b.id)
  SELECT b.id, b.metric, b.currency::text, b.monthly_limit, b.soft_threshold_percent, b.enforcement,
         u.used, COALESCE(pr.unpriced, 0),
         CASE WHEN u.used >= b.monthly_limit THEN 'exhausted'
              WHEN u.used >= b.monthly_limit * b.soft_threshold_percent / 100 THEN 'soft_exceeded' ELSE 'ok' END,
         date_trunc('month', now())::date
    FROM b LEFT JOIN priced pr ON pr.id = b.id
    CROSS JOIN LATERAL (SELECT CASE WHEN b.metric = 'tokens' THEN (SELECT COALESCE(sum(input_tokens + output_tokens), 0) FROM calls)
                                    ELSE COALESCE(pr.cost, 0) END::numeric AS used) u
$$;
REVOKE ALL ON FUNCTION ai.budget_status(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.budget_status(uuid) TO thyron_app, thyron_worker;

-- Refuses AI work in a workspace whose hard budget is spent for the month.
CREATE OR REPLACE FUNCTION ai.assert_budget(p_workspace uuid) RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE s record;
BEGIN
  FOR s IN SELECT * FROM ai.budget_status(p_workspace) WHERE enforcement = 'hard' AND state = 'exhausted' LOOP
    RAISE EXCEPTION 'the workspace''s monthly AI budget (%) is spent', s.metric USING ERRCODE = 'check_violation', HINT = 'ai.budget_exhausted';
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION ai.assert_budget(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.assert_budget(uuid) TO thyron_app, thyron_worker;

CREATE OR REPLACE FUNCTION ai.check_task_budget() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.parent_task_id IS NULL THEN
    PERFORM ai.assert_budget(NEW.workspace_id);
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER tasks_workspace_budget BEFORE INSERT ON ai.tasks
  FOR EACH ROW EXECUTE FUNCTION ai.check_task_budget();

-- Records the thresholds crossed this month that were not announced yet, and returns them (the worker announces them).
CREATE OR REPLACE FUNCTION ai.note_budget_thresholds(p_workspace uuid)
RETURNS TABLE (budget_id uuid, threshold text, metric text, currency text, used numeric, monthly_limit numeric, enforcement text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE s record; th text;
BEGIN
  FOR s IN SELECT * FROM ai.budget_status(p_workspace) WHERE state <> 'ok' LOOP
    FOREACH th IN ARRAY CASE WHEN s.state = 'exhausted' THEN ARRAY['soft', 'limit'] ELSE ARRAY['soft'] END LOOP
      INSERT INTO ai.budget_alerts (tenant_id, workspace_id, budget_id, period, threshold, used, monthly_limit)
      VALUES (security.current_tenant_id(), p_workspace, s.budget_id, s.period_start, th, s.used, s.monthly_limit)
      ON CONFLICT (budget_id, period, threshold) DO NOTHING;
      IF FOUND THEN
        budget_id := s.budget_id; threshold := th; metric := s.metric; currency := s.currency; used := s.used; monthly_limit := s.monthly_limit;
        enforcement := s.enforcement;
        RETURN NEXT;
      END IF;
    END LOOP;
  END LOOP;
END
$$;
REVOKE ALL ON FUNCTION ai.note_budget_thresholds(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.note_budget_thresholds(uuid) TO thyron_worker;

-- The rules catalogue is written by migrations only (row-level security lets no role insert).
RESET ROLE;
INSERT INTO notifications.rules (event_type, kind, severity, recipients, match, exclude, mandatory, email_default) VALUES
  ('ai.budget.threshold_reached', 'ai.budget_soft_limit', 'warning', 'workspace_deciders', '{"threshold": "soft"}',  NULL, false, false),
  ('ai.budget.threshold_reached', 'ai.budget_exhausted',  'warning', 'workspace_deciders', '{"threshold": "limit"}', NULL, false, true),
  -- Tenant owners hear when a hard budget stops the workspace's AI work.
  ('ai.budget.threshold_reached', 'ai.budget_exhausted',  'warning', 'tenant_owners',      '{"threshold": "limit", "enforcement": "hard"}', NULL, false, true);
SET ROLE thyron_owner;

-- ======================================================================
-- 4. Automatic AI disclosure labels
-- ======================================================================
CREATE TABLE ai.disclosure_policies (
    tenant_id  uuid PRIMARY KEY REFERENCES organisation.tenants(id),
    -- ai_generated: AI drafts are labelled (always, migration 0005); ai_assisted: a person's version derived from an AI draft too.
    mode       text NOT NULL CHECK (mode IN ('ai_generated', 'ai_assisted')),
    -- The label per language tag, e.g. {"fr": "..."}; none: the label the AI draft carried.
    labels     jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(labels) = 'object' AND pg_column_size(labels) <= 16384),
    reason     text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
    set_by     uuid NOT NULL REFERENCES identity.users(id),
    updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE ai.disclosure_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai.disclosure_policies FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON ai.disclosure_policies FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id());
REVOKE ALL ON ai.disclosure_policies FROM PUBLIC, thyron_app, thyron_worker;
GRANT SELECT ON ai.disclosure_policies TO thyron_app, thyron_worker;

CREATE OR REPLACE FUNCTION ai.set_disclosure_policy(p_mode text, p_labels jsonb, p_reason text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t uuid := security.current_tenant_id(); k text;
BEGIN
  IF t IS NULL OR NOT identity.actor_is_tenant_owner(t) THEN
    RAISE EXCEPTION 'only a tenant owner sets the AI disclosure policy' USING ERRCODE = 'insufficient_privilege', HINT = 'ai.not_permitted';
  END IF;
  IF p_reason IS NULL OR length(p_reason) NOT BETWEEN 5 AND 500 THEN
    RAISE EXCEPTION 'a reason of 5 to 500 characters is required' USING ERRCODE = 'check_violation', HINT = 'ai.reason_required';
  END IF;
  FOR k IN SELECT jsonb_object_keys(COALESCE(p_labels, '{}')) LOOP
    IF k !~ '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$' OR jsonb_typeof(p_labels->k) <> 'string' OR length(p_labels->>k) NOT BETWEEN 5 AND 200 THEN
      RAISE EXCEPTION 'each label is 5 to 200 characters under a language tag' USING ERRCODE = 'check_violation', HINT = 'ai.invalid_label';
    END IF;
  END LOOP;
  INSERT INTO ai.disclosure_policies (tenant_id, mode, labels, reason, set_by) VALUES (t, p_mode, COALESCE(p_labels, '{}'), p_reason, security.current_actor_id())
  ON CONFLICT (tenant_id) DO UPDATE SET mode = EXCLUDED.mode, labels = EXCLUDED.labels, reason = EXCLUDED.reason, set_by = EXCLUDED.set_by, updated_at = now();
END
$$;
REVOKE ALL ON FUNCTION ai.set_disclosure_policy(text, jsonb, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.set_disclosure_policy(text, jsonb, text) TO thyron_app;

-- The strictest AI disclosure scope in the customer's country's approved, effective rules: 'ai_assisted', 'ai_generated' or NULL.
CREATE OR REPLACE FUNCTION content.country_ai_disclosure_scope() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN bool_or(p.rules->>'ai_disclosure' = 'ai_assisted') THEN 'ai_assisted'
              WHEN bool_or(p.rules->>'ai_disclosure' = 'ai_generated') THEN 'ai_generated' END
    FROM organisation.tenants t JOIN national.jurisdictions j ON j.environment_id = t.national_environment_id
    JOIN national.jurisdiction_profiles p ON p.jurisdiction_id = j.id
   WHERE t.id = security.current_tenant_id() AND p.review_status = 'approved'
     AND p.effective_from <= current_date AND (p.effective_until IS NULL OR p.effective_until >= current_date)
$$;
REVOKE ALL ON FUNCTION content.country_ai_disclosure_scope() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION content.country_ai_disclosure_scope() TO thyron_app, thyron_worker;

-- The AI disclosure a version is published with, or NULL (publishing runner; preview in the studio).
CREATE OR REPLACE FUNCTION content.publication_disclosure(p_version uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE v record; pol ai.disclosure_policies; earlier text; scope text;
BEGIN
  SELECT id, asset_id, version_number, language, ai_generated, disclosure_label INTO v FROM content.versions
   WHERE id = p_version AND tenant_id = security.current_tenant_id();
  IF v.id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO pol FROM ai.disclosure_policies WHERE tenant_id = security.current_tenant_id();
  IF v.ai_generated THEN
    RETURN COALESCE(pol.labels->>v.language, pol.labels->>split_part(v.language, '-', 1), v.disclosure_label);
  END IF;
  SELECT x.disclosure_label INTO earlier FROM content.versions x
   WHERE x.asset_id = v.asset_id AND x.tenant_id = security.current_tenant_id() AND x.version_number < v.version_number AND x.ai_generated
   ORDER BY x.version_number DESC LIMIT 1;
  IF earlier IS NULL THEN RETURN NULL; END IF;
  scope := CASE WHEN pol.mode = 'ai_assisted' OR content.country_ai_disclosure_scope() = 'ai_assisted' THEN 'ai_assisted' END;
  IF scope IS NULL THEN RETURN NULL; END IF;
  RETURN COALESCE(pol.labels->>v.language, pol.labels->>split_part(v.language, '-', 1), earlier);
END
$$;
REVOKE ALL ON FUNCTION content.publication_disclosure(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION content.publication_disclosure(uuid) TO thyron_app, thyron_worker;

-- ======================================================================
-- 5. Speech-to-text and image text extraction, governed and OFF by default
-- ======================================================================
INSERT INTO global.service_modules (code, name, category, requires_legal_authorisation, billing_class)
VALUES ('ai_media_text', 'AI Media Text Extraction (speech and images)', 'intelligence', false, 'add_on');

INSERT INTO global.ai_agents (code, name, responsibility, allowed_tools) VALUES
  ('media_understanding', 'Media Understanding', 'Text from public audio, video and images; never identifies people', '{media.read,media.extract}');

DO $$
DECLARE def text; vals text[];
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint
   WHERE conrelid = 'global.ai_task_types'::regclass AND conname = 'ai_task_types_output_kind_check';
  vals := ARRAY(SELECT (regexp_matches(def, '''([a-z_]+)''', 'g'))[1]);
  IF NOT ('extraction' = ANY (vals)) THEN vals := vals || 'extraction'::text; END IF;
  EXECUTE 'ALTER TABLE global.ai_task_types DROP CONSTRAINT ai_task_types_output_kind_check';
  EXECUTE format('ALTER TABLE global.ai_task_types ADD CONSTRAINT ai_task_types_output_kind_check CHECK (output_kind = ANY (%L::text[]))', vals);
END
$$;

INSERT INTO global.ai_task_types (code, name, agent_code, module_code, output_kind, primary_tool, requester_roles, requires_asset, requires_review, max_tokens) VALUES
  ('speech_transcription',  'Transcribe public audio or video',   'media_understanding', 'ai_media_text', 'extraction', 'media.extract',
   '{analyst,case_investigator,editorial_manager,client_admin,tenant_owner}', false, true, 40000),
  ('image_text_extraction', 'Extract the text in a public image', 'media_understanding', 'ai_media_text', 'extraction', 'media.extract',
   '{analyst,case_investigator,editorial_manager,client_admin,tenant_owner}', false, true, 20000);

-- The deployment must offer a provider able to do the work, in a region the customer's country permits.
CREATE OR REPLACE FUNCTION ai.check_media_task() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE cap text := CASE NEW.task_type WHEN 'speech_transcription' THEN 'speech_to_text' WHEN 'image_text_extraction' THEN 'image_text' END;
BEGIN
  IF cap IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM ai.media_providers() m WHERE cap = ANY (m.capabilities) AND m.region = ANY (ai.permitted_ai_regions())) THEN
    RAISE EXCEPTION 'no AI provider able to do this is configured in a region the country permits'
      USING ERRCODE = 'check_violation', HINT = 'ai.media_not_configured';
  END IF;
  RETURN NEW;
END
$$;
CREATE OR REPLACE FUNCTION ai.media_providers() RETURNS TABLE (provider text, model text, region text, capabilities text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.provider, o.model, o.region, o.media_capabilities FROM global.ai_provider_offer o WHERE cardinality(o.media_capabilities) > 0 AND o.key_configured
$$;
REVOKE ALL ON FUNCTION ai.media_providers() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ai.media_providers() TO thyron_app, thyron_worker;
CREATE TRIGGER tasks_rules_media BEFORE INSERT ON ai.tasks
  FOR EACH ROW EXECUTE FUNCTION ai.check_media_task();
RESET ROLE;
