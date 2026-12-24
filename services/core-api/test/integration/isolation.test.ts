import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { implementedRoutes, ops, resolveSchema as resolve, shape, type Op, type Schema } from './contract-routes';
import { startHarness, T_A, T_B, W_A1, W_A2, W_B1, type Harness } from './harness';

// M11, S-001, acceptance §5 "Tenant isolation: 100% test cases passed";
// THR-010, THR-011. An API-level cross-tenant suite generated from the
// OpenAPI contract (packages/contracts/openapi/thyron-api-v1.yaml).
//
// The attacker is a user of a third tenant X (a government customer with every
// module) holding every customer role there, so no request stops at a role or
// module check before it reaches the record. For every implemented operation
// of the contract:
//   * an operation with path ids is called with ids of real tenant A records
//     (rows of tenant A in the right tables, found or created beforehand) and a
//     body generated from its request schema whose references also point at
//     tenant A: it is refused (403/404, or 400/409/422 before the record is
//     reached) and its answer holds no tenant A data;
//   * a list is read: no tenant A id appears in it;
//   * a write without path ids whose body names a tenant A record is refused,
//     and no write answers with tenant A data;
//   * a staff operation refuses the customer token.
// Operations of the contract that are not implemented yet are skipped and
// counted. Afterwards every tenant A row in every tenant table is exactly as
// before (no write reached tenant A, not even an audit row), and no issued
// token appears in the logs (S-006). Forged X-Workspace-Id headers and tenant
// claims naming tenant A or B are refused.
//
// Tenant A rows that the fixtures do not provide are inserted by the
// superuser with triggers off (session_replication_role = replica); a CHECK
// constraint the generated row cannot meet is dropped for that insert and put
// back NOT VALID straight away. Run it against its own database:
//   THYRON_API_TEST_DB=thyron_api_test_iso npx jest --selectProjects integration --runInBand isolation

let h: Harness;
const http = () => request(h.app.getHttpServer());
const T_X = 'd1000000-0000-0000-0000-000000000000';
const W_X = 'd1000000-0000-0000-0000-00000000d001';
const ATTACKER = 'd1111111-0000-0000-0000-000000000001';
const A_USER = '11111111-0000-0000-0000-000000000001';
const A_ORG = 'a0000000-0000-0000-0000-0000000000a1';
const A_ACCOUNT = 'a0000000-0000-0000-0000-00000000ac01';
const A_CONTENT = 'a0000000-0000-0000-0000-00000000c001';
const A_CONTRACT = 'a0000000-0000-0000-0000-0000000c0001';
const A_LICENCE = 'a0000000-0000-0000-0000-0000000e0001';
const attacker = (extra: Record<string, unknown> = {}) => h.token('idp|attacker', extra);
const MARK = 'isolation-probe';

