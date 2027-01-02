// DEV/TEST ONLY in-memory CoreClient. No real crypto, no persistence beyond the process. See README.md.
import {
  asMessageId, confirmationTarget, parseInviteLink, asProfileGeneration, captureProfileContext, isProfileExecutionContext, isTerminalOutcome,
} from "@om/platform-api";
import type {
  EvidenceFile,
  EvidenceItem,
  EvidenceView,
  GetEvidencePackage,
  AttachmentApi, AttachmentLimits, AttachmentState, AttachmentView, DirectOfferView, LocationCardView, PresentationView,
  ConversationId, ConversationSummary, ConversationTimelineItem, ConversationView, CoreClient, CoreIntent, CoreQuery,
  DeliveryState, ExpressiveApi, ExpressiveSource, OpenedExpressive, HomeSummary, IntroductionLoad, IntroductionRequest, InviteView, MessageId, OperationHandle, OperationId, OutcomeClass, PendingOperationView,
  PeerRecoveryView, PersonId, PrivacyPolicyLevel, ProfileExecutionContext, ProfileId, QueryResult, RejectReason, ReplyView, TerminalOutcome, Unsubscribe, UserActionCode,
} from "@om/platform-api";
import { createDeviceSim, type SeedDevices } from "./devices";
import { createExpressiveSim, sourceKey, validReactionKey, type SeedExpressivePack } from "./expressive";
import { createGroupSim, type GroupSim } from "./groups";

export type { SeedExpressivePack } from "./expressive";
export type { GroupSim } from "./groups";

export type { SeedDevice, SeedDevices, SeedIncomingRecovery, SeedRecovery } from "./devices";

export const HARNESS_MARKER = "OM-DEV-HARNESS-NOT-FOR-PRODUCTION";

export class HarnessError extends Error {}
/** Thrown when a captured context reaches state owned by another profile, or is stale/forged. Fail closed. */
export class ProfileAccessError extends HarnessError {}
export class OperationIdConflictError extends HarnessError {}

export interface HarnessEnv { readonly PROD?: boolean }

export function assertNotProduction(env: HarnessEnv | undefined): void {
  if (env?.PROD === true) throw new HarnessError(`${HARNESS_MARKER}: refusing to run in a production build`);
}

const viteEnv = (): HarnessEnv | undefined => (import.meta as unknown as { readonly env?: HarnessEnv }).env;

export interface SeedConversation {
  readonly id: ConversationId;
  readonly personId: PersonId;
  readonly displayName: string;
  readonly messages?: readonly SeedMessage[];
  /**
   * A recovery of this person's account this device is tracking (ADR-0190). Defaults: three days left, "This isn't them"
   * offered while it runs, no confirmation needed, a completion notice wanted. A running recovery with `needsConfirm`
   * stands for a Hardened or Maximum local level (the harness has no level of its own to set).
   */
  readonly peerRecovery?: Partial<Omit<PeerRecoveryView, "state">> & { readonly state: PeerRecoveryView["state"] };
}
/** A seeded attachment: `bytes` stay in the harness's blob map so `attachments.open` can return them; the view shows `state: "remote"` for incoming and `stored_for_later` for outgoing. */
export interface SeedAttachment { readonly filename?: string; readonly mediaType: string; readonly bytes: Uint8Array; readonly durationMs?: number }
export interface SeedMessage {
  readonly expressive?: readonly { readonly source: ExpressiveSource; readonly opened: OpenedExpressive }[];
  readonly text: string;
  readonly direction: "incoming" | "outgoing";
  readonly attachments?: readonly SeedAttachment[];
  /** Index into `attachments` of the voice note. */
  readonly voiceNote?: number;
  /** An unopened view-once message of this kind (ADR-0400). */
  readonly viewOnce?: "photo" | "video" | "voice";
  readonly locationCard?: Omit<LocationCardView, "geo">;
  /** Reaction keys the other person has set on this message. */
  readonly reactions?: readonly string[];
  /** Index of an earlier message of the same conversation this one replies to. */
  readonly replyTo?: number;
  /** The disappearing timer the message implies, in seconds (ADR-0318 rule 3). */
  readonly timerS?: number;
}
export interface SeedProfile {
  readonly expressivePacks?: readonly SeedExpressivePack[];
  readonly profileId: ProfileId;
  readonly label: string;
  readonly conversations?: readonly SeedConversation[];
  readonly introductions?: readonly (Omit<IntroductionRequest, "verification"> & { readonly personId: PersonId; readonly verification?: IntroductionRequest["verification"] })[];
  /** Seed the "stranger requests are being dropped" flag (default: not throttled). */
  readonly introductionLoad?: IntroductionLoad;
  readonly home?: HomeSummary;
  /** Chats read on another of the account's devices (ADR-0409): conversation id to message time. */
  readonly seenElsewhere?: Readonly<Record<string, number>>;
  /** Devices, link and recovery state (default: one current control device, recovery on with a recovery key). */
  readonly account?: SeedDevices;
}

export interface Harness extends CoreClient {
  readonly marker: typeof HARNESS_MARKER;
  /** Always present here: a pretend delivery service that holds plaintext in memory (limits come from `HarnessOptions.attachmentLimits`). */
  readonly attachments: AttachmentApi;
  /** Always present here: simulated ordinary groups for UI tests (no engine, no wire; the other people are played by `simulate*`). */
  readonly groups: GroupSim;
  readonly expressive: ExpressiveApi;
  /** Registers a profile (generation fixed at seed) and returns its captured context. */
  seedProfile(seed: SeedProfile): ProfileExecutionContext;
  /** Fresh context for a seeded profile at its current generation (what a restarted UI would capture). */
  contextFor(profileId: ProfileId): ProfileExecutionContext;
  /** Arms a fault: when this operation is sent, the ack times out and it ends PendingReconciliation. Arm before dispatch. */
  injectNetworkTimeoutAfterSend(operationId: OperationId): void;
  /** Drops all in-memory observers/subscribers; the durable operation log is kept. */
  simulateRestart(): void;
  resolveReconciliation(operationId: OperationId, outcome: TerminalOutcome): void;
  /** Arms a fault for a device/recovery intent: Core answers NeedsUserAction and changes nothing. Arm before dispatch. */
  injectUserActionRequired(operationId: OperationId, action: UserActionCode): void;
  /** Finishes an operation that is PendingAuthorization (other devices approved, or the recovery delay ran out). */
  resolveAuthorization(operationId: OperationId, outcome: TerminalOutcome): void;
  /** A new device outside this harness shows a link offer; returns the link and the code its screen would show. */
  /** An existing device outside every seeded profile offers a link (to test the new device's screens). */
  simulateExistingDeviceOffer(): { readonly link: string; readonly verificationCode: string };
  /** That device approves or rejects a request a seeded new device made. `false`: there was none. */
  simulateExistingDeviceDecision(link: string, decision: "approve" | "reject"): boolean;
  /** A new device outside every seeded profile opens a seeded existing device's offer (to test the existing device's screens). */
  simulateNewDeviceRequest(link: string, label: string, sharesBeacon?: boolean): boolean;
}

export interface HarnessOptions {
  readonly expressiveMedia?: boolean;
  readonly clock?: () => number;
  readonly env?: HarnessEnv | undefined;
  /** What the pretend delivery service accepts for files (default 4 MiB per file; `null`: it holds no files). */
  readonly attachmentLimits?: AttachmentLimits | null;
}

/** The largest file Core seals in one piece (16 MiB). */
const HARD_MAX_PLAINTEXT = 16 * 1024 * 1024 - 16;
/** Offers Core still serves, so the person can take them back (a claim is still live: ADR-0194). */
const LIVE_OFFER: readonly AttachmentState[] = ["waiting_for_recipient", "transferring", "peer_says_received"];
const DIRECT_STATES: readonly AttachmentState[] = ["waiting_for_recipient", "transferring", "peer_says_received", "delivered_locally", "not_confirmed", "not_offered"];

interface MutableMessage {
  expressive?: Map<string, OpenedExpressive>;
  messageId: MessageId;
  operationId: OperationId | null;
  direction: "incoming" | "outgoing";
  text: string;
  sentAt: number;
  delivery: DeliveryState;
  attachments?: AttachmentView[];
  presentation?: PresentationView;
  viewOnce?: { media: "photo" | "video" | "voice"; opened: boolean };
  replyTo?: MessageId;
  mentions?: readonly { start: number; end: number; accountId: string }[];
  /** Reaction keys set by us and by the other person; a person has each key once. */
  edited?: boolean;
  /** The disappearing timer the message implies (ADR-0318 rule 3); unset when it carries none. */
  timerS?: number;
  mine?: Set<string>;
  theirs?: Set<string>;
}
/** Core's offered disappearing timers (ADR-0318). */
const DISAPPEAR_TIMERS_S: readonly number[] = [300, 3_600, 28_800, 86_400, 604_800, 2_419_200];

