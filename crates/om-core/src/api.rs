// SPDX-License-Identifier: MPL-2.0
//! The typed Core boundary: intents, queries, outcome classes and view models exactly as
//! `packages/om-platform-api/src/core` declares them (UI_CORE_PLATFORM_CONTRACT.md, ACTION_TO_CORE_INTENT_MAP.md).
//! The serde representation is the JSON the TypeScript binding exchanges; ids are opaque strings and Core
//! supplies machine codes only, never display copy.

use serde::{Deserialize, Serialize};

pub type OperationId = String;
pub type ProfileId = String;
pub type ConversationId = String;
pub type PersonId = String;
pub type MessageId = String;
pub type DeviceId = String;

/// Captured at dispatch (R-332); never re-derived from a process-global active profile.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileExecutionContext {
    pub profile_id: ProfileId,
    pub generation: String,
}

// ---------------------------------------------------------------------------------------------- outcomes

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RejectReason {
    Invalid,
    Unsupported,
    Unauthorized,
    Revoked,
    Expired,
    StaleState,
    Conflict,
    PolicyDenied,
    Quota,
    RateLimited,
    IntegrityFailure,
    Unavailable,
    NotFound,
    /// One object is bigger than the store will take (an advertised limit, or `payload_too_large`). Said before
    /// anything is sent; an exact retry cannot succeed, so it is not retryable.
    TooLarge,
    /// The contact is recovering their account (ADR-0190 section 5): nothing is sent to them until it finishes or ends,
    /// because their new device is not yet one this verifier may encrypt to. Nothing is queued; the message is not
    /// lost, it was never sent. Not retryable until the recovery ends.
    PeerRecovering,
    /// The Beacon runs a release that cannot admit another device (ADR-0377): it has to be updated first.
    BeaconTooOld,
    /// Only the device that set the Beacon up can admit another to it (ADR-0377).
    NotBeaconOwner,
}

impl RejectReason {
    /// Reasons for which an exact retry of the same logical operation may succeed.
    pub fn retryable(self) -> bool {
        matches!(
            self,
            RejectReason::Unavailable | RejectReason::RateLimited | RejectReason::Quota
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UserActionCode {
    AuthorizeWithDevice,
    ConfirmSecurityChange,
    Reauthenticate,
    UpdateClient,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub enum OutcomeClass {
    Committed,
    PendingAuthorization,
    PendingNetwork,
    PendingReconciliation,
    NeedsUserAction { action: UserActionCode },
    Rejected { reason: RejectReason },
}

impl OutcomeClass {
    pub fn is_terminal(&self) -> bool {
        matches!(
            self,
            OutcomeClass::Committed | OutcomeClass::Rejected { .. }
        )
    }
}

// ---------------------------------------------------------------------------------------------- intents

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Draft {
    pub text: String,
    /// The message this one replies to (`reply_to`, EVENT_MODEL): a message of the same conversation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<MessageId>,
    /// The group topic it is sent in (TopicID, hex); a 1:1 chat has none and ignores it.
    #[serde(default, skip_serializing_if = "Option::is_none", rename = "topicId")]
    pub topic_id: Option<String>,
    /// The first message of the group reply thread it is written in (`thread_root_event_id`); a 1:1 chat ignores it.
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        rename = "threadRootId"
    )]
    pub thread_root_id: Option<String>,
}

/// The preview the composer offers to send (ADR-0320). Every field is checked and bounded by Core.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkPreviewInput {
    pub url: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// A mention the composer wrote: the half-open character range `[start, end)` of `Draft::text` that is the label
/// (including its `@`), and the hex AccountID of the person.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MentionInput {
    pub start: u32,
    pub end: u32,
    pub account_id: String,
}

/// A mention as shown: the range in the message text, the person, and whether it names us.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MentionView {
    pub start: u32,
    pub end: u32,
    pub account_id: String,
    pub me: bool,
}

/// One prepared attachment to send (`blob_id` from `Core::prepare_attachment`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentInput {
    pub blob_id: String,
    /// Present on an audio attachment that is a voice note (`om.voice-note.v1`).
    #[serde(default)]
    pub voice_note: Option<VoiceNoteInput>,
    /// Present on a video attachment recorded as a video message (`om.video-note.v1`, ADR-0402).
    #[serde(default)]
    pub video_note: bool,
    /// One piece of a large file (ADR-0422): every attachment of the send is then a piece, in order.
    #[serde(default)]
    pub piece: bool,
}

/// An attachment sealed on this device. The host holds `ciphertext` (staged under `blob_id`) until Core's `PutBlob` for
/// it is performed; Core keeps only the key, the digest and the capabilities, never the ciphertext. Valid to use only
/// after the commit that came with it is durable.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedAttachment {
    pub blob_id: String,
    #[serde(with = "crate::host::hexs")]
    pub ciphertext: Vec<u8>,
    pub ciphertext_digest: String,
    pub ciphertext_len: u64,
}

