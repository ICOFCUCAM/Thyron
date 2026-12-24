import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { WORKER_POOL } from '../ai/runner';
import { LOGGER } from '../logger.provider';
import { METRICS, MetricsRegistry } from '../metrics/registry';
import { EMAIL_ADAPTER, type EmailAdapter } from '../notifications/notifications';
import { STATUS_SECRETS, statusLinkToken, type StatusSecrets } from './status-links';

export const RELIABILITY_SETTINGS = Symbol('RELIABILITY_SETTINGS');
export interface ReliabilitySettings {
  intervalMs: number;
  emailBatch: number;
  statusPageEnabled: boolean;
  /** The status page's public address, for links in e-mails. */
  statusPageUrl: string | null;
  /** Where the page's content is published (PUT, JSON); null publishes nothing. */
  publishUrl: string | null;
  publishTimeoutMs: number;
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>;
const SUMMARY_KINDS: Record<string, { result: string; success: string; label: string; help: string }> = {
  restore_test: { result: 'thyron_restore_check_last_result', success: 'thyron_restore_check_last_success_timestamp_seconds', label: 'check', help: 'restore check' },
  chaos: { result: 'thyron_chaos_test_last_result', success: 'thyron_chaos_test_last_success_timestamp_seconds', label: 'experiment', help: 'chaos experiment' },
  synthetic: { result: 'thyron_synthetic_journey_last_result', success: 'thyron_synthetic_journey_last_success_timestamp_seconds', label: 'journey', help: 'synthetic journey' },
  canary: { result: 'thyron_canary_analysis_last_result', success: 'thyron_canary_analysis_last_success_timestamp_seconds', label: 'analysis', help: 'canary analysis' },
};

/**
 * The reliability worker (M22), on the workers' login:
 *  - the reliability gauges, from the recorded runs (restore tests, chaos
 *    experiments, synthetic journeys, canary analyses: THY-MON-11, -66, -67);
 *  - the status page's automated component health, its subscription
 *    e-mails (through the deployment's e-mail adapter, FlyttMail where
 *    configured) and, where a host is configured, the published page;
 *  - the support SLA timers (breaches escalate and notify staff) and their
 *    gauges, and the monthly service-level reports.
 * Each job is serialised with itself; the database functions are safe to
 * run from several workers.
 */
@Injectable()
export class ReliabilityRunner implements OnModuleDestroy {
  private timers: NodeJS.Timeout[] = [];
  private chains = new Map<string, Promise<unknown>>();
  private lastPublished: string | null = null;

  constructor(@Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null,
              @Inject(RELIABILITY_SETTINGS) private readonly settings: ReliabilitySettings,
              @Inject(STATUS_SECRETS) private readonly secrets: StatusSecrets,
              @Inject(LOGGER) private readonly logger: Logger,
              @Optional() @Inject(EMAIL_ADAPTER) private readonly email: EmailAdapter | null = null,
              @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null = null) {}

  /** How the page is sent to its host (replaced in tests). */
  fetchImpl: Fetch = (u, i) => fetch(u, i);

  get enabled(): boolean { return this.pool != null; }
  /** Status e-mails go out only where the page is on, its address and link key are set, and an e-mail adapter is configured. */
  get statusEmailEnabled(): boolean {
    return this.settings.statusPageEnabled && this.settings.statusPageUrl !== null && this.secrets.linkSecret !== null && this.email !== null;
  }

  start() {
    if (!this.enabled || this.timers.length > 0) return;
    const every = (ms: number, name: string, job: () => Promise<unknown>) => {
      const t = setInterval(() => { void this.serial(name, job).catch((err) => this.fail(name, err)); }, ms);
      t.unref();
      this.timers.push(t);
    };
    every(this.settings.intervalMs, 'reliability', () => this.tick());
    every(24 * 3600 * 1000, 'reliability_daily', () => this.daily());
    const first = setTimeout(() => { void this.serial('reliability', () => this.tick()).catch((err) => this.fail('reliability', err)); }, 5000);
    first.unref();
    this.timers.push(first);
  }

  async onModuleDestroy() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    await Promise.all([...this.chains.values()].map((p) => p.catch(() => undefined)));
  }

  private fail(name: string, err: unknown) {
    this.metrics?.counter('thyron_scheduled_job_failures_total', 'Scheduled platform-operations jobs that failed', { job: name }).inc();
    this.logger.error({ err, job: name }, 'scheduled job failed');
  }

  private serial<T>(name: string, job: () => Promise<T>): Promise<T> {
    const next = (this.chains.get(name) ?? Promise.resolve()).catch(() => undefined).then(job);
    this.chains.set(name, next);
    return next;
  }

