import { Inject, Injectable } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { ApiProblem } from '../http/problem';
import { LOGGER } from '../logger.provider';
import { METRICS, type MetricsRegistry } from '../metrics/registry';

/** Where a tenant's data lives: its national environment's data region and deployment. */
export interface TenantHome { region: string | null; deploymentCode: string | null }

/** The response header that names the region a tenant is served from, so the edge can send the caller there. */
export const HOME_REGION_HEADER = 'Thyron-Home-Region';

export const ResidencyProblems = {
  /** RFC 9110 421: this server is not the one that can answer for this tenant. */
  wrongRegion: (home: string | null) => new ApiProblem(421, 'residency.wrong_region', 'This tenant is served in another region',
    home ? 'The tenant\'s data stays in its own region; send the request to the API of that region.'
      : 'The tenant\'s national environment has no data region, so no region serves it yet.',
    undefined, home ? { [HOME_REGION_HEADER]: home } : {}),
  controlPlane: () => new ApiProblem(421, 'residency.control_plane', 'The global control plane serves no tenant data',
    'Send customer requests to the API of the customer\'s own region.'),
};

/** Why a data plane refused a tenant (a label of thyron_residency_refusals_total). */
export type RefusalReason = 'other_region' | 'other_deployment' | 'unplaced' | 'control_plane';

/**
 * A data plane serves only the tenants homed in its region (M15; NFR-DRS-01):
 * the tenant's national environment must have this process's region as its
 * data region and, where the process names its deployment, run on it. The
 * answer is cached per tenant for RESIDENCY_CACHE_SECONDS; a refusal is a
 * 421 that names the tenant's home region (a region code, never data).
 * Off unless THYRON_PLANE is 'data' (development and tests name no region).
 */
@Injectable()
export class ResidencyGuard {
  private readonly cache = new Map<string, { home: TenantHome; at: number }>();

  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig,
              @Inject(LOGGER) private readonly log: Logger,
              @Inject(METRICS) private readonly metrics: MetricsRegistry,
              private readonly db: DbService) {}

  get enabled(): boolean { return this.cfg.THYRON_PLANE === 'data' && this.cfg.THYRON_REGION !== undefined; }

  /** Throws unless this data plane is the tenant's home. */
  async assertHome(tenantId: string, actorId: string, requestId?: string): Promise<void> {
    if (!this.enabled) return;
    const home = await this.homeOf(tenantId, actorId);
    const reason = refusal(home, this.cfg.THYRON_REGION!, this.cfg.THYRON_DEPLOYMENT_CODE ?? null);
    if (reason === null) return;
    this.refused(reason);
    this.log.warn({ request_id: requestId, tenant_id: tenantId, reason, home_region: home.region, region: this.cfg.THYRON_REGION }, 'tenant refused: homed elsewhere');
    throw ResidencyProblems.wrongRegion(home.region);
  }

  refused(reason: RefusalReason) {
    this.metrics.counter('thyron_residency_refusals_total', 'Customer requests refused because this plane is not the tenant\'s home region', { reason }).inc();
  }

  private async homeOf(tenantId: string, actorId: string): Promise<TenantHome> {
    const ttl = this.cfg.RESIDENCY_CACHE_SECONDS * 1000;
    const hit = this.cache.get(tenantId);
    if (hit && Date.now() - hit.at < ttl) return hit.home;
    const { rows } = await this.db.withContext({ tenantId, workspaceId: null, actorId, scope: 'tenant' }, (c) => c.query<{ region: string | null; deployment_code: string | null }>(
      `SELECT e.data_region AS region, d.code AS deployment_code
         FROM organisation.tenants t
         JOIN national.environments e ON e.id = t.national_environment_id
         LEFT JOIN global.deployments d ON d.id = e.deployment_id
        WHERE t.id = $1`, [tenantId]));
    const home: TenantHome = { region: rows[0]?.region ?? null, deploymentCode: rows[0]?.deployment_code ?? null };
    if (ttl > 0) {
      if (this.cache.size >= 10000) this.cache.clear();
      this.cache.set(tenantId, { home, at: Date.now() });
    }
    return home;
  }
}

/** Why a plane in `region` (deployment `deployment`, if named) must refuse a tenant homed at `home`; null when it is the tenant's home. */
export function refusal(home: TenantHome, region: string, deployment: string | null): RefusalReason | null {
  if (home.region === null) return 'unplaced';
  if (home.region !== region) return 'other_region';
  if (deployment !== null && home.deploymentCode !== null && home.deploymentCode !== deployment) return 'other_deployment';
  return null;
}