/// A fetched attachment after its digest and authentication checked out.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedAttachment {
    #[serde(with = "crate::host::hexs")]
    pub plaintext: Vec<u8>,
    pub media_type: String,
    pub filename: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_ms: Option<u64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceNoteInput {
    /// 16..256 normalized amplitude samples, lower-case hex. A presentation hint only.
    #[serde(default)]
    pub waveform: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BlockScope {
    Local,
    Provider,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ShareScope {
    NameOnly,
    Full,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PrivacyPolicyLevel {
    Recommended,
    Hardened,
    Maximum,
    Custom,
}

impl PrivacyPolicyLevel {
    /// How much this level asks of the person (none is Recommended). A move to a lower rank is a loosening. Custom ranks with
    /// Hardened: it asks before a contact's recovery finishes, and it is never the way to go below either.
    pub fn rank(level: Option<Self>) -> u8 {
        match level {
            None | Some(Self::Recommended) => 0,
            Some(Self::Hardened | Self::Custom) => 1,
            Some(Self::Maximum) => 2,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryScope {
    Identity,
    History,
    Provider,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryCustodianCode {
    SyncedPasskey,
    RecoveryKey,
    TrustedContacts,
    SpareDevice,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CallMedia {
    Audio,
    Video,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistorySource {
    LinkedDevice,
    EncryptedBackup,
}

/// An explicit user confirmation minted by the UI's Action Registry. Core only requires it to be present for
/// destructive intents (UI-11); it carries no authority of its own.
pub type ConfirmationToken = serde_json::Value;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all_fields = "camelCase")]
pub enum IntentBody {
    SendMessage {
        conversation_id: ConversationId,
        draft: Draft,
    },
    /// A text message with mentions inside `draft.text` (ADR-0199): each names a range of the text and an account of the
    /// conversation. Anything else about it is as for `SendMessage`.
    SendMessageMentioning {
        conversation_id: ConversationId,
        draft: Draft,
        mentions: Vec<MentionInput>,
    },
    /// A text message with a preview the sender's own device built for a link in it (ADR-0320). The preview travels
    /// sealed inside the message as `om.link-preview.v1`; no receiver fetches the link. Refused (`Invalid`) in a
    /// disappearing chat, and when `draft.text` does not carry `link_preview.url` as a word. Otherwise as for
    /// `SendMessageMentioning` (an empty `mentions` is a plain message).
    SendMessageWithLinkPreview {
        conversation_id: ConversationId,
        draft: Draft,
        #[serde(default)]
        mentions: Vec<MentionInput>,
        link_preview: LinkPreviewInput,
    },
    /// Forward a shown message of one chat into another (MESSENGER_BASELINE_V1 "Forwarding and provenance"): a new
    /// `message.create` authored by us in `conversation_id`, carrying only the message's text. Nothing of the source
    /// travels: no ConversationID, EventID, author, reply link or mention set (a mention's label stays as plain text).
    /// Files are sealed again for the new message first (`prepare_forward_attachment`, ADR-0410) and named here, one for
    /// each file of the source. A place or a sticker is refused (`Invalid`). Either conversation may be a group (ADR-0368).
    ForwardMessage {
        source_conversation_id: ConversationId,
        message_id: MessageId,
        conversation_id: ConversationId,
        #[serde(default)]
        attachments: Vec<String>,
        /// Say on the new message that it was forwarded, and from whom (ADR-0440, ADR-0442). The person chooses it for
        /// each forward, starting from their account-wide choice. The name is Core's: the one the original author chose
        /// for themselves, left out where they asked or it is not known. It names no source chat, message or account.
        #[serde(default)]
        marked: bool,
    },
    RetryDelivery {
        message_id: MessageId,
    },
    /// Add or remove one of our reactions on a message of the conversation (`reaction.set`). The state is per person,
    /// message and reaction key, so repeating it is harmless and the latest wins on every device.
    /// Replace the text of one of our own messages (`message.edit`, RichText only: a photo or file is never replaced).
    EditMessage {
        conversation_id: ConversationId,
        message_id: MessageId,
        text: String,
    },
    /// Delete one of our own messages for everyone in the conversation (`message.delete`, a shared tombstone). It does
    /// not promise that a copy the other person already has is gone.
    DeleteMessage {
        conversation_id: ConversationId,
        message_id: MessageId,
    },
    /// Drop messages from this device only ("delete for me"): nothing is sent and the other side keeps them. A message still
    /// on its way out, or a live location still being shared, is refused (`conflict`). Either kind of conversation.
    DeleteForMe {
        conversation_id: ConversationId,
        message_ids: Vec<MessageId>,
    },
    /// Every message of a conversation, from this device only; what is still on its way out stays.
    ClearChat {
        conversation_id: ConversationId,
    },
    /// Delete a contact (ADR-0476): the person and the chat leave this device and the account's other devices. The
    /// contact is not told. Not a block: what they write afterwards shows as a message request.
    DeleteContact {
        conversation_id: ConversationId,
    },
    SetReaction {
        conversation_id: ConversationId,
        message_id: MessageId,
        reaction: String,
        present: bool,
    },
    SendExpressive {
        conversation_id: String,
        target: crate::expressive::Target,
        asset: crate::expressive::SendFrom,
        /// The group reply thread a sticker is sent into (ADR-0456); a 1:1 chat ignores it.
        #[serde(
            default,
            skip_serializing_if = "Option::is_none",
            rename = "threadRootId"
        )]
        thread_root_id: Option<String>,
    },
    /// A message whose content is attachments the host prepared with `Core::prepare_attachment` (optionally with text).
    /// The objects are uploaded first and the message goes out only once every one is stored.
    /// One picture, video or voice note the other person can open once, in a 1:1 chat (ADR-0400).
    SendViewOnce {
        conversation_id: ConversationId,
        attachments: Vec<AttachmentInput>,
    },
    /// The person opened a view-once message: its key is forgotten here and on their other devices (ADR-0400).
    ConsumeViewOnce {
        conversation_id: ConversationId,
        message_id: MessageId,
    },
    SendAttachments {
        conversation_id: ConversationId,
        draft: Draft,
        attachments: Vec<AttachmentInput>,
    },
    /// A file too big for the delivery service, offered to be sent while the other person is online. The attachments
    /// were prepared with `Core::prepare_direct_attachment` (so Core already refused the spool path and said so). The
    /// message itself goes out at once through the ordinary sealed path; only the file waits (decision G-O1 of
    /// `2026-11-13-direct-transfer.md`).
    SendAttachmentsDirect {
        conversation_id: ConversationId,
        draft: Draft,
        attachments: Vec<AttachmentInput>,
    },
    /// Take a direct offer back: nothing is served any more. The message stays, and says the file was withdrawn.
    WithdrawDirectOffer {
        message_id: MessageId,
    },
    /// One-shot static location (`om.location-card.v1`): the point travels in the fallback text as a canonical `geo:`
    /// token, so every client shows it; a new client also draws the card.
    SendLocation {
        conversation_id: ConversationId,
        lat_e7: i32,
        lon_e7: i32,
        #[serde(default)]
        accuracy_m: Option<u32>,
        #[serde(default)]
        label: Option<String>,
        /// Text shown with the point (optional).
        #[serde(default)]
        note: Option<String>,
    },
    /// Start sharing where this device is with one 1:1 chat, for 15 minutes, 1 hour or 8 hours (ADR-0405). Only a
    /// person's own press starts it; the host then sends each move with `UpdateLiveLocation` while OM is open.
    StartLiveLocation {
        conversation_id: ConversationId,
        lat_e7: i32,
        lon_e7: i32,
        #[serde(default)]
        accuracy_m: Option<u32>,
        duration_s: u64,
        /// Words sent above the point, for an app that does not know live location.
        #[serde(default)]
        note: Option<String>,
    },
    /// Move a running live location of ours. Refused (`Expired`) once it ended, and (`RateLimited`) while the last
    /// move has not left this device yet.
    UpdateLiveLocation {
        conversation_id: ConversationId,
        message_id: MessageId,
        lat_e7: i32,
        lon_e7: i32,
        #[serde(default)]
        accuracy_m: Option<u32>,
    },
    /// End a live location of ours now; `note` replaces the point in the message.
    StopLiveLocation {
        conversation_id: ConversationId,
        message_id: MessageId,
        note: String,
    },
    /// Send one status to one contact (ADR-0405). The host repeats it, with the same text and end, for each person
    /// picked. `until` is in milliseconds and at most 24 hours away.
    SendStatus {
        conversation_id: ConversationId,
        text: String,
        until: u64,
    },
    SwitchIdentityProfile {
        target_profile_id: ProfileId,
    },
    AcceptIntroduction {
        request_id: String,
    },
    /// Add whoever uses this invite first without asking again (ADR-0361). Holds for 24 hours from the invite's making;
    /// after that, and for a published address always, the request waits to be accepted.
    SetInviteAutoAccept {
        invite_operation_id: OperationId,
        enabled: bool,
    },
    BlockPerson {
        person_id: PersonId,
        scope: BlockScope,
        confirmation: ConfirmationToken,
    },
    /// Unblock an established contact this profile blocked locally (ADR-0319). Their new messages are shown again and
    /// sending works again; what they sent while blocked was dropped and stays gone. The pair's LAN seed, destroyed
    /// at block (ADR-0158 section 9), is not restored. Reversible by blocking again, so it needs no confirmation.
    UnblockPerson {
        person_id: PersonId,
    },
    /// Send the contact card `person_id` shares into the 1:1 chat `conversation_id` (ADR-0401). Only scope `full` is
    /// built: the card is whole or not sent.
    ShareContact {
        person_id: PersonId,
        scope: ShareScope,
        conversation_id: ConversationId,
        /// ADR-0435: also sign that this person introduced them, which the card's subject is shown. Off unless chosen.
        #[serde(default)]
        introduce: bool,
    },
    SuspendDevice {
        device_id: DeviceId,
        confirmation: ConfirmationToken,
    },
    ChangePrivacyPolicy {
        policy: PrivacyPolicyLevel,
        confirmation: ConfirmationToken,
    },
    ClearAdaptiveNavigation,
    OpenOmnibarResult {
        result_id: String,
    },
    ShareStaticLocation {
        conversation_id: ConversationId,
        location_card_id: String,
    },
    RevokeInvite {
        invite_id: String,
    },
    StartCall {
        target: PersonId,
        media: CallMedia,
        /// The driver's complete offer, after admission and candidate gathering.
        #[serde(default)]
        sdp: Option<Vec<u8>>,
    },
    AcceptCall {
        call_session_id: String,
        sdp: Vec<u8>,
        media_flags: u8,
    },
    DeclineCall {
        call_session_id: String,
    },
    EndCall {
        call_session_id: String,
    },
    UpdateCallIce {
        call_session_id: String,
        sdp: Vec<u8>,
    },
    SetCallMedia {
        call_session_id: String,
        media_flags: u8,
    },
    SetContactAllowCalls {
        conversation_id: ConversationId,
        allowed: bool,
    },
    /// Set this 1:1 chat's disappearing-messages timer (ADR-0318): `seconds` is 0 (off) or one of the offered timers.
    /// Our next messages carry `expiry` = send time + timer; the other person's device follows the newest message.
    SetDisappearingTimer {
        conversation_id: ConversationId,
        seconds: u64,
    },
    /// Read receipts on this device, both ways: off means none is sent and none is shown (ADR-0388).
    SetReadReceipts {
        on: bool,
    },
    /// Online and last seen on this device, both ways: off means nothing is shared and nothing is asked (ADR-0403).
    SetPresence {
        on: bool,
    },
    /// The person has this chat open in front of them. Does nothing while read receipts are off.
    MarkConversationSeen {
        conversation_id: ConversationId,
    },
    /// Something that follows the person to their other devices changed here (ADR-0429).
    SetSynced {
        changes: Vec<SyncedChange>,
    },
    PinNavigationTarget {
        target_id: String,
    },
    RestoreHistory {
        source: HistorySource,
    },
    CreateIdentityProfile {
        label: String,
    },
    ConfirmRecoveryKeyStored {
        key_operation_id: OperationId,
    },
    /// The second written code of the same pair is saved too (ADR-0443): the pair comes into force.
    ConfirmRelationshipCodeStored {
        key_operation_id: OperationId,
    },
    /// Type the Relationship code of the entered safety code, during a recovery or after it (ADR-0443).
    AddRelationshipCode {
        code: String,
    },
    CreateInvite,
    ReconnectContact {
        account_id: String,
    },
    AcceptInvitation {
        link: String,
    },
    /// Publish an address people can find this profile by (ADR-0290): `name@domain`, where `domain` defaults to the
    /// host of the profile's own Home. The address is a reusable invite: a descriptor at the Home under the address's id,
    /// with rotating tickets. Unpublish with `RevokeInvite` on this operation id.
    PublishAddress {
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        domain: Option<String>,
    },
    /// Look an address up (ADR-0290): the domain's well-known document, then the descriptor at the directory it names.
    /// Nothing is sent to the person found; the result waits in `GetAddressLookup` for the person to look at.
    FindAddress {
        address: String,
    },
    /// Send a contact request to a looked-up address (the lookup's operation id). The request is the same sealed
    /// MessageRequest an invite gets; the address is pinned to the key that answered.
    RequestContactByAddress {
        lookup_operation_id: OperationId,
    },
    OfferDeviceLink,
    /// `admission_hash` (64 lowercase hex): the hash of an admission secret this device made for the Beacon the link
    /// names, so that it can share it (ADR-0377). Absent when the device has a Beacon of its own.
    RequestDeviceLink {
        link: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        admission_hash: Option<String>,
    },
    /// On a profile with no device and no account: the person who lost every device enters the recovery key (as shown
    /// at creation, groups of four, any case, spaces or dashes) and the Home address. Core checks the key's checksum
    /// and keeps it, with the address, in the restricted recovery state (RECOVERY_AND_BACKUP_POLICY.md 10.3). It
    /// grants no authority and sends nothing; fetching the RecoveryRecord and requesting recovery need Home
    /// operations the Home API does not provide yet.
    BeginRecovery {
        /// The key sheet (ADR-0200: any text form or the QR payload) or the older key-only text.
        #[serde(alias = "sheet")]
        recovery_key: String,
        /// The Home address of the older entry; unused when the sheet names the place.
        #[serde(default)]
        home: String,
        /// With a key-only sheet: the place-only string (ADR-0200) that says where the account is saved.
        #[serde(default)]
        place: Option<String>,
        /// The second written code, when the person has one (ADR-0443). Optional: recovery works without it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        relationship_code: Option<String>,
    },
    /// On a recovering device whose record was found: ask for the account back (ADR-0202). Explicit user action only. It
    /// stages a tentative device, signs the request and the successor, delivers them to the Homes and the contacts the
    /// record can reach, and starts this device's own interval. It grants nothing until the interval, the checks and the
    /// owner's own pin all hold.
    RequestRecovery,
    /// A surviving controller opens a short, single-use recovery approval ceremony (ADR-0203). It shows a private link
    /// or QR for the restricted device; the person confirms the exact request with `ConfirmRecovery`.
    OfferRecoveryApproval,
    /// The restricted device, with its request waiting, sends that exact request to the controller whose
    /// `om:recover-approve/` link it was given. An enrollment link is refused.
    JoinRecoveryApproval {
        link: String,
    },
    /// Make a new recovery key for this account (ADR-0205): a controller device stages a new root and its policy and shows the new
    /// key once (`GetRecoveryKey` under this operation id). Nothing changes until `ConfirmRecoveryKeyStored` names this operation.
    ReplaceRecoveryKey,
    /// Try again now to save the recovery record, or to read it on a device that does not write it (ADR-0375).
    RetryRecoveryRecord,
    /// Close this device's own recovery attempt.
    CancelRecovery,
    /// Forget the locally saved floors of this exact cancelled attempt (ADR-0225 §3).
    ForgetRecoveryAttempt {
        recovery_operation_id: OperationId,
        confirmation: ConfirmationToken,
    },
    /// Ask again now: re-read the record (before an attempt) or the Homes' boards and record (during one).
    CheckRecoveryAgain,
    /// Deliver the exact signed request again without changing the attempt, timer or veto history (ADR-0226 §2).
    ResendRecoveryRequest,
    /// Try again now to tell a device about the devices added to the account (ADR-0193 section 10).
    RetryDeviceNotice {
        device_id: DeviceId,
    },
    /// "Only add a device when all my other devices can be told right away" (ADR-0193 section 8). Device-local, off by
    /// default; it travels in no account record.
    SetStrictDeviceNotice {
        enabled: bool,
    },
    /// A name for a contact that only this device's person sees (ADR-0196): never sent to the contact, a group or a relay.
    /// Absent, empty or whitespace-only clears it. Not destructive.
    SetContactNickname {
        conversation_id: ConversationId,
        #[serde(default)]
        nickname: Option<String>,
    },
    /// Let contacts share this person's contact card, or stop (ADR-0401). Off by default; turning it off makes every
    /// card shared so far stop working.
    SetContactSharing {
        enabled: bool,
    },
    /// The person pressed Connect on a shared contact card: send that person a message request (ADR-0401).
    ConnectContactCard {
        conversation_id: ConversationId,
        message_id: MessageId,
    },
    /// This person's own profile photo (ADR-0357): both fields set it (hex of a WebP, JPEG or PNG of at most 32 KiB,
    /// already resized and stripped of metadata on the device), neither removes it. It is sent only to contacts, inside
    /// their 1:1 sessions. Not destructive.
    SetProfilePhoto {
        #[serde(default)]
        media_type: Option<String>,
        #[serde(default)]
        data: Option<String>,
    },
    /// Connect the person's own AI agent to this device (ADR-0421), or rename one that is connected and move its end.
    /// Only a main (control) device may. `expires_at` is in Unix milliseconds, at most 366 days ahead. A new
    /// connection gets no chat.
    ConnectAgent {
        name: String,
        expires_at: u64,
    },
    /// Which access the agent connected here has in one one-to-one chat; absent takes it away. Giving or widening
    /// access needs a main device. Not destructive.
    SetAgentChat {
        conversation_id: ConversationId,
        #[serde(default)]
        access: Option<AgentAccess>,
    },
    /// Whether messages the agent sends by itself are shown to contacts with a mark. On for a new connection.
    SetAgentMark {
        on: bool,
    },
    /// Every chat there is, groups and later ones too, sending on its own. Off for a new connection; the client warns
    /// first. The choices made chat by chat are kept for when it is turned off.
    SetAgentAll {
        on: bool,
    },
    /// A message the agent sends by itself, in a chat it may send in. It is authored by the agent, never by the person.
    SendAgentMessage {
        conversation_id: ConversationId,
        text: String,
    },
    /// Remove the agent connection made here, or, with `device_id`, the one made on another of the person's devices.
    RemoveAgent {
        #[serde(default)]
        device_id: Option<DeviceId>,
    },
    OfferControllerChange {
        device_id: DeviceId,
        remove: bool,
    },
    /// Ask another main device to vote for the staged safety code (ADR-0227 section 2). Joined, confirmed and cancelled
    /// like any other controller change.
    #[cfg(feature = "recovery-replace-quorum")]
    OfferRecoveryReplacement {
        device_id: DeviceId,
    },
    JoinControllerChange {
        link: String,
    },
    ConfirmControllerChange {
        request_id: String,
        confirmation: ConfirmationToken,
    },
    CancelControllerChange {
        request_id: String,
    },
    ApproveDeviceLink {
        request_id: String,
        confirmation: ConfirmationToken,
    },
    RejectDeviceLink {
        request_id: String,
    },
    RevokeDevice {
        device_id: DeviceId,
        confirmation: ConfirmationToken,
    },
    StartRecovery {
        scope: RecoveryScope,
        custodian: RecoveryCustodianCode,
        confirmation: ConfirmationToken,
    },
    VetoRecovery {
        request_id: String,
        confirmation: ConfirmationToken,
    },
    /// "That was me" on an incoming recovery request: this controller co-signs the recovering device's successor, which
    /// completes the recovery at once (RECOVERY_AND_BACKUP_POLICY.md 10.3). `request_id` names an observed request.
    ConfirmRecovery {
        request_id: String,
        confirmation: ConfirmationToken,
    },
    /// "This isn't them" on a contact's recovery of their account (ADR-0190 section 4): ends that request for this
    /// contact only, keeps the pinned head, tells no one. `request_id` is the request digest.
    DeclinePeerRecovery {
        conversation_id: ConversationId,
        request_id: String,
        confirmation: ConfirmationToken,
    },
    /// "Yes, it's them" once the wait is over (Hardened and Maximum Privacy need it before the contact accepts).
    ConfirmPeerRecovery {
        conversation_id: ConversationId,
        request_id: String,
        confirmation: ConfirmationToken,
    },
    /// Close this identity for good (ADR-0294): sign an AccountRetirement (`user_closed`), tell every contact, and
    /// refuse everything after. `account_id` is this profile's AccountID in hex, the confirmation's target.
    CloseIdentity {
        account_id: String,
        confirmation: ConfirmationToken,
    },
    /// Ask Core for a single-use confirmation nonce bound to a destructive intent kind and its target (M2,
    /// ADR-0181 section 8). The nonce is read back with `Query::GetConfirmation`.
    IssueConfirmation {
        intent_kind: String,
        target: String,
    },
}

/// The destructive intent kinds that need a Core-issued confirmation (mirrors `DESTRUCTIVE_INTENT_KINDS`).
pub const DESTRUCTIVE_KINDS: [&str; 13] = [
    "BlockPerson",
    "SuspendDevice",
    "ChangePrivacyPolicy",
    "ApproveDeviceLink",
    "RevokeDevice",
    "StartRecovery",
    "VetoRecovery",
    "ConfirmRecovery",
    "DeclinePeerRecovery",
    "ConfirmPeerRecovery",
    "ConfirmControllerChange",
    "ForgetRecoveryAttempt",
    "CloseIdentity",
];

impl IntentBody {
    pub fn kind(&self) -> &'static str {
        match self {
            IntentBody::SendMessage { .. } => "SendMessage",
            IntentBody::SendMessageMentioning { .. } => "SendMessage",
            IntentBody::SendMessageWithLinkPreview { .. } => "SendMessage",
            IntentBody::ForwardMessage { .. } => "ForwardMessage",
            IntentBody::RetryDelivery { .. } => "RetryDelivery",
            IntentBody::SetReaction { .. } => "SetReaction",
            IntentBody::EditMessage { .. } => "EditMessage",
            IntentBody::DeleteMessage { .. } => "DeleteMessage",
            IntentBody::DeleteForMe { .. } => "DeleteForMe",
            IntentBody::ClearChat { .. } => "ClearChat",
            IntentBody::DeleteContact { .. } => "DeleteContact",
            IntentBody::SendExpressive { .. } => "SendExpressive",
            IntentBody::SendAttachments { .. } => "SendAttachments",
            IntentBody::SendViewOnce { .. } => "SendViewOnce",
            IntentBody::ConsumeViewOnce { .. } => "ConsumeViewOnce",
            IntentBody::SendAttachmentsDirect { .. } => "SendAttachmentsDirect",
            IntentBody::WithdrawDirectOffer { .. } => "WithdrawDirectOffer",
            IntentBody::SendLocation { .. } => "SendLocation",
            IntentBody::StartLiveLocation { .. } => "StartLiveLocation",
            IntentBody::UpdateLiveLocation { .. } => "UpdateLiveLocation",
            IntentBody::StopLiveLocation { .. } => "StopLiveLocation",
            IntentBody::SendStatus { .. } => "SendStatus",
            IntentBody::SwitchIdentityProfile { .. } => "SwitchIdentityProfile",
            IntentBody::AcceptIntroduction { .. } => "AcceptIntroduction",
            IntentBody::SetInviteAutoAccept { .. } => "SetInviteAutoAccept",
            IntentBody::BlockPerson { .. } => "BlockPerson",
            IntentBody::UnblockPerson { .. } => "UnblockPerson",
            IntentBody::ShareContact { .. } => "ShareContact",
            IntentBody::SuspendDevice { .. } => "SuspendDevice",
            IntentBody::ChangePrivacyPolicy { .. } => "ChangePrivacyPolicy",
            IntentBody::ClearAdaptiveNavigation => "ClearAdaptiveNavigation",
            IntentBody::OpenOmnibarResult { .. } => "OpenOmnibarResult",
            IntentBody::ShareStaticLocation { .. } => "ShareStaticLocation",
            IntentBody::RevokeInvite { .. } => "RevokeInvite",
            IntentBody::StartCall { .. } => "StartCall",
            IntentBody::AcceptCall { .. } => "AcceptCall",
            IntentBody::DeclineCall { .. } => "DeclineCall",
            IntentBody::EndCall { .. } => "EndCall",
            IntentBody::UpdateCallIce { .. } => "UpdateCallIce",
            IntentBody::SetCallMedia { .. } => "SetCallMedia",
            IntentBody::SetContactAllowCalls { .. } => "SetContactAllowCalls",
            IntentBody::SetDisappearingTimer { .. } => "SetDisappearingTimer",
            IntentBody::SetReadReceipts { .. } => "SetReadReceipts",
            IntentBody::SetPresence { .. } => "SetPresence",
            IntentBody::MarkConversationSeen { .. } => "MarkConversationSeen",
            IntentBody::SetSynced { .. } => "SetSynced",
            IntentBody::PinNavigationTarget { .. } => "PinNavigationTarget",
            IntentBody::RestoreHistory { .. } => "RestoreHistory",
            IntentBody::CreateIdentityProfile { .. } => "CreateIdentityProfile",
            IntentBody::ConfirmRecoveryKeyStored { .. } => "ConfirmRecoveryKeyStored",
            IntentBody::ConfirmRelationshipCodeStored { .. } => "ConfirmRelationshipCodeStored",
            IntentBody::AddRelationshipCode { .. } => "AddRelationshipCode",
            IntentBody::CreateInvite => "CreateInvite",
            IntentBody::ReconnectContact { .. } => "ReconnectContact",
            IntentBody::AcceptInvitation { .. } => "AcceptInvitation",
            IntentBody::PublishAddress { .. } => "PublishAddress",
            IntentBody::FindAddress { .. } => "FindAddress",
            IntentBody::RequestContactByAddress { .. } => "RequestContactByAddress",
            IntentBody::OfferDeviceLink => "OfferDeviceLink",
            IntentBody::RequestDeviceLink { .. } => "RequestDeviceLink",
            IntentBody::BeginRecovery { .. } => "BeginRecovery",
            IntentBody::RequestRecovery => "RequestRecovery",
            IntentBody::OfferRecoveryApproval => "OfferRecoveryApproval",
            IntentBody::JoinRecoveryApproval { .. } => "JoinRecoveryApproval",
            IntentBody::ReplaceRecoveryKey => "ReplaceRecoveryKey",
            IntentBody::RetryRecoveryRecord => "RetryRecoveryRecord",
            IntentBody::CancelRecovery => "CancelRecovery",
            IntentBody::ForgetRecoveryAttempt { .. } => "ForgetRecoveryAttempt",
            IntentBody::CheckRecoveryAgain => "CheckRecoveryAgain",
            IntentBody::ResendRecoveryRequest => "ResendRecoveryRequest",
            IntentBody::ConnectAgent { .. } => "ConnectAgent",
            IntentBody::SetAgentChat { .. } => "SetAgentChat",
            IntentBody::RemoveAgent { .. } => "RemoveAgent",
            IntentBody::SetAgentMark { .. } => "SetAgentMark",
            IntentBody::SetAgentAll { .. } => "SetAgentAll",
            IntentBody::SendAgentMessage { .. } => "SendAgentMessage",
            IntentBody::OfferControllerChange { .. } => "OfferControllerChange",
            #[cfg(feature = "recovery-replace-quorum")]
            IntentBody::OfferRecoveryReplacement { .. } => "OfferRecoveryReplacement",
            IntentBody::JoinControllerChange { .. } => "JoinControllerChange",
            IntentBody::ConfirmControllerChange { .. } => "ConfirmControllerChange",
            IntentBody::CancelControllerChange { .. } => "CancelControllerChange",
            IntentBody::ApproveDeviceLink { .. } => "ApproveDeviceLink",
            IntentBody::RejectDeviceLink { .. } => "RejectDeviceLink",
            IntentBody::RetryDeviceNotice { .. } => "RetryDeviceNotice",
            IntentBody::SetStrictDeviceNotice { .. } => "SetStrictDeviceNotice",
            IntentBody::SetContactNickname { .. } => "SetContactNickname",
            IntentBody::SetProfilePhoto { .. } => "SetProfilePhoto",
            IntentBody::SetContactSharing { .. } => "SetContactSharing",
            IntentBody::ConnectContactCard { .. } => "ConnectContactCard",
            IntentBody::RevokeDevice { .. } => "RevokeDevice",
            IntentBody::StartRecovery { .. } => "StartRecovery",
            IntentBody::VetoRecovery { .. } => "VetoRecovery",
            IntentBody::ConfirmRecovery { .. } => "ConfirmRecovery",
            IntentBody::DeclinePeerRecovery { .. } => "DeclinePeerRecovery",
            IntentBody::ConfirmPeerRecovery { .. } => "ConfirmPeerRecovery",
            IntentBody::CloseIdentity { .. } => "CloseIdentity",
            IntentBody::IssueConfirmation { .. } => "IssueConfirmation",
        }
    }

    /// The target a confirmation nonce is bound to (see `DESTRUCTIVE_KINDS`).
    pub fn confirmation_target(&self) -> Option<String> {
        let code = |v: &dyn erased_ser::Code| v.code();
        match self {
            IntentBody::BlockPerson { person_id, .. } => Some(person_id.clone()),
            IntentBody::SuspendDevice { device_id, .. }
            | IntentBody::RevokeDevice { device_id, .. } => Some(device_id.clone()),
            IntentBody::ConfirmControllerChange { request_id, .. }
            | IntentBody::ApproveDeviceLink { request_id, .. }
            | IntentBody::VetoRecovery { request_id, .. }
            | IntentBody::ConfirmRecovery { request_id, .. }
            | IntentBody::DeclinePeerRecovery { request_id, .. }
            | IntentBody::ConfirmPeerRecovery { request_id, .. } => Some(request_id.clone()),
            IntentBody::ForgetRecoveryAttempt {
                recovery_operation_id,
                ..
            } => Some(recovery_operation_id.clone()),
            IntentBody::ChangePrivacyPolicy { policy, .. } => Some(code(policy)),
            IntentBody::CloseIdentity { account_id, .. } => Some(account_id.clone()),
            IntentBody::StartRecovery {
                scope, custodian, ..
            } => Some(format!("{}:{}", code(scope), code(custodian))),
            _ => None,
        }
    }

    /// Intents that need an explicit confirmation token (DESTRUCTIVE_INTENT_KINDS in the platform API).
    pub fn confirmation(&self) -> Option<&ConfirmationToken> {
        match self {
            IntentBody::BlockPerson { confirmation, .. }
            | IntentBody::SuspendDevice { confirmation, .. }
            | IntentBody::ChangePrivacyPolicy { confirmation, .. }
            | IntentBody::ConfirmControllerChange { confirmation, .. }
            | IntentBody::ForgetRecoveryAttempt { confirmation, .. }
            | IntentBody::ApproveDeviceLink { confirmation, .. }
            | IntentBody::RevokeDevice { confirmation, .. }
            | IntentBody::StartRecovery { confirmation, .. }
            | IntentBody::VetoRecovery { confirmation, .. }
            | IntentBody::ConfirmRecovery { confirmation, .. }
            | IntentBody::DeclinePeerRecovery { confirmation, .. }
            | IntentBody::ConfirmPeerRecovery { confirmation, .. }
            | IntentBody::CloseIdentity { confirmation, .. } => Some(confirmation),
            _ => None,
        }
    }
}

mod erased_ser {
    /// The snake_case wire code of a serde enum value.
    pub trait Code {
        fn code(&self) -> String;
    }
    impl<T: serde::Serialize> Code for T {
        fn code(&self) -> String {
            serde_json::to_value(self)
                .ok()
                .and_then(|v| v.as_str().map(str::to_string))
                .unwrap_or_default()
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Intent {
    pub ctx: ProfileExecutionContext,
    /// Idempotency key: re-dispatching the same id never creates a second semantic operation.
    pub operation_id: OperationId,
    #[serde(flatten)]
    pub body: IntentBody,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OperationHandle {
    pub operation_id: OperationId,
    pub profile_id: ProfileId,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingOperationView {
    pub operation_id: OperationId,
    pub intent_kind: String,
    pub outcome: OutcomeClass,
}

// ---------------------------------------------------------------------------------------------- queries

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all_fields = "camelCase")]
pub enum Query {
    GetConversationView {
        ctx: ProfileExecutionContext,
        conversation_id: ConversationId,
    },
    GetConversationList {
        ctx: ProfileExecutionContext,
    },
    GetProfileList,
    GetIntroductions {
        ctx: ProfileExecutionContext,
    },
    GetRecoveryKey {
        ctx: ProfileExecutionContext,
        key_operation_id: OperationId,
    },
    GetInvite {
        ctx: ProfileExecutionContext,
        operation_id: OperationId,
    },
    /// The report built from the messages a person picked in one chat or group (ADR-0436). Reading it sends nothing.
    GetEvidencePackage {
        ctx: ProfileExecutionContext,
        conversation_id: ConversationId,
        message_ids: Vec<MessageId>,
        #[serde(default)]
        include_disappearing: bool,
    },
    /// The addresses this profile publishes (ADR-0290).
    GetAddresses {
        ctx: ProfileExecutionContext,
    },
    /// Whether contacts may share this person's contact card (ADR-0401).
    GetContactSharing {
        ctx: ProfileExecutionContext,
    },
    /// The mailboxes this install polls for these chats (ADR-0311), so the host can stop closed-app alerts for a muted
    /// chat: a one-to-one chat's relationship mailboxes, a Room's route queues (ADR-0311 amendment). Unknown ids give
    /// nothing.
    GetConversationMailboxes {
        ctx: ProfileExecutionContext,
        conversation_ids: Vec<ConversationId>,
    },
    /// A finished address lookup, or nothing (still running, failed, or older than an hour).
    GetAddressLookup {
        ctx: ProfileExecutionContext,
        operation_id: OperationId,
    },
    /// Check an address as typed, before any lookup: its canonical form, or why it is refused.
    CheckAddress {
        ctx: ProfileExecutionContext,
        text: String,
    },
    GetHomeSummary {
        ctx: ProfileExecutionContext,
    },
    GetDevices {
        ctx: ProfileExecutionContext,
    },
    GetLinkRequest {
        ctx: ProfileExecutionContext,
        operation_id: OperationId,
    },
    GetLinkOffer {
        ctx: ProfileExecutionContext,
        operation_id: OperationId,
    },
    GetRelationshipRestore {
        ctx: ProfileExecutionContext,
    },
    GetRecoveryStatus {
        ctx: ProfileExecutionContext,
    },
    /// The controller's recovery approval offer: its link, state and the six digits to compare (`null` when unknown).
    GetRecoveryApprovalOffer {
        ctx: ProfileExecutionContext,
        operation_id: OperationId,
    },
    /// Progress of the same-owner history transfer of the latest device link (`null` when none was announced).
    GetHistoryTransfer {
        ctx: ProfileExecutionContext,
    },
    /// The nonce an `IssueConfirmation` operation produced (`null` once spent, expired or unknown).
    GetConfirmation {
        ctx: ProfileExecutionContext,
        operation_id: OperationId,
    },
    /// Whether first-contact requests from strangers are currently being dropped (ADR-0181 section 5).
    GetIntroductionLoad {
        ctx: ProfileExecutionContext,
    },
    /// How a file of `size` plaintext bytes may travel, before anything is sealed or sent (`AttachmentPlanView`).
    PlanAttachment {
        ctx: ProfileExecutionContext,
        size: u64,
    },
    /// The direct offers of this profile, newest last (`DirectOfferView[]`).
    GetDirectOffers {
        ctx: ProfileExecutionContext,
    },
    GetCallView {
        ctx: ProfileExecutionContext,
    },
    GetCallNotices {
        ctx: ProfileExecutionContext,
    },
    /// This person's own privacy level on this device (`PrivacyPolicyLevel`; Recommended when none was set). Local, never sent.
    GetPrivacyLevel {
        ctx: ProfileExecutionContext,
    },
    /// Read receipts on this device (ADR-0388). Local, never sent.
    GetReadReceipts {
        ctx: ProfileExecutionContext,
    },
    /// How far each chat and group was read on any of this account's devices (ADR-0409). Local, never sent.
    GetSeenMarks {
        ctx: ProfileExecutionContext,
    },
    /// Drafts, mute, archive, pins, stars, folders and the look as they stand across this account's devices (ADR-0429).
    GetSynced {
        ctx: ProfileExecutionContext,
    },
    /// The online-and-last-seen switch and, while it is on, what the host needs to act on it (ADR-0403).
    GetPresence {
        ctx: ProfileExecutionContext,
    },
    /// A profile photo as a data URL (ADR-0357): a contact's, or with no `conversation_id` this person's own. `null`
    /// when there is none.
    GetPhoto {
        ctx: ProfileExecutionContext,
        #[serde(default)]
        conversation_id: Option<ConversationId>,
    },
    /// The agent connections of this account (ADR-0421): this device's, with its chats, and the other devices'.
    GetAgents {
        ctx: ProfileExecutionContext,
    },
}

impl Query {
    pub fn ctx(&self) -> Option<&ProfileExecutionContext> {
        match self {
            Query::GetProfileList => None,
            Query::GetConversationView { ctx, .. }
            | Query::GetConversationList { ctx }
            | Query::GetEvidencePackage { ctx, .. }
            | Query::GetIntroductions { ctx }
            | Query::GetRecoveryKey { ctx, .. }
            | Query::GetInvite { ctx, .. }
            | Query::GetAddresses { ctx }
            | Query::GetContactSharing { ctx }
            | Query::GetConversationMailboxes { ctx, .. }
            | Query::GetAddressLookup { ctx, .. }
            | Query::CheckAddress { ctx, .. }
            | Query::GetHomeSummary { ctx }
            | Query::GetDevices { ctx }
            | Query::GetLinkRequest { ctx, .. }
            | Query::GetLinkOffer { ctx, .. }
            | Query::GetRelationshipRestore { ctx }
            | Query::GetRecoveryStatus { ctx }
            | Query::GetRecoveryApprovalOffer { ctx, .. }
            | Query::GetHistoryTransfer { ctx }
            | Query::GetConfirmation { ctx, .. }
            | Query::GetIntroductionLoad { ctx }
            | Query::PlanAttachment { ctx, .. }
            | Query::GetDirectOffers { ctx }
            | Query::GetCallView { ctx }
            | Query::GetCallNotices { ctx }
            | Query::GetPrivacyLevel { ctx }
            | Query::GetReadReceipts { ctx }
            | Query::GetSeenMarks { ctx }
            | Query::GetSynced { ctx }
            | Query::GetPresence { ctx }
            | Query::GetPhoto { ctx, .. }
            | Query::GetAgents { ctx } => Some(ctx),
        }
    }
}

// ---------------------------------------------------------------------------------------------- views

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconnectContactView {
    pub account_id: String,
    pub label: String,
    pub invite_operation_id: Option<OperationId>,
    pub invite: Option<InviteView>,
    #[serde(default)]
    pub can_retry: bool,
    pub conversation_id: Option<ConversationId>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum DeliveryState {
    PendingNetwork,
    PendingReconciliation,
    /// Written while the contact recovers their account: kept on this device, never encrypted to a device the pinned head does
    /// not list, and sent once their new device is confirmed (ADR-0190 section 5, D131).
    WaitingForPeerRecovery,
    Sent,
    Delivered,
    /// Only in views, and only while read receipts are on (ADR-0388); what is stored stays `Delivered`.
    Read,
    Rejected {
        reason: RejectReason,
    },
}

/// Answer of `Query::GetPresence` (ADR-0403). The lists are empty while it is off.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PresenceView {
    pub on: bool,
    /// False at the stronger protection levels, where it stays off.
    pub available: bool,
    /// Our own mailboxes (hex) whose holders may ask when this device is connected: one-to-one chats in use only.
    pub mailboxes: Vec<String>,
    /// Conversation id to where each of the contact's devices can be asked.
    pub contacts: std::collections::BTreeMap<String, Vec<PresenceRoute>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PresenceRoute {
    pub relay_uri: String,
    /// The deposit capability of that route (hex).
    pub capability: String,
}

/// One thing that follows the person (ADR-0429). Chats are named by their ids on this device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum SyncedKey {
    /// Muted until a time (ms, in decimal).
    Mute {
        conversation_id: ConversationId,
    },
    /// Archived. Written with any value; read as the time of the newest message it was archived at (`-1` for none).
    Archive {
        conversation_id: ConversationId,
    },
    Pin {
        conversation_id: ConversationId,
    },
    /// The unsent words of a chat.
    Draft {
        conversation_id: ConversationId,
    },
    Star {
        conversation_id: ConversationId,
        message_id: MessageId,
    },
    /// A topic of a group that the person follows or has muted (ADR-0434); its value is `follow` or `mute`.
    Topic {
        conversation_id: ConversationId,
        topic_id: String,
    },
    /// A folder of chats; its value is its name.
    Folder {
        folder_id: String,
    },
    FolderChat {
        folder_id: String,
        conversation_id: ConversationId,
    },
    /// `appearance` or `wallpaper`.
    Look {
        name: String,
    },
    /// `showSender` (forwards of mine say who the words are from) or `allowMyName` (forwards of my messages may say my
    /// name). Values `on` and `off`; nothing set reads as `on` (ADR-0442).
    Forwarding {
        name: String,
    },
}

/// A change made on this device. No value clears the item. `base` is the `version` of the entry the change was made
/// from: a draft replaces only what its writer had seen.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncedChange {
    pub key: SyncedKey,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncedEntry {
    pub key: SyncedKey,
    /// `None`: cleared (unmuted, unstarred, the draft sent).
    pub value: Option<String>,
    pub version: String,
}

/// Answer of `Query::GetSynced`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SyncedView {
    pub entries: Vec<SyncedEntry>,
}

/// Answer of `Query::GetSeenMarks`: per conversation id, the time of the newest message of theirs that was read on any
/// of this account's devices.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SeenMarksView {
    pub marks: std::collections::BTreeMap<String, u64>,
}

/// Answer of `Query::GetReadReceipts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReadReceiptsView {
    pub on: bool,
    /// False at the stronger protection levels, which send no receipts at all.
    pub available: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SecurityNoticeCode {
    SafetyNumberChanged,
    DeviceAdded,
    UnverifiedContact,
    /// A message from this contact could not be decrypted and OM asked for it again (ADR-0285); clears on the answer.
    SessionReset,
    IntegrityFailure,
    /// A message from this contact could not be decrypted and could not be sent again (ADR-0285 section 10).
    MessageNotRecovered,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SecurityNotice {
    pub code: SecurityNoticeCode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub subject: Option<PersonId>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConversationSummary {
    pub id: ConversationId,
    pub person_id: PersonId,
    pub display_name: String,
    /// The person's own name for this contact (ADR-0196); omitted when none. Shown instead of `display_name`, which stays the original.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nickname: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_calls: Option<bool>,
    /// The disappearing-messages timer in seconds, 0 for off (ADR-0318); omitted where it cannot be set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub disappear_after_s: Option<u64>,
    pub last_message_at: Option<u64>,
    /// Where a chat without a message belongs in the list: when it came here. Omitted once there is a message.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub added_at: Option<u64>,
    /// Live locations this device is sharing in this chat now (ADR-0405).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub live_shares: Vec<LiveShareView>,
    /// Statuses of this chat that have not ended, ours and theirs (ADR-0405). They are not in the chat's timeline.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub statuses: Vec<StatusView>,
    pub notices: Vec<SecurityNotice>,
    pub relationship: RelationshipStateCode,
    /// Hex of the contact's account once it is bound; omitted before that (and for restored history). Lets a screen tell
    /// that two entries are the same account, which a name cannot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_account: Option<String>,
    /// Local route to the temporary conversation replaced by this thread.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relinked_from: Option<ConversationId>,
    /// The recovery of this person's account this contact is tracking, if any (ADR-0190 section 4). Omitted when
    /// there is none, so existing readers are unaffected.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_recovery: Option<PeerRecoveryView>,
    /// The contact closed their identity (ADR-0294, verified): nothing more can be sent. Omitted when false.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub closed: bool,
    /// This person was added without asking because they used an invite set to do that (ADR-0361). Omitted when false.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub joined_by_invite: bool,
    /// This person lets contacts share their card and it can be sent on (ADR-0401). Omitted when false.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub shareable_contact: bool,
    /// Changes whenever the contact's profile photo changes (ADR-0357); omitted when there is none. Read the photo
    /// with `GetPhoto`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub photo_tag: Option<String>,
    /// Agents that can read this chat (ADR-0421), for chat info; omitted when there is none on either side.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agents: Option<ChatAgentsView>,
    /// This profile blocked the contact (ADR-0319): their messages are dropped and nothing can be sent until
    /// `UnblockPerson`. Omitted when false.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub blocked: bool,
    /// Every route and delivery key for this contact has ended, so this chat can never send again: only a new
    /// invitation or lookup brings it back (ADR-0352). Omitted when false.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub lost: bool,
}

/// What an agent may do in one chat (ADR-0421). Each includes the ones before it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentAccess {
    /// Read the chat.
    Read,
    /// Also put text in the message box; the person sends it or not.
    Draft,
    /// Also ask to send: the person sees the exact text and approves each one.
    Ask,
    /// Also send by itself. What it sends is the agent's, under a RepresentationGrant, and is marked unless the person
    /// turned the mark off (ADR-0421 section 2).
    Send,
}

impl AgentAccess {
    pub(crate) fn code(self) -> u8 {
        match self {
            Self::Read => 1,
            Self::Draft => 2,
            Self::Ask => 3,
            Self::Send => 4,
        }
    }

    pub(crate) fn from_code(code: u8) -> Option<Self> {
        match code {
            1 => Some(Self::Read),
            2 => Some(Self::Draft),
            3 => Some(Self::Ask),
            4 => Some(Self::Send),
            _ => None,
        }
    }
}

/// Which agents can read one chat.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatAgentsView {
    /// This person's own, on this device or another.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub yours: Option<AgentAccess>,
    /// The contact's, as their devices reported it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub theirs: Option<AgentAccess>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentsView {
    /// This device may connect an agent: it is a current main device.
    pub can_connect: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mine: Option<AgentView>,
    pub others: Vec<RemoteAgentView>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentView {
    pub name: String,
    pub connected_at: u64,
    pub expires_at: u64,
    pub chats: Vec<AgentChatView>,
    /// Contacts see a mark on what it sends by itself.
    pub marked: bool,
    /// It has every chat and sends on its own.
    pub all: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentChatView {
    pub conversation_id: String,
    pub access: AgentAccess,
    /// The contact has been told, so the client may hand this chat to the program. For another device's connection
    /// this is that device's concern and always true.
    pub ready: bool,
}

/// An agent connected on another of the person's devices.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteAgentView {
    pub device_id: String,
    pub device_label: String,
    pub name: String,
    pub connected_at: u64,
    pub expires_at: u64,
    pub chats: Vec<AgentChatView>,
    /// This device asked for it to be removed and has not heard back.
    pub removing: bool,
    /// It has every chat and sends on its own.
    pub all: bool,
}

/// What the conversation header needs to show one tracked recovery of the contact's account. No digest, epoch or
/// policy text, and no time other than whole days left on THIS device's own interval.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRecoveryView {
    /// Hex of the request digest: what `DeclinePeerRecovery` / `ConfirmPeerRecovery` name (Details only).
    pub request_id: String,
    pub state: crate::state::PeerRecoveryState,
    /// Whole days left of this device's own interval (rounded up; 0 once it ran).
    pub days_left: u64,
    /// "This isn't them" is offered.
    pub can_decline: bool,
    /// The contact must confirm ("Yes, it's them") before this can finish: Ready on Hardened or Maximum.
    pub needs_confirm: bool,
    /// The account's policy asks that contacts see a completion notice (`notify_contacts_on_completion`).
    pub notify_on_completion: bool,
}

/// Where a relationship is in first contact (`ACCEPTED_UNBOUND` until both bindings verify; ADR-0181).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RelationshipStateCode {
    AwaitingAcceptance,
    AcceptedUnbound,
    Establishing,
    Active,
    /// History brought back from a backup file: read-only, no way to send (ADR-0184).
    Restored,
}

/// `unverified`: the requester's intro key is not bound to any account yet. `bound`: it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VerificationCode {
    Unverified,
    Bound,
}

/// What a view-once message holds (ADR-0400).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ViewOnceMedia {
    Photo,
    Video,
    Voice,
}

/// A view-once message as shown. `opened` is only ever true on the receiving side.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewOnceView {
    pub media: ViewOnceMedia,
    pub opened: bool,
}

/// Classification for local history projection, decided from the accepted message create.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistoryRetention {
    Ordinary,
    Disappearing,
    ViewOnce,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "direction",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
pub enum TimelineItem {
    Outgoing {
        message_id: MessageId,
        operation_id: OperationId,
        text: String,
        sent_at: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        retention: Option<HistoryRetention>,
        /// When this device deletes the message (wall-clock ms, ADR-0318); omitted for one that does not disappear.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expires_at: Option<u64>,
        /// The disappearing timer this message implies, in seconds (ADR-0318 rule 3); omitted when it carries none. A
        /// view shows a line where it differs from the message before (ADR-0318 amendment of 2026-12-18).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timer_s: Option<u64>,
        delivery: DeliveryState,
        /// When this device got the delivery receipt (wall-clock ms, ADR-0395); omitted when none is kept.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        delivered_at: Option<u64>,
        /// When this device got the `read` receipt; only while the message shows as read.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        read_at: Option<u64>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<AttachmentView>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        presentation: Option<PresentationView>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        view_once: Option<ViewOnceView>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reply: Option<ReplyView>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        reactions: Vec<ReactionView>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        edited: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        mentions: Vec<MentionView>,
        /// The lines of `text` shown as a list (`om.rich-list.v1`, ADR-0150).
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        lists: Vec<crate::lists::ListLine>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        read_only: bool,
        /// Read from a backup file, so who wrote it is not verified (ADR-0184, ADR-0438). Always read-only.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        from_backup: bool,
        /// The person's own agent sent this without asking.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        by_agent: bool,
    },
    Incoming {
        message_id: MessageId,
        text: String,
        sent_at: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        retention: Option<HistoryRetention>,
        /// When this device deletes the message (wall-clock ms, ADR-0318); omitted for one that does not disappear.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        expires_at: Option<u64>,
        /// The disappearing timer this message implies, in seconds (ADR-0318 rule 3); omitted when it carries none. A
        /// view shows a line where it differs from the message before (ADR-0318 amendment of 2026-12-18).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        timer_s: Option<u64>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        attachments: Vec<AttachmentView>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        presentation: Option<PresentationView>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        view_once: Option<ViewOnceView>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reply: Option<ReplyView>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        reactions: Vec<ReactionView>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        edited: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        mentions: Vec<MentionView>,
        /// The lines of `text` shown as a list (`om.rich-list.v1`, ADR-0150).
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        lists: Vec<crate::lists::ListLine>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        read_only: bool,
        /// Read from a backup file, so who wrote it is not verified (ADR-0184, ADR-0438). Always read-only.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        from_backup: bool,
        /// The other person's agent sent this, and their client says to mark it (ADR-0421 section 2).
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        by_agent: bool,
    },
}

/// The message a reply answers, as this device can show it. The quoted text is read from the local copy of that message
/// when the timeline is built; it is never carried in the reply event (only the EventID is). When the original is not
/// here (never arrived, deleted, expired) `available` is false and nothing else is filled.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplyView {
    pub message_id: MessageId,
    pub available: bool,
    /// Whether the original is our own message (for "You" versus the person's name).
    #[serde(default)]
    pub outgoing: bool,
    /// The start of the original's text, bounded (`REPLY_PREVIEW_CHARS`). Empty for an attachment-only original.
    #[serde(default)]
    pub preview: String,
    /// The original carries at least one attachment.
    #[serde(default)]
    pub has_attachment: bool,
}

