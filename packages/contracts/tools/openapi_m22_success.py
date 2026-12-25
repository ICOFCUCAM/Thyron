# M22 workstream E: customer success and commercial (migrations 0069-0071; review items 231-237, 239-241).
# Executed by generate_openapi.py in its own namespace (op, q, S, paths, T, E, NUL, RO, ref, obj, ERR, credential, req_q),
# like openapi_m21_integrations.py. Edit here, then regenerate.
M22E = 'M22 E (migrations 0069-0071; review items 231-237, 239-241)'
COMMERCIAL_READERS = ['tenant_owner', 'contract_manager', 'client_admin']
BILLING = ['tenant_owner', 'contract_manager']
STAFF_CA = ['commercial_admin']
SBX_PUBLISH = ['tenant_owner', 'client_admin', 'publishing_operator', 'editorial_manager', 'content_creator']
PERIOD = [req_q('from', T('date'), 'First day of the period'), req_q('to', T('date'), 'Day after the last day (exclusive); at most 400 days after from')]
DOC_LANG = q('language', T('lang'), 'Language of the document: English or French (the standard PDF fonts cover Latin scripts only). Default: the request\'s')
STAFF_FIN = dict(ws=False, staff=True, source=M22E)

def pdf_response(path, method='get', desc='The PDF, as an attachment, on the THYRON brand'):
    o = paths[path][method]
    o['responses']['200'] = {'description': desc, 'headers': {'X-Request-Id': {'$ref': '#/components/headers/X-Request-Id'}},
                             'content': {'application/pdf': {'schema': {'type': 'string', 'format': 'binary'}}}}

SUCCESS_METRICS = ('alerts_triaged', 'alert_triage_hours_median', 'approval_hours_median', 'publications', 'incidents_handled',
                   'incident_resolution_hours_median', 'active_people', 'sources_registered', 'connected_accounts')

# The workspace list says which workspace is the training sandbox, so every portal can label its example data (review item 233).
S['Workspace']['properties']['sandbox'] = RO(T('bool', description='The training sandbox: example data only (listed by GET /workspaces)'))

# ------------------------------------------------ pilot criteria: metric, target, owner and due date (review item 231)
S['PilotCriterion']['properties'].update({
    'metric': NUL(E(*SUCCESS_METRICS, description='A success metric measured from the customer\'s records (global.success_metrics)')),
    'target_value': NUL(T('num')), 'owner_party': NUL(E('customer', 'thyron')), 'owner_name': NUL(T('text')), 'due_on': NUL(T('date')),
    'measured_value': NUL(T('num')), 'measured_from': NUL(E('product_data', 'manual', description='Measured from the records, or recorded by THYRON'))})
S['PilotCriterionCreate']['properties'].update({
    'metric': NUL(E(*SUCCESS_METRICS)), 'target_value': NUL(T('num', minimum=0, description='Required with a metric')),
    'owner_party': NUL(E('customer', 'thyron')), 'owner_name': NUL(T('text', minLength=2, maxLength=200, description='With owner_party')), 'due_on': NUL(T('date'))})
S['PilotMeasured'] = obj({**S['Pilot']['properties'], 'criteria_measured': T('int', description='Criteria with a metric measured now')}, ['id', 'criteria', 'criteria_measured'])

op('post', '/global/pilots/{pilotId}/measure', 'measurePilot', 'Measure a pilot\'s criteria from product data', 'Global', STAFF_CA, resp='PilotMeasured', status='201',
   desc='Every criterion that names a success metric is measured from the customer\'s own records over the pilot\'s period, up to its due date (training '
        'sandbox activity left out), and marked met or not met against its target. Criteria without data stay unmeasured; manual criteria are untouched.', **STAFF_FIN)
op('get', '/global/pilots/{pilotId}/report', 'getPilotReport', 'The pilot review report (PDF)', 'Global', STAFF_CA, query=[DOC_LANG], **STAFF_FIN)
pdf_response('/global/pilots/{pilotId}/report')

