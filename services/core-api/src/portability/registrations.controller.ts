import { Body, Controller, Get, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { CurrentStaff, Staff } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { StaffDbService } from '../db/staff-db.service';
import { auditStaff } from '../global/staff-actions';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';

export const REGISTRATION_STATUSES = ['planned', 'provisioning', 'active', 'decommissioning', 'decommissioned', 'cancelled'] as const;
const location = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,62}$/, 'must be a region or location code');
const locations = z.array(location).min(1).max(20).refine((a) => new Set(a).size === a.length, 'lists each location once');
const aiLocations = z.array(location).max(20).refine((a) => new Set(a).size === a.length, 'lists each location once');
const cloudPlane = z.array(z.string().regex(/^[a-z][a-z0-9_]{1,63}$/, 'must be a data class code')).max(30);
const reason = z.string().trim().min(5).max(500);
const VENDOR_ACCESS = ['standing', 'just_in_time', 'none'] as const;

const RegistrationCreate = z.strictObject({
  licence_id: z.guid(), deployment_model: z.enum(['vendor_operated', 'customer_operated', 'hybrid']),
  technical_mode: z.enum(['shared_cloud', 'dedicated_cloud', 'private', 'hybrid']), global_deployment_id: z.guid().optional(),
  data_storage_locations: locations, processing_locations: locations, backup_locations: locations, access_locations: locations,
  ai_processing_locations: aiLocations.default([]), customer_managed_keys: z.boolean().default(false), vendor_access: z.enum(VENDOR_ACCESS).default('just_in_time'),
  cloud_plane_data: cloudPlane.default([]), transfer_mechanism: z.string().trim().min(5).max(500).optional(), reason: reason.optional(),
});
const CHANGEABLE = ['status', 'global_deployment_id', 'data_storage_locations', 'processing_locations', 'backup_locations', 'access_locations',
  'ai_processing_locations', 'customer_managed_keys', 'vendor_access', 'cloud_plane_data', 'transfer_mechanism'] as const;
const RegistrationUpdate = z.strictObject({
  status: z.enum(REGISTRATION_STATUSES).exclude(['planned']).optional(), global_deployment_id: z.guid().nullable().optional(),
  data_storage_locations: locations.optional(), processing_locations: locations.optional(), backup_locations: locations.optional(),
  access_locations: locations.optional(), ai_processing_locations: aiLocations.optional(), customer_managed_keys: z.boolean().optional(),
  vendor_access: z.enum(VENDOR_ACCESS).optional(), cloud_plane_data: cloudPlane.optional(), transfer_mechanism: z.string().trim().min(5).max(500).nullable().optional(),
  reason,
}).refine((b) => CHANGEABLE.some((k) => b[k] !== undefined), 'names at least one change');

export const REGISTRATION = `r.id, r.tenant_id, r.licence_id, r.deployment_model, r.technical_mode, r.global_deployment_id, r.status, r.data_storage_locations,
  r.processing_locations, r.backup_locations, r.access_locations, r.ai_processing_locations, r.customer_managed_keys, r.vendor_access, r.cloud_plane_data,
  r.transfer_mechanism, r.registered_by, r.registered_at, r.status_changed_at, r.activated_at, r.decommissioned_at, r.updated_at`;
export const REGISTRATION_CHANGE = `x.id::int AS id, x.registration_id, x.change_type, x.from_status, x.to_status, x.changed_fields, x.previous, x.reason, x.actor_id, x.occurred_at`;

function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}

/**
 * Deployment registrations (specification 10 §1–§2, §6; 22 §6–§7;
 * NFR-DRS-01..03; C-009): where a customer's deployment stores, processes,
 * backs up and is accessed from its data, and where AI runs, kept by THYRON
 * commercial administrators. The database checks every registration against
 * the customer's national configuration, licence and edition and the
 * platform deployment it runs on, writes the change log and never deletes
 * one (migration 0023). Every change gives its reason.
 */
@Controller('api/v1/global')
export class DeploymentRegistrationsController {
  constructor(private readonly db: StaffDbService) {}

