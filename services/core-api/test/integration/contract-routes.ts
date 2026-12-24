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

/**
 * The operations of packages/contracts/openapi/thyron-api-v1.yaml, and which
 * of them the application implements (from the controllers' route metadata),
 * for the suites generated from the contract (M11: isolation and security
 * acceptance).
 */
export type Schema = Record<string, unknown>;
export interface Op {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  path: string;
  staff: boolean;
  params: string[];
  roles: string[];
  /** Called with a secret URL, a SCIM or partner token, or a workspace API key, not a person's sign-in (M21 `credential` and `api_key`). */
  credential: boolean;
  body: Schema | null;
}

export const contract = parse(readFileSync(join(__dirname, '../../../../packages/contracts/openapi/thyron-api-v1.yaml'), 'utf8'));

export const ops: Op[] = Object.entries(contract.paths as Record<string, Record<string, Schema>>).flatMap(([path, byMethod]) =>
  Object.entries(byMethod).filter(([m]) => ['get', 'post', 'put', 'patch', 'delete'].includes(m)).map(([method, o]) => ({
    method: method as Op['method'], path,
    staff: JSON.stringify(o.security ?? null) === JSON.stringify([{ staffBearer: [] }]),
    params: [...path.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]!),
    roles: (o['x-thyron-roles'] as string[] | undefined) ?? [],
    credential: ((o['x-thyron-roles'] as string[] | undefined) ?? []).some((r) => r === 'credential' || r === 'api_key' || r === 'public_status'),
    body: ((o.requestBody as Schema | undefined)?.content as Record<string, { schema: Schema }> | undefined)?.['application/json']?.schema ?? null,
  })));

/** Path parameter names may differ (`:id` and `{countryId}`): compare the shape. */
export const shape = (p: string) => p.replace(/\{[^}]+\}/g, '{}');

/** `method shape` of every route the application registers. */
export function implementedRoutes(): Set<string> {
  const m = AppModule.register({ config: {} as AppConfig, logger: {} as never, pool: {} as never, verifier: {} as never, staffPool: null, staffVerifier: null,
    vault: new MemoryVault(), connectors: new ConnectorRegistry(new Map()), workerPool: null, llm: null, evidenceStore: {} as EvidenceStore });
  const out = new Set<string>();
  // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
  for (const ctl of (m.controllers ?? []) as Function[]) {
    const base = String(Reflect.getMetadata(PATH_METADATA, ctl) ?? '');
    for (const name of Object.getOwnPropertyNames(ctl.prototype)) {
      const fn = (ctl.prototype as Record<string, unknown>)[name];
      if (typeof fn !== 'function' || name === 'constructor' || Reflect.getMetadata(PATH_METADATA, fn) === undefined) continue;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, fn) as number]!.toLowerCase();
      const full = `/${base}/${Reflect.getMetadata(PATH_METADATA, fn)}`.replace(/\/+/g, '/').replace(/^\/api\/v1/, '').replace(/:([A-Za-z]+)/g, '{$1}').replace(/(.)\/$/, '$1');
      out.add(`${method} ${shape(full)}`);
    }
  }
  return out;
}

/** Resolves a $ref to its schema. */
export function resolveSchema(s: Schema | undefined): Schema {
  let cur = s ?? {};
  while (typeof cur.$ref === 'string') cur = contract.components.schemas[(cur.$ref as string).split('/').pop()!] as Schema;
  return cur;
}

/** The top-level property names a request body schema allows. */
export function bodyProperties(s: Schema | null): string[] {
  if (!s) return [];
  const r = resolveSchema(s);
  const parts = [r, ...((r.allOf as Schema[] | undefined) ?? []).map(resolveSchema), ...((r.oneOf as Schema[] | undefined) ?? []).map(resolveSchema)];
  return [...new Set(parts.flatMap((p) => Object.keys((p.properties as Schema | undefined) ?? {})))];
}
