# M21 workstream E: mobile, collaboration and integrations (migrations 0054-0056).
# Executed by generate_openapi.py in its own namespace (op, q, S, paths, T, E, NUL, RO, ref, obj, ERR),
# so these operations sit with the rest of the contract; kept in a file of their own to keep the
# generator's main file readable. Edit here, then regenerate.
M21 = 'M21 (migrations 0054-0056; review items 186-200)'
MEMBER = ['any_authenticated']
INC_READ = ['incident_coordinator', 'analyst', 'auditor', 'case_investigator', 'compliance_officer', 'tenant_owner']
INC_WRITE = ['incident_coordinator', 'analyst', 'case_investigator']
CASE_READ = ['case_investigator', 'evidence_custodian', 'analyst', 'auditor', 'compliance_officer']
CASE_WRITE = ['case_investigator', 'evidence_custodian', 'analyst']
MEET_WRITE = ['incident_coordinator', 'case_investigator']
ADMINS = ['client_admin', 'tenant_owner']
API_SCOPES = ['alerts:read', 'incidents:read', 'cases:read', 'publications:read']
REASON = T('text', minLength=5, maxLength=500)

def credential(path, method, kind, security):
    o = paths[path][method]
    o['x-thyron-credential'] = kind
    o['security'] = security

def raw_response(path, method, status, media, desc, schema=None):
    o = paths[path][method]
    hdr = {'X-Request-Id': {'$ref': '#/components/headers/X-Request-Id'}}
    o['responses'][status] = {'description': desc, 'headers': hdr, 'content': {media: {'schema': schema or {'type': 'string'}}}}

# ------------------------------------------------ team channels, meetings and minutes
S['ChannelMessage'] = obj({'id': RO(T('uuid')), 'incident_id': NUL(T('uuid')), 'case_id': NUL(T('uuid')), 'author_id': NUL(T('uuid')), 'author_name': NUL(T('text')),
    'author_kind': E('person', 'automation', 'system'), 'body': T('text', maxLength=4000), 'mentions': {'type': 'array', 'items': T('uuid')}, 'created_at': RO(T('ts'))},
    ['id', 'author_kind', 'body', 'created_at'], 'A message in an incident\'s or a case\'s recorded team channel: never edited or deleted, kept as long as its subject.')
S['ChannelMessageCreate'] = obj({'body': T('text', minLength=1, maxLength=4000), 'mentions': {'type': 'array', 'maxItems': 20, 'items': T('uuid'),
    'description': 'People mentioned; each must be able to see the subject (else `422 collaboration.mention_invalid`) and is notified.'}}, ['body'])
S['Meeting'] = obj({'id': RO(T('uuid')), 'incident_id': T('uuid'), 'title': T('text'), 'join_url': T('text', format='uri'), 'starts_at': T('ts'), 'ends_at': NUL(T('ts')),
    'status': E('scheduled', 'held', 'cancelled'), 'created_by': T('uuid'), 'created_at': RO(T('ts')),
    'latest_minutes': NUL({'type': 'object', 'additionalProperties': True})}, ['id', 'incident_id', 'title', 'join_url', 'starts_at', 'status'],
    'A meeting link on an incident. THYRON stores the link only; it hosts no meeting.')
S['MeetingCreate'] = obj({'title': T('text', minLength=3, maxLength=200), 'join_url': T('text', format='uri', pattern='^https://', maxLength=2000), 'starts_at': T('ts'),
    'ends_at': T('ts')}, ['title', 'join_url', 'starts_at'])
S['MeetingUpdate'] = obj({'status': E('held', 'cancelled')}, ['status'])
S['MeetingMinutes'] = obj({'id': RO(T('uuid')), 'meeting_id': T('uuid'), 'version': T('int', minimum=1), 'body': T('text'), 'recorded_by': T('uuid'), 'recorded_at': RO(T('ts'))},
    ['id', 'meeting_id', 'version', 'body'], 'A version of a meeting\'s minutes; every version is kept.')
S['MeetingMinutesCreate'] = obj({'body': T('text', minLength=1, maxLength=20000)}, ['body'])
EXPORT_FMT = q('format', E('csv', 'json'), 'csv or json (required)')
for subj, base, read, write in (('Incident', '/intelligence/incidents/{incidentId}', INC_READ, INC_WRITE), ('Case', '/intelligence/cases/{caseId}', CASE_READ, CASE_WRITE)):
    op('get', f'{base}/channel', f'list{subj}ChannelMessages', f'The {subj.lower()}\'s team channel', 'Intelligence', read, resp='ChannelMessage', arr=True, source=M21,
       query=[q('since', T('ts'), 'Only messages after this time'), {'$ref': '#/components/parameters/Limit'}],
       desc='Oldest first. Only people who can see the ' + subj.lower() + ' (need to know); guests never see channels.')
    op('post', f'{base}/channel', f'post{subj}ChannelMessage', f'Post to the {subj.lower()}\'s team channel', 'Intelligence', write, body='ChannelMessageCreate',
       resp='ChannelMessage', source=M21, desc='Recorded and audited; mentioned people are notified. Live listeners get the message id.')
    op('get', f'{base}/channel/stream', f'stream{subj}Channel', f'Live updates of the {subj.lower()}\'s channel', 'Intelligence', read, source=M21,
       desc='Server-sent events: `ready`, `message` (data: `{id, at}`, the new message\'s id only; fetch it with the list) and `heartbeat` every 25 s.')
    raw_response(f'{base}/channel/stream', 'get', '200', 'text/event-stream', 'An event stream')
    op('get', f'{base}/channel/export', f'export{subj}Channel', f'Export the {subj.lower()}\'s channel', 'Intelligence', read, source=M21, query=[EXPORT_FMT],
       desc='Watermarked with the person and the time; the watermark and the file\'s hash are recorded (`compliance.export_watermarks`). Audited.')
    raw_response(f'{base}/channel/export', 'get', '200', 'text/csv', 'CSV (or JSON with `format=json`), with a watermark')
op('get', '/intelligence/incidents/{incidentId}/meetings', 'listIncidentMeetings', 'Meeting links of an incident', 'Intelligence', INC_READ, resp='Meeting', arr=True, source=M21)
op('post', '/intelligence/incidents/{incidentId}/meetings', 'addIncidentMeeting', 'Add a meeting link to an incident', 'Intelligence', MEET_WRITE, body='MeetingCreate',
   resp='Meeting', source=M21, desc='An https link only (`422` otherwise).')