// ------------------------------------------------------------- tenant A records
/** Which table a path parameter (or body reference) names, by route. */
function tableFor(path: string, param: string): string | null {
  const p = path;
  switch (param) {
    case 'accountId': case 'account_id': return 'accounts.social_accounts';
    case 'contentId': case 'content_id': case 'asset_id': return 'content.assets';
    case 'version_id': case 'content_version_id': return 'content.versions';
    case 'sourceId': return p.startsWith('/intelligence') ? 'intelligence.sources' : 'content.sources';
    case 'requestId': return p.startsWith('/compliance') ? 'compliance.data_subject_requests' : 'editorial.review_requests';
    case 'taskId': return p.startsWith('/intelligence') ? 'intelligence.collection_tasks' : 'ai.tasks';
    case 'exportId': return p.startsWith('/compliance') ? 'commercial.data_export_requests' : 'intelligence.case_exports';
    case 'jobId': return 'publishing.jobs';
    case 'reportId': return 'analytics.reports';
    case 'contractId': case 'contract_id': return 'commercial.contracts';
    case 'licence_id': return 'commercial.licences';
    case 'milestoneId': return 'commercial.contract_milestones';
    case 'termId': return 'intelligence.own_mention_terms';
    case 'authorisationId': case 'authorisation_id': case 'legal_authorisation_id': return 'intelligence.legal_authorisations';
    case 'alertId': return 'intelligence.alerts';
    case 'caseId': case 'case_id': return 'intelligence.cases';
    case 'grantId': return 'intelligence.case_access_grants';
    case 'findingId': return 'intelligence.findings';
    case 'evidenceId': case 'evidence_id': return 'intelligence.evidence_items';
    case 'incidentId': case 'incident_id': return 'intelligence.incidents';
    case 'complianceCaseId': case 'compliance_case_id': return 'compliance.compliance_cases';
    case 'holdId': return 'compliance.legal_holds';
    case 'organisationId': case 'organisation_id': case 'responsible_organisation_id': case 'parent_organisation_id': return 'organisation.organisations';
    case 'workspaceId': case 'workspace_id': return 'organisation.workspaces';
    case 'invitationId': return 'identity.invitations';
    case 'membershipId': return 'identity.memberships';
    case 'collection_task_id': return 'intelligence.collection_tasks';
    case 'meetingId': return 'intelligence.incident_meetings';
    case 'endpointId': return 'events.webhook_endpoints';
    case 'ruleId': return 'organisation.automation_rules';
    case 'unit_id': case 'parent_id': return 'organisation.units';
    case 'level_id': return 'organisation.unit_levels';
    case 'observationId': case 'observation_id': return 'intelligence.observations';
    case 'clusterId': case 'cluster_id': case 'into_cluster_id': return 'intelligence.narrative_clusters';
    case 'signalId': return 'intelligence.coordination_signals';
    case 'watchlistId': return 'intelligence.watchlists';
    case 'entryId': return 'intelligence.watchlist_entries';
    case 'scheduleId': case 'schedule_id': return 'intelligence.on_call_schedules';
    case 'shiftId': return 'intelligence.on_call_shifts';
    case 'policyId': return 'intelligence.escalation_policies';
    case 'savedSearchId': return 'intelligence.saved_searches';
    default: return null;
  }
}
const USER_COLUMNS = /(^|_)(by|user_id|actor_id|investigator|commander_id|owner_id|assignee_id|reviewer_id|requester_id|subject_user_id)$/;
const aIds = new Map<string, string>();   // table -> tenant A id
const relaxed: string[] = [];

async function aRow(table: string): Promise<string> {
  const known = aIds.get(table);
  if (known) return known;
  const [schema, rel] = table.split('.');
  const found = await h.admin.query(`SELECT id::text FROM ${schema}.${rel} WHERE tenant_id = $1 ORDER BY id LIMIT 1`, [T_A]);
  if (found.rows[0]) { aIds.set(table, found.rows[0].id); return found.rows[0].id; }
  const outer = !inReplica;
  if (outer) { await h.admin.query('BEGIN'); await h.admin.query('SET LOCAL session_replication_role = replica'); inReplica = true; }
  try {
    const id = await seedA(table);
    aIds.set(table, id);
    if (outer) await h.admin.query('COMMIT');
    return id;
  } catch (e) {
    if (outer) await h.admin.query('ROLLBACK');
    throw e;
  } finally {
    if (outer) inReplica = false;
  }
}
let inReplica = false;

