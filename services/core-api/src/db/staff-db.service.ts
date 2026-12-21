import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';

export const STAFF_POOL = Symbol('STAFF_POOL');

/**
 * Database access for the global control plane. The pool's login is a
 * member of thyron_platform_admin only: it can change the global catalogue
 * and read the tenant list, and cannot read customer content or credentials
 * (migration 0013). It never sets a tenant context.
 */
@Injectable()
export class StaffDbService implements OnModuleDestroy {
  constructor(@Inject(STAFF_POOL) private readonly pool: Pool | null) {}

  get enabled() {
    return this.pool !== null;
  }

  async tx<T>(operatorId: string | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    if (!this.pool) throw new Error('the global control plane is not configured');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.actor_id', $1, true)`, [operatorId ?? '']);
      const out = await fn(client);
      await client.query('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy() {
    await this.pool?.end();
  }
}
