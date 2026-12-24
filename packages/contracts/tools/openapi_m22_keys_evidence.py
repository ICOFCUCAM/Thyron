# M22 workstream B: customer-managed keys, control evidence and vulnerability disclosure (migrations 0060-0062).
# Executed by generate_openapi.py in its own namespace (op, q, S, paths, T, E, NUL, RO, ref, obj),
# as openapi_m21_integrations.py is. Edit here, then regenerate.
M22B = 'M22 B (migrations 0060-0062; review items 204, 206-209; spec 08 §5.4, §12)'
KEY_DECIDERS = ['tenant_owner', 'compliance_officer']
PLAT_B = ['platform_super_admin', 'platform_operator']
SUPER_B = ['platform_super_admin']
MECHANISM_CODES = ('rls_tests', 'audit_chain', 'backups', 'restore_tests', 'access_reviews', 'change_approvals', 'vulnerability_scans', 'policy_checks',
                   'training_records', 'key_management')
KEY_OP_ST = ('requested', 'approved', 'refused', 'cancelled', 'expired', 'completed', 'failed')
VR_ST = ('received', 'triaging', 'confirmed', 'not_applicable', 'duplicate', 'fixed', 'disclosed', 'closed')
VR_SEV = ('unrated', 'informational', 'low', 'medium', 'high', 'critical')
EV_ST = ('collected', 'attention', 'missing')
KEY_NAME = T('text', pattern='^[A-Za-z0-9][A-Za-z0-9_.-]{2,127}$')
REASON_B = T('text', minLength=5, maxLength=500)
REGISTER = T('text', pattern='^release-evidence/[0-9A-Za-z.+-]+/security/[a-z0-9-]+\\.json$')

# ------------------------------------------------ customer-managed keys
S['KeyOperation'] = obj({'id': RO(T('uuid')), 'operation': E('enable', 'rotate', 'revoke', 'restore'), 'status': E(*KEY_OP_ST), 'key_service': NUL(T('text')),
    'key_name': NUL(T('text')), 'reason': T('text'), 'requested_by': T('uuid'), 'requested_at': RO(T('ts')), 'decided_by': NUL(T('uuid')), 'decided_at': NUL(T('ts')),
    'decision_reason': NUL(T('text')), 'completed_at': NUL(T('ts')), 'failure_code': NUL(T('text')), 'kek_version_after': NUL(T('int'))},
    ['id', 'operation', 'status', 'requested_by', 'requested_at'],
    'A change to the tenant\'s key protection: asked by a tenant owner, approved by another tenant owner or the compliance officer, then carried out by the key service. '
    'Every step is in the tenant\'s audit chain.')
S['KeyOperationRequest'] = obj({'operation': E('enable', 'rotate', 'revoke', 'restore'), 'reason': T('text', minLength=10, maxLength=1000),
    'key_name': dict(KEY_NAME, description='For enable: the name of the key in the key service (the customer\'s key). Typed again to confirm a revocation or restore.')},
    ['operation', 'reason'])
S['KeyOperationDecision'] = obj({'decision': E('approve', 'refuse'), 'reason': REASON_B,
    'confirmation': T('text', maxLength=200, description='For revoke and restore: the key\'s name, typed exactly.')}, ['decision', 'reason'])
S['KeyProtection'] = obj({'switched_on': T('bool', description='Whether the national environment allows customer-managed keys (feature switch `customer_managed_keys`)'),
    'key_service_configured': T('bool'), 'key_service': NUL(T('text')), 'status': E('off', 'active', 'revoked'),
    'key': NUL(T('json', description='Key name, key version, when it was enabled, rotated, revoked or restored, and how many data keys it wraps')),
    'open_operation': NUL(ref('KeyOperation')),
    'protects': {'type': 'array', 'items': T('text'), 'description': 'What becomes unreadable while the key is revoked'},
    'stays_readable': {'type': 'array', 'items': T('text'), 'description': 'What stays readable while the key is revoked (it is not protected by the key)'}},
    ['switched_on', 'key_service_configured', 'status', 'protects', 'stays_readable'])

