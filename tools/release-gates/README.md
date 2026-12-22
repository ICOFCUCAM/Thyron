# Release-gate runner

Decides whether a THYRON release candidate may be released: every release gate
of specification 13 §9 must have evidence that it passed. Python 3 standard
library only.

```sh
# Evaluate recorded evidence for release 1.0.0 in two launch jurisdictions:
python3 -I tools/release-gates/release_gates.py --release 1.0.0 \
    --jurisdictions US,GH --platforms facebook,x,youtube

# Platforms that differ per jurisdiction: a scope file (templates/scope.example.json)
python3 -I tools/release-gates/release_gates.py --release 1.0.0 \
    --scope release-evidence/1.0.0/scope.json

# Run the automated suites now and record their results, then evaluate:
export PGHOST=... PGPORT=... PGUSER=... THYRON_TEST_DB=... THYRON_API_TEST_DB=...
python3 -I tools/release-gates/release_gates.py --release 1.0.0 --scope ... --run all
```

| Option | Meaning |
|---|---|
| `--release` | The release (semantic version, e.g. `1.0.0`, `1.0.0-rc.1`); evidence is read from `release-evidence/<release>/` |
| `--jurisdictions` | Launch jurisdictions (ISO 3166-1 codes). Required, here or in the scope file: a release is evaluated for its target national environments. Nothing in the runner is specific to a country |
| `--platforms`, `--scope` | Platforms offered in every jurisdiction, or per jurisdiction in a scope file |
| `--run` | `none` (default), `all`, or suite ids: run them and record results under `suites/` |
| `--commit`, `--commit-date` | The candidate commit (default `HEAD`) and its date (default from git) |
| `--at` | Evaluation time (default now, UTC) |
| `--max-age-days` | Override every evidence item's maximum age |
| `--evidence-dir`, `--out`, `--gates` | Other locations |

Exit status: 0 ready (every gate passed), 1 not ready, 2 usage or
configuration error.

## Files

- `gates.json`: the gates, the evidence each requires, the automated suites
  (commands, how to count passes and failures, the line that marks success,
  the minimum number of checks), the sign-off and measurement definitions
  (who may approve, whether a second person must prepare, thresholds,
  maximum age, whether the evidence must postdate the candidate commit).
- `release_gates.py`: the runner.
- `test_release_gates.py`: its tests (`python3 -I tools/release-gates/test_release_gates.py`).
- `templates/`: record and scope templates. `scope.example.json` is a release
  targeting the United States and Ghana, with each country's platforms taken
  from its national configuration (`tools/pilot/countries/`);
  `templates/gh/records/` holds Ghana's blank, unsigned records for G-04, G-06
  and G-10 (milestone M14), which the runner reports as missing evidence.

The evidence format and the rules for when evidence counts are in
[`release-evidence/README.md`](../../release-evidence/README.md).

## How a gate is decided

Each requirement of a gate is `passed`, `failed` or `missing_evidence`; the
gate takes the worst (failed, then missing, then passed). A requirement is
passed only with at least one evidence file, whose SHA-256 the report lists.

- **Suites** must have a recorded result for the candidate commit, finished
  after the commit date and within the maximum age, with an intact log. The
  runner re-reads the log: exit status 0, no failure lines, the success
  line present, at least the minimum number of passing checks, and any
  output the gate requires (for example the line of a particular test file).
- **Sign-offs and measurements** must be valid, recent and passing (see
  `release-evidence/README.md`).
- **Gate dependencies** (G-12) take the status of the gates they name.

## CI

`.github/workflows/release-gates.yml` runs on version tags and on manual
dispatch: it runs every suite against PostgreSQL 16, evaluates the gates for
the jurisdictions given, and uploads the report and the suite logs as an
artifact. Until sign-offs are recorded for the release, the report says
not ready; the workflow then fails, which is intended.
