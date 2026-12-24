#!/usr/bin/env python3
"""Writes the hosted test site's Keycloak realms (realms/*.json) from the
test users the end-to-end suite already uses, so both name the same people
and the same subjects as the synthetic database fixtures.

  python3 -I infra/test-site/id/make_realms.py          write the files
  python3 -I infra/test-site/id/make_realms.py --check  fail if they are stale

Two realms: `thyron` (customers: client portal and agency portal) and
`thyron-staff` (the staff console). Every user keeps the fixture subject as
its Keycloak id, so the token's `sub` matches identity.users and
global.platform_operators. Users without a second factor in the fixtures are
left out: here everyone signs in with a password and a one-time code.

No password is written here. Keycloak reads ${THYRON_TEST_INITIAL_PASSWORD}
from its environment at import, the password is temporary, and each person
sets a new one and an authenticator app at first sign-in. The applications'
addresses are placeholders too (${THYRON_TEST_*_URL}), set per deployment.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
OUT = Path(__file__).resolve().parent / "realms"


def load(rel: str) -> list[dict]:
    return json.loads((REPO / rel).read_text(encoding="utf-8"))["users"]


def user(u: dict, realm_name: str) -> dict:
    first, _, last = u["name"].partition(" ")
    attrs = {"locale": [u["locale"]]} if "locale" in u else {}
    return {
        "id": u["sub"],
        "username": u["sub"].split("|", 1)[1],
        "email": u["email"],
        "emailVerified": True,
        "firstName": first,
        "lastName": last or first,
        "enabled": True,
        "attributes": attrs,
        "credentials": [{"type": "password", "value": "${THYRON_TEST_INITIAL_PASSWORD}", "temporary": True}],
        # Roles a new user gets (the default roles; the applications do not ask for offline_access here).
        "realmRoles": [f"default-roles-{realm_name}"],
        "requiredActions": ["UPDATE_PASSWORD", "CONFIGURE_TOTP"],
    }


def client(client_id: str, url_var: str, audience: str) -> dict:
    url = "${" + url_var + "}"
    return {
        "clientId": client_id,
        "name": client_id,
        "enabled": True,
        "publicClient": True,
        "standardFlowEnabled": True,
        "implicitFlowEnabled": False,
        "directAccessGrantsEnabled": False,
        "serviceAccountsEnabled": False,
        "frontchannelLogout": True,
        "protocol": "openid-connect",
        "redirectUris": [url + "/auth/callback"],
        "webOrigins": [url],
        "attributes": {
            "pkce.code.challenge.method": "S256",
            "post.logout.redirect.uris": url + "/",
        },
        "defaultClientScopes": ["web-origins", "acr", "profile", "roles", "basic", "email"],
        # offline_access stays optional, but the applications must not ask for it: on Keycloak it replaces
        # the browser session, and a reload's silent restore fails (THYRON_OIDC_SCOPES=profile email).
        "optionalClientScopes": ["offline_access"],
        "protocolMappers": [
            {
                "name": "audience", "protocol": "openid-connect", "protocolMapper": "oidc-audience-mapper",
                "config": {"included.custom.audience": audience, "access.token.claim": "true", "id.token.claim": "false"},
            },
            {
                "name": "amr", "protocol": "openid-connect", "protocolMapper": "oidc-amr-mapper",
                "config": {"access.token.claim": "true", "id.token.claim": "true", "introspection.token.claim": "true"},
            },
        ],
    }


def realm(name: str, display: str, users: list[dict], clients: list[dict]) -> dict:
    return {
        "realm": name,
        "displayName": display,
        "enabled": True,
        "sslRequired": "external",
        "registrationAllowed": False,
        "resetPasswordAllowed": False,
        "rememberMe": False,
        "loginWithEmailAllowed": False,
        "duplicateEmailsAllowed": False,
        "bruteForceProtected": True,
        "permanentLockout": False,
        "failureFactor": 10,
        "accessTokenLifespan": 300,
        "ssoSessionIdleTimeout": 1800,
        "ssoSessionMaxLifespan": 36000,
        "passwordPolicy": "length(12) and notUsername",
        "otpPolicyType": "totp",
        "otpPolicyAlgorithm": "HmacSHA1",
        "otpPolicyDigits": 6,
        "otpPolicyPeriod": 30,
        "internationalizationEnabled": True,
        "supportedLocales": ["en", "fr", "ar", "es", "ja"],
        "defaultLocale": "en",
        # Sign-in: password, then a one-time code, always. Each step names its RFC 8176
        # method, so the token's amr claim says ["pwd", "otp"] (core-api requires a second factor).
        "browserFlow": "thyron browser",
        "authenticationFlows": [
            {
                "alias": "thyron browser", "description": "Session cookie, or password and one-time code",
                "providerId": "basic-flow", "topLevel": True, "builtIn": False,
                "authenticationExecutions": [
                    {"authenticator": "auth-cookie", "requirement": "ALTERNATIVE", "priority": 10, "authenticatorFlow": False, "userSetupAllowed": False},
                    {"flowAlias": "thyron forms", "requirement": "ALTERNATIVE", "priority": 20, "authenticatorFlow": True, "userSetupAllowed": False},
                ],
            },
            {
                "alias": "thyron forms", "description": "Password and one-time code",
                "providerId": "basic-flow", "topLevel": False, "builtIn": False,
                "authenticationExecutions": [
                    {"authenticator": "auth-username-password-form", "authenticatorConfig": "thyron-pwd", "requirement": "REQUIRED",
                     "priority": 10, "authenticatorFlow": False, "userSetupAllowed": False},
                    {"authenticator": "auth-otp-form", "authenticatorConfig": "thyron-otp", "requirement": "REQUIRED",
                     "priority": 20, "authenticatorFlow": False, "userSetupAllowed": False},
                ],
            },
        ],
        "authenticatorConfig": [
            {"alias": "thyron-pwd", "config": {"default.reference.value": "pwd", "default.reference.maxAge": "36000"}},
            {"alias": "thyron-otp", "config": {"default.reference.value": "otp", "default.reference.maxAge": "36000"}},
        ],
        "clients": clients,
        "users": [user(u, name) for u in users if "otp" in u.get("amr", []) or "hwk" in u.get("amr", [])],
    }


def realms() -> dict[str, dict]:
    customers = load("tools/dev-idp/users.json") + load("tests/e2e/fixtures/users.json")
    staff = load("tools/dev-idp/staff-users.json")
    return {
        "thyron.json": realm("thyron", "THYRON (test site)", customers, [
            client("thyron-client-portal", "THYRON_TEST_CLIENT_URL", "thyron-api"),
            client("thyron-agency-portal", "THYRON_TEST_AGENCY_URL", "thyron-api"),
        ]),
        "thyron-staff.json": realm("thyron-staff", "THYRON staff (test site)", staff, [
            client("thyron-global-admin", "THYRON_TEST_ADMIN_URL", "thyron-global-admin"),
        ]),
    }


def main() -> int:
    check = "--check" in sys.argv[1:]
    stale = []
    OUT.mkdir(exist_ok=True)
    for name, body in realms().items():
        text = json.dumps(body, indent=2, ensure_ascii=False) + "\n"
        path = OUT / name
        if check:
            if not path.exists() or path.read_text(encoding="utf-8") != text:
                stale.append(name)
        else:
            path.write_text(text, encoding="utf-8")
    if stale:
        print("stale realm files (run make_realms.py): " + ", ".join(stale), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
