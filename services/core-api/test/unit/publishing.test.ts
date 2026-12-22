import { connectorsFromEnv, OAuthConnector, type PublishingConfig } from '../../src/accounts/connectors';
import { publicationText } from '../../src/publishing/runner';

// Milestone M8: the connector's publishing half (specification 04 §8; ADR-0031).
type Call = { url: string; init: RequestInit };
function connector(answer: (c: Call) => Response | Promise<Response>, publishing: Partial<PublishingConfig> | null = {}) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => { const c = { url: String(url), init }; calls.push(c); return answer(c); }) as unknown as typeof fetch;
  const c = new OAuthConnector('linkedin', {
    authorizeUrl: 'https://p.test/auth', tokenUrl: 'https://p.test/token', profileIdField: 'id', clientId: 'ck', clientSecret: 'cs',
    defaultScopes: ['w'], clientIdParam: 'client_id',
    publishing: publishing === null ? undefined : { publishUrl: 'https://p.test/posts', textField: 'commentary', idField: 'data.id', urlField: 'data.url',
      lookupUrl: 'https://p.test/posts?key={key}', deleteUrl: 'https://p.test/posts/{id}', maxTextLength: 3000, ...publishing },
  }, fetchImpl);
  return { c, calls };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const req = { text: 'Bridge closed on Saturday', idempotencyKey: 'req-0001:acc-1' };

describe('publishing a post', () => {
  it('sends the text once, with the job\'s idempotency key and the token, and returns the platform\'s post id', async () => {
    const { c, calls } = connector(() => json(201, { data: { id: 'urn:li:share:7', url: 'https://p.test/p/7' } }));
    expect(await c.publishContent('at-1', req)).toEqual({ outcome: 'published', externalId: 'urn:li:share:7', url: 'https://p.test/p/7' });
    expect(calls).toHaveLength(1);
    const h = calls[0].init.headers as Record<string, string>;
    expect([calls[0].url, calls[0].init.method, h.Authorization, h['Idempotency-Key'], calls[0].init.redirect])
      .toEqual(['https://p.test/posts', 'POST', 'Bearer at-1', 'req-0001:acc-1', 'error']);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ commentary: 'Bridge closed on Saturday' });
  });
  it('keeps only an https post address', async () => {
    const { c } = connector(() => json(200, { data: { id: 9, url: 'javascript:alert(1)' } }));
    expect(await c.publishContent('at-1', req)).toEqual({ outcome: 'published', externalId: '9', url: undefined });
  });
  it('a refusal the platform says may pass later is retryable, with its Retry-After', async () => {
    expect(await connector(() => json(429, {}, { 'retry-after': '120' })).c.publishContent('at', req))
      .toEqual({ outcome: 'failed', code: 'publishing.rate_limited', detail: 'HTTP 429', retryable: true, retryAfterSeconds: 120 });
    expect(await connector(() => json(503, {})).c.publishContent('at', req)).toMatchObject({ outcome: 'failed', code: 'publishing.platform_unavailable', retryable: true });
  });
  it('a refusal of the post or the token is final', async () => {
    expect(await connector(() => json(422, {})).c.publishContent('at', req)).toMatchObject({ outcome: 'failed', code: 'publishing.content_rejected', retryable: false });
    expect(await connector(() => json(401, {})).c.publishContent('at', req)).toMatchObject({ outcome: 'failed', code: 'publishing.authorisation_invalid', retryable: false });
  });
  it('an answer that does not show what happened is ambiguous, never a failure to retry', async () => {
    for (const s of [408, 500, 502, 504]) expect((await connector(() => json(s, {})).c.publishContent('at', req)).outcome).toBe('ambiguous');
    expect(await connector(() => json(201, { ok: true })).c.publishContent('at', req)).toMatchObject({ outcome: 'ambiguous', code: 'publishing.no_post_id' });
    expect(await connector(() => { throw new Error('socket hang up'); }).c.publishContent('at', req)).toMatchObject({ outcome: 'ambiguous', code: 'publishing.no_answer' });
  });
  it('without a publishing endpoint, nothing is sent', async () => {
    const { c, calls } = connector(() => json(200, {}), null);
    expect(c.publishing).toBeNull();
    expect(await c.publishContent('at', req)).toMatchObject({ outcome: 'failed', code: 'publishing.not_supported', retryable: false });
    expect(calls).toHaveLength(0);
  });
});

