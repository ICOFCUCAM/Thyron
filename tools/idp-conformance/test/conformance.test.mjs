// node --test (in tools/idp-conformance). Needs core-api built: npm run build -w @thyron/core-api
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { loadCoreApi, runConformance, validateProfile } from '../src/check.mjs';
import { startMockIdp } from './mock-idp.mjs';

const CLI = join(dirname(fileURLToPath(import.meta.url)), '../src/cli.mjs');
const CUSTOMER_CLIENTS = [{ client_id: 'thyron-client-portal', redirect_uri: 'https://portal.example/auth/callback' },
  { client_id: 'thyron-agency-portal', redirect_uri: 'https://agency.example/auth/callback' }];
const STAFF_CLIENTS = [{ client_id: 'thyron-global-admin', redirect_uri: 'https://admin.example/auth/callback' }];
let core;
const started = [];

before(async () => { core = await loadCoreApi(); });
after(async () => { await Promise.all(started.map((m) => m.close())); });

async function mock(opts) {
  const m = await startMockIdp(opts);
  started.push(m);
  return m;
}

/** A conforming pair of providers and the tokens an operator would capture from them. */
async function setup({ customerFaults = [], staffFaults = [], customerCoreApi = {}, staffCoreApi = { PLATFORM_OIDC_MFA_AMR_VALUES: 'hwk,swk', PLATFORM_OIDC_MAX_AUTH_AGE_SECONDS: '43200' } } = {}) {
  const customer = await mock({ path: '/realms/customers', audience: 'thyron-api', clients: CUSTOMER_CLIENTS, faults: customerFaults });
  const staff = await mock({ path: '/realms/staff', audience: 'thyron-global-admin', clients: STAFF_CLIENTS, faults: staffFaults, alg: 'ES256' });
  const tokens = {
    customer: [
      { label: 'password and one-time code', expect: 'accepted', value: await customer.sign({ amr: ['pwd', 'otp'], email: 'person@example.test', email_verified: true, tenant_id: 't-1' }) },
      { label: 'password and security key', expect: 'accepted', value: await customer.sign({ amr: ['pwd', 'hwk'] }) },
      { label: 'password only', expect: 'mfa_required', value: await customer.sign({ amr: ['pwd'] }) },
      { label: 'ID token', kind: 'id_token', expect: 'invalid', value: await customer.sign({ aud: 'thyron-client-portal' }) },
    ],
    staff: [
      { label: 'password and security key', expect: 'accepted', value: await staff.sign({ sub: 'staff|a', amr: ['pwd', 'hwk'] }) },
      { label: 'password and one-time code', expect: 'mfa_required', value: await staff.sign({ sub: 'staff|a', amr: ['pwd', 'otp'] }) },
      { label: 'password only', expect: 'mfa_required', value: await staff.sign({ sub: 'staff|a', amr: ['pwd'] }) },
    ],
  };
  const profile = {
    format: 'thyron.idp-conformance/1', name: 'mock candidate',
    realms: {
      customer: { issuer: customer.issuer, audience: 'thyron-api', clients: CUSTOMER_CLIENTS, core_api: customerCoreApi, tokens: tokens.customer,
        expect: { verified_email: false } },
      staff: { issuer: staff.issuer, audience: 'thyron-global-admin', clients: STAFF_CLIENTS, core_api: staffCoreApi, tokens: tokens.staff },
    },
  };
  return { customer, staff, profile };
}

const run = (profile, o = {}) => runConformance(profile, { core, allowLoopbackHttp: true, probe: true, ...o });
const failed = (report) => report.results.filter((r) => r.status === 'fail');
const find = (report, requirement, realm, text) => report.results.filter((r) => r.requirement === requirement && r.realm === realm && r.check.includes(text));
const statusOf = (report, id) => report.requirements.find((r) => r.id === id).status;

