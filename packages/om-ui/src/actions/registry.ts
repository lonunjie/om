// Action Registry (ADR-0159): semantic UI action id -> typed CoreIntent | query | presentation op | platform capability.
// It has no canonical-state authority and no generic execute(name, args) path: unknown ids are rejected.
import {
  asConversationId, asDeviceId, asGroupId, asMessageId, canonicalInviteLink, confirmationTarget, parseDeviceLink, parseInviteLink, asOperationId, asPersonId, asProfileId, isProfileExecutionContext,
} from "@om/platform-api";
import type {
  ConfirmationToken, CoreIntent, CoreQuery, ExpressivePackIntent, GroupAdminRight, GroupLimit, GroupIntent, GroupMemberRight, GroupRoomSetting, MessageId, OperationId, PrivacyPolicyLevel, ProfileExecutionContext, RecoveryCustodianCode, RecoveryScope,
} from "@om/platform-api";
import { carries, cleanTitle, previewableUrl } from "../conversations/linkPreviewDraft";
import { DISAPPEAR_TIMERS_S } from "../conversations/disappearing";

export type PresentationOp =
  | { readonly op: "navigate"; readonly conversationId: string }
  | { readonly op: "set-theme"; readonly themeId: string }
  | { readonly op: "open-settings"; readonly section: "devices" | "recovery" };
export type PlatformRequest =
  | { readonly capability: "Files"; readonly purpose: "attach-media" }
  | { readonly capability: "Clipboard"; readonly purpose: "write"; readonly sensitive: boolean };

export type RejectCode = "unknown_action" | "invalid_params" | "invalid_context" | "invalid_confirmation" | "suggestion_cannot_confirm";

export type ActionResult =
  | { readonly status: "intent"; readonly intent: CoreIntent }
  /** A typed step of the groups path (`client.groups.do`), not a CoreIntent: it has no OperationId, the step itself is durable. Direct (user-gesture) origin only. */
  | { readonly status: "group"; readonly intent: GroupIntent }
  | { readonly status: "expressive"; readonly intent: ExpressivePackIntent }
  | { readonly status: "presentation"; readonly op: PresentationOp; readonly query?: CoreQuery }
  | { readonly status: "platform"; readonly request: PlatformRequest }
  | { readonly status: "needs_confirmation"; readonly actionId: string }
  | { readonly status: "rejected"; readonly code: RejectCode };

/** `suggestion` = learned/ranked/Omnibar-autocompleted origin; it can never carry or obtain a confirmation. */
export interface ActionRequest {
  readonly actionId: string;
  readonly params: unknown;
  readonly ctx: ProfileExecutionContext;
  readonly origin: "direct" | "suggestion";
  readonly confirmation?: ConfirmationToken;
}

export type ConfirmationIssue =
  | { readonly status: "issued"; readonly token: ConfirmationToken }
  | { readonly status: "rejected"; readonly code: RejectCode };

export type ConfirmationPrep =
  | { readonly status: "intent"; readonly intent: CoreIntent }
  | { readonly status: "rejected"; readonly code: RejectCode };

export interface ActionRegistry {
  readonly actionIds: readonly string[];
  resolve(req: ActionRequest): ActionResult;
  /**
   * Step 1 of a destructive action (UI-11, ADR-0181): the typed `IssueConfirmation` intent that asks Core for a
   * single-use nonce bound to this action's intent kind and target. Direct (user-gesture) origin only.
   */
  prepareConfirmation(req: Omit<ActionRequest, "confirmation">): ConfirmationPrep;
  /**
   * Step 2: wrap the nonce Core issued (read with `GetConfirmation`) in a single-use token bound to this exact
   * action, params and profile context. Core still checks the nonce itself; this binding is the UI-side guard.
   */
  issueConfirmation(req: Omit<ActionRequest, "confirmation"> & { readonly nonce: string }): ConfirmationIssue;
}

export interface RegistryOptions { readonly newOperationId?: () => OperationId }

type Rec = Readonly<Record<string, unknown>>;
type Built = { readonly intent: (ctx: ProfileExecutionContext, op: OperationId, confirmation: ConfirmationToken) => CoreIntent }
  | { readonly presentation: PresentationOp; readonly query?: CoreQuery }
  | { readonly group: GroupIntent }
  | { readonly expressive: ExpressivePackIntent }
  | { readonly platform: PlatformRequest };
interface Spec { readonly destructive: boolean; readonly parse: (p: Rec, ctx: ProfileExecutionContext) => Built | null }

const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const MAX_TEXT = 65536;
/** Core's bound on a Room topic title (UTF-8 bytes). */
export const MAX_TOPIC_TITLE_BYTES = 256;
/** Core's cap on a group's devices (PRODUCT_LEAF_CAP_LARGE), less the creator's; a test keeps the two in step. */
export const MAX_NEW_GROUP_INVITEES = 512 - 1;
/** The recovery approval link (ADR-0203): its own prefix, never an enrollment link. */
export const RECOVERY_APPROVAL_LINK = /^om:recover-approve\/[A-Za-z0-9_-]{16,200}$/;
const id = (v: unknown): string | null => (typeof v === "string" && ID.test(v) ? v : null);
/** A group screen names a message with files by its file reference, `room/{room}/{id}`; Core reads the id out of it. */
const ROOM_FILE = /^room\/[0-9a-f]{1,128}\/[A-Za-z0-9_.:-]{1,128}$/;
const messageWithFile = (v: unknown): string | null => (typeof v === "string" && ROOM_FILE.test(v) ? v : id(v));
/** The canonical form of a group link (ADR-0373); Core reads what is in it. */
const GROUP_LINK = /^om:group\/[A-Za-z0-9_-]{16,2600}$/;
/** A trimmed, non-empty address or address part of at most `max` UTF-16 units with no control characters. */
const addressPart = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim();
  // eslint-disable-next-line no-control-regex
  return t.length > 0 && t.length <= max && !/[\u0000-\u001f\u007f]/.test(t) ? t : null;
};
const oneOf = <T extends string>(v: unknown, set: readonly T[]): T | null => set.find((s) => s === v) ?? null;
const policies: readonly PrivacyPolicyLevel[] = ["recommended", "hardened", "maximum", "custom"];
const scopes: readonly RecoveryScope[] = ["identity", "history", "provider"];
const custodians: readonly RecoveryCustodianCode[] = ["synced_passkey", "recovery_key", "trusted_contacts", "spare_device"];
/** Strict shape for security-critical actions: any key outside `allowed` (e.g. a "silent" or "skip notice" flag) rejects the request. */
/** The optional `replyTo` of a send: absent, or the id of a message. `null` is a malformed one (the send is refused, never sent without its quote). */
const replyOf = (p: Rec): MessageId | undefined | null => {
  const r = p["replyTo"];
  if (r === undefined) return undefined;
  const v = id(r);
  return v === null ? null : asMessageId(v);
};
/**
 * The optional `mentions` of a send (ADR-0222): none, or at most 64 ranges of code points that lie inside the text, are not empty, do not overlap and name an
 * account (an id; Core checks that it is the other person or a member). `null` is a malformed list: the send is refused, never sent with its mentions silently dropped.
 */
const mentionsOf = (raw: unknown, text: string): readonly { readonly start: number; readonly end: number; readonly account: string }[] | null => {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 64) return null;
  const n = Array.from(text).length;
  let at = 0;
  const out: { start: number; end: number; account: string }[] = [];
  for (const m of raw as unknown[]) {
    if (typeof m !== "object" || m === null) return null;
    const { start, end, account } = m as Record<string, unknown>;
    if (!Number.isInteger(start) || !Number.isInteger(end) || typeof account !== "string" || !/^[0-9A-Za-z_-]{1,128}$/.test(account)) return null;
    const a = start as number; const b = end as number;
    if (a < at || b <= a || b > n) return null;
    at = b;
    out.push({ start: a, end: b, account });
  }
  return out;
};
/** A reaction key Core would accept: 1 to 64 bytes, not blank, no control character. */
const validReactionKey = (k: string): boolean =>
  /\P{White_Space}/u.test(k) && !/[\p{Cc}\p{Cs}]/u.test(k) && new TextEncoder().encode(k).length <= 64;
const exactly = (p: Rec, allowed: readonly string[]): boolean => Object.keys(p).every((k) => allowed.includes(k));
/** A device fix in E7 degrees, or null when any part is out of range. */
const liveFix = (p: Rec): { readonly latE7: number; readonly lonE7: number; readonly accuracyM?: number } | null => {
  const lat = p["latE7"]; const lon = p["lonE7"]; const acc = p["accuracyM"];
  const inRange = (v: unknown, max: number): v is number => typeof v === "number" && Number.isInteger(v) && Math.abs(v) <= max;
  if (!inRange(lat, 900_000_000) || !inRange(lon, 1_800_000_000)) return null;
  if (acc !== undefined && !(typeof acc === "number" && Number.isInteger(acc) && acc >= 1 && acc <= 1_000_000)) return null;
  return { latE7: lat, lonE7: lon, ...(acc === undefined ? {} : { accuracyM: acc }) };
};

