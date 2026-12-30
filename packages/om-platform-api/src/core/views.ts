import type { ConversationId, MessageId, OperationId, PersonId, ProfileId } from "./ids";
import type { CoreIntentKind } from "./intents";
import type { OutcomeClass, RejectReason } from "./outcome";

export type DeliveryState =
  | { readonly state: "pending_network" }
  | { readonly state: "pending_reconciliation" }
  /** Written while the contact is recovering their account: kept on this device, sent once their new device is confirmed (ADR-0190 section 5, D131). */
  | { readonly state: "waiting_for_peer_recovery" }
  | { readonly state: "sent" }
  | { readonly state: "delivered" }
  /** Only while read receipts are on here, and the other person sends them too (ADR-0388). */
  | { readonly state: "read" }
  | { readonly state: "rejected"; readonly reason: RejectReason };

/** `available` is false at the stronger protection levels, which send no receipts at all (ADR-0388). */
export interface ReadReceiptsView { readonly on: boolean; readonly available: boolean }
/** Per chat and group, the time of the newest message of theirs that was read on any of this account's devices (ADR-0409). */
export interface SeenMarksView { readonly marks: Readonly<Record<string, number>> }
/** One thing that follows the person to their other devices (ADR-0429). Chats are named by their ids on this device. */
export type SyncedKey =
  | { readonly kind: "mute" | "archive" | "pin" | "draft"; readonly conversationId: ConversationId }
  | { readonly kind: "star"; readonly conversationId: ConversationId; readonly messageId: string }
  /** The account's two choices about forwarding (ADR-0442): value "on" or "off"; unset means on. */
  | { readonly kind: "forwarding"; readonly name: "showSender" | "allowMyName" }
  /** A group topic followed or muted (ADR-0434): value "follow" or "mute". */
  | { readonly kind: "topic"; readonly conversationId: ConversationId; readonly topicId: string }
  | { readonly kind: "folder"; readonly folderId: string }
  | { readonly kind: "folderChat"; readonly folderId: string; readonly conversationId: ConversationId }
  | { readonly kind: "look"; readonly name: "appearance" | "wallpaper" };
/** `value` null: cleared. `version` names what the change had seen; hand it back as `base` when changing a draft. */
export interface SyncedEntry { readonly key: SyncedKey; readonly value: string | null; readonly version: string }
export interface SyncedView { readonly entries: readonly SyncedEntry[] }
export interface PresenceRoute { readonly relay_uri: string; readonly capability: string }
/** ADR-0403. The lists are empty while it is off. */
export interface PresenceView {
  readonly on: boolean;
  readonly available: boolean;
  readonly mailboxes: readonly string[];
  readonly contacts: Readonly<Record<string, readonly PresenceRoute[]>>;
}

/** Machine reason codes only; the UI owns all copy. */
export type SecurityNoticeCode = "safety_number_changed" | "device_added" | "unverified_contact" | "session_reset" | "integrity_failure" | "message_not_recovered";
export interface SecurityNotice { readonly code: SecurityNoticeCode; readonly subject?: PersonId }

export interface PersonSummary { readonly id: PersonId; readonly displayName: string; readonly blocked: boolean }
/**
 * `unverified`: the requester's intro key is not bound to any account yet, so `displayName` is a label the requester
 * chose for itself. `bound`: an IntroIdentityBinding verified. A pending request is always `unverified` (ADR-0181).
 */
export type VerificationCode = "unverified" | "bound";
export interface IntroductionRequest {
  readonly id: string; readonly from: PersonId; readonly displayName: string; readonly verification: VerificationCode;
  /** True when it came through your public address, which anyone who knows it can use; else through an invite link you made. */
  readonly viaAddress?: boolean;
  /** The request came through this person's contact card, which a contact passed on (ADR-0401). */
  readonly viaContactCard?: boolean;
  /** The contact who shared that card and signed that they introduced this person, by the name you show them (ADR-0435). Set only when it checked out. */
  readonly introducedBy?: string;
  /** Blocked while pending (ADR-0362): not waiting for an answer, and can be unblocked until it expires. */
  readonly blocked?: boolean;
}
/** Whether first-contact requests from strangers are being dropped (a machine flag; the UI owns the notice copy). */
export interface IntroductionLoad { readonly throttled: boolean; readonly dropped: number }
/** A Core-issued, single-use confirmation nonce (UI-11); read once after `IssueConfirmation`. */
export interface ConfirmationView { readonly nonce: string; readonly expiresAt: number }
export interface ProfileSummary { readonly id: ProfileId; readonly label: string }

