#!/usr/bin/env node
// The rehearsal personas on the development sign-in provider (tools/dev-idp),
// for a local run of the rehearsal against core-api on this machine: one
// provider for the customers (audience thyron-api), one for THYRON staff
// (audience thyron-global-admin). Prints their issuers as one JSON line and
// runs until stopped. Never for a hosted site (dev-idp refuses production).
//
//   THYRON_DEV_IDP=1 node tests/rehearsal/dev-idp.mjs [--customer-port 9431] [--staff-port 9432]
//
// Then start core-api with OIDC_ISSUER / OIDC_JWKS_URI of the first and
// PLATFORM_OIDC_ISSUER / PLATFORM_OIDC_JWKS_URI of the second, and run
//   node tests/rehearsal/run.mjs --sign-in dev-idp --api http://127.0.0.1:8080 \
//     --customer-issuer <customer issuer> --staff-issuer <staff issuer>
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '../..');

export function personaUsers(personas) {
  const user = (p) => ({ sub: p.subject, name: p.name, email: `${p.username}@rehearsal.test`, amr: ['pwd', 'otp'], ...(p.locale ? { locale: p.locale } : {}),
    zoneinfo: 'Pacific/Chatham', description: p.role });
  return { customers: personas.customers.map(user), staff: personas.staff.map(user) };
}

export async function startRehearsalIdps({ customerPort = 0, staffPort = 0, redirect = 'http://127.0.0.1:4173/auth/callback', env = process.env } = {}) {
  const devIdp = await import(pathToFileURL(join(REPO, 'tools/dev-idp/src/idp.mjs')).href);
  const personas = JSON.parse(readFileSync(join(HERE, 'personas.json'), 'utf8'));
  const u = personaUsers(personas);
  const customer = await devIdp.startDevIdp({ users: u.customers, audience: 'thyron-api', port: customerPort, env,
    clients: [{ client_id: 'thyron-web-dev', redirect_uris: [redirect], post_logout_redirect_uris: [new URL(redirect).origin + '/'] }] });
  const staff = await devIdp.startDevIdp({ users: u.staff, audience: 'thyron-global-admin', port: staffPort, env,
    clients: [{ client_id: 'thyron-global-admin', redirect_uris: [redirect], post_logout_redirect_uris: [new URL(redirect).origin + '/'] }] });
  return { customer, staff, close: async () => { await customer.close(); await staff.close(); } };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? Number(process.argv[i + 1]) : d; };
  const s = await startRehearsalIdps({ customerPort: arg('--customer-port', 9431), staffPort: arg('--staff-port', 9432) });
  console.log(JSON.stringify({ customer_issuer: s.customer.issuer, customer_jwks: s.customer.jwksUri, staff_issuer: s.staff.issuer, staff_jwks: s.staff.jwksUri }));
  const stop = () => s.close().then(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