op('get', '/key-protection', 'getKeyProtection', 'Customer-managed key protection of this tenant', 'Organisation', KEY_DECIDERS, resp='KeyProtection', ws=False, source=M22B,
   desc='Off by default; switched on per national environment (`customer_managed_keys`) and enabled per tenant by a two-person operation. Lists exactly what a '
        'revoked key makes unreadable and what stays readable.')
op('get', '/key-protection/operations', 'listKeyOperations', 'Key operations of this tenant', 'Organisation', KEY_DECIDERS, resp='KeyOperation', arr=True, ws=False,
   source=M22B)
op('post', '/key-protection/operations', 'requestKeyOperation', 'Ask for a key operation', 'Organisation', ['tenant_owner'], body='KeyOperationRequest',
   resp='KeyOperation', ws=False, source=M22B, errors=('400', '401', '403', '409', '422', '429'),
   desc='One open operation at a time (`409`). Enable needs the national switch (`403 keys.not_switched_on`) and a configured key service '
        '(`503 keys.service_not_configured`). The request waits at most 24 hours for its second person.')
op('post', '/key-protection/operations/{operationId}/decision', 'decideKeyOperation', 'Approve or refuse a key operation', 'Organisation', KEY_DECIDERS,
   body='KeyOperationDecision', resp='KeyOperation', ws=False, source=M22B, errors=('400', '401', '403', '404', '409', '422', '429'),
   desc='Never by the requester (`403 keys.same_person`). Revoke and restore need the key\'s name typed (`422 keys.confirmation_mismatch`). Both refused '
        'attempts are audited. An approval runs the operation at once; with the key service unreachable (`503 keys.service_unavailable`) it stays approved to retry.')
op('post', '/key-protection/operations/{operationId}/retry', 'retryKeyOperation', 'Run an approved key operation again', 'Organisation', KEY_DECIDERS,
   resp='KeyOperation', ws=False, source=M22B, errors=('400', '401', '403', '404', '409', '429'))
op('post', '/key-protection/operations/{operationId}/cancel', 'cancelKeyOperation', 'Cancel a key operation that waits for approval', 'Organisation', ['tenant_owner'],
   body='ReasonOnly', resp='KeyOperation', ws=False, source=M22B, desc='By its requester only.')

# ------------------------------------------------ control evidence (staff)
S['ControlMechanismStatus'] = obj({'code': E(*MECHANISM_CODES), 'name': T('text'), 'description': T('text'), 'source_kind': T('text'), 'max_age_hours': T('int'),
    'collected_at': NUL(T('ts')), 'status': NUL(E(*EV_ST)), 'stale': T('bool'), 'sha256': NUL(T('sha'))}, ['code', 'name', 'source_kind', 'max_age_hours', 'stale'])
S['ControlStatus'] = obj({'framework': E('iso27001_2022', 'soc2_tsc'), 'control_id': T('text'), 'title': T('text'), 'mechanisms': {'type': 'array', 'items': E(*MECHANISM_CODES)},
    'evidence_status': E(*EV_ST)}, ['framework', 'control_id', 'title', 'mechanisms', 'evidence_status'])
S['ControlOverview'] = obj({'statement': T('text', description='Evidence for controls, not a certification'), 'chain_intact': T('bool'),
    'mechanisms': {'type': 'array', 'items': ref('ControlMechanismStatus')}, 'controls': {'type': 'array', 'items': ref('ControlStatus')}},
    ['statement', 'chain_intact', 'mechanisms', 'controls'])
S['ControlEvidence'] = obj({'id': RO(T('uuid')), 'seq': T('int'), 'mechanism': E(*MECHANISM_CODES), 'collected_at': T('ts'), 'status': E(*EV_ST), 'source': T('text'),
    'summary': T('json'), 'collected_by': NUL(T('uuid')), 'prev_sha256': T('sha'), 'sha256': T('sha')}, ['id', 'seq', 'mechanism', 'collected_at', 'status', 'sha256'],
    'One evidence item: timestamped, hashed and chained to the previous one.')
