# ADR-0351 — A device back from a long absence sends its fresh Room route to contacts in the Room over the 1:1 lane (delivery and groups, by delegation; closes the ADR-0346 residual, additive lane kind 21)

- **Status:** Accepted.
- **Date:** 2026-12-19
- **Decided by:** the project's coordinating agent by delegation, under the operator's direction of 2026-12-14 ("You decide each time ... decide according the constitution") and 2026-12-18 (push good work; construction phase).
- **Amends:** nothing. ADR-0346 left open, as its first residual, "a device away from a Room for about four weeks or more", and named the way out: "a `route_update` over the 1:1 lane to a contact in the Room, which the pass-on in decision 4 would spread. That needs a lane wire addition". This ADR makes that addition. It adds one relationship-lane kind to the W1 lane the way ADR-0207 added kind 18; it changes no existing object, label, kind or vector.
- **Design sources read:** ADR-0346 in full; ADR-0189 sections 1.1 and 1.3 as the route and lane code implements them; ADR-0207 (the kind 18 precedent: its wire, capability and vectors); the 2026-12-19 handoffs on Room route renewal and 1:1 renewal (ADR-0350); the lane and route code in `crates/om-core/src/groups/carriage.rs`, `carry.rs`, `flows/group_lane.rs` and `engine.rs` (`group_lane_flush`); [`spec/cddl/group-transport.cddl`](../spec/cddl/group-transport.cddl), [`spec/registries/om-w1-event-bodies.json`](../spec/registries/om-w1-event-bodies.json) and the event-kind tables of `om-numeric-fields.json`. Not read in full: the other documents `design_gate.py needs` lists for `crates/om-core` and `spec/` (crypto, discovery, identity, metadata, relay and time domains).

## Context

Every per-Room route lasts 30 days and is renewed at half its life (ADR-0346). A device that has been away about four weeks or more comes back knowing only routes that have ended, and its own route has ended too. It mints a fresh route, but its `route_update` frames can be sealed to nobody, and nobody can reach it: the Room stays silent for that device for good. The 1:1 chats with the same people still work (their routes last 90 days and are renewed, ADR-0350), and every Room member that is also a contact shares an authenticated, sealed 1:1 lane with the device.

## Decision

1. **New relationship-lane event, kind 21 `group.route_refresh`.** Body `{0: conversation-id, 1: bstr .cbor signed-GroupRouteRecord}`: the Room and the author device's own signed route for it. It carries `required_capabilities ["om.group.route.v1"]`; older decoders reject it. It is W1, like kinds 15 to 18 (kinds 19 and 20 are the W4 Room scope events of ADR-0307).
2. **Sent only when nobody is reachable.** When a device has just minted a fresh route for a Room (the existing `route_owed` pass) and it knows no live route of any other roster device, it also sends that route, once, as a kind 21 event to up to three contacts in the Room (Active, not blocked, one per account; lowest relationship id first). The event rides the 1:1 queue exactly like an Invite or Accept: kept by Core in `lane_out` until the 1:1 queue takes it, retried, delivered and acknowledged like a message, never shown. A device that still knows one live route sends nothing over the lane: ADR-0346's answer and pass-on already cover it.
3. **Received as the device's own `route_update`.** A receiver accepts it only if the record is signed by the lane event's authenticated author device, that device is in the Room's roster under the contact's account, and the receiver is in the Room. The record is then handled exactly as that device's own `route_update` frame: verified against the roster key, learned if newer, answered with the receiver's current route (ADR-0346 decision 3), and passed on to the rest of the roster (decision 4). What that queues goes into the receiver's outbox in the same step. Anything else is dropped with no state change, and the 1:1 payload is accepted so it is not replayed.

## Why this design

- It reuses everything: the route record, the `route_owed` pass, the lane keeper and flush, the answer and the pass-on. The only new things are one lane kind and one condition.
- It is the narrowest path that works: only a device that can reach no one sends it, at most three events per Room per absence, and only to people who are already its contacts. A contact that is online is enough; the pass-on reaches the rest.
- No new authority or metadata: the contact already knows the device is in the Room, the route is the device's own and signed, and the 1:1 lane is end-to-end sealed.

## Where did authority go?

Nowhere new. The device still mints and signs only its own route. A contact can learn it only if the device's roster key signed it and the device is the lane's authenticated author; a contact cannot forge or alter it, and the pass-on copy is verified by every receiver exactly as before.

## Residual

- A device in a Room with no contact among the members still cannot get back this way (it can be invited again).
- Both 1:1 phones off for about three months (ADR-0350's open case) also cuts this lane; that still needs the reachability repair path or a fresh introduction.
- The two prototype codecs and the CDDL tools have not been re-run on the new vectors (the batched full check before the first real release does that); the product codec replays them.

Design-Departures: none.
