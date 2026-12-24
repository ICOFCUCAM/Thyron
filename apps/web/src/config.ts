import { readFileSync } from 'node:fs';

/**
 * Build-time settings. Every one is optional and none has a default value:
 *
 *   THYRON_WEB_SITE_URL          the site's public origin (https://…, no path). Enables canonical
 *                                addresses, absolute language alternates, Open Graph addresses and
 *                                sitemap.xml. Unset: no canonical address and no sitemap.
 *   THYRON_WEB_INDEXING          "allow" lets search engines index the site (needs THYRON_WEB_SITE_URL).
 *                                Anything else, or unset: every page says noindex and robots.txt
 *                                disallows everything. Publishing the name before trademark
 *                                clearance is the owner's decision (docs/NAME-CLEARANCE.md, RSK-026).
 *   THYRON_WEB_ENQUIRY_EMAIL     the institutional enquiry address shown on the contact page. Unset:
 *                                the page says enquiries go through the THYRON team and shows no address.
 *   THYRON_WEB_SECURITY_CONTACT  where vulnerabilities are reported (mailto: or https: URL). Set, in a
 *                                production build: /.well-known/security.txt is published and the trust
 *                                and vulnerability disclosure pages name it.
 *   THYRON_WEB_DEPLOYMENT        "production" or "development". A production build needs
 *                                THYRON_WEB_SECURITY_CONTACT (a public site always says where to report a
 *                                vulnerability). Anything but production, or unset: no security.txt and no
 *                                contact, even when one is set; a contact is never invented.
 *   THYRON_WEB_ASSURANCE_SUMMARIES  a file holding the approved public summaries of independent security
 *                                engagements (thyron.assurance-summaries/1, from the staff console's
 *                                security page). Unset or empty: the site shows no engagement at all.
 *   SOURCE_DATE_EPOCH            build time in seconds (reproducible builds); otherwise the clock.
 */

/** An approved public summary of an independent security engagement (penetration test, bug bounty). */
export interface AssuranceSummary {
  kind: 'penetration_test' | 'bug_bounty' | 'other_assessment';
  provider_name: string;
  starts_on: string;
  ends_on: string | null;
  summary_language: string;
  public_summary: string;
}

export interface SiteSettings {
  siteUrl?: string;
  indexing: boolean;
  enquiryEmail?: string;
  /** The security contact; only in a production build. */
  securityContact?: string;
  deployment: 'production' | 'development';
  /** Approved engagement summaries, newest first; empty until there are any. */
  assuranceSummaries: AssuranceSummary[];
  /** Build date (ISO 8601 calendar date). */
  buildDate: string;
}

