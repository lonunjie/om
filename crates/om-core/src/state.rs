// SPDX-License-Identifier: MPL-2.0
//! Per-profile Core state and its persistence. A profile persists as two opaque records in that profile's
//! encrypted store: `device` (deterministic CBOR: keys, sessions, ledger, relationship pins) and `app`
//! (versioned JSON: conversations, invites, operation log, network outbox). Nothing here is ever shared
//! between profiles, and there is no identifier linking two profiles (ADR-0148).

pub use crate::flows::preferences::Preferences;

use crate::api::{DeliveryState, OperationId, OutcomeClass};
use crate::crypto::cbor::{self, V};
use crate::crypto::store::Device;
use crate::host::{CoreError, NetCall, Record, Write};
use crate::relayset::Lineage;
use crate::route::{RelayEntry, RelaySet};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// The ratchet, ledger and conversation state share one record so a single key/value write
/// keeps them atomic. Local pack activation independently writes its own record.
pub const REC_STATE: &str = "state";
pub(crate) const REC_EXPRESSIVE_PACKS: &str = "expressive-packs";
pub const APP_VERSION: u32 = 5;

pub type Hex = String;

/// Secret text persisted in the encrypted profile record. The wrapper preserves the string representation,
/// redacts debug output and zeroizes its owned allocation on drop.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SecretHex(String);

impl From<String> for SecretHex {
    fn from(s: String) -> Self {
        SecretHex(s)
    }
}

impl core::ops::Deref for SecretHex {
    type Target = str;
    fn deref(&self) -> &str {
        &self.0
    }
}

impl core::fmt::Debug for SecretHex {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("SecretHex(<redacted>)")
    }
}

impl zeroize::Zeroize for SecretHex {
    fn zeroize(&mut self) {
        self.0.zeroize();
    }
}

impl Drop for SecretHex {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(self);
    }
}

/// A replacement recovery key that is shown but not yet confirmed saved (ADR-0205). Nothing of it is in force: the account's
/// recovery policy, the kit and the record change only when the person confirms the key is stored. Dropped on confirmation, on
/// a newer replacement and on any failure.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingRecovery {
    pub key_operation_id: OperationId,
    /// The verified head captured by the sheet.
    #[serde(default)]
    pub parent: Hex,
    #[serde(default)]
    pub parent_epoch: Option<u64>,
    #[serde(default)]
    pub controllers: Vec<Hex>,
    #[serde(default)]
    pub required_votes: usize,
    #[serde(default)]
    pub child_hash: Hex,
    /// The `RecoveryPolicy` body the new root's method key belongs to (epoch one above the current one).
    pub policy: Hex,
    /// The storage pool's key sealed to the new root (ADR-0419), put in place when the key is confirmed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pool_slot: Option<crate::flows::pool::SlotRec>,
    /// The type-38 bytes of the kit for the new root, when the account has a recovery place.
    pub kit: Option<SecretHex>,
    /// The new safety code comes with a second code (ADR-0443); its key is in `kit`.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub relationship_code: bool,
    /// The person confirmed the new code is stored; it still needs another main device's vote (ADR-0227 section 2).
    #[cfg(feature = "recovery-replace-quorum")]
    #[serde(default)]
    pub custody_confirmed: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryKeyRec {
    pub key_operation_id: OperationId,
    pub groups: Vec<SecretHex>,
    /// The key sheet text (sheet form, ADR-0200) shown with the key when this Home gave a recovery place; absent
    /// otherwise. Shown once, dropped with the key when it is confirmed saved.
    #[serde(default)]
    pub sheet: Option<SecretHex>,
    /// The second written code of the same pair (ADR-0230), when one was made.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relationship_sheet: Option<SecretHex>,
    /// The safety code is confirmed saved; a pair is in force only after both are (ADR-0443).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub safety_confirmed: bool,
}

/// A sealed contact list as it was read from a store: what a second code may open, and what its use depends on.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealedListRec {
    /// The `recovery_scope_id` of the store it was read from (bound into the layer's associated data).
    pub scope: Hex,
    pub record_generation: u64,
    /// The account head its record named.
    pub head_hash: Hex,
    pub layer: SecretHex,
}

/// Contacts of a recovered account that are still sealed, kept until the second code is typed (ADR-0443).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LockedContacts {
    /// The safety-code sheet that was entered: a second code must belong to it.
    pub sheet: SheetBindingRec,
    pub lists: Vec<SealedListRec>,
    /// The recovery notice for contacts, sent once their routes can be read.
    pub notice: Option<Hex>,
    /// The hash of the recovery successor the contacts are offered.
    pub successor: Hex,
}

/// What a second code must share with the safety-code sheet it belongs to (ADR-0230 section 2).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SheetBindingRec {
    pub place: JoinPlace,
    pub checkpoint: CheckpointRec,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InviteRec {
    pub operation_id: OperationId,
    pub invite_id: Hex,
    pub link: String,
    pub expires_at: u64,
    pub mailbox: Hex,
    /// HPKE private key seed for the request key. Single-purpose; dies with the invite.
    pub request_seed: SecretHex,
    pub request_digest: Hex,
    /// Public key of this invite's intro identity (the signer is re-derived from the profile's `intro_root`).
    #[serde(default)]
    pub intro_pk: Hex,
    /// The introduction service the link and the descriptor name (the inviter's own Home); absent on an invite made
    /// before introduction services existed, which is then polled as a plain mailbox.
    #[serde(default)]
    pub intro_service: Option<String>,
    pub revoked: bool,
    pub used: bool,
    /// Until when (ms) the first request on this invite is accepted without asking (ADR-0361); 0 when it is not.
    #[serde(default)]
    pub auto_accept_until_ms: u64,
    /// A published address (ADR-0290): `name@domain`. The record is then reusable: `invite_id` and `mailbox` are the
    /// address's descriptor id (which names the introduction service) and requests arrive on rotating tickets.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    /// A group link this device answers (ADR-0373), by its `join_ref`. Reusable like an address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_link: Option<Hex>,
    /// The record behind this person's shared contact card (ADR-0401): reusable, rotating tickets, no address.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub card: bool,
    /// The current ticket of a published address (same first 8 bytes as `invite_id`); absent for an invite.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ticket_id: Option<Hex>,
    /// The ticket before it, still accepted until it expires at the Home.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_ticket: Option<Hex>,
    /// Requests admitted on the current ticket, and when it was opened (both drive rotation).
    #[serde(default)]
    pub ticket_uses: u32,
    #[serde(default)]
    pub ticket_opened_ms: u64,
    /// A published address's request key before the current one (ADR-0308). A new key comes with each new ticket; the
    /// previous one opens only requests on the previous ticket, and is wiped when that ticket ends.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_request_seed: Option<SecretHex>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous_request_digest: Option<Hex>,
    /// When the previous ticket ends (ms); 0 when there is none, or for a record made before ADR-0308.
    #[serde(default)]
    pub previous_expires_at: u64,
}

impl InviteRec {
    /// Many requests come through it, on rotating tickets: a published address, a group link or a contact card.
    pub fn reusable(&self) -> bool {
        self.address.is_some() || self.group_link.is_some() || self.card
    }

    /// The ticket ids a request may carry: the invite's own id, or a published address's current and previous ticket.
    pub fn accepts_ticket(&self, ticket: &str) -> bool {
        match &self.ticket_id {
            None => self.invite_id == ticket,
            Some(t) => t == ticket || self.previous_ticket.as_deref() == Some(ticket),
        }
    }

    /// The request key (private seed and digest) that a request on `ticket` was sealed to: the previous ticket's own
    /// key where it has one (ADR-0308), otherwise the current key (an invite, the current ticket, or a previous ticket
    /// opened before ADR-0308, which shared the key).
    pub fn request_key_for(&self, ticket: &str) -> Option<(&SecretHex, &Hex)> {
        if !self.accepts_ticket(ticket) {
            return None;
        }
        let previous = self.ticket_id.is_some() && self.ticket_id.as_deref() != Some(ticket);
        match (
            previous,
            &self.previous_request_seed,
            &self.previous_request_digest,
        ) {
            (true, Some(seed), Some(digest)) => Some((seed, digest)),
            _ => Some((&self.request_seed, &self.request_digest)),
        }
    }
}

/// An address the person looked up and has not yet written to (ADR-0290). Everything needed to send the request was
/// verified when the lookup finished; the person sees the result, with its warnings, before anything is sent.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AddressLookupRec {
    pub address: String,
    pub label: String,
    pub intro_pk: Hex,
    pub request_key: Hex,
    pub ticket_id: Hex,
    pub payload_limit: u64,
    pub intro_service: String,
    pub expires_at_s: u64,
    pub found_at_ms: u64,
    /// The address was pinned to another intro key (an earlier contact through it): it may have a new holder.
    pub key_changed: bool,
    /// A pinned address with the same confusable skeleton, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub looks_like: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntroRec {
    pub request_id: String,
    pub invite_operation_id: OperationId,
    pub person_id: String,
    /// The requester's self-chosen label (descriptor `subject_hint`): unverified, never an identity.
    pub display_name: String,
    /// The requester's intro public key. There is deliberately no account material here (ADR-0181).
    pub peer_intro_pk: Hex,
    /// Where the requester receives (MessageRequestPayload `reply_route`).
    pub peer_route: RelayEntry,
    /// The requester's request-scoped bootstrap delivery key (MessageRequestPayload `reply_delivery_key`).
    pub reply_key: PubKey,
    /// The digest of the request key this request was sealed to, which the Accept's binding names (ADR-0308). Absent
    /// for a request kept from before ADR-0308: the invite's own key then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_digest: Option<Hex>,
    /// The 1:1 chat with the contact whose signed introduction came with this request (ADR-0435).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub introduced_by: Option<String>,
    /// Blocked while pending (ADR-0362): kept until it would expire, so that unblocking can bring it back. It cannot be
    /// accepted meanwhile, and nothing was ever sent about it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub blocked: bool,
}

/// Public half of a sealed-delivery key (`DeliveryKeyMaterial`), as hex.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PubKey {
    pub key_id: Hex,
    pub public_key: Hex,
    pub route_binding: Hex,
    pub expires_at: u64,
}

/// A key we receive on: the private seed lives only in this profile's encrypted state.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryKeyRec {
    pub public: PubKey,
    pub seed: SecretHex,
}

impl core::fmt::Debug for DeliveryKeyRec {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "DeliveryKeyRec({}, <redacted>)", self.public.key_id)
    }
}

/// The key we seal to for this peer. `bootstrap` keys are request-scoped (usable for the one Hello only).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerDelivery {
    pub public: PubKey,
    pub bootstrap: bool,
}

/// Request-scoped bootstrap key we generated for a MessageRequest (ADR-0144/0146/0147).
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapRec {
    pub key: DeliveryKeyRec,
    /// Fingerprints of distinct wrappers ever admitted for this request (at most `MAX_BOOTSTRAP_CANDIDATES`).
    pub candidates: Vec<Hex>,
}

impl core::fmt::Debug for BootstrapRec {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        write!(f, "BootstrapRec({:?})", self.key)
    }
}

/// ADR-0143 replay states. A stale-head wrapper can remain durably `Reserved` until K7 refresh (ADR-0144).
/// Acceptance of the inner envelope and `Complete` are committed together.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReplayState {
    Reserved,
    Complete,
    Rejected,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayRec {
    pub fingerprint: Hex,
    pub state: ReplayState,
    /// Wrapper `expires_at` (seconds); the record is collected after this plus the skew.
    pub expires_at: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RelState {
    /// We are the inviter and are setting up the session (fetching the peer's key material, sending Hello).
    Establishing,
    /// We are the invitee: the request is sent, the inviter has not yet accepted (no session exists).
    AwaitingAcceptance,
    /// The request was accepted but the two `IntroIdentityBinding`s have not both verified: no account is known
    /// (inviter side) or the inviter's Hello has not arrived (invitee side). Nothing but binding material moves.
    AcceptedUnbound,
    Active,
    /// Not a chat (ADR-0378): the lane between this account's own devices. It has no contact, no messages and is never
    /// shown; its `multi.siblings` hold the other devices' routes. Everything written for `Active` chats passes it by.
    OwnDevices,
}

/// Intro-identity context of a first contact that is not yet bound (ADR-0181). Dropped once `Active`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingBind {
    /// Our intro public key for this invite.
    pub my_intro_pk: Hex,
    /// The counterpart's intro public key (committed by the link, or signed into the request).
    pub peer_intro_pk: Hex,
    /// Digest of the request key the request was sealed to; both bindings name it.
    pub request_digest: Hex,
    /// After this (wall ms) an unfinished first contact is dropped.
    pub deadline_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Msg {
    pub id: String,
    pub outgoing: bool,
    pub operation_id: Option<OperationId>,
    pub text: String,
    pub sent_at: u64,
    pub delivery: DeliveryState,
    /// The exact encrypted inner envelope, kept until the relay accepts it so a retry never re-runs the ratchet.
    #[serde(default)]
    pub envelope: Option<Hex>,
    /// SHA-256 of the canonical `ConversationEvent` that created this message (EventID equivocation check).
    #[serde(default)]
    pub digest: Hex,
    /// EventClock of the create or the latest accepted edit (epoch-free 1:1 last-writer-wins register).
    #[serde(default)]
    pub clock_ms: u64,
    #[serde(default)]
    pub clock_logical: u32,
    /// Tombstoned by a `message.delete` from the author; never shown, kept so the EventID stays deduplicated.
    #[serde(default)]
    pub deleted: bool,
    /// Canonical event bytes of an outgoing message still waiting for the peer's established delivery key.
    #[serde(default)]
    pub queued_event: Option<Hex>,
    /// Delivery of this message to the other devices of the conversation (the peer's devices besides the first-contact
    /// one, and our own other devices). Empty for a one-device-per-side conversation.
    #[serde(default)]
    pub fan: Vec<Fan>,
    /// Attachments of a `message.create` (outgoing: with the secrets needed to upload and delete them).
    #[serde(default)]
    pub attachments: Vec<AttachRec>,
    /// Canonical bytes (hex) of the create's key-23 extensions map, kept so the presentation is derived from what was
    /// authenticated and re-checked against the message as it currently reads.
    #[serde(default)]
    pub ext: Option<Hex>,
    /// A group relationship-lane event (kinds 15 to 17, ADR-0189): sent and delivered like a message but never shown
    /// in the timeline, and never counted as the last message.
    #[serde(default)]
    pub lane: bool,
    /// Shared conversation context of the message (reply link; see [`Social`]).
    #[serde(default)]
    pub social: Social,
}

/// A 1:1 chat's disappearing timer and the EventClock time of the message or change that set it (ADR-0318).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisappearRec {
    pub secs: u64,
    pub clock_ms: u64,
}

