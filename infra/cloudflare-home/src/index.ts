// SPDX-License-Identifier: AGPL-3.0-or-later
// OM reference Home on Cloudflare: Worker front door for the Home API v1 reference HTTP binding (spec/protocol/home-api.md).
// The Worker routes by an opaque capability prefix or object id to a SQLite Durable Object and keeps nothing itself.
// It never reads a network address or any identifying header, writes no log, and sets no cookie.
import {
  CborError, HomeError, MEDIA_TURN_PATH, MEDIA_MAX_REPLY_BYTES, parseTurnLease, decodeTurnRequest, encodeTurnLease, decodeAckRequest, decodeDepositRequest, decodePresenceRequest, decodeDescriptorPut, decodeDrainRequest, decodeIntroDrainRequest, decodeIntroTicketRequest, decodeKeyFetch, decodeKeyFetchGrant,
  ADMISSION_HEADER, BLOB_DIGEST_HEADER, RECOVERY_CAP_BYTES, RECOVERY_RECORD_MAX_BYTES, RECOVERY_SIGNED_OBJECT_MAX_BYTES, REQUEST_ID_HEADER, checkRecordEnvelope, checkSignedRequest, checkSignedVeto, decodeFanout, decodeInboxAck, decodeInboxDrain, decodeInboxRegister, decodeRecordPut, toBase64Url, RELEASE_PATH, releaseBody, DEVICES_PATH, isAdmissionHash, USAGE_PATH, quotaDetail, type UsageStateName, admissionHash, blobLocatorPattern, decodeBlobPutRequest, parseBlobDigestHeader, fromBase64Url, decodeKeyPublish, decodeMintRequest, decodeQueueCreate, decodeQueueRetireRequest, decodeRotateRequest, parseWakeProtocols, encodeKeyFetchResponse, decodeKeyFetchResponse, PUSH_PATHS, parsePushRequest, WATCH_PATH, WATCH_LIMITS, parseWatchRequest, parseFollowerPath, FOLLOWER_SEALED_MAX_BYTES, fromHex, decode, Obj, type HomeErrorName,
  MEDIA_SFU_PATHS, MEDIA_SFU_ROOM_HEADER, decodeSfuAdd, decodeSfuClose, decodeSfuPull, decodeSfuRenegotiate, decodeSfuRevoke, decodeSfuRoomRef,
  decodeSfuRoomRequest, decodeSfuSession, sha256,
  PUBLICATIONS_PATH, PUBLICATION_CAP_BYTES, PUBLICATION_PAGE_MAX_BYTES, PUBLICATION_PAGE_TYPE, parsePublicationPath,
  ROOMS_PATH, ROOM_CAP_BYTES, ROOM_ITEM_MAX_BYTES, ROOM_SUBPROTOCOL, decodeRoomBell, decodeRoomRegister, decodeRoomRevoke, decodeRoomRotate, parseRoomPath,
  MEDIA_SETTINGS_PATH, mediaSettingsStateBody, parseMediaSettings, type MediaSettings,
} from "@om/home-wire";
import { version as RELEASE } from "../package.json";
import { mediaOwnerHash } from "./media-owner";
import { admissionConfigured, admissionHashes, blobsOn, poolOn, capabilitiesDocument, devicesOn, mediaCapabilities, publicationsOn, pushOn, recoveryOn, reviewOn, roomsOn, sfuOn, sponsorshipOn, wakeOn } from "./capabilities";
import type { Env } from "./env";
import { bearer, fail, fromReply, json, notModified, ok, okEtag, preflight, privateJson, readBody } from "./http";
import { DAY, GUEST_LIMITS, LIMITS, POOL_LIMITS, TESTER_LIMITS, blobLimitsOf } from "./limits";
import { reviewPage } from "./review-page";
import { UsageMeter, ceilings, classify, shedLevel, usageDocument, usageOn, type LeaseOutcome, type LeaseRecord, type ShedLevel, type UsageSnapshot } from "./usage";
import { UsageBatch, batchSizeOf } from "./usage-batch";
import type { Reply } from "./util";
import { BlobSpool } from "./blobs";
import { GuestRegistry, type Admitted } from "./guests";
import { DescriptorStore } from "./descriptors";
import { IntroGate } from "./intro";
import { KeyPool } from "./keys";
import { MailboxQueue } from "./queue";
import { PublicationMirror } from "./publications";
import { RoomFanout } from "./rooms";
import { PushHub } from "./push";
import { RecoveryStore } from "./recovery";
import { SfuRoom, mediaBudgetBytes } from "./sfu";
import { turnBackendOf } from "./turn-backend";

export { BlobSpool, DescriptorStore, GuestRegistry, IntroGate, KeyPool, MailboxQueue, PublicationMirror, RoomFanout, PushHub, RecoveryStore, SfuRoom, UsageMeter };

const hex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
const queueOf = (env: Env, cap: Uint8Array): DurableObjectStub<MailboxQueue> => env.QUEUES.get(env.QUEUES.idFromName(`q:${hex(cap.slice(0, 16))}`));
const introOf = (env: Env, cap: Uint8Array): DurableObjectStub<IntroGate> => env.INTRO.get(env.INTRO.idFromName(`i:${hex(cap.slice(0, 8))}`));

const BODY_MAX = LIMITS.maxDepositBytes + 2048;
/** One spool for the whole Home: the spool quota is the Home's, and the owner is the only one who can create into it. */
const spoolOf = (env: Env): DurableObjectStub<BlobSpool> | undefined => env.BLOBS?.get(env.BLOBS.idFromName("spool"));

/** One publication mirror for the whole Home: the channel count is the Home's. */
const mirrorOf = (env: Env): DurableObjectStub<PublicationMirror> | undefined => env.PUBLICATIONS?.get(env.PUBLICATIONS.idFromName("mirror"));

/** One RecoveryStore for the whole Home: the per-Home caps and the Home-wide rate buckets need one view (ADR-0201). */
const recoveryOf = (env: Env): DurableObjectStub<RecoveryStore> | undefined => env.RECOVERY?.get(env.RECOVERY.idFromName("store"));
/** The public scope id of the store is made once by the store and cached for the life of this isolate. */
let recoveryScope: string | undefined;
async function scopeOf(env: Env): Promise<string | undefined> {
  if (!recoveryOn(env)) return undefined;
  if (recoveryScope !== undefined) return recoveryScope;
  const store = recoveryOf(env);
  if (!store) return undefined;
  try {
    recoveryScope = toBase64Url(await store.scopeId());
    await chargeCalls(env, 1); // this capabilities read made a Durable Object call the front door did not count up front
  } catch { /* the document is still served; a client that needs the scope asks again */ }
  return recoveryScope;
}

/** A capability carries its routing prefix (16 bytes for a queue, 8 for an IntroGate service) plus at least 16 secret bytes. */
const wellFormed = (cap: Uint8Array, prefix: number): boolean => cap.length >= prefix + 16 && cap.length <= 96;

class Bad extends Error {
  constructor(readonly code: HomeErrorName) { super(code); }
}

async function body(request: Request, max: number): Promise<Uint8Array> {
  if (request.method !== "POST" && request.method !== "PUT") throw new Bad("invalid_request");
  const b = await readBody(request, max);
  if (b === undefined) throw new Bad("payload_too_large");
  return b;
}

function parse<T>(f: (b: Uint8Array) => T, b: Uint8Array): T {
  try { return f(b); } catch (e) { if (e instanceof CborError) throw new Bad("invalid_request"); throw e; }
}

/** Constant-time equality of two same-length hex strings. */
function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/** The hash of the admission secret this request carries, if it carries a well-formed one. */
async function presented(request: Request): Promise<string | undefined> {
  const h = request.headers.get(ADMISSION_HEADER);
  if (h === null) return undefined;
  let secret: Uint8Array;
  try { secret = fromBase64Url(h.trim()); } catch { return undefined; }
  return secret.length === 32 ? admissionHash(secret) : undefined;
}

/**
 * Owner admission (om.admission.v1). Where the deployment lists admission hashes, creating a resource (queue, descriptor, key
 * pool, intro service) needs the matching secret in the `om-admission` header; otherwise the answer is the same `unauthorized`
 * as for any bad capability. Peers never need it: deposit, drain, fetch and first-contact submission use their own capabilities.
 */
