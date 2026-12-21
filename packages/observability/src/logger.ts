import pino, { type DestinationStream, type Logger, type LoggerOptions } from 'pino';
import { REDACT_PATHS, REDACTED, scrub, scrubString } from './redact';

export type { Logger } from 'pino';

export interface LoggerConfig {
  service: string;
  level?: string;
  /** Destination stream; defaults to stdout. Tests pass a capture stream. */
  destination?: DestinationStream;
  base?: Record<string, unknown>;
}

/**
 * The platform logger: JSON lines, ISO time, service name, and two layers of
 * secret redaction. Every service creates its logger here; nothing logs
 * request headers or bodies directly.
 */
export function createLogger(cfg: LoggerConfig): Logger {
  const options: LoggerOptions = {
    level: cfg.level ?? 'info',
    base: { service: cfg.service, ...(cfg.base ?? {}) },
    timestamp: pino.stdTimeFunctions.isoTime,
    messageKey: 'msg',
    redact: { paths: REDACT_PATHS, censor: REDACTED },
    formatters: {
      level: (label) => ({ level: label }),
      log: (obj) => scrub(obj) as Record<string, unknown>,
    },
    serializers: {
      err: (e: unknown) => scrub(e),
      error: (e: unknown) => scrub(e),
    },
    hooks: {
      logMethod(args, method) {
        const clean = args.map((a) => (typeof a === 'string' ? scrubString(a) : a)) as Parameters<typeof method>;
        return method.apply(this, clean);
      },
    },
  };
  return cfg.destination ? pino(options, cfg.destination) : pino(options);
}
