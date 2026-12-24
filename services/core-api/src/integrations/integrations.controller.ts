import { randomUUID } from 'node:crypto';
import { Body, Controller, Get, Inject, Param, Patch, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { CREDENTIAL_VAULT, type CredentialVault } from '../accounts/vault';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService } from '../db/db.service';
import { envelope } from '../http/envelope';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { ctxOf, one, uuidParam } from './common';
import { checkUrlShape, OutboundRefused } from './outbound';
import { issueSecret } from './secrets';
import { newWebhookSecret } from './webhooks';
import { WORKPLACE_CONNECTORS, type WorkplaceRegistry } from './workplace';

export const API_SCOPES = ['alerts:read', 'incidents:read', 'cases:read', 'publications:read'] as const;
const reason = z.string().trim().min(5).max(500);
const eventType = z.string().regex(/^[a-z]+(\.[a-z_]+)+$/).max(100).refine((t) => !/^(global|national|partner)\./.test(t), 'a customer subscribes to its own events');
const KeyCreate = z.strictObject({ workspace_id: z.guid(), name: z.string().trim().min(2).max(100), scopes: z.array(z.enum(API_SCOPES)).min(1).max(4),
  rate_limit_per_minute: z.number().int().min(1).max(100000).optional(), expires_in_days: z.number().int().min(1).max(366).optional() });
const KeyRotate = z.strictObject({ grace_hours: z.number().int().min(0).max(168).default(24) });
const Reason = z.strictObject({ reason });
const EndpointCreate = z.strictObject({ workspace_id: z.guid().nullable(), url: z.string().max(2000), description: z.string().trim().min(1).max(200).optional(),
  event_types: z.array(eventType).min(1).max(50) });
const EndpointUpdate = z.strictObject({ url: z.string().max(2000).optional(), description: z.string().trim().min(1).max(200).optional(),
  event_types: z.array(eventType).min(1).max(50).optional(), status: z.enum(['active', 'paused', 'disabled']).optional(), reason: reason.optional() })
  .refine((b) => Object.keys(b).length > 0, 'names a change').refine((b) => b.status === undefined || b.status === 'active' || b.reason !== undefined, 'pausing gives a reason');
const SecretRotate = z.strictObject({ overlap_hours: z.number().int().min(0).max(168).default(24) });
const TRIGGERS = ['intelligence.alert.raised', 'incident.declared', 'incident.severity.changed', 'intelligence.threat_indicator.detected', 'publishing.job.failed',
  'content.approved', 'intelligence.authorisation.expiring'] as const;
const RuleCreate = z.strictObject({ workspace_id: z.guid(), name: z.string().trim().min(3).max(120), trigger_event: z.enum(TRIGGERS),
  conditions: z.partialRecord(z.enum(['severity', 'category', 'outcome', 'indicator_type', 'module_code', 'days_remaining', 'error_code']),
    z.union([z.string().max(100), z.number(), z.boolean()])).default({}),
  action: z.enum(['notify_role', 'post_to_channel', 'deliver_webhook']), action_params: z.record(z.string(), z.unknown()).default({}) });

const KEY = `k.id, k.workspace_id, k.name, k.key_prefix, k.scopes, k.rate_limit_per_minute, k.created_by, k.created_at, k.expires_at, k.last_used_at,
  k.rotated_from, k.revoked_at, k.revoked_by, k.revoke_reason, (k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now())) AS live`;
const ENDPOINT = `e.id, e.workspace_id, e.url, e.description, e.event_types, e.secret_version, e.previous_secret_expires_at, e.status, e.status_reason,
  e.failure_streak, e.created_by, e.created_at, e.updated_at`;
const RULE = `r.id, r.workspace_id, r.name, r.trigger_event, r.conditions, r.action, r.action_params, r.status, r.created_by, r.created_at, r.activated_by,
  r.activated_at, r.retired_by, r.retired_at, r.retire_reason, r.run_count, r.last_run_at`;
const ADMINS = ['client_admin', 'tenant_owner'];

function shape(url: string) {
  try { checkUrlShape(url); } catch (e) {
    if (e instanceof OutboundRefused) throw Problems.validation([{ field: '/url', message: e.message, code: `webhooks.${e.reason}` }]);
    throw e;
  }
}

/**
 * The customer's integrations (M21): workspace API keys for the public API
 * (review item 193; shown once, stored hashed, rotatable), signed outbound
 * webhooks (item 194) and governed automation (item 195), and the
 * workplace-suite connector entries (item 192). The tenant owner and the
 * workspace's administrator manage them; the database holds every rule.
 */
@Controller('api/v1/integrations')
export class IntegrationsController {
  constructor(private readonly db: DbService, @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
              @Inject(WORKPLACE_CONNECTORS) private readonly workplace: WorkplaceRegistry) {}

