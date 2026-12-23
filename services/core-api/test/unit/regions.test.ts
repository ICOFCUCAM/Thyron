import { request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isControlPlane, loadConfig } from '../../src/config/config';
import { MetricsRegistry } from '../../src/metrics/registry';
import { QUEUES, recordQueues, recordResidency } from '../../src/metrics/queue-sampler';
import { startMetricsServer } from '../../src/metrics/server';
import { HOME_REGION_HEADER, refusal, ResidencyProblems } from '../../src/region/residency';

const base = { DATABASE_URL: 'postgres://h/db', OIDC_ISSUER: 'https://idp.test/', OIDC_AUDIENCE: 'a', OIDC_JWKS_URI: 'https://idp.test/jwks' };
const platform = { PLATFORM_OIDC_ISSUER: 'https://staff.test/', PLATFORM_OIDC_AUDIENCE: 'staff', PLATFORM_OIDC_JWKS_URI: 'https://staff.test/jwks', PLATFORM_DATABASE_URL: 'postgres://h/staff' };

describe('plane and region configuration (M15)', () => {
  it('names no plane or region by default', () => {
    const c = loadConfig(base);
    expect(c.THYRON_PLANE).toBeUndefined();
    expect(c.THYRON_REGION).toBeUndefined();
    expect(c.CONTROL_PLANE_REGIONS).toEqual([]);
  });
  it('requires a plane in production, and a region with any plane', () => {
    const prod = { ...base, NODE_ENV: 'production', CREDENTIAL_VAULT: 'kv', VAULT_ADDR: 'https://vault', VAULT_TOKEN: 't', EVIDENCE_STORE: 's3', EVIDENCE_S3_BUCKET: 'evidence-bucket',
      EVIDENCE_S3_REGION: 'region-1', EVIDENCE_S3_KMS_KEY_ID: 'alias/evidence', EVIDENCE_RETENTION_DAYS: '2555', DATA_EXPORT_RETENTION_DAYS: '30' };
    expect(() => loadConfig(prod)).toThrow('THYRON_PLANE: is required in production');
    expect(() => loadConfig({ ...prod, THYRON_PLANE: 'data' })).toThrow('THYRON_REGION: required when THYRON_PLANE is set');
    expect(loadConfig({ ...prod, THYRON_PLANE: 'data', THYRON_REGION: 'region-1', THYRON_DEPLOYMENT_CODE: 'shared-1' }).THYRON_DEPLOYMENT_CODE).toBe('shared-1');
  });
  it('refuses a region that is not a region code', () => {
    expect(() => loadConfig({ ...base, THYRON_PLANE: 'data', THYRON_REGION: 'region.example.invalid' })).toThrow('THYRON_REGION');
    expect(() => loadConfig({ ...base, THYRON_PLANE: 'data', THYRON_REGION: 'Region 1' })).toThrow('THYRON_REGION');
  });
  it('runs the control plane in several regions, with the staff settings, and never a data plane', () => {
    expect(() => loadConfig({ ...base, THYRON_PLANE: 'control', THYRON_REGION: 'region-a', CONTROL_PLANE_REGIONS: 'region-a,region-b' }))
      .toThrow('the control plane needs the PLATFORM_* settings');
    expect(() => loadConfig({ ...base, ...platform, THYRON_PLANE: 'control', THYRON_REGION: 'region-c', CONTROL_PLANE_REGIONS: 'region-a,region-b' }))
      .toThrow('CONTROL_PLANE_REGIONS: must list THYRON_REGION');
    expect(() => loadConfig({ ...base, ...platform, THYRON_PLANE: 'control', THYRON_REGION: 'region-a', CONTROL_PLANE_REGIONS: 'region-a,region-a' }))
      .toThrow('lists a region twice');
    expect(() => loadConfig({ ...base, ...platform, THYRON_PLANE: 'control', THYRON_REGION: 'region-a', CONTROL_PLANE_REGIONS: 'region-a,region-b', THYRON_DEPLOYMENT_CODE: 'shared-1' }))
      .toThrow('THYRON_DEPLOYMENT_CODE');
    const c = loadConfig({ ...base, ...platform, THYRON_PLANE: 'control', THYRON_REGION: 'region-a', CONTROL_PLANE_REGIONS: 'region-a, region-b' });
    expect(isControlPlane(c)).toBe(true);
    expect(c.CONTROL_PLANE_REGIONS).toEqual(['region-a', 'region-b']);
    // A data plane stays in its own region: it has no failover regions.
    expect(() => loadConfig({ ...base, THYRON_PLANE: 'data', THYRON_REGION: 'region-a', CONTROL_PLANE_REGIONS: 'region-a,region-b' }))
      .toThrow('a data plane stays in its own region');
  });
  it('runs no AI on the control plane', () => {
    expect(() => loadConfig({ ...base, ...platform, THYRON_PLANE: 'control', THYRON_REGION: 'region-a', CONTROL_PLANE_REGIONS: 'region-a,region-b',
      AI_PROVIDER: 'self_hosted', AI_MODEL: 'm', AI_PROVIDER_REGION: 'region-a', WORKER_DATABASE_URL: 'postgres://h/w', AI_REGISTERED_LOCATIONS: 'region-a',
      AI_SELF_HOSTED_ENDPOINT: 'https://inference.test/v1/chat/completions' })).toThrow('AI_PROVIDER: must be none on the control plane');
  });
});

