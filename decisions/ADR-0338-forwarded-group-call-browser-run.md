# ADR-0338 — The forwarded group-call browser run: five Chromium devices through the reference Home and a real forwarder pass; group calls stay off because V-007 is still open (delegated; additive; evidence only)

- **Status:** Accepted (delegated; additive; test evidence only). Adds an engineering browser test and a local test forwarder. No product code, frozen wire object, registry row, domain-separation label, stored field, release switch or audited text changes. Group calls stay switched off for users (ADR-0300 rule 7, ADR-0335 decision 4). No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-18
- **Decided by:** design agent under the operator's delegation of 2026-12-11 ("install all that's needed and minimize questions. Handle them yourself. Decide well.") and of 2026-12-14 ("You decide each time. If you're confident, no need to ask me.").
- **Implements:** the "browser run of a forwarded call (C-6 included)" that [ADR-0335](ADR-0335-rooms-in-signed-releases.md) decision 4 and the 2026-12-14 call review (item 6) name as the reason group calls are off; exercises [ADR-0305](ADR-0305-group-call-forwarding-message-shapes.md) and the host side of [ADR-0326](ADR-0326-forwarding-host-seats-only-contacts.md).
- **Design sources read:** ADR-0305 in full, ADR-0335, ADR-0300 rule 7, ADR-0326, the V-007 gate in [`machine/architecture_verification_gates.jsonl`](../machine/architecture_verification_gates.jsonl) with ADR-0217 and ADR-0293, `public_releases` in [`machine/repository_contract.json`](../machine/repository_contract.json), the 2026-12-15 pre-release handoff and the 2026-12-14 call review; the code run (`GroupCallMesh`, `createGroupCallMesh`, the SFU seat client, the reference Home's Realtime backend). The domain documents that `design_gate.py needs` lists for the touched paths (seven domains) were **not** read in full; the change is a test and a test tool only.

## Context

ADR-0305 forwards a group call through the call host's own Home: each device opens one connection to the forwarder the Home fronts (`om.media.sfu.v1`), publishes audio and simulcast video, pulls the other seats' tracks and opens them with the SFrame keys Core hands over; the forwarder and the Home see SDP, RTP headers and ciphertext only. Both sides were merged (client b3bc215, host a9d66d7) and tested in parts, but never end to end in a browser with media actually flowing, so ADR-0335 kept group calls off.

## What ran

1. **The test.** `apps/web/e2e/forward-call/run.e2e.ts` with its own Playwright config (`e2e/forward-call.config.ts`), kept out of the hermetic suite. A small page (`e2e/forward-call/`) drives the web client's production transport: `createGroupCallMesh`, the mesh in forwarded mode, the SFrame media worker and the seat client. The reference Home runs in workerd (`infra/cloudflare-home/test/harness.ts`) with its Realtime binding pointed at a local forwarder.
2. **The forwarder.** `infra/cloudflare-home/test/realtime-sfu.ts` serves the same Realtime HTTPS API subset as the existing stand-in (sessions, local and remote tracks, simulcast layer choice, renegotiation, close) but really forwards RTP, built on werift 0.29.4 (a WebRTC stack in TypeScript, added as a dev dependency of the reference Home). It requests a key frame from each pulled video source once a second. No Cloudflare account, app or key is involved.
3. **The call.** Five devices in five browser contexts (fake camera and microphone), seat 0 as host. An owner creates the SFU room with five seats; each device takes its send key, receive keys for the others and the forward grant with the full roster, as Core would hand them over.

## Result (2026-12-18, Chrome for Testing 153 headless): pass

- Every device went forwarded and reached every other as `active` (connected, keyed, a frame from that device opened), with no failure reported.
- Every device decoded every pulled video at the pulled layer (at most 360p; 240p here, the fake camera's low layer).
- **Silent listener:** seat 4, given no key for seat 1, never showed seat 1 as active and decoded no video from it while the forwarder still delivered seat 1's packets to it.
- **Membership rekey:** seat 2 moved to a new key id and the host kept decoding all four seats.
- **Leave and revoke (C-6):** seat 4 left, the owner revoked seat 4, the others forgot its key and took a fresh grant; no failure, the remaining four stayed active and kept decoding each other.
- About 75,000 to 88,000 RTP packets forwarded per run, both simulcast layers seen.

## Finding: the forwarder has to pass the dependency descriptor

OM's SFrame encrypts the whole encoded frame, including VP8's own key-frame bit. Chrome then learns the frame structure from the dependency-descriptor RTP header extension. When the test forwarder did not negotiate that extension, most pulled videos never decoded (one of four per receiver). With the extension negotiated at Chrome's id and passed through, all decoded. Whether Cloudflare Realtime passes the extension through was not checked here; it belongs to the real-account test (ADR-0304). Leaving VP8's header bytes unencrypted instead would change the SFrame profile and was not taken.

## Decision

1. **The run named in ADR-0335 decision 4 is done and green** for one browser engine, within the limits below.
2. **Group calls stay off.** V-007 (ADR-0217, ADR-0293) still blocks any release that offers calls: SFrame interop across at least two browser engines and one native runtime through an SFU, with reconnect and membership rekey, and an independent implementation. `calls` is not a scope of `om-open-beta-1`, and 1:1 calls are off in releases too. Turning group calls on now needs that evidence or an operator decision to waive V-007 for the beta, as ADR-0335 did for the older group blockers.
3. **How to run:** `cd apps/web && pnpm exec playwright test -c e2e/forward-call.config.ts` (Node 24, Playwright's Chromium).

## Limits of this run

- Chromium only: Firefox and WebKit could not be installed in the environment that ran it. No native runtime, no phone.
- A local werift forwarder over loopback, not Cloudflare Realtime and not a real network; no reconnect.
- Keys and the forward grant were handed to the transport directly; Core's sealing of `forward_grant` (CallSignal kind 9) and its seat bookkeeping were not part of the run.

## Consequences

- The next step toward group calls is V-007's second engine (Firefox or WebKit through the same test), a reconnect case and the real-account Realtime test, which should include the dependency-descriptor check.
- Independent review remains required and is not claimed.

## Amendment (2026-12-18, ADR-0340)

Construction phase: this ADR's release gate is now evidence gathered after release, due before the stability phase, not a blocker for the first real release. See [ADR-0340](ADR-0340-construction-phase-every-built-feature-on.md) for what ships on and what stays off.
