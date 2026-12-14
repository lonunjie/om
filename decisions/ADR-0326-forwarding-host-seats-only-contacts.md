# ADR-0326 — The forwarding host's side: who hosts, who is seated, and when seats are revoked (delegated; additive)

- **Status:** Accepted for engineering (delegated design decision; additive). Core's group-call view and `forward_call`, `@om/provider-http` and the engineering web host (`apps/web/src/core/`) only. No wire, registry, domain-separation label or audited text changes. Group calls stay off in every release (ADR-0300 rule 7). No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-14
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-14 ("You decide each time. If you're confident, no need to ask me. Just decide according the constitution if necessary.").
- **Builds on:** [ADR-0305](ADR-0305-group-call-forwarding-message-shapes.md) rules 1, 4 and 5 and its sections "Whose forwarder" and "The web client follows a grant", [ADR-0300](ADR-0300-group-call-media-routes-direct-first-then-self-hosted-sfu.md) rule 2, call review finding C-2 ([`2026-12-14-call-review.md`](../docs/handoff/2026-12-14-call-review.md)).

## Context

ADR-0305 built the participant's side of a forwarded call and left the host's side: creating the room, sealing grants, revoking seats. "Whose forwarder" says a device follows a grant only from a host who is its own device or an accepted contact's. The host's side must match it, and must say which device hosts when the first device in rule 5's order cannot.

## Decision

1. **Who may host.** A device hosts only when its own Home advertises `om.media.sfu.v1`, the device holds that Home's admission secret, and the Home is an `https` origin on the public internet (not this computer or a private network), so its followers' seat clients accept it. `@om/provider-http` offers this as `forwardingRooms()`, an owner client for `rooms`, `add`, `revoke`, `renew` and `delete`; the admission secret goes on those paths only.
2. **When it hosts.** Only past the direct cap (more than 3 other joined devices). The device first in rule 5's order (the starter, then the lowest DeviceID) hosts at once; the device at place `r` waits `r × 3` seconds and hosts only if it follows no grant by then. Places 6 and later never host, because participants stop waiting at 20 seconds. A device that cannot host simply never does, so the next one that can takes over.
3. **Only contacts are seated.** The host seats itself at index 0 and each other joined device that is its own or an accepted contact's (Core's `contacts` flag, `is_call_contact`), in host order, up to the Home's 64 seats. Core enforces it too: `forward_call` is refused with `recipient_not_a_contact` when the recipient or any device in the roster is not this device's own or an accepted contact's, so a stranger never learns the host's Home or who else is seated. A stranger to the host stays on the direct mesh or ends the call for itself, as "Whose forwarder" says.
4. **Seats follow participations.** Core's call view now carries each device's join number, this device's own, and the starter it saw, so the host names each seat by participation. A leave or a rejoin under a new join number revokes that seat at once; a new participation gets a seat from `add`. Whenever the seats change, every seated device gets a fresh grant with the whole roster, each sealed with its own capability; the host hands its own seat 0 to its own media layer. The room is renewed when it has less than 30 minutes left, and deleted when this device leaves the call or stops hosting.
5. **Two hosts.** A host that receives a grant from a host earlier in the order follows it and deletes its own room after its media has moved; a grant from a later host is ignored. Two devices can host at once only for followers to whom no earlier host is a contact: each then sees the other room's devices as not connected. This is the price of never sending a device's address to a stranger's Home.
6. **Failure.** If the Home refuses (no allowance, `quota`, a network failure), the device stops hosting this call and deletes what it made; the next device in the order may host.

## Consequences

- Nothing forwards in a release: group calls stay off. The host's side is tested with stand-ins for the Home and Core (`groupCallHost.test.ts`, `media-sfu.test.ts`, `groups_flow` `a_host_never_seats_a_device_that_is_not_its_contact`); no browser or Cloudflare account was used.
- Not built: returning a shrinking call to direct connections (a forwarded call stays forwarded until it ends), choosing the 720p layer for a speaker, and showing a device that is not in the host's room as "can't be reached privately" rather than "connecting".
