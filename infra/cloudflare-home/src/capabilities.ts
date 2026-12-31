// SPDX-License-Identifier: AGPL-3.0-or-later
// GET /.well-known/om-provider-capabilities (spec/protocol/provider-capabilities.logical.schema.json). Public, no secrets,
// no per-user data: the same document for every caller.
import { FEATURES, MAX_DEVICE_ADMISSIONS, PUBLICATION_PAGE_MAX_BYTES, PUSH_LIMITS, WAKE_AUTH_SECONDS, parseMediaCapabilities, type MediaCapabilities } from "@om/home-wire";
import type { Env } from "./env";
import { forwarderOf } from "./sfu";
import { turnBackendOf } from "./turn-backend";
import { GUEST_LIMITS, LIMITS, POOL_LIMITS, limitsOf, profileOf, blobLimitsOf } from "./limits";
import { pushPacing } from "./push";
import { usageOn } from "./usage";

/** Guest hosting (om.sponsorship.v1, ADR-0354) is offered only where all three hold: the deployment bound the registry, the owner did not switch it off, and the Home has owner admission (minting a pass is an owner act). */
export const sponsorshipOn = (env: Env): boolean => env.GUESTS !== undefined && env.OM_SPONSORSHIP !== "0" && admissionHashes(env).length > 0;

/** Device admissions (om.devices.v1, ADR-0377): bound registry and owner admission. Switching guest hosting off does not switch these off. */
export const devicesOn = (env: Env): boolean => env.GUESTS !== undefined && admissionHashes(env).length > 0;

/** Review and tester links (om.review.links.v1, ADR-0461): off unless `OM_REVIEW=1`, and then only with the registry and owner admission. */
export const reviewOn = (env: Env): boolean => env.OM_REVIEW === "1" && env.GUESTS !== undefined && admissionHashes(env).length > 0;

/** The optional wake channel is on unless the deployment sets OM_WAKE=0. */
export const wakeOn = (env: Env): boolean => env.OM_WAKE !== "0";

/**
 * The blob spool is offered only where all three hold: the deployment bound it, the owner did not switch it off, and the Home has
 * owner admission (creating spool space is an owner act, like creating a queue). An open Home therefore never becomes free storage.
 */
export const blobsOn = (env: Env): boolean => env.BLOBS !== undefined && env.OM_BLOB_SPOOL !== "0" && admissionHashes(env).length > 0;

/** The storage pool keeps objects in the owner's own bucket (ADR-0425): offered only where one is bound. */
export const poolOn = (env: Env): boolean => blobsOn(env) && env.OM_STORE !== undefined;

/**
 * The RecoveryStore (om.recovery.store.v1, ADR-0201) is offered only where all three hold: the deployment bound it, the owner did not
 * switch it off, and the Home has owner admission (creating a record or an inbox is an owner act), so an open Home never becomes free
 * storage and a stranger cannot squat a locator on a personal Home.
 */
export const recoveryOn = (env: Env): boolean => env.RECOVERY !== undefined && env.OM_RECOVERY_STORE !== "0" && admissionHashes(env).length > 0;

/** The publication mirror (om.publication.mirror.v1, ADR-0365): bound, not switched off, and owner admission (only the owner writes). */
export const publicationsOn = (env: Env): boolean => env.PUBLICATIONS !== undefined && env.OM_PUBLICATIONS !== "0" && admissionHashes(env).length > 0;

/** Group queues (om.room.fanout.v1, ADR-0332): bound, not switched off, and owner admission (making a queue is an owner act). */
export const roomsOn = (env: Env): boolean => env.ROOMS !== undefined && env.OM_ROOMS !== "0" && admissionHashes(env).length > 0;

/**
 * The push wake (om.relay.push.v1, ADR-0210) is offered only where all three hold: the deployment bound it, the owner did not switch it off,
 * and the Home has owner admission (registering an address this Home will call is an owner act), so an open Home never becomes a free push sender.
 */
export const pushOn = (env: Env): boolean => env.PUSH !== undefined && env.OM_PUSH !== "0" && admissionHashes(env).length > 0;

/** The hashes of the admission secrets this deployment accepts; empty and not `admissionConfigured` means resource creation is open (a shared or test Home). */
export const admissionHashes = (env: Env): readonly string[] =>
  (env.OM_ADMISSION ?? "").split(",").map((h) => h.trim().toLowerCase()).filter((h) => /^[0-9a-f]{64}$/.test(h));

/**
 * True when the deployment was given an admission value at all, or declares one required (`OM_ADMISSION_REQUIRED=1`, set by the per-user template so an empty prompt cannot open the relay). A value that yields no valid hash (a typo, a placeholder) must close creation, never open it:
 * "set but unusable" is a misconfiguration, not "no admission wanted" (per-user template, 2026-11-03).
 */
