import { Body, Controller, Get, HttpCode, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService, type DbContext } from '../db/db.service';
import { parseDateRange } from '../http/date-range';
import { envelope } from '../http/envelope';
import { isUuid, pageOf, parsePage } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const SEVERITY = z.enum(['info', 'low', 'medium', 'high', 'critical']);

/** Roles, as the observation lists have them; people (personal data) are shown only to analysts and case investigators (the database's rule). */
const OBSERVERS = ['analyst', 'case_investigator', 'compliance_officer'];
const DRILL = ['analyst', 'case_investigator'];
const NARRATIVE_READERS = ['analyst', 'case_investigator', 'incident_coordinator', 'compliance_officer', 'auditor'];
const SIGNAL_READERS = ['analyst', 'compliance_officer', 'auditor'];
const SOURCE_READERS = ['client_admin', 'tenant_owner', 'case_investigator', 'analyst', 'compliance_officer'];
const WATCH_READERS = ['analyst', 'case_investigator', 'compliance_officer', 'auditor'];
const FEATURE_READERS = ['tenant_owner', 'client_admin', 'analyst', 'case_investigator', 'compliance_officer', 'auditor'];
export const FEATURES = ['coordinated_activity', 'machine_translation'] as const;

const TranslationCreate = z.strictObject({ target_language: z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,4}$/, 'a BCP 47 language tag') });
/** One strict body for every action, so an unknown key (tenant_id, an actor) is refused by name whatever the action. */
const NarrativeReview = z.strictObject({
  action: z.enum(['confirm', 'rename', 'reject', 'merge', 'split']), label: text(1, 200).optional(), reason: text(5, 2000).optional(),
  into_cluster_id: z.guid().optional(), observation_ids: z.array(z.guid()).min(1).max(500).optional(),
}).superRefine((b, ctx) => {
  const need = (field: 'label' | 'reason' | 'into_cluster_id' | 'observation_ids', message: string) => {
    if (b[field] === undefined) ctx.addIssue({ code: 'custom', path: [field], message });
  };
  if (b.action === 'rename' || b.action === 'split') need('label', `${b.action} gives the new label`);
  if (b.action === 'reject' || b.action === 'merge' || b.action === 'split') need('reason', `${b.action} gives a reason`);
  if (b.action === 'merge') need('into_cluster_id', 'merge names the cluster to merge into');
  if (b.action === 'split') need('observation_ids', 'split names the observations that move');
  if (b.action !== 'merge' && b.into_cluster_id !== undefined) ctx.addIssue({ code: 'custom', path: ['into_cluster_id'], message: 'only a merge names a cluster' });
  if (b.action !== 'split' && b.observation_ids !== undefined) ctx.addIssue({ code: 'custom', path: ['observation_ids'], message: 'only a split names observations' });
});
const SignalReview = z.strictObject({ status: z.enum(['reviewed', 'dismissed']), note: text(5, 2000).optional() })
  .refine((b) => b.status !== 'dismissed' || b.note !== undefined, { path: ['note'], message: 'dismissing a signal gives a note' });
const CredibilityOverride = z.strictObject({ score: z.number().int().min(0).max(100).nullable(), reason: text(5, 2000) });
const WatchlistCreate = z.strictObject({ name: text(3, 200), description: text(1, 2000).optional(), alert_severity: SEVERITY.optional() });
const WatchlistUpdate = z.strictObject({
  name: text(3, 200).optional(), description: text(1, 2000).nullable().optional(), alert_severity: SEVERITY.nullable().optional(),
  status: z.enum(['retired']).optional(), reason: text(5, 2000).optional(),
}).refine((b) => Object.keys(b).some((k) => k !== 'reason'), 'names a change')
  .refine((b) => b.status === undefined || b.reason !== undefined, { path: ['reason'], message: 'retiring a watchlist gives a reason' });
const EntryCreate = z.strictObject({
  entry_type: z.enum(['topic', 'term', 'official_account', 'individual']), value: text(1, 200), source_id: z.guid().optional(), authorisation_id: z.guid().optional(),
}).refine((b) => (b.entry_type === 'individual') === (b.authorisation_id !== undefined),
  { path: ['authorisation_id'], message: 'a private individual is added under a legal authorisation, and only an individual' })
  .refine((b) => b.entry_type === 'official_account' || b.source_id === undefined, { path: ['source_id'], message: 'only an official account names a source' });
