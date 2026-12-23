# THYRON signing keys: custody and ceremony

THYRON signs these kinds of document that customers verify offline: release
bundles (`release`), licence files (`licence`), cancellation lists
(`revocation`), deletion certificates after a customer's exit (`deletion`)
and, from M15, image attestations binding each container image digest to its
SBOM and build provenance (`image`); model packs (`model_pack`) are signed by
whoever approves models for the site. Whoever holds a signing key can make
software or licences that every THYRON site trusts, so production keys are
held in a hardware security module (HSM) or a cloud key service, never in a
file, and are used only at a recorded ceremony (ADR-0035).

**Custodian: Wankong Inc.** The owner decided that Wankong Inc holds
THYRON's release-signing keys (D-37, which corrects D-32). Wankong Inc's
named people hold the HSM credentials, at least two of them for every key
(the two-person rule, section 2); who they are is still to be given by the
owner, and the custody terms between THYRON and Wankong Inc are in
section 2.1.

The procedure stays **product-neutral**: it names no HSM product and no
cloud key service, which remain open owner decisions (the YubiHSM 2 was
recommended earlier; section 3 sets out what to confirm about it). Every
command below works with any HSM that offers a PKCS#11 library with Ed25519,
and has been run against SoftHSM (section 9).

## 1. Keys

| Key | Purposes | Held in | Custodian | Validity |
|---|---|---|---|---|
| Release key | `release` | Primary HSM, signing host A | Wankong Inc (D-37) | 2 years, then rotated |
| Licence key | `licence`, `revocation` | Primary HSM, signing host A | Wankong Inc (D-37; to be confirmed, section 10) | 2 years, then rotated |
| Deletion key | `deletion` | Primary HSM, signing host A | Wankong Inc (D-37; to be confirmed, section 10) | 2 years, then rotated |
| Image attestation key (M15) | `image` | Primary HSM | Wankong Inc (D-37) | 2 years, then rotated |
| Model pack key (M14) | `model_pack` | HSM of whoever approves models for the site (THYRON AI governance, the customer, or both: two packs, two trusted keys) | the approving party | 2 years, then rotated |
| Cosign image-signing key (M15; not an Ed25519 THYRON key) | cosign signatures and attestations on the images, checked by the cluster at admission | A key management service reachable from the release workflow (`THYRON_COSIGN_KEY_REF`, a cosign KMS URI); **which service is an open owner decision** | Wankong Inc administers the key; CI may only use it to sign | Rotated with the image attestation key |
| Standby keys (one per purpose) | as above | the standby HSM, held apart from the primary | Wankong Inc, other named people than the primary's | trusted from issue; used when a primary key is retired or compromised |

- Keys are generated inside the HSM as Ed25519 keys (PKCS#11 key type
  `CKK_EC_EDWARDS`, curve edwards25519, mechanism `CKM_EDDSA`), sensitive and
  never extractable. Only the public key leaves it.
- Each key has its own purposes, and a trusted-keys file trusts it for those
  only: a licence key cannot sign software, nor an image key a licence. The
  licence key also signs cancellation lists, because both are decisions about
  a licence taken by the same people; if the owner prefers, give `revocation`
  its own key (the tools need no change).
- Customers receive the trusted-keys file (primary and standby public keys)
  through a controlled channel at installation, separately from any bundle,
  and confirm its key ids with THYRON by a second channel.

**Image keys.** The cosign key differs from the THYRON keys: CI uses it,
without ever reading it, to sign each image as it is built, so that the
cluster's admission policy can check signatures and attestations in the
registry. The Ed25519 `image` attestation is signed offline at the ceremony
and lists the SHA-256 of the cosign public key (`admission_keys`), so a site
checks the cosign key it was given against a document signed with THYRON's
offline key. Until Wankong Inc's key holders are named and the owner
chooses the HSM and the service that holds the cosign key, no production
image is signed.

## 2. People

Roles at every ceremony:

