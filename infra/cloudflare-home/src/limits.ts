// SPDX-License-Identifier: AGPL-3.0-or-later
// Operational limits of this Home. They are implementation parameters, never protocol constants (CLOUDFLARE_REFERENCE_DEPLOYMENT.md);
// they are advertised in ProviderCapabilities.limits and every one fails with a typed `quota`, `payload_too_large` or `rate_limited`.

export const DAY = 86_400;

export const LIMITS = {
  /** Largest SealedDeliveryEnvelope: 131088-byte ciphertext, 1120-byte HPKE enc and a few dozen bytes of framing. */
  maxDepositBytes: 133_000,
  maxQueueItems: 512,
  maxQueueBytes: 16 * 1024 * 1024,
  /** Retention bound; a sealed wrapper's own authenticated expiry may be shorter, never longer (SEALED_SENDER_DELIVERY_PROFILE section 7). */
  maxRetentionSeconds: 14 * DAY,
  defaultRetentionSeconds: 7 * DAY,
  /** spec/registries/om-time-fields.json default skew. */
  skewSeconds: 300,
  /** Per deposit capability token bucket. */
  depositBurst: 30,
  depositRefillPerSecond: 1,
  /** Wake channel (feature om.relay.wake.v1): sockets one queue holds at once, authenticated or not. */
  maxWakeSockets: 8,
  drainPageItems: 64,
  drainPageBytes: 1024 * 1024,
  maxDepositCapabilities: 64,
  /** Rows of the replay set and of the request_id idempotency table kept per queue (oldest dropped first): a hostile but valid depositor cannot grow storage without bound. */
  maxReplayRows: 8192,
  maxCapabilityRows: 512,
  /** request_id idempotency horizon across restarts (home-api.md section 5). */
  idempotencySeconds: 7 * DAY,
  rotateOverlapSeconds: DAY,
  rotateResultSeconds: 600,
  /**
   * Blob spool (feature om.blob.spool.v1), deliberately small: a free-plan Home keeps no card and no R2, so the spool is a
   * temporary hand-over area for small attachments, not storage. 32 MiB holds a few photos for a week; one object is at most
   * 4 MiB so a put stays well inside a Worker's 128 MB and a Durable Object's request budget. Larger files travel directly
   * between the two devices or through a BlobStore the person enables (STORAGE_AND_BLOB_ARCHITECTURE). Operational values, never protocol constants.
   */
  maxBlobSpoolBytes: 32 * 1024 * 1024,
  maxBlobBytes: 4 * 1024 * 1024,
  maxBlobs: 64,
  /** Key pool. */
  maxOneTimePerKind: 100,
  maxBundleBytes: 65_536,
  /** Relationship fetch capabilities one device pool holds (one per accepted relationship). */
  maxFetchCapabilities: 256,
  fetchBurst: 8,
  fetchRefillSeconds: 600,
  /** Descriptor store. */
  maxDescriptorBytes: 32_768,
  maxDescriptorSeconds: 30 * DAY,
  descriptorReadBurst: 20,
  descriptorReadRefillSeconds: 5,
  /** Publication mirror (ADR-0365 decision 5): channels per Home, bytes per channel, and each channel's read bucket (all readers together). */
  maxPublications: 10,
  maxPublicationBytes: 64 * 1024 * 1024,
  publicationReadBurst: 600,
  publicationReadRefillPerSecond: 1,
  maxFollowers: 5000,
  maxFollowerNames: 500,
  /** Group queues (ADR-0332, ADR-0420): queues per Home, devices registered in all of them (the free-plan budget of one 2,000-device group or about four of 512), and what one queue holds. */
  maxRooms: 10,
  maxRoomDevices: 2000,
  maxRoomBytes: 32 * 1024 * 1024,
  maxRoomItems: 16_384,
  /** Per read capability: about 60 reads a day with a burst of 10. A device with its socket open is pushed new items and reads only to catch up. */
  roomReadBurst: 10,
  roomReadRefillSeconds: 1440,
  maxRoomWaitingSockets: 64,
  /** Doorbells (ADR-0332 rule 6): at most one an hour and eight a day per device, rung a moment after the write, in batches that fit one alarm run. */
  roomBellSeconds: 3600,
  roomBellsPerDay: 8,
  roomBellDelaySeconds: 2,
  roomBellBatch: 40,
  /** A queue nobody wrote to or read for this long is removed with its devices. */
  roomIdleDays: 400,
  /** IntroGate. */
  maxTicketsPerService: 256,
  maxTicketUses: 16,
  maxTicketSeconds: 14 * DAY,
  maxTicketPayload: 65_536,
  maxPendingRequests: 256,
  submitBurst: 20,
  submitRefillPerSecond: 2,
  /**
   * RecoveryStore (feature om.recovery.store.v1, ADR-0201, home-api.md section 8.4). Starting points scaled from the numbers above,
   * not measurements: one record per recovery lineage (a few at most), a put pace of the fetch refill, an inbox that holds a handful of
   * signed objects. Operational values, never protocol constants; advertised in ProviderCapabilities.limits.
   */
  maxRecoveryRecordBytes: 1_048_576,
  maxRecoveryRecords: 16,
  maxRecoveryInboxes: 16,
  recoveryPutBurst: 6,
  recoveryPutRefillSeconds: 600,
  recoveryGetBurst: 10,
  recoveryGetRefillSeconds: 30,
  /** Failed gets (wrong capability or unknown locator), whole Home: bounds guessing without per-locator state for locators that do not exist. */
  recoveryFailedGetBurst: 30,
  recoveryFailedGetRefillSeconds: 10,
  /** Per inbox. */
  recoveryRequestsPerDay: 3,
  recoveryPendingRequests: 8,
  recoveryPendingVetoes: 32,
  recoveryPendingVetoesPerDigest: 16,
  recoveryControllerVetoesPerDigest: 8,
  /** Separate rolling-hour admission budgets per inbox for public and controller-capability vetoes. */
  recoveryVetoesPerHour: 8,
  recoveryControllerVetoesPerHour: 8,
  /** Fan-out and veto posts, whole Home (the only recovery limits that answer `rate_limited` to a poster). */
  recoveryPostBurst: 10,
  recoveryPostRefillSeconds: 60,
  recoveryDrainBurst: 20,
  recoveryDrainRefillSeconds: 5,
  recoveryVetoReadBurst: 10,
  recoveryVetoReadRefillSeconds: 30,
  /** A signed RecoveryRequest or RecoveryVeto (the registry maximum of object types 4 and 5). */
  maxRecoveryObjectBytes: 16_384,
  recoveryRecordRetentionSeconds: 400 * DAY,
  recoveryInboxRetentionSeconds: 400 * DAY,
} as const;