const FeatureSet = z.strictObject({ enabled: z.boolean(), reason: text(5, 1000) });

const ctxOf = (p: Principal): DbContext => ({ tenantId: p.tenantId, workspaceId: p.workspaceId, actorId: p.userId, scope: p.scope });
function uuidParam(field: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field, message: 'must be a UUID' }]);
  return v;
}
async function one(c: PoolClient, sql: string, ...args: unknown[]) {
  const r = (await c.query(sql, args)).rows[0];
  if (!r) throw Problems.notFound();
  return r;
}

const CLUSTER = `k.id, k.workspace_id, k.label, k.status, k.shared_terms, k.observation_count, k.source_count, k.first_seen, k.last_seen, k.merged_into, k.created_by,
  k.reviewed_by, k.reviewed_at, k.created_at, k.updated_at`;
const SIGNAL = `g.id, g.workspace_id, g.cluster_id, g.signal_type, g.source_ids, cardinality(g.observation_ids) AS observation_count, g.window_start, g.window_end,
  g.explanation, g.status, g.review_note, g.reviewed_by, g.reviewed_at, g.created_at`;
const WATCHLIST = `w.id, w.workspace_id, w.name, w.description, w.alert_severity, w.status, w.created_by, w.created_at, w.retired_by, w.retired_at, w.retire_reason,
  (SELECT count(*)::int FROM intelligence.watchlist_entries e WHERE e.watchlist_id = w.id AND e.removed_at IS NULL) AS entries,
  (SELECT count(*)::int FROM intelligence.watchlist_hits h WHERE h.watchlist_id = w.id) AS hits`;
/** An individual's name is personal data: shown only to case investigators (who alone add and remove them) and compliance officers. */
const ENTRY = `e.id, e.workspace_id, e.watchlist_id, e.entry_type,
  CASE WHEN e.entry_type = 'individual' AND NOT identity.actor_holds_role(e.tenant_id, e.workspace_id, ARRAY['case_investigator', 'compliance_officer'])
       THEN NULL ELSE e.value END AS value, e.source_id, e.authorisation_id, e.added_by, e.created_at, e.removed_by, e.removed_at`;
const TRANSLATION = `x.id, x.observation_id, x.target_language, x.status, x.text, x.machine, x.provider, x.model, x.region, x.failure, x.requested_by, x.requested_at,
  x.completed_at`;

/**
 * Enrichment of observations (M21 workstream A; migration 0043): entities,
 * places for the map, near duplicates, machine translation (off by default),
 * narrative clusters and their review, coordination signals (off by
 * default, and only where the country's legal pack permits them), source
 * credibility over time, watchlists, and the switches. Every rule is the
 * database's; this layer validates, audits and emits events.
 */
@Controller('api/v1/intelligence')
export class EnrichmentController {
  constructor(private readonly db: DbService) {}

