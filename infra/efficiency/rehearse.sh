#!/bin/sh
# THYRON efficiency test environment (M17): runs the M16 rehearsal harness
# against this environment, with the multi-country load test as its load
# step. In the tools container (run.sh). The synthetic users' tokens go from
# tokens.json into the harness's environment here only.
#   EFF_DURATION (default 2m), PGPASSWORD (the environment's superuser, for the restore check)
set -eu
umask 077
cd /repo
node infra/efficiency/rehearsal-env.ts /work/tokens.json /work/rehearsal.env "${EFF_DURATION:-2m}"
set -a; . /work/rehearsal.env; set +a
rm -f /work/rehearsal.env
exec node tools/rehearsal/rehearsal.ts --out /work/results/rehearsal
