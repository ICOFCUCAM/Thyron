# 12 — Development roadmap and teams

[← Specification index](README.md)

Source: C. The commercial roadmap (seven phases) is in [11, section 17](11-commercial-architecture.md#17-implementation-roadmap-for-the-commercial-architecture) and runs alongside this one. Source A's earlier five-phase plan is in the [appendix](appendix-superseded.md#3-first-development-roadmap-source-a) (reconciliation R-13).

Do not attempt to build all 1,000-account capabilities at once. (Source A)

---

## 1. Implementation programme (source C)

A 12-month programme divided into eight delivery stages. This is a proposed delivery sequence; milestones are subject to team capacity and platform approvals.

### Stage 1 — Foundation (Month 1)

- Repository and development environment.
- Architecture decision records.
- Identity and tenant services.
- Global configuration.
- Database foundations.
- CI/CD pipeline.

### Stage 2 — National and organisation management (Month 2)

- US national environment.
- Country configuration engine.
- Agency and organisation onboarding.
- Client workspaces.
- Module entitlement engine.

### Stage 3 — Account control plane (Months 3–4)

- Account registry.
- OAuth integrations.
- Credential vault.
- Account ownership.
- Permission management.
- Initial platform connectors.

### Stage 4 — AI and content (Months 5–6)

- AI supervisor.
- Research and verification.
- Content generation.
- Media studio.
- Source management.
- Editorial approval.

### Stage 5 — Publishing (Month 7)

- Publishing queues.
- Scheduling.
- Platform adapters.
- Failure recovery.
- Publication receipts.

### Stage 6 — Intelligence and analytics (Month 8)

- Public monitoring.
- Analytics.
- Client reports.
- Operational dashboards.

### Stage 7 — Hybrid enterprise infrastructure (Months 9–10)

- Dedicated customer deployment.
- Private infrastructure.
- Hybrid connectivity.
- Data portability.
- Enterprise security.

### Stage 8 — Validation and launch (Months 11–12)

- Load and scale tests.
- Penetration testing.
- Compliance review.
- Recovery testing.
- US pilot.
- Commercial launch readiness.

These are planning estimates, assuming a properly staffed development team and timely access to platform APIs. (Source A)

Editor's note (GAP): the eight stages do not yet include source E's licensing and contract systems (06, section 6) or the intelligence modules (05, section 6). E's Phase 2 "Billing and entitlements" needs an engineering stage; the proposal is to build licence and entitlement records in Stage 2, alongside the module entitlement engine, and to schedule the intelligence modules once they are specified.

---

## 2. Recommended engineering teams (source C)

| Team | Responsibility |
|---|---|
| Platform Engineering | Backend and infrastructure |
| Frontend Engineering | Agency, organisation and client interfaces |
| AI Engineering | Agent orchestration and AI workflows |
| Integration Engineering | Social platform APIs |
| Security Engineering | Identity, encryption and security |
| QA and Reliability | Testing, performance and recovery |
| Product and Compliance | Product requirements and governance |

---

## 3. Recommended implementation order (source C)

Freeze the specification as the initial product baseline and implement in this order:

1. Global Control Plane.
2. National Configuration Engine.
3. Agency and Multi-Tenant Management.
4. Account Control Plane.
5. AI Orchestration.
6. Content Studio.
7. Editorial and Governance.
8. Publishing Infrastructure.
9. Intelligence and Analytics.
10. Hybrid Enterprise Deployment.

Do not begin by building the AI agents or social media automation independently. The account, tenant, permission and governance foundations must exist first.

---

## 4. Next engineering deliverable (source C)

The implementation-ready technical blueprint:

- Architecture decision records.
- Complete PostgreSQL DDL.
- OpenAPI specifications.
- Service contracts.
- Event schemas.
- Infrastructure manifests.
- Executable acceptance-test definitions.

Source D names the next version of the architecture document: **THYRON Global Architecture Specification 2.0**, superseding the US-centric assumptions in version 1.0 while retaining the US as the first deployment profile. This specification set is that baseline.
