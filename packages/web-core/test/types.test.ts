// Compile-time checks of the client's types (tsc runs over test/). The
// calls are never awaited against a server.
import { describe, expect, expectTypeOf, it } from 'vitest';
import { createApiClient, type components } from '../src/index.js';

describe('typed client', () => {
  it('derives parameters, bodies and data from the contract', () => {
    const client = createApiClient({ baseUrl: 'https://api.example.test/api/v1', getAccessToken: () => null, fetch: (async () => new Response()) as typeof fetch });
    const check = () => {
      expectTypeOf(client.get('/identity/me')).resolves.toEqualTypeOf<components['schemas']['Me']>();
      expectTypeOf(client.get('/content/{contentId}', { path: { contentId: 'x' } })).resolves.toHaveProperty('id');
      expectTypeOf(client.paginate('/global/language-packs')).toEqualTypeOf<AsyncIterable<components['schemas']['LanguagePack']>>();
      // @ts-expect-error the path parameter is required
      void client.get('/content/{contentId}');
      // @ts-expect-error not a path of the contract
      void client.get('/no/such/path');
      // @ts-expect-error a POST needs its body
      void client.post('/publishing/jobs', {});
      // @ts-expect-error only collections can be paginated
      void client.paginate('/identity/me');
    };
    expect(typeof check).toBe('function');
  });
});
