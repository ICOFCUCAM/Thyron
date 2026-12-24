import { randomBytes } from 'node:crypto';
import { Body, Controller, HttpCode, Get, Inject, Optional, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService } from '../db/db.service';
import { envelope } from '../http/envelope';
import { ApiProblem } from '../http/problem';
import { parseBody } from '../http/validation';
import { ctxOf, one, uuidParam } from '../integrations/common';
import { KeyRevokedError, KeyServiceUnavailableError, SimulatorKeyService } from './key-service';
import { keyServiceNotConfigured, TENANT_KEYRING, type KeyMaterial, type TenantKeyring } from './keyring';

/**
 * What a revocation makes unreadable, and what stays readable because the
 * platform needs it to run (specification 08 §8.2). The applications show
 * both lists, in the reader's language, before anyone asks for a revocation.
 */
export const PROTECTED_STORES = ['evidence_objects', 'media_files', 'collected_content', 'data_export_files', 'credential_secrets'] as const;
export const STAYS_READABLE = ['identifiers_and_timestamps', 'hashes_and_sizes', 'statuses_and_workflow', 'audit_chain', 'commercial_records',
  'people_and_roles', 'database_records'] as const;

const Request_ = z.strictObject({
  operation: z.enum(['enable', 'rotate', 'revoke', 'restore']),
  reason: z.string().trim().min(10).max(1000),
  key_name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{2,127}$/).optional(),
}).refine((b) => (b.operation === 'enable') === (b.key_name !== undefined), 'enable names the key, and only enable');
const Decision = z.strictObject({
  decision: z.enum(['approve', 'refuse']),
  reason: z.string().trim().min(5).max(500),
  confirmation: z.string().max(200).optional(),
});
const Cancel = z.strictObject({ reason: z.string().trim().min(5).max(500) });

const OP = `o.id, o.operation, o.status, o.key_service, o.key_name, o.reason, o.requested_by, o.requested_at, o.decided_by, o.decided_at,
  o.decision_reason, o.completed_at, o.failure_code, o.kek_version_after`;
const DECIDERS = ['tenant_owner', 'compliance_officer'];

/**
 * Customer-managed keys (M22, review item 204; migration 0060). A tenant
 * owner asks; another tenant owner or the compliance officer approves
 * (revoke and restore with the key's name typed); the API then asks the key
 * service and the database records the result. The database holds every
 * rule and writes every step to the customer's audit chain.
 */
@Controller('api/v1/key-protection')
export class KeyProtectionController {
  constructor(private readonly db: DbService, @Optional() @Inject(TENANT_KEYRING) private readonly keyring: TenantKeyring | null = null) {}

