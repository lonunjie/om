import type { ExpressiveTarget } from "./expressive";
import type { AgentAccess } from "./views";
import type { RecoveryCustodianCode, RecoveryScope } from "./devices";
import type { ConversationId, DeviceId, MessageId, OperationId, PersonId, ProfileExecutionContext, ProfileId, Brand } from "./ids";
import type { SyncedKey } from "./views";

/**
 * Proof of an explicit user confirmation: a single-use nonce that Core issued (`IssueConfirmation`) for exactly one
 * destructive intent kind and target in this profile, and that expires. The Action Registry only requests one for a
 * direct user action. Core answers `Rejected(unauthorized)` for anything else (UI-11, ADR-0181).
 */
export type ConfirmationToken = Brand<{ readonly nonce: string }, "ConfirmationToken">;

export type PrivacyPolicyLevel = "recommended" | "hardened" | "maximum" | "custom";

interface IntentBase {
  readonly ctx: ProfileExecutionContext;
  /** Idempotency key: re-dispatching the same id never creates a second semantic operation. */
  readonly operationId: OperationId;
}

/** What is composed: the text, and optionally the message of the same conversation it replies to (`reply_to`). */
/** `topicId` is the group topic it is sent in (ADR-0412); a 1:1 chat ignores it. */
export interface Draft { readonly text: string; readonly replyTo?: MessageId; readonly topicId?: string; readonly threadRootId?: string }
export interface SendMessage extends IntentBase { readonly kind: "SendMessage"; readonly conversationId: ConversationId; readonly draft: Draft }
/** A mention in `draft.text`: the code-point range `[start, end)` that is the label (with its `@`) and the person's AccountID (hex). */
export interface MentionInput { readonly start: number; readonly end: number; readonly accountId: string }
/** A text message with mentions (ADR-0222). Otherwise as `SendMessage`. */
/** The preview the sender's own device built for a link in the draft (ADR-0320); Core checks and bounds every field. */
export interface LinkPreviewInput { readonly url: string; readonly title: string; readonly description?: string }
/** A text message carrying a sender-built link preview, sealed inside it (ADR-0320). Refused in a disappearing chat or when the text lacks the URL. */
export interface SendMessageWithLinkPreview extends IntentBase {
  readonly kind: "SendMessageWithLinkPreview"; readonly conversationId: ConversationId; readonly draft: Draft; readonly mentions?: readonly MentionInput[];
  readonly linkPreview: LinkPreviewInput;
}
export interface SendMessageMentioning extends IntentBase { readonly kind: "SendMessageMentioning"; readonly conversationId: ConversationId; readonly draft: Draft; readonly mentions: readonly MentionInput[] }
/**
 * Drop messages from this device only ("delete for me"): nothing is sent and the others keep theirs. One still on its way
 * out, or a live location still being shared, is refused (`conflict`). Either kind of conversation.
 */
export interface DeleteForMe extends IntentBase { readonly kind: "DeleteForMe"; readonly conversationId: ConversationId; readonly messageIds: readonly MessageId[] }
/** Every message of a conversation, from this device only; what is still on its way out stays. */
export interface ClearChat extends IntentBase { readonly kind: "ClearChat"; readonly conversationId: ConversationId }
/**
 * Delete a contact (ADR-0476): the person and the chat leave this device and the account's other devices. The contact is
 * not told. Not a block: what they write afterwards shows as a message request. A blocked contact is refused (`conflict`).
 */
export interface DeleteContact extends IntentBase { readonly kind: "DeleteContact"; readonly conversationId: ConversationId }
/**
 * Forward one message into another chat (MESSENGER_BASELINE_V1 "Forwarding and provenance"): Core sends a new message of
 * ours there with the source's words and files (no reply link, no mention set, nothing naming the source chat or author).
 * A source with files needs `attachments`: one blob id from `AttachmentApi.prepareForward` per file, in the source's order
 * (ADR-0410). A message with a place, card, sticker or poll, or one that disappears, is refused (`invalid`). Either
 * conversation may be a group.
 */
