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
