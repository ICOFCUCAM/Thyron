/**
 * Why a collection run did not collect (migration 0034: collection_runs.reason_code).
 *
 * A refusal means a rule said no: THYRON's own (the egress allow-list, the
 * size and type limits, the rate limit) or the source's (robots.txt, an
 * access refusal, a request to slow down). A refused run is not retried
 * sooner; THY-MON-35 reports sources that keep refusing. A failure means
 * something broke (the network, the server, the content); THY-MON-34 reports
 * collectors that keep failing.
 */
export type RefusalCode =
  | 'host_not_allowed' | 'scheme_not_allowed' | 'port_not_allowed' | 'private_address' | 'redirect_not_allowed' | 'too_many_redirects'
  | 'robots_disallowed' | 'robots_unreachable' | 'access_denied' | 'rate_limited' | 'oversize' | 'content_type' | 'no_platform_adapter';
export type FailureCode = 'http_error' | 'timeout' | 'network_error' | 'parse_error' | 'storage_error' | 'internal_error';

export const REFUSAL_CODES: readonly RefusalCode[] = ['host_not_allowed', 'scheme_not_allowed', 'port_not_allowed', 'private_address', 'redirect_not_allowed',
  'too_many_redirects', 'robots_disallowed', 'robots_unreachable', 'access_denied', 'rate_limited', 'oversize', 'content_type', 'no_platform_adapter'];
export const FAILURE_CODES: readonly FailureCode[] = ['http_error', 'timeout', 'network_error', 'parse_error', 'storage_error', 'internal_error'];

/** Short texts only: a detail never carries content, credentials or a query string. */
const clip = (s: string) => s.replace(/[\r\n\t]+/g, ' ').slice(0, 300);

export class CollectorRefusal extends Error {
  constructor(readonly code: RefusalCode, detail: string, readonly httpStatus: number | null = null) {
    super(clip(detail));
  }
}

export class CollectorFailure extends Error {
  constructor(readonly code: FailureCode, detail: string, readonly httpStatus: number | null = null) {
    super(clip(detail));
  }
}

/** A URL as it may appear in a detail or a log: scheme, host, port and path, never the query or fragment. */
export function safeUrl(u: URL | string): string {
  try {
    const x = typeof u === 'string' ? new URL(u) : u;
    return `${x.protocol}//${x.host}${x.pathname}`.slice(0, 200);
  } catch {
    return 'an invalid URL';
  }
}
