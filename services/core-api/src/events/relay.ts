import { Inject, Injectable, OnModuleDestroy, Optional } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import type { Pool } from 'pg';
import { LOGGER } from '../logger.provider';
import { METRICS, MetricsRegistry } from '../metrics/registry';

/** The relay's own login (migration 0001's thyron_relay; RELAY_DATABASE_URL): it reads the outbox and records deliveries, nothing else. */
export const RELAY_POOL = Symbol('RELAY_POOL');
export const RELAY_SETTINGS = Symbol('RELAY_SETTINGS');
/** The subscribers the relay delivers to, in the order given (in-process; and a broker adapter where the deployment configures one, M22). */
export const EVENT_SUBSCRIBERS = Symbol('EVENT_SUBSCRIBERS');

export interface RelaySettings {
  /** Events claimed per round. */
  batch: number;
  /** Deliveries of one event before it is set aside as a dead letter (NFR-RL-05: 5). */
  maxAttempts: number;
  /** First back-off in seconds; doubled at each further attempt, at most an hour (migration 0038). */
  backoffSeconds: number;
}

/** One event as the relay hands it to a subscriber (the outbox row, events.claim_batch). */
export interface RelayedEvent {
  id: string;
  seq: number;
  tenantId: string | null;
  workspaceId: string | null;
  eventType: string;
  eventVersion: number;
  aggregateType: string;
  aggregateId: string;
  correlationId: string | null;
  actorType: string;
  actorId: string | null;
  payload: Record<string, unknown>;
  occurredAt: Date;
  /** Deliveries already attempted (0 on the first). */
  attempts: number;
}

/**
 * A consumer of outbox events. Delivery is at least once, in order per
 * aggregate: a subscriber must be idempotent (record the event id it handled,
 * for example in events.processed_events). Throwing makes the relay retry the
 * event later for every subscriber that accepts it.
 */
export interface EventSubscriber {
  /** Stable, lower-case name: used in metrics and processed_events. */
  readonly name: string;
  accepts(eventType: string): boolean;
  deliver(event: RelayedEvent): Promise<void>;
  /** Releases connections at shutdown (a broker's). */
  close?(): Promise<void>;
}

/**
 * An external message broker (M22: NATS JetStream, src/events/nats.ts, where
 * EVENT_BROKER=nats; none by default). publish resolves only once the broker
 * has stored the message; messageId (the event id) lets the broker keep one
 * copy of an event the relay delivers again. The envelope is the event
 * catalogue's (packages/contracts/events/catalogue.md).
 */
export interface BrokerAdapter {
  readonly name: string;
  publish(subject: string, envelope: Record<string, unknown>, messageId: string): Promise<void>;
  close?(): Promise<void>;
}

/** The catalogue envelope of an event (specification 05 §4). */
export function eventEnvelope(e: RelayedEvent): Record<string, unknown> {
  return { event_id: e.id, event_type: e.eventType, event_version: e.eventVersion, occurred_at: e.occurredAt.toISOString(), tenant_id: e.tenantId,
    workspace_id: e.workspaceId, aggregate_type: e.aggregateType, aggregate_id: e.aggregateId, correlation_id: e.correlationId,
    actor: { type: e.actorType, id: e.actorId }, payload: e.payload };
}

const PUBLISH_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];

/**
 * Wraps a broker adapter as a subscriber of every event (subject = event type; message id = event id, for the
 * broker's de-duplication). With metrics: the publish time, the lag from the event's commit to the broker's
 * acknowledgement (THY-MON-65) and failed publishes.
 */