op('patch', '/intelligence/meetings/{meetingId}', 'updateIncidentMeeting', 'Mark a meeting held or cancelled', 'Intelligence', MEET_WRITE, body='MeetingUpdate',
   resp='Meeting', source=M21)
op('get', '/intelligence/meetings/{meetingId}/minutes', 'listMeetingMinutes', 'Every version of a meeting\'s minutes', 'Intelligence', INC_READ, resp='MeetingMinutes',
   arr=True, source=M21)
op('post', '/intelligence/meetings/{meetingId}/minutes', 'writeMeetingMinutes', 'Write a new version of the minutes', 'Intelligence', MEET_WRITE,
   body='MeetingMinutesCreate', resp='MeetingMinutes', source=M21, desc='A new version; the earlier ones are kept.')

# ------------------------------------------------ Web Push and calendar feeds (the caller's own)
S['PushDevice'] = obj({'id': RO(T('uuid')), 'device_label': NUL(T('text')), 'created_at': RO(T('ts')), 'last_push_at': NUL(T('ts')), 'revoked_at': NUL(T('ts')),
    'revoke_reason': NUL(T('text'))}, ['id', 'created_at'])
S['PushSettings'] = obj({'quiet_start': NUL(T('text', pattern='^([01][0-9]|2[0-3]):[0-5][0-9]$')), 'quiet_end': NUL(T('text', pattern='^([01][0-9]|2[0-3]):[0-5][0-9]$')),
    'time_zone': NUL(T('text', description='IANA time zone of the quiet hours; required with them, never assumed')),
    'mandatory_breaks_quiet': T('bool', description='Critical (mandatory) notices are still pushed in quiet hours')},
    ['quiet_start', 'quiet_end', 'time_zone', 'mandatory_breaks_quiet'])
S['PushStatus'] = obj({'available': T('bool', description='Switched on for this country and configured on this deployment'),
    'switched_on': T('bool', description='The country\'s `web_push` switch (off by default, D-43)'),
    'vapid_public_key': NUL(T('text', description='The deployment\'s public VAPID key (applicationServerKey); null when push is not available')),
    'devices': {'type': 'array', 'items': ref('PushDevice')}, 'settings': ref('PushSettings')}, ['available', 'switched_on', 'devices', 'settings'])
S['PushDeviceCreate'] = obj({'endpoint': T('text', format='uri', maxLength=2000, description='The browser push service\'s https endpoint'),
    'keys': obj({'p256dh': T('text', pattern='^[A-Za-z0-9_-]{80,100}$'), 'auth': T('text', pattern='^[A-Za-z0-9_-]{16,32}$')}, ['p256dh', 'auth']),
    'device_label': T('text', minLength=1, maxLength=100)}, ['endpoint', 'keys'])
op('get', '/notifications/push', 'getPushStatus', 'My push devices and quiet hours', 'Notifications', MEMBER, resp='PushStatus', ws=False, source=M21,
   desc='A push carries only "something needs your attention" and the notice\'s id; the app fetches the rest after sign-in.')
op('post', '/notifications/push/devices', 'addPushDevice', 'Register this device for push', 'Notifications', MEMBER, body='PushDeviceCreate', resp='PushDevice', ws=False,
   source=M21, desc='Refused while push is switched off for the country (`403 notifications.push_off`), or on a private address (`422`). At most 10 devices.')
op('delete', '/notifications/push/devices/{deviceId}', 'removePushDevice', 'Remove a push device', 'Notifications', MEMBER, status='204', ws=False, source=M21)
op('put', '/notifications/push/settings', 'setPushSettings', 'Set my quiet hours', 'Notifications', MEMBER, body='PushSettings', resp='PushSettings', ws=False, source=M21)
S['CalendarFeed'] = obj({'id': RO(T('uuid')), 'workspace_id': NUL(T('uuid')), 'name': T('text'), 'kinds': {'type': 'array', 'items': E('publications', 'authorisation_expiries')},
    'created_at': RO(T('ts')), 'rotated_at': NUL(T('ts')), 'revoked_at': NUL(T('ts')), 'last_used_at': NUL(T('ts')),
    'url': T('text', format='uri', description='The secret address: only in the answer that creates or rotates it, never again')}, ['id', 'name', 'kinds', 'created_at'])
S['CalendarFeedCreate'] = obj({'name': T('text', minLength=1, maxLength=100), 'kinds': {'type': 'array', 'minItems': 1, 'maxItems': 2,
    'items': E('publications', 'authorisation_expiries')}, 'workspace_id': NUL(T('uuid'))}, ['name', 'kinds'])
op('get', '/calendar-feeds', 'listCalendarFeeds', 'My calendar feeds', 'Notifications', MEMBER, resp='CalendarFeed', arr=True, ws=False, source=M21)
op('post', '/calendar-feeds', 'createCalendarFeed', 'Create a calendar feed', 'Notifications', MEMBER, body='CalendarFeedCreate', resp='CalendarFeed', ws=False, source=M21,
   desc='The address (with its secret) is shown once; only its hash is stored. The feed lists only what the person\'s roles see, titles only.')
op('post', '/calendar-feeds/{feedId}/rotate', 'rotateCalendarFeed', 'Give a feed a new secret address', 'Notifications', MEMBER, resp='CalendarFeed', ws=False, source=M21,
   desc='The old address stops working at once.')
op('delete', '/calendar-feeds/{feedId}', 'revokeCalendarFeed', 'Revoke a calendar feed', 'Notifications', MEMBER, status='204', ws=False, source=M21)
op('get', '/calendar-feeds/ics/{token}', 'getCalendarFeed', 'The iCalendar feed', 'Notifications', ['credential'], ws=False, source=M21, errors=('404', '429'),
   desc='For calendar applications: the secret in the address is the credential. `404` once revoked, rotated or when the person is no longer a member.')
paths['/calendar-feeds/ics/{token}']['get']['parameters'] = [{'$ref': '#/components/parameters/RequestId'},
    {'name': 'token', 'in': 'path', 'required': True, 'schema': {'type': 'string', 'pattern': '^thycal_[A-Za-z0-9_-]{43}(\\.ics)?$'}}]
raw_response('/calendar-feeds/ics/{token}', 'get', '200', 'text/calendar', 'iCalendar (RFC 5545)')
credential('/calendar-feeds/ics/{token}', 'get', 'calendar_feed', [])

