import type { Auth, AuthState, RuntimeConfig } from '@thyron/web-core';
import { render, type RenderResult } from '@testing-library/react';
import axe from 'axe-core';
import { App } from '../../src/app/App.js';
import { createRuntime, type Runtime } from '../../src/app/runtime.js';

/**
 * Test harness: the real application with a fake fetch at the API client's
 * boundary (requests are recorded; answers come from a route table) and a
 * fake sign-in. Test data only: the ids, names, language packs and the
 * Accra time zone are fixtures, not defaults.
 */
export const CONFIG: RuntimeConfig = { apiBaseUrl: 'https://api.test/api/v1', issuer: 'https://idp.test', clientId: 'portal-test', audience: 'thyron-api' };
export const TENANT = '00000000-0000-4000-8000-0000000000a0';
export const WS = '00000000-0000-4000-8000-00000000a001';
export const ORG = '00000000-0000-4000-8000-0000000000b1';
export const USER = '00000000-0000-4000-8000-0000000000c1';
export const ACCOUNT = '00000000-0000-4000-8000-0000000000d1';
export const CONTENT = '00000000-0000-4000-8000-0000000000e1';
export const VERSION = '00000000-0000-4000-8000-0000000000f1';
export const SHA = 'a'.repeat(64);

export interface Recorded { method: string; path: string; query: URLSearchParams; headers: Headers; body: unknown }
/** `raw` answers with a body as is (a string, or bytes with their content type: file downloads), or with a response of the test's own (server-sent events, M21). */
export type Handler = (r: Recorded) => { status?: number; body?: unknown; raw?: string | Response | { bytes: string | Uint8Array; contentType: string }; contentType?: string } | undefined;

const meta = { request_id: 'req-test-1' };
export const one = (data: unknown) => ({ body: { data, meta } });
export const list = (data: unknown[]) => ({ body: { data, meta: { ...meta, next_cursor: null, has_more: false } } });
export const problem = (status: number, code: string, extra: Record<string, unknown> = {}) => ({
  status, body: { type: `https://thyron.example/problems/${code}`, title: code, status, code, request_id: 'req-problem-7', ...extra },
});

export function me(roles: string[], extra: Record<string, unknown> = {}) {
  return {
    user: { id: USER, display_name: 'Ama Mensah', email: 'ama@ministry.test', status: 'active', locale: null },
    tenant_id: TENANT, tenant_type: 'government', workspace_id: WS, scope: 'workspace', roles, permissions: [], ...extra,
  };
}

export const WORKSPACE = { id: WS, tenant_id: TENANT, organisation_id: ORG, name: 'Communications', status: 'active', created_at: '2026-01-05T09:00:00Z' };
export const PACKS = [
  { code: 'en', name: 'English', direction: 'ltr', completeness: 100, status: 'available' },
  { code: 'fr', name: 'Français', direction: 'ltr', completeness: 100, status: 'available' },
  { code: 'ar', name: 'العربية', direction: 'rtl', completeness: 60, status: 'beta' },
];

export function baseRoutes(roles: string[]): Record<string, Handler> {
  return {
    'GET /identity/me': () => one(me(roles)),
    'GET /workspaces': () => list([WORKSPACE]),
    'GET /global/language-packs': () => list(PACKS),
    'GET /commercial/entitlements': () => list([]),
  };
}

export function fakeFetch(routes: Record<string, Handler>) {
  const calls: Recorded[] = [];
  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const path = url.pathname.replace(/^\/api\/v1/, '');
    const text = req.method === 'GET' ? '' : await req.text();
    const json = (req.headers.get('content-type') ?? '').includes('json');
    const rec: Recorded = { method: req.method, path, query: url.searchParams, headers: req.headers, body: text ? (json ? JSON.parse(text) : text) : undefined };
    calls.push(rec);
    const key = Object.keys(routes).find((k) => {
      const [m, p] = k.split(' ');
      return m === req.method && new RegExp(`^${p!.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(path);
    });
    const answer = key ? routes[key]!(rec) : undefined;
    if (answer?.raw instanceof Response) return answer.raw;
    // Anything not in the table is an empty page (lists) or a 404 problem (items).
    const fallback: { status?: number; body?: unknown } = req.method === 'GET' ? list([]) : problem(404, 'common.not_found');
    const { status = 200, body, raw, contentType } = (answer ?? fallback) as { status?: number; body?: unknown; raw?: string | { bytes: string | Uint8Array; contentType: string }; contentType?: string };
    if (typeof raw === 'string') return new Response(raw, { status, headers: { 'content-type': contentType ?? 'text/plain', 'x-request-id': 'req-test-1' } });
    if (raw) return new Response(raw.bytes as BodyInit, { status, headers: { 'content-type': raw.contentType, 'x-request-id': 'req-test-1' } });
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status, headers: { 'content-type': status >= 400 ? 'application/problem+json' : 'application/json', 'x-request-id': 'req-test-1' },
    });
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
}

export function fakeAuth(status: AuthState['status'] = 'signed_in', extra: Partial<AuthState> = {}): Auth & { signIns: unknown[] } {
  let state: AuthState = {
    status, user: status === 'signed_in' ? { subject: 'idp|ama', name: 'Ama Mensah', email: 'ama@ministry.test', mfa: true } : null,
    expiresAt: null, error: null, endedBecause: null, ...extra,
  };
  const listeners = new Set<(s: AuthState) => void>();
  const signIns: unknown[] = [];
  return {
    signIns,
    getState: () => state,
    subscribe: (l) => { listeners.add(l); return () => listeners.delete(l); },
    getAccessToken: async () => (state.status === 'signed_in' ? 'test-access-token' : null),
    signIn: async (o) => { signIns.push(o ?? {}); state = { ...state, status: 'redirecting' }; for (const l of listeners) l(state); },
    isCallback: () => false,
    completeSignIn: async () => '/',
    initialise: async () => null,
    renew: async () => undefined,
    signOut: async () => { state = { ...state, status: 'signed_out', user: null }; for (const l of listeners) l(state); },
    dispose: () => undefined,
  };
}

export interface Rendered extends RenderResult { runtime: Runtime; calls: Recorded[]; auth: ReturnType<typeof fakeAuth> }

/** Renders the application at `path` with the given routes and sign-in state. */
export function renderApp(path: string, routes: Record<string, Handler>, auth = fakeAuth()): Rendered {
  window.history.replaceState(null, '', path);
  const { fetch, calls } = fakeFetch(routes);
  const runtime = createRuntime(CONFIG, { fetch, auth });
  return { ...render(<App runtime={runtime} />), runtime, calls, auth };
}

/** axe-core on the document; colour contrast is checked by the design system's token tests (jsdom has no layout). */
export async function axeViolations(root: Element = document.body): Promise<string[]> {
  const r = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.impact} ${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
}