  // ---------------------------------------------------------------- API keys
  @Get('api-keys')
  @Roles(...ADMINS)
  async keys(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const on = (await c.query(`SELECT national.feature_switch($1, 'public_api') AS on`, [p.tenantId])).rows[0].on as boolean;
      return { public_api_switched_on: on, keys: (await c.query(`SELECT ${KEY} FROM organisation.api_keys k ORDER BY k.created_at DESC LIMIT 200`)).rows };
    }));
  }

  private async createKey(c: import('pg').PoolClient, p: Principal, b: { workspace_id: string; name: string; scopes: string[]; rate_limit_per_minute?: number | null;
    expires_at?: string | null; rotated_from?: string | null }) {
    const s = issueSecret('api_key');
    const id = (await c.query(`INSERT INTO organisation.api_keys (tenant_id, workspace_id, name, key_prefix, secret_sha256, scopes, rate_limit_per_minute, expires_at, rotated_from)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`, [p.tenantId, b.workspace_id, b.name, s.prefix, s.sha256, b.scopes, b.rate_limit_per_minute ?? null,
      b.expires_at ?? null, b.rotated_from ?? null])).rows[0].id as string;
    return { id, secret: s.secret };
  }

  @Post('api-keys')
  @Roles(...ADMINS)
  async addKey(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(KeyCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const expires = b.expires_in_days ? new Date(Date.now() + b.expires_in_days * 86_400_000).toISOString() : null;
      const { id, secret } = await this.createKey(c, p, { ...b, scopes: [...new Set(b.scopes)], expires_at: expires });
      await auditCustomer(c, req, p, { action: 'integrations.api_key.created', objectType: 'api_key', objectId: id, workspaceId: b.workspace_id,
        details: { scopes: b.scopes, rate_limit_per_minute: b.rate_limit_per_minute ?? null, expires_at: expires } });
      // The key is shown once, here; only its hash is stored.
      return { ...(await one(c, `SELECT ${KEY} FROM organisation.api_keys k WHERE k.id = $1`, id)), key: secret };
    }));
  }

  /** A new key with the same scopes; the old one keeps working for the grace period, then expires. */
  @Post('api-keys/:keyId/rotate')
  @Roles(...ADMINS)
  async rotateKey(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('keyId') id: string, @Body() body: unknown) {
    uuidParam('keyId', id);
    const b = parseBody(KeyRotate, body ?? {});
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const old = await one<{ workspace_id: string; name: string; scopes: string[]; rate_limit_per_minute: number | null; expires_at: Date | null }>(c,
        `SELECT k.workspace_id, k.name, k.scopes, k.rate_limit_per_minute, k.expires_at FROM organisation.api_keys k
          WHERE k.id = $1 AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now())`, id);
      const { id: nid, secret } = await this.createKey(c, p, { ...old, expires_at: old.expires_at ? new Date(old.expires_at).toISOString() : null, rotated_from: id });
      if (b.grace_hours === 0) await c.query(`UPDATE organisation.api_keys SET revoked_at = now(), revoke_reason = 'Rotated without grace period' WHERE id = $1`, [id]);
      else await c.query(`UPDATE organisation.api_keys SET expires_at = LEAST(COALESCE(expires_at, 'infinity'), now() + make_interval(hours => $2)) WHERE id = $1`, [id, b.grace_hours]);
      await auditCustomer(c, req, p, { action: 'integrations.api_key.rotated', objectType: 'api_key', objectId: nid, workspaceId: old.workspace_id,
        details: { rotated_from: id, grace_hours: b.grace_hours } });
      return { ...(await one(c, `SELECT ${KEY} FROM organisation.api_keys k WHERE k.id = $1`, nid)), key: secret };
    }));
  }

  @Post('api-keys/:keyId/revoke')
  @Roles(...ADMINS)
  async revokeKey(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('keyId') id: string, @Body() body: unknown) {
    uuidParam('keyId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const k = await one<{ workspace_id: string }>(c, 'UPDATE organisation.api_keys SET revoked_at = now(), revoke_reason = $2 WHERE id = $1 RETURNING workspace_id', id, b.reason);
      await auditCustomer(c, req, p, { action: 'integrations.api_key.revoked', objectType: 'api_key', objectId: id, workspaceId: k.workspace_id, details: { reason: b.reason } });
      return one(c, `SELECT ${KEY} FROM organisation.api_keys k WHERE k.id = $1`, id);
    }));
  }

  // ---------------------------------------------------------------- webhooks
  @Get('webhooks')
  @Roles(...ADMINS)
  async endpoints(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(`SELECT ${ENDPOINT},
      (SELECT count(*)::int FROM events.webhook_deliveries d WHERE d.endpoint_id = e.id AND d.status = 'pending') AS pending
      FROM events.webhook_endpoints e ORDER BY e.created_at DESC LIMIT 100`)).rows));
  }

  @Post('webhooks')
  @Roles(...ADMINS)
  async addEndpoint(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(EndpointCreate, body);
    shape(b.url);
    const secret = newWebhookSecret();
    const ref = await this.vault.put(`tenants/${p.tenantId}/webhooks/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, { secret }, { tenantId: p.tenantId });
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO events.webhook_endpoints (tenant_id, workspace_id, url, description, event_types, secret_ref)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [p.tenantId, b.workspace_id, b.url, b.description ?? null, [...new Set(b.event_types)], ref])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'integrations.webhook.created', objectType: 'webhook_endpoint', objectId: id, workspaceId: b.workspace_id,
        details: { host: new URL(b.url).host, event_types: b.event_types } });
      // The signing secret is shown once, here; the database holds only its vault reference.
      return { ...(await one(c, `SELECT ${ENDPOINT} FROM events.webhook_endpoints e WHERE e.id = $1`, id)), signing_secret: secret };
    }));
  }

  @Patch('webhooks/:endpointId')
  @Roles(...ADMINS)
  async updateEndpoint(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('endpointId') id: string, @Body() body: unknown) {
    uuidParam('endpointId', id);
    const b = parseBody(EndpointUpdate, body);
    if (b.url) shape(b.url);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const e = await one<{ workspace_id: string | null }>(c, `UPDATE events.webhook_endpoints SET url = COALESCE($2, url), description = COALESCE($3, description),
        event_types = COALESCE($4, event_types), status = COALESCE($5, status),
        status_reason = CASE WHEN COALESCE($5, status) = 'active' THEN NULL ELSE COALESCE($6, status_reason) END WHERE id = $1 RETURNING workspace_id`,
        id, b.url ?? null, b.description ?? null, b.event_types ?? null, b.status ?? null, b.reason ?? null);
      await auditCustomer(c, req, p, { action: 'integrations.webhook.updated', objectType: 'webhook_endpoint', objectId: id, workspaceId: e.workspace_id,
        details: { ...b, url: b.url ? new URL(b.url).host : undefined } });
      return one(c, `SELECT ${ENDPOINT} FROM events.webhook_endpoints e WHERE e.id = $1`, id);
    }));
  }

  /** A new signing secret, shown once; the previous one keeps signing for the overlap so receivers can switch. */
  @Post('webhooks/:endpointId/rotate-secret')
  @Roles(...ADMINS)
  async rotateSecret(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('endpointId') id: string, @Body() body: unknown) {
    uuidParam('endpointId', id);
    const b = parseBody(SecretRotate, body ?? {});
    const secret = newWebhookSecret();
    const ref = await this.vault.put(`tenants/${p.tenantId}/webhooks/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`, { secret }, { tenantId: p.tenantId });
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const e = await one<{ workspace_id: string | null }>(c, `UPDATE events.webhook_endpoints SET
          previous_secret_ref = CASE WHEN $3 > 0 THEN secret_ref END, previous_secret_expires_at = CASE WHEN $3 > 0 THEN now() + make_interval(hours => $3) END,
          secret_ref = $2 WHERE id = $1 RETURNING workspace_id`, id, ref, b.overlap_hours);
      await auditCustomer(c, req, p, { action: 'integrations.webhook.secret_rotated', objectType: 'webhook_endpoint', objectId: id, workspaceId: e.workspace_id,
        details: { overlap_hours: b.overlap_hours } });
      return { ...(await one(c, `SELECT ${ENDPOINT} FROM events.webhook_endpoints e WHERE e.id = $1`, id)), signing_secret: secret };
    }));
  }

  /** Queues a signed test delivery (an `integrations.webhook.test` event of this endpoint only). */
  @Post('webhooks/:endpointId/test')
  @Roles(...ADMINS)
  async testEndpoint(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('endpointId') id: string) {
    uuidParam('endpointId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const e = await one<{ workspace_id: string | null }>(c, `SELECT workspace_id FROM events.webhook_endpoints WHERE id = $1 AND status = 'active'`, id);
      // The app may write events but not read the outbox back: the id is chosen here.
      const ev = { id: randomUUID() };
      await c.query(`INSERT INTO events.outbox (id, tenant_id, workspace_id, event_type, aggregate_type, aggregate_id, actor_type, actor_id, payload)
        VALUES ($1, $2, $3, 'integrations.webhook.test', 'webhook_endpoint', $4, 'user', $5, $6::jsonb)`,
        [ev.id, p.tenantId, e.workspace_id, id, p.userId, JSON.stringify({ endpoint_id: id, test: true })]);
      const d = (await c.query(`INSERT INTO events.webhook_deliveries (tenant_id, endpoint_id, event_id, event_type, origin) VALUES ($1, $2, $3, 'integrations.webhook.test', 'test')
        RETURNING id, status, created_at`, [p.tenantId, id, ev.id])).rows[0];
      await auditCustomer(c, req, p, { action: 'integrations.webhook.tested', objectType: 'webhook_endpoint', objectId: id, workspaceId: e.workspace_id });
      return d;
    }));
  }

  @Get('webhooks/:endpointId/deliveries')
  @Roles(...ADMINS)
  async deliveries(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('endpointId') id: string) {
    uuidParam('endpointId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await one(c, 'SELECT id FROM events.webhook_endpoints WHERE id = $1', id),
      await c.query(`SELECT d.id, d.event_id, d.event_type, d.origin, d.status, d.attempts,
      d.next_attempt_at, d.last_status_code, d.last_error, d.created_at, d.delivered_at,
      COALESCE((SELECT jsonb_agg(jsonb_build_object('attempt', a.attempt_no, 'at', a.attempted_at, 'status_code', a.status_code, 'duration_ms', a.duration_ms,
        'outcome', a.outcome, 'error', a.error) ORDER BY a.id) FROM events.webhook_attempts a WHERE a.delivery_id = d.id), '[]') AS attempts_log
      FROM events.webhook_deliveries d WHERE d.endpoint_id = $1 ORDER BY d.created_at DESC LIMIT 100`, [id])).rows));
  }

  // ---------------------------------------------------------------- governed automation
  @Get('automation-rules')
  @Roles(...ADMINS, 'compliance_officer', 'auditor')
  async rules(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(`SELECT ${RULE} FROM organisation.automation_rules r
      ORDER BY r.created_at DESC LIMIT 200`)).rows));
  }

  @Post('automation-rules')
  @Roles(...ADMINS)
  async addRule(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(RuleCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO organisation.automation_rules (tenant_id, workspace_id, name, trigger_event, conditions, action, action_params)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [p.tenantId, b.workspace_id, b.name, b.trigger_event, b.conditions, b.action, b.action_params])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'integrations.automation.drafted', objectType: 'automation_rule', objectId: id, workspaceId: b.workspace_id,
        details: { trigger_event: b.trigger_event, action: b.action } });
      return one(c, `SELECT ${RULE} FROM organisation.automation_rules r WHERE r.id = $1`, id);
    }));
  }

  /** Activation by a second administrator (the database refuses the drafter). */
  @Post('automation-rules/:ruleId/activate')
  @Roles(...ADMINS)
  async activate(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('ruleId') id: string) {
    uuidParam('ruleId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = await one<{ workspace_id: string }>(c, `UPDATE organisation.automation_rules SET status = 'active' WHERE id = $1 RETURNING workspace_id`, id);
      await auditCustomer(c, req, p, { action: 'integrations.automation.activated', objectType: 'automation_rule', objectId: id, workspaceId: r.workspace_id });
      return one(c, `SELECT ${RULE} FROM organisation.automation_rules r WHERE r.id = $1`, id);
    }));
  }

  @Post('automation-rules/:ruleId/retire')
  @Roles(...ADMINS)
  async retire(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('ruleId') id: string, @Body() body: unknown) {
    uuidParam('ruleId', id);
    const b = parseBody(Reason, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = await one<{ workspace_id: string }>(c, `UPDATE organisation.automation_rules SET status = 'retired', retire_reason = $2 WHERE id = $1 RETURNING workspace_id`, id, b.reason);
      await auditCustomer(c, req, p, { action: 'integrations.automation.retired', objectType: 'automation_rule', objectId: id, workspaceId: r.workspace_id, details: b });
      return one(c, `SELECT ${RULE} FROM organisation.automation_rules r WHERE r.id = $1`, id);
    }));
  }

  @Get('automation-rules/:ruleId/runs')
  @Roles(...ADMINS, 'compliance_officer', 'auditor')
  async runs(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('ruleId') id: string) {
    uuidParam('ruleId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await one(c, 'SELECT id FROM organisation.automation_rules WHERE id = $1', id),
      await c.query(`SELECT u.id, u.rule_id, u.event_id, u.outcome, u.detail, u.ran_at
      FROM organisation.automation_runs u WHERE u.rule_id = $1 ORDER BY u.ran_at DESC LIMIT 200`, [id])).rows));
  }

  // ---------------------------------------------------------------- workplace suites (registry entries only)
  @Get('workplace-connectors')
  @Roles(...ADMINS)
  workplaceConnectors(@Req() req: Request) {
    return envelope(req, this.workplace.entries());
  }
}
