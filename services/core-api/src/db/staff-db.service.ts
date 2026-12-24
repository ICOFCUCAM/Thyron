import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';
import type { StaffPrincipal } from '../auth/staff';

export const STAFF_POOL = Symbol('STAFF_POOL');

/** The database role a staff request runs as (migrations 0013 and 0014). */
export function staffDbRole(s: Pick<StaffPrincipal, 'role'> | null): 'thyron_platform_admin' | 'thyron_national_admin' | 'thyron_commercial_admin' {
  if (s?.role === 'national_admin') return 'thyron_national_admin';
  if (s?.role === 'commercial_admin') return 'thyron_commercial_admin';
  return 'thyron_platform_admin';
}

/**
 * Database access for the global control plane and the national
 * configuration engine. The pool's login is a NOINHERIT member of
 * thyron_platform_admin, thyron_national_admin and thyron_commercial_admin,
 * so it has no privileges of its own: every transaction takes one of them
 * with SET LOCAL ROLE (commercial administrators: contracts, licences and
 * module entitlements, migration 0015). A national administrator runs as thyron_national_admin with
 * app.environment_id set to its one environment, and row-level security
 * keeps it there. Neither role can read customer content or credentials.
 * No transaction sets a tenant context.
 */
@Injectable()
export class StaffDbService implements OnModuleDestroy {
  constructor(@Inject(STAFF_POOL) private readonly pool: Pool | null) {}

  get enabled() {
    return this.pool !== null;
  }

  /**
   * One transaction as `s` (null: resolving who is signing in). `reason` is
   * stored with the configuration version a national change creates.
   */
  async tx<T>(s: StaffPrincipal | null, fn: (c: PoolClient) => Promise<T>, reason?: string): Promise<T> {
    if (!this.pool) throw new Error('the global control plane is not configured');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL ROLE ${staffDbRole(s)}`);
      await client.query(
        `SELECT set_config('app.actor_id', $1, true), set_config('app.environment_id', $2, true), set_config('app.change_reason', $3, true)`,
        [s?.operatorId ?? '', s?.role === 'national_admin' ? s.environmentId ?? '' : '', reason ?? '']);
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

  /**
   * One read for the partner portal (M21): the narrow role
   * thyron_partner_portal, which can only resolve an engineer and read their
   * partner's overview (migration 0056). The login must be a member of it.
   */
  async partnerPortal<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    if (!this.pool) throw new Error('the global control plane is not configured');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN READ ONLY');
      await client.query('SET LOCAL ROLE thyron_partner_portal');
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

  /**
   * One write for the partner portal (M22): the academy's partner track,
   * through the same narrow role, whose only writes are its definer
   * functions (global.partner_academy_complete_lesson, _submit_quiz).
   */
  async partnerPortalWrite<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    if (!this.pool) throw new Error('the global control plane is not configured');
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE thyron_partner_portal');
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