interface ConversationState { id: ConversationId; personId: PersonId; displayName: string; nickname?: string; allowCalls?: boolean; disappearAfterS?: number; messages: MutableMessage[]; peerRecovery?: PeerRecoveryView; shareableContact?: boolean }
const peerLive = (c: ConversationState): boolean => c.peerRecovery?.state === "waiting" || c.peerRecovery?.state === "ready";
interface ProfileState {
  label: string;
  generation: ReturnType<typeof asProfileGeneration>;
  conversations: Map<ConversationId, ConversationState>;
  persons: Map<PersonId, { id: PersonId; displayName: string; blocked: boolean }>;
  introductions: Map<string, IntroductionRequest & { personId: PersonId }>;
  introductionLoad: IntroductionLoad;
  /** Core-issued confirmation nonces (UI-11): single use, bound to intent kind and target, expiring. */
  confirmations: Map<OperationId, { readonly nonce: string; readonly kind: string; readonly target: string; readonly expiresAt: number; readonly fromRank?: number }>;
  identityCreated: boolean;
  /** Display-once fake recovery keys by creating operation; entries are deleted when confirmed. */
  recoveryKeys: Map<OperationId, readonly string[]>;
  invites: Map<OperationId, InviteView>;
  acceptedInvites: Set<string>;
  home: HomeSummary;
  /** The person's own privacy level (Recommended until set). The harness has no recovery timer, so it only keeps it. */
  privacyLevel: PrivacyPolicyLevel;
  readReceipts?: boolean;
  /** The account's choices about forwarding (ADR-0442). */
  forwarding?: Partial<Record<"showSender" | "allowMyName", "on" | "off">>;
  seenElsewhere?: Readonly<Record<string, number>>;
  presence?: boolean;
  /** The person's own profile photo as a data URL (ADR-0357); the simulator has no contact to send it to. */
  myPhoto?: string;
  shareContact?: boolean;
}
interface OpRecord {
  operationId: OperationId; profileId: ProfileId; intent: CoreIntent; outcome: OutcomeClass; messageId: MessageId | null;
  onReconcile?: (o: TerminalOutcome) => void;
  onAuthorize?: (o: TerminalOutcome) => void;
}

const DEFAULT_HOME: HomeSummary = {
  tier: "T1", observers: ["host_sees_metadata", "host_sees_ciphertext"], migrationAvailable: true, clientOriginChoice: ["default_origin", "independent_origin_available"],
};
const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** Same lifetime and capacity as Core (`CONFIRMATION_TTL_MS`, `MAX_CONFIRMATIONS`). */
const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
const MAX_CONFIRMATIONS = 16;
/** The most texts kept for one contact's recovery (Core's bound, D131). */
const HELD_LIMIT = 64;
const PRIVACY_LEVELS: readonly PrivacyPolicyLevel[] = ["recommended", "hardened", "maximum", "custom"];
/** Core's rank: how much a level asks of the person (Custom ranks with Hardened). A move to a lower rank is a loosening. */
const privacyRank = (l: PrivacyPolicyLevel): number => (l === "recommended" ? 0 : l === "maximum" ? 2 : 1);
const DESTRUCTIVE_KINDS: ReadonlySet<string> = new Set(["BlockPerson", "SuspendDevice", "ChangePrivacyPolicy", "ApproveDeviceLink", "RevokeDevice", "StartRecovery", "VetoRecovery", "ConfirmRecovery", "DeclinePeerRecovery", "ConfirmPeerRecovery"]);
const B32 = "ABCDEFGHIJKLMNPQRSTUVWXYZ23456789";
const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-";
const randomChars = (alphabet: string, n: number): string =>
  Array.from(globalThis.crypto.getRandomValues(new Uint8Array(n)), (b) => alphabet.charAt(b % alphabet.length)).join("");
/** Obviously fake: the first groups spell OM-DEV-FAKE so it can never be mistaken for a real key. */
const fakeRecoveryGroups = (): readonly string[] => ["OM", "DEV", "FAKE", ...Array.from({ length: 6 }, () => randomChars(B32, 4))];

const RETRYABLE: ReadonlySet<RejectReason> = new Set<RejectReason>(["unavailable", "rate_limited", "quota"]);

