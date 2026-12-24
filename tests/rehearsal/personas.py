#!/usr/bin/env python3
"""Creates or updates the launch rehearsal's personas in Keycloak.

  python3 -I tests/rehearsal/personas.py --id-url https://id.example \\
      --admin-user ADMIN --admin-password-file /secure/kc-admin \\
      --out /secure/rehearsal-credentials.json [--reset-otp] [--rotate-passwords] [--dry-run]

The personas are those of tests/rehearsal/personas.json: customers in the realm
`thyron`, THYRON staff in `thyron-staff`. Each Keycloak user keeps its persona's
subject as its id, so the token's `sub` matches identity.users (customers) or
global.platform_operators (staff). Their THYRON memberships and staff roles are
in the rehearsal fixture (tests/rehearsal/fixtures/xt.sql), keyed by those
subjects, which the test site loads by itself; this script does the Keycloak
side only.

Idempotent: a missing user is created (through the realm's partial import, the
only route that keeps a chosen id), an existing one is brought in line (name,
e-mail, locale, enabled). Passwords are generated once and kept in the --out
file (JSON, mode 0600, outside the repository); a later run reuses them unless
--rotate-passwords. Nothing secret is ever printed.

The one-time code: Keycloak's admin API cannot create an authenticator, so a
persona without one gets the required action CONFIGURE_TOTP; the rehearsal
runner (tests/rehearsal/run.mjs) sets it up at its first sign-in and writes the
secret into the same file. --reset-otp removes the personas' authenticators
(and the stored secrets), for a file that was lost.

The administrator's password comes from --admin-password-file or the
environment variable THYRON_KC_ADMIN_PASSWORD; never from the command line.
Standard library only.
"""
from __future__ import annotations

import argparse
import json
import os
import secrets
import string
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
CUSTOMER_REALM = "thyron"
STAFF_REALM = "thyron-staff"
FORMAT = "thyron.rehearsal-credentials/1"


def load_personas(path: Path = HERE / "personas.json") -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def generate_password(length: int = 24) -> str:
    """A password with lower and upper case letters, digits and symbols (meets common Keycloak policies)."""
    alphabet = string.ascii_letters + string.digits + "-_.!@#%"
    while True:
        p = "".join(secrets.choice(alphabet) for _ in range(length))
        if (any(c.islower() for c in p) and any(c.isupper() for c in p) and any(c.isdigit() for c in p)
                and any(c in "-_.!@#%" for c in p)):
            return p


def representation(p: dict, realm: str) -> dict:
    """The Keycloak user for a persona (no credentials: the password is set separately)."""
    first, _, last = p["name"].partition(" ")
    rep = {
        "id": p["subject"],
        "username": p["username"],
        "email": f"{p['username']}@rehearsal.test",
        "emailVerified": True,
        "firstName": first,
        "lastName": last or first,
        "enabled": True,
    }
    if p.get("locale"):
        rep["attributes"] = {"locale": [p["locale"]]}
    return rep


def inside_repository(path: Path) -> bool:
    try:
        path.resolve().relative_to(REPO)
        return True
    except ValueError:
        return False


def read_store(path: Path) -> dict:
    if path.exists():
        data = json.loads(path.read_text(encoding="utf-8"))
        if data.get("format") != FORMAT:
            raise SystemExit(f"{path}: not a rehearsal credentials file")
        return data
    return {"format": FORMAT, "realms": {CUSTOMER_REALM: {}, STAFF_REALM: {}}}


