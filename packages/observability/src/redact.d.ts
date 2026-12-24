/**
 * Secret redaction for logs (NFR S-006: tokens and secrets never appear in
 * logs). Two layers:
 *  1. pino `redact` removes values at known paths (headers, credential fields);
 *  2. `scrub` rewrites any string that looks like a bearer token, a JWT or a
 *     key=value secret, wherever it appears (messages, error text, nested data).
 */
export declare const REDACTED = "[REDACTED]";
/** Field names whose values are always removed, at any depth pino can address. */
export declare const SECRET_KEYS: readonly ["authorization", "cookie", "set-cookie", "x-api-key", "proxy-authorization", "password", "passwd", "secret", "client_secret", "token", "access_token", "refresh_token", "id_token", "api_key", "apiKey", "private_key", "connectionString"];
export declare const REDACT_PATHS: string[];
export declare function scrubString(s: string): string;
/** Deep copy with secret fields removed and secret-looking strings rewritten. */
export declare function scrub(value: unknown, depth?: number, seen?: WeakSet<object>): unknown;