const ORIGIN_RE = /^(https:\/\/[a-z0-9.-]+(:\d{1,5})?|http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?)$/;
// A deliberately plain address check: one @, no spaces, quotes or angle brackets, a dotted domain.
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/;
const CONTACT_RE = /^(mailto:[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+|https:\/\/[A-Za-z0-9.-]+(\/[A-Za-z0-9._~/%-]*)?)$/;

export class SettingsError extends Error {}

function opt(env: Record<string, string | undefined>, name: string): string | undefined {
  const v = env[name]?.trim();
  return v ? v : undefined;
}

export function readSettings(env: Record<string, string | undefined>, now: Date = new Date()): SiteSettings {
  const siteUrl = opt(env, 'THYRON_WEB_SITE_URL')?.replace(/\/+$/, '');
  if (siteUrl !== undefined && !ORIGIN_RE.test(siteUrl)) {
    throw new SettingsError('THYRON_WEB_SITE_URL must be an https origin without a path (http only for a loopback host)');
  }
  const indexingValue = opt(env, 'THYRON_WEB_INDEXING');
  if (indexingValue !== undefined && indexingValue !== 'allow' && indexingValue !== 'deny') {
    throw new SettingsError('THYRON_WEB_INDEXING must be "allow" or "deny"');
  }
  const indexing = indexingValue === 'allow';
  if (indexing && siteUrl === undefined) {
    throw new SettingsError('THYRON_WEB_INDEXING=allow needs THYRON_WEB_SITE_URL');
  }
  const enquiryEmail = opt(env, 'THYRON_WEB_ENQUIRY_EMAIL');
  if (enquiryEmail !== undefined && !EMAIL_RE.test(enquiryEmail)) {
    throw new SettingsError('THYRON_WEB_ENQUIRY_EMAIL must be a plain e-mail address');
  }
  const securityContact = opt(env, 'THYRON_WEB_SECURITY_CONTACT');
  if (securityContact !== undefined && !CONTACT_RE.test(securityContact)) {
    throw new SettingsError('THYRON_WEB_SECURITY_CONTACT must be a mailto: address or an https: URL');
  }
  const deploymentValue = opt(env, 'THYRON_WEB_DEPLOYMENT');
  if (deploymentValue !== undefined && deploymentValue !== 'production' && deploymentValue !== 'development') {
    throw new SettingsError('THYRON_WEB_DEPLOYMENT must be "production" or "development"');
  }
  const deployment = deploymentValue === 'production' ? 'production' : 'development';
  if (deployment === 'production' && securityContact === undefined) {
    throw new SettingsError('a production build (THYRON_WEB_DEPLOYMENT=production) needs THYRON_WEB_SECURITY_CONTACT');
  }
  const summariesFile = opt(env, 'THYRON_WEB_ASSURANCE_SUMMARIES');
  const assuranceSummaries = summariesFile === undefined ? [] : readSummaries(summariesFile);
  const epoch = opt(env, 'SOURCE_DATE_EPOCH');
  if (epoch !== undefined && !/^\d+$/.test(epoch)) throw new SettingsError('SOURCE_DATE_EPOCH must be whole seconds');
  const when = epoch !== undefined ? new Date(Number(epoch) * 1000) : now;
  return { siteUrl, indexing, enquiryEmail, securityContact: deployment === 'production' ? securityContact : undefined, deployment, assuranceSummaries,
    buildDate: when.toISOString().slice(0, 10) };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const KINDS = new Set(['penetration_test', 'bug_bounty', 'other_assessment']);

/** Reads and checks the approved summaries file (the API's answer or its data). Anything malformed stops the build. */
export function parseSummaries(text: string): AssuranceSummary[] {
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { throw new SettingsError('THYRON_WEB_ASSURANCE_SUMMARIES is not JSON'); }
  const d = (doc as { data?: unknown })?.data ?? doc;
  const o = d as { format?: unknown; summaries?: unknown };
  if (o?.format !== 'thyron.assurance-summaries/1' || !Array.isArray(o.summaries)) {
    throw new SettingsError('THYRON_WEB_ASSURANCE_SUMMARIES must be a thyron.assurance-summaries/1 document');
  }
  const out = o.summaries.map((x: Record<string, unknown>) => {
    const ok = KINDS.has(String(x.kind)) && typeof x.provider_name === 'string' && x.provider_name.trim().length >= 2
      && typeof x.starts_on === 'string' && DATE_RE.test(x.starts_on) && (x.ends_on === null || (typeof x.ends_on === 'string' && DATE_RE.test(x.ends_on)))
      && typeof x.summary_language === 'string' && /^[a-z]{2,3}$/.test(x.summary_language)
      && typeof x.public_summary === 'string' && x.public_summary.trim().length >= 50 && x.public_summary.length <= 4000;
    if (!ok) throw new SettingsError('THYRON_WEB_ASSURANCE_SUMMARIES holds a summary that is not complete');
    return { kind: x.kind, provider_name: (x.provider_name as string).trim(), starts_on: x.starts_on, ends_on: x.ends_on ?? null,
      summary_language: x.summary_language, public_summary: (x.public_summary as string).trim() } as AssuranceSummary;
  });
  return out.sort((a, b) => (b.ends_on ?? b.starts_on).localeCompare(a.ends_on ?? a.starts_on));
}

function readSummaries(file: string): AssuranceSummary[] {
  let text: string;
  try { text = readFileSync(file, 'utf8'); } catch { throw new SettingsError('THYRON_WEB_ASSURANCE_SUMMARIES names a file that cannot be read'); }
  return parseSummaries(text);
}
