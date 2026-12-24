# M22 workstream A: the customer trust centre (migrations 0057-0059).
# Executed by generate_openapi.py in its own namespace (op, q, S, paths, T, E, NUL, RO, ref, obj),
# like openapi_m21_integrations.py. Edit here, then regenerate.
M22A = 'M22 A (migrations 0057-0059; review items 201-216)'
MEMBER = ['any_authenticated']
REASON = T('text', minLength=5, maxLength=500)

def raw_response(path, method, status, media, desc, schema=None):
    o = paths[path][method]
    hdr = {'X-Request-Id': {'$ref': '#/components/headers/X-Request-Id'}}
    o['responses'][status] = {'description': desc, 'headers': hdr, 'content': {media: {'schema': schema or {'type': 'string'}}}}

PEOPLE = [q('user_id', T('uuid'), 'Someone the caller oversees (tenant owner: anyone in the tenant; client admin: people of the workspaces they administer). Default: the caller.'),
          q('people', E('all'), '`all`: everyone the caller oversees, and the caller')]

# ------------------------------------------------ security centre
S['SecurityOverview'] = obj({'risk_based_sign_in': T('bool', description='The country switched risk-based sign-in on (feature switch `risk_based_sign_in`).'),
    'passkeys_offered': T('bool', description='Passkeys can be registered here: the country switched `passkeys` on and an identity provider is connected.'),
    'identity_provider': NUL(E('keycloak', 'simulated')), 'country_from_edge': T('bool', description='The deployment names an edge header that carries the caller\'s country.'),
    'recording': T('bool'), 'oversees_others': T('bool')},
    ['risk_based_sign_in', 'passkeys_offered', 'identity_provider', 'country_from_edge', 'recording', 'oversees_others'])
S['SignInEvent'] = obj({'id': RO(T('uuid')), 'user_id': T('uuid'), 'user_name': NUL(T('text')), 'device_id': T('uuid'), 'device': T('text', description='A coarse name such as "Firefox on Linux".'),
    'country': NUL(T('iso2', description='From the deployment\'s edge header only; no geolocation service and no IP address is used or stored.')),
    'methods': T('texts'), 'multi_factor': T('bool'), 'signed_in_at': NUL(T('ts')), 'seen_at': T('ts'),
    'risk': {'type': 'array', 'items': E('new_device', 'unusual_country')}, 'step_up_required': T('bool'), 'step_up_satisfied_at': NUL(T('ts')),
    'revoked_at': NUL(T('ts')), 'revoke_reason': NUL(T('text')), 'revocable_at_identity_provider': T('bool')},
    ['id', 'user_id', 'device_id', 'seen_at', 'risk', 'step_up_required', 'revoked_at'], 'A sign-in session as THYRON first saw it.')
S['KnownDevice'] = obj({'id': RO(T('uuid')), 'user_id': T('uuid'), 'user_name': NUL(T('text')), 'label': T('text'), 'first_seen_at': T('ts'), 'last_seen_at': T('ts'),
    'trusted_at': NUL(T('ts')), 'revoked_at': NUL(T('ts')), 'revoke_reason': NUL(T('text')), 'open_sessions': T('int')},
    ['id', 'user_id', 'label', 'first_seen_at', 'last_seen_at', 'open_sessions'],
    'A device a person signed in from: the browser\'s own random identifier (header `X-Thyron-Device`) or, without one, its coarse name; stored as a hash.')
S['RevocationResult'] = obj({'id': T('uuid'), 'revoked': T('bool'), 'sessions': T('int'),
    'identity_provider': E('ended', 'none', 'not_configured', 'failed', description='Whether the identity provider\'s session was ended too. THYRON refuses the session either way.')},
    ['revoked', 'identity_provider'])
S['RevokeReason'] = obj({'reason': REASON}, ['reason'])
S['BrokerSessions'] = obj({'available': T('bool'), 'sessions': {'type': 'array', 'items': obj({'id': T('text'), 'started_at': NUL(T('ts')), 'last_access_at': NUL(T('ts')),
    'clients': T('texts')}, ['id'])}}, ['available', 'sessions'], 'Live sessions at the identity provider. No IP address is shown.')
S['BrokerSessionRevoke'] = obj({'session_id': T('text', pattern='^[A-Za-z0-9._:-]{1,200}$'), 'user_id': T('uuid'), 'reason': REASON}, ['session_id', 'reason'])
S['PasskeyRemoved'] = obj({'removed': T('bool')}, ['removed'])
S['Passkeys'] = obj({'offered': T('bool'), 'available': T('bool'), 'register_action': NUL(E('webauthn-register')),
    'passkeys': {'type': 'array', 'items': obj({'id': T('text'), 'label': NUL(T('text')), 'created_at': NUL(T('ts')), 'passwordless': T('bool')}, ['id'])}},
    ['offered', 'register_action', 'passkeys'],
    'The caller\'s passkeys (WebAuthn). Registering one happens at the identity provider: the portal starts a sign-in with `kc_action=webauthn-register`.')

