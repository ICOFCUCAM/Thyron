#!/usr/bin/env python3
"""Writes production Keycloak realm templates for THYRON (M16).

A reference configuration for one candidate kind, self-hosted Keycloak; not a
choice of product (the owner decides the production identity provider). It
reuses the test site's generator (infra/test-site/id/make_realms.py) for the
clients and the sign-in flow, then hardens what the test site leaves loose:

  - no users at all: people are invited (customers) or provisioned (staff);
  - HTTPS for every request, brute-force protection with back-off;
  - customers: password and a second factor, a one-time code or a security
    key / passkey (WebAuthn); staff: password and a security key only, so the
    token's amr is ["pwd", "hwk"] and core-api can accept only that
    (PLATFORM_OIDC_MFA_AMR_VALUES=hwk);
  - every authenticator names its RFC 8176 method with a reference value and
    a maximum age (the test site's lesson: without both, amr stays empty);
  - session lifetimes from NFR-SE-10 (idle 30 min customers, 15 min staff;
    12 h absolute), offline sessions bound to the same limits (the
    applications do not ask for offline_access: THYRON_OIDC_SCOPES=profile email), refresh tokens rotated with reuse
    refused;
  - a password reset that asks for the second factor too, so an e-mail link
    alone never takes over an account (staff have no self-service reset);
  - sign-in and administrative events recorded and written to the log
    (jboss-logging) for the audit export, kept for the period given;
  - for staff, a service-account client for the deployment reporter that
    authenticates with a signed JWT (no shared secret).

Nothing country-specific is chosen here: the languages and the event
retention are required arguments. The applications' addresses are Keycloak
import placeholders (${THYRON_IDP_*_URL}), set per deployment.

  python3 -I infra/identity/keycloak/make_production_realms.py \\
      --locales <tags> --events-days <days> --out DIR [--conformance-clients] \\
      [--customer-passkeys off|option|default]

Passkeys for customers (M22; an owner decision, off by default): "off"
writes the realm as before (a security key is an alternative second factor);
"option" tunes the WebAuthn policy for passkeys (platform or roaming
authenticators, user verification required, so a passkey counts as a strong
second factor) and lets people register one from the security centre
(kc_action=webauthn-register); "default" also asks for a passkey, instead of
a one-time code, at first sign-in. The client portal shows the passkey page
only where the national environment also switches "passkeys" on.

The output is checked with the conformance checker (tools/idp-conformance)
once imported; see docs/identity/guide-keycloak.md.
"""
from __future__ import annotations

import argparse
import copy
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
sys.path.insert(0, str(REPO / "infra" / "test-site" / "id"))
import make_realms as test_site  # noqa: E402  (the test site's generator: clients and the sign-in flow)

ABSOLUTE_SESSION_SECONDS = 12 * 3600          # NFR-SE-10: 12 h absolute
IDLE_SECONDS = {"customer": 30 * 60, "staff": 15 * 60}   # NFR-SE-10: 30 min, 15 min for administrators
ACCESS_TOKEN_SECONDS = 300
LOCALE = re.compile(r"^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$")

# RFC 8176 reference values per authenticator, valid for the whole session.
AMR_CONFIG = [
    {"alias": "thyron-pwd", "config": {"default.reference.value": "pwd", "default.reference.maxAge": str(ABSOLUTE_SESSION_SECONDS)}},
    {"alias": "thyron-otp", "config": {"default.reference.value": "otp", "default.reference.maxAge": str(ABSOLUTE_SESSION_SECONDS)}},
    {"alias": "thyron-hwk", "config": {"default.reference.value": "hwk", "default.reference.maxAge": str(ABSOLUTE_SESSION_SECONDS)}},
]


def execution(authenticator: str, requirement: str, priority: int, config: str | None = None) -> dict:
    e = {"authenticator": authenticator, "requirement": requirement, "priority": priority, "authenticatorFlow": False, "userSetupAllowed": False}
    if config:
        e["authenticatorConfig"] = config
    return e


def subflow(alias: str, requirement: str, priority: int) -> dict:
    return {"flowAlias": alias, "requirement": requirement, "priority": priority, "authenticatorFlow": True, "userSetupAllowed": False}