/// What other events say about a message: the message it replies to and the reactions on it. Never part of the canonical create bytes beyond `reply_to`; a view is derived from it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Social {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) retention: Option<crate::api::HistoryRetention>,
    /// What a view-once message holds (ADR-0400); its attachments are emptied once opened here or on a sibling.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) view_once: Option<crate::api::ViewOnceMedia>,
    /// When this device deletes the content, in wall-clock seconds (ADR-0318); 0 for content that does not disappear.
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub(crate) expires_at_s: u64,
    /// The disappearing timer this message implies, in seconds (ADR-0318 rule 3, snapped to an offered timer); 0 when it
    /// carries no `expiry`. Kept apart from `expires_at_s`, which a receipt-time bound can shorten.
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub(crate) timer_s: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) expressive_send: Option<crate::expressive::Pending>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub(crate) inline_assets: Vec<SecretHex>,
    /// `reply_to` of the create: the EventID (hex) of a message in the same conversation (EVENT_MODEL `message.create`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reply_to: Option<Hex>,
    /// One register per (actor, reaction key): the latest `reaction.set` by `(EventClock)` wins, a removal is kept as a
    /// tombstone so a late older add cannot revive it (EVENT_MODEL `reaction.set`; 1:1 has one epoch, so clock order alone).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub reactions: Vec<ReactionRec>,
    /// An accepted `message.edit` replaced the text (EVENT_MODEL: the "edited" marker).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub edited: bool,
    /// Deposited without waking anybody (ADR-0387): a status, and the moves and end of a live location.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) quiet: bool,
    /// On the hidden entry that carries a move of a live location: the message it moves. A move is worth sending only
    /// quietly, and is dropped once a later one replaces it (ADR-0405).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) live_of: Option<String>,
    /// The other person's Beacon is too old to take a quiet move, so our live location does not follow us there.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) live_refused: bool,
    /// Sent by an agent without its person checking it (ADR-0421 section 2): 1 show the mark, 2 its person turned the
    /// mark off. 0: an ordinary message.
    #[serde(default, skip_serializing_if = "is_zero_u8")]
    pub(crate) agent: u8,
    /// The other person's `read` receipt named this message of ours.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub read: bool,
    /// When this device got the first delivery receipt for our message, in wall-clock ms (ADR-0395): the arrival here,
    /// not the delivery itself. 0: none kept. Local, never sent, never in a backup.
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub(crate) delivered_at_ms: u64,
    /// The same for the first `read` receipt; kept only while read receipts are on (ADR-0388).
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub(crate) read_at_ms: u64,
    /// Mentions of the create, as character ranges of the text (ADR-0199). Empty when the create carried none or its
    /// mention set disagreed with its text.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub mentions: Vec<MentionRec>,
    /// The list items of the text as it now reads (ADR-0150), checked against the words that carry them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lists: Vec<crate::lists::ListLine>,
}

/// One mention inside a message text: the half-open character range `[start, end)` and the mentioned account (hex).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MentionRec {
    pub start: u32,
    pub end: u32,
    pub account: Hex,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReactionRec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) asset: Option<SecretHex>,
    /// Whether the actor is us (any of our devices) rather than the other person.
    pub mine: bool,
    pub key: String,
    pub present: bool,
    pub clock_ms: u64,
    pub clock_logical: u32,
}

/// The capability under which this device keeps a copy of a received file on its own Beacon (ADR-0416).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OwnCopyRec {
    pub owner_cap: SecretHex,
    pub request_id: Hex,
    /// Known once the Beacon stored it; needed to delete it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<String>,
}

/// Where a sibling device put a received file, and the capability to read it there (ADR-0416).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BlobPlaceRec {
    pub location: String,
    pub read_cap: SecretHex,
}

/// One attachment of a message. `reference` is the canonical `attachment-ref` and contains the content key, so it is
/// held like a secret; for an outgoing message it is completed (locations, read capability) when the BlobStore's receipt
/// arrives, and only then is the message event built from it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachRec {
    pub blob_id: Hex,
    pub reference: SecretHex,
    /// Outgoing only: the owner capability the sender chose (it alone can delete) and the idempotency id of the put.
    #[serde(default)]
    pub owner_cap: Option<SecretHex>,
    #[serde(default)]
    pub request_id: Option<Hex>,
    /// Outgoing only: the BlobStore stored it and its receipt is applied.
    #[serde(default)]
    pub stored: bool,
    /// Outgoing only: where it is stored and until when (wall ms, the store's own word; a display hint).
    #[serde(default)]
    pub location: Option<String>,
    #[serde(default)]
    pub expires_ms: u64,
    #[serde(default)]
    pub ciphertext_len: u64,
    /// Outgoing only: the object is offered directly (no BlobStore copy): it has no owner capability, is never put to a
    /// store, and its reference carries a read capability and no locations. Its offer is in `AppState.direct_offers`.
    #[serde(default)]
    pub direct: bool,
}

/// Where a direct offer stands. Local receipt is not durability (AT-06). `PeerClaim` is only the other device's own
/// say-so that it has the last byte (ADR-0194); `Confirmed` needs an authenticated receipt and still means that device only.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DirectStatus {
    /// Offered; served whenever the recipient asks while this device is online.
    Waiting,
    /// The peer acknowledged every byte; unchecked. Also the meaning of a record stored as `delivered` before ADR-0194:
    /// it is migrated to the claim on load and is never promoted to `Confirmed`.
    #[serde(alias = "delivered")]
    PeerClaim,
    /// A valid receipt for the transfer arrived (ADR-0194).
    Confirmed,
    /// The person took it back; nothing is served any more.
    Withdrawn,
    /// Not fetched in time.
    Expired,
    /// The offer lapsed while it was only a claim: nothing proved the peer has the file.
    Unconfirmed,
}

impl DirectStatus {
    /// Still served (and rearmed after a restart): a claim is kept so the exchange can run again and be confirmed.
    pub fn is_live(self) -> bool {
        matches!(self, DirectStatus::Waiting | DirectStatus::PeerClaim)
    }
}

/// The persisted side of a direct offer, keyed by BlobID. It holds no secret and no bytes: the sealed object is rebuilt
/// from the person's original file (`Core::arm_direct_offer`) after a restart, and the reference with the key and read
/// capability lives in the message.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirectOfferRec {
    pub conversation_id: String,
    pub message_id: String,
    pub created_ms: u64,
    pub expires_ms: u64,
    pub status: DirectStatus,
}

/// An attachment the host prepared but no message uses yet. Nothing external has happened to it; it is dropped when
/// unused for a day.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedBlob {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) expressive: Option<crate::expressive::Presentation>,
    /// Sealed again from a file of a shown message, to forward it (ADR-0410): the source chat, message and file index.
    /// Only the forward of that message takes it; it never leaves this device.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) forward_of: Option<(String, String, u8)>,
    pub rec: AttachRec,
    pub created_ms: u64,
}

/// One device's copy of a message (K5/K6: every eligible device of the recipient, plus our own other devices).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fan {
    pub device_id: Hex,
    /// A device of our own account (self-sync) rather than of the peer's.
    pub sibling: bool,
    pub state: FanState,
    /// Canonical event bytes, kept while the copy is waiting for a session or route, or until the device answered on
    /// the session it was sent on (so an initiation that loses a crossed race can be re-sent on the winner).
    #[serde(default)]
    pub event: Option<Hex>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FanState {
    /// No session or route for the device yet; sent the moment there is one (never dropped silently).
    Waiting,
    /// Sealed and in the outbox.
    Queued,
    /// The relay accepted the deposit.
    Sent,
}

/// A device of a conversation other than the first-contact peer device: its own routes, delivery keys and fetch
/// capability. The first-contact peer device stays in the `peer_*` fields of the relationship.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerDev {
    pub device_id: Hex,
    pub ik: Hex,
    pub relays: RelaySet,
    pub lineage: Lineage,
    pub delivery: Option<PeerDelivery>,
    pub keys: Vec<PeerDelivery>,
    pub route_health: BTreeMap<Hex, u64>,
    /// Where and with what capability we fetch this device's key bundle, when we hold one (then we initiate).
    #[serde(default)]
    pub fetch_service: Option<String>,
    #[serde(default)]
    pub fetch_cap: Hex,
    /// A bundle fetch for this device is in the outbox.
    #[serde(default)]
    pub fetching: bool,
    /// One of our own devices that has not taken this chat yet (ADR-0378): when it is offered again, and how often it
    /// was. Meaningless once its routes are known.
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub offer_at_ms: u64,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub offers: u32,
}

/// Per-conversation multi-device state (additive to the first-contact fields of [`Relationship`]).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Multi {
    /// The peer account's devices besides the first-contact one.
    pub extra: BTreeMap<Hex, PeerDev>,
    /// Our own account's other devices (self-sync targets).
    pub siblings: BTreeMap<Hex, PeerDev>,
    /// The capability with which we fetch the first-contact peer device's bundle (held by the inviter), if any.
    pub primary_fetch_service: Option<String>,
    pub primary_fetch_cap: Hex,
    /// Some message has a copy waiting for a session or route.
    pub waiting: bool,
    /// In-memory only: the peer fields of the relationship currently hold another device's side (see `with_dev`).
    #[serde(skip)]
    pub in_view: bool,
}

/// A mailbox this install polls for one relationship, and the route peers deposit to for it (one per own RelayEntry).
/// A route the RelaySet dropped stays here, still polled, until its overlap ends (add/overlap/ack/drain/revoke).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MyBox {
    pub mailbox: Hex,
    pub route: RelayEntry,
    /// When a published version dropped this route; `None` while it is part of the set we publish.
    #[serde(default)]
    pub retired_at_ms: Option<u64>,
    /// Polling stops at this wall time whatever else happens (the overlap bound).
    #[serde(default)]
    pub drain_until_ms: u64,
    /// The RelaySet version that dropped this route; the peer acknowledges by naming a version at or above it.
    #[serde(default)]
    pub retired_version: u64,
    /// The peer has acknowledged a RelaySet version that no longer names this route (a signed message in the
    /// relationship, so only the peer can say it).
    #[serde(default)]
    pub acked: bool,
    /// Overlap over: no longer polled and nothing arriving for its keys is accepted.
    #[serde(default)]
    pub closed: bool,
}

/// The renewed RelaySet record (signed bytes, hex) to send again until the peer acknowledges it (ADR-0350).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetResend {
    pub version: u64,
    pub signed: Hex,
    pub sent_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Relationship {
    pub id: String,
    pub person_id: String,
    pub display_name: String,
    /// The owner's nickname (ADR-0196/0215): account-private display state, shown in place of `display_name`.
    #[serde(default)]
    pub nickname: Option<String>,
    pub state: RelState,
    pub peer_account_id: Hex,
    pub peer_device_id: Hex,
    pub peer_ik: Hex,
    pub peer_acs_body: Hex,
    pub peer_credentials: Vec<Hex>,
    /// The mailbox id this install first polled for this relationship (kept for reading older records; every mailbox we
    /// poll is in `my_boxes`).
    pub my_mailbox: Hex,
    /// The entries of our own effective RelaySet: where peers deposit. Every delivery key we receive on is bound to one.
    pub my_relays: RelaySet,
    /// Where the peer receives: the entries of its effective RelaySet; empty until its route is known.
    pub peer_relays: RelaySet,
    /// Every mailbox we poll for this relationship, with its route (the published ones and those draining).
    #[serde(default)]
    pub my_boxes: Vec<MyBox>,
    /// The signed lineage of the RelaySet we publish to this peer.
    #[serde(default)]
    pub my_lineage: Lineage,
    /// The signed lineage of the RelaySet this peer published to us. Empty for a peer that sent none (its one route
    /// from the Accept or the request stands as an implicit set until it publishes a signed one).
    #[serde(default)]
    pub peer_lineage: Lineage,
    /// Established delivery keys of the peer for routes other than the one in `peer_delivery`.
    #[serde(default)]
    pub peer_keys: Vec<PeerDelivery>,
    /// Route binding (hex) -> wall time until which a sender treats the route as unhealthy after a failover.
    #[serde(default)]
    pub route_health: BTreeMap<Hex, u64>,
    /// The disappearing-messages timer of this chat (ADR-0318): seconds, 0 for off. Not shared state (EVENT_MODEL
    /// "Expiry", W0): it sets `expiry` on our messages and follows the newest message either side writes.
    #[serde(default)]
    pub disappear: DisappearRec,
    /// Added without asking, through an invite set to do that (ADR-0361).
    #[serde(default)]
    pub joined_by_invite: bool,
    pub blocked: bool,
    /// Deleted by the owner (ADR-0476): no chat and nothing is sent (`blocked` is set too), but what the contact writes
    /// is kept and shown as a message request. Only the keys and routes needed to read it stay.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub removed: bool,
    pub integrity_failures: u32,
    pub created_at: u64,
    pub messages: Vec<Msg>,
    /// SHA-256 of the last processed envelopes (bounded). A relay may redeliver; a duplicate is dropped silently,
    /// anything else that fails to decrypt is counted as an integrity failure.
    #[serde(default)]
    pub seen_envelopes: Vec<Hex>,
    /// Keys we receive on for this relationship (current first; older ones kept for bounded queued overlap).
    #[serde(default)]
    pub my_delivery: Vec<DeliveryKeyRec>,
    /// A renewed RelaySet of ours the peer has not acknowledged yet (ADR-0350): sent again about weekly, since the
    /// Home keeps a wrapper only for a week, until the peer names this version or a later one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub set_resend: Option<SetResend>,
    /// The established delivery key of the peer (or its bootstrap key until the peer's signed record arrives).
    #[serde(default)]
    pub peer_delivery: Option<PeerDelivery>,
    #[serde(default)]
    pub bootstrap: Option<BootstrapRec>,
    /// `"<delivery_key_id>:<delivery_id>"` -> replay record.
    #[serde(default)]
    pub replay: BTreeMap<String, ReplayRec>,
    /// Random 256-bit ConversationID chosen by the inviter and carried in its authenticated Hello.
    #[serde(default)]
    pub canon_id: Option<Hex>,
    /// Last EventClock issued locally (HLC).
    #[serde(default)]
    pub hlc_ms: u64,
    #[serde(default)]
    pub hlc_logical: u32,
    /// EventIDs seen with two different payloads: every version is rejected (EVENT_MODEL.md equivocation rule).
    #[serde(default)]
    pub equivocated: BTreeSet<Hex>,
    /// Present while the relationship is `AwaitingAcceptance` or `AcceptedUnbound` (and `Establishing` on the
    /// inviter's side until the Hello is out).
    #[serde(default)]
    pub pending_bind: Option<PendingBind>,
    /// Sealed wrappers whose inner envelope came from a device the pinned peer head does not list yet (a newly linked
    /// device). ADR-0144: indeterminate, not rejected. They wait here, unprocessed, until an authenticated peer head
    /// refresh says what they are (K12, ONE_TO_ONE_SESSION_MANAGEMENT section 3).
    #[serde(default)]
    pub held: Vec<HeldWrapper>,
    /// Wall time of the last head request sent for this relationship (rate limit; never authority).
    #[serde(default)]
    pub head_asked_ms: u64,
    /// Our own head changed and the peer has not been sent it yet; retried until it is out.
    #[serde(default)]
    pub head_dirty: bool,
    /// When we last served the peer a head update (rate limit for its requests).
    #[serde(default)]
    pub head_sent_ms: u64,
    #[serde(default)]
    pub multi: Multi,
    /// Recoveries of the peer's account this contact is tracking (ADR-0190 section 4; at most two). Local, never sent.
    /// Inert history after a restore from backup: a restore carries no relationship, so none of it is revived.
    #[serde(default)]
    pub peer_recovery: Vec<PeerRecoveryRec>,
    /// Evidence for each recovery link of the peer's chain this verifier accepted, with THIS verifier's credited
    /// seconds. Local: the dossier a verifier forwards never contains it (ADR-0190 section 8).
    #[serde(default)]
    pub peer_links: Vec<RecoveryLinkRec>,
    /// A returning peer's original local thread, proven by the invitation binding.
    #[serde(default)]
    pub relink: Option<RelationshipRelink>,
    #[serde(default)]
    pub relinked_from: Option<String>,
    /// A contact selected for this recovery invitation. The binding must authenticate this account.
    #[serde(default)]
    pub reconnect_account: Option<Hex>,
    /// One sealed invitation response held while the existing contact verifies recovery.
    #[serde(default)]
    pub recovery_bind: Option<RecoveryBinding>,
    /// Session reset and re-send (ADR-0285): what this device could not decrypt, and what it sent and can re-send.
    #[serde(default)]
    pub reset: ResetState,
    /// The contact closed their identity (ADR-0294): when this device verified their signed AccountRetirement
    /// (POSIX seconds). Their delivery routes are dropped with it, so nothing more is sent to them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub peer_closed_at: Option<u64>,
}