/// One reaction on a message: how many people have it set (at most two in a one-to-one chat) and whether we are one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReactionView {
    pub key: String,
    pub count: u32,
    pub mine: bool,
}

/// Characters of the original shown in a quoted block.
pub const REPLY_PREVIEW_CHARS: usize = 140;

/// Where an attachment's bytes are. "Stored for later" is a hand-over to a store with a lifetime, not delivery
/// (ADR-0150): a message can be delivered while its attachment is no longer there, and the reverse.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttachmentState {
    /// Ours, not yet stored by the BlobStore.
    Uploading,
    /// Ours, stored by the BlobStore until `stored_until`; the other person can fetch it until then.
    StoredForLater,
    /// Theirs (or our other device's): fetched only when the host asks for it.
    Remote,
    /// Theirs, and offered directly: it can be fetched only while the sender is online (nothing is stored for later).
    RemoteDirect,
    /// Ours, too big for the delivery service: waiting to be sent while the other person is online.
    WaitingForRecipient,
    /// Ours: being sent to the other person right now.
    Transferring,
    /// Ours: their device says it has it, and nothing has checked that yet (ADR-0194).
    PeerSaysReceived,
    /// Ours: their device checked the file and has it (an authenticated receipt). That device only, not a copy kept
    /// anywhere else.
    DeliveredLocally,
    /// Ours: they said they had it, the offer lapsed, and it was never confirmed.
    NotConfirmed,
    /// Ours: no longer offered (taken back, or not fetched in time).
    NotOffered,
}