export function brokerSubscriber(adapter: BrokerAdapter, accepts: (eventType: string) => boolean = () => true, metrics: MetricsRegistry | null = null): EventSubscriber {
  return {
    name: `broker_${adapter.name}`, accepts,
    close: adapter.close ? () => adapter.close!() : undefined,
    deliver: async (e) => {
      const started = process.hrtime.bigint();
      try {
        await adapter.publish(e.eventType, eventEnvelope(e), e.id);
      } catch (err) {
        metrics?.counter('thyron_broker_publish_failures_total', 'Events the message broker did not acknowledge (the relay retries them)', { broker: adapter.name }).inc();
        throw err;
      }
      metrics?.histogram('thyron_broker_publish_seconds', 'Time to publish one event to the message broker until it acknowledged', PUBLISH_BUCKETS,
        { broker: adapter.name }).observe(Number(process.hrtime.bigint() - started) / 1e9);
      metrics?.histogram('thyron_broker_publish_lag_seconds', 'Outbox commit to the message broker\'s acknowledgement (THY-MON-65)', LAG_BUCKETS,
        { broker: adapter.name }).observe(Math.max(0, (Date.now() - e.occurredAt.getTime()) / 1000));
    },
  };
}

interface ClaimRow {
  id: string; seq: string; tenant_id: string | null; workspace_id: string | null; event_type: string; event_version: number; aggregate_type: string;
  aggregate_id: string; correlation_id: string | null; actor_type: string; actor_id: string | null; payload: Record<string, unknown>; occurred_at: Date; attempts: number;
}

export interface RelayRound { claimed: number; delivered: number; retried: number; deadLettered: number }

const LAG_BUCKETS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60];

/**
 * The outbox relay (specification 05 §4; NFR-RL-04, NFR-RL-05, NFR-PF-10,
 * ALR-04). Each round claims, in one transaction, the oldest pending event
 * of each aggregate (events.claim_batch, SKIP LOCKED: several relays share
 * the work and never deliver the same event at once), hands each to every
 * subscriber that accepts it, and records the outcome in the same
 * transaction (events.record_delivery): delivered; retried after an
 * exponential back-off; or, after the retry limit, set aside as a dead
 * letter that THYRON staff replay or discard (global-admin). If the process
 * dies mid-round nothing is recorded and the events are delivered again:
 * at least once. A later event of an aggregate waits until the earlier one
 * is delivered or set aside: in order per aggregate.
 */
