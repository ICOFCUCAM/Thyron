# Keycloak production realm templates (reference)

A reference for one candidate kind of production identity provider, self-hosted Keycloak; **not a choice of product** (an open owner decision, roadmap §2.2). The guide is [`docs/identity/guide-keycloak.md`](../../../docs/identity/guide-keycloak.md); the requirements are [`docs/identity/requirements.md`](../../../docs/identity/requirements.md).

```bash
python3 -I infra/identity/keycloak/make_production_realms.py --locales <tags> --events-days <days> --out <dir> [--self-registration] [--conformance-clients]
python3 -I infra/identity/keycloak/test_make_production_realms.py
```

Writes `thyron.json` (customers) and `thyron-staff.json` (staff), without users, reusing the test site's generator (`infra/test-site/id/make_realms.py`) for the clients and the sign-in flow. `--conformance-clients` adds weaker clients for a staging copy checked with `tools/idp-conformance`; never import those into production. No Keycloak deployment is defined here.