export function createHarness(options: HarnessOptions = {}): Harness {
  assertNotProduction("env" in options ? options.env : viteEnv());
  const clock = options.clock ?? ((): number => Date.now());

  const profiles = new Map<ProfileId, ProfileState>();
  const conversationOwner = new Map<ConversationId, ProfileId>();
  const messageOwner = new Map<MessageId, ProfileId>();
  const opLog = new Map<OperationId, OpRecord>(); // durable: survives simulateRestart
  const armedTimeouts = new Set<OperationId>();
  const armedUserActions = new Map<OperationId, UserActionCode>();
  const sim = createDeviceSim(clock);
  const limits: AttachmentLimits | null = "attachmentLimits" in options ? (options.attachmentLimits ?? null) : { maxBlobBytes: 4 * 1024 * 1024 };
  /** Pretend blob store: plaintext by blobId. Like a real one it holds each file once for every message that names it. */
  const blobs = new Map<string, { readonly bytes: Uint8Array; readonly mediaType: string; readonly filename: string | undefined; readonly owner: ProfileId }>();
  let blobSeq = 0;
  const newBlobId = (): string => (++blobSeq).toString(16).padStart(64, "0");
  const geoToken = (latE7: number, lonE7: number): string => `geo:${(latE7 / 1e7).toFixed(7)},${(lonE7 / 1e7).toFixed(7)}`;
  let observers = new Map<OperationId, Set<(o: OutcomeClass) => void>>();
  let subscribers = new Set<{ readonly selector: CoreQuery; readonly listener: (r: never) => void }>();
  let messageSeq = 0;
  let peerSeq = 0;

  const settle = <T>(fn: () => T): Promise<T> => {
    try { return Promise.resolve(fn()); } catch (e) { return Promise.reject(e instanceof Error ? e : new HarnessError("unknown failure")); }
  };

  function stateFor(ctx: ProfileExecutionContext): ProfileState {
    if (!isProfileExecutionContext(ctx)) throw new ProfileAccessError("invalid or unfrozen profile context");
    const st = profiles.get(ctx.profileId);
    if (!st) throw new ProfileAccessError("unknown profile");
    if (st.generation !== ctx.generation) throw new ProfileAccessError("stale profile context");
    return st;
  }

  function conversationFor(ctx: ProfileExecutionContext, st: ProfileState, id: ConversationId): ConversationState | null {
    const conv = st.conversations.get(id);
    if (conv) return conv;
    if (conversationOwner.has(id)) throw new ProfileAccessError("conversation belongs to another profile");
    return null;
  }

  const handleOf = (rec: OpRecord): OperationHandle => ({ operationId: rec.operationId, profileId: rec.profileId });

  function replyView(m: MutableMessage, all: readonly MutableMessage[]): ReplyView | undefined {
    if (m.replyTo === undefined) return undefined;
    const o = all.find((x) => x.messageId === m.replyTo);
    return o === undefined
      ? { messageId: m.replyTo, available: false }
      : { messageId: o.messageId, available: true, outgoing: o.direction === "outgoing", preview: Array.from(o.text).slice(0, 140).join(""), hasAttachment: (o.attachments?.length ?? 0) > 0 };
  }
  function view(m: MutableMessage, all: readonly MutableMessage[]): ConversationTimelineItem {
    const reply = replyView(m, all);
    const keys = [...new Set([...(m.mine ?? []), ...(m.theirs ?? [])])];
    const reactions = keys.map((key) => ({ key, count: (m.mine?.has(key) === true ? 1 : 0) + (m.theirs?.has(key) === true ? 1 : 0), mine: m.mine?.has(key) === true }));
    const extras = { ...(m.edited === true ? { edited: true } : {}), ...(m.timerS === undefined ? {} : { timerS: m.timerS }), ...(reactions.length > 0 ? { reactions } : {}), ...(m.attachments ? { attachments: m.attachments } : {}), ...(m.presentation ? { presentation: m.presentation } : {}), ...(m.viewOnce ? { viewOnce: m.viewOnce } : {}), ...(reply ? { reply } : {}), ...(m.mentions === undefined ? {} : { mentions: m.mentions.map((x) => ({ ...x, me: false })) }) };
    return m.direction === "outgoing" && m.operationId !== null
      ? { direction: "outgoing", messageId: m.messageId, operationId: m.operationId, text: m.text, sentAt: m.sentAt, delivery: m.delivery, ...extras }
      : { direction: "incoming", messageId: m.messageId, text: m.text, sentAt: m.sentAt, ...extras };
  }
  /** Core's report builder (ADR-0436), as far as the screen can tell: picked messages only, no view-once, disappearing ones on request. */
  function evidence(q: GetEvidencePackage): EvidenceView {
    const st = stateFor(q.ctx);
    const conv = st.conversations.get(q.conversationId);
    const group = conv === undefined ? groups.list(q.ctx).find((g) => String(g.conversationId) === String(q.conversationId)) : undefined;
    if (conv === undefined && group === undefined) throw new HarnessError("conversation not found");
    const basis = { basis: "held_by_reporter", independently_verifiable: false } as const;
    const items: EvidenceItem[] = [{ kind: "conversation", payload: group === undefined ? { type: "direct", name: conv?.displayName ?? "" } : { type: "group", name: group.name }, verification_context: basis }];
    const files: EvidenceFile[] = [];
    const left = { viewOnce: 0, disappearing: 0, unclassified: 0, unavailable: 0 };
    let disappearing = 0;
    let found = 0;
    const wanted = new Set<string>(q.messageIds);
    const all = group === undefined
      ? (conv?.messages ?? []).map((m) => ({ id: String(m.messageId), mine: m.direction === "outgoing", from: conv?.displayName, sentAt: m.sentAt, text: m.text, attachments: m.attachments ?? [], fileId: m.messageId, once: m.viewOnce !== undefined, temporary: m.timerS !== undefined && m.timerS > 0 }))
      : groups.messages(q.ctx, group.conversationId).map((m) => ({ id: m.id, mine: m.outgoing, from: groups.get(q.ctx, group.conversationId)?.people.find((p) => p.account === m.senderAccount)?.display ?? undefined, sentAt: m.atMs, text: m.text, attachments: m.attachments ?? [], fileId: m.attachmentMessageId, once: m.viewOnce !== undefined, temporary: m.expiresAt !== undefined }));
    for (const m of all) {
      if (!wanted.has(m.id)) continue;
      found += 1;
      if (m.once) { left.viewOnce += 1; continue; }
      if (m.temporary) {
        disappearing += 1;
        if (q.includeDisappearing !== true) { left.disappearing += 1; continue; }
      }
      for (const a of m.attachments) {
        if (m.fileId !== undefined) files.push({ item: items.length, messageId: m.fileId, index: a.index, count: 1, mediaType: a.mediaType, size: a.size, ...(a.filename === undefined ? {} : { name: a.filename }) });
      }
      items.push({ kind: "message", verification_context: basis, payload: {
        id: m.id, from_me: m.mine, ...(m.mine || m.from === undefined ? {} : { from_name: m.from }), sent_at: new Date(m.sentAt).toISOString(), text: m.text,
        ...(m.attachments.length === 0 ? {} : { attachments: m.attachments.map((a) => ({ ...(a.filename === undefined ? {} : { name: a.filename }), media_type: a.mediaType, size: a.size })) }),
      } });
    }
    left.unavailable = wanted.size - found;
    return { package: { version: 1, package_id: `harness-${String(items.length)}`, created_at: new Date(clock()).toISOString(), items, signatures: [] }, files, disappearing, leftOut: left };
  }

  function summary(c: ConversationState, st?: ProfileState): ConversationSummary {
    const blocked = st?.persons.get(c.personId)?.blocked === true;
    return { ...(blocked ? { blocked: true } : {}), id: c.id, personId: c.personId, displayName: c.displayName, ...(c.nickname === undefined ? {} : { nickname: c.nickname }), allowCalls: c.allowCalls ?? true, disappearAfterS: c.disappearAfterS ?? 0, lastMessageAt: c.messages.at(-1)?.sentAt ?? null, notices: [], relationship: "active", peerAccount: `acct-${c.id}`, ...(c.peerRecovery === undefined ? {} : { peerRecovery: c.peerRecovery }) };
  }

  function runQuery<Q extends CoreQuery>(q: Q): QueryResult<Q> {
    const out = ((): QueryResult<CoreQuery> => {
      switch (q.kind) {
        case "GetProfileList":
          return [...profiles].map(([id, s]) => ({ id, label: s.label }));
        case "GetConversationList":
          { const st = stateFor(q.ctx); return [...st.conversations.values()].map((c) => summary(c, st)); }
        case "GetIntroductions":
          return [...stateFor(q.ctx).introductions.values()].map(({ id, from, displayName, verification, viaAddress, blocked }) => ({ id, from, displayName, verification, ...(viaAddress === true ? { viaAddress } : {}), ...(blocked === true ? { blocked } : {}) }));
        case "GetIntroductionLoad":
          return stateFor(q.ctx).introductionLoad;
        case "GetConfirmation": {
          const st = stateFor(q.ctx);
          const c = st.confirmations.get(q.operationId);
          return c !== undefined && c.expiresAt > clock() ? { nonce: c.nonce, expiresAt: c.expiresAt } : null;
        }
        case "GetRecoveryKey": {
          const groups = stateFor(q.ctx).recoveryKeys.get(q.keyOperationId);
          return groups ? { keyOperationId: q.keyOperationId, groups: [...groups] } : null;
        }
        case "GetInvite":
          return stateFor(q.ctx).invites.get(q.operationId) ?? null;
        // Discovery by address (ADR-0290): the harness publishes nothing and finds nothing; it only checks what is typed.
        case "GetAddresses":
          stateFor(q.ctx);
          return [];
        case "GetConversationMailboxes":
          stateFor(q.ctx);
          return []; // the harness has no mailboxes
        case "GetAddressLookup":
          stateFor(q.ctx);
          return null;
        case "CheckAddress": {
          stateFor(q.ctx);
          const t = q.text.trim().replace(/^@/, "").toLowerCase();
          if (t === "") return { error: "empty" };
          const at = t.lastIndexOf("@");
          if (at < 0 || at === t.length - 1) return { error: "no_domain" };
          const [name, domain] = [t.slice(0, at), t.slice(at + 1)];
          if (!/^[a-z0-9](?:[a-z0-9._-]{0,30}[a-z0-9])?$/.test(name) || /[._-]{2}/.test(name)) return { error: "name_character" };
          if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) return { error: "domain_shape" };
          return { address: `${name}@${domain}` };
        }
        case "GetHomeSummary":
          return stateFor(q.ctx).home;
        case "GetDevices":
          stateFor(q.ctx);
          return sim.queries.devices(q.ctx.profileId);
        case "GetLinkRequest":
          stateFor(q.ctx);
          return sim.queries.linkRequest(q.ctx.profileId, q.operationId);
        case "GetLinkOffer":
          stateFor(q.ctx);
          return sim.queries.linkOffer(q.ctx.profileId, q.operationId);
        case "GetHistoryTransfer":
          stateFor(q.ctx);
          return null; // the simulator has no second device to transfer history to
        case "GetRecoveryApprovalOffer":
          stateFor(q.ctx);
          return null; // the simulator has no second device to approve a recovery
        case "GetPrivacyLevel":
          return stateFor(q.ctx).privacyLevel;
        case "GetReadReceipts": {
          const s = stateFor(q.ctx);
          const available = s.privacyLevel === "recommended";
          return { on: available && s.readReceipts === true, available };
        }
        case "GetSeenMarks":
          return { marks: stateFor(q.ctx).seenElsewhere ?? {} };
        case "GetSynced":
          // One simulated device: nothing arrives from another. The forwarding choices are read back here (ADR-0442).
          return { entries: Object.entries(stateFor(q.ctx).forwarding ?? {}).map(([name, value]) => ({ key: { kind: "forwarding" as const, name: name as "showSender" | "allowMyName" }, value, version: value })) };
        case "GetPresence": {
          const s = stateFor(q.ctx);
          const available = s.privacyLevel === "recommended";
          return { on: available && s.presence === true, available, mailboxes: [], contacts: {} };
        }
        case "GetContactSharing":
          return { enabled: stateFor(q.ctx).shareContact === true };
        case "GetAgents":
          stateFor(q.ctx);
          return { canConnect: false, others: [] }; // the simulator connects no agent
        case "GetPhoto": {
          const s = stateFor(q.ctx);
          return q.conversationId === undefined ? s.myPhoto ?? null : null;
        }
        case "GetRelationshipRestore":
          stateFor(q.ctx);
          return [];
        case "GetRecoveryStatus":
          stateFor(q.ctx);
          return sim.queries.recovery(q.ctx.profileId);
        case "PlanAttachment": {
          stateFor(q.ctx);
          if (q.size === 0) return { kind: "empty" };
          if (limits !== null && q.size + 16 <= limits.maxBlobBytes) return { kind: "spool" };
          return q.size > HARD_MAX_PLAINTEXT ? { kind: "too_large", limit: HARD_MAX_PLAINTEXT } : { kind: "offer_direct", limit: limits === null ? 0 : limits.maxBlobBytes - 16 };
        }
        case "GetCallView":
          stateFor(q.ctx);
          return null;
        case "GetCallNotices":
          stateFor(q.ctx);
          return [];
        case "GetDirectOffers": {
          const st = stateFor(q.ctx);
          const offers: DirectOfferView[] = [];
          for (const conv of st.conversations.values()) {
            for (const m of conv.messages) {
              for (const a of m.attachments ?? []) {
                if (m.direction === "outgoing" && DIRECT_STATES.includes(a.state)) offers.push({ conversationId: conv.id, messageId: m.messageId, blobId: a.blobId, size: a.size, state: a.state, expiresAt: m.sentAt + 7 * 24 * 60 * 60 * 1000, needsFile: false });
              }
            }
          }
          return offers;
        }
        case "GetEvidencePackage":
          return evidence(q);
        case "GetConversationView": {
          const st = stateFor(q.ctx);
          const conv = conversationFor(q.ctx, st, q.conversationId);
          if (!conv) throw new HarnessError("conversation not found");
          const v: ConversationView = { summary: summary(conv, st), timeline: conv.messages.map((m) => view(m, conv.messages)) };
          return v;
        }
      }
    })();
    return out as QueryResult<Q>;
  }

  function notify(profileId: ProfileId, operationId?: OperationId): void {
    if (operationId) {
      const rec = opLog.get(operationId);
      if (rec) for (const l of [...(observers.get(operationId) ?? [])]) l(rec.outcome);
    }
    for (const s of [...subscribers]) {
      if (s.selector.kind === "GetProfileList" || s.selector.ctx.profileId === profileId) (s.listener as (r: unknown) => void)(runQuery(s.selector));
    }
  }

  function record(intent: CoreIntent, outcome: OutcomeClass, messageId: MessageId | null = null): OpRecord {
    const rec: OpRecord = { operationId: intent.operationId, profileId: intent.ctx.profileId, intent, outcome, messageId };
    opLog.set(rec.operationId, rec);
    return rec;
  }

  /** Device/recovery intents: the simulated effect runs now, later (reconciliation/authorization) or never (faults). */
  function applyStaged(intent: CoreIntent): OpRecord | null {
    const staged = sim.stage(intent.ctx.profileId, intent);
    if (staged === null) return null;
    const timeout = armedTimeouts.delete(intent.operationId);
    const action = armedUserActions.get(intent.operationId);
    armedUserActions.delete(intent.operationId);
    if (staged.kind === "rejected") return record(intent, { kind: "Rejected", reason: staged.reason });
    if (action !== undefined) return record(intent, { kind: "NeedsUserAction", action });
    if (timeout) {
      const rec = record(intent, { kind: "PendingReconciliation" });
      rec.onReconcile = (o) => {
        if (o.kind !== "Committed") return;
        staged.commit();
        staged.onAuthorize?.(o); // reconciled as fully committed
      };
      return rec;
    }
    staged.commit();
    const rec = record(intent, staged.outcome);
    if (staged.onAuthorize) rec.onAuthorize = staged.onAuthorize;
    if (intent.kind === "VetoRecovery") { // cancelling our own recovery ends its StartRecovery operation
      const startOp = sim.recoveryOperation(intent.ctx.profileId, intent.requestId);
      const start = startOp === null ? undefined : opLog.get(startOp);
      if (start && !isTerminalOutcome(start.outcome)) { start.outcome = { kind: "Rejected", reason: "revoked" }; delete start.onAuthorize; notify(start.profileId, start.operationId); }
    }
    return rec;
  }

  function flushTouched(except?: ProfileId): void {
    const others = [...sim.touched].filter((p) => p !== except);
    sim.touched.clear();
    for (const p of others) notify(p);
  }

  /** UI-11: spend the nonce the token names; it must be this intent kind and target, unexpired (Core's rule, mirrored). */
  function consumeConfirmation(st: ProfileState, intent: Extract<CoreIntent, { readonly confirmation: unknown }>): { readonly fromRank?: number } | null {
    const now = clock();
    for (const [op, c] of st.confirmations) if (c.expiresAt <= now) st.confirmations.delete(op);
    const token: unknown = intent.confirmation;
    const nonce = typeof token === "object" && token !== null ? (token as { readonly nonce?: unknown }).nonce : undefined;
    if (typeof nonce !== "string") return null;
    const entry = [...st.confirmations].find(([, c]) => c.nonce === nonce);
    if (entry === undefined) return null;
    st.confirmations.delete(entry[0]);
    if (entry[1].kind !== intent.kind || entry[1].target !== confirmationTarget(intent)) return null;
    return entry[1].fromRank === undefined ? {} : { fromRank: entry[1].fromRank };
  }

  /** Core's rule when a recovery ends (D131): accepted sends what waited; any other end returns it as "not sent" with a retry. */
  function settleHeld(conv: ConversationState, accepted: boolean): void {
    for (const m of conv.messages) {
      if (m.delivery.state !== "waiting_for_peer_recovery") continue;
      m.delivery = accepted ? { state: "sent" } : { state: "rejected", reason: "unavailable" };
      const rec = m.operationId === null ? undefined : opLog.get(m.operationId);
      if (rec === undefined) continue;
      opLog.set(rec.operationId, { ...rec, outcome: accepted ? { kind: "Committed" } : { kind: "Rejected", reason: "unavailable" } });
      queueMicrotask(() => { notify(rec.profileId, rec.operationId); });
    }
  }

  function apply(intent: CoreIntent, st: ProfileState): OpRecord {
    const rejected = (reason: RejectReason): OpRecord => record(intent, { kind: "Rejected", reason });
    const spent = "confirmation" in intent ? consumeConfirmation(st, intent) : null;
    if ("confirmation" in intent && spent === null) return rejected("unauthorized");
    const staged = applyStaged(intent);
    if (staged) return staged;
    switch (intent.kind) {
      case "IssueConfirmation": {
        if (!DESTRUCTIVE_KINDS.has(intent.intentKind) || intent.target === "" || intent.target.length > 256) return rejected("invalid");
        const nonce = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
        // A privacy change names one of the levels and its nonce remembers the level it was issued against (Core's rule, D130).
        if (intent.intentKind === "ChangePrivacyPolicy" && !PRIVACY_LEVELS.includes(intent.target as PrivacyPolicyLevel)) return rejected("invalid");
        const fromRank = intent.intentKind === "ChangePrivacyPolicy" ? privacyRank(st.privacyLevel) : undefined;
        st.confirmations.set(intent.operationId, { nonce, kind: intent.intentKind, target: intent.target, expiresAt: clock() + CONFIRMATION_TTL_MS, ...(fromRank === undefined ? {} : { fromRank }) });
        while (st.confirmations.size > MAX_CONFIRMATIONS) st.confirmations.delete(st.confirmations.keys().next().value as OperationId);
        return record(intent, { kind: "Committed" });
      }
      case "ChangePrivacyPolicy": {
        // Core's rule: the nonce must have been issued while the level had the rank it has now (stale means conflict).
        if (spent?.fromRank !== privacyRank(st.privacyLevel)) return rejected("conflict");
        st.privacyLevel = intent.policy;
        notify(intent.ctx.profileId);
        return record(intent, { kind: "Committed" });
      }
      case "SendExpressive": {
        if (!expressive.api.available()) return rejected("unsupported");
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        if (conv === null) return rejected("not_found");
        if (st.persons.get(conv.personId)?.blocked === true) return rejected("unavailable");
        const prepared = expressive.prepared(intent.ctx, intent.asset.blobId);
        if (prepared === undefined) return rejected("not_found");
        const { target } = intent;
        const kind = prepared.asset.asset.kind;
        const fallback = prepared.fallbackText ?? prepared.asset.altText;
        let source: ExpressiveSource;
        let message: MutableMessage;
        if (target === "Inline" || target === "Attachment") {
          if (target === "Inline" ? kind !== "custom_emoji" : (kind !== "sticker" && kind !== "loop_animation")) {
            return rejected("invalid");
          }
          const messageId = asMessageId(`msg-${String(++messageSeq)}`);
          message = { messageId, operationId: intent.operationId, direction: "outgoing", text: fallback, sentAt: clock(), delivery: { state: "sent" } };
          source = { kind: target === "Inline" ? "inline" : "attachment", index: 0 };
          if (target === "Attachment") {
            message.attachments = [{ index: 0, blobId: intent.asset.blobId, size: prepared.asset.asset.bytes.length, mediaType: "image/webp", state: "stored_for_later" }];
          }
          messageOwner.set(messageId, intent.ctx.profileId);
          conv.messages.push(message);
        } else if ("Reaction" in target) {
          const found = conv.messages.find((m) => m.messageId === target.Reaction.message_id);
          if (found === undefined) return rejected("not_found");
          const { key } = target.Reaction;
          if (prepared.reactionKey === null || key !== prepared.reactionKey) return rejected("invalid");
          (found.mine ??= new Set()).add(key);
          source = { kind: "reaction", key, mine: true };
          message = found;
        } else {
          if (kind !== "custom_emoji") return rejected("invalid");
          const found = conv.messages.find((m) => m.messageId === target.Edit.message_id && m.direction === "outgoing");
          if (found === undefined) return rejected("not_found");
          found.text = fallback;
          found.edited = true;
          source = { kind: "inline", index: 0 };
          message = found;
        }
        (message.expressive ??= new Map()).set(sourceKey(source), prepared.asset);
        expressive.consume(intent.ctx, intent.asset.blobId);
        return record(intent, { kind: "Committed" }, message.messageId);
      }
      case "SendMessage":
      case "SendMessageMentioning":
      case "SendMessageWithLinkPreview": {
        if (intent.kind !== "SendMessageWithLinkPreview") {
          const id = groups.sendPlain(intent.ctx, intent.conversationId, intent.draft.text, intent.operationId.startsWith("sched:"), { ...(intent.draft.replyTo === undefined ? {} : { replyTo: intent.draft.replyTo }), ...(intent.draft.topicId === undefined ? {} : { topicId: intent.draft.topicId }), ...(intent.draft.threadRootId === undefined ? {} : { threadRootId: intent.draft.threadRootId }), ...(intent.kind === "SendMessageMentioning" ? { mentions: intent.mentions } : {}) });
          if (id !== null) return id === false ? rejected("unauthorized") : record(intent, { kind: "Committed" }, asMessageId(id));
        }
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        if (!conv) return rejected("not_found");
        if (intent.draft.text.trim() === "") return rejected("invalid");
        // As Core (ADR-0320): a card only with its link as a word of the text, a title, and never in a disappearing chat.
        if (intent.kind === "SendMessageWithLinkPreview" && ((conv.disappearAfterS ?? 0) > 0 || !intent.draft.text.split(/\s+/u).includes(intent.linkPreview.url) || intent.linkPreview.title.trim() === "")) return rejected("invalid");
        // Mentions (ADR-0222): in a one-to-one chat only the other person can be named, and the ranges must lie inside the text.
        const mentions = intent.kind === "SendMessageMentioning" ? intent.mentions : intent.kind === "SendMessageWithLinkPreview" ? (intent.mentions ?? []) : [];
        const n = Array.from(intent.draft.text).length;
        let at = 0;
        for (const m of mentions) { if (!/^[0-9a-f]{64}$/.test(m.accountId) || m.start < at || m.end <= m.start || m.end > n) return rejected("invalid"); at = m.end; }
        // A reply names a message of this same conversation that still exists (`reply_to`), or the send is refused.
        if (intent.draft.replyTo !== undefined && !conv.messages.some((m) => m.messageId === intent.draft.replyTo)) return rejected("not_found");
        // ADR-0190 section 5 (D131): a text written while the contact recovers is kept here, shown as waiting, and sent when it is accepted.
        const held = peerLive(conv);
        if (held && conv.messages.filter((m) => m.delivery.state === "waiting_for_peer_recovery").length >= HELD_LIMIT) return rejected("peer_recovering");
        const armed = armedTimeouts.delete(intent.operationId);
        const messageId = asMessageId(`msg-${String(++messageSeq)}`);
        conv.messages.push({
          messageId, operationId: intent.operationId, direction: "outgoing", text: intent.draft.text, sentAt: clock(),
          ...(intent.draft.replyTo === undefined ? {} : { replyTo: intent.draft.replyTo }),
          ...(mentions.length === 0 ? {} : { mentions }),
          ...((conv.disappearAfterS ?? 0) > 0 ? { timerS: conv.disappearAfterS } : {}),
          delivery: held ? { state: "waiting_for_peer_recovery" } : armed ? { state: "pending_reconciliation" } : { state: "sent" },
        });
        messageOwner.set(messageId, intent.ctx.profileId);
        return record(intent, held ? { kind: "PendingNetwork" } : armed ? { kind: "PendingReconciliation" } : { kind: "Committed" }, messageId);
      }
      case "ForwardMessage": {
        // As Core: a new message of ours with the source's words and files (ADR-0410); a place or a sticker is refused.
        const from = conversationFor(intent.ctx, st, intent.sourceConversationId);
        const to = conversationFor(intent.ctx, st, intent.conversationId);
        const src = from?.messages.find((m) => m.messageId === intent.messageId);
        if (!to || src === undefined) return rejected("not_found");
        const files = src.attachments ?? [];
        const extras = Object.keys(src.presentation ?? {}).some((k) => k !== "voiceNote" && k !== "videoNote" && k !== "filePieces" && k !== "forwarded" && k !== "forwardedFrom");
        if (extras || src.expressive !== undefined || (src.text.trim() === "" && files.length === 0)) return rejected("invalid");
        const copies = (intent.attachments ?? []).map((id) => ({ id, blob: blobs.get(id) }));
        if (copies.length !== files.length || copies.some((c) => c.blob === undefined || c.blob.owner !== intent.ctx.profileId)) return rejected("invalid");
        const attachments = copies.map(({ id, blob }, index): AttachmentView => ({
          index, blobId: id, mediaType: blob?.mediaType ?? "application/octet-stream", size: blob?.bytes.length ?? 0, state: "stored_for_later",
          ...(blob?.filename === undefined ? {} : { filename: blob.filename }),
        }));
        const messageId = asMessageId(`msg-${String(++messageSeq)}`);
        // The mark is chosen for each forward (ADR-0440): the source's own is never passed on by itself. The name is the first
        // author's own, never the forwarder's nickname for them (ADR-0442).
        const kept = { ...src.presentation };
        delete (kept as { forwarded?: boolean }).forwarded;
        delete (kept as { forwardedFrom?: string }).forwardedFrom;
        const author = src.presentation?.forwarded === true ? src.presentation.forwardedFrom
          : src.direction === "incoming" ? from?.displayName
          : st.forwarding?.allowMyName === "off" ? undefined : st.label;
        const presentation = { ...kept, ...(intent.marked === true ? { forwarded: true, ...(author === undefined ? {} : { forwardedFrom: author }) } : {}) };
        to.messages.push({
          messageId, operationId: intent.operationId, direction: "outgoing", text: src.text, sentAt: clock(), delivery: { state: "sent" },
          ...(attachments.length === 0 ? {} : { attachments }), ...(Object.keys(presentation).length === 0 ? {} : { presentation }),
        });
        messageOwner.set(messageId, intent.ctx.profileId);
        return record(intent, { kind: "Committed" }, messageId);
      }
      case "DeleteForMe":
      case "ClearChat": {
        // As Core: from this device only; all the named ones or none.
        const wanted = intent.kind === "DeleteForMe" ? new Set<string>(intent.messageIds) : null;
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        if (groups.dropLocal(intent.ctx, intent.conversationId, wanted)) return record(intent, { kind: "Committed" });
        if (!conv || (wanted !== null && [...wanted].some((id) => !conv.messages.some((m) => m.messageId === id)))) return rejected("not_found");
        conv.messages = conv.messages.filter((m) => wanted !== null && !wanted.has(m.messageId));
        return record(intent, { kind: "Committed" });
      }
      case "EditMessage":
      case "DeleteMessage": {
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        if (!conv) return rejected("not_found");
        // Only our own, settled messages (Core: an outgoing message the delivery service has accepted).
        const target = conv.messages.find((m) => m.messageId === intent.messageId && m.direction === "outgoing" && m.delivery.state === "sent");
        if (target === undefined) return rejected("not_found");
        if (intent.kind === "DeleteMessage") {
          conv.messages = conv.messages.filter((m) => m !== target);
        } else {
          if (intent.text.trim() === "" || intent.text.length > 8000) return rejected("invalid");
          target.text = intent.text;
          for (const key of target.expressive?.keys() ?? []) {
            if (key.startsWith('["inline",')) target.expressive?.delete(key);
          }
          target.edited = true;
        }
        return record(intent, { kind: "Committed" });
      }
      case "SetReaction": {
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        if (!conv) return rejected("not_found");
        // Core's rule: a Unicode token of 1 to 64 bytes without control characters, on a shown message of this conversation.
        if (!validReactionKey(intent.reaction)) return rejected("invalid");
        const target = conv.messages.find((m) => m.messageId === intent.messageId);
        if (target === undefined) return rejected("not_found");
        const mine = target.mine ?? new Set<string>();
        if (intent.present) mine.add(intent.reaction); else mine.delete(intent.reaction);
        target.mine = mine;
        target.expressive?.delete(sourceKey({ kind: "reaction", key: intent.reaction, mine: true }));
        return record(intent, { kind: "Committed" });
      }
      case "SendViewOnce": {
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        if (!conv) return rejected("not_found");
        const blob = blobs.get(intent.attachments[0]?.blobId ?? "");
        const media = blob?.mediaType.startsWith("image/") ? "photo" : blob?.mediaType.startsWith("video/") ? "video" : blob?.mediaType.startsWith("audio/") ? "voice" : null;
        if (blob === undefined || media === null || intent.attachments.length !== 1) return rejected("invalid");
        const messageId = asMessageId(`msg-${String(++messageSeq)}`);
        conv.messages.push({ messageId, operationId: intent.operationId, direction: "outgoing", text: "", sentAt: clock(), delivery: { state: "sent" }, viewOnce: { media, opened: false } });
        messageOwner.set(messageId, intent.ctx.profileId);
        return record(intent, { kind: "Committed" }, messageId);
      }
      case "ConsumeViewOnce": {
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        const target = conv?.messages.find((m) => m.messageId === intent.messageId);
        if (target?.viewOnce === undefined || target.direction !== "incoming" || target.viewOnce.opened) return rejected("not_found");
        target.viewOnce = { ...target.viewOnce, opened: true };
        delete target.attachments;
        return record(intent, { kind: "Committed" }, intent.messageId);
      }
      case "SendAttachments": {
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        if (!conv) return rejected("not_found");
        if (peerLive(conv)) return rejected("peer_recovering");
        if (intent.draft.replyTo !== undefined && !conv.messages.some((m) => m.messageId === intent.draft.replyTo)) return rejected("not_found");
        const found = intent.attachments.map((a) => ({ a, blob: blobs.get(a.blobId) }));
        if (found.some((f) => f.blob === undefined || f.blob.owner !== intent.ctx.profileId)) return rejected("not_found");
        const messageId = asMessageId(`msg-${String(++messageSeq)}`);
        const attachments = found.map(({ a, blob }, index): AttachmentView => ({
          index, blobId: a.blobId, mediaType: blob?.mediaType ?? "application/octet-stream", size: blob?.bytes.length ?? 0, state: "stored_for_later",
          storedUntil: clock() + 7 * 24 * 60 * 60 * 1000, ...(blob?.filename === undefined ? {} : { filename: blob.filename }),
        }));
        const voice = found.findIndex((f) => f.a.voiceNote !== undefined);
        conv.messages.push({
          messageId, operationId: intent.operationId, direction: "outgoing", text: intent.draft.text, sentAt: clock(), delivery: { state: "sent" }, attachments,
          ...(intent.draft.replyTo === undefined ? {} : { replyTo: intent.draft.replyTo }),
          ...(voice < 0 ? {} : { presentation: { voiceNote: { attachmentIndex: voice } } }),
          ...(intent.attachments.length > 1 && intent.attachments.every((a) => a.piece === true) ? { presentation: { filePieces: { size: attachments.reduce((n, a) => n + a.size, 0) } } } : {}),
        });
        messageOwner.set(messageId, intent.ctx.profileId);
        return record(intent, { kind: "Committed" }, messageId);
      }
      case "SendAttachmentsDirect": {
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        if (!conv) return rejected("not_found");
        if (intent.draft.replyTo !== undefined && !conv.messages.some((m) => m.messageId === intent.draft.replyTo)) return rejected("not_found");
        const found = intent.attachments.map((a) => ({ a, blob: blobs.get(a.blobId) }));
        if (found.some((f) => f.blob === undefined || f.blob.owner !== intent.ctx.profileId)) return rejected("not_found");
        const messageId = asMessageId(`msg-${String(++messageSeq)}`);
        // The message goes at once; only the file waits (nothing is stored anywhere, so nothing "kept until").
        const attachments = found.map(({ a, blob }, index): AttachmentView => ({
          index, blobId: a.blobId, mediaType: blob?.mediaType ?? "application/octet-stream", size: blob?.bytes.length ?? 0, state: "waiting_for_recipient",
          ...(blob?.filename === undefined ? {} : { filename: blob.filename }),
        }));
        conv.messages.push({ messageId, operationId: intent.operationId, direction: "outgoing", text: intent.draft.text, sentAt: clock(), delivery: { state: "sent" }, attachments, ...(intent.draft.replyTo === undefined ? {} : { replyTo: intent.draft.replyTo }) });
        messageOwner.set(messageId, intent.ctx.profileId);
        return record(intent, { kind: "Committed" }, messageId);
      }
      case "SetContactAllowCalls": {
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        if (!conv) return rejected("not_found");
        conv.allowCalls = intent.allowed;
        return record(intent, { kind: "Committed" });
      }
      case "SetReadReceipts": {
        if (intent.on && st.privacyLevel !== "recommended") return rejected("policy_denied");
        st.readReceipts = intent.on;
        return record(intent, { kind: "Committed" });
      }
      case "SetPresence": {
        if (intent.on && st.privacyLevel !== "recommended") return rejected("policy_denied");
        st.presence = intent.on;
        return record(intent, { kind: "Committed" });
      }
      case "MarkConversationSeen":
        // The simulated contact never asks: there is nobody to tell.
        return conversationFor(intent.ctx, st, intent.conversationId) ? record(intent, { kind: "Committed" }) : rejected("not_found");
      case "SetSynced":
        for (const { key, value } of intent.changes) if (key.kind === "forwarding" && (value === "on" || value === "off")) st.forwarding = { ...st.forwarding, [key.name]: value };
        return record(intent, { kind: "Committed" });
      case "SetDisappearingTimer": {
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        if (!conv) return rejected("not_found");
        if (intent.seconds !== 0 && !DISAPPEAR_TIMERS_S.includes(intent.seconds)) return rejected("invalid");
        conv.disappearAfterS = intent.seconds;
        return record(intent, { kind: "Committed" });
      }
      case "SetProfilePhoto": {
        // As Core (ADR-0357): both fields or neither; a small WebP, JPEG or PNG.
        const { mediaType, data } = intent;
        if (mediaType === undefined && data === undefined) { delete st.myPhoto; return record(intent, { kind: "Committed" }); }
        if (mediaType === undefined || data === undefined || !["image/webp", "image/jpeg", "image/png"].includes(mediaType) || !/^([0-9a-f]{2}){16,32768}$/.test(data)) return rejected("invalid");
        st.myPhoto = `data:${mediaType};base64,${btoa(String.fromCharCode(...(data.match(/../g) ?? []).map((h) => parseInt(h, 16))))}`;
        return record(intent, { kind: "Committed" });
      }
      case "SetContactSharing":
        st.shareContact = intent.enabled;
        return record(intent, { kind: "Committed" });
      case "ShareContact": {
        const subject = [...st.conversations.values()].find((c) => c.personId === intent.personId && c.id !== intent.conversationId);
        if (subject?.shareableContact !== true || intent.scope !== "full") return rejected("not_found");
        const to = conversationFor(intent.ctx, st, intent.conversationId);
        if (!to) return rejected("not_found");
        to.messages.push({ messageId: asMessageId(`card-${intent.operationId}`), operationId: intent.operationId, direction: "outgoing", text: `Contact: ${subject.displayName}`, sentAt: clock(), delivery: { state: "sent" }, presentation: { contactCard: { name: subject.displayName, expiresAt: clock() + 86_400_000, state: "shared", ...(intent.introduce === true ? { introduces: true } : {}) } } });
        return record(intent, { kind: "Committed" });
      }
      case "ConnectContactCard": {
        const target = conversationFor(intent.ctx, st, intent.conversationId)?.messages.find((m) => m.messageId === intent.messageId);
        const card = target?.presentation?.contactCard;
        if (target === undefined || card?.state !== "connect") return rejected("not_found");
        target.presentation = { ...target.presentation, contactCard: { ...card, state: "requested" } };
        return record(intent, { kind: "Committed" });
      }
      case "SetContactNickname": {
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        if (!conv) return rejected("not_found");
        // Same rule as Core (ADR-0196): trimmed, 1 to 64 characters, no control or bidirectional controls; blank clears.
        const n = (intent.nickname ?? "").trim();
        if (n === "") delete conv.nickname;
        else if (Array.from(n).length > 64 || /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u.test(n)) return rejected("invalid");
        else conv.nickname = n;
        return record(intent, { kind: "Committed" });
      }
      case "WithdrawDirectOffer": {
        const msg = [...st.conversations.values()].flatMap((c) => c.messages).find((m) => m.messageId === intent.messageId);
        if (msg?.attachments === undefined || !msg.attachments.some((a) => LIVE_OFFER.includes(a.state))) return rejected("not_found");
        msg.attachments = msg.attachments.map((a) => (LIVE_OFFER.includes(a.state) ? { ...a, state: "not_offered" } : a));
        return record(intent, { kind: "Committed" });
      }
      case "SendLocation": {
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        if (!conv) return rejected("not_found");
        if (peerLive(conv)) return rejected("peer_recovering");
        const messageId = asMessageId(`msg-${String(++messageSeq)}`);
        const geo = geoToken(intent.latE7, intent.lonE7);
        conv.messages.push({
          messageId, operationId: intent.operationId, direction: "outgoing", text: intent.note ?? geo, sentAt: clock(), delivery: { state: "sent" },
          presentation: { locationCard: { latE7: intent.latE7, lonE7: intent.lonE7, geo, ...(intent.accuracyM === undefined ? {} : { accuracyM: intent.accuracyM }), ...(intent.label === undefined ? {} : { label: intent.label }) } },
        });
        messageOwner.set(messageId, intent.ctx.profileId);
        return record(intent, { kind: "Committed" }, messageId);
      }
      case "DeclinePeerRecovery": {
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        const rec = conv?.peerRecovery;
        if (!conv || !rec || rec.requestId !== intent.requestId) return rejected("not_found");
        if (!peerLive(conv)) return rejected("conflict");
        conv.peerRecovery = { ...rec, state: "declined", canDecline: false, needsConfirm: false };
        settleHeld(conv, false);
        return record(intent, { kind: "Committed" });
      }
      case "ConfirmPeerRecovery": {
        const conv = conversationFor(intent.ctx, st, intent.conversationId);
        const rec = conv?.peerRecovery;
        if (!conv || !rec || rec.requestId !== intent.requestId) return rejected("not_found");
        if (rec.state !== "ready") return rejected("conflict");
        conv.peerRecovery = { ...rec, state: "accepted", canDecline: false, needsConfirm: false };
        settleHeld(conv, true);
        return record(intent, { kind: "Committed" });
      }
      case "RetryDelivery": {
        const owner = messageOwner.get(intent.messageId);
        if (owner !== undefined && owner !== intent.ctx.profileId) throw new ProfileAccessError("message belongs to another profile");
        const msg = [...st.conversations.values()].flatMap((c) => c.messages).find((m) => m.messageId === intent.messageId);
        if (!msg || msg.operationId === null) return rejected("not_found");
        const original = opLog.get(msg.operationId);
        if (original && !isTerminalOutcome(original.outcome)) return original; // same logical operation; no second one
        if (msg.delivery.state === "rejected" && RETRYABLE.has(msg.delivery.reason)) {
          msg.delivery = { state: "sent" };
          return record(intent, { kind: "Committed" }, msg.messageId);
        }
        return msg.delivery.state === "rejected" ? rejected("conflict") : record(intent, { kind: "Committed" }, msg.messageId);
      }
      case "SwitchIdentityProfile":
        return profiles.has(intent.targetProfileId) ? record(intent, { kind: "Committed" }) : rejected("not_found");
      case "AcceptIntroduction": {
        const intro = st.introductions.get(intent.requestId);
        if (!intro) return rejected("not_found");
        st.introductions.delete(intro.id);
        st.persons.set(intro.personId, { id: intro.personId, displayName: intro.displayName, blocked: false });
        return record(intent, { kind: "Committed" });
      }
      case "CreateIdentityProfile": {
        const label = intent.label.trim();
        if (label === "" || label.length > 64) return rejected("invalid");
        if (st.identityCreated) return rejected("conflict");
        st.identityCreated = true;
        st.label = label;
        st.recoveryKeys.set(intent.operationId, fakeRecoveryGroups());
        return record(intent, { kind: "Committed" });
      }
      case "ReplaceRecoveryKey": {
        st.recoveryKeys.set(intent.operationId, fakeRecoveryGroups());
        return record(intent, { kind: "Committed" });
      }
      case "ConfirmRecoveryKeyStored": {
        if (!st.recoveryKeys.delete(intent.keyOperationId)) return rejected("not_found");
        return record(intent, { kind: "Committed" });
      }
      case "ReconnectContact":
        return rejected("not_found");
      case "CreateInvite": {
        st.invites.set(intent.operationId, {
          operationId: intent.operationId, link: `om:invite/${randomChars(B64URL, 22)}`, expiresAt: clock() + INVITE_TTL_MS,
        });
        return record(intent, { kind: "Committed" });
      }
      case "SetInviteAutoAccept":
        return st.invites.has(intent.inviteOperationId) ? record(intent, { kind: "Committed" }) : rejected("not_found");
      case "AcceptInvitation": {
        const parsed = parseInviteLink(intent.link);
        if (!parsed.ok) return rejected("invalid");
        if ([...st.invites.values()].some((i) => i.link === intent.link.trim())) return rejected("invalid"); // own invite
        if (st.acceptedInvites.has(parsed.token)) return rejected("conflict");
        st.acceptedInvites.add(parsed.token);
        return record(intent, { kind: "Committed" });
      }
      case "BlockPerson": {
        const p = st.persons.get(intent.personId);
        // As Core (ADR-0295, ADR-0362): a pending request is set aside, not dropped.
        const pending = [...st.introductions.values()].find((i) => i.personId === intent.personId);
        if (!p && pending === undefined) return rejected("not_found");
        if (pending !== undefined) st.introductions.set(pending.id, { ...pending, blocked: true });
        if (p) p.blocked = true;
        return record(intent, { kind: "Committed" });
      }
      case "UnblockPerson": {
        // As Core (ADR-0319): only someone this profile blocked.
        const p = st.persons.get(intent.personId);
        const pending = [...st.introductions.values()].find((i) => i.personId === intent.personId && i.blocked === true);
        if (p?.blocked !== true && pending === undefined) return rejected("not_found");
        if (pending !== undefined) st.introductions.set(pending.id, { ...pending, blocked: false });
        if (p) p.blocked = false;
        return record(intent, { kind: "Committed" });
      }
      default:
        return record(intent, { kind: "Committed" });
    }
  }

  const kept = new Set<string>();
  const attachmentApi: AttachmentApi = {
    limits: () => limits,
    prepare: (ctx, bytes, meta) => settle(() => {
      stateFor(ctx);
      if (limits === null) return { ok: false, refusal: { error: "no_blob_store" } };
      if (bytes.length === 0) return { ok: false, refusal: { error: "empty" } };
      if (bytes.length + 16 > limits.maxBlobBytes) return { ok: false, refusal: { error: "too_large", max: limits.maxBlobBytes - 16 } };
      const blobId = newBlobId();
      blobs.set(blobId, { bytes: bytes.slice(), mediaType: meta.mediaType, filename: meta.filename, owner: ctx.profileId });
      return { ok: true, blobId };
    }),
    prepareDirect: (ctx, bytes, meta) => settle(() => {
      stateFor(ctx);
      if (bytes.length === 0) return { ok: false, refusal: { error: "empty" } };
      if (bytes.length > HARD_MAX_PLAINTEXT) return { ok: false, refusal: { error: "too_large", max: HARD_MAX_PLAINTEXT } };
      if (limits !== null && bytes.length + 16 <= limits.maxBlobBytes) return { ok: false, refusal: { error: "invalid" } }; // it fits the delivery service: the ordinary path
      const blobId = newBlobId();
      blobs.set(blobId, { bytes: bytes.slice(), mediaType: meta.mediaType, filename: meta.filename, owner: ctx.profileId });
      return { ok: true, blobId };
    }),
    prepareForward: (ctx, file) => settle(() => {
      const att = [...stateFor(ctx).conversations.values()].flatMap((c) => c.messages).find((m) => m.messageId === file.fileMessageId)?.attachments?.[file.index];
      const blob = att === undefined ? undefined : blobs.get(att.blobId);
      if (blob === undefined) return { ok: false, refusal: { error: "not_found" } };
      const blobId = newBlobId();
      blobs.set(blobId, { ...blob, bytes: blob.bytes.slice(), owner: ctx.profileId });
      return { ok: true, blobId };
    }),
    open: (ctx, messageId, index, options) => settle(() => {
      stateFor(ctx);
      // Like a device (ADR-0473): a kept copy is there only for a file this profile has opened before.
      const key = `${ctx.profileId} ${messageId} ${String(index)}`;
      if (options?.keptOnly === true && !kept.has(key)) return { ok: false, refusal: { error: "not_found" } };
      const att = [...stateFor(ctx).conversations.values()].flatMap((c) => c.messages).find((m) => m.messageId === messageId)?.attachments?.[index];
      const blob = att === undefined ? undefined : blobs.get(att.blobId);
      if (blob === undefined) return { ok: false, refusal: { error: "not_found" } };
      kept.add(key);
      return { ok: true, bytes: blob.bytes.slice(), mediaType: blob.mediaType, ...(blob.filename === undefined ? {} : { filename: blob.filename }) };
    }),
  };

  const expressive = createExpressiveSim({
    enabled: options.expressiveMedia === true,
    settle,
    stateFor,
    newBlobId,
    opened(ctx, id, source) {
      const messages = [...stateFor(ctx).conversations.values()].flatMap((c) => c.messages);
      return messages.find((msg) => msg.messageId === id)?.expressive?.get(sourceKey(source)) ?? null;
    },
  });
  const groups = createGroupSim({ stateFor, hasRelationship: (ctx, id) => stateFor(ctx).conversations.has(id), clock, contactName: (ctx, id) => { const c = stateFor(ctx).conversations.get(id); return c === undefined ? null : c.nickname ?? c.displayName; } });

  return {
    marker: HARNESS_MARKER,
    attachments: attachmentApi,
    groups,
    expressive: expressive.api,
    seedProfile(seed) {
      if (profiles.has(seed.profileId)) throw new HarnessError("profile already seeded");
      const st: ProfileState = {
        label: seed.label, generation: asProfileGeneration(`gen-${String(profiles.size + 1)}`),
        conversations: new Map(), persons: new Map(), introductions: new Map(), confirmations: new Map(),
        introductionLoad: seed.introductionLoad ?? { throttled: false, dropped: 0 },
        identityCreated: false, recoveryKeys: new Map(), invites: new Map(), acceptedInvites: new Set(), home: seed.home ?? DEFAULT_HOME, privacyLevel: "recommended",
        ...(seed.seenElsewhere === undefined ? {} : { seenElsewhere: seed.seenElsewhere }),
      };
      for (const c of seed.conversations ?? []) {
        if (conversationOwner.has(c.id)) throw new HarnessError("conversation id already seeded");
        conversationOwner.set(c.id, seed.profileId);
        st.persons.set(c.personId, { id: c.personId, displayName: c.displayName, blocked: false });
        const seededIds: MessageId[] = [];
        const messages: MutableMessage[] = (c.messages ?? []).map((m) => {
          const messageId = asMessageId(`msg-${String(++messageSeq)}`);
          messageOwner.set(messageId, seed.profileId);
          const msg: MutableMessage = { messageId, operationId: null, direction: m.direction, text: m.text, sentAt: clock(), delivery: { state: "delivered" } };
          const target = m.replyTo === undefined ? undefined : seededIds[m.replyTo];
          if (target !== undefined) msg.replyTo = target;
          if (m.timerS !== undefined) msg.timerS = m.timerS;
          if (m.viewOnce !== undefined) msg.viewOnce = { media: m.viewOnce, opened: false };
          seededIds.push(messageId);
          if (m.expressive !== undefined) msg.expressive = new Map(m.expressive.map(({ source, opened }) => [sourceKey(source), opened]));
          if (m.reactions !== undefined && m.reactions.length > 0) msg.theirs = new Set(m.reactions);
          if (m.attachments !== undefined) {
            msg.attachments = m.attachments.map((a, index): AttachmentView => {
              const blobId = newBlobId();
              blobs.set(blobId, { bytes: a.bytes, mediaType: a.mediaType, filename: a.filename, owner: seed.profileId });
              return {
                index, blobId, mediaType: a.mediaType, size: a.bytes.length, state: m.direction === "incoming" ? "remote" : "stored_for_later",
                ...(a.filename === undefined ? {} : { filename: a.filename }), ...(a.durationMs === undefined ? {} : { durationMs: a.durationMs }),
              };
            });
          }
          if (m.voiceNote !== undefined || m.locationCard !== undefined) {
            msg.presentation = {
              ...(m.voiceNote === undefined ? {} : { voiceNote: { attachmentIndex: m.voiceNote } }),
              ...(m.locationCard === undefined ? {} : { locationCard: { ...m.locationCard, geo: geoToken(m.locationCard.latE7, m.locationCard.lonE7) } }),
            };
          }
          return msg;
        });
        const pr = c.peerRecovery;
        const peerRecovery: PeerRecoveryView | undefined = pr === undefined ? undefined : {
          requestId: pr.requestId ?? `pr-${String(++peerSeq)}`, state: pr.state, daysLeft: pr.daysLeft ?? (pr.state === "waiting" ? 3 : 0),
          canDecline: pr.canDecline ?? (pr.state === "waiting" || pr.state === "ready"), needsConfirm: pr.needsConfirm ?? false, notifyOnCompletion: pr.notifyOnCompletion ?? true,
        };
        st.conversations.set(c.id, { id: c.id, personId: c.personId, displayName: c.displayName, messages, ...(peerRecovery === undefined ? {} : { peerRecovery }) });
      }
      for (const i of seed.introductions ?? []) st.introductions.set(i.id, { ...i, verification: i.verification ?? "unverified" });
      sim.seed(seed.profileId, seed.account);
      profiles.set(seed.profileId, st);
      const ctx = captureProfileContext(seed.profileId, st.generation);
      expressive.seed(ctx, seed.expressivePacks ?? []);
      return ctx;
    },

    contextFor(profileId) {
      const st = profiles.get(profileId);
      if (!st) throw new ProfileAccessError("unknown profile");
      return captureProfileContext(profileId, st.generation);
    },

    injectNetworkTimeoutAfterSend(operationId) {
      if (opLog.has(operationId)) throw new HarnessError("fault must be armed before the operation is dispatched");
      armedTimeouts.add(operationId);
    },

    injectUserActionRequired(operationId, action) {
      if (opLog.has(operationId)) throw new HarnessError("fault must be armed before the operation is dispatched");
      armedUserActions.set(operationId, action);
    },

    resolveAuthorization(operationId, outcome) {
      const rec = opLog.get(operationId);
      if (rec?.outcome.kind !== "PendingAuthorization") throw new HarnessError("operation is not pending authorization");
      rec.outcome = outcome;
      rec.onAuthorize?.(outcome);
      delete rec.onAuthorize;
      notify(rec.profileId, operationId);
      flushTouched(rec.profileId);
    },

    simulateExistingDeviceOffer: () => sim.simulateExistingDeviceOffer(),
    simulateExistingDeviceDecision: (link, decision) => { const ok = sim.simulateExistingDeviceDecision(link, decision); flushTouched(); return ok; },
    simulateNewDeviceRequest: (link, label, sharesBeacon) => { const ok = sim.simulateNewDeviceRequest(link, label, sharesBeacon); flushTouched(); return ok; },

    simulateRestart() {
      observers = new Map();
      subscribers = new Set();
    },

    resolveReconciliation(operationId, outcome) {
      const rec = opLog.get(operationId);
      if (rec?.outcome.kind !== "PendingReconciliation") throw new HarnessError("operation is not pending reconciliation");
      rec.outcome = outcome;
      if (rec.messageId !== null) {
        const msg = [...(profiles.get(rec.profileId)?.conversations.values() ?? [])].flatMap((c) => c.messages).find((m) => m.messageId === rec.messageId);
        if (msg) msg.delivery = outcome.kind === "Committed" ? { state: "sent" } : { state: "rejected", reason: outcome.reason };
      }
      rec.onReconcile?.(outcome);
      delete rec.onReconcile;
      notify(rec.profileId, operationId);
      flushTouched(rec.profileId);
    },

    dispatch(intent) {
      return settle(() => {
        const st = stateFor(intent.ctx);
        const existing = opLog.get(intent.operationId);
        if (existing) {
          if (existing.profileId !== intent.ctx.profileId || existing.intent.kind !== intent.kind) throw new OperationIdConflictError("operation id reused for a different intent");
          return handleOf(existing);
        }
        const before = opLog.size;
        const rec = apply(intent, st);
        if (opLog.size !== before) notify(rec.profileId, rec.operationId);
        flushTouched(rec.profileId);
        return handleOf(rec);
      });
    },

    observe(ctx, operationId, listener): Unsubscribe {
      stateFor(ctx);
      const rec = opLog.get(operationId);
      if (rec && rec.profileId !== ctx.profileId) throw new ProfileAccessError("operation belongs to another profile");
      const set = observers.get(operationId) ?? new Set();
      set.add(listener);
      observers.set(operationId, set);
      if (rec) listener(rec.outcome);
      return () => { set.delete(listener); };
    },

    query: <Q extends CoreQuery>(q: Q) => settle(() => runQuery(q)),

    subscribe<Q extends CoreQuery>(selector: Q, listener: (r: QueryResult<Q>) => void): Unsubscribe {
      if (selector.kind !== "GetProfileList") stateFor(selector.ctx);
      const entry = { selector, listener: listener as (r: never) => void };
      subscribers.add(entry);
      return () => { subscribers.delete(entry); };
    },

    pendingOperations: (ctx) => settle((): readonly PendingOperationView[] => {
      stateFor(ctx);
      return [...opLog.values()]
        .filter((r) => r.profileId === ctx.profileId)
        .map((r) => ({ operationId: r.operationId, intentKind: r.intent.kind, outcome: r.outcome }));
    }),
  };
}
