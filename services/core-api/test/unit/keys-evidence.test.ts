import { createHash, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryVault } from '../../src/accounts/vault';
import { collectOne, latestRelease } from '../../src/assurance/collectors';
import { recordEvidenceMetrics } from '../../src/assurance/control-evidence.runner';
import { unzip, zip } from '../../src/assurance/zip';
import { loadConfig } from '../../src/config/config';
import { FilesystemEvidenceStore, sha256 } from '../../src/intelligence/evidence-store';
import { KeyRevokedError, KeyServiceUnavailableError, SimulatorKeyService, VaultTransitKeyService } from '../../src/keys/key-service';
import { isSealed, keyringCodec, ProtectedVault, TenantKeyring, type KeyMaterial } from '../../src/keys/keyring';
import { MetricsRegistry } from '../../src/metrics/registry';

// Customer-managed keys and control evidence (M22 B; migrations 0060-0062).
const TENANT = 'a0000000-0000-0000-0000-000000000001';
const OTHER = 'b0000000-0000-0000-0000-000000000002';
const KEY = 'customer-key-1';

/** A customer that uses its own key: the database row (key_material) as the key ring reads it. */
async function customer(service: SimulatorKeyService, opts: { cacheTtlMs?: number } = {}) {
  service.create(KEY);
  const dk = randomBytes(32);
  const w = await service.wrap(KEY, dk);
  dk.fill(0);
  const material: KeyMaterial = { status: 'active', key_service: 'simulator', key_name: KEY, kek_version: w.kekVersion,
    data_keys: [{ version: 1, wrapped_key: w.wrapped, kek_version: w.kekVersion }] };
  const rows = new Map<string, KeyMaterial | null>([[TENANT, material], [OTHER, null]]);
  let t = 0;
  const keyring = new TenantKeyring(async (id) => rows.get(id) ?? null, service, { cacheTtlMs: opts.cacheTtlMs ?? 300_000, materialTtlMs: 0, now: () => t });
  return { material, rows, keyring, advance: (ms: number) => { t += ms; } };
}