/**
 * Where a relationship is in first contact. `accepted_unbound`: accepted, but both IntroIdentityBindings have not
 * verified, so the contact is unverified and nothing can be sent. `establishing`: both verified, session being set up.
 * `restored`: history brought back from a backup file (ADR-0184): read-only, it has no connection to send or receive on.
 */
export type RelationshipStateCode = "awaiting_acceptance" | "accepted_unbound" | "establishing" | "active" | "restored";

export interface ConversationSummary {
  readonly id: ConversationId;
  readonly personId: PersonId;
  /** The name the contact chose for itself: the original, never replaced by `nickname`. */
  readonly displayName: string;
  /** The name this device's person gave the contact (ADR-0196): local, never sent. Shown instead of `displayName`; absent when none. */
  readonly nickname?: string;
  /** Omitted when there is no established, unblocked contact. */
  readonly allowCalls?: boolean;
  /** The disappearing-messages timer in seconds, 0 for off (ADR-0318); omitted where it cannot be set. */
  readonly disappearAfterS?: number;
  readonly lastMessageAt: number | null;
  /** Where a chat without a message belongs in the list: when it came here. Absent once there is a message, and never shown. */
  readonly addedAt?: number;
  readonly notices: readonly SecurityNotice[];
  readonly relationship: RelationshipStateCode;
  /** Hex of the contact's account once bound; absent before that and for restored history. Two entries with the same account are one person. */
  readonly peerAccount?: string;
  readonly relinkedFrom?: ConversationId;
  /** The recovery of this person's account this device is tracking (ADR-0190 section 4); absent when there is none. */
  readonly peerRecovery?: PeerRecoveryView;
  /** The contact closed their identity (ADR-0294, verified by Core): nothing more can be sent. Absent when false. */
  readonly closed?: boolean;
  /** This profile blocked the contact (ADR-0319): their messages are dropped and nothing can be sent until UnblockPerson. Absent when false. */
  readonly blocked?: boolean;
  /** Added without asking, through an invite set to do that (ADR-0361). Absent when false. */
  readonly joinedByInvite?: boolean;
  /** Every way to reach this contact has ended: only a new invitation brings the chat back (ADR-0352). */
  readonly lost?: boolean;
  /** This person lets contacts share their card, and it can be sent on (ADR-0401). */
  readonly shareableContact?: boolean;
  /** Changes whenever the contact's profile photo changes (ADR-0357); absent when there is none. Read it with GetPhoto. */
  readonly photoTag?: string;
  /** Agents that can read this chat (ADR-0421), for chat info; absent when none on either side. Only in GetConversationView. */
  readonly agents?: ChatAgentsView;
  /** Live locations this device is sharing here (ADR-0405); absent when none. */
  readonly liveShares?: readonly LiveShareView[];
  /** Statuses in this chat, theirs and ours (ADR-0405); they are not in the timeline. Absent when none. */
  readonly statuses?: readonly StatusView[];
}

/** What an agent may do in one chat; each includes the ones before it. `ask`: the person approves each exact message. */
export type AgentAccess = "read" | "draft" | "ask" | "send";
export interface ChatAgentsView { readonly yours?: AgentAccess; readonly theirs?: AgentAccess }
export interface AgentsView {
  /** This device may connect an agent: it is a current main device. */
  readonly canConnect: boolean;
  readonly mine?: AgentView;
  readonly others: readonly RemoteAgentView[];
}
export interface AgentView { readonly name: string; readonly connectedAt: number; readonly expiresAt: number; readonly chats: readonly AgentChatView[]; /** Contacts see a mark on what it sends by itself. */ readonly marked: boolean; /** It has every chat and sends on its own. */ readonly all: boolean }
/** `ready`: the contact has been told, so the chat may be handed to the program. */
export interface AgentChatView { readonly conversationId: ConversationId; readonly access: AgentAccess; readonly ready: boolean }
export interface RemoteAgentView { readonly deviceId: string; readonly deviceLabel: string; readonly name: string; readonly connectedAt: number; readonly expiresAt: number; readonly chats: readonly AgentChatView[]; readonly removing: boolean; readonly all: boolean }

