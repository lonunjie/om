# ADR-0332 — Home fan-out for larger Rooms: one Room queue on the Home the admin chooses, read by capability, never the default (delegated; additive; design only)

- **Status:** Accepted for design (delegated design decision; additive). Design and estimates only: nothing is built, no registry entry, exporter label, Home feature or wire field is allocated, and no audited text changes. Profile 4 keeps its product cap of 256 leaves (512 only with the off-by-default switch, ADR-0324) until the steps below are built and measured. No security claim: the beta keeps saying "not independently audited; no security claims".
- **Date:** 2026-12-15
- **Decided by:** crypto agent under the operator's delegation of 2026-12-11 ("Handle them yourself. Decide well."), 2026-12-12 ("Complete as many as you can autonomously.") and 2026-12-14 ("You decide each time. If you're confident, no need to ask me. Just decide according the constitution if necessary.").
- **Builds on:** ADR-0314 decision 2.2 (this is the Home fan-out ADR it asks for) and decision 5 (2,000 devices once fan-out exists), ADR-0317 (large bodies through a BlobStore), ADR-0324 (profile 4 and the switch), ADR-0331 (monthly key updates, the main Commit traffic at 2,000 leaves), ADR-0142 and ADR-0189 (one sealed bucket per frame per destination device, unchanged for every Room that does not choose fan-out).
- **Design sources read:** ADR-0314, ADR-0317 and ADR-0331 in full; the crypto handoff note [`2026-12-12-crypto.md`](../docs/handoff/2026-12-12-crypto.md); sections 5, 6 and 7 of [`METADATA_THREAT_MODEL.md`](../docs/threat-model/METADATA_THREAT_MODEL.md); the free-plan and billing section of [`CLOUDFLARE_REFERENCE_DEPLOYMENT.md`](../docs/architecture/providers/CLOUDFLARE_REFERENCE_DEPLOYMENT.md); the reference Home's operational limits (`infra/cloudflare-home/src/limits.ts`: the 4 MiB, 32 MiB blob spool); the free-plan request ceilings used in [`2026-11-13-limits-profile.md`](../docs/reports/2026-11-13-limits-profile.md) and [`2026-11-22-sqlite-home-real-host-and-capacity.md`](../docs/reports/2026-11-22-sqlite-home-real-host-and-capacity.md); [`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md) C-07 and C-69; the head of `crates/om-core/src/groups/carry.rs` (per-Room routes). Not read for this job: the rest of the documents [`tools/design_gate.py`](../tools/design_gate.py) lists for the relay, provider, metadata-privacy and crypto domains, the Home API specification itself, ADR-0142, ADR-0189 and the reachability and object-repair document; their rules are taken from ADR-0314's and ADR-0317's citations. The building jobs must read them.

## Context

Today a sender seals one copy of every Room frame to every destination device's per-Room route, which lives on that device's own Home. At 2,000 devices a 200-byte message costs the sender about 2.1 MB of upload (ADR-0314 estimates), which no phone can pay for an ordinary chat. ADR-0314 decision 2.2 says the fix is fan-out by a Home the Room's admin chooses: the sender uploads one copy and that Home delivers it. ADR-0314 accepts that this Home learns which devices are in the Room, as a metadata cost the admin chooses knowingly, and never as the default for small Rooms. The metadata threat model (section 6) allows a large-Room profile to expose more structure only if it declares the extra exposure. This ADR decides the shape, the keys, the costs on a free-plan Home, the failure and abuse cases and what a phone must show first.

## Decision

