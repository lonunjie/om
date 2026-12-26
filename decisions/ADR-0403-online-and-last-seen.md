# ADR-0403 — Online and last seen

- **Status:** Accepted by operator delegation (the coordinator's ruling under the operator's direction of 2026-12-14, to decide by the constitution; the operator is told and may veto). One additive Home path and one optional wake-frame key; no new event, body or validity rule.
- **Date:** 2026-12-26
- **Class:** `additive_noncritical_extension` ([`PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md`](../docs/process/PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md)).
- **Builds on:** ADR-0210, ADR-0356, ADR-0388, ADR-UIUX-0019. ADR-0204 (typing) is unchanged.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `metadata_privacy`, `relay_reachability`, `crypto_1to1`, `identity_control_recovery`, `client_endpoint_distribution` and `ux_accessibility_personalization`; the constitution digest; the summaries for `discovery_first_contact`, `provider_deployment_supply_chain` and `time_ordering_events`; [`EVENT_MODEL.md`](../docs/architecture/events/EVENT_MODEL.md) ("Ephemeral signals") and [`MESSENGER_BASELINE_V1.md`](../docs/architecture/events/MESSENGER_BASELINE_V1.md) (the Presence row).

## Context

People expect to see whether a contact is online or when they last were. The baseline lists presence as an optional ephemeral capability under privacy policy. OM has no server that knows who is online: only a person's own Beacon sees their app connect, over the wake channel it already holds open while the app is on screen.

A message-borne signal was rejected: each one is a deposit on the contact's Beacon that is not a message, at a steady pace, spending their free allowance. A direct-channel signal, as typing uses, would rarely show anything.

## Decision

1. **One switch, "Online and last seen",** in Settings, Privacy, under More. Off until the person turns it on. This device only, neither synced nor sent.
2. **Mutual.** While it is off, this device shares nothing and asks nothing. At Hardened and Maximum Privacy it stays off.
3. **One-to-one chats only,** and never a blocked or closed contact or a pending request.
4. **The owner's Beacon answers; nothing is sent to the contact.** While on, each wake socket of a chat's mailbox says `share` as it authenticates. A holder of that mailbox's deposit capability may then ask `POST /v1/relay/presence` and gets `online`, a time, or `none`.
5. **Online** means a sharing socket was heard from in the last 100 seconds. **Last seen** is the one time the Beacon stores for that mailbox, rounded down to five minutes and no longer told after 30 days.
6. **Off means forgotten.** The first connection that does not say `share` removes the mark and the time.
7. **No oracle.** Not sharing, an unknown mailbox, a capability that is not good and a moved owner all answer `none`.
8. **Asking** happens only while that chat is open on screen, once a minute. From 80% of the free allowance the Beacon holds these requests first (ADR-0356).
9. While on, up to 64 mailboxes hold a socket instead of 16.

## What the Beacon learns and keeps

- **Already sees:** when each device connects and leaves, and each deposit's time and network address.
- **New:** that the owner shares presence; when a holder of a deposit capability asks, and from which network address.
- **Keeps:** one mark and one rounded time per chat mailbox. No list of who asked, no history.

It never learns who the contact is: the question carries only the capability that contact already deposits with.

## Limits

- Whoever turns it on shows contacts who also turned it on when the app is open on their screen. The other person's choice is not known here, so a changed client could ask without sharing; telling it would itself be a new signal.
- The answer is the Beacon's word, a hint and never proof; no line says nothing about the person.
- A chat beyond the 64th has no socket and shows nothing about us. Each of the contact's devices is asked; our own other devices share their own mailboxes.
- A Beacon that does not advertise `om.relay.presence.v1` shows nothing. The client never sends it the new frame key.

## Verification

`infra/cloudflare-home/test/presence.test.ts`, `packages/om-provider-http/src/wake.test.ts`, `crates/om-core/tests/chat_receipts.rs` (`presence_names_routes_only_while_on`).
