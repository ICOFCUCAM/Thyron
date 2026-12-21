# 10 — Deployment and infrastructure

[← Specification index](README.md)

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