S['MyPilotCriterion'] = obj({k: v for k, v in S['PilotCriterion']['properties'].items()}, ['id', 'criterion', 'target'])
S['MyPilotCriterion']['properties']['pilot_id'] = T('uuid')
S['MyPilot'] = obj({'id': T('uuid'), 'contract_id': T('uuid'), 'use_cases': T('texts'), 'modules': T('texts'), 'period_start': T('date'), 'period_end': T('date'),
    'evaluator': NUL(T('text')), 'independent_evaluation': T('bool'), 'status': E('planned', 'running', 'evaluating', 'concluded'),
    'result': NUL(E('met', 'partially_met', 'not_met')), 'created_at': T('ts'), 'criteria': {'type': 'array', 'items': ref('MyPilotCriterion')},
    'summary': obj({'total': T('int'), 'measured': T('int'), 'met': T('int')}, ['total', 'measured', 'met'])},
    ['id', 'period_start', 'period_end', 'status', 'criteria', 'summary'], 'The customer\'s view of its pilot: never THYRON\'s decision notes or procurement route.')
op('get', '/commercial/pilots', 'listMyPilots', 'My organisation\'s pilots and their success criteria', 'Commercial', COMMERCIAL_READERS, resp='MyPilot', arr=True, ws=False,
   source=M22E, desc='The criteria with their metric, target, owner, due date and measured result, as tracked in the staff console.')
op('get', '/commercial/pilots/{pilotId}/report', 'getMyPilotReport', 'The pilot review report (PDF)', 'Commercial', COMMERCIAL_READERS, ws=False, source=M22E, query=[DOC_LANG])
pdf_response('/commercial/pilots/{pilotId}/report')

# ------------------------------------------------ onboarding wizard (review item 232)
STEPS = ('organisation', 'people', 'accounts', 'sources', 'alert_rule')
S['OnboardingStep'] = obj({'code': E(*STEPS), 'operation': T('text', description='The existing operation the step uses'), 'href': T('text'), 'done': T('bool'),
    'skipped': T('bool'), 'skipped_at': NUL(T('ts')), 'allowed': T('bool', description='Whether the caller\'s roles can do this step; others see it, but not act')},
    ['code', 'operation', 'done', 'skipped', 'allowed'])
S['Onboarding'] = obj({'steps': {'type': 'array', 'items': ref('OnboardingStep')}, 'next': NUL(E(*STEPS)), 'complete': T('bool'), 'can_skip': T('bool')},
    ['steps', 'next', 'complete', 'can_skip'])
op('get', '/onboarding', 'getOnboarding', 'Onboarding progress', 'Organisation', ['any_authenticated'], resp='Onboarding', ws=False, source=M22E,
   desc='Five steps (organisation, people with roles, connected accounts, monitoring sources, the first alert rule), each done when the customer\'s records show it '
        '(training sandbox left out). The wizard resumes at the first open step the caller may do.')
op('put', '/onboarding/skips/{stepCode}', 'skipOnboardingStep', 'Skip an onboarding step', 'Organisation', ['tenant_owner', 'client_admin'], resp='Onboarding', ws=False, source=M22E)
op('delete', '/onboarding/skips/{stepCode}', 'resumeOnboardingStep', 'Bring a skipped step back', 'Organisation', ['tenant_owner', 'client_admin'], resp='Onboarding', ws=False, source=M22E)

# ------------------------------------------------ business review (review item 237)
METRIC_VALUES = {m: NUL(T('num')) for m in SUCCESS_METRICS if m not in ('sources_registered', 'connected_accounts')}
S['BusinessReview'] = obj({'tenant_id': T('uuid'), 'from': T('date'), 'to': T('date'),
    'months': {'type': 'array', 'items': obj({'month': T('text'), 'from': T('date'), 'to': T('date'), **METRIC_VALUES}, ['month', 'from', 'to'])},
    'totals': obj(METRIC_VALUES), 'previous_period': obj({'from': T('date'), 'to': T('date'), 'totals': obj(METRIC_VALUES)}, ['from', 'to', 'totals']),
    'sources_registered': NUL(T('num')), 'connected_accounts': NUL(T('num')),
    'benchmarks': {'type': 'null', 'description': 'Always null: THYRON compares a customer only with its own earlier period, never with invented benchmarks'}},
    ['tenant_id', 'from', 'to', 'months', 'totals', 'previous_period', 'benchmarks'])