| Role | Does | Count |
|---|---|---|
| Ceremony administrator | Runs the script, types the commands, reads every output aloud | 1 |
| Credential holders | Named people of Wankong Inc. Each holds one part of the HSM's user credential (a PIN split between them, or one smart card each for an M-of-N quorum with M at least 2) and enters it; never the whole credential alone | at least 2 |
| Witness | Checks each step against this script, records the ceremony log, does not touch the keyboard | 1, independent of the document's preparer; THYRON's or an auditor, not one of the credential holders |

- **Two-person rule.** No key is generated, used, backed up or retired unless
  at least two credential holders are present and each enters their own part;
  no one holds, learns or writes down another holder's part. A ceremony with
  fewer than two holders present does not start.
- No one signs alone, and no one signs a document they prepared.
- **Who the key holders are:** named people of Wankong Inc, to be given by
  the owner (at least two for the primary credentials, two others for the
  standby credentials, and a deputy for each). Criteria:
  - named people with a deputy each, so that a ceremony never depends on one
    person's availability;
  - employed by Wankong Inc, the custodian (or, for `model_pack`, by the
    party that approves models), with background checks appropriate to the
    most sensitive customer the keys serve, and each bound by a signed
    custody agreement (section 2.1);
  - separation: the people who build a release (engineering, CI owners) are
    not the only holders of the `release` and `image` keys; at least one
    holder of each is outside the engineering line, so that no one pair can
    both build software and vouch for it;
  - standby credentials held by different people, in a different place, from
    the primary ones;
  - holders leave the role through a recorded hand-over (credential change at
    a ceremony), never by passing a credential on.

The custody register, kept by the witness with the ceremony records (names
only; never a credential):

| Role | Credential | Name | Deputy |
|---|---|---|---|
| Primary holder 1 | primary HSM, part 1 | to be given by the owner (Wankong Inc) | to be given |
| Primary holder 2 | primary HSM, part 2 | to be given by the owner (Wankong Inc) | to be given |
| Standby holder 1 | standby HSM, part 1 | to be given by the owner (Wankong Inc), not a primary holder | to be given |
| Standby holder 2 | standby HSM, part 2 | to be given by the owner (Wankong Inc), not a primary holder | to be given |
| Security officer | HSM administration (section 3, criterion 5), split the same way | to be given | to be given |
| Cosign key administrator | the key service's administration (no signing) | to be given (Wankong Inc) | to be given |

### 2.1 Custody by Wankong Inc

Wankong Inc keeps the keys; THYRON decides what is signed. The custody
agreement between them (a legal document, not in this repository) covers at
least:

- **What Wankong Inc signs:** only a document THYRON has prepared and its
  release manager has asked for in writing (a release tag and its workflow
  run, a licence from the contract record, a cancellation list, a deletion
  certificate, an image attestation), checked by the witness against
  section 5 before signing. Wankong Inc never signs a document it prepared.
- **Availability:** a ceremony within an agreed time of a request, and an
  emergency ceremony (compromise, section 7) within a shorter one.
- **Where:** the HSMs, the offline signing host and the credentials stay in
  secure areas Wankong Inc controls (ISO/IEC 27001 A.7), primary and standby
  in different places.
- **Records:** the ceremony log, the HSM audit log exports and the custody
  register are copied to THYRON after each ceremony.
- **Incidents:** Wankong Inc tells THYRON at once of a lost token, a broken
  seal, a holder leaving, or any suspected compromise; THYRON then follows
  section 7.
- **End of custody:** keys never leave the HSMs. The devices are handed to the
  new custodian at a ceremony with both parties' holders present, and the
  credentials changed; or new keys are generated by the new custodian and the
  old ones retired (section 6) and the devices zeroised.

## 3. Choosing the HSM (owner decision)

The HSM product is the owner's choice. Any product is acceptable that meets
the **required** criteria; the **compared** criteria rank the candidates.
Wankong Inc operates it, so its holders and security officer take part in
the choice.

Required:

1. A PKCS#11 library (v2.40 or v3.x) for the signing host's operating system
   that supports Ed25519 key generation and signing (`CKK_EC_EDWARDS`,
   `CKM_EC_EDWARDS_KEY_PAIR_GEN`, `CKM_EDDSA`), usable with OpenSC
   `pkcs11-tool`, which `thyron-release --pkcs11-module` drives. A vendor
   client that signs Ed25519 can be used instead through `--sign-command`.
2. Keys generated on the device, with `CKA_SENSITIVE` true and
   `CKA_EXTRACTABLE` false, and these attributes reported (`--list-objects`
   shows `sensitive, always sensitive, never extractable, local`).
3. Certified: FIPS 140-3 level 3 or higher, or Common Criteria to a
   recognised HSM protection profile (for example EN 419221-5); where a
   customer's national scheme requires a particular certification, that
   scheme decides for the keys that serve that customer.
4. Works fully offline: no licence check, cloud service or network
   connection needed to generate, sign or back up, so the signing host can be
   air-gapped.
5. Multi-person control: a quorum (M of N) or a split credential for key use
   and for administration, and a separate security-officer role.
6. Backup to a second device of the same product under a wrapping key the
   device never reveals, needing the quorum; so a standby HSM can hold copies
   or its own standby keys.
7. A tamper-evident audit log of every key use and administration, exportable
   for the ceremony record.
8. Available and supportable in every country where THYRON's keys are used,
   within export-control rules, with a vendor support term covering at least
   two key rotations (four years).

Compared:

- key attestation (the device can prove a key was generated on it and is
  non-exportable);
- tamper response (zeroisation) and tamper-evident shipping;
- form factor for an offline host (USB token or PCIe card) and price for two
  devices (primary and standby) plus spares;