impl Relationship {
    /// The record of the lane between our own devices (ADR-0378). It names no account: `tag` (random) stands where a
    /// contact's account would be, so nothing that looks up a contact ever matches it.
    pub fn own_devices(id: String, tag: Hex, now_ms: u64) -> Self {
        Self {
            id,
            person_id: String::new(),
            display_name: String::new(),
            nickname: None,
            state: RelState::OwnDevices,
            peer_account_id: tag.clone(),
            peer_device_id: String::new(),
            peer_ik: String::new(),
            peer_acs_body: String::new(),
            peer_credentials: vec![],
            my_mailbox: String::new(),
            my_relays: RelaySet::default(),
            peer_relays: RelaySet::default(),
            my_boxes: vec![],
            my_lineage: Lineage::default(),
            peer_lineage: Lineage::default(),
            peer_keys: vec![],
            route_health: BTreeMap::new(),
            disappear: DisappearRec::default(),
            joined_by_invite: false,
            blocked: false,
            removed: false,
            integrity_failures: 0,
            created_at: now_ms,
            messages: vec![],
            seen_envelopes: vec![],
            my_delivery: vec![],
            set_resend: None,
            peer_delivery: None,
            bootstrap: None,
            replay: BTreeMap::new(),
            canon_id: Some(tag),
            hlc_ms: 0,
            hlc_logical: 0,
            equivocated: BTreeSet::new(),
            pending_bind: None,
            held: vec![],
            head_asked_ms: 0,
            head_dirty: false,
            head_sent_ms: 0,
            multi: Multi::default(),
            peer_recovery: vec![],
            peer_links: vec![],
            relink: None,
            relinked_from: None,
            reconnect_account: None,
            recovery_bind: None,
            reset: ResetState::default(),
            peer_closed_at: None,
        }
    }

    /// Has a deleted contact written since (ADR-0476)?
    pub fn asking(&self) -> bool {
        self.removed
            && (self.messages.iter()).any(|m| {
                !m.deleted
                    && !m.outgoing
                    && !m.lane
                    && crate::flows::live::status_until(m).is_none()
            })
    }

    /// Can this record carry a control message now: a chat in use, or the lane between our own devices?
    pub fn carries_control(&self) -> bool {
        !self.blocked && matches!(self.state, RelState::Active | RelState::OwnDevices)
    }

    /// We cannot seal to any of the contact's devices right now, and never will again over this record: every route or
    /// delivery key we hold for each of them has ended (ADR-0352). Renewal (ADR-0350) needs one live key to go out.
    pub fn unreachable(&self, now_s: u64) -> bool {
        fn live<'a>(
            relays: &RelaySet,
            keys: impl Iterator<Item = &'a PeerDelivery> + Clone,
            now: u64,
        ) -> bool {
            relays
                .entries
                .iter()
                .filter(|r| r.expires_at == 0 || r.expires_at > now)
                .any(|r| {
                    let b = crate::crypto::hex(&r.binding());
                    keys.clone().any(|k| {
                        !k.bootstrap && k.public.route_binding == b && k.public.expires_at > now
                    })
                })
        }
        !live(
            &self.peer_relays,
            self.peer_delivery.iter().chain(self.peer_keys.iter()),
            now_s,
        ) && !(self.multi.extra.values())
            .any(|d| live(&d.relays, d.delivery.iter().chain(d.keys.iter()), now_s))
    }

    /// An established chat that can never send again, which the person is told before they type (ADR-0352). A record
    /// that has not learned any delivery key yet (a chat just handed to a new device) is not lost, only early.
    pub fn lost(&self, now_s: u64) -> bool {
        let had_key = (self.peer_delivery.iter().chain(self.peer_keys.iter()))
            .chain((self.multi.extra.values()).flat_map(|d| d.delivery.iter().chain(d.keys.iter())))
            .any(|k| !k.bootstrap);
        self.state == RelState::Active && !self.blocked && had_key && self.unreachable(now_s)
    }
}

/// ADR-0285 state of one relationship, on both sides of a session reset. Local, never sent; bounded throughout.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetState {
    /// Reporter: inner envelopes that opened at the delivery layer and failed at the session layer, still waiting for
    /// the sender's answer (at most 32; the oldest beyond that is counted as lost).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub waiting: Vec<Undecryptable>,
    /// Reporter: messages the sender answered as lost, or whose wait ran out. Shown as one line in the conversation.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub lost: u32,
    /// Reporter: the capability, granted once at our own Home, with which the contact fetches our key bundle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fetch: Option<ResetFetch>,
    /// The highest 1:1 security_generation accepted per contact device (hex DeviceID). Only rises (section 6).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub floor: BTreeMap<Hex, u64>,
    /// Sender: each copy sent, by the SHA-256 of its inner envelope (bounded by the retention window and a count).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sent: Vec<SentCopy>,
    /// Sender: canonical event bytes kept for re-send, by message id, for 14 days after the send (section 5).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub kept: BTreeMap<String, KeptEvent>,
    /// Sender: the last reset ids handled (at most 64), so a repeated reset adds nothing.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub seen: Vec<Hex>,
    /// Sender: answers owed to a device once the fresh session its re-sent copies wait for exists.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub owed: Vec<OwedAnswer>,
    /// Sender: a reset named hashes that match no message (a control payload). Counted, not shown.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub unmatched: u32,
    /// A bundle fetch for the first-contact device is in the outbox (other devices keep this on their `PeerDev`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub primary_fetching: bool,
}

pub(crate) fn is_zero_u8(n: &u8) -> bool {
    *n == 0
}

fn is_zero_u64(n: &u64) -> bool {
    *n == 0
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Undecryptable {
    pub hash: Hex,
    pub device_id: Hex,
    pub reason: u8,
    /// The wrapper's expiry plus 7 days (POSIX seconds): no answer by then counts the message as lost.
    pub until_s: u64,
    /// The reset that last named this failure.
    #[serde(default)]
    pub reset_id: Option<Hex>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResetFetch {
    pub capability: Hex,
    #[serde(default)]
    pub service: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentCopy {
    pub hash: Hex,
    pub message_id: String,
    pub device_id: Hex,
    /// The session the copy went out on (the EK_A that created it).
    pub session: Hex,
    #[serde(default)]
    pub resends: u8,
    pub until_s: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeptEvent {
    pub event: Hex,
    pub until_s: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwedAnswer {
    pub device_id: Hex,
    pub reset_id: Hex,
    pub resent: u32,
    pub lost: u32,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationshipRelink {
    pub conversation_id: String,
    pub previous_head: Hex,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryBinding {
    pub account_id: Hex,
    pub bytes: Hex,
}

/// A sealed wrapper held while the peer's control head is refreshed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldWrapper {
    pub bytes: Hex,
    pub since_ms: u64,
}

/// A conversation brought back from a backup file (ADR-0184). It is history only: no relationship, key, route or outbox
/// entry exists for it, so it can be shown and re-exported and can never send, receive or act with authority.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoredChat {
    pub id: String,
    pub display_name: String,
    /// See [`Relationship::nickname`]; restored from a version 2 backup body (ADR-0196).
    #[serde(default)]
    pub nickname: Option<String>,
    #[serde(default)]
    pub peer_account_id: Hex,
    pub created_at: u64,
    #[serde(default)]
    pub canon_id: Option<Hex>,
    pub restored_at: u64,
    pub messages: Vec<RestoredMsg>,
    /// The 1:1 downgrade floor this chat's contact devices had when the backup was written (hex DeviceID to
    /// security_generation, ADR-0289). Not authority: it only refuses lower sessions, and only ever rises.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub floor: BTreeMap<Hex, u64>,
}

/// `delivery`: 0 never left the device it was written on, 1 sent, 2 delivered, 3 refused (see `backup::ArchivedMsg`).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoredMsg {
    pub id: String,
    pub outgoing: bool,
    pub text: String,
    pub sent_at: u64,
    pub delivery: u8,
    #[serde(default)]
    pub clock_ms: u64,
    #[serde(default)]
    pub clock_logical: u32,
    #[serde(default)]
    pub digest: Hex,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpRec {
    pub operation_id: OperationId,
    pub kind: String,
    pub outcome: OutcomeClass,
    pub message_id: Option<String>,
}

/// Why an outbox entry exists; decides what its result changes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "purpose",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Purpose {
    PublishKeys,
    /// The RecoveryRecord write of this generation (outcome is the Home's `ETag`).
    RecoveryPut {
        generation: u64,
    },
    RecoveryDelete {
        locator: Hex,
    },
    /// The read that settles a refused compare-and-swap.
    RecoveryReconcile {
        generation: u64,
    },
    /// A controller that does not write for the current head reads the record to know whether one covers it (ADR-0375).
    RecoveryEvidence,
    /// A recovering device reads the account's record (owner recovery, ADR-0199 section 4).
    RecoveryFind,
    /// The owner's request delivered to one Home (`RecoveryRequestPost`); nothing awaits the answer.
    OwnerRecoveryPost,
    /// A controller's inbox call: 0 register, 1 drain, 2 acknowledge.
    RecoveryInbox {
        kind: u8,
    },
    /// A read of the owner's attempt: a veto board (`kind` 1) or the record again before adoption (`kind` 0). `round`
    /// names the round so a late answer to an earlier one counts for nothing.
    OwnerRecoveryRead {
        kind: u8,
        round: u32,
    },
    /// A contact's read of a recovering account's veto board at one of the Homes it knew before the recovery
    /// (ADR-0313): the final check of a wall-assisted wait. `round` names the check so a late answer counts for nothing.
    PeerRecoveryBoard {
        conv: String,
        digest: String,
        round: u32,
    },
    /// A contact's read of its own Beacon's clock, which limits the closed time it counts for a recovery (ADR-0449).
    PeerRecoveryClock {
        conv: String,
        digest: String,
    },
    PutInvite {
        operation_id: OperationId,
    },
    RevokeInvite {
        operation_id: OperationId,
    },
    /// The descriptor of a group link at the service number `at` of its list (ADR-0373).
    ResolveGroupLink {
        invite_id: Hex,
        at: u32,
    },
    /// This person's request to join, sent there.
    DepositGroupLink {
        invite_id: Hex,
    },
    /// The well-known document of an address's domain (ADR-0290).
    ResolveAddressDomain {
        operation_id: OperationId,
        address: String,
    },
    /// The descriptor of an address, from the directory the domain named.
    ResolveAddress {
        operation_id: OperationId,
        address: String,
    },
    /// The record a shared contact card names, asked when the person pressed Connect (ADR-0401).
    ResolveContactCard {
        operation_id: OperationId,
        share_id: Hex,
        intro_digest: Hex,
        /// The sharer's signed introduction that came with the card (ADR-0435).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        referral: Option<Hex>,
    },
    ResolveInvite {
        operation_id: OperationId,
        invite_id: Hex,
        /// SHA-256 digest of the intro public key the link committed to.
        intro_digest: Hex,
    },
    DepositRequest {
        operation_id: OperationId,
        conversation_id: String,
    },
    /// The requester lets the inviter fetch its device bundle (relationship fetch capability).
    GrantKeyFetch {
        conversation_id: String,
    },
    /// The inviter's Accept, sealed to the requester's request-scoped bootstrap key.
    DepositAccept {
        operation_id: OperationId,
        conversation_id: String,
    },
    /// The requester's Bind (its IntroIdentityBinding), sealed to the inviter's established key.
    DepositBind {
        conversation_id: String,
    },
    FetchPeerKeys {
        operation_id: OperationId,
        conversation_id: String,
    },
    DepositHello {
        operation_id: OperationId,
        conversation_id: String,
    },
    /// Our signed delivery-key record, sent after the peer's Hello (no user operation owns it).
    DepositKeys {
        conversation_id: String,
    },
    /// Our AccountControl head, or a request for the peer's, sent inside the relationship (no user operation owns it).
    DepositAcs {
        conversation_id: String,
    },
    DepositPreference {
        conversation_id: String,
        device_id: String,
    },
    /// The recovery kit, or its acknowledgement, between two main devices (ADR-0451).
    DepositRecoveryKit {
        conversation_id: String,
        device_id: String,
    },
    /// The note to another of our devices that a chat was read (ADR-0409). It never rings and is never sent the loud way.
    DepositSeen {
        conversation_id: String,
        device_id: String,
    },
    /// Our next signed RelaySet version with the delivery keys of its routes, sent inside the relationship.
    /// A `RecoveryNotice` sealed to a contact's route (ADR-0190 3.1; no user operation owns it).
    DepositRecoveryNotice {
        conversation_id: String,
    },
    DepositRelaySet {
        conversation_id: String,
    },
    /// A delivery receipt naming `ids`, sealed to the device that wrote them (ADR-0387).
    DepositReceipt {
        conversation_id: String,
        device_id: Hex,
        ids: Vec<Hex>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        read: bool,
    },
    /// A signed `SessionReset` (ADR-0285) or its answer, sealed to one device of the contact.
    DepositReset {
        conversation_id: String,
    },
    DepositMessage {
        operation_id: OperationId,
        conversation_id: String,
        message_id: String,
    },
    /// Upload one attachment's ciphertext to the BlobStore (the host holds the bytes). The message is built and sent
    /// only after every one of its blobs is stored.
    PutBlob {
        operation_id: OperationId,
        conversation_id: String,
        message_id: String,
        blob_id: Hex,
    },
    /// Remove a blob of ours the BlobStore holds for a message that will never be sent. Best effort; it expires anyway.
    DeleteBlob {
        blob_id: Hex,
    },
    /// Put back a file sent from here that another of our devices asked for (ADR-0407). The message is untouched.
    RestoreBlob {
        blob_id: Hex,
    },
    /// Put a received file on our own Beacon because another of our devices asked for it (ADR-0416).
    CopyBlob {
        blob_id: Hex,
    },
    /// A message copy for another device of the conversation (the peer's or our own).
    DepositFan {
        operation_id: OperationId,
        conversation_id: String,
        message_id: String,
        device_id: Hex,
    },
    /// Device-link ceremony (D24): the existing device opens its response queue and learns the receive capability.
    OpenCeremonyQueue {
        operation_id: OperationId,
    },
    /// The Beacon is asked to admit a new device before its link request is approved (ADR-0377).
    AdmitDevice {
        operation_id: OperationId,
        request_id: String,
        device_id: Hex,
    },
    /// The Beacon is asked to end the admission of a device the account no longer lists.
    RemoveDeviceAdmission {
        device_id: Hex,
    },
    /// Device-link ceremony: a sealed message on the ceremony's request or response queue.
    DepositCeremony {
        operation_id: OperationId,
        /// The approval message itself (not a roster entry or a history chunk): without it the new device holds nothing.
        #[serde(default)]
        approval: bool,
    },
    /// The peer's other device's bundle, fetched to start a session with it (we hold its fetch capability).
    FetchDeviceKeys {
        conversation_id: String,
        device_id: Hex,
    },
    /// A recovery veto (stub transport): nothing awaits its result.
    RecoveryFanout,
    /// Best-effort deletion of the previous signed-prekey generation at the Home, queued ahead of the rotation's publish.
    RevokeKeyGeneration,
    Ack,
}

impl Purpose {
    pub(crate) fn conversation_mut(&mut self) -> Option<&mut String> {
        match self {
            Self::DepositRequest {
                conversation_id, ..
            }
            | Self::GrantKeyFetch { conversation_id }
            | Self::DepositAccept {
                conversation_id, ..
            }
            | Self::DepositBind { conversation_id }
            | Self::FetchPeerKeys {
                conversation_id, ..
            }
            | Self::DepositHello {
                conversation_id, ..
            }
            | Self::DepositKeys { conversation_id }
            | Self::DepositAcs { conversation_id }
            | Self::DepositPreference {
                conversation_id, ..
            }
            | Self::DepositRecoveryKit {
                conversation_id, ..
            }
            | Self::DepositSeen {
                conversation_id, ..
            }
            | Self::DepositRecoveryNotice { conversation_id }
            | Self::DepositRelaySet { conversation_id }
            | Self::DepositReset { conversation_id }
            | Self::DepositReceipt {
                conversation_id, ..
            }
            | Self::DepositMessage {
                conversation_id, ..
            }
            | Self::PutBlob {
                conversation_id, ..
            }
            | Self::DepositFan {
                conversation_id, ..
            }
            | Self::FetchDeviceKeys {
                conversation_id, ..
            } => Some(conversation_id),
            _ => None,
        }
    }
}

/// What one conversation still owes in receipts.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReceiptsRec {
    /// Author device -> the event ids it is owed a receipt for, in order of arrival.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub owed: BTreeMap<Hex, Vec<Hex>>,
    /// As `owed`, for messages this person has seen: these receipts say `read`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub read: BTreeMap<Hex, Vec<Hex>>,
    /// Arrived while read receipts were on, and not seen yet.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub unseen: BTreeMap<Hex, Vec<Hex>>,
    /// The next one is not sent before this.
    #[serde(default)]
    pub next_ms: u64,
    /// Until then the contact's Beacon is taken not to know quiet deposits.
    #[serde(default)]
    pub loud_until_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutboxEntry {
    pub id: u64,
    pub call: NetCall,
    pub purpose: Purpose,
    /// Consecutive attempts that made no progress (the Home was unreachable or its answer unknown).
    #[serde(default)]
    pub fails: u32,
    /// Present on a deposit of a session-sealed inner envelope: what is needed to re-seal the very same inner envelope
    /// for another of the peer's routes when this one makes no progress (sender failover; same EventID, fresh wrapper).
    #[serde(default)]
    pub failover: Option<Failover>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Failover {
    pub conversation_id: String,
    pub inner: Hex,
    /// Route bindings already tried in this round.
    pub tried: Vec<Hex>,
    /// The conversation device this deposit is addressed to (`None`: the first-contact peer device).
    #[serde(default)]
    pub device: Option<Hex>,
}

/// The staged write of the RecoveryRecord: sealed once, and resent with exactly these bytes until the Home answers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StagedPut {
    pub generation: u64,
    pub request_id: Hex,
    pub envelope: Hex,
    pub if_match: Option<String>,
    pub staged_at_ms: u64,
}

/// Writer bookkeeping for the RecoveryRecord (ADR-0199 section 6).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryWriter {
    /// Set when the person confirmed the recovery key is stored: the first write follows.
    pub enabled: bool,
    /// The current recovery key may still be held by an excluded controller.
    #[serde(default)]
    pub paused_for_exclusion: bool,
    /// The checkpoint put in the saved sheet. Legacy kits use the account's first state.
    #[serde(default)]
    pub sheet_anchor: Option<CheckpointRec>,
    #[serde(default)]
    pub recovered_with_sheet: bool,
    /// Hash (hex) of the ACS head the writer last saw.
    pub head_hash: Option<Hex>,
    pub head_seen_ms: u64,
    /// This device authored the head it has not yet written for (set where an ACS state is signed).
    pub authored: bool,
    /// A head this device did not author is awaiting the steward's catch-up delay.
    pub steward_pending: bool,
    /// Last refresh slot used for the current head (0 = the author's slot).
    pub refresh: u32,
    pub staged: Option<StagedPut>,
    /// Highest generation the Home acknowledged, and the ETag it gave (the next compare-and-swap).
    pub acked_generation: u64,
    pub acked_etag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acked_head_hash: Option<Hex>,
    #[serde(default)]
    pub record_conflict: bool,
    pub last_write_ms: u64,
    /// SHA-256 (hex) of the relationship snapshot last written.
    pub last_content: Option<Hex>,
    /// Another controller writes for the current head: this device only reads the record (ADR-0375).
    #[serde(default)]
    pub watching: bool,
    /// When this device last asked for the record of a head it does not write for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checked_ms: Option<u64>,
    /// The last finished read found no usable record for the current head.
    #[serde(default)]
    pub evidence_missing: bool,
    /// When the staged write last went into the outbox (a refused one goes again after a day, or when asked).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tried_ms: Option<u64>,
    /// The record of the current head is over the size limit even without contacts, or bigger than the Home takes.
    #[serde(default)]
    pub too_large: bool,
    /// Since when refreshes of the saved record of the current head are found too large. That record still stands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh_too_large_ms: Option<u64>,
    /// The last record sealed here could not carry the states back to the saved checkpoint (ADR-0443): the saved
    /// code no longer works alone.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub anchor_dropped: bool,
}

/// A retired record's provider-scoped deletion, held until the replacement is acknowledged.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RetiredRecoveryRecord {
    pub place: JoinPlace,
    pub locator: Hex,
    pub write_cap: SecretHex,
    pub replacement_generation: u64,
    pub expires_ms: u64,
}

/// What Settings shows about the recovery record (ADR-0199 section 6).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RecoveryRecordStatus {
    Off,
    FinishingSetup,
    Ready,
    NeedsAttention,
    NeedsNewKey,
    TooLarge,
}

/// One capability the peer device issued to this relationship for a LAN key fetch (ADR-0321 rule 3), bound to the
/// relationship's canonical id and peer device as they were when it arrived. Kept in the encrypted profile record
/// with its own expiry (ADR-0334); never in a backup or an archive, which are built from allow-lists.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanFetchGrant {
    #[serde(with = "hex32")]
    pub capability: [u8; 32],
    pub expires_at: u64,
    pub canon_id: Hex,
    pub peer_device_id: Hex,
}

