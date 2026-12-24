# M22 workstream D: reliability and operations (migrations 0066-0068).
# Executed by generate_openapi.py in its own namespace (op, q, S, paths, T, E, NUL, RO, ref, obj, ERR),
# like openapi_m21_integrations.py. Edit here, then regenerate.
M22 = 'M22-D (migrations 0066-0068; specifications 20 and 23)'
PLATFORM = ['platform_super_admin', 'platform_operator']
SUPER = ['platform_super_admin']
STATUS_LANGS = ('en', 'fr', 'ar')
COMPONENT = E('web_application', 'api', 'alerts', 'incidents', 'cases', 'publishing', 'website')
PRIORITY = E('sev1', 'sev2', 'sev3', 'sev4')
TICKET_STATUS = E('new', 'open', 'pending_customer', 'resolved', 'closed')
CATEGORY = E('outage', 'defect', 'question', 'access', 'data_request', 'security')
EDITION = E('institutional', 'enterprise', 'agency', 'national', 'sovereign')
LOCALISED = {'type': 'object', 'minProperties': 1, 'additionalProperties': False,
             'properties': {l: T('text', minLength=1, maxLength=4000) for l in STATUS_LANGS},
             'description': 'The text in one or more of the status page\'s languages (en, fr, ar); there is no default language.'}
MINUTES = T('int', minimum=1, maximum=100000)
SEVERITY_MINUTES = obj({s: MINUTES for s in ('sev1', 'sev2', 'sev3', 'sev4')}, desc='Minutes per ticket priority')
REASON = T('text', minLength=5, maxLength=500)
JSONOBJ = {'type': 'object', 'additionalProperties': True}
ITEMS = lambda s: {'type': 'array', 'items': s}

# ------------------------------------------------ reliability runs and service levels (staff)
S['ReliabilityCheck'] = obj({'kind': E('restore_test', 'chaos', 'synthetic', 'canary'), 'check_name': T('text'), 'environment': E('development', 'staging', 'production'),
    'last_result': E('passed', 'failed', 'aborted'), 'last_finished_at': T('ts'), 'last_success_at': NUL(T('ts')), 'last_measurements': JSONOBJ,
    'runs_30d': T('int'), 'passed_30d': T('int')}, ['kind', 'check_name', 'environment', 'last_result', 'last_finished_at', 'runs_30d', 'passed_30d'],
    'The latest result of one recorded check: a restore test, chaos experiment, synthetic journey or canary analysis.')
S['ReliabilityRun'] = obj({'id': RO(T('uuid')), 'kind': E('restore_test', 'chaos', 'synthetic', 'canary'), 'check_name': T('text'),
    'environment': E('development', 'staging', 'production'), 'deployment_code': NUL(T('text')), 'result': E('passed', 'failed', 'aborted'),
    'started_at': T('ts'), 'finished_at': T('ts'), 'duration_ms': T('int'), 'measurements': JSONOBJ, 'detail': NUL(T('text')), 'source': T('text'),
    'release': NUL(T('text')), 'recorded_at': RO(T('ts'))}, ['id', 'kind', 'check_name', 'environment', 'result', 'started_at', 'finished_at', 'source'],
    'One recorded run. Append-only. Measurements are numbers under short names (seconds, counts, ratios), never a person or content.')
S['EditionServiceLevel'] = obj({'id': RO(T('uuid')), 'edition': EDITION, 'version': T('int'), 'availability_objective': T('num'),
    'response_minutes': SEVERITY_MINUTES, 'update_minutes': JSONOBJ, 'support_coverage': E('business_hours', 'extended_hours', '24x7'),
    'status': E('placeholder', 'proposed', 'approved', 'superseded', 'withdrawn'), 'note': NUL(T('text')), 'proposed_by': NUL(T('uuid')), 'proposed_at': T('ts'),
    'reason': NUL(T('text')), 'approved_by': NUL(T('uuid')), 'approved_at': NUL(T('ts'))}, ['id', 'edition', 'version', 'availability_objective', 'status'],
    'A version of an edition\'s service level. Placeholders (specification 20) run THYRON\'s internal timers and are never shown to customers.')
