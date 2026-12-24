-- Acceptance (migration 0068; M22 workstream D, D-45): support tickets.
-- Row-level security (who opened a ticket sees it; tenant owners see every
-- ticket of the customer; client administrators those of their workspace;
-- another customer nothing; staff notes never), SLA timers from the
-- customer's edition (placeholders hidden from the customer, an approved
-- level shown), priority changes before the first response, the first
-- response and the update timer, breaches recorded once with automatic
-- escalation and staff notified, manual escalation, links to status-page
-- incidents, the append-only history, and the monthly measured report.
BEGIN;
INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
  ('11111111-0000-0000-0000-000000005401', 'idp|own54', 'owner54@a.test', 'Owner 54'),
  ('11111111-0000-0000-0000-000000005402', 'idp|an54', 'an54@a.test', 'Analyst 54'),
  ('11111111-0000-0000-0000-000000005403', 'idp|cr54', 'cr54@a.test', 'Creator 54'),
  ('11111111-0000-0000-0000-000000005404', 'idp|ca54', 'ca54@a.test', 'Client admin 54'),
  ('22222222-0000-0000-0000-000000005401', 'idp|ownb54', 'ownerb54@b.test', 'Owner B 54');
INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000005401', NULL, 'tenant_owner'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000005402', 'a0000000-0000-0000-0000-00000000a002', 'analyst'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000005403', 'a0000000-0000-0000-0000-00000000a002', 'content_creator'),
  ('a0000000-0000-0000-0000-000000000000', '11111111-0000-0000-0000-000000005404', 'a0000000-0000-0000-0000-00000000a002', 'client_admin'),
  ('b0000000-0000-0000-0000-000000000000', '22222222-0000-0000-0000-000000005401', NULL, 'tenant_owner');
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000005401', 'staff|sa54a', 'Super Admin A 54', 'human', 'platform_super_admin', 'active'),
  ('99999999-0000-0000-0000-000000005402', 'staff|op54', 'Operator 54', 'human', 'platform_operator', 'active'),
  ('99999999-0000-0000-0000-000000005403', 'staff|cm54', 'Commercial 54', 'human', 'commercial_admin', 'active');

-- ================================================================ 1. opening, and who sees what
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000005402');
SELECT test.fails($$SELECT organisation.open_support_ticket('Hi', 'too short', 'sev2', 'question', false)$$, '23514', 'a ticket says what is wrong');
SELECT test.fails($$SELECT organisation.open_support_ticket('Dashboard down', 'The dashboard does not load since this morning.', 'urgent', 'outage', false)$$,
  '23514', 'priority is sev1 to sev4');
SELECT set_config('test.t1', organisation.open_support_ticket('Dashboard does not load', 'The dashboard does not load since this morning for our team.',
  'sev2', 'outage', false)::text, true);
SELECT test.ok((SELECT status = 'new' AND priority = 'sev2' AND edition = 'national' AND service_level_status = 'placeholder' AND channel = 'portal'
                  FROM organisation.support_tickets WHERE id = current_setting('test.t1')::uuid), 'an analyst opens a ticket in the portal');
SELECT test.fails($$SELECT response_due_at FROM organisation.support_tickets$$, '42501', 'the customer cannot read THYRON''s timers directly');
SELECT test.ok((SELECT response_due_at IS NULL AND response_breached IS NULL FROM organisation.support_ticket_timers(current_setting('test.t1')::uuid)),
  'and sees no due time while the service level is a placeholder');
SELECT test.ok((SELECT count(*) FROM organisation.support_ticket_events WHERE ticket_id = current_setting('test.t1')::uuid AND kind = 'opened') = 1,
  'the opening is in the history');
SELECT test.fails($$UPDATE organisation.support_tickets SET priority = 'sev1'$$, '42501', 'the customer changes a ticket only through the functions');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000005403');
SELECT test.ok((SELECT count(*) FROM organisation.support_tickets) = 0, 'a colleague in the same workspace does not see it');
SELECT test.fails($$SELECT organisation.support_customer_message(current_setting('test.t1')::uuid, 'Me too')$$, 'P0002', 'nor write on it');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000005404');
SELECT test.ok((SELECT count(*) FROM organisation.support_tickets) = 1, 'the workspace''s client administrator sees it');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000005401', 'tenant');
SELECT test.ok((SELECT count(*) FROM organisation.support_tickets) = 1, 'the tenant owner sees every ticket of the customer');
SELECT set_config('test.t2', organisation.open_support_ticket('Question on exports', 'How long do portability exports take to be delivered?', 'sev4',
  'question', true)::text, true);
SELECT test.ok((SELECT workspace_id IS NULL AND contains_personal_data FROM organisation.support_tickets WHERE id = current_setting('test.t2')::uuid),
  'a tenant-wide ticket, flagged as holding personal data');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000005401', 'tenant');
SELECT test.ok((SELECT count(*) FROM organisation.support_tickets) = 0 AND (SELECT count(*) FROM organisation.support_ticket_events) = 0,
  'another customer sees none of them, nor their history');
