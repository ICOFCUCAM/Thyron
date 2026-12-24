import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentStaff, Staff } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { StaffDbService } from '../db/staff-db.service';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditStaff } from './staff-actions';

const reason = z.string().trim().min(5).max(500);
const semver = z.string().regex(/^[0-9]+\.[0-9]+\.[0-9]+$/, 'must be MAJOR.MINOR.PATCH');
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'must be YYYY-MM-DD');
const json = z.record(z.string(), z.unknown());

const CountryCreate = z.strictObject({ iso_code: z.string().regex(/^[A-Z]{2}$/, 'must be two capital letters (ISO 3166-1 alpha-2)'), name: z.string().trim().min(2).max(120) });
const CountryUpdate = z.strictObject({ name: z.string().trim().min(2).max(120).optional(), status: z.enum(['pending', 'supported', 'suspended', 'withdrawn']).optional(), reason });
const ModuleUpdate = z.strictObject({ name: z.string().trim().min(2).max(120).optional(), version: semver.optional(), status: z.enum(['available', 'preview', 'deprecated', 'withdrawn']).optional(), reason });
const PlatformCreate = z.strictObject({ code: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), name: z.string().trim().min(2).max(120), capabilities: json.default({}), condition: z.string().trim().min(2).max(200), status: z.enum(['available', 'pending_approval', 'suspended']).default('pending_approval') });
const PlatformUpdate = z.strictObject({ name: z.string().trim().min(2).max(120).optional(), capabilities: json.optional(), condition: z.string().trim().min(2).max(200).optional(), status: z.enum(['available', 'pending_approval', 'suspended']).optional(), reason });
const VersionCreate = z.strictObject({ version: semver, channel: z.enum(['stable', 'lts', 'preview']).default('stable'), end_of_support: date.nullable().optional(), notes: z.string().max(4000).nullable().optional() });
const VersionUpdate = z.strictObject({ end_of_support: date.nullable().optional(), notes: z.string().max(4000).nullable().optional(), reason });
const DeploymentCreate = z.strictObject({ code: z.string().regex(/^[a-z0-9][a-z0-9-]{2,62}$/), deployment_mode: z.enum(['shared_cloud', 'dedicated_cloud', 'private', 'hybrid']), region: z.string().trim().min(2).max(64), product_version_id: z.uuid().nullable().optional() });
const DeploymentUpdate = z.strictObject({ status: z.enum(['planned', 'active', 'maintenance', 'retired']).optional(), product_version_id: z.uuid().nullable().optional(), region: z.string().trim().min(2).max(64).optional(), reason });
const Heartbeat = z.strictObject({ product_version: semver, status: z.enum(['healthy', 'degraded', 'down']), metrics: z.record(z.string(), z.number()).default({}) });
const AddonSwitch = z.strictObject({ enabled: z.boolean(), reason });
const RateLimitCreate = z.strictObject({ scope: z.enum(['per_account', 'per_application', 'per_user']), operation: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/),
  window_seconds: z.number().int().min(1).max(2678400), max_requests: z.number().int().min(1), source: z.string().trim().min(5).max(500) });
const AiSwitch = z.strictObject({ status: z.enum(['active', 'disabled']), reason });
const RateLimitUpdate = z.strictObject({ window_seconds: z.number().int().min(1).max(2678400).optional(), max_requests: z.number().int().min(1).optional(),
  source: z.string().trim().min(5).max(500).optional(), reason });

function uuidParam(name: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field: name, message: 'must be a UUID' }]);
  return v;
}

/** UPDATE of the columns a patch names, from an allowlist. Returns the row or throws 404. */
async function patchRow(c: PoolClient, table: string, id: string, patch: Record<string, unknown>, allowed: string[], returning: string) {
  const cols = allowed.filter((k) => patch[k] !== undefined);
  if (cols.length === 0) throw Problems.validation([{ field: '/', message: 'name at least one field to change' }]);
  const sets = cols.map((k, i) => `${k} = $${i + 2}`).join(', ');
  const r = await c.query(`UPDATE ${table} SET ${sets} WHERE id = $1 RETURNING ${returning}`, [id, ...cols.map((k) => patch[k])]);
  if (r.rowCount === 0) throw Problems.notFound();
  return r.rows[0];
}

const COUNTRY = 'id, iso_code, name, status, created_at';
const MODULE = `id, code, name, category, requires_legal_authorisation, version, status, barred_tenant_types,
  COALESCE(restricted_to_tenant_types, '{}') AS restricted_to_tenant_types, requires_platform_approval, billing_class`;
