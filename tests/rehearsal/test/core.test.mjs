// The rehearsal runner's pure parts, and the consistency of its files:
//   node --test tests/rehearsal/test/*.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ConfigError, ITEM_ID, Recorder, jwtClaims, pkce, problemCode, readConfig, redact, renderMarkdown, reportDate, runTag, selectItems, totp } from '../lib/core.mjs';
import { FIXTURE, ITEMS, PERSONAS } from '../run.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '../../..');
const read = (rel) => readFileSync(join(REPO, rel), 'utf8');

test('one-time codes follow RFC 6238 (its SHA-1 test vectors, 6 digits)', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'; // base32 of "12345678901234567890"
  assert.equal(totp(secret, 59 * 1000), '287082');
  assert.equal(totp(secret, 1111111109 * 1000), '081804');
  assert.equal(totp(secret, 1234567890 * 1000), '005924');
  assert.equal(totp(secret.toLowerCase().replace(/(.{4})/g, '$1 '), 59 * 1000), '287082');
  assert.throws(() => totp('not base32!'), ConfigError);
});

test('PKCE S256: the challenge is the verifier\'s SHA-256, base64url (RFC 7636 appendix B)', () => {
  assert.equal(pkce('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk').challenge, 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  const v = pkce();
  assert.match(v.verifier, /^[A-Za-z0-9_-]{43}$/);
});

test('a run\'s tag is unique and sortable, and safe in names and e-mail addresses', () => {
  const t = runTag(new Date('2026-12-24T18:05:00Z'), 'abc123');
  assert.equal(t, 'R2612241805-abc123');
  assert.notEqual(runTag(), runTag());
  assert.match(runTag(), /^R\d{10}-[0-9a-f]{6}$/);
  assert.equal(reportDate(new Date('2026-12-24T23:59:00Z')), '2026-12-24');
});

test('redaction removes tokens, secret-named values, query strings and the given literals', () => {
  const jwt = `eyJhbGciOiJSUzI1NiJ9.${Buffer.from('{"sub":"x"}').toString('base64url')}AAAAAAAA.c2lnbmF0dXJlc2lnbmF0dXJl`;
  const out = redact({
    note: `Bearer abcdefghijkl and ${jwt}`, password: 'hunter2hunter2', nested: { totp_secret: 'JBSWY3DPEHPK3PXP', fine: 'kept' },
    url: 'https://id.example/cb?code=abc&state=x', list: ['my-long-password-1'], verification_code: 'CERT-1234',
  }, ['my-long-password-1']);
  const s = JSON.stringify(out);
  assert.doesNotMatch(s, /abcdefghijkl|hunter2|JBSWY3DP|code=abc|my-long-password-1|CERT-1234|eyJhbGci/);
  assert.equal(out.nested.fine, 'kept');
  assert.equal(out.url, 'https://id.example/cb?[query]');
});

test('the configuration names every address; dev-idp is for this machine only; no default site', () => {
  assert.throws(() => readConfig([], {}), /--api/);
  assert.throws(() => readConfig(['--api', 'http://api.example'], {}), /https/);
  assert.throws(() => readConfig(['--api', 'https://api.example'], {}), /--id/);
  assert.throws(() => readConfig(['--api', 'https://api.example', '--id', 'https://id.example'], {}), /--client-url/);
  assert.throws(() => readConfig(['--api', 'https://api.example', '--id', 'https://id.example', '--client-url', 'https://c.example', '--admin-url', 'https://a.example'], {}), /--credentials/);
  const k = readConfig(['--api', 'https://api.example/', '--id', 'https://id.example', '--client-url', 'https://c.example', '--admin-url', 'https://a.example', '--credentials', '/secure/c.json'], {});
  assert.equal(k.api, 'https://api.example');
  assert.equal(k.customerIssuer, 'https://id.example/realms/thyron');
  assert.equal(k.staffIssuer, 'https://id.example/realms/thyron-staff');
  const e = readConfig([], { THYRON_REHEARSAL_API_URL: 'http://127.0.0.1:8080', THYRON_REHEARSAL_SIGN_IN: 'dev-idp', THYRON_REHEARSAL_CUSTOMER_ISSUER: 'http://127.0.0.1:9431', THYRON_REHEARSAL_STAFF_ISSUER: 'http://127.0.0.1:9432' });
  assert.equal(e.signIn, 'dev-idp');
  assert.throws(() => readConfig(['--sign-in', 'dev-idp', '--api', 'https://api.example', '--customer-issuer', 'http://127.0.0.1:1', '--staff-issuer', 'http://127.0.0.1:2'], {}), /loopback/);
  assert.throws(() => readConfig(['--sign-in', 'saml', '--api', 'https://api.example'], {}), /--sign-in/);
  assert.deepEqual(readConfig(['--only', 'SIG, KEY-02', '--list'], {}).only, ['SIG', 'KEY-02']);
});

test('results: a skip or a failure needs its reason; counts; the report has no secret', () => {
  const r = new Recorder({ date: '2026-12-24', run_tag: 'R1', target: { api: 'https://api.example', sign_in: 'keycloak' } });
  const item = { id: 'SIG-01', area: 'Sign-in', title: 'Signs in | with a pipe' };
  assert.throws(() => r.record(item, 'skip', ''), /reason/);
  assert.throws(() => r.record(item, 'maybe', 'x'), /unknown outcome/);
  r.record(item, 'pass', '', { token: 'secret-token-value', n: 3 });
  r.record({ ...item, id: 'SIG-02' }, 'fail', 'refused with 401 for password p4ssw0rd-long');
  r.record({ ...item, id: 'SIG-03' }, 'skip', 'no broker');
  assert.deepEqual(r.counts(), { pass: 1, fail: 1, skip: 1, total: 3 });
  const doc = r.toJSON(['p4ssw0rd-long']);
  const md = renderMarkdown(doc);
  assert.doesNotMatch(JSON.stringify(doc) + md, /secret-token-value|p4ssw0rd-long/);
  assert.match(md, /1 passed, 1 failed, 1 skipped/);
  assert.match(md, /Signs in \\\| with a pipe/);
  assert.match(md, /\| SIG-02 \|.*\*\*fail\*\*/);
});

test('JWT claims and problem codes are read without trusting more than needed', () => {
  const t = `x.${Buffer.from(JSON.stringify({ sub: 's', amr: ['pwd', 'otp'] })).toString('base64url')}.y`;
  assert.deepEqual(jwtClaims(t).amr, ['pwd', 'otp']);
  assert.throws(() => jwtClaims('nope'));
  assert.equal(problemCode(403, { code: 'keys.same_person' }), 'keys.same_person');
  assert.equal(problemCode(502, null), 'http.502');
});

test('items: unique ids of the checklist\'s form; --only selects ids and areas, refuses unknown ones', () => {
  const ids = ITEMS.map((i) => i.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, ITEM_ID);
  assert.deepEqual(selectItems(ITEMS, ['KEY']).map((i) => i.id), ['KEY-01', 'KEY-02', 'KEY-03', 'KEY-04']);
  assert.deepEqual(selectItems(ITEMS, ['CFG-02']).map((i) => i.id), ['CFG-02']);
  assert.throws(() => selectItems(ITEMS, ['NOPE']), /unknown/);
});

test('every automated item is in the checklist, marked auto, and every auto row of the checklist is automated', () => {
  const doc = read('docs/pilot/rehearsal-country.md');
  const rows = [...doc.matchAll(/^\| ([A-Z]{2,4}-\d{2}) \|(.*)$/gm)].map((m) => ({ id: m[1], cells: m[2].split(' | ') }));
  const auto = rows.filter((r) => /\bauto\b/.test(r.cells[r.cells.length - 2] ?? '')).map((r) => r.id);
  for (const i of ITEMS) assert.ok(auto.includes(i.id), `${i.id} is not an auto row of the checklist`);
  for (const id of auto) assert.ok(ITEMS.some((i) => i.id === id), `checklist row ${id} says auto but the runner has no such item`);
});

test('the personas match the fixture: subjects, roles and the tenant', () => {
  const sql = read('tests/rehearsal/fixtures/xt.sql');
  assert.ok(sql.includes(PERSONAS.tenant_id) && sql.includes(PERSONAS.workspace_id));
  const subjects = [...PERSONAS.customers, ...PERSONAS.staff].map((p) => p.subject);
  assert.equal(new Set(subjects).size, subjects.length);
  for (const p of PERSONAS.customers) {
    assert.match(sql, new RegExp(`'${p.subject}', *(NULL|'${PERSONAS.workspace_id}'), *'${p.role}'`), `${p.username}: no ${p.role} membership in xt.sql`);
    assert.equal(p.workspace, new RegExp(`'${p.subject}', *'${PERSONAS.workspace_id}'`).test(sql), `${p.username}: workspace flag differs from xt.sql`);
  }
  for (const p of PERSONAS.staff) assert.ok(sql.includes(p.subject), `${p.username} is not a staff operator in xt.sql`);
  for (const p of [...PERSONAS.customers, ...PERSONAS.staff]) assert.match(p.username, /^xt-[a-z-]+$/);
  for (const [k, v] of Object.entries(FIXTURE)) if (typeof v === 'string' && /^[0-9a-f]{8}-/.test(v) && k !== 'course') assert.ok(sql.includes(v), `FIXTURE.${k} is not in xt.sql`);
  assert.ok(read('database/migrations/0070_sandbox_academy.sql').includes(FIXTURE.course));
});

test('the fixture is fictional and self-contained: no real country code, no secret, no default', () => {
  const sql = read('tests/rehearsal/fixtures/xt.sql');
  assert.match(sql, /'XT'/);
  assert.match(sql, /Rehearsal Republic \(XT\)/);
  assert.doesNotMatch(sql, /'(UG|GH|US|ZZ)'/);
  assert.doesNotMatch(sql, /password|BEGIN PRIVATE KEY/i);
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /^COMMIT;/m);
});

