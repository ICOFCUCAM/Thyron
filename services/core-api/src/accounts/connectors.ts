import { ConnectorRegistry, OAuthConnector, type OAuthConnectorConfig, type PublishingConfig, type SocialConnector } from './connector-core';
import { connectorForProfile, findProfile, type PlatformProfile } from './platforms';

export * from './connector-core';

const ENDPOINTS = ['AUTHORIZE_URL', 'TOKEN_URL', 'REVOKE_URL', 'PROFILE_URL', 'PUBLISH_URL', 'LOOKUP_URL', 'DELETE_URL'] as const;
const FIELDS = ['AUTHORIZE_URL', 'TOKEN_URL', 'REVOKE_URL', 'PROFILE_URL', 'PROFILE_ID_FIELD', 'PROFILE_NAME_FIELD', 'CLIENT_ID', 'CLIENT_SECRET',
  'SCOPES', 'CLIENT_ID_PARAM', 'PUBLISH_URL', 'PUBLISH_TEXT_FIELD', 'PUBLISH_ID_FIELD', 'PUBLISH_URL_FIELD', 'LOOKUP_URL', 'DELETE_URL', 'MAX_TEXT_LENGTH',
  'PROFILE', 'API_VERSION', 'SANDBOX_BASE_URL', 'VISIBILITY'] as const;
type Settings = Partial<Record<(typeof FIELDS)[number], string>>;

/** Settings for tests only: shorter polling of media processing. */
export interface ConnectorTestSettings { pollIntervalMs?: number; maxPolls?: number }

/**
 * Reads connector settings from CONNECTOR_<PLATFORM>_<FIELD> variables, for
 * example CONNECTOR_LINKEDIN_TOKEN_URL. A platform is configured only when
 * its settings are present: either every endpoint by hand (the generic
 * connector), or a platform profile (CONNECTOR_<PLATFORM>_PROFILE, see
 * platforms/profiles.ts) with THYRON's client id and secret. Nothing is
 * configured by default. Errors name the setting, never a value.
 */
export function connectorsFromEnv(env: NodeJS.ProcessEnv, production: boolean, fetchImpl: typeof fetch = fetch,
                                  test: ConnectorTestSettings = {}): ConnectorRegistry {
  const byPlatform = new Map<string, Settings>();
  for (const [k, v] of Object.entries(env)) {
    const m = /^CONNECTOR_([A-Z][A-Z0-9]{0,30})_([A-Z_]+)$/.exec(k);
    if (!m || v === undefined || v === '') continue;
    // PROFILE_ID_FIELD and PROFILE_NAME_FIELD would otherwise read as platform ..._PROFILE.
    const field = m[2] as (typeof FIELDS)[number];
    if (!FIELDS.includes(field)) throw new Error(`invalid configuration: ${k}: unknown connector setting`);
    const p = m[1]!.toLowerCase();
    byPlatform.set(p, { ...byPlatform.get(p), [field]: v });
  }
  const out = new Map<string, SocialConnector>();
  for (const [p, c] of byPlatform) {
    const name = (f: string) => `CONNECTOR_${p.toUpperCase()}_${f}`;
    out.set(p, c.PROFILE ? fromProfile(p, c, name, production, fetchImpl, test) : fromSettings(p, c, name, production, fetchImpl));
  }
  return new ConnectorRegistry(out);
}

function fromSettings(p: string, c: Settings, name: (f: string) => string, production: boolean, fetchImpl: typeof fetch): SocialConnector {
  for (const req of ['AUTHORIZE_URL', 'TOKEN_URL', 'CLIENT_ID', 'CLIENT_SECRET'] as const) {
    if (!c[req]) throw new Error(`invalid configuration: ${name(req)}: required for the ${p} connector`);
  }
  for (const f of ['API_VERSION', 'SANDBOX_BASE_URL', 'VISIBILITY'] as const) {
    if (c[f]) throw new Error(`invalid configuration: ${name(f)}: needs ${name('PROFILE')}`);
  }
  for (const u of ENDPOINTS) {
    const v = c[u];
    if (v === undefined) continue;
    let parsed: URL;
    try { parsed = new URL(v.replace('{key}', 'k').replace('{id}', 'i')); } catch { throw new Error(`invalid configuration: ${name(u)}: must be a URL`); }
    if (production && parsed.protocol !== 'https:') throw new Error(`invalid configuration: ${name(u)}: must use https in production`);
  }
  return new OAuthConnector(p, {
    authorizeUrl: c.AUTHORIZE_URL!, tokenUrl: c.TOKEN_URL!, revokeUrl: c.REVOKE_URL, profileUrl: c.PROFILE_URL,
    profileIdField: c.PROFILE_ID_FIELD ?? 'id', profileNameField: c.PROFILE_NAME_FIELD,
    clientId: c.CLIENT_ID!, clientSecret: c.CLIENT_SECRET!, defaultScopes: (c.SCOPES ?? '').split(/[ ,]+/).filter(Boolean),
    clientIdParam: c.CLIENT_ID_PARAM ?? 'client_id',
    publishing: publishingConfig(p, c),
  }, fetchImpl);
}