@Injectable()
export class OutboxRelay implements OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private stopping = false;

  constructor(@Optional() @Inject(RELAY_POOL) private readonly pool: Pool | null,
              @Inject(RELAY_SETTINGS) private readonly settings: RelaySettings,
              @Inject(EVENT_SUBSCRIBERS) private readonly subscribers: EventSubscriber[],
              @Inject(LOGGER) private readonly logger: Logger,
              @Optional() @Inject(METRICS) private readonly metrics: MetricsRegistry | null = null) {
    for (const s of subscribers) if (!/^[a-z][a-z0-9_]{1,62}$/.test(s.name)) throw new Error(`invalid subscriber name ${s.name}`);
  }

  get enabled(): boolean { return this.pool != null; }

  start(intervalMs: number) {
    if (!this.enabled || this.timer) return;
    this.timer = setInterval(() => { void this.runOnce().catch((err) => this.logger.error({ err }, 'outbox relay round failed')); }, intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy() {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.chain.catch(() => undefined);
    for (const s of this.subscribers) await s.close?.().catch(() => undefined);
    await this.pool?.end().catch(() => undefined);
  }

  /** One round, serialised with any round in progress. */
  runOnce(): Promise<RelayRound> {
    if (!this.enabled || this.stopping) return Promise.resolve({ claimed: 0, delivered: 0, retried: 0, deadLettered: 0 });
    const next = this.chain.catch(() => undefined).then(() => this.round());
    this.chain = next;
    return next;
  }

  /** Rounds until nothing is due (tests, and catching up after an outage). */
  async drain(maxRounds = 50): Promise<RelayRound> {
    const total: RelayRound = { claimed: 0, delivered: 0, retried: 0, deadLettered: 0 };
    for (let i = 0; i < maxRounds; i++) {
      const r = await this.runOnce();
      total.claimed += r.claimed; total.delivered += r.delivered; total.retried += r.retried; total.deadLettered += r.deadLettered;
      if (r.claimed === 0) break;
    }
    return total;
  }

  private async round(): Promise<RelayRound> {
    const out: RelayRound = { claimed: 0, delivered: 0, retried: 0, deadLettered: 0 };
    const c = await this.pool!.connect();
    try {
      await c.query('BEGIN');
      await c.query('SET LOCAL ROLE thyron_relay');
      const rows = (await c.query<ClaimRow>('SELECT * FROM events.claim_batch($1)', [this.settings.batch])).rows;
      out.claimed = rows.length;
      for (const r of rows) {
        const e: RelayedEvent = { id: r.id, seq: Number(r.seq), tenantId: r.tenant_id, workspaceId: r.workspace_id, eventType: r.event_type,
          eventVersion: r.event_version, aggregateType: r.aggregate_type, aggregateId: r.aggregate_id, correlationId: r.correlation_id, actorType: r.actor_type,
          actorId: r.actor_id, payload: r.payload ?? {}, occurredAt: r.occurred_at, attempts: r.attempts };
        const failure = await this.deliver(e);
        const outcome = (await c.query<{ o: string }>('SELECT events.record_delivery($1, $2, $3, $4, $5) AS o',
          [e.id, failure === null, failure, this.settings.maxAttempts, this.settings.backoffSeconds])).rows[0]!.o;
        if (outcome === 'delivered') {
          out.delivered++;
          this.metrics?.counter('thyron_events_emitted_total', 'Outbox events delivered by the relay, by event type', { event_type: e.eventType }).inc();
          this.observeLag(e);
        } else if (outcome === 'retry') {
          out.retried++;
        } else {
          out.deadLettered++;
          this.metrics?.counter('thyron_dead_letter_messages_total', 'Events set aside after the retry limit (ALR-04)', { stream: 'outbox', consumer: failure?.split(':')[0] ?? 'unknown' }).inc();
          this.logger.warn({ event_id: e.id, event_type: e.eventType, attempts: e.attempts + 1 }, 'outbox event set aside as a dead letter');
        }
        this.metrics?.counter('thyron_outbox_deliveries_total', 'Outbox delivery attempts by outcome', { outcome }).inc();
      }
      const h = (await c.query<{ pending: string; retrying: string; oldest_pending_seconds: number; dead_letters_open: string }>('SELECT * FROM events.relay_health()')).rows[0]!;
      await c.query('COMMIT');
      if (this.metrics) {
        this.metrics.gauge('thyron_outbox_oldest_unpublished_age_seconds', 'Age of the oldest event the relay has not yet delivered (NFR-PF-10, THY-MON-07)').set(Number(h.oldest_pending_seconds));
        this.metrics.gauge('thyron_outbox_pending_events', 'Outbox events not yet delivered (including those waiting for a retry)').set(Number(h.pending));
        this.metrics.gauge('thyron_outbox_retrying_events', 'Outbox events waiting for a retry').set(Number(h.retrying));
        this.metrics.gauge('thyron_dead_letters_open', 'Dead letters not yet replayed or discarded by THYRON staff (THY-MON-47)').set(Number(h.dead_letters_open));
      }
      return out;
    } catch (err) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }
  }

  /** null when every subscriber that accepts the event took it; else "subscriber: reason". */
  private async deliver(e: RelayedEvent): Promise<string | null> {
    for (const s of this.subscribers) {
      if (!s.accepts(e.eventType)) continue;
      try {
        await s.deliver(e);
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'failed';
        this.logger.warn({ event_id: e.id, event_type: e.eventType, subscriber: s.name, err }, 'event delivery failed');
        return `${s.name}: ${reason}`.slice(0, 2000);
      }
    }
    return null;
  }

  private observeLag(e: RelayedEvent) {
    if (!this.metrics) return;
    const lag = Math.max(0, (Date.now() - e.occurredAt.getTime()) / 1000);
    this.metrics.histogram('thyron_event_delivery_lag_seconds', 'Outbox commit to delivery by the relay (NFR-PF-10)', LAG_BUCKETS, { consumer: 'relay' }).observe(lag);
  }
}
