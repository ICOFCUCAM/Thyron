/** A THYRON staff member or service account of the global control plane. */
export interface StaffPrincipal {
  operatorId: string;
  displayName: string;
  kind: 'human' | 'service';
  role: 'platform_super_admin' | 'platform_operator' | 'deployment_reporter' | 'national_admin' | 'commercial_admin';
  /** national_admin only: the one national environment the account administers (migration 0014). */
  environmentId: string | null;
  subject: string;
}

export interface StaffRow {
  operator_id: string;
  display_name: string;
  kind: 'human' | 'service';
  role_code: StaffPrincipal['role'];
  environment_id: string | null;
}
