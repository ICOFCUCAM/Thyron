import { type DestinationStream, type Logger } from 'pino';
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
export declare function createLogger(cfg: LoggerConfig): Logger;
