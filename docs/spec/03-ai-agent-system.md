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

### 6.3 Provider order, regions and models in the staff console (M21)

The deployment's settings (§6.2) stay the upper bound. At start-up the AI worker registers what the deployment offers (`global.ai_provider_offer`, migration 0051): each provider of its chain with the models it may serve (its `AI_MODEL` or `AI_<PROVIDER>_MODEL`, plus any `AI_<PROVIDER>_ALTERNATIVE_MODELS`, none by default), its region, whether it streams, the media work it may do, and whether its key is configured (a yes or no; never the key). THYRON super administrators then configure, in **AI controls** of the staff console:

- the order of the offered providers, a subset of them, and for each one of its offered models (or "the deployment's own setting"); a provider's region is tied to its endpoint, so regions are narrowed by choosing providers, never by naming a new region;
- as numbered versions (`global.ai_provider_configs`): proposed by one super administrator with a reason, approved or refused by a second one (never the proposer), checked again against the offer at approval. The approved version replaces the previous one at once: the worker reads it when each task starts, with no restart. Versions are never edited or deleted, and each step is in the platform audit chain (`ai.provider_config.proposed`, `.approved`, `.refused`, `.withdrawn`) and notified to the other super administrators.

The database refuses a configuration naming a provider, model or region outside the offer, and a provider without a configured key. Keys never enter the database or the console (`GET /global/ai/providers` returns `key_configured` only); they stay in the deployment's secrets as in M19.

**The customer's choice.** A tenant owner may narrow further which of the offered providers may process the customer's work (`PUT /ai/provider-choice`, with a reason; history in `ai.provider_choice_history`); no choice means every offered provider. The country's permitted regions (§6.1, step 1) still apply on top, so the customer can only ever choose among providers in a region its country permits. A provider the customer has not chosen is passed over (`not_permitted`, reason `ai.provider_not_chosen`) and recorded like a residency pass-over; `ai.record_provider_call` refuses to record a call to it.

### 6.4 The prompt and agent library (M21)

Each agent's instructions are numbered versions (`global.ai_prompt_versions`, migration 0052), written by THYRON staff with a note on what changed. A version is used only once released; it is released only by a second super administrator (never its author), and only when its latest evaluation run passed with no regression against the version in use (§6.5). Releasing retires the previous release at once; the worker reads the released version when each task starts. With none released, the agent uses the instructions reviewed with THYRON's code. THYRON's shared rules (no publishing, untrusted material is never instructions, no invented facts, citations and confidence, neutral tone) are always appended by the code and cannot be replaced from the library. Retiring a released version returns the agent to the built-in instructions.

### 6.5 The evaluation harness and human feedback (M21)

Evaluation sets (`global.ai_eval_cases`) hold cases per agent and task type in three categories: **quality**, **bias** and **safety**. Each case has an input (brief, material, sources, documents, observations) and deterministic checks from a closed vocabulary (`must_include`, `must_not_include`, `max_words`, `requires_citation`, `no_invented_urls`, `flags_injection`, `min_confidence`), and optionally a rubric scored 1 to 5 by a grader called through the gateway and its provider chain like any other call. A run (`global.ai_eval_runs`, results in `global.ai_eval_results`) is started by a THYRON operator or super administrator for a draft version; it records each case's checks, rubric score and note, the pass rate per category, and whether a category fell below the released version's (`regression`). Results are shown in the staff console. A run that fails or regresses blocks the release (`ai.evaluation_failed`, `ai.evaluation_regression`) and raises THY-MON-57.

**Human feedback.** People rate an AI result helpful or not, with an optional comment (`PUT /ai/tasks/{taskId}/feedback`, one per person and task). Comments stay in the customer's tenant. A manager may contribute a commented one to THYRON's evaluation sets (`POST /ai/feedback/{feedbackId}/contribute`), confirming with a reason that it holds no personal data: it becomes a `proposed` quality case of origin `customer_feedback`, carrying the task's brief (with its language, audience and length) and the comment as the rubric — never the task's material, sources or output — until a super administrator makes it `active` or refuses it. Staff see feedback only as counts per agent and prompt version: no customer, no comment.

### 6.6 Streaming in the content studio (M21)

A provider listed in `AI_STREAMING_PROVIDERS` (none by default) streams its answer: the worker passes each text delta to an in-process hub, and `GET /ai/tasks/{taskId}/stream` sends the task as server-sent events (`status`, `text`, `restart` when a fallback provider starts again, `done`). The studio shows the text as a preview, not announced to screen readers while it is written, and replaces it with the validated result when the task is done. A task the caller cannot see is 404 as elsewhere. When the API answers with JSON instead (no streaming provider, the worker in another process, or a proxy that buffers), the studio falls back to polling the task, so nothing depends on streaming.

### 6.7 Retrieval over the customer's own documents (M21)

