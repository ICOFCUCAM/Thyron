import { Body, Controller, Get, Inject, Param, Patch, Post, Query, Req, Res, Sse, type MessageEvent } from '@nestjs/common';
import type { Request, Response } from 'express';
import { Observable } from 'rxjs';
import { z } from 'zod';
import { CurrentPrincipal, Roles } from '../auth/decorators';
import type { Principal } from '../auth/principal';
import { DbService } from '../db/db.service';
import { envelope } from '../http/envelope';
import { parsePage } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { auditCustomer } from '../organisation/customer-actions';
import { ctxOf, one, personWatermark, uuidParam } from './common';
import { channelKey, LIVE_CHANNEL, type LiveChannel } from './live';
import { recordWatermark, toCsv, watermarkCsv, watermarkJson } from './watermark';

const text = (min: number, max: number) => z.string().trim().min(min).max(max);
const MessageCreate = z.strictObject({ body: text(1, 4000), mentions: z.array(z.guid()).max(20).optional() });
const MeetingCreate = z.strictObject({ title: text(3, 200), join_url: z.url({ protocol: /^https$/ }).max(2000), starts_at: z.iso.datetime({ offset: true }),
  ends_at: z.iso.datetime({ offset: true }).optional() });
const MeetingUpdate = z.strictObject({ status: z.enum(['held', 'cancelled']) });
const MinutesCreate = z.strictObject({ body: text(1, 20000) });

/** Who follows an incident's channel, and who writes in it (the database adds need to know: the incident must be visible to them). */
const INCIDENT_READERS = ['incident_coordinator', 'analyst', 'auditor', 'case_investigator', 'compliance_officer', 'tenant_owner'];
const INCIDENT_WRITERS = ['incident_coordinator', 'analyst', 'case_investigator'];
/** A case's channel: its team (the database checks the case's access grants; contribute to write). */
const CASE_READERS = ['case_investigator', 'evidence_custodian', 'analyst', 'auditor', 'compliance_officer'];
const CASE_WRITERS = ['case_investigator', 'evidence_custodian', 'analyst'];
const MESSAGE = 'm.id, m.incident_id, m.case_id, m.author_id, u.display_name AS author_name, m.author_kind, m.body, m.mentions, m.created_at';

type Subject = 'incident' | 'case';

/**
 * The recorded team channel of an incident and of a case, live (M21;
 * review item 187), and an incident's meeting links and minutes (item
 * 188). Messages are a record: never edited or deleted, kept as long as
 * their incident or case (migration 0054); guests never see them. Live
 * updates go out through LiveChannel, carrying only the message id.
 */
@Controller('api/v1/intelligence')
export class CollaborationController {
  constructor(private readonly db: DbService, @Inject(LIVE_CHANNEL) private readonly live: LiveChannel) {}

