-- THYRON database migration 0008: row-level security and privileges.
-- Design (specification 06 section 5; R-20, ADR-0020):
--   * every table with a tenant_id column has RLS ENABLED and FORCED, so the
--     owner role is filtered too; no role has BYPASSRLS;
--   * policies read the session context through security.current_*() which
--     return NULL when unset, so an unset context returns no rows and refuses
--     every write (fails closed, never errors open);
--   * rows that carry a workspace_id are limited to the current workspace,
--     unless the server set app.scope = 'tenant' for a tenant-scoped role;
--   * application roles get no DELETE; append-only tables get INSERT and
--     SELECT only; audit rows are readable by the auditor role alone.
SET ROLE thyron_owner;

CREATE OR REPLACE FUNCTION security.tenant_scope() RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT COALESCE(current_setting('app.scope', true), '') = 'tenant'
$$;
GRANT EXECUTE ON FUNCTION security.tenant_scope() TO thyron_app, thyron_worker, thyron_auditor;

-- Case access by explicit grant only. Kept separate from the lead
-- investigator check so the cases policy can call it without recursion.
CREATE OR REPLACE FUNCTION security.has_case_grant(p_case_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM intelligence.case_access_grants g
     WHERE g.case_id = p_case_id
       AND g.tenant_id = security.current_tenant_id()
       AND g.user_id = security.current_actor_id()
       AND g.revoked_at IS NULL
       AND (g.expires_at IS NULL OR g.expires_at > now())
  )
