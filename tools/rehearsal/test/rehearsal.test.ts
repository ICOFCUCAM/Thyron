// The rehearsal harness's own tests (node --test). No network beyond 127.0.0.1.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ConfigError, loadConfig } from '../lib/config.ts';
import { outcomeOf, redactor, stepStatus, type StepResult } from '../lib/report.ts';
import { oidcFormSignIn, parseForms, SignInError, usedSecondFactor } from '../lib/signin.ts';
import { base32Decode, base32Encode, hotp, totp } from '../lib/totp.ts';
import { main } from '../rehearsal.ts';
import { startFormIdp, type FormIdp } from './form-idp.ts';

describe('one-time codes', () => {
  it('match the RFC 4226 and RFC 6238 test vectors', () => {
    const key = Buffer.from('12345678901234567890');
    assert.deepEqual([0, 1, 2, 9].map((c) => hotp(key, c)), ['755224', '287082', '359152', '520489']);
    const secret = base32Encode(key);
    assert.equal(totp(secret, 59_000, { digits: 8 }), '94287082');
    assert.equal(totp(secret, 1111111109_000, { digits: 8 }), '07081804');
    assert.equal(totp(base32Encode(Buffer.from('12345678901234567890123456789012')), 1111111109_000, { digits: 8, algorithm: 'sha256' }), '68084774');
  });
  it('decode base32 as authenticator apps show it', () => {
    assert.deepEqual(base32Decode('gezd gnbv-gy3t qojq'), Buffer.from('1234567890'));
    assert.throws(() => base32Decode('not base32!'), /base32/);
  });
});

describe('results', () => {
  const step = (status: StepResult['status']): StepResult => ({ id: 'x', title: 'x', acceptance: 'x', status, checks: [], started_at: '', finished_at: '', artefacts: [] });
  it('a step is not available, never passed, when a check is not available or it has none', () => {
    assert.equal(stepStatus([]), 'not_available');
    assert.equal(stepStatus([{ name: 'a', status: 'pass' }, { name: 'b', status: 'not_available' }]), 'not_available');
    assert.equal(stepStatus([{ name: 'a', status: 'not_available' }, { name: 'b', status: 'fail' }]), 'fail');
    assert.equal(stepStatus([{ name: 'a', status: 'pass' }]), 'pass');
  });
  it('the rehearsal passes only when every step passed', () => {
    assert.equal(outcomeOf([step('pass'), step('pass')]), 'passed');
    assert.equal(outcomeOf([step('pass'), step('not_available')]), 'incomplete');
    assert.equal(outcomeOf([step('pass'), step('skipped')]), 'incomplete');
    assert.equal(outcomeOf([step('not_available'), step('fail')]), 'failed');
    assert.equal(outcomeOf([]), 'incomplete');
  });
  it('redacts the given secrets, JWTs, bearer tokens and URL credentials', () => {
    const r = redactor(['s3cret-value', 'abc']);
    const jwt = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJ4eXoifQ.c2lnbmF0dXJl';
    const out = r(`pw s3cret-value; ${jwt}; Bearer abcdefghijk; postgres://u:pw@host/db; abc stays (too short to be a secret)`);
    assert.ok(!out.includes('s3cret-value') && !out.includes(jwt) && !out.includes('abcdefghijk') && !out.includes(':pw@'), out);
    assert.match(out, /abc stays/);
  });
});

describe('settings', () => {
  it('come from the environment and are checked', () => {
    assert.throws(() => loadConfig({}), ConfigError);
    assert.throws(() => loadConfig({ REHEARSAL_API_URL: 'http://api.example' }), /https/);
    assert.throws(() => loadConfig({ REHEARSAL_API_URL: 'https://api.example/api/v1' }), /origin/);
    assert.throws(() => loadConfig({ REHEARSAL_API_URL: 'https://user:pw@api.example' }), /credentials/);
    assert.throws(() => loadConfig({ REHEARSAL_API_URL: 'https://api.example', REHEARSAL_WORKSPACE_ID: 'nope' }), /UUID/);
    assert.throws(() => loadConfig({ REHEARSAL_API_URL: 'https://api.example', REHEARSAL_STAFF_PROBE: '/api/v1/content' }), /global/);
    const c = loadConfig({ REHEARSAL_API_URL: 'https://api.example', REHEARSAL_CONTROL_API_URLS: 'https://cp1.example, https://cp2.example', REHEARSAL_AUTHOR_TOKEN: 't' });
    assert.deepEqual(c.controlApiUrls, ['https://cp1.example', 'https://cp2.example']);
    assert.equal(c.signIn, 'token');
    assert.equal(c.users.author?.token, 't');
    assert.equal(c.publishing.language, null, 'no language default');
  });
});

