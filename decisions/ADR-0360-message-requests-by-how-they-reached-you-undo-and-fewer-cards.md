# ADR-0360 — Message requests by how they reached you, a short undo, and fewer cards on the chat list

- **Status:** Accepted by operator direction (Majal, 2026-12-22: "yes build and improve on all of them", "include an undo thing in case the user pressed the wrong button"). It amends no audited text. Point 4 is changed by [`ADR-0361`](ADR-0361-own-invites-add-their-first-user-and-the-undo-shows-its-time.md): leaving OM now sends the choice instead of dropping it. Point 4 is also changed by [`ADR-0362`](ADR-0362-block-at-once-and-reversibly-accept-shows-added.md): Block acts at once. It changes [`ADR-0359`](ADR-0359-one-alerts-area-at-the-top-of-the-chat-list.md) (the 80% alert, the notifications card) and the ADR-UIUX-0019 amendment that showed What's new once on the chat list. Nothing here is released.
- **Date:** 2026-12-22
- **Decided by:** operator (that an alert is something actionable; no What's new card; requests split; an undo); the agent (the wording of the rule, the 10 seconds, where ignored requests go).
- **Builds on:** ADR-0181 (one aggregated stranger notice), ADR-0290 (public address), ADR-0295 and ADR-0319 (blocking), ADR-0359.
- **Design sources read in full:** the documents and ADRs `tools/design_gate.py needs` lists for `crates/om-core`, `packages/{om-ui,om-platform-api,om-core-harness}` and `apps/web/src`, with the constitution through [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md). **Not read:** the original constitution documents.

## Context

Requests from anyone who knew a public address sat on the chat list beside those from people the owner had invited. Accept and Block took effect on the first tap, and neither can be taken back: Accept sends a reply, and a blocked request leaves no person to unblock.

## Decision

1. **An alert is something the person can act on, or that explains why a thing they expect is not happening.** So the alerts area loses "most of today's free use is gone" (it stays in Settings > Your Beacon), What's new leaves the chat list (it stays under Help and about), and the notifications card waits while an alert is showing.
2. **Invite-link requests stay on top of the chat list.** Requests through the public address wait behind one row, "Message requests (n)", on their own page (`/requests`, so the phone's Back button closes it). Each card says which way the person came. Core reports it (`IntroductionRequest.viaAddress`); nothing on the wire changes.
3. **The stranger notice moves with them.** While requests are being dropped, the row is shown even with none waiting and says that people you invited can still reach you; the full notice heads the page. There is no silent empty inbox (ADR-0181 section 5).
4. **Undo is a delay, not a reversal.** Accept, Block and Block and report send nothing for 10 seconds and show "Undo". The choice and its clock survive moving around OM. Closing OM inside the wait sends nothing and leaves the request as it was. Block and Report keep their confirmation, and the block confirmation is issued when the block is sent.
5. **Ignore is remembered and reversible.** Ignored requests stay off the list after a restart, on this device, and are listed under "Ignored" on the requests page with "Show again".

## Consequences

- After an accept has been sent, the remedy is Block in the contact's details, which can be undone (ADR-0319).
- The 10 seconds cannot be paused or lengthened.
- The row is the only sign of a new request from the public address; there is no push or badge for it.
- The alert registry has no 80% row, so a Beacon owner first hears at 90%.