/**
 * A connector from a platform profile. The profile's endpoints are the
 * platform's own and cannot be edited one by one; outside production they
 * can be pointed at a simulator (SANDBOX_BASE_URL replaces every endpoint's
 * scheme and host). The scopes may be narrowed to those the platform
 * approved, never widened beyond the profile's.
 */
function fromProfile(p: string, c: Settings, name: (f: string) => string, production: boolean, fetchImpl: typeof fetch,
                     test: ConnectorTestSettings): SocialConnector {
  const profile: PlatformProfile | undefined = findProfile(c.PROFILE!);
  if (!profile) throw new Error(`invalid configuration: ${name('PROFILE')}: no such platform profile`);
  if (profile.platformCode !== p) throw new Error(`invalid configuration: ${name('PROFILE')}: the profile is for the ${profile.platformCode} platform`);
  for (const req of ['CLIENT_ID', 'CLIENT_SECRET'] as const) {
    if (!c[req]) throw new Error(`invalid configuration: ${name(req)}: required for the ${p} connector`);
  }
  for (const f of [...ENDPOINTS, 'PROFILE_ID_FIELD', 'PROFILE_NAME_FIELD', 'CLIENT_ID_PARAM', 'PUBLISH_TEXT_FIELD', 'PUBLISH_ID_FIELD', 'PUBLISH_URL_FIELD'] as const) {
    if (c[f]) throw new Error(`invalid configuration: ${name(f)}: set by the ${profile.id} profile`);
  }
  const all = [profile.oauth.authorizeUrl, profile.oauth.tokenUrl, profile.oauth.revokeUrl, profile.oauth.profileUrl, profile.publishing?.publishUrl,
    profile.publishing?.recentLookup?.url, profile.publishing?.deleteUrl, profile.publishing?.lookupUrl].filter((x): x is string => !!x);
  const versioned = all.some((u) => u.includes('{version}')) || profile.adapter === 'linkedin';
  if (versioned) {
    if (!c.API_VERSION) throw new Error(`invalid configuration: ${name('API_VERSION')}: required for the ${profile.id} profile (the version THYRON's registration uses)`);
    if (profile.versionPattern && !new RegExp(profile.versionPattern).test(c.API_VERSION)) {
      throw new Error(`invalid configuration: ${name('API_VERSION')}: not a version of this platform's API`);
    }
  } else if (c.API_VERSION) throw new Error(`invalid configuration: ${name('API_VERSION')}: the ${profile.id} profile is not versioned`);
  let sandbox: string | null = null;
  if (c.SANDBOX_BASE_URL) {
    if (production) throw new Error(`invalid configuration: ${name('SANDBOX_BASE_URL')}: not allowed in production`);
    try { sandbox = new URL(c.SANDBOX_BASE_URL).origin; } catch { throw new Error(`invalid configuration: ${name('SANDBOX_BASE_URL')}: must be a URL`); }
  }
  const url = (u: string | undefined) => {
    if (u === undefined) return undefined;
    const v = u.split('{version}').join(c.API_VERSION ?? '');
    return sandbox ? v.replace(/^https:\/\/[^/]+/, sandbox) : v;
  };
  let scopes = profile.oauth.scopes;
  if (c.SCOPES) {
    const asked = c.SCOPES.split(/[ ,]+/).filter(Boolean);
    const extra = asked.filter((s) => !profile.oauth.scopes.includes(s));
    if (extra.length) throw new Error(`invalid configuration: ${name('SCOPES')}: not in the ${profile.id} profile`);
    scopes = asked;
  }
  const visibilities = profile.options?.visibilities;
  if (c.VISIBILITY && !(Array.isArray(visibilities) && visibilities.includes(c.VISIBILITY))) {
    throw new Error(`invalid configuration: ${name('VISIBILITY')}: not a visibility of this platform`);
  }
  let publishing: PublishingConfig | undefined;
  if (profile.publishing) {
    const pp = profile.publishing;
    let max = pp.maxTextLength;
    if (c.MAX_TEXT_LENGTH) {
      max = Number(c.MAX_TEXT_LENGTH);
      if (!Number.isInteger(max) || max < 1 || max > (pp.maxTextLength ?? 1_000_000)) {
        throw new Error(`invalid configuration: ${name('MAX_TEXT_LENGTH')}: must be a whole number from 1 to the platform's limit`);
      }
    }
    publishing = { ...pp, publishUrl: url(pp.publishUrl)!, lookupUrl: url(pp.lookupUrl), deleteUrl: url(pp.deleteUrl), maxTextLength: max,
      recentLookup: pp.recentLookup ? { ...pp.recentLookup, url: url(pp.recentLookup.url)! } : undefined,
      interactions: pp.interactions ? { ...pp.interactions, url: url(pp.interactions.url)! } : undefined };
  } else if (c.MAX_TEXT_LENGTH) throw new Error(`invalid configuration: ${name('MAX_TEXT_LENGTH')}: the ${profile.id} profile does not publish`);
  const cfg: OAuthConnectorConfig = {
    authorizeUrl: url(profile.oauth.authorizeUrl)!, tokenUrl: url(profile.oauth.tokenUrl)!, revokeUrl: url(profile.oauth.revokeUrl),
    profileUrl: url(profile.oauth.profileUrl), profileIdField: profile.oauth.profileIdField, profileNameField: profile.oauth.profileNameField,
    clientId: c.CLIENT_ID!, clientSecret: c.CLIENT_SECRET!, defaultScopes: scopes, clientIdParam: profile.oauth.clientIdParam,
    clientAuth: profile.oauth.clientAuth, scopeSeparator: profile.oauth.scopeSeparator, authorizeParams: profile.oauth.authorizeParams, publishing,
  };
  return connectorForProfile(p, profile, cfg, { version: c.API_VERSION, visibility: c.VISIBILITY, allowHttpMedia: sandbox !== null && !production,
    pollIntervalMs: test.pollIntervalMs, maxPolls: test.maxPolls }, fetchImpl);
}

