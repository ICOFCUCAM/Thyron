/**
 * Small HTTP helpers for the platform adapters. Every call has a timeout and
 * refuses redirects; a call that gets no answer returns `null`, so the adapter
 * decides whether that is ambiguous (the platform may have acted) or a plain
 * failure. Tokens are sent in the Authorization header and never logged.
 */
export interface Answer { status: number; headers: Headers; body: unknown }

export interface CallInit {
  method: string;
  token?: string;
  headers?: Record<string, string>;
  json?: unknown;
  form?: Record<string, string>;
  bytes?: Uint8Array;
  timeoutMs: number;
}

export async function send(fetchImpl: typeof fetch, url: string, init: CallInit): Promise<Answer | null> {
  const headers: Record<string, string> = { Accept: 'application/json', ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}), ...init.headers };
  let body: string | Uint8Array | undefined;
  if (init.json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(init.json); }
  else if (init.form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(init.form).toString(); }
  else if (init.bytes) body = init.bytes;
  let res: Response;
  try {
    res = await fetchImpl(url, { method: init.method, headers, body: body as RequestInit['body'], redirect: 'error', signal: AbortSignal.timeout(init.timeoutMs) });
  } catch {
    return null;
  }
  const text = await res.text().catch(() => '');
  let parsed: unknown = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
  return { status: res.status, headers: res.headers, body: parsed };
}

/** A 2xx answer. (Branded so that a false result does not narrow the answer away.) */
export interface OkAnswer extends Answer { readonly __ok: true }
export const ok = (a: Answer | null): a is OkAnswer => !!a && a.status >= 200 && a.status < 300;

/** Seconds from a Retry-After header, if it holds a positive number. */
export function retryAfter(h: Headers): number | undefined {
  const n = Number(h.get('retry-after'));
  return Number.isFinite(n) && n > 0 ? Math.min(Math.round(n), 86400) : undefined;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The text with nothing after the first line, at most `max` characters. */
export function firstLine(text: string, max: number): string {
  const line = text.split('\n').find((l) => l.trim().length > 0) ?? '';
  return line.trim().slice(0, max);
}