describe('tenant key ring (envelope encryption)', () => {
  it('round-trips, binds a sealed value to its customer and place, and leaves customers without a key alone', async () => {
    const { keyring } = await customer(new SimulatorKeyService());
    const plain = Buffer.from('a protected document');
    const sealed = (await keyring.seal(TENANT, plain, 'object:x'))!;
    expect(isSealed(sealed)).toBe(true);
    expect(sealed.includes(plain)).toBe(false);
    expect(await keyring.open(TENANT, sealed, 'object:x')).toEqual(plain);
    await expect(keyring.open(TENANT, sealed, 'object:y')).rejects.toMatchObject({ code: 'keys.revoked' });
    const tampered = Buffer.from(sealed);
    tampered[tampered.length - 1] ^= 1;
    await expect(keyring.open(TENANT, tampered, 'object:x')).rejects.toMatchObject({ status: 423 });
    expect(await keyring.seal(OTHER, plain, 'object:x')).toBeNull();
    expect(await keyring.state(OTHER)).toBe('off');
    expect(await keyring.state(TENANT)).toBe('active');
  });

  it('rotation re-wraps the data keys under the new key version without re-encrypting any data', async () => {
    const service = new SimulatorKeyService();
    const { material, keyring } = await customer(service);
    const sealed = (await keyring.seal(TENANT, Buffer.from('before rotation'), 'object:r'))!;
    const v = await service.rotate(KEY);
    expect(v).toBe(2);
    const re = await service.rewrap(KEY, material.data_keys[0]!.wrapped_key);
    expect(re.kekVersion).toBe(2);
    expect(re.wrapped).not.toBe(material.data_keys[0]!.wrapped_key);
    material.data_keys[0] = { ...material.data_keys[0]!, wrapped_key: re.wrapped, kek_version: 2 };
    material.kek_version = 2;
    keyring.forget(TENANT);
    // The same sealed bytes open: only the wrapping of the data key changed.
    expect((await keyring.open(TENANT, sealed, 'object:r')).toString()).toBe('before rotation');
  });

  it('revocation makes protected data unreadable, to THYRON staff as to anyone, until the customer restores the key', async () => {
    const service = new SimulatorKeyService();
    const { material, keyring, advance } = await customer(service, { cacheTtlMs: 60_000 });
    const plain = Buffer.from('evidence only the customer may unlock');
    const sealed = (await keyring.seal(TENANT, plain, 'object:z'))!;
    const backup = service.backup(KEY);
    await service.revoke(KEY);
    // A process that never held the data key (a THYRON staff member with database and storage access):
    // the database row holds the data key only wrapped, and the key service no longer unwraps it.
    const staff = new TenantKeyring(async () => material, service, { cacheTtlMs: 60_000, materialTtlMs: 0 });
    await expect(staff.open(TENANT, sealed, 'object:z')).rejects.toMatchObject({ status: 423, code: 'keys.revoked' });
    await expect(service.unwrap(KEY, material.data_keys[0]!.wrapped_key)).rejects.toBeInstanceOf(KeyRevokedError);
    // The stored bytes and the wrapped key do not contain the data in clear.
    expect(sealed.includes(plain)).toBe(false);
    expect(Buffer.from(material.data_keys[0]!.wrapped_key).includes(plain)).toBe(false);
    // The process that held the key keeps it at most the cache period.
    advance(60_001);
    await expect(keyring.open(TENANT, sealed, 'object:z')).rejects.toMatchObject({ code: 'keys.revoked' });
    // Once revoked in the database, nothing opens or is written, whatever is cached.
    material.status = 'revoked';
    await expect(keyring.seal(TENANT, plain, 'object:z')).rejects.toMatchObject({ code: 'keys.revoked' });
    // Reversible only by restoring the key.
    service.restore(KEY, backup);
    material.status = 'active';
    keyring.forget(TENANT);
    expect(await keyring.open(TENANT, sealed, 'object:z')).toEqual(plain);
  });

  it('an unreachable key service is 503, not a revocation', async () => {
    const service = new SimulatorKeyService();
    const { keyring } = await customer(service, { cacheTtlMs: 0 });
    const sealed = (await keyring.seal(TENANT, Buffer.from('x'), 'c'))!;
    service.unreachable = true;
    await expect(keyring.open(TENANT, sealed, 'c')).rejects.toMatchObject({ status: 503, code: 'keys.service_unavailable' });
    expect(await service.health()).toBe(false);
  });

  it('a key ring without the customer\'s key service refuses (503 keys.service_not_configured)', async () => {
    const { material } = await customer(new SimulatorKeyService());
    const none = new TenantKeyring(async () => material, null, { cacheTtlMs: 0 });
    await expect(none.seal(TENANT, Buffer.from('x'), 'c')).rejects.toMatchObject({ code: 'keys.service_not_configured' });
  });
});

