import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import 'reflect-metadata';
import { TenantRateLimitGuard } from '../../src/commercial/capacity';
import { RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { APP_GUARD } from '@nestjs/core';
import { parse } from 'yaml';
import { AppModule } from '../../src/app.module';
import { AuthGuard } from '../../src/auth/auth.guard';
import { ALLOW_STAFF, API_KEY_SCOPES, CREDENTIAL, IS_PUBLIC, ROLES, SIGNED_IN, STAFF_ROLES, STATUS_PAGE } from '../../src/auth/decorators';
import { RolesGuard } from '../../src/auth/roles.guard';
import type { AppConfig } from '../../src/config/config';
import { ConnectorRegistry } from '../../src/accounts/connectors';
import { MemoryVault } from '../../src/accounts/vault';
import type { EvidenceStore } from '../../src/intelligence/evidence-store';

/**
 * M11, S-001, S-007: a static check that no route is open by accident.
 *
 * Every route of every controller the application registers carries an
 * explicit access marker: @Roles (customer roles), @Staff (THYRON staff
 * roles), @SignedIn (a verified sign-in before any membership: accepting an
 * invitation) or @Public (health probes only). A route with none of these
 * still needs a signed-in member, because AuthGuard and RolesGuard are global
 * guards; such routes are allowed only when listed below with the reason,
 * and the contract must declare them `any_authenticated`. A new route without
 * a marker therefore fails this test until someone decides, in the open,
 * that any member may call it.
 */
const ANY_MEMBER: Record<string, string> = {
  'GET /global/countries': 'public catalogue (@AllowStaff): supported countries',
  'GET /global/modules': 'public catalogue (@AllowStaff): service modules',
  'GET /global/platforms': 'public catalogue (@AllowStaff): platforms',
  'GET /global/rate-limits': 'public catalogue (@AllowStaff): platform rate limits',
  'GET /global/versions': 'public catalogue (@AllowStaff): released versions',
  'GET /global/language-packs': 'public catalogue (@AllowStaff): language packs',
  'GET /global/agents': 'the AI agent catalogue and its fixed tools',
  'GET /global/ai-task-types': 'public catalogue (@AllowStaff): AI task types',
  'GET /workspaces': 'the caller\'s own workspaces (RLS-filtered)',
  'GET /identity/me': 'the caller\'s own identity and memberships',
  'GET /notifications': 'the caller\'s own notifications (RLS: own rows only, M18)',
  'GET /notifications/summary': 'the caller\'s own unread counts',
  'POST /notifications/{notificationId}/read': 'marks one of the caller\'s own notifications read',
  'POST /notifications/read-all': 'marks the caller\'s own notifications read',
  'GET /notifications/preferences': 'the caller\'s own notification preferences',
  'PUT /notifications/preferences/{kind}': 'the caller\'s own notification preference (mandatory kinds are refused by the database)',
  'GET /publishing/suspension': 'whether the customer\'s publishing is suspended: every member is affected by it',
  'GET /notifications/push': 'the caller\'s own push devices and quiet hours (RLS: own rows only, M21)',
  'POST /notifications/push/devices': 'registers a push device for the caller (RLS: own rows only)',
  'DELETE /notifications/push/devices/{deviceId}': 'removes one of the caller\'s own push devices',
  'PUT /notifications/push/settings': 'the caller\'s own quiet hours',
  'GET /calendar-feeds': 'the caller\'s own calendar feeds (RLS: own rows only, M21)',
  'POST /calendar-feeds': 'a calendar feed for the caller, listing only what their roles see',
  'POST /calendar-feeds/{feedId}/rotate': 'rotates one of the caller\'s own feed addresses',
  'DELETE /calendar-feeds/{feedId}': 'revokes one of the caller\'s own feeds',
  'GET /security/overview': 'the security centre\'s switches for the caller (M22)',
  'GET /security/sign-ins': 'the caller\'s own sign-ins, or those of people they oversee (RLS: identity.actor_oversees_user, M22)',
  'GET /security/devices': 'the caller\'s own devices, or those of people they oversee (RLS, M22)',
  'POST /security/sign-ins/{signInId}/revoke': 'ends one of the caller\'s own sessions, or of someone they oversee (identity.revoke_sign_in decides)',
  'POST /security/devices/{deviceId}/revoke': 'revokes one of the caller\'s own devices, or of someone they oversee (identity.revoke_device decides)',
  'GET /security/sessions': 'the caller\'s own live sessions at the identity provider, or of someone they oversee (identity.overseen_subject decides)',
  'POST /security/sessions/revoke': 'ends a live session of the caller or of someone they oversee (identity.overseen_subject decides)',
  'GET /security/passkeys': 'the caller\'s own passkeys',
  'POST /security/passkeys/{passkeyId}/remove': 'removes one of the caller\'s own passkeys',
  'GET /residency': 'where the caller\'s organisation\'s records are stored; a named record only if RLS lets the caller see it (M22)',
  'GET /explanations/problem': 'the plain-language reading of a problem code: rules, never records (M22)',
  'GET /compliance/ethics-reviews': 'the ethics reviews of sensitive use cases, open to every member (M22, responsible use)',
  'POST /compliance/ethics-reviews/{reviewId}/decision': 'a named reviewer\'s decision; the database admits only the review\'s named reviewers in the configured roles',
  'GET /transparency/reports': 'THYRON\'s published transparency reports, open to every member once publishing is on (M22)',
  'GET /policies': 'the plain-language policy summaries in force, beside the legal text (M22)',
  'GET /support/tickets': 'support tickets the caller may follow (RLS, M22: own tickets; tenant owners and the workspace\'s client administrators all of theirs)',
  'POST /support/tickets': 'any person of the customer may ask THYRON support for help (M22)',
  'GET /support/tickets/{ticketId}': 'one ticket the caller may follow (RLS)',
  'POST /support/tickets/{ticketId}/messages': 'writes on a ticket the caller may follow (the database checks it)',
  'POST /support/tickets/{ticketId}/closure': 'closes a ticket the caller may follow (the database checks it)',
  // M22 E
  'GET /onboarding': 'the customer\'s onboarding progress (counts only); each step says whether the caller\'s roles may act on it',
  'GET /organisation/locale': 'the languages, time zones and currency of the caller\'s own national environment, which every portal needs to show dates (gap G-1); nothing else of it',
  'GET /academy/courses': 'the published courses and the caller\'s own progress (RLS: own rows only)',
  'GET /academy/courses/{versionId}': 'a published course\'s lessons and quiz (never the answer key) and the caller\'s own progress',
  'PUT /academy/courses/{versionId}/progress': 'the caller\'s own lesson progress (the database refuses anyone else\'s)',
  'POST /academy/courses/{versionId}/quiz': 'the caller\'s own quiz attempt (organisation.academy_submit_quiz uses the session\'s actor)',
  'GET /academy/certificates': 'the caller\'s own certificates',
  'GET /academy/certificates/{certificateId}/pdf': 'one of the caller\'s own certificates',
};
/** The status page's public routes (M22, @StatusPage): no sign-in, 404 unless enabled; the contract declares them `public_status`. */
const STATUS_PAGE_CONTROLLER = 'PublicStatusController';
/**
 * Routes for a person signed in to the customer identity provider with no
 * membership: accepting an invitation, and a former owner reading the
 * deletion certificate of a customer that no longer exists (the database
 * matches the hash of their sign-in subject, migration 0028).
 */
const SIGNED_IN_ROUTES = new Set(['POST /invitations/accept', 'GET /compliance/deletion-certificates']);
/** Controllers whose every route is unauthenticated: probes outside /api/v1 with no tenant data. */
const PUBLIC_CONTROLLERS = new Set(['HealthController']);
/**
 * Routes an outside service calls without a THYRON token, authenticated by
 * its own signature, checked in the handler (M19): the e-mail provider's
 * delivery reports. The contract declares them `provider_signed`.
 */
const PROVIDER_SIGNED: Record<string, string> = {
  'POST /notifications/email-events': 'EmailEventsController',
};
/**
 * Routes authenticated by a secret of their own (M21, @Credential), checked
 * against its stored hash in the handler: the controller each belongs to.
 * The contract declares them `credential`.
 */
const CREDENTIAL_CONTROLLERS: Record<string, string> = {
  calendar_feed: 'PersonalController', share_link: 'ExternalAccessController', scim_token: 'ScimController', partner_portal: 'PartnerPortalController',
  certificate_code: 'SuccessController',   // M22: an academy certificate's verification code, looked up in the handler
};
/** The public API (M21, @ApiKey): a workspace API key, never a person's token; the contract declares them `api_key`. */
const API_KEY_CONTROLLERS = new Set(['PublicApiController']);

/**
 * Routes outside /api/v1 that a platform calls without any THYRON token to
 * fetch a version's media at publication (M21): the address itself carries
 * an expiring HMAC signature, checked in the handler, naming one stored
 * object. Not part of the customer API contract.
 */
const SIGNED_URL: Record<string, string> = {
  'GET /media-delivery/{token}': 'MediaDeliveryController',
};

/**
 * The anonymous page-speed beacon (M22, real-user monitoring; off unless
 * RUM_ENABLED): outside /api/v1 like the probes, no token by design (a
 * beacon must not identify anyone), only its fixed measurements accepted.
 */
const ANONYMOUS_BEACON: Record<string, string> = {
  'POST /api/rum/beacon': 'RumController',
};

const contract = parse(readFileSync(join(__dirname, '../../../../packages/contracts/openapi/thyron-api-v1.yaml'), 'utf8'));
const shape = (p: string) => p.replace(/\{[^}]+\}/g, '{}');
const contractRoles = new Map<string, string[]>(Object.entries(contract.paths as Record<string, Record<string, Record<string, unknown>>>)
  .flatMap(([p, ops]) => Object.entries(ops).map(([m, o]) => [`${m.toUpperCase()} ${shape(p)}`, (o['x-thyron-roles'] as string[] | undefined) ?? []] as const)));

