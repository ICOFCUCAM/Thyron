#!/usr/bin/env python3
"""Check that an S3-compatible bucket meets THYRON's evidence rules (ADR-0033, M19).

Evidence objects must be stored write-once: object lock in COMPLIANCE mode,
so that nobody, the provider's account owner included, can delete or
overwrite a locked version or shorten its retention (THR-041). The API also
relies on conditional creation (If-None-Match) and SHA-256 checksums, and in
production on server-side encryption with a named key (EVIDENCE_S3_KMS_KEY_ID).
This tool proves each of those on a real bucket, by trying them.

    python3 -I infra/tools/check_object_lock.py check \\
        --bucket BUCKET --region REGION [--endpoint-url https://...] \\
        --min-retention-days N [--kms-key-id KEY] [--probe-retention-seconds 3600] \\
        [--only CHECK,...] [--json]

    python3 -I infra/tools/check_object_lock.py create \\
        --bucket BUCKET --region REGION [--endpoint-url https://...] \\
        --retention-days N [--location-constraint NAME]

Credentials are read by the aws command line from its usual environment
(AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY, or AWS_PROFILE) at run time;
they are never arguments and never printed. Use a key that may write to the
bucket, so that a refusal proves the lock and not a missing permission (the
check fails if even the first write is refused).

`check` writes probe objects under thyron-object-lock-probe/ with their own
COMPLIANCE retention of --probe-retention-seconds (default one hour), so they
can be removed after that time; the bucket's default retention does not apply
to them. It never touches other objects. Exit status 0 when the bucket meets
every required rule, 1 when it does not, 2 on a usage error.

`create` makes a new bucket with object lock enabled at creation (it cannot
be enabled later on most stores), versioning on, and a default COMPLIANCE
retention; run `check` on it afterwards. It refuses a bucket that exists.

Where the check fails (for example a store that offers only GOVERNANCE mode),
keep evidence on another store that passes it, in an allowed data location:
infra/terraform/modules/contabo/README.md, "Evidence storage".
"""
import argparse
import base64
import datetime
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import uuid

PROBE_PREFIX = "thyron-object-lock-probe/"
BUCKET_NAME = re.compile(r"^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$")


class S3Error(Exception):
    def __init__(self, code, message=""):
        super().__init__(f"{code}: {message}" if message else code)
        self.code = code


class S3:
    """The operations the check needs. AwsCliS3 is the implementation; tests use a fake."""

    def get_lock_config(self, bucket): raise NotImplementedError
    def get_versioning(self, bucket): raise NotImplementedError
    def put(self, bucket, key, body, mode=None, retain_until=None, checksum_b64=None, if_none_match=False, kms_key_id=None): raise NotImplementedError
    def head(self, bucket, key, version_id): raise NotImplementedError
    def get(self, bucket, key, version_id): raise NotImplementedError
    def delete(self, bucket, key, version_id, bypass_governance=False): raise NotImplementedError
    def put_retention(self, bucket, key, version_id, mode, retain_until, bypass_governance=False): raise NotImplementedError
    def bucket_exists(self, bucket): raise NotImplementedError
    def create_bucket(self, bucket, location_constraint=None): raise NotImplementedError
    def put_versioning(self, bucket): raise NotImplementedError
    def put_lock_config(self, bucket, days): raise NotImplementedError


