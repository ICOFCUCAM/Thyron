import request from 'supertest';
import { connectorsFromEnv } from '../../src/accounts/connectors';
import { MemoryVault } from '../../src/accounts/vault';
import { PublishingRunner } from '../../src/publishing/runner';
import { startSimulator, type SimPlatform, type Simulator } from '../support/platform-simulator';
import { startHarness, T_A, W_A1, type Harness } from './harness';

// Milestone M17: the six platform profiles, configured only from settings
// (CONNECTOR_<PLATFORM>_PROFILE with a made-up registration), through the
// whole path against each platform's simulator: connect with PKCE, draft,
// approval by a second person, publishing, the receipt, withdrawal and
// take-down, token refresh, a token revoked at the platform, rate limits
// and an ambiguous answer reconciled without a duplicate post
// (specification 04 §1-8; F-006, F-007, F-010, F-011, S-003, S-004).
let h: Harness;
let sim: Simulator;
const vault = new MemoryVault();
const CALLBACK = 'https://app.thyron.test/accounts/callback';
const TESTLAND = 'e0000000-0000-0000-0000-000000000001';
const ORG = 'a0000000-0000-0000-0000-0000000000a1';
const PUBLISHER = '11111111-0000-0000-0000-0000000017b1';
const http = () => request(h.app.getHttpServer());
const as = (t: string) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': W_A1 });
const owner = () => h.token('idp|owner-a');
const author = () => h.token('idp|author');
const reviewer = () => h.token('idp|reviewer');
const publisher = () => h.token('idp|publisher-m17');
const runner = () => h.app.get(PublishingRunner);

const PROFILES: Record<SimPlatform, { profile: string; family: 'meta' | 'x' | 'linkedin' | 'google' | 'tiktok'; version?: string }> = {
  facebook: { profile: 'meta-facebook-pages', family: 'meta', version: 'v99.0' },
  instagram: { profile: 'meta-instagram', family: 'meta', version: 'v99.0' },
  x: { profile: 'x-api-v2', family: 'x' },
  linkedin: { profile: 'linkedin-community-management', family: 'linkedin', version: '209912' },
  youtube: { profile: 'youtube-data-v3', family: 'google' },
  tiktok: { profile: 'tiktok-content-posting', family: 'tiktok' },
};
const TEXT_PLATFORMS: SimPlatform[] = ['facebook', 'x', 'linkedin'];
const MEDIA_PLATFORMS: SimPlatform[] = ['instagram', 'youtube', 'tiktok'];
const accountIds: Partial<Record<SimPlatform, string>> = {};

