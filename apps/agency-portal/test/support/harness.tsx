import { createApiClient, type Auth, type AuthState } from '@thyron/web-core';
import { render, type RenderResult } from '@testing-library/react';
import axe from 'axe-core';
import { App } from '../../src/app/App.js';
import { createSignal } from '../../src/app/signal.js';
import { workspaceStore } from '../../src/app/workspace-store.js';
import * as W from './world.js';

export const BASE = 'https://api.test.example/api/v1';

export interface Call { method: string; path: string; query: URLSearchParams; workspace: string | null; body: unknown; idempotencyKey: string | null }
type Reply = { status?: number; body?: unknown; data?: unknown; cursor?: string | null };
export type Handler = (call: Call) => Reply | undefined;

const problem = (status: number, code: string, extra: Record<string, unknown> = {}) =>
  ({ status, body: { type: `https://thyron.example/problems/${code}`, title: code, status, code, request_id: 'req-test-1', ...extra } });
export { problem };

/**
 * The API, faked at the client's fetch boundary: the real web-core client
 * builds every request (headers, workspace, idempotency key); handlers answer
 * as core-api would. Unhandled requests answer 404 and are recorded.
 */
export function fakeApi(handlers: Handler[]) {
  const calls: Call[] = [];
  const unhandled: string[] = [];
  const fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const headers = new Headers(init?.headers);
    const call: Call = {
      method: (init?.method ?? 'GET').toUpperCase(), path: url.pathname.replace(/^\/api\/v1/, ''), query: url.searchParams,
      workspace: headers.get('X-Workspace-Id'), body: init?.body ? JSON.parse(String(init.body)) : undefined, idempotencyKey: headers.get('Idempotency-Key'),
    };
    calls.push(call);
    let reply: Reply | undefined;
    for (const h of handlers) { reply = h(call); if (reply) break; }
    if (!reply) { unhandled.push(`${call.method} ${call.path}`); reply = problem(404, 'not_found'); }
    const status = reply.status ?? 200;
    const body = reply.body ?? { data: reply.data, meta: { request_id: 'req-test-1', next_cursor: reply.cursor ?? null, has_more: Boolean(reply.cursor) } };
    return new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json', 'X-Request-Id': 'req-test-1' } });
  };
  return { fetch, calls, unhandled };
}

/** Answers `method path` (path may use :param) with data, optionally only for one workspace header value. */
export function on(method: string, pattern: string, reply: Reply | ((call: Call, params: Record<string, string>) => Reply | undefined), workspace?: string | null): Handler {
  const re = new RegExp(`^${pattern.replace(/:[a-zA-Z]+/g, (m) => `(?<${m.slice(1)}>[^/]+)`)}$`);
  return (call) => {
    if (call.method !== method) return undefined;
    const m = re.exec(call.path);
    if (!m) return undefined;
    if (workspace !== undefined && call.workspace !== workspace) return undefined;
    return typeof reply === 'function' ? reply(call, m.groups ?? {}) : reply;
  };
}

/** The agency tenant's owner, who also publishes in the agency's newsroom. */
/** The notification centre in the shell (M18): nothing unread unless a test says otherwise. */
export const noticeHandlers: Handler[] = [
  on('GET', '/notifications/summary', { data: { unread: 0, unread_critical: 0 } }),
  on('GET', '/notifications', { data: [] }),
];

