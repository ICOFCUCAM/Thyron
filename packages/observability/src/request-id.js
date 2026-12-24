"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.REQUEST_ID_HEADER = void 0;
exports.normaliseRequestId = normaliseRequestId;
const node_crypto_1 = require("node:crypto");
/** Header carrying the request id in both directions. */
exports.REQUEST_ID_HEADER = 'x-request-id';
const SAFE = /^[A-Za-z0-9._:-]{8,128}$/;
/**
 * Accept a caller's request id only if it is a plain token of sane length;
 * otherwise assign a new one. This keeps log injection and oversized values out.
 */
function normaliseRequestId(incoming) {
    const v = Array.isArray(incoming) ? incoming[0] : incoming;
    if (typeof v === 'string' && SAFE.test(v))
        return v;
    return `req_${(0, node_crypto_1.randomUUID)().replace(/-/g, '')}`;
}
//# sourceMappingURL=request-id.js.map