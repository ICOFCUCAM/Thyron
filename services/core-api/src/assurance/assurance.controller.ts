import { createHash } from 'node:crypto';
import { Body, Controller, HttpCode, Get, Inject, Optional, Post, Query, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { CurrentStaff, Staff } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { StaffDbService } from '../db/staff-db.service';
import { auditStaff } from '../global/staff-actions';
import { envelope } from '../http/envelope';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { KEY_SERVICE, type KeyService } from '../keys/key-service';
import { collectAndRecord, MECHANISMS, type Mechanism } from './collectors';
import { CONTROL_EVIDENCE_SETTINGS, LATEST_EVIDENCE_SQL, type ControlEvidenceSettings } from './control-evidence.runner';
import { zip } from './zip';

const PLATFORM = ['platform_super_admin', 'platform_operator'];
const Collect = z.strictObject({ mechanisms: z.array(z.enum(MECHANISMS)).min(1).max(MECHANISMS.length).optional() });
const AccessReview = z.strictObject({
  scope: z.enum(['platform_operators', 'national_admins', 'commercial_admins', 'service_accounts', 'infrastructure']),
  reviewed_on: z.iso.date(), accounts_reviewed: z.number().int().min(0).max(100000), changes_made: z.number().int().min(0).max(100000),
  notes: z.string().trim().min(10).max(2000),
});
const Training = z.strictObject({
  operator_id: z.guid(), course: z.string().trim().min(3).max(200), completed_on: z.iso.date(), evidence_note: z.string().trim().min(5).max(500),
});

const EVIDENCE = `e.id, e.seq, e.mechanism, e.collected_at, e.status, e.source, e.summary, e.collected_by, e.prev_sha256, e.sha256`;

/** What every view and the export say about certification. */
export const NOT_CERTIFIED = 'Evidence for controls, collected automatically from THYRON\'s own records and CI artefacts. It is not a certification: '
  + 'THYRON holds no ISO/IEC 27001 certificate and no SOC 2 report. Whether a control is met is decided by an accredited auditor.';

/**
 * Control evidence for ISO/IEC 27001 Annex A and SOC 2 (M22, review item
 * 206; migration 0061), for THYRON staff: the status of each control from
 * its mechanisms' latest evidence, every item, a collection on request (a
 * super administrator), the records two collectors read, and the auditor
 * export (a zip with an index, every item's hash and how to verify them).
 */
@Controller('api/v1/global/assurance')
export class AssuranceController {
  constructor(private readonly staffDb: StaffDbService, @Inject(CONTROL_EVIDENCE_SETTINGS) private readonly settings: ControlEvidenceSettings,
              @Optional() @Inject(KEY_SERVICE) private readonly keyService: KeyService | null = null) {}

  @Get('controls')
  @Staff(...PLATFORM)
  async controls(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const mechanisms = (await c.query(`SELECT m.code, m.name, m.description, m.source_kind, m.max_age_hours, l.collected_at, l.status,
          (l.collected_at IS NULL OR l.collected_at < now() - make_interval(hours => m.max_age_hours)) AS stale, l.sha256
        FROM global.control_mechanisms m
        LEFT JOIN LATERAL (SELECT x.collected_at, x.status, x.sha256 FROM global.control_evidence x WHERE x.mechanism = m.code ORDER BY x.seq DESC LIMIT 1) l ON true
        ORDER BY m.code`)).rows;
      const controls = (await c.query(`SELECT framework, control_id, title, array_agg(mechanism ORDER BY mechanism) AS mechanisms
        FROM global.control_catalogue GROUP BY framework, control_id, title ORDER BY framework, regexp_replace(control_id, '[0-9.]', '', 'g'), string_to_array(regexp_replace(control_id, '^[^0-9]+', ''), '.')::int[]`)).rows;
      const byCode = new Map(mechanisms.map((m) => [m.code as string, m]));
      const rank = { missing: 0, attention: 1, collected: 2 } as Record<string, number>;
      return {
        statement: NOT_CERTIFIED,
        chain_intact: (await c.query('SELECT global.verify_control_evidence() IS NULL AS ok')).rows[0].ok as boolean,
        mechanisms,
        controls: controls.map((k) => {
          const ms = (k.mechanisms as string[]).map((code) => byCode.get(code)!);
          // A control's evidence status is its weakest mechanism's; stale evidence counts as attention.
          const worst = ms.map((m) => (m.status === null ? 'missing' : m.stale ? 'attention' : m.status) as string).sort((a, b) => rank[a]! - rank[b]!)[0]!;
          return { ...k, evidence_status: worst };
        }),
      };
    }));
  }

  @Get('evidence')
  @Staff(...PLATFORM)
  async evidence(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const mechanism = q.mechanism === undefined ? null : String(q.mechanism);
    if (mechanism !== null && !(MECHANISMS as readonly string[]).includes(mechanism)) throw Problems.validation([{ field: '/mechanism', message: 'is not a mechanism' }]);
    return envelope(req, await this.staffDb.tx(s, async (c) => (await c.query(
      `SELECT ${EVIDENCE} FROM global.control_evidence e WHERE ($1::text IS NULL OR e.mechanism = $1) ORDER BY e.seq DESC LIMIT 200`, [mechanism])).rows));
  }

  @Post('collect')
  @HttpCode(200)
  @Staff('platform_super_admin')
  async collect(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(Collect, body ?? {});
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const rows = await collectAndRecord(c, { artefactsDir: this.settings.artefactsDir, keyService: this.keyService }, b.mechanisms as Mechanism[] | undefined);
      await auditStaff(c, req, s, { action: 'global.assurance.evidence_collected', objectType: 'control_evidence', objectId: null,
        details: { items: rows.map((r) => ({ seq: Number(r.seq), mechanism: r.mechanism, status: r.status, sha256: r.sha256 })) } });
      return rows;
    }));
  }

  @Get('access-reviews')
  @Staff(...PLATFORM)
  async accessReviews(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.staffDb.tx(s, async (c) => (await c.query(
      'SELECT id, scope, reviewed_on, reviewer, accounts_reviewed, changes_made, notes, recorded_at FROM global.access_reviews ORDER BY reviewed_on DESC, id LIMIT 100')).rows));
  }

  @Post('access-reviews')
  @HttpCode(200)
  @Staff('platform_super_admin')
  async addAccessReview(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(AccessReview, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const r = (await c.query(`INSERT INTO global.access_reviews (scope, reviewed_on, accounts_reviewed, changes_made, notes) VALUES ($1, $2, $3, $4, $5)
        RETURNING id, scope, reviewed_on, reviewer, accounts_reviewed, changes_made, notes, recorded_at`, [b.scope, b.reviewed_on, b.accounts_reviewed, b.changes_made, b.notes])).rows[0];
      await auditStaff(c, req, s, { action: 'global.assurance.access_review_recorded', objectType: 'access_review', objectId: r.id,
        details: { scope: b.scope, reviewed_on: b.reviewed_on, accounts_reviewed: b.accounts_reviewed, changes_made: b.changes_made } });
      return r;
    }));
  }

  @Get('training-records')
  @Staff(...PLATFORM)
  async training(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.staffDb.tx(s, async (c) => (await c.query(
      'SELECT id, operator_id, course, completed_on, evidence_note, recorded_by, recorded_at FROM global.staff_training_records ORDER BY completed_on DESC, id LIMIT 200')).rows));
  }

  @Post('training-records')
  @HttpCode(200)
  @Staff('platform_super_admin')
  async addTraining(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(Training, body);
    return envelope(req, await this.staffDb.tx(s, async (c) => {
      const r = (await c.query(`INSERT INTO global.staff_training_records (operator_id, course, completed_on, evidence_note) VALUES ($1, $2, $3, $4)
        RETURNING id, operator_id, course, completed_on, evidence_note, recorded_by, recorded_at`, [b.operator_id, b.course, b.completed_on, b.evidence_note])).rows[0];
      await auditStaff(c, req, s, { action: 'global.assurance.training_recorded', objectType: 'staff_training_record', objectId: r.id,
        details: { operator_id: b.operator_id, course: b.course, completed_on: b.completed_on } });
      return r;
    }));
  }

  /**
   * The auditor export: a zip holding INDEX.md (for people), index.json
   * (thyron.control-evidence-export/1: the controls, their mechanisms and
   * evidence items), one file per item, the catalogue, VERIFY.txt and
   * SHA256SUMS. Every item's hash can be recomputed from its file.
   */
  @Get('export')
  @Staff('platform_super_admin')
  async export(@Req() req: Request, @Res() res: Response, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const days = q.days === undefined ? 90 : Number(q.days);
    if (!Number.isInteger(days) || days < 1 || days > 730) throw Problems.validation([{ field: '/days', message: 'must be a whole number of days from 1 to 730' }]);
    const out = await this.staffDb.tx(s, async (c) => {
      const items = (await c.query(`SELECT ${EVIDENCE}, e.summary::text AS summary_text,
          to_char(e.collected_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS collected_at_text FROM global.control_evidence e WHERE e.collected_at > now() - make_interval(days => $1) ORDER BY e.seq`, [days])).rows;
      const catalogue = (await c.query('SELECT framework, control_id, title, mechanism FROM global.control_catalogue ORDER BY framework, control_id, mechanism')).rows;
      const mechanisms = (await c.query('SELECT code, name, description, source_kind, max_age_hours FROM global.control_mechanisms ORDER BY code')).rows;
      const latest = (await c.query(LATEST_EVIDENCE_SQL)).rows;
      const intact = (await c.query('SELECT global.verify_control_evidence() IS NULL AS ok')).rows[0].ok as boolean;
      const at = new Date();
      await auditStaff(c, req, s, { action: 'global.assurance.exported', objectType: 'control_evidence', objectId: null, details: { days, items: items.length } });
      return { items, catalogue, mechanisms, latest, intact, at };
    });
    const iso = (d: Date | string) => new Date(d).toISOString();
    const files: { name: string; data: Buffer }[] = [];
    const itemFile = (e: Record<string, any>) => `evidence/${String(e.seq).padStart(8, '0')}-${e.mechanism}.json`;
    for (const e of out.items) {
      files.push({ name: itemFile(e), data: Buffer.from(`${JSON.stringify({ ...e, seq: Number(e.seq), collected_at: iso(e.collected_at) }, null, 2)}\n`) });
    }
    const controls = [...new Map(out.catalogue.map((k) => [`${k.framework} ${k.control_id}`, { framework: k.framework, control_id: k.control_id, title: k.title,
      mechanisms: out.catalogue.filter((x) => x.framework === k.framework && x.control_id === k.control_id).map((x) => x.mechanism) }])).values()];
    const index = {
      format: 'thyron.control-evidence-export/1', exported_at: iso(out.at), period_days: days, statement: NOT_CERTIFIED, evidence_chain_intact: out.intact,
      mechanisms: out.mechanisms.map((m) => ({ ...m, latest: out.latest.find((l) => l.mechanism === m.code) ?? null })),
      controls: controls.map((k) => ({ ...k, evidence: out.items.filter((e) => k.mechanisms.includes(e.mechanism)).map((e) => ({ file: itemFile(e), seq: Number(e.seq), status: e.status, sha256: e.sha256 })) })),
    };
    files.push({ name: 'index.json', data: Buffer.from(`${JSON.stringify(index, null, 2)}\n`) });
    files.push({ name: 'catalogue.json', data: Buffer.from(`${JSON.stringify(out.catalogue, null, 2)}\n`) });
    const md = [
      '# THYRON control evidence export', '',
      `Exported ${iso(out.at)} (UTC), covering the last ${days} days.`, '',
      `> ${NOT_CERTIFIED}`, '',
      `Evidence chain verified by the database: ${out.intact ? 'intact' : 'BROKEN — report this to THYRON'}.`, '',
      '## Controls and the evidence for them', '',
      '| Framework | Control | Title | Mechanisms | Items |', '|---|---|---|---|---|',
      ...index.controls.map((k) => `| ${k.framework === 'iso27001_2022' ? 'ISO/IEC 27001:2022 Annex A' : 'SOC 2 TSC'} | ${k.control_id} | ${k.title} | ${k.mechanisms.join(', ')} | ${k.evidence.length} |`),
      '', '## Mechanisms', '',
      '| Mechanism | Source | Latest item | Latest status |', '|---|---|---|---|',
      ...index.mechanisms.map((m) => `| ${m.name} (\`${m.code}\`) | ${m.source_kind} | ${m.latest?.collected_at ? iso(m.latest.collected_at) : 'none'} | ${m.latest?.status ?? 'none'} |`),
      '', 'Statuses: *collected* (the source is there and passing), *attention* (there, but failing or overdue), *missing* (no source). '
        + 'Missing evidence is recorded as missing; it is never filled in.', '',
      'See VERIFY.txt for how to check every item.', '',
    ].join('\n');
    files.push({ name: 'INDEX.md', data: Buffer.from(md) });
    files.push({ name: 'VERIFY.txt', data: Buffer.from([
      'How to verify this export',
      '',
      '1. Check every file against SHA256SUMS: sha256sum -c SHA256SUMS',
      '2. Recompute each evidence item\'s hash: the SHA-256 (hex) of these fields joined by "|":',
      '   seq | mechanism | collected_at_text | status | source | summary_text | prev_sha256',
      '   collected_at_text and summary_text are given in each file exactly as the database hashed them.',
      '3. Each item names the previous item\'s hash (prev_sha256); the first item of the chain names 64 zeros.',
      '   An export covers a period, so its first item names an item outside the export.',
      '',
      NOT_CERTIFIED,
      '',
    ].join('\n')) });
    files.sort((a, b) => a.name.localeCompare(b.name));
    const sums = files.map((f) => `${createHash('sha256').update(f.data).digest('hex')}  ${f.name}`).join('\n') + '\n';
    files.push({ name: 'SHA256SUMS', data: Buffer.from(sums) });
    const body = zip(files, out.at);
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="thyron-control-evidence-${iso(out.at).slice(0, 10)}.zip"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Request-Id', req.requestId ?? '');
    res.end(body);
  }
}
