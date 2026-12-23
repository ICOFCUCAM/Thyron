# 03 — AI agent system

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-03 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

---

## 1. Supervisor-and-worker model (sources A, C, F)

The AI system consists of one supervisor and specialised agents. (Source F)

The AI orchestration layer uses a supervisor-and-worker model. The supervisor coordinates work, but does not receive unrestricted publishing authority. (Source C)

### 1.1 Current agent list (source F, engineering baseline)

| Agent | Responsibility |
|---|---|
| Executive Supervisor | Task coordination |
| Research | Public information research |
| Verification | Source and factual checks |
| Policy Documentation | Policy explanations |
| Content | Draft production |
| Graphics | Visual production |
| Video | Video production |
| Editorial | Quality and disclosure checks |
| Publishing Preparation | Format and validate approved content |
| Monitoring | Public information monitoring |
| Engagement | Public enquiry assistance |
| Analytics | Reports and metrics |

Reconciliation R-16: source F lists a supervisor and 11 agents. Sources A and C also had a compliance agent ("Compliance Checking Agent — checks platform and legal requirements"). The compliance *service* remains in F. Until the owner decides, the Baseline 1.0 list below is kept.

Editor's note (GAP, R-11): the intelligence modules sold in source E (threat detection, crime intelligence support, evidence management, incident management) will need agents or workers of their own. They are not yet specified.

### 1.2 Baseline 1.0 agent list (source C, kept pending R-16)

Central supervisor: **AI Executive Director** — coordinates tasks, assigns permissions, monitors execution and enforces operating policies.

| # | Agent | Responsibility (source A wording) |
|---|---|---|
| 01 | Research Agent | Collects public information and sources |
| 02 | Source Verification Agent | Checks claims and evidence |
| 03 | Policy Documentation Agent | Explains policies and legislation |
| 04 | Content Creation Agent | Drafts articles and statements |
| 05 | Image and Graphics Agent | Produces graphics and infographics |
| 06 | Video Production Agent | Creates approved video materials |
| 07 | Editorial Quality Agent | Checks quality, sourcing and disclosures |
| 08 | Publishing Preparation Agent | Prepares approved materials for publication |
| 09 | Public Information Monitoring Agent | Monitors public information |
| 10 | Public Enquiry Assistant | Identifies questions and drafts factual replies |
| 11 | Compliance Checking Agent | Checks platform and legal requirements |
| 12 | Analytics Reporting Agent | Produces operational and performance reports |

Agent 08 was "Publishing Agent — publishes approved materials" in source A. Source C renamed it "Publishing Preparation Agent" because no agent may publish directly (section 5), and source F defines it as "Format and validate approved content". Source A's original names are in the [appendix](appendix-superseded.md#2-original-agent-names-source-a).

---

## 2. AI task lifecycle (source F)

```text
CREATED
  ↓
VALIDATING
  ↓
QUEUED
  ↓
EXECUTING
  ↓
REVIEW_REQUIRED
  ↓
APPROVED / REJECTED
  ↓
COMPLETED
```

Editor's note: F's SQL (`ai.tasks.status`, default `'queued'`) and events (`ai.task.created`, `ai.task.completed`, `ai.task.failed`) imply a `FAILED` state that the lifecycle diagram does not show. Proposal: `FAILED` reachable from `VALIDATING` and `EXECUTING`; status values stored in lower case to match the SQL default.

---

**Implemented in M6 (editor).** The lifecycle is enforced in the database ([ADR-0029](adr/0029-ai-orchestration-and-content-studio.md), migration 0017), with `EXECUTING → CANCELLED` and `QUEUED → FAILED` added. People create, validate, queue, cancel and review tasks; only the AI worker executes them. A task that needs review stops at `REVIEW_REQUIRED`, and a person's decision (`APPROVED` or `REJECTED`) is recorded with who and when. Sub-tasks of the supervisor's content package go from `EXECUTING` to `COMPLETED`, and the package as a whole is reviewed.

---

## 3. How agents communicate (source A)

The agents communicate through structured tasks rather than uncontrolled conversations.

