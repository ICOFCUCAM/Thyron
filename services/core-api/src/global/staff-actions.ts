import { recordAudit } from '@thyron/audit-sdk';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { StaffPrincipal } from '../auth/staff';
import { emitEvent } from '../events/outbox';

export interface StaffEvent { type: string; aggregateId: string; aggregateType?: string; payload: Record<string, unknown> }

/**
 * Every staff change is recorded twice, in the same transaction as the change:
 * in the platform audit chain (tenant_id NULL, hash-chained) and, where other
 * services must react, as an outbox event.
 */
export async function auditStaff(c: PoolClient, req: Request, s: StaffPrincipal, a: {
  action: string; objectType: string; objectId: string | null; details?: Record<string, unknown>;
  /** The staff member's stated reason, kept in the audit details. */
  reason?: string;
  event?: StaffEvent;
  /** Further events of the same change, after `event`. */
  events?: StaffEvent[];
}) {
  const actorType = s.kind === 'service' ? 'service' : 'user';
  await recordAudit(c, {
    tenantId: null, actorType, actorId: s.operatorId, action: a.action, objectType: a.objectType,
    objectId: a.objectId, outcome: 'success', requestId: req.requestId ?? null, details: a.reason === undefined ? (a.details ?? {}) : { ...a.details, reason: a.reason },
  });
  for (const ev of [a.event, ...(a.events ?? [])]) {
    if (!ev) continue;
    await emitEvent(c, {
      eventType: ev.type, aggregateType: ev.aggregateType ?? a.objectType, aggregateId: ev.aggregateId,
      actorType, actorId: s.operatorId, payload: ev.payload, correlationId: req.requestId ?? null,
    });
  }
}