def flow(alias: str, description: str, executions: list[dict], top: bool = False) -> dict:
    return {"alias": alias, "description": description, "providerId": "basic-flow", "topLevel": top, "builtIn": False,
            "authenticationExecutions": executions}


def sign_in_flows(kind: str) -> list[dict]:
    """The test site's browser flow, with the second factor each kind may use."""
    base = test_site.realm("x", "x", [], [])["authenticationFlows"]
    browser = copy.deepcopy(next(f for f in base if f["alias"] == "thyron browser"))
    password = execution("auth-username-password-form", "REQUIRED", 10, "thyron-pwd")
    if kind == "staff":
        forms = flow("thyron forms", "Password and security key", [password, execution("webauthn-authenticator", "REQUIRED", 20, "thyron-hwk")])
        return [browser, forms]
    forms = flow("thyron forms", "Password and a second factor", [password, subflow("thyron second factor", "REQUIRED", 20)])
    second = flow("thyron second factor", "One-time code or security key", [
        execution("auth-otp-form", "ALTERNATIVE", 10, "thyron-otp"),
        execution("webauthn-authenticator", "ALTERNATIVE", 20, "thyron-hwk"),
    ])
    # Password reset: the e-mail link, then the second factor the person already has, then the new password.
    reset = flow("thyron reset credentials", "E-mail link and second factor, then a new password", [
        execution("reset-credentials-choose-user", "REQUIRED", 10),
        execution("reset-credential-email", "REQUIRED", 20),
        subflow("thyron reset second factor", "REQUIRED", 30),
        execution("reset-password", "REQUIRED", 40),
    ], top=True)
    reset_second = flow("thyron reset second factor", "One-time code or security key", [
        execution("auth-otp-form", "ALTERNATIVE", 10, "thyron-otp"),
        execution("webauthn-authenticator", "ALTERNATIVE", 20, "thyron-hwk"),
    ])
    return [browser, forms, second, reset, reset_second]


PASSKEY_MODES = ("off", "option", "default")


def required_actions(kind: str, passkeys: str = "off") -> list[dict]:
    def action(alias: str, name: str, priority: int, default: bool) -> dict:
        return {"alias": alias, "name": name, "providerId": alias, "enabled": True, "defaultAction": default, "priority": priority, "config": {}}
    return [
        # Customers set up a one-time code at first sign-in (and may add a security key); staff register a security key.
        action("CONFIGURE_TOTP", "Configure OTP", 10, kind == "customer" and passkeys != "default"),
        action("webauthn-register", "Webauthn Register", 20, kind == "staff" or (kind == "customer" and passkeys == "default")),
        action("VERIFY_EMAIL", "Verify Email", 30, True),
        action("UPDATE_PASSWORD", "Update Password", 40, False),
        action("UPDATE_PROFILE", "Update Profile", 50, False),
    ]


def harden_client(c: dict) -> dict:
    c = copy.deepcopy(c)
    c["fullScopeAllowed"] = False
    c["consentRequired"] = False
    c["attributes"]["use.refresh.tokens"] = "true"
    return c


def reporter_client() -> dict:
    """The deployment reporter (ADR-0025): client credentials with a signed JWT, never a shared secret."""
    return {
        "clientId": "thyron-deployment-reporter",
        "name": "thyron-deployment-reporter",
        "enabled": True,
        "publicClient": False,
        "clientAuthenticatorType": "client-jwt",
        "standardFlowEnabled": False,
        "implicitFlowEnabled": False,
        "directAccessGrantsEnabled": False,
        "serviceAccountsEnabled": True,
        "fullScopeAllowed": False,
        "protocol": "openid-connect",
        "attributes": {"use.jwks.url": "true", "jwks.url": "${THYRON_IDP_REPORTER_JWKS_URL}", "token.endpoint.auth.signing.alg": "ES256"},
        "defaultClientScopes": ["basic"],
        "optionalClientScopes": [],
        "protocolMappers": [{
            "name": "audience", "protocol": "openid-connect", "protocolMapper": "oidc-audience-mapper",
            "config": {"included.custom.audience": "thyron-global-admin", "access.token.claim": "true", "id.token.claim": "false"},
        }],
    }