op('get', '/commercial/business-review', 'getBusinessReview', 'Business review from my organisation\'s records', 'Commercial', COMMERCIAL_READERS, resp='BusinessReview',
   ws=False, source=M22E, query=PERIOD, desc='Month by month and against the previous period of the same length; training sandbox activity left out.')
op('get', '/commercial/business-review/pdf', 'getBusinessReviewPdf', 'Business review (PDF)', 'Commercial', COMMERCIAL_READERS, ws=False, source=M22E, query=PERIOD + [DOC_LANG])
pdf_response('/commercial/business-review/pdf')
op('get', '/global/tenants/{tenantId}/business-review', 'getTenantBusinessReview', 'A customer\'s business review', 'Global', STAFF_CA, resp='BusinessReview', query=PERIOD,
   desc='The same figures the customer sees; audited.', **STAFF_FIN)
op('get', '/global/tenants/{tenantId}/business-review/pdf', 'getTenantBusinessReviewPdf', 'A customer\'s business review (PDF)', 'Global', STAFF_CA,
   query=PERIOD + [DOC_LANG], **STAFF_FIN)
pdf_response('/global/tenants/{tenantId}/business-review/pdf')

# ------------------------------------------------ health score and insights (review item 236)
S['HealthComponent'] = obj({'code': E('adoption', 'usage', 'issues', 'renewal'), 'score': NUL(T('num', minimum=0, maximum=100)), 'weight': T('int'),
    'rule': T('text'), 'inputs': T('json', description='What was counted'), 'explanation': T('text', description='The rule and the inputs in words')},
    ['code', 'score', 'weight', 'rule', 'inputs', 'explanation'])
S['CustomerHealth'] = obj({'tenant_id': T('uuid'), 'score': NUL(T('num')), 'band': E('healthy', 'watch', 'at_risk', 'no_data'),
    'components': {'type': 'array', 'items': ref('HealthComponent')}, 'weights_used': T('int'), 'method': T('text'), 'explanation': T('text')},
    ['tenant_id', 'score', 'band', 'components', 'explanation'], 'No black box: every component, its inputs, its rule and its weight.')
S['RenewalInsight'] = obj({'tenant_id': T('uuid'), 'legal_name': T('text'), 'edition': T('text'), 'nearest_term_end': NUL(T('date')), 'days_to_end': NUL(T('int')),
    'standing': NUL(T('text')), 'open_renewal_alerts': T('int'), 'users_used': NUL(T('num')), 'users_limit': NUL(T('num')), 'accounts_used': NUL(T('num')),
    'accounts_limit': NUL(T('num')), 'limits_at_alert': T('int'), 'limits_reached': T('int'), 'modules': T('int'), 'health_score': NUL(T('num')),
    'health_band': E('healthy', 'watch', 'at_risk', 'no_data'), 'expansion_signal': T('bool', description='A licence limit at its alert threshold or reached'),
    'renewal_due': T('bool', description='A term in force ends within 90 days')}, ['tenant_id', 'legal_name', 'health_band', 'expansion_signal', 'renewal_due'])
op('get', '/global/renewal-insights', 'listRenewalInsights', 'Renewal and expansion insights', 'Global', STAFF_CA, resp='RenewalInsight', arr=True,
   desc='Every customer not offboarded: its nearest term end, open renewal alerts, use against limits and health; from the records only. Audited.', **STAFF_FIN)
op('get', '/global/tenants/{tenantId}/health', 'getCustomerHealth', 'A customer\'s health score, explained', 'Global', STAFF_CA, resp='CustomerHealth',
   desc='Adoption, usage, issues and renewal proximity; visible to commercial administration only. Audited.', **STAFF_FIN)

