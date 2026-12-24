import type { PoolClient } from 'pg';
import type { Principal } from '../auth/principal';
import type { DbContext } from '../db/db.service';
import { isUuid } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';

/** The roles of the content studio (migration 0003): who writes, who reads. */
export const WRITERS = ['tenant_owner', 'client_admin', 'editorial_manager', 'content_creator'];
export const READERS = [...WRITERS, 'publishing_operator', 'auditor'];
/** The roles holding approval.decide. */
export const DECIDERS = ['editorial_manager'];
export const OPERATORS = ['publishing_operator'];

export const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });

export function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

export const IDEMPOTENCY_KEY = /^[A-Za-z0-9._:-]{8,128}$/;
export function idempotencyKey(h: string | undefined): string {
  if (!h || !IDEMPOTENCY_KEY.test(h)) throw Problems.validation([{ field: 'Idempotency-Key', message: 'is required: 8 to 128 letters, digits or . _ : -' }]);
  return h;
}

/** The item's workspace (RLS hides other tenants' items: not found). */
export async function assetWorkspace(c: PoolClient, id: string): Promise<{ workspace_id: string; status: string }> {
  const r = await c.query('SELECT workspace_id, status FROM content.assets WHERE id = $1', [id]);
  if (r.rowCount === 0) throw Problems.notFound();
  return r.rows[0];
}

/** The latest version of an item, or null. */
export async function latestVersion(c: PoolClient, assetId: string) {
  return (await c.query(`SELECT id, version_number, title, body, language, ai_generated, disclosure_label, document, content_sha256
    FROM content.versions WHERE asset_id = $1 ORDER BY version_number DESC LIMIT 1`, [assetId])).rows[0] ?? null;
}

/** A version of the item, or 404. */
export async function versionOfAsset(c: PoolClient, assetId: string, versionId: string) {
  const r = await c.query(`SELECT id, version_number, title, body, language, ai_generated, disclosure_label, document, content_sha256
    FROM content.versions WHERE id = $1 AND asset_id = $2`, [versionId, assetId]);
  if (r.rowCount === 0) throw Problems.validation([{ field: '/version_id', message: 'is not a version of this content item' }]);
  return r.rows[0];
}

/**
 * Step-up (RFC 9470) for decisions that bind the institution: an approval
 * or a withdrawal needs a recent sign-in (multi-factor where the deployment
 * requires it). The app answers the challenge by asking the person to sign
 * in again (prompt=login, acr_values), on a phone as on a desktop.
 */
export function requireRecentSignIn(p: Principal, maxAgeSeconds: number, requireMfa: boolean, nowMs = Date.now()) {
  if (maxAgeSeconds <= 0) return;
  const s = p.signIn;
  if (!s) throw Problems.mfaRequired(maxAgeSeconds);
  if (requireMfa && !s.mfa) throw Problems.mfaRequired(maxAgeSeconds);
  const now = Math.floor(nowMs / 1000);
  if (s.authTime === null || s.authTime > now + 60 || now - s.authTime > maxAgeSeconds) throw Problems.mfaRequired(maxAgeSeconds);
}

export const featureOff = (what: string, detail: string) => new ApiProblem(409, 'studio.feature_not_configured', `${what} is not configured here`, detail);
