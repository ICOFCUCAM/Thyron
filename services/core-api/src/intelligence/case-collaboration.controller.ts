import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { checkCapacity } from '../commercial/capacity';
import { DbService, type DbContext } from '../db/db.service';
import { envelope } from '../http/envelope';
import { isUuid } from '../http/pagination';
import { ApiProblem, Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { AchContent, KacContent, scoreAch, scoreKac } from './analytic-techniques';
import { EVIDENCE_SETTINGS, EVIDENCE_STORE, parseRef, readObject, readUpload, recordStoredObject, type EvidenceSettings, type EvidenceStore } from './evidence-store';
import { contentHeaders, sniffMediaType } from './media-type';

const CASE_TYPES = ['threat_assessment', 'disinformation', 'crime_intelligence', 'public_safety', 'compliance', 'other'] as const;
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const key = z.string().regex(/^[a-z][a-z0-9_]{1,60}$/, 'must be a lower-case key');
const date = z.iso.date();

const TemplateItem = z.strictObject({ item_key: key, label: text(3, 500), guidance: text(1, 2000).optional(), required: z.boolean().default(true) });
const TemplateCreate = z.strictObject({
  workspace_id: z.guid(), case_type: z.enum(CASE_TYPES), name: text(3, 200), description: text(1, 2000).optional(),
  /** A new version of an active template: the name is kept, the version numbered by the database, the old one retired on activation. */
  supersedes: z.guid().optional(),
  items: z.array(TemplateItem).min(1).max(200),
}).refine((b) => new Set(b.items.map((i) => i.item_key)).size === b.items.length, { path: ['items'], message: 'item keys must be unique' });
const ChecklistAdd = z.strictObject({ item_key: key, label: text(3, 500), guidance: text(1, 2000).optional(), required: z.boolean().default(false) });
const ChecklistChange = z.strictObject({ status: z.enum(['open', 'done', 'not_applicable']), note: text(1, 2000).optional() })
  .refine((b) => b.status === 'done' || b.note !== undefined, { path: ['note'], message: 'marking not applicable or reopening gives a note' });
const NoteCreate = z.strictObject({
  body: text(1, 20000), parent_id: z.guid().optional(), mentions: z.array(z.guid()).max(20).default([]),
  attachments: z.array(z.strictObject({ upload_ref: z.string().max(200), file_name: text(1, 255) })).max(10).default([]),
  /** Accepting an AI suggestion into the case: an approved case task of this case (migration 0047). */
  ai_task_id: z.guid().optional(),
});
const Retraction = z.strictObject({ reason: text(5, 2000) });
const TaskCreate = z.strictObject({
  title: text(3, 300), description: text(1, 4000).optional(), assignee_id: z.guid().optional(), due_on: date.optional(),
  priority: z.enum(['low', 'normal', 'high']).default('normal'),
});
const TaskChange = z.strictObject({
  title: text(3, 300).optional(), description: text(1, 4000).nullable().optional(), assignee_id: z.guid().nullable().optional(), due_on: date.nullable().optional(),
  priority: z.enum(['low', 'normal', 'high']).optional(), status: z.enum(['open', 'in_progress', 'done', 'cancelled']).optional(), reason: text(5, 2000).optional(),
}).refine((b) => Object.keys(b).some((k) => k !== 'reason'), 'names a change');
const AnalysisCreate = z.strictObject({ technique: z.enum(['competing_hypotheses', 'key_assumptions']), title: text(3, 300), content: z.unknown().optional() });
const VersionCreate = z.strictObject({ content: z.unknown(), note: text(1, 2000).optional() });

const TEMPLATE = 't.id, t.workspace_id, t.case_type, t.name, t.description, t.version, t.supersedes, t.status, t.created_by, t.created_at, t.activated_by, t.activated_at, t.retired_at';
const ITEM = 'i.id, i.position, i.item_key, i.label, i.guidance, i.required';
const CHECK = `k.id, k.case_id, k.template_id, k.template_version, k.position, k.item_key, k.label, k.guidance, k.required, k.status, k.note, k.completed_by, k.completed_at,
  k.added_by, k.created_at, k.updated_at`;
const NOTE = `n.id, n.case_id, n.parent_id, n.body, n.author_id, n.ai_task_id, n.created_at, n.retracted_by, n.retracted_at, n.retract_reason,
  COALESCE((SELECT json_agg(m.user_id ORDER BY m.user_id) FROM intelligence.case_note_mentions m WHERE m.note_id = n.id), '[]') AS mentions,
  COALESCE((SELECT json_agg(json_build_object('id', a.id, 'file_name', a.file_name, 'media_type', a.media_type, 'sha256', a.sha256, 'size_bytes', a.size_bytes)
    ORDER BY a.created_at, a.id) FROM intelligence.case_note_attachments a WHERE a.note_id = n.id), '[]') AS attachments`;
const TASK = `t.id, t.case_id, t.title, t.description, t.assignee_id, t.due_on::text AS due_on, t.priority, t.status, t.status_reason, t.created_by, t.created_at,
  t.completed_by, t.completed_at, t.updated_at`;
const ANALYSIS = 'a.id, a.case_id, a.technique, a.title, a.current_version, a.status, a.created_by, a.created_at, a.finalised_by, a.finalised_at, a.updated_at';
const VERSION = 'v.id, v.analysis_id, v.version, v.content, v.content_sha256, v.computed, v.note, v.created_by, v.created_at';

/** Everyone who may hold a case grant (as in CasesController); the database's need-to-know decides what each sees. */
const CASE_ROLES = ['case_investigator', 'evidence_custodian', 'analyst', 'incident_coordinator'];
const TEMPLATE_KEEPERS = ['case_investigator', 'client_admin', 'tenant_owner'];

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
const caseOf = (c: PoolClient, id: string) => one(c, 'SELECT id, workspace_id, status FROM intelligence.cases WHERE id = $1', id);

/**
 * Case templates and checklists, analyst notes with mentions, threads and
 * attachments, tasks, and structured analytic techniques (M21, review items
 * 136 and 146; migration 0045). The database decides who may do what, keeps
 * every history append-only and hides each case from those without need to
 * know; this layer validates, computes analytic scores, audits and emits
 * the events the notifications service sends (mentions, assignments).
 */
@Controller('api/v1/intelligence')
export class CaseCollaborationController {
  constructor(private readonly db: DbService, @Inject(EVIDENCE_STORE) private readonly store: EvidenceStore,
              @Inject(EVIDENCE_SETTINGS) private readonly settings: EvidenceSettings) {}

  // ---------------------------------------------------------------- templates
  @Post('case-templates')
  @Roles(...TEMPLATE_KEEPERS)
  async createTemplate(@Req() req: Request, @CurrentPrincipal() p: Principal, @Body() body: unknown) {
    const b = parseBody(TemplateCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const id = (await c.query(`INSERT INTO intelligence.case_templates (tenant_id, workspace_id, case_type, name, description, supersedes, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [p.tenantId, b.workspace_id, b.case_type, b.name, b.description ?? null, b.supersedes ?? null, p.userId])).rows[0].id;
      let pos = 1;
      for (const i of b.items) {
        await c.query(`INSERT INTO intelligence.case_template_items (tenant_id, workspace_id, template_id, position, item_key, label, guidance, required)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [p.tenantId, b.workspace_id, id, pos++, i.item_key, i.label, i.guidance ?? null, i.required]);
      }
      await auditCustomer(c, req, p, { action: 'intelligence.case_template.created', objectType: 'case_template', objectId: id, workspaceId: b.workspace_id,
        details: { case_type: b.case_type, name: b.name, items: b.items.length, supersedes: b.supersedes ?? null } });
      return this.template(c, id);
    }));
  }

  @Get('case-templates')
  @Roles(...CASE_ROLES, 'client_admin', 'tenant_owner')
  async templates(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const type = q.case_type === undefined ? null : String(q.case_type);
    if (type !== null && !(CASE_TYPES as readonly string[]).includes(type)) throw Problems.validation([{ field: '/case_type', message: 'is not a case type' }]);
    const status = q.status === undefined ? null : String(q.status);
    if (status !== null && !['draft', 'active', 'retired'].includes(status)) throw Problems.validation([{ field: '/status', message: 'is not a status' }]);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${TEMPLATE}, (SELECT count(*)::int FROM intelligence.case_template_items i WHERE i.template_id = t.id) AS item_count
         FROM intelligence.case_templates t WHERE ($1::text IS NULL OR t.case_type = $1) AND ($2::text IS NULL OR t.status = $2)
        ORDER BY t.case_type, t.name, t.version LIMIT 500`, [type, status])).rows));
  }

  @Get('case-templates/:templateId')
  @Roles(...CASE_ROLES, 'client_admin', 'tenant_owner')
  async getTemplate(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('templateId') id: string) {
    uuidParam('templateId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => this.template(c, id)));
  }

  /** Activates a draft (it then never changes) or retires an active template. Cases opened from it keep their checklist. */
  @Post('case-templates/:templateId/status')
  @HttpCode(200)
  @Roles(...TEMPLATE_KEEPERS)
  async templateStatus(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('templateId') id: string, @Body() body: unknown) {
    uuidParam('templateId', id);
    const b = parseBody(z.strictObject({ status: z.enum(['active', 'retired']) }), body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const before = await one(c, `SELECT ${TEMPLATE} FROM intelligence.case_templates t WHERE t.id = $1`, id);
      await c.query('UPDATE intelligence.case_templates SET status = $2 WHERE id = $1', [id, b.status]);
      await auditCustomer(c, req, p, { action: b.status === 'active' ? 'intelligence.case_template.activated' : 'intelligence.case_template.retired',
        objectType: 'case_template', objectId: id, workspaceId: before.workspace_id, details: { from: before.status, version: before.version } });
      return this.template(c, id);
    }));
  }

  private async template(c: PoolClient, id: string) {
    const t = await one(c, `SELECT ${TEMPLATE} FROM intelligence.case_templates t WHERE t.id = $1`, id);
    t.items = (await c.query(`SELECT ${ITEM} FROM intelligence.case_template_items i WHERE i.template_id = $1 ORDER BY i.position`, [id])).rows;
    return t;
  }

  // ---------------------------------------------------------------- checklist
  @Get('cases/:caseId/checklist')
  @Roles(...CASE_ROLES, 'auditor')
  async checklist(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string) {
    uuidParam('caseId', caseId);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await caseOf(c, caseId);
      return (await c.query(`SELECT ${CHECK} FROM intelligence.case_checklist_items k WHERE k.case_id = $1 ORDER BY k.position`, [caseId])).rows;
    }));
  }

  @Post('cases/:caseId/checklist')
  @Roles(...CASE_ROLES)
  async addChecklistItem(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Body() body: unknown) {
    uuidParam('caseId', caseId);
    const b = parseBody(ChecklistAdd, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cs = await caseOf(c, caseId);
      const id = (await c.query(`INSERT INTO intelligence.case_checklist_items (tenant_id, workspace_id, case_id, item_key, label, guidance, required, position)
        VALUES ($1, $2, $3, $4, $5, $6, $7, 1) RETURNING id`, [p.tenantId, cs.workspace_id, caseId, b.item_key, b.label, b.guidance ?? null, b.required])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.case_checklist.item_added', objectType: 'case_checklist_item', objectId: id, workspaceId: cs.workspace_id,
        details: { case_id: caseId, item_key: b.item_key, required: b.required } });
      return one(c, `SELECT ${CHECK} FROM intelligence.case_checklist_items k WHERE k.id = $1`, id);
    }));
  }

  /** Completes, marks not applicable (with a note) or reopens (with a note) an item; each change is in the item's history. */
  @Patch('checklist-items/:itemId')
  @Roles(...CASE_ROLES)
  async changeChecklistItem(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('itemId') id: string, @Body() body: unknown) {
    uuidParam('itemId', id);
    const b = parseBody(ChecklistChange, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const before = await one(c, `SELECT ${CHECK}, k.workspace_id FROM intelligence.case_checklist_items k WHERE k.id = $1`, id);
      await c.query('UPDATE intelligence.case_checklist_items SET status = $2, note = $3 WHERE id = $1', [id, b.status, b.note ?? before.note]);
      await auditCustomer(c, req, p, { action: 'intelligence.case_checklist.item_changed', objectType: 'case_checklist_item', objectId: id, workspaceId: before.workspace_id,
        details: { case_id: before.case_id, item_key: before.item_key, from: before.status, to: b.status } });
      return one(c, `SELECT ${CHECK} FROM intelligence.case_checklist_items k WHERE k.id = $1`, id);
    }));
  }

  @Get('checklist-items/:itemId/history')
  @Roles(...CASE_ROLES, 'auditor')
  async checklistHistory(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('itemId') id: string) {
    uuidParam('itemId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.case_checklist_items WHERE id = $1', id);
      return (await c.query(`SELECT h.id::text AS id, h.from_status, h.to_status, h.note, h.actor_id, h.occurred_at FROM intelligence.case_checklist_history h
        WHERE h.item_id = $1 ORDER BY h.id`, [id])).rows;
    }));
  }

  // ---------------------------------------------------------------- notes
  @Get('cases/:caseId/notes')
  @Roles(...CASE_ROLES, 'auditor')
  async notes(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string) {
    uuidParam('caseId', caseId);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await caseOf(c, caseId);
      return (await c.query(`SELECT ${NOTE} FROM intelligence.case_notes n WHERE n.case_id = $1 ORDER BY COALESCE(n.parent_id, n.id), n.parent_id NULLS FIRST, n.created_at
        LIMIT 1000`, [caseId])).rows;
    }));
  }

  /** A file for a note, stored write-once in the tenant's store (contributors to the case only). */
  @Post('cases/:caseId/note-uploads')
  @Roles(...CASE_ROLES)
  async noteUpload(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string) {
    uuidParam('caseId', caseId);
    await this.db.withContext(ctxOf(p), async (c) => {
      await caseOf(c, caseId);
      const ok = (await c.query(`SELECT security.case_access_at_least($1, 'contribute') AS ok`, [caseId])).rows[0].ok;
      if (!ok) throw new ApiProblem(403, 'intelligence.not_permitted', 'Only a contributor to the case attaches files');
    });
    const bytes = await readUpload(req, this.settings.maxBytes);
    await this.db.withContext(ctxOf(p), (c) => checkCapacity(c, req.res ?? null, p.tenantId, 'storage_gb', bytes.length / 1e9));
    const o = await this.store.put(p.tenantId, bytes, { purpose: 'evidence' });
    await this.db.withContext(ctxOf(p), (c) => recordStoredObject(c, p.tenantId, this.store.backend, 'evidence', o));
    return envelope(req, { upload_ref: o.ref, sha256: o.sha256, size_bytes: o.size, media_type: sniffMediaType(bytes) });
  }

  @Post('cases/:caseId/notes')
  @Roles(...CASE_ROLES)
  async createNote(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Body() body: unknown) {
    uuidParam('caseId', caseId);
    const b = parseBody(NoteCreate, body);
    const files: { ref: string; sha256: string; size: number; media: string; name: string }[] = [];
    for (const a of b.attachments) {
      const hash = parseRef(p.tenantId, a.upload_ref);
      if (!hash) throw Problems.validation([{ field: '/attachments', message: 'is not an upload of this customer' }]);
      const read = await readObject(this.store, p.tenantId, a.upload_ref);
      if (!read.bytes || read.sha256 !== hash) throw new ApiProblem(422, 'evidence.upload_missing', 'No uploaded object has this reference');
      files.push({ ref: a.upload_ref, sha256: hash, size: read.bytes.length, media: sniffMediaType(read.bytes), name: a.file_name });
    }
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cs = await caseOf(c, caseId);
      const id = (await c.query(`INSERT INTO intelligence.case_notes (tenant_id, workspace_id, case_id, parent_id, body, author_id, ai_task_id)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [p.tenantId, cs.workspace_id, caseId, b.parent_id ?? null, b.body, p.userId, b.ai_task_id ?? null])).rows[0].id;
      for (const u of [...new Set(b.mentions)]) {
        await c.query(`INSERT INTO intelligence.case_note_mentions (tenant_id, workspace_id, case_id, note_id, user_id) VALUES ($1, $2, $3, $4, $5)`,
          [p.tenantId, cs.workspace_id, caseId, id, u]);
      }
      for (const f of files) {
        await c.query(`INSERT INTO intelligence.case_note_attachments (tenant_id, workspace_id, case_id, note_id, file_name, media_type, storage_ref, sha256, size_bytes)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [p.tenantId, cs.workspace_id, caseId, id, f.name, f.media, f.ref, f.sha256, f.size]);
      }
      const mentions = [...new Set(b.mentions)];
      await auditCustomer(c, req, p, { action: 'intelligence.case_note.created', objectType: 'case_note', objectId: id, workspaceId: cs.workspace_id,
        details: { case_id: caseId, parent_id: b.parent_id ?? null, mentions: mentions.length, attachments: files.length, ai_task_id: b.ai_task_id ?? null },
        // Mentions are notified (migration 0045's rule): the event carries ids only, never the note's text.
        event: mentions.length > 0 ? { type: 'intelligence.case_note.mentioned', aggregateId: id, payload: { case_id: caseId, note_id: id, mentions: mentions.length } } : undefined });
      return one(c, `SELECT ${NOTE} FROM intelligence.case_notes n WHERE n.id = $1`, id);
    }));
  }

  @Post('case-notes/:noteId/retraction')
  @HttpCode(200)
  @Roles(...CASE_ROLES)
  async retractNote(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('noteId') id: string, @Body() body: unknown) {
    uuidParam('noteId', id);
    const b = parseBody(Retraction, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const n = await one(c, 'SELECT id, case_id, workspace_id FROM intelligence.case_notes WHERE id = $1', id);
      await c.query('UPDATE intelligence.case_notes SET retract_reason = $2 WHERE id = $1', [id, b.reason]);
      await auditCustomer(c, req, p, { action: 'intelligence.case_note.retracted', objectType: 'case_note', objectId: id, workspaceId: n.workspace_id,
        details: { case_id: n.case_id, reason: b.reason } });
      return one(c, `SELECT ${NOTE} FROM intelligence.case_notes n WHERE n.id = $1`, id);
    }));
  }

  /** A note's attachment, served like evidence: restrictive type, nosniff, sandboxing CSP; anything not viewable is a download. */
  @Get('note-attachments/:attachmentId/content')
  @Roles(...CASE_ROLES, 'auditor')
  async attachment(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Param('attachmentId') id: string, @Query() q: Record<string, unknown>) {
    uuidParam('attachmentId', id);
    const a = await this.db.withContext(ctxOf(p), (c) => one(c, 'SELECT id, file_name, media_type, storage_ref, sha256 FROM intelligence.case_note_attachments WHERE id = $1', id));
    const read = await readObject(this.store, p.tenantId, a.storage_ref);
    if (!read.bytes || read.sha256 !== a.sha256) throw new ApiProblem(422, 'evidence.integrity_failure', 'The attachment does not match its registered hash');
    for (const [k, v] of Object.entries(contentHeaders(a.media_type, a.file_name, q.download === 'true'))) res.setHeader(k, v);
    res.status(200).end(read.bytes);
    void req;
  }

  // ---------------------------------------------------------------- tasks
  @Get('cases/:caseId/tasks')
  @Roles(...CASE_ROLES, 'auditor')
  async tasks(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string) {
    uuidParam('caseId', caseId);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await caseOf(c, caseId);
      return (await c.query(`SELECT ${TASK} FROM intelligence.case_tasks t WHERE t.case_id = $1
        ORDER BY (t.status IN ('done', 'cancelled')), t.due_on NULLS LAST, t.created_at LIMIT 500`, [caseId])).rows;
    }));
  }

  /** Tasks across the caller's cases: those assigned to them, with due dates (for the dashboard and the calendar). */
  @Get('case-tasks')
  @Roles(...CASE_ROLES)
  async myTasks(@Req() req: Request, @CurrentPrincipal() p: Principal, @Query() q: Record<string, unknown>) {
    const mine = q.assignee !== 'any';
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await c.query(
      `SELECT ${TASK}, cs.case_number FROM intelligence.case_tasks t JOIN intelligence.cases cs ON cs.id = t.case_id
        WHERE t.status IN ('open', 'in_progress') AND (NOT $1 OR t.assignee_id = $2) ORDER BY t.due_on NULLS LAST, t.created_at LIMIT 500`, [mine, p.userId])).rows));
  }

  @Post('cases/:caseId/tasks')
  @Roles(...CASE_ROLES)
  async createTask(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Body() body: unknown) {
    uuidParam('caseId', caseId);
    const b = parseBody(TaskCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cs = await caseOf(c, caseId);
      const id = (await c.query(`INSERT INTO intelligence.case_tasks (tenant_id, workspace_id, case_id, title, description, assignee_id, due_on, priority, created_by)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [p.tenantId, cs.workspace_id, caseId, b.title, b.description ?? null, b.assignee_id ?? null, b.due_on ?? null, b.priority, p.userId])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'intelligence.case_task.created', objectType: 'case_task', objectId: id, workspaceId: cs.workspace_id,
        details: { case_id: caseId, assignee_id: b.assignee_id ?? null, due_on: b.due_on ?? null, priority: b.priority },
        event: b.assignee_id && b.assignee_id !== p.userId
          ? { type: 'intelligence.case_task.assigned', aggregateId: id, payload: { case_id: caseId, task_id: id, due_on: b.due_on ?? null } } : undefined });
      return one(c, `SELECT ${TASK} FROM intelligence.case_tasks t WHERE t.id = $1`, id);
    }));
  }

  @Patch('case-tasks/:taskId')
  @Roles(...CASE_ROLES)
  async changeTask(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('taskId') id: string, @Body() body: unknown) {
    uuidParam('taskId', id);
    const b = parseBody(TaskChange, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const before = await one(c, `SELECT ${TASK}, t.workspace_id FROM intelligence.case_tasks t WHERE t.id = $1`, id);
      const sets: string[] = [];
      const vals: unknown[] = [id];
      for (const k of ['title', 'description', 'assignee_id', 'due_on', 'priority', 'status'] as const) {
        if (b[k] !== undefined) { vals.push(b[k]); sets.push(`${k} = $${vals.length}`); }
      }
      if (b.reason !== undefined || b.status !== undefined) { vals.push(b.reason ?? null); sets.push(`status_reason = $${vals.length}`); }
      await c.query(`UPDATE intelligence.case_tasks SET ${sets.join(', ')} WHERE id = $1`, vals);
      const after = await one(c, `SELECT ${TASK} FROM intelligence.case_tasks t WHERE t.id = $1`, id);
      const reassigned = b.assignee_id !== undefined && b.assignee_id !== null && b.assignee_id !== before.assignee_id && b.assignee_id !== p.userId;
      await auditCustomer(c, req, p, { action: 'intelligence.case_task.changed', objectType: 'case_task', objectId: id, workspaceId: before.workspace_id,
        details: { case_id: before.case_id, changed: Object.keys(b).filter((k) => k !== 'reason'), from_status: before.status, to_status: after.status },
        event: reassigned ? { type: 'intelligence.case_task.assigned', aggregateId: id, payload: { case_id: before.case_id, task_id: id, due_on: after.due_on } } : undefined });
      return after;
    }));
  }

  @Get('case-tasks/:taskId/history')
  @Roles(...CASE_ROLES, 'auditor')
  async taskHistory(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('taskId') id: string) {
    uuidParam('taskId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await one(c, 'SELECT id FROM intelligence.case_tasks WHERE id = $1', id);
      return (await c.query(`SELECT h.id::text AS id, h.change, h.from_value, h.to_value, h.reason, h.actor_id, h.occurred_at FROM intelligence.case_task_history h
        WHERE h.task_id = $1 ORDER BY h.id`, [id])).rows;
    }));
  }

  // ---------------------------------------------------------------- structured analytic techniques
  @Get('cases/:caseId/analyses')
  @Roles(...CASE_ROLES, 'auditor')
  async analyses(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string) {
    uuidParam('caseId', caseId);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await caseOf(c, caseId);
      return (await c.query(`SELECT ${ANALYSIS} FROM intelligence.case_analyses a WHERE a.case_id = $1 ORDER BY a.created_at, a.id`, [caseId])).rows;
    }));
  }

  @Post('cases/:caseId/analyses')
  @Roles(...CASE_ROLES)
  async createAnalysis(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') caseId: string, @Body() body: unknown) {
    uuidParam('caseId', caseId);
    const b = parseBody(AnalysisCreate, body);
    const first = b.content === undefined ? null : checked(b.technique, b.content);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const cs = await caseOf(c, caseId);
      const id = (await c.query(`INSERT INTO intelligence.case_analyses (tenant_id, workspace_id, case_id, technique, title, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [p.tenantId, cs.workspace_id, caseId, b.technique, b.title, p.userId])).rows[0].id;
      if (first) await this.saveVersion(c, p, { id, workspace_id: cs.workspace_id, case_id: caseId }, first, null);
      await auditCustomer(c, req, p, { action: 'intelligence.case_analysis.created', objectType: 'case_analysis', objectId: id, workspaceId: cs.workspace_id,
        details: { case_id: caseId, technique: b.technique } });
      return this.analysis(c, id);
    }));
  }

  @Get('case-analyses/:analysisId')
  @Roles(...CASE_ROLES, 'auditor')
  async getAnalysis(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('analysisId') id: string) {
    uuidParam('analysisId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), (c) => this.analysis(c, id)));
  }

  /** Saves the next version (the database numbers and hashes it); the scores are computed here, the same way every time. */
  @Post('case-analyses/:analysisId/versions')
  @Roles(...CASE_ROLES)
  async addVersion(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('analysisId') id: string, @Body() body: unknown) {
    uuidParam('analysisId', id);
    const b = parseBody(VersionCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const a = await one(c, 'SELECT id, workspace_id, case_id, technique FROM intelligence.case_analyses WHERE id = $1', id);
      const v = await this.saveVersion(c, p, a, checked(a.technique, b.content), b.note ?? null);
      await auditCustomer(c, req, p, { action: 'intelligence.case_analysis.version_saved', objectType: 'case_analysis', objectId: id, workspaceId: a.workspace_id,
        details: { case_id: a.case_id, version: v.version, content_sha256: v.content_sha256 } });
      return this.analysis(c, id);
    }));
  }

  @Post('case-analyses/:analysisId/finalisation')
  @HttpCode(200)
  @Roles(...CASE_ROLES)
  async finalise(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('analysisId') id: string) {
    uuidParam('analysisId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const a = await one(c, 'SELECT id, workspace_id, case_id, current_version FROM intelligence.case_analyses WHERE id = $1', id);
      await c.query(`UPDATE intelligence.case_analyses SET status = 'final' WHERE id = $1`, [id]);
      await auditCustomer(c, req, p, { action: 'intelligence.case_analysis.finalised', objectType: 'case_analysis', objectId: id, workspaceId: a.workspace_id,
        details: { case_id: a.case_id, version: a.current_version } });
      return this.analysis(c, id);
    }));
  }

  private async saveVersion(c: PoolClient, p: Principal, a: { id: string; workspace_id: string; case_id: string }, v: { content: unknown; computed: unknown }, note: string | null) {
    return (await c.query(`INSERT INTO intelligence.case_analysis_versions (tenant_id, workspace_id, case_id, analysis_id, version, content, content_sha256, computed, note, created_by)
      VALUES ($1, $2, $3, $4, 1, $5, '', $6, $7, $8) RETURNING version, content_sha256`,
      [p.tenantId, a.workspace_id, a.case_id, a.id, JSON.stringify(v.content), JSON.stringify(v.computed), note, p.userId])).rows[0];
  }

  private async analysis(c: PoolClient, id: string) {
    const a = await one(c, `SELECT ${ANALYSIS} FROM intelligence.case_analyses a WHERE a.id = $1`, id);
    a.versions = (await c.query(`SELECT ${VERSION} FROM intelligence.case_analysis_versions v WHERE v.analysis_id = $1 ORDER BY v.version DESC`, [id])).rows;
    return a;
  }
}

function checked(technique: string, content: unknown) {
  if (technique === 'competing_hypotheses') {
    const c = parseBody(AchContent, content);
    return { content: c, computed: scoreAch(c) };
  }
  const c = parseBody(KacContent, content);
  return { content: c, computed: scoreKac(c) };
}