export interface ForwardMessage extends IntentBase { readonly kind: "ForwardMessage"; readonly sourceConversationId: ConversationId; readonly messageId: MessageId; readonly conversationId: ConversationId; readonly attachments?: readonly string[]; /** Say on the new message that it was forwarded, and from whom (ADR-0440, ADR-0442). The screen starts it from the account's setting. */ readonly marked?: boolean }
/** Files the host prepared with `AttachmentApi.prepare` (optionally with text). Each is uploaded first; the message goes out once every one is stored. `conversationId` may be a group (ADR-0368). */
export interface SendAttachments extends IntentBase {
  readonly kind: "SendAttachments";
  readonly conversationId: ConversationId;
  readonly draft: Draft;
  readonly attachments: readonly { readonly blobId: string; readonly voiceNote?: { readonly waveform?: string }; /** A video recorded as a video message (ADR-0402). */ readonly videoNote?: boolean; /** One piece of a large file (ADR-0422). */ readonly piece?: boolean }[];
}
/** One picture, video or voice note the other person can open once, in a 1:1 chat (ADR-0400). */
export interface SendViewOnce extends IntentBase {
  readonly kind: "SendViewOnce";
  readonly conversationId: ConversationId;
  readonly attachments: readonly { readonly blobId: string }[];
}
/** The person opened a view-once message: its key is forgotten here and on their other devices. */
export interface ConsumeViewOnce extends IntentBase { readonly kind: "ConsumeViewOnce"; readonly conversationId: ConversationId; readonly messageId: MessageId }
/**
 * A file too big for the delivery service, offered to be sent while the other person is online. The files were prepared with
 * `AttachmentApi.prepareDirect`. The message goes out at once; only the file waits.
 */