/// How a file may travel, decided before anything is sealed or sent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum AttachmentPlanView {
    /// Through the delivery service, as usual.
    Spool,
    /// Too big for the delivery service: not sent that way. It can be offered to go straight to the other person while
    /// they are online. `limit` is the largest file the service takes (0: none is set up).
    OfferDirect {
        limit: u64,
    },
    /// Cannot be sent at all; `limit` is the largest file OM can send (0 for an empty file).
    TooLarge {
        limit: u64,
    },
    Empty,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectOfferView {
    pub conversation_id: String,
    pub message_id: String,
    pub blob_id: String,
    pub size: u64,
    pub state: AttachmentState,
    /// Wall ms after which the offer lapses.
    pub expires_at: u64,
    /// True after a restart until the host hands the file back (`Core::arm_direct_offer`): nothing is served meanwhile.
    pub needs_file: bool,
}

/// Everything here is sender-authored display data except `size` (which the fetched object is checked against).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentView {
    pub index: u32,
    pub blob_id: String,
    pub media_type: String,
    /// Plaintext bytes. The store sees `size` plus a fixed 16 bytes, so size is NOT hidden from it.
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub filename: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<u64>,
    pub state: AttachmentState,
    /// Wall ms the BlobStore said it keeps our copy until (outgoing only; a display hint).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stored_until: Option<u64>,
}