1. **Shape: one Room queue that devices read, not deposits the Home makes.** The chosen Home keeps one append-only queue per Room. A sender writes one copy; each device reads what is new since its cursor, as one batch, when it connects, and an online device that keeps a socket open to that Home gets new copies pushed over it. The Home never writes into the devices' own queues except for the bounded doorbell of rule 6. Not chosen: a Home that deposits one copy into each device's own Home. That needs every device's deposit capability and Home address (more metadata), costs the Room's Home about 2,000 outgoing requests per message (far past a free plan's per-request subrequest limit and daily budget, see the estimates) and moves the load onto every member's Home.

2. **What the Home holds is wrapped under a per-epoch Room key.** Each copy is the same `GroupTransportFrame` body a direct frame carries today (application, commit, key update, `large` pointer, leave request), encrypted with a key every member of the current MLS epoch derives from the group's exporter (label `OM-ROOM-FANOUT-v1`, reserved here, allocated when built) and padded to the ADR-0142 buckets. Nothing on the queue shows the MLS group id, the epoch or the sender: the Home sees random-looking bytes of a bucket size, as a relay does today (threat model section 5). A receiver tries the current epoch's key and the previous one; a copy that opens under neither is held for a missing Commit as a direct frame is, or dropped. A removed device cannot open anything written after the Commit that removed it. **Welcomes never go through the queue**, because a joiner has no epoch key yet: they stay direct, sealed to the joiner's own route, with the tree as a `large` blob (ADR-0317).

3. **Access is by capability, one pair per device.** The Room's Home mints, per device, a read capability and a write capability for the Room's queue. They are random, scoped to one queue, revocable, and carry no DeviceID or AccountID. They travel only end to end: the device that commits an add registers the joiner's pair and puts it in the sealed direct Welcome frame; existing members receive the queue's address and their pairs in a sealed route-update frame when the Room turns fan-out on. One Room registration capability, held by the devices the Room's policy lets commit membership changes, lets them register and revoke pairs. The device that commits a removal revokes the removed devices' pairs when its Commit is accepted (G10); any holder of the registration capability may repeat a revocation that did not happen.

4. **Turning it on is the admin's signed choice, never the default.**
   1. It is a Room setting in the signed Room state (`delivery`: `direct`, or `home` with the chosen Home's descriptor), changed only by devices the Room's policy allows to change settings. A field for it is allocated when built.
   2. It exists only in profile-4 Rooms with larger Rooms turned on (ADR-0324). The client offers it when a Room passes 256 devices and requires it before admitting past 512. Smaller Rooms cannot turn it on.
   3. It can be turned on only when every leaf advertises support (an OM capability value in the leaf, allocated when built), and only on a Home that advertises the Room-queue feature (`om.room.fanout.v1`, reserved here) with enough remaining capacity (rule 7).
   4. Wording, shown on the Room's info screen and to anyone before they join: "Messages in this Room go through *Home name*. That Home can see how many devices are in this Room and when they read, but not what anyone says or who they are." Turning it off returns the Room to direct delivery, which at that size is slow and uses a lot of data; the client says so before the admin confirms.

5. **Direct delivery stays and is the fallback.** Every device keeps its own per-Room route, exactly as today. When the Room's Home refuses a write (over its limit, capability revoked), or cannot be reached for 10 minutes, a sender falls back to sealing per device. Above 512 devices that costs megabytes per message, so the client does it on Wi-Fi without asking and on mobile data only after the person taps to send anyway, and it shows "This Room's Home isn't responding". A device whose read is refused while it is still in the MLS group shows "Can't reach this Room's Home" and asks for a new pair over its direct route; the existing route-repair path applies. So a Home that fails or misbehaves can delay a Room, but never cut it off for good (C-69: survives failure, fewer irreplaceable authorities).

6. **Doorbells for closed apps, bounded.** A device that wants alerts when its app is closed gives the Room's Home its own per-Room route for doorbells (its choice; it tells that Home where its own Home is). The Room's Home sends it at most one doorbell an hour, and only while the device has unread copies and no open socket. A doorbell is a structurally valid sealed envelope whose content is only a hint to read the queue; a forged or replayed doorbell costs the device one read and nothing else. A device that gives no doorbell route reads the queue when its app opens.

7. **Free-plan budget, enforced by the Home.** The Room's Home counts the read capabilities it holds, across all Rooms, and refuses new registrations past its fan-out budget (an operational value; 2,000 by default on a free plan). It reports the Home's existing soft state at 80% and refuses writes at 95% of the daily request ceilings, so senders fall back (rule 5) instead of the Home failing hard. Every read capability has its own token bucket (operational default: about 60 reads a day with a burst of 10), so one device cannot spend the Room's budget.

8. **Large bodies at 2,000 need a BlobStore past the free spool.** A joiner's Welcome tree is about 12 MB at 2,000 devices; the reference Home's free spool takes at most 4 MiB per object and 32 MiB in all. So: without a larger BlobStore, the client caps a fan-out Room at the size whose Welcome fits the spool (about 650 devices). Past that, the admin must have enabled a BlobStore with larger objects on the Room's Home (for example R2, whose free allowance may still need a payment method; rechecked at setup as for ADR-0304). OM never turns on a paid resource. While the Room has fan-out, its `large` blobs go to the Room's Home BlobStore, so one place holds the Room's large bodies and its budget is planned once. The 8 MB limit of the WASM bridge's JSON path (crypto handoff) also needs a binary path before the 2,000 step.

9. **Where did authority go?** The chosen Home gains: the count of the Room's devices and their read and write times (as capabilities, not identities); the own-Home address of each device that asked for doorbells; and the power to delay or drop copies for everyone, which rule 5 bounds. It gains no power over content (it has no epoch key), over membership (admission is a Welcome and a Commit, which it cannot make; a reader it adds on its own learns nothing but sizes and times), or over the Room's settings (signed state). The admin gains the choice of Home, visible to every member before and after joining. Members keep the choice to leave.

## Estimates for the Room's Home, per day

Assumptions: 200 messages a day; key updates as ADR-0331 (every device about monthly above 256 leaves); 10 membership Commits a day; each device connects to the Room's Home 10 times a day (opening the socket and one catch-up read, about 2 requests each); at most 8 doorbells a day per device; free-plan ceilings of 100,000 Worker requests and 100,000 Durable Object calls a day, 50 outgoing subrequests per request, and 5 GB of Durable Object storage, all as last known and to be checked on the day of building. Values are "about".

| | 512 devices | 2,000 devices |
|---|---|---|
| Writes (messages, key updates, Commits) | about 230 | about 280 |
| Reads (sockets and catch-up) | about 10,200 | about 40,000 |
| Share of the daily request ceiling | about 11% | about 41% |
| Doorbells (outgoing; one request each on members' own Homes) | about 4,100, in about 80 alarm runs | about 16,000, in about 320 alarm runs |
| Kept for 7 days | about 5 MB | about 16 MB |
| Served to devices | about 0.35 GB | about 4.6 GB |
| Sender upload per 200-byte message | about 1 KB | about 1 KB |
| Load on each member's own Home from this Room | at most 8 doorbells instead of about 230 deposits | at most 8 doorbells instead of about 280 deposits |

So one free-plan Home can carry about one 2,000-device Room or about four 512-device Rooms under these assumptions. What each device downloads does not change: it receives every frame once either way, about 2 MB a day of key updates at 2,000 devices (ADR-0314). The bytes the Home serves are Worker egress, which the free plan does not charge for as last known.

## Failure and abuse cases

| Case | What happens |
|---|---|
| The Room's Home is down or over its limit | Senders fall back to direct delivery (rule 5); readers retry; nothing is lost while copies are within their 7-day life. |
| The Home drops or delays copies for some devices | The same power any relay has. A missing Commit shows as held frames; held past a timeout, the device asks a member over its direct route (object repair). A Home cannot show different content to different devices, because there is one copy. |
| The Home replays or reorders copies | Duplicates are dropped by Core as today; MLS orders within the Room. |
| The Home inserts copies | It has no epoch key; anything it writes fails to open and is dropped. |
| A member floods the queue | Its write capability's rate limit, then revocation by a holder of the registration capability. |
| A member reads in a loop to spend the budget | Its read capability's token bucket (rule 7). |
| A removed device keeps reading | Its pair is revoked (rule 3); if revocation is late it reads only copies it cannot open, and learns sizes and times. |
| A holder of the registration capability revokes honest devices | Those devices see "Can't reach this Room's Home" and are still reachable directly (rule 5); the Room's members can change the policy that gave that device the capability. |
| A read capability leaks | Anyone holding it learns sizes and times of the Room's traffic until it is revoked; content stays sealed. |
| The admin chooses a Home that logs everything | Declared exposure (rule 4.4, rule 9); every member sees which Home before joining and may leave. |
| A forged doorbell | Costs the device one read. |

## What a phone must show first

Before any release admits more than 256 devices, a mid-range phone on mobile data must be measured at 512 and 2,000 leaves, against the V-022 budgets, and the limit is lowered if it fails:

1. Joining: downloading, verifying and storing the Welcome and tree (about 3 MB and 12 MB): time, peak memory inside the WASM Core, battery.
2. Processing one typical Commit (about 31 KB) and one worst Commit (about 50 KB, 16 adds) at those sizes: time and memory, including the tree hash.
3. A day of key updates (about 2 MB at 2,000 devices) plus 200 messages: data used and battery, with the Room socket open three hours.
4. Catching up after 7 days offline: bytes, time, and whether held Commits resolve in order.
5. The epoch exporter and the trial opening of rule 2 at a key update rate of one every 20 minutes.
6. On the reference Home: requests per device per day under real use, and the CPU time of a doorbell alarm run of 50 sealed doorbells against the free plan's per-request CPU limit.

## Alternatives considered

- *The Home deposits into each device's own Home:* rejected, rule 1.
- *Make fan-out the default:* rejected by ADR-0314 (C-07, C-69); small Rooms keep direct delivery.
- *Send the MLS message to the Home without an OM wrap:* rejected; it shows the group id and epoch to the Home (threat model section 5).
- *Put Welcomes on the queue under a joiner key:* not needed; a Welcome is one per added batch and already goes once through a blob.
- *Several Homes fan out one Room for redundancy:* deferred. It doubles the exposure and the cost; the direct fallback already covers an outage. A later ADR may add it.
- *Doorbells by default for every device:* rejected; giving the Room's Home one's own Home address is each device's choice.

## Consequences

- Nothing changes now: no registry entry, exporter label, Home feature, wire field or Core code; the larger-Rooms switch stays off, the shipped cap stays 256, Rooms stay hidden (ADR-0301).
- The jobs to build it, in order, each reading the design-gate documents for its paths: the Room queue in the Home API and the reference Home (feature `om.room.fanout.v1`, capability pairs, registration capability, rate limits, budget, doorbells); the Core wrap and the route-update and Welcome records that carry the queue's address and pairs; the signed `delivery` setting, the leaf capability and the wording; the WASM bridge's binary blob path; then the phone measurement above. Only after that may the product cap go past 512.
- Declared for the threat model (section 6): a Room with Home fan-out shows its chosen Home the number of its devices and their access times, and, for devices that asked for doorbells, their own Homes.
