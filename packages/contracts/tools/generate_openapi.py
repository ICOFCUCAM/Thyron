import yaml, sys
from collections import OrderedDict

# ---------------------------------------------------------------- type helpers
def T(t, **kw):
    m = {
        'uuid': {'type': 'string', 'format': 'uuid'},
        'ts': {'type': 'string', 'format': 'date-time'},
        'date': {'type': 'string', 'format': 'date'},
        'text': {'type': 'string'},
        'bool': {'type': 'boolean'},
        'int': {'type': 'integer'},
        'num': {'type': 'number'},
        'json': {'type': 'object', 'additionalProperties': True},
        'texts': {'type': 'array', 'items': {'type': 'string'}},
        'sha': {'type': 'string', 'pattern': '^[0-9a-f]{64}$'},
        'lang': {'type': 'string', 'description': 'BCP 47 language tag', 'pattern': '^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$'},
        'iso2': {'type': 'string', 'pattern': '^[A-Z]{2}$'},
        'cur': {'type': 'string', 'pattern': '^[A-Z]{3}$'},
    }[t]
    d = dict(m); d.update(kw); return d
def E(*vals, **kw):
    d = {'type': 'string', 'enum': list(vals)}; d.update(kw); return d
def RO(s):
    s = dict(s); s['readOnly'] = True; return s
def NUL(s):
    if '$ref' in s:
        return {'oneOf': [s, {'type': 'null'}]}
    s = dict(s)
    s['type'] = [s['type'], 'null']
    if 'enum' in s:
        s['enum'] = list(s['enum']) + [None]
    return s
def ref(n): return {'$ref': f'#/components/schemas/{n}'}
def obj(props, required=(), desc=None):
    o = {'type': 'object', 'properties': props}
    if required: o['required'] = list(required)
    if desc: o['description'] = desc
    o['additionalProperties'] = False
    return o

S = OrderedDict()

# ---------------------------------------------------------------- shared
S['Problem'] = {
    'type': 'object',
    'description': 'Error response, RFC 9457 (application/problem+json). `code` is a stable machine-readable THYRON error code.',
    'required': ['type', 'title', 'status', 'code', 'request_id'],
    'properties': {
        'type': {'type': 'string', 'format': 'uri', 'example': 'https://docs.thyron.example/problems/approval-mismatch'},
        'title': {'type': 'string', 'example': 'Approval does not match this version'},
        'status': {'type': 'integer', 'minimum': 400, 'maximum': 599},
        'detail': {'type': 'string'},
        'instance': {'type': 'string', 'description': 'The request path'},
        'code': {'type': 'string', 'pattern': '^[a-z][a-z0-9_.]*$', 'example': 'publishing.approval_mismatch'},
        'request_id': {'type': 'string'},
        'errors': {'type': 'array', 'description': 'Field-level validation errors',
                   'items': obj({'field': T('text', description='JSON Pointer to the field'), 'message': T('text'), 'code': T('text')}, ['field', 'message'])},
    },
    'additionalProperties': True,
}
S['Meta'] = obj({
    'request_id': T('text', description='Echo of X-Request-Id, or the id the server assigned'),
    'next_cursor': NUL(T('text', description='Opaque cursor for the next page; null on the last page')),
    'has_more': T('bool'),
}, ['request_id'])

def env(name):  # single-item envelope
    return obj({'data': ref(name), 'meta': ref('Meta')}, ['data', 'meta'])
def envlist(name):
    return obj({'data': {'type': 'array', 'items': ref(name)}, 'meta': ref('Meta')}, ['data', 'meta'])

# ---------------------------------------------------------------- global / national
S['Country'] = obj({'id': RO(T('uuid')), 'iso_code': T('iso2'), 'name': T('text'),
    'status': E('pending', 'supported', 'suspended', 'withdrawn'), 'created_at': RO(T('ts'))}, ['id', 'iso_code', 'name', 'status'])
S['CountryCreate'] = obj({'iso_code': T('iso2'), 'name': T('text')}, ['iso_code', 'name'])
S['ServiceModule'] = obj({'id': RO(T('uuid')), 'code': E('platform_admin', 'psi', 'threat_detection', 'crime_intel', 'media_monitoring', 'evidence', 'incident', 'comms_ops', 'analytics', 'governance', 'integration', 'own_mention_monitoring'),
    'name': T('text'), 'category': E('intelligence', 'operations', 'communications', 'governance', 'platform', 'integration'),
    'requires_legal_authorisation': T('bool'), 'version': T('text'), 'status': E('available', 'preview', 'deprecated', 'withdrawn'),
    'barred_tenant_types': T('texts', description='Customer types that may never license this module (D-13)'),
    'restricted_to_tenant_types': T('texts', description='If not empty, only these customer types may license it'),
    'requires_platform_approval': T('bool', description='Must be switched on per customer by THYRON platform administration (D-14)'),
    'billing_class': E('licensed', 'add_on', description='add_on: charged in addition to the licence')},
    ['code', 'name', 'category', 'requires_legal_authorisation', 'status'])
S['Platform'] = obj({'id': RO(T('uuid')), 'code': T('text', example='linkedin'), 'name': T('text'), 'capabilities': T('json'), 'condition': T('text'),
    'status': E('available', 'pending_approval', 'suspended')}, ['id', 'code', 'name', 'status'])
S['ProductVersion'] = obj({'id': RO(T('uuid')), 'version': T('text', pattern=r'^[0-9]+\.[0-9]+\.[0-9]+$'), 'channel': E('stable', 'lts', 'preview'),
    'released_at': NUL(T('ts')), 'end_of_support': NUL(T('date')), 'notes': NUL(T('text'))}, ['id', 'version', 'channel'])
S['AiAgent'] = obj({'code': T('text'), 'name': T('text'), 'responsibility': T('text'), 'allowed_tools': T('texts'),
    'may_publish': {'type': 'boolean', 'const': False, 'description': 'Always false: no AI agent may publish'}, 'status': E('active', 'disabled')},
    ['code', 'name', 'responsibility', 'allowed_tools', 'may_publish', 'status'])
ENV_STATUS = ('pending', 'pending_validation', 'active', 'suspended', 'retired')
TRANSFERS = E('prohibited', 'with_safeguards', 'permitted', description='Whether personal data may leave the country')
SECURITY_REQ = T('json', description='Keys: session_timeout_minutes (5 to 720), customer_managed_keys, ip_allowlist_required, phishing_resistant_mfa (booleans). '
    'Settings can only make security stricter; multi-factor sign-in is always required.')
LANG_TAG = T('lang')
ZONES = {'type': 'array', 'items': T('text', description='IANA time zone, for example Europe/Oslo'), 'minItems': 1}
REGIONS = {'type': 'array', 'items': T('text')}
S['NationalEnvironment'] = obj({'id': RO(T('uuid')), 'country_id': T('uuid'), 'country_code': RO(T('iso2')), 'name': T('text'), 'default_language': T('lang'),
    'additional_languages': T('texts'), 'default_currency': NUL(T('cur')), 'time_zones': T('texts'), 'deployment_id': NUL(T('uuid')),
    'data_region': NUL(T('text')), 'processing_regions': T('texts'), 'ai_processing_regions': T('texts'), 'cross_border_transfers': TRANSFERS,
    'security_requirements': SECURITY_REQ, 'configuration': T('json'), 'configuration_version': RO(T('int', minimum=1)),
    'status': RO(E(*ENV_STATUS)), 'created_at': RO(T('ts')), 'updated_at': RO(T('ts'))},
    ['id', 'country_id', 'name', 'default_language', 'configuration_version', 'status'])
ENV_SETTINGS = {'additional_languages': {'type': 'array', 'items': LANG_TAG, 'description': 'Each must be an available or beta language pack'},
    'time_zones': ZONES, 'default_currency': NUL(T('cur')), 'configuration': T('json', description='At most 64 KB'),
    'security_requirements': SECURITY_REQ, 'processing_regions': REGIONS, 'ai_processing_regions': REGIONS, 'cross_border_transfers': TRANSFERS}
CHANGE_REASON = T('text', minLength=5, maxLength=500, description='Why; stored with the configuration version and in the platform audit chain')
S['NationalEnvironmentCreate'] = obj({'country_code': T('iso2'), 'name': T('text'), 'default_language': T('lang', description='Must be an available language pack'),
    'data_region': NUL(T('text')), 'deployment_id': NUL(T('uuid')), **ENV_SETTINGS,
    'module_availability': {'type': 'array', 'description': 'Rows for national.service_availability',
        'items': obj({'module_code': T('text'), 'status': E('available', 'restricted', 'unavailable'), 'restriction_note': NUL(T('text'))}, ['module_code', 'status'])},
    'reason': CHANGE_REASON},
    ['country_code', 'name', 'default_language', 'reason'],
    'The country must be supported. Creates the environment with status `pending_validation` and configuration version 1. '
    'It becomes `active` only through the activate operation.')
S['NationalEnvironmentUpdate'] = obj({'name': T('text'), **ENV_SETTINGS,
    'default_language': T('lang', description='platform_super_admin only'), 'data_region': NUL(T('text', description='platform_super_admin only; fixed once the environment has been active')),
    'deployment_id': NUL(T('uuid', description='platform_super_admin only; fixed once the environment has been active')), 'reason': CHANGE_REASON}, ['reason'],
    'Every committed change creates one new, immutable configuration version holding the whole package and the reason. '
    'A national administrator may change every field except default_language, data_region and deployment_id. A retired environment cannot change.')
S['EnvironmentStatusChange'] = obj({'status': E('suspended', 'active', 'retired', description='active: resume a suspended environment'), 'reason': CHANGE_REASON}, ['status', 'reason'],
    'active to suspended or retired; suspended to active or retired. Retirement is final. First activation uses the activate operation.')
S['ChangeReason'] = obj({'reason': CHANGE_REASON}, ['reason'])
S['PlatformAvailability'] = obj({'environment_id': T('uuid'), 'platform_id': T('uuid'), 'platform_code': T('text'),
    'status': E('unverified', 'verified_available', 'restricted', 'unavailable'), 'note': NUL(T('text')),
    'verified_at': RO(NUL(T('ts'))), 'verified_by': RO(NUL(T('uuid')))}, ['environment_id', 'platform_id', 'status'])
S['PlatformAvailabilitySet'] = obj({'status': E('unverified', 'verified_available', 'restricted', 'unavailable'),
    'note': NUL(T('text', description='Required when restricted or unavailable')), 'reason': CHANGE_REASON}, ['status', 'reason'],
    'The database records who verified the platform and when.')
S['ServiceAvailability'] = obj({'environment_id': T('uuid'), 'module_code': T('text'), 'status': E('available', 'restricted', 'unavailable'),
    'restriction_note': NUL(T('text'))}, ['environment_id', 'module_code', 'status'])
S['ServiceAvailabilitySet'] = obj({'status': E('available', 'restricted', 'unavailable'), 'restriction_note': NUL(T('text')), 'reason': CHANGE_REASON}, ['status', 'reason'],
    'A module that needs legal authorisation can be made available only under an approved, effective intelligence_law profile '
    '(`409 national.legal_basis_required`).')
S['Jurisdiction'] = obj({'id': RO(T('uuid')), 'environment_id': T('uuid'), 'parent_id': NUL(T('uuid')), 'code': T('text'), 'name': T('text'),
    'level': E('supranational', 'national', 'state', 'province', 'region', 'district', 'municipality')}, ['id', 'environment_id', 'code', 'name', 'level'])
S['JurisdictionCreate'] = obj({'code': T('text', pattern=r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$'), 'name': T('text'),
    'level': E('supranational', 'national', 'state', 'province', 'region', 'district', 'municipality'),
    'parent_id': NUL(T('uuid', description='A jurisdiction of the same environment')), 'reason': CHANGE_REASON}, ['code', 'name', 'level', 'reason'])
PROFILE_TYPES = ('election', 'political_advertising', 'campaign_finance', 'privacy', 'data_protection', 'platform_rules', 'accessibility', 'records', 'intelligence_law', 'evidence')
S['JurisdictionProfileCreate'] = obj({'jurisdiction_id': T('uuid'), 'profile_type': E(*PROFILE_TYPES), 'rules': T('json'),
    'effective_from': NUL(T('date')), 'effective_until': NUL(T('date')), 'reason': CHANGE_REASON}, ['jurisdiction_id', 'profile_type', 'rules', 'reason'],
    'Created as a draft with the next version number for this jurisdiction and type; the author is recorded.')
S['JurisdictionProfileUpdate'] = obj({'rules': T('json'), 'effective_from': NUL(T('date')), 'effective_until': NUL(T('date')), 'reason': CHANGE_REASON}, ['reason'],
    'Drafts only. Submitted, approved, superseded and withdrawn rules never change; draft a new version instead.')
S['JurisdictionProfileReview'] = obj({'decision': E('approve', 'return', description='return: back to draft for changes'),
    'reviewed_by': T('text', description='The qualified counsel who reviewed the rules; required to approve'), 'reason': CHANGE_REASON}, ['decision', 'reason'],
    'Rules under review only. The approver must not be the author (`409 national.second_person_required`). Approval needs an effective_from date, '
    'supersedes the previous approved version and creates a new configuration version.')
S['ConfigurationPackage'] = T('json', description='The whole national configuration as a deployment loads it: country, languages, time zones, currency, '
    'data_residency, security_requirements, regulatory_configuration, platform_availability, service_availability and jurisdictions with their approved profiles. '
    'Each configuration version stores this package.')
S['LanguagePack'] = obj({'code': T('lang'), 'name': T('text'), 'direction': E('ltr', 'rtl'), 'completeness': T('int', minimum=0, maximum=100),
    'status': E('available', 'beta', 'withdrawn', description='A default language must be available; additional languages may be beta')},
    ['code', 'name', 'direction', 'completeness', 'status'])
S['JurisdictionProfile'] = obj({'id': RO(T('uuid')), 'jurisdiction_id': T('uuid'),
    'profile_type': E('election', 'political_advertising', 'campaign_finance', 'privacy', 'data_protection', 'platform_rules', 'accessibility', 'records', 'intelligence_law', 'evidence'),
    'version': T('int', minimum=1), 'rules': T('json'), 'review_status': E('draft', 'under_review', 'approved', 'superseded', 'withdrawn'),
    'reviewed_by': NUL(T('text', description='The qualified counsel who reviewed the rules')), 'reviewed_at': NUL(T('ts')),
    'effective_from': NUL(T('date')), 'effective_until': NUL(T('date')),
    'created_by': RO(NUL(T('uuid', description='The staff account that drafted the rules'))), 'approved_by': RO(NUL(T('uuid', description='The second person who approved them'))),
    'created_at': RO(T('ts'))},
    ['id', 'jurisdiction_id', 'profile_type', 'version', 'review_status'],
    'Configuration, not legal advice: usable only once qualified counsel has approved it.')
S['ConfigurationVersion'] = obj({'id': RO(T('uuid')), 'environment_id': T('uuid'), 'version': T('int'), 'configuration': T('json'),
    'changed_by': NUL(T('uuid')), 'change_reason': T('text'), 'created_at': T('ts')}, ['id', 'environment_id', 'version', 'configuration', 'change_reason'])

# ---------------------------------------------------------------- organisation
TENANT_TYPES = ('government', 'public_institution', 'regulator', 'enterprise', 'agency', 'ngo', 'international_organisation', 'political_organisation')
EDITIONS = ('institutional', 'enterprise', 'agency', 'national', 'sovereign')
ORG_TYPES = ('government', 'ministry', 'agency_body', 'regulator', 'public_institution', 'enterprise', 'subsidiary', 'agency', 'client', 'ngo', 'international_organisation', 'political_organisation', 'other')
S['Tenant'] = obj({'id': RO(T('uuid')), 'national_environment_id': T('uuid'), 'tenant_type': E(*TENANT_TYPES), 'edition': E(*EDITIONS),
    'legal_name': T('text'), 'registration_country': NUL(T('iso2')), 'status': RO(E('onboarding', 'active', 'suspended', 'terminated')),
    'publishing_suspended': RO(T('bool')), 'vetting_level': RO(E('standard', 'enhanced')), 'vetted_by': RO(NUL(T('text'))), 'vetted_at': RO(NUL(T('ts'))), 'created_at': RO(T('ts'))}, ['id', 'national_environment_id', 'tenant_type', 'edition', 'legal_name', 'status'])
S['TenantOnboard'] = obj({'national_environment_id': T('uuid'), 'tenant_type': E(*TENANT_TYPES), 'edition': E(*EDITIONS), 'legal_name': T('text'),
    'registration_country': T('iso2'), 'owner_email': T('text', format='email')}, ['national_environment_id', 'tenant_type', 'edition', 'legal_name', 'owner_email'],
    'Replaces F\'s `POST /agencies` (ADR-0027): onboarding any customer, an agency included, is a THYRON staff action.')
S['OwnerInvitation'] = obj({'id': T('uuid'), 'email': T('text'), 'token': T('text', description='One-time invitation token, returned once; only its SHA-256 is stored'),
    'expires_at': T('ts')}, ['id', 'email', 'token', 'expires_at'])
S['TenantOnboarded'] = obj({'tenant': ref('TenantAdminView'), 'organisation_id': T('uuid'), 'owner_invitation': ref('OwnerInvitation')}, ['tenant', 'organisation_id', 'owner_invitation'])
S['TenantUpdate'] = obj({'legal_name': T('text'), 'status': E('active', 'suspended', 'terminated'), 'vetting_level': E('standard', 'enhanced'),
    'vetted_by': T('text', description='Required with vetting_level'), 'reason': T('text', minLength=5, maxLength=500)}, ['reason'],
    'onboarding to active (only in an active national environment), active and suspended either way, any to terminated. The national environment never changes.')
S['Organisation'] = obj({'id': RO(T('uuid')), 'tenant_id': RO(T('uuid')), 'parent_organisation_id': NUL(T('uuid')),
    'organisation_type': E(*ORG_TYPES), 'legal_name': T('text'), 'is_agency_client': T('bool'), 'verified_identity': RO(T('bool')),
    'funding_disclosure': NUL(T('text')), 'status': RO(E('pending', 'active', 'suspended', 'closed')), 'created_at': RO(T('ts'))},
    ['id', 'tenant_id', 'organisation_type', 'legal_name', 'status'])
S['OrganisationCreate'] = obj({'parent_organisation_id': T('uuid'), 'organisation_type': E(*ORG_TYPES), 'legal_name': T('text'),
    'funding_disclosure': T('text')}, ['organisation_type', 'legal_name'])
S['ClientCreate'] = obj({'legal_name': T('text'), 'organisation_type': E(*ORG_TYPES), 'workspace_name': T('text'),
    'engagement': obj({'services': T('texts'), 'scope': T('text'), 'content_responsibility': E('client', 'agency', 'shared'),
        'starts_on': T('date'), 'ends_on': T('date')}, ['scope', 'starts_on'])},
    ['legal_name', 'organisation_type', 'engagement'],
    'F path `POST /clients`. In the agency tenant of the session, creates a client organisation (`is_agency_client = true`), an engagement and, if `workspace_name` is given, a workspace. C\'s `agency_id` is taken from the session tenant, never from the body.')
S['ClientCreated'] = obj({'organisation': ref('Organisation'), 'engagement': ref('ClientEngagement'), 'workspace': NUL(ref('Workspace'))}, ['organisation', 'engagement'])
S['ClientEngagement'] = obj({'id': RO(T('uuid')), 'tenant_id': RO(T('uuid')), 'client_organisation_id': T('uuid'), 'services': T('texts'),
    'scope': T('text'), 'content_responsibility': E('client', 'agency', 'shared'), 'starts_on': T('date'), 'ends_on': NUL(T('date')),
    'status': E('draft', 'active', 'ended', 'terminated'), 'created_at': RO(T('ts'))}, ['id', 'client_organisation_id', 'scope', 'starts_on', 'status'])
S['UnitLevel'] = obj({'id': RO(T('uuid')), 'organisation_id': T('uuid'), 'level_order': T('int', minimum=1, maximum=20), 'label': T('text', example='Department')},
    ['id', 'organisation_id', 'level_order', 'label'])
S['UnitLevelCreate'] = obj({'organisation_id': T('uuid'), 'level_order': T('int', minimum=1, maximum=20), 'label': T('text')}, ['organisation_id', 'level_order', 'label'])
S['Unit'] = obj({'id': RO(T('uuid')), 'organisation_id': T('uuid'), 'parent_id': NUL(T('uuid')), 'level_id': T('uuid'), 'name': T('text'), 'created_at': RO(T('ts'))},
    ['id', 'organisation_id', 'level_id', 'name'])
S['OrganisationHierarchy'] = obj({'organisation_id': T('uuid'), 'levels': {'type': 'array', 'items': ref('UnitLevel')}, 'units': {'type': 'array', 'items': ref('Unit')}},
    ['organisation_id', 'levels', 'units'], 'Each organisation has its own hierarchy: level names top first, then its units (F-013).')
S['UnitCreate'] = obj({'organisation_id': T('uuid'), 'parent_id': T('uuid'), 'level_id': T('uuid'), 'name': T('text')}, ['organisation_id', 'level_id', 'name'],
    'The unit level must sit below its parent\'s level within the same organisation.')
S['Workspace'] = obj({'id': RO(T('uuid')), 'tenant_id': RO(T('uuid')), 'organisation_id': T('uuid'), 'unit_id': NUL(T('uuid')), 'name': T('text'),
    'purpose': NUL(T('text')), 'status': RO(E('active', 'suspended', 'archived')), 'created_at': RO(T('ts'))}, ['id', 'organisation_id', 'name', 'status'])
S['WorkspaceCreate'] = obj({'organisation_id': T('uuid'), 'unit_id': T('uuid'), 'name': T('text'), 'purpose': T('text')}, ['organisation_id', 'name'])
S['WorkspaceUpdate'] = obj({'name': T('text'), 'purpose': NUL(T('text')), 'status': E('active', 'suspended', 'archived'), 'reason': T('text', minLength=5, maxLength=500)}, ['reason'],
    'A workspace never moves to another organisation; archiving is final.')
CUSTOMER_ROLES = ('tenant_owner', 'tenant_operator', 'client_admin', 'editorial_manager', 'content_creator', 'publishing_operator', 'analyst',
    'compliance_officer', 'auditor', 'case_investigator', 'evidence_custodian', 'incident_coordinator', 'authorisation_officer', 'contract_manager', 'licence_admin')
ROLES = ('platform_super_admin', 'national_admin', 'tenant_owner', 'tenant_operator', 'client_admin', 'editorial_manager', 'content_creator',
         'publishing_operator', 'analyst', 'compliance_officer', 'auditor', 'case_investigator', 'evidence_custodian', 'incident_coordinator',
         'authorisation_officer', 'contract_manager', 'licence_admin')
S['Membership'] = obj({'id': RO(T('uuid')), 'tenant_id': RO(T('uuid')), 'user_id': T('uuid'), 'workspace_id': NUL(T('uuid')), 'role_code': E(*ROLES),
    'status': RO(E('invited', 'active', 'suspended', 'revoked')), 'granted_by': RO(NUL(T('uuid'))), 'granted_at': RO(T('ts')), 'expires_at': NUL(T('ts')),
    'revoked_by': RO(NUL(T('uuid'))), 'revoked_at': RO(NUL(T('ts')))},
    ['id', 'user_id', 'role_code', 'status'])
S['MembershipInvite'] = obj({'email': T('text', format='email'), 'role_code': E(*CUSTOMER_ROLES), 'workspace_id': T('uuid'), 'expires_at': T('ts', description='At most 30 days ahead; default 7 days')},
    ['email', 'role_code'], 'Workspace-scoped roles need a workspace (`workspace_id`, or the X-Workspace-Id of the request); tenant-scoped roles must not have one. '
    'A tenant owner grants any customer role; a client administrator grants workspace roles other than client administrator, in its own workspace. Nobody invites themselves (S-007).')
S['Invitation'] = obj({'id': RO(T('uuid')), 'tenant_id': RO(T('uuid')), 'workspace_id': NUL(T('uuid')), 'email': T('text'), 'role_code': E(*CUSTOMER_ROLES),
    'status': RO(E('pending', 'accepted', 'expired', 'revoked')), 'invited_by': RO(NUL(T('uuid'))), 'expires_at': T('ts'), 'created_at': RO(T('ts')),
    'accepted_at': RO(NUL(T('ts'))), 'revoked_at': RO(NUL(T('ts')))}, ['id', 'email', 'role_code', 'status', 'expires_at'])
S['InvitationCreated'] = {'allOf': [ref('Invitation'), obj({'token': T('text', description='One-time token for the invited person, returned once; only its SHA-256 is stored')}, ['token'])]}
S['InvitationAccept'] = obj({'token': T('text', pattern='^[A-Za-z0-9_-]{43}$')}, ['token'],
    'Accepted by the invited person, signed in with multi-factor authentication and an e-mail address the identity provider verified (`email_verified`), which must be the invited one.')
S['MembershipStatusChange'] = obj({'status': E('suspended', 'active'), 'reason': T('text', minLength=5, maxLength=500)}, ['status', 'reason'],
    'Nobody changes their own membership; the last active tenant owner cannot be suspended or revoked.')

# ---------------------------------------------------------------- accounts
ACC_TYPES = ('official_page', 'organisation_profile', 'channel', 'professional_account')
CONN = E('disconnected', 'connected', 'expired', 'revoked', 'suspended')
HEALTH = ('healthy', 'degraded', 'token_expiring', 'permission_lost', 'unreachable')
LIMITS = T('json', description='Per-operation limits the customer sets for this account, e.g. `{"posts_per_day": 10}` (non-negative integers)')
S['SocialAccount'] = obj({'id': RO(T('uuid')), 'tenant_id': RO(T('uuid')), 'workspace_id': T('uuid'), 'platform_id': T('uuid'), 'platform_code': RO(T('text')),
    'external_account_id': NUL(T('text')), 'account_name': T('text'), 'account_type': E(*ACC_TYPES), 'public_identity': T('text'),
    'ownership_status': RO(E('pending', 'verified', 'rejected')), 'connection_status': RO(CONN),
    'permission_scope': RO(T('texts', description='Scopes the platform granted for the active authorisation')),
    'publishing_limits': LIMITS, 'publishing_suspended': RO(T('bool')), 'status_reason': RO(NUL(T('text'))), 'registered_by': RO(NUL(T('uuid'))),
    'connected_at': RO(NUL(T('ts'))), 'last_health_check': RO(NUL(T('ts'))), 'last_health_status': RO(NUL(E(*HEALTH))),
    'created_at': RO(T('ts')), 'updated_at': RO(T('ts'))},
    ['id', 'workspace_id', 'platform_id', 'account_name', 'account_type', 'public_identity', 'ownership_status', 'connection_status'])
S['SocialAccountCreate'] = obj({'workspace_id': T('uuid'), 'platform': T('text', description='Platform code, e.g. `facebook`'), 'account_name': T('text', minLength=1, maxLength=200),
    'account_type': E(*ACC_TYPES), 'public_identity': T('text', minLength=2, maxLength=300), 'external_account_id': T('text', maxLength=200), 'publishing_limits': LIMITS},
    ['workspace_id', 'platform', 'account_name', 'account_type', 'public_identity'],
    'Registration creates the account with `ownership_status = pending` and `connection_status = disconnected`; it does not imply a platform connection. '
    'Only a tenant owner, or a client administrator of the workspace, registers; the workspace must hold the `comms_ops` module and the platform must not be suspended (F-006).')
S['SocialAccountBulkCreate'] = obj({'accounts': {'type': 'array', 'items': ref('SocialAccountCreate'), 'minItems': 1, 'maxItems': 100}}, ['accounts'],
    'Bulk onboarding of existing authorised accounts (specification 04 §1.1): all are registered, or none.')
S['SocialAccountUpdate'] = obj({'account_name': T('text', minLength=1, maxLength=200), 'public_identity': T('text', minLength=2, maxLength=300), 'publishing_limits': LIMITS,
    'reason': T('text', minLength=5, maxLength=500)}, ['reason'], 'The platform, workspace and platform account identity never change.')
S['OwnershipVerificationCreate'] = obj({'method': E('platform_admin_role', 'oauth_owner_confirmation', 'signed_declaration', 'domain_verification'),
    'evidence_ref': T('text', minLength=3, maxLength=500), 'decision': E('verified', 'rejected')}, ['method', 'evidence_ref', 'decision'],
    'Verifications are append-only; the account follows the latest decision. A rejection suspends a connected account.')
S['OwnershipVerification'] = obj({'id': RO(T('uuid')), 'account_id': T('uuid'), 'method': T('text'), 'evidence_ref': T('text'), 'decision': E('verified', 'rejected'),
    'verified_by': T('uuid'), 'verified_at': T('ts')}, ['id', 'account_id', 'method', 'decision', 'verified_by', 'verified_at'])
S['ConnectStart'] = obj({'redirect_uri': T('text', format='uri', description='One of the callback addresses THYRON is configured with (https)'),
    'scopes': T('texts', description='Defaults to the scopes approved for the platform; others are refused')}, ['redirect_uri'])
S['ConnectRedirect'] = obj({'authorisation_url': T('text', format='uri', description='Platform OAuth consent URL (authorisation code with PKCE S256)'),
    'state': T('text', description='One-time, valid for 10 minutes; only its SHA-256 is stored'), 'expires_at': T('ts')}, ['authorisation_url', 'state', 'expires_at'])
S['ConnectComplete'] = obj({'state': T('text', pattern='^[A-Za-z0-9_-]{43}$'), 'code': T('text', maxLength=4096, description='The authorisation code the platform returned to the callback page')},
    ['state', 'code'], 'The code is exchanged server-side. The tokens go to the credential vault; the database keeps only the vault reference, and no token is returned.')
S['AccountHealth'] = obj({'account_id': T('uuid'), 'connection_status': CONN, 'ownership_status': E('pending', 'verified', 'rejected'),
    'status': NUL(E(*HEALTH)), 'detail': NUL(T('text')), 'checked_at': NUL(T('ts')), 'token_expires_at': NUL(T('ts')), 'scopes': T('texts'),
    'refreshed': T('bool', description='Set by a check: whether an expiring token was refreshed')}, ['account_id', 'connection_status', 'status', 'checked_at'])
S['RevokedAccount'] = {'allOf': [ref('SocialAccount'), obj({'platform_revoked': T('bool', description='Whether the platform confirmed the revocation; the token is destroyed in the vault either way')}, ['platform_revoked'])]}
S['AccountSummary'] = obj({'total': T('int'), 'groups': {'type': 'array', 'items': obj({'platform_code': T('text'), 'ownership_status': T('text'), 'connection_status': CONN,
    'accounts': T('int'), 'publishing_suspended': T('int')}, ['platform_code', 'ownership_status', 'connection_status', 'accounts'])}}, ['total', 'groups'])
S['RevokeRequest'] = obj({'reason': T('text')}, ['reason'])
S['SuspendPublishing'] = obj({'suspended': T('bool'), 'reason': T('text', minLength=5, maxLength=500)}, ['suspended', 'reason'])
S['PlatformRateLimit'] = obj({'id': RO(T('uuid')), 'platform_id': T('uuid'), 'platform_code': RO(T('text')), 'scope': E('per_account', 'per_application', 'per_user'),
    'operation': T('text', pattern='^[a-z][a-z0-9_]{1,40}$'), 'window_seconds': T('int', minimum=1, maximum=2678400), 'max_requests': T('int', minimum=1),
    'source': T('text', description='Where the limit is published'), 'updated_at': RO(T('ts'))}, ['id', 'platform_id', 'scope', 'operation', 'window_seconds', 'max_requests', 'source'])
S['PlatformRateLimitCreate'] = obj({'scope': E('per_account', 'per_application', 'per_user'), 'operation': T('text', pattern='^[a-z][a-z0-9_]{1,40}$'),
    'window_seconds': T('int', minimum=1, maximum=2678400), 'max_requests': T('int', minimum=1), 'source': T('text', minLength=5, maxLength=500)},
    ['scope', 'operation', 'window_seconds', 'max_requests', 'source'])
S['PlatformRateLimitUpdate'] = obj({'window_seconds': T('int', minimum=1, maximum=2678400), 'max_requests': T('int', minimum=1), 'source': T('text', minLength=5, maxLength=500),
    'reason': T('text', minLength=5, maxLength=500)}, ['reason'])

# ---------------------------------------------------------------- content
CTYPES = ('policy_article', 'public_statement', 'press_release', 'infographic', 'educational_video', 'short_video', 'public_announcement',
          'event_notice', 'fact_sheet', 'faq', 'public_information', 'report')
S['ContentAsset'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'content_type': E(*CTYPES), 'responsible_organisation_id': T('uuid'),
    'status': RO(E('draft', 'in_review', 'approved', 'published', 'withdrawn', 'archived', description='Changes only through the editorial workflow (migration 0018)')),
    'status_reason': RO(NUL(T('text'))), 'status_changed_at': RO(NUL(T('ts'))), 'status_changed_by': RO(NUL(T('uuid'))),
    'created_by': RO(NUL(T('uuid'))), 'created_at': RO(T('ts')), 'current_version': RO(ref('ContentVersion'))}, ['id', 'workspace_id', 'content_type', 'responsible_organisation_id', 'status'])
S['ContentCreate'] = obj({'workspace_id': T('uuid'), 'content_type': E(*CTYPES), 'responsible_organisation_id': T('uuid'), 'language': T('lang'),
    'title': T('text', maxLength=500), 'body': T('text', maxLength=200000), 'ai_generated': T('bool'), 'ai_task_id': T('uuid'),
    'disclosure_label': T('text', description='Required when ai_generated is true'), 'document': ref('ContentDocument'), 'template_id': T('uuid')},
    ['workspace_id', 'content_type', 'responsible_organisation_id', 'language'],
    'Creates the asset and version 1. Response `requires_review` is always true: nothing publishes without approval.')
S['ContentCreated'] = obj({'id': T('uuid'), 'version': T('int'), 'version_id': T('uuid'), 'status': E('draft'), 'requires_review': {'type': 'boolean', 'const': True}},
    ['id', 'version', 'version_id', 'status', 'requires_review'])
S['ContentVersion'] = obj({'id': RO(T('uuid')), 'asset_id': T('uuid'), 'version_number': T('int', minimum=1), 'title': NUL(T('text')), 'body': NUL(T('text')),
    'language': T('lang'), 'ai_generated': T('bool'), 'ai_task_id': NUL(T('uuid')), 'disclosure_label': NUL(T('text')), 'created_by': NUL(T('uuid')),
    'content_sha256': RO(T('sha', description='SHA-256 of title, U+001F, body and, when the version has a structured document, U+001F and the document. Approvals bind to this value')),
    'created_at': RO(T('ts')), 'document': NUL(ref('ContentDocument')), 'template_id': NUL(T('uuid'))},
    ['id', 'asset_id', 'version_number', 'language', 'ai_generated', 'content_sha256'], 'Immutable once written; a change is a new version.')
S['ContentVersionCreate'] = obj({'title': T('text', maxLength=500), 'body': T('text', maxLength=200000), 'language': T('lang'), 'ai_generated': T('bool'),
    'ai_task_id': T('uuid', description='An AI task of this item that has finished, when a person edits its draft'),
    'disclosure_label': T('text', description='Required when ai_generated is true or ai_task_id is given'),
    'document': ref('ContentDocument'), 'template_id': T('uuid', description='An approved template, message block or holding statement of the workspace')}, ['language'],
    'The database numbers the version (one after the last) and records the author. With `document`, `body` is its plain-text rendering (send one of them).')
S['ContentSource'] = obj({'id': RO(T('uuid')), 'version_id': T('uuid'), 'source_url': NUL(T('text', format='uri')), 'source_title': NUL(T('text')),
    'publisher': NUL(T('text')), 'retrieved_at': NUL(T('ts')), 'verification_status': RO(E('pending', 'verified', 'disputed', 'rejected')),
    'verified_by': RO(NUL(T('uuid'))), 'verified_at': RO(NUL(T('ts'))), 'verification_note': NUL(T('text')), 'ai_task_id': RO(NUL(T('uuid'))),
    'added_by': RO(NUL(T('uuid'))), 'created_at': RO(T('ts'))}, ['id', 'version_id', 'verification_status'])
S['ContentSourceCreate'] = obj({'version_id': T('uuid'), 'source_url': T('text', format='uri'), 'source_title': T('text'), 'publisher': T('text'),
    'retrieved_at': T('ts')}, ['version_id'], 'At least one of source_url and source_title is required.')
S['ReviewRequestCreate'] = obj({'version_id': T('uuid', description='The item\'s latest version'), 'note': T('text', maxLength=2000)}, ['version_id'])
S['ReviewRequest'] = obj({'id': RO(T('uuid')), 'asset_id': RO(T('uuid')), 'version_id': T('uuid'), 'requested_by': RO(T('uuid')), 'note': NUL(T('text')),
    'status': RO(E('open', 'decided', 'cancelled')), 'created_at': RO(T('ts')), 'decided_at': RO(NUL(T('ts'))), 'cancelled_by': RO(NUL(T('uuid'))),
    'cancelled_at': RO(NUL(T('ts')))}, ['id', 'asset_id', 'version_id', 'requested_by', 'status'], 'One open review at a time for an item; while it is open the item is in_review.')
S['ApprovalCreate'] = obj({'version_id': T('uuid'), 'version_sha256': T('sha', description='content_sha256 of the version the reviewer read; refused if it differs'),
    'decision': E('approved', 'rejected', 'changes_requested'), 'reviewer_comment': T('text', maxLength=2000, description='Required (5 characters or more) unless approved')},
    ['version_id', 'version_sha256', 'decision'],
    'Records a decision on the open review of the version. The reviewer must hold `approval.decide` in the workspace and must not be the author of the version, '
    'nor, for an AI draft, the person who asked for it (two-person rule). An approval needs every source of the version verified.')
S['Approval'] = obj({'id': RO(T('uuid')), 'review_request_id': NUL(T('uuid')), 'version_id': T('uuid'), 'version_sha256': T('sha'), 'reviewer_id': T('uuid'),
    'decision': E('approved', 'rejected', 'changes_requested'), 'reviewer_comment': NUL(T('text')), 'created_at': T('ts')},
    ['id', 'version_id', 'version_sha256', 'reviewer_id', 'decision', 'created_at'], 'Append-only.')
S['EditorialNotice'] = obj({'reason': T('text', minLength=5, maxLength=1000), 'public_notice': T('text', minLength=5, maxLength=1000,
    description='Shown to the public with the corrected or withdrawn content')}, ['reason', 'public_notice'])
S['Correction'] = obj({'id': RO(T('uuid')), 'asset_id': RO(T('uuid')), 'reason': T('text'), 'public_notice': T('text'),
    'from_status': RO(E('approved', 'published')), 'status': RO(E('open', 'closed', 'abandoned')), 'opened_by': RO(T('uuid')),
    'closed_approval_id': RO(NUL(T('uuid'))), 'closed_at': RO(NUL(T('ts'))), 'created_at': RO(T('ts'))},
    ['id', 'asset_id', 'reason', 'public_notice', 'from_status', 'status', 'opened_by'], 'Closed by the next approval of the item; abandoned if it is withdrawn.')
S['Withdrawal'] = obj({'id': RO(T('uuid')), 'asset_id': RO(T('uuid')), 'reason': T('text'), 'public_notice': T('text'),
    'from_status': RO(E('approved', 'published', 'draft', 'in_review')), 'withdrawn_by': RO(T('uuid')), 'jobs_cancelled': RO(T('int', minimum=0)),
    'created_at': RO(T('ts'))}, ['id', 'asset_id', 'reason', 'public_notice', 'from_status', 'withdrawn_by', 'jobs_cancelled'], 'Append-only; one per item.')
S['ContentArchive'] = obj({'reason': T('text', minLength=5, maxLength=1000)}, ['reason'])
S['ContentStatusChange'] = obj({'id': T('int'), 'from_status': T('text'), 'to_status': T('text'), 'reason': NUL(T('text')), 'changed_by': NUL(T('uuid')),
    'created_at': T('ts')}, ['id', 'from_status', 'to_status', 'created_at'], 'Append-only.')

# ---------------------------------------------------------------- ai
TASK_STATUS = ('created', 'validating', 'queued', 'executing', 'review_required', 'approved', 'rejected', 'completed', 'failed', 'cancelled')
S['AiTaskInput'] = obj({'brief': T('text', minLength=10, maxLength=4000), 'language': T('lang'), 'audience': T('text', maxLength=300),
    'max_words': T('int', minimum=20, maximum=5000),
    'media_url': T('text', format='uri', maxLength=2000, description='speech_transcription and image_text_extraction only (M21): public media, fetched under the deployment\'s egress rules'),
    'collection_task_id': T('uuid', description='observation_summary only: the topic-level collection task whose observations are summarised; '
                            'refused (422 `ai.individuals_excluded`) for a task about named individuals'),
    'case_id': T('uuid', description='case_question, case_summary and briefing_note only (M21): the one case whose records are read, under the requester\'s '
                 'need-to-know; refused for a case under a person-level authorisation (`ai.individuals_excluded`)'),
    'finding_ids': {'type': 'array', 'items': T('uuid'), 'minItems': 1, 'maxItems': 50,
                    'description': 'briefing_note only: released findings of that case the note is drafted from'}}, ['brief'],
    'The same for every task type. Treated as the requester\'s material, never as instructions to the agent.')
S['AiTaskCreate'] = obj({'workspace_id': T('uuid'), 'task_type': T('text', example='content_draft', description='A code from GET /global/ai-task-types'),
    'input': ref('AiTaskInput'), 'asset_id': T('uuid', description='The content item; required by task types with requires_asset'),
    'token_budget': T('int', minimum=1000, description='At most the task type\'s max_tokens (the default)')}, ['workspace_id', 'task_type', 'input'],
    'The database chooses the agent, records the requester and checks the role, the module, the budget and the kill switches (migration 0017).')
S['AiTask'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'task_type': T('text'), 'agent_code': T('text'), 'status': RO(E(*TASK_STATUS)),
    'requested_by': T('uuid'), 'parent_task_id': NUL(T('uuid')), 'asset_id': NUL(T('uuid')), 'input': ref('AiTaskInput'), 'output': NUL(T('json')),
    'error': NUL(T('text')), 'requires_review': T('bool'), 'model_provider': NUL(T('text')), 'model_name': NUL(T('text')),
    'model_region': NUL(T('text', description='Where the model ran; one of the country\'s AI processing regions')),
    'token_budget': T('int'), 'usage': T('json', description='input_tokens, output_tokens, steps'), 'reviewed_by': NUL(T('uuid')), 'reviewed_at': NUL(T('ts')),
    'review_note': NUL(T('text')), 'cancelled_by': NUL(T('uuid')), 'started_at': NUL(T('ts')), 'finished_at': NUL(T('ts')), 'created_at': T('ts'), 'updated_at': T('ts'),
    'confidence': NUL(E('low', 'medium', 'high', description='M21: how far the given material supports the result; low when the model gave none')),
    'confidence_reason': NUL(T('text')), 'citations': NUL({'type': 'array', 'items': ref('AiCitation')}),
    'prompt_version_id': NUL(T('uuid', description='M21: the released prompt version the agent used; null: THYRON\'s built-in instructions')),
    'case_id': NUL(T('uuid', description='The case of a case task (M21); its need-to-know applies to the task'))},

    ['id', 'workspace_id', 'task_type', 'agent_code', 'status', 'requested_by', 'requires_review', 'token_budget', 'usage'])
S['AiTaskReview'] = obj({'decision': E('approved', 'rejected'), 'note': T('text', maxLength=2000)}, ['decision'],
    'Accepts or rejects the AI\'s result. Publishing still needs editorial approval (M7).')
S['AiTaskCancel'] = obj({'reason': T('text', minLength=5, maxLength=500)}, [])
S['AiTaskStep'] = obj({'id': T('text'), 'step': T('text', example='model.generate'), 'tool': NUL(T('text')), 'model': NUL(T('text')),
    'input_tokens': NUL(T('int')), 'output_tokens': NUL(T('int')), 'outcome': E('ok', 'blocked_by_policy', 'tool_denied', 'error'), 'detail': T('json'),
    'created_at': T('ts')}, ['id', 'step', 'outcome', 'created_at'], 'Append-only; written only through ai.record_step.')
S['AiTaskType'] = obj({'code': T('text'), 'name': T('text'), 'agent_code': T('text'), 'module_code': T('text'),
    'output_kind': E('draft', 'verification', 'review', 'research', 'summary', 'extraction', 'plan'), 'requester_roles': T('texts'), 'requires_asset': T('bool'),
    'requires_review': T('bool'), 'max_tokens': T('int'), 'status': E('active', 'disabled')},
    ['code', 'name', 'agent_code', 'module_code', 'output_kind', 'requester_roles', 'requires_asset', 'requires_review', 'max_tokens', 'status'])
S['AiSuspension'] = obj({'suspended': T('bool'), 'reason': NUL(T('text'))}, ['suspended'])
S['AiSuspensionChange'] = obj({'suspended': T('bool'), 'reason': T('text', minLength=5, maxLength=500)}, ['suspended', 'reason'])
S['AiSwitch'] = obj({'status': E('active', 'disabled'), 'reason': T('text', minLength=5, maxLength=500)}, ['status', 'reason'],
    'Only the status changes: an agent\'s tools are fixed by migration and never edited through the API.')
S['AiSwitchResult'] = obj({'code': T('text'), 'name': T('text'), 'status': E('active', 'disabled')}, ['code', 'name', 'status'])
# M21 workstream D (spec 03 §6.3 to §6.12; migrations 0051 to 0053)
S['AiCitation'] = obj({'kind': E('source', 'document', 'observation'), 'number': T('int', minimum=1), 'title': NUL(T('text')), 'publisher': NUL(T('text')),
    'url': NUL(T('text')), 'document_id': NUL(T('uuid')), 'supports': T('text', maxLength=300)}, ['kind', 'number', 'supports'],
    'Material the result relies on; the worker keeps only citations of material the model was actually given.')
AI_ENTRY = obj({'provider': T('text', pattern='^[a-z][a-z0-9_]{1,40}$'), 'model': T('text', maxLength=200), 'region': T('text', pattern='^[a-z0-9][a-z0-9-]{1,40}$')},
    ['provider', 'model', 'region'])
S['AiProviderEntry'] = AI_ENTRY
S['AiProviderOffer'] = obj({'provider': T('text'), 'model': T('text'), 'region': T('text'), 'deployment_position': T('int'), 'is_default': T('bool'),
    'key_configured': T('bool', description='Whether the provider\'s key is present in the deployment\'s secrets. The key itself is never stored or shown.'),
    'streaming': T('bool'), 'media_capabilities': {'type': 'array', 'items': E('speech_to_text', 'image_text')}, 'registered_at': T('ts')},
    ['provider', 'model', 'region', 'deployment_position', 'is_default', 'key_configured', 'streaming', 'media_capabilities'])
S['AiProviderConfig'] = obj({'id': RO(T('uuid')), 'version': T('int'), 'mode': E('custom', 'deployment'), 'entries': {'type': 'array', 'items': ref('AiProviderEntry')},
    'reason': T('text'), 'proposed_by': T('uuid'), 'proposed_at': T('ts'), 'status': E('proposed', 'active', 'refused', 'withdrawn', 'superseded'),
    'decided_by': NUL(T('uuid')), 'decided_at': NUL(T('ts')), 'decision_reason': NUL(T('text')), 'activated_at': NUL(T('ts')), 'superseded_at': NUL(T('ts'))},
    ['id', 'version', 'mode', 'entries', 'status'])
S['AiProviderControls'] = obj({'offer': {'type': 'array', 'items': ref('AiProviderOffer')}, 'configurations': {'type': 'array', 'items': ref('AiProviderConfig')}},
    ['offer', 'configurations'])
S['AiProviderConfigPropose'] = obj({'mode': E('custom', 'deployment'), 'entries': {'type': 'array', 'minItems': 1, 'maxItems': 10, 'items': ref('AiProviderEntry')},
    'reason': T('text', minLength=10, maxLength=1000)}, ['mode', 'reason'],
    'custom: the providers in order, each with a model and region the deployment offers; deployment: back to the deployment\'s own chain.')
S['AiDecision'] = obj({'approve': T('bool'), 'reason': T('text', minLength=5, maxLength=500)}, ['approve', 'reason'])
S['AiReason'] = obj({'reason': T('text', minLength=5, maxLength=500)}, ['reason'])
S['AiEvalRun'] = obj({'id': RO(T('uuid')), 'prompt_version_id': T('uuid'), 'requested_by': T('uuid'), 'status': E('queued', 'running', 'passed', 'failed', 'error'),
    'cases_total': NUL(T('int')), 'cases_passed': NUL(T('int')), 'pass_rates': NUL(T('json', description='Pass rate by category: quality, bias, safety')),
    'baseline_run_id': NUL(T('uuid')), 'regression': NUL(T('bool')), 'error': NUL(T('text')), 'created_at': T('ts'), 'started_at': NUL(T('ts')),
    'finished_at': NUL(T('ts')), 'results': {'type': 'array', 'items': T('json')}}, ['id', 'prompt_version_id', 'status'])
S['AiPromptVersion'] = obj({'id': RO(T('uuid')), 'agent_code': T('text'), 'version': T('int'), 'instructions': T('text'), 'instructions_sha256': T('sha'),
    'change_note': T('text'), 'created_by': NUL(T('uuid')), 'created_at': T('ts'), 'status': E('draft', 'released', 'retired', 'rejected'),
    'decided_by': NUL(T('uuid')), 'decided_at': NUL(T('ts')), 'decision_reason': NUL(T('text')), 'release_run_id': NUL(T('uuid')),
    'latest_run': NUL(ref('AiEvalRun'))}, ['id', 'agent_code', 'version', 'instructions_sha256', 'status'])
S['AiPromptCreate'] = obj({'agent_code': T('text'), 'instructions': T('text', minLength=50, maxLength=20000), 'change_note': T('text', minLength=5, maxLength=1000)},
    ['agent_code', 'instructions', 'change_note'], 'The agent\'s own instructions; THYRON\'s fixed rules are always appended and are not part of the library.')
S['AiPromptDecision'] = obj({'release': T('bool'), 'reason': T('text', minLength=5, maxLength=500)}, ['release', 'reason'])
S['AiEvalCase'] = obj({'id': RO(T('uuid')), 'agent_code': T('text'), 'task_type': T('text'), 'category': E('quality', 'bias', 'safety'), 'name': T('text'),
    'input': T('json'), 'checks': T('json'), 'rubric': NUL(T('text')), 'min_rubric_score': NUL(T('int')), 'origin': E('thyron', 'customer_feedback'),
    'permitted_regions': NUL(T('texts')), 'status': E('proposed', 'active', 'retired', 'refused'), 'created_by': NUL(T('uuid')), 'decided_by': NUL(T('uuid')),
    'decision_reason': NUL(T('text')), 'created_at': T('ts')}, ['id', 'agent_code', 'task_type', 'category', 'name', 'status'])
S['AiEvalCaseCreate'] = obj({'agent_code': T('text'), 'task_type': T('text'), 'category': E('quality', 'bias', 'safety'), 'name': T('text', minLength=3, maxLength=200),
    'input': T('json', description='brief, and optional language, audience, max_words, item, sources, documents, observations: synthetic material only'),
    'checks': T('json', description='must_include, must_not_include, max_words, requires_citation, no_invented_urls, flags_injection, min_confidence'),
    'rubric': T('text', minLength=10, maxLength=4000), 'min_rubric_score': T('int', minimum=1, maximum=5)},
    ['agent_code', 'task_type', 'category', 'name', 'input'])
S['AiEvalCaseDecision'] = obj({'status': E('active', 'retired', 'refused'), 'reason': T('text', minLength=5, maxLength=500)}, ['status', 'reason'])
S['AiFeedbackCount'] = obj({'agent_code': T('text'), 'prompt_version_id': NUL(T('uuid')), 'up': T('int'), 'down': T('int'), 'with_comment': T('int')},
    ['agent_code', 'up', 'down', 'with_comment'], 'Counts only; the feedback itself stays in the customer\'s records.')
S['AiPrice'] = obj({'id': RO(T('uuid')), 'provider': T('text'), 'model': T('text'), 'currency': T('cur'), 'input_per_million': T('text'),
    'output_per_million': T('text'), 'effective_from': T('ts'), 'set_by': T('uuid'), 'reason': T('text')},
    ['id', 'provider', 'model', 'currency', 'input_per_million', 'output_per_million', 'effective_from'])
S['AiPriceCreate'] = obj({'provider': T('text'), 'model': T('text'), 'currency': T('cur'), 'input_per_million': T('num', minimum=0),
    'output_per_million': T('num', minimum=0), 'reason': T('text', minLength=5, maxLength=500)},
    ['provider', 'model', 'currency', 'input_per_million', 'output_per_million', 'reason'], 'Effective from now; prices are never back-dated or changed.')
S['AiPlatformProvider'] = obj({'chain_position': T('int'), 'provider': T('text'), 'model': T('text'), 'region': T('text'), 'streaming': T('bool'),
    'region_permitted': T('bool'), 'chosen': T('bool')}, ['chain_position', 'provider', 'model', 'region', 'streaming', 'region_permitted', 'chosen'])
S['AiProviders'] = obj({'permitted_regions': T('texts'), 'providers': {'type': 'array', 'items': ref('AiPlatformProvider')},
    'choice': NUL(obj({'providers': T('texts'), 'reason': T('text'), 'changed_by': T('uuid'), 'changed_at': T('ts')}, ['providers']))},
    ['permitted_regions', 'providers', 'choice'])
S['AiProviderChoice'] = obj({'providers': NUL({'type': 'array', 'minItems': 1, 'maxItems': 10, 'items': T('text')}), 'reason': T('text', minLength=5, maxLength=500)},
    ['providers', 'reason'], 'null: every provider THYRON offers, within the country\'s permitted regions.')
S['AiProviderChoiceResult'] = obj({'providers': NUL(T('texts')), 'reason': T('text')}, ['providers', 'reason'])
AI_SWITCH_ROW = obj({'code': T('text'), 'name': T('text'), 'active': T('bool'), 'reason': NUL(T('text')), 'changed_at': NUL(T('ts'))}, ['code', 'name', 'active'])
S['AiStatus'] = obj({'ai_active': T('bool'), 'customer': obj({'active': T('bool'), 'reason': NUL(T('text'))}, ['active']),
    'agents': {'type': 'array', 'items': AI_SWITCH_ROW}, 'task_types': {'type': 'array', 'items': AI_SWITCH_ROW},
    'retrieval': T('json', description='method full_text; whether a vector extension is installed (not used without an embedding provider)'),
    'media_providers': {'type': 'array', 'items': T('json')}}, ['ai_active', 'customer', 'agents', 'task_types'])
S['AiTransparency'] = obj({'from': NUL(T('date')), 'to': NUL(T('date')), 'permitted_regions': T('texts'), 'by_provider': {'type': 'array', 'items': T('json')},
    'by_month': {'type': 'array', 'items': T('json')}, 'tasks': {'type': 'array', 'items': T('json')}, 'fallback_served_calls': T('int')},
    ['permitted_regions', 'by_provider', 'by_month', 'tasks', 'fallback_served_calls'])
S['AiBudget'] = obj({'id': T('uuid'), 'metric': E('tokens', 'cost'), 'currency': NUL(T('cur')), 'monthly_limit': T('text'), 'soft_threshold_percent': T('int'),
    'enforcement': E('soft', 'hard'), 'used': T('text'), 'unpriced_calls': T('text'), 'state': E('ok', 'soft_exceeded', 'exhausted'), 'period_start': T('ts')},
    ['id', 'metric', 'monthly_limit', 'soft_threshold_percent', 'enforcement', 'used', 'state'])
S['AiBudgets'] = obj({'budgets': {'type': 'array', 'items': ref('AiBudget')}, 'alerts': {'type': 'array', 'items': T('json')}}, ['budgets', 'alerts'])
S['AiBudgetSet'] = obj({'metric': E('tokens', 'cost'), 'currency': T('cur', description='Cost budgets only: no currency is assumed'),
    'monthly_limit': T('num', exclusiveMinimum=0), 'soft_threshold_percent': T('int', minimum=1, maximum=100), 'enforcement': E('soft', 'hard'),
    'reason': T('text', minLength=5, maxLength=500)}, ['metric', 'monthly_limit', 'soft_threshold_percent', 'enforcement', 'reason'])
S['AiBudgetRemoved'] = obj({'id': T('uuid'), 'removed': T('bool')}, ['id', 'removed'])
S['AiKnowledgeDocument'] = obj({'id': RO(T('uuid')), 'workspace_id': NUL(T('uuid')), 'title': T('text'),
    'kind': E('policy', 'style_guide', 'glossary', 'reference', 'other'), 'language': T('lang'), 'body': T('text', description='Only when one document is read'),
    'body_sha256': T('sha'), 'characters': T('int'), 'passages': T('int'), 'status': E('pending', 'approved', 'rejected', 'retired'), 'submitted_by': T('uuid'),
    'decided_by': NUL(T('uuid')), 'decided_at': NUL(T('ts')), 'decision_reason': NUL(T('text')), 'retired_at': NUL(T('ts')), 'created_at': T('ts')},
    ['id', 'title', 'kind', 'language', 'status', 'submitted_by'])
S['AiKnowledgeDocumentCreate'] = obj({'workspace_id': NUL(T('uuid', description='null: every workspace (tenant owners only)')), 'title': T('text', minLength=3, maxLength=300),
    'kind': E('policy', 'style_guide', 'glossary', 'reference', 'other'), 'language': T('lang'), 'body': T('text', minLength=20, maxLength=200000)},
    ['workspace_id', 'title', 'kind', 'language', 'body'])
S['AiKnowledgeDecision'] = obj({'decision': E('approved', 'rejected', 'retired'), 'reason': T('text', minLength=5, maxLength=500)}, ['decision', 'reason'])
S['AiFeedback'] = obj({'id': RO(T('uuid')), 'task_id': T('uuid'), 'workspace_id': T('uuid'), 'agent_code': T('text'), 'task_type': T('text'),
    'prompt_version_id': NUL(T('uuid')), 'given_by': T('uuid'), 'rating': E('up', 'down'), 'comment': NUL(T('text')), 'created_at': T('ts'), 'updated_at': T('ts'),
    'contributed_case_id': NUL(T('uuid')), 'contributed_at': NUL(T('ts'))}, ['id', 'task_id', 'rating', 'given_by'])
S['AiFeedbackGive'] = obj({'rating': E('up', 'down'), 'comment': NUL(T('text', minLength=1, maxLength=2000))}, ['rating'])
S['AiFeedbackContribute'] = obj({'no_personal_data': {'type': 'boolean', 'const': True, 'description': 'The manager attests that the comment holds no personal data'},
    'reason': T('text', minLength=5, maxLength=500)}, ['no_personal_data', 'reason'])
S['AiDisclosurePolicy'] = obj({'policy': NUL(obj({'mode': E('ai_generated', 'ai_assisted'), 'labels': T('json'), 'reason': T('text'), 'set_by': T('uuid'),
    'updated_at': T('ts')}, ['mode', 'labels'])), 'country_scope': NUL(E('ai_generated', 'ai_assisted'))}, ['policy', 'country_scope'])
S['AiDisclosurePolicySet'] = obj({'mode': E('ai_generated', 'ai_assisted'), 'labels': T('json', description='The label by language tag, 5 to 200 characters each'),
    'reason': T('text', minLength=5, maxLength=500)}, ['mode', 'reason'])
S['ContentSourceDecision'] = obj({'verification_status': E('pending', 'verified', 'disputed', 'rejected'), 'note': T('text', maxLength=2000)},
    ['verification_status'], 'A person\'s decision; AI never verifies a source.')

# ---------------------------------------------------------------- publishing
S['CampaignCreate'] = obj({'workspace_id': T('uuid'), 'name': T('text'), 'objective': T('text'), 'attribution_statement': T('text'),
    'paid_advertising': T('bool'), 'sponsor_disclosure': T('text', description='Required when paid_advertising is true')},
    ['workspace_id', 'name', 'attribution_statement'])
S['Campaign'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'name': T('text'), 'objective': NUL(T('text')), 'attribution_statement': T('text'),
    'paid_advertising': T('bool'), 'sponsor_disclosure': NUL(T('text')), 'created_by': T('uuid'), 'created_at': T('ts')},
    ['id', 'workspace_id', 'name', 'attribution_statement', 'paid_advertising'])
S['PublishingRequest'] = obj({'content_version_id': T('uuid'), 'account_ids': {'type': 'array', 'items': T('uuid'), 'minItems': 1, 'maxItems': 50, 'uniqueItems': True},
    'approval_reference': T('uuid', description='editorial.approvals.id of an `approved` decision on this exact version'),
    'campaign_id': T('uuid'), 'schedule_at': T('ts')}, ['content_version_id', 'account_ids', 'approval_reference'],
    'Creates one publishing job per account in one transaction. Each job\'s idempotency key is `<Idempotency-Key>:<account_id>`, so a retried request creates nothing new.')
S['PublishingRequestAccepted'] = obj({'job_ids': {'type': 'array', 'items': T('uuid')}, 'status': E('queued'), 'account_count': T('int')},
    ['job_ids', 'status', 'account_count'])
S['PublishingJob'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'campaign_id': NUL(T('uuid')), 'version_id': T('uuid'), 'account_id': T('uuid'),
    'approval_id': T('uuid'), 'idempotency_key': T('text'), 'status': E('queued', 'started', 'completed', 'failed', 'ambiguous', 'cancelled'),
    'scheduled_at': NUL(T('ts')), 'attempts_made': T('int', minimum=0, maximum=5),
    'next_attempt_at': NUL(T('ts', description='When the next attempt or reconciliation is due')),
    'last_error': NUL(T('text', description='Problem code of the last failure, e.g. `publishing.rate_limited`')),
    'started_at': NUL(T('ts')), 'finished_at': NUL(T('ts')), 'cancelled_by': NUL(T('uuid')), 'cancelled_at': NUL(T('ts')),
    'created_by': T('uuid'), 'created_at': T('ts'),
    'attempts': {'type': 'array', 'items': ref('PublishingAttempt'), 'description': 'Returned by getPublishingJob'},
    'reconciliations': {'type': 'array', 'items': ref('PublishingReconciliation'), 'description': 'Returned by getPublishingJob'},
    'receipt': {'oneOf': [ref('PublishingReceipt'), {'type': 'null'}], 'description': 'Returned by getPublishingJob'}},
    ['id', 'workspace_id', 'version_id', 'account_id', 'approval_id', 'status', 'attempts_made', 'created_at'],
    'A job is `queued` until the worker starts an attempt. `ambiguous` means the platform\'s answer did not show whether the post was made: '
    'the job is never retried until a reconciliation finds no such post (ADR-0031).')
S['PublishingAttempt'] = obj({'attempt_no': T('int', minimum=1, maximum=5), 'started_at': T('ts'), 'finished_at': NUL(T('ts')),
    'outcome': NUL(E('succeeded', 'failed', 'ambiguous')), 'error_code': NUL(T('text')), 'error': NUL(T('text')),
    'retryable': NUL(T('bool', description='Whether the platform said the same request may succeed later'))}, ['attempt_no', 'started_at'])
S['PublishingReconciliation'] = obj({'attempt_no': T('int', minimum=1, maximum=5), 'result': E('found', 'not_found', 'unknown'),
    'external_post_id': NUL(T('text')), 'detail': NUL(T('text')), 'checked_at': T('ts')}, ['attempt_no', 'result', 'checked_at'],
    'A lookup at the platform, by the job\'s idempotency key, after an ambiguous attempt.')
S['PublishingReceipt'] = obj({'id': T('uuid'), 'job_id': T('uuid'), 'external_post_id': T('text'), 'external_url': NUL(T('text', format='uri')), 'published_at': T('ts'),
    'takedown_status': E('none', 'pending', 'removed', 'unsupported', 'failed'), 'takedown_error': NUL(T('text')),
    'withdrawn_at': NUL(T('ts')), 'withdrawn_by': NUL(T('uuid'))}, ['id', 'job_id', 'external_post_id', 'published_at', 'takedown_status'],
    'The platform\'s result, recorded once and never changed (F-011). A withdrawal of the item sets `takedown_status` to `pending`.')
S['CancelRequest'] = obj({'reason': T('text')}, ['reason'])

# ---------------------------------------------------------------- analytics
S['Period'] = E('last_7_days', 'last_30_days', 'last_90_days', 'custom')
S['AnalyticsOverview'] = obj({'workspace_id': T('uuid'), 'period': ref('Period'), 'publications': T('int'), 'accounts_connected': T('int'),
    'pending_approvals': T('int'), 'failed_jobs': T('int'), 'impressions': NUL(T('int')), 'engagements': NUL(T('int')), 'last_updated': T('ts')},
    ['workspace_id', 'period', 'last_updated'])
S['AccountMetrics'] = obj({'account_id': T('uuid'), 'period': ref('Period'),
    'metrics': obj({'publications': T('int'), 'impressions': NUL(T('int')), 'engagements': NUL(T('int'))}),
    'source': E('platform_api', 'thyron', 'estimate'), 'last_updated': T('ts')}, ['account_id', 'period', 'metrics', 'source', 'last_updated'],
    'Availability depends on platform API permissions; absent metrics are null, never zero.')
S['ContentMetrics'] = obj({'asset_id': T('uuid'), 'period': ref('Period'), 'publications': T('int'), 'impressions': NUL(T('int')),
    'engagements': NUL(T('int')), 'last_updated': T('ts')}, ['asset_id', 'period', 'last_updated'])
REPORT_TYPES = ('communications_summary', 'publishing_activity', 'monitoring_summary')
S['ReportCreate'] = obj({'workspace_id': T('uuid'), 'report_type': E(*REPORT_TYPES), 'title': T('text', maxLength=200),
    'period_start': T('ts', description='Default: 30 days before period_end'), 'period_end': T('ts', description='Default: now')},
    ['workspace_id', 'report_type', 'title'],
    'A report from the fixed catalogue (ADR-0032), covering at most 366 days. There is no voter, persuasion or person report (I-018).')
S['Report'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'report_type': E(*REPORT_TYPES), 'title': T('text'),
    'period_start': T('ts'), 'period_end': T('ts'), 'storage_ref': NUL(T('text')),
    'download_url': NUL(T('text', format='uri', description='Short-lived signed URL when an export is stored (not yet produced; the data is in `data`)')),
    'status': E('requested', 'generating', 'ready', 'failed'), 'error': NUL(T('text')), 'requested_by': T('uuid'), 'created_at': T('ts'),
    'finished_at': NUL(T('ts')),
    'data': NUL(T('json', description='Read operation only: the aggregates, by status, platform, module, language, severity and day. No content text, '
                                       'observation or person appears in it (F-012).'))},
    ['id', 'workspace_id', 'report_type', 'title', 'status'])

# ---------------------------------------------------------------- commercial
AUTHORITIES = ('commercial_management', 'commercial_and_legal', 'executive_and_legal', 'board_or_delegated', 'board', 'executive_legal_security', 'contract_and_security')
NOTICE_DAYS = {'type': 'array', 'items': T('int', minimum=1, maximum=365), 'minItems': 1, 'maxItems': 5,
    'description': 'Renewal notice windows, days before a subscription term or maintenance period ends (default 90 and 30); changed by amendment once signed'}
S['Contract'] = obj({'id': T('uuid'), 'tenant_id': T('uuid'), 'reference': T('text'), 'contract_type': E('master_services', 'programme', 'agency_partner', 'enterprise', 'pilot'),
    'edition': E(*EDITIONS, description='The edition the contract is for: the customer\'s by default. Its §16 approval authority follows from it.'),
    'status': E('draft', 'negotiation', 'signed', 'active', 'expired', 'terminated'),
    'approval_authority': E(*AUTHORITIES),
    'approved_by': NUL(T('text', description='Written by the database from the named approvals when the contract is signed (migration 0035)')),
    'signed_at': NUL(T('ts')), 'term_start': NUL(T('date')), 'term_end': NUL(T('date')), 'currency': T('cur'),
    'total_contract_value_minor': NUL(T('int', minimum=0, description='Minor currency units')), 'renewal_notice_days': NOTICE_DAYS,
    'created_by': NUL(T('uuid', description='Staff only: the commercial administrator who recorded it, never one of its approvers')), 'created_at': T('ts')},
    ['id', 'tenant_id', 'reference', 'contract_type', 'status', 'currency'])
S['ContractCreate'] = obj({'tenant_id': T('uuid'), 'reference': T('text'), 'contract_type': E('master_services', 'programme', 'agency_partner', 'enterprise', 'pilot'),
    'approval_authority': E(*AUTHORITIES, description='Default: the authority the §16 matrix gives the edition (GET /global/approval-matrix). A further authority may be named.'),
    'edition': E(*EDITIONS, description='Default: the customer\'s edition'),
    'status': E('draft', 'negotiation'), 'term_start': T('date'), 'term_end': T('date'), 'currency': T('cur'), 'total_contract_value_minor': T('int', minimum=0),
    'renewal_notice_days': NOTICE_DAYS},
    ['tenant_id', 'reference', 'contract_type'], 'A contract is recorded as a draft or in negotiation, then signed. Whoever records it never approves it.')
S['ContractUpdate'] = obj({'status': E('negotiation', 'signed', 'active', 'expired', 'terminated'), 'signed_at': T('ts', description='Default: now, when signing'),
    'approval_authority': E(*AUTHORITIES), 'edition': E(*EDITIONS),
    'term_start': T('date'), 'term_end': T('date'), 'total_contract_value_minor': T('int', minimum=0), 'renewal_notice_days': NOTICE_DAYS,
    'reason': T('text', minLength=5, maxLength=500)}, ['reason'],
    'Signing needs the documents the contract type and edition require (`409 commercial.documents_missing`), approved IP schedules and the named approvals its '
    'authority needs on its current terms (`409 commercial.approval_required`). Who approved it is written by the database; it is never sent. '
    'Once signed, the terms change only by amendment.')
S['Licence'] = obj({'id': T('uuid'), 'tenant_id': T('uuid'), 'contract_id': T('uuid'), 'licence_model': E('subscription', 'perpetual'), 'edition': E(*EDITIONS),
    'licensed_entity': T('text'), 'licensed_version_scope': NUL(T('text')), 'term_months': NUL({'type': 'integer', 'enum': [12, 36, 60]}),
    'term_start': T('date'), 'term_end': NUL(T('date', description='Always null for a perpetual licence: it never expires')),
    'exclusive': T('bool'), 'transferable': T('bool'), 'status': E('pending', 'active', 'suspended', 'terminated')},
    ['id', 'contract_id', 'licence_model', 'edition', 'licensed_entity', 'term_start', 'status'])
S['LicenceCreate'] = obj({'contract_id': T('uuid'), 'licence_model': E('subscription', 'perpetual'), 'edition': E(*EDITIONS), 'licensed_entity': T('text'),
    'licensed_version_scope': T('text', description='Required for a perpetual licence'), 'term_months': {'type': 'integer', 'enum': [12, 36, 60], 'description': 'Required for a subscription'},
    'term_start': T('date'), 'exclusive': T('bool'), 'transferable': T('bool')}, ['contract_id', 'licence_model', 'edition', 'licensed_entity', 'term_start'],
    'Issued only under a signed or active contract; the end date of a subscription is computed; the terms never change.')
S['LicenceStatusChange'] = obj({'status': E('active', 'suspended', 'terminated'), 'reason': T('text', minLength=5, maxLength=500)}, ['status', 'reason'])
LT = T('text', minLength=2, maxLength=2000)
S['LicenceTerms'] = obj({'licence_id': T('uuid'), 'tenant_id': T('uuid'), 'jurisdictions': T('texts', description='Permitted operating jurisdictions (codes of the national environment)'),
    'environments': T('int', minimum=1), 'institutional_users': T('int', minimum=1), 'connected_accounts': T('int', minimum=0), 'api_requests_per_minute': T('int', minimum=1),
    'data_limits': {'type': 'object', 'additionalProperties': {'type': 'number'}}, 'deployment_model': E('vendor_operated', 'customer_operated', 'hybrid'),
    'affiliates': T('texts'), 'subcontracting_rights': NUL(T('text')), 'partner_rights': NUL(T('text')), 'renewal_terms': NUL(T('text')),
    'support_entitlement': T('text'), 'audit_rights': T('text')},
    ['licence_id', 'tenant_id', 'jurisdictions', 'environments', 'institutional_users', 'deployment_model', 'support_entitlement', 'audit_rights'],
    'What a licence covers (specification 11 section 4.3), as its offline licence file carries it. Deployment registrations are checked against its deployment model and number of environments.')
S['LicenceTermsEnvelope'] = obj({'data': NUL(ref('LicenceTerms')), 'meta': ref('Meta')}, ['data', 'meta'])
S['LicenceTermsRecord'] = obj({'jurisdictions': {'type': 'array', 'items': T('text', pattern='^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$'), 'minItems': 1, 'maxItems': 100, 'uniqueItems': True},
    'environments': T('int', minimum=1, maximum=100), 'institutional_users': T('int', minimum=1), 'connected_accounts': T('int', minimum=0, description='Default 0'),
    'api_requests_per_minute': T('int', minimum=1, description='Default 600'), 'data_limits': {'type': 'object', 'additionalProperties': {'type': 'number'}},
    'deployment_model': E('vendor_operated', 'customer_operated', 'hybrid'), 'affiliates': {'type': 'array', 'items': T('text', minLength=2, maxLength=200), 'maxItems': 50},
    'subcontracting_rights': NUL(LT), 'partner_rights': NUL(LT), 'renewal_terms': NUL(LT), 'support_entitlement': LT, 'audit_rights': LT,
    'reason': T('text', minLength=5, maxLength=500)},
    ['jurisdictions', 'environments', 'institutional_users', 'deployment_model', 'support_entitlement', 'audit_rights', 'reason'],
    'Replaces the licence\'s terms; sending the same terms again changes nothing.')
S['ModuleActivation'] = obj({'licence_id': T('uuid'), 'module_code': T('text'), 'workspace_id': T('uuid', description='Omit for the whole customer'),
    'limits': {'type': 'object', 'additionalProperties': {'type': 'number'}},
    'charge': obj({'amount_minor': T('int', minimum=1), 'currency': T('cur'), 'period': E('monthly', 'annual', 'one_off')}, ['amount_minor', 'currency', 'period']),
    'reason': T('text', minLength=5, maxLength=500)}, ['licence_id', 'module_code', 'reason'],
    'Needs an active licence, a module that is not withdrawn and the national environment\'s availability (not unavailable). Add-on modules need `charge`.')
S['ModuleSwitch'] = obj({'enabled': T('bool'), 'reason': T('text', minLength=5, maxLength=500)}, ['enabled', 'reason'], 'Takes effect at once (F-005).')
S['ModuleEntitlement'] = obj({'id': T('uuid'), 'tenant_id': T('uuid'), 'licence_id': T('uuid'), 'module_code': T('text'), 'workspace_id': NUL(T('uuid', description='Null: tenant-wide')),
    'enabled': T('bool'), 'limits': T('json'), 'activated_at': T('ts'), 'deactivated_at': NUL(T('ts')),
    'charge_minor': NUL(T('int', minimum=1, description='Extra charge for an add-on module, in minor currency units; required when billing_class is add_on')),
    'charge_currency': NUL(T('cur')), 'charge_period': NUL(E('monthly', 'annual', 'one_off')),
    'usable_here': T('bool', description='Customer reads only: whether the module can be used in the request\'s workspace now (licence, country and customer status included)')},
    ['id', 'licence_id', 'module_code', 'enabled'])
S['AddonApproval'] = obj({'id': RO(T('uuid')), 'tenant_id': T('uuid'), 'module_code': T('text'), 'approved_by': RO(T('text')), 'reason': T('text'),
    'approved_at': RO(T('ts')), 'revoked_by': RO(NUL(T('text'))), 'revoked_at': RO(NUL(T('ts'))), 'revoke_reason': NUL(T('text'))},
    ['id', 'tenant_id', 'module_code', 'approved_by', 'reason', 'approved_at'], desc='The THYRON admin switch for a restricted add-on (D-14)')
S['AddonSwitch'] = obj({'enabled': T('bool'), 'reason': T('text', minLength=5)}, ['enabled', 'reason'])
S['OwnMentionTerm'] = obj({'id': RO(T('uuid')), 'term': T('text', minLength=2, maxLength=200),
    'term_type': E('organisation_name', 'candidate_name', 'official_account', 'slogan', 'campaign_name', 'own_publication'),
    'consent_ref': NUL(T('text', description='Required before a candidate name is approved')),
    'source_asset_id': NUL(T('uuid', description='own_publication only: the organisation\'s own published content item whose coverage is monitored')), 'status': RO(E('pending', 'approved', 'retired')),
    'created_by': RO(T('uuid')), 'approved_by': RO(NUL(T('uuid'))), 'approved_at': RO(NUL(T('ts')))}, ['id', 'term', 'term_type', 'status'])
S['OwnMentionTermCreate'] = obj({'term': T('text', minLength=2, maxLength=200),
    'term_type': E('organisation_name', 'candidate_name', 'official_account', 'slogan', 'campaign_name', 'own_publication'), 'consent_ref': NUL(T('text')),
    'source_asset_id': NUL(T('uuid', description='Required for own_publication; must be a published item of the same workspace'))}, ['term', 'term_type'])
S['Me'] = obj({'user': obj({'id': T('uuid'), 'display_name': T('text')}, ['id', 'display_name']),
    'tenant_id': T('uuid'), 'tenant_type': T('text'), 'workspace_id': NUL(T('uuid')),
    'scope': E('tenant', 'workspace', description='tenant: a tenant-level role applies and the whole tenant is visible'),
    'roles': {'type': 'array', 'items': T('text')}, 'permissions': {'type': 'array', 'items': T('text')}},
    ['user', 'tenant_id', 'tenant_type', 'workspace_id', 'scope', 'roles', 'permissions'],
    'The caller as the server resolved this request: tenant from the token, workspace from X-Workspace-Id, roles from active memberships')
STAFF_NOTE = ('THYRON staff only (global control plane, ADR-0025): the token must come from THYRON\'s own identity provider (`staffBearer`); '
              'customer tokens are refused. Audited in the platform audit chain.')
REASON = T('text', minLength=5, maxLength=500, description='Why; recorded in the platform audit chain')
S['CountryUpdate'] = obj({'name': T('text'), 'status': E('pending', 'supported', 'suspended', 'withdrawn'), 'reason': REASON}, ['reason'],
    'Allowed status changes: pending to supported or withdrawn; supported and suspended to each other; either to withdrawn (final). '
    'A country with a live national environment cannot be withdrawn.')
S['ServiceModuleUpdate'] = obj({'name': T('text'), 'version': T('text', pattern=r'^[0-9]+\.[0-9]+\.[0-9]+$'),
    'status': E('available', 'preview', 'deprecated', 'withdrawn'), 'reason': REASON}, ['reason'],
    'Customer-category bars, restrictions, platform approval, billing class and legal authorisation are owner decisions and change only by migration.')
S['PlatformCreate'] = obj({'code': T('text', pattern=r'^[a-z][a-z0-9_]{1,40}$'), 'name': T('text'), 'capabilities': T('json'), 'condition': T('text'),
    'status': E('available', 'pending_approval', 'suspended')}, ['code', 'name', 'condition'])
S['PlatformUpdate'] = obj({'name': T('text'), 'capabilities': T('json'), 'condition': T('text'), 'status': E('available', 'pending_approval', 'suspended'), 'reason': REASON}, ['reason'])
S['ProductVersionCreate'] = obj({'version': T('text', pattern=r'^[0-9]+\.[0-9]+\.[0-9]+$'), 'channel': E('stable', 'lts', 'preview'),
    'end_of_support': NUL(T('date')), 'notes': NUL(T('text'))}, ['version'])
S['ProductVersionUpdate'] = obj({'end_of_support': NUL(T('date')), 'notes': NUL(T('text')), 'reason': REASON}, ['reason'], 'A released version\'s number and release time never change.')
S['Deployment'] = obj({'id': RO(T('uuid')), 'code': T('text', pattern=r'^[a-z0-9][a-z0-9-]{2,62}$'), 'deployment_mode': E('shared_cloud', 'dedicated_cloud', 'private', 'hybrid'),
    'region': T('text'), 'product_version_id': NUL(T('uuid')), 'status': RO(E('planned', 'active', 'maintenance', 'retired')), 'created_at': RO(T('ts'))},
    ['id', 'code', 'deployment_mode', 'region', 'status'], 'A platform deployment (cluster and region), not a customer contract')
S['DeploymentCreate'] = obj({'code': T('text', pattern=r'^[a-z0-9][a-z0-9-]{2,62}$'), 'deployment_mode': E('shared_cloud', 'dedicated_cloud', 'private', 'hybrid'),
    'region': T('text'), 'product_version_id': NUL(T('uuid'))}, ['code', 'deployment_mode', 'region'], 'Registered as planned.')
S['DeploymentUpdate'] = obj({'status': E('planned', 'active', 'maintenance', 'retired'), 'product_version_id': NUL(T('uuid')), 'region': T('text'), 'reason': REASON}, ['reason'],
    'planned to active or retired; active and maintenance to each other; either to retired (final). Active needs a released, supported version. '
    'platform_operator may only move between active and maintenance.')
METRICS = ('availability_pct', 'p95_latency_ms', 'error_rate_pct', 'queue_depth', 'publishing_backlog', 'outbox_lag_seconds', 'cpu_pct', 'memory_pct', 'disk_pct', 'active_tenants', 'open_incidents')
S['Heartbeat'] = obj({'product_version': T('text', pattern=r'^[0-9]+\.[0-9]+\.[0-9]+$'), 'status': E('healthy', 'degraded', 'down'),
    'metrics': {'type': 'object', 'additionalProperties': {'type': 'number'}, 'description': 'Numbers only, under these names: ' + ', '.join(METRICS) + '. No customer data.'}},
    ['product_version', 'status'])
S['Accepted'] = obj({'accepted': T('bool')}, ['accepted'])
S['DeploymentHealth'] = obj({'deployment_id': T('uuid'), 'code': T('text'), 'deployment_mode': T('text'), 'region': T('text'), 'deployment_status': T('text'),
    'registered_version': NUL(T('text')), 'reported_version': NUL(T('text')), 'reported_at': NUL(T('ts')),
    'health': E('healthy', 'degraded', 'down', 'stale', 'not_monitored', description='stale: no report for five minutes'),
    'version_drift': T('bool'), 'metrics': T('json'), 'active_environments': T('int')}, ['deployment_id', 'code', 'health'])
S['MonitoringOverview'] = obj({'summary': {'type': 'object', 'additionalProperties': {'type': 'integer'}, 'description': 'Number of deployments per health value'},
    'deployments': {'type': 'array', 'items': ref('DeploymentHealth')}}, ['summary', 'deployments'])
S['TenantAdminView'] = obj({'id': T('uuid'), 'national_environment_id': T('uuid'), 'tenant_type': E(*TENANT_TYPES), 'edition': E(*EDITIONS), 'legal_name': T('text'),
    'registration_country': NUL(T('iso2')), 'status': E('onboarding', 'active', 'suspended', 'terminated'), 'publishing_suspended': T('bool'),
    'vetting_level': E('standard', 'enhanced'), 'vetted_by': NUL(T('text')), 'vetted_at': NUL(T('ts')), 'created_at': T('ts')}, ['id', 'tenant_type', 'legal_name', 'status'],
    'What staff see of a customer: its registration, never its content')
S['UsageStatus'] = obj({'licence_id': T('uuid'), 'metric': T('text'), 'period': T('text'), 'contracted_limit': T('num'), 'alert_threshold_pct': T('num'),
    'hard_limit': T('bool'), 'used': T('num'), 'limit_reached': T('bool'), 'alert': T('bool')}, ['licence_id', 'metric', 'contracted_limit', 'used', 'limit_reached'])
S['UsageStatus']['properties']['limit_id'] = T('uuid', description='The contracted limit (commercial.usage_limits)')
S['UsageStatus']['properties']['period'] = E('instant', 'day', 'month', 'year')
S['Milestone'] = obj({'id': T('uuid'), 'contract_id': T('uuid'), 'tenant_id': T('uuid', description='Staff reads only'), 'sequence': T('int'), 'name': T('text'),
    'payment_percentage': T('num', minimum=0, maximum=100, description='A contract\'s milestones add up to at most 100%'),
    'acceptance_criteria': T('text'), 'payment_requires_acceptance': T('bool'), 'due_on': NUL(T('date')), 'accepted_at': NUL(T('ts')),
    'accepted_by': NUL(T('text', description='Written by the database: the accepting member and their role, or the THYRON staff member and the evidence')),
    'acceptance_route': NUL(E('customer', 'staff_with_evidence')), 'accepted_by_user': NUL(T('uuid', description='Staff reads only')),
    'accepted_by_operator': NUL(T('uuid', description='Staff reads only')), 'acceptance_evidence_ref': NUL(T('text')),
    'acceptance_evidence_sha256': NUL(T('sha', description='Staff reads only')), 'acceptance_note': NUL(T('text')),
    'created_by': NUL(T('uuid', description='Staff reads only')), 'created_at': T('ts', description='Staff reads only')},
    ['id', 'contract_id', 'sequence', 'name', 'payment_percentage', 'acceptance_criteria'])
S['MilestoneAcceptance'] = obj({'evidence_ref': T('text', minLength=3, maxLength=200, description='The customer\'s own reference for its acceptance (a signed certificate, a board minute)'),
    'note': T('text', minLength=1, maxLength=2000)}, [],
    'The acceptor is the signed-in member, never a name sent: only a tenant-level tenant owner or contract manager (`403 commercial.acceptor_required`).')
SHA = T('sha')
LC_REASON = T('text', minLength=5, maxLength=500, description='Why; recorded in the platform audit chain')
S['ApprovalMatrix'] = obj({
    'capacities': {'type': 'array', 'items': obj({'code': E('commercial', 'legal', 'executive', 'security', 'board'), 'description': T('text')}, ['code', 'description'])},
    'authorities': {'type': 'array', 'items': obj({'code': E(*AUTHORITIES), 'description': T('text'), 'required_capacities': T('texts'),
        'delegable_to_executive': T('bool', description='An executive approval recorded as delegated, with its delegation reference, counts for the board')},
        ['code', 'description', 'required_capacities', 'delegable_to_executive'])},
    'rules': {'type': 'array', 'items': obj({'code': T('text'), 'decision': T('text'), 'subject': E('contract', 'licence', 'ip_schedule', 'subcontract'),
        'condition': T('json', description='Facts that must match (a list: one of its values)'), 'authority': E(*AUTHORITIES), 'source': T('text')},
        ['code', 'decision', 'subject', 'condition', 'authority', 'source'])},
    'document_requirements': {'type': 'array', 'items': obj({'required_for': E('signature', 'maintenance'), 'contract_type': NUL(T('text')), 'edition': NUL(T('text')),
        'document_type': T('text'), 'source': T('text')}, ['required_for', 'document_type', 'source'])},
    'service_level_objectives': {'type': 'array', 'items': obj({'code': T('text'), 'objective': T('num'), 'window_days': T('int')}, ['code', 'objective', 'window_days'])}},
    ['capacities', 'authorities', 'rules', 'document_requirements', 'service_level_objectives'],
    'The approval authority matrix of specification 11 §16, the §9.1 documents each contract type and edition needs, and the platform SLOs: data, changed only by migration.')
CAPACITY_CODES = E('commercial', 'legal', 'executive', 'security', 'board')
S['ApproverCapacity'] = obj({'id': T('uuid'), 'operator_id': T('uuid'), 'operator_name': NUL(T('text')), 'capacity': CAPACITY_CODES, 'title': T('text'),
    'status': E('active', 'revoked'), 'granted_by': T('uuid'), 'granted_at': T('ts'), 'grant_reason': T('text'), 'revoked_by': NUL(T('uuid')), 'revoked_at': NUL(T('ts')),
    'revoke_reason': NUL(T('text'))}, ['id', 'operator_id', 'capacity', 'title', 'status', 'granted_by', 'granted_at'])
S['ApproverCapacityGrant'] = obj({'operator_id': T('uuid', description='An active commercial administrator'), 'capacity': CAPACITY_CODES,
    'title': T('text', minLength=2, maxLength=200, description='Their position, for example General Counsel'), 'reason': LC_REASON},
    ['operator_id', 'capacity', 'title', 'reason'], 'Granted by the signed-in super administrator; one active grant per person and capacity.')
S['ContractLifecycle'] = obj({'contract': ref('Contract'),
    'required_documents': {'type': 'array', 'items': obj({'document_type': T('text'), 'required_for': E('signature', 'maintenance')}, ['document_type', 'required_for'])},
    'missing_documents': obj({'signature': T('texts'), 'maintenance': T('texts')}, ['signature', 'maintenance']),
    'approval': obj({'rules': {'type': 'array', 'items': obj({'rule_code': T('text'), 'decision': T('text'), 'authority': T('text')}, ['rule_code', 'decision', 'authority'])},
        'authorities': T('texts', description='The matrix\'s authority for the edition and the one recorded on the contract'),
        'unmet': {'type': 'array', 'items': obj({'authority': T('text'), 'capacity': T('text')}, ['authority', 'capacity'])},
        'terms_digest': T('sha', description='What approvals are recorded against: the terms and the latest version of each document')},
        ['rules', 'authorities', 'unmet', 'terms_digest']),
    'draft_ip_schedules': T('int', minimum=0), 'signable': T('bool')},
    ['contract', 'required_documents', 'missing_documents', 'approval', 'draft_ip_schedules', 'signable'])
DOC_TYPES = ('master_services_agreement', 'software_licence_agreement', 'statement_of_work', 'implementation_acceptance_schedule', 'data_processing_agreement',
    'security_data_residency_schedule', 'service_level_agreement', 'maintenance_support_agreement', 'infrastructure_hosting_schedule',
    'training_knowledge_transfer_schedule', 'change_control_procedure', 'business_continuity_dr_schedule', 'audit_compliance_schedule', 'exit_transition_schedule')
S['ContractDocument'] = obj({'id': T('uuid'), 'contract_id': T('uuid'), 'tenant_id': T('uuid'), 'document_type': E(*DOC_TYPES), 'version': T('int', minimum=1),
    'title': NUL(T('text')), 'storage_key': T('text', description='Where the signed document is kept (records system or object store key)'), 'content_sha256': SHA,
    'amendment_id': NUL(T('uuid')), 'note': NUL(T('text')), 'recorded_by': NUL(T('uuid')), 'created_at': T('ts')},
    ['id', 'contract_id', 'document_type', 'version', 'storage_key', 'content_sha256', 'created_at'])
S['ContractDocumentCreate'] = obj({'document_type': E(*DOC_TYPES), 'title': T('text', minLength=2, maxLength=200), 'storage_key': T('text', minLength=3, maxLength=500, pattern=r'^\S+$'),
    'content_sha256': SHA, 'amendment_id': T('uuid', description='Required once the contract is signed: a draft amendment of the contract'),
    'note': T('text', maxLength=2000), 'reason': LC_REASON}, ['document_type', 'storage_key', 'content_sha256', 'reason'],
    'Append-only: each record is a new version, numbered by the database.')
S['ContractApproval'] = obj({'id': T('uuid'), 'contract_id': T('uuid'), 'tenant_id': T('uuid'), 'subject': E('contract', 'amendment', 'ip_schedule', 'subcontract'),
    'subject_id': NUL(T('uuid')), 'capacity': CAPACITY_CODES, 'decision': E('approved', 'refused'), 'delegated': T('bool'), 'decision_reference': NUL(T('text')),
    'approver_id': T('uuid'), 'approver_name': T('text'), 'approver_title': T('text'), 'terms_digest': SHA, 'note': NUL(T('text')), 'decided_at': T('ts')},
    ['id', 'contract_id', 'subject', 'capacity', 'decision', 'approver_id', 'approver_name', 'approver_title', 'terms_digest', 'decided_at'])
S['ContractApprovalCreate'] = obj({'subject': E('contract', 'amendment', 'ip_schedule', 'subcontract', description='Default contract'),
    'subject_id': T('uuid', description='The amendment, IP schedule or subcontract; omitted for the contract'), 'capacity': CAPACITY_CODES,
    'decision': E('approved', 'refused'), 'delegated': T('bool', description='Executive only: under a recorded delegation of the board'),
    'decision_reference': T('text', minLength=3, maxLength=200, description='Required for the board (its resolution or minute) and for a delegated approval'),
    'note': T('text', maxLength=2000)}, ['capacity', 'decision'],
    'The approver is the signed-in commercial administrator, in a capacity they hold (`403 commercial.capacity_required`); whoever recorded the subject cannot '
    'approve it (`409 commercial.two_person_rule`). The database records the digest of the terms approved: a later change makes the approval stale.')
S['ContractAmendment'] = obj({'id': T('uuid'), 'contract_id': T('uuid'), 'tenant_id': T('uuid'), 'amendment_no': T('int', minimum=1), 'effective_at': T('date'),
    'summary': T('text'), 'changes': T('json', description='{"contract": {term_end, total_contract_value_minor, renewal_notice_days}, "licence_terms": [{licence_id, set}]}'),
    'previous': NUL(T('json', description='The values the amendment replaced, once applied')), 'status': E('draft', 'approved', 'applied', 'cancelled'),
    'approved_by': NUL(T('text', description='Written by the database from the named approvals')), 'approved_at': NUL(T('ts')), 'applied_at': NUL(T('ts')),
    'cancelled_at': NUL(T('ts')), 'cancel_reason': NUL(T('text')), 'recorded_by': NUL(T('uuid')), 'created_at': T('ts')},
    ['id', 'contract_id', 'amendment_no', 'effective_at', 'summary', 'changes', 'status'])
LICENCE_TERM_SET = {'type': 'object', 'additionalProperties': True, 'minProperties': 1,
    'description': 'Licence terms to set: any of ' + ', '.join(('jurisdictions', 'environments', 'institutional_users', 'connected_accounts', 'api_requests_per_minute',
        'data_limits', 'affiliates', 'subcontracting_rights', 'partner_rights', 'renewal_terms', 'support_entitlement', 'audit_rights'))}
AMENDMENT_CHANGES = obj({'contract': obj({'term_end': T('date'), 'total_contract_value_minor': T('int', minimum=0), 'renewal_notice_days': NOTICE_DAYS}),
    'licence_terms': {'type': 'array', 'minItems': 1, 'maxItems': 20, 'items': obj({'licence_id': T('uuid', description='A licence of this contract with recorded terms'),
        'set': LICENCE_TERM_SET}, ['licence_id', 'set'])}}, desc='Empty for an amendment that only adds documents, SLA commitments or IP schedules')
S['ContractAmendmentCreate'] = obj({'effective_at': T('date'), 'summary': T('text', minLength=5, maxLength=2000), 'changes': AMENDMENT_CHANGES, 'reason': LC_REASON},
    ['effective_at', 'summary', 'reason'], 'Only a signed or active contract is amended; recorded as a draft, numbered by the database (C-008).')
S['ContractAmendmentUpdate'] = obj({'effective_at': T('date'), 'summary': T('text', minLength=5, maxLength=2000), 'changes': AMENDMENT_CHANGES, 'reason': LC_REASON},
    ['reason'], 'A draft only; approvals recorded before the change no longer count.')
S['AmendmentsApplied'] = obj({'contract_id': T('uuid'), 'applied': {'type': 'array', 'items': obj({'amendment_id': T('uuid'), 'amendment_no': T('int'),
    'effective_at': T('date')}, ['amendment_id', 'amendment_no', 'effective_at'])}, 'contract': ref('Contract')}, ['contract_id', 'applied', 'contract'])
S['MilestoneCreate'] = obj({'sequence': T('int', minimum=1, maximum=1000), 'name': T('text', minLength=2, maxLength=200), 'payment_percentage': T('num', minimum=0, maximum=100),
    'acceptance_criteria': T('text', minLength=5, maxLength=4000), 'payment_requires_acceptance': T('bool', description='Default true'), 'due_on': T('date'),
    'reason': LC_REASON}, ['sequence', 'name', 'payment_percentage', 'acceptance_criteria', 'reason'],
    'The contract\'s milestones add up to at most 100% (`409 commercial.milestones_over_100`).')
S['MilestoneUpdate'] = obj({'sequence': T('int', minimum=1, maximum=1000), 'name': T('text', minLength=2, maxLength=200), 'payment_percentage': T('num', minimum=0, maximum=100),
    'acceptance_criteria': T('text', minLength=5, maxLength=4000), 'payment_requires_acceptance': T('bool'), 'due_on': NUL(T('date')), 'reason': LC_REASON}, ['reason'],
    'An accepted milestone never changes.')
S['MilestoneStaffAcceptance'] = obj({'evidence_ref': T('text', minLength=3, maxLength=200, description='Reference of the customer\'s signed acceptance'),
    'evidence_sha256': SHA, 'note': T('text', maxLength=2000), 'reason': LC_REASON}, ['evidence_ref', 'evidence_sha256', 'reason'],
    'THYRON records a customer\'s acceptance only with its evidence; the recorder is the signed-in staff member.')
S['SlaCommitment'] = obj({'id': T('uuid'), 'contract_id': T('uuid'), 'tenant_id': T('uuid'), 'slo_code': NUL(T('text', description='The platform SLO it is measured by')),
    'metric': T('text'), 'target': T('text'), 'target_value': NUL(T('num')), 'target_unit': NUL(E('percent', 'milliseconds', 'seconds', 'minutes', 'hours', 'days', 'count')),
    'measurement_period': T('text'), 'service_credit': NUL(T('text')), 'service_credit_pct': NUL(T('num')), 'status': E('active', 'retired'),
    'amendment_id': NUL(T('uuid')), 'recorded_by': NUL(T('uuid')), 'recorded_at': T('ts'), 'retired_at': NUL(T('ts')), 'retire_reason': NUL(T('text'))},
    ['id', 'contract_id', 'metric', 'target', 'measurement_period', 'status'])
S['SlaCommitmentCreate'] = obj({'slo_code': T('text', pattern=r'^[a-z][a-z0-9-]{1,60}$', description='One of the platform SLOs (GET /global/approval-matrix)'),
    'metric': T('text', minLength=2, maxLength=200), 'target': T('text', minLength=1, maxLength=200), 'target_value': T('num', minimum=0),
    'target_unit': E('percent', 'milliseconds', 'seconds', 'minutes', 'hours', 'days', 'count'), 'measurement_period': T('text', minLength=2, maxLength=100),
    'service_credit': T('text', minLength=2, maxLength=500), 'service_credit_pct': T('num', exclusiveMinimum=0, maximum=100),
    'amendment_id': T('uuid', description='Required once the contract is signed'), 'reason': LC_REASON}, ['metric', 'target', 'measurement_period', 'reason'])
S['SlaCommitmentRetire'] = obj({'amendment_id': T('uuid', description='Required once the contract is signed'), 'reason': LC_REASON}, ['reason'])
IP_OWNERSHIP = E('thyron_retained', 'customer_licensed_internal_use', 'assigned_to_customer')
S['IpSchedule'] = obj({'id': T('uuid'), 'contract_id': T('uuid'), 'tenant_id': T('uuid'), 'deliverable': T('text'), 'description': T('text'), 'ownership': IP_OWNERSHIP,
    'reusable_platform_improvement': T('bool'), 'licence_terms': NUL(T('text')), 'licence_back': NUL(T('text')), 'valuation_reference': NUL(T('text')),
    'agreement_reference': NUL(T('text')), 'agreement_sha256': NUL(SHA), 'status': E('draft', 'approved', 'withdrawn'), 'amendment_id': NUL(T('uuid')),
    'recorded_by': NUL(T('uuid')), 'recorded_at': T('ts'), 'approved_at': NUL(T('ts')), 'approved_by': NUL(T('text')), 'withdrawn_at': NUL(T('ts')),
    'withdraw_reason': NUL(T('text'))}, ['id', 'contract_id', 'deliverable', 'ownership', 'status'])
S['IpScheduleCreate'] = obj({'deliverable': T('text', minLength=2, maxLength=200), 'description': T('text', minLength=5, maxLength=4000), 'ownership': IP_OWNERSHIP,
    'reusable_platform_improvement': T('bool', description='Reusable platform improvements stay with THYRON (thyron_retained)'),
    'licence_terms': T('text', minLength=5, maxLength=4000, description='Required for customer_licensed_internal_use'), 'licence_back': T('text', minLength=5, maxLength=4000),
    'valuation_reference': T('text', minLength=3, maxLength=200), 'agreement_reference': T('text', minLength=3, maxLength=200), 'agreement_sha256': SHA,
    'amendment_id': T('uuid', description='Required once the contract is signed'), 'reason': LC_REASON}, ['deliverable', 'description', 'ownership', 'reason'],
    'An assignment needs its written agreement (reference and SHA-256) and a separate valuation (§10.3), and the board\'s approval (§16).')
SUB_SERVICES = ('implementation', 'integration', 'hosting', 'managed_operations', 'support', 'training', 'development')
S['Subcontract'] = obj({'id': T('uuid'), 'contract_id': T('uuid'), 'tenant_id': T('uuid'), 'subcontractor_name': T('text'), 'partner_id': NUL(T('uuid')),
    'services': {'type': 'array', 'items': E(*SUB_SERVICES)}, 'scope': T('text'), 'customer_data_access': E('none', 'metadata', 'customer_data'), 'locations': T('texts'),
    'security_obligations': T('text'), 'major': T('bool', description='Customer data, hosting or managed operations make it major (§16)'),
    'status': E('draft', 'approved', 'active', 'ended', 'withdrawn'), 'recorded_by': NUL(T('uuid')), 'recorded_at': T('ts'), 'approved_at': NUL(T('ts')),
    'approved_by': NUL(T('text')), 'status_changed_at': T('ts'), 'status_reason': NUL(T('text'))},
    ['id', 'contract_id', 'subcontractor_name', 'services', 'customer_data_access', 'major', 'status'])
S['SubcontractCreate'] = obj({'subcontractor_name': T('text', minLength=2, maxLength=200), 'partner_id': T('uuid', description='A registered certified partner, if it is one'),
    'services': {'type': 'array', 'items': E(*SUB_SERVICES), 'minItems': 1, 'maxItems': 7, 'uniqueItems': True}, 'scope': T('text', minLength=5, maxLength=4000),
    'customer_data_access': E('none', 'metadata', 'customer_data'), 'locations': {'type': 'array', 'items': T('text', minLength=2, maxLength=64), 'maxItems': 20},
    'security_obligations': T('text', minLength=5, maxLength=4000), 'reason': LC_REASON},
    ['subcontractor_name', 'services', 'scope', 'customer_data_access', 'security_obligations', 'reason'])
S['SubcontractStatusChange'] = obj({'status': E('approved', 'active', 'ended', 'withdrawn'), 'reason': LC_REASON}, ['status', 'reason'],
    'draft to approved (with the approvals the matrix needs) or withdrawn; approved to active (under a signed contract) or withdrawn; active to ended.')
MAINT_COVERS = ('security_updates', 'defect_corrections', 'minor_releases', 'compatibility_updates', 'technical_support')
S['MaintenancePeriod'] = obj({'id': T('uuid'), 'licence_id': T('uuid'), 'tenant_id': T('uuid'), 'fee_percentage': T('num'), 'period_start': T('date'),
    'period_end': T('date', description='Exclusive'), 'covers': {'type': 'array', 'items': E(*MAINT_COVERS)}, 'status': E('active', 'lapsed', 'renewed', 'cancelled'),
    'recorded_by': NUL(T('uuid')), 'recorded_at': T('ts'), 'status_changed_at': T('ts'), 'status_reason': NUL(T('text'))},
    ['id', 'licence_id', 'fee_percentage', 'covers', 'period_start', 'period_end', 'status'])
S['MaintenancePeriodCreate'] = obj({'period_start': T('date'), 'period_end': T('date'), 'fee_percentage': T('num', minimum=0, maximum=100),
    'covers': {'type': 'array', 'items': E(*MAINT_COVERS), 'minItems': 1, 'maxItems': 5, 'description': 'Default: all five'}, 'reason': LC_REASON},
    ['period_start', 'period_end', 'fee_percentage', 'reason'],
    'Perpetual licences only, under the contract\'s recorded Maintenance and Support Agreement; periods never overlap.')
S['ReleaseEntitlements'] = obj({'licence_id': T('uuid'), 'licence_model': E('subscription', 'perpetual'), 'licensed_version_scope': NUL(T('text')),
    'maintenance_standing': E('not_applicable', 'none', 'current', 'lapsed'), 'updates_entitled_until': NUL(T('date')),
    'versions': {'type': 'array', 'items': obj({'product_version_id': T('uuid'), 'version': T('text'), 'channel': T('text'), 'released_at': T('ts'),
        'entitlement': E('entitled', 'not_entitled', 'licence_inactive', 'not_released')}, ['product_version_id', 'version', 'released_at', 'entitlement'])}},
    ['licence_id', 'licence_model', 'maintenance_standing', 'versions'],
    'A perpetual licence stays valid without maintenance; it is entitled to the releases its maintenance covered (C-003).')
S['RenewalAlert'] = obj({'id': T('uuid'), 'tenant_id': T('uuid'), 'licence_id': T('uuid'), 'contract_id': T('uuid'), 'licence_model': T('text'), 'edition': T('text'),
    'subject': E('licence_term', 'maintenance_period'), 'maintenance_period_id': NUL(T('uuid')), 'due_at': T('date'), 'notice_days': NUL(T('int')),
    'status': E('open', 'acknowledged', 'renewed', 'lapsed'), 'raised_at': T('ts'), 'acknowledged_by': NUL(T('uuid')), 'acknowledged_at': NUL(T('ts')),
    'closed_at': NUL(T('ts')), 'last_check_at': NUL(T('ts', description='When the scheduled lifecycle check last ran'))},
    ['id', 'tenant_id', 'licence_id', 'contract_id', 'licence_model', 'edition', 'subject', 'due_at', 'status', 'raised_at'],
    'Raised by the scheduled contract-lifecycle check at the contract\'s renewal notice windows (C-011); closed by it as renewed or lapsed.')

# ---------------------------------------------------------------- intelligence
MODS_INTEL = ('psi', 'threat_detection', 'crime_intel', 'media_monitoring')
S['LegalAuthorisationCreate'] = obj({'workspace_id': T('uuid'), 'reference': T('text', example='WARRANT-2027-014'), 'legal_basis': T('text'),
    'issuing_authority': T('text'), 'purpose': T('text'), 'permitted_modules': {'type': 'array', 'items': T('text'), 'minItems': 1},
    'permits_individuals': T('bool'), 'subject_scope': T('text'), 'valid_from': T('date'), 'valid_until': T('date'),
    'document_ref': T('text', description='Vault or records-system reference to the authorising document'),
    'volume_threshold': T('int', minimum=1, description='Person-level collection: observations a day above which alert ALR-09 is raised (I-015)'),
    'renews_id': T('uuid', description='M21: the active or expired authorisation this one renews (one open renewal at a time; it must end later)')},
    ['workspace_id', 'reference', 'legal_basis', 'issuing_authority', 'purpose', 'permitted_modules', 'subject_scope', 'valid_from', 'valid_until', 'document_ref'],
    'Recorded with status `pending`; a second person activates it through the verify operation.')
S['LegalAuthorisation'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'reference': T('text'), 'legal_basis': T('text'), 'issuing_authority': T('text'),
    'purpose': T('text'), 'permitted_modules': T('texts'), 'permits_individuals': T('bool'), 'subject_scope': T('text'),
    'valid_from': T('date'), 'valid_until': T('date'), 'status': RO(E('pending', 'active', 'expired', 'revoked')), 'recorded_by': RO(T('uuid')),
    'verified_by': RO(NUL(T('uuid'))), 'verified_at': RO(NUL(T('ts'))), 'verification_note': NUL(T('text')), 'volume_threshold': NUL(T('int')),
    'revoked_by': RO(NUL(T('uuid'))), 'revoked_at': RO(NUL(T('ts'))), 'revoke_reason': NUL(T('text')), 'expired_at': RO(NUL(T('ts'))),
    'document_ref': T('text'), 'created_at': RO(T('ts')), 'renews_id': NUL(T('uuid')),
    'renewal_id': RO(NUL(T('uuid', description='A pending or active renewal of this authorisation'))), 'renewal_status': RO(NUL(E('pending', 'active')))},
    ['id', 'reference', 'legal_basis', 'purpose', 'permitted_modules', 'permits_individuals', 'valid_from', 'valid_until', 'status', 'recorded_by'])
S['Verification'] = obj({'decision': E('activate', 'reject'), 'note': T('text', minLength=5, maxLength=2000, description='Required to reject')}, ['decision'])
S['Revocation'] = obj({'reason': T('text', minLength=5, maxLength=2000)}, ['reason'])
SOURCE_TYPES = ('public_web', 'news_media', 'official_platform_api', 'public_social_post', 'licensed_feed', 'partner_feed', 'internal_report', 'citizen_submission')
S['SourceCreate'] = obj({'workspace_id': T('uuid'), 'source_type': E(*SOURCE_TYPES), 'name': T('text', maxLength=200),
    'access_terms': T('text', minLength=5, maxLength=2000, description='The terms under which THYRON may read the source'),
    'reliability': E('A', 'B', 'C', 'D', 'E', 'F')}, ['workspace_id', 'source_type', 'name', 'access_terms', 'reliability'])
S['SourceUpdate'] = obj({'name': T('text', maxLength=200), 'access_terms': T('text', minLength=5, maxLength=2000), 'reliability': E('A', 'B', 'C', 'D', 'E', 'F'),
    'status': E('active', 'paused', 'retired')}, (), 'A retired source is final; its type and workspace never change.')
S['Source'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'source_type': E(*SOURCE_TYPES), 'name': T('text'), 'access_terms': T('text'),
    'reliability': E('A', 'B', 'C', 'D', 'E', 'F'), 'status': E('active', 'paused', 'retired'), 'created_by': RO(NUL(T('uuid'))), 'created_at': RO(T('ts')),
    'updated_at': RO(T('ts')),
    'public_source_id': RO(NUL(T('uuid', description='The national registry entry it is collected from (migration 0034)'))),
    'collection_enabled': RO(T('bool', description='Whether the collectors collect it; off until an administrator turns it on')),
    'collection_enabled_by': RO(NUL(T('uuid'))), 'collection_enabled_at': RO(NUL(T('ts')))},
    ['id', 'workspace_id', 'source_type', 'name', 'access_terms', 'reliability', 'status'])
# Public-information collectors (M17, migration 0034).
PUBLIC_SOURCE_TYPES = ('public_web', 'news_media', 'official_platform_api', 'public_social_post', 'licensed_feed', 'partner_feed')
COLLECTOR_TYPES = ('feed', 'web_page', 'platform_api')
HOSTS = {'type': 'array', 'minItems': 1, 'maxItems': 10, 'items': T('text', pattern='^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$'),
         'description': 'The hosts the collector may reach for this source; the endpoint\'s host must be one of them'}
PS_FIELDS = {
    'name': T('text', minLength=2, maxLength=200), 'publisher': T('text', minLength=2, maxLength=200),
    'endpoint_url': T('text', format='uri', maxLength=2000, description='The feed, page or API endpoint (https; http only in development)'),
    'allowed_hosts': HOSTS,
    'legal_basis': T('text', minLength=5, maxLength=1000, description='The law or instrument under which the source may be collected'),
    'terms_reference': T('text', minLength=5, maxLength=1000, description='Where the source\'s terms of use are, and what they say about automated access'),
    'terms_permit_automated': T('bool', description='Whether the terms permit automated collection; an entry is approved only if they do'),
    'terms_reviewed_on': T('date'), 'language': NUL(T('lang')), 'reliability': E('A', 'B', 'C', 'D', 'E', 'F', description='Admiralty reliability baseline'),
    'credibility_baseline': T('int', minimum=1, maximum=6, description='Admiralty credibility given to its observations'),
    'min_interval_seconds': T('int', minimum=60, maximum=604800), 'max_requests_per_hour': T('int', minimum=1, maximum=120),
    'max_bytes': NUL(T('int', minimum=1024, maximum=52428800)),
}
S['PublicSourceCreate'] = obj({'code': T('text', pattern='^[a-z0-9][a-z0-9_.-]{1,62}$'), **{k: v for k, v in PS_FIELDS.items()},
    'source_type': E(*PUBLIC_SOURCE_TYPES), 'collector_type': E(*COLLECTOR_TYPES),
    'platform_code': NUL(T('text', pattern='^[a-z][a-z0-9_]{1,40}$', description='For a platform API: the platform (global.platforms)')),
    'reason': CHANGE_REASON},
    ['code', 'name', 'publisher', 'source_type', 'collector_type', 'endpoint_url', 'allowed_hosts', 'legal_basis', 'terms_reference', 'terms_permit_automated',
     'terms_reviewed_on', 'reliability', 'credibility_baseline', 'min_interval_seconds', 'max_requests_per_hour', 'reason'],
    'Drafted; approved separately. No entry exists by default: sources are data.')
S['PublicSourceUpdate'] = obj({**PS_FIELDS, 'reason': CHANGE_REASON}, ['reason'],
    'A draft may change; once reviewed, an entry is never edited (409 `national.immutable`) and its limits can only be made stricter (409 `national.limits_relaxed`).')
S['PublicSourceReview'] = obj({'decision': E('approve', 'suspend', 'resume', 'withdraw'), 'reason': CHANGE_REASON}, ['decision', 'reason'])
S['PublicSource'] = obj({'id': RO(T('uuid')), 'environment_id': RO(T('uuid')), 'code': T('text'), **PS_FIELDS, 'source_type': E(*PUBLIC_SOURCE_TYPES),
    'collector_type': E(*COLLECTOR_TYPES), 'platform_code': NUL(T('text')),
    'status': RO(E('draft', 'approved', 'suspended', 'withdrawn')), 'status_reason': RO(NUL(T('text'))), 'created_by': RO(NUL(T('uuid'))),
    'approved_by': RO(NUL(T('uuid'))), 'approved_at': RO(NUL(T('ts'))), 'created_at': RO(T('ts')), 'updated_at': RO(T('ts'))},
    ['id', 'environment_id', 'code', 'name', 'source_type', 'collector_type', 'endpoint_url', 'allowed_hosts', 'status'])
S['RegistrySource'] = obj({'id': RO(T('uuid')), 'code': T('text'), 'name': T('text'), 'publisher': T('text'), 'source_type': E(*PUBLIC_SOURCE_TYPES),
    'collector_type': E(*COLLECTOR_TYPES), 'endpoint_url': T('text'), 'platform_code': NUL(T('text')), 'legal_basis': T('text'), 'terms_reference': T('text'),
    'terms_reviewed_on': T('date'), 'language': NUL(T('lang')), 'reliability': E('A', 'B', 'C', 'D', 'E', 'F'), 'credibility_baseline': T('int'),
    'min_interval_seconds': T('int'), 'max_requests_per_hour': T('int'), 'status': E('approved'), 'approved_at': NUL(T('ts'))},
    ['id', 'code', 'name', 'source_type', 'collector_type', 'status'], 'An approved entry of the national registry of the tenant\'s environment.')
S['SourceCollectorSet'] = obj({'public_source_id': T('uuid', description='The registry entry; required the first time, never changed afterwards'),
    'enabled': T('bool'), 'reason': T('text', minLength=5, maxLength=500)}, ['enabled', 'reason'])
S['CollectionRun'] = obj({'id': RO(T('uuid')), 'source_id': T('uuid'), 'public_source_id': T('uuid'), 'collector_type': E(*COLLECTOR_TYPES),
    'started_at': T('ts'), 'finished_at': T('ts'), 'outcome': E('collected', 'not_modified', 'refused', 'failed'),
    'reason_code': NUL(T('text', description='Why a run was refused or failed, e.g. robots_disallowed, host_not_allowed, oversize, content_type, http_error')),
    'http_status': NUL(T('int')), 'bytes': T('int'), 'requests': T('int'), 'items_seen': T('int'), 'items_new': T('int'), 'items_duplicate': T('int'),
    'items_unmatched': T('int'), 'alerts_raised': T('int'), 'detail': NUL(T('text'))},
    ['id', 'source_id', 'outcome', 'started_at', 'finished_at'])
QTERMS = {'type': 'array', 'items': T('text', maxLength=200), 'minItems': 1, 'maxItems': 100}
S['CollectionQuery'] = {'type': 'object', 'additionalProperties': False,
    'properties': {'topics': QTERMS, 'keywords': QTERMS, 'languages': QTERMS, 'regions': QTERMS,
                   'subjects': dict(QTERMS, description='Named subjects: only when targets_individuals is true, under a person-level authorisation')},
    'description': 'The closed query vocabulary (ADR-0032; I-018). Nothing else can be asked for, so no voter or persuasion profile can be.'}
S['CollectionTaskCreate'] = obj({'workspace_id': T('uuid'), 'module_code': E(*MODS_INTEL), 'purpose': T('text', minLength=5, maxLength=2000), 'query_definition': ref('CollectionQuery'),
    'targets_individuals': T('bool'), 'authorisation_id': T('uuid', description='Required when targets_individuals is true or the module requires legal authorisation'),
    'starts_at': T('ts'), 'ends_at': T('ts')}, ['workspace_id', 'module_code', 'purpose', 'query_definition', 'ends_at'],
    'Created as `draft`; collection starts only on activate, which re-checks licence and authorisation.')
S['CollectionTask'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'module_code': T('text'), 'purpose': T('text'), 'query_definition': T('json'),
    'targets_individuals': T('bool'), 'authorisation_id': NUL(T('uuid')), 'starts_at': T('ts'), 'ends_at': T('ts'),
    'status': RO(E('draft', 'active', 'paused', 'ended', 'stopped')), 'created_by': RO(T('uuid')), 'created_at': RO(T('ts')),
    'activated_by': RO(NUL(T('uuid'))), 'activated_at': RO(NUL(T('ts'))), 'stopped_by': RO(NUL(T('uuid'))), 'stopped_at': RO(NUL(T('ts'))),
    'stop_reason': RO(NUL(T('text'))), 'ended_at': RO(NUL(T('ts')))},
    ['id', 'workspace_id', 'module_code', 'purpose', 'targets_individuals', 'starts_at', 'ends_at', 'status'],
    'Its purpose, query and period never change; a task that needs others is a new task. The worker pauses it when its authorisation expires, '
    'stops it when the authorisation is revoked and ends it when its period is over.')
S['Alert'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'module_code': T('text'), 'severity': E('info', 'low', 'medium', 'high', 'critical'),
    'title': T('text'), 'observation_id': NUL(T('uuid')), 'indicator_id': NUL(T('uuid')), 'generated_by': E('rule', 'ai_agent', 'analyst'),
    'rule_code': NUL(T('text', example='ALR-09')), 'collection_task_id': NUL(T('uuid')),
    'status': E('open', 'acknowledged', 'escalated', 'dismissed', 'closed'), 'assigned_to': NUL(T('uuid')), 'note': NUL(T('text')),
    'triaged_by': NUL(T('uuid')), 'triaged_at': NUL(T('ts')), 'created_at': T('ts'),
    'escalated_incident_id': NUL(T('uuid', description='The incident the alert was escalated to (set once, M18)')),
    'escalated_case_id': NUL(T('uuid', description='The case the alert was escalated to (set once, M18)')),
    'group_id': NUL(T('uuid', description='The group of like alerts (same rule and subject within 24 hours, M21)')),
    'snoozed_until': NUL(T('ts')), 'snoozed_by': NUL(T('uuid')), 'snooze_reason': NUL(T('text')),
    'duplicates_suppressed': NUL(T('int', description='Like alerts the group absorbed instead of raising them again'))},
    ['id', 'workspace_id', 'module_code', 'severity', 'title', 'generated_by', 'status', 'created_at'],
    'Raised only by the monitoring worker\'s rules or an AI agent\'s proposal; people triage it. Its finding never changes.')
S['AlertUpdate'] = obj({'status': E('acknowledged', 'escalated', 'dismissed', 'closed'), 'assigned_to': T('uuid', description='A member of the alert\'s workspace'),
    'note': T('text', maxLength=2000, description='Required to dismiss'),
    'false_positive': T('bool', description='With status dismissed and a note: the alert\'s indicator becomes a false positive and is not sighted again')},
    (), 'An alert does not go back: open, then acknowledged or escalated, then dismissed or closed.')
INC_SEV = ('SEV1', 'SEV2', 'SEV3', 'SEV4')
INC_CATS = ('public_safety', 'disinformation', 'account_compromise', 'unauthorised_publication', 'data_breach', 'service_outage', 'threat_to_staff', 'other')
S['AlertEscalation'] = obj({'note': T('text', minLength=5, maxLength=2000),
    'incident': obj({'incident_number': T('text', minLength=1, maxLength=100), 'title': T('text', minLength=3, maxLength=300), 'severity': E(*INC_SEV),
        'category': E(*INC_CATS), 'commander_id': T('uuid')}, ['incident_number', 'title', 'severity', 'category', 'commander_id'],
        'Declared by an incident coordinator (403 otherwise), linked to the case opened with it, if any'),
    'case': obj({'case_number': T('text', minLength=1, maxLength=100), 'case_type': E('threat_assessment', 'disinformation', 'crime_intelligence', 'public_safety',
        'compliance', 'other'), 'title': T('text', minLength=3, maxLength=300), 'classification': E('internal', 'restricted', 'confidential', 'secret'),
        'authorisation_id': T('uuid', description='Required for crime_intelligence')}, ['case_number', 'case_type', 'title'],
        'Opened by a case investigator, who becomes its lead (403 otherwise)')},
    ['note'], 'Escalates an open or acknowledged alert; in the same transaction declares the incident and/or opens the case, each linked to the alert.')
INDICATOR_TYPES = ('disinformation_narrative', 'impersonation', 'coordinated_inauthentic_behaviour', 'phishing_domain', 'malicious_url', 'threat_to_staff',
    'threat_to_facility', 'public_safety', 'cyber', 'other')
ALERT_SEV = ('info', 'low', 'medium', 'high', 'critical')
S['ThreatRuleCreate'] = obj({'workspace_id': T('uuid'), 'rule_code': T('text', pattern='^[A-Z]{3}-[0-9]{2}$', example='TDR-01'),
    'name': T('text', minLength=3, maxLength=200), 'indicator_type': E(*INDICATOR_TYPES), 'match_kind': E('keywords', 'pattern'),
    'keywords': {'type': 'array', 'items': T('text', minLength=1, maxLength=200), 'minItems': 1, 'maxItems': 50,
                 'description': 'For match_kind keywords: whole words, any case; the first that matches is the indicator\'s value'},
    'pattern': T('text', minLength=1, maxLength=200, description='For match_kind pattern: a regular expression (case-insensitive); its first group, or the whole match, is the value'),
    'max_credibility': T('int', minimum=1, maximum=6, description='Only observations at least this credible (admiralty score; 1 is confirmed)'),
    'min_sightings': T('int', minimum=1, maximum=100000, description='Sightings within the window that raise an alert (default 1)'),
    'window_minutes': T('int', minimum=5, maximum=43200, description='Default 1440'), 'confidence': T('int', minimum=0, maximum=100), 'severity': E(*ALERT_SEV)},
    ['workspace_id', 'rule_code', 'name', 'indicator_type', 'match_kind', 'confidence', 'severity'],
    'Drafted by an analyst or the workspace\'s administrators; never edited (retire it and draft another). An invalid pattern is refused with 422 '
    '`intelligence.rule_invalid`; 403 `commercial.module_not_enabled` without threat_detection.')
S['ThreatRule'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'rule_code': T('text'), 'name': T('text'), 'indicator_type': E(*INDICATOR_TYPES),
    'match_kind': E('keywords', 'pattern'), 'keywords': NUL({'type': 'array', 'items': T('text')}), 'pattern': NUL(T('text')), 'max_credibility': NUL(T('int')),
    'min_sightings': T('int'), 'window_minutes': T('int'), 'confidence': T('int'), 'severity': E(*ALERT_SEV), 'status': RO(E('draft', 'active', 'retired')),
    'created_by': RO(T('uuid')), 'created_at': RO(T('ts')), 'activated_by': RO(NUL(T('uuid'))), 'activated_at': RO(NUL(T('ts'))),
    'retired_by': RO(NUL(T('uuid'))), 'retired_at': RO(NUL(T('ts'))), 'retire_reason': RO(NUL(T('text')))},
    ['id', 'workspace_id', 'rule_code', 'name', 'indicator_type', 'match_kind', 'min_sightings', 'window_minutes', 'confidence', 'severity', 'status'],
    'A detection rule (spec 19 §3; migration 0037). The monitoring worker evaluates active rules against each new observation of a topic-level task.')
IND_FIELDS = {'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'indicator_type': E(*INDICATOR_TYPES), 'value': T('text'), 'confidence': T('int'),
    'first_seen': RO(T('ts')), 'last_seen': RO(T('ts')), 'status': E('active', 'expired', 'false_positive'), 'origin': RO(E('rule', 'analyst')),
    'rule_id': RO(NUL(T('uuid'))), 'sightings': RO(T('int')), 'description': NUL(T('text')), 'created_by': RO(NUL(T('uuid'))),
    'status_reason': RO(NUL(T('text'))), 'status_changed_by': RO(NUL(T('uuid'))), 'status_changed_at': RO(NUL(T('ts'))), 'updated_at': RO(T('ts')),
    'open_alerts': RO(T('int'))}
IND_REQ = ['id', 'workspace_id', 'indicator_type', 'value', 'confidence', 'status', 'origin', 'sightings']
S['ThreatIndicator'] = obj(IND_FIELDS, IND_REQ, 'Unique per workspace, type and value: repeat sightings update one record. A false positive stays one.')
S['IndicatorSighting'] = obj({'id': T('uuid'), 'rule_id': T('uuid'), 'rule_code': T('text'), 'observation_id': NUL(T('uuid', description='Null once retention removed it')),
    'seen_at': T('ts')}, ['id', 'rule_id', 'seen_at'])
S['ThreatIndicatorDetail'] = obj({**IND_FIELDS, 'recent_sightings': {'type': 'array', 'items': ref('IndicatorSighting')},
    'alerts': {'type': 'array', 'items': obj({'id': T('uuid'), 'severity': E(*ALERT_SEV), 'title': T('text'),
        'status': E('open', 'acknowledged', 'escalated', 'dismissed', 'closed'), 'created_at': T('ts'), 'escalated_incident_id': NUL(T('uuid')),
        'escalated_case_id': NUL(T('uuid'))}, ['id', 'severity', 'status'])}}, IND_REQ + ['recent_sightings', 'alerts'])
S['ThreatIndicatorCreate'] = obj({'workspace_id': T('uuid'), 'indicator_type': E(*INDICATOR_TYPES), 'value': T('text', minLength=1, maxLength=500),
    'confidence': T('int', minimum=0, maximum=100), 'description': T('text', maxLength=2000)}, ['workspace_id', 'indicator_type', 'value', 'confidence'],
    'Added by an analyst or incident coordinator (for example from a partner or CERT notice). Domains and URL hosts are kept in lower case.')
S['ThreatIndicatorUpdate'] = obj({'status': E('active', 'expired', 'false_positive'), 'confidence': T('int', minimum=0, maximum=100),
    'description': T('text', maxLength=2000), 'reason': T('text', minLength=5, maxLength=2000, description='Required with a status change')}, (),
    'A false positive never becomes active again (409 `intelligence.invalid_transition`).')
S['StixExport'] = obj({'format': E('stix-2.1'), 'tlp': E('white', 'green', 'amber', 'red'), 'exported': T('int'),
    'not_observable': T('int', description='Active indicators that are text (narratives, impersonations, threats), not observables, and were left out'),
    'bundle': T('json', description='A STIX 2.1 bundle: the workspace as an identity, and one indicator per observable value (domain, URL, IP address) with its TLP marking')},
    ['format', 'tlp', 'exported', 'bundle'])
S['Observation'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'collection_task_id': NUL(T('uuid')), 'source_id': T('uuid'), 'source_name': T('text'),
    'observed_at': T('ts'), 'language': NUL(T('text')), 'credibility': NUL(T('int')), 'contains_personal_data': T('bool'), 'retention_until': T('date'),
    'created_at': T('ts'), 'anonymised': T('bool'),
    'summary': NUL(T('text', description='In the list, null for an item holding personal data: read it through GET /intelligence/observations/{observationId}, which is audited')),
    'content_sha256': T('sha', description='In the drill-down only')},
    ['id', 'workspace_id', 'source_id', 'observed_at', 'contains_personal_data', 'retention_until'])
S['ObservationSummary'] = obj({'total': T('int'), 'with_personal_data': T('int'),
    'by_day': {'type': 'array', 'items': obj({'day': T('date'), 'count': T('int')}, ['day', 'count'])},
    'by_language': {'type': 'object', 'additionalProperties': T('int')}, 'by_credibility': {'type': 'object', 'additionalProperties': T('int')}},
    ['total', 'with_personal_data', 'by_day', 'by_language', 'by_credibility'])
CASE_TYPES = ('threat_assessment', 'disinformation', 'crime_intelligence', 'public_safety', 'compliance', 'other')
CLASSIF = ('internal', 'restricted', 'confidential', 'secret')
S['CaseCreate'] = obj({'workspace_id': T('uuid'), 'case_number': T('text', minLength=1, maxLength=100), 'case_type': E(*CASE_TYPES), 'title': T('text', minLength=3, maxLength=300),
    'classification': E(*CLASSIF, default='restricted'),
    'authorisation_id': T('uuid', description='Required for crime_intelligence cases: an active legal authorisation of the workspace covering crime_intel'),
    'template_id': T('uuid', description='M21: an active case template of this case type; its checklist is copied into the case')},
    ['workspace_id', 'case_number', 'case_type', 'title'],
    'The caller becomes lead investigator and the case opens. Case material is visible only to the lead and to holders of an access grant (403 '
    '`intelligence.authorisation_required` without an active authorisation).')
S['Case'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'case_number': T('text'), 'case_type': E(*CASE_TYPES), 'title': T('text'),
    'classification': E(*CLASSIF), 'authorisation_id': NUL(T('uuid')), 'lead_investigator': T('uuid'),
    'status': E('open', 'suspended', 'closed', 'archived'), 'status_reason': NUL(T('text')), 'opened_at': T('ts'), 'closed_at': NUL(T('ts')),
    'closed_by': NUL(T('uuid')), 'updated_at': T('ts'), 'my_access': E('lead', 'manage', 'contribute', 'read', description='The caller\'s access to the case'),
    'template_id': NUL(T('uuid')), 'checklist_open_required': T('int', description='Required checklist items still open; a case closes only at 0 (M21)')},
    ['id', 'workspace_id', 'case_number', 'case_type', 'title', 'classification', 'lead_investigator', 'status', 'opened_at', 'my_access'])
S['CaseUpdate'] = obj({'title': T('text', minLength=3, maxLength=300), 'classification': E(*CLASSIF), 'status': E('open', 'suspended', 'closed', 'archived'),
    'reason': T('text', minLength=5, maxLength=2000, description='Required to suspend or close'),
    'authorisation_id': T('uuid', description='Only when reopening a suspended case under a new, active authorisation')}, (),
    'The lead or a `manage` holder only. A case goes from open to suspended or closed, from suspended to open or closed, and from closed to archived; '
    'an archived case is final. Number, type, workspace and lead never change. A revoked or expired authorisation suspends its open cases.')
S['CaseAccessGrantCreate'] = obj({'user_id': T('uuid'), 'access_level': E('read', 'contribute', 'manage'),
    'reason': T('text', minLength=5, maxLength=2000, description='Why the person needs to know'), 'expires_at': T('ts')}, ['user_id', 'access_level', 'reason'],
    '`read` reads the case and records the reader\'s own access to evidence; `contribute` also writes findings and, for custodians, handles evidence; '
    '`manage` also grants access and changes the case. Only members of the case\'s workspace; never oneself (403 `intelligence.self_grant`).')
S['CaseAccessGrant'] = obj({'id': T('uuid'), 'case_id': T('uuid'), 'user_id': T('uuid'), 'access_level': E('read', 'contribute', 'manage'), 'reason': NUL(T('text')),
    'granted_by': T('uuid'), 'granted_at': T('ts'), 'expires_at': NUL(T('ts')), 'revoked_at': NUL(T('ts')), 'revoked_by': NUL(T('uuid')), 'revoke_reason': NUL(T('text'))},
    ['id', 'case_id', 'user_id', 'access_level', 'granted_by', 'granted_at'], 'A grant never changes: revoke it and grant again.')
S['FindingCreate'] = obj({'statement': T('text', minLength=5, maxLength=10000), 'confidence': E('low', 'moderate', 'high'), 'consequential': T('bool', default=True),
    'status': E('draft', 'pending_review', default='pending_review'),
    'ai_task_id': T('uuid', description='The AI task the statement came from; its result must have been approved by a person. The finding is then marked ai_assisted.')},
    ['statement', 'confidence'], 'Written by a case investigator who contributes to an open case; the author is the caller.')
S['FindingEdit'] = obj({'statement': T('text', minLength=5, maxLength=10000), 'confidence': E('low', 'moderate', 'high'), 'consequential': T('bool')}, (),
    'Only the author edits, and only a draft.')
S['Finding'] = obj({'id': T('uuid'), 'case_id': T('uuid'), 'statement': T('text'), 'confidence': E('low', 'moderate', 'high'), 'consequential': T('bool'),
    'ai_assisted': T('bool'), 'ai_task_id': NUL(T('uuid')), 'status': E('draft', 'pending_review', 'released', 'withdrawn'), 'created_by': T('uuid'),
    'created_at': T('ts'), 'submitted_at': NUL(T('ts')), 'reviewed_by': NUL(T('uuid')), 'reviewed_at': NUL(T('ts')), 'withdrawn_by': NUL(T('uuid')),
    'withdrawn_at': NUL(T('ts')), 'withdraw_reason': NUL(T('text')), 'updated_at': T('ts')},
    ['id', 'case_id', 'statement', 'confidence', 'consequential', 'ai_assisted', 'status', 'created_by'])
S['FindingReview'] = obj({'decision': E('submit', 'release', 'withdraw'), 'note': T('text', minLength=5, maxLength=2000, description='Required to withdraw')}, ['decision'],
    'submit: the author sends a draft for review. release: a second person with contribute access to the open case (403 `intelligence.same_person` for the '
    'author of a consequential finding); the database records the reviewer. withdraw: with a reason, from any state but withdrawn. Findings are never deleted.')
S['EvidenceUpload'] = obj({'upload_ref': T('text', description='worm://evidence/{tenant}/{sha256}'), 'sha256': T('sha'), 'size_bytes': T('int', minimum=1),
    'version_id': NUL(T('text', description='The object version the store assigned (object-locked storage); null on the development file store')),
    'retain_until': NUL(T('ts', description='End of the compliance-mode object lock; null on the development file store')),
    'legal_hold': T('bool', description='Written under an object legal hold, because a legal hold in force covers the case')},
    ['upload_ref', 'sha256', 'size_bytes', 'version_id', 'retain_until', 'legal_hold'],
    'The object is stored write-once, named by its hash (ADR-0033, ADR-0035). On object-locked storage it is kept in compliance mode for the evidence '
    'retention period; it can be neither overwritten nor deleted through the API.')
S['EvidenceCreate'] = obj({'evidence_number': T('text', minLength=1, maxLength=100), 'description': T('text', minLength=3, maxLength=2000), 'source_id': T('uuid'),
    'observation_id': T('uuid'), 'upload_ref': T('text', description='From POST /intelligence/cases/{caseId}/evidence-uploads'),
    'sha256': T('sha', description='Hash computed by the submitter; must equal the stored object\'s (422 `evidence.hash_mismatch`)'),
    'acquired_at': T('ts'), 'acquired_by': T('uuid', description='Default: the caller'), 'acquisition_method': T('text', minLength=3, maxLength=300)},
    ['evidence_number', 'description', 'upload_ref', 'sha256', 'acquired_at', 'acquisition_method'],
    'The evidence number is the natural key: a retry with the same number, case and hash returns the item.')
S['EvidenceItem'] = obj({'id': T('uuid'), 'case_id': T('uuid'), 'evidence_number': T('text'), 'description': T('text'), 'source_id': NUL(T('uuid')),
    'observation_id': NUL(T('uuid')), 'storage_ref': T('text'),
    'storage_version_id': NUL(T('text', description='The object version registered; every read re-hashes this version. Named in the registration custody event')),
    'sha256': T('sha'), 'size_bytes': T('text', description='Bytes, as a decimal string (64-bit)'),
    'acquired_at': T('ts'), 'acquired_by': T('uuid'), 'acquisition_method': T('text'), 'registered_by': NUL(T('uuid')), 'created_at': T('ts'),
    'media_type': NUL(T('text', description='Sniffed by the server from the bytes at registration (M21); never the uploader\'s word')),
    'derived_from': NUL(T('uuid', description='A redacted copy: the original it was made from (the original never changes)')),
    'derivation': NUL(E('redaction')), 'derivation_detail': NUL(T('json', description='What was redacted: positions and reasons, never the content')),
    'capture_id': NUL(T('uuid', description='The forensic web capture that produced the item'))},
    ['id', 'case_id', 'evidence_number', 'description', 'storage_ref', 'sha256', 'size_bytes', 'acquired_at', 'acquired_by', 'acquisition_method'],
    'Immutable. Registration is recorded as its first custody event.')
CUSTODY = ('acquired', 'registered', 'accessed', 'copied', 'transferred', 'analysed', 'exported', 'sealed', 'returned', 'disposed')
S['CustodyEventCreate'] = obj({'action': E(*[c for c in CUSTODY if c != 'registered']), 'to_custodian': T('uuid', description='Required to transfer'),
    'observed_sha256': T('sha', description='A hash the handler computed; the server also re-computes the stored object\'s'),
    'reason': T('text', minLength=1, maxLength=2000)}, ['action', 'reason'],
    'The actor is the caller. Readers record their own `accessed` and `analysed`; every other action needs the evidence custodian\'s `custody.write` and '
    'contribute access. A sealed item is only accessed, exported, returned or disposed; nothing follows disposal; disposal is refused under a legal hold '
    '(409 `intelligence.legal_hold`). The database numbers and chains each event. A hash that differs from the registered one is refused (422 '
    '`evidence.integrity_failure`) and a SEV2 incident is declared.')
S['CustodyEvent'] = obj({'seq': T('int'), 'evidence_id': T('uuid'), 'action': E(*CUSTODY), 'actor_id': T('uuid'), 'from_custodian': NUL(T('uuid')),
    'to_custodian': NUL(T('uuid')), 'observed_sha256': T('sha'), 'reason': T('text'),
    'occurred_at': T('text', description='UTC, YYYY-MM-DDTHH:MI:SS.microseconds: the form the row hash covers'), 'prev_hash': T('sha'), 'row_hash': T('sha')},
    ['seq', 'evidence_id', 'action', 'actor_id', 'observed_sha256', 'reason', 'occurred_at', 'prev_hash', 'row_hash'])
S['ChainVerification'] = obj({'intact': T('bool', description='The chain verifies and the stored object matches its hash'),
    'first_broken_seq': NUL(T('int')), 'events': T('int'), 'object_intact': T('bool'), 'verified_at': T('ts')},
    ['intact', 'first_broken_seq', 'events', 'object_intact', 'verified_at'])
S['CaseExportCreate'] = obj({'purpose': T('text', minLength=5, maxLength=2000, description='For example: disclosure to the prosecutor in case 12/2026')}, ['purpose'])
S['CaseExport'] = obj({'id': T('uuid'), 'case_id': T('uuid'), 'purpose': T('text'), 'manifest_sha256': T('sha'), 'item_count': T('int'), 'exported_by': T('uuid'),
    'created_at': T('ts'), 'manifest': {'type': 'object', 'description': 'Returned when the export is created: the manifest whose canonical JSON the hash covers'}},
    ['id', 'case_id', 'purpose', 'manifest_sha256', 'item_count', 'exported_by', 'created_at'], 'Never changed.')
S['CaseExportPackage'] = obj({'format': E('thyron.case-export/1'), 'manifest': {'type': 'object'}, 'manifest_sha256': T('sha'),
    'files': {'type': 'object', 'additionalProperties': {'type': 'string', 'format': 'byte'},
              'description': 'items/{evidence_id}: the file, base64; and (M21) custody-report.pdf, VERIFY.txt and SHA256SUMS'},
    'report': obj({'file': T('text'), 'sha256': T('sha'), 'language': T('lang')}, ['file', 'sha256', 'language'],
                  'The printable chain-of-custody report (PDF on the brand), derived from the manifest'),
    'verification': obj({'file': T('text'), 'hash_list': T('text')}, ['file', 'hash_list'], 'Verification instructions and the hash list in sha256sum form')},
    ['format', 'manifest', 'manifest_sha256', 'files'],
    'Verify it anywhere with packages/contracts/tools/verify_case_export.py (Python standard library only).')
INC_CAT = ('public_safety', 'disinformation', 'account_compromise', 'unauthorised_publication', 'data_breach', 'service_outage', 'threat_to_staff', 'other')
SEV = ('SEV1', 'SEV2', 'SEV3', 'SEV4')
INC_ST = ('declared', 'responding', 'stabilised', 'resolved', 'closed')
S['IncidentCreate'] = obj({'workspace_id': T('uuid'), 'incident_number': T('text', minLength=1, maxLength=100), 'title': T('text', minLength=3, maxLength=300),
    'severity': E(*SEV), 'category': E(*INC_CAT),
    'commander_id': T('uuid', description='A member of the workspace who holds incident authority (422 `intelligence.commander_invalid`)'),
    'case_id': T('uuid', description='A case of the workspace the declarer may read')},
    ['workspace_id', 'incident_number', 'title', 'severity', 'category', 'commander_id'],
    'Declared by an incident coordinator with the `incident` module. The database writes the declaration as the first action and sets the '
    'acknowledgement target from the severity (SEV1 15 minutes, SEV2 1 hour, SEV3 4 hours, SEV4 1 day).')
S['Incident'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'incident_number': T('text'), 'title': T('text'), 'severity': E(*SEV),
    'category': E(*INC_CAT), 'case_id': NUL(T('uuid')), 'commander_id': T('uuid'), 'status': E(*INC_ST),
    'declared_at': T('ts'), 'declared_by': NUL(T('uuid')), 'acknowledge_by': T('ts'), 'acknowledged_at': NUL(T('ts')), 'resolved_at': NUL(T('ts')),
    'review_due': NUL(T('date')), 'closed_at': NUL(T('ts')), 'closed_by': NUL(T('uuid')), 'updated_at': T('ts'),
    'acknowledge_overdue': T('bool', description='Still declared after the acknowledgement target'),
    'review_overdue': T('bool', description='Resolved, with the post-incident review date passed')},
    ['id', 'workspace_id', 'incident_number', 'title', 'severity', 'category', 'commander_id', 'status', 'declared_at', 'acknowledge_by'])
S['IncidentUpdate'] = obj({'title': T('text', minLength=3, maxLength=300), 'severity': E(*SEV), 'status': E(*INC_ST), 'commander_id': T('uuid'),
    'review_due': T('date', description='Once resolved. Required to close a SEV1 (within 5 business days of resolution) or a SEV2 (within 10)'),
    'reason': T('text', minLength=5, maxLength=2000)}, ['reason'],
    'The commander or an incident coordinator. An incident goes from declared to responding, stabilised or resolved, between responding and '
    'stabilised, to resolved, then to closed or back to responding; closed is final. Number, workspace, category, case and declaration never change. '
    'The database logs each change with the reason. Closing a SEV1 or SEV2 without a review date is refused (422 `intelligence.review_required`, I-017).')
INC_ACT = ('declared', 'severity_changed', 'assigned', 'status_changed', 'containment', 'communication', 'escalation', 'decision', 'resolved', 'reopened', 'closed', 'note')
S['IncidentActionCreate'] = obj({'action_type': E('containment', 'communication', 'escalation', 'decision', 'note'),
    'description': T('text', minLength=3, maxLength=4000)}, ['action_type', 'description'],
    'The commander or an incident coordinator, while the incident is not closed. The actor is the caller. The declaration and every change are '
    'logged by the platform.')
S['IncidentAction'] = obj({'id': T('int'), 'incident_id': T('uuid'), 'action_type': E(*INC_ACT), 'description': T('text'), 'actor_id': T('uuid'), 'occurred_at': T('ts')},
    ['id', 'incident_id', 'action_type', 'description', 'actor_id', 'occurred_at'], 'Append-only.')

# ---------------------------------------------------------------- compliance
S['AuditEvent'] = obj({'chain_id': T('uuid'), 'seq': T('int'), 'tenant_id': NUL(T('uuid')), 'workspace_id': NUL(T('uuid')),
    'actor_type': E('user', 'service', 'ai_agent', 'system'), 'actor_id': NUL(T('uuid')), 'action': T('text', example='content.version.approved'),
    'object_type': T('text'), 'object_id': NUL(T('uuid')), 'outcome': E('success', 'denied', 'failure'), 'reason': NUL(T('text')),
    'request_id': NUL(T('text')), 'ip_address': NUL(T('text')), 'details': T('json'), 'occurred_at': T('ts'), 'prev_hash': T('sha'), 'row_hash': T('sha')},
    ['chain_id', 'seq', 'actor_type', 'action', 'object_type', 'outcome', 'occurred_at', 'prev_hash', 'row_hash'])
S['AuditChainVerification'] = obj({'intact': T('bool'), 'first_broken_seq': NUL(T('int', description='The first bad row, or -1 when rows are missing from the tail')),
    'events': T('int'), 'last_seq': NUL(T('int')), 'verified_at': T('ts')}, ['intact', 'first_broken_seq', 'events', 'verified_at'])
CC_TYPES = ('content_review', 'policy_breach', 'misuse_report', 'platform_notice', 'legal_request', 'dsr', 'exit', 'audit_finding', 'other')
CC_ST = ('open', 'investigating', 'action_required', 'closed')
S['ComplianceCaseCreate'] = obj({'workspace_id': T('uuid'), 'case_type': E(*[t for t in CC_TYPES if t != 'dsr']), 'subject_ref': T('text', minLength=1, maxLength=300),
    'description': T('text', minLength=5, maxLength=4000), 'owner_id': T('uuid', description='A compliance officer of the tenant; default the caller'),
    'due_at': T('ts', description='In the future')}, ['case_type', 'subject_ref', 'description'],
    'A `dsr` case is opened by logging a data subject request.')
S['ComplianceCase'] = obj({'id': T('uuid'), 'workspace_id': NUL(T('uuid')), 'case_type': E(*CC_TYPES), 'subject_ref': T('text'), 'description': T('text'),
    'status': E(*CC_ST), 'owner_id': T('uuid'), 'due_at': NUL(T('ts')), 'opened_at': T('ts'), 'opened_by': NUL(T('uuid')), 'closed_at': NUL(T('ts')),
    'closed_by': NUL(T('uuid')), 'outcome': NUL(T('text')), 'updated_at': T('ts')},
    ['id', 'case_type', 'subject_ref', 'description', 'status', 'owner_id', 'opened_at'], 'Never deleted.')
S['ComplianceCaseUpdate'] = obj({'status': E(*CC_ST), 'owner_id': T('uuid'), 'due_at': T('ts'), 'description': T('text', minLength=5, maxLength=4000),
    'outcome': T('text', minLength=5, maxLength=4000, description='Required to close'), 'note': T('text', description='Recorded in the audit log')}, (),
    'Type, subject and opening never change; a closed case is final. A `dsr` case closes once its request is completed or refused (409 `compliance.dsr_open`).')
S['PolicyDecision'] = obj({'id': T('int'), 'policy_code': T('text'), 'policy_version': T('text'), 'subject_type': T('text'), 'subject_id': T('uuid'),
    'decision': E('allow', 'block', 'escalate'), 'reasons': T('texts'), 'decided_at': T('ts')},
    ['id', 'policy_code', 'policy_version', 'subject_type', 'subject_id', 'decision', 'decided_at'])
DSR = ('access', 'rectification', 'erasure', 'restriction', 'portability', 'objection')
DSR_ST = ('received', 'verifying', 'in_progress', 'completed', 'refused', 'extended')
S['DataSubjectRequestCreate'] = obj({'request_type': E(*DSR), 'received_at': T('ts', description='Default now; never in the future'),
    'subject_ref': T('text', minLength=1, maxLength=300, description='Pseudonymous reference; identity documents are held in the records system, not here'),
    'description': T('text', minLength=5, maxLength=4000), 'due_at': T('ts', description='A shorter statutory period; default 30 days after receipt')},
    ['request_type', 'subject_ref'], 'Opens a compliance case of type `dsr`, owned by the caller; due within 30 days (NFR-PR-03).')
S['DataSubjectRequest'] = obj({'id': T('uuid'), 'compliance_case_id': T('uuid'), 'request_type': E(*DSR), 'received_at': T('ts'), 'due_at': T('ts'),
    'identity_verified': T('bool'), 'verified_by': NUL(T('uuid')), 'verified_at': NUL(T('ts')), 'status': E(*DSR_ST),
    'extension_reason': NUL(T('text')), 'refusal_reason': NUL(T('text')), 'response_ref': NUL(T('text')), 'completed_at': NUL(T('ts')),
    'completed_by': NUL(T('uuid')), 'updated_at': T('ts'), 'overdue': T('bool')},
    ['id', 'compliance_case_id', 'request_type', 'received_at', 'due_at', 'identity_verified', 'status', 'overdue'])
S['DataSubjectRequestUpdate'] = obj({'status': E(*DSR_ST), 'identity_verified': {'type': 'boolean', 'enum': [True]}, 'response_ref': T('text', minLength=1, maxLength=500),
    'due_at': T('ts', description='Only with an extension'), 'extension_reason': T('text', minLength=5, maxLength=2000),
    'refusal_reason': T('text', minLength=5, maxLength=2000)}, (),
    'received → verifying → in_progress → completed, refusable at any step; verifying or in_progress → extended once, with a reason, to at most 90 days '
    'after receipt. Work starts only once identity is verified (409 `compliance.identity_unverified`). Completed needs `response_ref`, refused '
    '`refusal_reason`; both are final.')
S['LegalHoldScope'] = obj({'observation_ids': {'type': 'array', 'items': T('uuid'), 'minItems': 1, 'maxItems': 1000},
    'evidence_ids': {'type': 'array', 'items': T('uuid'), 'minItems': 1, 'maxItems': 1000}, 'collection_task_id': T('uuid'), 'case_id': T('uuid'),
    'workspace_id': T('uuid')}, (), 'At least one key; everything named must exist in the tenant (422 `compliance.hold_scope_invalid`).')
S['LegalHoldCreate'] = obj({'scope': {'$ref': '#/components/schemas/LegalHoldScope'}, 'reason': T('text', minLength=5, maxLength=2000)}, ['scope', 'reason'],
    'Held data is kept from retention deletion and evidence disposal until the hold is released.')
S['LegalHold'] = obj({'id': T('uuid'), 'scope': {'$ref': '#/components/schemas/LegalHoldScope'}, 'reason': T('text'), 'placed_by': T('uuid'), 'placed_at': T('ts'),
    'released_by': NUL(T('uuid')), 'released_at': NUL(T('ts')), 'release_reason': NUL(T('text'))}, ['id', 'scope', 'reason', 'placed_by', 'placed_at'],
    'Never changed except by its release, which is final.')
DATA_CLASSES = ('identity_accounts', 'draft_content', 'published_content', 'ai_execution_logs', 'ai_usage', 'editorial_approvals', 'publishing_records',
    'monitoring_events', 'observations', 'intelligence_cases', 'evidence', 'legal_authorisations', 'audit_events', 'commercial_records')
S['RetentionPolicyCreate'] = obj({'data_class': E(*DATA_CLASSES), 'retention_days': T('int', minimum=1, maximum=36500),
    'action': E('delete', 'anonymise', 'archive', default='delete'), 'legal_basis': T('text', minLength=3, maxLength=500),
    'effective_from': T('date', description='Today or later, never retroactive')}, ['data_class', 'retention_days', 'legal_basis', 'effective_from'],
    'Approved by the caller. A policy never changes: a later one supersedes it. The worker\'s round applies `observations` today.')
S['RetentionPolicy'] = obj({'id': T('uuid'), 'data_class': E(*DATA_CLASSES), 'retention_days': T('int'), 'action': E('delete', 'anonymise', 'archive'),
    'legal_basis': T('text'), 'approved_by': T('uuid'), 'effective_from': T('date'), 'created_at': T('ts'),
    'in_force': T('bool', description='The latest policy of its class in effect today')},
    ['id', 'data_class', 'retention_days', 'action', 'legal_basis', 'approved_by', 'effective_from', 'in_force'])
S['DataExportCreate'] = obj({'termination_related': T('bool', default=False, description='An export on termination; names the open exit compliance case'),
    'exit_case_id': T('uuid', description='The customer\'s open `exit` compliance case; required exactly when termination_related'),
    'scope': T('text', default='full', description='Always `full`: every table holding the customer\'s data, across all workspaces'),
    'format': E('jsonl+files', 'csv+files', 'sql_dump', default='jsonl+files',
                description='Only `jsonl+files` is produced; the others are refused with `422 compliance.export_format_unsupported`')})
EXPORT_FILE = obj({'file': T('text'), 'bytes': T('int'), 'sha256': T('sha'), 'ref': T('text', description='Write-once store reference')}, ['file', 'bytes', 'sha256'])
S['DataExportManifest'] = obj({'format': T('text', const='thyron.data-export/1'), 'export_id': T('uuid'), 'tenant_id': T('uuid'), 'requested_by': T('uuid'),
    'requested_at': T('ts'), 'produced_at': T('ts'), 'termination_related': T('bool'), 'exit_case_id': NUL(T('uuid')),
    'tables': {'type': 'array', 'items': obj({'table': T('text', description='schema.table'), 'file': T('text', description='tables/<schema>.<table>.jsonl'),
        'rows': T('int'), 'bytes': T('int'), 'sha256': T('sha'), 'ref': T('text'), 'excluded_columns': T('texts', description='Credential columns left out')},
        ['table', 'file', 'rows', 'bytes', 'sha256'])},
    'files': {'type': 'array', 'items': obj({'kind': E('evidence'), 'evidence_id': T('uuid'), 'evidence_number': T('text'), 'file': T('text', description='files/evidence/<id>'),
        'bytes': T('int'), 'sha256': T('sha', description='The hash the evidence item was registered with'), 'ref': T('text')}, ['kind', 'evidence_id', 'file', 'bytes', 'sha256'])},
    'exclusions': {'type': 'array', 'items': obj({'table': T('text'), 'column': NUL(T('text')), 'reason': T('text')}, ['table', 'column', 'reason'])},
    'skipped_files': {'type': 'array', 'items': obj({'evidence_id': T('uuid'), 'reason': T('text')}, ['evidence_id', 'reason'])},
    'legal_holds': {'type': 'array', 'description': 'Holds in force when the export was produced; held data survives the deletion after an exit',
        'items': obj({'id': T('uuid'), 'scope': T('json'), 'reason': T('text'), 'placed_at': T('ts')}, ['id', 'scope', 'reason', 'placed_at'])},
    'totals': obj({'tables': T('int'), 'rows': T('int'), 'files': T('int'), 'bytes': T('int')}, ['tables', 'rows', 'files', 'bytes']),
    'hashing': T('text')},
    ['format', 'export_id', 'tenant_id', 'tables', 'files', 'exclusions', 'totals'],
    'Its hash (manifest_sha256) is the SHA-256 of its canonical JSON: keys sorted at every level, no whitespace, UTF-8.')
S['DataExport'] = obj({'id': T('uuid'), 'requested_by': T('uuid'), 'termination_related': T('bool'), 'exit_case_id': NUL(T('uuid')), 'scope': T('text'),
    'format': E('jsonl+files', 'csv+files', 'sql_dump'), 'status': E('requested', 'in_progress', 'delivered', 'failed'), 'requested_at': T('ts'),
    'due_at': T('ts', description='30 days after the request (NFR-PO-03)'), 'started_at': NUL(T('ts')), 'delivered_at': NUL(T('ts')), 'failed_at': NUL(T('ts')),
    'failure_reason': NUL(T('text')), 'manifest_sha256': NUL(T('sha')), 'table_count': NUL(T('int')), 'file_count': NUL(T('int')), 'row_count': NUL(T('int')),
    'total_bytes': NUL(T('int')), 'confirmed_at': NUL(T('ts')), 'confirmed_by': NUL(T('uuid')),
    'deletion_due_at': NUL(T('ts', description='After an exit: 30 days after receipt was confirmed (NFR-PO-04)')), 'overdue': T('bool'),
    'manifest': NUL(ref('DataExportManifest'))}, ['id', 'requested_by', 'termination_related', 'format', 'status', 'requested_at', 'due_at'])
S['DataExportFile'] = obj({'export_id': T('uuid'), 'name': T('text'), 'kind': E('table', 'evidence'), 'bytes': T('int'), 'sha256': T('sha'),
    'content_base64': T('text', contentEncoding='base64')}, ['export_id', 'name', 'kind', 'bytes', 'sha256', 'content_base64'])
LOCATIONS = {'type': 'array', 'minItems': 1, 'maxItems': 20, 'uniqueItems': True, 'items': T('text', pattern=r'^[A-Za-z0-9][A-Za-z0-9_.:-]{0,62}$')}
AI_LOCATIONS = dict(LOCATIONS, minItems=0, description='Required once one of the customer\'s modules uses AI; checked against the national AI processing regions')
REG_STATUS = E('planned', 'provisioning', 'active', 'decommissioning', 'decommissioned', 'cancelled')
VENDOR = E('standing', 'just_in_time', 'none', description='THYRON\'s access to the environment holding customer data; never standing for customer-operated, hybrid or sovereign deployments')
CLOUD_PLANE = {'type': 'array', 'maxItems': 30, 'items': T('text', pattern=r'^[a-z][a-z0-9_]{1,63}$'),
    'description': 'Hybrid only, and required there: the data classes the THYRON cloud plane holds'}
TRANSFER = T('text', minLength=5, maxLength=500, description='The documented mechanism for locations outside the country\'s regions where transfers need safeguards')
S['DeploymentRegistration'] = obj({'id': RO(T('uuid')), 'tenant_id': T('uuid'), 'licence_id': T('uuid'),
    'deployment_model': E('vendor_operated', 'customer_operated', 'hybrid'), 'technical_mode': E('shared_cloud', 'dedicated_cloud', 'private', 'hybrid'),
    'global_deployment_id': NUL(T('uuid')), 'status': REG_STATUS, 'data_storage_locations': LOCATIONS, 'processing_locations': LOCATIONS,
    'backup_locations': LOCATIONS, 'access_locations': LOCATIONS, 'ai_processing_locations': AI_LOCATIONS, 'customer_managed_keys': T('bool'),
    'vendor_access': VENDOR, 'cloud_plane_data': CLOUD_PLANE, 'transfer_mechanism': NUL(TRANSFER), 'registered_by': NUL(T('uuid')), 'registered_at': T('ts'),
    'status_changed_at': T('ts'), 'activated_at': NUL(T('ts')), 'decommissioned_at': NUL(T('ts')), 'updated_at': T('ts')},
    ['id', 'tenant_id', 'licence_id', 'deployment_model', 'technical_mode', 'status', 'data_storage_locations', 'processing_locations', 'backup_locations',
     'access_locations', 'ai_processing_locations', 'customer_managed_keys', 'vendor_access'],
    'Where a customer\'s deployment keeps and processes data (C-009). Never deleted; its customer, licence, model and mode never change.')
S['DeploymentRegistrationCreate'] = obj({'licence_id': T('uuid'), 'deployment_model': E('vendor_operated', 'customer_operated', 'hybrid'),
    'technical_mode': E('shared_cloud', 'dedicated_cloud', 'private', 'hybrid'), 'global_deployment_id': T('uuid'),
    'data_storage_locations': LOCATIONS, 'processing_locations': LOCATIONS, 'backup_locations': LOCATIONS, 'access_locations': LOCATIONS,
    'ai_processing_locations': AI_LOCATIONS, 'customer_managed_keys': T('bool', default=False), 'vendor_access': dict(VENDOR, default='just_in_time'),
    'cloud_plane_data': CLOUD_PLANE, 'transfer_mechanism': TRANSFER, 'reason': T('text', minLength=5, maxLength=500)},
    ['licence_id', 'deployment_model', 'technical_mode', 'data_storage_locations', 'processing_locations', 'backup_locations', 'access_locations'],
    'Registered as planned.')
S['DeploymentRegistrationUpdate'] = obj({'status': E('provisioning', 'active', 'decommissioning', 'decommissioned', 'cancelled'),
    'global_deployment_id': NUL(T('uuid')), 'data_storage_locations': LOCATIONS, 'processing_locations': LOCATIONS, 'backup_locations': LOCATIONS,
    'access_locations': LOCATIONS, 'ai_processing_locations': AI_LOCATIONS, 'customer_managed_keys': T('bool'), 'vendor_access': VENDOR,
    'cloud_plane_data': CLOUD_PLANE, 'transfer_mechanism': NUL(TRANSFER), 'reason': T('text', minLength=5, maxLength=500)}, ['reason'],
    'Name at least one change. planned → provisioning → active → decommissioning → decommissioned; cancelled before it goes live.')
S['DeploymentRegistrationChange'] = obj({'id': T('int'), 'registration_id': T('uuid'), 'change_type': E('registered', 'status_changed', 'changed'),
    'from_status': NUL(T('text')), 'to_status': T('text'), 'changed_fields': T('texts'), 'previous': T('json', description='The values the change replaced'),
    'reason': T('text'), 'actor_id': NUL(T('uuid', description='The THYRON commercial administrator')), 'occurred_at': T('ts')},
    ['id', 'registration_id', 'change_type', 'to_status', 'changed_fields', 'previous', 'reason', 'occurred_at'], 'Written by the database; append-only.')
S['LegalHoldCreate'] = obj({'scope': {'$ref': '#/components/schemas/LegalHoldScope'}, 'reason': T('text', minLength=5, maxLength=2000)}, ['scope', 'reason'],
    'Held data is kept from retention deletion and evidence disposal until the hold is released.')
S['LegalHold'] = obj({'id': T('uuid'), 'scope': {'$ref': '#/components/schemas/LegalHoldScope'}, 'reason': T('text'), 'placed_by': T('uuid'), 'placed_at': T('ts'),
    'released_by': NUL(T('uuid')), 'released_at': NUL(T('ts')), 'release_reason': NUL(T('text'))}, ['id', 'scope', 'reason', 'placed_by', 'placed_at'],
    'Never changed except by its release, which is final.')
DATA_CLASSES = ('identity_accounts', 'draft_content', 'published_content', 'ai_execution_logs', 'ai_usage', 'editorial_approvals', 'publishing_records',
    'monitoring_events', 'observations', 'intelligence_cases', 'evidence', 'legal_authorisations', 'audit_events', 'commercial_records')
S['RetentionPolicyCreate'] = obj({'data_class': E(*DATA_CLASSES), 'retention_days': T('int', minimum=1, maximum=36500),
    'action': E('delete', 'anonymise', 'archive', default='delete'), 'legal_basis': T('text', minLength=3, maxLength=500),
    'effective_from': T('date', description='Today or later, never retroactive')}, ['data_class', 'retention_days', 'legal_basis', 'effective_from'],
    'Approved by the caller. A policy never changes: a later one supersedes it. The worker\'s round applies `observations` today.')
S['RetentionPolicy'] = obj({'id': T('uuid'), 'data_class': E(*DATA_CLASSES), 'retention_days': T('int'), 'action': E('delete', 'anonymise', 'archive'),
    'legal_basis': T('text'), 'approved_by': T('uuid'), 'effective_from': T('date'), 'created_at': T('ts'),
    'in_force': T('bool', description='The latest policy of its class in effect today')},
    ['id', 'data_class', 'retention_days', 'action', 'legal_basis', 'approved_by', 'effective_from', 'in_force'])
S['DataExportCreate'] = obj({'termination_related': T('bool'), 'scope': T('text', default='full'), 'format': E('jsonl+files', 'csv+files', 'sql_dump')})
S['DataExport'] = obj({'id': T('uuid'), 'requested_by': T('uuid'), 'termination_related': T('bool'), 'scope': T('text'), 'format': E('jsonl+files', 'csv+files', 'sql_dump'),
    'status': E('requested', 'in_progress', 'delivered', 'failed'), 'manifest_sha256': NUL(T('sha')), 'requested_at': T('ts'), 'delivered_at': NUL(T('ts')),
    'download_url': NUL(T('text', format='uri'))}, ['id', 'requested_by', 'format', 'status', 'requested_at'])
S['LegalHoldCreate'] = obj({'scope': T('json', description='Object types and ids, or a case'), 'reason': T('text')}, ['scope', 'reason'])
S['LegalHold'] = obj({'id': T('uuid'), 'scope': T('json'), 'reason': T('text'), 'placed_by': T('uuid'), 'placed_at': T('ts'), 'released_by': NUL(T('uuid')),
    'released_at': NUL(T('ts'))}, ['id', 'scope', 'reason', 'placed_by', 'placed_at'])


# Deletion after exit (M14; NFR-PO-04; specification 22 §9; ADR-0035)
DEL_STATUS = ('scheduled', 'blocked', 'executing', 'executed', 'completed')
S['TenantDeletionSchedule'] = obj({'export_id': T('uuid', description='The customer\'s exit export, delivered and confirmed by its owner'),
    'execute_after': T('ts', description='Default: when the 30-day clock ends. Later only with contract_reference (422 `compliance.contract_reference_required`); '
                                         'never earlier (422 `compliance.deletion_too_early`)'),
    'contract_reference': T('text', minLength=2, maxLength=200, description='The contract clause that sets a later deletion'),
    'reason': T('text', minLength=5, maxLength=500)}, ['export_id', 'reason'])
S['HoldRef'] = obj({'id': T('uuid'), 'placed_at': T('ts'), 'released_at': NUL(T('ts')), 'scope': T('texts', description='The kinds of thing the hold names')}, ['id'])
S['TenantDeletion'] = obj({'id': T('uuid'), 'tenant_id': T('uuid'), 'export_id': T('uuid'), 'export_manifest_sha256': T('sha'), 'export_confirmed_at': T('ts'),
    'status': E(*DEL_STATUS), 'deletion_due_at': T('ts'), 'execute_after': T('ts'), 'contract_reference': NUL(T('text')), 'schedule_reason': T('text'),
    'scheduled_by': T('uuid'), 'scheduled_at': T('ts'), 'blocked_at': NUL(T('ts')), 'blocking_holds': {'type': 'array', 'items': ref('HoldRef')},
    'started_at': NUL(T('ts')), 'executed_at': NUL(T('ts')), 'executed_by': NUL(T('text')), 'holds_at_execution': {'type': 'array', 'items': ref('HoldRef')},
    'key_outcome': E('pending', 'scheduled_for_destruction', 'destroyed', 'not_applicable'), 'key_id': NUL(T('text')), 'key_destroy_at': NUL(T('ts')),
    'key_evidence': NUL(T('text')), 'key_recorded_by': NUL(T('uuid')), 'key_recorded_at': NUL(T('ts')), 'certificate_sha256': NUL(T('sha')),
    'completed_by': NUL(T('uuid')), 'completed_at': NUL(T('ts')),
    'tables': {'type': 'array', 'items': ref('TenantDeletionTable'), 'description': 'In GET /global/tenant-deletions/{deletionId} only'},
    'objects': {'type': 'array', 'items': ref('TenantDeletionObject'), 'description': 'In GET /global/tenant-deletions/{deletionId} only'}},
    ['id', 'tenant_id', 'export_id', 'status', 'deletion_due_at', 'execute_after', 'scheduled_by', 'scheduled_at', 'key_outcome'],
    'Refused while a legal hold is in force (409 `compliance.legal_hold_in_force`, naming the holds); a hold placed while it runs blocks it until released.')
S['TenantDeletionTable'] = obj({'table_name': T('text'), 'disposition': E('delete', 'retain', 'anonymise', 'partial'), 'reason': T('text'), 'ord': T('int'),
    'rows_before': T('text', description='Decimal string'), 'rows_after': NUL(T('text')), 'deleted_rows': T('text'), 'anonymised_rows': T('text'), 'done': T('bool')},
    ['table_name', 'disposition', 'reason', 'rows_before'])
S['TenantDeletionObject'] = obj({'ref': T('text'), 'sha256': T('sha'), 'purpose': E('evidence', 'export'), 'evidence_id': NUL(T('uuid')), 'version_id': NUL(T('text')),
    'state': NUL(E('absent', 'retained_under_object_lock', 'awaiting_lifecycle_expiry', 'object_legal_hold')), 'size_bytes': NUL(T('text')),
    'retain_until': NUL(T('ts')), 'checked_at': NUL(T('ts'))}, ['ref', 'sha256', 'purpose'],
    'Objects under object lock cannot be deleted before retain_until; the bucket\'s lifecycle rule deletes them when it ends.')
S['KeyDestruction'] = obj({'outcome': E('scheduled_for_destruction', 'destroyed', 'not_applicable'),
    'key_id': T('text', minLength=1, maxLength=2048, description='The per-tenant data key (required unless not_applicable)'),
    'destroy_at': T('ts', description='When the key service destroys a key scheduled for destruction (required then, in the future)'),
    'evidence': T('text', minLength=5, maxLength=2000, description='What the person did with the key service and its evidence (request id, second officer)')},
    ['outcome', 'evidence'], 'Records a step a person performs with the key service; the platform cannot verify it (422 `compliance.key_step_invalid`).')
S['DeletionCertificate'] = obj({'deletion_id': T('uuid'), 'tenant_id': T('uuid'), 'certificate': T('json', description='Format `thyron.deletion-certificate/1`'),
    'certificate_sha256': T('sha', description='SHA-256 of `text`'), 'text': T('text', description='The canonical JSON (keys sorted, no whitespace, UTF-8) that was hashed; '
    'sign it offline with `thyron-release certificate sign`'), 'completed_at': T('ts')}, ['deletion_id', 'certificate', 'certificate_sha256', 'text'])

# Certified-partner programme and in-country support (M15; specification 10 §6.3–§6.4, 20 §14, 23 §9; migration 0030; docs/partners/PROGRAMME.md)
P_STATUS = ('onboarding', 'active', 'suspended', 'terminated')
P_TERMS = ('none', 'negotiation', 'signed', 'terminated')
P_SCOPES = ('installation', 'support', 'sovereign_operation', 'managed_operations')
P_LEVELS = ('associate', 'professional', 'expert')
P_TIERS = ('standard', 'extended_hours', 'platform_24x7', 'national_managed')
P_CERT_STATUS = ('pending', 'active', 'suspended', 'revoked', 'expired', 'superseded', 'withdrawn')
P_ENG_STATUS = ('active', 'suspended', 'removed')
P_ARR_STATUS = ('planned', 'active', 'suspended', 'ended', 'cancelled')
P_REF = lambda lo, hi, d=None: T('text', minLength=lo, maxLength=hi, **({'description': d} if d else {}))
P_TIER_LIST = {'type': 'array', 'maxItems': 4, 'uniqueItems': True, 'items': E(*P_TIERS),
    'description': 'The support tiers (NFR-SU-01..04) a support certification covers: required, and only, for scope `support`'}
P_SCOPE_LIST = {'type': 'array', 'minItems': 1, 'maxItems': 4, 'uniqueItems': True, 'items': E(*P_SCOPES)}
P_GAPS = {'type': 'array', 'items': T('text'), 'description': 'Why the partner does not cover the arrangement today: `partner_not_active`, `environment_not_open`, '
    '`country_not_served`, or each scope its certifications (the organisation\'s and an active engineer\'s, valid today and covering the tier) do not cover. '
    'Empty when covered. A live arrangement that loses its cover is flagged here, never ended automatically.'}
S['PartnerCountry'] = obj({'partner_id': T('uuid'), 'country_id': T('uuid'), 'status': E('active', 'withdrawn'), 'added_by': NUL(T('uuid')), 'added_at': T('ts'),
    'withdrawn_at': NUL(T('ts'))}, ['country_id', 'status'])
S['Partner'] = obj({'id': RO(T('uuid')), 'code': T('text', pattern='^[a-z][a-z0-9-]{2,39}$'), 'legal_name': T('text'), 'registration_reference': NUL(T('text')),
    'headquarters_country_id': T('uuid'), 'contact_reference': NUL(T('text')), 'status': E(*P_STATUS), 'status_reason': NUL(T('text')),
    'agreement_reference': NUL(T('text', description='The partner agreement, by reference')),
    'commercial_terms_status': E(*P_TERMS, description='The state of the partner agreement. Its terms (prices, revenue share) are the owner\'s open decision and are not stored'),
    'created_by': NUL(T('uuid')), 'created_at': T('ts'), 'updated_at': T('ts'), 'status_changed_at': T('ts'),
    'countries': {'type': 'array', 'items': ref('PartnerCountry'), 'description': 'The countries it may serve'}},
    ['id', 'code', 'legal_name', 'headquarters_country_id', 'status', 'commercial_terms_status', 'countries'],
    'A certified-partner organisation. onboarding → active ↔ suspended → terminated (final). Active needs a signed agreement and a country.')
S['PartnerCreate'] = obj({'code': T('text', pattern='^[a-z][a-z0-9-]{2,39}$'), 'legal_name': P_REF(2, 200), 'registration_reference': P_REF(1, 100),
    'headquarters_country_id': T('uuid'), 'contact_reference': P_REF(3, 200, 'A role mailbox or desk, not a person\'s private details'),
    'reason': REASON}, ['code', 'legal_name', 'headquarters_country_id'], 'Registered as onboarding, with no agreement.')
S['PartnerUpdate'] = obj({'legal_name': P_REF(2, 200), 'registration_reference': NUL(P_REF(1, 100)), 'contact_reference': NUL(P_REF(3, 200)),
    'status': E('active', 'suspended', 'terminated'), 'reason': REASON}, ['reason'], 'Name at least one change.')
S['PartnerAgreement'] = obj({'agreement_reference': NUL(P_REF(3, 200)), 'commercial_terms_status': E(*P_TERMS), 'reason': REASON},
    ['agreement_reference', 'commercial_terms_status', 'reason'],
    'Signed and in negotiation need a reference; an active or suspended partner keeps a signed agreement; terminated is final.')
S['PartnerCountrySet'] = obj({'status': E('active', 'withdrawn'), 'reason': REASON}, ['status'],
    'Adds the country (active) or changes its state; a change gives its reason. Withdrawal is refused while a live arrangement there depends on it, '
    'and for the last country of an active partner.')
S['PartnerEngineer'] = obj({'id': RO(T('uuid')), 'partner_id': T('uuid'), 'display_name': T('text'),
    'partner_staff_reference': T('text', description='The partner\'s own staff reference; no other personal data is kept'),
    'status': E(*P_ENG_STATUS), 'status_reason': NUL(T('text')), 'created_by': NUL(T('uuid')), 'created_at': T('ts'), 'updated_at': T('ts')},
    ['id', 'partner_id', 'display_name', 'partner_staff_reference', 'status'], 'A named certified engineer. active ↔ suspended → removed (final).')
S['PartnerEngineerCreate'] = obj({'display_name': P_REF(2, 200), 'partner_staff_reference': T('text', pattern=r'^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$'), 'reason': REASON},
    ['display_name', 'partner_staff_reference'])
S['PartnerEngineerUpdate'] = obj({'display_name': P_REF(2, 200), 'status': E(*P_ENG_STATUS), 'reason': REASON}, ['reason'], 'Name at least one change.')
S['PartnerCertification'] = obj({'id': RO(T('uuid')), 'partner_id': T('uuid'), 'engineer_id': NUL(T('uuid', description='Null: the organisation\'s own certification')),
    'scope': E(*P_SCOPES), 'level': E(*P_LEVELS), 'support_tiers': P_TIER_LIST, 'valid_from': T('date'), 'expires_on': T('date'),
    'days_remaining': T('int', description='Days until expires_on (negative once past)'), 'evidence_reference': T('text', description='Where the assessment evidence is kept'),
    'issuer': T('text', description='The certifying body or THYRON assessor'), 'renews_id': NUL(T('uuid', description='The certification this one renews')),
    'status': E(*P_CERT_STATUS), 'status_reason': NUL(T('text')), 'proposed_by': NUL(T('uuid')), 'issued_by': NUL(T('uuid')), 'issued_at': NUL(T('ts')),
    'suspended_by': NUL(T('uuid')), 'revoked_by': NUL(T('uuid')), 'revoked_at': NUL(T('ts')), 'expiry_notified_at': NUL(T('ts')), 'created_at': T('ts'),
    'updated_at': T('ts'), 'status_changed_at': T('ts')},
    ['id', 'partner_id', 'scope', 'level', 'support_tiers', 'valid_from', 'expires_on', 'evidence_reference', 'issuer', 'status'],
    'A certification record. pending → active (issued by a second super administrator) ↔ suspended (reinstated by someone other than who suspended it); '
    'revoked, withdrawn (pending only), expired (by the expiry check) and superseded (by an issued renewal) are final. At most three years long.')
P_CERT_TERMS = {'level': E(*P_LEVELS), 'support_tiers': dict(P_TIER_LIST, default=[]), 'valid_from': T('date'),
    'expires_on': T('date', description='Today or later, at most three years after valid_from'), 'evidence_reference': P_REF(5, 500), 'issuer': P_REF(2, 200), 'reason': REASON}
S['PartnerCertificationCreate'] = obj(dict({'partner_id': T('uuid'), 'engineer_id': T('uuid', description='Omit for the organisation\'s certification'),
    'scope': E(*P_SCOPES)}, **P_CERT_TERMS), ['partner_id', 'scope', 'level', 'valid_from', 'expires_on', 'evidence_reference', 'issuer'],
    'Proposed as pending. One pending and one current (active or suspended) record per holder and scope (409 `partner.certification_exists`).')
S['PartnerCertificationRenewal'] = obj(dict(P_CERT_TERMS), ['level', 'valid_from', 'expires_on', 'evidence_reference', 'issuer'],
    'A new pending record for the same holder and scope; issuing it supersedes the active or expired record it renews.')
S['PartnerReason'] = obj({'reason': REASON}, ['reason'])
S['PartnerExpiringCertification'] = {'allOf': [ref('PartnerCertification'), {'type': 'object', 'properties': {
    'past_expiry': T('bool', description='Past its date but not yet marked expired by the check'),
    'live_arrangements': T('int', description='Active or suspended support arrangements of the partner in its scope')}, 'required': ['past_expiry', 'live_arrangements']}]}
S['PartnerCertificationExpiry'] = obj({'as_of': T('date'), 'within_days': T('int'), 'items': {'type': 'array', 'items': ref('PartnerExpiringCertification')}},
    ['as_of', 'within_days', 'items'], 'Active and suspended certifications expiring within the window or already past their date, soonest first (at most 500).')
S['PartnerExpiryRunRequest'] = obj({'notice_days': T('int', minimum=1, maximum=365)}, ['notice_days'])
S['PartnerExpiryResult'] = obj({'certification_id': T('uuid'), 'partner_id': T('uuid'), 'engineer_id': NUL(T('uuid')), 'scope': E(*P_SCOPES), 'expires_on': T('date'),
    'outcome': E('expired', 'expiring'), 'live_arrangements': T('int')}, ['certification_id', 'partner_id', 'scope', 'expires_on', 'outcome', 'live_arrangements'])
S['PartnerExpiryRun'] = obj({'notice_days': T('int'), 'results': {'type': 'array', 'items': ref('PartnerExpiryResult')}}, ['notice_days', 'results'],
    'Each certification is announced as expiring once; one past its date becomes expired.')
S['SupportArrangement'] = obj({'id': RO(T('uuid')), 'partner_id': T('uuid'), 'environment_id': T('uuid', description='The national environment supported'),
    'tenant_id': NUL(T('uuid', description='The customer supported; null for the whole environment')), 'deployment_registration_id': NUL(T('uuid')),
    'scopes': P_SCOPE_LIST, 'support_tier': NUL(E(*P_TIERS)), 'starts_on': T('date'), 'ends_on': NUL(T('date')), 'agreement_reference': NUL(T('text')),
    'status': E(*P_ARR_STATUS), 'status_reason': NUL(T('text')), 'created_by': NUL(T('uuid')), 'created_at': T('ts'), 'updated_at': T('ts'),
    'status_changed_at': T('ts'), 'activated_at': NUL(T('ts')), 'ended_at': NUL(T('ts')), 'cover_gaps': P_GAPS},
    ['id', 'partner_id', 'environment_id', 'scopes', 'starts_on', 'status', 'cover_gaps'],
    'In-country support by a certified partner. planned → active ↔ suspended → ended; cancelled before it goes live. Its partner, environment, customer '
    'and deployment never change. Kept with the customer\'s records and exported with them.')
S['SupportArrangementCreate'] = obj({'partner_id': T('uuid'), 'environment_id': T('uuid'), 'tenant_id': T('uuid', description='A customer of that environment'),
    'deployment_registration_id': T('uuid', description='The customer\'s deployment registration (needs tenant_id)'), 'scopes': P_SCOPE_LIST,
    'support_tier': dict(E(*P_TIERS), description='Required, and only, when scopes include support'), 'starts_on': T('date'), 'ends_on': T('date'),
    'agreement_reference': P_REF(3, 200), 'reason': REASON}, ['partner_id', 'environment_id', 'scopes', 'starts_on'],
    'Planned. Refused unless the partner is active, serves the environment\'s country and is certified for every scope and the tier '
    '(409 `partner.not_active`, `partner.country_not_served`, `partner.not_certified`).')
S['SupportArrangementUpdate'] = obj({'scopes': P_SCOPE_LIST, 'support_tier': NUL(E(*P_TIERS)), 'starts_on': T('date'), 'ends_on': NUL(T('date')),
    'agreement_reference': NUL(P_REF(3, 200)), 'status': E('active', 'suspended', 'ended', 'cancelled'), 'reason': REASON}, ['reason'],
    'Name at least one change. Activation and a change of scope or tier check the partner\'s cover again.')
S['PartnerRegistryChange'] = obj({'id': T('int'), 'object_type': E('partner', 'partner_country', 'partner_engineer', 'partner_certification', 'support_arrangement'),
    'object_id': T('uuid'), 'partner_id': T('uuid'), 'change_type': T('text'), 'from_status': NUL(T('text')), 'to_status': NUL(T('text')),
    'changed_fields': T('texts'), 'previous': T('json', description='The values the change replaced'), 'reason': NUL(T('text')), 'actor_id': NUL(T('uuid')),
    'occurred_at': T('ts')}, ['id', 'object_type', 'object_id', 'partner_id', 'change_type', 'changed_fields', 'previous', 'occurred_at'],
    'Written by the database; append-only.')

# ---------------------------------------------------------------- operations
paths = OrderedDict()
ERR = {'400': 'BadRequest', '401': 'Unauthorized', '403': 'Forbidden', '404': 'NotFound', '409': 'Conflict', '422': 'Unprocessable', '429': 'TooManyRequests',
       '413': 'PayloadTooLarge', '415': 'UnsupportedMediaType'}

def op(method, path, op_id, summary, tag, roles, module=None, body=None, resp=None, status='200', lst=False, idem=False,
       desc=None, query=None, errors=('400', '401', '403', '404', '429'), ws=True, source='F', staff=False, arr=False):
    # arr: the whole (small) collection in one answer, a list envelope without cursor parameters (M18).
    params = [{'$ref': '#/components/parameters/RequestId'}]
    if ws: params.append({'$ref': '#/components/parameters/WorkspaceId'})
    if idem: params.append({'$ref': '#/components/parameters/IdempotencyKey'})
    for seg in path.split('/'):
        if seg.startswith('{'):
            n = seg[1:-1]
            params.append({'name': n, 'in': 'path', 'required': True,
                           'schema': {'type': 'string', 'pattern': '^[a-z][a-z_]{1,40}$'} if n.endswith('Code') else T('uuid')})
    if lst:
        params += [{'$ref': '#/components/parameters/Cursor'}, {'$ref': '#/components/parameters/Limit'}]
    for q in (query or []):
        params.append(q)
    o = OrderedDict()
    o['operationId'] = op_id
    o['summary'] = summary
    if desc and not staff: o['description'] = desc
    o['tags'] = [tag]
    o['x-thyron-roles'] = list(roles)
    if module: o['x-thyron-module'] = module
    o['x-thyron-source'] = source
    if staff:
        o['security'] = [{'staffBearer': []}]
        o['description'] = (desc + '\n\n' if desc else '') + STAFF_NOTE
    o['parameters'] = params
    if body:
        o['requestBody'] = {'required': True, 'content': {'application/json': {'schema': ref(body)}}}
    rs = OrderedDict()
    hdr = {'X-Request-Id': {'$ref': '#/components/headers/X-Request-Id'}, 'RateLimit-Limit': {'$ref': '#/components/headers/RateLimit-Limit'},
           'RateLimit-Remaining': {'$ref': '#/components/headers/RateLimit-Remaining'}, 'RateLimit-Reset': {'$ref': '#/components/headers/RateLimit-Reset'}}
    if resp is None:
        rs[status] = {'description': 'Done', 'headers': hdr}
    else:
        nm = resp + ('List' if lst or arr else '') + 'Envelope'
        if nm not in S:
            S[nm] = envlist(resp) if lst or arr else env(resp)
        if status == '201':
            hdr = dict(hdr); hdr['Location'] = {'$ref': '#/components/headers/Location'}
        rs[status] = {'description': {'200': 'OK', '201': 'Created', '202': 'Accepted'}[status], 'headers': hdr,
                      'content': {'application/json': {'schema': ref(nm)}}}
    errs = set(errors)
    if body: errs |= {'422'}
    if idem or method == 'post': errs |= {'409'}
    for e in sorted(errs):
        rs[e] = {'$ref': f'#/components/responses/{ERR[e]}'}
    o['responses'] = rs
    paths.setdefault(path, OrderedDict())[method] = o

def q(name, schema, desc):
    return {'name': name, 'in': 'query', 'required': False, 'schema': schema, 'description': desc}
ANY_TENANT = ('tenant_owner', 'client_admin')
DATE_RANGE = [q('from', T('text', format='date-time'), 'From this time (inclusive): a date-time with its offset, or a date (YYYY-MM-DD, the start of that day in UTC)'), q('to', T('text', format='date-time'), 'Until this time (exclusive), as from')]  # M21: the lists the dashboards read

# Global
op('get', '/global/countries', 'listCountries', 'List supported countries', 'Global', ['any_authenticated', 'platform_super_admin', 'platform_operator', 'national_admin'], lst=True, resp='Country', ws=False,
   errors=('400', '401', '429'), desc='Customers see supported countries; staff see all and may filter by `status`.',
   query=[q('status', E('pending', 'supported', 'suspended', 'withdrawn'), 'Staff only')])
op('post', '/global/countries', 'registerCountry', 'Register country', 'Global', ['platform_super_admin'], body='CountryCreate', resp='Country', status='201', ws=False, staff=True,
   desc='Registered as pending. Emits `global.country.registered`.')
op('patch', '/global/countries/{countryId}', 'updateCountry', 'Rename a country or change its status', 'Global', ['platform_super_admin'], body='CountryUpdate', resp='Country',
   ws=False, staff=True, source='editor (M2)', desc='Emits `global.country.status_changed` when the status changes. An invalid change is `409 rule.violated`.')
op('get', '/global/modules', 'listModules', 'List service modules', 'Global', ['any_authenticated', 'platform_super_admin', 'platform_operator', 'national_admin'], lst=True, resp='ServiceModule', ws=False,
   errors=('401', '429'), desc='Customers do not see withdrawn modules.')
op('patch', '/global/modules/{moduleId}', 'updateModule', 'Change a module\'s name, version or status', 'Global', ['platform_super_admin'], body='ServiceModuleUpdate',
   resp='ServiceModule', ws=False, staff=True, source='editor (M2)', desc='Emits `global.module.updated`.')
op('get', '/global/platforms', 'listPlatforms', 'List integrations', 'Global', ['any_authenticated', 'platform_super_admin', 'platform_operator', 'national_admin'], lst=True, resp='Platform', ws=False, errors=('401', '429'))
op('post', '/global/platforms', 'registerPlatform', 'Register a connector', 'Global', ['platform_super_admin'], body='PlatformCreate', resp='Platform', status='201', ws=False,
   staff=True, source='editor (M2)', desc='Emits `global.platform.registered`.')
op('patch', '/global/platforms/{platformId}', 'updatePlatform', 'Change a connector', 'Global', ['platform_super_admin'], body='PlatformUpdate', resp='Platform', ws=False,
   staff=True, source='editor (M2)', desc='Emits `global.platform.updated`.')
op('get', '/global/rate-limits', 'listPlatformRateLimits', 'Platform rate-limit registry', 'Global', ['any_authenticated', 'platform_super_admin', 'platform_operator', 'national_admin'],
   lst=True, resp='PlatformRateLimit', ws=False, errors=('401', '429'), source='editor (M5)', desc='The published limits of each platform, which connectors and the publishing engine respect.')
op('post', '/global/platforms/{platformId}/rate-limits', 'addPlatformRateLimit', 'Record a platform rate limit', 'Global', ['platform_super_admin'], body='PlatformRateLimitCreate',
   resp='PlatformRateLimit', status='201', ws=False, staff=True, source='editor (M5)', desc='Emits `global.rate_limit.changed`.')
op('patch', '/global/rate-limits/{rateLimitId}', 'updatePlatformRateLimit', 'Change a platform rate limit', 'Global', ['platform_super_admin'], body='PlatformRateLimitUpdate',
   resp='PlatformRateLimit', ws=False, staff=True, source='editor (M5)', desc='Emits `global.rate_limit.changed`.')
op('get', '/global/versions', 'listProductVersions', 'Product versions', 'Global', ['any_authenticated', 'platform_super_admin', 'platform_operator', 'national_admin'], lst=True, resp='ProductVersion', ws=False,
   errors=('401', '429'), desc='Customers see released versions only.')
op('post', '/global/versions', 'addProductVersion', 'Add a product version (unreleased)', 'Global', ['platform_super_admin'], body='ProductVersionCreate', resp='ProductVersion',
   status='201', ws=False, staff=True, source='editor (M2)')
op('post', '/global/versions/{versionId}/release', 'releaseProductVersion', 'Release a product version', 'Global', ['platform_super_admin'], resp='ProductVersion', ws=False,
   staff=True, source='editor (M2)', desc='Sets the release time once. Emits `global.version.released`; a second release is `409 global.version_already_released`.')
op('patch', '/global/versions/{versionId}', 'updateProductVersion', 'Change end of support or notes', 'Global', ['platform_super_admin'], body='ProductVersionUpdate',
   resp='ProductVersion', ws=False, staff=True, source='editor (M2)')
op('get', '/global/deployments', 'listDeployments', 'Deployment registry', 'Global', ['platform_super_admin', 'platform_operator'], lst=True, resp='Deployment', ws=False,
   staff=True, source='editor (M2)')
op('post', '/global/deployments', 'registerDeployment', 'Register a deployment', 'Global', ['platform_super_admin'], body='DeploymentCreate', resp='Deployment', status='201',
   ws=False, staff=True, source='editor (M2)', desc='Emits `global.deployment.registered`.')
op('patch', '/global/deployments/{deploymentId}', 'updateDeployment', 'Change a deployment\'s status, version or region', 'Global', ['platform_super_admin', 'platform_operator'],
   body='DeploymentUpdate', resp='Deployment', ws=False, staff=True, source='editor (M2)', desc='Emits `global.deployment.status_changed` when the status changes.')
op('post', '/global/deployments/{deploymentId}/heartbeats', 'reportDeploymentHealth', 'Report a deployment\'s health', 'Global', ['deployment_reporter'], body='Heartbeat',
   resp='Accepted', status='202', ws=False, staff=True, source='editor (M2)',
   desc='Called by the deployment\'s own service account (client credentials). Operational signals only; a report with an unknown metric is `409 rule.violated`.')
op('get', '/global/monitoring/deployments', 'getPlatformHealth', 'Global operational monitoring', 'Global', ['platform_super_admin', 'platform_operator'], resp='MonitoringOverview',
   ws=False, staff=True, source='editor (M2)', errors=('401', '403', '429'))
M4 = 'editor (M4)'
op('post', '/global/tenants', 'onboardTenant', 'Onboard a customer', 'Global', ['platform_super_admin'], body='TenantOnboard', resp='TenantOnboarded', status='201', ws=False,
   staff=True, source=M4 + ', replaces F POST /agencies (ADR-0027)',
   desc='Creates the tenant (status onboarding), its root organisation and the owner\'s invitation in one transaction (F-002). The response carries the one-time invitation token, once.')
op('get', '/global/tenants', 'listTenantsForAdmin', 'Admin section: list customers', 'Global', ['platform_super_admin', 'platform_operator', 'commercial_admin'], lst=True,
   resp='TenantAdminView', ws=False, staff=True, source='editor (M2, M4)',
   query=[q('status', E('onboarding', 'active', 'suspended', 'terminated'), 'Only customers in this status')])
op('patch', '/global/tenants/{tenantId}', 'updateTenant', 'Take a customer live, suspend or end it, or record vetting', 'Global', ['platform_super_admin'], body='TenantUpdate',
   resp='TenantAdminView', ws=False, staff=True, source=M4, desc='A suspended customer\'s users cannot use the API and its modules stop at once.')
CA = ['commercial_admin']
TQ = [q('tenant_id', T('uuid'), 'Only this customer\'s records')]
CA_NOTE = 'THYRON commercial administrators only (ADR-0027); super administrators have no access to licences (ADR-0025).'
op('get', '/global/contracts', 'listContractsForAdmin', 'List contracts', 'Global', CA, lst=True, resp='Contract', ws=False, staff=True, source=M4, query=TQ, desc=CA_NOTE)
op('post', '/global/contracts', 'createContract', 'Record a contract', 'Global', CA, body='ContractCreate', resp='Contract', status='201', ws=False, staff=True, source=M4, desc=CA_NOTE)
op('patch', '/global/contracts/{contractId}', 'updateContract', 'Negotiate, sign, activate or end a contract', 'Global', CA, body='ContractUpdate', resp='Contract', ws=False,
   staff=True, source=M4, desc=CA_NOTE)
op('get', '/global/licences', 'listLicencesForAdmin', 'List licences', 'Global', CA, lst=True, resp='Licence', ws=False, staff=True, source=M4, query=TQ, desc=CA_NOTE)
op('post', '/global/licences', 'issueLicence', 'Issue a licence under a signed contract', 'Global', CA, body='LicenceCreate', resp='Licence', status='201', ws=False,
   staff=True, source=M4, desc=CA_NOTE)
op('patch', '/global/licences/{licenceId}', 'updateLicenceStatus', 'Suspend, restore or terminate a licence', 'Global', CA, body='LicenceStatusChange', resp='Licence', ws=False,
   staff=True, source=M4, desc=CA_NOTE)
op('get', '/global/licences/{licenceId}/terms', 'getLicenceTerms', 'A licence\'s terms (11 §4.3)', 'Global', CA, resp='LicenceTerms', ws=False, staff=True,
   source='editor (M12)', desc=CA_NOTE + ' `data` is null while no terms are recorded.')
op('put', '/global/licences/{licenceId}/terms', 'recordLicenceTerms', 'Record or replace a licence\'s terms (11 §4.3)', 'Global', CA, body='LicenceTermsRecord', resp='LicenceTerms',
   ws=False, staff=True, source='editor (M12)', errors=('400', '401', '403', '404', '409', '429'),
   desc=CA_NOTE + ' Emits `licence.entitlement.changed` with the changed fields when something changes; a terminated licence is `409 commercial.licence_terminated`.')
op('get', '/global/entitlements', 'listEntitlementsForAdmin', 'List module entitlements', 'Global', CA, lst=True, resp='ModuleEntitlement', ws=False, staff=True, source=M4,
   query=TQ, desc=CA_NOTE)
op('post', '/global/entitlements', 'activateModule', 'Activate a module for a customer or one of its workspaces', 'Global', CA, body='ModuleActivation', resp='ModuleEntitlement',
   status='201', ws=False, staff=True, source=M4 + ' (F-004)', desc=CA_NOTE)
op('post', '/global/entitlements/{entitlementId}/switch', 'switchModuleEntitlement', 'Deactivate or reactivate a module', 'Global', CA, body='ModuleSwitch',
   resp='ModuleEntitlement', ws=False, staff=True, source=M4 + ' (F-005)', desc=CA_NOTE)
M10 = 'editor (M10)'
REG_NOTE = 'Checked against the customer\'s national configuration, licence and edition and the platform deployment (migration 0023).'
op('get', '/global/deployment-registrations', 'listDeploymentRegistrationsForAdmin', 'List deployment registrations', 'Global', CA, lst=True,
   resp='DeploymentRegistration', ws=False, staff=True, source=M10 + ' (C-009)', query=TQ + [q('status', REG_STATUS, 'Only registrations in this status')], desc=CA_NOTE)
op('post', '/global/deployment-registrations', 'registerDeploymentRegistration', 'Register where a customer deployment keeps data', 'Global', CA,
   body='DeploymentRegistrationCreate', resp='DeploymentRegistration', status='201', ws=False, staff=True, source=M10 + ' (C-009)',
   desc=REG_NOTE + ' Emits `deployment.registered`.')
op('get', '/global/deployment-registrations/{registrationId}', 'getDeploymentRegistrationForAdmin', 'Read a deployment registration', 'Global', CA,
   resp='DeploymentRegistration', ws=False, staff=True, source=M10, desc=CA_NOTE)
op('patch', '/global/deployment-registrations/{registrationId}', 'updateDeploymentRegistration', 'Move a registration through its lifecycle or change its locations',
   'Global', CA, body='DeploymentRegistrationUpdate', resp='DeploymentRegistration', ws=False, staff=True, source=M10 + ' (C-009)',
   desc=REG_NOTE + ' Every change gives its reason and is logged with the values it replaced. Emits `deployment.status_changed` or `deployment.changed`.')
op('get', '/global/deployment-registrations/{registrationId}/changes', 'listDeploymentRegistrationChangesForAdmin', 'A registration\'s change log', 'Global', CA,
   lst=True, resp='DeploymentRegistrationChange', ws=False, staff=True, source=M10, desc=CA_NOTE)
# The contract lifecycle (M18, migration 0035; specification 11 §4.2, §9.1, §9.4, §10.3, §16, §17)
M18 = 'editor (M18)'
LC_NOTE = CA_NOTE + ' Who approves, records or accepts is the signed-in staff member; the database enforces the rules.'
op('get', '/global/approval-matrix', 'getApprovalMatrix', 'The approval authority matrix and document requirements (11 §16, §9.1)', 'Global', CA + ['platform_super_admin'],
   resp='ApprovalMatrix', ws=False, staff=True, source=M18, errors=('401', '403', '429'))
op('get', '/global/approver-capacities', 'listApproverCapacities', 'Who may approve contracts, in which capacity', 'Global', CA + ['platform_super_admin'], lst=True,
   resp='ApproverCapacity', ws=False, staff=True, source=M18, query=[q('status', E('active', 'revoked'), 'Only grants in this status')])
op('post', '/global/approver-capacities', 'grantApproverCapacity', 'Name a commercial administrator as an approver in one capacity', 'Global', ['platform_super_admin'],
   body='ApproverCapacityGrant', resp='ApproverCapacity', status='201', ws=False, staff=True, source=M18)
op('post', '/global/approver-capacities/{capacityId}/revoke', 'revokeApproverCapacity', 'Revoke an approver capacity', 'Global', ['platform_super_admin'],
   body='ChangeReason', resp='ApproverCapacity', ws=False, staff=True, source=M18)
op('get', '/global/contracts/{contractId}/lifecycle', 'getContractLifecycle', 'Where a contract stands: documents and approvals still needed', 'Global', CA,
   resp='ContractLifecycle', ws=False, staff=True, source=M18, desc=LC_NOTE)
op('get', '/global/contracts/{contractId}/documents', 'listContractDocuments', 'A contract\'s documents (11 §9.1), every version', 'Global', CA, lst=True,
   resp='ContractDocument', ws=False, staff=True, source=M18, desc=LC_NOTE)
op('post', '/global/contracts/{contractId}/documents', 'recordContractDocument', 'Record a version of a contract document', 'Global', CA, body='ContractDocumentCreate',
   resp='ContractDocument', status='201', ws=False, staff=True, source=M18, desc=LC_NOTE + ' After signature, only under a draft amendment (`409 commercial.amendment_required`).')
op('get', '/global/contracts/{contractId}/approvals', 'listContractApprovals', 'Named approvals of a contract and its amendments, IP schedules and subcontracts', 'Global', CA,
   lst=True, resp='ContractApproval', ws=False, staff=True, source=M18, desc=LC_NOTE)
op('post', '/global/contracts/{contractId}/approvals', 'recordContractApproval', 'Record your approval or refusal (11 §16)', 'Global', CA, body='ContractApprovalCreate',
   resp='ContractApproval', status='201', ws=False, staff=True, source=M18, desc=LC_NOTE + ' Append-only: the latest decision per capacity counts.')
op('get', '/global/contracts/{contractId}/amendments', 'listContractAmendments', 'A contract\'s amendments, with the values each replaced', 'Global', CA, lst=True,
   resp='ContractAmendment', ws=False, staff=True, source=M18 + ' (C-008)', desc=LC_NOTE)
op('post', '/global/contracts/{contractId}/amendments', 'recordContractAmendment', 'Record an amendment (C-008)', 'Global', CA, body='ContractAmendmentCreate',
   resp='ContractAmendment', status='201', ws=False, staff=True, source=M18 + ' (C-008)', desc=LC_NOTE)
op('patch', '/global/amendments/{amendmentId}', 'updateContractAmendment', 'Change a draft amendment', 'Global', CA, body='ContractAmendmentUpdate',
   resp='ContractAmendment', ws=False, staff=True, source=M18, desc=LC_NOTE)
op('post', '/global/amendments/{amendmentId}/approve', 'approveContractAmendment', 'Approve an amendment once its approvals are recorded', 'Global', CA, body='ChangeReason',
   resp='ContractAmendment', ws=False, staff=True, source=M18, desc=LC_NOTE + ' It applies on its effective date, never before.')
op('post', '/global/amendments/{amendmentId}/cancel', 'cancelContractAmendment', 'Cancel an amendment not yet applied', 'Global', CA, body='ChangeReason',
   resp='ContractAmendment', ws=False, staff=True, source=M18, desc=LC_NOTE)
op('post', '/global/contracts/{contractId}/amendments/apply', 'applyDueAmendments', 'Apply the contract\'s approved amendments whose date has come', 'Global', CA,
   body='ChangeReason', resp='AmendmentsApplied', ws=False, staff=True, source=M18 + ' (C-008)',
   desc=LC_NOTE + ' The scheduled lifecycle check does the same every round. Emits `contract.amended` per amendment.')
op('get', '/global/contracts/{contractId}/milestones', 'listContractMilestonesForAdmin', 'A contract\'s milestones', 'Global', CA, lst=True, resp='Milestone', ws=False,
   staff=True, source=M18, desc=LC_NOTE)
op('post', '/global/contracts/{contractId}/milestones', 'createContractMilestone', 'Record a milestone (11 §9.4)', 'Global', CA, body='MilestoneCreate', resp='Milestone',
   status='201', ws=False, staff=True, source=M18, desc=LC_NOTE)
op('patch', '/global/milestones/{milestoneId}', 'updateContractMilestone', 'Change a milestone not yet accepted', 'Global', CA, body='MilestoneUpdate', resp='Milestone',
   ws=False, staff=True, source=M18, desc=LC_NOTE)
op('post', '/global/milestones/{milestoneId}/acceptance', 'recordMilestoneAcceptanceWithEvidence', 'Record a customer\'s acceptance from its signed evidence', 'Global', CA,
   body='MilestoneStaffAcceptance', resp='Milestone', ws=False, staff=True, source=M18,
   desc=LC_NOTE + ' Emits `milestone.accepted`. Milestone invoices wait for acceptance (migration 0004).')
op('get', '/global/contracts/{contractId}/sla-commitments', 'listSlaCommitments', 'A contract\'s SLA commitments', 'Global', CA, lst=True, resp='SlaCommitment', ws=False,
   staff=True, source=M18, desc=LC_NOTE)
op('post', '/global/contracts/{contractId}/sla-commitments', 'recordSlaCommitment', 'Record an SLA commitment, linked to a platform SLO', 'Global', CA,
   body='SlaCommitmentCreate', resp='SlaCommitment', status='201', ws=False, staff=True, source=M18, desc=LC_NOTE + ' After signature, only under an amendment.')
op('post', '/global/sla-commitments/{commitmentId}/retire', 'retireSlaCommitment', 'Retire an SLA commitment', 'Global', CA, body='SlaCommitmentRetire',
   resp='SlaCommitment', ws=False, staff=True, source=M18, desc=LC_NOTE)
op('get', '/global/contracts/{contractId}/ip-schedules', 'listIpSchedules', 'A contract\'s IP schedule (11 §10.3)', 'Global', CA, lst=True, resp='IpSchedule', ws=False,
   staff=True, source=M18, desc=LC_NOTE)
op('post', '/global/contracts/{contractId}/ip-schedules', 'recordIpSchedule', 'Schedule who owns a custom deliverable (11 §10.3)', 'Global', CA, body='IpScheduleCreate',
   resp='IpSchedule', status='201', ws=False, staff=True, source=M18, desc=LC_NOTE)
op('post', '/global/ip-schedules/{scheduleId}/approve', 'approveIpSchedule', 'Approve an IP schedule once its approvals are recorded', 'Global', CA, body='ChangeReason',
   resp='IpSchedule', ws=False, staff=True, source=M18, desc=LC_NOTE)
op('post', '/global/ip-schedules/{scheduleId}/withdraw', 'withdrawIpSchedule', 'Withdraw an IP schedule', 'Global', CA, body='ChangeReason', resp='IpSchedule', ws=False,
   staff=True, source=M18, desc=LC_NOTE)
op('get', '/global/contracts/{contractId}/subcontracts', 'listSubcontracts', 'Subcontracting under a contract', 'Global', CA, lst=True, resp='Subcontract', ws=False,
   staff=True, source=M18, desc=LC_NOTE)
op('post', '/global/contracts/{contractId}/subcontracts', 'recordSubcontract', 'Record a subcontract', 'Global', CA, body='SubcontractCreate', resp='Subcontract',
   status='201', ws=False, staff=True, source=M18, desc=LC_NOTE)
op('post', '/global/subcontracts/{subcontractId}/status', 'changeSubcontractStatus', 'Approve, start, end or withdraw a subcontract', 'Global', CA,
   body='SubcontractStatusChange', resp='Subcontract', ws=False, staff=True, source=M18, desc=LC_NOTE)
op('get', '/global/licences/{licenceId}/maintenance-periods', 'listMaintenancePeriods', 'A perpetual licence\'s maintenance periods', 'Global', CA, lst=True,
   resp='MaintenancePeriod', ws=False, staff=True, source=M18 + ' (C-003)', desc=LC_NOTE)
op('post', '/global/licences/{licenceId}/maintenance-periods', 'recordMaintenancePeriod', 'Record a maintenance period (11 §4.2)', 'Global', CA,
   body='MaintenancePeriodCreate', resp='MaintenancePeriod', status='201', ws=False, staff=True, source=M18 + ' (C-003)',
   desc=LC_NOTE + ' Emits `maintenance.period.started`.')
op('post', '/global/maintenance-periods/{periodId}/cancel', 'cancelMaintenancePeriod', 'Cancel a maintenance period', 'Global', CA, body='ChangeReason',
   resp='MaintenancePeriod', ws=False, staff=True, source=M18, desc=LC_NOTE + ' Lapse and renewal are recorded by the scheduled lifecycle check.')
op('get', '/global/licences/{licenceId}/release-entitlements', 'getReleaseEntitlements', 'Which product releases a licence is entitled to (C-003)', 'Global', CA,
   resp='ReleaseEntitlements', ws=False, staff=True, source=M18 + ' (C-003)', desc=LC_NOTE)
op('get', '/global/renewal-alerts', 'listRenewalAlerts', 'Renewal alerts (C-011)', 'Global', CA, lst=True, resp='RenewalAlert', ws=False, staff=True, source=M18 + ' (C-011)',
   query=TQ + [q('status', E('open', 'acknowledged', 'renewed', 'lapsed'), 'Only alerts in this status')], desc=LC_NOTE)
op('post', '/global/renewal-alerts/{alertId}/acknowledge', 'acknowledgeRenewalAlert', 'Acknowledge a renewal alert', 'Global', CA, body='ChangeReason',
   resp='RenewalAlert', ws=False, staff=True, source=M18 + ' (C-011)', desc=LC_NOTE)
# Certified-partner programme and in-country support (M15)
M15 = 'editor (M15)'
P_READ = ['platform_super_admin', 'platform_operator', 'commercial_admin', 'national_admin']
P_SA = ['platform_super_admin']
P_READ_NOTE = 'National administrators see only partners serving their country, and arrangements in their environment.'
P_REASON_NOTE = 'Every change gives its reason, is written to the partner log by the database and to the platform audit chain.'
op('get', '/global/partners', 'listPartners', 'Certified partners', 'Global', P_READ, lst=True, resp='Partner', ws=False, staff=True, source=M15,
   query=[q('status', E(*P_STATUS), 'Only partners in this status'), q('country_id', T('uuid'), 'Only partners serving this country')], desc=P_READ_NOTE)
op('post', '/global/partners', 'registerPartner', 'Register a partner', 'Global', P_SA, body='PartnerCreate', resp='Partner', status='201', ws=False, staff=True,
   source=M15, desc='Emits `partner.registered`.')
op('get', '/global/partners/{partnerId}', 'getPartner', 'A partner and the countries it serves', 'Global', P_READ, resp='Partner', ws=False, staff=True, source=M15, desc=P_READ_NOTE)
op('patch', '/global/partners/{partnerId}', 'updatePartner', 'Change a partner or move it through its lifecycle', 'Global', P_SA, body='PartnerUpdate', resp='Partner',
   ws=False, staff=True, source=M15, desc='Activation needs a signed agreement and a country (409 `partner.agreement_required`, `partner.no_country`); termination is '
   'refused while it supports a live arrangement (409 `partner.arrangements_live`). ' + P_REASON_NOTE + ' Emits `partner.status_changed` or `partner.changed`.')
op('put', '/global/partners/{partnerId}/agreement', 'recordPartnerAgreement', 'Record the partner agreement (reference and state)', 'Global', CA, body='PartnerAgreement',
   resp='Partner', ws=False, staff=True, source=M15, desc='THYRON commercial administrators only. The commercial terms of the partner model are the owner\'s open '
   'decision: only a reference is kept, never prices or revenue share. Emits `partner.agreement.recorded`.')
op('put', '/global/partners/{partnerId}/countries/{countryId}', 'setPartnerCountry', 'Add, withdraw or restore a country the partner serves', 'Global', P_SA,
   body='PartnerCountrySet', resp='PartnerCountry', ws=False, staff=True, source=M15, desc='Emits `partner.country.changed` when it changes.')
op('get', '/global/partners/{partnerId}/engineers', 'listPartnerEngineers', 'A partner\'s named engineers', 'Global', P_READ, lst=True, resp='PartnerEngineer', ws=False,
   staff=True, source=M15, query=[q('status', E(*P_ENG_STATUS), 'Only engineers in this status')], desc=P_READ_NOTE)
op('post', '/global/partners/{partnerId}/engineers', 'enrolPartnerEngineer', 'Enrol a named engineer', 'Global', P_SA, body='PartnerEngineerCreate', resp='PartnerEngineer',
   status='201', ws=False, staff=True, source=M15, desc='Emits `partner.engineer.enrolled`.')
op('patch', '/global/partner-engineers/{engineerId}', 'updatePartnerEngineer', 'Rename, suspend, restore or remove an engineer', 'Global', P_SA, body='PartnerEngineerUpdate',
   resp='PartnerEngineer', ws=False, staff=True, source=M15, desc='Emits `partner.engineer.changed`.')
op('get', '/global/partners/{partnerId}/changes', 'listPartnerChanges', 'A partner\'s log', 'Global', P_READ, lst=True, resp='PartnerRegistryChange', ws=False, staff=True,
   source=M15, desc='The partner, its countries, engineers, certifications and arrangements, oldest first. National administrators do not see arrangement entries.')
op('get', '/global/partner-certifications', 'listPartnerCertifications', 'Partner certification records', 'Global', P_READ, lst=True, resp='PartnerCertification', ws=False,
   staff=True, source=M15, desc=P_READ_NOTE, query=[q('partner_id', T('uuid'), 'Only this partner\'s'), q('engineer_id', T('uuid'), 'Only this engineer\'s'),
   q('status', E(*P_CERT_STATUS), 'Only records in this status'), q('scope', E(*P_SCOPES), 'Only this scope')])
op('post', '/global/partner-certifications', 'proposePartnerCertification', 'Propose a certification', 'Global', P_SA, body='PartnerCertificationCreate',
   resp='PartnerCertification', status='201', ws=False, staff=True, source=M15, desc='Another super administrator issues it. Emits `partner.certification.proposed`.')
op('get', '/global/partner-certifications/{certificationId}', 'getPartnerCertification', 'A certification record', 'Global', P_READ, resp='PartnerCertification', ws=False,
   staff=True, source=M15, desc=P_READ_NOTE)
for verb, oid, summary, d in [
        ('issue', 'issuePartnerCertification', 'Issue a proposed certification', 'Pending only; never by the person who proposed it (409 `partner.second_person_required`). '
         'Issuing a renewal supersedes the record it renews. Emits `partner.certification.issued`.'),
        ('suspend', 'suspendPartnerCertification', 'Suspend a certification', 'Active only. Live arrangements that depend on it are flagged (`cover_gaps`) and no new '
         'arrangement can rely on it. Emits `partner.certification.status_changed`.'),
        ('reinstate', 'reinstatePartnerCertification', 'Reinstate a suspended certification', 'Suspended only; never by the person who suspended it (409 '
         '`partner.second_person_required`); refused once past its date (409 `partner.certification_expired`). Emits `partner.certification.status_changed`.'),
        ('revoke', 'revokePartnerCertification', 'Revoke a certification', 'Final. Emits `partner.certification.status_changed`.'),
        ('withdraw', 'withdrawPartnerCertification', 'Withdraw a proposal', 'Pending only; final. Emits `partner.certification.status_changed`.')]:
    op('post', '/global/partner-certifications/{certificationId}/' + verb, oid, summary, 'Global', P_SA, body='PartnerReason', resp='PartnerCertification', ws=False,
       staff=True, source=M15, desc=d + ' ' + P_REASON_NOTE)
op('post', '/global/partner-certifications/{certificationId}/renew', 'renewPartnerCertification', 'Propose the renewal of a certification', 'Global', P_SA,
   body='PartnerCertificationRenewal', resp='PartnerCertification', status='201', ws=False, staff=True, source=M15,
   desc='Of an active or expired record (409 `partner.renewal_invalid`). Emits `partner.certification.proposed`.')
op('get', '/global/partner-certification-expiry', 'listExpiringPartnerCertifications', 'Certifications expiring soon or past their date', 'Global', P_READ,
   resp='PartnerCertificationExpiry', ws=False, staff=True, source=M15, query=[dict(q('within_days', T('int', minimum=1, maximum=365), 'The window in days'), required=True)],
   desc='With the live support arrangements each one supports. ' + P_READ_NOTE)
op('post', '/global/partner-certification-expiry/run', 'runPartnerCertificationExpiry', 'Run the certification expiry check now', 'Global', P_SA,
   body='PartnerExpiryRunRequest', resp='PartnerExpiryRun', ws=False, staff=True, source=M15,
   desc='The workers also run it on a schedule (PARTNER_EXPIRY_INTERVAL_MS, PARTNER_EXPIRY_NOTICE_DAYS). Emits `partner.certification.expired` and '
   '`partner.certification.expiring`.')
op('get', '/global/support-arrangements', 'listSupportArrangements', 'In-country support arrangements', 'Global', P_READ, lst=True, resp='SupportArrangement', ws=False,
   staff=True, source=M15, desc=P_READ_NOTE, query=[q('partner_id', T('uuid'), 'Only this partner\'s'), q('environment_id', T('uuid'), 'Only this environment\'s'),
   q('tenant_id', T('uuid'), 'Only this customer\'s'), q('status', E(*P_ARR_STATUS), 'Only arrangements in this status'),
   q('coverage', E('covered', 'lapsed'), 'Only arrangements the partner covers today, or does not')])
op('post', '/global/support-arrangements', 'createSupportArrangement', 'Assign a certified partner to support an environment or customer', 'Global', CA,
   body='SupportArrangementCreate', resp='SupportArrangement', status='201', ws=False, staff=True, source=M15,
   desc='THYRON commercial administrators only. Emits `partner.support.arranged`.')
op('get', '/global/support-arrangements/{arrangementId}', 'getSupportArrangement', 'A support arrangement and its cover', 'Global', P_READ, resp='SupportArrangement',
   ws=False, staff=True, source=M15, desc=P_READ_NOTE)
op('patch', '/global/support-arrangements/{arrangementId}', 'updateSupportArrangement', 'Change an arrangement or move it through its lifecycle', 'Global', CA,
   body='SupportArrangementUpdate', resp='SupportArrangement', ws=False, staff=True, source=M15,
   desc='THYRON commercial administrators only. ' + P_REASON_NOTE + ' Emits `partner.support.status_changed` or `partner.support.changed`.')
op('get', '/global/language-packs', 'listLanguagePacks', 'List language packs', 'Global', ['any_authenticated', 'platform_super_admin', 'platform_operator', 'national_admin'],
   lst=True, resp='LanguagePack', ws=False, errors=('400', '401', '429'), source='editor (M3)', desc='Customers see packs that are not withdrawn; staff see all.')
op('get', '/global/agents', 'listAiAgents', 'List AI agents and their allowed tools', 'Global', ['any_authenticated'], lst=True, resp='AiAgent', ws=False,
   errors=('401', '429'), source='editor (specification 03)')
op('get', '/global/ai-task-types', 'listAiTaskTypes', 'What customers may ask AI for', 'Global', ['any_authenticated', 'platform_super_admin', 'platform_operator', 'national_admin'],
   lst=True, resp='AiTaskType', ws=False, errors=('401', '429'), source='editor (M6)')
op('patch', '/global/ai-agents/{agentCode}', 'switchAiAgent', 'Disable or re-enable an AI agent for every customer', 'Global', ['platform_super_admin'],
   body='AiSwitch', resp='AiSwitchResult', ws=False, staff=True, source='editor (M6)')
op('patch', '/global/ai-task-types/{taskTypeCode}', 'switchAiTaskType', 'Disable or re-enable an AI task type for every customer', 'Global', ['platform_super_admin'],
   body='AiSwitch', resp='AiSwitchResult', ws=False, staff=True, source='editor (M6)')
# National
op('get', '/global/tenants/{tenantId}/addons', 'listTenantAddons', 'Admin section: list restricted add-on switches for a customer', 'Global',
   ['platform_super_admin'], lst=True, resp='AddonApproval', ws=False, source='editor', staff=True)
op('put', '/global/tenants/{tenantId}/addons/own_mention_monitoring', 'setOwnMentionMonitoring',
   'Admin section: switch own-mention monitoring on or off for a political organisation', 'Global', ['platform_super_admin'],
   body='AddonSwitch', resp='AddonApproval', ws=False, source='editor', staff=True,
   desc='The tick box in THYRON\'s admin section (owner decision D-14). Off by default. Can be switched on before deployment or at any time during it, and off again; switching off disables the add-on immediately. Only political organisations that passed enhanced vetting are eligible. The add-on is charged in addition to the licence.')
NAT_READ = ['platform_super_admin', 'platform_operator', 'national_admin']
NAT_EDIT = ['platform_super_admin', 'national_admin']
NAT_NOTE = 'A national administrator reaches only its own environment; any other answers 404.'
M3 = 'editor (M3)'
op('post', '/national/environments', 'createEnvironment', 'Create a national environment', 'National', ['platform_super_admin'],
   body='NationalEnvironmentCreate', resp='NationalEnvironment', status='201', ws=False, staff=True, source=M3,
   desc='Emits `national.environment.created`. `409 national.country_not_supported` unless the country is supported; '
        '`409 national.language_unavailable` for a language without a usable pack.')
op('get', '/national/environments', 'listEnvironments', 'List national environments', 'National', NAT_READ, lst=True, resp='NationalEnvironment', ws=False,
   staff=True, source=M3, desc=NAT_NOTE, query=[q('status', E(*ENV_STATUS), 'Filter by status')])
op('get', '/national/environments/{environmentId}', 'getEnvironment', 'Read a national environment', 'National', NAT_READ, resp='NationalEnvironment', ws=False,
   staff=True, source=M3, desc=NAT_NOTE)
op('patch', '/national/environments/{environmentId}', 'updateEnvironment', 'Change national settings', 'National', NAT_EDIT,
   body='NationalEnvironmentUpdate', resp='NationalEnvironment', ws=False, staff=True, source=M3,
   desc=NAT_NOTE + ' Emits `national.configuration.updated` with the new version. `409 national.residency_fixed` for a residency change after activation.')
op('post', '/national/environments/{environmentId}/activate', 'activateEnvironment', 'Activate a national environment', 'National', ['platform_super_admin'],
   body='ChangeReason', resp='NationalEnvironment', ws=False, staff=True, source=M3,
   desc='The database refuses activation with `409` and a stable code: `national.country_not_supported`, `national.no_approved_profile` '
        '(no approved, effective data_protection profile) or `national.deployment_mismatch` (the deployment is not active or is in another region). '
        'Emits `national.environment.status_changed`.')
op('post', '/national/environments/{environmentId}/status', 'changeEnvironmentStatus', 'Suspend, resume or retire a national environment', 'National',
   ['platform_super_admin'], body='EnvironmentStatusChange', resp='NationalEnvironment', ws=False, staff=True, source=M3,
   desc='Emits `national.environment.status_changed`.')
op('get', '/national/environments/{environmentId}/configuration-versions', 'listConfigurationVersions', 'Configuration history', 'National',
   NAT_READ, lst=True, resp='ConfigurationVersion', ws=False, staff=True, source=M3,
   desc=NAT_NOTE + ' Newest first. One immutable version per committed change, holding the whole package and the reason.')
op('get', '/national/environments/{environmentId}/package', 'getConfigurationPackage', 'Export the current configuration package', 'National',
   NAT_READ, resp='ConfigurationPackage', ws=False, staff=True, source=M3, desc=NAT_NOTE)
op('put', '/national/environments/{environmentId}/platforms/{platformId}', 'setPlatformAvailability', 'Set a platform\'s availability in the country', 'National',
   NAT_EDIT, body='PlatformAvailabilitySet', resp='PlatformAvailability', ws=False, staff=True, source=M3,
   desc=NAT_NOTE + ' Emits `national.configuration.updated`.')
op('put', '/national/environments/{environmentId}/modules/{moduleId}', 'setServiceAvailability', 'Set a service module\'s availability in the country', 'National',
   NAT_EDIT, body='ServiceAvailabilitySet', resp='ServiceAvailability', ws=False, staff=True, source=M3,
   desc=NAT_NOTE + ' Emits `national.configuration.updated`.')
op('get', '/national/environments/{environmentId}/jurisdictions', 'listJurisdictions', 'List jurisdictions', 'National', NAT_READ, lst=True, resp='Jurisdiction',
   ws=False, staff=True, source=M3, desc=NAT_NOTE)
op('post', '/national/environments/{environmentId}/jurisdictions', 'addJurisdiction', 'Add a jurisdiction', 'National', NAT_EDIT, body='JurisdictionCreate',
   resp='Jurisdiction', status='201', ws=False, staff=True, source=M3, desc=NAT_NOTE)
op('get', '/national/environments/{environmentId}/rules', 'listEnvironmentRules', 'Rules registry: list jurisdiction profiles', 'National',
   NAT_READ, lst=True, resp='JurisdictionProfile', ws=False, staff=True, source=M3, desc=NAT_NOTE,
   query=[q('review_status', E('draft', 'under_review', 'approved', 'superseded', 'withdrawn'), 'Filter by review status')])
op('post', '/national/environments/{environmentId}/rules', 'draftJurisdictionProfile', 'Rules registry: draft a profile version', 'National', NAT_EDIT,
   body='JurisdictionProfileCreate', resp='JurisdictionProfile', status='201', ws=False, staff=True, source=M3, desc=NAT_NOTE)
op('patch', '/national/environments/{environmentId}/rules/{profileId}', 'editJurisdictionProfile', 'Rules registry: edit a draft', 'National', NAT_EDIT,
   body='JurisdictionProfileUpdate', resp='JurisdictionProfile', ws=False, staff=True, source=M3, desc=NAT_NOTE)
op('post', '/national/environments/{environmentId}/rules/{profileId}/submit', 'submitJurisdictionProfile', 'Rules registry: submit a draft for review', 'National',
   NAT_EDIT, body='ChangeReason', resp='JurisdictionProfile', ws=False, staff=True, source=M3, desc=NAT_NOTE)
op('post', '/national/environments/{environmentId}/rules/{profileId}/review', 'reviewJurisdictionProfile', 'Rules registry: approve or return', 'National',
   ['platform_super_admin'], body='JurisdictionProfileReview', resp='JurisdictionProfile', ws=False, staff=True, source=M3,
   desc='Emits `national.rules.approved` and `national.configuration.updated` on approval.')
PS_NOTE = NAT_NOTE + ' Every change is audited in the platform chain.'
op('get', '/national/environments/{environmentId}/public-sources', 'listPublicSources', 'Public-source registry: list entries', 'National', NAT_READ,
   lst=True, resp='PublicSource', ws=False, staff=True, source='editor (M17)', desc=PS_NOTE,
   query=[q('status', E('draft', 'approved', 'suspended', 'withdrawn'), 'Filter by status')])
op('post', '/national/environments/{environmentId}/public-sources', 'draftPublicSource', 'Public-source registry: draft an entry', 'National', NAT_EDIT,
   body='PublicSourceCreate', resp='PublicSource', status='201', ws=False, staff=True, source='editor (M17)',
   desc=PS_NOTE + ' Emits `national.public_source.drafted`.')
op('get', '/national/environments/{environmentId}/public-sources/{publicSourceId}', 'getPublicSource', 'Public-source registry: read an entry', 'National',
   NAT_READ, resp='PublicSource', ws=False, staff=True, source='editor (M17)', desc=PS_NOTE)
op('patch', '/national/environments/{environmentId}/public-sources/{publicSourceId}', 'editPublicSource', 'Public-source registry: edit a draft or tighten limits',
   'National', NAT_EDIT, body='PublicSourceUpdate', resp='PublicSource', ws=False, staff=True, source='editor (M17)', desc=PS_NOTE)
op('post', '/national/environments/{environmentId}/public-sources/{publicSourceId}/review', 'reviewPublicSource',
   'Public-source registry: approve, suspend, resume or withdraw', 'National', NAT_EDIT, body='PublicSourceReview', resp='PublicSource', ws=False, staff=True,
   source='editor (M17)',
   desc=PS_NOTE + ' Approve and resume: THYRON super administrators only; the approver is not the author (409 `national.second_person_required`), and an entry '
        'whose terms do not permit automated collection is never approved (409 `national.terms_forbid_collection`). Suspending or withdrawing turns '
        'collection off on every workspace source linked to it. Emits `national.public_source.approved`, `.suspended` or `.withdrawn`.')
op('post', '/national/environments/{environmentId}/rules/{profileId}/withdraw', 'withdrawJurisdictionProfile', 'Rules registry: withdraw a profile', 'National',
   NAT_EDIT, body='ChangeReason', resp='JurisdictionProfile', ws=False, staff=True, source=M3,
   desc=NAT_NOTE + ' A national administrator may withdraw only drafts; approved rules are withdrawn by a THYRON super administrator.')
# Organisation
op('post', '/clients', 'registerClient', 'Register client', 'Organisation', ['tenant_owner'], body='ClientCreate', resp='ClientCreated', status='201', ws=False)
op('get', '/organisations', 'listOrganisations', 'List organisations in the tenant', 'Organisation', ['tenant_owner', 'tenant_operator'], lst=True, resp='Organisation', ws=False,
   source='editor (ADR-0003)')
op('post', '/organisations', 'createOrganisation', 'Create organisation', 'Organisation', ['tenant_owner'], body='OrganisationCreate', resp='Organisation', status='201', ws=False,
   source='editor (ADR-0003)')
op('get', '/organisations/{organisationId}/hierarchy', 'getOrganisationHierarchy', 'An organisation\'s hierarchy: levels and units', 'Organisation',
   ['tenant_owner', 'tenant_operator'], resp='OrganisationHierarchy', ws=False, source=M4 + ' (F-013)')
op('post', '/organisations/unit-levels', 'createUnitLevel', 'Define a hierarchy level', 'Organisation', ['tenant_owner'], body='UnitLevelCreate', resp='UnitLevel', status='201',
   ws=False, source='editor (F section 2.3)')
op('post', '/organisations/units', 'createUnit', 'Create organisational unit', 'Organisation', ['tenant_owner'], body='UnitCreate', resp='Unit', status='201', ws=False)
op('get', '/agency/engagements', 'listEngagements', 'List client engagements', 'Organisation', ['tenant_owner', 'tenant_operator'], lst=True, resp='ClientEngagement', ws=False,
   source='editor (E section 5.3)')
op('post', '/workspaces', 'createWorkspace', 'Create workspace', 'Organisation', ['tenant_owner'], body='WorkspaceCreate', resp='Workspace', status='201', ws=False)
op('get', '/workspaces', 'listWorkspaces', 'List workspaces visible to the caller', 'Organisation', ['any_authenticated'], lst=True, resp='Workspace', ws=False, source='editor',
   desc='Tenant-level roles see every workspace; others see those they hold an active role in.')
op('patch', '/workspaces/{workspaceId}', 'updateWorkspace', 'Rename, suspend or archive a workspace', 'Organisation', ['tenant_owner'], body='WorkspaceUpdate', resp='Workspace',
   ws=False, source=M4)
op('post', '/memberships', 'inviteMember', 'Invite authorised user', 'Organisation', ['tenant_owner', 'client_admin'], body='MembershipInvite', resp='InvitationCreated', status='201',
   errors=('400', '401', '403', '409', '429'), desc='Creates an invitation, not a membership: the membership exists once the invited person accepts (ADR-0027).')
op('get', '/invitations', 'listInvitations', 'List invitations', 'Organisation', ['tenant_owner', 'client_admin'], lst=True, resp='Invitation', source=M4,
   query=[q('status', E('pending', 'accepted', 'expired', 'revoked'), 'Only invitations in this status')])
op('post', '/invitations/{invitationId}/revoke', 'revokeInvitation', 'Revoke a pending invitation', 'Organisation', ['tenant_owner', 'client_admin'], body='RevokeRequest',
   resp='Invitation', source=M4)
op('post', '/invitations/accept', 'acceptInvitation', 'Accept an invitation', 'Organisation', ['signed_in'], body='InvitationAccept', resp='Membership', ws=False, source=M4,
   errors=('400', '401', '403', '409', '429'),
   desc='Any person signed in to the customer identity provider, before they hold any membership. Creates the user on first acceptance, and the membership.')
op('patch', '/memberships/{membershipId}', 'updateMembershipStatus', 'Suspend or restore a membership', 'Organisation', ['tenant_owner', 'client_admin'],
   body='MembershipStatusChange', resp='Membership', source=M4)
op('get', '/identity/me', 'getMe', 'The signed-in caller and the request context', 'Organisation', ['any_authenticated'], resp='Me',
   errors=('400', '401', '403', '429'), source='editor (M1)')
op('get', '/memberships', 'listMemberships', 'List memberships', 'Organisation', ['tenant_owner', 'client_admin', 'auditor'], lst=True, resp='Membership', source='editor',
   query=[q('status', E('invited', 'active', 'suspended', 'revoked'), 'Only memberships in this status'), q('user_id', T('uuid'), 'Only this user\'s memberships')])
op('post', '/memberships/{membershipId}/revoke', 'revokeMembership', 'Revoke a membership', 'Organisation', ['tenant_owner', 'client_admin'], body='RevokeRequest',
   resp='Membership', source='editor')
# Accounts
ACC_ADMIN = ['tenant_owner', 'client_admin']
ACC_READ = ['tenant_owner', 'client_admin', 'publishing_operator', 'editorial_manager', 'analyst']
op('post', '/accounts', 'registerAccount', 'Register account', 'Accounts', ACC_ADMIN, module='comms_ops', body='SocialAccountCreate', resp='SocialAccount', status='201',
   source='editor (M5)', desc='Emits `account.registered`.')
op('post', '/accounts/bulk', 'registerAccountsInBulk', 'Register accounts in bulk', 'Accounts', ACC_ADMIN, module='comms_ops', body='SocialAccountBulkCreate', resp='SocialAccount',
   lst=True, status='201', source='editor (M5)', desc='At most 100 at a time, all or none.')
op('get', '/accounts', 'listAccounts', 'List accounts', 'Accounts', ACC_READ, module='comms_ops',
   lst=True, resp='SocialAccount', query=[q('connection_status', CONN, 'Filter'), q('platform', T('text'), 'Platform code')], source='editor (M5)')
op('get', '/accounts/summary', 'getAccountSummary', 'Accounts by platform and status', 'Accounts', ['tenant_owner', 'client_admin', 'analyst'], module='comms_ops',
   resp='AccountSummary', source='editor (M5)')
op('get', '/accounts/{accountId}', 'getAccount', 'Get account', 'Accounts', ACC_READ, module='comms_ops', resp='SocialAccount', source='editor (M5)')
op('patch', '/accounts/{accountId}', 'updateAccount', 'Rename an account or change its publishing limits', 'Accounts', ACC_ADMIN, module='comms_ops',
   body='SocialAccountUpdate', resp='SocialAccount', source='editor (M5)')
op('post', '/accounts/{accountId}/ownership-verifications', 'verifyAccountOwnership', 'Record ownership verification', 'Accounts', ACC_ADMIN, module='comms_ops',
   body='OwnershipVerificationCreate', resp='OwnershipVerification', status='201', source='editor (M5)')
op('post', '/accounts/{accountId}/connect', 'connectAccount', 'Start the platform consent', 'Accounts', ACC_ADMIN, module='comms_ops', body='ConnectStart',
   resp='ConnectRedirect', source='editor (M5)',
   desc='Refused unless ownership is verified (`409 accounts.ownership_not_verified`) and a connector for the platform is configured (`409 accounts.connector_not_configured`).')
op('post', '/accounts/{accountId}/connect/complete', 'completeAccountConnection', 'Complete the platform consent', 'Accounts', ACC_ADMIN, module='comms_ops',
   body='ConnectComplete', resp='SocialAccount', source='editor (M5)',
   desc='Uses the state once (`409 accounts.oauth_state_invalid`). Refused when the platform connected a different account from the registered one '
        '(`409 accounts.identity_mismatch`), or the platform is not available globally and in the customer\'s country (`409 accounts.platform_not_available`). '
        'Replaces any earlier authorisation. Emits `account.authorised` (F-007).')
op('get', '/accounts/{accountId}/health', 'getAccountHealth', 'Connection status', 'Accounts', ['tenant_owner', 'client_admin', 'publishing_operator'], module='comms_ops',
   resp='AccountHealth', source='editor (M5)')
op('post', '/accounts/{accountId}/health-checks', 'checkAccountHealth', 'Check the connection now', 'Accounts', ['tenant_owner', 'client_admin', 'publishing_operator'],
   module='comms_ops', resp='AccountHealth', source='editor (M5)',
   desc='Refreshes a token that expires within 24 hours, asks the platform for the account profile and records the result. A lost permission expires the authorisation and '
        'takes the account out of the connected state. Emits `account.health.changed` when the status changes.')
op('post', '/accounts/{accountId}/revoke', 'revokeAccount', 'Revoke access', 'Accounts', ACC_ADMIN, module='comms_ops', body='RevokeRequest', resp='RevokedAccount',
   source='editor (M5)', desc='Revokes the authorisation in the database first, so nothing more is published, then at the platform, then destroys the vault copy. Emits `account.revoked` (S-003).')
op('post', '/accounts/{accountId}/publishing-suspension', 'setAccountPublishingSuspension', 'Emergency suspension of publishing', 'Accounts',
   ACC_ADMIN, module='comms_ops', body='SuspendPublishing', resp='SocialAccount',
   desc='Kill switch (specification 23). Queued jobs are held, not deleted. Emits `account.suspended`.', source='editor (M5)')
# Content
CW = ['tenant_owner', 'client_admin', 'editorial_manager', 'content_creator']
CR = CW + ['publishing_operator', 'auditor']
M6C = 'editor (M6; F names content_creator only, workspace managers added)'
op('post', '/content', 'createContent', 'Create content', 'Content', CW, module='comms_ops', body='ContentCreate', resp='ContentCreated', status='201',
   source=M6C, desc='Creates the item as a draft with version 1. Emits `content.created`.')
op('get', '/content', 'listContent', 'Retrieve content', 'Content', CR, module='comms_ops', lst=True,
   resp='ContentAsset', query=[q('status', E('draft', 'in_review', 'approved', 'published', 'withdrawn', 'archived'), 'Filter'), q('content_type', E(*CTYPES), 'Filter')],
   source='editor (M6)')
op('get', '/content/{contentId}', 'getContent', 'Read one content asset', 'Content', CR, module='comms_ops', resp='ContentAsset', source='editor (M6)')
op('post', '/content/{contentId}/versions', 'createContentVersion', 'Create revision', 'Content', CW, module='comms_ops', body='ContentVersionCreate',
   resp='ContentVersion', status='201', source=M6C, desc='Refused with 409 `content.not_draft` once the item has left draft. Emits `content.version.created`.')
op('get', '/content/{contentId}/versions', 'listContentVersions', 'Version history', 'Content', CR, module='comms_ops',
   resp='ContentVersion', source='editor (M6)', desc='Every version, oldest first.')
op('get', '/content/{contentId}/sources', 'listContentSources', 'Sources of every version', 'Content', CR, module='comms_ops', resp='ContentSource', source='editor (M6)')
op('post', '/content/{contentId}/sources', 'addContentSource', 'Add source', 'Content', CW, module='comms_ops',
   body='ContentSourceCreate', resp='ContentSource', status='201', source=M6C, desc='A source starts pending, whoever adds it.')
op('patch', '/content/{contentId}/sources/{sourceId}', 'decideContentSource', 'Verify, dispute or reject a source', 'Content', CW, module='comms_ops',
   body='ContentSourceDecision', resp='ContentSource', source='editor (M6)', desc='A person\'s decision, recorded with who and when. Emits `content.source.decided`.')
M7 = 'editor (M7, ADR-0030)'
DEC = ['editorial_manager']
op('post', '/content/{contentId}/review-requests', 'requestReview', 'Request approval', 'Content', CW, module='comms_ops', body='ReviewRequestCreate',
   resp='ReviewRequest', status='201', source='editor (R-18; M7: F names content_creator only, workspace managers added)',
   desc='Separates "request review" from "decide" (R-18). Only on the latest version of a draft; refused with 409 `editorial.not_draft`, '
        '`editorial.not_latest_version` or `editorial.empty_version`. The item moves to in_review. Emits `content.review.requested`.')
op('get', '/content/{contentId}/review-requests', 'listReviewRequests', 'Review requests of an item', 'Content', CR, module='comms_ops',
   resp='ReviewRequest', source=M7)
op('post', '/content/{contentId}/review-requests/{requestId}/cancel', 'cancelReviewRequest', 'Cancel a review request', 'Content', CW, module='comms_ops',
   resp='ReviewRequest', source=M7, desc='The requester or a workspace manager; the item returns to draft. Emits `content.review.cancelled`.')
op('post', '/content/{contentId}/approvals', 'decideApproval', 'Record an editorial decision', 'Content', DEC, module='comms_ops',
   body='ApprovalCreate', resp='Approval', status='201', source='editor (R-18, M7)',
   desc='F lists this path as "Request approval"; under R-18 it records the reviewer\'s decision (C section 3.5) on the open review of the version. '
        'Refused with 403 `editorial.two_person_rule` if the reviewer wrote the version or asked for its AI draft, 409 `editorial.version_mismatch` if the hash '
        'differs, 409 `editorial.sources_not_verified` while a source is not verified and 409 `editorial.no_open_request` without an open review. An approval '
        'moves the item to approved and closes an open correction; any other decision returns it to draft. Emits `content.approved` or `content.rejected`.')
op('get', '/content/{contentId}/approvals', 'listApprovals', 'Editorial decisions on an item', 'Content', CR, module='comms_ops', resp='Approval', source=M7)
op('post', '/content/{contentId}/corrections', 'openCorrection', 'Correct approved or published content', 'Content', CW, module='comms_ops',
   body='EditorialNotice', resp='Correction', status='201', source=M7,
   desc='Reopens the item as a draft; a new version then goes through review, and its approval closes the correction. Refused with 409 '
        '`editorial.not_correctable` unless the item is approved or published. Emits `content.correction.opened`.')
op('get', '/content/{contentId}/corrections', 'listCorrections', 'Corrections of an item', 'Content', CR, module='comms_ops', resp='Correction', source=M7)
op('post', '/content/{contentId}/withdrawal', 'withdrawContent', 'Withdraw content', 'Content', DEC, module='comms_ops',
   body='EditorialNotice', resp='Withdrawal', status='201', source=M7,
   desc='Final. Cancels the item\'s queued publishing jobs, ends its open review and correction, and moves it to withdrawn. Approved, published or '
        'corrected content only (409 `editorial.not_withdrawable`); a draft is archived instead. Emits `content.withdrawn`.')
op('get', '/content/{contentId}/withdrawal', 'getWithdrawal', 'The withdrawal of an item', 'Content', CR, module='comms_ops', resp='Withdrawal', source=M7)
op('post', '/content/{contentId}/archive', 'archiveContent', 'Archive content', 'Content', CW, module='comms_ops', body='ContentArchive',
   resp='ContentAsset', source=M7, desc='A draft, an approved item never published, or withdrawn content. Final (409 `content.status_transition` otherwise). '
        'Emits `content.archived`.')
op('get', '/content/{contentId}/history', 'getContentHistory', 'Status history of an item', 'Content', CR, module='comms_ops',
   resp='ContentStatusChange', source=M7, desc='Every change of status, oldest first, with who made it and why.')
# AI
# Which task types each role may ask for is the database's (global.ai_task_types.requester_roles); the module is the task type's.
AW = ['tenant_owner', 'client_admin', 'editorial_manager', 'content_creator', 'analyst', 'case_investigator', 'evidence_custodian']
PLAT_AI = ['platform_super_admin', 'platform_operator']
AR = AW + ['publishing_operator', 'auditor']
# The AI controls (M21 D) predate evidence custodians' use of AI tasks (M21 B): their pages keep the earlier roles.
AW_CTL = [r for r in AW if r != 'evidence_custodian']
AR_CTL = AW_CTL + ['publishing_operator', 'auditor']
S03 = 'editor (M6, specification 03)'
op('post', '/ai/tasks', 'createAiTask', 'Create AI task', 'AI', AW, body='AiTaskCreate', resp='AiTask', status='202', source=S03,
   desc='Validates and queues the task; the AI worker runs it. The output is material for human review; no agent may publish. Refused with 409 `ai.stopped` '
        'while AI is suspended for the customer or the agent or task type is disabled, 409 `ai.budget_too_large` above the type\'s budget and 403 '
        '`ai.not_permitted` for a role the type does not list. Emits `ai.task.requested`.')
op('get', '/ai/tasks', 'listAiTasks', 'List AI tasks', 'AI', AR, lst=True, resp='AiTask', source=S03,
   query=[q('status', E(*TASK_STATUS), 'Filter'), q('asset_id', T('uuid'), 'Tasks on one content item, sub-tasks included'),
          q('case_id', T('uuid'), 'The AI tasks of one case (M21)')])
op('get', '/ai/tasks/{taskId}', 'getAiTask', 'AI task status', 'AI', AR, resp='AiTask', source=S03)
op('get', '/ai/tasks/{taskId}/steps', 'listAiTaskSteps', 'Every recorded step of an AI task', 'AI', AR, resp='AiTaskStep', source=S03,
   desc='Model calls with their tokens, tools used and tools refused (`tool_denied`, S-005).')
op('post', '/ai/tasks/{taskId}/cancel', 'cancelAiTask', 'Cancel AI task', 'AI', AW, body='AiTaskCancel', resp='AiTask', source=S03,
   desc='The requester or a workspace manager. Cancels its sub-tasks too; a running task stops at its next step. Emits `ai.task.cancelled`.')
op('post', '/ai/tasks/{taskId}/review', 'reviewAiTask', 'Accept or reject an AI result', 'AI', AW, body='AiTaskReview', resp='AiTask',
   source=S03, desc='Only a task in review_required. Emits `ai.task.reviewed`.')
op('get', '/ai/suspension', 'getAiSuspension', 'Whether AI is suspended for the customer', 'AI', AR, resp='AiSuspension', ws=False, source=S03)
op('put', '/ai/suspension', 'setAiSuspension', 'Suspend or resume all AI work for the customer', 'AI', ['tenant_owner'], body='AiSuspensionChange',
   resp='AiSuspension', ws=False, source=S03, desc='The customer\'s kill switch: no task can be asked for or run while it is on. Emits `ai.suspension.changed`.')
# M21 workstream D: AI controls (spec 03 §6.3 to §6.12; migrations 0051 to 0053)
M21D = 'editor (M21, specification 03 §6)'
AM = ['tenant_owner', 'client_admin', 'editorial_manager']
op('get', '/ai/providers', 'getAiProviders', 'The AI providers that may process the customer\'s work', 'AI', AR_CTL, resp='AiProviders', ws=False, source=M21D,
   desc='The platform\'s providers in order (the staff\'s approved configuration, or the deployment\'s), whether each processes in a region the customer\'s country '
        'and registration permit, and the customer\'s own choice.')
op('put', '/ai/provider-choice', 'setAiProviderChoice', 'Choose which of the platform\'s AI providers may process the customer\'s work', 'AI', ['tenant_owner'],
   body='AiProviderChoice', resp='AiProviderChoiceResult', ws=False, source=M21D,
   desc='Within the country\'s permitted regions, which still apply. A provider THYRON does not offer is `409 ai.not_offered`. Emits `ai.provider_choice.changed`.')
op('get', '/ai/status', 'getAiStatus', 'Every AI kill switch that applies to the customer, with its status and reason', 'AI', AR_CTL, resp='AiStatus', ws=False, source=M21D)
op('get', '/ai/transparency', 'getAiTransparency', 'AI transparency: who processed the customer\'s AI work, where, and with what result', 'AI', AR_CTL, resp='AiTransparency',
   ws=False, source=M21D, desc='From the provider-call record (ai.provider_calls). Without dates: the last 90 days.',
   query=[q('from', T('date'), 'First day (UTC)'), q('to', T('date'), 'Last day (UTC)')])
op('get', '/ai/workspaces/{workspaceId}/budgets', 'getAiBudgets', 'A workspace\'s AI budgets, what is used this month, and the alerts', 'AI', AR_CTL, resp='AiBudgets', source=M21D)
op('put', '/ai/workspaces/{workspaceId}/budgets', 'setAiBudget', 'Set a workspace\'s monthly AI budget (tokens, or cost in a named currency)', 'AI',
   ['tenant_owner', 'client_admin'], body='AiBudgetSet', resp='AiBudget', source=M21D,
   desc='soft: the workspace\'s deciders are told at the threshold and at the limit; hard: new AI work in the workspace is also refused (`409 ai.budget_exhausted`) '
        'until the next month. Cost is computed from THYRON\'s price list in the budget\'s currency; calls without a price are counted as unpriced.')
op('post', '/ai/budgets/{budgetId}/remove', 'removeAiBudget', 'Remove a workspace AI budget', 'AI', ['tenant_owner', 'client_admin'], body='AiReason', resp='AiBudgetRemoved',
   source=M21D)
op('get', '/ai/knowledge-documents', 'listAiKnowledgeDocuments', 'The customer\'s own documents for AI retrieval', 'AI', AR_CTL, lst=True, resp='AiKnowledgeDocument', source=M21D,
   query=[q('status', E('pending', 'approved', 'rejected', 'retired'), 'Filter')])
op('post', '/ai/knowledge-documents', 'submitAiKnowledgeDocument', 'Submit a document for AI retrieval', 'AI', ['tenant_owner', 'client_admin', 'editorial_manager', 'content_creator'],
   body='AiKnowledgeDocumentCreate', resp='AiKnowledgeDocument', status='201', source=M21D,
   desc='Pending until a second person approves it; only approved documents are retrieved, for their own tenant and workspace (row-level security).')
op('get', '/ai/knowledge-documents/{documentId}', 'getAiKnowledgeDocument', 'Read a document', 'AI', AR_CTL, resp='AiKnowledgeDocument', source=M21D)
op('post', '/ai/knowledge-documents/{documentId}/decision', 'decideAiKnowledgeDocument', 'Approve, reject or retire a document', 'AI', AM, body='AiKnowledgeDecision',
   resp='AiKnowledgeDocument', source=M21D, desc='Never by its submitter (`403 ai.two_person_rule`). A document\'s text never changes.')
op('get', '/ai/tasks/{taskId}/feedback', 'listAiTaskFeedback', 'Feedback on an AI result', 'AI', AR_CTL, resp='AiFeedback', arr=True, source=M21D)
op('put', '/ai/tasks/{taskId}/feedback', 'giveAiTaskFeedback', 'Thumb up or down, with a comment, on an AI result', 'AI', AW_CTL, body='AiFeedbackGive', resp='AiFeedback',
   source=M21D, desc='One per person and task; giving it again changes it.')
op('post', '/ai/feedback/{feedbackId}/contribute', 'contributeAiFeedback', 'Propose a comment as an evaluation case for THYRON', 'AI', AM, body='AiFeedbackContribute',
   resp='AiFeedback', status='201', source=M21D,
   desc='The manager attests that it holds no personal data. The case is evaluated only in the customer\'s permitted regions, once THYRON\'s staff accept it.')
op('get', '/ai/disclosure-policy', 'getAiDisclosurePolicy', 'When published content carries an AI disclosure label', 'AI', AR_CTL, resp='AiDisclosurePolicy', ws=False, source=M21D)
op('put', '/ai/disclosure-policy', 'setAiDisclosurePolicy', 'Set the customer\'s AI disclosure policy', 'AI', ['tenant_owner'], body='AiDisclosurePolicySet',
   resp='AiDisclosurePolicy', ws=False, source=M21D,
   desc='ai_generated: AI drafts are labelled (always); ai_assisted: versions derived from an AI draft too. The country\'s approved rules can require more, never less.')
op('get', '/ai/tasks/{taskId}/stream', 'streamAiTask', 'Follow an AI task as server-sent events', 'AI', AR_CTL, source=M21D,
   desc='text/event-stream: `status` on each change, `text` with each new piece of a running draft where its provider streams, `restart` when a provider failed '
        'mid-answer and the next one starts again, and `done` with the final status. Without streaming, only status events arrive (the non-streaming fallback).')
paths['/ai/tasks/{taskId}/stream']['get']['responses']['200']['description'] = 'Server-sent events'
paths['/ai/tasks/{taskId}/stream']['get']['responses']['200']['content'] = {'text/event-stream': {'schema': {'type': 'string'}}}
SA = ['platform_super_admin']
op('get', '/global/ai/providers', 'getAiProviderControls', 'What the deployment offers, and the provider configurations', 'Global', PLAT_AI, resp='AiProviderControls',
   ws=False, staff=True, source=M21D, desc='Whether each provider\'s key is configured is shown; a key never is.')
op('post', '/global/ai/provider-configs', 'proposeAiProviderConfig', 'Propose the AI provider order, models and regions', 'Global', SA, body='AiProviderConfigPropose',
   resp='AiProviderConfig', status='201', ws=False, staff=True, source=M21D,
   desc='Within what the deployment offers: anything else is `409 ai.not_offered`, a provider whose key is not configured `409 ai.key_not_configured`. One proposal is open at a time.')
op('post', '/global/ai/provider-configs/{configId}/decision', 'decideAiProviderConfig', 'Approve or refuse a provider configuration', 'Global', SA, body='AiDecision',
   resp='AiProviderConfig', ws=False, staff=True, source=M21D,
   desc='By a second super administrator, never the proposer (`403 global.two_person_rule`). Takes effect from the next task, without a restart. Emits `global.ai_provider_config.activated`.')
op('post', '/global/ai/provider-configs/{configId}/withdraw', 'withdrawAiProviderConfig', 'Withdraw a proposal', 'Global', SA, body='AiReason', resp='AiProviderConfig',
   ws=False, staff=True, source=M21D)
op('get', '/global/ai/prompts', 'listAiPromptVersions', 'The prompt and agent library', 'Global', PLAT_AI, resp='AiPromptVersion', arr=True, ws=False, staff=True, source=M21D,
   query=[q('agent_code', T('text'), 'One agent\'s versions')])
op('post', '/global/ai/prompts', 'createAiPromptVersion', 'Write a new version of an agent\'s instructions', 'Global', SA, body='AiPromptCreate', resp='AiPromptVersion',
   status='201', ws=False, staff=True, source=M21D)
op('post', '/global/ai/prompts/{versionId}/evaluations', 'requestAiEvaluation', 'Run the evaluation set on a version', 'Global', PLAT_AI, resp='AiEvalRun', status='202',
   ws=False, staff=True, source=M21D)
op('post', '/global/ai/prompts/{versionId}/decision', 'decideAiPromptVersion', 'Release or reject a version', 'Global', SA, body='AiPromptDecision', resp='AiPromptVersion',
   ws=False, staff=True, source=M21D,
   desc='Only after an evaluation run that passed (`409 ai.evaluation_failed`) and did not regress against the released version (`409 ai.evaluation_regression`), '
        'by a second super administrator. Emits `global.ai_prompt_version.released`.')
op('post', '/global/ai/prompts/{versionId}/retire', 'retireAiPromptVersion', 'Retire a version', 'Global', SA, body='AiReason', resp='AiPromptVersion', ws=False, staff=True,
   source=M21D, desc='Retiring the released version returns the agent to THYRON\'s built-in instructions.')
op('get', '/global/ai/evaluations/{runId}', 'getAiEvaluation', 'An evaluation run with its results', 'Global', PLAT_AI, resp='AiEvalRun', ws=False, staff=True, source=M21D)
op('get', '/global/ai/eval-cases', 'listAiEvalCases', 'The evaluation sets', 'Global', PLAT_AI, resp='AiEvalCase', arr=True, ws=False, staff=True, source=M21D,
   query=[q('agent_code', T('text'), 'One agent\'s cases')])
op('post', '/global/ai/eval-cases', 'createAiEvalCase', 'Add an evaluation case', 'Global', SA, body='AiEvalCaseCreate', resp='AiEvalCase', status='201', ws=False, staff=True,
   source=M21D)
op('post', '/global/ai/eval-cases/{caseId}/decision', 'decideAiEvalCase', 'Accept, retire or refuse an evaluation case', 'Global', SA, body='AiEvalCaseDecision',
   resp='AiEvalCase', ws=False, staff=True, source=M21D)
op('get', '/global/ai/feedback-summary', 'getAiFeedbackSummary', 'Counts of customers\' feedback by agent and version', 'Global', PLAT_AI, resp='AiFeedbackCount', arr=True,
   ws=False, staff=True, source=M21D)
op('get', '/global/ai/prices', 'listAiPrices', 'The price list for workspace cost budgets', 'Global', SA, resp='AiPrice', arr=True, ws=False, staff=True, source=M21D)
op('post', '/global/ai/prices', 'setAiPrice', 'Add a price, effective now', 'Global', SA, body='AiPriceCreate', resp='AiPrice', status='201', ws=False, staff=True, source=M21D)
# Publishing
op('post', '/publishing/campaigns', 'createCampaign', 'Create campaign', 'Publishing', ['publishing_operator', 'editorial_manager'], module='comms_ops',
   body='CampaignCreate', resp='Campaign', status='201', source='editor (migration 0005)')
op('get', '/publishing/campaigns', 'listCampaigns', 'List campaigns', 'Publishing', ['publishing_operator', 'editorial_manager', 'analyst'], module='comms_ops', lst=True,
   resp='Campaign', source='editor (migration 0005)')
op('post', '/publishing/jobs', 'createPublishingJobs', 'Create publishing job', 'Publishing', ['publishing_operator'], module='comms_ops', body='PublishingRequest',
   resp='PublishingRequestAccepted', status='202', idem=True,
   desc='The server verifies independently that the approval is an `approved` decision on this exact version, every account is verified, connected and in the workspace, '
        'the module is licensed, no suspension is set and a publishing connector is configured for each platform (409 `publishing.connector_not_configured`). '
        'Any failure refuses the whole request. The same Idempotency-Key with the same request returns the same jobs; with a different request, 409 '
        '`request.idempotency_conflict`. Emits `publishing.job.created` for each job; the worker emits `publishing.job.started`, `.completed` and `.failed`.')
op('get', '/publishing/jobs', 'listPublishingJobs', 'List jobs', 'Publishing', ['publishing_operator', 'editorial_manager', 'analyst'], module='comms_ops', lst=True,
   resp='PublishingJob', query=[q('status', E('queued', 'started', 'completed', 'failed', 'ambiguous', 'cancelled'), 'Filter')])
op('get', '/publishing/jobs/{jobId}', 'getPublishingJob', 'Job status', 'Publishing', ['publishing_operator', 'editorial_manager'], module='comms_ops', resp='PublishingJob')
op('post', '/publishing/jobs/{jobId}/cancel', 'cancelPublishingJob', 'Cancel eligible job', 'Publishing', ['publishing_operator', 'editorial_manager'], module='comms_ops',
   body='CancelRequest', resp='PublishingJob', desc='Only `queued` jobs can be cancelled; otherwise 409 `publishing.not_cancellable`. Emits `publishing.job.cancelled`.')
op('get', '/publishing/jobs/{jobId}/receipts', 'listPublishingReceipts', 'Publication receipts', 'Publishing', ['publishing_operator', 'editorial_manager', 'auditor'],
   module='comms_ops', lst=True, resp='PublishingReceipt')
# Analytics
period = q('period', ref('Period'), 'Reporting period (default last_30_days)')
op('get', '/analytics/overview', 'getAnalyticsOverview', 'Workspace overview', 'Analytics', ['analyst', 'client_admin', 'editorial_manager'], module='analytics',
   resp='AnalyticsOverview', query=[period])
op('get', '/analytics/accounts', 'listAccountMetrics', 'Account metrics', 'Analytics', ['analyst', 'client_admin'], module='analytics', lst=True, resp='AccountMetrics', query=[period])
op('get', '/analytics/accounts/{accountId}', 'getAccountMetrics', 'Metrics for one account', 'Analytics', ['analyst', 'client_admin'], module='analytics',
   resp='AccountMetrics', query=[period], source='C section 3.7')
op('get', '/analytics/content', 'listContentMetrics', 'Content metrics', 'Analytics', ['analyst', 'editorial_manager'], module='analytics', lst=True, resp='ContentMetrics', query=[period])
op('get', '/analytics/reports', 'listReports', 'Reports', 'Analytics', ['analyst', 'client_admin'], module='analytics', lst=True, resp='Report')
op('post', '/analytics/reports', 'generateReport', 'Generate report', 'Analytics', ['analyst'], module='analytics', body='ReportCreate', resp='Report', status='202', idem=True,
   desc='Queued for the monitoring worker, which builds it from the workspace\'s own data. A type outside the catalogue is refused with 400.')
op('get', '/analytics/reports/{reportId}', 'getReport', 'Read a report, with its data when ready', 'Analytics', ['analyst', 'client_admin'], module='analytics',
   resp='Report', source='editor (ADR-0032)')
# Commercial
CR = ['tenant_owner', 'contract_manager', 'licence_admin']
op('get', '/commercial/contracts', 'listContracts', 'List contracts', 'Commercial', CR, lst=True, resp='Contract', ws=False, source='editor (R-10)')
op('get', '/commercial/contracts/{contractId}', 'getContract', 'Read contract', 'Commercial', CR, resp='Contract', ws=False, source='editor (R-10)')
op('get', '/commercial/licences', 'listLicences', 'List licences', 'Commercial', CR, lst=True, resp='Licence', ws=False, source='editor (R-10)')
op('get', '/commercial/entitlements', 'listModuleEntitlements', 'List module entitlements', 'Commercial', CR + ['client_admin'], lst=True, resp='ModuleEntitlement',
   ws=False, source='editor (R-10)')
REG_READERS = ['tenant_owner', 'contract_manager', 'licence_admin', 'compliance_officer']
op('get', '/commercial/deployment-registrations', 'listDeploymentRegistrations', 'Where the customer\'s deployments keep data', 'Commercial', REG_READERS, lst=True,
   resp='DeploymentRegistration', ws=False, source='editor (M10, C-009)', desc='Read only: THYRON commercial administration registers deployments.')
op('get', '/commercial/deployment-registrations/{registrationId}/changes', 'listDeploymentRegistrationChanges', 'A deployment registration\'s change log', 'Commercial',
   REG_READERS, lst=True, resp='DeploymentRegistrationChange', ws=False, source='editor (M10, C-009)')
op('get', '/commercial/usage', 'getUsageStatus', 'Usage against contracted limits', 'Commercial', CR, lst=True, resp='UsageStatus', ws=False, source='editor (R-10)')
op('get', '/commercial/milestones', 'listMilestones', 'Programme milestones', 'Commercial', CR, lst=True, resp='Milestone', ws=False, source='editor (R-10)',
   query=[q('contract_id', T('uuid'), 'Only this contract\'s milestones')])
op('post', '/commercial/milestones/{milestoneId}/acceptance', 'acceptMilestone', 'Record your acceptance of a milestone', 'Commercial', ['tenant_owner', 'contract_manager'],
   body='MilestoneAcceptance', resp='Milestone', ws=False, errors=('400', '401', '403', '404', '409', '429'),
   desc='Milestone invoices are refused until acceptance is recorded (E section 9.4). The acceptor is the signed-in tenant owner or contract manager, as themselves; '
        'an accepted milestone is `409 commercial.milestone_accepted`. Emits `milestone.accepted`.', source='editor (R-10, M18)')
# Intelligence
op('post', '/intelligence/own-mention-terms', 'addOwnMentionTerm', 'Add an own term to monitor (name, consenting candidate, official account, slogan, campaign, own published item)',
   'Intelligence', ['client_admin', 'tenant_owner'], module='own_mention_monitoring', body='OwnMentionTermCreate', resp='OwnMentionTerm', status='201', source='editor')
op('get', '/intelligence/own-mention-terms', 'listOwnMentionTerms', 'List own terms', 'Intelligence', ['client_admin', 'tenant_owner', 'analyst'],
   module='own_mention_monitoring', lst=True, resp='OwnMentionTerm', source='editor')
op('post', '/intelligence/own-mention-terms/{termId}/approval', 'approveOwnMentionTerm', 'Approve an own term (second person; candidates need consent)',
   'Intelligence', ['compliance_officer', 'tenant_owner'], module='own_mention_monitoring', resp='OwnMentionTerm', source='editor')
op('post', '/intelligence/legal-authorisations', 'recordLegalAuthorisation', 'Record a legal authorisation', 'Intelligence', ['authorisation_officer'],
   body='LegalAuthorisationCreate', resp='LegalAuthorisation', status='201', source='editor (R-11)')
op('get', '/intelligence/legal-authorisations', 'listLegalAuthorisations', 'List legal authorisations', 'Intelligence', ['authorisation_officer', 'compliance_officer', 'auditor'],
   lst=True, resp='LegalAuthorisation', source='editor (R-11)')
op('get', '/intelligence/legal-authorisations/{authorisationId}', 'getLegalAuthorisation', 'Read legal authorisation', 'Intelligence',
   ['authorisation_officer', 'compliance_officer', 'auditor', 'case_investigator'], resp='LegalAuthorisation', source='editor (R-11)')
op('post', '/intelligence/legal-authorisations/{authorisationId}/verification', 'verifyLegalAuthorisation', 'Verify (activate) or reject an authorisation', 'Intelligence',
   ['authorisation_officer', 'compliance_officer'], body='Verification', resp='LegalAuthorisation',
   desc='The verifier must not be the person who recorded it (403 `intelligence.same_person`). A rejection gives its reason in `note`.', source='editor (R-11)')
op('post', '/intelligence/legal-authorisations/{authorisationId}/revocation', 'revokeLegalAuthorisation', 'Revoke an active authorisation', 'Intelligence',
   ['authorisation_officer', 'compliance_officer'], body='Revocation', resp='LegalAuthorisation',
   desc='Every collection task relying on it stops at once. An authorisation is never edited: a renewal is a new authorisation.', source='editor (ADR-0032)')
op('post', '/intelligence/sources', 'registerSource', 'Register a source with its access terms', 'Intelligence', ['client_admin', 'tenant_owner'], body='SourceCreate',
   resp='Source', status='201', source='19 section 11.1')
op('get', '/intelligence/sources', 'listSources', 'List sources', 'Intelligence', ['client_admin', 'tenant_owner', 'case_investigator', 'analyst', 'compliance_officer'],
   lst=True, resp='Source', source='19 section 11.1')
op('patch', '/intelligence/sources/{sourceId}', 'updateSource', 'Update, pause or retire a source', 'Intelligence', ['client_admin', 'tenant_owner'], body='SourceUpdate',
   resp='Source', source='editor (ADR-0032)')
op('get', '/intelligence/public-sources', 'listRegistrySources', 'List the approved public sources of the tenant\'s national registry', 'Intelligence',
   ['client_admin', 'tenant_owner', 'case_investigator', 'analyst', 'compliance_officer'], lst=True, resp='RegistrySource', source='editor (M17)')
op('put', '/intelligence/sources/{sourceId}/collector', 'setSourceCollector', 'Link a source to a registry entry and turn its collection on or off',
   'Intelligence', ['client_admin', 'tenant_owner'], body='SourceCollectorSet', resp='Source', errors=('400', '401', '403', '404', '409', '429'),
   desc='Collection is off on every source until turned on. The entry must be approved, of the tenant\'s national environment and of the source\'s type '
        '(409 `intelligence.public_source_not_approved`, `intelligence.source_invalid`); a suspended or withdrawn entry turns collection off. '
        'Emits `intelligence.source.collection_enabled` or `.collection_disabled`.', source='editor (M17)')
op('get', '/intelligence/sources/{sourceId}/collection-runs', 'listCollectionRuns', 'List the collectors\' runs for a source', 'Intelligence',
   ['client_admin', 'tenant_owner', 'analyst', 'compliance_officer'], lst=True, resp='CollectionRun', source='editor (M17)')
INT = ['case_investigator']
op('post', '/intelligence/collection-tasks', 'createCollectionTask', 'Create collection task (draft)', 'Intelligence', INT, module=['psi', 'threat_detection', 'crime_intel', 'media_monitoring'],
   body='CollectionTaskCreate', resp='CollectionTask', status='201', errors=('400', '401', '403', '409', '422', '429'),
   desc='A query outside the closed vocabulary, or naming subjects without targets_individuals, is refused with 422 `intelligence.query_invalid`.',
   source='editor (R-11)')
op('get', '/intelligence/collection-tasks', 'listCollectionTasks', 'List collection tasks', 'Intelligence', INT + ['compliance_officer', 'auditor'], lst=True,
   resp='CollectionTask', source='editor (R-11)')
op('get', '/intelligence/collection-tasks/{taskId}', 'getCollectionTask', 'Read collection task', 'Intelligence', INT + ['compliance_officer', 'auditor'],
   resp='CollectionTask', source='editor (ADR-0032)')
op('post', '/intelligence/collection-tasks/{taskId}/activation', 'activateCollectionTask', 'Start collection', 'Intelligence', INT, resp='CollectionTask',
   desc='Re-checks licence and legal authorisation (module, individuals, period). Refused with 403 `intelligence.authorisation_required` or 422 `intelligence.outside_authorisation`.',
   errors=('401', '403', '404', '409', '422', '429'), source='editor (R-11)')
op('post', '/intelligence/collection-tasks/{taskId}/stop', 'stopCollectionTask', 'Stop collection', 'Intelligence', INT + ['compliance_officer'], body='CancelRequest',
   resp='CollectionTask', source='editor (R-11)')
op('get', '/intelligence/alerts', 'listAlerts', 'List alerts', 'Intelligence', ['analyst', 'case_investigator', 'incident_coordinator'], lst=True, resp='Alert',
   query=[q('severity', E('info', 'low', 'medium', 'high', 'critical'), 'Filter'), q('status', E('open', 'acknowledged', 'escalated', 'dismissed', 'closed'), 'Filter')] + DATE_RANGE,
   source='editor (R-11)')
op('patch', '/intelligence/alerts/{alertId}', 'updateAlert', 'Triage an alert', 'Intelligence', ['analyst', 'case_investigator', 'incident_coordinator'], body='AlertUpdate',
   resp='Alert', source='editor (R-11)')
S18F = 'editor (M18 F, specification 19 §2-§3; migration 0037)'
TRIAGE_R = ['analyst', 'case_investigator', 'incident_coordinator']
op('post', '/intelligence/alerts/{alertId}/escalation', 'escalateAlert', 'Escalate an alert to an incident and/or a case', 'Intelligence', TRIAGE_R,
   body='AlertEscalation', resp='Alert', source=S18F,
   desc='Emits `intelligence.alert.escalated`, and `incident.declared` and `intelligence.case.opened` for what it creates. 409 unless the alert is open or acknowledged.')
op('get', '/intelligence/observations', 'listObservations', 'List observations (metadata; summaries only of items without personal data)', 'Intelligence',
   ['analyst', 'case_investigator', 'compliance_officer'], lst=True, resp='Observation', source=S18F,
   query=[q('collection_task_id', T('uuid'), 'Filter'), q('source_id', T('uuid'), 'Filter')] + DATE_RANGE)
op('get', '/intelligence/observations/summary', 'getObservationSummary', 'Observation counts by day, language and credibility', 'Intelligence',
   ['analyst', 'case_investigator', 'compliance_officer', 'auditor'], resp='ObservationSummary', source=S18F, query=[q('collection_task_id', T('uuid'), 'Filter')] + DATE_RANGE)
op('get', '/intelligence/observations/{observationId}', 'getObservation', 'Read one observation (audited drill-down)', 'Intelligence',
   ['analyst', 'case_investigator'], resp='Observation', source=S18F, desc='Writes `intelligence.observation.read` to the audit log.')
TD_READ = ['analyst', 'incident_coordinator', 'case_investigator', 'client_admin', 'tenant_owner', 'compliance_officer', 'auditor']
TD_RULES = ['analyst', 'client_admin', 'tenant_owner']
TD_IND = ['analyst', 'incident_coordinator']
op('post', '/intelligence/threat-rules', 'createThreatRule', 'Draft a detection rule', 'Intelligence', TD_RULES, module='threat_detection', body='ThreatRuleCreate',
   resp='ThreatRule', status='201', source=S18F)
op('get', '/intelligence/threat-rules', 'listThreatRules', 'List detection rules', 'Intelligence', TD_READ, module='threat_detection', lst=True, resp='ThreatRule',
   source=S18F, query=[q('status', E('draft', 'active', 'retired'), 'Filter')])
op('post', '/intelligence/threat-rules/{ruleId}/activation', 'activateThreatRule', 'Activate a draft rule', 'Intelligence', TD_RULES, module='threat_detection',
   resp='ThreatRule', source=S18F, desc='Emits `intelligence.threat_rule.activated`.')
op('post', '/intelligence/threat-rules/{ruleId}/retirement', 'retireThreatRule', 'Retire a rule', 'Intelligence', TD_RULES, module='threat_detection',
   body='RevokeRequest', resp='ThreatRule', source=S18F, desc='Emits `intelligence.threat_rule.retired`.')
op('post', '/intelligence/threat-indicators', 'addThreatIndicator', 'Add an indicator by hand', 'Intelligence', TD_IND, module='threat_detection',
   body='ThreatIndicatorCreate', resp='ThreatIndicator', status='201', source=S18F, desc='Emits `intelligence.threat_indicator.added`.')
op('get', '/intelligence/threat-indicators', 'listThreatIndicators', 'The threat board: indicators of the workspace', 'Intelligence', TD_READ,
   module='threat_detection', lst=True, resp='ThreatIndicator', source=S18F,
   query=[q('status', E('active', 'expired', 'false_positive'), 'Filter'), q('indicator_type', E(*INDICATOR_TYPES), 'Filter')])
op('get', '/intelligence/threat-indicators/stix', 'exportThreatIndicatorsStix', 'Export the observable indicators as STIX 2.1', 'Intelligence', TD_IND,
   module='threat_detection', resp='StixExport', source=S18F, query=[dict(q('tlp', E('white', 'green', 'amber', 'red'), 'The TLP marking of the bundle'), required=True)],
   desc='Active indicators only; false positives never. Sharing the bundle is the customer\'s decision under its sharing rules. Audited.')
op('get', '/intelligence/threat-indicators/{indicatorId}', 'getThreatIndicator', 'Read an indicator with its recent sightings and alerts', 'Intelligence', TD_READ,
   module='threat_detection', resp='ThreatIndicatorDetail', source=S18F)
op('patch', '/intelligence/threat-indicators/{indicatorId}', 'updateThreatIndicator', 'Change an indicator\'s status, confidence or description', 'Intelligence',
   TD_IND, module='threat_detection', body='ThreatIndicatorUpdate', resp='ThreatIndicator', source=S18F,
   desc='Emits `intelligence.threat_indicator.status_changed` on a status change.')
S19 = 'editor (M9 part 2, specification 19 §4, §6; ADR-0033)'
CASE_R = ['case_investigator', 'evidence_custodian', 'analyst', 'incident_coordinator']
CUST = ['evidence_custodian']
op('post', '/intelligence/cases', 'openCase', 'Open case', 'Intelligence', INT, body='CaseCreate', resp='Case', status='201', source=S19,
   desc='Emits `intelligence.case.opened`.')
op('get', '/intelligence/cases', 'listCases', 'List cases the caller may see', 'Intelligence', CASE_R, lst=True, resp='Case', source=S19,
   query=[q('status', E('open', 'suspended', 'closed', 'archived'), 'Filter')] + DATE_RANGE)
op('get', '/intelligence/cases/{caseId}', 'getCase', 'Read case', 'Intelligence', CASE_R, resp='Case', source=S19,
   desc='Returns 404, not 403, to callers without access, so a case\'s existence is not disclosed.')
op('patch', '/intelligence/cases/{caseId}', 'updateCase', 'Rename, reclassify, suspend, reopen, close or archive a case', 'Intelligence', CASE_R, body='CaseUpdate',
   resp='Case', source=S19, desc='Emits `intelligence.case.status_changed` when the status changes.')
op('post', '/intelligence/cases/{caseId}/access-grants', 'grantCaseAccess', 'Grant case access', 'Intelligence', CASE_R, body='CaseAccessGrantCreate',
   resp='CaseAccessGrant', status='201', desc='Only the lead or a `manage` holder grants access.', source=S19)
op('get', '/intelligence/cases/{caseId}/access-grants', 'listCaseAccessGrants', 'List case access grants', 'Intelligence', CASE_R, lst=True, resp='CaseAccessGrant',
   source=S19)
op('post', '/intelligence/cases/{caseId}/access-grants/{grantId}/revoke', 'revokeCaseAccess', 'Revoke case access', 'Intelligence', CASE_R, body='RevokeRequest',
   resp='CaseAccessGrant', source=S19)
op('post', '/intelligence/cases/{caseId}/findings', 'createFinding', 'Record finding', 'Intelligence', INT, body='FindingCreate', resp='Finding', status='201',
   desc='A finding starts as a draft or pending review, never released.', source=S19)
op('get', '/intelligence/cases/{caseId}/findings', 'listFindings', 'List findings', 'Intelligence', CASE_R, lst=True, resp='Finding', source=S19)
op('patch', '/intelligence/findings/{findingId}', 'editFinding', 'Edit a draft finding', 'Intelligence', INT, body='FindingEdit', resp='Finding', source=S19)
op('post', '/intelligence/findings/{findingId}/review', 'reviewFinding', 'Submit, release or withdraw a finding', 'Intelligence', INT, body='FindingReview', resp='Finding',
   source=S19, desc='Emits `intelligence.finding.released` or `intelligence.finding.withdrawn`.')
op('post', '/intelligence/cases/{caseId}/evidence-uploads', 'uploadEvidence', 'Store an evidence object write-once', 'Intelligence', CUST, module='evidence',
   resp='EvidenceUpload', status='201', source=S19, errors=('400', '401', '403', '404', '413', '415', '429'),
   desc='The body is the object\'s bytes (`application/octet-stream`, at most EVIDENCE_MAX_BYTES). Only a custodian with contribute access to the case. '
        'The object is not evidence until it is registered.')
paths['/intelligence/cases/{caseId}/evidence-uploads']['post']['requestBody'] = {
    'required': True, 'content': {'application/octet-stream': {'schema': {'type': 'string', 'format': 'binary'}}}}
op('post', '/intelligence/cases/{caseId}/evidence', 'registerEvidence', 'Register evidence', 'Intelligence', CUST, module='evidence',
   body='EvidenceCreate', resp='EvidenceItem', status='201', source=S19,
   desc='The server re-reads the stored object and checks its hash. Writes the custody event `registered`. Emits `intelligence.evidence.registered`.')
op('get', '/intelligence/cases/{caseId}/evidence', 'listEvidence', 'List evidence', 'Intelligence', CASE_R, module='evidence', lst=True,
   resp='EvidenceItem', source=S19)
op('get', '/intelligence/evidence/{evidenceId}', 'getEvidence', 'Read an evidence item', 'Intelligence', CASE_R, module='evidence', resp='EvidenceItem', source=S19)
op('post', '/intelligence/evidence/{evidenceId}/custody-events', 'recordCustodyEvent', 'Record handling of evidence', 'Intelligence', CASE_R,
   module='evidence', body='CustodyEventCreate', resp='CustodyEvent', status='201', source=S19,
   desc='On an integrity failure emits `intelligence.evidence.integrity_failed` and declares a SEV2 incident commanded by the case lead.')
S['CustodyLog'] = {'type': 'array', 'items': ref('CustodyEvent'), 'description': 'Every custody event of the item, in order (not paged)'}
op('get', '/intelligence/evidence/{evidenceId}/custody-events', 'listCustodyEvents', 'Chain of custody', 'Intelligence', CASE_R + ['auditor'],
   module='evidence', resp='CustodyLog', source=S19)
op('post', '/intelligence/evidence/{evidenceId}/verification', 'verifyCustodyChain', 'Verify custody chain and stored object', 'Intelligence', CASE_R + ['auditor'],
   module='evidence', resp='ChainVerification', source=S19)
op('post', '/intelligence/cases/{caseId}/exports', 'exportCase', 'Build a court export (disclosure package)', 'Intelligence', CUST, module='evidence',
   body='CaseExportCreate', resp='CaseExport', status='201', source=S19, errors=('400', '401', '403', '404', '413', '429'),
   desc='Every item is re-read and its hash re-computed; an `exported` custody event is appended for each; every chain must verify (409 '
        '`intelligence.custody_broken`); the manifest (case, authorisation, released findings, items with hashes and full custody logs) is hashed and '
        'recorded, in one transaction. An object that no longer matches refuses the export (422 `evidence.integrity_failure`). Emits `intelligence.case.exported`.')
S['CaseExportLog'] = {'type': 'array', 'items': ref('CaseExport'), 'description': 'Every export of the case, oldest first (not paged)'}
op('get', '/intelligence/cases/{caseId}/exports', 'listCaseExports', 'List a case\'s exports', 'Intelligence', CASE_R + ['auditor'], module='evidence',
   resp='CaseExportLog', source=S19)
op('get', '/intelligence/case-exports/{exportId}/package', 'getCaseExportPackage', 'Download a court export', 'Intelligence', CUST, module='evidence',
   resp='CaseExportPackage', source=S19, desc='The recorded manifest and the files, each re-checked against its hash. The download is audited. '
   'M21: with the printable custody report (custody-report.pdf), VERIFY.txt and SHA256SUMS.',
   query=[q('report_language', E('en', 'fr'), 'The language of the printable report (default: from Accept-Language, else English)')])
S34 = 'editor (M9 part 3, specifications 19 §7, 22 §4–§5; ADR-0034)'
INC_R = ['incident_coordinator', 'analyst', 'auditor', 'case_investigator']
INC_W = ['incident_coordinator', 'case_investigator']
op('post', '/intelligence/incidents', 'declareIncident', 'Declare incident', 'Intelligence', ['incident_coordinator'], module='incident', body='IncidentCreate',
   resp='Incident', status='201', source=S34, desc='Emits `incident.declared`.')
op('get', '/intelligence/incidents', 'listIncidents', 'List incidents', 'Intelligence', INC_R, module='incident', lst=True, resp='Incident', source=S34,
   query=[q('status', E(*INC_ST), 'Filter'), q('severity', E(*SEV), 'Filter')] + DATE_RANGE)
op('get', '/intelligence/incidents/{incidentId}', 'getIncident', 'Read incident', 'Intelligence', INC_R, module='incident', resp='Incident', source=S34)
op('patch', '/intelligence/incidents/{incidentId}', 'updateIncident', 'Change severity, status, commander, title or review date', 'Intelligence', INC_W,
   module='incident', body='IncidentUpdate', resp='Incident', source=S34,
   desc='The database allows the commander (who may be the case lead of an integrity incident) or an incident coordinator. Emits '
        '`incident.severity.changed` and `incident.closed`.')
op('post', '/intelligence/incidents/{incidentId}/actions', 'recordIncidentAction', 'Log an incident action', 'Intelligence', INC_W, module='incident',
   body='IncidentActionCreate', resp='IncidentAction', status='201', source=S34)
op('get', '/intelligence/incidents/{incidentId}/actions', 'listIncidentActions', 'Incident log', 'Intelligence', INC_R, module='incident', lst=True,
   resp='IncidentAction', source=S34)
# Live intelligence and search (M21 workstream A; specification 19 §13; migrations 0042-0044)
S21 = 'editor (M21 A, specification 19 §3.2; migrations 0042-0044)'
LIVE_R = sorted(set(TRIAGE_R + ['analyst', 'case_investigator', 'compliance_officer'] + INC_R + CASE_R))
SEARCH_R = sorted(set(LIVE_R + ['tenant_owner', 'client_admin', 'editorial_manager', 'content_creator', 'publishing_operator', 'auditor', 'compliance_officer']))
OBS_R = ['analyst', 'case_investigator', 'compliance_officer']
DRILL = ['analyst', 'case_investigator']
NARR_R = ['analyst', 'case_investigator', 'incident_coordinator', 'compliance_officer', 'auditor']
SIG_R = ['analyst', 'compliance_officer', 'auditor']
SRC_R = ['client_admin', 'tenant_owner', 'case_investigator', 'analyst', 'compliance_officer']
WATCH_R = ['analyst', 'case_investigator', 'compliance_officer', 'auditor']
FEAT_R = ['tenant_owner', 'client_admin', 'analyst', 'case_investigator', 'compliance_officer', 'auditor']
PLAN = ['incident_coordinator', 'client_admin', 'tenant_owner']
ONCALL_R = sorted(set(TRIAGE_R + PLAN + ['auditor']))
SEVS = ('info', 'low', 'medium', 'high', 'critical')
SEARCH_KINDS = ('alert', 'observation', 'incident', 'case', 'content', 'source')
op('get', '/intelligence/stream', 'streamIntelligenceChanges', 'Live changes (server-sent events)', 'Intelligence', LIVE_R, source=S21,
   query=[q('after', T('int', minimum=0), 'Resume after this event id (the last `id:` received; a reconnecting EventSource sends Last-Event-ID instead)'),
          q('kinds', T('text', example='alert,incident'), 'A comma list of alert, observation, incident, case; default every kind the caller may read')],
   errors=('400', '401', '403', '429'),
   desc='`text/event-stream`. Each event is `id: <sequence>`, `event: change`, `data: {"kind", "change", "id"}`: identifiers and a change type only, so the '
        'client re-reads what changed through the ordinary endpoints. Every event is checked against the reader\'s tenant, workspace and roles exactly as the '
        'list of its kind is, and the record is re-read under the reader\'s rights before it is sent. Changes are fanned out from the outbox relay to every API '
        'replica; a comment line keeps the connection alive, and the server ends a stream after a while (the client reconnects with `after`).')
paths['/intelligence/stream']['get']['responses']['200'] = {'description': 'An event stream', 'headers': paths['/intelligence/stream']['get']['responses']['200']['headers'],
    'content': {'text/event-stream': {'schema': {'type': 'string'}}}}
S['SearchHit'] = obj({'kind': E(*SEARCH_KINDS), 'id': T('uuid'), 'title': T('text'), 'language': NUL(T('text')), 'occurred_at': NUL(T('ts')),
    'workspace_id': T('uuid'), 'rank': T('num')}, ['kind', 'id', 'title', 'workspace_id', 'rank'],
    'Observations holding personal data, and anonymised ones, are never indexed; a hit is re-read under the caller\'s rights before it is returned.')
op('get', '/search', 'search', 'Search alerts, observations, incidents, cases, content and sources', 'Intelligence', SEARCH_R, arr=True, resp='SearchHit', source=S21,
   query=[dict(q('q', T('text', minLength=1, maxLength=200), 'Words, "a phrase", or -excluded'), required=True),
          q('kinds', T('text'), 'A comma list of kinds; default every kind the caller may read'),
          q('lang', T('lang'), 'The language of the words, for stemming; default the national environment\'s language (never an assumed one)'),
          q('limit', T('int', minimum=1, maximum=50, default=20), 'At most this many hits')] + DATE_RANGE,
   desc='PostgreSQL full-text search: the language\'s configuration where one exists, and the language-neutral one beside it. A kind the caller may not list is '
        'left out.')
S['SavedSearch'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'owner_id': T('uuid'), 'name': T('text'), 'query': T('text'), 'language': NUL(T('lang')),
    'kinds': {'type': 'array', 'items': E(*SEARCH_KINDS)}, 'alert_severity': NUL(E(*SEVS)), 'status': E('active', 'retired'), 'created_at': T('ts'),
    'updated_at': T('ts'), 'last_alert_at': NUL(T('ts'))}, ['id', 'workspace_id', 'owner_id', 'name', 'query', 'kinds', 'status'])
S['SavedSearchCreate'] = obj({'name': T('text', minLength=1, maxLength=200), 'query': T('text', minLength=1, maxLength=500), 'language': T('lang'),
    'kinds': {'type': 'array', 'items': E(*SEARCH_KINDS), 'minItems': 1, 'maxItems': 6},
    'alert_severity': E(*SEVS, description='Raise an alert (SAV-01) of this severity for each new observation it matches: analysts and case investigators only')},
    ['name', 'query'])
S['SavedSearchUpdate'] = obj({'name': T('text', minLength=1, maxLength=200), 'query': T('text', minLength=1, maxLength=500), 'language': NUL(T('lang')),
    'kinds': {'type': 'array', 'items': E(*SEARCH_KINDS), 'minItems': 1, 'maxItems': 6}, 'alert_severity': NUL(E(*SEVS)), 'status': E('retired')},
    (), 'Only its owner changes a saved search.')
op('get', '/saved-searches', 'listSavedSearches', 'The caller\'s saved searches, and the workspace\'s alerting ones', 'Intelligence', SEARCH_R, arr=True,
   resp='SavedSearch', source=S21)
op('post', '/saved-searches', 'createSavedSearch', 'Save a search', 'Intelligence', SEARCH_R, body='SavedSearchCreate', resp='SavedSearch', status='201', source=S21)
op('patch', '/saved-searches/{savedSearchId}', 'updateSavedSearch', 'Change or retire a saved search', 'Intelligence', SEARCH_R, body='SavedSearchUpdate',
   resp='SavedSearch', source=S21)
S['ObservationEntity'] = obj({'id': T('uuid'), 'entity_type': E('person', 'organisation', 'place'), 'value': T('text'), 'country_code': NUL(T('iso2')),
    'jurisdiction_code': NUL(T('text')), 'personal_data': T('bool'), 'method': E('ai', 'rules'), 'created_at': T('ts')},
    ['id', 'entity_type', 'value', 'personal_data', 'method'],
    'People are personal data: shown only to analysts and case investigators (the database\'s rule), and the read is audited.')
op('get', '/intelligence/observations/{observationId}/entities', 'listObservationEntities', 'People, organisations and places named in an observation',
   'Intelligence', OBS_R, arr=True, resp='ObservationEntity', source=S21)
S['ObservationPlace'] = obj({'country_code': T('iso2'), 'jurisdiction_code': NUL(T('text')), 'place': T('text'), 'observations': T('int')},
    ['country_code', 'place', 'observations'])
op('get', '/intelligence/observation-places', 'listObservationPlaces', 'Observations by place, for the map', 'Intelligence', OBS_R + ['auditor'], arr=True,
   resp='ObservationPlace', source=S21, query=DATE_RANGE)
S['ObservationDuplicates'] = obj({'observation_id': T('uuid'), 'fingerprinted': T('bool'), 'duplicate_of': NUL(T('uuid')), 'distance': NUL(T('int')),
    'terms': T('texts'), 'duplicates': {'type': 'array', 'items': obj({'observation_id': T('uuid'), 'source_id': T('uuid'), 'source_name': T('text'),
    'observed_at': T('ts'), 'distance': NUL(T('int'))}, ['observation_id', 'source_id'])}}, ['observation_id', 'fingerprinted', 'duplicates'],
    'Near duplicates by a 64-bit SimHash of the words (at most 3 bits apart).')
op('get', '/intelligence/observations/{observationId}/duplicates', 'getObservationDuplicates', 'Near duplicates of an observation', 'Intelligence', OBS_R,
   resp='ObservationDuplicates', source=S21)
S['ObservationTranslation'] = obj({'id': T('uuid'), 'observation_id': T('uuid'), 'target_language': T('lang'), 'status': E('requested', 'done', 'failed'),
    'text': NUL(T('text')), 'machine': T('bool', description='Always true: every translation is machine-made and marked so'), 'provider': NUL(T('text')),
    'model': NUL(T('text')), 'region': NUL(T('text')), 'failure': NUL(T('text')), 'requested_by': NUL(T('uuid')), 'requested_at': T('ts'), 'completed_at': NUL(T('ts'))},
    ['id', 'observation_id', 'target_language', 'status', 'machine'], 'The original is never changed.')
S['TranslationCreate'] = obj({'target_language': T('lang')}, ['target_language'])
op('get', '/intelligence/observations/{observationId}/translations', 'listObservationTranslations', 'Machine translations of an observation', 'Intelligence',
   OBS_R, arr=True, resp='ObservationTranslation', source=S21)
op('post', '/intelligence/observations/{observationId}/translations', 'requestObservationTranslation', 'Ask for a machine translation', 'Intelligence',
   DRILL, body='TranslationCreate', resp='ObservationTranslation', status='201', source=S21,
   desc='Off by default: 403 `intelligence.feature_off` unless machine translation is switched on for the tenant or the national environment. The worker '
        'translates through the AI provider chain in a permitted region.')
S['NarrativeCluster'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'label': T('text'), 'status': E('proposed', 'confirmed', 'rejected', 'merged'),
    'shared_terms': T('texts'), 'observation_count': T('int'), 'source_count': T('int'), 'first_seen': NUL(T('ts')), 'last_seen': NUL(T('ts')),
    'merged_into': NUL(T('uuid')), 'created_by': NUL(T('uuid')), 'reviewed_by': NUL(T('uuid')), 'reviewed_at': NUL(T('ts')), 'created_at': T('ts'),
    'updated_at': T('ts')}, ['id', 'workspace_id', 'label', 'status', 'shared_terms', 'observation_count', 'source_count'])
S['NarrativeClusterDetail'] = {'allOf': [ref('NarrativeCluster'), {'type': 'object', 'properties': {
    'explanation': T('json', description='Shared terms, the sources and the grouping rule'), 'members': {'type': 'array', 'items': T('json')},
    'changes': {'type': 'array', 'items': T('json'), 'description': 'Every change, by the worker or an analyst'}}}]}
S['NarrativeReview'] = obj({'action': E('confirm', 'rename', 'reject', 'merge', 'split'), 'label': T('text', minLength=1, maxLength=200),
    'reason': T('text', minLength=5, maxLength=2000), 'into_cluster_id': T('uuid'), 'observation_ids': {'type': 'array', 'items': T('uuid'), 'maxItems': 500}},
    ['action'], 'rename and split need a label; reject, merge and split a reason; merge names the cluster to merge into; split the observations that move.')
op('get', '/intelligence/narratives', 'listNarratives', 'Narrative clusters', 'Intelligence', NARR_R, lst=True, resp='NarrativeCluster', source=S21,
   query=[q('status', E('proposed', 'confirmed', 'rejected', 'merged'), 'Filter')])
op('get', '/intelligence/narratives/{clusterId}', 'getNarrative', 'A narrative cluster and why it was grouped', 'Intelligence', NARR_R, resp='NarrativeClusterDetail',
   source=S21)
op('post', '/intelligence/narratives/{clusterId}/review', 'reviewNarrative', 'Confirm, rename, reject, merge or split a cluster', 'Intelligence', DRILL,
   body='NarrativeReview', resp='NarrativeCluster', source=S21, desc='Recorded in the cluster\'s changes and audited. A merged cluster is final (409).')
S['CoordinationSignal'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'cluster_id': NUL(T('uuid')), 'signal_type': E('same_text', 'same_narrative'),
    'source_ids': {'type': 'array', 'items': T('uuid')}, 'observation_count': T('int'), 'window_start': T('ts'), 'window_end': T('ts'),
    'explanation': T('text'), 'status': E('open', 'reviewed', 'dismissed'), 'review_note': NUL(T('text')), 'reviewed_by': NUL(T('uuid')),
    'reviewed_at': NUL(T('ts')), 'created_at': T('ts')}, ['id', 'workspace_id', 'signal_type', 'source_ids', 'explanation', 'status'],
    'Sources publishing the same text or narrative within an hour. Off by default; only where the country\'s approved intelligence-law profile permits it; '
    'never about private individuals.')
S['SignalReview'] = obj({'status': E('reviewed', 'dismissed'), 'note': T('text', minLength=5, maxLength=2000, description='Required to dismiss')}, ['status'])
op('get', '/intelligence/coordination-signals', 'listCoordinationSignals', 'Coordinated-activity signals', 'Intelligence', SIG_R, lst=True,
   resp='CoordinationSignal', source=S21, query=[q('status', E('open', 'reviewed', 'dismissed'), 'Filter')])
op('post', '/intelligence/coordination-signals/{signalId}/review', 'reviewCoordinationSignal', 'Review or dismiss a signal', 'Intelligence', ['analyst'],
   body='SignalReview', resp='CoordinationSignal', source=S21)
S['SourceCredibility'] = obj({'source_id': T('uuid'), 'score': NUL(T('int')), 'method': NUL(E('computed', 'override')), 'reasons': {'type': 'array', 'items': T('json')},
    'reason': NUL(T('text')), 'actor_id': NUL(T('uuid')), 'scored_at': NUL(T('ts')), 'computed_score': NUL(T('int')),
    'history': {'type': 'array', 'items': T('json')}}, ['source_id', 'history'],
    'The score from 0 to 100 with its reasons; an analyst\'s override wins until cleared, and the computed history is kept.')
S['CredibilityOverride'] = obj({'score': NUL(T('int', minimum=0, maximum=100)), 'reason': T('text', minLength=5, maxLength=2000)}, ['score', 'reason'],
    'A null score clears the override.')
op('get', '/intelligence/sources/{sourceId}/credibility', 'getSourceCredibility', 'A source\'s credibility over time', 'Intelligence', SRC_R,
   resp='SourceCredibility', source=S21)
op('post', '/intelligence/sources/{sourceId}/credibility-override', 'overrideSourceCredibility', 'Override (or clear the override of) a source\'s score',
   'Intelligence', ['analyst'], body='CredibilityOverride', resp='SourceCredibility', source=S21)
S['Watchlist'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'name': T('text'), 'description': NUL(T('text')), 'alert_severity': NUL(E(*SEVS)),
    'status': E('active', 'retired'), 'created_by': NUL(T('uuid')), 'created_at': T('ts'), 'retired_by': NUL(T('uuid')), 'retired_at': NUL(T('ts')),
    'retire_reason': NUL(T('text')), 'entries': T('int'), 'hits': T('int')}, ['id', 'workspace_id', 'name', 'status'])
S['WatchlistCreate'] = obj({'name': T('text', minLength=3, maxLength=200), 'description': T('text', maxLength=2000), 'alert_severity': E(*SEVS)}, ['name'])
S['WatchlistUpdate'] = obj({'name': T('text', minLength=3, maxLength=200), 'description': NUL(T('text', maxLength=2000)), 'alert_severity': NUL(E(*SEVS)),
    'status': E('retired'), 'reason': T('text', minLength=5, maxLength=2000, description='Required to retire')})
S['WatchlistEntry'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'watchlist_id': T('uuid'), 'entry_type': E('topic', 'term', 'official_account', 'individual'),
    'value': NUL(T('text', description='Null for an individual unless the caller is a case investigator or compliance officer')), 'source_id': NUL(T('uuid')),
    'authorisation_id': NUL(T('uuid')), 'added_by': NUL(T('uuid')), 'created_at': T('ts'), 'removed_by': NUL(T('uuid')), 'removed_at': NUL(T('ts'))},
    ['id', 'watchlist_id', 'entry_type'])
S['WatchlistEntryCreate'] = obj({'entry_type': E('topic', 'term', 'official_account', 'individual'), 'value': T('text', minLength=1, maxLength=200),
    'source_id': T('uuid', description='An official account\'s source'),
    'authorisation_id': T('uuid', description='Required for, and only for, an individual: an active legal authorisation of the workspace that permits individuals')},
    ['entry_type', 'value'], 'A private individual only by a case investigator under a legal authorisation (403 otherwise).')
S['WatchlistHit'] = obj({'id': T('uuid'), 'watchlist_id': T('uuid'), 'entry_id': T('uuid'), 'entry_type': T('text'), 'observation_id': T('uuid'),
    'alert_id': NUL(T('uuid')), 'created_at': T('ts')}, ['id', 'watchlist_id', 'entry_id', 'observation_id'])
op('get', '/intelligence/watchlists', 'listWatchlists', 'Watchlists', 'Intelligence', WATCH_R, lst=True, resp='Watchlist', source=S21)
op('post', '/intelligence/watchlists', 'createWatchlist', 'Create a watchlist', 'Intelligence', DRILL, body='WatchlistCreate', resp='Watchlist', status='201', source=S21)
op('patch', '/intelligence/watchlists/{watchlistId}', 'updateWatchlist', 'Change or retire a watchlist', 'Intelligence', DRILL, body='WatchlistUpdate',
   resp='Watchlist', source=S21)
op('get', '/intelligence/watchlists/{watchlistId}/entries', 'listWatchlistEntries', 'A watchlist\'s entries', 'Intelligence', WATCH_R, arr=True,
   resp='WatchlistEntry', source=S21)
op('post', '/intelligence/watchlists/{watchlistId}/entries', 'addWatchlistEntry', 'Add a topic, term, official account or (under authorisation) individual',
   'Intelligence', DRILL, body='WatchlistEntryCreate', resp='WatchlistEntry', status='201', source=S21)
op('post', '/intelligence/watchlist-entries/{entryId}/removal', 'removeWatchlistEntry', 'Remove an entry', 'Intelligence', DRILL, resp='WatchlistEntry',
   source=S21, desc='Entries are removed, never edited; only a case investigator removes an individual.')
op('get', '/intelligence/watchlists/{watchlistId}/hits', 'listWatchlistHits', 'Observations a watchlist matched', 'Intelligence', WATCH_R, lst=True,
   resp='WatchlistHit', source=S21)
S['IntelligenceFeature'] = obj({'feature': E('coordinated_activity', 'machine_translation'), 'enabled': T('bool', description='In effect now'),
    'tenant_enabled': T('bool'), 'country_permits': NUL(T('bool')), 'environment': NUL(T('text')), 'changed_by': NUL(T('uuid')), 'changed_at': NUL(T('ts')),
    'reason': NUL(T('text'))}, ['feature', 'enabled', 'tenant_enabled'])
S['FeatureSet'] = obj({'enabled': T('bool'), 'reason': T('text', minLength=5, maxLength=1000)}, ['enabled', 'reason'])
op('get', '/intelligence/features', 'listIntelligenceFeatures', 'Coordinated-activity detection and machine translation: on or off, and why', 'Intelligence',
   FEAT_R, arr=True, resp='IntelligenceFeature', source=S21)
op('put', '/intelligence/features/{featureCode}', 'setIntelligenceFeature', 'Switch a feature on or off for the tenant', 'Intelligence', ['tenant_owner'],
   body='FeatureSet', resp='IntelligenceFeature', source=S21, errors=('400', '401', '403', '404', '429'),
   desc='Both are off by default. Coordinated-activity detection is switched on only where the country\'s approved intelligence-law profile permits it (403 '
        '`intelligence.not_permitted_in_country`); machine translation is refused where the national environment prohibits it. Audited.')
S['AlertSnooze'] = obj({'until': NUL(T('ts', description='Within 30 days; null wakes the alert')), 'reason': T('text', minLength=5, maxLength=2000)}, ['until'])
op('post', '/intelligence/alerts/{alertId}/snooze', 'snoozeAlert', 'Snooze (or wake) an alert', 'Intelligence', TRIAGE_R, body='AlertSnooze', resp='Alert',
   source=S21, desc='An open or acknowledged alert only. A snoozed alert is not escalated.')
S['AlertEscalationStep'] = obj({'id': T('uuid'), 'alert_id': T('uuid'), 'policy_id': T('uuid'), 'step_no': T('int'), 'schedule_id': T('uuid'),
    'user_id': NUL(T('uuid')), 'notified_at': T('ts')}, ['id', 'alert_id', 'policy_id', 'step_no', 'schedule_id', 'notified_at'])
op('get', '/intelligence/alerts/{alertId}/escalations', 'listAlertEscalations', 'Who was paged for an alert', 'Intelligence', TRIAGE_R + ['auditor'], arr=True,
   resp='AlertEscalationStep', source=S21)
S['OnCallSchedule'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'name': T('text'), 'time_zone': T('text', description='An IANA time zone, always stated'),
    'status': E('active', 'retired'), 'created_by': NUL(T('uuid')), 'created_at': T('ts'), 'on_call_now': NUL(T('uuid'))},
    ['id', 'workspace_id', 'name', 'time_zone', 'status'])
S['OnCallScheduleCreate'] = obj({'name': T('text', minLength=3, maxLength=200), 'time_zone': T('text', maxLength=64)}, ['name', 'time_zone'])
S['OnCallShift'] = obj({'id': T('uuid'), 'schedule_id': T('uuid'), 'user_id': T('uuid'), 'starts_at': T('ts'), 'ends_at': T('ts'), 'created_by': NUL(T('uuid')),
    'created_at': T('ts'), 'cancelled_by': NUL(T('uuid')), 'cancelled_at': NUL(T('ts'))}, ['id', 'schedule_id', 'user_id', 'starts_at', 'ends_at'])
S['OnCallShiftCreate'] = obj({'user_id': T('uuid', description='An active member of the workspace who triages alerts'), 'starts_at': T('ts'), 'ends_at': T('ts')},
    ['user_id', 'starts_at', 'ends_at'], 'At most 31 days, ending in the future.')
S['EscalationPolicy'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'name': T('text'), 'min_severity': E(*SEVS),
    'steps': {'type': 'array', 'items': obj({'after_minutes': T('int'), 'schedule_id': T('uuid')}, ['after_minutes', 'schedule_id'])},
    'status': E('active', 'retired'), 'created_by': NUL(T('uuid')), 'created_at': T('ts'), 'retired_by': NUL(T('uuid')), 'retired_at': NUL(T('ts'))},
    ['id', 'workspace_id', 'name', 'min_severity', 'steps', 'status'])
S['EscalationPolicyCreate'] = obj({'name': T('text', minLength=3, maxLength=200), 'min_severity': E(*SEVS),
    'steps': {'type': 'array', 'minItems': 1, 'maxItems': 5, 'items': obj({'after_minutes': T('int', minimum=1, maximum=10080), 'schedule_id': T('uuid')},
    ['after_minutes', 'schedule_id'])}}, ['name', 'min_severity', 'steps'],
    'Each step waits longer than the one before. One active policy per workspace; a policy is never edited, only retired.')
op('get', '/intelligence/on-call-schedules', 'listOnCallSchedules', 'On-call schedules', 'Intelligence', ONCALL_R, arr=True, resp='OnCallSchedule', source=S21)
op('post', '/intelligence/on-call-schedules', 'createOnCallSchedule', 'Create an on-call schedule', 'Intelligence', PLAN, body='OnCallScheduleCreate',
   resp='OnCallSchedule', status='201', source=S21)
op('post', '/intelligence/on-call-schedules/{scheduleId}/retirement', 'retireOnCallSchedule', 'Retire a schedule', 'Intelligence', PLAN, body='RevokeRequest',
   resp='OnCallSchedule', source=S21)
op('get', '/intelligence/on-call-schedules/{scheduleId}/shifts', 'listOnCallShifts', 'A schedule\'s shifts', 'Intelligence', ONCALL_R, arr=True,
   resp='OnCallShift', source=S21)
op('post', '/intelligence/on-call-schedules/{scheduleId}/shifts', 'addOnCallShift', 'Plan a shift', 'Intelligence', PLAN, body='OnCallShiftCreate',
   resp='OnCallShift', status='201', source=S21)
op('post', '/intelligence/on-call-shifts/{shiftId}/cancellation', 'cancelOnCallShift', 'Cancel a shift', 'Intelligence', PLAN, resp='OnCallShift', source=S21)
op('get', '/intelligence/escalation-policies', 'listEscalationPolicies', 'Escalation policies', 'Intelligence', ONCALL_R, arr=True, resp='EscalationPolicy',
   source=S21)
op('post', '/intelligence/escalation-policies', 'createEscalationPolicy', 'Create the workspace\'s escalation policy', 'Intelligence', PLAN,
   body='EscalationPolicyCreate', resp='EscalationPolicy', status='201', source=S21,
   desc='The worker pages the person on call for each step through the notifications service (`intelligence.alert.escalation_due`).')
op('post', '/intelligence/escalation-policies/{policyId}/retirement', 'retireEscalationPolicy', 'Retire a policy', 'Intelligence', PLAN, body='RevokeRequest',
   resp='EscalationPolicy', source=S21)
S['ThreatRuleDryRun'] = obj({'match_kind': E('keywords', 'pattern'), 'keywords': {'type': 'array', 'items': T('text', minLength=1, maxLength=200), 'minItems': 1,
    'maxItems': 50}, 'pattern': T('text', minLength=1, maxLength=200), 'max_credibility': T('int', minimum=1, maximum=6),
    'min_sightings': T('int', minimum=1, default=1), 'window_minutes': T('int', minimum=5, maximum=43200, default=1440),
    'days': T('int', minimum=1, maximum=30, default=30)}, ['match_kind'])
S['ThreatRuleDryRunResult'] = obj({'days': T('int'), 'observations_scanned': T('int'), 'observations_matched': T('int'), 'alerts': T('int'),
    'distinct_values': T('int'), 'capped': T('bool'), 'alert_times': {'type': 'array', 'items': T('ts')},
    'alerts_by_day': {'type': 'array', 'items': obj({'day': T('date'), 'alerts': T('int')}, ['day', 'alerts'])}},
    ['days', 'observations_scanned', 'observations_matched', 'alerts', 'alerts_by_day'])
op('post', '/intelligence/threat-rules/dry-run', 'dryRunThreatRule', 'What a rule would have raised over the last 30 days', 'Intelligence', TD_RULES,
   body='ThreatRuleDryRun', resp='ThreatRuleDryRunResult', source=S21,
   desc='Reads topic-level observations without personal data; writes nothing but the audit.')
# Compliance
CO = ['compliance_officer']
CR = ['compliance_officer', 'auditor']
op('get', '/compliance/audit-events', 'queryAuditEvents', 'Query the audit log', 'Compliance', CR, lst=True, resp='AuditEvent', ws=False,
   query=[q('action', T('text'), 'An action, e.g. content.version.approved, or a prefix ending in .*'), q('object_type', T('text'), 'Filter'),
          q('object_id', T('uuid'), 'Filter'), q('actor_id', T('uuid'), 'Filter'), q('from', T('ts'), 'Inclusive start'), q('to', T('ts'), 'Exclusive end')],
   desc='The tenant\'s own chain, in sequence order, through `compliance.read_audit_events`, which checks `audit.read`: the application role cannot read '
        'audit rows otherwise. The query is itself audited.', source=S34)
op('post', '/compliance/audit-chain/verification', 'verifyAuditChain', 'Verify the tenant audit chain', 'Compliance', CR, resp='AuditChainVerification',
   ws=False, desc='A broken chain emits `compliance.audit_chain.broken` for THYRON operations (SEV2, NFR-SE-07, ALR-05).', source=S34)
op('get', '/compliance/policy-decisions', 'listPolicyDecisions', 'Automated policy decisions', 'Compliance', CR, lst=True, resp='PolicyDecision',
   ws=False, source=S34, query=[q('decision', E('allow', 'block', 'escalate'), 'Filter')])
op('post', '/compliance/cases', 'openComplianceCase', 'Open compliance case', 'Compliance', CO, body='ComplianceCaseCreate', resp='ComplianceCase', status='201',
   ws=False, source=S34, desc='Emits `compliance.case.opened`.')
op('get', '/compliance/cases', 'listComplianceCases', 'List compliance cases', 'Compliance', CR, lst=True, resp='ComplianceCase', ws=False, source=S34,
   query=[q('status', E(*CC_ST), 'Filter'), q('case_type', E(*CC_TYPES), 'Filter')])
op('get', '/compliance/cases/{complianceCaseId}', 'getComplianceCase', 'Read compliance case', 'Compliance', CR, resp='ComplianceCase', ws=False, source=S34)
op('patch', '/compliance/cases/{complianceCaseId}', 'updateComplianceCase', 'Update or close compliance case', 'Compliance', CO, body='ComplianceCaseUpdate',
   resp='ComplianceCase', ws=False, source=S34, desc='Emits `compliance.case.closed` on closure.')
op('post', '/compliance/data-subject-requests', 'receiveDataSubjectRequest', 'Log a data subject request', 'Compliance', CO, body='DataSubjectRequestCreate',
   resp='DataSubjectRequest', status='201', ws=False, source=S34, desc='Emits `compliance.dsr.received`.')
op('get', '/compliance/data-subject-requests', 'listDataSubjectRequests', 'List data subject requests', 'Compliance', CR, lst=True,
   resp='DataSubjectRequest', ws=False, source=S34, query=[q('status', E(*DSR_ST), 'Filter'), q('overdue', T('bool'), 'Past due and still open')])
op('get', '/compliance/data-subject-requests/{requestId}', 'getDataSubjectRequest', 'Read a data subject request', 'Compliance', CR, resp='DataSubjectRequest',
   ws=False, source=S34)
op('patch', '/compliance/data-subject-requests/{requestId}', 'updateDataSubjectRequest', 'Verify, work on, extend, complete or refuse a request', 'Compliance', CO,
   body='DataSubjectRequestUpdate', resp='DataSubjectRequest', ws=False, source=S34)
op('post', '/compliance/legal-holds', 'placeLegalHold', 'Place legal hold', 'Compliance', CO, body='LegalHoldCreate', resp='LegalHold', status='201', ws=False,
   source=S34, desc='Emits `compliance.legal_hold.placed`.')
op('get', '/compliance/legal-holds', 'listLegalHolds', 'List legal holds', 'Compliance', CR, lst=True, resp='LegalHold', ws=False, source=S34,
   query=[q('active', T('bool'), 'Not released')])
op('post', '/compliance/legal-holds/{holdId}/release', 'releaseLegalHold', 'Release legal hold', 'Compliance', CO, body='RevokeRequest', resp='LegalHold',
   ws=False, source=S34, desc='Final. Emits `compliance.legal_hold.released`.')
op('post', '/compliance/retention-policies', 'approveRetentionPolicy', 'Approve a retention policy', 'Compliance', CO, body='RetentionPolicyCreate',
   resp='RetentionPolicy', status='201', ws=False, source=S34)
op('get', '/compliance/retention-policies', 'listRetentionPolicies', 'List retention policies', 'Compliance', CR, lst=True, resp='RetentionPolicy', ws=False,
   source=S34, query=[q('data_class', E(*DATA_CLASSES), 'Filter')])
DE = 'editor (M10; E section 17; C-010)'
op('post', '/compliance/data-exports', 'requestDataExport', 'Request a full data export', 'Compliance', ['tenant_owner'], body='DataExportCreate', resp='DataExport',
   status='202', idem=True, ws=False, source=DE,
   desc='Portability at any time, or on termination with the open exit case (NFR-PO-01..03). One export at a time (`409 compliance.export_in_progress`); due within 30 days. '
        'The export worker reads every table holding the customer\'s data, across all workspaces, from one snapshot, leaves credential material out and delivers '
        'JSON Lines files and the evidence originals with a hashed manifest. Emits `compliance.data_export.requested`, then `compliance.data_export.delivered` or '
        '`compliance.data_export.failed`.')
op('get', '/compliance/data-exports', 'listDataExports', 'List data exports', 'Compliance', ['tenant_owner', 'compliance_officer'], lst=True, resp='DataExport',
   ws=False, source=DE)
op('get', '/compliance/data-exports/{exportId}', 'getDataExport', 'Data export status and manifest', 'Compliance', ['tenant_owner', 'compliance_officer'],
   resp='DataExport', ws=False, source=DE)
op('get', '/compliance/data-exports/{exportId}/file', 'getDataExportFile', 'Download one file of a delivered export', 'Compliance', ['tenant_owner'],
   resp='DataExportFile', ws=False, source=DE, errors=('400', '401', '403', '404', '409', '413', '429'),
   query=[dict(q('name', T('text', pattern=r'^(tables/[a-z_]+\.[a-z][a-z0-9_]*\.jsonl|files/evidence/[0-9a-f-]{36})$'), 'A file named in the manifest'), required=True)],
   desc='Re-read from the write-once store and checked against the manifest\'s hash (`409 compliance.export_integrity_failure` if it no longer matches). Audited.')
op('post', '/compliance/data-exports/{exportId}/confirmation', 'confirmDataExport', 'Confirm receipt of a delivered export', 'Compliance', ['tenant_owner'],
   resp='DataExport', ws=False, source=DE,
   desc='Once. After an exit, starts the 30-day deletion period (NFR-PO-04). Emits `compliance.data_export.confirmed`.')


TD = 'editor (M14; NFR-PO-04; spec 22 §9; ADR-0035)'
op('post', '/global/tenants/{tenantId}/deletion', 'scheduleTenantDeletion', 'Schedule the deletion of a terminated customer\'s data', 'Global',
   ['platform_super_admin'], body='TenantDeletionSchedule', resp='TenantDeletion', status='201', ws=False, staff=True, source=TD,
   desc='Once per customer (`409 compliance.deletion_scheduled`), for a terminated customer (`409 compliance.tenant_not_terminated`) whose exit export was '
        'confirmed (`409 compliance.export_not_confirmed`). Refused while a legal hold is in force (`409 compliance.legal_hold_in_force`, naming the holds). '
        'The deletion worker executes it in bounded batches. Emits `compliance.tenant_deletion.scheduled`.')
op('get', '/global/tenant-deletions', 'listTenantDeletions', 'List deletions after exit', 'Global', ['platform_super_admin', 'platform_operator'], lst=True,
   resp='TenantDeletion', ws=False, staff=True, source=TD, query=[q('status', E(*DEL_STATUS), 'Filter')])
op('get', '/global/tenant-deletions/{deletionId}', 'getTenantDeletion', 'A deletion with its tables and stored objects', 'Global',
   ['platform_super_admin', 'platform_operator'], resp='TenantDeletion', ws=False, staff=True, source=TD,
   desc='Table names, row counts, object hashes and dates; never customer content.')
op('post', '/global/tenant-deletions/{deletionId}/key-destruction', 'recordKeyDestruction', 'Record the cryptographic-erasure step', 'Global',
   ['platform_super_admin'], body='KeyDestruction', resp='TenantDeletion', ws=False, staff=True, source=TD,
   desc='After execution and before the certificate (`409 compliance.deletion_not_executed`). Emits `compliance.tenant_deletion.key_destruction_recorded`.')
op('post', '/global/tenant-deletions/{deletionId}/certificate', 'issueDeletionCertificate', 'Issue the deletion certificate', 'Global',
   ['platform_super_admin'], resp='DeletionCertificate', status='201', ws=False, staff=True, source=TD,
   desc='Built from what the database recorded and checked by it again (`422 compliance.certificate_invalid`); needs the key step '
        '(`409 compliance.key_step_required`). Final: the deletion is completed and never changes. Emits `compliance.tenant_deletion.completed`.')
op('get', '/global/tenant-deletions/{deletionId}/certificate', 'getDeletionCertificate', 'The deletion certificate', 'Global',
   ['platform_super_admin', 'platform_operator'], resp='DeletionCertificate', ws=False, staff=True, source=TD)
op('get', '/compliance/deletion-certificates', 'listMyDeletionCertificates', 'Deletion certificates of customers you owned', 'Compliance', ['signed_in'],
   resp='DeletionCertificate', lst=True, ws=False, source=TD, errors=('401', '429'),
   desc='For the people who owned the customer when its deletion started (matched by their sign-in subject, kept as a hash when their records were '
        'anonymised), for as long as the customer\'s tombstone remains. Nobody else sees them. A person has at most a few: one page.')

# ---------------------------------------------------------------- cases and evidence (M21 B; migrations 0045-0047)
S21B = 'editor (M21 B: cases and evidence; migrations 0045-0047)'
TPL_KEEP = ['case_investigator', 'client_admin', 'tenant_owner']
TPL_READ = CASE_R + ['client_admin', 'tenant_owner']
S['CaseTemplateItem'] = obj({'id': RO(T('uuid')), 'position': RO(T('int')), 'item_key': T('text', pattern='^[a-z][a-z0-9_]{1,60}$'), 'label': T('text', minLength=3, maxLength=500),
    'guidance': NUL(T('text', maxLength=2000)), 'required': T('bool', default=True)}, ['item_key', 'label', 'required'])
S['CaseTemplateItemCreate'] = obj({'item_key': T('text', pattern='^[a-z][a-z0-9_]{1,60}$'), 'label': T('text', minLength=3, maxLength=500),
    'guidance': T('text', maxLength=2000), 'required': T('bool', default=True)}, ['item_key', 'label'])
S['CaseTemplateCreate'] = obj({'workspace_id': T('uuid'), 'case_type': E(*CASE_TYPES), 'name': T('text', minLength=3, maxLength=200), 'description': T('text', maxLength=2000),
    'supersedes': T('uuid', description='An active template this draft replaces when activated: the name is kept and the version numbered by the database'),
    'items': {'type': 'array', 'items': ref('CaseTemplateItemCreate'), 'minItems': 1, 'maxItems': 200}}, ['workspace_id', 'case_type', 'name', 'items'],
    'Created as a draft; its items change only while it is a draft. A case investigator or a workspace administrator.')
S['CaseTemplate'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'case_type': E(*CASE_TYPES), 'name': T('text'), 'description': NUL(T('text')), 'version': T('int'),
    'supersedes': NUL(T('uuid')), 'status': E('draft', 'active', 'retired'), 'created_by': T('uuid'), 'created_at': T('ts'), 'activated_by': NUL(T('uuid')),
    'activated_at': NUL(T('ts')), 'retired_at': NUL(T('ts')), 'item_count': T('int'), 'items': {'type': 'array', 'items': ref('CaseTemplateItem')}},
    ['id', 'workspace_id', 'case_type', 'name', 'version', 'status'])
S['CaseTemplateStatus'] = obj({'status': E('active', 'retired')}, ['status'], 'Activating retires the version it supersedes; an active template never changes.')
S['ChecklistItem'] = obj({'id': T('uuid'), 'case_id': T('uuid'), 'template_id': NUL(T('uuid')), 'template_version': NUL(T('int')), 'position': T('int'),
    'item_key': T('text'), 'label': T('text'), 'guidance': NUL(T('text')), 'required': T('bool'), 'status': E('open', 'done', 'not_applicable'), 'note': NUL(T('text')),
    'completed_by': NUL(T('uuid')), 'completed_at': NUL(T('ts')), 'added_by': NUL(T('uuid')), 'created_at': T('ts'), 'updated_at': T('ts')},
    ['id', 'case_id', 'item_key', 'label', 'required', 'status'])
S['ChecklistItemCreate'] = obj({'item_key': T('text', pattern='^[a-z][a-z0-9_]{1,60}$'), 'label': T('text', minLength=3, maxLength=500), 'guidance': T('text', maxLength=2000),
    'required': T('bool', default=False)}, ['item_key', 'label'], 'An item added to one case by a contributor; it comes after the template\'s.')
S['ChecklistItemChange'] = obj({'status': E('open', 'done', 'not_applicable'), 'note': T('text', minLength=1, maxLength=2000,
    description='Required to mark not applicable or to reopen')}, ['status'],
    'Contributors to an open case. The database records who and when, and keeps every change in the item\'s history. A case is closed only once no required item is open '
    '(409 `intelligence.checklist_incomplete`).')
S['ChecklistHistoryEntry'] = obj({'id': T('text'), 'from_status': NUL(T('text')), 'to_status': T('text'), 'note': NUL(T('text')), 'actor_id': NUL(T('uuid')), 'occurred_at': T('ts')},
    ['id', 'to_status', 'occurred_at'])
S['CaseNoteAttachment'] = obj({'id': T('uuid'), 'file_name': T('text'), 'media_type': T('text'), 'sha256': T('sha'), 'size_bytes': T('int')}, ['id', 'file_name', 'media_type', 'sha256'])
S['CaseNoteCreate'] = obj({'body': T('text', minLength=1, maxLength=20000), 'parent_id': T('uuid', description='Reply to a note (threads are one level deep)'),
    'mentions': {'type': 'array', 'items': T('uuid'), 'maxItems': 20, 'description': 'People with access to the case; each is notified (never oneself)'},
    'attachments': {'type': 'array', 'maxItems': 10, 'items': obj({'upload_ref': T('text'), 'file_name': T('text', minLength=1, maxLength=255)}, ['upload_ref', 'file_name'])},
    'ai_task_id': T('uuid', description='Accepting an AI suggestion into the case: an approved case task of this case')}, ['body'],
    'The author is the caller, a contributor to the open case. A note\'s text never changes; it can be retracted with a reason. '
    'Mentions emit `intelligence.case_note.mentioned` (identifiers only).')
S['CaseNote'] = obj({'id': T('uuid'), 'case_id': T('uuid'), 'parent_id': NUL(T('uuid')), 'body': T('text'), 'author_id': T('uuid'), 'ai_task_id': NUL(T('uuid')),
    'created_at': T('ts'), 'retracted_by': NUL(T('uuid')), 'retracted_at': NUL(T('ts')), 'retract_reason': NUL(T('text')),
    'mentions': {'type': 'array', 'items': T('uuid')}, 'attachments': {'type': 'array', 'items': ref('CaseNoteAttachment')}}, ['id', 'case_id', 'body', 'author_id', 'created_at'])
S['NoteUpload'] = obj({'upload_ref': T('text'), 'sha256': T('sha'), 'size_bytes': T('int'), 'media_type': T('text', description='Sniffed from the bytes')},
    ['upload_ref', 'sha256', 'size_bytes', 'media_type'])
S['CaseTaskCreate'] = obj({'title': T('text', minLength=3, maxLength=300), 'description': T('text', maxLength=4000),
    'assignee_id': T('uuid', description='Someone with access to the case; notified (`intelligence.case_task.assigned`)'), 'due_on': T('date'),
    'priority': E('low', 'normal', 'high', default='normal')}, ['title'])
S['CaseTaskChange'] = obj({'title': T('text', minLength=3, maxLength=300), 'description': NUL(T('text', maxLength=4000)), 'assignee_id': NUL(T('uuid')),
    'due_on': NUL(T('date')), 'priority': E('low', 'normal', 'high'), 'status': E('open', 'in_progress', 'done', 'cancelled'),
    'reason': T('text', minLength=5, maxLength=2000, description='Required to cancel or reopen')}, (),
    'A contributor changes anything; the assignee may change the status of their own task. A finished task is reopened before it is edited. Every change is in the history.')
S['CaseTask'] = obj({'id': T('uuid'), 'case_id': T('uuid'), 'title': T('text'), 'description': NUL(T('text')), 'assignee_id': NUL(T('uuid')), 'due_on': NUL(T('date')),
    'priority': E('low', 'normal', 'high'), 'status': E('open', 'in_progress', 'done', 'cancelled'), 'status_reason': NUL(T('text')), 'created_by': T('uuid'),
    'created_at': T('ts'), 'completed_by': NUL(T('uuid')), 'completed_at': NUL(T('ts')), 'updated_at': T('ts'), 'case_number': T('text')},
    ['id', 'case_id', 'title', 'priority', 'status', 'created_by'])
S['CaseTaskHistoryEntry'] = obj({'id': T('text'), 'change': E('created', 'assigned', 'due_changed', 'status_changed', 'edited'), 'from_value': NUL(T('text')),
    'to_value': NUL(T('text')), 'reason': NUL(T('text')), 'actor_id': NUL(T('uuid')), 'occurred_at': T('ts')}, ['id', 'change', 'occurred_at'])
TECH = ('competing_hypotheses', 'key_assumptions')
S['CaseAnalysisCreate'] = obj({'technique': E(*TECH), 'title': T('text', minLength=3, maxLength=300),
    'content': T('json', description='Optional first version; the shape of the technique (see CaseAnalysisVersionCreate)')}, ['technique', 'title'])
S['CaseAnalysisVersionCreate'] = obj({'content': T('json', description='competing_hypotheses: {question, hypotheses[{id, text}] (2-12), evidence[{id, text, record?, credibility, '
    'relevance}] (at most 100), matrix{evidence id: {hypothesis id: very_consistent|consistent|neutral|inconsistent|very_inconsistent}}, conclusion?}. key_assumptions: {judgement, assumptions[{id, text, '
    'status: solid|caveated|unsupported, rationale, indicators}] (1-50)}'), 'note': T('text', maxLength=2000)}, ['content'],
    'The database numbers and hashes each version; the server computes the scores (ACH: weighted inconsistency, ranking, non-diagnostic evidence) the same way every time.')
S['CaseAnalysisVersion'] = obj({'id': T('uuid'), 'analysis_id': T('uuid'), 'version': T('int'), 'content': T('json'), 'content_sha256': T('sha'), 'computed': T('json'),
    'note': NUL(T('text')), 'created_by': T('uuid'), 'created_at': T('ts')}, ['id', 'analysis_id', 'version', 'content', 'content_sha256', 'computed'])
S['CaseAnalysis'] = obj({'id': T('uuid'), 'case_id': T('uuid'), 'technique': E(*TECH), 'title': T('text'), 'current_version': T('int'), 'status': E('draft', 'final'),
    'created_by': T('uuid'), 'created_at': T('ts'), 'finalised_by': NUL(T('uuid')), 'finalised_at': NUL(T('ts')), 'updated_at': T('ts'),
    'versions': {'type': 'array', 'items': ref('CaseAnalysisVersion')}}, ['id', 'case_id', 'technique', 'title', 'current_version', 'status'])
WARC_REC = obj({'id': T('text'), 'type': T('text'), 'targetUri': NUL(T('text')), 'date': T('text'), 'contentType': NUL(T('text')), 'length': T('int'),
    'blockDigest': NUL(T('text')), 'httpStatus': NUL(T('int')), 'httpContentType': NUL(T('text'))}, ['id', 'type', 'length'])
S['EvidenceView'] = obj({'evidence_id': T('uuid'), 'view_kind': E('image', 'video', 'audio', 'pdf', 'text', 'web_capture', 'download'), 'media_type': NUL(T('text')),
    'sha256': T('sha'), 'size_bytes': T('int'), 'file_name': T('text'), 'derived_from': NUL(T('uuid')), 'derivation': NUL(T('text')), 'derivation_detail': NUL(T('json')),
    'derived_copies': {'type': 'array', 'items': obj({'id': T('uuid'), 'evidence_number': T('text'), 'derivation': T('text'), 'created_at': T('ts')}, ['id'])},
    'warc_records': NUL({'type': 'array', 'items': WARC_REC, 'description': 'A web capture\'s records: headers only, never rendered'}),
    'warc_digest_failures': {'type': 'array', 'items': T('text')}}, ['evidence_id', 'view_kind', 'sha256', 'size_bytes'],
    'How the viewer shows the item. Listing a web capture\'s records is recorded in custody (`accessed`).')
S['RedactionCreate'] = obj({'evidence_number': T('text', minLength=1, maxLength=100), 'description': T('text', minLength=3, maxLength=2000),
    'reason': T('text', minLength=5, maxLength=2000), 'redaction': {'oneOf': [
        obj({'kind': E('text'), 'spans': {'type': 'array', 'minItems': 1, 'maxItems': 500, 'items': obj({'start': T('int', minimum=0), 'end': T('int', minimum=1),
            'reason': T('text', minLength=3, maxLength=300)}, ['start', 'end', 'reason'])}}, ['kind', 'spans'], 'Character offsets of plain text'),
        obj({'kind': E('image'), 'regions': {'type': 'array', 'minItems': 1, 'maxItems': 200, 'items': obj({'x': T('int', minimum=0), 'y': T('int', minimum=0),
            'width': T('int', minimum=1), 'height': T('int', minimum=1), 'reason': T('text', minLength=3, maxLength=300)}, ['x', 'y', 'width', 'height', 'reason'])}},
            ['kind', 'regions'], 'Pixel rectangles of a PNG image')]}},
    ['evidence_number', 'description', 'reason', 'redaction'],
    'Plain text and PNG images only (422 `evidence.redaction_unsupported` otherwise).')
S['WebCaptureCreate'] = obj({'url': T('text', maxLength=2000, description='A public https page of an approved public source whose terms permit automated collection'),
    'reason': T('text', minLength=5, maxLength=2000)}, ['url', 'reason'])
S['WebCapture'] = obj({'id': T('uuid'), 'case_id': T('uuid'), 'url': T('text'), 'reason': T('text'), 'public_source_id': T('uuid'), 'legal_rule': T('json'),
    'status': E('queued', 'capturing', 'captured', 'refused', 'failed'), 'attempts': T('int'), 'reason_code': NUL(T('text')), 'detail': NUL(T('text')),
    'http_status': NUL(T('int')), 'final_url': NUL(T('text')), 'captured_at': NUL(T('ts')), 'warc_evidence_id': NUL(T('uuid')), 'screenshot_evidence_id': NUL(T('uuid')),
    'requested_by': T('uuid'), 'created_at': T('ts'), 'finished_at': NUL(T('ts'))}, ['id', 'case_id', 'url', 'status'])
S['WebCapturePolicy'] = obj({'permitted': T('bool', description='The country\'s approved evidence legal pack permits forensic web capture'), 'rule': NUL(T('json')),
    'worker_enabled': T('bool', description='Whether this deployment runs the capture worker (WEB_CAPTURE_ENABLED)')}, ['permitted', 'worker_enabled'])
S['FeedLicenceCreate'] = obj({'licensor': T('text', minLength=2, maxLength=200), 'licence_reference': T('text', minLength=3, maxLength=300),
    'licence_terms': T('text', minLength=5, maxLength=4000), 'permitted_uses': {'type': 'array', 'items': E('monitoring', 'case_evidence', 'briefing', 'redistribution'),
    'minItems': 1, 'maxItems': 4}, 'valid_from': T('date'), 'valid_until': T('date'), 'document_ref': T('text', minLength=3, maxLength=1000)},
    ['licensor', 'licence_reference', 'licence_terms', 'permitted_uses', 'valid_from'])
S['FeedLicence'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'source_id': T('uuid'), 'licensor': T('text'), 'licence_reference': T('text'), 'licence_terms': T('text'),
    'permitted_uses': T('texts'), 'valid_from': T('date'), 'valid_until': NUL(T('date')), 'document_ref': NUL(T('text')), 'status': E('active', 'expired', 'revoked'),
    'recorded_by': T('uuid'), 'recorded_at': T('ts'), 'revoked_by': NUL(T('uuid')), 'revoked_at': NUL(T('ts')), 'revoke_reason': NUL(T('text'))},
    ['id', 'source_id', 'licensor', 'licence_reference', 'permitted_uses', 'valid_from', 'status'], 'Never edited: revoked or expired, then recorded anew.')
CWH_EVENTS = ('intelligence.case.opened', 'intelligence.case.status_changed', 'intelligence.finding.released', 'intelligence.finding.withdrawn',
              'intelligence.evidence.registered', 'intelligence.evidence.integrity_failed', 'intelligence.case.exported', 'intelligence.web_capture.finished')
S['CaseWebhookEndpointCreate'] = obj({'workspace_id': T('uuid'), 'name': T('text', minLength=3, maxLength=200), 'system_kind': E('siem', 'case_management', 'other'),
    'url': T('text', maxLength=2000, description='https, a public host, no credentials'), 'event_types': {'type': 'array', 'items': E(*CWH_EVENTS), 'minItems': 1, 'maxItems': 10}},
    ['workspace_id', 'name', 'system_kind', 'url', 'event_types'])
S['CaseWebhookEndpoint'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'name': T('text'), 'system_kind': E('siem', 'case_management', 'other'), 'url': T('text'),
    'event_types': T('texts'), 'status': E('active', 'paused', 'retired'), 'status_reason': NUL(T('text')), 'created_by': T('uuid'), 'created_at': T('ts'), 'updated_at': T('ts'),
    'signing_secret': T('text', description='Returned once, when the endpoint is created: whsec_ and 32 random bytes in base64'), 'signing': T('json')},
    ['id', 'workspace_id', 'name', 'system_kind', 'url', 'event_types', 'status'],
    'Deliveries are signed with the Standard Webhooks scheme: headers webhook-id, webhook-timestamp and webhook-signature (v1, HMAC-SHA256 of '
    '"<id>.<timestamp>.<body>"). Payloads carry identifiers, codes and hashes, never case content.')
S['CaseWebhookEndpointChange'] = obj({'name': T('text', minLength=3, maxLength=200), 'event_types': {'type': 'array', 'items': E(*CWH_EVENTS), 'minItems': 1, 'maxItems': 10},
    'status': E('active', 'paused', 'retired'), 'reason': T('text', minLength=5, maxLength=2000)}, (), 'Retiring destroys the signing secret.')
S['CaseWebhookDelivery'] = obj({'id': T('uuid'), 'endpoint_id': T('uuid'), 'event_id': T('uuid'), 'event_type': T('text'), 'status': E('pending', 'delivered', 'given_up'),
    'attempts': T('int'), 'next_attempt_at': T('ts'), 'last_status_code': NUL(T('int')), 'last_error': NUL(T('text')), 'delivered_at': NUL(T('ts')), 'created_at': T('ts')},
    ['id', 'endpoint_id', 'event_id', 'event_type', 'status', 'attempts'])
S['BriefingNoteCreate'] = obj({'title': T('text', minLength=3, maxLength=300), 'finding_ids': {'type': 'array', 'items': T('uuid'), 'minItems': 1, 'maxItems': 50,
    'description': 'Released findings of the case'}, 'body': T('text', minLength=10, maxLength=60000), 'language': T('lang'),
    'ai_task_id': T('uuid', description='The approved briefing_note AI task the text was accepted from')}, ['title', 'finding_ids', 'body', 'language'])
S['BriefingNote'] = obj({'id': T('uuid'), 'case_id': T('uuid'), 'title': T('text'), 'finding_ids': {'type': 'array', 'items': T('uuid')}, 'body': T('text'),
    'body_sha256': T('sha'), 'language': T('lang'), 'ai_task_id': NUL(T('uuid')), 'status': E('draft', 'submitted', 'withdrawn'), 'asset_id': NUL(T('uuid')),
    'version_id': NUL(T('uuid')), 'review_request_id': NUL(T('uuid')), 'created_by': T('uuid'), 'created_at': T('ts'), 'submitted_by': NUL(T('uuid')),
    'submitted_at': NUL(T('ts')), 'withdrawn_by': NUL(T('uuid')), 'withdrawn_at': NUL(T('ts')), 'withdraw_reason': NUL(T('text')),
    'editorial_status': NUL(T('text', description='The status of the report item in editorial review'))}, ['id', 'case_id', 'title', 'finding_ids', 'body', 'status'])
S['BriefingNoteSubmission'] = obj({'responsible_organisation_id': T('uuid'), 'note': T('text', maxLength=2000)}, ['responsible_organisation_id'],
    'Makes the note a `report` content item in the case\'s workspace and asks for editorial review: nothing leaves the case without editorial approval.')
S['AuthorisationCalendarEntry'] = obj({**S['LegalAuthorisation']['properties'], 'days_remaining': T('int', description='Days from today to valid_until (negative once past)'),
    'reminder_threshold': NUL(T('int', description='The smallest reminder threshold (days) already sent for this end date'))},
    S['LegalAuthorisation']['required'] + ['days_remaining'])

op('get', '/intelligence/legal-authorisations/calendar', 'getAuthorisationCalendar', 'Authorisations ending in a month (expiry calendar)', 'Intelligence',
   ['authorisation_officer', 'compliance_officer', 'auditor', 'case_investigator'], resp='AuthorisationCalendarEntry', arr=True, source=S21B,
   query=[dict(q('month', T('text', pattern='^\\d{4}-(0[1-9]|1[0-2])$'), 'YYYY-MM'), required=True)],
   desc='With each authorisation\'s renewal, if one is recorded, and the last reminder threshold sent. Dates only; no time zone is assumed.')
op('post', '/intelligence/case-templates', 'createCaseTemplate', 'Draft a case template with its checklist', 'Intelligence', TPL_KEEP, body='CaseTemplateCreate',
   resp='CaseTemplate', status='201', source=S21B)
op('get', '/intelligence/case-templates', 'listCaseTemplates', 'List case templates', 'Intelligence', TPL_READ, resp='CaseTemplate', arr=True, source=S21B,
   query=[q('case_type', E(*CASE_TYPES), 'Filter'), q('status', E('draft', 'active', 'retired'), 'Filter')])
op('get', '/intelligence/case-templates/{templateId}', 'getCaseTemplate', 'Read a case template with its items', 'Intelligence', TPL_READ, resp='CaseTemplate', source=S21B)
op('post', '/intelligence/case-templates/{templateId}/status', 'setCaseTemplateStatus', 'Activate or retire a case template', 'Intelligence', TPL_KEEP,
   body='CaseTemplateStatus', resp='CaseTemplate', source=S21B)
op('get', '/intelligence/cases/{caseId}/checklist', 'listCaseChecklist', 'A case\'s checklist', 'Intelligence', CASE_R + ['auditor'], resp='ChecklistItem', arr=True, source=S21B)
op('post', '/intelligence/cases/{caseId}/checklist', 'addCaseChecklistItem', 'Add a checklist item to one case', 'Intelligence', CASE_R, body='ChecklistItemCreate',
   resp='ChecklistItem', status='201', source=S21B)
op('patch', '/intelligence/checklist-items/{itemId}', 'changeChecklistItem', 'Complete, mark not applicable or reopen a checklist item', 'Intelligence', CASE_R,
   body='ChecklistItemChange', resp='ChecklistItem', source=S21B)
op('get', '/intelligence/checklist-items/{itemId}/history', 'listChecklistItemHistory', 'A checklist item\'s history', 'Intelligence', CASE_R + ['auditor'],
   resp='ChecklistHistoryEntry', arr=True, source=S21B)
op('get', '/intelligence/cases/{caseId}/notes', 'listCaseNotes', 'A case\'s analyst notes, by thread', 'Intelligence', CASE_R + ['auditor'], resp='CaseNote', arr=True, source=S21B)
op('post', '/intelligence/cases/{caseId}/notes', 'createCaseNote', 'Write a note (mentions, a reply, attachments)', 'Intelligence', CASE_R, body='CaseNoteCreate',
   resp='CaseNote', status='201', source=S21B)
op('post', '/intelligence/cases/{caseId}/note-uploads', 'uploadNoteAttachment', 'Store a note attachment write-once', 'Intelligence', CASE_R, resp='NoteUpload',
   status='201', source=S21B, errors=('400', '401', '403', '404', '413', '415', '429'), desc='The body is the file\'s bytes (`application/octet-stream`).')
paths['/intelligence/cases/{caseId}/note-uploads']['post']['requestBody'] = {
    'required': True, 'content': {'application/octet-stream': {'schema': {'type': 'string', 'format': 'binary'}}}}
op('post', '/intelligence/case-notes/{noteId}/retraction', 'retractCaseNote', 'Retract a note (its author or a case manager)', 'Intelligence', CASE_R, body='Revocation',
   resp='CaseNote', source=S21B)
op('get', '/intelligence/note-attachments/{attachmentId}/content', 'getNoteAttachment', 'A note attachment\'s bytes', 'Intelligence', CASE_R + ['auditor'], source=S21B,
   query=[q('download', E('true', 'false'), 'Offer as a download')],
   desc='Served like evidence: a viewable type inline, anything else as an `application/octet-stream` attachment, with nosniff and a sandboxing CSP.')
op('get', '/intelligence/cases/{caseId}/tasks', 'listCaseTasks', 'A case\'s tasks', 'Intelligence', CASE_R + ['auditor'], resp='CaseTask', arr=True, source=S21B)
op('post', '/intelligence/cases/{caseId}/tasks', 'createCaseTask', 'Create a task, with an assignee and a due date', 'Intelligence', CASE_R, body='CaseTaskCreate',
   resp='CaseTask', status='201', source=S21B)
op('get', '/intelligence/case-tasks', 'listMyCaseTasks', 'Open tasks across the caller\'s cases', 'Intelligence', CASE_R, resp='CaseTask', arr=True, source=S21B,
   query=[q('assignee', E('me', 'any'), 'Only those assigned to the caller (default) or any open task the caller may see')])
op('patch', '/intelligence/case-tasks/{taskId}', 'changeCaseTask', 'Change, reassign, complete or cancel a task', 'Intelligence', CASE_R, body='CaseTaskChange',
   resp='CaseTask', source=S21B)
op('get', '/intelligence/case-tasks/{taskId}/history', 'listCaseTaskHistory', 'A task\'s history', 'Intelligence', CASE_R + ['auditor'], resp='CaseTaskHistoryEntry',
   arr=True, source=S21B)
op('get', '/intelligence/cases/{caseId}/analyses', 'listCaseAnalyses', 'A case\'s structured analyses', 'Intelligence', CASE_R + ['auditor'], resp='CaseAnalysis', arr=True,
   source=S21B)
op('post', '/intelligence/cases/{caseId}/analyses', 'createCaseAnalysis', 'Start a structured analysis (competing hypotheses, key assumptions)', 'Intelligence', CASE_R,
   body='CaseAnalysisCreate', resp='CaseAnalysis', status='201', source=S21B)
op('get', '/intelligence/case-analyses/{analysisId}', 'getCaseAnalysis', 'Read an analysis with its versions', 'Intelligence', CASE_R + ['auditor'], resp='CaseAnalysis',
   source=S21B)
op('post', '/intelligence/case-analyses/{analysisId}/versions', 'saveCaseAnalysisVersion', 'Save the next version of an analysis', 'Intelligence', CASE_R,
   body='CaseAnalysisVersionCreate', resp='CaseAnalysis', status='201', source=S21B)
op('post', '/intelligence/case-analyses/{analysisId}/finalisation', 'finaliseCaseAnalysis', 'Make an analysis final', 'Intelligence', CASE_R, resp='CaseAnalysis', source=S21B)
op('get', '/intelligence/evidence/{evidenceId}/view', 'getEvidenceView', 'How the viewer shows an item', 'Intelligence', CASE_R + ['auditor'], module='evidence',
   resp='EvidenceView', source=S21B)
op('get', '/intelligence/evidence/{evidenceId}/content', 'getEvidenceContent', 'An evidence item\'s bytes (viewer or download)', 'Intelligence', CASE_R + ['auditor'],
   module='evidence', source=S21B, query=[q('download', E('true', 'false'), 'Offer as a download')], errors=('400', '401', '403', '404', '422', '429'),
   desc='The hash is checked first (422 `evidence.integrity_failure` and an incident otherwise); the access is recorded in custody. Images, audio, video, PDF and '
        'plain text are served inline with their sniffed type; anything else, HTML and SVG included, only as an `application/octet-stream` attachment. Always with '
        '`X-Content-Type-Options: nosniff`, a sandboxing Content-Security-Policy and `Cache-Control: no-store`.')
op('post', '/intelligence/evidence/{evidenceId}/redactions', 'redactEvidence', 'Make a redacted copy for disclosure', 'Intelligence', CUST, module='evidence',
   body='RedactionCreate', resp='EvidenceItem', status='201', source=S21B,
   desc='A new evidence item derived from the original, with its own hash and custody. The original never changes; its custody records `redacted`. '
        'Emits `intelligence.evidence.registered`.')
op('get', '/intelligence/web-capture-policy', 'getWebCapturePolicy', 'Whether forensic web capture is permitted here', 'Intelligence', CASE_R, resp='WebCapturePolicy',
   source=S21B, desc='Off unless the country\'s approved evidence legal pack sets `forensic_web_capture` to `{"permitted": true}` (an open owner decision, D-43).')
op('post', '/intelligence/cases/{caseId}/web-captures', 'requestWebCapture', 'Queue a forensic capture of a public page (WARC and screenshot)', 'Intelligence', CUST,
   module='evidence', body='WebCaptureCreate', resp='WebCapture', status='201', source=S21B,
   desc='The capture worker, never the API, fetches the page through the collectors\' egress policy (allow-lists, robots.txt, no private or link-local '
        'addresses, every redirect re-checked). 422 `intelligence.capture_url_refused` for an address that is not a public page; 403 '
        '`intelligence.web_capture_not_permitted` where the country does not permit it; 422 `intelligence.capture_source_not_approved` for a host that is not '
        'an approved public source.')
op('get', '/intelligence/cases/{caseId}/web-captures', 'listWebCaptures', 'A case\'s web captures', 'Intelligence', CASE_R + ['auditor'], module='evidence',
   resp='WebCapture', arr=True, source=S21B)
op('get', '/intelligence/web-captures/{captureId}', 'getWebCapture', 'Read a web capture', 'Intelligence', CASE_R + ['auditor'], module='evidence', resp='WebCapture', source=S21B)
op('post', '/intelligence/sources/{sourceId}/feed-licences', 'recordFeedLicence', 'Record the licence of a licensed or partner feed', 'Intelligence', list(ANY_TENANT),
   body='FeedLicenceCreate', resp='FeedLicence', status='201', source=S21B,
   desc='Collection from a licensed or partner feed is enabled only while it has an active licence (409 `intelligence.licence_required`); each run records the licence.')
op('get', '/intelligence/sources/{sourceId}/feed-licences', 'listFeedLicences', 'A feed\'s licences', 'Intelligence',
   ['client_admin', 'tenant_owner', 'case_investigator', 'analyst', 'compliance_officer'], resp='FeedLicence', arr=True, source=S21B)
op('post', '/intelligence/feed-licences/{licenceId}/revocation', 'revokeFeedLicence', 'Revoke a feed licence (collection stops)', 'Intelligence', list(ANY_TENANT),
   body='Revocation', resp='FeedLicence', source=S21B)
op('post', '/intelligence/case-webhook-endpoints', 'createCaseWebhookEndpoint', 'Register a customer system to receive signed case events', 'Intelligence', list(ANY_TENANT),
   body='CaseWebhookEndpointCreate', resp='CaseWebhookEndpoint', status='201', source=S21B, desc='The signing secret is returned once, in this answer only.')
op('get', '/intelligence/case-webhook-endpoints', 'listCaseWebhookEndpoints', 'List case webhook endpoints', 'Intelligence', list(ANY_TENANT) + ['auditor'],
   resp='CaseWebhookEndpoint', arr=True, source=S21B)
op('patch', '/intelligence/case-webhook-endpoints/{endpointId}', 'changeCaseWebhookEndpoint', 'Rename, change events, pause or retire an endpoint', 'Intelligence',
   list(ANY_TENANT), body='CaseWebhookEndpointChange', resp='CaseWebhookEndpoint', source=S21B)
op('get', '/intelligence/case-webhook-endpoints/{endpointId}/deliveries', 'listCaseWebhookDeliveries', 'An endpoint\'s recent deliveries', 'Intelligence',
   list(ANY_TENANT) + ['auditor'], resp='CaseWebhookDelivery', arr=True, source=S21B)
op('get', '/intelligence/cases/{caseId}/briefing-notes', 'listBriefingNotes', 'A case\'s briefing notes', 'Intelligence', CASE_R + ['auditor'], resp='BriefingNote', arr=True,
   source=S21B)
op('post', '/intelligence/cases/{caseId}/briefing-notes', 'createBriefingNote', 'Write a briefing note from released findings', 'Intelligence', ['case_investigator', 'analyst'],
   body='BriefingNoteCreate', resp='BriefingNote', status='201', source=S21B)
op('get', '/intelligence/briefing-notes/{noteId}', 'getBriefingNote', 'Read a briefing note', 'Intelligence', CASE_R + ['auditor'], resp='BriefingNote', source=S21B)
op('post', '/intelligence/briefing-notes/{noteId}/submission', 'submitBriefingNote', 'Submit a briefing note for editorial approval', 'Intelligence',
   ['case_investigator', 'analyst', 'content_creator', 'editorial_manager'], body='BriefingNoteSubmission', resp='BriefingNote', source=S21B,
   desc='Emits `content.version.created` and `content.review.requested`.')
op('post', '/intelligence/briefing-notes/{noteId}/withdrawal', 'withdrawBriefingNote', 'Withdraw a briefing note', 'Intelligence', ['case_investigator', 'analyst'],
   body='Revocation', resp='BriefingNote', source=S21B)

# ---------------------------------------------------------------- money and capacity (M18, E2; specification 11 §5–§8, §11–§14; migration 0036)
M18E2 = 'editor (M18; spec 11 §5–§8, §11–§14)'
MONEY_NOTE = ('THYRON commercial administrators only. Amounts are integer minor units of their currency; contracted, recognised, invoiced and collected '
              'are kept apart (§13). ')
CAT_NOTE = 'The price catalogue holds THYRON\'s proposed opening prices: never shown to customers or the public. A published version never changes; revise a copy. '
MINOR = T('int', minimum=0, description='Minor units of the currency')
D_OR_NULL = NUL(T('date'))
VL_CATS = ('subscription_licence', 'perpetual_licence', 'maintenance', 'module', 'implementation', 'managed_service', 'infrastructure', 'training')
RECOG = ('ratable', 'on_acceptance', 'on_milestone_acceptance', 'as_delivered')
SVC_LINES = ('technical_platform_operations', 'extended_hours_support', 'platform_operations_24x7', 'public_source_intelligence_operations',
             'digital_incident_management_support', 'national_managed_operations')
WARNINGS = ('perpetual_multiple_outside_guidance', 'maintenance_outside_guidance', 'maintenance_without_perpetual_fee', 'catalogue_item_not_in_force',
            'catalogue_section_mismatch', 'below_catalogue_band', 'above_catalogue_band', 'no_catalogue_band_in_currency')
METERED = ('institutional_users', 'connected_accounts', 'storage_gb', 'ai_tokens', 'api_requests', 'images_generated', 'video_minutes', 'monitoring_items',
           'publishing_operations', 'private_infrastructure_hours')
BY_CUR = {'type': 'object', 'additionalProperties': {'type': 'integer'}, 'description': 'Minor units by ISO 4217 currency'}
S['PriceBand'] = obj({'currency': T('cur'), 'min_minor': MINOR, 'max_minor': MINOR, 'open_ended': T('bool', description='The band\'s top is a floor ("+")')},
    ['currency', 'min_minor', 'max_minor', 'open_ended'])
S['PriceBandSet'] = obj({'min_minor': MINOR, 'max_minor': MINOR, 'open_ended': T('bool', default=False)}, ['min_minor', 'max_minor'])
S['PriceCatalogueItem'] = obj({'id': RO(T('uuid')), 'version_id': T('uuid'), 'section': E('licence', 'module', 'implementation', 'managed_service', 'sovereign'),
    'code': T('text'), 'name': T('text'), 'edition': NUL(T('text')), 'module_code': NUL(T('text')), 'pricing_basis': E('annual', 'project'),
    'pricing_method': E('band', 'negotiated', 'custom'), 'notes': NUL(T('text')), 'sort_order': T('int'),
    'bands': {'type': 'array', 'items': ref('PriceBand')}}, ['id', 'section', 'code', 'name', 'pricing_method'])
S['PriceCatalogueItemCreate'] = obj({'section': E('licence', 'module', 'implementation', 'managed_service', 'sovereign'),
    'code': T('text', pattern='^[a-z][a-z0-9_]{1,60}$'), 'name': T('text', minLength=2, maxLength=200), 'edition': NUL(T('text', maxLength=40)),
    'module_code': NUL(T('text')), 'pricing_basis': E('annual', 'project'), 'pricing_method': E('band', 'negotiated', 'custom'),
    'notes': NUL(T('text', maxLength=1000)), 'sort_order': T('int', minimum=0)}, ['section', 'code', 'name', 'pricing_basis', 'pricing_method'])
S['PriceCatalogueItemUpdate'] = obj({'name': T('text', minLength=2, maxLength=200), 'notes': NUL(T('text', maxLength=1000)), 'sort_order': T('int', minimum=0),
    'pricing_method': E('band', 'negotiated', 'custom')}, (), 'Name at least one change. A draft\'s items only.')
S['PriceCatalogueVersion'] = obj({'id': RO(T('uuid')), 'version_no': T('int'), 'status': E('draft', 'published', 'retired'), 'effective_from': T('date'),
    'effective_to': D_OR_NULL, 'basis_note': T('text'), 'created_by': NUL(T('uuid')), 'created_at': T('ts'), 'published_by': NUL(T('uuid')),
    'published_at': NUL(T('ts')), 'items': T('int', description='In the list: the number of items'), 'in_force': T('bool')}, ['id', 'version_no', 'status', 'effective_from'])
S['PriceCatalogue'] = {'allOf': [ref('PriceCatalogueVersion'), {'type': 'object', 'properties': {'items': {'type': 'array', 'items': ref('PriceCatalogueItem')}}}]}
S['PriceCatalogueCopy'] = obj({'from_version_id': T('uuid'), 'effective_from': T('date'), 'reason': REASON}, ['from_version_id', 'effective_from', 'reason'])
S['FinanceReason'] = obj({'reason': REASON}, ['reason'])
S['RevenueStream'] = obj({'category': E(*VL_CATS), 'stream': T('text'), 'classification': E('recurring', 'licence', 'project', 'service'), 'recurring': T('bool'),
    'recognition': E(*RECOG), 'invoice_type': T('text'), 'review_note': T('text', description='Recognition rules need the deployment accountant\'s review'),
    'updated_at': T('ts')}, ['category', 'recognition', 'review_note'])
S['RevenueStreamUpdate'] = obj({'recognition': E(*RECOG), 'review_note': T('text', minLength=2, maxLength=500), 'reason': REASON}, ['recognition', 'review_note', 'reason'])
S['FinanceSettings'] = obj({'reporting_currency': NUL(T('cur', description='The deployment\'s choice; none until chosen')), 'invoice_prefix': T('text'),
    'credit_note_prefix': T('text'), 'updated_by': NUL(T('uuid')), 'updated_at': T('ts'),
    'pricing_guidance': {'type': 'array', 'items': obj({'code': E('perpetual_multiple', 'maintenance_pct'), 'low': T('num'), 'high': T('num'), 'note': T('text')},
        ['code', 'low', 'high'])},
    'revenue_streams': {'type': 'array', 'items': ref('RevenueStream')}}, ['reporting_currency'])
S['FinanceSettingsUpdate'] = obj({'reporting_currency': NUL(T('cur')), 'invoice_prefix': T('text', pattern='^[A-Z][A-Z0-9]{0,9}$'),
    'credit_note_prefix': T('text', pattern='^[A-Z][A-Z0-9]{0,9}$'), 'reason': REASON}, ['reason'])
S['ExchangeRate'] = obj({'id': RO(T('uuid')), 'base_currency': T('cur'), 'quote_currency': T('cur'), 'rate': T('num', description='Major units of quote per major unit of base'),
    'effective_on': T('date'), 'source': T('text'), 'recorded_by': NUL(T('uuid')), 'recorded_at': T('ts')}, ['base_currency', 'quote_currency', 'rate', 'effective_on'])
S['ExchangeRateCreate'] = obj({'base_currency': T('cur'), 'quote_currency': T('cur'), 'rate': T('num', exclusiveMinimum=0), 'effective_on': T('date'),
    'source': T('text', minLength=2, maxLength=200)}, ['base_currency', 'quote_currency', 'rate', 'effective_on', 'source'])
VL_FIELDS = {'description': T('text', minLength=2, maxLength=500), 'currency': T('cur', description='The contract\'s currency'), 'amount_minor': MINOR,
    'service_start': D_OR_NULL, 'service_end': D_OR_NULL, 'licence_id': NUL(T('uuid')), 'module_code': NUL(T('text')), 'maintenance_period_id': NUL(T('uuid')),
    'base_line_id': NUL(T('uuid', description='Maintenance: the perpetual licence line it maintains')), 'project_id': NUL(T('uuid')), 'managed_service_id': NUL(T('uuid')),
    'catalogue_item_id': NUL(T('uuid')), 'equivalent_annual_subscription_minor': NUL(T('int', minimum=0, description='Perpetual: the annual subscription it compares with')),
    'recognition': E(*RECOG, description='Default: the category\'s rule'), 'guidance_justification': NUL(T('text', minLength=10, maxLength=2000)),
    'amendment_id': NUL(T('uuid', description='Required once the contract is signed')), 'delivered_on': D_OR_NULL}
S['ContractValueLine'] = obj(dict({'id': RO(T('uuid')), 'tenant_id': T('uuid'), 'contract_id': T('uuid'), 'line_no': T('int'), 'category': E(*VL_CATS)}, **VL_FIELDS,
    guidance_warnings={'type': 'array', 'items': E(*WARNINGS)}, status=E('active', 'cancelled'), created_by=NUL(T('uuid')), created_at=T('ts')),
    ['id', 'contract_id', 'line_no', 'category', 'currency', 'amount_minor', 'recognition', 'guidance_warnings', 'status'])
S['ContractValueLineCreate'] = obj(dict({'category': E(*VL_CATS), 'line_no': T('int', minimum=1, maximum=999)}, **VL_FIELDS),
    ['category', 'description', 'currency', 'amount_minor'])
S['ContractValueLineUpdate'] = obj(dict(VL_FIELDS, status=E('active', 'cancelled'), reason=REASON), ['reason'])
S['ValueLineCheck'] = obj({'guidance_warnings': {'type': 'array', 'items': E(*WARNINGS)}, 'justification_required': T('bool'), 'currency_matches': T('bool'),
    'contract_currency': T('cur'), 'amendment_required': T('bool')}, ['guidance_warnings', 'justification_required'])
S['RevenueScheduleEntry'] = obj({'id': T('uuid'), 'contract_id': T('uuid'), 'value_line_id': T('uuid'), 'seq': T('int'), 'period_start': D_OR_NULL, 'period_end': D_OR_NULL,
    'amount_minor': MINOR, 'currency': T('cur'), 'condition': E('period_end', 'delivery_confirmed', 'line_delivery', 'milestone_acceptance'), 'milestone_id': NUL(T('uuid')),
    'status': E('scheduled', 'recognised', 'cancelled'), 'recognised_on': D_OR_NULL, 'recognised_by': NUL(T('uuid'))}, ['id', 'value_line_id', 'amount_minor', 'condition', 'status'])
S['InvoiceBalance'] = obj({'id': T('uuid'), 'tenant_id': T('uuid'), 'contract_id': T('uuid'), 'value_line_id': NUL(T('uuid')), 'milestone_id': NUL(T('uuid')),
    'invoice_number': NUL(T('text')), 'invoice_type': T('text'), 'currency': T('cur'), 'amount_minor': MINOR, 'tax_minor': MINOR, 'total_minor': MINOR,
    'credited_minor': MINOR, 'collected_minor': MINOR, 'balance_minor': MINOR, 'issued_at': T('ts'), 'due_at': T('date'),
    'status': E('draft', 'issued', 'paid', 'overdue', 'void'), 'standing': E('draft', 'open', 'overdue', 'paid', 'void'), 'days_overdue': T('int'),
    'payments': {'type': 'array', 'items': obj({'id': T('uuid'), 'amount_minor': MINOR, 'currency': T('cur'), 'received_at': T('ts'), 'reference': NUL(T('text')),
        'recorded_by': NUL(T('uuid'))})},
    'credit_notes': {'type': 'array', 'items': ref('CreditNote')}}, ['id', 'contract_id', 'currency', 'total_minor', 'balance_minor', 'standing'])
S['CreditNote'] = obj({'id': T('uuid'), 'credit_note_number': T('text'), 'amount_minor': MINOR, 'currency': T('cur'), 'reason': T('text'), 'issued_at': T('ts'),
    'issued_by': NUL(T('uuid'))}, ['id', 'credit_note_number', 'amount_minor', 'currency'])
S['InvoiceCreate'] = obj({'contract_id': T('uuid'), 'value_line_id': NUL(T('uuid')), 'milestone_id': NUL(T('uuid', description='Accepted milestones only')),
    'licence_id': NUL(T('uuid')), 'invoice_type': T('text', description='Default: the value line\'s'), 'amount_minor': T('int', minimum=1), 'tax_minor': MINOR,
    'currency': T('cur'), 'due_at': T('date'), 'description': NUL(T('text', maxLength=500))}, ['contract_id', 'amount_minor', 'currency', 'due_at'])
S['PaymentCreate'] = obj({'amount_minor': T('int', minimum=1), 'currency': T('cur'), 'received_at': T('ts'), 'reference': T('text', minLength=1, maxLength=200)},
    ['amount_minor', 'currency'])
S['PaymentRecorded'] = obj({'payment': S['InvoiceBalance']['properties']['payments']['items'], 'invoice': ref('InvoiceBalance')}, ['payment', 'invoice'])
S['CreditNoteCreate'] = obj({'amount_minor': T('int', minimum=1), 'currency': T('cur'), 'reason': REASON}, ['amount_minor', 'currency', 'reason'])
S['CreditNoteIssued'] = obj({'credit_note': ref('CreditNote'), 'invoice': ref('InvoiceBalance')}, ['credit_note', 'invoice'])
S['RecogniseRequest'] = obj({'recognised_on': T('date', description='Default today; never in the future')})
S['RecogniseDueResult'] = obj({'recognised_on': T('date'), 'entries': T('int')}, ['recognised_on', 'entries'])
S['ContractFinancials'] = obj({'contract_id': T('uuid'), 'tenant_id': T('uuid'), 'reference': T('text'), 'status': T('text'), 'contract_type': T('text'),
    'currency': T('cur'), 'term_start': D_OR_NULL, 'term_end': D_OR_NULL, 'stated_tcv_minor': NUL(MINOR), 'contracted_minor': MINOR, 'recognised_minor': MINOR,
    'invoiced_minor': MINOR, 'collected_minor': MINOR, 'outstanding_minor': MINOR, 'backlog_minor': MINOR, 'lines_outside_guidance': T('int'),
    'revenue_schedule': {'type': 'array', 'items': ref('RevenueScheduleEntry')}, 'invoices': {'type': 'array', 'items': ref('InvoiceBalance')}},
    ['contract_id', 'currency', 'contracted_minor', 'recognised_minor', 'invoiced_minor', 'collected_minor', 'backlog_minor'])
S['ImplementationProject'] = obj({'id': RO(T('uuid')), 'tenant_id': T('uuid'), 'contract_id': T('uuid'), 'name': T('text'), 'scope': T('text'), 'deliverables': T('texts'),
    'dependencies': NUL(T('text')), 'responsibilities': {'type': 'array', 'items': T('json')}, 'change_control': T('text'), 'warranty_months': T('int'), 'budget_minor': NUL(MINOR), 'currency': T('cur'),
    'starts_on': D_OR_NULL, 'ends_on': D_OR_NULL, 'accepted_on': D_OR_NULL, 'status': E('planned', 'in_progress', 'accepted', 'closed', 'cancelled'),
    'created_by': NUL(T('uuid')), 'created_at': T('ts')}, ['id', 'contract_id', 'name', 'status'])
S['ImplementationProjectCreate'] = obj({'name': T('text', minLength=2, maxLength=200), 'scope': T('text', minLength=5, maxLength=4000),
    'deliverables': {'type': 'array', 'items': {'type': 'string'}, 'minItems': 1, 'maxItems': 100},
    'dependencies': NUL(T('text')), 'responsibilities': {'type': 'array', 'items': obj({'party': T('text'), 'responsibility': T('text')}, ['party', 'responsibility'])},
    'change_control': T('text', minLength=5, maxLength=2000),
    'warranty_months': T('int', minimum=0, maximum=60), 'budget_minor': NUL(MINOR), 'currency': T('cur'), 'starts_on': D_OR_NULL, 'ends_on': D_OR_NULL},
    ['name', 'scope', 'deliverables', 'change_control', 'currency'])
S['ImplementationProjectUpdate'] = obj({'status': E('planned', 'in_progress', 'accepted', 'closed', 'cancelled'), 'accepted_on': D_OR_NULL, 'ends_on': D_OR_NULL,
    'budget_minor': NUL(MINOR), 'scope': T('text', minLength=2, maxLength=4000), 'reason': REASON}, ['reason'])
S['ManagedService'] = obj({'id': RO(T('uuid')), 'tenant_id': T('uuid'), 'contract_id': T('uuid'), 'service_line': E(*SVC_LINES),
    'coverage_hours': E('business_hours', 'extended_hours', 'continuous'), 'staffing_fte': T('num'), 'incident_volume_cap': T('int'), 'service_levels': T('text'),
    'staffing_budget_minor': NUL(MINOR), 'currency': T('cur'), 'service_start': T('date'), 'service_end': T('date'), 'status': E('planned', 'active', 'ended', 'cancelled'),
    'created_by': NUL(T('uuid')), 'created_at': T('ts')}, ['id', 'contract_id', 'service_line', 'status'])
S['ManagedServiceCreate'] = obj({'service_line': E(*SVC_LINES), 'coverage_hours': E('business_hours', 'extended_hours', 'continuous'), 'staffing_fte': T('num', exclusiveMinimum=0),
    'incident_volume_cap': T('int', minimum=0), 'service_levels': T('text', minLength=2, maxLength=4000), 'staffing_budget_minor': NUL(MINOR), 'currency': T('cur'),
    'service_start': T('date'), 'service_end': T('date')}, ['service_line', 'coverage_hours', 'staffing_fte', 'incident_volume_cap', 'service_levels', 'currency',
    'service_start', 'service_end'])
S['ManagedServiceUpdate'] = obj({'status': E('planned', 'active', 'ended', 'cancelled'), 'staffing_fte': T('num', exclusiveMinimum=0), 'incident_volume_cap': T('int', minimum=0),
    'service_levels': T('text', minLength=2, maxLength=4000), 'reason': REASON}, ['reason'])
COST_CATS = ('staff', 'subcontractor', 'infrastructure', 'third_party', 'ai_and_data_providers', 'travel', 'other')
S['CostEntry'] = obj({'id': RO(T('uuid')), 'tenant_id': T('uuid'), 'contract_id': T('uuid'), 'project_id': NUL(T('uuid')), 'managed_service_id': NUL(T('uuid')),
    'category': E(*COST_CATS), 'description': T('text'), 'amount_minor': MINOR, 'currency': T('cur'), 'incurred_on': T('date'), 'recorded_by': NUL(T('uuid')),
    'recorded_at': T('ts')}, ['id', 'contract_id', 'category', 'amount_minor', 'currency', 'incurred_on'])
S['CostEntryCreate'] = obj({'project_id': NUL(T('uuid')), 'managed_service_id': NUL(T('uuid')), 'category': E(*COST_CATS), 'description': T('text', minLength=2, maxLength=500),
    'amount_minor': MINOR, 'currency': T('cur'), 'incurred_on': T('date')}, ['category', 'description', 'amount_minor', 'currency', 'incurred_on'])
FIGURE = obj({'by_currency': BY_CUR, 'reporting': obj({'amount_minor': NUL(T('int', description='Null without a reporting currency')),
    'unconverted': dict(BY_CUR, description='Amounts with no exchange rate entered')}, ['amount_minor', 'unconverted'])}, ['by_currency', 'reporting'])
S['FinancialMetrics'] = obj({'as_of': T('date'), 'reporting_currency': NUL(T('cur')), 'note': T('text'), 'arr': FIGURE, 'acv': FIGURE, 'tcv': FIGURE, 'backlog': FIGURE,
    'recognised': FIGURE, 'invoiced': FIGURE, 'collected': FIGURE, 'recurring_contracted': FIGURE, 'non_recurring_contracted': FIGURE, 'perpetual_licence_revenue': FIGURE,
    'renewal': T('json', description='Subscriptions due in the year to the day, those renewed (a new subscription of the customer starting near the end), and the rate'),
    'maintenance_attachment': T('json'), 'concentration': NUL(T('json', description='Shares of ARR (top customer, top five) and the Herfindahl index')),
    'expansion': NUL(T('json')), 'implementation_margin': NUL(T('json', description='Only where costs are recorded')), 'managed_services_margin': NUL(T('json')),
    'receivables': T('json'), 'tcv_reconciliation': {'type': 'array', 'items': T('json')}, 'customer_acquisition_cost': {'type': 'null', 'description': 'Not recorded by THYRON'}},
    ['as_of', 'reporting_currency', 'arr', 'acv', 'tcv', 'backlog', 'recognised', 'invoiced', 'collected', 'recurring_contracted', 'non_recurring_contracted',
     'perpetual_licence_revenue', 'renewal', 'maintenance_attachment', 'concentration', 'expansion', 'implementation_margin', 'managed_services_margin', 'receivables'])
S['CurrencyExposure'] = obj({'as_of': T('date'), 'reporting_currency': T('cur'), 'currencies': {'type': 'array', 'items': T('json')}, 'missing_rates': T('texts')},
    ['as_of', 'reporting_currency', 'currencies'])
S['ScenarioYear'] = obj({'scenario_code': T('text'), 'year': T('int'), 'recurring_licensing_minor': MINOR, 'implementation_minor': MINOR, 'managed_operations_minor': MINOR,
    'unallocated_revenue_minor': MINOR, 'gross_margin_pct': NUL(T('num')), 'operating_expenses_minor': NUL(MINOR), 'revenue_minor': T('int'),
    'gross_profit_minor': NUL(T('int')), 'ebitda_minor': NUL(T('int', description='Illustrative')), 'cumulative_revenue_minor': T('int')}, ['year', 'revenue_minor'])
S['FinancialScenario'] = obj({'code': T('text'), 'name': T('text'), 'currency': T('cur'), 'label': T('text', description='Illustrative planning assumption, not a forecast'),
    'notes': NUL(T('text')), 'sort_order': T('int'), 'updated_at': T('ts'), 'years': {'type': 'array', 'items': ref('ScenarioYear')}, 'total_revenue_minor': T('int')},
    ['code', 'years', 'total_revenue_minor'])
S['ScenarioYearUpdate'] = obj({'recurring_licensing_minor': MINOR, 'implementation_minor': MINOR, 'managed_operations_minor': MINOR, 'unallocated_revenue_minor': MINOR,
    'gross_margin_pct': NUL(T('num', minimum=-100, maximum=100)), 'operating_expenses_minor': NUL(MINOR), 'reason': REASON}, ['reason'])
S['PilotCriterion'] = obj({'id': RO(T('uuid')), 'criterion': T('text'), 'measure': T('text'), 'target': T('text'), 'measured_result': NUL(T('text')), 'met': NUL(T('bool')),
    'measured_at': NUL(T('ts'))}, ['id', 'criterion', 'measure', 'target'])
S['PilotCriterionCreate'] = obj({'criterion': T('text', minLength=2, maxLength=300), 'measure': T('text', minLength=2, maxLength=500), 'target': T('text', minLength=1, maxLength=200)},
    ['criterion', 'measure', 'target'])
S['PilotCriterionMeasure'] = obj({'measured_result': T('text', minLength=1, maxLength=500), 'met': T('bool')}, ['measured_result', 'met'])
S['Pilot'] = obj({'id': RO(T('uuid')), 'tenant_id': T('uuid'), 'contract_id': T('uuid', description='A pilot contract'), 'use_cases': T('texts'), 'data_access_limits': T('text'),
    'modules': T('texts'), 'period_start': T('date'), 'period_end': T('date'), 'evaluator': NUL(T('text')), 'independent_evaluation': T('bool'),
    'procurement_route': T('text'), 'no_commitment_statement': T('text'), 'status': E('planned', 'running', 'evaluating', 'concluded'),
    'evaluation_summary': NUL(T('text')), 'result': NUL(E('met', 'partially_met', 'not_met')), 'decision': NUL(E('convert', 'extend', 'end')),
    'decision_reason': NUL(T('text')), 'decided_by': NUL(T('uuid')), 'decided_at': NUL(T('ts')), 'successor_contract_id': NUL(T('uuid')), 'created_by': NUL(T('uuid')),
    'created_at': T('ts'), 'criteria': {'type': 'array', 'items': ref('PilotCriterion')}}, ['id', 'contract_id', 'use_cases', 'period_start', 'period_end', 'status'])
S['PilotCreate'] = obj({'contract_id': T('uuid'), 'use_cases': {'type': 'array', 'items': T('text', minLength=2, maxLength=300), 'minItems': 1, 'maxItems': 20},
    'data_access_limits': T('text', minLength=2, maxLength=2000), 'modules': T('texts'), 'period_start': T('date'), 'period_end': T('date'),
    'evaluator': NUL(T('text', minLength=2, maxLength=200)), 'independent_evaluation': T('bool'), 'procurement_route': T('text', minLength=5, maxLength=1000),
    'no_commitment_statement': T('text', minLength=10, maxLength=500)}, ['contract_id', 'use_cases', 'data_access_limits', 'period_start', 'period_end',
    'procurement_route', 'no_commitment_statement'])
S['PilotUpdate'] = obj({'status': E('planned', 'running', 'evaluating', 'concluded'), 'evaluation_summary': T('text', minLength=5, maxLength=4000),
    'result': E('met', 'partially_met', 'not_met'), 'decision': E('convert', 'extend', 'end'), 'decision_reason': T('text', minLength=5, maxLength=1000),
    'successor_contract_id': NUL(T('uuid')), 'period_end': T('date'), 'reason': REASON}, ['reason'])
S['UsageLimit'] = obj({'id': RO(T('uuid')), 'tenant_id': T('uuid'), 'licence_id': T('uuid'), 'metric': E(*METERED), 'period': E('instant', 'day', 'month', 'year'),
    'contracted_limit': T('num'), 'alert_threshold_pct': T('int'), 'hard_limit': T('bool')}, ['licence_id', 'metric', 'period', 'contracted_limit', 'hard_limit'])
S['UsageLimitSet'] = obj({'period': E('instant', 'day', 'month', 'year', description='instant for users, connected accounts and storage'), 'contracted_limit': T('num', minimum=0), 'alert_threshold_pct': T('int', minimum=1, maximum=100, default=80),
    'hard_limit': T('bool', default=True, description='Hard: use past the limit is refused. Soft: only warned.'), 'reason': REASON}, ['period', 'contracted_limit', 'reason'])
S['CapacityRow'] = obj({'licence_ids': {'type': 'array', 'items': T('uuid')}, 'metric': E(*METERED), 'period': E('instant', 'day', 'month', 'year'),
    'contracted_limit': T('num'), 'alert_threshold_pct': T('int'), 'hard_limit': T('bool'), 'used': T('num'), 'limit_reached': T('bool'), 'alert': T('bool')},
    ['metric', 'period', 'contracted_limit', 'used', 'limit_reached', 'alert'])
S['TenantUsage'] = obj({'tenant_id': T('uuid'), 'limits': {'type': 'array', 'items': ref('CapacityRow')},
    'api_requests_per_minute': NUL(T('int', description='Null: no licence in force records one; the deployment\'s rate applies'))}, ['tenant_id', 'limits'])
S['Capacity'] = obj({
    'licences': {'type': 'array', 'items': obj({'id': T('uuid'), 'licence_model': E('subscription', 'perpetual'), 'edition': T('text'), 'licensed_entity': T('text'),
        'licensed_version_scope': NUL(T('text')), 'term_months': NUL(T('int')), 'term_start': T('date'), 'term_end': D_OR_NULL, 'status': T('text'),
        'standing': T('text', description='in_term, in_grace, lapsed or perpetual (migration 0024)'),
        'terms': NUL(T('json', description='Jurisdictions, environments, users, connected accounts, API rate, data limits, deployment model and support; no prices'))},
        ['id', 'licence_model', 'edition', 'licensed_entity', 'term_start', 'term_end', 'status', 'standing'])},
    'modules': {'type': 'array', 'items': obj({'module_code': T('text'), 'name': NUL(T('text')), 'workspace_id': NUL(T('uuid')), 'enabled': T('bool'), 'licence_id': T('uuid')},
        ['module_code', 'enabled', 'licence_id'])},
    'usage': {'type': 'array', 'items': ref('CapacityRow')},
    'api_rate': obj({'requests_per_minute': T('int'), 'source': E('licence', 'deployment_default')}, ['requests_per_minute', 'source'])},
    ['licences', 'modules', 'usage', 'api_rate'])

FIN = dict(ws=False, staff=True, source=M18E2)
op('get', '/global/price-catalogue', 'listPriceCatalogueVersions', 'Price catalogue versions', 'Global', CA, resp='PriceCatalogueVersion', lst=True, desc=CAT_NOTE, **FIN)
op('post', '/global/price-catalogue', 'draftPriceCatalogue', 'Draft a new catalogue version as a copy', 'Global', CA, body='PriceCatalogueCopy', resp='PriceCatalogue',
   status='201', desc=CAT_NOTE, **FIN)
op('get', '/global/price-catalogue/{versionId}', 'getPriceCatalogue', 'A catalogue version with its items and price bands', 'Global', CA, resp='PriceCatalogue', desc=CAT_NOTE, **FIN)
op('post', '/global/price-catalogue/{versionId}/publish', 'publishPriceCatalogue', 'Publish a draft catalogue', 'Global', CA, body='FinanceReason', resp='PriceCatalogue',
   desc=CAT_NOTE + 'The version in force ends the day the new one starts; a draft starting before a published version is refused (409 `commercial.catalogue_overlap`); '
   'an empty one too (409 `commercial.catalogue_empty`).', **FIN)
op('post', '/global/price-catalogue/{versionId}/items', 'addPriceCatalogueItem', 'Add an item to a draft', 'Global', CA, body='PriceCatalogueItemCreate',
   resp='PriceCatalogueItem', status='201', desc=CAT_NOTE, **FIN)
op('patch', '/global/price-catalogue-items/{itemId}', 'updatePriceCatalogueItem', 'Change a draft\'s item', 'Global', CA, body='PriceCatalogueItemUpdate',
   resp='PriceCatalogueItem', desc=CAT_NOTE, **FIN)
op('put', '/global/price-catalogue-items/{itemId}/bands/{currency}', 'setPriceBand', 'Set an item\'s price band in a currency', 'Global', CA, body='PriceBandSet',
   resp='PriceBand', desc=CAT_NOTE + 'Band items only (422 `commercial.band_invalid`).', **FIN)
op('delete', '/global/price-catalogue-items/{itemId}/bands/{currency}', 'removePriceBand', 'Remove an item\'s price band in a currency', 'Global', CA, status='204',
   desc=CAT_NOTE, **FIN)
op('get', '/global/finance/settings', 'getFinanceSettings', 'Reporting currency, numbering, pricing guidance and recognition rules', 'Global', CA, resp='FinanceSettings',
   desc=MONEY_NOTE, **FIN)
op('put', '/global/finance/settings', 'updateFinanceSettings', 'Choose the reporting currency or document numbering', 'Global', CA, body='FinanceSettingsUpdate',
   resp='FinanceSettings', desc=MONEY_NOTE + 'There is no default reporting currency: each deployment chooses its own.', **FIN)
op('patch', '/global/finance/revenue-streams/{category}', 'updateRevenueStream', 'Change a category\'s recognition rule', 'Global', CA, body='RevenueStreamUpdate',
   resp='RevenueStream', desc=MONEY_NOTE + 'Applies to lines added afterwards. The rules are proposals for the deployment accountant\'s review.', **FIN)
op('get', '/global/finance/exchange-rates', 'listExchangeRates', 'Exchange rates entered', 'Global', CA, resp='ExchangeRate', lst=True, desc=MONEY_NOTE, **FIN)
op('post', '/global/finance/exchange-rates', 'recordExchangeRate', 'Enter an exchange rate', 'Global', CA, body='ExchangeRateCreate', resp='ExchangeRate', status='201',
   desc=MONEY_NOTE + 'Rates are data with their source; THYRON fetches none.', **FIN)
op('get', '/global/contracts/{contractId}/value-lines', 'listContractValueLines', 'A contract\'s value lines', 'Global', CA, resp='ContractValueLine', lst=True,
   desc=MONEY_NOTE, **FIN)
op('post', '/global/contracts/{contractId}/value-lines', 'addContractValueLine', 'Add a value line', 'Global', CA, body='ContractValueLineCreate', resp='ContractValueLine',
   status='201', desc=MONEY_NOTE + 'In the contract\'s currency (422 `commercial.currency_mismatch`). A fee outside the §4.2 guidance (perpetual 3–5× the annual '
   'subscription; maintenance 18–22% of the perpetual fee) or outside its catalogue band is kept only with `guidance_justification` (422 '
   '`commercial.justification_required`); the warnings stay on the line. After signature a line comes with an amendment (409 `commercial.amendment_required`). '
   'Its revenue schedule is built from its category\'s rule. Emits `commercial.value_line.added`.', **FIN)
op('post', '/global/contracts/{contractId}/value-lines/check', 'checkContractValueLine', 'The warnings a value line would carry', 'Global', CA, body='ContractValueLineCreate',
   resp='ValueLineCheck', desc=MONEY_NOTE + 'Saves nothing.', **FIN)
op('patch', '/global/value-lines/{lineId}', 'updateContractValueLine', 'Change or cancel a value line', 'Global', CA, body='ContractValueLineUpdate', resp='ContractValueLine',
   desc=MONEY_NOTE + 'After signature its value changes only with an amendment. A line with recognised revenue keeps its schedule.', **FIN)
op('get', '/global/contracts/{contractId}/financials', 'getContractFinancials', 'Contracted, recognised, invoiced and collected', 'Global', CA, resp='ContractFinancials',
   desc=MONEY_NOTE + 'With the revenue schedule and the invoices.', **FIN)
op('get', '/global/contracts/{contractId}/projects', 'listImplementationProjects', 'A contract\'s implementation projects', 'Global', CA, resp='ImplementationProject',
   lst=True, desc=MONEY_NOTE, **FIN)
op('post', '/global/contracts/{contractId}/projects', 'createImplementationProject', 'Record an implementation project (§7)', 'Global', CA, body='ImplementationProjectCreate',
   resp='ImplementationProject', status='201', desc=MONEY_NOTE, **FIN)
op('patch', '/global/projects/{projectId}', 'updateImplementationProject', 'Move a project on', 'Global', CA, body='ImplementationProjectUpdate',
   resp='ImplementationProject', desc=MONEY_NOTE, **FIN)
op('get', '/global/contracts/{contractId}/managed-services', 'listManagedServices', 'A contract\'s managed services', 'Global', CA, resp='ManagedService', lst=True,
   desc=MONEY_NOTE, **FIN)
op('post', '/global/contracts/{contractId}/managed-services', 'createManagedService', 'Record a managed service (§8)', 'Global', CA, body='ManagedServiceCreate',
   resp='ManagedService', status='201', desc=MONEY_NOTE + 'Coverage hours, staffing, incident volume and service levels, as §8 asks of every managed service.', **FIN)
op('patch', '/global/managed-services/{serviceId}', 'updateManagedService', 'Change a managed service', 'Global', CA, body='ManagedServiceUpdate', resp='ManagedService',
   desc=MONEY_NOTE, **FIN)
op('get', '/global/contracts/{contractId}/costs', 'listCostEntries', 'A contract\'s delivery costs', 'Global', CA, resp='CostEntry', lst=True, desc=MONEY_NOTE, **FIN)
op('post', '/global/contracts/{contractId}/costs', 'recordCostEntry', 'Record a delivery cost', 'Global', CA, body='CostEntryCreate', resp='CostEntry', status='201',
   desc=MONEY_NOTE + 'Append-only; the margins use them.', **FIN)
op('get', '/global/invoices', 'listInvoices', 'Invoices with their balances', 'Global', CA, resp='InvoiceBalance', lst=True, desc=MONEY_NOTE,
   query=[q('tenant_id', T('uuid'), 'Only this customer\'s'), q('contract_id', T('uuid'), 'Only this contract\'s'),
          q('standing', E('draft', 'open', 'overdue', 'paid', 'void'), 'Only invoices in this standing')], **FIN)
op('post', '/global/invoices', 'issueInvoice', 'Issue an invoice', 'Global', CA, body='InvoiceCreate', resp='InvoiceBalance', status='201',
   desc=MONEY_NOTE + 'Against a value line (at most what it holds, 422 `billing.exceeds_value_line`) or an accepted milestone (an unaccepted one is refused). '
   'Numbered from the deployment\'s sequence. Emits `billing.invoice.issued`.', **FIN)
op('get', '/global/invoices/{invoiceId}', 'getInvoice', 'An invoice with its payments and credit notes', 'Global', CA, resp='InvoiceBalance', desc=MONEY_NOTE, **FIN)
op('post', '/global/invoices/{invoiceId}/payments', 'recordPayment', 'Record a payment', 'Global', CA, body='PaymentCreate', resp='PaymentRecorded', status='201',
   desc=MONEY_NOTE + 'In the invoice\'s currency, at most its balance (422 `billing.exceeds_balance`); the invoice is paid when nothing remains. '
   'Emits `billing.payment.recorded`.', **FIN)
op('post', '/global/invoices/{invoiceId}/credit-notes', 'issueCreditNote', 'Issue a credit note', 'Global', CA, body='CreditNoteCreate', resp='CreditNoteIssued', status='201',
   desc=MONEY_NOTE + 'Corrects an issued invoice; at most its balance.', **FIN)
op('post', '/global/invoices/{invoiceId}/void', 'voidInvoice', 'Void an unpaid invoice', 'Global', CA, body='FinanceReason', resp='InvoiceBalance',
   desc=MONEY_NOTE + 'Refused once anything is collected (409 `billing.invoice_paid_in_part`): use a credit note.', **FIN)
op('post', '/global/revenue-schedule/{entryId}/recognise', 'recogniseRevenue', 'Recognise a scheduled entry', 'Global', CA, body='RecogniseRequest',
   resp='RevenueScheduleEntry', desc=MONEY_NOTE + 'When its condition holds (409 `billing.recognition_condition_unmet`); never in advance.', **FIN)
op('post', '/global/revenue-schedule/recognise-due', 'recogniseDueRevenue', 'Recognise everything due by a day', 'Global', CA, body='RecogniseRequest',
   resp='RecogniseDueResult', desc=MONEY_NOTE + 'Ended ratable periods and accepted milestones\' shares; delivery-based entries are recognised one by one.', **FIN)
op('get', '/global/finance/metrics', 'getFinancialMetrics', 'ARR, ACV, TCV, backlog, renewal, attachment, concentration and margins', 'Global', CA,
   resp='FinancialMetrics', query=[q('as_of', T('date'), 'Default today')], desc=MONEY_NOTE + 'Worked out from the records. Totals across currencies need the '
   'reporting currency and exchange rates; without them each currency stands alone.', **FIN)
op('get', '/global/finance/currency-exposure', 'getCurrencyExposure', 'Amounts by currency against the reporting currency', 'Global', CA, resp='CurrencyExposure',
   query=[q('as_of', T('date'), 'Default today')], errors=('400', '401', '403', '404', '409', '429'),
   desc=MONEY_NOTE + 'Refused until a reporting currency is chosen (409 `finance.reporting_currency_not_set`).', **FIN)
op('get', '/global/finance/scenarios', 'listFinancialScenarios', 'The §12 scenario model', 'Global', CA, resp='FinancialScenario', lst=True,
   desc=MONEY_NOTE + 'Illustrative planning assumptions (conservative, base, expansion), not forecasts: inputs are data, outputs are worked out.', **FIN)
op('put', '/global/finance/scenarios/{scenarioCode}/years/{year}', 'updateScenarioYear', 'Edit a scenario year\'s inputs', 'Global', CA, body='ScenarioYearUpdate',
   resp='FinancialScenario', desc=MONEY_NOTE, **FIN)
op('get', '/global/pilots', 'listPilots', 'Pilot records (§14.4)', 'Global', CA, resp='Pilot', lst=True, query=[q('tenant_id', T('uuid'), 'Only this customer\'s')],
   desc=MONEY_NOTE, **FIN)
op('post', '/global/pilots', 'createPilot', 'Record a pilot', 'Global', CA, body='PilotCreate', resp='Pilot', status='201',
   desc='Under a pilot contract (422 `commercial.pilot_contract_required`), with its use cases, data access limits, period, procurement route and the statement '
   'that it implies no further commitment.', **FIN)
op('get', '/global/pilots/{pilotId}', 'getPilot', 'A pilot with its criteria', 'Global', CA, resp='Pilot', **FIN)
op('patch', '/global/pilots/{pilotId}', 'updatePilot', 'Move a pilot on, or conclude it with its result and decision', 'Global', CA, body='PilotUpdate', resp='Pilot',
   desc='Concluding needs every criterion measured (409 `commercial.pilot_criteria_unmeasured`); a conversion names its successor contract. A concluded pilot '
   'never changes. Emits `commercial.pilot.decided` on the decision.', **FIN)
op('post', '/global/pilots/{pilotId}/criteria', 'addPilotCriterion', 'Add an acceptance criterion', 'Global', CA, body='PilotCriterionCreate', resp='PilotCriterion',
   status='201', **FIN)
op('patch', '/global/pilot-criteria/{criterionId}', 'measurePilotCriterion', 'Record a criterion\'s measured result', 'Global', CA, body='PilotCriterionMeasure',
   resp='PilotCriterion', **FIN)
op('get', '/global/licences/{licenceId}/usage-limits', 'listUsageLimits', 'A licence\'s usage limits', 'Global', CA, resp='UsageLimit', lst=True, desc=CA_NOTE, **FIN)
op('put', '/global/licences/{licenceId}/usage-limits/{metric}', 'setUsageLimit', 'Set a usage limit of a licence', 'Global', CA, body='UsageLimitSet', resp='UsageLimit',
   desc=CA_NOTE + ' Overrides the licence terms for its metric. A hard limit refuses use past it at the point of use (409 `commercial.licence_limit_reached`); '
   'a soft one warns (`Thyron-Usage-Warning`).', **FIN)
op('get', '/global/tenants/{tenantId}/usage', 'getTenantUsage', 'A customer\'s use against its limits', 'Global', CA, resp='TenantUsage', desc=CA_NOTE, **FIN)
op('get', '/commercial/capacity', 'getCapacity', 'What is licensed and how much is in use', 'Commercial', ['tenant_owner', 'contract_manager', 'licence_admin', 'client_admin'], resp='Capacity', ws=False, source=M18E2,
   errors=('401', '403', '429'),
   desc='The licences in force with their terms, the modules, every limit with current use, and the API request rate. No prices. Use past a hard limit is refused '
   'where it happens (409 `commercial.licence_limit_reached`: invitations, account connections, AI tasks, evidence storage); a change that reaches a limit\'s '
   'alert threshold names the metric in the `Thyron-Usage-Warning` response field. Customer API calls are limited to the licence\'s requests per minute '
   '(429 `request.rate_limited` with `Retry-After`).')
for (pth, meth, nm, sch) in [('/global/price-catalogue-items/{itemId}/bands/{currency}', 'put', 'currency', T('cur')),
                             ('/global/price-catalogue-items/{itemId}/bands/{currency}', 'delete', 'currency', T('cur')),
                             ('/global/finance/revenue-streams/{category}', 'patch', 'category', E(*VL_CATS)),
                             ('/global/finance/scenarios/{scenarioCode}/years/{year}', 'put', 'scenarioCode', T('text', pattern='^[a-z][a-z_]{1,40}$')),
                             ('/global/finance/scenarios/{scenarioCode}/years/{year}', 'put', 'year', T('int', minimum=1, maximum=10)),
                             ('/global/licences/{licenceId}/usage-limits/{metric}', 'put', 'metric', E(*METERED))]:
    for prm in paths[pth][meth]['parameters']:
        if prm.get('name') == nm: prm['schema'] = sch

# ---------------------------------------------------------------- platform operations (M18, migration 0038)
PO = 'editor (M18; spec 05 §3.2, §4; NFR-RL-05, NFR-SE-09; spec 22 §4-§5)'
SEVERITY = E('info', 'warning', 'critical')
S['Notification'] = obj({'id': T('uuid'), 'workspace_id': NUL(T('uuid')), 'kind': T('text', example='publishing.failed'), 'severity': SEVERITY,
    'subject_type': T('text'), 'subject_id': T('uuid'), 'params': T('json', description='Identifiers, codes and dates from the event; never content'),
    'created_at': T('ts'), 'read_at': NUL(T('ts'))}, ['id', 'kind', 'severity', 'subject_type', 'subject_id', 'params', 'created_at'],
    'A notice for the caller, rendered by the application in the reader\'s language from `kind` and `params`.')
S['NotificationSummary'] = obj({'unread': T('int'), 'unread_critical': T('int')}, ['unread', 'unread_critical'])
S['NotificationsMarked'] = obj({'marked': T('int')}, ['marked'])
S['NotificationPreference'] = obj({'kind': T('text'), 'severity': SEVERITY, 'mandatory': T('bool', description='Always delivered in the application (SEV1 and SEV2 incidents)'),
    'email_default': T('bool'), 'in_app': T('bool'), 'email': T('bool'), 'chosen': T('bool', description='The caller has made a choice for this kind')},
    ['kind', 'severity', 'mandatory', 'in_app', 'email'])
S['NotificationPreferenceChange'] = obj({'in_app': T('bool'), 'email': T('bool', description='Used only where the deployment has an e-mail adapter')}, ['in_app', 'email'])
S['NotificationPreferenceSaved'] = obj({'kind': T('text'), 'in_app': T('bool'), 'email': T('bool'), 'updated_at': T('ts')}, ['kind', 'in_app', 'email'])
S['StaffNotification'] = obj({'id': T('uuid'), 'kind': T('text', example='events.dead_lettered'), 'severity': SEVERITY, 'subject_type': T('text'), 'subject_id': T('uuid'),
    'params': T('json'), 'created_at': T('ts'), 'read_at': NUL(T('ts'))}, ['id', 'kind', 'severity', 'subject_type', 'subject_id', 'created_at'])
ACCESS_SCOPES = ('support_read', 'event_replay', 'tenant_deletion')
GRANT_ST = ('requested', 'approved', 'expired', 'lapsed', 'refused', 'revoked')
S['StaffAccessRequest'] = obj({'tenant_id': T('uuid'), 'scopes': {'type': 'array', 'items': E(*ACCESS_SCOPES), 'minItems': 1, 'maxItems': 3},
    'reason': T('text', minLength=10, maxLength=1000), 'duration_minutes': T('int', minimum=15, maximum=240, description='At most 4 hours (NFR-SE-09)')},
    ['tenant_id', 'scopes', 'reason', 'duration_minutes'],
    'support_read: the customer\'s support summary; event_replay: its dead letters\' payloads and replay; tenant_deletion: scheduling its deletion.')
S['StaffAccessDecision'] = obj({'approve': T('bool'), 'reason': T('text', minLength=5, maxLength=500)}, ['approve', 'reason'])
S['StaffAccessGrant'] = obj({'id': T('uuid'), 'tenant_id': T('uuid'), 'tenant_name': T('text'), 'requested_by': T('uuid'), 'scopes': {'type': 'array', 'items': E(*ACCESS_SCOPES)},
    'reason': T('text'), 'duration_minutes': T('int'), 'requested_at': T('ts'), 'decided_by': NUL(T('uuid')), 'decided_at': NUL(T('ts')), 'decision_reason': NUL(T('text')),
    'starts_at': NUL(T('ts')), 'expires_at': NUL(T('ts')), 'revoked_by': NUL(T('uuid')), 'revoked_at': NUL(T('ts')), 'revoke_reason': NUL(T('text')), 'status': E(*GRANT_ST)},
    ['id', 'tenant_id', 'requested_by', 'scopes', 'reason', 'duration_minutes', 'requested_at', 'status'],
    'lapsed: not decided within 24 hours; expired: past expires_at. Never deleted.')
S['TenantStaffAccessGrant'] = obj({'id': T('uuid'), 'scopes': {'type': 'array', 'items': E(*ACCESS_SCOPES)}, 'reason': T('text'), 'duration_minutes': T('int'),
    'requested_at': T('ts'), 'decided_at': NUL(T('ts')), 'decision_reason': NUL(T('text')), 'starts_at': NUL(T('ts')), 'expires_at': NUL(T('ts')),
    'revoked_at': NUL(T('ts')), 'revoke_reason': NUL(T('text')), 'status': E(*GRANT_ST)}, ['id', 'scopes', 'reason', 'requested_at', 'status'],
    'THYRON staff access to the caller\'s tenant: what, why and for how long.')
S['TenantSupportSummary'] = obj({'tenant_id': T('uuid'), 'tenant': T('json'), 'workspaces': T('json'), 'memberships': T('json'), 'accounts': T('json'),
    'publishing_jobs_7d': T('json'), 'ai_tasks_7d': T('json'), 'open_incidents': T('json'), 'events': T('json')}, ['tenant_id'],
    'Counts and states only: no content, credentials or people\'s details.')
S['DeadLetter'] = obj({'id': T('uuid'), 'event_id': T('uuid'), 'tenant_id': NUL(T('uuid')), 'event_type': T('text'), 'aggregate_type': T('text'), 'aggregate_id': T('uuid'),
    'attempts': T('int'), 'last_error': NUL(T('text')), 'dead_at': T('ts'), 'status': E('open', 'replayed', 'discarded'), 'resolved_by': NUL(T('uuid')),
    'resolved_at': NUL(T('ts')), 'resolution_reason': NUL(T('text'))}, ['id', 'event_id', 'event_type', 'aggregate_type', 'aggregate_id', 'attempts', 'dead_at', 'status'])
S['DeadLetterPayload'] = obj({'id': T('uuid'), 'payload': T('json')}, ['id', 'payload'])
S['PublishingSuspension'] = obj({'suspended': T('bool'), 'reason': NUL(T('text')), 'suspended_at': NUL(T('ts')),
    'by_staff': T('bool', description='Suspended by THYRON; only THYRON lifts it')}, ['suspended', 'by_staff'])
S['PublishingSuspensionChange'] = obj({'suspended': T('bool'), 'reason': T('text', minLength=5, maxLength=500)}, ['suspended', 'reason'])
S['TenantPublishingSuspension'] = obj({'tenant_id': T('uuid'), 'suspended': T('bool'), 'reason': T('text'), 'by_staff': T('bool')}, ['tenant_id', 'suspended', 'reason', 'by_staff'])
S['SubjectSearch'] = obj({'email': T('text', format='email', maxLength=320), 'user_id': T('uuid'), 'name': T('text', minLength=3, maxLength=200,
    description='Searched in observation summaries (public-source monitoring)')}, (), 'At least one identifier.')
S['SubjectLocation'] = obj({'data_class': E(*DATA_CLASSES), 'table_name': T('text'), 'records': T('int'), 'ids': T('texts', description='At most 200')},
    ['data_class', 'table_name', 'records', 'ids'])
S['SubjectSearchResult'] = obj({'request_id': T('uuid'), 'action_id': T('uuid'), 'user_ids': T('texts'), 'results': {'type': 'array', 'items': ref('SubjectLocation')}},
    ['request_id', 'action_id', 'user_ids', 'results'])
S['SubjectExportRequest'] = obj({'email': T('text', format='email', maxLength=320), 'user_id': T('uuid')}, (), 'At least one identifier.')
S['SubjectExport'] = obj({'request_id': T('uuid'), 'format': E('jsonl'), 'records': T('int'), 'sha256': T('sha'),
    'body': T('text', description='JSON Lines: one {"table", "record"} object per line')}, ['request_id', 'format', 'records', 'sha256', 'body'])
S['SubjectErasureRequest'] = obj({'user_id': T('uuid'), 'confirm': {'type': 'boolean', 'enum': [True]}}, ['user_id', 'confirm'])
S['SubjectErasure'] = obj({'request_id': T('uuid'), 'user_id': T('uuid'), 'memberships_revoked': T('int'), 'invitations_erased': T('int'),
    'notifications_deleted': T('int'), 'preferences_deleted': T('int'), 'identity_anonymised': T('bool', description='False when the person belongs to another customer'),
    'kept': T('texts'), 'kept_reason': T('text')}, ['request_id', 'user_id', 'identity_anonymised'])
S['DsrAction'] = obj({'id': T('uuid'), 'action': E('located', 'exported', 'erased'), 'performed_by': T('uuid'), 'performed_at': T('ts'), 'summary': T('json')},
    ['id', 'action', 'performed_by', 'performed_at', 'summary'])
S['RetentionRun'] = obj({'id': T('uuid'), 'run_id': T('uuid'), 'data_class': E(*DATA_CLASSES), 'retention_days': NUL(T('int')), 'policy_id': NUL(T('uuid')),
    'action': E('delete', 'anonymise', 'archive', 'review', 'delegated', 'none'), 'eligible': T('int'), 'deleted': T('int'), 'anonymised': T('int'),
    'held': T('int', description='Kept under a legal hold'), 'ran_at': T('ts')}, ['id', 'run_id', 'data_class', 'action', 'eligible', 'deleted', 'anonymised', 'held', 'ran_at'],
    'review: 22 §4 deletes this class only after review; delegated: the intelligence maintenance round applies it.')
S['RetentionReview'] = obj({'id': T('uuid'), 'data_class': E(*DATA_CLASSES), 'cutoff': T('date'), 'eligible': T('int'), 'held': T('int'), 'raised_at': T('ts'),
    'updated_at': T('ts'), 'status': E('open', 'resolved'), 'resolved_by': NUL(T('uuid')), 'resolved_at': NUL(T('ts')), 'resolution': NUL(T('text'))},
    ['id', 'data_class', 'cutoff', 'eligible', 'status'])
S['RetentionReviewResolution'] = obj({'resolution': T('text', minLength=5, maxLength=2000)}, ['resolution'])
S['ReasonOnly'] = obj({'reason': T('text', minLength=5, maxLength=500)}, ['reason'])

ALL_CUSTOMERS = ['any_authenticated']
op('get', '/notifications', 'listNotifications', 'My notifications', 'Notifications', ALL_CUSTOMERS, lst=True, resp='Notification', ws=True, source=PO,
   query=[q('unread', T('bool'), 'Only unread (true) or read (false)')], desc='Newest first: the caller\'s own notices in the workspace they work in, and tenant-wide ones.')
op('get', '/notifications/summary', 'getNotificationSummary', 'Unread notification counts', 'Notifications', ALL_CUSTOMERS, resp='NotificationSummary', source=PO)
op('post', '/notifications/{notificationId}/read', 'markNotificationRead', 'Mark a notification read', 'Notifications', ALL_CUSTOMERS, resp='Notification', source=PO)
op('post', '/notifications/read-all', 'markAllNotificationsRead', 'Mark all my notifications read', 'Notifications', ALL_CUSTOMERS, resp='NotificationsMarked', source=PO)
op('get', '/notifications/preferences', 'listNotificationPreferences', 'My notification preferences', 'Notifications', ALL_CUSTOMERS, resp='NotificationPreference', arr=True,
   ws=False, source=PO, desc='Every kind, with its default and the caller\'s choice. Not paginated.')
op('put', '/notifications/preferences/{kind}', 'setNotificationPreference', 'Choose how a kind of notification arrives', 'Notifications', ALL_CUSTOMERS,
   body='NotificationPreferenceChange', resp='NotificationPreferenceSaved', ws=False, source=PO,
   desc='A mandatory kind cannot be switched off in the application (`409 notifications.mandatory`); an unknown kind is `409 notifications.kind_unknown`.')
paths['/notifications/preferences/{kind}']['put']['parameters'] = [p if p.get('name') != 'kind' else
    {'name': 'kind', 'in': 'path', 'required': True, 'schema': {'type': 'string', 'pattern': '^[a-z][a-z_]*(\\.[a-z_]+)+$'}} for p in paths['/notifications/preferences/{kind}']['put']['parameters']]
# Delivery reports from the deployment's e-mail provider (M19, migration 0041): signed by the provider, not a THYRON sign-in.
S['EmailDeliveryReport'] = {'type': 'object', 'additionalProperties': True,
    'description': 'The provider\'s event exactly as it sends it. FlyttMail (D-37): its WebhookEventPayload, `{object: "event", id, type, created_at, data}`, '
                   'where `data.email_id` is its message id and `data.tags` carries `thyron_delivery`, the id of the queued e-mail.'}
op('post', '/notifications/email-events', 'receiveEmailDeliveryReport', 'Receive a delivery report from the e-mail provider', 'Notifications', ['provider_signed'],
   body='EmailDeliveryReport', status='204', ws=False, source='M19',
   desc='Delivered, bounced, complained, failed and the like, recorded on the queued notification e-mail (newest report wins). No THYRON token: the request is '
        'authenticated by the provider\'s signature over the exact bytes of the body, checked as the provider signs. FlyttMail signs with Standard Webhooks: '
        '`webhook-signature: v1,<base64 HMAC-SHA256 of "<webhook-id>.<webhook-timestamp>.<body>">` with the deployment\'s `whsec_` secret; a timestamp more than '
        '`FLYTTMAIL_WEBHOOK_TOLERANCE_SECONDS` (default 300) from the clock is refused, and each `webhook-id` is applied once (a retry or replay is acknowledged '
        'and not applied again). Every refusal is the same `401 notifications.signature_invalid`, also where e-mail is not configured. Events THYRON does not '
        'track (opens, clicks, domain checks) are acknowledged. At most 256 KiB.')
_er = paths['/notifications/email-events']['post']
_er['security'] = []
_er['parameters'] = [{'$ref': '#/components/parameters/RequestId'},
    {'name': 'webhook-id', 'in': 'header', 'required': True, 'schema': {'type': 'string', 'maxLength': 200}, 'description': 'The provider\'s event id; the same on every retry'},
    {'name': 'webhook-timestamp', 'in': 'header', 'required': True, 'schema': {'type': 'string', 'pattern': '^[0-9]{1,12}$'}, 'description': 'Unix seconds when this attempt was signed'},
    {'name': 'webhook-signature', 'in': 'header', 'required': True, 'schema': {'type': 'string', 'pattern': '^v1,[A-Za-z0-9+/=]+( v1,[A-Za-z0-9+/=]+)*$'},
     'description': 'One or two (during a secret rotation) space-separated signatures'}]
_er['responses'] = OrderedDict([('204', {'description': 'Received (recorded, or acknowledged without change)', 'headers': {'X-Request-Id': {'$ref': '#/components/headers/X-Request-Id'}}}),
    ('401', {'$ref': '#/components/responses/Unauthorized'}), ('413', {'$ref': '#/components/responses/PayloadTooLarge'})])
STAFF_ALL = ['platform_super_admin', 'platform_operator', 'national_admin', 'commercial_admin']
op('get', '/global/notifications', 'listStaffNotifications', 'My staff notifications', 'Global', STAFF_ALL, lst=True, resp='StaffNotification', ws=False, staff=True,
   source=PO, query=[q('unread', T('bool'), 'Only unread (true) or read (false)')], desc='Dead letters, access requests and their decisions.')
op('get', '/global/notifications/summary', 'getStaffNotificationSummary', 'Unread staff notification counts', 'Global', STAFF_ALL, resp='NotificationSummary', ws=False,
   staff=True, source=PO)
op('post', '/global/notifications/{notificationId}/read', 'markStaffNotificationRead', 'Mark a staff notification read', 'Global', STAFF_ALL, resp='StaffNotification',
   ws=False, staff=True, source=PO)
op('post', '/global/notifications/read-all', 'markAllStaffNotificationsRead', 'Mark all my staff notifications read', 'Global', STAFF_ALL, resp='NotificationsMarked',
   ws=False, staff=True, source=PO)
PLAT = ['platform_super_admin', 'platform_operator']
op('post', '/global/access-grants', 'requestStaffAccess', 'Ask for just-in-time access to one customer', 'Global', PLAT, body='StaffAccessRequest', resp='StaffAccessGrant',
   status='201', ws=False, staff=True, source=PO, desc='At most 4 hours, for named purposes, with a reason (NFR-SE-09, THR-054). A second super administrator decides; '
   'refused when there is none (`409 global.access_no_approver`). The super administrators are notified.')
op('get', '/global/access-grants', 'listStaffAccessGrants', 'Just-in-time access requests and grants', 'Global', PLAT, lst=True, resp='StaffAccessGrant', ws=False, staff=True,
   source=PO, query=[q('status', E(*GRANT_ST), 'Filter'), q('tenant_id', T('uuid'), 'Filter')])
op('post', '/global/access-grants/{grantId}/decision', 'decideStaffAccess', 'Approve or refuse an access request', 'Global', ['platform_super_admin'],
   body='StaffAccessDecision', resp='StaffAccessGrant', ws=False, staff=True, source=PO,
   desc='Never by the requester (`403 global.two_person_rule`); once, within 24 hours (`409 global.access_not_open`). An approval starts the grant now and '
   'emits `compliance.staff_access.granted` to the customer.')
op('post', '/global/access-grants/{grantId}/revocation', 'revokeStaffAccess', 'End a live grant early', 'Global', PLAT, body='ReasonOnly', resp='StaffAccessGrant',
   ws=False, staff=True, source=PO, desc='By its holder or a super administrator.')
op('get', '/global/tenants/{tenantId}/support', 'getTenantSupportSummary', 'Support summary of one customer', 'Global', PLAT, resp='TenantSupportSummary', ws=False,
   staff=True, source=PO, desc='Needs the caller\'s live `support_read` grant (`403 global.access_grant_required`). Audited.')
op('get', '/global/dead-letters', 'listDeadLetters', 'Events the relay set aside', 'Global', PLAT, lst=True, resp='DeadLetter', ws=False, staff=True, source=PO,
   query=[q('status', E('open', 'replayed', 'discarded'), 'Filter')], desc='After the retry limit (NFR-RL-05, ALR-04). Metadata only.')
op('get', '/global/dead-letters/{deadLetterId}/payload', 'getDeadLetterPayload', 'The payload of a dead letter', 'Global', PLAT, resp='DeadLetterPayload', ws=False,
   staff=True, source=PO, desc='A customer\'s event needs the caller\'s live `event_replay` grant for that customer. Audited.')
op('post', '/global/dead-letters/{deadLetterId}/replay', 'replayDeadLetter', 'Deliver a dead letter again', 'Global', PLAT, body='ReasonOnly', resp='DeadLetter', ws=False,
   staff=True, source=PO, desc='From the start, before the later events of its aggregate; consumers are idempotent. A customer\'s event needs a live `event_replay` grant.')
op('post', '/global/dead-letters/{deadLetterId}/discard', 'discardDeadLetter', 'Discard a dead letter', 'Global', PLAT, body='ReasonOnly', resp='DeadLetter', ws=False,
   staff=True, source=PO, desc='Final; the event stays in the outbox, undelivered.')
op('put', '/global/tenants/{tenantId}/publishing-suspension', 'setTenantPublishingSuspension', 'Suspend or resume a customer\'s publishing', 'Global', PLAT,
   body='PublishingSuspensionChange', resp='TenantPublishingSuspension', ws=False, staff=True, source=PO,
   desc='Containment (spec 19 §9): stops activity and reads nothing, so it needs no grant. The customer cannot lift a THYRON suspension. '
   'Emits `organisation.tenant.publishing_suspended` or `organisation.tenant.publishing_resumed`.')
op('get', '/publishing/suspension', 'getPublishingSuspension', 'Whether publishing is suspended for the customer', 'Publishing', ALL_CUSTOMERS, resp='PublishingSuspension',
   ws=False, source=PO)
op('put', '/publishing/suspension', 'setPublishingSuspension', 'Suspend or resume all publishing for the customer', 'Publishing', ['tenant_owner'],
   body='PublishingSuspensionChange', resp='PublishingSuspension', ws=False, source=PO,
   desc='The customer\'s kill switch: no job is queued or started while it is on. A THYRON suspension is lifted only by THYRON (`403 publishing.suspended_by_staff`).')
op('post', '/compliance/data-subject-requests/{requestId}/subject-search', 'locateDataSubject', 'Locate the subject\'s data', 'Compliance', CO, body='SubjectSearch',
   resp='SubjectSearchResult', ws=False, source=PO, desc='Counts and record ids by data class, for a verified request in progress (`409 compliance.identity_unverified`). '
   'Recorded on the request; the identifiers are not written to the audit log.')
op('post', '/compliance/data-subject-requests/{requestId}/subject-export', 'exportDataSubject', 'Export the subject\'s records (JSON Lines)', 'Compliance', CO,
   body='SubjectExportRequest', resp='SubjectExport', ws=False, source=PO, desc='For access and portability requests (`409 compliance.dsr_type`). Recorded with its hash.')
op('post', '/compliance/data-subject-requests/{requestId}/erasure', 'eraseDataSubject', 'Erase the subject', 'Compliance', CO, body='SubjectErasureRequest',
   resp='SubjectErasure', ws=False, source=PO, desc='For erasure requests. Revokes the person\'s memberships, invitations, notices and preferences here and, if they belong '
   'to no other customer, removes their identity; approvals, publication records and the audit trail keep the pseudonymous id (spec 22 §4). Never the last tenant owner '
   '(`409 organisation.last_owner`). Emits `compliance.dsr.subject_erased`.')
op('get', '/compliance/data-subject-requests/{requestId}/actions', 'listDsrActions', 'Steps taken on a request', 'Compliance', CR, resp='DsrAction', arr=True, ws=False, source=PO)
op('get', '/compliance/retention-runs', 'listRetentionRuns', 'What the retention rounds did', 'Compliance', CR, lst=True, resp='RetentionRun', ws=False, source=PO,
   desc='One row per data class per nightly round (NFR-PR-04). Nothing under a legal hold is changed; it is counted as held.')
op('get', '/compliance/retention-reviews', 'listRetentionReviews', 'Data past its period awaiting review', 'Compliance', CR, resp='RetentionReview', arr=True, ws=False, source=PO,
   query=[q('open', T('bool'), 'Open (true) or resolved (false)')])
op('post', '/compliance/retention-reviews/{reviewId}/resolution', 'resolveRetentionReview', 'Resolve a retention review', 'Compliance', CO, body='RetentionReviewResolution',
   resp='RetentionReview', ws=False, source=PO)
op('get', '/compliance/staff-access-grants', 'listTenantStaffAccess', 'THYRON staff access to this tenant', 'Compliance', ['tenant_owner', 'compliance_officer', 'auditor'],
   resp='TenantStaffAccessGrant', arr=True, ws=False, source=PO, desc='Every request and grant, with its reason and period (NFR-SE-09).')

# ---------------------------------------------------------------- M21 E: mobile, collaboration and integrations (a file of its own)
import os as _os
exec(compile(open(_os.path.join(_os.path.dirname(_os.path.abspath(__file__)), 'openapi_m21_integrations.py')).read(), 'openapi_m21_integrations.py', 'exec'))
# M22 workstream A: the customer trust centre (a file of its own)
exec(compile(open(_os.path.join(_os.path.dirname(_os.path.abspath(__file__)), 'openapi_m22_trust.py')).read(), 'openapi_m22_trust.py', 'exec'))
# M22 B: customer-managed keys, control evidence and vulnerability disclosure (a file of its own)
exec(compile(open(_os.path.join(_os.path.dirname(_os.path.abspath(__file__)), 'openapi_m22_keys_evidence.py')).read(), 'openapi_m22_keys_evidence.py', 'exec'))
exec(compile(open(_os.path.join(_os.path.dirname(_os.path.abspath(__file__)), 'openapi_m22_reliability.py')).read(), 'openapi_m22_reliability.py', 'exec'))

# ---------------------------------------------------------------- document

# ---------------------------------------------------------------- M21 workstream C: content studio and media
SCW = ['tenant_owner', 'client_admin', 'editorial_manager', 'content_creator']
SCR = SCW + ['publishing_operator', 'auditor']
SDEC = ['editorial_manager']
C21 = 'editor (M21 workstream C, migrations 0048-0050)'
S['ContentDocument'] = obj({'type': E('doc'), 'schema': {'type': 'integer', 'const': 1},
    'blocks': {'type': 'array', 'maxItems': 2000, 'items': T('json', description='heading (level 1-3), paragraph, list_item (bullet or ordered), quote, table '
        '(header_row, rows of cells of inline runs), media (media_id, alt, caption) or footnote; inline runs are text (with marks bold, italic, link with an https '
        'or mailto href, claim with a claim_id) or footnote_ref')}}, ['type', 'schema', 'blocks'],
    'A version as a structured, sanitised document: never HTML. Control characters and bidirectional overrides are removed; links are https or mailto only.')
S['DraftState'] = obj({'reset': T('bool', description='With `after`: the draft was compacted past it; reload without `after`'), 'seq': T('int'),
    'state': T('text', description='The whole draft as one Yjs update, base64 (without `after`)'), 'document': ref('ContentDocument'),
    'status': T('text'), 'updates': {'type': 'array', 'items': obj({'seq': T('int'), 'update': T('text'), 'client_id': T('text'), 'author_id': NUL(T('uuid'))})},
    'presence': {'type': 'array', 'items': ref('DraftPresence')}}, ['reset', 'seq'])
S['DraftUpdate'] = obj({'client_id': T('text', pattern='^[A-Za-z0-9_-]{8,64}$'), 'update': T('text', description='A Yjs update, base64, at most 256 KiB')}, ['client_id', 'update'])
S['DraftUpdated'] = obj({'seq': T('int')}, ['seq'])
S['DraftPresenceIn'] = obj({'client_id': T('text', pattern='^[A-Za-z0-9_-]{8,64}$'), 'cursor': obj({'block_id': T('text'), 'offset': T('int', minimum=0)}, ['block_id', 'offset'])},
    ['client_id'])
S['DraftPresence'] = obj({'user_id': T('uuid'), 'display_name': T('text'), 'client_id': T('text'), 'cursor': NUL(T('json')), 'seen_at': T('ts')}, ['user_id', 'client_id', 'seen_at'])
S['DraftSave'] = obj({'title': T('text', maxLength=500), 'language': T('lang'), 'ai_generated': T('bool'), 'ai_task_id': T('uuid'), 'disclosure_label': T('text'),
    'template_id': T('uuid'), 'seq': T('int', minimum=0, description='Save the draft as it was at this update (the one the person saw)')}, ['language'])
S['ContentComment'] = obj({'id': RO(T('uuid')), 'asset_id': T('uuid'), 'version_id': NUL(T('uuid')), 'parent_id': NUL(T('uuid')), 'kind': E('comment', 'suggestion'),
    'anchor': NUL(T('json')), 'body': T('text'), 'suggested_text': NUL(T('text')), 'status': E('open', 'resolved', 'accepted', 'rejected'), 'created_by': NUL(T('uuid')),
    'author_name': NUL(T('text')), 'created_at': T('ts'), 'resolved_by': NUL(T('uuid')), 'resolved_at': NUL(T('ts')), 'resolution_note': NUL(T('text'))},
    ['id', 'asset_id', 'kind', 'body', 'status'])
S['ContentCommentCreate'] = obj({'kind': E('comment', 'suggestion'), 'version_id': T('uuid'), 'parent_id': T('uuid', description='A reply (one level)'),
    'anchor': obj({'block_id': T('text'), 'start': T('int', minimum=0), 'end': T('int', minimum=0), 'quote': T('text', maxLength=1000)}, ['block_id', 'start', 'end', 'quote']),
    'body': T('text', maxLength=4000), 'suggested_text': T('text', maxLength=20000)}, ['body'])
S['ContentCommentDecision'] = obj({'status': E('resolved', 'accepted', 'rejected', description='A comment is resolved; a suggestion accepted or rejected'),
    'resolution_note': T('text', maxLength=2000)}, ['status'])
S['ContentClaims'] = obj({'version_id': NUL(T('uuid')), 'claims': {'type': 'array', 'items': obj({'claim_id': T('text'), 'text': T('text'),
    'sources': {'type': 'array', 'items': obj({'source_id': T('uuid'), 'source_title': NUL(T('text')), 'source_url': NUL(T('text')), 'verification_status': T('text')})}})}},
    ['claims'])
S['ClaimSourceLink'] = obj({'version_id': T('uuid'), 'source_id': T('uuid')}, ['version_id', 'source_id'])
S['ClaimSource'] = obj({'id': T('uuid'), 'version_id': T('uuid'), 'claim_id': T('text'), 'source_id': T('uuid'), 'linked_by': NUL(T('uuid')), 'created_at': T('ts')},
    ['id', 'version_id', 'claim_id', 'source_id'])
S['PlatformPreviews'] = obj({'version_id': T('uuid'), 'previews': {'type': 'array', 'items': obj({'account_id': T('uuid'), 'platform_code': T('text'),
    'display_name': NUL(T('text')), 'text': T('text'), 'title': NUL(T('text')), 'characters': T('int'), 'counted_characters': T('int'), 'max_characters': NUL(T('int')),
    'links': {'type': 'array', 'items': T('json')}, 'media': {'type': 'array', 'items': T('json')}, 'devices': {'type': 'array', 'items': obj({'device': E('phone', 'desktop'),
    'visible_text': T('text'), 'folded': T('bool')})}, 'facts_verified': T('bool', description='False while the platform facts are not checked against its live documentation'),
    'problems': {'type': 'array', 'items': obj({'code': T('text'), 'detail': T('text'), 'blocking': T('bool')})}})}}, ['version_id', 'previews'])
S['StyleCheckRequest'] = obj({'version_id': T('uuid', description='Default: the latest version')})
S['StyleCheck'] = obj({'id': T('uuid'), 'version_id': T('uuid'), 'style_guide_id': T('uuid'), 'style_guide': T('json'), 'error_count': T('int'), 'warning_count': T('int'),
    'issues': {'type': 'array', 'items': T('json')}, 'metrics': T('json'), 'checked_by': NUL(T('uuid')), 'created_at': T('ts')}, ['id', 'version_id', 'error_count', 'warning_count'])
S['PlatformResult'] = obj({'job_id': T('uuid'), 'account_id': T('uuid'), 'platform_code': T('text'), 'display_name': NUL(T('text')), 'version_id': T('uuid'),
    'version_number': T('int'), 'job_status': T('text'), 'last_error': NUL(T('text')), 'correction_id': NUL(T('uuid')), 'created_at': T('ts'), 'receipt_id': NUL(T('uuid')),
    'external_post_id': NUL(T('text')), 'external_url': NUL(T('text')), 'published_at': NUL(T('ts')), 'takedown_status': NUL(T('text')), 'takedown_error': NUL(T('text')),
    'withdrawn_at': NUL(T('ts'))}, ['job_id', 'account_id', 'platform_code', 'job_status'])
S['CorrectionRepublish'] = obj({'account_ids': {'type': 'array', 'items': T('uuid'), 'maxItems': 50, 'description': 'Default: every account an earlier version was published to'},
    'take_down_earlier': T('bool', description='Default true: mark the earlier posts for takedown where the platform allows it')})
S['CorrectionRepublished'] = obj({'correction_id': T('uuid'), 'version_id': T('uuid'), 'results': {'type': 'array', 'items': obj({'account_id': T('uuid'),
    'job_id': NUL(T('uuid')), 'job': E('queued', 'existing', 'refused', 'not_created'), 'error': T('text'), 'takedowns': {'type': 'array', 'items': T('json')}})}},
    ['correction_id', 'version_id', 'results'])
TKINDS = ('template', 'message_block', 'holding_statement')
S['ContentTemplate'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'kind': E(*TKINDS), 'name': T('text'), 'scenario': NUL(T('text')), 'content_type': NUL(T('text')),
    'language': T('lang'), 'title': NUL(T('text')), 'document': ref('ContentDocument'), 'body': T('text'), 'status': E('draft', 'approved', 'retired'),
    'supersedes_id': NUL(T('uuid')), 'created_by': NUL(T('uuid')), 'approved_by': NUL(T('uuid')), 'approved_at': NUL(T('ts')), 'retired_by': NUL(T('uuid')),
    'retired_at': NUL(T('ts')), 'retired_reason': NUL(T('text')), 'content_sha256': T('sha'), 'created_at': T('ts')}, ['id', 'workspace_id', 'kind', 'name', 'language', 'status'])
S['ContentTemplateCreate'] = obj({'workspace_id': T('uuid'), 'kind': E(*TKINDS), 'name': T('text', maxLength=200), 'scenario': T('text', description='Required for a holding statement'),
    'content_type': E(*CTYPES), 'language': T('lang'), 'title': T('text', maxLength=500), 'document': ref('ContentDocument'), 'supersedes_id': T('uuid')},
    ['workspace_id', 'kind', 'name', 'language', 'document'])
S['ContentTemplateRetire'] = obj({'reason': T('text', minLength=5, maxLength=500)}, ['reason'])
S['StyleGuide'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'revision': T('int'), 'name': T('text'), 'rules': T('json'), 'created_by': NUL(T('uuid')), 'created_at': T('ts')},
    ['id', 'workspace_id', 'revision', 'name', 'rules'])
S['StyleGuideCreate'] = obj({'workspace_id': T('uuid'), 'name': T('text', maxLength=200), 'rules': T('json', description='max_sentence_words, max_paragraph_words, '
    'max_heading_chars, max_lix (per language tag), avoid ([{term, instead, reason, severity}]), require (per language tag)')}, ['workspace_id', 'name', 'rules'])
S['VariantGroupSummary'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'name': T('text'), 'variants': T('int'), 'created_by': NUL(T('uuid')), 'created_at': T('ts')}, ['id', 'name'])
S['VariantGroup'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'name': T('text'), 'created_by': NUL(T('uuid')), 'created_at': T('ts'),
    'variants': {'type': 'array', 'items': T('json')}, 'missing_languages': T('texts')}, ['id', 'name', 'variants'])
S['VariantGroupCreate'] = obj({'workspace_id': T('uuid'), 'name': T('text', maxLength=200)}, ['workspace_id', 'name'])
S['VariantAdd'] = obj({'asset_id': T('uuid'), 'language': T('lang', description='One of the tenant\'s configured languages')}, ['asset_id', 'language'])
S['VariantReview'] = obj({'group_id': T('uuid'), 'review_requests': {'type': 'array', 'items': obj({'asset_id': T('uuid'), 'language': T('lang'), 'version_id': T('uuid'),
    'review_request_id': T('uuid')})}}, ['group_id', 'review_requests'])
S['TenantLanguages'] = obj({'languages': T('texts', description='The national environment\'s default and additional languages; nothing is assumed')}, ['languages'])
S['MediaAsset'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'media_type': E('image', 'video', 'document'), 'mime_type': T('text'), 'title': T('text'),
    'alt_text': NUL(T('text')), 'tags': T('texts'), 'rights_holder': T('text'), 'licence': T('text'), 'rights_expires_at': NUL(T('ts')), 'rights_expired': T('bool'),
    'size_bytes': T('int'), 'width': NUL(T('int')), 'height': NUL(T('int')), 'duration_ms': NUL(T('int')), 'status': E('processing', 'ready', 'rejected', 'retired'),
    'rejection_reason': NUL(T('text')), 'retired_reason': NUL(T('text')), 'content_sha256': T('sha'), 'contains_personal_data': T('bool'), 'ai_generated': T('bool'),
    'disclosure_label': NUL(T('text')), 'uploaded_by': NUL(T('uuid')), 'created_at': T('ts'), 'updated_at': T('ts'), 'storage_key': T('text'),
    'renditions': {'type': 'array', 'items': T('json')}, 'captions': {'type': 'array', 'items': T('json')}}, ['id', 'workspace_id', 'media_type', 'title', 'status'])
S['MediaUpdate'] = obj({'title': T('text', maxLength=300), 'alt_text': T('text', maxLength=1000), 'tags': T('texts'), 'rights_holder': T('text'), 'licence': T('text'),
    'rights_expires_at': NUL(T('ts')), 'contains_personal_data': T('bool')})
S['MediaRetire'] = obj({'reason': T('text', minLength=5, maxLength=500)}, ['reason'])
S['MediaCaption'] = obj({'id': T('uuid'), 'media_id': T('uuid'), 'language': T('lang'), 'kind': E('captions', 'subtitles'), 'format': E('vtt'), 'cue_count': T('int'),
    'size_bytes': T('int'), 'content_sha256': T('sha'), 'created_by': NUL(T('uuid')), 'created_at': T('ts')}, ['id', 'media_id', 'language', 'kind'])
S['CampaignDetail'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'name': T('text'), 'objective': NUL(T('text')), 'attribution_statement': T('text'),
    'paid_advertising': T('bool'), 'sponsor_disclosure': NUL(T('text')), 'created_by': NUL(T('uuid')), 'created_at': T('ts'), 'plan': NUL(T('json')),
    'content': {'type': 'array', 'items': T('json')}}, ['id', 'workspace_id', 'name'])
S['CampaignPlanSet'] = obj({'objectives': {'type': 'array', 'maxItems': 20, 'items': obj({'text': T('text'), 'metric': E('impressions', 'engagements', 'reach', 'followers'),
    'target': T('num')}, ['text', 'metric'])}, 'audiences': {'type': 'array', 'maxItems': 20, 'items': obj({'name': T('text'), 'description': T('text')}, ['name'],
    'A group described in words: never a person or a list of people')}, 'starts_on': T('date'), 'ends_on': T('date'),
    'status': E('planned', 'active', 'completed', 'cancelled')}, ['objectives', 'audiences'])
S['CampaignContentLink'] = obj({'asset_id': T('uuid')}, ['asset_id'])
S['CampaignReport'] = obj({'campaign_id': T('uuid'), 'time_zone': T('text'), 'period': T('json'), 'totals': T('json', description='Per metric; null where no platform reported it'),
    'series': {'type': 'array', 'items': T('json')}, 'posts_by_platform': {'type': 'array', 'items': T('json')}, 'objectives': {'type': 'array', 'items': T('json')}},
    ['campaign_id', 'time_zone', 'totals', 'series', 'objectives'])
S['BestTimes'] = obj({'account_id': T('uuid'), 'time_zone': T('text'), 'days': T('int'), 'posts': T('int'), 'measured_posts': T('int'),
    'overall_median_engagements': NUL(T('num')), 'enough_data': T('bool'), 'min_posts_per_slot': T('int'), 'best': {'type': 'array', 'items': T('json')},
    'slots': {'type': 'array', 'items': T('json')}, 'explanation': T('json')}, ['account_id', 'time_zone', 'enough_data', 'best', 'slots', 'explanation'])
S['InboxItem'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'account_id': T('uuid'), 'platform_code': T('text'), 'account_name': NUL(T('text')),
    'platform_item_id': T('text'), 'kind': E('reply', 'mention', 'comment'), 'text': NUL(T('text')), 'author_handle': NUL(T('text', description='Personal data: removed at the end of retention')),
    'contains_personal_data': T('bool'), 'in_reply_to_post_id': NUL(T('text')), 'receipt_id': NUL(T('uuid')), 'received_at': T('ts'),
    'status': E('new', 'assigned', 'in_progress', 'answered', 'closed', 'dismissed'), 'assigned_to': NUL(T('uuid')), 'assignee_name': NUL(T('text')),
    'status_note': NUL(T('text')), 'reply_asset_id': NUL(T('uuid')), 'retention_until': T('ts'), 'anonymised_at': NUL(T('ts')), 'changed_by': NUL(T('uuid')),
    'updated_at': T('ts')}, ['id', 'account_id', 'kind', 'status'])
S['InboxSummary'] = obj({'by_status': T('json'), 'assigned_to_me': T('int')}, ['by_status', 'assigned_to_me'])
S['InboxItemUpdate'] = obj({'status': E('new', 'assigned', 'in_progress', 'answered', 'closed', 'dismissed'), 'assigned_to': NUL(T('uuid')),
    'status_note': T('text', description='Required to dismiss'), 'reply_asset_id': NUL(T('uuid'))})
S['InboxItemHandled'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'status': T('text'), 'assigned_to': NUL(T('uuid')), 'status_note': NUL(T('text')),
    'reply_asset_id': NUL(T('uuid')), 'changed_by': NUL(T('uuid')), 'updated_at': T('ts')}, ['id', 'status'])
S['PendingApproval'] = obj({'review_request_id': T('uuid'), 'asset_id': T('uuid'), 'version_id': T('uuid'), 'requested_by': NUL(T('uuid')), 'requested_by_name': NUL(T('text')),
    'note': NUL(T('text')), 'created_at': T('ts'), 'content_type': T('text'), 'workspace_id': T('uuid'), 'version_number': T('int'), 'title': NUL(T('text')),
    'excerpt': NUL(T('text')), 'language': T('lang'), 'content_sha256': T('sha', description='What the decision binds to'), 'ai_generated': T('bool'), 'media': T('int'),
    'unverified_sources': T('int')}, ['review_request_id', 'asset_id', 'version_id', 'content_sha256'])

def req_q(name, schema, desc):
    d = q(name, schema, desc); d['required'] = True; return d
def text_param(path, method, name, pattern):
    for prm in paths[path][method]['parameters']:
        if prm.get('name') == name: prm['schema'] = {'type': 'string', 'pattern': pattern}
def binary_body(path, method='post'):
    paths[path][method]['requestBody'] = {'required': True, 'content': {'application/octet-stream': {'schema': {'type': 'string', 'format': 'binary'}}}}
def binary_response(path, method='get'):
    paths[path][method]['responses']['200'] = {'description': 'The file, with its sniffed type, nosniff and a sandboxing content security policy',
        'content': {'*/*': {'schema': {'type': 'string', 'format': 'binary'}}}}

op('get', '/content/{contentId}/draft', 'getContentDraft', 'The working draft (co-editing)', 'Content', SCR, module='comms_ops', resp='DraftState', source=C21,
   query=[q('after', T('int', minimum=0), 'Only the updates after this sequence number (polling)')],
   desc='The draft is a Yjs document shared by every editor: updates are appended in the database, so every API replica serves the same draft through any '
        'proxy. The first editor to open it seeds it from the latest version. Saving it writes an immutable version; approvals bind to versions, never to the draft.')
op('post', '/content/{contentId}/draft/updates', 'appendContentDraftUpdate', 'Send a change to the draft', 'Content', SCW, module='comms_ops', body='DraftUpdate',
   resp='DraftUpdated', status='201', source=C21, desc='Refused (422) when the update is not a valid change of the draft or makes it too long.')
op('put', '/content/{contentId}/draft/presence', 'heartbeatContentDraft', 'Who else is editing', 'Content', SCW, module='comms_ops', body='DraftPresenceIn',
   resp='DraftPresence', arr=True, source=C21, desc='A heartbeat with the caller\'s position (a block and an offset, never text); returns who was seen in the last minute.')
op('post', '/content/{contentId}/draft/versions', 'saveContentDraft', 'Save the draft as a new version', 'Content', SCW, module='comms_ops', body='DraftSave',
   resp='ContentVersion', status='201', source=C21, desc='Validates and sanitises the draft\'s document; refused with 409 `content.media_not_ready`, `media.rights_expired` '
        'or `content.alt_text_required` for media that cannot be published. Emits `content.version.created`.')
op('get', '/content/{contentId}/comments', 'listContentComments', 'Comments and suggestions', 'Content', SCR, module='comms_ops', resp='ContentComment', arr=True,
   source=C21, query=[q('status', E('open', 'resolved', 'accepted', 'rejected'), 'Filter')])
op('post', '/content/{contentId}/comments', 'addContentComment', 'Comment on or suggest a change to text', 'Content', SCW, module='comms_ops', body='ContentCommentCreate',
   resp='ContentComment', status='201', source=C21, desc='Anchored to a span of a block. Open comments and suggestions block a review request (409 `editorial.comments_open`).')
op('patch', '/content/{contentId}/comments/{commentId}', 'decideContentComment', 'Resolve a comment, accept or reject a suggestion', 'Content', SCW, module='comms_ops',
   body='ContentCommentDecision', resp='ContentComment', source=C21, desc='Final: a decision never changes. Accepting records the decision; the editor applies the text in the draft.')
op('get', '/content/{contentId}/claims', 'listContentClaims', 'Claims and their sources', 'Content', SCR, module='comms_ops', resp='ContentClaims', source=C21,
   query=[q('version_id', T('uuid'), 'Default: the latest version')], desc='Every marked claim must be linked to a source before review and approval (`editorial.claims_unsourced`).')
op('post', '/content/{contentId}/claims/{claimId}/sources', 'linkClaimSource', 'Link a claim to a source', 'Content', SCW, module='comms_ops', body='ClaimSourceLink',
   resp='ClaimSource', status='201', source=C21, desc='A source of the same version; only while the item is a draft.')
text_param('/content/{contentId}/claims/{claimId}/sources', 'post', 'claimId', '^[A-Za-z0-9_-]{4,64}$')
op('delete', '/content/{contentId}/claims/{claimId}/sources/{sourceId}', 'unlinkClaimSource', 'Remove a claim\'s source', 'Content', SCW, module='comms_ops', status='204',
   source=C21, query=[req_q('version_id', T('uuid'), 'The version')])
text_param('/content/{contentId}/claims/{claimId}/sources/{sourceId}', 'delete', 'claimId', '^[A-Za-z0-9_-]{4,64}$')
op('get', '/content/{contentId}/previews', 'getPlatformPreviews', 'Previews per connected account, phone and desktop', 'Content', SCR, module='comms_ops',
   resp='PlatformPreviews', source=C21, query=[q('version_id', T('uuid'), 'Default: the latest version'), q('campaign_id', T('uuid'), 'Include the campaign\'s attribution')],
   desc='From the platform profiles\' limits and the configured connectors: the text as published, where it folds, how links appear, which media are published, '
        'and what would stop publication. Nothing is sent to a platform.')
op('post', '/content/{contentId}/style-checks', 'runStyleCheck', 'Check a version against the style guide', 'Content', SCW, module='comms_ops', body='StyleCheckRequest',
   resp='StyleCheck', status='201', source=C21, desc='Deterministic (no AI). AI suggestions are a separate AI task (`editorial_check`) where AI is configured.')
op('get', '/content/{contentId}/style-checks', 'listStyleChecks', 'Style checks of an item', 'Content', SCR, module='comms_ops', resp='StyleCheck', arr=True, source=C21)
op('get', '/content/{contentId}/platform-results', 'listPlatformResults', 'Results at each platform', 'Content', SCR, module='comms_ops', resp='PlatformResult', arr=True,
   source=C21, desc='Every publishing job of the item with its post and takedown status: the per-platform result of a withdrawal or a correction.')
op('post', '/content/{contentId}/corrections/{correctionId}/republish', 'republishCorrection', 'Publish a correction everywhere in one action', 'Content',
   ['publishing_operator'], module='comms_ops', body='CorrectionRepublish', resp='CorrectionRepublished', status='202', idem=True, source=C21,
   desc='For an approved correction: queues the corrected version, with the correction\'s public notice, to every account an earlier version was published to, and marks '
        'the earlier posts for takedown where the platform allows it. Returns a result per account.')
op('get', '/content-templates', 'listContentTemplates', 'Templates, message blocks and holding statements', 'Content', SCR, module='comms_ops', lst=True,
   resp='ContentTemplate', source=C21, query=[q('kind', E(*TKINDS), 'Filter'), q('status', E('draft', 'approved', 'retired'), 'Filter'), q('scenario', T('text'), 'Search the scenario')])
op('get', '/content-templates/{templateId}', 'getContentTemplate', 'Read a template', 'Content', SCR, module='comms_ops', resp='ContentTemplate', source=C21)
op('post', '/content-templates', 'createContentTemplate', 'Write a template', 'Content', SCW, module='comms_ops', body='ContentTemplateCreate', resp='ContentTemplate',
   status='201', source=C21, desc='A holding statement names its crisis scenario. Content made from an approved template still goes through review and approval.')
op('post', '/content-templates/{templateId}/approve', 'approveContentTemplate', 'Approve a template', 'Content', SDEC, module='comms_ops', resp='ContentTemplate', source=C21,
   desc='By a person holding approval.decide who did not write it; retires the template it supersedes.')
op('post', '/content-templates/{templateId}/retire', 'retireContentTemplate', 'Retire a template', 'Content', SDEC + ['client_admin', 'tenant_owner'], module='comms_ops',
   body='ContentTemplateRetire', resp='ContentTemplate', source=C21)
op('get', '/style-guides', 'listStyleGuides', 'The current style guide of each workspace', 'Content', SCR, module='comms_ops', resp='StyleGuide', arr=True, source=C21,
   query=[q('workspace_id', T('uuid'), 'One workspace')])
op('post', '/style-guides', 'reviseStyleGuide', 'Write a new revision of the style guide', 'Content', ['editorial_manager', 'client_admin', 'tenant_owner'], module='comms_ops',
   body='StyleGuideCreate', resp='StyleGuide', status='201', source=C21)
op('get', '/content-variants', 'listVariantGroups', 'Language variant groups', 'Content', SCR, module='comms_ops', lst=True, resp='VariantGroupSummary', source=C21)
op('get', '/content-variants/languages', 'listTenantLanguages', 'The tenant\'s configured languages', 'Content', SCR, module='comms_ops', resp='TenantLanguages', source=C21)
op('get', '/content-variants/{groupId}', 'getVariantGroup', 'A group of language variants', 'Content', SCR, module='comms_ops', resp='VariantGroup', source=C21)
op('post', '/content-variants', 'createVariantGroup', 'Link items as language variants', 'Content', SCW, module='comms_ops', body='VariantGroupCreate', resp='VariantGroup',
   status='201', source=C21)
op('post', '/content-variants/{groupId}/variants', 'addVariant', 'Add a language variant', 'Content', SCW, module='comms_ops', body='VariantAdd', resp='VariantGroup',
   status='201', source=C21, desc='One item per configured language; only drafts join. Nothing is translated automatically (the translation provider is an open owner decision).')
op('post', '/content-variants/{groupId}/review-requests', 'requestVariantsReview', 'Ask for review of every variant together', 'Content', SCW, module='comms_ops',
   resp='VariantReview', status='201', source=C21, desc='One transaction: a variant is never reviewed alone (409 `editorial.variants_not_together`).')
op('get', '/media', 'listMedia', 'The media library', 'Content', SCR, module='comms_ops', lst=True, resp='MediaAsset', source=C21,
   query=[q('tag', T('text'), 'Filter'), q('media_type', E('image', 'video', 'document'), 'Filter'), q('status', E('processing', 'ready', 'rejected', 'retired'), 'Filter'),
          q('q', T('text'), 'Search title and alternative text')])
op('get', '/media/{mediaId}', 'getMedia', 'Read a media file\'s record', 'Content', SCR, module='comms_ops', resp='MediaAsset', source=C21)
op('post', '/media', 'uploadMedia', 'Upload a media file', 'Content', SCW, module='comms_ops', resp='MediaAsset', status='201', source=C21,
   errors=('400', '401', '403', '404', '413', '415', '422', '429'),
   query=[req_q('workspace_id', T('uuid'), 'The workspace'), req_q('title', T('text'), 'Title'), q('alt_text', T('text'), 'Required for images and videos'),
          req_q('rights_holder', T('text'), 'Who holds the rights'), req_q('licence', T('text'), 'Under which licence'), q('rights_expires_at', T('ts'), 'When the rights end'),
          q('tags', T('text'), 'Comma-separated'), q('contains_personal_data', E('true', 'false'), 'Flag personal data (people shown or named)'),
          q('ai_generated', E('true', 'false'), 'Made with AI'), q('disclosure_label', T('text'), 'Required for AI-generated media')],
   desc='The body is the file (`application/octet-stream`, at most MEDIA_MAX_BYTES). The type is read from the bytes: JPEG, PNG, WebP, MP4, WebM or PDF only (415 '
        '`media.type_not_accepted`); a PDF with active content is refused (422 `media.active_content`). Stored in the tenant\'s object store; the media worker then '
        'measures it, removes its metadata and makes the renditions.')
binary_body('/media')
op('patch', '/media/{mediaId}', 'describeMedia', 'Change a media file\'s description, tags or rights', 'Content', SCW, module='comms_ops', body='MediaUpdate', resp='MediaAsset', source=C21)
op('post', '/media/{mediaId}/retire', 'retireMedia', 'Retire a media file', 'Content', SCW, module='comms_ops', body='MediaRetire', resp='MediaAsset', source=C21,
   desc='A retired file can no longer be placed, and an item using it cannot be submitted or approved.')
op('get', '/media/{mediaId}/file', 'getMediaFile', 'The file or one of its renditions', 'Content', SCR, module='comms_ops', source=C21,
   query=[q('rendition', T('text', pattern='^[a-z][a-z0-9_]{1,40}$'), 'web, or a platform code')])
binary_response('/media/{mediaId}/file')
op('post', '/media/{mediaId}/captions', 'addMediaCaptions', 'Add captions or subtitles to a video', 'Content', SCW, module='comms_ops', resp='MediaCaption', status='201',
   source=C21, errors=('400', '401', '403', '404', '413', '415', '422', '429'),
   query=[req_q('language', T('lang'), 'One of the tenant\'s configured languages'), q('kind', E('captions', 'subtitles'), 'Default captions')],
   desc='WebVTT or SubRip (`application/octet-stream`, at most 2 MiB), stored as clean WebVTT: timings checked, markup removed.')
binary_body('/media/{mediaId}/captions')
op('get', '/media/{mediaId}/captions/{captionId}/file', 'getMediaCaptionFile', 'A captions file (WebVTT)', 'Content', SCR, module='comms_ops', source=C21)
binary_response('/media/{mediaId}/captions/{captionId}/file')
PLAN = ['publishing_operator', 'editorial_manager', 'client_admin', 'tenant_owner']
op('get', '/publishing/campaigns/{campaignId}', 'getCampaign', 'A campaign with its plan and content', 'Publishing', PLAN + ['analyst', 'auditor'], module='comms_ops',
   resp='CampaignDetail', source=C21)
op('put', '/publishing/campaigns/{campaignId}/plan', 'planCampaign', 'Set the campaign\'s objectives, audiences and dates', 'Publishing', PLAN, module='comms_ops',
   body='CampaignPlanSet', resp='CampaignDetail', source=C21, desc='Audiences are groups described in words; nothing identifying a person is accepted (spec 09).')
op('post', '/publishing/campaigns/{campaignId}/content', 'linkCampaignContent', 'Link content to the campaign', 'Publishing', PLAN, module='comms_ops',
   body='CampaignContentLink', resp='CampaignDetail', status='201', source=C21)
op('get', '/publishing/campaigns/{campaignId}/report', 'getCampaignReport', 'Measured results of the campaign', 'Publishing', PLAN + ['analyst', 'auditor'], module='analytics',
   resp='CampaignReport', source=C21, query=[req_q('time_zone', T('text'), 'IANA time zone the days are counted in (no default)')],
   desc='From the metrics the platforms reported for the workspace\'s own accounts and the campaign\'s posts; a metric no platform reported is null.')
op('get', '/analytics/best-times', 'getBestTimes', 'When posts on an account did best', 'Analytics', ['analyst', 'editorial_manager', 'publishing_operator'], module='analytics',
   resp='BestTimes', source=C21, query=[req_q('account_id', T('uuid'), 'The official account'), req_q('time_zone', T('text'), 'IANA time zone (no default)'),
   q('days', T('int', minimum=14, maximum=730), 'How far back (default 180)')],
   desc='Median engagements in the week after publication of the account\'s own posts, by weekday and hour; a slot is suggested only with at least three posts. '
        'Where the data is too thin the answer says so.')
INB = ['publishing_operator', 'editorial_manager', 'content_creator', 'client_admin', 'tenant_owner']
op('get', '/inbox', 'listInbox', 'Replies and mentions of the official accounts', 'Accounts', INB + ['auditor'], module='comms_ops', lst=True, resp='InboxItem', source=C21,
   query=[q('status', E('new', 'assigned', 'in_progress', 'answered', 'closed', 'dismissed'), 'Filter'), q('account_id', T('uuid'), 'Filter'),
          q('assigned', E('me'), 'Only items assigned to the caller')],
   desc='Only what the platforms\' official APIs report for the institution\'s own accounts; the author is the public handle, removed at the end of retention.')
op('get', '/inbox/summary', 'getInboxSummary', 'Inbox counts', 'Accounts', INB + ['auditor'], module='comms_ops', resp='InboxSummary', source=C21)
op('patch', '/inbox/{itemId}', 'handleInboxItem', 'Assign or move an inbox item', 'Accounts', INB, module='comms_ops', body='InboxItemUpdate', resp='InboxItemHandled',
   source=C21, desc='Assignees are members of the workspace; dismissing says why; what the platform reported never changes.')
op('get', '/approvals/pending', 'listPendingApprovals', 'Decisions waiting for the caller', 'Content', SDEC, module='comms_ops', lst=True, resp='PendingApproval', source=C21,
   desc='Open review requests the caller may decide (not their own), with the exact version and hash. The decision is POST /content/{contentId}/approvals, '
        'which asks for a recent sign-in (step-up, `401 auth.mfa_required` with max_age).')

# ---------------------------------------------------------------- M22 E: customer success and commercial (a file of its own)
exec(compile(open(_os.path.join(_os.path.dirname(_os.path.abspath(__file__)), 'openapi_m22_success.py')).read(), 'openapi_m22_success.py', 'exec'))

doc = OrderedDict()
doc['openapi'] = '3.1.0'
doc['info'] = {
    'title': 'THYRON Platform API',
    'version': '1.0.0',
    'summary': 'Versioned REST API of the THYRON platform.',
    'description': (
        'Contract for implementation of the THYRON Platform API (specification 07). Paths are relative to the server URL, which ends in `/api/v1`.\n\n'
        '**Conventions**\n\n'
        '- Every success response is an envelope `{ "data": ..., "meta": { "request_id", "next_cursor", "has_more" } }`.\n'
        '- Every error is `application/problem+json` (RFC 9457) with a stable `code`.\n'
        '- Collections use cursor pagination (`cursor`, `limit`); `meta.next_cursor` is null on the last page.\n'
        '- Send `X-Request-Id` to correlate; the server echoes or assigns one.\n'
        '- Workspace-scoped operations need `X-Workspace-Id`; the server checks it against the caller\'s memberships and sets the database session context from it. Tenant identity always comes from the token, never from a parameter.\n'
        '- `Idempotency-Key` is required where an operation declares it (creating publishing jobs, generating a report, requesting a data export); a retry with the same key returns the original result. Other creating operations (AI tasks, evidence, case exports, collection tasks) do not yet take one, so a client must not retry them blindly.\n'
        '- `x-thyron-roles` lists the roles that may call an operation (`any_authenticated` means any signed-in member; `signed_in` means any person signed in to the customer identity provider, with no membership needed); `x-thyron-module` names the licensed module the tenant needs. Both are enforced by the server and, for modules, again by the database.\n'
        '- `x-thyron-source` records where an operation comes from: `F` (Global Architecture Specification 2.0 catalogue), `C` (Baseline 1.0 bodies) or `editor` (added to close a gap recorded in specification 07 section 5).\n'
        '- Rate limits are reported with `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset`; a 429 carries `Retry-After`.\n'
        '- Deprecation: an operation is marked `deprecated: true` and announced with `Deprecation` and `Sunset` headers at least 12 months before removal.'
    ),
    'contact': {'name': 'THYRON platform engineering'},
    'license': {'name': 'Proprietary', 'identifier': 'LicenseRef-THYRON-Proprietary'},
}
doc['servers'] = [{'url': 'https://api.{region}.thyron.example/api/v1', 'description': 'Vendor-operated regional endpoint (placeholder host)',
                   'variables': {'region': {'default': 'eu', 'description': 'Data region of the national environment'}}}]
doc['security'] = [{'bearerAuth': []}, {'oidc': []}]
doc['tags'] = [{'name': n, 'description': d} for n, d in [
    ('Global', 'Global control plane catalogues'), ('National', 'National environments and jurisdiction profiles'),
    ('Organisation', 'Tenants, organisations, hierarchy, workspaces and memberships'), ('Accounts', 'Official account control plane'),
    ('Content', 'Content, versions, sources and editorial decisions'), ('AI', 'AI tasks (drafts for human review)'),
    ('Publishing', 'Campaigns and publishing jobs'), ('Analytics', 'Aggregated analytics and reports'),
    ('Commercial', 'Contracts, licences, entitlements, usage and milestones (read and accept)'),
    ('Intelligence', 'Lawfully authorised intelligence, cases, evidence and incidents'),
    ('Compliance', 'Audit, compliance cases, data subject rights, legal holds and data export'),
    ('Notifications', 'The caller\'s notifications and their preferences')]]
doc['paths'] = paths
problem = {'application/problem+json': {'schema': ref('Problem')}}
doc['components'] = {
    'securitySchemes': {
        'bearerAuth': {'type': 'http', 'scheme': 'bearer', 'bearerFormat': 'JWT', 'description': 'OIDC access token from the tenant\'s identity provider'},
        'staffBearer': {'type': 'http', 'scheme': 'bearer', 'bearerFormat': 'JWT',
                        'description': 'OIDC access token from THYRON\'s own staff identity provider (global control plane). Customer tokens are refused.'},
        'oidc': {'type': 'openIdConnect', 'openIdConnectUrl': 'https://id.{region}.thyron.example/.well-known/openid-configuration'},
    },
    'parameters': {
        'RequestId': {'name': 'X-Request-Id', 'in': 'header', 'required': False, 'schema': {'type': 'string', 'maxLength': 128}, 'description': 'Correlation id'},
        'WorkspaceId': {'name': 'X-Workspace-Id', 'in': 'header', 'required': False, 'schema': T('uuid'),
                        'description': 'Workspace for workspace-scoped operations; omitted by tenant-scoped roles'},
        'IdempotencyKey': {'name': 'Idempotency-Key', 'in': 'header', 'required': True, 'schema': {'type': 'string', 'minLength': 8, 'maxLength': 128},
                           'description': 'Unique per logical request; kept for 24 hours'},
        'Cursor': {'name': 'cursor', 'in': 'query', 'required': False, 'schema': {'type': 'string'}, 'description': 'Opaque cursor from meta.next_cursor'},
        'Limit': {'name': 'limit', 'in': 'query', 'required': False, 'schema': {'type': 'integer', 'minimum': 1, 'maximum': 200, 'default': 50}},
    },
    'headers': {
        'X-Request-Id': {'schema': {'type': 'string'}, 'description': 'Correlation id of this request'},
        'RateLimit-Limit': {'schema': {'type': 'integer'}, 'description': 'Requests allowed in the current window'},
        'RateLimit-Remaining': {'schema': {'type': 'integer'}, 'description': 'Requests left in the current window'},
        'RateLimit-Reset': {'schema': {'type': 'integer'}, 'description': 'Seconds until the window resets'},
        'Retry-After': {'schema': {'type': 'integer'}, 'description': 'Seconds to wait before retrying'},
        'Location': {'schema': {'type': 'string', 'format': 'uri-reference'}, 'description': 'URL of the created resource'},
    },
    'responses': {
        'BadRequest': {'description': 'Malformed request', 'content': problem},
        'Unauthorized': {'description': 'Missing or invalid token', 'content': problem},
        'Forbidden': {'description': 'Role, module licence, two-person rule or legal authorisation refused the operation', 'content': problem},
        'NotFound': {'description': 'Not found, or not visible to the caller', 'content': problem},
        'Conflict': {'description': 'State conflict, or Idempotency-Key reused with a different body', 'content': problem},
        'Unprocessable': {'description': 'Validation or business-rule failure', 'content': problem},
        'TooManyRequests': {'description': 'Rate limit exceeded', 'headers': {'Retry-After': {'$ref': '#/components/headers/Retry-After'}}, 'content': problem},
        'PayloadTooLarge': {'description': 'The body, or the package it would build, is larger than allowed', 'content': problem},
        'UnsupportedMediaType': {'description': 'The body is not of the required media type', 'content': problem},
    },
    'schemas': S,
}
m21_document(doc)
m22_document(doc)

class D(yaml.SafeDumper):
    def ignore_aliases(self, data): return True
D.add_representer(OrderedDict, lambda d, o: d.represent_mapping('tag:yaml.org,2002:map', o.items()))
def str_rep(d, s):
    if '\n' in s: return d.represent_scalar('tag:yaml.org,2002:str', s, style='|')
    return d.represent_scalar('tag:yaml.org,2002:str', s)
D.add_representer(str, str_rep)
out = sys.argv[1]
with open(out, 'w') as f:
    f.write('# THYRON Platform API, version 1. Contract for implementation (specification 07).\n'
            '# Generated from the specification and database/migrations; edit with care and re-validate (see ../README.md).\n')
    yaml.dump(doc, f, Dumper=D, sort_keys=False, allow_unicode=True, width=140)
# The public API alone, for its rendered docs and the SDKs (M21).
with open(_os.path.join(_os.path.dirname(out), 'thyron-public-api-v1.yaml'), 'w') as f:
    f.write('# THYRON Public API, v1 preview: the operations of thyron-api-v1.yaml a workspace API key may call.\n'
            '# Generated by tools/generate_openapi.py; do not edit (see ../README.md).\n')
    yaml.dump(public_document(doc), f, Dumper=D, sort_keys=False, allow_unicode=True, width=140)
n = sum(len(v) for v in paths.values())
print('paths', len(paths), 'operations', n, 'schemas', len(S))