export interface SendAttachmentsDirect extends IntentBase {
  readonly kind: "SendAttachmentsDirect";
  readonly conversationId: ConversationId;
  readonly draft: Draft;
  readonly attachments: readonly { readonly blobId: string; readonly voiceNote?: { readonly waveform?: string }; /** A video recorded as a video message (ADR-0402). */ readonly videoNote?: boolean; /** One piece of a large file (ADR-0422). */ readonly piece?: boolean }[];
}
/** Take a direct offer back: nothing is served any more. The message stays and says the file was taken back. */
export interface WithdrawDirectOffer extends IntentBase { readonly kind: "WithdrawDirectOffer"; readonly messageId: MessageId }
/** One-shot static location (`om.location-card.v1`). Never live location. E7 = degrees times ten million. */
export interface SendLocation extends IntentBase {
  readonly kind: "SendLocation";
  readonly conversationId: ConversationId;
  readonly latE7: number;
  readonly lonE7: number;
  readonly accuracyM?: number;
  readonly label?: string;
  readonly note?: string;
}
/** Add or remove your reaction (a Unicode token, 1 to 64 bytes) on a message of the conversation. Per person, message and key; the latest wins on every device. */
export interface SetReaction extends IntentBase { readonly kind: "SetReaction"; readonly conversationId: ConversationId; readonly messageId: MessageId; readonly reaction: string; readonly present: boolean }
/** Replace the text of one of your own messages (`message.edit`). Text only: a photo or file is never replaced. */
export interface EditMessage extends IntentBase { readonly kind: "EditMessage"; readonly conversationId: ConversationId; readonly messageId: MessageId; readonly text: string }
/** Delete one of your own messages for everyone in the conversation (`message.delete`). Does not promise a copy already read is gone. */
export interface DeleteMessage extends IntentBase { readonly kind: "DeleteMessage"; readonly conversationId: ConversationId; readonly messageId: MessageId }
export interface RetryDelivery extends IntentBase { readonly kind: "RetryDelivery"; readonly messageId: MessageId }
export interface SwitchIdentityProfile extends IntentBase { readonly kind: "SwitchIdentityProfile"; readonly targetProfileId: ProfileId }
export interface AcceptIntroduction extends IntentBase { readonly kind: "AcceptIntroduction"; readonly requestId: string }
export interface BlockPerson extends IntentBase { readonly kind: "BlockPerson"; readonly personId: PersonId; readonly scope: "local" | "provider"; readonly confirmation: ConfirmationToken }
/** Unblock an established contact this profile blocked (ADR-0319). Their new messages show again and sending works; what they sent while blocked stays gone. Not destructive: no confirmation. */
export interface UnblockPerson extends IntentBase { readonly kind: "UnblockPerson"; readonly personId: PersonId }
/** Send the contact card `personId` shares into the chat `conversationId` (ADR-0401). Only scope "full" is built. */
export interface ShareContact extends IntentBase { readonly kind: "ShareContact"; readonly personId: PersonId; readonly scope: "name_only" | "full"; readonly conversationId: ConversationId; /** ADR-0435: also sign that you introduced them, which the card's subject sees. */ readonly introduce?: boolean }
/** Let contacts share this person's card, or stop (ADR-0401). Off by default. */
export interface SetContactSharing extends IntentBase { readonly kind: "SetContactSharing"; readonly enabled: boolean }
/** The person pressed Connect on a shared contact card (ADR-0401). */
export interface ConnectContactCard extends IntentBase { readonly kind: "ConnectContactCard"; readonly conversationId: ConversationId; readonly messageId: MessageId }
export interface SuspendDevice extends IntentBase { readonly kind: "SuspendDevice"; readonly deviceId: DeviceId; readonly confirmation: ConfirmationToken }
export interface ChangePrivacyPolicy extends IntentBase { readonly kind: "ChangePrivacyPolicy"; readonly policy: PrivacyPolicyLevel; readonly confirmation: ConfirmationToken }
export interface ClearAdaptiveNavigation extends IntentBase { readonly kind: "ClearAdaptiveNavigation" }
export interface OpenOmnibarResult extends IntentBase { readonly kind: "OpenOmnibarResult"; readonly resultId: string }
export interface ShareStaticLocation extends IntentBase { readonly kind: "ShareStaticLocation"; readonly conversationId: ConversationId; readonly locationCardId: string }
export interface RevokeInvite extends IntentBase { readonly kind: "RevokeInvite"; readonly inviteId: string }
export interface StartCall extends IntentBase { readonly kind: "StartCall"; readonly target: PersonId; readonly media: "audio" | "video"; readonly sdp?: readonly number[] }
export interface AcceptCall extends IntentBase { readonly kind: "AcceptCall"; readonly callSessionId: string; readonly sdp: readonly number[]; readonly mediaFlags: number }
export interface DeclineCall extends IntentBase { readonly kind: "DeclineCall"; readonly callSessionId: string }
export interface EndCall extends IntentBase { readonly kind: "EndCall"; readonly callSessionId: string }
export interface UpdateCallIce extends IntentBase { readonly kind: "UpdateCallIce"; readonly callSessionId: string; readonly sdp: readonly number[] }
export interface SetCallMedia extends IntentBase { readonly kind: "SetCallMedia"; readonly callSessionId: string; readonly mediaFlags: number }
export interface SetContactAllowCalls extends IntentBase { readonly kind: "SetContactAllowCalls"; readonly conversationId: ConversationId; readonly allowed: boolean }
/** A 1:1 chat's disappearing timer in seconds, 0 for off (ADR-0318). */
export interface SetDisappearingTimer extends IntentBase { readonly kind: "SetDisappearingTimer"; readonly conversationId: ConversationId; readonly seconds: number }
/** Read receipts on this device, both ways: off means none is sent and none is shown (ADR-0388). */
export interface SetReadReceipts extends IntentBase { readonly kind: "SetReadReceipts"; readonly on: boolean }
/** Online and last seen on this device, both ways (ADR-0403). */
export interface SetPresence extends IntentBase { readonly kind: "SetPresence"; readonly on: boolean }
/** The person has this chat open in front of them. Does nothing while read receipts are off. */
export interface MarkConversationSeen extends IntentBase { readonly kind: "MarkConversationSeen"; readonly conversationId: ConversationId }
/** Something that follows the person changed here (ADR-0429). No value clears it. */
export interface SyncedChange { readonly key: SyncedKey; readonly value?: string | null; readonly base?: string }
export interface SetSynced extends IntentBase { readonly kind: "SetSynced"; readonly changes: readonly SyncedChange[] }
export interface PinNavigationTarget extends IntentBase { readonly kind: "PinNavigationTarget"; readonly targetId: string }
export interface RestoreHistory extends IntentBase { readonly kind: "RestoreHistory"; readonly source: "linked_device" | "encrypted_backup" }

