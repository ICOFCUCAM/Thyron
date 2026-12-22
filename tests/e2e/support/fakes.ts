import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * Stand-ins for the two outside services the publishing path needs, on
 * 127.0.0.1 only, for the end-to-end stack:
 *
 * - a credential vault speaking the KV version 2 API that core-api's
 *   KvVault uses (platform tokens never enter the database);
 * - a social platform with the publishing endpoints of core-api's
 *   OAuthConnector: POST /posts (Idempotency-Key), GET /posts?key= (lookup
 *   of an uncertain attempt) and DELETE /posts/{id} (take-down), the same
 *   fake as the publishing integration test.
 *
 * Test data only; the token below is not a secret.
 */
export const FAKE_VAULT_TOKEN = 'e2e-vault-token';
export const FAKE_VAULT_MOUNT = 'thyron';
export const FAKE_PLATFORM_TOKEN = 'e2e-platform-token';

export interface Fakes {
  url: string;
  /** Stores a secret as the vault would (for a token reference seeded in the database). */
  putSecret(path: string, data: Record<string, string>): void;
  posts(): { id: string; text: string }[];
  close(): Promise<void>;
}

async function body(req: IncomingMessage): Promise<string> {
  let s = '';
  for await (const c of req) s += c;
  return s;
}

export async function startFakes(): Promise<Fakes> {
  const secrets = new Map<string, Record<string, string>>();
  const posts = new Map<string, { id: string; text: string }>();
  let n = 0;
  const server: Server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const text = await body(req);
    res.setHeader('content-type', 'application/json');
    const send = (status: number, payload?: unknown) => { res.statusCode = status; res.end(payload === undefined ? undefined : JSON.stringify(payload)); };

    const vault = /^\/v1\/([a-z0-9_-]+)\/(data|metadata)\/(.+)$/.exec(url.pathname);
    if (vault) {
      if (req.headers['x-vault-token'] !== FAKE_VAULT_TOKEN || vault[1] !== FAKE_VAULT_MOUNT) return send(403, { errors: ['permission denied'] });
      const path = vault[3]!.split('/').map(decodeURIComponent).join('/');
      if (vault[2] === 'data' && req.method === 'GET') return secrets.has(path) ? send(200, { data: { data: secrets.get(path) } }) : send(404, { errors: [] });
      if (vault[2] === 'data' && (req.method === 'POST' || req.method === 'PUT')) { secrets.set(path, (JSON.parse(text) as { data: Record<string, string> }).data); return send(200, { data: {} }); }
      if (vault[2] === 'metadata' && req.method === 'DELETE') { secrets.delete(path); return send(204); }
      return send(405, {});
    }

    if (url.pathname.startsWith('/platform/')) {
      if (req.headers.authorization !== `Bearer ${FAKE_PLATFORM_TOKEN}`) return send(401, {});
      const key = (req.headers['idempotency-key'] as string | undefined) ?? null;
      if (req.method === 'POST' && url.pathname === '/platform/posts') {
        const existing = key ? posts.get(key) : undefined;
        const post = existing ?? { id: `post-${++n}`, text: (JSON.parse(text) as { text: string }).text };
        if (key) posts.set(key, post);
        return send(201, { id: post.id, url: `https://social.example/p/${post.id}` });
      }
      if (req.method === 'GET' && url.pathname === '/platform/posts') {
        const p = posts.get(url.searchParams.get('key') ?? '');
        return p ? send(200, { id: p.id }) : send(404, {});
      }
      const del = /^\/platform\/posts\/(.+)$/.exec(url.pathname);
      if (req.method === 'DELETE' && del) {
        for (const [k, p] of posts) if (p.id === decodeURIComponent(del[1]!)) posts.delete(k);
        return send(204);
      }
    }
    return send(404, {});
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    putSecret: (path, data) => { secrets.set(path, { ...data }); },
    posts: () => [...posts.values()],
    close: () => new Promise((r) => server.close(() => r())),
  };
}