Worked example (agent names as in F):

1. A client requests a public policy explainer.
2. The Research agent retrieves authoritative documents.
3. The Verification agent checks factual claims.
4. The Content agent prepares a draft.
5. The Graphics agent creates supporting graphics.
6. The Editorial agent checks sources, authorship and disclosures.
7. A human editor approves publication.
8. The Publishing Preparation agent formats and validates the approved material, and the Publishing Service distributes it.
9. The Analytics agent reports the resulting reach and engagement.

---

## 4. Prohibited agent actions (sources A, F)

The agents must never independently decide to:

- create accounts;
- impersonate people;
- manufacture public reactions, public identities, artificial engagement or deceptive political support;
- circumvent platform controls.

---

## 5. Separation of recommendation and action (sources C, F)

**Important separation:** AI agents create recommendations and proposed tasks. The service responsible for the action validates permissions, policy and approval before execution. (Source C)

AI must not access platform credentials directly. Publishing authority belongs to the publishing service, which checks account permissions, client policy and editorial approval. (Source F)

The publishing path that enforces this is in [08, section 3](08-security.md#3-critical-security-principle-source-a), and the AI security controls are in [08, section 6](08-security.md#6-ai-security-sources-c-f).

**Implemented in M6 (editor).** Recommendation and action are separated in the database ([ADR-0029](adr/0029-ai-orchestration-and-content-studio.md)):
- An agent's tools are fixed in `global.ai_agents`. Every step goes through `ai.record_step`, which refuses a tool the agent does not hold.
- A tool the model asks for is never run on its word.
- The worker can write only a draft version of the item its task is about, and only for an agent holding `draft.write`.
- Only a person verifies a source or reviews a result.
- No agent can reach platform credentials or publish.

---

## 6. The LLM provider gateway and its providers (M19, editor)

Every model call goes through the LLM provider gateway (`services/core-api/src/ai/gateway.ts`); no agent calls a provider itself. The owner chose Claude (Anthropic) as THYRON's AI provider, with OpenAI and the Hetzner Inference API as fallbacks (D-37). Nothing in the code chooses for a deployment: the provider, the model, the processing region and the endpoint are each deployment settings, and with none set the AI worker is off.

### 6.1 The ordered provider chain

A deployment lists its providers in order: the primary (`AI_PROVIDER`) and up to three fallbacks (`AI_FALLBACK_PROVIDERS`). Each has its own key, model, processing region and, for the hosted chat-completions providers, endpoint. Supported providers: `anthropic` (Messages API through the official SDK, structured outputs), `openai` (Chat Completions with a strict JSON schema), `hetzner` (the Hetzner Inference API, OpenAI-compatible) and `self_hosted` (an inference server in the customer's country or premises, spec 10 §6.3).

For each model call of a task:

1. **Residency first.** When the task starts, the worker reads the regions where it may be processed (`ai.permitted_ai_regions()`, migration 0040): the national environment's AI processing regions, narrowed to the customer's registered AI locations when it has live deployment registrations. A provider whose region is not among them is passed over (`not_permitted`); the task is never sent to it. The database refuses to record a call to such a provider, and refuses a task's serving region outside the country's AI regions at the start and mid-task.
2. **Fallback only on an outage.** The first permitted provider is asked. The next permitted one is asked only when the failure is outage-like: no connection, a timeout, a 5xx status, rate limiting or overload (429, 529). A refusal, a content-policy result, output that does not match the schema, a truncated answer, a rejected request or refused credentials end the call there: no other provider is asked to do what one declined, or what is wrong with the request itself. (Anthropic's own server-side refusal fallback to another Claude model, `AI_FALLBACKS`, is separate and stays within Anthropic.)
3. **Fail closed.** With no permitted provider, or every permitted provider out, the task fails with `ai.no_permitted_provider` or `ai.providers_unavailable` (a single provider keeps its own reason). A task whose first provider cannot start in a permitted region is refused by the database (`ai.region_not_allowed`, `ai.region_not_registered`).
4. **Recorded.** Every provider asked or passed over is recorded, in order, in `ai.provider_calls` (provider, model, region, outcome, reason, duration), append-only. The provider that served is written on the task (`model_provider`, `model_name`, `model_region`), which the customer sees with the task, and the `model.generate` step lists the providers asked and whether a fallback served.
5. **Keys server-side.** Each key is read from the API process's environment (from the secret store) and handed to its provider alone. Keys are never part of the configuration object, never logged, never in a task, an event or an error; logs hold only metadata (provider, endpoint host, attempt, status, duration).
6. **Metrics and alerts.** `thyron_ai_gateway_requests_total` (by provider, region, outcome and country), `thyron_ai_provider_fallback_served_total` and `thyron_ai_provider_unavailable_total`; alerts THY-MON-48 (a provider failing, tasks moving to a fallback) and THY-MON-49 (tasks failing because no permitted provider could serve them).

### 6.2 What a deployment sets

| Setting | Meaning |
|---|---|
| `AI_PROVIDER` | The primary: `anthropic`, `openai`, `hetzner` or `self_hosted`; `none` (default) turns the AI worker off |
| `AI_MODEL`, `AI_PROVIDER_REGION` | The primary's model (an opaque name from the provider agreement) and processing region (in the national environments' region vocabulary) |
| `AI_FALLBACK_PROVIDERS` | The fallbacks in order, comma-separated, at most three, none repeating the primary |
| `AI_ANTHROPIC_MODEL`, `AI_ANTHROPIC_REGION`; `AI_OPENAI_MODEL`, `AI_OPENAI_REGION`; `AI_HETZNER_MODEL`, `AI_HETZNER_REGION`; `AI_SELF_HOSTED_MODEL`, `AI_SELF_HOSTED_REGION` | Each fallback's own model and region; required for a provider listed as a fallback, refused otherwise |
| `AI_REGISTERED_LOCATIONS` | The registration's AI processing locations; when given, start-up refuses any provider region outside them (required with `self_hosted`) |
| `AI_OPENAI_ENDPOINT`, `AI_HETZNER_ENDPOINT` | The https chat-completions endpoint of each hosted provider (for OpenAI, the project's endpoint, regional where the project has data residency). No address is compiled in |
| `AI_HOSTED_TIMEOUT_MS` (120000), `AI_HOSTED_MAX_TOKENS` (16000), `AI_HOSTED_MAX_RETRIES` (2) | Limits for OpenAI and Hetzner calls; retries only where the server did not process the request (refused connection, 429, 502–504), never a timeout |
| `AI_HETZNER_STRUCTURED_OUTPUT` | `json_schema` (default), `json_object` or `none`, in case the service does not accept a JSON schema |
| `AI_EFFORT`, `AI_FALLBACKS`, `AI_INFERENCE_GEO` | Anthropic only, wherever it is in the chain |
| `AI_SELF_HOSTED_*` | The self-hosted server ([self-hosted AI](../../services/core-api/docs/self-hosted-ai.md)) |
| Keys (secret store, API process only) | `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `HETZNER_INFERENCE_API_KEY`, `AI_SELF_HOSTED_TOKEN` (with `AI_SELF_HOSTED_AUTH=bearer`); each required when its provider is in the chain |

The regions given must be the provider's real processing regions under THYRON's agreement with it, and each must be in the AI processing regions of every country the deployment serves that is to use that provider; a country that permits none of the chain's regions gets no AI processing (`ai.no_permitted_provider`) rather than processing elsewhere. The Hetzner Inference API is described by Hetzner as experimental and runs in Europe only (D-37), so it can serve only countries that permit AI processing in its European region.

**Not verified.** Hetzner's documentation (docs.hetzner.com) could not be reached when the adapter was written, so it follows the plain OpenAI-compatible shape (bearer key, `max_tokens`, temperature 0, JSON-schema output) and is tested only against a simulator of that shape. Before a deployment relies on it, check its endpoint, authentication, structured-output support, error statuses and processing location against Hetzner's documentation and terms. The OpenAI and Anthropic adapters are likewise tested against local simulators of their APIs, not the live services.