export interface CreateIdentityProfile extends IntentBase { readonly kind: "CreateIdentityProfile"; readonly label: string }
/** `keyOperationId` is the CreateIdentityProfile operation whose RecoveryKeyView the user confirmed. */
export interface ConfirmRecoveryKeyStored extends IntentBase { readonly kind: "ConfirmRecoveryKeyStored"; readonly keyOperationId: OperationId }
/** Asks Core for a confirmation nonce bound to a destructive intent `intentKind` and its `target` (see `confirmationTarget`). */
export interface IssueConfirmation extends IntentBase { readonly kind: "IssueConfirmation"; readonly intentKind: DestructiveIntentKind; readonly target: string }
export interface CreateInvite extends IntentBase { readonly kind: "CreateInvite" }
/** Add whoever uses that invite first without asking again, for 24 hours from its making (ADR-0361). */
export interface SetInviteAutoAccept extends IntentBase { readonly kind: "SetInviteAutoAccept"; readonly inviteOperationId: OperationId; readonly enabled: boolean }
export interface ReconnectContact extends IntentBase { readonly kind: "ReconnectContact"; readonly accountId: string }
export interface AcceptInvitation extends IntentBase { readonly kind: "AcceptInvitation"; readonly link: string }
/** Publish `name@domain` (ADR-0290); `domain` defaults to the Home's own host. Take it down with RevokeInvite on this operation. */
export interface PublishAddress extends IntentBase { readonly kind: "PublishAddress"; readonly name: string; readonly domain?: string }
/** Look an address up: the domain's well-known document, then the directory it names. Sends nothing to the person found. */
export interface FindAddress extends IntentBase { readonly kind: "FindAddress"; readonly address: string }
/** Send a contact request to a finished lookup, after the person saw it. */
export interface RequestContactByAddress extends IntentBase { readonly kind: "RequestContactByAddress"; readonly lookupOperationId: OperationId }

