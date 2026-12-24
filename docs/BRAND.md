# THYRON — Brand identity

Status: **draft**, not adopted. The name is not yet cleared; see [NAME-CLEARANCE.md](NAME-CLEARANCE.md).

## The name

**THYRON** is a proprietary, invented name. It is not an existing Norwegian word.

### Origin story

The name echoes the Ancient Greek *thyreos* (θυρεός), the large, door-shaped shield carried in front of the body. It is the same root as "thyroid" ("shield-shaped").

> **THYRON** — from *thyreos*, the great shield.
> The intelligence behind institutional protection.

Use this as the brand's origin story. Do **not** say THYRON *is* a Greek word. Say it is *inspired by* or *echoes* *thyreos*.

A secondary Nordic echo: *Týr*, the Norse god of law, justice and oaths. Use it lightly, if at all.

### What we do not use

- **No acronym or backronym** (such as TH / YR / ON). It reads as forced and weakens the name.
- **No "Cyber" or "Intelligence" in the company name.** THYRON stands on its own; descriptors belong in the tagline and product names.

## Core idea

**INTELLIGENCE · AWARENESS · PROTECTION**

THYRON represents the ability to:

1. **Understand** emerging threats.
2. **Establish** situational awareness.
3. **Coordinate** informed institutional responses.

## Positioning

**Institutional Intelligence Infrastructure.**

THYRON is positioned as a global institutional intelligence company, not as a social-media security product. This leaves room for:

- digital crime intelligence
- public-source intelligence (OSINT)
- institutional threat detection
- information integrity
- incident response and coordination

## Tagline

**Primary:** *Intelligence Before Impact.*

**Secondary, for campaigns:** *See Beyond the Signal.*

Reserve (not for primary use):

- Awareness. Intelligence. Action.
- Protecting Institutional Integrity.
- Intelligence for a Changing World.

## Product architecture

The editions follow the owner's commercial architecture ([spec/11-commercial-architecture.md](spec/11-commercial-architecture.md), section 2). All editions use the same proprietary platform foundation.

| Edition | Description | Target customer |
|---|---|---|
| **THYRON Institutional** | Institutional intelligence and operations environment | Public institutions and regulators |
| **THYRON Enterprise** | Enterprise intelligence, monitoring and incident operations | Large corporations |
| **THYRON Agency** | Multi-client platform with client-specific workspaces | Licensed agencies |
| **THYRON National** | Nationally configurable institutional infrastructure | Governments |
| **THYRON Sovereign** | Isolated national or customer-controlled deployment | Government and sensitive institutional customers |

Capabilities are sold as specialist modules within an edition (for example Public Source Intelligence, Digital Threat Detection, Incident Management and Coordination), not as separate brands. The full catalogue and prices are in the specification.

Earlier draft of this section: two products (THYRON Intelligence, THYRON Response) with Enterprise, Agency and National as editions, and Sovereign merged into National. Replaced by the owner's five editions on 2026-12-21; Sovereign is kept separate because it is a distinct deployment model.

## Voice

- Calm, precise, institutional. No hype, no fear-selling.
- Claims are specific and verifiable.
- Write "THYRON" in capitals as the wordmark; "Thyron" is acceptable in running text.

## Open decisions

- [ ] Final adoption of the name (after clearance)
- [x] Wordmark, logo, colour palette, typography and icons: the interim visual identity was approved on 2026-12-24 (D-41) and is specified in [brand/BRAND.md](brand/BRAND.md). It replaced the provisional theme in M20: `packages/ui/src/themes/thyron.css` is generated from `brand/palette.json`, and the applications and the website use the IBM Plex fonts, the logo and the icons; a brand designer may refine it through the same tokens
- [ ] Whether to publish the *thyreos* origin story on the website