/** Where this device stands on one recovery of a contact's account. `stale` is never shown (the account moved on). */
export type PeerRecoveryState = "waiting" | "ready" | "accepted" | "vetoed" | "declined" | "stale";

/**
 * One tracked recovery of a contact's account, as the conversation header needs it. No digest, epoch, policy text or
 * clock: only whole days left of THIS device's own interval, which a UI shows and never computes (ADR-0190 sections 4, 6).
 */
export interface PeerRecoveryView {
  /** Names the request in `ConfirmPeerRecovery` and `DeclinePeerRecovery` (Details only; never shown as copy). */
  readonly requestId: string;
  readonly state: PeerRecoveryState;
  /** Whole days left (rounded up; 0 once the wait ran). */
  readonly daysLeft: number;
  /** "This isn't them" is offered. */
  readonly canDecline: boolean;
  /** This device's own confirmation is required before the recovery can finish (Hardened and Maximum). */
  readonly needsConfirm: boolean;
  /** The recovering account asked that contacts see a completion notice. */
  readonly notifyOnCompletion: boolean;
}

/** Where an attachment's bytes are. "Stored for later" is a hand-over to a store with a lifetime, not delivery (ADR-0150). */
export type AttachmentState =
  | "uploading" | "stored_for_later" | "remote"
  /** Theirs, offered straight from the sender's device: fetchable only while the sender is online; nothing is stored for later. */
  | "remote_direct"
  /** Ours, too big for the delivery service: waiting to be sent while the other person is online. */
  | "waiting_for_recipient"
  /** Ours: being sent to the other person right now. */
  | "transferring"
  /** Ours: their device says it has it and nothing has checked that yet (ADR-0194). Never shown as delivered. */
  | "peer_says_received"
  /** Ours: their device checked the file and has it (an authenticated receipt). That device only; not a copy kept anywhere else (AT-06). */
  | "delivered_locally"
  /** Ours: they said they had it, the offer lapsed, and it was never confirmed (ADR-0194). */
  | "not_confirmed"
  /** Ours: no longer offered (taken back, or it lapsed unfetched). */
  | "not_offered";

/** How a file may travel, decided before anything is sealed or sent (`PlanAttachment`). `limit` is a byte count. */
export type AttachmentPlanView =
  | { readonly kind: "spool" }
  /** Too big for the delivery service: not sent that way. It can be offered straight to the other person while they are online. `limit`: the largest file the service takes (0: none is set up). */
  | { readonly kind: "offer_direct"; readonly limit: number }
  | { readonly kind: "too_large"; readonly limit: number }
  | { readonly kind: "empty" };

/** One direct offer of this profile (`GetDirectOffers`, newest last). `needsFile` is true after a restart until the host hands the file back; nothing is served meanwhile. */
export interface DirectOfferView {
  readonly conversationId: string;
  readonly messageId: string;
  readonly blobId: string;
  readonly size: number;
  readonly state: AttachmentState;
  /** Wall ms after which the offer lapses. */
  readonly expiresAt: number;
  readonly needsFile: boolean;
}
/** Sender-authored display data (untrusted) except `size`. The store sees `size` plus a fixed 16 bytes: size is not hidden from it. */
export interface AttachmentView {
  readonly index: number;
  readonly blobId: string;
  readonly mediaType: string;
  readonly size: number;
  readonly filename?: string;
  readonly width?: number;
  readonly height?: number;
  readonly durationMs?: number;
  readonly state: AttachmentState;
  /** Wall ms the store keeps our copy until (outgoing only; a display hint). */
  readonly storedUntil?: number;
}
export interface VoiceNoteView { readonly attachmentIndex: number; /** Untrusted hint, 16..256 samples. */ readonly waveform?: readonly number[] }
export interface LocationCardView {
  readonly latE7: number;
  readonly lonE7: number;
  /** The canonical `geo:` token, the same text the message carries. */
  readonly geo: string;
  readonly accuracyM?: number;
  readonly label?: string;
}
/** A location followed for a limited time (ADR-0405). Ended when `point` is absent or `until` has passed. */
export interface LiveLocationView {
  readonly until: number;
  readonly updatedAt: number;
  readonly point?: LocationCardView;
  /** Their delivery service cannot take moves without announcing each one, so none are sent. */
  readonly refused: boolean;
}
/** A live location this device is sharing in a chat (ADR-0405). Past `until` it should be ended. */
export interface LiveShareView { readonly messageId: MessageId; readonly until: number }
/** One status, theirs or our copy to one person (ADR-0405). */
export interface StatusView { readonly messageId: MessageId; readonly outgoing: boolean; readonly text: string; readonly sentAt: number; readonly until: number }
/**
 * A sender-built link card (ADR-0320). Nothing in it was fetched by this device. Every text field is the sender's and untrusted; `host` is read
 * from `url` itself, never from the title.
 */