// Device linking (NoSilentLink): the new device offers, the existing device opens the offer, sees who is asking and the
// shared code, then explicitly approves or rejects. There is no field or intent for a link without enrollment notice.
/** New device: create a short-lived link offer to show as a QR code or link. */
export interface OfferDeviceLink extends IntentBase { readonly kind: "OfferDeviceLink" }
/** New device: open a scanned/pasted `om:link/` offer. Produces a LinkRequestView; links nothing by itself. `admissionHash` (64 lowercase hex): the hash of an admission secret this device made, so that it can use the Beacon the link names (ADR-0377). */
export interface RequestDeviceLink extends IntentBase { readonly kind: "RequestDeviceLink"; readonly link: string; readonly admissionHash?: string }
/** Existing device: explicit approval after the user compared the verification code. Core may still need authorization. */
export interface ApproveDeviceLink extends IntentBase { readonly kind: "ApproveDeviceLink"; readonly requestId: string; readonly confirmation: ConfirmationToken }
export interface RejectDeviceLink extends IntentBase { readonly kind: "RejectDeviceLink"; readonly requestId: string }
/** Try again now to tell a device about the devices added to the account (ADR-0193). Removal reuses `RevokeDevice`. */
export interface RetryDeviceNotice extends IntentBase { readonly kind: "RetryDeviceNotice"; readonly deviceId: DeviceId }
/** "Only add a device when all my other devices can be told right away": device-local, off by default (ADR-0193 section 8). */
export interface SetStrictDeviceNotice extends IntentBase { readonly kind: "SetStrictDeviceNotice"; readonly enabled: boolean }
/** Permanent removal (Stage B), distinct from SuspendDevice. May need authorization; terminal for that DeviceID. */
/** A name for a contact that only this device's person sees (ADR-0196). Empty or absent clears it. Local: never sent to the contact, a group or a relay. */
export interface SetContactNickname extends IntentBase { readonly kind: "SetContactNickname"; readonly conversationId: ConversationId; readonly nickname?: string }
/** This person's own profile photo (ADR-0357): both fields set it (hex of a WebP, JPEG or PNG of at most 32 KiB, resized and stripped of metadata on the device), neither removes it. Sent only to contacts, inside their 1:1 sessions. */
export interface SetProfilePhoto extends IntentBase { readonly kind: "SetProfilePhoto"; readonly mediaType?: string; readonly data?: string }
export interface RevokeDevice extends IntentBase { readonly kind: "RevokeDevice"; readonly deviceId: DeviceId; readonly confirmation: ConfirmationToken }
export interface StartRecovery extends IntentBase { readonly kind: "StartRecovery"; readonly scope: RecoveryScope; readonly custodian: RecoveryCustodianCode; readonly confirmation: ConfirmationToken }
/** Stops an in-progress recovery: a veto for one started elsewhere, a cancel for one started here. Timing is Core's. */
export interface VetoRecovery extends IntentBase { readonly kind: "VetoRecovery"; readonly requestId: string; readonly confirmation: ConfirmationToken }

/** "That was me" on an incoming recovery: this controller co-signs the recovering device's successor, completing it at once. */
export interface ConfirmRecovery extends IntentBase { readonly kind: "ConfirmRecovery"; readonly requestId: string; readonly confirmation: ConfirmationToken }

/** "This isn't them" on a contact's recovery of their account (ADR-0190 section 4): ends that request for this contact only, tells no one. `requestId` is `PeerRecoveryView.requestId`. */
export interface DeclinePeerRecovery extends IntentBase { readonly kind: "DeclinePeerRecovery"; readonly conversationId: ConversationId; readonly requestId: string; readonly confirmation: ConfirmationToken }
/** "Yes, it's them" once the wait is over; Hardened and Maximum need it before the contact accepts. */
export interface ConfirmPeerRecovery extends IntentBase { readonly kind: "ConfirmPeerRecovery"; readonly conversationId: ConversationId; readonly requestId: string; readonly confirmation: ConfirmationToken }

/**
 * On a profile with no device and no account: the key sheet (ADR-0200: any text form or the QR payload; it names where the account is
 * saved) or the older key-only text. A key-only entry says where through `place` (a place-only string) or, as before, `home`, which names
 * no scope and so only keeps the entry. Core keeps the key and the place in the restricted recovery state and asks the Home for the
 * account's record; it grants no authority and sends nothing else.
 */
export interface BeginRecovery extends IntentBase { readonly kind: "BeginRecovery"; readonly recoveryKey: string; readonly home?: string; readonly place?: string; readonly relationshipCode?: string }
/** The second written code of the same pair is saved too (ADR-0443): only then is the pair in force. */
export interface ConfirmRelationshipCodeStored extends IntentBase { readonly kind: "ConfirmRelationshipCodeStored"; readonly keyOperationId: OperationId }
/** Type the Relationship code of the entered safety code, during a recovery or while restored contacts are still sealed (ADR-0443). */
export interface AddRelationshipCode extends IntentBase { readonly kind: "AddRelationshipCode"; readonly code: string }

