# THYRON signing keys: custody and ceremony

THYRON signs four kinds of document that customers verify offline: release
bundles (`release`), licence files (`licence`), cancellation lists
(`revocation`) and deletion certificates after a customer's exit
(`deletion`). Whoever holds a signing key can make software or licences that
every THYRON site trusts, so production keys are held in a hardware security
module (HSM) or a cloud key service, never in a file, and are used only at a
recorded ceremony (ADR-0035).

## 1. Keys

| Key | Purposes | Held in | Validity |
|---|---|---|---|
| Release key | `release` | HSM, signing host A | 2 years, then rotated |
| Licence key | `licence`, `revocation` | HSM, signing host A | 2 years, then rotated |
| Model pack key (M14) | `model_pack` | HSM of whoever approves models for the site (THYRON AI governance or the customer) | 2 years, then rotated |
| Deletion key | `deletion` | HSM, signing host A | 2 years, then rotated |
| Standby keys (one per purpose) | as above | a second HSM, held apart | trusted from issue; used when a primary key is retired or compromised |

- Keys are generated inside the HSM as Ed25519 keys and marked non-exportable.
  Only the public key leaves it.
- Each purpose has its own key, so a compromised licence key cannot sign
  software, and the other way round.
- Customers receive the trusted-keys file (primary and standby public keys)
  through a controlled channel at installation, separately from any bundle,
  and confirm its key ids with THYRON by a second channel.

## 2. People

- Two named, cleared THYRON officers must both be present for every use of a
  key: one holds the HSM's operator credential (the PIN, kept in a sealed
  envelope or split between the two), the other checks and records.
- No one signs alone, and no one signs a document they prepared.

## 3. Generating a key

1. Initialise the token on the offline signing host (vendor procedure; for
   tests, `softhsm2-util --init-token`).
2. Generate the key on the token:
   `pkcs11-tool --module LIB --token-label LABEL --login --pin env:THYRON_HSM_PIN --keypairgen --key-type EC:edwards25519 --id ID --label PURPOSE`
3. Export the public key only:
   `pkcs11-tool --module LIB --token-label LABEL --read-object --type pubkey --id ID --output-file PURPOSE.pub.pem`
4. Add it to the trusted-keys file:
   `thyron-release trust --keys trusted-keys.json --public PURPOSE.pub.pem --purposes PURPOSE --valid-from TS`
5. Record the key id, token serial, people present and time in the ceremony log.

## 4. Signing

The document to sign is prepared beforehand (a bundle directory built by CI,
a licence from the contract record, a cancellation list from
`database/scripts/revocation-draft.sql`) and reviewed by the second officer.

```bash
export THYRON_HSM_PIN=...   # entered by the credential holder, never written down on the host
thyron-release licence issue --in licence.json --out licence.signed.json \
  --pkcs11-module LIB --pkcs11-token LABEL --pkcs11-key-id ID --pkcs11-pin-env THYRON_HSM_PIN \
  --public licence.pub.pem --require-hardware
```

- `--require-hardware` refuses a key file, so a production signature cannot
  be made with one by mistake.
- The tool checks each signature against the public key before writing it.
- Verify the output on a second machine with the customer's trusted-keys file
  before it is released (`licence verify`, `bundle verify`, `revocations verify`).
- Every signature is entered in the ceremony log: document hash, key id,
  people present, time.

A cloud key service or another HSM client can be used through
`--sign-command '["client", "...", "{input}", "{output}"]' --public FILE`, as long as
it signs with Ed25519 and the key is non-exportable.

## 5. Rotation

1. Generate the new key (section 3) and add it to the trusted-keys file with a
   `valid_from` in the future; ship that file with the next release.
2. When customers have it, retire the old key:
   `thyron-release retire --keys trusted-keys.json --key-id OLD`. Signatures made
   before the retirement still verify, so older releases and licences keep working.

## 6. Compromise

1. Revoke the key at once: `thyron-release revoke --keys trusted-keys.json --key-id ID`.
   Every signature by it is refused, whatever its date, because a stolen key can
   backdate `signed_at`.
2. Sign with the standby key, and re-issue current licences, the current
   cancellation list and the latest release.
3. Deliver the new trusted-keys file to every customer through the controlled
   channel, and declare an incident (SEV1).

## 7. What is not yet in place

- The choice of HSM product or cloud key service, and the signing hosts.
- A signed endorsement of a new key by the old one, so that a trusted-keys file
  can be updated without the controlled channel.
- Image signing and provenance for the container images listed in a bundle.
