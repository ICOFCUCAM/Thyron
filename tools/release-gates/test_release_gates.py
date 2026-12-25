#!/usr/bin/env python3
"""Tests for the release-gate runner.  python3 -I tools/release-gates/test_release_gates.py"""
import contextlib
import copy
import datetime as dt
import hashlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import release_gates as rg  # noqa: E402

REPO = os.path.dirname(os.path.dirname(HERE))
COMMIT = "a" * 40
OTHER_COMMIT = "b" * 40
NOW = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)


def day(offset):
    """A date relative to now (suites run during the tests record the real time)."""
    return (NOW + dt.timedelta(days=offset)).strftime("%Y-%m-%d")


COMMIT_DATE = (NOW - dt.timedelta(days=10)).strftime("%Y-%m-%dT%H:%M:%SZ")
AT = (NOW + dt.timedelta(minutes=2)).strftime("%Y-%m-%dT%H:%M:%SZ")
RELEASE = "1.0.0"
PY = sys.executable

BASE_CONFIG = {
    "format": "thyron.release-gates/1",
    "defaults": {"max_age_days": 30, "must_postdate_commit": True},
    "roles": {"security_lead": "Security lead", "legal_counsel": "Legal counsel", "engineering_lead": "Engineering lead",
              "integration_lead": "Integration lead"},
    "suites": {
        "good": {"title": "A passing suite", "steps": [[PY, "-c", "print('ok   one'); print('ok   two'); print('all passed')"]],
                 "count": {"ok_line": "^ok   ", "fail_line": "^FAIL "}, "success_marker": "^all passed$", "min_ok": 2},
        "bad": {"title": "A failing suite", "steps": [[PY, "-c", "import sys; print('ok   one'); print('FAIL two'); sys.exit(1)"]],
                "count": {"ok_line": "^ok   ", "fail_line": "^FAIL "}, "success_marker": "^all passed$", "min_ok": 1},
    },
    "evidence": {
        "security-assessment": {"title": "Security assessment", "kind": "signoff", "per": "release",
                                "approver_roles": ["security_lead"], "separate_preparer": True,
                                "measurements": [{"name": "unresolved_critical_findings", "op": "==", "value": 0}]},
        "legal": {"title": "Legal assessment", "kind": "signoff", "per": "jurisdiction", "approver_roles": ["legal_counsel"],
                  "must_postdate_commit": False, "max_age_days": 90, "min_documents": 1},
        "permissions": {"title": "Platform permissions", "kind": "signoff", "per": "platform_jurisdiction",
                        "approver_roles": ["integration_lead"], "must_postdate_commit": False},
        "dr": {"title": "DR drill", "kind": "measurement", "per": "release", "approver_roles": ["engineering_lead"],
               "must_postdate_commit": False, "max_age_days": 183,
               "measurements": [{"name": "measured_rto_minutes", "op": "<=", "value": 240},
                                {"name": "restore_verified", "op": "==", "value": True}]},
    },
    "gates": [
        {"id": "G-A", "title": "Good suite gate", "requires": [{"suite": "good", "require_output": ["^ok   two$"]}]},
        {"id": "G-B", "title": "Bad suite gate", "requires": [{"suite": "bad"}]},
        {"id": "G-S", "title": "Security", "requires": [{"evidence": "security-assessment"}]},
        {"id": "G-L", "title": "Legal per jurisdiction", "requires": [{"evidence": "legal"}]},
        {"id": "G-P", "title": "Permissions per platform and jurisdiction", "requires": [{"evidence": "permissions"}]},
        {"id": "G-D", "title": "DR", "requires": [{"evidence": "dr"}]},
        {"id": "G-Z", "title": "Depends on A and S", "requires": [{"gate": "G-A"}, {"gate": "G-S"}]},
    ],
}


def load(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def save(obj, path):
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f)


def text(path, mode="r"):
    with open(path, mode) as f:
        return f.read()


def security_record(**over):
    r = {"format": "thyron.release-evidence/1", "evidence": "security-assessment", "release": RELEASE, "scope": {},
         "outcome": "passed", "date": day(-5), "reference": "PT-2026-014",
         "approver": {"name": "A. Approver", "role": "security_lead"},
         "prepared_by": {"name": "P. Tester", "role": "independent_assessor"},
         "measurements": {"unresolved_critical_findings": 0}}
    r.update(over)
    return r


class RunnerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp(prefix="thyron-gates-test-")
        self.evidence = os.path.join(self.tmp, "evidence")
        self.release_dir = os.path.join(self.evidence, RELEASE)
        os.makedirs(os.path.join(self.release_dir, "records"))
        self.out = os.path.join(self.tmp, "out")
        self.cfg = copy.deepcopy(BASE_CONFIG)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    # -- helpers
    def write_config(self):
        path = os.path.join(self.tmp, "gates.json")
        with open(path, "w") as f:
            json.dump(self.cfg, f)
        return path

    def record(self, name, rec):
        with open(os.path.join(self.release_dir, "records", name), "w") as f:
            json.dump(rec, f)

    def document(self, rel, content=b"report body"):
        p = os.path.join(self.release_dir, rel)
        os.makedirs(os.path.dirname(p), exist_ok=True)
        with open(p, "wb") as f:
            f.write(content)
        return {"path": rel, "sha256": hashlib.sha256(content).hexdigest()}

    def run_gates(self, *extra, jurisdictions="US,GH", platforms="facebook", commit=COMMIT, gates=None, evidence=None):
        args = ["--release", RELEASE, "--gates", gates or self.write_config(), "--repo", REPO,
                "--evidence-dir", evidence or self.evidence, "--out", self.out,
                "--commit", commit, "--commit-date", COMMIT_DATE, "--at", AT]
        if jurisdictions is not None:
            args += ["--jurisdictions", jurisdictions]
        if platforms is not None:
            args += ["--platforms", platforms]
        args += list(extra)
        err, out = io.StringIO(), io.StringIO()
        with contextlib.redirect_stderr(err), contextlib.redirect_stdout(out):
            code = rg.main(args)
        self.stderr = err.getvalue()
        rep = None
        jpath = os.path.join(self.out, "release-readiness.json")
        if code in (0, 1):
            with open(jpath) as f:
                rep = json.load(f)
        return code, rep

    def gate(self, rep, gid):
        return next(g for g in rep["gates"] if g["id"] == gid)

    def reasons(self, rep, gid):
        return " | ".join(r for q in self.gate(rep, gid)["requirements"] for r in q["reasons"])

    # -- the committed repository state
    def test_real_gates_without_evidence_pass_nothing(self):
        """With the real gate definitions and no evidence, every gate reports missing evidence."""
        code, rep = self.run_gates(gates=os.path.join(HERE, "gates.json"))
        self.assertEqual(code, 1)
        self.assertEqual(rep["overall"], "not_ready")
        self.assertEqual(rep["summary"]["passed"], 0)
        self.assertTrue(all(g["status"] == "missing_evidence" for g in rep["gates"]), [g["status"] for g in rep["gates"]])
        self.assertEqual(len(rep["gates"]), 12)

    def test_real_gate_definitions_cover_section_9(self):
        cfg = rg.load_config(os.path.join(HERE, "gates.json"))
        ids = [g["id"] for g in cfg["gates"]]
        self.assertEqual(ids, [f"G-{i:02d}" for i in range(1, 13)])
        legal = cfg["evidence"]["legal-compliance-assessment"]
        self.assertEqual(legal["per"], "jurisdiction")
        self.assertEqual(cfg["evidence"]["platform-permissions"]["per"], "platform_jurisdiction")
        # Nothing country-specific in the gate definitions.
        gates_text = text(os.path.join(HERE, "gates.json"))
        self.assertNotRegex(gates_text, r'"(US|GH|UG|GB|FR|NO)"')

    # -- Ghana, the candidate second launch country (M14)
    def test_scope_example_takes_platforms_from_the_country_files(self):
        """The US+GH scope example offers, per country, every platform its national configuration does not mark unavailable."""
        scope = load(os.path.join(HERE, "templates", "scope.example.json"))
        self.assertEqual(scope["jurisdictions"], ["US", "GH"])
        for code in scope["jurisdictions"]:
            country = load(os.path.join(REPO, "tools", "pilot", "countries", f"{code.lower()}.json"))
            offered = [p["platform"] for p in country["platform_availability"] if p["status"] != "unavailable"]
            self.assertEqual(sorted(scope["platforms"][code]), sorted(offered), code)
        jur, platforms = rg.parse_scope(None, None, os.path.join(HERE, "templates", "scope.example.json"))
        self.assertEqual(jur, ["US", "GH"])
        self.assertNotIn("tiktok", platforms["GH"])

    def ghana_blank_records(self):
        rdir = os.path.join(HERE, "templates", "gh", "records")
        names = sorted(n for n in os.listdir(rdir) if n.endswith(".json"))
        for n in names:
            rec = load(os.path.join(rdir, n))
            self.assertEqual(rec["format"], rg.EVIDENCE_FORMAT, n)
            rec["release"] = RELEASE  # as if copied into the release folder, still unsigned
            self.record(n, rec)
        return names

    def test_ghana_blank_records_are_never_signed(self):
        rdir = os.path.join(HERE, "templates", "gh", "records")
        for n in os.listdir(rdir):
            rec = load(os.path.join(rdir, n))
            for field in ("approver", "prepared_by", "outcome", "date", "reference"):
                self.assertIsNone(rec[field], f"{n}: {field} must stay blank in the template")
            self.assertEqual(rec["documents"], [], n)
            scope = rec["scope"]
            self.assertEqual(scope.get("jurisdiction") or scope.get("jurisdictions"), "GH" if "jurisdiction" in scope else ["GH"], n)

    def test_ghana_blank_records_report_missing_evidence(self):
        """With the real gates, the US+GH scope example and Ghana's blank records, no Ghana gate passes."""
        names = self.ghana_blank_records()
        self.assertEqual(len(names), 7)
        code, rep = self.run_gates("--scope", os.path.join(HERE, "templates", "scope.example.json"),
                                   gates=os.path.join(HERE, "gates.json"), jurisdictions=None, platforms=None)
        self.assertEqual(code, 1)
        self.assertEqual(rep["overall"], "not_ready")
        self.assertEqual(rep["summary"]["passed"], 0)
        self.assertEqual(rep["jurisdictions"], ["US", "GH"])
        for gid, eid in (("G-04", "platform-permissions"), ("G-06", "legal-compliance-assessment"), ("G-10", "monitoring-operational")):
            g = self.gate(rep, gid)
            self.assertEqual(g["status"], "missing_evidence", gid)
            gh_units = [q for q in g["requirements"] if q.get("id") == eid and q["unit"].endswith("GH")]
            self.assertTrue(gh_units, gid)
            for q in gh_units:
                self.assertEqual(q["status"], "missing_evidence", (gid, q["unit"]))
                text_ = " ".join(q["reasons"])
                self.assertIn("invalid: no approver", text_)
                self.assertIn("invalid: outcome must be passed or failed", text_)
            us_units = [q for q in g["requirements"] if q.get("id") == eid and q["unit"].endswith("US")]
            for q in us_units:
                self.assertEqual(q["status"], "missing_evidence")
                self.assertIn("record for", " ".join(q["reasons"]))
        g4 = self.gate(rep, "G-04")
        self.assertEqual(sorted(q["unit"] for q in g4["requirements"] if q["unit"].endswith(":GH")),
                         sorted(f"{p}:GH" for p in ["facebook", "instagram", "x", "linkedin", "youtube"]))
        self.assertEqual(self.gate(rep, "G-12")["status"], "missing_evidence")

    def test_ghana_record_signed_by_a_non_lawyer_still_does_not_pass(self):
        self.ghana_blank_records()
        path = os.path.join(self.release_dir, "records", "legal-compliance-assessment.GH.json")
        rec = load(path)
        rec.update({"outcome": "passed", "date": day(-1), "reference": "LEGAL-GH-TEST",
                    "approver": {"name": "Somebody", "role": "compliance_officer"}, "documents": [self.document("documents/gh.pdf")]})
        save(rec, path)
        _, rep = self.run_gates("--scope", os.path.join(HERE, "templates", "scope.example.json"),
                                gates=os.path.join(HERE, "gates.json"), jurisdictions=None, platforms=None)
        gh = next(q for q in self.gate(rep, "G-06")["requirements"] if q["unit"] == "GH")
        self.assertEqual(gh["status"], "missing_evidence")
        self.assertIn("may not sign this", " ".join(gh["reasons"]))

    # -- Uganda, the first launch country chosen by the owner (D-32; M18)
    def test_uganda_scope_example_takes_platforms_from_the_country_file(self):
        """The Uganda scope example offers every platform ug.json does not mark unavailable (Facebook is unavailable there)."""
        path = os.path.join(HERE, "templates", "scope-ug.example.json")
        scope = load(path)
        self.assertEqual(scope["jurisdictions"], ["UG"])
        country = load(os.path.join(REPO, "tools", "pilot", "countries", "ug.json"))
        offered = [p["platform"] for p in country["platform_availability"] if p["status"] != "unavailable"]
        self.assertEqual(sorted(scope["platforms"]["UG"]), sorted(offered))
        jur, platforms = rg.parse_scope(None, None, path)
        self.assertEqual(jur, ["UG"])
        self.assertNotIn("facebook", platforms["UG"])

    def uganda_blank_records(self):
        rdir = os.path.join(HERE, "templates", "ug", "records")
        names = sorted(n for n in os.listdir(rdir) if n.endswith(".json"))
        for n in names:
            rec = load(os.path.join(rdir, n))
            self.assertEqual(rec["format"], rg.EVIDENCE_FORMAT, n)
            rec["release"] = RELEASE  # as if copied into the release folder, still unsigned
            self.record(n, rec)
        return names

    def test_uganda_blank_records_are_never_signed(self):
        rdir = os.path.join(HERE, "templates", "ug", "records")
        for n in os.listdir(rdir):
            rec = load(os.path.join(rdir, n))
            for field in ("approver", "prepared_by", "outcome", "date", "reference"):
                self.assertIsNone(rec[field], f"{n}: {field} must stay blank in the template")
            self.assertEqual(rec["documents"], [], n)
            scope = rec["scope"]
            self.assertEqual(scope.get("jurisdiction") or scope.get("jurisdictions"), "UG" if "jurisdiction" in scope else ["UG"], n)

    def test_uganda_blank_records_report_missing_evidence(self):
        """With the real gates, the Uganda scope example and Uganda's blank records, no gate passes."""
        names = self.uganda_blank_records()
        self.assertEqual(len(names), 8)
        code, rep = self.run_gates("--scope", os.path.join(HERE, "templates", "scope-ug.example.json"),
                                   gates=os.path.join(HERE, "gates.json"), jurisdictions=None, platforms=None)
        self.assertEqual(code, 1)
        self.assertEqual(rep["overall"], "not_ready")
        self.assertEqual(rep["summary"]["passed"], 0)
        self.assertEqual(rep["jurisdictions"], ["UG"])
        for gid, eid in (("G-04", "platform-permissions"), ("G-06", "legal-compliance-assessment"), ("G-08", "dr-drill"), ("G-10", "monitoring-operational")):
            g = self.gate(rep, gid)
            self.assertEqual(g["status"], "missing_evidence", gid)
            units = [q for q in g["requirements"] if q.get("id") == eid]
            self.assertTrue(units and all(q["unit"].endswith("UG") for q in units), gid)
            for q in units:
                self.assertEqual(q["status"], "missing_evidence", (gid, q["unit"]))
                self.assertIn("invalid: no approver", " ".join(q["reasons"]))
        g4 = self.gate(rep, "G-04")
        self.assertEqual(sorted(q["unit"] for q in g4["requirements"] if q.get("id") == "platform-permissions"),
                         sorted(f"{p}:UG" for p in ["instagram", "x", "linkedin", "tiktok", "youtube"]))
        self.assertEqual(self.gate(rep, "G-12")["status"], "missing_evidence")

    def test_uganda_record_signed_by_a_non_lawyer_still_does_not_pass(self):
        self.uganda_blank_records()
        path = os.path.join(self.release_dir, "records", "legal-compliance-assessment.UG.json")
        rec = load(path)
        rec.update({"outcome": "passed", "date": day(-1), "reference": "LEGAL-UG-TEST",
                    "approver": {"name": "Somebody", "role": "compliance_officer"}, "documents": [self.document("documents/ug.pdf")]})
        save(rec, path)
        _, rep = self.run_gates("--scope", os.path.join(HERE, "templates", "scope-ug.example.json"),
                                gates=os.path.join(HERE, "gates.json"), jurisdictions=None, platforms=None)
        ug = next(q for q in self.gate(rep, "G-06")["requirements"] if q["unit"] == "UG")
        self.assertEqual(ug["status"], "missing_evidence")
        self.assertIn("may not sign this", " ".join(ug["reasons"]))

    def test_no_country_is_a_default_of_the_runner(self):
        """Uganda being the first launch country makes it no default: without a scope the runner names no country."""
        src = text(os.path.join(HERE, "release_gates.py"))
        self.assertNotRegex(src, r'["\'](US|GH|UG)["\']')

    # -- missing evidence
    def test_gate_with_missing_evidence(self):
        code, rep = self.run_gates()
        self.assertEqual(code, 1)
        g = self.gate(rep, "G-S")
        self.assertEqual(g["status"], "missing_evidence")
        self.assertIn("no signoff record for this release", self.reasons(rep, "G-S"))
        self.assertEqual(self.gate(rep, "G-A")["status"], "missing_evidence")
        self.assertIn("no recorded result", self.reasons(rep, "G-A"))

    # -- suites
    def test_passing_suite_passes_with_evidence(self):
        code, rep = self.run_gates("--run", "good")
        g = self.gate(rep, "G-A")
        self.assertEqual(g["status"], "passed", self.reasons(rep, "G-A"))
        files = g["requirements"][0]["evidence_files"]
        self.assertEqual({f["path"] for f in files}, {"suites/good.json", "suites/good.log"})
        self.assertEqual(code, 1)  # other gates still lack evidence

    def test_failed_suite(self):
        code, rep = self.run_gates("--run", "bad")
        self.assertEqual(self.gate(rep, "G-B")["status"], "failed")
        why = self.reasons(rep, "G-B")
        self.assertIn("exit status 1", why)
        self.assertIn("1 failed check(s)", why)
        self.assertIn("success line is missing", why)

    def test_suite_missing_required_output_fails(self):
        self.cfg["gates"][0]["requires"][0]["require_output"] = ["^ok   three$"]
        _, rep = self.run_gates("--run", "good")
        self.assertEqual(self.gate(rep, "G-A")["status"], "failed")
        self.assertIn("expected output not found", self.reasons(rep, "G-A"))

    def test_suite_result_for_another_commit_is_stale(self):
        self.run_gates("--run", "good", commit=OTHER_COMMIT)
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-A")["status"], "missing_evidence")
        self.assertIn("stale: result was recorded for commit", self.reasons(rep, "G-A"))

    def test_suite_result_older_than_commit_date_is_stale(self):
        self.run_gates("--run", "good")
        path = os.path.join(self.release_dir, "suites", "good.json")
        r = load(path)
        r["finished_at"] = day(-19) + "T00:00:00Z"
        save(r, path)
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-A")["status"], "missing_evidence")
        self.assertIn("before the candidate's commit date", self.reasons(rep, "G-A"))

    def test_suite_counts_are_taken_from_the_log_not_the_record(self):
        self.run_gates("--run", "bad")
        path = os.path.join(self.release_dir, "suites", "bad.json")
        r = load(path)
        r.update(exit_code=0, failed_count=0, ok_count=99)
        save(r, path)
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-B")["status"], "failed")
        self.assertIn("1 failed check(s)", self.reasons(rep, "G-B"))

    def test_tampered_suite_log_is_not_evidence(self):
        self.run_gates("--run", "good")
        with open(os.path.join(self.release_dir, "suites", "good.log"), "a") as f:
            f.write("ok   added later\n")
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-A")["status"], "missing_evidence")
        self.assertIn("does not match the SHA-256", self.reasons(rep, "G-A"))

    # -- sign-offs
    def test_valid_signoff_passes(self):
        self.record("security.json", security_record())
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-S")["status"], "passed", self.reasons(rep, "G-S"))
        self.assertIn("approved by A. Approver (security_lead)", self.reasons(rep, "G-S"))

    def test_signoff_missing_its_approver(self):
        rec = security_record()
        del rec["approver"]
        self.record("security.json", rec)
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-S")["status"], "missing_evidence")
        self.assertIn("no approver", self.reasons(rep, "G-S"))

    def test_signoff_with_blank_approver_name(self):
        self.record("security.json", security_record(approver={"name": "  ", "role": "security_lead"}))
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-S")["status"], "missing_evidence")
        self.assertIn("no approver", self.reasons(rep, "G-S"))

    def test_signoff_by_a_role_not_allowed(self):
        self.record("security.json", security_record(approver={"name": "A. Approver", "role": "legal_counsel"}))
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-S")["status"], "missing_evidence")
        self.assertIn("may not sign this", self.reasons(rep, "G-S"))

    def test_approver_who_prepared_the_evidence(self):
        self.record("security.json", security_record(prepared_by={"name": "a. approver", "role": "security_lead"}))
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-S")["status"], "missing_evidence")
        self.assertIn("a second person must approve", self.reasons(rep, "G-S"))

    def test_stale_record_older_than_commit_date(self):
        self.record("security.json", security_record(date=day(-19)))
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-S")["status"], "missing_evidence")
        self.assertIn(f"stale: dated {day(-19)}, before the candidate's commit date", self.reasons(rep, "G-S"))

    def test_stale_record_older_than_maximum_age(self):
        doc = self.document("documents/legal-us.pdf")
        self.record("legal-us.json", {"format": "thyron.release-evidence/1", "evidence": "legal", "release": RELEASE,
                                      "scope": {"jurisdiction": "US"}, "outcome": "passed", "date": day(-140),
                                      "reference": "LEG-1", "approver": {"name": "Counsel", "role": "legal_counsel"},
                                      "documents": [doc]})
        _, rep = self.run_gates(jurisdictions="US")
        self.assertEqual(self.gate(rep, "G-L")["status"], "missing_evidence")
        self.assertIn("more than 90 days ago", self.reasons(rep, "G-L"))
        # A shorter maximum age given on the command line applies to every item.
        self.record("security.json", security_record())
        _, rep = self.run_gates("--max-age-days", "2", jurisdictions="US")
        self.assertIn("more than 2 days ago", self.reasons(rep, "G-S"))

    def test_failed_outcome_and_threshold(self):
        self.record("security.json", security_record(measurements={"unresolved_critical_findings": 2}))
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-S")["status"], "failed")
        self.assertIn("unresolved_critical_findings = 2, required == 0", self.reasons(rep, "G-S"))
        self.record("security.json", security_record(outcome="failed"))
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-S")["status"], "failed")

    def test_missing_measurement_is_missing_evidence(self):
        self.record("security.json", security_record(measurements={}))
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-S")["status"], "missing_evidence")
        self.assertIn("measurement unresolved_critical_findings is missing", self.reasons(rep, "G-S"))

    def test_most_recent_record_decides(self):
        self.record("security-1.json", security_record(date=day(-8)))
        self.record("security-2.json", security_record(date=day(-4), outcome="failed"))
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-S")["status"], "failed")
        self.assertIn("superseded by a more recent record", self.reasons(rep, "G-S"))

    def test_record_for_another_release(self):
        self.record("security.json", security_record(release="0.9.0"))
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-S")["status"], "missing_evidence")
        self.assertIn("recorded for release '0.9.0'", self.reasons(rep, "G-S"))

    # -- per jurisdiction and platform
    def legal(self, scope, name):
        doc = self.document(f"documents/{name}.pdf", name.encode())
        self.record(f"{name}.json", {"format": "thyron.release-evidence/1", "evidence": "legal", "release": RELEASE,
                                     "scope": scope, "outcome": "passed", "date": day(-30), "reference": name,
                                     "approver": {"name": "Counsel", "role": "legal_counsel"}, "documents": [doc]})

    def test_legal_gate_needs_one_record_per_jurisdiction(self):
        self.legal({"jurisdiction": "US"}, "legal-us")
        _, rep = self.run_gates(jurisdictions="US,GH")
        g = self.gate(rep, "G-L")
        self.assertEqual(g["status"], "missing_evidence")
        by_unit = {q["unit"]: q["status"] for q in g["requirements"]}
        self.assertEqual(by_unit, {"US": "passed", "GH": "missing_evidence"})
        self.legal({"jurisdiction": "GH"}, "legal-gh")
        _, rep = self.run_gates(jurisdictions="US,GH")
        self.assertEqual(self.gate(rep, "G-L")["status"], "passed", self.reasons(rep, "G-L"))

    def test_document_hash_mismatch(self):
        self.legal({"jurisdiction": "US"}, "legal-us")
        with open(os.path.join(self.release_dir, "documents", "legal-us.pdf"), "wb") as f:
            f.write(b"changed")
        _, rep = self.run_gates(jurisdictions="US")
        self.assertEqual(self.gate(rep, "G-L")["status"], "missing_evidence")
        self.assertIn("does not match its SHA-256", self.reasons(rep, "G-L"))

    def test_document_outside_release_folder_refused(self):
        self.record("legal-us.json", {"format": "thyron.release-evidence/1", "evidence": "legal", "release": RELEASE,
                                      "scope": {"jurisdiction": "US"}, "outcome": "passed", "date": day(-30),
                                      "reference": "x", "approver": {"name": "Counsel", "role": "legal_counsel"},
                                      "documents": [{"path": "../../etc/passwd", "sha256": "0" * 64}]})
        _, rep = self.run_gates(jurisdictions="US")
        self.assertIn("must be relative and inside the release folder", self.reasons(rep, "G-L"))

    def permission(self, platform, jurisdictions, name):
        self.record(f"{name}.json", {"format": "thyron.release-evidence/1", "evidence": "permissions", "release": RELEASE,
                                     "scope": {"platform": platform, "jurisdictions": jurisdictions}, "outcome": "passed",
                                     "date": day(-2), "reference": name,
                                     "approver": {"name": "Integrator", "role": "integration_lead"}})

    def test_platform_permissions_per_platform_and_country(self):
        scope = os.path.join(self.tmp, "scope.json")
        save({"jurisdictions": ["US", "GH"], "platforms": {"US": ["facebook", "x"], "GH": ["facebook"]}}, scope)
        self.permission("facebook", ["US", "GH"], "perm-facebook")
        _, rep = self.run_gates("--scope", scope, jurisdictions=None, platforms=None)
        g = self.gate(rep, "G-P")
        self.assertEqual({q["unit"]: q["status"] for q in g["requirements"]},
                         {"facebook:US": "passed", "x:US": "missing_evidence", "facebook:GH": "passed"})
        self.permission("x", ["US"], "perm-x")
        _, rep = self.run_gates("--scope", scope, jurisdictions=None, platforms=None)
        self.assertEqual(self.gate(rep, "G-P")["status"], "passed")

    def test_no_platforms_declared_is_missing_evidence_not_a_pass(self):
        _, rep = self.run_gates(platforms=None)
        g = self.gate(rep, "G-P")
        self.assertEqual(g["status"], "missing_evidence")
        self.assertIn("no platforms are declared for US", self.reasons(rep, "G-P"))

    # -- measurements
    def test_dr_drill_thresholds(self):
        base = {"format": "thyron.release-evidence/1", "evidence": "dr", "release": RELEASE, "scope": {}, "outcome": "passed",
                "date": day(-49), "reference": "DR-7", "approver": {"name": "Lead", "role": "engineering_lead"},
                "measurements": {"measured_rto_minutes": 300, "restore_verified": True}}
        self.record("dr.json", base)
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-D")["status"], "failed")
        self.assertIn("measured_rto_minutes = 300, required <= 240", self.reasons(rep, "G-D"))
        base["measurements"] = {"measured_rto_minutes": 95, "restore_verified": "yes"}
        self.record("dr.json", base)
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-D")["status"], "missing_evidence")
        base["measurements"] = {"measured_rto_minutes": 95, "restore_verified": True}
        self.record("dr.json", base)
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-D")["status"], "passed")

    # -- gate dependencies and readiness
    def test_dependent_gate_and_ready(self):
        self.record("security.json", security_record())
        _, rep = self.run_gates("--run", "good")
        self.assertEqual(self.gate(rep, "G-Z")["status"], "passed")
        # Everything passing: drop the failing and the not-yet-evidenced gates.
        self.cfg["gates"] = [g for g in self.cfg["gates"] if g["id"] in ("G-A", "G-S", "G-Z")]
        code, rep = self.run_gates()
        self.assertEqual(code, 0)
        self.assertEqual(rep["overall"], "ready")
        md = text(os.path.join(self.out, "release-readiness.md"))
        self.assertIn("Overall: **ready**", md)

    def test_report_is_deterministic(self):
        self.record("security.json", security_record())
        self.run_gates()
        first = text(os.path.join(self.out, "release-readiness.json"), "rb")
        self.run_gates()
        self.assertEqual(first, text(os.path.join(self.out, "release-readiness.json"), "rb"))

    # -- configuration and usage errors
    def test_gate_without_requirements_is_refused(self):
        self.cfg["gates"].append({"id": "G-E", "title": "Empty", "requires": []})
        code, _ = self.run_gates()
        self.assertEqual(code, 2)
        self.assertIn("cannot pass on nothing", self.stderr)

    def test_suite_with_zero_minimum_is_refused(self):
        self.cfg["suites"]["good"]["min_ok"] = 0
        code, _ = self.run_gates()
        self.assertEqual(code, 2)

    def test_jurisdictions_are_required(self):
        code, _ = self.run_gates(jurisdictions=None)
        self.assertEqual(code, 2)
        self.assertIn("launch jurisdictions", self.stderr)

    def test_bad_jurisdiction_code(self):
        code, _ = self.run_gates(jurisdictions="usa")
        self.assertEqual(code, 2)

    def test_unknown_suite_to_run(self):
        code, _ = self.run_gates("--run", "nope")
        self.assertEqual(code, 2)


