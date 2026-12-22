#!/usr/bin/env node
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { buildBundle, verifyBundle, type BundleComponent } from './bundle';
import { tryParseJson } from './canonical';
import { generateSigningKey, keyIdOf, loadPrivateKey, parseTrustedKeys, PURPOSES, TRUSTED_KEYS_FORMAT, type Purpose, type TrustedKey, type TrustedKeys } from './keys';
import { issueLicence, LICENCE_GRACE_DAYS, verifyLicence, type Licence } from './licence';
import { formatSiteReport, verifySite, type KitChecks } from './site';
import { createPublicKey } from 'node:crypto';

/**
 * thyron-release: signed release bundles, offline licence files and the
 * sovereignty verification kit. Exit codes: 0 valid / pass, 1 invalid / fail,
 * 2 usage or unreadable input, 3 needs review (verify-site only).
 */

const USAGE = `thyron-release <command> [options]

  keygen --private FILE --public FILE         create an Ed25519 signing key pair (private file mode 0600)
  trust --keys FILE --public FILE --purposes release,licence [--valid-from TS] [--valid-until TS] [--comment TEXT]
                                              add a public key to a trusted-keys file (created if absent)
  retire --keys FILE --key-id ID [--at TS]    end a key's validity window (rotation): later signatures are refused
  revoke --keys FILE --key-id ID              refuse every signature by a key (compromise)
  bundle build --dir DIR --version V --key FILE [--components FILE] [--created-at TS]
                                              write thyron-release.json and thyron-release.sig.json into DIR
  bundle verify --dir DIR --trusted-keys FILE verify a bundle: signature, and no added, missing or altered file
  licence issue --in FILE --key FILE --out FILE
  licence verify --licence FILE --trusted-keys FILE [--running-version V] [--at TS] [--entity NAME] [--module CODE]
  verify-site --site FILE [--bundle DIR] [--licence FILE] [--trusted-keys FILE] [--running-version V] [--at TS]
                                              check the four sovereignty dimensions on site

  Add --json for machine-readable output.`;

class UsageError extends Error {}

function parseArgs(argv: string[]): { pos: string[]; opt: Record<string, string | true> } {
  const pos: string[] = [];
  const opt: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) opt[a.slice(2)] = true;
      else { opt[a.slice(2)] = next; i++; }
    } else pos.push(a);
  }
  return { pos, opt };
}

const need = (opt: Record<string, string | true>, k: string): string => {
  const v = opt[k];
  if (typeof v !== 'string') throw new UsageError(`--${k} is required`);
  return v;
};

async function readJson(file: string, what: string): Promise<unknown> {
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    throw new UsageError(`cannot read ${what} ${file}`);
  }
  const v = tryParseJson(text);
  if (v === undefined) throw new UsageError(`${what} ${file} is not valid JSON`);
  return v;
}

async function loadTrusted(file: string): Promise<TrustedKeys> {
  const r = parseTrustedKeys(await readJson(file, 'trusted-keys file'));
  if ('errors' in r) throw new UsageError(`the trusted-keys file is invalid:\n  ${r.errors.join('\n  ')}`);
  return r.keys;
}

const timeOpt = (opt: Record<string, string | true>, k: string): Date | undefined => {
  const v = opt[k];
  if (v === undefined) return undefined;
  const d = typeof v === 'string' ? new Date(v) : new Date(NaN);
  if (Number.isNaN(d.getTime())) throw new UsageError(`--${k} must be a date or timestamp`);
  return d;
};

type Out = (s: string) => void;

