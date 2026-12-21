import { createLogger, startTracing } from '@thyron/observability';
import { Pool } from 'pg';
import { createApp } from './app';
import { TokenVerifier } from './auth/token-verifier';
import { loadConfig } from './config/config';

async function main() {
  const tracing = startTracing('core-api');
  const config = loadConfig();
  const logger = createLogger({ service: 'core-api', level: config.LOG_LEVEL });
  const pool = new Pool({ connectionString: config.DATABASE_URL, max: config.DATABASE_POOL_MAX, application_name: 'thyron-core-api' });
  pool.on('error', (err) => logger.error({ err }, 'idle database client error'));
  const app = await createApp({ config, logger, pool, verifier: new TokenVerifier(config) });
  await app.listen(config.PORT, '0.0.0.0');
  logger.info({ port: config.PORT }, 'core-api listening');
  const stop = async () => { await app.close(); await tracing?.shutdown(); process.exit(0); };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
}

main().catch((err) => {
  // Configuration errors name fields only; never print the environment.
  process.stderr.write(`core-api failed to start: ${err instanceof Error ? err.message : 'unknown error'}\n`);
  process.exit(1);
});