describe('protected stores', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'thyron-keys-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('evidence objects are sealed on disk, keep their content-hash name, and verify on read', async () => {
    const { keyring, material } = await customer(new SimulatorKeyService());
    const store = new FilesystemEvidenceStore(dir, keyringCodec(keyring));
    const bytes = Buffer.from('screenshot bytes of a capture');
    const o = await store.put(TENANT, bytes);
    expect(o.sha256).toBe(sha256(bytes));
    expect(o.size).toBe(bytes.length);
    const files = await readdir(join(dir, TENANT), { recursive: true });
    const onDisk = await readFile(join(dir, TENANT, files.find((f) => String(f).includes(o.sha256))!.toString()));
    expect(isSealed(onDisk)).toBe(true);
    expect(onDisk.includes(bytes)).toBe(false);
    expect(await store.get(TENANT, o.ref)).toEqual(bytes);
    // Writing the same object again is idempotent.
    expect((await store.put(TENANT, bytes)).sha256).toBe(o.sha256);
    // With the key revoked, the object does not open.
    material.status = 'revoked';
    keyring.forget(TENANT);
    await expect(store.get(TENANT, o.ref)).rejects.toMatchObject({ code: 'keys.revoked' });
  });

  it('objects of a customer without its own key, and objects stored before, are read as they are', async () => {
    const service = new SimulatorKeyService();
    const { keyring, rows } = await customer(service);
    const plainStore = new FilesystemEvidenceStore(dir);
    const before = await plainStore.put(TENANT, Buffer.from('stored before the key was enabled'));
    const store = new FilesystemEvidenceStore(dir, keyringCodec(keyring));
    expect((await store.get(TENANT, before.ref))!.toString()).toBe('stored before the key was enabled');
    rows.set(OTHER, null);
    const o = await store.put(OTHER, Buffer.from('no customer key'));
    expect((await plainStore.get(OTHER, o.ref))!.toString()).toBe('no customer key');
  });

  it('credential secrets of a customer with its own key are kept sealed in the vault', async () => {
    const service = new SimulatorKeyService();
    const { keyring, material } = await customer(service);
    const inner = new MemoryVault();
    const vault = new ProtectedVault(inner, keyring);
    const ref = await vault.put(`tenants/${TENANT}/accounts/1`, { access_token: 'secret-token-value' }, { tenantId: TENANT });
    const raw = inner.raw(ref)!;
    expect(raw.thyron_sealed).toBe('1');
    expect(JSON.stringify(raw)).not.toContain('secret-token-value');
    expect(await vault.get(ref)).toEqual({ access_token: 'secret-token-value' });
    const plainRef = await vault.put('oauth/verifier/1', { verifier: 'v' });
    expect(inner.raw(plainRef)).toEqual({ verifier: 'v' });
    material.status = 'revoked';
    keyring.forget(TENANT);
    await expect(vault.get(ref)).rejects.toMatchObject({ code: 'keys.revoked' });
  });
});