export type Limits = { readonly [K in keyof typeof LIMITS]: number };

/**
 * The `personal` profile (OM_PROFILE=personal): one owner and a handful of mailboxes, so queue items, queue bytes, deposit
 * capabilities and the blob spool are smaller than the multi-person defaults above. Only these keys differ; everything else is
 * LIMITS. Operational values, never protocol constants; advertised in ProviderCapabilities.limits.
 */
export const PERSONAL_LIMITS: Partial<Limits> = {
  maxQueueItems: 128,
  maxQueueBytes: 8 * 1024 * 1024,
  maxDepositCapabilities: 16,
  maxBlobSpoolBytes: 16 * 1024 * 1024,
  maxBlobs: 32,
  maxRecoveryRecords: 4,
  maxRecoveryInboxes: 4,
};

/**
 * The spool when the owner bound their own R2 bucket (OM_STORE): a full piece of a large file fits (ADR-0422), and the total stays
 * below R2's free 10 GB so that OM alone never makes the person pay (STORAGE_AND_BLOB_ARCHITECTURE "Cost policy"). Retention is the
 * spool's own.
 */
export const STORE_BLOB_LIMITS = {
  maxBlobSpoolBytes: 2 * 1024 * 1024 * 1024,
  maxBlobBytes: 16 * 1024 * 1024,
  maxBlobs: 4096,
} as const;

/**
 * Kept objects of the storage pool (om.pool.v1, ADR-0425), in the same bucket. Together with `STORE_BLOB_LIMITS` this stays below R2's
 * free 10 GB, so that OM alone never makes the person pay (ADR-0419 decision 6). The object count bounds this database's own rows.
 */
export const POOL_LIMITS = {
  maxPoolBytes: 7 * 1024 * 1024 * 1024,
  maxObjectBytes: 16 * 1024 * 1024,
  maxObjects: 20_000,
} as const;

/**
 * What a Home hosts for guests (om.sponsorship.v1, ADR-0354) and what one guest may hold. Operational values, never protocol constants;
 * advertised in ProviderCapabilities.limits. The queue figures replace the Home's own for a queue a guest made.
 */
export const GUEST_LIMITS = {
  /** Hosted guests at once, and new passes redeemed per UTC day (operator, 2026-12-21). Past either, an invite still works: the person goes to normal setup. */
  maxGuests: 10,
  passesPerDay: 5,
  /** Passes minted and not yet redeemed, so a runaway client cannot grow the registry. */
  maxOpenPasses: 32,
  /** A place from a group link nobody has approved stops counting, and can make nothing new, after this long (ADR-0453). */
  unapprovedSeconds: DAY,
  maxPassSeconds: 14 * DAY,
  /** A grant lasts 30 days from redemption and is not renewable (finishing setup replaces it). */
  grantSeconds: 30 * DAY,
  /** Resources one guest may create in all: queues, key pools, descriptors, introduction services. */
  resources: 12,
  /** Push registrations one guest may hold in all (a mailbox and a browser each), apart from the owner's own (ADR-0354 amendment 2026-12-31). */
  pushSubscriptions: 12,
  maxQueueItems: 64,
  maxQueueBytes: 1024 * 1024,
  /** The ordinary single-deposit size: a first-contact reply carries key material and is larger than a padded chat message (found by the guest-journey e2e: a 20 000 byte cap refused the owner's acceptance). The 1 MiB queue cap and the blob spool (owners only) keep a guest small. */
  maxDepositBytes: 133_000,
  maxDepositCapabilities: 8,
  retentionSeconds: 7 * DAY,
  /**
   * R-266 (PC-D06): once a guest is removed, leaves, or the grant ends, its queues keep taking deposits and serving drains for this long,
   * announce the end through the mailbox, and then close (a deposit is answered `revoked`, the ordinary closed answer).
   */
  closureFloorSeconds: 30 * DAY,
} as const;