describe('reconciling and taking down', () => {
  it('looks the post up by the idempotency key', async () => {
    const { c, calls } = connector(() => json(200, { data: { id: 'urn:li:share:7' } }));
    expect(await c.findPublication('at', 'req-0001:acc-1')).toEqual({ result: 'found', externalId: 'urn:li:share:7', url: undefined });
    expect(calls[0].url).toBe('https://p.test/posts?key=req-0001%3Aacc-1');
    expect(await connector(() => json(404, {})).c.findPublication('at', 'k')).toEqual({ result: 'not_found' });
    expect((await connector(() => json(500, {})).c.findPublication('at', 'k')).result).toBe('unknown');
    expect((await connector(() => json(200, {}), { lookupUrl: undefined }).c.findPublication('at', 'k')).result).toBe('unknown');
  });
  it('deletes the post; one already gone counts as removed', async () => {
    const { c, calls } = connector(() => new Response(null, { status: 204 }));
    expect(await c.deletePublication('at', 'urn:li:share:7')).toEqual({ result: 'removed' });
    expect([calls[0].url, calls[0].init.method]).toEqual(['https://p.test/posts/urn%3Ali%3Ashare%3A7', 'DELETE']);
    expect(await connector(() => json(404, {})).c.deletePublication('at', 'x')).toEqual({ result: 'removed' });
    expect(await connector(() => json(403, {})).c.deletePublication('at', 'x')).toEqual({ result: 'failed', detail: 'HTTP 403' });
    expect((await connector(() => json(200, {}), { deleteUrl: undefined }).c.deletePublication('at', 'x')).result).toBe('unsupported');
  });
});

describe('publishing configuration', () => {
  const base = { CONNECTOR_LINKEDIN_AUTHORIZE_URL: 'https://p.test/auth', CONNECTOR_LINKEDIN_TOKEN_URL: 'https://p.test/token',
    CONNECTOR_LINKEDIN_CLIENT_ID: 'ck', CONNECTOR_LINKEDIN_CLIENT_SECRET: 'cs', CONNECTOR_LINKEDIN_SCOPES: 'w' };
  it('reads the publishing endpoints', () => {
    const c = connectorsFromEnv({ ...base, CONNECTOR_LINKEDIN_PUBLISH_URL: 'https://p.test/posts', CONNECTOR_LINKEDIN_LOOKUP_URL: 'https://p.test/posts?key={key}',
      CONNECTOR_LINKEDIN_MAX_TEXT_LENGTH: '3000' }, true).get('linkedin');
    expect(c.publishing).toEqual({ maxTextLength: 3000, lookup: true, takedown: false });
    expect(connectorsFromEnv(base, true).get('linkedin').publishing).toBeNull();
  });
  it('refuses incomplete or unsafe publishing settings', () => {
    expect(() => connectorsFromEnv({ ...base, CONNECTOR_LINKEDIN_LOOKUP_URL: 'https://p.test/l?key={key}' }, true)).toThrow('needs CONNECTOR_LINKEDIN_PUBLISH_URL');
    expect(() => connectorsFromEnv({ ...base, CONNECTOR_LINKEDIN_PUBLISH_URL: 'http://p.test/posts' }, true)).toThrow('CONNECTOR_LINKEDIN_PUBLISH_URL');
    expect(() => connectorsFromEnv({ ...base, CONNECTOR_LINKEDIN_PUBLISH_URL: 'https://p.test/posts', CONNECTOR_LINKEDIN_DELETE_URL: 'https://p.test/posts' }, true))
      .toThrow('must contain {id}');
    expect(() => connectorsFromEnv({ ...base, CONNECTOR_LINKEDIN_PUBLISH_URL: 'https://p.test/posts', CONNECTOR_LINKEDIN_MAX_TEXT_LENGTH: 'lots' }, true))
      .toThrow('CONNECTOR_LINKEDIN_MAX_TEXT_LENGTH');
  });
});

describe('the text published', () => {
  it('adds the attribution, the sponsor disclosure when paid, and the AI disclosure', () => {
    expect(publicationText({ title: 'Bridge closed', body: 'On Saturday.', attribution_statement: 'By the Ministry', paid_advertising: true,
      sponsor_disclosure: 'Paid for by the Ministry', ai_generated: true, disclosure_label: 'Drafted with AI assistance' }))
      .toBe('Bridge closed\n\nOn Saturday.\n\nBy the Ministry\n\nPaid for by the Ministry\n\nDrafted with AI assistance');
    expect(publicationText({ title: null, body: 'On Saturday.', attribution_statement: null, paid_advertising: null, sponsor_disclosure: 'x',
      ai_generated: false, disclosure_label: 'y' })).toBe('On Saturday.');
  });
});