describe('Vault Transit adapter', () => {
  function fakeVault(handler: (method: string, path: string, body: Record<string, unknown> | null) => [number, unknown]) {
    const calls: { method: string; path: string; token: string | null }[] = [];
    const impl = (async (url: string | URL, init?: RequestInit) => {
      const u = new URL(String(url));
      const method = init?.method ?? 'GET';
      calls.push({ method, path: u.pathname, token: (init?.headers as Record<string, string> | undefined)?.['X-Vault-Token'] ?? null });
      const [status, data] = handler(method, u.pathname, init?.body ? JSON.parse(String(init.body)) : null);
      return new Response(data === undefined ? null : JSON.stringify(data), { status });
    }) as typeof fetch;
    return { impl, calls };
  }

  it('wraps, unwraps, rotates, re-wraps and revokes through the transit engine', async () => {
    let latest = 1;
    let deleted = false;
    const { impl, calls } = fakeVault((method, path, body) => {
      if (deleted && !path.endsWith('/config')) return [400, { errors: ['encryption key not found'] }];
      if (path === '/v1/transit/encrypt/key-1') return [200, { data: { ciphertext: `vault:v${latest}:${body!.plaintext}` } }];
      if (path === '/v1/transit/decrypt/key-1') return [200, { data: { plaintext: String(body!.ciphertext).split(':')[2] } }];
      if (path === '/v1/transit/rewrap/key-1') return [200, { data: { ciphertext: `vault:v${latest}:${String(body!.ciphertext).split(':')[2]}` } }];
      if (path === '/v1/transit/keys/key-1/rotate') { latest++; return [204, undefined]; }
      if (path === '/v1/transit/keys/key-1' && method === 'GET') return [200, { data: { latest_version: latest } }];
      if (path === '/v1/transit/keys/key-1/config') return [204, undefined];
      if (path === '/v1/transit/keys/key-1' && method === 'DELETE') { deleted = true; return [204, undefined]; }
      return [404, {}];
    });
    const s = new VaultTransitKeyService('https://vault.test', 'test-token', 'transit', impl);
    const dk = randomBytes(32);
    const w = await s.wrap('key-1', dk);
    expect(w.kekVersion).toBe(1);
    expect(await s.unwrap('key-1', w.wrapped)).toEqual(dk);
    expect(await s.rotate('key-1')).toBe(2);
    expect((await s.rewrap('key-1', w.wrapped)).kekVersion).toBe(2);
    await s.revoke('key-1');
    expect(calls.filter((c) => c.method === 'DELETE')).toHaveLength(1);
    await expect(s.unwrap('key-1', w.wrapped)).rejects.toBeInstanceOf(KeyRevokedError);
    expect(calls.every((c) => c.token === 'test-token')).toBe(true);
  });

  it('treats a network failure or a 5xx as unavailable, never as revoked', async () => {
    const down = new VaultTransitKeyService('https://vault.test', 't', 'transit', (async () => { throw new Error('ECONNREFUSED'); }) as typeof fetch);
    await expect(down.unwrap('key-1', 'vault:v1:x')).rejects.toBeInstanceOf(KeyServiceUnavailableError);
    expect(await down.health()).toBe(false);
    const sealed = new VaultTransitKeyService('https://vault.test', 't', 'transit', (async () => new Response('{}', { status: 503 })) as typeof fetch);
    await expect(sealed.unwrap('key-1', 'vault:v1:x')).rejects.toBeInstanceOf(KeyServiceUnavailableError);
    expect(await sealed.health()).toBe(false);
  });

  it('refuses key names that are not plain names', async () => {
    const s = new VaultTransitKeyService('https://vault.test', 't', 'transit', (async () => new Response('{}')) as typeof fetch);
    await expect(s.wrap('../sys/seal', randomBytes(32))).rejects.toThrow();
  });
});

