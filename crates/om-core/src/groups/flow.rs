// SPDX-License-Identifier: MPL-2.0
//! Ordinary groups, slice 3 (ADR-0177): the invite, accept, add, leave, remove and group-text flow in Core.
//!
//! Sans-IO. The host calls [`AppState::group_do`] with a typed [`GroupIntent`], feeds what arrived to
//! [`AppState::group_receive`] and sends every [`Outbound`] in the reply; [`AppState::group_query`] answers typed
//! queries. Nothing here touches the network, a clock or an RNG other than through [`GroupCtx`].
//!
//! What this module decides (groups plan, "Slice 3 build status"):
//!
//! * **Consent first** (ADR-0128 rule 5, GROUP_CHAT_ARCHITECTURE "Adding a person"): an invitation travels over an
//!   existing 1:1 relationship and only an `Active` one will do (`AcceptedUnbound` is refused: the peer's account
//!   is not yet bound, INVITES section 5.1). Only after the invitee accepts and releases KeyPackages is the Add
//!   committed (through the ADR-0163 journal). A Welcome that no accepted invitation of ours precedes is dropped.
//! * **D-g6** the invitation needs `room.invite` (registry operation `control.member.invite`); the Add itself is
//!   the `member.admit` intent and keeps the registry's `room.manage_admission`. Both must hold: the conservative
//!   reading of a disagreement the text does not settle.
//! * **D-g13** the signed `GroupControlIntent` travels with its Commit in one [`GroupWire::Commit`]; the receiver
//!   derives the acting account from its own device directory, never from the sender's claim.
//! * No pairwise-fan-out group mode (G1): a group text message is one engine ciphertext
//!   ([`GroupCrypto::encrypt_application`]) wrapped per recipient device by delivery.
//!
//! The wire payloads of [`GroupWire`] are Core-internal JSON and are NOT a frozen wire: which 1:1 object type
//! carries them is an open design question (plan, "Slice 3 build status").

use super::converge::{Sent, label_of};
use super::journal::{CommitPlan, ReceiveOutcome};
use super::mls::{CryptoEnv, GroupCrypto, MlsError};
use super::queue::QueueHome;
use super::rejoin::RejoinView;
use super::room::{self, Change, Notice, Setting};
use super::{
    GenesisParams, GroupError, GroupState, Intent, Principal, R, RoleDef, apply, err, genesis, op,
};
use crate::crypto::cbor::{self, V};
use crate::crypto::rng::{RngCore, fill};
use crate::crypto::sig::DeviceSigner;
use crate::crypto::{hex, unhex};
use crate::events;
use crate::state::{AppState, AttachRec, RelState};
use om_codec::{Value, encode};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

mod history;
mod keys;
mod queue;
pub use history::{EarlierMessage, EarlierView, GroupHistoryRec, HistoryFetch, HistoryUpload};
pub use queue::{QueueBell, QueueDone, QueueRotate, QueueWork, QueueWrite};
mod links;
mod member_invite;
pub(crate) use links::MAX_ASKS as MAX_LINK_ASKS;
pub use links::{
    GroupLinkRec, LinkAsk, LinkJoin, LinkPreview, LinkServer, LinkState, LinkView, ViaLink,
};
pub(super) use member_invite::MemberInvite;
#[cfg(feature = "services")]
mod members;
#[cfg(feature = "services")]
mod scope;
mod topics;
#[cfg(feature = "services")]
pub(crate) use topics::ADMIN_EXTRA as SCOPE_ADMIN_CAPS;
pub(crate) use topics::TOPIC_CAPS_ADMIN;

/// Live invitations a person may hold at once (Incoming, not yet answered): a bound, not a design number.
const MAX_OPEN_INCOMING: usize = 16;
const CAP_POST: &str = "room.post";
const CAP_REPLY: &str = "room.reply";
const CAP_REACT: &str = "room.react";
const CAP_UPLOAD: &str = "room.upload";
/// Letting an invited person in (registry operation `control.member.admit`).
const CAP_ADMIT: &str = "room.manage_admission";
const CAP_PIN: &str = "room.pin";
const CAP_MODERATE: &str = "room.redact_others";
/// `moderation.redact` (frozen W1 body `ModerationRedact`).
const K_REDACT: u64 = 7;
/// `pin.set` (frozen W1 body `PinSet`).
const K_PIN: u64 = 6;
/// Polls kept open for tallying (ADR-0223 section 6). Closed polls are not counted: they stay in the Room's message log as ordinary
/// messages with their final tally, under the log's own retention, never dropped to make room.
const MAX_POLLS: usize = 64;
/// Vote registers kept per poll (ADR-0223).
const MAX_POLL_VOTES: usize = 64;
/// Longest message text, in bytes (the same bound a text message has always had here).
pub(crate) const MAX_TEXT_BYTES: usize = 8192;
/// Announced Room-setting changes kept per Room.
const MAX_NOTICES: usize = 64;
/// An admin's title is a role's display name: the wire allows 128 bytes.
const MAX_TITLE: usize = 128;

fn mls<T>(r: Result<T, MlsError>) -> R<T> {
    r.map_err(|e| GroupError(e.0))
}
fn h(x: &[u8]) -> String {
    hex(x)
}
fn un(x: &str) -> R<Vec<u8>> {
    unhex(x).map_err(|_| GroupError("record_corrupt"))
}

// ---- records (AppState, all serde-default additive) ------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InviteDir {
    Outgoing,
    Incoming,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InviteState {
    Offered,
    Accepted,
    Declined,
    /// Outgoing: the Add Commit is prepared and not yet accepted by ordering.
    Admitting,
    /// Outgoing: added. Incoming: joined.
    Done,
    /// Outgoing: the person said yes and no admin's device answered in time (ADR-0372). Inviting them again is a new
    /// invitation.
    Expired,
}

/// One device's release for a group: its KeyPackage and the device public key its signatures verify under.
/// The fields are claims, never authority: `group_admit` proves the KeyPackage's own leaf (DeviceID, signature key)
/// against the invitee's validated head and refuses a release that disagrees.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRelease {
    pub device: String,
    pub key_package: String,
    pub pk: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupInviteRec {
    pub id: String,
    pub conversation_id: String,
    pub group_name: String,
    pub dir: InviteDir,
    pub state: InviteState,
    pub relationship_id: String,
    /// The other person's account (hex): the invitee on an outgoing record, the inviter on an incoming one.
    pub peer_account: String,
    #[serde(default)]
    pub releases: Vec<DeviceRelease>,
    /// Outgoing: the journal intent of the Add.
    #[serde(default)]
    pub intent_id: Option<String>,
    pub created_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) rejoin: Option<String>,
    /// The crypto profile of the Room the invitation is for (ADR-0306 rule 4); the KeyPackage is made for it.
    #[serde(default = "classical_profile")]
    pub profile: u64,
    /// An admin said yes where one must (`join_rule` 2).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub approved: bool,
    /// The `signed-GroupInviteOffer` (ADR-0372) this invitation carries, when the inviter cannot add people alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offer: Option<String>,
    /// Outgoing: the `signed-GroupInviteConsent` that answered it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub consent: Option<String>,
    /// When the consent was given, in seconds as the person's device said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub given_at: Option<u64>,
    /// Outgoing: this device asks the admins' devices, one after the other (ADR-0372).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask: Option<Ask>,
    /// Outgoing, on an admin's device: the member (account, hex) whose invitation this device completes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invited_by: Option<String>,
    /// Incoming: not an invitation but a request of this person through a group link (ADR-0373).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<LinkJoin>,
    /// Outgoing, on an admin's device: the person asked through this link; `invited_by` is who made it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via_link: Option<ViaLink>,
    /// Between the devices of one account (ADR-0380), the other device (hex): the one invited on an outgoing record, an
    /// admin's included, and the one that invited this device on an incoming one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own_device: Option<String>,
}

/// Requests made so far, and when the next one is due.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ask {
    pub tries: u32,
    pub next_ms: u64,
    /// When the person's answer arrived.
    pub since_ms: u64,
}

fn classical_profile() -> u64 {
    super::migration::CLASSICAL_GROUP_PROFILE
}

/// ADR-0284 rules 1 to 3: whether a group still fits its profile's `max_group_members` after `adding` leaves. The
/// limit counts MLS leaves (every device of every member). It is read for the admission of a new member only; a current
/// member's own device is never refused by it. Every member reads the same parent tree, so every member decides alike.
/// `product_cap` is this device's own lower cap when it admits (ADR-0324 rule 3); a receiver passes `None`, because a
/// product cap must never make two members decide one Commit differently.
fn leaves_fit(
    engine: &dyn GroupCrypto,
    gid: &[u8],
    adding: usize,
    product_cap: Option<u64>,
) -> R<bool> {
    let profile = mls(engine.group_profile(gid))?;
    let registry = super::migration::registry_pins(profile).and_then(|p| p.max_group_members);
    let Some(max) = [registry, product_cap].into_iter().flatten().min() else {
        return Ok(true);
    };
    let now = mls(engine.members(gid))?.len();
    Ok(u64::try_from(now + adding).unwrap_or(u64::MAX) <= max)
}

/// ADR-0314 decision 3.1: whether one Commit may add `adding` new leaves to this group, by its profile's
/// `max_commit_adds`. Sender and receiver read the same registry value, so they decide alike.
fn adds_fit(engine: &dyn GroupCrypto, gid: &[u8], adding: usize) -> R<bool> {
    let profile = mls(engine.group_profile(gid))?;
    Ok(super::migration::registry_pins(profile)
        .and_then(|p| p.max_commit_adds)
        .is_none_or(|k| u64::try_from(adding).unwrap_or(u64::MAX) <= k))
}

/// The leaf cap this device applies when it admits (ADR-0324 rule 3; the values are in ADR-0369 "Size" and its amendment).
/// Never above the profile's own limit, which [`leaves_fit`] also reads.
fn product_leaf_cap(large_rooms: bool, queued: bool) -> u64 {
    if large_rooms && queued {
        super::PRODUCT_LEAF_CAP_QUEUE
    } else if large_rooms {
        super::PRODUCT_LEAF_CAP_LARGE
    } else {
        super::PRODUCT_LEAF_CAP
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupDeviceRec {
    pub account: String,
    pub pk: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RoomAttachment {
    /// The first file. `None` for a text message that only carries a presentation extension (a link preview).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attachment: Option<AttachRec>,
    /// The files after the first (an older record has only the first).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub more: Vec<AttachRec>,
    pub extension: Option<String>,
    /// Sent from here as ordinary files, so a WebP without an expressive extension is not a fallback.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub plain: bool,
}

impl RoomAttachment {
    pub(crate) fn files(&self) -> impl Iterator<Item = &AttachRec> {
        self.attachment.iter().chain(&self.more)
    }
}

/// A group message being sent: text, files, or both.
pub(crate) struct RoomMessage<'a> {
    pub text: &'a str,
    /// Uploaded files, in order.
    pub files: Vec<AttachRec>,
    pub reply_to: Option<&'a str>,
    pub mentions: &'a [GroupMention],
    /// The key-23 map: a voice-note hint or a link preview.
    pub extension: Option<V>,
    /// The Room topic it is sent in; without one a reply takes the topic of what it answers.
    pub topic: Option<&'a str>,
    /// The reply thread it is written in (its first message); without one a reply stays in the thread of what it answers.
    pub thread: Option<&'a str>,
    /// An expressive send; it takes the place of `extension` when every recipient can render it.
    pub presentation: Option<&'a crate::expressive::Presentation>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupMsg {
    pub id: String,
    pub sender_account: String,
    pub sender_device: String,
    pub epoch: u64,
    pub text: String,
    pub at_ms: u64,
    pub outgoing: bool,
    /// `reply_to` of the create: the id of a message of this Room (an EventID, hex). Whether it is still here is read by the
    /// viewer from the messages it holds; nothing of the original travels with the reply.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<String>,
    /// `thread_root_event_id` of the create: the message of this Room whose reply thread this one is in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_root: Option<String>,
    /// One register per (member account, reaction key), the latest by `(sending epoch, EventClock)` wins; a removal is kept so a
    /// late older add cannot revive it (EVENT_MODEL `reaction.set`).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reactions: Vec<GroupReactionRec>,
    /// An accepted `message.edit` replaced the text.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub edited: bool,
    /// Present when this message is a poll (kind 8): its options, rule and the vote registers (ADR-0223). `text` is its question.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub poll: Option<GroupPollRec>,
    /// The poll as the person using this device sees it; filled when messages are read, never stored.
    #[serde(skip)]
    pub poll_view: Option<GroupPollView>,
    /// Safe attachment metadata filled when messages are read: the id the attachment API takes, and the files.
    #[serde(skip)]
    pub attachment_view: Option<(String, Vec<crate::api::AttachmentView>)>,
    /// What a view-once message holds (ADR-0404). Its file record is dropped once opened here or on a sibling.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view_once: Option<crate::api::ViewOnceMedia>,
    /// The view-once message as shown; filled when messages are read, never stored.
    #[serde(skip)]
    pub view_once_view: Option<crate::api::ViewOnceView>,
    /// Voice note or link preview, filled when messages are read (ADR-0368).
    #[serde(skip)]
    pub presentation: Option<crate::api::PresentationView>,
    /// A locally sent sticker or loop committed without expressive presentation.
    #[serde(skip)]
    pub expressive_fallback: bool,
    /// Ours, and released by this device from its schedule, so it says nothing about what its writer has read since
    /// (ADR-0408, ADR-0414). Filled when messages are read, never stored.
    #[serde(skip_deserializing, skip_serializing_if = "std::ops::Not::not")]
    pub scheduled: bool,
    /// Mentions of the create: character ranges of the text and the member named (ADR-0199). An edit clears them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mentions: Vec<GroupMention>,
    /// The lines of the text shown as a list (`om.rich-list.v1`, ADR-0150), read again from an accepted edit.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lists: Vec<crate::lists::ListLine>,
    /// An accepted `message.delete`: the text and reactions are cleared, the record is kept so a late edit or replay cannot
    /// bring the message back, and it is never listed.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub deleted: bool,
    /// An accepted `moderation.redact` by a member holding `room.redact_others` (ADR-0303): like a delete, but listed, so
    /// the Room shows that a moderator removed it. Engineering builds only.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub redacted: bool,
    /// Set only in the answer to a query: this person may remove it as a moderator of its topic (ADR-0434).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub moderated_here: bool,
    /// Written by a bot in the group, not by a person (ADR-0445): `sender_account` is its ServiceID. Always shown as such.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub automated: bool,
    /// Ours, and still queued when this person stopped being allowed to send it: the queued frames were dropped, so it
    /// did not reach everyone and is not tried again.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub not_sent: bool,
    /// The Room topic the message is placed in (TopicID, hex), as the topic reducer says (ADR-0303).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
    /// The shared pin register of this message (`pin.set`): kept when it is off, so a late older pin cannot revive it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin: Option<GroupPinRec>,
    /// The order of the text register: `(sending epoch, EventClock)` of the create or of the last accepted edit. A message that
    /// arrived as the older JSON text keeps `(0, 0, 0)`, so any edit is later than it.
    #[serde(default)]
    pub ord_epoch: u64,
    /// Sent by a member's agent by itself (ADR-0421 section 2): 1 shows the mark, 2 does not (its person turned it
    /// off), 0 is the member's own message.
    #[serde(default, skip_serializing_if = "crate::state::is_zero_u8")]
    pub agent: u8,
    #[serde(default)]
    pub clock_ms: u64,
    #[serde(default)]
    pub clock_logical: u32,
    /// When this device deletes the content, in wall-clock seconds (EVENT_MODEL "Expiry", groups): the sender's `expiry`,
    /// bounded by local receipt plus the Room timer in force when it arrived; 0 for content that does not disappear.
    #[serde(default, skip_serializing_if = "is_zero_s")]
    pub expires_at_s: u64,
}

/// The event kinds that are content and so follow the Room's disappearing timer: a message and a poll. Edits, reactions
/// and votes act on content and go with it.
fn disappears(kind: u64) -> bool {
    matches!(kind, events::K_CREATE | events::K_POLL_CREATE)
}

/// The tombstone of Room content that arrived already past its time: it keeps the EventID (so a second copy is
/// deduplicated) and the order, nothing else.
fn expired_record(
    id: String,
    author: &Author,
    order: (u64, u64, u32),
    delete_at_s: u64,
) -> GroupMsg {
    let mut m = GroupMsg {
        id,
        sender_account: author.account.clone(),
        sender_device: author.device.clone(),
        epoch: author.epoch,
        at_ms: author.at_ms,
        outgoing: author.mine,
        ord_epoch: order.0,
        clock_ms: order.1,
        clock_logical: order.2,
        expires_at_s: delete_at_s,
        ..GroupMsg::default()
    };
    tombstone_room_msg(&mut m);
    m
}

fn is_zero_s(n: &u64) -> bool {
    *n == 0
}

/// When a receiver deletes a Room message's content, in wall-clock seconds (EVENT_MODEL "Expiry", groups): at the
/// sender's `expiry`, and no later than receipt plus the Room timer in force on arrival. Never past `expiry`; 0 when
/// neither applies.
pub(crate) fn room_delete_at_s(expiry_s: Option<u64>, timer_s: Option<u64>, receipt_s: u64) -> u64 {
    let bound = timer_s.map(|t| receipt_s.saturating_add(t));
    match (expiry_s, bound) {
        (Some(e), Some(b)) => e.min(b),
        (e, b) => e.or(b).unwrap_or(0),
    }
}

/// Erase an expired Room message's content and keep its record, so a late or second copy, edit or reaction cannot bring
/// it back (DISAPPEARING_MESSAGES_AND_RETENTION sections 2 and 5). It is no longer listed, not even as removed.
fn tombstone_room_msg(m: &mut GroupMsg) {
    m.deleted = true;
    m.redacted = false;
    m.text.clear();
    m.mentions.clear();
    m.lists.clear();
    m.reactions.clear();
    m.reply_to = None;
    m.thread_root = None;
    m.poll = None;
    m.edited = false;
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupReactionRec {
    /// The member (AccountID, hex) who set it.
    pub account: String,
    pub key: String,
    pub present: bool,
    /// The member is the person using this device.
    pub mine: bool,
    pub epoch: u64,
    pub clock_ms: u64,
    pub clock_logical: u32,
}

/// The shared pin of one message, the latest by `(sending epoch, EventClock)` wins (ADR-0121 rule 3); the sending device
/// and EventID break a tie, so two pins made in the same instant settle alike everywhere.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupPinRec {
    pub present: bool,
    pub epoch: u64,
    pub clock_ms: u64,
    pub clock_logical: u32,
    pub tie: String,
}

/// One member's vote register in a poll, ordered by `(sending epoch, EventClock)` (ADR-0121 rule 3).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PollVoteRec {
    pub account: String,
    /// The chosen option ids; empty is a retraction.
    pub selected: Vec<u8>,
    pub epoch: u64,
    pub clock_ms: u64,
    pub clock_logical: u32,
}

/// A poll as the Room holds it: the typed create, the vote registers, and the order of the earliest accepted close.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupPollRec {
    pub options: Vec<(u8, String)>,
    pub multiple: bool,
    pub max_selections: Option<u8>,
    /// 1 immediate, 2 after_vote, 3 after_close.
    pub visibility: u8,
    /// `(sending epoch, clock ms, clock logical)` of the earliest accepted close. A vote ordered after it is not counted.
    pub closed: Option<(u64, u64, u32)>,
    pub votes: Vec<PollVoteRec>,
}

/// A poll for the screen: the counts are present only when the poll's own rule shows them to this person.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupPollView {
    pub options: Vec<(u8, String, Option<u32>)>,
    pub multiple: bool,
    pub max_selections: Option<u8>,
    pub visibility: u8,
    pub closed: bool,
    pub voters: Option<u32>,
    pub mine: Vec<u8>,
    pub can_close: bool,
}

/// One accepted topic operation of a Room, kept in arrival order so the topic reducer can be rebuilt from it (ADR-0303
/// slice 1). `kind` is the event kind (1 for a message that was moved, as it was sent, 11 to 14 for the topic kinds);
/// `caps` are the topic capabilities the sender held when it was accepted, so a replay authorizes exactly as then.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupTopicRec {
    pub kind: u64,
    pub actor: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub caps: Vec<String>,
    pub clock: u64,
    pub event: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub topic: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<u8>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub top_level: bool,
}

/// A service or bridge endpoint that is a leaf of a Room (ADR-0309). Never kept in `group_devices`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupScopeEndpointRec {
    /// The principal kind: 2 service, 3 bridge.
    pub kind: u64,
    /// The service or bridge id (hex).
    pub principal: String,
    /// The endpoint key its control head lists (hex).
    pub pk: String,
}

/// A service or bridge admit whose Commit is prepared: what to record, and whose Welcome to hand out, once accepted.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupScopePending {
    pub conversation_id: String,
    pub kind: u64,
    pub principal: String,
    /// (endpoint id, endpoint key), hex.
    pub endpoints: Vec<(String, String)>,
    /// Their signed `GroupRouteRecord`s, hex (ADR-0445).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub routes: Vec<String>,
    /// A bot added from its card (ADR-0446): the installation to announce once the admit is accepted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub install: Option<GroupBotInstall>,
}

/// What the installation of an added bot names: its head, and the card the person approved (both hashes, hex).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct GroupBotInstall {
    pub head: String,
    pub card: String,
}

/// One accepted control head (kind 19) or installation record (kind 20) of a Room (ADR-0303 slice 3), as exact signed
/// bytes. Signatures were verified when it was accepted; the reducers are rebuilt from these records.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupScopeRec {
    pub kind: u64,
    /// 1 service, 2 bridge.
    pub object: u64,
    pub signed: String,
    /// Controller accounts (hex) whose signatures verified, for a head.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub approvers: Vec<String>,
    /// The device that relayed it (no trust; kept for the notices).
    pub device: String,
    pub at_ms: u64,
    /// A head carried by a member holding `room.install_service` (service) or `room.add_bridge` (bridge) while the id
    /// was not yet bound: it binds the id to this head's chain (review note N9-1).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub binds: bool,
    /// For a service's installation: the account that made it, and the memberships it and the service held when this
    /// device took the record (hex). The installation stands while both memberships do (ADR-0463).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub creator: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub creator_incarnation: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub service_incarnation: String,
}

/// What one Room shows of a service or bridge it carries (ADR-0303 slice 3; the pages are slice 4).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupScopeView {
    /// `service` or `bridge`.
    pub object: &'static str,
    pub id: String,
    /// `None` while the chain is forked.
    pub head_version: Option<u64>,
    pub frozen: bool,
    /// Endpoints active in every tip and revoked in none.
    pub usable_endpoints: usize,
    /// Runtime time of the last accepted head.
    pub observed_at_ms: u64,
    /// The live installations (a service) or mappings (a bridge) of this Room: (id, latest version).
    pub records: Vec<(String, u64)>,
    /// The name a service gives itself in its head; a claim, never identity (ADR-0446).
    pub name: Option<String>,
    /// A standing installation lets this service post (ADR-0445).
    pub posts: bool,
    /// A bot nobody's messages go to until an admin approves it again: whoever let it in has left (ADR-0463).
    pub paused: bool,
    /// The person using this device may approve it again.
    pub can_approve: bool,
    /// This account controls the service's head, so it may withdraw its keys (ADR-0447).
    pub mine: bool,
}

/// A Room topic as a member sees it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupTopicView {
    pub id: String,
    pub title: String,
    /// 1 open, 2 resolved, 3 archived.
    pub status: u8,
    pub created_by: String,
    /// The person using this device may rename it or change its status.
    pub can_manage: bool,
    /// Who moderates this topic (accounts, hex; ADR-0434).
    pub moderators: Vec<String>,
    /// The person using this device is one of them.
    pub moderating: bool,
}

impl GroupPollRec {
    /// Whether `selected` is a choice this poll accepts: known distinct option ids, one for a single poll, at most
    /// `max_selections` for a multiple one (an empty choice retracts).
    pub fn accepts(&self, selected: &[u8]) -> bool {
        let limit = if self.multiple {
            self.max_selections.map_or(self.options.len(), usize::from)
        } else {
            1
        };
        selected.len() <= limit
            && selected
                .iter()
                .all(|s| self.options.iter().any(|(i, _)| i == s))
            && selected
                .iter()
                .enumerate()
                .all(|(n, s)| !selected[..n].contains(s))
    }

    /// The tally, derived from the registers: members of the Room only, votes ordered after the close left out.
    pub fn view(&self, me: &str, can_close: bool, members: &BTreeSet<String>) -> GroupPollView {
        let counted: Vec<&PollVoteRec> = self
            .votes
            .iter()
            .filter(|v| members.contains(&v.account))
            .filter(|v| {
                self.closed
                    .is_none_or(|c| (v.epoch, v.clock_ms, v.clock_logical) <= c)
            })
            .collect();
        let mine: Vec<u8> = counted
            .iter()
            .find(|v| v.account == me)
            .map(|v| v.selected.clone())
            .unwrap_or_default();
        let closed = self.closed.is_some();
        let show = closed || self.visibility == 1 || (self.visibility == 2 && !mine.is_empty());
        GroupPollView {
            options: self
                .options
                .iter()
                .map(|(id, l)| {
                    let n = counted.iter().filter(|v| v.selected.contains(id)).count();
                    (*id, l.clone(), show.then_some(n as u32))
                })
                .collect(),
            multiple: self.multiple,
            max_selections: self.max_selections,
            visibility: self.visibility,
            closed,
            voters: show.then(|| counted.iter().filter(|v| !v.selected.is_empty()).count() as u32),
            mine,
            can_close: can_close && !closed,
        }
    }
}

/// A mention inside a Room message: the half-open character range `[start, end)` and the member's account (hex).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupMention {
    pub start: usize,
    pub end: usize,
    pub account: String,
}

fn group_reaction_order(r: &GroupReactionRec) -> (u64, u64, u32) {
    (r.epoch, r.clock_ms, r.clock_logical)
}

impl GroupMsg {
    /// The reactions as a person sees them: each key once, how many members have it set, and whether one is ours. Per member
    /// only the 16 present registers with the highest order are shown (ADR-0229 section 5).
    pub fn reaction_counts(&self) -> Vec<(String, usize, bool)> {
        let mut out: Vec<(String, usize, bool)> = vec![];
        let flags = crate::flows::social::shown_flags(
            &self.reactions,
            |r| r.account.clone(),
            |r| r.present,
            group_reaction_order,
        );
        for (r, _) in self.reactions.iter().zip(flags).filter(|(_, s)| *s) {
            match out.iter_mut().find(|v| v.0 == r.key) {
                Some(v) => {
                    v.1 += 1;
                    v.2 |= r.mine;
                }
                None => out.push((r.key.clone(), 1, r.mine)),
            }
        }
        out
    }
}