  private async list(req: Request, p: Principal, subject: Subject, id: string, q: Record<string, unknown>) {
    uuidParam(`${subject}Id`, id);
    const { limit } = parsePage(q);
    const since = q.since === undefined ? null : String(q.since);
    if (since !== null && Number.isNaN(Date.parse(since))) throw Problems.validation([{ field: '/since', message: 'must be a date-time' }]);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      await this.visible(c, subject, id);
      const rows = (await c.query(`SELECT ${MESSAGE} FROM intelligence.channel_messages m LEFT JOIN identity.users u ON u.id = m.author_id
        WHERE m.${subject}_id = $1 AND ($2::timestamptz IS NULL OR m.created_at > $2) ORDER BY m.created_at, m.id LIMIT $3`, [id, since, limit])).rows;
      return rows;
    }));
  }

  private async visible(c: import('pg').PoolClient, subject: Subject, id: string) {
    await one(c, subject === 'incident' ? 'SELECT 1 FROM intelligence.incidents WHERE id = $1' : 'SELECT 1 FROM intelligence.cases WHERE id = $1 AND security.has_case_access(id)', id);
  }

  private async post(req: Request, p: Principal, subject: Subject, id: string, body: unknown) {
    uuidParam(`${subject}Id`, id);
    const b = parseBody(MessageCreate, body);
    const out = await this.db.withContext(ctxOf(p), async (c) => {
      const ws = (await one<{ workspace_id: string }>(c, subject === 'incident' ? 'SELECT workspace_id FROM intelligence.incidents WHERE id = $1'
        : 'SELECT workspace_id FROM intelligence.cases WHERE id = $1', id)).workspace_id;
      const mid = (await c.query(`INSERT INTO intelligence.channel_messages (tenant_id, workspace_id, ${subject}_id, author_id, body, mentions)
        VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`, [p.tenantId, ws, id, p.userId, b.body, b.mentions ?? []])).rows[0].id as string;
      await auditCustomer(c, req, p, { action: 'collaboration.channel.message_posted', objectType: `${subject}_channel`, objectId: id, workspaceId: ws,
        details: { message_id: mid, mentions: (b.mentions ?? []).length } });
      return one(c, `SELECT ${MESSAGE} FROM intelligence.channel_messages m LEFT JOIN identity.users u ON u.id = m.author_id WHERE m.id = $1`, mid);
    });
    this.live.publish({ channel: channelKey(p.tenantId, subject, id), kind: 'message', id: String(out.id), at: new Date().toISOString() });
    return envelope(req, out);
  }

  /** Opens the live stream after checking the person may see the channel; events carry ids only. */
  private async stream(p: Principal, subject: Subject, id: string): Promise<Observable<MessageEvent>> {
    uuidParam(`${subject}Id`, id);
    await this.db.withContext(ctxOf(p), (c) => this.visible(c, subject, id));
    return new Observable<MessageEvent>((sub) => {
      const off = this.live.subscribe(channelKey(p.tenantId, subject, id), (e) => sub.next({ type: 'message', id: e.id, data: { id: e.id, at: e.at } }));
      sub.next({ type: 'ready', data: { at: new Date().toISOString() } });
      const beat = setInterval(() => sub.next({ type: 'heartbeat', data: { at: new Date().toISOString() } }), 25_000);
      beat.unref();
      return () => { off(); clearInterval(beat); };
    });
  }

  private async export(req: Request, res: Response, p: Principal, subject: Subject, id: string, format: unknown) {
    uuidParam(`${subject}Id`, id);
    if (format !== 'csv' && format !== 'json') throw Problems.validation([{ field: '/format', message: 'csv or json' }]);
    const w = personWatermark(p);
    const { content, type } = await this.db.withContext(ctxOf(p), async (c) => {
      await this.visible(c, subject, id);
      const rows = (await c.query(`SELECT ${MESSAGE} FROM intelligence.channel_messages m LEFT JOIN identity.users u ON u.id = m.author_id
        WHERE m.${subject}_id = $1 ORDER BY m.created_at, m.id LIMIT 20000`, [id])).rows;
      const content = format === 'csv'
        ? watermarkCsv(toCsv(['id', 'created_at', 'author_name', 'author_kind', 'body', 'mentions'], rows), w)
        : JSON.stringify(watermarkJson({ subject, subject_id: id, messages: rows }, w));
      const ws = (await one<{ workspace_id: string }>(c, `SELECT workspace_id FROM intelligence.${subject === 'incident' ? 'incidents' : 'cases'} WHERE id = $1`, id)).workspace_id;
      const sha = await recordWatermark(c, { tenantId: p.tenantId, workspaceId: ws, w, objectType: `${subject}_channel`, objectId: id, format, content });
      await auditCustomer(c, req, p, { action: 'collaboration.channel.exported', objectType: `${subject}_channel`, objectId: id, workspaceId: ws,
        details: { format, messages: rows.length, sha256: sha } });
      return { content, type: format === 'csv' ? 'text/csv; charset=utf-8' : 'application/json' };
    });
    res.setHeader('content-type', type);
    res.setHeader('content-disposition', `attachment; filename="${subject}-${id}-channel.${format}"`);
    res.send(content);
  }

  // ---------------------------------------------------------------- incidents
  @Get('incidents/:incidentId/channel')
  @Roles(...INCIDENT_READERS)
  incidentChannel(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('incidentId') id: string, @Query() q: Record<string, unknown>) {
    return this.list(req, p, 'incident', id, q);
  }

  @Post('incidents/:incidentId/channel')
  @Roles(...INCIDENT_WRITERS)
  postToIncident(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('incidentId') id: string, @Body() body: unknown) {
    return this.post(req, p, 'incident', id, body);
  }

  @Sse('incidents/:incidentId/channel/stream')
  @Roles(...INCIDENT_READERS)
  incidentStream(@CurrentPrincipal() p: Principal, @Param('incidentId') id: string) {
    return this.stream(p, 'incident', id);
  }

  @Get('incidents/:incidentId/channel/export')
  @Roles(...INCIDENT_READERS)
  async exportIncident(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Param('incidentId') id: string, @Query('format') f: unknown) {
    await this.export(req, res, p, 'incident', id, f);
  }

  // ---------------------------------------------------------------- cases
  @Get('cases/:caseId/channel')
  @Roles(...CASE_READERS)
  caseChannel(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') id: string, @Query() q: Record<string, unknown>) {
    return this.list(req, p, 'case', id, q);
  }

  @Post('cases/:caseId/channel')
  @Roles(...CASE_WRITERS)
  postToCase(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('caseId') id: string, @Body() body: unknown) {
    return this.post(req, p, 'case', id, body);
  }

  @Sse('cases/:caseId/channel/stream')
  @Roles(...CASE_READERS)
  caseStream(@CurrentPrincipal() p: Principal, @Param('caseId') id: string) {
    return this.stream(p, 'case', id);
  }

  @Get('cases/:caseId/channel/export')
  @Roles(...CASE_READERS)
  async exportCase(@Req() req: Request, @Res() res: Response, @CurrentPrincipal() p: Principal, @Param('caseId') id: string, @Query('format') f: unknown) {
    await this.export(req, res, p, 'case', id, f);
  }

  // ---------------------------------------------------------------- meetings (links only) and minutes
  @Get('incidents/:incidentId/meetings')
  @Roles(...INCIDENT_READERS)
  async meetings(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('incidentId') id: string) {
    uuidParam('incidentId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await one(c, 'SELECT id FROM intelligence.incidents WHERE id = $1', id),
      await c.query(`SELECT g.id, g.incident_id, g.title, g.join_url, g.starts_at, g.ends_at,
        g.status, g.created_by, g.created_at,
        (SELECT jsonb_build_object('version', n.version, 'body', n.body, 'recorded_by', n.recorded_by, 'recorded_at', n.recorded_at) FROM intelligence.meeting_minutes n
          WHERE n.meeting_id = g.id ORDER BY n.version DESC LIMIT 1) AS latest_minutes
      FROM intelligence.incident_meetings g WHERE g.incident_id = $1 ORDER BY g.starts_at DESC, g.id LIMIT 200`, [id])).rows));
  }

  @Post('incidents/:incidentId/meetings')
  @Roles('incident_coordinator', 'case_investigator')
  async addMeeting(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('incidentId') id: string, @Body() body: unknown) {
    uuidParam('incidentId', id);
    const b = parseBody(MeetingCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const ws = (await one<{ workspace_id: string }>(c, 'SELECT workspace_id FROM intelligence.incidents WHERE id = $1', id)).workspace_id;
      const mid = (await c.query(`INSERT INTO intelligence.incident_meetings (tenant_id, workspace_id, incident_id, title, join_url, starts_at, ends_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`, [p.tenantId, ws, id, b.title, b.join_url, b.starts_at, b.ends_at ?? null])).rows[0].id;
      await auditCustomer(c, req, p, { action: 'collaboration.meeting.scheduled', objectType: 'incident_meeting', objectId: mid, workspaceId: ws,
        details: { incident_id: id, starts_at: b.starts_at } });
      return one(c, 'SELECT id, incident_id, title, join_url, starts_at, ends_at, status, created_by, created_at FROM intelligence.incident_meetings WHERE id = $1', mid);
    }));
  }

  @Patch('meetings/:meetingId')
  @Roles('incident_coordinator', 'case_investigator')
  async updateMeeting(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('meetingId') id: string, @Body() body: unknown) {
    uuidParam('meetingId', id);
    const b = parseBody(MeetingUpdate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const r = await one<{ workspace_id: string }>(c, 'UPDATE intelligence.incident_meetings SET status = $2 WHERE id = $1 RETURNING workspace_id', id, b.status);
      await auditCustomer(c, req, p, { action: 'collaboration.meeting.updated', objectType: 'incident_meeting', objectId: id, workspaceId: r.workspace_id, details: b });
      return one(c, 'SELECT id, incident_id, title, join_url, starts_at, ends_at, status, created_by, created_at FROM intelligence.incident_meetings WHERE id = $1', id);
    }));
  }

  @Get('meetings/:meetingId/minutes')
  @Roles(...INCIDENT_READERS)
  async minutes(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('meetingId') id: string) {
    uuidParam('meetingId', id);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => (await one(c, 'SELECT id FROM intelligence.incident_meetings WHERE id = $1', id),
      await c.query(`SELECT n.id, n.meeting_id, n.version, n.body, n.recorded_by, n.recorded_at
      FROM intelligence.meeting_minutes n WHERE n.meeting_id = $1 ORDER BY n.version DESC`, [id])).rows));
  }

  @Post('meetings/:meetingId/minutes')
  @Roles('incident_coordinator', 'case_investigator')
  async writeMinutes(@Req() req: Request, @CurrentPrincipal() p: Principal, @Param('meetingId') id: string, @Body() body: unknown) {
    uuidParam('meetingId', id);
    const b = parseBody(MinutesCreate, body);
    return envelope(req, await this.db.withContext(ctxOf(p), async (c) => {
      const m = await one<{ workspace_id: string }>(c, 'SELECT workspace_id FROM intelligence.incident_meetings WHERE id = $1', id);
      const nid = (await c.query(`INSERT INTO intelligence.meeting_minutes (tenant_id, workspace_id, meeting_id, body) VALUES ($1, $2, $3, $4) RETURNING id`,
        [p.tenantId, m.workspace_id, id, b.body])).rows[0].id;
      const row = await one<{ version: number }>(c, 'SELECT id, meeting_id, version, body, recorded_by, recorded_at FROM intelligence.meeting_minutes WHERE id = $1', nid);
      await auditCustomer(c, req, p, { action: 'collaboration.minutes.written', objectType: 'incident_meeting', objectId: id, workspaceId: m.workspace_id,
        details: { version: row.version } });
      return row;
    }));
  }
}