  // ---------------------------------------------------------------- entities, places, duplicates
  @Get('observations/:observationId/entities')
  @Roles(...OBSERVERS)
  async entities(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('observationId') id: string) {
    uuidParam('observationId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const o = await one(c, 'SELECT id, workspace_id FROM intelligence.observations WHERE id = $1', id);
      const rows = (await c.query(`SELECT id, entity_type, value, country_code, jurisdiction_code, personal_data, method, created_at
          FROM intelligence.observation_entities WHERE observation_id = $1 ORDER BY entity_type, value`, [id])).rows;
      // Reading the people named in an item is an audited read of personal data.
      if (rows.some((r) => r.personal_data)) {
        await auditCustomer(c, req, p, { action: 'intelligence.observation.entities_read', objectType: 'observation', objectId: id, workspaceId: o.workspace_id,
          details: { people: rows.filter((r) => r.personal_data).length } });
      }
      return rows;
    }), { nextCursor: null });
  }

  /** Observations by place (ISO 3166-1 country, and jurisdiction where known), for the map. Aggregate; people never. */
  @Get('observation-places')
  @Roles(...OBSERVERS, 'auditor')
  async places(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { from, to } = parseDateRange(q);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT e.country_code, e.jurisdiction_code, min(e.value) AS place, count(DISTINCT e.observation_id)::int AS observations
         FROM intelligence.observation_entities e JOIN intelligence.observations o ON o.id = e.observation_id
        WHERE e.entity_type = 'place' AND e.country_code IS NOT NULL AND ($1::timestamptz IS NULL OR o.observed_at >= $1) AND ($2::timestamptz IS NULL OR o.observed_at < $2)
        GROUP BY e.country_code, e.jurisdiction_code ORDER BY observations DESC, e.country_code LIMIT 500`, [from, to])).rows), { nextCursor: null });
  }

  @Get('observations/:observationId/duplicates')
  @Roles(...OBSERVERS)
  async duplicates(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('observationId') id: string) {
    uuidParam('observationId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.observations WHERE id = $1', id);
      const f = (await c.query('SELECT duplicate_of, distance, terms FROM intelligence.observation_fingerprints WHERE observation_id = $1', [id])).rows[0];
      const copies = (await c.query(`SELECT f.observation_id, f.source_id, s.name AS source_name, f.observed_at, f.distance
          FROM intelligence.observation_fingerprints f JOIN intelligence.sources s ON s.id = f.source_id WHERE f.duplicate_of = $1 ORDER BY f.observed_at LIMIT 200`, [id])).rows;
      return { observation_id: id, fingerprinted: !!f, duplicate_of: f?.duplicate_of ?? null, distance: f?.distance ?? null, terms: f?.terms ?? [], duplicates: copies };
    }));
  }

  // ---------------------------------------------------------------- translations (off by default)
  @Get('observations/:observationId/translations')
  @Roles(...OBSERVERS)
  async translations(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('observationId') id: string) {
    uuidParam('observationId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const o = await one(c, 'SELECT id, contains_personal_data FROM intelligence.observations WHERE id = $1', id);
      const rows = (await c.query(`SELECT ${TRANSLATION} FROM intelligence.observation_translations x WHERE x.observation_id = $1 ORDER BY x.requested_at`, [id])).rows;
      // A translation of an item with personal data is shown in its audited drill-down's roles only.
      return o.contains_personal_data && !p.roles.some((r) => DRILL.includes(r)) ? rows.map((r) => ({ ...r, text: null })) : rows;
    }), { nextCursor: null });
  }

  @Post('observations/:observationId/translations')
  @Roles(...DRILL)
  async translate(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('observationId') id: string, @Body() body: unknown) {
    uuidParam('observationId', id);
    const b = parseBody(TranslationCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const o = await one(c, 'SELECT id, workspace_id, language FROM intelligence.observations WHERE id = $1', id);
      if (o.language && o.language.toLowerCase() === b.target_language.toLowerCase()) {
        throw new ApiProblem(409, 'intelligence.translation_not_needed', 'The observation is already in that language');
      }
      const existing = (await c.query(`SELECT ${TRANSLATION} FROM intelligence.observation_translations x WHERE x.observation_id = $1 AND x.target_language = $2`,
        [id, b.target_language])).rows[0];
      if (existing) return existing;
      const tid = (await c.query(`INSERT INTO intelligence.observation_translations (tenant_id, workspace_id, observation_id, target_language) VALUES ($1, $2, $3, $4)
        RETURNING id`, [p.tenantId, o.workspace_id, id, b.target_language])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.observation.translation_requested', objectType: 'observation', objectId: id, workspaceId: o.workspace_id,
        details: { translation_id: tid, target_language: b.target_language } });
      return one(c, `SELECT ${TRANSLATION} FROM intelligence.observation_translations x WHERE x.id = $1`, tid);
    }));
  }

  // ---------------------------------------------------------------- narratives
  @Get('narratives')
  @Roles(...NARRATIVE_READERS)
  async narratives(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['proposed', 'confirmed', 'rejected', 'merged'].includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a status' }]);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${CLUSTER} FROM intelligence.narrative_clusters k WHERE ($1::uuid IS NULL OR k.id > $1::uuid) AND ($2::text IS NULL OR k.status = $2)
        ORDER BY k.id LIMIT $3`, [after, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  /** A cluster with its explanation: shared terms, the sources and observations it holds, and its review history. */
  @Get('narratives/:clusterId')
  @Roles(...NARRATIVE_READERS)
  async narrative(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('clusterId') id: string) {
    uuidParam('clusterId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const k = await one(c, `SELECT ${CLUSTER} FROM intelligence.narrative_clusters k WHERE k.id = $1`, id);
      const members = (await c.query(`SELECT m.observation_id, m.similarity, m.added_by, o.observed_at, o.source_id, s.name AS source_name, f.terms,
          CASE WHEN o.contains_personal_data THEN NULL ELSE o.summary END AS summary
          FROM intelligence.cluster_members m JOIN intelligence.observations o ON o.id = m.observation_id JOIN intelligence.sources s ON s.id = o.source_id
          LEFT JOIN intelligence.observation_fingerprints f ON f.observation_id = m.observation_id WHERE m.cluster_id = $1 ORDER BY o.observed_at LIMIT 500`, [id])).rows;
      const sources = Object.values(members.reduce<Record<string, { source_id: string; name: string; observations: number }>>((acc, m) => {
        acc[m.source_id] ??= { source_id: m.source_id, name: m.source_name, observations: 0 };
        acc[m.source_id]!.observations++;
        return acc;
      }, {}));
      const changes = (await c.query(`SELECT id, change, detail, reason, actor_id, created_at FROM intelligence.cluster_changes WHERE cluster_id = $1 ORDER BY id`, [id])).rows;
      return { ...k, explanation: { shared_terms: k.shared_terms, sources, rule: 'observations sharing at least two terms and a third of their terms' }, members, changes };
    }));
  }

  @Post('narratives/:clusterId/review')
  @HttpCode(200)
  @Roles(...DRILL)
  async review(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('clusterId') id: string, @Body() body: unknown) {
    uuidParam('clusterId', id);
    const b = parseBody(NarrativeReview, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const k = await one(c, `SELECT ${CLUSTER} FROM intelligence.narrative_clusters k WHERE k.id = $1 FOR UPDATE`, id);
      if (k.status === 'merged') throw new ApiProblem(409, 'intelligence.invalid_transition', 'A merged cluster is final');
      const change = async (clusterId: string, kind: string, detail: Record<string, unknown>) => c.query(
        `INSERT INTO intelligence.cluster_changes (tenant_id, workspace_id, cluster_id, change, detail, reason) VALUES ($1, $2, $3, $4, $5, $6)`,
        [p.tenantId, k.workspace_id, clusterId, kind, detail, b.reason ?? null]);
      let detail: Record<string, unknown> = {};
      let created: string | null = null;
      if (b.action === 'confirm') {
        await c.query(`UPDATE intelligence.narrative_clusters SET status = 'confirmed' WHERE id = $1`, [id]);
        await change(id, 'confirmed', { from: k.status });
      } else if (b.action === 'rename') {
        await c.query('UPDATE intelligence.narrative_clusters SET label = $2 WHERE id = $1', [id, b.label!]);
        detail = { from: k.label, to: b.label };
        await change(id, 'renamed', detail);
      } else if (b.action === 'reject') {
        await c.query(`UPDATE intelligence.narrative_clusters SET status = 'rejected' WHERE id = $1`, [id]);
        await change(id, 'rejected', { from: k.status });
      } else if (b.action === 'merge') {
        const intoId = b.into_cluster_id!;
        if (intoId === id) throw Problems.validation([{ field: '/into_cluster_id', message: 'is the cluster itself' }]);
        const into = (await c.query(`SELECT id, status FROM intelligence.narrative_clusters WHERE id = $1 AND workspace_id = $2`, [intoId, k.workspace_id])).rows[0];
        if (!into || into.status === 'merged' || into.status === 'rejected') throw new ApiProblem(409, 'intelligence.cluster_invalid', 'Merge into an open cluster of the workspace');
        const moved = (await c.query('UPDATE intelligence.cluster_members SET cluster_id = $2 WHERE cluster_id = $1', [id, intoId])).rowCount ?? 0;
        await c.query(`UPDATE intelligence.narrative_clusters SET status = 'merged', merged_into = $2 WHERE id = $1`, [id, intoId]);
        await c.query('SELECT intelligence.recount_cluster($1), intelligence.recount_cluster($2)', [id, intoId]);
        detail = { into_cluster_id: intoId, observations: moved };
        await change(id, 'merged', detail);
        await change(intoId, 'merged', { from_cluster_id: id, observations: moved });
      } else {
        const members = (await c.query('SELECT observation_id FROM intelligence.cluster_members WHERE cluster_id = $1 AND observation_id = ANY ($2::uuid[])',
          [id, b.observation_ids!])).rows.map((r) => r.observation_id as string);
        if (members.length !== new Set(b.observation_ids!).size) throw Problems.validation([{ field: '/observation_ids', message: 'names observations that are not in the cluster' }]);
        created = (await c.query(`INSERT INTO intelligence.narrative_clusters (tenant_id, workspace_id, label, status, shared_terms, first_seen, last_seen)
          VALUES ($1, $2, $3, 'confirmed', $4, now(), now()) RETURNING id`, [p.tenantId, k.workspace_id, b.label, k.shared_terms])).rows[0].id as string;
        await c.query('UPDATE intelligence.cluster_members SET cluster_id = $2 WHERE cluster_id = $1 AND observation_id = ANY ($3::uuid[])', [id, created, members]);
        await c.query('SELECT intelligence.recount_cluster($1), intelligence.recount_cluster($2)', [id, created]);
        detail = { new_cluster_id: created, observations: members.length };
        await change(id, 'split', detail);
        await change(created, 'created', { split_from: id, observations: members.length });
      }
      await auditCustomer(c, req, p, { action: `intelligence.narrative.${b.action === 'confirm' ? 'confirmed' : b.action === 'rename' ? 'renamed'
          : b.action === 'reject' ? 'rejected' : b.action === 'merge' ? 'merged' : 'split'}`, objectType: 'narrative_cluster', objectId: id, workspaceId: k.workspace_id,
        details: { ...detail, reason: b.reason ?? null },
        event: { type: 'intelligence.narrative.reviewed', aggregateId: id, payload: { cluster_id: id, action: b.action, ...(created ? { new_cluster_id: created } : {}) } } });
      return one(c, `SELECT ${CLUSTER} FROM intelligence.narrative_clusters k WHERE k.id = $1`, id);
    }));
  }

  // ---------------------------------------------------------------- coordination signals (off by default)
  @Get('coordination-signals')
  @Roles(...SIGNAL_READERS)
  async signals(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['open', 'reviewed', 'dismissed'].includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a status' }]);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${SIGNAL} FROM intelligence.coordination_signals g WHERE ($1::uuid IS NULL OR g.id > $1::uuid) AND ($2::text IS NULL OR g.status = $2)
        ORDER BY g.id LIMIT $3`, [after, status, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('coordination-signals/:signalId/review')
  @HttpCode(200)
  @Roles('analyst')
  async reviewSignal(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('signalId') id: string, @Body() body: unknown) {
    uuidParam('signalId', id);
    const b = parseBody(SignalReview, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const g = await one(c, `SELECT ${SIGNAL} FROM intelligence.coordination_signals g WHERE g.id = $1`, id);
      if (g.status !== 'open') throw new ApiProblem(409, 'intelligence.invalid_transition', 'The signal has been reviewed already');
      await c.query('UPDATE intelligence.coordination_signals SET status = $2, review_note = $3 WHERE id = $1', [id, b.status, b.note ?? null]);
      await auditCustomer(c, req, p, { action: `intelligence.coordination_signal.${b.status}`, objectType: 'coordination_signal', objectId: id, workspaceId: g.workspace_id,
        details: { signal_type: g.signal_type, note: b.note ?? null } });
      return one(c, `SELECT ${SIGNAL} FROM intelligence.coordination_signals g WHERE g.id = $1`, id);
    }));
  }

  // ---------------------------------------------------------------- source credibility
  @Get('sources/:sourceId/credibility')
  @Roles(...SOURCE_READERS)
  async credibility(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('sourceId') id: string) {
    uuidParam('sourceId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.sources WHERE id = $1', id);
      const current = (await c.query('SELECT * FROM intelligence.current_credibility($1)', [id])).rows[0];
      const history = (await c.query(`SELECT id, method, score, reasons, reason, actor_id, created_at FROM intelligence.source_credibility WHERE source_id = $1
        ORDER BY id DESC LIMIT 100`, [id])).rows;
      return { source_id: id, ...current, history };
    }));
  }

  /** An analyst's override of the computed score (score null clears it), with a reason; the computed history is kept beside it. */
  @Post('sources/:sourceId/credibility-override')
  @HttpCode(200)
  @Roles('analyst')
  async override(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('sourceId') id: string, @Body() body: unknown) {
    uuidParam('sourceId', id);
    const b = parseBody(CredibilityOverride, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const s = await one(c, 'SELECT id, workspace_id FROM intelligence.sources WHERE id = $1', id);
      await c.query(`INSERT INTO intelligence.source_credibility (tenant_id, workspace_id, source_id, method, score, reason) VALUES ($1, $2, $3, $4, $5, $6)`,
        [p.tenantId, s.workspace_id, id, b.score === null ? 'override_cleared' : 'override', b.score, b.reason]);
      await auditCustomer(c, req, p, { action: b.score === null ? 'intelligence.source.credibility_override_cleared' : 'intelligence.source.credibility_overridden',
        objectType: 'intelligence_source', objectId: id, workspaceId: s.workspace_id, details: { score: b.score, reason: b.reason } });
      const current = (await c.query('SELECT * FROM intelligence.current_credibility($1)', [id])).rows[0];
      return { source_id: id, ...current, history: [] };
    }));
  }

  // ---------------------------------------------------------------- watchlists
  @Get('watchlists')
  @Roles(...WATCH_READERS)
  async watchlists(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${WATCHLIST} FROM intelligence.watchlists w WHERE ($1::uuid IS NULL OR w.id > $1::uuid) ORDER BY w.id LIMIT $2`, [after, limit + 1])).rows);
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  @Post('watchlists')
  @Roles(...DRILL)
  async createWatchlist(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(WatchlistCreate, body);
    if (!p.workspaceId) throw Problems.validation([{ field: 'X-Workspace-Id', message: 'a watchlist belongs to a workspace: name one' }]);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO intelligence.watchlists (tenant_id, workspace_id, name, description, alert_severity) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [p.tenantId, p.workspaceId, b.name, b.description ?? null, b.alert_severity ?? null])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.watchlist.created', objectType: 'watchlist', objectId: id, workspaceId: p.workspaceId,
        details: { alert_severity: b.alert_severity ?? null } });
      return one(c, `SELECT ${WATCHLIST} FROM intelligence.watchlists w WHERE w.id = $1`, id);
    }));
  }

  @Patch('watchlists/:watchlistId')
  @Roles(...DRILL)
  async updateWatchlist(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('watchlistId') id: string, @Body() body: unknown) {
    uuidParam('watchlistId', id);
    const b = parseBody(WatchlistUpdate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const w = await one(c, `SELECT ${WATCHLIST} FROM intelligence.watchlists w WHERE w.id = $1`, id);
      if (w.status === 'retired') throw new ApiProblem(409, 'intelligence.invalid_transition', 'The watchlist is retired');
      await c.query(`UPDATE intelligence.watchlists SET name = COALESCE($2, name), description = CASE WHEN $3::boolean THEN $4 ELSE description END,
          alert_severity = CASE WHEN $5::boolean THEN $6 ELSE alert_severity END, status = COALESCE($7, status), retire_reason = COALESCE($8, retire_reason) WHERE id = $1`,
        [id, b.name ?? null, b.description !== undefined, b.description ?? null, b.alert_severity !== undefined, b.alert_severity ?? null, b.status ?? null,
         b.status ? b.reason : null]);
      await auditCustomer(c, req, p, { action: b.status ? 'intelligence.watchlist.retired' : 'intelligence.watchlist.updated', objectType: 'watchlist', objectId: id,
        workspaceId: w.workspace_id, details: { changed: Object.keys(b), reason: b.reason ?? null } });
      return one(c, `SELECT ${WATCHLIST} FROM intelligence.watchlists w WHERE w.id = $1`, id);
    }));
  }

  @Get('watchlists/:watchlistId/entries')
  @Roles(...WATCH_READERS)
  async entries(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('watchlistId') id: string) {
    uuidParam('watchlistId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.watchlists WHERE id = $1', id);
      return (await c.query(`SELECT ${ENTRY} FROM intelligence.watchlist_entries e WHERE e.watchlist_id = $1 ORDER BY e.removed_at NULLS FIRST, e.created_at LIMIT 500`,
        [id])).rows;
    }), { nextCursor: null });
  }

  /** Topics, terms and official accounts; a private individual only by a case investigator, under an active legal authorisation that permits it. */
  @Post('watchlists/:watchlistId/entries')
  @Roles(...DRILL)
  async addEntry(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('watchlistId') id: string, @Body() body: unknown) {
    uuidParam('watchlistId', id);
    const b = parseBody(EntryCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const w = await one(c, 'SELECT id, workspace_id FROM intelligence.watchlists WHERE id = $1', id);
      const eid = (await c.query(`INSERT INTO intelligence.watchlist_entries (tenant_id, workspace_id, watchlist_id, entry_type, value, source_id, authorisation_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [p.tenantId, w.workspace_id, id, b.entry_type, b.value, b.source_id ?? null, b.authorisation_id ?? null])).rows[0].id;
      // The audit records that an individual was added and under which authorisation, never the name.
      await auditCustomer(c, req, p, { action: 'intelligence.watchlist.entry_added', objectType: 'watchlist', objectId: id, workspaceId: w.workspace_id,
        details: { entry_id: eid, entry_type: b.entry_type, authorisation_id: b.authorisation_id ?? null, source_id: b.source_id ?? null } });
      return one(c, `SELECT ${ENTRY} FROM intelligence.watchlist_entries e WHERE e.id = $1`, eid);
    }));
  }

  @Post('watchlist-entries/:entryId/removal')
  @HttpCode(200)
  @Roles(...DRILL)
  async removeEntry(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('entryId') id: string) {
    uuidParam('entryId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const e = await one(c, 'SELECT id, workspace_id, watchlist_id, entry_type, removed_at FROM intelligence.watchlist_entries WHERE id = $1', id);
      if (e.removed_at) throw new ApiProblem(409, 'intelligence.invalid_transition', 'The entry has been removed already');
      await c.query('UPDATE intelligence.watchlist_entries SET removed_at = now() WHERE id = $1', [id]);
      await auditCustomer(c, req, p, { action: 'intelligence.watchlist.entry_removed', objectType: 'watchlist', objectId: e.watchlist_id, workspaceId: e.workspace_id,
        details: { entry_id: id, entry_type: e.entry_type } });
      return one(c, `SELECT ${ENTRY} FROM intelligence.watchlist_entries e WHERE e.id = $1`, id);
    }));
  }

  @Get('watchlists/:watchlistId/hits')
  @Roles(...WATCH_READERS)
  async hits(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('watchlistId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('watchlistId', id);
    const { limit, after } = parsePage(q);
    const rows = await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.watchlists WHERE id = $1', id);
      return (await c.query(`SELECT h.id, h.watchlist_id, h.entry_id, e.entry_type, h.observation_id, h.alert_id, h.created_at FROM intelligence.watchlist_hits h
          JOIN intelligence.watchlist_entries e ON e.id = h.entry_id WHERE h.watchlist_id = $1 AND ($2::uuid IS NULL OR h.id > $2::uuid) ORDER BY h.id LIMIT $3`,
        [id, after, limit + 1])).rows;
    });
    const { page, nextCursor } = pageOf(rows, limit, (r) => r.id);
    return envelope(req, page, { nextCursor });
  }

  // ---------------------------------------------------------------- switches
  @Get('features')
  @Roles(...FEATURE_READERS)
  async features(@Req() req: Request, @CurrentPrincipal() p: Principal) {
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) =>
      (await c.query(`SELECT intelligence.feature_state(f) AS s FROM unnest($1::text[]) f`, [FEATURES])).rows.map((r) => r.s)), { nextCursor: null });
  }

  /**
   * A tenant owner switches coordinated-activity detection or machine
   * translation on or off, with a reason (audited). Coordinated-activity
   * detection is switched on only where the approved intelligence-law
   * profile of the tenant's country permits it (403 otherwise).
   */
  @Put('features/:featureCode')
  @Roles('tenant_owner')
  async setFeature(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('featureCode') code: string, @Body() body: unknown) {
    if (!(FEATURES as readonly string[]).includes(code)) throw Problems.notFound();
    const b = parseBody(FeatureSet, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const s = (await c.query('SELECT intelligence.set_feature($1, $2, $3) AS s', [code, b.enabled, b.reason])).rows[0].s;
      await auditCustomer(c, req, p, { action: b.enabled ? 'intelligence.feature.enabled' : 'intelligence.feature.disabled', objectType: 'intelligence_feature',
        objectId: null, details: { feature: code, reason: b.reason, in_effect: s.enabled },
        event: { type: 'intelligence.feature.changed', aggregateId: p.tenantId, payload: { feature: code, enabled: b.enabled, in_effect: s.enabled } } });
      return s;
    }));
  }
}
