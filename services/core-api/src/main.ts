import { createLogger, startTracing } from '@thyron/observability';
import { Pool } from 'pg';
import { ControlEvidenceRunner } from './assurance/control-evidence.runner';
import { KeyServiceHealth } from './keys/key-health';
import { AiRunner } from './ai/runner';
import { PublishingRunner } from './publishing/runner';
import { StudioRunner } from './studio/studio.runner';
import { MonitoringRunner } from './intelligence/monitoring.runner';
import { CollectorService } from './intelligence/collectors/collector.service';
import { TenantDeletionRunner } from './portability/deletion.runner';
import { DataExportRunner } from './portability/export.runner';
import { PartnerExpiryRunner } from './global/partner-expiry.runner';
import { CommercialLifecycleRunner } from './global/commercial-lifecycle.runner';
import { OutboxRelay } from './events/relay';
import { CaseWebhookRunner } from './intelligence/case-webhooks';
import { OperationsRunner } from './compliance/operations.runner';
import { EnrichmentRunner } from './intelligence/enrichment.runner';
import { IntegrationsRunner } from './integrations/runner';
import { ReliabilityRunner } from './reliability/reliability.runner';
import { createApp } from './app';
import { staffVerifierConfig, TokenVerifier } from './auth/token-verifier';
import { isControlPlane, loadConfig, platformEnabled } from './config/config';
import { MetricsRegistry } from './metrics/registry';
import { QueueSampler, residencyStartupProblems } from './metrics/queue-sampler';
import { startMetricsServer } from './metrics/server';