  @Get()
  @Roles(...DECIDERS)
  async status(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const available = (await c.query('SELECT organisation.key_protection_available($1) AS on', [p.tenantId])).rows[0].on as boolean;
      const k = (await c.query(`SELECT status, key_service, key_name, kek_version, enabled_at, rotated_at, revoked_at, restored_at,
          (SELECT count(*)::int FROM jsonb_array_elements((SELECT data_keys FROM organisation.key_material($1)))) AS data_keys
        FROM organisation.key_protection WHERE tenant_id = $1`, [p.tenantId])).rows[0] ?? null;
      const open = (await c.query(`SELECT ${OP} FROM organisation.key_operations o WHERE o.status IN ('requested', 'approved')`)).rows[0] ?? null;
      return {
        switched_on: available,
        key_service_configured: this.keyring?.service != null,
        key_service: this.keyring?.service?.kind ?? null,
        status: (k?.status as string | undefined) ?? 'off',
        key: k,
        open_operation: open,
        protects: PROTECTED_STORES,
        stays_readable: STAYS_READABLE,
      };
    }));
  }

  @Get('operations')
  @Roles(...DECIDERS)
  async operations(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) =>
      (await c.query(`SELECT ${OP} FROM organisation.key_operations o ORDER BY o.requested_at DESC, o.id LIMIT 100`)).rows));
  }

  @Post('operations')
  @HttpCode(200)
  @Roles('tenant_owner')
  async request(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(Request_, body);
    const service = this.keyring?.service;
    if (!service) throw keyServiceNotConfigured();
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query('SELECT organisation.request_key_operation($1, $2, $3, $4) AS id',
        [b.operation, b.reason, b.operation === 'enable' ? service.kind : null, b.key_name ?? null])).rows[0].id as string;
      return one(c, `SELECT ${OP} FROM organisation.key_operations o WHERE o.id = $1`, id);
    }));
  }

  @Post('operations/:operationId/decision')
  @HttpCode(200)
  @Roles(...DECIDERS)
  async decide(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('operationId') id: string, @Body() body: unknown) {
    uuidParam('operationId', id);
    const b = parseBody(Decision, body);
    const outcome = await this.db.withContext(ctxOf(p), async (c) =>
      (await c.query('SELECT organisation.decide_key_operation($1, $2, $3, $4) AS r', [id, b.decision === 'approve', b.reason, b.confirmation ?? null])).rows[0].r as string);
    // The database recorded the refused attempt in the audit chain; say why.
    if (outcome === 'same_person') throw new ApiProblem(403, 'keys.same_person', 'A second person approves', 'The person who asked for a key operation cannot approve it.');
    if (outcome === 'confirmation_mismatch') {
      throw new ApiProblem(422, 'keys.confirmation_mismatch', 'The confirmation does not match', 'Type the key\'s name exactly to confirm.');
    }
    if (outcome === 'expired') throw new ApiProblem(409, 'keys.operation_expired', 'The request expired', 'An approval waits at most 24 hours; ask again.');
    if (outcome === 'approved') await this.execute(p, id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${OP} FROM organisation.key_operations o WHERE o.id = $1`, id)));
  }

  /** Runs an approved operation again (for example after the key service was unreachable while it was approved). */
  @Post('operations/:operationId/retry')
  @HttpCode(200)
  @Roles(...DECIDERS)
  async retry(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('operationId') id: string) {
    uuidParam('operationId', id);
    await this.execute(p, id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => one(c, `SELECT ${OP} FROM organisation.key_operations o WHERE o.id = $1`, id)));
  }

  @Post('operations/:operationId/cancel')
  @HttpCode(200)
  @Roles('tenant_owner')
  async cancel(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('operationId') id: string, @Body() body: unknown) {
    uuidParam('operationId', id);
    const b = parseBody(Cancel, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await c.query('SELECT organisation.cancel_key_operation($1, $2)', [id, b.reason]);
      return one(c, `SELECT ${OP} FROM organisation.key_operations o WHERE o.id = $1`, id);
    }));
  }

  /**
   * The key service's step of an approved operation, then its record. A
   * key service that is unreachable leaves the operation approved (to retry);
   * any refusal is recorded as a failure.
   */
  private async execute(p: Principal, id: string) {
    const service = this.keyring?.service;
    // The operation is looked up first (404 for another customer's), then the key service is needed.
    const { op, material } = await this.db.withContext(ctxOf(p), async (c: PoolClient) => ({
      op: await one<{ operation: string; status: string; key_service: string; key_name: string }>(c,
        'SELECT o.operation, o.status, o.key_service, o.key_name FROM organisation.key_operations o WHERE o.id = $1', id),
      material: ((await c.query('SELECT status, key_service, key_name, kek_version, data_keys FROM organisation.key_material($1)', [p.tenantId])).rows[0] ?? null) as KeyMaterial | null,
    }));
    if (op.status !== 'approved') throw new ApiProblem(409, 'keys.wrong_state', 'The operation is not approved', `It is ${op.status}.`);
    if (!service) throw keyServiceNotConfigured();
    if (op.key_service !== service.kind) {
      return this.complete(p, id, false, 'keys.service_mismatch', null, null);
    }
    let kekVersion: number | null = null;
    let dataKeys: { version: number; wrapped_key: string }[] | null = null;
    try {
      if (op.operation === 'enable') {
        if (!(await service.health(op.key_name))) return this.complete(p, id, false, 'keys.key_not_found', null, null);
        const dk = randomBytes(32);
        const w = await service.wrap(op.key_name, dk);
        dk.fill(0);
        kekVersion = w.kekVersion;
        dataKeys = [{ version: 1, wrapped_key: w.wrapped }];
      } else if (op.operation === 'rotate') {
        kekVersion = await service.rotate(op.key_name);
        dataKeys = [];
        for (const d of material?.data_keys ?? []) {
          const w = await service.rewrap(op.key_name, d.wrapped_key);
          dataKeys.push({ version: d.version, wrapped_key: w.wrapped });
          kekVersion = w.kekVersion;
        }
      } else if (op.operation === 'revoke') {
        await service.revoke(op.key_name);
      } else if (op.operation === 'restore') {
        // The customer restored the key in the key service: every data key must unwrap again. (With the simulator's
        // preset keys, development and test sites only, the simulator plays the customer and restores its backup first.)
        if (service instanceof SimulatorKeyService) service.restoreFromCustomerBackup(op.key_name);
        for (const d of material?.data_keys ?? []) (await service.unwrap(op.key_name, d.wrapped_key)).fill(0);
      }
    } catch (e) {
      if (e instanceof KeyServiceUnavailableError) {
        throw new ApiProblem(503, 'keys.service_unavailable', 'The key service is not available', 'The operation stays approved: retry it once the key service answers.');
      }
      if (e instanceof KeyRevokedError) return this.complete(p, id, false, 'keys.revoked', null, null);
      throw e;
    } finally {
      this.keyring?.forget(p.tenantId);
    }
    return this.complete(p, id, true, null, kekVersion, dataKeys);
  }

  private async complete(p: Principal, id: string, ok: boolean, failure: string | null, kekVersion: number | null, dataKeys: unknown[] | null) {
    await this.db.withContext(ctxOf(p), (c) => c.query('SELECT organisation.complete_key_operation($1, $2, $3, $4, $5)',
      [id, ok, failure, kekVersion, dataKeys === null ? null : JSON.stringify(dataKeys)]));
    this.keyring?.forget(p.tenantId);
  }
}