impl core::fmt::Debug for LanFetchGrant {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("LanFetchGrant")
            .field("capability", &"<redacted>")
            .field("expires_at", &self.expires_at)
            .field("canon_id", &self.canon_id)
            .field("peer_device_id", &self.peer_device_id)
            .finish()
    }
}

impl Drop for LanFetchGrant {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.capability);
    }
}

/// The LAN key-fetch responder's issued table at rest (ADR-0334): the digest of each capability this device issued,
/// never the capability, for the device that issued it. A table for another device id is ignored on load.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanIssuedTable {
    pub device_id: Hex,
    pub entries: Vec<LanIssuedRec>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanIssuedRec {
    /// SHA-256 of the capability.
    pub digest: Hex,
    /// The relationship reference the capability was issued to (ADR-0279).
    pub relationship: Hex,
    pub expires_at: u64,
    pub used: bool,
}

/// Serde helper: a 32-byte array as lower-case hex.
mod hex32 {
    use serde::{Deserialize, Deserializer, Serializer};
    pub fn serialize<S: Serializer>(b: &[u8; 32], s: S) -> Result<S::Ok, S::Error> {
        let mut h = crate::crypto::hex(b);
        let r = s.serialize_str(&h);
        zeroize::Zeroize::zeroize(&mut h);
        r
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<[u8; 32], D::Error> {
        let mut s = String::deserialize(d)?;
        let b = crate::crypto::unhex(&s);
        zeroize::Zeroize::zeroize(&mut s);
        let mut b = b.map_err(|_| serde::de::Error::custom("bad hex"))?;
        let r =
            <[u8; 32]>::try_from(b.as_slice()).map_err(|_| serde::de::Error::custom("bad length"));
        zeroize::Zeroize::zeroize(&mut b);
        r
    }
}

/// One version of a profile photo (ADR-0357). `media_type` and `data` (hex) are both present or both absent; both
/// absent means the photo was removed in this version.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfilePhoto {
    pub seq: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub media_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data: Option<Hex>,
}

