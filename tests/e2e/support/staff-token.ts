import { createHash, randomBytes } from 'node:crypto';
import { STAFF_CLIENT_ID } from './staff';

/**
 * A staff access token straight from the development staff sign-in provider
 * (authorisation code with PKCE, the same flow the console uses), for
 * checking what the API itself refuses — for example that the author of a
 * rules profile cannot approve it even by calling the API directly.
 */
export async function staffToken(issuer: string, appUrl: string, sub: string): Promise<string> {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const redirect = new URL('/auth/callback', appUrl).toString();
  const form = (o: Record<string, string>) => new URLSearchParams(o).toString();
  const r = await fetch(`${issuer}/authorize`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form({ response_type: 'code', client_id: STAFF_CLIENT_ID, redirect_uri: redirect, scope: 'openid', state: 's', nonce: 'n', code_challenge: challenge, code_challenge_method: 'S256', sub }) });
  const code = new URL(r.headers.get('location') ?? '', issuer).searchParams.get('code');
  if (!code) throw new Error(`no code from the staff provider (${r.status})`);
  const t = await fetch(`${issuer}/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: form({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: STAFF_CLIENT_ID, redirect_uri: redirect }) });
  if (!t.ok) throw new Error(`token exchange failed (${t.status})`);
  return ((await t.json()) as { access_token: string }).access_token;
}
