-- THYRON database migration 0068: 24x7 support tickets with SLA timers by
-- edition, and the monthly service-level reports (milestone M22, workstream
-- D, D-45; review items 223 and 229; specifications 20 §14 and 23 §4-§5).
--
--   * organisation.support_tickets: a customer's request to THYRON support,
--     opened by a person of the customer in the client portal or by THYRON
--     staff on the customer's behalf. Priority sev1-sev4 (specification 23
--     §5.1). The SLA timers are set from the service level in force for the
--     customer's edition (operations.current_service_level, migration 0066):
--     the first response is due response_minutes[priority] after opening, and
--     then, where the level says so, an update every update_minutes. A
--     placeholder level runs the timers for THYRON staff only; the customer
--     sees a due time only once the owner approved the level. Timers run on
--     elapsed time (a business-hours calendar needs the customer's own time
--     zone, which THYRON never assumes; until a customer sets one, every
--     timer is elapsed time, and the staff console says so).
--     A ticket is assigned to a THYRON operator, escalated (levels 1-3) by
--     staff or automatically when a timer is breached, and linked to a
--     status-page incident (migration 0067). Who opened it sees it; tenant
--     owners see every ticket of the customer; client administrators every
--     ticket of their workspace.
--   * organisation.support_ticket_events: the ticket's history, append-only:
--     every change (status, priority, assignment, escalation, link, timer
--     breach) and every message the customer can read.
--   * organisation.support_ticket_notes: THYRON staff's internal notes,
--     never visible to the customer and left out of the customer's export.
--   * organisation.check_support_sla(): the worker's check: a first response
--     or update overdue is recorded once as a breach, escalates the ticket
--     and notifies the platform staff.
--   * operations.generate_service_level_reports: the monthly measured
--     report per customer (commercial.service_level_reports, migration 0066).
-- Every change is also recorded in the audit chain by the API (the
-- customer's chain for the customer's changes, the platform chain for staff).
SET ROLE thyron_owner;

-- ======================================================================
-- 1. Tickets
-- ======================================================================
CREATE SEQUENCE organisation.support_ticket_number;
CREATE TABLE organisation.support_tickets (
    id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id            uuid NOT NULL REFERENCES organisation.tenants(id),
    workspace_id         uuid,
    number               bigint NOT NULL UNIQUE DEFAULT nextval('organisation.support_ticket_number'),
    subject              text NOT NULL CHECK (length(btrim(subject)) BETWEEN 5 AND 200),
    description          text NOT NULL CHECK (length(btrim(description)) BETWEEN 10 AND 10000),
    priority             text NOT NULL CHECK (priority IN ('sev1', 'sev2', 'sev3', 'sev4')),
    status               text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'open', 'pending_customer', 'resolved', 'closed')),
    category             text NOT NULL DEFAULT 'question' CHECK (category IN ('outage', 'defect', 'question', 'access', 'data_request', 'security')),
    channel              text NOT NULL CHECK (channel IN ('portal', 'staff')),
    opened_by_user       uuid REFERENCES identity.users(id),
    opened_by_operator   uuid REFERENCES global.platform_operators(id),
    -- Personal data the customer said the ticket holds (flagged, NFR-PR).
    contains_personal_data boolean NOT NULL DEFAULT false,
    edition              text NOT NULL CHECK (edition IN ('institutional', 'enterprise', 'agency', 'national', 'sovereign')),
    service_level_id     uuid NOT NULL REFERENCES operations.edition_service_levels(id),
    service_level_status text NOT NULL CHECK (service_level_status IN ('placeholder', 'approved')),
    response_due_at      timestamptz NOT NULL,
    first_response_at    timestamptz,
    next_update_due_at   timestamptz,
    response_breached_at timestamptz,
    update_breached_at   timestamptz,
    assigned_to          uuid REFERENCES global.platform_operators(id),
    escalation_level     integer NOT NULL DEFAULT 0 CHECK (escalation_level BETWEEN 0 AND 3),
    escalated_at         timestamptz,
    status_incident_id   uuid REFERENCES status.incidents(id),
    created_at           timestamptz NOT NULL DEFAULT now(),
    updated_at           timestamptz NOT NULL DEFAULT now(),
    resolved_at          timestamptz,
    closed_at            timestamptz,
    UNIQUE (id, tenant_id),
    CHECK ((opened_by_user IS NULL) <> (opened_by_operator IS NULL)),
    CHECK ((channel = 'portal') = (opened_by_user IS NOT NULL)),
    CHECK ((status IN ('resolved', 'closed')) = (resolved_at IS NOT NULL)),
    CHECK ((status = 'closed') = (closed_at IS NOT NULL))
);
CREATE INDEX support_tickets_tenant ON organisation.support_tickets (tenant_id, created_at DESC);
CREATE INDEX support_tickets_open ON organisation.support_tickets (response_due_at) WHERE status NOT IN ('resolved', 'closed');
CREATE INDEX support_tickets_incident ON organisation.support_tickets (status_incident_id) WHERE status_incident_id IS NOT NULL;

