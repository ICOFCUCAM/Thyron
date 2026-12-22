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
| `trust --keys FILE --public FILE --purposes release,licence [--valid-from TS] [--valid-until TS]` | Adds a public key to a trusted-keys file. |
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
- Verification returns `{ valid, reasons }` and never throws on bad input.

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
