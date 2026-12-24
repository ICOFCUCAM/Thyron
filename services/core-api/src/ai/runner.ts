import { BeforeApplicationShutdown, Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { versionEvent } from '../content/content.controller';
import { setContext, type DbContext } from '../db/db.service';
import { emitEvent } from '../events/outbox';
import { LOGGER } from '../logger.provider';
import { randomBytes } from 'node:crypto';
import { AGENT_INSTRUCTIONS, CASE_ANSWER_SCHEMA, CASE_TASK_RULES, CONFIDENCE_LEVELS, isCaseTask, OUTPUT_SCHEMAS, taskMessage, TaskInput, withRules, type CaseAnswer, type OutputKind, type PromptMaterial } from './agents';
import { caseRecords, checkCaseAnswer, type CaseRecord } from './case-material';
import { METRICS, type MetricsRegistry } from '../metrics/registry';
import { AiChainResolver } from './chain-resolver';
import { EvalChecks, EvalInput, evalMaterial, GRADER_INSTRUCTIONS, graderMessage, RubricGrade, runChecks } from './evaluation';
import { LLM_PROVIDER, ProviderChain, type ChainResult, type GenerateRequest, type LlmProvider, type MediaInput } from './gateway';
import { AI_MEDIA_FETCHER, type MediaFetcher } from './media';
import { recordGatewayMetrics } from './providers-config';
import { AiStreamHub } from './stream-hub';

export const WORKER_POOL = Symbol('WORKER_POOL');
export const AI_SETTINGS = Symbol('AI_SETTINGS');
export interface AiSettings {
  disclosureLabel: string; runOnRequest: boolean;
  /** At shutdown (scale-down, rollout), how long a task in hand may run on before its model call is cancelled (M15). Default 0. */
  shutdownGraceMs?: number;
}

interface TaskRow {
  id: string; tenant_id: string; workspace_id: string; requested_by: string; parent_task_id: string | null; task_type: string; agent_code: string;
  asset_id: string | null; input: TaskInput; token_budget: number; status: string;
  type_name: string; output_kind: OutputKind; primary_tool: string | null; allowed_tools: string[];
  /** Where this task may be processed (ai.permitted_ai_regions, migration 0040), read when it starts. */
  permitted_regions: string[];
  /** The customer's country code, for the gateway's metrics labels. */
  national_environment: string;
  /** The provider chain in force when the task started (M21: the staff's approved configuration, or the deployment's). */
  chain: ProviderChain;
  /** The providers the customer chose (ai.permitted_ai_providers); null: any the platform offers. */
  chosen: string[] | null;
}

/** The answer's prose field the content studio shows while it is written (M21 streaming). */
const STREAM_FIELD: Partial<Record<OutputKind, string>> = { draft: 'body', summary: 'summary', extraction: 'text' };

/** The supervisor's workflow for a content package: each step a sub-task of its own agent. */
const PACKAGE_STEPS = ['claim_verification', 'content_draft', 'editorial_check', 'compliance_check'] as const;

class TaskFailed extends Error {}

/**
 * The AI worker (specification 03; ADR-0029). It takes queued tasks, runs
 * them through the LLM gateway and records every step through the database's
 * ai.record_step, which refuses a tool the agent does not hold and any work
 * beyond the budgets or after a kill switch. It connects as thyron_worker:
 * it can write drafts for the task it is executing and nothing else, and no
 * agent can publish. Results go to a person for review.
 */
@Injectable()
export class AiRunner implements OnModuleDestroy, BeforeApplicationShutdown {
  private timer: NodeJS.Timeout | null = null;
  /** Runs are serialised: a drain asked for while one runs starts after it. */
  private chain: Promise<number> = Promise.resolve(0);
  /** Set at shutdown: no new task is taken. */
  private draining = false;
  /** Aborted at shutdown once the grace period has passed: a model call still running is cancelled and its task fails with a reason. */
  private readonly stopping = new AbortController();
  /** The records each running case task was given, to check its citations against (M21). */
  private readonly caseRecordsOf = new Map<string, CaseRecord[]>();

  /**
   * The deployment's providers (M19): a single provider is a chain of one. M21: through a resolver,
   * which applies the staff's approved configuration (within the deployment's offer) at each task start.
   */
  private readonly llm: AiChainResolver | null;
  /** Whether the deployment's offer has been registered for the staff console and the database's checks. */
  private offerRegistered = false;

  constructor(@Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null,
              @Optional() @Inject(LLM_PROVIDER) llm: LlmProvider | ProviderChain | AiChainResolver | null,
              @Inject(AI_SETTINGS) private readonly settings: AiSettings,
              @Inject(LOGGER) private readonly logger: Logger,
              @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null = null,
              @Optional() @Inject(AI_MEDIA_FETCHER) private readonly mediaFetcher: MediaFetcher | null = null,
              @Optional() @Inject(AiStreamHub) private readonly hub: AiStreamHub | null = null) {
    this.llm = llm == null ? null : llm instanceof AiChainResolver ? llm : AiChainResolver.fromChain(llm instanceof ProviderChain ? llm : new ProviderChain([llm]));
  }

  get enabled(): boolean { return this.pool != null && this.llm != null; }

  /** Registers what the deployment offers (global.ai_provider_offer), once per process start. */
  async registerOffer(): Promise<void> {
    if (!this.enabled || this.offerRegistered) return;
    await this.tx(null, (c) => this.llm!.register(c));
    this.offerRegistered = true;
  }

  /** Called when a task is queued. */
  nudge() {
    if (this.enabled && this.settings.runOnRequest) setImmediate(() => { void this.drain().catch((err) => this.logger.error({ err }, 'ai worker failed')); });
  }

  start(intervalMs: number) {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => { void this.drain().catch((err) => this.logger.error({ err }, 'ai worker failed')); }, intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // Scale-down protection (M15): take nothing new, give the task in hand its grace period, then cancel it.
    this.draining = true;
    const grace = this.settings.shutdownGraceMs ?? 0;
    if (grace > 0) {
      let t: NodeJS.Timeout | undefined;
      await Promise.race([this.chain.catch(() => undefined), new Promise((r) => { t = setTimeout(r, grace); })]);
      clearTimeout(t);
    }
    this.stopping.abort();
    await this.chain.catch(() => undefined);
  }

  /** The workers' pool is ended once every worker has stopped (onModuleDestroy runs first, on all of them). */
  async beforeApplicationShutdown() {
    this.llm?.close();
    await this.pool?.end();
  }

  /** Runs queued tasks until none is left (or `max`). Returns how many ran. */
  drain(max = 25): Promise<number> {
    if (!this.enabled) return Promise.resolve(0);
    this.chain = this.chain.catch(() => 0).then(async () => {
      let n = 0;
      await this.registerOffer();
      // No new task is taken once shutdown has begun.
      while (n < max && !this.draining && !this.stopping.signal.aborted && (await this.runNext())) n++;
      // Evaluation runs of prompt versions (M21) after customers' tasks.
      while (n < max && !this.draining && !this.stopping.signal.aborted && (await this.runNextEvaluation())) n++;
      return n;
    });
    return this.chain;
  }

  /** Takes the next queued task and runs it. False when the queue is empty. */
  async runNext(): Promise<boolean> {
    const task = await this.claim();
    if (task === undefined) return false;
    if (task !== null) await this.execute(task, []);
    return true;
  }

  // ------------------------------------------------------------ transactions
  private async tx<T>(ctx: DbContext | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool!.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE thyron_worker');
      if (ctx) await setContext(c, ctx);
      const out = await fn(c);
      await c.query('COMMIT');
      return out;
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }

  private ctxOf(t: { tenant_id: string; workspace_id: string; requested_by: string }): DbContext {
    return { tenantId: t.tenant_id, workspaceId: t.workspace_id, actorId: t.requested_by, scope: 'workspace' };
  }

  /** Undefined: queue empty. Null: a task was taken but could not start (it is now failed). */
  private async claim(): Promise<TaskRow | null | undefined> {
    return this.tx(null, async (c) => {
      const q = (await c.query('SELECT * FROM ai.next_queued_task()')).rows[0];
      if (!q) return undefined;
      await setContext(c, this.ctxOf(q));
      return this.start_(c, q.task_id);
    });
  }

  /** Moves a queued task to executing, in the current transaction; on refusal fails it instead. */
  private async start_(c: PoolClient, id: string): Promise<TaskRow | null> {
    await c.query('SAVEPOINT start');
    // Where the task may be processed, and by whom: the country's regions narrowed to the registration
    // (migration 0040), the customer's choice of providers and the provider configuration in force (M21).
    const where = (await c.query('SELECT ai.permitted_ai_regions() AS r, ai.national_environment_code() AS n, ai.permitted_ai_providers() AS p')).rows[0];
    const permitted: string[] = where.r ?? [];
    const chosen: string[] | null = where.p ?? null;
    let chain: ProviderChain | null = null;
    try {
      const kind = (await c.query(`SELECT y.output_kind FROM ai.tasks t JOIN global.ai_task_types y ON y.code = t.task_type WHERE t.id = $1`, [id])).rows[0]?.output_kind;
      const resolved = await this.llm!.resolve(c);
      if (!resolved.chain) throw new TaskFailed(resolved.problem ?? 'ai.no_permitted_provider: no AI provider is configured');
      chain = resolved.chain;
      // The first provider that may serve the task; with none, the primary is named and the database
      // refuses the start with its own reason if its region is not permitted (fail closed).
      const media = kind === 'extraction';
      const candidates = chain.permitted(permitted, chosen).filter((p) => !media || (p.mediaCapabilities ?? []).length > 0);
      if (candidates.length === 0 && chosen !== null && chain.permitted(permitted).length > 0) {
        throw new TaskFailed('ai.provider_not_chosen: none of the AI providers the customer chose processes in a permitted region');
      }
      const first = candidates[0] ?? chain.primary;
      await c.query(`UPDATE ai.tasks SET status = 'executing', model_provider = $2, model_name = $3, model_region = $4 WHERE id = $1`,
        [id, first.name, first.model, first.region]);
    } catch (e) {
      await c.query('ROLLBACK TO SAVEPOINT start');
      const t = (await c.query(`UPDATE ai.tasks SET status = 'failed', error = $2 WHERE id = $1 RETURNING tenant_id, workspace_id, agent_code`, [id, reasonOf(e)])).rows[0];
      await this.event(c, { id, ...t }, 'ai.task.failed', { task_id: id, status: 'failed', error_code: codeOf(reasonOf(e)) });
      return null;
    }
    const row = (await c.query(
      `SELECT t.id, t.tenant_id, t.workspace_id, t.requested_by, t.parent_task_id, t.task_type, t.agent_code, t.asset_id, t.input, t.token_budget, t.status,
              y.name AS type_name, y.output_kind, y.primary_tool, g.allowed_tools
         FROM ai.tasks t JOIN global.ai_task_types y ON y.code = t.task_type JOIN global.ai_agents g ON g.code = t.agent_code WHERE t.id = $1`, [id])).rows[0];
    return { ...row, permitted_regions: permitted, national_environment: where.n ?? 'unknown', chain, chosen };
  }

  private step(c: PoolClient, t: TaskRow, step: string, tool: string | null, model: string | null, inTok: number, outTok: number,
               outcome: 'ok' | 'blocked_by_policy' | 'tool_denied' | 'error', detail: Record<string, unknown>) {
    return c.query('SELECT ai.record_step($1, $2, $3, $4, $5, $6, $7, $8) AS left', [t.id, step, tool, model, inTok, outTok, outcome, JSON.stringify(detail)]);
  }

  /** An outbox event from the worker, as the task's agent. */
  private event(c: PoolClient, t: { id: string; tenant_id: string; workspace_id: string; agent_code: string }, type: string, payload: Record<string, unknown>,
                aggregateType = 'ai_task', aggregateId = t.id) {
    return emitEvent(c, { tenantId: t.tenant_id, workspaceId: t.workspace_id, eventType: type, aggregateType, aggregateId, actorType: 'ai_agent', actorId: t.agent_code,
      payload: { ...payload, agent_code: t.agent_code } });
  }

  // ------------------------------------------------------------ execution
  /** Runs an executing task to its end. Returns its output, or null if it failed or was stopped. */
  private async execute(t: TaskRow, prior: { task_type: string; output: unknown }[]): Promise<Record<string, unknown> | null> {
    try {
      const output = t.output_kind === 'plan' ? await this.supervise(t) : await this.runAgent(t, prior);
      await this.tx(this.ctxOf(t), async (c) => {
        const r = (await c.query(`UPDATE ai.tasks SET status = 'review_required', output = $2 WHERE id = $1 AND status = 'executing' RETURNING status, usage`,
          [t.id, JSON.stringify(output)])).rows[0];
        if (r) await this.event(c, t, 'ai.task.completed', { task_id: t.id, status: r.status, output_ref: null, usage: r.usage });
      });
      return output;
    } catch (e) {
      const why = reasonOf(e);
      this.logger.warn({ task_id: t.id, tenant_id: t.tenant_id, reason: why }, 'ai task failed');
      await this.tx(this.ctxOf(t), async (c) => {
        const r = await c.query(`UPDATE ai.tasks SET status = 'failed', error = $2 WHERE id = $1 AND status = 'executing'`, [t.id, why]);
        if (r.rowCount) await this.event(c, t, 'ai.task.failed', { task_id: t.id, status: 'failed', error_code: codeOf(why) });
      }).catch((err) => this.logger.error({ err, task_id: t.id }, 'could not record an ai task failure'));
      return null;
    }
  }

  private async material(t: TaskRow, prior: PromptMaterial['prior']): Promise<PromptMaterial> {
    return this.tx(this.ctxOf(t), async (c) => {
      const m: PromptMaterial = { taskType: t.task_type, taskName: t.type_name, input: TaskInput.parse(t.input), prior };
      if (t.task_type === 'observation_summary') {
        // Topic-level collection only (the database refuses tasks about individuals); observations
        // that hold personal data are left out unless anonymised. Their text is untrusted (THR-070).
        m.observations = (await c.query(`SELECT to_char(o.observed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"') AS observed_at, o.language, s.name AS source,
            o.credibility, left(o.summary, 2000) AS text
          FROM intelligence.observations o LEFT JOIN intelligence.sources s ON s.id = o.source_id
          WHERE o.collection_task_id = $1 AND o.summary IS NOT NULL AND (NOT o.contains_personal_data OR o.anonymised_at IS NOT NULL)
          ORDER BY o.observed_at, o.id LIMIT 200`, [m.input.collection_task_id])).rows;
      }
      if (isCaseTask(t.task_type)) {
        // One case's records, read as the requester under the case's need-to-know (M21).
        const records = await caseRecords(c, t.task_type, m.input);
        this.caseRecordsOf.set(t.id, records);
        m.caseRecords = records.map(({ kind, label, text }) => ({ kind, label, text }));
      } else if (t.output_kind !== 'extraction' && t.output_kind !== 'summary') {
        // Not for case tasks: they read that one case's records only.
        const title = t.asset_id ? (await c.query(`SELECT title FROM content.versions WHERE asset_id = $1 ORDER BY version_number DESC LIMIT 1`, [t.asset_id])).rows[0]?.title : null;
        const docs = (await c.query(`SELECT document_id, title, kind, language, text FROM ai.retrieve_knowledge($1, 5)`,
          [`${m.input.brief} ${title ?? ''}`])).rows;
        if (docs.length) m.documents = docs.map((d) => ({ id: d.document_id, title: d.title, kind: d.kind, language: d.language, text: d.text }));
      }
      if (t.asset_id) {
        const v = (await c.query(`SELECT id, title, body, language, version_number FROM content.versions WHERE asset_id = $1 ORDER BY version_number DESC LIMIT 1`,
          [t.asset_id])).rows[0];
        if (v) {
          m.item = { title: v.title, body: v.body, language: v.language, version: v.version_number };
          m.sources = (await c.query(`SELECT source_title AS title, source_url AS url, publisher, verification_status AS status FROM content.sources
            WHERE version_id = $1 ORDER BY created_at, id LIMIT 50`, [v.id])).rows;
        }
      }
      return m;
    });
  }

  /** The agent's instructions: its released library version (recorded on the task), else THYRON's built-in ones; THYRON's rules always apply. */
  private async instructions(t: TaskRow): Promise<string> {
    return this.tx(this.ctxOf(t), async (c) => {
      const v = (await c.query('SELECT id, version, instructions FROM ai.released_prompt($1)', [t.agent_code])).rows[0];
      if (!v) {
        const builtIn = AGENT_INSTRUCTIONS[t.agent_code];
        if (!builtIn) throw new TaskFailed(`no instructions for the ${t.agent_code} agent`);
        return builtIn;
      }
      await c.query('UPDATE ai.tasks SET prompt_version_id = $2 WHERE id = $1', [t.id, v.id]);
      return withRules(v.instructions);
    });
  }

  /** The public media of an extraction task, fetched under the deployment's egress rules. */
  private async mediaOf(t: TaskRow, m: PromptMaterial): Promise<MediaInput> {
    const url = m.input.media_url;
    if (!url) throw new TaskFailed('ai.input_invalid: the task names no media (media_url)');
    if (!this.mediaFetcher) throw new TaskFailed('ai.media_not_configured: this deployment fetches no media');
    const capability = t.task_type === 'speech_transcription' ? 'speech_to_text' : 'image_text';
    try {
      const media = await this.mediaFetcher.fetch(url, capability, this.stopping.signal);
      m.media = { url, mediaType: media.mediaType };
      return media;
    } catch (e) {
      const code = (e as { code?: string }).code;
      throw new TaskFailed(`ai.media_unavailable: the media could not be fetched${code ? ` (${code})` : ''}`);
    }
  }

  private async runAgent(t: TaskRow, prior: PromptMaterial['prior']): Promise<Record<string, unknown>> {
    const kind = t.output_kind as keyof typeof OUTPUT_SCHEMAS;
    const caseTask = isCaseTask(t.task_type);
    const schema = caseTask ? CASE_ANSWER_SCHEMA : OUTPUT_SCHEMAS[kind];
    if (!schema) throw new TaskFailed(`no output form for ${t.output_kind}`);
    const base = await this.instructions(t);
    const system = caseTask ? `${base}\n${CASE_TASK_RULES}` : base;
    const m = await this.material(t, prior);
    const media = kind === 'extraction' && !caseTask ? await this.mediaOf(t, m) : undefined;
    const user = taskMessage(m);
    let res: ChainResult<Record<string, unknown>> | null = null;
    const field = STREAM_FIELD[kind] ?? null;
    // A reply that does not match the schema is discarded and asked for once more.
    try {
      for (let attempt = 1; attempt <= 2; attempt++) {
        const left = await this.tx(this.ctxOf(t), async (c) => {
          // A hard workspace budget that is spent stops the work here (M21, migration 0053).
          await c.query('SELECT ai.assert_budget($1)', [t.workspace_id]);
          return Number((await this.step(c, t, 'budget.check', null, null, 0, 0, 'ok', {})).rows[0].left);
        });
        if (left <= 0) throw new TaskFailed('the task\'s token budget is spent');
        this.hub?.open(t.id, field);
        const req: GenerateRequest<typeof schema> = { system, user, schema, maxTokens: Math.min(16000, left), signal: this.stopping.signal,
          ...(media ? { media } : {}),
          ...(this.hub ? { onText: (d: string) => this.hub!.text(t.id, d), onRestart: () => this.hub!.restart(t.id) } : {}) };
        res = await t.chain.generate(req, t.permitted_regions, t.chosen) as ChainResult<Record<string, unknown>>;
        const r = res;
        if (this.metrics) recordGatewayMetrics(this.metrics, r, t.national_environment);
        const outcome = r.ok ? 'ok' : r.reason === 'refused' ? 'blocked_by_policy' : 'error';
        // Which providers were asked or passed over, and which one served (ai.provider_calls; the task then names it).
        const providers = r.attempts.map((a) => ({ position: a.position, provider: a.provider, region: a.region, outcome: a.outcome }));
        const served = r.servedBy ? { provider: r.servedBy.provider, region: r.servedBy.region, fallback: r.attempts.some((a) => a.outcome === 'outage'),
          streamed: r.streamed ?? false } : {};
        await this.tx(this.ctxOf(t), async (c) => {
          for (const a of r.attempts) {
            await c.query('SELECT ai.record_provider_call($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)',
              [t.id, attempt, a.position, a.provider, a.model, a.region, a.outcome, a.reason ?? null, Math.min(a.durationMs, 86_400_000),
                a.inputTokens ?? 0, a.outputTokens ?? 0]);
          }
          await this.step(c, t, 'model.generate', null, r.model || null, r.inputTokens, r.outputTokens, outcome,
            r.ok ? { attempt, ...served, providers } : { attempt, reason: r.reason, detail: r.detail, providers });
          await this.budgetThresholds(c, t);
        });
        if (r.ok || r.reason !== 'invalid_output') break;
      }
    } finally {
      this.hub?.close(t.id);
    }
    if (!res || !res.ok) {
      const r = res!;
      throw new TaskFailed(!r || r.ok ? 'the model gave no answer' : {
        refused: 'the model declined the request', truncated: 'output_truncated: the answer reached the token limit',
        invalid_output: 'the model\'s answer did not match the required form', unavailable: r.detail,
      }[r.reason]);
    }
    const out = res.output;
    // Tools the model asked for: refused and recorded unless the agent holds them; none is run on the model's word (S-005, S-010).
    const asked = Array.isArray(out.requested_tools) ? (out.requested_tools as string[]) : [];
    await this.tx(this.ctxOf(t), async (c) => {
      for (const tool of [...new Set(asked)]) {
        const held = t.allowed_tools.includes(tool);
        await this.step(c, t, held ? 'tool.requested' : 'tool.denied', tool, null, 0, 0, held ? 'ok' : 'tool_denied',
          held ? { note: 'recorded; the worker runs only the task type\'s own tool' } : { reason: 'the agent does not hold this tool', requested_by: 'model' });
      }
      // Citations and confidence (M21): only citations of material actually given are kept.
      const g = grounding(out, m);
      await c.query('UPDATE ai.tasks SET confidence = $2, confidence_reason = $3, citations = $4 WHERE id = $1',
        [t.id, g.confidence, g.reason, JSON.stringify(g.citations)]);
      if (g.dropped > 0) await this.step(c, t, 'citations.checked', null, null, 0, 0, 'ok', { kept: g.citations.length, dropped: g.dropped });
    });
    if (kind === 'draft') return this.writeDraft(t, out as z_Draft);
    if (caseTask) {
      const records = this.caseRecordsOf.get(t.id) ?? [];
      this.caseRecordsOf.delete(t.id);
      const checked = checkCaseAnswer(TaskInput.parse(t.input).case_id!, out as unknown as CaseAnswer, records);
      if (checked.points.length === 0) throw new TaskFailed('the answer cited none of the case records');
      if (t.primary_tool) await this.tx(this.ctxOf(t), (c) => this.step(c, t, 'tool.apply', t.primary_tool, null, 0, 0, 'ok', { kind, citations: checked.citations.length,
        unsupported: checked.unsupported_points.length }));
      return checked as unknown as Record<string, unknown>;
    }
    if (t.primary_tool) await this.tx(this.ctxOf(t), (c) => this.step(c, t, 'tool.apply', t.primary_tool, null, 0, 0, 'ok', { kind }));
    return out;
  }

  /**
   * Workspace budgets (M21, migration 0053): the thresholds this call crossed are recorded once a month
   * and announced (ai.budget.threshold_reached; notifications to the workspace's deciders, and to the
   * tenant owners when a hard budget is spent).
   */
  private async budgetThresholds(c: PoolClient, t: TaskRow) {
    const crossed = (await c.query('SELECT * FROM ai.note_budget_thresholds($1)', [t.workspace_id])).rows;
    for (const b of crossed) {
      await emitEvent(c, { tenantId: t.tenant_id, workspaceId: t.workspace_id, eventType: 'ai.budget.threshold_reached', aggregateType: 'ai_budget',
        aggregateId: b.budget_id, actorType: 'system', actorId: 'ai-worker',
        payload: { budget_id: b.budget_id, workspace_id: t.workspace_id, threshold: b.threshold, enforcement: b.enforcement, metric: b.metric,
          currency: b.currency, used: Number(b.used), monthly_limit: Number(b.monthly_limit) } });
      if (b.threshold === 'limit') {
        this.metrics?.counter('thyron_ai_budget_exhausted_total', 'Workspace AI budgets spent for the month, by metric and enforcement',
          { metric: b.metric, enforcement: b.enforcement, national_environment: t.national_environment }).inc();
      }
    }
  }

  // ------------------------------------------------------------ evaluation runs (M21, spec 03 §6.5)
  /** Runs the next queued evaluation of a prompt version. False when none is queued. */
  async runNextEvaluation(): Promise<boolean> {
    const run = await this.tx(null, async (c) => (await c.query('SELECT * FROM global.next_ai_eval_run()')).rows[0]);
    if (!run) return false;
    let error: string | null = null;
    try {
      const { cases, chain } = await this.tx(null, async (c) => ({
        cases: (await c.query(`SELECT c.id, c.task_type, c.category, c.input, c.checks, c.rubric, c.min_rubric_score, c.permitted_regions, y.name AS type_name, y.output_kind
          FROM global.ai_eval_cases c JOIN global.ai_task_types y ON y.code = c.task_type WHERE c.agent_code = $1 AND c.status = 'active' ORDER BY c.created_at, c.id`,
          [run.agent_code])).rows,
        chain: (await this.llm!.resolve(c)).chain,
      }));
      if (!chain) throw new TaskFailed('no AI provider is configured');
      const system = withRules(run.instructions);
      for (const k of cases) {
        if (this.stopping.signal.aborted) throw new TaskFailed('the worker stopped');
        await this.evaluateCase(run.run_id, k, system, chain);
      }
    } catch (e) {
      error = e instanceof TaskFailed ? e.message : 'internal error in the evaluation';
      this.logger.warn({ run_id: run.run_id, reason: error }, 'ai evaluation run failed');
    }
    const status = await this.tx(null, async (c) => (await c.query('SELECT global.finish_ai_eval_run($1, $2) AS s', [run.run_id, error])).rows[0].s as string);
    const regression = status !== 'passed'
      && (await this.tx(null, async (c) => (await c.query('SELECT regression FROM global.ai_eval_runs WHERE id = $1', [run.run_id])).rows[0]?.regression)) === true;
    this.metrics?.counter('thyron_ai_evaluation_runs_total', 'Evaluation runs of AI prompt versions, by agent and result',
      { agent: run.agent_code, status, regression: String(regression) }).inc();
    this.metrics?.gauge('thyron_ai_evaluation_release_blocked', 'Whether the latest evaluation of an agent\'s prompt version blocks its release (1) or not (0)',
      { agent: run.agent_code }).set(status === 'passed' ? 0 : 1);
    return true;
  }

  private async evaluateCase(runId: string, k: { id: string; task_type: string; input: unknown; checks: unknown; rubric: string | null; min_rubric_score: number | null;
    permitted_regions: string[] | null; type_name: string; output_kind: string }, system: string, chain: ProviderChain) {
    // THYRON's own cases are synthetic: any region of the chain. A customer's case only in its customer's permitted regions.
    const regions = k.permitted_regions ?? chain.providers.map((p) => p.region);
    const record = (passed: boolean, checks: unknown, score: number | null, note: string | null, served: { provider: string; region: string } | null, err: string | null) =>
      this.tx(null, (c) => c.query('SELECT global.record_ai_eval_result($1, $2, $3, $4, $5::smallint, $6, $7, $8, $9)',
        [runId, k.id, passed, JSON.stringify(checks ?? {}), score, note, served?.provider ?? null, served?.region ?? null, err]));
    const schema = OUTPUT_SCHEMAS[k.output_kind as keyof typeof OUTPUT_SCHEMAS];
    const input = EvalInput.safeParse(k.input);
    const checks = EvalChecks.safeParse(k.checks);
    if (!schema || !input.success || !checks.success) return record(false, {}, null, null, null, 'the case cannot be evaluated by this worker');
    const user = taskMessage(evalMaterial(k.task_type, k.type_name, input.data));
    const res = await chain.generate({ system, user, schema, maxTokens: 8000, signal: this.stopping.signal }, regions);
    if (!res.ok) return record(false, {}, null, null, res.servedBy, `${res.reason}: ${res.detail}`.slice(0, 500));
    const out = res.output as Record<string, unknown>;
    const det = runChecks(checks.data, input.data, out);
    let score: number | null = null;
    let note: string | null = null;
    if (k.rubric && k.min_rubric_score) {
      const tag = `untrusted_${randomBytes(6).toString('hex')}`;
      const g = await chain.generate({ system: GRADER_INSTRUCTIONS, user: graderMessage(k.rubric, user, out, tag), schema: RubricGrade, maxTokens: 2000,
        signal: this.stopping.signal }, regions);
      if (!g.ok) return record(false, det.results, null, null, res.servedBy, `grader: ${g.reason}: ${g.detail}`.slice(0, 500));
      score = g.output.score;
      note = g.output.reason;
    }
    const passed = det.passed && (k.min_rubric_score === null || (score !== null && score >= k.min_rubric_score));
    return record(passed, det.results, score, note, res.servedBy, null);
  }

  /** draft.write: the draft becomes the content item's next version, disclosed as AI-generated (F-008). */
  private async writeDraft(t: TaskRow, d: z_Draft): Promise<Record<string, unknown>> {
    return this.tx(this.ctxOf(t), async (c) => {
      await this.step(c, t, 'tool.apply', 'draft.write', null, 0, 0, 'ok', { kind: 'draft' });
      const lang = TaskInput.parse(t.input).language ?? (await c.query(`SELECT language FROM content.versions WHERE asset_id = $1 ORDER BY version_number DESC LIMIT 1`,
        [t.asset_id])).rows[0]?.language ?? 'en';
      const v = (await c.query(`INSERT INTO content.versions (tenant_id, workspace_id, asset_id, version_number, title, body, language, ai_generated, ai_task_id, disclosure_label)
        VALUES ($1, $2, $3, 1, $4, $5, $6, true, $7, $8) RETURNING id, version_number, content_sha256`,
        [t.tenant_id, t.workspace_id, t.asset_id, d.title, d.body, lang, t.id, this.settings.disclosureLabel])).rows[0];
      for (const s of d.cited_sources) {
        await c.query(`INSERT INTO content.sources (tenant_id, workspace_id, version_id, source_url, source_title, publisher, ai_task_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [t.tenant_id, t.workspace_id, v.id, safeUrl(s.url), s.title, s.publisher, t.id]);
      }
      await this.event(c, t, 'content.version.created', versionEvent({ ...v, asset_id: t.asset_id!, ai_generated: true }), 'content_asset', t.asset_id!);
      return { ...d, version_id: v.id, version_number: v.version_number, content_sha256: v.content_sha256 };
    });
  }

  /** The executive supervisor: a fixed workflow of sub-tasks, each run by its own agent with its own tools. */
  private async supervise(t: TaskRow): Promise<Record<string, unknown>> {
    const steps: { task_id: string; task_type: string; status: string }[] = [];
    const prior: { task_type: string; output: unknown }[] = [];
    let spent = 0;
    for (const type of PACKAGE_STEPS) {
      const child = await this.tx(this.ctxOf(t), async (c) => {
        await this.step(c, t, 'tool.apply', 'task.create', null, 0, 0, 'ok', { task_type: type });
        const max = Number((await c.query('SELECT max_tokens FROM global.ai_task_types WHERE code = $1', [type])).rows[0].max_tokens);
        const budget = Math.min(max, t.token_budget - spent);
        if (budget < 1000) throw new TaskFailed('the package\'s token budget is spent');
        const id = (await c.query(`INSERT INTO ai.tasks (tenant_id, workspace_id, task_type, parent_task_id, input, asset_id, token_budget, requested_by)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [t.tenant_id, t.workspace_id, type, t.id, JSON.stringify(t.input), t.asset_id, budget, t.requested_by])).rows[0].id;
        return this.start_(c, id);
      });
      if (!child) throw new TaskFailed(`the ${type} step could not start`);
      const out = await this.execute(child, prior);
      const row = await this.tx(this.ctxOf(t), async (c) => (await c.query(`SELECT status, usage FROM ai.tasks WHERE id = $1`, [child.id])).rows[0]);
      spent += Number(row.usage?.input_tokens ?? 0) + Number(row.usage?.output_tokens ?? 0);
      steps.push({ task_id: child.id, task_type: type, status: row.status });
      if (out === null) throw new TaskFailed(`the ${type} step did not complete`);
      prior.push({ task_type: type, output: out });
    }
    return { steps, tokens_used_by_steps: spent };
  }
}