CREATE TABLE organisation.support_ticket_events (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL,
    ticket_id   uuid NOT NULL,
    kind        text NOT NULL CHECK (kind IN ('opened', 'message', 'status', 'priority', 'assignment', 'escalation', 'incident_link', 'response_breach', 'update_breach')),
    body        text CHECK (length(body) BETWEEN 1 AND 10000),
    from_value  text CHECK (length(from_value) <= 100),
    to_value    text CHECK (length(to_value) <= 100),
    actor_type  text NOT NULL CHECK (actor_type IN ('user', 'operator', 'system')),
    actor_id    uuid,
    created_at  timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (ticket_id, tenant_id) REFERENCES organisation.support_tickets (id, tenant_id),
    CHECK ((kind = 'message') = (body IS NOT NULL))
);
CREATE INDEX support_ticket_events_ticket ON organisation.support_ticket_events (ticket_id, created_at);
CREATE TRIGGER support_ticket_events_append_only BEFORE UPDATE OR DELETE ON organisation.support_ticket_events
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

CREATE TABLE organisation.support_ticket_notes (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id   uuid NOT NULL,
    ticket_id   uuid NOT NULL,
    body        text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 10000),
    operator_id uuid NOT NULL REFERENCES global.platform_operators(id),
    created_at  timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (ticket_id, tenant_id) REFERENCES organisation.support_tickets (id, tenant_id)
);
CREATE INDEX support_ticket_notes_ticket ON organisation.support_ticket_notes (ticket_id, created_at);
CREATE TRIGGER support_ticket_notes_append_only BEFORE UPDATE OR DELETE ON organisation.support_ticket_notes
  FOR EACH ROW EXECUTE FUNCTION security.forbid_change();

-- The ticket functions read the customer's edition (staff open tickets outside any tenant context).
CREATE POLICY support_lookup ON organisation.tenants FOR SELECT TO thyron_owner USING (current_setting('thyron.support', true) = 'on');

