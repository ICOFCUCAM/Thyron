import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { LOGGER } from '../logger.provider';
import { METRICS, type MetricsRegistry } from '../metrics/registry';
import { DbService, setContext, type DbContext } from './db.service';

/** The read replica's pool (DATABASE_READ_URL; the same thyron_app login as the primary), or null. */
export const READ_POOL = Symbol('READ_POOL');
export const READ_SETTINGS = Symbol('READ_SETTINGS');

export interface ReadSettings {
  /** A replica further behind than this is not used (the primary answers). */
  maxLagSeconds: number;
  /** How long a failed replica is left alone before it is tried again. */
  retryAfterMs: number;
  /** How often the replica's replay lag is read again. */
  lagCheckMs: number;
}

/** Connection-level failures: the replica is gone or not accepting work, so the primary answers instead. */
const CONNECTION_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'EPIPE', 'EAI_AGAIN']);
export function isConnectionFailure(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = String((err as { code?: unknown }).code ?? '');
  // 08: connection exceptions; 57P01-57P03: shutdown, crash, cannot connect now; 53300: too many connections;
  // 40001 with a recovery conflict on a hot standby is a query cancelled by replay.
  if (CONNECTION_CODES.has(code) || code.startsWith('08') || ['57P01', '57P02', '57P03', '53300'].includes(code)) return true;
  const msg = (err as { message?: unknown }).message;
  return typeof msg === 'string' && /Connection terminated|timeout exceeded when trying to connect|canceling statement due to conflict with recovery/.test(msg);
}

/**
 * Reads for dashboards and analytics (M22 workstream C, review item 218).
 * With a replica configured, each read runs there in a READ ONLY
 * transaction with the same role and tenant context as on the primary
 * (SET LOCAL ROLE thyron_app and setContext), so row-level security
 * applies exactly as it does on the primary. The primary answers instead
 * when no replica is configured, when it cannot be reached (then it is
 * left alone for a while), or when its replay is further behind than the
 * deployment allows. A refusal from the database itself (a permission or a
 * rule) is never retried elsewhere: it is the answer.
 */
@Injectable()
export class ReadDbService implements OnModuleDestroy {
  private downUntil = 0;
  private lagCheckedAt = 0;
  private lagOk = true;

  constructor(private readonly primary: DbService,
              @Optional() @Inject(READ_POOL) private readonly replica: Pool | null,
              @Inject(READ_SETTINGS) private readonly settings: ReadSettings,
              @Inject(LOGGER) private readonly logger: Logger,
              @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null = null) {}

  get replicaConfigured(): boolean { return this.replica != null; }

  /** Runs `fn` read-only in the request's context: on the replica when it is usable, else on the primary. */
  async withReadContext<T>(ctx: DbContext, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    if (this.replica && Date.now() >= this.downUntil && await this.replicaFresh()) {
      let client: PoolClient | null = null;
      let begun = false;
      let broken: Error | undefined;
      try {
        client = await this.replica.connect();
        await client.query('BEGIN READ ONLY');
        begun = true;
        await client.query('SET LOCAL ROLE thyron_app');
        await setContext(client, ctx);
        const out = await fn(client);
        await client.query('COMMIT');
        this.count('replica');
        return out;
      } catch (err) {
        if (begun) await client?.query('ROLLBACK').catch(() => undefined);
        if (!isConnectionFailure(err)) throw err;
        broken = err instanceof Error ? err : new Error('read replica connection failed');
        this.markDown(err);
      } finally {
        // A connection that failed is discarded, not returned to the pool.
        client?.release(broken);
      }
    }
    this.count(this.replica ? 'primary_fallback' : 'primary');
    return this.primary.withContext(ctx, fn);
  }

  private markDown(err: unknown) {
    this.downUntil = Date.now() + this.settings.retryAfterMs;
    this.metrics?.counter('thyron_read_replica_failures_total', 'Reads the read replica could not answer (connection lost or refused); the primary answered').inc();
    this.logger.warn({ err: err instanceof Error ? err.message : 'failed' }, 'read replica unavailable: reading from the primary');
  }

  /** Whether the replica's replay is recent enough; read at most every lagCheckMs. */
  private async replicaFresh(): Promise<boolean> {
    if (Date.now() - this.lagCheckedAt < this.settings.lagCheckMs) return this.lagOk;
    this.lagCheckedAt = Date.now();
    try {
      // No lag on a server that is not in recovery, or one that has replayed everything it received (an idle
      // primary sends nothing, so the last replayed transaction alone would look older and older).
      const r = (await this.replica!.query<{ lag: number | null }>(
        `SELECT CASE WHEN NOT pg_is_in_recovery() OR pg_last_wal_receive_lsn() = pg_last_wal_replay_lsn() THEN 0
                     ELSE EXTRACT(EPOCH FROM now() - pg_last_xact_replay_timestamp())::float8 END AS lag`)).rows[0]!;
      const lag = r.lag ?? 0;
      this.metrics?.gauge('thyron_read_replica_lag_seconds', 'Replay lag of the read replica as last read by the API').set(lag);
      this.lagOk = lag <= this.settings.maxLagSeconds;
    } catch (err) {
      if (!isConnectionFailure(err)) throw err;
      this.markDown(err);
      this.lagOk = false;
    }
    return this.lagOk;
  }

  private count(target: 'replica' | 'primary' | 'primary_fallback') {
    this.metrics?.counter('thyron_read_queries_total', 'Read-only dashboard and analytics transactions, by where they ran', { target }).inc();
  }

  async onModuleDestroy() {
    await this.replica?.end().catch(() => undefined);
  }
}
