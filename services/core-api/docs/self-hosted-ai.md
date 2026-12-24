# In-country AI: the self-hosted provider and model packs (M14)

A sovereign or private THYRON site keeps AI processing inside its country or
on its own premises (spec 10 §6.3 "AI without foreign providers", §6.4 "a
self-hosted model pack"; NFR-DRS-03). The AI worker then calls an inference
server that the site runs itself, through the provider gateway like any other
provider (ADR-0007, ADR-0029). This page says how to configure it, how to size
and run the server, and how the site proves which model it runs.

THYRON names no model. Which model a site runs is decided per deployment by
the customer and THYRON's AI governance, recorded in a signed model pack, and
configured as an opaque string.

## 1. What the provider does

`AI_PROVIDER=self_hosted` (`src/ai/self-hosted.ts`, on the shared
chat-completions client in `src/ai/chat-completions.ts`) sends each model call as
one HTTP `POST` to a chat-completions endpoint: the interface served by vLLM,
llama.cpp's server, Hugging Face TGI, Ollama and most other inference
servers.

- **Request.** `model` (the configured name, as given), `messages` (THYRON's
  agent instructions as the `system` message; the task, with untrusted
  material marked, as the `user` message), `max_tokens` (the task's remaining
  budget, at most 16,000 and at most `AI_SELF_HOSTED_MAX_TOKENS`),
  `temperature: 0`, `stream: false`, and `response_format` as configured:
  the agent's output schema as a JSON schema (`json_schema`, default),
  `json_object`, or none.
- **Answer.** Read from `choices[0].message.content`, parsed as JSON (a reply
  in a Markdown code fence is accepted; nothing else is repaired) and
  validated against the agent's schema. Anything else is `invalid_output`,
  and the worker asks once more, as for every provider. `finish_reason:
  "length"` is `truncated`; a `refusal` or `finish_reason: "content_filter"`
  is `refused`. Token use comes from `usage`; a server that reports none is
  charged an estimate (four characters a token), so budgets still bind.
- **Errors.** 401 and 403 mean the server refused THYRON's credentials; other
  error statuses, timeouts and unreachable servers fail the step with a short
  reason. The response body is never copied into a reason or a log.
- **Retries, only where safe.** Inference has no side effects, but a retry
  repeats expensive work, so a request is retried (up to
  `AI_SELF_HOSTED_MAX_RETRIES`, with doubling delays) only when no reply was
  received because the connection was refused or reset, or when the server
  says it is overloaded (429, 502, 503, 504). A timeout is not retried: the
  server may still be computing.
- **Cancellation.** When the worker shuts down, a call in progress is
  cancelled, its task fails with "The request to the self-hosted model was
  cancelled", and no new task is taken.
- **Logs.** One line per attempt with metadata only: provider, target (scheme,
  host and port), attempt, HTTP status or error kind, duration, and whether it
  will retry. Never the prompt, the answer, a response body or the token.

### Region checks

The provider's `region` is `AI_PROVIDER_REGION`, the location label of the
inference server in the registration's vocabulary (for example the data
centre label `ai_processing_locations` lists). It is checked three times:

1. **At start-up:** `AI_REGISTERED_LOCATIONS` (required for `self_hosted`)
   lists the AI processing locations of the deployment registration, as the
   Terraform output `deployment_registration.ai_processing_locations` gives
   them. Start-up refuses a region outside them.
2. **Per task, by the database:** the region must be one of the country's AI
   processing regions (`national.environments.ai_processing_regions`,
   migration 0017, `ai.region_not_allowed`) …
3. … and, when the customer has a live deployment registration, one of its
   AI processing locations (migration 0023, `ai.region_not_registered`).

A refused task fails before the server is called.

## 2. Configuration

Since M19 the self-hosted server can also be a fallback of another primary
(`AI_FALLBACK_PROVIDERS=self_hosted`, with `AI_SELF_HOSTED_MODEL` and
`AI_SELF_HOSTED_REGION` in place of `AI_MODEL` and `AI_PROVIDER_REGION`):
for example an in-country model that serves the tasks of a country whose
rules permit no foreign provider region, or that takes over during an outage
(spec 03 §6).

All of it is deployment configuration (core-api `src/config/config.ts`);
nothing is compiled in and there are no defaults for the model, the endpoint
or the location.

