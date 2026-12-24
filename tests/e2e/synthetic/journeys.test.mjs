// Unit tests of the synthetic journeys' configuration and second factor (no browser):
//   node --test tests/e2e/synthetic/journeys.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfigError } from './dashboard-check.mjs';
import { DEFAULT_PATHS, JOURNEYS, readJourneyConfig, recordResults, totp } from './journeys.mjs';

const base = { THYRON_SYNTHETIC_APP_URL: 'https://app.staging.example', THYRON_SYNTHETIC_SIGN_IN: 'oidc', THYRON_SYNTHETIC_USERNAME: 'synthetic',
  THYRON_SYNTHETIC_PASSWORD: 'from-a-secret' };

test('RFC 6238 one-time codes (SHA-1 test vectors)', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';   // "12345678901234567890"
  assert.equal(totp(secret, 59_000), '287082');
  assert.equal(totp(secret, 1111111109_000), '081804');
  assert.equal(totp(secret, 2000000000_000), '279037');
  assert.throws(() => totp('not base32!'), ConfigError);
});

test('every journey, read-only screens of the client portal', () => {
  const cfg = readJourneyConfig(base);
  assert.deepEqual(cfg.journeys, JOURNEYS);
  assert.deepEqual(cfg.paths, DEFAULT_PATHS);
  assert.equal(cfg.website, null);
  assert.equal(cfg.environment, 'staging');
});

test('refuses a run without the synthetic account, unknown journeys and the development sign-in off a laptop', () => {
  assert.throws(() => readJourneyConfig({ ...base, THYRON_SYNTHETIC_PASSWORD: '' }), /THYRON_SYNTHETIC_USERNAME and THYRON_SYNTHETIC_PASSWORD/);
  assert.throws(() => readJourneyConfig({ ...base, THYRON_SYNTHETIC_JOURNEYS: 'dashboard,payments' }), /unknown journeys: payments/);
  assert.throws(() => readJourneyConfig({ ...base, THYRON_SYNTHETIC_SIGN_IN: 'dev-idp' }), /only for local stacks/);
  assert.throws(() => readJourneyConfig({ ...base, THYRON_SYNTHETIC_PATHS: '{"alert": "https://elsewhere"}' }), /must be a path/);
  assert.throws(() => readJourneyConfig({ ...base, THYRON_SYNTHETIC_WEBSITE_URL: 'http://site.example' }), /https/);
  assert.throws(() => readJourneyConfig({ ...base, THYRON_SYNTHETIC_ENVIRONMENT: 'prod' }), /THYRON_SYNTHETIC_ENVIRONMENT/);
});

test('records each result through the reliability recorder, only when a database is named; the password never on a command line', () => {
  const cfg = readJourneyConfig(base);
  const calls = [];
  const spawn = (cmd, args, opts) => { calls.push({ cmd, args, opts }); return { status: 0 }; };
  const results = [{ journey: 'sign_in', ok: true, total_ms: 900, started_at: '2026-12-24T10:00:00.000Z', finished_at: '2026-12-24T10:00:01.000Z' },
    { journey: 'alert', ok: false, total_ms: 20000, error: 'timeout', started_at: '2026-12-24T10:00:01.000Z', finished_at: '2026-12-24T10:00:21.000Z' },
    { journey: 'website', ok: true, skipped: true }];
  assert.equal(recordResults(results, cfg, base, spawn), 0);
  assert.equal(recordResults(results, cfg, { ...base, THYRON_RELIABILITY_DATABASE_URL: 'postgres://r@db/thyron' }, spawn), 2);
  assert.deepEqual(calls.map((c) => c.args.slice(2, 6)), [['synthetic', 'sign_in', 'staging', 'passed'], ['synthetic', 'alert', 'staging', 'failed']]);
  assert.ok(calls.every((c) => !c.args.join(' ').includes('from-a-secret') && !c.args.join(' ').includes('postgres://')));
});