describe('residency decision', () => {
  it('serves a tenant homed in this region', () => {
    expect(refusal({ region: 'region-a', deploymentCode: 'shared-a' }, 'region-a', 'shared-a')).toBeNull();
    expect(refusal({ region: 'region-a', deploymentCode: null }, 'region-a', 'shared-a')).toBeNull();
    expect(refusal({ region: 'region-a', deploymentCode: 'shared-a' }, 'region-a', null)).toBeNull();
  });
  it('refuses a tenant homed in another region, on another deployment, or nowhere', () => {
    expect(refusal({ region: 'region-b', deploymentCode: 'shared-b' }, 'region-a', 'shared-a')).toBe('other_region');
    expect(refusal({ region: 'region-a', deploymentCode: 'dedicated-a' }, 'region-a', 'shared-a')).toBe('other_deployment');
    expect(refusal({ region: null, deploymentCode: null }, 'region-a', null)).toBe('unplaced');
  });
  it('answers 421 and names the home region, never data', () => {
    const p = ResidencyProblems.wrongRegion('region-b');
    expect(p.getStatus()).toBe(421);
    expect(p.code).toBe('residency.wrong_region');
    expect(p.headers[HOME_REGION_HEADER]).toBe('region-b');
    expect(ResidencyProblems.wrongRegion(null).headers).toEqual({});
    expect(ResidencyProblems.controlPlane().getStatus()).toBe(421);
  });
});

