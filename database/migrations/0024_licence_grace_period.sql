-- THYRON database migration 0024: a 30-day grace period after a subscription
-- licence ends (owner's decision, ADR-0035; specification 11 §4).
--   * a subscription keeps its modules enabled for 30 days after term_end,
--     until term_end + 30 days (exclusive), in the platform as in the signed
--     licence file that a disconnected deployment checks
--     (packages/release-tools);
--   * the grace period only keeps what was running: a module is not newly
--     activated, and a deployment does not go live, under a licence in grace
--     (check_entitlement, 0015, and check_registration, 0023, keep reading
--     the term itself);
--   * commercial.licence_standing() says whether a licence is in its term,
--     in grace, ended or not started, for the API and notifications;
--   * perpetual licences never end, as before.
SET ROLE thyron_owner;

CREATE OR REPLACE FUNCTION commercial.licence_grace_days() RETURNS integer
LANGUAGE sql IMMUTABLE AS $$ SELECT 30 $$;

-- in_term, in_grace, ended or not_started for a licence's dates on a day.
CREATE OR REPLACE FUNCTION commercial.licence_standing(p_term_start date, p_term_end date, p_on date DEFAULT current_date)
RETURNS text LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN p_on < p_term_start THEN 'not_started'
    WHEN p_term_end IS NULL OR p_on < p_term_end THEN 'in_term'
    WHEN p_on < p_term_end + commercial.licence_grace_days() THEN 'in_grace'
    ELSE 'ended' END
$$;

CREATE OR REPLACE FUNCTION security.module_enabled(p_module text) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1
      FROM commercial.module_entitlements e
      JOIN commercial.licences l      ON l.id = e.licence_id
      JOIN organisation.tenants t     ON t.id = e.tenant_id
      JOIN global.service_modules m   ON m.code = e.module_code
      JOIN national.service_availability s ON s.environment_id = t.national_environment_id AND s.module_code = e.module_code
     WHERE e.tenant_id = security.current_tenant_id()
       AND e.module_code = p_module
       AND e.enabled
       AND (e.workspace_id IS NULL OR e.workspace_id = security.current_workspace_id())
       AND t.status = 'active'
       AND s.status IN ('available', 'restricted')
       AND m.status <> 'withdrawn'
       AND l.status = 'active'
       AND commercial.licence_standing(l.term_start, l.term_end) IN ('in_term', 'in_grace')
       AND NOT (t.tenant_type = ANY (m.barred_tenant_types))
       AND (cardinality(m.restricted_to_tenant_types) = 0 OR t.tenant_type = ANY (m.restricted_to_tenant_types))
       AND (NOT m.requires_platform_approval OR EXISTS (
              SELECT 1 FROM commercial.platform_addon_approvals a
               WHERE a.tenant_id = e.tenant_id AND a.module_code = e.module_code AND a.revoked_at IS NULL))
  )
$$;

CREATE OR REPLACE FUNCTION security.module_enabled_in(p_module text, p_workspace uuid) RETURNS boolean
LANGUAGE sql STABLE AS $$
  SELECT EXISTS (
    SELECT 1
      FROM commercial.module_entitlements e
      JOIN commercial.licences l      ON l.id = e.licence_id
      JOIN organisation.tenants t     ON t.id = e.tenant_id
      JOIN global.service_modules m   ON m.code = e.module_code
      JOIN national.service_availability s ON s.environment_id = t.national_environment_id AND s.module_code = e.module_code
     WHERE e.tenant_id = security.current_tenant_id()
       AND e.module_code = p_module
       AND e.enabled
       AND (e.workspace_id IS NULL OR e.workspace_id = p_workspace)
       AND t.status = 'active'
       AND s.status IN ('available', 'restricted')
       AND m.status <> 'withdrawn'
       AND l.status = 'active'
       AND commercial.licence_standing(l.term_start, l.term_end) IN ('in_term', 'in_grace')
       AND NOT (t.tenant_type = ANY (m.barred_tenant_types))
       AND (cardinality(m.restricted_to_tenant_types) = 0 OR t.tenant_type = ANY (m.restricted_to_tenant_types))
       AND (NOT m.requires_platform_approval OR EXISTS (
              SELECT 1 FROM commercial.platform_addon_approvals a
               WHERE a.tenant_id = e.tenant_id AND a.module_code = e.module_code AND a.revoked_at IS NULL))
  )
$$;

GRANT EXECUTE ON FUNCTION commercial.licence_grace_days(), commercial.licence_standing(date, date, date)
  TO thyron_app, thyron_worker, thyron_auditor;

RESET ROLE;