S['EditionServiceLevelProposal'] = obj({'edition': EDITION, 'availability_objective': T('num', exclusiveMinimum=0.9, exclusiveMaximum=1),
    'response_minutes': dict(SEVERITY_MINUTES, required=['sev1', 'sev2', 'sev3', 'sev4']),
    'update_minutes': SEVERITY_MINUTES, 'support_coverage': E('business_hours', 'extended_hours', '24x7'), 'note': T('text', maxLength=1000), 'reason': REASON},
    ['edition', 'availability_objective', 'response_minutes', 'support_coverage', 'reason'])
S['EditionServiceLevelDecision'] = obj({'approve': T('bool'), 'reason': REASON}, ['approve', 'reason'])
S['ServiceLevelReportStaff'] = obj({'id': RO(T('uuid')), 'tenant_id': T('uuid'), 'tenant_name': T('text'), 'period_start': T('date'), 'edition': EDITION,
    'service_level_id': NUL(T('uuid')), 'objective_status': E('placeholder', 'approved'), 'availability_objective': NUL(T('num')), 'published_objective': NUL(T('num')),
    'measured_availability': NUL(T('num')), 'measurement_basis': E('synthetic_journeys', 'synthetic_and_api', 'none'), 'synthetic_runs': T('int'),
    'api_availability': NUL(T('num')), 'tickets_opened': T('int'), 'tickets_responded': T('int'), 'tickets_response_met': T('int'), 'status_incidents': T('int'),
    'generated_at': T('ts')}, ['id', 'tenant_id', 'period_start', 'edition', 'objective_status', 'measurement_basis'])
S['ServiceLevelReport'] = obj({'id': RO(T('uuid')), 'period_start': T('date'), 'edition': EDITION, 'objective_status': E('placeholder', 'approved'),
    'published_objective': NUL(T('num', description='Only once the owner approved the edition\'s level; null for a placeholder')),
    'measured_availability': NUL(T('num')), 'measurement_basis': E('synthetic_journeys', 'synthetic_and_api', 'none'), 'synthetic_runs': T('int'),
    'api_availability': NUL(T('num')), 'tickets_opened': T('int'), 'tickets_responded': T('int'), 'tickets_response_met': T('int'), 'status_incidents': T('int'),
    'generated_at': T('ts')}, ['id', 'period_start', 'edition', 'objective_status', 'measurement_basis'],
    'A past month\'s measured service level for the customer.')

op('get', '/global/reliability/summary', 'getReliabilitySummary', 'Latest result of every reliability check', 'Global', PLATFORM, resp='ReliabilityCheck', arr=True,
   ws=False, staff=True, source=M22, desc='Restore tests, chaos experiments, synthetic journeys and canary analyses: the latest result of each, with 30-day counts.')
op('get', '/global/reliability/runs', 'listReliabilityRuns', 'Recorded reliability runs', 'Global', PLATFORM, resp='ReliabilityRun', lst=True, ws=False, staff=True, source=M22,
   query=[q('kind', E('restore_test', 'chaos', 'synthetic', 'canary'), 'Only this kind'), q('check', T('text', pattern='^[a-z][a-z_]{1,40}$'), 'Only this check'),
          q('result', E('passed', 'failed', 'aborted'), 'Only this result')], desc='Newest first.')
op('get', '/global/service-levels', 'listEditionServiceLevels', 'Service levels per edition, every version', 'Global', PLATFORM, resp='EditionServiceLevel', arr=True,
   ws=False, staff=True, source=M22)
op('post', '/global/service-levels', 'proposeEditionServiceLevel', 'Propose an edition\'s service level', 'Global', SUPER, body='EditionServiceLevelProposal',
   resp='EditionServiceLevel', status='201', ws=False, staff=True, source=M22,
   desc='One open proposal per edition (`409 request.conflict`). Another super administrator approves it (two-person rule, D-45).')
op('post', '/global/service-levels/{levelId}/decision', 'decideEditionServiceLevel', 'Approve or withdraw a proposed service level', 'Global', SUPER,
   body='EditionServiceLevelDecision', resp='EditionServiceLevel', ws=False, staff=True, source=M22,
   desc='Never by who proposed it (`403 global.two_person_rule`). Approval supersedes the edition\'s previous level; customers then see its objective and due times.')
