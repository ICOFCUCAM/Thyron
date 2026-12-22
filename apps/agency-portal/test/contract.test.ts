import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { OPERATION_ROLES } from '../src/lib/roles.js';

const CONTRACT = join(__dirname, '../../../packages/contracts/openapi/thyron-api-v1.yaml');

interface Operation { operationId?: string; 'x-thyron-roles'?: string[] }

/** The roles each operation accepts, as the contract states them (x-thyron-roles). */
function contractRoles(): Map<string, string[]> {
  const doc = parse(readFileSync(CONTRACT, 'utf8')) as { paths: Record<string, Record<string, Operation>> };
  const out = new Map<string, string[]>();
  for (const item of Object.values(doc.paths)) for (const op of Object.values(item)) if (op && typeof op === 'object' && op.operationId) out.set(op.operationId, op['x-thyron-roles'] ?? []);
  return out;
}

describe('the role table the navigation uses mirrors the contract', () => {
  const roles = contractRoles();
  for (const [op, expected] of Object.entries(OPERATION_ROLES)) {
    it(op, () => {
      expect(roles.has(op), `${op} is not in the contract`).toBe(true);
      // Customer roles only: staff roles never reach this application.
      const customer = roles.get(op)!.filter((r) => !/^(platform_|national_admin|platform_operator|deployment_reporter)/.test(r));
      expect([...expected].sort()).toEqual(customer.sort());
    });
  }
});