// ---- typed intents, queries, events ----------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GroupIntent {
    Create {
        name: String,
        relationship_ids: Vec<String>,
    },
    /// Create a Room from a protection profile (1 Recommended, 2 Hardened, 3 Maximum Privacy). `Create` is
    /// Recommended: one-tap join, anyone can add people, no history for new members, disappearing messages off.
    CreateWithProtection {
        name: String,
        relationship_ids: Vec<String>,
        protection: u64,
        /// Only admins can send messages from the start (the `Member` role is made without the sending capabilities).
        admins_only: bool,
    },
    /// Change one Room setting, or move the whole Room to a protection profile (one Commit per field that differs, one
    /// after another). Tightening needs only `room.manage_security_policy` (or the admission or role capability the
    /// field needs); anything that makes the Room less strict is refused with `loosening_needs_confirmation` unless
    /// `confirmed` is true, and every member is told what changed and who changed it (ADR-0189 section 3).
    RoomSetting {
        conversation_id: Vec<u8>,
        setting: Setting,
        confirmed: bool,
    },
    /// Make a link by which people ask to join (ADR-0373): `name` is what it says to whoever opens it, `expires`
    /// (seconds) is at most 366 days ahead.
    LinkCreate {
        conversation_id: Vec<u8>,
        name: String,
        expires: u64,
        max_uses: Option<u64>,
    },
    /// End a link: its maker, or anyone who may let people in.
    LinkEnd {
        conversation_id: Vec<u8>,
        join_ref: String,
    },
    /// Offer to help answer another admin's link, so that it works while that admin is away. Their device sends the key.
    LinkHelp {
        conversation_id: Vec<u8>,
        join_ref: String,
    },
    /// Ask to join through a link this person opened.
    LinkJoin {
        text: String,
    },
    /// Withdraw such a request, or take one that is over from the list.
    LinkCancel {
        invite_id: String,
    },
    /// Make a community (ADR-0415). It lists no group yet.
    CommunityCreate {
        name: String,
    },
    /// Put a group this person runs into a community they made.
    CommunityAdd {
        space_id: String,
        conversation_id: Vec<u8>,
        announcements: bool,
    },
    /// The community's maker takes a group out of it.
    CommunityRemove {
        space_id: String,
        conversation_id: Vec<u8>,
    },
    /// The community's maker gives it another name.
    /// The maker takes a member out, and puts them back (ADR-0424).
    CommunityRemoveMember {
        space_id: String,
        account: String,
    },
    CommunityAddBack {
        space_id: String,
        account: String,
    },
    CommunityRename {
        space_id: String,
        name: String,
    },
    /// An admin makes a member an admin, or stops one (ADR-0467). Naming oneself steps down.
    CommunityMakeAdmin {
        space_id: String,
        account: String,
    },
    CommunityDropAdmin {
        space_id: String,
        account: String,
    },
    /// Settle two changes made at once by keeping the version `keep`.
    CommunityResolve {
        space_id: String,
        keep: String,
    },
    /// An admin of the group takes it out of its community.
    CommunityLeave {
        conversation_id: Vec<u8>,
    },
    /// Ask to join the community this group is part of.
    CommunityJoin {
        conversation_id: Vec<u8>,
    },
    /// Leave a community this person is a member of.
    CommunityQuit {
        space_id: String,
    },
    Invite {
        conversation_id: Vec<u8>,
        relationship_id: String,
    },
    AskToRejoin {
        relationship_id: String,
        room_hint: String,
    },
    ResolveRejoin {
        request_id: String,
        agree: bool,
    },
    Accept {
        invite_id: String,
        /// Releases of this person's other devices (own-device sync delivers them).
        siblings: Vec<DeviceRelease>,
    },
    Decline {
        invite_id: String,
    },
    Leave {
        conversation_id: Vec<u8>,
    },
    /// Raise the Room's limit in place, from profile 3 to profile 4 (ADR-0328, ADR-0330): one settings Commit sent
    /// by the Room's coordinator. Refused `large_rooms_off` unless the host turned larger Rooms on (ADR-0324), and
    /// `waiting_for_coordinator` on any other device. Published and accepted like a Commit (`CommitPrepared`).
    RaiseLimit {
        conversation_id: Vec<u8>,
    },
    /// Refresh this device's own leaf in a profile-4 Room (ADR-0331; ADR-0314 rules 3.2 and 3.3). Refused
    /// `large_rooms_off` unless the host turned larger Rooms on. When to send one: `AppState::group_key_updates_due`.
    UpdateKeys {
        conversation_id: Vec<u8>,
    },
    Remove {
        conversation_id: Vec<u8>,
        account: Vec<u8>,
    },
    SendText {
        conversation_id: Vec<u8>,
        text: String,
    },
    /// A text message that answers `reply_to`, a message of this Room (D143).
    SendReply {
        conversation_id: Vec<u8>,
        text: String,
        reply_to: String,
    },
    /// A text message with mentions (ADR-0199), optionally answering `reply_to`. Each mention names a range of `text` and a
    /// current member of the Room.
    SendMentions {
        conversation_id: Vec<u8>,
        text: String,
        reply_to: Option<String>,
        mentions: Vec<GroupMention>,
    },
    /// Create a poll (ADR-0223); the spec is checked against the poll bounds before anything is sent.
    CreatePoll {
        conversation_id: Vec<u8>,
        spec: events::PollSpec,
    },
    /// Our vote in a poll of this Room: the chosen option ids, empty to take it back.
    VotePoll {
        conversation_id: Vec<u8>,
        poll_id: String,
        selected: Vec<u8>,
    },
    /// Close a poll: its author, or a member holding `room.redact_others`.
    ClosePoll {
        conversation_id: Vec<u8>,
        poll_id: String,
    },
    /// Set or remove our reaction `key` on a message of this Room (`reaction.set`, D143).
    SetReaction {
        conversation_id: Vec<u8>,
        message_id: String,
        key: String,
        present: bool,
    },
    /// Replace the text of our own message (`message.edit`, D143).
    EditMessage {
        conversation_id: Vec<u8>,
        message_id: String,
        text: String,
    },
    /// Delete our own message for everyone in the Room (`message.delete`, D143).
    DeleteMessage {
        conversation_id: Vec<u8>,
        message_id: String,
    },
    /// Pin or unpin a message for everyone in the Room (`pin.set`); needs `room.pin`.
    SetPin {
        conversation_id: Vec<u8>,
        message_id: String,
        present: bool,
    },
    /// The host reports that the prepared Commit was published to its group.
    CommitPublished {
        intent_id: String,
    },
    /// The ordering profile accepted the candidate (ADR-0163 ACCEPTED).
    CommitAccepted {
        intent_id: String,
    },
    /// Join a group call in this Room (ADR-0293): the ongoing one named by `call_id`, or, with none, start one, which
    /// needs `room.start_call`.
    JoinCall {
        conversation_id: Vec<u8>,
        call_id: Option<[u8; 16]>,
        media_flags: Option<u8>,
    },
    LeaveCall {
        conversation_id: Vec<u8>,
        call_id: [u8; 16],
    },
    /// The host's periodic call tick: catch up with Room changes and drop expired held key messages.
    CallTick,
    /// Seal one offer (1), answer (2) or ICE update (3) of this device's direct connection to the joined device `to`
    /// and send it into the Room (ADR-0300 rule 3).
    DescribeCall {
        conversation_id: Vec<u8>,
        call_id: [u8; 16],
        to: [u8; 16],
        kind: u8,
        description: Vec<u8>,
    },
    /// As the forwarding host, seal one joined device's seat in the forwarding room (ADR-0305 rule 4). `roster` is
    /// (seat, device, join number); seat 0 is this device.
    ForwardCall {
        conversation_id: Vec<u8>,
        call_id: [u8; 16],
        to: [u8; 16],
        home: String,
        room_id: [u8; 16],
        capability: zeroize::Zeroizing<[u8; 32]>,
        index: u8,
        roster: Vec<(u8, [u8; 16], u8)>,
    },
    /// Room topics (ADR-0303 slice 1, ADR-0412; `topic.create`, needs `room.create_topic`).
    /// refused `not_in_this_build`.
    CreateTopic {
        conversation_id: Vec<u8>,
        title: String,
    },
    /// `topic.update`: its creator or `room.manage_topics`.
    RenameTopic {
        conversation_id: Vec<u8>,
        topic_id: String,
        title: String,
    },
    /// `topic.status.set`: 1 open, 2 resolved, 3 archived.
    SetTopicStatus {
        conversation_id: Vec<u8>,
        topic_id: String,
        status: u8,
    },
    /// A text message placed in a topic (`message.create` key 6), optionally answering `reply_to` and naming members.
    SendInTopic {
        conversation_id: Vec<u8>,
        topic_id: String,
        text: String,
        reply_to: Option<String>,
        mentions: Vec<GroupMention>,
    },
    /// `message.topic.set`: move a message into a topic, or out of every topic with `None`.
    MoveToTopic {
        conversation_id: Vec<u8>,
        message_id: String,
        topic_id: Option<String>,
    },
    /// `moderation.redact`: remove another member's message for everyone; needs `room.redact_others`.
    Redact {
        conversation_id: Vec<u8>,
        message_id: String,
    },
    /// Remove every message `account` posted since `since_ms` (this device's clock), one `moderation.redact` each
    /// (ADR-0369). Needs `room.redact_others`.
    RemoveRecentMessages {
        conversation_id: Vec<u8>,
        account: Vec<u8>,
        since_ms: u64,
    },
    /// Where an admin approves each new person (`join_rule` 2): let in the invited person who accepted (ADR-0189
    /// section 3, ADR-0369).
    ApproveJoin {
        invite_id: String,
    },
    /// Do not let them in. Nothing is sent.
    DeclineJoin {
        invite_id: String,
    },
    /// `scope.control_head` (ADR-0307): relay one signed service (object 1) or bridge (2) control head into the Room.
    /// Checked here first exactly as every member checks it.
    PublishScopeHead {
        conversation_id: Vec<u8>,
        object: u8,
        signed: Vec<u8>,
    },
    /// `scope.installation`: announce one signed service installation (object 1) or bridge mapping (2) of this Room,
    /// with the control head it cites when the Room may not hold it yet.
    AnnounceScopeRecord {
        conversation_id: Vec<u8>,
        object: u8,
        record: Vec<u8>,
        head: Option<Vec<u8>>,
    },
    /// `control.member.admit` of service (`object` 1) or bridge (2) `id` whose accepted control head the Room holds, with
    /// one KeyPackage per endpoint (ADR-0309). Engineering builds only.
    /// Add the bot an `om:bot/` link names (ADR-0446): `blob` is the sealed card fetched from where the link says.
    AddBot {
        conversation_id: Vec<u8>,
        link: String,
        blob: Vec<u8>,
    },
    /// Withdraw every key of the bot `id` this account controls (ADR-0447): a new head revokes its endpoints.
    WithdrawBotKey {
        conversation_id: Vec<u8>,
        id: Vec<u8>,
    },
    /// Approve the paused bot `id` again (ADR-0463): this person's own installation, so they answer for it now.
    ApproveBot {
        conversation_id: Vec<u8>,
        id: Vec<u8>,
    },
    AdmitScopeMember {
        conversation_id: Vec<u8>,
        object: u8,
        id: Vec<u8>,
        key_packages: Vec<Vec<u8>>,
        /// One signed `GroupRouteRecord` per endpoint, so the Welcome and the Room's frames reach it (ADR-0445). Empty
        /// when whoever adds the service carries the Welcome there.
        routes: Vec<Vec<u8>>,
    },
    /// `control.member.remove` of a service or bridge member and every endpoint leaf of it (ADR-0309).
    RemoveScopeMember {
        conversation_id: Vec<u8>,
        object: u8,
        id: Vec<u8>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GroupQuery {
    Groups,
    Rejoin,
    /// The announced changes of a Room's settings, oldest first.
    Notices {
        conversation_id: Vec<u8>,
    },
    Group {
        conversation_id: Vec<u8>,
    },
    /// The Room's topics (ADR-0303).
    Topics {
        conversation_id: Vec<u8>,
    },
    /// The Room's services and bridges (ADR-0303 slice 3); empty outside engineering builds.
    Scope {
        conversation_id: Vec<u8>,
    },
    Invites,
    /// The communities this person made or has a group in (ADR-0415).
    Communities,
    /// What a link says, read on this device alone (ADR-0373).
    LinkPreview {
        text: String,
    },
    Messages {
        conversation_id: Vec<u8>,
    },
    /// Who changed what: the settings of [`GroupQuery::Notices`] and who was added or removed, oldest first
    /// (ADR-0369). Only what this device saw happen.
    RecentChanges {
        conversation_id: Vec<u8>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupSummary {
    pub conversation_id: String,
    pub name: String,
    pub members: usize,
    pub invited: usize,
    pub epoch: u64,
    /// Present while this device holds the group's photo; changes with it (ADR-0437).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub photo_tag: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemberView {
    pub account: String,
    pub roles: Vec<String>,
    /// `member` or `invited` (an invited person is shown, but is not in the group).
    pub status: &'static str,
    /// The name this device's own contact list gives that account, as the 1:1 chat shows it (ADR-0189: no new metadata; a
    /// name is never sent or taken from the Room). `None` when this device has no contact for the account.
    pub display: Option<String>,
    /// This account is the person using this device.
    pub you: bool,
    /// The person using this device may make this member an admin now.
    pub can_make_admin: bool,
    /// The person using this device may take this member's admin role away now.
    pub can_remove_admin: bool,
    /// Holds the `Admin` role or a role of their own (ADR-0369).
    pub admin: bool,
    /// In charge of the group.
    pub owner: bool,
    pub title: Option<String>,
    /// What they can do as an admin; empty for a member.
    pub rights: Vec<room::AdminRight>,
    /// The rights the person using this device may give this member now.
    pub can_give: Vec<room::AdminRight>,
    pub can_make_owner: bool,
    pub can_remove_owner: bool,
    /// The person using this device may block this member now, which takes them out.
    pub can_block: bool,
    /// Paused until about then (seconds; ADR-0371). It ends when an admin's device lifts it, not by the clock.
    pub paused_until: Option<u64>,
    /// The person using this device may pause this member, or end their pause.
    pub can_pause: bool,
    /// What this member may not do (ADR-0371), and about until when (seconds; `None`: until somebody lifts it).
    pub limits: Vec<super::moderation::Limit>,
    pub limits_until: Option<u64>,
    /// The person using this device may change that.
    pub can_limit: bool,
}

/// An account that appears in a Room's messages or notices but is not on its member list any more (removed or left), so
/// that earlier lines keep the name this device's contact list gives it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FormerView {
    pub account: String,
    pub display: Option<String>,
    pub you: bool,
}

/// A member whose agent can read the group, or send in it (ADR-0421 section 3).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupAgent {
    pub account: String,
    pub access: crate::api::AgentAccess,
    pub you: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupDetail {
    pub summary: GroupSummary,
    /// The community this group is part of, where both say so (ADR-0415).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub community: Option<CommunityRef>,
    pub people: Vec<MemberView>,
    /// Accounts named in this Room's messages and notices that are not in `people`.
    pub former: Vec<FormerView>,
    pub can_send: bool,
    pub can_upload: bool,
    /// This person holds `room.post` in the Room's state. `false` is lasting, unlike `can_send`, which is a moment.
    pub can_post: bool,
    pub description: Option<String>,
    /// This person holds `room.manage_profile`: they may rename the group and describe it.
    pub can_manage_profile: bool,
    /// This person holds `room.redact_others`: they may remove another member's message.
    pub can_redact: bool,
    /// This person holds `room.manage_roles`: they may change what members may do.
    pub can_manage_roles: bool,
    /// This person holds `room.remove_member`.
    pub can_remove_members: bool,
    /// This person holds `room.pin`.
    pub can_pin: bool,
    /// The address of the Beacon whose queue delivers the group (ADR-0332), where it names one.
    pub delivery: Option<String>,
    /// This person holds `room.manage_security_policy`: they may turn delivery through a Beacon on and off.
    pub can_manage_delivery: bool,
    /// Devices in the group.
    pub devices: usize,
    /// Who has an agent in this group (ADR-0421 section 3), this person first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub agents: Vec<GroupAgent>,
    /// This device asks to be alerted by the group while the app is closed, where it is delivered through a Beacon.
    pub alerts: bool,
    /// This person holds `room.create_topic` and may post (ADR-0412).
    pub can_create_topics: bool,
    /// This person may choose who moderates a topic (ADR-0434).
    pub can_appoint_moderators: bool,
    /// This person holds `room.ban_member`: they may block someone who is not in the group, and lift a block. For a
    /// member see [`MemberView::can_block`].
    pub can_block: bool,
    /// Seconds between two messages of one member (ADR-0371), and whether this person may change it.
    pub slow_mode: Option<u64>,
    pub can_slow_mode: bool,
    /// When this person may send their next message (ms): only while slow mode is on, holds for them, and they have sent
    /// one. It may be past.
    pub next_message_ms: Option<u64>,
    /// Everyone blocked from the group (ADR-0371); every member may see it.
    pub blocked: Vec<BlockedView>,
    /// This person is the only one in charge and others remain: they choose who takes over
    /// ([`Setting::Successor`]) before they can leave (ADR-0367).
    pub leave_needs_successor: bool,
    pub protection: ProtectionView,
    /// Services and bridges that are members (ADR-0309): never in `people`.
    pub automated: Vec<AutomatedMemberView>,
    /// Invited people who accepted and wait for this person's yes (ADR-0369).
    pub join_requests: Vec<JoinRequestView>,
    /// This person's own invitations into the group that are not finished (ADR-0372).
    pub invitations: Vec<InvitationView>,
    /// The group's links (ADR-0373), and whether this person may make one now.
    pub links: Vec<LinkView>,
    pub can_make_link: bool,
    /// Another device of this person is not in the group yet, and why (ADR-0380).
    pub own_device: Option<OwnDeviceView>,
    /// What members shared with this device from before it joined (ADR-0431): inert, never part of the log.
    pub earlier: Vec<EarlierView>,
}

/// Someone who cannot be let into the group until the block is lifted (ADR-0371).
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockedView {
    pub account: String,
    pub display: Option<String>,
    /// Seconds; about when an admin's device lifts it. `None`: until somebody does.
    pub until: Option<u64>,
    pub can_unblock: bool,
}

/// One invitation this person sent, and what it waits for.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InvitationView {
    pub invite_id: String,
    pub account: String,
    pub display: Option<String>,
    pub state: InvitationState,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum InvitationState {
    /// They have not answered.
    Invited,
    /// They said yes, and are being added or wait for this person's own yes.
    Accepted,
    /// They said yes; an admin's device is asked to add them.
    WaitingForAdmin,
    /// They said yes with an app too old to prove it to an admin: only an admin can invite them.
    NeedsAdminInvite,
    /// Nobody added them in time. They can be invited again.
    Expired,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinRequestView {
    pub invite_id: String,
    pub account: String,
    pub display: Option<String>,
    /// The member who invited them, when that was somebody else (ADR-0372).
    pub invited_by: Option<String>,
    pub invited_by_display: Option<String>,
    /// They asked through this link (ADR-0373), and call themselves `claimed_name`: nobody has checked that.
    pub link: Option<String>,
    pub claimed_name: Option<String>,
    /// Not a new person: a member wants to use the group on another device of theirs (ADR-0380).
    pub own_device: bool,
}

/// A service or bridge member of a Room: it reads everything said in the Room.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AutomatedMemberView {
    /// `service` or `bridge`.
    pub kind: &'static str,
    pub id: String,
    /// Endpoint leaves this device holds for it.
    pub endpoints: usize,
}

/// The Room's current protection fields in codes (the client words them; `custom` shows "Custom").
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtectionView {
    pub profile: u64,
    pub custom: bool,
    pub join_rule: u64,
    pub new_device_policy: u64,
    pub history_policy: u64,
    pub members_may_invite: bool,
    /// `false`: only admins can send messages.
    pub members_may_send: bool,
    /// What else every member may do (ADR-0369).
    pub members_may: Vec<room::MemberRight>,
    pub disappearing_timer: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GroupView {
    Groups(Vec<GroupSummary>),
    Rejoin(RejoinView),
    Notices(Vec<Notice>),
    Group(Box<GroupDetail>),
    Invites(Vec<GroupInviteRec>),
    LinkPreview(LinkPreview),
    Messages(Vec<GroupMsg>),
    Topics(Vec<GroupTopicView>),
    Scope(Vec<GroupScopeView>),
    Communities(Vec<CommunityView>),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GroupEvent {
    RejoinChanged,
    /// This person made a link; it can be shared once the group has it.
    LinkMade {
        conversation_id: Vec<u8>,
        join_ref: String,
    },
    /// This person asked to join through a link.
    LinkAsked {
        invite_id: String,
    },
    CommunityMade {
        space_id: Vec<u8>,
    },
    /// What a group says about its community changed, or the community itself.
    CommunityChanged {
        conversation_id: Vec<u8>,
    },
    /// This device's admit of a service (`object` 1) or bridge (2) was accepted: `welcome` (MLS Welcome) and `state`
    /// (the Room's control state after it) go to its endpoints. The host carries them until the endpoint route exists
    /// (ADR-0309 slice 3).
    ScopeMemberWelcome {
        conversation_id: Vec<u8>,
        object: u8,
        id: Vec<u8>,
        welcome: Vec<u8>,
        state: Vec<u8>,
    },
    /// A service or bridge left the Room's roster, with every endpoint leaf of it.
    ScopeMemberRemoved {
        conversation_id: Vec<u8>,
        object: u8,
        id: Vec<u8>,
    },
    DeviceRemoved {
        conversation_id: Vec<u8>,
    },
    Created {
        conversation_id: Vec<u8>,
    },
    InviteSent {
        invite_id: String,
    },
    InviteReceived {
        invite_id: String,
    },
    InviteAccepted {
        invite_id: String,
    },
    InviteDeclined {
        invite_id: String,
    },
    /// A Commit was prepared (journal INTENT_DURABLE to CANDIDATE_PREPARED); publish it, then report it.
    CommitPrepared {
        intent_id: String,
    },
    /// The Add could not be prepared yet (for example `not_authorized`); the invitation stays accepted.
    AdmitBlocked {
        invite_id: String,
        reason: &'static str,
    },
    /// The person said yes, and an admin's device is asked to add them (ADR-0372).
    WaitingForAdmin {
        invite_id: String,
    },
    MemberAdded {
        conversation_id: Vec<u8>,
        account: Vec<u8>,
    },
    MemberRemoved {
        conversation_id: Vec<u8>,
        account: Vec<u8>,
    },
    Joined {
        conversation_id: Vec<u8>,
    },
    /// This person is no longer in the group (left, or removed).
    NoLongerMember {
        conversation_id: Vec<u8>,
    },
    MessageSent {
        conversation_id: Vec<u8>,
        id: String,
    },
    MessageReceived {
        conversation_id: Vec<u8>,
        id: String,
        sender_account: Vec<u8>,
    },
    /// A reaction, edit or delete was applied to the message `id` (ours or received).
    MessageChanged {
        conversation_id: Vec<u8>,
        id: String,
    },
    /// Something arrived that nothing of ours precedes or authorizes; nothing changed.
    Dropped(&'static str),
    /// A topic of this Room was created, renamed or changed status (ADR-0303).
    TopicsChanged {
        conversation_id: Vec<u8>,
    },
    /// The Room's services or bridges changed (ADR-0303 slice 3).
    ScopeChanged {
        conversation_id: Vec<u8>,
    },
    /// Who is in a group call in this Room changed, or this device joined or left it (ADR-0293).
    CallChanged {
        conversation_id: Vec<u8>,
        call_id: Vec<u8>,
    },
    /// A frame needs a prerequisite before it can be decided. Core queues it within existing bounds and expiry.
    Held(&'static str),
    /// A Room setting changed (also on this device): who, and what, with each loosening marked. Never silent.
    PolicyChanged {
        conversation_id: Vec<u8>,
        by_account: Vec<u8>,
        changes: Vec<Change>,
    },
    /// A queued Room setting could not be carried out (for example the person lost the capability meanwhile).
    RoomSettingBlocked {
        conversation_id: Vec<u8>,
        reason: &'static str,
    },
    /// This device's own Commit lost a same-parent race, or its parent moved (GROUP_COMMIT section 3.2 rule 3): the
    /// branch is `SUPERSEDED`, nothing of it was merged, and a still-applicable intent is revalidated by the caller.
    CommitSuperseded {
        intent_id: String,
    },
    /// A Commit arrived that sorts before one this device merged: it is on a losing branch (ADR-0367).
    Behind {
        conversation_id: Vec<u8>,
    },
    /// This device is on the branch that counts again (ADR-0367).
    CaughtUp {
        conversation_id: Vec<u8>,
    },
}

// ---- wire (Core-internal, not frozen) ----------------------------------------------------------------------------

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum GroupWire {
    RejoinRequest {
        account: String,
        room_hint: String,
        device: String,
        head: String,
    },
    /// Over the 1:1: names the Room and the inviter; reveals the invitee to nobody.
    Invite {
        invite_id: String,
        conversation_id: String,
        name: String,
        /// The Room's crypto profile; the invitee makes its KeyPackage for it (ADR-0306 rule 4).
        #[serde(default = "classical_profile")]
        profile: u64,
        /// `signed-GroupInviteOffer` (ADR-0372).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        offer: Option<String>,
    },
    /// Over the 1:1: consent, and the KeyPackages released for that Room only.
    Accept {
        invite_id: String,
        releases: Vec<DeviceRelease>,
        /// `signed-GroupInviteConsent` (ADR-0372).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        consent: Option<String>,
    },
    /// Between admins' devices (ADR-0373): the signed `GroupLinkShare`, sealed as every frame of this lane.
    LinkShare {
        conversation_id: String,
        join_ref: String,
        /// It may hold the link's key.
        share: crate::state::SecretHex,
    },
    /// ADR-0372, to one device of an admin: complete this accepted invitation. Carried as the `member_invite` frame
    /// (kind 14).
    MemberInvite {
        conversation_id: String,
        invite_id: String,
        /// The whole frame, sealed to the device as it is: sending it never waits for anything but a route.
        frame: String,
    },
    Decline {
        invite_id: String,
    },
    /// Over the 1:1 (ADR-0351): this device's fresh route for a Room, to a contact in it, when the device knows no live
    /// route of any other member. `record` is the signed `GroupRouteRecord`.
    RouteRefresh {
        conversation_id: String,
        record: String,
    },
    /// Over the 1:1, after the Add was accepted: the Welcome, the head state and the device directory.
    Welcome {
        invite_id: String,
        welcome: String,
        state: String,
        directory: Vec<(String, String, String)>,
        /// What the newcomer checks the group's bots with (ADR-0447). Filled as the frame is read.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        bots: Option<super::carriage::BotEvidence>,
    },
    /// Over the 1:1 (ADR-0431): where one `GroupHistoryBundle` for this newcomer is; `reference` is its `attachment-ref`.
    History {
        conversation_id: String,
        reference: crate::state::SecretHex,
    },
    /// To one device of a group co-member (ADR-0415): a community's signed state, or a request to join or leave it.
    /// Carried as the `space_object` frame (kind 16), so only that device reads it.
    SpaceObject {
        conversation_id: String,
        space_id: String,
        signed: String,
    },
    /// To the group's devices: the Commit, its signed binding and the intent it carries (D-g13).
    Commit {
        conversation_id: String,
        committer_device: String,
        /// The device that authored the intent (the committer for admit/remove; the leaver for a leave). The
        /// committer's signed binding vouches for it; a signed intent envelope would replace the voucher (gap).
        actor_device: String,
        signed_binding: String,
        commit: String,
        intent: String,
        /// `(device, account, pk)` of devices this Commit adds.
        added: Vec<(String, String, String)>,
        /// The acting device's `signed-GroupControlIntent` (type 29) the frame carries (ADR-0189 1.4(a)); absent in
        /// the flow-level tests that drive the flow without carriage.
        #[serde(default)]
        signed_intent: Option<String>,
    },
    /// To a member device that can commit a reduction for the sender: a self-leave (never self-committed).
    LeaveRequest {
        conversation_id: String,
        intent: String,
        /// The leaver's `signed-GroupControlIntent`.
        #[serde(default)]
        signed: Option<String>,
    },
    /// To a roster device: this device's fresh per-Room route after a removal (ADR-0189 1.3). Handled by the
    /// carriage layer, never by the flow.
    RouteUpdate {
        conversation_id: String,
        routes: Vec<String>,
    },
    /// To the group's devices: an in-place limit-only move (ADR-0328, ADR-0330) as the `migration` frame (kind 7)
    /// carries it: the signed `GroupMigration` record, its signed kind-4 binding and the settings Commit.
    Migration {
        conversation_id: String,
        signed_record: String,
        signed_binding: String,
        commit: String,
    },
    /// To the group's devices: a refresh of the sender's own leaf (ADR-0331) as the `key_update` frame (kind 11)
    /// carries it: the signed kind-5 binding and the update Commit.
    KeyUpdate {
        conversation_id: String,
        signed_binding: String,
        commit: String,
    },
    /// To a service endpoint just added to the group: the Welcome as the `welcome` frame (kind 4), sealed to the route it
    /// gave (ADR-0445).
    ScopeWelcome {
        conversation_id: String,
        welcome: String,
        state: String,
        directory: Vec<(String, String, String)>,
    },
    /// ADR-0367, to one device of the branch that counts: add me again. Carried as the `readd_request` frame (kind 12),
    /// which the carriage signs and completes with this device's route.
    ReaddRequest {
        conversation_id: String,
        request_id: String,
        parent_epoch: u64,
        wanted: String,
        key_package: String,
    },
    /// ADR-0367, to the group's devices: the Commit that adds one of them again, as the `recovery` frame (kind 13).
    Recovery {
        conversation_id: String,
        signed_binding: String,
        commit: String,
        /// The `signed-GroupReaddRequest` it answers.
        request: String,
    },
    /// ADR-0367, to that device: a `welcome` frame on the group's own route whose `invite_id` is the request's id.
    ReaddWelcome {
        conversation_id: String,
        request_id: String,
        welcome: String,
        state: String,
        directory: Vec<(String, String, String)>,
    },
    /// The queue's registration capability (hex), sealed under the group's queue key (ADR-0420).
    QueueAccess {
        conversation_id: String,
        sealed: String,
    },
    /// One MLS application ciphertext; delivery wraps it once per recipient device.
    App {
        conversation_id: String,
        ciphertext: String,
    },
}

impl GroupWire {
    pub fn to_bytes(&self) -> Vec<u8> {
        serde_json::to_vec(self).expect("wire serializes")
    }
    pub fn from_bytes(b: &[u8]) -> R<Self> {
        serde_json::from_slice(b).map_err(|_| GroupError("malformed_wire"))
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    /// Over the 1:1 relationship (the host fans out to the person's devices).
    Relationship(String),
    /// To one member device through its own delivery capability (per-device envelope, fresh outer wrapper).
    Device { account: Vec<u8>, device: Vec<u8> },
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Outbound {
    pub to: Target,
    /// Shared by every destination of one body, so a Commit for a large group is held once.
    pub wire: std::sync::Arc<GroupWire>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct GroupReply {
    pub events: Vec<GroupEvent>,
    pub out: Vec<Outbound>,
}

/// Who a wire arrived from, as far as the transport authenticated it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Sender {
    Relationship(String),
    Device(Vec<u8>),
}

/// Everything a flow step may use besides `AppState`.
pub struct GroupCtx<'a> {
    pub engine: &'a mut dyn GroupCrypto,
    pub rng: &'a mut dyn RngCore,
    pub now_ms: u64,
    pub signer: &'a DeviceSigner,
    pub my_account: Vec<u8>,
    /// The group calls this device observes; `None` while group calls are switched off (ADR-0293), and then every
    /// call signal is dropped and every call intent refused.
    pub calls: Option<&'a mut crate::calls::group_call::RoomCalls>,
    /// Larger Rooms (ADR-0324): new Rooms start on profile 4 and this device admits up to 512 leaves. Off by default
    /// and in every release until a phone has been measured at that size (ADR-0314); then 256 and profile 3.
    pub large_rooms: bool,
    /// This device's own Home, whose introduction service a group link can name (ADR-0373).
    pub home: Option<String>,
}

macro_rules! env {
    ($c:expr) => {
        &mut CryptoEnv {
            rng: &mut *$c.rng,
            now_ms: $c.now_ms,
        }
    };
}

/// Communities (ADR-0415).
mod community;
pub use community::{
    CommunityGroup, CommunityGroupView, CommunityPerson, CommunityRec, CommunityRef, CommunityView,
    GroupCommunity,
};
/// A person's other device joins their groups (ADR-0380). After `env!`, which it uses.
mod own_devices;
mod photo;
pub use photo::PhotoAsk;
/// Coming back to the branch that counts (ADR-0367). After `env!`, which it uses.
mod readd;
pub use own_devices::{OWN_DEVICES, OwnDeviceState, OwnDeviceView, OwnDeviceWait, OwnDevices};

// ---- intent bodies -----------------------------------------------------------------------------------------------

fn m(e: Vec<(u64, Value)>) -> Value {
    Value::Map(e.into_iter().map(|(k, v)| (Value::Uint(k), v)).collect())
}

fn p_val(p: &Principal) -> Value {
    m(vec![
        (0, Value::Uint(p.kind)),
        (1, Value::Bytes(p.id.clone())),
    ])
}

fn intent_body(
    parent: &GroupState,
    id: &[u8],
    operation: u64,
    auth_kind: u64,
    args: Value,
) -> Vec<u8> {
    build_intent_body(parent, id, operation, auth_kind, args, None)
}

/// Whether a person may choose this end of a block, pause or limit (ADR-0371): ahead, and at most [`MAX_END_S`].
fn end_ok(until: Option<u64>, now_ms: u64) -> R<()> {
    let now = now_ms / 1000;
    match until {
        Some(t) if t <= now || t > now.saturating_add(MAX_END_S) => err("bad_time"),
        _ => Ok(()),
    }
}

/// The `authorization_kind` of a setting's Commit: a capability, or for the end of a link by its maker who may not let
/// people in any more, that it is theirs (ADR-0373).
fn setting_auth(g: &GroupState, me: &Principal, s: &Setting) -> u64 {
    match s {
        Setting::LinkRevoke { join_ref }
            if !g.capabilities_of(me).contains(CAP_ADMIT)
                && links::find_link(g, join_ref).is_some_and(|l| l.issuer == *me) =>
        {
            3
        }
        _ => 1,
    }
}

/// 366 days.
const MAX_END_S: u64 = 366 * 24 * 60 * 60;

fn build_intent_body(
    parent: &GroupState,
    id: &[u8],
    operation: u64,
    auth_kind: u64,
    args: Value,
    acs_hash: Option<[u8; 32]>,
) -> Vec<u8> {
    let reducing = matches!(
        operation,
        op::MEMBER_REMOVE | op::MEMBER_LEAVE | op::DEVICE_REMOVE_REVOKED
    ) || super::moderation::is_reduction(operation)
        || operation == op::INVITE_LINK_REVOKE
        || operation == op::TOPIC_MODERATOR_REMOVE;
    let mut auth = vec![(0, Value::Uint(auth_kind))];
    if let Some(hash) = acs_hash {
        auth.push((1, super::digest_value(&hash)));
    }
    encode(&m(vec![
        (0, Value::Uint(29)),
        (1, Value::Uint(1)),
        (2, Value::Bytes(parent.conversation_id.clone())),
        (
            3,
            m(vec![
                (0, Value::Uint(1)),
                (1, Value::Bytes(parent.hash().to_vec())),
            ]),
        ),
        (4, Value::Uint(parent.state_version)),
        (5, Value::Bytes(id.to_vec())),
        (6, Value::Uint(operation)),
        (7, Value::Bool(reducing)),
        (8, args),
        (9, m(auth)),
    ]))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn device_intent_body(
    parent: &GroupState,
    rng: &mut dyn RngCore,
    operation: u64,
    auth: u64,
    who: &Principal,
    incarnation: &[u8],
    device: &[u8],
    head: &crate::crypto::binding::Acs,
) -> Vec<u8> {
    build_intent_body(
        parent,
        &rand16(rng),
        operation,
        auth,
        m(vec![
            (0, p_val(who)),
            (1, Value::Bytes(incarnation.to_vec())),
            (2, Value::Bytes(device.to_vec())),
            (3, Value::Uint(head.generation)),
        ]),
        Some(head.hash()),
    )
}

/// Whether anyone but `me` is in the group. A service or bridge is not a person (ADR-0309).
fn others_remain(g: &GroupState, me: &Principal) -> bool {
    g.membership
        .iter()
        .any(|x| x.principal.kind == super::PRINCIPAL_ACCOUNT && x.principal != *me)
}

fn target_args(who: &Principal, incarnation: &[u8]) -> Value {
    m(vec![
        (0, p_val(who)),
        (1, Value::Bytes(incarnation.to_vec())),
    ])
}

/// The message a Room event changes, when it changes one that may not have arrived yet (EVENT_MODEL "dangling").
fn room_target(ev: &events::Event) -> Option<[u8; 16]> {
    if ev.kind == K_REDACT || ev.kind == K_PIN {
        return ev.body.get(0).ok()?.b().ok()?.try_into().ok();
    }
    events::mutation_target(ev)
}

/// Who an event is from, as MLS and the Room's directory say (never as the event says).
struct Author {
    account: String,
    device: String,
    epoch: u64,
    at_ms: u64,
    mine: bool,
    /// The sender's capabilities in the Room (the head stands for the sending epoch: this engine keeps no older window).
    caps: BTreeSet<String>,
}

/// A plaintext of a kind that carries a `required_capabilities` entry: a community's state (22, ADR-0415), or kind 19 or 20
/// (ADR-0307), which only an engineering build decodes.
/// An event of ours, whoever authored it: ourselves or our agent.
fn room_event(plain: &[u8]) -> Option<events::Event> {
    events::parse(plain).or_else(|| events::parse_agent(plain).map(|a| a.event))
}

fn carriage_event(plain: &[u8]) -> Option<events::Event> {
    if let Some(ev) = community::parse_carry(plain) {
        return Some(ev);
    }
    #[cfg(feature = "services")]
    return scope::parse_carriage(plain);
    #[cfg(not(feature = "services"))]
    {
        let _ = plain;
        None
    }
}

/// The `required_capabilities` an outgoing event of `kind` carries: only the two carriage kinds have one.
fn carriage_capabilities(kind: u64) -> Option<V> {
    if kind == community::K_SPACE_LINK {
        return Some(community::required_capabilities());
    }
    #[cfg(feature = "services")]
    return scope::is_carriage_kind(kind).then(scope::required_capabilities);
    #[cfg(not(feature = "services"))]
    {
        let _ = kind;
        None
    }
}

fn moderates_no_topic(caps: &BTreeSet<String>) -> bool {
    !caps
        .iter()
        .any(|c| c.starts_with(super::topic_moderation::MARK))
}

/// What an event did to the Room's message log.
enum Applied {
    Created(String),
    Changed(String),
    /// The Room's topics changed (ADR-0303).
    Topics,
    /// The Room's services or bridges changed (ADR-0303 slice 3).
    #[cfg_attr(not(feature = "services"), allow(dead_code))]
    Scope,
    Nothing,
    Refused(&'static str),
}

/// A message id (an EventID, 32 hex characters) as bytes.
fn id16(id: &str) -> R<[u8; 16]> {
    un(id)?.try_into().map_err(|_| GroupError("not_found"))
}

/// Parse a `reaction.set` body: `(target message id, key, present)`.
fn read_reaction(ev: &events::Event) -> Option<(String, String, bool)> {
    let target = ev.body.get(0).ok()?.b().ok().filter(|b| b.len() == 16)?;
    let key = ev.body.get(1).ok()?.t().ok()?;
    let present = match ev.body.get(2).ok()? {
        V::Bool(b) => *b,
        _ => return None,
    };
    crate::flows::social::valid_reaction_key(key).then(|| (hex(target), key.to_string(), present))
}

/// The endpoints a Commit admits for a service or bridge, as (endpoint ID, head key).
type ScopeBound = Vec<(Vec<u8>, Vec<u8>)>;
/// The leaves of the bots of a group, each with whose it is.
pub(super) type BotLeaves = Vec<(Principal, ScopeBound)>;

/// Whether a Room holds a service or bridge member (ADR-0309).
/// A bridge's mapping does not travel to a newcomer yet, so a group holding one takes nobody new (ADR-0309 rule 12).
fn has_bridge(g: &GroupState) -> bool {
    g.membership
        .iter()
        .any(|m| m.principal.kind == super::PRINCIPAL_BRIDGE)
}

fn has_automated(g: &GroupState) -> bool {
    g.membership
        .iter()
        .any(|m| m.principal.kind != super::PRINCIPAL_ACCOUNT)
}

/// Builds without `scope-engines` hold no service or bridge member: an admit of one is never proven (fail closed).
#[cfg(not(feature = "services"))]
impl AppState {
    fn group_endpoint_app_in(
        &mut self,
        _ctx: &mut GroupCtx<'_>,
        _conv: &[u8],
        _sender: &[u8],
        _epoch: u64,
        _plain: &[u8],
        rep: &mut GroupReply,
    ) {
        rep.events.push(GroupEvent::Dropped("unknown_sender"));
    }
    fn group_scope_endpoints_of(&self, _conv: &[u8], _target: &Principal) -> Vec<Vec<u8>> {
        Vec::new()
    }
    pub(in crate::groups) fn group_paused_endpoints(&self, _conv_hex: &str) -> BTreeSet<String> {
        BTreeSet::new()
    }
    pub(in crate::groups) fn group_bot_evidence(
        &self,
        _g: &GroupState,
    ) -> Option<super::carriage::BotEvidence> {
        None
    }
    pub(in crate::groups) fn group_bots_check(
        &mut self,
        _g: &GroupState,
        eps: &[super::mls::Endpoint],
        _bots: Option<&super::carriage::BotEvidence>,
        _room: &str,
        _now_ms: u64,
    ) -> R<(Vec<super::mls::Endpoint>, BotLeaves)> {
        Ok((eps.to_vec(), Vec::new()))
    }
    pub(in crate::groups) fn group_bots_record(
        &mut self,
        _conv: &[u8],
        _leaves: &[(Principal, ScopeBound)],
        _bots: Option<&super::carriage::BotEvidence>,
        _room: &str,
        _now_ms: u64,
    ) -> R<()> {
        Ok(())
    }
    pub(in crate::groups) fn group_scope_due(&self, _now_ms: u64) -> bool {
        false
    }
    pub(in crate::groups) fn group_scope_step(
        &mut self,
        _ctx: &mut GroupCtx<'_>,
    ) -> R<Vec<GroupReply>> {
        Ok(Vec::new())
    }
    pub(in crate::groups) fn group_scope_gone(
        &self,
        _conv: &[u8],
        _service: &[u8],
        _endpoint: &[u8],
    ) -> Option<(u64, [u8; 32])> {
        None
    }
    fn group_scope_endpoint_gone(&mut self, _conv: &[u8], _endpoint: &[u8], _rep: &mut GroupReply) {
    }
    fn group_scope_accepted(
        &mut self,
        _ctx: &mut GroupCtx<'_>,
        _intent_id: &str,
        _welcome: Option<&str>,
        _after: &GroupState,
        _rep: &mut GroupReply,
    ) -> R<()> {
        Ok(())
    }
    fn group_scope_commit_bind(
        &self,
        _conv: &[u8],
        intent: &Intent,
        _ci: &super::mls::CommitInfo,
    ) -> Option<R<(Principal, ScopeBound)>> {
        match super::target_of(&intent.args) {
            Ok((t, _))
                if intent.operation == op::MEMBER_ADMIT && t.kind != super::PRINCIPAL_ACCOUNT =>
            {
                Some(err("not_in_this_build"))
            }
            _ => None,
        }
    }
    fn group_scope_admitted(
        &mut self,
        _conv: &[u8],
        _admitted: Option<&(Principal, ScopeBound)>,
        _after: &GroupState,
        _rep: &mut GroupReply,
    ) {
    }
    fn group_scope_forget(&mut self, _conv: &[u8], _who: &Principal, _rep: &mut GroupReply) {}
    fn group_scope_send_ok(&self, _conv: &[u8]) -> bool {
        true
    }
    fn group_automated_view(&self, _g: &GroupState) -> Vec<AutomatedMemberView> {
        Vec::new()
    }
}

fn rand16(rng: &mut dyn RngCore) -> Vec<u8> {
    fill(rng, 16)
}

// ---- the flow ----------------------------------------------------------------------------------------------------

impl AppState {
    pub(crate) fn room_attachment(&self, reference: &str) -> Option<&RoomAttachment> {
        let (room, id) = reference.strip_prefix("room/")?.split_once('/')?;
        // A file of shared history is in its own archive, never among the Room's messages.
        if id.starts_with(history::ARCHIVE_ID_PREFIX) {
            return self.group_history_attachment(room, id);
        }
        let attachment = self.group_attachments.get(room)?.get(id)?;
        // The sender of a view-once file cannot open it here (ADR-0404).
        self.group_msgs
            .get(room)?
            .iter()
            .any(|m| m.id == id && !m.deleted && !(m.outgoing && m.view_once.is_some()))
            .then_some(attachment)
    }

    pub(super) fn group_state(&self, conv: &[u8]) -> R<GroupState> {
        self.group(conv)?.ok_or(GroupError("unknown_group"))
    }

    pub(super) fn group_dir(&self, conv: &[u8]) -> BTreeMap<String, GroupDeviceRec> {
        self.group_devices
            .get(&h(conv))
            .cloned()
            .unwrap_or_default()
    }

    /// Who holds a leaf of the Room and is sent what every leaf needs (Commits, messages, new routes): the people's
    /// devices, and each service endpoint whose route this device holds and that has not ended (ADR-0445). An
    /// endpoint's "account" is its ServiceID.
    pub(crate) fn group_leaf_targets(
        &self,
        conv_hex: &str,
        now_s: u64,
    ) -> BTreeMap<String, GroupDeviceRec> {
        let mut dir = self
            .group_devices
            .get(conv_hex)
            .cloned()
            .unwrap_or_default();
        for (device, e) in self.group_scope_members.get(conv_hex).into_iter().flatten() {
            let live = unhex(device).ok().is_some_and(|d| {
                self.group_carriage
                    .peer(conv_hex, &d)
                    .is_some_and(|p| p.expires_at > now_s)
            });
            if live {
                dir.insert(
                    device.clone(),
                    GroupDeviceRec {
                        account: e.principal.clone(),
                        pk: e.pk.clone(),
                    },
                );
            }
        }
        dir
    }

    /// The account (hex) this device's directory holds for each device of a group call, in order, or `None` for a device
    /// it holds none for. Only for showing who is in a call: the call's keys and admission never read it (ADR-0293).
    pub fn group_call_accounts(&self, conv: &[u8], devices: &[[u8; 16]]) -> Vec<Option<String>> {
        let dir = self.group_dir(conv);
        devices
            .iter()
            .map(|d| dir.get(&h(&d[..])).map(|r| r.account.clone()))
            .collect()
    }

    /// Whether an account (hex) is an accepted contact of this device: some relationship with it is Active and not
    /// blocked. Group calls offer direct candidates only toward such a device (ADR-0300 rule 2); a pending, closed or
    /// blocked relationship, or a name alone, does not count.
    pub fn is_call_contact(&self, account: &str) -> bool {
        self.relationships
            .values()
            .any(|r| r.peer_account_id == account && r.state == RelState::Active && !r.blocked)
    }

    /// For each device of a group call (its account from [`Self::group_call_accounts`]), whether this device may offer
    /// it direct candidates: the device belongs to this device's own account (one's own other devices are not
    /// strangers, finding C-5 of the 2026-12-14 call review) or to an accepted contact ([`Self::is_call_contact`]).
    /// A device with no known account never counts. `own_account` is this device's account (hex); empty matches none.
    pub fn call_contacts(&self, own_account: &str, accounts: &[Option<String>]) -> Vec<bool> {
        accounts
            .iter()
            .map(|a| {
                a.as_deref().is_some_and(|a| {
                    (!own_account.is_empty() && a == own_account) || self.is_call_contact(a)
                })
            })
            .collect()
    }

    /// Devices (hex ids) the directory holds for an account in a group.
    pub(super) fn group_devices_of(&self, conv: &[u8], account: &[u8]) -> Vec<Vec<u8>> {
        self.group_dir(conv)
            .iter()
            .filter(|(_, r)| r.account == h(account))
            .filter_map(|(d, _)| unhex(d).ok())
            .collect()
    }

    /// Whose leaves an observed membership Commit adds or removes, checked against this device's own directory and
    /// validated heads: an admission adds only devices the admitted account's head proves, and a removal or a leave
    /// removes every leaf this device holds for that account and no other. The journal checks the rest of the
    /// Commit's shape (`commit_effect_matches`). GROUP_CHAT_ARCHITECTURE.md "Removing a person": all of the account's
    /// current leaves leave the MLS tree, so the roster and the tree cannot diverge.
    fn group_commit_roster_matches(
        &self,
        conv: &[u8],
        intent: &Intent,
        ci: &super::mls::CommitInfo,
    ) -> R<bool> {
        Ok(match intent.operation {
            op::MEMBER_ADMIT => {
                let (target, _) = super::target_of(&intent.args)?;
                if target.kind != super::PRINCIPAL_ACCOUNT {
                    return Ok(matches!(
                        self.group_scope_commit_bind(conv, intent, ci),
                        Some(Ok(_))
                    ));
                }
                !ci.added.is_empty()
                    && self
                        .group_commit_bind(&h(conv), &ci.added, Some(&target.id))
                        .is_ok()
            }
            op::MEMBER_REMOVE | op::MEMBER_LEAVE => {
                let (target, _) = super::target_of(&intent.args)?;
                let mut want = if target.kind == super::PRINCIPAL_ACCOUNT {
                    self.group_devices_of(conv, &target.id)
                } else {
                    self.group_scope_endpoints_of(conv, &target)
                };
                let mut got = ci.removed.clone();
                want.sort();
                got.sort();
                // A bot whose endpoints were all withdrawn has no leaf left to take out (ADR-0447).
                (!want.is_empty() || target.kind != super::PRINCIPAL_ACCOUNT) && got == want
            }
            op::DEVICE_REMOVE_REVOKED => {
                let (target, _) = super::target_of(&intent.args)?;
                let device = super::b(super::req(&intent.args, 2)?)?;
                target.kind == super::PRINCIPAL_ACCOUNT
                    || self
                        .group_scope_endpoints_of(conv, &target)
                        .contains(&device)
            }
            op::MEMBER_BAN => {
                let who = super::moderation::target(&intent.args)?;
                let mut want = match self.group_state(conv)?.member(&who) {
                    Some(_) => self.group_devices_of(conv, &who.id),
                    None => vec![],
                };
                let mut got = ci.removed.clone();
                want.sort();
                got.sort();
                got == want
            }
            _ => true,
        })
    }

    fn group_register(&mut self, conv: &[u8], device: &[u8], account: &[u8], pk: &[u8]) {
        self.group_devices.entry(h(conv)).or_default().insert(
            h(device),
            GroupDeviceRec {
                account: h(account),
                pk: h(pk),
            },
        );
    }

    /// A relationship we may carry a group invitation over: `Active` only (ACCEPTED_UNBOUND is not enough, because
    /// the peer's account is not bound yet), not blocked. Returns the peer's account.
    fn group_active_peer(&self, relationship_id: &str) -> R<Vec<u8>> {
        let r = self
            .relationships
            .get(relationship_id)
            .ok_or(GroupError("unknown_relationship"))?;
        if r.state != RelState::Active || r.blocked {
            return err("relationship_not_active");
        }
        un(&r.peer_account_id).map_err(|_| GroupError("relationship_not_active"))
    }

    pub(super) fn group_commit_wires(
        &self,
        conv: &[u8],
        my_device: &[u8],
        intent_id: &str,
        actor_device: &[u8],
        added: Vec<(String, String, String)>,
        now_s: u64,
    ) -> R<Vec<Outbound>> {
        let e = self
            .group_journal
            .get(intent_id)
            .ok_or(GroupError("unknown_intent"))?;
        let c = e
            .candidate
            .as_ref()
            .ok_or(GroupError("bad_journal_state"))?;
        let wire = std::sync::Arc::new(GroupWire::Commit {
            conversation_id: h(conv),
            committer_device: h(my_device),
            actor_device: h(actor_device),
            signed_binding: c.signed_binding.clone(),
            commit: c.commit.clone(),
            intent: e.intent_body.clone(),
            added,
            signed_intent: e.signed_intent.clone(),
        });
        Ok(self
            .group_leaf_targets(&h(conv), now_s)
            .iter()
            .filter(|(d, _)| **d != h(my_device))
            .filter_map(|(d, r)| {
                Some(Outbound {
                    to: Target::Device {
                        account: unhex(&r.account).ok()?,
                        device: unhex(d).ok()?,
                    },
                    wire: wire.clone(),
                })
            })
            .collect())
    }

    /// Begin and prepare one intent; returns the journal id.
    pub(super) fn group_prepare_intent(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        body: &[u8],
        plan: &CommitPlan,
        actor: &[u8],
        signed: Option<Vec<u8>>,
    ) -> R<String> {
        let e = self.group_journal_begin(body, actor)?;
        // The intent travels as the signed envelope of the acting device (ADR-0189 1.4(a)): this device signs its own
        // (admit, remove); a leave is forwarded as the leaver signed it.
        let signed = match signed {
            Some(s) => s,
            None => {
                let rnd = crate::crypto::rng::arr32(&mut *ctx.rng);
                super::carriage::sign_intent(
                    ctx.signer,
                    ctx.engine
                        .device_id()
                        .try_into()
                        .map_err(|_| GroupError("record_corrupt"))?,
                    body,
                    rnd,
                )
            }
        };
        if let Some(j) = self.group_journal.get_mut(&e.intent_id) {
            j.signed_intent = Some(h(&signed));
        }
        // Said as it is (ADR-0367): a reduction the coordinator did not sequence is a direct one.
        let intent = Intent::decode(body)?;
        let head = self.group_state(&intent.conversation_id)?;
        let kind = label_of(&head, intent.reducing, ctx.engine.device_id());
        let ok = self.group_journal_prepare(
            &e.intent_id,
            plan,
            kind,
            &mut *ctx.engine,
            env!(ctx),
            ctx.signer,
        );
        match ok {
            Ok(_) => Ok(e.intent_id),
            Err(x) => {
                // never leave an unpreparable intent open (it would block the group with `journal_busy`)
                let _ =
                    self.group_journal_abandon(&e.intent_id, &mut *ctx.engine, "prepare_failed");
                Err(x)
            }
        }
    }

    /// Execute one typed intent.
    pub fn group_do(&mut self, ctx: &mut GroupCtx<'_>, intent: GroupIntent) -> R<GroupReply> {
        self.maintain_rejoin_invites(ctx.now_ms);
        self.group_expire(ctx.now_ms / 1000);
        let mut rep = GroupReply::default();
        match intent {
            GroupIntent::Create {
                name,
                relationship_ids,
            } => self.group_create(
                ctx,
                &name,
                &relationship_ids,
                room::RECOMMENDED,
                false,
                &mut rep,
            )?,
            GroupIntent::CreateWithProtection {
                name,
                relationship_ids,
                protection,
                admins_only,
            } => self.group_create(
                ctx,
                &name,
                &relationship_ids,
                protection,
                admins_only,
                &mut rep,
            )?,
            GroupIntent::RoomSetting {
                conversation_id,
                setting,
                confirmed,
            } => {
                if matches!(
                    setting,
                    Setting::LinkIssue { .. } | Setting::LinkRevoke { .. }
                ) {
                    return err("bad_setting"); // a link comes with its key: the intents below
                }
                self.group_room_setting(ctx, &conversation_id, setting, confirmed, &mut rep)?
            }
            GroupIntent::LinkCreate {
                conversation_id,
                name,
                expires,
                max_uses,
            } => {
                self.group_link_create(ctx, &conversation_id, &name, expires, max_uses, &mut rep)?
            }
            GroupIntent::LinkEnd {
                conversation_id,
                join_ref,
            } => self.group_link_end(ctx, &conversation_id, &join_ref, &mut rep)?,
            GroupIntent::LinkHelp {
                conversation_id,
                join_ref,
            } => self.group_link_help(ctx, &conversation_id, &join_ref, &mut rep)?,
            GroupIntent::LinkJoin { text } => self.group_link_join(ctx, &text, &mut rep)?,
            GroupIntent::CommunityCreate { name } => self.community_create(ctx, &name, &mut rep)?,
            GroupIntent::CommunityAdd {
                space_id,
                conversation_id,
                announcements,
            } => self.community_add(ctx, &space_id, &conversation_id, announcements, &mut rep)?,
            GroupIntent::CommunityRemove {
                space_id,
                conversation_id,
            } => self.community_remove(ctx, &space_id, &conversation_id, &mut rep)?,
            GroupIntent::CommunityRemoveMember { space_id, account } => {
                self.community_remove_member(ctx, &space_id, &account, &mut rep)?
            }
            GroupIntent::CommunityAddBack { space_id, account } => {
                self.community_add_back(ctx, &space_id, &account, &mut rep)?
            }
            GroupIntent::CommunityMakeAdmin { space_id, account } => {
                self.community_make_admin(ctx, &space_id, &account, &mut rep)?
            }
            GroupIntent::CommunityDropAdmin { space_id, account } => {
                self.community_drop_admin(ctx, &space_id, &account, &mut rep)?
            }
            GroupIntent::CommunityResolve { space_id, keep } => {
                self.community_resolve(ctx, &space_id, &keep, &mut rep)?
            }
            GroupIntent::CommunityRename { space_id, name } => {
                self.community_rename(ctx, &space_id, &name, &mut rep)?
            }
            GroupIntent::CommunityLeave { conversation_id } => {
                self.community_leave(ctx, &conversation_id, &mut rep)?
            }
            GroupIntent::CommunityJoin { conversation_id } => {
                self.community_join(ctx, &conversation_id, &mut rep)?
            }
            GroupIntent::CommunityQuit { space_id } => {
                self.community_quit(ctx, &space_id, &mut rep)?
            }
            GroupIntent::LinkCancel { invite_id } => {
                self.group_link_cancel(&invite_id, ctx.now_ms / 1000)?
            }
            GroupIntent::Invite {
                conversation_id,
                relationship_id,
            } => {
                self.group_invite(ctx, &conversation_id, &relationship_id, None, &mut rep)?;
            }
            GroupIntent::AskToRejoin {
                relationship_id,
                room_hint,
            } => {
                self.group_ask_to_rejoin(ctx, &relationship_id, room_hint, &mut rep)?;
            }
            GroupIntent::ResolveRejoin { request_id, agree } => {
                self.group_resolve_rejoin(ctx, &request_id, agree, &mut rep)?;
            }
            GroupIntent::Accept {
                invite_id,
                siblings,
            } => self.group_accept(ctx, &invite_id, siblings, &mut rep)?,
            GroupIntent::Decline { invite_id } => self.group_decline(&invite_id, &mut rep)?,
            GroupIntent::Leave { conversation_id } => {
                self.group_leave(ctx, &conversation_id, &mut rep)?
            }
            GroupIntent::RaiseLimit { conversation_id } => {
                self.group_raise_limit(ctx, &conversation_id, &mut rep)?
            }
            GroupIntent::UpdateKeys { conversation_id } => {
                self.group_update_keys(ctx, &conversation_id, &mut rep)?
            }
            GroupIntent::Remove {
                conversation_id,
                account,
            } => self.group_remove(ctx, &conversation_id, &account, &mut rep)?,
            GroupIntent::CreateTopic {
                conversation_id,
                title,
            } => self.group_create_topic(ctx, &conversation_id, &title, &mut rep)?,
            GroupIntent::RenameTopic {
                conversation_id,
                topic_id,
                title,
            } => self.group_rename_topic(ctx, &conversation_id, &topic_id, &title, &mut rep)?,
            GroupIntent::SetTopicStatus {
                conversation_id,
                topic_id,
                status,
            } => self.group_set_topic_status(ctx, &conversation_id, &topic_id, status, &mut rep)?,
            GroupIntent::SendInTopic {
                conversation_id,
                topic_id,
                text,
                reply_to,
                mentions,
            } => {
                self.group_topic_known(&conversation_id, &topic_id)?;
                if mentions.is_empty() {
                    self.group_send_text(
                        ctx,
                        &conversation_id,
                        &text,
                        reply_to.as_deref(),
                        Some(&topic_id),
                        &mut rep,
                    )?
                } else {
                    self.group_send_mentions(
                        ctx,
                        &conversation_id,
                        &text,
                        reply_to.as_deref(),
                        &mentions,
                        Some(&topic_id),
                        &mut rep,
                    )?
                }
            }
            GroupIntent::MoveToTopic {
                conversation_id,
                message_id,
                topic_id,
            } => self.group_move_to_topic(
                ctx,
                &conversation_id,
                &message_id,
                topic_id.as_deref(),
                &mut rep,
            )?,
            GroupIntent::PublishScopeHead { .. }
            | GroupIntent::AddBot { .. }
            | GroupIntent::WithdrawBotKey { .. }
            | GroupIntent::ApproveBot { .. }
            | GroupIntent::AnnounceScopeRecord { .. }
            | GroupIntent::AdmitScopeMember { .. }
            | GroupIntent::RemoveScopeMember { .. } => {
                self.group_scope_intent(ctx, intent, &mut rep)?
            }
            GroupIntent::Redact {
                conversation_id,
                message_id,
            } => self.group_redact(ctx, &conversation_id, &message_id, &mut rep)?,
            GroupIntent::RemoveRecentMessages {
                conversation_id,
                account,
                since_ms,
            } => self.group_redact_recent(ctx, &conversation_id, &account, since_ms, &mut rep)?,
            GroupIntent::ApproveJoin { invite_id } => {
                self.group_join_decide(ctx, &invite_id, true, &mut rep)?
            }
            GroupIntent::DeclineJoin { invite_id } => {
                self.group_join_decide(ctx, &invite_id, false, &mut rep)?
            }
            GroupIntent::SetPin {
                conversation_id,
                message_id,
                present,
            } => {
                if self.group_shown(&conversation_id, &message_id).is_none() {
                    return err("not_found");
                }
                let body = V::M(vec![
                    (0, V::B(id16(&message_id)?.to_vec())),
                    (1, V::Bool(present)),
                ]);
                self.group_emit(ctx, &conversation_id, K_PIN, body, Some(CAP_PIN), &mut rep)?
            }
            GroupIntent::SendText {
                conversation_id,
                text,
            } => self.group_send_text(ctx, &conversation_id, &text, None, None, &mut rep)?,
            GroupIntent::SendReply {
                conversation_id,
                text,
                reply_to,
            } => self.group_send_text(
                ctx,
                &conversation_id,
                &text,
                Some(&reply_to),
                None,
                &mut rep,
            )?,
            GroupIntent::CreatePoll {
                conversation_id,
                spec,
            } => self.group_create_poll(ctx, &conversation_id, &spec, &mut rep)?,
            GroupIntent::VotePoll {
                conversation_id,
                poll_id,
                selected,
            } => self.group_vote_poll(ctx, &conversation_id, &poll_id, &selected, &mut rep)?,
            GroupIntent::ClosePoll {
                conversation_id,
                poll_id,
            } => self.group_close_poll(ctx, &conversation_id, &poll_id, &mut rep)?,
            GroupIntent::SendMentions {
                conversation_id,
                text,
                reply_to,
                mentions,
            } => self.group_send_mentions(
                ctx,
                &conversation_id,
                &text,
                reply_to.as_deref(),
                &mentions,
                None,
                &mut rep,
            )?,
            GroupIntent::SetReaction {
                conversation_id,
                message_id,
                key,
                present,
            } => self.group_set_reaction(
                ctx,
                &conversation_id,
                &message_id,
                &key,
                present,
                &mut rep,
            )?,
            GroupIntent::EditMessage {
                conversation_id,
                message_id,
                text,
            } => self.group_edit(ctx, &conversation_id, &message_id, &text, &mut rep)?,
            GroupIntent::DeleteMessage {
                conversation_id,
                message_id,
            } => self.group_delete(ctx, &conversation_id, &message_id, &mut rep)?,
            GroupIntent::CommitPublished { intent_id } => {
                self.group_journal_published(&intent_id)?
            }
            GroupIntent::CommitAccepted { intent_id } => {
                self.group_commit_accepted(ctx, &intent_id, &mut rep)?;
                self.group_calls_sync_all(ctx, &mut rep);
            }
            GroupIntent::JoinCall {
                conversation_id,
                call_id,
                media_flags,
            } => self.group_call_join(ctx, &conversation_id, call_id, media_flags, &mut rep)?,
            GroupIntent::LeaveCall {
                conversation_id,
                call_id,
            } => self.group_call_leave(ctx, &conversation_id, &call_id, &mut rep)?,
            GroupIntent::CallTick => {
                if ctx.calls.is_none() {
                    return err("unsupported");
                }
                self.group_calls_sync_all(ctx, &mut rep);
            }
            GroupIntent::DescribeCall {
                conversation_id,
                call_id,
                to,
                kind,
                description,
            } => self.group_call_describe(
                ctx,
                &conversation_id,
                &call_id,
                to,
                kind,
                &description,
                &mut rep,
            )?,
            GroupIntent::ForwardCall {
                conversation_id,
                call_id,
                to,
                home,
                room_id,
                capability,
                index,
                roster,
            } => {
                let roster = roster
                    .into_iter()
                    .map(|(i, device, join)| {
                        crate::calls::group_keys::Participation::new(device, join)
                            .map(|p| (i, p))
                            .map_err(|_| GroupError("bad_forward_grant"))
                    })
                    .collect::<R<Vec<_>>>()?;
                let grant = crate::calls::forward_grant::ForwardGrant {
                    home,
                    room_id,
                    capability,
                    index,
                    roster,
                };
                self.group_call_forward(ctx, &conversation_id, &call_id, to, &grant, &mut rep)?;
            }
        }
        Ok(rep)
    }

    fn group_create(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        name: &str,
        rels: &[String],
        protection: u64,
        admins_only: bool,
        rep: &mut GroupReply,
    ) -> R<()> {
        room::bundle(protection)?; // reserved values are refused before anything is created
        // Every chosen person must be eligible before anything is created.
        let mut accounts = BTreeSet::new();
        for r in rels {
            let a = self.group_active_peer(r)?;
            if a == ctx.my_account || !accounts.insert(a) {
                return err("duplicate_person");
            }
        }
        if accounts.len() + 1 > super::PRODUCT_MEMBER_CAP {
            return err("group_full");
        }
        let conv = fill(ctx.rng, 32);
        let gid = fill(ctx.rng, 24);
        let mut g = genesis(&GenesisParams {
            conversation_id: conv.clone(),
            creator: Principal::account(ctx.my_account.clone()),
            creator_incarnation: rand16(ctx.rng),
            creator_device: ctx.engine.device_id().to_vec(),
            admin_role_id: rand16(ctx.rng),
            member_role_id: rand16(ctx.rng),
            name: name.to_string(),
            protection,
        })?;
        if admins_only {
            for r in g
                .role_definitions
                .iter_mut()
                .filter(|r| r.display_name == "Member")
            {
                r.grants
                    .retain(|c| !room::SENDING_CAPS.contains(&c.as_str()));
            }
            g.normalize();
        }
        let profile = if ctx.large_rooms {
            super::migration::HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE
        } else {
            super::migration::NEW_GROUP_PROFILE
        };
        mls(ctx.engine.create_group_for(env!(ctx), &gid, &conv, profile))?;
        self.group_install_genesis(&g)?;
        self.group_bind_mls_id(&conv, &gid)?;
        // The creator's leaf is fresh; it is not a newly joined device (ADR-0331).
        self.group_key_refreshed(&conv, ctx.now_ms, &mut *ctx.rng);
        let (dev, acct, pk) = (
            ctx.engine.device_id().to_vec(),
            ctx.my_account.clone(),
            ctx.signer.public(),
        );
        self.group_register(&conv, &dev, &acct, &pk);
        self.group_crypto_save(&*ctx.engine);
        rep.events.push(GroupEvent::Created {
            conversation_id: conv.clone(),
        });
        for r in rels {
            self.group_invite(ctx, &conv, r, None, rep)?;
        }
        Ok(())
    }

    pub(super) fn group_invite(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        rel: &str,
        rejoin: Option<&str>,
        rep: &mut GroupReply,
    ) -> R<String> {
        let g = self.group_state(conv)?;
        let me = Principal::account(ctx.my_account.clone());
        // D-g6: inviting needs `room.invite` (registry operation control.member.invite).
        if !g.capabilities_of(&me).contains("room.invite") {
            return err("not_authorized");
        }
        if has_bridge(&g) {
            return err("room_has_service_member");
        }
        let peer = self.group_active_peer(rel)?;
        if rejoin.is_none() && g.member(&Principal::account(peer.clone())).is_some() {
            return err("already_member");
        }
        if g.moderation().banned(&Principal::account(peer.clone())) {
            return err("banned");
        }
        let live: Vec<&GroupInviteRec> = self
            .group_invites
            .values()
            .filter(|i| {
                i.dir == InviteDir::Outgoing
                    && i.conversation_id == h(conv)
                    && matches!(
                        i.state,
                        InviteState::Offered | InviteState::Accepted | InviteState::Admitting
                    )
            })
            .collect();
        if live.iter().any(|i| i.peer_account == h(&peer)) {
            return err("already_invited");
        }
        let new_members = live.iter().filter(|i| i.rejoin.is_none()).count();
        if rejoin.is_none() && g.membership.len() + new_members + 1 > super::PRODUCT_MEMBER_CAP {
            return err("group_full");
        }
        let profile = mls(ctx.engine.group_profile(&self.group_mls_id(conv)?))?;
        let raw: [u8; 16] = (rand16(ctx.rng).try_into()).expect("16 bytes");
        let id = h(&raw);
        // Someone who may let people in completes the invitation alone, so nothing more is signed about it.
        let offer = (rejoin.is_none() && !g.capabilities_of(&me).contains(CAP_ADMIT))
            .then(|| self.group_offer(ctx, conv, &raw, &peer))
            .transpose()?;
        self.group_invites.insert(
            id.clone(),
            GroupInviteRec {
                id: id.clone(),
                conversation_id: h(conv),
                group_name: g.profile.name.clone(),
                dir: InviteDir::Outgoing,
                state: InviteState::Offered,
                relationship_id: rel.to_string(),
                peer_account: h(&peer),
                releases: vec![],
                intent_id: None,
                created_ms: ctx.now_ms,
                rejoin: rejoin.map(str::to_string),
                approved: false,
                profile,
                offer: offer.clone(),
                consent: None,
                given_at: None,
                ask: None,
                invited_by: None,
                link: None,
                via_link: None,
                own_device: None,
            },
        );
        rep.events.push(GroupEvent::InviteSent {
            invite_id: id.clone(),
        });
        rep.out.push(Outbound {
            to: Target::Relationship(rel.to_string()),
            wire: std::sync::Arc::new(GroupWire::Invite {
                invite_id: id.clone(),
                conversation_id: h(conv),
                name: g.profile.name,
                profile,
                offer,
            }),
        });
        Ok(id)
    }

    fn group_accept(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        invite_id: &str,
        siblings: Vec<DeviceRelease>,
        rep: &mut GroupReply,
    ) -> R<()> {
        let inv = self
            .group_invites
            .get(invite_id)
            .cloned()
            .ok_or(GroupError("unknown_invite"))?;
        if inv.dir != InviteDir::Incoming || inv.state != InviteState::Offered {
            return err("bad_invite_state");
        }
        // The relationship must still be Active and still be the inviter.
        if self.group_invite_peer(&ctx.my_account, &inv.relationship_id)? != un(&inv.peer_account)?
        {
            return err("relationship_not_active");
        }
        let kp = mls(ctx.engine.key_package_for(env!(ctx), inv.profile))?;
        let mut releases = vec![DeviceRelease {
            device: h(ctx.engine.device_id()),
            key_package: h(&kp.bytes),
            pk: h(&ctx.signer.public()),
        }];
        releases.extend(siblings);
        self.group_crypto_save(&*ctx.engine);
        let consent = (inv.offer.as_deref())
            .map(|o| {
                // A repeated answer still says when the person said yes, not when their device repeated it.
                let given_at = (inv.given_at)
                    .filter(|_| inv.own_device.is_none())
                    .unwrap_or(ctx.now_ms / 1000);
                Ok((self.group_consent(ctx, o, &releases, given_at)?, given_at))
            })
            .transpose()?;
        let i = self.group_invites.get_mut(invite_id).expect("checked");
        i.state = InviteState::Accepted;
        i.releases = releases.clone();
        i.given_at = consent.as_ref().map(|(_, at)| *at);
        rep.events.push(GroupEvent::InviteAccepted {
            invite_id: invite_id.to_string(),
        });
        rep.out.push(Outbound {
            to: Target::Relationship(inv.relationship_id),
            wire: std::sync::Arc::new(GroupWire::Accept {
                invite_id: invite_id.to_string(),
                releases,
                consent: consent.map(|(signed, _)| signed),
            }),
        });
        Ok(())
    }

    fn group_decline(&mut self, invite_id: &str, rep: &mut GroupReply) -> R<()> {
        let i = self
            .group_invites
            .get_mut(invite_id)
            .ok_or(GroupError("unknown_invite"))?;
        if i.dir != InviteDir::Incoming || i.state != InviteState::Offered {
            return err("bad_invite_state");
        }
        i.state = InviteState::Declined;
        let rel = i.relationship_id.clone();
        rep.events.push(GroupEvent::InviteDeclined {
            invite_id: invite_id.to_string(),
        });
        rep.out.push(Outbound {
            to: Target::Relationship(rel),
            wire: std::sync::Arc::new(GroupWire::Decline {
                invite_id: invite_id.to_string(),
            }),
        });
        Ok(())
    }

    /// The Add for an accepted invitation (`member.admit`, then an MLS Add of the released devices).
    fn group_admit(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        invite_id: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let inv = self
            .group_invites
            .get(invite_id)
            .cloned()
            .ok_or(GroupError("unknown_invite"))?;
        let conv = un(&inv.conversation_id)?;
        let g = self.group_state(&conv)?;
        self.group_member_invite_current(&inv, &g, ctx.now_ms / 1000)?;
        // Where an admin approves each new person, a person waits for that answer (a returning device does not).
        if self.group_needs_yes(&inv, &g) {
            return err("join_needs_approval");
        }
        // A newcomer can prove a bot's leaf (ADR-0447), not yet a bridge's (ADR-0309 rule 12).
        if has_bridge(&g) {
            return err("room_has_service_member");
        }
        // Before any Commit is prepared, every released KeyPackage's own leaf must be proven by
        // the invitee account's validated current head; the release's `device` and `pk` only have to agree with it.
        let invitee = un(&inv.peer_account)?;
        let eps = inv
            .releases
            .iter()
            .map(|r| mls(ctx.engine.key_package_endpoint(&un(&r.key_package)?)))
            .collect::<R<Vec<_>>>()?;
        let bound = self.group_bind(&hex(&conv), &eps, Some(&invitee))?;
        for (r, b) in inv.releases.iter().zip(&bound) {
            if un(&r.device)? != b.device || un(&r.pk)? != b.pk {
                return err("release_mismatch");
            }
        }
        let body = if inv.own_device.is_some() {
            self.group_own_add(ctx, &g, &inv)?
        } else if inv.rejoin.is_some() {
            if self.group_carriage.outbox.len() + self.group_dir(&conv).len().saturating_sub(1)
                > super::carriage::MAX_OUTBOX
            {
                return err("outbox_full");
            }
            self.group_rejoin_add(ctx, &g, &inv, &inv.releases)?
        } else {
            let member_role = g
                .role_definitions
                .iter()
                .find(|r| r.display_name == "Member")
                .map(|r| r.id.clone())
                .ok_or(GroupError("no_member_role"))?;
            let who = Principal::account(invitee);
            let mut args = vec![
                (0, p_val(&who)),
                (1, Value::Bytes(rand16(ctx.rng))),
                (2, Value::Array(vec![Value::Bytes(member_role)])),
                (3, Value::Uint(1)),
            ];
            if let Some(v) = &inv.via_link {
                args.push((4, Value::Bytes(un(&v.join_ref)?)));
            }
            intent_body(&g, &rand16(ctx.rng), op::MEMBER_ADMIT, 1, m(args))
        };
        let kps = inv
            .releases
            .iter()
            .map(|r| un(&r.key_package))
            .collect::<R<Vec<_>>>()?;
        // A returning member's own devices are never refused by the leaf limit (ADR-0284 rule 3), and another device of a
        // member only by the one every member's device checks.
        let gid = self.group_mls_id(&conv)?;
        let cap = product_leaf_cap(ctx.large_rooms, g.queue_home().is_some());
        let cap = (inv.rejoin.is_none() && inv.own_device.is_none()).then_some(cap);
        if inv.rejoin.is_none() && !leaves_fit(&*ctx.engine, &gid, kps.len(), cap)? {
            return err("group_full");
        }
        if !adds_fit(&*ctx.engine, &gid, kps.len())? {
            return err("too_many_adds");
        }
        let id = self.group_prepare_intent(
            ctx,
            &body,
            &CommitPlan::Add(kps),
            &ctx.my_account.clone(),
            None,
        )?;
        let added: Vec<(String, String, String)> = bound
            .iter()
            .map(|b| (h(&b.device), h(&b.account), h(&b.pk)))
            .collect();
        let my_dev = ctx.engine.device_id().to_vec();
        self.group_queue_will_tell(&conv, added.iter().map(|(d, _, _)| d));
        rep.out.extend(self.group_commit_wires(
            &conv,
            &my_dev,
            &id,
            &my_dev,
            added,
            ctx.now_ms / 1000,
        )?);
        let i = self.group_invites.get_mut(invite_id).expect("checked");
        i.state = InviteState::Admitting;
        i.intent_id = Some(id.clone());
        rep.events
            .push(GroupEvent::CommitPrepared { intent_id: id });
        Ok(())
    }

    fn group_leave(&mut self, ctx: &mut GroupCtx<'_>, conv: &[u8], rep: &mut GroupReply) -> R<()> {
        let g = self.group_state(conv)?;
        let me = Principal::account(ctx.my_account.clone());
        let inc = g
            .member(&me)
            .ok_or(GroupError("not_a_member"))?
            .incarnation
            .clone();
        let body = intent_body(
            &g,
            &rand16(ctx.rng),
            op::MEMBER_LEAVE,
            3,
            target_args(&me, &inc),
        );
        // The last person in the group ends it: there is nobody to tell, so it is only dropped here.
        if !others_remain(&g, &me) {
            self.group_forget(conv);
            rep.events.push(GroupEvent::NoLongerMember {
                conversation_id: conv.to_vec(),
            });
            return Ok(());
        }
        // Refused here when every receiver would refuse it (`governance_would_empty`: hand over first, ADR-0367), so a
        // leave that cannot happen never closes the group on this device.
        apply(&g, &Intent::decode(&body)?, &me, g.mls_epoch_ref + 1)?;
        // D-g14: nobody commits their own removal; the coordinator (first of the succession) sequences it.
        let dir = self.group_dir(conv);
        let my_dev = h(ctx.engine.device_id());
        let to = g
            .coordinator_succession
            .iter()
            .map(|d| h(d))
            .find(|d| *d != my_dev && dir.contains_key(d))
            .or_else(|| dir.keys().find(|d| **d != my_dev).cloned())
            .ok_or(GroupError("no_committer"))?;
        let account = unhex(&dir[&to].account).map_err(|_| GroupError("record_corrupt"))?;
        self.group_leaving.insert(h(conv));
        rep.out.push(Outbound {
            to: Target::Device {
                account,
                device: un(&to)?,
            },
            wire: std::sync::Arc::new(GroupWire::LeaveRequest {
                conversation_id: h(conv),
                intent: h(&body),
                signed: {
                    let rnd = crate::crypto::rng::arr32(&mut *ctx.rng);
                    let dev: [u8; 16] = ctx
                        .engine
                        .device_id()
                        .try_into()
                        .map_err(|_| GroupError("record_corrupt"))?;
                    Some(h(&super::carriage::sign_intent(
                        ctx.signer, &dev, &body, rnd,
                    )))
                },
            }),
        });
        Ok(())
    }

    /// Drop what this device holds of a group it is no longer in.
    fn group_forget(&mut self, conv: &[u8]) {
        let key = h(conv);
        self.groups.remove(&key);
        self.group_devices.remove(&key);
        self.group_scope_members.remove(&key);
        self.group_leaving.remove(&key);
        self.group_room_queue.remove(&key);
        self.group_photos.remove(&key);
        self.group_photo_asks.remove(&key);
        self.group_past.remove(&key);
        self.group_history_forget(&key);
        let own: Vec<String> = (self.group_invites.values())
            .filter(|i| i.own_device.is_some() && i.conversation_id == key)
            .map(|i| i.id.clone())
            .collect();
        for id in own {
            self.group_member_invite_forget(&id, false);
        }
        self.group_links.retain(|_, l| l.conversation_id != key);
        self.group_link_ends.retain(|_, (room, _)| *room != key);
        let links = &self.group_links;
        self.group_link_in
            .retain(|a| links.contains_key(&a.join_ref));
        let asked: Vec<String> = (self.group_invites.values())
            .filter(|i| i.via_link.is_some() && i.conversation_id == key)
            .map(|i| i.id.clone())
            .collect();
        for id in asked {
            self.group_member_invite_forget(&id, false);
        }
    }

    fn group_remove(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        account: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let g = self.group_state(conv)?;
        let who = Principal::account(account.to_vec());
        let inc = g
            .member(&who)
            .ok_or(GroupError("not_a_member"))?
            .incarnation
            .clone();
        let body = intent_body(
            &g,
            &rand16(ctx.rng),
            op::MEMBER_REMOVE,
            1,
            target_args(&who, &inc),
        );
        {
            let (me, dev) = (ctx.my_account.clone(), ctx.engine.device_id().to_vec());
            self.group_reduce(ctx, conv, &body, account, &me, &dev, None, rep)
        }
    }

    /// Prepare a reduction (remove or leave) of `account`'s devices and fan the Commit out to everyone, the removed
    /// devices included (they must learn it).
    #[allow(clippy::too_many_arguments)]
    fn group_reduce(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        body: &[u8],
        account: &[u8],
        actor: &[u8],
        actor_device: &[u8],
        signed: Option<Vec<u8>>,
        rep: &mut GroupReply,
    ) -> R<()> {
        let devs = self.group_devices_of(conv, account);
        if devs.is_empty() {
            return err("unknown_member_devices");
        }
        let id = self.group_prepare_intent(ctx, body, &CommitPlan::Remove(devs), actor, signed)?;
        let my_dev = ctx.engine.device_id().to_vec();
        rep.out.extend(self.group_commit_wires(
            conv,
            &my_dev,
            &id,
            actor_device,
            vec![],
            ctx.now_ms / 1000,
        )?);
        rep.events
            .push(GroupEvent::CommitPrepared { intent_id: id });
        Ok(())
    }

    /// ADR-0330: the coordinator starts the in-place move of a profile-3 Room to profile 4, only with larger Rooms on.
    fn group_raise_limit(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        if !ctx.large_rooms {
            return err("large_rooms_off");
        }
        let head = self.group_state(conv)?;
        let me = ctx.engine.device_id().to_vec();
        if head.coordinator_succession.first() != Some(&me) {
            return err("waiting_for_coordinator");
        }
        let mut id = [0u8; 16];
        ctx.rng.fill_bytes(&mut id);
        let (intent_id, mv) = self.group_journal_prepare_move(
            conv,
            super::migration::HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE,
            id,
            &mut *ctx.engine,
            env!(ctx),
            ctx.signer,
        )?;
        let wire = std::sync::Arc::new(GroupWire::Migration {
            conversation_id: h(conv),
            signed_record: h(&mv.signed_record),
            signed_binding: h(&mv.signed_binding),
            commit: h(&mv.commit),
        });
        rep.out.extend(
            self.group_leaf_targets(&h(conv), ctx.now_ms / 1000)
                .iter()
                .filter(|(d, _)| **d != h(&me))
                .filter_map(|(d, r)| {
                    Some(Outbound {
                        to: Target::Device {
                            account: unhex(&r.account).ok()?,
                            device: unhex(d).ok()?,
                        },
                        wire: wire.clone(),
                    })
                }),
        );
        rep.events.push(GroupEvent::CommitPrepared { intent_id });
        Ok(())
    }

    /// ADR-0330: a received in-place move. The committer must be a roster device whose key this device's own
    /// directory holds and whose head still authorizes it; the journal checks and applies the rest.
    fn group_move_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        signed_record: &[u8],
        signed_binding: &[u8],
        commit: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let dir = self.group_dir(conv);
        let committer =
            super::migration::migration_signer(signed_record).ok_or(GroupError("malformed"))?;
        let Some(rec) = dir.get(&h(&committer)).cloned() else {
            rep.events.push(GroupEvent::Dropped("unknown_committer"));
            return Ok(());
        };
        if !self.group_commit_authorized(&h(conv), &un(&rec.account)?, &committer, &un(&rec.pk)?) {
            rep.events
                .push(GroupEvent::Dropped("committer_not_authorized"));
            return Ok(());
        }
        let key_of = |d: &[u8]| dir.get(&h(d)).and_then(|r| unhex(&r.pk).ok());
        let out = self.group_receive_move(
            signed_record,
            signed_binding,
            commit,
            &key_of,
            &mut *ctx.engine,
            env!(ctx),
        )?;
        match out {
            ReceiveOutcome::Applied { superseded, .. } => {
                if let Some(intent_id) = superseded {
                    rep.events.push(GroupEvent::CommitSuperseded { intent_id });
                }
                // ADR-0331: a member that was in the Room before the move keeps its leaf; it is not newly joined.
                self.group_links_profile(ctx, conv)?;
                self.group_key_known(conv, ctx.now_ms, &mut *ctx.rng);
            }
            ReceiveOutcome::OwnCandidate(id) => self.group_commit_accepted(ctx, &id, rep)?,
            ReceiveOutcome::Duplicate | ReceiveOutcome::Loses => {}
        }
        Ok(())
    }

    pub(super) fn group_commit_accepted(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        intent_id: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let e = self
            .group_journal
            .get(intent_id)
            .cloned()
            .ok_or(GroupError("unknown_intent"))?;
        if e.migration.is_some() || e.key_update {
            // ADR-0330, ADR-0331: an accepted in-place move or key update changes no roster, policy or invite; only
            // the epoch moves. Either refreshed this device's own leaf.
            self.group_journal_accept(intent_id, &mut *ctx.engine)?;
            self.group_links_profile(ctx, &un(&e.conversation_id)?)?;
            self.group_key_refreshed(&un(&e.conversation_id)?, ctx.now_ms, &mut *ctx.rng);
            return Ok(());
        }
        let conv = un(&e.conversation_id)?;
        if let Some(request) = &e.readd {
            let welcome = (e.candidate.as_ref())
                .and_then(|c| c.welcome.clone())
                .ok_or(GroupError("record_corrupt"))?;
            self.group_journal_accept(intent_id, &mut *ctx.engine)?;
            return self.group_readd_accepted(ctx, &conv, &un(request)?, &welcome, rep);
        }
        let before = self.group_state(&conv)?;
        let actor = un(&e.actor_account)?;
        let intent = Intent::decode(&un(&e.intent_body)?)?;
        if matches!(intent.operation, op::DEVICE_ADD | op::DEVICE_REMOVE_REVOKED) {
            let who = Principal::account(actor.clone());
            self.group_device_committer(&before, &intent, ctx.engine.device_id(), &who)?;
            // An account state that arrived since the Commit was prepared may have taken the added device out.
            self.group_own_change_current(&conv, &before, &intent, &who)?;
        }
        let after = self.group_journal_accept(intent_id, &mut *ctx.engine)?;
        self.group_after_change(&conv, &before, &after, &actor, ctx.now_ms, rep);
        if before.profile.name != after.profile.name {
            self.community_group_renamed(ctx, &conv, rep);
        }
        if before.profile.avatar_ref != after.profile.avatar_ref {
            let all: Vec<String> = self.group_dir(&conv).into_keys().collect();
            self.group_photo_send(ctx, &conv, &all, rep);
        }
        let welcome = e.candidate.as_ref().and_then(|c| c.welcome.clone());
        self.group_scope_accepted(ctx, intent_id, welcome.as_deref(), &after, rep)?;
        // An accepted Add releases the Welcome over the 1:1 (the head state and the directory travel with it).
        let inv = self
            .group_invites
            .values()
            .find(|i| i.intent_id.as_deref() == Some(intent_id))
            .cloned();
        if let Some(inv) = inv {
            let cand = e
                .candidate
                .as_ref()
                .ok_or(GroupError("bad_journal_state"))?;
            let welcome = cand.welcome.clone().ok_or(GroupError("record_corrupt"))?;
            for r in &inv.releases {
                self.group_register(&conv, &un(&r.device)?, &un(&inv.peer_account)?, &un(&r.pk)?);
            }
            let directory = self
                .group_dir(&conv)
                .into_iter()
                .map(|(d, r)| (d, r.account, r.pk))
                .collect();
            self.group_invites.get_mut(&inv.id).expect("found").state = InviteState::Done;
            // A member's invitee has no relationship with this device: the Welcome goes to the device they released.
            let direct = inv.invited_by.is_some() || inv.own_device.is_some();
            let to = match (direct, inv.releases.first()) {
                (true, Some(r)) => Target::Device {
                    account: un(&inv.peer_account)?,
                    device: un(&r.device)?,
                },
                _ => Target::Relationship(inv.relationship_id),
            };
            rep.out.push(Outbound {
                to,
                wire: std::sync::Arc::new(GroupWire::Welcome {
                    invite_id: inv.id,
                    welcome,
                    state: h(&after.encode()),
                    directory,
                    bots: None,
                }),
            });
            // Whoever let them in passes the group's photo on (ADR-0437).
            let new: Vec<String> = inv.releases.iter().map(|r| r.device.clone()).collect();
            self.group_photo_send(ctx, &conv, &new, rep);
        }
        if intent.operation == op::DEVICE_REMOVE_REVOKED {
            let device = super::b(super::req(&intent.args, 2)?)?;
            if super::target_of(&intent.args)?.0.kind == super::PRINCIPAL_ACCOUNT {
                self.group_forget_removed_device(ctx, &conv, &device, rep);
                if self.group_rejoin_after_removal(ctx, intent_id, rep) {
                    return Ok(());
                }
            } else {
                self.group_scope_endpoint_gone(&conv, &device, rep);
            }
        }
        if matches!(intent.operation, op::MEMBER_ADMIT | op::DEVICE_ADD) {
            let newcomer = topics::Newcomer {
                by: &actor,
                by_this_device: true,
                device: intent.operation == op::DEVICE_ADD,
            };
            self.group_topics_tell_newcomers(ctx, &conv, newcomer, rep);
            self.community_tell_newcomers(ctx, &conv, newcomer, rep);
        }
        // a queued Room setting goes on with its next Commit now that the journal is free
        if let Err(x) = self.group_room_advance(ctx, &conv, rep) {
            rep.events.push(GroupEvent::RoomSettingBlocked {
                conversation_id: conv.clone(),
                reason: x.0,
            });
        }
        self.group_admit_waiting(ctx, &conv, rep);
        Ok(())
    }

    /// An accepted invitation whose Add could not be prepared because another Commit was open (`journal_busy`) is
    /// admitted now that the journal is free: one Commit at a time, each accepted at once (ADR-0189 section 2).
    fn group_admit_waiting(&mut self, ctx: &mut GroupCtx<'_>, conv: &[u8], rep: &mut GroupReply) {
        let key = h(conv);
        if self
            .group_journal
            .values()
            .any(|e| e.conversation_id == key && !e.state.is_terminal())
        {
            return;
        }
        let Ok(g) = self.group_state(conv) else {
            return;
        };
        let waiting = self
            .group_invites
            .values()
            .find(|i| {
                i.dir == InviteDir::Outgoing
                    && i.state == InviteState::Accepted
                    && i.conversation_id == key
                    && i.intent_id.is_none()
                    && i.own_device.is_none() // `group_own_step`
                    && !self.group_needs_yes(i, &g)
            })
            .map(|i| i.id.clone());
        if let Some(id) = waiting
            && let Err(x) = self.group_admit(ctx, &id, rep)
        {
            self.group_member_invite_failed(&id, x.0);
            rep.events.push(GroupEvent::AdmitBlocked {
                invite_id: id,
                reason: x.0,
            });
        }
    }

    /// The next step of a Room setting, from the state `g`: the single operation and its arguments, or `None` when `g`
    /// already satisfies the setting.
    fn room_next_op(&self, g: &GroupState, s: &Setting) -> R<Option<(u64, Value)>> {
        let policy_args = |a: Vec<(u64, Value)>| (op::SECURITY_POLICY_SET, m(a));
        let role = |want: bool| -> R<(u64, Value)> {
            let mut r = room::member_role(g)
                .cloned()
                .ok_or(GroupError("no_member_role"))?;
            r.grants.retain(|c| c != "room.invite");
            if want {
                r.grants.push("room.invite".into());
            }
            Ok((op::ROLE_DEFINE, m(vec![(0, r.value())])))
        };
        let sending = |everyone: bool| -> R<(u64, Value)> {
            let mut r = room::member_role(g)
                .cloned()
                .ok_or(GroupError("no_member_role"))?;
            r.grants
                .retain(|c| !room::SENDING_CAPS.contains(&c.as_str()));
            if everyone {
                r.grants
                    .extend([CAP_POST, CAP_REPLY, CAP_UPLOAD].map(String::from));
                // Only where the group's roles name it: an older group's admin could not give it (ADR-0382).
                if room::names_calls(g) {
                    r.grants.push(room::CAP_START_CALL.into());
                }
                r.grants.sort();
            }
            Ok((op::ROLE_DEFINE, m(vec![(0, r.value())])))
        };
        let p = &g.policy;
        Ok(match s {
            Setting::Protection(x) => {
                let b = room::bundle(*x)?;
                if p.join_rule != b.join_rule {
                    Some((op::ADMISSION_SET, m(vec![(0, Value::Uint(b.join_rule))])))
                } else {
                    let mut a = vec![];
                    if p.new_device_policy != b.new_device_policy {
                        a.push((0, Value::Uint(b.new_device_policy)));
                    }
                    if p.history_policy != b.history_policy {
                        a.push((1, Value::Uint(b.history_policy)));
                    }
                    if p.security_profile != b.security_profile {
                        a.push((3, Value::Uint(b.security_profile)));
                    }
                    if !a.is_empty() {
                        Some(policy_args(a))
                    } else if room::members_may_invite(g) != b.members_may_invite {
                        Some(role(b.members_may_invite)?)
                    } else {
                        None
                    }
                }
            }
            Setting::JoinRule(v) => {
                (p.join_rule != *v).then(|| (op::ADMISSION_SET, m(vec![(0, Value::Uint(*v))])))
            }
            Setting::NewDevicePolicy(v) => {
                (p.new_device_policy != *v).then(|| policy_args(vec![(0, Value::Uint(*v))]))
            }
            Setting::HistoryPolicy(v) => {
                if *v == 2 {
                    return err("history_window_required");
                }
                (p.history_policy != *v).then(|| policy_args(vec![(1, Value::Uint(*v))]))
            }
            Setting::MembersMayInvite(x) => (room::members_may_invite(g) != *x)
                .then(|| role(*x))
                .transpose()?,
            Setting::MembersMaySend(x) => (room::members_may_send(g) != *x)
                .then(|| sending(*x))
                .transpose()?,
            Setting::Photo { .. } => return err("bad_photo"),
            Setting::AvatarRef(avatar_ref) => {
                let mut profile = g.profile.clone();
                profile.avatar_ref = avatar_ref.clone();
                (profile != g.profile).then(|| (op::PROFILE_SET, m(vec![(0, profile.value())])))
            }
            Setting::Profile { name, description } => {
                let mut profile = g.profile.clone();
                profile.name = name.clone();
                profile.description = (!description.is_empty()).then(|| description.clone());
                (profile != g.profile).then(|| (op::PROFILE_SET, m(vec![(0, profile.value())])))
            }
            Setting::Admin { account, admin } => {
                // A member who left meanwhile has nothing left to change.
                let Some(member) = g.membership.iter().find(|x| h(&x.principal.id) == *account)
                else {
                    return Ok(None);
                };
                let is = if *admin {
                    room::has_admin_role(g, account)
                } else {
                    room::admins(g).contains(account)
                };
                if is == *admin {
                    return Ok(None);
                }
                let role = if *admin {
                    room::admin_role(g)
                } else {
                    room::member_role(g)
                }
                .ok_or(GroupError("no_member_role"))?;
                let mut args = vec![(0, p_val(&member.principal))];
                args.push((1, Value::Bytes(member.incarnation.clone())));
                args.push((2, Value::Array(vec![Value::Bytes(role.id.clone())])));
                Some((op::ROLE_ASSIGN, m(args)))
            }
            Setting::MembersMay { right, allowed } => {
                if room::members_may(g, *right) == *allowed {
                    None
                } else {
                    let mut r = room::member_role(g)
                        .cloned()
                        .ok_or(GroupError("no_member_role"))?;
                    r.grants.retain(|c| c != right.capability());
                    if *allowed {
                        r.grants.push(right.capability().into());
                        r.grants.sort();
                    }
                    Some((op::ROLE_DEFINE, m(vec![(0, r.value())])))
                }
            }
            Setting::AdminRights {
                account,
                rights,
                title,
            } => {
                let Some(member) = g.membership.iter().find(|x| h(&x.principal.id) == *account)
                else {
                    return Ok(None);
                };
                let member_role = room::member_role(g).ok_or(GroupError("no_member_role"))?;
                let name = if title.is_empty() {
                    room::NO_TITLE
                } else {
                    title
                };
                let mut grants: Vec<String> = room::ADMIN_BASE_CAPS
                    .iter()
                    .copied()
                    .chain(rights.iter().flat_map(|r| r.capabilities().iter().copied()))
                    .map(String::from)
                    .collect();
                if rights.contains(&room::AdminRight::RemovePeople) {
                    grants.extend(room::with_remove_people(g));
                }
                if room::names_calls(g) {
                    grants.push(room::CAP_START_CALL.into());
                }
                grants.sort();
                grants.dedup();
                // Their own role if they have one, else one nobody holds any more, else a new one.
                let held = |r: &RoleDef| g.membership.iter().any(|x| x.role_ids.contains(&r.id));
                let shared = |r: &RoleDef| {
                    (g.membership.iter())
                        .any(|x| x.principal != member.principal && x.role_ids.contains(&r.id))
                };
                let id = room::own_role(g, account)
                    .filter(|r| !shared(r))
                    .or_else(|| {
                        g.role_definitions.iter().find(|r| {
                            r.display_name != "Admin" && r.display_name != "Member" && !held(r)
                        })
                    })
                    .map(|r| r.id.clone())
                    .unwrap_or_else(|| {
                        crate::crypto::sha256(&[
                            &g.conversation_id,
                            &member.principal.id,
                            &g.state_version.to_be_bytes(),
                        ])[..16]
                            .to_vec()
                    });
                let role = RoleDef {
                    id,
                    display_name: name.to_string(),
                    grants,
                    grantable_scope: None,
                };
                let now = g.role_definitions.iter().find(|r| r.id == role.id);
                let mut ids = vec![member_role.id.clone(), role.id.clone()];
                ids.sort();
                let mut have = member.role_ids.clone();
                have.sort();
                if now.is_none_or(|r| {
                    r.display_name != role.display_name || {
                        let mut a = r.grants.clone();
                        a.sort();
                        a != role.grants
                    }
                }) {
                    Some((op::ROLE_DEFINE, m(vec![(0, role.value())])))
                } else if have != ids {
                    Some((
                        op::ROLE_ASSIGN,
                        m(vec![
                            (0, p_val(&member.principal)),
                            (1, Value::Bytes(member.incarnation.clone())),
                            (2, Value::Array(ids.into_iter().map(Value::Bytes).collect())),
                        ]),
                    ))
                } else {
                    None
                }
            }
            Setting::RemoveOwner { account } => {
                let mut governance = g.governance.clone();
                governance.principals.retain(|p| h(&p.id) != *account);
                (governance != g.governance)
                    .then(|| (op::GOVERNANCE_SET, m(vec![(0, governance.value())])))
            }
            Setting::Successor { account } => {
                let Some(member) = g.membership.iter().find(|x| h(&x.principal.id) == *account)
                else {
                    return Ok(None);
                };
                if !room::has_admin_role(g, account) {
                    return self.room_next_op(
                        g,
                        &Setting::Admin {
                            account: account.clone(),
                            admin: true,
                        },
                    );
                }
                let theirs = self.group_devices_of(&g.conversation_id, &member.principal.id);
                let first = g.coordinator_succession.first();
                let seated = g.governance.principals.contains(&member.principal);
                if seated && (theirs.is_empty() || first.is_some_and(|d| theirs.contains(d))) {
                    return Ok(None);
                }
                let mut governance = g.governance.clone();
                if !seated {
                    governance.principals.push(member.principal.clone());
                    governance.normalize();
                }
                let mut succession = theirs.clone();
                succession.extend(
                    g.coordinator_succession
                        .iter()
                        .filter(|d| !theirs.contains(d))
                        .cloned(),
                );
                succession.truncate(super::MAX_SUCCESSION);
                Some((
                    op::GOVERNANCE_SET,
                    m(vec![
                        (0, governance.value()),
                        (
                            1,
                            Value::Array(succession.into_iter().map(Value::Bytes).collect()),
                        ),
                    ]),
                ))
            }
            Setting::Ban {
                account,
                banned,
                until,
            } => {
                let who = Principal::account(un(account)?);
                let now = (g.moderation().bans.into_iter()).find(|b| b.who == who);
                let args = |t: &Option<u64>| {
                    let mut a = vec![(0, p_val(&who))];
                    a.extend(t.map(|t| (1, Value::Uint(t))));
                    m(a)
                };
                match (banned, now) {
                    (true, Some(b)) if b.until == *until => None,
                    (true, _) => Some((op::MEMBER_BAN, args(until))),
                    (false, Some(_)) => Some((op::MEMBER_UNBAN, args(&None))),
                    (false, None) => None,
                }
            }
            Setting::Delivery { url, queue, .. } => {
                let want = match (url, queue) {
                    (Some(url), Some(queue)) => Some(QueueHome {
                        url: url.clone(),
                        queue: un(queue)?,
                    }),
                    (None, None) => None,
                    _ => return err("delivery_invalid"),
                };
                let args = QueueHome::value(want.as_ref());
                QueueHome::parse(&args)?;
                // A queue serves people's devices only (ADR-0445): a group with a bot in it stays off queues.
                if want.is_some() && has_automated(g) {
                    return err("room_has_service_member");
                }
                (g.queue_home() != want).then_some((op::DELIVERY_SET, args))
            }
            Setting::TopicModerator { topic, account, on } => {
                let who = Principal::account(un(account)?);
                let topic: [u8; 16] = id16(topic)?;
                let held = (g.topic_moderators().into_iter())
                    .find(|x| x.topic == topic && x.who == who)
                    .map(|x| x.instance.to_vec());
                let args = |instance: Vec<u8>| {
                    m(vec![
                        (0, Value::Bytes(topic.to_vec())),
                        (1, p_val(&who)),
                        (2, Value::Bytes(instance)),
                    ])
                };
                match (*on, held) {
                    // Somebody who left meanwhile is not appointed. The appointment's id is made from the state it was
                    // made at (the canonical creation digest of the design).
                    (true, None) if g.member(&who).is_some() => {
                        let new = crate::crypto::sha256(&[
                            b"om-core/topic-moderator/v1",
                            &g.hash(),
                            &topic,
                            &who.id,
                        ]);
                        Some((op::TOPIC_MODERATOR_ADD, args(new[..16].to_vec())))
                    }
                    (false, Some(instance)) => Some((op::TOPIC_MODERATOR_REMOVE, args(instance))),
                    _ => None,
                }
            }
            Setting::SlowMode(s) => (g.moderation().slow_mode != *s)
                .then(|| (op::SLOW_MODE_SET, m(vec![(0, Value::Uint(s.unwrap_or(0)))]))),
            Setting::Limits {
                account,
                limits,
                until,
            } => {
                let who = Principal::account(un(account)?);
                let want: BTreeSet<_> = limits.iter().copied().collect();
                let x = g.moderation();
                let now = x.restriction(&who);
                let have = now.map(|x| x.limits.clone()).unwrap_or_default();
                let lift: BTreeSet<_> = have.difference(&want).copied().collect();
                let args = |l: &BTreeSet<_>, t: Option<u64>| {
                    let mut a = vec![(0, p_val(&who)), (1, super::moderation::limits_value(l))];
                    a.extend(t.map(|t| (2, Value::Uint(t))));
                    m(a)
                };
                if !lift.is_empty() {
                    Some((op::RESTRICTION_LIFT, args(&lift, None)))
                } else if want.is_empty()
                    || g.member(&who).is_none()
                    || (want == have && now.is_some_and(|x| x.until == *until))
                {
                    None
                } else {
                    Some((op::RESTRICTION_SET, args(&want, *until)))
                }
            }
            Setting::Timeout { account, until } => {
                let who = Principal::account(un(account)?);
                let now = g.moderation().timeout(&who).map(|t| t.until);
                match until {
                    _ if now == *until => None,
                    // Somebody who left meanwhile is not paused.
                    Some(_) if g.member(&who).is_none() => None,
                    Some(t) => Some((
                        op::RESTRICTION_TIMEOUT,
                        m(vec![(0, p_val(&who)), (1, Value::Uint(*t))]),
                    )),
                    None => Some((op::RESTRICTION_UNTIMEOUT, m(vec![(0, p_val(&who))]))),
                }
            }
            Setting::DisappearingTimer(t) => (p.disappearing_timer != *t).then(|| {
                (
                    op::DISAPPEARING_TIMER_SET,
                    m(vec![(0, Value::Uint(t.unwrap_or(0)))]),
                )
            }),
            Setting::LinkIssue { join_ref, .. } => match links::issued(g, s)? {
                Some(l) if links::find_link(g, join_ref).is_none() => {
                    if p.join_rule == 1 {
                        // Whoever comes by a link is a stranger to most: an admin says yes until they decide otherwise.
                        Some((op::ADMISSION_SET, m(vec![(0, Value::Uint(2))])))
                    } else {
                        Some((op::INVITE_LINK_ISSUE, m(vec![(0, l.value())])))
                    }
                }
                _ => None,
            },
            Setting::LinkRevoke { join_ref } => links::find_link(g, join_ref).map(|l| {
                (
                    op::INVITE_LINK_REVOKE,
                    m(vec![(0, Value::Bytes(l.join_ref.clone()))]),
                )
            }),
        })
    }

    /// Whether `me` (account, hex) could apply `setting` to the state `g`: what the reducer itself would answer, so a
    /// screen never guesses from a role name. A setting already satisfied is not one to offer.
    fn group_setting_allowed(&self, g: &GroupState, me: &str, setting: &Setting) -> bool {
        let Ok(me) = unhex(me).map(Principal::account) else {
            return false;
        };
        let mut cur = g.clone();
        for step in 0..6 {
            let Ok(next) = self.room_next_op(&cur, setting) else {
                return false;
            };
            let Some((operation, args)) = next else {
                return step > 0;
            };
            let kind = setting_auth(&cur, &me, setting);
            let body = intent_body(&cur, &[0u8; 16], operation, kind, args);
            let Ok(after) =
                Intent::decode(&body).and_then(|i| apply(&cur, &i, &me, cur.mls_epoch_ref + 1))
            else {
                return false;
            };
            cur = after;
        }
        false
    }

    /// Change a Room setting (see [`GroupIntent::RoomSetting`]). The whole sequence is simulated against the state
    /// first: anything that would loosen the Room is refused without confirmation, and nothing is started unless every
    /// step would be authorized.
    fn group_room_setting(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        setting: Setting,
        confirmed: bool,
        rep: &mut GroupReply,
    ) -> R<()> {
        // A photo is named by its hash in the group's state; the picture itself is kept here and sent once the change
        // is made (ADR-0437). Only this conversion makes the internal form.
        let mut picture = None;
        let setting = match setting {
            Setting::Photo {
                media_type: Some(media_type),
                data: Some(data),
            } => {
                let bytes = un(&data)?;
                if !crate::flows::photo::valid_photo(&media_type, &bytes) {
                    return err("bad_photo");
                }
                let reference = photo::photo_ref(&bytes);
                picture = Some((
                    reference.clone(),
                    crate::state::ProfilePhoto {
                        seq: 1,
                        media_type: Some(media_type),
                        data: Some(h(&bytes)),
                    },
                ));
                Setting::AvatarRef(Some(reference))
            }
            Setting::Photo {
                media_type: None,
                data: None,
            } => Setting::AvatarRef(None),
            Setting::Photo { .. } | Setting::AvatarRef(_) => return err("bad_photo"),
            other => other,
        };
        // This device offers the same timers as a 1:1 chat (ADR-0318 rule 1); the wire takes any value another client sets.
        if let Setting::DisappearingTimer(Some(t)) = setting
            && !crate::flows::DISAPPEAR_TIMERS_S.contains(&t)
        {
            return err("bad_timer");
        }
        let g = self.group_state(conv)?;
        let me = Principal::account(ctx.my_account.clone());
        if g.member(&me).is_none() {
            return err("not_a_member");
        }
        if let Setting::Admin { account, .. }
        | Setting::AdminRights { account, .. }
        | Setting::RemoveOwner { account } = &setting
            && !g.membership.iter().any(|x| h(&x.principal.id) == *account)
        {
            return err("not_a_member");
        }
        if let Setting::AdminRights { rights, title, .. } = &setting {
            // No right at all is not an admin; the two role names of every group are not titles.
            if rights.is_empty() {
                return err("no_rights_chosen");
            }
            if title.len() > MAX_TITLE || title == "Admin" || title == "Member" {
                return err("bad_title");
            }
        }
        if let Setting::Successor { account } = &setting
            && (*account == h(&ctx.my_account)
                || !g.membership.iter().any(|x| {
                    x.principal.kind == super::PRINCIPAL_ACCOUNT && h(&x.principal.id) == *account
                }))
        {
            return err("not_a_member");
        }
        if let Setting::Ban { account, until, .. }
        | Setting::Timeout { account, until }
        | Setting::Limits { account, until, .. } = &setting
        {
            if un(account)?.len() != 32 {
                return err("bad_account");
            }
            end_ok(*until, ctx.now_ms)?;
        }
        if let Setting::SlowMode(Some(s)) = setting
            && !(1..=super::moderation::MAX_SLOW_MODE_S).contains(&s)
        {
            return err("bad_timer");
        }
        let sets = match &setting {
            Setting::Timeout {
                account,
                until: Some(_),
            } => Some(account),
            Setting::Limits {
                account, limits, ..
            } if !limits.is_empty() => Some(account),
            _ => None,
        };
        if let Some(account) = sets
            && g.member(&Principal::account(un(account)?)).is_none()
        {
            return err("not_a_member");
        }
        // Only a larger group may name a queue (ADR-0332 rule 4).
        let naming = match &setting {
            Setting::Delivery {
                url: Some(_), cap, ..
            } => {
                if !ctx.large_rooms {
                    return err("large_rooms_off");
                }
                let gid = self.group_mls_id(conv)?;
                if mls(ctx.engine.group_profile(&gid))?
                    != super::migration::HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE
                {
                    return err("group_profile_small");
                }
                let cap = cap.as_deref().ok_or(GroupError("delivery_invalid"))?;
                if un(cap)?.len() != 32 {
                    return err("delivery_invalid");
                }
                Some(cap.to_string())
            }
            _ => None,
        };
        let mut cur = g.clone();
        for _ in 0..6 {
            let Some((operation, args)) = self.room_next_op(&cur, &setting)? else {
                break;
            };
            let kind = setting_auth(&cur, &me, &setting);
            let body = intent_body(&cur, &[0u8; 16], operation, kind, args);
            cur = apply(&cur, &Intent::decode(&body)?, &me, cur.mls_epoch_ref + 1)?;
        }
        if self.room_next_op(&cur, &setting)?.is_some() {
            return err("setting_not_reachable");
        }
        let loosens = room::diff(&g, &cur).iter().any(|c| c.loosened);
        if loosens && !confirmed {
            return Err(room::needs_confirmation());
        }
        // D39: Core collects no governance quorum yet, so a loosening under a quorum is refused, never made alone.
        if loosens && g.governance.approval_threshold > 1 {
            return err("quorum_not_supported");
        }
        if let Some(cap) = naming
            && self.room_next_op(&g, &setting)?.is_some()
        {
            // A queue of its own: a pair, a cursor and keys of an earlier one mean nothing to it.
            self.group_carriage.queues.insert(
                h(conv),
                super::queue::RoomQueue {
                    cap: Some(cap),
                    announce: true,
                    ..Default::default()
                },
            );
        }
        if let Some((reference, photo)) = picture {
            self.group_photo_hold(conv, reference, photo);
        }
        let queue = self.group_room_queue.entry(h(conv)).or_default();
        // The newest photo wins: an earlier one not yet committed is not sent after it.
        if matches!(setting, Setting::AvatarRef(_)) {
            queue.retain(|s| !matches!(s, Setting::AvatarRef(_)));
        }
        queue.push(setting);
        self.group_room_advance(ctx, conv, rep)
    }

    /// Prepare the next Commit of the queued Room settings of `conv`, if the journal is free. A setting the Room
    /// already satisfies leaves the queue.
    fn group_room_advance(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let key = h(conv);
        let Some(queue) = self.group_room_queue.get(&key).cloned() else {
            return Ok(());
        };
        if self
            .group_journal
            .values()
            .any(|e| e.conversation_id == key && !e.state.is_terminal())
        {
            return Ok(());
        }
        let g = self.group_state(conv)?;
        let mut keep = vec![];
        let mut next = None;
        for s in queue {
            match self.room_next_op(&g, &s)? {
                Some((operation, args)) if next.is_none() => {
                    let me = Principal::account(ctx.my_account.clone());
                    next = Some((operation, args, setting_auth(&g, &me, &s)));
                    keep.push(s);
                }
                Some(_) => keep.push(s),
                None => {}
            }
        }
        if keep.is_empty() {
            self.group_room_queue.remove(&key);
        } else {
            self.group_room_queue.insert(key, keep);
        }
        let Some((operation, args, kind)) = next else {
            return Ok(());
        };
        let body = intent_body(&g, &rand16(ctx.rng), operation, kind, args);
        let me = ctx.my_account.clone();
        let plan = self.group_change_plan(&g, &Intent::decode(&body)?)?;
        let id = self.group_prepare_intent(ctx, &body, &plan, &me, None)?;
        let my_dev = ctx.engine.device_id().to_vec();
        rep.out.extend(self.group_commit_wires(
            conv,
            &my_dev,
            &id,
            &my_dev,
            vec![],
            ctx.now_ms / 1000,
        )?);
        rep.events
            .push(GroupEvent::CommitPrepared { intent_id: id });
        Ok(())
    }

    /// What the Commit of a setting does to the group's leaves: nothing, but a ban takes a member out (ADR-0371).
    pub(super) fn group_change_plan(&self, g: &GroupState, intent: &Intent) -> R<CommitPlan> {
        if intent.operation == op::MEMBER_BAN {
            let who = super::moderation::target(&intent.args)?;
            if g.member(&who).is_some() {
                let devs = self.group_devices_of(&g.conversation_id, &who.id);
                if devs.is_empty() {
                    return err("unknown_member_devices");
                }
                return Ok(CommitPlan::Remove(devs));
            }
        }
        Ok(CommitPlan::Update)
    }

    fn group_forget_removed_device(
        &mut self,
        ctx: &GroupCtx<'_>,
        conv: &[u8],
        device: &[u8],
        rep: &mut GroupReply,
    ) {
        let room = h(conv);
        let device_id = h(device);
        let roster = self.group_devices.get_mut(&room);
        if let Some(gone) = roster.and_then(|r| r.remove(&device_id)) {
            self.group_links_lose_device(ctx, conv, &gone.account);
        }
        // Keep the removed device's route long enough to deliver the removal Commit. No application frame targets
        // a device outside the current roster.
        self.group_carriage.outbox.retain(|item| {
            !matches!((&item.to, &*item.wire),
                (super::carriage::OutTarget::Device { device, .. }, GroupWire::App { conversation_id, .. })
                    if device == &device_id && conversation_id == &room)
        });
        rep.events.push(GroupEvent::DeviceRemoved {
            conversation_id: conv.to_vec(),
        });
    }

    /// Events and directory upkeep after a state change the canonical head went through.
    fn group_after_change(
        &mut self,
        conv: &[u8],
        before: &GroupState,
        after: &GroupState,
        by: &[u8],
        now_ms: u64,
        rep: &mut GroupReply,
    ) {
        // Every change of a Room setting is announced to every member and kept as a Room notice: never silent.
        #[cfg_attr(not(feature = "services"), allow(unused_mut))]
        let mut changes = room::diff(before, after);
        // A bot coming or going changes who reads the group, so it is said in the chat too (ADR-0448). One more reader is a loosening.
        #[cfg(feature = "services")]
        {
            let bots = |g: &GroupState| -> BTreeSet<Vec<u8>> {
                (g.membership.iter())
                    .filter(|x| x.principal.kind == super::PRINCIPAL_SERVICE)
                    .map(|x| x.principal.id.clone())
                    .collect()
            };
            let (had, has) = (bots(before), bots(after));
            changes.extend(has.difference(&had).map(|id| Change {
                field: "bot_added".into(),
                from: String::new(),
                to: h(id),
                loosened: true,
            }));
            changes.extend(had.difference(&has).map(|id| Change {
                field: "bot_removed".into(),
                from: h(id),
                to: String::new(),
                loosened: false,
            }));
        }
        if !changes.is_empty() {
            let log = self.group_notices.entry(h(conv)).or_default();
            log.push(Notice {
                at_ms: now_ms,
                by_account: h(by),
                changes: changes.clone(),
            });
            let over = log.len().saturating_sub(MAX_NOTICES);
            log.drain(..over);
            rep.events.push(GroupEvent::PolicyChanged {
                conversation_id: conv.to_vec(),
                by_account: by.to_vec(),
                changes,
            });
        }
        let acc = |g: &GroupState| -> BTreeSet<Principal> {
            g.membership.iter().map(|x| x.principal.clone()).collect()
        };
        let (b, a) = (acc(before), acc(after));
        // Before the member log takes this change: a person who comes back is owed nothing.
        self.group_history_after_change(conv, before, after, now_ms);
        self.group_member_invites_after(conv, after);
        self.group_own_changed(conv, !a.is_subset(&b));
        self.group_links_after(conv, after);
        let person = |field: &str, p: &Principal| {
            let (from, to) = match field {
                "member_added" => (String::new(), h(&p.id)),
                _ => (h(&p.id), String::new()),
            };
            Change {
                field: field.into(),
                from,
                to,
                loosened: false,
            }
        };
        // People only: a service or bridge is not one.
        let people = |p: &&Principal| p.kind == super::PRINCIPAL_ACCOUNT;
        let moved: Vec<Change> = (a.difference(&b).filter(people))
            .map(|p| person("member_added", p))
            .chain((b.difference(&a).filter(people)).map(|p| person("member_removed", p)))
            .collect();
        if !moved.is_empty() {
            let log = self.group_member_log.entry(h(conv)).or_default();
            log.push(Notice {
                at_ms: now_ms,
                by_account: h(by),
                changes: moved,
            });
            let over = log.len().saturating_sub(MAX_NOTICES);
            log.drain(..over);
        }
        for p in a.difference(&b) {
            // a service or bridge is recorded where its admit is proven, and is not a person
            if p.kind == super::PRINCIPAL_ACCOUNT {
                rep.events.push(GroupEvent::MemberAdded {
                    conversation_id: conv.to_vec(),
                    account: p.id.clone(),
                });
            }
        }
        for p in b.difference(&a) {
            if p.kind != super::PRINCIPAL_ACCOUNT {
                self.group_scope_forget(conv, p, rep);
                continue;
            }
            let x = &p.id;
            if let Some(d) = self.group_devices.get_mut(&h(conv)) {
                d.retain(|_, r| r.account != h(x));
            }
            rep.events.push(GroupEvent::MemberRemoved {
                conversation_id: conv.to_vec(),
                account: x.clone(),
            });
        }
    }

    /// Delete every Room message whose time has come, on this device (EVENT_MODEL "Expiry", groups). The record stays as a
    /// tombstone with no text, reply, mentions, reactions or poll, and the attachment reference (which holds the content
    /// key) is dropped (section 6). Runs at the start of every group step and with Core's own sweep.
    /// "Delete for me" in a Room (`ids`), or clearing its whole log (`None`): local only, as an expiry. Nothing is sent.
    pub(crate) fn group_delete_local(
        &mut self,
        room: &str,
        ids: Option<&[crate::api::MessageId]>,
    ) -> Result<(), crate::api::RejectReason> {
        let Some(log) = self.group_msgs.get_mut(room) else {
            return ids.map_or(Ok(()), |_| Err(crate::api::RejectReason::NotFound));
        };
        if ids.is_some_and(|ids| {
            !ids.iter()
                .all(|id| log.iter().any(|m| m.id == *id && !m.deleted))
        }) {
            return Err(crate::api::RejectReason::NotFound);
        }
        for m in log.iter_mut() {
            if !m.deleted && ids.is_none_or(|ids| ids.contains(&m.id)) {
                tombstone_room_msg(m);
                if let Some(a) = self.group_attachments.get_mut(room) {
                    a.remove(&m.id);
                }
            }
        }
        Ok(())
    }

    pub fn group_expire(&mut self, now_s: u64) {
        for p in self.group_past.values_mut() {
            p.expire_sent(now_s);
        }
        for (room, log) in self.group_msgs.iter_mut() {
            for m in log.iter_mut() {
                if m.expires_at_s != 0 && m.expires_at_s <= now_s && !m.deleted {
                    tombstone_room_msg(m);
                    if let Some(a) = self.group_attachments.get_mut(room) {
                        a.remove(&m.id);
                    }
                }
            }
        }
    }

    /// The shown (not deleted) message `id` of a Room.
    fn group_shown(&self, conv: &[u8], id: &str) -> Option<&GroupMsg> {
        self.group_msgs
            .get(&h(conv))?
            .iter()
            .find(|m| m.id == id && !m.deleted)
    }

    /// The capability a message needed when it was posted (ADR-0121 rule 7): `room.reply` for a reply, `room.post` otherwise.
    fn group_post_cap(&self, conv: &[u8], id: &str) -> &'static str {
        match self.group_shown(conv, id) {
            Some(m) if m.reply_to.is_some() || m.thread_root.is_some() => CAP_REPLY,
            _ => CAP_POST,
        }
    }

    /// Put a new message in its reply thread (`message.create` key 5, ADR-0426): the one asked for, else the one of the
    /// message it answers. A thread is one level deep, so a thread asked for inside a thread is that same thread.
    /// Returns the thread's first message. Call it before the topic is placed (canonical key order).
    fn group_place_in_thread(
        &self,
        conv: &[u8],
        body: &mut V,
        thread: Option<&str>,
        reply_to: Option<&str>,
    ) -> R<Option<String>> {
        let root = match (thread, reply_to) {
            (Some(t), _) => {
                let Some(m) = self.group_shown(conv, t) else {
                    return err("not_found");
                };
                Some(m.thread_root.clone().unwrap_or_else(|| m.id.clone()))
            }
            (None, Some(r)) => self
                .group_shown(conv, r)
                .and_then(|m| m.thread_root.clone()),
            (None, None) => None,
        };
        if let (Some(root), V::M(entries)) = (&root, body) {
            entries.push((5, V::B(id16(root)?.to_vec())));
        }
        Ok(root)
    }

    /// Services and bridges in the Room (ADR-0303, ADR-0309): engineering builds only.
    #[cfg(feature = "services")]
    fn group_scope_intent(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        intent: GroupIntent,
        rep: &mut GroupReply,
    ) -> R<()> {
        // Bridges stay in engineering builds (ADR-0345): a release starts nothing for one, though it can remove it.
        #[cfg(not(feature = "scope-engines"))]
        if matches!(
            intent,
            GroupIntent::PublishScopeHead { object: 2, .. }
                | GroupIntent::AnnounceScopeRecord { object: 2, .. }
                | GroupIntent::AdmitScopeMember { object: 2, .. }
        ) {
            return err("not_in_this_build");
        }
        match intent {
            GroupIntent::PublishScopeHead {
                conversation_id,
                object,
                signed,
            } => self.group_publish_head(ctx, &conversation_id, object, &signed, rep),
            GroupIntent::AnnounceScopeRecord {
                conversation_id,
                object,
                record,
                head,
            } => self.group_announce_record(
                ctx,
                &conversation_id,
                object,
                &record,
                head.as_deref(),
                rep,
            ),
            GroupIntent::AddBot {
                conversation_id,
                link,
                blob,
            } => self.group_add_bot(ctx, &conversation_id, &link, &blob, rep),
            GroupIntent::WithdrawBotKey {
                conversation_id,
                id,
            } => self.group_withdraw_bot_key(ctx, &conversation_id, &id, rep),
            GroupIntent::ApproveBot {
                conversation_id,
                id,
            } => self.group_approve_bot(ctx, &conversation_id, &id, rep),
            GroupIntent::AdmitScopeMember {
                conversation_id,
                object,
                id,
                key_packages,
                routes,
            } => self
                .group_admit_scope(
                    ctx,
                    &conversation_id,
                    object,
                    &id,
                    &key_packages,
                    &routes,
                    rep,
                )
                .map(|_| ()),
            GroupIntent::RemoveScopeMember {
                conversation_id,
                object,
                id,
            } => self.group_remove_scope(ctx, &conversation_id, object, &id, rep),
            _ => err("bad_event"),
        }
    }

    #[cfg(not(feature = "services"))]
    fn group_scope_intent(
        &mut self,
        _ctx: &mut GroupCtx<'_>,
        _intent: GroupIntent,
        _rep: &mut GroupReply,
    ) -> R<()> {
        err("not_in_this_build")
    }

    fn group_send_text(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        text: &str,
        reply_to: Option<&str>,
        topic: Option<&str>,
        rep: &mut GroupReply,
    ) -> R<()> {
        if text.is_empty() || text.len() > MAX_TEXT_BYTES {
            return err("bad_text");
        }
        let reply = match reply_to {
            None => None,
            Some(r) => {
                if self.group_shown(conv, r).is_none() {
                    return err("not_found");
                }
                Some(id16(r)?)
            }
        };
        let mut body = events::message_create_body_reply(Some(text), vec![], reply);
        let thread = self.group_place_in_thread(conv, &mut body, None, reply_to)?;
        self.group_place_in_topic(conv, &mut body, topic, reply_to);
        let needs = if reply.is_some() || thread.is_some() {
            CAP_REPLY
        } else {
            CAP_POST
        };
        let g = self.group_post_check(conv, &ctx.my_account, &[needs])?;
        let list = crate::lists::annotate(None, text, &[]);
        self.group_emit_with_extensions(ctx, conv, events::K_CREATE, body, list, &g, None, rep)
    }

    /// A text with mentions: every mentioned account must be a current member of the Room and the ranges must be valid;
    /// otherwise nothing is sent (ADR-0199).
    #[allow(clippy::too_many_arguments)]
    fn group_send_mentions(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        text: &str,
        reply_to: Option<&str>,
        mentions: &[GroupMention],
        topic: Option<&str>,
        rep: &mut GroupReply,
    ) -> R<()> {
        if text.is_empty() || text.len() > MAX_TEXT_BYTES {
            return err("bad_text");
        }
        let spans = self.group_mention_spans(conv, text, mentions)?;
        let reply = match reply_to {
            None => None,
            Some(r) => {
                if self.group_shown(conv, r).is_none() {
                    return err("not_found");
                }
                Some(id16(r)?)
            }
        };
        let mut body = events::message_create_body_mentions(Some(text), vec![], reply, &spans);
        let thread = self.group_place_in_thread(conv, &mut body, None, reply_to)?;
        self.group_place_in_topic(conv, &mut body, topic, reply_to);
        let needs = if reply.is_some() || thread.is_some() {
            CAP_REPLY
        } else {
            CAP_POST
        };
        let g = self.group_post_check(conv, &ctx.my_account, &[needs])?;
        let ranges: Vec<(usize, usize)> = spans.iter().map(|s| (s.start, s.end)).collect();
        let list = crate::lists::annotate(None, text, &ranges);
        self.group_emit_with_extensions(ctx, conv, events::K_CREATE, body, list, &g, None, rep)
    }

    fn group_create_poll(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        spec: &events::PollSpec,
        rep: &mut GroupReply,
    ) -> R<()> {
        let body = events::poll_create_body(spec);
        if events::parse_poll_create(&body).as_ref() != Some(spec) {
            return err("bad_poll");
        }
        let open = self.group_msgs.get(&h(conv)).map_or(0, |l| {
            l.iter()
                .filter(|m| !m.deleted && m.poll.as_ref().is_some_and(|p| p.closed.is_none()))
                .count()
        });
        if open >= MAX_POLLS {
            return err("too_many_polls");
        }
        self.group_emit(ctx, conv, events::K_POLL_CREATE, body, Some(CAP_POST), rep)
    }

    fn group_vote_poll(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        poll_id: &str,
        selected: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let poll = self
            .group_shown(conv, poll_id)
            .and_then(|m| m.poll.as_ref())
            .ok_or(GroupError("not_found"))?;
        if poll.closed.is_some() {
            return err("poll_closed");
        }
        if !poll.accepts(selected) {
            return err("bad_vote");
        }
        let body = events::poll_vote_body(id16(poll_id)?, selected);
        self.group_emit(ctx, conv, events::K_POLL_VOTE, body, Some(CAP_REACT), rep)
    }

    fn group_close_poll(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        poll_id: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let m = self
            .group_shown(conv, poll_id)
            .filter(|m| m.poll.is_some())
            .ok_or(GroupError("not_found"))?;
        let mine = m.sender_account == h(&ctx.my_account);
        let moderator = self
            .group_state(conv)?
            .capabilities_of(&Principal::account(ctx.my_account.clone()))
            .contains(CAP_MODERATE);
        if !mine && !moderator {
            return err("not_author");
        }
        let body = events::poll_close_body(id16(poll_id)?);
        self.group_emit(ctx, conv, events::K_POLL_CLOSE, body, None, rep)
    }

    /// The accounts (hex) of the Room's current members.
    fn group_member_accounts(&self, conv: &[u8]) -> R<BTreeSet<String>> {
        Ok(self
            .group_state(conv)?
            .membership
            .iter()
            .map(|m| h(&m.principal.id))
            .collect())
    }

    fn group_set_reaction(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        message_id: &str,
        key: &str,
        present: bool,
        rep: &mut GroupReply,
    ) -> R<()> {
        if !crate::flows::social::valid_reaction_key(key) {
            return err("bad_reaction");
        }
        let Some(shown) = self.group_shown(conv, message_id) else {
            return err("not_found");
        };
        if present {
            // ADR-0229 section 5: our own client refuses a seventeenth present reaction on a message.
            let me = h(&ctx.my_account);
            let mine = |r: &&GroupReactionRec| r.account == me && r.present;
            if !shown.reactions.iter().filter(mine).any(|r| r.key == key)
                && shown.reactions.iter().filter(mine).count()
                    >= crate::flows::social::MAX_REACTIONS_SHOWN
            {
                return err("too_many_reactions");
            }
        }
        let body = V::M(vec![
            (0, V::B(id16(message_id)?.to_vec())),
            (1, V::T(key.to_string())),
            (2, V::Bool(present)),
        ]);
        self.group_emit(ctx, conv, events::K_REACTION, body, Some(CAP_REACT), rep)
    }

    /// Our own shown message `id`.
    fn group_own(&self, ctx: &GroupCtx<'_>, conv: &[u8], id: &str) -> R<[u8; 16]> {
        match self.group_shown(conv, id) {
            Some(m) if m.sender_account == h(&ctx.my_account) => id16(id),
            Some(_) => err("not_author"),
            None => err("not_found"),
        }
    }

    fn group_edit(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        message_id: &str,
        text: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        if text.trim().is_empty() || text.len() > MAX_TEXT_BYTES {
            return err("bad_text");
        }
        let target = self.group_own(ctx, conv, message_id)?;
        // What the agent wrote is not rewritten into the person's own words (ADR-0421 section 2).
        if self
            .group_shown(conv, message_id)
            .is_some_and(|m| m.agent != 0)
        {
            return err("not_authorized");
        }
        let body = V::M(vec![
            (0, V::B(target.to_vec())),
            (1, events::formatted_text(text)),
        ]);
        let needs = self.group_post_cap(conv, message_id);
        if self.group_has_files(conv, message_id) {
            self.group_post_check(conv, &ctx.my_account, &[CAP_UPLOAD])?;
        }
        let g = self.group_post_check(conv, &ctx.my_account, &[needs])?;
        let list = crate::lists::annotate(None, text, &[]);
        self.group_emit_with_extensions(ctx, conv, events::K_EDIT, body, list, &g, None, rep)
    }

    fn group_delete(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        message_id: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let target = self.group_own(ctx, conv, message_id)?;
        let body = V::M(vec![(0, V::B(target.to_vec()))]);
        // deleting one's own content needs authorship only (ADR-0121 rule 7)
        self.group_emit(ctx, conv, events::K_DELETE, body, None, rep)
    }

    /// `moderation.redact`: remove another member's message for everyone.
    fn group_redact(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        message_id: &str,
        rep: &mut GroupReply,
    ) -> R<()> {
        let Some(m) = self.group_shown(conv, message_id) else {
            return err("not_found");
        };
        if m.sender_account == h(&ctx.my_account) {
            return err("own_message");
        }
        let body = V::M(vec![(0, V::B(id16(message_id)?.to_vec()))]);
        let caps = self
            .group_state(conv)?
            .capabilities_of(&Principal::account(ctx.my_account.clone()));
        // Without the right over the whole group, the message's own topic may give it (ADR-0434).
        let need = self
            .group_sent_topic(conv, message_id)
            .filter(|t| !caps.contains(CAP_MODERATE) && topics::moderates(&caps, t))
            .and_then(|t| Some(super::topic_moderation::mark(&unhex(&t).ok()?)));
        let need = need.as_deref().unwrap_or(CAP_MODERATE);
        self.group_emit(ctx, conv, K_REDACT, body, Some(need), rep)
    }

    fn group_redact_recent(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        account: &[u8],
        since_ms: u64,
        rep: &mut GroupReply,
    ) -> R<()> {
        let me = Principal::account(ctx.my_account.clone());
        if !self
            .group_state(conv)?
            .capabilities_of(&me)
            .contains(CAP_MODERATE)
        {
            return err("not_authorized");
        }
        if *account == ctx.my_account[..] {
            return err("own_message");
        }
        let who = h(account);
        let ids: Vec<String> = (self.group_msgs.get(&h(conv)).into_iter().flatten())
            .filter(|m| m.sender_account == who && !m.deleted && m.at_ms >= since_ms)
            .map(|m| m.id.clone())
            .collect();
        for id in ids {
            self.group_redact(ctx, conv, &id, rep)?;
        }
        Ok(())
    }

    /// An admin's answer to an accepted invitation that waits for one.
    fn group_join_decide(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        invite_id: &str,
        let_in: bool,
        rep: &mut GroupReply,
    ) -> R<()> {
        let inv = self
            .group_invites
            .get(invite_id)
            .filter(|i| {
                i.dir == InviteDir::Outgoing
                    && i.state == InviteState::Accepted
                    && i.intent_id.is_none()
                    && i.rejoin.is_none()
            })
            .ok_or(GroupError("unknown_invite"))?;
        let conv = un(&inv.conversation_id)?;
        let me = Principal::account(ctx.my_account.clone());
        if !self
            .group_state(&conv)?
            .capabilities_of(&me)
            .contains(CAP_ADMIT)
        {
            return err("not_authorized");
        }
        let inv = self.group_invites.get_mut(invite_id).expect("found above");
        if !let_in {
            inv.state = InviteState::Declined;
            if inv.via_link.is_some() {
                // A no is kept from now on, whatever day the request says it is from.
                inv.given_at = Some(ctx.now_ms / 1000);
            }
            return Ok(());
        }
        inv.approved = true;
        let of_member = inv.invited_by.is_some();
        match self.group_admit(ctx, invite_id, rep) {
            // Another change is on its way: they are added when it is through.
            Err(GroupError("journal_busy")) => Ok(()),
            // A member's invitation that can no longer be completed goes from the list; that member asks again.
            Err(x) if of_member => {
                self.group_member_invite_failed(invite_id, x.0);
                rep.events.push(GroupEvent::AdmitBlocked {
                    invite_id: invite_id.to_string(),
                    reason: x.0,
                });
                Ok(())
            }
            other => other,
        }
    }

    /// Slow mode, as the sender's own app keeps it (ADR-0371): when `account` may send again, counted from their last
    /// message that this device has seen, a deleted one included. Whoever may delete others' messages does not wait. A
    /// message from after `now_ms` was written before a clock was set back, and holds nobody up.
    fn group_next_message(&self, g: &GroupState, account: &[u8], now_ms: u64) -> Option<u64> {
        let wait = g.moderation().slow_mode?;
        let me = Principal::account(account.to_vec());
        if g.capabilities_of(&me).contains(CAP_MODERATE) {
            return None;
        }
        let me = h(account);
        (self.group_msgs.get(&h(&g.conversation_id))?.iter())
            .filter(|m| m.sender_account == me && m.at_ms <= now_ms)
            .map(|m| m.at_ms)
            .max()
            .map(|t| t.saturating_add(wait.saturating_mul(1000)))
    }

    fn group_post_check(&self, conv: &[u8], account: &[u8], needs: &[&str]) -> R<GroupState> {
        let g = self.group_state(conv)?;
        if self.group_leaving.contains(&h(conv)) {
            return err("leaving");
        }
        if self.group_has_revoked_leaf(conv) {
            return err("revoked_leaf_pending");
        }
        if !self.group_scope_send_ok(conv) {
            return err("service_endpoint_revoked");
        }
        if !self.group_may_send(conv) {
            return err("commit_in_flight");
        }
        let me = Principal::account(account.to_vec());
        let caps = g.capabilities_of(&me);
        if g.member(&me).is_none() || needs.iter().any(|c| !caps.contains(*c)) {
            return err("not_authorized");
        }
        Ok(g)
    }

    pub(crate) fn group_upload_check(&self, conv: &[u8], account: &[u8]) -> R<GroupState> {
        self.group_post_check(conv, account, &[CAP_POST, CAP_UPLOAD])
    }

    pub(crate) fn group_has_timer(&self, conv: &[u8]) -> bool {
        self.group_state(conv)
            .is_ok_and(|g| g.policy.disappearing_timer.is_some_and(|t| t > 0))
    }

    /// Whether this member can still open a view-once message of this Room (ADR-0404).
    pub(crate) fn group_view_once_openable(&self, room: &str, id: &str) -> bool {
        self.group_msgs.get(room).is_some_and(|log| {
            log.iter()
                .any(|m| m.id == id && !m.deleted && !m.outgoing && m.view_once.is_some())
        }) && self
            .group_attachments
            .get(room)
            .is_some_and(|a| a.contains_key(id))
    }

    /// Drop the file record, which holds the content key, of a received view-once message in any Room.
    pub(crate) fn group_forget_view_once(&mut self, id: &str) {
        for (room, log) in &self.group_msgs {
            if log
                .iter()
                .any(|m| m.id == id && !m.outgoing && m.view_once.is_some())
                && let Some(a) = self.group_attachments.get_mut(room)
            {
                a.remove(id);
            }
        }
    }

    pub(crate) fn group_has_message(&self, conv: &[u8], id: &str) -> bool {
        self.group_shown(conv, id).is_some()
    }

    fn group_has_files(&self, conv: &[u8], id: &str) -> bool {
        self.group_attachments
            .get(&h(conv))
            .and_then(|a| a.get(id))
            .is_some_and(|a| a.attachment.is_some())
    }

    /// The mentions of `asked` that still name a member, for a message written earlier (ADR-0418).
    pub(crate) fn group_still_named(
        &self,
        conv: &[u8],
        asked: &[crate::api::MentionInput],
    ) -> Vec<GroupMention> {
        let Ok(members) = self.group_member_accounts(conv) else {
            return vec![];
        };
        asked
            .iter()
            .filter(|m| members.contains(&m.account_id))
            .map(|m| GroupMention {
                start: m.start as usize,
                end: m.end as usize,
                account: m.account_id.clone(),
            })
            .collect()
    }

    /// The mention set of `text`: every account must be a current member and the ranges must be valid (ADR-0199).
    fn group_mention_spans(
        &self,
        conv: &[u8],
        text: &str,
        mentions: &[GroupMention],
    ) -> R<Vec<events::MentionSpan>> {
        let members = self.group_member_accounts(conv)?;
        let mut spans = vec![];
        for m in mentions {
            let account: [u8; 32] = unhex(&m.account)
                .ok()
                .and_then(|b| b.try_into().ok())
                .filter(|_| members.contains(&m.account))
                .ok_or(GroupError("bad_mention"))?;
            spans.push(events::MentionSpan {
                start: m.start,
                end: m.end,
                account,
            });
        }
        if !events::mention_spans_valid(text, &spans) {
            return err("bad_mention");
        }
        Ok(spans)
    }

    /// Send one message from Core's own group engine (files already uploaded, forward, link preview) and queue its
    /// fan-out. Returns the message id.
    pub(crate) fn group_send_message(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        msg: RoomMessage<'_>,
    ) -> R<String> {
        if msg.text.len() > MAX_TEXT_BYTES || (msg.text.is_empty() && msg.files.is_empty()) {
            return err("bad_text");
        }
        let reply = match msg.reply_to {
            None => None,
            Some(r) => {
                if self.group_shown(conv, r).is_none() {
                    return err("not_found");
                }
                Some(id16(r)?)
            }
        };
        let spans = self.group_mention_spans(conv, msg.text, msg.mentions)?;
        let mut needs = vec![if reply.is_some() || msg.thread.is_some() {
            CAP_REPLY
        } else {
            CAP_POST
        }];
        if !msg.files.is_empty() {
            needs.push(CAP_UPLOAD);
        }
        let group = self.group_post_check(conv, &ctx.my_account, &needs)?;
        let mut references = vec![];
        for a in &msg.files {
            references.push(
                crate::flows::rec_ref(a)
                    .ok_or(GroupError("bad_event"))?
                    .to_v(),
            );
        }
        let extension = match msg.presentation {
            None => msg.extension,
            Some(p) => {
                let group_id = self.group_mls_id(conv)?;
                let leaves = mls(ctx.engine.members(&group_id))?;
                self.group_expressive_recipients(&group, &leaves, ctx.engine.device_id())
                    .then(|| p.extension(0))
            }
        };
        if let Some(topic) = msg.topic {
            self.group_topic_known(conv, topic)?;
        }
        let mut body = events::message_create_body_mentions(
            (!msg.text.is_empty()).then_some(msg.text),
            references,
            reply,
            &spans,
        );
        let thread = self.group_place_in_thread(conv, &mut body, msg.thread, msg.reply_to)?;
        // A thread stays in the topic of its first message.
        let topic = match thread.as_deref().and_then(|t| self.group_shown(conv, t)) {
            Some(root) => root.topic.clone(),
            None => msg.topic.map(str::to_owned),
        };
        self.group_place_in_topic(conv, &mut body, topic.as_deref(), msg.reply_to);
        let ranges: Vec<(usize, usize)> = spans.iter().map(|s| (s.start, s.end)).collect();
        let extension = crate::lists::annotate(extension, msg.text, &ranges);
        let mut reply = GroupReply::default();
        self.group_emit_with_extensions(
            ctx,
            conv,
            events::K_CREATE,
            body,
            extension,
            &group,
            None,
            &mut reply,
        )?;
        let Some(GroupEvent::MessageSent { id, .. }) = reply.events.first() else {
            return err("bad_event");
        };
        self.carry_outbox_add(&reply, ctx.now_ms / 1000)?;
        let mut files = msg.files.into_iter();
        if let Some(first) = files.next() {
            // This device keeps what only the uploader has: the owner capability and where it is stored.
            let record = self
                .group_attachments
                .get_mut(&h(conv))
                .and_then(|attachments| attachments.get_mut(id))
                .ok_or(GroupError("bad_event"))?;
            record.attachment = Some(first);
            record.more = files.collect();
            record.plain = msg.presentation.is_none();
        }
        Ok(id.clone())
    }

    /// Send a typed ConversationEvent as MLS application plaintext and apply it locally.
    fn group_emit(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        kind: u64,
        body: V,
        needs: Option<&str>,
        rep: &mut GroupReply,
    ) -> R<()> {
        let g = self.group_post_check(conv, &ctx.my_account, needs.as_slice())?;
        self.group_emit_with_extensions(ctx, conv, kind, body, None, &g, None, rep)
    }

    #[allow(clippy::too_many_arguments)]
    fn group_emit_with_extensions(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        kind: u64,
        body: V,
        extension: Option<V>,
        g: &GroupState,
        agent: Option<&crate::flows::agent::Author>,
        rep: &mut GroupReply,
    ) -> R<()> {
        let me = Principal::account(ctx.my_account.clone());
        let caps = g.capabilities_of(&me);
        let gid = self.group_mls_id(conv)?;
        let event_id: [u8; 16] = rand16(ctx.rng)
            .try_into()
            .map_err(|_| GroupError("bad_event"))?;
        let my_dev = ctx.engine.device_id().to_vec();
        let prev = self.group_hlc.get(&h(conv)).copied().unwrap_or((0, 0));
        let clock = events::Hlc::next(
            events::Hlc {
                physical_ms: prev.0,
                logical: prev.1,
            },
            ctx.now_ms,
        );
        // Every message says it while the person asks not to be named in forwards (ADR-0442).
        let extension = if kind == events::K_CREATE && self.asks_unnamed() {
            crate::present::ask_unnamed(extension)
        } else {
            extension
        };
        let plain = events::Header {
            event_id,
            conversation_id: conv.try_into().map_err(|_| GroupError("unknown_group"))?,
            author_account: ctx
                .my_account
                .as_slice()
                .try_into()
                .map_err(|_| GroupError("bad_event"))?,
            author_device: my_dev
                .as_slice()
                .try_into()
                .map_err(|_| GroupError("bad_event"))?,
            clock,
            kind,
            body,
        }
        .encode_expiring(
            extension,
            carriage_capabilities(kind),
            // Content sent while the Room's timer is on carries `expiry` = send time + timer, fixed now and never extended
            // (EVENT_MODEL "Expiry", groups: the timer in force at the sending epoch).
            g.policy
                .disappearing_timer
                .filter(|_| disappears(kind))
                .map(|t| (ctx.now_ms / 1000).saturating_add(t)),
        );
        let plain = match agent {
            None => plain,
            Some(a) => events::as_agent(&plain, &a.service, &a.endpoint, &a.grant)
                .ok_or(GroupError("bad_event"))?,
        };
        let ev = if agent.is_some() {
            let mut ev = events::parse_agent(&plain)
                .ok_or(GroupError("bad_event"))?
                .event;
            // Carried in this device's place in the group.
            ev.author_device = my_dev
                .as_slice()
                .try_into()
                .map_err(|_| GroupError("bad_event"))?;
            ev
        } else if carriage_capabilities(kind).is_some() {
            carriage_event(&plain).ok_or(GroupError("bad_event"))?
        } else {
            if crate::flows::registry()
                .check("ConversationEvent", &plain, false)
                .is_err()
            {
                return err("bad_event");
            }
            events::parse(&plain).ok_or(GroupError("bad_event"))?
        };
        if g.moderation().no_links(&me) && events::has_link(&ev) {
            return err("links_not_allowed");
        }
        if matches!(kind, events::K_CREATE | events::K_POLL_CREATE)
            && self
                .group_next_message(g, &ctx.my_account, ctx.now_ms)
                .is_some_and(|t| t > ctx.now_ms)
        {
            return err("slow_mode");
        }
        let ct = mls(ctx.engine.encrypt_application(env!(ctx), &gid, &plain))?;
        let epoch = mls(ctx.engine.epoch(&gid))?;
        self.group_crypto_save(&*ctx.engine);
        self.group_hlc
            .insert(h(conv), (clock.physical_ms, clock.logical));
        let author = Author {
            account: h(&ctx.my_account),
            device: h(&my_dev),
            epoch,
            at_ms: ctx.now_ms,
            mine: true,
            caps,
        };
        self.group_past_sent(
            conv,
            Sent {
                epoch,
                id: h(&event_id),
                expires_s: ev.expiry_s,
                plain: h(&plain).into(),
            },
            (kind == events::K_DELETE)
                .then(|| events::mutation_target(&ev).map(|t| h(&t)))
                .flatten(),
        );
        let wire = std::sync::Arc::new(GroupWire::App {
            conversation_id: h(conv),
            ciphertext: h(&ct),
        });
        let queued = rep.out.len();
        let paused = self.group_paused_endpoints(&h(conv));
        for (d, r) in self.group_leaf_targets(&h(conv), ctx.now_ms / 1000) {
            if d != h(&my_dev) && !paused.contains(&d) {
                rep.out.push(Outbound {
                    to: Target::Device {
                        account: un(&r.account)?,
                        device: un(&d)?,
                    },
                    wire: wire.clone(),
                });
            }
        }
        if rep.out.len() > queued {
            // Kept while the frame is queued, so an epoch move before it leaves re-encrypts the same event.
            self.group_carriage.app_resend.insert(
                super::carriage::app_key(&h(&ct)),
                super::carriage::AppResend {
                    conversation_id: h(conv),
                    epoch,
                    plain: h(&plain).into(),
                    was: vec![],
                },
            );
        }
        match self.group_apply_event(conv, &author, &ev) {
            Applied::Created(id) => rep.events.push(GroupEvent::MessageSent {
                conversation_id: conv.to_vec(),
                id,
            }),
            Applied::Changed(id) => rep.events.push(GroupEvent::MessageChanged {
                conversation_id: conv.to_vec(),
                id,
            }),
            Applied::Topics => rep.events.push(GroupEvent::TopicsChanged {
                conversation_id: conv.to_vec(),
            }),
            Applied::Scope => rep.events.push(GroupEvent::ScopeChanged {
                conversation_id: conv.to_vec(),
            }),
            Applied::Nothing | Applied::Refused(_) => {}
        }
        Ok(())
    }

    fn group_set_agent(&mut self, conv: &[u8], id: &str, mark: u8) {
        if let Some(m) = self
            .group_msgs
            .get_mut(&h(conv))
            .and_then(|log| log.iter_mut().find(|m| m.id == id))
        {
            m.agent = mark;
        }
    }

    /// The devices in a group other than by name: a change means someone may not have heard what was said before.
    pub(crate) fn group_devices_digest(&self, conv: &[u8]) -> String {
        let devices: Vec<String> = self.group_dir(conv).into_keys().collect();
        h(&crate::crypto::sha256(&[devices.join(",").as_bytes()]))
    }

    /// Say the agent notice to every other device of the group, inside its encryption (ADR-0421 section 3).
    pub(crate) fn group_agent_notice(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        plain: &[u8],
    ) -> R<()> {
        if self.group_leaving.contains(&h(conv)) {
            return err("leaving");
        }
        if self.group_has_revoked_leaf(conv) {
            return err("revoked_leaf_pending");
        }
        let gid = self.group_mls_id(conv)?;
        let ct = mls(ctx.engine.encrypt_application(env!(ctx), &gid, plain))?;
        let epoch = mls(ctx.engine.epoch(&gid))?;
        self.group_crypto_save(&*ctx.engine);
        let wire = std::sync::Arc::new(GroupWire::App {
            conversation_id: h(conv),
            ciphertext: h(&ct),
        });
        let my_dev = h(ctx.engine.device_id());
        let mut rep = GroupReply::default();
        for (d, r) in self.group_dir(conv) {
            if d != my_dev {
                rep.out.push(Outbound {
                    to: Target::Device {
                        account: un(&r.account)?,
                        device: un(&d)?,
                    },
                    wire: wire.clone(),
                });
            }
        }
        if !rep.out.is_empty() {
            self.group_carriage.app_resend.insert(
                super::carriage::app_key(&h(&ct)),
                super::carriage::AppResend {
                    conversation_id: h(conv),
                    epoch,
                    plain: h(plain).into(),
                    was: vec![],
                },
            );
        }
        self.carry_outbox_add(&rep, ctx.now_ms / 1000)
    }

    /// A text the person's agent sends by itself (ADR-0421 section 2), under the person's own rights in the group.
    pub(crate) fn group_send_agent_message(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        text: &str,
        author: &crate::flows::agent::Author,
    ) -> R<String> {
        if text.is_empty() || text.len() > MAX_TEXT_BYTES {
            return err("bad_text");
        }
        let group = self.group_post_check(conv, &ctx.my_account, &[CAP_POST])?;
        let mut body = events::message_create_body_mentions(Some(text), vec![], None, &[]);
        self.group_place_in_topic(conv, &mut body, None, None);
        let extension = crate::lists::annotate(None, text, &[]);
        let mut reply = GroupReply::default();
        self.group_emit_with_extensions(
            ctx,
            conv,
            events::K_CREATE,
            body,
            extension,
            &group,
            Some(author),
            &mut reply,
        )?;
        let Some(GroupEvent::MessageSent { id, .. }) = reply.events.first() else {
            return err("bad_event");
        };
        let id = id.clone();
        self.group_set_agent(conv, &id, 1);
        self.carry_outbox_add(&reply, ctx.now_ms / 1000)?;
        Ok(id)
    }

    /// Takes the messages still queued for a paused bot out of the outbox (ADR-0463), so that approving it later does not
    /// bring them. The other destinations keep theirs, and the bot keeps its Commits.
    fn group_drop_paused(&mut self) {
        let paused: BTreeMap<String, BTreeSet<String>> = self
            .group_scope_members
            .keys()
            .map(|room| (room.clone(), self.group_paused_endpoints(room)))
            .filter(|(_, endpoints)| !endpoints.is_empty())
            .collect();
        if paused.is_empty() {
            return;
        }
        self.group_carriage.outbox.retain(|item| {
            !matches!((&item.to, &*item.wire),
                (super::carriage::OutTarget::Device { device, .. }, GroupWire::App { conversation_id, .. })
                    if paused.get(conversation_id).is_some_and(|p| p.contains(device)))
        });
    }

    /// ADR-0173 rule 3 applied to an epoch move: an application frame still queued in the outbox was encrypted at the
    /// epoch it was written in, and receivers open only the current epoch, so a frame written offline (or held behind a
    /// missing route) while another member's Commit moved the Room would be refused by everyone as `wrong_epoch`. Each
    /// such frame is encrypted again at the merged epoch, once for all its destinations, as the same event (same
    /// EventID and clock), which receivers deduplicate. A Room this device can no longer encrypt to (it left, or its own
    /// Commit is still pending) is left as it is and tried again after the next step. Also forgets the plaintext of
    /// frames no longer queued. Runs after every group step (`Core::group_step`).
    pub fn group_outbox_rekey(&mut self, ctx: &mut GroupCtx<'_>) {
        self.group_drop_paused();
        self.group_carriage.forget_sent_apps();
        let keys: Vec<String> = self.group_carriage.app_resend.keys().cloned().collect();
        let mut moved = BTreeSet::new();
        for key in keys {
            let Some(r) = self.group_carriage.app_resend.get(&key).cloned() else {
                continue;
            };
            let Ok(conv) = unhex(&r.conversation_id) else {
                continue;
            };
            let Ok(gid) = self.group_mls_id(&conv) else {
                continue;
            };
            let Ok(now) = ctx.engine.epoch(&gid) else {
                continue;
            };
            if now == r.epoch {
                continue;
            }
            let Ok(plain) = unhex(&r.plain) else {
                continue;
            };
            // A service's control head queued ahead of this device's own Commit keeps its epoch and its place: a member
            // drops an admit whose head it does not hold (ADR-0309 rule 3), so the head has to arrive first (ADR-0446).
            #[cfg(feature = "services")]
            if carriage_event(&plain).is_some_and(|ev| ev.kind == scope::K_CONTROL_HEAD)
                && self.group_commit_queued_behind(&key, &r.conversation_id)
            {
                continue;
            }
            // Receivers judge a frame by the Room as it is at the epoch they open it in, so one this person may no
            // longer send would be refused by every one of them: drop it here and say so, never send it again.
            if let Some(ev) = room_event(&plain)
                && !self.group_may_still_send(&conv, &ctx.my_account, &ev)
            {
                self.group_drop_queued(&conv, &key, &ev);
                continue;
            }
            let Ok(ct) = ctx.engine.encrypt_application(env!(ctx), &gid, &plain) else {
                continue;
            };
            self.group_crypto_save(&*ctx.engine);
            let fresh = h(&ct);
            for o in &mut self.group_carriage.outbox {
                if let GroupWire::App { ciphertext, .. } = std::sync::Arc::make_mut(&mut o.wire)
                    && super::carriage::app_key(ciphertext) == key
                {
                    *ciphertext = fresh.clone();
                }
            }
            let mut was = r.was.clone();
            was.push(key.clone());
            let over = was.len().saturating_sub(super::carriage::MAX_APP_WAS);
            was.drain(..over);
            self.group_carriage.app_resend.remove(&key);
            moved.insert(super::carriage::app_key(&fresh));
            self.group_carriage.app_resend.insert(
                super::carriage::app_key(&fresh),
                super::carriage::AppResend {
                    epoch: now,
                    was,
                    ..r
                },
            );
        }
        // The Commit that opened the epoch may be this device's own and still queued: a frame of that epoch goes after it.
        let (mut first, last): (Vec<_>, Vec<_>) = std::mem::take(&mut self.group_carriage.outbox)
            .into_iter()
            .partition(|o| {
                !matches!(&*o.wire, GroupWire::App { ciphertext, .. }
                    if moved.contains(&super::carriage::app_key(ciphertext)))
            });
        first.extend(last);
        self.group_carriage.outbox = first;
    }

    /// Whether a Commit of `conversation` waits in the outbox behind the application frame `key`.
    #[cfg(feature = "services")]
    fn group_commit_queued_behind(&self, key: &str, conversation: &str) -> bool {
        self.group_carriage
            .outbox
            .iter()
            .skip_while(|o| {
                !matches!(&*o.wire, GroupWire::App { ciphertext, .. }
                    if super::carriage::app_key(ciphertext) == key)
            })
            .any(|o| {
                matches!(&*o.wire, GroupWire::Commit { conversation_id, .. }
                    if conversation_id == conversation)
            })
    }

    /// Whether `account` still holds what the queued event `ev` needs (ADR-0121 rule 7).
    fn group_may_still_send(&self, conv: &[u8], account: &[u8], ev: &events::Event) -> bool {
        let Ok(g) = self.group_state(conv) else {
            return true;
        };
        let target = events::mutation_target(ev).map(|t| h(&t));
        let mut needs = vec![];
        match ev.kind {
            events::K_CREATE => {
                needs.push(if ev.body.opt(2).is_some() {
                    CAP_REPLY
                } else {
                    CAP_POST
                });
                if ev
                    .body
                    .opt(1)
                    .and_then(|a| a.a().ok())
                    .is_some_and(|a| !a.is_empty())
                {
                    needs.push(CAP_UPLOAD);
                }
            }
            events::K_POLL_CREATE => needs.push(CAP_POST),
            events::K_EDIT => {
                if let Some(t) = &target {
                    needs.push(self.group_post_cap(conv, t));
                    if self.group_has_files(conv, t) {
                        needs.push(CAP_UPLOAD);
                    }
                }
            }
            events::K_REACTION | events::K_POLL_VOTE => needs.push(CAP_REACT),
            K_REDACT => needs.push(CAP_MODERATE),
            K_PIN => needs.push(CAP_PIN),
            _ => {}
        }
        let who = Principal::account(account.to_vec());
        let caps = g.capabilities_of(&who);
        if ev.kind == K_REDACT
            && (target.as_deref())
                .and_then(|t| self.group_sent_topic(conv, t))
                .is_some_and(|t| topics::moderates(&caps, &t))
        {
            needs.clear();
        }
        needs.iter().all(|c| caps.contains(*c))
            && !(g.moderation().no_links(&who) && events::has_link(ev))
    }

    /// Drop every queued frame of the application ciphertext `key`, and mark the message it made or changed.
    fn group_drop_queued(&mut self, conv: &[u8], key: &str, ev: &events::Event) {
        self.group_carriage.outbox.retain(|o| {
            !matches!(&*o.wire, GroupWire::App { ciphertext, .. } if super::carriage::app_key(ciphertext) == key)
        });
        self.group_carriage.app_resend.remove(key);
        let id = match ev.kind {
            events::K_CREATE | events::K_POLL_CREATE => h(&ev.event_id),
            events::K_EDIT => match events::mutation_target(ev) {
                Some(t) => h(&t),
                None => return,
            },
            _ => return,
        };
        if let Some(m) = self
            .group_msgs
            .get_mut(&h(conv))
            .and_then(|l| l.iter_mut().find(|m| m.id == id))
        {
            m.not_sent = true;
        }
    }

    /// The current wire of a queued application frame: a host that read the outbox before
    /// [`Self::group_outbox_rekey`] encrypted the frame again passes the earlier ciphertext, and gets the current one.
    pub fn group_app_current(&self, out: &Outbound) -> Outbound {
        let GroupWire::App {
            conversation_id,
            ciphertext,
        } = &*out.wire
        else {
            return out.clone();
        };
        let key = super::carriage::app_key(ciphertext);
        if self.group_carriage.app_resend.contains_key(&key) {
            return out.clone();
        }
        let current = self
            .group_carriage
            .app_resend
            .iter()
            .find(|(_, r)| r.was.contains(&key) && &r.conversation_id == conversation_id)
            .map(|(k, _)| k.clone());
        let Some(current) = current else {
            return out.clone();
        };
        let wire = self
            .group_carriage
            .outbox
            .iter()
            .find_map(|o| match &*o.wire {
                GroupWire::App { ciphertext, .. }
                    if super::carriage::app_key(ciphertext) == current =>
                {
                    Some(o.wire.clone())
                }
                _ => None,
            });
        Outbound {
            to: out.to.clone(),
            wire: wire.unwrap_or_else(|| out.wire.clone()),
        }
    }

    /// Apply one authenticated, structurally valid event to the Room's message log. `author` is what MLS and the directory
    /// say, never what the event claims. Every register takes an event only if it is ordered after what it holds, so replay,
    /// reordering and repetition converge.
    fn group_apply_event(&mut self, conv: &[u8], author: &Author, ev: &events::Event) -> Applied {
        // a community's state is no message: it is taken in `community_received`, and written by the intents
        if ev.kind == community::K_SPACE_LINK {
            return Applied::Nothing;
        }
        #[cfg(feature = "services")]
        if scope::is_carriage_kind(ev.kind) {
            return self.group_apply_carriage(conv, author, ev);
        }
        if topics::is_scope_kind(ev.kind) {
            return self.group_apply_scope(conv, author, ev);
        }
        let order = (author.epoch, ev.clock.physical_ms, ev.clock.logical);
        let members = self.group_member_accounts(conv).unwrap_or_default();
        let receipt_s = author.at_ms / 1000;
        let delete_at_s = if disappears(ev.kind) {
            let timer = self
                .group_state(conv)
                .ok()
                .and_then(|g| g.policy.disappearing_timer);
            room_delete_at_s(ev.expiry_s, timer, receipt_s)
        } else {
            0
        };
        // Content that arrives already past its time is kept only as a tombstone (EVENT_MODEL "Expiry").
        let expired_on_arrival = delete_at_s != 0 && delete_at_s <= receipt_s;
        // A topic's moderator removes what was sent into it (ADR-0434).
        let in_moderated_topic = ev.kind == K_REDACT
            && ev
                .body
                .get(0)
                .ok()
                .and_then(|t| t.b().ok())
                .and_then(|t| self.group_sent_topic(conv, &hex(t)))
                .is_some_and(|t| topics::moderates(&author.caps, &t));
        let log = self.group_msgs.entry(h(conv)).or_default();
        let target = |ev: &events::Event| -> Option<String> {
            ev.body
                .get(0)
                .ok()?
                .b()
                .ok()
                .filter(|b| b.len() == 16)
                .map(hex)
        };
        match ev.kind {
            events::K_CREATE => {
                // key 4 (expiry) is not part of this build: refuse rather than half-apply (key 3, the mention set, is read
                // below: ADR-0199)
                if ev.body.opt(4).is_some() {
                    return Applied::Refused("unsupported_event");
                }
                // A topic not (yet) known here keeps the message: it shows in the group, and under the topic once the
                // topic arrives. Refusing it would lose a message sent by someone who saw the topic first.
                let topic = match ev.body.opt(6) {
                    None => None,
                    Some(t) => match t.b() {
                        Ok(b) if b.len() == 16 => Some(hex(b)),
                        _ => return Applied::Refused("unsupported_event"),
                    },
                };
                // The 1:1 checks, and one more: a group has no direct transfer, so every file names where it is stored
                // and how to read it.
                let Some(files) = crate::flows::read_attachments(ev).filter(|files| {
                    files.iter().all(|a| {
                        crate::flows::rec_ref(a)
                            .is_some_and(|r| !r.locations.is_empty() && r.read_cap.is_some())
                    })
                }) else {
                    return Applied::Refused("unsupported_event");
                };
                let has_files = !files.is_empty();
                // View once (ADR-0404): one picture, video or voice note with no words, or nothing at all.
                let view_once = if ev.view_once() {
                    match crate::flows::view_once_media(&files) {
                        Some(media) if files.len() == 1 && ev.body.opt(0).is_none() => Some(media),
                        _ => return Applied::Refused("unsupported_event"),
                    }
                } else {
                    None
                };
                let extension = ev
                    .extensions
                    .as_ref()
                    .filter(|x| {
                        has_files
                            || crate::present::parse_extensions(Some(x)).is_some_and(|x| {
                                x.link.is_some() || x.forwarded.is_some() || x.unnamed
                            })
                    })
                    .map(|x| hex(&cbor::encode(x)));
                let mut files = files.into_iter();
                let attachment = (has_files || extension.is_some()).then(|| RoomAttachment {
                    attachment: files.next(),
                    more: files.collect(),
                    extension,
                    plain: false,
                });
                let text = match ev.body.opt(0) {
                    Some(rt) => match events::plain_text(rt)
                        .filter(|t| !t.is_empty() && t.len() <= MAX_TEXT_BYTES)
                    {
                        Some(text) => text,
                        None => return Applied::Refused("unsupported_event"),
                    },
                    None if has_files => String::new(),
                    None => return Applied::Refused("unsupported_event"),
                };
                let reply_to = match ev.body.opt(2) {
                    None => None,
                    Some(r) => match r.b() {
                        Ok(b) if b.len() == 16 => Some(hex(b)),
                        _ => return Applied::Refused("unsupported_event"),
                    },
                };
                let thread_root = match ev.body.opt(5) {
                    None => None,
                    Some(r) => match r.b() {
                        Ok(b) if b.len() == 16 => Some(hex(b)),
                        _ => return Applied::Refused("unsupported_event"),
                    },
                };
                let id = hex(&ev.event_id);
                if reply_to.as_deref() == Some(id.as_str())
                    || thread_root.as_deref() == Some(id.as_str())
                {
                    return Applied::Refused("unsupported_event");
                }
                // A mention of someone who is not a member of the Room voids the mentions (the text is kept as written).
                let mut mentions: Vec<GroupMention> = events::mention_spans(&ev.body)
                    .into_iter()
                    .map(|s| GroupMention {
                        start: s.start,
                        end: s.end,
                        account: hex(&s.account),
                    })
                    .collect();
                if mentions.iter().any(|m| !members.contains(&m.account)) {
                    mentions.clear();
                }
                if (has_files && !author.caps.contains(CAP_UPLOAD))
                    || !author
                        .caps
                        .contains(if reply_to.is_some() || thread_root.is_some() {
                            CAP_REPLY
                        } else {
                            CAP_POST
                        })
                {
                    return Applied::Refused("sender_not_authorized");
                }
                if log.iter().any(|x| x.id == id) {
                    return Applied::Nothing;
                }
                if expired_on_arrival {
                    log.push(expired_record(id, author, order, delete_at_s));
                    return Applied::Nothing;
                }
                // A copy of one already opened on our other device brings no key.
                if let Some(attachment) =
                    attachment.filter(|_| view_once.is_none() || !self.opened_once.contains(&id))
                {
                    self.group_attachments
                        .entry(h(conv))
                        .or_default()
                        .insert(id.clone(), attachment);
                }
                log.push(GroupMsg {
                    id: id.clone(),
                    sender_account: author.account.clone(),
                    sender_device: author.device.clone(),
                    epoch: author.epoch,
                    text,
                    at_ms: author.at_ms,
                    outgoing: author.mine,
                    reply_to,
                    thread_root,
                    mentions,
                    lists: crate::lists::read(ev.body.opt(0), ev.extensions.as_ref()),
                    view_once,
                    ord_epoch: order.0,
                    clock_ms: order.1,
                    clock_logical: order.2,
                    topic,
                    expires_at_s: delete_at_s,
                    ..GroupMsg::default()
                });
                Applied::Created(id)
            }
            events::K_POLL_CREATE => {
                let Some(spec) = events::parse_poll_create(&ev.body) else {
                    return Applied::Refused("unsupported_event");
                };
                if !author.caps.contains(CAP_POST) {
                    return Applied::Refused("sender_not_authorized");
                }
                let id = hex(&ev.event_id);
                if log.iter().any(|x| x.id == id) {
                    return Applied::Nothing;
                }
                if log
                    .iter()
                    .filter(|m| !m.deleted && m.poll.as_ref().is_some_and(|p| p.closed.is_none()))
                    .count()
                    >= MAX_POLLS
                {
                    return Applied::Refused("too_many_polls");
                }
                if expired_on_arrival {
                    log.push(expired_record(id, author, order, delete_at_s));
                    return Applied::Nothing;
                }
                log.push(GroupMsg {
                    id: id.clone(),
                    sender_account: author.account.clone(),
                    sender_device: author.device.clone(),
                    epoch: author.epoch,
                    text: spec.question,
                    at_ms: author.at_ms,
                    outgoing: author.mine,
                    poll: Some(GroupPollRec {
                        options: spec.options,
                        multiple: spec.multiple,
                        max_selections: spec.max_selections,
                        visibility: spec.visibility,
                        closed: None,
                        votes: vec![],
                    }),
                    ord_epoch: order.0,
                    clock_ms: order.1,
                    clock_logical: order.2,
                    expires_at_s: delete_at_s,
                    ..GroupMsg::default()
                });
                Applied::Created(id)
            }
            events::K_POLL_VOTE => {
                let Some(id) = target(ev) else {
                    return Applied::Refused("unsupported_event");
                };
                let selected: Option<Vec<u8>> =
                    ev.body.get(1).ok().and_then(|a| a.a().ok()).and_then(|a| {
                        a.iter()
                            .map(|x| x.u().ok().and_then(|n| u8::try_from(n).ok()))
                            .collect()
                    });
                let Some(selected) = selected else {
                    return Applied::Refused("unsupported_event");
                };
                if !author.caps.contains(CAP_REACT) {
                    return Applied::Refused("sender_not_authorized");
                }
                let Some(poll) = log
                    .iter_mut()
                    .find(|m| m.id == id && !m.deleted)
                    .and_then(|m| m.poll.as_mut())
                else {
                    return Applied::Nothing;
                };
                if !poll.accepts(&selected) {
                    return Applied::Refused("unsupported_event");
                }
                match poll.votes.iter_mut().find(|v| v.account == author.account) {
                    Some(v) => {
                        if order <= (v.epoch, v.clock_ms, v.clock_logical) {
                            return Applied::Nothing;
                        }
                        v.selected = selected;
                        (v.epoch, v.clock_ms, v.clock_logical) = order;
                    }
                    None => {
                        if poll.votes.len() >= MAX_POLL_VOTES {
                            return Applied::Refused("too_many_votes");
                        }
                        poll.votes.push(PollVoteRec {
                            account: author.account.clone(),
                            selected,
                            epoch: order.0,
                            clock_ms: order.1,
                            clock_logical: order.2,
                        });
                    }
                }
                Applied::Changed(id)
            }
            events::K_POLL_CLOSE => {
                let Some(id) = target(ev) else {
                    return Applied::Refused("unsupported_event");
                };
                let Some(m) = log
                    .iter_mut()
                    .find(|m| m.id == id && !m.deleted && m.poll.is_some())
                else {
                    return Applied::Nothing;
                };
                if m.sender_account != author.account && !author.caps.contains(CAP_MODERATE) {
                    return Applied::Refused("not_author");
                }
                let Some(poll) = m.poll.as_mut() else {
                    return Applied::Nothing;
                };
                if poll.closed.is_some_and(|c| c <= order) {
                    return Applied::Nothing;
                }
                poll.closed = Some(order);
                Applied::Changed(id)
            }
            events::K_EDIT | events::K_DELETE => {
                let Some(id) = target(ev) else {
                    return Applied::Refused("unsupported_event");
                };
                let Some(m) = log.iter_mut().find(|m| m.id == id) else {
                    return Applied::Nothing;
                };
                // only the author of a message may change it; moderation is `moderation.redact`, not this
                if m.sender_account != author.account {
                    return Applied::Refused("not_author");
                }
                if author.epoch < m.epoch {
                    return Applied::Refused("event_before_target");
                }
                if m.deleted {
                    return Applied::Nothing;
                }
                // a poll's question is not edited (ADR-0223): its author deletes it instead
                if ev.kind == events::K_EDIT && m.poll.is_some() {
                    return Applied::Refused("unsupported_event");
                }
                // a delete of one's own content needs authorship only; an edit needs what the post needed (ADR-0121 rule 7)
                let post_cap = if m.reply_to.is_some() || m.thread_root.is_some() {
                    CAP_REPLY
                } else {
                    CAP_POST
                };
                if ev.kind == events::K_EDIT
                    && (!author.caps.contains(post_cap)
                        || (self
                            .group_attachments
                            .get(&h(conv))
                            .and_then(|a| a.get(&id))
                            .is_some_and(|a| a.attachment.is_some())
                            && !author.caps.contains(CAP_UPLOAD)))
                {
                    return Applied::Refused("sender_not_authorized");
                }
                if ev.kind == events::K_EDIT && m.view_once.is_some() {
                    return Applied::Refused("unsupported_event");
                }
                if ev.kind == events::K_DELETE {
                    m.deleted = true;
                    m.poll = None;
                    m.text.clear();
                    m.lists.clear();
                    m.reactions.clear();
                    // the references hold the content keys: a deleted message keeps none
                    if let Some(a) = self.group_attachments.get_mut(&h(conv)) {
                        a.remove(&id);
                    }
                    return Applied::Changed(id);
                }
                if order <= (m.ord_epoch, m.clock_ms, m.clock_logical) {
                    return Applied::Nothing;
                }
                let Some(text) = ev
                    .body
                    .get(1)
                    .ok()
                    .and_then(events::plain_text)
                    .filter(|t| t.len() <= MAX_TEXT_BYTES)
                else {
                    return Applied::Refused("unsupported_event");
                };
                if text.trim().is_empty() {
                    return Applied::Nothing; // nothing left to show: the author deletes instead
                }
                m.text = text;
                m.mentions.clear();
                m.lists = crate::lists::read(ev.body.opt(1), ev.extensions.as_ref());
                m.edited = true;
                (m.ord_epoch, m.clock_ms, m.clock_logical) = order;
                Applied::Changed(id)
            }
            K_PIN => {
                // as for a removal: the W0 registry keeps this body opaque, so hold it to its frozen W1 struct
                if om_codec::Registry::w1()
                    .check_struct("PinSet", &cbor::encode(&ev.body), 65536)
                    .is_err()
                {
                    return Applied::Refused("unsupported_event");
                }
                let (Some(id), Some(&V::Bool(present))) = (target(ev), ev.body.opt(1)) else {
                    return Applied::Refused("unsupported_event");
                };
                if !author.caps.contains(CAP_PIN) {
                    return Applied::Refused("sender_not_authorized");
                }
                let Some(m) = log.iter_mut().find(|m| m.id == id) else {
                    return Applied::Nothing;
                };
                if author.epoch < m.epoch {
                    return Applied::Refused("event_before_target");
                }
                let new = GroupPinRec {
                    present,
                    epoch: order.0,
                    clock_ms: order.1,
                    clock_logical: order.2,
                    tie: format!("{}{}", author.device, hex(&ev.event_id)),
                };
                let key = |p: &GroupPinRec| (p.epoch, p.clock_ms, p.clock_logical, p.tie.clone());
                if m.pin.as_ref().is_some_and(|old| key(old) >= key(&new)) {
                    return Applied::Nothing;
                }
                // on a deleted or removed message the pin is kept and never shown (EVENT_MODEL)
                m.pin = Some(new);
                Applied::Changed(id)
            }
            K_REDACT => {
                // the Room path decodes with the W0 registry, which keeps this body opaque: hold it to its frozen W1 struct
                if om_codec::Registry::w1()
                    .check_struct("ModerationRedact", &cbor::encode(&ev.body), 65536)
                    .is_err()
                {
                    return Applied::Refused("unsupported_event");
                }
                let Some(id) = target(ev) else {
                    return Applied::Refused("unsupported_event");
                };
                if !author.caps.contains(CAP_MODERATE) && !in_moderated_topic {
                    return Applied::Refused("sender_not_authorized");
                }
                let Some(m) = log.iter_mut().find(|m| m.id == id) else {
                    return Applied::Nothing;
                };
                // one's own content is deleted, not redacted (`room_moderation`: SelfAction)
                if m.sender_account == author.account {
                    return Applied::Refused("self_action");
                }
                if author.epoch < m.epoch {
                    return Applied::Refused("event_before_target");
                }
                if m.deleted {
                    return Applied::Nothing;
                }
                m.deleted = true;
                m.redacted = true;
                m.poll = None;
                m.text.clear();
                m.mentions.clear();
                m.lists.clear();
                m.reactions.clear();
                if let Some(a) = self.group_attachments.get_mut(&h(conv)) {
                    a.remove(&id);
                }
                Applied::Changed(id)
            }
            events::K_REACTION => {
                let Some((id, key, present)) = read_reaction(ev) else {
                    return Applied::Refused("unsupported_event");
                };
                if !author.caps.contains(CAP_REACT) {
                    return Applied::Refused("sender_not_authorized");
                }
                let Some(m) = log.iter_mut().find(|m| m.id == id && !m.deleted) else {
                    return Applied::Nothing;
                };
                if author.epoch < m.epoch {
                    return Applied::Refused("event_before_target");
                }
                let changed = crate::flows::social::admit_register(
                    &mut m.reactions,
                    |r| r.account == author.account,
                    |r| r.key == key,
                    group_reaction_order,
                    GroupReactionRec {
                        account: author.account.clone(),
                        key: key.clone(),
                        present,
                        mine: author.mine,
                        epoch: order.0,
                        clock_ms: order.1,
                        clock_logical: order.2,
                    },
                );
                if changed {
                    Applied::Changed(id)
                } else {
                    Applied::Nothing
                }
            }
            _ => Applied::Refused("unsupported_kind"),
        }
    }

    fn group_apply_received_event(
        &mut self,
        conv: &[u8],
        author: &Author,
        ev: &events::Event,
        bytes: &[u8],
    ) -> Applied {
        let room = h(conv);
        if let Some(target) = room_target(ev)
            && !self.group_msgs.get(&room).is_some_and(|log| {
                let target = h(&target);
                log.iter().any(|message| message.id == target)
            })
        {
            let post = author.caps.contains(CAP_POST);
            let reply = author.caps.contains(CAP_REPLY);
            let react = author.caps.contains(CAP_REACT);
            let moderate = author.caps.contains(CAP_MODERATE);
            let pin = author.caps.contains(CAP_PIN);
            let marks: Vec<String> = author
                .caps
                .iter()
                .filter(|c| c.starts_with(super::topic_moderation::MARK))
                .cloned()
                .collect();
            match ev.kind {
                events::K_EDIT
                    if !ev
                        .body
                        .opt(1)
                        .and_then(events::plain_text)
                        .is_some_and(|text| text.len() <= MAX_TEXT_BYTES) =>
                {
                    return Applied::Refused("unsupported_event");
                }
                events::K_REACTION if read_reaction(ev).is_none() => {
                    return Applied::Refused("unsupported_event");
                }
                events::K_EDIT if !post && !reply => {
                    return Applied::Refused("sender_not_authorized");
                }
                events::K_REACTION if !react => return Applied::Refused("sender_not_authorized"),
                // which topic the message was sent into is checked when it arrives
                K_REDACT if !moderate && marks.is_empty() => {
                    return Applied::Refused("sender_not_authorized");
                }
                K_PIN if !pin => return Applied::Refused("sender_not_authorized"),
                _ => {}
            }
            let proof = events::MutationAuth::Room {
                epoch: author.epoch,
                mine: author.mine,
                post,
                reply,
                react,
                moderate,
                pin,
                topics: marks,
            };
            self.dangling_mutations
                .hold(&room, target, ev, proof, bytes, author.at_ms);
            return Applied::Nothing;
        }
        let applied = self.group_apply_event(conv, author, ev);
        if matches!(applied, Applied::Created(_)) {
            self.group_resolve_mutations(conv, ev.event_id, author.at_ms);
        }
        applied
    }

    fn group_resolve_mutations(&mut self, conv: &[u8], target: [u8; 16], now_ms: u64) {
        for (event, auth) in self.dangling_mutations.take(&h(conv), target, true, now_ms) {
            if event.conversation_id.as_slice() != conv {
                continue;
            }
            if let events::MutationAuth::Room {
                epoch,
                mine,
                post,
                reply,
                react,
                moderate,
                pin,
                topics: marks,
            } = auth
            {
                let caps = [
                    (post, CAP_POST),
                    (reply, CAP_REPLY),
                    (react, CAP_REACT),
                    (moderate, CAP_MODERATE),
                    (pin, CAP_PIN),
                ]
                .into_iter()
                .filter(|(enabled, _)| *enabled)
                .map(|(_, cap)| cap.to_owned())
                .chain(marks)
                .collect();
                let account = h(&event.author_account);
                let author = Author {
                    mine,
                    account,
                    device: h(&event.author_device),
                    epoch,
                    at_ms: now_ms,
                    caps,
                };
                self.group_apply_event(conv, &author, &event);
            }
        }
    }

    /// Handle something that arrived. Unsolicited or unauthorized material is dropped with a [`GroupEvent::Dropped`]
    /// and changes nothing; malformed or failing material is an error.
    pub fn group_receive(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        from: Sender,
        wire: GroupWire,
    ) -> R<GroupReply> {
        self.maintain_rejoin_invites(ctx.now_ms);
        self.group_expire(ctx.now_ms / 1000);
        let mut rep = GroupReply::default();
        match (wire, from) {
            (
                GroupWire::RejoinRequest {
                    account,
                    room_hint,
                    device,
                    head,
                },
                Sender::Relationship(rel),
            ) => self.group_record_rejoin(ctx, rel, account, device, head, &room_hint, &mut rep)?,

            (
                GroupWire::Invite {
                    invite_id,
                    conversation_id,
                    name,
                    profile,
                    offer,
                },
                Sender::Relationship(rel),
            ) => {
                let peer = self.group_invite_peer(&ctx.my_account, &rel)?;
                if self.group_invited_again(&invite_id, &rel, profile) {
                    // The person said yes to this very invitation; only its Commit was on a losing branch (ADR-0367).
                    let i = self.group_invites.get_mut(&invite_id).expect("found");
                    if !member_invite::same_offer(i.offer.as_deref(), offer.as_deref()) {
                        rep.events.push(GroupEvent::Dropped("invite_refused"));
                        return Ok(rep);
                    }
                    i.state = InviteState::Offered;
                    self.group_accept(ctx, &invite_id, vec![], &mut rep)?;
                    return Ok(rep);
                }
                if rel == OWN_DEVICES {
                    self.group_own_invited(ctx, &invite_id, &name, profile, offer, &mut rep)?;
                    return Ok(rep);
                }
                let open = self
                    .group_invites
                    .values()
                    .filter(|i| i.dir == InviteDir::Incoming && i.state == InviteState::Offered)
                    .count();
                // A Room on a profile this build cannot run is refused here, before anyone is asked (ADR-0306 rule 4).
                if open >= MAX_OPEN_INCOMING
                    || self.group_invites.contains_key(&invite_id)
                    || super::migration::registry_pins(profile).is_none()
                {
                    rep.events.push(GroupEvent::Dropped("invite_refused"));
                    return Ok(rep);
                }
                un(&conversation_id)?;
                self.group_invites.insert(
                    invite_id.clone(),
                    GroupInviteRec {
                        id: invite_id.clone(),
                        conversation_id,
                        group_name: name.chars().take(80).collect(),
                        dir: InviteDir::Incoming,
                        state: InviteState::Offered,
                        relationship_id: rel,
                        peer_account: h(&peer),
                        releases: vec![],
                        intent_id: None,
                        created_ms: ctx.now_ms,
                        rejoin: None,
                        approved: false,
                        profile,
                        offer,
                        consent: None,
                        given_at: None,
                        ask: None,
                        invited_by: None,
                        link: None,
                        via_link: None,
                        own_device: None,
                    },
                );
                rep.events.push(GroupEvent::InviteReceived { invite_id });
            }
            (
                GroupWire::Accept {
                    invite_id,
                    releases,
                    consent,
                },
                Sender::Relationship(rel),
            ) => {
                let ok = self.group_invites.get(&invite_id).is_some_and(|i| {
                    i.dir == InviteDir::Outgoing
                        && i.state == InviteState::Offered
                        && i.relationship_id == rel
                });
                if !ok || releases.is_empty() || releases.len() > 8 {
                    rep.events.push(GroupEvent::Dropped("unsolicited_accept"));
                    return Ok(rep);
                }
                let i = self.group_invites.get_mut(&invite_id).expect("checked");
                i.state = InviteState::Accepted;
                i.releases = releases;
                i.consent = consent.filter(|_| i.offer.is_some());
                i.given_at = (i.consent.as_deref())
                    .and_then(|x| un(x).ok())
                    .and_then(|x| crate::groups::member_invite::InviteConsent::given(&x));
                if i.own_device.is_some() {
                    // Another device of this account: `group_own_step` goes on from here.
                    i.ask = None;
                    self.group_own.look_again();
                    return Ok(rep);
                }
                rep.events.push(GroupEvent::InviteAccepted {
                    invite_id: invite_id.clone(),
                });
                // D-g6: the Add needs `room.manage_admission` as well; if it is refused the invitation stays accepted.
                if self.group_ask_first(ctx, &invite_id, &mut rep)? {
                    return Ok(rep);
                }
                if let Err(x) = self.group_admit(ctx, &invite_id, &mut rep) {
                    rep.events.push(GroupEvent::AdmitBlocked {
                        invite_id,
                        reason: x.0,
                    });
                }
            }
            (GroupWire::Decline { invite_id }, Sender::Relationship(rel)) => {
                match self.group_invites.get_mut(&invite_id) {
                    Some(i)
                        if i.dir == InviteDir::Outgoing
                            && i.state == InviteState::Offered
                            && i.relationship_id == rel =>
                    {
                        i.state = InviteState::Declined;
                        rep.events.push(GroupEvent::InviteDeclined { invite_id });
                    }
                    _ => rep.events.push(GroupEvent::Dropped("unsolicited_decline")),
                }
            }
            (
                GroupWire::History {
                    conversation_id,
                    reference,
                },
                Sender::Relationship(rel),
            ) => self.group_history_in(&rel, &conversation_id, reference, ctx.now_ms / 1000)?,
            (
                GroupWire::Welcome {
                    invite_id,
                    welcome,
                    state,
                    directory,
                    bots,
                },
                Sender::Relationship(rel),
            ) => self.group_welcome(
                ctx,
                &rel,
                &invite_id,
                &welcome,
                &state,
                &directory,
                bots.as_ref(),
                &mut rep,
            )?,
            (
                GroupWire::Commit {
                    conversation_id,
                    committer_device,
                    actor_device,
                    signed_binding,
                    commit,
                    intent,
                    added,
                    ..
                },
                Sender::Device(_),
            ) => self.group_commit_in(
                ctx,
                &un(&conversation_id)?,
                &un(&committer_device)?,
                &un(&actor_device)?,
                &un(&signed_binding)?,
                &un(&commit)?,
                &un(&intent)?,
                &added,
                &mut rep,
            )?,
            (
                GroupWire::LeaveRequest {
                    conversation_id,
                    intent,
                    signed,
                },
                Sender::Device(dev),
            ) => {
                let conv = un(&conversation_id)?;
                let body = un(&intent)?;
                let Some(rec) = self.group_dir(&conv).get(&h(&dev)).cloned() else {
                    rep.events.push(GroupEvent::Dropped("unknown_sender"));
                    return Ok(rep);
                };
                let account = un(&rec.account)?;
                let i = Intent::decode(&body)?;
                // The request must be the sender's own leave.
                let own = i.operation == op::MEMBER_LEAVE
                    && i.args.get(0).and_then(|p| p.get(1)).and_then(|b| match b {
                        Value::Bytes(x) => Some(x.clone()),
                        _ => None,
                    }) == Some(account.clone());
                if !own {
                    rep.events.push(GroupEvent::Dropped("not_own_leave"));
                    return Ok(rep);
                }
                let signed = signed.as_deref().map(un).transpose()?;
                self.group_reduce(
                    ctx, &conv, &body, &account, &account, &dev, signed, &mut rep,
                )?;
            }
            (
                GroupWire::App {
                    conversation_id,
                    ciphertext,
                },
                Sender::Device(_),
            ) => self.group_app_in(ctx, &un(&conversation_id)?, &un(&ciphertext)?, &mut rep)?,
            (
                GroupWire::Migration {
                    conversation_id,
                    signed_record,
                    signed_binding,
                    commit,
                },
                Sender::Device(_),
            ) => self.group_move_in(
                ctx,
                &un(&conversation_id)?,
                &un(&signed_record)?,
                &un(&signed_binding)?,
                &un(&commit)?,
                &mut rep,
            )?,
            (
                GroupWire::KeyUpdate {
                    conversation_id,
                    signed_binding,
                    commit,
                },
                Sender::Device(_),
            ) => self.group_key_update_in(
                ctx,
                &un(&conversation_id)?,
                &un(&signed_binding)?,
                &un(&commit)?,
                &mut rep,
            )?,
            (
                GroupWire::SpaceObject {
                    conversation_id,
                    signed,
                    ..
                },
                Sender::Device(_),
            ) => self.community_object_in(ctx, &un(&conversation_id)?, &un(&signed)?, &mut rep)?,
            _ => rep.events.push(GroupEvent::Dropped("wrong_channel")),
        }
        Ok(rep)
    }

    #[allow(clippy::too_many_arguments)]
    fn group_welcome(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        rel: &str,
        invite_id: &str,
        welcome: &str,
        state: &str,
        directory: &[(String, String, String)],
        bots: Option<&super::carriage::BotEvidence>,
        rep: &mut GroupReply,
    ) -> R<()> {
        // A client drops a Welcome that no accepted invitation of its own precedes.
        let inv = self.group_invites.get(invite_id).cloned();
        let Some(inv) = inv.filter(|i| {
            i.dir == InviteDir::Incoming
                && i.state == InviteState::Accepted
                && i.relationship_id == rel
        }) else {
            rep.events.push(GroupEvent::Dropped("unsolicited_welcome"));
            return Ok(());
        };
        let st = GroupState::decode(&un(state)?)?;
        // The invitation no longer carries the ConversationID (ADR-0189 1.1): the Welcome's state names it.
        if !inv.conversation_id.is_empty() && h(&st.conversation_id) != inv.conversation_id {
            return err("wrong_conversation");
        }
        let me = Principal::account(ctx.my_account.clone());
        // Whoever invited them is there; for a request, the link they opened is (ADR-0373).
        let expected = match &inv.link {
            Some(l) => links::find_link(&st, &l.join_ref).is_some(),
            None => st
                .member(&Principal::account(un(&inv.peer_account)?))
                .is_some(),
        };
        if st.member(&me).is_none() || !expected {
            return err("welcome_state_mismatch");
        }
        // The group must be the one the inviter's signed offer named (ADR-0372).
        if let Some(o) = &inv.offer
            && !crate::groups::member_invite::InviteOffer::read(&un(o)?)?
                .0
                .names(&st.conversation_id)
        {
            return err("welcome_other_group");
        }
        // Invited again after the branch this person was added on lost (ADR-0367): the old one goes, with this whole step or not
        // at all.
        if self.groups.contains_key(&h(&st.conversation_id)) {
            if inv.conversation_id.is_empty() {
                return err("wrong_conversation");
            }
            self.group_branch_drop(ctx, &st.conversation_id)?;
            self.group_devices.remove(&h(&st.conversation_id));
            self.group_accepted.remove(&h(&st.conversation_id));
            self.group_past.remove(&h(&st.conversation_id));
        }
        // Every leaf of the group this Welcome joins must be proven by a head this device
        // validated; the directory the sender supplies is only compared against that proof.
        let eps = mls(ctx.engine.welcome_endpoints(&un(welcome)?))?;
        // the invite room: pins this Welcome's carriage proved are held under it until the Room id is known
        let room = super::carry::invite_room(invite_id);
        // A bot's leaves are proven by its head, everyone else's by a person's (ADR-0447).
        let (eps, bot_leaves) = self.group_bots_check(&st, &eps, bots, &room, ctx.now_ms)?;
        let bound = self.group_bind(&room, &eps, None)?;
        for (d, a, pk) in directory {
            let ok = bound
                .iter()
                .any(|b| h(&b.device) == *d && h(&b.account) == *a && h(&b.pk) == *pk);
            if !ok {
                return err("directory_mismatch");
            }
        }
        let (gid, info) = mls(ctx.engine.process_welcome(env!(ctx), &un(welcome)?))?;
        // The Room runs the profile the invitation named, on that profile's suite (ADR-0306 rule 4).
        if mls(ctx.engine.group_profile(&gid))? != inv.profile {
            return err("profile_mismatch");
        }
        if info.epoch != st.mls_epoch_ref {
            // leave nothing half-installed: the engine joined, so drop its state again via a fresh save only on success
            return err("welcome_state_mismatch");
        }
        self.groups
            .insert(h(&st.conversation_id), super::GroupRec::of(&st));
        // Someone who comes back is told the topics and the community as they are now, as every newcomer is. What was held
        // from before would stay in the way: a topic told again changes nothing on a device that has it (ADR-0412).
        self.group_topic_log.remove(&h(&st.conversation_id));
        self.group_community.remove(&h(&st.conversation_id));
        self.group_bind_mls_id(&st.conversation_id, &gid)?;
        for b in &bound {
            self.group_register(&st.conversation_id, &b.device, &b.account, &b.pk);
        }
        self.group_bots_record(&st.conversation_id, &bot_leaves, bots, &room, ctx.now_ms)?;
        self.group_crypto_save(&*ctx.engine);
        self.group_history_joined(&st);
        self.group_rejoin_joined(&inv, &st.profile.name);
        let done = self.group_invites.get_mut(invite_id).expect("found");
        done.state = InviteState::Done;
        done.conversation_id = h(&st.conversation_id);
        self.group_member_invites_joined(&st.conversation_id, ctx.now_ms / 1000);
        self.group_own_changed(&st.conversation_id, true);
        rep.events.push(GroupEvent::Joined {
            conversation_id: st.conversation_id,
        });
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn group_commit_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        committer: &[u8],
        actor_device: &[u8],
        signed: &[u8],
        commit: &[u8],
        intent: &[u8],
        added: &[(String, String, String)],
        rep: &mut GroupReply,
    ) -> R<()> {
        // D-g13: the committer is looked up in our own directory (its key verifies the binding); the acting account
        // is what our directory says the named actor device belongs to, never an account the sender asserts.
        let dir = self.group_dir(conv);
        let (Some(rec), Some(act)) = (dir.get(&h(committer)), dir.get(&h(actor_device))) else {
            rep.events.push(GroupEvent::Dropped("unknown_committer"));
            return Ok(());
        };
        let (account, pk) = (un(&act.account)?, un(&rec.pk)?);
        // Read the Commit before applying it. Every leaf it adds must be proven by a validated
        // head (the `added` list is compared, never trusted), and a new committer leaf must be attested by the committer's device.
        let ci = mls(ctx.engine.inspect_commit(&self.group_mls_id(conv)?, commit))?;
        // The authors are re-checked now, against the heads as they are at apply time: a device revoked or quarantined
        // since the Commit was created (or since it joined) is refused, and so is one no validated head lists.
        if !self.group_commit_authorized(&h(conv), &un(&rec.account)?, committer, &pk)
            || !self.group_commit_authorized(&h(conv), &account, actor_device, &un(&act.pk)?)
        {
            rep.events
                .push(GroupEvent::Dropped("committer_not_authorized"));
            return Ok(());
        }
        if let Some(leaf) = &ci.committer_leaf
            && (leaf.device != committer
                || !super::endpoint::leaf_attested(
                    &pk,
                    &leaf.device,
                    &leaf.signature_key,
                    &leaf.attestation,
                ))
        {
            rep.events
                .push(GroupEvent::Dropped("committer_leaf_unbound"));
            return Ok(());
        }
        let intent_body = Intent::decode(intent)?;
        // A service or bridge admit is proven against that object's head in this Room, never against people's heads.
        let scope_admit = if committer == ctx.engine.device_id() {
            None
        } else {
            match self.group_scope_commit_bind(conv, &intent_body, &ci) {
                None => None,
                Some(Ok(x)) if added.is_empty() => Some(x),
                Some(_) => {
                    rep.events
                        .push(GroupEvent::Dropped("added_endpoint_unbound"));
                    return Ok(());
                }
            }
        };
        let bound = if ci.added.is_empty() || scope_admit.is_some() {
            vec![]
        } else {
            let bound = match (
                super::own_device::device_op(&intent_body)?,
                ci.added.as_slice(),
            ) {
                (Some(o), [leaf]) => {
                    (self.group_bind_named(&h(conv), &o, leaf)).map(|bound| vec![bound])
                }
                _ => self.group_commit_bind(&h(conv), &ci.added, None),
            };
            match bound {
                Ok(b) => b,
                Err(_) => {
                    rep.events
                        .push(GroupEvent::Dropped("added_endpoint_unbound"));
                    return Ok(());
                }
            }
        };
        let claimed: BTreeSet<&String> = added.iter().map(|(d, _, _)| d).collect();
        let proven: BTreeSet<String> = bound.iter().map(|b| h(&b.device)).collect();
        if claimed.len() != added.len()
            || (!added.is_empty() && claimed.iter().any(|d| !proven.contains(*d)))
            || (!bound.is_empty() && added.len() != bound.len())
        {
            rep.events
                .push(GroupEvent::Dropped("added_endpoint_unbound"));
            return Ok(());
        }
        let before = self.group_state(conv)?;
        // Our own Commit echoed back reads as having no leaves (its author cannot open it); the journal knows it.
        if committer != ctx.engine.device_id()
            && !self.group_commit_roster_matches(conv, &intent_body, &ci)?
        {
            rep.events
                .push(GroupEvent::Dropped("commit_roster_mismatch"));
            return Ok(());
        }
        if intent_body.operation == op::MEMBER_ADMIT
            && !leaves_fit(
                &*ctx.engine,
                &self.group_mls_id(conv)?,
                ci.added.len(),
                None,
            )?
        {
            rep.events.push(GroupEvent::Dropped("group_full"));
            return Ok(());
        }
        // ADR-0314 decision 3.1: any Commit, whatever its intent, adds at most the profile's `max_commit_adds` leaves.
        if !adds_fit(&*ctx.engine, &self.group_mls_id(conv)?, ci.added.len())? {
            rep.events.push(GroupEvent::Dropped("too_many_adds"));
            return Ok(());
        }
        if matches!(
            intent_body.operation,
            op::DEVICE_ADD | op::DEVICE_REMOVE_REVOKED
        ) {
            if committer != actor_device {
                return err("not_authorized");
            }
            let who = Principal::account(account.clone());
            self.group_device_committer(&before, &intent_body, committer, &who)?;
        }
        let profile = ctx.engine.group_profile(&self.group_mls_id(conv)?).ok();
        let out = self.group_receive_commit(
            signed,
            &pk,
            commit,
            intent,
            &account,
            &mut *ctx.engine,
            env!(ctx),
        )?;
        match out {
            ReceiveOutcome::Applied {
                still_member,
                superseded,
                ..
            } => {
                if let Some(intent_id) = superseded {
                    rep.events.push(GroupEvent::CommitSuperseded { intent_id });
                }
                if !still_member {
                    // This removal may turn out to be on a losing branch, where it is no removal (ADR-0173 rule 5):
                    // what is needed to notice that stays, unless the person asked to leave.
                    let key = h(conv);
                    let past = self.group_past.remove(&key);
                    let left = self.group_leaving.contains(&key);
                    self.group_forget(conv);
                    if let Some(mut past) = past.filter(|_| !left) {
                        past.profile = profile;
                        self.group_past.insert(key, past);
                    }
                    rep.events.push(GroupEvent::NoLongerMember {
                        conversation_id: conv.to_vec(),
                    });
                    return Ok(());
                }
                let after = self.group_state(conv)?;
                self.group_scope_admitted(conv, scope_admit.as_ref(), &after, rep);
                for b in &bound {
                    // only an account the Commit's own state change added may gain devices
                    if intent_body.operation == op::DEVICE_ADD
                        || (before
                            .member(&Principal::account(b.account.clone()))
                            .is_none()
                            && after
                                .member(&Principal::account(b.account.clone()))
                                .is_some())
                    {
                        self.group_register(conv, &b.device, &b.account, &b.pk);
                    }
                }
                if intent_body.operation == op::DEVICE_REMOVE_REVOKED {
                    let device = super::b(super::req(&intent_body.args, 2)?)?;
                    if super::target_of(&intent_body.args)?.0.kind == super::PRINCIPAL_ACCOUNT {
                        self.group_forget_removed_device(ctx, conv, &device, rep);
                    } else {
                        self.group_scope_endpoint_gone(conv, &device, rep);
                    }
                }
                self.group_after_change(conv, &before, &after, &account, ctx.now_ms, rep);
                if before.profile.name != after.profile.name {
                    self.community_group_renamed(ctx, conv, rep);
                }
                self.group_calls_committed(ctx, conv, committer);
                self.group_calls_sync(ctx, conv, rep);
                // someone, or a member's new device, came in and the one who let them may not say what the group has:
                // another member tells them
                if committer != ctx.engine.device_id()
                    && matches!(intent_body.operation, op::MEMBER_ADMIT | op::DEVICE_ADD)
                {
                    let newcomer = topics::Newcomer {
                        by: &account,
                        by_this_device: false,
                        device: intent_body.operation == op::DEVICE_ADD,
                    };
                    self.group_topics_tell_newcomers(ctx, conv, newcomer, rep);
                    self.community_tell_newcomers(ctx, conv, newcomer, rep);
                }
            }
            ReceiveOutcome::Duplicate | ReceiveOutcome::OwnCandidate(_) | ReceiveOutcome::Loses => {
            }
        }
        Ok(())
    }

    fn group_app_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        ct: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let mut g = self.group_state(conv)?;
        let gid = self.group_mls_id(conv)?;
        let d = mls(ctx.engine.decrypt_application(&gid, ct))?;
        // ADR-0121 rule 1: a message is authorized against the Room as it was when it was sent. One that left before a
        // Commit this device has merged since is judged by the parent kept for that epoch (converge.rs).
        let past = d.epoch != mls(ctx.engine.epoch(&gid))?;
        let devices = if past {
            // Call keys and support messages belong to the epoch they name (ADR-0293 F1).
            if crate::calls::group_call::is_call_signal(&d.plaintext)
                || own_devices::is_support(&d.plaintext)
            {
                return err("wrong_epoch");
            }
            let sent_in = self.group_past.get(&h(conv)).and_then(|kept| {
                kept.parents.iter().rev().find_map(|p| {
                    let state = p.state.open().ok()?;
                    (state.mls_epoch_ref == d.epoch).then(|| (state, p.devices.clone()))
                })
            });
            let Some((state, devices)) = sent_in else {
                return err("wrong_epoch");
            };
            g = state;
            devices
        } else {
            self.group_dir(conv).clone()
        };
        let Some(rec) = devices.get(&h(&d.sender)).cloned() else {
            self.group_endpoint_app_in(ctx, conv, &d.sender, d.epoch, &d.plaintext, rep);
            return Ok(());
        };
        let account = un(&rec.account)?;
        // Old epoch secrets are still held by whoever was removed since, so nothing of a device that has left the Room
        // is heard (ADR-0198 rule 4), nor of one revoked or quarantined (as ADR-0120 K9 does for 1:1).
        if past
            && (self
                .group_dir(conv)
                .get(&h(&d.sender))
                .map(|now| &now.account)
                != Some(&rec.account)
                || !self.group_commit_authorized(&h(conv), &account, &d.sender, &un(&rec.pk)?))
        {
            rep.events
                .push(GroupEvent::Dropped("sender_not_authorized"));
            return Ok(());
        }
        let caps = g.capabilities_of(&Principal::account(account.clone()));
        if crate::calls::group_call::is_call_signal(&d.plaintext) {
            let may = room::may_start_call(&g, &Principal::account(account));
            return self.group_call_in(ctx, conv, &d.sender, d.epoch, &d.plaintext, may, rep);
        }
        if own_devices::is_support(&d.plaintext) {
            return self.group_support_in(ctx, conv, &d.sender, &d.plaintext, rep);
        }
        if crate::flows::agent::is_notice(&d.plaintext) {
            let pk = un(&rec.pk)?;
            self.agent
                .on_group_notice(conv, &rec.account, &d.sender, &pk, &d.plaintext);
            return Ok(());
        }
        if photo::is_group_photo(&d.plaintext) {
            self.group_photo_in(ctx, conv, &d.sender, &d.plaintext, rep);
            return Ok(());
        }
        let no_links = (g.moderation()).no_links(&Principal::account(account.clone()));
        let typed = d.plaintext.first() != Some(&b'{');
        if !typed && !caps.contains(CAP_POST) {
            rep.events
                .push(GroupEvent::Dropped("sender_not_authorized"));
            return Ok(());
        }
        // The older text payload is JSON (`{"k":"text",...}`); everything else is a canonical typed `ConversationEvent` (a CBOR
        // map, so its first byte can never be `{`). D143.
        if typed {
            // A member's agent sends as itself, for that member (ADR-0421 section 2), under the same checks.
            let agent = events::parse_agent(&d.plaintext);
            let by_agent = agent.as_ref().zip(d.sender.as_slice().try_into().ok()).map(
                |(a, sender): (_, [u8; 16])| {
                    let mark = if account == ctx.my_account {
                        1
                    } else {
                        self.agent.mark_of(&h(conv), a, sender, ctx.now_ms)
                    };
                    let mut ev = a.event.clone();
                    ev.author_device = sender;
                    (ev, mark)
                },
            );
            let mark = by_agent.as_ref().map_or(0, |a| a.1);
            let Some(ev) = by_agent
                .map(|a| a.0)
                .or_else(|| {
                    crate::flows::registry()
                        .check("ConversationEvent", &d.plaintext, false)
                        .ok()
                        .and_then(|_| events::parse(&d.plaintext))
                })
                .or_else(|| carriage_event(&d.plaintext))
            else {
                rep.events.push(GroupEvent::Dropped("unsupported_event"));
                return Ok(());
            };
            // MLS names the sender and the sending epoch; the event must say the same, in this Room.
            if ev.conversation_id.as_slice() != conv
                || ev.author_account.as_slice() != account.as_slice()
                || ev.author_device.as_slice() != d.sender.as_slice()
            {
                rep.events
                    .push(GroupEvent::Dropped("event_author_mismatch"));
                return Ok(());
            }
            if no_links && events::has_link(&ev) {
                rep.events.push(GroupEvent::Dropped("links_not_allowed"));
                return Ok(());
            }
            if ev.kind == community::K_SPACE_LINK {
                self.group_hlc_seen(conv, ev.clock, ctx.now_ms);
                self.community_received(ctx, conv, &caps, &ev, rep);
                return Ok(());
            }
            let author = Author {
                account: rec.account,
                device: h(&d.sender),
                epoch: d.epoch,
                at_ms: ctx.now_ms,
                mine: account == ctx.my_account,
                caps,
            };
            let applied = self.group_apply_received_event(conv, &author, &ev, &d.plaintext);
            if !matches!(applied, Applied::Refused(_)) {
                self.group_hlc_seen(conv, ev.clock, ctx.now_ms);
            }
            if mark != 0
                && let Applied::Created(id) = &applied
            {
                self.group_set_agent(conv, id, mark);
            }
            match applied {
                Applied::Created(id) => rep.events.push(GroupEvent::MessageReceived {
                    conversation_id: conv.to_vec(),
                    id,
                    sender_account: account,
                }),
                Applied::Changed(id) => rep.events.push(GroupEvent::MessageChanged {
                    conversation_id: conv.to_vec(),
                    id,
                }),
                Applied::Topics => rep.events.push(GroupEvent::TopicsChanged {
                    conversation_id: conv.to_vec(),
                }),
                Applied::Scope => rep.events.push(GroupEvent::ScopeChanged {
                    conversation_id: conv.to_vec(),
                }),
                Applied::Nothing => {}
                Applied::Refused(why) => rep.events.push(GroupEvent::Dropped(why)),
            }
            return Ok(());
        }
        let j: serde_json::Value =
            serde_json::from_slice(&d.plaintext).map_err(|_| GroupError("malformed_event"))?;
        let (Some("text"), Some(id), Some(text)) = (
            j["k"].as_str(),
            j["id"].as_str().map(str::to_string),
            j["text"].as_str().map(str::to_string),
        ) else {
            return err("malformed_event");
        };
        if no_links && events::text_has_link(&text) {
            rep.events.push(GroupEvent::Dropped("links_not_allowed"));
            return Ok(());
        }
        let log = self.group_msgs.entry(h(conv)).or_default();
        if log.iter().any(|x| x.id == id) {
            return Ok(());
        }
        log.push(GroupMsg {
            id: id.clone(),
            sender_account: rec.account,
            sender_device: h(&d.sender),
            epoch: d.epoch,
            text,
            at_ms: ctx.now_ms,
            outgoing: false,
            ..GroupMsg::default()
        });
        if let Ok(target) =
            un(&id).and_then(|id| id.try_into().map_err(|_| GroupError("bad_event")))
        {
            self.group_resolve_mutations(conv, target, ctx.now_ms);
        }
        rep.events.push(GroupEvent::MessageReceived {
            conversation_id: conv.to_vec(),
            id,
            sender_account: account,
        });
        Ok(())
    }

    /// What this device does after it saw an event comes after that event, whatever the two clocks say (EVENT_MODEL
    /// "EventClock"). A clock further ahead than the accepted skew is not followed (ADR-0149), nor that of a refused event.
    fn group_hlc_seen(&mut self, conv: &[u8], seen: events::Hlc, now_ms: u64) {
        if seen.physical_ms > now_ms.saturating_add(crate::crypto::delivery::CLOCK_SKEW * 1000) {
            return;
        }
        let last = self.group_hlc.entry(h(conv)).or_insert((0, 0));
        *last = (*last).max((seen.physical_ms, seen.logical));
    }

    /// The name this device's contact list gives an account, as the 1:1 chat shows it. An active contact wins over any other
    /// relationship that names the same account. Never derived from the Room or a wire.
    fn group_contact_name(&self, account: &str) -> Option<String> {
        self.group_contact(account)
            .map(|r| r.nickname.clone().unwrap_or_else(|| r.display_name.clone()))
    }

    /// The contact this device has for an account that writes in a group.
    pub(crate) fn group_contact(&self, account: &str) -> Option<&crate::state::Relationship> {
        let mut found: Option<&crate::state::Relationship> = None;
        for r in self.relationships.values() {
            if r.peer_account_id != account || r.display_name.is_empty() {
                continue;
            }
            if found.is_none()
                || (r.state == RelState::Active
                    && found.is_some_and(|f| f.state != RelState::Active))
            {
                found = Some(r);
            }
        }
        found
    }

    /// Answer a typed query. Without the caller's own account no member is marked `you`; hosts use [`Self::group_query_as`].
    pub fn group_query(&self, q: GroupQuery) -> R<GroupView> {
        self.group_query_as(&[], q)
    }

    /// Answer a typed query for the person whose account is `me`.
    pub fn group_query_as(&self, me: &[u8], q: GroupQuery) -> R<GroupView> {
        let me = h(me);
        let you = |a: &str| !me.is_empty() && a == me;
        let invited = |conv: &str| {
            self.group_invites
                .values()
                .filter(|i| {
                    i.dir == InviteDir::Outgoing
                        && i.rejoin.is_none()
                        && i.conversation_id == conv
                        && matches!(
                            i.state,
                            InviteState::Offered | InviteState::Accepted | InviteState::Admitting
                        )
                })
                .collect::<Vec<_>>()
        };
        let summary = |g: &GroupState| GroupSummary {
            conversation_id: h(&g.conversation_id),
            name: g.profile.name.clone(),
            members: g.membership.len(),
            invited: invited(&h(&g.conversation_id)).len(),
            epoch: g.mls_epoch_ref,
            photo_tag: self.group_photo_tag(&g.conversation_id),
        };
        match q {
            GroupQuery::Rejoin => Ok(GroupView::Rejoin(self.group_rejoin_view(&un(&me)?, &[], 0))),
            GroupQuery::Groups => {
                let mut v = Vec::new();
                for r in self.groups.values() {
                    v.push(summary(&r.open()?));
                }
                Ok(GroupView::Groups(v))
            }
            GroupQuery::Communities => {
                let mut joined = BTreeMap::new();
                for r in self.groups.values() {
                    let g = summary(&r.open()?);
                    joined.insert(g.conversation_id, g.name);
                }
                Ok(GroupView::Communities(self.community_views(&me, &joined)))
            }
            GroupQuery::Notices { conversation_id } => Ok(GroupView::Notices(
                self.group_notices
                    .get(&h(&conversation_id))
                    .cloned()
                    .unwrap_or_default(),
            )),
            GroupQuery::RecentChanges { conversation_id } => {
                let conv = h(&conversation_id);
                let mut all: Vec<Notice> = (self.group_notices.get(&conv).into_iter().flatten())
                    .chain(self.group_member_log.get(&conv).into_iter().flatten())
                    .cloned()
                    .collect();
                all.sort_by_key(|n| n.at_ms);
                Ok(GroupView::Notices(all))
            }
            GroupQuery::Group { conversation_id } => {
                let g = self.group_state(&conversation_id)?;
                let moderation = g.moderation();
                let mut people: Vec<MemberView> = g
                    .membership
                    .iter()
                    .filter(|mem| mem.principal.kind == super::PRINCIPAL_ACCOUNT)
                    .map(|mem| {
                        let account = h(&mem.principal.id);
                        let allowed = |s: Setting| self.group_setting_allowed(&g, &me, &s);
                        let admin = |admin| Setting::Admin {
                            account: account.clone(),
                            admin,
                        };
                        MemberView {
                            can_make_admin: allowed(admin(true)),
                            can_remove_admin: allowed(admin(false)),
                            admin: room::admins(&g).contains(&account),
                            owner: g.governance.principals.contains(&mem.principal),
                            title: room::title(&g, &account),
                            rights: room::admin_rights(&g, &account),
                            can_give: room::AdminRight::ALL
                                .into_iter()
                                .filter(|r| {
                                    let probe = Setting::AdminRights {
                                        account: account.clone(),
                                        rights: vec![*r],
                                        title: "\u{1}".into(),
                                    };
                                    allowed(probe)
                                })
                                .collect(),
                            can_make_owner: !g.governance.principals.contains(&mem.principal)
                                && allowed(Setting::Successor {
                                    account: account.clone(),
                                }),
                            can_remove_owner: allowed(Setting::RemoveOwner {
                                account: account.clone(),
                            }),
                            can_block: allowed(Setting::Ban {
                                account: account.clone(),
                                banned: true,
                                until: None,
                            }),
                            paused_until: moderation.timeout(&mem.principal).map(|t| t.until),
                            limits: (moderation.restriction(&mem.principal))
                                .map(|x| x.limits.iter().copied().collect())
                                .unwrap_or_default(),
                            limits_until: (moderation.restriction(&mem.principal))
                                .and_then(|x| x.until),
                            can_limit: allowed(Setting::Limits {
                                account: account.clone(),
                                limits: super::moderation::Limit::ALL.to_vec(),
                                until: Some(1),
                            }),
                            can_pause: allowed(Setting::Timeout {
                                account: account.clone(),
                                until: Some(1),
                            }),
                            account,
                            roles: mem
                                .role_ids
                                .iter()
                                .filter_map(|r| g.role_definitions.iter().find(|d| &d.id == r))
                                .map(|d| d.display_name.clone())
                                .collect(),
                            status: "member",
                            display: None,
                            you: false,
                        }
                    })
                    .collect();
                people.extend(
                    invited(&h(&conversation_id))
                        .into_iter()
                        .map(|i| MemberView {
                            account: i.peer_account.clone(),
                            roles: vec![],
                            status: "invited",
                            display: None,
                            you: false,
                            can_make_admin: false,
                            can_remove_admin: false,
                            admin: false,
                            owner: false,
                            title: None,
                            rights: vec![],
                            can_give: vec![],
                            can_make_owner: false,
                            can_remove_owner: false,
                            can_block: false,
                            paused_until: None,
                            can_pause: false,
                            limits: vec![],
                            limits_until: None,
                            can_limit: false,
                        }),
                );
                for p in &mut people {
                    p.you = you(&p.account);
                    p.display = if p.you {
                        None
                    } else {
                        self.group_contact_name(&p.account)
                    };
                }
                let conv = h(&conversation_id);
                let mut former: Vec<FormerView> = vec![];
                let seen = self
                    .group_msgs
                    .get(&conv)
                    .into_iter()
                    .flatten()
                    .map(|m| m.sender_account.clone())
                    .chain(
                        self.group_notices
                            .get(&conv)
                            .into_iter()
                            .flatten()
                            .map(|n| n.by_account.clone()),
                    )
                    .chain(
                        (self.group_member_log.get(&conv).into_iter().flatten())
                            .flat_map(|n| &n.changes)
                            .map(|c| format!("{}{}", c.from, c.to)),
                    )
                    .chain(
                        (self.group_notices.get(&conv).into_iter().flatten())
                            .flat_map(|n| &n.changes)
                            .filter(|c| c.field.starts_with("person_"))
                            .map(|c| c.to.clone()),
                    );
                for a in seen {
                    if people.iter().any(|p| p.account == a)
                        || former.iter().any(|f| f.account == a)
                    {
                        continue;
                    }
                    let y = you(&a);
                    former.push(FormerView {
                        display: if y { None } else { self.group_contact_name(&a) },
                        account: a,
                        you: y,
                    });
                }
                let admits = g
                    .capabilities_of(&Principal::account(un(&me)?))
                    .contains(CAP_ADMIT);
                let join_requests = (self.group_invites.values())
                    .filter(|i| {
                        admits
                            && i.dir == InviteDir::Outgoing
                            && i.state == InviteState::Accepted
                            && i.conversation_id == conv
                            && i.intent_id.is_none()
                            && self.group_needs_yes(i, &g)
                    })
                    .map(|i| JoinRequestView {
                        own_device: i.own_device.is_some(),
                        invite_id: i.id.clone(),
                        account: i.peer_account.clone(),
                        display: self.group_contact_name(&i.peer_account),
                        invited_by: i.invited_by.clone().filter(|_| i.via_link.is_none()),
                        invited_by_display: (i.invited_by.as_deref())
                            .filter(|_| i.via_link.is_none())
                            .and_then(|a| self.group_contact_name(a)),
                        link: i.via_link.as_ref().map(|v| v.join_ref.clone()),
                        claimed_name: i.via_link.as_ref().map(|v| v.name.clone()),
                    })
                    .collect();
                Ok(GroupView::Group(Box::new(GroupDetail {
                    own_device: self.group_own_view(&g, &me),
                    invitations: self.group_invitations(&g, admits),
                    links: self.group_link_views(&g, &me),
                    can_make_link: admits
                        && g.capabilities_of(&Principal::account(un(&me)?))
                            .contains("room.invite")
                        && !has_bridge(&g),
                    join_requests,
                    community: self.community_of(&me, &g.conversation_id),
                    summary: summary(&g),
                    agents: vec![], // filled by the engine, which knows the time
                    people,
                    former,
                    can_send: self.group_may_send(&conversation_id)
                        && !self.group_has_revoked_leaf(&conversation_id)
                        && self.group_scope_send_ok(&conversation_id)
                        && !self.group_leaving.contains(&h(&conversation_id)),
                    can_upload: self.group_upload_check(&conversation_id, &un(&me)?).is_ok(),
                    can_post: g
                        .capabilities_of(&Principal::account(un(&me)?))
                        .contains(CAP_POST),
                    description: g.profile.description.clone(),
                    can_manage_profile: g
                        .capabilities_of(&Principal::account(un(&me)?))
                        .contains("room.manage_profile"),
                    can_redact: g
                        .capabilities_of(&Principal::account(un(&me)?))
                        .contains(CAP_MODERATE),
                    delivery: g.queue_home().map(|h| h.url),
                    alerts: self.group_queue_alerts(&conversation_id),
                    can_manage_delivery: g
                        .capabilities_of(&Principal::account(un(&me)?))
                        .contains("room.manage_security_policy"),
                    devices: self.group_dir(&conversation_id).len(),
                    can_manage_roles: g
                        .capabilities_of(&Principal::account(un(&me)?))
                        .contains("room.manage_roles"),
                    can_remove_members: g
                        .capabilities_of(&Principal::account(un(&me)?))
                        .contains("room.remove_member"),
                    can_block: g
                        .capabilities_of(&Principal::account(un(&me)?))
                        .contains(super::moderation::BAN),
                    slow_mode: moderation.slow_mode,
                    can_slow_mode: g
                        .capabilities_of(&Principal::account(un(&me)?))
                        .contains(super::moderation::SLOW_MODE),
                    next_message_ms: self.group_next_message(&g, &un(&me)?, u64::MAX),
                    blocked: (moderation.bans.iter())
                        .map(|b| {
                            let account = h(&b.who.id);
                            BlockedView {
                                display: self.group_contact_name(&account),
                                until: b.until,
                                can_unblock: self.group_setting_allowed(
                                    &g,
                                    &me,
                                    &Setting::Ban {
                                        account: account.clone(),
                                        banned: false,
                                        until: None,
                                    },
                                ),
                                account,
                            }
                        })
                        .collect(),
                    can_create_topics: {
                        let mine = g.capabilities_of(&Principal::account(un(&me)?));
                        mine.contains(crate::room_topics::CREATE_TOPIC) && mine.contains(CAP_POST)
                    },
                    // what `topic_moderator.add` asks, for a topic and a person not yet chosen
                    can_appoint_moderators: {
                        let who = Principal::account(un(&me)?);
                        let ceiling = g.ceiling_of(&who);
                        g.capabilities_of(&who).contains("room.manage_roles")
                            && ceiling.contains(crate::room_topics::MANAGE_TOPICS)
                            && ceiling.contains(CAP_MODERATE)
                    },
                    can_pin: g
                        .capabilities_of(&Principal::account(un(&me)?))
                        .contains(CAP_PIN),
                    leave_needs_successor: others_remain(&g, &Principal::account(un(&me)?))
                        && g.governance.principals == [Principal::account(un(&me)?)],
                    earlier: self.group_history_view(&h(&conversation_id)),
                    protection: ProtectionView {
                        profile: g.policy.security_profile,
                        custom: room::custom(&g),
                        join_rule: g.policy.join_rule,
                        new_device_policy: g.policy.new_device_policy,
                        history_policy: g.policy.history_policy,
                        members_may_invite: room::members_may_invite(&g),
                        members_may_send: room::members_may_send(&g),
                        members_may: room::MemberRight::ALL
                            .into_iter()
                            .filter(|r| room::members_may(&g, *r))
                            .collect(),
                        disappearing_timer: g.policy.disappearing_timer,
                    },
                    automated: self.group_automated_view(&g),
                })))
            }
            GroupQuery::Topics { conversation_id } => {
                Ok(GroupView::Topics(self.group_topics(&conversation_id, &me)))
            }
            GroupQuery::Scope { conversation_id } => {
                #[cfg(feature = "services")]
                let scope = self.group_scope(&conversation_id, &me);
                #[cfg(not(feature = "services"))]
                let scope = {
                    let _ = conversation_id;
                    Vec::new()
                };
                Ok(GroupView::Scope(scope))
            }
            // An accepted one stays listed until the group is here, so the client can say it is still waiting (ADR-0189).
            GroupQuery::Invites => Ok(GroupView::Invites(
                self.group_invites
                    .values()
                    .filter(|i| {
                        i.dir == InviteDir::Incoming
                            && i.own_device.is_none()
                            && (matches!(i.state, InviteState::Offered | InviteState::Accepted)
                                || (i.link.is_some() && i.state == InviteState::Expired))
                    })
                    .cloned()
                    .collect(),
            )),
            // Answered by the engine, which knows the time.
            GroupQuery::LinkPreview { .. } => err("bad_query"),
            GroupQuery::Messages { conversation_id } => {
                let moderator = self
                    .group_state(&conversation_id)
                    .ok()
                    .zip(un(&me).ok())
                    .is_some_and(|(g, a)| {
                        g.capabilities_of(&Principal::account(a))
                            .contains(CAP_MODERATE)
                    });
                let members = self
                    .group_member_accounts(&conversation_id)
                    .unwrap_or_default();
                let room = h(&conversation_id);
                let attachments = self.group_attachments.get(&room);
                let mut out: Vec<GroupMsg> = self
                    .group_msgs
                    .get(&room)
                    .map(|v| {
                        v.iter()
                            .filter(|m| !m.deleted || m.redacted)
                            .cloned()
                            .collect()
                    })
                    .unwrap_or_default();
                let scheduled: std::collections::BTreeSet<&str> = self
                    .ops
                    .values()
                    .filter(|r| r.operation_id.starts_with("sched:"))
                    .filter_map(|r| r.message_id.as_deref())
                    .collect();
                let mine = self
                    .group_state(&conversation_id)
                    .ok()
                    .zip(un(&me).ok())
                    .map(|(g, a)| g.capabilities_of(&Principal::account(a)))
                    .unwrap_or_default();
                if !moderates_no_topic(&mine) {
                    for m in &mut out {
                        m.moderated_here = self
                            .group_sent_topic(&conversation_id, &m.id)
                            .is_some_and(|t| topics::moderates(&mine, &t));
                    }
                }
                for m in &mut out {
                    m.scheduled = scheduled.contains(m.id.as_str());
                    if let Some(a) = attachments.and_then(|attachments| attachments.get(&m.id)) {
                        let files: Vec<AttachRec> = a.files().cloned().collect();
                        m.presentation = a.extension.as_deref().and_then(|x| {
                            let mut shown =
                                crate::flows::presentation_of(x, &files, &m.text, m.deleted)?;
                            // As in a chat: an edit ends the mark (EVENT_MODEL extension rule 6).
                            if m.edited {
                                shown.end_forward();
                            }
                            (shown != Default::default()).then_some(shown)
                        });
                        let views: Vec<_> = files
                            .iter()
                            .enumerate()
                            .filter_map(|(i, f)| crate::flows::attachment_view(i as u32, f, None))
                            .collect();
                        // A WebP the expressive send intent sent without its extension shows as a plain image.
                        m.expressive_fallback = m.outgoing
                            && !a.plain
                            && a.extension.is_none()
                            && views.first().is_some_and(|v| v.media_type == "image/webp");
                        if !views.is_empty() {
                            m.attachment_view = Some((format!("room/{room}/{}", m.id), views));
                        }
                    }
                    // The sender is shown no file; a receiver is shown it until it is opened (ADR-0404).
                    m.view_once_view = m.view_once.map(|media| crate::api::ViewOnceView {
                        media,
                        opened: !m.outgoing && m.attachment_view.is_none(),
                    });
                    if m.view_once.is_some() && m.outgoing {
                        m.attachment_view = None;
                    }
                    if let Some(p) = &m.poll {
                        m.poll_view =
                            Some(p.view(&me, m.sender_account == me || moderator, &members));
                    }
                }
                Ok(GroupView::Messages(out))
            }
        }
    }
}

// ---- group calls (ADR-0293) ------------------------------------------------------------------------------------

/// Calls whose counters a device keeps (oldest dropped first).
const GROUP_CALL_COUNTERS: usize = 64;

/// This device's highest join number and next seq in one group call (`AppState.group_call_counters`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallCounters {
    pub join: u8,
    pub seq: u32,
    pub at_ms: u64,
}

impl AppState {
    fn group_call_resume(&self, call: &mut crate::calls::group_call::GroupCall, id: &[u8; 16]) {
        if let Some(c) = self.group_call_counters.get(&h(id)) {
            call.resume(c.join, c.seq);
        }
    }

    fn group_call_save(
        &mut self,
        call: &crate::calls::group_call::GroupCall,
        id: &[u8; 16],
        now_ms: u64,
    ) {
        let (join, seq) = call.counters();
        if join == 0 && seq == 0 {
            return;
        }
        self.group_call_counters.insert(
            h(id),
            CallCounters {
                join,
                seq,
                at_ms: now_ms,
            },
        );
        while self.group_call_counters.len() > GROUP_CALL_COUNTERS {
            let oldest = self
                .group_call_counters
                .iter()
                .min_by_key(|(_, c)| c.at_ms)
                .map(|(k, _)| k.clone())
                .expect("non-empty");
            self.group_call_counters.remove(&oldest);
        }
    }

    /// The calls that ran when the app was last open (ADR-0383). `calls` holds none yet.
    pub(crate) fn group_calls_reopen(
        &self,
        device: [u8; 16],
        now_ms: u64,
    ) -> crate::calls::group_call::RoomCalls {
        use crate::calls::group_call::RoomCalls;
        let mut calls = RoomCalls::default();
        for (id, mut call) in RoomCalls::reopen(&self.group_calls_open, device, now_ms) {
            self.group_call_resume(&mut call, &id);
            let conv = call.conversation().to_vec();
            calls.insert(&conv, id, call, now_ms);
        }
        calls.prune();
        calls
    }

    /// Whether a restart cut this device's own part in a call short: the others are told at the next start.
    pub(crate) fn group_calls_cut_short(&self) -> bool {
        self.group_calls_open.values().any(|c| c.joined.is_some())
    }

    /// Keep which calls run, so that a restart still knows them (ADR-0383).
    pub(crate) fn group_calls_keep(&mut self, calls: &crate::calls::group_call::RoomCalls) {
        self.group_calls_open = calls.open_calls(GROUP_CALL_COUNTERS);
    }

    /// Say in every call a restart cut short that this device left it.
    pub(crate) fn group_calls_left(&mut self, ctx: &mut GroupCtx<'_>) -> R<GroupReply> {
        let mut rep = GroupReply::default();
        self.group_calls_sync_all(ctx, &mut rep);
        self.carry_outbox_add(&rep, ctx.now_ms / 1000)?;
        Ok(rep)
    }

    /// Send one CallSignal as a Room MLS application message to every other device in the Room, or to `only` one of
    /// them. Not a ConversationEvent: nothing is stored or shown.
    fn group_call_send(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        plain: &[u8],
        only: Option<[u8; 16]>,
        rep: &mut GroupReply,
    ) -> R<()> {
        if crate::flows::registry()
            .check("CallSignal", plain, false)
            .is_err()
        {
            return err("bad_event");
        }
        let gid = self.group_mls_id(conv)?;
        let ct = mls(ctx.engine.encrypt_application(env!(ctx), &gid, plain))?;
        self.group_crypto_save(&*ctx.engine);
        let my_dev = h(ctx.engine.device_id());
        let wire = std::sync::Arc::new(GroupWire::App {
            conversation_id: h(conv),
            ciphertext: h(&ct),
        });
        let only = only.map(|d| h(&d));
        for (d, r) in self.group_dir(conv) {
            if d != my_dev && only.as_ref().is_none_or(|o| *o == d) {
                rep.out.push(Outbound {
                    to: Target::Device {
                        account: un(&r.account)?,
                        device: un(&d)?,
                    },
                    wire: wire.clone(),
                });
            }
        }
        Ok(())
    }

    /// Carry out what a call returned: send its signals into the Room, queue its key changes for the host.
    fn group_call_effects(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        calls: &mut crate::calls::group_call::RoomCalls,
        conv: &[u8],
        id: &[u8; 16],
        effects: Vec<crate::calls::group_call::Effect>,
        rep: &mut GroupReply,
    ) -> R<()> {
        use crate::calls::group_call::{Effect, KeyChange};
        let mut changed = false;
        for e in effects {
            match e {
                Effect::Send(bytes) => self.group_call_send(ctx, conv, &bytes, None, rep)?,
                Effect::SendTo { to, signal } => {
                    self.group_call_send(ctx, conv, &signal, Some(to), rep)?;
                }
                Effect::SendKey { kid, base } => {
                    calls.push_key(conv, *id, KeyChange::Send { kid, base })
                }
                Effect::ReceiveKey { sender, kid, base } => {
                    calls.push_key(conv, *id, KeyChange::Receive { sender, kid, base });
                }
                Effect::ForgetSender(sender) => {
                    changed = true;
                    calls.push_key(conv, *id, KeyChange::Forget { sender });
                }
                Effect::Description {
                    from,
                    kind,
                    description,
                } => calls.push_key(
                    conv,
                    *id,
                    KeyChange::Description {
                        sender: from,
                        kind,
                        description,
                    },
                ),
                Effect::ForwardGrant { from, grant } => {
                    calls.push_key(conv, *id, KeyChange::forward(from, grant));
                }
                Effect::Dropped(why) => rep.events.push(GroupEvent::Dropped(why)),
            }
        }
        if let Some(call) = calls.get_mut(conv, id) {
            self.group_call_save(call, id, ctx.now_ms);
        }
        if changed {
            rep.events.push(GroupEvent::CallChanged {
                conversation_id: conv.to_vec(),
                call_id: id.to_vec(),
            });
        }
        Ok(())
    }

    fn group_call_devices(&self, conv: &[u8]) -> BTreeSet<[u8; 16]> {
        self.group_dir(conv)
            .into_keys()
            .filter_map(|d| un(&d).ok()?.try_into().ok())
            .collect()
    }

    /// Bring every call in this Room up to the Room's MLS epoch and device list (ADR-0293 rule 5).
    fn group_calls_sync_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        calls: &mut crate::calls::group_call::RoomCalls,
        conv: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let ids = calls.in_room(conv);
        if ids.is_empty() {
            return Ok(());
        }
        let Ok(gid) = self.group_mls_id(conv) else {
            // No longer in the Room: leave every call in it without a word (nothing can be sent).
            for id in ids {
                if let Some(call) = calls.get_mut(conv, &id) {
                    let _ = call.leave();
                    for d in call.devices().copied().collect::<Vec<_>>() {
                        calls.push_key(
                            conv,
                            id,
                            crate::calls::group_call::KeyChange::Forget { sender: d },
                        );
                    }
                }
            }
            calls.forget_room(conv);
            return Ok(());
        };
        let epoch = mls(ctx.engine.epoch(&gid))?;
        let dir = self.group_call_devices(conv);
        for id in ids {
            let mut effects = Vec::new();
            if let Some(call) = calls.get_mut(conv, &id) {
                let gone: Vec<[u8; 16]> = call
                    .devices()
                    .filter(|d| !dir.contains(*d))
                    .copied()
                    .collect();
                for d in gone {
                    effects.extend(call.device_removed(d, &mut *ctx.rng));
                }
                effects.extend(call.epoch_changed(epoch, &mut *ctx.rng));
                effects.extend(call.left_by_restart());
                call.room_devices(dir.clone(), ctx.now_ms);
                effects.extend(call.tick(ctx.now_ms));
            }
            self.group_call_effects(ctx, calls, conv, &id, effects, rep)?;
        }
        calls.prune();
        Ok(())
    }

    /// Note which device's Commit moved this Room's calls to the current epoch (see `GroupCall::committed_by`).
    fn group_calls_committed(&mut self, ctx: &mut GroupCtx<'_>, conv: &[u8], committer: &[u8]) {
        let (Ok(committer), Ok(gid)) = (dev16(committer), self.group_mls_id(conv)) else {
            return;
        };
        let Ok(epoch) = ctx.engine.epoch(&gid) else {
            return;
        };
        let Some(calls) = ctx.calls.as_deref_mut() else {
            return;
        };
        for id in calls.in_room(conv) {
            if let Some(call) = calls.get_mut(conv, &id) {
                call.committed_by(committer, epoch);
            }
        }
    }

    fn group_calls_sync(&mut self, ctx: &mut GroupCtx<'_>, conv: &[u8], rep: &mut GroupReply) {
        let Some(calls) = ctx.calls.take() else {
            return;
        };
        // A failure to send a rekey leaves the old keys; the next tick tries again.
        let _ = self.group_calls_sync_in(ctx, calls, conv, rep);
        ctx.calls = Some(calls);
    }

    fn group_calls_sync_all(&mut self, ctx: &mut GroupCtx<'_>, rep: &mut GroupReply) {
        let Some(calls) = ctx.calls.take() else {
            return;
        };
        for conv in calls.rooms() {
            let _ = self.group_calls_sync_in(ctx, calls, &conv, rep);
        }
        ctx.calls = Some(calls);
    }

    /// A CallSignal opened from this Room's MLS (`sender` and `epoch` come from MLS, ADR-0293 wire freeze).
    #[allow(clippy::too_many_arguments)]
    fn group_call_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        sender: &[u8],
        epoch: u64,
        plain: &[u8],
        may_start: bool,
        rep: &mut GroupReply,
    ) -> R<()> {
        use crate::calls::group_call::GroupCall;
        let Some(calls) = ctx.calls.take() else {
            rep.events.push(GroupEvent::Dropped("unsupported_event"));
            return Ok(());
        };
        let res = (|| {
            let (Some((id, starts)), Ok(sender)) = (
                crate::calls::group_call::peek(plain),
                <[u8; 16]>::try_from(sender),
            ) else {
                rep.events.push(GroupEvent::Dropped("malformed"));
                return Ok(());
            };
            self.group_calls_sync_in(ctx, calls, conv, rep)?;
            if calls.get_mut(conv, &id).is_none() {
                // A call this device has not seen: only a join may start it, and only from a member who may start calls.
                if !starts {
                    rep.events.push(GroupEvent::Dropped("unknown_call"));
                    return Ok(());
                }
                if !may_start {
                    rep.events
                        .push(GroupEvent::Dropped("sender_not_authorized"));
                    return Ok(());
                }
                let mut call =
                    GroupCall::observe(id, conv.to_vec(), dev16(ctx.engine.device_id())?, epoch);
                self.group_call_resume(&mut call, &id);
                calls.insert(conv, id, call, ctx.now_ms);
            }
            // Follow a forwarding grant only from this account's own device or an accepted contact's (ADR-0305
            // "Whose forwarder", call review C-2): the same test as for direct candidates.
            let own = h(&ctx.my_account);
            let may_host = self
                .call_contacts(&own, &self.group_call_accounts(conv, &[sender]))
                .first()
                .copied()
                .unwrap_or(false);
            let call = calls.get_mut(conv, &id).expect("present");
            call.set_may_host(sender, may_host);
            let before = call.participants();
            let effects = call.receive(sender, epoch, plain, ctx.now_ms, &mut *ctx.rng);
            let roster_changed = call.participants() != before;
            self.group_call_effects(ctx, calls, conv, &id, effects, rep)?;
            // A device that joins this call has left any other call of the Room, also when it did not say so: one
            // member cannot fill the Room with calls (ADR-0383 decision 6).
            if starts && roster_changed {
                for other in calls.others_with(conv, sender, id) {
                    let Some(call) = calls.get_mut(conv, &other) else {
                        continue;
                    };
                    let effects = call.device_removed(sender, &mut *ctx.rng);
                    self.group_call_effects(ctx, calls, conv, &other, effects, rep)?;
                }
            }
            if roster_changed {
                rep.events.push(GroupEvent::CallChanged {
                    conversation_id: conv.to_vec(),
                    call_id: id.to_vec(),
                });
            }
            calls.prune();
            Ok(())
        })();
        ctx.calls = Some(calls);
        res
    }

    fn group_call_join(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        call_id: Option<[u8; 16]>,
        media_flags: Option<u8>,
        rep: &mut GroupReply,
    ) -> R<()> {
        use crate::calls::group_call::GroupCall;
        let Some(calls) = ctx.calls.take() else {
            return err("unsupported");
        };
        let res = (|| {
            let g = self.group_state(conv)?;
            let me = Principal::account(ctx.my_account.clone());
            self.group_calls_sync_in(ctx, calls, conv, rep)?;
            let id = match call_id {
                Some(id) if calls.get_mut(conv, &id).is_some() => id,
                Some(_) => return err("unknown_call"),
                None => {
                    if !room::may_start_call(&g, &me) {
                        return err("not_authorized");
                    }
                    let id = dev16(&rand16(&mut *ctx.rng))?;
                    let gid = self.group_mls_id(conv)?;
                    let epoch = mls(ctx.engine.epoch(&gid))?;
                    let mut call = GroupCall::observe(
                        id,
                        conv.to_vec(),
                        dev16(ctx.engine.device_id())?,
                        epoch,
                    );
                    self.group_call_resume(&mut call, &id);
                    call.room_devices(self.group_call_devices(conv), ctx.now_ms);
                    calls.insert(conv, id, call, ctx.now_ms);
                    id
                }
            };
            let call = calls.get_mut(conv, &id).expect("present");
            let effects = call
                .join(media_flags, &mut *ctx.rng)
                .map_err(|_| GroupError("call_join_refused"))?;
            call.heard(ctx.now_ms);
            self.group_call_effects(ctx, calls, conv, &id, effects, rep)?;
            rep.events.push(GroupEvent::CallChanged {
                conversation_id: conv.to_vec(),
                call_id: id.to_vec(),
            });
            // One call at a time in a Room (ADR-0383 decision 6).
            for other in calls.others_with(conv, dev16(ctx.engine.device_id())?, id) {
                self.group_call_leave_in(ctx, calls, conv, &other, rep)?;
            }
            Ok(())
        })();
        ctx.calls = Some(calls);
        res
    }

    fn group_call_leave(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        id: &[u8; 16],
        rep: &mut GroupReply,
    ) -> R<()> {
        let Some(calls) = ctx.calls.take() else {
            return err("unsupported");
        };
        let res = self.group_call_leave_in(ctx, calls, conv, id, rep);
        ctx.calls = Some(calls);
        res
    }

    fn group_call_leave_in(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        calls: &mut crate::calls::group_call::RoomCalls,
        conv: &[u8],
        id: &[u8; 16],
        rep: &mut GroupReply,
    ) -> R<()> {
        let Some(call) = calls.get_mut(conv, id) else {
            return err("unknown_call");
        };
        if !call.joined() {
            return Ok(());
        }
        let effects = call.leave();
        self.group_call_effects(ctx, calls, conv, id, effects, rep)?;
        rep.events.push(GroupEvent::CallChanged {
            conversation_id: conv.to_vec(),
            call_id: id.to_vec(),
        });
        calls.prune();
        Ok(())
    }
}

impl AppState {
    #[allow(clippy::too_many_arguments)]
    fn group_call_describe(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        id: &[u8; 16],
        to: [u8; 16],
        kind: u8,
        description: &[u8],
        rep: &mut GroupReply,
    ) -> R<()> {
        let Some(calls) = ctx.calls.take() else {
            return err("unsupported");
        };
        let res = (|| {
            let Some(call) = calls.get_mut(conv, id) else {
                return err("unknown_call");
            };
            let effects = call
                .describe(to, kind, description, &mut *ctx.rng)
                .map_err(|_| GroupError("call_describe_refused"))?;
            self.group_call_effects(ctx, calls, conv, id, effects, rep)
        })();
        ctx.calls = Some(calls);
        res
    }
}

impl AppState {
    fn group_call_forward(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        conv: &[u8],
        id: &[u8; 16],
        to: [u8; 16],
        grant: &crate::calls::forward_grant::ForwardGrant,
        rep: &mut GroupReply,
    ) -> R<()> {
        // A host seats only its own devices and accepted contacts' (ADR-0305 "Whose forwarder", call review C-2): a
        // stranger would refuse the grant anyway, and would learn the host's Home and the roster's devices from it.
        let own = h(&ctx.my_account);
        let mut seated = vec![to];
        seated.extend(grant.roster.iter().map(|(_, p)| p.device));
        let me = dev16(ctx.engine.device_id())?;
        seated.retain(|d| *d != me);
        if !self
            .call_contacts(&own, &self.group_call_accounts(conv, &seated))
            .iter()
            .all(|c| *c)
        {
            return err("recipient_not_a_contact");
        }
        let Some(calls) = ctx.calls.take() else {
            return err("unsupported");
        };
        let res = (|| {
            let Some(call) = calls.get_mut(conv, id) else {
                return err("unknown_call");
            };
            let effects = call
                .forward(to, grant, &mut *ctx.rng)
                .map_err(|_| GroupError("call_forward_refused"))?;
            self.group_call_effects(ctx, calls, conv, id, effects, rep)
        })();
        ctx.calls = Some(calls);
        res
    }
}

fn dev16(x: &[u8]) -> R<[u8; 16]> {
    x.try_into().map_err(|_| GroupError("bad_event"))
}

#[cfg(test)]
mod roster_check_tests {
    use super::super::mls::{CommitInfo, Endpoint};
    use super::*;

    fn intent(operation: u64, account: u8) -> Intent {
        Intent {
            conversation_id: vec![9; 32],
            previous_state_hash: vec![0; 32],
            previous_state_version: 1,
            intent_id: vec![1; 16],
            operation,
            reducing: true,
            args: target_args(&Principal::account(vec![account; 32]), &[2; 16]),
            authorization_kind: 1,
            acs_head_hash: None,
            has_space_intent: false,
            join_ref: None,
        }
    }

    fn info(added: Vec<Endpoint>, removed: Vec<Vec<u8>>) -> CommitInfo {
        CommitInfo {
            from_epoch: 1,
            resulting_epoch: 2,
            committer: vec![0xa1; 16],
            added,
            removed,
            committer_leaf: None,
        }
    }

    /// AI crypto review area 6, F6-1: a removal or a leave must remove every leaf this device holds for the account
    /// and no other, and an admission must add only devices a head of the admitted account proves.
    #[test]
    fn a_membership_commit_must_move_exactly_the_named_accounts_leaves() {
        let conv = [9u8; 32];
        let mut app = AppState::default();
        for d in [0xb1u8, 0xb2] {
            app.group_register(&conv, &[d; 16], &[2; 32], &[d; 32]);
        }
        app.group_register(&conv, &[0xc1; 16], &[3; 32], &[0xc1; 32]);
        let (b1, b2, c1) = (vec![0xb1; 16], vec![0xb2; 16], vec![0xc1; 16]);
        for opn in [op::MEMBER_REMOVE, op::MEMBER_LEAVE] {
            let i = intent(opn, 2);
            let ok = |ci: &CommitInfo| app.group_commit_roster_matches(&conv, &i, ci).unwrap();
            assert!(ok(&info(vec![], vec![b2.clone(), b1.clone()])));
            assert!(
                !ok(&info(vec![], vec![b1.clone()])),
                "a leaf of the removed account stays"
            );
            assert!(
                !ok(&info(vec![], vec![b1.clone(), b2.clone(), c1.clone()])),
                "another account's leaf goes"
            );
            assert!(!ok(&info(vec![], vec![c1.clone()])));
        }
        // nobody's leaves for an account this device knows no devices of
        assert!(
            !app.group_commit_roster_matches(
                &conv,
                &intent(op::MEMBER_REMOVE, 4),
                &info(vec![], vec![])
            )
            .unwrap()
        );
        // an admission whose added leaf no head of the admitted account proves
        let ghost = Endpoint {
            device: vec![0xc9; 16],
            signature_key: vec![1; 32],
            attestation: vec![],
        };
        assert!(
            !app.group_commit_roster_matches(
                &conv,
                &intent(op::MEMBER_ADMIT, 5),
                &info(vec![ghost], vec![])
            )
            .unwrap()
        );
    }
}

#[cfg(test)]
mod leaf_limit_tests {
    use super::{adds_fit, leaves_fit, product_leaf_cap};
    use crate::crypto::rng::insecure_test_rng::InsecureTestRng;
    use crate::groups::fake::FakeGroupCrypto;
    use crate::groups::migration::{
        CLASSICAL_GROUP_PROFILE, HYBRID_PQ_DRAFT_GROUP_PROFILE, HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE,
    };
    use crate::groups::mls::{CryptoEnv, GroupCrypto};

    const GID: &[u8] = &[3; 24];

    /// A group of `leaves` devices on `profile`, as the creator's engine holds it.
    fn group(profile: u64, leaves: usize) -> FakeGroupCrypto {
        let mut rng = InsecureTestRng::from_label(b"leaf-limit");
        let mut env = CryptoEnv {
            rng: &mut rng,
            now_ms: 0,
        };
        let mut a = FakeGroupCrypto::new(&[0; 16]);
        a.create_group_for(&mut env, GID, &[1; 32], profile)
            .unwrap();
        let kps: Vec<Vec<u8>> = (1..leaves)
            .map(|i| {
                let id = [
                    (i >> 8) as u8,
                    i as u8,
                    7,
                    7,
                    7,
                    7,
                    7,
                    7,
                    7,
                    7,
                    7,
                    7,
                    7,
                    7,
                    7,
                    7,
                ];
                FakeGroupCrypto::new(&id)
                    .key_package_for(&mut env, profile)
                    .unwrap()
                    .bytes
            })
            .collect();
        if !kps.is_empty() {
            a.add_commit(&mut env, GID, &kps).unwrap();
            a.merge_pending(GID).unwrap();
        }
        assert_eq!(a.members(GID).unwrap().len(), leaves);
        a
    }

    #[test]
    fn a_profile_3_group_admits_up_to_256_leaves_and_no_more() {
        let g = group(HYBRID_PQ_DRAFT_GROUP_PROFILE, 250);
        assert!(leaves_fit(&g, GID, 6, None).unwrap(), "exactly 256");
        assert!(!leaves_fit(&g, GID, 7, None).unwrap(), "257 is refused");
        assert!(
            !leaves_fit(&g, GID, 7, Some(512)).unwrap(),
            "a product cap never lifts the profile's limit"
        );
        let full = group(HYBRID_PQ_DRAFT_GROUP_PROFILE, 256);
        assert!(!leaves_fit(&full, GID, 1, None).unwrap());
        assert!(leaves_fit(&full, GID, 0, None).unwrap());
    }

    /// ADR-0324: a profile-4 group takes 2,000 leaves by the registry, this device admits only up to its product cap
    /// (512 with larger Rooms and 256 without, ADR-0369 "Size"), and no Commit adds more than 16.
    #[test]
    fn a_profile_4_group_admits_to_the_product_cap_and_16_adds_at_a_time() {
        assert_eq!(product_leaf_cap(false, false), 256);
        assert_eq!(product_leaf_cap(false, true), 256);
        assert_eq!(product_leaf_cap(true, false), 512);
        assert_eq!(product_leaf_cap(true, true), 2000);
        for (large, limit) in [(false, 256), (true, 512)] {
            let g = group(HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE, limit - 6);
            let cap = Some(product_leaf_cap(large, false));
            assert!(leaves_fit(&g, GID, 6, cap).unwrap(), "exactly the cap");
            assert!(
                !leaves_fit(&g, GID, 7, cap).unwrap(),
                "one more by this device"
            );
        }
        let g = group(HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE, 250);
        assert!(
            leaves_fit(&g, GID, 1750, None).unwrap(),
            "a receiver reads 2,000"
        );
        assert!(!leaves_fit(&g, GID, 1751, None).unwrap());
        assert!(adds_fit(&g, GID, 16).unwrap());
        assert!(!adds_fit(&g, GID, 17).unwrap());
        let p3 = group(HYBRID_PQ_DRAFT_GROUP_PROFILE, 2);
        assert!(
            adds_fit(&p3, GID, 17).unwrap(),
            "profile 3 keeps no add limit"
        );
    }

    #[test]
    fn the_classical_profile_sets_no_leaf_limit_of_its_own() {
        let g = group(CLASSICAL_GROUP_PROFILE, 256);
        assert!(leaves_fit(&g, GID, 100, None).unwrap());
        assert!(adds_fit(&g, GID, 100).unwrap());
    }
}
