import { Body, Controller, Get, HttpCode, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { CurrentStaff, Staff } from '../auth/decorators';
import type { StaffPrincipal } from '../auth/staff';
import { StaffDbService } from '../db/staff-db.service';
import { envelope } from '../http/envelope';
import { isUuid } from '../http/pagination';
import { Problems } from '../http/problem';
import { parseBody } from '../http/validation';
import { EvalChecks, EvalInput } from '../ai/evaluation';
import { auditStaff } from './staff-actions';

const reason = z.string().trim().min(10).max(1000);
const decisionReason = z.string().trim().min(5).max(500);
const code = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/);
const Entry = z.strictObject({ provider: code, model: z.string().min(1).max(200), region: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/) });
const ConfigPropose = z.strictObject({ mode: z.enum(['custom', 'deployment']), entries: z.array(Entry).min(1).max(10).optional(), reason })
  .refine((b) => (b.mode === 'custom') === (b.entries !== undefined), { message: 'entries are given for a custom configuration, and only then', path: ['entries'] });
const ConfigDecision = z.strictObject({ approve: z.boolean(), reason: decisionReason });
const Withdraw = z.strictObject({ reason: decisionReason });
const PromptCreate = z.strictObject({ agent_code: code, instructions: z.string().trim().min(50).max(20000), change_note: z.string().trim().min(5).max(1000) });
const PromptDecision = z.strictObject({ release: z.boolean(), reason: decisionReason });
const CaseCreate = z.strictObject({
  agent_code: code, task_type: code, category: z.enum(['quality', 'bias', 'safety']), name: z.string().trim().min(3).max(200),
  input: EvalInput, checks: EvalChecks.default({}), rubric: z.string().trim().min(10).max(4000).optional(), min_rubric_score: z.number().int().min(1).max(5).optional(),
}).refine((b) => (b.rubric === undefined) === (b.min_rubric_score === undefined), { message: 'a rubric and its minimum score go together', path: ['min_rubric_score'] });
const CaseDecision = z.strictObject({ status: z.enum(['active', 'retired', 'refused']), reason: decisionReason });
const PriceCreate = z.strictObject({
  provider: code, model: z.string().min(1).max(200), currency: z.string().regex(/^[A-Z]{3}$/, 'must be an ISO 4217 code'),
  input_per_million: z.number().min(0).max(1_000_000), output_per_million: z.number().min(0).max(1_000_000), reason: decisionReason,
});

const SUPER = 'platform_super_admin';
const PLATFORM = ['platform_super_admin', 'platform_operator'];
const CONFIG = `id, version, mode, entries, reason, proposed_by, proposed_at, status, decided_by, decided_at, decision_reason, activated_at, superseded_at`;
const PROMPT = `id, agent_code, version, instructions, instructions_sha256, change_note, created_by, created_at, status, decided_by, decided_at, decision_reason, release_run_id`;
const RUN = `id, prompt_version_id, requested_by, status, cases_total, cases_passed, pass_rates, baseline_run_id, regression, error, created_at, started_at, finished_at`;
const CASE = `id, agent_code, task_type, category, name, input, checks, rubric, min_rubric_score, origin, permitted_regions, status, created_by, decided_by,
  decision_reason, created_at`;

function uuidParam(name: string, v: string) {
  if (!isUuid(v)) throw Problems.validation([{ field: name, message: 'must be a UUID' }]);
  return v;
}

/**
 * AI controls in the staff console (M21, spec 03 §6.3 to §6.5): the provider order, models and
 * regions within what the deployment offers, approved by a second super administrator; the
 * versioned prompt library, released only after an evaluation run that passed and did not regress,
 * by a second super administrator; the evaluation sets and runs; counts of customers' feedback; and
 * the price list the workspace cost budgets use. The database enforces each rule (migrations 0051 to
 * 0053); every change is audited in the platform chain. No key is ever read, stored or shown: the
 * offer says only whether each provider's key is configured in the deployment's secrets.
 */
@Controller('api/v1/global/ai')
export class AiControlsStaffController {
  constructor(private readonly db: StaffDbService) {}

