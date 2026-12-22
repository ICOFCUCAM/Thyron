# Launch-day checklist

For the commercial launch of a release in one or more national environments
(the first launch market is one of them; the checklist is the same for every
country). All times are UTC. Keep the completed checklist with the release's
evidence under `release-evidence/<release>/`.

Owner of the checklist: the engineering lead. The product owner approves the
go/no-go decision.

## The day before (T − 1 day)

- [ ] The release-readiness report for the release candidate shows **ready**
      for every launch jurisdiction:
      `python3 -I tools/release-gates/release_gates.py --release <version> --jurisdictions <codes> --scope release-evidence/<version>/scope.json`.
      Every gate of specification 13 §9 is passed, none has missing evidence.
- [ ] The report (`release-readiness.json` and `.md`) is in the signed release
      bundle, and `bundle verify` passes on the bundle (`packages/release-tools`).
- [ ] The candidate commit in the report is the commit the release images were built from.
- [ ] Each launch jurisdiction has its legal compliance assessment record, and
      each platform offered there its permission verification record
      (gates G-06 and G-04).
- [ ] Production monitoring is live for every deployment serving a launch
      jurisdiction (gate G-10): rules loaded, a test page sent and acknowledged
      through each receiver (platform, security, compliance), dashboards for
      every SLO.
- [ ] The metrics the alerts need are emitted in those deployments
      (`infra/monitoring/METRICS.md`); any still missing are listed, with the
      alerts that are therefore silent, and accepted in writing by the product owner.
- [ ] On-call rotas are staffed for launch week: platform primary and
      secondary, security, compliance duty (specification 23 §4). Everyone
      has just-in-time production access tested.
- [ ] No customer-declared freeze window covers the launch (specification 23 §2).
- [ ] Backups: the latest sample restore passed within 30 days; the last
      WAL archive is under 30 minutes old (`ThyronBackupTooOld` silent).
- [ ] The previous release's image digests are written down for a rollback
      ([rollback.md](rollback.md)).
- [ ] Customer communications are ready: release notes, status page, support
      contacts for each launch country, in its languages.

## Go / no-go (T − 2 hours)

- [ ] No open SEV1 or SEV2 incident in the target deployments.
- [ ] All alerts in the target deployments are quiet, or each firing one is
      understood and accepted.
- [ ] Error budget for the month is not exhausted in the target deployments.
- [ ] The product owner says go, recorded in the launch record with the time.

## Rollout (T)

- [ ] Roll out each deployment with `infra/tools/rollout.sh infra/k8s/overlays/<overlay>`;
      the migration Job completes before the application.
- [ ] `kubectl -n thyron rollout status` passes for `core-api` and `worker`.
- [ ] `/health/ready` answers 200 through the public endpoint from every
      probe location (`ThyronApiProbeFailing` silent).
- [ ] The migration ledger matches the release:
      `SELECT count(*) FROM thyron_migrations.applied` equals the number of
      migration files in the bundle.
- [ ] Each national environment is active and on the expected configuration
      version (`national.environments`), and its deployment reports a healthy
      heartbeat with the released version (`global.deployment_health`,
      no `version_drift`).
- [ ] Smoke test per national environment with a pilot or test tenant only:
      sign in, draft content, approve it, queue a publication to a sandbox
      account, receive the receipt; never with a real customer account outside production.

## First hours (T to T + 4 hours)

- [ ] Watch every 15 minutes: availability and latency per national
      environment, publishing start delay and failures, connector errors,
      queue depth and age, outbox lag.
- [ ] Any SEV1 or SEV2: follow its runbook; roll back if the fix is not
      quick ([rollback.md](rollback.md)).
- [ ] Customer onboarding proceeds per the pilot plan; account managers report
      problems to the incident channel.

## First week

- [ ] Daily review of alerts at the on-call handover (UTC), non-actionable
      pages noted for the monthly review (NFR-OB-05).
- [ ] Audit-chain verification has run every day (`ThyronAuditChainVerificationOverdue` silent).
- [ ] Capacity against the scale stage (specification 23 §8): headroom of at
      least 40% on API, workers and database at peak.
- [ ] Post-launch review within 5 business days, with actions and owners.