def write_store(path: Path, data: dict) -> None:
    tmp = path.with_name(path.name + ".tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(data, f, indent=2, sort_keys=True)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


class Keycloak:
    def __init__(self, base: str, token: str):
        self.base = base.rstrip("/")
        self.token = token

    @staticmethod
    def login(base: str, user: str, password: str) -> "Keycloak":
        form = urllib.parse.urlencode({"grant_type": "password", "client_id": "admin-cli", "username": user, "password": password}).encode()
        req = urllib.request.Request(f"{base.rstrip('/')}/realms/master/protocol/openid-connect/token", data=form, method="POST",
                                     headers={"Content-Type": "application/x-www-form-urlencoded"})
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return Keycloak(base, json.loads(r.read())["access_token"])
        except urllib.error.HTTPError as e:
            raise SystemExit(f"Keycloak refused the administrator's sign-in ({e.code})") from None

    def call(self, method: str, path: str, body=None):
        data = json.dumps(body).encode() if body is not None else None
        h = {"Authorization": "Bearer " + self.token}
        if data is not None:
            h["Content-Type"] = "application/json"
        req = urllib.request.Request(f"{self.base}/admin/realms/{path}", data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                t = r.read()
                return json.loads(t) if t else None
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            raise SystemExit(f"Keycloak answered {e.code} to {method} {path.split('?')[0]}") from None


def ensure(kc: Keycloak | None, realm: str, p: dict, store: dict, args) -> list[str]:
    """Brings one persona in line; returns what was done (no secret in it)."""
    done: list[str] = []
    entry = store["realms"].setdefault(realm, {}).setdefault(p["username"], {})
    if "password" not in entry or args.rotate_passwords:
        entry["password"] = generate_password()
        entry["password_changed"] = True
        done.append("password generated")
    entry["subject"] = p["subject"]
    if kc is None:
        return done + ["(dry run)"]
    rep = representation(p, realm)
    cur = kc.call("GET", f"{realm}/users/{p['subject']}")
    same_name = kc.call("GET", f"{realm}/users?exact=true&username={urllib.parse.quote(p['username'])}") or []
    if any(u["id"] != p["subject"] for u in same_name):
        raise SystemExit(f"{realm}: user {p['username']} exists with another id; remove it or change personas.json")
    if cur is None:
        imp = {"ifResourceExists": "SKIP", "users": [dict(rep, realmRoles=[f"default-roles-{realm}"], requiredActions=["CONFIGURE_TOTP"])]}
        kc.call("POST", f"{realm}/partialImport", imp)
        done.append("created")
        entry["password_changed"] = True
    else:
        changed = {k: v for k, v in rep.items() if k != "id" and cur.get(k) != v}
        if changed:
            kc.call("PUT", f"{realm}/users/{p['subject']}", dict(cur, **changed))
            done.append("updated " + ", ".join(sorted(changed)))
    creds = kc.call("GET", f"{realm}/users/{p['subject']}/credentials") or []
    if args.reset_otp:
        for c in creds:
            if c.get("type") == "otp":
                kc.call("DELETE", f"{realm}/users/{p['subject']}/credentials/{c['id']}")
                done.append("authenticator removed")
        creds = [c for c in creds if c.get("type") != "otp"]
    has_otp = any(c.get("type") == "otp" for c in creds)
    if not has_otp:
        entry["totp_secret"] = None
        u = kc.call("GET", f"{realm}/users/{p['subject']}")
        actions = sorted(set(u.get("requiredActions") or []) | {"CONFIGURE_TOTP"})
        if actions != sorted(u.get("requiredActions") or []):
            kc.call("PUT", f"{realm}/users/{p['subject']}", dict(u, requiredActions=actions))
            done.append("one-time code to set up at first sign-in")
    elif not entry.get("totp_secret"):
        done.append("WARNING: has an authenticator whose secret is not in the file (run with --reset-otp)")
    if entry.pop("password_changed", False) or not any(c.get("type") == "password" for c in creds):
        kc.call("PUT", f"{realm}/users/{p['subject']}/reset-password", {"type": "password", "value": entry["password"], "temporary": False})
        u = kc.call("GET", f"{realm}/users/{p['subject']}")
        if "UPDATE_PASSWORD" in (u.get("requiredActions") or []):
            kc.call("PUT", f"{realm}/users/{p['subject']}", dict(u, requiredActions=[a for a in u["requiredActions"] if a != "UPDATE_PASSWORD"]))
        done.append("password set")
    return done or ["unchanged"]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--id-url", default=os.environ.get("THYRON_REHEARSAL_ID_URL"), help="the sign-in service (Keycloak), e.g. https://id.example")
    ap.add_argument("--admin-user", default=os.environ.get("THYRON_KC_ADMIN_USER"))
    ap.add_argument("--admin-password-file", type=Path)
    ap.add_argument("--out", type=Path, required=True, help="credentials file to create or update (outside the repository)")
    ap.add_argument("--personas", type=Path, default=HERE / "personas.json")
    ap.add_argument("--reset-otp", action="store_true")
    ap.add_argument("--rotate-passwords", action="store_true")
    ap.add_argument("--dry-run", action="store_true", help="read only; generate nothing in Keycloak")
    args = ap.parse_args(argv)
    if inside_repository(args.out):
        ap.error("--out must be outside the repository (it holds passwords)")
    personas = load_personas(args.personas)
    store = read_store(args.out)
    kc = None
    if not args.dry_run:
        if not args.id_url or not args.admin_user:
            ap.error("--id-url and --admin-user are required (or THYRON_REHEARSAL_ID_URL, THYRON_KC_ADMIN_USER)")
        if args.admin_password_file:
            pw = args.admin_password_file.read_text(encoding="utf-8").strip()
        else:
            pw = os.environ.get("THYRON_KC_ADMIN_PASSWORD", "")
        if not pw:
            ap.error("the administrator's password: --admin-password-file or THYRON_KC_ADMIN_PASSWORD")
        kc = Keycloak.login(args.id_url, args.admin_user, pw)
        pw = ""
    store["id_url"] = args.id_url
    for realm, group in ((CUSTOMER_REALM, personas["customers"]), (STAFF_REALM, personas["staff"])):
        for p in group:
            print(f"{realm:13} {p['username']:16} {p['role']:22} {'; '.join(ensure(kc, realm, p, store, args))}")
    if not args.dry_run:
        write_store(args.out, store)
        print(f"credentials kept in {args.out} (mode 0600); nothing secret was printed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