/** On a recovering device whose record was found: ask for the account back (ADR-0202). Explicit user action only; it grants nothing until the device's own interval, the checks and the owner's own checkpoint all hold. */
export interface RequestRecovery extends IntentBase { readonly kind: "RequestRecovery" }
/** Close this device's own recovery attempt. */
export interface CancelRecovery extends IntentBase { readonly kind: "CancelRecovery" }
/** Forget the local record floors of the named cancelled attempt. */
export interface ForgetRecoveryAttempt extends IntentBase { readonly kind: "ForgetRecoveryAttempt"; readonly recoveryOperationId: OperationId; readonly confirmation: ConfirmationToken }
/** Close this identity for good (ADR-0294): Core signs its AccountRetirement and tells every contact; nothing works after. `accountId` is the identity's own AccountID hex, the confirmation's target. */
export interface CloseIdentity extends IntentBase { readonly kind: "CloseIdentity"; readonly accountId: string; readonly confirmation: ConfirmationToken }
/** Ask again now: re-read the record (before an attempt) or the Homes' boards and record (during one). */
export interface CheckRecoveryAgain extends IntentBase { readonly kind: "CheckRecoveryAgain" }
/** Deliver the same waiting request again. */
export interface ResendRecoveryRequest extends IntentBase { readonly kind: "ResendRecoveryRequest" }

/** On a surviving controller (a live control device): open a short, single-use recovery approval exchange (ADR-0203). It shows a private `om:recover-approve/` link or QR for the restricted device; the person then confirms the exact request with `ConfirmRecovery`. */
export interface OfferRecoveryApproval extends IntentBase { readonly kind: "OfferRecoveryApproval" }
/** A controller device makes a new recovery key (ADR-0205): shown once under this operation id; nothing changes until `ConfirmRecoveryKeyStored` names it. */
export interface ReplaceRecoveryKey extends IntentBase { readonly kind: "ReplaceRecoveryKey" }
/** Try again now to save the recovery record, or to read it on a device that does not write it (ADR-0375). */
export interface RetryRecoveryRecord extends IntentBase { readonly kind: "RetryRecoveryRecord" }
/** On the restricted device with its request waiting: send that exact request to the controller whose `om:recover-approve/` link it was given. An enrollment link is refused. */
export interface JoinRecoveryApproval extends IntentBase { readonly kind: "JoinRecoveryApproval"; readonly link: string }

/** Connect the person's own AI agent to this device, or rename it and move its end (ADR-0421). Main devices only; `expiresAt` is Unix ms, at most 366 days ahead. A new connection gets no chat. */
export interface ConnectAgent extends IntentBase { readonly kind: "ConnectAgent"; readonly name: string; readonly expiresAt: number }
/** What the agent connected here may do in one one-to-one chat; absent takes it away. */
export interface SetAgentChat extends IntentBase { readonly kind: "SetAgentChat"; readonly conversationId: ConversationId; readonly access?: AgentAccess }
/** Remove the agent connected here, or with `deviceId` the one connected on another of the person's devices. */
export interface RemoveAgent extends IntentBase { readonly kind: "RemoveAgent"; readonly deviceId?: DeviceId }
/** Whether contacts see a mark on what the agent sends by itself. */
export interface SetAgentMark extends IntentBase { readonly kind: "SetAgentMark"; readonly on: boolean }
/** Every chat, groups and later ones too, sending on its own. The client warns first. */
export interface SetAgentAll extends IntentBase { readonly kind: "SetAgentAll"; readonly on: boolean }
/** A message the agent sends by itself, in a chat it may send in. It is authored by the agent, never by the person. */
export interface SendAgentMessage extends IntentBase { readonly kind: "SendAgentMessage"; readonly conversationId: ConversationId; readonly text: string }
export interface OfferControllerChange extends IntentBase { readonly kind: "OfferControllerChange"; readonly deviceId: DeviceId; readonly remove: boolean }
export interface JoinControllerChange extends IntentBase { readonly kind: "JoinControllerChange"; readonly link: string }
export interface ConfirmControllerChange extends IntentBase { readonly kind: "ConfirmControllerChange"; readonly requestId: string; readonly confirmation: ConfirmationToken }
export interface CancelControllerChange extends IntentBase { readonly kind: "CancelControllerChange"; readonly requestId: string }

