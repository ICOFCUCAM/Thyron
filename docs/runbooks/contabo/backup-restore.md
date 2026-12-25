# Backups and point-in-time recovery on Contabo

Each database primary backs itself up with pgBackRest: a full backup every
Sunday and a differential every other day (01:00 UTC, randomised by up to 30
minutes), and continuous WAL archiving (a segment at least every 60 s). Every
backup and WAL segment is encrypted on the server (aes-256-cbc, passphrase
`THYRON_BACKUP_CIPHER_PASS` in the secret store) and sent to two
repositories: `repo1` in the stack's own object storage location and `repo2`
in another location. Retention: `backup_retention_days` (default 35) of full
backups, with the WAL they need.

**Losing the cipher passphrase loses every backup.** It is kept in the secret
store and in the offline copy of the store's recovery material.

## Check the backups

On the primary:

```bash
sudo -u postgres pgbackrest --stanza=thyron info          # both repositories, last backups, WAL range
sudo -u postgres pgbackrest --stanza=thyron check         # archiving works now
systemctl list-timers 'thyron-backup-*'
```

A backup or check that fails is ALR-13 ([backup failed](../backup-failed.md));
a last backup older than the RPO is THY-MON-10 ([backup too old](../backup-too-old.md)).

## Restore (point in time)

Restore onto a server that is not serving: a new server, or the standby
taken out of service. Never restore over a running primary.

1. Choose the target time (UTC) and write it in the change record.
2. On the restore server, with the encrypted volume open
   (`contabo_bootstrap.py --step unlock --only-server <name> --execute`, or
   `thyron-postgres volume` on a new server) and PostgreSQL stopped:

   ```bash
   sudo systemctl stop postgresql@16-main
   sudo -u postgres pgbackrest --stanza=thyron --delta \
     --type=time --target='2026-01-01 12:00:00+00' --target-action=promote \
     --repo=1 restore
   sudo systemctl start postgresql@16-main
   ```

   Use `--repo=2` when the region's own location is unavailable. The server
   needs `/etc/pgbackrest/conf.d/secrets.conf` (`contabo_bootstrap.py --step backup`).
3. Check: `sudo -u postgres psql -c 'SELECT pg_is_in_recovery(), now()'`,
   then the application checks of [the restore check](../restore-check-failed.md)
   (row counts, the audit hash chain: `compliance.verify_tenant_audit_chain`).
4. To make it the stack's primary, follow [database failover](database-failover.md),
   section 2, from "Then move the host name".

## The restore check

Quarterly (spec 23), and after any change to backups: restore the latest
backup to a temporary server (`server_count` unchanged; a hand-made Contabo
server in the same region, cancelled afterwards), run step 3, record the
result and the time it took, and cancel the server.

## A backup location is lost

Backups continue to the other repository; `pgbackrest check` reports the lost
one. When the location returns, run `pgbackrest --stanza=thyron --repo=<n>
--type=full backup` to start a new chain there. If it does not return, apply
the stack with another `backup_object_storage_id` (another allowed backup
location: the deployment contract checks it), then run
`contabo_bootstrap.py --step backup` and a full backup to the new repository.

### When the second repository is at another provider (Hetzner, D-48)

Repository 2 is then the Hetzner bucket of `deployments/hetzner_backup_target`
([modules/hetzner](../../../infra/terraform/modules/hetzner/README.md)). The
same steps apply with these differences:

- The restore check reads from it with `--repo=2`; the Hetzner keys
  (`THYRON_BACKUP2_S3_*`) must be on the server (`contabo_bootstrap.py --step
  backup`; the tool refuses to run without them and never sends Contabo's keys
  to Hetzner).
- If the whole Contabo account or location is lost, the restore runs from
  Hetzner alone, onto servers rebuilt in an allowed data location. The cipher
  passphrase from the secret store is all that is needed besides the Hetzner
  keys.
- If Hetzner's location is lost and does not return, a new target (another
  location, or `backup_object_storage_id` at Contabo) changes the deployment's
  backup location: it must be one of `backup_locations`, and the deployment
  registration's transfer mechanism must cover it (counsel), before the
  stack is applied again.