export interface LinkPreviewView {
  readonly url: string;
  readonly host: string;
  readonly title: string;
  readonly description?: string;
  readonly imageAttachmentIndex?: number;
}
/** Someone's contact card shared into a chat (ADR-0401). `name` is what its subject calls themselves, unchecked. */
export interface ContactCardView { readonly name: string; readonly expiresAt: number; readonly state: "connect" | "requested" | "contact" | "own" | "shared" | "expired"; /** The card says who shared it, and its subject will see that on a request (ADR-0435). */ readonly introduces?: boolean }
export interface ContactSharingView { readonly enabled: boolean }
/** Present only while the message's extensions are valid for the message as it currently reads. */
export interface PresentationView { readonly voiceNote?: VoiceNoteView; readonly locationCard?: LocationCardView; readonly linkPreview?: LinkPreviewView; readonly contactCard?: ContactCardView; readonly videoNote?: { readonly attachmentIndex: number }; readonly liveLocation?: LiveLocationView; /** The attachments are one file of this size, sent in pieces (ADR-0422). */ readonly filePieces?: { readonly size: number }; /** The author marked the message as forwarded (ADR-0440). */ readonly forwarded?: boolean; /** The first author's own name for themselves, as the forwarder wrote it; unchecked (ADR-0442). */ readonly forwardedFrom?: string }
/**
 * The message a reply answers, as this device can show it. The quoted text is read from the local copy when the timeline is built and is never
 * carried in the reply itself (only the EventID is). When the original is missing, deleted or expired, `available` is false and nothing else is set.
 */
export interface ReplyView {
  readonly messageId: MessageId;
  readonly available: boolean;
  /** The original is our own message. */
  readonly outgoing?: boolean;
  /** The start of the original's text, at most 140 characters. Empty for an attachment-only original. */
  readonly preview?: string;
  readonly hasAttachment?: boolean;
}
/** One reaction on a message: how many people have it set (at most two in a one-to-one chat) and whether one of them is you. */
export interface ReactionView { readonly key: string; readonly count: number; readonly mine: boolean }
/** A mention in a message text: a code-point range, the person (hex AccountID) and whether it names us (ADR-0222). */
export interface MentionView { readonly start: number; readonly end: number; readonly accountId: string; readonly me?: boolean }
/** A view-once message (ADR-0400): what it holds, and on the receiving side whether it has been opened. */
export interface ViewOnceView { readonly media: "photo" | "video" | "voice"; readonly opened: boolean }
/** Lines of a message shown as one list item (`om.rich-list.v1`): the first line's index, how many, and its marker. */
export interface ListLine { readonly line: number; readonly lines: number; readonly depth: number; /** Absent for an unordered item. */ readonly ordinal?: number }

interface TimelineExtras { readonly viewOnce?: ViewOnceView; /** Local export classification, when Core holds the original retention basis. */ readonly retention?: "ordinary" | "disappearing" | "view_once"; /** When this device deletes the message, in ms since the epoch (ADR-0318); absent when it does not disappear. */ readonly expiresAt?: number; /** The disappearing timer this message implies, in seconds (ADR-0318 rule 3); absent when it carries none. */ readonly timerS?: number; readonly mentions?: readonly MentionView[]; /** The lines of `text` shown as a list (ADR-0150). */ readonly lists?: readonly ListLine[]; readonly readOnly?: boolean; /** Read from a backup file, so who wrote it is not verified (ADR-0438). Always read-only. */ readonly fromBackup?: boolean; readonly attachments?: readonly AttachmentView[]; readonly presentation?: PresentationView; readonly reply?: ReplyView; readonly reactions?: readonly ReactionView[]; /** An accepted edit replaced the text. */ readonly edited?: boolean; /** An AI agent sent this without its person checking, and it is to be marked (ADR-0421). */ readonly byAgent?: boolean }

