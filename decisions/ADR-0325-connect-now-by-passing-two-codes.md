# ADR-0325 — "Connect now": two people on the same Wi-Fi pass two codes between their screens to open the LAN channel (delegated; additive)

- **Status:** Accepted for engineering (delegated design decision; additive). Shared UI (`packages/om-ui/src/conversations/`) and the engineering web host (`apps/web/src/host/scope/`) only, behind the same host flag as the same-Wi-Fi switch, which is off in releases. No Core, wire, registry, domain-separation label or audited text changes. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-14
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").
- **Builds on:** [ADR-0158](ADR-0158-lan-delivery-profile-v1.md) section 3 (the sealed `LanSignalEnvelopeV1` "may be exchanged through a local endpoint, copy/paste, or QR"), [`LAN_RENDEZVOUS_AND_OFFLINE_LOCAL_MODE.md`](../docs/architecture/network/LAN_RENDEZVOUS_AND_OFFLINE_LOCAL_MODE.md) (QR/manual is the universal fallback; browsers need not discover), [ADR-0323](ADR-0323-when-the-app-sends-lan-key-fetch-grants.md) (the host opens a channel only with its own signal route).

## Context

ADR-0323 left the route for the sealed offer and answer to a screen. A browser cannot find the other device by itself, so two people who want their devices to talk straight across the Wi-Fi need a way to pass two sealed envelopes that a person who cannot configure Wi-Fi can follow.

## Decision

1. **Where.** A "Connect now" button under the contact's "Find each other on the same Wi-Fi" switch, shown only while that choice is on and the host can carry a channel. No new setting.
2. **How.** "Do this together, side by side." One person taps "Show my code", the other "Scan their code"; then they swap. The device going first seals the offer (the initiator); the other opens it and shows its sealed answer. Each code is shown as a QR code and as text with "Copy my code"; each can be read by the camera or pasted, so a device with no camera still works (the code can be sent another way, because Core sealed it for this contact only).
3. **The code.** The envelope's bytes in base64url behind the prefix `OMWIFI1:`. It is presentation only, not a wire format: the host turns it back into the same envelope before Core opens it. The prefix tells a code apart from a link or a stray paste at once; base64url is a third shorter than hex, so a usual data-channel offer fits one QR code (2,048 characters at most). A code that does not fit shows as text only.
4. **What the person is told.** A paste that is not a code: "That isn't a code from OM." A code Core refuses (another person's, an old one, another attempt's): "That code isn't from them, or it's old. Start again with the code on their screen now." A channel that does not open: "Couldn't connect. Check that you are both on the same Wi-Fi, then try again." Connected: "While you are both on this Wi-Fi, your messages go straight across." The words never say LAN, offer, answer or signal.
5. **Authority.** Unchanged: Core seals and opens both envelopes for this contact (ADR-0158), the channel authenticates nothing, and the open channel goes to `LocalLinkService.attach` (ADR-0323), which binds the key fetch and hands other frames to the host. The screen never retries or reconnects by itself; cancel closes the attempt.

## Consequences

- With the choice on, two people side by side can open the channel with two scans, or two pastes.
- Not in this slice: wiring the service into the engineering entry (it does not build a `LocalLinkService` yet), a Core query so the host knows when to set `needSession`, calling `refresh` at start, a multi-QR code for an unusually long offer, and keeping grants across a restart.
- Independent review remains required and is not claimed.
