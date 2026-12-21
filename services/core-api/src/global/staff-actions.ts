import { recordAudit } from '@thyron/audit-sdk';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { StaffPrincipal } from '../auth/staff';
import { emitEvent } from '../events/outbox';

/**
 * Every staff change is recorded twice, in the same transaction as the change:
 * in the platform audit chain (tenant_id NULL, hash-chained) and, where other
 * services must react, as an outbox event.
 */
export async function auditStaff(c: PoolClient, req: Request, s: StaffPrincipal, a: {
  action: string; objectType: string; objectId: string | null; details?: Record<string, unknown>;
  event?: { type: string; aggregateId: string; payload: Record<string, unknown> };
}) {
  const actorType = s.kind === 'service' ? 'service' : 'user';
  await recordAudit(c, {
    tenantId: null, actorType, actorId: s.operatorId, action: a.action, objectType: a.objectType,
    objectId: a.objectId, outcome: 'success', requestId: req.requestId ?? null, details: a.details ?? {},
  });
  if (a.event) {
    await emitEvent(c, {
      eventType: a.event.type, aggregateType: a.objectType, aggregateId: a.event.aggregateId,
      actorType, actorId: s.operatorId, payload: a.event.payload, correlationId: req.requestId ?? null,
    });
  }
}