describe('form sign-in (authorisation code, PKCE, password and one-time code)', () => {
  let idp: FormIdp;
  const client = () => ({ issuer: idp.issuer, clientId: 'c1', redirectUri: 'http://127.0.0.1:9/cb' });
  before(async () => { idp = await startFormIdp({ audience: 'thyron-api', clientId: 'c1', redirectUri: 'http://127.0.0.1:9/cb', users: [{ username: 'ann', sub: 'idp|ann' }] }); });
  after(() => idp.close());

  it('signs in and gets a token that records the second factor', async () => {
    const c = idp.credentials.get('ann')!;
    const t = await oidcFormSignIn(client(), { username: 'ann', ...c });
    const claims = JSON.parse(Buffer.from(t.accessToken.split('.')[1]!, 'base64url').toString());
    assert.equal(claims.sub, 'idp|ann');
    assert.ok(usedSecondFactor(claims));
  });
  it('reports a refused password and a refused one-time code', async () => {
    const c = idp.credentials.get('ann')!;
    await assert.rejects(oidcFormSignIn(client(), { username: 'ann', password: 'wrong', totpSecret: c.totpSecret }), (e) => e instanceof SignInError && /password was refused/.test(e.message));
    const before = idp.stats.otpRefused;
    await assert.rejects(oidcFormSignIn(client(), { username: 'ann', password: c.password, totpSecret: base32Encode(Buffer.alloc(20, 7)) }), /one-time code was refused/);
    assert.equal(idp.stats.otpRefused, before + 1, 'tried once, not repeatedly');
  });
  it('stops at an enrolment page instead of enrolling the account', () => {
    const forms = parseForms('<form method="post" action="/x?a=1&amp;b=2"><input name="totpSecret" type="hidden" value="x"><input name="totp"></form>');
    assert.equal(forms[0]!.action, '/x?a=1&b=2');
    assert.deepEqual(forms[0]!.inputs, ['totpSecret', 'totp']);
  });
});

describe('the rehearsal against a stand-in API', () => {
  let server: Server;
  let base = '';
  let healthy = true;
  const out = mkdtempSync(join(tmpdir(), 'thyron-rehearsal-test-'));
  before(async () => {
    server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url?.startsWith('/health/')) { res.statusCode = healthy ? 200 : 503; return res.end('{}'); }
      if (req.url === '/api/v1/identity/me' && !req.headers.authorization) { res.statusCode = 401; return res.end('{"code":"auth.token_missing"}'); }
      res.statusCode = 404; res.end('{"code":"request.not_found"}');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => { server.close(); rmSync(out, { recursive: true, force: true }); });
  const quiet = () => {};

  it('reports what is missing as not available and exits 3, never 0', async () => {
    const code = await main(['--out', join(out, 'a')], { REHEARSAL_API_URL: base, REHEARSAL_ALLOW_HTTP: '1', REHEARSAL_K6: '/nonexistent/k6' }, { stdout: quiet });
    assert.equal(code, 3);
    const r = JSON.parse(readFileSync(join(out, 'a', 'rehearsal-report.json'), 'utf8'));
    assert.equal(r.outcome, 'incomplete');
    const by = Object.fromEntries(r.steps.map((s: { id: string; status: string }) => [s.id, s.status]));
    assert.deepEqual(by, { health: 'not_available', 'sign-in': 'not_available', residency: 'not_available', publishing: 'not_available',
      'backup-restore': 'not_available', 'control-plane-failover': 'not_available', 'exit-deletion': 'not_available', load: 'not_available' });
    assert.match(readFileSync(join(out, 'a', 'rehearsal-report.md'), 'utf8'), /not a pass/);
  });
  it('fails when a plane is not ready, and keeps given tokens out of the report', async () => {
    healthy = false;
    const token = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ sub: 'x', exp: 1, amr: ['pwd'] })).toString('base64url')}.sig-part-here`;
    const code = await main(['--out', join(out, 'b'), '--only', 'health,sign-in'], { REHEARSAL_API_URL: base, REHEARSAL_ALLOW_HTTP: '1', REHEARSAL_AUTHOR_TOKEN: token }, { stdout: quiet });
    healthy = true;
    assert.equal(code, 1);
    const text = readFileSync(join(out, 'b', 'rehearsal-report.json'), 'utf8');
    assert.ok(!text.includes(token));
    const r = JSON.parse(text);
    assert.equal(r.steps.find((s: { id: string }) => s.id === 'health').status, 'fail');
    assert.equal(r.steps.find((s: { id: string }) => s.id === 'load').status, 'skipped');
    assert.ok(r.steps.find((s: { id: string }) => s.id === 'sign-in').checks.some((c: { name: string; status: string }) => c.name === 'author: the token is current' && c.status === 'fail'));
  });
  it('runs a hook: exit 0 passes, 3 is not available, a claimed pass with another exit fails', async () => {
    const run = async (cmd: string, dir: string) => {
      await main(['--out', join(out, dir), '--only', 'backup-restore'], { REHEARSAL_API_URL: base, REHEARSAL_ALLOW_HTTP: '1', REHEARSAL_HOOK_BACKUP_RESTORE: cmd,
        REHEARSAL_HOOKENV_DB_PASSWORD: 'hook-password-1' }, { stdout: quiet });
      const r = JSON.parse(readFileSync(join(out, dir, 'rehearsal-report.json'), 'utf8'));
      return { step: r.steps.find((s: { id: string }) => s.id === 'backup-restore'), log: readFileSync(join(out, dir, 'backup-restore.log'), 'utf8') };
    };
    const ok = await run('echo "using $DB_PASSWORD"; echo \'{"status":"pass","measurements":{"rto_minutes":12}}\'', 'h1');
    assert.equal(ok.step.status, 'pass');
    assert.match(ok.step.checks[0].detail, /rto_minutes/);
    assert.ok(!ok.log.includes('hook-password-1'), 'hook credentials are redacted from its log');
    assert.equal((await run('exit 3', 'h2')).step.status, 'not_available');
    assert.equal((await run('echo \'{"status":"pass"}\'; exit 1', 'h3')).step.status, 'fail');
  });
  it('refuses unknown steps and options (exit 2)', async () => {
    assert.equal(await main(['--only', 'nope'], { REHEARSAL_API_URL: base, REHEARSAL_ALLOW_HTTP: '1' }, { stdout: quiet }), 2);
    assert.equal(await main(['--bogus'], {}, { stdout: quiet }), 2);
  });
});