S['ControlEvidenceCollect'] = obj({'mechanisms': {'type': 'array', 'minItems': 1, 'items': E(*MECHANISM_CODES)}})
S['AccessReview'] = obj({'id': RO(T('uuid')), 'scope': E('platform_operators', 'national_admins', 'commercial_admins', 'service_accounts', 'infrastructure'),
    'reviewed_on': T('date'), 'reviewer': RO(T('uuid')), 'accounts_reviewed': T('int', minimum=0), 'changes_made': T('int', minimum=0), 'notes': T('text'),
    'recorded_at': RO(T('ts'))}, ['scope', 'reviewed_on', 'accounts_reviewed', 'changes_made', 'notes'])
S['AccessReviewCreate'] = obj({'scope': E('platform_operators', 'national_admins', 'commercial_admins', 'service_accounts', 'infrastructure'), 'reviewed_on': T('date'),
    'accounts_reviewed': T('int', minimum=0), 'changes_made': T('int', minimum=0), 'notes': T('text', minLength=10, maxLength=2000)},
    ['scope', 'reviewed_on', 'accounts_reviewed', 'changes_made', 'notes'])
S['TrainingRecord'] = obj({'id': RO(T('uuid')), 'operator_id': T('uuid'), 'course': T('text'), 'completed_on': T('date'), 'evidence_note': T('text'),
    'recorded_by': RO(T('uuid')), 'recorded_at': RO(T('ts'))}, ['operator_id', 'course', 'completed_on', 'evidence_note'])
S['TrainingRecordCreate'] = obj({'operator_id': T('uuid'), 'course': T('text', minLength=3, maxLength=200), 'completed_on': T('date'),
    'evidence_note': T('text', minLength=5, maxLength=500)}, ['operator_id', 'course', 'completed_on', 'evidence_note'])

op('get', '/global/assurance/controls', 'getControlOverview', 'Control evidence status (ISO/IEC 27001 Annex A, SOC 2)', 'Global', PLAT_B, resp='ControlOverview',
   ws=False, staff=True, source=M22B, desc='Evidence for controls, from THYRON\'s own records and CI artefacts; not a certification.')
op('get', '/global/assurance/evidence', 'listControlEvidence', 'Control evidence items', 'Global', PLAT_B, resp='ControlEvidence', arr=True, ws=False, staff=True,
   source=M22B, query=[q('mechanism', E(*MECHANISM_CODES), 'Filter')])
op('post', '/global/assurance/collect', 'collectControlEvidence', 'Collect control evidence now', 'Global', SUPER_B, body='ControlEvidenceCollect',
   resp='ControlEvidence', arr=True, ws=False, staff=True, source=M22B, desc='As the schedule does; audited.')
op('get', '/global/assurance/export', 'exportControlEvidence', 'Auditor export of control evidence (zip)', 'Global', SUPER_B, ws=False, staff=True, source=M22B,
   query=[q('days', T('int', minimum=1, maximum=730), 'The period, in days (default 90)')],
   desc='A zip with INDEX.md, index.json (`thyron.control-evidence-export/1`), one file per item, the catalogue, VERIFY.txt and SHA256SUMS. Audited.')
raw_response('/global/assurance/export', 'get', '200', 'application/zip', 'The export', {'type': 'string', 'format': 'binary'})
op('get', '/global/assurance/access-reviews', 'listAccessReviews', 'Staff access reviews', 'Global', PLAT_B, resp='AccessReview', arr=True, ws=False, staff=True, source=M22B)
op('post', '/global/assurance/access-reviews', 'recordAccessReview', 'Record a staff access review', 'Global', SUPER_B, body='AccessReviewCreate', resp='AccessReview',
   ws=False, staff=True, source=M22B)
op('get', '/global/assurance/training-records', 'listTrainingRecords', 'Staff security training records', 'Global', PLAT_B, resp='TrainingRecord', arr=True, ws=False,
   staff=True, source=M22B)