# Conformance clients (--conformance-clients, for a staging copy only). The conformance checker needs
# tokens from a full sign-in and from sign-ins without the required factor; the production flows make the
# latter impossible, so these clients exist: "full" uses the realm's own sign-in, the others a weaker flow
# on purpose. All redirect to ${THYRON_IDP_CONFORMANCE_URL}/auth/callback, the capture helper's loopback
# address (tools/idp-conformance/src/capture.mjs). Client overrides name a flow by id, so the ids are fixed.
CONFORMANCE = {
    "customer": [("thyron-conformance-full", None, None, None),
                 ("thyron-conformance-pwd", "thyron conformance password only", "7e1c0a3e-0000-4000-8000-000000000001", ["pwd"])],
    "staff": [("thyron-conformance-full", None, None, None),
              ("thyron-conformance-pwd", "thyron conformance password only", "7e1c0a3e-0000-4000-8000-000000000002", ["pwd"]),
              ("thyron-conformance-otp", "thyron conformance one-time code", "7e1c0a3e-0000-4000-8000-000000000003", ["pwd", "otp"])],
}


def conformance_clients(kind: str, audience: str) -> tuple[list[dict], list[dict]]:
    flows, clients = [], []
    for client_id, alias, flow_id, methods in CONFORMANCE[kind]:
        c = harden_client(test_site.client(client_id, "THYRON_IDP_CONFORMANCE_URL", audience))
        c["optionalClientScopes"] = []
        c["description"] = "Conformance checks only (tools/idp-conformance). Remove before production use."
        if alias:
            steps = [execution("auth-username-password-form", "REQUIRED", 10, "thyron-pwd")]
            if "otp" in methods:
                steps.append(execution("auth-otp-form", "REQUIRED", 20, "thyron-otp"))
            f = flow(alias, "Conformance checks only: weaker than the production sign-in on purpose", steps, top=True)
            f["id"] = flow_id
            flows.append(f)
            c["authenticationFlowBindingOverrides"] = {"browser": flow_id}
        clients.append(c)
    return flows, clients


def production_realm(kind: str, name: str, display: str, clients: list[dict], locales: list[str], events_days: int,
                     self_registration: bool, conformance: bool = False, passkeys: str = "off") -> dict:
    if passkeys not in PASSKEY_MODES:
        raise ValueError("passkeys is off, option or default")
    r = test_site.realm(name, display, [], [harden_client(c) for c in clients])
    del r["users"]
    idle = IDLE_SECONDS[kind]
    r.update({
        "sslRequired": "all",
        "registrationAllowed": kind == "customer" and self_registration,
        "registrationEmailAsUsername": kind == "customer" and self_registration,
        "verifyEmail": True,
        "resetPasswordAllowed": kind == "customer",
        "editUsernameAllowed": False,
        # Brute force: back-off from the fifth failure, growing to 15 minutes; never a permanent lockout
        # (which would let anyone lock a person out), with quick-succession attempts slowed.
        "bruteForceProtected": True,
        "permanentLockout": False,
        "failureFactor": 5,
        "waitIncrementSeconds": 60,
        "maxFailureWaitSeconds": 900,
        "maxDeltaTimeSeconds": 43200,
        "quickLoginCheckMilliSeconds": 1000,
        "minimumQuickLoginWaitSeconds": 60,
        "passwordPolicy": "length(12) and maxLength(128) and notUsername and notEmail and passwordHistory(5)",
        "accessTokenLifespan": ACCESS_TOKEN_SECONDS,
        "accessCodeLifespan": 60,
        "actionTokenGeneratedByUserLifespan": 900,
        "ssoSessionIdleTimeout": idle,
        "ssoSessionMaxLifespan": ABSOLUTE_SESSION_SECONDS,
        "offlineSessionIdleTimeout": idle,
        "offlineSessionMaxLifespanEnabled": True,
        "offlineSessionMaxLifespan": ABSOLUTE_SESSION_SECONDS,
        "revokeRefreshToken": True,
        "refreshTokenMaxReuse": 0,
        "otpPolicyCodeReusable": False,
        "webAuthnPolicyRpEntityName": "THYRON",
        "webAuthnPolicySignatureAlgorithms": ["ES256", "RS256"],
        "webAuthnPolicyAttestationConveyancePreference": "none",
        "webAuthnPolicyUserVerificationRequirement": "required" if kind == "staff" else "preferred",
        "webAuthnPolicyAvoidSameAuthenticatorRegister": True,
        "supportedLocales": locales,
        "defaultLocale": locales[0],
        "eventsEnabled": True,
        "eventsExpiration": events_days * 86400,
        "eventsListeners": ["jboss-logging"],
        "adminEventsEnabled": True,
        "adminEventsDetailsEnabled": True,
        "authenticationFlows": sign_in_flows(kind),
        "authenticatorConfig": copy.deepcopy(AMR_CONFIG),
        "requiredActions": required_actions(kind, passkeys),
    })
    if kind == "customer" and passkeys != "off":
        # Passkeys as a second factor: synced (platform) or hardware authenticators, with user verification, so the
        # authenticator itself proves the person (a PIN or biometric) and amr stays "hwk". Still never passwordless.
        r.update({
            "webAuthnPolicyUserVerificationRequirement": "required",
            "webAuthnPolicyAuthenticatorAttachment": "not specified",
            "webAuthnPolicyRequireResidentKey": "not specified",
            "webAuthnPolicyCreateTimeout": 300,
        })
    if kind == "customer":
        r["resetCredentialsFlow"] = "thyron reset credentials"
    else:
        r["clients"].append(reporter_client())
    if conformance:
        audience = "thyron-api" if kind == "customer" else "thyron-global-admin"
        flows, extra = conformance_clients(kind, audience)
        r["authenticationFlows"] += flows
        r["clients"] += extra
    return r


