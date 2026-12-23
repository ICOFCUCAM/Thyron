# @thyron/release-tools

Tools for running THYRON disconnected (specification 10 §6.3–§6.4): signed
release bundles, signed licence files that need no call home, and the
sovereignty verification kit. No runtime dependencies: Node 22 and
`node:crypto` (Ed25519) only.

```
npm run build -w @thyron/release-tools
node packages/release-tools/dist/cli.js <command>     # or: npx thyron-release <command>
```

## Keys and rotation

| Command | Does |
|---|---|
| `keygen --private FILE --public FILE` | Ed25519 key pair; the private key is written with mode 0600 and never overwritten. Keep it on the offline signing host. |
| `trust --keys FILE --public FILE --purposes release,licence [--valid-from TS] [--valid-until TS]` | Adds a public key to a trusted-keys file. Purposes: `release`, `licence`, `revocation`, `model_pack`, `deletion`, `image`. |
| `retire --keys FILE --key-id ID [--at TS]` | Ends a key's window: signatures dated from then on are refused; earlier ones still verify. |
| `revoke --keys FILE --key-id ID` | Refuses every signature by the key (compromise). |

Trusted-keys file (`thyron.trusted-keys/1`), the customer's root of trust:

```json
{ "format": "thyron.trusted-keys/1",
  "keys": [ { "key_id": "ed25519:<first 32 hex of SHA-256 of the raw public key>",
              "public_key": "-----BEGIN PUBLIC KEY-----...", "purposes": ["release", "licence"],
              "valid_from": "2026-01-01T00:00:00Z", "valid_until": null, "revoked": false } ] }
```

Signature envelope (`thyron.signature/1`): `{ format, algorithm: "ed25519",
purpose, key_id, signed_at, payload_sha256, signature }`. The Ed25519
signature covers the canonical JSON of every other field, so the purpose
(release or licence), the date and the document hash cannot be changed or
replayed.

Canonical JSON follows the court-export manifest rules: keys sorted at every
level, no whitespace, UTF-8, integers only.

## Release bundles

`bundle build --dir DIR --version 2.1.0 --key signing.key [--components components.json]`
writes `thyron-release.json` (the manifest, in canonical JSON) and
`thyron-release.sig.json` (the detached signature) into the bundle directory.
`bundle verify --dir DIR --trusted-keys trusted-keys.json` refuses an added,
missing or altered file, a link or other non-regular file, a manifest that is
edited or not canonical, an untrusted, retired, revoked or wrong-purpose key.

```json
{ "format": "thyron.release-manifest/1", "product": "THYRON", "version": "2.1.0",
  "created_at": "2026-12-01T00:00:00.000Z",
  "components": [ { "name": "core-api", "version": "2.1.0", "kind": "image",
                    "image": "registry.local/thyron/core-api", "image_digest": "sha256:...",
                    "files": ["images/core-api.tar"] } ],
  "files": [ { "path": "images/core-api.tar", "size": 123, "sha256": "..." } ] }
```

## Licence files

`licence issue --in licence.json --key signing.key --out licence.signed.json`;
`licence verify --licence FILE --trusted-keys FILE [--running-version V] [--at TS] [--entity NAME] [--module CODE]`.

The licence (`thyron.licence/1`) carries the fields of `commercial.licences`
and `commercial.licence_entitlements` (migration 0004): `licence_id`,
`licence_model` (subscription | perpetual), `edition`, `licensed_entity`,
`licensed_version_scope` (semver range), `term_months`, `term_start`,
`term_end`, `deployment_model`, `jurisdictions`, `environments`,
`institutional_users`, `connected_accounts`, `modules`, `affiliates`,
`exclusive`, `transferable`, `support_entitlement`, `issued_at`. The signed
file is `{ "format": "thyron.licence-file/1", "licence": {...}, "signature": {...} }`.