# ------------------------------------------------ external access: limits, share links, guests
S['ExternalAccessSettings'] = obj({'guest_access_enabled': T('bool'), 'guest_max_days': NUL(T('int', minimum=1, maximum=90)), 'share_links_enabled': T('bool'),
    'share_link_max_days': NUL(T('int', minimum=1, maximum=90)), 'updated_by': NUL(T('uuid')), 'updated_at': NUL(T('ts')),
    'country_allows_guests': RO(T('bool')), 'country_allows_share_links': RO(T('bool'))},
    ['guest_access_enabled', 'share_links_enabled'], 'Off by default; the country\'s switches (`guest_access`, `briefing_links`) must also be on (D-43).')
S['ExternalAccessSettingsUpdate'] = obj({'guest_access_enabled': T('bool'), 'guest_max_days': NUL(T('int', minimum=1, maximum=90)), 'share_links_enabled': T('bool'),
    'share_link_max_days': NUL(T('int', minimum=1, maximum=90))}, ['guest_access_enabled', 'guest_max_days', 'share_links_enabled', 'share_link_max_days'])
op('get', '/organisation/external-access', 'getExternalAccessSettings', 'Limits for guests and share links', 'Organisation', ['tenant_owner', 'compliance_officer'],
   resp='ExternalAccessSettings', ws=False, source=M21)
op('put', '/organisation/external-access', 'setExternalAccessSettings', 'Set the limits for guests and share links', 'Organisation', ['tenant_owner'],
   body='ExternalAccessSettingsUpdate', resp='ExternalAccessSettings', ws=False, source=M21)
S['ShareLink'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'asset_id': T('uuid'), 'version_id': T('uuid'), 'recipient_label': T('text'), 'created_by': T('uuid'),
    'created_at': RO(T('ts')), 'expires_at': T('ts'), 'revoked_at': NUL(T('ts')), 'revoked_by': NUL(T('uuid')), 'revoke_reason': NUL(T('text')), 'view_count': T('int'),
    'last_viewed_at': NUL(T('ts')), 'live': T('bool'), 'url': T('text', format='uri', description='Only in the answer that creates it')},
    ['id', 'asset_id', 'version_id', 'recipient_label', 'expires_at', 'live'])
S['ShareLinkCreate'] = obj({'asset_id': T('uuid'), 'recipient_label': T('text', minLength=2, maxLength=200, description='Who it is for; part of the watermark'),
    'days': T('int', minimum=1, maximum=90)}, ['asset_id', 'recipient_label', 'days'])
S['SharedBriefing'] = obj({'title': T('text'), 'body': T('text'), 'language': T('text'), 'disclosure_label': NUL(T('text')), 'shared_by': NUL(T('text')),
    'expires_at': T('ts'), 'watermark': {'type': 'object', 'additionalProperties': {'type': 'string'}}}, ['title', 'body', 'watermark'])
op('post', '/content/share-links', 'createShareLink', 'Share a briefing read-only', 'Content', ['editorial_manager', 'client_admin', 'tenant_owner'], body='ShareLinkCreate',
   resp='ShareLink', source=M21, desc='The latest approved version only (`409`), within the tenant\'s limit (`422`). The address is shown once; only its hash is stored.')
op('get', '/content/share-links', 'listShareLinks', 'Share links', 'Content', ['editorial_manager', 'client_admin', 'tenant_owner', 'compliance_officer', 'auditor'],
   resp='ShareLink', arr=True, source=M21, query=[q('asset_id', T('uuid'), 'Filter')])
op('post', '/content/share-links/{linkId}/revoke', 'revokeShareLink', 'Revoke a share link', 'Content', ['editorial_manager', 'client_admin', 'tenant_owner'],
   body='ReasonOnly', resp='ShareLink', source=M21)
op('get', '/shared/briefings/{token}', 'viewSharedBriefing', 'Open a shared briefing', 'Content', ['credential'], resp='SharedBriefing', ws=False, source=M21,
   errors=('404', '429'), desc='Read-only, watermarked with the recipient and the time; each view is counted and its watermark recorded. `404` once revoked or expired.')
paths['/shared/briefings/{token}']['get']['parameters'] = [{'$ref': '#/components/parameters/RequestId'},
    {'name': 'token', 'in': 'path', 'required': True, 'schema': {'type': 'string', 'pattern': '^thyshr_[A-Za-z0-9_-]{43}$'}}]
credential('/shared/briefings/{token}', 'get', 'share_link', [])
S['GuestGrant'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'case_id': T('uuid'), 'case_number': T('text'), 'guest_email': T('text'), 'guest_name': T('text'),
    'purpose': T('text'), 'days': T('int'), 'status': E('requested', 'approved', 'refused', 'active', 'expired', 'revoked'), 'requested_by': T('uuid'),
    'requested_at': T('ts'), 'decided_by': NUL(T('uuid')), 'decided_at': NUL(T('ts')), 'decision_note': NUL(T('text')), 'expires_at': NUL(T('ts')),
    'user_id': NUL(T('uuid')), 'activated_at': NUL(T('ts')), 'revoked_by': NUL(T('uuid')), 'revoked_at': NUL(T('ts')), 'revoke_reason': NUL(T('text')),
    'invitation_token': NUL(T('text', description='Only in the answer that approves: the guest\'s one-time invitation')), 'invitation_id': NUL(T('uuid'))},
    ['id', 'case_id', 'guest_email', 'status'])
S['GuestRequest'] = obj({'email': T('text', format='email', maxLength=320), 'name': T('text', minLength=2, maxLength=200), 'purpose': T('text', minLength=10, maxLength=2000),
    'days': T('int', minimum=1, maximum=90)}, ['email', 'name', 'purpose', 'days'])
S['GuestDecision'] = obj({'approve': T('bool'), 'note': REASON}, ['approve', 'note'])
op('post', '/intelligence/cases/{caseId}/guests', 'requestGuestAccess', 'Ask for external counsel\'s access to this case', 'Intelligence', ['case_investigator'],
   body='GuestRequest', resp='GuestGrant', source=M21, desc='Off unless the country and the tenant switch guests on (`403 intelligence.guest_access_off`); within the tenant\'s '
   'longest period (`422`). Another person decides.')
op('get', '/intelligence/cases/{caseId}/guests', 'listCaseGuests', 'Guests of this case', 'Intelligence',
   ['case_investigator', 'evidence_custodian', 'compliance_officer', 'tenant_owner', 'auditor'], resp='GuestGrant', arr=True, source=M21)
op('get', '/intelligence/guest-requests', 'listGuestRequests', 'Guest access requests and grants', 'Intelligence', ['tenant_owner', 'compliance_officer'], resp='GuestGrant',
   arr=True, ws=False, source=M21, query=[q('status', E('requested', 'approved', 'refused', 'active', 'expired', 'revoked'), 'Filter')])
