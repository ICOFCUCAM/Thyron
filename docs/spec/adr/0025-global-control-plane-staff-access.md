# ADR-0025: Global control plane: separate staff sign-in and a database role without customer data (M2)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Proposed (implemented in M2; awaiting owner approval) |
| Date | 2026-12-21 |
| Reconciliation item | — |
| Deciders | THYRON engineering; owner approval pending |

## Context

Milestone M2 builds the global control plane ([02 §1.1](../02-platform-architecture.md#11-global-control-plane-source-f)):
- the country, module, connector and software version registries;
- the deployment registry;
- global operational monitoring.

THYRON staff run it. Source F requires that "global administrators must not automatically have unrestricted access to customer content or credentials". The admin section also holds the D-14 switch for the political add-on.

## Decision

1. **Staff sign in separately from customers.**
   - Staff tokens come from THYRON's own identity provider, with their own audience. Configuration refuses a staff issuer that equals the customer issuer.
   - Staff accounts are listed in `global.platform_operators` (migration 0013). Customers never manage them.
   - A customer token never reaches a staff route, and a staff token never gets a customer context.
   - Staff people always need multi-factor sign-in, whatever the customer setting says.
   - Service accounts, which use client credentials, hold only the `deployment_reporter` role: they can report health and do nothing else.
2. **Three staff roles.**
   - `platform_super_admin` manages the registries and holds the add-on switch.
   - `platform_operator` reads the registries and monitoring, and moves a deployment into and out of maintenance.
   - `deployment_reporter` posts health reports.
3. **A database role without customer data.**
   - Staff requests use a separate database login, a member of `thyron_platform_admin` only.
   - That role can change the global catalogue (column-level grants) and read the customer list.
   - It has no privilege on customer content, users, accounts, credential references, cases, licences or audit logs, and it cannot assume another role.
   - Rules the owner decided cannot be changed by staff, only by migration: category bars, restrictions, platform approval, billing class and legal authorisation.
4. **Separate instance.**
   - The same core API image runs the global control plane only when all four `PLATFORM_*` settings are present.
   - The instance that has them runs on an internal network. A customer-facing instance answers 404 on staff routes and still serves the public catalogue.
5. **Rules in the database.** Migration 0013 enforces:
   - the country, version and deployment lifecycles;
   - health reports that carry numbers only, under known metric names, so no customer data can enter them;
   - the add-on switch only for an eligible, vetted customer, with approvals never edited and revocation final.

   The API turns the database's refusals into `409 rule.violated`, with the rule's own message.
6. **Accountability.** Every staff change is written, in the same transaction:
   - to the platform audit chain (the hash chain with no tenant);
   - where other services react, as a `global.*` event in the outbox.

## Consequences

- Global staff can run the platform without being able to read what customers publish, investigate or store.
- Support work that needs customer data must go through a customer-granted, time-limited route. That route is not built: it belongs to M4 (full IAM) and needs the owner's approval.
- Two identity providers and two database logins have to be operated.
- Customers see only:
  - supported countries;
  - released versions;
  - modules that are not withdrawn.

  Platform-wide operations (deployment health) are visible to staff only.

## References

- [02 — Platform architecture §1.1](../02-platform-architecture.md)
- [07 — API contracts](../07-api-contracts.md) and [packages/contracts](../../../packages/contracts/README.md)
- [ADR-0023](0023-political-organisations-as-customers.md), [ADR-0024](0024-core-api-modular-monolith.md)
