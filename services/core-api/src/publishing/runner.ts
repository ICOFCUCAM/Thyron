import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { CONNECTORS, type ConnectorRegistry, type MediaItem, type PublishOutcome, type SocialConnector } from '../accounts/connectors';
import { PLATFORM_PROFILES } from '../accounts/platforms/profiles';
import { signDelivery } from '../studio/media';
import { CREDENTIAL_VAULT, type CredentialVault } from '../accounts/vault';
import { WORKER_POOL } from '../ai/runner';
import { setContext, type DbContext } from '../db/db.service';
import { emitEvent } from '../events/outbox';
import { LOGGER } from '../logger.provider';

export const PUBLISHING_SETTINGS = Symbol('PUBLISHING_SETTINGS');
export interface PublishingSettings {
  runOnRequest: boolean;
  /** Signed delivery of a version's media to the platforms (M21): this API's public address and the signing key. Without it, media are not sent. */
  mediaDelivery?: { baseUrl: string; key: string; ttlSeconds: number } | null;
}

const WORKER_ID = 'publishing-worker';

interface JobDetails {
  id: string; tenant_id: string; workspace_id: string; status: string; created_by: string; version_id: string; account_id: string;
  idempotency_key: string; attempts_made: number; platform_code: string; title: string | null; body: string | null; ai_generated: boolean;
  disclosure_label: string | null; attribution_statement: string | null; paid_advertising: boolean | null; sponsor_disclosure: string | null;
  token_reference: string | null; external_account_id: string | null; created_at: Date;
  /** The public notice of the correction the job publishes (M21), placed before the text. */
  correction_notice?: string | null;
}

/** How far before the job a matching post is still taken as the job's (clock differences between THYRON and the platform). */
const LOOKUP_SKEW_MS = 120_000;

/** The text published: the version, then the campaign's attribution, the sponsor disclosure and the AI disclosure (specification 09). */
export function publicationText(j: Pick<JobDetails, 'title' | 'body' | 'ai_generated' | 'disclosure_label' | 'attribution_statement' | 'paid_advertising' | 'sponsor_disclosure'>
  & { correction_notice?: string | null }): string {
  return [j.correction_notice ?? null, j.title, j.body, j.attribution_statement, j.paid_advertising ? j.sponsor_disclosure : null, j.ai_generated ? j.disclosure_label : null]
    .filter((x): x is string => typeof x === 'string' && x.trim().length > 0).join('\n\n');
}

/**
 * The publishing worker (specification 04 §8; ADR-0031). It takes due jobs
 * from the database queue and moves them only through the database's
 * functions, which check the gate again, count attempts, respect rate limits
 * and hold jobs while a kill switch is on. Each attempt is committed as
 * started before the platform is called, so a crash can never lead to a
 * second post: an attempt whose result is unknown is ambiguous, and an
 * ambiguous job is retried only after the platform says it has no such post.
 * Tokens are read from the vault for the call and never stored or logged.
 */
