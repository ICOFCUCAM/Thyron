#!/usr/bin/env python3
"""Turn a stack's deployment_registration output into an INSERT for
commercial.deployment_registrations.

  terraform output -json deployment_registration \
    | python3 -I infra/tools/registration_sql.py [--tenant-id UUID --licence-id UUID] > register.sql

The statement is run by THYRON commercial administration (thyron_commercial_admin),
which alone writes commercial records. For the shared cloud, the stack's output
carries no tenant: give --tenant-id and --licence-id for each tenant onboarded.
Every value is checked against a strict pattern before it is quoted.
"""
import argparse
import json
import re
import sys

KEYS = {
    "tenant_id", "licence_id", "deployment_model", "technical_mode", "global_deployment_id",
    "data_storage_locations", "processing_locations", "backup_locations", "access_locations",
    "ai_processing_locations", "customer_managed_keys",
}
UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
LOCATION = re.compile(r"^[a-z0-9][a-z0-9-]{1,40}$")
MODELS = {"vendor_operated", "customer_operated", "hybrid"}
MODES = {"shared_cloud", "dedicated_cloud", "private", "hybrid"}
ORDER = ["tenant_id", "licence_id", "deployment_model", "technical_mode", "global_deployment_id",
         "data_storage_locations", "processing_locations", "backup_locations", "access_locations",
         "ai_processing_locations", "customer_managed_keys"]


def fail(msg):
    print(f"registration_sql: {msg}", file=sys.stderr)
    sys.exit(1)


def lit(v):
    return "'" + v.replace("'", "''") + "'"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tenant-id")
    ap.add_argument("--licence-id")
    args = ap.parse_args()
    reg = json.load(sys.stdin)
    if isinstance(reg, dict) and "value" in reg and set(reg) <= {"value", "type", "sensitive"}:
        reg = reg["value"]
    if set(reg) != KEYS:
        fail(f"keys differ from the registration columns: missing {sorted(KEYS - set(reg))}, extra {sorted(set(reg) - KEYS)}")
    for k in ("tenant_id", "licence_id"):
        given = getattr(args, k)
        if given is not None:
            if reg[k] is not None and reg[k] != given:
                fail(f"{k} given on the command line differs from the stack output")
            reg[k] = given
        if reg[k] is None:
            fail(f"{k} is required (the shared cloud registers each tenant at onboarding)")
    for k in ("tenant_id", "licence_id", "global_deployment_id"):
        if reg[k] is not None and not UUID.match(reg[k]):
            fail(f"{k} is not a UUID")
    if reg["deployment_model"] not in MODELS or reg["technical_mode"] not in MODES:
        fail("unknown deployment model or technical mode")
    for k in ("data_storage_locations", "processing_locations", "backup_locations", "access_locations", "ai_processing_locations"):
        if not isinstance(reg[k], list) or not all(isinstance(x, str) and LOCATION.match(x) for x in reg[k]):
            fail(f"{k} must be a list of location codes")
        if k != "ai_processing_locations" and not reg[k]:
            fail(f"{k} must not be empty")
    if not isinstance(reg["customer_managed_keys"], bool):
        fail("customer_managed_keys must be true or false")

    values = []
    for k in ORDER:
        v = reg[k]
        if v is None:
            values.append("NULL")
        elif isinstance(v, bool):
            values.append("true" if v else "false")
        elif isinstance(v, list):
            values.append("ARRAY[" + ", ".join(lit(x) for x in v) + "]::text[]")
        else:
            values.append(lit(v))
    print("INSERT INTO commercial.deployment_registrations\n  (" + ", ".join(ORDER) + ")\nVALUES\n  (" + ",\n   ".join(values) + ");")


if __name__ == "__main__":
    main()
