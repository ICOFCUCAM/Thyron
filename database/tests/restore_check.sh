#!/usr/bin/env bash
# Acceptance test S-009 (backup restoration: data restored and verified).
# Run after database/tests/run.sh, against the same test database:
#   THYRON_TEST_DB=thyron_test database/tests/restore_check.sh
#
# 1. Backs up the test database, restores it and verifies the restore.
# 2. Copies it, adds audit events in three chains and evidence with custody
#    logs, and verifies a backup of that copy, both directly and against a
#    fingerprint recorded with the backup.
# 3. Tampers with copies (an edited audit row, a lost audit tail, an edited
#    custody event, an added row, row-level security no longer forced, a
#    dropped policy, a lost database grant, a missing migration) and checks
#    that each restore is refused with the right finding.
# Scratch databases are named thyron_restore_* and dropped at the end.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
scripts="$here/../scripts"
db="${THYRON_TEST_DB:-thyron_test}"
tag="$$"
src="thyron_restore_src_$tag"
work="$(mktemp -d)"
scratch=()

psql_q() { psql -X -q -At -v ON_ERROR_STOP=1 "$@"; }
cleanup() {
  for d in "${scratch[@]}"; do psql_q -d postgres -c "DROP DATABASE IF EXISTS \"$d\" WITH (FORCE)" >/dev/null 2>&1 || true; done
  rm -rf "$work"
}
trap cleanup EXIT

# A copy of a database, with its database-level grants (CREATE DATABASE ...
# TEMPLATE does not copy them).
copy_db() {
  local from="$1" to="$2"
  scratch+=("$to")
  psql_q -d postgres -c "CREATE DATABASE \"$to\" TEMPLATE \"$from\""
  psql_q -d postgres -c "SELECT format('GRANT %s ON DATABASE %I TO %s;', a.privilege_type, '$to', coalesce(quote_ident(g.rolname), 'PUBLIC'))
                           FROM pg_database d CROSS JOIN LATERAL aclexplode(d.datacl) a LEFT JOIN pg_roles g ON g.oid = a.grantee
                          WHERE d.datname = '$from'" | psql_q -d postgres
}

failed=0
expect() { # expect <exit code> <pattern> <label> -- command...
  local code="$1" pattern="$2" label="$3"; shift 4
  local got=0
  "$@" > "$work/out.txt" 2>&1 || got=$?
  if [ "$got" = "$code" ] && grep -q -E -- "$pattern" "$work/out.txt"; then
    echo "ok   $label"
  else
    echo "FAIL $label (exit $got, expected $code and /$pattern/)"; sed 's/^/     /' "$work/out.txt" | tail -40
    failed=1
  fi
}

echo "restore  S-009 against $db"
expect 0 'RESTORE VERIFIED' 'the test database restores and verifies' -- \
  "$scripts/verify-restore.sh" --expect-latest --target "thyron_restore_t_$tag" "$db"

copy_db "$db" "$src"
psql_q -d "$src" -o /dev/null <<'SQL'
BEGIN;
-- Audit events in two tenant chains and the platform chain.
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true);
INSERT INTO compliance.audit_events (tenant_id, workspace_id, actor_type, actor_id, action, object_type, object_id, outcome, reason, details, seq, chain_id, prev_hash, row_hash)
SELECT 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a001', 'user', '11111111-0000-0000-0000-000000000002',
       'content.version.' || s, 'content_version', gen_random_uuid(), 'success', 'restore check ' || s,
       jsonb_build_object('n', s, 'note', 'Wanjirũ ✓'), 0, gen_random_uuid(), '', ''
  FROM generate_series(1, 25) s;
SELECT set_config('app.tenant_id', 'b0000000-0000-0000-0000-000000000000', true);
INSERT INTO compliance.audit_events (tenant_id, actor_type, action, object_type, outcome, seq, chain_id, prev_hash, row_hash)
SELECT 'b0000000-0000-0000-0000-000000000000', 'system', 'publishing.job.queued', 'publishing_job', 'success', 0, gen_random_uuid(), '', ''
  FROM generate_series(1, 7);
