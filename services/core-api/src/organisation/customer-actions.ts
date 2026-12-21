import { createHash, randomBytes } from 'node:crypto';
import { recordAudit } from '@thyron/audit-sdk';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { Principal } from '../auth/principal';
import { emitEvent } from '../events/outbox';

/**
 * A customer change is recorded in the same transaction as the change: in
 * the tenant's own audit chain and, where other services react, as an
 * outbox event of the tenant.
 */
export async function auditCustomer(c: PoolClient, req: Request, p: Principal, a: {
  action: string; objectType: string; objectId: string | null; workspaceId?: string | null; details?: Record<string, unknown>;
  event?: { type: string; aggregateId: string; payload: Record<string, unknown> };
}) {
  await recordAudit(c, {
    tenantId: p.tenantId, workspaceId: a.workspaceId ?? null, actorType: 'user', actorId: p.userId, action: a.action,
    objectType: a.objectType, objectId: a.objectId, outcome: 'success', requestId: req.requestId ?? null, details: a.details ?? {},
  });
  if (a.event) {
    await emitEvent(c, {
      tenantId: p.tenantId, workspaceId: a.workspaceId ?? null, eventType: a.event.type, aggregateType: a.objectType,
      aggregateId: a.event.aggregateId, actorType: 'user', actorId: p.userId, payload: a.event.payload, correlationId: req.requestId ?? null,
    });
  }
}

/**
 * A one-time invitation token: 32 random bytes, base64url. Only its SHA-256
 * is stored (migration 0015); the token itself is returned once, to be
 * delivered to the invited person.
 */
export function newInvitationToken(): { token: string; sha256: string } {
  const token = randomBytes(32).toString('base64url');
  return { token, sha256: invitationTokenHash(token) };
}

export function invitationTokenHash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
