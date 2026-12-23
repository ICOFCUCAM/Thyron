/**
 * The certified-partner programme (migration 0030; docs/partners/PROGRAMME.md):
 * the values the contract names, and the lifecycles the database enforces.
 * The console uses them only to offer sensible choices; the API decides.
 */
export const PARTNER_STATUSES = ['onboarding', 'active', 'suspended', 'terminated'] as const;
export const TERMS_STATUSES = ['none', 'negotiation', 'signed', 'terminated'] as const;
export const SCOPES = ['installation', 'support', 'sovereign_operation', 'managed_operations'] as const;
export const LEVELS = ['associate', 'professional', 'expert'] as const;
export const SUPPORT_TIERS = ['standard', 'extended_hours', 'platform_24x7', 'national_managed'] as const;
export const CERTIFICATION_STATUSES = ['pending', 'active', 'suspended', 'revoked', 'expired', 'superseded', 'withdrawn'] as const;
export const ARRANGEMENT_STATUSES = ['planned', 'active', 'suspended', 'ended', 'cancelled'] as const;
/** The expiry windows the console offers, in days. */
export const EXPIRY_WINDOWS = [30, 60, 90, 180] as const;

export const PARTNER_NEXT: Record<string, string[]> = {
  onboarding: ['active', 'terminated'], active: ['suspended', 'terminated'], suspended: ['active', 'terminated'], terminated: [],
};
export const ENGINEER_NEXT: Record<string, string[]> = { active: ['suspended', 'removed'], suspended: ['active', 'removed'], removed: [] };
export const ARRANGEMENT_NEXT: Record<string, string[]> = {
  planned: ['active', 'cancelled'], active: ['suspended', 'ended'], suspended: ['active', 'ended'], ended: [], cancelled: [],
};

/** What a super administrator may do with a certification in each state. */
export type CertificationAction = 'issue' | 'suspend' | 'reinstate' | 'revoke' | 'withdraw' | 'renew';
export const CERTIFICATION_ACTIONS: Record<string, CertificationAction[]> = {
  pending: ['issue', 'withdraw'], active: ['suspend', 'revoke', 'renew'], suspended: ['reinstate', 'revoke'], expired: ['renew'],
  revoked: [], superseded: [], withdrawn: [],
};

/** A certification may last at most three years (the database checks it too). */
export const MAX_CERTIFICATION_DAYS = 1096;
