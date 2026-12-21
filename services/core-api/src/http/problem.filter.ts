import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Inject } from '@nestjs/common';
import type { Logger } from '@thyron/observability';
import type { Request, Response } from 'express';
import { LOGGER } from '../logger.provider';
import { problemFromDatabase } from './pg-errors';
import { ApiProblem } from './problem';

const STATUS_CODES: Record<number, [string, string]> = {
  400: ['request.invalid', 'The request is not valid'],
  401: ['auth.token_missing', 'Authentication required'],
  403: ['auth.forbidden', 'Forbidden'],
  404: ['request.not_found', 'Not found'],
  405: ['request.method_not_allowed', 'Method not allowed'],
  413: ['request.too_large', 'Request too large'],
  415: ['request.unsupported_media_type', 'Unsupported media type'],
  429: ['request.rate_limited', 'Too many requests'],
};

export function problemType(code: string) {
  return `https://docs.thyron.example/problems/${code}`;
}

/** Every error leaves as application/problem+json; internal detail stays in the log. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  constructor(@Inject(LOGGER) private readonly log: Logger) {}

  catch(exception: unknown, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const req = ctx.getRequest<Request>();
    const res = ctx.getResponse<Response>();
    const requestId = req.requestId ?? '';
    let status = 500;
    let code = 'internal.error';
    let title = 'Internal error';
    let detail: string | undefined;
    let errors: unknown;
    let headers: Record<string, string> = {};

    const fromDb = problemFromDatabase(exception);
    if (fromDb) {
      this.log.info({ request_id: requestId, code: fromDb.code, db_code: (exception as { code?: string }).code }, 'database refused the request');
      exception = fromDb;
    }
    if (exception instanceof ApiProblem) {
      status = exception.getStatus();
      ({ code, title, detail, errors, headers } = exception);
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      [code, title] = STATUS_CODES[status] ?? (status < 500 ? ['request.error', 'Request error'] : ['internal.error', 'Internal error']);
    }
    if (status >= 500) this.log.error({ err: exception, request_id: requestId }, 'unhandled error');

    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    res.status(status).type('application/problem+json').send(JSON.stringify({
      type: problemType(code), title, status, code, request_id: requestId,
      instance: req.path,
      ...(detail ? { detail } : {}),
      ...(errors ? { errors } : {}),
    }));
  }
}
