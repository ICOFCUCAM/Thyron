"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createLogger = createLogger;
const pino_1 = __importDefault(require("pino"));
const redact_1 = require("./redact");
/**
 * The platform logger: JSON lines, ISO time, service name, and two layers of
 * secret redaction. Every service creates its logger here; nothing logs
 * request headers or bodies directly.
 */
function createLogger(cfg) {
    const options = {
        level: cfg.level ?? 'info',
        base: { service: cfg.service, ...(cfg.base ?? {}) },
        timestamp: pino_1.default.stdTimeFunctions.isoTime,
        messageKey: 'msg',
        redact: { paths: redact_1.REDACT_PATHS, censor: redact_1.REDACTED },
        formatters: {
            level: (label) => ({ level: label }),
            log: (obj) => (0, redact_1.scrub)(obj),
        },
        serializers: {
            err: (e) => (0, redact_1.scrub)(e),
            error: (e) => (0, redact_1.scrub)(e),
        },
        hooks: {
            logMethod(args, method) {
                const clean = args.map((a) => (typeof a === 'string' ? (0, redact_1.scrubString)(a) : a));
                return method.apply(this, clean);
            },
        },
    };
    return cfg.destination ? (0, pino_1.default)(options, cfg.destination) : (0, pino_1.default)(options);
}
//# sourceMappingURL=logger.js.map