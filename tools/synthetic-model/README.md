# Synthetic model (M17)

**For test environments with synthetic data only. Not a language model, and never used for a customer.**

`synthetic-model.ts` answers THYRON's AI agents through the chat-completions
interface that core-api's self-hosted provider speaks
(`services/core-api/src/ai/self-hosted.ts`). It builds a deterministic,
schema-valid answer from the request itself, for each output kind of
`services/core-api/src/ai/agents.ts` (draft, verification, review, research,
summary), and marks every text it writes `[SYNTHETIC]`:

- a draft restates the brief and the current version, cites only the sources it was given, and asks for every fact to be confirmed;
- a claims check lists the item's sentences and marks every one `unclear`, never `supported`;
- a review notes that no judgement was made, and flags an item with no sources or with text that reads like instructions;
- a summary counts the observations, groups them all in one theme and reports text that tries to give instructions.

What it is for: showing, with no AI provider account and no key, that the AI
path works end to end (the task queue, the worker, the gateway, schema
validation, tools checked, disclosed versions, review by people), and
measuring that path's throughput apart from a real model's latency. It says
nothing about the quality of a real model's writing or its cost.

```sh
node tools/synthetic-model/synthetic-model.ts [--host 127.0.0.1] [--port 9500]
```

| Setting | Meaning |
|---|---|
| `SYNTHETIC_MODEL_LATENCY_MS` | Added before each answer (default 0), to simulate a model's time |
| `SYNTHETIC_MODEL_TOKEN_FILE` | If set, requests must carry `Authorization: Bearer <the file's content>` |

core-api uses it as any self-hosted server: `AI_PROVIDER=self_hosted`,
`AI_SELF_HOSTED_ENDPOINT=http://<host>:<port>/v1/chat/completions`,
`AI_MODEL=synthetic`, and a region the country allows. It logs one metadata
line per request (status, output kind, duration), never the prompt, the
answer or the token. Node 22 runs it as it is (no dependencies; Node 22.12
needs `--experimental-strip-types`).

Used by the hosted test site (`THYRON_TEST_AI_PROVIDER=synthetic`,
[infra/test-site](../../infra/test-site/README.md#switching-ai-on)), the
efficiency test environment ([infra/efficiency](../../infra/efficiency/README.md))
and core-api's integration test `test/integration/working-product-ai.test.ts`.
`node --test tools/synthetic-model/test/*.test.ts` runs its own tests.
