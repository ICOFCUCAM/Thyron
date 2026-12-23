#!/usr/bin/env python3
"""THYRON release image supply chain (M15: signed images with provenance).

Helpers the release workflow (.github/workflows/release-images.yml) runs, and
that can be run by hand. Python 3 standard library only.

  bases DOCKERFILE
      Prints the Dockerfile's base images as JSON. Refuses (exit 1) a base
      image not pinned by tag and digest (name:tag@sha256:...), as policy K18
      requires.

  provenance --name N --image REF --digest sha256:... --dockerfile F
             --repository URL --commit SHA --ref REF --builder-id URI
             --invocation-id ID --source-date-epoch S --started-at TS
             --finished-at TS [--platform P] [--build-arg K=V ...]
             --out FILE [--predicate-out FILE]
      Writes the image's build provenance: an in-toto statement v1 with a SLSA
      provenance v1 predicate, the image digest as its subject, the source
      commit and every base image (by digest) as resolved dependencies.
      --predicate-out writes the predicate alone, for `cosign attest`.

  attestation --dir DIR --release V --repository URL --commit SHA --ref REF
              --builder-id URI [--run-id ID] [--cosign-public-key FILE]
              --out FILE [--components-out FILE] [--created-at TS]
      Assembles the unsigned image attestation (thyron.image-attestation/1)
      from DIR, which holds for each image <name>: digests/<name>.json
      ({name, image, digest, dockerfile}), sbom/<name>.spdx.json,
      provenance/<name>.intoto.json, images/<name>.oci.tar and, when signed,
      signatures/<name>.sig.oci.tar and signatures/<name>.att.oci.tar. It is
      signed at the signing ceremony with `thyron-release images sign --base
      DIR` (packages/release-tools/KEY-CEREMONY.md), never in CI.
      --components-out writes the image components for `thyron-release
      bundle build --components`.

  same-digest METADATA_A METADATA_B
      Compares the image digests of two `docker buildx build --metadata-file`
      outputs (the reproducibility check: a second build from the same
      commit must give the same digest).

Exit status: 0 done, 1 refused or different, 2 usage error.
"""
import argparse
import datetime as dt
import hashlib
import json
import os
import re
import sys

BUILD_TYPE = "urn:thyron:build-type:release-images:v1"
STATEMENT = "https://in-toto.io/Statement/v1"
SLSA_V1 = "https://slsa.dev/provenance/v1"
ATTESTATION_FORMAT = "thyron.image-attestation/1"
PINNED = re.compile(r"^(?P<name>[a-z0-9][a-z0-9._/-]*(:[0-9]{1,5}/[a-z0-9._/-]+)?):(?P<tag>[A-Za-z0-9._-]+)@sha256:(?P<hex>[0-9a-f]{64})$")
DIGEST = re.compile(r"^sha256:[0-9a-f]{64}$")
COMMIT = re.compile(r"^[0-9a-f]{40}$")
NAME = re.compile(r"^[a-z0-9][a-z0-9._-]{0,62}$")
REFERENCE = re.compile(r"^[a-z0-9.-]+(:[0-9]{1,5})?(/[a-z0-9._-]+)+$")
SEMVER = re.compile(r"^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z][0-9A-Za-z.-]*)?$")


class Refused(Exception):
    pass


def read_json(path):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError) as e:
        raise Refused(f"cannot read {path}: {e}")


def write_json(path, value):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(value, f, indent=2, sort_keys=True)
        f.write("\n")


def iso(t):
    return t.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def timestamp(value, what):
    try:
        t = dt.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except (ValueError, AttributeError):
        raise Refused(f"{what} must be a UTC timestamp, got {value!r}")
    if t.tzinfo is None:
        raise Refused(f"{what} must carry a time zone (UTC)")
    return iso(t)


def dockerfile_bases(text):
    """Base images of a Dockerfile (FROM lines that are not earlier stages), and its syntax frontend."""
    stages, bases = set(), []
    syntax = None
    m = re.match(r"^#\s*syntax\s*=\s*(\S+)", text)
    if m:
        syntax = m.group(1)
    for i, line in enumerate(text.splitlines(), 1):
        m = re.match(r"^\s*FROM\s+(.*)$", line, re.I)
        if not m:
            continue
        parts = [x for x in m.group(1).split() if not x.startswith("--")]
        if not parts:
            continue
        if len(parts) >= 3 and parts[1].lower() == "as":
            stages.add(parts[2].lower())
        if parts[0].lower() in stages or parts[0] == "scratch":
            continue
        bases.append((i, parts[0]))
    return syntax, bases


