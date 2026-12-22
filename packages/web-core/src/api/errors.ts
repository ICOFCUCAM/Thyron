import type { components } from './generated/schema.js';

export type Problem = components['schemas']['Problem'];

/** One field-level error of a problem; `field` is a JSON Pointer such as `/reason`. */
export interface FieldError {
  field: string;
  message: string;
  code?: string;
}

/** Codes the client itself assigns when the server gave no problem document. */
export const CLIENT_ERROR_CODES = {
  network: 'client.network_error',
  timeout: 'client.timeout',
  aborted: 'client.aborted',
  invalidResponse: 'client.invalid_response',
  http: 'client.http_error',
} as const;

/**
 * An API failure as the applications see it: the RFC 9457 problem the server
 * returned (with its stable `code`), or a client-side failure with a
 * `client.*` code. It never carries request headers, so never a token.
 */
export class ApiError extends Error {
  override readonly name = 'ApiError';
  readonly code: string;
  readonly status: number;
  readonly title: string;
  readonly detail: string | undefined;
  readonly type: string | undefined;
  readonly instance: string | undefined;
  /** The correlation id of the request (from the problem, the response header or the client). */
  readonly requestId: string | undefined;
  readonly fieldErrors: readonly FieldError[];
  /** Seconds the server asked us to wait (429 / 503 with Retry-After). */
  readonly retryAfterSeconds: number | undefined;

  constructor(init: {
    code: string;
    status: number;
    title: string;
    detail?: string | undefined;
    type?: string | undefined;
    instance?: string | undefined;
    requestId?: string | undefined;
    fieldErrors?: readonly FieldError[];
    retryAfterSeconds?: number | undefined;
    cause?: unknown;
  }) {
    super(init.detail ? `${init.title}: ${init.detail}` : init.title, init.cause === undefined ? undefined : { cause: init.cause });
    this.code = init.code;
    this.status = init.status;
    this.title = init.title;
    this.detail = init.detail;
    this.type = init.type;
    this.instance = init.instance;
    this.requestId = init.requestId;
    this.fieldErrors = init.fieldErrors ?? [];
    this.retryAfterSeconds = init.retryAfterSeconds;
  }

  /** The message for one field, by JSON Pointer (`/reason`) or by name (`reason`). */
  fieldError(field: string): FieldError | undefined {
    const pointer = field.startsWith('/') ? field : `/${field}`;
    return this.fieldErrors.find((e) => e.field === pointer || e.field === field);
  }

  toJSON(): Record<string, unknown> {
    return {
      name: this.name, code: this.code, status: this.status, title: this.title, detail: this.detail,
      requestId: this.requestId, fieldErrors: this.fieldErrors,
    };
  }
}

export function isApiError(e: unknown): e is ApiError {
  return e instanceof ApiError;
}

function asFieldErrors(v: unknown): FieldError[] {
  if (!Array.isArray(v)) return [];
  const out: FieldError[] = [];
  for (const x of v) {
    if (x && typeof x === 'object' && typeof (x as FieldError).field === 'string' && typeof (x as FieldError).message === 'string') {
      const { field, message, code } = x as FieldError;
      out.push(typeof code === 'string' ? { field, message, code } : { field, message });
    }
  }
  return out;
}

/** Builds an ApiError from a parsed problem document, tolerating missing members. */
export function problemToError(body: unknown, status: number, requestId: string | undefined, retryAfterSeconds?: number): ApiError {
  const p = (body && typeof body === 'object' ? body : {}) as Partial<Record<keyof Problem, unknown>>;
  const code = typeof p.code === 'string' && /^[a-z][a-z0-9_.]*$/.test(p.code) ? p.code : CLIENT_ERROR_CODES.http;
  return new ApiError({
    code,
    status: typeof p.status === 'number' ? p.status : status,
    title: typeof p.title === 'string' ? p.title : `HTTP ${status}`,
    detail: typeof p.detail === 'string' ? p.detail : undefined,
    type: typeof p.type === 'string' ? p.type : undefined,
    instance: typeof p.instance === 'string' ? p.instance : undefined,
    requestId: typeof p.request_id === 'string' ? p.request_id : requestId,
    fieldErrors: asFieldErrors(p.errors),
    retryAfterSeconds,
  });
}
