// SPDX-License-Identifier: MPL-2.0
export * from "./cbor";
export * from "./bytes";
export * from "./version";
export * from "./errors";
export * from "./bodies";
export * from "./route";
export * from "./sealed";
export * from "./bundle";
export * from "./blob";
export * from "./usage";
export * from "./release";
export * from "./devices";
export * from "./media-settings";
export * from "./recovery";
export * from "./push";
export * from "./media";
export * from "./media-sfu";
export * from "./publication";
export * from "./watch";
export * from "./room";
import { USAGE_FEATURE } from "./usage";
import { RELEASE_FEATURE } from "./release";
import { DEVICES_FEATURE } from "./devices";
import { RECOVERY_FEATURE } from "./recovery";
import { PUSH_FEATURE, PUSH_GUEST_FEATURE } from "./push";
import { PUBLICATION_FEATURE } from "./publication";
import { WATCH_FEATURE } from "./watch";
import { ROOM_FEATURE } from "./room";
import { MEDIA_FEATURE } from "./media";
import { MEDIA_SFU_FEATURE } from "./media-sfu";
export { Obj } from "./fields";

/** Optional-feature ids a Home advertises in ProviderCapabilities.features (home-api.md section 1). */
export const FEATURES = {
  relayQueues: "om.relay.queues.v1",
  relayWake: "om.relay.wake.v1",
  /** `POST /v1/relay/deposit-quiet`: stored like any deposit, never a push (ADR-0387). A sender need not read this: a Home without it answers `not_found`. */
  relayQuiet: "om.relay.quiet.v1",
  /** A queue's owner may let its depositors ask whether the owner's device is connected, or when it last was (ADR-0403); `POST /v1/relay/presence`. */
  relayPresence: "om.relay.presence.v1",
  /** A dedicated queue can be retired by its admin capability and is released after a tombstone horizon (ADR-0229 section 3). */
  relayQueueRetire: "om.relay.queue-retire.v1",
  /** The Home lets only its owner create resources (queues, descriptors, key pools, intro services); see `admissionHash`. */
  admission: "om.admission.v1",
  keysPool: "om.keys.pool.v1",
  keysAnonymousFetch: "om.keys.fetch-throttled.v1",
  /** Fetching a device's bundle needs a capability its owner granted for one relationship (D4). */
  keysRelationshipCaps: "om.keys.relationship-caps.v1",
  discoveryPut: "om.discovery.put.v1",
  discoveryDelete: "om.discovery.delete.v1",
  introGate: "om.intro.v1",
  /** A bounded encrypted blob spool (put, get, delete by capability); offered only where the Home has owner admission (docs/reports/2026-11-04-attachments-home-status.md). */
  blobSpool: "om.blob.spool.v1",
  /** Kept objects of the owner's storage pool in their own bucket (ADR-0419, ADR-0425; home-api.md section 11). Owner and device admissions only. */
  pool: "om.pool.v1",
  /** The usage read of the personal limits profile (admin capability; see usage.ts). */
  relayUsage: USAGE_FEATURE,
  /** The owner reads which signed release the Home runs (ADR-0358, home-api.md section 3.6); offered only where the Home has owner admission. */
  relayRelease: RELEASE_FEATURE,
  /** RecoveryRecord store, recovery inbox and veto board (ADR-0201); offered only where the Home has owner admission. */
  recoveryStore: RECOVERY_FEATURE,
  /** Optional push wake: an empty, signed push to a browser endpoint the owner registered, only when nobody is listening (ADR-0210). Offered only where the Home has owner admission. */
  relayPush: PUSH_FEATURE,
  /** Optional: a hosted guest may register push for its own mailboxes (ADR-0354 amendment 2026-12-31). Offered with push and guest passes. */
  relayPushGuest: PUSH_GUEST_FEATURE,
  /** Optional: the Home looks at channel pages elsewhere and wakes a device when one grows (ADR-0365 amendment). Offered with push. */
  relayWatch: WATCH_FEATURE,
  mediaTurn: MEDIA_FEATURE,
  /** Group-call forwarding through the owner's forwarder, by seat index only (ADR-0305); offered only with a forwarding backend, the usage meter and owner admission. */
  mediaSfu: MEDIA_SFU_FEATURE,
  /** Guest passes and hosted guests (ADR-0354, home-api.md section 3.4); offered only where the Home has owner admission and the guest registry. */
  sponsorship: "om.sponsorship.v1",
  /** Review and tester links: throwaway accounts from a link (ADR-0461, home-api.md section 12). Only on a Beacon kept for review. */
  reviewLinks: "om.review.links.v1",
  /** One person's linked devices share this Home, each with an admission of its own (ADR-0377, home-api.md section 3.7); offered only where the Home has owner admission and the registry. */
  deviceAdmissions: DEVICES_FEATURE,
  /** The pages of a channel's append-only logs (ADR-0365, home-api.md section 9); offered only where the Home has owner admission. */
  publicationMirror: PUBLICATION_FEATURE,
  /** One queue per group, written once and read by every device of the group (ADR-0332, ADR-0420, home-api.md section 10); offered only where the Home has owner admission. */
  roomFanout: ROOM_FEATURE,
} as const;
