// THYRON efficiency test environment (M17): the rehearsal harness's settings
// (tools/rehearsal/README.md) for this environment, from the seed's
// tokens.json, as a shell file for rehearse.sh. The first seeded tenant is the
// rehearsal's, a tenant of the country homed in another region its
// "foreign" user. Values are single-quoted; the file is created 0600 and
// rehearse.sh deletes it once read.
//   node infra/efficiency/rehearsal-env.ts <tokens.json> <out file> <load duration>
import { readFileSync, writeFileSync } from 'node:fs';

interface Entry { workspace_id: string; organisation_id: string; accounts: string[]; tokens: Record<string, string> }
export function rehearsalEnv(d: { database: string; elsewhere: string; tenants: Entry[]; outside: Entry[] }, duration: string, pgPassword: string) {
  const t = d.tenants[0]; const f = d.outside[0];
  if (!t || !f || !t.tokens.reviewer) throw new Error('tokens.json needs tenants, an outside tenant and reviewer tokens (multi-country-seed.ts, M17)');
  if (!/^[0-9]+[smh]$/.test(duration)) throw new Error('the duration must look like 2m');
  return {
    REHEARSAL_ENVIRONMENT: 'efficiency', REHEARSAL_API_URL: 'http://api:8080', REHEARSAL_ALLOW_HTTP: '1', REHEARSAL_SIGN_IN: 'token',
    REHEARSAL_AUTHOR_TOKEN: t.tokens.author!, REHEARSAL_REVIEWER_TOKEN: t.tokens.reviewer, REHEARSAL_PUBLISHER_TOKEN: t.tokens.publisher!,
    REHEARSAL_FOREIGN_TOKEN: f.tokens.author!, REHEARSAL_FOREIGN_HOME_REGION: d.elsewhere,
    REHEARSAL_WORKSPACE_ID: t.workspace_id, REHEARSAL_ORGANISATION_ID: t.organisation_id, REHEARSAL_ACCOUNT_ID: t.accounts[0]!,
    // The seed's items are in English; no platform is connected here, so publishing stops once queued.
    REHEARSAL_CONTENT_LANGUAGE: 'en', REHEARSAL_PUBLISH_EXPECT: 'queued',
    REHEARSAL_HOOK_BACKUP_RESTORE: 'bash tools/rehearsal/hooks/restore-check.sh',
    REHEARSAL_HOOKENV_RESTORE_SOURCE_DB: d.database, REHEARSAL_HOOKENV_PGHOST: 'db', REHEARSAL_HOOKENV_PGUSER: 'postgres', REHEARSAL_HOOKENV_PGPASSWORD: pgPassword,
    REHEARSAL_K6: '/usr/local/bin/k6', REHEARSAL_LOAD_TOKENS: '/work/tokens.json', REHEARSAL_LOAD_ARGS: `-e DURATION=${duration} -e RATE_SCALE=1 --summary-trend-stats=med,p(95),p(99),max`,
  };
}
export const shellFile = (v: Record<string, string>) =>
  Object.entries(v).map(([k, x]) => `${k}='${x.replace(/'/g, `'\\''`)}'`).join('\n') + '\n';

if (process.argv[1]?.endsWith('rehearsal-env.ts')) {
  const [tokens, out, duration] = process.argv.slice(2);
  if (!tokens || !out || !duration) { process.stderr.write('usage: rehearsal-env.ts <tokens.json> <out file> <duration>\n'); process.exit(2); }
  writeFileSync(out, shellFile(rehearsalEnv(JSON.parse(readFileSync(tokens, 'utf8')), duration, process.env.PGPASSWORD ?? '')), { mode: 0o600 });
}