-- Does the signed-in person see every ticket of this customer (tenant owner) or of this workspace (client administrator)?
CREATE OR REPLACE FUNCTION organisation.support_sees_ticket(p_tenant uuid, p_workspace uuid, p_opened_by uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT p_opened_by = NULLIF(current_setting('app.actor_id', true), '')::uuid
      OR EXISTS (SELECT 1 FROM identity.memberships m
                  WHERE m.tenant_id = p_tenant AND m.user_id = NULLIF(current_setting('app.actor_id', true), '')::uuid
                    AND m.status = 'active' AND (m.expires_at IS NULL OR m.expires_at > now())
                    AND ((m.role_code = 'tenant_owner' AND m.workspace_id IS NULL)
                      OR (m.role_code = 'client_admin' AND p_workspace IS NOT NULL AND m.workspace_id = p_workspace)))
$$;
REVOKE ALL ON FUNCTION organisation.support_sees_ticket(uuid, uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.support_sees_ticket(uuid, uuid, uuid) TO thyron_app;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['support_tickets', 'support_ticket_events', 'support_ticket_notes'] LOOP
    EXECUTE format('ALTER TABLE organisation.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE organisation.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON organisation.%I FROM PUBLIC, thyron_app, thyron_worker', t);
    -- Export (worker) and tenant deletion (owner) in the customer's context.
    IF t = 'support_tickets' THEN
      -- In a workspace's scope, that workspace's tickets and the tenant-wide ones only.
      EXECUTE format('CREATE POLICY tenant_isolation ON organisation.%I FOR ALL TO thyron_worker, thyron_owner
                        USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()))
                        WITH CHECK (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id()))', t);
    ELSE
      EXECUTE format('CREATE POLICY tenant_isolation ON organisation.%I FOR ALL TO thyron_worker, thyron_owner
                        USING (tenant_id = security.current_tenant_id()) WITH CHECK (tenant_id = security.current_tenant_id())', t);
    END IF;
    EXECUTE format($p$CREATE POLICY definer ON organisation.%I FOR ALL TO thyron_owner
                      USING (current_setting('thyron.support', true) = 'on') WITH CHECK (current_setting('thyron.support', true) = 'on')$p$, t);
    EXECUTE format('CREATE POLICY staff_read ON organisation.%I FOR SELECT TO thyron_platform_admin USING (true)', t);
    EXECUTE format('GRANT SELECT ON organisation.%I TO thyron_worker, thyron_platform_admin', t);
  END LOOP;
END $$;
-- The customer reads its tickets and their history (never the staff notes).
CREATE POLICY customer_read ON organisation.support_tickets FOR SELECT TO thyron_app
  USING (tenant_id = security.current_tenant_id() AND (security.tenant_scope() OR workspace_id IS NULL OR workspace_id = security.current_workspace_id())
         AND organisation.support_sees_ticket(tenant_id, workspace_id, opened_by_user));
CREATE POLICY customer_read ON organisation.support_ticket_events FOR SELECT TO thyron_app
  USING (tenant_id = security.current_tenant_id()
         AND EXISTS (SELECT 1 FROM organisation.support_tickets t WHERE t.id = ticket_id AND t.tenant_id = security.current_tenant_id()));
-- The customer never reads THYRON's placeholder timers: response_due_at and next_update_due_at only through organisation.support_ticket_timers.
GRANT SELECT (id, tenant_id, workspace_id, number, subject, description, priority, status, category, channel, opened_by_user, contains_personal_data,
              edition, service_level_status, first_response_at, escalation_level, status_incident_id, created_at, updated_at, resolved_at, closed_at)
  ON organisation.support_tickets TO thyron_app;
GRANT SELECT ON organisation.support_ticket_events TO thyron_app;

-- The timers as the customer may see them: due times only from an approved service level.
CREATE OR REPLACE FUNCTION organisation.support_ticket_timers(p_ticket uuid)
RETURNS TABLE (response_due_at timestamptz, next_update_due_at timestamptz, response_breached boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN t.service_level_status = 'approved' THEN t.response_due_at END,
         CASE WHEN t.service_level_status = 'approved' THEN t.next_update_due_at END,
         CASE WHEN t.service_level_status = 'approved' THEN t.response_breached_at IS NOT NULL END
    FROM organisation.support_tickets t
   WHERE t.id = p_ticket AND t.tenant_id = security.current_tenant_id() AND organisation.support_sees_ticket(t.tenant_id, t.workspace_id, t.opened_by_user)
$$;
REVOKE ALL ON FUNCTION organisation.support_ticket_timers(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.support_ticket_timers(uuid) TO thyron_app;

-- The timers of a ticket opened now (or re-prioritised before its first response).
CREATE OR REPLACE FUNCTION organisation.support_response_due(p_level operations.edition_service_levels, p_priority text, p_from timestamptz) RETURNS timestamptz
LANGUAGE sql IMMUTABLE AS $$
  SELECT p_from + make_interval(mins => (p_level.response_minutes ->> p_priority)::integer)
$$;

CREATE OR REPLACE FUNCTION organisation.support_event(p_ticket organisation.support_tickets, p_kind text, p_body text, p_from text, p_to text,
                                                     p_actor_type text, p_actor uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  INSERT INTO organisation.support_ticket_events (tenant_id, ticket_id, kind, body, from_value, to_value, actor_type, actor_id)
  VALUES (p_ticket.tenant_id, p_ticket.id, p_kind, p_body, p_from, p_to, p_actor_type, p_actor)
$$;

CREATE OR REPLACE FUNCTION organisation.support_insert(p_tenant uuid, p_workspace uuid, p_subject text, p_description text, p_priority text, p_category text,
                                                      p_personal boolean, p_user uuid, p_operator uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE ed text; l operations.edition_service_levels; t organisation.support_tickets;
BEGIN
  IF p_priority IS NULL OR p_priority NOT IN ('sev1', 'sev2', 'sev3', 'sev4') THEN
    RAISE EXCEPTION 'priority is sev1 to sev4' USING ERRCODE = 'check_violation', HINT = 'support.priority_invalid';
  END IF;
  PERFORM set_config('thyron.support', 'on', true);
  SELECT x.edition INTO ed FROM organisation.tenants x WHERE x.id = p_tenant;
  IF ed IS NULL THEN
    PERFORM set_config('thyron.support', '', true);
    RAISE EXCEPTION 'no such customer' USING ERRCODE = 'no_data_found', HINT = 'global.not_found';
  END IF;
  l := operations.current_service_level(ed);
  INSERT INTO organisation.support_tickets (tenant_id, workspace_id, subject, description, priority, category, channel, opened_by_user, opened_by_operator,
                                            contains_personal_data, edition, service_level_id, service_level_status, response_due_at)
  VALUES (p_tenant, p_workspace, btrim(p_subject), btrim(p_description), p_priority, COALESCE(p_category, 'question'),
          CASE WHEN p_user IS NULL THEN 'staff' ELSE 'portal' END, p_user, p_operator, COALESCE(p_personal, false), ed, l.id, l.status,
          organisation.support_response_due(l, p_priority, now()))
  RETURNING * INTO t;
  PERFORM organisation.support_event(t, 'opened', NULL, NULL, p_priority, CASE WHEN p_user IS NULL THEN 'operator' ELSE 'user' END, COALESCE(p_user, p_operator));
  PERFORM set_config('thyron.support', '', true);
  PERFORM global.notify_operators('support.ticket_opened', CASE WHEN p_priority IN ('sev1', 'sev2') THEN 'critical' ELSE 'info' END, 'support_ticket', t.id,
    jsonb_build_object('tenant_id', p_tenant, 'priority', p_priority, 'number', t.number), ARRAY['platform_super_admin', 'platform_operator'], p_operator);
  RETURN t.id;
END
$$;

-- A person of the customer opens a ticket (in the workspace they work in, or tenant-wide).
CREATE OR REPLACE FUNCTION organisation.open_support_ticket(p_subject text, p_description text, p_priority text, p_category text, p_personal boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE tn uuid := security.current_tenant_id(); actor uuid := security.current_actor_id();
BEGIN
  IF tn IS NULL OR actor IS NULL OR NOT security.user_has_permission(tn, security.current_workspace_id(), actor, NULL) THEN
    RAISE EXCEPTION 'a person of the customer opens a ticket' USING ERRCODE = 'insufficient_privilege', HINT = 'support.not_permitted';
  END IF;
  RETURN organisation.support_insert(tn, CASE WHEN security.tenant_scope() THEN NULL ELSE security.current_workspace_id() END,
                                     p_subject, p_description, p_priority, p_category, p_personal, actor, NULL);
END
$$;

-- The customer writes on its ticket (a closed ticket is not reopened this way); a resolved ticket reopens.
CREATE OR REPLACE FUNCTION organisation.support_customer_message(p_ticket uuid, p_body text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t organisation.support_tickets; actor uuid := security.current_actor_id();
BEGIN
  SELECT * INTO t FROM organisation.support_tickets x WHERE x.id = p_ticket AND x.tenant_id = security.current_tenant_id() FOR UPDATE;
  IF t.id IS NULL OR NOT organisation.support_sees_ticket(t.tenant_id, t.workspace_id, t.opened_by_user) THEN
    RAISE EXCEPTION 'no such ticket' USING ERRCODE = 'no_data_found', HINT = 'support.not_found';
  END IF;
  IF t.status = 'closed' THEN RAISE EXCEPTION 'the ticket is closed' USING ERRCODE = 'check_violation', HINT = 'support.ticket_closed'; END IF;
  PERFORM set_config('thyron.support', 'on', true);
  PERFORM organisation.support_event(t, 'message', btrim(p_body), NULL, NULL, 'user', actor);
  IF t.status IN ('pending_customer', 'resolved') THEN
    UPDATE organisation.support_tickets SET status = 'open', resolved_at = NULL, updated_at = now() WHERE id = t.id;
    PERFORM organisation.support_event(t, 'status', NULL, t.status, 'open', 'user', actor);
  ELSE
    UPDATE organisation.support_tickets SET updated_at = now() WHERE id = t.id;
  END IF;
  PERFORM set_config('thyron.support', '', true);
END
$$;

-- The customer closes its ticket.
CREATE OR REPLACE FUNCTION organisation.support_customer_close(p_ticket uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t organisation.support_tickets;
BEGIN
  SELECT * INTO t FROM organisation.support_tickets x WHERE x.id = p_ticket AND x.tenant_id = security.current_tenant_id() FOR UPDATE;
  IF t.id IS NULL OR NOT organisation.support_sees_ticket(t.tenant_id, t.workspace_id, t.opened_by_user) THEN
    RAISE EXCEPTION 'no such ticket' USING ERRCODE = 'no_data_found', HINT = 'support.not_found';
  END IF;
  IF t.status = 'closed' THEN RETURN; END IF;
  PERFORM set_config('thyron.support', 'on', true);
  UPDATE organisation.support_tickets SET status = 'closed', resolved_at = COALESCE(resolved_at, now()), closed_at = now(), updated_at = now() WHERE id = t.id;
  PERFORM organisation.support_event(t, 'status', NULL, t.status, 'closed', 'user', security.current_actor_id());
  PERFORM set_config('thyron.support', '', true);
END
$$;

CREATE OR REPLACE FUNCTION organisation.support_require_staff() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT (global.actor_is_operator('platform_super_admin') OR global.actor_is_operator('platform_operator')) THEN
    RAISE EXCEPTION 'only THYRON platform staff work on support tickets' USING ERRCODE = 'insufficient_privilege', HINT = 'global.not_permitted';
  END IF;
  RETURN NULLIF(current_setting('app.actor_id', true), '')::uuid;
END
$$;

-- THYRON staff open a ticket on a customer's behalf (a phone call, an e-mail, a monitoring finding).
CREATE OR REPLACE FUNCTION organisation.staff_open_support_ticket(p_tenant uuid, p_subject text, p_description text, p_priority text, p_category text,
                                                                 p_personal boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := organisation.support_require_staff();
BEGIN
  RETURN organisation.support_insert(p_tenant, NULL, p_subject, p_description, p_priority, p_category, p_personal, NULL, actor);
END
$$;

-- A staff change: status, priority, assignment (NULL leaves a field as it is; p_unassign clears the assignee).
CREATE OR REPLACE FUNCTION organisation.staff_update_support_ticket(p_ticket uuid, p_status text, p_priority text, p_assign uuid, p_unassign boolean)
RETURNS organisation.support_tickets
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := organisation.support_require_staff(); t organisation.support_tickets; l operations.edition_service_levels; r organisation.support_tickets;
BEGIN
  PERFORM set_config('thyron.support', 'on', true);
  SELECT * INTO t FROM organisation.support_tickets x WHERE x.id = p_ticket FOR UPDATE;
  IF t.id IS NULL THEN
    PERFORM set_config('thyron.support', '', true);
    RAISE EXCEPTION 'no such ticket' USING ERRCODE = 'no_data_found', HINT = 'global.not_found';
  END IF;
  IF p_priority IS NOT NULL AND p_priority NOT IN ('sev1', 'sev2', 'sev3', 'sev4') THEN
    PERFORM set_config('thyron.support', '', true);
    RAISE EXCEPTION 'priority is sev1 to sev4' USING ERRCODE = 'check_violation', HINT = 'support.priority_invalid';
  END IF;
  IF p_assign IS NOT NULL AND NOT EXISTS (SELECT 1 FROM global.platform_operators o WHERE o.id = p_assign AND o.status = 'active' AND o.kind = 'human'
                                             AND o.role_code IN ('platform_super_admin', 'platform_operator')) THEN
    PERFORM set_config('thyron.support', '', true);
    RAISE EXCEPTION 'tickets are assigned to THYRON platform staff' USING ERRCODE = 'check_violation', HINT = 'support.assignee_invalid';
  END IF;
  IF p_status IS NOT NULL AND p_status <> t.status THEN
    UPDATE organisation.support_tickets SET status = p_status,
           resolved_at = CASE WHEN p_status IN ('resolved', 'closed') THEN COALESCE(resolved_at, now()) END,
           closed_at = CASE WHEN p_status = 'closed' THEN now() END, updated_at = now() WHERE id = t.id;
    PERFORM organisation.support_event(t, 'status', NULL, t.status, p_status, 'operator', actor);
  END IF;
  IF p_priority IS NOT NULL AND p_priority <> t.priority THEN
    l := operations.current_service_level(t.edition);
    UPDATE organisation.support_tickets SET priority = p_priority, updated_at = now(),
           -- Before the first response the timer follows the new priority, from when the ticket was opened.
           response_due_at = CASE WHEN first_response_at IS NULL THEN organisation.support_response_due(l, p_priority, created_at) ELSE response_due_at END
     WHERE id = t.id;
    PERFORM organisation.support_event(t, 'priority', NULL, t.priority, p_priority, 'operator', actor);
  END IF;
  IF (p_assign IS NOT NULL AND p_assign IS DISTINCT FROM t.assigned_to) OR (COALESCE(p_unassign, false) AND t.assigned_to IS NOT NULL) THEN
    UPDATE organisation.support_tickets SET assigned_to = CASE WHEN COALESCE(p_unassign, false) THEN NULL ELSE p_assign END, updated_at = now() WHERE id = t.id;
    PERFORM organisation.support_event(t, 'assignment', NULL, t.assigned_to::text, CASE WHEN COALESCE(p_unassign, false) THEN NULL ELSE p_assign::text END, 'operator', actor);
  END IF;
  SELECT * INTO r FROM organisation.support_tickets x WHERE x.id = t.id;
  PERFORM set_config('thyron.support', '', true);
  RETURN r;
END
$$;

-- A staff message: to the customer (the first one is the first response; it restarts the update timer) or an internal note.
CREATE OR REPLACE FUNCTION organisation.staff_support_message(p_ticket uuid, p_body text, p_internal boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := organisation.support_require_staff(); t organisation.support_tickets; l operations.edition_service_levels; upd integer;
BEGIN
  PERFORM set_config('thyron.support', 'on', true);
  SELECT * INTO t FROM organisation.support_tickets x WHERE x.id = p_ticket FOR UPDATE;
  IF t.id IS NULL THEN
    PERFORM set_config('thyron.support', '', true);
    RAISE EXCEPTION 'no such ticket' USING ERRCODE = 'no_data_found', HINT = 'global.not_found';
  END IF;
  IF COALESCE(p_internal, false) THEN
    INSERT INTO organisation.support_ticket_notes (tenant_id, ticket_id, body, operator_id) VALUES (t.tenant_id, t.id, btrim(p_body), actor);
  ELSE
    IF t.status = 'closed' THEN
      PERFORM set_config('thyron.support', '', true);
      RAISE EXCEPTION 'the ticket is closed' USING ERRCODE = 'check_violation', HINT = 'support.ticket_closed';
    END IF;
    PERFORM organisation.support_event(t, 'message', btrim(p_body), NULL, NULL, 'operator', actor);
    SELECT * INTO l FROM operations.edition_service_levels x WHERE x.id = t.service_level_id;
    upd := (l.update_minutes ->> t.priority)::integer;
    UPDATE organisation.support_tickets SET first_response_at = COALESCE(first_response_at, now()),
           status = CASE WHEN status = 'new' THEN 'open' ELSE status END,
           next_update_due_at = CASE WHEN upd IS NOT NULL AND status NOT IN ('resolved', 'pending_customer') THEN now() + make_interval(mins => upd) END,
           update_breached_at = NULL, updated_at = now()
     WHERE id = t.id;
    IF t.status = 'new' THEN PERFORM organisation.support_event(t, 'status', NULL, 'new', 'open', 'operator', actor); END IF;
  END IF;
  PERFORM set_config('thyron.support', '', true);
END
$$;

-- Escalation one level up (at most 3), by staff with a reason; the super administrators are notified.
CREATE OR REPLACE FUNCTION organisation.staff_escalate_support_ticket(p_ticket uuid, p_reason text) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := organisation.support_require_staff(); t organisation.support_tickets;
BEGIN
  IF p_reason IS NULL OR length(btrim(p_reason)) < 5 THEN
    RAISE EXCEPTION 'an escalation gives its reason' USING ERRCODE = 'check_violation', HINT = 'support.reason_required';
  END IF;
  PERFORM set_config('thyron.support', 'on', true);
  SELECT * INTO t FROM organisation.support_tickets x WHERE x.id = p_ticket FOR UPDATE;
  IF t.id IS NULL THEN
    PERFORM set_config('thyron.support', '', true);
    RAISE EXCEPTION 'no such ticket' USING ERRCODE = 'no_data_found', HINT = 'global.not_found';
  END IF;
  IF t.escalation_level >= 3 THEN
    PERFORM set_config('thyron.support', '', true);
    RAISE EXCEPTION 'the ticket is at the highest escalation level' USING ERRCODE = 'check_violation', HINT = 'support.escalation_max';
  END IF;
  UPDATE organisation.support_tickets SET escalation_level = escalation_level + 1, escalated_at = now(), updated_at = now() WHERE id = t.id;
  PERFORM organisation.support_event(t, 'escalation', NULL, t.escalation_level::text, (t.escalation_level + 1)::text, 'operator', actor);
  PERFORM set_config('thyron.support', '', true);
  PERFORM global.notify_operators('support.ticket_escalated', 'critical', 'support_ticket', t.id,
    jsonb_build_object('tenant_id', t.tenant_id, 'level', t.escalation_level + 1, 'number', t.number), ARRAY['platform_super_admin'], actor);
  RETURN t.escalation_level + 1;
END
$$;

-- Links a ticket to a status-page incident (or unlinks it, with NULL).
CREATE OR REPLACE FUNCTION organisation.staff_link_support_incident(p_ticket uuid, p_incident uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE actor uuid := organisation.support_require_staff(); t organisation.support_tickets;
BEGIN
  PERFORM set_config('thyron.support', 'on', true);
  PERFORM set_config('thyron.status', 'on', true);
  SELECT * INTO t FROM organisation.support_tickets x WHERE x.id = p_ticket FOR UPDATE;
  IF t.id IS NULL OR (p_incident IS NOT NULL AND NOT EXISTS (SELECT 1 FROM status.incidents i WHERE i.id = p_incident)) THEN
    PERFORM set_config('thyron.support', '', true);
    PERFORM set_config('thyron.status', '', true);
    RAISE EXCEPTION 'no such ticket or incident' USING ERRCODE = 'no_data_found', HINT = 'global.not_found';
  END IF;
  UPDATE organisation.support_tickets SET status_incident_id = p_incident, updated_at = now() WHERE id = t.id;
  PERFORM organisation.support_event(t, 'incident_link', NULL, t.status_incident_id::text, p_incident::text, 'operator', actor);
  PERFORM set_config('thyron.status', '', true);
  PERFORM set_config('thyron.support', '', true);
END
$$;

-- Who a ticket can be assigned to: active platform staff (names only; staff do not read the operator register itself).
CREATE OR REPLACE FUNCTION organisation.support_assignees() RETURNS TABLE (operator_id uuid, display_name text, role_code text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM organisation.support_require_staff();
  RETURN QUERY SELECT o.id, o.display_name, o.role_code FROM global.platform_operators o
                WHERE o.status = 'active' AND o.kind = 'human' AND o.role_code IN ('platform_super_admin', 'platform_operator') ORDER BY o.display_name, o.id;
END
$$;
REVOKE ALL ON FUNCTION organisation.support_assignees() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.support_assignees() TO thyron_platform_admin;

-- The worker's SLA check: each overdue first response or update is recorded once, escalates the ticket and notifies staff.
CREATE OR REPLACE FUNCTION organisation.check_support_sla() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE t organisation.support_tickets; out jsonb := '[]'; k text;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'the SLA check is the worker''s' USING ERRCODE = 'insufficient_privilege', HINT = 'support.not_permitted';
  END IF;
  PERFORM set_config('thyron.support', 'on', true);
  FOR t IN SELECT * FROM organisation.support_tickets x
            WHERE x.status NOT IN ('resolved', 'closed', 'pending_customer')
              AND ((x.first_response_at IS NULL AND x.response_breached_at IS NULL AND x.response_due_at <= now())
                OR (x.next_update_due_at IS NOT NULL AND x.update_breached_at IS NULL AND x.next_update_due_at <= now()))
            ORDER BY x.response_due_at FOR UPDATE SKIP LOCKED LOOP
    k := CASE WHEN t.first_response_at IS NULL THEN 'response_breach' ELSE 'update_breach' END;
    UPDATE organisation.support_tickets SET
           response_breached_at = CASE WHEN k = 'response_breach' THEN now() ELSE response_breached_at END,
           update_breached_at = CASE WHEN k = 'update_breach' THEN now() ELSE update_breached_at END,
           escalation_level = LEAST(3, escalation_level + 1), escalated_at = now(), updated_at = now()
     WHERE id = t.id;
    PERFORM organisation.support_event(t, k, NULL, t.escalation_level::text, LEAST(3, t.escalation_level + 1)::text, 'system', NULL);
    PERFORM global.notify_operators('support.sla_breached', 'critical', 'support_ticket', t.id,
      jsonb_build_object('tenant_id', t.tenant_id, 'priority', t.priority, 'number', t.number, 'timer', k), ARRAY['platform_super_admin', 'platform_operator'], NULL);
    out := out || jsonb_build_object('ticket_id', t.id, 'tenant_id', t.tenant_id, 'breach', k, 'priority', t.priority);
  END LOOP;
  PERFORM set_config('thyron.support', '', true);
  RETURN out;
END
$$;

-- Open tickets and timers, for the metrics (no customer named).
CREATE OR REPLACE FUNCTION organisation.support_health()
RETURNS TABLE (priority text, open bigint, response_overdue bigint, breached_30d bigint, responded_30d bigint, response_met_30d bigint)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT security.worker_session() THEN RAISE EXCEPTION 'worker only' USING ERRCODE = 'insufficient_privilege', HINT = 'support.not_permitted'; END IF;
  PERFORM set_config('thyron.support', 'on', true);
  RETURN QUERY
  SELECT p.p,
         count(t.id) FILTER (WHERE t.status NOT IN ('resolved', 'closed')),
         count(t.id) FILTER (WHERE t.status NOT IN ('resolved', 'closed') AND t.first_response_at IS NULL AND t.response_due_at <= now()),
         count(t.id) FILTER (WHERE t.response_breached_at > now() - interval '30 days'),
         count(t.id) FILTER (WHERE t.first_response_at > now() - interval '30 days'),
         count(t.id) FILTER (WHERE t.first_response_at > now() - interval '30 days' AND t.first_response_at <= t.response_due_at)
    FROM unnest(ARRAY['sev1', 'sev2', 'sev3', 'sev4']) p(p) LEFT JOIN organisation.support_tickets t ON t.priority = p.p
   GROUP BY p.p ORDER BY p.p;
  PERFORM set_config('thyron.support', '', true);
END
$$;

REVOKE ALL ON FUNCTION organisation.support_response_due(operations.edition_service_levels, text, timestamptz),
  organisation.support_event(organisation.support_tickets, text, text, text, text, text, uuid),
  organisation.support_insert(uuid, uuid, text, text, text, text, boolean, uuid, uuid),
  organisation.open_support_ticket(text, text, text, text, boolean), organisation.support_customer_message(uuid, text), organisation.support_customer_close(uuid),
  organisation.support_require_staff(), organisation.staff_open_support_ticket(uuid, text, text, text, text, boolean),
  organisation.staff_update_support_ticket(uuid, text, text, uuid, boolean), organisation.staff_support_message(uuid, text, boolean),
  organisation.staff_escalate_support_ticket(uuid, text), organisation.staff_link_support_incident(uuid, uuid),
  organisation.check_support_sla(), organisation.support_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION organisation.open_support_ticket(text, text, text, text, boolean), organisation.support_customer_message(uuid, text),
  organisation.support_customer_close(uuid) TO thyron_app;
GRANT EXECUTE ON FUNCTION organisation.staff_open_support_ticket(uuid, text, text, text, text, boolean),
  organisation.staff_update_support_ticket(uuid, text, text, uuid, boolean), organisation.staff_support_message(uuid, text, boolean),
  organisation.staff_escalate_support_ticket(uuid, text), organisation.staff_link_support_incident(uuid, uuid) TO thyron_platform_admin;
GRANT EXECUTE ON FUNCTION organisation.check_support_sla(), organisation.support_health() TO thyron_worker;

-- ======================================================================
-- 2. Monthly measured service-level reports
-- ======================================================================
-- One report per active customer for the month starting p_period (the first
-- of a month, before this month). Measured availability: the share of this
-- deployment's synthetic journeys that passed in the month; p_api_availability
-- adds the API's measured availability where the monitoring supplies it.
-- Re-running a month replaces its reports.
CREATE OR REPLACE FUNCTION operations.generate_service_level_reports(p_period date, p_api_availability numeric) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE n integer; runs integer; passed integer; ends date := (p_period + interval '1 month')::date;
BEGIN
  IF NOT security.worker_session() THEN
    RAISE EXCEPTION 'reports are generated by the worker' USING ERRCODE = 'insufficient_privilege', HINT = 'operations.not_permitted';
  END IF;
  IF p_period IS NULL OR extract(day FROM p_period) <> 1 OR ends > date_trunc('month', now())::date THEN
    RAISE EXCEPTION 'a report covers a whole past month' USING ERRCODE = 'check_violation', HINT = 'operations.period_invalid';
  END IF;
  PERFORM set_config('thyron.reliability', 'on', true);
  SELECT count(*) FILTER (WHERE r.result <> 'aborted'), count(*) FILTER (WHERE r.result = 'passed') INTO runs, passed
    FROM operations.reliability_runs r WHERE r.kind = 'synthetic' AND r.started_at >= p_period AND r.started_at < ends;
  PERFORM set_config('thyron.reliability', '', true);
  PERFORM set_config('thyron.service_levels', 'report', true);
  PERFORM set_config('thyron.support', 'on', true);
  PERFORM set_config('thyron.status', 'on', true);
  INSERT INTO commercial.service_level_reports AS s (tenant_id, period_start, edition, service_level_id, objective_status, availability_objective,
              measured_availability, measurement_basis, synthetic_runs, api_availability, tickets_opened, tickets_responded, tickets_response_met, status_incidents)
  SELECT t.id, p_period, t.edition, l.id, l.status, l.availability_objective,
         CASE WHEN runs > 0 THEN round(passed::numeric / runs, 6) END,
         CASE WHEN runs > 0 AND p_api_availability IS NOT NULL THEN 'synthetic_and_api' WHEN runs > 0 THEN 'synthetic_journeys' ELSE 'none' END,
         runs, p_api_availability,
         (SELECT count(*) FROM organisation.support_tickets k WHERE k.tenant_id = t.id AND k.created_at >= p_period AND k.created_at < ends),
         (SELECT count(*) FROM organisation.support_tickets k WHERE k.tenant_id = t.id AND k.first_response_at >= p_period AND k.first_response_at < ends),
         (SELECT count(*) FROM organisation.support_tickets k WHERE k.tenant_id = t.id AND k.first_response_at >= p_period AND k.first_response_at < ends
                                                               AND k.first_response_at <= k.response_due_at),
         (SELECT count(*) FROM status.incidents i WHERE i.published_at IS NOT NULL AND i.impact <> 'maintenance'
                                                    AND i.started_at < ends AND COALESCE(i.resolved_at, now()) >= p_period)
    FROM organisation.tenants t CROSS JOIN LATERAL operations.current_service_level(t.edition) l
   WHERE t.status IN ('active', 'suspended')
  ON CONFLICT (tenant_id, period_start) DO UPDATE SET edition = EXCLUDED.edition, service_level_id = EXCLUDED.service_level_id,
     objective_status = EXCLUDED.objective_status, availability_objective = EXCLUDED.availability_objective,
     measured_availability = EXCLUDED.measured_availability, measurement_basis = EXCLUDED.measurement_basis, synthetic_runs = EXCLUDED.synthetic_runs,
     api_availability = EXCLUDED.api_availability, tickets_opened = EXCLUDED.tickets_opened, tickets_responded = EXCLUDED.tickets_responded,
     tickets_response_met = EXCLUDED.tickets_response_met, status_incidents = EXCLUDED.status_incidents, generated_at = now();
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('thyron.status', '', true);
  PERFORM set_config('thyron.support', '', true);
  PERFORM set_config('thyron.service_levels', '', true);
  RETURN n;
END
$$;
REVOKE ALL ON FUNCTION operations.generate_service_level_reports(date, numeric) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION operations.generate_service_level_reports(date, numeric) TO thyron_worker;

RESET ROLE;
-- The staff notes are THYRON's working notes, not the customer's data: left out of its export (and deleted with the customer).
ALTER TABLE compliance.export_exclusions DISABLE TRIGGER USER;
INSERT INTO compliance.export_exclusions (table_name, column_name, reason) VALUES
  ('organisation.support_ticket_notes', NULL, 'THYRON support staff''s internal working notes on a ticket; the ticket and every message the customer can read are exported');
ALTER TABLE compliance.export_exclusions ENABLE TRIGGER USER;
