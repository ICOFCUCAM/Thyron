import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { parseDateRange } from '../http/date-range';
import { envelope } from '../http/envelope';
import { isUuid } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';

/**
 * Who may find each kind: exactly the roles of its list endpoint. Results
 * are then read back from their own tables under the reader's rights (RLS,
 * a case's need to know), so search never shows more than the lists.
 */
export const SEARCH_KINDS: Record<string, { roles: string[]; table: string }> = {
  alert: { roles: ['analyst', 'case_investigator', 'incident_coordinator'], table: 'intelligence.alerts' },
  observation: { roles: ['analyst', 'case_investigator', 'compliance_officer'], table: 'intelligence.observations' },
  incident: { roles: ['incident_coordinator', 'analyst', 'auditor', 'case_investigator'], table: 'intelligence.incidents' },
  case: { roles: ['case_investigator', 'evidence_custodian', 'analyst', 'incident_coordinator'], table: 'intelligence.cases' },
  content: { roles: ['tenant_owner', 'client_admin', 'editorial_manager', 'content_creator', 'publishing_operator', 'auditor'], table: 'content.assets' },
  source: { roles: ['client_admin', 'tenant_owner', 'case_investigator', 'analyst', 'compliance_officer'], table: 'intelligence.sources' },
};
export const SEARCHERS = [...new Set(Object.values(SEARCH_KINDS).flatMap((k) => k.roles))];
const KINDS = Object.keys(SEARCH_KINDS) as [string, ...string[]];
const LANG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,4}$/;

export function searchKindsFor(roles: readonly string[]): string[] {
  return KINDS.filter((k) => SEARCH_KINDS[k]!.roles.some((r) => roles.includes(r)));
}

const SavedSearchCreate = z.strictObject({
  name: z.string().trim().min(1).max(200), query: z.string().trim().min(1).max(500), language: z.string().regex(LANG).optional(),
  kinds: z.array(z.enum(KINDS)).min(1).max(6).optional(), alert_severity: z.enum(['info', 'low', 'medium', 'high', 'critical']).optional(),
});
const SavedSearchUpdate = z.strictObject({
  name: z.string().trim().min(1).max(200).optional(), query: z.string().trim().min(1).max(500).optional(), language: z.string().regex(LANG).nullable().optional(),
  kinds: z.array(z.enum(KINDS)).min(1).max(6).optional(), alert_severity: z.enum(['info', 'low', 'medium', 'high', 'critical']).nullable().optional(),
  status: z.enum(['retired']).optional(),
}).refine((b) => Object.keys(b).length > 0, 'names a change');

const SAVED = `s.id, s.workspace_id, s.owner_id, s.name, s.query, s.language, s.kinds, s.alert_severity, s.status, s.created_at, s.updated_at, s.last_alert_at`;
const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });

export interface SearchHit { kind: string; id: string; title: string; language: string | null; occurred_at: string | null; workspace_id: string; rank: number }

/**
 * Runs a search in the reader's context: PostgreSQL full-text search in the
 * reader's language (the `lang` given, else the national environment's
 * default; never an assumed language), with the language-neutral simple
 * configuration beside it, so names and words of other languages are found.
 */
export async function runSearch(c: PoolClient, query: string, kinds: string[], lang: string | null, from: string | null, to: string | null, limit: number)
  : Promise<{ hits: SearchHit[]; config: string }> {
  const config = (await c.query(`SELECT intelligence.ts_config_for(COALESCE($1, intelligence.environment_language())) AS c`, [lang])).rows[0].c as string;
  const rows = (await c.query<SearchHit>(`WITH q AS (SELECT websearch_to_tsquery($2::regconfig, $1) AS a, websearch_to_tsquery('simple', $1) AS b)
      SELECT d.kind, d.object_id::text AS id, d.title, d.language, d.occurred_at, d.workspace_id, ts_rank_cd(d.document, q.a || q.b)::float AS rank
        FROM intelligence.search_documents d, q
       WHERE d.kind = ANY ($3) AND (d.document @@ q.a OR d.document @@ q.b) AND (numnode(q.a) > 0 OR numnode(q.b) > 0)
         AND ($4::timestamptz IS NULL OR d.occurred_at >= $4) AND ($5::timestamptz IS NULL OR d.occurred_at < $5)
       ORDER BY rank DESC, d.occurred_at DESC NULLS LAST LIMIT $6`, [query, config, kinds, from, to, limit * 3])).rows;
  const visible = new Set<string>();
  for (const kind of new Set(rows.map((r) => r.kind))) {
    const ids = rows.filter((r) => r.kind === kind).map((r) => r.id);
    for (const r of (await c.query(`SELECT id::text FROM ${SEARCH_KINDS[kind]!.table} WHERE id = ANY ($1::uuid[])`, [ids])).rows) visible.add(`${kind}:${r.id}`);
  }
  return { hits: rows.filter((r) => visible.has(`${r.kind}:${r.id}`)).slice(0, limit), config };
}