# ------------------------------------------------ invoices per country (review item 240)
TAX_RULE = obj({'code': T('text', pattern='^[a-z][a-z0-9_]{1,30}$'), 'label': T('text', maxLength=100), 'rate_pct': T('num', minimum=0, maximum=100),
    'applies_to': T('texts', description='Invoice types')}, ['code', 'label', 'rate_pct', 'applies_to'])
S['InvoiceCountryConfig'] = obj({'id': RO(T('uuid')), 'country_code': T('iso2'), 'national_environment_id': NUL(T('uuid')), 'version': T('int'),
    'status': E('draft', 'approved', 'retired'), 'legal_entity': T('json'), 'tax_identifiers': {'type': 'array', 'items': T('json')},
    'tax_rules': {'type': 'array', 'items': TAX_RULE}, 'invoice_language': T('lang'), 'invoice_wording': T('json'), 'contract_language': NUL(T('lang')),
    'contract_wording': T('json'), 'currencies': {'type': 'array', 'items': T('cur')}, 'number_prefix': T('text'), 'number_padding': T('int'), 'next_number': T('int'),
    'confirmation_note': NUL(T('text')), 'counsel_confirmed_by': NUL(T('text')), 'accountant_confirmed_by': NUL(T('text')), 'recorded_by': NUL(T('uuid')),
    'created_at': T('ts'), 'approved_by': NUL(T('uuid')), 'approved_at': NUL(T('ts')), 'retired_at': NUL(T('ts'))},
    ['id', 'country_code', 'version', 'status', 'legal_entity', 'tax_rules', 'invoice_language', 'currencies', 'number_prefix'])
S['InvoiceCountryConfigCreate'] = obj({'country_code': T('iso2'), 'national_environment_id': NUL(T('uuid', description='Only this environment; default every one of the country')),
    'legal_entity': obj({'name': T('text', minLength=2, maxLength=300), 'address': T('text', maxLength=500), 'registration_number': T('text', maxLength=100)}, ['name']),
    'tax_identifiers': {'type': 'array', 'maxItems': 10, 'items': obj({'scheme': T('text'), 'value': T('text')}, ['scheme', 'value'])},
    'tax_rules': {'type': 'array', 'maxItems': 10, 'items': TAX_RULE}, 'invoice_language': T('lang'),
    'invoice_wording': obj({'title': T('text', maxLength=100), 'lines': {'type': 'array', 'maxItems': 10, 'items': T('text', maxLength=500)}}),
    'contract_language': NUL(T('lang')), 'contract_wording': obj({'clauses': {'type': 'array', 'maxItems': 20, 'items': T('text', maxLength=2000)}}),
    'currencies': {'type': 'array', 'minItems': 1, 'maxItems': 5, 'items': T('cur')}, 'number_prefix': T('text', pattern='^[A-Z][A-Z0-9-]{0,15}$'),
    'number_padding': T('int', minimum=4, maximum=10), 'confirmation_note': NUL(T('text', minLength=5, maxLength=1000))},
    ['country_code', 'legal_entity', 'invoice_language', 'currencies', 'number_prefix'])
S['InvoiceCountryConfigApproval'] = obj({'counsel_confirmed_by': T('text', minLength=2, maxLength=200), 'accountant_confirmed_by': T('text', minLength=2, maxLength=200)},
    ['counsel_confirmed_by', 'accountant_confirmed_by'])
op('get', '/global/invoice-country-configs', 'listInvoiceCountryConfigs', 'Invoicing configurations per country', 'Global', STAFF_CA, resp='InvoiceCountryConfig', arr=True,
   desc='There is no default country or tax: an invoice is issued only under the approved configuration of the customer\'s country '
        '(422 refusals otherwise, `billing.country_config_required`).', **STAFF_FIN)
op('post', '/global/invoice-country-configs', 'recordInvoiceCountryConfig', 'Record a country\'s invoicing configuration', 'Global', STAFF_CA,
   body='InvoiceCountryConfigCreate', resp='InvoiceCountryConfig', status='201', desc='Recorded as a draft, the next version for its country.', **STAFF_FIN)
