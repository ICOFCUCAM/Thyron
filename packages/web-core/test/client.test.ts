import { describe, expect, it, vi } from 'vitest';
import { ApiError, createApiClient, isMfaRequired, operationInfo, type ApiClientOptions, type ApiLogEvent } from '../src/index.js';

const BASE = 'https://api.example.test/api/v1';
const TOKEN = 'eyJhbGciOiJSUzI1NiJ9.secret-token-value.signature';

interface Call { url: string; init: RequestInit; headers: Headers }

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}
function problem(status: number, code: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ type: 'about:blank', title: `T ${code}`, status, code, request_id: 'srv-req', ...extra }),
    { status, headers: { 'Content-Type': 'application/problem+json', ...headers } });
}
function envelope(data: unknown, meta: Record<string, unknown> = {}): Response {
  return json({ data, meta: { request_id: 'srv-req', next_cursor: null, has_more: false, ...meta } });
}

function setup(responses: (Response | Error | ((c: Call) => Response))[], extra: Partial<ApiClientOptions> = {}) {
  const calls: Call[] = [];
  const queue = [...responses];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const c = { url: String(url), init: init ?? {}, headers: new Headers(init?.headers) };
    calls.push(c);
    const next = queue.shift();
    if (!next) throw new Error('no more responses');
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next(c) : next;
  });
  let n = 0;
  const events: ApiLogEvent[] = [];
  const client = createApiClient({
    baseUrl: BASE + '/',
    getAccessToken: () => TOKEN,
    fetch: fetch as unknown as typeof globalThis.fetch,
    randomId: () => `id-${++n}`,
    sleep: async () => undefined,
    logger: { debug: (e) => events.push(e), warn: (e) => events.push(e) },
    ...extra,
  });
  return { client, calls, fetch, events };
}

describe('envelope and requests', () => {
  it('unwraps data, sends the bearer token, a request id and Accept, builds paths and queries', async () => {
    const { client, calls } = setup([envelope({ id: 'c1', title: 'x' })]);
    const data = await client.get('/content/{contentId}', { path: { contentId: 'a b/c' } });
    expect(data).toEqual({ id: 'c1', title: 'x' });
    expect(calls[0]!.url).toBe(`${BASE}/content/a%20b%2Fc`);
    expect(calls[0]!.headers.get('Authorization')).toBe(`Bearer ${TOKEN}`);
    expect(calls[0]!.headers.get('X-Request-Id')).toBe('id-1');
    expect(calls[0]!.headers.get('Accept')).toContain('application/problem+json');
    expect(calls[0]!.init.credentials).toBe('omit');
  });

  it('returns meta and status with request()', async () => {
    const { client, calls } = setup([envelope([{ code: 'ar' }], { next_cursor: 'n1', has_more: true })]);
    const r = await client.request('get', '/global/language-packs', { query: { limit: 10 } });
    expect(r.status).toBe(200);
    expect(r.meta?.next_cursor).toBe('n1');
    expect(r.requestId).toBe('srv-req');
    expect(calls[0]!.url).toBe(`${BASE}/global/language-packs?limit=10`);
  });

  it('sends a JSON body and the workspace header only to workspace-scoped operations', async () => {
    const { client, calls } = setup([envelope({ id: 'n' }), envelope([])], { getWorkspaceId: () => 'ws-1' });
    await client.post('/content', { body: { workspace_id: 'ws-1', content_type: 'public_information', language: 'fr', title: 't', body: 'b' } as never });
    expect(calls[0]!.headers.get('Content-Type')).toBe('application/json');
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ title: 't' });
    expect(calls[0]!.headers.get('X-Workspace-Id')).toBe('ws-1');
    await client.get('/global/language-packs');
    expect(calls[1]!.headers.get('X-Workspace-Id')).toBeNull();
  });

  it('sends a file\'s bytes unchanged as application/octet-stream (evidence uploads)', async () => {
    const { client, calls } = setup([envelope({ upload_ref: 'u', sha256: 'a'.repeat(64), size_bytes: 3, version_id: null, retain_until: null, legal_hold: false })]);
    const bytes = new Uint8Array([1, 2, 3]);
    await client.post('/intelligence/cases/{caseId}/evidence-uploads', { path: { caseId: 'c-1' }, body: bytes });
    expect(calls[0]!.headers.get('Content-Type')).toBe('application/octet-stream');
    expect(calls[0]!.init.body).toBe(bytes);
  });

  it('refuses a missing path parameter', async () => {
    const { client } = setup([]);
    await expect(client.get('/content/{contentId}', { path: { contentId: '' } })).rejects.toThrow(/Missing path parameter contentId/);
  });

  it('204 resolves to undefined; a non-envelope body is an invalid response', async () => {
    const { client } = setup([new Response(null, { status: 204 }), json({ not: 'an envelope' })]);
    await expect(client.request('get', '/identity/me')).resolves.toMatchObject({ data: undefined, status: 204 });
    await expect(client.get('/identity/me')).rejects.toMatchObject({ code: 'client.invalid_response' });
  });
});