const PLATFORM = 'id, code, name, capabilities, condition, status';
const RATE_LIMIT = 'id, platform_id, scope, operation, window_seconds, max_requests, source, updated_at';
const VERSION = `id, version, channel, released_at, to_char(end_of_support, 'YYYY-MM-DD') AS end_of_support, notes`;
const DEPLOYMENT = 'id, code, deployment_mode, region, product_version_id, status, created_at';
const APPROVAL = 'id, tenant_id, module_code, approved_by, reason, approved_at, revoked_by, revoked_at, revoke_reason';

/**
 * The global control plane's administration (specification 02 section 1.1),
 * for THYRON staff only. Every change is audited in the platform chain and,
 * where other services react, announced through the outbox. The database
 * (migration 0013) enforces the lifecycle rules and keeps staff away from
 * customer content.
 */
@Controller('api/v1/global')
export class GlobalAdminController {
  constructor(private readonly db: StaffDbService) {}

  // ------------------------------------------------------------ countries
  @Post('countries')
  @Staff('platform_super_admin')
  async registerCountry(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(CountryCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const r = (await c.query(`INSERT INTO global.countries (iso_code, name) VALUES ($1, $2) RETURNING ${COUNTRY}`, [b.iso_code, b.name])).rows[0];
      await auditStaff(c, req, s, { action: 'global.country.registered', objectType: 'country', objectId: r.id,
        event: { type: 'global.country.registered', aggregateId: r.id, payload: { country_id: r.id, iso_code: r.iso_code, name: r.name, status: r.status } } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/countries/${row.id}`);
    return envelope(req, row);
  }

  @Patch('countries/:id')
  @Staff('platform_super_admin')
  async updateCountry(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('id') id: string, @Body() body: unknown) {
    uuidParam('countryId', id);
    const b = parseBody(CountryUpdate, body);
    const row = await this.db.tx(s, async (c) => {
      const before = (await c.query('SELECT status FROM global.countries WHERE id = $1', [id])).rows[0];
      if (!before) throw Problems.notFound();
      const r = await patchRow(c, 'global.countries', id, b, ['name', 'status'], COUNTRY);
      const changed = b.status !== undefined && b.status !== before.status;
      await auditStaff(c, req, s, { action: 'global.country.updated', objectType: 'country', objectId: id, details: { reason: b.reason, from: before.status, to: r.status },
        event: changed ? { type: 'global.country.status_changed', aggregateId: id, payload: { country_id: id, iso_code: r.iso_code, from: before.status, to: r.status, reason: b.reason } } : undefined });
      return r;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ AI kill switches (M6)
  /** Disables (or re-enables) an agent for every customer; running tasks stop at their next step. Its tools are never changed here. */
  @Patch('ai-agents/:code')
  @Staff('platform_super_admin')
  async switchAgent(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('code') code: string, @Body() body: unknown) {
    return envelope(req, await this.aiSwitch(req, s, 'global.ai_agents', 'ai_agent', code, parseBody(AiSwitch, body)));
  }

  @Patch('ai-task-types/:code')
  @Staff('platform_super_admin')
  async switchTaskType(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('code') code: string, @Body() body: unknown) {
    return envelope(req, await this.aiSwitch(req, s, 'global.ai_task_types', 'ai_task_type', code, parseBody(AiSwitch, body)));
  }

  private async aiSwitch(req: Request, s: StaffPrincipal, table: string, kind: string, code: string, b: z.infer<typeof AiSwitch>) {
    if (!/^[a-z][a-z_]{1,40}$/.test(code)) throw Problems.validation([{ field: 'code', message: 'is not a code' }]);
    return this.db.tx(s, async (c) => {
      const before = (await c.query(`SELECT status FROM ${table} WHERE code = $1`, [code])).rows[0];
      if (!before) throw Problems.notFound();
      // M21: the reason and time are kept on the switch, and customers see them (ai.kill_switch_status, GET /ai/status).
      const r = (await c.query(`UPDATE ${table} SET status = $2, status_reason = $3, status_changed_at = now() WHERE code = $1 RETURNING code, name, status`,
        [code, b.status, b.reason])).rows[0];
      await auditStaff(c, req, s, { action: `global.${kind}.${b.status === 'active' ? 'enabled' : 'disabled'}`, objectType: kind, objectId: null,
        details: { code, reason: b.reason, from: before.status, to: b.status } });
      return r;
    });
  }

  // ------------------------------------------------------------ modules
  @Patch('modules/:id')
  @Staff('platform_super_admin')
  async updateModule(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('id') id: string, @Body() body: unknown) {
    uuidParam('moduleId', id);
    const b = parseBody(ModuleUpdate, body);
    const row = await this.db.tx(s, async (c) => {
      const r = await patchRow(c, 'global.service_modules', id, b, ['name', 'version', 'status'], MODULE);
      await auditStaff(c, req, s, { action: 'global.module.updated', objectType: 'service_module', objectId: id, details: { reason: b.reason, changes: { ...b, reason: undefined } },
        event: { type: 'global.module.updated', aggregateId: id, payload: { module_code: r.code, version: r.version, status: r.status } } });
      return r;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ connectors
  @Post('platforms')
  @Staff('platform_super_admin')
  async registerPlatform(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(PlatformCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const r = (await c.query(`INSERT INTO global.platforms (code, name, capabilities, condition, status) VALUES ($1, $2, $3::jsonb, $4, $5) RETURNING ${PLATFORM}`,
        [b.code, b.name, JSON.stringify(b.capabilities), b.condition, b.status])).rows[0];
      await auditStaff(c, req, s, { action: 'global.platform.registered', objectType: 'platform', objectId: r.id,
        event: { type: 'global.platform.registered', aggregateId: r.id, payload: { platform_id: r.id, code: r.code, status: r.status } } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/platforms/${row.id}`);
    return envelope(req, row);
  }

  @Patch('platforms/:id')
  @Staff('platform_super_admin')
  async updatePlatform(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('id') id: string, @Body() body: unknown) {
    uuidParam('platformId', id);
    const b = parseBody(PlatformUpdate, body);
    const patch = { ...b, capabilities: b.capabilities === undefined ? undefined : JSON.stringify(b.capabilities) };
    const row = await this.db.tx(s, async (c) => {
      const r = await patchRow(c, 'global.platforms', id, patch, ['name', 'capabilities', 'condition', 'status'], PLATFORM);
      await auditStaff(c, req, s, { action: 'global.platform.updated', objectType: 'platform', objectId: id, details: { reason: b.reason },
        event: { type: 'global.platform.updated', aggregateId: id, payload: { platform_id: id, code: r.code, status: r.status } } });
      return r;
    });
    return envelope(req, row);
  }

  /** The rate-limit registry (M5): a platform's published limits, which connectors and the publishing engine respect. */
  @Post('platforms/:id/rate-limits')
  @Staff('platform_super_admin')
  async addRateLimit(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Param('id') id: string, @Body() body: unknown) {
    uuidParam('platformId', id);
    const b = parseBody(RateLimitCreate, body);
    const row = await this.db.tx(s, async (c) => {
      if ((await c.query('SELECT 1 FROM global.platforms WHERE id = $1', [id])).rowCount === 0) throw Problems.notFound();
      const r = (await c.query(`INSERT INTO global.platform_rate_limits (platform_id, scope, operation, window_seconds, max_requests, source, updated_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${RATE_LIMIT}`, [id, b.scope, b.operation, b.window_seconds, b.max_requests, b.source, s.operatorId])).rows[0];
      await auditStaff(c, req, s, { action: 'global.rate_limit.recorded', objectType: 'platform_rate_limit', objectId: r.id,
        event: { type: 'global.rate_limit.changed', aggregateId: r.id, payload: { platform_id: id, scope: r.scope, operation: r.operation, window_seconds: r.window_seconds, max_requests: r.max_requests } } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/rate-limits/${row.id}`);
    return envelope(req, row);
  }

  @Patch('rate-limits/:id')
  @Staff('platform_super_admin')
  async updateRateLimit(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('id') id: string, @Body() body: unknown) {
    uuidParam('rateLimitId', id);
    const b = parseBody(RateLimitUpdate, body);
    const row = await this.db.tx(s, async (c) => {
      const r = await patchRow(c, 'global.platform_rate_limits', id, { ...b, updated_by: s.operatorId }, ['window_seconds', 'max_requests', 'source', 'updated_by'], RATE_LIMIT);
      await auditStaff(c, req, s, { action: 'global.rate_limit.updated', objectType: 'platform_rate_limit', objectId: id, details: { reason: b.reason },
        event: { type: 'global.rate_limit.changed', aggregateId: id, payload: { platform_id: r.platform_id, scope: r.scope, operation: r.operation, window_seconds: r.window_seconds, max_requests: r.max_requests } } });
      return r;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ versions
  @Post('versions')
  @Staff('platform_super_admin')
  async addVersion(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(VersionCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const r = (await c.query(`INSERT INTO global.product_versions (version, channel, end_of_support, notes) VALUES ($1, $2, $3, $4) RETURNING ${VERSION}`,
        [b.version, b.channel, b.end_of_support ?? null, b.notes ?? null])).rows[0];
      await auditStaff(c, req, s, { action: 'global.version.added', objectType: 'product_version', objectId: r.id });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/versions/${row.id}`);
    return envelope(req, row);
  }

  @Post('versions/:id/release')
  @Staff('platform_super_admin')
  @HttpCode(200)
  async releaseVersion(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('id') id: string) {
    uuidParam('versionId', id);
    const row = await this.db.tx(s, async (c) => {
      const r = (await c.query(`UPDATE global.product_versions SET released_at = now() WHERE id = $1 AND released_at IS NULL RETURNING ${VERSION}`, [id])).rows[0];
      if (!r) {
        const exists = (await c.query('SELECT 1 FROM global.product_versions WHERE id = $1', [id])).rowCount;
        throw exists ? new ApiProblem(409, 'global.version_already_released', 'This version is already released') : Problems.notFound();
      }
      await auditStaff(c, req, s, { action: 'global.version.released', objectType: 'product_version', objectId: id,
        event: { type: 'global.version.released', aggregateId: id, payload: { version_id: id, version: r.version, channel: r.channel, released_at: r.released_at } } });
      return r;
    });
    return envelope(req, row);
  }

  @Patch('versions/:id')
  @Staff('platform_super_admin')
  async updateVersion(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('id') id: string, @Body() body: unknown) {
    uuidParam('versionId', id);
    const b = parseBody(VersionUpdate, body);
    const row = await this.db.tx(s, async (c) => {
      const r = await patchRow(c, 'global.product_versions', id, b, ['end_of_support', 'notes'], VERSION);
      await auditStaff(c, req, s, { action: 'global.version.updated', objectType: 'product_version', objectId: id, details: { reason: b.reason } });
      return r;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ deployments
  @Get('deployments')
  @Staff('platform_super_admin', 'platform_operator')
  async listDeployments(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.tx(s, async (c) => (await c.query(
      `SELECT ${DEPLOYMENT} FROM global.deployments WHERE ($1::uuid IS NULL OR id > $1::uuid) ORDER BY id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('deployments')
  @Staff('platform_super_admin')
  async registerDeployment(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(DeploymentCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const r = (await c.query(`INSERT INTO global.deployments (code, deployment_mode, region, product_version_id) VALUES ($1, $2, $3, $4) RETURNING ${DEPLOYMENT}`,
        [b.code, b.deployment_mode, b.region, b.product_version_id ?? null])).rows[0];
      await auditStaff(c, req, s, { action: 'global.deployment.registered', objectType: 'deployment', objectId: r.id,
        event: { type: 'global.deployment.registered', aggregateId: r.id, payload: { deployment_id: r.id, code: r.code, deployment_mode: r.deployment_mode, region: r.region } } });
      return r;
    });
    res.status(201).setHeader('Location', `/api/v1/global/deployments/${row.id}`);
    return envelope(req, row);
  }

  @Patch('deployments/:id')
  @Staff('platform_super_admin', 'platform_operator')
  async updateDeployment(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('id') id: string, @Body() body: unknown) {
    uuidParam('deploymentId', id);
    const b = parseBody(DeploymentUpdate, body);
    // Operators may move a deployment into and out of maintenance; anything else is for super administrators.
    if (s.role === 'platform_operator' && (b.product_version_id !== undefined || b.region !== undefined || (b.status !== undefined && !['active', 'maintenance'].includes(b.status)))) {
      throw Problems.roleRequired();
    }
    const row = await this.db.tx(s, async (c) => {
      const before = (await c.query('SELECT status FROM global.deployments WHERE id = $1', [id])).rows[0];
      if (!before) throw Problems.notFound();
      const r = await patchRow(c, 'global.deployments', id, b, ['status', 'product_version_id', 'region'], DEPLOYMENT);
      const changed = b.status !== undefined && b.status !== before.status;
      await auditStaff(c, req, s, { action: 'global.deployment.updated', objectType: 'deployment', objectId: id, details: { reason: b.reason, from: before.status, to: r.status },
        event: changed ? { type: 'global.deployment.status_changed', aggregateId: id, payload: { deployment_id: id, code: r.code, from: before.status, to: r.status, reason: b.reason } } : undefined });
      return r;
    });
    return envelope(req, row);
  }

  // ------------------------------------------------------------ monitoring
  @Post('deployments/:id/heartbeats')
  @Staff('deployment_reporter')
  @HttpCode(202)
  async heartbeat(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('id') id: string, @Body() body: unknown) {
    uuidParam('deploymentId', id);
    const b = parseBody(Heartbeat, body);
    await this.db.tx(s, (c) => c.query(
      `INSERT INTO global.deployment_heartbeats (deployment_id, reported_by, product_version, status, metrics) VALUES ($1, $2, $3, $4, $5::jsonb)`,
      [id, s.operatorId, b.product_version, b.status, JSON.stringify(b.metrics)]));
    return envelope(req, { accepted: true });
  }

  @Get('monitoring/deployments')
  @Staff('platform_super_admin', 'platform_operator')
  async health(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    const rows = await this.db.tx(s, async (c) => (await c.query(
      `SELECT deployment_id, code, deployment_mode, region, deployment_status, registered_version, reported_version, reported_at,
              health, version_drift, metrics, active_environments::int AS active_environments
         FROM global.deployment_health ORDER BY code`)).rows);
    const summary = rows.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.health]: (acc[r.health] ?? 0) + 1 }), {});
    return envelope(req, { summary, deployments: rows });
  }

  // ------------------------------------------------------------ the add-on switch (D-14)
  // The customer list is in TenantsController (GET /global/tenants, M4).
  @Get('tenants/:tenantId/addons')
  @Staff('platform_super_admin')
  async addons(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('tenantId') tenantId: string, @Query() q: Record<string, unknown>) {
    uuidParam('tenantId', tenantId);
    const { limit, after } = parsePage(q);
    const rows = await this.db.tx(s, async (c) => (await c.query(
      `SELECT ${APPROVAL} FROM commercial.platform_addon_approvals
        WHERE tenant_id = $1 AND ($2::uuid IS NULL OR id > $2::uuid) ORDER BY id LIMIT $3`, [tenantId, after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** The tick box in THYRON's admin section: before deployment or during it, on and off. */
  @Put('tenants/:tenantId/addons/own_mention_monitoring')
  @Staff('platform_super_admin')
  async switchOwnMention(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('tenantId') tenantId: string, @Body() body: unknown) {
    uuidParam('tenantId', tenantId);
    const b = parseBody(AddonSwitch, body);
    const by = `${s.displayName} (${s.operatorId})`;
    const row = await this.db.tx(s, async (c) => {
      const tenant = (await c.query('SELECT id FROM organisation.tenants WHERE id = $1', [tenantId])).rows[0];
      if (!tenant) throw Problems.notFound();
      const active = (await c.query(`SELECT ${APPROVAL} FROM commercial.platform_addon_approvals
        WHERE tenant_id = $1 AND module_code = 'own_mention_monitoring' AND revoked_at IS NULL FOR UPDATE`, [tenantId])).rows[0];
      let r = active;
      if (b.enabled && !active) {
        r = (await c.query(`INSERT INTO commercial.platform_addon_approvals (tenant_id, module_code, approved_by, reason)
          VALUES ($1, 'own_mention_monitoring', $2, $3) RETURNING ${APPROVAL}`, [tenantId, by, b.reason])).rows[0];
      } else if (!b.enabled && active) {
        r = (await c.query(`UPDATE commercial.platform_addon_approvals SET revoked_at = now(), revoked_by = $2, revoke_reason = $3
          WHERE id = $1 RETURNING ${APPROVAL}`, [active.id, by, b.reason])).rows[0];
      } else if (!b.enabled && !active) {
        throw new ApiProblem(409, 'global.addon_not_enabled', 'The add-on is already switched off for this customer');
      } else {
        return active;   // already on: idempotent
      }
      await auditStaff(c, req, s, { action: b.enabled ? 'global.addon.enabled' : 'global.addon.disabled', objectType: 'addon_approval', objectId: r.id,
        details: { tenant_id: tenantId, module_code: 'own_mention_monitoring', reason: b.reason },
        event: { type: 'global.addon.switched', aggregateId: r.id, payload: { tenant_id: tenantId, module_code: 'own_mention_monitoring', enabled: b.enabled } } });
      return r;
    });
    return envelope(req, row);
  }
}