/// A contact's shared card as this device holds it; `capsule` is `None` once they turned sharing off.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PeerCard {
    pub seq: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub share_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub capsule: Option<Hex>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppState {
    #[serde(
        default,
        skip_serializing_if = "crate::events::DanglingMutations::is_empty"
    )]
    pub dangling_mutations: crate::events::DanglingMutations,
    /// Channels this device writes (ADR-0365): PublicationID hex to the hex of `channel::Owner::to_bytes`, which holds the
    /// channel's secret keys. Kept whatever the build, so a module without `publications` never drops them.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub channels: BTreeMap<String, SecretHex>,
    /// Device-local call preferences and replay tombstones. Neither enters account sync or history export.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub calls_disabled: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub call_offers_seen: Vec<crate::calls::SeenOffer>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub call_operations: Vec<OperationId>,
    /// Bounded device-local call timeline, excluded from account sync and history export.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub call_notices: Vec<crate::calls::CallNotice>,
    /// Device-local typing-hint switches (ADR-0288). Never synced, never in a backup's history or an export.
    #[serde(
        default,
        skip_serializing_if = "crate::typing::TypingPrefs::is_default"
    )]
    pub typing: crate::typing::TypingPrefs,
    /// Receipts owed to contacts, per conversation (ADR-0387). Never synced, never in a backup or an export.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub receipts: BTreeMap<String, ReceiptsRec>,
    /// How far each chat was read on any of the account's devices (ADR-0409). Never in a backup or an export.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub seen: BTreeMap<String, crate::flows::SeenRec>,
    /// Read receipts, both ways (ADR-0388). Off until the person turns them on; this device only.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub read_receipts: bool,
    /// Online and last seen, both ways (ADR-0403). Off until the person turns it on; this device only.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub presence: bool,
    pub version: u32,
    pub label: String,
    pub created_at: u64,
    pub recovery_key: Option<RecoveryKeyRec>,
    /// A replacement for the recovery key, shown and not yet confirmed (ADR-0205).
    #[serde(default)]
    pub pending_recovery: Option<PendingRecovery>,
    pub recovery_key_saved: bool,
    /// The device-private `RecoveryKit` (hex of its type-38 bytes). Never in a backup, never sent to a Home.
    #[serde(default)]
    pub recovery_kit: Option<SecretHex>,
    /// ADR-0451: the kit each other main device is owed, by device id.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub recovery_kit_debts: BTreeMap<String, KitDebt>,
    /// The current safety code has a second code (ADR-0443): contacts are never written without the second layer.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub relationship_code: bool,
    /// Sealed contacts of a recovery that finished without the second code.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked_contacts: Option<LockedContacts>,
    #[serde(default)]
    pub recovery_writer: RecoveryWriter,
    /// The public RecoveryPolicy body (hex) whose hash the genesis commits to (ACS key 10). Absent on a profile made
    /// before recovery policies existed, which stays `pending`.
    #[serde(default)]
    pub recovery_policy: Option<Hex>,
    /// The storage pool on this device (ADR-0419). Never synced, never in a backup or an export.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pool: Option<crate::flows::pool::PoolRec>,
    pub invites: BTreeMap<OperationId, InviteRec>,
    pub accepted_invites: BTreeSet<Hex>,
    /// Addresses this profile wrote to, pinned to the SHA-256 of the intro key that answered (ADR-0290, trust on first
    /// use): a later lookup that finds another key says so before anything is sent.
    #[serde(default)]
    pub address_pins: BTreeMap<String, Hex>,
    /// Finished lookups by operation id, kept for an hour (at most 8).
    #[serde(default)]
    pub lookups: BTreeMap<OperationId, AddressLookupRec>,
    pub intros: BTreeMap<String, IntroRec>,
    pub relationships: BTreeMap<String, Relationship>,
    #[serde(default)]
    pub preferences: Preferences,
    /// Drafts, mute, archive, pins, stars, folders and the look, as they follow the person (ADR-0429). Never in a
    /// backup or an export. Additive.
    #[serde(default)]
    pub synced: crate::flows::Synced,
    /// History restored from a backup file: read-only, additive to version 4 (absent in older records).
    #[serde(default)]
    pub restored: BTreeMap<String, RestoredChat>,
    pub ops: BTreeMap<OperationId, OpRec>,
    pub outbox: Vec<OutboxEntry>,
    pub next_net_id: u64,
    /// Mailbox (hex) -> highest relay sequence already processed and committed.
    pub cursors: BTreeMap<Hex, u64>,
    pub keys_published: bool,
    /// The signed AccountControlState chain ending at the live head (hex).
    #[serde(default)]
    pub acs_chain: Vec<Hex>,
    /// Independent local anchor when owner recovery began with a non-genesis chain.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub acs_checkpoint: Option<CheckpointRec>,
    /// Every DeviceCredential body this account has committed to, current and historical (hex).
    #[serde(default)]
    pub acs_credentials: Vec<Hex>,
    /// Verified competing sibling branches. The pinned branch remains in acs_chain.
    #[serde(default)]
    pub acs_forks: BTreeMap<Hex, (Vec<Hex>, Vec<Hex>)>,
    /// This identity's own signed AccountRetirement (ADR-0294). Once set the profile is closed: every intent is refused
    /// and the host only purges its Homes and wipes the device.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub retirement: Option<Hex>,
    /// Intro keys of requesters blocked while their message request was pending (ADR-0295). A later request signed by
    /// the same intro key, at a reusable address, is dropped without a trace.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub blocked_requesters: BTreeSet<Hex>,
    /// Local display data for devices (never authority).
    #[serde(default)]
    pub device_meta: BTreeMap<Hex, DeviceMeta>,
    /// Root of the per-invite intro identities (ADR-0181). Created on first use; never leaves the profile record.
    #[serde(default)]
    pub intro_root: Option<SecretHex>,
    /// Persisted first-contact limiter and its stranger-pressure counters.
    #[serde(default)]
    pub first_contact: FirstContactLimiter,
    /// Core-issued destructive-intent confirmation nonces (M2): single use, expiring.
    #[serde(default)]
    pub confirmations: Vec<ConfirmationRec>,
    /// Device-link ceremonies this (existing) device offered, by operation id (D24).
    #[serde(default)]
    pub link_offers: BTreeMap<OperationId, LinkOffer>,
    /// Admissions at the Beacon this device had made for linked devices, by DeviceID (ADR-0377).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub device_admissions: BTreeMap<Hex, DeviceAdmission>,
    /// The ceremony this (new) device is waiting on; while present, the profile is a device that has not joined yet.
    #[serde(default)]
    pub link_join: Option<LinkJoin>,
    /// Recovery approval ceremonies this (surviving controller) device offered (ADR-0203), by operation id.
    #[serde(default)]
    pub approval_offers: BTreeMap<OperationId, ApprovalOffer>,
    /// Ceremony evidence the sender repeats bit-identically (ADR-0226 section 5), by operation id.
    #[serde(default)]
    pub ceremony_repeats: BTreeMap<OperationId, EvidenceRepeat>,
    #[serde(default)]
    pub controller_change: Option<ControllerChange>,

    /// Enrollment notices received for devices that joined our account (newest last, bounded).
    #[serde(default)]
    pub notices: Vec<NoticeRec>,
    /// Enrollment notices owed to other devices of this account that have not acknowledged them (ADR-0193). A
    /// separate store from `notices`, so the display trim never evicts one. Empty in older records.
    #[serde(default)]
    pub owed_notices: Vec<OwedNotice>,
    /// Acknowledgements this device still owes to the devices that sent it a notice (their reply had no route yet).
    #[serde(default)]
    pub owed_acks: Vec<OwedAck>,
    /// Strict reading (ADR-0193 section 8), device-local, default off: approve a link only when every other active
    /// device has a deliverable path at that moment.
    #[serde(default)]
    pub link_strict_notice: bool,
    /// Attachments prepared but not yet sent, by BlobID (hex).
    #[serde(default)]
    pub prepared: BTreeMap<Hex, PreparedBlob>,
    /// Recovery requests this verifier has observed, by request digest (hex), bounded. Additive: absent in older
    /// records. The verifier-local interval lives here (ADR-0131/0147/0154).
    #[serde(default)]
    pub recovery_requests: BTreeMap<Hex, RecoveryObsRec>,
    /// Evidence for each completed recovery link in `acs_chain` (policy, request and the interval THIS verifier
    /// credited), so the chain can be replayed. Local, never sent to a peer. Additive.
    #[serde(default)]
    pub recovery_links: Vec<RecoveryLinkRec>,
    /// Set on a profile that has no device or account yet and is waiting to recover one with a recovery key: the
    /// restricted recovery state (RECOVERY_AND_BACKUP_POLICY.md 10.3). Additive.
    #[serde(default)]
    pub recovery_join: Option<RecoveryJoinRec>,
    /// The controller side of the recovery inbox (ADR-0201 section 8.2). Convenience only: nothing in it is trusted.
    #[serde(default)]
    pub recovery_inbox: RecoveryInboxRec,
    /// Drain-only capabilities of superseded epochs (ADR-0226 §1). Kept in the DeviceVault.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub earlier_recovery_inboxes: BTreeMap<u64, EarlierRecoveryInbox>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub earlier_recovery_code_used: bool,
    /// Record floors by scope and locator. A scope-only key is an unreconciled legacy floor (ADR-0225 §3).
    #[serde(default)]
    pub recovery_floors: BTreeMap<Hex, RecordFloorRec>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub retired_recovery_records: Vec<RetiredRecoveryRecord>,
    /// Advisory reconnect work staged with adoption, scoped to this encrypted profile.
    #[serde(default)]
    pub relationship_restore: Option<RelationshipRestore>,
    /// Earlier local messages of a re-linked thread. Display only, outside the live event reducer.
    #[serde(default)]
    pub relationship_history: BTreeMap<String, Vec<Msg>>,
    /// This person's own privacy level, when set. Hardened and Maximum make a contact confirm a recovery of someone
    /// else's account before accepting it; `None` is Recommended (ADR-0190 section 4). Additive.
    #[serde(default)]
    pub privacy_level: Option<crate::api::PrivacyPolicyLevel>,
    /// Ordinary groups (scope `groups`, ADR-0177): the head `GroupControlState` per ConversationID (hex). Additive:
    /// absent in older records.
    #[serde(default)]
    pub groups: BTreeMap<Hex, crate::groups::GroupRec>,
    /// Group crypto state (slice 2): this device's MLS engine snapshot, an OM-owned tagged record. Absent in older
    /// records.
    #[serde(default)]
    pub group_crypto: Option<crate::groups::store::GroupCryptoRec>,
    /// ConversationID (hex) -> the MLS `group_id` (hex), which is random and unrelated to it.
    #[serde(default)]
    pub group_mls_ids: BTreeMap<Hex, Hex>,
    /// The ADR-0163 commit journal, by intent id (hex). Terminal entries are pruned to a short tail.
    #[serde(default)]
    pub group_journal: BTreeMap<Hex, crate::groups::journal::JournalEntry>,
    /// ConversationID (hex) -> the last accepted Commit's `mls_commit_hash` (hex): the idempotency marker.
    #[serde(default)]
    pub group_accepted: BTreeMap<Hex, Hex>,
    /// ConversationID (hex) -> the last few parents this device moved on from, and the better Commit it saw at one of
    /// them, if any (ADR-0367). Bounded. Additive: absent in older records.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_past: BTreeMap<Hex, crate::groups::converge::GroupPast>,
    /// ConversationID (hex) -> when this device's own leaf falls due for a refresh (ms, ADR-0331). Absent: this device
    /// joined the Room and has not refreshed its leaf yet (ADR-0314 rule 3.2). Read only for profile-4 Rooms.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_key_due: BTreeMap<Hex, u64>,
    /// Group invitations in both directions by invite id (hex) (slice 3). Additive.
    #[serde(default)]
    pub group_invites: BTreeMap<Hex, crate::groups::flow::GroupInviteRec>,
    /// ConversationID (hex) -> device id (hex) -> its account and device public key, as this device learned them. Additive.
    #[serde(default)]
    pub group_devices: BTreeMap<Hex, BTreeMap<Hex, crate::groups::flow::GroupDeviceRec>>,
    /// ConversationID (hex) -> the group's text messages as this device holds them. Additive.
    #[serde(default)]
    pub group_msgs: BTreeMap<Hex, Vec<crate::groups::flow::GroupMsg>>,
    /// ConversationID (hex) -> the Room's accepted topic operations in arrival order, replayed into the topic reducer
    /// (ADR-0303 slice 1). Engineering builds only write it; at most 4096 per Room. Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_topic_log: BTreeMap<Hex, Vec<crate::groups::flow::GroupTopicRec>>,
    /// Accepted service and bridge heads and records per Room (ADR-0303 slice 3). Engineering builds only write it;
    /// at most 512 per Room. Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_scope_log: BTreeMap<Hex, Vec<crate::groups::flow::GroupScopeRec>>,
    /// ConversationID (hex) -> service or bridge endpoint ID (hex) -> its principal and key, for the endpoints that are
    /// leaves of the Room (ADR-0309). Never in `group_devices`, which holds people's devices only. Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_scope_members:
        BTreeMap<Hex, BTreeMap<Hex, crate::groups::flow::GroupScopeEndpointRec>>,
    /// Journal intent id -> a prepared service or bridge admit, until its Commit is accepted or abandoned. Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_scope_pending: BTreeMap<String, crate::groups::flow::GroupScopePending>,
    /// ConversationID (hex) -> withdrawn bot endpoint (hex) -> since when (ms) this device has seen it so (ADR-0447).
    /// Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_scope_withdrawn: BTreeMap<Hex, BTreeMap<Hex, u64>>,
    /// Scope events taken this second per (Room, sending device). Memory only.
    #[serde(skip)]
    pub group_scope_rate: BTreeMap<(Hex, Hex), (u64, u32)>,
    /// Conversation id -> LAN key-fetch grants the peer device sent inside the relationship (ADR-0321); at most four
    /// per relationship. Kept across a restart with their own expiry (ADR-0334). Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub lan_fetch_grants: BTreeMap<String, Vec<LanFetchGrant>>,
    /// Agent connections and what was said about them (ADR-0421). Never in a backup or history export.
    #[serde(
        default,
        skip_serializing_if = "crate::flows::agent::AgentState::is_empty"
    )]
    pub agent: crate::flows::agent::AgentState,
    /// This person's own optional profile photo (ADR-0357). It travels to contacts only inside their 1:1 sessions;
    /// a version with no `data` is a removal. Additive: absent in older records.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub my_photo: Option<ProfilePhoto>,
    /// The person lets contacts share their contact card (ADR-0401). Off by default.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub share_contact: bool,
    /// The signed `ContactCapsule` contacts hold while sharing is on, and the sequence that orders its changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub my_card: Option<Hex>,
    #[serde(default)]
    pub my_card_expires_s: u64,
    /// `capsule_digest` of our last few cards, and the introductions already used (ADR-0435).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub my_card_digests: Vec<Hex>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub referrals_seen: Vec<Hex>,
    #[serde(default)]
    pub card_seq: u64,
    /// The `card_seq` each contact device was handed, keyed like `photo_sent`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub card_sent: BTreeMap<String, u64>,
    /// The cards contacts handed this person, by `ConversationID/sender device`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub peer_cards: BTreeMap<String, PeerCard>,
    /// Cards this person pressed Connect on: share id to the ConversationID that started.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub card_connects: BTreeMap<String, String>,
    /// View-once messages this person has opened, so a copy that arrives later cannot be opened again (ADR-0400).
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub opened_once: BTreeSet<String>,
    /// Files another of our devices asked for, waiting for the host's sealed copy (ADR-0407).
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub blob_wants: BTreeSet<Hex>,
    /// Files this device asked its other devices for, and when (ADR-0407).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub blob_asked: BTreeMap<Hex, u64>,
    /// Received files this device put on its own Beacon for another of our devices (ADR-0416), by BlobID.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub blob_copies: BTreeMap<Hex, OwnCopyRec>,
    /// Where another of our devices put a received file this one asked for (ADR-0416), by BlobID.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub blob_places: BTreeMap<Hex, BlobPlaceRec>,
    /// Each contact's latest photo by ConversationID (ADR-0357), kept with its sequence so an older copy never
    /// replaces a newer one. A removal keeps the sequence and drops the picture.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub peer_photos: BTreeMap<String, ProfilePhoto>,
    /// The sequence of `my_photo` already handed to each contact's session, by ConversationID (ADR-0357).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub photo_sent: BTreeMap<String, u64>,
    /// The LAN key-fetch responder's issued table, digests only (ADR-0279, ADR-0334). Engineering builds only write
    /// it. Additive.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lan_issued: Option<LanIssuedTable>,
    /// Group-call id (hex) -> this device's highest join number and next seq in that call, so a restart cannot reuse a
    /// key id or look like a replay (ADR-0293 rules 1 and 6). Nothing secret; at most `GROUP_CALL_COUNTERS` calls.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_call_counters: BTreeMap<Hex, crate::groups::flow::CallCounters>,
    /// Group-call id (hex) -> who is in a running call, so a restart still shows it (ADR-0383). Public keys only; gone
    /// when the call ends. At most `GROUP_CALL_COUNTERS` calls. Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_calls_open: BTreeMap<Hex, crate::calls::group_call::OpenCall>,
    /// Room attachment secrets are held separately from the message projection returned to the host.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_attachments: BTreeMap<Hex, BTreeMap<Hex, crate::groups::flow::RoomAttachment>>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub room_uploads: BTreeMap<OperationId, crate::flows::RoomUpload>,
    /// ConversationID (hex) -> the last event clock (physical ms, logical) this device sent or received in the Room; a
    /// received clock too far ahead is left out. Additive.
    #[serde(default)]
    pub group_hlc: BTreeMap<Hex, (u64, u32)>,
    /// Group carriage (ADR-0189): this device's per-Room routes, other devices' verified routes and the lane inbox.
    #[serde(default)]
    pub group_carriage: crate::groups::carriage::GroupCarriageRec,
    /// Earlier messages for new members: what is owed, what is waiting and what was received (ADR-0431). Additive.
    #[serde(
        default,
        skip_serializing_if = "crate::groups::flow::GroupHistoryRec::is_empty"
    )]
    pub group_history: crate::groups::flow::GroupHistoryRec,
    /// ConversationID (hex) -> announced changes of the Room's settings, oldest first (bounded). Additive.
    #[serde(default)]
    pub group_notices: BTreeMap<Hex, Vec<crate::groups::room::Notice>>,
    /// Who was added or removed, for "recent changes" (ADR-0369); kept apart so that it never pushes a notice out.
    #[serde(default)]
    pub group_member_log: BTreeMap<Hex, Vec<crate::groups::room::Notice>>,
    /// ConversationID (hex) -> Room settings still to be carried out, one Commit at a time. Additive.
    #[serde(default)]
    pub group_room_queue: BTreeMap<Hex, Vec<crate::groups::room::Setting>>,
    /// ConversationID (hex) -> the group photos this device holds, by their reference (ADR-0437). Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_photos: BTreeMap<Hex, Vec<(String, ProfilePhoto)>>,
    /// ConversationID (hex) -> when to ask a member again for the group photo this device missed (ADR-0457). Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_photo_asks: BTreeMap<Hex, crate::groups::flow::PhotoAsk>,
    /// `ConversationID/DeviceID` -> when this device last answered that device's ask (ADR-0457). Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_photo_answered: BTreeMap<String, u64>,
    /// Group links this device answers or has asked to help answer, by `join_ref` (hex) (ADR-0373). Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_links: BTreeMap<Hex, crate::groups::flow::GroupLinkRec>,
    /// Communities by SpaceID (hex): the newest state this device accepted of each (ADR-0415). Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub communities: BTreeMap<Hex, crate::groups::flow::CommunityRec>,
    /// ConversationID (hex) -> what the group last said about its community (ADR-0415). Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_community: BTreeMap<Hex, crate::groups::flow::GroupCommunity>,
    /// Communities (SpaceID, hex) this device asked to join and has not been let into (ADR-0415). Additive.
    #[serde(default, skip_serializing_if = "std::collections::BTreeSet::is_empty")]
    pub communities_asked: std::collections::BTreeSet<Hex>,
    /// People the maker took out of a community (SpaceID, hex -> accounts): their devices' requests to join are not
    /// answered until the maker adds them back (ADR-0424). Kept by the maker's devices only. Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub communities_removed: BTreeMap<Hex, std::collections::BTreeSet<Hex>>,
    /// Requests to join a community that is on hold (SpaceID, hex -> group, account, device), answered when it is
    /// resolved (ADR-0467). Kept by an admin's device. Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub communities_waiting: BTreeMap<Hex, std::collections::BTreeSet<(Hex, Hex, Hex)>>,
    /// Links whose key may be on a device that was taken out as revoked, by `join_ref` (hex): the group, and when (ms)
    /// this device ends the link if nobody else has. Additive.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub group_link_ends: BTreeMap<Hex, (Hex, u64)>,
    /// Requests that came through them and are not decided yet. Additive.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub group_link_in: Vec<crate::groups::flow::LinkAsk>,
    /// How far the account's other devices are on their way into this device's groups (ADR-0380). Additive.
    #[serde(default)]
    pub group_own: crate::groups::flow::OwnDevices,
    /// When this device looks again at what is due to end in a group (ms; ADR-0371). Not kept: looking early is harmless.
    #[serde(skip)]
    pub group_ends_next: BTreeMap<Hex, u64>,
    /// Groups this person has asked to leave and whose removing Commit has not arrived: sending is refused. Additive.
    #[serde(default)]
    pub group_leaving: BTreeSet<Hex>,
    /// Direct-transfer offers by BlobID (hex): large files offered while the other person is online (group G).
    /// Additive: absent in older records.
    #[serde(default)]
    pub direct_offers: BTreeMap<Hex, DirectOfferRec>,
}