describe('a conforming identity provider', () => {
  it('passes every automated check, with the evidence-only requirements listed', async () => {
    const { profile } = await setup();
    const report = await run(profile);
    assert.deepEqual(failed(report), []);
    assert.equal(statusOf(report, 'IDP-11'), 'pass');
    assert.equal(statusOf(report, 'IDP-02'), 'pass');
    assert.equal(statusOf(report, 'IDP-19'), 'automated part passed; evidence required');
    assert.equal(statusOf(report, 'IDP-21'), 'evidence required');
    assert.ok(report.summary.pass > 40);
  });
  it('has core-api itself refuse the tokens without the required factor', async () => {
    const { profile } = await setup();
    const report = await run(profile);
    const [pwd] = find(report, 'IDP-11', 'customer', 'core-api: token "password only"');
    assert.equal(pwd.status, 'pass');
    assert.match(pwd.detail, /core-api answered mfa_required/);
    const [otp] = find(report, 'IDP-11', 'staff', 'core-api: token "password and one-time code"');
    assert.equal(otp.status, 'pass');
    assert.equal(find(report, 'IDP-05', 'customer', 'core-api: token "ID token"')[0].status, 'pass');
    assert.ok(find(report, 'IDP-19', 'both', 'is refused by the').every((r) => r.status === 'pass'));
  });
  it('never puts a token in the report', async () => {
    const { profile } = await setup();
    const text = JSON.stringify(await run(profile));
    for (const realm of Object.values(profile.realms)) for (const t of realm.tokens) assert.ok(!text.includes(t.value.split('.')[1]));
  });
});