async function admitted(request: Request, env: Env, only?: readonly string[]): Promise<boolean> {
  const hashes = only ?? admissionHashes(env);
  if (hashes.length === 0) return !admissionConfigured(env); // set but unusable closes creation; only an unset variable leaves it open
  const got = await presented(request);
  if (got === undefined) return false;
  let ok = false;
  for (const want of hashes) ok = sameHex(got, want) || ok;
  return ok;
}

const OWNER: Admitted = { id: "", guest: false };
const registryOf = (env: Env): DurableObjectStub<GuestRegistry> | undefined => env.GUESTS?.get(env.GUESTS.idFromName("guests"));

/**
 * Owner admission, or that of one of the owner's linked devices (om.devices.v1, ADR-0377): the owner's everyday acts. Ending or listing
 * devices and guests, and the media spending setting, ask for `admitted`: the main secret alone. Answers the device's id, or "" for the owner.
 */
async function admittedOwn(request: Request, env: Env): Promise<string | false> {
  if (await admitted(request, env)) return "";
  const reg = devicesOn(env) ? registryOf(env) : undefined;
  const got = reg === undefined ? undefined : await presented(request);
  return reg === undefined || got === undefined ? false : reg.deviceOf(got);
}

/**
 * Owner admission, that of one of the owner's devices (ADR-0377), or a hosted guest's (ADR-0354). A guest's secret is accepted only to create the resource named by `key` (a queue,
 * key pool, descriptor or introduction service), only while the guest's grant is live, and it counts against the guest's resource
 * budget. Everything else keeps asking for the owner. A device's secret creates with the owner's ordinary limits; what it made is
 * noted, so that it ends with the device. Returns who was admitted, with the id "" for the main secret.
 */
async function admittedAs(request: Request, env: Env, key: string): Promise<Admitted | false> {
  if (await admitted(request, env)) return OWNER;
  const reg = devicesOn(env) ? registryOf(env) : undefined; // guest hosting needs the same registry and owner admission
  const got = reg === undefined ? undefined : await presented(request);
  return reg === undefined || got === undefined ? false : reg.admit(got, key, nowS(), sponsorshipOn(env), reviewOn(env));
}
/**
 * The owner's everyday acts that a tester account may also do (ADR-0461): putting a file, registering push, taking a call relay lease.
 * Testers exist only where review links are on; everywhere else this is `admittedOwn`.
 */
async function admittedOwnOrTester(request: Request, env: Env): Promise<boolean> {
  if ((await admittedOwn(request, env)) !== false) return true;
  const reg = reviewOn(env) ? registryOf(env) : undefined;
  const got = reg === undefined ? undefined : await presented(request);
  return reg !== undefined && got !== undefined && (await reg.testerOf(got, nowS())) !== false;
}
const nowS = (): number => Math.floor(Date.now() / 1000);
/** The live hosted guest presenting its own secret. Only registering push for its own mailboxes asks for this (om.relay.push.guest.v1). */
async function admittedGuest(request: Request, env: Env): Promise<{ id: string; until: number } | false> {
  const reg = sponsorshipOn(env) ? registryOf(env) : undefined;
  const got = reg === undefined ? undefined : await presented(request);
  const g = reg === undefined || got === undefined ? false : await reg.guestOf(got, nowS());
  return g === false ? false : { id: g.guest_id, until: g.expires_at };
}

// ------------------------------------------------------------------------------------------------- guest passes (om.sponsorship.v1)
const GUEST_ID = /^[0-9a-f]{32}$/;
const jsonBody = async (request: Request, max: number): Promise<Record<string, unknown>> => {
  const b = await readBody(request, max);
  if (b === undefined) throw new Bad("payload_too_large");
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(b));
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Bad("invalid_request");
    return v as Record<string, unknown>;
  } catch (e) { if (e instanceof Bad) throw e; throw new Bad("invalid_request"); }
};
const hexKey = (s: unknown, len: number): string | undefined => (typeof s === "string" && s.length === len && /^[0-9a-f]+$/.test(s) ? s : undefined);

async function guests(request: Request, env: Env, path: string): Promise<Response> {
  if (!sponsorshipOn(env) || env.GUESTS === undefined) return fail("not_found");
  const reg = env.GUESTS.get(env.GUESTS.idFromName("guests"));
  const m = request.method;
  const hashOf = async (b64: unknown): Promise<string | undefined> => {
    if (typeof b64 !== "string") return undefined;
    try { const raw = fromBase64Url(b64); return raw.length === 24 ? hex(await sha256(raw)) : undefined; } catch { return undefined; }
  };
  if (path === "/v1/sponsorship/redeem") {
    if (m !== "POST") return fail("invalid_request");
    const b = await jsonBody(request, 512);
    const pass = await hashOf(b["pass"]);
    const adm = hexKey(b["admission_hash"], 64);
    if (pass === undefined || adm === undefined) return fail("invalid_request");
    try {
      const o = await reg.redeem(pass, adm, nowS());
      if (!o.ok) return fail(o.error);
      const r = o.value;
      return privateJson({ guest_id: r.guest_id, expires_at: r.expires_at, limits: { queue_items: GUEST_LIMITS.maxQueueItems, queue_bytes: GUEST_LIMITS.maxQueueBytes, deposit_bytes: GUEST_LIMITS.maxDepositBytes, resources: GUEST_LIMITS.resources } });
    } catch (e) { if (e instanceof HomeError) return fail(e.errorName); throw e; }
  }
  if (path === "/v1/sponsorship/self") {
    // A guest leaves: its own admission secret, nothing else (the owner can remove by id). `?moved=1`: it finished setting up elsewhere and
    // has published its new route, so its queues answer deposits with a typed `moved` (R-266, PC-D06); without it they only announce the end.
    if (m !== "DELETE") return fail("invalid_request");
    const moved = new URL(request.url).searchParams.get("moved") === "1";
    const h = request.headers.get(ADMISSION_HEADER);
    let secret: Uint8Array | undefined;
    try { secret = h === null ? undefined : fromBase64Url(h.trim()); } catch { secret = undefined; }
    if (secret === undefined || secret.length !== 32) return fail("unauthorized");
    await reg.release(await admissionHash(secret), nowS(), moved);
    return ok(new Uint8Array(0));
  }
  if (path === "/v1/sponsorship/passes") {
    const maker = await admittedOwn(request, env); // inviting is an everyday act, so any of the owner's devices may
    if (maker === false) return fail("unauthorized");
    if (m !== "POST") return fail("invalid_request");
    const b = await jsonBody(request, 512);
    const expires = b["expires_at"];
    if (typeof expires !== "number" || !Number.isSafeInteger(expires)) return fail("invalid_request");
    const pass = new Uint8Array(24);
    crypto.getRandomValues(pass);
    const minted = await reg.mint(hex(await sha256(pass)), expires, nowS(), maker, b["unapproved"] === true);
    if (!minted.ok) return fail(minted.error);
    return privateJson({ pass: toBase64Url(pass) });
  }
  if (path === "/v1/sponsorship/guests/place") {
    // ADR-0453: the owner names a place by a capability of the guest's own mailbox, as a request to join carries one.
    if ((await admittedOwn(request, env)) === false) return fail("unauthorized");
    if (m !== "POST") return fail("invalid_request");
    const b = await jsonBody(request, 512);
    const keep = b["keep"];
    let cap: Uint8Array | undefined;
    try { cap = typeof b["cap"] === "string" ? fromBase64Url(b["cap"]) : undefined; } catch { cap = undefined; }
    if (cap === undefined || !wellFormed(cap, 16) || cap.length > 64 || typeof keep !== "boolean") return fail("invalid_request");
    const guest = await queueOf(env, cap).guestMaker(cap);
    if (guest !== "") await reg.settle(guest, keep, nowS());
    return ok(new Uint8Array(0));
  }
  // Everything else is the main secret's alone.
  if (!(await admitted(request, env))) return fail("unauthorized");
  if (path === "/v1/sponsorship/guests") return m === "GET" ? privateJson(await reg.list(nowS())) : fail("invalid_request");
  const one = /^\/v1\/sponsorship\/guests\/([0-9a-f]{32})$/.exec(path);
  if (one !== null && GUEST_ID.test(one[1] ?? "")) {
    if (m !== "DELETE") return fail("invalid_request");
    await reg.remove(one[1] ?? "", nowS());
    return ok(new Uint8Array(0));
  }
  return fail("not_found");
}

