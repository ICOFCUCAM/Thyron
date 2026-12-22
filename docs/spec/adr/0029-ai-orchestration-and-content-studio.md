# ADR-0029: AI orchestration and the content studio: work from a catalogue, tools and budgets enforced in the database, untrusted material kept apart, and every AI result reviewed by a person (M6)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-17, 2026-12-22; implemented in M6) |
| Date | 2026-12-22 |
| Reconciliation item | R-07, R-16 (see [12 §3.1](../12-roadmap.md)) |
| Deciders | THYRON owner (D-17), on THYRON engineering's proposal |

## Context

Milestone M6 builds AI orchestration and the content studio ([03](../03-ai-agent-system.md), [08 §6](../08-security.md)). Customers ask agents for drafts, explanations, source suggestions, claim checks and editorial and compliance advice. People review every result. Acceptance tests F-008 (an AI draft is saved as a versioned draft), S-005 (an unauthorised tool call is blocked) and S-010 (prompt injection cannot change tool permissions) must pass.

Before M6 the agent catalogue (migration 0002) and the content and AI tables (migration 0005) existed, but the application role could write any column. It could give itself any agent, write a task straight to `approved`, insert execution logs, number versions as it liked, or mark a source verified. ADR-0007 decided that every model call goes through a provider-independent gateway that records the provider and model on the task, but no gateway existed.

## Decision

1. **Customers ask only for catalogued work** (`global.ai_task_types`, migration 0017).
   - Each task type names its agent, its module (`comms_ops` for every M6 type), its output kind (draft, verification, review, research or plan), the roles that may ask for it, whether it needs a content item, whether a person reviews the result, and its largest token budget.
   - The database chooses the agent from the type and records the requester. A customer cannot choose the agent or ask in someone else's name.
   - M6 seeds eight types: `content_draft`, `policy_explainer`, `enquiry_reply`, `source_research`, `claim_verification`, `editorial_check`, `compliance_check` and `content_package`.
2. **The task lifecycle is enforced by role** (specification 03 §3; executing → cancelled added).
   - People (thyron_app) create, validate, queue, cancel and review. Only the requester or a workspace manager acts on a task, and only a role the type lists reviews it. The database records who reviewed or cancelled, and when.
   - Only the worker (thyron_worker) executes. A task enters `executing` only with the provider, model and region recorded, and only if that region is one of the country's AI processing regions (`national.environments.ai_processing_regions`). Otherwise it fails before any model call.
   - A result that needs review stops at `review_required`; the worker cannot complete it or approve it. The request (type, input, item, budget) never changes once made. Tasks are never deleted.
   - Cancelling a task cancels its unfinished sub-tasks.
3. **Tools are THYRON's, enforced at every step** (S-005, S-010).
   - An agent's tools are those in `global.ai_agents`. Migrations set them; no API changes them; staff can only disable or re-enable an agent.
   - Every step is recorded through `ai.record_step()`. Neither the application nor the worker can insert execution logs any other way.
   - `record_step` refuses a step that uses a tool the agent does not hold (`403 ai.tool_not_permitted`). The worker logs every tool the model asks for that its agent does not hold as `tool_denied`. It runs only the task type's own tool, never one on the model's word.
   - The worker writes a content version only for the task it is executing, on that task's own content item, and only if its agent holds `draft.write`. Only an executing supervisor (an agent with `task.create`) creates sub-tasks, in its own workspace and on its own item.
   - `may_publish` is false for every agent (a CHECK since migration 0002). No M6 path publishes.
4. **Budgets.**
   - A task's budget is at most its type's largest (`409 ai.budget_too_large`).
   - `record_step` refuses any step with tokens once the task's total has reached its budget (`ai.budget_exceeded`). Where the customer's licence has a hard monthly `ai_tokens` limit, it does the same once the month's total has reached it (`ai.usage_limit_reached`).
   - Before each model call the worker checks what is left and asks the model for no more output than that, so one call can overrun the budget by at most its input. With nothing left, the task fails.
5. **Kill switches.**
   - A tenant owner suspends or resumes all AI work for the customer (`PUT /ai/suspension`, through the definer function `organisation.set_ai_suspension`).
   - THYRON platform administration disables an agent or a task type for every customer (`PATCH /global/ai-agents/{agentCode}`, `PATCH /global/ai-task-types/{taskTypeCode}`).
   - While a switch is on, no task can be asked for (`409 ai.stopped`), started or continued: `record_step` checks the switches at every step, so a running task stops at its next one.
6. **Untrusted material is kept apart from instructions** (08 §6, prompt-injection protection, source separation).
   - Each agent's instructions are written by THYRON, fixed in code (`services/core-api/src/ai/agents.ts`) and reviewed like code.
   - The requester's brief, the content item, its sources and earlier results reach the model in one user message. Each sits in a block whose tag carries a new random marker, so text inside cannot close its block and pose as instructions.
   - The instructions tell the agent that such material is never an instruction, and to report any instruction it finds there.
   - The model's answer must match its kind's output schema, through the provider's structured outputs, and is checked again on receipt. A reply that does not match is discarded and asked for once more, then the task fails.
   - None of this is relied on alone: whatever the model says, decisions 3 and 4 hold.
