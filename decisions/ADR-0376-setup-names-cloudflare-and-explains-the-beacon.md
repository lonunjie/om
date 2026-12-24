# ADR-0376 — Setup names Cloudflare and explains the Beacon (operator decision)

- **Status:** Accepted by the operator (Majal, 2026-12-24). No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-24
- **Decided by:** operator
- **Amends:** [ADR-0354](ADR-0354-invite-first-join-on-the-inviters-beacon-and-one-button-setup.md) decisions 1 and 3, for the owner's own setup only.
- **Design sources read:** as the design gate lists for `apps/web` and `packages/om-ui`: the `ux_accessibility_personalization` and `client_endpoint_distribution` documents and ADRs in full; `discovery_first_contact` and `relay_reachability` by summary; [`AGENT_UX_BRIEF.md`](../docs/ux-design/AGENT_UX_BRIEF.md) and ADR-0354.

## Context

The one setup button said "Continue with Google or Apple" and opened a Cloudflare sign-in. A person was sent somewhere the button did not name.

## Decision

For someone setting up their own:

1. The button says **"Continue to Cloudflare"**. The line under it names Google and Apple.
2. The heading says **"Let's set up your Beacon"**.
3. **"What is a Beacon?"** under it opens a short sheet: why a Beacon exists, that it sits in the person's own free Cloudflare account, that OM's makers do not own it and hold no key to it, and that Cloudflare, which runs it, can see facts about delivery and not the words.
4. The sheet links to [`HOW_OM_WORKS.md`](../docs/HOW_OM_WORKS.md), which links on to the technical documents.

So "Beacon only in Settings" and "no jargon in first run" no longer hold for this page.

**Invited people.** Someone who came by an invitation or a group link meets no Cloudflare, Beacon or GitHub before choosing to set up their own: the setup page they reach without that choice, and the guest's finish-setting-up bar, keep the earlier heading, button and line, with no explanation control. Pressing "Set up on my own instead" is that choice.

## Where did authority go?

Nowhere. Only words and a link change; what is set up, where, and who holds keys are as before.