op('post', '/global/invoice-country-configs/{configId}/approval', 'approveInvoiceCountryConfig', 'Approve a country\'s invoicing configuration', 'Global', STAFF_CA,
   body='InvoiceCountryConfigApproval', resp='InvoiceCountryConfig', status='201',
   desc='By someone other than who recorded it, naming the counsel and the accountant who confirmed it; the approved version is then fixed and the previous '
        'one retired (its counter carried forward). Emits `billing.country_config.approved`.', **STAFF_FIN)
op('get', '/global/invoices/{invoiceId}/pdf', 'getInvoicePdf', 'An invoice (PDF)', 'Global', STAFF_CA, **STAFF_FIN)
pdf_response('/global/invoices/{invoiceId}/pdf')

# ------------------------------------------------ self-service billing (review item 241)
S['BillingInvoice'] = obj({'id': T('uuid'), 'contract_id': T('uuid'), 'invoice_number': NUL(T('text')), 'invoice_type': T('text'), 'currency': T('cur'),
    'amount_minor': T('int'), 'tax_minor': T('int'), 'total_minor': T('int'), 'credited_minor': T('int'), 'collected_minor': T('int'), 'balance_minor': T('int'),
    'issued_at': NUL(T('ts')), 'due_at': T('date'), 'status': T('text'), 'standing': T('text'), 'days_overdue': NUL(T('int')),
    'tax_lines': {'type': 'array', 'items': T('json')}, 'country_code': NUL(T('iso2'))},
    ['id', 'currency', 'total_minor', 'balance_minor', 'due_at', 'status', 'standing'], 'Amounts in integer minor units of the invoice\'s currency; no catalogue prices.')
S['BillingPayments'] = obj({'payments': {'type': 'array', 'items': obj({'id': T('uuid'), 'invoice_id': T('uuid'), 'invoice_number': NUL(T('text')), 'amount_minor': T('int'),
    'currency': T('cur'), 'received_at': T('ts'), 'reference': NUL(T('text'))}, ['id', 'invoice_id', 'amount_minor', 'currency'])},
    'credit_notes': {'type': 'array', 'items': obj({'id': T('uuid'), 'invoice_id': T('uuid'), 'invoice_number': NUL(T('text')), 'credit_note_number': NUL(T('text')),
    'amount_minor': T('int'), 'currency': T('cur'), 'reason': NUL(T('text')), 'issued_at': T('ts')}, ['id', 'invoice_id', 'amount_minor', 'currency'])}},
    ['payments', 'credit_notes'])
S['BillingStatement'] = obj({'from': T('date'), 'to': T('date'), 'invoices': {'type': 'array', 'items': T('json')},
    'totals_by_currency': {'type': 'object', 'additionalProperties': obj({'invoiced_minor': T('int'), 'collected_minor': T('int'), 'credited_minor': T('int'),
    'balance_minor': T('int')})}}, ['from', 'to', 'invoices', 'totals_by_currency'], 'Per currency: amounts are never converted.')
op('get', '/billing/invoices', 'listBillingInvoices', 'My organisation\'s invoices', 'Commercial', BILLING, resp='BillingInvoice', arr=True, ws=False, source=M22E,
   desc='Tenant owners and contract managers: invoices with their balance and standing, as issued under the country\'s configuration.')
op('get', '/billing/invoices/{invoiceId}/pdf', 'getBillingInvoicePdf', 'An invoice (PDF)', 'Commercial', BILLING, ws=False, source=M22E)
pdf_response('/billing/invoices/{invoiceId}/pdf')
op('get', '/billing/payments', 'listBillingPayments', 'Payments and credit notes', 'Commercial', BILLING, resp='BillingPayments', ws=False, source=M22E)
op('get', '/billing/statement', 'getBillingStatement', 'Statement of account', 'Commercial', BILLING, resp='BillingStatement', ws=False, source=M22E, query=PERIOD)
op('get', '/billing/statement/pdf', 'getBillingStatementPdf', 'Statement of account (PDF)', 'Commercial', BILLING, ws=False, source=M22E, query=PERIOD + [DOC_LANG])
pdf_response('/billing/statement/pdf')