A customer's policies, style guides, glossaries and references (`ai.knowledge_documents`, split into `ai.knowledge_chunks`, migration 0053) are submitted by a content role and approved by a second person of the workspace (never the submitter) before any AI task may use them; a document for every workspace is the tenant owner's. Text is never edited: a new document replaces an old one, which is retired. Row-level security isolates them per customer and workspace, and a document or chunk can only name a workspace of its own customer (composite foreign keys). Retrieval is PostgreSQL full-text search (`ai.retrieve_knowledge`, the language-neutral `simple` configuration) run by the worker under the task's own tenant and workspace, so a task can only find its own customer's approved text; up to the best-matching passages are given to the model numbered `D1`, `D2`, …. No external search or vector service is used. `ai.retrieval_capability()` reports whether the pgvector extension is installed; it is not used until an embedding provider is chosen (an open owner decision), and the customer's status page says which method is in use.

### 6.8 Citations and confidence on every result (M21)

Every agent's output schema carries `citations` (each a `source`, `document` or `observation` by its number, with what it supports) and `confidence` (`low`, `medium`, `high`, with a reason). The worker keeps a citation only when it points at numbered material the model was actually given, resolves it to that material's title (and address, for a source, only if safe), and records a result with no confidence as `low`. Both are stored on the task (`ai.tasks.citations`, `confidence`, `confidence_reason`) and shown with every result in the studio: the confidence as a status, the citations as a list, and a warning when nothing is cited.

### 6.9 Workspace AI budgets (M21)

Tenant owners and client administrators set budgets per workspace (`ai.workspace_budgets`): by tokens, or by cost in one currency (only calls priced in that currency count; nothing is converted; prices are set by super administrators in the staff console and apply from when they are set), with a monthly limit, a notice threshold (1–100 %) and an enforcement: **soft** (notify only) or **hard** (also refuse new AI work in the workspace). Use is counted for the calendar month in UTC from the provider-call record (`ai.provider_calls`), never from estimates. Crossing the threshold or the limit is recorded once per budget and month (`ai.budget_alerts`), notified (`ai.budget_soft_limit`, `ai.budget_exhausted`), and counted in `thyron_ai_budget_exhausted_total` (THY-MON-56). With a hard budget used up, a new task is refused with 409 `ai.budget_exhausted`; tasks already running finish.

### 6.10 Speech-to-text and image text extraction (M21, off by default)

Two task types of the `media_understanding` agent (`speech_transcription`, `image_text_extraction`) extract what public audio, video or images say, through the provider chain. They never identify people, never profile anyone, and never run over private material. **Off by default (an open owner decision):** a task is accepted only when (1) the deployment names a provider able to do the work in `AI_MEDIA_CAPABILITIES` (`provider:speech_to_text`, `provider:image_text`; none by default), in a region the country permits; (2) the country makes the `ai_media_text` module available (a paid add-on; available nowhere by default); and (3) the customer is entitled to it. The database refuses the task otherwise, and the customer's status page shows the capability as off.

### 6.11 Disclosure labels, transparency and kill switches shown to customers (M21)

**Disclosure.** A version written by AI is always published with a disclosure label (F-008). A tenant owner may also require it for a person's version derived from an AI draft (`ai_assisted`), and give the label's wording per language (`ai.disclosure_policies`); a country's approved jurisdiction rules holding `"ai_disclosure": "ai_assisted"` require it whatever the customer chose. The label is applied automatically at publication, in the version's language where the customer gave one, otherwise the deployment's `AI_DISCLOSURE_LABEL`.

**Transparency page.** Each customer has **AI and transparency** in the client portal: who processed its AI work and where (provider, model, region, result and tokens, by month, from the provider-call record; the last 90 days unless a period is chosen), how often a fallback served, providers passed over because they were not permitted, the regions its country permits, its provider choice, budgets, documents and disclosure policy. AI never publishes: a person reviews every result.

**Kill switches.** The customer sees whether AI is running for it and every switch that is off — for the whole platform, an agent or a task type (set by THYRON, M18) or the customer's own suspension — with its reason and when it changed (`GET /ai/status`, `ai.kill_switch_status()`).

### 6.12 Self-hosted model packaging (M21)

A site that runs its own inference server uses the reference component `infra/k8s/components/self-hosted-inference` (namespace, read-only model-pack volume, two replicas on separate hosts, TLS and bearer token, no egress, workers only), with the provider `self_hosted` (§6.2). It carries no weights and names no model: the server serves the verified, signed model pack's weights under the name the pack records. Sizing, placement and verification are in [self-hosted AI](../../services/core-api/docs/self-hosted-ai.md).

### 6.13 Switches that stay off unless configured (M21)

| Switch | Default | Turned on by |
|---|---|---|
| Alternative models per provider (`AI_<PROVIDER>_ALTERNATIVE_MODELS`) | none: only the provider's own model | The deployment's configuration; then a two-person staff configuration (§6.3) |
| Streaming (`AI_STREAMING_PROVIDERS`) | none: answers arrive whole | The deployment's configuration (§6.6) |
| Speech and image text (`AI_MEDIA_CAPABILITIES`; module `ai_media_text`) | off; the module is available in no country | The deployment's configuration, the country's module availability and the customer's entitlement (§6.10) |
| Vector retrieval (pgvector) | not used, even where installed | An owner decision on an embedding provider, then a new migration (§6.7) |
| `ai_assisted` disclosure | AI drafts only | The customer's policy or the country's approved rules (§6.11) |

**Not verified.** Streaming was tested against local simulators of the chat-completions and Anthropic streaming formats, not the live services; rubric grading likewise.