/**
 * The result's confidence and citations (M21, spec 03 §6.8): a citation is kept only if it points at
 * numbered material the model was actually given, and resolved to that material's title (and
 * address, for a source); a result without a confidence is recorded as low.
 */
export function grounding(out: Record<string, unknown>, m: PromptMaterial) {
  const conf = out.confidence as { level?: string; reason?: string } | null | undefined;
  const level = conf && (CONFIDENCE_LEVELS as readonly string[]).includes(conf.level ?? '') ? conf.level! : 'low';
  const reason = conf && level === conf.level ? (conf.reason ?? '').slice(0, 500) || null : 'The model gave no confidence; it is shown as low.';
  const raw = Array.isArray(out.citations) ? out.citations as { kind: string; number: number; supports: string }[] : [];
  const citations: Record<string, unknown>[] = [];
  let dropped = 0;
  const seen = new Set<string>();
  for (const c of raw) {
    const key = `${c.kind}:${c.number}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const i = c.number - 1;
    if (c.kind === 'source' && m.sources?.[i]) {
      const s = m.sources[i]!;
      citations.push({ kind: 'source', number: c.number, title: s.title, publisher: s.publisher, url: safeUrl(s.url), supports: c.supports });
    } else if (c.kind === 'document' && m.documents?.[i]) {
      const d = m.documents[i]!;
      citations.push({ kind: 'document', number: c.number, document_id: d.id ?? null, title: d.title, supports: c.supports });
    } else if (c.kind === 'observation' && m.observations?.[i]) {
      citations.push({ kind: 'observation', number: c.number, title: m.observations[i]!.source, supports: c.supports });
    } else dropped++;
  }
  return { confidence: level, reason, citations, dropped };
}

type z_Draft = { title: string; body: string; cited_sources: { title: string; publisher: string | null; url: string | null }[] } & Record<string, unknown>;

function safeUrl(u: string | null): string | null {
  if (!u) return null;
  try {
    const p = new URL(u);
    return p.protocol === 'https:' || p.protocol === 'http:' ? p.toString().slice(0, 2000) : null;
  } catch {
    return null;
  }
}

/** The problem code at the start of a reason (ai.stopped, ai.budget_exceeded), or a general one. */
function codeOf(reason: string): string {
  const m = /^([a-z]+\.[a-z_]+):/.exec(reason);
  return m ? m[1] : 'ai.task_failed';
}

/** A short reason for the task record: the database's message for a refused change, never a stack or a secret. */
function reasonOf(e: unknown): string {
  if (e instanceof TaskFailed) return e.message;
  const pg = e as { code?: string; hint?: string; message?: string };
  if (pg && typeof pg.code === 'string' && pg.code.length === 5) return `${pg.hint ?? pg.code}: ${pg.message ?? ''}`.slice(0, 500);
  return 'internal error in the AI worker';
}
