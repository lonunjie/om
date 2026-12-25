# ADR-0383 — A device that comes late, or restarts, finds a running group call

- **Status:** Accepted for engineering (no wire change, no new validity rule).
- **Date:** 2026-12-25
- **Decided by:** the agent, under ADR-0379 (P-09).
- **Class:** `additive_noncritical_extension` ([`PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md`](../docs/process/PROTOCOL_EVOLUTION_AND_CHANGE_CONTROL.md)).
- **Amends:** ADR-0293 (build notes: what is kept over a restart), ADR-0382 (Limits). **Builds on:** ADR-0300, ADR-0305, ADR-0380.
- **Design sources read:** in full, the documents and ADRs the design gate lists for `groups`, `crypto_1to1`, `identity_control_recovery`, `metadata_privacy` and `time_ordering_events`, and [`CALLS_AND_REALTIME_MEDIA.md`](../docs/architecture/calls/CALLS_AND_REALTIME_MEDIA.md); the summaries of `client_endpoint_distribution`, `discovery_first_contact`, `relay_reachability` and `ux_accessibility_personalization`; ADR-0293, 0300, 0305, 0379, 0380 and 0382.

## Context

Joining a running call needs membership only. But a device learns of a call only from the joins it receives, and nobody says them twice. A new member, a newly linked device and an app that was closed for a moment showed no call to join. Call signalling is not part of the chat (ADR-0293, ADR-0300), so a message in the chat is not a way out.

## Decision

1. **Whoever is in the call tells the newcomer.** When a device comes to the group, each device in the call sends it, and only it, its own join again: the same join number and the same public join key, as an ordinary encrypted call signal. It does so at once and again after 5 seconds, 1 minute and 10 minutes, because a signal that overtakes the newcomer's Welcome is lost. It says it once more when the newcomer joins the call.
2. **A repeated join starts nothing.** A device that knows the join drops it as a repeat, as before. A newcomer does not take the sender for the one who started the call, and orders forwarding hosts by DeviceID (ADR-0305 rule 5). If it took the next one to join for the starter, it drops that as soon as it is told a join it never got: only a newcomer is told one again. Any other signal of a device whose join it never got proves nothing, because one signal can be lost, so a device that was there at the start keeps the starter it knows.
3. **A restart keeps which calls run.** The profile keeps, for at most 64 running calls, who is in the call, their join numbers, last sequence numbers and public join keys, and who started it. Own join keys, chains and media keys stay in memory only. The record goes when the call ends, and is not used when nobody was heard in the call for 12 hours. Before a device joins a call it knows of, it first reads what waits for it in its groups, so that somebody removed while the app was closed or offline gets no key. While none of its mailboxes answers, it does not join, and the app says that the call could not connect. Starting a call needs no such wait: nobody is in it yet.
4. **A restart still leaves the call.** The next start tells the others so, once. They no longer show a device that is not there, and the person can join again.
5. **Of several calls in one group, the app shows the one most people are in.** It shows the call this device is in; otherwise the one with the most people (accounts, not devices); between equals the one this device has known longest, also over a restart. The CallID never decides: its maker chooses it, so a member could put a call of their own before the running one. One person alone cannot take the place of a call that two others are in.
6. **A device is in one call of a group at a time.** Joining or starting another call of the group leaves the last one, and every receiver counts it so, even when the device did not say that it left. A group therefore never has more running calls than devices, without a number that could refuse somebody's real call. The 64 kept calls are first those this device is in, then each group's call known longest, so a group with many calls pushes out no call of another.

## Where did authority go?

Nowhere. Every device speaks for itself, authenticated by the group. The receiver applies the same checks as to a first join, and knowing of a call opens no media: keys go only to devices that joined.

## Privacy

The newcomer learns what every member can see: which devices are in the call. A provider sees up to five more sealed envelopes per newcomer and device in the call. The kept record is inside the encrypted profile and holds nothing secret.

## Limits

- A device joins as soon as one of its group mailboxes was read, so that an old Home that never answers again does not end calls. A removal that waits only at a Home that is down, or a held message that still needs an account's newest state, may then arrive after the join. The person removed could open the media keys sent until it does, as with any device that is behind.
- An app from before this decision tells newcomers nothing. A newcomer that has such an app does see the call.
- A newcomer drops the join of a member who may not start calls (ADR-0293), so a call with only such members in it stays hidden from it.
- A device that is added just before somebody joins may miss that one join if it arrives before the Welcome.
- Two people who start a call at the same moment are each in their own. Others see one of the two; the two are not moved together, because joining a call turns the microphone on and stays the person's own act.
- Where an app stops during a call and is never opened again, the others keep counting its device as in the call until they restart after the 12 hours, or it is removed from the group.