  @Get('deployment-registrations')
  @Staff('commercial_admin')
  async list(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const tenant = q.tenant_id === undefined ? null : uuidParam('/tenant_id', String(q.tenant_id));
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !(REGISTRATION_STATUSES as readonly string[]).includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a registration status' }]);
    const { limit, after } = parsePage(q);
    const rows = await this.db.tx(s, async (c) => (await c.query(
      `SELECT ${REGISTRATION} FROM commercial.deployment_registrations r
        WHERE ($1::uuid IS NULL OR r.id > $1::uuid) AND ($2::uuid IS NULL OR r.tenant_id = $2) AND ($3::text IS NULL OR r.status = $3) ORDER BY r.id LIMIT $4`,
      [after, tenant, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Get('deployment-registrations/:registrationId')
  @Staff('commercial_admin')
  async get(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('registrationId') id: string) {
    uuidParam('registrationId', id);
    const row = await this.db.tx(s, async (c) => (await c.query(`SELECT ${REGISTRATION} FROM commercial.deployment_registrations r WHERE r.id = $1`, [id])).rows[0]);
    if (!row) throw Problems.notFound();
    return envelope(req, row);
  }

  /** Registers a planned deployment under one of the customer's licences. Emits `deployment.registered`. */
  @Post('deployment-registrations')
  @Staff('commercial_admin')
  async register(@Req() req: Request, @Res({ passthrough: true }) res: Response, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(RegistrationCreate, body);
    const row = await this.db.tx(s, async (c) => {
      const licence = (await c.query('SELECT tenant_id FROM commercial.licences WHERE id = $1', [b.licence_id])).rows[0];
      if (!licence) throw Problems.validation([{ field: '/licence_id', message: 'no such licence' }]);
      const id = (await c.query(`INSERT INTO commercial.deployment_registrations (tenant_id, licence_id, deployment_model, technical_mode, global_deployment_id,
          data_storage_locations, processing_locations, backup_locations, access_locations, ai_processing_locations, customer_managed_keys, vendor_access,
          cloud_plane_data, transfer_mechanism)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) RETURNING id`, [licence.tenant_id, b.licence_id, b.deployment_model, b.technical_mode,
        b.global_deployment_id ?? null, b.data_storage_locations, b.processing_locations, b.backup_locations, b.access_locations, b.ai_processing_locations,
        b.customer_managed_keys, b.vendor_access, b.cloud_plane_data, b.transfer_mechanism ?? null])).rows[0].id;
      const r = (await c.query(`SELECT ${REGISTRATION} FROM commercial.deployment_registrations r WHERE r.id = $1`, [id])).rows[0];
      await auditStaff(c, req, s, { action: 'commercial.deployment.registered', objectType: 'deployment_registration', objectId: r.id, reason: b.reason,
        details: { tenant_id: r.tenant_id, licence_id: r.licence_id, deployment_model: r.deployment_model, technical_mode: r.technical_mode },
        event: { type: 'deployment.registered', aggregateId: r.id, payload: { deployment_registration_id: r.id, tenant_id: r.tenant_id, licence_id: r.licence_id,
          commercial_model: r.deployment_model, technical_mode: r.technical_mode, region: r.processing_locations[0], status: r.status,
          global_deployment_id: r.global_deployment_id, data_storage_locations: r.data_storage_locations, processing_locations: r.processing_locations,
          backup_locations: r.backup_locations, access_locations: r.access_locations, ai_processing_locations: r.ai_processing_locations,
          customer_managed_keys: r.customer_managed_keys, vendor_access: r.vendor_access } } });
      return r;
    }, b.reason);
    res.status(201).setHeader('Location', `/api/v1/global/deployment-registrations/${row.id}`);
    return envelope(req, row);
  }

  /**
   * Moves a registration through its lifecycle or changes where it keeps
   * data, with the reason. Emits `deployment.status_changed` or
   * `deployment.changed`; the database logs the values replaced.
   */
  @Patch('deployment-registrations/:registrationId')
  @Staff('commercial_admin')
  async update(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('registrationId') id: string, @Body() body: unknown) {
    uuidParam('registrationId', id);
    const b = parseBody(RegistrationUpdate, body) as Record<string, unknown> & { reason: string };
    const cols = CHANGEABLE.filter((k) => b[k] !== undefined);
    const row = await this.db.tx(s, async (c) => {
      const before = (await c.query(`SELECT r.status, (SELECT COALESCE(max(x.id), 0) FROM commercial.deployment_registration_changes x WHERE x.registration_id = r.id)::text AS last_change
        FROM commercial.deployment_registrations r WHERE r.id = $1 FOR UPDATE OF r`, [id])).rows[0];
      if (!before) throw Problems.notFound();
      await c.query(`UPDATE commercial.deployment_registrations SET ${cols.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...cols.map((k) => b[k])]);
      const r = (await c.query(`SELECT ${REGISTRATION} FROM commercial.deployment_registrations r WHERE r.id = $1`, [id])).rows[0];
      // The log entry the database wrote for this change, if anything changed.
      const change = (await c.query(`SELECT ${REGISTRATION_CHANGE} FROM commercial.deployment_registration_changes x WHERE x.registration_id = $1 AND x.id > $2::bigint`,
        [id, before.last_change])).rows[0];
      const statusChanged = r.status !== before.status;
      const fields: string[] = change?.changed_fields ?? [];
      await auditStaff(c, req, s, { action: 'commercial.deployment.changed', objectType: 'deployment_registration', objectId: id, reason: b.reason,
        details: { tenant_id: r.tenant_id, from: before.status, to: r.status, fields: cols },
        event: statusChanged
          ? { type: 'deployment.status_changed', aggregateId: id, payload: { deployment_registration_id: id, tenant_id: r.tenant_id, from: before.status, to: r.status,
              changed_fields: fields, reason: b.reason } }
          : fields.length > 0
            ? { type: 'deployment.changed', aggregateId: id, payload: { deployment_registration_id: id, tenant_id: r.tenant_id, status: r.status, changed_fields: fields,
                previous: change.previous, reason: b.reason } }
            : undefined });
      return r;
    }, b.reason);
    return envelope(req, row);
  }

  /** The registration's log: every registration and change, with its reason, who made it and the values it replaced. */
  @Get('deployment-registrations/:registrationId/changes')
  @Staff('commercial_admin')
  async changes(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('registrationId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('registrationId', id);
    const { limit, after } = parsePage(q, 'int');
    const rows = await this.db.tx(s, async (c) => {
      if (!(await c.query('SELECT 1 FROM commercial.deployment_registrations WHERE id = $1', [id])).rowCount) throw Problems.notFound();
      return (await c.query(`SELECT ${REGISTRATION_CHANGE} FROM commercial.deployment_registration_changes x
        WHERE x.registration_id = $1 AND ($2::bigint IS NULL OR x.id > $2::bigint) ORDER BY x.id LIMIT $3`, [id, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => String(r.id));
    return envelope(req, page, { nextCursor });
  }
}
