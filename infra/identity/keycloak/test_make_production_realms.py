#!/usr/bin/env python3
"""Tests for the production Keycloak realm templates.
python3 -I infra/identity/keycloak/test_make_production_realms.py"""
import contextlib
import io
import json
import os
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import make_production_realms as mpr  # noqa: E402

LOCALES = ["fr", "ar"]


def build(**kw):
    out = mpr.realms(LOCALES, 400, **kw)
    return out["thyron.json"], out["thyron-staff.json"]


def flows(realm):
    return {f["alias"]: f for f in realm["authenticationFlows"]}


def executions(realm, alias):
    return flows(realm)[alias]["authenticationExecutions"]


class ProductionRealms(unittest.TestCase):
    def setUp(self):
        self.customer, self.staff = build()

    def test_no_users_and_https_everywhere(self):
        for r in (self.customer, self.staff):
            self.assertNotIn("users", r)
            self.assertEqual(r["sslRequired"], "all")
            self.assertTrue(r["bruteForceProtected"])
            self.assertFalse(r["permanentLockout"])
            self.assertLessEqual(r["failureFactor"], 5)
            self.assertIn("length(12)", r["passwordPolicy"])

    def test_nothing_from_the_test_site_remains(self):
        text = json.dumps([self.customer, self.staff])
        self.assertNotIn("THYRON_TEST_", text)
        self.assertNotIn("test site", text)
        self.assertNotIn("INITIAL_PASSWORD", text)

    def test_languages_and_event_retention_come_from_the_arguments(self):
        for r in (self.customer, self.staff):
            self.assertEqual(r["supportedLocales"], LOCALES)
            self.assertEqual(r["defaultLocale"], "fr")
            self.assertEqual(r["eventsExpiration"], 400 * 86400)
            self.assertTrue(r["eventsEnabled"] and r["adminEventsEnabled"] and r["adminEventsDetailsEnabled"])
            self.assertIn("jboss-logging", r["eventsListeners"])

    def test_session_lifetimes_follow_nfr_se_10(self):
        self.assertEqual(self.customer["ssoSessionIdleTimeout"], 1800)
        self.assertEqual(self.staff["ssoSessionIdleTimeout"], 900)
        for r in (self.customer, self.staff):
            self.assertEqual(r["ssoSessionMaxLifespan"], 43200)
            self.assertEqual(r["accessTokenLifespan"], 300)
            # Offline sessions are held to the same limits (the applications do not ask for offline_access on Keycloak).
            self.assertTrue(r["offlineSessionMaxLifespanEnabled"])
            self.assertEqual(r["offlineSessionMaxLifespan"], 43200)
            self.assertEqual(r["offlineSessionIdleTimeout"], r["ssoSessionIdleTimeout"])
            self.assertTrue(r["revokeRefreshToken"])
            self.assertEqual(r["refreshTokenMaxReuse"], 0)

    def test_the_browser_flow_is_the_test_sites(self):
        import make_realms as test_site
        site = {f["alias"]: f for f in test_site.realm("x", "x", [], [])["authenticationFlows"]}
        for r in (self.customer, self.staff):
            self.assertEqual(r["browserFlow"], "thyron browser")
            self.assertEqual(flows(r)["thyron browser"], site["thyron browser"])

    def test_staff_sign_in_needs_a_security_key_and_nothing_else(self):
        steps = executions(self.staff, "thyron forms")
        self.assertEqual([(e["authenticator"], e["requirement"]) for e in steps],
                         [("auth-username-password-form", "REQUIRED"), ("webauthn-authenticator", "REQUIRED")])
        self.assertNotIn("auth-otp-form", json.dumps(self.staff["authenticationFlows"]))
        self.assertEqual(self.staff["webAuthnPolicyUserVerificationRequirement"], "required")
        self.assertFalse(self.staff["resetPasswordAllowed"])
        self.assertFalse(self.staff["registrationAllowed"])
        defaults = {a["alias"] for a in self.staff["requiredActions"] if a["defaultAction"]}
        self.assertIn("webauthn-register", defaults)
        self.assertNotIn("CONFIGURE_TOTP", defaults)

    def test_customers_need_a_second_factor_a_code_or_a_key(self):
        steps = executions(self.customer, "thyron forms")
        self.assertEqual(steps[0]["authenticator"], "auth-username-password-form")
        self.assertEqual((steps[1]["flowAlias"], steps[1]["requirement"]), ("thyron second factor", "REQUIRED"))
        second = executions(self.customer, "thyron second factor")
        self.assertEqual({(e["authenticator"], e["requirement"]) for e in second},
                         {("auth-otp-form", "ALTERNATIVE"), ("webauthn-authenticator", "ALTERNATIVE")})
        defaults = {a["alias"] for a in self.customer["requiredActions"] if a["defaultAction"]}
        self.assertIn("CONFIGURE_TOTP", defaults)
        self.assertIn("VERIFY_EMAIL", defaults)

    def test_every_authenticator_names_its_method_with_a_maximum_age(self):
        configs = {c["alias"]: c["config"] for c in self.customer["authenticatorConfig"]}
        expected = {"auth-username-password-form": "pwd", "auth-otp-form": "otp", "webauthn-authenticator": "hwk"}
        for r in (self.customer, self.staff):
            for f in r["authenticationFlows"]:
                for e in f["authenticationExecutions"]:
                    if e.get("authenticator") in expected:
                        cfg = configs[e["authenticatorConfig"]]
                        self.assertEqual(cfg["default.reference.value"], expected[e["authenticator"]])
                        self.assertEqual(cfg["default.reference.maxAge"], str(r["ssoSessionMaxLifespan"]))

    def test_a_password_reset_asks_for_the_second_factor(self):
        self.assertEqual(self.customer["resetCredentialsFlow"], "thyron reset credentials")
        steps = executions(self.customer, "thyron reset credentials")
        order = [e.get("authenticator") or e.get("flowAlias") for e in steps]
        self.assertEqual(order, ["reset-credentials-choose-user", "reset-credential-email", "thyron reset second factor", "reset-password"])
        self.assertTrue(all(e["requirement"] == "REQUIRED" for e in steps))
        self.assertNotIn("reset-otp", json.dumps(self.customer["authenticationFlows"]))

    def test_browser_clients(self):
        for r, audience in ((self.customer, "thyron-api"), (self.staff, "thyron-global-admin")):
            browser = [c for c in r["clients"] if c.get("publicClient")]
            self.assertTrue(browser)
            for c in browser:
                self.assertEqual(c["attributes"]["pkce.code.challenge.method"], "S256")
                self.assertFalse(c["implicitFlowEnabled"] or c["directAccessGrantsEnabled"] or c["serviceAccountsEnabled"])
                self.assertFalse(c["fullScopeAllowed"])
                self.assertTrue(all("*" not in u for u in c["redirectUris"] + c["webOrigins"]))
                mappers = {m["protocolMapper"]: m["config"] for m in c["protocolMappers"]}
                self.assertEqual(mappers["oidc-audience-mapper"]["included.custom.audience"], audience)
                self.assertEqual(mappers["oidc-amr-mapper"]["access.token.claim"], "true")
        self.assertEqual({c["clientId"] for c in self.customer["clients"]}, {"thyron-client-portal", "thyron-agency-portal"})

    def test_the_deployment_reporter_signs_a_jwt_and_holds_no_secret(self):
        reporter = next(c for c in self.staff["clients"] if c["clientId"] == "thyron-deployment-reporter")
        self.assertEqual(reporter["clientAuthenticatorType"], "client-jwt")
        self.assertNotIn("secret", reporter)
        self.assertTrue(reporter["serviceAccountsEnabled"])
        self.assertFalse(reporter["standardFlowEnabled"] or reporter["directAccessGrantsEnabled"])

    def test_self_registration_only_when_asked_and_only_for_customers(self):
        self.assertFalse(self.customer["registrationAllowed"])
        customer, staff = build(self_registration=True)
        self.assertTrue(customer["registrationAllowed"])
        self.assertFalse(staff["registrationAllowed"])
        self.assertTrue(customer["verifyEmail"])

    def test_conformance_clients_only_when_asked(self):
        self.assertNotIn("conformance", json.dumps([self.customer, self.staff]))
        customer, staff = build(conformance=True)
        for r in (customer, staff):
            ids = {f.get("id"): f for f in r["authenticationFlows"] if f.get("id")}
            for c in [c for c in r["clients"] if c["clientId"].startswith("thyron-conformance-")]:
                self.assertIn("Remove before production", c["description"])
                override = c.get("authenticationFlowBindingOverrides", {}).get("browser")
                if c["clientId"] == "thyron-conformance-full":
                    self.assertIsNone(override)
                else:
                    self.assertIn(override, ids)
        self.assertEqual({c["clientId"] for c in staff["clients"] if "conformance" in c["clientId"]},
                         {"thyron-conformance-full", "thyron-conformance-pwd", "thyron-conformance-otp"})


