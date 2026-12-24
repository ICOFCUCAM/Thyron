import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { normaliseRequestId, REQUEST_ID_HEADER } from '@thyron/observability';
import type { NextFunction, Request, Response } from 'express';
import { AppModule, type AppDeps } from './app.module';
import { browserSecurity } from './http/browser';
import { EMAIL_EVENTS_MAX_BYTES, EMAIL_EVENTS_PATH } from './notifications/email-events.controller';
import { NestLoggerAdapter } from './logger.provider';
import { RUM_BEACON_MAX_BYTES, RUM_BEACON_PATH } from './metrics/rum.controller';

/** Builds the HTTP application. main.ts and the integration tests both use it. */
export async function createApp(deps: AppDeps): Promise<NestExpressApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(deps), {
    logger: new NestLoggerAdapter(deps.logger),
    bodyParser: false,
  });
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');
  // The e-mail provider's delivery reports are signed over their exact bytes: keep them, unparsed, for that route only.
  app.use(EMAIL_EVENTS_PATH, rawBody(EMAIL_EVENTS_MAX_BYTES));
  // Page-speed beacons (M22) arrive as text/plain (no preflight, no credentials): read as bytes, parsed by the route.
  app.use(RUM_BEACON_PATH, rawBody(RUM_BEACON_MAX_BYTES));
  app.useBodyParser('json', { limit: '1mb' });
  // SCIM clients send application/scim+json (RFC 7644 §3.1, M21).
  app.useBodyParser('json', { limit: '1mb', type: 'application/scim+json' });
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

/** Reads the whole body as bytes (at most `max`) into req.rawBody; the JSON parser then leaves the request alone. */
function rawBody(max: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'POST') return next();
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on('data', (c: Buffer) => {
      if (done) return;
      size += c.length;
      if (size > max) {
        done = true;
        res.status(413).type('application/problem+json').json({ type: 'about:blank', title: 'The body is larger than allowed', status: 413, code: 'request.too_large' });
        req.resume();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (done) return; done = true; (req as Request & { rawBody?: Buffer }).rawBody = Buffer.concat(chunks); req.body = {}; next(); });
    req.on('error', (err) => { if (done) return; done = true; next(err); });
  };
}
