/** Header carrying the request id in both directions. */
export declare const REQUEST_ID_HEADER = "x-request-id";
/**
 * Accept a caller's request id only if it is a plain token of sane length;
 * otherwise assign a new one. This keeps log injection and oversized values out.
 */
export declare function normaliseRequestId(incoming: unknown): string;
