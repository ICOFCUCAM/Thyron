import { render } from '@testing-library/react';
import { createApiClient, type Auth, type AuthState, type AuthUser } from '@thyron/web-core';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { vi } from 'vitest';
import { App } from '../../src/app/App.js';

export interface Reply { status?: number; body?: unknown; problem?: { code: string; title?: string; detail?: string; request_id?: string; errors?: unknown[] } }
export type Handler = (req: { method: string; path: string; query: URLSearchParams; body: unknown }) => Reply | unknown;

/** A fake API behind fetch: `routes` maps "GET /global/tenants" (with `:id` segments) to a handler or a fixed data value. */
export function fakeApi(routes: Record<string, Handler | unknown>) {
  const calls: { method: string; path: string; body: unknown }[] = [];
  const compiled = Object.entries(routes).map(([k, h]) => {
    const [method, pattern] = k.split(' ');
    const re = new RegExp('^' + pattern!.replace(/:[a-zA-Z]+/g, '[^/]+') + '$');
    return { method, re, h };
  });
  const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path, body });
    const route = compiled.find((r) => r.method === method && r.re.test(path));
    let reply: Reply;
    if (!route) reply = { status: 404, problem: { code: 'request.not_found', title: 'Not found' } };
    else {
      const out = typeof route.h === 'function' ? (route.h as Handler)({ method, path, query: url.searchParams, body }) : route.h;
      const isReply = !!out && typeof out === 'object' && !Array.isArray(out) && Object.keys(out).length > 0
        && Object.keys(out).every((k) => k === 'status' || k === 'body' || k === 'problem') && typeof (out as Reply).status !== 'string';
      reply = isReply ? out as Reply : { body: out };
    }
    if (reply.problem) {
      return new Response(JSON.stringify({ type: 'about:blank', title: reply.problem.title ?? 'Refused', status: reply.status ?? 409, request_id: 'req-test-1', ...reply.problem }),
        { status: reply.status ?? 409, headers: { 'Content-Type': 'application/problem+json' } });
    }
    if (reply.status === 204) return new Response(null, { status: 204 });
    const data = reply.body;
    return new Response(JSON.stringify({ data, meta: Array.isArray(data) ? { request_id: 'req-test-1', next_cursor: null, has_more: false } : { request_id: 'req-test-1' } }),
      { status: reply.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  });
  const api = createApiClient({ baseUrl: 'http://api.test/api/v1', getAccessToken: () => 'token', fetch: fetchFn as unknown as typeof fetch, retry: { attempts: 1 }, sleep: async () => {} });
  return { api, fetchFn, calls };
}

export function fakeAuth(user: Partial<AuthUser> | null = { subject: 'staff|super-a', name: 'Ama Mensah', email: 'ama@thyron.test', mfa: true }): Auth {
  const state: AuthState = user
    ? { status: 'signed_in', user: { subject: 'x', name: null, email: null, mfa: true, ...user } as AuthUser, expiresAt: Date.now() + 3_600_000, error: null, endedBecause: null }
    : { status: 'signed_out', user: null, expiresAt: null, error: null, endedBecause: null };
  return {
    getState: () => state, subscribe: () => () => {}, getAccessToken: async () => 'token', signIn: vi.fn(async () => {}),
    isCallback: () => false, completeSignIn: async () => '/', initialise: async () => null, renew: async () => {}, signOut: vi.fn(async () => {}), dispose: () => {},
  };
}

export function renderApp(opts: { routes: Record<string, Handler | unknown>; path?: string; user?: Partial<AuthUser> | null; timeZone?: string }) {
  const { api, calls } = fakeApi(opts.routes);
  const auth = fakeAuth(opts.user === undefined ? undefined : opts.user);
  const view = render(<App auth={auth} api={api} timeZone={opts.timeZone ?? 'Africa/Accra'}
    router={(c: ReactNode) => <MemoryRouter initialEntries={[opts.path ?? '/']}>{c}</MemoryRouter>} />);
  return { ...view, calls, auth };
}

const ROLE_PROBES: Record<string, string[]> = {
  platform_super_admin: ['national', 'monitoring', 'addons'],
  platform_operator: ['national', 'monitoring'],
  national_admin: ['national'],
  commercial_admin: ['contracts'],
};

/** Route answers that make access detection find `role`. */
export function roleRoutes(role: keyof typeof ROLE_PROBES, extra: { environments?: unknown[] } = {}): Record<string, Handler | unknown> {
  const allowed = new Set(ROLE_PROBES[role]);
  const refuse = { status: 403, problem: { code: 'auth.role_required', title: 'Role required' } };
  return {
    'GET /global/contracts': allowed.has('contracts') ? [] : refuse,
    'GET /national/environments': allowed.has('national') ? (extra.environments ?? []) : refuse,
    'GET /global/monitoring/deployments': allowed.has('monitoring') ? { generated_at: '2026-12-22T09:00:00Z', summary: { healthy: 0, degraded: 0, down: 0, stale: 0, not_monitored: 0 }, deployments: [] } : refuse,
    'GET /global/tenants/:id/addons': allowed.has('addons') ? { status: 404, problem: { code: 'request.not_found' } } : refuse,
    'GET /global/language-packs': [{ code: 'en', name: 'English', direction: 'ltr', completeness: 100, status: 'available' }, { code: 'fr', name: 'Français', direction: 'ltr', completeness: 100, status: 'available' }, { code: 'ar', name: 'العربية', direction: 'rtl', completeness: 100, status: 'available' }],
  };
}