# ------------------------------------------------ training sandbox (review item 233)
S['Sandbox'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'generation': T('int'), 'language': T('lang'), 'time_zone': T('text'), 'status': E('active'),
    'dataset_summary': NUL(T('json')), 'created_at': T('ts'), 'loaded_at': NUL(T('ts')), 'simulated_publications': T('int'),
    'example_data': {'type': 'boolean', 'const': True, 'description': 'Everything in it is invented example data'}},
    ['id', 'workspace_id', 'language', 'time_zone', 'example_data'])
S['SandboxState'] = obj({'sandbox': NUL(ref('Sandbox')), 'languages': T('texts', description='Languages the example data is written in')}, ['sandbox', 'languages'])
S['SandboxCreate'] = obj({'organisation_id': T('uuid'), 'language': T('lang', description='Chosen by the trainer: none is assumed'),
    'time_zone': T('text', description='IANA time zone, chosen by the trainer'), 'seed': T('int', minimum=0, description='Same seed, same example data')},
    ['organisation_id', 'language', 'time_zone'])
S['SandboxReset'] = obj({'reason': T('text', minLength=5, maxLength=500), 'language': T('lang'), 'time_zone': T('text'), 'seed': T('int', minimum=0)}, ['reason'])
S['SandboxSimulationCreate'] = obj({'asset_id': T('uuid', description='Content of the active sandbox')}, ['asset_id'])
S['SandboxSimulation'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'asset_id': T('uuid'), 'simulator': T('text'), 'simulated_post': T('text'),
    'simulated_at': T('ts'), 'simulated': {'type': 'boolean', 'const': True}, 'published': {'type': 'boolean', 'const': False}},
    ['id', 'asset_id', 'simulated_post', 'simulated', 'published'])
SBX_DESC = ('Off unless the national environment switches `training_sandbox` on (409 `sandbox.not_enabled`). A workspace of its own holding invented example '
            'data, labelled as such; it never publishes, connects accounts, runs AI or collects, and is left out of usage, measurements and billing.')
op('get', '/sandbox', 'getSandbox', 'The training sandbox', 'Organisation', ['tenant_owner', 'client_admin'], resp='SandboxState', ws=False, source=M22E, desc=SBX_DESC)
op('post', '/sandbox', 'createSandbox', 'Open the training sandbox with example data', 'Organisation', ['tenant_owner'], body='SandboxCreate', resp='SandboxState',
   status='201', ws=False, source=M22E, desc=SBX_DESC)
op('post', '/sandbox/reset', 'resetSandbox', 'Reset the training sandbox', 'Organisation', ['tenant_owner'], body='SandboxReset', resp='SandboxState', ws=False, source=M22E,
   desc='The old sandbox workspace is archived (never deleted) and a fresh one opened with new example data.')
op('post', '/sandbox/simulations', 'simulateSandboxPublication', 'Simulate publishing sandbox content', 'Organisation', SBX_PUBLISH, body='SandboxSimulationCreate',
   resp='SandboxSimulation', status='201', source=M22E, desc='Nothing reaches a platform: the simulator answers with an invented post identifier.')

# ------------------------------------------------ academy (review items 234, 235)
S['AcademyCourse'] = obj({'version_id': T('uuid'), 'code': T('text'), 'version': T('int'), 'language': T('lang'), 'title': T('text'), 'summary': T('text'),
    'estimated_minutes': T('int'), 'pass_mark_pct': T('int'), 'lessons': T('int'), 'published_at': NUL(T('ts')), 'completed_lessons': {'type': ['array', 'null'], 'items': T('text')},
    'completed_at': NUL(T('ts')), 'certificate_id': NUL(T('uuid')), 'languages_in_review': {'type': ['array', 'null'], 'items': T('lang')}},
    ['version_id', 'code', 'language', 'title'])