/** The drain answer's announcement that a guest's mailbox closes (R-266): the unix second it closes. A transport header, outside the CBOR body. */
export const MAILBOX_CLOSES_HEADER = "OM-Mailbox-Closes-At";

/**
 * Usage ceilings the Home measures itself against under the personal profile (per UTC day, the reset of the free-plan request
 * allowances). CHECK THESE AGAINST CLOUDFLARE'S PUBLISHED FREE-PLAN NUMBERS ON THE DAY THEY ARE DEPLOYED: they are copied from
 * the plan as last known (Workers 100,000 requests/day; Durable Objects 100,000 requests/day) and Cloudflare changes them. A
 * deployment may override either with OM_USAGE_CEILING_WORKER / OM_USAGE_CEILING_DO (positive integers).
 * The Beacon holds work back in steps as the worse metric nears its ceiling (ADR-0356 as amended 2026-12-21, home-api.md 3.5):
 * from softRatio (`soft`) extras, from uploadRatio also photo and file uploads and new queues that are not a guest's, from hardRatio
 * (`hard`) also new incoming messages, introduction requests and every new queue. What is left above hardRatio is kept for the owner's
 * own drains, acks and reads. The steps are operational values, not protocol constants.
 */
export const USAGE_CONFIG = {
  workerRequestsPerDay: 100_000,
  durableObjectRequestsPerDay: 100_000,
  /** SQLite-backed Durable Objects, Workers Free, read 2026-12-22: 100,000 rows written a day and 5 GB stored in all. */
  rowsWrittenPerDay: 100_000,
  storedBytes: 5_000_000_000,
  softRatio: 0.8,
  uploadRatio: 0.9,
  hardRatio: 0.97,
} as const;

/** The only binding the limits read; a structural subset of Env so this module (and the tests of the pure rules) does not pull in the Durable Object classes. */
export interface ProfileEnv {
  readonly OM_PROFILE?: string;
}

export type ProfileName = "default" | "personal";

/** `personal` selects the personal profile. Unset, empty or `default` is the default profile. Any other value is a typo and gets the stricter personal profile, never silently the looser one. */
export const profileOf = (env: ProfileEnv): ProfileName => {
  const p = (env.OM_PROFILE ?? "").trim().toLowerCase();
  return p === "" || p === "default" ? "default" : "personal";
};

/** True when the deployment names at least one owner admission hash (the same reading as `admissionHashes` in capabilities.ts). */
const hasOwner = (raw: string | undefined): boolean => (raw ?? "").split(",").some((h) => /^[0-9a-f]{64}$/.test(h.trim().toLowerCase()));

/**
 * The counter runs where the meter is bound, the owner did not switch it off (`OM_USAGE=0`), and the Home is a personal one: the personal
 * profile, or a Beacon with owner admission (what the sign-in setup and the template deploy, ADR-0356). An open shared Home is not counted.
 */
export const usageOn = (env: ProfileEnv & { readonly USAGE?: unknown; readonly OM_USAGE?: string; readonly OM_ADMISSION?: string }): boolean =>
  env.USAGE !== undefined && env.OM_USAGE !== "0" && (profileOf(env) === "personal" || hasOwner(env.OM_ADMISSION));

/** The blob spool's three bounds here: the owner's bucket replaces the small free-plan figures, in any profile. */
export const blobLimitsOf = (env: ProfileEnv & { readonly OM_STORE?: unknown }): { readonly maxBlobBytes: number; readonly maxBlobSpoolBytes: number; readonly maxBlobs: number } =>
  (env.OM_STORE === undefined ? { maxBlobBytes: LIMITS.maxBlobBytes, maxBlobSpoolBytes: limitsOf(env).maxBlobSpoolBytes, maxBlobs: limitsOf(env).maxBlobs } : STORE_BLOB_LIMITS);

export const limitsOf = (env: ProfileEnv): Limits => (profileOf(env) === "personal" ? { ...LIMITS, ...PERSONAL_LIMITS } : LIMITS);

/** Review and tester links (om.review.links.v1, ADR-0461). Tester queues take the guest quotas above; these are the rest. */
export const TESTER_LIMITS = {
  accountDays: 7,
  /** A link's default life; the owner may choose another, or none (the store review link). */
  linkDays: 14,
  defaultLiveAccounts: 20,
  maxLiveAccounts: 100,
  maxLinks: 16,
  /** Queues, key pools, descriptors and introduction services one tester account may make. */
  resources: 24,
  labelChars: 40,
} as const;