/// One large file sent as the message's attachments, in order (ADR-0422).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FilePiecesView {
    pub size: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoNoteView {
    pub attachment_index: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceNoteView {
    pub attachment_index: u32,
    /// Untrusted, bounded hint (16..256 samples); the client may regenerate it from the audio.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub waveform: Option<Vec<u8>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocationCardView {
    pub lat_e7: i32,
    pub lon_e7: i32,
    /// The canonical `geo:` token, the same text the message carries.
    pub geo: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub accuracy_m: Option<u32>,
    /// Sender-authored annotation; it never replaces showing the point.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// A live location as its message currently states it (ADR-0405). Times are in milliseconds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveLocationView {
    pub until: u64,
    /// The sender's clock at the version shown.
    pub updated_at: u64,
    /// Absent once the sender ended it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub point: Option<LocationCardView>,
    /// Ours only: the other person's Beacon is too old to take moves, so they have where we started.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub refused: bool,
}

/// A live location this device is sharing now in one chat, so that it can be moved and stopped.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveShareView {
    pub message_id: MessageId,
    pub until: u64,
}

/// A status in one chat that has not ended (ADR-0405). One we sent has one of these in each chat it went to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusView {
    pub message_id: MessageId,
    pub outgoing: bool,
    pub text: String,
    pub sent_at: u64,
    pub until: u64,
}