/** Device admissions (om.devices.v1, home-api.md 3.7, ADR-0377). The main secret alone: a device admission cannot admit, list or end devices. */
async function devices(request: Request, env: Env, path: string): Promise<Response> {
  const reg = devicesOn(env) ? registryOf(env) : undefined;
  if (reg === undefined) return fail("not_found");
  if (!(await admitted(request, env))) return fail("unauthorized");
  if (path === DEVICES_PATH) {
    if (request.method === "GET") return privateJson({ devices: await reg.devices() });
    if (request.method !== "POST") return fail("invalid_request");
    const hash = (await jsonBody(request, 256))["admission_hash"];
    if (!isAdmissionHash(hash)) return fail("invalid_request");
    const o = await reg.admitDevice(hash, nowS());
    return o.ok ? ok(new Uint8Array(0)) : fail(o.error);
  }
  const hash = path.slice(DEVICES_PATH.length + 1);
  if (!isAdmissionHash(hash)) return fail("not_found");
  if (request.method !== "DELETE") return fail("invalid_request");
  await reg.removeDevice(hash, nowS());
  return ok(new Uint8Array(0));
}

/** Review and tester links (om.review.links.v1, home-api.md section 12, ADR-0461). Making, listing and revoking take the main secret alone. */
async function review(request: Request, env: Env, path: string): Promise<Response> {
  const reg = reviewOn(env) ? registryOf(env) : undefined;
  if (reg === undefined) return fail("not_found");
  const m = request.method;
  if (path === "/v1/review/redeem") {
    if (m !== "POST") return fail("invalid_request");
    const b = await jsonBody(request, 512);
    let token: Uint8Array | undefined;
    try { token = typeof b["token"] === "string" ? fromBase64Url(b["token"]) : undefined; } catch { token = undefined; }
    const adm = hexKey(b["admission_hash"], 64);
    if (token?.length !== 32 || adm === undefined) return fail("invalid_request");
    const o = await reg.redeemReview(hex(await sha256(token)), adm, nowS());
    return o.ok ? privateJson({ ...o.value, limits: { queue_items: GUEST_LIMITS.maxQueueItems, queue_bytes: GUEST_LIMITS.maxQueueBytes, deposit_bytes: GUEST_LIMITS.maxDepositBytes, resources: TESTER_LIMITS.resources } }) : fail(o.error);
  }
  if (path === "/v1/review/self") {
    if (m !== "GET") return fail("invalid_request");
    const got = await presented(request);
    const state = got === undefined ? undefined : await reg.testerState(got, nowS());
    return state === undefined ? fail("unauthorized") : privateJson(state);
  }
  if (!(await admitted(request, env))) return fail("unauthorized");
  if (path === "/v1/review/links") {
    if (m === "GET") return privateJson({ links: await reg.links(nowS()) });
    if (m !== "POST") return fail("invalid_request");
    const b = await jsonBody(request, 512);
    const label = b["label"], limit = b["limit"] ?? TESTER_LIMITS.defaultLiveAccounts;
    // Absent: the default life. null: no expiry.
    const expires = b["expires_at"] === undefined ? nowS() + TESTER_LIMITS.linkDays * DAY : b["expires_at"];
    if (typeof label !== "string" || label.length > TESTER_LIMITS.labelChars) return fail("invalid_request");
    if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 2 || limit > TESTER_LIMITS.maxLiveAccounts) return fail("invalid_request");
    if (expires !== null && (typeof expires !== "number" || !Number.isSafeInteger(expires))) return fail("invalid_request");
    const token = new Uint8Array(32);
    crypto.getRandomValues(token);
    const made = await reg.makeLink(hex(await sha256(token)), label, expires, limit, nowS());
    return made.ok ? privateJson({ id: made.value.id, token: toBase64Url(token) }) : fail(made.error);
  }
  const link = /^\/v1\/review\/links\/([0-9a-f]{32})$/.exec(path);
  if (link === null) return fail("not_found");
  if (m !== "DELETE") return fail("invalid_request");
  await reg.revokeLink(link[1] ?? "", nowS());
  return ok(new Uint8Array(0));
}

const SFU_BODY_MAX = 20_000;
const SFU_OWNER_PATHS: ReadonlySet<string> = new Set([MEDIA_SFU_PATHS.rooms, MEDIA_SFU_PATHS.revoke, MEDIA_SFU_PATHS.add, MEDIA_SFU_PATHS.renew, MEDIA_SFU_PATHS.delete]);
const SFU_PATHS: ReadonlySet<string> = new Set(Object.values(MEDIA_SFU_PATHS));
const roomOf = (env: Env, roomId: Uint8Array): DurableObjectStub<SfuRoom> | undefined => env.SFU?.get(env.SFU.idFromName(`r:${hex(roomId)}`));

/** Group-call forwarding (om.media.sfu.v1, ADR-0305). Owner paths need admission; participant paths need the seat capability and the room header. */
async function sfuRoute(request: Request, env: Env, path: string): Promise<Response> {
  if (!sfuOn(env)) return fail("not_found");
  const m = request.method;
  if (SFU_OWNER_PATHS.has(path)) {
    if (m !== "POST") return fail("invalid_request");
    if ((await admittedOwn(request, env)) === false) return fail("unauthorized");
    const b = await body(request, 256);
    if (path === MEDIA_SFU_PATHS.rooms) {
      const r = parse(decodeSfuRoomRequest, b);
      // The room id follows from the owner's random request id, so an exact retry reaches the same room (which shows capabilities once).
      const roomId = (await sha256(new TextEncoder().encode("OM-MEDIA-SFU-ROOM-ID-v1"), r.id)).slice(0, 16);
      const room = roomOf(env, roomId);
      return room === undefined ? fail("not_found") : fromReply(await room.create(roomId, r.seats));
    }
    if (path === MEDIA_SFU_PATHS.revoke) { const r = parse(decodeSfuRevoke, b); const room = roomOf(env, r.roomId); return room === undefined ? fail("not_found") : fromReply(await room.revoke(r.indexes)); }
    if (path === MEDIA_SFU_PATHS.add) { const r = parse(decodeSfuAdd, b); const room = roomOf(env, r.roomId); return room === undefined ? fail("not_found") : fromReply(await room.add(r.count)); }
    const room = roomOf(env, parse(decodeSfuRoomRef, b));
    if (room === undefined) return fail("not_found");
    return fromReply(path === MEDIA_SFU_PATHS.renew ? await room.renew() : await room.remove());
  }
  const cap = bearer(request);
  const header = request.headers.get(MEDIA_SFU_ROOM_HEADER);
  let roomId: Uint8Array | undefined;
  try { roomId = header === null ? undefined : fromBase64Url(header.trim()); } catch { roomId = undefined; }
  if (cap?.length !== 32 || roomId?.length !== 16) return fail("unauthorized");
  const room = roomOf(env, roomId);
  if (room === undefined) return fail("not_found");
  switch (path) {
    case MEDIA_SFU_PATHS.session: return m === "POST" ? fromReply(await room.session(cap, parse(decodeSfuSession, await body(request, SFU_BODY_MAX)))) : fail("invalid_request");
    case MEDIA_SFU_PATHS.tracks: return m === "GET" ? fromReply(await room.tracks(cap)) : fail("invalid_request");
    case MEDIA_SFU_PATHS.pull: return m === "POST" ? fromReply(await room.pull(cap, parse(decodeSfuPull, await body(request, SFU_BODY_MAX)))) : fail("invalid_request");
    case MEDIA_SFU_PATHS.renegotiate: return m === "PUT" ? fromReply(await room.renegotiate(cap, parse(decodeSfuRenegotiate, await body(request, SFU_BODY_MAX)))) : fail("invalid_request");
    case MEDIA_SFU_PATHS.close: return m === "PUT" ? fromReply(await room.close(cap, parse(decodeSfuClose, await body(request, 1024)))) : fail("invalid_request");
    default: return fail("not_found");
  }
}

const KEY_FETCH_PATH = "/v1/keys/fetch";

/**
 * What the usage counter is told about a request up front: the Durable Object calls it causes besides the meter's own (see usage.ts).
 * A key fetch fans out to one Durable Object per requested device, so it is told none here and charged what it really made (`chargeCalls`).
 */
const routedCalls = (request: Request, path: string, env: Env): number =>
  (request.method !== "OPTIONS" && path.startsWith("/v1/") && path !== KEY_FETCH_PATH && path !== MEDIA_TURN_PATH && path !== RELEASE_PATH && !(path === USAGE_PATH && admissionHashes(env).length > 0) ? 1 : 0);