op('get', '/global/service-level-reports', 'listServiceLevelReportsStaff', 'Monthly service-level reports of every customer', 'Global', PLATFORM,
   resp='ServiceLevelReportStaff', lst=True, ws=False, staff=True, source=M22,
   query=[q('tenant_id', T('uuid'), 'Only this customer'), q('period', T('text', pattern='^[0-9]{4}-(0[1-9]|1[0-2])$'), 'Only this month (YYYY-MM)')])
op('get', '/support/service-level-reports', 'listServiceLevelReports', 'My monthly service-level reports', 'Support', ['client_admin', 'contract_manager', 'tenant_owner'],
   resp='ServiceLevelReport', lst=True, ws=False, source=M22, desc='Newest first. The objective appears once the owner approved the edition\'s level.')

# ------------------------------------------------ status page
S['StatusComponent'] = obj({'code': COMPONENT, 'display_order': T('int'), 'journeys': T('texts'),
    'automated_status': E('operational', 'degraded', 'outage', 'unknown'), 'automated_at': NUL(T('ts')),
    'override_status': NUL(E('operational', 'degraded', 'outage', 'maintenance')), 'override_reason': NUL(T('text')), 'override_at': NUL(T('ts'))},
    ['code', 'automated_status'], 'A component of the status page: its health from the synthetic journeys, and a staff override.')
S['StatusComponentOverride'] = obj({'status': NUL(E('operational', 'degraded', 'outage', 'maintenance')), 'reason': REASON}, ['status', 'reason'])
S['StatusIncident'] = obj({'id': RO(T('uuid')), 'reference': T('text', example='THY-00012'), 'impact': E('none', 'minor', 'major', 'critical', 'maintenance'),
    'status': E('investigating', 'identified', 'monitoring', 'resolved', 'scheduled', 'in_progress', 'completed'), 'components': ITEMS(COMPONENT),
    'title': LOCALISED, 'started_at': T('ts'), 'resolved_at': NUL(T('ts')), 'published_at': NUL(T('ts', description='Null while a draft')),
    'created_by': T('uuid'), 'created_at': RO(T('ts')), 'updated_at': RO(T('ts')),
    'updates': ITEMS(obj({'id': T('uuid'), 'status': T('text'), 'message': LOCALISED, 'created_by': T('uuid'), 'created_at': T('ts')}, ['id', 'status', 'message'])),
    'tickets': ITEMS(obj({'id': T('uuid'), 'reference': T('text'), 'tenant_id': T('uuid'), 'priority': PRIORITY, 'status': TICKET_STATUS}, ['id', 'reference']))},
    ['id', 'reference', 'impact', 'status', 'components', 'title'])
S['StatusIncidentCreate'] = obj({'impact': E('none', 'minor', 'major', 'critical', 'maintenance'),
    'status': E('investigating', 'identified', 'monitoring', 'resolved', 'scheduled', 'in_progress', 'completed'),
    'components': dict(ITEMS(COMPONENT), minItems=1, maxItems=20), 'title': LOCALISED, 'message': LOCALISED, 'publish': T('bool', default=False)},
    ['impact', 'status', 'components', 'title', 'message'])
S['StatusIncidentUpdate'] = obj({'status': E('investigating', 'identified', 'monitoring', 'resolved', 'scheduled', 'in_progress', 'completed'), 'message': LOCALISED},
    ['status', 'message'])
S['StatusSubscriberCounts'] = obj({'confirmed': T('int'), 'pending': T('int'), 'emails_pending': T('int'), 'emails_failed_24h': T('int')},
    ['confirmed', 'pending', 'emails_pending', 'emails_failed_24h'], 'How many people subscribe; never who.')
S['StatusFeed'] = obj({'generated_at': T('ts'), 'components': ITEMS(JSONOBJ), 'incidents': ITEMS(JSONOBJ)}, ['generated_at', 'components', 'incidents'],
    'The status page\'s content: every component\'s status and the published incidents of the last 90 days with their updates.')
S['StatusSubscription'] = obj({'email': T('text', format='email', maxLength=254), 'language': E(*STATUS_LANGS),
    'components': NUL(dict(ITEMS(COMPONENT), minItems=1, maxItems=20, description='Only these components; null or absent: all'))}, ['email', 'language'])
