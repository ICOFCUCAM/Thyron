import { canonicalHash, isObject, isTimestamp, tryParseJson } from './canonical';
import type { Signer } from './signer';
import { signPayloadWith, verifySignature, type SignatureEnvelope, type TrustedKeys } from './keys';

/**
 * Signed cancellation lists (ADR-0035). A disconnected site cannot ask THYRON
 * whether a contract was suspended or terminated, so THYRON signs a list of
 * the licences that are, and ships it inside every release bundle and update
 * (and a hybrid site also receives it over its link). The licence check
 * refuses a listed licence from the entry's effective date.
 *
 * Each list is complete (it replaces the previous one) and numbered: a site
 * keeps the highest number it has accepted and refuses an older list, so a
 * customer cannot restore an earlier list to undo a cancellation. A licence
 * is reinstated by a later list that no longer names it.
 */
export const REVOCATION_LIST_FORMAT = 'thyron.licence-revocations/1';
export const REVOCATION_FILE_FORMAT = 'thyron.licence-revocations-file/1';
export const REVOCATION_FILE = 'thyron-revocations.json';
export const REVOCATION_STATUSES = ['suspended', 'terminated'] as const;

export interface RevocationEntry {
  licence_id: string;
  status: (typeof REVOCATION_STATUSES)[number];
  /** When the cancellation takes effect (UTC timestamp). */
  effective_at: string;
  reason: string;
}

export interface RevocationList {
  format: typeof REVOCATION_LIST_FORMAT;
  /** Increases by at least one with every list THYRON issues. */
  sequence: number;
  issued_at: string;
  entries: RevocationEntry[];
}

export interface RevocationFile {
  format: typeof REVOCATION_FILE_FORMAT;
  list: RevocationList;
  signature: SignatureEnvelope;
}

/** Structural checks of a cancellation list. Returns the problems found. */
export function checkRevocationList(input: unknown): string[] {
  if (!isObject(input)) return ['the cancellation list is not a JSON object'];
  const l = input;
  const p: string[] = [];
  if (l.format !== REVOCATION_LIST_FORMAT) p.push(`the cancellation list format must be ${REVOCATION_LIST_FORMAT}`);
  if (typeof l.sequence !== 'number' || !Number.isSafeInteger(l.sequence) || l.sequence < 1) p.push('sequence must be a whole number of at least 1');
  if (!isTimestamp(l.issued_at)) p.push('issued_at must be a UTC timestamp');
  if (!Array.isArray(l.entries)) return [...p, 'entries must be a list'];
  const seen = new Set<string>();
  l.entries.forEach((e: unknown, i: number) => {
    const at = `entries[${i}]`;
    if (!isObject(e)) { p.push(`${at} is not an object`); return; }
    if (typeof e.licence_id !== 'string' || e.licence_id.length === 0) p.push(`${at}: licence_id is required`);
    else if (seen.has(e.licence_id)) p.push(`${at}: licence ${e.licence_id} is listed twice`);
    else seen.add(e.licence_id);
    if (!REVOCATION_STATUSES.includes(e.status as never)) p.push(`${at}: status must be ${REVOCATION_STATUSES.join(' or ')}`);
    if (!isTimestamp(e.effective_at)) p.push(`${at}: effective_at must be a UTC timestamp`);
    if (typeof e.reason !== 'string' || e.reason.trim().length < 3) p.push(`${at}: a reason is required`);
  });
  return p;
}

/** Signs a cancellation list. Throws when it breaks the rules (issuing is THYRON's step). */
export async function issueRevocationList(list: RevocationList, signer: Signer, signedAt: Date = new Date()): Promise<RevocationFile> {
  const problems = checkRevocationList(list);
  if (problems.length) throw new Error(`the cancellation list cannot be issued: ${problems.join('; ')}`);
  return { format: REVOCATION_FILE_FORMAT, list, signature: await signPayloadWith(canonicalHash(list), 'revocation', signer, signedAt) };
}

export interface RevocationCheck {
  valid: boolean;
  problems: string[];
  list?: RevocationList;
  keyId?: string;
}

/**
 * Verifies a cancellation list file offline. `minSequence` is the highest
 * sequence this site has already accepted: an older list is refused.
 * Never throws.
 */
export function verifyRevocationList(file: unknown, trusted: TrustedKeys, opts: { minSequence?: number } = {}): RevocationCheck {
  try {
    const f = typeof file === 'string' ? tryParseJson(file) : file;
    if (!isObject(f)) return { valid: false, problems: ['the cancellation list file is not a JSON object'] };
    if (f.format !== REVOCATION_FILE_FORMAT) return { valid: false, problems: [`the cancellation list file format must be ${REVOCATION_FILE_FORMAT}`] };
    const problems = checkRevocationList(f.list);
    if (problems.length) return { valid: false, problems };
    const sig = verifySignature(f.signature, canonicalHash(f.list), 'revocation', trusted);
    problems.push(...sig.problems);
    const list = f.list as unknown as RevocationList;
    if (opts.minSequence !== undefined && list.sequence < opts.minSequence)
      problems.push(`cancellation list ${list.sequence} is older than list ${opts.minSequence}, already accepted here: an older list cannot replace a newer one`);
    return problems.length ? { valid: false, problems, keyId: sig.keyId } : { valid: true, problems, list, keyId: sig.keyId };
  } catch (e) {
    return { valid: false, problems: [`the cancellation list could not be checked: ${(e as Error).message}`] };
  }
}
