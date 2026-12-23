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
 *   THYRON_WEB_SECURITY_CONTACT  where vulnerabilities are reported (mailto: or https: URL). Set:
 *                                /.well-known/security.txt is published and the trust page names it.
 *   SOURCE_DATE_EPOCH            build time in seconds (reproducible builds); otherwise the clock.
 */

export interface SiteSettings {
  siteUrl?: string;
  indexing: boolean;
  enquiryEmail?: string;
  securityContact?: string;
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
  const epoch = opt(env, 'SOURCE_DATE_EPOCH');
  if (epoch !== undefined && !/^\d+$/.test(epoch)) throw new SettingsError('SOURCE_DATE_EPOCH must be whole seconds');
  const when = epoch !== undefined ? new Date(Number(epoch) * 1000) : now;
  return { siteUrl, indexing, enquiryEmail, securityContact, buildDate: when.toISOString().slice(0, 10) };
}