export interface SendExpressive extends IntentBase {
  readonly kind: "SendExpressive";
  readonly conversationId: ConversationId;
  readonly target: ExpressiveTarget;
  readonly asset: { readonly source: "prepared"; readonly blobId: string };
  /** The group reply thread a sticker is sent into (ADR-0456). */
  readonly threadRootId?: string;
}

/** Follow our place for a limited time in a one-to-one chat (ADR-0405). `durationS` is 900, 3600 or 28800. */
export interface StartLiveLocation extends IntentBase { readonly kind: "StartLiveLocation"; readonly conversationId: ConversationId; readonly latE7: number; readonly lonE7: number; readonly accuracyM?: number; readonly durationS: number; readonly note?: string }
/** The next place of a live location this device started. Never rings. */
export interface UpdateLiveLocation extends IntentBase { readonly kind: "UpdateLiveLocation"; readonly conversationId: ConversationId; readonly messageId: MessageId; readonly latE7: number; readonly lonE7: number; readonly accuracyM?: number }
/** End a live location; `note` replaces the message's words. */
export interface StopLiveLocation extends IntentBase { readonly kind: "StopLiveLocation"; readonly conversationId: ConversationId; readonly messageId: MessageId; readonly note: string }
/** One person's copy of a status (ADR-0405); `until` is the same for everyone it goes to, at most a day ahead. */
export interface SendStatus extends IntentBase { readonly kind: "SendStatus"; readonly conversationId: ConversationId; readonly text: string; readonly until: number }

export type CoreIntent =
  | ConnectAgent | SetAgentChat | RemoveAgent | SetAgentMark | SetAgentAll | SendAgentMessage | OfferControllerChange | JoinControllerChange | ConfirmControllerChange | CancelControllerChange
  | SendExpressive | SendMessage | SendMessageMentioning | SendMessageWithLinkPreview | ForwardMessage | DeleteForMe | ClearChat | DeleteContact | SendViewOnce | ConsumeViewOnce | SendAttachments | SendAttachmentsDirect | WithdrawDirectOffer | SendLocation | StartLiveLocation | UpdateLiveLocation | StopLiveLocation | SendStatus | SetReaction | EditMessage | DeleteMessage | RetryDelivery | SwitchIdentityProfile | AcceptIntroduction | BlockPerson | UnblockPerson | ShareContact | SetContactSharing | ConnectContactCard
  | SuspendDevice | ChangePrivacyPolicy | ClearAdaptiveNavigation | OpenOmnibarResult | ShareStaticLocation
  | RevokeInvite | StartCall | AcceptCall | DeclineCall | EndCall | UpdateCallIce | SetCallMedia | SetContactAllowCalls | SetDisappearingTimer | SetReadReceipts | SetPresence | MarkConversationSeen | SetSynced | PinNavigationTarget | RestoreHistory
  | CreateIdentityProfile | ConfirmRecoveryKeyStored | IssueConfirmation | CreateInvite | SetInviteAutoAccept | ReconnectContact | AcceptInvitation
  | PublishAddress | FindAddress | RequestContactByAddress
  | OfferDeviceLink | RequestDeviceLink | ApproveDeviceLink | RejectDeviceLink | RetryDeviceNotice | SetStrictDeviceNotice | SetContactNickname | SetProfilePhoto | RevokeDevice | StartRecovery | VetoRecovery | ConfirmRecovery | DeclinePeerRecovery | ConfirmPeerRecovery | BeginRecovery | RequestRecovery | CancelRecovery | ForgetRecoveryAttempt | CloseIdentity | CheckRecoveryAgain | ResendRecoveryRequest | OfferRecoveryApproval | JoinRecoveryApproval | ReplaceRecoveryKey | RetryRecoveryRecord | ConfirmRelationshipCodeStored | AddRelationshipCode;

export type CoreIntentKind = CoreIntent["kind"];