SELECT test.fails($$SELECT organisation.support_customer_message(current_setting('test.t1')::uuid, 'Hello')$$, 'P0002', 'nor writes on them');
RESET ROLE;

-- ================================================================ 2. SLA timers and staff work
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005402', true);
SELECT test.ok((SELECT response_due_at = created_at + interval '30 minutes' FROM organisation.support_tickets WHERE id = current_setting('test.t1')::uuid),
  'the national edition''s placeholder gives a sev2 response 30 minutes after opening');
SELECT test.ok((SELECT count(*) FROM global.staff_notifications WHERE kind = 'support.ticket_opened' AND operator_id = '99999999-0000-0000-0000-000000005402') = 2,
  'platform staff are notified of new tickets');
SELECT test.fails($$SELECT organisation.staff_update_support_ticket(current_setting('test.t1')::uuid, NULL, NULL, '99999999-0000-0000-0000-000000005403', false)$$,
  '23514', 'tickets are assigned to platform staff only [support.assignee_invalid]');
SELECT test.ok((SELECT assigned_to = '99999999-0000-0000-0000-000000005402' AND priority = 'sev1' AND response_due_at = created_at + interval '15 minutes'
                  FROM organisation.staff_update_support_ticket(current_setting('test.t1')::uuid, NULL, 'sev1', '99999999-0000-0000-0000-000000005402', false)),
  'raising the priority before the first response shortens the timer from the opening');
SELECT organisation.staff_support_message(current_setting('test.t1')::uuid, 'Our database replica was behind; we suspect a stuck query.', true);
SELECT test.ok((SELECT first_response_at IS NULL FROM organisation.support_tickets WHERE id = current_setting('test.t1')::uuid),
  'an internal note is not a response');
-- The response is late: move the clock of the ticket back (as the superuser) and run the check.
RESET ROLE;
UPDATE organisation.support_tickets SET created_at = created_at - interval '1 hour', response_due_at = response_due_at - interval '1 hour'
 WHERE id = current_setting('test.t1')::uuid;
SET LOCAL ROLE thyron_worker;
SELECT set_config('app.tenant_id', '', true), set_config('app.actor_id', '', true);
SELECT test.ok(jsonb_array_length(organisation.check_support_sla()) = 1, 'the SLA check finds the overdue first response');
SELECT test.ok(jsonb_array_length(organisation.check_support_sla()) = 0, 'and records it once');
SELECT test.ok((SELECT open = 1 AND response_overdue = 1 FROM organisation.support_health() WHERE priority = 'sev1'), 'the health for the metrics counts it');
RESET ROLE;
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005402', true);
SELECT test.ok((SELECT escalation_level = 1 AND response_breached_at IS NOT NULL FROM organisation.support_tickets WHERE id = current_setting('test.t1')::uuid),
  'a breach escalates the ticket');
SELECT test.ok((SELECT count(*) FROM global.staff_notifications WHERE kind = 'support.sla_breached') = 1, 'and notifies the staff');
SELECT organisation.staff_support_message(current_setting('test.t1')::uuid, 'We are restarting the replica; next update within 15 minutes.', false);
SELECT test.ok((SELECT status = 'open' AND first_response_at IS NOT NULL AND next_update_due_at BETWEEN now() + interval '14 minutes' AND now() + interval '16 minutes'
                  FROM organisation.support_tickets WHERE id = current_setting('test.t1')::uuid),
  'the first response opens the ticket and starts the sev1 update timer');
SELECT test.fails($$SELECT organisation.staff_escalate_support_ticket(current_setting('test.t1')::uuid, '')$$, '23514', 'an escalation gives its reason');
SELECT test.ok(organisation.staff_escalate_support_ticket(current_setting('test.t1')::uuid, 'Customer reports a national briefing at risk') = 2,
  'staff escalate a ticket');
SELECT set_config('test.inc', status.open_incident('major', 'identified', '{web_application}', '{"en": "Dashboards slow"}', '{"en": "A replica is behind."}', true)::text, true);
SELECT organisation.staff_link_support_incident(current_setting('test.t1')::uuid, current_setting('test.inc')::uuid);
SELECT test.ok((SELECT status_incident_id = current_setting('test.inc')::uuid FROM organisation.support_tickets WHERE id = current_setting('test.t1')::uuid),
  'the ticket is linked to the status-page incident');
SELECT test.ok((SELECT count(*) FROM organisation.support_tickets WHERE status NOT IN ('resolved', 'closed')) = 2, 'staff see every customer''s open tickets');
SELECT test.fails($$UPDATE organisation.support_ticket_events SET body = 'nothing'$$, '42501', 'the history is never edited');
RESET ROLE;
SET LOCAL ROLE thyron_commercial_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005403', true);
SELECT test.fails($$SELECT * FROM organisation.support_tickets$$, '42501', 'commercial administrators do not read tickets');
RESET ROLE;

-- The customer sees the messages and changes, never the internal note.
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002', '11111111-0000-0000-0000-000000005402');
SELECT test.ok((SELECT count(*) FROM organisation.support_ticket_events WHERE ticket_id = current_setting('test.t1')::uuid AND kind = 'message') = 1
                 AND (SELECT count(*) FROM organisation.support_ticket_events WHERE kind IN ('escalation', 'incident_link')) = 2,
  'the customer reads the response, the escalation and the incident link');