async function main() {
  const tracing = startTracing('core-api');
  const config = loadConfig();
  const logger = createLogger({ service: 'core-api', level: config.LOG_LEVEL });
  const pool = new Pool({ connectionString: config.DATABASE_URL, max: config.DATABASE_POOL_MAX, application_name: 'thyron-core-api' });
  pool.on('error', (err) => logger.error({ err }, 'idle database client error'));
  // The global control plane runs only where its four settings are present (an internal instance).
  const staff = platformEnabled(config);
  const staffPool = staff ? new Pool({ connectionString: config.PLATFORM_DATABASE_URL, max: 5, application_name: 'thyron-global-admin' }) : null;
  staffPool?.on('error', (err) => logger.error({ err }, 'idle staff database client error'));
  // The workers (publishing, monitoring and reports, data exports; and AI where a provider is
  // configured, M6) run with their own login where it is configured. The AI worker also needs a provider.
  // The control plane (M15) runs no tenant workers, whatever is configured.
  const control = isControlPlane(config);
  const workerPool = config.WORKER_DATABASE_URL && !control
    ? new Pool({ connectionString: config.WORKER_DATABASE_URL, max: 3, application_name: 'thyron-worker' }) : null;
  workerPool?.on('error', (err) => logger.error({ err }, 'idle worker database client error'));
  // The partner-expiry check (M16) has its own login, on the control plane (and in development); never on a data plane.
  const partnerExpiryPool = config.PARTNER_EXPIRY_DATABASE_URL && config.THYRON_PLANE !== 'data'
    ? new Pool({ connectionString: config.PARTNER_EXPIRY_DATABASE_URL, max: 1, application_name: 'thyron-partner-expiry' }) : null;
  partnerExpiryPool?.on('error', (err) => logger.error({ err }, 'idle partner-expiry database client error'));
  // The contract-lifecycle check (M18) likewise: its own login, on the control plane (and in development).
  const commercialLifecyclePool = config.COMMERCIAL_LIFECYCLE_DATABASE_URL && config.THYRON_PLANE !== 'data'
    ? new Pool({ connectionString: config.COMMERCIAL_LIFECYCLE_DATABASE_URL, max: 1, application_name: 'thyron-commercial-lifecycle' }) : null;
  commercialLifecyclePool?.on('error', (err) => logger.error({ err }, 'idle contract-lifecycle database client error'));
  // The control-evidence collectors (M22) likewise: their own login (a member of thyron_platform_admin), on the control plane only.
  const controlEvidencePool = config.CONTROL_EVIDENCE_DATABASE_URL && config.THYRON_PLANE !== 'data'
    ? new Pool({ connectionString: config.CONTROL_EVIDENCE_DATABASE_URL, max: 1, application_name: 'thyron-control-evidence' }) : null;
  controlEvidencePool?.on('error', (err) => logger.error({ err }, 'idle control-evidence database client error'));
  // The outbox relay (M18) has its own login (thyron_relay): it reads the outbox and records deliveries, nothing else.
  const relayPool = config.RELAY_DATABASE_URL
    ? new Pool({ connectionString: config.RELAY_DATABASE_URL, max: 2, application_name: 'thyron-outbox-relay' }) : null;
  relayPool?.on('error', (err) => logger.error({ err }, 'idle relay database client error'));
  // A read replica for dashboards and analytics (M22), where the deployment names one; same login as the primary.
  const readPool = config.DATABASE_READ_URL
    ? new Pool({ connectionString: config.DATABASE_READ_URL, max: config.DATABASE_READ_POOL_MAX, application_name: 'thyron-core-api-read', connectionTimeoutMillis: 3000 }) : null;
  readPool?.on('error', (err) => logger.error({ err }, 'idle read-replica client error'));
  // A data plane's workers start only on a deployment registered in their own region (M15).
  if (workerPool && config.THYRON_PLANE === 'data') {
    const problems = await residencyStartupProblems(workerPool, config.THYRON_REGION!, config.THYRON_DEPLOYMENT_CODE ?? null);
    if (problems.length > 0) throw new Error(`residency: ${problems.join('; ')}`);
  }
  const metrics = new MetricsRegistry();
  const draining = metrics.gauge('thyron_worker_draining', 'Set to 1 once this process has begun to shut down and takes no new work');
  draining.set(0);
  if (config.THYRON_PLANE) metrics.gauge('thyron_plane_info', 'The plane this process runs as, and its home region', { plane: config.THYRON_PLANE, home_region: config.THYRON_REGION! }).set(1);
  if (control) metrics.gauge('thyron_control_plane_regions', 'How many regions the global control plane runs in (CONTROL_PLANE_REGIONS)').set(config.CONTROL_PLANE_REGIONS.length);
  const app = await createApp({
    config, logger, pool, verifier: new TokenVerifier(config),
    staffPool, staffVerifier: staff ? new TokenVerifier(staffVerifierConfig(config)) : null, workerPool, partnerExpiryPool, commercialLifecyclePool, metrics, relayPool, controlEvidencePool, readPool,
  });
  await app.listen(config.PORT, '0.0.0.0');
  const sampler = workerPool
    ? new QueueSampler(workerPool, metrics, logger, config.THYRON_PLANE === 'data' ? { region: config.THYRON_REGION!, deploymentCode: config.THYRON_DEPLOYMENT_CODE ?? null } : null)
    : null;
  const metricsServer = config.METRICS_PORT ? await startMetricsServer(metrics, config.METRICS_PORT) : null;
  sampler?.start(config.QUEUE_METRICS_INTERVAL_MS);
  const runner = app.get(AiRunner);
  runner.start(config.AI_RUNNER_INTERVAL_MS);
  app.get(PublishingRunner).start(config.PUBLISHING_INTERVAL_MS);
  app.get(MonitoringRunner).start(config.MONITORING_INTERVAL_MS);
  // Enrichment (M21): entities, duplicates, narratives, watchlists, saved-search alerts, translations, credibility and escalation.
  app.get(EnrichmentRunner).start(config.ENRICHMENT_INTERVAL_MS);
  // The content studio's worker (M21): media processing, scheduled token refresh and the social inbox.
  app.get(StudioRunner).start(config.STUDIO_INTERVAL_MS);
  // Public-information collectors (M17): only where COLLECTORS_ENABLED and the workers have their login.
  app.get(CollectorService).start(config.COLLECTOR_INTERVAL_MS);
  app.get(DataExportRunner).start(config.DATA_EXPORT_INTERVAL_MS);
  app.get(TenantDeletionRunner).start(config.TENANT_DELETION_INTERVAL_MS);
  // Signed case-event webhooks to customers' systems (M21): only where CASE_WEBHOOKS_ENABLED.
  app.get(CaseWebhookRunner).start(config.CASE_WEBHOOKS_INTERVAL_MS);
  const relay = app.get(OutboxRelay);
  relay.start(config.RELAY_INTERVAL_MS);
  const operations = app.get(OperationsRunner);
  operations.start();
  // Web Push, signed webhooks and the guest-access expiry (M21): where the workers have their login.
  const integrations = app.get(IntegrationsRunner);
  integrations.start();
  app.get(ReliabilityRunner).start();
  const partnerExpiry = app.get(PartnerExpiryRunner);
  partnerExpiry.start(config.PARTNER_EXPIRY_INTERVAL_MS);
  const lifecycle = app.get(CommercialLifecycleRunner);
  lifecycle.start(config.COMMERCIAL_LIFECYCLE_INTERVAL_MS);
  // M22: the key service's reachability (customer-managed keys) and the scheduled control evidence.
  app.get(KeyServiceHealth).start(config.KEY_SERVICE_HEALTH_INTERVAL_MS);
  app.get(ControlEvidenceRunner).start(config.CONTROL_EVIDENCE_INTERVAL_MS);
  logger.info({ port: config.PORT, plane: config.THYRON_PLANE ?? null, region: config.THYRON_REGION ?? null, global_control_plane: staff,
    ai_worker: runner.enabled, workers: workerPool !== null, partner_expiry: partnerExpiry.enabled, commercial_lifecycle: lifecycle.enabled, outbox_relay: relay.enabled,
    scheduled_operations: operations.enabled, read_replica: readPool !== null, event_broker: config.EVENT_BROKER, rum: config.RUM_ENABLED, notification_email: operations.emailEnabled, integrations: integrations.enabled, web_push: integrations.pushEnabled, metrics_port: config.METRICS_PORT ?? null }, 'core-api listening');
  const stop = async () => {
    draining.set(1);
    // The sampler uses the workers' pool, which the AI runner ends at shutdown: stop it first.
    await sampler?.stop();
    await app.close();
    metricsServer?.close();
    await tracing?.shutdown();
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

main().catch((err) => {
  // Configuration errors name fields only; never print the environment.
  process.stderr.write(`core-api failed to start: ${err instanceof Error ? err.message : 'unknown error'}\n`);
  process.exit(1);
});