/** Charges the meter for Durable Object calls a request made after it was counted, plus this charge's own call. A meter that cannot answer is ignored (fail open, as in `count`). */
async function chargeCalls(env: Env, made: number): Promise<void> {
  if (made <= 0 || !usageOn(env) || env.USAGE === undefined) return;
  try { await env.USAGE.get(env.USAGE.idFromName("meter")).charge(made + 1); } catch { /* unknown never sheds */ }
}

/** A deposit that must not become a notice (ADR-0387); body, answer and errors are those of `/v1/relay/deposit`. */
const QUIET_DEPOSIT_PATH = "/v1/relay/deposit-quiet";

/** Asks whether a queue's owner is connected (ADR-0403). An extra: held first as the day's free use runs out, like receipts. */
const PRESENCE_PATH = "/v1/relay/presence";

/**
 * The shed level (usage.ts `shedLevel`) from which the front door holds a request with a typed `quota`, or 0 for never. Drains, acks,
 * rotations, reads and revocations are never held, so the last 3% is the owner's. Level 1 (extras) holds quiet deposits, which
 * are receipts (ADR-0387); any other deposit is sealed, so the Beacon cannot tell what it is (ADR-0356 amendment).
 * Channel pages are held before anything else of the personal service (ADR-0365 decision 6): reads from level 1, writes from level 2; a delete
 * frees space and is never held. A new queue is held from level 2 unless a guest makes it (inside the queue route, where the caller is known), and from level 3 always.
 */
function heldFrom(request: Request, path: string): ShedLevel {
  if (path.startsWith(`${PUBLICATIONS_PATH}/`)) return request.method === "GET" ? 1 : request.method === "PUT" ? 2 : 0;
  // Group queues (ADR-0420): a new queue or new devices are held like new queues, a write like a new message; reads and revocations never.
  if (path.startsWith(`${ROOMS_PATH}/`)) return request.method === "PUT" || (request.method === "POST" && path.endsWith("/devices")) ? 2 : request.method === "POST" && path.endsWith("/items") ? 3 : 0;
  // The storage pool (ADR-0425): an upload is held like a blob put; reads and removals never.
  if (path.startsWith("/v1/pool/")) return request.method === "PUT" ? 2 : 0;
  if (request.method !== "POST") return 0;
  if (path === QUIET_DEPOSIT_PATH || path === PRESENCE_PATH) return 1;
  if (path === "/v1/blobs") return 2;
  return path === "/v1/relay/queues" || path === "/v1/relay/deposit" || path === "/v1/intro/requests" ? 3 : 0;
}

/** How a held request is answered: `quota`, detail class 3 with `hard` set, so the sender keeps it and retries after the reset. */
const held = (): Response => fail("quota", { detail: quotaDetail(3, true) });

interface Counted { readonly state: UsageStateName; readonly level: ShedLevel; readonly snapshot: UsageSnapshot | undefined }

/** This running copy's tally (usage-batch.ts, ADR-0356); made on first use with the deployment's batch size. */
let tally: UsageBatch | undefined;

/**
 * Counts this request in the usage meter (where `usageOn`). Requests are tallied in this running copy and sent to the meter in batches
 * (usage-batch.ts), each send being one Durable Object call, which is counted too. The owner's read always sends, so it reports
 * everything this copy has seen. A meter that cannot answer is `unknown`, and unknown never sheds: the free plan's own hard stop is the
 * backstop, and a counter fault must not strand a person's mail. The tally of a failed send is kept for the next one.
 */
async function count(request: Request, env: Env): Promise<Counted | undefined> {
  if (!usageOn(env) || env.USAGE === undefined) return undefined;
  const b = (tally ??= new UsageBatch(batchSizeOf(env.OM_USAGE_BATCH)));
  const path = new URL(request.url).pathname;
  const now = Math.floor(Date.now() / 1000);
  const day = Math.floor(now / DAY);
  const seen = b.view(day);
  const near = seen !== undefined && classify(seen, ceilings(env)) !== "healthy";
  const send = b.add(now, routedCalls(request, path, env), path === USAGE_PATH, near);
  if (send === undefined) {
    const snapshot = b.view(day);
    return snapshot === undefined ? { state: "unknown", level: 0, snapshot: undefined } : { state: classify(snapshot, ceilings(env)), level: shedLevel(snapshot, ceilings(env)), snapshot };
  }
  // The send itself is one Durable Object call, charged to today.
  const entries = send.map((e) => (e.day === day ? { ...e, durable: e.durable + 1 } : e));
  try {
    const snapshot = await env.USAGE.get(env.USAGE.idFromName("meter")).noteBatch(entries);
    b.settle(snapshot);
    return { state: classify(snapshot, ceilings(env)), level: shedLevel(snapshot, ceilings(env)), snapshot };
  } catch {
    b.restore(send);
    return { state: "unknown", level: 0, snapshot: undefined };
  }
}