SELECT set_config('app.tenant_id', '', true);
INSERT INTO compliance.audit_events (tenant_id, actor_type, action, object_type, outcome, seq, chain_id, prev_hash, row_hash)
VALUES (NULL, 'system', 'platform.backup.taken', 'deployment', 'success', 0, gen_random_uuid(), '', '');
-- A case with two evidence items, each registered and then accessed and analysed.
SELECT set_config('app.tenant_id', 'a0000000-0000-0000-0000-000000000000', true),
       set_config('app.workspace_id', 'a0000000-0000-0000-0000-00000000a002', true);
INSERT INTO intelligence.cases (id, tenant_id, workspace_id, case_number, case_type, title, lead_investigator)
VALUES ('a0000000-0000-0000-0000-0000000ca5e9', 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
        'RESTORE-1', 'threat_assessment', 'Restore check case', '11111111-0000-0000-0000-000000000003');
INSERT INTO intelligence.evidence_items (id, tenant_id, workspace_id, case_id, evidence_number, description, storage_ref,
  sha256, size_bytes, acquired_at, acquired_by, acquisition_method)
SELECT ('a0000000-0000-0000-0000-0000000e900' || n)::uuid, 'a0000000-0000-0000-0000-000000000000', 'a0000000-0000-0000-0000-00000000a002',
       'a0000000-0000-0000-0000-0000000ca5e9', 'RV-' || n, 'Restore check item ' || n, 'worm://evidence/rv-' || n,
       encode(digest('evidence bytes ' || n, 'sha256'), 'hex'), 16, now(), '11111111-0000-0000-0000-000000000003', 'platform export'
  FROM generate_series(1, 2) n;
INSERT INTO intelligence.custody_events (tenant_id, workspace_id, evidence_id, action, actor_id, observed_sha256, reason, seq, prev_hash, row_hash)
SELECT tenant_id, workspace_id, id, a, '11111111-0000-0000-0000-000000000003', sha256, 'case work', 0, '', ''
  FROM intelligence.evidence_items, unnest(ARRAY['accessed', 'analysed', 'accessed']) AS a
 WHERE case_id = 'a0000000-0000-0000-0000-0000000ca5e9';
COMMIT;
SQL

expect 0 '3 of 3 audit chains verify \(33 events\)' 'a database with audit chains restores and they verify' -- \
  "$scripts/verify-restore.sh" --target "thyron_restore_s_$tag" "$src"
grep -q -E '2 of 2 evidence custody chains verify \(8 events\)' "$work/out.txt" \
  && echo "ok   its evidence custody chains verify" || { echo "FAIL the custody chains were not reported"; failed=1; }

# A backup taken with its fingerprint, verified later.
"$scripts/db-fingerprint.sh" "$src" > "$work/src.tsv"
pg_dump --format=custom --create --file="$work/src.dump" -d "$src"
expect 0 'RESTORE VERIFIED' 'a stored backup verifies against the fingerprint recorded with it' -- \
  "$scripts/verify-restore.sh" --dump "$work/src.dump" --fingerprint "$work/src.tsv" --target "thyron_restore_b_$tag"

# Tampered backups: each copy is changed, dumped and checked against the
# fingerprint of the original.
tampered() { # tampered <name> <exit> <pattern> <label> <sql>
  local name="thyron_restore_x${1}_$tag"
  copy_db "$src" "$name"
  psql_q -d "$name" -o /dev/null -c "$5"
  pg_dump --format=custom --create --file="$work/$1.dump" -d "$name"
  expect "$2" "$3" "$4" -- "$scripts/verify-restore.sh" --dump "$work/$1.dump" --fingerprint "$work/src.tsv" --target "thyron_restore_r${1}_$tag"
}
tampered audit_edit 1 'audit chain a0000000-0000-0000-0000-000000000000 breaks at sequence 5' 'an edited audit event is caught by its hash chain' \
  "ALTER TABLE compliance.audit_events DISABLE TRIGGER audit_events_append_only;
   UPDATE compliance.audit_events SET reason = 'nothing happened' WHERE chain_id = 'a0000000-0000-0000-0000-000000000000' AND seq = 5;
   ALTER TABLE compliance.audit_events ENABLE TRIGGER audit_events_append_only;"