/// V1 presentation of a message, present only while its extensions are valid for the message as it currently reads.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresentationView {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub voice_note: Option<VoiceNoteView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub location_card: Option<LocationCardView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub link_preview: Option<LinkPreviewView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub contact_card: Option<ContactCardView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub video_note: Option<VideoNoteView>,
    /// The attachments are one file sent in pieces (`om.file-pieces.v1`, ADR-0422).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_pieces: Option<FilePiecesView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub live_location: Option<LiveLocationView>,
    /// The author marked the message as forwarded (ADR-0440). Gone once the message is edited.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub forwarded: bool,
    /// Whose words the forwarder says these are (ADR-0442): a name they wrote into the message, never checked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forwarded_from: Option<String>,
}

impl PresentationView {
    /// The words a person marked as forwarded are no longer those once they are edited (EVENT_MODEL extension rule 6).
    pub(crate) fn end_forward(&mut self) {
        self.forwarded = false;
        self.forwarded_from = None;
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactSharingView {
    pub enabled: bool,
}

/// Where a shared contact card stands for the person looking at it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContactCardState {
    /// It can be connected to.
    Connect,
    /// A request was already sent from this card.
    Requested,
    /// This person is already a contact.
    Contact,
    /// It is this person's own card.
    Own,
    /// This person shared it; nothing to press.
    Shared,
    Expired,
}

/// Someone's contact card shared into a chat (ADR-0401). `name` is what its subject calls themselves; it is signed by
/// the card's own key and proves nothing about who they are.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactCardView {
    pub name: String,
    pub expires_at: u64,
    pub state: ContactCardState,
    /// The card says who shared it: its subject will see that name on a request made with it (ADR-0435).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub introduces: bool,
}