async function route(request: Request, env: Env, counted: Counted | undefined): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  const m = request.method;

  if (m === "OPTIONS") return preflight();
  if (path === "/.well-known/om-provider-capabilities") return m === "GET" ? json(capabilitiesDocument(env, await scopeOf(env))) : fail("invalid_request");
  // This Home's clock (home-api.md 3.8, ADR-0449): public, takes nothing, never cached. A contact reads its own Home's to
  // limit the closed time it counts for someone's recovery.
  if (path === "/v1/time") return m === "GET" ? privateJson({ now: nowS() }) : fail("invalid_request");
  // Discovery by address (ADR-0290): this Home is the directory for `name@<its own host>`. Public and the same for everyone;
  // which name someone looks up is never sent here (the descriptor read that follows names only the address's hashed id).
  if (path === "/.well-known/om") {
    if (env.OM_DISCOVERY === "0") return fail("not_found");
    return m === "GET" ? json({ om_discovery: 1, directory: url.origin }) : fail("invalid_request");
  }
  const from = heldFrom(request, path);
  if (from > 0 && (counted?.level ?? 0) >= from) return held();
  if (SFU_PATHS.has(path)) return sfuRoute(request, env, path);
  if (path === MEDIA_TURN_PATH) {
    const backend = turnBackendOf(env);
    if (!backend || !mediaCapabilities(env)) return fail("not_found");
    if (m !== "POST") return fail("invalid_request");
    if (!(await admittedOwnOrTester(request, env))) return fail("unauthorized");
    const id = hex(parse(decodeTurnRequest, await body(request, 128)));
    // ADR-0228 s4: an attempt the Home has seen is answered from its own table and never gated by the budget again, so a
    // reservation made before the meter turned hard stays retrievable by its exact retry and costs nothing further.
    const meter = usageOn(env) && env.USAGE !== undefined ? env.USAGE.get(env.USAGE.idFromName("meter")) : undefined;
    let made = 0; // meter calls made here, charged after the fact like any other fan-out (the front door counted the request itself)
    const record = async (outcome: LeaseOutcome, expiresAt: number): Promise<void> => {
      if (meter === undefined) return;
      made++;
      try { await meter.leaseNote(id, outcome, expiresAt); } catch { /* an unrecorded attempt is only gated again on retry */ }
    };
    try {
      let known: LeaseRecord | null = null;
      if (meter !== undefined) {
        made++;
        try { known = await meter.leaseSeen(id); } catch { known = null; }
      }
      if (known === null) {
        if (counted?.state !== "healthy" && counted?.state !== "soft") return fail("quota", { detail: quotaDetail(3, true) });
        await record("pending", 0); // the reservation may exist from here on, whether or not the reply reaches the client
      } else if (known.outcome === "quota") {
        return fail("quota", { detail: quotaDetail(3, true) });
      } else if (known.outcome === "expired" || (known.outcome === "issued" && known.expires_at <= Math.floor(Date.now() / 1000))) {
        return fail("expired");
      }
      // A service binding or Unix socket handles this internal request. No DNS or public fetch. workerd has no redirect:"error", so "manual" is used and any 3xx falls through to the non-ok refusal below.
      const lease = await backend.fetch(new Request(new URL("/lease", url.origin), {
        method: "POST", redirect: "manual", signal: AbortSignal.timeout(5000),
        headers: { "content-type": "application/json" }, body: JSON.stringify({ request_id: id }),
      }));
      if (lease.status === 429) { await record("quota", 0); return fail("quota", { detail: quotaDetail(3, true) }); }
      if (lease.status === 410) { await record("expired", 0); return fail("expired"); }
      if (!lease.ok) return fail("retryable");
      const bytes = await readBody(lease, MEDIA_MAX_REPLY_BYTES);
      const result = bytes === undefined ? undefined
        : parseTurnLease(JSON.parse(new TextDecoder().decode(bytes)), Math.floor(Date.now() / 1000));
      if (result === undefined) return fail("retryable");
      await record("issued", result.expires_at);
      return ok(encodeTurnLease(result));
    } catch { return fail("retryable"); } finally { await chargeCalls(env, made); }
  }
  if (path === MEDIA_SETTINGS_PATH) {
    // Owner-only (ADR-0304 rule 4): the choice past the free media allowance, and this month's media use.
    const usage = env.USAGE;
    // Only the media owner's admission secret, never any other admission hash (call review C-3).
    const owner = mediaOwnerHash(env.OM_MEDIA_OWNER, admissionHashes(env));
    if (usage === undefined || !usageOn(env) || owner === undefined || admissionHashes(env).length === 0 || (!sfuOn(env) && mediaCapabilities(env) === undefined)) return fail("not_found");
    if (m !== "GET" && m !== "PUT") return fail("invalid_request");
    if (!(await admitted(request, env, [owner]))) return fail("unauthorized");
    const meter = usage.get(usage.idFromName("meter"));
    if (m === "PUT") {
      let wanted: MediaSettings | undefined;
      try { wanted = parseMediaSettings(JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(await body(request, 256)))); } catch { wanted = undefined; }
      if (wanted === undefined) return fail("invalid_request");
      await meter.setMediaSettings(wanted);
    }
    return privateJson(mediaSettingsStateBody(await meter.mediaState(mediaBudgetBytes(env))));
  }
  if (path === USAGE_PATH) {
    // Owner-only, never public, never in a URL. A Beacon with owner admission asks for the owner's setup secret, so a guest's queue
    // (ADR-0354) cannot read the Beacon's figures; a Home without admission takes the admin capability of any queue it holds.
    if (!usageOn(env)) return fail("not_found");
    if (m !== "GET") return fail("invalid_request");
    if (admissionHashes(env).length > 0) return (await admittedOwn(request, env)) !== false ? privateJson(usageDocument(env, counted?.snapshot)) : fail("unauthorized");
    const admin = bearer(request);
    if (!admin || !wellFormed(admin, 16)) return fail("unauthorized");
    const r = await queueOf(env, admin).adminCheck(admin);
    return r.ok ? privateJson(usageDocument(env, counted?.snapshot)) : fromReply(r);
  }
  if (path === RELEASE_PATH) {
    // Owner-only (ADR-0358): a public version would tell strangers which Beacons are behind on updates. The version is the package's own,
    // the one the signed relay manifest carries (release/build.mjs), so the two cannot differ.
    if (admissionHashes(env).length === 0) return fail("not_found");
    if (m !== "GET") return fail("invalid_request");
    return (await admittedOwn(request, env)) !== false ? privateJson(releaseBody(RELEASE)) : fail("unauthorized");
  }
  if (path === "/" || path === "/healthz") return m === "GET" ? ok(new TextEncoder().encode("OM reference Home\n"), "text/plain; charset=utf-8") : fail("invalid_request");

  // ----------------------------------------------------------------------------------------------- relay
  if (path.startsWith("/v1/sponsorship/")) return guests(request, env, path);
  if (path.startsWith("/v1/review/")) return review(request, env, path);
  if (path === "/review") return reviewOn(env) && m === "GET" ? reviewPage(env.OM_REVIEW_APP ?? "") : fail("not_found");
  if (path === DEVICES_PATH || path.startsWith(`${DEVICES_PATH}/`)) return devices(request, env, path);
  if (path === "/v1/relay/queues") {
    if (m !== "POST") return fail("invalid_request");
    // The body is 1 KiB at most; a guest's resource key comes from it, so it is read before the guest is counted (the owner is still checked first).
    const req = parse(decodeQueueCreate, await body(request, 1024));
    const who = await admittedAs(request, env, `q:${hex(req.receiveCap.slice(0, 16))}`);
    if (who === false) return fail("unauthorized");
    // From 90% only a guest's first setup (ADR-0354, an invite) may still make a queue; the front door holds every new queue from 97%.
    if (!who.guest && (counted?.level ?? 0) >= 2) return held();
    if (![req.receiveCap, req.depositCap, ...(req.adminCap ? [req.adminCap] : [])].every((c) => wellFormed(c, 16))) return fail("invalid_request");
    const prefix = hex(req.receiveCap.slice(0, 16));
    if (hex(req.depositCap.slice(0, 16)) !== prefix || (req.adminCap && hex(req.adminCap.slice(0, 16)) !== prefix)) return fail("invalid_request");
    return fromReply(await queueOf(env, req.receiveCap).create(req, who.guest, who.id));
  }
  if (path === "/v1/relay/wake") {
    // The queue is named by a routing label in the subprotocol header, never by the URL; authority arrives in the first frame.
    if (!wakeOn(env)) return fail("not_found");
    if (m !== "GET" || request.headers.get("upgrade")?.toLowerCase() !== "websocket") return fail("invalid_request");
    const label = parseWakeProtocols(request.headers.get("sec-websocket-protocol"));
    if (!label) return fail("invalid_request");
    return env.QUEUES.get(env.QUEUES.idFromName(`q:${hex(label.queueId)}`)).fetch(request);
  }
  if (path === "/v1/relay/deposit" || path === QUIET_DEPOSIT_PATH) {
    const req = parse(decodeDepositRequest, await body(request, BODY_MAX));
    return fromReply(await queueOf(env, wellFormed(req.cap, 16) ? req.cap : new Uint8Array(16)).deposit(req, path === QUIET_DEPOSIT_PATH));
  }
  if (path === PRESENCE_PATH) {
    if (!wakeOn(env)) return fail("not_found");
    const req = parse(decodePresenceRequest, await body(request, 1024));
    return fromReply(await queueOf(env, wellFormed(req.cap, 16) ? req.cap : new Uint8Array(16)).presence(req));
  }
  if (path === "/v1/relay/drain") {
    const req = parse(decodeDrainRequest, await body(request, 1024));
    return fromReply(await queueOf(env, wellFormed(req.cap, 16) ? req.cap : new Uint8Array(16)).drain(req));
  }
  if (path === "/v1/relay/ack") {
    const req = parse(decodeAckRequest, await body(request, 8192));
    return fromReply(await queueOf(env, wellFormed(req.cap, 16) ? req.cap : new Uint8Array(16)).ack(req));
  }
  if (path === "/v1/relay/rotate") {
    const req = parse(decodeRotateRequest, await body(request, 1024));
    return fromReply(await queueOf(env, wellFormed(req.cap, 16) ? req.cap : new Uint8Array(16)).rotate(req));
  }
  if (path === "/v1/relay/deposit-capabilities") {
    const admin = bearer(request);
    if (!admin || !wellFormed(admin, 16)) return fail("unauthorized");
    return fromReply(await queueOf(env, admin).mint(admin, parse(decodeMintRequest, await body(request, 1024))));
  }
  const retireMatch = /^\/v1\/relay\/queues\/([0-9a-f]{32})\/retire$/.exec(path);
  if (retireMatch) {
    // ADR-0229 section 3: the queue is named in the path, the bearer is its admin capability and must carry the same routing prefix.
    if (m !== "POST") return fail("invalid_request");
    const admin = bearer(request);
    if (!admin || !wellFormed(admin, 16)) return fail("unauthorized");
    if (hex(admin.slice(0, 16)) !== retireMatch[1]) return fail("unauthorized");
    return fromReply(await queueOf(env, admin).retire(admin, parse(decodeQueueRetireRequest, await body(request, 1024))));
  }
  const revokeMatch = /^\/v1\/relay\/deposit-capabilities\/([0-9a-f]{32})$/.exec(path);
  if (revokeMatch) {
    if (m !== "DELETE") return fail("invalid_request");
    const admin = bearer(request);
    if (!admin || !wellFormed(admin, 16)) return fail("unauthorized");
    return fromReply(await queueOf(env, admin).revokeDepositCapability(admin, fromHex(revokeMatch[1] ?? "")));
  }

  // ----------------------------------------------------------------------------------------------- blob spool (om.blob.spool.v1)
  if (path === "/v1/blobs" || path.startsWith("/v1/blobs/")) {
    const spool = blobsOn(env) ? spoolOf(env) : undefined;
    if (!spool) return fail("not_found"); // not offered here (no binding, switched off, or no owner admission)
    if (path === "/v1/blobs") {
      if (m !== "POST") return fail("invalid_request");
      if (!(await admittedOwnOrTester(request, env))) return fail("unauthorized"); // before the body is read: a stranger costs no memory
      const expected = parseBlobDigestHeader(request.headers.get(BLOB_DIGEST_HEADER));
      if (!expected) return fail("invalid_request");
      const req = parse(decodeBlobPutRequest, await body(request, blobLimitsOf(env).maxBlobBytes + 2048));
      if (!wellFormed(req.cap, 16)) return fail("invalid_request");
      return fromReply(await spool.put(req, expected));
    }
    const locator = path.slice("/v1/blobs/".length);
    if (!blobLocatorPattern.test(locator)) return fail("not_found");
    const cap = bearer(request);
    if (!cap) return fail("unauthorized");
    if (m === "GET") {
      const r = await spool.get(fromHex(locator), cap);
      return r.ok ? ok(r.body, "application/octet-stream") : fromReply(r);
    }
    if (m === "DELETE") return fromReply(await spool.remove(fromHex(locator), cap));
    return fail("invalid_request");
  }

  // ----------------------------------------------------------------------------------------------- storage pool (om.pool.v1, ADR-0425)
  if (path === "/v1/pool" || path.startsWith("/v1/pool/")) {
    const spool = poolOn(env) ? spoolOf(env) : undefined;
    if (!spool) return fail("not_found");
    if ((await admittedOwn(request, env)) === false) return fail("unauthorized"); // never a guest's secret
    const json = async (r: Promise<Reply>): Promise<Response> => { const got = await r; return got.ok ? ok(got.body, "application/json") : fromReply(got); };
    if (path === "/v1/pool") return m === "GET" ? json(spool.poolList()) : fail("invalid_request");
    const parts = /^\/v1\/pool\/([0-9a-f]{64})\/(list|piece)(?:\/([0-9a-f]+))?$/.exec(path);
    if (!parts) return fail("not_found");
    const pool = parts[1] ?? "", kind = parts[2] === "list" ? "list" : "piece", id = parts[3];
    if (id === undefined) return m === "GET" ? json(spool.poolList({ pool, kind })) : fail("invalid_request");
    if (id.length !== (kind === "list" ? 32 : 64)) return fail("not_found");
    const name = { pool, kind, id } as const;
    if (m === "PUT") return fromReply(await spool.poolPut(name, await body(request, POOL_LIMITS.maxObjectBytes)));
    if (m === "GET") { const r = await spool.poolGet(name); return r.ok ? ok(r.body, "application/octet-stream") : fromReply(r); }
    if (m === "DELETE") return fromReply(await spool.poolRemove(name));
    return fail("invalid_request");
  }

  // ----------------------------------------------------------------------------------------------- publication mirror (om.publication.mirror.v1, ADR-0365)
  if (path.startsWith(`${ROOMS_PATH}/`)) {
    const rooms = roomsOn(env) && env.ROOMS !== undefined ? env.ROOMS.get(env.ROOMS.idFromName("rooms")) : undefined;
    return rooms === undefined ? fail("not_found") : room(request, path, rooms, env);
  }
  if (path.startsWith(`${PUBLICATIONS_PATH}/`)) {
    const mirror = publicationsOn(env) ? mirrorOf(env) : undefined;
    if (!mirror) return fail("not_found"); // not offered here (no binding, switched off, or no owner admission)
    return publication(request, path, mirror, env);
  }

  // ----------------------------------------------------------------------------------------------- push wake (om.relay.push.v1, ADR-0210)
  if (path === WATCH_PATH) {
    const hub = pushOn(env) ? env.PUSH?.get(env.PUSH.idFromName("hub")) : undefined;
    if (!hub) return fail("not_found");
    if (m !== "PUT") return fail("invalid_request");
    if ((await admittedOwn(request, env)) === false) return fail("unauthorized"); // the owner's devices only, before the body is read
    const raw = await readBody(request, WATCH_LIMITS.maxBodyBytes);
    if (raw === undefined) return fail("payload_too_large");
    const asked = parseWatchRequest(new TextDecoder().decode(raw));
    if (asked === undefined) return fail("invalid_request");
    const r = await hub.watch(asked.endpoint, asked.watches, env.OM_PUSH_SUBJECT ?? url.origin);
    return r.ok ? privateJson({ id: r.id, expires_at: r.expiresAt }) : fail(r.error);
  }
  if (path === PUSH_PATHS.key || path === PUSH_PATHS.subscription) {
    const hub = pushOn(env) ? env.PUSH?.get(env.PUSH.idFromName("hub")) : undefined;
    if (!hub) return fail("not_found"); // not offered here (no binding, switched off, or no owner admission)
    if (path === PUSH_PATHS.key) return m === "GET" ? privateJson({ key: await hub.publicKey() }) : fail("invalid_request");
    if (m !== "PUT" && m !== "DELETE") return fail("invalid_request");
    // Registering is an owner act (admission), or a hosted guest's within its own limits, by the holder of the mailbox's receive capability;
    // removing needs the capability only, so a device can always leave.
    const cap = bearer(request);
    if (!cap || !wellFormed(cap, 16)) return fail("unauthorized");
    const guest = m === "PUT" && !(await admittedOwnOrTester(request, env)) ? await admittedGuest(request, env) : undefined;
    if (guest === false) return fail("unauthorized");
    const raw = await readBody(request, 1024);
    if (raw === undefined) return fail("payload_too_large");
    const endpoint = parsePushRequest(new TextDecoder().decode(raw));
    const armed = await queueOf(env, cap).pushArm(cap);
    if (!armed.ok) return fromReply(armed);
    if (endpoint === undefined) return fail("invalid_request");
    const label = hex(cap.slice(0, 16));
    if (m === "DELETE") { await hub.unregister(label, endpoint); return ok(new Uint8Array(0)); }
    const r = await hub.register(label, endpoint, env.OM_PUSH_SUBJECT ?? url.origin, guest);
    return r.ok ? privateJson({ id: r.id, expires_at: r.expiresAt }) : fail(r.error);
  }
  // ----------------------------------------------------------------------------------------------- RecoveryStore (om.recovery.store.v1, ADR-0201)
  if (path.startsWith("/v1/recovery/")) {
    const store = recoveryOn(env) ? recoveryOf(env) : undefined;
    if (!store) return fail("not_found"); // not offered here (no binding, switched off, or no owner admission)
    return recovery(request, path, store, env);
  }

  // ----------------------------------------------------------------------------------------------- descriptors
  const desc = /^\/v1\/discovery\/descriptors\/([0-9a-f]{32})$/.exec(path);
  if (desc) {
    const stub = env.DESCRIPTORS.get(env.DESCRIPTORS.idFromName(`d:${desc[1] ?? ""}`));
    if (m === "GET") return fromReply(await stub.get());
    const cap = bearer(request);
    if (!cap) return fail("unauthorized");
    if (m !== "PUT" && m !== "DELETE") return fail("invalid_request");
    const who = await admittedAs(request, env, `d:${desc[1] ?? ""}`);
    if (who === false) return fail("unauthorized");
    if (m === "DELETE") return fromReply(await stub.revoke(cap, who.id));
    return fromReply(await stub.put(cap, parse(decodeDescriptorPut, await body(request, LIMITS.maxDescriptorBytes + 1024)), who.id));
  }

  // ----------------------------------------------------------------------------------------------- keys
  const bundle = /^\/v1\/keys\/bundles\/([0-9a-f]{32})$/.exec(path);
  if (bundle && m === "PUT") {
    const cap = bearer(request);
    if (!cap) return fail("unauthorized");
    const who = await admittedAs(request, env, `k:${bundle[1] ?? ""}`);
    if (who === false) return fail("unauthorized");
    const device = fromHex(bundle[1] ?? "");
    return fromReply(await env.KEYS.get(env.KEYS.idFromName(`k:${bundle[1] ?? ""}`)).publish(cap, device, parse(decodeKeyPublish, await body(request, 4 * LIMITS.maxBundleBytes)), who.id));
  }
  const grant = /^\/v1\/keys\/bundles\/([0-9a-f]{32})\/fetch-caps$/.exec(path);
  if (grant) {
    if (m !== "PUT") return fail("invalid_request");
    const cap = bearer(request);
    if (!cap) return fail("unauthorized");
    const req = parse(decodeKeyFetchGrant, await body(request, 2048));
    return fromReply(await env.KEYS.get(env.KEYS.idFromName(`k:${grant[1] ?? ""}`)).grantFetch(cap, req.caps));
  }
  const gen = /^\/v1\/keys\/bundles\/([0-9a-f]{32})\/generations\/(\d{1,15})$/.exec(path);
  if (gen) {
    if (m !== "DELETE") return fail("invalid_request");
    const cap = bearer(request);
    if (!cap) return fail("unauthorized");
    return fromReply(await env.KEYS.get(env.KEYS.idFromName(`k:${gen[1] ?? ""}`)).revokeGeneration(cap, Number(gen[2])));
  }
  if (path === KEY_FETCH_PATH) {
    const req = parse(decodeKeyFetch, await body(request, 4096));
    // One flat list: for each requested device, its signed bundle then the one-time items consumed for this fetch.
    const items: Uint8Array[] = [];
    let made = 0; // per-device Durable Object calls actually issued, counted before each so a failing one is charged too
    try {
      for (const d of req.devices) {
        if (d.length !== 16) return fail("invalid_request");
        made++;
        const r: Reply = await env.KEYS.get(env.KEYS.idFromName(`k:${hex(d)}`)).fetchItems(req.cap);
        if (!r.ok) return fromReply(r);
        items.push(...decodeKeyFetchResponse(r.body).items);
      }
      return ok(encodeKeyFetchResponse({ items }));
    } finally {
      await chargeCalls(env, made);
    }
  }

  // ----------------------------------------------------------------------------------------------- IntroGate
  if (path === "/v1/intro/tickets") {
    const cap = bearer(request);
    if (!cap || !wellFormed(cap, 8)) return fail("unauthorized");
    const who = await admittedAs(request, env, `i:${hex(cap.slice(0, 8))}`);
    if (who === false) return fail("unauthorized");
    return fromReply(await introOf(env, cap).issueTickets(cap, parse(decodeIntroTicketRequest, await body(request, 1024)), who.id));
  }
  // Revoking an invite revokes its ticket at this gate, so a request that still holds the link fails closed (INVITES_INTROGATE_AND_SPAM 3, 10).
  const ticket = /^\/v1\/intro\/tickets\/([0-9a-f]{32})$/.exec(path);
  if (ticket && m === "DELETE") {
    const cap = bearer(request);
    if (!cap || !wellFormed(cap, 8) || (await admittedAs(request, env, `i:${hex(cap.slice(0, 8))}`)) === false) return fail("unauthorized");
    return fromReply(await introOf(env, cap).revokeTicket(cap, fromHex(ticket[1] ?? "")));
  }
  if (path === "/v1/intro/requests") {
    const b = await body(request, LIMITS.maxTicketPayload + 4096);
    // The ticket id sits at a fixed place of the canonical MessageRequest; reading it only routes, the gate validates it.
    const prefix = ticketPrefix(b);
    if (!prefix) return fail("invalid_request");
    return fromReply(await env.INTRO.get(env.INTRO.idFromName(`i:${hex(prefix)}`)).submit(b));
  }
  if (path === "/v1/intro/drain") {
    const req = parse(decodeIntroDrainRequest, await body(request, 1024));
    if (!wellFormed(req.cap, 8)) return fail("unauthorized");
    return fromReply(await introOf(env, req.cap).drain(req));
  }
  return fail("not_found");
}