export type ConversationTimelineItem =
  | ({ readonly direction: "outgoing"; readonly messageId: MessageId; readonly operationId: OperationId; readonly text: string; readonly sentAt: number; readonly delivery: DeliveryState; /** When this device got the delivery receipt, and the read receipt, in ms since the epoch (ADR-0395); absent when none is kept. */ readonly deliveredAt?: number; readonly readAt?: number } & TimelineExtras)
  | ({ readonly direction: "incoming"; readonly messageId: MessageId; readonly text: string; readonly sentAt: number } & TimelineExtras);

export interface ConversationView {
  readonly summary: ConversationSummary;
  readonly timeline: readonly ConversationTimelineItem[];
  /** This profile's AccountID in an active, bound chat, for private account comparison. */
  readonly ownAccount?: string;
}

/** Advisory contact and progress of an explicitly started invitation after owner recovery. */
export interface ReconnectContactView {
  readonly accountId: string;
  readonly label: string;
  readonly inviteOperationId: OperationId | null;
  readonly invite: InviteView | null;
  readonly canRetry?: boolean;
  readonly conversationId: ConversationId | null;
}

export interface PendingOperationView { readonly operationId: OperationId; readonly intentKind: CoreIntentKind; readonly outcome: OutcomeClass }

/** Display-once secret. Core returns it only until ConfirmRecoveryKeyStored; UI must never persist or log it. */
export interface RecoveryKeyView {
  readonly keyOperationId: OperationId;
  readonly groups: readonly string[];
  /** The key sheet text (ADR-0200: the key with its place) when this account has a recovery place; absent when the key is shown alone. */
  readonly sheet?: string;
  /** The second written code, "Relationship code (contacts only)" (ADR-0443): made under Maximum Privacy. */
  readonly relationshipSheet?: string;
  /** The first code is confirmed; the second is what is left. */
  readonly safetyConfirmed?: boolean;
}
export interface InviteView { readonly operationId: OperationId; readonly link: string; readonly expiresAt: number }

/**
 * A published address (ADR-0290). `wellKnown` is set when the domain is not the Home's own: the JSON line the domain must
 * serve at `https://<domain>/.well-known/om` before anyone can find the address. `renewsBy` is when the app renews the
 * address's ticket (it must run at least once before then).
 */
export interface AddressView {
  readonly operationId: OperationId;
  readonly address: string;
  readonly directory: string;
  readonly wellKnown?: string;
  readonly renewsBy: number;
}
/** A finished lookup, shown before any request is sent. `label` is a self-chosen name, never verified. */
export interface AddressLookupView {
  readonly operationId: OperationId;
  readonly address: string;
  readonly label: string;
  readonly introService: string;
  /** The address answered with another key than the last time this profile wrote to it. */
  readonly keyChanged: boolean;
  /** An address this profile wrote to that looks the same. */
  readonly looksLike?: string;
}
export type AddressErrorCode =
  | "empty" | "no_domain" | "name_too_long" | "name_character" | "name_shape" | "mixed_script" | "domain_shape" | "domain_not_ascii";
/** An address as typed: its canonical form, or why it cannot be one. Checked locally; nothing is sent. */
export interface AddressCheckView { readonly address?: string; readonly error?: AddressErrorCode }

/** Machine codes only (who can see what at this Home tier); the UI owns the wording. */
export type HomeObserverCode = "sponsor_sees_metadata" | "host_sees_metadata" | "host_sees_ciphertext" | "no_third_party";
export type ClientOriginChoiceCode = "default_origin" | "independent_origin_available" | "independent_origin_active";
export interface HomeSummary {
  /** `T0`, `T1`, `T2`, ... */
  readonly tier: string;
  readonly observers: readonly HomeObserverCode[];
  readonly migrationAvailable: boolean;
  readonly clientOriginChoice: readonly ClientOriginChoiceCode[];
}