class CustomerPasskeys(unittest.TestCase):
    """M22: passkeys for customers are an owner decision, off by default."""

    def actions(self, realm):
        return {a["alias"]: a["defaultAction"] for a in realm["requiredActions"]}

    def test_off_is_the_default_and_unchanged(self):
        self.assertEqual(build(), build(customer_passkeys="off"))
        customer, _ = build()
        self.assertEqual(customer["webAuthnPolicyUserVerificationRequirement"], "preferred")
        self.assertTrue(self.actions(customer)["CONFIGURE_TOTP"])
        self.assertFalse(self.actions(customer)["webauthn-register"])

    def test_option_tunes_webauthn_for_passkeys_and_keeps_the_first_sign_in(self):
        customer, staff = build(customer_passkeys="option")
        self.assertEqual(customer["webAuthnPolicyUserVerificationRequirement"], "required")
        self.assertEqual(customer["webAuthnPolicyAuthenticatorAttachment"], "not specified")
        self.assertTrue(self.actions(customer)["CONFIGURE_TOTP"])
        self.assertFalse(self.actions(customer)["webauthn-register"])
        self.assertEqual(staff, build()[1])
        # Still a second factor after the password, never passwordless.
        self.assertEqual([e.get("authenticator") or e.get("flowAlias") for e in executions(customer, "thyron forms")],
                         ["auth-username-password-form", "thyron second factor"])
        self.assertNotIn("webauthn-authenticator-passwordless", json.dumps(customer))

    def test_default_asks_for_a_passkey_at_first_sign_in(self):
        customer, _ = build(customer_passkeys="default")
        self.assertFalse(self.actions(customer)["CONFIGURE_TOTP"])
        self.assertTrue(self.actions(customer)["webauthn-register"])

    def test_refuses_an_unknown_mode(self):
        with self.assertRaises(ValueError):
            build(customer_passkeys="always")


