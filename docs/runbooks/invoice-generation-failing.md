# Invoices could not be generated

| Field | Value |
|---|---|
| Alert | `ThyronInvoiceGenerationFailing` (THY-MON-68) |
| Severity | SEV3 (minor) |
| Routed to | Commercial administration (business hours), with platform on-call for `unexpected` |
| Rule file | [`infra/monitoring/rules/customer-success.yaml`](../../infra/monitoring/rules/customer-success.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id` and `reason`. Work only inside that deployment.

## Symptom

An invoice could not be issued in the last hour (`thyron_invoice_generation_failures_total`, counted by the core API when
`POST /api/v1/global/invoices` fails):

- `country_config_missing`: the customer's country (its national environment) has no **approved** invoicing configuration
  (`billing.country_config_required`, migration 0071). There is no default country, entity or tax: an invoice is issued
  only under an approved configuration;
- `currency_not_configured`: the invoice's currency is not one the configuration allows (`billing.currency_not_configured`);
- `unexpected`: the issue failed for another reason (database unavailable, a constraint that should not fail).

Refusals of the request itself (an amount over its value line, a missing field) are the administrator's to correct and
are not counted.

## Impact

The invoice was not written, so the customer's account and balance are unchanged and nothing was sent. Billing is late
until the invoice is issued. No invoice is ever issued under a guessed country, tax rate or numbering.

## Severity

SEV3 (minor). Ticket, no page. Respond within one business day (specification 23 §5.1); within 4 hours for `unexpected`.

## Immediate actions

1. Find the customer and its country: the commercial administrator who tried to issue the invoice saw the refusal; the
   staff audit trail has the attempt's request id.
2. For `country_config_missing`, check the country's configuration in the staff console (Commercial → Invoicing by
   country). A **draft** (such as the Uganda example, marked "to be confirmed by counsel and an accountant") is never used.
   The configuration is approved only by a second commercial administrator who names the counsel and the accountant who
   confirmed it; do not approve one to clear this alert without that confirmation.
3. For `currency_not_configured`, either issue the invoice in a currency the configuration allows, or record a new
   version of the configuration with the currency (confirmed and approved as above).
4. For `unexpected`, check the API's logs for the request id and the database's health (platform on-call).

## Diagnosis

Database queries below need just-in-time production access, approved and logged (NFR-SE-09). They read configuration and
operational columns only.

```sql
SELECT country_code, national_environment_id, version, status, currencies, approved_at FROM global.invoice_country_configs
 ORDER BY country_code, version DESC;
SELECT t.id, c.iso_code FROM organisation.tenants t JOIN national.environments e ON e.id = t.national_environment_id
  JOIN global.countries c ON c.id = e.country_id WHERE t.id = '$TENANT';
```

```promql
sum by (reason) (increase(thyron_invoice_generation_failures_total{deployment_id="$DEPLOYMENT"}[24h]))
```

## Escalation

Head of commercial operations for a missing or draft configuration (counsel and an accountant must confirm it);
engineering lead for `unexpected`.

## Recovery

Issue the invoice again once the configuration is approved or the currency corrected. It is numbered from the country's
counter and taxed by its rules at that moment; check the PDF (Invoices → PDF) shows the right entity, tax identifiers and
required wording.

## Post-incident

Record the cause, the customers and invoices delayed and for how long. Where a launch country had no approved
configuration, add it to the country's launch checklist.
