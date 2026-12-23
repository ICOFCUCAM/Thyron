import type { components } from '@thyron/web-core';

type S = components['schemas'];
export type Country = S['Country'];
export type NationalEnvironment = S['NationalEnvironment'];
export type Jurisdiction = S['Jurisdiction'];
export type JurisdictionProfile = S['JurisdictionProfile'];
export type ConfigurationVersion = S['ConfigurationVersion'];
export type LanguagePack = S['LanguagePack'];
export type ServiceModule = S['ServiceModule'];
export type Platform = S['Platform'];
export type ProductVersion = S['ProductVersion'];
export type Deployment = S['Deployment'];
export type DeploymentHealth = S['DeploymentHealth'];
export type Tenant = S['TenantAdminView'];
export type Contract = S['Contract'];
export type Licence = S['Licence'];
export type LicenceTerms = S['LicenceTerms'];
export type ModuleEntitlement = S['ModuleEntitlement'];
export type DeploymentRegistration = S['DeploymentRegistration'];
export type DeploymentRegistrationChange = S['DeploymentRegistrationChange'];
export type Partner = S['Partner'];
export type PartnerCountry = S['PartnerCountry'];
export type PartnerEngineer = S['PartnerEngineer'];
export type PartnerCertification = S['PartnerCertification'];
export type PartnerExpiringCertification = S['PartnerExpiringCertification'];
export type PartnerExpiryResult = S['PartnerExpiryResult'];
export type PartnerRegistryChange = S['PartnerRegistryChange'];
export type SupportArrangement = S['SupportArrangement'];
export type ApprovalMatrix = S['ApprovalMatrix'];
export type ApproverCapacity = S['ApproverCapacity'];
export type ContractLifecycle = S['ContractLifecycle'];
export type ContractDocument = S['ContractDocument'];
export type ContractApproval = S['ContractApproval'];
export type ContractAmendment = S['ContractAmendment'];
export type Milestone = S['Milestone'];
export type SlaCommitment = S['SlaCommitment'];
export type IpSchedule = S['IpSchedule'];
export type Subcontract = S['Subcontract'];
export type MaintenancePeriod = S['MaintenancePeriod'];
export type ReleaseEntitlements = S['ReleaseEntitlements'];
export type RenewalAlert = S['RenewalAlert'];

/** The configuration package (national.configuration_package, migration 0014): the contract types it as an open object. */
export interface ConfigurationPackage {
  environment_id?: string;
  country?: { id?: string; iso_code?: string; name?: string };
  name?: string;
  languages?: { default?: string; additional?: string[] };
  time_zones?: string[];
  currency?: string | null;
  data_residency?: { data_region?: string | null; processing_regions?: string[]; ai_processing_regions?: string[]; cross_border_transfers?: string; deployment_id?: string | null };
  security_requirements?: Record<string, unknown>;
  regulatory_configuration?: Record<string, unknown>;
  platform_availability?: { platform: string; status: string; verified_at?: string | null }[];
  service_availability?: { module: string; status: string; restriction_note?: string | null }[];
  jurisdictions?: { code: string; name: string; level: string; approved_profiles?: { id: string; type: string; version: number; effective_from?: string | null; effective_until?: string | null }[] }[];
}