def realms(locales: list[str], events_days: int, self_registration: bool = False,
           customer_realm: str = "thyron", staff_realm: str = "thyron-staff", conformance: bool = False,
           customer_passkeys: str = "off") -> dict[str, dict]:
    customer_clients = [
        test_site.client("thyron-client-portal", "THYRON_IDP_CLIENT_URL", "thyron-api"),
        test_site.client("thyron-agency-portal", "THYRON_IDP_AGENCY_URL", "thyron-api"),
    ]
    staff_clients = [test_site.client("thyron-global-admin", "THYRON_IDP_ADMIN_URL", "thyron-global-admin")]
    return {
        f"{customer_realm}.json": production_realm("customer", customer_realm, "THYRON", customer_clients, locales, events_days, self_registration, conformance,
                                                             customer_passkeys),
        f"{staff_realm}.json": production_realm("staff", staff_realm, "THYRON staff", staff_clients, locales, events_days, False, conformance),
    }


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--locales", required=True, help="languages of the sign-in pages, comma-separated, the first the default (e.g. the launch country's)")
    p.add_argument("--events-days", required=True, type=int, help="days Keycloak keeps sign-in and admin events (the deployment's retention decision)")
    p.add_argument("--out", required=True, type=Path, help="directory to write the realm files into")
    p.add_argument("--self-registration", action="store_true", help="let customers register themselves (with a verified e-mail address)")
    p.add_argument("--conformance-clients", action="store_true",
                   help="add the weaker conformance clients, for a staging copy checked with tools/idp-conformance; never in production")
    p.add_argument("--customer-realm", default="thyron")
    p.add_argument("--staff-realm", default="thyron-staff")
    p.add_argument("--customer-passkeys", choices=PASSKEY_MODES, default="off",
                   help="passkeys for customers (an owner decision): off (as before), option (registered from the security centre) or default (asked for at first sign-in)")
    a = p.parse_args(argv)
    locales = [x.strip() for x in a.locales.split(",") if x.strip()]
    if not locales or any(not LOCALE.match(x) for x in locales) or len(set(locales)) != len(locales):
        p.error("--locales must be distinct language tags such as fr or pt-BR")
    if not 1 <= a.events_days <= 36500:
        p.error("--events-days must be between 1 and 36500")
    for n in (a.customer_realm, a.staff_realm):
        if not re.match(r"^[a-z0-9][a-z0-9-]{0,62}$", n):
            p.error("realm names are lower-case letters, digits and hyphens")
    if a.customer_realm == a.staff_realm:
        p.error("staff and customers need separate realms")
    a.out.mkdir(parents=True, exist_ok=True)
    if a.conformance_clients:
        print("conformance clients added: for a staging copy only; remove them before production use", file=sys.stderr)
    for name, body in realms(locales, a.events_days, a.self_registration, a.customer_realm, a.staff_realm, a.conformance_clients,
                             a.customer_passkeys).items():
        (a.out / name).write_text(json.dumps(body, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