  private ran(job: string) {
    this.metrics?.gauge('thyron_scheduled_job_last_success_timestamp_seconds', 'When a scheduled platform-operations job last completed (THY-MON-46)', { job })
      .set(Math.floor(Date.now() / 1000));
  }

  private async tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool!.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE thyron_worker');
      await c.query(`SELECT set_config('app.tenant_id', '', true), set_config('app.workspace_id', '', true), set_config('app.actor_id', '', true), set_config('app.scope', '', true)`);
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

  /** One round: health, SLA timers, gauges, e-mails and the published page. */
  async tick() {
    if (!this.enabled) return { components: 0, breaches: 0, emails: { sent: 0, failed: 0 }, published: false };
    const { components, breaches } = await this.tx(async (c) => ({
      components: Number((await c.query('SELECT status.refresh_component_health() AS n')).rows[0].n),
      breaches: ((await c.query('SELECT organisation.check_support_sla() AS r')).rows[0].r ?? []).length as number,
    }));
    if (breaches > 0) this.logger.warn({ breaches }, 'support tickets breached their service level');
    await this.sampleGauges();
    const emails = await this.sendStatusEmails();
    const published = await this.publishStatus();
    this.ran('reliability');
    return { components, breaches, emails, published };
  }

  /** Once a day: the previous month's service-level reports, and subscriptions no longer needed. */
  async daily() {
    if (!this.enabled) return { reports: 0, pruned: 0 };
    const out = await this.tx(async (c) => {
      const period = (await c.query(`SELECT (date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 month')::date::text AS p`)).rows[0].p as string;
      const reports = Number((await c.query('SELECT operations.generate_service_level_reports($1::date, NULL) AS n', [period])).rows[0].n);
      const pruned = Number((await c.query('SELECT status.prune_subscribers() AS n')).rows[0].n);
      return { reports, pruned };
    });
    this.ran('reliability_daily');
    return out;
  }

  /** The gauges the reliability alerts read (METRICS.md). */
  async sampleGauges() {
    if (!this.enabled || !this.metrics) return;
    const m = this.metrics;
    const { summary, support, levels } = await this.tx(async (c) => ({
      summary: (await c.query('SELECT * FROM operations.reliability_summary()')).rows,
      support: (await c.query('SELECT * FROM organisation.support_health()')).rows,
      levels: (await c.query(`SELECT e AS edition, (operations.current_service_level(e)).availability_objective AS objective,
                                     (operations.current_service_level(e)).status AS status
                                FROM unnest(ARRAY['institutional','enterprise','agency','national','sovereign']) e`)).rows,
    }));
    for (const [kind, g] of Object.entries(SUMMARY_KINDS)) {
      const rows = summary.filter((r) => r.kind === kind);
      m.replaceGauge(g.result, `The latest ${g.help}'s result: 1 passed, 0 failed (aborted runs are not results)`, rows.filter((r) => r.last_result !== 'aborted')
        .map((r) => ({ labels: { [g.label]: r.check_name, environment: r.environment }, value: r.last_result === 'passed' ? 1 : 0 })));
      m.replaceGauge(g.success, `When a ${g.help} last passed (Unix seconds)`, rows.filter((r) => r.last_success_at)
        .map((r) => ({ labels: { [g.label]: r.check_name, environment: r.environment }, value: Math.floor(new Date(r.last_success_at).getTime() / 1000) })));
      if (kind === 'synthetic') {
        m.replaceGauge('thyron_synthetic_journey_last_run_timestamp_seconds', 'When a synthetic journey last finished, whatever its result (Unix seconds)',
          rows.map((r) => ({ labels: { journey: r.check_name, environment: r.environment }, value: Math.floor(new Date(r.last_finished_at).getTime() / 1000) })));
        m.replaceGauge('thyron_synthetic_journey_runs_30d', 'Synthetic journey runs in the last 30 days (aborted runs excluded)',
          rows.map((r) => ({ labels: { journey: r.check_name, environment: r.environment }, value: Number(r.runs_30d) })));
        m.replaceGauge('thyron_synthetic_journey_passed_30d', 'Synthetic journey runs that passed in the last 30 days',
          rows.map((r) => ({ labels: { journey: r.check_name, environment: r.environment }, value: Number(r.passed_30d) })));
      }
    }
    m.replaceGauge('thyron_support_tickets_open', 'Open support tickets, by priority', support.map((r) => ({ labels: { priority: r.priority }, value: Number(r.open) })));
    m.replaceGauge('thyron_support_tickets_response_overdue', 'Open support tickets past their first-response time, by priority',
      support.map((r) => ({ labels: { priority: r.priority }, value: Number(r.response_overdue) })));
    m.replaceGauge('thyron_support_tickets_breached_30d', 'Support tickets that breached a response or update time in the last 30 days, by priority',
      support.map((r) => ({ labels: { priority: r.priority }, value: Number(r.breached_30d) })));
    m.replaceGauge('thyron_edition_availability_objective', 'The availability objective in force per edition (status placeholder until the owner approves it)',
      levels.map((r) => ({ labels: { edition: r.edition, status: r.status }, value: Number(r.objective) })));
  }

