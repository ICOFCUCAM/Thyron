import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { it } from 'node:test';
import { rehearsalEnv, shellFile } from '../rehearsal-env.ts';

const entry = (n: string) => ({ workspace_id: `w-${n}`, organisation_id: `o-${n}`, accounts: [`a-${n}`],
  tokens: { author: `author.${n}`, reviewer: `reviewer.${n}`, publisher: `publisher.${n}` } });
const data = { database: 'thyron_load_mc', elsewhere: 'eff-region-1-elsewhere', tenants: [entry('1'), entry('2')], outside: [entry('x')] };

it('builds the harness settings from the seed: first tenant, foreign tenant, queued publishing, the load step', () => {
  const v = rehearsalEnv(data, '2m', 'pw');
  assert.equal(v.REHEARSAL_AUTHOR_TOKEN, 'author.1');
  assert.equal(v.REHEARSAL_REVIEWER_TOKEN, 'reviewer.1');
  assert.equal(v.REHEARSAL_FOREIGN_TOKEN, 'author.x');
  assert.equal(v.REHEARSAL_FOREIGN_HOME_REGION, 'eff-region-1-elsewhere');
  assert.equal(v.REHEARSAL_PUBLISH_EXPECT, 'queued');
  assert.equal(v.REHEARSAL_LOAD_ARGS, '-e DURATION=2m -e RATE_SCALE=1 --summary-trend-stats=med,p(95),p(99),max');
  assert.throws(() => rehearsalEnv(data, '2m; rm -rf /', 'pw'));
  assert.throws(() => rehearsalEnv({ ...data, outside: [] }, '2m', 'pw'));
});

it('quotes every value for the shell', () => {
  const file = shellFile({ A: "it's $HOME `x`", B: 'plain' });
  const out = execFileSync('sh', ['-c', `${file}printf '%s|%s' "$A" "$B"`]).toString();
  assert.equal(out, "it's $HOME `x`|plain");
});
