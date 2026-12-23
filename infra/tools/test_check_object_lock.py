#!/usr/bin/env python3
"""Tests for the object-lock check (stores simulated in memory).

Run: python3 -I infra/tools/test_check_object_lock.py
"""
import base64
import datetime
import hashlib
import json
import os
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import check_object_lock as c  # noqa: E402


class FakeStore(c.S3):
    """An S3 store with object lock. `lock` is COMPLIANCE, GOVERNANCE (a store
    that offers governance mode only) or None; the other flags switch off one
    behaviour each."""

    def __init__(self, lock="COMPLIANCE", days=3650, versioning=True, conditional=True, checksums=True, kms=True,
                 retention_honoured=True):
        self.lock, self.days, self.versioning = lock, days, versioning
        self.conditional, self.checksums, self.kms, self.retention_honoured = conditional, checksums, kms, retention_honoured
        self.objects = {}  # key -> list of versions {id, body, mode, until, sse}
        self.buckets = {"evidence-bucket"}
        self.calls = []

    def get_lock_config(self, bucket):
        if self.lock is None:
            raise c.S3Error("ObjectLockConfigurationNotFoundError")
        return {"ObjectLockEnabled": "Enabled", "Rule": {"DefaultRetention": {"Mode": self.lock, "Days": self.days}}}

    def get_versioning(self, bucket):
        return {"Status": "Enabled"} if self.versioning else {}

    def put(self, bucket, key, body, mode=None, retain_until=None, checksum_b64=None, if_none_match=False, kms_key_id=None):
        self.calls.append(("put", key))
        if checksum_b64 and self.checksums and base64.b64decode(checksum_b64) != hashlib.sha256(body).digest():
            raise c.S3Error("BadDigest")
        if if_none_match and self.conditional and self.objects.get(key):
            raise c.S3Error("PreconditionFailed")
        if mode == "COMPLIANCE" and self.lock == "GOVERNANCE":
            mode = "GOVERNANCE"  # the store downgrades what it does not offer
        if self.lock is None:
            mode, retain_until = None, None
        v = {"id": f"v{len(self.calls)}", "body": body, "mode": mode if self.retention_honoured else None,
             "until": retain_until, "sse": "aws:kms" if (kms_key_id and self.kms) else None}
        self.objects.setdefault(key, []).append(v)
        return {"VersionId": v["id"]}

    def _version(self, key, version_id):
        for v in self.objects.get(key, []):
            if v["id"] == version_id:
                return v
        raise c.S3Error("NoSuchVersion")

    def head(self, bucket, key, version_id):
        v = self._version(key, version_id)
        h = {}
        if v["mode"]:
            h["ObjectLockMode"] = v["mode"]
            h["ObjectLockRetainUntilDate"] = c.iso(v["until"])
        if v["sse"]:
            h["ServerSideEncryption"] = v["sse"]
        return h

    def get(self, bucket, key, version_id):
        return self._version(key, version_id)["body"]

    def _locked(self, v, bypass):
        if not v["mode"]:
            return False
        if v["mode"] == "GOVERNANCE" and bypass:
            return False
        return True

    def delete(self, bucket, key, version_id, bypass_governance=False):
        v = self._version(key, version_id)
        if self._locked(v, bypass_governance):
            raise c.S3Error("AccessDenied")
        self.objects[key].remove(v)
        return {}

    def put_retention(self, bucket, key, version_id, mode, retain_until, bypass_governance=False):
        v = self._version(key, version_id)
        if v["mode"] == "COMPLIANCE" and (mode != "COMPLIANCE" or retain_until < v["until"]):
            raise c.S3Error("AccessDenied")
        if v["mode"] == "GOVERNANCE" and not bypass_governance and (mode != "GOVERNANCE" or retain_until < v["until"]):
            raise c.S3Error("AccessDenied")
        v["mode"], v["until"] = mode, retain_until
        return {}

    def bucket_exists(self, bucket):
        return bucket in self.buckets

    def create_bucket(self, bucket, location_constraint=None):
        self.buckets.add(bucket)
        self.calls.append(("create", bucket, location_constraint))

    def put_versioning(self, bucket):
        self.calls.append(("versioning", bucket))

    def put_lock_config(self, bucket, days):
        self.calls.append(("lock", bucket, days))


BASE = ["check", "--bucket", "evidence-bucket", "--region", "signing-region", "--endpoint-url", "https://s3.example.invalid",
        "--min-retention-days", "3650"]


def run(argv, store):
    lines = []
    code = c.main(argv, s3=store, out=lines.append)
    return code, "\n".join(lines)