/** One Room setting with exactly one field of the expected type. Only what a screen offers is accepted: not `open` joining, not the `recent_window` history (ADR-0189 gives no durations). */
const MEMBER_RIGHTS: readonly GroupMemberRight[] = ["upload", "react", "pin", "change_info"];
const ADMIN_RIGHTS: readonly GroupAdminRight[] = ["change_info", "delete_messages", "remove_people", "add_people", "pin", "disappearing_messages", "topics", "add_admins"];
const GROUP_LIMIT_KINDS: readonly GroupLimit[] = ["post", "upload", "react", "links"];
const isSeconds = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
function parseRoomSetting(v: unknown): GroupRoomSetting | null {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return null;
  const keys = Object.keys(v);
  const k = keys[0];
  if (keys.length !== 1 || k === undefined) return null;
  const x = (v as Record<string, unknown>)[k];
  switch (k) {
    case "protection": return x === 1 || x === 2 || x === 3 ? { protection: x } : null;
    case "join_rule": return x === 1 || x === 2 ? { join_rule: x } : null;
    case "new_device_policy": return x === 1 || x === 2 ? { new_device_policy: x } : null;
    case "members_may_invite": return typeof x === "boolean" ? { members_may_invite: x } : null;
    case "history_policy": return x === 1 || x === 3 ? { history_policy: x } : null;
    case "profile": {
      const q = x as { readonly name?: unknown; readonly description?: unknown } | null;
      return q !== null && typeof q === "object" && Object.keys(q).length === 2 && typeof q.name === "string" && q.name.trim() !== "" && q.name.length <= 64 && typeof q.description === "string" && q.description.length <= 500
        ? { profile: { name: q.name.trim(), description: q.description.trim() } } : null;
    }
    case "photo": {
      const q = x as { readonly media_type?: unknown; readonly data?: unknown } | null;
      if (q === null || typeof q !== "object" || Object.keys(q).length !== 2) return null;
      if (q.media_type === null && q.data === null) return { photo: { media_type: null, data: null } };
      // Core checks the picture itself; this only bounds what a screen may hand it (32 KiB as hex).
      return typeof q.media_type === "string" && typeof q.data === "string" && /^image\/(webp|jpeg|png)$/.test(q.media_type) && q.data.length <= 65536 && /^([0-9a-f]{2})+$/.test(q.data)
        ? { photo: { media_type: q.media_type, data: q.data } } : null;
    }
    case "admin": {
      const a = x as { readonly account?: unknown; readonly admin?: unknown } | null;
      return a !== null && typeof a === "object" && Object.keys(a).length === 2 && typeof a.account === "string" && a.account !== "" && typeof a.admin === "boolean" ? { admin: { account: a.account, admin: a.admin } } : null;
    }
    case "successor": {
      const a = x as { readonly account?: unknown } | null;
      return a !== null && typeof a === "object" && Object.keys(a).length === 1 && typeof a.account === "string" && a.account !== "" ? { successor: { account: a.account } } : null;
    }
    case "members_may_send": return typeof x === "boolean" ? { members_may_send: x } : null;
    case "members_may": {
      const m = x as { readonly right?: unknown; readonly allowed?: unknown } | null;
      const right = MEMBER_RIGHTS.find((r) => r === m?.right);
      return m !== null && typeof m === "object" && Object.keys(m).length === 2 && right !== undefined && typeof m.allowed === "boolean" ? { members_may: { right, allowed: m.allowed } } : null;
    }
    case "admin_rights": {
      const a = x as { readonly account?: unknown; readonly rights?: unknown; readonly title?: unknown } | null;
      if (a === null || typeof a !== "object" || Object.keys(a).length !== 3 || typeof a.account !== "string" || a.account === "" || typeof a.title !== "string" || a.title.length > 32 || !Array.isArray(a.rights)) return null;
      const given = a.rights as readonly unknown[];
      const rights = ADMIN_RIGHTS.filter((r) => given.includes(r));
      return rights.length === given.length && rights.length > 0 ? { admin_rights: { account: a.account, rights, title: a.title } } : null;
    }
    case "remove_owner": {
      const a = x as { readonly account?: unknown } | null;
      return a !== null && typeof a === "object" && Object.keys(a).length === 1 && typeof a.account === "string" && a.account !== "" ? { remove_owner: { account: a.account } } : null;
    }
    // Block, pause, limits and slow mode (ADR-0371): the shapes Core takes; Core decides who may.
    case "timeout": {
      const a = x as { readonly account?: unknown; readonly until?: unknown } | null;
      return a !== null && typeof a === "object" && Object.keys(a).length === 2 && typeof a.account === "string" && a.account !== "" && (a.until === null || isSeconds(a.until)) ? { timeout: { account: a.account, until: a.until } } : null;
    }
    case "slow_mode": return x === null || (isSeconds(x) && x <= 86_400) ? { slow_mode: x } : null;
    case "topic_moderator": {
      const a = x as { readonly topic?: unknown; readonly account?: unknown; readonly on?: unknown } | null;
      return a !== null && typeof a === "object" && Object.keys(a).length === 3 && typeof a.topic === "string" && /^[0-9a-f]{32}$/.test(a.topic) && typeof a.account === "string" && a.account !== "" && typeof a.on === "boolean"
        ? { topic_moderator: { topic: a.topic, account: a.account, on: a.on } } : null;
    }
    case "limits": {
      const a = x as { readonly account?: unknown; readonly limits?: unknown; readonly until?: unknown } | null;
      if (a === null || typeof a !== "object" || !exactly(a, ["account", "limits", "until"]) || typeof a.account !== "string" || a.account === "" || !Array.isArray(a.limits)) return null;
      const given = a.limits as readonly unknown[];
      const limits = GROUP_LIMIT_KINDS.filter((l) => given.includes(l));
      if (limits.length !== given.length || !(a.until === undefined || a.until === null || isSeconds(a.until))) return null;
      return { limits: { account: a.account, limits, ...(a.until === undefined ? {} : { until: a.until }) } };
    }
    case "ban": {
      const a = x as { readonly account?: unknown; readonly banned?: unknown; readonly until?: unknown } | null;
      if (a === null || typeof a !== "object" || !exactly(a, ["account", "banned", "until"]) || typeof a.account !== "string" || a.account === "" || typeof a.banned !== "boolean") return null;
      if (!(a.until === undefined || a.until === null || isSeconds(a.until))) return null;
      return { ban: { account: a.account, banned: a.banned, ...(a.until === undefined ? {} : { until: a.until }) } };
    }
    // Off, or one of the timers a 1:1 chat offers (Core refuses any other from this device).
    case "disappearing_timer": return x === null || (typeof x === "number" && DISAPPEAR_TIMERS_S.includes(x)) ? { disappearing_timer: x } : null;
    default: return null;
  }
}

const callId = (value: unknown): string | null => typeof value === "string" && /^[0-9a-f]{32}$/.test(value) ? value : null;
const callSdp = (value: unknown): value is readonly number[] =>
  Array.isArray(value) && value.length > 0 && value.length <= 16_384 &&
  Array.from(value).every((byte: unknown) => typeof byte === "number" && Number.isInteger(byte) && byte >= 0 && byte <= 255);
const mediaFlags = (value: unknown): value is number => value === 0 || value === 1 || value === 2 || value === 3;

const packDigest = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/.test(value);

function expressiveSend(p: Rec, reaction: boolean): Built | null {
  const conversationId = id(p["conversationId"]);
  const blobId = id(p["blobId"]);
  const messageId = id(p["messageId"]);
  const key = p["key"];
  if (!conversationId || !blobId) return null;
  if (reaction) {
    if (messageId === null || typeof key !== "string" || !validReactionKey(key) ||
        !exactly(p, ["conversationId", "blobId", "messageId", "key"])) return null;
    return { intent: (ctx, operationId) => ({
      kind: "SendExpressive", ctx, operationId, conversationId: asConversationId(conversationId),
      asset: { source: "prepared", blobId }, target: { Reaction: { message_id: asMessageId(messageId), key } },
    }) };
  }
  const threaded = p["threadRootId"] !== undefined;
  const threadRootId = threaded ? id(p["threadRootId"]) : null;
  if ((threaded && threadRootId === null) || !exactly(p, ["conversationId", "blobId", ...(threaded ? ["threadRootId"] : [])])) return null;
  return { intent: (ctx, operationId) => ({
    kind: "SendExpressive", ctx, operationId, conversationId: asConversationId(conversationId),
    asset: { source: "prepared", blobId }, target: "Attachment", ...(threadRootId === null ? {} : { threadRootId }),
  }) };
}

