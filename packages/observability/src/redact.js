"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.REDACT_PATHS = exports.SECRET_KEYS = exports.REDACTED = void 0;
exports.scrubString = scrubString;
exports.scrub = scrub;
/**
 * Secret redaction for logs (NFR S-006: tokens and secrets never appear in
 * logs). Two layers:
 *  1. pino `redact` removes values at known paths (headers, credential fields);
 *  2. `scrub` rewrites any string that looks like a bearer token, a JWT or a
 *     key=value secret, wherever it appears (messages, error text, nested data).
 */
exports.REDACTED = '[REDACTED]';
/** Field names whose values are always removed, at any depth pino can address. */
exports.SECRET_KEYS = [
    'authorization', 'cookie', 'set-cookie', 'x-api-key', 'proxy-authorization',
    'password', 'passwd', 'secret', 'client_secret', 'token', 'access_token',
    'refresh_token', 'id_token', 'api_key', 'apiKey', 'private_key', 'connectionString',
];
exports.REDACT_PATHS = [
    ...exports.SECRET_KEYS.map((k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : `["${k}"]`)),
    ...exports.SECRET_KEYS.map((k) => (/^[A-Za-z_$][\w$]*$/.test(k) ? `*.${k}` : `*["${k}"]`)),
    'req.headers.authorization', 'req.headers.cookie', 'req.headers["x-api-key"]',
    'res.headers["set-cookie"]', 'headers.authorization', 'headers.cookie',
];
const PATTERNS = [
    // Authorization header values
    [/\b(Bearer|Basic|DPoP)\s+[A-Za-z0-9\-._~+/]+=*/gi, `$1 ${exports.REDACTED}`],
    // Compact JWS/JWT (three base64url segments, the first starting eyJ)
    [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]*/g, exports.REDACTED],
    // key=value or key: value secrets in free text and URLs
    [/\b(password|passwd|secret|client_secret|token|access_token|refresh_token|api_key|apikey)(["']?\s*[=:]\s*["']?)[^\s"'&,;]+/gi, `$1$2${exports.REDACTED}`],
    // credentials inside connection URLs: scheme://user:password@host
    [/(\b[a-z][a-z0-9+.-]*:\/\/[^:/?#\s]+:)[^@/\s]+@/gi, `$1${exports.REDACTED}@`],
];
function scrubString(s) {
    let out = s;
    for (const [re, rep] of PATTERNS)
        out = out.replace(re, rep);
    return out;
}
const SECRET_KEY_SET = new Set(exports.SECRET_KEYS.map((k) => k.toLowerCase()));
/** Deep copy with secret fields removed and secret-looking strings rewritten. */
function scrub(value, depth = 0, seen = new WeakSet()) {
    if (typeof value === 'string')
        return scrubString(value);
    if (value === null || typeof value !== 'object')
        return value;
    if (depth > 8)
        return '[Truncated]';
    if (seen.has(value))
        return '[Circular]';
    seen.add(value);
    if (Array.isArray(value))
        return value.map((v) => scrub(v, depth + 1, seen));
    if (value instanceof Error) {
        return { type: value.name, message: scrubString(value.message), stack: value.stack && scrubString(value.stack) };
    }
    const out = {};
    for (const [k, v] of Object.entries(value)) {
        out[k] = SECRET_KEY_SET.has(k.toLowerCase()) ? exports.REDACTED : scrub(v, depth + 1, seen);
    }
    return out;
}
//# sourceMappingURL=redact.js.map