def pinned_bases(dockerfile):
    """Every base image (and the syntax frontend) of a Dockerfile, each pinned by digest; refuses otherwise."""
    try:
        with open(dockerfile, encoding="utf-8") as f:
            text = f.read()
    except OSError as e:
        raise Refused(f"cannot read {dockerfile}: {e}")
    syntax, bases = dockerfile_bases(text)
    out, bad = [], []
    for line, image in ([(1, syntax)] if syntax else []) + bases:
        if not PINNED.match(image):
            bad.append(f"{dockerfile}:{line}: {image} is not pinned by tag and digest")
        elif image not in out:
            out.append(image)
    if bad:
        raise Refused("; ".join(bad))
    if not bases:
        raise Refused(f"{dockerfile} names no base image")
    return out


def dependency(image):
    """A resolved dependency entry for a base image pinned by digest."""
    m = PINNED.match(image)
    return {"uri": f"oci://{m.group('name')}:{m.group('tag')}", "digest": {"sha256": m.group("hex")}, "name": image}


def provenance(a):
    if not NAME.match(a.name):
        raise Refused("--name must be a short image name such as core-api")
    if not REFERENCE.match(a.image) or a.image.rsplit("/", 1)[-1] != a.name:
        raise Refused("--image must be the image reference without tag or digest, ending in the name")
    if not DIGEST.match(a.digest):
        raise Refused("--digest must be sha256:<64 hex>")
    if not COMMIT.match(a.commit):
        raise Refused("--commit must be a full 40-character commit id")
    if not re.match(r"^[0-9]{1,12}$", a.source_date_epoch or ""):
        raise Refused("--source-date-epoch must be the commit time in seconds since 1970 (reproducible builds)")
    build_args = {}
    for kv in a.build_arg or []:
        if "=" not in kv:
            raise Refused(f"--build-arg {kv!r} must be KEY=VALUE")
        k, v = kv.split("=", 1)
        if re.search(r"(TOKEN|SECRET|PASSWORD|KEY)", k, re.I):
            raise Refused(f"--build-arg {k} looks secret; provenance is public, and secrets never go into an image build")
        build_args[k] = v
    bases = pinned_bases(a.dockerfile)
    predicate = {
        "buildDefinition": {
            "buildType": BUILD_TYPE,
            "externalParameters": {
                "repository": a.repository, "ref": a.ref, "dockerfile": a.dockerfile.replace(os.sep, "/"),
                "platform": a.platform, "buildArgs": build_args, "sourceDateEpoch": a.source_date_epoch,
            },
            "internalParameters": {"reproducible": True, "rewriteTimestamp": True, "buildkitAttestations": False},
            "resolvedDependencies": [{"uri": f"git+{a.repository}@{a.ref}", "digest": {"gitCommit": a.commit}}] + [dependency(b) for b in bases],
        },
        "runDetails": {
            "builder": {"id": a.builder_id},
            "metadata": {"invocationId": a.invocation_id, "startedOn": timestamp(a.started_at, "--started-at"),
                         "finishedOn": timestamp(a.finished_at, "--finished-at")},
        },
    }
    statement = {"_type": STATEMENT, "subject": [{"name": a.image, "digest": {"sha256": a.digest.split(":", 1)[1]}}],
                 "predicateType": SLSA_V1, "predicate": predicate}
    write_json(a.out, statement)
    if a.predicate_out:
        write_json(a.predicate_out, predicate)
    return statement


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def attestation(a):
    if not SEMVER.match(a.release):
        raise Refused("--release must be a semantic version")
    if not COMMIT.match(a.commit):
        raise Refused("--commit must be a full 40-character commit id")
    ddir = os.path.join(a.dir, "digests")
    if not os.path.isdir(ddir):
        raise Refused(f"{ddir} is missing: the build jobs write one digests/<name>.json per image")
    images, comps, problems = [], [], []
    for fn in sorted(os.listdir(ddir)):
        if not fn.endswith(".json"):
            continue
        d = read_json(os.path.join(ddir, fn))
        name = d.get("name")
        if not isinstance(name, str) or not NAME.match(name) or fn != f"{name}.json":
            problems.append(f"digests/{fn}: name must match the file name")
            continue
        if not DIGEST.match(str(d.get("digest", ""))):
            problems.append(f"{name}: digest must be sha256:<64 hex>")
            continue
        if not REFERENCE.match(str(d.get("image", ""))) or d["image"].rsplit("/", 1)[-1] != name:
            problems.append(f"{name}: image must be the manifests' reference ending in {name}")
            continue
        rel = {"sbom": f"sbom/{name}.spdx.json", "provenance": f"provenance/{name}.intoto.json", "archive": f"images/{name}.oci.tar",
               "signature_archive": f"signatures/{name}.sig.oci.tar", "attestations_archive": f"signatures/{name}.att.oci.tar"}
        for k in ("sbom", "provenance", "archive"):
            if not os.path.isfile(os.path.join(a.dir, rel[k])):
                problems.append(f"{name}: {rel[k]} is missing")
        prov_path = os.path.join(a.dir, rel["provenance"])
        bases = []
        if os.path.isfile(prov_path):
            st = read_json(prov_path)
            if st.get("predicateType") != SLSA_V1 or not any((s.get("digest") or {}).get("sha256") == d["digest"][7:] for s in st.get("subject") or []):
                problems.append(f"{name}: the provenance is not SLSA v1 for {d['digest']}")
            bases = [x.get("name") for x in (st.get("predicate") or {}).get("buildDefinition", {}).get("resolvedDependencies", []) if x.get("uri", "").startswith("oci://")]
        img = {"name": name, "image": d["image"], "digest": d["digest"],
               "sbom": {"path": rel["sbom"], "sha256": "", "format": "spdx-json"},
               "provenance": {"path": rel["provenance"], "sha256": "", "predicate_type": SLSA_V1},
               "archive": {"path": rel["archive"], "sha256": ""}, "base_images": bases}
        for k in ("signature_archive", "attestations_archive"):
            if os.path.isfile(os.path.join(a.dir, rel[k])):
                img[k] = {"path": rel[k], "sha256": ""}
        # Hashes are filled in here for review; `thyron-release images sign --base DIR` recomputes and checks them.
        for k in ("sbom", "provenance", "archive", "signature_archive", "attestations_archive"):
            if k in img and os.path.isfile(os.path.join(a.dir, img[k]["path"])):
                img[k]["sha256"] = sha256_file(os.path.join(a.dir, img[k]["path"]))
        images.append(img)
        comps.append({"name": name, "version": a.release, "kind": "image", "image": d["image"], "image_digest": d["digest"], "files": [rel["archive"]]})
    if problems:
        raise Refused("; ".join(problems))
    if not images:
        raise Refused(f"no image in {ddir}")
    keys = []
    if a.cosign_public_key:
        with open(a.cosign_public_key, "rb") as f:
            pem = f.read()
        if b"PUBLIC KEY" not in pem or b"PRIVATE" in pem:
            raise Refused("--cosign-public-key must be a PEM public key")
        keys.append({"kind": "cosign", "public_key_sha256": hashlib.sha256(pem).hexdigest()})
    att = {"format": ATTESTATION_FORMAT, "product": "THYRON", "release": a.release,
           "created_at": timestamp(a.created_at, "--created-at") if a.created_at else iso(dt.datetime.now(dt.timezone.utc)),
           "source": {"repository": a.repository, "commit": a.commit, "ref": a.ref},
           "builder": {"id": a.builder_id, **({"run": a.run_id} if a.run_id else {})},
           "admission_keys": keys, "images": images}
    write_json(a.out, att)
    if a.components_out:
        write_json(a.components_out, comps)
    return att


