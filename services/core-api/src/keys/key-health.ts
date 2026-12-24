import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import { LOGGER } from '../logger.provider';
import { METRICS, MetricsRegistry } from '../metrics/registry';
import { KEY_SERVICE, type KeyService } from './key-service';

/**
 * Checks that the key service answers (THY-MON-62, runbook
 * key-service-unreachable): thyron_key_service_up is 1 when it does, 0 when
 * it does not; with the key service down, customers that use their own key
 * cannot read or write protected data. Only where a key service is configured.
 */
@Injectable()
export class KeyServiceHealth implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private last: boolean | null = null;

  constructor(@Optional() @Inject(KEY_SERVICE) private readonly service: KeyService | null,
              @Inject(METRICS) private readonly metrics: MetricsRegistry, @Inject(LOGGER) private readonly logger: Logger) {}

  get enabled() { return this.service != null; }

  async checkOnce(): Promise<boolean> {
    if (!this.service) return false;
    const up = await this.service.health().catch(() => false);
    this.metrics.gauge('thyron_key_service_up', 'Whether the key service of customer-managed keys answers (1) or not (0)', { key_service: this.service.kind }).set(up ? 1 : 0);
    this.metrics.gauge('thyron_key_service_last_check_timestamp_seconds', 'When the key service was last checked (Unix time)', { key_service: this.service.kind })
      .set(Math.floor(Date.now() / 1000));
    if (up !== this.last) (up ? this.logger.info.bind(this.logger) : this.logger.warn.bind(this.logger))({ key_service: this.service.kind, up }, 'key service reachability');
    this.last = up;
    return up;
  }

  start(intervalMs: number) {
    if (!this.service || intervalMs <= 0 || this.timer) return;
    void this.checkOnce();
    this.timer = setInterval(() => { void this.checkOnce(); }, intervalMs);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }
}