op('post', '/global/assurance/training-records', 'recordTraining', 'Record a staff member\'s security training', 'Global', SUPER_B, body='TrainingRecordCreate',
   resp='TrainingRecord', ws=False, staff=True, source=M22B, desc='Never by the person trained.')

# ------------------------------------------------ vulnerability disclosure (staff)
S['VulnerabilityReport'] = obj({'id': RO(T('uuid')), 'reference': RO(T('text', pattern='^VR-[0-9]{4}-[0-9]{4,}$')), 'received_at': T('ts'),
    'channel': E('security_contact', 'support', 'partner', 'researcher_platform', 'other'), 'title': T('text'), 'summary': T('text'), 'affected_component': NUL(T('text')),
    'severity': E(*VR_SEV), 'status': E(*VR_ST), 'reporter_contact': NUL(T('text', description='Personal data: erased when the report is closed')),
    'contains_personal_data': T('bool'), 'reporter_credit': NUL(T('text')), 'duplicate_of': NUL(T('uuid')), 'recorded_by': NUL(T('uuid')), 'recorded_at': RO(T('ts')),
    'updated_at': RO(T('ts')), 'closed_at': NUL(T('ts')), 'events': {'type': 'array', 'items': T('json'), 'description': 'Every change, with its note (one report only)'}},
    ['id', 'reference', 'received_at', 'channel', 'title', 'severity', 'status'])
S['VulnerabilityReportCreate'] = obj({'received_at': T('ts'), 'channel': E('security_contact', 'support', 'partner', 'researcher_platform', 'other'),
    'title': T('text', minLength=5, maxLength=200), 'summary': T('text', minLength=10, maxLength=5000), 'affected_component': T('text', minLength=2, maxLength=200),
    'severity': E(*VR_SEV), 'reporter_contact': T('text', minLength=3, maxLength=320), 'reporter_credit': T('text', minLength=2, maxLength=120)},
    ['received_at', 'channel', 'title', 'summary'])
S['VulnerabilityReportUpdate'] = obj({'status': E(*VR_ST), 'severity': E(*VR_SEV), 'duplicate_of': T('uuid'), 'affected_component': T('text', minLength=2, maxLength=200),
    'reporter_credit': T('text', minLength=2, maxLength=120), 'note': T('text', minLength=5, maxLength=2000)}, ['note'])
S['SecurityEngagement'] = obj({'id': RO(T('uuid')), 'kind': E('penetration_test', 'bug_bounty', 'other_assessment'), 'provider_name': T('text'), 'scope': T('text'),
    'starts_on': T('date'), 'ends_on': NUL(T('date')), 'status': E('planned', 'in_progress', 'completed', 'cancelled'), 'findings_register': NUL(T('text')),
    'public_summary': NUL(T('text')), 'summary_language': NUL(T('text')), 'summary_status': E('none', 'draft', 'approved', 'withdrawn'),
    'summary_drafted_by': NUL(T('uuid')), 'summary_approved_by': NUL(T('uuid')), 'summary_approved_at': NUL(T('ts')), 'recorded_by': NUL(T('uuid')),
    'recorded_at': RO(T('ts')), 'updated_at': RO(T('ts'))}, ['id', 'kind', 'provider_name', 'scope', 'starts_on', 'status', 'summary_status'],
    'An independent security engagement. Its public summary is shown on the website only once completed and approved by a second super administrator.')
S['SecurityEngagementCreate'] = obj({'kind': E('penetration_test', 'bug_bounty', 'other_assessment'), 'provider_name': T('text', minLength=2, maxLength=200),
    'scope': T('text', minLength=10, maxLength=2000), 'starts_on': T('date'), 'ends_on': T('date'), 'findings_register': REGISTER},
    ['kind', 'provider_name', 'scope', 'starts_on'])