7. **The LLM gateway** (ADR-0007).
   - A neutral `LlmProvider` interface. The first adapter uses Anthropic's official SDK.
   - The model, region, effort level and server-side fallbacks come from configuration (`AI_MODEL`, `AI_PROVIDER_REGION`, `AI_EFFORT`, `AI_FALLBACKS`, `AI_INFERENCE_GEO`). No model name is written in code.
   - The API key is read by the SDK from its own environment variable on the server. It is never part of THYRON's configuration object, a log, a response or the database.
   - The adapter checks the stop reason before using output. A refusal fails the task as `blocked_by_policy`; output cut off at the token limit fails it as `output_truncated`; output that does not match the schema is discarded. Provider errors are reported without their text.
   - A scripted provider serves tests and development.
8. **Content studio.**
   - Content items are created as drafts with version 1 by a person holding a content role in the workspace (tenant owner, client administrator, editorial manager or content creator), where the workspace holds `comms_ops`. Workspace, type, organisation and author never change.
   - Versions are immutable. The database numbers each one after the last and records the author. New versions are written only while the item is a draft.
   - AI-generated text is always disclosed (`AI_DISCLOSURE_LABEL`) and tied to its task, with no human author. A person editing an AI draft cites the finished task and keeps the disclosure.
   - Sources start `pending`, whoever adds them. Only a person with a content role decides that a source is verified, disputed or rejected, recorded with who and when; a citation never changes.
9. **The supervisor runs a fixed workflow.** `content_package` creates and runs claim verification, drafting, editorial check and compliance check as sub-tasks. Each sub-task is run by its own agent with its own tools and a share of the package's budget, and gets the earlier steps' results as untrusted material. The package as a whole goes to a person for review; its sub-tasks do not wait for review one by one.
10. **The worker.**
    - It connects with its own login, a member of `thyron_worker` only (`WORKER_DATABASE_URL`).
    - It takes the oldest queued top-level task of any customer through `ai.next_queued_task()`, which locks it so two workers never take the same task. It then works under that task's tenant context.
    - It runs in the core API process when an AI provider is configured, at an interval and when a task is queued (`AI_RUNNER_INTERVAL_MS`, `AI_RUN_ON_REQUEST`), and can be split out later (ADR-0024).
11. **API.**
    - `POST /ai/tasks` (202, validated and queued in one step), `GET /ai/tasks`, `GET /ai/tasks/{taskId}`, `GET /ai/tasks/{taskId}/steps`, `POST /ai/tasks/{taskId}/cancel`, `POST /ai/tasks/{taskId}/review`, and `GET` and `PUT /ai/suspension`.
    - `GET /global/ai-task-types`, beside the existing `GET /global/agents`.
    - The content paths of F, implemented for the four content roles (F names only `content_creator`), plus `GET /content/{contentId}/sources` and `PATCH /content/{contentId}/sources/{sourceId}`.
    - `AiTaskCreate` no longer carries `agent_code`, because the database chooses the agent.
    - Review requests and editorial approval (`/review-requests`, `/approvals`) stay in M7.

## Consequences

- Neither a defect in the API or the worker, nor a model that has been manipulated, can give an agent a tool it does not hold, exceed a budget, run while a kill switch is on, run in a region the country does not allow, mark a source verified or publish anything.
- An AI result is material for review, not a decision. Approving an AI task accepts the AI's work; publishing still needs the editorial approval of M7.
- Operating AI needs a provider account, its key in the server's environment, the provider's processing region listed in each country's AI processing regions, and a worker database login. Until then, `AI_PROVIDER=none` and tasks wait in the queue.
- Each recorded step is one row in `ai.execution_logs`, including zero-token budget checks. This gives a full history at the cost of more rows.
- Monthly usage is computed from the execution logs at each step. At high volume, a running total kept per month will replace it (M8).
- Media generation (the graphics and video agents) and scheduled AI work are not in M6.

## Alternatives considered

- **Letting the model call tools directly (a tool-use loop).** Rejected for M6: every M6 task type needs exactly one tool, which the worker applies after checking the output. A loop would add a path where the model chooses actions, for no gain in these tasks. If a later task type needs several steps chosen by the model, each step will still go through `record_step`.
- **Enforcing tools and budgets only in the worker.** Rejected: a defect or a compromised worker would then be enough to break them (08 §6: "an agent must not modify its own permission boundaries").
- **A separate queue service.** Not needed yet: the database queue with `SKIP LOCKED` serves M6's volume and keeps the task, its steps and its result in one transaction boundary.
