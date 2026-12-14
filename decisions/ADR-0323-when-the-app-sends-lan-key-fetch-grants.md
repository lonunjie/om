# ADR-0323 — When the app sends LAN key-fetch grants and uses them on an open LAN channel (delegated; additive)

- **Status:** Accepted for engineering (delegated design decision; additive). Host policy only, in the engineering web host (`apps/web/src/host/scope/`): no Core, wire, registry, domain-separation label or audited text changes. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-14
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").
- **Builds on:** [ADR-0321](ADR-0321-lan-key-fetch-grant-inside-the-relationship.md) (grant as in-session kind 21, held grants, session start from a LAN-fetched bundle), ADR-0312 (sealed reply), ADR-0158 sections 3 and 4 (the `om-lan-v1` channel and its sealed signals), the per-contact "find each other on the same Wi-Fi" choice of the local-delivery profile (off until the person turns it on).

## Context

ADR-0321 left the host's part open: when grants are sent, and when an open LAN channel is used for the key fetch. Sending grants to every contact would tell every contact's device something about this one and would spend Core's 64-entry responder table on people who will never meet on a LAN. Asking non-technical users a new question about it would add a setting nobody understands.

## Decision

1. **No new setting.** Grants follow the existing per-contact "find each other on the same Wi-Fi" choice. A contact with that choice off gets no grant and no LAN channel from the key-fetch service; turning it off stops new grants (Core already drops what it holds on block, end and device change).
2. **When grants go out.** The host asks Core for a grant (`lan_async_key_grant`, 7 days, the longest ADR-0321 allows), sent inside the encrypted 1:1 conversation through the runtime's durable step: when the person turns the choice on, when a LAN channel to the contact opens, and on a refresh the host runs at start (a restart voids grants on both sides). At most one per contact per 24 hours from this host while it runs; a grant that could not be encrypted to the contact does not count, so the next occasion tries again. With 4 held grants per relationship (ADR-0321 rule 3) and a daily refresh, the contact holds a fresh grant whenever the two have spoken in the last week.
3. **Open channel.** When an `om-lan-v1` channel to the contact is open (opened with the host's own signal route under ADR-0158, never by this service guessing a route), the key fetch is bound to it first and every other frame goes on to the host's other drivers (direct transfer, typing). The held grant is used only when the host says this device has no 1:1 session with the contact, because each use spends a grant; a bundle that arrives when a session exists never replaces it (ADR-0321 rule 5).
4. **No discovery here.** A browser cannot find a contact on the network by itself; this service never opens, wakes or retries a connection on its own. It opens one only when the host calls it with a signal route, and only for a contact whose choice is on.

## Consequences

- With the choice on, two people who have spoken in the last week can start a session over the LAN when the Home is out of reach, with no extra question.
- Grants stay memory only on both sides; keeping them across a restart still needs its own decision about holding a capability at rest.
- Not in this slice: a screen that carries the sealed signals (QR or copy and paste) and calls the service; a session query so the host knows when to set `needSession`.
- Independent review remains required and is not claimed.
