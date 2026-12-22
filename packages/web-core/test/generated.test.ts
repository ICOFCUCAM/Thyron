import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generate } from '../scripts/generate.mjs';
import { OPERATIONS, STATUS_VALUES } from '../src/index.js';

describe('generated from the contract', () => {
  it('the committed types and operation table match the contract (run `npm run generate -w packages/web-core`)', async () => {
    const { schema, operations } = await generate();
    const dir = join(__dirname, '..', 'src', 'api', 'generated');
    expect(readFileSync(join(dir, 'schema.ts'), 'utf8') === schema, 'schema.ts is out of date').toBe(true);
    expect(readFileSync(join(dir, 'operations.ts'), 'utf8') === operations, 'operations.ts is out of date').toBe(true);
  });

  it('lists every operation once, with the statuses the components label', () => {
    const keys = OPERATIONS.map((o) => `${o.method} ${o.path}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(OPERATIONS.find((o) => o.operationId === 'createPublishingJobs')).toMatchObject({ idempotencyKey: 'required', workspaceScoped: true });
    expect(OPERATIONS.find((o) => o.operationId === 'getConfigurationPackage')?.staff).toBe(true);
    for (const s of ['draft', 'in_review', 'approved', 'published', 'withdrawn', 'queued', 'failed']) expect(STATUS_VALUES).toContain(s);
  });
});
