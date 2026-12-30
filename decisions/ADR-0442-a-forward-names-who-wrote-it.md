# ADR-0442 — A forward names who wrote it, and a person may ask not to be named

- **Status:** Accepted by the operator (Majal, 2026-12-29): "I actually like telegram's forwarding. You can see from
  whom the original message comes from. On by default but can be removed by the poster. I think we should allow for
  global setting, which one is the default for each account." Then, asked whether to build it with Carol's own display
  name and a way for people to stop their name being linked: "Let's build this. Include to let people stop their name
  being linked."
- **Date:** 2026-12-29
- **Class:** one optional field on `om.forwarded.v1`, one new non-critical extension, two synced choices (ADR-0429) and
  screens. No frozen wire object changes.

- **Amends:** ADR-0440 (off by default; names no one), ADR-0315 rule 5, and the two passages this departs from:
  [`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md) "Forwarding and provenance" and
  [`EVENT_MODEL.md`](../docs/architecture/events/EVENT_MODEL.md) "Forwarding is new authorship".
- **Departs from:** ROADMAP "What never changes": "Settings that reveal something start off". The operator chose this
  one on.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `client_endpoint_distribution`,
  `crypto_1to1`, `groups`, `identity_control_recovery`, `metadata_privacy`, `time_ordering_events` and
  `ux_accessibility_personalization`; the summaries of `discovery_first_contact` and `relay_reachability`.

## Decision

1. **A forward says "Forwarded from <name>"**, where the name is the one the first writer gave themselves. It is never
   the forwarder's nickname for them, and never the stand-in shown for a contact with no name.
2. **On unless turned off.** An account-wide switch, "Show “Forwarded from” on my forwards", sets where each forward
   starts; the list of chats to forward to has the same switch for that one forward. Off means no label at all, as
   before ADR-0440 marked one. While the setting cannot be read, nothing is marked.
3. **It travels in `om.forwarded.v1`** as `{0: 1, 1: name}`. It carries no source chat, message or account ID. An edit
   ends the whole mark (EVENT_MODEL extension rule 6).
4. **A later forward keeps the first name.** Passing on a marked, unedited message carries the name it arrived with. If
   it arrived with none, none is added: the person in between is never named as the writer.
5. **In a group, only people in the forwarder's contacts are named** (and the forwarder). A group gives no names of its
   own (ADR-0189). Anyone else's message says "Forwarded".
6. **A person may ask not to be named.** "Let forwards of my messages show my name", on by default. Turned off, each
   message they send carries `om.no-forward-name.v1`, value `{0: 1}`, non-critical. A forwarder's OM leaves the name out
   when the message carries it, or when the writer's newest message in that chat does, so it covers older messages once
   they write again. The forward then says "Forwarded".
7. **Both choices are synced between the account's own devices** (ADR-0429, ADR-0148) as `forwarding` records. They are
   not in backup files, so a restore with no other device starts again from on.

## What others can learn

- The people a message is forwarded to learn the writer's chosen name, even if they do not know that person. No ID, chat
  or message of the source goes with it, so it is not a way to reach or track them.
- The name cannot be proven. Whoever sends a message can write any name in the label.
- Not being named is a request. OM honours it; an older build or another program need not. Nothing stops anyone copying
  words and saying who wrote them.
- The ask tells the people in a chat that this person does not want to be named on forwards.
- A Beacon learns nothing: both extensions are inside the sealed message.

## Where did authority go

Nowhere. The label is the forwarder's statement about the message they send, and the ask is the writer's statement about
their own. Neither grants or removes any right.
