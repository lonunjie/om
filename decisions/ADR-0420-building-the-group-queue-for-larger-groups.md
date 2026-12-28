# ADR-0420 — Building the group queue for larger groups (ADR-0332)

- **Status:** Accepted for engineering (delegated; additive). Built in slices; this ADR records each slice as it lands. No
  release and no security claim.
- **Date:** 2026-12-28
- **Decided by:** operator, 2026-12-28: "Let's prioritize groups over 512 devices, and storage pool." The choices below are
  delegated (operator 2026-12-14: "You decide each time. If you're confident, no need to ask me.").
- **Builds on:** ADR-0332 (the design), ADR-0314, ADR-0356, ADR-0369.
- **Scope:** `groups`, `provider_reference`, `reference_client_ui`.

## Design sources read

Read in full: ADR-0332, ADR-0314, ADR-0324, ADR-0369, ADR-0128, ADR-0124, ADR-0126, ADR-0129, ADR-0130, ADR-0140,
ADR-0098, ADR-0012, ADR-0022, ADR-0075, [`METADATA_THREAT_MODEL.md`](../docs/threat-model/METADATA_THREAT_MODEL.md),
[`PRIVACY_GOVERNANCE_AUTHORITY.md`](../docs/constitution/PRIVACY_GOVERNANCE_AUTHORITY.md),
[`MULTI_RELAY_AND_DELIVERY_RESILIENCE.md`](../docs/architecture/delivery/MULTI_RELAY_AND_DELIVERY_RESILIENCE.md),
[`RELAY_AND_DELIVERY_ARCHITECTURE.md`](../docs/architecture/delivery/RELAY_AND_DELIVERY_ARCHITECTURE.md),
[`REACHABILITY_AND_OBJECT_REPAIR.md`](../docs/architecture/delivery/REACHABILITY_AND_OBJECT_REPAIR.md),
[`NOTIFICATIONS_AND_PUSH.md`](../docs/architecture/client/NOTIFICATIONS_AND_PUSH.md),
[`STORAGE_AND_BLOB_ARCHITECTURE.md`](../docs/architecture/storage/STORAGE_AND_BLOB_ARCHITECTURE.md),
[`SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md`](../docs/architecture/groups/SPACES_ROOMS_COMMUNITIES_AND_PUBLICATION.md),
[`GROUP_CHAT_ARCHITECTURE.md`](../docs/architecture/groups/GROUP_CHAT_ARCHITECTURE.md), Home API sections 1 to 3 and 9;
[`CONSTITUTION_DIGEST.md`](../docs/constitution/CONSTITUTION_DIGEST.md). Read by summary: `discovery_first_contact`,
`provider_deployment_supply_chain`.

## Decision

### Slice 1: the Beacon's group queue (Home API section 10, `om.room.fanout.v1`)

1. **One Durable Object per Beacon** holds every group queue (Durable Object class `RoomFanout`, migration `v9`), so the
   2,000-device budget of ADR-0332 rule 7 has one count. At most 10 queues, 32 MiB and 16,384 items in one queue.
2. **Capabilities are chosen by the client**, as queue capabilities are elsewhere, and a device is named only by a random
   handle that the registrar chooses, so that any holder of the registration capability can revoke it (ADR-0332 rule 3
   asks that such a holder may repeat a revocation that did not happen). The registration capability can be rotated.
3. **Items are pushed over the device's socket** as they are written. A read is for catching up only, so it keeps the
   ADR-0332 allowance of about 60 a day per device without spending the request budget on every message.
4. **Writes are held at 97% of the day's free use, not 95%** (departs from ADR-0332 rule 7): the Beacon's steps are those of
   ADR-0356 as amended (90% new queues, 97% new messages), and a fourth step would protect nothing, since a group writes a
   few hundred times a day. Reads and revocations are never held.
5. **Doorbells (ADR-0332 rule 6) are not in this slice.**

### Slice 2: sending and receiving in Core

1. **The setting** is the critical state extension `om.critical.group-delivery.v1` (Beacon address and queue name),
   changed by operation `delivery.set` (24), which needs `room.manage_security_policy`. Turning it on needs larger groups
   on and a group on the large profile; it asks for confirmation, as it shows the Beacon more. The product limit is 2,000
   devices while the group names a queue, 512 without.