op('post', '/intelligence/guest-grants/{grantId}/decision', 'decideGuestAccess', 'Approve or refuse guest access', 'Intelligence', ['tenant_owner', 'compliance_officer'],
   body='GuestDecision', resp='GuestGrant', ws=False, source=M21, desc='Never by the requester (`403 intelligence.two_person_rule`). The access starts when the guest '
   'accepts the invitation and ends at its expiry, automatically.')
op('post', '/intelligence/guest-grants/{grantId}/revoke', 'revokeGuestAccess', 'End a guest\'s access now', 'Intelligence',
   ['case_investigator', 'tenant_owner', 'compliance_officer'], body='ReasonOnly', resp='GuestGrant', source=M21)
S['GuestCase'] = obj({'id': T('uuid'), 'workspace_id': T('uuid'), 'case_number': T('text'), 'title': T('text'), 'case_type': T('text'), 'status': T('text'),
    'opened_at': T('ts'), 'access_until': T('ts'), 'purpose': T('text'),
    'findings': {'type': 'array', 'items': {'type': 'object', 'additionalProperties': True}}}, ['id', 'case_number', 'title', 'access_until'])
op('get', '/guest/cases', 'listGuestCases', 'The cases I may read as a guest', 'Intelligence', ['external_counsel'], resp='GuestCase', arr=True, ws=False, source=M21)
op('get', '/guest/cases/{caseId}', 'getGuestCase', 'A case I may read as a guest', 'Intelligence', ['external_counsel'], resp='GuestCase', source=M21,
   desc='The case\'s heading and released findings only; never evidence, channels or meetings.')
op('get', '/guest/cases/{caseId}/download', 'downloadGuestCase', 'Download a watermarked copy', 'Intelligence', ['external_counsel'], source=M21,
   desc='Watermarked with the guest and the time (also in `X-Thyron-Watermark`); recorded and audited.')
raw_response('/guest/cases/{caseId}/download', 'get', '200', 'application/json', 'The watermarked document', {'type': 'object', 'additionalProperties': True})

# ------------------------------------------------ integrations: API keys, webhooks, automation, workplace suites
S['ApiKey'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'name': T('text'), 'key_prefix': T('text', pattern='^thyk_[A-Za-z0-9_-]{6}$'),
    'scopes': {'type': 'array', 'items': E(*API_SCOPES)}, 'rate_limit_per_minute': NUL(T('int')), 'created_by': T('uuid'), 'created_at': RO(T('ts')),
    'expires_at': NUL(T('ts')), 'last_used_at': NUL(T('ts')), 'rotated_from': NUL(T('uuid')), 'revoked_at': NUL(T('ts')), 'revoked_by': NUL(T('uuid')),
    'revoke_reason': NUL(T('text')), 'live': T('bool'), 'key': T('text', description='The key itself: only in the answer that creates or rotates it, never again')},
    ['id', 'workspace_id', 'name', 'key_prefix', 'scopes', 'live'])
S['ApiKeyList'] = obj({'public_api_switched_on': T('bool', description='The country\'s `public_api` switch (off by default, D-43)'),
    'keys': {'type': 'array', 'items': ref('ApiKey')}}, ['public_api_switched_on', 'keys'])
S['ApiKeyCreate'] = obj({'workspace_id': T('uuid'), 'name': T('text', minLength=2, maxLength=100), 'scopes': {'type': 'array', 'minItems': 1, 'maxItems': 4, 'items': E(*API_SCOPES)},
    'rate_limit_per_minute': T('int', minimum=1, maximum=100000, description='Lower than the licence\'s limit to restrict this key; never higher'),
    'expires_in_days': T('int', minimum=1, maximum=366)}, ['workspace_id', 'name', 'scopes'])
S['ApiKeyRotate'] = obj({'grace_hours': T('int', minimum=0, maximum=168, default=24, description='How long the old key keeps working')})
op('get', '/integrations/api-keys', 'listApiKeys', 'Workspace API keys', 'Organisation', ADMINS, resp='ApiKeyList', ws=False, source=M21)
op('post', '/integrations/api-keys', 'createApiKey', 'Create a workspace API key', 'Organisation', ADMINS, body='ApiKeyCreate', resp='ApiKey', ws=False, source=M21,
   desc='Shown once; stored as its SHA-256 hash. Scopes are read-only (v1 preview). Refused while the country\'s `public_api` switch is off.')
op('post', '/integrations/api-keys/{keyId}/rotate', 'rotateApiKey', 'Rotate an API key', 'Organisation', ADMINS, body='ApiKeyRotate', resp='ApiKey', ws=False, source=M21)
op('post', '/integrations/api-keys/{keyId}/revoke', 'revokeApiKey', 'Revoke an API key', 'Organisation', ADMINS, body='ReasonOnly', resp='ApiKey', ws=False, source=M21)
S['WebhookEndpoint'] = obj({'id': RO(T('uuid')), 'workspace_id': NUL(T('uuid')), 'url': T('text', format='uri'), 'description': NUL(T('text')),
    'event_types': T('texts'), 'secret_version': T('int'), 'previous_secret_expires_at': NUL(T('ts')), 'status': E('active', 'paused', 'disabled'),
    'status_reason': NUL(T('text')), 'failure_streak': T('int'), 'pending': T('int'), 'created_by': T('uuid'), 'created_at': RO(T('ts')), 'updated_at': RO(T('ts')),
    'signing_secret': T('text', description='`whsec_…`: only in the answer that creates the endpoint or rotates its secret')},
    ['id', 'url', 'event_types', 'status'])
S['WebhookEndpointCreate'] = obj({'workspace_id': NUL(T('uuid', description='Null: events of every workspace')),
    'url': T('text', format='uri', maxLength=2000, description='https only, port 443 or 1024-65535, no credentials; never a private, loopback or link-local address'),
    'description': T('text', minLength=1, maxLength=200), 'event_types': {'type': 'array', 'minItems': 1, 'maxItems': 50,
    'items': T('text', pattern='^[a-z]+(\\.[a-z_]+)+$', description='An event type of the catalogue (never global., national. or partner.)')}},
    ['workspace_id', 'url', 'event_types'])
S['WebhookEndpointUpdate'] = obj({'url': T('text', format='uri', maxLength=2000), 'description': T('text', minLength=1, maxLength=200), 'event_types': T('texts'),
    'status': E('active', 'paused', 'disabled'), 'reason': REASON})
