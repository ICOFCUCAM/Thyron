import { ApiError, CLIENT_ERROR_CODES, problemToError } from './errors.js';
import { OPERATIONS } from './generated/operations.js';
import type { OperationInfo } from './operation-info.js';
import type {
  ApiResponse, CommonRequestOptions, ItemOf, Meta, Method, Operation, OptionsArg, Page, PaginatedPaths, PathsWith, RequestOptions, ResponseData,
} from './types.js';

/**
 * What the client logs. It never contains headers, bodies or query strings,
 * so never a token or personal data: only the path template, the outcome and
 * the correlation id.
 */
export interface ApiLogEvent {
  event: 'api.response' | 'api.retry' | 'api.failure';
  method: string;
  path: string;
  status?: number;
  code?: string;
  requestId: string;
  attempt: number;
  durationMs: number;
}

export interface ApiLogger {
  debug?(e: ApiLogEvent): void;
  warn?(e: ApiLogEvent): void;
}

export interface RetryPolicy {
  /** Attempts in total, the first included. */
  attempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
}

export interface ApiClientOptions {
  /** The API base URL, ending in `/api/v1`, from the runtime configuration. */
  baseUrl: string;
  /** The current access token, or null when signed out. Called for every attempt. */
  getAccessToken: () => string | null | Promise<string | null>;
  /**
   * Called once when the server answers `auth.token_expired`; resolve when a
   * fresh token is available (the request is then retried once). Usually
   * `auth.renew`.
   */
  onTokenExpired?: () => Promise<void>;
  /** Called when the server answers `auth.mfa_required` (RFC 9470 step-up). */
  onMfaRequired?: (error: ApiError) => void;
  /** The current workspace, sent as `X-Workspace-Id` to workspace-scoped operations. */
  getWorkspaceId?: () => string | null;
  /**
   * This browser's own random device identifier (M22, the security centre's sign-in history), sent as
   * `X-Thyron-Device`; see {@link deviceId}. Never a fingerprint.
   */
  getDeviceId?: () => string | null;
  fetch?: typeof fetch;
  logger?: ApiLogger;
  retry?: Partial<RetryPolicy>;
  /** Per-attempt timeout. */
  timeoutMs?: number;
  /** Source of request ids and idempotency keys (tests). */
  randomId?: () => string;
  /** Waits between retries (tests). */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const RETRYABLE_STATUS = new Set([408, 429, 502, 503, 504]);
const MAX_RETRY_AFTER_SECONDS = 30;
const DEFAULT_RETRY: RetryPolicy = { attempts: 3, baseDelayMs: 300, maxDelayMs: 5000 };

const OPERATION_INDEX = new Map<string, OperationInfo>(OPERATIONS.map((o) => [`${o.method} ${o.path}`, o]));

/** The contract's description of an operation, by method and path template. */
export function operationInfo(method: string, path: string): OperationInfo | undefined {
  return OPERATION_INDEX.get(`${method.toUpperCase()} ${path}`);
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason); }, { once: true });
  });
}

function expandPath(template: string, params: Record<string, unknown> | undefined): string {
  return template.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const v = params?.[name];
    if (v === undefined || v === null || v === '') throw new TypeError(`Missing path parameter ${name} for ${template}`);
    return encodeURIComponent(String(v));
  });
}

function queryString(query: Record<string, unknown> | undefined): string {
  if (!query) return '';
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) for (const x of v) qs.append(k, String(x));
    else qs.append(k, String(v));
  }
  const s = qs.toString();
  return s ? `?${s}` : '';
}

