#!/usr/bin/env node
import { signDeletionCertificate, verifyDeletionCertificate } from './deletion-certificate';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { buildBundle, verifyBundle, type BundleComponent } from './bundle';
import { tryParseJson } from './canonical';
import { ed25519PublicKeyFrom, generateSigningKey, keyIdOf, loadPrivateKey, parseTrustedKeys, PURPOSES, TRUSTED_KEYS_FORMAT, type Purpose, type TrustedKey, type TrustedKeys } from './keys';
import { issueLicenceWith, LICENCE_GRACE_DAYS, verifyLicence, type Licence } from './licence';
import { issueRevocationList, REVOCATION_FILE, verifyRevocationList, type RevocationList } from './revocation';
import { commandSigner, fileSigner, pkcs11Signer, SignerError, type Signer } from './signer';
import { formatSiteReport, verifySite, type KitChecks } from './site';
import { describeWeights, signModelPack, verifyModelPack, type ModelPack } from './model-pack';
import { IMAGE_ATTESTATION_FILE, signImageAttestation, verifyBundleImages, verifyImageAttestation, type ImageAttestation } from './image-attestation';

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
  bundle build --dir DIR --version V SIGNER [--components FILE] [--created-at TS]
                                              write thyron-release.json and thyron-release.sig.json into DIR
                                              (put the current thyron-revocations.json in DIR first, so it ships signed)
  bundle verify --dir DIR --trusted-keys FILE [--require-signed-images]
                                              verify a bundle: signature, and no added, missing or altered file; with
                                              --require-signed-images also its signed image attestation (thyron-images.json)
  licence issue --in FILE SIGNER --out FILE
  licence verify --licence FILE --trusted-keys FILE [--revocations FILE [--state FILE]] [--running-version V] [--at TS]
                 [--entity NAME] [--module CODE]
  revocations issue --in FILE SIGNER --out FILE
                                              sign a complete, numbered cancellation list
  revocations verify --list FILE --trusted-keys FILE [--state FILE]
                                              verify a cancellation list; with --state, refuse a list older than the
                                              newest accepted here, and record a newer one
  model-pack sign --in FILE SIGNER --out FILE [--weights DIR]
                                              sign a model pack manifest (thyron.model-pack/1); with --weights, the
                                              weights files and digest are taken from DIR
  model-pack verify --pack FILE --trusted-keys FILE [--weights DIR] [--model NAME] [--at TS]
                                              verify a signed model pack, the weights on disk and the configured model
  images sign --in FILE SIGNER --out FILE [--base DIR]
                                              sign an image attestation (thyron.image-attestation/1: each image digest with
                                              its SBOM and provenance); with --base, file hashes are taken from DIR and checked
  images verify (--attestation FILE [--base DIR] [--release V] | --bundle DIR) --trusted-keys FILE
                                              verify a signed image attestation offline (key trusted for "image"); with
                                              --bundle, the bundle's own attestation against every image component
  certificate sign --in FILE SIGNER --out FILE
                                              sign a customer's deletion certificate (the API's certificate answer, saved
                                              to FILE); its hash must match the one the platform recorded
  certificate verify --certificate FILE --trusted-keys FILE
                                              verify a signed deletion certificate (key trusted for "deletion")
  verify-site --site FILE [--bundle DIR] [--licence FILE] [--revocations FILE] [--state FILE] [--trusted-keys FILE]
              [--running-version V] [--at TS]
                                              check the four sovereignty dimensions on site (a bundle's own
                                              thyron-revocations.json is used when --revocations is not given)

  SIGNER, where the private key is held (production keys never leave an HSM or key service; KEY-CEREMONY.md):
    --pkcs11-module LIB --pkcs11-token LABEL --pkcs11-key-id HEX --pkcs11-pin-env VAR --public FILE
                                              sign inside a PKCS#11 HSM (OpenSC pkcs11-tool); the PIN is read from VAR
    --sign-command '["prog","arg",...]' --public FILE
                                              sign with a key-service or HSM client: data on stdin, signature on stdout
    --key FILE                                a private key file: development and tests only
    --require-hardware                        refuse --key (use on the production signing host)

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