// ------------------------------------------------------------------------------------------------------------------- RecoveryStore routes

/** base64url, no padding, exactly 32 bytes in canonical form (one path per value). */
function id32(s: string): Uint8Array | undefined {
  if (!/^[A-Za-z0-9_-]{43}$/.test(s)) return undefined;
  try {
    const b = fromBase64Url(s);
    return b.length === 32 && toBase64Url(b) === s ? b : undefined;
  } catch { return undefined; }
}

/** The capability of a store operation: exactly 256 bits in the Authorization header, never in a URL (home-api.md 3.1). */
const storeCap = (request: Request): Uint8Array | undefined => {
  const c = bearer(request);
  return c !== undefined && c.length === RECOVERY_CAP_BYTES ? c : undefined;
};

/** A body whose payload has a CDDL bound: the raw size is capped before decoding, and a payload past its bound is `payload_too_large`, not a malformed body. */
async function boundedBody(request: Request, payloadMax: number): Promise<Uint8Array> {
  const b = await body(request, payloadMax + 64);
  if (b.length > payloadMax + 27) throw new Bad("payload_too_large"); // the wrapper around the payload is at most 27 bytes
  return b;
}

/** `If-Match: "<base64url SHA-256>"` as the 32 bytes it names. */
function parseEtag(h: string): Uint8Array | undefined {
  const m = /^"([A-Za-z0-9_-]{43})"$/.exec(h.trim());
  return m?.[1] === undefined ? undefined : id32(m[1]);
}

