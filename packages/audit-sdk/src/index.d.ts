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
    query(text: string, values?: unknown[]): Promise<{
        rows: unknown[];
    }>;
}
export declare class AuditValidationError extends Error {
}
export declare function validateAuditEvent(e: AuditEvent): void;
export declare const INSERT_AUDIT_SQL = "\nINSERT INTO compliance.audit_events\n  (tenant_id, workspace_id, actor_type, actor_id, action, object_type, object_id,\n   outcome, reason, request_id, ip_address, details, chain_id, seq, prev_hash, row_hash)\nVALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::inet, $12::jsonb,\n        '00000000-0000-0000-0000-000000000000', 0, '', '')";
export declare function recordAudit(client: Queryable, e: AuditEvent): Promise<void>;