2. **Each device registers its own pair** (departs from ADR-0332 rule 3, where the committer registers the joiner's). The
   registration capability goes to every member: from the device that turns the setting on, and to each newly added device
   from the one that added it, as frame `queue_access` (17), sealed under the group's queue key so that only a current
   member can make or read it. Any member may commit a change of devices (their own), so this stays within "the devices
   allowed to commit membership changes"; a member who abuses it can only make others fall back to direct delivery, and
   can be removed. Nothing is lost while a joiner registers: the queue keeps what it was sent for 7 days.
3. **After a removal** the committer replaces the capability, revokes the removed devices' pairs and writes the new
   capability to the queue under the new epoch's key. The removed devices get the Commit directly. A device that had not
   yet registered when that happens cannot do so; asking for the capability over the direct route (ADR-0332 rule 5) is
   not built yet.
4. **Queued items** are the same frames as direct ones (application, commit, key update, migration, recovery), padded to
   the delivery buckets and sealed with AES-256-GCM-SIV under the MLS exporter key `OM-ROOM-FANOUT-v1`. A device keeps
   the last three epoch keys. A frame too large for one item goes to each device as before.
5. **Fallback** is a host call that turns a queued item back into one copy per device.
6. **No leaf capability** (departs from ADR-0332 rule 4.3): there are no older builds to protect (operator 2026-12-28),
   and an unknown critical extension already stops a build that does not know it.

Measured in Core at 2,000 devices (release build, one machine, no network): a message is one item of 1,052 bytes,
0.7 s and 58 MB written; the same message sent directly is 2,000 copies, 6.2 s and 1.9 GB written. The measurement's
group was added all at once, so its change Commit is too large for one item and went directly (63 s); an ordinary Commit
of a group in use (about 31 KB, ADR-0314) fits. The stored state is about 58 MB at that size, mostly routes, which a
phone has to be measured against before any release (ADR-0332, "What a phone must show first").

### Slice 3: the host driver

1. **The queue worker** (`om-core-wasm` `group-queue.ts`) does what Core lists: replaces the capability, revokes,
   registers, writes each item once, and reads. It holds one socket per queued group while the app is on screen; without
   one it reads at most every 30 minutes, so a queued group on a hidden page is up to that late (doorbells, ADR-0332
   rule 6, are not built).
2. **Fallback** (ADR-0332 rule 5): a queue that refuses writes, or has not answered for 10 minutes, hands its items back
   to go to each device. Above 512 devices on mobile data they wait instead; "send anyway" is not built. The app is told
   with a `delivery_down` event. A browser that cannot tell whether the connection is mobile data counts as not.
3. **Turning it on** makes the queue on the admin's own Beacon, the only one they can make a queue on (it needs the owner
   admission), then names it in the group. Any other Beacon is not offered.
4. **A capability replaced within 7 days of a device being added** is sent to that device directly too, by the device
   that added it, as it may not have registered yet. A joiner added by another admin than the one removing is still not
   covered (the request over the direct route is not built).

### Slice 4: the setting on screen

1. **Where:** the group's page, under More controls, "How messages are sent". Everyone sees it once the group goes through
   a Beacon, with the Beacon's address and what it can see. A holder of `room.manage_security_policy` is offered it above
   256 devices, with the same words before the button, and can turn it off again.
2. **Only the admin's own Beacon** can be chosen. A group whose Beacon stops responding shows a notice until it answers.
3. **Not built:** ADR-0332 rule 4.4's "to anyone before they join" (the invitation carries no Beacon yet, so a person
   learns it on the group's page after joining); "send anyway" on mobile data; doorbells (a closed app gets no alerts
   from such a group); the request for the capability over the direct route (rule 5).

## Where did authority go?

As ADR-0332 rule 9: the chosen Beacon learns the number of devices and their read and write times, and can delay or drop
copies for everyone. It gets no key, no identity and no say over membership or settings.

## Consequences

- A Beacon before this slice does not list the feature, so a client does not offer it there.
- Nothing changes for any group until the app offers the setting.
- Tested end to end (`infra/cloudflare-home/test/room-runtime.test.ts`): real groups module, driver, clients and Beacon.
