# 03 — AI agent system

[← Specification index](README.md)

---

## 1. Supervisor-and-worker model (sources A, C)

The AI orchestration layer uses a supervisor-and-worker model: one central supervisor with 12 specialised agents.

### 1.1 Central supervisor: AI Executive Director

Coordinates tasks, assigns permissions, monitors execution and enforces operating policies.

The AI Executive Director coordinates work, but does not receive unrestricted publishing authority.

### 1.2 The 12 agents (current names, source C)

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

Agent 08 was "Publishing Agent — publishes approved materials" in source A. Source C renamed it "Publishing Preparation Agent" because no agent may publish directly (section 4), so its responsibility is worded to match. The workflow in section 2 uses source C's names for the same reason.

Source A's original agent names are kept in the [appendix](appendix-superseded.md#2-original-agent-names-source-a) (reconciliation R-08).

Editor's note (GAP, R-11): the intelligence modules sold in source E (threat detection, crime intelligence support, evidence management, incident management) will need agents or workers of their own. They are not yet specified.

---

## 2. How agents communicate (source A)

The agents communicate through structured tasks rather than uncontrolled conversations.

Worked example:

1. A client requests a public policy explainer.
2. The Research Agent retrieves authoritative documents.
3. The Source Verification Agent checks factual claims.
4. The Content Creation Agent prepares a draft.
5. The Image and Graphics Agent creates supporting graphics.
6. The Editorial Quality Agent checks sources, authorship and disclosures.
7. A human editor approves publication.
8. The Publishing Preparation Agent hands the approved material to the Publishing Service, which distributes it.
9. The Analytics Reporting Agent reports the resulting reach and engagement.

---

## 3. Prohibited agent actions (source A)

The agents must never independently decide to:

- create accounts;
- impersonate people;
- manufacture public reactions;
- circumvent platform controls.

---

## 4. Separation of recommendation and action (source C)

**Important separation:** AI agents create recommendations and proposed tasks. The service responsible for the action validates permissions, policy and approval before execution.

The publishing path that enforces this is in [08, section 2](08-security.md#2-critical-security-principle-source-a), and the AI security controls are in [08, section 5](08-security.md#5-ai-security-source-c).