/** The optional `OM-Request-Id` header of a body-less GET: 16 bytes, base64url. A malformed one is refused; its value is not otherwise used by a read. */
function requestIdHeaderOk(request: Request): boolean {
  const h = request.headers.get(REQUEST_ID_HEADER);
  if (h === null) return true;
  try { return fromBase64Url(h.trim()).length === 16; } catch { return false; }
}

async function recovery(request: Request, path: string, store: DurableObjectStub<RecoveryStore>, env: Env): Promise<Response> {
  const m = request.method;
  const rec = /^\/v1\/recovery\/records\/([^/]+)$/.exec(path);
  if (rec) {
    const locator = id32(rec[1] ?? "");
    if (!locator) return fail("not_found");
    if (m === "GET") {
      const cap = storeCap(request);
      if (!cap) return fail("not_found"); // a missing or malformed capability is answered like a wrong one
      if (!requestIdHeaderOk(request)) return fail("invalid_request");
      const r = await store.getRecord(locator, cap);
      return r.ok ? okEtag(r.body.slice(32), toBase64Url(r.body.slice(0, 32))) : fromReply(r);
    }
    if (m === "PUT") {
      const cap = storeCap(request);
      if (!cap) return fail("unauthorized");
      const inm = request.headers.get("if-none-match");
      const im = request.headers.get("if-match");
      if ((inm === null) === (im === null)) return fail("invalid_request"); // exactly one precondition: create or replace
      let ifMatch: Uint8Array | undefined;
      if (inm !== null) {
        if (inm.trim() !== "*") return fail("invalid_request");
        if ((await admittedOwn(request, env)) === false) return fail("admission_denied"); // before the body is read: a stranger costs no memory
      } else {
        ifMatch = parseEtag(im ?? "");
        if (!ifMatch) return fail("invalid_request");
      }
      const req = parse(decodeRecordPut, await boundedBody(request, RECOVERY_RECORD_MAX_BYTES));
      parse(checkRecordEnvelope, req.envelope);
      const r = await store.putRecord({ locator, writeCap: cap, requestId: req.requestId, envelope: req.envelope, create: inm !== null, ...(ifMatch ? { ifMatch } : {}) });
      return r.ok ? okEtag(new Uint8Array(0), toBase64Url(r.body)) : fromReply(r);
    }
    if (m === "DELETE") {
      const cap = storeCap(request);
      return cap ? fromReply(await store.deleteRecord(locator, cap)) : fail("not_found");
    }
    return fail("invalid_request");
  }

  if (path === "/v1/recovery/requests") {
    if (m !== "POST") return fail("invalid_request");
    const req = parse(decodeFanout, await boundedBody(request, RECOVERY_SIGNED_OBJECT_MAX_BYTES));
    const shape = parse(checkSignedRequest, req.signed);
    return fromReply(await store.fanout({ ...req, ...shape }));
  }
  if (path === "/v1/recovery/vetoes") {
    if (m !== "POST") return fail("invalid_request");
    const req = parse(decodeFanout, await boundedBody(request, RECOVERY_SIGNED_OBJECT_MAX_BYTES));
    const shape = parse(checkSignedVeto, req.signed);
    const cap = storeCap(request);
    return fromReply(await store.postVeto({ ...req, ...shape, ...(cap === undefined ? {} : { cap }) }));
  }
  const board = /^\/v1\/recovery\/requests\/([^/]+)\/vetoes$/.exec(path);
  if (board) {
    if (m !== "GET") return fail("invalid_request");
    const digest = id32(board[1] ?? "");
    if (!digest) return fail("not_found");
    const r = await store.vetoes(digest);
    return r.ok ? ok(r.body) : fromReply(r);
  }
  const inbox = /^\/v1\/recovery\/inbox\/([^/]+?)(\/drain|\/ack)?$/.exec(path);
  if (inbox) {
    const inboxId = id32(inbox[1] ?? "");
    if (!inboxId) return fail("not_found");
    const sub = inbox[2];
    if (sub === undefined) {
      if (m !== "PUT") return fail("invalid_request");
      if ((await admittedOwn(request, env)) === false) return fail("admission_denied");
      const req = parse(decodeInboxRegister, await body(request, 512));
      if (req.cap.length !== RECOVERY_CAP_BYTES) return fail("invalid_request");
      return fromReply(await store.registerInbox(inboxId, req.cap, req.requestId));
    }
    if (m !== "POST") return fail("invalid_request");
    if (sub === "/drain") {
      const req = parse(decodeInboxDrain, await body(request, 512));
      return req.cap.length === RECOVERY_CAP_BYTES ? fromReply(await store.drain(inboxId, req.cap, req.pageSize)) : fail("unauthorized");
    }
    const req = parse(decodeInboxAck, await body(request, 2048));
    return req.cap.length === RECOVERY_CAP_BYTES ? fromReply(await store.ack(inboxId, req.cap, req.itemIds)) : fail("unauthorized");
  }
  return fail("not_found");
}