| Setting | Required | Meaning |
|---|---|---|
| `AI_PROVIDER` | yes | `self_hosted` |
| `AI_MODEL` | yes | The model name the server serves, passed through as given: letters, digits and `. _ : / @ + -`, up to 200 characters. It must equal the model pack's `model.name`. |
| `AI_PROVIDER_REGION` | yes | The inference server's location label |
| `AI_REGISTERED_LOCATIONS` | yes | The registration's AI processing locations, comma-separated |
| `AI_SELF_HOSTED_ENDPOINT` | yes | The full chat-completions URL, e.g. `https://inference.thyron.internal:8443/v1/chat/completions`. https in production; no user name or password in it |
| `AI_SELF_HOSTED_AUTH` | no | `none` (default) or `bearer` |
| `AI_SELF_HOSTED_TOKEN` | with `bearer` | The bearer token, from the secret store (`thyron/worker-ai` in the base manifests), workers only. Checked for presence; never part of the configuration object, logs or errors |
| `AI_SELF_HOSTED_CA_FILE` | no | PEM bundle of the CA that signs the server's certificate (a private CA). Read once at start-up; start-up fails if it cannot be read. TLS 1.2 or later |
| `AI_SELF_HOSTED_TIMEOUT_MS` | no | Whole-request timeout, 1,000–900,000 ms (default 120,000) |
| `AI_SELF_HOSTED_MAX_TOKENS` | no | Output token cap, 256–200,000 (default 8,000) |
| `AI_SELF_HOSTED_MAX_RETRIES` | no | 0–5 (default 2) |
| `AI_SELF_HOSTED_STRUCTURED_OUTPUT` | no | `json_schema` (default), `json_object` or `none`, as the server supports |

`WORKER_DATABASE_URL` is required as for every provider. Only the worker
Deployment gets these settings; the API keeps `AI_PROVIDER=none`.

## 3. Sizing and running the inference server

The figures below are rules of thumb to plan hardware with; the evaluation
in the model pack (section 4) is what decides.

**What THYRON asks of the model.** Each call carries the agent's instructions
(about 1,000 tokens), the task and its material, and returns at most 16,000
tokens (`AI_SELF_HOSTED_MAX_TOKENS` lowers that). Material is bounded by the
worker: a content item's latest version (body up to 20,000 characters, about
5,000 tokens) and up to 50 sources; earlier steps' results in a content
package; an observation summary reads up to 200 observations of up to 2,000
characters (about 100,000 tokens). Plan a context window of at least 32,000
tokens for content work, and about 128,000 tokens if observation summaries
are used, or keep collection tasks smaller. Task budgets are in
`global.ai_task_types.max_tokens` (30,000 to 200,000 tokens a task).

**Memory.** Weights need about (parameters × bytes per parameter): 2 bytes at
16-bit, 1 byte at 8-bit, about 0.5 byte at 4-bit quantisation. Add the
key-value cache for the context and concurrency you serve (it grows with
context length × concurrent requests) and 10–20% headroom. Record the
accelerator memory and quantisation the evaluation used in the pack's
`serving` block, and serve with the same.

**Throughput.** Measure tokens per second on the site's hardware with a
representative task mix. A content package is four calls in sequence; the
worker runs tasks one at a time per replica (`AI_RUN_ON_REQUEST`,
`AI_RUNNER_INTERVAL_MS`), so concurrency at the server is at most the number
of worker replicas. Set `AI_SELF_HOSTED_TIMEOUT_MS` above the slowest
expected call (maximum output tokens ÷ measured tokens per second), with a
margin.

**Availability.** Run at least two server replicas behind one in-cluster
Service or load balancer, on separate hosts with separate accelerators, so a
failure or a model update does not stop AI work. While no server answers,
tasks fail with a reason and people can ask again; nothing else in THYRON
depends on AI.

**Placement and network.**

- Run the server in the country, at a location listed in the registration's
  `ai_processing_locations`, and label it so (`AI_PROVIDER_REGION`).
- Give it no route out of the site: the server needs no internet access once
  the weights are loaded. Load weights from the model pack, not from a
  public model hub at start-up.
- Allow the worker pods, and only them, to reach it: the on-premises overlay
  has a NetworkPolicy for this (`infra/k8s/overlays/on-premises`,
  `allow-inference`). The base policy's general HTTPS rule excludes private
  addresses, so an in-site server is unreachable without it.