S['StatusSubscriptionLink'] = obj({'token': T('text', pattern='^[A-Za-z0-9_-]{43}$', description='The secret from the e-mailed link')}, ['token'])
S['StatusSubscriptionResult'] = obj({'status': E('confirmation_sent', 'confirmed', 'unsubscribed')}, ['status'])

op('get', '/global/status/components', 'listStatusComponents', 'Status-page components and their health', 'Status', PLATFORM, resp='StatusComponent', arr=True,
   ws=False, staff=True, source=M22)
op('put', '/global/status/components/{componentCode}/override', 'overrideStatusComponent', 'Set or clear a component\'s status by hand', 'Status', PLATFORM,
   body='StatusComponentOverride', resp='StatusComponent', ws=False, staff=True, source=M22, desc='`status: null` returns the component to its automated health.')
op('get', '/global/status/incidents', 'listStatusIncidents', 'Status-page incidents', 'Status', PLATFORM, resp='StatusIncident', lst=True, ws=False, staff=True, source=M22,
   query=[q('state', E('draft', 'open', 'ended'), 'Drafts, published and open, or ended')])
op('post', '/global/status/incidents', 'openStatusIncident', 'Open a status-page incident or maintenance', 'Status', PLATFORM, body='StatusIncidentCreate',
   resp='StatusIncident', status='201', ws=False, staff=True, source=M22,
   desc='A draft unless `publish`. Publishing e-mails the first update to confirmed subscribers of its components.')
op('get', '/global/status/incidents/{incidentId}', 'getStatusIncident', 'A status-page incident with its updates and linked tickets', 'Status', PLATFORM,
   resp='StatusIncident', ws=False, staff=True, source=M22)
op('post', '/global/status/incidents/{incidentId}/updates', 'postStatusIncidentUpdate', 'Post an update', 'Status', PLATFORM, body='StatusIncidentUpdate',
   resp='StatusIncident', status='201', ws=False, staff=True, source=M22, desc='Updates are never edited or deleted. A resolving status ends the incident.')
op('post', '/global/status/incidents/{incidentId}/publication', 'publishStatusIncident', 'Publish a draft incident', 'Status', PLATFORM, resp='StatusIncident',
   ws=False, staff=True, source=M22)
op('get', '/global/status/subscribers', 'getStatusSubscriberCounts', 'How many people subscribe', 'Status', PLATFORM, resp='StatusSubscriberCounts', ws=False, staff=True,
   source=M22)
op('get', '/global/status/feed', 'previewStatusFeed', 'Preview the status page', 'Status', PLATFORM, resp='StatusFeed', ws=False, staff=True, source=M22)
PUBLIC_STATUS = ('Public (no sign-in): the status page. Off unless the deployment sets `STATUS_PAGE_ENABLED` (where the page is hosted is the owner\'s decision, '
                 'D-45); until then `404 status.not_enabled`. ')
op('get', '/status/feed', 'getStatusFeed', 'The status page\'s content', 'Status', ['public_status'], resp='StatusFeed', ws=False, source=M22,
   errors=('404', '429'), desc=PUBLIC_STATUS)
op('post', '/status/subscriptions', 'subscribeToStatus', 'Subscribe to status updates by e-mail', 'Status', ['public_status'], body='StatusSubscription',
   resp='StatusSubscriptionResult', status='202', ws=False, source=M22, errors=('400', '404', '429'),
   desc=PUBLIC_STATUS + 'Double opt-in: a confirmation link is e-mailed. The answer is the same whether the address was new, already subscribed or tried too often, '
        'so it reveals nothing about anyone. Unconfirmed subscriptions are deleted after 7 days, ended ones 30 days after.')
op('post', '/status/subscriptions/confirmation', 'confirmStatusSubscription', 'Confirm a subscription', 'Status', ['public_status'], body='StatusSubscriptionLink',
   resp='StatusSubscriptionResult', ws=False, source=M22, errors=('400', '404', '429'), desc=PUBLIC_STATUS + '`404 status.link_invalid` for an unknown or expired link.')