op('get', '/security/overview', 'getSecurityOverview', 'What the security centre offers here', 'Identity', MEMBER, resp='SecurityOverview', ws=False, source=M22A)
op('get', '/security/sign-ins', 'listSignIns', 'Sign-in history', 'Identity', MEMBER, resp='SignInEvent', arr=True, ws=False, source=M22A, query=PEOPLE,
   desc='The caller\'s own, or of people they oversee (row-level security). The latest 200.')
op('get', '/security/devices', 'listKnownDevices', 'Devices', 'Identity', MEMBER, resp='KnownDevice', arr=True, ws=False, source=M22A, query=PEOPLE)
op('post', '/security/sign-ins/{signInId}/revoke', 'revokeSignIn', 'End a sign-in session', 'Identity', MEMBER, body='RevokeReason', resp='RevocationResult', ws=False, source=M22A,
   desc='THYRON refuses the session from then on (`401 auth.session_revoked`), and the identity provider\'s session is ended where it is known. Audited.')
op('post', '/security/devices/{deviceId}/revoke', 'revokeKnownDevice', 'Revoke a device', 'Identity', MEMBER, body='RevokeReason', resp='RevocationResult', ws=False, source=M22A,
   desc='Ends every session from the device; the device is no longer trusted, so a sign-in from it is treated as a new device. Audited.')
op('get', '/security/sessions', 'listBrokerSessions', 'Live sessions at the identity provider', 'Identity', MEMBER, resp='BrokerSessions', ws=False, source=M22A,
   query=[PEOPLE[0]])
op('post', '/security/sessions/revoke', 'revokeBrokerSession', 'End a live session at the identity provider', 'Identity', MEMBER, body='BrokerSessionRevoke', resp='RevocationResult',
   ws=False, source=M22A, desc='`409 security.identity_provider_unavailable` where none is connected.')
op('get', '/security/passkeys', 'listPasskeys', 'My passkeys', 'Identity', MEMBER, resp='Passkeys', ws=False, source=M22A,
   desc='Offered only where the country switched `passkeys` on (an owner decision, off by default) and the realm allows them (`--customer-passkeys`).')
op('post', '/security/passkeys/{passkeyId}/remove', 'removePasskey', 'Remove one of my passkeys', 'Identity', MEMBER, body='RevokeReason', resp='PasskeyRemoved', ws=False,
   source=M22A, desc='Audited with the reason.')

# ------------------------------------------------ residency, reports, explainability, audit chain
S['RecordResidency'] = obj({'record_type': NUL(E('case', 'evidence', 'content_version', 'observation')), 'record_id': NUL(T('uuid')),
    'placed': T('bool', description='The national environment names a data region. When false, nothing is claimed.'),
    'region': NUL(T('text')), 'national_environment': NUL(T('text')), 'deployment': NUL(T('text')), 'deployment_mode': NUL(T('text')),
    'files': NUL(obj({'store': T('text'), 'region': NUL(T('text'))})), 'served_from_region': NUL(T('text'))},
    ['placed', 'region'], 'Where a record is stored: read from the national environment\'s data region and the deployment, never assumed.')
op('get', '/residency', 'getRecordResidency', 'Where a record is stored', 'Organisation', MEMBER, resp='RecordResidency', ws=True, source=M22A,
   query=[q('record_type', E('case', 'evidence', 'content_version', 'observation'), 'The kind of record'), q('record_id', T('uuid'), 'The record (with record_type)')],
   desc='Without a record, the organisation\'s placement. A record the caller cannot see is `404`.')
op('get', '/compliance/reports/{reportCode}', 'getComplianceReport', 'A compliance report', 'Compliance', ['tenant_owner', 'compliance_officer', 'auditor'], ws=False, source=M22A,
   query=[q('format', E('csv', 'html'), 'csv, or html for the printable page (required)'), q('language', E('en', 'fr', 'ar'), 'The printable page\'s language (required with html)')],
   desc='`reportCode`: `data_subject_requests`, `retention` or `legal_holds`. Watermarked; the file\'s hash is recorded. Audited.')
