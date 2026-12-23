#!/usr/bin/env bash
# Local end-to-end rehearsal of a signed release (M16), with test keys only.
#
# Runs, on one machine, what .github/workflows/release-images.yml does for each
# release image and what the signing ceremony and a sovereign site then do
# (packages/release-tools/KEY-CEREMONY.md, tools/sovereign-install):
#
#   1. base images pinned by digest (K18);
#   2. reproducible build pushed to a local registry, rebuilt without cache,
#      same digest required;
#   3. SPDX SBOM (syft) and SLSA v1 provenance (supply_chain.py provenance);
#   4. cosign signature and SBOM / provenance attestations with a TEST cosign
#      key, no transparency log, verified offline with the public key;
#   5. image, signature and attestations exported as OCI archives (skopeo);
#   6. the unsigned THYRON image attestation and the bundle components;
#   7. ceremony: image attestation, cancellation list, licence and model pack
#      signed (inside SoftHSM with --hsm softhsm, else with key files), the
#      release bundle assembled and signed;
#   8. offline checks: bundle verify --require-signed-images, images verify
#      --bundle, and the sovereign installer in --dry-run mode.
#
# Nothing here is a production key, registry or site: every key is made at run
# time in WORK/keys and the site is the installer's example description.
#
# Usage:
#   tools/supply-chain/rehearse-release.sh --work DIR --registry HOST:PORT/PATH
#       [--release V] [--images core-api,migrate,hybrid-link,web] [--hsm softhsm|none]
#       [--thyron-release '["node","/path/to/cli.js"]']
#       [--dockerfile-filter PROG] [--build-flag FLAG]...
#
#   --registry          a registry the rehearsal may push to (e.g. a local
#                       `registry:2` on localhost:5000); plain HTTP is allowed
#                       for localhost only
#   --dockerfile-filter PROG IN OUT writes the Dockerfile that is actually built
#                       (for a build host that needs, say, a proxy CA in the
#                       build stage); with it, digests are NOT those a clean
#                       release build gives, and the report says so
#   --build-flag        extra flag for every `docker buildx build` (repeatable),
#                       e.g. --build-flag=--network=host
#
# Needs: git, docker with buildx, syft, cosign, skopeo, node and npm (with the
# workspace installed), python3 with PyYAML; for --hsm softhsm also
# softhsm2-util and pkcs11-tool (OpenSC). Exit 0 when every step passed.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
WORK="" REGISTRY="" RELEASE="0.16.0-rehearsal.1" IMAGES="core-api,migrate,hybrid-link,web" HSM="none" FILTER="" TR=""
BUILD_FLAGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --work) WORK="$2"; shift 2 ;;
    --registry) REGISTRY="$2"; shift 2 ;;
    --release) RELEASE="$2"; shift 2 ;;
    --images) IMAGES="$2"; shift 2 ;;
    --hsm) HSM="$2"; shift 2 ;;
    --thyron-release) TR="$2"; shift 2 ;;
    --dockerfile-filter) FILTER="$2"; shift 2 ;;
    --build-flag) BUILD_FLAGS+=("$2"); shift 2 ;;
    --build-flag=*) BUILD_FLAGS+=("${1#--build-flag=}"); shift ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
[ -n "$WORK" ] && [ -n "$REGISTRY" ] || { sed -n '2,45p' "$0" >&2; exit 2; }
printf '%s' "$REGISTRY" | grep -Eq '^[a-z0-9.-]+(:[0-9]{1,5})?(/[a-z0-9._-]+)+$' || { echo "bad --registry $REGISTRY" >&2; exit 2; }
printf '%s' "$RELEASE" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z][0-9A-Za-z.-]*)?$' || { echo "bad --release $RELEASE" >&2; exit 2; }
case "$HSM" in none|softhsm) ;; *) echo "--hsm must be softhsm or none" >&2; exit 2 ;; esac
for t in git docker syft cosign skopeo node npm python3; do command -v "$t" >/dev/null || { echo "missing tool: $t" >&2; exit 2; }; done
mkdir -p "$WORK"; WORK="$(cd "$WORK" && pwd)"
[ -z "$(ls -A "$WORK")" ] || { echo "--work must be an empty directory" >&2; exit 2; }

