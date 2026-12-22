#!/usr/bin/env node
// @ts-check
/**
 * THYRON development sign-in provider: command line. LOCAL DEVELOPMENT AND TESTS ONLY.
 *
 *   THYRON_DEV_IDP=1 node tools/dev-idp/src/server.mjs [options]
 *
 *   --users FILE          test users (default: users.json next to this tool)
 *   --port N              port on 127.0.0.1 (default 9410)
 *   --audience A          access-token audience (default thyron-api; core-api's OIDC_AUDIENCE)
 *   --client-id ID        the public browser client (default thyron-web-dev)
 *   --redirect-uri URL    a registered redirect, repeatable (default http://127.0.0.1:4173/auth/callback
 *                         and http://localhost:5173/auth/callback)
 *   --post-logout-uri URL a registered post-logout redirect, repeatable
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DevIdpRefused, startDevIdp } from './idp.mjs';

const here = dirname(fileURLToPath(import.meta.url));

function parse(argv) {
  /** @type {Record<string, string[]>} */ const o = {};
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i];
    const v = argv[i + 1];
    if (!k?.startsWith('--') || v === undefined) throw new DevIdpRefused(`unexpected argument ${k ?? ''}`);
    (o[k.slice(2)] ??= []).push(v);
  }
  return o;
}

export function loadUsers(file) {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  return Array.isArray(data) ? data : data.users;
}

async function main() {
  const o = parse(process.argv.slice(2));
  const users = loadUsers(resolve(o.users?.[0] ?? join(here, '..', 'users.json')));
  const redirects = o['redirect-uri'] ?? ['http://127.0.0.1:4173/auth/callback', 'http://localhost:5173/auth/callback'];
  const idp = await startDevIdp({
    users,
    audience: o.audience?.[0] ?? 'thyron-api',
    port: Number(o.port?.[0] ?? 9410),
    clients: [{
      client_id: o['client-id']?.[0] ?? 'thyron-web-dev',
      redirect_uris: redirects,
      post_logout_redirect_uris: o['post-logout-uri'] ?? redirects.map((r) => new URL(r).origin + '/'),
    }],
  });
  process.stdout.write(`dev-idp: development sign-in provider (never for real people or data)\n`
    + `dev-idp: issuer ${idp.issuer}\ndev-idp: core-api settings OIDC_ISSUER=${idp.issuer} OIDC_JWKS_URI=${idp.jwksUri}\n`);
  const stop = () => { idp.close().then(() => process.exit(0)); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

main().catch((e) => {
  process.stderr.write(`dev-idp refused to start: ${e instanceof DevIdpRefused || e?.code === 'EADDRINUSE' || e?.code === 'ENOENT' ? e.message : 'unexpected error'}\n`);
  process.exit(1);
});