test('the XT load profile is complete and stated as a reduced rehearsal volume', () => {
  const p = JSON.parse(read('tests/load/national/profiles/xt-rehearsal.json'));
  const nulls = [];
  const walk = (o, at) => { for (const [k, v] of Object.entries(o)) { if (k.startsWith('$')) continue; if (v === null) nulls.push(at + k); else if (typeof v === 'object' && !Array.isArray(v)) walk(v, `${at}${k}.`); } };
  walk(p, '');
  assert.deepEqual(nulls, []);
  assert.equal(p.national_environment, 'XT');
  assert.deepEqual(p.languages, FIXTURE.languages);
  assert.match(p.$comment, /never pass G2/);
});

test('the test site loads the rehearsal fixtures once each, on new and existing volumes', () => {
  const sh = read('infra/test-site/core/start.sh');
  const docker = read('infra/test-site/core/Dockerfile');
  const ignore = read('infra/test-site/core/Dockerfile.dockerignore');
  assert.match(docker, /COPY tests\/rehearsal\/fixtures\/ \/app\/database\/fixtures\/rehearsal\//);
  assert.match(ignore, /^!tests\/rehearsal\/fixtures\/$/m);
  assert.match(sh, /CREATE TABLE IF NOT EXISTS public\.thyron_test_fixtures/);
  assert.match(sh, /for f in \/app\/database\/fixtures\/rehearsal\/\*\.sql/);
  // The loader runs after the first-start block, so an existing volume gets new files too.
  assert.ok(sh.indexOf('thyron_test_fixtures (name)') > sh.indexOf('staff.sql'));
});
