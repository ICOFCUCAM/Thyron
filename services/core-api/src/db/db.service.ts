import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { Pool, PoolClient } from 'pg';

export const PG_POOL = Symbol('PG_POOL');

/** The request's database context; the migrations' RLS policies read it. */
export interface DbContext {
  tenantId: string;
  workspaceId: string | null;
  actorId: string;
  /** 'tenant' lets tenant-scoped roles see every workspace in the tenant. */
  scope: 'tenant' | 'workspace';
}

/** Sets the request's context for the rest of the transaction (SET LOCAL semantics). */
export async function setContext(c: PoolClient, ctx: DbContext) {
  await c.query(
    `SELECT set_config('app.tenant_id', $1, true), set_config('app.workspace_id', $2, true),
            set_config('app.actor_id', $3, true), set_config('app.scope', $4, true)`,
    [ctx.tenantId, ctx.workspaceId ?? '', ctx.actorId, ctx.scope],
  );
}

@Injectable()
export class DbService implements OnModuleDestroy {
  constructor(@Inject(PG_POOL) private readonly pool: Pool) {}

  /**
   * Runs `fn` in a transaction with the tenant context set by SET LOCAL
   * (set_config(..., true)), so the context ends with the transaction and
   * can never leak to the next user of the pooled connection.
   */
  async withContext<T>(ctx: DbContext, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    return this.transaction(async (c) => {
      await setContext(c, ctx);
      return fn(c);
    });
  }

  /**
   * A transaction with no tenant context yet: for a step that learns the
   * tenant from a SECURITY DEFINER function (accepting an invitation), which
   * then calls setContext before writing anything else.
   */
  async transaction<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      // The database's rules for customer requests apply to thyron_app (migration 0015):
      // take it explicitly, whatever the login is called.
      await client.query('SET LOCAL ROLE thyron_app');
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

  /** A query with no tenant context: only functions granted for that purpose work. */
  query<R extends Record<string, unknown>>(text: string, values?: unknown[]) {
    return this.pool.query<R>(text, values);
  }

  async ping(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async onModuleDestroy() {
    await this.pool.end();
  }
}
