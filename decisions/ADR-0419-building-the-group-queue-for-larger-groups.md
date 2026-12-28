# ADR-0419 — Building the group queue for larger groups (ADR-0332)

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

## Where did authority go?

As ADR-0332 rule 9: the chosen Beacon learns the number of devices and their read and write times, and can delay or drop
copies for everyone. It gets no key, no identity and no say over membership or settings.

## Consequences

- A Beacon before this slice does not list the feature, so a client does not offer it there.
- Nothing changes for any group until a later slice lets an admin turn it on.