S['WebhookSecretRotate'] = obj({'overlap_hours': T('int', minimum=0, maximum=168, default=24, description='The previous secret also signs for this long')})
S['WebhookDelivery'] = obj({'id': RO(T('uuid')), 'event_id': T('uuid'), 'event_type': T('text'), 'origin': E('subscription', 'automation', 'test'),
    'status': E('pending', 'delivered', 'failed', 'cancelled'), 'attempts': T('int'), 'next_attempt_at': NUL(T('ts')), 'last_status_code': NUL(T('int')),
    'last_error': NUL(T('text')), 'created_at': T('ts'), 'delivered_at': NUL(T('ts')), 'attempts_log': {'type': 'array', 'items': {'type': 'object', 'additionalProperties': True}}},
    ['id', 'event_id', 'event_type', 'status', 'attempts'])
WH_DESC = ('Signed with Standard Webhooks (as FlyttMail signs to THYRON, M19): `webhook-id` (the delivery id, the same on every retry), `webhook-timestamp` '
           'and `webhook-signature: v1,<base64 HMAC-SHA256 of "<id>.<timestamp>.<body>">` (two signatures during a secret rotation). Retried with back-off '
           '(30 s doubling, honouring `Retry-After` up to an hour) at most 10 times; redirects are not followed.')
op('get', '/integrations/webhooks', 'listWebhookEndpoints', 'Webhook endpoints', 'Organisation', ADMINS, resp='WebhookEndpoint', arr=True, ws=False, source=M21)
op('post', '/integrations/webhooks', 'createWebhookEndpoint', 'Add a webhook endpoint', 'Organisation', ADMINS, body='WebhookEndpointCreate', resp='WebhookEndpoint',
   ws=False, source=M21, desc=WH_DESC + ' The signing secret is shown once; the database holds only its vault reference. At most 25 endpoints.')
op('patch', '/integrations/webhooks/{endpointId}', 'updateWebhookEndpoint', 'Change, pause or disable an endpoint', 'Organisation', ADMINS, body='WebhookEndpointUpdate',
   resp='WebhookEndpoint', ws=False, source=M21)
op('post', '/integrations/webhooks/{endpointId}/rotate-secret', 'rotateWebhookSecret', 'Rotate an endpoint\'s signing secret', 'Organisation', ADMINS,
   body='WebhookSecretRotate', resp='WebhookEndpoint', ws=False, source=M21)
op('post', '/integrations/webhooks/{endpointId}/test', 'testWebhookEndpoint', 'Send a signed test delivery', 'Organisation', ADMINS, resp='WebhookDelivery', ws=False,
   source=M21, desc='An `integrations.webhook.test` event to this endpoint only.')
op('get', '/integrations/webhooks/{endpointId}/deliveries', 'listWebhookDeliveries', 'The delivery log of an endpoint', 'Organisation', ADMINS, resp='WebhookDelivery',
   arr=True, ws=False, source=M21, desc='The latest 100 deliveries with every attempt.')
AUTOMATION_TRIGGERS = ['intelligence.alert.raised', 'incident.declared', 'incident.severity.changed', 'intelligence.threat_indicator.detected', 'publishing.job.failed',
                       'content.approved', 'intelligence.authorisation.expiring']
S['AutomationRule'] = obj({'id': RO(T('uuid')), 'workspace_id': T('uuid'), 'name': T('text'), 'trigger_event': E(*AUTOMATION_TRIGGERS),
    'conditions': {'type': 'object', 'additionalProperties': True}, 'action': E('notify_role', 'post_to_channel', 'deliver_webhook'),
    'action_params': {'type': 'object', 'additionalProperties': True}, 'status': E('draft', 'active', 'retired'), 'created_by': T('uuid'), 'created_at': RO(T('ts')),
    'activated_by': NUL(T('uuid')), 'activated_at': NUL(T('ts')), 'retired_by': NUL(T('uuid')), 'retired_at': NUL(T('ts')), 'retire_reason': NUL(T('text')),
    'run_count': T('int'), 'last_run_at': NUL(T('ts'))}, ['id', 'name', 'trigger_event', 'action', 'status'],
    '"When X then Y" inside the governance rules: no action publishes, approves, deletes or changes a record\'s status; every run is recorded and audited.')
S['AutomationRuleCreate'] = obj({'workspace_id': T('uuid'), 'name': T('text', minLength=3, maxLength=120), 'trigger_event': E(*AUTOMATION_TRIGGERS),
    'conditions': {'type': 'object', 'additionalProperties': {'type': ['string', 'number', 'boolean']},
                   'description': 'Equality on severity, category, outcome, indicator_type, module_code, days_remaining or error_code'},
    'action': E('notify_role', 'post_to_channel', 'deliver_webhook'),
    'action_params': {'type': 'object', 'additionalProperties': True, 'description': 'notify_role: {role}; post_to_channel: {message}; deliver_webhook: {endpoint_id}'}},
    ['workspace_id', 'name', 'trigger_event', 'action'])
S['AutomationRun'] = obj({'id': T('uuid'), 'rule_id': T('uuid'), 'event_id': T('uuid'), 'outcome': E('done', 'skipped', 'refused'),
    'detail': {'type': 'object', 'additionalProperties': True}, 'ran_at': T('ts')}, ['id', 'rule_id', 'event_id', 'outcome', 'ran_at'])
op('get', '/integrations/automation-rules', 'listAutomationRules', 'Automation rules', 'Organisation', ADMINS + ['compliance_officer', 'auditor'], resp='AutomationRule',
   arr=True, ws=False, source=M21)
op('post', '/integrations/automation-rules', 'draftAutomationRule', 'Draft an automation rule', 'Organisation', ADMINS, body='AutomationRuleCreate', resp='AutomationRule',
   ws=False, source=M21, desc='A draft until another administrator activates it.')
op('post', '/integrations/automation-rules/{ruleId}/activate', 'activateAutomationRule', 'Activate an automation rule', 'Organisation', ADMINS, resp='AutomationRule',
   ws=False, source=M21, desc='Never by its drafter (`403 organisation.two_person_rule`). An active rule cannot be changed, only retired.')
op('post', '/integrations/automation-rules/{ruleId}/retire', 'retireAutomationRule', 'Retire an automation rule', 'Organisation', ADMINS, body='ReasonOnly',
   resp='AutomationRule', ws=False, source=M21)
op('get', '/integrations/automation-rules/{ruleId}/runs', 'listAutomationRuns', 'What a rule did', 'Organisation', ADMINS + ['compliance_officer', 'auditor'],
   resp='AutomationRun', arr=True, ws=False, source=M21)
