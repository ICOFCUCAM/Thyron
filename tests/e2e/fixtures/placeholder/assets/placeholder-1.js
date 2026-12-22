// End-to-end placeholder application: the smallest real OIDC public client
// (authorisation code with PKCE S256) and one cross-origin API call. The
// access token is kept in memory only; the PKCE verifier, state and nonce
// live in sessionStorage across the redirect and are removed at once.
const $ = (id) => document.getElementById(id);
const PENDING = 'thyron.e2e.pending';
const b64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomString = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

function fail(message) {
  $('main').setAttribute('aria-busy', 'false');
  $('title').textContent = 'Something went wrong';
  $('error').textContent = message;
  $('error').hidden = false;
}

async function json(res, what) {
  if (!res.ok) throw new Error(`${what} answered ${res.status}`);
  return res.json();
}

async function main() {
  const config = await json(await fetch('/config.json', { cache: 'no-store' }), 'the runtime configuration');
  const redirectUri = config.redirectUri ?? `${location.origin}/auth/callback`;
  const discoveryUrl = `${config.issuer.replace(/\/$/, '')}/.well-known/openid-configuration`;
  const provider = await json(await fetch(discoveryUrl), 'the identity provider');
  if (provider.issuer !== config.issuer) throw new Error('the identity provider reports another issuer');

  if (location.pathname === '/auth/callback') {
    const params = new URLSearchParams(location.search);
    const pending = JSON.parse(sessionStorage.getItem(PENDING) ?? 'null');
    sessionStorage.removeItem(PENDING);
    history.replaceState(null, '', '/dashboard');
    if (params.get('error')) throw new Error(`sign-in refused: ${params.get('error')}`);
    if (!pending || params.get('state') !== pending.state) throw new Error('the sign-in response does not match this browser');
    if (params.get('iss') !== null && params.get('iss') !== provider.issuer) throw new Error('the sign-in response came from another issuer');
    const body = new URLSearchParams({ grant_type: 'authorization_code', code: params.get('code') ?? '', redirect_uri: redirectUri,
      client_id: config.clientId, code_verifier: pending.verifier });
    const tokens = await json(await fetch(provider.token_endpoint, { method: 'POST', body }), 'the token endpoint');
    $('status').textContent = 'Signed in. Loading your access.';
    const requestId = `e2e-${randomString().slice(0, 16)}`;
    const res = await fetch(`${config.apiBaseUrl}/identity/me`, {
      headers: { Authorization: `Bearer ${tokens.access_token}`, 'X-Request-Id': requestId, Accept: 'application/json' },
    });
    const me = await json(res, 'the API');
    const data = me.data ?? me;
    $('title').textContent = 'Dashboard';
    $('me-name').textContent = data.user?.display_name ?? '';
    $('me-roles').textContent = (data.roles ?? []).join(', ');
    $('me-workspace').textContent = data.workspace_id ?? 'all workspaces';
    // Readable only because the API exposes it to this origin (Access-Control-Expose-Headers).
    $('me-request-id').textContent = res.headers.get('X-Request-Id') ?? '(not exposed)';
    $('status').textContent = '';
    $('dashboard').hidden = false;
    $('main').setAttribute('aria-busy', 'false');
    // Synthetic checks (NFR-AV-05) wait for this marker.
    $('main').dataset.synthetic = 'dashboard-ready';
    return;
  }

  $('title').textContent = 'Sign in to THYRON';
  $('sign-in').hidden = false;
  $('main').setAttribute('aria-busy', 'false');
  $('sign-in').addEventListener('click', async () => {
    const verifier = randomString();
    const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
    const pending = { verifier, state: randomString(), nonce: randomString() };
    sessionStorage.setItem(PENDING, JSON.stringify(pending));
    const u = new URL(provider.authorization_endpoint);
    u.search = new URLSearchParams({ response_type: 'code', client_id: config.clientId, redirect_uri: redirectUri,
      scope: ['openid', ...(config.scopes ?? ['profile', 'email', 'offline_access'])].join(' '), state: pending.state, nonce: pending.nonce,
      code_challenge: challenge, code_challenge_method: 'S256' }).toString();
    location.assign(u.toString());
  });
}

main().catch((e) => fail(e instanceof Error ? e.message : String(e)));
