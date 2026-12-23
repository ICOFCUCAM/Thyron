# Production rehearsal: infrastructure checklist (M16)

Milestone M16 is accepted on a full rehearsal on production infrastructure
with synthetic data ([12 §2.2](../spec/12-roadmap.md#22-milestone-m16-approved-by-the-owner-d-30)).
This checklist covers the infrastructure part: the global control plane in its
regions, the first country's data plane, the edge, and worker autoscaling. It
is written for any first launch country; nothing in it chooses one.

Each line is ticked only when it was **done on the rehearsal infrastructure**
and its evidence is filed (command output, plan or screenshot, with date and
operator). "Built" means the code exists and is tested in CI; it does not
tick a line.

## 0. Decisions needed before the rehearsal (owner)

| Decision | Needed for | Status |
|---|---|---|
| Cloud provider (the Terraform is an AWS reference) | Everything below | Open |
| Control-plane regions (at least two) and which holds the writer first | §1 | Open |
| First launch country, its data region and backup region, from its jurisdiction profile | §2 | Open |
| Host names and DNS zones for staff and for the country's customers | §3 | Open |
| Accounts per plane (control plane; the country's data plane) and the deploy roles | §1, §2 | Open |

## 1. Global control plane

Code: `infra/terraform/deployments/control_plane` (built, tested with a mocked
provider), overlays `infra/k8s/overlays/control-plane-region-*`.

- [ ] One Terraform root per control-plane region, copied from `example/region-*`, every placeholder replaced; `control_plane_regions` and `control_plane_regions_setting` equal the overlays' `CONTROL_PLANE_REGIONS` (rule T8 passes on the real roots).
- [ ] Overlays: the placeholder `region-a`/`region-b` replaced by the real region codes in every overlay, the routing file and the roots at once (K16, K20, T8 pass).
- [ ] Writer region applied first; `terraform output database_reference` given to each other root as `writer_database_reference`; every replica applied. Evidence: the plans and `aws rds describe-db-instances` (or the provider's equivalent) showing one writer and one replica per other region.
- [ ] Each region's `data_subnet_cidrs` patched into its overlay's `allow-database` rule; the API rolled out (`infra/tools/rollout.sh`) in every region; `thyron_plane_info{plane="control"}` reports every region.
- [ ] Postgres exporter per region's database; `pg_replication_is_replica` and `pg_replication_lag_seconds` visible; THY-MON-30 quiet.
- [ ] **Failover rehearsal**: take the writer's region out (stop its API and block its database); THY-MON-22, THY-MON-29 and THY-MON-30 fire; the edge sends staff to the other region; `control_plane_failover.py` dry run, then `--execute --confirm <region>`; staff writes work again; measured RTO and lost writes recorded against NFR-DR-04.
- [ ] After failover: `writer_region` updated in every root and applied; the old writer's region rebuilt as a replica (`-replace`, after a snapshot) and returned to the edge; exactly one writer (THY-MON-30 clears).
- [ ] The failover tool's refusals seen once on the real infrastructure: a dry run against an available writer without `--planned` is refused.

## 2. The first country's data plane

Code: `infra/terraform/national_data_plane` (built, tested with a mocked
provider); the country's overlay (copy of `shared-cloud-prod`).

- [ ] `<country>.tfvars` from `example.tfvars`: ISO country code, deployment code, data region, backup region and the allowed lists from the country's jurisdiction profile; `terraform plan` passes the deployment contract (and a deliberately wrong backup region is refused, as evidence).
- [ ] Applied; `deployment_registration` registered (`infra/tools/registration_sql.py`); `global.deployments` row with the same code and region, status `active`.
- [ ] National environment: `data_region` and `deployment_id` set to this deployment before the overlay rolls out (a data plane refuses tenants with no data region).
- [ ] Overlay: `THYRON_REGION`, `THYRON_DEPLOYMENT_CODE` from `data_plane_settings`; evidence store settings from `evidence_store_settings`; `allow-database` from `data_subnet_cidrs` (K15 passes).
- [ ] Workers start (they refuse an unregistered or misplaced deployment); THY-MON-23 quiet.
- [ ] Backup and restore within the country's allowed backup locations only (runbooks `backup-failed`, `restore-check-failed`); a restore never moves the plane to another region.

## 3. Edge and DNS

Code: `infra/terraform/deployments/edge` (built, tested with a mocked
provider), design [edge-and-dns-routing](../architecture/edge-and-dns-routing.md).

- [ ] `routing.yaml` with the real regions, staff host names, the country's data plane (its deployment code and region) and origins; K20 passes against the real overlays.
- [ ] Applied; one health check per origin, healthy; staff host name answers with every control-plane region; each customer host name answers with the country's data plane only.
- [ ] Blackbox probes of every origin under job `thyron-edge-origins`; THY-MON-29 quiet.
- [ ] A request for a tenant homed elsewhere sent to the country's data plane: 421 `residency.wrong_region` with `Thyron-Home-Region`, passed through the edge unchanged (no retry on another origin); THY-MON-24 counts it.
- [ ] Taking a control-plane region out removes it from the staff answers within the check interval × threshold; taking the data plane out changes no customer answer (by design).

## 4. Worker autoscaling

Code: `infra/k8s/platform/prometheus-adapter` (built; rendered, kubeconform
and K19 in CI; not yet run).

- [ ] Image digest resolved and pinned (`...:v0.12.0@sha256:...`), annotation `thyron.io/digest-pending` removed; `python3 -I infra/tools/check_policies.py --release` passes.
- [ ] Prometheus, cert-manager and the namespace `observability` in the data-plane cluster; `--prometheus-url` and the NetworkPolicy's Prometheus selector patched.
- [ ] `kubectl apply -k infra/k8s/platform/prometheus-adapter`; APIService `v1beta1.external.metrics.k8s.io` Available; `kubectl get --raw` returns `thyron_queue_depth` for each queue; `kubectl describe hpa worker` shows the five queue metrics.
- [ ] Load test at the multi-country target (`tests/load`): workers scale up on a publishing backlog and back down slowly; THY-MON-25 and THY-MON-31 quiet, or explained.
- [ ] The worker maximum checked against the production database's connection budget (owner decision 2 of ADR-0040).

## 5. Evidence and sign-off

- [ ] Every line above with its evidence filed; deviations recorded with the owner's approval.
- [ ] Policy checks (`check_policies.py --release`), monitoring checks and Terraform checks green on the commit that was applied.