# ----------------------------------------------------------------- external penetration tests (M15)
import pentest_register as pr  # noqa: E402


def pt_test(tid="PT-2026-01", ended=-20, release="1.0.0-rc.1", **over):
    t = {"id": tid, "provider": "Example testing firm", "independent": True, "deployment_models": ["shared_cloud", "sovereign"],
         "release": release, "started_at": day(ended - 5), "ended_at": day(ended),
         "report": {"reference": f"{tid}-REPORT", "sha256": "e" * 64}, "retest_of": None}
    t.update(over)
    return t


def finding(n, severity="high", reported=-20, status="open", test="PT-2026-01", **over):
    f = {"id": f"{test}-F{n:02d}", "test": test, "title": f"Finding {n}", "severity": severity, "reported_at": day(reported), "status": status}
    f.update(over)
    return f


def register(findings=(), tests=None):
    return {"format": pr.FORMAT, "tests": tests if tests is not None else [pt_test()], "findings": list(findings)}


class PentestRegisterTest(unittest.TestCase):
    def assess(self, reg, release=None):
        self.assertEqual(pr.check(reg, NOW), [])
        return pr.assess(reg, NOW, release)

    def test_states_by_severity_sla(self):
        r = self.assess(register([
            finding(1, "critical", reported=-20),                     # 3 days (NFR-SE-05): past SLA
            finding(2, "high", reported=-10),                         # 14 days: within SLA
            finding(3, "medium", reported=-200),                      # past SLA, but not blocking
            finding(4, "high", reported=-40, status="remediated", remediated_at=day(-5)),    # remediated after its due date
            finding(5, "high", reported=-10, status="remediated", remediated_at=day(-5)),    # awaiting retest
            finding(6, "critical", reported=-60, status="remediated", remediated_at=day(-58)),  # in time, but never retested
            finding(7, "critical", reported=-10, status="verified_closed", remediated_at=day(-8),
                    retest={"test": "PT-2026-01", "verified_at": day(-2), "outcome": "fixed"}),
        ]))
        states = {f["id"][-3:]: f["state"] for f in r["findings"]}
        self.assertEqual(states, {"F01": "past_sla", "F02": "open", "F03": "past_sla", "F04": "past_sla", "F05": "awaiting_retest",
                                  "F06": "retest_overdue", "F07": "resolved"})
        self.assertEqual(sorted(b["id"][-3:] for b in r["blocking"]), ["F01", "F04", "F06"])
        self.assertEqual(r["testing"], [])

    def test_retest_overdue_blocks(self):
        r = self.assess(register([finding(1, "high", reported=-50, status="remediated", remediated_at=day(-45))]))
        self.assertEqual(r["blocking"][0]["state"], "retest_overdue")

    def test_risk_acceptance(self):
        acc = {"approved_by": {"name": "P. Owner", "role": "product_owner"}, "approved_at": day(-30), "expires_at": day(30), "reference": "RISK-1"}
        r = self.assess(register([finding(1, "critical", reported=-60, status="risk_accepted", risk_acceptance=acc)]))
        self.assertEqual((r["findings"][0]["state"], r["blocking"]), ("risk_accepted", []))
        expired = dict(acc, approved_at=day(-90), expires_at=day(-1))
        r = self.assess(register([finding(1, "critical", reported=-60, status="risk_accepted", risk_acceptance=expired)]))
        self.assertEqual(r["blocking"][0]["state"], "past_sla")
        wrong_role = dict(acc, approved_by={"name": "S. Lead", "role": "security_lead"})
        self.assertTrue(any("may be accepted only by product_owner" in p for p in pr.check(register([finding(1, "critical", status="risk_accepted", risk_acceptance=wrong_role)]), NOW)))
        too_long = dict(acc, expires_at=day(400))
        self.assertTrue(any("at most 180 days" in p for p in pr.check(register([finding(1, "critical", status="risk_accepted", risk_acceptance=too_long)]), NOW)))

    def test_cadence_and_major_release(self):
        r = self.assess(register(tests=[pt_test(ended=-400)]))
        self.assertTrue(r["testing"] and "more than 365 days" in r["testing"][0])
        self.assertTrue(self.assess(register(tests=[]))["testing"])
        r = self.assess(register(tests=[pt_test(release="1.4.0")]), release="2.0.0")
        self.assertTrue(any("major release" in t for t in r["testing"]))
        self.assertEqual(self.assess(register(tests=[pt_test(release="2.0.0-rc.1")]), release="2.0.0")["testing"], [])
        self.assertEqual(self.assess(register(tests=[pt_test(release="1.4.0")]), release="1.5.0")["testing"], [])

    def test_invalid_registers(self):
        cases = [
            ({"format": "x"}, "must be a"),
            (register(tests=[pt_test(independent=False)]), "independent"),
            (register(tests=[pt_test(report={"reference": "R"})]), "SHA-256"),
            (register(tests=[pt_test(deployment_models=["somewhere"])]), "deployment_models"),
            (register([finding(1, severity="severe")]), "severity"),
            (register([finding(1, test="PT-2026-09")]), "test must name"),
            (register([finding(1, status="verified_closed", remediated_at=day(-1))]), "retest"),
            (register([finding(1, status="remediated")]), "remediated_at"),
            (register([finding(1), finding(1)]), "listed twice"),
            (register([finding(1, reported=5)]), "future"),
        ]
        for reg, want in cases:
            probs = pr.check(reg, NOW)
            self.assertTrue(any(want in p for p in probs), (want, probs))

    def test_template_is_valid_and_passes_nothing(self):
        reg = load(os.path.join(HERE, "templates", "pentest-findings.template.json"))
        self.assertEqual(pr.check(reg, NOW), [])
        self.assertEqual(pr.assess(reg, NOW)["testing"], ["no independent penetration test is recorded"])

    def test_cli(self):
        tmp = tempfile.mkdtemp()
        try:
            p = os.path.join(tmp, "r.json")
            save(register([finding(1, "critical", reported=-20)]), p)
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(pr.main(["--register", p, "--at", AT]), 1)
            self.assertIn("past_sla", out.getvalue())
            save(register([finding(1, "low", reported=-20)]), p)
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(pr.main(["--register", p, "--at", AT]), 0)
            save({"format": "x"}, p)
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(pr.main(["--register", p]), 2)
        finally:
            shutil.rmtree(tmp)


