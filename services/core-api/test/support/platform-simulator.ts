import { createHash, randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Simulators of the six platform profiles (platforms/profiles.ts), on
 * 127.0.0.1 only, for tests. Each speaks the paths and answer shapes of its
 * platform's official API as recorded in the profile, with the rules that
 * matter to THYRON: OAuth codes bound to the PKCE challenge and the redirect
 * address, client authentication as the platform expects it, tokens that
 * expire and refresh, consent revoked at the platform, rate limits, an
 * answer lost after the post was made (ambiguous), and each platform's test
 * mode (Meta development mode, private YouTube uploads from an unverified
 * project, private TikTok posts from an unaudited app).
 *
 * The connectors reach it through CONNECTOR_<PLATFORM>_SANDBOX_BASE_URL,
 * which replaces the scheme and host of every profile endpoint. Test data
 * only: every credential here is made up at start.
 */
export type SimPlatform = 'facebook' | 'instagram' | 'x' | 'linkedin' | 'youtube' | 'tiktok';
type Family = 'meta' | 'x' | 'linkedin' | 'google' | 'tiktok';
const FAMILY: Record<SimPlatform, Family> = { facebook: 'meta', instagram: 'meta', x: 'x', linkedin: 'linkedin', youtube: 'google', tiktok: 'tiktok' };
export type Fault = 'rate_limit' | 'ambiguous' | 'unavailable';

export interface SimPost { id: string; platform: SimPlatform; account: string; text: string; title?: string; privacy?: string; media?: string; created: number; deleted: boolean }
interface Token { family: Family; subject: string; expiresAt: number; scopes: string[]; revoked: boolean; page?: string }
interface Code { family: Family; challenge: string; redirect: string; subject: string; scopes: string[]; clientId: string }

export interface SimOptions {
  /** Seconds a fresh access token lasts, per family (defaults: each platform's documented lifetime). */
  expiresIn?: Partial<Record<Family, number>>;
  /** TikTok app not yet audited: only SELF_ONLY posts. YouTube project not verified: uploads forced private. Default true (the test modes). */
  unaudited?: boolean;
}

export interface Simulator {
  url: string;
  /** The client id and secret of THYRON's (made-up) registration with each family. */
  clients: Record<Family, { id: string; secret: string }>;
  /** The person consenting at the platform: returns the code and state the platform sends back. */
  consent(platform: SimPlatform, authorisationUrl: string): { code: string; state: string };
  /** The platform accounts the test person manages, by platform (page id, Instagram id, X user id, organisation URN, channel id, open_id). */
  accounts: Record<SimPlatform, string>;
  /** The next publish call to the platform answers with this fault. */
  fault(platform: SimPlatform, f: Fault): void;
  /** The person removes THYRON's access at the platform: every token of the family stops working. */
  revokeAll(platform: SimPlatform): void;
  posts(platform?: SimPlatform): SimPost[];
  /** Requests seen, without credentials. */
  requests: { method: string; path: string }[];
  /** Media files the simulator serves (THYRON's media store stand-in), by name. */
  mediaUrl(name: string): string;
  /** Someone mentions the X account (simulated; no real person). */
  mention(text: string, authorId?: string): string;
  close(): Promise<void>;
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

export async function startSimulator(opts: SimOptions = {}): Promise<Simulator> {
  const unaudited = opts.unaudited ?? true;
  const life: Record<Family, number> = { meta: 5_184_000, x: 7200, linkedin: 5_184_000, google: 3599, tiktok: 86_400, ...opts.expiresIn };
  const rnd = () => randomBytes(9).toString('base64url');
  const clients: Record<Family, { id: string; secret: string }> = {
    meta: { id: `meta-app-${rnd()}`, secret: rnd() }, x: { id: `x-client-${rnd()}`, secret: rnd() }, linkedin: { id: `li-${rnd()}`, secret: rnd() },
    google: { id: `${rnd()}.apps.googleusercontent.test`, secret: rnd() }, tiktok: { id: `tt${rnd()}`, secret: rnd() },
  };
  const accounts: Record<SimPlatform, string> = { facebook: '100200300400', instagram: '17841400000000001', x: '1500000000000000001',
    linkedin: 'urn:li:organization:5550001', youtube: 'UCsimTHYRONtestChannel01', tiktok: `open-${rnd()}` };
  const person = 'person-1';
  /** Mentions of the X account by other users (the social inbox, M21), added with mention(). */
  const mentions: { id: string; text: string; author_id: string; created_at: string }[] = [];
  const codes = new Map<string, Code>();
  const tokens = new Map<string, Token>();
  const refresh = new Map<string, { family: Family; subject: string; scopes: string[] }>();
  const posts: SimPost[] = [];
  const containers = new Map<string, { account: string; text: string; media: string; video: boolean; polls: number }>();
  const uploads = new Map<string, { channel: string; title: string; description: string; privacy: string }>();
  const tiktokPublishes = new Map<string, { postId: string; polls: number }>();
  const faults = new Map<SimPlatform, Fault[]>();
  const requests: { method: string; path: string }[] = [];
  let n = 0;
  const id = () => `${Date.now()}${++n}`;

  const issue = (family: Family, subject: string, scopes: string[], page?: string) => {
    const t = `${family}-at-${rnd()}`;
    tokens.set(t, { family, subject, scopes, expiresAt: Date.now() + life[family] * 1000, revoked: false, page });
    return t;
  };
  const bearer = (req: IncomingMessage, family: Family): Token | null => {
    const t = tokens.get(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
    return t && t.family === family && !t.revoked && t.expiresAt > Date.now() ? t : null;
  };
  const takeFault = (p: SimPlatform) => faults.get(p)?.shift();

  const server: Server = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://sim');
    const raw = await readBody(req);
    const text = raw.toString('utf8');
    requests.push({ method: req.method!, path: u.pathname });
    const form = new URLSearchParams(req.headers['content-type']?.includes('x-www-form-urlencoded') ? text : '');
    const json = (() => { try { return req.headers['content-type']?.includes('json') ? JSON.parse(text) : {}; } catch { return {}; } })();
    const send = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      res.statusCode = status;
      for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
      if (body === undefined) { res.end(); return; }
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify(body));
    };
    try {
      if (u.pathname.startsWith('/media/')) { res.setHeader('content-type', 'video/mp4'); res.end(Buffer.from(`simulated media ${u.pathname}`)); return; }
      if (/^\/v\d+\.\d\//.test(u.pathname)) return meta(req, res, u, form, send);
      if (u.pathname.startsWith('/2/')) return x(req, res, u, form, json, send);
      if (u.pathname.startsWith('/oauth/v2/') || u.pathname.startsWith('/rest/')) return linkedin(req, u, form, json, send);
      if (u.pathname === '/token' || u.pathname === '/revoke' || u.pathname.startsWith('/youtube/') || u.pathname.startsWith('/upload/')) return google(req, u, form, json, raw, send);
      if (u.pathname.startsWith('/v2/')) return tiktok(req, u, form, json, send);
      send(404, { error: 'not found' });
    } catch (e) {
      send(500, { error: String(e) });
    }
  });

  type Send = (status: number, body?: unknown, headers?: Record<string, string>) => void;

  /** The authorisation-code grant, checked as the platform checks it. */
  function codeGrant(family: Family, code: string | null, verifier: string | null, redirect: string | null, clientId: string | null): Code | null {
    const c = code ? codes.get(code) : undefined;
    if (!c || c.family !== family) return null;
    codes.delete(code!);
    if (clientId !== c.clientId || redirect !== c.redirect) return null;
    if (!verifier || createHash('sha256').update(verifier).digest('base64url') !== c.challenge) return null;
    return c;
  }
  function basic(req: IncomingMessage): [string, string] | null {
    const m = /^Basic (.+)$/.exec(String(req.headers.authorization ?? ''));
    if (!m) return null;
    const [a, b] = Buffer.from(m[1]!, 'base64').toString().split(':');
    return [decodeURIComponent(a ?? ''), decodeURIComponent(b ?? '')];
  }

  // ------------------------------------------------------------------ Meta Graph API (Facebook Pages, Instagram)
  function meta(req: IncomingMessage, _res: ServerResponse, u: URL, form: URLSearchParams, send: Send) {
    const parts = u.pathname.split('/').filter(Boolean).slice(1).map(decodeURIComponent);
    const err = (status: number, code: number, headers: Record<string, string> = {}) => send(status, { error: { code, message: `simulated error ${code}`, type: 'OAuthException' } }, headers);
    const q = u.searchParams;
    if (parts[0] === 'oauth' && parts[1] === 'access_token' && req.method === 'GET') {
      if (q.get('client_id') !== clients.meta.id || q.get('client_secret') !== clients.meta.secret) return err(400, 101);
      if (q.get('grant_type') === 'fb_exchange_token') {
        const short = tokens.get(q.get('fb_exchange_token') ?? '');
        if (!short || short.family !== 'meta' || short.revoked) return err(400, 190);
        return send(200, { access_token: issue('meta', short.subject, short.scopes), token_type: 'bearer', expires_in: life.meta });
      }
      const c = codeGrant('meta', q.get('code'), q.get('code_verifier'), q.get('redirect_uri'), q.get('client_id'));
      if (!c) return err(400, 100);
      const t = `meta-short-${rnd()}`;
      tokens.set(t, { family: 'meta', subject: c.subject, scopes: c.scopes, expiresAt: Date.now() + 3600_000, revoked: false });
      return send(200, { access_token: t, token_type: 'bearer', expires_in: 3600 });
    }
    const tok = bearer(req, 'meta');
    if (!tok) return err(401, 190);
    if (parts[0] === 'me' && parts[1] === 'permissions') {
      if (req.method === 'DELETE') { for (const t of tokens.values()) if (t.family === 'meta' && t.subject === tok.subject) t.revoked = true; return send(200, { success: true }); }
      return send(200, { data: tok.scopes.map((p) => ({ permission: p, status: 'granted' })) });
    }
    if (parts[0] === 'me' && parts[1] === 'accounts') {
      return send(200, { data: [{ id: accounts.facebook, name: 'Ministry test page', instagram_business_account: { id: accounts.instagram, username: 'ministry.test' } }] });
    }
    const [node, edge] = parts;
    const pageToken = tok.page !== undefined;
    // A page, read with the user token: the page token only with the page permissions.
    if (node === accounts.facebook && !edge && req.method === 'GET') {
      if (pageToken) return err(400, 100);
      const canPost = tok.scopes.includes('pages_manage_posts') && tok.scopes.includes('pages_show_list');
      const pt = canPost ? issue('meta', tok.subject, tok.scopes, accounts.facebook) : undefined;
      return send(200, { id: accounts.facebook, name: 'Ministry test page', ...(pt ? { access_token: pt } : {}) });
    }
    if (node === accounts.facebook && edge === 'feed' && req.method === 'POST') {
      if (tok.page !== accounts.facebook) return err(403, 200);
      const f = takeFault('facebook');
      if (f === 'rate_limit') return err(400, 32, { 'x-business-use-case-usage': JSON.stringify({ [accounts.facebook]: [{ type: 'pages', estimated_time_to_regain_access: 1 }] }) });
      if (f === 'unavailable') return err(500, 2);
      const post: SimPost = { id: `${accounts.facebook}_${id()}`, platform: 'facebook', account: accounts.facebook, text: form.get('message') ?? '', created: Date.now(), deleted: false };
      posts.push(post);
      if (f === 'ambiguous') return send(504, {});
      return send(200, { id: post.id });
    }
    if (node === accounts.facebook && edge === 'posts' && req.method === 'GET') {
      const since = Number(q.get('since') ?? 0) * 1000;
      return send(200, { data: posts.filter((p) => p.platform === 'facebook' && !p.deleted && p.created >= since).reverse()
        .map((p) => ({ id: p.id, message: p.text, created_time: new Date(p.created).toISOString().replace(/\.\d{3}Z$/, '+0000') })) });
    }
    if (req.method === 'DELETE' && node && !edge) {
      const p = posts.find((x) => x.id === node && x.platform === 'facebook' && !x.deleted);
      if (!p) return err(400, 100);
      if (tok.page !== p.account) return err(403, 200);
      p.deleted = true;
      return send(200, { success: true });
    }
    // Instagram professional account.
    if (node === accounts.instagram && !edge && req.method === 'GET') {
      if (!tok.scopes.includes('instagram_basic')) return err(403, 10);
      return send(200, { id: accounts.instagram, username: 'ministry.test' });
    }
    if (node === accounts.instagram && edge === 'content_publishing_limit') {
      const used = posts.filter((p) => p.platform === 'instagram' && p.created > Date.now() - 86_400_000).length;
      return send(200, { data: [{ quota_usage: used, config: { quota_total: 100, quota_duration: 86400 } }] });
    }
    if (node === accounts.instagram && edge === 'media' && req.method === 'POST') {
      if (!tok.scopes.includes('instagram_content_publish')) return err(403, 10);
      const media = form.get('image_url') ?? form.get('video_url');
      if (!media) return err(400, 100);
      const cid = `c${id()}`;
      containers.set(cid, { account: accounts.instagram, text: form.get('caption') ?? '', media, video: form.has('video_url'), polls: 0 });
      return send(200, { id: cid });
    }
    if (node === accounts.instagram && edge === 'media' && req.method === 'GET') {
      return send(200, { data: posts.filter((p) => p.platform === 'instagram').reverse()
        .map((p) => ({ id: p.id, caption: p.text, timestamp: new Date(p.created).toISOString(), permalink: `https://www.instagram.test/p/${p.id}` })) });
    }
    if (node === accounts.instagram && edge === 'media_publish' && req.method === 'POST') {
      const c = containers.get(form.get('creation_id') ?? '');
      if (!c) return err(400, 100);
      if (c.video && c.polls < 2) return err(400, 9007);
      const f = takeFault('instagram');
      if (f === 'rate_limit') return err(400, 4);
      if (f === 'unavailable') return err(500, 2);
      containers.delete(form.get('creation_id')!);
      const post: SimPost = { id: `ig${id()}`, platform: 'instagram', account: c.account, text: c.text, media: c.media, created: Date.now(), deleted: false };
      posts.push(post);
      if (f === 'ambiguous') return send(504, {});
      return send(200, { id: post.id });
    }
    if (node && containers.has(node) && q.get('fields') === 'status_code') {
      const c = containers.get(node)!;
      c.polls++;
      return send(200, { status_code: c.video && c.polls < 2 ? 'IN_PROGRESS' : 'FINISHED', id: node });
    }
    const media = posts.find((p) => p.id === node && p.platform === 'instagram');
    if (media && q.get('fields') === 'permalink') return send(200, { id: media.id, permalink: `https://www.instagram.test/p/${media.id}` });
    return err(400, 100);
  }

  // ------------------------------------------------------------------ X API v2
  function x(req: IncomingMessage, _res: ServerResponse, u: URL, form: URLSearchParams, json: Record<string, unknown>, send: Send) {
    if (u.pathname === '/2/oauth2/token') {
      const b = basic(req);
      if (!b || b[0] !== clients.x.id || b[1] !== clients.x.secret) return send(401, { error: 'unauthorized_client' });
      if (form.get('grant_type') === 'authorization_code') {
        const c = codeGrant('x', form.get('code'), form.get('code_verifier'), form.get('redirect_uri'), b[0]);
        if (!c) return send(400, { error: 'invalid_request' });
        const rt = `x-rt-${rnd()}`;
        refresh.set(rt, { family: 'x', subject: c.subject, scopes: c.scopes });
        return send(200, { token_type: 'bearer', expires_in: life.x, access_token: issue('x', c.subject, c.scopes), scope: c.scopes.join(' '),
          ...(c.scopes.includes('offline.access') ? { refresh_token: rt } : {}) });
      }
      if (form.get('grant_type') === 'refresh_token') {
        const r = refresh.get(form.get('refresh_token') ?? '');
        if (!r || r.family !== 'x') return send(400, { error: 'invalid_request' });
        refresh.delete(form.get('refresh_token')!);   // X rotates refresh tokens
        const rt = `x-rt-${rnd()}`;
        refresh.set(rt, r);
        return send(200, { token_type: 'bearer', expires_in: life.x, access_token: issue('x', r.subject, r.scopes), scope: r.scopes.join(' '), refresh_token: rt });
      }
      return send(400, { error: 'unsupported_grant_type' });
    }
    if (u.pathname === '/2/oauth2/revoke') {
      const t = tokens.get(form.get('token') ?? '');
      if (t) t.revoked = true;
      refresh.delete(form.get('token') ?? '');
      return send(200, { revoked: true });
    }
    const tok = bearer(req, 'x');
    if (!tok) return send(401, { title: 'Unauthorized', status: 401 });
    if (u.pathname === '/2/users/me') return send(200, { data: { id: accounts.x, name: 'Ministry (test)', username: 'ministry_test' } });
    if (u.pathname === `/2/users/${accounts.x}/mentions` && req.method === 'GET') {
      const since = Date.parse(u.searchParams.get('start_time') ?? '');
      const data = mentions.filter((m) => !Number.isFinite(since) || Date.parse(m.created_at) >= since);
      return send(200, data.length ? { data, meta: { result_count: data.length } } : { meta: { result_count: 0 } });
    }
    if (u.pathname === '/2/tweets' && req.method === 'POST') {
      if (!tok.scopes.includes('tweet.write')) return send(403, { title: 'Forbidden' });
      const f = takeFault('x');
      if (f === 'rate_limit') return send(429, { title: 'Too Many Requests' }, { 'x-rate-limit-reset': String(Math.floor(Date.now() / 1000) + 60) });
      if (f === 'unavailable') return send(503, { title: 'Service Unavailable' });
      const t = String(json.text ?? '');
      if (t.length > 280) return send(400, { title: 'Invalid Request' });
      const post: SimPost = { id: id(), platform: 'x', account: accounts.x, text: t, created: Date.now(), deleted: false };
      posts.push(post);
      if (f === 'ambiguous') return send(504, {});
      return send(201, { data: { id: post.id, text: t } });
    }
    const tl = /^\/2\/users\/([^/]+)\/tweets$/.exec(u.pathname);
    if (tl && req.method === 'GET') {
      const since = Date.parse(u.searchParams.get('start_time') ?? '') || 0;
      return send(200, { data: posts.filter((p) => p.platform === 'x' && p.account === decodeURIComponent(tl[1]!) && !p.deleted && p.created >= since).reverse()
        .map((p) => ({ id: p.id, text: p.text, created_at: new Date(p.created).toISOString() })) });
    }
    const del = /^\/2\/tweets\/(.+)$/.exec(u.pathname);
    if (del && req.method === 'DELETE') {
      const p = posts.find((y) => y.platform === 'x' && y.id === del[1]);
      if (p) p.deleted = true;
      return send(200, { data: { deleted: true } });
    }
    return send(404, { title: 'Not Found' });
  }

  // ------------------------------------------------------------------ LinkedIn (Community Management API)
  function linkedin(req: IncomingMessage, u: URL, form: URLSearchParams, json: Record<string, unknown>, send: Send) {
    if (u.pathname === '/oauth/v2/accessToken') {
      if (form.get('client_id') !== clients.linkedin.id || form.get('client_secret') !== clients.linkedin.secret) return send(401, { error: 'invalid_client' });
      if (form.get('grant_type') === 'authorization_code') {
        const c = codeGrant('linkedin', form.get('code'), form.get('code_verifier'), form.get('redirect_uri'), form.get('client_id'));
        if (!c) return send(400, { error: 'invalid_request' });
        const rt = `li-rt-${rnd()}`;
        refresh.set(rt, { family: 'linkedin', subject: c.subject, scopes: c.scopes });
        return send(200, { access_token: issue('linkedin', c.subject, c.scopes), expires_in: life.linkedin, refresh_token: rt, refresh_token_expires_in: 31_536_000,
          scope: c.scopes.join(',') });
      }
      if (form.get('grant_type') === 'refresh_token') {
        const r = refresh.get(form.get('refresh_token') ?? '');
        if (!r || r.family !== 'linkedin') return send(400, { error: 'invalid_request' });
        return send(200, { access_token: issue('linkedin', r.subject, r.scopes), expires_in: 5_184_000, refresh_token: form.get('refresh_token'), scope: r.scopes.join(',') });
      }
      return send(400, { error: 'unsupported_grant_type' });
    }
    if (u.pathname === '/oauth/v2/revoke') {
      if (form.get('client_id') !== clients.linkedin.id || form.get('client_secret') !== clients.linkedin.secret) return send(401, {});
      const t = tokens.get(form.get('token') ?? '');
      if (t) t.revoked = true;
      return send(200, {});
    }
    if (!/^\d{6}$/.test(String(req.headers['linkedin-version'] ?? '')) || req.headers['x-restli-protocol-version'] !== '2.0.0') {
      return send(400, { status: 400, message: 'A version header is required' });
    }
    const tok = bearer(req, 'linkedin');
    if (!tok) return send(401, { status: 401, serviceErrorCode: 65601 });
    if (u.pathname === '/rest/organizationAcls') {
      return send(200, { elements: tok.scopes.includes('rw_organization_admin') || tok.scopes.includes('w_organization_social')
        ? [{ organization: accounts.linkedin, role: 'ADMINISTRATOR', state: 'APPROVED', roleAssignee: `urn:li:person:${tok.subject}` }] : [] });
    }
    if (u.pathname === '/rest/posts' && req.method === 'POST') {
      if (!tok.scopes.includes('w_organization_social')) return send(403, { status: 403 });
      if (json.author !== accounts.linkedin || typeof json.commentary !== 'string' || json.lifecycleState !== 'PUBLISHED' || json.visibility !== 'PUBLIC') {
        return send(422, { status: 422, message: 'invalid post' });
      }
      const f = takeFault('linkedin');
      if (f === 'rate_limit') return send(429, { status: 429 }, { 'retry-after': '30' });
      if (f === 'unavailable') return send(503, { status: 503 });
      const post: SimPost = { id: `urn:li:share:${id()}`, platform: 'linkedin', account: accounts.linkedin, text: json.commentary, created: Date.now(), deleted: false };
      posts.push(post);
      if (f === 'ambiguous') return send(504, {});
      return send(201, undefined, { 'x-restli-id': post.id });
    }
    if (u.pathname === '/rest/posts' && req.method === 'GET') {
      return send(200, { elements: posts.filter((p) => p.platform === 'linkedin' && p.account === u.searchParams.get('author') && !p.deleted).reverse()
        .map((p) => ({ id: p.id, commentary: p.text, createdAt: p.created, author: p.account })) });
    }
    const del = /^\/rest\/posts\/(.+)$/.exec(u.pathname);
    if (del && req.method === 'DELETE') {
      const p = posts.find((y) => y.platform === 'linkedin' && y.id === decodeURIComponent(del[1]!) && !y.deleted);
      if (!p) return send(404, { status: 404 });
      p.deleted = true;
      return send(204);
    }
    return send(404, { status: 404 });
  }

  // ------------------------------------------------------------------ Google OAuth and the YouTube Data API
  function google(req: IncomingMessage, u: URL, form: URLSearchParams, json: Record<string, unknown>, raw: Buffer, send: Send) {
    if (u.pathname === '/token') {
      if (form.get('client_id') !== clients.google.id || form.get('client_secret') !== clients.google.secret) return send(401, { error: 'invalid_client' });
      if (form.get('grant_type') === 'authorization_code') {
        const c = codeGrant('google', form.get('code'), form.get('code_verifier'), form.get('redirect_uri'), form.get('client_id'));
        if (!c) return send(400, { error: 'invalid_grant' });
        const rt = `g-rt-${rnd()}`;
        refresh.set(rt, { family: 'google', subject: c.subject, scopes: c.scopes });
        return send(200, { access_token: issue('google', c.subject, c.scopes), expires_in: life.google, refresh_token: rt, scope: c.scopes.join(' '), token_type: 'Bearer' });
      }
      if (form.get('grant_type') === 'refresh_token') {
        const r = refresh.get(form.get('refresh_token') ?? '');
        if (!r || r.family !== 'google') return send(400, { error: 'invalid_grant' });
        return send(200, { access_token: issue('google', r.subject, r.scopes), expires_in: 3599, scope: r.scopes.join(' '), token_type: 'Bearer' });
      }
      return send(400, { error: 'unsupported_grant_type' });
    }
    if (u.pathname === '/revoke') {
      const t = form.get('token') ?? '';
      const at = tokens.get(t);
      const r = refresh.get(t);
      if (!at && !r) return send(400, { error: 'invalid_token' });
      if (at) at.revoked = true;
      if (r) { for (const v of tokens.values()) if (v.family === 'google' && v.subject === r.subject) v.revoked = true; refresh.delete(t); }
      return send(200, {});
    }
    const tok = bearer(req, 'google');
    const gerr = (status: number, reason: string) => send(status, { error: { code: status, message: reason, errors: [{ reason, domain: 'youtube' }] } });
    if (!tok) return gerr(401, 'authError');
    if (u.pathname === '/youtube/v3/channels') return send(200, { items: [{ id: accounts.youtube, snippet: { title: 'Ministry test channel' } }] });
    if (u.pathname === '/upload/youtube/v3/videos' && req.method === 'POST') {
      if (!tok.scopes.includes('https://www.googleapis.com/auth/youtube.upload')) return gerr(403, 'insufficientPermissions');
      const f = takeFault('youtube');
      if (f === 'rate_limit') return gerr(403, 'quotaExceeded');
      if (f) faults.set('youtube', [f, ...(faults.get('youtube') ?? [])]);   // other faults hit the upload itself
      const snippet = (json.snippet ?? {}) as { title?: string; description?: string };
      const status = (json.status ?? {}) as { privacyStatus?: string };
      if (!snippet.title || /[<>]/.test(snippet.title + (snippet.description ?? ''))) return gerr(400, 'invalidTitle');
      const uid = `up${id()}`;
      uploads.set(uid, { channel: accounts.youtube, title: snippet.title, description: snippet.description ?? '', privacy: status.privacyStatus ?? 'private' });
      return send(200, {}, { location: `${base}/upload/youtube/v3/videos?uploadType=resumable&upload_id=${uid}` });
    }
    if (u.pathname === '/upload/youtube/v3/videos' && req.method === 'PUT') {
      const up = uploads.get(u.searchParams.get('upload_id') ?? '');
      if (!up || raw.length === 0) return gerr(400, 'badRequest');
      uploads.delete(u.searchParams.get('upload_id')!);
      const f = takeFault('youtube');
      if (f === 'unavailable') return gerr(503, 'backendError');
      // An unverified project's uploads are locked private.
      const privacy = unaudited ? 'private' : up.privacy;
      const post: SimPost = { id: `yt${id()}`, platform: 'youtube', account: up.channel, text: up.description, title: up.title, privacy, created: Date.now(), deleted: false };
      posts.push(post);
      if (f === 'ambiguous') return send(504, {});
      return send(200, { id: post.id, snippet: { title: up.title }, status: { privacyStatus: privacy, uploadStatus: 'uploaded' } });
    }
    if (u.pathname === '/youtube/v3/search') {
      return send(200, { items: posts.filter((p) => p.platform === 'youtube' && !p.deleted).reverse()
        .map((p) => ({ id: { kind: 'youtube#video', videoId: p.id }, snippet: { title: p.title, publishedAt: new Date(p.created).toISOString() } })) });
    }
    if (u.pathname === '/youtube/v3/videos' && req.method === 'DELETE') {
      const p = posts.find((y) => y.platform === 'youtube' && y.id === u.searchParams.get('id') && !y.deleted);
      if (!p) return gerr(404, 'videoNotFound');
      p.deleted = true;
      return send(204);
    }
    return gerr(404, 'notFound');
  }

  // ------------------------------------------------------------------ TikTok (Login Kit, Content Posting API)
  function tiktok(req: IncomingMessage, u: URL, form: URLSearchParams, json: Record<string, unknown>, send: Send) {
    const terr = (status: number, code: string) => send(status, { data: {}, error: { code, message: code, log_id: rnd() } });
    if (u.pathname === '/v2/oauth/token/') {
      if (form.get('client_key') !== clients.tiktok.id || form.get('client_secret') !== clients.tiktok.secret) return send(200, { error: 'invalid_client', error_description: 'client' });
      if (form.get('grant_type') === 'authorization_code') {
        const c = codeGrant('tiktok', form.get('code'), form.get('code_verifier'), form.get('redirect_uri'), form.get('client_key'));
        if (!c) return send(200, { error: 'invalid_grant', error_description: 'code' });
        const rt = `tt-rt-${rnd()}`;
        refresh.set(rt, { family: 'tiktok', subject: c.subject, scopes: c.scopes });
        return send(200, { access_token: issue('tiktok', c.subject, c.scopes), expires_in: life.tiktok, open_id: accounts.tiktok, refresh_token: rt,
          refresh_expires_in: 31_536_000, scope: c.scopes.join(','), token_type: 'Bearer' });
      }
      if (form.get('grant_type') === 'refresh_token') {
        const r = refresh.get(form.get('refresh_token') ?? '');
        if (!r || r.family !== 'tiktok') return send(200, { error: 'invalid_grant', error_description: 'refresh' });
        return send(200, { access_token: issue('tiktok', r.subject, r.scopes), expires_in: life.tiktok, open_id: accounts.tiktok, refresh_token: form.get('refresh_token'),
          refresh_expires_in: 31_536_000, scope: r.scopes.join(','), token_type: 'Bearer' });
      }
      return send(200, { error: 'unsupported_grant_type' });
    }
    if (u.pathname === '/v2/oauth/revoke/') {
      if (form.get('client_key') !== clients.tiktok.id || form.get('client_secret') !== clients.tiktok.secret) return terr(401, 'invalid_client');
      const t = tokens.get(form.get('token') ?? '');
      if (t) t.revoked = true;
      const r = refresh.get(form.get('token') ?? '');
      if (r) for (const v of tokens.values()) if (v.family === 'tiktok' && v.subject === r.subject) v.revoked = true;
      return send(200, { error: { code: 'ok' } });
    }
    const tok = bearer(req, 'tiktok');
    if (!tok) return terr(401, 'access_token_invalid');
    if (u.pathname === '/v2/user/info/') return send(200, { data: { user: { open_id: accounts.tiktok, display_name: 'Ministry (test)' } }, error: { code: 'ok' } });
    if (u.pathname === '/v2/post/publish/creator_info/query/') {
      return send(200, { data: { creator_nickname: 'ministry', privacy_level_options: unaudited ? ['SELF_ONLY'] : ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'],
        max_video_post_duration_sec: 600 }, error: { code: 'ok' } });
    }
    if (u.pathname === '/v2/post/publish/video/init/' || u.pathname === '/v2/post/publish/content/init/') {
      if (!tok.scopes.includes('video.publish')) return terr(403, 'scope_not_authorized');
      const info = (json.post_info ?? {}) as { title?: string; description?: string; privacy_level?: string };
      if (unaudited && info.privacy_level !== 'SELF_ONLY') return terr(403, 'unaudited_client_can_only_post_to_private_accounts');
      const f = takeFault('tiktok');
      if (f === 'rate_limit') return terr(429, 'rate_limit_exceeded');
      if (f === 'unavailable') return terr(503, 'internal_error');
      const src = (json.source_info ?? {}) as { video_url?: string; photo_images?: string[] };
      const pid = `v_pub_url~v2.${id()}`;
      const isPhoto = u.pathname.includes('/content/');
      const post: SimPost = { id: `73${id()}`, platform: 'tiktok', account: accounts.tiktok, text: isPhoto ? info.description ?? '' : info.title ?? '',
        title: info.title, privacy: info.privacy_level, media: src.video_url ?? src.photo_images?.[0], created: Date.now(), deleted: false };
      posts.push(post);
      tiktokPublishes.set(pid, { postId: post.id, polls: 0 });
      if (f === 'ambiguous') return send(504, {});
      return send(200, { data: { publish_id: pid }, error: { code: 'ok' } });
    }
    if (u.pathname === '/v2/post/publish/status/fetch/') {
      const p = tiktokPublishes.get(String(json.publish_id ?? ''));
      if (!p) return terr(400, 'invalid_publish_id');
      p.polls++;
      if (p.polls < 2) return send(200, { data: { status: 'PROCESSING_DOWNLOAD' }, error: { code: 'ok' } });
      const post = posts.find((y) => y.id === p.postId)!;
      // A private post has no public post id.
      return send(200, { data: { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: post.privacy === 'SELF_ONLY' ? [] : [post.id] }, error: { code: 'ok' } });
    }
    if (u.pathname === '/v2/video/list/') {
      if (!tok.scopes.includes('video.list')) return terr(403, 'scope_not_authorized');
      return send(200, { data: { videos: posts.filter((p) => p.platform === 'tiktok').reverse().map((p) => ({ id: p.id, title: p.text, create_time: Math.floor(p.created / 1000) })),
        has_more: false, cursor: 0 }, error: { code: 'ok' } });
    }
    return terr(404, 'not_found');
  }

  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url: base, clients, accounts, requests,
    consent(platform, authorisationUrl) {
      const a = new URL(authorisationUrl);
      const family = FAMILY[platform];
      const clientId = a.searchParams.get(family === 'tiktok' ? 'client_key' : 'client_id') ?? '';
      if (clientId !== clients[family].id) throw new Error('the consent address names another client');
      if (a.searchParams.get('code_challenge_method') !== 'S256' || !a.searchParams.get('code_challenge')) throw new Error('no PKCE challenge');
      const sep = family === 'meta' || family === 'tiktok' ? ',' : ' ';
      const scopes = (a.searchParams.get('scope') ?? '').split(sep).filter(Boolean);
      if (family === 'google' && a.searchParams.get('access_type') !== 'offline') throw new Error('no offline access asked');
      const code = `code-${rnd()}`;
      codes.set(code, { family, challenge: a.searchParams.get('code_challenge')!, redirect: a.searchParams.get('redirect_uri') ?? '', subject: person, scopes, clientId });
      return { code, state: a.searchParams.get('state')! };
    },
    fault(platform, f) { faults.set(platform, [...(faults.get(platform) ?? []), f]); },
    revokeAll(platform) { for (const t of tokens.values()) if (t.family === FAMILY[platform]) t.revoked = true; for (const [k, r] of refresh) if (r.family === FAMILY[platform]) refresh.delete(k); },
    posts: (platform) => posts.filter((p) => !platform || p.platform === platform),
    mediaUrl: (name) => `${base}/media/${encodeURIComponent(name)}`,
    mention: (text, authorId = '9000000000000000001') => {
      const mid = `m${Date.now()}${Math.floor(Math.random() * 1000)}`;
      mentions.push({ id: mid, text, author_id: authorId, created_at: new Date().toISOString() });
      return mid;
    },
    close: () => new Promise((r) => server.close(() => r())),
  };
}