describe('what the checker catches', () => {
  it('a token without the factor that core-api would accept (wrong expectation or wrong mapping)', async () => {
    const { customer, profile } = await setup();
    profile.realms.customer.tokens.push({ label: 'code only, claimed weak', expect: 'mfa_required', value: await customer.sign({ amr: ['otp'] }) });
    const report = await run(profile);
    assert.equal(find(report, 'IDP-11', 'customer', 'code only')[0].status, 'fail');
    assert.equal(statusOf(report, 'IDP-11'), 'fail');
  });
  it('no evidence that a sign-in without the factor is refused', async () => {
    const { profile } = await setup();
    profile.realms.customer.tokens = profile.realms.customer.tokens.filter((t) => t.expect !== 'mfa_required');
    const report = await run(profile);
    assert.equal(find(report, 'IDP-11', 'customer', 'without the required factor')[0].status, 'fail');
  });
  it('core-api settings the API itself would refuse', async () => {
    const { profile } = await setup({ customerCoreApi: { OIDC_MFA_AMR_VALUES: 'pwd' } });
    const report = await run(profile);
    const [r] = find(report, 'IDP-11', 'customer', 'core-api accepts these settings');
    assert.equal(r.status, 'fail');
    assert.match(r.detail, /OIDC_MFA_AMR_VALUES/);
  });
  it('an identity provider reporting assurance in acr, mapped in core-api', async () => {
    const { customer, profile } = await setup({ customerCoreApi: { OIDC_MFA_AMR_VALUES: '', OIDC_MFA_ACR_VALUES: 'https://loa.example/high' } });
    profile.realms.customer.tokens = [
      { label: 'high assurance', expect: 'accepted', value: await customer.sign({ amr: null, acr: 'https://loa.example/high' }) },
      { label: 'low assurance', expect: 'mfa_required', value: await customer.sign({ amr: null, acr: 'https://loa.example/low' }) },
    ];
    profile.realms.customer.phishing_resistant_acr = [];
    const report = await run(profile);
    assert.equal(statusOf(report, 'IDP-11'), 'pass');
    // No accepted value is phishing-resistant: passkey sign-ins would be refused.
    assert.equal(find(report, 'IDP-12', 'customer', 'phishing-resistant factor counts')[0].status, 'fail');
  });
  it('staff accepting a one-time code (not phishing-resistant)', async () => {
    const { profile } = await setup({ staffCoreApi: { PLATFORM_OIDC_MFA_AMR_VALUES: 'hwk,otp' } });
    const report = await run(profile);
    assert.equal(find(report, 'IDP-12', 'staff', 'only phishing-resistant')[0].status, 'fail');
    assert.equal(find(report, 'IDP-12', 'staff', 'weaker second factor')[0].status, 'fail');
    assert.equal(find(report, 'IDP-11', 'staff', 'core-api: token "password and one-time code"')[0].status, 'fail');
  });
  it('staff and customers on one issuer, audience or key', async () => {
    const { profile } = await setup();
    profile.realms.staff = { ...profile.realms.customer, core_api: {}, tokens: profile.realms.customer.tokens };
    const report = await run(profile);
    const fails = find(report, 'IDP-19', 'both', '').filter((r) => r.status === 'fail').map((r) => r.check);
    assert.ok(fails.includes('different issuers') && fails.includes('different audiences') && fails.includes('different signing keys'));
  });
  it('discovery faults', async () => {
    const { profile } = await setup({ customerFaults: ['issuer-mismatch', 'no-s256', 'alg-none', 'no-end-session', 'no-revocation', 'password-grant'] });
    const report = await run(profile, { probe: false });
    assert.equal(find(report, 'IDP-01', 'customer', 'issuer matches exactly')[0].status, 'fail');
    assert.equal(find(report, 'IDP-02', 'customer', 'PKCE S256 advertised')[0].status, 'fail');
    assert.equal(find(report, 'IDP-06', 'customer', 'no unsigned')[0].status, 'fail');
    assert.equal(find(report, 'IDP-15', 'customer', 'RP-initiated logout')[0].status, 'fail');
    assert.equal(find(report, 'IDP-15', 'customer', 'revocation')[0].status, 'warn');
    assert.equal(find(report, 'IDP-02', 'customer', 'no password grant')[0].status, 'warn');
    assert.equal(find(report, 'IDP-02', 'customer', 'authorisation probes')[0].status, 'skip');
  });
  it('key set faults', async () => {
    const { profile } = await setup({ customerFaults: ['private-in-jwks', 'oct-in-jwks', 'weak-rsa', 'duplicate-kid'] });
    const report = await run(profile, { probe: false });
    for (const check of ['no private or symmetric key material', 'key strength', 'key ids are unique']) {
      assert.equal(find(report, 'IDP-07', 'customer', check)[0].status, 'fail', check);
    }
    const noKid = await run((await setup({ customerFaults: ['no-kid'] })).profile, { probe: false });
    assert.equal(find(noKid, 'IDP-07', 'customer', 'every key has a key id')[0].status, 'fail');
  });
  it('token faults: lifetime, audience, sign-in time, e-mail flag, and the API refusing tokens it should accept', async () => {
    const { customer, staff, profile } = await setup({ customerCoreApi: { OIDC_MAX_AUTH_AGE_SECONDS: '3600' } });
    profile.realms.customer.tokens.push(
      { label: 'long-lived', expect: 'accepted', value: await customer.sign({ lifetime: 3600 }) },
      { label: 'wrong audience', expect: 'accepted', value: await customer.sign({ aud: 'something-else' }) },
      { label: 'no sign-in time', expect: 'accepted', value: await customer.sign({ auth_time: undefined }) },
      { label: 'e-mail flag as text', expect: 'accepted', value: await customer.sign({ email: 'p@example.test', email_verified: 'true' }) },
      { label: 'ID token for the API', kind: 'id_token', expect: 'invalid', value: await customer.sign({}) },
    );
    profile.realms.staff.tokens.push({ label: 'staff without sign-in time', expect: 'accepted', value: await staff.sign({ amr: ['hwk'], auth_time: undefined }) });
    const report = await run(profile, { probe: false });
    assert.equal(find(report, 'IDP-10', 'customer', 'token "long-lived" lifetime')[0].status, 'fail');
    assert.equal(find(report, 'IDP-05', 'customer', 'token "wrong audience" audience')[0].status, 'fail');
    assert.equal(find(report, 'IDP-11', 'customer', 'core-api: token "wrong audience"')[0].status, 'fail');
    assert.equal(find(report, 'IDP-09', 'customer', 'token "no sign-in time" auth_time')[0].status, 'fail');
    assert.match(find(report, 'IDP-11', 'customer', 'core-api: token "no sign-in time"')[0].detail, /mfa_required.*max_age=3600/);
    assert.equal(find(report, 'IDP-09', 'customer', 'token "e-mail flag as text" email_verified')[0].status, 'fail');
    assert.equal(find(report, 'IDP-05', 'customer', 'ID token "ID token for the API" is not for the API')[0].status, 'fail');
    assert.equal(find(report, 'IDP-09', 'staff', 'token "staff without sign-in time" auth_time')[0].status, 'fail');
  });
  it('judges captured tokens at their issue time when asked', async () => {
    const { customer, profile } = await setup();
    const issuedAt = Math.floor(Date.now() / 1000) - 7200;
    profile.realms.customer.tokens.push({ label: 'captured earlier', expect: 'accepted', value: await customer.sign({ issuedAt }) });
    const now = await run(profile, { probe: false });
    assert.match(find(now, 'IDP-11', 'customer', 'captured earlier')[0].detail, /answered expired/);
    const issue = await run(profile, { probe: false, evaluateAt: 'issue' });
    assert.equal(find(issue, 'IDP-11', 'customer', 'captured earlier')[0].status, 'pass');
    assert.equal(issue.tokens_evaluated_at, "each token's issue time");
  });
  it('picks up a rotated key, as the API does', async () => {
    const { customer, profile } = await setup();
    await customer.addKey('mock-2');
    profile.realms.customer.tokens.push({ label: 'signed with the new key', expect: 'accepted', value: await customer.sign({ kid: 'mock-2' }) });
    const report = await run(profile, { probe: false });
    assert.equal(find(report, 'IDP-11', 'customer', 'signed with the new key')[0].status, 'pass');
  });
});

