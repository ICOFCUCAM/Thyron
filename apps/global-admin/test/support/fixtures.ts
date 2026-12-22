/** Ghana: the worked example (not a default — every value is explicit). */
export const GH_COUNTRY = { id: 'c0000000-0000-4000-8000-0000000000a1', iso_code: 'GH', name: 'Ghana', status: 'supported' };
export const GH_ENV = {
  id: 'e0000000-0000-4000-8000-0000000000a1', country_id: GH_COUNTRY.id, country_code: 'GH', name: 'Ghana national', default_language: 'en', additional_languages: [],
  default_currency: 'GHS', time_zones: ['Africa/Accra'], deployment_id: null, data_region: 'af-south-1', processing_regions: ['af-south-1'], ai_processing_regions: ['af-south-1'],
  cross_border_transfers: 'with_safeguards', security_requirements: { mfa_required: true, session_timeout_minutes: 30 }, configuration: {}, configuration_version: 3, status: 'pending_validation',
};
export const GH_JURISDICTION = { id: 'd0000000-0000-4000-8000-0000000000a1', national_environment_id: GH_ENV.id, code: 'GH', name: 'Ghana', level: 'national', parent_id: null };
export function ghPackage(approved: { effective_from: string; effective_until?: string | null }[] = []) {
  return {
    environment_id: GH_ENV.id, country: { id: GH_COUNTRY.id, iso_code: 'GH', name: 'Ghana' }, name: GH_ENV.name,
    languages: { default: 'en', additional: [] }, time_zones: ['Africa/Accra'], currency: 'GHS',
    data_residency: { data_region: 'af-south-1', processing_regions: ['af-south-1'], ai_processing_regions: ['af-south-1'], cross_border_transfers: 'with_safeguards', deployment_id: null },
    security_requirements: { mfa_required: true, session_timeout_minutes: 30 }, regulatory_configuration: {}, platform_availability: [], service_availability: [],
    jurisdictions: [{ code: 'GH', name: 'Ghana', level: 'national', approved_profiles: approved.map((a, i) => ({ id: `p-${i}`, type: 'data_protection', version: 1, effective_until: null, ...a })) }],
  };
}
export const GH_TENANT = {
  id: 'a1000000-0000-4000-8000-000000000000', national_environment_id: GH_ENV.id, tenant_type: 'government', edition: 'national', legal_name: 'Ghana Example Ministry',
  registration_country: 'GH', status: 'onboarding', publishing_suspended: false, created_at: '2026-12-01T10:00:00Z',
};
export const DEPLOYMENT = { id: 'f2000000-0000-4000-8000-000000000001', code: 'af-shared-1', deployment_mode: 'shared_cloud', region: 'af-south-1', status: 'active', product_version_id: null };
export const HEALTH = {
  deployment_id: DEPLOYMENT.id, code: 'af-shared-1', region: 'af-south-1', deployment_mode: 'shared_cloud', deployment_status: 'active', health: 'healthy',
  reported_at: '2026-12-22T09:00:00Z', registered_version: '1.0.0', reported_version: '1.0.0', version_drift: false, active_environments: 1,
};
export const MONITORING = { generated_at: '2026-12-22T09:05:00Z', summary: { healthy: 1, degraded: 0, down: 0, stale: 0, not_monitored: 0 }, deployments: [HEALTH] };