class PentestGateTest(RunnerTest):
    """The findings register as a gate requirement (G-03 in gates.json)."""

    def setUp(self):
        super().setUp()
        real = load(os.path.join(HERE, "gates.json"))
        self.cfg["findings_registers"] = real["findings_registers"]
        self.cfg["gates"] = [{"id": "G-T", "title": "External penetration tests", "requires": [{"findings_register": "external-penetration-tests"}]}]

    def write_register(self, reg):
        p = os.path.join(self.release_dir, "security", "pentest-findings.json")
        os.makedirs(os.path.dirname(p), exist_ok=True)
        save(reg, p)

    def test_missing_register_is_missing_evidence(self):
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-T")["status"], "missing_evidence")
        self.assertIn("no findings register", self.reasons(rep, "G-T"))

    def test_high_finding_past_sla_blocks_the_release(self):
        self.write_register(register([finding(1, "high", reported=-45), finding(2, "medium", reported=-200)]))
        code, rep = self.run_gates()
        self.assertEqual(code, 1)
        self.assertEqual(self.gate(rep, "G-T")["status"], "failed")
        self.assertIn("PT-2026-01-F01 (high) is past sla", self.reasons(rep, "G-T"))
        self.assertNotIn("F02", self.reasons(rep, "G-T"))

    def test_findings_within_sla_pass_with_the_register_as_evidence(self):
        self.write_register(register([finding(1, "high", reported=-10), finding(2, "medium", reported=-200)]))
        code, rep = self.run_gates()
        self.assertEqual(code, 0)
        req = self.gate(rep, "G-T")["requirements"][0]
        self.assertEqual(req["status"], "passed")
        self.assertEqual(req["evidence_files"][0]["path"], "security/pentest-findings.json")

    def test_overdue_testing_and_invalid_register_are_missing_evidence(self):
        self.write_register(register(tests=[pt_test(ended=-400)]))
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-T")["status"], "missing_evidence")
        self.write_register(register(tests=[pt_test(independent=False)]))
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-T")["status"], "missing_evidence")
        self.assertIn("invalid", self.reasons(rep, "G-T"))

    def test_real_gates_require_the_register_in_g03(self):
        cfg = rg.load_config(os.path.join(HERE, "gates.json"))
        g03 = next(g for g in cfg["gates"] if g["id"] == "G-03")
        self.assertIn({"findings_register": "external-penetration-tests"}, g03["requires"])

    def test_an_opened_empty_register_is_read_by_g03_as_missing_evidence_until_a_test_is_recorded(self):
        gates = os.path.join(HERE, "gates.json")
        with contextlib.redirect_stdout(io.StringIO()) as out:
            self.assertEqual(pr.main(["--init", "--release", RELEASE, "--evidence-dir", self.evidence, "--gates", gates]), 0)
        path = out.getvalue().strip()
        self.assertEqual(path, os.path.join(self.release_dir, "security", "pentest-findings.json"))
        reg = load(path)
        self.assertEqual((reg["tests"], reg["findings"], pr.check(reg, dt.datetime.now(dt.timezone.utc))), ([], [], []))
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-T")["status"], "missing_evidence")
        self.assertIn("no independent penetration test is recorded", self.reasons(rep, "G-T"))
        self.assertNotIn("no findings register", self.reasons(rep, "G-T"))
        # A register is never overwritten; a release must be a semantic version.
        with contextlib.redirect_stderr(io.StringIO()) as err:
            self.assertEqual(pr.main(["--init", "--release", RELEASE, "--evidence-dir", self.evidence, "--gates", gates]), 2)
            self.assertEqual(pr.main(["--init", "--release", "next", "--evidence-dir", self.evidence, "--gates", gates]), 2)
        self.assertIn("never overwritten", err.getvalue())
        # Once the firm's test is recorded with no blocking finding, G-03's register requirement passes.
        reg["tests"] = [pt_test()]
        save(reg, path)
        _, rep = self.run_gates()
        self.assertEqual(self.gate(rep, "G-T")["status"], "passed")

    def test_unknown_register_is_a_configuration_error(self):
        self.cfg["gates"][0]["requires"] = [{"findings_register": "nope"}]
        code, _ = self.run_gates()
        self.assertEqual(code, 2)
        self.assertIn("unknown findings register", self.stderr)


# The runner's own tests are inherited for the helpers only; run them once, in RunnerTest.
for _name in [n for n in vars(RunnerTest) if n.startswith("test")]:
    if _name not in vars(PentestGateTest):
        setattr(PentestGateTest, _name, None)


if __name__ == "__main__":
    unittest.main(verbosity=1)