- how a customer that holds its own `model_pack` key can use the same
  procedure (common products, or a PKCS#11 library it already runs);
- for the cosign key, a key management service cosign supports by KMS URI,
  reachable from the release workflow through workload identity federation
  (no long-lived credential in the repository's secrets), with ECDSA P-256
  keys that cannot be exported, and audit of every signing. It can be the
  same product family as the HSM or a cloud service; that is part of the
  same decision.

Record the decision, the candidates and how each criterion was assessed in
the decisions log; the ceremony does not start before it.

**The YubiHSM 2 (recommended earlier).** A small USB device that suits an
offline signing host and is affordable for a primary, a standby and spares.
Before it is chosen, confirm against the required criteria, on the device:

- criterion 1: that its PKCS#11 module generates and signs Ed25519 keys
  through `pkcs11-tool` as section 4 runs it (`--key-type EC:edwards25519`,
  `CKM_EDDSA`); otherwise use its own client through `--sign-command`;
- criterion 2: how its keys report `CKA_EXTRACTABLE`. A key created with
  the capability to be exported under wrap (for backup to a second device)
  may be reported as extractable, which section 4 step 4 refuses; in that
  case give the standby HSM its own standby keys (section 4 step 8) instead
  of backing up by wrap;
- criterion 3: the certification of the exact model and firmware. The FIPS
  model's validation was to FIPS 140-2, and FIPS 140-2 validations move to
  NIST's historical list in September 2026; check the current certificate.
  If it does not meet criterion 3, either the owner approves the difference
  in writing (recorded here and in the decisions log) or another product is
  chosen;
- criteria 5 and 7: how its authentication keys and audit log give the
  split credential, the security-officer role and the exportable log.

## 4. Generating the production keys (ceremony script)

Before the ceremony: the HSM devices delivered in tamper-evident packaging
(bag numbers recorded on delivery); the signing host built from known media,
with no network interface enabled; this script and a blank ceremony log
printed; `thyron-release` from the verification kit, its SHA-256 recorded.
`LIB` is the HSM's PKCS#11 library, `LABEL` the token label, `ID` a hex key
id chosen for the key, `PURPOSE` the key's purpose.

1. **Open.** The witness records date, time (UTC), place, people present and
   the HSM serial numbers and bag numbers; the bags are checked intact and
   opened.
2. **Initialise** the primary HSM's token by the vendor's procedure (for
   SoftHSM, `softhsm2-util --init-token`), setting the security-officer and
   user credentials, each entered by its holders in parts. No credential is
   typed on the command line: `pkcs11-tool` reads the PIN from an environment
   variable (`--pin env:THYRON_HSM_PIN`) that the holders fill in by
   `read -rs THYRON_HSM_PIN; export THYRON_HSM_PIN`.
3. **Generate** each key on the token:
   `pkcs11-tool --module LIB --token-label LABEL --login --pin env:THYRON_HSM_PIN --keypairgen --key-type EC:edwards25519 --id ID --label PURPOSE --sensitive --usage-sign`
4. **Check** that it cannot leave the device:
   `pkcs11-tool --module LIB --token-label LABEL --login --pin env:THYRON_HSM_PIN --list-objects --type privkey`
   must show `Access: sensitive, always sensitive, never extractable, local`
   for every key. Stop the ceremony if not.
5. **Export the public key only:**
   `pkcs11-tool --module LIB --token-label LABEL --read-object --type pubkey --id ID --output-file PURPOSE.pub.pem`
6. **Test-sign** with the key: sign a test document and verify it (for
   example `thyron-release licence issue` of a test licence with
   `--pkcs11-module LIB --pkcs11-token LABEL --pkcs11-key-id ID --pkcs11-pin-env THYRON_HSM_PIN --public PURPOSE.pub.pem --require-hardware`,
   then `licence verify`); the tool itself refuses any signature its public
   key does not verify.
7. **Trust** it: `thyron-release trust --keys trusted-keys.json --public PURPOSE.pub.pem --purposes PURPOSE --valid-from TS`.
   Read the key id (`ed25519:` and 32 hex) aloud; the witness writes it in the
   log.
8. **Standby.** Repeat steps 2 to 7 on the standby HSM for the standby keys
   (or back up by the vendor's quorum procedure, as section 3 requires), with
   the standby credential holders.
9. **Close.** Log out (`unset THYRON_HSM_PIN`), seal each HSM and each
   credential part in a new tamper-evident bag, record the bag numbers, and
   store primary and standby apart. Copy the public keys, the trusted-keys
   file and the HSM audit log export to write-once media.
10. **Sign the log.** Everyone present signs the ceremony log; the witness
    keeps it with the security records (7 years at least).

## 5. Signing

The document to sign is prepared beforehand (a bundle directory built by CI,
a licence from the contract record, a cancellation list from
`database/scripts/revocation-draft.sql`, the unsigned image attestation from
the `release-images-<release>` artifact of the release workflow, a deletion
certificate from `GET /global/tenant-deletions/{id}/certificate`) and reviewed
by the witness. Each signing command takes the same SIGNER options:

```bash
read -rs THYRON_HSM_PIN; export THYRON_HSM_PIN   # entered by the credential holders, never written down on the host
SIGNER="--pkcs11-module LIB --pkcs11-token LABEL --pkcs11-key-id ID --pkcs11-pin-env THYRON_HSM_PIN --public PURPOSE.pub.pem --require-hardware"
```

For images, sign the attestation before building the bundle, so the bundle
signature covers it:

```bash
thyron-release images sign --in release-images/thyron-images.unsigned.json --base bundle --out bundle/thyron-images.json $SIGNER   # image key
thyron-release revocations issue --in list.json --out bundle/thyron-revocations.json $SIGNER                                  # licence key
thyron-release bundle build --dir bundle --version V --components release-images/components.json $SIGNER                      # release key
thyron-release licence issue --in licence.json --out licence.signed.json $SIGNER                                              # licence key
thyron-release certificate sign --in certificate.json --out certificate.signed.json $SIGNER                                   # deletion key
thyron-release model-pack sign --in pack.json --weights DIR --out pack.signed.json $SIGNER                                    # model pack key
```

Before signing images, the witness checks the workflow run: the
reproducibility step passed, the commit is the release tag's, and the cosign
public key's SHA-256 in `admission_keys` is the expected one.

- `--require-hardware` refuses a key file, so a production signature cannot
  be made with one by mistake.
- The tool checks each signature against the public key before writing it,
  and a wrong PIN or key id signs nothing.
- Verify the output on a second machine with the customer's trusted-keys file
  before it is released (`bundle verify --require-signed-images`,
  `images verify --bundle`, `licence verify`, `revocations verify`,
  `certificate verify`, `model-pack verify`), and run the sovereign
  installer with `--dry-run` on the bundle.
- Every signature is entered in the ceremony log: document hash, key id,
  people present, time.

A cloud key service or another HSM client can be used through
`--sign-command '["client", "...", "{input}", "{output}"]' --public FILE`, as long as
it signs with Ed25519 and the key is non-exportable.

## 6. Rotation

1. Generate the new key (section 4) and add it to the trusted-keys file with a
   `valid_from` in the future; ship that file with the next release.
2. When customers have it, retire the old key:
   `thyron-release retire --keys trusted-keys.json --key-id OLD`. Signatures made
   before the retirement still verify, so older releases and licences keep working.

## 7. Compromise

1. Revoke the key at once: `thyron-release revoke --keys trusted-keys.json --key-id ID`.
   Every signature by it is refused, whatever its date, because a stolen key can
   backdate `signed_at`.
2. Sign with the standby key, and re-issue current licences, the current
   cancellation list and the latest release.
3. Deliver the new trusted-keys file to every customer through the controlled
   channel, and declare an incident (SEV1).

## 8. The release workflow's part

The release workflow (`.github/workflows/release-images.yml`) never holds a
THYRON Ed25519 key. It needs, set by the owner once the decisions above are
made (nothing has a default):

| Setting | What |
|---|---|
| `vars.THYRON_RELEASE_REGISTRY` | the release registry and path |
| `secrets.THYRON_COSIGN_KEY_REF` | the cosign KMS URI of the cosign key (a reference, not a key) |
| the key service's own credentials | preferably workload identity federation from the workflow, so no long-lived secret is stored |
| `vars.THYRON_COSIGN_PUBLIC_KEY` | the cosign public key, as delivered to sites |
| `secrets.THYRON_RELEASE_REGISTRY_USER`, `secrets.THYRON_RELEASE_REGISTRY_TOKEN` | registry credentials |

Wankong Inc administers the cosign key in the key service; the workflow's
identity may only sign with it, never export, rotate or delete it.

## 9. What has been rehearsed and tested

- Every purpose (`release`, `licence`, `revocation`, `model_pack`,
  `deletion`, `image`) signs inside a PKCS#11 token (SoftHSM 2.6) through the
  CLI with `--require-hardware`, one non-extractable key per purpose, and
  verifies offline against a trusted-keys file that trusts each key for its
  own purpose only; a document signed with another purpose's key is refused;
  a wrong PIN or key id signs nothing and the PIN is never printed
  ([`test/hsm-purposes.test.ts`](test/hsm-purposes.test.ts); CI installs
  SoftHSM and OpenSC).
- A local end-to-end rehearsal of a release (images built twice, SBOM,
  provenance, cosign with a test key, export, ceremony in SoftHSM, offline
  bundle verification, installer dry run):
  [`tools/supply-chain/rehearse-release.sh`](../../tools/supply-chain/rehearse-release.sh)
  and its [report](../../tools/supply-chain/DRY-RUN.md).

## 10. What is not yet in place

- The choice of HSM product and cosign key service (section 3), and the
  signing hosts.
- The named key holders within Wankong Inc and their deputies (section 2),
  and the signed custody agreement (section 2.1).
- Confirmation that D-37's "release-signing keys" include the licence,
  cancellation-list and deletion keys (this document assumes Wankong Inc
  holds every THYRON key; if not, the owner names their custodian). The
  `model_pack` keys stay with whoever approves models.
- The production key ceremony itself; no production key exists yet.
- A signed endorsement of a new key by the old one, so that a trusted-keys file
  can be updated without the controlled channel.
- Rotation of the cosign key needs every site's admission policy updated with
  the new public key; the procedure is the same as for a trusted-keys file
  (controlled channel), and is not yet exercised.
