import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import { recordAudit } from '@thyron/audit-sdk';
import type { Logger } from '@thyron/observability';
import type { Pool } from 'pg';
import { WORKER_POOL } from '../ai/runner';
import { LOGGER } from '../logger.provider';

export const PARTNER_EXPIRY_SETTINGS = Symbol('PARTNER_EXPIRY_SETTINGS');
export interface PartnerExpirySettings { noticeDays: number }

export interface PartnerExpiryResult {
  certification_id: string; partner_id: string; engineer_id: string | null; scope: string; expires_on: string;
  outcome: 'expired' | 'expiring'; live_arrangements: number;
}

/**
 * The partner certification expiry check (M15; migration 0030). On the
 * workers' thyron_worker login, outside any tenant context, it calls
 * global.expire_partner_certifications: certifications past their expiry
 * date become expired, and each one expiring within the notice period is
 * announced once. The database writes the registry log and the platform
 * events (`partner.certification.expired`, `partner.certification.expiring`);
 * the worker writes one platform audit record per run that changed anything.
 * A live support arrangement that loses its cover is flagged by the API
 * (`cover_gaps`), never ended here: the commercial administrator decides.
 */
@Injectable()
export class PartnerExpiryRunner implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(@Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null,
              @Inject(PARTNER_EXPIRY_SETTINGS) private readonly settings: PartnerExpirySettings,
              @Inject(LOGGER) private readonly logger: Logger) {}

  get enabled(): boolean { return this.pool != null; }

  start(intervalMs: number) {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => { void this.runOnce().catch((err) => this.logger.error({ err }, 'partner expiry check failed')); }, intervalMs);
    this.timer.unref();
  }

  /** The pool belongs to the AI worker, which closes it. */
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.chain.catch(() => undefined);
  }

  /** One run of the check, serialised with any run in progress. */
  runOnce(): Promise<PartnerExpiryResult[]> {
    if (!this.enabled) return Promise.resolve([]);
    const next = this.chain.catch(() => undefined).then(async () => {
      const c = await this.pool!.connect();
      try {
        await c.query('BEGIN');
        await c.query('SET LOCAL ROLE thyron_worker');
        await c.query(`SELECT set_config('app.tenant_id', '', true), set_config('app.actor_id', '', true), set_config('app.scope', '', true)`);
        const rows = (await c.query<PartnerExpiryResult>(`SELECT certification_id, partner_id, engineer_id, scope, to_char(expires_on, 'YYYY-MM-DD') AS expires_on,
            outcome, live_arrangements FROM global.expire_partner_certifications($1)`, [this.settings.noticeDays])).rows;
        if (rows.length > 0) {
          await recordAudit(c, { tenantId: null, actorType: 'service', actorId: null, action: 'global.partner.expiry_checked', objectType: 'partner_certification',
            objectId: null, outcome: 'success', details: { notice_days: this.settings.noticeDays,
              expired: rows.filter((r) => r.outcome === 'expired').map((r) => r.certification_id),
              expiring: rows.filter((r) => r.outcome === 'expiring').map((r) => r.certification_id) } });
        }
        await c.query('COMMIT');
        const lapsed = rows.filter((r) => r.outcome === 'expired' && r.live_arrangements > 0).length;
        if (rows.length > 0) this.logger.info({ expired: rows.filter((r) => r.outcome === 'expired').length, expiring: rows.filter((r) => r.outcome === 'expiring').length,
          expired_with_live_arrangements: lapsed }, 'partner certification expiry check');
        return rows;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => undefined);
        throw e;
      } finally {
        c.release();
      }
    });
    this.chain = next;
    return next;
  }
}
