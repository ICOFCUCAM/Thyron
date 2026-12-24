import { randomBytes } from 'node:crypto';
import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import type { Pool, PoolClient } from 'pg';
import { CONNECTORS, type ConnectorRegistry, type SocialConnector } from '../accounts/connectors';
import { CREDENTIAL_VAULT, type CredentialVault } from '../accounts/vault';
import { WORKER_POOL } from '../ai/runner';
import { setContext, type DbContext } from '../db/db.service';
import { emitEvent } from '../events/outbox';
import { EVIDENCE_STORE, readObject, recordStoredObject, type EvidenceStore } from '../intelligence/evidence-store';
import { LOGGER } from '../logger.provider';
import { METRICS, MetricsRegistry } from '../metrics/registry';
import { MediaRejected, processMedia, sniff, type Tools } from './media';

export const STUDIO_SETTINGS = Symbol('STUDIO_SETTINGS');
export interface StudioSettings {
  /** ffmpeg and ffprobe (absolute paths) and the time limit; null: media are not processed on this process. */
  tools: Tools | null;
  /** Seconds before expiry a token is refreshed. */
  refreshWindowSeconds: number;
  /** Days an inbox item keeps its text and author; null: the inbox is off. */
  inboxRetentionDays: number | null;
  inboxIntervalSeconds: number;
}

const WORKER_ID = 'studio-worker';
/** How far back the first read of an account's inbox goes. */
const INBOX_FIRST_LOOKBACK_MS = 24 * 3600 * 1000;

/**
 * The content studio's worker (M21), on the workers' login:
 *  - media processing (review item 154): each upload is decoded by ffmpeg in
 *    a separate process (see media.ts), measured, re-encoded without its
 *    metadata, and given a rendition per platform; a file the decoder refuses
 *    is rejected, a failure of the tools is retried (five attempts);
 *  - the scheduled token refresh (review item 167): authorisations expiring
 *    within the window are refreshed at the platform before they expire; the
 *    new token goes to the vault and the database records only its
 *    reference; a refusal, or three failures in a row, marks the account as
 *    needing attention. Tokens are never logged: errors are recorded as codes;
 *  - the social inbox (review item 167): replies and mentions of each
 *    connected, verified official account, from the platform's official API,
 *    where the profile configures it and INBOX_RETENTION_DAYS is set; and the
 *    retention round that removes their text and author afterwards.
 * Metrics feed THY-MON-54 (media queue stuck) and THY-MON-55 (token refresh failing).
 */
