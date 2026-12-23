import type { Logger } from '@thyron/observability';
import type { Pool } from 'pg';
import type { MetricsRegistry } from './registry';

/** The queues the workers drain (security.queue_depths, migration 0031). Each is published, at 0 when empty, so the autoscaler always has a value. */
export const QUEUES = ['publishing', 'ai_tasks', 'takedowns', 'monitoring', 'data_exports'] as const;

export interface QueueRow { queue: string; country: string; depth: string | number; oldest_due_at: Date | null }
export interface ResidencyRow { deployment_registered: boolean; deployment_region: string | null; deployment_status: string | null; tenants_elsewhere: string | number; tenants_unplaced: string | number }

/** Publishes one sample of the queues into the registry. */
export function recordQueues(registry: MetricsRegistry, rows: QueueRow[], now: Date) {
  const depth = new Map<string, number>(QUEUES.map((q) => [q, 0]));
  const ages: { labels: Record<string, string>; value: number }[] = [];
  for (const r of rows) {
    depth.set(r.queue, (depth.get(r.queue) ?? 0) + Number(r.depth));
    if (r.oldest_due_at) ages.push({ labels: { queue: r.queue, national_environment: r.country }, value: Math.max(0, (now.getTime() - r.oldest_due_at.getTime()) / 1000) });
  }
  registry.replaceGauge('thyron_queue_depth', 'Due items waiting in each work queue (all countries of this deployment)',
    [...depth].map(([queue, value]) => ({ labels: { queue }, value })));
  registry.replaceGauge('thyron_queue_oldest_age_seconds', 'Age of the oldest due item since it fell due, per queue and national environment', ages);
  registry.gauge('thyron_queue_sample_timestamp_seconds', 'When the queue depths were last read (Unix time)').set(Math.floor(now.getTime() / 1000));
}

/** Publishes the residency summary of this data plane. */
export function recordResidency(registry: MetricsRegistry, r: ResidencyRow) {
  registry.gauge('thyron_residency_tenants_elsewhere', 'Tenants in this database homed in another region or on another deployment').set(Number(r.tenants_elsewhere));
  registry.gauge('thyron_residency_tenants_unplaced', 'Tenants in this database whose national environment has no data region').set(Number(r.tenants_unplaced));
}

/**
 * Reads the queue depths (and, on a data plane, the residency summary) with
 * the workers' login every interval. A failed read keeps the last values,
 * counts thyron_queue_sample_failures_total and lets the sample timestamp
 * age, which THY-MON-24 watches (the autoscaler would be blind).
 */
export class QueueSampler {
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> = Promise.resolve();

  constructor(private readonly pool: Pool, private readonly registry: MetricsRegistry, private readonly logger: Logger,
              private readonly residency: { region: string; deploymentCode: string | null } | null) {
    registry.counter('thyron_queue_sample_failures_total', 'Failed reads of the queue depths');
  }

  start(intervalMs: number) {
    if (this.timer) return;
    void this.sampleNow();
    this.timer = setInterval(() => { void this.sampleNow(); }, intervalMs);
    this.timer.unref();
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.running;
  }

  sampleNow(): Promise<void> {
    this.running = this.running.then(() => this.sample()).catch((err: unknown) => {
      this.registry.counter('thyron_queue_sample_failures_total', 'Failed reads of the queue depths').inc();
      this.logger.warn({ err }, 'queue depths could not be read');
    });
    return this.running;
  }

  private async sample() {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN READ ONLY');
      await c.query('SET LOCAL ROLE thyron_worker');
      const q = await c.query<QueueRow>('SELECT * FROM security.queue_depths()');
      const now = (await c.query<{ now: Date }>('SELECT now()')).rows[0]!.now;
      recordQueues(this.registry, q.rows, now);
      if (this.residency) {
        const r = await c.query<ResidencyRow>('SELECT * FROM security.residency_summary($1, $2)', [this.residency.region, this.residency.deploymentCode]);
        recordResidency(this.registry, r.rows[0]!);
      }
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }
}

/**
 * Before a data plane's workers start: its deployment, where it names one,
 * must be registered in THYRON_REGION and not retired. Returns the reasons it
 * must not start (empty when it may).
 */
export async function residencyStartupProblems(pool: Pool, region: string, deploymentCode: string | null): Promise<string[]> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN READ ONLY');
    await c.query('SET LOCAL ROLE thyron_worker');
    const r = (await c.query<ResidencyRow>('SELECT * FROM security.residency_summary($1, $2)', [region, deploymentCode])).rows[0]!;
    await c.query('COMMIT');
    const out: string[] = [];
    if (deploymentCode !== null) {
      if (!r.deployment_registered) out.push('THYRON_DEPLOYMENT_CODE is not a registered deployment');
      else if (r.deployment_region !== region) out.push('the deployment is registered in another region than THYRON_REGION');
      else if (r.deployment_status === 'retired') out.push('the deployment is retired');
    }
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    c.release();
  }
}