/// A sender-built link card (ADR-0320). Nothing here was fetched by this device; `host` is read from `url` itself.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkPreviewView {
    pub url: String,
    pub host: String,
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_attachment_index: Option<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConversationView {
    pub summary: ConversationSummary,
    pub timeline: Vec<TimelineItem>,
    /// This profile's AccountID for private, in-person comparison in an active chat.
    #[serde(rename = "ownAccount", skip_serializing_if = "Option::is_none")]
    pub own_account: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntroductionRequest {
    pub id: String,
    pub from: PersonId,
    /// A label the requester chose for itself. Never verified.
    pub display_name: String,
    pub verification: VerificationCode,
    /// True when the request came through this profile's public address (ADR-0290), which anyone who knows it can use.
    /// False when it came through an invite link this profile made.
    #[serde(default)]
    pub via_address: bool,
    /// True when the request came through this profile's contact card, which a contact passed on (ADR-0401).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub via_contact_card: bool,
    /// The contact who shared that card and signed that they introduced this requester, as this person shows them.
    /// Set only when the signature checked against that contact's current devices (CONTACT_SHARING §3, ADR-0435).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub introduced_by: Option<String>,
    /// Blocked while pending (ADR-0362): not waiting for an answer, and can be unblocked until it expires.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub blocked: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmationView {
    pub nonce: String,
    pub expires_at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntroductionLoadView {
    pub throttled: bool,
    pub dropped: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProfileSummary {
    pub id: ProfileId,
    pub label: String,
}

/// Display-once secret; returned only until ConfirmRecoveryKeyStored.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryKeyView {
    pub key_operation_id: OperationId,
    pub groups: Vec<String>,
    /// The key sheet text (ADR-0200) when this account has a recovery place; absent when the key is shown alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sheet: Option<String>,
    /// The second written code (ADR-0443): present under Maximum Privacy, saved and confirmed after the first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relationship_sheet: Option<String>,
    /// The safety code is confirmed; the second code is what is left.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub safety_confirmed: bool,
}

impl core::fmt::Debug for RecoveryKeyView {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("RecoveryKeyView")
            .field("key_operation_id", &self.key_operation_id)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteView {
    pub operation_id: OperationId,
    pub link: String,
    pub expires_at: u64,
}

/// A published address (ADR-0290).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressView {
    pub operation_id: OperationId,
    pub address: String,
    /// The Home that holds the address's descriptor and receives its requests.
    pub directory: String,
    /// The domain is not the Home's own: the line its well-known document needs (`names` member), which the person
    /// publishes at `https://<domain>/.well-known/om`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub well_known: Option<String>,
    /// When the current ticket ends; the address is renewed before then while the app runs.
    pub renews_by: u64,
}

/// A finished address lookup: what the person sees before sending a request (ADR-0290).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressLookupView {
    pub operation_id: OperationId,
    pub address: String,
    /// The self-chosen name in the descriptor: a claim, never an identity.
    pub label: String,
    /// The Home that answers requests for the address.
    pub intro_service: String,
    /// The address answered with another key than the last time this profile wrote to it.
    pub key_changed: bool,
    /// An address this profile wrote to that looks the same (UTS #39 skeleton).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub looks_like: Option<String>,
}

/// An address as typed, checked (ADR-0290).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressCheckView {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<crate::discovery::AddressError>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HomeObserverCode {
    SponsorSeesMetadata,
    HostSeesMetadata,
    HostSeesCiphertext,
    NoThirdParty,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClientOriginChoiceCode {
    DefaultOrigin,
    IndependentOriginAvailable,
    IndependentOriginActive,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeSummary {
    pub tier: String,
    pub observers: Vec<HomeObserverCode>,
    pub migration_available: bool,
    pub client_origin_choice: Vec<ClientOriginChoiceCode>,
}

// Devices and recovery (ACCOUNT_CONTINUITY_AND_CONTROL.md, RECOVERY_AND_BACKUP_POLICY.md).

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceRole {
    Control,
    Messaging,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceStateCode {
    Active,
    Quarantined,
    RevocationPending,
    Revoked,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LastSeenClass {
    Now,
    Recent,
    ThisWeek,
    ThisMonth,
    LongAgo,
    Never,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceActionCode {
    Promote,
    RevokeWithApproval,
    Suspend,
    Revoke,
    /// Try again now to tell this device about a newly linked device (ADR-0193).
    RetryNotice,
}

/// Whether a device has been told about the devices added to the account (ADR-0193 section 10).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceNoticeState {
    /// Nothing is owed to it.
    #[default]
    Told,
    /// A notice is owed and not yet acknowledged ("Not told yet").
    Owed,
    /// It is paused (quarantined); it will be told when it is active again.
    Held,
    /// The approval that added it never reached it ("Not set up yet"): it holds no keys and cannot take part. Removing
    /// it is the way out; a new link starts again.
    NotSetUp,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceCautionCode {
    SuspendWouldFreeze,
    LastVotingController,
    HistorySyncUnavailable,
    LongIdle,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSummary {
    pub id: DeviceId,
    pub label: String,
    pub role: DeviceRole,
    pub state: DeviceStateCode,
    pub is_current: bool,
    pub enrolled_at: u64,
    pub last_seen: LastSeenClass,
    pub actions: Vec<DeviceActionCode>,
    pub cautions: Vec<DeviceCautionCode>,
    #[serde(default)]
    pub notice_state: DeviceNoticeState,
    /// Wall ms of the last try to tell this device, when one was owed and tried.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_attempt_at: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AccountControlStateCode {
    Normal,
    ControlConflict,
    SafetyFreeze,
    ForkDetected,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkRequestState {
    AwaitingApproval,
    PendingAuthorization,
    Approved,
    Rejected,
    Expired,
}

/// What a device sees about a device-link request: the approving device (it holds the request) and the asking device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkRequestView {
    pub request_id: String,
    pub operation_id: OperationId,
    pub device_label: String,
    /// Derived by Core from the ceremony transcript; both devices show the same code.
    pub verification_code: String,
    pub expires_at: u64,
    pub state: LinkRequestState,
    /// The new device asks to use this person's Beacon instead of one of its own (ADR-0377).
    pub shares_beacon: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkOfferState {
    WaitingForScan,
    AwaitingApproval,
    Linked,
    Rejected,
    Expired,
}

/// What the device that offered a link shows while it waits for the other device (D24: the existing device offers).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkOfferView {
    pub operation_id: OperationId,
    pub link: String,
    pub expires_at: u64,
    pub verification_code: Option<String>,
    pub state: LinkOfferState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistoryRole {
    /// This device produced the snapshot for a newly linked device.
    Sender,
    /// This device is the newly linked one and receives it.
    Receiver,
}

/// Progress of a `DeviceHistorySnapshot` transfer (MULTI_DEVICE_SYNC "History transfer"). Counts only: no content.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryTransferView {
    pub role: HistoryRole,
    pub chunks_total: u32,
    /// Receiver: chunks processed (including ignored ones). Sender: equal to `chunks_total` once deposited.
    pub chunks_done: u32,
    /// Receiver: chunks ignored whole (a codec this implementation does not know, or malformed).
    pub chunks_ignored: u32,
    pub messages_added: u32,
    /// Receiver: chunk indices not yet counted (`chunks_total` minus those counted).
    pub chunks_missing: u32,
    pub state: HistoryTransferState,
}

/// Where a history transfer stands. `Degraded` is the explicit end state of a transfer whose time ran out with chunk
/// indices missing: the device keeps what arrived, nothing more will come, and the UI says the history is partial.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HistoryTransferState {
    InProgress,
    Complete,
    Degraded,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceNoticeCode {
    DeviceLinked,
    /// Another device has an agent connected (ADR-0129 rule 7); shown while it is, with no dismiss.
    AgentConnected,
}

/// A non-suppressible notice that a device joined this account (DeviceEnrollmentNotice, ceremony `link_ceremony`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceNoticeView {
    pub code: DeviceNoticeCode,
    pub device_id: String,
    pub label: String,
    pub at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevicesView {
    pub control_state: AccountControlStateCode,
    pub devices: Vec<DeviceSummary>,
    pub link_requests: Vec<LinkRequestView>,
    pub notices: Vec<DeviceNoticeView>,
    /// The strict reading of ADR-0193 section 8 is on for this device.
    #[serde(default)]
    pub strict_notice: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub controller_change: Option<ControllerChangeView>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub can_join_controller_change: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub recovery_key_replacement_needed: bool,
    /// Recovery needs a new safety code, which comes before a second main device (ADR-0374, amendment 2026-12-24).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub new_code_before_main_device: bool,
    /// This identity's AccountID in hex: the target of a `CloseIdentity` confirmation (ADR-0294).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account_id: Option<String>,
    /// This device alone holds the vote to close the identity (ADR-0294 rule 3). False on an account with more
    /// controllers, while the account is forked or frozen, and once it is closed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub can_close_identity: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControllerChangeView {
    pub request_id: String,
    pub device_id: DeviceId,
    pub remove: bool,
    pub host: bool,
    pub waiting: bool,
    pub verification_code: Option<String>,
    pub link: Option<String>,
    /// Set when the change is a new safety code: what the person decides on.
    #[cfg(feature = "recovery-replace-quorum")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replace_code: Option<ReplaceCodeView>,
}

/// "Replace the safety code?" (ADR-0231 section 4). Never the code, a capability or the kit.
#[cfg(feature = "recovery-replace-quorum")]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceCodeView {
    pub parent_generation: u64,
    /// The first 8 bytes of the parent state's hash.
    pub parent_fingerprint: String,
    pub parent_epoch: u64,
    pub epoch: u64,
    pub parent_delay_seconds: u64,
    pub delay_seconds: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryPolicyState {
    On,
    Pending,
    OffExplicit,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryCustodianView {
    pub code: RecoveryCustodianCode,
    pub distribution_bound: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryStatusView {
    pub policy: RecoveryPolicyState,
    pub custodians: Vec<RecoveryCustodianView>,
    pub scopes: Vec<RecoveryScope>,
    pub activation_delay_ms: u64,
    pub recovery_key_saved: bool,
    pub requests: Vec<RecoveryRequestView>,
    /// Set only on a recovering device that has entered its key (`BeginRecovery`): the restricted recovery state.
    /// Absent otherwise, so existing readers are unaffected.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recovering: Option<RecoveringView>,
    /// How far this account's recovery record is: present only when the account keeps one (it has a recovery place).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub record: Option<RecoveryRecordCode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alerts: Option<RecoveryAlertsCode>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub earlier_code_used: bool,
    /// The kept record leaves contacts out (Maximum Privacy): reaching them again after a recovery is limited
    /// (ADR-0225 section 4.3).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reconnection_limited: bool,
    /// The current safety code has a second code (ADR-0443): contacts come back only with it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub relationship_code: bool,
    /// A recovery finished with the contacts still sealed: the second code opens them.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub locked_contacts: bool,
}

/// Current recovery inbox health on a main device (ADR-0226 §1).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryAlertsCode {
    Checking,
    Ready,
    NeedsAttention,
}

/// The state of the recovery record kept at the Home (ADR-0199 section 6), in the words Settings uses.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryRecordCode {
    FinishingSetup,
    Ready,
    NeedsAttention,
    NeedsNewKey,
    /// Over the size limit even without contacts: nothing is written (ADR-0199 section 3).
    TooLarge,
}

/// The restricted recovery state of a device that has entered a recovery key but has no account yet.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveringView {
    /// The Home address the person entered, or the one the sheet names.
    pub home: String,
    /// How the lookup of the account's record stands.
    pub stage: crate::state::JoinStage,
    /// The device cannot send as the identity (always true here); the record and the request are still to come.
    pub restricted: bool,
    /// What the record's evidence amounts to against the owner's own checkpoint (ADR-0202): only `pinned` can finish.
    #[serde(default)]
    pub evidence: crate::state::EvidenceStage,
    /// Where this device's own attempt stands, once one was asked for.
    #[serde(default)]
    pub attempt: Option<crate::state::AttemptState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancelled_attempt_id: Option<OperationId>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub floor_cleanup_pending: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub veto_check_incomplete: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub retry_from_verified_head: bool,
    /// Milliseconds of this device's own interval still to run (monotonic credit only), once an attempt is waiting.
    #[serde(default)]
    pub remaining_ms: Option<u64>,
    /// The approval exchange with a surviving controller, once this device joined one (ADR-0203).
    #[serde(default)]
    pub approval: Option<RecoveryApprovalView>,
    /// The sealed contact list of a two-code record (ADR-0443); absent when there is none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contact_list: Option<ContactListCode>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContactListCode {
    /// Sealed, and no second code was typed.
    Locked,
    /// The typed second code opens it.
    Open,
    /// The typed second code belongs to the sheet, but no saved copy opens with it.
    Unreadable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalCode {
    WaitingForController,
    Receiving,
    Done,
    Failed,
    Expired,
}

/// The restricted device's side of the approval exchange: where it stands and the six digits to compare.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryApprovalView {
    pub state: ApprovalCode,
    pub verification_code: Option<String>,
    pub expires_at: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalOfferCode {
    WaitingForDevice,
    AwaitingConfirmation,
    Approved,
    Declined,
    Failed,
    Expired,
}

/// What the surviving controller shows: the link while it waits, then the code and the request to confirm.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryApprovalOfferView {
    pub operation_id: OperationId,
    pub link: Option<String>,
    pub expires_at: u64,
    pub verification_code: Option<String>,
    /// The request digest `ConfirmRecovery` names, once a proposal arrived and verified.
    pub request_id: Option<String>,
    pub state: ApprovalOfferCode,
}

impl core::fmt::Debug for RecoveryApprovalOfferView {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("RecoveryApprovalOfferView")
            .field("operation_id", &self.operation_id)
            .field("state", &self.state)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryRequestDirection {
    Incoming,
    Outgoing,
}

/// `stale` is an addition to the platform's `waiting | completed | vetoed | cancelled`: the account moved on and the
/// request was dropped (a device was enrolled or revoked meanwhile, or the parent head moved).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryRequestStateCode {
    Waiting,
    Completed,
    Vetoed,
    Cancelled,
    Stale,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryRequestView {
    /// Hex of the request digest (`OM-RECOVERY-REQUEST-HASH-v1`); what `VetoRecovery` / `ConfirmRecovery` name.
    pub request_id: String,
    pub operation_id: Option<String>,
    pub direction: RecoveryRequestDirection,
    pub scope: RecoveryScope,
    pub custodian: RecoveryCustodianCode,
    /// Wall-clock display hint of this verifier's first observation.
    pub started_at: u64,
    /// This verifier's own earliest completion: now + (delay - credited monotonic time). Never a Home or request time.
    pub activates_at: Option<u64>,
    pub state: RecoveryRequestStateCode,
    pub can_stop: bool,
    /// The delay has run with no veto, and no recovery-signed successor is held yet to apply.
    pub ready: bool,
}
