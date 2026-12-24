// Seed for the national-scale load test (M22 workstream C, review item 226).
// Run after seed.ts, on the same database and tokens.json:
//   node tests/load/national-seed.ts seed --database thyron_load --profile tests/load/national/profiles/<code>.json \
//     --tokens /tmp/thyron-load/tokens.json [--scale 0.1] [--max-observations N]
//       adds the environment's observations (observations_per_day × retention_days × scale, at most
//       --max-observations, default 2,000,000) to the seeded workspace, in the profile's languages, spread over
//       the retention period, with their search documents, and writes the search terms to tokens.json.
//   node tests/load/national-seed.ts prepare-coedit --base-url http://127.0.0.1:8080 --tokens … --out coedit.json
//       [--items 20] [--updates 50]
//       creates draft items through the API as the seed's authors, opens their drafts, and writes changes
//       (Yjs updates) that apply to each draft in any order, for national.js's co-editors.
// Synthetic data only: never run it against a database that holds customer data. The connection is the
// libpq variables of a superuser (as for seed.ts). Nothing here names a country: the profile does.
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import pg from 'pg';
import * as Y from 'yjs';

function options(argv: string[]) {
  const o: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) continue;
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) o[a.slice(2)] = true; else { o[a.slice(2)] = v; i++; }
  }
  return o;
}
const need = (o: Record<string, string | boolean>, k: string) => {
  if (typeof o[k] !== 'string') throw new Error(`--${k} is required`);
  return o[k] as string;
};
const num = (o: Record<string, string | boolean>, k: string, d: number) => {
  const n = Number(typeof o[k] === 'string' ? o[k] : d);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--${k} must be a positive number`);
  return n;
};

/** The profile, refused when a value is missing (there is no default country or volume). */
export function readProfile(path: string) {
  const p = JSON.parse(readFileSync(path, 'utf8'));
  const missing: string[] = [];
  const walk = (node: Record<string, unknown>, at: string) => {
    for (const [k, v] of Object.entries(node)) {
      if (k.startsWith('$')) continue;
      if (v === null) missing.push(at + k);
      else if (typeof v === 'object' && !Array.isArray(v)) walk(v as Record<string, unknown>, `${at}${k}.`);
    }
  };
  walk(p, '');
  if (missing.length) throw new Error(`${path} has no value for ${missing.join(', ')}`);
  if (!Array.isArray(p.languages) || p.languages.length === 0) throw new Error(`${path}: languages must list the environment's languages`);
  return p;
}

// Words of the synthetic observations (and so of the searches): public-information topics, no names of people or places.
const WORDS = ['water', 'supply', 'flood', 'warning', 'road', 'closure', 'clinic', 'vaccination', 'school', 'exam', 'power', 'outage', 'market',
  'prices', 'fuel', 'transport', 'strike', 'rumour', 'scam', 'phishing', 'election', 'registration', 'weather', 'storm', 'health', 'advisory',
  'bridge', 'repair', 'tax', 'deadline', 'permit', 'licence', 'grant', 'tender', 'curfew', 'festival', 'harvest', 'drought', 'cholera', 'malaria'];

async function seed(o: Record<string, string | boolean>) {
  const database = need(o, 'database');
  if (!/^[a-z0-9_]+$/.test(database)) throw new Error('--database must be a plain name');
  const profile = readProfile(need(o, 'profile'));
  const tokensPath = need(o, 'tokens');
  const tokens = JSON.parse(readFileSync(tokensPath, 'utf8'));
  const scale = num(o, 'scale', 1);
  const max = num(o, 'max-observations', 2_000_000);
  const days = Number(profile.data.retention_days);
  const total = Math.min(Math.round(Number(profile.data.observations_per_day) * days * scale), max);
  const c = new pg.Client({ database });
  await c.connect();
  try {
    await c.query('BEGIN');
    // Superuser fixtures into tables with change triggers: say whose they are (database/README.md).
    await c.query(`SELECT set_config('app.tenant_id', $1, true), set_config('app.workspace_id', $2, true)`, [tokens.tenant_id, tokens.workspace_id]);
    const source = (await c.query(`INSERT INTO intelligence.sources (tenant_id, workspace_id, source_type, name, access_terms, reliability)
      VALUES ($1, $2, 'news_media', $3, 'Synthetic load-test source', 'B') RETURNING id`,
      [tokens.tenant_id, tokens.workspace_id, `Load source ${randomUUID().slice(0, 8)}`])).rows[0].id as string;
    // Rows in batches without the per-row triggers (live changes, enrichment), then their search documents as the trigger would write them.
    await c.query(`SET LOCAL session_replication_role = replica`);
    const batch = 50_000;
    for (let done = 0; done < total; done += batch) {
      const n = Math.min(batch, total - done);
      await c.query(`
        INSERT INTO intelligence.observations (tenant_id, workspace_id, source_id, observed_at, language, content_ref, content_sha256, summary, retention_until)
        SELECT $1, $2, $3, now() - (random() * $4::int * interval '1 day'), ($5::text[])[1 + (g % cardinality($5::text[]))],
               'obj://load/' || ($6::bigint + g), encode(sha256(($6::bigint + g)::text::bytea), 'hex'),
               initcap(w[1 + (g % cardinality(w))]) || ' ' || w[1 + ((g / 7) % cardinality(w))] || ' ' || w[1 + ((g / 53) % cardinality(w))]
                 || ' notice ' || ($6::bigint + g) || ': ' || w[1 + ((g / 3) % cardinality(w))] || ' ' || w[1 + ((g / 11) % cardinality(w))],
               current_date + 30
          FROM generate_series(1, $7::int) g, (SELECT $8::text[] AS w) words`,
        [tokens.tenant_id, tokens.workspace_id, source, days, profile.languages, done, n, WORDS]);
      process.stdout.write(`observations ${done + n} of ${total}\n`);
    }
    await c.query(`SELECT intelligence.put_search_document(o.tenant_id, o.workspace_id, 'observation', o.id, left(o.summary, 200), o.summary, o.language, o.observed_at)
      FROM intelligence.observations o WHERE o.source_id = $1`, [source]);
    await c.query('COMMIT');
    await c.query('ANALYZE intelligence.observations');
    await c.query('ANALYZE intelligence.search_documents');
    tokens.national = { national_environment: profile.national_environment, observations: total, source_id: source, search_terms: WORDS, scale };
    writeFileSync(tokensPath, JSON.stringify(tokens));
    process.stdout.write(`seeded ${total} observations and their search documents for ${profile.national_environment}; search terms in ${tokensPath}\n`);
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    await c.end();
  }
}

