import { Body, Controller, Get, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService } from '../db/db.service';
import { envelope } from '../http/envelope';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { INDICATOR_WRITERS, normaliseValue, READERS as INDICATOR_READERS } from '../intelligence/threat.controller';
import { auditCustomer } from '../organisation/customer-actions';
import { ctxOf, personWatermark } from './common';
import { indicatorsFromCsv, indicatorsFromJson, indicatorsFromStix, MAX_IMPORT_ROWS, type ImportResult } from './exchange';
import { recordWatermark, toCsv, watermarkCsv, watermarkJson } from './watermark';

/** The lists a person can export, what each holds, and who may export it (the readers of that list in the app). */
const LISTS: Record<string, { roles: string[]; columns: string[]; sql: string }> = {
  alerts: {
    roles: ['analyst', 'incident_coordinator', 'case_investigator', 'compliance_officer', 'auditor', 'tenant_owner'],
    columns: ['id', 'module_code', 'severity', 'title', 'status', 'created_at', 'updated_at'],
    sql: `SELECT a.id, a.module_code, a.severity, a.title, a.status, a.created_at, a.updated_at FROM intelligence.alerts a ORDER BY a.created_at DESC, a.id LIMIT $1`,
  },
  incidents: {
    roles: ['incident_coordinator', 'analyst', 'case_investigator', 'compliance_officer', 'auditor', 'tenant_owner'],
    columns: ['id', 'incident_number', 'title', 'severity', 'category', 'status', 'declared_at', 'resolved_at', 'closed_at'],
    sql: `SELECT i.id, i.incident_number, i.title, i.severity, i.category, i.status, i.declared_at, i.resolved_at, i.closed_at FROM intelligence.incidents i
      ORDER BY i.declared_at DESC, i.id LIMIT $1`,
  },
  threat_indicators: {
    roles: INDICATOR_READERS,
    columns: ['id', 'indicator_type', 'value', 'confidence', 'status', 'first_seen', 'last_seen', 'sightings', 'description'],
    sql: `SELECT i.id, i.indicator_type, i.value, i.confidence, i.status, i.first_seen, i.last_seen, i.sightings, i.description FROM intelligence.threat_indicators i
      ORDER BY i.first_seen DESC, i.id LIMIT $1`,
  },
  cases: {
    roles: ['case_investigator', 'compliance_officer', 'auditor'],
    columns: ['id', 'case_number', 'case_type', 'title', 'classification', 'status', 'opened_at', 'closed_at'],
    sql: `SELECT c.id, c.case_number, c.case_type, c.title, c.classification, c.status, c.opened_at, c.closed_at FROM intelligence.cases c
      WHERE security.has_case_access(c.id) ORDER BY c.opened_at DESC, c.id LIMIT $1`,
  },
};
export const EXPORT_LISTS = Object.keys(LISTS);
const EXPORT_ROWS = 10000;

const ImportBody = z.strictObject({
  workspace_id: z.guid(), format: z.enum(['csv', 'json', 'stix']),
  content: z.string().min(1).max(2_000_000), dry_run: z.boolean().default(false),
});

/**
 * CSV and JSON export of lists, watermarked with the person and the time
 * (M21; review items 195 and 199), and import of threat indicators from
 * CSV, JSON or STIX 2.1. An export lists only what the person may see
 * (row-level security and the case need-to-know check); an import goes
 * through the same rules as an indicator added by hand.
 */
@Controller('api/v1')
export class ExchangeController {
  constructor(private readonly db: DbService) {}

  @Get('exports/:list')
  @Roles('analyst', 'incident_coordinator', 'case_investigator', 'compliance_officer', 'auditor', 'tenant_owner', 'client_admin')
  async exportList(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Param('list') list: string, @Query('format') format: unknown) {
    const spec = LISTS[list];
    if (!spec) throw Problems.notFound();
    if (!spec.roles.some((r) => p.roles.includes(r))) throw Problems.roleRequired();
    if (format !== 'csv' && format !== 'json') throw Problems.validation([{ field: '/format', message: 'csv or json' }]);
    const w = personWatermark(p);
    const content = await this.db.withContext(ctxOf(p), async (c) => {
      const rows = (await c.query(spec.sql, [EXPORT_ROWS])).rows;
      const content = format === 'csv' ? watermarkCsv(toCsv(spec.columns, rows), w) : JSON.stringify(watermarkJson({ list, items: rows }, w));
      const sha256 = await recordWatermark(c, { tenantId: p.tenantId, workspaceId: p.workspaceId, w, objectType: list, objectId: null, format, content });
      await auditCustomer(c, req, p, { action: 'exchange.list.exported', objectType: 'export', objectId: null, workspaceId: p.workspaceId,
        details: { list, format, rows: rows.length, sha256 } });
      return content;
    });
    res.setHeader('content-type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json');
    res.setHeader('content-disposition', `attachment; filename="${list}.${format}"`);
    res.send(content);
  }

  /** Imports indicators; with dry_run, only says what would be imported and what is rejected. */
  @Post('intelligence/threat-indicators/import')
  @Roles(...INDICATOR_WRITERS)
  async importIndicators(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(ImportBody, body);
    let parsed: ImportResult;
    try {
      parsed = b.format === 'csv' ? indicatorsFromCsv(b.content) : b.format === 'json' ? indicatorsFromJson(JSON.parse(b.content)) : indicatorsFromStix(JSON.parse(b.content));
    } catch (e) {
      throw Problems.validation([{ field: '/content', message: e instanceof SyntaxError ? 'is not valid JSON' : (e as Error).message }]);
    }
    if (parsed.indicators.length > MAX_IMPORT_ROWS) throw Problems.validation([{ field: '/content', message: `at most ${MAX_IMPORT_ROWS} indicators at a time` }]);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const result = await this.insert(c, p, b.workspace_id, parsed, b.dry_run);
      if (!b.dry_run) {
        await auditCustomer(c, req, p, { action: 'intelligence.threat_indicators.imported', objectType: 'threat_indicator', objectId: null, workspaceId: b.workspace_id,
          details: { format: b.format, imported: result.imported, duplicates: result.duplicates, rejected: result.rejected.length } });
      }
      return result;
    }));
  }

  private async insert(c: PoolClient, p: Principal, ws: string, parsed: ImportResult, dryRun: boolean) {
    let imported = 0; let duplicates = 0;
    const seen = new Set<string>();
    for (const i of parsed.indicators) {
      const value = normaliseValue(i.indicator_type, i.value);
      const key = `${i.indicator_type}\u0000${value}`;
      if (seen.has(key)) { duplicates++; continue; }
      seen.add(key);
      if (dryRun) {
        const exists = (await c.query('SELECT 1 FROM intelligence.threat_indicators WHERE workspace_id = $1 AND indicator_type = $2 AND value = $3', [ws, i.indicator_type, value])).rowCount;
        if (exists) duplicates++; else imported++;
        continue;
      }
      const r = await c.query(`INSERT INTO intelligence.threat_indicators (tenant_id, workspace_id, indicator_type, value, confidence, description)
        VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (tenant_id, workspace_id, indicator_type, value) DO NOTHING RETURNING id`,
        [p.tenantId, ws, i.indicator_type, value, i.confidence, i.description]);
      if (r.rowCount) imported++; else duplicates++;
    }
    return { dry_run: dryRun, imported, duplicates, rejected: parsed.rejected };
  }
}
