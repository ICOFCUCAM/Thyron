import { Controller, Get, Inject, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { DbService } from '../db/db.service';
import { envelope } from '../http/envelope';

const NUM = new Set(['contracted_limit', 'used', 'institutional_users', 'connected_accounts', 'api_requests_per_minute', 'environments']);
const nums = (r: Record<string, unknown>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, NUM.has(k) && typeof v === 'string' ? Number(v) : v]));

/**
 * What a customer is licensed for and how much of it is in use (migration
 * 0036): its licences in force and their terms, its modules, every limit
 * with current use, and the API request rate. No prices: the customer's
 * fees are in its contract, not here. The usage rows are the same as
 * commercial.usage_status, which the usage report reads.
 */
@Controller('api/v1/commercial')
export class CapacityController {
  constructor(private readonly db: DbService, @Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  @Get('capacity')
  @Roles('tenant_owner', 'contract_manager', 'licence_admin', 'client_admin')
  async capacity(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    const out = await this.db.withContext({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: 'tenant' }, async (c) => {
      const licences = (await c.query(`SELECT l.id, l.licence_model, l.edition, l.licensed_entity, l.licensed_version_scope, l.term_months,
          to_char(l.term_start, 'YYYY-MM-DD') AS term_start, to_char(l.term_end, 'YYYY-MM-DD') AS term_end, l.status,
          commercial.licence_standing(l.term_start, l.term_end) AS standing,
          CASE WHEN e.licence_id IS NULL THEN NULL ELSE json_build_object('jurisdictions', e.jurisdictions, 'environments', e.environments,
            'institutional_users', e.institutional_users, 'connected_accounts', e.connected_accounts, 'api_requests_per_minute', e.api_requests_per_minute,
            'data_limits', e.data_limits, 'deployment_model', e.deployment_model, 'support_entitlement', e.support_entitlement) END AS terms
        FROM commercial.licences l LEFT JOIN commercial.licence_entitlements e ON e.licence_id = l.id
        WHERE l.status <> 'terminated' ORDER BY l.term_start DESC`)).rows;
      const modules = (await c.query(`SELECT m.module_code, s.name, m.workspace_id, m.enabled, m.licence_id
        FROM commercial.module_entitlements m LEFT JOIN global.service_modules s ON s.code = m.module_code ORDER BY m.module_code, m.workspace_id NULLS FIRST`)).rows;
      const usage = (await c.query(`SELECT licence_ids, metric, period, contracted_limit, alert_threshold_pct, hard_limit, used, limit_reached, alert
        FROM commercial.capacity_status($1) ORDER BY metric`, [p.tenantId])).rows.map(nums);
      const rate = (await c.query('SELECT commercial.api_rate_limit($1) AS r', [p.tenantId])).rows[0].r as number | null;
      return { licences, modules, usage, rate };
    });
    return envelope(req, {
      licences: out.licences,
      modules: out.modules,
      usage: out.usage,
      api_rate: { requests_per_minute: out.rate ?? this.cfg.API_RATE_LIMIT_PER_MINUTE, source: out.rate === null ? 'deployment_default' : 'licence' },
    });
  }
}