  /** Sends due status-page e-mails (confirmations and incident updates). */
  async sendStatusEmails(): Promise<{ sent: number; failed: number }> {
    if (!this.enabled || !this.statusEmailEnabled) return { sent: 0, failed: 0 };
    return this.serial('status_email', async () => {
      const due = await this.tx(async (c) => (await c.query('SELECT * FROM status.claim_emails($1)', [this.settings.emailBatch])).rows);
      let sent = 0; let failed = 0;
      const base = this.settings.statusPageUrl!.replace(/\/+$/, '');
      for (const e of due) {
        const token = statusLinkToken(this.secrets.linkSecret!, e.subscriber_id);
        const lang = e.language as 'en' | 'fr' | 'ar';
        const pick = (t: Record<string, string> | null) => (t ? (t[lang] ?? t.en ?? t.fr ?? t.ar ?? '') : '');
        const params: Record<string, unknown> = {
          language: lang, status_page: base,
          confirm_link: `${base}/${lang}/subscription/confirm#${token}`, unsubscribe_link: `${base}/${lang}/subscription/cancel#${token}`,
        };
        if (e.kind === 'status.incident_update') {
          Object.assign(params, { reference: `THY-${String(e.incident_number).padStart(5, '0')}`, impact: e.impact, status: e.incident_status,
            title: pick(e.title), message: pick(e.message), components: (e.components ?? []).join(','), incident_link: `${base}/${lang}/incidents/${e.incident_id}` });
        }
        let ok = true; let error: string | null = null;
        try {
          await this.email!.send({ deliveryId: e.email_id, tenantId: '', to: e.email, kind: e.kind, severity: e.impact === 'critical' || e.impact === 'major' ? 'critical' : 'info',
            subjectType: e.kind === 'status.incident_update' ? 'status_incident' : 'status_subscription', subjectId: e.incident_id ?? e.subscriber_id,
            params, createdAt: new Date(e.created_at), path: '/' });
        } catch (err) {
          ok = false; error = err instanceof Error ? err.message.slice(0, 500) : 'send failed';
        }
        await this.tx((c) => c.query('SELECT status.record_email($1, $2, $3)', [e.email_id, ok, error]));
        if (ok) sent++; else failed++;
      }
      if (this.metrics) {
        this.metrics.counter('thyron_status_emails_total', 'Status-page e-mails handed to the adapter, by outcome', { outcome: 'sent' }).inc(sent);
        this.metrics.counter('thyron_status_emails_total', 'Status-page e-mails handed to the adapter, by outcome', { outcome: 'failed' }).inc(failed);
      }
      return { sent, failed };
    });
  }

  /** Publishes the page's content where the owner configured a host; nothing otherwise. Unchanged content is not sent again. */
  async publishStatus(): Promise<boolean> {
    if (!this.enabled || !this.settings.statusPageEnabled || this.settings.publishUrl === null) return false;
    const feed = await this.tx(async (c) => (await c.query('SELECT status.feed() AS f')).rows[0].f);
    const body = JSON.stringify(feed);
    const fingerprint = JSON.stringify({ ...feed, generated_at: undefined });
    if (fingerprint === this.lastPublished) return false;
    const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'THYRON-status/1' };
    if (this.secrets.publishToken) headers.authorization = `Bearer ${this.secrets.publishToken}`;
    const res = await this.fetchImpl(this.settings.publishUrl, { method: 'PUT', headers, body, redirect: 'error', signal: AbortSignal.timeout(this.settings.publishTimeoutMs) });
    const ok = res.ok;
    this.metrics?.counter('thyron_status_publications_total', 'Publications of the status page to its host, by outcome', { outcome: ok ? 'published' : 'failed' }).inc();
    if (!ok) throw new Error(`status page host answered ${res.status}`);
    this.lastPublished = fingerprint;
    this.metrics?.gauge('thyron_status_page_last_published_timestamp_seconds', 'When the status page was last published to its host (Unix seconds)').set(Math.floor(Date.now() / 1000));
    return true;
  }
}