describe('problem details', () => {
  it('become a typed ApiError with code, status, title, detail, request id and field errors', async () => {
    const { client } = setup([problem(422, 'request.invalid', { detail: 'Check the fields', errors: [{ field: '/reason', message: 'Too short', code: 'min_length' }] })]);
    const e = await client.get('/identity/me').catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ApiError);
    const err = e as ApiError;
    expect(err).toMatchObject({ code: 'request.invalid', status: 422, title: 'T request.invalid', detail: 'Check the fields', requestId: 'srv-req' });
    expect(err.fieldError('reason')).toEqual({ field: '/reason', message: 'Too short', code: 'min_length' });
    expect(err.fieldError('/reason')?.message).toBe('Too short');
  });

  it('a response that is not a problem still gets a code and the request id', async () => {
    const { client } = setup([new Response('<html>bad gateway</html>', { status: 500, headers: { 'Content-Type': 'text/html', 'X-Request-Id': 'edge-1' } })]);
    await expect(client.get('/identity/me')).rejects.toMatchObject({ code: 'client.http_error', status: 500, requestId: 'edge-1' });
  });

  it('a network failure is client.network_error', async () => {
    const { client } = setup([new TypeError('fetch failed'), new TypeError('fetch failed'), new TypeError('fetch failed')]);
    await expect(client.get('/identity/me')).rejects.toMatchObject({ code: 'client.network_error', status: 0 });
  });

  it('auth.mfa_required is a typed step-up error with its WWW-Authenticate challenge, and calls the hook', async () => {
    const onMfaRequired = vi.fn();
    const challenge = 'Bearer realm="thyron", error="insufficient_user_authentication", error_description="multi-factor authentication required"';
    const { client } = setup([problem(401, 'auth.mfa_required', {}, { 'WWW-Authenticate': challenge }), problem(401, 'other.code', {}, { 'WWW-Authenticate': challenge })], { onMfaRequired });
    const e = await client.get('/identity/me').catch((x: unknown) => x);
    expect(isMfaRequired(e)).toBe(true);
    expect(e).toMatchObject({ code: 'auth.mfa_required', mfaRequired: true, authenticateChallenge: challenge });
    expect(isMfaRequired(await client.get('/identity/me').catch((x: unknown) => x))).toBe(true);
    expect(onMfaRequired).toHaveBeenCalledTimes(2);
    expect(isMfaRequired(new ApiError({ code: 'auth.token_invalid', status: 401, title: 'x' }))).toBe(false);
  });

  it('sends only the headers the API allows through CORS (and the safelisted Accept)', async () => {
    const { client, calls } = setup([envelope({}), envelope({})], { getWorkspaceId: () => 'ws' });
    await client.post('/publishing/jobs', { body: {} as never });
    await client.get('/content/{contentId}', { path: { contentId: 'c' } });
    const allowed = new Set(['authorization', 'content-type', 'idempotency-key', 'x-request-id', 'x-workspace-id', 'accept']);
    for (const c of calls) for (const [name] of c.headers) expect(allowed.has(name), name).toBe(true);
  });
});