S['SecurityEngagementUpdate'] = obj({'status': E('in_progress', 'completed', 'cancelled'), 'ends_on': T('date'), 'scope': T('text', minLength=10, maxLength=2000),
    'findings_register': REGISTER, 'reason': REASON_B}, ['reason'])
S['SecurityEngagementSummary'] = obj({'public_summary': T('text', minLength=50, maxLength=4000), 'summary_language': T('text', pattern='^[a-z]{2,3}$')},
    ['public_summary', 'summary_language'])
S['PublicSecuritySummaries'] = obj({'format': E('thyron.assurance-summaries/1'), 'summaries': {'type': 'array', 'items': T('json')}}, ['format', 'summaries'],
    'What the website may show: approved summaries of completed engagements; empty until there are any.')

op('get', '/global/security/vulnerability-reports', 'listVulnerabilityReports', 'Vulnerability reports received', 'Global', PLAT_B, resp='VulnerabilityReport', arr=True,
   ws=False, staff=True, source=M22B, query=[q('status', E(*VR_ST), 'Filter')])
op('get', '/global/security/vulnerability-reports/{reportId}', 'getVulnerabilityReport', 'A vulnerability report and its history', 'Global', PLAT_B,
   resp='VulnerabilityReport', ws=False, staff=True, source=M22B)
op('post', '/global/security/vulnerability-reports', 'recordVulnerabilityReport', 'Record a vulnerability report', 'Global', PLAT_B, body='VulnerabilityReportCreate', status='201',
   resp='VulnerabilityReport', ws=False, staff=True, source=M22B, desc='The reporter\'s contact is never written to the audit log and is erased when the report closes.')
op('patch', '/global/security/vulnerability-reports/{reportId}', 'triageVulnerabilityReport', 'Triage a vulnerability report', 'Global', PLAT_B,
   body='VulnerabilityReportUpdate', resp='VulnerabilityReport', ws=False, staff=True, source=M22B, errors=('400', '401', '403', '404', '422', '429'),
   desc='Allowed status changes only (`422`); a duplicate names its original. Every change is logged with its note and audited.')
op('get', '/global/security/engagements', 'listSecurityEngagements', 'Penetration tests and bug bounties', 'Global', PLAT_B, resp='SecurityEngagement', arr=True,
   ws=False, staff=True, source=M22B)
op('post', '/global/security/engagements', 'recordSecurityEngagement', 'Record a security engagement', 'Global', SUPER_B, body='SecurityEngagementCreate',
   resp='SecurityEngagement', ws=False, staff=True, source=M22B)
op('patch', '/global/security/engagements/{engagementId}', 'updateSecurityEngagement', 'Update a security engagement', 'Global', SUPER_B, body='SecurityEngagementUpdate',
   resp='SecurityEngagement', ws=False, staff=True, source=M22B)
op('post', '/global/security/engagements/{engagementId}/summary', 'draftSecurityEngagementSummary', 'Draft the public summary', 'Global', SUPER_B,
   body='SecurityEngagementSummary', resp='SecurityEngagement', ws=False, staff=True, source=M22B, desc='A redraft is unpublished until approved again.')
op('post', '/global/security/engagements/{engagementId}/summary/approve', 'approveSecurityEngagementSummary', 'Approve the public summary', 'Global', SUPER_B,
   body='ReasonOnly', resp='SecurityEngagement', ws=False, staff=True, source=M22B, errors=('400', '401', '403', '404', '409', '429'),
   desc='By a super administrator other than its drafter, for a completed engagement only.')
op('post', '/global/security/engagements/{engagementId}/summary/withdraw', 'withdrawSecurityEngagementSummary', 'Withdraw the public summary', 'Global', SUPER_B,
   body='ReasonOnly', resp='SecurityEngagement', ws=False, staff=True, source=M22B)
op('get', '/global/security/public-summaries', 'getPublicSecuritySummaries', 'Summaries the website may show', 'Global', PLAT_B, resp='PublicSecuritySummaries',
   ws=False, staff=True, source=M22B, desc='The website\'s build reads this (THYRON_WEB_ASSURANCE_SUMMARIES).')
