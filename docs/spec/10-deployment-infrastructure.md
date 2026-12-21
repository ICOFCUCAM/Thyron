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