describe('metrics', () => {
  it('renders counters and gauges in the Prometheus text format', () => {
    const r = new MetricsRegistry();
    r.counter('thyron_residency_refusals_total', 'Refusals', { reason: 'other_region' }).inc();
    r.counter('thyron_residency_refusals_total', 'Refusals', { reason: 'other_region' }).inc(2);
    r.gauge('thyron_plane_info', 'Plane', { plane: 'data', home_region: 'region-a' }).set(1);
    const text = r.render();
    expect(text).toContain('# TYPE thyron_residency_refusals_total counter\nthyron_residency_refusals_total{reason="other_region"} 3\n');
    expect(text).toContain('thyron_plane_info{home_region="region-a",plane="data"} 1');
    expect(() => r.gauge('thyron_residency_refusals_total', 'x')).toThrow('is a counter');
    expect(() => r.counter('bad-name', 'x')).toThrow('invalid metric name');
    expect(() => r.counter('thyron_x_total', 'x').inc(-1)).toThrow('only goes up');
  });
  it('escapes label values', () => {
    const r = new MetricsRegistry();
    r.gauge('thyron_x', 'x', { l: 'a"b\\c\nd' }).set(1);
    expect(r.render()).toContain('thyron_x{l="a\\"b\\\\c\\nd"} 1');
  });
  it('publishes every queue, at 0 when empty, and the oldest age per country', () => {
    const r = new MetricsRegistry();
    const now = new Date('2026-12-23T12:00:00Z');
    recordQueues(r, [
      { queue: 'publishing', country: 'GH', depth: '7', oldest_due_at: new Date('2026-12-23T11:59:00Z') },
      { queue: 'publishing', country: 'ZZ', depth: '3', oldest_due_at: new Date('2026-12-23T11:58:00Z') },
      { queue: 'takedowns', country: 'GH', depth: 2, oldest_due_at: null },
    ], now);
    const text = r.render();
    expect(text).toContain('thyron_queue_depth{queue="publishing"} 10');
    expect(text).toContain('thyron_queue_depth{queue="takedowns"} 2');
    for (const q of QUEUES.filter((x) => x !== 'publishing' && x !== 'takedowns')) expect(text).toContain(`thyron_queue_depth{queue="${q}"} 0`);
    expect(text).toContain('thyron_queue_oldest_age_seconds{national_environment="GH",queue="publishing"} 60');
    expect(text).toContain('thyron_queue_oldest_age_seconds{national_environment="ZZ",queue="publishing"} 120');
    expect(text).not.toContain('queue="takedowns",national');
    expect(text).toContain(`thyron_queue_sample_timestamp_seconds ${now.getTime() / 1000}`);
    // The next sample replaces the last: a queue that emptied falls to 0 and its age disappears.
    recordQueues(r, [], now);
    expect(r.render()).toContain('thyron_queue_depth{queue="publishing"} 0');
    expect(r.render()).not.toContain('thyron_queue_oldest_age_seconds{');
    recordResidency(r, { deployment_registered: true, deployment_region: 'region-a', deployment_status: 'active', tenants_elsewhere: '1', tenants_unplaced: '0' });
    expect(r.render()).toContain('thyron_residency_tenants_elsewhere 1');
  });
  it('serves GET /metrics only, on its own port', async () => {
    const r = new MetricsRegistry();
    r.gauge('thyron_plane_info', 'Plane', { plane: 'data', home_region: 'region-a' }).set(1);
    const server = await startMetricsServer(r, 0, '127.0.0.1');
    const port = (server.address() as AddressInfo).port;
    const call = (method: string, path: string) => new Promise<{ status: number; body: string; type?: string }>((resolve, reject) => {
      const q = request({ host: '127.0.0.1', port, method, path }, (res) => {
        let body = '';
        res.on('data', (d) => { body += d; });
        res.on('end', () => resolve({ status: res.statusCode!, body, type: res.headers['content-type'] }));
      });
      q.on('error', reject);
      q.end();
    });
    try {
      const ok = await call('GET', '/metrics');
      expect(ok.status).toBe(200);
      expect(ok.type).toMatch(/^text\/plain; version=0\.0\.4/);
      expect(ok.body).toContain('thyron_plane_info');
      expect((await call('POST', '/metrics')).status).toBe(405);
      expect((await call('GET', '/api/v1/accounts')).status).toBe(404);
    } finally {
      server.close();
    }
  });
});

describe('the control plane in production', () => {
  it('needs no evidence bucket, and refuses one', () => {
    const prod = { ...base, ...platform, NODE_ENV: 'production', CREDENTIAL_VAULT: 'kv', VAULT_ADDR: 'https://vault', VAULT_TOKEN: 't',
      PLATFORM_OIDC_ISSUER: 'https://staff.test/', THYRON_PLANE: 'control', THYRON_REGION: 'region-a', CONTROL_PLANE_REGIONS: 'region-a,region-b' };
    expect(loadConfig(prod).EVIDENCE_STORE).toBe('fs');
    expect(() => loadConfig({ ...prod, EVIDENCE_STORE: 's3', EVIDENCE_S3_BUCKET: 'evidence-bucket', EVIDENCE_S3_REGION: 'region-a', EVIDENCE_S3_KMS_KEY_ID: 'k',
      EVIDENCE_RETENTION_DAYS: '1', DATA_EXPORT_RETENTION_DAYS: '1' })).toThrow('the control plane holds no evidence');
  });
});