const SPECS: Readonly<Record<string, Spec>> = {
  "send-sticker": { destructive: false, parse: (p) => expressiveSend(p, false) },
  "set-custom-reaction": { destructive: false, parse: (p) => expressiveSend(p, true) },
  "set-expressive-favourite": { destructive: false, parse: (p) => {
    const { packId, releaseId, itemId, present } = p;
    if (!packDigest(packId) || !packDigest(releaseId) || typeof itemId !== "string" || itemId.length === 0 ||
        Array.from(itemId).length > 128 || typeof present !== "boolean" || !exactly(p, ["packId", "releaseId", "itemId", "present"])) return null;
    return { expressive: { kind: "update_picker", packId, releaseId, itemId, change: { kind: "favourite", present } } };
  } },
  "remove-expressive-pack": { destructive: false, parse: (p) => {
    const { packId } = p;
    return packDigest(packId) && exactly(p, ["packId"]) ? { expressive: { kind: "remove_pack", packId } } : null;
  } },
  "add-sticker": { destructive: false, parse: (p) => {
    const { label, webp } = p;
    if (typeof label !== "string" || label.trim() === "" || Array.from(label).length > 64 || !(webp instanceof Uint8Array) ||
        webp.length === 0 || webp.length > 150 * 1024 || !exactly(p, ["label", "webp"])) return null;
    return { expressive: { kind: "add_sticker", label, webp } };
  } },
  "remove-sticker": { destructive: false, parse: (p) => {
    const { itemId } = p;
    return typeof itemId === "string" && itemId.length > 0 && itemId.length <= 128 && exactly(p, ["itemId"])
      ? { expressive: { kind: "remove_sticker", itemId } } : null;
  } },
  "save-gif": { destructive: false, parse: (p) => {
    const { title, credit, gif } = p;
    if (typeof title !== "string" || typeof credit !== "string" || !(gif instanceof Uint8Array) ||
        gif.length === 0 || gif.length > 4 * 1024 * 1024 || !exactly(p, ["title", "credit", "gif"])) return null;
    return { expressive: { kind: "save_gif", title: title.slice(0, 120), credit: credit.slice(0, 600), gif } };
  } },
  "remove-gif": { destructive: false, parse: (p) => {
    const { id } = p;
    return packDigest(id) && exactly(p, ["id"]) ? { expressive: { kind: "remove_gif", id } } : null;
  } },
  "install-expressive-pack": { destructive: false, parse: (p) => {
    const { input, releaseId, controlDigest, cached, ticket } = p;
    if (!packDigest(releaseId) || !(controlDigest === null || packDigest(controlDigest))) return null;
    if (typeof ticket === "number" && Number.isSafeInteger(ticket) && ticket > 0
        && exactly(p, ["ticket", "releaseId", "controlDigest"])) {
      return { expressive: { kind: "install_pack_file", ticket, confirmation: { releaseId, controlDigest } } };
    }
    if (!isRec(input) || !(input["release"] instanceof Uint8Array) ||
        !(input["control"] === undefined || input["control"] instanceof Uint8Array) ||
        !exactly(input, ["release", "control"]) || !Array.isArray(cached) ||
        cached.length > 512 || !exactly(p, ["input", "releaseId", "controlDigest", "cached"])) return null;
    const blobs: { blobId: string; ciphertext: Uint8Array }[] = [];
    for (const value of cached as unknown[]) {
      if (!isRec(value) || !packDigest(value["blobId"]) || !(value["ciphertext"] instanceof Uint8Array) ||
          !exactly(value, ["blobId", "ciphertext"])) return null;
      blobs.push({ blobId: value["blobId"], ciphertext: value["ciphertext"] });
    }
    return { expressive: {
      kind: "install_pack",
      input: { release: input["release"], ...(input["control"] === undefined ? {} : { control: input["control"] }) },
      confirmation: { releaseId, controlDigest }, policy: "Lazy", favourites: [], cached: blobs,
    } };
  } },
  "start-call": { destructive: false, parse: (p) => {
    const target = id(p["target"]);
    const media = oneOf(p["media"], ["audio", "video"]);
    const sdp = p["sdp"];
    if (!target || !media || !callSdp(sdp) || !exactly(p, ["target", "media", "sdp"])) return null;
    return { intent: (ctx, op) => ({ kind: "StartCall", ctx, operationId: op, target: asPersonId(target), media, sdp }) };
  } },
  "accept-call": { destructive: false, parse: (p) => {
    const callSessionId = callId(p["callSessionId"]);
    const sdp = p["sdp"];
    const flags = p["mediaFlags"];
    if (!callSessionId || !callSdp(sdp) || !mediaFlags(flags) || !exactly(p, ["callSessionId", "sdp", "mediaFlags"])) return null;
    return { intent: (ctx, op) => ({ kind: "AcceptCall", ctx, operationId: op, callSessionId, sdp, mediaFlags: flags }) };
  } },
  "decline-call": { destructive: false, parse: (p) => {
    const callSessionId = callId(p["callSessionId"]);
    if (!callSessionId || !exactly(p, ["callSessionId"])) return null;
    return { intent: (ctx, op) => ({ kind: "DeclineCall", ctx, operationId: op, callSessionId }) };
  } },
  "end-call": { destructive: false, parse: (p) => {
    const callSessionId = callId(p["callSessionId"]);
    if (!callSessionId || !exactly(p, ["callSessionId"])) return null;
    return { intent: (ctx, op) => ({ kind: "EndCall", ctx, operationId: op, callSessionId }) };
  } },
  "update-call-ice": { destructive: false, parse: (p) => {
    const callSessionId = callId(p["callSessionId"]);
    const sdp = p["sdp"];
    if (!callSessionId || !callSdp(sdp) || !exactly(p, ["callSessionId", "sdp"])) return null;
    return { intent: (ctx, op) => ({ kind: "UpdateCallIce", ctx, operationId: op, callSessionId, sdp }) };
  } },
  "set-call-media": { destructive: false, parse: (p) => {
    const callSessionId = callId(p["callSessionId"]);
    const flags = p["mediaFlags"];
    if (!callSessionId || !mediaFlags(flags) || !exactly(p, ["callSessionId", "mediaFlags"])) return null;
    return { intent: (ctx, op) => ({ kind: "SetCallMedia", ctx, operationId: op, callSessionId, mediaFlags: flags }) };
  } },
  "open-conversation": { destructive: false, parse: (p, ctx) => {
    const c = id(p["conversationId"]);
    if (c === null) return null;
    return { presentation: { op: "navigate", conversationId: c }, query: { kind: "GetConversationView", ctx, conversationId: asConversationId(c) } };
  } },
  "send-message": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const t = p["text"]; const r = replyOf(p);
    if (!c || typeof t !== "string" || t.trim() === "" || t.length > MAX_TEXT || r === null) return null;
    const mentions = mentionsOf(p["mentions"], t);
    if (mentions === null) return null;
    // A sender-built link card (ADR-0320, ADR-0327): only a title this device already held or the person typed; its link is a word of the text.
    const topic = p["topicId"] === undefined ? undefined : id(p["topicId"]);
    if (topic === null) return null;
    const thread = p["threadRootId"] === undefined ? undefined : id(p["threadRootId"]);
    if (thread === null) return null;
    const lp = p["linkPreview"];
    if (lp !== undefined) {
      if (typeof lp !== "object" || lp === null || Array.isArray(lp)) return null;
      const o = lp as Record<string, unknown>;
      if (!exactly(o, ["url", "title"]) || typeof o["url"] !== "string" || typeof o["title"] !== "string" || !previewableUrl(o["url"]) || !carries(t, o["url"])) return null;
      const title = cleanTitle(o["title"]);
      if (title === "") return null;
      const linkPreview = { url: o["url"], title };
      return { intent: (ctx, op) => ({ kind: "SendMessageWithLinkPreview", ctx, operationId: op, conversationId: asConversationId(c), draft: { text: t, ...(r === undefined ? {} : { replyTo: r }), ...(topic === undefined ? {} : { topicId: topic }), ...(thread === undefined ? {} : { threadRootId: thread }) }, ...(mentions.length === 0 ? {} : { mentions: mentions.map((m) => ({ start: m.start, end: m.end, accountId: m.account })) }), linkPreview }) };
    }
    if (mentions.length > 0) return { intent: (ctx, op) => ({ kind: "SendMessageMentioning", ctx, operationId: op, conversationId: asConversationId(c), draft: { text: t, ...(r === undefined ? {} : { replyTo: r }), ...(topic === undefined ? {} : { topicId: topic }), ...(thread === undefined ? {} : { threadRootId: thread }) }, mentions: mentions.map((m) => ({ start: m.start, end: m.end, accountId: m.account })) }) };
    return { intent: (ctx, op) => ({ kind: "SendMessage", ctx, operationId: op, conversationId: asConversationId(c), draft: { text: t, ...(r === undefined ? {} : { replyTo: r }), ...(topic === undefined ? {} : { topicId: topic }), ...(thread === undefined ? {} : { threadRootId: thread }) } }) };
  } },
  // Ordinary groups (ADR-0177). They go to `client.groups.do`, never to the generic CoreIntent path. A person's own tap is the only origin:
  // a suggestion (Omnibar, learned rank) cannot start, answer or leave a group. Leave and remove are consequential: the screen states the scope first.
  "group-create": { destructive: false, parse: (p) => {
    const name = p["name"]; const rel = p["relationshipIds"]; const level = p["protection"]; const only = p["adminsOnly"];
    if (!exactly(p, ["name", "relationshipIds", ...(level === undefined ? [] : ["protection"]), ...(only === undefined ? [] : ["adminsOnly"])]) || (only !== undefined && only !== true) || typeof name !== "string" || name.length > 64 || !Array.isArray(rel) || rel.length < 1 || rel.length > MAX_NEW_GROUP_INVITEES) return null;
    const ids: string[] = [];
    for (const r of rel as unknown[]) { const v = id(r); if (v === null || ids.includes(v)) return null; ids.push(v); }
    const relationshipIds = ids.map(asConversationId);
    // No level named: the default Recommended (`create`). A named level is one of the three of ADR-0189; anything else is refused here, never guessed.
    if (level === undefined && only !== true) return { group: { kind: "create", name: name.trim(), relationshipIds } };
    const protection = level === undefined ? 1 : level;
    if (protection !== 1 && protection !== 2 && protection !== 3) return null;
    return { group: { kind: "create_with_protection", name: name.trim(), relationshipIds, protection, ...(only === true ? { adminsOnly: true } : {}) } };
  } },
  // ADR-0468: the group a one-to-one bot chat is. Nobody is invited into it; `group-add-bot` follows.
  "group-create-bot-chat": { destructive: false, parse: (p) => {
    const name = p["name"];
    if (!exactly(p, ["name"]) || typeof name !== "string" || name.trim() !== name || name === "" || name.length > 64) return null;
    return { group: { kind: "create", name, relationshipIds: [] } };
  } },
  // One Room setting. Tightening applies at once; a loosening carries `confirmed: true` only after the screen named what changes (Core refuses it otherwise).
  "group-room-setting": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const s = p["setting"]; const c = p["confirmed"];
    if (g === null || !exactly(p, c === undefined ? ["conversationId", "setting"] : ["conversationId", "setting", "confirmed"]) || (c !== undefined && typeof c !== "boolean")) return null;
    const setting = parseRoomSetting(s);
    if (setting === null) return null;
    return { group: { kind: "room_setting", conversationId: asGroupId(g), setting, ...(c === true ? { confirmed: true } : {}) } };
  } },
  // ADR-0332: delivery through the queue of this person's Beacon, on or off. The screen says what the Beacon sees first.
  "group-delivery": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const on = p["on"];
    if (g === null || !exactly(p, ["conversationId", "on"]) || typeof on !== "boolean") return null;
    return { group: { kind: "group_delivery", conversationId: asGroupId(g), on } };
  } },
  // ADR-0332 rule 6: alerts from such a group while the app is closed. The switch says that the group's Beacon learns this one.
  "group-alerts": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const on = p["on"];
    if (g === null || !exactly(p, ["conversationId", "on"]) || typeof on !== "boolean") return null;
    return { group: { kind: "group_alerts", conversationId: asGroupId(g), on } };
  } },
  // Group calls (ADR-0293, ADR-0300): Core refuses them `unsupported` unless the host turned them on. Joining
  // shows this device to the Room's joined devices, so only a person's own tap joins; `video` asks for the camera too (media flag 2).
  "group-join-call": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const c = p["callId"]; const v = p["video"];
    const keys = ["conversationId", ...(c === undefined ? [] : ["callId"]), ...(v === undefined ? [] : ["video"])];
    if (g === null || !exactly(p, keys) || (c !== undefined && callId(c) === null) || (v !== undefined && typeof v !== "boolean")) return null;
    return { group: { kind: "join_call", conversationId: asGroupId(g), ...(typeof c === "string" ? { callId: c } : {}), mediaFlags: v === true ? 3 : 1 } };
  } },
  "group-leave-call": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const c = callId(p["callId"]);
    if (g === null || c === null || !exactly(p, ["conversationId", "callId"])) return null;
    return { group: { kind: "leave_call", conversationId: asGroupId(g), callId: c } };
  } },
  "group-invite": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const r = id(p["relationshipId"]);
    if (!exactly(p, ["conversationId", "relationshipId"]) || g === null || r === null) return null;
    return { group: { kind: "invite", conversationId: asGroupId(g), relationshipId: asConversationId(r) } };
  } },
  "group-ask-to-rejoin": { destructive: false, parse: (p) => {
    const r = id(p["relationshipId"]); const hint = p["roomHint"];
    if (!exactly(p, ["relationshipId", "roomHint"]) || r === null || typeof hint !== "string" || hint.trim() === "" || hint.length > 256) return null;
    return { group: { kind: "ask_to_rejoin", relationshipId: asConversationId(r), roomHint: hint } };
  } },
  "group-resolve-rejoin": { destructive: false, parse: (p) => {
    const r = id(p["requestId"]); const agree = p["agree"];
    if (!exactly(p, ["requestId", "agree"]) || r === null || typeof agree !== "boolean") return null;
    return { group: { kind: "resolve_rejoin", requestId: r, agree } };
  } },
  "group-accept": { destructive: false, parse: (p) => {
    const i = id(p["inviteId"]);
    if (!exactly(p, ["inviteId"]) || i === null) return null;
    return { group: { kind: "accept", inviteId: i } };
  } },
  "group-decline": { destructive: false, parse: (p) => {
    const i = id(p["inviteId"]);
    if (!exactly(p, ["inviteId"]) || i === null) return null;
    return { group: { kind: "decline", inviteId: i } };
  } },
  "group-leave": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]);
    if (!exactly(p, ["conversationId"]) || g === null) return null;
    return { group: { kind: "leave", conversationId: asGroupId(g) } };
  } },
  "group-remove-recent": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const a = id(p["account"]); const since = p["sinceMs"];
    if (!exactly(p, ["conversationId", "account", "sinceMs"]) || g === null || a === null || typeof since !== "number" || !Number.isSafeInteger(since) || since < 0) return null;
    return { group: { kind: "remove_recent_messages", conversationId: asGroupId(g), account: a, sinceMs: since } };
  } },
  // Group links (ADR-0373). Making, ending and helping are an admin's own taps; asking to join sends nothing before the person's tap.
  "group-link-create": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const name = p["name"]; const expires = p["expires"]; const max = p["maxUses"];
    const whole = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
    if (!exactly(p, ["conversationId", "name", "expires", ...(max === undefined ? [] : ["maxUses"])]) || g === null || typeof name !== "string" || name.trim() === "" || name.length > 64 || !whole(expires) || (max !== undefined && !whole(max))) return null;
    return { group: { kind: "link_create", conversationId: asGroupId(g), name: name.trim(), expires, ...(max === undefined ? {} : { maxUses: max }) } };
  } },
  "group-link-end": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const r = id(p["joinRef"]);
    return !exactly(p, ["conversationId", "joinRef"]) || g === null || r === null ? null : { group: { kind: "link_end", conversationId: asGroupId(g), joinRef: r } };
  } },
  "group-link-help": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const r = id(p["joinRef"]);
    return !exactly(p, ["conversationId", "joinRef"]) || g === null || r === null ? null : { group: { kind: "link_help", conversationId: asGroupId(g), joinRef: r } };
  } },
  "group-link-join": { destructive: false, parse: (p) => {
    const text = p["text"];
    return !exactly(p, ["text"]) || typeof text !== "string" || !GROUP_LINK.test(text) ? null : { group: { kind: "link_join", text } };
  } },
  // Communities (ADR-0415): each is the person's own tap. A group admin adds or takes out their own group.
  "group-community-create": { destructive: false, parse: (p) => {
    const name = p["name"];
    return !exactly(p, ["name"]) || typeof name !== "string" || name.trim() === "" || Array.from(name.trim()).length > 64 ? null : { group: { kind: "community_create", name: name.trim() } };
  } },
  "group-community-add": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const c = id(p["spaceId"]); const announcements = p["announcements"];
    return !exactly(p, ["conversationId", "spaceId", "announcements"]) || g === null || c === null || typeof announcements !== "boolean" ? null : { group: { kind: "community_add", spaceId: c, conversationId: asGroupId(g), announcements } };
  } },
  "group-community-remove": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const c = id(p["spaceId"]);
    return !exactly(p, ["conversationId", "spaceId"]) || g === null || c === null ? null : { group: { kind: "community_remove", spaceId: c, conversationId: asGroupId(g) } };
  } },
  "group-community-rename": { destructive: false, parse: (p) => {
    const c = id(p["spaceId"]); const name = p["name"];
    return !exactly(p, ["spaceId", "name"]) || c === null || typeof name !== "string" || name.trim() === "" || name.length > 128 ? null : { group: { kind: "community_rename", spaceId: c, name } };
  } },
  "group-community-remove-member": { destructive: false, parse: (p) => {
    const c = id(p["spaceId"]); const account = id(p["account"]);
    return !exactly(p, ["spaceId", "account"]) || c === null || account === null ? null : { group: { kind: "community_remove_member", spaceId: c, account } };
  } },
  "group-community-add-back": { destructive: false, parse: (p) => {
    const c = id(p["spaceId"]); const account = id(p["account"]);
    return !exactly(p, ["spaceId", "account"]) || c === null || account === null ? null : { group: { kind: "community_add_back", spaceId: c, account } };
  } },
  "group-community-make-admin": { destructive: false, parse: (p) => {
    const c = id(p["spaceId"]); const account = id(p["account"]);
    return !exactly(p, ["spaceId", "account"]) || c === null || account === null ? null : { group: { kind: "community_make_admin", spaceId: c, account } };
  } },
  "group-community-drop-admin": { destructive: false, parse: (p) => {
    const c = id(p["spaceId"]); const account = id(p["account"]);
    return !exactly(p, ["spaceId", "account"]) || c === null || account === null ? null : { group: { kind: "community_drop_admin", spaceId: c, account } };
  } },
  "group-community-resolve": { destructive: false, parse: (p) => {
    const c = id(p["spaceId"]); const keep = id(p["keep"]);
    return !exactly(p, ["spaceId", "keep"]) || c === null || keep === null ? null : { group: { kind: "community_resolve", spaceId: c, keep } };
  } },
  "group-community-leave": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]);
    return !exactly(p, ["conversationId"]) || g === null ? null : { group: { kind: "community_leave", conversationId: asGroupId(g) } };
  } },
  "group-community-join": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]);
    return !exactly(p, ["conversationId"]) || g === null ? null : { group: { kind: "community_join", conversationId: asGroupId(g) } };
  } },
  "group-community-quit": { destructive: false, parse: (p) => {
    const c = id(p["spaceId"]);
    return !exactly(p, ["spaceId"]) || c === null ? null : { group: { kind: "community_quit", spaceId: c } };
  } },
  "group-link-cancel": { destructive: false, parse: (p) => {
    const i = id(p["inviteId"]);
    return !exactly(p, ["inviteId"]) || i === null ? null : { group: { kind: "link_cancel", inviteId: i } };
  } },
  "group-approve-join": { destructive: false, parse: (p) => {
    const i = id(p["inviteId"]);
    return !exactly(p, ["inviteId"]) || i === null ? null : { group: { kind: "approve_join", inviteId: i } };
  } },
  "group-decline-join": { destructive: false, parse: (p) => {
    const i = id(p["inviteId"]);
    return !exactly(p, ["inviteId"]) || i === null ? null : { group: { kind: "decline_join", inviteId: i } };
  } },
  // ADR-0446: add the bot whose card was fetched from its link, or take a bot out. The screen names it and asks first.
  "group-add-bot": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const link = p["link"]; const blob = p["blob"];
    if (g === null || !exactly(p, ["conversationId", "link", "blob"]) || typeof link !== "string" || !link.startsWith("om:bot/") || link.length > 4096) return null;
    if (typeof blob !== "string" || blob.length > 2 * (65_536 + 16) || !/^(?:[0-9a-f]{2})+$/.test(blob)) return null;
    return { group: { kind: "add_bot", conversationId: asGroupId(g), link, blob } };
  } },
  "group-remove-bot": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const s = p["serviceId"];
    if (g === null || !exactly(p, ["conversationId", "serviceId"]) || typeof s !== "string" || !/^[0-9a-f]{64}$/.test(s)) return null;
    return { group: { kind: "remove_scope_member", conversationId: asGroupId(g), object: 1, id: s } };
  } },
  // ADR-0447: the person who controls a bot withdraws its key. The screen names it and asks first.
  "group-withdraw-bot-key": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const s = p["serviceId"];
    if (g === null || !exactly(p, ["conversationId", "serviceId"]) || typeof s !== "string" || !/^[0-9a-f]{64}$/.test(s)) return null;
    return { group: { kind: "withdraw_bot_key", conversationId: asGroupId(g), id: s } };
  } },
  // ADR-0463: an admin lets a paused bot read and post again. The screen names it and asks first.
  "group-approve-bot": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const s = p["serviceId"];
    if (g === null || !exactly(p, ["conversationId", "serviceId"]) || typeof s !== "string" || !/^[0-9a-f]{64}$/.test(s)) return null;
    return { group: { kind: "approve_bot", conversationId: asGroupId(g), id: s } };
  } },
  "group-remove-member": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const a = id(p["account"]);
    if (!exactly(p, ["conversationId", "account"]) || g === null || a === null) return null;
    return { group: { kind: "remove", conversationId: asGroupId(g), account: a } };
  } },
  "group-send-text": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const t = p["text"];
    if (!exactly(p, ["conversationId", "text"]) || g === null || typeof t !== "string" || t.trim() === "" || t.length > MAX_TEXT) return null;
    return { group: { kind: "send_text", conversationId: asGroupId(g), text: t } };
  } },
  "group-send-mentions": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const t = p["text"]; const r = p["replyTo"] === undefined ? undefined : id(p["replyTo"]);
    if (g === null || r === null || typeof t !== "string" || t.trim() === "" || t.length > MAX_TEXT) return null;
    const mentions = mentionsOf(p["mentions"], t);
    if (mentions === null || mentions.length === 0) return null;
    return { group: { kind: "send_mentions", conversationId: asGroupId(g), text: t, ...(r === undefined ? {} : { replyTo: r }), mentions } };
  } },
  "group-create-poll": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const q = p["question"]; const o = p["options"]; const multiple = p["multiple"]; const v = p["visibility"]; const max = p["maxSelections"];
    if (g === null || typeof q !== "string" || q.trim() === "" || q.length > 256 || !Array.isArray(o) || o.length < 2 || o.length > 12 || typeof multiple !== "boolean") return null;
    if (v !== "immediate" && v !== "after_vote" && v !== "after_close") return null;
    const options: string[] = [];
    for (const x of o as unknown[]) { if (typeof x !== "string" || x.trim() === "" || x.length > 80 || options.includes(x.trim())) return null; options.push(x.trim()); }
    if (max !== undefined && (!multiple || !Number.isInteger(max) || (max as number) < 2 || (max as number) > options.length)) return null;
    return { group: { kind: "create_poll", conversationId: asGroupId(g), question: q.trim(), options, multiple, ...(max === undefined ? {} : { maxSelections: max as number }), visibility: v } };
  } },
  "group-vote-poll": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const m = id(p["pollId"]); const o = p["optionIds"];
    if (!exactly(p, ["conversationId", "pollId", "optionIds"]) || g === null || m === null || !Array.isArray(o) || o.length > 12) return null;
    const ids: number[] = [];
    for (const x of o as unknown[]) { if (typeof x !== "number" || !Number.isInteger(x) || x < 0 || x > 31 || ids.includes(x)) return null; ids.push(x); }
    return { group: { kind: "vote_poll", conversationId: asGroupId(g), pollId: m, optionIds: ids } };
  } },
  "group-close-poll": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const m = id(p["pollId"]);
    if (!exactly(p, ["conversationId", "pollId"]) || g === null || m === null) return null;
    return { group: { kind: "close_poll", conversationId: asGroupId(g), pollId: m } };
  } },
  "group-send-reply": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const t = p["text"]; const r = id(p["replyTo"]);
    if (!exactly(p, ["conversationId", "text", "replyTo"]) || g === null || r === null || typeof t !== "string" || t.trim() === "" || t.length > MAX_TEXT) return null;
    return { group: { kind: "send_reply", conversationId: asGroupId(g), text: t, replyTo: r } };
  } },
  "group-react-message": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const m = id(p["messageId"]); const k = p["reaction"]; const present = p["present"];
    if (!exactly(p, ["conversationId", "messageId", "reaction", "present"]) || g === null || m === null || typeof present !== "boolean" || typeof k !== "string" || !validReactionKey(k)) return null;
    return { group: { kind: "set_reaction", conversationId: asGroupId(g), messageId: m, key: k, present } };
  } },
  "group-edit-message": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const m = id(p["messageId"]); const t = p["text"];
    if (!exactly(p, ["conversationId", "messageId", "text"]) || g === null || m === null || typeof t !== "string" || t.trim() === "" || t.length > MAX_TEXT) return null;
    return { group: { kind: "edit_message", conversationId: asGroupId(g), messageId: m, text: t } };
  } },
  "group-delete-message": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const m = id(p["messageId"]);
    if (!exactly(p, ["conversationId", "messageId"]) || g === null || m === null) return null;
    return { group: { kind: "delete_message", conversationId: asGroupId(g), messageId: m } };
  } },
  // Room topics (ADR-0303), engineering builds only: Core refuses `not_in_this_build` elsewhere and checks the capability itself.
  "group-pin-message": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const m = id(p["messageId"]); const present = p["present"];
    if (!exactly(p, ["conversationId", "messageId", "present"]) || g === null || m === null || typeof present !== "boolean") return null;
    return { group: { kind: "set_pin", conversationId: asGroupId(g), messageId: m, present } };
  } },
  "group-redact-message": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const m = id(p["messageId"]);
    if (!exactly(p, ["conversationId", "messageId"]) || g === null || m === null) return null;
    return { group: { kind: "redact", conversationId: asGroupId(g), messageId: m } };
  } },
  // Room topics (ADR-0303), engineering builds only: Core refuses `not_in_this_build` elsewhere and checks the capability itself.
  "group-create-topic": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const t = p["title"];
    if (!exactly(p, ["conversationId", "title"]) || g === null || typeof t !== "string" || t.trim() === "" || new TextEncoder().encode(t).length > MAX_TOPIC_TITLE_BYTES) return null;
    return { group: { kind: "create_topic", conversationId: asGroupId(g), title: t } };
  } },
  "group-send-in-topic": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const topic = id(p["topicId"]); const t = p["text"]; const r = p["replyTo"] === undefined ? undefined : id(p["replyTo"]);
    if (!exactly(p, ["conversationId", "topicId", "text", "replyTo", "mentions"]) || g === null || topic === null || r === null || typeof t !== "string" || t.trim() === "" || t.length > MAX_TEXT) return null;
    const mentions = mentionsOf(p["mentions"], t);
    if (mentions === null) return null;
    return { group: { kind: "send_in_topic", conversationId: asGroupId(g), topicId: topic, text: t, ...(r === undefined ? {} : { replyTo: r }), ...(mentions.length === 0 ? {} : { mentions }) } };
  } },
  "group-rename-topic": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const topic = id(p["topicId"]); const t = p["title"];
    if (!exactly(p, ["conversationId", "topicId", "title"]) || g === null || topic === null || typeof t !== "string" || t.trim() === "" || new TextEncoder().encode(t).length > MAX_TOPIC_TITLE_BYTES) return null;
    return { group: { kind: "rename_topic", conversationId: asGroupId(g), topicId: topic, title: t } };
  } },
  "group-move-to-topic": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const m = id(p["messageId"]); const topic = p["topicId"] === undefined ? undefined : id(p["topicId"]);
    if (!exactly(p, ["conversationId", "messageId", "topicId"]) || g === null || m === null || topic === null) return null;
    return { group: { kind: "move_to_topic", conversationId: asGroupId(g), messageId: m, ...(topic === undefined ? {} : { topicId: topic }) } };
  } },
  "group-set-topic-status": { destructive: false, parse: (p) => {
    const g = id(p["conversationId"]); const t = id(p["topicId"]); const st = p["status"];
    if (!exactly(p, ["conversationId", "topicId", "status"]) || g === null || t === null || (st !== 1 && st !== 2 && st !== 3)) return null;
    return { group: { kind: "set_topic_status", conversationId: asGroupId(g), topicId: t, status: st } };
  } },
  "send-attachments": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const t = p["text"]; const a = p["attachments"]; const r = replyOf(p);
    const topic = p["topicId"] === undefined ? undefined : id(p["topicId"]);
    const thread = p["threadRootId"] === undefined ? undefined : id(p["threadRootId"]);
    if (!exactly(p, ["conversationId", "text", "attachments", "replyTo", "topicId", "threadRootId"]) || r === null || topic === null || thread === null || !c || typeof t !== "string" || t.length > MAX_TEXT || !Array.isArray(a) || a.length < 1 || a.length > 32) return null;
    const items: { blobId: string; voiceNote?: { waveform?: string }; videoNote?: boolean; piece?: boolean }[] = [];
    for (const x of a as unknown[]) {
      if (x === null || typeof x !== "object") return null;
      const o = x as Rec;
      const blobId = o["blobId"];
      const voice = o["voiceNote"]; const video = o["videoNote"]; const piece = o["piece"];
      // A piece of a large file (ADR-0422) is never a recording.
      if (piece !== undefined && (piece !== true || voice !== undefined || video !== undefined)) return null;
      if (typeof blobId !== "string" || !/^[0-9a-f]{64}$/.test(blobId)) return null;
      if (video !== undefined && (video !== true || voice !== undefined)) return null;
      if (voice === undefined) { items.push({ blobId, ...(video === true ? { videoNote: true } : {}), ...(piece === true ? { piece: true } : {}) }); continue; }
      const wf = voice !== null && typeof voice === "object" ? (voice as Rec)["waveform"] : undefined;
      if (voice === null || typeof voice !== "object" || (wf !== undefined && (typeof wf !== "string" || !/^([0-9a-f]{2}){16,256}$/.test(wf)))) return null;
      items.push({ blobId, voiceNote: wf === undefined ? {} : { waveform: wf } });
    }
    // Up to 8 files in a message, or one large file in up to 32 pieces.
    const pieces = items.filter((i) => i.piece === true).length;
    if (pieces === 0 ? items.length > 8 : pieces !== items.length || pieces < 2) return null;
    if (items.filter((i) => i.voiceNote !== undefined).length > 1 || items.filter((i) => i.videoNote === true).length > 1) return null; // one recording of a kind per message
    return { intent: (ctx, op) => ({ kind: "SendAttachments", ctx, operationId: op, conversationId: asConversationId(c), draft: { text: t, ...(r === undefined ? {} : { replyTo: r }), ...(topic === undefined ? {} : { topicId: topic }), ...(thread === undefined ? {} : { threadRootId: thread }) }, attachments: items }) };
  } },
  "send-view-once": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const b = p["blobId"];
    if (!exactly(p, ["conversationId", "blobId"]) || !c || typeof b !== "string" || !/^[0-9a-f]{64}$/.test(b)) return null;
    return { intent: (ctx, op) => ({ kind: "SendViewOnce", ctx, operationId: op, conversationId: asConversationId(c), attachments: [{ blobId: b }] }) };
  } },
  "view-once-open": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const m = messageWithFile(p["messageId"]);
    if (!exactly(p, ["conversationId", "messageId"]) || !c || !m) return null;
    return { intent: (ctx, op) => ({ kind: "ConsumeViewOnce", ctx, operationId: op, conversationId: asConversationId(c), messageId: asMessageId(m) }) };
  } },
  "send-attachments-direct": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const t = p["text"]; const a = p["attachments"]; const r = replyOf(p);
    if (!exactly(p, ["conversationId", "text", "attachments", "replyTo"]) || r === null || !c || typeof t !== "string" || t.length > MAX_TEXT || !Array.isArray(a) || a.length < 1 || a.length > 16) return null;
    const items: { blobId: string; voiceNote?: { waveform?: string }; videoNote?: boolean; piece?: boolean }[] = [];
    for (const x of a as unknown[]) {
      if (x === null || typeof x !== "object") return null;
      const o = x as Rec;
      const blobId = o["blobId"];
      const voice = o["voiceNote"]; const video = o["videoNote"]; const piece = o["piece"];
      if (piece !== undefined && (piece !== true || voice !== undefined || video !== undefined)) return null;
      if (typeof blobId !== "string" || !/^[0-9a-f]{64}$/.test(blobId)) return null;
      if (video !== undefined && (video !== true || voice !== undefined)) return null;
      if (voice === undefined) { items.push({ blobId, ...(video === true ? { videoNote: true } : {}), ...(piece === true ? { piece: true } : {}) }); continue; }
      const wf = voice !== null && typeof voice === "object" ? (voice as Rec)["waveform"] : undefined;
      if (voice === null || typeof voice !== "object" || (wf !== undefined && (typeof wf !== "string" || !/^([0-9a-f]{2}){16,256}$/.test(wf)))) return null;
      items.push({ blobId, voiceNote: wf === undefined ? {} : { waveform: wf } });
    }
    if (items.filter((i) => i.voiceNote !== undefined).length > 1 || items.some((i) => i.videoNote === true)) return null; // a video message goes through the delivery service
    // Up to 8 files in a message, or one large file in up to 16 pieces, each of which is one live offer (ADR-0465).
    const pieces = items.filter((i) => i.piece === true).length;
    if (pieces === 0 ? items.length > 8 : pieces !== items.length || pieces < 2) return null;
    return { intent: (ctx, op) => ({ kind: "SendAttachmentsDirect", ctx, operationId: op, conversationId: asConversationId(c), draft: { text: t, ...(r === undefined ? {} : { replyTo: r }) }, attachments: items }) };
  } },
  "withdraw-direct-offer": { destructive: false, parse: (p) => {
    const m = id(p["messageId"]);
    if (!exactly(p, ["messageId"]) || m === null) return null;
    return { intent: (ctx, op) => ({ kind: "WithdrawDirectOffer", ctx, operationId: op, messageId: asMessageId(m) }) };
  } },
  "send-location": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const lat = p["latE7"]; const lon = p["lonE7"]; const acc = p["accuracyM"];
    if (!exactly(p, ["conversationId", "latE7", "lonE7", "accuracyM", "label", "note"]) || !c) return null;
    const inRange = (v: unknown, max: number): v is number => typeof v === "number" && Number.isInteger(v) && Math.abs(v) <= max;
    if (!inRange(lat, 900_000_000) || !inRange(lon, 1_800_000_000)) return null;
    if (acc !== undefined && !(typeof acc === "number" && Number.isInteger(acc) && acc >= 1 && acc <= 1_000_000)) return null;
    const text = (v: unknown): string | undefined | null => (v === undefined ? undefined : typeof v === "string" && v.length <= 256 ? v : null);
    const label = text(p["label"]); const note = text(p["note"]);
    if (label === null || note === null) return null;
    return { intent: (ctx, op) => ({ kind: "SendLocation", ctx, operationId: op, conversationId: asConversationId(c), latE7: lat, lonE7: lon, ...(acc === undefined ? {} : { accuracyM: acc }), ...(label === undefined ? {} : { label }), ...(note === undefined ? {} : { note }) }) };
  } },
  // Live location (ADR-0405): started by a press, moved while OM is open, ended by a press or at its time.
  "start-live-location": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const fix = liveFix(p); const d = p["durationS"]; const note = p["note"];
    if (!exactly(p, ["conversationId", "latE7", "lonE7", "accuracyM", "durationS", "note"]) || !c || fix === null || (d !== 900 && d !== 3600 && d !== 28800)) return null;
    if (note !== undefined && (typeof note !== "string" || note.length > 256)) return null;
    return { intent: (ctx, op) => ({ kind: "StartLiveLocation", ctx, operationId: op, conversationId: asConversationId(c), ...fix, durationS: d, ...(note === undefined ? {} : { note }) }) };
  } },
  "update-live-location": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const m = id(p["messageId"]); const fix = liveFix(p);
    if (!exactly(p, ["conversationId", "messageId", "latE7", "lonE7", "accuracyM"]) || !c || !m || fix === null) return null;
    return { intent: (ctx, op) => ({ kind: "UpdateLiveLocation", ctx, operationId: op, conversationId: asConversationId(c), messageId: asMessageId(m), ...fix }) };
  } },
  "stop-live-location": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const m = id(p["messageId"]); const note = p["note"];
    if (!exactly(p, ["conversationId", "messageId", "note"]) || !c || !m || typeof note !== "string" || note.trim() === "" || note.length > 256) return null;
    return { intent: (ctx, op) => ({ kind: "StopLiveLocation", ctx, operationId: op, conversationId: asConversationId(c), messageId: asMessageId(m), note }) };
  } },
  "send-status": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const t = p["text"]; const u = p["until"];
    if (!exactly(p, ["conversationId", "text", "until"]) || !c || typeof t !== "string" || t.trim() === "" || Array.from(t).length > 500 || typeof u !== "number" || !Number.isSafeInteger(u) || u <= 0) return null;
    return { intent: (ctx, op) => ({ kind: "SendStatus", ctx, operationId: op, conversationId: asConversationId(c), text: t, until: u }) };
  } },
  // One reaction of ours on a message: set or removed. The key is a Unicode token; Core validates it again (1 to 64 bytes, no control characters).
  "react-message": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const m = id(p["messageId"]); const k = p["reaction"]; const present = p["present"];
    if (!exactly(p, ["conversationId", "messageId", "reaction", "present"]) || !c || !m || typeof k !== "string" || !validReactionKey(k) || typeof present !== "boolean") return null;
    return { intent: (ctx, op) => ({ kind: "SetReaction", ctx, operationId: op, conversationId: asConversationId(c), messageId: asMessageId(m), reaction: k, present }) };
  } },
  // Edit and delete name one of our own messages. The scope of a delete is said on the screen before it is sent (everyone in the chat).
  "edit-message": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const m = id(p["messageId"]); const t = p["text"];
    if (!exactly(p, ["conversationId", "messageId", "text"]) || !c || !m || typeof t !== "string" || t.trim() === "" || t.length > MAX_TEXT) return null;
    return { intent: (ctx, op) => ({ kind: "EditMessage", ctx, operationId: op, conversationId: asConversationId(c), messageId: asMessageId(m), text: t }) };
  } },
  "delete-message": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const m = id(p["messageId"]);
    if (!exactly(p, ["conversationId", "messageId"]) || !c || !m) return null;
    return { intent: (ctx, op) => ({ kind: "DeleteMessage", ctx, operationId: op, conversationId: asConversationId(c), messageId: asMessageId(m) }) };
  } },
  // Local deletion (EVENT_MODEL "local state"): from this device only, nothing is sent. Core refuses what is still going out.
  "delete-for-me": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]); const m = p["messageIds"];
    if (!exactly(p, ["conversationId", "messageIds"]) || !c || !Array.isArray(m) || m.length < 1 || m.length > 100 || !m.every((x) => id(x) !== null)) return null;
    return { intent: (ctx, op) => ({ kind: "DeleteForMe", ctx, operationId: op, conversationId: asConversationId(c), messageIds: (m as readonly string[]).map(asMessageId) }) };
  } },
  "clear-chat": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]);
    if (!exactly(p, ["conversationId"]) || !c) return null;
    return { intent: (ctx, op) => ({ kind: "ClearChat", ctx, operationId: op, conversationId: asConversationId(c) }) };
  } },
  "delete-contact": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]);
    if (!exactly(p, ["conversationId"]) || !c) return null;
    return { intent: (ctx, op) => ({ kind: "DeleteContact", ctx, operationId: op, conversationId: asConversationId(c) }) };
  } },
  // Forward one shown message into another chat (MESSENGER_BASELINE_V1 "Forwarding and provenance"). Core sends a new message
  // of ours with the words and the files sealed again (ADR-0412); nothing naming the source chat, message or author goes with it.
  "forward-message": { destructive: false, parse: (p) => {
    const s = id(p["sourceConversationId"]); const m = id(p["messageId"]); const c = id(p["conversationId"]); const a = p["attachments"]; const marked = p["marked"];
    if (!exactly(p, ["sourceConversationId", "messageId", "conversationId", "attachments", "marked"]) || !s || !m || !c) return null;
    if (marked !== undefined && typeof marked !== "boolean") return null;
    if (a !== undefined && (!Array.isArray(a) || a.length < 1 || a.length > 32 || !a.every((b) => id(b) !== null))) return null;
    const blobs = a as readonly string[] | undefined;
    return { intent: (ctx, op) => ({ kind: "ForwardMessage", ctx, operationId: op, sourceConversationId: asConversationId(s), messageId: asMessageId(m), conversationId: asConversationId(c), ...(blobs === undefined ? {} : { attachments: blobs }), ...(marked === true ? { marked } : {}) }) };
  } },
  "retry-message": { destructive: false, parse: (p) => {
    const m = id(p["messageId"]);
    if (m === null) return null;
    return { intent: (ctx, op) => ({ kind: "RetryDelivery", ctx, operationId: op, messageId: asMessageId(m) }) };
  } },
  "switch-profile": { destructive: false, parse: (p) => {
    const t = id(p["profileId"]);
    if (t === null) return null;
    return { intent: (ctx, op) => ({ kind: "SwitchIdentityProfile", ctx, operationId: op, targetProfileId: asProfileId(t) }) };
  } },
  "accept-introduction": { destructive: false, parse: (p) => {
    const r = id(p["requestId"]);
    if (r === null) return null;
    return { intent: (ctx, op) => ({ kind: "AcceptIntroduction", ctx, operationId: op, requestId: r }) };
  } },
  "share-contact": { destructive: false, parse: (p) => {
    const person = id(p["personId"]); const scope = oneOf(p["scope"], ["name_only", "full"]); const to = id(p["conversationId"]);
    const introduce = p["introduce"];
    if (person === null || scope === null || to === null || (introduce !== undefined && typeof introduce !== "boolean")) return null;
    return { intent: (ctx, op) => ({ kind: "ShareContact", ctx, operationId: op, personId: asPersonId(person), scope, conversationId: asConversationId(to), ...(introduce === true ? { introduce } : {}) }) };
  } },
  // Turning sharing off only takes something back, and on is off by default: neither needs a Core confirmation (ADR-0401).
  "set-contact-sharing": { destructive: false, parse: (p) => {
    const enabled = p["enabled"];
    if (typeof enabled !== "boolean") return null;
    return { intent: (ctx, op) => ({ kind: "SetContactSharing", ctx, operationId: op, enabled }) };
  } },
  "connect-contact-card": { destructive: false, parse: (p) => {
    const conversation = id(p["conversationId"]); const message = id(p["messageId"]);
    if (conversation === null || message === null) return null;
    return { intent: (ctx, op) => ({ kind: "ConnectContactCard", ctx, operationId: op, conversationId: asConversationId(conversation), messageId: asMessageId(message) }) };
  } },
  "clear-adaptive-navigation": { destructive: false, parse: () => ({ intent: (ctx, op) => ({ kind: "ClearAdaptiveNavigation", ctx, operationId: op }) }) },
  "open-omnibar-result": { destructive: false, parse: (p) => {
    const r = id(p["resultId"]);
    if (r === null) return null;
    return { intent: (ctx, op) => ({ kind: "OpenOmnibarResult", ctx, operationId: op, resultId: r }) };
  } },
  "block-person": { destructive: true, parse: (p) => {
    const person = id(p["personId"]); const scope = oneOf(p["scope"], ["local", "provider"]);
    if (person === null || scope === null) return null;
    return { intent: (ctx, op, confirmation) => ({ kind: "BlockPerson", ctx, operationId: op, personId: asPersonId(person), scope, confirmation }) };
  } },
  // Unblock an established contact (ADR-0319): reversible by blocking again, so no Core confirmation.
  "unblock-person": { destructive: false, parse: (p) => {
    const person = id(p["personId"]);
    if (!exactly(p, ["personId"]) || person === null) return null;
    return { intent: (ctx, op) => ({ kind: "UnblockPerson", ctx, operationId: op, personId: asPersonId(person) }) };
  } },
  "suspend-device": { destructive: true, parse: (p) => {
    const d = id(p["deviceId"]);
    if (!exactly(p, ["deviceId"]) || d === null) return null;
    return { intent: (ctx, op, confirmation) => ({ kind: "SuspendDevice", ctx, operationId: op, deviceId: asDeviceId(d), confirmation }) };
  } },
  "offer-device-link": { destructive: false, parse: (p) => (exactly(p, []) ? { intent: (ctx, op) => ({ kind: "OfferDeviceLink", ctx, operationId: op }) } : null) },
  "request-device-link": { destructive: false, parse: (p) => {
    const link = p["link"];
    // The hash of an admission secret this device made for itself (ADR-0377); public, and never the secret.
    const hash = p["admissionHash"];
    if (!exactly(p, hash === undefined ? ["link"] : ["link", "admissionHash"]) || typeof link !== "string" || !parseDeviceLink(link).ok) return null;
    if (hash !== undefined && (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash))) return null;
    return { intent: (ctx, op) => ({ kind: "RequestDeviceLink", ctx, operationId: op, link: link.trim(), ...(hash === undefined ? {} : { admissionHash: hash }) }) };
  } },
  // The person's own AI agent (ADR-0421). Core refuses a device that may not connect one and an end past 366 days.
  "connect-agent": { destructive: false, parse: (p) => {
    const name = p["name"];
    const expiresAt = p["expiresAt"];
    if (!exactly(p, ["name", "expiresAt"]) || typeof name !== "string" || name.trim() === "" || typeof expiresAt !== "number" || !Number.isSafeInteger(expiresAt) || expiresAt <= 0) return null;
    return { intent: (ctx, op) => ({ kind: "ConnectAgent", ctx, operationId: op, name: name.trim(), expiresAt }) };
  } },
  "set-agent-chat": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]);
    const access = p["access"];
    if (!exactly(p, access === undefined ? ["conversationId"] : ["conversationId", "access"]) || c === null) return null;
    if (access !== undefined && access !== "read" && access !== "draft" && access !== "ask" && access !== "send") return null;
    return { intent: (ctx, op) => ({ kind: "SetAgentChat", ctx, operationId: op, conversationId: asConversationId(c), ...(access === undefined ? {} : { access }) }) };
  } },
  "set-agent-mark": { destructive: false, parse: (p) => {
    const on = p["on"];
    if (!exactly(p, ["on"]) || typeof on !== "boolean") return null;
    return { intent: (ctx, op) => ({ kind: "SetAgentMark", ctx, operationId: op, on }) };
  } },
  "set-agent-all": { destructive: false, parse: (p) => {
    const on = p["on"];
    if (!exactly(p, ["on"]) || typeof on !== "boolean") return null;
    return { intent: (ctx, op) => ({ kind: "SetAgentAll", ctx, operationId: op, on }) };
  } },
  "send-agent-message": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]);
    const text = p["text"];
    if (!exactly(p, ["conversationId", "text"]) || c === null || typeof text !== "string" || text.trim() === "") return null;
    return { intent: (ctx, op) => ({ kind: "SendAgentMessage", ctx, operationId: op, conversationId: asConversationId(c), text }) };
  } },
  "remove-agent": { destructive: false, parse: (p) => {
    const d = p["deviceId"] === undefined ? undefined : id(p["deviceId"]);
    if (!exactly(p, d === undefined ? [] : ["deviceId"]) || d === null) return null;
    return { intent: (ctx, op) => ({ kind: "RemoveAgent", ctx, operationId: op, ...(d === undefined ? {} : { deviceId: asDeviceId(d) }) }) };
  } },
  "offer-controller-change": { destructive: false, parse: (p) => {
    const deviceId = id(p["deviceId"]);
    const remove = p["remove"];
    if (!exactly(p, ["deviceId", "remove"]) || deviceId === null || typeof remove !== "boolean") return null;
    return { intent: (ctx, op) => ({ kind: "OfferControllerChange", ctx, operationId: op, deviceId: asDeviceId(deviceId), remove }) };
  } },
  "join-controller-change": { destructive: false, parse: (p) => {
    const link = p["link"];
    if (!exactly(p, ["link"]) || typeof link !== "string" || !/^om:controller-change\/[01]\/[0-9a-f]{32}\/[A-Za-z0-9_-]{1,200}$/.test(link.trim())) return null;
    return { intent: (ctx, op) => ({ kind: "JoinControllerChange", ctx, operationId: op, link: link.trim() }) };
  } },
  "confirm-controller-change": { destructive: true, parse: (p) => {
    const requestId = id(p["requestId"]);
    if (!exactly(p, ["requestId"]) || requestId === null) return null;
    return { intent: (ctx, op, confirmation) => ({ kind: "ConfirmControllerChange", ctx, operationId: op, requestId, confirmation }) };
  } },
  "cancel-controller-change": { destructive: false, parse: (p) => {
    const requestId = id(p["requestId"]);
    if (!exactly(p, ["requestId"]) || requestId === null) return null;
    return { intent: (ctx, op) => ({ kind: "CancelControllerChange", ctx, operationId: op, requestId }) };
  } },
  "approve-device-link": { destructive: true, parse: (p) => {
    const r = id(p["requestId"]);
    if (!exactly(p, ["requestId"]) || r === null) return null;
    return { intent: (ctx, op, confirmation) => ({ kind: "ApproveDeviceLink", ctx, operationId: op, requestId: r, confirmation }) };
  } },
  "reject-device-link": { destructive: false, parse: (p) => {
    const r = id(p["requestId"]);
    if (!exactly(p, ["requestId"]) || r === null) return null;
    return { intent: (ctx, op) => ({ kind: "RejectDeviceLink", ctx, operationId: op, requestId: r }) };
  } },
  // Tell a device about the devices added to the account now (ADR-0193). Local to this device; it names the device and nothing else.
  "retry-device-notice": { destructive: false, parse: (p) => {
    const d = id(p["deviceId"]);
    if (!exactly(p, ["deviceId"]) || d === null) return null;
    return { intent: (ctx, op) => ({ kind: "RetryDeviceNotice", ctx, operationId: op, deviceId: asDeviceId(d) }) };
  } },
  "set-strict-device-notice": { destructive: false, parse: (p) => {
    const e = p["enabled"];
    if (!exactly(p, ["enabled"]) || typeof e !== "boolean") return null;
    return { intent: (ctx, op) => ({ kind: "SetStrictDeviceNotice", ctx, operationId: op, enabled: e }) };
  } },
  "set-contact-allow-calls": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]);
    const allowed = p["allowed"];
    if (!exactly(p, ["conversationId", "allowed"]) || c === null || typeof allowed !== "boolean") return null;
    return { intent: (ctx, op) => ({ kind: "SetContactAllowCalls", ctx, operationId: op, conversationId: asConversationId(c), allowed }) };
  } },
  "set-disappearing-timer": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]);
    const seconds = p["seconds"];
    if (!exactly(p, ["conversationId", "seconds"]) || c === null || typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds < 0) return null;
    return { intent: (ctx, op) => ({ kind: "SetDisappearingTimer", ctx, operationId: op, conversationId: asConversationId(c), seconds }) };
  } },
  "set-read-receipts": { destructive: false, parse: (p) => {
    const on = p["on"];
    if (!exactly(p, ["on"]) || typeof on !== "boolean") return null;
    return { intent: (ctx, op) => ({ kind: "SetReadReceipts", ctx, operationId: op, on }) };
  } },
  // One of the account's two choices about forwarding, carried to its other devices (ADR-0442).
  "set-forwarding": { destructive: false, parse: (p) => {
    const name = p["name"]; const on = p["on"];
    if (!exactly(p, ["name", "on"]) || (name !== "showSender" && name !== "allowMyName") || typeof on !== "boolean") return null;
    return { intent: (ctx, op) => ({ kind: "SetSynced", ctx, operationId: op, changes: [{ key: { kind: "forwarding", name }, value: on ? "on" : "off" }] }) };
  } },
  "set-presence": { destructive: false, parse: (p) => {
    const on = p["on"];
    if (!exactly(p, ["on"]) || typeof on !== "boolean") return null;
    return { intent: (ctx, op) => ({ kind: "SetPresence", ctx, operationId: op, on }) };
  } },
  "mark-conversation-seen": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]);
    if (!exactly(p, ["conversationId"]) || c === null) return null;
    return { intent: (ctx, op) => ({ kind: "MarkConversationSeen", ctx, operationId: op, conversationId: asConversationId(c) }) };
  } },
  "set-contact-nickname": { destructive: false, parse: (p) => {
    const c = id(p["conversationId"]);
    const n = p["nickname"];
    if (!exactly(p, ["conversationId", "nickname"]) || c === null || typeof n !== "string") return null;
    return { intent: (ctx, op) => ({ kind: "SetContactNickname", ctx, operationId: op, conversationId: asConversationId(c), ...(n.trim() === "" ? {} : { nickname: n }) }) };
  } },
  // ADR-0357: both set the photo (hex of a small WebP or JPEG made on the device), neither removes it.
  "set-profile-photo": { destructive: false, parse: (p) => {
    const t = p["mediaType"];
    const d = p["data"];
    if (t === undefined && d === undefined && exactly(p, [])) return { intent: (ctx, op) => ({ kind: "SetProfilePhoto", ctx, operationId: op }) };
    if (!exactly(p, ["mediaType", "data"]) || typeof t !== "string" || typeof d !== "string" || !/^image\/(webp|jpeg|png)$/.test(t) || !/^(?:[0-9a-f]{2})+$/.test(d)) return null;
    return { intent: (ctx, op) => ({ kind: "SetProfilePhoto", ctx, operationId: op, mediaType: t, data: d }) };
  } },
  "finalize-device-revocation": { destructive: true, parse: (p) => {
    const d = id(p["deviceId"]);
    if (!exactly(p, ["deviceId"]) || d === null) return null;
    return { intent: (ctx, op, confirmation) => ({ kind: "RevokeDevice", ctx, operationId: op, deviceId: asDeviceId(d), confirmation }) };
  } },
  "view-devices": { destructive: false, parse: (p, ctx) => (exactly(p, []) ? { presentation: { op: "open-settings", section: "devices" }, query: { kind: "GetDevices", ctx } } : null) },
  "view-recovery": { destructive: false, parse: (p, ctx) => (exactly(p, []) ? { presentation: { op: "open-settings", section: "recovery" }, query: { kind: "GetRecoveryStatus", ctx } } : null) },
  "start-recovery": { destructive: true, parse: (p) => {
    const scope = oneOf(p["scope"], scopes); const custodian = oneOf(p["custodian"], custodians);
    if (!exactly(p, ["scope", "custodian"]) || scope === null || custodian === null) return null;
    return { intent: (ctx, op, confirmation) => ({ kind: "StartRecovery", ctx, operationId: op, scope, custodian, confirmation }) };
  } },
  "veto-recovery": { destructive: true, parse: (p) => {
    const r = id(p["requestId"]);
    if (!exactly(p, ["requestId"]) || r === null) return null;
    return { intent: (ctx, op, confirmation) => ({ kind: "VetoRecovery", ctx, operationId: op, requestId: r, confirmation }) };
  } },
  // A contact's recovery of their own account (ADR-0190 section 4). Local to this device: it names the conversation and the request,
  // nothing else, and a suggestion (Omnibar, learned rank) can never carry or obtain the confirmation.
  "confirm-peer-recovery": { destructive: true, parse: (p) => {
    const c = id(p["conversationId"]); const r = id(p["requestId"]);
    if (!exactly(p, ["conversationId", "requestId"]) || c === null || r === null) return null;
    return { intent: (ctx, op, confirmation) => ({ kind: "ConfirmPeerRecovery", ctx, operationId: op, conversationId: asConversationId(c), requestId: r, confirmation }) };
  } },
  "decline-peer-recovery": { destructive: true, parse: (p) => {
    const c = id(p["conversationId"]); const r = id(p["requestId"]);
    if (!exactly(p, ["conversationId", "requestId"]) || c === null || r === null) return null;
    return { intent: (ctx, op, confirmation) => ({ kind: "DeclinePeerRecovery", ctx, operationId: op, conversationId: asConversationId(c), requestId: r, confirmation }) };
  } },
  // The person's own level (ADR-0190 section 4, D80). Tightening and loosening are both this destructive intent with a Core-issued nonce (D130); a suggestion can never obtain one.
  "change-privacy-policy": { destructive: true, parse: (p) => {
    const policy = oneOf(p["policy"], policies);
    if (policy === null || !exactly(p, ["policy"])) return null;
    return { intent: (ctx, op, confirmation) => ({ kind: "ChangePrivacyPolicy", ctx, operationId: op, policy, confirmation }) };
  } },
  "set-theme": { destructive: false, parse: (p) => {
    const t = id(p["themeId"]);
    if (t === null) return null;
    return { presentation: { op: "set-theme", themeId: t } };
  } },
  "create-profile": { destructive: false, parse: (p) => {
    const label = p["label"];
    if (typeof label !== "string" || label.trim() === "" || label.length > 64) return null;
    return { intent: (ctx, op) => ({ kind: "CreateIdentityProfile", ctx, operationId: op, label }) };
  } },
  // Getting an account back after losing every device (ADR-0200, ADR-0202, ADR-0203). The key sheet is the person's own secret: it
  // is passed to Core and never logged or echoed. Nothing here can approve, skip a wait or choose a pin.
  "begin-recovery": { destructive: false, parse: (p) => {
    const key = p["recoveryKey"]; const place = p["place"]; const second = p["relationshipCode"];
    if (!exactly(p, ["recoveryKey", "place", "relationshipCode"]) || typeof key !== "string" || key.trim() === "" || key.length > 4096) return null;
    if (place !== undefined && (typeof place !== "string" || place.trim() === "" || place.length > 256)) return null;
    if (second !== undefined && (typeof second !== "string" || second.trim() === "" || second.length > 4096)) return null;
    return { intent: (ctx, op) => ({ kind: "BeginRecovery", ctx, operationId: op, recoveryKey: key, ...(place === undefined ? {} : { place: place.trim() }), ...(second === undefined ? {} : { relationshipCode: second }) }) };
  } },
  "add-relationship-code": { destructive: false, parse: (p) => {
    const code = p["code"];
    if (!exactly(p, ["code"]) || typeof code !== "string" || code.trim() === "" || code.length > 4096) return null;
    return { intent: (ctx, op) => ({ kind: "AddRelationshipCode", ctx, operationId: op, code }) };
  } },
  "request-recovery": { destructive: false, parse: (p) => (exactly(p, []) ? { intent: (ctx, op) => ({ kind: "RequestRecovery", ctx, operationId: op }) } : null) },
  "cancel-recovery": { destructive: false, parse: (p) => (exactly(p, []) ? { intent: (ctx, op) => ({ kind: "CancelRecovery", ctx, operationId: op }) } : null) },
  "forget-recovery-attempt": { destructive: true, parse: (p) => {
    const target = id(p["recoveryOperationId"]);
    if (!exactly(p, ["recoveryOperationId"]) || target === null) return null;
    return { intent: (ctx, op, confirmation) => ({ kind: "ForgetRecoveryAttempt", ctx, operationId: op, recoveryOperationId: asOperationId(target), confirmation }) };
  } },
  "check-recovery-again": { destructive: false, parse: (p) => (exactly(p, []) ? { intent: (ctx, op) => ({ kind: "CheckRecoveryAgain", ctx, operationId: op }) } : null) },
  "resend-recovery-request": { destructive: false, parse: (p) => (exactly(p, []) ? { intent: (ctx, op) => ({ kind: "ResendRecoveryRequest", ctx, operationId: op }) } : null) },
  "replace-recovery-key": { destructive: false, parse: (p) => (exactly(p, []) ? { intent: (ctx, op) => ({ kind: "ReplaceRecoveryKey", ctx, operationId: op }) } : null) },
  "retry-recovery-record": { destructive: false, parse: (p) => (exactly(p, []) ? { intent: (ctx, op) => ({ kind: "RetryRecoveryRecord", ctx, operationId: op }) } : null) },
  "offer-recovery-approval": { destructive: false, parse: (p) => (exactly(p, []) ? { intent: (ctx, op) => ({ kind: "OfferRecoveryApproval", ctx, operationId: op }) } : null) },
  "join-recovery-approval": { destructive: false, parse: (p) => {
    const link = p["link"];
    if (!exactly(p, ["link"]) || typeof link !== "string" || !RECOVERY_APPROVAL_LINK.test(link.trim())) return null;
    return { intent: (ctx, op) => ({ kind: "JoinRecoveryApproval", ctx, operationId: op, link: link.trim() }) };
  } },
  // "Yes, that was me" on a recovery request this controller was shown (the exact request, after comparing the code).
  "confirm-recovery": { destructive: true, parse: (p) => {
    const r = id(p["requestId"]);
    if (!exactly(p, ["requestId"]) || r === null) return null;
    return { intent: (ctx, op, confirmation) => ({ kind: "ConfirmRecovery", ctx, operationId: op, requestId: r, confirmation }) };
  } },
  "confirm-recovery-key-stored": { destructive: false, parse: (p) => {
    const k = id(p["keyOperationId"]);
    if (k === null) return null;
    return { intent: (ctx, op) => ({ kind: "ConfirmRecoveryKeyStored", ctx, operationId: op, keyOperationId: asOperationId(k) }) };
  } },
  "confirm-relationship-code-stored": { destructive: false, parse: (p) => {
    const k = id(p["keyOperationId"]);
    if (k === null) return null;
    return { intent: (ctx, op) => ({ kind: "ConfirmRelationshipCodeStored", ctx, operationId: op, keyOperationId: asOperationId(k) }) };
  } },
  "reconnect-contact": {
    destructive: false,
    parse: (p) => {
      const accountId = p.accountId;
      if (!exactly(p, ["accountId"]) || typeof accountId !== "string" || !/^[0-9a-f]{64}$/.test(accountId)) return null;
      return { intent: (ctx, op) => ({ kind: "ReconnectContact", ctx, operationId: op, accountId }) };
    },
  },
  // "Delete this identity" (ADR-0294): can't be undone, so it needs the registry's confirmation for this exact account.
  "close-identity": {
    destructive: true,
    parse: (p) => {
      const accountId = p.accountId;
      if (!exactly(p, ["accountId"]) || typeof accountId !== "string" || !/^[0-9a-f]{64}$/.test(accountId)) return null;
      return { intent: (ctx, op, confirmation) => ({ kind: "CloseIdentity", ctx, operationId: op, accountId, confirmation }) };
    },
  },
  "create-invite": { destructive: false, parse: () => ({ intent: (ctx, op) => ({ kind: "CreateInvite", ctx, operationId: op }) }) },
  "set-invite-auto-accept": { destructive: false, parse: (p) => {
    const invite = id(p["inviteOperationId"]);
    const enabled = p["enabled"];
    if (invite === null || typeof enabled !== "boolean") return null;
    return { intent: (ctx, op) => ({ kind: "SetInviteAutoAccept", ctx, operationId: op, inviteOperationId: asOperationId(invite), enabled }) };
  } },
  "accept-invitation": { destructive: false, parse: (p) => {
    const link = p["link"];
    const parsed = typeof link === "string" ? parseInviteLink(link) : null;
    if (parsed === null || !parsed.ok) return null;
    // Core is given its own canonical form whichever form the person pasted, scanned or opened.
    return { intent: (ctx, op) => ({ kind: "AcceptInvitation", ctx, operationId: op, link: canonicalInviteLink(parsed.token) }) };
  } },
  // Discovery by address (ADR-0290). Core checks the address rules; these only bound the shape so a stray value never reaches it.
  "publish-address": { destructive: false, parse: (p) => {
    if (!exactly(p, ["name", "domain"])) return null;
    const name = addressPart(p["name"], 96);
    const domain = p["domain"] === undefined ? undefined : addressPart(p["domain"], 253);
    if (name === null || domain === null) return null;
    return { intent: (ctx, op) => ({ kind: "PublishAddress", ctx, operationId: op, name, ...(domain !== undefined ? { domain } : {}) }) };
  } },
  "find-address": { destructive: false, parse: (p) => {
    if (!exactly(p, ["address"])) return null;
    const address = addressPart(p["address"], 350);
    if (address === null) return null;
    return { intent: (ctx, op) => ({ kind: "FindAddress", ctx, operationId: op, address }) };
  } },
  "request-contact-by-address": { destructive: false, parse: (p) => {
    if (!exactly(p, ["lookupOperationId"])) return null;
    const lookup = id(p["lookupOperationId"]);
    if (lookup === null) return null;
    return { intent: (ctx, op) => ({ kind: "RequestContactByAddress", ctx, operationId: op, lookupOperationId: asOperationId(lookup) }) };
  } },
  // Taking an address down revokes the reusable invite behind it; publishing the same name later gives it a new key.
  "unpublish-address": { destructive: false, parse: (p) => {
    if (!exactly(p, ["operationId"])) return null;
    const op0 = id(p["operationId"]);
    if (op0 === null) return null;
    return { intent: (ctx, op) => ({ kind: "RevokeInvite", ctx, operationId: op, inviteId: op0 }) };
  } },
  "attach-media": { destructive: false, parse: () => ({ platform: { capability: "Files", purpose: "attach-media" } }) },
  "copy-text": { destructive: false, parse: (p) => {
    const sensitive = p["sensitive"];
    return typeof sensitive === "boolean" ? { platform: { capability: "Clipboard", purpose: "write", sensitive } } : null;
  } },
};

