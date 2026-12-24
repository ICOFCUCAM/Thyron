"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.startTracing = exports.normaliseRequestId = exports.REQUEST_ID_HEADER = exports.scrubString = exports.scrub = exports.SECRET_KEYS = exports.REDACT_PATHS = exports.REDACTED = exports.createLogger = void 0;
var logger_1 = require("./logger");
Object.defineProperty(exports, "createLogger", { enumerable: true, get: function () { return logger_1.createLogger; } });
var redact_1 = require("./redact");
Object.defineProperty(exports, "REDACTED", { enumerable: true, get: function () { return redact_1.REDACTED; } });
Object.defineProperty(exports, "REDACT_PATHS", { enumerable: true, get: function () { return redact_1.REDACT_PATHS; } });
Object.defineProperty(exports, "SECRET_KEYS", { enumerable: true, get: function () { return redact_1.SECRET_KEYS; } });
Object.defineProperty(exports, "scrub", { enumerable: true, get: function () { return redact_1.scrub; } });
Object.defineProperty(exports, "scrubString", { enumerable: true, get: function () { return redact_1.scrubString; } });
var request_id_1 = require("./request-id");
Object.defineProperty(exports, "REQUEST_ID_HEADER", { enumerable: true, get: function () { return request_id_1.REQUEST_ID_HEADER; } });
Object.defineProperty(exports, "normaliseRequestId", { enumerable: true, get: function () { return request_id_1.normaliseRequestId; } });
var tracing_1 = require("./tracing");
Object.defineProperty(exports, "startTracing", { enumerable: true, get: function () { return tracing_1.startTracing; } });
//# sourceMappingURL=index.js.map