export function ownerWorld(extra: Handler[] = []): Handler[] {
  return [
    ...extra,
    ...noticeHandlers,
    on('GET', '/identity/me', { data: W.me(['tenant_owner']) }, null),
    on('GET', '/identity/me', { data: W.me(['tenant_owner', 'publishing_operator'], W.WS_AGENCY) }, W.WS_AGENCY),
    on('GET', '/identity/me', { data: W.me(['tenant_owner'], W.WS_CLIENT) }, W.WS_CLIENT),
    on('GET', '/workspaces', { data: W.workspaces }),
    on('GET', '/global/language-packs', { data: W.packs }),
    on('GET', '/organisation/locale', { data: { default_language: 'en', additional_languages: ['fr', 'ar'], time_zones: ['Africa/Accra'], currency: null } }),
    on('GET', '/organisations', { data: W.organisations }),
    on('GET', '/commercial/entitlements', { data: [{ id: 'x1', licence_id: 'l1', module_code: 'comms_ops', workspace_id: null, enabled: true }] }),
    on('GET', '/agency/engagements', { data: W.engagements }),
    on('GET', '/accounts', { data: W.accounts }),
    on('GET', '/accounts/:id', (_c, p) => { const a = W.accounts.find((x) => x.id === p.id); return a ? { data: a } : problem(404, 'not_found'); }),
    on('GET', '/publishing/jobs', { data: W.jobs }, W.WS_AGENCY),
    on('GET', '/publishing/jobs', problem(403, 'forbidden')),
    on('GET', '/publishing/jobs/:id', { data: { ...W.jobs[0], attempts: [], reconciliations: [], receipt: null } }, W.WS_AGENCY),
    on('GET', '/global/platforms', { data: W.platforms }),
    on('GET', '/global/rate-limits', { data: W.rateLimits }),
    on('GET', '/memberships', { data: W.memberships }),
    on('GET', '/invitations', { data: W.invitations }),
  ];
}

/** A content creator in one workspace only (the synthetic check's user). */
export function creatorWorld(extra: Handler[] = []): Handler[] {
  return [
    ...extra,
    ...noticeHandlers,
    on('GET', '/identity/me', { data: W.me(['content_creator'], W.WS_AGENCY) }),
    on('GET', '/workspaces', { data: [W.workspaces[0]] }),
    on('GET', '/global/language-packs', { data: W.packs }),
    on('GET', '/organisation/locale', { data: { default_language: 'en', additional_languages: ['fr', 'ar'], time_zones: ['Africa/Accra'], currency: null } }),
  ];
}

export function signedInAuth(): Auth & { signOutCalls: number } {
  const state: AuthState = { status: 'signed_in', user: { subject: 'idp|owner', name: 'Akosua Mensah', email: 'owner@example.org', mfa: true }, expiresAt: Date.now() + 3_600_000, error: null, endedBecause: null } as AuthState;
  const auth = {
    signOutCalls: 0,
    getState: () => state,
    subscribe: () => () => undefined,
    getAccessToken: async () => 'test-access-token',
    signIn: async () => undefined,
    isCallback: () => false,
    completeSignIn: async () => '/',
    initialise: async () => null,
    renew: async () => undefined,
    async signOut() { auth.signOutCalls += 1; },
    dispose: () => undefined,
  };
  return auth;
}

export interface Rendered extends RenderResult { api: ReturnType<typeof fakeApi>; auth: ReturnType<typeof signedInAuth> }

/** Renders the whole application at a path, signed in, against the fake API. */
export function renderApp(path: string, handlers: Handler[], { browserLanguages = ['en'], timeZone = W.ZONE }: { browserLanguages?: string[]; timeZone?: string } = {}): Rendered {
  window.history.replaceState(null, '', path);
  const api = fakeApi(handlers);
  const auth = signedInAuth();
  const client = createApiClient({ baseUrl: BASE, getAccessToken: () => auth.getAccessToken(), onTokenExpired: () => auth.renew(), getWorkspaceId: () => workspaceStore.get(), fetch: api.fetch as typeof fetch });
  const r = render(<App auth={auth} api={client} mfaRequired={createSignal(null)} returnTo={null} callbackError={null} timeZone={timeZone} browserLanguages={browserLanguages} />);
  return Object.assign(r, { api, auth });
}

/** axe-core on the document; colour contrast is checked on the theme tokens by @thyron/ui (jsdom has no layout). */
export async function axeViolations(root: Element = document.body): Promise<string[]> {
  const r = await axe.run(root, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
}