/// The restricted state of a recovering device before any account is known to it. It holds the RecoveryRoot (the
/// secret that signs the request later) and the Home address the person gave; it holds no authority and cannot send.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryJoinRec {
    pub operation_id: OperationId,
    pub root: SecretHex,
    pub home: String,
    pub started_ms: u64,
    /// Where the RecoveryStore is (from the sheet, or a place string entered beside a key-only sheet); absent until known.
    #[serde(default)]
    pub place: Option<JoinPlace>,
    /// Redirects followed so far and the (host, scope) pairs visited (ADR-0200 section 6).
    #[serde(default)]
    pub visited: Vec<(String, Hex)>,
    #[serde(default)]
    pub stage: JoinStage,
    /// The padded plaintext of the verified RecoveryRecord (type 36), kept while the recovery is built from it.
    #[serde(default)]
    pub record: Option<SecretHex>,
    /// The owner checkpoint the sheet carried (version 2, ADR-0203 section 1): a minimum known head the owner kept with
    /// the recovery material. Its custody is its only provenance; nothing a Home or the record says replaces it.
    #[serde(default)]
    pub checkpoint: Option<CheckpointRec>,
    /// The place the entered sheet itself named (a redirect changes `place`, never this).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sheet_place: Option<JoinPlace>,
    /// The key of the second code, when the person typed one that belongs to this sheet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relationship_key: Option<SecretHex>,
    /// The sealed contact lists read for the parent head, oldest first (at most four).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sealed_lists: Vec<SealedListRec>,
    /// What the record's evidence amounts to against the checkpoint (ADR-0202 section 1). Advisory data alone is never
    /// enough to adopt anything.
    #[serde(default)]
    pub evidence: EvidenceStage,
    /// The attempt this device started (`RequestRecovery`): tentative device, exact signed request and successor, the
    /// verifier-local timer, vetoes and everything adoption re-checks. Persisted before any use.
    #[serde(default)]
    pub attempt: Option<OwnerAttemptRec>,
    #[serde(default)]
    pub terminal: Option<AttemptState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancelled_floors: Option<CancelledRecoveryFloors>,
}

/// Floor keys survive cancellation without preserving the recovery secret (ADR-0225 §3).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CancelledRecoveryFloors {
    pub keys: BTreeSet<Hex>,
    pub last_sample: Option<crate::host::MonotonicSample>,
    pub credited_ms: u64,
}

/// A controller's recovery inbox bookkeeping. Items wait here for the next tick (which carries the monotonic reading the
/// observations need) and are acknowledged once handed to the verifier. Bounded.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryInboxRec {
    #[serde(default)]
    pub epoch: Option<u64>,
    #[serde(default)]
    pub registered_at_ms: Option<u64>,
    #[serde(default)]
    pub drained_at_ms: Option<u64>,
    #[serde(default)]
    pub registration_refused: bool,
    /// Core's clock at the last register or drain attempt: pacing only, never authority.
    pub last_ms: u64,
    pub in_flight: bool,
    pub pending: Vec<InboxItemRec>,
    pub to_ack: Vec<Hex>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EarlierRecoveryInbox {
    pub host: String,
    pub port: Option<u16>,
    pub cap: SecretHex,
    pub verification_key: Hex,
    pub ended_ms: u64,
    pub last_drain_ms: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InboxItemRec {
    pub id: Hex,
    pub kind: u8,
    pub bytes: Hex,
    #[serde(default)]
    pub home: Option<(String, Option<u16>)>,
}

/// An `OwnerRecoveryCheckpoint` as kept locally. All hex.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointRec {
    pub account_id: Hex,
    pub generation: u64,
    pub acs_hash: Hex,
}

/// An opaque locator's AccountID binding, highest accepted generation and authenticated plaintext digest.
/// The persisted field `lineage` retains its original encoding for migration of scope-only entries.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordFloorRec {
    pub lineage: Hex,
    pub generation: u64,
    pub digest: Hex,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnerHeadObservation {
    pub head: CheckpointRec,
    pub scope: Hex,
    pub record_generation: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RelationshipRestore {
    pub successor: Hex,
    pub record_generation: u64,
    pub candidates: BTreeMap<Hex, ReconnectCandidate>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReconnectCandidate {
    pub conversation_id: Hex,
    pub label: String,
    pub invite_operation_id: Option<OperationId>,
}

impl AppState {
    fn restore_recovery_read_scopes(&mut self) {
        if !self.outbox.iter().any(
            |entry| matches!(&entry.call, NetCall::RecoveryGet { scope, .. } if scope.is_empty()),
        ) {
            return;
        }
        let kit = self.recovery_kit.as_deref().and_then(|hex| {
            let bytes = zeroize::Zeroizing::new(crate::crypto::unhex(hex).ok()?);
            crate::recovery_record::RecoveryKit::from_bytes(&bytes).ok()
        });
        let places = self.recovery_join.iter().flat_map(|join| {
            join.place
                .iter()
                .chain(join.attempt.iter().flat_map(|attempt| &attempt.homes))
        });
        let mut scopes: BTreeMap<_, _> = places
            .map(|p| ((p.host.clone(), p.port), p.scope.clone()))
            .collect();
        if let Some(kit) = kit {
            scopes.insert((kit.host.clone(), kit.port), crate::crypto::hex(&kit.scope));
        }
        for entry in &mut self.outbox {
            if let NetCall::RecoveryGet {
                host, port, scope, ..
            } = &mut entry.call
                && scope.is_empty()
                && let Some(expected) = scopes.get(&(host.clone(), *port))
            {
                scope.clone_from(expected);
            }
        }
    }

    pub(crate) fn close_owner_attempt(&mut self, state: AttemptState) {
        let Some(join) = self.recovery_join.as_mut() else {
            return;
        };
        let approval_op = join
            .attempt
            .take()
            .and_then(|a| a.approval)
            .map(|a| a.operation_id);
        join.root = SecretHex::from(String::new());
        join.record = None;
        join.place = None;
        join.visited.clear();
        join.stage = JoinStage::Found;
        join.terminal = Some(state);
        self.outbox.retain(|e| match &e.purpose {
            Purpose::RecoveryFind
            | Purpose::OwnerRecoveryPost
            | Purpose::OwnerRecoveryRead { .. } => false,
            Purpose::DepositCeremony { operation_id, .. } => {
                Some(operation_id) != approval_op.as_ref()
            }
            Purpose::Ack => !matches!(e.call, NetCall::Deposit { .. }),
            _ => true,
        });
    }

    pub(crate) fn reconnect_invite(
        &self,
        candidate: &ReconnectCandidate,
        now: u64,
    ) -> Option<&InviteRec> {
        let id = candidate.invite_operation_id.as_ref()?;
        self.invites.get(id).filter(|i| {
            !i.revoked
                && i.expires_at > now
                && self.ops.get(id).is_some_and(|op| {
                    !matches!(op.outcome, crate::api::OutcomeClass::Rejected { .. })
                })
        })
    }

    /// Restored chats shown above a live chat with the same contact (ADR-0206 rule 3, ADR-0438). Display only: the
    /// match is the live chat's authenticated peer AccountID, and nothing is copied into the live chat. When several
    /// live chats hold that account, one of them shows the history: an open one before a closed one, then the newest.
    pub(crate) fn relationship_backups(&self, rel: &Relationship) -> Vec<&RestoredChat> {
        let eligible = |r: &Relationship| {
            r.state == RelState::Active && !r.blocked && !r.peer_account_id.is_empty()
        };
        if !eligible(rel) {
            return Vec::new();
        }
        let found: Vec<&RestoredChat> = self
            .restored
            .values()
            .filter(|c| {
                c.peer_account_id == rel.peer_account_id && !self.relationships.contains_key(&c.id)
            })
            .collect();
        if found.is_empty() {
            return found;
        }
        let shown_in = self
            .relationships
            .values()
            .filter(|r| r.peer_account_id == rel.peer_account_id && eligible(r))
            .max_by_key(|r| (r.peer_closed_at.is_none(), r.created_at, &r.id));
        if shown_in.is_some_and(|r| r.id == rel.id) {
            found
        } else {
            Vec::new()
        }
    }

    /// The messages of [`Self::relationship_backups`], oldest first, without any the live chat already holds (or has
    /// deleted) under the same id.
    pub(crate) fn backup_messages(&self, rel: &Relationship) -> Vec<&RestoredMsg> {
        let chats = self.relationship_backups(rel);
        if chats.is_empty() {
            return Vec::new();
        }
        let mut seen: BTreeSet<&str> = rel
            .messages
            .iter()
            .chain(self.relationship_history.get(&rel.id).into_iter().flatten())
            .map(|m| m.id.as_str())
            .collect();
        let mut found: Vec<&RestoredMsg> = chats
            .iter()
            .flat_map(|c| &c.messages)
            .filter(|m| seen.insert(m.id.as_str()))
            .collect();
        // One chat keeps the order its file had; several are merged by time.
        if chats.len() > 1 {
            found.sort_by_key(|m| m.sent_at);
        }
        found
    }
}

/// Where the record's evidence stands against what the owner independently holds.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EvidenceStage {
    /// No pin: a sheet without a checkpoint and no controller. The device stays restricted, even after the timer.
    #[default]
    Unpinned,
    /// A pin exists but the signed states between it and the record's head, or the credentials or a recovery link they
    /// need, are not here. The device stays restricted until a revalidated carrier supplies them.
    NeedsEvidence,
    /// The chain verifies forward from the independently pinned state.
    Pinned,
    /// The record contradicts the pin (another account, a lower head, a different state at the pinned generation).
    Conflict,
}

/// Where the owner's attempt stands.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttemptState {
    /// The request is out and this device's own interval is running.
    #[default]
    Waiting,
    /// A valid veto was observed (terminal, kept even if the Home prunes it).
    Vetoed,
    /// The parent, policy epoch or target is no longer current, or a newer or conflicting head was observed.
    Stale,
    /// The person ended it.
    Cancelled,
}

/// One owner recovery attempt. `obs` is the verifier-local record (digest, exact request, monotonic credit, vetoes and the
/// exact successor): the same shape every controller and contact uses for the same request.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnerAttemptRec {
    /// The tentative device (`Device::to_bytes`), outside `st.device` until the successor is adopted.
    pub device: SecretHex,
    pub obs: RecoveryObsRec,
    pub state: AttemptState,
    /// An authenticated approval reply supplied a newer head with the same recovery policy.
    #[serde(default)]
    pub retry_from_verified_head: bool,
    /// The parent head the request names, its generation, the policy epoch and the target credential hash.
    pub parent: Hex,
    pub parent_generation: u64,
    pub epoch: u64,
    pub target: Hex,
    /// The evidence adoption re-checks: signed states from the first the record held through the parent, the credential
    /// bodies and the policy body.
    pub chain: Vec<Hex>,
    pub creds: Vec<Hex>,
    pub policy: Hex,
    /// Every Home the request is delivered to (host, port), and the exact notice bytes sent to contacts.
    pub homes: Vec<JoinPlace>,
    pub notice: Option<Hex>,
    /// Resend marks already used (1/3 and 2/3 of the interval, ADR-0190 3.1).
    #[serde(default)]
    pub resends: u8,
    /// Wall-clock scheduling hint only. The verifier interval is measured separately.
    #[serde(default)]
    pub last_request_post_ms: Option<u64>,
    /// Credit at the last veto read, and the round of reads in flight (a round answers only itself).
    #[serde(default)]
    pub polled_ms: u64,
    #[serde(default)]
    pub round: u32,
    #[serde(default)]
    pub pending_reads: u32,
    /// The round that includes both kinds of read before adoption.
    #[serde(default)]
    pub reconcile_round: Option<u32>,
    #[serde(default)]
    pub round_conflict: bool,
    #[serde(default)]
    pub competing_heads: Vec<OwnerHeadObservation>,
    #[serde(default)]
    pub competing_heads_full: bool,
    /// A saturated board may have omitted vetoes. A later, pruned board cannot resolve that observation.
    #[serde(default)]
    pub veto_page_full: bool,
    /// The current board round did not receive a response from every known Home.
    #[serde(default)]
    pub round_veto_unanswered: bool,
    /// The record used to prepare this request was absent during reconciliation.
    #[serde(default)]
    pub round_record_missing: bool,
    /// A verified, co-signed successor arrived in the owner-mediated approval exchange.
    #[serde(default)]
    pub controller_approved: bool,
    /// A conflicted snapshot can be replaced only by a newer verified refresh.
    #[serde(default)]
    pub snapshot_conflict_generation: Option<u64>,
    /// Links of the pinned chain that need their recovery evidence (from a controller's evidence), in chain order.
    #[serde(default)]
    pub links: Vec<RecoveryLinkRec>,
    /// This device's side of the approval ceremony with a surviving controller (ADR-0203), once it joined one.
    #[serde(default)]
    pub approval: Option<ApprovalJoin>,
}

impl OwnerAttemptRec {
    pub(crate) fn has_competing_heads(&self) -> bool {
        self.competing_heads_full || !self.competing_heads.is_empty()
    }

    pub(crate) fn can_retry_from_verified_head(&self) -> bool {
        self.state == AttemptState::Stale
            && self.retry_from_verified_head
            && !self.has_competing_heads()
    }
}

/// ADR-0216. A single short-lived account-control exchange, separate from device enrollment and recovery.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ControllerChange {
    pub operation_id: OperationId,
    pub expires_at: u64,
    pub secret: SecretHex,
    pub a_cap: SecretHex,
    pub b_recv: SecretHex,
    pub mailbox: Hex,
    pub relay_uri: String,
    pub origin: Hex,
    pub target: Hex,
    pub parent: Hex,
    pub child: Hex,
    pub remove: bool,
    /// The response queue deposit capability. Absent on the joining device.
    pub response_cap: Option<SecretHex>,
    pub confirmed: bool,
    pub request: Option<Hex>,
    pub recipient_seed: Option<SecretHex>,
    /// Operation 3: a new safety code (ADR-0236). `child` stays empty on the joining device until the preflight verified.
    #[cfg(feature = "recovery-replace-quorum")]
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replace: Option<ReplaceVote>,
}

/// What operation 3 carries beside the shared ceremony fields.
#[cfg(feature = "recovery-replace-quorum")]
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReplaceVote {
    /// From the staged code on the origin, from the private link on the other device.
    pub child_hash: Hex,
    /// The exact preflight plaintext: sent by the origin, or verified by the other device.
    pub preflight: Option<Hex>,
}

/// The controller's side of a recovery approval ceremony (ADR-0203): two queues on its own Home, a fresh secret, and
/// the proposal it was shown. Never an enrollment: it has its own link prefix, keys and message types.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalOffer {
    pub operation_id: OperationId,
    pub secret: SecretHex,
    pub a_mailbox: Hex,
    pub a_route: RelayEntry,
    pub b_mailbox: Hex,
    pub b_route: RelayEntry,
    pub b_recv: Hex,
    pub link: Option<SecretHex>,
    pub created_ms: u64,
    pub expires_at: u64,
    pub state: LinkState,
    /// The request digest of the proposal shown to the person, and the six digits both devices display.
    #[serde(default)]
    pub request_digest: Option<Hex>,
    #[serde(default)]
    pub proposal: Option<Hex>,
    #[serde(default)]
    pub code: Option<String>,
    /// The Home refused the reply for good after the co-signature was made.
    #[serde(default)]
    pub reply_undelivered: bool,
}

impl core::fmt::Debug for ApprovalOffer {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("ApprovalOffer")
            .field("operation_id", &self.operation_id)
            .field("state", &self.state)
            .finish_non_exhaustive()
    }
}

