/**
 * Workplace suites as connector-registry entries (M21; review item 192):
 * a directory of people (for SCIM-style checks of who should have access)
 * and calendars. Microsoft 365 and Google Workspace are entries only, off
 * until a deployment configures them (WORKPLACE_CONNECTOR_<CODE>_* in the
 * environment, read server-side); nothing calls them by default, and the
 * tests use the simulator only. Neither is preferred: THYRON is
 * provider-neutral, and SCIM 2.0 from any identity provider is the main
 * provisioning path.
 */
export interface DirectoryPerson { externalId: string; userName: string; email: string; displayName: string | null; active: boolean }
export interface WorkplaceConnector {
  readonly code: string;
  readonly name: string;
  readonly capabilities: readonly ('directory' | 'calendar')[];
  listPeople(limit: number): Promise<DirectoryPerson[]>;
}
export interface WorkplaceEntry { code: string; name: string; capabilities: readonly ('directory' | 'calendar')[]; configured: boolean; simulated: boolean }

const CATALOGUE = [
  { code: 'microsoft_365', name: 'Microsoft 365', capabilities: ['directory', 'calendar'] as const },
  { code: 'google_workspace', name: 'Google Workspace', capabilities: ['directory', 'calendar'] as const },
];
const FIELDS = ['BASE_URL', 'TOKEN_URL', 'CLIENT_ID', 'CLIENT_SECRET', 'DIRECTORY_PATH'] as const;

/** An OAuth client-credentials directory read, every address from configuration (no provider address is built in). */
class ConfiguredDirectory implements WorkplaceConnector {
  constructor(readonly code: string, readonly name: string, readonly capabilities: readonly ('directory' | 'calendar')[],
              private readonly s: Record<(typeof FIELDS)[number], string>, private readonly fetchImpl: typeof fetch) {}
  async listPeople(limit: number): Promise<DirectoryPerson[]> {
    const t = await this.fetchImpl(this.s.TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: this.s.CLIENT_ID, client_secret: this.s.CLIENT_SECRET }) });
    if (!t.ok) throw new Error(`${this.code}: token request refused (HTTP ${t.status})`);
    const token = (await t.json() as { access_token: string }).access_token;
    const r = await this.fetchImpl(`${this.s.BASE_URL.replace(/\/$/, '')}${this.s.DIRECTORY_PATH}`, { headers: { authorization: `Bearer ${token}` } });
    if (!r.ok) throw new Error(`${this.code}: directory read refused (HTTP ${r.status})`);
    const j = await r.json() as { value?: Record<string, unknown>[]; users?: Record<string, unknown>[] };
    return (j.value ?? j.users ?? []).slice(0, limit).map((u) => ({
      externalId: String(u.id ?? ''), userName: String(u.userPrincipalName ?? u.primaryEmail ?? ''), email: String(u.mail ?? u.primaryEmail ?? ''),
      displayName: (u.displayName as string | undefined) ?? ((u.name as { fullName?: string } | undefined)?.fullName ?? null),
      active: u.accountEnabled !== false && u.suspended !== true }));
  }
}

export class SimulatedWorkplace implements WorkplaceConnector {
  readonly capabilities = ['directory', 'calendar'] as const;
  constructor(readonly code: string, readonly name: string, private readonly people: DirectoryPerson[] = []) {}
  async listPeople(limit: number) { return this.people.slice(0, limit); }
}

export class WorkplaceRegistry {
  constructor(private readonly connectors: Map<string, WorkplaceConnector>, private readonly simulated = new Set<string>()) {}
  entries(): WorkplaceEntry[] {
    return CATALOGUE.map((c) => ({ ...c, configured: this.connectors.has(c.code), simulated: this.simulated.has(c.code) }));
  }
  get(code: string): WorkplaceConnector | null { return this.connectors.get(code) ?? null; }
}

export const WORKPLACE_CONNECTORS = Symbol('WORKPLACE_CONNECTORS');

export function workplaceFromEnv(env: NodeJS.ProcessEnv, production: boolean, fetchImpl: typeof fetch = fetch): WorkplaceRegistry {
  const out = new Map<string, WorkplaceConnector>();
  const simulated = new Set<string>();
  for (const c of CATALOGUE) {
    const name = (f: string) => `WORKPLACE_CONNECTOR_${c.code.toUpperCase()}_${f}`;
    if (env[name('SIMULATED')] === 'true') {
      if (production) throw new Error(`invalid configuration: ${name('SIMULATED')}: not in production`);
      out.set(c.code, new SimulatedWorkplace(c.code, c.name)); simulated.add(c.code);
      continue;
    }
    const set = FIELDS.filter((f) => env[name(f)]);
    if (set.length === 0) continue;
    if (set.length !== FIELDS.length) throw new Error(`invalid configuration: ${FIELDS.filter((f) => !env[name(f)]).map(name).join(', ')}: needed for ${c.name}`);
    for (const f of ['BASE_URL', 'TOKEN_URL'] as const) {
      if (production && !env[name(f)]!.startsWith('https://')) throw new Error(`invalid configuration: ${name(f)}: must use https in production`);
    }
    out.set(c.code, new ConfiguredDirectory(c.code, c.name, c.capabilities,
      Object.fromEntries(FIELDS.map((f) => [f, env[name(f)]!])) as Record<(typeof FIELDS)[number], string>, fetchImpl));
  }
  return new WorkplaceRegistry(out, simulated);
}
