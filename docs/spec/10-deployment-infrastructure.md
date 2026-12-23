# 10 — Deployment and infrastructure

[← Specification index](README.md)

| Field | Value |
|---|---|
| Document ID | THY-SPEC-10 |
| Version | 1.1 |
| Status | Draft for owner approval |
| Classification | Confidential — internal |
| Owner | THYRON product owner |
| Last updated | 2026-12-21 |

---

## 1. Commercial deployment models mapped to technical modes (R-06)

Source E defines three commercial deployment models (full text in [11, section 3](11-commercial-architecture.md#3-three-deployment-models)). Source C defines four technical modes. Proposed mapping:

| Commercial model (E) | Technical mode(s) (C) | Who operates the infrastructure |
|---|---|---|
| Vendor-operated deployment | Shared cloud; Dedicated cloud | THYRON or its contracted infrastructure provider |
| Customer-operated deployment | Private deployment | The customer, in its own approved cloud or data centre |
| Hybrid deployment | Hybrid | Split, as recorded in the deployment registration |
| Sovereign edition (E §2, §5.5) | Dedicated cloud or private deployment, separately designed | As contracted |

### 1.1 Technical deployment modes (sources C, F)

Deployment modes (source F):

1. Shared cloud.
2. Dedicated cloud.
3. Private deployment.
4. Hybrid deployment.

Use Terraform for infrastructure provisioning and Kubernetes for workload orchestration. (Source F)


| Mode | Description |
|---|---|
| Shared cloud | Multi-tenant SaaS |
| Dedicated cloud | Isolated infrastructure for one customer |
| Private deployment | Customer-controlled infrastructure |
| Hybrid | Cloud control plane plus private workloads |

Customer data location, processing location, backup location and AI provider processing must be separately configurable. Hybrid does not automatically mean data residency.

---

## 2. Hybrid deployment architecture (source C)

Hybrid means customers can use the shared THYRON cloud services while sensitive or dedicated workloads operate in private infrastructure. (Source C)

Two operational planes are required. (Source F)

**Cloud control plane (source F)**

- Global administration.
- Identity.
- Subscriptions.
- Module registry.
- National configurations.
- Shared API services.
- AI orchestration.

**Private data plane (source F)**

- Dedicated databases.
- Customer storage.
- Local processing.
- Customer encryption.
- Private audit.
- Customer-specific workloads.

Source C's description of the same two planes follows.

```mermaid
flowchart LR
  subgraph Cloud[THYRON Cloud Control Plane]
    GS[Global SaaS Services]
    AIM[AI and Media Services]
    TMG[Tenant Management]
  end
  Cloud <--> SPC[Secure Private Connectivity]
  SPC <--> Private
  subgraph Private[Customer Private Environment]
    PDB[(Private Database)]
    PST[(Private Storage)]
    CW[Customer Workloads]
    LSA[Local Security and Audit]
  end
```

#### Upgraded view: the three deployment models (editor's upgrade)

Source C's diagram shows only the hybrid case. The view below shows all three commercial deployment models from source E. For each one it shows what runs where, which way the connections are opened, and what never leaves the customer environment.

```mermaid
flowchart TB
  subgraph V["1 · Vendor-operated (shared or dedicated cloud)"]
    direction LR
    V_CP["THYRON control plane"] --- V_DP["THYRON-operated data plane<br/>in the registered region"]
    V_DP --- V_DB[("PostgreSQL, storage, search<br/>tenant-isolated (RLS) or dedicated")]
  end

  subgraph H["2 · Hybrid"]
    direction LR
    H_CP["THYRON control plane<br/>catalogue, licences, updates, AI gateway"]
    H_CP <== "private link, mutual TLS,<br/>opened outbound from the customer side" ==> H_AG["Customer data plane agent"]
    subgraph H_C["Customer private environment"]
      H_AG --- H_WL["Customer workloads"]
      H_WL --- H_DB[("Private database and storage")]
      H_WL --- H_SA["Local security and audit<br/>customer-held keys"]
    end
  end

  subgraph C["3 · Customer-operated (on-premises / sovereign)"]
    direction LR
    C_REL["Signed release bundles<br/>and licence file"] -. "offline or controlled transfer" .-> C_ENV
    subgraph C_ENV["Customer data centre or sovereign cloud"]
      C_K8S["Kubernetes: full THYRON stack"] --- C_DB[("Database, storage, search, vault, HSM")]
      C_K8S --- C_LLM["Self-hosted or approved in-country models"]
    end
  end
  V ~~~ H
  H ~~~ C
```

| Model | Who operates it | Customer data location | Connection to THYRON | Licence check | Typical edition |
|---|---|---|---|---|---|
| Vendor-operated: shared | THYRON | Shared cluster in the registered region, with row-level security isolation | Not applicable | Online | Institutional, Enterprise |
| Vendor-operated: dedicated | THYRON | Dedicated cluster in the registered region | Not applicable | Online | Enterprise, Agency, National |
| Hybrid | THYRON (control plane) and the customer (data plane) | Customer environment only | Outbound private link from the customer side; metadata and updates only | Online, with an offline grace period | National |
| Customer-operated | The customer, or a certified partner | Customer environment only | None required; updates are signed bundles | Signed licence file; perpetual licences never expire (E §17) | National, Sovereign |

The registered deployment model is recorded in `commercial.deployment_registrations` (migration 0004). The database refuses any combination of commercial model and technical mode that does not match this table.

### 2.1 Plane A — THYRON Cloud Control Plane

Global application management, subscriptions, module catalogue, account orchestration and shared services.

- Global API gateway
- Identity services
- Tenant management
- Billing
- AI orchestration
- Platform connector registry

### 2.2 Plane B — Customer Private Data Plane

Dedicated customer workloads and sensitive data processing.

- Private PostgreSQL deployment
- Private object storage
- Local worker infrastructure
- Customer-controlled encryption
- Private audit and logging
- Secure connector execution

---

## 3. Infrastructure components (source A)

| Infrastructure | Responsibility |
|---|---|
| Web application | Agency and client interfaces |
| API gateway | Secure request routing |
| AI cluster | Agent orchestration and inference |
| Worker cluster | Content and publishing tasks |
| PostgreSQL cluster | Transactional data |
| Redis cluster | Queues and caching |
| Object storage | Images, videos and documents |
| Event infrastructure | Operational events |
| Monitoring cluster | Logs, metrics and alerts |

A Kubernetes-based deployment allows independent scaling of the AI workers, publishing workers and monitoring services.

The system must recover from individual platform outages without losing approved publishing jobs.

---

## 4. Infrastructure sizing (source C)

Initial planning estimates, not tested production requirements.

| Component | Initial planning |
|---|---|
| Web application | 2–3 instances |
| API services | 3–5 instances |
| AI workers | Autoscaling pool |
| Publishing workers | Autoscaling pool |
| PostgreSQL | HA primary and standby |
| Redis | Highly available deployment |
| Event streaming | 3-node cluster |
| Object storage | Replicated storage |
| Monitoring | Dedicated observability stack |

The system scales horizontally according to actual queue depth, CPU, memory, request rates and API restrictions.

**As built (M15).** The workers scale on queue depth: each publishes the number of due items per queue (publishing, AI tasks, takedowns, monitoring collection, data exports), and the worker autoscaler aims at no more than two due items per worker ([23, section 8](23-operations.md#8-capacity-management)), with CPU and memory as a floor. Workers run 2 to 20 replicas; they scale up at once and down only after 10 minutes below target, one at a time, and a worker asked to stop finishes the job in hand first. The API runs 3 to 5 instances by CPU and memory and the web application 2 to 3, as planned. `infra/README.md` ("Queue-based worker autoscaling") has the settings.

### 4.1 Regions: data residency and the multi-region control plane (M15)

- **One home region per country.** Each country's national environment has one data region and, where THYRON operates it, one deployment in that region. Its tenants' data, processing and serving stay there. Regions are configuration (the national environment and the deployment's settings), never a default in code.
- **Data planes stay in their region.** A data plane serves only tenants whose national environment has its region as data region, and only on its own deployment. A request for any other tenant is refused before any of the tenant's data is read (421, naming the tenant's home region so a client can be sent there). A tenant whose environment has no data region is refused everywhere. A data plane takes no part in the control plane's active-active operation: its disaster recovery uses only the locations its registration allows (its backup locations, checked by the deployment contract; 09), and its tenants are never served from a region their country does not permit.
- **The global control plane is multi-region.** The staff console and the global registries (countries, national configurations, deployments, the catalogue, licences) hold no tenant data. They run active in at least two regions at once: stateless API instances in each, one database writer, and a replica in each other control-plane region. Staff reach the nearest healthy region; if a region is lost, the others keep serving and a replica is promoted if the writer was lost. The control plane refuses every customer request and runs no tenant work.
- **Enforced in code and policy.** The API refuses to start with a plane or region that contradicts these rules; the infrastructure policy checks K15 and K16 refuse a manifest that names a second region for a data plane, gives a data plane staff settings, puts evidence or secrets outside the plane's region, or runs the control plane in fewer than two regions or in regions that disagree. Alerts THY-MON-22 to THY-MON-25 ([23, section 3.2](23-operations.md#32-key-alerts)) watch the control plane's regions, tenants stored outside their region, misdirected requests and the worker autoscaler.
- **Built in M16, not yet applied** (`infra/README.md`, "Global control plane: Terraform", "National data plane", "Edge and DNS routing"):
  - **Terraform for the control plane**, one stack per region of `CONTROL_PLANE_REGIONS`: a provider-neutral contract refuses fewer than two regions, a list that differs from the Kubernetes overlays', or a region, writer or backup outside it, and decides whether the region holds the database writer or a cross-region replica of it. No region has a default.
  - **Promotion of a replica**, documented and scripted (`infra/tools/control_plane_failover.py`, provider adapters): an operator's decision, refused while the writer is still available, so a network partition cannot create two writers. THY-MON-30 fires when there is not exactly one writer.
  - **Terraform for a country's data plane**, for whichever country launches first: the country, its deployment code, data region, backup locations and allowed lists are inputs that the deployment contract validates; no country is chosen.
  - **The edge** ([design](../architecture/edge-and-dns-routing.md)): staff to any healthy control-plane region, customers to their home region's data plane with one origin and no failover, health checks on `/health/ready`, and a 421 passed back to the caller, never retried elsewhere. THY-MON-29 watches the origins.
  - **Worker autoscaling on queue depth in a real cluster**: the Prometheus adapter install (`infra/k8s/platform/prometheus-adapter`); THY-MON-31 fires when the External metrics API is unavailable.
  - Policy rules K19 (the adapter) and K20 (the edge routing against the overlays) and T8 to T10 (the control-plane, national data plane and edge Terraform).
  - Each cloud resource has an AWS reference implementation, the provider the repository's Terraform already uses; it is a reference, not a decision.
- **Contabo, built in M19, not yet applied** (owner decision D-37; `infra/terraform/modules/contabo/README.md`):
  - The same contracts on Contabo: `deployments/control_plane_contabo` (one stack per control-plane region) and `deployments/shared_cloud_contabo` (a shared-cloud data plane, also usable as a country's data plane where its rules allow Contabo), with `environments/contabo/{dev,staging,prod}`. Every Contabo region is a required input; Contabo's own default region is never used.
  - Contabo offers no managed Kubernetes, database, cache, key service, load balancer or DNS, so THYRON runs them: k3s with embedded etcd on three servers and at least three workers; PostgreSQL 16 on two servers per stack (a streaming standby; in a control-plane replica region, a cross-region standby of the writer over TLS); pgBackRest with continuous WAL archiving for point-in-time recovery, encrypted on the server, to two object storage locations; database files on an encrypted volume whose key never rests on the server; Redis on data planes. Contabo's firewall and a host firewall admit only the operators' addresses, ingress and named peers.
  - No secret is in user data or Terraform state: `infra/tools/contabo_bootstrap.py` delivers join tokens, keys and passwords over SSH on stdin. Failover keeps its tool (`control_plane_failover.py --provider contabo`); database failover, backups and restore, cluster upgrades and server replacement have procedures in `docs/runbooks/contabo`. Policy rule T11 checks the Contabo Terraform.
  - **Evidence.** Contabo documents object locking with a governance-mode example, not that compliance mode is enforced, and has no key service for server-side encryption. `infra/tools/check_object_lock.py` proves a bucket against the evidence rules (compliance mode, retention that cannot be shortened, locked versions that cannot be deleted or overwritten, conditional writes, checksums, encryption under a named key). Until a Contabo bucket passes it, and the encryption gap is decided, evidence goes to another S3 store that passes it in one of the deployment's allowed data locations, or to in-country storage; the data plane refuses an evidence store outside its data locations.
  - **Countries that do not allow Contabo.** Contabo has no region in Africa (D-37). A country whose rules do not allow its data on Contabo keeps its data plane in a data centre in the country under the sovereign installation (§6.3, M14); only the global control plane, which holds no customer content, stays on Contabo.
  - Verified against the published Contabo provider's schema with a mocked provider only; what needs a real Contabo account is listed in the module README.
- **Still open.** The Contabo regions of the control plane and of each data plane, and the writer region (owner decisions); whether Contabo's object lock meets the evidence rules (run the check on a real account); the adapter image's digest; a web application switching host on a 421; a private staff edge, WAF and certificates; applying all of it in the production rehearsal (`docs/pilot/production-rehearsal-infrastructure.md`).

---

## 5. Deployment requirements (source C)

- Infrastructure as Code.
- Separate development, staging and production.
- Automated database migrations.
- Encrypted backups.
- Disaster recovery.
- Blue-green or rolling deployments.
- Centralised monitoring.
- Infrastructure vulnerability scanning.
- Network segmentation.
- Software supply-chain controls.

For the initial US launch, provide a US-hosted deployment option. A private deployment must be separately provisioned and independently monitored.

---

## 6. Sovereign cloud (editor's specification)

### 6.1 Definition

A **sovereign cloud** is cloud infrastructure in which a nation, or an institution acting under its law, keeps control in four ways:

| Dimension | What it means | Question it answers |
|---|---|---|
| **Data sovereignty** | Data, backups and logs are stored and processed only inside the chosen jurisdiction | Where is our data, physically and legally? |
| **Operational sovereignty** | The platform is run, supported and administered by staff who are located in the jurisdiction and cleared under its rules. No foreign operator has standing access | Who can touch the systems, and from where? |
| **Legal sovereignty** | The operator is not subject to a foreign law that could compel it to disclose data or switch off service | Which courts and governments can order access? |
| **Technical sovereignty** | The customer holds the encryption keys and can inspect, audit and keep running the system, even when disconnected from the vendor | Can we keep operating, and prove control, if the vendor or a foreign government withdraws? |

"Data residency" alone covers only the first row. A deployment is sovereign only when all four hold. It can be built on a national provider's cloud, a hyperscaler's sovereign region operated by a local partner, or the customer's own data centres.

### 6.2 Why it matters for THYRON

- **The data is the most sensitive a state holds.** THYRON stores intelligence observations, case files, evidence, threat assessments and official communications credentials. A government cannot let a foreign party reach them through access or legal compulsion.
- **It is often a legal or procurement precondition.** Public-sector security, data-protection and classification rules in many countries require in-country hosting, local operation and certified providers. Without a sovereign option, THYRON cannot bid for National and Sovereign edition contracts (E §5.4–5.5).
- **Evidence must stand up in court.** Chain of custody is stronger when evidence never leaves the jurisdiction and the custodian controls the keys (THR-041, RSK-021).
- **Continuity.** A national deployment must keep running through a dispute with the vendor, sanctions, export controls or loss of international connectivity (RSK-013, RSK-028).
- **Trust and legitimacy.** Citizens and oversight bodies accept a government platform more readily when it is demonstrably under national control.
- **Commercial value.** Sovereign deployment is a separately priced line: design $250,000–$750,000, implementation $1M–$5M, and operations $0.5M–$5M+ a year (E §5.5). It also supports perpetual, customer-operated licences (E §4.2).

### 6.3 How THYRON delivers it

| Requirement | THYRON design | Where |
|---|---|---|
| Data and processing stay in country | Customer-operated mode. Storage, processing, backup, access and AI locations are recorded per deployment, and the database refuses a registration that omits any of them | §2 above; `commercial.deployment_registrations` (0004); NFR-DRS-01–03 |
| No vendor standing access | The customer operates the platform, or a certified in-country partner does. Vendor support uses just-in-time access granted by the customer and is logged in the audit chain | [08](08-security.md); NFR-SE-09; [23](23-operations.md) |
| Customer-held keys | Customer KMS or HSM for database, object storage and vault encryption (`customer_managed_keys`) | 0004; [22](22-data-governance.md) |
| Runs disconnected | Signed release bundles delivered offline or by controlled transfer. A signed licence file needs no call home, and perpetual licences never expire | §2 above; E §17 |
| AI without foreign providers | The LLM provider gateway routes only to in-country or self-hosted models | [03](03-ai-agent-system.md); [05 §1.1](05-technical-architecture.md#11-target-runtime-architecture-editors-upgrade-built-on-source-f); NFR-DRS-03 |
| Auditable by the state | Hash-chained audit and custody logs that the customer can verify itself (`verify_audit_chain`, `verify_custody_chain`) | 0006, 0007 |
| Exit | Full export in open formats, then verified deletion | C-010; NFR-PO-01–04 |

### 6.4 What still has to be built (M10)

- ~~An offline packaging and signing pipeline for release bundles and licence files.~~ Built in M10 ([ADR-0035](adr/0035-hybrid-infrastructure-and-sovereign-delivery.md)): signed bundles, offline licence files with a 30-day grace period, signed cancellation lists and an optional renew-by date, and signing inside hardware security modules (`packages/release-tools`). Wankong Inc holds the signing keys (D-37); the HSM product, the signing hosts and the named key holders remain.
- A self-hosted model pack: approved open-weight models, sized and tested for in-country inference.
- ~~A certified-partner programme and in-country support arrangements.~~ Built in M15 ([ADR-0040](adr/0040-global-scale-and-partner-ecosystem.md)): the partner registry, certifications with a two-person rule and expiry, and in-country support arrangements that only a covered partner can take (migration 0030, [docs/partners/PROGRAMME.md](../partners/PROGRAMME.md)). The partner model and its commercial terms remain the owner's decision.
- An installation and verification kit that lets the customer confirm the four sovereignty dimensions on site. The verification part is built in M10 (`thyron-release verify-site`); installation remains.
- Mapping to each target country's certification scheme. Which schemes apply is a legal question for each jurisdiction profile (09).
- Signed container images with provenance. Built in M15, not yet run: the release workflow (`.github/workflows/release-images.yml`, `tools/supply-chain`) builds each image reproducibly from base images pinned by digest, writes an SPDX SBOM and SLSA v1 provenance, and signs and attests with cosign using a key in a key management service. THYRON's Ed25519 key of purpose `image` signs, offline, an image attestation that binds each digest to its SBOM and provenance (`thyron-release images`). The sovereign installer refuses an unsigned or mismatched image, and an optional Kyverno admission policy (`infra/k8s/components/image-signatures`, rule K17) admits only signed, attested THYRON images by digest, checked offline. Wankong Inc holds the release-signing keys, the `image` key included (D-37; `packages/release-tools/KEY-CEREMONY.md`). Still open: the named holders within Wankong Inc, the HSM device and which key service holds the cosign key; whether the admission policy is mandatory on customer-operated sites; images for platforms other than `linux/amd64`.
- Independent assurance. Built in M15 as programme and tooling only: the external penetration testing programme and its findings register, which blocks a release (gate G-03) while a critical or high finding is past its SLA; readiness maps for ISO/IEC 27001:2022 and SOC 2, with an evidence pack (`docs/certification`, `tools/assurance`). No external test has been run and no certification is held; which certification comes first is the owner's decision.