S['AcademyCatalogue'] = obj({'enabled': T('bool', description='The national environment\'s `training_academy` switch'), 'courses': {'type': 'array', 'items': ref('AcademyCourse')}},
    ['enabled', 'courses'])
S['AcademyCourseDetail'] = obj({'version_id': T('uuid'), 'code': T('text'), 'version': T('int'), 'language': T('lang'), 'title': T('text'), 'summary': T('text'),
    'lessons': {'type': 'array', 'items': obj({'id': T('text'), 'title': T('text'), 'body': T('text')}, ['id', 'title', 'body'])},
    'quiz': {'type': 'array', 'items': obj({'id': T('text'), 'question': T('text'), 'options': T('texts')}, ['id', 'question', 'options'], 'Never the answer')},
    'pass_mark_pct': T('int'), 'estimated_minutes': T('int'), 'content_sha256': T('sha'), 'progress': NUL(T('json')), 'attempts': {'type': 'array', 'items': T('json')}},
    ['version_id', 'lessons', 'quiz', 'pass_mark_pct'])
S['AcademyProgressSet'] = obj({'completed_lessons': {'type': 'array', 'maxItems': 100, 'items': T('text', pattern='^[a-z][a-z0-9_]{0,30}$')}}, ['completed_lessons'])
S['AcademyProgress'] = obj({'completed_lessons': T('texts'), 'started_at': T('ts'), 'completed_at': NUL(T('ts'))}, ['completed_lessons'])
S['AcademyQuizAnswers'] = obj({'answers': {'type': 'object', 'additionalProperties': T('int', minimum=0), 'description': 'Question id: the index of the chosen option'}}, ['answers'])
S['AcademyQuizResult'] = obj({'score_pct': T('int'), 'passed': T('bool'), 'questions': {'type': 'object', 'additionalProperties': T('bool'), 'description': 'Right or not; never the answer'},
    'attempt_id': T('uuid'), 'lessons_complete': T('bool'), 'certificate_id': NUL(T('uuid')), 'verification_code': NUL(T('text'))}, ['score_pct', 'passed', 'questions'])
S['AcademyCertificate'] = obj({'id': T('uuid'), 'course_version_id': T('uuid'), 'course_title': T('text'), 'language': T('lang'), 'verification_code': T('text'),
    'holder_name': T('text', description='Personal data: the name printed on the certificate'), 'issued_at': T('ts'), 'revoked_at': NUL(T('ts'))},
    ['id', 'verification_code', 'holder_name', 'issued_at'])
S['CertificateVerification'] = obj({'valid': T('bool'), 'course_title': T('text'), 'course_language': T('lang'), 'course_version': T('int'), 'holder_name': T('text'),
    'issued_at': T('ts'), 'revoked_at': NUL(T('ts')), 'track': E('customer', 'partner')}, ['valid', 'course_title', 'holder_name', 'issued_at', 'track'])
ACA_DESC = 'Off unless the national environment switches `training_academy` on. Published course versions of the customer track only.'
op('get', '/academy/courses', 'listAcademyCourses', 'Academy courses and my progress', 'Organisation', ['any_authenticated'], resp='AcademyCatalogue', ws=False, source=M22E,
   desc=ACA_DESC)
op('get', '/academy/courses/{versionId}', 'getAcademyCourse', 'A course\'s lessons and quiz', 'Organisation', ['any_authenticated'], resp='AcademyCourseDetail', ws=False,
   source=M22E, desc=ACA_DESC)
op('put', '/academy/courses/{versionId}/progress', 'setAcademyProgress', 'Record the lessons I completed', 'Organisation', ['any_authenticated'], body='AcademyProgressSet',
   resp='AcademyProgress', ws=False, source=M22E)