raw_response('/compliance/reports/{reportCode}', 'get', '200', 'text/csv', 'CSV, or the printable HTML page with `format=html`')
S['AuditChainEvent'] = obj({k: NUL(T('text')) for k in ('chain_id', 'seq', 'tenant_id', 'workspace_id', 'actor_type', 'actor_id', 'action', 'object_type', 'object_id',
    'outcome', 'reason', 'request_id', 'ip_address', 'details', 'occurred_at', 'prev_hash', 'row_hash')}, ['seq', 'prev_hash', 'row_hash'],
    'Every field as text, exactly as hashed (tools/audit-chain-verifier/FORMAT.md).')
S['AuditChainExport'] = obj({'format': E('thyron.audit-chain/1'), 'chain_id': T('uuid'), 'exported_at': T('ts'),
    'segment': obj({'from_seq': T('int'), 'to_seq': T('int'), 'anchor_prev_hash': NUL(T('sha')), 'events': T('int')}),
    'head': obj({'last_seq': NUL(T('int')), 'last_hash': NUL(T('sha'))}),
    'hash': obj({'algorithm': E('sha256'), 'encoding': E('utf-8'), 'separator': E('|'), 'nulls': E('omitted'), 'fields': T('texts')}),
    'events': {'type': 'array', 'items': ref('AuditChainEvent')}, 'export_sha256': T('sha')},
    ['format', 'chain_id', 'segment', 'head', 'hash', 'events', 'export_sha256'])
op('get', '/compliance/audit-chain/export', 'exportAuditChain', 'Export a verifiable segment of the audit chain', 'Compliance', ['compliance_officer', 'auditor'],
   resp='AuditChainExport', ws=False, source=M22A,
   query=[q('from_seq', T('int', minimum=1), 'First sequence number (default: 10 000 before to_seq)'), q('to_seq', T('int', minimum=1), 'Last sequence number (default: the head)')],
   desc='At most 50 000 events. Check it offline with `tools/audit-chain-verifier` (TypeScript or Python). The server checks it too; a mismatch raises THY-MON-61.')
S['AlertExplanation'] = obj({'alert_id': T('uuid'), 'generated_by': T('text'), 'severity': T('text'), 'title': T('text'), 'created_at': T('ts'),
    'rule': NUL(T('json')), 'matched': {'type': 'array', 'items': obj({'kind': T('text'), 'value': NUL(T('text')), 'hidden': T('bool')}, ['kind'])},
    'source': NUL(T('json'))}, ['alert_id', 'rule', 'matched', 'source'],
    'Why an alert fired: the rule (through the indicator it raised, never by code alone), the matched terms and the source. Only rows the reader may see.')
op('get', '/intelligence/alerts/{alertId}/explanation', 'explainAlert', 'Why this alert fired', 'Intelligence', ['analyst', 'case_investigator', 'incident_coordinator'],
   resp='AlertExplanation', source=M22A)
L3 = obj({'en': T('text'), 'fr': T('text'), 'ar': T('text')}, ['en', 'fr', 'ar'])
S['ProblemExplanation'] = obj({'code': T('text'), 'known': T('bool'), 'plain': L3, 'rule': L3, 'next': L3, 'reference': T('text'),
    'who': E('you', 'administrator', 'compliance', 'thyron', 'nobody'), 'languages': T('texts')}, ['code', 'known'],
    'A plain-language reading of a problem code, in every language the applications support. An unknown code is answered as unknown, never guessed.')
op('get', '/explanations/problem', 'explainProblem', 'Why was this request refused?', 'Organisation', MEMBER, resp='ProblemExplanation', ws=False, source=M22A,
   query=[q('code', T('text', pattern=r'^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$'), 'The problem code (required)')])

# ------------------------------------------------ ethics review
USE_CASES = E('coordinated_activity', 'forensic_web_capture', 'individual_watchlists', 'guest_access')
S['EthicsReview'] = obj({'id': RO(T('uuid')), 'use_case': USE_CASES, 'purpose': T('text'), 'safeguards': T('text'), 'reviewers': {'type': 'array', 'items': T('uuid')},
    'requested_by': T('uuid'), 'requested_by_name': NUL(T('text')), 'requested_at': T('ts'), 'valid_until': NUL(T('date')),
    'status': E('in_review', 'approved', 'rejected', 'withdrawn'), 'conditions': NUL(T('text')), 'decided_at': NUL(T('ts')), 'withdrawn_at': NUL(T('ts')),
    'withdraw_reason': NUL(T('text')), 'decisions': {'type': 'array', 'items': T('json')}, 'in_force': T('bool')}, ['id', 'use_case', 'status'])