  // ------------------------------------------------------------ providers
  @Get('providers')
  @Staff(...PLATFORM)
  async providers(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.db.tx(s, async (c) => ({
      offer: (await c.query(`SELECT provider, model, region, deployment_position, is_default, key_configured, streaming, media_capabilities, registered_at
        FROM global.ai_provider_offer ORDER BY deployment_position, provider, NOT is_default, model, region`)).rows,
      configurations: (await c.query(`SELECT ${CONFIG} FROM global.ai_provider_configs ORDER BY version DESC LIMIT 50`)).rows,
    })));
  }

  @Post('provider-configs')
  @HttpCode(201)
  @Staff(SUPER)
  async propose(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(ConfigPropose, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const id = (await c.query('SELECT global.propose_ai_provider_config($1, $2, $3) AS id', [b.mode, b.entries ? JSON.stringify(b.entries) : null, b.reason])).rows[0].id;
      const r = (await c.query(`SELECT ${CONFIG} FROM global.ai_provider_configs WHERE id = $1`, [id])).rows[0];
      await auditStaff(c, req, s, { action: 'global.ai_provider_config.proposed', objectType: 'ai_provider_config', objectId: id, reason: b.reason,
        details: { version: r.version, mode: r.mode, entries: r.entries } });
      return r;
    }));
  }

  @Post('provider-configs/:configId/decision')
  @HttpCode(200)
  @Staff(SUPER)
  async decide(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('configId') id: string, @Body() body: unknown) {
    uuidParam('configId', id);
    const b = parseBody(ConfigDecision, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      if ((await c.query('SELECT 1 FROM global.ai_provider_configs WHERE id = $1', [id])).rowCount === 0) throw Problems.notFound();
      await c.query('SELECT global.decide_ai_provider_config($1, $2, $3)', [id, b.approve, b.reason]);
      const r = (await c.query(`SELECT ${CONFIG} FROM global.ai_provider_configs WHERE id = $1`, [id])).rows[0];
      await auditStaff(c, req, s, { action: b.approve ? 'global.ai_provider_config.approved' : 'global.ai_provider_config.refused', objectType: 'ai_provider_config',
        objectId: id, reason: b.reason, details: { version: r.version, mode: r.mode, entries: r.entries },
        event: b.approve ? { type: 'global.ai_provider_config.activated', aggregateId: id, payload: { config_id: id, version: r.version, mode: r.mode } } : undefined });
      return r;
    }));
  }

  @Post('provider-configs/:configId/withdraw')
  @HttpCode(200)
  @Staff(SUPER)
  async withdraw(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('configId') id: string, @Body() body: unknown) {
    uuidParam('configId', id);
    const b = parseBody(Withdraw, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      if ((await c.query('SELECT 1 FROM global.ai_provider_configs WHERE id = $1', [id])).rowCount === 0) throw Problems.notFound();
      await c.query('SELECT global.withdraw_ai_provider_config($1, $2)', [id, b.reason]);
      const r = (await c.query(`SELECT ${CONFIG} FROM global.ai_provider_configs WHERE id = $1`, [id])).rows[0];
      await auditStaff(c, req, s, { action: 'global.ai_provider_config.withdrawn', objectType: 'ai_provider_config', objectId: id, reason: b.reason, details: { version: r.version } });
      return r;
    }));
  }

  // ------------------------------------------------------------ prompt library
  @Get('prompts')
  @Staff(...PLATFORM)
  async prompts(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const agent = q.agent_code === undefined ? null : code.safeParse(q.agent_code).success ? String(q.agent_code) : null;
    if (q.agent_code !== undefined && agent === null) throw Problems.validation([{ field: '/agent_code', message: 'is not an agent code' }]);
    return envelope(req, await this.db.tx(s, async (c) => (await c.query(
      `SELECT ${PROMPT}, (SELECT row_to_json(r) FROM (SELECT ${RUN} FROM global.ai_eval_runs x WHERE x.prompt_version_id = v.id ORDER BY x.created_at DESC LIMIT 1) r) AS latest_run
         FROM global.ai_prompt_versions v WHERE ($1::text IS NULL OR v.agent_code = $1) ORDER BY v.agent_code, v.version DESC LIMIT 200`, [agent])).rows));
  }

  @Post('prompts')
  @HttpCode(201)
  @Staff(SUPER)
  async createPrompt(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(PromptCreate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const id = (await c.query('SELECT global.create_ai_prompt_version($1, $2, $3) AS id', [b.agent_code, b.instructions, b.change_note])).rows[0].id;
      const r = (await c.query(`SELECT ${PROMPT} FROM global.ai_prompt_versions WHERE id = $1`, [id])).rows[0];
      await auditStaff(c, req, s, { action: 'global.ai_prompt_version.created', objectType: 'ai_prompt_version', objectId: id,
        details: { agent_code: r.agent_code, version: r.version, instructions_sha256: r.instructions_sha256, change_note: r.change_note } });
      return r;
    }));
  }

  @Post('prompts/:versionId/evaluations')
  @HttpCode(202)
  @Staff(...PLATFORM)
  async evaluate(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('versionId') id: string) {
    uuidParam('versionId', id);
    return envelope(req, await this.db.tx(s, async (c) => {
      if ((await c.query('SELECT 1 FROM global.ai_prompt_versions WHERE id = $1', [id])).rowCount === 0) throw Problems.notFound();
      const run = (await c.query('SELECT global.request_ai_eval_run($1) AS id', [id])).rows[0].id;
      const r = (await c.query(`SELECT ${RUN} FROM global.ai_eval_runs WHERE id = $1`, [run])).rows[0];
      await auditStaff(c, req, s, { action: 'global.ai_evaluation.requested', objectType: 'ai_eval_run', objectId: run, details: { prompt_version_id: id } });
      return r;
    }));
  }

  @Post('prompts/:versionId/decision')
  @HttpCode(200)
  @Staff(SUPER)
  async decidePrompt(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('versionId') id: string, @Body() body: unknown) {
    uuidParam('versionId', id);
    const b = parseBody(PromptDecision, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      if ((await c.query('SELECT 1 FROM global.ai_prompt_versions WHERE id = $1', [id])).rowCount === 0) throw Problems.notFound();
      await c.query('SELECT global.decide_ai_prompt_version($1, $2, $3)', [id, b.release, b.reason]);
      const r = (await c.query(`SELECT ${PROMPT} FROM global.ai_prompt_versions WHERE id = $1`, [id])).rows[0];
      await auditStaff(c, req, s, { action: b.release ? 'global.ai_prompt_version.released' : 'global.ai_prompt_version.rejected', objectType: 'ai_prompt_version',
        objectId: id, reason: b.reason, details: { agent_code: r.agent_code, version: r.version, release_run_id: r.release_run_id },
        event: b.release ? { type: 'global.ai_prompt_version.released', aggregateId: id, payload: { agent_code: r.agent_code, version: r.version } } : undefined });
      return r;
    }));
  }

  @Post('prompts/:versionId/retire')
  @HttpCode(200)
  @Staff(SUPER)
  async retirePrompt(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('versionId') id: string, @Body() body: unknown) {
    uuidParam('versionId', id);
    const b = parseBody(Withdraw, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      if ((await c.query('SELECT 1 FROM global.ai_prompt_versions WHERE id = $1', [id])).rowCount === 0) throw Problems.notFound();
      await c.query('SELECT global.retire_ai_prompt_version($1, $2)', [id, b.reason]);
      const r = (await c.query(`SELECT ${PROMPT} FROM global.ai_prompt_versions WHERE id = $1`, [id])).rows[0];
      await auditStaff(c, req, s, { action: 'global.ai_prompt_version.retired', objectType: 'ai_prompt_version', objectId: id, reason: b.reason,
        details: { agent_code: r.agent_code, version: r.version } });
      return r;
    }));
  }

  // ------------------------------------------------------------ evaluations
  @Get('evaluations/:runId')
  @Staff(...PLATFORM)
  async run(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('runId') id: string) {
    uuidParam('runId', id);
    return envelope(req, await this.db.tx(s, async (c) => {
      const r = (await c.query(`SELECT ${RUN} FROM global.ai_eval_runs WHERE id = $1`, [id])).rows[0];
      if (!r) throw Problems.notFound();
      r.results = (await c.query(`SELECT x.case_id, k.name AS case_name, x.category, x.passed, x.checks, x.rubric_score, x.rubric_note, x.provider, x.region, x.error, x.created_at
        FROM global.ai_eval_results x JOIN global.ai_eval_cases k ON k.id = x.case_id WHERE x.run_id = $1 ORDER BY x.category, k.name`, [id])).rows;
      return r;
    }));
  }

  @Get('eval-cases')
  @Staff(...PLATFORM)
  async cases(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Query() q: Record<string, unknown>) {
    const agent = q.agent_code === undefined ? null : String(q.agent_code);
    if (agent !== null && !code.safeParse(agent).success) throw Problems.validation([{ field: '/agent_code', message: 'is not an agent code' }]);
    return envelope(req, await this.db.tx(s, async (c) => (await c.query(
      `SELECT ${CASE} FROM global.ai_eval_cases WHERE ($1::text IS NULL OR agent_code = $1) ORDER BY agent_code, category, name LIMIT 500`, [agent])).rows));
  }

  @Post('eval-cases')
  @HttpCode(201)
  @Staff(SUPER)
  async createCase(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(CaseCreate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const id = (await c.query('SELECT global.create_ai_eval_case($1, $2, $3, $4, $5, $6, $7, $8::smallint) AS id',
        [b.agent_code, b.task_type, b.category, b.name, JSON.stringify(b.input), JSON.stringify(b.checks), b.rubric ?? null, b.min_rubric_score ?? null])).rows[0].id;
      const r = (await c.query(`SELECT ${CASE} FROM global.ai_eval_cases WHERE id = $1`, [id])).rows[0];
      await auditStaff(c, req, s, { action: 'global.ai_eval_case.created', objectType: 'ai_eval_case', objectId: id,
        details: { agent_code: r.agent_code, category: r.category, name: r.name } });
      return r;
    }));
  }

  @Post('eval-cases/:caseId/decision')
  @HttpCode(200)
  @Staff(SUPER)
  async decideCase(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Param('caseId') id: string, @Body() body: unknown) {
    uuidParam('caseId', id);
    const b = parseBody(CaseDecision, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      if ((await c.query('SELECT 1 FROM global.ai_eval_cases WHERE id = $1', [id])).rowCount === 0) throw Problems.notFound();
      await c.query('SELECT global.decide_ai_eval_case($1, $2, $3)', [id, b.status, b.reason]);
      const r = (await c.query(`SELECT ${CASE} FROM global.ai_eval_cases WHERE id = $1`, [id])).rows[0];
      await auditStaff(c, req, s, { action: 'global.ai_eval_case.decided', objectType: 'ai_eval_case', objectId: id, reason: b.reason, details: { status: b.status } });
      return r;
    }));
  }

  /** Customers' thumbs and comments, as counts only: never the feedback itself, which stays in the customer's own records. */
  @Get('feedback-summary')
  @Staff(...PLATFORM)
  async feedback(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.db.tx(s, async (c) => (await c.query('SELECT agent_code, prompt_version_id, up::int AS up, down::int AS down, with_comment::int AS with_comment FROM global.ai_feedback_counts()')).rows));
  }

  // ------------------------------------------------------------ prices for cost budgets
  @Get('prices')
  @Staff(SUPER)
  async prices(@Req() req: Request, @CurrentStaff() s: StaffPrincipal) {
    return envelope(req, await this.db.tx(s, async (c) => (await c.query(
      `SELECT id, provider, model, currency, input_per_million, output_per_million, effective_from, set_by, reason FROM global.ai_provider_prices
        ORDER BY provider, model, currency, effective_from DESC LIMIT 500`)).rows));
  }

  @Post('prices')
  @HttpCode(201)
  @Staff(SUPER)
  async setPrice(@Req() req: Request, @CurrentStaff() s: StaffPrincipal, @Body() body: unknown) {
    const b = parseBody(PriceCreate, body);
    return envelope(req, await this.db.tx(s, async (c) => {
      const r = (await c.query(`INSERT INTO global.ai_provider_prices (provider, model, currency, input_per_million, output_per_million, set_by, reason)
        VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, provider, model, currency, input_per_million, output_per_million, effective_from, set_by, reason`,
        [b.provider, b.model, b.currency, b.input_per_million, b.output_per_million, s.operatorId, b.reason])).rows[0];
      await auditStaff(c, req, s, { action: 'global.ai_price.set', objectType: 'ai_provider_price', objectId: r.id, reason: b.reason,
        details: { provider: r.provider, model: r.model, currency: r.currency, input_per_million: r.input_per_million, output_per_million: r.output_per_million } });
      return r;
    }));
  }
}
