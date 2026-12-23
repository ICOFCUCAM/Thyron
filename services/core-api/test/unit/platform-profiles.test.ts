import { connectorsFromEnv, matchRecent, pkcePair, type SocialConnector } from '../../src/accounts/connectors';
import { PLATFORM_PROFILES } from '../../src/accounts/platforms';
import { escapeCommentary, organisationUrn } from '../../src/accounts/platforms/linkedin';
import { youtubeTitle } from '../../src/accounts/platforms/youtube';
import { startSimulator, type SimPlatform, type Simulator } from '../support/platform-simulator';

// Milestone M17: platform profiles as configuration templates, and the
// adapters that the generic connector cannot express, against the
// simulators (specification 04 §6-8).
const REDIRECT = 'https://app.thyron.test/accounts/callback';

describe('platform profiles are data, applied only when named', () => {
  const reg = (extra: Record<string, string>, production = true) => connectorsFromEnv({
    CONNECTOR_X_PROFILE: 'x-api-v2', CONNECTOR_X_CLIENT_ID: 'cid', CONNECTOR_X_CLIENT_SECRET: 'top-secret-value', ...extra }, production);

  it('nothing is configured by default, and no profile is applied without its name', () => {
    expect(connectorsFromEnv({}, true).configured()).toEqual([]);
    expect(() => connectorsFromEnv({ CONNECTOR_X_CLIENT_ID: 'a', CONNECTOR_X_CLIENT_SECRET: 'b' }, true)).toThrow('CONNECTOR_X_AUTHORIZE_URL');
  });
  it('covers the six platforms of specification 04 §7, each marked as still to be checked against the live documentation', () => {
    expect(PLATFORM_PROFILES.map((p) => p.platformCode).sort()).toEqual(['facebook', 'instagram', 'linkedin', 'tiktok', 'x', 'youtube']);
    for (const p of PLATFORM_PROFILES) {
      expect(p.facts.verified).toBe(false);
      expect(p.facts.documentation.length).toBeGreaterThan(0);
      for (const u of [p.oauth.authorizeUrl, p.oauth.tokenUrl, p.oauth.revokeUrl, p.publishing?.publishUrl, p.publishing?.deleteUrl].filter(Boolean)) {
        expect(u).toMatch(/^https:\/\//);
      }
    }
  });
  it('builds the platform\'s own consent address in production', () => {
    const c = reg({}).get('x');
    const u = new URL(c.authorisationUrl({ state: 's', codeChallenge: 'ch', redirectUri: REDIRECT, scopes: c.defaultScopes }));
    expect([u.origin, u.searchParams.get('scope'), u.searchParams.get('code_challenge_method')]).toEqual(['https://x.com', 'tweet.read tweet.write users.read offline.access', 'S256']);
    const fb = connectorsFromEnv({ CONNECTOR_FACEBOOK_PROFILE: 'meta-facebook-pages', CONNECTOR_FACEBOOK_CLIENT_ID: 'app', CONNECTOR_FACEBOOK_CLIENT_SECRET: 's',
      CONNECTOR_FACEBOOK_API_VERSION: 'v99.0' }, true).get('facebook');
    const f = new URL(fb.authorisationUrl({ state: 's', codeChallenge: 'ch', redirectUri: REDIRECT, scopes: fb.defaultScopes }));
    expect([f.origin + f.pathname, f.searchParams.get('scope')]).toEqual(['https://www.facebook.com/v99.0/dialog/oauth', 'pages_show_list,pages_read_engagement,pages_manage_posts']);
    const yt = connectorsFromEnv({ CONNECTOR_YOUTUBE_PROFILE: 'youtube-data-v3', CONNECTOR_YOUTUBE_CLIENT_ID: 'g', CONNECTOR_YOUTUBE_CLIENT_SECRET: 's' }, true).get('youtube');
    expect(new URL(yt.authorisationUrl({ state: 's', codeChallenge: 'c', redirectUri: REDIRECT, scopes: yt.defaultScopes })).searchParams.get('access_type')).toBe('offline');
    const tt = connectorsFromEnv({ CONNECTOR_TIKTOK_PROFILE: 'tiktok-content-posting', CONNECTOR_TIKTOK_CLIENT_ID: 'k', CONNECTOR_TIKTOK_CLIENT_SECRET: 's' }, true).get('tiktok');
    const t = new URL(tt.authorisationUrl({ state: 's', codeChallenge: 'c', redirectUri: REDIRECT, scopes: tt.defaultScopes }));
    expect([t.searchParams.get('client_key'), t.searchParams.get('client_id'), t.searchParams.get('scope')]).toEqual(['k', null, 'user.info.basic,video.publish,video.list']);
    expect(tt.publishing).toMatchObject({ requiresMedia: true, takedown: false });
  });
  it('refuses settings that do not fit the profile, naming the setting and never a value', () => {
    expect(() => reg({ CONNECTOR_X_PROFILE: 'nope' })).toThrow('CONNECTOR_X_PROFILE: no such platform profile');
    expect(() => reg({ CONNECTOR_X_PROFILE: 'meta-facebook-pages' })).toThrow('the profile is for the facebook platform');
    expect(() => reg({ CONNECTOR_X_CLIENT_SECRET: '' })).toThrow('CONNECTOR_X_CLIENT_SECRET: required');
    expect(() => reg({ CONNECTOR_X_TOKEN_URL: 'https://elsewhere.test/token' })).toThrow('CONNECTOR_X_TOKEN_URL: set by the x-api-v2 profile');
    expect(() => reg({ CONNECTOR_X_API_VERSION: '2' })).toThrow('not versioned');
    expect(() => reg({ CONNECTOR_X_SCOPES: 'tweet.read dm.write' })).toThrow('CONNECTOR_X_SCOPES: not in the x-api-v2 profile');
    expect(reg({ CONNECTOR_X_SCOPES: 'tweet.read tweet.write users.read' }).get('x').defaultScopes).toEqual(['tweet.read', 'tweet.write', 'users.read']);
    expect(() => reg({ CONNECTOR_X_MAX_TEXT_LENGTH: '100000' })).toThrow('CONNECTOR_X_MAX_TEXT_LENGTH');
    expect(() => reg({ CONNECTOR_X_SANDBOX_BASE_URL: 'http://127.0.0.1:1' })).toThrow('CONNECTOR_X_SANDBOX_BASE_URL: not allowed in production');
    expect(() => reg({ CONNECTOR_X_SANDBOX_BASE_URL: 'http://127.0.0.1:1' }, false)).not.toThrow();
    const li = { CONNECTOR_LINKEDIN_PROFILE: 'linkedin-community-management', CONNECTOR_LINKEDIN_CLIENT_ID: 'a', CONNECTOR_LINKEDIN_CLIENT_SECRET: 'top-secret-value' };
    expect(() => connectorsFromEnv(li, true)).toThrow('CONNECTOR_LINKEDIN_API_VERSION: required');
    expect(() => connectorsFromEnv({ ...li, CONNECTOR_LINKEDIN_API_VERSION: 'latest' }, true)).toThrow('not a version');
    expect(() => connectorsFromEnv({ CONNECTOR_TIKTOK_PROFILE: 'tiktok-content-posting', CONNECTOR_TIKTOK_CLIENT_ID: 'k', CONNECTOR_TIKTOK_CLIENT_SECRET: 's',
      CONNECTOR_TIKTOK_VISIBILITY: 'EVERYONE' }, true)).toThrow('CONNECTOR_TIKTOK_VISIBILITY');
    expect(() => connectorsFromEnv({ CONNECTOR_X_VISIBILITY: 'public', CONNECTOR_X_AUTHORIZE_URL: 'https://a.test', CONNECTOR_X_TOKEN_URL: 'https://a.test/t',
      CONNECTOR_X_CLIENT_ID: 'a', CONNECTOR_X_CLIENT_SECRET: 'b' }, true)).toThrow('needs CONNECTOR_X_PROFILE');
    for (const bad of [{ CONNECTOR_X_PROFILE: 'nope' }, { CONNECTOR_X_SCOPES: 'x' }] as Record<string, string>[]) {
      try { reg(bad); } catch (e) { expect(String(e)).not.toContain('top-secret-value'); }
    }
  });
});

describe('matching a post without a lookup by key', () => {
  const since = new Date('2026-12-23T10:00:00Z');
  it('takes the exact text, no earlier than the job, never another job\'s receipt', () => {
    const items = [{ id: 'a', text: 'Hello', time: '2026-12-23T10:05:00Z' }, { id: 'b', text: 'Hello', time: '2026-12-23T10:01:00Z' },
      { id: 'c', text: 'Hello', time: '2026-12-23T09:00:00Z' }, { id: 'd', text: 'Hello!', time: '2026-12-23T10:06:00Z' }];
    expect(matchRecent(items, { text: 'Hello', since })).toBe('a');
    expect(matchRecent(items, { text: 'Hello', since, excludeIds: ['a'] })).toBe('b');
    expect(matchRecent(items, { text: 'Hello', since, excludeIds: ['a', 'b'] })).toBeNull();
    expect(matchRecent([{ id: 1, text: 'Hi', time: Math.floor(Date.parse('2026-12-23T11:00:00Z') / 1000) }], { text: 'Hi', since })).toBe('1');
  });
  it('LinkedIn: reserved characters are escaped; organisation ids become URNs', () => {
    expect(escapeCommentary('Phase (1) #roads @all [x] a_b *c* ~d | {e} <f> \\')).toBe('Phase \\(1\\) \\#roads \\@all \\[x\\] a\\_b \\*c\\* \\~d \\| \\{e\\} \\<f\\> \\\\');
    expect([organisationUrn('123'), organisationUrn('urn:li:organization:9')]).toEqual(['urn:li:organization:123', 'urn:li:organization:9']);
  });
  it('YouTube: the title is the version\'s, or the first line, at most 100 characters', () => {
    expect(youtubeTitle({ title: 'Road works', text: 'x' })).toBe('Road works');
    expect(youtubeTitle({ title: null, text: `\n${'a'.repeat(150)}\nmore` })).toBe('a'.repeat(100));
  });
});

describe('the media adapters against the simulators', () => {
  let sim: Simulator;
  let reg: ReturnType<typeof connectorsFromEnv>;
  const FAM = { instagram: 'meta', youtube: 'google', tiktok: 'tiktok', facebook: 'meta' } as const;
  beforeAll(async () => {
    sim = await startSimulator();
    const env: Record<string, string> = {};
    const profiles = { instagram: 'meta-instagram', youtube: 'youtube-data-v3', tiktok: 'tiktok-content-posting', facebook: 'meta-facebook-pages' };
    for (const [p, prof] of Object.entries(profiles)) {
      const k = `CONNECTOR_${p.toUpperCase()}_`;
      Object.assign(env, { [`${k}PROFILE`]: prof, [`${k}CLIENT_ID`]: sim.clients[FAM[p as keyof typeof FAM]].id,
        [`${k}CLIENT_SECRET`]: sim.clients[FAM[p as keyof typeof FAM]].secret, [`${k}SANDBOX_BASE_URL`]: sim.url },
      p === 'instagram' || p === 'facebook' ? { [`${k}API_VERSION`]: 'v99.0' } : {});
    }
    reg = connectorsFromEnv(env, false, fetch, { pollIntervalMs: 1, maxPolls: 5 });
  });
  afterAll(async () => { await sim.close(); });

  async function connect(p: SimPlatform): Promise<{ c: SocialConnector; token: string }> {
    const c = reg.get(p);
    const pk = pkcePair();
    const url = c.authorisationUrl({ state: 'state-1', codeChallenge: pk.challenge, redirectUri: REDIRECT, scopes: c.defaultScopes });
    const { code } = sim.consent(p, url);
    const t = await c.exchangeCode({ code, codeVerifier: pk.verifier, redirectUri: REDIRECT, requestedScopes: c.defaultScopes });
    expect(t.accessToken).toBeTruthy();
    expect(await c.getAccountProfile(t.accessToken, { externalAccountId: sim.accounts[p] })).toMatchObject({ externalAccountId: sim.accounts[p] });
    return { c, token: t.accessToken };
  }
  const since = () => new Date(Date.now() - 60_000);

  it('Meta: a wrong PKCE verifier is refused; the code gives a long-lived token with the scopes actually granted', async () => {
    const c = reg.get('facebook');
    const pk = pkcePair();
    const { code } = sim.consent('facebook', c.authorisationUrl({ state: 's', codeChallenge: pk.challenge, redirectUri: REDIRECT, scopes: ['pages_show_list'] }));
    await expect(c.exchangeCode({ code, codeVerifier: pkcePair().verifier, redirectUri: REDIRECT, requestedScopes: ['pages_show_list'] }))
      .rejects.toMatchObject({ code: 'accounts.platform_refused' });
    const { token } = await connect('facebook');
    expect(token).toMatch(/^meta-at-/);
    expect(await c.publishContent(token, { text: 'Hi', idempotencyKey: 'k1' })).toMatchObject({ outcome: 'failed', code: 'publishing.account_id_missing' });
    await expect(c.refreshAuthorisation('none')).rejects.toMatchObject({ code: 'accounts.platform_refused' });
  });

  it('Instagram: two steps, container then publish, for an image and a video', async () => {
    const { c, token } = await connect('instagram');
    const acc = sim.accounts.instagram;
    expect(await c.publishContent(token, { text: 'No media', idempotencyKey: 'k0', externalAccountId: acc })).toMatchObject({ code: 'publishing.media_required' });
    expect(await c.publishContent(token, { text: 'Two', idempotencyKey: 'k0', externalAccountId: acc,
      media: [{ kind: 'image', url: sim.mediaUrl('a.jpg') }, { kind: 'image', url: sim.mediaUrl('b.jpg') }] })).toMatchObject({ code: 'publishing.media_unsupported' });
    const img = await c.publishContent(token, { text: 'Bridge closed', idempotencyKey: 'k1', externalAccountId: acc, media: [{ kind: 'image', url: sim.mediaUrl('bridge.jpg') }] });
    expect(img).toMatchObject({ outcome: 'published', url: expect.stringMatching(/^https:\/\/www\.instagram\.test\/p\//) });
    const vid = await c.publishContent(token, { text: 'Bridge video', idempotencyKey: 'k2', externalAccountId: acc, media: [{ kind: 'video', url: sim.mediaUrl('bridge.mp4') }] });
    expect(vid.outcome).toBe('published');
    expect(sim.posts('instagram').map((p) => p.text)).toEqual(['Bridge closed', 'Bridge video']);
    expect(await c.deletePublication(token, 'x')).toMatchObject({ result: 'unsupported' });
  });

  it('Instagram: a lost answer after media_publish is ambiguous and the lookup finds the post; throttling is retryable', async () => {
    const { c, token } = await connect('instagram');
    const acc = sim.accounts.instagram;
    const start = since();
    sim.fault('instagram', 'ambiguous');
    const r = await c.publishContent(token, { text: 'Clinic open', idempotencyKey: 'k3', externalAccountId: acc, media: [{ kind: 'image', url: sim.mediaUrl('c.jpg') }] });
    expect(r.outcome).toBe('ambiguous');
    const found = await c.findPublication(token, 'k3', { externalAccountId: acc, text: 'Clinic open', since: start });
    expect(found).toEqual({ result: 'found', externalId: sim.posts('instagram').at(-1)!.id, url: undefined });
    expect(await c.findPublication(token, 'k4', { externalAccountId: acc, text: 'Never posted', since: start })).toEqual({ result: 'not_found' });
    sim.fault('instagram', 'rate_limit');
    expect(await c.publishContent(token, { text: 'Later', idempotencyKey: 'k5', externalAccountId: acc, media: [{ kind: 'image', url: sim.mediaUrl('d.jpg') }] }))
      .toMatchObject({ outcome: 'failed', code: 'publishing.rate_limited', retryable: true });
    sim.revokeAll('instagram');
    expect(await c.publishContent(token, { text: 'Revoked', idempotencyKey: 'k6', externalAccountId: acc, media: [{ kind: 'image', url: sim.mediaUrl('e.jpg') }] }))
      .toMatchObject({ outcome: 'failed', code: 'publishing.authorisation_invalid', retryable: false });
  });

  it('YouTube: a resumable upload, private while the project is unverified; take-down removes it', async () => {
    const { c, token } = await connect('youtube');
    expect(await c.publishContent(token, { text: 'Text only', idempotencyKey: 'y0' })).toMatchObject({ code: 'publishing.media_required' });
    const before = sim.requests.length;
    expect(await c.publishContent(token, { text: 'a <b>', idempotencyKey: 'y0', media: [{ kind: 'video', url: sim.mediaUrl('v.mp4') }] }))
      .toMatchObject({ code: 'publishing.content_rejected' });
    expect(sim.requests.length).toBe(before);
    const r = await c.publishContent(token, { text: 'Road works\n\nThe bridge closes.', title: 'Road works', idempotencyKey: 'y1', media: [{ kind: 'video', url: sim.mediaUrl('v.mp4'), mimeType: 'video/mp4' }] });
    expect(r).toMatchObject({ outcome: 'published', url: expect.stringMatching(/^https:\/\/www\.youtube\.com\/watch\?v=yt/) });
    const v = sim.posts('youtube').at(-1)!;
    expect([v.title, v.text, v.privacy]).toEqual(['Road works', 'Road works\n\nThe bridge closes.', 'private']);
    expect(await c.deletePublication(token, (r as { externalId: string }).externalId)).toEqual({ result: 'removed' });
  });

  it('YouTube: a lost answer to the upload is ambiguous; a video not found stays unknown, never "not posted"; quota is retryable', async () => {
    const { c, token } = await connect('youtube');
    const start = since();
    sim.fault('youtube', 'ambiguous');
    expect((await c.publishContent(token, { text: 'Clinic', title: 'Clinic hours', idempotencyKey: 'y2', media: [{ kind: 'video', url: sim.mediaUrl('w.mp4') }] })).outcome).toBe('ambiguous');
    expect(await c.findPublication(token, 'y2', { text: 'Clinic', title: 'Clinic hours', since: start })).toMatchObject({ result: 'found', externalId: sim.posts('youtube').at(-1)!.id });
    expect(await c.findPublication(token, 'y3', { text: 'Other', title: 'Not uploaded', since: start })).toMatchObject({ result: 'unknown' });
    sim.fault('youtube', 'rate_limit');
    expect(await c.publishContent(token, { text: 'Q', title: 'Q', idempotencyKey: 'y4', media: [{ kind: 'video', url: sim.mediaUrl('q.mp4') }] }))
      .toMatchObject({ outcome: 'failed', code: 'publishing.rate_limited', retryable: true, retryAfterSeconds: 3600 });
  });

  it('TikTok: the creator\'s privacy options are read first; an unaudited app posts privately; the publish id is the receipt', async () => {
    const { c, token } = await connect('tiktok');
    const r = await c.publishContent(token, { text: 'Road works', idempotencyKey: 't1', media: [{ kind: 'video', url: sim.mediaUrl('t.mp4') }] });
    expect(r).toMatchObject({ outcome: 'published', externalId: expect.stringMatching(/^v_pub_url~/) });
    expect(sim.posts('tiktok').at(-1)).toMatchObject({ privacy: 'SELF_ONLY', text: 'Road works' });
    const photos = await c.publishContent(token, { text: 'Photos', title: 'Market', idempotencyKey: 't2',
      media: [{ kind: 'image', url: sim.mediaUrl('1.jpg') }, { kind: 'image', url: sim.mediaUrl('2.jpg') }] });
    expect(photos.outcome).toBe('published');
    expect(await c.deletePublication(token, 'x')).toMatchObject({ result: 'unsupported' });
    // A public post is refused while the app is unaudited, before anything is posted.
    const publicReg = connectorsFromEnv({ CONNECTOR_TIKTOK_PROFILE: 'tiktok-content-posting', CONNECTOR_TIKTOK_CLIENT_ID: sim.clients.tiktok.id,
      CONNECTOR_TIKTOK_CLIENT_SECRET: sim.clients.tiktok.secret, CONNECTOR_TIKTOK_SANDBOX_BASE_URL: sim.url, CONNECTOR_TIKTOK_VISIBILITY: 'PUBLIC_TO_EVERYONE' }, false, fetch, { pollIntervalMs: 1 });
    const n = sim.posts('tiktok').length;
    expect(await publicReg.get('tiktok').publishContent(token, { text: 'Public', idempotencyKey: 't3', media: [{ kind: 'video', url: sim.mediaUrl('p.mp4') }] }))
      .toMatchObject({ outcome: 'failed', code: 'publishing.content_rejected', retryable: false });
    expect(sim.posts('tiktok')).toHaveLength(n);
  });

  it('TikTok: a lost init answer is ambiguous; the lookup finds the post or stays unknown; limits are retryable', async () => {
    const { c, token } = await connect('tiktok');
    const start = since();
    sim.fault('tiktok', 'ambiguous');
    expect((await c.publishContent(token, { text: 'Clinic hours', idempotencyKey: 't4', media: [{ kind: 'video', url: sim.mediaUrl('c.mp4') }] })).outcome).toBe('ambiguous');
    expect(await c.findPublication(token, 't4', { text: 'Clinic hours', since: start })).toMatchObject({ result: 'found' });
    expect(await c.findPublication(token, 't5', { text: 'Not posted', since: start })).toMatchObject({ result: 'unknown' });
    sim.fault('tiktok', 'rate_limit');
    expect(await c.publishContent(token, { text: 'Later', idempotencyKey: 't6', media: [{ kind: 'video', url: sim.mediaUrl('l.mp4') }] }))
      .toMatchObject({ outcome: 'failed', code: 'publishing.rate_limited', retryable: true });
    expect(await c.publishContent(token, { text: 'Insecure', idempotencyKey: 't7', media: [{ kind: 'video', url: 'ftp://media.test/x.mp4' }] }))
      .toMatchObject({ code: 'publishing.media_unavailable' });
  });
});