- A subscription is valid on UTC days `term_start <= day < term_end`, where
  `term_end = term_start + term_months` (12, 36 or 60), as in the database.
  After `term_end` a 30-day grace period follows (owner's decision, ADR-0035):
  the licence still verifies, with `inGrace: true` and a warning to renew, until
  `term_end + 30 days` (exclusive). `verify-site` marks a licence in grace for review.
- A perpetual licence never expires; it is valid from `term_start` for running
  versions inside `licensed_version_scope` (for example `>=2.0.0 <3.0.0` or
  `^2.0.0`; a pre-release such as `3.0.0-rc.1` is outside `<3.0.0`).
- A subscription may carry `refresh_by` (set per contract): the date by which
  a fresh licence file must be issued. From that day it runs in grace, and 30
  days later it stops, so a site cut off from THYRON cannot run on a suspended
  or terminated contract for longer. Perpetual licences cannot carry it.
- A perpetual licence may carry `maintenance_until` (M18): the end, exclusive,
  of its latest maintenance period (`commercial.updates_entitled_until`,
  migration 0035). `checkUpdateEntitlement(licence, releasedOn)` says whether a
  release published on that day may be installed: a subscription receives every
  release; a perpetual licence only those published before `maintenance_until`.
  The licence itself keeps running without maintenance (C-003).
- Verification returns `{ valid, reasons, warnings }` and never throws on bad input.

## Cancellation lists

`revocations issue --in list.json SIGNER --out thyron-revocations.json`;
`revocations verify --list FILE --trusted-keys FILE [--state FILE]`;
`licence verify ... --revocations FILE [--state FILE]`.

THYRON signs a complete, numbered list (`thyron.licence-revocations/1`:
`sequence`, `issued_at`, `entries[{licence_id, status suspended|terminated,
effective_at, reason}]`) with a key trusted for the purpose `revocation`, and
ships it as `thyron-revocations.json` inside every release bundle (so the
bundle signature covers it too) and update; a hybrid site also receives it over
its link. A listed licence is refused from `effective_at`, with no grace
period. With `--state`, a site records the highest list number it has accepted
and refuses an older list, so a cancellation cannot be undone by restoring an
earlier file; a licence is reinstated by a later list that no longer names it.
`verify-site --bundle DIR` uses the bundle's own list. The draft list is
produced from the platform's licence records by
`database/scripts/revocation-draft.sql`, then signed at the signing ceremony.

A fully disconnected site that never takes an update cannot learn of a
cancellation: there, `refresh_by` bounds how long it runs, and the contract is
the remedy.

## Model packs (M14)

A sovereign site runs AI on an inference server inside its country
(core-api `AI_PROVIDER=self_hosted`; services/core-api/docs/self-hosted-ai.md).
A model pack manifest records which model that is, so the site can verify
offline that the weights it serves are the ones that were evaluated and
approved. THYRON names no model: the manifest is written for whichever model
the customer and THYRON approve, and its name is an opaque string.

`model-pack sign --in pack.json SIGNER --out pack.signed.json [--weights DIR]`
checks the manifest and signs it with a key trusted for the purpose
`model_pack`; with `--weights`, the weights files and their digest are taken
from the directory. It refuses a pack whose evaluation did not pass.
`model-pack verify --pack pack.signed.json --trusted-keys FILE [--weights DIR] [--model NAME] [--at TS]`
checks the signature, that the pack is not signed in the future, that its
evaluation passed, that `--model` (the deployment's `AI_MODEL`) is the pack's
model, and that every weights file in `--weights` matches, with none missing
or added.

```json
{ "format": "thyron.model-pack/1",
  "model": { "name": "<the AI_MODEL value>", "version": "<publisher's revision>", "publisher": "..." },
  "weights": { "digest": "sha256:<SHA-256 of the canonical JSON of files>",
               "files": [ { "path": "weights/part-1.bin", "size": 123, "sha256": "..." } ] },
  "licence": { "name": "<SPDX id or name>", "text_reference": "LICENCE.txt", "restrictions": ["..."], "reviewed_by": "..." },
  "evaluation": { "record": "<evaluation report reference>", "performed_by": "...", "performed_at": "2026-12-01T00:00:00Z",
                  "suites": [ { "name": "...", "result": "...", "passed": true } ], "passed": true },
  "approved_by": [ { "name": "...", "role": "...", "approved_at": "2026-12-02T00:00:00Z" } ],
  "serving": { "runtime": "...", "accelerator_memory_gib": 48, "context_tokens": 32768, "quantisation": "..." },
  "created_at": "2026-12-02T00:00:00Z" }
```

The signed file is `{ "format": "thyron.model-pack-file/1", "pack": {...}, "signature": {...} }`.
Who holds the `model_pack` key is the deployment's decision: THYRON's AI
governance, the customer's, or both (two packs, two trusted keys).
## Deletion certificates

`certificate sign --in FILE SIGNER --out FILE`;
`certificate verify --certificate FILE --trusted-keys FILE`.

After a customer's exit, the platform deletes its live data and issues a
deletion certificate (`thyron.deletion-certificate/1`: the tables with their
rule and row counts before and after, the stored objects with their state,
such as retained under object lock until a date, the legal holds, the key
step and who issued it) as canonical JSON with its SHA-256
(`GET /global/tenant-deletions/{id}/certificate`, NFR-PO-04). Save that answer
to a file and sign it at the ceremony with a key trusted for the purpose
`deletion`: the command refuses a certificate whose hash differs from the one
the platform recorded, or whose key step is missing. The signed file
(`thyron.deletion-certificate-file/1`) is given to the customer, who can check
it offline against THYRON's trusted keys. Signing is not an API: the key never
sits with the platform.

## Signed image attestations

`images sign --in FILE SIGNER --out FILE [--base DIR]`;
`images verify (--attestation FILE [--base DIR] [--release V] | --bundle DIR) --trusted-keys FILE`;
`bundle verify --dir DIR --trusted-keys FILE --require-signed-images`.

The release workflow ([`tools/supply-chain`](../../tools/supply-chain/README.md))
builds each container image reproducibly, writes its SBOM (SPDX JSON) and
build provenance (in-toto statement v1 with a SLSA provenance v1 predicate),
signs it with cosign and exports it, and assembles the unsigned image
attestation (`thyron.image-attestation/1`):

```json
{ "format": "thyron.image-attestation/1", "product": "THYRON", "release": "2.1.0",
  "created_at": "...", "source": { "repository": "...", "commit": "<40 hex>", "ref": "refs/tags/v2.1.0" },
  "builder": { "id": "<workflow URI>", "run_id": "..." },
  "admission_keys": [ { "kind": "cosign", "sha256": "<SHA-256 of the cosign public key PEM>" } ],
  "images": [ { "name": "core-api", "image": "registry.example.invalid/thyron/core-api", "digest": "sha256:...",
                "archive": { "path": "images/core-api.oci.tar", "sha256": "..." },
                "sbom": { "path": "sbom/core-api.spdx.json", "sha256": "...", "format": "spdx-json" },
                "provenance": { "path": "provenance/core-api.intoto.json", "sha256": "...", "predicate_type": "https://slsa.dev/provenance/v1" },
                "signature_archive": { "path": "signatures/core-api.sig.oci.tar", "sha256": "..." },
                "attestations_archive": { "path": "signatures/core-api.att.oci.tar", "sha256": "..." },
                "base_images": [ "node:22.12.0-bookworm-slim@sha256:..." ] } ] }
```

It is signed at the ceremony with a key trusted for the purpose `image`
(`images sign --base DIR` hashes the files first); the signed file
(`thyron.image-attestation-file/1`) goes into the bundle as
`thyron-images.json`, so the bundle signature covers it as well. Verification
checks, offline: the signature, key and purpose; every file's SHA-256; that
the provenance is an in-toto v1 statement with a SLSA v1 predicate whose
subject is the image digest; that the SBOM is SPDX or CycloneDX; that each OCI
archive's `index.json` names the digest; and, with `--bundle`, that the
attested images are exactly the bundle's image components with the same
references, digests and archives, for the bundle's version. `images verify`
prints `VALID`, `INVALID` (exit 1) or `UNSIGNED` (no `thyron-images.json`,
exit 1). `verify-site --bundle` reports the result as the technical finding
"signed images".

The cosign signatures (made in CI with a key in a key management service)
are what the cluster checks at admission
([`infra/k8s/components/image-signatures`](../../infra/k8s/components/image-signatures/README.md));
the Ed25519 attestation is what the installer and the site check, and it
vouches for the cosign public key through `admission_keys`.

## Where signing keys are held

Every signing command takes a SIGNER:

- `--pkcs11-module LIB --pkcs11-token LABEL --pkcs11-key-id HEX --pkcs11-pin-env VAR --public FILE`:
  signs inside a PKCS#11 hardware security module with OpenSC's `pkcs11-tool`
  (mechanism EDDSA). The PIN is read from the named variable, never passed as
  an argument.
- `--sign-command '["prog", "arg", ...]' --public FILE`: any HSM or key-service
  client that reads the data on standard input (or from the file named by an
  argument `{input}`) and writes the 64-byte signature or its base64 on
  standard output (or to `{output}`).
- `--key FILE`: a key file, for development and tests only. `--require-hardware`
  refuses it; use it on the production signing host.

Each signer checks every signature against its public key before it is used.
The tests sign inside SoftHSM where it is installed (CI installs it). The
production procedure is in [KEY-CEREMONY.md](KEY-CEREMONY.md).

## Sovereignty verification kit

`verify-site --site site.json [--bundle DIR --licence FILE --trusted-keys FILE --running-version V] [--at TS] [--json]`

Reports each of the four dimensions of specification 10 §6.1 from the
deployment registration and the facts observed on site; see
`examples/site-description.json` for the format (`thyron.site-description/1`).
Each finding says how it is known: `declared`, `observed` (measured on site
and reported to the kit), `verified` (checked by the kit itself) or `human`
(a person must confirm). Anything not observed is `review`, never `pass`.
Legal sovereignty cannot be proven by software: the kit records the
operator's declaration and counsel's review, and the legal dimension is at
best `recorded`.

Exit codes: 0 valid or pass, 1 invalid or fail, 2 usage error or malformed
input, 3 needs review.
