import type { components } from '@thyron/web-core';

export type RoleCode = components['schemas']['Membership']['role_code'];
export type InvitableRole = components['schemas']['MembershipInvite']['role_code'];

/**
 * The roles each operation of the contract accepts (`x-thyron-roles` of
 * packages/contracts/openapi/thyron-api-v1.yaml; a test keeps this table in
 * step with it). The application uses it only to choose what to offer: the
 * API and the database remain the authority, and every refusal is shown.
 */
export const OPERATION_ROLES = {
  listOrganisations: ['tenant_owner', 'tenant_operator'],
  getCapacity: ['tenant_owner', 'contract_manager', 'licence_admin', 'client_admin'],
  createOrganisation: ['tenant_owner'],
  getOrganisationHierarchy: ['tenant_owner', 'tenant_operator'],
  createUnitLevel: ['tenant_owner'],
  createUnit: ['tenant_owner'],
  listEngagements: ['tenant_owner', 'tenant_operator'],
  registerClient: ['tenant_owner'],
  createWorkspace: ['tenant_owner'],
  updateWorkspace: ['tenant_owner'],
  listMemberships: ['tenant_owner', 'client_admin', 'auditor'],
  inviteMember: ['tenant_owner', 'client_admin'],
  updateMembershipStatus: ['tenant_owner', 'client_admin'],
  revokeMembership: ['tenant_owner', 'client_admin'],
  listInvitations: ['tenant_owner', 'client_admin'],
  revokeInvitation: ['tenant_owner', 'client_admin'],
  listAccounts: ['tenant_owner', 'client_admin', 'publishing_operator', 'editorial_manager', 'analyst'],
  getAccount: ['tenant_owner', 'client_admin', 'publishing_operator', 'editorial_manager', 'analyst'],
  getAccountSummary: ['tenant_owner', 'client_admin', 'analyst'],
  registerAccount: ['tenant_owner', 'client_admin'],
  registerAccountsInBulk: ['tenant_owner', 'client_admin'],
  verifyAccountOwnership: ['tenant_owner', 'client_admin'],
  connectAccount: ['tenant_owner', 'client_admin'],
  completeAccountConnection: ['tenant_owner', 'client_admin'],
  getAccountHealth: ['tenant_owner', 'client_admin', 'publishing_operator'],
  checkAccountHealth: ['tenant_owner', 'client_admin', 'publishing_operator'],
  setAccountPublishingSuspension: ['tenant_owner', 'client_admin'],
  revokeAccount: ['tenant_owner', 'client_admin'],
  listPublishingJobs: ['publishing_operator', 'editorial_manager', 'analyst'],
  getPublishingJob: ['publishing_operator', 'editorial_manager'],
  listPublishingReceipts: ['publishing_operator', 'editorial_manager', 'auditor'],
  listCampaigns: ['publishing_operator', 'editorial_manager', 'analyst'],
  getAnalyticsOverview: ['analyst', 'client_admin', 'editorial_manager'],
  listAccountMetrics: ['analyst', 'client_admin'],
  listModuleEntitlements: ['tenant_owner', 'contract_manager', 'licence_admin', 'client_admin'],
} as const satisfies Record<string, readonly RoleCode[]>;

export type GuardedOperation = keyof typeof OPERATION_ROLES;

export function allows(op: GuardedOperation, roles: readonly string[]): boolean {
  return (OPERATION_ROLES[op] as readonly string[]).some((r) => roles.includes(r));
}

/** Roles held at workspace level (database: identity.roles.scope = 'workspace'); the others are tenant roles. */
export const WORKSPACE_ROLES: readonly InvitableRole[] = [
  'client_admin', 'editorial_manager', 'content_creator', 'publishing_operator', 'analyst', 'case_investigator', 'evidence_custodian', 'incident_coordinator',
];
export const TENANT_ROLES: readonly InvitableRole[] = [
  'tenant_owner', 'tenant_operator', 'compliance_officer', 'auditor', 'authorisation_officer', 'contract_manager', 'licence_admin',
];

export function isWorkspaceRole(role: string): boolean {
  return (WORKSPACE_ROLES as readonly string[]).includes(role);
}

/**
 * The roles the caller may grant in a place, as ADR-0027 decision 3 says
 * (the database enforces it; this only shapes the form): a tenant owner may
 * grant any customer role; a client administrator may grant workspace roles
 * other than client administrator, in its own workspace only; nobody else
 * grants anything, and nobody grants more than they hold.
 *
 * `tenantRoles` are the caller's tenant-level roles; `workspaceRoles` its
 * roles in `workspaceId` (null: an organisation-wide grant).
 */
export function grantableRoles(tenantRoles: readonly string[], workspaceRoles: readonly string[], workspaceId: string | null): InvitableRole[] {
  if (tenantRoles.includes('tenant_owner')) return workspaceId ? [...WORKSPACE_ROLES] : [...TENANT_ROLES];
  if (workspaceId && workspaceRoles.includes('client_admin')) return WORKSPACE_ROLES.filter((r) => r !== 'client_admin');
  return [];
}
