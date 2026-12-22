# Rolling back a release

Use this when a release causes errors, a security problem or data defects in a
deployment, and the fix cannot be shipped forward quickly. Specification 23 §2:
the application is redeployed at the previous image within 15 minutes; the
database is fixed forward; point-in-time restore is the last resort.

All times are UTC. Roll back one deployment at a time; a shared-cloud
deployment serves every national environment in it, so tell the
communications lead which countries are affected.

## Migrations are forward-only

THYRON has no down-migrations. The migration runner (`infra/migrate/migrate.sh`)
applies each pending file of `database/migrations` once, in one transaction,
records it with its SHA-256 in `thyron_migrations.applied`, and refuses a
migration that changed after it was applied. Therefore:

- **Never edit or delete an applied migration**, and never delete its row in
  `thyron_migrations.applied` to "re-run" it. The runner would refuse the
  changed file, and the ledger would no longer describe the database.
- Migrations are written expand–contract (backward compatible for one
  release, specification 23 §2), so the **previous application image runs on
  the new schema**. Rolling back the application does not need a schema
  rollback.
- A schema or data defect is corrected by a **new migration** (a forward fix),
  reviewed and released like any other.
- Specification 23 §2 also says "down-migrations tested for every release";
  that does not match the code. The owner should decide which is right
  (see the M12 report).

## Decide

| Situation | Action |
|---|---|
| Errors or a regression in the application, schema unchanged or compatible | Roll back the application (below). Target: 15 minutes |
| A migration failed during the rollout | Nothing to roll back: the runner applies each migration in one transaction and stops; `rollout.sh` did not roll out the application. Fix the migration as a new file, or fix the data that made it fail, then roll out again |
| A migration applied but is wrong (bad constraint, slow index) | Roll back the application if it is affected, then ship a forward-fix migration |
| Data was corrupted by the release | Stop writes on the affected path (suspend publishing for the affected tenants, or the AI kill switch), roll back the application, then repair with a reviewed forward fix. Point-in-time restore only with the engineering lead's and the product owner's decision, because it discards every later write of every tenant in the database |
| A security problem in the release | Security lead decides; roll back the application, rotate what may be exposed |

## Roll back the application

1. Declare or join the incident; the incident commander approves the rollback
   (an emergency change, specification 23 §2: approved by the on-call lead,
   reviewed within 2 business days).
2. Find the previous release's image tag or digest: the previous release
   bundle's manifest (`thyron-release.json`, `packages/release-tools`) or the
   deployment history:

   ```sh
   kubectl -n thyron rollout history deployment/core-api
   kubectl -n thyron get deployment core-api -o jsonpath='{.spec.template.spec.containers[0].image}'
   ```

3. Check that no migration of the bad release is required by the previous
   image in a way that breaks it (expand–contract should guarantee this; the
   release notes name any exception):

   ```sql
   SELECT filename, applied_at FROM thyron_migrations.applied ORDER BY applied_at DESC LIMIT 5;
   ```

4. Set the overlay's image to the previous tag or digest (the `images:` entry
   of the deployment's overlay, for example
   `infra/k8s/overlays/shared-cloud-prod/kustomization.yaml`), in a commit
   on the release branch, and roll out with the standard tool:

   ```sh
   infra/tools/rollout.sh infra/k8s/overlays/<overlay>
   ```

   `rollout.sh` applies the foundations and runs the migration Job first. With
   no new migration file the Job applies nothing (the ledger already has every
   file), then it rolls out the API and workers with `maxUnavailable: 0`.
   In an emergency, `kubectl -n thyron rollout undo deployment/core-api` and
   `kubectl -n thyron rollout undo deployment/worker` are faster, but the overlay
   must then be corrected so the next rollout does not reapply the bad image.

5. Watch the rollout and the alerts:

   ```sh
   kubectl -n thyron rollout status deployment/core-api --timeout=15m
   kubectl -n thyron rollout status deployment/worker --timeout=15m
   ```

   Confirm that ThyronApiErrorBudgetFastBurn and the other alerts that fired
   clear, and that the publishing backlog drains.

6. For private, hybrid Plane B and sovereign deployments, the customer applies
   the previous release bundle with its own change board; THYRON provides the
   bundle and this procedure.

## Point-in-time restore (last resort)

Only with the engineering lead's and product owner's decision, and with the
security lead if the cause is a security incident. It loses every write after
the chosen time for every tenant of the database.

1. Restore to a new database instance at the chosen time (the provider's
   point-in-time recovery; WAL archived continuously, specification 23 §7).
2. Verify it before switching: `database/scripts/verify-restore.sh` checks row
   counts, the audit hash chains, custody chains, row-level security, policies,
   grants and the migration level.
3. Switch the application's database endpoint, roll out, and record in the
   incident the time range lost and which tenants were affected. Customers in
   every affected national environment are notified (specification 23 §5.3).

## Post-incident

Every rollback in production is reviewed: SEV1 and SEV2 within 5 business days
(specification 23 §5.4); emergency changes within 2 business days
(specification 23 §2). Add a test that would have caught the defect before
release.
