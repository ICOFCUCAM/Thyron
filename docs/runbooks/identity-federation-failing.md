# Single sign-on or SCIM changes failing

| Field | Value |
|---|---|
| Alert | `ThyronIdentityFederationFailing` (THY-MON-59) |
| Severity | SEV3 (minor) |
| Routed to | Platform on-call (24/7): engineering lead, then CTO |
| Rule file | [`infra/monitoring/rules/integrations.yaml`](../../infra/monitoring/rules/integrations.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id` and `kind`. Work only inside that deployment.

## Symptom

More than five single sign-on or SCIM changes failed in 15 minutes (`thyron_identity_federation_failures_total`):

- `sso`: an approved identity provider could not be applied to, or disabled at, the identity broker (Keycloak);
- `scim`: a SCIM change from a customer's directory could not be applied at the broker (user created, updated or disabled), or failed in THYRON;
- `scim_unauthorised`: a directory keeps calling SCIM with a revoked or unknown token.

## Impact

For `sso`, people of that customer may not be able to sign in through their organisation; they can still sign in with
their THYRON account where they have one. For `scim`, new people may not be created at the broker, and a deactivation may be
late at the broker. THYRON's own access ends at once either way: the membership is ended in the database before the
broker is called, so a deactivated person cannot use THYRON even while the broker still has them. For
`scim_unauthorised`, nothing changes; the directory's changes are refused.

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1). Raise to SEV2 if deactivations of a
government customer are not applied at the broker within a business day.

## Immediate actions

1. Check the broker answers (its health endpoint) and the API's broker credentials are valid (they are in the secret store; never print them).
2. For `sso`, a THYRON super admin re-applies the provider from the global console (Identity providers → Apply) once the broker answers.
3. For `scim_unauthorised`, tell the customer's tenant owner (through support) that their directory uses a revoked token; they issue a new one in Settings → Single sign-on.

## Diagnosis

Database queries below need just-in-time production access, approved and logged (NFR-SE-09). They read operational
columns only.

```sql
SELECT p.tenant_id, p.alias, p.status, p.applied_at, p.last_error_at, p.last_error FROM identity.identity_providers p
 WHERE p.status = 'active' AND (p.last_error IS NOT NULL OR p.applied_at IS NULL);
SELECT t.tenant_id, t.revoked_at, t.last_used_at FROM identity.scim_tokens t ORDER BY t.last_used_at DESC NULLS LAST LIMIT 20;
```

```promql
sum by (kind) (increase(thyron_identity_federation_failures_total{deployment_id="$DEPLOYMENT"}[1h]))
```

## Escalation

Engineering lead; the identity and access owner for broker configuration.

## Recovery

`sso` recovers when the provider is applied again. `scim` recovers when the directory's next sync succeeds (directories
retry). Check a sample of deactivated people are disabled at the broker.

## Post-incident

Record the cause, the tenants affected and whether any deactivation was late at the broker, and for how long.