function retryAfter(res: Response): number | undefined {
  const h = res.headers.get('Retry-After');
  if (!h) return undefined;
  const n = Number(h);
  if (Number.isFinite(n) && n >= 0) return n;
  const at = Date.parse(h);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

/** A file's bytes (evidence uploads) go as they are, not as JSON. */
function isBinary(body: unknown): boolean {
  return (typeof Blob !== 'undefined' && body instanceof Blob) || body instanceof ArrayBuffer || ArrayBuffer.isView(body);
}

function isJson(res: Response): boolean {
  const ct = res.headers.get('Content-Type') ?? '';
  return /^application\/([a-z.+-]+\+)?json\b/i.test(ct);
}

async function readProblem(res: Response, requestId: string): Promise<ApiError> {
  let body: unknown;
  if (isJson(res)) {
    try { body = await res.json(); } catch { body = undefined; }
  }
  return problemToError(body, res.status, res.headers.get('X-Request-Id') ?? requestId, retryAfter(res), res.headers.get('WWW-Authenticate') ?? undefined);
}

export interface ApiClient {
  request<M extends Method, P extends PathsWith<M>>(method: M, path: P, ...args: OptionsArg<Operation<P, M>>): Promise<ApiResponse<ResponseData<Operation<P, M>>>>;
  get<P extends PathsWith<'get'>>(path: P, ...args: OptionsArg<Operation<P, 'get'>>): Promise<ResponseData<Operation<P, 'get'>>>;
  post<P extends PathsWith<'post'>>(path: P, ...args: OptionsArg<Operation<P, 'post'>>): Promise<ResponseData<Operation<P, 'post'>>>;
  put<P extends PathsWith<'put'>>(path: P, ...args: OptionsArg<Operation<P, 'put'>>): Promise<ResponseData<Operation<P, 'put'>>>;
  patch<P extends PathsWith<'patch'>>(path: P, ...args: OptionsArg<Operation<P, 'patch'>>): Promise<ResponseData<Operation<P, 'patch'>>>;
  delete<P extends PathsWith<'delete'>>(path: P, ...args: OptionsArg<Operation<P, 'delete'>>): Promise<ResponseData<Operation<P, 'delete'>>>;
  /** One page of a collection. */
  page<P extends PaginatedPaths>(path: P, ...args: OptionsArg<Operation<P, 'get'>>): Promise<Page<ItemOf<Operation<P, 'get'>>>>;
  /** Every item of a collection, following `meta.next_cursor` page by page. */
  paginate<P extends PaginatedPaths>(path: P, ...args: OptionsArg<Operation<P, 'get'>>): AsyncIterable<ItemOf<Operation<P, 'get'>>>;
  /** Every page of a collection. */
  pages<P extends PaginatedPaths>(path: P, ...args: OptionsArg<Operation<P, 'get'>>): AsyncIterable<Page<ItemOf<Operation<P, 'get'>>>>;
}

interface LooseOptions extends CommonRequestOptions {
  path?: Record<string, unknown>;
  query?: Record<string, unknown>;
  body?: unknown;
}

/**
 * The THYRON API client: a thin wrapper over fetch, typed from the contract.
 *
 * - unwraps the `{data, meta}` envelope;
 * - turns problem details into {@link ApiError};
 * - retries only requests that are safe to repeat: GET, and requests that
 *   carry an `Idempotency-Key` (the server returns the first result);
 * - sends `Idempotency-Key` where the contract requires it;
 * - sends the bearer token and an `X-Request-Id`, and never logs either;
 * - sends no request header beyond those the API allows through CORS
 *   (Authorization, Content-Type, Idempotency-Key, X-Request-Id,
 *   X-Workspace-Id, X-Thyron-Device) and the CORS-safelisted Accept.
 */
export function createApiClient(options: ApiClientOptions): ApiClient {
  const base = options.baseUrl.replace(/\/+$/, '');
  const doFetch = options.fetch ?? ((...a: Parameters<typeof fetch>) => globalThis.fetch(...a));
  const policy: RetryPolicy = { ...DEFAULT_RETRY, ...options.retry };
  const randomId = options.randomId ?? (() => globalThis.crypto.randomUUID());
  const sleep = options.sleep ?? defaultSleep;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const log = options.logger ?? {};

  async function send(methodLower: Method, pathTemplate: string, opts: LooseOptions = {}): Promise<ApiResponse<unknown>> {
    const method = methodLower.toUpperCase();
    const info = operationInfo(method, pathTemplate);
    const url = base + expandPath(pathTemplate, opts.path) + queryString(opts.query);
    const requestId = randomId();
    const idempotencyKey = info && info.idempotencyKey !== 'none'
      ? (opts.idempotencyKey ?? (info.idempotencyKey === 'required' ? randomId() : undefined))
      : undefined;
    const retryable = method === 'GET' || idempotencyKey !== undefined;
    const workspaceId = opts.workspaceId !== undefined ? opts.workspaceId : options.getWorkspaceId?.() ?? null;
    let renewed = false;

    for (let attempt = 1; ; attempt++) {
      const started = Date.now();
      const headers = new Headers({ Accept: 'application/json, application/problem+json', 'X-Request-Id': requestId });
      const token = await options.getAccessToken();
      if (token) headers.set('Authorization', `Bearer ${token}`);
      if (idempotencyKey) headers.set('Idempotency-Key', idempotencyKey);
      if (workspaceId && (info?.workspaceScoped ?? true)) headers.set('X-Workspace-Id', workspaceId);
      const device = options.getDeviceId?.() ?? null;
      if (device) headers.set('X-Thyron-Device', device);
      const binary = isBinary(opts.body);
      if (opts.body !== undefined) headers.set('Content-Type', binary ? 'application/octet-stream' : 'application/json');

      const timeout = new AbortController();
      const timer = setTimeout(() => timeout.abort(), timeoutMs);
      const signal = opts.signal ? AbortSignal.any([opts.signal, timeout.signal]) : timeout.signal;
      const event = (e: ApiLogEvent['event'], extra: Partial<ApiLogEvent>): ApiLogEvent =>
        ({ event: e, method, path: pathTemplate, requestId, attempt, durationMs: Date.now() - started, ...extra });

      let res: Response;
      try {
        res = await doFetch(url, { method, headers, body: opts.body === undefined ? undefined : binary ? (opts.body as BodyInit) : JSON.stringify(opts.body), signal, credentials: 'omit' });
      } catch (cause) {
        clearTimeout(timer);
        if (opts.signal?.aborted) throw new ApiError({ code: CLIENT_ERROR_CODES.aborted, status: 0, title: 'Request aborted', requestId, cause });
        const timedOut = timeout.signal.aborted;
        const err = new ApiError({ code: timedOut ? CLIENT_ERROR_CODES.timeout : CLIENT_ERROR_CODES.network, status: 0, title: timedOut ? 'Request timed out' : 'Network error', requestId, cause });
        if (retryable && attempt < policy.attempts) {
          log.warn?.(event('api.retry', { code: err.code }));
          await sleep(backoff(attempt), opts.signal);
          continue;
        }
        log.warn?.(event('api.failure', { code: err.code }));
        throw err;
      }
      clearTimeout(timer);
      const serverRequestId = res.headers.get('X-Request-Id') ?? requestId;

      if (res.ok) {
        log.debug?.(event('api.response', { status: res.status }));
        if (res.status === 204) return { data: undefined, meta: undefined, status: 204, requestId: serverRequestId };
        if (!isJson(res)) return { data: await res.blob(), meta: undefined, status: res.status, requestId: serverRequestId };
        let body: unknown;
        try { body = await res.json(); } catch (cause) {
          throw new ApiError({ code: CLIENT_ERROR_CODES.invalidResponse, status: res.status, title: 'The response is not valid JSON', requestId: serverRequestId, cause });
        }
        if (!body || typeof body !== 'object' || !('data' in body)) {
          throw new ApiError({ code: CLIENT_ERROR_CODES.invalidResponse, status: res.status, title: 'The response is not an envelope', requestId: serverRequestId });
        }
        const env = body as { data: unknown; meta?: Meta };
        return { data: env.data, meta: env.meta, status: res.status, requestId: env.meta?.request_id ?? serverRequestId };
      }

      const err = await readProblem(res, requestId);
      if (err.status === 401 && err.code === 'auth.token_expired' && options.onTokenExpired && !renewed) {
        renewed = true;
        log.warn?.(event('api.retry', { status: res.status, code: err.code }));
        await options.onTokenExpired();
        attempt--; // a renewal is not a retry of the server's work
        continue;
      }
      if (err.mfaRequired) options.onMfaRequired?.(err);
      const wait = err.retryAfterSeconds;
      if (retryable && RETRYABLE_STATUS.has(res.status) && attempt < policy.attempts && (wait === undefined || wait <= MAX_RETRY_AFTER_SECONDS)) {
        log.warn?.(event('api.retry', { status: res.status, code: err.code }));
        await sleep(wait !== undefined ? wait * 1000 : backoff(attempt), opts.signal);
        continue;
      }
      log.warn?.(event('api.failure', { status: res.status, code: err.code }));
      throw err;
    }
  }

  function backoff(attempt: number): number {
    const exp = Math.min(policy.maxDelayMs, policy.baseDelayMs * 2 ** (attempt - 1));
    return Math.round(exp / 2 + Math.random() * (exp / 2));
  }

  async function page(path: string, opts: LooseOptions = {}): Promise<Page<unknown>> {
    const r = await send('get', path, opts);
    if (!Array.isArray(r.data)) {
      throw new ApiError({ code: CLIENT_ERROR_CODES.invalidResponse, status: r.status, title: 'The response is not a collection', requestId: r.requestId });
    }
    const next = r.meta?.next_cursor ?? null;
    return { items: r.data, nextCursor: next, hasMore: r.meta?.has_more ?? next !== null, requestId: r.requestId };
  }

  async function* pages(path: string, opts: LooseOptions = {}): AsyncGenerator<Page<unknown>> {
    const seen = new Set<string>();
    let cursor = opts.query?.cursor as string | undefined;
    for (;;) {
      const p = await page(path, { ...opts, query: { ...opts.query, cursor } });
      yield p;
      if (!p.hasMore || !p.nextCursor) return;
      if (seen.has(p.nextCursor)) {
        throw new ApiError({ code: CLIENT_ERROR_CODES.invalidResponse, status: 200, title: 'The server repeated a cursor', requestId: p.requestId });
      }
      seen.add(p.nextCursor);
      cursor = p.nextCursor;
    }
  }

  async function* paginate(path: string, opts: LooseOptions = {}): AsyncGenerator<unknown> {
    for await (const p of pages(path, opts)) yield* p.items;
  }

  const loose = {
    request: (m: Method, p: string, o?: LooseOptions) => send(m, p, o),
    get: async (p: string, o?: LooseOptions) => (await send('get', p, o)).data,
    post: async (p: string, o?: LooseOptions) => (await send('post', p, o)).data,
    put: async (p: string, o?: LooseOptions) => (await send('put', p, o)).data,
    patch: async (p: string, o?: LooseOptions) => (await send('patch', p, o)).data,
    delete: async (p: string, o?: LooseOptions) => (await send('delete', p, o)).data,
    page,
    pages,
    paginate,
  };
  return loose as unknown as ApiClient;
}

export type { RequestOptions };

const DEVICE_KEY = 'thyron.device';
/**
 * This browser's device identifier for the security centre (M22): 24 random
 * bytes made once and kept in local storage, so a person recognises their
 * devices in their sign-in history and a sign-in from a new one can ask for a
 * step-up. It identifies nothing about the person or the machine; clearing
 * site data makes a new one. Null where storage is unavailable.
 */
export function deviceId(storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage): string | null {
  if (!storage) return null;
  try {
    const known = storage.getItem(DEVICE_KEY);
    if (known && /^[A-Za-z0-9_-]{16,64}$/.test(known)) return known;
    const bytes = globalThis.crypto.getRandomValues(new Uint8Array(24));
    const id = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    storage.setItem(DEVICE_KEY, id);
    return id;
  } catch {
    return null;
  }
}