export const INTENT_KINDS: readonly CoreIntentKind[] = [
  "ConnectAgent", "SetAgentChat", "RemoveAgent", "SetAgentMark", "SetAgentAll", "SendAgentMessage", "OfferControllerChange", "JoinControllerChange", "ConfirmControllerChange", "CancelControllerChange",
  "SendExpressive", "SendMessage", "SendMessageMentioning", "SendMessageWithLinkPreview", "ForwardMessage", "DeleteForMe", "ClearChat", "DeleteContact", "SendViewOnce", "ConsumeViewOnce", "SendAttachments", "SendAttachmentsDirect", "WithdrawDirectOffer", "SendLocation", "StartLiveLocation", "UpdateLiveLocation", "StopLiveLocation", "SendStatus", "SetReaction", "EditMessage", "DeleteMessage", "RetryDelivery", "SwitchIdentityProfile", "AcceptIntroduction", "BlockPerson", "UnblockPerson", "ShareContact", "SetContactSharing", "ConnectContactCard",
  "SuspendDevice", "ChangePrivacyPolicy", "ClearAdaptiveNavigation", "OpenOmnibarResult", "ShareStaticLocation",
  "RevokeInvite", "StartCall", "AcceptCall", "DeclineCall", "EndCall", "UpdateCallIce", "SetCallMedia", "SetContactAllowCalls", "SetDisappearingTimer", "SetReadReceipts", "SetPresence", "MarkConversationSeen", "SetSynced", "PinNavigationTarget", "RestoreHistory",
  "CreateIdentityProfile", "ConfirmRecoveryKeyStored", "IssueConfirmation", "CreateInvite", "SetInviteAutoAccept", "ReconnectContact", "AcceptInvitation",
  "PublishAddress", "FindAddress", "RequestContactByAddress",
  "OfferDeviceLink", "RequestDeviceLink", "ApproveDeviceLink", "RejectDeviceLink", "RetryDeviceNotice", "SetStrictDeviceNotice", "SetContactNickname", "SetProfilePhoto", "RevokeDevice", "StartRecovery", "VetoRecovery", "ConfirmRecovery", "DeclinePeerRecovery", "ConfirmPeerRecovery", "BeginRecovery", "RequestRecovery", "CancelRecovery", "ForgetRecoveryAttempt", "CloseIdentity", "CheckRecoveryAgain", "ResendRecoveryRequest", "OfferRecoveryApproval", "JoinRecoveryApproval", "ReplaceRecoveryKey", "RetryRecoveryRecord", "ConfirmRelationshipCodeStored", "AddRelationshipCode",
];

/** Intents that require an explicit confirmation token; learned/ranked suggestions can never supply one (UI-11). */
export const DESTRUCTIVE_INTENT_KINDS = [
  "BlockPerson", "SuspendDevice", "ChangePrivacyPolicy", "ApproveDeviceLink", "RevokeDevice", "StartRecovery", "VetoRecovery", "ConfirmRecovery", "DeclinePeerRecovery", "ConfirmPeerRecovery", "ConfirmControllerChange", "ForgetRecoveryAttempt", "CloseIdentity",
] as const;
export type DestructiveIntentKind = (typeof DESTRUCTIVE_INTENT_KINDS)[number];

/**
 * The target a confirmation nonce is bound to, per destructive intent: the same string Core derives from the intent
 * (`confirmation_target` in `api.rs`). A mismatch is `Rejected(unauthorized)`.
 */
export function confirmationTarget(intent: Extract<CoreIntent, { readonly confirmation: ConfirmationToken }>): string {
  switch (intent.kind) {
    case "BlockPerson": return intent.personId;
    case "SuspendDevice": case "RevokeDevice": return intent.deviceId;
    case "ConfirmControllerChange": case "ApproveDeviceLink": case "VetoRecovery": case "ConfirmRecovery": case "DeclinePeerRecovery": case "ConfirmPeerRecovery": return intent.requestId;
    case "ForgetRecoveryAttempt": return intent.recoveryOperationId;
    case "CloseIdentity": return intent.accountId;
    case "ChangePrivacyPolicy": return intent.policy;
    case "StartRecovery": return `${intent.scope}:${intent.custodian}`;
  }
}
