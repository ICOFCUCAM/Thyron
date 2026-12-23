-- THYRON database migration 0031: queue depths for queue-based autoscaling,
-- and the residency summary of a regional data plane (milestone M15;
-- specification 10 §4, 23 §8; NFR-PF-07, NFR-PF-09, NFR-DRS-01).
--
--   * security.queue_depths(): the work waiting in each queue, per country,
--     as counts and the time the oldest item fell due. The workers' metrics
--     endpoint publishes it as thyron_queue_depth and
--     thyron_queue_oldest_age_seconds, and the worker autoscaler reads it.
--     Numbers only: no identifier, name or content of any tenant leaves.
--     The queues follow the workers' own claim rules (publishing.next_job,
--     ai.next_queued_task, publishing.next_takedown, analytics.next_report,
--     compliance.next_data_export): publishing counts queued and ambiguous
--     jobs whose time has come and started jobs past their 15-minute lease.
--     Takedown requests record no request time, so their oldest age is NULL.
--     Deletions after exit are left out: they are rare, hourly and visible
--     only tenant by tenant.
--   * security.residency_summary(region, deployment code): what a data plane
--     checks before it starts and reports while it runs. A data plane serves
--     the national environments whose data region is its own region (and,
--     where it names its deployment, whose deployment is its own). It
--     returns whether the deployment is registered and where, how many
--     tenants in this database are homed in another region or on another
--     deployment, and how many belong to a national environment with no
--     data region. Counts only.
--
-- Both run only in a worker session (the workers' login, outside any tenant
-- context; security.worker_session, migration 0020) and only the workers may
-- execute them.
SET ROLE thyron_owner;

CREATE OR REPLACE FUNCTION security.queue_depths()
RETURNS TABLE (queue text, country text, depth bigint, oldest_due_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'queue depths are read by the workers, outside any tenant context'
      USING ERRCODE = 'insufficient_privilege', HINT = 'security.not_permitted';
  END IF;
  RETURN QUERY
  WITH items AS (
    SELECT 'publishing'::text AS q, j.tenant_id, COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at) AS due_at
      FROM publishing.jobs j
     WHERE j.status IN ('queued', 'ambiguous') AND COALESCE(j.next_attempt_at, j.scheduled_at, j.created_at) <= now()
    UNION ALL
    SELECT 'publishing', j.tenant_id, j.updated_at + interval '15 minutes'
      FROM publishing.jobs j
     WHERE j.status = 'started' AND j.updated_at < now() - interval '15 minutes'
    UNION ALL
    SELECT 'ai_tasks', t.tenant_id, t.created_at FROM ai.tasks t WHERE t.status = 'queued' AND t.parent_task_id IS NULL
    UNION ALL
    SELECT 'takedowns', r.tenant_id, NULL::timestamptz FROM publishing.receipts r WHERE r.takedown_status = 'pending'
    UNION ALL
    SELECT 'monitoring', r.tenant_id, r.created_at FROM analytics.reports r WHERE r.status = 'requested'
    UNION ALL
    SELECT 'data_exports', x.tenant_id, x.requested_at FROM commercial.data_export_requests x WHERE x.status = 'requested'
  )
  SELECT i.q, c.iso_code::text, count(*)::bigint, min(i.due_at)
    FROM items i
    JOIN organisation.tenants tn ON tn.id = i.tenant_id
    JOIN national.environments e ON e.id = tn.national_environment_id
    JOIN global.countries c ON c.id = e.country_id
   GROUP BY i.q, c.iso_code
   ORDER BY i.q, c.iso_code;
END
$$;
REVOKE ALL ON FUNCTION security.queue_depths() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.queue_depths() TO thyron_worker;

CREATE OR REPLACE FUNCTION security.residency_summary(p_region text, p_deployment_code text DEFAULT NULL)
RETURNS TABLE (deployment_registered boolean, deployment_region text, deployment_status text,
               tenants_elsewhere bigint, tenants_unplaced bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE d_region text; d_status text;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'the residency summary is read by the workers, outside any tenant context'
      USING ERRCODE = 'insufficient_privilege', HINT = 'security.not_permitted';
  END IF;
  IF p_region IS NULL OR p_region !~ '^[a-z0-9][a-z0-9-]{1,40}$' THEN
    RAISE EXCEPTION 'a region code is required' USING ERRCODE = 'check_violation', HINT = 'security.region_invalid';
  END IF;
  IF p_deployment_code IS NOT NULL THEN
    SELECT x.region, x.status INTO d_region, d_status FROM global.deployments x WHERE x.code = p_deployment_code;
  END IF;
  RETURN QUERY
  SELECT d_region IS NOT NULL, d_region, d_status,
         count(*) FILTER (WHERE e.data_region IS NOT NULL AND (e.data_region <> p_region
                            OR (p_deployment_code IS NOT NULL AND e.deployment_id IS NOT NULL AND dep.code IS DISTINCT FROM p_deployment_code))),
         count(*) FILTER (WHERE e.data_region IS NULL)
    FROM organisation.tenants tn
    JOIN national.environments e ON e.id = tn.national_environment_id
    LEFT JOIN global.deployments dep ON dep.id = e.deployment_id;
END
$$;
REVOKE ALL ON FUNCTION security.residency_summary(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION security.residency_summary(text, text) TO thyron_worker;

RESET ROLE;