/// The restricted device's side: what it sent, what the controller announced and the evidence chunks received so far.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalJoin {
    pub operation_id: OperationId,
    pub secret: SecretHex,
    pub relay_uri: String,
    pub a_cap: Hex,
    pub b_mailbox: Hex,
    pub b_recv: Hex,
    pub expires_at: u64,
    pub state: LinkState,
    pub proposal: Hex,
    pub code: String,
    /// The authenticated descriptor (its exact bytes) once the reply verified, and the chunks by index.
    #[serde(default)]
    pub descriptor: Option<Hex>,
    #[serde(default)]
    pub chunks: Vec<Option<Hex>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JoinPlace {
    pub host: String,
    #[serde(default)]
    pub port: Option<u16>,
    pub scope: Hex,
}

/// Where the lookup of the account's record stands on a recovering device (ADR-0200 section 8).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JoinStage {
    /// The key says where the account is saved only through a place the person still has to give.
    NeedsPlace,
    /// Asking the Home for the record (also while it cannot be reached: the request is retried).
    #[default]
    Checking,
    /// The record was read and checked; the recovery can be asked for.
    Found,
    /// The same answer for a wrong key and an unknown record.
    NotFound,
    /// The record is there but cannot be used (not readable with this key, or it fails its checks).
    CantRead,
    /// The Home answered with an older record than this device already accepted (the record floor).
    OutOfDate,
    /// Another record at the same generation, or another account under the same place: never used.
    Conflict,
    /// An unrelated lineage cannot displace any of the saved floors.
    FloorTableFull,
}

/// Stored evidence of one completed recovery link (see `control::RecoveryLinkEvidence`). All hex.
/// One kit delivery that is owed until the other main device acknowledges it (ADR-0232).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KitDebt {
    pub digest: Hex,
    pub transfer_id: Hex,
    pub created_ms: u64,
    pub tries: u32,
    pub next_ms: u64,
    pub acked: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryLinkRec {
    pub child_hash: Hex,
    pub policy: Hex,
    pub next_policy: Hex,
    pub request: Hex,
    pub elapsed_seconds: u64,
}

impl AppState {
    /// The stored recovery-link evidence in the form `control::verify_chain_with` takes (undecodable entries dropped,
    /// which can only make the chain fail to verify).
    pub fn link_evidence(&self) -> Vec<crate::control::RecoveryLinkEvidence> {
        let h = |s: &str| crate::crypto::unhex(s).ok();
        self.recovery_links
            .iter()
            .filter_map(|l| {
                Some(crate::control::RecoveryLinkEvidence {
                    child_hash: h(&l.child_hash)?.try_into().ok()?,
                    policy: h(&l.policy)?,
                    next_policy: h(&l.next_policy)?,
                    request: h(&l.request)?,
                    elapsed_seconds: l.elapsed_seconds,
                })
            })
            .collect()
    }
}

/// Where an observed recovery request stands for this verifier.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecoveryObsState {
    Waiting,
    /// A valid veto by a live controller was observed: the request can never complete here.
    Vetoed,
    /// The account moved on (the parent head changed, the target was enrolled or revoked): dropped.
    Stale,
    /// The successor was verified and recorded.
    Completed,
}

/// The recovery-signed successor the recovering device produced, with what a verifier needs to check it
/// (`RECOVERY_AND_BACKUP_POLICY.md` 10.3): the signed child state, the rotated policy body and the new device's
/// credential body. All hex.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoverySuccessorRec {
    pub child: Hex,
    pub next_policy: Hex,
    pub credential: Hex,
}

/// One observed recovery request. `credited_ms` is the ONLY clock: monotonic time durably checkpointed by this
/// verifier since it first saw the request. `first_seen_ms` is a wall-clock display hint, never authority.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryObsRec {
    pub digest: Hex,
    /// The raw `signed-RecoveryRequest`.
    pub request: Hex,
    pub first_seen_ms: u64,
    /// The host's boot session of the last credited reading, and that reading.
    pub boot_session: Hex,
    pub last_mono_ms: u64,
    pub credited_ms: u64,
    /// Raw `signed-RecoveryVeto`s that verified against the head (bounded).
    #[serde(default)]
    pub vetoes: Vec<Hex>,
    /// This device signed one of them.
    #[serde(default)]
    pub own_veto: bool,
    #[serde(default)]
    pub veto_homes: Vec<(String, Option<u16>)>,
    #[serde(default)]
    pub successor: Option<RecoverySuccessorRec>,
    pub state: RecoveryObsState,
}

/// Where a contact stands on one recovery of the peer's account (ADR-0190 section 4).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PeerRecoveryState {
    /// Valid evidence seen, this contact's own interval running, no veto.
    Waiting,
    /// The interval ran with no veto, but a step is missing: the successor, or this contact's own confirmation.
    Ready,
    /// Verified with this verifier's own interval: the pinned head is the successor.
    Accepted,
    /// A valid veto by a live controller was observed.
    Vetoed,
    /// The contact chose "This isn't them". Local only.
    Declined,
    /// The account moved on (the pinned head changed, the target was enrolled or revoked): dropped.
    Stale,
}

impl PeerRecoveryRec {
    /// Still running: `Waiting` or `Ready`.
    pub fn is_live(&self) -> bool {
        matches!(
            self.state,
            PeerRecoveryState::Waiting | PeerRecoveryState::Ready
        )
    }
}

/// The contact's own decision on a tracked recovery.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PeerDecision {
    Declined,
    Confirmed,
}

/// One tracked recovery of a contact's account, per relationship. `obs` is the verifier-local record (digest, raw
/// request, first sighting, monotonic credit, vetoes, held successor); there is no time field anywhere else.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRecoveryRec {
    pub obs: RecoveryObsRec,
    /// The `RecoveryPolicy` body the request's parent state commits to (hex).
    pub policy: Hex,
    pub state: PeerRecoveryState,
    #[serde(default)]
    pub decision: Option<PeerDecision>,
    /// The wall-assisted part of the wait (ADR-0154 section 2, ADR-0313). Local only: never sent, never in a backup.
    #[serde(default, skip_serializing_if = "WallAssist::is_unused")]
    pub wall: WallAssist,
    /// How the accepted wait was counted (ADR-0154 rule 4); set on acceptance.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub timer_basis: Option<TimerBasis>,
}

/// How a verifier's accepted wait was counted (ADR-0154 rule 4). Diagnostic, never peer-visible.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TimerBasis {
    Monotonic,
    WallAssisted,
}

/// A `process_only` contact's wall-assisted credit and the final check that must follow it (ADR-0154 section 2 as
/// completed by ADR-0313): the forward-only wall high-water mark, the wall time credited across runtime segments, the
/// Homes the contact knew for the account before the recovery, and the latest veto-board check.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WallAssist {
    /// The greatest wall time (ms) recorded at any checkpoint of this timer; it only rises. 0: not set yet.
    #[serde(default)]
    pub high_water_ms: u64,
    #[serde(default)]
    pub credited_ms: u64,
    /// `(host, port)` of the account's Homes, from the contact's own relationship when it first saw the request, never
    /// from the notice. Empty: no wall-assisted acceptance (the strict timer).
    #[serde(default)]
    pub homes: Vec<(String, Option<u16>)>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub check: Option<BoardCheck>,
    /// The last round number used (rounds only rise).
    #[serde(default)]
    pub round: u32,
    /// Posix seconds the contact's OWN Beacon gave for this request, first and latest (ADR-0449). 0: none yet. They
    /// only limit the closed time counted; they never add to it.
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub own_first_s: u64,
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub own_last_s: u64,
    /// The contact's Beacon answered that it cannot tell the time (an older one): the phone's clock is used alone.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub own_no_time: bool,
    /// The runtime segment and its monotonic reading when the time was last asked for (a repeat waits a pause).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub own_asked: Option<(Hex, u64)>,
}

impl WallAssist {
    pub fn is_unused(&self) -> bool {
        *self == WallAssist::default()
    }
}

/// One round of veto-board reads (ADR-0313). It counts only in the runtime segment it was started in.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardCheck {
    pub round: u32,
    /// The boot session (runtime segment) the round was started in.
    pub session: Hex,
    /// The segment's monotonic reading when it started (a failed round is retried after a pause).
    pub started_mono_ms: u64,
    /// Reads not answered yet.
    pub pending: u32,
    /// Every Home answered and none of the answers was a full page (a full page may hide a veto).
    pub clean: bool,
}

/// Where a device-link ceremony is, on either side.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkState {
    /// Existing device: the response queue is being opened, there is no link yet.
    Opening,
    WaitingForScan,
    AwaitingApproval,
    /// Authorized; the bounded roster/history handoff is still in progress.
    Transferring,
    Linked,
    Rejected,
    Expired,
    /// New device: the approval did not verify, or the ceremony was refused. Nothing was adopted.
    Failed,
}

impl LinkState {
    pub fn is_terminal(self) -> bool {
        matches!(
            self,
            Self::Linked | Self::Rejected | Self::Expired | Self::Failed
        )
    }
}

/// Local ceremony bookkeeping bounds; summaries expire 24 hours after the original ceremony deadline.
pub const MAX_TERMINAL_LINK_OFFERS: usize = 32;
pub const MAX_ACTIVE_LINK_OFFERS: usize = 4;
pub const LINK_SUMMARY_RETENTION_MS: u64 = 24 * 60 * 60 * 1000;

/// Apply wall-clock retention when the host supplies its current time; loading also enforces hard count bounds.
pub fn prune_link_offers(app: &mut AppState, now_ms: u64) {
    scrub_terminal_links(app);
    app.link_offers.retain(|_, o| {
        !o.state.is_terminal() || now_ms < o.expires_at.saturating_add(LINK_SUMMARY_RETENTION_MS)
    });
}

/// A terminal ceremony retains only its status and public summary (ADR-0192 section 6.4).
/// Shared by every terminal transition and record loading, including older records.
pub fn scrub_terminal_links(app: &mut AppState) {
    use zeroize::Zeroize;
    // Older records can exceed the active bound. Keep the newest bounded set and end the others safely.
    let mut active: Vec<_> = app
        .link_offers
        .iter()
        .filter(|(_, o)| !o.state.is_terminal())
        .map(|(id, o)| (o.created_ms, id.clone()))
        .collect();
    active.sort();
    for (_, id) in active
        .iter()
        .take(active.len().saturating_sub(MAX_ACTIVE_LINK_OFFERS))
    {
        if let Some(o) = app.link_offers.get_mut(id) {
            o.state = LinkState::Expired;
        }
    }
    for o in app
        .link_offers
        .values_mut()
        .filter(|o| o.state.is_terminal())
    {
        o.secret.zeroize();
        o.link.zeroize();
        o.link = None;
        o.a_route.capability.zeroize();
        o.b_route.capability.zeroize();
        o.b_recv.zeroize();
        if let Some(r) = o.request.as_mut() {
            r.code.zeroize();
            r.signing_pk.clear();
            r.ik.clear();
            r.nonce.clear();
            r.request_digest.clear();
            r.resp_x25519.clear();
            r.resp_kem.clear();
        }
        o.introduced.clear();
    }
    let mut terminal: Vec<_> = app
        .link_offers
        .iter()
        .filter(|(_, o)| o.state.is_terminal())
        .map(|(id, o)| (o.created_ms, id.clone()))
        .collect();
    terminal.sort();
    for (_, id) in terminal
        .iter()
        .take(terminal.len().saturating_sub(MAX_TERMINAL_LINK_OFFERS))
    {
        app.link_offers.remove(id);
    }
    if let Some(j) = app.link_join.as_mut().filter(|j| j.state.is_terminal()) {
        j.secret.zeroize();
        j.a_cap.zeroize();
        j.b_recv.zeroize();
        j.code.zeroize();
        j.resp_x25519.zeroize();
        j.resp_kem_seed.zeroize();
        j.resp_key.zeroize();
        j.cont = None;
        if j.approved && j.history_done < j.history_expected {
            j.history_degraded = true;
        }
    }
}

/// What the new device asked for, as the existing device holds it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkRequestRec {
    pub request_id: Hex,
    pub device_id: Hex,
    pub signing_pk: Hex,
    pub ik: Hex,
    pub label: String,
    pub nonce: Hex,
    pub code: String,
    /// SHA-256 of the exact request bytes (hex); the approval binding names it.
    #[serde(default)]
    pub request_digest: Hex,
    pub received_ms: u64,
    /// ADR-0302: the new device's one-time response keys from the request (X25519, ML-KEM-768 encapsulation key).
    #[serde(default)]
    pub resp_x25519: Hex,
    #[serde(default)]
    pub resp_kem: Hex,
    /// ADR-0377: the hash of the new device's own admission secret, when it asks to share this Beacon. Public.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub admission_hash: Hex,
}

/// Where a device admission at the Beacon is (ADR-0377).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AdmissionState {
    /// Asked for, the approval waits.
    Asking,
    Live,
    /// The Beacon was asked to end it.
    Ending,
}

/// An admission this device had the Beacon make for a linked device. Hashes only: the secret is that device's.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceAdmission {
    pub hash: Hex,
    pub relay_uri: String,
    pub state: AdmissionState,
    #[serde(default)]
    pub ask_after_ms: u64,
    /// The approval it was made for failed: it ends whatever devices the account lists.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unused: bool,
}

/// The existing device's side of a ceremony: two queues on its own Home (request: it drains; response: it deposits).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkOffer {
    pub operation_id: OperationId,
    /// The one-time ceremony key (16 bytes). Never leaves the two devices; absent from every log.
    pub secret: SecretHex,
    pub a_mailbox: Hex,
    pub a_route: RelayEntry,
    pub b_mailbox: Hex,
    pub b_route: RelayEntry,
    /// Receive capability of the response queue, handed to the new device in the link.
    pub b_recv: Hex,
    pub link: Option<String>,
    pub created_ms: u64,
    pub expires_at: u64,
    pub state: LinkState,
    pub request: Option<LinkRequestRec>,
    /// The new device's introductions (one per conversation) have been received for these conversations.
    #[serde(default)]
    pub introduced: Vec<String>,
    /// History chunks (`DeviceHistorySnapshot`, multi-device phase 5) deposited for the new device at approval.
    #[serde(default)]
    pub history_sent: u32,
    /// Roster entries (conversations handed over) at approval; the secret is kept until their introductions are in.
    #[serde(default)]
    pub roster_sent: u32,
    /// The Home refused the approval message for good after the approval committed: the new device never received it.
    #[serde(default)]
    pub approval_undelivered: bool,
}

/// The sender's repeat plan for a ceremony whose evidence is several pieces (a manifest and its chunks): the sealed pieces
/// exactly as first sent, in order (manifest first), the route to the receiver's queue, and how many of the repeats at one,
/// two, three and four fifths of the exchange's life have run (ADR-0226 section 5). The receiver announces nothing.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceRepeat {
    pub route: RelayEntry,
    pub sealed: Vec<String>,
    pub start_ms: u64,
    pub expires_at: u64,
    pub done: u8,
}

/// Repeats of ceremony evidence, at one fifth of the remaining life each (ADR-0226 section 5).
pub const EVIDENCE_REPEATS: u8 = 4;

