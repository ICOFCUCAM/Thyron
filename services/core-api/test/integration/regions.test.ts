import { Pool } from 'pg';
import request from 'supertest';
import { METRICS, type MetricsRegistry } from '../../src/metrics/registry';
import { QueueSampler, residencyStartupProblems } from '../../src/metrics/queue-sampler';
import { DB, LOGIN_PASSWORD, startHarness, WORKER_LOGIN_ROLE, type Harness } from './harness';

// Milestone M15: a data plane serves only the tenants homed in its region; the
// global control plane serves no tenant at all; the workers publish their queues.
const ENV = 'e0000000-0000-0000-0000-000000000001';
const as = (t: string) => ({ Authorization: `Bearer ${t}` });

/** Moves Testland's national environment (as the superuser, past the configuration rules other tests cover). */
async function place(h: Harness, region: string | null, deployment: string | null) {
  await h.admin.query('BEGIN');
  await h.admin.query('SET LOCAL session_replication_role = replica');
  await h.admin.query(`UPDATE national.environments SET data_region = $2, deployment_id = (SELECT id FROM global.deployments WHERE code = $3) WHERE id = $1`, [ENV, region, deployment]);
  await h.admin.query('COMMIT');
}

describe('a regional data plane', () => {
  let h: Harness;
  let worker: Pool;
  beforeAll(async () => {
    h = await startHarness({ env: { THYRON_PLANE: 'data', THYRON_REGION: 'test-region', THYRON_DEPLOYMENT_CODE: 'shared-test-1', RESIDENCY_CACHE_SECONDS: '0' } });
    await h.admin.query('BEGIN');
    await h.admin.query('SET LOCAL session_replication_role = replica');
    await h.admin.query(`INSERT INTO global.deployments (code, deployment_mode, region, status) VALUES
      ('shared-test-1', 'shared_cloud', 'test-region', 'active'), ('dedicated-test-2', 'dedicated_cloud', 'test-region', 'active'),
      ('shared-other-1', 'shared_cloud', 'other-region', 'active'), ('shared-retired-1', 'shared_cloud', 'test-region', 'retired')`);
    await h.admin.query('COMMIT');
    worker = new Pool({ host: process.env.PGHOST, port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined, database: DB, user: WORKER_LOGIN_ROLE, password: LOGIN_PASSWORD, max: 2 });
  });
  afterAll(async () => { await worker?.end(); await h?.close(); });
  const http = () => request(h.app.getHttpServer());
  const me = async () => http().get('/api/v1/identity/me').set(as(await h.token('idp|owner-a')));

  it('refuses a tenant whose national environment has no data region', async () => {
    const r = await me();
    expect(r.status).toBe(421);
    expect(r.body.code).toBe('residency.wrong_region');
    expect(r.headers['thyron-home-region']).toBeUndefined();
  });
  it('refuses a tenant homed in another region, and names that region', async () => {
    await place(h, 'other-region', 'shared-other-1');
    const r = await me();
    expect(r.status).toBe(421);
    expect(r.headers['thyron-home-region']).toBe('other-region');
    expect(JSON.stringify(r.body)).not.toContain('Tenant A');
  });
  it('refuses a tenant on another deployment of the same region', async () => {
    await place(h, 'test-region', 'dedicated-test-2');
    expect((await me()).status).toBe(421);
  });
  it('serves a tenant homed here', async () => {
    await place(h, 'test-region', 'shared-test-1');
    const r = await me();
    expect(r.status).toBe(200);
    await place(h, 'test-region', null);
    expect((await me()).status).toBe(200);
  });
  it('counts each refusal by reason, and logs it without content', () => {
    const text = h.app.get<MetricsRegistry>(METRICS).render();
    expect(text).toContain('thyron_residency_refusals_total{reason="unplaced"} 1');
    expect(text).toContain('thyron_residency_refusals_total{reason="other_region"} 1');
    expect(text).toContain('thyron_residency_refusals_total{reason="other_deployment"} 1');
    expect(h.logs.some((l) => l.includes('tenant refused: homed elsewhere'))).toBe(true);
  });
  it('lets the workers start only on a deployment registered in their region', async () => {
    expect(await residencyStartupProblems(worker, 'test-region', 'shared-test-1')).toEqual([]);
    expect(await residencyStartupProblems(worker, 'test-region', null)).toEqual([]);
    expect(await residencyStartupProblems(worker, 'other-region', 'shared-test-1')).toEqual(['the deployment is registered in another region than THYRON_REGION']);
    expect(await residencyStartupProblems(worker, 'test-region', 'no-such-deployment')).toEqual(['THYRON_DEPLOYMENT_CODE is not a registered deployment']);
    expect(await residencyStartupProblems(worker, 'test-region', 'shared-retired-1')).toEqual(['the deployment is retired']);
  });
  it('publishes the queue depths and the residency summary from the workers\' login', async () => {
    const { MetricsRegistry: Registry } = await import('../../src/metrics/registry');
    const r = new Registry();
    const logs: unknown[] = [];
    const logger = { warn: (o: unknown) => logs.push(o) } as never;
    const s = new QueueSampler(worker, r, logger, { region: 'test-region', deploymentCode: 'shared-test-1' });
    await s.sampleNow();
    expect(logs).toEqual([]);
    const text = r.render();
    for (const q of ['publishing', 'ai_tasks', 'takedowns', 'monitoring', 'data_exports']) expect(text).toMatch(new RegExp(`thyron_queue_depth\\{queue="${q}"\\} \\d+`));
    expect(text).toContain('thyron_residency_tenants_elsewhere 0');
    expect(text).toMatch(/thyron_queue_sample_timestamp_seconds \d+/);
    // The application's login cannot read them.
    await expect(h.admin.query(`SET ROLE thyron_app; SELECT * FROM security.queue_depths()`)).rejects.toThrow(/permission denied/);
    await h.admin.query('RESET ROLE');
  });
});

describe('the global control plane', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await startHarness({ staff: true, env: { THYRON_PLANE: 'control', THYRON_REGION: 'region-a', CONTROL_PLANE_REGIONS: 'region-a,region-b' } });
  });
  afterAll(async () => { await h?.close(); });
  const http = () => request(h.app.getHttpServer());

  it('serves no customer route', async () => {
    const r = await http().get('/api/v1/identity/me').set(as(await h.token('idp|owner-a'))).expect(421);
    expect(r.body.code).toBe('residency.control_plane');
    expect((await http().get('/api/v1/accounts').set(as(await h.token('idp|owner-a')))).status).toBe(421);
  });
  it('serves the staff console\'s routes and the health probes', async () => {
    await http().get('/api/v1/global/deployments').set(as(await h.staffToken('staff|admin'))).expect(200);
    await http().get('/health/live').expect(200);
  });
});