class CheckTest(unittest.TestCase):
    def test_a_compliance_store_meets_the_rules(self):
        store = FakeStore()
        code, out = run(BASE + ["--kms-key-id", "key-1"], store)
        self.assertEqual(code, 0, out)
        self.assertIn("meets the evidence rules", out)
        self.assertNotIn("fail ", out)
        # Only probe keys are written.
        self.assertTrue(all(k.startswith(c.PROBE_PREFIX) for k in store.objects))

    def test_without_a_kms_key_the_production_gap_is_named(self):
        code, out = run(BASE, FakeStore())
        self.assertEqual(code, 0, out)
        self.assertIn("not-checked  sse-kms", out)
        self.assertIn("EVIDENCE_S3_KMS_KEY_ID", out)

    def test_a_governance_only_store_fails(self):
        code, out = run(BASE, FakeStore(lock="GOVERNANCE"))
        self.assertEqual(code, 1)
        for cid in ("default-retention-compliance", "put-with-compliance-retention", "delete-version-bypass-refused"):
            self.assertIn(f"fail         {cid}", out)
        self.assertIn("does NOT meet", out)
        self.assertIn("Evidence storage", out)

    def test_a_bucket_without_object_lock_fails(self):
        code, out = run(BASE, FakeStore(lock=None))
        self.assertEqual(code, 1)
        self.assertIn("fail         object-lock-enabled", out)
        self.assertIn("fail         delete-version-refused", out)

    def test_a_short_default_retention_fails(self):
        code, out = run(BASE, FakeStore(days=30))
        self.assertEqual(code, 1)
        self.assertIn("fail         default-retention-period", out)

    def test_a_store_ignoring_if_none_match_fails(self):
        code, out = run(BASE, FakeStore(conditional=False))
        self.assertEqual(code, 1)
        self.assertIn("fail         conditional-create", out)

    def test_a_store_ignoring_checksums_fails(self):
        code, out = run(BASE, FakeStore(checksums=False))
        self.assertEqual(code, 1)
        self.assertIn("fail         checksum-enforced", out)

    def test_a_store_without_versioning_fails(self):
        code, out = run(BASE, FakeStore(versioning=False))
        self.assertEqual(code, 1)
        self.assertIn("fail         versioning-enabled", out)

    def test_a_store_that_drops_per_object_retention_fails(self):
        code, out = run(BASE, FakeStore(retention_honoured=False))
        self.assertEqual(code, 1)
        self.assertIn("fail         put-with-compliance-retention", out)

    def test_a_kms_key_the_store_ignores_fails(self):
        code, out = run(BASE + ["--kms-key-id", "key-1"], FakeStore(kms=False))
        self.assertEqual(code, 1)
        self.assertIn("fail         sse-kms", out)

    def test_json_report(self):
        code, out = run(BASE + ["--json", "--kms-key-id", "key-1"], FakeStore())
        self.assertEqual(code, 0)
        report = json.loads(out)
        self.assertTrue(report["meets_evidence_rules"])
        self.assertTrue(report["meets_production_settings"])
        self.assertEqual(report["checks"]["shorten-retention-refused"]["result"], "pass")

    def test_only_conditional_write_for_a_state_bucket(self):
        code, out = run(BASE + ["--only", "conditional-create"], FakeStore())
        self.assertEqual(code, 0, out)
        self.assertIn("partial check", out)
        code, out = run(BASE + ["--only", "conditional-create"], FakeStore(conditional=False))
        self.assertEqual(code, 1)

    def test_usage_errors(self):
        self.assertEqual(run(BASE + ["--only", "made-up"], FakeStore())[0], 2)
        self.assertEqual(run(["check", "--bucket", "Bad_Name", "--region", "r", "--min-retention-days", "1"], FakeStore())[0], 2)
        self.assertEqual(run(["check", "--bucket", "evidence-bucket", "--region", "r", "--endpoint-url", "http://plain.invalid",
                              "--min-retention-days", "1"], FakeStore())[0], 2)
        self.assertEqual(run(["check", "--bucket", "evidence-bucket", "--region", "r"], FakeStore())[0], 2)


class CreateTest(unittest.TestCase):
    def test_creates_with_lock_versioning_and_compliance_default(self):
        store = FakeStore()
        code, out = run(["create", "--bucket", "new-evidence", "--region", "r", "--retention-days", "3650",
                         "--location-constraint", "loc"], store)
        self.assertEqual(code, 0, out)
        self.assertIn(("create", "new-evidence", "loc"), store.calls)
        self.assertIn(("versioning", "new-evidence"), store.calls)
        self.assertIn(("lock", "new-evidence", 3650), store.calls)

    def test_refuses_an_existing_bucket(self):
        code, out = run(["create", "--bucket", "evidence-bucket", "--region", "r", "--retention-days", "1"], FakeStore())
        self.assertEqual(code, 1)
        self.assertIn("exists", out)


class AwsCliTest(unittest.TestCase):
    """The command lines the real implementation builds (no aws command is run)."""

    def test_command_lines_carry_no_credential_and_use_the_endpoint(self):
        s3 = c.AwsCliS3("signing-region", "https://s3.example.invalid", aws="/nonexistent/aws")
        seen = []

        def fake_run(args):
            seen.append(args)
            return {"VersionId": "v1"}
        s3._run = fake_run
        try:
            until = datetime.datetime(2030, 1, 1, tzinfo=datetime.timezone.utc)
            s3.put("b", "k", b"x", mode="COMPLIANCE", retain_until=until, checksum_b64="Y2hlY2s=", if_none_match=True, kms_key_id="key-1")
            s3.put_retention("b", "k", "v1", "COMPLIANCE", until, bypass_governance=True)
        finally:
            s3.close()
        self.assertIn("--endpoint-url", s3.base)
        put = seen[0]
        for flag in ("--object-lock-mode", "--if-none-match", "--checksum-sha256", "--ssekms-key-id"):
            self.assertIn(flag, put)
        self.assertIn("2030-01-01T00:00:00Z", put)
        self.assertIn("--bypass-governance-retention", seen[1])
        joined = " ".join(" ".join(a) for a in seen)
        self.assertNotIn("AWS_SECRET", joined)


if __name__ == "__main__":
    unittest.main(verbosity=1)