grep -q 'FAIL     table row counts and row hashes differ' "$work/out.txt" && grep -q 'compliance.audit_events' "$work/out.txt" \
  && echo "ok   and by the row hashes" || { echo "FAIL the row hash comparison missed the edit"; failed=1; }
tampered audit_tail 1 'audit chain b0000000-0000-0000-0000-000000000000 has lost rows at its end' 'a lost audit tail is caught by the chain head' \
  "ALTER TABLE compliance.audit_events DISABLE TRIGGER audit_events_append_only;
   DELETE FROM compliance.audit_events WHERE chain_id = 'b0000000-0000-0000-0000-000000000000' AND seq = 7;
   ALTER TABLE compliance.audit_events ENABLE TRIGGER audit_events_append_only;"
tampered custody 1 'evidence RV-2 .* custody chain breaks at sequence 3' 'an edited custody event is caught by its chain' \
  "ALTER TABLE intelligence.custody_events DISABLE TRIGGER custody_events_append_only;
   UPDATE intelligence.custody_events SET reason = 'moved' WHERE evidence_id = 'a0000000-0000-0000-0000-0000000e9002' AND seq = 3;
   ALTER TABLE intelligence.custody_events ENABLE TRIGGER custody_events_append_only;"
tampered extra_row 1 'restore: +table	identity.users	' 'an added row changes the row count' \
  "INSERT INTO identity.users (id, external_identity_id, email, display_name)
   VALUES ('11111111-0000-0000-0000-0000000000ff', 'idp|intruder', 'intruder@x.test', 'Intruder');"
tampered rls 1 'tenant table intelligence.evidence_items has row-level security not forced' 'row-level security that is no longer forced is caught' \
  "ALTER TABLE intelligence.evidence_items NO FORCE ROW LEVEL SECURITY;"
tampered policy 1 'row-level security and policies differ' 'a dropped policy is caught' \
  "DROP POLICY $(psql_q -d "$src" -c "SELECT quote_ident(policyname) || ' ON ' || schemaname || '.' || tablename FROM pg_policies ORDER BY 1 LIMIT 1");"
tampered db_grant 1 'backup: +database_acl	thyron_app	CONNECT' 'a lost database grant is caught' \
  "REVOKE CONNECT ON DATABASE thyron_restore_xdb_grant_$tag FROM thyron_app;"
# A table created by the latest migration that creates one.
latest_table=""
for f in $(ls -r "$here"/../migrations/[0-9]*.sql); do
  latest_table="$(grep -m1 -i -o -E '^CREATE TABLE [a-z_]+\.[a-z_]+' "$f" | awk '{print $3}' || true)"
  [ -z "$latest_table" ] || break
done
tampered migration 1 'migration level: backup [0-9]{4}, restore [0-9]{4}' 'a restore missing a migration is caught' \
  "DROP TABLE $latest_table CASCADE;"

expect 2 'must start with thyron_restore_' 'the check refuses a scratch database not named thyron_restore_*' -- \
  "$scripts/verify-restore.sh" --target "$db" "$db"
expect 2 'exists' 'the check refuses to reuse an existing database' -- \
  "$scripts/verify-restore.sh" --target "$src" "$db"

left="$(psql_q -d postgres -c "SELECT count(*) FROM pg_database WHERE datname LIKE 'thyron\_restore\_%\_$tag' AND datname NOT LIKE 'thyron\_restore\_src\_%' AND datname NOT LIKE 'thyron\_restore\_x%'")"
[ "$left" = 0 ] && echo "ok   verify-restore.sh dropped its scratch databases" || { echo "FAIL $left scratch databases were left behind"; failed=1; }

if [ "$failed" = 0 ]; then echo "restore check passed"; else echo "restore check FAILED"; exit 1; fi