/// The new device's side of a ceremony.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkJoin {
    pub operation_id: OperationId,
    pub secret: SecretHex,
    pub relay_uri: String,
    /// Deposit capability of the request queue (from the link).
    pub a_cap: Hex,
    pub b_mailbox: Hex,
    pub b_recv: Hex,
    pub created_ms: u64,
    pub expires_at: u64,
    pub label: String,
    pub nonce: Hex,
    pub request_id: Hex,
    pub code: String,
    /// SHA-256 of the request bytes sent (hex).
    #[serde(default)]
    pub request_digest: Hex,
    /// Digests of roster entries already counted (replays are no-ops).
    #[serde(default)]
    pub roster_seen: Vec<String>,
    pub state: LinkState,
    /// The approval verified; roster messages still expected (conversations handed over).
    #[serde(default)]
    pub approved: bool,
    #[serde(default)]
    pub roster_expected: u32,
    #[serde(default)]
    pub roster_done: u32,
    /// The existing device's DeviceID, from the verified approval.
    #[serde(default)]
    pub approver: Hex,
    /// History chunks the approval announced, how many arrived, how many were ignored whole (unknown codec or
    /// invalid), and how many messages they added.
    #[serde(default)]
    pub history_expected: u32,
    #[serde(default)]
    pub history_done: u32,
    #[serde(default)]
    pub history_ignored: u32,
    #[serde(default)]
    pub history_messages: u32,
    /// Chunk indices already counted: each index counts once, so a replayed frame cannot stand
    /// in for a withheld one, and the missing set (`0..history_expected` minus this) stays known.
    #[serde(default)]
    pub history_seen: Vec<u32>,
    /// The ceremony ended (its time ran out) with chunk indices still missing: an explicit, final degraded end state.
    /// Nothing is retried; the device keeps what arrived and the person is told the history is partial.
    #[serde(default)]
    pub history_degraded: bool,
    /// A continuation approval (ADR-0195) waiting for the rest of the chain and credentials. Nothing is adopted while
    /// this is set; it is cleared at every end of the ceremony.
    #[serde(default)]
    pub cont: Option<LinkCont>,
    /// ADR-0302: the one-time X25519 secret and ML-KEM-768 seed whose public keys the request carried (keys 7, 8), and
    /// the response key derived from the approval. Everything after the approval is sealed under that key. All three
    /// are wiped at every end of the ceremony.
    #[serde(default)]
    pub resp_x25519: SecretHex,
    #[serde(default)]
    pub resp_kem_seed: SecretHex,
    #[serde(default)]
    pub resp_key: SecretHex,
    /// ADR-0377: the request carried the hash of this device's own admission secret.
    #[serde(default)]
    pub shares_beacon: bool,
}

/// The new device's buffer for a continuation approval: the approval as received, its manifest, and the chunks so far.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LinkCont {
    /// The approval message plaintext (hex); it is verified in full only when every chunk is in.
    pub approval: Hex,
    pub digest: Hex,
    pub states: u32,
    pub creds: u32,
    pub chunks: u32,
    /// `(index, chunk plaintext hex)`, one per index.
    pub got: Vec<(u32, Hex)>,
}

/// Where a notice owed to another device stands. An acknowledged notice is deleted, and so is one whose device a
/// verified head revoked or removed, so neither is a state.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum OwedState {
    /// A session send is in the outbox or accepted; unacknowledged it is sent again on a schedule.
    Queued,
    /// No path to the device yet.
    Waiting,
    /// The device is quarantined; delivery is owed from the moment it is active again.
    Held,
}

/// An acknowledgement of a notice, waiting for a route to the device that sent it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwedAck {
    pub sibling_device_id: Hex,
    pub notice_digest: Hex,
}

/// A durable, unacknowledged `DeviceEnrollmentNotice` owed to one other device (ADR-0193).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwedNotice {
    pub sibling_device_id: Hex,
    /// Hash of the AccountControlState the enrollment created.
    pub enrollment_state_hash: Hex,
    /// SHA-256 of the signed notice (what the acknowledgement names).
    pub notice_digest: Hex,
    /// The signed notice itself, so it is never lost to the display trim.
    pub notice: Hex,
    pub created_at: u64,
    pub attempts: u32,
    pub last_attempt_at: u64,
    pub state: OwedState,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoticeRec {
    pub device_id: Hex,
    pub label: String,
    pub at: u64,
    /// The signed `DeviceEnrollmentNotice` (hex) this record was made from: a device that later approves a link hands
    /// it to a sibling that missed that enrollment (one notice per enrollment). Empty for a record made before this
    /// field existed.
    #[serde(default)]
    pub signed: String,
}

/// Admission accounting for requests arriving at invite mailboxes (ADR-0181 section 5). Wall-clock milliseconds,
/// guarded by `high_water_ms`, which never moves backwards, so a clock set back cannot reopen a window.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstContactLimiter {
    /// Admission times of the last 24 hours (at most 100).
    pub admitted: Vec<u64>,
    pub high_water_ms: u64,
    /// Requests silently dropped since the notice window began.
    pub dropped: u32,
    pub last_drop_ms: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfirmationRec {
    pub operation_id: OperationId,
    pub nonce: Hex,
    pub intent_kind: String,
    pub target: String,
    pub expires_at: u64,
    /// For `ChangePrivacyPolicy` only: the rank of the person's level when the nonce was issued. The change runs only while
    /// the level still has that rank, so a nonce issued for a tightening can never apply as a loosening (D130).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_rank: Option<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceMeta {
    pub label: String,
    pub enrolled_at: u64,
}

#[derive(Clone, Debug)]
pub struct ProfileState {
    /// Pack inventory has its own DeviceVault record and stays outside account state.
    pub(crate) expressive_packs: crate::expressive::Packs,
    pub(crate) calls: crate::calls::Calls,
    pub generation: String,
    pub device: Option<Device>,
    pub app: AppState,
}

impl ProfileState {
    pub fn empty(generation: String) -> Self {
        ProfileState {
            expressive_packs: Default::default(),
            calls: crate::calls::Calls::default(),
            generation,
            device: None,
            app: AppState {
                version: APP_VERSION,
                ..AppState::default()
            },
        }
    }

    pub fn encode(&self) -> Result<BTreeMap<String, Vec<u8>>, CoreError> {
        // Deterministic CBOR {0: device state or null, 1: app state JSON}.
        let device = self
            .device
            .as_ref()
            .map(|d| V::B(d.to_bytes()))
            .unwrap_or(V::Null);
        let app =
            serde_json::to_vec(&self.app).map_err(|_| CoreError::CorruptState("encode app"))?;
        let bytes = cbor::encode(&V::M(vec![(0, device), (1, V::B(app))]));
        let mut records = BTreeMap::from([(REC_STATE.to_string(), bytes)]);
        self.encode_pack_record(&mut records)?;
        Ok(records)
    }

    pub(crate) fn encode_pack_record(
        &self,
        records: &mut BTreeMap<String, Vec<u8>>,
    ) -> Result<(), CoreError> {
        if self.expressive_packs.is_empty() {
            records.remove(REC_EXPRESSIVE_PACKS);
        } else {
            let packs = serde_json::to_vec(&self.expressive_packs)
                .map_err(|_| CoreError::CorruptState("encode expressive packs"))?;
            records.insert(REC_EXPRESSIVE_PACKS.into(), packs);
        }
        Ok(())
    }

    pub fn decode(generation: String, records: &[Record]) -> Result<Self, CoreError> {
        let mut st = ProfileState::empty(generation);
        let mut seen = BTreeSet::new();
        for r in records {
            if !seen.insert(r.key.as_str()) {
                return Err(CoreError::CorruptState("duplicate record"));
            }
            if r.key == REC_EXPRESSIVE_PACKS {
                st.expressive_packs = serde_json::from_slice(&r.value)
                    .map_err(|_| CoreError::CorruptState("expressive packs"))?;
                continue;
            }
            if r.key != REC_STATE {
                continue; // unknown records belong to a newer client; preserved by the host, ignored here
            }
            let corrupt = |_| CoreError::CorruptState("state record");
            let v = cbor::decode(&r.value).map_err(corrupt)?;
            let device = v.get(0).map_err(corrupt)?;
            if !device.is_null() {
                st.device =
                    Some(Device::from_bytes(device.b().map_err(corrupt)?).map_err(corrupt)?);
            }
            let mut app: serde_json::Value =
                serde_json::from_slice(v.get(1).and_then(|x| x.b()).map_err(corrupt)?)
                    .map_err(|_| CoreError::CorruptState("app state"))?;
            match app.get("version").and_then(|x| x.as_u64()) {
                Some(v) if v == u64::from(APP_VERSION) => {}
                Some(2) => {
                    migrate_v2(&mut app);
                    migrate_v3(&mut app);
                    migrate_v4(&mut app);
                }
                Some(3) => {
                    migrate_v3(&mut app);
                    migrate_v4(&mut app);
                }
                Some(4) => migrate_v4(&mut app),
                _ => return Err(CoreError::CorruptState("unsupported app state version")),
            }
            if let Some(attempt) = app.pointer_mut("/recoveryJoin/attempt")
                && attempt.get("roundConflict").and_then(|v| v.as_bool()) == Some(true)
                && attempt.get("competingHeads").is_none()
            {
                attempt["competingHeadsFull"] = serde_json::Value::Bool(true);
            }
            st.app =
                serde_json::from_value(app).map_err(|_| CoreError::CorruptState("app state"))?;
        }
        scrub_terminal_links(&mut st.app);
        if let Some(attempt) = st
            .app
            .recovery_join
            .as_ref()
            .and_then(|j| j.attempt.as_ref())
            && attempt.state != AttemptState::Waiting
            && !attempt.can_retry_from_verified_head()
        {
            st.app.close_owner_attempt(attempt.state);
        }
        st.app.restore_recovery_read_scopes();
        Ok(st)
    }
}

/// Version 2 -> 3 (ADR-0181). First contact changed shape (intro identity, hidden requester account, a new link
/// format), so anything that cannot complete under the new flow is dropped: pending introductions, unused invites
/// (their old-format links are no longer valid), relationships that are not yet `active` and the outbox entries
/// that belonged to them. Operations whose network work is dropped end `Rejected(stale_state)`. `active`
/// relationships, messages, keys and the account are untouched.
fn migrate_v2(app: &mut serde_json::Value) {
    use serde_json::{Value, json};
    let Some(o) = app.as_object_mut() else { return };
    o.insert("version".into(), json!(3));
    o.insert("intros".into(), json!({}));
    if let Some(Value::Object(invites)) = o.get_mut("invites") {
        for inv in invites.values_mut() {
            if inv.get("used") != Some(&json!(true)) {
                inv["revoked"] = json!(true);
            }
        }
    }
    let mut dropped_convs: Vec<String> = vec![];
    if let Some(Value::Object(rels)) = o.get_mut("relationships") {
        rels.retain(|id, r| {
            let keep = r.get("state") == Some(&json!("active"));
            if !keep {
                dropped_convs.push(id.clone());
            }
            keep
        });
    }
    let mut stale_ops: Vec<String> = vec![];
    if let Some(Value::Array(outbox)) = o.get_mut("outbox") {
        outbox.retain(|e| {
            let p = &e["purpose"];
            let kind = p.get("purpose").and_then(|x| x.as_str()).unwrap_or("");
            let conv = p
                .get("conversationId")
                .and_then(|x| x.as_str())
                .unwrap_or("");
            let drop = matches!(
                kind,
                "resolve_invite"
                    | "put_invite"
                    | "deposit_request"
                    | "fetch_peer_keys"
                    | "deposit_hello"
            ) || (kind == "deposit_keys" && dropped_convs.iter().any(|c| c == conv));
            if drop && let Some(op) = p.get("operationId").and_then(|x| x.as_str()) {
                stale_ops.push(op.to_string());
            }
            !drop
        });
    }
    if let Some(Value::Object(ops)) = o.get_mut("ops") {
        for op in stale_ops {
            if let Some(r) = ops.get_mut(&op) {
                r["outcome"] = json!({"kind": "Rejected", "reason": "stale_state"});
            }
        }
    }
}

/// Version 3 -> 4 (audit M1, deviation D1). Delivery keys used to be bound to the fixed stand-in route
/// `om-core:mailbox/v0` plus the 16-byte mailbox; they are now bound to a `RelayEntry` the host's provider adapter
/// allocated. Nothing that already exists can be re-bound (a binding is a signed, peer-held commitment), so every
/// relationship, pending introduction and request keeps the stand-in as an explicit *legacy* entry: its keys keep
/// verifying, its sends keep going to the same capability, and only new relationships use real routes.
/// `peer_mailbox` (a hex capability) becomes `peer_relays`; `my_mailbox` gains `my_relays`.
fn migrate_v3(app: &mut serde_json::Value) {
    use serde_json::{Value, json};
    let legacy = |mailbox: &Value| -> Value {
        json!({"relayUri": crate::crypto::delivery::CORE_ROUTE_URI, "capability": mailbox, "priority": 0, "expiresAt": 0})
    };
    let Some(o) = app.as_object_mut() else { return };
    o.insert("version".into(), json!(APP_VERSION));
    if let Some(Value::Object(rels)) = o.get_mut("relationships") {
        for r in rels.values_mut() {
            let mine = r.get("myMailbox").cloned().unwrap_or(Value::Null);
            let peer = r.get("peerMailbox").cloned().unwrap_or(Value::Null);
            r["myRelays"] = json!({"entries": [legacy(&mine)]});
            r["peerRelays"] =
                json!({"entries": if peer.is_string() { vec![legacy(&peer)] } else { vec![] }});
            if let Some(m) = r.as_object_mut() {
                m.remove("peerMailbox");
            }
        }
    }
    if let Some(Value::Object(intros)) = o.get_mut("intros") {
        for i in intros.values_mut() {
            let peer = i.get("peerMailbox").cloned().unwrap_or(Value::Null);
            i["peerRoute"] = legacy(&peer);
            if let Some(m) = i.as_object_mut() {
                m.remove("peerMailbox");
            }
        }
    }
}

/// Version 4 -> 5 (D22). A relationship polled exactly one mailbox, `myMailbox`, whose route was the single entry of
/// `myRelays`; both now live in `myBoxes`. The signed lineages start empty: until the peer publishes a signed RelaySet,
/// its one route stands as an implicit set, and ours is signed the first time we change it.
fn migrate_v4(app: &mut serde_json::Value) {
    use serde_json::{Value, json};
    let Some(o) = app.as_object_mut() else { return };
    o.insert("version".into(), json!(APP_VERSION));
    if let Some(Value::Object(rels)) = o.get_mut("relationships") {
        for r in rels.values_mut() {
            let route = r["myRelays"]["entries"]
                .as_array()
                .and_then(|a| a.first())
                .cloned();
            let mb = r.get("myMailbox").cloned().unwrap_or(Value::Null);
            r["myBoxes"] = match route {
                Some(route) => json!([{"mailbox": mb, "route": route}]),
                None => json!([]),
            };
        }
    }
}

/// Writes needed to move a store from `old` to `new` (changed or new keys only).
pub fn diff(old: &BTreeMap<String, Vec<u8>>, new: &BTreeMap<String, Vec<u8>>) -> Vec<Write> {
    new.iter()
        .filter(|(k, v)| old.get(*k) != Some(*v))
        .map(|(k, v)| Write {
            key: k.clone(),
            value: Some(v.clone()),
        })
        .chain(old.keys().filter(|k| !new.contains_key(*k)).map(|k| Write {
            key: k.clone(),
            value: None,
        }))
        .collect()
}

/// A nickname (ADR-0196): already trimmed, 1 to 64 characters, no control characters and no bidirectional controls, so
/// it cannot rewrite the text around it (IS-03). Anything else is kept exactly as typed.
pub fn valid_nickname(n: &str) -> bool {
    let len = n.chars().count();
    (1..=64).contains(&len)
        && n == n.trim()
        && !n.chars().any(|c| {
            c.is_control()
                || matches!(c, '\u{061C}' | '\u{200E}' | '\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2066}'..='\u{2069}')
        })
}