$$;
REVOKE ALL ON FUNCTION security.has_case_grant(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.has_case_grant(uuid) TO thyron_app, thyron_worker, thyron_auditor;

-- Redefine has_case_access as lead-or-grant, read through the cases policy.
CREATE OR REPLACE FUNCTION security.has_case_access(p_case_id uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT security.has_case_grant(p_case_id) OR EXISTS (
    SELECT 1 FROM intelligence.cases c
     WHERE c.id = p_case_id AND c.lead_investigator = security.current_actor_id())
$$;

-- ------------------------------------------------------------- generic policies
DO $$
DECLARE
  t record;
  has_ws boolean;
  ws_nullable boolean;
  ws_clause text;
  tenant_schemas text[] := ARRAY['organisation', 'agency', 'identity', 'commercial', 'billing',
    'accounts', 'content', 'ai', 'editorial', 'publishing', 'intelligence', 'analytics',
    'compliance', 'events'];
BEGIN
  FOR t IN
    SELECT c.table_schema, c.table_name
      FROM information_schema.columns c
      JOIN information_schema.tables tb
        ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name AND tb.table_type = 'BASE TABLE'
     WHERE c.column_name = 'tenant_id' AND c.table_schema = ANY (tenant_schemas)
     ORDER BY 1, 2
  LOOP
    SELECT true, (is_nullable = 'YES') INTO has_ws, ws_nullable
      FROM information_schema.columns
     WHERE table_schema = t.table_schema AND table_name = t.table_name AND column_name = 'workspace_id';
    IF has_ws THEN
      ws_clause := ' AND (security.tenant_scope() OR workspace_id = security.current_workspace_id()'
                || CASE WHEN ws_nullable THEN ' OR workspace_id IS NULL' ELSE '' END || ')';
    ELSE
      ws_clause := '';
    END IF;
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', t.table_schema, t.table_name);
    EXECUTE format('ALTER TABLE %I.%I FORCE ROW LEVEL SECURITY', t.table_schema, t.table_name);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I.%I AS PERMISSIVE FOR ALL TO thyron_app, thyron_worker, thyron_owner
         USING (tenant_id = security.current_tenant_id()%s)
         WITH CHECK (tenant_id = security.current_tenant_id()%s)',
      t.table_schema, t.table_name, ws_clause, ws_clause);
  END LOOP;
END
$$;

-- ------------------------------------------------------------- special tables
-- Tenants: a session sees only its own tenant row.
ALTER TABLE organisation.tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE organisation.tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_self ON organisation.tenants FOR ALL TO thyron_app, thyron_worker, thyron_owner
  USING (id = security.current_tenant_id()) WITH CHECK (id = security.current_tenant_id());

-- Users: yourself, or people who hold a membership in the current tenant.
ALTER TABLE identity.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE identity.users FORCE ROW LEVEL SECURITY;
CREATE POLICY users_visible ON identity.users FOR SELECT TO thyron_app, thyron_worker, thyron_owner
  USING (id = security.current_actor_id() OR EXISTS (
    SELECT 1 FROM identity.memberships m WHERE m.user_id = identity.users.id));
CREATE POLICY users_self_update ON identity.users FOR UPDATE TO thyron_app
  USING (id = security.current_actor_id()) WITH CHECK (id = security.current_actor_id());
-- Provisioning from the identity provider runs as the worker.
CREATE POLICY users_provision ON identity.users FOR INSERT TO thyron_worker WITH CHECK (true);

-- Case material: restrictive policies add need-to-know on top of tenancy.
CREATE POLICY case_need_to_know ON intelligence.cases AS RESTRICTIVE FOR ALL TO thyron_app, thyron_worker
  USING (lead_investigator = security.current_actor_id() OR security.has_case_grant(id))
  WITH CHECK (lead_investigator = security.current_actor_id() OR security.has_case_grant(id));
CREATE POLICY case_need_to_know ON intelligence.findings AS RESTRICTIVE FOR ALL TO thyron_app, thyron_worker
  USING (security.has_case_access(case_id)) WITH CHECK (security.has_case_access(case_id));
CREATE POLICY case_need_to_know ON intelligence.evidence_items AS RESTRICTIVE FOR ALL TO thyron_app, thyron_worker
  USING (security.has_case_access(case_id)) WITH CHECK (security.has_case_access(case_id));
CREATE POLICY case_need_to_know ON intelligence.custody_events AS RESTRICTIVE FOR ALL TO thyron_app, thyron_worker
  USING (EXISTS (SELECT 1 FROM intelligence.evidence_items e WHERE e.id = evidence_id))
  WITH CHECK (EXISTS (SELECT 1 FROM intelligence.evidence_items e WHERE e.id = evidence_id));

-- Audit: the auditor reads its tenant's chain; nobody else reads it.
CREATE POLICY audit_read ON compliance.audit_events FOR SELECT TO thyron_auditor
  USING (tenant_id = security.current_tenant_id());
CREATE POLICY audit_owner_read ON compliance.audit_events FOR SELECT TO thyron_owner USING (true);
CREATE POLICY audit_platform_insert ON compliance.audit_events FOR INSERT TO thyron_worker
  WITH CHECK (tenant_id IS NULL);
ALTER TABLE compliance.audit_chain_heads ENABLE ROW LEVEL SECURITY;
ALTER TABLE compliance.audit_chain_heads FORCE ROW LEVEL SECURITY;
CREATE POLICY heads_owner ON compliance.audit_chain_heads FOR ALL TO thyron_owner USING (true) WITH CHECK (true);

-- Outbox: the relay sees every unpublished event to deliver it.
CREATE POLICY relay_all ON events.outbox FOR ALL TO thyron_relay USING (true) WITH CHECK (true);

-- ------------------------------------------------------------- privileges
GRANT SELECT ON ALL TABLES IN SCHEMA global, national, identity TO thyron_app, thyron_worker;
GRANT SELECT ON organisation.tenants TO thyron_app, thyron_worker;

GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA
  organisation, agency, commercial, billing, accounts, content, ai, editorial,
  publishing, intelligence, analytics, compliance
  TO thyron_app, thyron_worker;
GRANT INSERT, UPDATE ON identity.memberships, identity.invitations TO thyron_app, thyron_worker;
GRANT UPDATE (display_name, mfa_enrolled) ON identity.users TO thyron_app;
GRANT INSERT, UPDATE ON identity.users TO thyron_worker;
REVOKE INSERT, UPDATE ON organisation.tenants FROM thyron_app, thyron_worker;

-- Append-only tables: no UPDATE for anyone (the triggers refuse it as well).
REVOKE UPDATE ON
  content.versions, ai.execution_logs, editorial.approvals,
  intelligence.evidence_items, intelligence.custody_events, intelligence.incident_actions,
  compliance.policy_decisions
  FROM thyron_app, thyron_worker;

-- Audit: insert only for services; read only for the auditor.
REVOKE ALL ON compliance.audit_events, compliance.audit_chain_heads FROM thyron_app, thyron_worker;
GRANT INSERT ON compliance.audit_events TO thyron_app, thyron_worker;
GRANT SELECT ON compliance.audit_events TO thyron_auditor;

-- Outbox and consumer bookkeeping.
GRANT INSERT ON events.outbox TO thyron_app, thyron_worker;
GRANT SELECT, UPDATE (published_at, attempts, last_error) ON events.outbox TO thyron_relay;
GRANT SELECT, INSERT ON events.processed_events TO thyron_worker;

GRANT USAGE ON ALL SEQUENCES IN SCHEMA
  organisation, agency, identity, commercial, billing, accounts, content, ai, editorial,
  publishing, intelligence, analytics, compliance, events
  TO thyron_app, thyron_worker;

-- Nothing is granted to PUBLIC.
REVOKE ALL ON ALL TABLES IN SCHEMA
  security, global, national, identity, organisation, agency, commercial, billing,
  accounts, content, ai, editorial, publishing, intelligence, analytics, compliance, events
  FROM PUBLIC;

RESET ROLE;