const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null && !Array.isArray(v);
const defaultOpId = (): OperationId => asOperationId(globalThis.crypto.randomUUID());

export function createActionRegistry(options: RegistryOptions = {}): ActionRegistry {
  const newOperationId = options.newOperationId ?? defaultOpId;
  const issued = new WeakMap<ConfirmationToken, string>(); // token -> binding; deleted on use

  const bindingOf = (actionId: string, params: Rec, ctx: ProfileExecutionContext): string =>
    JSON.stringify([actionId, params, ctx.profileId, ctx.generation]);

  function prepare(req: Omit<ActionRequest, "confirmation">): { spec: Spec; built: Built; params: Rec } | RejectCode {
    if (!isProfileExecutionContext(req.ctx)) return "invalid_context";
    if (!Object.hasOwn(SPECS, req.actionId)) return "unknown_action";
    const spec = SPECS[req.actionId];
    if (!spec || !isRec(req.params)) return "invalid_params";
    const built = spec.parse(req.params, req.ctx);
    return built ? { spec, built, params: req.params } : "invalid_params";
  }

  return {
    actionIds: Object.keys(SPECS),

    resolve(req) {
      const p = prepare(req);
      if (typeof p === "string") return { status: "rejected", code: p };
      const { spec, built } = p;
      if ("presentation" in built) return built.query ? { status: "presentation", op: built.presentation, query: built.query } : { status: "presentation", op: built.presentation };
      if ("platform" in built) return { status: "platform", request: built.platform };
      if ("group" in built) return req.origin === "direct" ? { status: "group", intent: built.group } : { status: "rejected", code: "suggestion_cannot_confirm" };
      if ("expressive" in built || req.actionId === "send-sticker" || req.actionId === "set-custom-reaction") {
        if (req.origin !== "direct") return { status: "rejected", code: "suggestion_cannot_confirm" };
        if (req.confirmation !== undefined) return { status: "rejected", code: "invalid_confirmation" };
        if ("expressive" in built) return { status: "expressive", intent: built.expressive };
      }
      let token: ConfirmationToken | undefined;
      if (spec.destructive) {
        if (req.origin === "suggestion") return req.confirmation ? { status: "rejected", code: "suggestion_cannot_confirm" } : { status: "needs_confirmation", actionId: req.actionId };
        if (!req.confirmation) return { status: "needs_confirmation", actionId: req.actionId };
        if (issued.get(req.confirmation) !== bindingOf(req.actionId, p.params, req.ctx)) return { status: "rejected", code: "invalid_confirmation" };
        issued.delete(req.confirmation);
        token = req.confirmation;
      } else if (req.confirmation) {
        return { status: "rejected", code: "invalid_confirmation" };
      }
      return { status: "intent", intent: built.intent(req.ctx, newOperationId(), token ?? (Object.freeze({ nonce: "" }) as ConfirmationToken)) };
    },

    prepareConfirmation(req) {
      if (req.origin !== "direct") return { status: "rejected", code: "suggestion_cannot_confirm" };
      const p = prepare(req);
      if (typeof p === "string") return { status: "rejected", code: p };
      if (!p.spec.destructive || !("intent" in p.built)) return { status: "rejected", code: "invalid_params" };
      // Build the destructive intent with a placeholder token only to learn its kind and target.
      const probe = p.built.intent(req.ctx, asOperationId("probe"), Object.freeze({ nonce: "" }) as ConfirmationToken);
      if (!("confirmation" in probe)) return { status: "rejected", code: "invalid_params" };
      return { status: "intent", intent: { kind: "IssueConfirmation", ctx: req.ctx, operationId: newOperationId(), intentKind: probe.kind, target: confirmationTarget(probe) } };
    },

    issueConfirmation(req) {
      if (req.origin !== "direct") return { status: "rejected", code: "suggestion_cannot_confirm" };
      const p = prepare(req);
      if (typeof p === "string") return { status: "rejected", code: p };
      if (!p.spec.destructive || req.nonce === "") return { status: "rejected", code: "invalid_params" };
      const token = Object.freeze({ nonce: req.nonce }) as ConfirmationToken;
      issued.set(token, bindingOf(req.actionId, p.params, req.ctx));
      return { status: "issued", token };
    },
  };
}