S['EthicsReviews'] = obj({'settings': T('json'), 'use_cases': T('texts'), 'reviews': {'type': 'array', 'items': ref('EthicsReview')}}, ['settings', 'reviews'])
S['EthicsReviewCreate'] = obj({'use_case': USE_CASES, 'purpose': T('text', minLength=20, maxLength=4000), 'safeguards': T('text', minLength=20, maxLength=4000),
    'reviewers': {'type': 'array', 'minItems': 1, 'maxItems': 7, 'items': T('uuid')}, 'valid_until': T('date')}, ['use_case', 'purpose', 'safeguards', 'reviewers'])
S['EthicsReviewDecision'] = obj({'decision': E('approve', 'reject'), 'comment': T('text', minLength=5, maxLength=2000), 'conditions': T('text', minLength=5, maxLength=2000)},
    ['decision', 'comment'])
S['EthicsReviewStatus'] = obj({'id': T('uuid'), 'status': E('in_review', 'approved', 'rejected', 'withdrawn')}, ['id', 'status'])
ETHICS = ('An extra gate before a sensitive use case is switched on (coordinated-activity detection, forensic web capture, watchlists of individuals, guest access); '
          'it never replaces the country\'s own rules. Without an approved review, switching on is `403 ethics.review_required`.')
op('get', '/compliance/ethics-reviews', 'listEthicsReviews', 'Ethics reviews', 'Compliance', MEMBER, resp='EthicsReviews', ws=False, source=M22A, desc=ETHICS)
op('post', '/compliance/ethics-reviews', 'requestEthicsReview', 'Ask for an ethics review', 'Compliance', ['tenant_owner'], body='EthicsReviewCreate', resp='EthicsReview',
   ws=False, source=M22A, desc='Named reviewers, in the configured reviewer roles (national configuration `ethics_review`), at least the configured number; never the requester.')
op('post', '/compliance/ethics-reviews/{reviewId}/decision', 'decideEthicsReview', 'Decide an ethics review', 'Compliance', MEMBER, body='EthicsReviewDecision',
   resp='EthicsReviewStatus', ws=False, source=M22A, desc='Named reviewers only. Every reviewer must approve; one rejection rejects.')
op('post', '/compliance/ethics-reviews/{reviewId}/withdraw', 'withdrawEthicsReview', 'Withdraw an ethics review', 'Compliance', ['tenant_owner', 'compliance_officer'],
   body='RevokeReason', resp='EthicsReviewStatus', ws=False, source=M22A,
   desc='No new switch-on or use is admitted from then on; what is already on stays on until it is switched off.')

# ------------------------------------------------ transparency and policies (customer read)
S['TransparencyReport'] = obj({'id': T('uuid'), 'period_start': T('date'), 'period_end': T('date'), 'environment_id': NUL(T('uuid')), 'environment_name': NUL(T('text')),
    'figures': T('json'), 'records': T('int'), 'published_at': T('ts')}, ['id', 'period_start', 'period_end', 'figures', 'records'])
S['TransparencyReports'] = obj({'publishing': T('bool'), 'cadence': NUL(T('text')), 'reports': {'type': 'array', 'items': ref('TransparencyReport')}}, ['publishing', 'reports'])
op('get', '/transparency/reports', 'listTransparencyReports', 'THYRON\'s transparency reports', 'Organisation', MEMBER, resp='TransparencyReports', ws=False, source=M22A,
   desc='Only records approved for publication are counted; nothing is shown until publishing is switched on.')
S['PolicyInForce'] = obj({'id': T('uuid'), 'policy_kind': E('privacy', 'acceptable_use', 'ai_use'), 'language': T('lang'), 'version': T('int'), 'legal_text': T('text'),
    'summary': T('text'), 'legal_text_sha256': T('sha'), 'effective_from': T('date'), 'approved_at': T('ts'), 'country_specific': T('bool')},
    ['id', 'policy_kind', 'language', 'version', 'legal_text', 'summary'], 'A plain-language summary beside the legal text; the legal text prevails.')
op('get', '/policies', 'listPoliciesInForce', 'Policies in force', 'Organisation', MEMBER, resp='PolicyInForce', arr=True, ws=False, source=M22A)

# ------------------------------------------------ staff: transparency and policy documents
SUPER = ['platform_super_admin']
PLATFORM = ['platform_super_admin', 'platform_operator']
S['TransparencyState'] = obj({'settings': NUL(T('json')), 'requests': {'type': 'array', 'items': T('json')}, 'reports': {'type': 'array', 'items': ref('TransparencyReport')}},
    ['requests', 'reports'])