describe('the simulator on a hosted test site (preset keys and a state file)', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'thyron-keysim-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

  it('has the preset keys from the start, and keeps keys across a restart in a file only its owner reads', async () => {
    const file = join(dir, 'state.json');
    const a = new SimulatorKeyService({ presetKeys: ['xt-key'], stateFile: file });
    expect(await a.health('xt-key')).toBe(true);
    const dk = randomBytes(32);
    const w = await a.wrap('xt-key', dk);
    expect(await a.rotate('xt-key')).toBe(2);
    const b = new SimulatorKeyService({ presetKeys: ['xt-key'], stateFile: file });
    expect((await b.unwrap('xt-key', w.wrapped)).equals(dk)).toBe(true);
    expect((await b.wrap('xt-key', dk)).kekVersion).toBe(2);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it('plays the customer for a preset key: a revocation keeps its backup, and a restore brings it back', async () => {
    const file = join(dir, 'state.json');
    const s = new SimulatorKeyService({ presetKeys: ['xt-key'], stateFile: file });
    const dk = randomBytes(32);
    const w = await s.wrap('xt-key', dk);
    await s.revoke('xt-key');
    await expect(s.unwrap('xt-key', w.wrapped)).rejects.toBeInstanceOf(KeyRevokedError);
    // A restart while revoked: still revoked, and the preset is not created afresh.
    const again = new SimulatorKeyService({ presetKeys: ['xt-key'], stateFile: file });
    await expect(again.unwrap('xt-key', w.wrapped)).rejects.toBeInstanceOf(KeyRevokedError);
    expect(again.restoreFromCustomerBackup('xt-key')).toBe(true);
    expect((await again.unwrap('xt-key', w.wrapped)).equals(dk)).toBe(true);
    expect(again.restoreFromCustomerBackup('xt-key')).toBe(false);
  });

  it('keeps no backup of a key the customer created itself (tests), so a revocation stays final', async () => {
    const s = new SimulatorKeyService();
    s.create('own-key');
    const w = await s.wrap('own-key', randomBytes(32));
    await s.revoke('own-key');
    expect(s.restoreFromCustomerBackup('own-key')).toBe(false);
    await expect(s.unwrap('own-key', w.wrapped)).rejects.toBeInstanceOf(KeyRevokedError);
  });
});

describe('key service configuration', () => {
  const base = { DATABASE_URL: 'postgres://svc@db:5432/thyron', OIDC_ISSUER: 'https://id.test/', OIDC_AUDIENCE: 'thyron-api', OIDC_JWKS_URI: 'https://id.test/jwks' };
  it('has no key service by default', () => {
    expect(loadConfig({ ...base }).KEY_SERVICE).toBeUndefined();
  });
  it('refuses the simulator and a plain-http key service in production', () => {
    const prod = { ...base, NODE_ENV: 'production' };
    expect(() => loadConfig({ ...prod, KEY_SERVICE: 'simulator' })).toThrow(/KEY_SERVICE/);
    expect(() => loadConfig({ ...prod, KEY_SERVICE: 'vault_transit', KEY_SERVICE_ADDR: 'http://vault:8200', KEY_SERVICE_TOKEN: 't', KEY_SERVICE_TRANSIT_MOUNT: 'transit' }))
      .toThrow(/KEY_SERVICE_ADDR/);
  });
  it('takes preset keys and a state file for the simulator only, never in production', () => {
    const sim = loadConfig({ ...base, KEY_SERVICE: 'simulator', KEY_SERVICE_SIMULATOR_KEYS: 'xt-key,other-key', KEY_SERVICE_SIMULATOR_STATE_FILE: '/var/lib/x/keys.json' });
    expect(sim.KEY_SERVICE_SIMULATOR_KEYS).toEqual(['xt-key', 'other-key']);
    expect(() => loadConfig({ ...base, KEY_SERVICE_SIMULATOR_KEYS: 'xt-key' })).toThrow(/KEY_SERVICE_SIMULATOR_KEYS/);
    expect(() => loadConfig({ ...base, KEY_SERVICE: 'simulator', KEY_SERVICE_SIMULATOR_STATE_FILE: 'relative.json' })).toThrow(/KEY_SERVICE_SIMULATOR_STATE_FILE/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', KEY_SERVICE: 'simulator', KEY_SERVICE_SIMULATOR_KEYS: 'xt-key' })).toThrow(/KEY_SERVICE_SIMULATOR_KEYS/);
  });
  it('needs the address, token and mount for Vault Transit', () => {
    expect(() => loadConfig({ ...base, KEY_SERVICE: 'vault_transit' })).toThrow(/KEY_SERVICE_ADDR/);
  });
});

describe('control evidence collectors', () => {
  let dir: string;
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'thyron-evidence-')); });
  afterEach(async () => { await rm(dir, { recursive: true, force: true }); });
  const suite = (id: string, exit = 0, failed = 0) => JSON.stringify({ format: 'thyron.suite-result/1', suite: id, release: '1.2.0', commit: 'abc123',
    started_at: '2026-12-20T10:00:00Z', finished_at: '2026-12-20T10:05:00Z', exit_code: exit, ok_count: 120, failed_count: failed, log_sha256: 'f'.repeat(64) });
  const noDb = {} as never;

  it('finds the newest release by semantic version', async () => {
    for (const r of ['1.2.0', '1.10.0', '1.10.0-rc.1', 'notes']) await mkdir(join(dir, r));
    expect(await latestRelease(dir)).toBe('1.10.0');
    expect(await latestRelease(join(dir, 'absent'))).toBeNull();
  });

  it('records the suites of the latest release with their hashes, and attention when one failed', async () => {
    await mkdir(join(dir, '1.2.0', 'suites'), { recursive: true });
    await writeFile(join(dir, '1.2.0', 'suites', 'database.json'), suite('database'));
    await writeFile(join(dir, '1.2.0', 'suites', 'core-api-integration.json'), suite('core-api-integration'));
    await writeFile(join(dir, '1.2.0', 'suites', 'restore-check.json'), suite('restore-check', 1, 1));
    const rls = await collectOne(noDb, 'rls_tests', { artefactsDir: dir, keyService: null });
    expect(rls.status).toBe('collected');
    expect(rls.source).toBe('artefacts/1.2.0/suites');
    const s = rls.summary.suites as { suite: string; result_sha256: string }[];
    expect(s.map((x) => x.suite)).toEqual(['database', 'core-api-integration']);
    expect(s[0]!.result_sha256).toBe(createHash('sha256').update(suite('database')).digest('hex'));
    expect((await collectOne(noDb, 'restore_tests', { artefactsDir: dir, keyService: null })).status).toBe('attention');
    // A suite that is not there is missing, never invented.
    const policies = await collectOne(noDb, 'policy_checks', { artefactsDir: dir, keyService: null });
    expect(policies).toMatchObject({ status: 'missing', summary: { missing_suites: ['infra-policies'] } });
  });

  it('records missing when no artefact folder is configured', async () => {
    expect(await collectOne(noDb, 'backups', { artefactsDir: null, keyService: null })).toMatchObject({ status: 'missing' });
    expect(await collectOne(noDb, 'rls_tests', { artefactsDir: null, keyService: null })).toMatchObject({ status: 'missing' });
  });

  it('reads the backup report and flags an old or unencrypted backup', async () => {
    await mkdir(join(dir, 'operations'));
    const now = new Date('2026-12-24T12:00:00Z');
    const report = (o: Record<string, unknown>) => writeFile(join(dir, 'operations', 'backup-report.json'), JSON.stringify({ format: 'thyron.backup-report/1',
      status: 'succeeded', encrypted: true, finished_at: '2026-12-24T02:00:00Z', size_bytes: 1024, ...o }));
    await report({});
    expect((await collectOne(noDb, 'backups', { artefactsDir: dir, keyService: null, now: () => now })).status).toBe('collected');
    await report({ finished_at: '2026-12-20T02:00:00Z' });
    expect((await collectOne(noDb, 'backups', { artefactsDir: dir, keyService: null, now: () => now })).status).toBe('attention');
    await report({ encrypted: false });
    expect((await collectOne(noDb, 'backups', { artefactsDir: dir, keyService: null, now: () => now })).status).toBe('attention');
  });

  it('publishes the age of each mechanism\'s latest evidence (THY-MON-63)', () => {
    const m = new MetricsRegistry();
    const now = new Date('2026-12-24T12:00:00Z');
    recordEvidenceMetrics(m, [
      { mechanism: 'audit_chain', max_age_hours: 48, collected_at: new Date('2026-12-24T11:00:00Z'), status: 'collected' },
      { mechanism: 'backups', max_age_hours: 48, collected_at: null, status: null },
    ], now);
    const text = m.render();
    expect(text).toContain('thyron_control_evidence_age_seconds{mechanism="audit_chain"} 3600');
    expect(text).toContain('thyron_control_evidence_max_age_seconds{mechanism="backups"} 172800');
    expect(text).toContain('thyron_control_evidence_never_collected{mechanism="backups"} 1');
  });
});

describe('auditor export zip', () => {
  it('writes a deterministic stored zip that unzips to the same files', () => {
    const at = new Date('2026-12-24T12:00:00Z');
    const files = [{ name: 'INDEX.md', data: Buffer.from('# index\n') }, { name: 'evidence/00000001-audit_chain.json', data: Buffer.from('{}\n') }];
    const a = zip(files, at);
    expect(zip(files, at)).toEqual(a);
    expect(a.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    expect([...unzip(a)].map(([name, data]) => ({ name, data }))).toEqual(files);
  });
});