- Serve TLS with a certificate from the site's private CA, and give the
  worker that CA (`AI_SELF_HOSTED_CA_FILE`). Put a bearer token in front of
  the server (most servers take an API key option, or use a proxy) and keep
  it in the secret store.
- Turn off the server's own request and prompt logging, or keep those logs
  under the same retention and access rules as the data (spec 22): prompts
  hold customer material.

**Operating.** Serve exactly the weights of the approved pack. Verify them
before each start and after any change:

```bash
thyron-release model-pack verify --pack model-pack.signed.json --trusted-keys trusted-keys.json \
  --weights /srv/models/<pack directory> --model "$AI_MODEL"
```

Record the verification in the site's evidence (spec 10 §6.4; the
installation record of `tools/sovereign-install` carries it when the pack is
part of the installation). Report the server in `verify-site`'s site
description under `observed.ai_providers` (`self_hosted: true`, its location)
and `observed.endpoints` (role `ai_processing`).

A new model, a new revision or a new quantisation is a new pack: evaluate it,
have it approved and signed, verify it on site, then change `AI_MODEL` and
roll the workers.

## 4. Model packs

The model pack manifest (`thyron.model-pack/1`) records the model name as
configured, its version, the SHA-256 of every weights file and their
combined digest, the licence and who reviewed it, the evaluation record and
whether it passed, and who approved the model. It is signed with a key
trusted for the purpose `model_pack` (`packages/release-tools`,
`model-pack sign|verify`; format in its README). Signing refuses a pack whose
evaluation did not pass; verification refuses an altered pack, an untrusted
or wrong-purpose key, a pack signed in the future, a configured model other
than the pack's, and any weights file missing, altered or added.

What the evaluation covers is for THYRON's AI governance and the customer to
set per deployment. It should at least show that the model, at the served
quantisation, returns answers that match THYRON's output schemas, follows the
agents' rules on untrusted material (the S-010 injection cases), writes the
site's languages acceptably, and fits the sizing above. Keep the record
itself with the approver; the pack names it.

## 5. Packaging the server in the site's cluster (M21)

`infra/k8s/components/self-hosted-inference` is a reference packaging for a
server in the same cluster as THYRON. It holds no weights and names no
model; replace its placeholders (`.invalid` hosts, the storage class, the
image and its arguments, the hardware request) with the site's own:

- namespace `thyron-inference`, labelled `thyron.io/role=inference` so the
  workers' `allow-inference` policy admits it, with Pod Security `restricted`;
- `PersistentVolumeClaim/model-pack`, mounted read-only: the site copies the
  approved pack's weights onto it and verifies them (section 3, "Operating")
  before the server starts; the server reads the served name from the pack
  directory, so the name the worker sends (`AI_MODEL`) is the pack's;
- `Deployment/inference`: two replicas on separate hosts, TLS from the
  `inference-tls` Secret (a certificate from the site CA), the bearer token
  from `inference-token` (the same value as the workers'
  `AI_SELF_HOSTED_TOKEN`), request logging off, read-only root file system;
- `Service/inference` on 8443, so `AI_SELF_HOSTED_ENDPOINT` is
  `https://inference.thyron-inference.svc:8443/v1/chat/completions`;
- `NetworkPolicy/inference`: ingress from THYRON's workers only, no egress.

Add it to the site's overlay as a resource next to `../../base`. Render and
check it with `python3 -I infra/tools/render_kustomize.py
infra/k8s/components/self-hosted-inference` and
`python3 -I infra/tools/check_policies.py`.

**The M21 controls with a self-hosted server.** The server is one provider of
the chain like the others (spec 03 §6.3): the staff console can order it and
choose among `AI_SELF_HOSTED_ALTERNATIVE_MODELS` (further approved packs the
same server serves; none by default), and customers can choose it. List it in
`AI_STREAMING_PROVIDERS` only if the server streams chat completions as
server-sent events (`stream: true`, a final usage chunk); otherwise answers
arrive whole. Speech and image text (`AI_MEDIA_CAPABILITIES`) stay off unless
the server's model pack was evaluated for that work and the owner decided to
offer it. Evaluation runs (spec 03 §6.5) call the server through the gateway
like any task, so a pack's prompts can be evaluated on site before release.
