# ADR-0456 — Scheduling and stickers in a reply thread, and following, muting and listing threads

- **Status:** Accepted. The operator asked for what [ADR-0426](ADR-0426-reply-threads-in-groups.md) left unbuilt; the choices below are by the agent under [`PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md`](../docs/constitution/PROJECT_PHILOSOPHY_AND_ANTI_CAPTURE.md) P-09 (ADR-0379), and the operator may change them. It makes no security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-30
- **Class:** local behaviour, screens, the account's own private settings, and one optional field on the Core sticker intent. No wire object, registry or CDDL changes.
- **Amends:** ADR-0426 point 4 (scheduled messages were offered outside a thread only) and its list of what is not built.
- **Builds on:** ADR-0224, ADR-0418, ADR-0423 (scheduled send), ADR-0429 and ADR-0434 (following and muting a topic).
- **Design sources read:** in full, the documents and ADRs that the design gate lists for `client_endpoint_distribution`, `crypto_1to1`, `groups`, `identity_control_recovery`, `metadata_privacy` and `ux_accessibility_personalization`; as summaries, `discovery_first_contact`, `relay_reachability` and `time_ordering_events`.

## Decision

1. **Scheduling.** A message can be scheduled from inside a thread. The held message keeps the thread's first message and goes into that thread when it is sent; the list of waiting messages says "Thread". Taking it back to edit opens the thread. If the first message is gone by then, the message is not sent and the person is told: it never moves to the group.
2. **Follow and mute one thread.** Anyone may follow or mute the thread they have open. It is kept and carried to the person's other devices exactly as a topic choice is (ADR-0429, ADR-0434), in the same private item, with the id of the thread's first message where a topic id would be: both are random and cannot be taken for one another. Follow alerts even in a muted group, and a muted thread counts and alerts only where it names the person and is not announced above the group's messages. A choice about a thread wins over one about its topic. As with topics, this holds while OM is open.
3. **All threads.** The group's page lists every thread that has a reply, the one replied to last first, with who started it, how it starts, the number of replies and how many are new, and whether it is followed or muted. It is read from the messages this device holds and nothing new is stored.
4. **Stickers.** A sticker can be sent from inside a thread and goes into it. Core's sticker intent takes the thread's first message, as its other send intents do, and writes it into the message's existing thread field. A one-to-one chat ignores it.

## What others can learn

Nothing new: a scheduled message looks like any other when it goes out, and nobody is told that a thread is followed or muted.

## Not covered

- Polls in a thread. `poll.create` has no thread field in the frozen group wire, so this needs a design decision.
