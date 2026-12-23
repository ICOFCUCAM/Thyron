import { createLogger, startTracing } from '@thyron/observability';
import { Pool } from 'pg';
import { AiRunner } from './ai/runner';
import { PublishingRunner } from './publishing/runner';
import { MonitoringRunner } from './intelligence/monitoring.runner';
import { TenantDeletionRunner } from './portability/deletion.runner';
import { DataExportRunner } from './portability/export.runner';
import { PartnerExpiryRunner } from './global/partner-expiry.runner';
import { createApp } from './app';
import { staffVerifierConfig, TokenVerifier } from './auth/token-verifier';
import { loadConfig, platformEnabled } from './config/config';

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
  const workerPool = config.WORKER_DATABASE_URL
    ? new Pool({ connectionString: config.WORKER_DATABASE_URL, max: 3, application_name: 'thyron-worker' }) : null;
  workerPool?.on('error', (err) => logger.error({ err }, 'idle worker database client error'));
  const app = await createApp({
    config, logger, pool, verifier: new TokenVerifier(config),
    staffPool, staffVerifier: staff ? new TokenVerifier(staffVerifierConfig(config)) : null, workerPool,
  });
  await app.listen(config.PORT, '0.0.0.0');
  const runner = app.get(AiRunner);
  runner.start(config.AI_RUNNER_INTERVAL_MS);
  app.get(PublishingRunner).start(config.PUBLISHING_INTERVAL_MS);
  app.get(MonitoringRunner).start(config.MONITORING_INTERVAL_MS);
  app.get(DataExportRunner).start(config.DATA_EXPORT_INTERVAL_MS);
  app.get(TenantDeletionRunner).start(config.TENANT_DELETION_INTERVAL_MS);
  app.get(PartnerExpiryRunner).start(config.PARTNER_EXPIRY_INTERVAL_MS);
  logger.info({ port: config.PORT, global_control_plane: staff, ai_worker: runner.enabled, publishing_worker: runner.enabled }, 'core-api listening');
  const stop = async () => { await app.close(); await tracing?.shutdown(); process.exit(0); };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

main().catch((err) => {
  // Configuration errors name fields only; never print the environment.
  process.stderr.write(`core-api failed to start: ${err instanceof Error ? err.message : 'unknown error'}\n`);
  process.exit(1);
});