export async function main(argv: string[], out: Out = (s) => process.stdout.write(s + '\n'), err: Out = (s) => process.stderr.write(s + '\n')): Promise<number> {
  const { pos, opt } = parseArgs(argv);
  const json = opt.json === true;
  const emit = (obj: unknown, text: string) => out(json ? JSON.stringify(obj, null, 2) : text);
  try {
    const [cmd, sub] = pos;
    switch (cmd) {
      case 'keygen': {
        const priv = need(opt, 'private'), pub = need(opt, 'public');
        const k = generateSigningKey();
        await fs.writeFile(priv, k.privateKeyPem, { mode: 0o600, flag: 'wx' }).catch((e: NodeJS.ErrnoException) => {
          throw new UsageError(e.code === 'EEXIST' ? `${priv} exists; refusing to overwrite a key` : `cannot write ${priv}`);
        });
        await fs.writeFile(pub, k.publicKeyPem);
        emit({ key_id: k.keyId }, `key ${k.keyId}\nprivate key: ${priv} (keep it offline)\npublic key:  ${pub}`);
        return 0;
      }
      case 'trust': {
        const file = need(opt, 'keys');
        const pem = await fs.readFile(need(opt, 'public'), 'utf8').catch(() => { throw new UsageError('cannot read the public key'); });
        let keyId: string;
        try { keyId = keyIdOf(createPublicKey(pem)); } catch { throw new UsageError('the public key is not a PEM public key'); }
        const purposes = need(opt, 'purposes').split(',').map((s) => s.trim()) as Purpose[];
        if (!purposes.every((p) => PURPOSES.includes(p))) throw new UsageError(`--purposes must list ${PURPOSES.join(', ')}`);
        const existing = await fs.readFile(file, 'utf8').then((t) => tryParseJson(t), () => ({ format: TRUSTED_KEYS_FORMAT, keys: [] }));
        const doc = existing as TrustedKeys;
        if (!Array.isArray(doc?.keys)) throw new UsageError(`${file} is not a trusted-keys file`);
        if (doc.keys.some((k) => k.key_id === keyId)) throw new UsageError(`key ${keyId} is already trusted`);
        const entry: TrustedKey = {
          key_id: keyId, public_key: pem, purposes,
          valid_from: (timeOpt(opt, 'valid-from') ?? new Date()).toISOString(),
          valid_until: timeOpt(opt, 'valid-until')?.toISOString() ?? null,
          ...(typeof opt.comment === 'string' ? { comment: opt.comment } : {}),
        };
        doc.keys.push(entry);
        const check = parseTrustedKeys(doc);
        if ('errors' in check) throw new UsageError(check.errors.join('; '));
        await fs.writeFile(file, JSON.stringify(doc, null, 2) + '\n');
        emit(entry, `trusted ${keyId} for ${purposes.join(', ')} in ${file}`);
        return 0;
      }
      case 'retire':
      case 'revoke': {
        const file = need(opt, 'keys'), id = need(opt, 'key-id');
        const doc = await loadTrusted(file);
        const k = doc.keys.find((x) => x.key_id === id);
        if (!k) throw new UsageError(`key ${id} is not in ${file}`);
        if (cmd === 'revoke') k.revoked = true;
        else k.valid_until = (timeOpt(opt, 'at') ?? new Date()).toISOString();
        const check = parseTrustedKeys(doc);
        if ('errors' in check) throw new UsageError(check.errors.join('; '));
        await fs.writeFile(file, JSON.stringify(doc, null, 2) + '\n');
        emit(k, cmd === 'revoke' ? `revoked ${id}` : `retired ${id}: signatures from ${k.valid_until} on are refused`);
        return 0;
      }
      case 'bundle': {
        const dir = path.resolve(need(opt, 'dir'));
        if (sub === 'build') {
          const key = loadPrivateKey(await fs.readFile(need(opt, 'key'), 'utf8').catch(() => { throw new UsageError('cannot read the signing key'); }));
          const components = typeof opt.components === 'string' ? (await readJson(opt.components, 'components file')) as BundleComponent[] : [];
          if (!Array.isArray(components)) throw new UsageError('the components file must hold a JSON list');
          const r = await buildBundle(dir, { version: need(opt, 'version'), components, createdAt: timeOpt(opt, 'created-at'), signingKey: key });
          emit({ manifest: r.manifest, signature: r.signature }, `bundle ${r.manifest.version}: ${r.manifest.files.length} files, ${r.manifest.components.length} components, signed by ${r.signature.key_id}`);
          return 0;
        }
        if (sub === 'verify') {
          const r = await verifyBundle(dir, await loadTrusted(need(opt, 'trusted-keys')));
          emit(r, r.valid ? `VALID bundle ${r.version}: ${r.files} files, signed by ${r.keyId} at ${r.signedAt}` : `INVALID bundle:\n  - ${r.problems.join('\n  - ')}`);
          return r.valid ? 0 : 1;
        }
        throw new UsageError('bundle build | bundle verify');
      }
      case 'licence': {
        if (sub === 'issue') {
          const key = loadPrivateKey(await fs.readFile(need(opt, 'key'), 'utf8').catch(() => { throw new UsageError('cannot read the signing key'); }));
          let file;
          try { file = issueLicence((await readJson(need(opt, 'in'), 'licence')) as Licence, key); } catch (e) { if (e instanceof UsageError) throw e; throw new UsageError((e as Error).message); }
          await fs.writeFile(need(opt, 'out'), JSON.stringify(file, null, 2) + '\n');
          emit(file, `issued licence ${file.licence.licence_id} for ${file.licence.licensed_entity}, signed by ${file.signature.key_id}`);
          return 0;
        }
        if (sub === 'verify') {
          const trusted = await loadTrusted(need(opt, 'trusted-keys'));
          const text = await fs.readFile(need(opt, 'licence'), 'utf8').catch(() => { throw new UsageError('cannot read the licence file'); });
          const r = verifyLicence(text, {
            trustedKeys: trusted, at: timeOpt(opt, 'at'),
            runningVersion: typeof opt['running-version'] === 'string' ? opt['running-version'] : undefined,
            licensedEntity: typeof opt.entity === 'string' ? opt.entity : undefined,
            module: typeof opt.module === 'string' ? opt.module : undefined,
          });
          const until = r.validUntil === null ? 'perpetual, never expires'
            : r.validUntil ? (r.inGrace ? `IN GRACE: ${r.warnings.join('; ')}; ${r.daysRemaining} days left` : `valid until ${r.validUntil} (exclusive), then ${LICENCE_GRACE_DAYS} days' grace until ${r.graceUntil}; ${r.daysRemaining} days left in all`) : '';
          emit(r, r.valid ? `VALID licence ${r.licence!.licence_id} for ${r.licence!.licensed_entity}: ${r.licence!.licence_model}, ${r.licence!.edition}; ${until}` : `INVALID licence:\n  - ${r.reasons.join('\n  - ')}`);
          return r.valid ? 0 : 1;
        }
        throw new UsageError('licence issue | licence verify');
      }
      case 'verify-site': {
        const site = await readJson(need(opt, 'site'), 'site description');
        const at = timeOpt(opt, 'at') ?? new Date();
        const kit: KitChecks = {};
        if (opt.bundle !== undefined || opt.licence !== undefined) {
          const trusted = await loadTrusted(need(opt, 'trusted-keys'));
          if (typeof opt.bundle === 'string') kit.bundle = await verifyBundle(path.resolve(opt.bundle), trusted);
          if (typeof opt.licence === 'string') {
            const text = await fs.readFile(opt.licence, 'utf8').catch(() => { throw new UsageError('cannot read the licence file'); });
            const r = verifyLicence(text, { trustedKeys: trusted, at, runningVersion: typeof opt['running-version'] === 'string' ? opt['running-version'] : kit.bundle?.version });
            kit.licence = { valid: r.valid, reasons: r.reasons, warnings: r.warnings, deploymentModel: r.licence?.deployment_model, jurisdictions: r.licence?.jurisdictions };
          }
        }
        const r = verifySite(site, kit, at);
        emit(r, formatSiteReport(r));
        return r.overall === 'pass' ? 0 : r.overall === 'fail' ? 1 : r.overall === 'review' ? 3 : 2;
      }
      default:
        throw new UsageError(cmd ? `unknown command ${cmd}` : 'no command given');
    }
  } catch (e) {
    if (e instanceof UsageError) {
      err(`${e.message}\n\n${USAGE}`);
      return 2;
    }
    err(`error: ${(e as Error).message}`);
    return 2;
  }
}

if (require.main === module) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
