# ADR-0376 — Setup names Cloudflare and explains the Beacon (operator decision)

- **Status:** Accepted by the operator (Majal, 2026-12-24). No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-24
- **Decided by:** operator
- **Amends:** [ADR-0354](ADR-0354-invite-first-join-on-the-inviters-beacon-and-one-button-setup.md) decisions 1 and 3, for setup pages and the guest's finish-setting-up bar.
- **Design sources read:** as the design gate lists for `apps/web` and `packages/om-ui`: the `ux_accessibility_personalization` and `client_endpoint_distribution` documents and ADRs in full; `discovery_first_contact` and `relay_reachability` by summary; [`AGENT_UX_BRIEF.md`](../docs/ux-design/AGENT_UX_BRIEF.md) and ADR-0354.
- **Design sources read for the 2026-12-24 amendment:** every `ux_accessibility_personalization` and `client_endpoint_distribution` document and ADR in full; `discovery_first_contact` and `relay_reachability` by summary; this ADR and ADR-0192.

## Context

The one setup button said "Continue with Google or Apple" and opened a Cloudflare sign-in. A person was sent somewhere the button did not name.

## Decision

For everyone who reaches setup:

1. The button says **"Continue to Cloudflare"**. The line under it names Google and Apple.
2. The heading says **"Let's set up your Beacon"**.
3. **"What is a Beacon?"** under it opens a short sheet: why a Beacon exists, that it sits in the person's own free Cloudflare account, that OM's makers do not own it and hold no key to it, and that Cloudflare, which runs it, can see facts about delivery and not the words.
4. The sheet links to [`HOW_OM_WORKS.md`](../docs/HOW_OM_WORKS.md), which links on to the technical documents.

So "Beacon only in Settings" and "no jargon in first run" no longer hold for this page.

**Invited people (amended 2026-12-24, operator).** An earlier form of this decision said invited people meet no Cloudflare or Beacon. That was never meant to be a rule. Someone who came by an invitation or a group link and reaches setup sees the same heading, explanation, button and line as everyone, and is still told who invited them. The guest's finish-setting-up bar uses the same button, line and explanation. A guest who has not reached setup keeps chatting first (ADR-0354), and the Join screen is unchanged.

## You already use OM (added 2026-12-24, operator)

People take one Cloudflare account to mean one OM. Setup used to pick the next free script name, so a second device silently got a second, separate OM.

1. When a setup sign-in finds an OM Beacon script (`om-relay`, or `om-relay-2` to `-9`) that this device did not upload itself, **nothing is created** and the permission is handed back. The page says **"You already use OM"**.
2. **Add this device** (first): the existing device-link ceremony (ADR-0192). **I lost my other device:** the existing recovery flow. **Start a separate one** (small).
3. Each choice needs this device's own Beacon, so the person signs in once more and it is made in the same account; first run then opens on the chosen page, also for someone who holds an invitation. **A linked device does not share the first device's Beacon:** joining it would need that Beacon's admission secret, which no device can hand to another today. Doing so would be a new key transfer and needs its own decision.
4. A **guest finishing setup** already has a new identity on this device, and linking takes an empty one. They are told that the two cannot be joined as they are, and may finish this one separately. Nothing is deleted.
5. **Not asked:** adding a backup Beacon in Settings, and updating or repairing one's own Beacon.

**Amended by [ADR-0377](ADR-0377-one-beacon-per-person-and-nothing-left-behind.md) (2026-12-24):** linked devices share one Beacon through an admission of their own, so point 3's last three sentences no longer hold, and points 2, 4 and 5 change as its decisions 2, 4 and 5 are built.

## Where did authority go?

Nowhere. Only words and a link change; what is set up, where, and who holds keys are as before.
