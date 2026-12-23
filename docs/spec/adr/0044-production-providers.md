# ADR-0044: Production providers: AI providers with fallback, Contabo infrastructure, FlyttMail e-mail, and release signing by Wankong Inc (M19)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-39, 2026-12-23; implemented in M19) |
| Date | 2026-12-23 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-39), on THYRON engineering's proposal |

## Context

The owner chose the production providers (D-37):
- Contabo as the cloud provider;
- Wankong Inc as holder of the release-signing keys;
- Claude (Anthropic) as the AI provider, with OpenAI and the Hetzner Inference API as fallbacks;
- FlyttMail, the owner's own e-mail platform, for notification e-mail.

The owner then started M19 to build them (D-38). Before M19, the code supported only Claude and a self-hosted model, had infrastructure for AWS only, and had an e-mail queue with no provider behind it.

Contabo rents servers and S3-compatible object storage in Europe, the United States and Asia. It has no managed Kubernetes, managed database or key service, and no region in Africa. The owner's rule for countries that do not allow their data on Contabo: they host their data plane in a data centre in the country.

The work ran on three branches in parallel. Each was reviewed and merged, and every suite passes on the merged code.

## Decision

1. **AI providers with an ordered fallback** (migration 0040; spec 03 §6).
   - **Providers.** OpenAI and the Hetzner Inference API join Claude and the self-hosted model, through one chat-completions client for every OpenAI-compatible service.
   - **Fallback order.** Each deployment lists its providers in order, each with its own model setting, endpoint, processing region and key. No provider, model, region or endpoint has a default.
   - **When the next provider is tried.** Only on an outage: no connection, a timeout, a server error, rate limiting or overload. Never on a refusal, invalid output, a rejected request or a credential failure, so a misconfiguration shows instead of being hidden.
   - **Residency.** A task never goes to a provider whose processing region is not permitted for the customer's country and registered locations. With no permitted provider available, the task fails with `ai.no_permitted_provider` or `ai.providers_unavailable`. The database also refuses a serving region that is not permitted, including one changed mid-task, which closes a gap left by migration 0017.
   - **Records.** Each task names the provider and region that served it, which customers can see. Every attempt is kept in the append-only `ai.provider_calls`.
   - **Monitoring.** Alerts THY-MON-48 (a provider failing) and THY-MON-49 (no provider available), each with a runbook.
2. **Contabo infrastructure** (`infra/terraform/modules/contabo`, the `control_plane_contabo` and `shared_cloud_contabo` stacks, and the `contabo` environments).
   - **What it implements.** The M16 provider-neutral contracts, on rented servers: k3s with three servers and at least three workers, the binary pinned by checksum, secrets encrypted at rest, and pod traffic over WireGuard.
   - **Database.** PostgreSQL 16 with a streaming standby, plus a cross-region standby in a replica region, on encrypted volumes whose key the operators hold. Backups are encrypted and go to two object-storage locations with point-in-time recovery.
   - **Rest of the stack.** Redis over TLS only. Contabo's firewall plus a host firewall.
   - **No secrets in Terraform state.** Secrets go only to the second boot stage, over SSH.
   - **No accidental erasure.** Changes that would make Contabo reinstall a server are ignored; a server is replaced only on purpose, as a runbook describes.
   - **Regions** are required inputs with no default. A policy rule (T11) refuses defaults and credentials written in files.
   - **Evidence storage is an input, not built.** Contabo documents object lock only in governance mode and has no key service, while evidence needs compliance mode (ADR-0033). The tool `check_object_lock.py` tests any S3 store against the evidence rules. Until a Contabo bucket passes it, evidence goes to another store that passes, in an allowed location, or to in-country storage.
   - **Operations.** Runbooks cover database failover, backup restore, cluster upgrades and server replacement. Scripted control-plane failover gains a Contabo mode.
   - **Countries that do not allow Contabo** run their data plane in a data centre in the country under the sovereign installation (M14). Only the global control plane, which holds no customer content, stays on Contabo.
