import type { PoolClient } from 'pg';

export interface OutboxEvent {
  eventType: string;
  aggregateType: string;
  aggregateId: string;
  actorType: 'user' | 'service' | 'ai_agent' | 'system';
  actorId: string | null;
  payload: Record<string, unknown>;
  correlationId?: string | null;
  tenantId?: string | null;
  workspaceId?: string | null;
}

/**
 * Transactional outbox (ADR-0021): the event row commits with the change it
 * announces; the relay delivers it later. Never call outside the transaction.
 */
export async function emitEvent(c: PoolClient, e: OutboxEvent): Promise<void> {
  await c.query(
    `INSERT INTO events.outbox (tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, correlation_id, actor_type, actor_id, payload)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)`,
    [e.tenantId ?? null, e.workspaceId ?? null, e.eventType, e.aggregateType, e.aggregateId, e.correlationId ?? null, e.actorType, e.actorId, JSON.stringify(e.payload)],
  );
}
