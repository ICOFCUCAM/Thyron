import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { Principal } from '../auth/principal';
import type { DbContext } from '../db/db.service';
import { isUuid } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import type { Watermark } from './watermark';

export const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });

export function uuidParam(field: string, v: string): string {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

export async function one<R = Record<string, unknown>>(c: PoolClient, sql: string, ...args: unknown[]): Promise<R> {
  const r = (await c.query(sql, args)).rows[0];
  if (!r) throw Problems.notFound();
  return r as R;
}

export const featureOff = (code: string, detail: string) => new ApiProblem(403, code, 'Not switched on here', detail);

/** The public address the API is reached at, for the links it hands out (feeds, share links, SCIM base URL). */
export function publicBase(req: Request): string {
  const configured = process.env.PUBLIC_API_BASE_URL;
  if (configured) return configured.replace(/\/$/, '');
  return `${req.protocol}://${req.get('host') ?? 'localhost'}`;
}

export function personWatermark(p: Principal, guest = false): Watermark {
  return { recipientKind: guest ? 'guest' : 'person', recipientId: p.userId, recipientLabel: p.displayName || p.userId, at: new Date() };
}