def same_digest(a, b):
    da, db = (read_json(p).get("containerimage.digest") for p in (a, b))
    if not da or not db:
        raise Refused("a metadata file holds no containerimage.digest")
    if da != db:
        raise Refused(f"the rebuild gave {db}, the release build {da}: the image is not reproducible")
    return da


def parse(argv):
    ap = argparse.ArgumentParser(prog="supply_chain.py", description="THYRON release image supply chain")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("bases")
    b.add_argument("dockerfile")
    p = sub.add_parser("provenance")
    for k in ("name", "image", "digest", "dockerfile", "repository", "commit", "ref", "builder-id", "invocation-id", "source-date-epoch",
              "started-at", "finished-at", "out"):
        p.add_argument(f"--{k}", required=True)
    p.add_argument("--platform", default="linux/amd64")
    p.add_argument("--build-arg", action="append")
    p.add_argument("--predicate-out")
    t = sub.add_parser("attestation")
    for k in ("dir", "release", "repository", "commit", "ref", "builder-id", "out"):
        t.add_argument(f"--{k}", required=True)
    t.add_argument("--run-id")
    t.add_argument("--cosign-public-key")
    t.add_argument("--components-out")
    t.add_argument("--created-at")
    s = sub.add_parser("same-digest")
    s.add_argument("a")
    s.add_argument("b")
    return ap.parse_args(argv)


def main(argv=None, out=print):
    try:
        a = parse(sys.argv[1:] if argv is None else argv)
    except SystemExit as e:
        return 2 if e.code else 0
    try:
        if a.cmd == "bases":
            out(json.dumps(pinned_bases(a.dockerfile)))
        elif a.cmd == "provenance":
            st = provenance(a)
            out(f"provenance for {a.image}@{a.digest}: {len(st['predicate']['buildDefinition']['resolvedDependencies'])} resolved dependencies -> {a.out}")
        elif a.cmd == "attestation":
            att = attestation(a)
            out(f"image attestation for release {a.release}: {', '.join(i['name'] for i in att['images'])} -> {a.out} (unsigned; sign at the ceremony)")
        else:
            out(f"reproducible: {same_digest(a.a, a.b)}")
    except Refused as e:
        print(f"refused: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
