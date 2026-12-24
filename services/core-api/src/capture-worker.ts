import { createLogger, startTracing } from '@thyron/observability';
import { Pool } from 'pg';
import { isControlPlane, loadConfig } from './config/config';
import { evidenceStoreFromConfig } from './intelligence/evidence-backends';
import { headlessRenderer, WebCaptureWorker } from './intelligence/web-capture';
import { MetricsRegistry } from './metrics/registry';
import { startMetricsServer } from './metrics/server';

/**
 * The forensic web capture worker (M21): its own process, never the API's
 * (`node dist/capture-worker.js`). It needs WEB_CAPTURE_ENABLED, the
 * workers' login (WORKER_DATABASE_URL) and the collectors' egress settings;
 * otherwise it exits without capturing anything.
 */
async function main() {
  const tracing = startTracing('web-capture-worker');
  const config = loadConfig();
  const logger = createLogger({ service: 'web-capture-worker', level: config.LOG_LEVEL });
  if (!config.WEB_CAPTURE_ENABLED || !config.WORKER_DATABASE_URL || isControlPlane(config)) {
    logger.info({ enabled: config.WEB_CAPTURE_ENABLED }, 'web capture is off here: nothing to do');
    return;
  }
  const pool = new Pool({ connectionString: config.WORKER_DATABASE_URL, max: 2, application_name: 'thyron-web-capture' });
  pool.on('error', (err) => logger.error({ err }, 'idle capture database client error'));
  const metrics = new MetricsRegistry();
  const renderer = config.WEB_CAPTURE_SCREENSHOTS === 'headless' ? await headlessRenderer(logger) : null;
  const worker = new WebCaptureWorker(pool, {
    enabled: true, batch: config.WEB_CAPTURE_BATCH, software: 'THYRON web capture 1.0',
    policy: { allowedHosts: config.COLLECTOR_EGRESS_ALLOWED_HOSTS ?? [], userAgent: config.COLLECTOR_USER_AGENT, timeoutMs: config.COLLECTOR_TIMEOUT_MS,
      maxBytes: config.COLLECTOR_MAX_BYTES, maxRedirects: config.COLLECTOR_MAX_REDIRECTS, allowHttp: config.COLLECTOR_ALLOW_HTTP,
      allowPrivateAddresses: config.COLLECTOR_ALLOW_PRIVATE_ADDRESSES },
  }, evidenceStoreFromConfig(config), renderer, logger, metrics);
  const metricsServer = config.METRICS_PORT ? await startMetricsServer(metrics, config.METRICS_PORT) : null;
  let stopping = false;
  let round: Promise<unknown> = Promise.resolve();
  const timer = setInterval(() => {
    if (stopping) return;
    round = round.then(() => worker.runOnce()).catch((err) => {
      metrics.counter('thyron_web_capture_worker_errors_total', 'Rounds of the capture worker that failed').inc();
      logger.error({ err }, 'web capture round failed');
    });
  }, config.WEB_CAPTURE_INTERVAL_MS);
  logger.info({ batch: config.WEB_CAPTURE_BATCH, screenshots: renderer !== null }, 'web capture worker started');
  const stop = async () => {
    stopping = true;
    clearInterval(timer);
    await round.catch(() => undefined);
    await pool.end();
    metricsServer?.close();
    await tracing?.shutdown();
    process.exit(0);
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

main().catch((err) => {
  process.stderr.write(`web capture worker failed to start: ${err instanceof Error ? err.message : 'unknown error'}\n`);
  process.exit(1);
});