async function signerFrom(opt: Record<string, string | true>, warn: (s: string) => void): Promise<Signer> {
  // An HSM's tools may write the public key as DER or in its PKCS#11 form: always handed on as standard PEM.
  const publicPem = async () => {
    const bytes = await fs.readFile(need(opt, 'public')).catch(() => { throw new UsageError('cannot read the public key (--public)'); });
    try { return ed25519PublicKeyFrom(bytes).export({ format: 'pem', type: 'spki' }).toString(); } catch { throw new UsageError('the public key (--public) is not an Ed25519 public key'); }
  };
  try {
    if (typeof opt['pkcs11-module'] === 'string')
      return pkcs11Signer({ module: opt['pkcs11-module'], tokenLabel: need(opt, 'pkcs11-token'), keyId: need(opt, 'pkcs11-key-id'),
        pinEnv: need(opt, 'pkcs11-pin-env'), publicKeyPem: await publicPem() });
    if (typeof opt['sign-command'] === 'string') {
      const command = tryParseJson(opt['sign-command']);
      if (!Array.isArray(command) || !command.every((c) => typeof c === 'string')) throw new UsageError('--sign-command must be a JSON list of strings');
      return commandSigner({ command, publicKeyPem: await publicPem() });
    }
    if (typeof opt.key === 'string') {
      if (opt['require-hardware'] === true) throw new UsageError('--require-hardware refuses a key file: sign with --pkcs11-module or --sign-command');
      const key = loadPrivateKey(await fs.readFile(opt.key, 'utf8').catch(() => { throw new UsageError('cannot read the signing key'); }));
      warn('warning: signing with a key file; production keys are held in an HSM or key service (KEY-CEREMONY.md)');
      return fileSigner(key);
    }
  } catch (e) {
    if (e instanceof SignerError) throw new UsageError(e.message);
    throw e;
  }
  throw new UsageError('a signer is required: --pkcs11-module ..., --sign-command ... or --key FILE');
}

/** The highest cancellation list sequence accepted on this site, kept in a small state file. */
async function readState(file: string | undefined): Promise<number | undefined> {
  if (file === undefined) return undefined;
  const t = await fs.readFile(file, 'utf8').catch(() => undefined);
  if (t === undefined) return undefined;
  const v = tryParseJson(t) as { highest_revocation_sequence?: unknown } | undefined;
  if (typeof v?.highest_revocation_sequence !== 'number') throw new UsageError(`the state file ${file} is not valid`);
  return v.highest_revocation_sequence;
}

async function loadRevocations(opt: Record<string, string | true>, file: string, trusted: TrustedKeys): Promise<RevocationList> {
  const state = typeof opt.state === 'string' ? opt.state : undefined;
  const min = await readState(state);
  const text = await fs.readFile(file, 'utf8').catch(() => { throw new UsageError(`cannot read the cancellation list ${file}`); });
  const r = verifyRevocationList(text, trusted, { minSequence: min });
  if (!r.valid) throw new RevocationRefused(r.problems);
  if (state !== undefined && (min === undefined || r.list!.sequence > min))
    await fs.writeFile(state, JSON.stringify({ highest_revocation_sequence: r.list!.sequence }, null, 2) + '\n');
  return r.list!;
}