class CommandLine(unittest.TestCase):
    def run_main(self, argv):
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            try:
                return mpr.main(argv), err.getvalue()
            except SystemExit as e:
                return e.code, err.getvalue()

    def test_languages_and_retention_have_no_default(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(self.run_main(["--out", d])[0], 2)
            self.assertEqual(self.run_main(["--out", d, "--locales", "fr"])[0], 2)
            self.assertEqual(self.run_main(["--out", d, "--events-days", "30"])[0], 2)

    def test_refuses_bad_arguments(self):
        with tempfile.TemporaryDirectory() as d:
            for extra in (["--locales", "fr,fr"], ["--locales", "French"], ["--locales", ""]):
                self.assertEqual(self.run_main(["--out", d, "--events-days", "30", *extra])[0], 2, extra)
            self.assertEqual(self.run_main(["--out", d, "--events-days", "0", "--locales", "fr"])[0], 2)
            self.assertEqual(self.run_main(["--out", d, "--events-days", "30", "--locales", "fr", "--customer-realm", "x", "--staff-realm", "x"])[0], 2)

    def test_writes_both_realms(self):
        with tempfile.TemporaryDirectory() as d:
            code, err = self.run_main(["--out", d, "--events-days", "30", "--locales", "pt-BR,es", "--conformance-clients"])
            self.assertEqual(code, 0)
            self.assertIn("staging copy only", err)
            self.assertEqual(sorted(os.listdir(d)), ["thyron-staff.json", "thyron.json"])
            with open(os.path.join(d, "thyron.json"), encoding="utf-8") as f:
                self.assertEqual(json.load(f)["defaultLocale"], "pt-BR")

    def test_customer_passkeys_switch(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(self.run_main(["--out", d, "--events-days", "30", "--locales", "fr", "--customer-passkeys", "sometimes"])[0], 2)
            self.assertEqual(self.run_main(["--out", d, "--events-days", "30", "--locales", "fr", "--customer-passkeys", "option"])[0], 0)
            with open(os.path.join(d, "thyron.json"), encoding="utf-8") as f:
                self.assertEqual(json.load(f)["webAuthnPolicyUserVerificationRequirement"], "required")


if __name__ == "__main__":
    unittest.main(verbosity=1)
