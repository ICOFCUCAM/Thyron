import { Controller, HttpCode, Inject, Optional, Post, Req } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import type { Request } from 'express';
import type { Pool } from 'pg';
import { WORKER_POOL } from '../ai/runner';
import { Public } from '../auth/decorators';
import { ApiProblem } from '../http/problem';
import { LOGGER } from '../logger.provider';
import { METRICS, MetricsRegistry } from '../metrics/registry';
import { EMAIL_ADAPTER, EmailEventRejected, recordEmailEvent, type EmailAdapter } from './notifications';

/** The receiver's path; app.ts keeps the raw body of requests to it, which the signature covers. */
export const EMAIL_EVENTS_PATH = '/api/v1/notifications/email-events';
export const EMAIL_EVENTS_MAX_BYTES = 256 * 1024;

const refused = () => new ApiProblem(401, 'notifications.signature_invalid', 'The delivery report is not signed by this deployment\'s e-mail provider');

/**
 * Delivery reports from the e-mail provider (M19): delivered, bounced,
 * complained, failed and so on, sent by its signed webhooks. No THYRON
 * sign-in: the provider's signature is the authentication, checked by the
 * adapter exactly as the provider signs (FlyttMail: Standard Webhooks,
 * src/notifications/flyttmail.ts), within a timestamp tolerance; the
 * database applies each provider event once (replay protection). Every
 * refusal is the same 401, including on a deployment where e-mail or its
 * webhook secret is not configured, so the answer reveals nothing. A report
 * THYRON does not track is acknowledged (204) and not recorded.
 */
@Public()
@Controller('api/v1/notifications/email-events')
export class EmailEventsController {
  constructor(@Optional() @Inject(EMAIL_ADAPTER) private readonly adapter: EmailAdapter | null,
              @Optional() @Inject(WORKER_POOL) private readonly pool: Pool | null,
              @Inject(LOGGER) private readonly logger: Logger,
              @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null = null) {}

  private count(result: string) {
    this.metrics?.counter('thyron_notification_email_events_total', 'Delivery reports received from the e-mail provider, by result', { result }).inc();
  }

  @Post()
  @HttpCode(204)
  async receive(@Req() req: Request): Promise<void> {
    const raw = (req as Request & { rawBody?: Buffer }).rawBody;
    const receiver = this.adapter?.events ?? null;
    if (!receiver || !this.pool || !Buffer.isBuffer(raw)) { this.count('refused'); throw refused(); }
    let event;
    try {
      event = receiver.verify(req.headers, raw);
    } catch (err) {
      this.count('refused');
      this.logger.warn({ adapter: this.adapter!.name, reason: err instanceof EmailEventRejected ? err.reason : 'error' }, 'e-mail delivery report refused');
      throw refused();
    }
    const result = await recordEmailEvent(this.pool, this.adapter!.name, event);
    this.count(result);
    if (result === 'unknown') this.logger.info({ adapter: this.adapter!.name, event_id: event.eventId }, 'e-mail delivery report for no queued e-mail');
  }
}