describe('retries', () => {
  it('retries a GET on 503 and on network errors, with the same request id', async () => {
    const { client, calls } = setup([problem(503, 'service.unavailable'), new TypeError('reset'), envelope({ ok: true })]);
    await expect(client.get('/identity/me')).resolves.toEqual({ ok: true });
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((c) => c.headers.get('X-Request-Id')))).toEqual(new Set(['id-1']));
  });

  it('never retries a POST without an idempotency key', async () => {
    const { client, calls } = setup([problem(503, 'service.unavailable')]);
    await expect(client.post('/content', { body: {} as never })).rejects.toMatchObject({ status: 503 });
    expect(calls).toHaveLength(1);
  });

  it('does not retry a GET on 4xx (other than 408 and 429)', async () => {
    const { client, calls } = setup([problem(404, 'request.not_found')]);
    await expect(client.get('/identity/me')).rejects.toMatchObject({ code: 'request.not_found' });
    expect(calls).toHaveLength(1);
  });

  it('honours Retry-After on 429, and gives up when it is too long', async () => {
    const sleep = vi.fn(async () => undefined);
    const { client } = setup([problem(429, 'rate.limited', {}, { 'Retry-After': '2' }), envelope(1)], { sleep });
    await client.get('/identity/me');
    expect(sleep).toHaveBeenCalledWith(2000, undefined);
    const again = setup([problem(429, 'rate.limited', {}, { 'Retry-After': '3600' })]);
    await expect(again.client.get('/identity/me')).rejects.toMatchObject({ status: 429, retryAfterSeconds: 3600 });
    expect(again.calls).toHaveLength(1);
  });

  it('stops after the configured attempts', async () => {
    const { client, calls } = setup([problem(502, 'x'), problem(502, 'x')], { retry: { attempts: 2 } });
    await expect(client.get('/identity/me')).rejects.toMatchObject({ status: 502 });
    expect(calls).toHaveLength(2);
  });

  it('renews once on auth.token_expired, then retries with the new token', async () => {
    let token = 'old-token';
    const onTokenExpired = vi.fn(async () => { token = 'new-token'; });
    const { client, calls } = setup([problem(401, 'auth.token_expired'), envelope({ ok: 1 })], { getAccessToken: () => token, onTokenExpired });
    await expect(client.post('/content', { body: {} as never })).resolves.toEqual({ ok: 1 });
    expect(onTokenExpired).toHaveBeenCalledOnce();
    expect(calls.map((c) => c.headers.get('Authorization'))).toEqual(['Bearer old-token', 'Bearer new-token']);
    const twice = setup([problem(401, 'auth.token_expired'), problem(401, 'auth.token_expired')], { onTokenExpired: async () => undefined });
    await expect(twice.client.get('/identity/me')).rejects.toMatchObject({ code: 'auth.token_expired' });
    expect(twice.calls).toHaveLength(2);
  });

  it('an aborted request is not retried', async () => {
    const ac = new AbortController();
    const { client, calls } = setup([(c) => { ac.abort(); throw Object.assign(new Error('aborted'), { name: 'AbortError', c }); }]);
    await expect(client.get('/identity/me', { signal: ac.signal })).rejects.toMatchObject({ code: 'client.aborted' });
    expect(calls).toHaveLength(1);
  });
});

