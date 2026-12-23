import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { parse } from 'yaml';
import { GlobalAdminController } from '../../src/global/admin.controller';
import { CatalogueController } from '../../src/global/catalogue.controller';
import { IdentityController } from '../../src/identity/identity.controller';
import { NationalController } from '../../src/national/national.controller';
import { TenantsController } from '../../src/global/tenants.controller';
import { OrganisationController } from '../../src/organisation/organisation.controller';
import { AccountsController } from '../../src/accounts/accounts.controller';
import { AiController } from '../../src/ai/ai.controller';
import { ContentController } from '../../src/content/content.controller';
import { CampaignsController, PublishingController } from '../../src/publishing/publishing.controller';
import { AnalyticsController } from '../../src/analytics/analytics.controller';
import { CasesController } from '../../src/intelligence/cases.controller';
import { IncidentsController } from '../../src/intelligence/incidents.controller';
import { ComplianceController } from '../../src/compliance/compliance.controller';
import { IntelligenceController } from '../../src/intelligence/intelligence.controller';
import { EditorialController } from '../../src/content/editorial.controller';
import { PortabilityController } from '../../src/portability/portability.controller';
import { DeploymentRegistrationsController } from '../../src/portability/registrations.controller';
import { TenantDeletionsController } from '../../src/portability/tenant-deletions.controller';
import { NotificationsController, StaffNotificationsController } from '../../src/notifications/notifications.controller';
import { PlatformOperationsController } from '../../src/global/operations.controller';
import { ComplianceOperationsController } from '../../src/compliance/operations.controller';
import { ALLOW_STAFF, ROLES, SIGNED_IN, STAFF_ROLES } from '../../src/auth/decorators';

/**
 * Contract test: every /api/v1 route the service implements is an operation
 * of packages/contracts/openapi/thyron-api-v1.yaml, and its roles match the
 * contract's x-thyron-roles; staff routes use the staffBearer scheme.
 */
const contract = parse(readFileSync(join(__dirname, '../../../../packages/contracts/openapi/thyron-api-v1.yaml'), 'utf8'));
const controllers = [IdentityController, CatalogueController, GlobalAdminController, NationalController, TenantsController, OrganisationController, AccountsController,
  AiController, ContentController, EditorialController, PublishingController, CampaignsController,
  AnalyticsController, IntelligenceController, CasesController, IncidentsController, ComplianceController, DeploymentRegistrationsController, PortabilityController,
  TenantDeletionsController, NotificationsController, StaffNotificationsController, PlatformOperationsController, ComplianceOperationsController];

interface Route { method: string; path: string; roles: string[] | undefined; staff: string[] | undefined; allowStaff: boolean; signedIn: boolean }

function routes(): Route[] {
  const out: Route[] = [];
  for (const ctl of controllers) {
    const base = String(Reflect.getMetadata(PATH_METADATA, ctl));
    const classAllow = Boolean(Reflect.getMetadata(ALLOW_STAFF, ctl));
    for (const name of Object.getOwnPropertyNames(ctl.prototype)) {
      const fn = (ctl.prototype as unknown as Record<string, unknown>)[name];
      if (typeof fn !== 'function' || name === 'constructor') continue;
      const path = Reflect.getMetadata(PATH_METADATA, fn);
      if (path === undefined) continue;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, fn) as number]!.toLowerCase();
      const full = `/${base}/${path}`.replace(/\/+/g, '/').replace(/^\/api\/v1/, '').replace(/:([A-Za-z]+)/g, '{$1}').replace(/(.)\/$/, '$1');
      out.push({ method, path: full, roles: Reflect.getMetadata(ROLES, fn), staff: Reflect.getMetadata(STAFF_ROLES, fn), allowStaff: classAllow,
        signedIn: Boolean(Reflect.getMetadata(SIGNED_IN, fn)) });
    }
  }
  return out;
}

/** Path parameter names may differ (`:id` and `{countryId}`): compare the shape. */
const shape = (p: string) => p.replace(/\{[^}]+\}/g, '{}');
const contractOps = Object.entries(contract.paths as Record<string, Record<string, Record<string, unknown>>>)
  .flatMap(([p, ops]) => Object.entries(ops).map(([m, o]) => ({ key: `${m} ${shape(p)}`, op: o })));
const byKey = new Map(contractOps.map((x) => [x.key, x.op]));

describe('implementation matches the contract', () => {
  const all = routes();
  it('finds the implemented routes', () => expect(all.length).toBeGreaterThanOrEqual(20));

  it.each(all.map((r) => [`${r.method.toUpperCase()} ${r.path}`, r]))('%s is in the contract with matching roles', (_n, r) => {
    const op = byKey.get(`${r.method} ${shape(r.path)}`);
    expect(op).toBeDefined();
    const declared = (op!['x-thyron-roles'] as string[]).slice().sort();
    if (r.staff) {
      expect(declared).toEqual(r.staff.slice().sort());
      expect(op!.security).toEqual([{ staffBearer: [] }]);
    } else if (r.signedIn) {
      expect(declared).toEqual(['signed_in']);
    } else if (r.roles) {
      expect(declared).toEqual(r.roles.slice().sort());
    } else {
      expect(declared).toContain('any_authenticated');
    }
  });
});