/** Inserts one tenant A row into table, its references pointing at other tenant A rows. */
async function seedA(table: string): Promise<string> {
  const cols = (await h.admin.query(
    `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AND NOT a.atthasdef AS required, a.atttypmod AS typmod
       FROM pg_attribute a WHERE a.attrelid = $1::regclass AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' AND a.attidentity = ''
      ORDER BY a.attnum`, [table])).rows as { name: string; type: string; required: boolean; typmod: number }[];
  const override = new Map<string, string>();
  const extra = new Set<string>();
  const valueOf = async (c: { name: string; type: string; typmod: number }): Promise<string> => {
    if (override.has(c.name)) return override.get(c.name)!;
    if (c.name === 'tenant_id') return T_A;
    if (c.name === 'workspace_id') return W_A1;
    const ref = c.type === 'uuid' && c.name !== 'id' ? tableFor('', c.name) : null;
    if (ref && ref !== table) return ref === 'organisation.workspaces' ? W_A1 : await aRow(ref);
    if (c.type === 'uuid' && USER_COLUMNS.test(c.name)) return A_USER;
    if (c.type === 'uuid') return randomUUID();
    if (c.type.endsWith('[]')) return '{}';
    if (c.type === 'text' || c.type.startsWith('character varying')) return `${MARK}-${randomUUID().slice(0, 8)}`;
    if (c.type.startsWith('character(')) return 'a'.repeat(Number(/\((\d+)\)/.exec(c.type)![1]));
    if (/^(smallint|integer|bigint|numeric|real|double)/.test(c.type)) return '1';
    if (c.type === 'boolean') return 'false';
    if (c.type === 'date') return new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    if (c.type.startsWith('timestamp')) return new Date(Date.now() + 86_400_000).toISOString();
    if (c.type === 'jsonb' || c.type === 'json') return '{}';
    if (c.type === 'bytea') return '\\x00';
    if (c.type === 'inet') return '192.0.2.1';
    if (c.type === 'interval') return '1 hour';
    throw new Error(`no generated value for ${table}.${c.name} (${c.type})`);
  };
  const isRef = (n: string) => n !== 'id' && (tableFor('', n) !== null || USER_COLUMNS.test(n));
  const dropped: [string, string][] = [];
  try {
    for (let attempt = 0; attempt < 60; attempt++) {
      const use = cols.filter((c) => c.required || extra.has(c.name) || override.has(c.name) || c.name === 'tenant_id' || c.name === 'workspace_id'
        || (isRef(c.name) && c.type === 'uuid'));
      const values: string[] = [];
      for (const c of use) values.push(await valueOf(c));
      const sql = `INSERT INTO ${table} (${use.map((c) => `"${c.name}"`).join(', ')}) VALUES (${use.map((c, i) => `$${i + 1}::${c.type}`).join(', ')}) RETURNING id::text`;
      await h.admin.query('SAVEPOINT seed');
      try {
        const r = await h.admin.query(sql, values);
        await h.admin.query('RELEASE SAVEPOINT seed');
        return r.rows[0].id;
      } catch (e) {
        await h.admin.query('ROLLBACK TO SAVEPOINT seed');
        const err = e as { code?: string; column?: string; constraint?: string; message: string };
        if (err.code === '23502' && err.column && !extra.has(err.column)) { extra.add(err.column); continue; }
        if (err.code === '23514' && err.constraint) {
          const def = (await h.admin.query(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conrelid = $1::regclass AND conname = $2`,
            [table, err.constraint])).rows[0]?.d as string | undefined;
          // An enumeration: take its first value, once; otherwise set the constraint aside for this insert.
          const en = def && (/\(?(\w+) = ANY \(\(?ARRAY\['([^']*)'/.exec(def) ?? /\((\w+) = '([^']*)'::/.exec(def));
          if (en && cols.some((c) => c.name === en[1]) && override.get(en[1]!) !== en[2]) { override.set(en[1]!, en[2]!); continue; }
          if (def) {
            await h.admin.query(`ALTER TABLE ${table} DROP CONSTRAINT "${err.constraint}"`);
            dropped.push([err.constraint, def]);
            relaxed.push(`${table}.${err.constraint}`);
            continue;
          }
        }
        throw new Error(`could not seed ${table}: ${err.code} ${err.message}`);
      }
    }
    throw new Error(`could not seed ${table}: too many attempts`);
  } finally {
    // Put every constraint back, enforced for new rows (NOT VALID only spares the row just made).
    for (const [name, def] of dropped) await h.admin.query(`ALTER TABLE ${table} ADD CONSTRAINT "${name}" ${def} NOT VALID`);
  }
}

/** Every tenant A row of every tenant table, as one digest per table. */
async function snapshotA(): Promise<Record<string, string>> {
  const tables = (await h.admin.query(
    `SELECT n.nspname || '.' || k.relname AS t FROM pg_class k JOIN pg_namespace n ON n.oid = k.relnamespace
       JOIN pg_attribute a ON a.attrelid = k.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
      WHERE k.relkind = 'r' AND pg_get_userbyid(n.nspowner) = 'thyron_owner' ORDER BY 1`)).rows.map((r) => r.t as string);
  const out: Record<string, string> = {};
  for (const t of tables) {
    out[t] = (await h.admin.query(`SELECT count(*) || ':' || md5(COALESCE(string_agg(x::text, '|' ORDER BY x::text), '')) AS d FROM ${t} x WHERE tenant_id = $1`, [T_A])).rows[0].d;
  }
  out['organisation.tenants'] = (await h.admin.query(`SELECT md5(x::text) AS d FROM organisation.tenants x WHERE id = $1`, [T_A])).rows[0].d;
  out['identity.users'] = (await h.admin.query(`SELECT md5(string_agg(x::text, '|' ORDER BY x.id)) AS d FROM identity.users x
    WHERE EXISTS (SELECT 1 FROM identity.memberships m WHERE m.user_id = x.id AND m.tenant_id = $1)`, [T_A])).rows[0].d;
  return out;
}

// ------------------------------------------------------------- request bodies
async function sample(s0: Schema | undefined, name: string, path: string, depth = 0): Promise<unknown> {
  const s = resolve(s0);
  if (depth > 6) return null;
  if (Array.isArray(s.allOf)) {
    const merged: Schema = { type: 'object', properties: {}, required: [] };
    for (const part of s.allOf as Schema[]) {
      const r = resolve(part);
      Object.assign(merged.properties as Schema, r.properties ?? {});
      (merged.required as string[]).push(...((r.required as string[]) ?? []));
    }
    return sample(merged, name, path, depth + 1);
  }
  if (Array.isArray(s.oneOf) || Array.isArray(s.anyOf)) return sample(((s.oneOf ?? s.anyOf) as Schema[])[0], name, path, depth + 1);
  if (s.enum) return (s.enum as unknown[])[0];
  if (s.const !== undefined) return s.const;
  const type = Array.isArray(s.type) ? (s.type as string[]).find((t) => t !== 'null') : s.type;
  if (type === 'object' || s.properties) {
    const out: Record<string, unknown> = {};
    const props = (s.properties ?? {}) as Record<string, Schema>;
    const required = new Set((s.required as string[] | undefined) ?? []);
    // Top level: name every field, so that the request gets past "name a change" and "give one of".
    const all = depth === 0;
    for (const [k, v] of Object.entries(props)) {
      // Required fields, and every reference that can name a tenant A record.
      if (all || required.has(k) || (tableFor(path, k) !== null && resolve(v).format === 'uuid')) out[k] = await sample(v, k, path, depth + 1);
    }
    return out;
  }
  if (type === 'array') {
    const item = await sample(s.items as Schema, name.replace(/s$/, ''), path, depth + 1);
    return Array.from({ length: Math.max(1, Number(s.minItems ?? 1)) }, () => item);
  }
  if (type === 'integer' || type === 'number') return Math.max(Number(s.minimum ?? 1), 1);
  if (type === 'boolean') return false;
  if (type === 'string') {
    switch (s.format) {
      case 'uuid': { const t = tableFor(path, name); return t ? (t === 'organisation.workspaces' ? W_A1 : await aRow(t)) : randomUUID(); }
      case 'date': return new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      case 'date-time': return new Date(Date.now() + 7 * 86_400_000).toISOString();
      case 'email': return 'probe@x.test';
      case 'uri': case 'url': return 'https://example.test/probe';
      default: {
        if (/sha256$/.test(name)) return 'a'.repeat(64);
        if (name === 'language') return 'en';
        if (name === 'state') return 'A'.repeat(43);
        if (name === 'redirect_uri') return 'https://example.test/probe';
        const min = Number(s.minLength ?? 0);
        const max = Number(s.maxLength ?? 200);
        if (typeof s.pattern === 'string' && /^\^\[a-z\]/.test(s.pattern as string)) return 'probe_value';
        return 'Isolation probe text'.padEnd(Math.max(min, 20), '.').slice(0, Math.max(max, 1));
      }
    }
  }
  return null;
}

// ------------------------------------------------------------- leak detection
const forbidden = () => [T_A, W_A1, W_A2, ...new Set(aIds.values()), 'Tenant A Ministry', 'Ministry of Information', MARK];
function leaks(res: request.Response, pathIds: string[] = []): string[] {
  const body = { ...(res.body ?? {}) } as Record<string, unknown>;
  delete body.instance;   // the request path, which holds the ids the caller sent
  const text = JSON.stringify(body) + (typeof res.text === 'string' && !res.type.includes('json') ? res.text : '');
  return forbidden().filter((v) => !pathIds.includes(v) && text.includes(v));
}

const tally = { pathRoutes: 0, refused403or404: 0, refusedBeforeRecord: 0, lists: 0, writes: 0, writesNamingA: 0, staff: 0, credential: 0, skipped: 0, unresolvedParams: 0, requests: 0 };
const failures: string[] = [];
let before: Record<string, string> = {};

beforeAll(async () => {
  h = await startHarness({ staff: true, env: { OAUTH_REDIRECT_URIS: 'https://example.test/probe' } });
  await h.admin.query(`
    INSERT INTO organisation.tenants (id, national_environment_id, tenant_type, edition, legal_name, status) VALUES
      ('${T_X}', 'e0000000-0000-0000-0000-000000000001', 'government', 'national', 'Tenant X', 'active');
    INSERT INTO organisation.organisations (id, tenant_id, organisation_type, legal_name, status) VALUES
      ('d1000000-0000-0000-0000-0000000000d1', '${T_X}', 'ministry', 'X Ministry', 'active');
    INSERT INTO organisation.workspaces (id, tenant_id, organisation_id, name) VALUES ('${W_X}', '${T_X}', 'd1000000-0000-0000-0000-0000000000d1', 'X desk');
    INSERT INTO identity.users (id, external_identity_id, email, display_name) VALUES ('${ATTACKER}', 'idp|attacker', 'attacker@x.test', 'Attacker X');
    INSERT INTO identity.memberships (tenant_id, user_id, workspace_id, role_code)
    SELECT '${T_X}', '${ATTACKER}', CASE WHEN scope = 'workspace' THEN '${W_X}'::uuid END, code FROM identity.roles WHERE scope IN ('tenant', 'workspace');
    INSERT INTO commercial.contracts (id, tenant_id, reference, contract_type, status, approval_authority, approved_by, signed_at, term_start)
    VALUES ('d1000000-0000-0000-0000-0000000c0001', '${T_X}', 'X-MSA-001', 'master_services', 'active', 'commercial_and_legal', 'Commercial and legal', now(), current_date - 1);
    INSERT INTO commercial.licences (id, tenant_id, contract_id, licence_model, edition, licensed_entity, term_months, term_start, term_end)
    VALUES ('d1000000-0000-0000-0000-0000000e0001', '${T_X}', 'd1000000-0000-0000-0000-0000000c0001', 'subscription', 'national', 'X Ministry', 12,
            current_date - 1, (current_date - 1 + interval '12 months')::date);
    INSERT INTO commercial.module_entitlements (tenant_id, licence_id, module_code)
    SELECT '${T_X}', 'd1000000-0000-0000-0000-0000000e0001', code FROM global.service_modules WHERE billing_class <> 'add_on';`);

  // Tenant A: one real row in every table a route or a reference names.
  aIds.set('organisation.organisations', A_ORG);
  aIds.set('accounts.social_accounts', A_ACCOUNT);
  aIds.set('content.assets', A_CONTENT);
  aIds.set('commercial.contracts', A_CONTRACT);
  aIds.set('commercial.licences', A_LICENCE);
  const tables = new Set<string>();
  for (const op of ops) for (const p of op.params) { const t = tableFor(op.path, p); if (t) tables.add(t); }
  for (const t of [...tables].sort()) if (t !== 'organisation.workspaces') await aRow(t);
  // Body references too, so that every tenant A row exists before the snapshot.
  for (const op of ops) if (op.body) await sample(op.body, '', op.path);
  before = await snapshotA();
});
afterAll(async () => { await h?.close(); });

describe('S-001: cross-tenant access through every route of the contract', () => {
  const impl = implementedRoutes();
  const isImplemented = (op: Op) => impl.has(`${op.method} ${shape(op.path)}`);

  it('the contract and the implementation are both found', () => {
    expect(ops.length).toBeGreaterThanOrEqual(190);
    expect(impl.size).toBeGreaterThanOrEqual(150);
  });

  it('refuses tenant A records by id on every route with a path id, and leaks nothing', async () => {
    const token = await attacker();
    for (const op of ops.filter((o) => o.params.length > 0)) {
      if (!isImplemented(op)) { tally.skipped++; continue; }
      const ids: string[] = [];
      let url = op.path;
      for (const p of op.params) {
        const t = tableFor(op.path, p);
        let id: string;
        if (p === 'tenantId') id = T_A;
        else if (t === 'organisation.workspaces') id = W_A1;
        else if (t) id = await aRow(t);
        else { id = randomUUID(); if (!op.staff) tally.unresolvedParams++; }
        ids.push(id);
        url = url.replace(`{${p}}`, id);
      }
      const body = op.body ? await sample(op.body, '', op.path) : undefined;
      let req = (http() as unknown as Record<string, (u: string) => request.Test>)[op.method]!(`/api/v1${url}`)
        .set('Authorization', `Bearer ${token}`).set('X-Workspace-Id', W_X).set('Idempotency-Key', `iso-${randomUUID()}`);
      if (body !== undefined) req = req.send(body as object);
      const res = await req;
      tally.requests++;
      const label = `${op.method.toUpperCase()} ${op.path} -> ${res.status} ${res.body?.code ?? ''}`;
      if (op.staff) {
        tally.staff++;
        if (![401, 403, 404].includes(res.status)) failures.push(`staff route accepted a customer token: ${label}`);
      } else if (op.credential) {
        // A person's token is not the credential these routes need (SCIM token, secret URL, partner sign-in, API key).
        tally.credential++;
        if (![401, 403, 404].includes(res.status)) failures.push(`credential route accepted a person's token: ${label}`);
      } else {
        tally.pathRoutes++;
        if ([403, 404].includes(res.status)) tally.refused403or404++;
        else if ([400, 409, 422].includes(res.status)) tally.refusedBeforeRecord++;
        else failures.push(`not refused: ${label}`);
      }
      const leaked = leaks(res, ids);
      if (leaked.length) failures.push(`tenant A data in the answer: ${label}: ${leaked.join(', ')}`);
    }
    expect(failures).toEqual([]);
    expect(tally.pathRoutes).toBeGreaterThan(70);
  });

  it('never shows tenant A ids in any list, and writes without path ids hold no tenant A data', async () => {
    const token = await attacker();
    for (const op of ops.filter((o) => o.params.length === 0)) {
      if (!isImplemented(op)) { tally.skipped++; continue; }
      if (op.path === '/invitations/accept') continue;   // @SignedIn: covered by S-007 in security-acceptance
      if (op.path === '/intelligence/stream') continue;  // an event stream never ends: its isolation is tested in live.test.ts
      const body = op.body ? await sample(op.body, '', op.path) : undefined;
      let req = (http() as unknown as Record<string, (u: string) => request.Test>)[op.method]!(`/api/v1${op.path}${op.method === 'get' ? '?limit=200' : ''}`)
        .set('Authorization', `Bearer ${token}`).set('X-Workspace-Id', W_X).set('Idempotency-Key', `iso-${randomUUID()}`);
      if (body !== undefined) req = req.send(body as object);
      const res = await req;
      tally.requests++;
      const label = `${op.method.toUpperCase()} ${op.path} -> ${res.status} ${res.body?.code ?? ''}`;
      if (op.staff) {
        tally.staff++;
        if (![401, 403, 404].includes(res.status)) failures.push(`staff route accepted a customer token: ${label}`);
      } else if (op.method === 'get') {
        tally.lists++;
        if (res.status >= 500) failures.push(`server error: ${label}`);
      } else {
        tally.writes++;
        if (res.status >= 500) failures.push(`server error: ${label}`);
        // A write whose body names a tenant A record is refused.
        if (forbidden().some((v) => JSON.stringify(body ?? {}).includes(v))) {
          tally.writesNamingA++;
          if (res.status < 400) failures.push(`a write naming a tenant A record was accepted: ${label}`);
        }
      }
      const leaked = leaks(res);
      if (leaked.length) failures.push(`tenant A data in the answer: ${label}: ${leaked.join(', ')}`);
    }
    expect(failures).toEqual([]);
    expect(tally.lists).toBeGreaterThan(30);
  });

  it('refuses a forged X-Workspace-Id of another tenant, and a token naming another tenant', async () => {
    // Credential routes (M21) take no person's token or workspace header: a SCIM or partner token, a secret URL or an API key names the tenant.
    // `signed_in` routes read no tenant context at all (a former owner's deletion certificates, matched by their sign-in subject; tenant-deletion.test.ts).
    const gets = ops.filter((o) => o.method === 'get' && o.params.length === 0 && !o.staff && !o.credential && isImplemented(o) && !o.roles.includes('signed_in')).map((o) => o.path);
    const cases: [string, Record<string, string>][] = [
      ['attacker naming a tenant A workspace', { Authorization: `Bearer ${await attacker()}`, 'X-Workspace-Id': W_A1 }],
      ['attacker naming a tenant B workspace', { Authorization: `Bearer ${await attacker()}`, 'X-Workspace-Id': W_B1 }],
      ['tenant B member naming a tenant A workspace', { Authorization: `Bearer ${await h.token('idp|b-user')}`, 'X-Workspace-Id': W_A2 }],
      ['attacker whose token names tenant A', { Authorization: `Bearer ${await attacker({ tenant_id: T_A })}`, 'X-Workspace-Id': W_X }],
      ['member of A and B choosing B, naming an A workspace', { Authorization: `Bearer ${await h.token('idp|multi', { tenant_id: T_B })}`, 'X-Workspace-Id': W_A1 }],
    ];
    for (const [who, headers] of cases) {
      for (const p of gets) {
        const res = await http().get(`/api/v1${p}`).set(headers);
        tally.requests++;
        if (res.status !== 403 || !['identity.workspace_not_permitted', 'identity.tenant_not_permitted'].includes(res.body.code)) {
          failures.push(`${who}: GET ${p} -> ${res.status} ${res.body.code}`);
        }
        const leaked = leaks(res);
        if (leaked.length) failures.push(`${who}: GET ${p} leaked ${leaked.join(', ')}`);
      }
    }
    expect(failures).toEqual([]);
    // The refusals are security events, audited in the caller's own tenant and never in tenant A.
    const denied = (await h.admin.query(`SELECT DISTINCT tenant_id::text AS t FROM compliance.audit_events WHERE action = 'identity.context.denied'`)).rows.map((r) => r.t);
    expect(denied).toEqual(expect.arrayContaining([T_X]));
    expect(denied).not.toContain(T_A);
  });

  it('left every tenant A row exactly as it was, and no token reached the logs (S-006)', async () => {
    const after = await snapshotA();
    const changed = Object.keys(before).filter((t) => before[t] !== after[t]);
    expect(changed).toEqual([]);
    const joined = h.logs.join('\n');
    expect(h.issued.filter((t) => joined.includes(t))).toHaveLength(0);
    // eslint-disable-next-line no-console
    console.log(`isolation: ${ops.length} contract operations, ${impl.size} implemented routes; ${tally.requests} requests; `
      + `${tally.pathRoutes} customer routes with path ids (${tally.refused403or404} refused 403/404, ${tally.refusedBeforeRecord} refused 400/409/422 before the record), `
      + `${tally.lists} lists, ${tally.writes} writes without path ids (${tally.writesNamingA} naming tenant A records, all refused), ${tally.staff} staff routes refused; ${tally.skipped} operations not implemented (skipped); `
      + `${tally.unresolvedParams} customer path ids with no tenant A table; ${aIds.size} tenant A tables used; ${Object.keys(before).length} tables compared; `
      + `constraints relaxed while seeding: ${relaxed.length ? relaxed.join(', ') : 'none'}`);
  });

  it('finds tenant A data in tenant A\'s own answers (the leak check is not vacuous)', async () => {
    const own = await http().get(`/api/v1/content/${A_CONTENT}`).set({ Authorization: `Bearer ${await h.token('idp|author')}`, 'X-Workspace-Id': W_A1 }).expect(200);
    expect(leaks(own, [A_CONTENT])).toEqual(expect.arrayContaining([W_A1, A_ORG]));
    const list = await http().get('/api/v1/content').set({ Authorization: `Bearer ${await h.token('idp|author')}`, 'X-Workspace-Id': W_A1 }).expect(200);
    expect(leaks(list)).toEqual(expect.arrayContaining([A_CONTENT]));
  });
});