SELECT test.fails($$SELECT * FROM organisation.support_ticket_notes$$, '42501', 'never the staff''s internal notes');
SELECT organisation.support_customer_message(current_setting('test.t1')::uuid, 'Thanks, it works again for us.');
SELECT organisation.support_customer_close(current_setting('test.t1')::uuid);
SELECT test.ok((SELECT status = 'closed' AND closed_at IS NOT NULL FROM organisation.support_tickets WHERE id = current_setting('test.t1')::uuid),
  'the customer closes the ticket');
SELECT test.fails($$SELECT organisation.support_customer_message(current_setting('test.t1')::uuid, 'One more thing')$$, '23514', 'a closed ticket takes no more messages');
RESET ROLE;

-- ================================================================ 3. an approved level is shown; the monthly report
INSERT INTO global.platform_operators (id, external_identity_id, display_name, kind, role_code, status) VALUES
  ('99999999-0000-0000-0000-000000005404', 'staff|sa54b', 'Super Admin B 54', 'human', 'platform_super_admin', 'active');
SET LOCAL ROLE thyron_platform_admin;
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005401', true);
SELECT set_config('test.sl', operations.propose_service_level('enterprise', 0.999, '{"sev1": 30, "sev2": 120, "sev3": 480, "sev4": 2880}', '{"sev1": 30}',
  'extended_hours', NULL, 'owner approved the enterprise level')::text, true);
SELECT set_config('app.actor_id', '99999999-0000-0000-0000-000000005404', true);
SELECT operations.decide_service_level(current_setting('test.sl')::uuid, true, 'confirmed');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000005401', 'tenant');
SELECT set_config('test.t3', organisation.open_support_ticket('Cannot invite a colleague', 'The invitation e-mail never arrives for our new colleague.',
  'sev3', 'access', false)::text, true);
SELECT test.ok((SELECT service_level_status = 'approved' FROM organisation.support_tickets WHERE id = current_setting('test.t3')::uuid)
                 AND (SELECT response_due_at IS NOT NULL AND NOT response_breached FROM organisation.support_ticket_timers(current_setting('test.t3')::uuid)),
  'under an approved level the customer sees the due time');
RESET ROLE;

-- Last month's report (ticket and journey timestamps moved into it as the superuser).
UPDATE organisation.support_tickets SET created_at = date_trunc('month', now()) - interval '10 days',
       response_due_at = date_trunc('month', now()) - interval '10 days' + interval '2 hours',
       first_response_at = date_trunc('month', now()) - interval '10 days' + interval '1 hour'
 WHERE id = current_setting('test.t3')::uuid;
INSERT INTO operations.reliability_runs (kind, check_name, environment, result, started_at, finished_at, source, recorded_at)
SELECT 'synthetic', 'dashboard', 'production', CASE WHEN g <= 3 THEN 'failed' ELSE 'passed' END,
       date_trunc('month', now()) - interval '20 days' + g * interval '1 minute', date_trunc('month', now()) - interval '20 days' + g * interval '1 minute' + interval '5 seconds',
       'synthetic', date_trunc('month', now()) - interval '20 days' + g * interval '1 minute' + interval '6 seconds'
  FROM generate_series(1, 1000) g;
SET LOCAL ROLE thyron_worker;
SELECT set_config('app.tenant_id', '', true), set_config('app.actor_id', '', true);
SELECT test.fails($$SELECT operations.generate_service_level_reports(date_trunc('month', now())::date, NULL)$$, '23514', 'a report covers a whole past month');
SELECT test.ok(operations.generate_service_level_reports((date_trunc('month', now()) - interval '1 month')::date, 0.99971) = 2,
  'last month''s report is generated for each active customer');
SELECT test.ok(operations.generate_service_level_reports((date_trunc('month', now()) - interval '1 month')::date, 0.99971) = 2, 'and regenerated in place');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'b0000000-0000-0000-0000-000000000000', NULL, '22222222-0000-0000-0000-000000005401', 'tenant');
SELECT test.ok((SELECT measured_availability = 0.997 AND measurement_basis = 'synthetic_and_api' AND api_availability = 0.99971 AND published_objective = 0.999
                   AND tickets_opened = 1 AND tickets_responded = 1 AND tickets_response_met = 1 FROM commercial.service_level_reports),
  'the customer reads its measured month against the approved objective');
RESET ROLE;
SELECT test.as_actor('thyron_app', 'a0000000-0000-0000-0000-000000000000', NULL, '11111111-0000-0000-0000-000000005401', 'tenant');
SELECT test.ok((SELECT count(*) = 1 AND bool_and(published_objective IS NULL AND objective_status = 'placeholder') FROM commercial.service_level_reports),
  'a placeholder objective is never published to the customer');
SELECT test.fails($$SELECT availability_objective FROM commercial.service_level_reports$$, '42501', 'nor readable');
RESET ROLE;
ROLLBACK;
