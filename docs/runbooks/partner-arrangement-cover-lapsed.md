# Partner support arrangement without certified cover

| Field | Value |
|---|---|
| Alert | `ThyronPartnerArrangementCoverLapsed` (THY-MON-27) |
| Severity | SEV3 (minor) |
| Routed to | Commercial administration and the partner manager: commercial lead, then product owner |
| Rule file | [`infra/monitoring/rules/partners.yaml`](../../infra/monitoring/rules/partners.yaml) |

All times are UTC. The alert's labels say where it fires: `deployment_id`
(the global control plane's code in `global.deployments`) and `region`. The
arrangements are kept on the global control plane
([docs/partners/PROGRAMME.md](../partners/PROGRAMME.md)); the alert names no
partner or customer: find them through the staff API.

## Symptom

For 15 minutes, `thyron_partner_arrangements_cover_gaps` is above 0: a live (active or suspended) in-country support arrangement names a partner that no longer holds the certified cover it needs (`global.partner_cover_gaps`, migration 0030): for some scope, no active organisation certification or no active certified engineer valid today, a support tier no longer covered, the partner suspended, or the country no longer served.

## Impact

The customer's in-country support may not meet its tier (NFR-SU-01..04), and an on-site or sovereign operation may be carried out by people who are no longer certified. The arrangement keeps running: the platform flags it and never ends it automatically (an open owner decision).

## Severity

SEV3 (minor). Ticket, no page. Respond within 4 hours (specification 23 §5.1).

## Immediate actions

1. List the arrangements: `GET /api/v1/global/support-arrangements?coverage=lapsed` (commercial administrators). Each one's `cover_gaps` names the scopes without cover.
2. Find why: the partner's certifications (`GET /global/partner-certifications?partner_id=...`) and its log (`GET /global/partners/{id}/changes`) show what expired, was suspended or revoked, and who did it.
3. Decide with the partner manager: wait for a renewal already in progress, suspend the arrangement (`reason` required) or end it and assign another certified partner. Tell the customer's account manager if its support is affected.

## Diagnosis

Replace `$DEPLOYMENT` with the alert's label.

```promql
max by (region) (thyron_partner_arrangements_cover_gaps{deployment_id="$DEPLOYMENT"})
max by (region) (thyron_partner_certifications_expiring{deployment_id="$DEPLOYMENT"})
```

A gap that appeared at the check's run time follows an expiry (`partner.certification.expired` events with `live_arrangements` above 0, and the run log `global.partner_expiry_runs`, column `lapsed_live`). One that appeared at another time follows a staff action: the partner log has it with its reason.

## Escalation

The commercial lead if no certified partner can take over in the country; the product owner if a customer's contractual support tier is at risk.

## Recovery

The alert clears when every live arrangement has its cover again (a renewal issued, an engineer certified, the partner reinstated) or the arrangement is suspended, ended or replaced.

## Post-incident

No formal review is required. Record the decision in the ticket. Raise repeated lapses for the same partner at the quarterly partner review.