export const admissionConfigured = (env: Env): boolean => (env.OM_ADMISSION ?? "").trim() !== "" || env.OM_ADMISSION_REQUIRED === "1";

/** om.media.sfu.v1 (ADR-0305 rule 9): only with a room store, a configured forwarder, the usage meter and owner admission. */
export const sfuOn = (env: Env): boolean =>
  env.SFU !== undefined && forwarderOf(env) !== undefined && usageOn(env) && admissionHashes(env).length > 0;

export function mediaCapabilities(env: Env): MediaCapabilities | undefined {
  if (turnBackendOf(env) === undefined || env.OM_HARD_FREE_TIER !== "1" || !usageOn(env) || admissionHashes(env).length === 0) return undefined;
  const stun = (env.OM_MEDIA_STUN ?? "").split(",").map((url) => url.trim()).filter(Boolean);
  return parseMediaCapabilities({ stun_urls: stun });
}

export function capabilitiesDocument(env: Env, recoveryScopeId?: string): Record<string, unknown> {
  const L = limitsOf(env);
  const media = mediaCapabilities(env);
  return {
    schema_version: 1,
    provider_id: env.OM_PROVIDER_ID ?? "om-reference-home",
    provider_kinds: ["relay", "key_material", "discovery_relay", "intro_gate", ...(blobsOn(env) ? ["blob"] : []), ...(recoveryOn(env) ? ["recovery"] : []), ...(media === undefined ? [] : ["media"])],
    durability_class: "durable",
    features: Object.values(FEATURES).filter((f) => ((f !== FEATURES.relayWake && f !== FEATURES.relayPresence) || wakeOn(env)) && ((f !== FEATURES.admission && f !== FEATURES.relayRelease) || admissionHashes(env).length > 0) && (f !== FEATURES.blobSpool || blobsOn(env)) && (f !== FEATURES.pool || poolOn(env)) && (f !== FEATURES.relayPush || pushOn(env)) && (f !== FEATURES.relayWatch || pushOn(env)) && (f !== FEATURES.relayPushGuest || (pushOn(env) && sponsorshipOn(env))) && (f !== FEATURES.relayUsage || usageOn(env)) && (f !== FEATURES.recoveryStore || recoveryOn(env)) && (f !== FEATURES.mediaTurn || media !== undefined) && (f !== FEATURES.mediaSfu || sfuOn(env)) && (f !== FEATURES.sponsorship || sponsorshipOn(env)) && (f !== FEATURES.deviceAdmissions || devicesOn(env)) && (f !== FEATURES.publicationMirror || publicationsOn(env)) && (f !== FEATURES.roomFanout || roomsOn(env)) && (f !== FEATURES.reviewLinks || reviewOn(env))).sort(),
    ...(media === undefined ? {} : { media }),
    api_versions: ["1"],
    health: "healthy",
    ...(recoveryOn(env) && recoveryScopeId !== undefined ? { recovery_scope_id: recoveryScopeId } : {}),
    limits: {
      max_deposit_bytes: LIMITS.maxDepositBytes,
      max_queue_items: L.maxQueueItems,
      max_queue_bytes: L.maxQueueBytes,
      max_retention_seconds: LIMITS.maxRetentionSeconds,
      drain_page_items: LIMITS.drainPageItems,
      idempotency_horizon_seconds: LIMITS.idempotencySeconds,
      rotate_overlap_seconds: LIMITS.rotateOverlapSeconds,
      max_deposit_capabilities: L.maxDepositCapabilities,
      max_descriptor_bytes: LIMITS.maxDescriptorBytes,
      max_ticket_uses: LIMITS.maxTicketUses,
      ...(sponsorshipOn(env) ? { max_guests: GUEST_LIMITS.maxGuests, max_passes_per_day: GUEST_LIMITS.passesPerDay, guest_grant_seconds: GUEST_LIMITS.grantSeconds, guest_max_queue_items: GUEST_LIMITS.maxQueueItems, guest_max_queue_bytes: GUEST_LIMITS.maxQueueBytes, guest_max_deposit_bytes: GUEST_LIMITS.maxDepositBytes, guest_resources: GUEST_LIMITS.resources, ...(pushOn(env) ? { guest_push_subscriptions: GUEST_LIMITS.pushSubscriptions } : {}) } : {}),
      ...(devicesOn(env) ? { max_device_admissions: MAX_DEVICE_ADMISSIONS } : {}),
      ...(blobsOn(env) ? { max_blob_spool_bytes: blobLimitsOf(env).maxBlobSpoolBytes, max_blob_bytes: blobLimitsOf(env).maxBlobBytes, max_blobs: blobLimitsOf(env).maxBlobs, blob_default_retention_seconds: LIMITS.defaultRetentionSeconds } : {}),
      ...(poolOn(env) ? { max_pool_bytes: POOL_LIMITS.maxPoolBytes, max_pool_object_bytes: POOL_LIMITS.maxObjectBytes, max_pool_objects: POOL_LIMITS.maxObjects } : {}),
      ...(recoveryOn(env) ? {
        max_recovery_record_bytes: L.maxRecoveryRecordBytes, max_recovery_records: L.maxRecoveryRecords, max_recovery_inboxes: L.maxRecoveryInboxes,
        recovery_put_rate: { burst: L.recoveryPutBurst, refill_seconds: L.recoveryPutRefillSeconds }, recovery_get_rate: { burst: L.recoveryGetBurst, refill_seconds: L.recoveryGetRefillSeconds },
        recovery_failed_get_rate: { burst: L.recoveryFailedGetBurst, refill_seconds: L.recoveryFailedGetRefillSeconds },
        recovery_requests_per_day: L.recoveryRequestsPerDay, recovery_pending_requests: L.recoveryPendingRequests,
        recovery_pending_vetoes: L.recoveryPendingVetoes, recovery_pending_vetoes_per_request: L.recoveryPendingVetoesPerDigest, recovery_vetoes_per_hour: L.recoveryVetoesPerHour,
        recovery_pending_controller_vetoes_per_request: L.recoveryControllerVetoesPerDigest,
        recovery_post_rate: { burst: L.recoveryPostBurst, refill_seconds: L.recoveryPostRefillSeconds },
        recovery_drain_rate: { burst: L.recoveryDrainBurst, refill_seconds: L.recoveryDrainRefillSeconds },
        recovery_veto_read_rate: { burst: L.recoveryVetoReadBurst, refill_seconds: L.recoveryVetoReadRefillSeconds },
        max_recovery_object_bytes: L.maxRecoveryObjectBytes, recovery_item_retention_seconds: L.maxRetentionSeconds,
        recovery_record_retention_seconds: L.recoveryRecordRetentionSeconds, recovery_inbox_retention_seconds: L.recoveryInboxRetentionSeconds,
      } : {}),
      ...(publicationsOn(env) ? { max_publications: LIMITS.maxPublications, max_publication_bytes: LIMITS.maxPublicationBytes, max_publication_page_bytes: PUBLICATION_PAGE_MAX_BYTES, publication_read_rate: { burst: LIMITS.publicationReadBurst, per_second: LIMITS.publicationReadRefillPerSecond } } : {}),
      ...(roomsOn(env) ? { max_rooms: LIMITS.maxRooms, max_room_devices: LIMITS.maxRoomDevices, max_room_bytes: LIMITS.maxRoomBytes, max_room_items: LIMITS.maxRoomItems, room_retention_seconds: LIMITS.defaultRetentionSeconds, room_read_rate: { burst: LIMITS.roomReadBurst, refill_seconds: LIMITS.roomReadRefillSeconds } } : {}),
      ...(pushOn(env) ? { push_subscriptions_per_queue: PUSH_LIMITS.perQueue, push_subscriptions_per_home: PUSH_LIMITS.perHome, push_lifetime_seconds: PUSH_LIMITS.lifetimeSeconds, push_min_interval_seconds: pushPacing(env).minInterval, push_per_day: pushPacing(env).perDay } : {}),
      ...(wakeOn(env) ? { wake_sockets_per_queue: LIMITS.maxWakeSockets, wake_auth_seconds: WAKE_AUTH_SECONDS } : {}),
    },
    abuse_controls: {
      per_capability_deposit_rate: { burst: LIMITS.depositBurst, per_second: LIMITS.depositRefillPerSecond },
      one_time_prekey_fetch_throttle: { burst: LIMITS.fetchBurst, refill_seconds: LIMITS.fetchRefillSeconds },
      introgate_submit_rate: { burst: LIMITS.submitBurst, per_second: LIMITS.submitRefillPerSecond },
      ...(blobsOn(env) ? { blob_put: "needs owner admission; the ciphertext digest is verified; bytes and count are bounded; the read capability is minted by the Home" } : {}),
      object_shape_check: "deposits must be a SealedDeliveryEnvelope or a MessageRequest",
      replay: "exact-retry idempotent; a different object under the same (delivery_key_id, delivery_id) is rejected",
    },
    privacy_properties: {
      logs: "none: the Home keeps no request log and reads no network address",
      stores: "capability hashes, sealed ciphertext, signed public key material, opaque descriptors",
      never_stores: ["plaintext", "sender identity", "network address", "AccountID"],
    },
    security_properties: {
      authority: "none: a stored object is never account, device or relationship authority",
      bearer_capabilities: "carried in the request body or Authorization header only, never in a URL, cookie or log",
    },
    cost_state: { hard_free_tier_limits: env.OM_HARD_FREE_TIER === "1", ...(profileOf(env) === "personal" ? { limits_profile: "personal" } : {}) },
  };
}