describe('authorisation probes', () => {
  it('fail when PKCE is optional or plain, the implicit flow or password grant is on, or redirects are not exact', async () => {
    const { profile } = await setup({ customerFaults: ['accept-no-pkce', 'accept-plain', 'implicit', 'prefix-redirect', 'password-grant'] });
    const report = await run(profile);
    const portal = (text) => report.results.find((r) => r.realm === 'customer' && r.check === `thyron-client-portal: ${text}`)?.status;
    assert.equal(portal('a correct request is accepted'), 'pass');
    assert.equal(portal('a request without PKCE is refused'), 'fail');
    assert.equal(portal('PKCE plain is refused'), 'fail');
    assert.equal(portal('the implicit flow is refused'), 'fail');
    assert.equal(portal('an unregistered redirect address is refused'), 'pass');
    assert.equal(portal('redirect addresses match exactly'), 'fail');
    assert.equal(portal('the password grant is refused'), 'fail');
  });
  it('fail on an open redirect', async () => {
    const { profile } = await setup({ customerFaults: ['open-redirect'] });
    const report = await run(profile);
    assert.equal(find(report, 'IDP-03', 'customer', 'thyron-client-portal: an unregistered redirect address is refused')[0].status, 'fail');
  });
  it('cannot judge when the correct request itself is refused (wrong client id)', async () => {
    const { profile } = await setup();
    profile.realms.customer.clients = [{ client_id: 'unknown', redirect_uri: 'https://portal.example/auth/callback' }];
    const report = await run(profile);
    assert.match(find(report, 'IDP-02', 'customer', 'unknown: a correct request')[0].detail, /cannot be judged/);
  });
});

