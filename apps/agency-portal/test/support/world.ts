/**
 * A synthetic agency tenant for the page tests, with Ghana as the worked
 * example (test data only: the application has no country compiled in).
 * Ids are fixed so tests can refer to them.
 */
export const NOW = '2026-03-10T09:00:00Z';
export const ZONE = 'Africa/Accra';
export const TENANT = 'f0000000-0000-4000-8000-000000000000';
export const ORG_AGENCY = 'b0000000-0000-4000-8000-0000000000a1';
export const ORG_CLIENT = 'b0000000-0000-4000-8000-0000000000c1';
export const WS_AGENCY = 'd0000000-0000-4000-8000-0000000000a1';
export const WS_CLIENT = 'd0000000-0000-4000-8000-0000000000c1';
export const OWNER = '10000000-0000-4000-8000-00000000000a';
export const MEMBER = '10000000-0000-4000-8000-00000000000b';
export const ACC_OK = 'c0000000-0000-4000-8000-000000000001';
export const ACC_PENDING = 'c0000000-0000-4000-8000-000000000002';
export const JOB = '20000000-0000-4000-8000-000000000001';
export const PLATFORM = '30000000-0000-4000-8000-000000000001';

export const packs = [
  { code: 'en', name: 'English', direction: 'ltr', completeness: 100, status: 'available' },
  { code: 'fr', name: 'Français', direction: 'ltr', completeness: 100, status: 'available' },
  { code: 'ar', name: 'العربية', direction: 'rtl', completeness: 60, status: 'beta' },
];

export const workspaces = [
  { id: WS_AGENCY, tenant_id: TENANT, organisation_id: ORG_AGENCY, unit_id: null, name: 'Accra Newsroom', purpose: 'Agency communications', status: 'active', created_at: '2026-01-05T10:00:00Z' },
  { id: WS_CLIENT, tenant_id: TENANT, organisation_id: ORG_CLIENT, unit_id: null, name: 'Volta Health Desk', purpose: null, status: 'active', created_at: '2026-01-06T10:00:00Z' },
];

export const organisations = [
  { id: ORG_AGENCY, tenant_id: TENANT, parent_organisation_id: null, organisation_type: 'agency', legal_name: 'Harmattan Communications Ltd', is_agency_client: false, status: 'active', created_at: '2026-01-05T10:00:00Z' },
  { id: ORG_CLIENT, tenant_id: TENANT, parent_organisation_id: null, organisation_type: 'client', legal_name: 'Volta Regional Health Service', is_agency_client: true, status: 'active', created_at: '2026-01-06T10:00:00Z' },
];

export const engagements = [
  { id: 'e0000000-0000-4000-8000-000000000001', tenant_id: TENANT, client_organisation_id: ORG_CLIENT, services: ['publishing'], scope: 'Public health campaigns', content_responsibility: 'shared', starts_on: '2026-01-06', ends_on: null, status: 'active', created_at: '2026-01-06T10:00:00Z' },
];

export const platforms = [
  { id: PLATFORM, code: 'facebook', name: 'Facebook Pages', capabilities: {}, condition: 'Integration target', status: 'pending_approval' },
  { id: '30000000-0000-4000-8000-000000000002', code: 'x', name: 'X', capabilities: {}, condition: null, status: 'suspended' },
];

export const accounts = [
  { id: ACC_OK, tenant_id: TENANT, workspace_id: WS_AGENCY, platform_id: PLATFORM, platform_code: 'facebook', account_name: 'Harmattan News', account_type: 'official_page',
    public_identity: 'Harmattan News (official)', ownership_status: 'verified', connection_status: 'connected', publishing_suspended: false, last_health_status: 'healthy', last_health_check: '2026-03-09T08:00:00Z' },
  { id: ACC_PENDING, tenant_id: TENANT, workspace_id: WS_CLIENT, platform_id: PLATFORM, platform_code: 'facebook', account_name: 'Volta Health', account_type: 'official_page',
    public_identity: 'Volta Health (official)', ownership_status: 'pending', connection_status: 'disconnected', publishing_suspended: false, last_health_status: null, last_health_check: null },
];

export const jobs = [
  { id: JOB, workspace_id: WS_AGENCY, campaign_id: null, version_id: '70000000-0000-4000-8000-000000000001', account_id: ACC_OK, approval_id: 'a0000000-0000-4000-8000-000000000001',
    status: 'queued', scheduled_at: '2026-03-12T10:00:00Z', attempts_made: 0, created_at: '2026-03-09T12:00:00Z' },
];

export const memberships = [
  { id: '40000000-0000-4000-8000-000000000001', tenant_id: TENANT, user_id: OWNER, workspace_id: null, role_code: 'tenant_owner', status: 'active', granted_at: '2026-01-05T10:00:00Z' },
  { id: '40000000-0000-4000-8000-000000000002', tenant_id: TENANT, user_id: MEMBER, workspace_id: WS_AGENCY, role_code: 'content_creator', status: 'active', granted_at: '2026-01-07T10:00:00Z' },
];

export const invitations = [
  { id: '50000000-0000-4000-8000-000000000001', tenant_id: TENANT, workspace_id: WS_AGENCY, email: 'ama@example.org', role_code: 'analyst', status: 'pending', expires_at: '2026-03-17T09:00:00Z', created_at: '2026-03-10T08:00:00Z' },
];

export const rateLimits = [
  { id: '60000000-0000-4000-8000-000000000001', platform_id: PLATFORM, platform_code: 'facebook', scope: 'per_account', operation: 'publish', window_seconds: 3600, max_requests: 25, source: 'Platform documentation' },
];

export function me(roles: string[], workspaceId: string | null = null, tenantType = 'agency') {
  return { user: { id: OWNER, display_name: 'Akosua Mensah' }, tenant_id: TENANT, tenant_type: tenantType, workspace_id: workspaceId, scope: workspaceId ? 'workspace' : 'tenant', roles, permissions: [] };
}
