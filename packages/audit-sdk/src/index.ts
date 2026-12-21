/**
 * Audit SDK. Services record what happened through `recordAudit`, inside the
 * same transaction (and tenant context) as the change it describes, so an
 * action and its audit row commit or roll back together.
 *
 * The caller never supplies the chain position or hashes: the database
 * trigger compliance.chain_audit_event assigns chain_id, seq, prev_hash and
 * row_hash, and refuses rows for a tenant other than the session's. The
 * placeholders sent below satisfy NOT NULL and are overwritten.
 */
export type ActorType = 'user' | 'service' | 'ai_agent' | 'system';
export type Outcome = 'success' | 'denied' | 'failure';

export interface AuditEvent {
  tenantId: string | null;
  workspaceId?: string | null;
  actorType: ActorType;
  actorId?: string | null;
  /** Dotted action name, for example `identity.context.denied`. */
  action: string;
  objectType: string;
  objectId?: string | null;
  outcome: Outcome;
  reason?: string | null;
  requestId?: string | null;
  ipAddress?: string | null;
  details?: Record<string, unknown>;
}

/** Anything with a pg-style query method: a pool client inside a transaction. */
export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

const ACTION = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_DETAILS_BYTES = 16 * 1024;

export class AuditValidationError extends Error {}

export function validateAuditEvent(e: AuditEvent): void {
  if (!ACTION.test(e.action)) throw new AuditValidationError(`invalid audit action: ${e.action}`);
  if (!/^[a-z][a-z0-9_]*$/.test(e.objectType)) throw new AuditValidationError(`invalid object type: ${e.objectType}`);
  for (const [name, v] of [['tenantId', e.tenantId], ['workspaceId', e.workspaceId], ['actorId', e.actorId], ['objectId', e.objectId]] as const) {
    if (v != null && !UUID.test(v)) throw new AuditValidationError(`${name} must be a UUID`);
  }
  if (e.details && Buffer.byteLength(JSON.stringify(e.details)) > MAX_DETAILS_BYTES) {
    throw new AuditValidationError('audit details exceed 16 KiB');
  }
}

export const INSERT_AUDIT_SQL = `
INSERT INTO compliance.audit_events
  (tenant_id, workspace_id, actor_type, actor_id, action, object_type, object_id,
   outcome, reason, request_id, ip_address, details, chain_id, seq, prev_hash, row_hash)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::inet, $12::jsonb,
        '00000000-0000-0000-0000-000000000000', 0, '', '')`;

export async function recordAudit(client: Queryable, e: AuditEvent): Promise<void> {
  validateAuditEvent(e);
  await client.query(INSERT_AUDIT_SQL, [
    e.tenantId, e.workspaceId ?? null, e.actorType, e.actorId ?? null, e.action, e.objectType,
    e.objectId ?? null, e.outcome, e.reason ?? null, e.requestId ?? null, e.ipAddress ?? null,
    JSON.stringify(e.details ?? {}),
  ]);
}
