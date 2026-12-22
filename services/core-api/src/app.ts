import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { normaliseRequestId, REQUEST_ID_HEADER } from '@thyron/observability';
import type { NextFunction, Request, Response } from 'express';
import { AppModule, type AppDeps } from './app.module';
import { browserSecurity } from './http/browser';
import { NestLoggerAdapter } from './logger.provider';

/** Builds the HTTP application. main.ts and the integration tests both use it. */
export async function createApp(deps: AppDeps): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(deps), {
    logger: new NestLoggerAdapter(deps.logger),
    bodyParser: false,
  });
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  app.useBodyParser('json', { limit: '1mb' });
  app.enableShutdownHooks();

  // Request id and one access-log line per request. Never logs headers, the
  // query string (it can hold secrets) or bodies.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const started = process.hrtime.bigint();
    req.requestId = normaliseRequestId(req.headers[REQUEST_ID_HEADER]);
    res.setHeader('X-Request-Id', req.requestId);
    res.on('finish', () => {
      deps.logger.info({
        request_id: req.requestId,
        method: req.method,
        path: req.path,
        status: res.statusCode,
        duration_ms: Number(process.hrtime.bigint() - started) / 1e6,
        tenant_id: req.principal?.tenantId,
        workspace_id: req.principal?.workspaceId,
        actor_id: req.principal?.userId,
      }, 'request');
    });
    next();
  });
  // Security headers on every response; CORS only for the configured web origins (preflights answered here).
  app.use(browserSecurity(deps.config.WEB_ALLOWED_ORIGINS));
  return app;
}