S['TransparencyRequestCreate'] = obj({'environment_id': T('uuid'), 'received_on': T('date'),
    'authority_kind': E('court', 'law_enforcement', 'intelligence_service', 'regulator', 'government_body', 'other'),
    'request_type': E('customer_data', 'content_removal', 'account_restriction', 'disclosure_of_staff_access', 'other'),
    'legal_basis_cited': T('bool'), 'internal_reference': T('text', minLength=3, maxLength=200, description='Never published.')},
    ['environment_id', 'received_on', 'authority_kind', 'request_type', 'legal_basis_cited', 'internal_reference'])
S['TransparencyRequestRecorded'] = obj({'id': T('uuid'), 'outcome': E('pending'), 'publication': E('not_decided')}, ['id', 'outcome', 'publication'])
S['TransparencyOutcome'] = obj({'outcome': E('complied', 'partially_complied', 'refused', 'withdrawn'),
    'refusal_ground': E('no_legal_basis', 'overbroad', 'not_held', 'outside_jurisdiction', 'customer_rights', 'other'), 'customer_notified': T('bool')}, ['outcome'])
S['TransparencyPublication'] = obj({'approve': T('bool'), 'note': T('text', minLength=5, maxLength=1000)}, ['approve', 'note'])
S['TransparencyPublishing'] = obj({'enabled': T('bool'), 'cadence': E('quarterly', 'half_yearly', 'yearly'), 'reason': T('text', minLength=5, maxLength=1000)}, ['enabled', 'reason'])
S['TransparencyReportCreate'] = obj({'period_start': T('date'), 'period_end': T('date'), 'environment_id': T('uuid')}, ['period_start', 'period_end'])
S['PolicyDocument'] = obj({'id': T('uuid'), 'policy_kind': T('text'), 'language': T('text'), 'environment_id': NUL(T('uuid')), 'version': T('int'), 'summary': T('text'),
    'legal_text_sha256': T('sha'), 'effective_from': T('date'), 'written_by': T('uuid'), 'approved_by': NUL(T('uuid')), 'approved_at': NUL(T('ts'))},
    ['id', 'policy_kind', 'language', 'version'])
S['PolicyDocumentCreate'] = obj({'policy_kind': E('privacy', 'acceptable_use', 'ai_use'), 'language': T('lang'), 'environment_id': T('uuid'),
    'legal_text': T('text', minLength=50, maxLength=200000), 'summary': T('text', minLength=20, maxLength=8000), 'effective_from': T('date')},
    ['policy_kind', 'language', 'legal_text', 'summary', 'effective_from'])
op('get', '/global/transparency', 'getTransparencyStaff', 'Transparency records', 'Global', PLATFORM, resp='TransparencyState', ws=False, staff=True, source=M22A)
op('post', '/global/transparency/requests', 'recordTransparencyRequest', 'Record a government request', 'Global', PLATFORM, body='TransparencyRequestCreate',
   resp='TransparencyRequestRecorded', status='201', ws=False, staff=True, source=M22A, desc='Unpublished until a second super administrator approves its publication.')
op('post', '/global/transparency/requests/{requestId}/outcome', 'recordTransparencyOutcome', 'Record the outcome of a government request', 'Global', PLATFORM,
   body='TransparencyOutcome', ws=False, staff=True, source=M22A)
op('post', '/global/transparency/requests/{requestId}/publication', 'decideTransparencyPublication', 'Approve or withhold publication', 'Global', SUPER,
   body='TransparencyPublication', ws=False, staff=True, source=M22A, desc='Not by whoever recorded it.')
op('post', '/global/transparency/settings', 'setTransparencyPublishing', 'Switch publishing on or off', 'Global', SUPER, body='TransparencyPublishing', ws=False, staff=True,
   source=M22A, desc='Off until configured.')
op('post', '/global/transparency/reports', 'publishTransparencyReport', 'Publish a transparency report', 'Global', SUPER, body='TransparencyReportCreate',
   resp='TransparencyReport', status='201', ws=False, staff=True, source=M22A, desc='For an ended period whose every request has a publication decision.')
op('get', '/global/policy-documents', 'listPolicyDocuments', 'Policy documents', 'Global', PLATFORM, resp='PolicyDocument', arr=True, ws=False, staff=True, source=M22A)
op('post', '/global/policy-documents', 'writePolicyDocument', 'Write a policy version', 'Global', SUPER, body='PolicyDocumentCreate', resp='PolicyDocument', status='201',
   ws=False, staff=True, source=M22A)
op('post', '/global/policy-documents/{documentId}/approve', 'approvePolicyDocument', 'Approve a policy version', 'Global', SUPER, resp='PolicyDocument', ws=False, staff=True,
   source=M22A, desc='By someone other than its writer; the version is never changed afterwards.')