class RevocationRefused extends Error {
  constructor(readonly problems: string[]) { super(problems.join('; ')); }
}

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
        const bytes = await fs.readFile(need(opt, 'public')).catch(() => { throw new UsageError('cannot read the public key'); });
        let keyId: string;
        let pem: string;
        try {
          const k = ed25519PublicKeyFrom(bytes);
          keyId = keyIdOf(k);
          pem = k.export({ format: 'pem', type: 'spki' }).toString();
        } catch { throw new UsageError('the public key is not an Ed25519 public key'); }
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
          const signer = await signerFrom(opt, err);
          const components = typeof opt.components === 'string' ? (await readJson(opt.components, 'components file')) as BundleComponent[] : [];
          if (!Array.isArray(components)) throw new UsageError('the components file must hold a JSON list');
          const r = await buildBundle(dir, { version: need(opt, 'version'), components, createdAt: timeOpt(opt, 'created-at'), signer });
          emit({ manifest: r.manifest, signature: r.signature }, `bundle ${r.manifest.version}: ${r.manifest.files.length} files, ${r.manifest.components.length} components, signed by ${r.signature.key_id}`);
          return 0;
        }
        if (sub === 'verify') {
          const trusted = await loadTrusted(need(opt, 'trusted-keys'));
          const r = await verifyBundle(dir, trusted);
          if (opt['require-signed-images'] === true && r.valid) {
            const im = await verifyBundleImages(dir, trusted);
            const out = { ...r, valid: im.valid, problems: im.problems, images: im };
            emit(out, im.valid ? `VALID bundle ${r.version}: ${r.files} files, signed by ${r.keyId} at ${r.signedAt}; ${im.images!.length} images signed with SBOM and provenance (${im.keyId})`
              : `INVALID bundle images:\n  - ${im.problems.join('\n  - ')}`);
            return im.valid ? 0 : 1;
          }
          emit(r, r.valid ? `VALID bundle ${r.version}: ${r.files} files, signed by ${r.keyId} at ${r.signedAt}` : `INVALID bundle:\n  - ${r.problems.join('\n  - ')}`);
          return r.valid ? 0 : 1;
        }
        throw new UsageError('bundle build | bundle verify');
      }
      case 'licence': {
        if (sub === 'issue') {
          const signer = await signerFrom(opt, err);
          let file;
          try { file = await issueLicenceWith((await readJson(need(opt, 'in'), 'licence')) as Licence, signer); } catch (e) { if (e instanceof UsageError) throw e; throw new UsageError((e as Error).message); }
          await fs.writeFile(need(opt, 'out'), JSON.stringify(file, null, 2) + '\n');
          emit(file, `issued licence ${file.licence.licence_id} for ${file.licence.licensed_entity}, signed by ${file.signature.key_id}`);
          return 0;
        }
        if (sub === 'verify') {
          const trusted = await loadTrusted(need(opt, 'trusted-keys'));
          const text = await fs.readFile(need(opt, 'licence'), 'utf8').catch(() => { throw new UsageError('cannot read the licence file'); });
          const revocations = typeof opt.revocations === 'string' ? await loadRevocations(opt, opt.revocations, trusted) : undefined;
          const r = verifyLicence(text, {
            trustedKeys: trusted, at: timeOpt(opt, 'at'), revocations,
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
      case 'revocations': {
        if (sub === 'issue') {
          const signer = await signerFrom(opt, err);
          let file;
          try { file = await issueRevocationList((await readJson(need(opt, 'in'), 'cancellation list')) as RevocationList, signer); } catch (e) { if (e instanceof UsageError) throw e; throw new UsageError((e as Error).message); }
          await fs.writeFile(need(opt, 'out'), JSON.stringify(file, null, 2) + '\n');
          emit(file, `issued cancellation list ${file.list.sequence}: ${file.list.entries.length} licences, signed by ${file.signature.key_id}`);
          return 0;
        }
        if (sub === 'verify') {
          const list = await loadRevocations(opt, need(opt, 'list'), await loadTrusted(need(opt, 'trusted-keys')));
          emit(list, `VALID cancellation list ${list.sequence} of ${list.issued_at}: ${list.entries.length} licences`);
          return 0;
        }
        throw new UsageError('revocations issue | revocations verify');
      }
      case 'model-pack': {
        if (sub === 'sign') {
          const signer = await signerFrom(opt, err);
          const pack = (await readJson(need(opt, 'in'), 'model pack')) as ModelPack;
          if (typeof opt.weights === 'string') {
            if (typeof pack !== 'object' || pack === null || Array.isArray(pack)) throw new UsageError('the model pack must be a JSON object');
            try { pack.weights = await describeWeights(path.resolve(opt.weights)); } catch (e) { throw new UsageError(`cannot describe the weights: ${(e as Error).message}`); }
          }
          let file;
          try { file = await signModelPack(pack, signer); } catch (e) { throw new UsageError((e as Error).message); }
          await fs.writeFile(need(opt, 'out'), JSON.stringify(file, null, 2) + '\n');
          emit(file, `signed model pack for ${file.pack.model.name} ${file.pack.model.version}: ${file.pack.weights.files.length} weights files, ${file.pack.weights.digest}, signed by ${file.signature.key_id}`);
          return 0;
        }
        if (sub === 'verify') {
          const trusted = await loadTrusted(need(opt, 'trusted-keys'));
          const text = await fs.readFile(need(opt, 'pack'), 'utf8').catch(() => { throw new UsageError('cannot read the model pack file'); });
          const r = await verifyModelPack(text, { trustedKeys: trusted, at: timeOpt(opt, 'at'),
            weightsDir: typeof opt.weights === 'string' ? path.resolve(opt.weights) : undefined,
            configuredModel: typeof opt.model === 'string' ? opt.model : undefined });
          emit(r, r.valid
            ? `VALID model pack for ${r.pack!.model.name} ${r.pack!.model.version}: ${r.pack!.weights.digest}${r.weightsChecked ? `, all ${r.pack!.weights.files.length} weights files match` : ' (weights not checked: pass --weights)'}; approved by ${r.pack!.approved_by.map((a) => `${a.name} (${a.role})`).join(', ')}; signed by ${r.keyId}`
            : `INVALID model pack:\n  - ${r.problems.join('\n  - ')}`);
          return r.valid ? 0 : 1;
        }
        throw new UsageError('model-pack sign | model-pack verify');
      }
      case 'images': {
        if (sub === 'sign') {
          const signer = await signerFrom(opt, err);
          const att = (await readJson(need(opt, 'in'), 'image attestation')) as ImageAttestation;
          let file;
          try { file = await signImageAttestation(att, signer, { baseDir: typeof opt.base === 'string' ? path.resolve(opt.base) : undefined }); }
          catch (e) { throw new UsageError((e as Error).message); }
          await fs.writeFile(need(opt, 'out'), JSON.stringify(file, null, 2) + '\n');
          emit(file, `signed image attestation for release ${file.attestation.release}: ${file.attestation.images.map((i) => `${i.name}@${i.digest.slice(0, 19)}...`).join(', ')}; signed by ${file.signature.key_id}`);
          return 0;
        }
        if (sub === 'verify') {
          const trusted = await loadTrusted(need(opt, 'trusted-keys'));
          if (typeof opt.bundle === 'string') {
            const r = await verifyBundleImages(path.resolve(opt.bundle), trusted);
            emit(r, r.valid ? `VALID images: ${r.images!.map((i) => `${i.name}@${i.digest}`).join(', ')}; signed by ${r.keyId}`
              : `${r.present ? 'INVALID' : 'UNSIGNED'} images:\n  - ${r.problems.join('\n  - ')}`);
            return r.valid ? 0 : 1;
          }
          const text = await fs.readFile(need(opt, 'attestation'), 'utf8').catch(() => { throw new UsageError('cannot read the image attestation file'); });
          const r = await verifyImageAttestation(text, { trustedKeys: trusted, baseDir: typeof opt.base === 'string' ? path.resolve(opt.base) : undefined,
            release: typeof opt.release === 'string' ? opt.release : undefined });
          emit(r, r.valid ? `VALID image attestation for release ${r.attestation!.release}: ${r.attestation!.images.length} images${r.filesChecked ? ', every file matches' : ' (files not checked: pass --base)'}; signed by ${r.keyId}`
            : `INVALID image attestation:\n  - ${r.problems.join('\n  - ')}`);
          return r.valid ? 0 : 1;
        }
        throw new UsageError('images sign | images verify');
      }
      case 'certificate': {
        if (sub === 'sign') {
          const signer = await signerFrom(opt, err);
          let file;
          try { file = await signDeletionCertificate(await readJson(need(opt, 'in'), 'deletion certificate'), signer); } catch (e) { if (e instanceof UsageError) throw e; throw new UsageError((e as Error).message); }
          await fs.writeFile(need(opt, 'out'), JSON.stringify(file, null, 2) + '\n', { flag: 'wx' }).catch((e: NodeJS.ErrnoException) => {
            throw new UsageError(e.code === 'EEXIST' ? `${String(opt.out)} exists; refusing to overwrite a signed certificate` : `cannot write ${String(opt.out)}`);
          });
          emit(file, `signed deletion certificate ${String(file.certificate.deletion_id)} (sha256 ${file.certificate_sha256}), signed by ${file.signature.key_id}`);
          return 0;
        }
        if (sub === 'verify') {
          const trusted = await loadTrusted(need(opt, 'trusted-keys'));
          const text = await fs.readFile(need(opt, 'certificate'), 'utf8').catch(() => { throw new UsageError('cannot read the certificate file'); });
          const r = verifyDeletionCertificate(text, trusted);
          const c = r.certificate;
          emit(r, r.valid ? `VALID deletion certificate ${String(c!.deletion_id)} for customer ${String(c!.tenant_id)}, issued ${String(c!.issued_at)}, signed by ${r.keyId}`
            : `INVALID deletion certificate:\n  - ${r.problems.join('\n  - ')}`);
          return r.valid ? 0 : 1;
        }
        throw new UsageError('certificate sign | certificate verify');
      }
      case 'verify-site': {
        const site = await readJson(need(opt, 'site'), 'site description');
        const at = timeOpt(opt, 'at') ?? new Date();
        const kit: KitChecks = {};
        if (opt.bundle !== undefined || opt.licence !== undefined) {
          const trusted = await loadTrusted(need(opt, 'trusted-keys'));
          if (typeof opt.bundle === 'string') {
            const b = path.resolve(opt.bundle);
            const verified = await verifyBundle(b, trusted);
            kit.bundle = verified;
            // Signed images (M15): checked when the bundle carries images or an image attestation.
            const carriesImages = (verified.components ?? []).some((c) => c.kind === 'image')
              || await fs.access(path.join(b, IMAGE_ATTESTATION_FILE)).then(() => true, () => false);
            if (verified.valid && carriesImages) kit.images = await verifyBundleImages(b, trusted);
          }
          if (typeof opt.licence === 'string') {
            const text = await fs.readFile(opt.licence, 'utf8').catch(() => { throw new UsageError('cannot read the licence file'); });
            const listFile = typeof opt.revocations === 'string' ? opt.revocations
              : typeof opt.bundle === 'string' && kit.bundle?.valid ? await fs.access(path.join(path.resolve(opt.bundle), REVOCATION_FILE)).then(() => path.join(path.resolve(opt.bundle as string), REVOCATION_FILE), () => undefined) : undefined;
            const revocations = listFile ? await loadRevocations(opt, listFile, trusted) : undefined;
            const r = verifyLicence(text, { trustedKeys: trusted, at, revocations, runningVersion: typeof opt['running-version'] === 'string' ? opt['running-version'] : kit.bundle?.version });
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
    if (e instanceof RevocationRefused) {
      err(`INVALID cancellation list:\n  - ${e.problems.join('\n  - ')}`);
      return 1;
    }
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