op('post', '/status/subscriptions/cancellation', 'cancelStatusSubscription', 'Unsubscribe', 'Status', ['public_status'], body='StatusSubscriptionLink',
   resp='StatusSubscriptionResult', ws=False, source=M22, errors=('400', '404', '429'), desc=PUBLIC_STATUS + 'Always answers `unsubscribed`.')
for _p, _m in [('/status/feed', 'get'), ('/status/subscriptions', 'post'), ('/status/subscriptions/confirmation', 'post'), ('/status/subscriptions/cancellation', 'post')]:
    paths[_p][_m]['security'] = []

# ------------------------------------------------ support tickets
_TICKET = {'id': RO(T('uuid')), 'number': T('int'), 'reference': T('text', example='TKT-000042'), 'workspace_id': NUL(T('uuid')), 'subject': T('text'),
    'description': T('text'), 'priority': PRIORITY, 'status': TICKET_STATUS, 'category': CATEGORY, 'channel': E('portal', 'staff'),
    'opened_by_user': NUL(T('uuid')), 'contains_personal_data': T('bool'), 'edition': EDITION, 'service_level_status': E('placeholder', 'approved'),
    'first_response_at': NUL(T('ts')), 'escalation_level': T('int', minimum=0, maximum=3), 'status_incident_id': NUL(T('uuid')),
    'created_at': RO(T('ts')), 'updated_at': RO(T('ts')), 'resolved_at': NUL(T('ts')), 'closed_at': NUL(T('ts'))}
_EVENT = obj({'id': T('uuid'), 'kind': T('text'), 'body': NUL(T('text')), 'from_value': NUL(T('text')), 'to_value': NUL(T('text')),
    'actor_type': T('text'), 'created_at': T('ts')}, ['id', 'kind', 'created_at'])
S['SupportTicket'] = obj(dict(_TICKET, response_due_at=NUL(T('ts', description='Only once the edition\'s service level is approved')),
    next_update_due_at=NUL(T('ts')), response_breached=NUL(T('bool')), events=ITEMS(_EVENT)),
    ['id', 'reference', 'subject', 'priority', 'status', 'category', 'created_at'],
    'A support ticket as the customer sees it: never THYRON\'s internal notes, the assignee, or due times from a placeholder level.')
S['SupportTicketStaff'] = obj(dict(_TICKET, tenant_id=T('uuid'), tenant_name=T('text'), opened_by_operator=NUL(T('uuid')), service_level_id=NUL(T('uuid')),
    response_due_at=NUL(T('ts')), next_update_due_at=NUL(T('ts')), response_breached_at=NUL(T('ts')), update_breached_at=NUL(T('ts')),
    assigned_to=NUL(T('uuid')), sla_state=E('response_running', 'response_breached', 'update_running', 'update_breached', 'met', 'stopped'),
    events=ITEMS(JSONOBJ), notes=ITEMS(JSONOBJ)), ['id', 'tenant_id', 'reference', 'priority', 'status', 'sla_state'])
for _n in ('SupportTicket', 'SupportTicketStaff'):
    S[_n]['additionalProperties'] = True
S['SupportTicketCreate'] = obj({'subject': T('text', minLength=5, maxLength=200), 'description': T('text', minLength=10, maxLength=10000), 'priority': PRIORITY,
    'category': CATEGORY, 'contains_personal_data': T('bool', default=False)}, ['subject', 'description', 'priority'])
S['SupportTicketCreateStaff'] = obj(dict(S['SupportTicketCreate']['properties'], tenant_id=T('uuid')), ['tenant_id', 'subject', 'description', 'priority'])
S['SupportMessage'] = obj({'body': T('text', minLength=1, maxLength=10000)}, ['body'])
S['SupportMessageStaff'] = obj({'body': T('text', minLength=1, maxLength=10000), 'internal': T('bool', default=False,
    description='An internal note: never shown to the customer, nor exported with its data')}, ['body'])
S['SupportTicketChange'] = obj({'status': TICKET_STATUS, 'priority': PRIORITY, 'assigned_to': NUL(T('uuid'))}, desc='At least one of the three')
S['SupportEscalation'] = obj({'reason': REASON}, ['reason'])
S['SupportIncidentLink'] = obj({'status_incident_id': NUL(T('uuid'))}, ['status_incident_id'])
S['SupportAssignee'] = obj({'operator_id': T('uuid'), 'display_name': T('text'), 'role_code': T('text')}, ['operator_id', 'display_name'])