S['WorkplaceConnector'] = obj({'code': E('microsoft_365', 'google_workspace'), 'name': T('text'), 'capabilities': {'type': 'array', 'items': E('directory', 'calendar')},
    'configured': T('bool'), 'simulated': T('bool')}, ['code', 'name', 'capabilities', 'configured', 'simulated'])
op('get', '/integrations/workplace-connectors', 'listWorkplaceConnectors', 'Workplace suite connectors', 'Organisation', ADMINS, resp='WorkplaceConnector', arr=True,
   ws=False, source=M21, desc='Registry entries only: off until the deployment configures one.')

# ------------------------------------------------ single sign-on and SCIM
S['IdentityProvider'] = obj({'id': RO(T('uuid')), 'tenant_id': T('uuid'), 'tenant_name': T('text'), 'alias': T('text'), 'protocol': E('oidc', 'saml'),
    'display_name': T('text'), 'settings': {'type': 'object', 'additionalProperties': True}, 'has_client_secret': T('bool'), 'email_domains': T('texts'),
    'status': E('requested', 'approved', 'refused', 'active', 'failed', 'disabled'), 'requested_by': NUL(T('uuid')), 'requested_by_operator': NUL(T('uuid')),
    'requested_at': T('ts'), 'decided_by_operator': NUL(T('uuid')), 'decided_at': NUL(T('ts')), 'decision_note': NUL(T('text')), 'applied_at': NUL(T('ts')),
    'last_error': NUL(T('text')), 'last_error_at': NUL(T('ts')), 'disabled_reason': NUL(T('text')), 'updated_at': T('ts'),
    'error': NUL(T('text'))}, ['id', 'alias', 'protocol', 'display_name', 'status'])
S['IdentityProviderRequest'] = obj({'protocol': E('oidc', 'saml'), 'display_name': T('text', minLength=2, maxLength=100),
    'settings': {'type': 'object', 'additionalProperties': True, 'description': 'OIDC: issuer, client_id (https); SAML: entity_id, sso_url, signing_certificate'},
    'client_secret': T('text', minLength=8, maxLength=500, description='OIDC client secret: kept in the credential vault, never returned'),
    'email_domains': {'type': 'array', 'maxItems': 20, 'items': T('text')}},
    ['protocol', 'display_name', 'settings'])
S['StaffIdentityProviderRequest'] = obj({**S['IdentityProviderRequest']['properties'], 'tenant_id': T('uuid', description='The customer tenant the provider is for')},
    ['tenant_id', 'protocol', 'display_name', 'settings'])
S['IdentityProviderDecision'] = obj({'approve': T('bool'), 'note': REASON}, ['approve', 'note'])
S['ScimToken'] = obj({'id': RO(T('uuid')), 'identity_provider_id': T('uuid'), 'token_prefix': T('text'), 'created_by': T('uuid'), 'created_at': T('ts'),
    'last_used_at': NUL(T('ts')), 'revoked_at': NUL(T('ts')), 'revoke_reason': NUL(T('text')),
    'token': T('text', description='Only in the answer that issues it; stored as its hash')}, ['id', 'identity_provider_id', 'token_prefix'])
S['ScimGroupMapping'] = obj({'role_code': NUL(T('text', description='Never tenant_owner or external_counsel')), 'workspace_id': NUL(T('uuid'))}, ['role_code', 'workspace_id'])
S['ScimGroup'] = obj({'id': T('uuid'), 'display_name': T('text'), 'external_id': NUL(T('text')), 'role_code': NUL(T('text')), 'workspace_id': NUL(T('uuid')),
    'mapped_by': NUL(T('uuid')), 'mapped_at': NUL(T('ts')), 'members': T('int')}, ['id', 'display_name'])
S['FederationOverview'] = obj({'providers': {'type': 'array', 'items': ref('IdentityProvider')}, 'scim_tokens': {'type': 'array', 'items': ref('ScimToken')},
    'scim_groups': {'type': 'array', 'items': ref('ScimGroup')}, 'scim_base_url': T('text', format='uri'), 'broker': NUL(E('keycloak', 'simulated'))},
    ['providers', 'scim_tokens', 'scim_groups', 'scim_base_url'])
FED = ['tenant_owner']
op('get', '/organisation/identity-providers', 'getFederation', 'Single sign-on and SCIM', 'Organisation', ['tenant_owner', 'compliance_officer'], resp='FederationOverview',
   ws=False, source=M21)
op('post', '/organisation/identity-providers', 'requestIdentityProvider', 'Ask for single sign-on with our identity provider', 'Organisation', FED,
   body='IdentityProviderRequest', resp='IdentityProvider', ws=False, source=M21, desc='THYRON approves and brokers it through THYRON\'s identity service '
   '(a provider of its own, mapped to this tenant). One per tenant.')
op('post', '/organisation/identity-providers/{providerId}/disable', 'disableIdentityProvider', 'Disable single sign-on', 'Organisation', FED, body='ReasonOnly',
   resp='IdentityProvider', ws=False, source=M21, desc='Its SCIM tokens are revoked.')
op('post', '/organisation/identity-providers/{providerId}/scim-tokens', 'issueScimToken', 'Issue a SCIM token', 'Organisation', FED, resp='ScimToken', ws=False, source=M21,
   desc='For an active provider; shown once. At most two live (for rotation).')
op('post', '/organisation/scim-tokens/{tokenId}/revoke', 'revokeScimToken', 'Revoke a SCIM token', 'Organisation', FED, body='ReasonOnly', resp='ScimToken', ws=False, source=M21)
op('put', '/organisation/scim-groups/{groupId}/mapping', 'mapScimGroup', 'Choose the role a provisioned group grants', 'Organisation', FED, body='ScimGroupMapping',
   resp='ScimGroup', ws=False, source=M21, desc='Members gain (or lose) the role in the workspace at once. The provider never chooses roles.')
SSO_STAFF = ['platform_super_admin', 'platform_operator']
op('get', '/global/identity-providers', 'listIdentityProviderRequests', 'Customers\' single sign-on requests', 'Global', SSO_STAFF, resp='IdentityProvider', arr=True,
   ws=False, staff=True, source=M21, query=[q('status', E('requested', 'approved', 'refused', 'active', 'failed', 'disabled'), 'Filter')])
op('post', '/global/identity-providers', 'requestIdentityProviderForTenant', 'Set up single sign-on for a customer', 'Global', ['platform_super_admin'],
   body='StaffIdentityProviderRequest', resp='IdentityProvider', ws=False, staff=True, source=M21, desc='A second super administrator decides.')