beforeAll(async () => {
  // A one-day LinkedIn token, so the health check refreshes it; a one-day Meta token, which cannot be refreshed.
  sim = await startSimulator({ expiresIn: { linkedin: 3600, meta: 3600 } });
  const env: Record<string, string> = {};
  for (const [p, c] of Object.entries(PROFILES)) {
    const k = `CONNECTOR_${p.toUpperCase()}_`;
    env[`${k}PROFILE`] = c.profile;
    env[`${k}CLIENT_ID`] = sim.clients[c.family].id;
    env[`${k}CLIENT_SECRET`] = sim.clients[c.family].secret;
    env[`${k}SANDBOX_BASE_URL`] = sim.url;
    if (c.version) env[`${k}API_VERSION`] = c.version;
  }
  const connectors = connectorsFromEnv(env, false, fetch, { pollIntervalMs: 5, maxPolls: 10 });
  expect(connectors.configured()).toEqual(['facebook', 'instagram', 'linkedin', 'tiktok', 'x', 'youtube']);
  h = await startHarness({ worker: true, vault, connectors, env: { OAUTH_REDIRECT_URIS: CALLBACK, PUBLISHING_RUN_ON_REQUEST: 'false' } });
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES ('${PUBLISHER}', 'idp|publisher-m17', 'publisher17@a.test', 'Publisher M17');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES ('${T_A}', '${PUBLISHER}', '${W_A1}', 'publishing_operator');
    UPDATE global.platforms SET status = 'available';
    INSERT INTO national.platform_availability (environment_id, platform_id, status)
      SELECT '${TESTLAND}', id, 'restricted' FROM global.platforms
      ON CONFLICT (environment_id, platform_id) DO UPDATE SET status = 'restricted';`);
});
afterAll(async () => { await h?.close(); await sim?.close(); });

/** Registers the platform account, records its ownership and connects it through the platform's consent with PKCE. */
async function connect(p: SimPlatform) {
  const r = await http().post('/api/v1/accounts').set(as(await owner())).send({ workspace_id: W_A1, platform: p, account_name: `Ministry on ${p}`,
    account_type: p === 'youtube' ? 'channel' : 'official_page', public_identity: `Ministry of Information (${p}, test)`, external_account_id: sim.accounts[p] }).expect(201);
  const id = r.body.data.id as string;
  await http().post(`/api/v1/accounts/${id}/ownership-verifications`).set(as(await owner()))
    .send({ method: 'platform_admin_role', evidence_ref: `Sandbox administrator role, ${p}`, decision: 'verified' }).expect(201);
  const start = await http().post(`/api/v1/accounts/${id}/connect`).set(as(await owner())).send({ redirect_uri: CALLBACK }).expect(200);
  const consentUrl = new URL(start.body.data.authorisation_url);
  expect(consentUrl.origin).toBe(sim.url);
  expect(start.body.data.authorisation_url).not.toContain(sim.clients[PROFILES[p].family].secret);
  const done = await http().post(`/api/v1/accounts/${id}/connect/complete`).set(as(await owner())).send(sim.consent(p, start.body.data.authorisation_url));
  expect([done.status, done.body.code]).toEqual([200, undefined]);
  expect(done.body.data).toMatchObject({ connection_status: 'connected', external_account_id: sim.accounts[p] });
  accountIds[p] = id;
  return id;
}

async function approvedItem(title: string, body: string) {
  const c = await http().post('/api/v1/content').set(as(await author())).send({ workspace_id: W_A1, content_type: 'public_announcement',
    responsible_organisation_id: ORG, language: 'en', title, body }).expect(201);
  const id = c.body.data.id as string;
  const versionId = c.body.data.version_id as string;
  await http().post(`/api/v1/content/${id}/review-requests`).set(as(await author())).send({ version_id: versionId }).expect(201);
  const v = (await http().get(`/api/v1/content/${id}`).set(as(await author())).expect(200)).body.data.current_version;
  // The author cannot approve their own draft; the reviewer, a second person, does.
  expect((await http().post(`/api/v1/content/${id}/approvals`).set(as(await author()))
    .send({ version_id: versionId, version_sha256: v.content_sha256, decision: 'approved' })).status).toBe(403);
  const a = await http().post(`/api/v1/content/${id}/approvals`).set(as(await reviewer()))
    .send({ version_id: versionId, version_sha256: v.content_sha256, decision: 'approved' }).expect(201);
  return { id, versionId, approvalId: a.body.data.id as string };
}
async function queue(p: SimPlatform, item: { versionId: string; approvalId: string }, key: string) {
  const r = await http().post('/api/v1/publishing/jobs').set(as(await publisher())).set('Idempotency-Key', key)
    .send({ content_version_id: item.versionId, account_ids: [accountIds[p]], approval_reference: item.approvalId });
  expect([r.status, r.body.code]).toEqual([202, undefined]);
  return r.body.data.job_ids[0] as string;
}
async function job(id: string) {
  return (await http().get(`/api/v1/publishing/jobs/${id}`).set(as(await publisher())).expect(200)).body.data;
}
async function due(jobId: string) {
  await h.admin.query(`BEGIN; SELECT set_config('thyron.publishing_job', '${jobId}', true);
    UPDATE publishing.jobs SET next_attempt_at = now() - interval '1 second' WHERE id = '${jobId}'; COMMIT;`);
}
const live = (p: SimPlatform) => sim.posts(p).filter((x) => !x.deleted);
const posted = (p: SimPlatform, text: string) => sim.posts(p).filter((x) => x.text === text || x.text.replace(/\\(.)/g, '$1') === text);

describe.each(TEXT_PLATFORMS)('%s: the whole path in the platform\'s test mode', (p) => {
  const n = TEXT_PLATFORMS.indexOf(p);
  it('connects through the consent with PKCE; only the vault holds the token', async () => {
    const id = await connect(p);
    const auth = (await h.admin.query(`SELECT token_reference, scopes FROM accounts.authorisations WHERE account_id = $1 AND status = 'active'`, [id])).rows[0];
    expect(auth.token_reference).toMatch(/^vault:\/\/accounts\//);
    expect(auth.scopes.length).toBeGreaterThan(0);
    const dump = (await h.admin.query('SELECT row_to_json(a)::text AS j FROM accounts.authorisations a')).rows.map((x) => x.j).join();
    expect(dump).not.toMatch(/-at-|-rt-/);
  });

  it('publishes a draft approved by a second person and keeps the platform\'s receipt', async () => {
    const title = `Road works ${n} (phase 1)`;
    const item = await approvedItem(title, 'The north bridge is closed on Saturday #roads.');
    const jobId = await queue(p, item, `m17-ok-${p}-0001`);
    await runner().drain();
    const j = await job(jobId);
    expect(j).toMatchObject({ status: 'completed', attempts_made: 1 });
    const text = `${title}\n\nThe north bridge is closed on Saturday #roads.`;
    const made = posted(p, text);
    expect(made).toHaveLength(1);
    expect(j.receipt.external_post_id).toBe(made[0]!.id);
    if (j.receipt.external_url) expect(j.receipt.external_url).toMatch(/^https:\/\//);
    if (p === 'linkedin') expect(made[0]!.text).toContain('\\(phase 1\\)');
    expect(h.logs.join('')).not.toMatch(/-at-[A-Za-z0-9_-]{6}|-rt-[A-Za-z0-9_-]{6}/);
  });

  it('a rate limit at the platform is waited out, then the post is made once', async () => {
    const item = await approvedItem(`Notice ${n}-rl`, 'Water supply is interrupted on Monday.');
    const jobId = await queue(p, item, `m17-rl-${p}-0001`);
    sim.fault(p, 'rate_limit');
    await runner().drain();
    expect(await job(jobId)).toMatchObject({ status: 'queued', attempts_made: 1, last_error: 'publishing.rate_limited' });
    await due(jobId);
    await runner().drain();
    expect(await job(jobId)).toMatchObject({ status: 'completed', attempts_made: 2 });
    expect(posted(p, `Notice ${n}-rl\n\nWater supply is interrupted on Monday.`)).toHaveLength(1);
  });

  it('an answer lost after the post was made is reconciled from the account\'s posts: no duplicate', async () => {
    const item = await approvedItem(`Notice ${n}-amb`, 'The clinic opens at nine.');
    const jobId = await queue(p, item, `m17-amb-${p}-001`);
    sim.fault(p, 'ambiguous');
    await runner().drain();
    expect(await job(jobId)).toMatchObject({ status: 'ambiguous', attempts: [{ outcome: 'ambiguous' }] });
    await due(jobId);
    await runner().drain();
    const j = await job(jobId);
    expect(j).toMatchObject({ status: 'completed', attempts_made: 1, reconciliations: [{ result: 'found' }] });
    const made = posted(p, `Notice ${n}-amb\n\nThe clinic opens at nine.`);
    expect(made).toHaveLength(1);
    expect(j.receipt.external_post_id).toBe(made[0]!.id);
  });

  it('refreshes the token at the health check where the platform allows it', async () => {
    const r = await http().post(`/api/v1/accounts/${accountIds[p]}/health-checks`).set(as(await owner())).expect(200);
    if (p === 'facebook') {
      // Meta issues no refresh tokens: a token about to expire is reported, and the account is reconnected.
      expect(r.body.data).toMatchObject({ status: 'token_expiring', refreshed: false });
    } else {
      expect(r.body.data).toMatchObject({ status: 'healthy', refreshed: true, connection_status: 'connected' });
    }
  });

  it('an access token that has already expired is refreshed with the refresh token', async () => {
    if (p === 'facebook') return;   // no refresh tokens at Meta
    // The platform's two hours (X) or an hour (YouTube) passed with no health check.
    await h.admin.query(`ALTER TABLE accounts.authorisations DISABLE TRIGGER USER;
      UPDATE accounts.authorisations SET expires_at = now() - interval '1 minute' WHERE account_id = '${accountIds[p]}' AND status = 'active';
      ALTER TABLE accounts.authorisations ENABLE TRIGGER USER;`);
    const r = await http().post(`/api/v1/accounts/${accountIds[p]}/health-checks`).set(as(await owner())).expect(200);
    expect(r.body.data).toMatchObject({ status: 'healthy', refreshed: true });
  });

  it('withdrawing the item takes the post down at the platform', async () => {
    const item = await approvedItem(`Notice ${n}-wd`, 'The market moves to Friday.');
    const jobId = await queue(p, item, `m17-wd-${p}-0001`);
    await runner().drain();
    const postId = (await job(jobId)).receipt.external_post_id;
    await http().post(`/api/v1/content/${item.id}/withdrawal`).set(as(await reviewer()))
      .send({ reason: 'The move was cancelled', public_notice: 'Withdrawn: the market stays on Thursday.' }).expect(201);
    await runner().drain();
    expect((await job(jobId)).receipt).toMatchObject({ takedown_status: 'removed' });
    expect(live(p).find((x) => x.id === postId)).toBeUndefined();
  });

  it('a consent revoked at the platform stops publishing and is found by the health check', async () => {
    sim.revokeAll(p);
    const item = await approvedItem(`Notice ${n}-rv`, 'Schools reopen on Tuesday.');
    const jobId = await queue(p, item, `m17-rv-${p}-0001`);
    await runner().drain();
    expect(await job(jobId)).toMatchObject({ status: 'failed', last_error: 'publishing.authorisation_invalid' });
    expect(posted(p, `Notice ${n}-rv\n\nSchools reopen on Tuesday.`)).toHaveLength(0);
    const r = await http().post(`/api/v1/accounts/${accountIds[p]}/health-checks`).set(as(await owner())).expect(200);
    expect(r.body.data).toMatchObject({ status: 'permission_lost', connection_status: 'expired' });
  });
});

