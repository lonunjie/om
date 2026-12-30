# ADR-0456 — Scheduling into a reply thread, and following, muting and listing threads

- **Status:** Accepted. The operator asked for what [ADR-0426](ADR-0426-reply-threads-in-groups.md) left unbuilt; the choices below are by the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09 (ADR-0379), and the operator may change them. It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-30
- **Class:** local behaviour and screens. No wire object, registry or CDDL changes.
- **Amends:** ADR-0426 point 4 (scheduled messages were offered outside a thread only).
- **Builds on:** ADR-0224, ADR-0418, ADR-0423 (scheduled send).
- **Design sources read:** in full, the documents and ADRs that the design gate lists for `client_endpoint_distribution`, `groups` and `ux_accessibility_personalization`; as summaries, `discovery_first_contact` and `relay_reachability`.

## Decision

1. **Scheduling.** A message can be scheduled from inside a thread. The held message keeps the thread's first message and goes into that thread when it is sent; the list of waiting messages says "Thread". Taking it back to edit opens the thread. If the first message is gone by then, the message is not sent and the person is told: it never moves to the group.

## What others can learn

Nothing new: a scheduled message looks like any other when it goes out.

## Not covered

- Polls in a thread. `poll.create` has no thread field in the frozen group wire, so this needs a design decision.
- Stickers in a thread. The wire allows it (a sticker is a message), but Core's sticker send takes no thread yet.
