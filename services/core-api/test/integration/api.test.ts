import request from 'supertest';
import { startHarness, T_A, T_B, W_A1, W_A2, W_B1, type Harness } from './harness';

let h: Harness;
beforeAll(async () => { h = await startHarness(); });
afterAll(async () => { await h?.close(); });

const http = () => request(h.app.getHttpServer());
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

describe('health', () => {
  it('live and ready need no token', async () => {
    await http().get('/health/live').expect(200, { status: 'ok' });
    const r = await http().get('/health/ready').expect(200);
    expect(r.body.checks.database).toBe('ok');
  });
});

describe('authentication', () => {
  it('refuses a request without a token as problem+json', async () => {
    const r = await http().get('/api/v1/identity/me').set('X-Request-Id', 'it-request-0001').expect(401);
    expect(r.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(r.headers['x-request-id']).toBe('it-request-0001');
    expect(r.body).toMatchObject({ status: 401, code: 'auth.token_missing', request_id: 'it-request-0001', instance: '/api/v1/identity/me' });
    expect(r.headers['www-authenticate']).toMatch(/^Bearer/);
  });

  it('S-002: refuses an expired token', async () => {
    const t = await h.token('idp|author', {}, { expiresAt: Math.floor(Date.now() / 1000) - 120 });
    const r = await http().get('/api/v1/identity/me').set(bearer(t)).expect(401);
    expect(r.body.code).toBe('auth.token_expired');
  });

  it('requires multi-factor sign-in (RFC 9470 step-up)', async () => {
    const t = await h.token('idp|author', {}, { amr: ['pwd'] });
    const r = await http().get('/api/v1/identity/me').set(bearer(t)).expect(401);
    expect(r.body.code).toBe('auth.mfa_required');
    expect(r.headers['www-authenticate']).toContain('insufficient_user_authentication');
  });

  it('refuses a valid identity that has no membership', async () => {
    const r = await http().get('/api/v1/identity/me').set(bearer(await h.token('idp|nobody'))).expect(403);
    expect(r.body.code).toBe('identity.not_provisioned');
  });
});

describe('request context', () => {
  it('resolves the caller, tenant and workspace', async () => {
    const r = await http().get('/api/v1/identity/me').set(bearer(await h.token('idp|author'))).expect(200);
    expect(r.body.data).toEqual({
      user: { id: '11111111-0000-0000-0000-000000000001', display_name: 'Author A' },
      tenant_id: T_A, tenant_type: 'government', workspace_id: W_A1, scope: 'workspace',
      roles: ['content_creator'], permissions: ['content.create', 'content.read'],
    });
    expect(r.body.meta).toMatchObject({ next_cursor: null, has_more: false });
    expect(r.body.meta.request_id).toBe(r.headers['x-request-id']);
  });

  it('takes the tenant from the token when the identity has several', async () => {
    const t = await h.token('idp|multi');
    expect((await http().get('/api/v1/identity/me').set(bearer(t)).expect(400)).body.code).toBe('identity.tenant_required');
    const r = await http().get('/api/v1/identity/me').set(bearer(await h.token('idp|multi', { tenant_id: T_B }))).expect(200);
    expect(r.body.data).toMatchObject({ tenant_id: T_B, workspace_id: W_B1, roles: ['content_creator'] });
  });

  it('refuses a tenant claim for a tenant the identity is not in', async () => {
    const r = await http().get('/api/v1/identity/me').set(bearer(await h.token('idp|author', { tenant_id: T_B }))).expect(403);
    expect(r.body.code).toBe('identity.tenant_not_permitted');
  });

  it('refuses another tenant\'s workspace and audits the denial', async () => {
    const r = await http().get('/api/v1/identity/me').set(bearer(await h.token('idp|author'))).set('X-Workspace-Id', W_B1).expect(403);
    expect(r.body.code).toBe('identity.workspace_not_permitted');
    const audit = await h.admin.query(
      `SELECT tenant_id, actor_id, outcome, reason, request_id FROM compliance.audit_events
        WHERE action = 'identity.context.denied' AND request_id = $1`, [r.body.request_id]);
    expect(audit.rows).toEqual([{ tenant_id: T_A, actor_id: '11111111-0000-0000-0000-000000000001', outcome: 'denied',
      reason: 'identity.workspace_not_permitted', request_id: r.body.request_id }]);
    const chain = await h.admin.query('SELECT compliance.verify_audit_chain($1) AS broken', [T_A]);
    expect(chain.rows[0].broken).toBeNull();
  });

  it('lets a tenant owner name any workspace of its own tenant, but not another tenant\'s', async () => {
    const t = await h.token('idp|owner-a');
    const ok = await http().get('/api/v1/identity/me').set(bearer(t)).set('X-Workspace-Id', W_A2).expect(200);
    expect(ok.body.data).toMatchObject({ scope: 'tenant', workspace_id: W_A2, roles: ['tenant_owner'] });
    const r = await http().get('/api/v1/identity/me').set(bearer(t)).set('X-Workspace-Id', W_B1).expect(403);
    expect(r.body.code).toBe('identity.workspace_not_permitted');
  });
});

describe('memberships (tenant isolation through the API)', () => {
  it('a tenant owner sees every membership of its tenant and none of another', async () => {
    const r = await http().get('/api/v1/memberships?limit=200').set(bearer(await h.token('idp|owner-a'))).expect(200);
    const tenants = new Set(r.body.data.map((m: { tenant_id: string }) => m.tenant_id));
    expect([...tenants]).toEqual([T_A]);
    expect(r.body.data).toHaveLength(7);
  });

  it('a member without an admin role is refused; the auditor sees only its own tenant', async () => {
    const r = await http().get('/api/v1/memberships').set(bearer(await h.token('idp|multi', { tenant_id: T_B }))).expect(403);
    expect(r.body.code).toBe('auth.role_required');
    const a = await http().get('/api/v1/memberships').set(bearer(await h.token('idp|auditor-a'))).expect(200);
    expect(a.body.data.every((m: { tenant_id: string }) => m.tenant_id === T_A)).toBe(true);
  });

  it('refuses roles the contract does not list', async () => {
    const r = await http().get('/api/v1/memberships').set(bearer(await h.token('idp|author'))).expect(403);
    expect(r.body.code).toBe('auth.role_required');
  });

  it('pages with an opaque cursor and validates input', async () => {
    const t = await h.token('idp|owner-a');
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const q: string = cursor ? `?limit=3&cursor=${cursor}` : '?limit=3';
      const r = await http().get(`/api/v1/memberships${q}`).set(bearer(t)).expect(200);
      seen.push(...r.body.data.map((m: { id: string }) => m.id));
      cursor = r.body.meta.next_cursor;
      expect(r.body.meta.has_more).toBe(cursor !== null);
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(7);
    const bad = await http().get('/api/v1/memberships?limit=500&cursor=zzz').set(bearer(t)).expect(400);
    expect(bad.body.errors.map((e: { field: string }) => e.field)).toEqual(['/limit', '/cursor']);
  });

  it('unknown routes are problem+json 404s', async () => {
    const r = await http().get('/api/v1/nothing-here').set(bearer(await h.token('idp|author'))).expect(404);
    expect(r.body.code).toBe('request.not_found');
  });
});

describe('S-006: tokens never reach the logs', () => {
  it('no issued token, or any part of its signature, appears in any log line', () => {
    expect(h.issued.length).toBeGreaterThan(10);
    const text = h.logs.join('');
    expect(text).toContain('"msg":"request"');
    for (const t of h.issued) {
      expect(text).not.toContain(t);
      expect(text).not.toContain(t.split('.')[2]);
    }
    expect(text).not.toMatch(/Bearer\s+eyJ/);
  });
});

describe('an instance without the global control plane', () => {
  it('answers 404 on staff routes', async () => {
    const r = await http().get('/api/v1/global/deployments').set(bearer(await h.token('idp|owner-a'))).expect(404);
    expect(r.body.code).toBe('request.not_found');
  });
  it('still serves the public catalogue to customers', async () => {
    const r = await http().get('/api/v1/global/agents?limit=5').set(bearer(await h.token('idp|author'))).expect(200);
    expect(r.body.data).toHaveLength(5);
    expect(r.body.data.every((a: { may_publish: boolean }) => a.may_publish === false)).toBe(true);
    expect(r.body.meta.has_more).toBe(true);
  });
});