describe.each(MEDIA_PLATFORMS)('%s: connected in test mode; publishing waits for media in content', (p) => {
  it('connects through the consent with PKCE and refreshes or reports the token', async () => {
    const id = await connect(p);
    const r = await http().post(`/api/v1/accounts/${id}/health-checks`).set(as(await owner())).expect(200);
    expect(r.body.data.status).toBe(p === 'instagram' ? 'token_expiring' : 'healthy');
    if (p !== 'instagram') expect(r.body.data.refreshed).toBe(true);
  });
  it('a text-only post is refused before any call to the platform, with the reason', async () => {
    const before = sim.requests.length;
    const item = await approvedItem(`Video notice ${p}`, 'See the video.');
    const jobId = await queue(p, item, `m17-media-${p}-01`);
    await runner().drain();
    expect(await job(jobId)).toMatchObject({ status: 'failed', last_error: 'publishing.media_required', attempts: [{ retryable: false }] });
    expect(sim.requests.slice(before).filter((x) => x.method === 'POST')).toHaveLength(0);
    expect(sim.posts(p)).toHaveLength(0);
  });
  it('revoking the account revokes the consent at the platform and empties the vault', async () => {
    const id = accountIds[p]!;
    const ref = (await h.admin.query(`SELECT token_reference FROM accounts.authorisations WHERE account_id = $1 AND status = 'active'`, [id])).rows[0].token_reference;
    const r = await http().post(`/api/v1/accounts/${id}/revoke`).set(as(await owner())).send({ reason: 'End of the sandbox test' }).expect(200);
    expect(r.body.data).toMatchObject({ connection_status: 'revoked', platform_revoked: true });
    expect(await vault.get(ref)).toBeNull();
  });
});
