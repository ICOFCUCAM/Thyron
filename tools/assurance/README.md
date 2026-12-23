# Assurance: certification readiness checks and evidence packs (M15)

Tools for ISO/IEC 27001 and SOC 2 readiness. They never mark a control as
met: an assessor or auditor decides. Python 3 standard library only.

## Mapping checker

```sh
python3 -I tools/assurance/check_mappings.py [--json]
```

Checks the readiness mappings in [`docs/certification`](../../docs/certification/README.md):
every ISO/IEC 27001:2022 Annex A control (93) and every SOC 2 Trust Services
Criterion (61) appears exactly once in the mapping's requirements section,
nothing else is listed, each row has a status (*Built*, *Partial*,
*Specified*, *Not covered*) and a provider (THYRON, customer, partner,
hosting provider), and each C-nn id it cites exists in the
[controls evidence index](../../docs/legal-review/04-controls-evidence-index.md).
Every relative link in the folder must resolve, including `#anchors`. Exit 0
passed, 1 failed.

## Evidence pack

```sh
python3 -I tools/assurance/evidence_pack.py build --out DIR --release 1.0.0 \
  [--bundle BUNDLE --trusted-keys trusted-keys.json] [--checks policies,monitoring,mappings]
python3 -I tools/assurance/evidence_pack.py verify --pack DIR/thyron-evidence-pack-1.0.0
```

`build` re-runs the repository checks (infrastructure policies, monitoring
configuration, mappings) and collects their logs; copies the mappings and the
controls evidence index; for `--release`, copies the release-readiness report
and the penetration test findings register from `release-evidence/<release>/`
and assesses the register at the pack's time; for `--bundle`, verifies the
signed images (`thyron-release images verify --bundle`; build the CLI first
with `npm run build -w @thyron/release-tools`); writes `FOR-PEOPLE.md`, the
list of requirements not proven by the repository (*Partial*, *Specified*,
*Not covered*) with who must provide them; and writes `MANIFEST.json`
(`thyron.evidence-pack/1`) with the commit, the time, each check's result,
what is missing, and the SHA-256 of every file. A failed check is recorded as
failed, and missing evidence as missing; neither is left out. `verify`
recomputes every hash and lists files added, removed or changed.

The pack holds what the repository can show. ISMS records, policies, HR
records, the hosting provider's reports and penetration test reports are
provided by people (see `FOR-PEOPLE.md`).

## Tests

```sh
python3 -I tools/assurance/test_assurance.py
```
