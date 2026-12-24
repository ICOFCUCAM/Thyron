# Many sessions revoked or sign-ins stepped up

| Field | Value |
|---|---|
| Alert | `ThyronSignInRiskSpike` (THY-MON-60) |
| Severity | SEV3 (minor) |
| Routed to | Security on-call (24/7): security lead, then CTO |
| Rule file | [`infra/monitoring/rules/trust-centre.yaml`](../../infra/monitoring/rules/trust-centre.yaml) |

All times are UTC. The alert's label `deployment_id` says where it fires (the deployment's code in `global.deployments`).
Work only inside that deployment.

## Symptom

In 15 minutes, more than 50 sessions or devices were revoked in the customer security centre
(`thyron_session_revocations_total`), or more than 100 sign-ins from a new device or an unusual country needed a step-up
(`thyron_sign_in_risk_total`, only where the national environment switched `risk_based_sign_in` on). core-api records
each sign-in session on first sight (`identity.record_sign_in`, migration 0057; `services/core-api/src/trust/sign-in.ts`).

## Impact

Revoked sessions are already refused (`401 auth.session_revoked`) on every instance within `SIGN_IN_RECHECK_SECONDS`.
Stepped-up sign-ins need a multi-factor sign-in within the step-up period; people without their second factor cannot
continue until they have it. Each person whose sign-in was risky got a `security.sign_in_risk` notification.

Likely causes, most likely first: a customer reacting to a lost device or a breach (one tenant, `by="overseer"`);
an account-takeover or credential-stuffing campaign (many tenants, `risk="new_device"`); a client release that stopped
sending its `X-Thyron-Device` identifier, so every sign-in looks new (all tenants, starting at a release); an edge change
that altered the country header named by `SIGN_IN_COUNTRY_HEADER` (`risk="unusual_country"` everywhere).

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Raise to SEV2 and open a security incident
if sign-ins from new devices succeed after the step-up for accounts whose owners did not make them.

## Immediate actions

1. See which label drives it and whether one tenant or many are affected (queries below).
2. Many tenants and `new_device` since a release: check the portals still send `X-Thyron-Device` (browser storage
   `thyron.device`); roll the client back if not. Do not switch risk-based sign-in off for a country without its national
   administrator.
3. One tenant revoking many sessions: contact the tenant owner through support only if they asked for help; it is their
   decision to make.
4. A campaign: check the identity provider's brute-force events (Keycloak back-off) and the WAF; the step-up already
   holds stolen passwords back.

## Diagnosis

Database queries below need just-in-time production access, approved and logged (NFR-SE-09). They read counts and
operational columns only: no device identifier, session or address is stored in clear (they are SHA-256 hashes).

```sql
SELECT tenant_id, risk, count(*) FROM identity.sign_in_events WHERE seen_at > now() - interval '1 hour' AND cardinality(risk) > 0
 GROUP BY 1, 2 ORDER BY 3 DESC LIMIT 20;
SELECT tenant_id, count(*) FROM identity.sign_in_events WHERE revoked_at > now() - interval '1 hour' GROUP BY 1 ORDER BY 2 DESC LIMIT 20;
```

```promql
sum by (risk) (increase(thyron_sign_in_risk_total{deployment_id="$DEPLOYMENT"}[1h]))
sum by (by, what) (increase(thyron_session_revocations_total{deployment_id="$DEPLOYMENT"}[1h]))
```

## Escalation

Security lead. For a campaign, the incident commander per the security incident runbook; the affected tenants' owners
are told through support, with what was refused.

## Recovery

The alert clears when the counts fall under their thresholds for 15 minutes. Nothing needs to be undone: revocations are
the customers' own decisions, and a device becomes trusted again after a satisfied step-up.

## Post-incident

Record the cause and the tenants affected. If the client lost its device identifier, add a release check. If the
thresholds were too low for a large customer's normal activity, tune them in the rule file.
