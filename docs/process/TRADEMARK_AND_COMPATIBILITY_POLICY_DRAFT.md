# Draft: name and compatibility policy (PR-003)

- **Status:** DRAFT for counsel review. Not in force. No trademark is registered and none is claimed.
- **Date:** 2026-12-12
- **Gate:** PR-003 `trademark_compatibility` (claim `official_compatibility`). Principles from [`LICENSING_AND_CONTRIBUTION_POLICY.md`](../constitution/LICENSING_AND_CONTRIBUTION_POLICY.md) section 7.
- **Until it is in force:** nothing OM ships calls itself "official" or "certified", and the beta is named "OM (beta) by SeedLife".

## 1. The rule this policy must keep

No trademark license is ever needed to implement OM, interoperate with it, or say so truthfully. The name exists to stop people being misled, not to control who builds on the protocol. If stewardship of the name fails, the code and the protocol stay usable under another name.

## 2. What anyone may do without asking

- Say truthfully that software "works with OM", is "OM-compatible", or "implements the OM protocol", and name the protocol version.
- Use the name "OM" to refer to the project, the protocol or the official client, in text, reviews, teaching and news.
- Distribute unmodified official builds under their own name, as long as they stay unmodified.

## 3. What needs a different name

- A modified client or Home, or a fork, uses its own name and icon as its leading identity. It may say "based on OM" or "OM-compatible".
- Nothing may imply endorsement by the project or by SeedLife, or present itself as the official client, a security update for it, or its support channel.
- No one may use a name, icon or address designed to be mistaken for OM's (for example a look-alike domain or store listing). This is the impersonation the policy exists to stop, because people install the wrong messenger and trust it with their messages.

## 4. What "official" means

"Official" is not a property of a name. A build is official when it verifies against the project's release roots and transparency log (ADR-0077, ADR-0130), whatever origin served it. Users and stores are told to check that, not the name. A project-run listing in a store is one more channel for the same signed build (ADR-0178).

## 5. Compatibility claims

- "OM-compatible" is a self-declaration. There is no certification program and the project does not grant one.
- A compatibility claim should name the conformance vector set and protocol version it passes. A claim that a published vector set disproves is misleading under section 3.
- A future certification mark, if one is ever created, is optional, must be free to use for any implementation that passes the public vectors, and can never be required to interoperate.

## 6. Reports

Impersonation goes to the private GitHub report form with the title `OM impersonation`. The project can ask a store or host to act; it has no power over independent implementations that follow this policy.

## 7. For counsel

Whether to register "OM" (a short, generic-looking mark) at all, or only a logo and "OM by SeedLife"; in which jurisdictions; and whether section 5's self-declaration needs a disclaimer.
