# THYRON audit-chain verifier

Checks an export of your organisation's audit chain offline, so you need not
trust THYRON's own word that the log is intact. Two equivalent verifiers, no
dependencies:

```sh
# TypeScript (Node.js 22.18 or later runs it directly)
node src/verify-audit-chain.ts export.json [--expect-head <sha256>]
# Python 3.8 or later
python3 -I verify_audit_chain.py export.json [--expect-head <sha256>]
```

Get the export in the client portal (Trust centre, Audit chain) or from the API
(`GET /api/v1/compliance/audit-chain/export`, roles compliance officer and
auditor). Exit status: 0 intact, 1 a problem was found (each one printed),
2 the file is not an export.

Keep the `last hash` that each run prints; pass it as `--expect-head` with a
later export of the same range to confirm that history was not rewritten.

The format is in [FORMAT.md](FORMAT.md). Tests: `npm test` in this folder
(Node's test runner and Python's unittest; they build exports at test time and
check that each kind of tampering is detected, and that both verifiers agree).