describe('idempotency', () => {
  it('the contract decides which operations need Idempotency-Key', () => {
    expect(operationInfo('POST', '/publishing/jobs')?.idempotencyKey).toBe('required');
    expect(operationInfo('post', '/content')?.idempotencyKey).toBe('none');
  });

  it('creates a key for a create that needs one, keeps it across retries, and makes the POST retryable', async () => {
    const { client, calls } = setup([problem(503, 'x'), json({ data: { job_ids: ['j'], status: 'queued', account_count: 1 }, meta: { request_id: 'r' } }, 202)]);
    const data = await client.post('/publishing/jobs', { body: { content_version_id: 'v', account_ids: ['a'], approval_reference: 'p' } as never });
    expect(data).toMatchObject({ status: 'queued' });
    expect(calls).toHaveLength(2);
    const keys = calls.map((c) => c.headers.get('Idempotency-Key'));
    expect(keys[0]).toBe('id-2');
    expect(keys[1]).toBe(keys[0]);
  });

  it('uses the caller key when given, and sends none to operations that do not take one', async () => {
    const { client, calls } = setup([envelope({}), envelope({})]);
    await client.post('/publishing/jobs', { body: {} as never, idempotencyKey: 'form-submission-123' });
    expect(calls[0]!.headers.get('Idempotency-Key')).toBe('form-submission-123');
    await client.post('/content', { body: {} as never, idempotencyKey: 'ignored-key' });
    expect(calls[1]!.headers.get('Idempotency-Key')).toBeNull();
  });
});

describe('pagination', () => {
  it('follows next_cursor with an async iterator', async () => {
    const { client, calls } = setup([
      envelope([{ code: 'a' }, { code: 'b' }], { next_cursor: 'c2', has_more: true }),
      envelope([{ code: 'c' }], { next_cursor: 'c3', has_more: true }),
      envelope([{ code: 'd' }], { next_cursor: null, has_more: false }),
    ]);
    const codes: string[] = [];
    for await (const p of client.paginate('/global/language-packs', { query: { limit: 2 } })) codes.push(p.code);
    expect(codes).toEqual(['a', 'b', 'c', 'd']);
    expect(calls.map((c) => new URL(c.url).searchParams.get('cursor'))).toEqual([null, 'c2', 'c3']);
    expect(calls.every((c) => new URL(c.url).searchParams.get('limit') === '2')).toBe(true);
  });

  it('page() reports the cursor; a repeated cursor stops the iteration', async () => {
    const { client } = setup([envelope([1], { next_cursor: 'same', has_more: true }), envelope([2], { next_cursor: 'same', has_more: true })]);
    const pages = client.pages('/global/language-packs');
    const it = pages[Symbol.asyncIterator]();
    expect((await it.next()).value).toMatchObject({ items: [1], nextCursor: 'same', hasMore: true });
    expect((await it.next()).value).toMatchObject({ items: [2] });
    await expect(it.next()).rejects.toMatchObject({ code: 'client.invalid_response' });
  });

  it('a page that is not a list is refused', async () => {
    const { client } = setup([envelope({ not: 'a list' })]);
    await expect(client.page('/global/language-packs')).rejects.toMatchObject({ code: 'client.invalid_response' });
  });
});

describe('tokens never in logs', () => {
  it('log events and errors carry no token, header or query', async () => {
    const consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const { client, events } = setup([
      problem(503, 'x'), envelope({ id: 1 }),
      envelope([], { next_cursor: null }),
      problem(403, 'auth.role_required'),
    ]);
    await client.get('/identity/me');
    await client.page('/global/language-packs', { query: { cursor: 'private-cursor' } });
    const err = await client.get('/identity/me').catch((e: unknown) => e as ApiError);
    const logged = JSON.stringify(events) + JSON.stringify(err) + String(err) + (err instanceof Error ? err.stack : '');
    expect(events.length).toBeGreaterThan(0);
    expect(logged).not.toContain(TOKEN);
    expect(logged).not.toContain('Bearer');
    expect(logged).not.toContain('private-cursor');
    expect(events.every((e) => !e.path.includes('?'))).toBe(true);
    for (const s of consoleSpies) {
      expect(s).not.toHaveBeenCalled();
      s.mockRestore();
    }
  });
});