op('post', '/global/identity-providers/{providerId}/decision', 'decideIdentityProvider', 'Approve or refuse single sign-on', 'Global', ['platform_super_admin'],
   body='IdentityProviderDecision', resp='IdentityProvider', ws=False, staff=True, source=M21, desc='An approval is applied to the identity broker at once; a failure is '
   'recorded (`failed`) and counted for THY-MON-59.')
op('post', '/global/identity-providers/{providerId}/apply', 'applyIdentityProvider', 'Apply an approved provider again', 'Global', ['platform_super_admin'],
   resp='IdentityProvider', ws=False, staff=True, source=M21)
SCIM_NOTE = ('SCIM 2.0 (RFC 7643, RFC 7644), `application/scim+json`, authenticated by the tenant\'s SCIM token (`scimBearer`). Errors are SCIM error '
             'messages. Roles come only from the owner\'s group mappings.')
for path, method, oid, summary, status in [
        ('/scim/v2/ServiceProviderConfig', 'get', 'scimServiceProviderConfig', 'SCIM service provider configuration', '200'),
        ('/scim/v2/Users', 'get', 'scimListUsers', 'SCIM: list users (filter userName eq)', '200'),
        ('/scim/v2/Users', 'post', 'scimCreateUser', 'SCIM: create a user', '201'),
        ('/scim/v2/Users/{id}', 'get', 'scimGetUser', 'SCIM: a user', '200'),
        ('/scim/v2/Users/{id}', 'put', 'scimReplaceUser', 'SCIM: replace a user', '200'),
        ('/scim/v2/Users/{id}', 'patch', 'scimPatchUser', 'SCIM: update a user (active, names, e-mail)', '200'),
        ('/scim/v2/Users/{id}', 'delete', 'scimDeleteUser', 'SCIM: deactivate a user (history is kept)', '204'),
        ('/scim/v2/Groups', 'get', 'scimListGroups', 'SCIM: list groups (filter displayName eq)', '200'),
        ('/scim/v2/Groups', 'post', 'scimCreateGroup', 'SCIM: create a group', '201'),
        ('/scim/v2/Groups/{id}', 'get', 'scimGetGroup', 'SCIM: a group', '200'),
        ('/scim/v2/Groups/{id}', 'put', 'scimReplaceGroup', 'SCIM: replace a group', '200'),
        ('/scim/v2/Groups/{id}', 'patch', 'scimPatchGroup', 'SCIM: add or remove members, rename', '200'),
        ('/scim/v2/Groups/{id}', 'delete', 'scimDeleteGroup', 'SCIM: delete a group (its memberships end)', '204')]:
    op(method, path, oid, summary, 'Organisation', ['credential'], ws=False, source=M21, desc=SCIM_NOTE, errors=('400', '401', '404', '429'))
    o = paths[path][method]
    if method in ('post', 'put', 'patch'):
        o['requestBody'] = {'required': True, 'content': {'application/scim+json': {'schema': {'type': 'object', 'additionalProperties': True}},
                                                          'application/json': {'schema': {'type': 'object', 'additionalProperties': True}}}}
    if status == '204':
        o['responses'] = {'204': {'description': 'Done'}, '401': {'$ref': '#/components/responses/Unauthorized'}, '404': {'$ref': '#/components/responses/NotFound'}}
    else:
        o['responses'].pop('200', None)
        raw_response(path, method, status, 'application/scim+json', 'A SCIM resource or list', {'type': 'object', 'additionalProperties': True})
    credential(path, method, 'scim_token', [{'scimBearer': []}])

# ------------------------------------------------ the public API (v1 preview)
PUB_NOTE = ('Public API v1 preview (docs/api/PUBLIC-API.md): a workspace API key (`apiKey`) with the scope `{s}`. Off unless the country switches `public_api` on. '
            'The licence\'s rate limit applies, and the key\'s own if lower. `Thyron-Api-Version` names the version.')
S['PublicAlert'] = obj({'id': T('uuid'), 'module_code': T('text'), 'severity': T('text'), 'title': T('text'), 'status': E('open', 'acknowledged', 'escalated', 'dismissed', 'closed'),
    'created_at': T('ts'), 'updated_at': T('ts')}, ['id', 'severity', 'status', 'created_at'])
S['PublicIncident'] = obj({'id': T('uuid'), 'incident_number': T('text'), 'title': T('text'), 'severity': T('text'), 'category': T('text'),
    'status': E('declared', 'responding', 'stabilised', 'resolved', 'closed'), 'declared_at': T('ts'), 'acknowledged_at': NUL(T('ts')), 'resolved_at': NUL(T('ts')),
    'closed_at': NUL(T('ts')), 'updated_at': T('ts')}, ['id', 'incident_number', 'severity', 'status'])
S['PublicCase'] = obj({'id': T('uuid'), 'case_number': T('text'), 'case_type': T('text'), 'classification': E('internal', 'restricted'), 'status': T('text'),
    'opened_at': T('ts'), 'closed_at': NUL(T('ts'))}, ['id', 'case_number', 'status'], 'Metadata only: never a title, party or evidence; never confidential or secret cases.')
S['PublicPublication'] = obj({'id': T('uuid'), 'campaign_id': NUL(T('uuid')), 'status': E('queued', 'started', 'completed', 'failed', 'ambiguous', 'cancelled'),
    'scheduled_at': NUL(T('ts')), 'started_at': NUL(T('ts')), 'finished_at': NUL(T('ts')), 'attempts_made': T('int'), 'updated_at': T('ts')}, ['id', 'status'])
for path, oid, summary, resp, scope, st in [
        ('/public/alerts', 'publicListAlerts', 'Alerts', 'PublicAlert', 'alerts:read', ['open', 'acknowledged', 'escalated', 'dismissed', 'closed']),
        ('/public/incidents', 'publicListIncidents', 'Incidents', 'PublicIncident', 'incidents:read', ['declared', 'responding', 'stabilised', 'resolved', 'closed']),
        ('/public/cases', 'publicListCases', 'Cases\' metadata', 'PublicCase', 'cases:read', None),
        ('/public/publications', 'publicListPublications', 'Publications\' status', 'PublicPublication', 'publications:read',
         ['queued', 'started', 'completed', 'failed', 'ambiguous', 'cancelled'])]:
    op('get', path, oid, summary, 'Public API', ['api_key'], resp=resp, lst=True, ws=False, source=M21, desc=PUB_NOTE.format(s=scope),
       query=[q('status', E(*st), 'Filter')] if st else None, errors=('400', '401', '403', '429'))
    o = paths[path]['get']
    o['security'] = [{'apiKey': []}]
    o['x-thyron-api-scopes'] = [scope]
    o['x-thyron-stability'] = 'preview'

