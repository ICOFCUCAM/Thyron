"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.INSERT_AUDIT_SQL = exports.AuditValidationError = void 0;
exports.validateAuditEvent = validateAuditEvent;
exports.recordAudit = recordAudit;
const ACTION = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_DETAILS_BYTES = 16 * 1024;
class AuditValidationError extends Error {
}
exports.AuditValidationError = AuditValidationError;
function validateAuditEvent(e) {
    if (!ACTION.test(e.action))
        throw new AuditValidationError(`invalid audit action: ${e.action}`);
    if (!/^[a-z][a-z0-9_]*$/.test(e.objectType))
        throw new AuditValidationError(`invalid object type: ${e.objectType}`);
    for (const [name, v] of [['tenantId', e.tenantId], ['workspaceId', e.workspaceId], ['actorId', e.actorId], ['objectId', e.objectId]]) {
        if (v != null && !UUID.test(v))
            throw new AuditValidationError(`${name} must be a UUID`);
    }
    if (e.details && Buffer.byteLength(JSON.stringify(e.details)) > MAX_DETAILS_BYTES) {
        throw new AuditValidationError('audit details exceed 16 KiB');
    }
}
exports.INSERT_AUDIT_SQL = `
INSERT INTO compliance.audit_events
  (tenant_id, workspace_id, actor_type, actor_id, action, object_type, object_id,
   outcome, reason, request_id, ip_address, details, chain_id, seq, prev_hash, row_hash)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::inet, $12::jsonb,
        '00000000-0000-0000-0000-000000000000', 0, '', '')`;
async function recordAudit(client, e) {
    validateAuditEvent(e);
    await client.query(exports.INSERT_AUDIT_SQL, [
        e.tenantId, e.workspaceId ?? null, e.actorType, e.actorId ?? null, e.action, e.objectType,
        e.objectId ?? null, e.outcome, e.reason ?? null, e.requestId ?? null, e.ipAddress ?? null,
        JSON.stringify(e.details ?? {}),
    ]);
}
//# sourceMappingURL=index.js.map