op('get', '/support/tickets', 'listSupportTickets', 'Support tickets I can follow', 'Support', ['any_authenticated'], resp='SupportTicket', lst=True, source=M22,
   query=[q('status', TICKET_STATUS, 'Only this status')],
   desc='Newest first: the tickets the caller opened, and for tenant owners and the workspace\'s client administrators every ticket of theirs.')
op('post', '/support/tickets', 'openSupportTicket', 'Open a support ticket', 'Support', ['any_authenticated'], body='SupportTicketCreate', resp='SupportTicket',
   status='201', source=M22, desc='THYRON support is notified at once. Response and update times follow the edition\'s service level.')
op('get', '/support/tickets/{ticketId}', 'getSupportTicket', 'A support ticket with its conversation', 'Support', ['any_authenticated'], resp='SupportTicket', source=M22)
op('post', '/support/tickets/{ticketId}/messages', 'addSupportTicketMessage', 'Write to THYRON support on a ticket', 'Support', ['any_authenticated'],
   body='SupportMessage', resp='SupportTicket', status='201', source=M22, desc='A ticket waiting for the customer reopens.')
op('post', '/support/tickets/{ticketId}/closure', 'closeSupportTicket', 'Close my ticket', 'Support', ['any_authenticated'], resp='SupportTicket', source=M22)
op('get', '/global/support/tickets', 'listSupportTicketsStaff', 'Support tickets of every customer', 'Support', PLATFORM, resp='SupportTicketStaff', lst=True, ws=False,
   staff=True, source=M22, query=[q('status', E('active', 'new', 'open', 'pending_customer', 'resolved', 'closed'), '`active`: not resolved or closed'),
   q('priority', PRIORITY, 'Only this priority'), q('tenant_id', T('uuid'), 'Only this customer'), q('assigned_to', T('uuid'), 'Only assigned to this staff member')])
op('post', '/global/support/tickets', 'openSupportTicketStaff', 'Open a ticket for a customer', 'Support', PLATFORM, body='SupportTicketCreateStaff',
   resp='SupportTicketStaff', status='201', ws=False, staff=True, source=M22)
op('get', '/global/support/assignees', 'listSupportAssignees', 'Staff a ticket can be assigned to', 'Support', PLATFORM, resp='SupportAssignee', arr=True, ws=False,
   staff=True, source=M22)
op('get', '/global/support/tickets/{ticketId}', 'getSupportTicketStaff', 'A ticket with its conversation and internal notes', 'Support', PLATFORM,
   resp='SupportTicketStaff', ws=False, staff=True, source=M22)
op('post', '/global/support/tickets/{ticketId}/changes', 'changeSupportTicket', 'Change a ticket\'s status, priority or assignee', 'Support', PLATFORM,
   body='SupportTicketChange', resp='SupportTicketStaff', ws=False, staff=True, source=M22,
   desc='A priority change before the first response recomputes the response time. Every change is a ticket event and audited.')
op('post', '/global/support/tickets/{ticketId}/messages', 'addSupportTicketMessageStaff', 'Answer the customer, or add an internal note', 'Support', PLATFORM,
   body='SupportMessageStaff', resp='SupportTicketStaff', status='201', ws=False, staff=True, source=M22,
   desc='The first answer to the customer stops the response timer and starts the update timer.')
op('post', '/global/support/tickets/{ticketId}/escalation', 'escalateSupportTicket', 'Escalate a ticket', 'Support', PLATFORM, body='SupportEscalation',
   resp='SupportTicketStaff', ws=False, staff=True, source=M22, desc='Up to level 3; the super administrators are notified.')
op('put', '/global/support/tickets/{ticketId}/status-incident', 'linkSupportTicketIncident', 'Link a ticket to a status-page incident', 'Support', PLATFORM,
   body='SupportIncidentLink', resp='SupportTicketStaff', ws=False, staff=True, source=M22, desc='`null` removes the link.')

def m22_document(doc):
    doc['tags'] += [{'name': 'Support', 'description': 'Support tickets and monthly service-level reports'},
                    {'name': 'Status', 'description': 'The customer-facing status page: components, incidents and e-mail subscriptions'}]