@Injectable()
export class PublishingRunner implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  /** Set at shutdown: no new work is taken. */
  private draining = false;
  private chain: Promise<number> = Promise.resolve(0);

  constructor(@Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null,
              @Inject(CONNECTORS) private readonly connectors: ConnectorRegistry,
              @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
              @Inject(PUBLISHING_SETTINGS) private readonly settings: PublishingSettings,
              @Inject(LOGGER) private readonly logger: Logger) {}

  get enabled(): boolean { return this.pool != null; }

  nudge() {
    if (this.enabled && this.settings.runOnRequest) setImmediate(() => { void this.drain().catch((err) => this.logger.error({ err }, 'publishing worker failed')); });
  }

  start(intervalMs: number) {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => { void this.drain().catch((err) => this.logger.error({ err }, 'publishing worker failed')); }, intervalMs);
    this.timer.unref();
  }

  /** The pool belongs to the AI worker, which closes it. */
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // Scale-down protection (M15): the job in hand finishes; no new one is taken.
    this.draining = true;
    await this.chain.catch(() => undefined);
  }

  /** Works through due jobs and takedowns until none is left (or `max`). */
  drain(max = 50): Promise<number> {
    if (!this.enabled) return Promise.resolve(0);
    this.chain = this.chain.catch(() => 0).then(async () => {
      let n = 0;
      while (n < max && !this.draining && ((await this.nextJob()) || (await this.nextTakedown()))) n++;
      return n;
    });
    return this.chain;
  }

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

  private ctxOf(j: { tenant_id: string; workspace_id: string; created_by?: string | null }): DbContext {
    return { tenantId: j.tenant_id, workspaceId: j.workspace_id, actorId: j.created_by ?? '', scope: 'workspace' };
  }

  private event(c: PoolClient, j: { id: string; tenant_id: string; workspace_id: string }, type: string, payload: Record<string, unknown>) {
    return emitEvent(c, { tenantId: j.tenant_id, workspaceId: j.workspace_id, eventType: type, aggregateType: 'publishing_job', aggregateId: j.id,
      actorType: 'service', actorId: WORKER_ID, payload });
  }

  private async details(c: PoolClient, id: string): Promise<JobDetails> {
    return (await c.query(
      `SELECT j.id, j.tenant_id, j.workspace_id, j.status, j.created_by, j.version_id, j.account_id, j.idempotency_key, j.attempts_made, j.created_at,
              s.external_account_id,
              p.code AS platform_code, v.title, v.body,
              -- M21: the label the country's rules or the customer's policy require (content.publication_disclosure, migration 0053).
              (v.ai_generated OR content.publication_disclosure(v.id) IS NOT NULL) AS ai_generated, content.publication_disclosure(v.id) AS disclosure_label,
              m.attribution_statement, m.paid_advertising, m.sponsor_disclosure, k.public_notice AS correction_notice,
              (SELECT a.token_reference FROM accounts.authorisations a WHERE a.account_id = j.account_id AND a.status = 'active'
                ORDER BY a.created_at DESC LIMIT 1) AS token_reference
         FROM publishing.jobs j JOIN content.versions v ON v.id = j.version_id JOIN accounts.social_accounts s ON s.id = j.account_id
         JOIN global.platforms p ON p.id = s.platform_id LEFT JOIN publishing.campaigns m ON m.id = j.campaign_id
         LEFT JOIN editorial.corrections k ON k.id = j.correction_id
        WHERE j.id = $1`, [id])).rows[0];
  }

  private connector(platform: string): SocialConnector | null {
    try { return this.connectors.get(platform); } catch { return null; }
  }

  private async token(ref: string | null): Promise<string | null> {
    if (!ref) return null;
    const t = await this.vault.get(ref).catch(() => null);
    return t?.access_token ?? null;
  }

  /** False when no job is due. */
  private async nextJob(): Promise<boolean> {
    const claimed = await this.tx(null, async (c) => {
      const q = (await c.query('SELECT * FROM publishing.next_job()')).rows[0];
      if (!q) return undefined;
      await setContext(c, this.ctxOf(q));
      if (q.status === 'started') {
        // A worker stopped during this attempt: its result is unknown.
        const d = await this.details(c, q.job_id);
        await c.query(`SELECT publishing.finish_attempt($1, 'ambiguous', 'publishing.worker_interrupted', 'The worker stopped during the attempt', NULL, NULL, NULL)`, [d.id]);
        await this.event(c, d, 'publishing.job.failed', { job_id: d.id, attempt_no: d.attempts_made, outcome: 'ambiguous', error_code: 'publishing.worker_interrupted' });
        return null;
      }
      if (q.status === 'ambiguous') return { kind: 'reconcile' as const, job: await this.details(c, q.job_id) };
      const s = (await c.query('SELECT attempt_no, reason FROM publishing.start_attempt($1)', [q.job_id])).rows[0];
      const d = await this.details(c, q.job_id);
      if (s.attempt_no === null) {
        if (d.status === 'failed') await this.event(c, d, 'publishing.job.failed', { job_id: d.id, attempt_no: d.attempts_made, outcome: 'failed', error_code: s.reason });
        return null;
      }
      await this.event(c, d, 'publishing.job.started', { job_id: d.id, attempt_no: s.attempt_no });
      return { kind: 'publish' as const, job: d };
    });
    if (claimed === undefined) return false;
    if (claimed === null) return true;
    if (claimed.kind === 'reconcile') await this.reconcile(claimed.job);
    else await this.publish(claimed.job);
    return true;
  }

  /**
   * The version's media as the platform receives them (M21): its own
   * rendition (or the library's), at a signed address that expires. Empty
   * where the platform takes no media from THYRON (the text is published
   * alone, as the preview showed). A medium whose rights expired since the
   * approval stops the job.
   */
  private async mediaFor(j: JobDetails): Promise<{ media: MediaItem[] } | { error: string; detail: string }> {
    const facts = PLATFORM_PROFILES.find((p) => p.platformCode === j.platform_code)?.preview;
    const takes = facts ? facts.media.images + facts.media.videos > 0 : false;
    const rows = await this.tx(this.ctxOf(j), async (c) => (await c.query(
      `SELECT m.id, m.media_type, m.mime_type, m.storage_key, m.size_bytes, content.media_usable(m.id) AS usable,
              (SELECT row_to_json(x) FROM (SELECT r.storage_key, r.mime_type, r.size_bytes, r.target FROM content.media_renditions r
                 WHERE r.media_id = m.id AND r.target IN ($2, 'web') ORDER BY (r.target = $2) DESC LIMIT 1) x) AS rendition
         FROM content.version_media vm JOIN content.media_assets m ON m.id = vm.media_id
        WHERE vm.version_id = $1 AND m.media_type IN ('image', 'video') ORDER BY vm.position`, [j.version_id, j.platform_code])).rows);
    if (rows.length === 0 || !takes) return { media: [] };
    if (rows.some((r) => !r.usable)) return { error: 'media.rights_expired', detail: 'A medium of the version is retired or its rights have expired' };
    const d = this.settings.mediaDelivery;
    if (!d) return { error: 'publishing.media_delivery_not_configured', detail: 'Media delivery (MEDIA_DELIVERY_BASE_URL) is not configured' };
    const exp = Math.floor(Date.now() / 1000) + d.ttlSeconds;
    return { media: rows.map((r) => {
      const f = r.rendition ?? { storage_key: r.storage_key, mime_type: r.mime_type, size_bytes: r.size_bytes };
      const token = signDelivery(d.key, { tenant: j.tenant_id, ref: f.storage_key, mime: f.mime_type, exp });
      return { kind: r.media_type as 'image' | 'video', url: `${d.baseUrl.replace(/\/$/, '')}/media-delivery/${token}`, mimeType: f.mime_type, sizeBytes: Number(f.size_bytes) };
    }) };
  }

  private async publish(j: JobDetails) {
    const connector = this.connector(j.platform_code);
    const text = publicationText(j);
    let out: PublishOutcome;
    const m = connector?.publishing ? await this.mediaFor(j) : { media: [] };
    if (!connector?.publishing) {
      out = { outcome: 'failed', code: 'publishing.not_supported', detail: `No publishing connector is configured for ${j.platform_code}`, retryable: false };
    } else if ('error' in m) {
      out = { outcome: 'failed', code: m.error, detail: m.detail, retryable: false };
    } else if (connector.publishing.requiresMedia && m.media.length === 0) {
      // These platforms publish only images or videos: the version has none.
      out = { outcome: 'failed', code: 'publishing.media_required', detail: `${j.platform_code} publishes only images or videos`, retryable: false };
    } else if (connector.publishing.maxTextLength !== null && text.length > connector.publishing.maxTextLength) {
      out = { outcome: 'failed', code: 'publishing.content_too_long', detail: `${text.length} characters; ${j.platform_code} takes ${connector.publishing.maxTextLength}`, retryable: false };
    } else {
      const token = await this.token(j.token_reference);
      out = token === null
        ? { outcome: 'failed', code: 'publishing.authorisation_invalid', detail: 'No active authorisation in the vault', retryable: false }
        : await connector.publishContent(token, { text, idempotencyKey: j.idempotency_key, externalAccountId: j.external_account_id, title: j.title,
            ...(m.media.length > 0 ? { media: m.media } : {}) });
    }
    await this.tx(this.ctxOf(j), async (c) => {
      const status = (await c.query('SELECT publishing.finish_attempt($1, $2, $3, $4, $5, $6, $7, $8) AS s', [j.id, out.outcome === 'published' ? 'succeeded' : out.outcome,
        out.outcome === 'published' ? null : out.code, out.outcome === 'published' ? null : out.detail, out.outcome === 'failed' ? out.retryable : null,
        out.outcome === 'published' ? out.externalId : null, out.outcome === 'published' ? out.url ?? null : null,
        out.outcome === 'failed' ? out.retryAfterSeconds ?? null : null])).rows[0].s as string;
      await this.afterResult(c, j, status, out.outcome === 'published' ? null : out.code, out.outcome);
    });
  }

  private async reconcile(j: JobDetails) {
    const connector = this.connector(j.platform_code);
    const token = await this.token(j.token_reference);
    const r = connector?.publishing?.lookup && token !== null
      ? await connector.findPublication(token, j.idempotency_key, await this.lookupHint(j))
      : { result: 'unknown' as const, detail: connector?.publishing?.lookup ? 'No active authorisation in the vault' : `${j.platform_code} offers no lookup` };
    await this.tx(this.ctxOf(j), async (c) => {
      const status = (await c.query('SELECT publishing.reconcile($1, $2, $3, $4, $5) AS s', [j.id, r.result, r.result === 'found' ? r.externalId : null,
        r.result === 'found' ? r.url ?? null : null, r.result === 'unknown' ? r.detail : null])).rows[0].s as string;
      await this.afterResult(c, j, status, status === 'failed' ? 'publishing.unreconciled' : null, 'ambiguous');
    }).catch((err) => this.logger.warn({ err, job_id: j.id }, 'reconciliation not recorded'));
  }

  /** What a platform without a lookup by key matches on: the exact text, from the job's creation, not another job's receipt. */
  private async lookupHint(j: JobDetails) {
    const excludeIds = await this.tx(this.ctxOf(j), async (c) => (await c.query(
      `SELECT r.external_post_id FROM publishing.receipts r JOIN publishing.jobs o ON o.id = r.job_id WHERE o.account_id = $1 AND o.id <> $2`,
      [j.account_id, j.id])).rows.map((x) => x.external_post_id as string)).catch(() => [] as string[]);
    return { externalAccountId: j.external_account_id, text: publicationText(j), title: j.title,
      since: new Date(new Date(j.created_at).getTime() - LOOKUP_SKEW_MS), excludeIds };
  }

  private async afterResult(c: PoolClient, j: JobDetails, status: string, code: string | null, outcome: string) {
    if (status === 'completed') {
      const r = (await c.query('SELECT external_post_id, published_at FROM publishing.receipts WHERE job_id = $1', [j.id])).rows[0];
      await this.event(c, j, 'publishing.job.completed', { job_id: j.id, account_id: j.account_id, version_id: j.version_id,
        external_post_id: r.external_post_id, published_at: r.published_at });
    } else if (status === 'failed' || status === 'ambiguous' || (status === 'queued' && outcome === 'failed')) {
      const attempt = (await c.query('SELECT attempts_made, last_error FROM publishing.jobs WHERE id = $1', [j.id])).rows[0];
      await this.event(c, j, 'publishing.job.failed', { job_id: j.id, attempt_no: attempt.attempts_made,
        outcome: status === 'ambiguous' ? 'ambiguous' : 'failed', error_code: code ?? attempt.last_error, will_retry: status === 'queued' || status === 'ambiguous' });
    }
  }

  /** False when no takedown is pending. */
  private async nextTakedown(): Promise<boolean> {
    const claimed = await this.tx(null, async (c) => {
      const q = (await c.query('SELECT * FROM publishing.next_takedown()')).rows[0];
      if (!q) return undefined;
      await setContext(c, this.ctxOf(q));
      const r = (await c.query(`SELECT r.id, r.job_id, r.external_post_id, j.tenant_id, j.workspace_id, j.created_by, j.account_id
        FROM publishing.receipts r JOIN publishing.jobs j ON j.id = r.job_id WHERE r.id = $1`, [q.receipt_id])).rows[0];
      return { r, d: await this.details(c, r.job_id) };
    });
    if (!claimed) return false;
    const { r, d } = claimed;
    const connector = this.connector(d.platform_code);
    const token = await this.token(d.token_reference);
    const out = !connector?.publishing?.takedown
      ? { result: 'unsupported' as const, detail: `${d.platform_code} offers no takedown; remove the post at the platform` }
      : token === null ? { result: 'failed' as const, detail: 'No active authorisation in the vault' } : await connector.deletePublication(token, r.external_post_id, { externalAccountId: d.external_account_id });
    await this.tx(this.ctxOf(d), async (c) => {
      await c.query('SELECT publishing.record_takedown($1, $2, $3)', [r.id, out.result, out.detail ?? null]);
      await this.event(c, d, out.result === 'removed' ? 'publishing.post.removed' : 'publishing.post.removal_failed',
        { job_id: d.id, receipt_id: r.id, external_post_id: r.external_post_id, result: out.result });
    }).catch((err) => this.logger.warn({ err, receipt_id: r.id }, 'takedown not recorded'));
    return true;
  }
}