const appModule = AppModule.register({
  config: {} as AppConfig, logger: {} as never, pool: {} as never, verifier: {} as never, staffPool: null, staffVerifier: null,
  vault: new MemoryVault(), connectors: new ConnectorRegistry(new Map()), workerPool: null, llm: null, evidenceStore: {} as EvidenceStore,
});
// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
const controllers = (appModule.controllers ?? []) as Function[];

interface Route { controller: string; method: string; path: string; marker: string | null; roles: string[]; credential?: string }
function routes(): Route[] {
  const out: Route[] = [];
  for (const ctl of controllers) {
    const base = String(Reflect.getMetadata(PATH_METADATA, ctl) ?? '');
    for (const name of Object.getOwnPropertyNames(ctl.prototype)) {
      const fn = (ctl.prototype as Record<string, unknown>)[name];
      if (typeof fn !== 'function' || name === 'constructor') continue;
      const path = Reflect.getMetadata(PATH_METADATA, fn);
      if (path === undefined) continue;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, fn) as number]!;
      const full = `/${base}/${path}`.replace(/\/+/g, '/').replace(/^\/api\/v1/, '').replace(/:([A-Za-z]+)/g, '{$1}').replace(/(.)\/$/, '$1');
      const meta = (k: string) => Reflect.getMetadata(k, fn) ?? Reflect.getMetadata(k, ctl);
      const roles = (meta(ROLES) as string[] | undefined) ?? [];
      const staff = (meta(STAFF_ROLES) as string[] | undefined) ?? [];
      const marker = meta(STATUS_PAGE) ? 'status_page' : meta(CREDENTIAL) ? 'credential' : meta(API_KEY_SCOPES) ? 'api_key' : meta(IS_PUBLIC) ? 'public' : staff.length > 0 ? 'staff'
        : roles.length > 0 ? 'roles' : meta(SIGNED_IN) ? 'signed_in' : null;
      out.push({ controller: ctl.name, method, path: full, marker, roles: [...roles, ...staff], credential: meta(CREDENTIAL) });
    }
  }
  return out;
}