/** Changes that each apply to the draft as it was opened, so co-editors can send them in any order (each is its own Yjs client). */
export function independentUpdates(state: Uint8Array, n: number): { blockId: string; updates: string[] } {
  const base = new Y.Doc();
  Y.applyUpdate(base, state);
  const before = Y.encodeStateVector(base);
  const blocks = base.getArray('blocks') as Y.Array<Y.Map<unknown>>;
  const first = blocks.toArray().findIndex((b) => b.get('text') instanceof Y.Text);
  if (first < 0) throw new Error('the draft has no text block');
  const blockId = String(blocks.get(first).get('id'));
  const updates: string[] = [];
  for (let i = 0; i < n; i++) {
    const d = new Y.Doc();
    Y.applyUpdate(d, state);
    const text = (d.getArray('blocks') as Y.Array<Y.Map<unknown>>).get(first).get('text') as Y.Text;
    text.insert(0, `${WORDS[i % WORDS.length]} `);
    updates.push(Buffer.from(Y.encodeStateAsUpdate(d, before)).toString('base64'));
  }
  return { blockId, updates };
}

async function prepareCoedit(o: Record<string, string | boolean>) {
  const base = need(o, 'base-url').replace(/\/$/, '');
  const tokens = JSON.parse(readFileSync(need(o, 'tokens'), 'utf8'));
  const nItems = num(o, 'items', 20);
  const nUpdates = num(o, 'updates', 50);
  const authors: string[] = tokens.tokens?.authors ?? [];
  if (!authors.length) throw new Error('tokens.json has no authors\' tokens');
  const call = async (method: string, path: string, token: string, body?: unknown) => {
    const r = await fetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${token}`, 'X-Workspace-Id': tokens.workspace_id, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body) });
    if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${await r.text()}`);
    return (await r.json()).data;
  };
  const items = [];
  for (let i = 0; i < nItems; i++) {
    const t = authors[i % authors.length]!;
    const item = await call('POST', '/api/v1/content', t, { workspace_id: tokens.workspace_id, content_type: 'public_announcement',
      responsible_organisation_id: tokens.organisation_id, language: 'en', title: `Load co-editing ${i + 1}`, body: `Draft ${i + 1} for co-editing under load.` });
    const draft = await call('GET', `/api/v1/content/${item.id}/draft`, t);
    const { blockId, updates } = independentUpdates(new Uint8Array(Buffer.from(draft.state, 'base64')), nUpdates);
    items.push({ id: item.id, block_id: blockId, updates });
  }
  writeFileSync(need(o, 'out'), JSON.stringify({ items }));
  process.stdout.write(`prepared ${items.length} drafts with ${nUpdates} changes each in ${o.out}\n`);
}

const [cmd, ...rest] = process.argv.slice(2);
const opts = options(rest);
const run = cmd === 'seed' ? seed : cmd === 'prepare-coedit' ? prepareCoedit : null;
if (run) {
  run(opts).catch((e: unknown) => { process.stderr.write(`${cmd} failed: ${e instanceof Error ? e.message : String(e)}\n`); process.exit(1); });
} else if (process.argv[1]?.endsWith('national-seed.ts')) {
  process.stderr.write('usage: node tests/load/national-seed.ts seed|prepare-coedit [options] (see the header of this file)\n');
  process.exit(2);
}