op('post', '/academy/courses/{versionId}/quiz', 'submitAcademyQuiz', 'Answer the course quiz', 'Organisation', ['any_authenticated'], body='AcademyQuizAnswers',
   resp='AcademyQuizResult', ws=False, source=M22E, desc='Graded against a key no customer role can read. A pass after every lesson issues a certificate with a verification code.')
op('get', '/academy/certificates', 'listAcademyCertificates', 'My certificates', 'Organisation', ['any_authenticated'], resp='AcademyCertificate', arr=True, ws=False, source=M22E)
op('get', '/academy/certificates/{certificateId}/pdf', 'getAcademyCertificatePdf', 'A certificate (PDF)', 'Organisation', ['any_authenticated'], ws=False, source=M22E)
pdf_response('/academy/certificates/{certificateId}/pdf')
op('get', '/academy/certificate-verification/{token}', 'verifyCertificate', 'Verify a certificate by its code', 'Organisation', ['credential'],
   resp='CertificateVerification', ws=False, source=M22E,
   desc='`token` is the verification code printed on the certificate (THY-XXXX-XXXX-XXXX). The code is the credential: anyone holding it learns the course, '
        'the holder\'s name and the dates; an unknown code answers 404.')
text_param('/academy/certificate-verification/{token}', 'get', 'token', '^THY-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}-[A-Za-z2-9]{4}$')
credential('/academy/certificate-verification/{token}', 'get', 'certificate_code', [])

# ------------------------------------------------ the partner track in the partner portal (review item 235)
S['PartnerAcademy'] = obj({'courses': {'type': 'array', 'items': T('json')}, 'certificates': {'type': 'array', 'items': T('json')}}, ['courses', 'certificates'])
S['PartnerLessonDone'] = obj({'lesson_id': T('text', pattern='^[a-z][a-z0-9_]{0,30}$')}, ['lesson_id'])
S['PartnerLessons'] = obj({'completed_lessons': T('texts')}, ['completed_lessons'])
PA_DESC = 'Off (404) unless the deployment sets ACADEMY_PARTNER_TRACK=true; the certified partner engineer signed in through the partner identity provider.'
for meth, path, oid, summary, kw in [
        ('get', '/partner-portal/academy', 'getPartnerAcademy', 'The partner track: courses, progress and certificates', dict(resp='PartnerAcademy')),
        ('post', '/partner-portal/academy/courses/{versionId}/lessons', 'completePartnerLesson', 'Mark a lesson done', dict(body='PartnerLessonDone', resp='PartnerLessons')),
        ('post', '/partner-portal/academy/courses/{versionId}/quiz', 'submitPartnerQuiz', 'Answer the course quiz', dict(body='AcademyQuizAnswers', resp='AcademyQuizResult')),
        ('get', '/partner-portal/academy/certificates/{certificateId}/pdf', 'getPartnerCertificatePdf', 'A partner certificate (PDF)', {})]:
    op(meth, path, oid, summary, 'Partners', ['credential'], ws=False, source=M22E, desc=PA_DESC, **kw)
    credential(path, meth, 'partner_portal', [{'partnerBearer': []}])
pdf_response('/partner-portal/academy/certificates/{certificateId}/pdf')

# ------------------------------------------------ the environment's locale (launch rehearsal CFG-07; client portal gap G-1)
S['EnvironmentLocale'] = obj({'default_language': T('lang'), 'additional_languages': T('texts', description='BCP 47 tags, in the environment\'s order'),
    'time_zones': T('texts', description='IANA time zones, the first the environment\'s main one'), 'currency': NUL(T('cur'))},
    ['default_language', 'additional_languages', 'time_zones', 'currency'],
    'The languages, time zones and currency of the caller\'s national environment, and nothing else of it.')
op('get', '/organisation/locale', 'getEnvironmentLocale', 'My environment\'s languages, time zones and currency', 'Organisation', ['any_authenticated'],
   resp='EnvironmentLocale', ws=False, source='Launch rehearsal CFG-07 (client portal gap G-1)', errors=('401', '429'),
   desc='For every member: the portals show dates in these time zones and offer these languages. Nothing is assumed: each value comes from the environment.')