export type CallState = "incoming" | "starting" | "ringing" | "connecting" | "active" | "reconnecting" | "ending" | "ended" | "failed";
export type CallReason = "busy" | "declined" | "answered_elsewhere" | "timeout" | "failed" | "hangup" | "canceled";
export type CallRoute = "lan_direct" | "direct" | "relay";

export interface CallView {
  readonly callSessionId: string;
  readonly conversationId: ConversationId;
  readonly media: "audio" | "video";
  readonly state: CallState;
  readonly outgoing: boolean;
  readonly ringDeadlineMs: number | null;
  readonly reason: CallReason | null;
  readonly localMediaFlags: number;
  readonly peerMediaFlags: number;
  readonly route: CallRoute | null;
  /** The callee's answer is not known to have reached the Home yet: show "still trying", never a refusal (ADR-0228 s3). */
  readonly deliveryUnsure: boolean;
  /** Rises when Core starts another ICE restart for this call; the host answers it with a new restart description (ADR-0228 s2). */
  readonly restartAttempt: number;
  /** The next moment Core needs a call tick, or null (ring, connecting or restart deadline, deposit retry). */
  readonly wakeAtMs: number | null;
}

export interface CallNotice {
  readonly callSessionId: string;
  readonly conversationId: ConversationId;
  readonly reason: CallReason;
  readonly atMs: number;
  readonly folded: boolean;
}

/**
 * The report built from picked messages (ADR-0436; `spec/protocol/evidence-package.logical.schema.json`). Core reads it from
 * what this device shows. Nothing in it is signed and nothing is sent: the person saves or shares it where they choose.
 */
export interface EvidencePackage {
  readonly version: 1;
  readonly package_id: string;
  readonly created_at: string;
  /** The first item is the conversation; the rest are the picked messages in the order of the chat. */
  readonly items: readonly EvidenceItem[];
  readonly signatures: readonly never[];
  /** The reporter's own words, and what the report cannot show; added by the screen. */
  readonly reporter_statement?: string;
  readonly privacy_note?: string;
}
export type EvidenceItem =
  | { readonly kind: "conversation"; readonly payload: EvidenceConversation; readonly verification_context: EvidenceBasis }
  | { readonly kind: "message"; readonly payload: EvidenceMessage; readonly verification_context: EvidenceBasis };
export interface EvidenceBasis { readonly basis: "held_by_reporter"; readonly independently_verifiable: false }
export interface EvidenceConversation { readonly type: "direct" | "group"; readonly name: string; readonly other_account?: string }
export interface EvidenceMessage {
  readonly id: string;
  readonly from_me: boolean;
  readonly from_name?: string;
  readonly from_account?: string;
  readonly from_device?: string;
  readonly sent_at: string;
  readonly text: string;
  readonly edited?: true;
  readonly sent_by_agent?: true;
  readonly not_sent?: true;
  readonly reply_to?: string;
  readonly voice_note?: true;
  readonly video_note?: true;
  readonly location?: { readonly geo: string; readonly label?: string | null };
  readonly shared_contact?: string;
  readonly link?: { readonly url: string; readonly title: string };
  readonly poll_options?: readonly string[];
  readonly attachments?: readonly { readonly name?: string | null; readonly media_type: string; readonly size: number }[];
}
/** A file of a picked message: fetched only if the person asks to include the files. */
export interface EvidenceFile {
  /** The index in `items` of its message. */
  readonly item: number;
  readonly messageId: MessageId;
  readonly index: number;
  /** More than 1 when the file was sent in pieces (ADR-0422): attachments `index` onwards, joined. */
  readonly count: number;
  readonly name?: string | null;
  readonly mediaType: string;
  readonly size: number;
}
export interface EvidenceView {
  readonly package: EvidencePackage;
  readonly files: readonly EvidenceFile[];
  /** How many of the picked messages disappear, whether or not they are included. */
  readonly disappearing: number;
  readonly leftOut: { readonly viewOnce: number; readonly disappearing: number; readonly unclassified: number; readonly unavailable: number };
}