PLATFORM=linux/amd64
export SYFT_CHECK_FOR_APP_UPDATE=false
MANIFEST_PREFIX=registry.example.invalid/thyron
HOST="${REGISTRY%%/*}"
INSECURE=()
case "$HOST" in localhost:*|127.0.0.1:*|localhost|127.0.0.1) INSECURE=(--allow-insecure-registry --allow-http-registry); export SYFT_REGISTRY_INSECURE_USE_HTTP=true ;; esac
SKOPEO_TLS=(); [ ${#INSECURE[@]} -gt 0 ] && SKOPEO_TLS=(--src-tls-verify=false)
OUT="$WORK/release-images"; LOG="$WORK/steps.log"; KEYS="$WORK/keys"
mkdir -p "$OUT"/{sbom,provenance,digests,images,signatures} "$KEYS"; chmod 0700 "$KEYS"
step() { printf '%s %s\n' "$(date -u +%H:%M:%SZ)" "$*" | tee -a "$LOG"; }
pass() { step "PASS $*"; }

cd "$REPO"
COMMIT="$(git rev-parse HEAD)"
EPOCH="$(git log -1 --format=%ct HEAD)"
DIRTY="$(git status --porcelain | wc -l | tr -d ' ')"
step "rehearsal release=$RELEASE commit=$COMMIT epoch=$EPOCH dirty_paths=$DIRTY registry=$REGISTRY hsm=$HSM filter=${FILTER:-none}"

# The verifier, built from the working tree (on a site it comes from the verification kit, never from the bundle).
if [ -z "$TR" ]; then
  npm run -s build -w @thyron/release-tools >/dev/null
  cp -r packages/release-tools/dist "$WORK/release-tools"
  TR="[\"node\",\"$WORK/release-tools/cli.js\"]"
fi
mapfile -t TRA < <(python3 -I -c 'import json,sys; [print(a) for a in json.loads(sys.argv[1])]' "$TR")
thyron_release() { "${TRA[@]}" "$@"; }

# Test keys, made now. The cosign key is a password-protected key file (in production: a KMS URI).
COSIGN_PASSWORD="$(od -An -tx1 -N16 /dev/urandom | tr -d ' \n')"; export COSIGN_PASSWORD
(cd "$KEYS" && cosign generate-key-pair --output-key-prefix cosign >/dev/null 2>&1)
pass "test cosign key pair generated (password-protected, $KEYS/cosign.key)"

declare -A SIGNER
PURPOSES=(release licence revocation model_pack image)
if [ "$HSM" = softhsm ]; then
  LIB="$(ls /usr/lib/softhsm/libsofthsm2.so /usr/lib/x86_64-linux-gnu/softhsm/libsofthsm2.so 2>/dev/null | head -1)"
  [ -n "$LIB" ] || { echo "SoftHSM library not found" >&2; exit 2; }
  mkdir -p "$KEYS/tokens"
  printf 'directories.tokendir = %s\nobjectstore.backend = file\n' "$KEYS/tokens" > "$KEYS/softhsm2.conf"
  export SOFTHSM2_CONF="$KEYS/softhsm2.conf"
  THYRON_REHEARSAL_PIN="$(od -An -tu4 -N4 /dev/urandom | tr -d ' ')"; export THYRON_REHEARSAL_PIN
  softhsm2-util --init-token --free --label thyron-rehearsal --pin "$THYRON_REHEARSAL_PIN" --so-pin "$(od -An -tu4 -N4 /dev/urandom | tr -d ' ')" >/dev/null
  i=0
  for p in "${PURPOSES[@]}"; do
    i=$((i + 1)); id="d$i"
    pkcs11-tool --module "$LIB" --token-label thyron-rehearsal --login --pin env:THYRON_REHEARSAL_PIN --keypairgen --key-type EC:edwards25519 \
      --id "$id" --label "$p" --sensitive --usage-sign >/dev/null 2>&1
    pkcs11-tool --module "$LIB" --token-label thyron-rehearsal --read-object --type pubkey --id "$id" --output-file "$KEYS/$p.pub.pem" >/dev/null 2>&1
    SIGNER[$p]="--pkcs11-module $LIB --pkcs11-token thyron-rehearsal --pkcs11-key-id $id --pkcs11-pin-env THYRON_REHEARSAL_PIN --public $KEYS/$p.pub.pem --require-hardware"
  done
  pass "SoftHSM token with one non-extractable Ed25519 key per purpose (${PURPOSES[*]})"
else
  for p in "${PURPOSES[@]}"; do
    thyron_release keygen --private "$KEYS/$p.key" --public "$KEYS/$p.pub.pem" >/dev/null
    SIGNER[$p]="--key $KEYS/$p.key"
  done
  pass "test key files, one per purpose (${PURPOSES[*]})"
fi
for p in "${PURPOSES[@]}"; do
  thyron_release trust --keys "$WORK/trusted-keys.json" --public "$KEYS/$p.pub.pem" --purposes "$p" --valid-from 2020-01-01T00:00:00Z >/dev/null
done
pass "trusted-keys file: each key trusted for its own purpose only"

declare -A DOCKERFILES=([core-api]=services/core-api/Dockerfile [migrate]=infra/docker/migrate.Dockerfile [hybrid-link]=services/hybrid-link/Dockerfile [web]=infra/web/Dockerfile)
declare -A APPS=([web]=client-portal)
IFS=, read -r -a NAMES <<< "$IMAGES"
for NAME in "${NAMES[@]}"; do
  DOCKERFILE="${DOCKERFILES[$NAME]:-}"; [ -n "$DOCKERFILE" ] || { echo "unknown image $NAME" >&2; exit 2; }
  APP="${APPS[$NAME]:-}"
  python3 -I tools/supply-chain/supply_chain.py bases "$DOCKERFILE" > "$WORK/$NAME.bases.json"
  pass "$NAME: base images pinned by digest (K18)"
  if [ -n "$APP" ]; then
    npm run -s build -w "@thyron/$APP" > "$WORK/$NAME.app-build.log" 2>&1
    pass "$NAME: web application @thyron/$APP built"
  fi
  BUILT="$DOCKERFILE"
  if [ -n "$FILTER" ]; then
    BUILT="$WORK/$NAME.Dockerfile"; "$FILTER" "$DOCKERFILE" "$BUILT"
    [ -f "$DOCKERFILE.dockerignore" ] && cp "$DOCKERFILE.dockerignore" "$BUILT.dockerignore"
    if ! cmp -s "$DOCKERFILE" "$BUILT"; then step "NOTE $NAME: built from a filtered Dockerfile ($FILTER); its digest differs from a clean release build"; fi
  fi
  args=(--platform "$PLATFORM" -f "$BUILT" --provenance=false --sbom=false --build-arg "SOURCE_DATE_EPOCH=$EPOCH" "${BUILD_FLAGS[@]}")
  [ -n "$APP" ] && args+=(--build-arg "APP_DIST=apps/$APP/dist")
  STARTED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  docker buildx build "${args[@]}" --no-cache --metadata-file "$WORK/$NAME.release.json" \
    --output "type=image,name=$REGISTRY/$NAME:$RELEASE,push=true,rewrite-timestamp=true" . > "$WORK/$NAME.build.log" 2>&1
  DIGEST="$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["containerimage.digest"])' "$WORK/$NAME.release.json")"
  FINISHED="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  pass "$NAME: built and pushed $REGISTRY/$NAME@$DIGEST"
  docker buildx build "${args[@]}" --no-cache --metadata-file "$WORK/$NAME.rebuild.json" \
    --output "type=oci,dest=$WORK/$NAME.rebuild.oci.tar,rewrite-timestamp=true" . > "$WORK/$NAME.rebuild.log" 2>&1
  python3 -I tools/supply-chain/supply_chain.py same-digest "$WORK/$NAME.release.json" "$WORK/$NAME.rebuild.json" | tee -a "$LOG"
  rm -f "$WORK/$NAME.rebuild.oci.tar"
  pass "$NAME: rebuilt without cache, same digest (reproducible)"

  syft scan "registry:$REGISTRY/$NAME@$DIGEST" -q -o "spdx-json=$OUT/sbom/$NAME.spdx.json"
  pass "$NAME: SPDX SBOM ($(python3 -I -c 'import json,sys; print(len(json.load(open(sys.argv[1])).get("packages",[])))' "$OUT/sbom/$NAME.spdx.json") packages)"
  build_args=(); [ -n "$APP" ] && build_args+=(--build-arg "APP_DIST=apps/$APP/dist")
  python3 -I tools/supply-chain/supply_chain.py provenance --name "$NAME" --image "$MANIFEST_PREFIX/$NAME" --digest "$DIGEST" \
    --dockerfile "$DOCKERFILE" --repository "file://$REPO" --commit "$COMMIT" --ref "refs/tags/v$RELEASE" \
    --builder-id "urn:thyron:local-rehearsal:tools/supply-chain/rehearse-release.sh" --invocation-id "urn:thyron:local-rehearsal:$(date -u +%s)" \
    --source-date-epoch "$EPOCH" --started-at "$STARTED" --finished-at "$FINISHED" --platform "$PLATFORM" \
    "${build_args[@]}" --out "$OUT/provenance/$NAME.intoto.json" --predicate-out "$WORK/$NAME.predicate.json"
  printf '{"name":"%s","image":"%s","digest":"%s","dockerfile":"%s"}\n' "$NAME" "$MANIFEST_PREFIX/$NAME" "$DIGEST" "$DOCKERFILE" > "$OUT/digests/$NAME.json"
  pass "$NAME: SLSA v1 provenance"

  ref="$REGISTRY/$NAME@$DIGEST"
  cosign sign --yes --tlog-upload=false "${INSECURE[@]}" --key "$KEYS/cosign.key" "$ref" >/dev/null 2>&1
  cosign attest --yes --tlog-upload=false "${INSECURE[@]}" --key "$KEYS/cosign.key" --type slsaprovenance1 --predicate "$WORK/$NAME.predicate.json" "$ref" >/dev/null 2>&1
  cosign attest --yes --tlog-upload=false "${INSECURE[@]}" --key "$KEYS/cosign.key" --type spdxjson --predicate "$OUT/sbom/$NAME.spdx.json" "$ref" >/dev/null 2>&1
  cosign verify --key "$KEYS/cosign.pub" --insecure-ignore-tlog=true "${INSECURE[@]}" "$ref" >/dev/null 2>&1
  cosign verify-attestation --key "$KEYS/cosign.pub" --insecure-ignore-tlog=true "${INSECURE[@]}" --type slsaprovenance1 "$ref" >/dev/null 2>&1
  cosign verify-attestation --key "$KEYS/cosign.pub" --insecure-ignore-tlog=true "${INSECURE[@]}" --type spdxjson "$ref" >/dev/null 2>&1
  pass "$NAME: cosign signature and SBOM/provenance attestations, verified offline with the public key (no transparency log)"

  skopeo copy -q --all --preserve-digests "${SKOPEO_TLS[@]}" "docker://$ref" "oci-archive:$OUT/images/$NAME.oci.tar"
  skopeo copy -q --all --preserve-digests "${SKOPEO_TLS[@]}" "docker://$(cosign triangulate "${INSECURE[@]}" --type signature "$ref")" "oci-archive:$OUT/signatures/$NAME.sig.oci.tar"
  skopeo copy -q --all --preserve-digests "${SKOPEO_TLS[@]}" "docker://$(cosign triangulate "${INSECURE[@]}" --type attestation "$ref")" "oci-archive:$OUT/signatures/$NAME.att.oci.tar"
  pass "$NAME: image, signature and attestations exported as OCI archives"
done

python3 -I tools/supply-chain/supply_chain.py attestation --dir "$OUT" --release "$RELEASE" --repository "file://$REPO" --commit "$COMMIT" \
  --ref "refs/tags/v$RELEASE" --builder-id "urn:thyron:local-rehearsal:tools/supply-chain/rehearse-release.sh" --run-id local \
  --cosign-public-key "$KEYS/cosign.pub" --out "$OUT/thyron-images.unsigned.json" --components-out "$OUT/components.json"
pass "unsigned image attestation and bundle components assembled (${#NAMES[@]} images)"

# --- Signing ceremony (test keys) ---------------------------------------------
B="$WORK/bundle"
mkdir -p "$B/k8s/overlays" "$B/tools"
cp -r "$OUT/images" "$OUT/sbom" "$OUT/provenance" "$OUT/signatures" "$B/"
cp -r infra/k8s/base "$B/k8s/base"; cp -r infra/k8s/overlays/on-premises "$B/k8s/overlays/on-premises"
cp infra/tools/render_kustomize.py infra/tools/check_policies.py "$B/tools/"
# shellcheck disable=SC2086
thyron_release images sign --in "$OUT/thyron-images.unsigned.json" --base "$B" --out "$B/thyron-images.json" ${SIGNER[image]} >/dev/null
pass "image attestation signed (purpose image)"
printf '{"format":"thyron.licence-revocations/1","sequence":1,"issued_at":"%s","entries":[]}\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > "$WORK/revocations.json"
# shellcheck disable=SC2086
thyron_release revocations issue --in "$WORK/revocations.json" --out "$B/thyron-revocations.json" ${SIGNER[revocation]} >/dev/null
pass "cancellation list signed (purpose revocation)"
# shellcheck disable=SC2086
thyron_release bundle build --dir "$B" --version "$RELEASE" --components "$OUT/components.json" ${SIGNER[release]} | tee -a "$LOG"
pass "release bundle signed (purpose release)"
python3 -I - "$WORK/licence.json" "$RELEASE" <<'PY'
import json, sys, datetime as dt
today = dt.datetime.now(dt.timezone.utc).date().isoformat()
json.dump({"format": "thyron.licence/1", "licence_id": "00000000-0000-4000-8000-00000000a001", "licence_model": "perpetual",
           "edition": "sovereign", "licensed_entity": "Rehearsal institution (synthetic)", "licensed_version_scope": sys.argv[2],
           "term_start": today, "deployment_model": "customer_operated", "jurisdictions": ["TL"], "environments": 1,
           "institutional_users": 10, "modules": ["comms_ops"], "issued_at": today + "T00:00:00Z"}, open(sys.argv[1], "w"))
PY
# shellcheck disable=SC2086
thyron_release licence issue --in "$WORK/licence.json" --out "$WORK/licence.signed.json" ${SIGNER[licence]} >/dev/null
pass "test licence signed (purpose licence)"
mkdir -p "$WORK/weights"; printf 'synthetic weights\n' > "$WORK/weights/part-1.bin"
python3 -I - "$WORK/pack.json" <<'PY'
import json, sys, datetime as dt
now = dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
json.dump({"format": "thyron.model-pack/1", "model": {"name": "site-approved-model", "version": "1.0.0"},
           "licence": {"name": "Rehearsal-Licence", "text_reference": "LICENCE.txt", "reviewed_by": "Rehearsal counsel"},
           "evaluation": {"record": "REHEARSAL-EVAL", "performed_by": "Rehearsal evaluators", "performed_at": now,
                          "suites": [{"name": "schema conformance", "result": "synthetic", "passed": True}], "passed": True},
           "approved_by": [{"name": "Rehearsal approver", "role": "AI governance", "approved_at": now}], "created_at": now}, open(sys.argv[1], "w"))
PY
# shellcheck disable=SC2086
thyron_release model-pack sign --in "$WORK/pack.json" --out "$WORK/pack.signed.json" --weights "$WORK/weights" ${SIGNER[model_pack]} >/dev/null
pass "test model pack signed (purpose model_pack)"

# --- Offline verification, as a site does ----------------------------------------
thyron_release bundle verify --dir "$B" --trusted-keys "$WORK/trusted-keys.json" --require-signed-images | tee -a "$LOG"
pass "bundle verify --require-signed-images"
thyron_release images verify --bundle "$B" --trusted-keys "$WORK/trusted-keys.json" | tee -a "$LOG"
pass "images verify --bundle"
python3 -I - "$REPO/tools/sovereign-install/examples/site-description.json" "$WORK/site.json" <<'PY'
import json, sys
s = json.load(open(sys.argv[1]))
json.dump(s, open(sys.argv[2], "w"), indent=1)
PY
AT="$(date -u -d '+1 hour' +%Y-%m-%dT%H:%M:%SZ)"
set +e
python3 -I tools/sovereign-install/sovereign_install.py --site "$WORK/site.json" --bundle "$B" --licence "$WORK/licence.signed.json" \
  --trusted-keys "$WORK/trusted-keys.json" --state "$WORK/state" --out "$WORK/install" --thyron-release "$TR" \
  --model-pack "$WORK/pack.signed.json" --weights "$WORK/weights" --secrets-out "$WORK/first-administrator.json" --at "$AT" \
  --dry-run --json > "$WORK/install-dry-run.json"
code=$?
set -e
python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); v=d.get("verified") or {}
print(json.dumps({"refusals": d.get("refusals"), "verified": sorted(v), "planned_steps": len(d.get("steps") or []),
                  "rendered": sorted(d.get("rendered") or {})}))' "$WORK/install-dry-run.json" | tee -a "$LOG" || true
[ "$code" = 0 ] || { step "FAIL sovereign installer --dry-run exit $code"; exit 1; }
pass "sovereign installer --dry-run: no refusal"

# Tampering is refused: a changed SBOM byte fails the bundle.
cp -r "$B" "$WORK/bundle-tampered"
f="$(ls "$WORK/bundle-tampered/sbom/"*.spdx.json | head -1)"; printf ' ' >> "$f"
if thyron_release bundle verify --dir "$WORK/bundle-tampered" --trusted-keys "$WORK/trusted-keys.json" --require-signed-images > "$WORK/tampered.txt" 2>&1; then
  step "FAIL a tampered bundle verified"; exit 1
fi
rm -rf "$WORK/bundle-tampered"
pass "a bundle with one altered SBOM byte is refused"
step "DONE all steps passed; report inputs in $WORK (steps.log, release-images/, bundle/, install/, install-dry-run.json)"
