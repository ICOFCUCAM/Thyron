# THYRON Public API SDKs (v1 preview)

Clients of the [public API](../../../docs/api/PUBLIC-API.md), generated from
[`openapi/thyron-public-api-v1.yaml`](../openapi/thyron-public-api-v1.yaml), which is itself generated from the
platform contract. Do not edit the generated files; change the contract and regenerate:

```bash
python3 packages/contracts/tools/generate_openapi.py packages/contracts/openapi/thyron-api-v1.yaml
python3 packages/contracts/tools/generate_sdks.py
python3 packages/contracts/tools/generate_sdks.py --check   # CI: fails if a generated file differs
python3 -I packages/contracts/tools/test_sdks.py            # both SDKs against a local stub
```

| SDK | Entry point | Dependencies |
|---|---|---|
| TypeScript | [`typescript/src/index.ts`](typescript/src/index.ts) (`ThyronPublicApi`) | none (the platform's `fetch`) |
| Python | [`python/thyron_public_api/__init__.py`](python/thyron_public_api/__init__.py) (`ThyronPublicApi`) | none (the standard library) |

Both are read-only, follow `meta.next_cursor` with `all(...)`, and raise `ThyronApiError` with the problem's stable `code`,
the request id and `Retry-After` on 429. A workspace API key is a secret: use it server-side only.