describe('route guards (S-001, S-007)', () => {
  const all = routes();

  it('finds every controller the application registers, and every controller file is registered', () => {
    expect(all.length).toBeGreaterThanOrEqual(150);
    const src = join(__dirname, '../../src');
    const files: string[] = [];
    const walk = (d: string) => readdirSync(d, { withFileTypes: true }).forEach((e) =>
      e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.ts') && files.push(join(d, e.name)));
    walk(src);
    const declared = files.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/@Controller\([^)]*\)\s*(?:@\w+\([^)]*\)\s*)*export class (\w+)/g)].map((m) => m[1]!));
    expect(declared.length).toBeGreaterThan(0);
    expect(declared.filter((c) => !controllers.some((k) => k.name === c))).toEqual([]);
  });

  it('AuthGuard and RolesGuard are global guards (then the licence rate limit, M18), and no controller replaces them', () => {
    const guards = (appModule.providers ?? []).filter((p) => typeof p === 'object' && 'provide' in p && p.provide === APP_GUARD)
      .map((p) => (p as { useClass: unknown }).useClass);
    expect(guards).toEqual([AuthGuard, RolesGuard, TenantRateLimitGuard]);
    for (const ctl of controllers) {
      expect(Reflect.getMetadata(GUARDS_METADATA, ctl)).toBeUndefined();
      for (const name of Object.getOwnPropertyNames(ctl.prototype)) {
        const fn = (ctl.prototype as Record<string, unknown>)[name];
        if (typeof fn === 'function') expect(Reflect.getMetadata(GUARDS_METADATA, fn)).toBeUndefined();
      }
    }
  });

  it.each(all.map((r) => [`${r.method} ${r.path}`, r] as const))('%s has an explicit access marker', (key, r) => {
    if (r.marker === 'status_page') {
      expect(r.controller).toBe(STATUS_PAGE_CONTROLLER);
      expect(r.path.startsWith('/status/')).toBe(true);
      expect(contractRoles.get(shape(key))).toEqual(['public_status']);
      return;
    }
    if (r.marker === 'credential') {
      expect(r.controller).toBe(CREDENTIAL_CONTROLLERS[r.credential!]);
      expect(contractRoles.get(shape(key))).toEqual(['credential']);
      return;
    }
    if (r.marker === 'api_key') {
      expect(API_KEY_CONTROLLERS.has(r.controller)).toBe(true);
      expect(r.path.startsWith('/public/')).toBe(true);
      expect(contractRoles.get(shape(key))).toEqual(['api_key']);
      return;
    }
    if (r.marker === 'public' && PROVIDER_SIGNED[key] !== undefined) {
      expect(r.controller).toBe(PROVIDER_SIGNED[key]);
      expect(contractRoles.get(shape(key))).toEqual(['provider_signed']);
      return;
    }
    if (r.marker === 'public' && SIGNED_URL[key] !== undefined) {
      expect(r.controller).toBe(SIGNED_URL[key]);
      expect(r.path.startsWith('/api/')).toBe(false);
      return;
    }
    if (r.marker === 'public' && ANONYMOUS_BEACON[key] !== undefined) {
      expect(r.controller).toBe(ANONYMOUS_BEACON[key]);
      expect(r.path.startsWith('/api/v1/')).toBe(false);
      expect(contractRoles.get(shape(key))).toBeUndefined();
      return;
    }
    if (r.marker === 'public') {
      expect(PUBLIC_CONTROLLERS.has(r.controller)).toBe(true);
      expect(r.path.startsWith('/health/')).toBe(true);
      return;
    }
    if (r.marker === null) {
      expect(ANY_MEMBER[key]).toBeDefined();
      expect(contractRoles.get(shape(key))).toContain('any_authenticated');
      return;
    }
    expect(['staff', 'roles', 'signed_in']).toContain(r.marker);
    if (r.marker === 'signed_in') expect(SIGNED_IN_ROUTES.has(key)).toBe(true);
  });

  it('every listed any-member route still exists and has no marker (the list stays truthful)', () => {
    const unmarked = all.filter((r) => r.marker === null).map((r) => `${r.method} ${r.path}`).sort();
    expect(unmarked).toEqual(Object.keys(ANY_MEMBER).sort());
  });

  it('@Public is used by the health probes and the listed provider-signed and signed-address routes only, and @AllowStaff only on the read-only catalogue', () => {
    const open = all.filter((r) => r.marker === 'public' && PROVIDER_SIGNED[`${r.method} ${r.path}`] === undefined && SIGNED_URL[`${r.method} ${r.path}`] === undefined
      && ANONYMOUS_BEACON[`${r.method} ${r.path}`] === undefined);
    expect(all.filter((r) => r.marker === 'public' && ANONYMOUS_BEACON[`${r.method} ${r.path}`] !== undefined).map((r) => `${r.method} ${r.path}`).sort())
      .toEqual(Object.keys(ANONYMOUS_BEACON).sort());
    expect(all.filter((r) => r.marker === 'public' && SIGNED_URL[`${r.method} ${r.path}`] !== undefined).map((r) => `${r.method} ${r.path}`).sort())
      .toEqual(Object.keys(SIGNED_URL).sort());
    expect(open.map((r) => r.controller)).toEqual(expect.arrayContaining(['HealthController']));
    expect(new Set(open.map((r) => r.controller))).toEqual(PUBLIC_CONTROLLERS);
    expect(all.filter((r) => r.marker === 'public' && PROVIDER_SIGNED[`${r.method} ${r.path}`] !== undefined).map((r) => `${r.method} ${r.path}`).sort())
      .toEqual(Object.keys(PROVIDER_SIGNED).sort());
    // Credential routes are public to the guards but each checks its own secret, in the listed controllers only.
    expect(new Set(all.filter((r) => r.marker === 'credential').map((r) => r.controller))).toEqual(new Set(Object.values(CREDENTIAL_CONTROLLERS)));
    const allowStaff = controllers.filter((c) => Reflect.getMetadata(ALLOW_STAFF, c)).map((c) => c.name);
    expect(allowStaff).toEqual(['CatalogueController']);
    expect(all.filter((r) => r.controller === 'CatalogueController').every((r) => r.method === 'GET')).toBe(true);
  });

  it('no role list is empty and every role named is a known role', () => {
    const known = new Set(['tenant_owner', 'tenant_operator', 'client_admin', 'editorial_manager', 'content_creator', 'publishing_operator', 'analyst',
      'compliance_officer', 'auditor', 'case_investigator', 'evidence_custodian', 'incident_coordinator', 'authorisation_officer', 'contract_manager',
      'licence_admin', 'platform_super_admin', 'platform_operator', 'national_admin', 'commercial_admin', 'deployment_reporter', 'external_counsel']);
    for (const r of all.filter((x) => x.marker === 'roles' || x.marker === 'staff')) {
      expect(r.roles.length).toBeGreaterThan(0);
      expect(r.roles.filter((x) => !known.has(x))).toEqual([]);
    }
  });
});
