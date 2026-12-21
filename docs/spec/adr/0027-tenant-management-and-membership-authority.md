# ADR-0027: Tenant management: staff onboarding, invitation-only memberships with authority checked in the database, and a commercial administration role (M4)

[← ADR index](README.md)

| Field | Value |
|---|---|
| Status | Accepted (owner decision D-15, 2026-12-21; implemented in M4) |
| Date | 2026-12-21 |
| Reconciliation item | — (adjusts the F path `POST /agencies`, see decision 1) |
| Deciders | THYRON owner (D-15), on THYRON engineering's proposal |

## Context

Milestone M4 builds the organisation management plane ([02 §1.3](../02-platform-architecture.md)):
- agencies and their clients (F-003);
- governments, institutions and enterprises with their own hierarchies (F-002, F-013);
- workspaces, memberships and invitations (S-007);
- the module entitlement engine (F-004, F-005; C-004).

Until M4 the application role could write memberships, licences and entitlements directly. Nothing stopped a customer user from granting itself a role, or a customer from enabling a module it had not bought. ADR-0025 also left a gap: THYRON super administrators have no access to licences, so nobody at THYRON could record a contract or switch a module on.

## Decision

1. **Customers are onboarded by THYRON staff.**
   - A super administrator calls `POST /global/tenants`. In one transaction, `global.onboard_tenant()` creates the tenant (status `onboarding`), its root organisation and an invitation for its first owner.
   - This replaces F's `POST /agencies`. An agency is one of six customer categories, and onboarding any of them is a staff action through the staff identity provider ([ADR-0025](0025-global-control-plane-staff-access.md)). A customer route would let a customer token create customers.
   - The tenant lifecycle is enforced in the database:
     - onboarding → active or terminated;
     - active ↔ suspended;
     - any state → terminated.
   - A customer goes live only in an active national environment (`organisation.environment_not_active`). Its national environment never changes (`organisation.environment_fixed`).
   - While a customer is onboarding or suspended, its users cannot use the API, because principal resolution returns active tenants only.
2. **Memberships come only from accepted invitations.**
   - `POST /memberships` creates an invitation, not a membership. The response carries a one-time token (32 random bytes) once. Only its SHA-256 is stored.
   - The invited person accepts with `POST /invitations/accept`. They must be signed in to the customer identity provider with multi-factor sign-in, and the provider must have verified their e-mail address (`email_verified`). The address must be the invited one (`identity.invitation_email_mismatch`).
   - `identity.accept_invitation()` runs as the role `thyron_enrol`, which only creates users and memberships from valid invitations. Principal resolution (`thyron_authn`) is unchanged.
   - Invitations expire within 30 days, and there is one pending invitation per person, place and role. An expired invitation is marked expired when someone tries to use it.
3. **Grant authority is checked in the database (S-007).** Triggers on invitations and memberships check the caller's own active, unexpired memberships:
   - A tenant owner may grant any customer role.
   - A client administrator may grant workspace roles other than client administrator, in its own workspace only.
   - Platform and national roles are never granted to a customer user.
   - Nobody invites themselves or changes their own membership (`identity.self_grant`).
   - Memberships change only by status: active ↔ suspended → revoked. Who revoked one, and when, is recorded, and a revoked membership stays as history.
   - The last active tenant owner cannot be suspended or revoked (`identity.last_owner`).
4. **Organisation structure is the owner's.**
   - Only a tenant owner creates or changes organisations, hierarchy levels, units, workspaces and client engagements (`organisation.owner_required`).
   - Each organisation keeps its own level names and units (F-013). A workspace sits in a unit of its own organisation, never moves to another organisation, and archiving is final.
   - Only an agency has client organisations (`agency.not_an_agency`), and an engagement is always with a client (`agency.not_a_client`).
5. **Commercial records are written by a new staff role: `commercial_admin`.**
   - These people are in `global.platform_operators`, and every request runs as the database role `thyron_commercial_admin`.
   - That role keeps contracts, licences, module entitlements, milestones, invoices and payments. It reads customers and workspaces only by name and status. It has no access to content, users, accounts, cases or audit history.
   - Super administrators still have no access to licences ([ADR-0025](0025-global-control-plane-staff-access.md)). The application role can no longer write any commercial record. A customer may only record its acceptance of a milestone.
   - Contracts are recorded as draft or negotiation, then signed with who approved them. Signed terms change only by amendment (`commercial.contract_signed`).
   - A licence needs a signed or active contract (`commercial.contract_not_signed`), and its terms never change (`commercial.licence_terms_fixed`).
6. **Entitlements need the licence, the module and the country.**
   - Activation needs an active licence (`commercial.licence_not_active`) and a module that is not withdrawn (`commercial.module_withdrawn`). The national environment must not mark the module unavailable (`commercial.module_not_available_nationally`).
   - `security.module_enabled()` now also needs a live customer, national availability and a module that is not withdrawn. Deactivating, a country withdrawing a module, or suspending a customer stops the module at once (F-005).
7. **The application takes `thyron_app` explicitly.**
   - Every customer transaction begins with `SET LOCAL ROLE thyron_app`, so the database's customer rules apply whatever the login is called.
   - Every change is written to the tenant's audit chain (staff changes: to the platform chain) and, where other services react, to the outbox:
     - `organisation.tenant.onboarded` and `organisation.tenant.status_changed`;
     - `client.created`, `workspace.created`, `membership.created` and `membership.status_changed`;
     - `commercial.contract.signed`, `licence.issued` and `licence.entitlement.changed`;
     - `module.activated` and `module.deactivated`.

## Consequences

- A customer user cannot give itself or a colleague more than its own authority allows, even with a fault in the API. The same holds for its own memberships.
- A customer cannot use a module it has not bought, nor one its country does not offer.
- A tenant owner can accept the invitation while the customer is onboarding, but can use the platform only once staff take the customer live.
- Self-service purchase of modules by customers (ADR-0022) is not built; entitlements are switched by THYRON commercial administrators.
- Attribute-based rules (ABAC) beyond role, workspace and tenant are not yet built. The API's module guard is not needed for M4's routes: the database already checks the module before publishing and collection (C-005).
- Sending invitation e-mails needs the notifications service (later milestone). Until then the token is handed to the person by the inviter.
- Administration screens are not built.

## References

- [02 — Platform architecture §1.3](../02-platform-architecture.md)
- [07 — API contracts](../07-api-contracts.md) and [packages/contracts](../../../packages/contracts/README.md)
- [08 — Security](../08-security.md)
- [ADR-0003](0003-organisation-hierarchy-above-workspaces.md), [ADR-0017](0017-f-s-api-paths-govern-c-s.md), [ADR-0025](0025-global-control-plane-staff-access.md)