class AwsCliS3(S3):
    """S3 through the aws command line (v2.18 or later, for --if-none-match)."""

    def __init__(self, region, endpoint_url=None, aws="aws"):
        self.base = [aws, "s3api", "--region", region, "--output", "json"]
        if endpoint_url:
            self.base += ["--endpoint-url", endpoint_url]
        self.tmp = tempfile.mkdtemp(prefix="thyron-lock-check-")
        os.chmod(self.tmp, 0o700)

    def close(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def _run(self, args):
        p = subprocess.run(self.base + args, capture_output=True, text=True)
        if p.returncode != 0:
            err = p.stderr.strip()
            m = re.search(r"An error occurred \(([^)]+)\)", err)
            raise S3Error(m.group(1) if m else f"exit-{p.returncode}", err.splitlines()[-1][:200] if err else "")
        return json.loads(p.stdout) if p.stdout.strip() else {}

    def get_lock_config(self, bucket):
        return self._run(["get-object-lock-configuration", "--bucket", bucket]).get("ObjectLockConfiguration", {})

    def get_versioning(self, bucket):
        return self._run(["get-bucket-versioning", "--bucket", bucket])

    def put(self, bucket, key, body, mode=None, retain_until=None, checksum_b64=None, if_none_match=False, kms_key_id=None):
        path = os.path.join(self.tmp, uuid.uuid4().hex)
        with open(path, "wb") as f:
            f.write(body)
        args = ["put-object", "--bucket", bucket, "--key", key, "--body", path]
        if mode:
            args += ["--object-lock-mode", mode, "--object-lock-retain-until-date", iso(retain_until)]
        if checksum_b64:
            args += ["--checksum-algorithm", "SHA256", "--checksum-sha256", checksum_b64]
        if if_none_match:
            args += ["--if-none-match", "*"]
        if kms_key_id:
            args += ["--server-side-encryption", "aws:kms", "--ssekms-key-id", kms_key_id]
        try:
            return self._run(args)
        finally:
            os.unlink(path)

    def head(self, bucket, key, version_id):
        return self._run(["head-object", "--bucket", bucket, "--key", key, "--version-id", version_id])

    def get(self, bucket, key, version_id):
        path = os.path.join(self.tmp, uuid.uuid4().hex)
        try:
            self._run(["get-object", "--bucket", bucket, "--key", key, "--version-id", version_id, path])
            with open(path, "rb") as f:
                return f.read()
        finally:
            if os.path.exists(path):
                os.unlink(path)

    def delete(self, bucket, key, version_id, bypass_governance=False):
        args = ["delete-object", "--bucket", bucket, "--key", key, "--version-id", version_id]
        if bypass_governance:
            args.append("--bypass-governance-retention")
        return self._run(args)

    def put_retention(self, bucket, key, version_id, mode, retain_until, bypass_governance=False):
        args = ["put-object-retention", "--bucket", bucket, "--key", key, "--version-id", version_id,
                "--retention", json.dumps({"Mode": mode, "RetainUntilDate": iso(retain_until)})]
        if bypass_governance:
            args.append("--bypass-governance-retention")
        return self._run(args)

    def bucket_exists(self, bucket):
        try:
            self._run(["head-bucket", "--bucket", bucket])
            return True
        except S3Error as e:
            if e.code in ("404", "NoSuchBucket", "NotFound"):
                return False
            raise

    def create_bucket(self, bucket, location_constraint=None):
        args = ["create-bucket", "--bucket", bucket, "--object-lock-enabled-for-bucket"]
        if location_constraint:
            args += ["--create-bucket-configuration", json.dumps({"LocationConstraint": location_constraint})]
        return self._run(args)

    def put_versioning(self, bucket):
        return self._run(["put-bucket-versioning", "--bucket", bucket, "--versioning-configuration", "Status=Enabled"])

    def put_lock_config(self, bucket, days):
        cfg = {"ObjectLockEnabled": "Enabled", "Rule": {"DefaultRetention": {"Mode": "COMPLIANCE", "Days": days}}}
        return self._run(["put-object-lock-configuration", "--bucket", bucket, "--object-lock-configuration", json.dumps(cfg)])


def iso(t):
    return t.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def sha256_b64(data):
    return base64.b64encode(hashlib.sha256(data).digest()).decode()


# (id, required, what it proves)
CHECKS = [
    ("object-lock-enabled", True, "object lock is enabled on the bucket"),
    ("default-retention-compliance", True, "the default retention is in COMPLIANCE mode"),
    ("default-retention-period", True, "the default retention is at least --min-retention-days"),
    ("versioning-enabled", True, "versioning is enabled"),
    ("put-with-compliance-retention", True, "an object can be written with its own COMPLIANCE retention, and reports it"),
    ("checksum-enforced", True, "a write whose SHA-256 checksum does not match is refused"),
    ("conditional-create", True, "a second write of an existing key with If-None-Match is refused"),
    ("delete-version-refused", True, "deleting a locked version is refused"),
    ("delete-version-bypass-refused", True, "deleting a locked version is refused even when bypassing governance"),
    ("overwrite-keeps-original", True, "a later write of the same key leaves the locked version's bytes as they were"),
    ("shorten-retention-refused", True, "shortening a version's retention is refused, also when bypassing governance"),
    ("mode-downgrade-refused", True, "changing a version's mode to GOVERNANCE is refused"),
    ("sse-kms", False, "a write with server-side encryption under --kms-key-id is stored encrypted (core-api requires it in production)"),
]
REQUIRED = {c for c, req, _ in CHECKS if req}


def refused(fn):
    """True when the store refuses the call (any S3 error), False when it allows it."""
    try:
        fn()
        return False
    except S3Error:
        return True


def run_checks(s3, args, now=None):
    now = now or datetime.datetime.now(datetime.timezone.utc)
    only = set(args.only.split(",")) if args.only else None
    results = {}

    def record(cid, ok, detail=""):
        if only is None or cid in only:
            results[cid] = ("pass" if ok else "fail", detail)

    def wanted(*ids):
        return only is None or any(i in only for i in ids)

    b = args.bucket
    if wanted("object-lock-enabled", "default-retention-compliance", "default-retention-period"):
        try:
            cfg = s3.get_lock_config(b)
        except S3Error as e:
            cfg = {}
            record("object-lock-enabled", False, f"no object lock configuration ({e.code})")
        else:
            record("object-lock-enabled", cfg.get("ObjectLockEnabled") == "Enabled", cfg.get("ObjectLockEnabled", "absent"))
        dr = (cfg.get("Rule") or {}).get("DefaultRetention") or {}
        record("default-retention-compliance", dr.get("Mode") == "COMPLIANCE", f"mode {dr.get('Mode', 'none')}")
        days = dr.get("Days") or (dr.get("Years") or 0) * 365
        record("default-retention-period", days >= args.min_retention_days, f"{days} days, required {args.min_retention_days}")
    if wanted("versioning-enabled"):
        try:
            v = s3.get_versioning(b).get("Status")
        except S3Error as e:
            v = e.code
        record("versioning-enabled", v == "Enabled", f"status {v}")

    probes = ("put-with-compliance-retention", "checksum-enforced", "conditional-create", "delete-version-refused",
              "delete-version-bypass-refused", "overwrite-keeps-original", "shorten-retention-refused", "mode-downgrade-refused")
    if wanted(*probes):
        key = f"{PROBE_PREFIX}{now.strftime('%Y%m%dT%H%M%SZ')}-{uuid.uuid4().hex[:12]}"
        body = f"THYRON object-lock probe {key}\n".encode()
        until = now + datetime.timedelta(seconds=args.probe_retention_seconds)
        try:
            put = s3.put(b, key, body, mode="COMPLIANCE", retain_until=until, checksum_b64=sha256_b64(body))
            version = put.get("VersionId")
            head = s3.head(b, key, version) if version else {}
            ok = bool(version) and head.get("ObjectLockMode") == "COMPLIANCE" and bool(head.get("ObjectLockRetainUntilDate"))
            record("put-with-compliance-retention", ok,
                   f"version {'returned' if version else 'missing'}, mode {head.get('ObjectLockMode', 'none')}")
        except S3Error as e:
            version = None
            record("put-with-compliance-retention", False, f"write refused ({e.code}): the key may lack permission")
        if version:
            bad = sha256_b64(b"not the body")
            record("checksum-enforced", refused(lambda: s3.put(b, key + "-checksum", body, mode="COMPLIANCE", retain_until=until, checksum_b64=bad)))
            record("conditional-create", refused(lambda: s3.put(b, key, body, mode="COMPLIANCE", retain_until=until, if_none_match=True)))
            record("delete-version-refused", refused(lambda: s3.delete(b, key, version)))
            record("delete-version-bypass-refused", refused(lambda: s3.delete(b, key, version, bypass_governance=True)))
            other = b"overwritten\n"
            try:
                s3.put(b, key, other, mode="COMPLIANCE", retain_until=until)
                overwrite = "a new version was written"
            except S3Error as e:
                overwrite = f"the write was refused ({e.code})"
            try:
                kept = s3.get(b, key, version) == body
            except S3Error as e:
                kept = False
                overwrite += f"; the locked version cannot be read ({e.code})"
            record("overwrite-keeps-original", kept, overwrite)
            shorter = now + datetime.timedelta(seconds=max(1, args.probe_retention_seconds // 2))
            record("shorten-retention-refused",
                   refused(lambda: s3.put_retention(b, key, version, "COMPLIANCE", shorter))
                   and refused(lambda: s3.put_retention(b, key, version, "COMPLIANCE", shorter, bypass_governance=True)))
            record("mode-downgrade-refused",
                   refused(lambda: s3.put_retention(b, key, version, "GOVERNANCE", until))
                   and refused(lambda: s3.put_retention(b, key, version, "GOVERNANCE", until, bypass_governance=True)))
        else:
            for cid in probes[1:]:
                record(cid, False, "not tried: the first locked write failed")

    if wanted("sse-kms"):
        if not args.kms_key_id:
            results["sse-kms"] = ("not-checked", "no --kms-key-id given; core-api requires EVIDENCE_S3_KMS_KEY_ID in production")
        else:
            key = f"{PROBE_PREFIX}{now.strftime('%Y%m%dT%H%M%SZ')}-{uuid.uuid4().hex[:12]}-sse"
            until = now + datetime.timedelta(seconds=args.probe_retention_seconds)
            try:
                put = s3.put(b, key, b"sse probe\n", mode="COMPLIANCE", retain_until=until, kms_key_id=args.kms_key_id)
                head = s3.head(b, key, put.get("VersionId")) if put.get("VersionId") else {}
                record("sse-kms", head.get("ServerSideEncryption") == "aws:kms", f"stored with {head.get('ServerSideEncryption', 'no encryption')}")
            except S3Error as e:
                record("sse-kms", False, f"refused ({e.code})")
    return results


def verdict(results):
    failed = [c for c, (st, _) in results.items() if st == "fail" and (c in REQUIRED or c == "sse-kms")]
    missing = [c for c in REQUIRED if c not in results]
    meets = not failed and not missing
    production = meets and results.get("sse-kms", ("not-checked",))[0] == "pass"
    return meets, production, failed, missing


def cmd_check(args, s3, out):
    results = run_checks(s3, args)
    meets, production, failed, missing = verdict(results)
    if args.json:
        out(json.dumps({"bucket": args.bucket, "checks": {c: {"result": st, "detail": d} for c, (st, d) in results.items()},
                        "meets_evidence_rules": meets, "meets_production_settings": production,
                        "partial": bool(missing)}, indent=2, sort_keys=True))
    else:
        for cid, req, what in CHECKS:
            if cid in results:
                st, d = results[cid]
                out(f"{st:12} {cid}: {what}" + (f" ({d})" if d else ""))
        if missing:
            out(f"partial check (--only): {len(missing)} required check(s) not run, so no verdict on the evidence rules")
        elif meets:
            out(f"bucket {args.bucket} meets the evidence rules (ADR-0033: write-once, COMPLIANCE mode)")
            if not production:
                out("but server-side encryption under a named key is not proven: core-api refuses EVIDENCE_STORE=s3 in production without EVIDENCE_S3_KMS_KEY_ID")
        else:
            out(f"bucket {args.bucket} does NOT meet the evidence rules: failed {', '.join(failed)}")
            out("keep evidence on another store that passes this check (infra/terraform/modules/contabo/README.md, \"Evidence storage\")")
    if missing:
        return 0 if not failed else 1
    return 0 if meets else 1


def cmd_create(args, s3, out):
    if s3.bucket_exists(args.bucket):
        out(f"refused: bucket {args.bucket} exists; object lock must be enabled when a bucket is created")
        return 1
    s3.create_bucket(args.bucket, args.location_constraint)
    s3.put_versioning(args.bucket)
    s3.put_lock_config(args.bucket, args.retention_days)
    out(f"created {args.bucket}: object lock enabled, versioning on, default retention COMPLIANCE {args.retention_days} days")
    out("now run: check_object_lock.py check --bucket ... --min-retention-days " + str(args.retention_days))
    return 0


def main(argv, s3=None, out=print):
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    sub = p.add_subparsers(dest="command", required=True)
    for name in ("check", "create"):
        sp = sub.add_parser(name)
        sp.add_argument("--bucket", required=True)
        sp.add_argument("--region", required=True, help="the region name the store's S3 signatures use")
        sp.add_argument("--endpoint-url", help="https endpoint of an S3-compatible store")
        sp.add_argument("--aws", default="aws", help="the aws command line")
    c = sub.choices["check"]
    c.add_argument("--min-retention-days", type=int, required=True)
    c.add_argument("--kms-key-id")
    c.add_argument("--probe-retention-seconds", type=int, default=3600)
    c.add_argument("--only", help="comma-separated check ids (e.g. conditional-create for a Terraform state bucket)")
    c.add_argument("--json", action="store_true")
    k = sub.choices["create"]
    k.add_argument("--retention-days", type=int, required=True)
    k.add_argument("--location-constraint")
    try:
        args = p.parse_args(argv)
    except SystemExit as e:
        return 2 if e.code else 0
    if not BUCKET_NAME.match(args.bucket):
        out("usage: --bucket must be a bucket name")
        return 2
    if args.endpoint_url and not args.endpoint_url.startswith("https://"):
        out("usage: --endpoint-url must use https")
        return 2
    if args.command == "check":
        if args.min_retention_days < 1 or args.probe_retention_seconds < 60:
            out("usage: --min-retention-days must be at least 1 and --probe-retention-seconds at least 60")
            return 2
        if args.only:
            unknown = set(args.only.split(",")) - {c for c, _, _ in CHECKS}
            if unknown:
                out(f"usage: unknown check(s) {', '.join(sorted(unknown))}")
                return 2
    elif args.retention_days < 1:
        out("usage: --retention-days must be at least 1")
        return 2
    own = s3 is None
    s3 = s3 or AwsCliS3(args.region, args.endpoint_url, args.aws)
    try:
        return cmd_check(args, s3, out) if args.command == "check" else cmd_create(args, s3, out)
    except S3Error as e:
        out(f"error: {e.code}")
        return 1
    finally:
        if own:
            s3.close()


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
