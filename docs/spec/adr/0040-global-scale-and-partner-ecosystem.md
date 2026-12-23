# ADR-0040: Global scale and partner ecosystem: a control plane in several regions with each country's data kept in place, queue-based autoscaling, certified partners and in-country support, mobile access, signed images and independent assurance (M15)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-29, 2026-12-23; implemented in M15) |
| Date | 2026-12-23 |
| Reconciliation item | — |
| Deciders | THYRON owner (D-29), on THYRON engineering's proposal |

## Context

The owner adopted M15 (D-25): many countries on one operation. The roadmap row asks for:
- a control plane run from several regions, with each country's data staying in place;
- queue-based autoscaling;
- the certified-partner programme and in-country support;
- mobile access;
- signed images with provenance;
- recurring external penetration tests;
- readiness for ISO 27001 and SOC 2, and the country schemes found in M14.

Its exit evidence is load tests at the multi-country target, independent audit evidence and partner certification records.

The work ran on four branches in parallel. Each branch was reviewed and merged, and every suite passes on the merged code.

## Decision

1. **Two planes, chosen by configuration** (`THYRON_PLANE`, `THYRON_REGION`, `THYRON_DEPLOYMENT_CODE`, `CONTROL_PLANE_REGIONS`).
   - **A data plane** serves only tenants whose national environment has the plane's region as its data region, and, when a deployment code is set, only that deployment. Any other tenant, or one with no data region, gets 421 `residency.wrong_region` with a `Thyron-Home-Region` header, before any of its data is read. Its workers refuse to start on an unregistered, retired or wrongly placed deployment.
   - **The global control plane** (THYRON's staff console and global registries) runs active in every region it lists: a stateless API in each, one database writer, and a replica in each other region; failover is promotion of a replica. It refuses every customer route (421 `residency.control_plane`) and holds no tenant work.
   - Only the control plane is multi-region. A data plane's recovery stays within the backup locations its registration allows, so data residency is never relaxed.
   - **The base configuration fails closed:** its region is a placeholder the API refuses.
   - New overlays `control-plane-region-a` and `control-plane-region-b`; every existing overlay now names its plane and region. Policy rules **K15** (data planes stay in their region) and **K16** (control planes, checked across overlays: same region list everywhere, exactly one overlay per region).
2. **Queue-based autoscaling.**
   - Migration 0031 adds `security.queue_depths()` (due work per queue and country) and `security.residency_summary()`, callable only by the workers' login. core-api publishes them on a separate metrics port (9464), reachable only from the observability namespace.
   - The worker scales on `thyron_queue_depth` for each of its five queues (a target of 2 per worker), with CPU and memory as a floor, from 2 to 20 replicas. It scales up at once and down slowly, and a stopping worker finishes the job in hand (`WORKER_SHUTDOWN_GRACE_MS`).
   - Alerts THY-MON-22 to THY-MON-25 cover a control-plane region down, tenant data outside its home region, residency refusals and impaired autoscaling.
   - **A multi-country load test** (`tests/load/multi-country*`): 50 synthetic countries, 500 tenants and 50 national environments. On one 4-CPU container at about 240 requests a second it met the NFR latency and error thresholds with no isolation or residency breach. That is a local result, not production capacity.
3. **Certified partners and in-country support** (migration 0030, [docs/partners/PROGRAMME.md](../../partners/PROGRAMME.md)).
   - A global partner registry: partner organisations, the countries each serves, named engineers, and certifications with scope (installation, support, sovereign operation, managed operations), level, support tiers, evidence reference, issuer and a validity of at most 3 years.
   - **Two-person rule:** one super admin proposes a certification, another issues it; reinstating needs someone other than the person who suspended; revocation is final.
   - **Support arrangements** link a partner to a customer's national environment. The database refuses a partner that is not active, does not serve the country, or lacks valid certification for every scope and tier.
   - An hourly check marks lapsed certifications expired and announces those near expiry; lapsed cover on a live arrangement is flagged, not ended automatically.
   - Commercial terms are stored only as a reference and a state: no price or revenue share was invented.
   - Staff API under `/api/v1/global` (25 operations, audited, with `partner.*` events) and staff-console screens for partners, certifications and support arrangements.
4. **Mobile access** (spec [05 §3.1](../05-technical-architecture.md)).
   - The client and agency portals are mobile-first responsive web apps, installable from the browser (PWA), not native apps: one code base, and ADR-0038's rules (tokens in memory only, runtime configuration per deployment, strict CSP) carry over unchanged.
   - The shared design system gained a small-screen menu, tables that reflow into cards, larger touch targets and safe-area insets; right-to-left layouts work on phones.
   - **An optional service worker** keeps only the app shell for one build. It never touches `/config.json`, the API, the identity provider, the sign-in callback, any request with a query string or credentials, or any non-GET request.
   - The staff console is unchanged.
5. **Signed images with provenance.**
   - A release workflow builds the four images reproducibly from base images pinned by digest, writes an SPDX SBOM and SLSA v1 provenance, and signs and attests them with cosign, with no public transparency log.
   - A new signing purpose, `image`, signs offline an image attestation that binds each digest to its SBOM and provenance and vouches for the cosign key. Sovereign sites therefore check everything offline with THYRON's own keys.
   - The sovereign installer refuses unsigned or mismatched images. An optional Kyverno admission component admits only signed, attested THYRON images by digest. Policy rules **K17** and **K18**, and alert THY-MON-28.
6. **Independent assurance, as programme and tooling.**
   - An external penetration-testing programme ([docs/certification/penetration-testing.md](../../certification/penetration-testing.md)) with a findings register. Release gate G-03 fails while a critical or high finding is past its SLA (NFR-SE-05) or awaits a retest.
   - Readiness maps for ISO/IEC 27001:2022 (all 93 Annex A controls and clauses 4–10) and SOC 2 (all 61 criteria), with each control's status stated honestly, and an evidence-pack tool (`tools/assurance`).
   - THYRON holds no certification and no external test has been run.
7. **Every country stays data:** no country, region, currency, language or time-zone default was added. The region codes in overlays are placeholders that deployments replace.

## Consequences

- **What THYRON can now do:**
  - run its own control plane in several regions while refusing, before any data is read, to serve a tenant from outside its home region;
  - scale workers on the work waiting, per country;
  - register certified partners and assign only covered ones to in-country support;
  - serve customers on phones and tablets;
  - ship images whose origin and contents a sovereign site can check offline;
  - block a release on an overdue serious penetration-test finding.
- **Not built yet:**
  - Terraform for the control-plane stacks and their cross-region replicas, the global edge or DNS routing, and automated replica promotion;
  - installing the Prometheus adapter (without it, workers scale on CPU and memory only, and THY-MON-25 reports the gap);
  - the partner-expiry check runs with the workers on a data plane; once the global registry lives only on the control plane, it needs a home there;
  - partner monitoring alerts (THY-MON-26 and 27 were reserved and not used);
  - testing on physical phones, sign-in from an installed app on iOS, and offline data;
  - running the release workflow on GitHub Actions, signing with a real key service, and the admission policy in a real cluster;
  - an information security management system, an external penetration test and any certification audit.
- **Data must be placed before production overlays roll out:** a data plane refuses tenants whose national environment has no data region or deployment.

## Owner decisions still open

1. Which provider regions host the global control plane, and how many; whether hybrid Plane A becomes a control-plane instance.
2. The worker maximum against the production database's connection budget, and installing the Prometheus adapter.
3. The partner model and its commercial terms (fees, revenue share, resale or subcontracting, liability, exclusivity per country); who certifies and what the assessment contains; whether the level gates anything; the 3-year validity and 60-day notice; whether lapsed cover suspends an arrangement; whether customers see their partner arrangements.
4. Which certification comes first (ISO 27001, SOC 2 Type 1 or Type 2, both, or country schemes first), and the testing firm.
5. Who holds the `image` key and which key service holds the cosign key; the release registry; keyless signing on the shared cloud; whether the admission policy is mandatory in production and on premises; images for other platforms.
6. The installed apps' names, whether to keep the service worker, testing on real devices, and the real logo and palette (the icons are placeholders).

## Alternatives considered

- **Every plane multi-region:** rejected, because a tenant's data would then be held or served outside its country.
- **Routing a misdirected request on to the right region:** rejected; a refusal with the home region reveals nothing and keeps data plane traffic in place.
- **CPU-only autoscaling:** rejected, because publishing and AI backlogs do not show as CPU.
- **Native mobile apps:** rejected for now: a second code base, store releases per country and a different token model, for no capability the web apps lack today.
- **Keyless signing only:** rejected for sovereign and offline sites, which cannot reach public transparency logs.

## References

- [12 Roadmap](../12-roadmap.md) M15; [10 §4.1 and §6.4](../10-deployment-infrastructure.md); [23 Operations](../23-operations.md); [20 Non-functional requirements](../20-non-functional-requirements.md)
- [ADR-0038](0038-user-applications.md), [ADR-0039](0039-multi-country-and-sovereign-deployment.md)
- [docs/partners/PROGRAMME.md](../../partners/PROGRAMME.md); [docs/certification](../../certification/README.md); [infra/README.md](../../../infra/README.md); [tests/load](../../../tests/load/README.md)