function publishingConfig(p: string, c: Settings): PublishingConfig | undefined {
  const name = (f: string) => `CONNECTOR_${p.toUpperCase()}_${f}`;
  if (!c.PUBLISH_URL) {
    for (const f of ['LOOKUP_URL', 'DELETE_URL', 'PUBLISH_TEXT_FIELD', 'PUBLISH_ID_FIELD', 'PUBLISH_URL_FIELD', 'MAX_TEXT_LENGTH'] as const) {
      if (c[f]) throw new Error(`invalid configuration: ${name(f)}: needs ${name('PUBLISH_URL')}`);
    }
    return undefined;
  }
  if (c.LOOKUP_URL && !c.LOOKUP_URL.includes('{key}')) throw new Error(`invalid configuration: ${name('LOOKUP_URL')}: must contain {key}`);
  if (c.DELETE_URL && !c.DELETE_URL.includes('{id}')) throw new Error(`invalid configuration: ${name('DELETE_URL')}: must contain {id}`);
  let max: number | undefined;
  if (c.MAX_TEXT_LENGTH) {
    max = Number(c.MAX_TEXT_LENGTH);
    if (!Number.isInteger(max) || max < 1 || max > 1_000_000) throw new Error(`invalid configuration: ${name('MAX_TEXT_LENGTH')}: must be a whole number from 1`);
  }
  return { publishUrl: c.PUBLISH_URL, textField: c.PUBLISH_TEXT_FIELD ?? 'text', idField: c.PUBLISH_ID_FIELD ?? 'id', urlField: c.PUBLISH_URL_FIELD,
    lookupUrl: c.LOOKUP_URL, deleteUrl: c.DELETE_URL, maxTextLength: max };
}

export { ConnectorRegistry };