# ------------------------------------------------ exports, imports and the partner portal
EXPORT_ROLES = ['analyst', 'incident_coordinator', 'case_investigator', 'compliance_officer', 'auditor', 'tenant_owner', 'client_admin']
op('get', '/exports/{list}', 'exportList', 'Export a list as CSV or JSON', 'Compliance', EXPORT_ROLES, source=M21, query=[EXPORT_FMT],
   desc='alerts, incidents, threat_indicators or cases (each needs a reader role of that list). Only what the caller may see; watermarked with the person and the '
   'time, recorded and audited. CSV cells that would start a formula are escaped.')
paths['/exports/{list}']['get']['parameters'] = [p if p.get('name') != 'list' else {'name': 'list', 'in': 'path', 'required': True,
    'schema': E('alerts', 'incidents', 'threat_indicators', 'cases')} for p in paths['/exports/{list}']['get']['parameters']]
raw_response('/exports/{list}', 'get', '200', 'text/csv', 'CSV (or JSON with `format=json`), with a watermark')
S['IndicatorImport'] = obj({'workspace_id': T('uuid'), 'format': E('csv', 'json', 'stix'), 'content': T('text', maxLength=2000000,
    description='CSV with a header (indicator_type, value, confidence, description), a JSON array of indicators, or a STIX 2.1 bundle (simple equality patterns)'),
    'dry_run': T('bool', default=False)}, ['workspace_id', 'format', 'content'])
S['IndicatorImportResult'] = obj({'dry_run': T('bool'), 'imported': T('int'), 'duplicates': T('int'),
    'rejected': {'type': 'array', 'items': obj({'row': T('int'), 'reason': T('text')}, ['row', 'reason'])}}, ['dry_run', 'imported', 'duplicates', 'rejected'])
op('post', '/intelligence/threat-indicators/import', 'importThreatIndicators', 'Import threat indicators', 'Intelligence', ['analyst', 'incident_coordinator'],
   body='IndicatorImport', resp='IndicatorImportResult', module='intelligence_threat', ws=False, source=M21,
   desc='At most 2000 at a time; known indicators are counted as duplicates, never changed. Audited.')
del paths['/intelligence/threat-indicators/import']['post']['x-thyron-module']
S['PartnerPortalOverview'] = obj({'engineer': obj({'id': T('uuid'), 'display_name': T('text')}, ['id', 'display_name']), 'partner': {'type': 'object', 'additionalProperties': True},
    'countries': {'type': 'array', 'items': {'type': 'object', 'additionalProperties': True}}, 'certifications': {'type': 'array', 'items': {'type': 'object', 'additionalProperties': True}},
    'support': {'type': 'array', 'items': {'type': 'object', 'additionalProperties': True}}}, ['engineer', 'partner', 'certifications', 'support'],
    'A certified partner\'s certifications, countries and support arrangements (deployments). Never commercial terms.')
op('get', '/partner-portal/overview', 'getPartnerPortalOverview', 'My partner\'s certifications and deployments', 'Partners', ['credential'], resp='PartnerPortalOverview',
   ws=False, source=M21, errors=('401', '403', '404', '429'), desc='For a certified partner\'s named engineer, signed in through the partner identity provider '
   '(`partnerBearer`). `404` where the portal is not configured.')
credential('/partner-portal/overview', 'get', 'partner_portal', [{'partnerBearer': []}])

def m21_document(doc):
    doc['tags'] += [{'name': 'Public API', 'description': 'The public API, v1 preview: read-only, for workspace API keys (docs/api/PUBLIC-API.md)'},
                    {'name': 'Partners', 'description': 'The partner portal for certified partners'}]
    doc['components']['securitySchemes'].update({
        'apiKey': {'type': 'http', 'scheme': 'bearer', 'bearerFormat': 'thyk_…',
                   'description': 'A workspace API key (`thyk_…`), created by the workspace\'s administrator; stored as its hash, shown once.'},
        'scimBearer': {'type': 'http', 'scheme': 'bearer', 'bearerFormat': 'thyscim_…', 'description': 'The tenant\'s SCIM token, issued once by its owner.'},
        'partnerBearer': {'type': 'http', 'scheme': 'bearer', 'bearerFormat': 'JWT', 'description': 'An access token from the partner identity provider.'},
    })

def collect_refs(node, out):
    if isinstance(node, dict):
        r = node.get('$ref')
        if isinstance(r, str) and r.startswith('#/components/'):
            out.add(tuple(r.split('/')[2:4]))
        for v in node.values(): collect_refs(v, out)
    elif isinstance(node, list):
        for v in node: collect_refs(v, out)

def public_document(doc):
    """The public API alone (operations for API keys), for its docs and SDKs: the same operations, with only the components they use."""
    from collections import OrderedDict as OD
    pub_paths = OD((p, OD((m, o) for m, o in ops.items() if o.get('x-thyron-roles') == ['api_key'])) for p, ops in doc['paths'].items())
    pub_paths = OD((p, ops) for p, ops in pub_paths.items() if ops)
    used, todo = set(), set()
    collect_refs(pub_paths, todo)
    while todo:
        k = todo.pop()
        if k in used: continue
        used.add(k)
        collect_refs(doc['components'][k[0]][k[1]], todo)
    comps = OD()
    for kind in ('securitySchemes', 'parameters', 'headers', 'responses', 'schemas'):
        src = doc['components'][kind]
        keep = OD((n, v) for n, v in src.items() if (kind, n) in used or (kind == 'securitySchemes' and n == 'apiKey'))
        if keep: comps[kind] = keep
    pub = OD()
    pub['openapi'] = doc['openapi']
    pub['info'] = {'title': 'THYRON Public API', 'version': '1.0.0-preview',
                   'summary': 'Read-only public API for workspace API keys (v1 preview).',
                   'description': 'Generated from the platform contract (`thyron-api-v1.yaml`): the operations a workspace API key may call. '
                                  'See docs/api/PUBLIC-API.md for keys, scopes, rate limits and the versioning policy.',
                   'license': doc['info']['license']}
    pub['servers'] = doc['servers']
    pub['security'] = [{'apiKey': []}]
    pub['tags'] = [t for t in doc['tags'] if t['name'] == 'Public API']
    pub['paths'] = pub_paths
    pub['components'] = comps
    return pub
