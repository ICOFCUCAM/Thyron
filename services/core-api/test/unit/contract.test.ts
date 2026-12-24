import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import 'reflect-metadata';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { parse } from 'yaml';
import { AppModule } from '../../src/app.module';
import { ConnectorRegistry } from '../../src/accounts/connectors';
import { MemoryVault } from '../../src/accounts/vault';
import type { AppConfig } from '../../src/config/config';
import type { EvidenceStore } from '../../src/intelligence/evidence-store';
import { ALLOW_STAFF, API_KEY_SCOPES, CREDENTIAL, IS_PUBLIC, ROLES, SIGNED_IN, STAFF_ROLES, STATUS_PAGE } from '../../src/auth/decorators';

/**
 * Contract test, both ways: every /api/v1 route the service implements is an
 * operation of packages/contracts/openapi/thyron-api-v1.yaml, with the
 * contract's x-thyron-roles and, for staff routes, the staffBearer scheme;
 * and every operation the contract declares is implemented (M18: no
 * declared-but-missing operation).
 */
const contract = parse(readFileSync(join(__dirname, '../../../../packages/contracts/openapi/thyron-api-v1.yaml'), 'utf8'));
/** Every controller the application registers (AppModule), not a list kept by hand. */
// eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
const controllers = (AppModule.register({ config: {} as AppConfig, logger: {} as never, pool: {} as never, verifier: {} as never, staffPool: null, staffVerifier: null,
  vault: new MemoryVault(), connectors: new ConnectorRegistry(new Map()), workerPool: null, llm: null, evidenceStore: {} as EvidenceStore }).controllers ?? []) as Function[];

interface Route { method: string; path: string; roles: string[] | undefined; staff: string[] | undefined; allowStaff: boolean; signedIn: boolean; isPublic: boolean;
  credential: string | undefined; apiScopes: string[] | undefined; statusPage: boolean }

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
      // Only the public API is in the contract: the liveness and readiness probes are not.
      if (!`/${base}/`.replace(/\/+/g, '/').startsWith('/api/v1/')) continue;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, fn) as number]!.toLowerCase();
      const full = `/${base}/${path}`.replace(/\/+/g, '/').replace(/^\/api\/v1/, '').replace(/:([A-Za-z]+)/g, '{$1}').replace(/(.)\/$/, '$1');
      out.push({ method, path: full, roles: Reflect.getMetadata(ROLES, fn), staff: Reflect.getMetadata(STAFF_ROLES, fn), allowStaff: classAllow,
        signedIn: Boolean(Reflect.getMetadata(SIGNED_IN, fn)), isPublic: Boolean(Reflect.getMetadata(IS_PUBLIC, fn) ?? Reflect.getMetadata(IS_PUBLIC, ctl)),
        credential: Reflect.getMetadata(CREDENTIAL, fn), apiScopes: Reflect.getMetadata(API_KEY_SCOPES, fn),
        statusPage: Boolean(Reflect.getMetadata(STATUS_PAGE, fn) ?? Reflect.getMetadata(STATUS_PAGE, ctl)) });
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
    } else if (r.credential) {
      // Authenticated by a secret of its own, checked against its hash in the handler (M21): a feed's or share link's address, a SCIM token, a partner sign-in.
      expect(declared).toEqual(['credential']);
      expect(op!['x-thyron-credential']).toBe(r.credential);
    } else if (r.apiScopes) {
      // The public API (M21): a workspace API key holding the scope.
      expect(declared).toEqual(['api_key']);
      expect(op!.security).toEqual([{ apiKey: [] }]);
      expect((op!['x-thyron-api-scopes'] as string[]).slice().sort()).toEqual(r.apiScopes.slice().sort());
    } else if (r.statusPage) {
      // The status page's public routes (M22): no sign-in, off unless the deployment enabled the page.
      expect(declared).toEqual(['public_status']);
      expect(op!.security).toEqual([]);
      expect(r.path.startsWith('/status/')).toBe(true);
    } else if (r.isPublic) {
      // Called by an outside service and authenticated by its signature (M19): no THYRON token.
      expect(declared).toEqual(['provider_signed']);
      expect(op!.security).toEqual([]);
    } else if (r.signedIn) {
      expect(declared).toEqual(['signed_in']);
    } else if (r.roles) {
      expect(declared).toEqual(r.roles.slice().sort());
    } else {
      expect(declared).toContain('any_authenticated');
    }
  });

  it.each(contractOps.map((x) => [x.key]))('%s, declared in the contract, is implemented', (key) => {
    expect(new Set(all.map((r) => `${r.method} ${shape(r.path)}`)).has(key)).toBe(true);
  });
});