// ------------------------------------------------------------------------------------------------------------------- group queue routes

const ROOM_REGISTER_BODY_MAX = 16_384;

/**
 * Group queues (om.room.fanout.v1, ADR-0332, home-api.md section 10). Making a queue needs the owner's admission; everything else is a
 * bearer capability of that queue: the registration capability, or a device's read or write capability.
 */
async function room(request: Request, path: string, rooms: DurableObjectStub<RoomFanout>, env: Env): Promise<Response> {
  const m = request.method;
  const at = parseRoomPath(path);
  if (!at) return fail("not_found");
  if (at.op === "wake") {
    if (m !== "GET" || request.headers.get("upgrade")?.toLowerCase() !== "websocket" || request.headers.get("sec-websocket-protocol")?.trim() !== ROOM_SUBPROTOCOL) return fail("invalid_request");
    // The queue of this socket is named by the internal address alone, so nothing the client sent can change it.
    return rooms.fetch(new Request(new URL(`/${toBase64Url(at.id)}`, request.url), request));
  }
  const cap = bearer(request);
  if (cap?.length !== ROOM_CAP_BYTES) return fail("unauthorized");
  switch (at.op) {
    case "room":
      if (m === "PUT") {
        if ((await admittedOwn(request, env)) === false) return fail("unauthorized");
        return fromReply(await rooms.create(at.id, cap));
      }
      return m === "DELETE" ? fromReply(await rooms.remove(at.id, cap)) : fail("invalid_request");
    case "devices":
      return m === "POST" ? fromReply(await rooms.register(at.id, cap, parse(decodeRoomRegister, await body(request, ROOM_REGISTER_BODY_MAX)))) : fail("invalid_request");
    case "revoke":
      return m === "POST" ? fromReply(await rooms.revoke(at.id, cap, parse(decodeRoomRevoke, await body(request, 2048)))) : fail("invalid_request");
    case "registration":
      return m === "POST" ? fromReply(await rooms.rotate(at.id, cap, parse(decodeRoomRotate, await body(request, 64)))) : fail("invalid_request");
    case "items":
      return m === "POST" ? fromReply(await rooms.append(at.id, cap, await body(request, ROOM_ITEM_MAX_BYTES))) : fail("invalid_request");
    case "read":
      return m === "GET" ? fromReply(await rooms.read(at.id, cap, at.after ?? 0)) : fail("invalid_request");
    case "doorbell": {
      if (m === "DELETE") return fromReply(await rooms.unbell(at.id, cap));
      if (m !== "PUT") return fail("invalid_request");
      const bell = parse(decodeRoomBell, await body(request, 512));
      const route = bellRoute(bell.relayUri, request.url);
      return route === undefined ? fail("invalid_request") : fromReply(await rooms.bell(at.id, cap, bell.relayUri, bell.cap, route === "local"));
    }
    default:
      return fail("not_found");
  }
}

/**
 * Where a doorbell goes: this Home itself, or another Home over https with nothing but a path in its address. The Home will send
 * that address a small request at most once an hour, so it takes no address with a name and password, a query or a fragment.
 */
function bellRoute(relayUri: string, own: string): "local" | "remote" | undefined {
  let u: URL;
  try { u = new URL(relayUri); } catch { return undefined; }
  if (u.username !== "" || u.password !== "" || u.search !== "" || u.hash !== "" || !u.pathname.endsWith("/")) return undefined;
  if (u.origin === new URL(own).origin) return "local";
  return u.protocol === "https:" ? "remote" : undefined;
}

// ------------------------------------------------------------------------------------------------------------------- publication mirror routes

/**
 * A page is read by anyone who knows its address; no header of the reader is looked at except `If-None-Match`. Writing and deleting are
 * the owner's alone: the owner's admission (never a guest's) and the publish capability the publication's first write claimed.
 */
async function publication(request: Request, path: string, mirror: DurableObjectStub<PublicationMirror>, env: Env): Promise<Response> {
  const m = request.method;
  const follower = parseFollowerPath(path);
  if (follower) return followers(request, follower, mirror, env);
  const at = parsePublicationPath(path);
  if (!at) return fail("not_found");
  if (m === "GET") {
    if (!("page" in at)) return fail("invalid_request");
    const r = await mirror.get(at.id, at.log, at.page);
    if (!r.ok) return fromReply(r);
    const etag = toBase64Url(await sha256(r.body));
    return request.headers.get("if-none-match")?.trim() === `"${etag}"` ? notModified(etag) : okEtag(r.body, etag, PUBLICATION_PAGE_TYPE);
  }
  if (m !== ("page" in at ? "PUT" : "DELETE")) return fail("invalid_request");
  const cap = bearer(request);
  if ((await admittedOwn(request, env)) === false || cap?.length !== PUBLICATION_CAP_BYTES) return fail("unauthorized"); // before the body is read
  if (!("page" in at)) return fromReply(at.log === undefined ? await mirror.remove(at.id, cap) : await mirror.removeLog(at.id, at.log, cap));
  const page = await body(request, PUBLICATION_PAGE_MAX_BYTES);
  if (page.length === 0) return fail("invalid_request");
  const r = await mirror.put(at.id, at.log, at.page, cap, page);
  return r.ok ? okEtag(new Uint8Array(0), toBase64Url(r.body)) : fromReply(r);
}

/**
 * Followers (ADR-0365 amendment 2026-12-30). Anyone with the link may keep an entry under an id of their own making and take it
 * away again; only the owner reads them.
 */
async function followers(request: Request, at: { readonly id: Uint8Array; readonly follower?: Uint8Array }, mirror: DurableObjectStub<PublicationMirror>, env: Env): Promise<Response> {
  const m = request.method;
  if (at.follower === undefined) {
    if (m !== "GET") return fail("invalid_request");
    const cap = bearer(request);
    if ((await admittedOwn(request, env)) === false || cap?.length !== PUBLICATION_CAP_BYTES) return fail("unauthorized");
    const r = await mirror.followers(at.id, cap);
    return r.ok ? privateJson(JSON.parse(new TextDecoder().decode(r.body)) as object) : fromReply(r);
  }
  if (m === "DELETE") return fromReply(await mirror.unfollow(at.id, at.follower));
  if (m !== "PUT") return fail("invalid_request");
  const sealed = await readBody(request, FOLLOWER_SEALED_MAX_BYTES);
  return sealed === undefined ? fail("payload_too_large") : fromReply(await mirror.follow(at.id, at.follower, sealed));
}

function ticketPrefix(b: Uint8Array): Uint8Array | undefined {
  try {
    const o = new Obj(decode(b));
    o.uint(0); o.uint(1);
    return o.bytes(2, 16, 16).slice(0, 8);
  } catch { return undefined; }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await route(request, env, await count(request, env));
    } catch (e) {
      if (e instanceof Bad) return fail(e.code);
      if (e instanceof HomeError) return fail(e.errorName);
      // A bug or a Durable Object that is briefly unavailable. Say retryable, reveal nothing, log nothing.
      return fail("retryable", { retryAfterSeconds: 2 });
    }
  },
} satisfies ExportedHandler<Env>;
