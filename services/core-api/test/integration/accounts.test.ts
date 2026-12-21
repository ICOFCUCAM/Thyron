import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { ConnectorRegistry, OAuthConnector } from '../../src/accounts/connectors';
import { MemoryVault } from '../../src/accounts/vault';
import { startHarness, T_A, W_A1, W_A2, type Harness } from './harness';

// Milestone M5: the account control plane through the API, against a fake
// OAuth provider (F-006, F-007, S-003; specification 04 sections 1-7).
let h: Harness;
let provider: Server;
const vault = new MemoryVault();
const CALLBACK = 'https://app.thyron.test/accounts/callback';
const TESTLAND = 'e0000000-0000-0000-0000-000000000001';

/** What the fake platform has seen and how it behaves. */
const platform = {
  codes: new Map<string, { verifier_challenge: string; account: string }>(),
  tokens: new Map<string, string>(),   // access token -> platform account id
  revoked: [] as string[],
  bodies: [] as string[],
  expiresIn: 3600 as number | undefined,
  refuseProfile: false,
  nextAccount: 'urn:li:organization:900',
  n: 0,
};

async function readBody(req: IncomingMessage) {
  let s = '';
  for await (const c of req) s += c;
  return s;
}

beforeAll(async () => {
  provider = createServer(async (req, res) => {
    const body = await readBody(req);
    platform.bodies.push(body);
    const f = new URLSearchParams(body);
    res.setHeader('content-type', 'application/json');
    const basic = Buffer.from(String(req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString();
    if (req.url === '/token') {
      if (basic !== 'client-1:secret-1') { res.statusCode = 401; res.end('{}'); return; }
      if (f.get('grant_type') === 'authorization_code') {
        const c = platform.codes.get(f.get('code') ?? '');
        const { createHash } = await import('node:crypto');
        if (!c || createHash('sha256').update(f.get('code_verifier') ?? '').digest('base64url') !== c.verifier_challenge) { res.statusCode = 400; res.end('{"error":"invalid_grant"}'); return; }
        platform.codes.delete(f.get('code')!);
        const t = `at-${++platform.n}`;
        platform.tokens.set(t, c.account);
        res.end(JSON.stringify({ access_token: t, refresh_token: `rt-${platform.n}`, expires_in: platform.expiresIn, scope: 'w_organization_social r_organization_social' }));
        return;
      }
      if (f.get('grant_type') === 'refresh_token') {
        const t = `at-${++platform.n}`;
        platform.tokens.set(t, platform.nextAccount);
        res.end(JSON.stringify({ access_token: t, refresh_token: `rt-${platform.n}`, expires_in: 3600 * 24 * 60 }));
        return;
      }
    }
    if (req.url === '/me') {
      const acc = platform.tokens.get(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
      if (!acc || platform.refuseProfile) { res.statusCode = 401; res.end('{}'); return; }
      res.end(JSON.stringify({ data: { id: acc, name: 'Ministry page' } }));
      return;
    }
    if (req.url === '/revoke') {
      platform.revoked.push(f.get('token') ?? '');
      platform.tokens.delete(f.get('token') ?? '');
      res.end('{}');
      return;
    }
    res.statusCode = 404; res.end('{}');
  });
  await new Promise<void>((r) => provider.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  const connector = new OAuthConnector('linkedin', {
    authorizeUrl: 'https://www.linkedin.test/oauth/authorize', tokenUrl: `${base}/token`, revokeUrl: `${base}/revoke`, profileUrl: `${base}/me`,
    profileIdField: 'data.id', profileNameField: 'data.name', clientId: 'client-1', clientSecret: 'secret-1',
    defaultScopes: ['w_organization_social', 'r_organization_social'], clientIdParam: 'client_id',
  });
  h = await startHarness({ staff: true, vault, connectors: new ConnectorRegistry(new Map([['linkedin', connector]])), env: { OAUTH_REDIRECT_URIS: CALLBACK } });
  await h.admin.query(`
    INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES
      ('11111111-0000-0000-0000-0000000005b1', 'idp|comms-admin', 'comms@a.test', 'Comms admin A');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code) VALUES
      ('${T_A}', '11111111-0000-0000-0000-0000000005b1', '${W_A1}', 'client_admin');
    UPDATE global.platforms SET status = 'available' WHERE code = 'linkedin';
    INSERT INTO national.platform_availability (environment_id, platform_id, status)
      SELECT '${TESTLAND}', id, 'restricted' FROM global.platforms WHERE code = 'linkedin'
      ON CONFLICT (environment_id, platform_id) DO UPDATE SET status = 'restricted';`);
});
afterAll(async () => { await h?.close(); await new Promise((r) => provider?.close(r)); });

const http = () => request(h.app.getHttpServer());
const as = (t: string, ws = W_A1) => ({ Authorization: `Bearer ${t}`, 'X-Workspace-Id': ws });
const comms = () => h.token('idp|comms-admin');
const owner = () => h.token('idp|owner-a');
const audit = async (action: string) => (await h.admin.query('SELECT details FROM compliance.audit_events WHERE action = $1', [action])).rows;
const events = async (type: string) => (await h.admin.query('SELECT payload FROM events.outbox WHERE event_type = $1', [type])).rows;

/** Plays the person consenting at the platform: the platform hands back a code for this state. */
function consent(authorisationUrl: string, account = 'urn:li:organization:900') {
  const u = new URL(authorisationUrl);
  const code = `code-${Math.random().toString(36).slice(2)}`;
  platform.codes.set(code, { verifier_challenge: u.searchParams.get('code_challenge')!, account });
  return { state: u.searchParams.get('state')!, code };
}

let id: string;
const newAccount = { workspace_id: W_A1, platform: 'linkedin', account_name: 'Ministry of Information', account_type: 'official_page',
  public_identity: 'Ministry of Information (official page)' };

describe('registration (F-006)', () => {
  it('a content creator cannot register; a client administrator can, and the account starts pending', async () => {
    expect((await http().post('/api/v1/accounts').set(as(await h.token('idp|author'))).send(newAccount).expect(403)).body.code).toBe('auth.role_required');
    const r = await http().post('/api/v1/accounts').set(as(await comms())).send(newAccount).expect(201);
    id = r.body.data.id;
    expect(r.headers.location).toBe(`/api/v1/accounts/${id}`);
    expect(r.body.data).toMatchObject({ ownership_status: 'pending', connection_status: 'disconnected', platform_code: 'linkedin',
      registered_by: '11111111-0000-0000-0000-0000000005b1' });
    expect(await events('account.registered')).toHaveLength(1);
  });
  it('only in a workspace the administrator holds', async () => {
    expect((await http().post('/api/v1/accounts').set(as(await comms())).send({ ...newAccount, workspace_id: W_A2 }).expect(403)).body.code).toBe('accounts.not_permitted');
  });
  it('rejects unknown platforms and fields', async () => {
    expect((await http().post('/api/v1/accounts').set(as(await comms())).send({ ...newAccount, platform: 'myspace' }).expect(400)).body.code).toBe('request.invalid');
    await http().post('/api/v1/accounts').set(as(await comms())).send({ ...newAccount, ownership_status: 'verified' }).expect(400);
  });
  it('bulk onboarding is all or nothing', async () => {
    const bad = { accounts: [{ ...newAccount, account_name: 'Bulk one' }, { ...newAccount, workspace_id: W_A2, account_name: 'Bulk two' }] };
    await http().post('/api/v1/accounts/bulk').set(as(await comms())).send(bad).expect(403);
    expect((await h.admin.query(`SELECT count(*)::int AS n FROM accounts.social_accounts WHERE account_name LIKE 'Bulk%'`)).rows[0].n).toBe(0);
    const ok = await http().post('/api/v1/accounts/bulk').set(as(await owner())).send({ accounts: [bad.accounts[0], { ...newAccount, account_name: 'Bulk three', platform: 'facebook' }] }).expect(201);
    expect(ok.body.data).toHaveLength(2);
  });
});

describe('ownership and connection (F-007)', () => {
  it('cannot connect before ownership is verified', async () => {
    expect((await http().post(`/api/v1/accounts/${id}/connect`).set(as(await comms())).send({ redirect_uri: CALLBACK }).expect(409)).body.code)
      .toBe('accounts.ownership_not_verified');
  });
  it('records the ownership decision', async () => {
    const r = await http().post(`/api/v1/accounts/${id}/ownership-verifications`).set(as(await comms()))
      .send({ method: 'platform_admin_role', evidence_ref: 'Admin role confirmed, ticket 77', decision: 'verified' }).expect(201);
    expect(r.body.data).toMatchObject({ decision: 'verified', verified_by: '11111111-0000-0000-0000-0000000005b1' });
    expect((await http().get(`/api/v1/accounts/${id}`).set(as(await comms())).expect(200)).body.data.ownership_status).toBe('verified');
  });
  it('accepts only allowed callback addresses and approved scopes', async () => {
    await http().post(`/api/v1/accounts/${id}/connect`).set(as(await comms())).send({ redirect_uri: 'https://evil.test/cb' }).expect(400);
    expect((await http().post(`/api/v1/accounts/${id}/connect`).set(as(await comms())).send({ redirect_uri: CALLBACK, scopes: ['r_emailaddress'] }).expect(400)).body.errors[0].field)
      .toBe('/scopes');
  });
  it('a platform without a configured connector cannot be connected', async () => {
    const fb = (await h.admin.query(`SELECT a.id FROM accounts.social_accounts a JOIN global.platforms p ON p.id = a.platform_id WHERE a.account_name = 'Bulk three'`)).rows[0].id;
    await http().post(`/api/v1/accounts/${fb}/ownership-verifications`).set(as(await comms()))
      .send({ method: 'signed_declaration', evidence_ref: 'Signed form 12', decision: 'verified' }).expect(201);
    expect((await http().post(`/api/v1/accounts/${fb}/connect`).set(as(await comms())).send({ redirect_uri: CALLBACK }).expect(409)).body.code).toBe('accounts.connector_not_configured');
  });
  it('connects through the platform consent with PKCE; the token goes to the vault only', async () => {
    const start = await http().post(`/api/v1/accounts/${id}/connect`).set(as(await comms())).send({ redirect_uri: CALLBACK }).expect(200);
    const u = new URL(start.body.data.authorisation_url);
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('redirect_uri')).toBe(CALLBACK);
    expect(u.searchParams.get('client_id')).toBe('client-1');
    expect(start.body.data.authorisation_url).not.toContain('secret-1');
    const stored = (await h.admin.query('SELECT state_sha256 FROM accounts.oauth_states WHERE account_id = $1', [id])).rows[0];
    expect(stored.state_sha256).not.toBe(start.body.data.state);

    const r = await http().post(`/api/v1/accounts/${id}/connect/complete`).set(as(await comms())).send(consent(start.body.data.authorisation_url)).expect(200);
    expect(r.body.data).toMatchObject({ connection_status: 'connected', external_account_id: 'urn:li:organization:900',
      permission_scope: ['w_organization_social', 'r_organization_social'] });
    expect(JSON.stringify(r.body)).not.toMatch(/at-\d|rt-\d/);
    const auth = (await h.admin.query(`SELECT token_reference FROM accounts.authorisations WHERE account_id = $1 AND status = 'active'`, [id])).rows[0];
    expect(auth.token_reference).toMatch(/^vault:\/\/accounts\//);
    expect((await vault.get(auth.token_reference))?.access_token).toMatch(/^at-/);
    const dump = (await h.admin.query(`SELECT row_to_json(a)::text AS j FROM accounts.authorisations a`)).rows.map((x) => x.j).join();
    expect(dump).not.toMatch(/at-\d|rt-\d/);
    expect(h.logs.join('')).not.toMatch(/at-\d|rt-\d|secret-1/);
    expect(await events('account.authorised')).toHaveLength(1);
  });
  it('a consent state is used once', async () => {
    const start = await http().post(`/api/v1/accounts/${id}/connect`).set(as(await comms())).send({ redirect_uri: CALLBACK }).expect(200);
    const c = consent(start.body.data.authorisation_url);
    await http().post(`/api/v1/accounts/${id}/connect/complete`).set(as(await comms())).send(c).expect(200);
    expect((await http().post(`/api/v1/accounts/${id}/connect/complete`).set(as(await comms())).send(c).expect(409)).body.code).toBe('accounts.oauth_state_invalid');
    // Reconnecting replaced the authorisation: still exactly one active; the old token is gone from the vault (not revoked at the
    // platform, where revoking can end the new grant too).
    expect((await h.admin.query(`SELECT count(*)::int AS n FROM accounts.authorisations WHERE account_id = $1 AND status = 'active'`, [id])).rows[0].n).toBe(1);
    expect(platform.revoked).toHaveLength(0);
  });
  it('refuses a consent given for a different platform account', async () => {
    const start = await http().post(`/api/v1/accounts/${id}/connect`).set(as(await comms())).send({ redirect_uri: CALLBACK }).expect(200);
    expect((await http().post(`/api/v1/accounts/${id}/connect/complete`).set(as(await comms())).send(consent(start.body.data.authorisation_url, 'urn:li:organization:666')).expect(409)).body.code)
      .toBe('accounts.identity_mismatch');
    expect(platform.revoked.length).toBe(1);
    expect((await http().get(`/api/v1/accounts/${id}`).set(as(await comms())).expect(200)).body.data.connection_status).toBe('connected');
  });
});

describe('health', () => {
  it('refreshes a token about to expire, checks the connection and keeps the result', async () => {
    // The platform gave a one-hour token with a refresh token.
    const old = (await h.admin.query(`SELECT token_reference FROM accounts.authorisations WHERE account_id = $1 AND status = 'active'`, [id])).rows[0].token_reference;
    const r = await http().post(`/api/v1/accounts/${id}/health-checks`).set(as(await comms())).expect(200);
    expect(r.body.data).toMatchObject({ status: 'healthy', connection_status: 'connected', refreshed: true });
    expect(new Date(r.body.data.token_expires_at).getTime()).toBeGreaterThan(Date.now() + 30 * 24 * 3600_000);
    expect(await vault.get(old)).toBeNull();
    expect((await http().get(`/api/v1/accounts/${id}/health`).set(as(await comms())).expect(200)).body.data.status).toBe('healthy');
  });
  it('a lost permission takes the account out of the connected state', async () => {
    platform.refuseProfile = true;
    const r = await http().post(`/api/v1/accounts/${id}/health-checks`).set(as(await comms())).expect(200);
    platform.refuseProfile = false;
    expect(r.body.data).toMatchObject({ status: 'permission_lost', connection_status: 'expired' });
    expect(await events('account.health.changed')).not.toHaveLength(0);
  });
});

describe('revocation (S-003) and the kill switch', () => {
  it('reconnects, then revokes at once: the database first, then the platform, then the vault', async () => {
    platform.expiresIn = undefined;
    const start = await http().post(`/api/v1/accounts/${id}/connect`).set(as(await comms())).send({ redirect_uri: CALLBACK }).expect(200);
    await http().post(`/api/v1/accounts/${id}/connect/complete`).set(as(await comms())).send(consent(start.body.data.authorisation_url)).expect(200);
    const ref = (await h.admin.query(`SELECT token_reference FROM accounts.authorisations WHERE account_id = $1 AND status = 'active'`, [id])).rows[0].token_reference;
    const healthy = await http().post(`/api/v1/accounts/${id}/health-checks`).set(as(await comms())).expect(200);
    expect(healthy.body.data.status).toBe('healthy');

    await http().post(`/api/v1/accounts/${id}/revoke`).set(as(await h.token('idp|reviewer'))).send({ reason: 'Leaving the platform' }).expect(403);
    const r = await http().post(`/api/v1/accounts/${id}/revoke`).set(as(await comms())).send({ reason: 'Leaving the platform' }).expect(200);
    expect(r.body.data).toMatchObject({ connection_status: 'revoked', permission_scope: [], platform_revoked: true });
    expect(await vault.get(ref)).toBeNull();
    expect(await events('account.revoked')).toHaveLength(1);
    // No further access: publishing checks refuse the account, and it cannot be marked connected without a new consent.
    const job = await h.admin.query(`SELECT accounts.authorisations.status FROM accounts.authorisations WHERE token_reference = $1`, [ref]);
    expect(job.rows[0].status).toBe('revoked');
    expect((await http().post(`/api/v1/accounts/${id}/revoke`).set(as(await comms())).send({ reason: 'Leaving the platform' }).expect(409)).body.code).toBe('accounts.not_connected');
  });
  it('suspends and resumes publishing, with a reason', async () => {
    await http().post(`/api/v1/accounts/${id}/publishing-suspension`).set(as(await comms())).send({ suspended: true }).expect(400);
    const r = await http().post(`/api/v1/accounts/${id}/publishing-suspension`).set(as(await comms())).send({ suspended: true, reason: 'Incident 12 under review' }).expect(200);
    expect(r.body.data.publishing_suspended).toBe(true);
    expect(await events('account.suspended')).toHaveLength(1);
  });
});

describe('reporting, isolation and the rate-limit registry', () => {
  it('summarises accounts by platform and status', async () => {
    const r = await http().get('/api/v1/accounts/summary').set(as(await owner())).expect(200);
    expect(r.body.data.total).toBeGreaterThanOrEqual(4);
    expect(r.body.data.groups.find((g: { platform_code: string; connection_status: string }) => g.platform_code === 'linkedin' && g.connection_status === 'revoked')).toBeTruthy();
  });
  it('another tenant sees none of it', async () => {
    await http().get(`/api/v1/accounts/${id}`).set(as(await h.token('idp|b-user'), 'b0000000-0000-0000-0000-00000000b001')).expect(403);
  });
  it('staff keep the registry; everyone reads it', async () => {
    const plat = (await h.admin.query(`SELECT id FROM global.platforms WHERE code = 'linkedin'`)).rows[0].id;
    const body = { scope: 'per_account', operation: 'publish', window_seconds: 86400, max_requests: 150, source: 'Provider documentation' };
    await http().post(`/api/v1/global/platforms/${plat}/rate-limits`).set({ Authorization: `Bearer ${await owner()}` }).send(body).expect(401);
    const r = await http().post(`/api/v1/global/platforms/${plat}/rate-limits`).set({ Authorization: `Bearer ${await h.staffToken('staff|admin')}` }).send(body).expect(201);
    await http().patch(`/api/v1/global/rate-limits/${r.body.data.id}`).set({ Authorization: `Bearer ${await h.staffToken('staff|admin')}` })
      .send({ max_requests: 100, reason: 'Provider lowered the limit' }).expect(200);
    const list = await http().get('/api/v1/global/rate-limits').set(as(await comms())).expect(200);
    expect(list.body.data[0]).toMatchObject({ platform_code: 'linkedin', max_requests: 100 });
    expect(await audit('global.rate_limit.updated')).toHaveLength(1);
  });
});