3. **FlyttMail e-mail** (migration 0041).
   - **Sending.** A FlyttMail adapter sends notification e-mail through its `/v1/emails` API, with a bearer key and an idempotency key derived from the queued e-mail. Retries never send twice. THYRON writes no e-mail wording: it fills the deployment's FlyttMail template.
   - **Failures.** Outages and rate limits are retried, honouring `Retry-After`. Permanent refusals are given up with FlyttMail's reason recorded.
   - **Delivery reports.** FlyttMail's signed webhooks are accepted only with a valid Standard Webhooks signature within five minutes, and each report is applied once.
   - E-mail stays off until a deployment configures FlyttMail.
4. **Release signing by Wankong Inc.**
   - The key ceremony names Wankong Inc as custodian of the release-signing keys.
   - At least two of its credential holders must be present, each entering their own part.
   - A custody register and custody terms are in place: Wankong Inc signs only what THYRON prepared and requested.
   - The HSM product stays the owner's choice, with a YubiHSM 2 checklist.

## Consequences

- THYRON can run on the owner's chosen providers. A provider outage degrades to the next permitted provider instead of stopping AI work, and residency is never traded for availability.
- **Database:** 41 migrations and 36 test files, 2,216 checks pass.
- **Core API:** the type check is clean; 1,506 unit tests and 383 integration tests pass.
- **Checks:** the policy and monitoring checks pass (59 alerts, 59 runbooks), and so do the new tool tests. The Terraform format and validation checks, and the Contabo Terraform tests against the real provider schema, ran with the provider mocked.
- **Test site:** it runs M19, with migrations 0040 and 0041 applied. AI stays on the synthetic stand-in, and e-mail stays off, until keys and a FlyttMail deployment exist.
- **Not verified:**
  - **No live provider calls.** No AI provider or FlyttMail was called for real; all tests use simulators.
  - **Hetzner:** its documentation could not be reached, so its adapter follows the OpenAI-compatible shape and is marked unverified.
  - **Contabo:** cloud-init, private networking, firewall behaviour, object-storage details, object lock in compliance mode and disk performance need a real Contabo account.
  - **FlyttMail:** its new API and delivery workers are not deployed yet, and staging's prototype signs webhooks differently, so its delivery reports would be refused until the new webhook worker runs.

## Owner decisions still open

- **AI:** the order of providers per deployment; each provider's real processing region under THYRON's agreements; keys for each; whether Hetzner supports structured output; whether a credential failure at the primary should ever fall over.
- **Contabo:**
  - the regions, which one is the writer, and the server products;
  - the evidence store (run the check on Contabo, or use the fallback) and how to close the key-service gap;
  - a secret store, for example self-run Vault or OpenBao;
  - where the image-signing key service runs.
- **Release signing:**
  - the named Wankong Inc key holders and deputies (at least two primary and two standby);
  - the custody agreement;
  - the HSM product;
  - whether the licence, cancellation-list and deletion keys are also held by Wankong Inc (the ceremony assumes so).
- **FlyttMail:**
  - deploying its new API and delivery workers;
  - its production host name and DNS;
  - a verified sending domain and template for THYRON;
  - confirming its webhook tolerance and secret-rotation overlap.
- **Still to build:** Kubernetes overlays for Contabo (secret store, ingress), backup results as metrics for the backup alerts, and replication of content to the copy bucket.

## Alternatives considered

- **Falling over on any error:** rejected. It would hide refusals and misconfiguration, and could send a refused request to a second provider.
- **A built-in default provider order or region:** rejected. Each deployment chooses, because residency differs by country.
- **Evidence on Contabo storage without the check:** rejected. Compliance-mode object lock is not documented there, and evidence integrity is not assumed.
- **Contabo for countries that require in-country data:** rejected. Such a country's data plane runs in the country, and only the global control plane uses Contabo.
- **A third-party e-mail service:** not chosen. The owner chose FlyttMail, the owner's own platform, behind an adapter interface that keeps other providers possible.