@Injectable()
export class StudioRunner implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private draining = false;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(@Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null,
              @Inject(CONNECTORS) private readonly connectors: ConnectorRegistry,
              @Inject(CREDENTIAL_VAULT) private readonly vault: CredentialVault,
              @Inject(EVIDENCE_STORE) private readonly store: EvidenceStore,
              @Inject(STUDIO_SETTINGS) private readonly settings: StudioSettings,
              @Inject(LOGGER) private readonly logger: Logger,
              @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null = null) {
    this.metrics?.counter('thyron_media_processed_total', 'Media files the studio worker processed, by outcome', { outcome: 'ready' });
    this.metrics?.counter('thyron_token_refresh_total', 'Scheduled token refreshes, by outcome', { outcome: 'refreshed' });
  }

  get enabled(): boolean { return this.pool != null; }
  get mediaEnabled(): boolean { return this.enabled && this.settings.tools !== null; }

  start(intervalMs: number) {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => { void this.tick().catch((err) => this.logger.error({ err }, 'studio worker failed')); }, intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.draining = true;
    await this.chain.catch(() => undefined);
  }

  /** One round: media, refreshes, inboxes, retention and the metrics. Serialised with itself. */
  tick(): Promise<unknown> {
    if (!this.enabled) return Promise.resolve();
    this.chain = this.chain.catch(() => undefined).then(async () => {
      let n = 0;
      if (this.settings.tools) while (n++ < 20 && !this.draining && (await this.nextMedia())) { /* next */ }
      n = 0;
      while (n++ < 50 && !this.draining && (await this.nextRefresh())) { /* next */ }
      if (this.settings.inboxRetentionDays !== null) {
        n = 0;
        while (n++ < 20 && !this.draining && (await this.nextInbox())) { /* next */ }
        await this.tx(null, (c) => c.query('SELECT accounts.anonymise_inbox(500)'));
      }
      await this.sample();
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

  private ctx(tenantId: string, workspaceId: string): DbContext {
    return { tenantId, workspaceId, actorId: '', scope: 'workspace' };
  }

  private count(name: string, help: string, outcome: string) {
    this.metrics?.counter(name, help, { outcome }).inc();
  }

  // ---------------------------------------------------------------- media
  private async nextMedia(): Promise<boolean> {
    const job = await this.tx(null, async (c) => (await c.query('SELECT * FROM content.next_media_job(600)')).rows[0]);
    if (!job) return false;
    const ctx = this.ctx(job.tenant_id, job.workspace_id);
    const m = await this.tx(ctx, async (c) => (await c.query('SELECT id, storage_key, mime_type, media_type, status FROM content.media_assets WHERE id = $1', [job.media_id])).rows[0]);
    if (!m || m.status !== 'processing') {
      await this.tx(ctx, (c) => c.query('SELECT content.finish_media_job($1, true, NULL)', [job.job_id]));
      return true;
    }
    try {
      const { bytes } = await readObject(this.store, job.tenant_id, m.storage_key);
      if (!bytes) throw new MediaRejected('media.file_missing');
      const s = sniff(bytes);
      if (!s || s.mime !== m.mime_type) throw new MediaRejected('media.type_mismatch');
      if (s.kind === 'document') {
        await this.tx(ctx, async (c) => {
          await c.query(`UPDATE content.media_assets SET status = 'ready' WHERE id = $1`, [m.id]);
          await c.query('SELECT content.finish_media_job($1, true, NULL)', [job.job_id]);
        });
        this.count('thyron_media_processed_total', 'Media files the studio worker processed, by outcome', 'ready');
        return true;
      }
      const out = await processMedia(this.settings.tools!, bytes, s);
      const stored: { r: (typeof out.renditions)[number]; o: Awaited<ReturnType<EvidenceStore['put']>> }[] = [];
      for (const r of out.renditions) stored.push({ r, o: await this.store.put(job.tenant_id, r.bytes, { purpose: 'media' }) });
      await this.tx(ctx, async (c) => {
        for (const { r, o } of stored) {
          await recordStoredObject(c, job.tenant_id, this.store.backend, 'media', o);
          await c.query(`INSERT INTO content.media_renditions (tenant_id, workspace_id, media_id, target, mime_type, width, height, size_bytes, storage_key, content_sha256)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (media_id, target) DO NOTHING`,
            [job.tenant_id, job.workspace_id, m.id, r.target, r.mime, r.width, r.height, r.bytes.length, o.ref, o.sha256]);
        }
        await c.query(`UPDATE content.media_assets SET status = 'ready', width = $2, height = $3, duration_ms = $4 WHERE id = $1`,
          [m.id, out.probe.width, out.probe.height, out.probe.durationMs]);
        await c.query('SELECT content.finish_media_job($1, true, NULL)', [job.job_id]);
        await emitEvent(c, { tenantId: job.tenant_id, workspaceId: job.workspace_id, eventType: 'content.media.ready', aggregateType: 'media_asset', aggregateId: m.id,
          actorType: 'service', actorId: WORKER_ID, payload: { media_id: m.id, renditions: stored.map((x) => x.r.target) } });
      });
      this.count('thyron_media_processed_total', 'Media files the studio worker processed, by outcome', 'ready');
    } catch (e) {
      if (e instanceof MediaRejected) {
        await this.tx(ctx, async (c) => {
          await c.query(`UPDATE content.media_assets SET status = 'rejected', rejection_reason = $2 WHERE id = $1`, [m.id, e.code]);
          await c.query('SELECT content.finish_media_job($1, true, NULL)', [job.job_id]);
        });
        this.count('thyron_media_processed_total', 'Media files the studio worker processed, by outcome', 'rejected');
      } else {
        // The tools failed (or the store): retried, at most five times.
        await this.tx(ctx, (c) => c.query('SELECT content.finish_media_job($1, false, $2)', [job.job_id, 'media.processing_failed']));
        this.count('thyron_media_processed_total', 'Media files the studio worker processed, by outcome', 'failed');
        this.logger.warn({ media_id: m.id, job_id: job.job_id }, 'media processing failed; it will be retried');
      }
    }
    return true;
  }

  // ---------------------------------------------------------------- token refresh
  private connector(platform: string): SocialConnector | null {
    try { return this.connectors.get(platform); } catch { return null; }
  }

  private async nextRefresh(): Promise<boolean> {
    const r = await this.tx(null, async (c) => (await c.query('SELECT * FROM accounts.next_token_refresh($1, 600)', [this.settings.refreshWindowSeconds])).rows[0]);
    if (!r) return false;
    const ctx = this.ctx(r.tenant_id, r.workspace_id);
    const fail = async (reason: string, permanent: boolean) => {
      const attention = await this.tx(ctx, async (c) => {
        const a = (await c.query('SELECT accounts.fail_token_refresh($1, $2, $3, 900) AS a', [r.account_id, reason, permanent])).rows[0].a as boolean;
        if (a) await emitEvent(c, { tenantId: r.tenant_id, workspaceId: r.workspace_id, eventType: 'account.needs_attention', aggregateType: 'social_account',
          aggregateId: r.account_id, actorType: 'service', actorId: WORKER_ID, payload: { account_id: r.account_id, reason } });
        return a;
      });
      this.count('thyron_token_refresh_total', 'Scheduled token refreshes, by outcome', permanent ? 'refused' : 'failed');
      this.logger.warn({ account_id: r.account_id, reason, needs_attention: attention }, 'scheduled token refresh failed');
    };
    const connector = this.connector(r.platform_code);
    if (!connector) { await fail('accounts.connector_not_configured', false); return true; }
    const secret = await this.vault.get(r.token_reference).catch(() => null);
    const refreshToken = secret?.refresh_token;
    if (!refreshToken) { await fail('accounts.no_refresh_token', true); return true; }
    let fresh;
    try {
      fresh = await connector.refreshAuthorisation(refreshToken);
    } catch (e) {
      const code = (e as { code?: string }).code;
      await fail(code === 'accounts.platform_refused' ? 'accounts.refresh_refused' : 'accounts.refresh_unreachable', code === 'accounts.platform_refused');
      return true;
    }
    const ref = await this.vault.put(`accounts/${r.account_id}/${randomBytes(8).toString('hex')}`, {
      access_token: fresh.accessToken, ...(fresh.refreshToken ? { refresh_token: fresh.refreshToken } : { refresh_token: refreshToken }),
    }, { tenantId: r.tenant_id });
    try {
      await this.tx(ctx, async (c) => {
        const expires = fresh.expiresIn ? new Date(Date.now() + fresh.expiresIn * 1000).toISOString() : null;
        await c.query('SELECT accounts.complete_token_refresh($1, $2, $3, $4, $5)', [r.account_id, r.authorisation_id, ref, fresh.scopes, expires]);
        await emitEvent(c, { tenantId: r.tenant_id, workspaceId: r.workspace_id, eventType: 'account.authorised', aggregateType: 'social_account', aggregateId: r.account_id,
          actorType: 'service', actorId: WORKER_ID, payload: { account_id: r.account_id, workspace_id: r.workspace_id, scopes: fresh.scopes, expires_at: expires, refreshed: true } });
      });
    } catch (e) {
      await this.vault.destroy(ref).catch(() => undefined);
      await fail('accounts.refresh_not_recorded', false);
      this.logger.warn({ err: e instanceof Error ? e.message : 'error', account_id: r.account_id }, 'refreshed token not recorded');
      return true;
    }
    await this.vault.destroy(r.token_reference).catch(() => undefined);
    this.count('thyron_token_refresh_total', 'Scheduled token refreshes, by outcome', 'refreshed');
    return true;
  }

  // ---------------------------------------------------------------- the social inbox
  private async nextInbox(): Promise<boolean> {
    const a = await this.tx(null, async (c) => (await c.query('SELECT * FROM accounts.next_inbox_sync($1, 300)', [this.settings.inboxIntervalSeconds])).rows[0]);
    if (!a) return false;
    const connector = this.connector(a.platform_code);
    const since = a.synced_at ? new Date(a.synced_at) : new Date(Date.now() - INBOX_FIRST_LOOKBACK_MS);
    const startedAt = new Date();
    const token = (await this.vault.get(a.token_reference).catch(() => null))?.access_token ?? null;
    const res = connector?.listInteractions && token
      ? await connector.listInteractions(token, since, { externalAccountId: a.external_account_id })
      : { result: 'unsupported' as const };
    const ctx = this.ctx(a.tenant_id, a.workspace_id);
    await this.tx(ctx, async (c) => {
      if (res.result === 'ok') {
        const until = new Date(Date.now() + this.settings.inboxRetentionDays! * 86400_000).toISOString();
        for (const it of res.items) {
          await c.query(`INSERT INTO accounts.inbox_items (tenant_id, workspace_id, account_id, platform_item_id, kind, text, author_handle, in_reply_to_post_id,
              received_at, retention_until)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT DO NOTHING`,
            [a.tenant_id, a.workspace_id, a.account_id, it.id, it.kind, it.text, it.authorHandle, it.inReplyTo, it.receivedAt.toISOString(), until]);
        }
      }
      // An unsupported or failed read is retried at the next interval; a successful one moves the window on.
      await c.query('SELECT accounts.finish_inbox_sync($1, $2)', [a.account_id, res.result === 'ok' ? startedAt.toISOString() : null]);
    });
    return true;
  }

  // ---------------------------------------------------------------- metrics
  private async sample() {
    if (!this.metrics) return;
    try {
      await this.tx(null, async (c) => {
        const m = (await c.query('SELECT * FROM content.media_queue_stats()')).rows[0];
        this.metrics!.gauge('thyron_media_jobs_waiting', 'Media files waiting to be processed (queued or running), all tenants of this deployment').set(Number(m.queued));
        this.metrics!.gauge('thyron_media_oldest_waiting_seconds', 'Age of the oldest media file waiting to be processed (THY-MON-54)').set(Number(m.oldest_seconds));
        this.metrics!.gauge('thyron_media_jobs_failed_24h', 'Media files given up after five failed attempts in the last 24 hours').set(Number(m.failed_24h));
        const t = (await c.query('SELECT * FROM accounts.token_refresh_stats()')).rows[0];
        this.metrics!.gauge('thyron_accounts_needing_attention', 'Connected accounts whose scheduled token refresh failed and need a person (THY-MON-55)').set(Number(t.needing_attention));
        this.metrics!.gauge('thyron_tokens_expiring_unrefreshed', 'Active authorisations expiring within the hour and not yet refreshed (THY-MON-55)').set(Number(t.expiring_unrefreshed));
        this.metrics!.gauge('thyron_studio_sample_timestamp_seconds', 'When the studio worker last read its queues (Unix time)').set(Math.floor(Date.now() / 1000));
      });
    } catch (err) {
      this.logger.warn({ err }, 'studio queues could not be read');
    }
  }
}