describe('profile and command line', () => {
  it('refuses a profile with tokens written in it or settings outside identity', () => {
    const problems = validateProfile({ format: 'thyron.idp-conformance/1', name: 'x', realms: { customer: {
      issuer: 'https://id.example/', audience: 'thyron-api', core_api: { DATABASE_URL: 'x', OIDC_ISSUER: 'y', OIDC_MFA_AMR_VALUES: 1 },
      tokens: [{ label: 'a', value: 'eyJ...', expect: 'maybe' }] }, other: {} } });
    const text = problems.join('\n');
    for (const p of ['DATABASE_URL', 'OIDC_ISSUER', 'must be a string', 'file is required', 'expect must be', 'unknown realm']) assert.ok(text.includes(p), p);
  });
  it('runs from a profile file, exits 0 when nothing fails and 1 when something does, and writes a JSON report', async () => {
    const { profile } = await setup();
    const dir = await mkdtemp(join(tmpdir(), 'idp-conformance-'));
    try {
      const write = async (p, name) => {
        for (const realm of Object.values(p.realms)) {
          for (const [i, t] of realm.tokens.entries()) {
            const file = `${realm.audience}-${i}.jwt`;
            await writeFile(join(dir, file), t.value, { mode: 0o600 });
            t.file = file;
            delete t.value;
          }
        }
        await writeFile(join(dir, name), JSON.stringify(p));
      };
      await write(structuredClone(profile), 'good.json');
      const exec = promisify(execFile);
      const ok = await exec(process.execPath, [CLI, '--profile', join(dir, 'good.json'), '--allow-loopback-http', '--probe', '--json', join(dir, 'report.json')]);
      assert.match(ok.stdout, /0 failed/);
      const report = JSON.parse(await readFile(join(dir, 'report.json'), 'utf8'));
      assert.equal(report.format, 'thyron.idp-conformance-report/1');
      const bad = structuredClone(profile);
      bad.realms.staff.core_api = { PLATFORM_OIDC_MFA_AMR_VALUES: 'otp,hwk' };
      await write(bad, 'bad.json');
      await assert.rejects(exec(process.execPath, [CLI, '--profile', join(dir, 'bad.json'), '--allow-loopback-http']), (e) => e.code === 1);
      await assert.rejects(exec(process.execPath, [CLI, '--profile', join(dir, 'missing.json')]), (e) => e.code === 2);
      // Without --allow-loopback-http, a provider over plain http fails the https checks.
      await assert.rejects(exec(process.execPath, [CLI, '--profile', join(dir, 'good.json')]), (e) => e.code === 1 && /issuer is https/.test(e.stdout));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('capturing tokens for the checker', () => {
  it('signs in with PKCE S256 on a loopback redirect, twice in a row, and revokes the refresh token', async () => {
    const { capture } = await import('../src/capture.mjs');
    const redirect = 'http://127.0.0.1:18976/auth/callback';
    const m = await mock({ path: '/realms/capture', clients: [{ client_id: 'thyron-conformance-full', redirect_uri: redirect }],
      signInAs: { sub: 'idp|captured', amr: ['pwd', 'hwk'] } });
    for (let i = 0; i < 2; i += 1) {
      const t = await capture({ issuer: m.issuer, clientId: 'thyron-conformance-full', redirect, timeoutMs: 5000,
        onUrl: (u) => { fetch(u, { redirect: 'manual' }).then((r) => fetch(r.headers.get('location'))).catch(() => undefined); } });
      const payload = JSON.parse(Buffer.from(t.accessToken.split('.')[1], 'base64url').toString());
      assert.deepEqual([payload.sub, payload.amr], ['idp|captured', ['pwd', 'hwk']]);
      assert.ok(t.idToken);
    }
    assert.equal(m.revoked, 2);
  });
  it('refuses a redirect address that is not on this machine', async () => {
    const { capture } = await import('../src/capture.mjs');
    await assert.rejects(capture({ issuer: 'https://id.example/', clientId: 'x', redirect: 'https://app.example/cb', onUrl: () => undefined }), /loopback/);
  });
});
