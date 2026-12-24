import { render, screen, within } from '@testing-library/react';
import { createApiClient, compareCatalogues, type Auth, type AuthState } from '@thyron/web-core';
import axe from 'axe-core';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { App, type Overview } from '../src/App.js';
import { appCatalogues } from '../src/messages/index.js';

// Milestone M21, workstream E: the certified partners' portal (synthetic data).
const OVERVIEW: Overview = {
  engineer: { id: 'e1', display_name: 'K. Engineer' },
  partner: { legal_name: 'Accra Integration Ltd', status: 'active', headquarters_country: 'GH' },
  countries: [{ iso_code: 'GH', name: 'Ghana', status: 'active' }],
  certifications: [{ id: 'c1', engineer: 'K. Engineer', own: true, scope: 'support', level: 'professional', support_tiers: ['standard'], valid_from: '2026-01-01', expires_on: '2027-01-10', status: 'active', issuer: 'THYRON' }],
  support: [{ id: 's1', environment: 'Ghana', country: 'GH', customer: 'Ministry of Information', deployment: null, scopes: ['support'], support_tier: 'standard', starts_on: '2026-12-01', ends_on: null, status: 'active' }],
};

function fakeAuth(status: AuthState['status']): Auth {
  const state = { status, user: status === 'signed_in' ? { subject: 'p|k', name: 'K. Engineer', email: 'k@partner.example', mfa: true } : null } as AuthState;
  return {
    getState: () => state, subscribe: () => () => undefined, getAccessToken: async () => (status === 'signed_in' ? 'partner-token' : null),
    signIn: async () => undefined, signOut: async () => undefined, renew: async () => undefined, initialise: async () => null,
  } as unknown as Auth;
}
function api(answer: (path: string) => { status: number; body: unknown }) {
  const seen: { path: string; auth: string | null }[] = [];
  const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const req = new Request(input, init);
    const path = new URL(req.url).pathname.replace(/^\/api\/v1/, '');
    seen.push({ path, auth: req.headers.get('authorization') });
    const a = answer(path);
    return new Response(JSON.stringify(a.body), { status: a.status, headers: { 'content-type': a.status >= 400 ? 'application/problem+json' : 'application/json' } });
  };
  return { client: createApiClient({ baseUrl: 'https://api.test/api/v1', getAccessToken: async () => 'partner-token', fetch: fetch as typeof globalThis.fetch, retry: { attempts: 1 } }), seen };
}
const meta = { request_id: 'r1' };
async function serious() {
  const r = await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } });
  return r.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map((v) => v.id);
}

describe('the partner portal', () => {
  it('signed out: a sign-in page, nothing asked of the API', async () => {
    const a = api(() => ({ status: 500, body: {} }));
    render(<App auth={fakeAuth('signed_out')} api={a.client} languages={['en']} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Sign in to the partner portal' })).toBeTruthy();
    expect(a.seen).toEqual([]);
    expect(await serious()).toEqual([]);
  });

  it('shows the partner’s certifications, countries and supported deployments, read with the partner token', async () => {
    const a = api(() => ({ status: 200, body: { data: OVERVIEW, meta } }));
    render(<App auth={fakeAuth('signed_in')} api={a.client} languages={['en']} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Accra Integration Ltd' })).toBeTruthy();
    const certs = screen.getByRole('table', { name: 'Certifications' });
    expect(within(certs).getByText('Professional')).toBeTruthy();
    expect(within(certs).getByText('You')).toBeTruthy();
    expect(within(screen.getByRole('table', { name: 'Deployments you support' })).getByText('Ministry of Information')).toBeTruthy();
    expect(a.seen).toEqual([{ path: '/partner-portal/overview', auth: 'Bearer partner-token' }]);
    expect(await serious()).toEqual([]);
  });

  it('an account that is not an active engineer is told so; in Arabic the page is right to left', async () => {
    const a = api(() => ({ status: 403, body: { type: 'about:blank', title: 'Forbidden', status: 403, code: 'partners.portal_access_required', request_id: 'r2' } }));
    render(<App auth={fakeAuth('signed_in')} api={a.client} languages={['ar']} />);
    expect(await screen.findByRole('heading', { level: 1, name: 'لا وصول للشريك' })).toBeTruthy();
    expect(document.documentElement.getAttribute('dir')).toBe('rtl');
    expect(await serious()).toEqual([]);
  });

  it('every catalogue has every English key with the same arguments; every key the code names exists', () => {
    for (const lang of ['fr', 'ar']) {
      const r = compareCatalogues(appCatalogues.en!, appCatalogues[lang]!, lang);
      expect([r.missing, r.extra, r.argumentMismatch]).toEqual([[], [], []]);
    }
    const src = readdirSync(join(__dirname, '..', 'src')).filter((f) => f.endsWith('.tsx')).map((f) => readFileSync(join(__dirname, '..', 'src', f), 'utf8')).join('\n');
    const used = [...src.matchAll(/['"`](pp\.[A-Za-z0-9_.]*[A-Za-z0-9_])['"`]/g)].map((m) => m[1]!);
    expect(used.filter((k) => !(k in appCatalogues.en!))).toEqual([]);
    expect(src).not.toMatch(/localStorage|sessionStorage|dangerouslySetInnerHTML|style=\{/);
  });
});