/**
 * Server-side search (M21 workstream A; migration 0042) across alerts,
 * observations, incidents, cases, content and sources, and saved searches,
 * which an analyst or case investigator can make raise alerts (SAV-01) for
 * new observations they match.
 */
@Controller('api/v1')
export class SearchController {
  constructor(private readonly db: DbService) {}

  @Get('search')
  @Roles(...SEARCHERS)
  async search(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const errors: { field: string; message: string }[] = [];
    const text = typeof q.q === 'string' ? q.q.trim() : '';
    if (text.length < 1 || text.length > 200) errors.push({ field: '/q', message: 'must be 1 to 200 characters' });
    const lang = q.lang === undefined ? null : String(q.lang);
    if (lang !== null && !LANG.test(lang)) errors.push({ field: '/lang', message: 'must be a BCP 47 language tag' });
    let limit = 20;
    if (q.limit !== undefined) {
      const n = Number(q.limit);
      if (!Number.isInteger(n) || n < 1 || n > 50) errors.push({ field: '/limit', message: 'must be an integer from 1 to 50' });
      else limit = n;
    }
    const allowed = searchKindsFor(p.roles);
    const asked = q.kinds === undefined ? allowed : String(q.kinds).split(',').map((k) => k.trim()).filter(Boolean);
    if (asked.some((k) => !SEARCH_KINDS[k])) errors.push({ field: '/kinds', message: `lists ${KINDS.join(', ')}` });
    if (errors.length) throw Problems.validation(errors);
    const { from, to } = parseDateRange(q);
    const kinds = asked.filter((k) => allowed.includes(k));
    const out = kinds.length === 0 ? { hits: [], config: 'simple' }
      : await this.db.withContext(ctxOf(p), (c) => runSearch(c, text, kinds, lang, from, to, limit));
    return envelope(req, out.hits, { nextCursor: null });
  }

  // ---------------------------------------------------------------- saved searches
  @Get('saved-searches')
  @Roles(...SEARCHERS)
  async saved(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    // One's own, and the workspace's alerting ones (whose alerts the monitoring roles see).
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${SAVED} FROM intelligence.saved_searches s WHERE s.status = 'active' AND (s.owner_id = $1 OR s.alert_severity IS NOT NULL)
        ORDER BY s.name, s.id LIMIT 200`, [p.userId])).rows), { nextCursor: null });
  }

  @Post('saved-searches')
  @Roles(...SEARCHERS)
  async save(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(SavedSearchCreate, body);
    if (!p.workspaceId) throw Problems.validation([{ field: 'X-Workspace-Id', message: 'a saved search belongs to a workspace: name one' }]);
    const kinds = (b.kinds ?? searchKindsFor(p.roles)).filter((k) => searchKindsFor(p.roles).includes(k));
    if (kinds.length === 0) throw Problems.validation([{ field: '/kinds', message: 'names no kind you may search' }]);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO intelligence.saved_searches (tenant_id, workspace_id, name, query, language, kinds, alert_severity)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [p.tenantId, p.workspaceId, b.name, b.query, b.language ?? null, kinds, b.alert_severity ?? null])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.saved_search.created', objectType: 'saved_search', objectId: id, workspaceId: p.workspaceId,
        details: { kinds, alert_severity: b.alert_severity ?? null } });
      return (await c.query(`SELECT ${SAVED} FROM intelligence.saved_searches s WHERE s.id = $1`, [id])).rows[0];
    }));
  }

  @Patch('saved-searches/:savedSearchId')
  @Roles(...SEARCHERS)
  async updateSaved(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('savedSearchId') id: string, @Body() body: unknown) {
    if (!isUuid(id)) throw Problems.validation([{ field: 'savedSearchId', message: 'must be a UUID' }]);
    const b = parseBody(SavedSearchUpdate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cur = (await c.query(`SELECT ${SAVED} FROM intelligence.saved_searches s WHERE s.id = $1 AND s.owner_id = $2`, [id, p.userId])).rows[0];
      if (!cur) throw Problems.notFound();
      await c.query(`UPDATE intelligence.saved_searches SET name = COALESCE($2, name), query = COALESCE($3, query),
          language = CASE WHEN $4::boolean THEN $5 ELSE language END, kinds = COALESCE($6, kinds),
          alert_severity = CASE WHEN $7::boolean THEN $8 ELSE alert_severity END, status = COALESCE($9, status) WHERE id = $1`,
        [id, b.name ?? null, b.query ?? null, b.language !== undefined, b.language ?? null, b.kinds ?? null, b.alert_severity !== undefined, b.alert_severity ?? null,
         b.status ?? null]);
      await auditCustomer(c, req, p, { action: b.status === 'retired' ? 'intelligence.saved_search.retired' : 'intelligence.saved_search.updated',
        objectType: 'saved_search', objectId: id, workspaceId: cur.workspace_id, details: { changed: Object.keys(b), alert_severity: b.alert_severity } });
      return (await c.query(`SELECT ${SAVED} FROM intelligence.saved_searches s WHERE s.id = $1`, [id])).rows[0];
    }));
  }
}
