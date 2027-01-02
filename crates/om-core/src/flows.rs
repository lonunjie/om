// SPDX-License-Identifier: MPL-2.0
//! Core transitions: every function here runs inside one staged transaction (`Tx`), so a failed host commit
//! discards all of it and nothing is released. The persisted outbox carries the external effects; a transition
//! never performs I/O. First contact follows INVITES_INTROGATE_AND_SPAM.md as far as pass 1 goes (see
//! docs/reports/2026-10-28-core-kernel-m1-status.md "Spec questions" for what is deliberately not built).

use crate::api::*;
use crate::control;
use crate::crypto::binding::{self, Acs, PeerView, RelationshipContext};
use crate::crypto::cbor::{self, V};
use crate::crypto::delivery::{self, KeyMaterial};
use crate::crypto::rng::{CryptoRng, RngCore, arr32};
use crate::crypto::sig::{digest, ds_hash};
use crate::crypto::{self, PROFILE_V1, hex, hpke, unhex};
use crate::events::{self, Hlc};
use crate::host::{CoreError, MailboxKind, NetCall, NetError, NetResult};
use crate::intro;
use crate::present;
use crate::relayset::{self, Lineage, Node, Offer, Record};
use crate::route::{RelayEntry, RelaySet, RouteOffer};
use crate::state::*;
use std::sync::OnceLock;

mod calls;
mod contact_card;
mod delete_local;
pub(crate) use calls::eligible_call_device;
pub(crate) use contact_card::{fill_card, held_card};
mod address;
pub(crate) use address::{address_views, lookup_view};
mod blobs;
mod ceremony;
pub(crate) mod controller_change;
#[cfg(feature = "recovery-replace-quorum")]
mod controller_replace;
mod device_admission;
mod expressive;
mod group_links;
pub(crate) use blobs::{presentation_of, read_attachments};
pub use expressive::RoomUpload;
pub(crate) use group_links::link_op;
pub(crate) mod agent;
mod forward;
mod group_lane;
#[cfg(feature = "local-delivery")]
pub(crate) mod lan_delivery;
#[cfg(feature = "local-delivery")]
pub(crate) mod lan_grant;
pub(crate) mod live;
mod multi;
mod owed;
mod own_devices;
mod own_files;
pub(crate) mod photo;
pub(crate) mod pool;
pub(crate) mod preferences;
mod presence;
mod receipts;
mod recovery_approval;
mod recovery_attempt;
#[cfg(feature = "fuzz-entry")]
pub mod recovery_fuzz;
mod recovery_inbox;
mod recovery_kit_sync;
mod recovery_owner;
mod recovery_peer;
mod recovery_rotate;
mod recovery_second_code;
mod recovery_watch;
mod recovery_writer;
mod reset;
mod seen;
pub use seen::SeenRec;
pub use synced::Synced;
pub(crate) mod social;
pub(crate) mod synced;
mod view_once;

pub(crate) use blobs::{attachment_view, attachment_views, presentation, rec_ref};
use ceremony::KIND_ENROLLED;
pub use ceremony::{
    history_view, notice_views, offer_view, pending_requests,
    poll_targets as ceremony_poll_targets, request_view,
};
use multi::{Inner, KIND_ACS_REQUEST, KIND_ACS_UPDATE};
use owed::KIND_ENROLLED_ACK;
pub use recovery_approval::{approval_join_view, approval_offer_view};
use recovery_peer::KIND_RECOVERY_VETO;
pub use recovery_peer::{MAX_NOTICE_BYTES, build_notice};
pub(crate) use recovery_watch::request_views;
pub(crate) use social::reaction_views;
pub(crate) use view_once::media_of as view_once_media;

/// What an introduction service holds for an invite or a group link, verified.
struct IntroRecord {
    intro_pk: Vec<u8>,
    desc: intro::DescriptorInfo,
    ticket: intro::TicketInfo,
    request_key: Vec<u8>,
}

/// Verify the record of descriptor `id` under the intro key a link committed to with `digest`: descriptor and ticket are
/// signed by that key, belong together and have not ended. The caller checks the ticket's id.
fn read_intro_record(
    record: &[u8],
    digest: &[u8; 32],
    id: &[u8; 16],
    now_s: u64,
) -> Result<IntroRecord, RejectReason> {
    use RejectReason::*;
    let parsed = (|| -> Result<_, crypto::Error> {
        if record.len() > 60_000 {
            return Err(crypto::Error::Decode("introduction record too large"));
        }
        let v = cbor::decode(record)?;
        // The link commits to the digest of the intro key: check that before verifying any signature.
        let pk = v.get(3)?.b()?.to_vec();
        if intro::key_digest(&pk) != *digest {
            return Err(crypto::Error::Binding("intro key is not the linked one"));
        }
        let d = intro::open_intro(v.get(1)?.b()?, intro::LBL_DESCRIPTOR_SIG, &pk)?;
        let t = intro::open_intro(v.get(2)?.b()?, intro::LBL_TICKET_SIG, &pk)?;
        let desc = intro::read_descriptor(&d.body)?;
        let ticket = intro::read_ticket(&t.body)?;
        Ok((pk, d, t, desc, ticket))
    })();
    let (intro_pk, d, t, desc, ticket) = parsed.map_err(|_| IntegrityFailure)?;
    let request_key = (desc.request_key.clone())
        .filter(|k| k.len() == hpke::NPK)
        .ok_or(IntegrityFailure)?;
    if desc.descriptor_id != *id
        || ticket.service_binding != *digest
        || ticket.request_key.as_deref() != Some(request_key.as_slice())
        || registry()
            .check_body("ContactDescriptor", &d.body_bytes)
            .is_err()
        || registry()
            .check_body("IntroductionTicket", &t.body_bytes)
            .is_err()
    {
        return Err(IntegrityFailure);
    }
    if desc.expires_at_s <= now_s || ticket.expires_at_s <= now_s {
        return Err(Expired);
    }
    Ok(IntroRecord {
        intro_pk,
        desc,
        ticket,
        request_key,
    })
}

pub const INVITE_TTL_MS: u64 = 7 * 24 * 60 * 60 * 1000;
pub const BUNDLE_TTL_S: u64 = 90 * 24 * 60 * 60;
pub const MAX_MESSAGE_CHARS: usize = 8000;
/// Messages one "delete for me" names at most.
pub const MAX_DELETE_AT_ONCE: usize = 100;
pub const MAX_LABEL_CHARS: usize = 64;
/// The most texts kept for one contact while their account recovery is pending (D132). The design names no bound.
pub const MAX_HELD_FOR_RECOVERY: usize = 64;
const ONE_TIME_KEYS: usize = 10;
/// Publish a fresh batch of one-time prekeys when fewer than this many of either kind remain locally.
const REPLENISH_BELOW: usize = 4;
const KIND_HELLO: u64 = 2;
/// Post-acceptance control message carrying the sender's signed `SealedDeliveryKeyRecord` (ADR-0142 section 9).
const KIND_KEYS: u64 = 3;
/// Delivery keys live as long as a signed prekey bundle; a sealed wrapper lives a week (never past its key).
pub const DELIVERY_KEY_TTL_S: u64 = 90 * 24 * 60 * 60;
pub const WRAPPER_TTL_S: u64 = 7 * 24 * 60 * 60;
/// Request-scoped bootstrap key lifetime (the bootstrap acceptance deadline is the earlier of route and key expiry).
pub const BOOTSTRAP_TTL_S: u64 = 7 * 24 * 60 * 60;
/// Clock class: wall clock on both sides (display and expiry hints only, never authority). A requester whose clock
/// runs ahead of ours by up to this much is still accepted; anything longer than `BOOTSTRAP_TTL_S` plus this is not
/// (SEALED_SENDER_DELIVERY_PROFILE.md section 7: the request deadline is min(route, key)).
pub const BOOTSTRAP_CLOCK_SKEW_S: u64 = 60 * 60;
/// ADR-0146: at most this many distinct bootstrap wrappers are ever admitted for one request.
pub const MAX_BOOTSTRAP_CANDIDATES: usize = 8;
const LBL_REQUEST_KEY: &str = "OM-REQUEST-KEY-HASH-v1";
/// First contact (ADR-0181): the inviter's Accept (bootstrap response) and the requester's Bind.
const KIND_ACCEPT: u64 = 4;
const KIND_BIND: u64 = 5;
/// Post-acceptance control message carrying the sender's next signed `RelaySet` and the signed delivery-key records
/// for its routes (MULTI_RELAY_AND_DELIVERY_RESILIENCE 2.1 and 2.2). Also optional key 7 of the Accept and the Bind:
/// the sender's genesis (version 1) RelaySet.
const KIND_RELAYSET: u64 = 6;
/// The peer adopted a RelaySet version of ours: `{0: 7, 1: record hash}`. It is what lets us stop polling a dropped
/// route (the "ack" of add/overlap/ack/drain/revoke) without the relay learning anything.
const KIND_RELAYSET_ACK: u64 = 7;
/// Deposits that make no progress this many times in a row move to the peer's next route (same inner envelope).
pub const FAILOVER_AFTER: u32 = 2;
/// A queued 1:1 deposit whose sealed wrapper has less than `WRAPPER_TTL_S` minus this left (it was written offline, or
/// the peer's Home was unreachable for a while) is sealed afresh before it goes out, so a message written on a week
/// without signal is never refused as `expired` and the Home keeps it for a full retention from the day it arrives
/// (SEALED_SENDER_DELIVERY_PROFILE section 7: a newly sealed wrapper, a fresh `delivery_id`, the same inner EventID).
pub const WRAPPER_REFRESH_S: u64 = 24 * 60 * 60;
/// A route the sender failed over from is tried last for this long.
pub const UNHEALTHY_MS: u64 = 10 * 60 * 1000;
/// A route dropped from our RelaySet is still polled this long (add/overlap/ack/drain/revoke; R-187's 30-day floor).
pub const OVERLAP_MS: u64 = 30 * DAY_MS;
/// Once the peer is seen using a newer route, a dropped route stays open this much longer for stragglers.
pub const ACK_GRACE_MS: u64 = DAY_MS;
/// A renewed RelaySet the peer has not acknowledged is sent again after this long (ADR-0350): a little under the week
/// a sealed wrapper lives at the Home, so a peer that was away when it went out still finds one waiting.
pub const SET_RESEND_MS: u64 = 6 * DAY_MS;
/// Delivery keys kept per relationship for the peer's routes other than the first (bounded).
const MAX_PEER_KEYS: usize = 32;
pub const HOUR_MS: u64 = 60 * 60 * 1000;
const DAY_MS: u64 = 24 * HOUR_MS;
/// Requests admitted to expensive work per rolling hour and day (Core-local, persisted; ADR-0181 section 5).
pub const FIRST_CONTACT_PER_HOUR: usize = 20;
pub const FIRST_CONTACT_PER_DAY: usize = 100;
/// A first-contact request about to be sealed: the verified parts of an invite's or an address's descriptor and ticket.
struct OutgoingRequest {
    ticket16: [u8; 16],
    request_key: Vec<u8>,
    peer_intro_pk: Vec<u8>,
    service: String,
    label: String,
    payload_limit: u64,
    /// The invite id to remember as used (an invite is accepted once); none for an address.
    accepted_invite: Option<String>,
    /// A signed introduction to pass on to the person asked (ADR-0435).
    referral: Option<Vec<u8>>,
}

/// An ACS chain from a peer that is not yet bound is refused above this many entries. Local resource policy, not a
/// protocol rule (the protocol cap is 64 links); a client may raise it (ADR-0181 section 6).
pub const FIRST_CONTACT_MAX_CHAIN: usize = 16;
/// A destructive-intent confirmation nonce lives this long and is spent by its first use (ADR-0181 section 8).
pub const CONFIRMATION_TTL_MS: u64 = 5 * 60 * 1000;
const MAX_CONFIRMATIONS: usize = 16;

/// The head state, the signed chain that leads to it and every credential the account has committed to.
type AcsHead = (Acs, Vec<Vec<u8>>, Vec<Vec<u8>>);

pub fn registry() -> &'static om_codec::Registry {
    static R: OnceLock<om_codec::Registry> = OnceLock::new();
    R.get_or_init(om_codec::Registry::load)
}

// ---------------------------------------------------------------------------------------------- small codecs

const B64: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

pub fn b64url(b: &[u8]) -> String {
    let mut out = String::new();
    for c in b.chunks(3) {
        let n = (c[0] as u32) << 16
            | (*c.get(1).unwrap_or(&0) as u32) << 8
            | *c.get(2).unwrap_or(&0) as u32;
        for i in 0..=c.len() {
            out.push(B64[(n >> (18 - 6 * i) & 63) as usize] as char);
        }
    }
    out
}

pub fn unb64url(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let (mut acc, mut bits) = (0u32, 0u32);
    for ch in s.bytes() {
        let v = B64.iter().position(|&x| x == ch)? as u32;
        acc = acc << 6 | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits & 0xff) as u8);
        }
    }
    // canonical: leftover bits must be zero and the length must be a valid unpadded length
    (s.len() % 4 != 1 && acc & ((1 << bits) - 1) == 0).then_some(out)
}

/// `om:invite/<token>`: the same strict grammar as `parseInviteLink` in the platform API.
pub fn parse_invite_token(input: &str) -> Option<&str> {
    let s = input.trim();
    if s.len() > 512 {
        return None;
    }
    let t = s.strip_prefix("om:invite/")?;
    ((16..=480).contains(&t.len())
        && t.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_'))
    .then_some(t)
}

fn h16(s: &str) -> Result<[u8; 16], CoreError> {
    unhex(s)
        .ok()
        .and_then(|v| v.try_into().ok())
        .ok_or(CoreError::CorruptState("bad id"))
}
fn h32(s: &str) -> Result<[u8; 32], CoreError> {
    unhex(s)
        .ok()
        .and_then(|v| v.try_into().ok())
        .ok_or(CoreError::CorruptState("bad key"))
}
fn hb(s: &str) -> Result<Vec<u8>, CoreError> {
    unhex(s).map_err(|_| CoreError::CorruptState("bad hex"))
}

/// What a contact is called when they gave no name of their own.
pub(crate) const UNNAMED_CONTACT: &str = "New contact";

/// Display names come from a peer: bounded, no control characters.
pub fn sanitize_label(s: &str) -> String {
    s.chars()
        .filter(|c| !c.is_control())
        .take(MAX_LABEL_CHARS)
        .collect::<String>()
        .trim()
        .to_string()
}

/// Recovery key display: 32 random bytes plus a 3-byte check, RFC 4648 base32, 14 groups of 4 (transcription aid only).
fn recovery_groups(root: &[u8; 32]) -> Vec<SecretHex> {
    let chk = crypto::sha256(&[b"OM-RECOVERY-KEY-DISPLAY-CHECK", root]);
    let mut raw = zeroize::Zeroizing::new(root.to_vec());
    raw.extend_from_slice(&chk[..3]);
    const A: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let mut s = zeroize::Zeroizing::new(String::with_capacity(56));
    for c in raw.chunks(5) {
        let mut n = 0u64;
        for i in 0..5 {
            n = n << 8 | *c.get(i).unwrap_or(&0) as u64;
        }
        for i in 0..8 {
            s.push(A[(n >> (35 - 5 * i) & 31) as usize] as char);
        }
    }
    s.truncate(56);
    s.as_bytes()
        .chunks(4)
        .map(|g| SecretHex::from(String::from_utf8_lossy(g).into_owned()))
        .collect()
}

/// The inverse of [`recovery_groups`]: the 32-byte RecoveryRoot from what the person typed (case, spaces and dashes
/// ignored), or `None` unless it is exactly 56 base32 characters whose 3-byte check matches.
pub(crate) fn parse_recovery_key(text: &str) -> Option<[u8; 32]> {
    const A: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let chars: Vec<char> = text
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| c.to_ascii_uppercase())
        .collect();
    if chars.len() != 56 {
        return None;
    }
    let mut bits = Vec::with_capacity(280);
    for c in chars {
        let v = A.find(c)? as u8;
        (0..5).rev().for_each(|i| bits.push(v >> i & 1));
    }
    let raw: Vec<u8> = bits
        .chunks(8)
        .map(|b| b.iter().fold(0u8, |n, x| n << 1 | x))
        .collect();
    let root: [u8; 32] = raw[..32].try_into().ok()?;
    let chk = crypto::sha256(&[b"OM-RECOVERY-KEY-DISPLAY-CHECK", &root]);
    (raw[32..35] == chk[..3]).then_some(root)
}

// ---------------------------------------------------------------------------------------------- transaction

/// The deposit call for `route`. A legacy (pass 2) destination carries no `relay_uri`: its capability is the bare
/// mailbox id and the adapter derives the deposit capability itself, exactly as before routes existed.
fn deposit_call(route: &RelayEntry, bytes: Vec<u8>) -> NetCall {
    NetCall::Deposit {
        mailbox: route.capability.clone(),
        relay_uri: (!route.is_legacy()).then(|| route.relay_uri.clone()),
        bytes,
        quiet: false,
        or_loud: false,
    }
}

/// `route`'s deposit call for new `bytes`, ringing as `old` did.
fn deposit_again(old: &NetCall, route: &RelayEntry, bytes: Vec<u8>) -> NetCall {
    let mut call = deposit_call(route, bytes);
    if let (
        NetCall::Deposit { quiet, or_loud, .. },
        NetCall::Deposit {
            quiet: q,
            or_loud: l,
            ..
        },
    ) = (&mut call, old)
    {
        (*quiet, *or_loud) = (*q, *l);
    }
    call
}

/// The authenticated-but-public `expires_at` (key 7) of a `SealedDeliveryEnvelope` (object type 23); `None` for any
/// other bytes.
pub fn wrapper_expiry(wrapper: &[u8]) -> Option<u64> {
    let v = cbor::decode(wrapper).ok()?;
    if v.get(0).ok()?.u().ok()? != 23 {
        return None;
    }
    v.get(7).ok()?.u().ok()
}

/// Sealed more than [`WRAPPER_REFRESH_S`] before `now_s` (or with a shorter life than that from the start).
fn wrapper_stale(wrapper: &[u8], now_s: u64) -> bool {
    wrapper_expiry(wrapper).is_some_and(|x| {
        x < now_s
            .saturating_add(WRAPPER_TTL_S)
            .saturating_sub(WRAPPER_REFRESH_S)
    })
}

pub struct Tx<'a, R: RngCore + CryptoRng> {
    pub st: &'a mut ProfileState,
    pub rng: &'a mut R,
    pub now_ms: u64,
    pub calls_enabled: bool,
    pub expressive_enabled: bool,
    pub changed: Vec<OperationId>,
    /// Profiles currently open (SwitchIdentityProfile target check).
    pub open_profiles: &'a [String],
    /// Single-use route offers from the host's provider adapter (see `crate::route`).
    pub offers: &'a mut Vec<RouteOffer>,
    pub room_offers: &'a mut Vec<crate::route::RoomRouteOffer>,
    /// What the BlobStore advertised (see `NetCall::PutBlob`); `None` until the host supplies it.
    pub blob_limits: Option<crate::host::BlobLimits>,
    /// Where this Home keeps recovery records (host-supplied, like `blob_limits`); `None` when it offers none.
    pub recovery_place: Option<crate::recovery_record::RecoveryPlace>,
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    fn now_s(&self) -> u64 {
        self.now_ms / 1000
    }

    fn rand16(&mut self) -> [u8; 16] {
        let mut b = [0u8; 16];
        self.rng.fill_bytes(&mut b);
        b
    }

    fn rand_id(&mut self, prefix: &str) -> String {
        let mut b = [0u8; 8];
        self.rng.fill_bytes(&mut b);
        format!("{prefix}-{}", hex(&b))
    }

    fn touch(&mut self, op: &OperationId) {
        if !self.changed.contains(op) {
            self.changed.push(op.clone());
        }
    }

    fn record(
        &mut self,
        op: &OperationId,
        kind: &str,
        outcome: OutcomeClass,
        message_id: Option<String>,
    ) {
        if matches!(
            kind,
            "StartCall"
                | "AcceptCall"
                | "DeclineCall"
                | "EndCall"
                | "UpdateCallIce"
                | "SetCallMedia"
        ) {
            let operations = &mut self.st.app.call_operations;
            if operations.len() >= crate::calls::OPERATION_LIMIT {
                self.st.app.ops.remove(&operations.remove(0));
            }
            operations.push(op.clone());
        }
        // Each look at a chat and each pause in typing makes one, and nobody asks about the one before.
        if matches!(kind, "MarkConversationSeen" | "SetSynced") {
            self.st.app.ops.retain(|_, r| r.kind != kind);
        }
        self.st.app.ops.insert(
            op.clone(),
            OpRec {
                operation_id: op.clone(),
                kind: kind.into(),
                outcome,
                message_id,
            },
        );
        self.touch(op);
    }

    fn set_outcome(&mut self, op: &OperationId, outcome: OutcomeClass) {
        if let Some(r) = self.st.app.ops.get_mut(op)
            && r.outcome != outcome
        {
            r.outcome = outcome;
            self.touch(op);
        }
    }

    fn enqueue(&mut self, call: NetCall, purpose: Purpose) -> u64 {
        let id = self.st.app.next_net_id;
        self.st.app.next_net_id += 1;
        self.st.app.outbox.push(OutboxEntry {
            id,
            call,
            purpose,
            fails: 0,
            failover: None,
        });
        id
    }

    /// Whether this deposit goes to another device of our own account and is what the person did on this one, which is
    /// no news to announce there (ADR-0408). A change to the account or a recovery still rings.
    fn for_own_device(&self, conv: &str, purpose: &Purpose) -> bool {
        !matches!(
            purpose,
            Purpose::DepositAcs { .. } | Purpose::DepositRecoveryNotice { .. }
        ) && self
            .st
            .device
            .as_ref()
            .zip(self.st.app.relationships.get(conv))
            .is_some_and(|(d, r)| r.peer_account_id == hex(&d.account_id))
    }

    /// Enqueue a deposit of a session-sealed `inner` envelope to `route`, remembering the inner envelope so a route
    /// that makes no progress can be replaced by another of the peer's routes without changing the EventID.
    fn enqueue_sealed(
        &mut self,
        conv: &str,
        route: &RelayEntry,
        wrapper: Vec<u8>,
        inner: &[u8],
        purpose: Purpose,
    ) -> u64 {
        self.enqueue_sealed_for(conv, None, route, wrapper, inner, purpose)
    }

    /// As [`Self::enqueue_sealed`], for a deposit addressed to another device of the conversation: the failover must
    /// stay inside that device's routes (`device` is its id, `None` for the first-contact peer device).
    fn enqueue_sealed_for(
        &mut self,
        conv: &str,
        device: Option<&str>,
        route: &RelayEntry,
        wrapper: Vec<u8>,
        inner: &[u8],
        purpose: Purpose,
    ) -> u64 {
        // A note that a chat was read is not worth a notice, so it has no loud way (ADR-0409).
        let silent =
            matches!(purpose, Purpose::DepositSeen { .. }) || self.deposits_quietly(&purpose);
        let own = self.for_own_device(conv, &purpose);
        let mut call = deposit_call(route, wrapper);
        if let NetCall::Deposit { quiet, or_loud, .. } = &mut call {
            *quiet = silent || own;
            // What must never ring (a live location move) is not sent loudly to one's own device either.
            *or_loud = own && !silent;
        }
        let id = self.enqueue(call, purpose);
        if let Some(e) = self.st.app.outbox.iter_mut().find(|e| e.id == id) {
            e.failover = Some(Failover {
                conversation_id: conv.to_string(),
                inner: hex(inner),
                tried: vec![],
                device: device.map(str::to_string),
            });
        }
        id
    }

    fn device(&mut self) -> Result<&mut crate::crypto::store::Device, CoreError> {
        self.st
            .device
            .as_mut()
            .ok_or(CoreError::Invalid("no identity"))
    }

    // ------------------------------------------------------------------------------------------ first contact

    /// The invite's intro identity, derived from the profile's `intro_root` (created on first use; ADR-0181 section 1).
    fn intro_signer(
        &mut self,
        invite_id: &[u8; 16],
    ) -> Result<crate::crypto::sig::DeviceSigner, CoreError> {
        if self.st.app.intro_root.is_none() {
            let mut root = arr32(self.rng);
            self.st.app.intro_root = Some(hex(&root).into());
            zeroize::Zeroize::zeroize(&mut root);
        }
        let root = zeroize::Zeroizing::new(h32(self
            .st
            .app
            .intro_root
            .as_deref()
            .ok_or(CoreError::CorruptState("intro root"))?)?);
        Ok(intro::derive_signer(&root, invite_id))
    }

    /// The Core-local first-contact limiter (ADR-0181 section 5). Runs after the cheap checks and before any
    /// decapsulation or signature verification. The clock is the wall clock guarded by a non-decreasing high-water
    /// mark, so a clock set backwards cannot reopen a window; a mark more than a day ahead of the wall clock is
    /// treated as a clock correction and reset.
    fn admit_first_contact(&mut self) -> bool {
        let wall = self.now_ms;
        let l = &mut self.st.app.first_contact;
        if l.high_water_ms > wall + DAY_MS {
            l.high_water_ms = wall;
            l.admitted.retain(|t| *t <= wall);
        }
        let now = wall.max(l.high_water_ms);
        l.high_water_ms = now;
        l.admitted.retain(|t| *t + DAY_MS > now);
        let hour = l.admitted.iter().filter(|t| **t + HOUR_MS > now).count();
        if hour >= FIRST_CONTACT_PER_HOUR || l.admitted.len() >= FIRST_CONTACT_PER_DAY {
            // Silent drop: no reply and no per-request state, only one aggregated counter for the notice.
            if l.last_drop_ms + HOUR_MS <= now {
                l.dropped = 0;
            }
            l.dropped = l.dropped.saturating_add(1);
            l.last_drop_ms = now;
            return false;
        }
        l.admitted.push(now);
        true
    }

    /// Drop first contacts that ran past their deadline, requests whose bootstrap key has expired, and expired
    /// confirmation nonces. Called on every inbound batch and intent, so no timer is needed.
    fn expire_stale(&mut self) {
        self.maintain_calls();
        let (now_ms, now_s) = (self.now_ms, self.now_s());
        self.st.app.dangling_mutations.expire(now_ms);
        self.st
            .app
            .relationships
            .retain(|_, r| match (&r.pending_bind, r.state) {
                (
                    Some(b),
                    RelState::AwaitingAcceptance
                    | RelState::AcceptedUnbound
                    | RelState::Establishing,
                ) => b.deadline_ms > now_ms,
                _ => true,
            });
        self.st
            .app
            .intros
            .retain(|_, i| i.reply_key.expires_at > now_s);
        self.st.app.confirmations.retain(|c| c.expires_at > now_ms);
        self.expire_prepared();
        self.expire_disappearing();
        self.expire_direct_offers();
        self.expire_ceremonies();
        self.owed_tick();
        self.recovery_kit_tick();
    }

    // ------------------------------------------------------------------------------------------ confirmations (M2)

    fn issue_confirmation(&mut self, op: &OperationId, kind: &str, target: &str) -> OutcomeClass {
        if !DESTRUCTIVE_KINDS.contains(&kind)
            || target.is_empty()
            || target.chars().count() > 256
            || target.chars().any(char::is_control)
        {
            return OutcomeClass::Rejected {
                reason: RejectReason::Invalid,
            };
        }
        // A privacy change names one of the levels, and its nonce remembers the level it was issued against (D130).
        let from_rank = if kind == "ChangePrivacyPolicy" {
            if serde_json::from_value::<crate::api::PrivacyPolicyLevel>(target.into()).is_err() {
                return OutcomeClass::Rejected {
                    reason: RejectReason::Invalid,
                };
            }
            Some(crate::api::PrivacyPolicyLevel::rank(
                self.st.app.privacy_level,
            ))
        } else {
            None
        };
        let nonce = hex(&self.rand16());
        let now = self.now_ms;
        let c = &mut self.st.app.confirmations;
        c.retain(|x| x.expires_at > now);
        c.push(ConfirmationRec {
            operation_id: op.clone(),
            nonce,
            intent_kind: kind.into(),
            target: target.into(),
            expires_at: now + CONFIRMATION_TTL_MS,
            from_rank,
        });
        while c.len() > MAX_CONFIRMATIONS {
            c.remove(0);
        }
        OutcomeClass::Committed
    }

    /// UI-11: spend the nonce `token` names. It is single use even when it does not match, and it must name exactly
    /// this intent kind and target in this profile and be unexpired.
    fn consume_confirmation(
        &mut self,
        kind: &str,
        target: Option<String>,
        token: &serde_json::Value,
    ) -> Option<ConfirmationRec> {
        let now = self.now_ms;
        self.st.app.confirmations.retain(|c| c.expires_at > now);
        let nonce = token.get("nonce").and_then(|n| n.as_str())?;
        let pos = self
            .st
            .app
            .confirmations
            .iter()
            .position(|c| c.nonce == nonce)?;
        let rec = self.st.app.confirmations.remove(pos);
        (rec.intent_kind == kind && target.as_deref() == Some(rec.target.as_str())).then_some(rec)
    }

    // ------------------------------------------------------------------------------------------ sealed delivery

    /// Takes one route the provider adapter allocated: the mailbox id to poll and the entry peers deposit to. `None`
    /// when the host has supplied none (no provider is configured, or the adapter could not allocate), in which case
    /// nothing that needs a mailbox starts: there is no stand-in fallback.
    fn take_route(&mut self) -> Option<([u8; 16], RelayEntry)> {
        self.take_route_excluding(&[])
    }

    /// The most preferred offer (lowest priority number; the pool order breaks ties) at a Home not in `used`.
    fn take_route_excluding(&mut self, used: &[String]) -> Option<([u8; 16], RelayEntry)> {
        let at = self
            .offers
            .iter()
            .enumerate()
            .filter(|(_, o)| o.is_valid() && !used.contains(&o.relay_uri))
            .min_by_key(|(i, o)| (o.priority, *i))
            .map(|(i, _)| i)?;
        let offer = self.offers.remove(at);
        let mailbox = <[u8; 16]>::try_from(offer.mailbox.as_slice()).ok()?;
        let mut entry = RelayEntry::new(
            &offer.relay_uri,
            &offer.capability,
            self.now_s() + DELIVERY_KEY_TTL_S,
        )?;
        entry.priority = offer.priority;
        Some((mailbox, entry))
    }

    /// A fresh receive key bound to `route` (the private seed stays in this profile's encrypted state).
    fn new_delivery_key(&mut self, route: &RelayEntry, ttl_s: u64) -> DeliveryKeyRec {
        let (seed, km) = delivery::new_key(route.binding(), self.now_s() + ttl_s, self.rng);
        let seed = zeroize::Zeroizing::new(seed);
        DeliveryKeyRec {
            public: pub_key(&km),
            seed: hex(&*seed).into(),
        }
    }

    /// The signed `SealedDeliveryKeyRecord` for one of our keys, signed by this device.
    fn signed_key_record(&mut self, k: &DeliveryKeyRec) -> Result<Vec<u8>, CoreError> {
        let km = key_material(&k.public)?;
        let rnd = arr32(self.rng);
        let dev = self.device()?;
        Ok(delivery::sign_key_record(
            &dev.signer,
            &dev.device_id,
            &km,
            rnd,
        ))
    }

    /// Signed-prekey rotation and retirement (ASYNC_KEY_MATERIAL sections 4, 6, 7; ADR-0140; policy in
    /// `crypto::store`: 7 days of age, 3/4 of the last-resort ledger cap, 7 days before the bundle expires). Runs on
    /// every intent and inbound batch, so no timer is needed.
    ///
    /// Rotation is one state transition: the new secrets, the epoch and the `PublishKeys` outbox entry (new bundle plus
    /// a fresh one-time batch signed under generation + 1) are staged together, so nothing is sent before they are
    /// durable and a crash replays the outbox entry with identical bytes (same request id at the Home). While a
    /// publish is owed no second rotation starts; a retry never touches the epoch, which only ever grows; a clock that
    /// runs backwards reads as age 0. The previous epoch is retired (secrets, ledger and one-time secrets deleted) once
    /// its own bundle has expired.
    fn maintain_signed_prekeys(&mut self) {
        let now = self.now_s();
        let Some(dev) = self.st.device.as_mut() else {
            return;
        };
        dev.retire_previous(now);
        dev.stamp_rotation_clock(now);
        let due = dev.rotation_due(now);
        if due {
            self.rotate_prekeys();
        }
    }

    fn publish_pending(&self) -> bool {
        self.st
            .app
            .outbox
            .iter()
            .any(|e| matches!(e.purpose, Purpose::PublishKeys))
    }

    /// Rotate now (the due-check is the caller's, or an explicit suspected-compromise decision: there is no typed
    /// intent for it yet). Refused while a publish is still owed or before the first publish.
    pub fn rotate_prekeys(&mut self) {
        if !self.st.app.keys_published || self.publish_pending() {
            return;
        }
        let now = self.now_s();
        let Some(dev) = self.st.device.as_mut() else {
            return;
        };
        let old_generation = dev.epoch;
        let up = dev.rotate_signed_prekeys(
            now,
            now + BUNDLE_TTL_S,
            ONE_TIME_KEYS,
            ONE_TIME_KEYS,
            self.rng,
        );
        let device_id = dev.device_id.to_vec();
        // Best effort (ASYNC_KEY_MATERIAL section 6 step 2): ask the Home to delete the old generation first.
        self.enqueue(
            NetCall::RevokeKeyGeneration {
                device_id: device_id.clone(),
                generation: old_generation,
            },
            Purpose::RevokeKeyGeneration,
        );
        let call = NetCall::PublishKeyMaterial {
            device_id,
            bundle: up.bundle,
            opks: up.opks,
            pqopks: up.pqopks,
        };
        self.enqueue(call, Purpose::PublishKeys);
    }

    /// One-time prekey replenishment. A fetch pops one item of each kind at the provider, so the local private
    /// inventory (which only shrinks when a handshake consumes an item) tracks it closely; when it runs low a new
    /// batch is generated and queued for the key-material provider. The signed bundle and its epoch are unchanged;
    /// signed-prekey rotation runs first (`maintain_signed_prekeys`).
    fn maintain_prekeys(&mut self) {
        self.maintain_signed_prekeys();
        if !self.st.app.keys_published || self.publish_pending() {
            return;
        }
        let Some(dev) = self.st.device.as_mut() else {
            return;
        };
        if dev.opks.len() >= REPLENISH_BELOW && dev.pqopks.len() >= REPLENISH_BELOW {
            return;
        }
        let (n_ec, n_pq) = (
            ONE_TIME_KEYS.saturating_sub(dev.opks.len()),
            ONE_TIME_KEYS.saturating_sub(dev.pqopks.len()),
        );
        let up = dev.generate_one_time(n_ec, n_pq, self.rng);
        let call = NetCall::PublishKeyMaterial {
            device_id: dev.device_id.to_vec(),
            bundle: up.bundle,
            opks: up.opks,
            pqopks: up.pqopks,
        };
        self.enqueue(call, Purpose::PublishKeys);
    }

    /// The account's signed AccountControlState chain and its head, re-verified from stored bytes.
    fn acs_head(&self) -> Option<AcsHead> {
        let chain: Vec<Vec<u8>> = self
            .st
            .app
            .acs_chain
            .iter()
            .map(|c| unhex(c).ok())
            .collect::<Option<_>>()?;
        let creds: Vec<Vec<u8>> = self
            .st
            .app
            .acs_credentials
            .iter()
            .map(|c| unhex(c).ok())
            .collect::<Option<_>>()?;
        let head = self.st.app.verify_own_chain(&chain, &creds)?;
        Some((head, chain, creds))
    }

    /// The peer's established delivery key bound to `route`, if one is held and unexpired.
    fn established_key(&self, rel: &Relationship, route: &RelayEntry) -> Option<PeerDelivery> {
        let (b, now) = (hex(&route.binding()), self.now_s());
        rel.peer_delivery
            .iter()
            .chain(rel.peer_keys.iter())
            .find(|pd| !pd.bootstrap && pd.public.route_binding == b && pd.public.expires_at > now)
            .cloned()
    }

    /// Every peer route we can seal to right now, in the order a sender tries them: unexpired entries that have an
    /// established key, healthy ones first, then by `priority` (RelaySet entry order is the peer's preference), and a
    /// fixed tiebreak so every sender chooses the same (MULTI_RELAY 4: normal sending uses one healthy entry).
    fn peer_targets(&self, rel: &Relationship) -> Vec<(PeerDelivery, RelayEntry)> {
        let now_s = self.now_s();
        let mut v: Vec<(PeerDelivery, RelayEntry)> = rel
            .peer_relays
            .ordered()
            .into_iter()
            .filter(|r| r.expires_at == 0 || r.expires_at > now_s)
            .filter_map(|r| Some((self.established_key(rel, r)?, r.clone())))
            .collect();
        let unhealthy = |r: &RelayEntry| {
            rel.route_health
                .get(&hex(&r.binding()))
                .is_some_and(|until| *until > self.now_ms)
        };
        v.sort_by_key(|(_, r)| unhealthy(r)); // stable: healthy first, order within each group unchanged
        v
    }

    /// Can we seal to this peer right now? There is never a clear-sender fallback (profile section 12).
    fn peer_target(&self, rel: &Relationship) -> Result<(PeerDelivery, RelayEntry), RejectReason> {
        self.peer_targets(rel)
            .into_iter()
            .next()
            .ok_or(RejectReason::Unavailable) // sealed_delivery_required / delivery_key_unknown_or_stale
    }

    /// Wrap a complete inner envelope for the peer's route in the unsigned `SealedDeliveryEnvelope`.
    fn seal_to(
        &mut self,
        pd: &PeerDelivery,
        route: &RelayEntry,
        inner: &[u8],
    ) -> Result<Vec<u8>, ()> {
        self.seal_to_deadline(pd, route, inner, self.now_s().saturating_add(WRAPPER_TTL_S))
    }

    fn seal_to_deadline(
        &mut self,
        pd: &PeerDelivery,
        route: &RelayEntry,
        inner: &[u8],
        deadline_s: u64,
    ) -> Result<Vec<u8>, ()> {
        let (kid, pk) = (
            h16(&pd.public.key_id).map_err(|_| ())?,
            hb(&pd.public.public_key).map_err(|_| ())?,
        );
        let expires = deadline_s.min(pd.public.expires_at);
        delivery::seal(
            &pk,
            &kid,
            &route.relay_uri,
            &route.capability,
            expires,
            inner,
            self.rng,
        )
        .map_err(|_| ())
    }

    // ------------------------------------------------------------------------------------------ intents

    pub fn apply_intent(&mut self, intent: &Intent) -> Result<(), CoreError> {
        let op = &intent.operation_id;
        let kind = intent.body.kind();
        self.expire_stale();
        self.maintain_signed_prekeys();
        // UI-11 (M2): a destructive intent runs only with a confirmation nonce that Core issued for exactly this
        // intent kind and target in this profile, unspent and unexpired. Anything else is `unauthorized`, and the
        // nonce is spent either way.
        let spent = intent
            .body
            .confirmation()
            .map(|token| self.consume_confirmation(kind, intent.body.confirmation_target(), token));
        if spent.as_ref().is_some_and(Option::is_none) {
            self.record(
                op,
                kind,
                OutcomeClass::Rejected {
                    reason: RejectReason::Unauthorized,
                },
                None,
            );
            return Ok(());
        }
        let rejected = |reason| OutcomeClass::Rejected { reason };
        let unsupported = rejected(RejectReason::Unsupported);
        // A closed identity takes no more intents (ADR-0294): the host only purges its Homes and wipes the device.
        if self.st.app.retirement.is_some() {
            self.record(op, kind, rejected(RejectReason::Revoked), None);
            return Ok(());
        }
        if !self.st.app.acs_forks.is_empty()
            && (matches!(
                intent.body,
                IntentBody::OfferDeviceLink
                    | IntentBody::ApproveDeviceLink { .. }
                    | IntentBody::SuspendDevice { .. }
                    | IntentBody::RevokeDevice { .. }
                    | IntentBody::ReplaceRecoveryKey
                    | IntentBody::ConfirmRecoveryKeyStored { .. }
                    | IntentBody::ConfirmRelationshipCodeStored { .. }
                    | IntentBody::OfferRecoveryApproval
                    | IntentBody::ConfirmRecovery { .. }
                    | IntentBody::OfferControllerChange { .. }
                    | IntentBody::JoinControllerChange { .. }
                    | IntentBody::ConfirmControllerChange { .. }
                    | IntentBody::CloseIdentity { .. }
            ) || kind == "OfferRecoveryReplacement")
        {
            self.record(op, kind, rejected(RejectReason::Conflict), None);
            return Ok(());
        }

        // A device that has asked to join an account is not a profile of its own until the approval verifies.
        if self
            .st
            .app
            .link_join
            .as_ref()
            .is_some_and(|j| j.state == LinkState::AwaitingApproval)
        {
            self.record(op, kind, rejected(RejectReason::Conflict), None);
            return Ok(());
        }
        let outcome = match &intent.body {
            IntentBody::CreateIdentityProfile { label } => self.create_identity(op, label),
            IntentBody::ReplaceRecoveryKey => self.replace_recovery_key(op),
            IntentBody::RetryRecoveryRecord => self.retry_recovery_record(),
            IntentBody::ConfirmRecoveryKeyStored { key_operation_id } => {
                match &self.st.app.recovery_key {
                    Some(k)
                        if &k.key_operation_id == key_operation_id
                            && self.st.app.pending_recovery.is_some() =>
                    {
                        // With a second code, the pair is in force only once both are confirmed.
                        if k.relationship_sheet.is_some() {
                            if let Some(k) = self.st.app.recovery_key.as_mut() {
                                k.safety_confirmed = true;
                            }
                            OutcomeClass::Committed
                        } else {
                            self.commit_recovery_replacement(key_operation_id)
                        }
                    }
                    Some(k) if &k.key_operation_id == key_operation_id => {
                        self.st.app.recovery_key = None;
                        self.st.app.recovery_key_saved = true;
                        // The key is stored: the first RecoveryRecord write follows (ADR-0199 section 6).
                        if self.st.app.recovery_kit.is_some() {
                            self.st.app.recovery_writer.enabled = true;
                            self.st.app.recovery_writer.authored = true;
                        }
                        OutcomeClass::Committed
                    }
                    _ => rejected(RejectReason::NotFound),
                }
            }
            IntentBody::SwitchIdentityProfile { target_profile_id } => {
                if self.open_profiles.contains(target_profile_id) {
                    OutcomeClass::Committed
                } else {
                    rejected(RejectReason::NotFound)
                }
            }
            IntentBody::IssueConfirmation {
                intent_kind,
                target,
            } => self.issue_confirmation(op, intent_kind, target),
            IntentBody::CreateInvite => self.create_invite(op),
            IntentBody::RevokeInvite { invite_id } => self.revoke_invite(op, invite_id),
            IntentBody::AcceptInvitation { link } => self.accept_invitation(op, link),
            IntentBody::PublishAddress { name, domain } => {
                self.publish_address(op, name, domain.as_deref())
            }
            IntentBody::FindAddress { address } => self.find_address(op, address),
            IntentBody::RequestContactByAddress {
                lookup_operation_id,
            } => self.request_contact_by_address(op, lookup_operation_id),
            IntentBody::AcceptIntroduction { request_id } => {
                self.accept_introduction(op, request_id)
            }
            IntentBody::SetInviteAutoAccept {
                invite_operation_id,
                enabled,
            } => self.set_invite_auto_accept(invite_operation_id, *enabled),
            IntentBody::SendAgentMessage {
                conversation_id,
                text,
            } => return self.send_agent_message(op, conversation_id, text),
            IntentBody::SendMessage {
                conversation_id,
                draft,
            } => {
                // A group takes the same intent, so a send released from the device's schedule has an operation id that
                // Core answers from its record when it is repeated (ADR-0414, ADR-0368 point 8).
                if self.st.app.groups.contains_key(conversation_id) {
                    return self.send_room_text(
                        op,
                        "SendMessage",
                        conversation_id,
                        &draft.text,
                        (
                            draft.reply_to.as_deref(),
                            draft.topic_id.as_deref(),
                            draft.thread_root_id.as_deref(),
                        ),
                        &[],
                        None,
                        true,
                    );
                }
                return self.send_message(
                    op,
                    conversation_id,
                    &draft.text,
                    draft.reply_to.as_deref(),
                );
            }
            IntentBody::SendMessageMentioning {
                conversation_id,
                draft,
                mentions,
            } => {
                // As `SendMessage`, for a scheduled message that names members (ADR-0418): someone who has left
                // since it was written is no longer named, and the words still go.
                if self.st.app.groups.contains_key(conversation_id) {
                    let conv = h32(conversation_id).map_err(|_| CoreError::Invalid("room id"))?;
                    let named = self.st.app.group_still_named(&conv, mentions);
                    return self.send_room_text(
                        op,
                        "SendMessage",
                        conversation_id,
                        &draft.text,
                        (
                            draft.reply_to.as_deref(),
                            draft.topic_id.as_deref(),
                            draft.thread_root_id.as_deref(),
                        ),
                        &named,
                        None,
                        true,
                    );
                }
                return self.send_message_mentioning(
                    op,
                    conversation_id,
                    &draft.text,
                    draft.reply_to.as_deref(),
                    mentions,
                    None,
                );
            }
            IntentBody::SendMessageWithLinkPreview {
                conversation_id,
                draft,
                mentions,
                link_preview,
            } => {
                return self.send_message_with_link_preview(
                    op,
                    conversation_id,
                    draft,
                    mentions,
                    link_preview,
                );
            }
            IntentBody::ForwardMessage {
                source_conversation_id,
                message_id,
                conversation_id,
                attachments,
                marked,
            } => {
                return self.forward_message(
                    op,
                    source_conversation_id,
                    message_id,
                    conversation_id,
                    attachments,
                    *marked,
                );
            }
            IntentBody::SendExpressive {
                conversation_id,
                target,
                asset,
                thread_root_id,
            } => {
                return self.send_expressive(
                    op,
                    conversation_id,
                    target,
                    asset,
                    thread_root_id.as_deref(),
                );
            }
            IntentBody::SendAttachments {
                conversation_id,
                draft,
                attachments,
            } => {
                return self.send_attachments(
                    op,
                    conversation_id,
                    &draft.text,
                    attachments,
                    (
                        draft.reply_to.as_deref(),
                        draft.topic_id.as_deref(),
                        draft.thread_root_id.as_deref(),
                    ),
                    "SendAttachments",
                    None,
                );
            }
            IntentBody::SendViewOnce {
                conversation_id,
                attachments,
            } => {
                return self.send_attachments(
                    op,
                    conversation_id,
                    "",
                    attachments,
                    (None, None, None),
                    "SendViewOnce",
                    None,
                );
            }
            IntentBody::ConsumeViewOnce {
                conversation_id,
                message_id,
            } => {
                self.consume_view_once(op, conversation_id, message_id);
                return Ok(());
            }
            IntentBody::SendAttachmentsDirect {
                conversation_id,
                draft,
                attachments,
            } => {
                return self.send_attachments_direct(
                    op,
                    conversation_id,
                    &draft.text,
                    attachments,
                    draft.reply_to.as_deref(),
                );
            }
            IntentBody::EditMessage {
                conversation_id,
                message_id,
                text,
            } => return self.edit_message(op, conversation_id, message_id, text),
            IntentBody::DeleteMessage {
                conversation_id,
                message_id,
            } => return self.delete_message(op, conversation_id, message_id),
            IntentBody::DeleteForMe {
                conversation_id,
                message_ids,
            } => {
                return self.delete_for_me(op, "DeleteForMe", conversation_id, Some(message_ids));
            }
            IntentBody::ClearChat { conversation_id } => {
                return self.delete_for_me(op, "ClearChat", conversation_id, None);
            }
            IntentBody::SetReaction {
                conversation_id,
                message_id,
                reaction,
                present,
            } => return self.set_reaction(op, conversation_id, message_id, reaction, *present),
            IntentBody::WithdrawDirectOffer { message_id } => {
                return self.withdraw_direct_offer(op, message_id);
            }
            IntentBody::SendLocation {
                conversation_id,
                lat_e7,
                lon_e7,
                accuracy_m,
                label,
                note,
            } => {
                return self.send_location(
                    op,
                    conversation_id,
                    *lat_e7,
                    *lon_e7,
                    *accuracy_m,
                    label.as_deref(),
                    note.as_deref(),
                );
            }
            IntentBody::StartLiveLocation {
                conversation_id,
                lat_e7,
                lon_e7,
                accuracy_m,
                duration_s,
                note,
            } => {
                return self.start_live_location(
                    op,
                    conversation_id,
                    (*lat_e7, *lon_e7, *accuracy_m),
                    *duration_s,
                    note.as_deref(),
                );
            }
            IntentBody::UpdateLiveLocation {
                conversation_id,
                message_id,
                lat_e7,
                lon_e7,
                accuracy_m,
            } => {
                return self.update_live_location(
                    op,
                    conversation_id,
                    message_id,
                    (*lat_e7, *lon_e7, *accuracy_m),
                );
            }
            IntentBody::StopLiveLocation {
                conversation_id,
                message_id,
                note,
            } => return self.stop_live_location(op, conversation_id, message_id, note),
            IntentBody::SendStatus {
                conversation_id,
                text,
                until,
            } => return self.send_status(op, conversation_id, text, *until),
            IntentBody::RetryDelivery { message_id } => return self.retry_delivery(op, message_id),
            IntentBody::DeleteContact { conversation_id } => {
                return self.delete_contact(op, conversation_id);
            }
            IntentBody::BlockPerson {
                person_id, scope, ..
            } => match scope {
                BlockScope::Provider => unsupported,
                BlockScope::Local => match self
                    .st
                    .app
                    .relationships
                    .values()
                    .find(|r| &r.person_id == person_id)
                    .map(|r| (r.id.clone(), r.peer_account_id.clone()))
                {
                    Some((conv, account)) => {
                        // Blocking a deleted contact who wrote again drops what they wrote (ADR-0476).
                        if (self.st.app.relationships.get(&conv)).is_some_and(|r| r.removed) {
                            self.wipe_contact_messages(&conv);
                            if let Some(r) = self.st.app.relationships.get_mut(&conv) {
                                r.removed = false;
                            }
                        }
                        self.set_blocked(&conv, true);
                        self.record_block(&account, true);
                        OutcomeClass::Committed
                    }
                    // A sender whose message request is still pending has no relationship yet: blocking drops the
                    // request aside and remembers its intro key, so the same requester can't ask again (ADR-0295, ADR-0362).
                    None => match self
                        .st
                        .app
                        .intros
                        .values_mut()
                        .find(|i| &i.person_id == person_id)
                    {
                        Some(i) => {
                            i.blocked = true;
                            let key = i.peer_intro_pk.clone();
                            self.st.app.blocked_requesters.insert(key);
                            OutcomeClass::Committed
                        }
                        None => rejected(RejectReason::NotFound),
                    },
                },
            },
            IntentBody::UnblockPerson { person_id } => self.unblock_person(person_id),
            // Presentation-only: Core holds no navigation state, so these are vacuously committed (ACTION_TO_CORE_INTENT_MAP.md).
            IntentBody::ClearAdaptiveNavigation
            | IntentBody::OpenOmnibarResult { .. }
            | IntentBody::PinNavigationTarget { .. } => OutcomeClass::Committed,
            IntentBody::OfferControllerChange { device_id, remove } => {
                self.offer_controller_change(op, device_id, *remove)
            }
            #[cfg(feature = "recovery-replace-quorum")]
            IntentBody::OfferRecoveryReplacement { device_id } => {
                self.offer_recovery_replacement(op, device_id)
            }
            IntentBody::JoinControllerChange { link } => self.join_controller_change(op, link),
            IntentBody::ConfirmControllerChange { request_id, .. } => {
                self.confirm_controller_change(request_id)
            }
            IntentBody::CancelControllerChange { request_id } => {
                self.cancel_controller_change(request_id)
            }
            IntentBody::OfferDeviceLink => self.offer_device_link(op),
            IntentBody::RequestDeviceLink {
                link,
                admission_hash,
            } => self.request_device_link(op, link, admission_hash.as_deref()),
            IntentBody::ConfirmRelationshipCodeStored { key_operation_id } => {
                match &self.st.app.recovery_key {
                    Some(k)
                        if &k.key_operation_id == key_operation_id
                            && k.safety_confirmed
                            && k.relationship_sheet.is_some() =>
                    {
                        self.commit_recovery_replacement(key_operation_id)
                    }
                    _ => rejected(RejectReason::NotFound),
                }
            }
            IntentBody::AddRelationshipCode { code } => self.add_relationship_code(code),
            IntentBody::BeginRecovery {
                relationship_code,
                recovery_key,
                home,
                place,
            } => self.begin_recovery(
                op,
                recovery_key,
                home,
                place.as_deref(),
                relationship_code.as_deref(),
            ),
            IntentBody::RequestRecovery => self.request_recovery(),
            IntentBody::ReconnectContact { account_id } => self.reconnect_contact(op, account_id),
            IntentBody::OfferRecoveryApproval => self.offer_recovery_approval(op),
            IntentBody::JoinRecoveryApproval { link } => self.join_recovery_approval(op, link),
            IntentBody::CancelRecovery => self.cancel_recovery(),
            IntentBody::ForgetRecoveryAttempt {
                recovery_operation_id,
                ..
            } => self.forget_recovery_attempt(recovery_operation_id),
            IntentBody::CheckRecoveryAgain => self.check_recovery_again(),
            IntentBody::ResendRecoveryRequest => self.resend_recovery_request(),
            IntentBody::ApproveDeviceLink { request_id, .. } => {
                self.approve_device_link(op, request_id)
            }
            IntentBody::RejectDeviceLink { request_id } => self.reject_device_link(request_id),
            IntentBody::RetryDeviceNotice { device_id } => self.retry_device_notice(device_id),
            IntentBody::SetStrictDeviceNotice { enabled } => self.set_strict_notice(*enabled),
            IntentBody::SetContactNickname {
                conversation_id,
                nickname,
            } => self.set_contact_nickname(conversation_id, nickname.as_deref()),
            IntentBody::SetContactSharing { enabled } => self.set_contact_sharing(*enabled),
            IntentBody::ShareContact {
                person_id,
                scope: ShareScope::Full,
                conversation_id,
                introduce,
            } => {
                return self.share_contact(op, conversation_id, person_id, *introduce);
            }
            IntentBody::ConnectContactCard {
                conversation_id,
                message_id,
            } => self.connect_contact_card(op, conversation_id, message_id),
            IntentBody::SetProfilePhoto { media_type, data } => {
                self.set_profile_photo(media_type.as_deref(), data.as_deref())
            }
            IntentBody::ConnectAgent { name, expires_at } => self.connect_agent(name, *expires_at),
            IntentBody::SetAgentChat {
                conversation_id,
                access,
            } => self.set_agent_chat(conversation_id, *access),
            IntentBody::RemoveAgent { device_id } => self.remove_agent(device_id.as_deref()),
            IntentBody::SetAgentMark { on } => self.set_agent_mark(*on),
            IntentBody::SetAgentAll { on } => self.set_agent_all(*on),

            IntentBody::SuspendDevice { device_id, .. } => {
                self.device_transition(device_id, control::Action::Suspend)
            }
            IntentBody::RevokeDevice { device_id, .. } => {
                self.device_transition(device_id, control::Action::Revoke)
            }
            IntentBody::CloseIdentity { account_id, .. } => self.close_identity(op, account_id),
            IntentBody::ChangePrivacyPolicy { policy, .. } => {
                self.change_privacy_policy(*policy, spent.flatten().and_then(|r| r.from_rank))
            }
            IntentBody::StartCall { target, media, sdp } => {
                self.start_call(target, *media, sdp.as_deref())
            }
            IntentBody::SetContactAllowCalls {
                conversation_id,
                allowed,
            } => self.set_contact_allow_calls(conversation_id, *allowed),
            IntentBody::SetReadReceipts { on } => self.set_read_receipts(*on),
            IntentBody::SetPresence { on } => self.set_presence(*on),
            IntentBody::MarkConversationSeen { conversation_id } => self.mark_seen(conversation_id),
            IntentBody::SetSynced { changes } => self.set_synced(changes),
            IntentBody::SetDisappearingTimer {
                conversation_id,
                seconds,
            } => self.set_disappearing_timer(conversation_id, *seconds),
            IntentBody::AcceptCall {
                call_session_id,
                sdp,
                media_flags,
            } => self.accept_call(call_session_id, sdp, *media_flags),
            IntentBody::DeclineCall { call_session_id } => self.end_call(call_session_id, true),
            IntentBody::EndCall { call_session_id } => self.end_call(call_session_id, false),
            IntentBody::UpdateCallIce {
                call_session_id,
                sdp,
            } => self.update_call(call_session_id, calls::LocalUpdate::Ice(sdp)),
            IntentBody::SetCallMedia {
                call_session_id,
                media_flags,
            } => self.update_call(call_session_id, calls::LocalUpdate::Media(*media_flags)),
            // Not built (status report "What remains"); Rejected(unsupported) is the conservative answer.
            IntentBody::ShareContact { .. }
            | IntentBody::ShareStaticLocation { .. }
            | IntentBody::RestoreHistory { .. }
            | IntentBody::StartRecovery { .. } => unsupported,
            IntentBody::VetoRecovery { request_id, .. } => self.veto_recovery(request_id),
            IntentBody::ConfirmRecovery { request_id, .. } => self.confirm_recovery(request_id),
            IntentBody::DeclinePeerRecovery {
                conversation_id,
                request_id,
                ..
            } => self.decline_peer_recovery(conversation_id, request_id),
            IntentBody::ConfirmPeerRecovery {
                conversation_id,
                request_id,
                ..
            } => self.confirm_peer_recovery(conversation_id, request_id),
        };
        let msg = None;
        self.record(op, kind, outcome, msg);
        Ok(())
    }

    /// `ChangePrivacyPolicy` (ADR-0181 section 8, UI-11; D130): the person's own protection level on this device. The nonce was
    /// already spent and matched this level code; it must also have been issued while the level still has the rank it has now,
    /// so a stale or reused confirmation (the level moved since) changes nothing (`conflict`, fail closed). Choosing the level
    /// already in use changes nothing. Local and never sent.
    fn change_privacy_policy(
        &mut self,
        policy: crate::api::PrivacyPolicyLevel,
        issued_at_rank: Option<u8>,
    ) -> OutcomeClass {
        use crate::api::PrivacyPolicyLevel as L;
        if issued_at_rank != Some(L::rank(self.st.app.privacy_level)) {
            return OutcomeClass::Rejected {
                reason: RejectReason::Conflict,
            };
        }
        if self.st.app.privacy_level != Some(policy) {
            self.st.app.privacy_level = Some(policy);
        }
        OutcomeClass::Committed
    }

    /// Change the local display name and record a distinct account-private mutation for a bound chat.
    fn set_contact_nickname(&mut self, conv: &str, nickname: Option<&str>) -> OutcomeClass {
        let rejected = |reason| OutcomeClass::Rejected { reason };
        let value = match nickname.map(str::trim) {
            None | Some("") => None,
            Some(n) if crate::state::valid_nickname(n) => Some(n.to_string()),
            Some(_) => return rejected(RejectReason::Invalid),
        };
        if let Some(r) = self.st.app.relationships.get(conv) {
            if r.nickname != value {
                self.record_nickname(conv, value.clone());
                self.st
                    .app
                    .relationships
                    .get_mut(conv)
                    .expect("known chat")
                    .nickname = value;
            }
            OutcomeClass::Committed
        } else if let Some(r) = self.st.app.restored.get_mut(conv) {
            r.nickname = value;
            OutcomeClass::Committed
        } else {
            rejected(RejectReason::NotFound)
        }
    }

    /// `SuspendDevice` / `RevokeDevice`: a real AccountControlState transition, authorized against the parent head
    /// with this device as the only signer, signed, re-verified and appended to the chain in this transaction.
    fn device_transition(&mut self, device_id: &str, action: control::Action) -> OutcomeClass {
        use control::PlanError::*;
        let rejected = |reason| OutcomeClass::Rejected { reason };
        let (Some((head, chain, creds)), Some(me)) = (
            self.acs_head(),
            self.st.device.as_ref().map(|d| d.device_id),
        ) else {
            return rejected(RejectReason::StaleState);
        };
        let Some(target) = unhex(device_id)
            .ok()
            .and_then(|v| <[u8; 16]>::try_from(v).ok())
        else {
            return rejected(RejectReason::Invalid);
        };
        let child = match control::plan(&head, &me, action, &target) {
            Ok(c) => c,
            Err(NotFound) => return rejected(RejectReason::NotFound),
            Err(NotController) => return rejected(RejectReason::Unauthorized),
            Err(Conflict | WouldFreeze) => return rejected(RejectReason::Conflict),
            // Authorized only with other controllers' signatures: Core has no signature-collection transport yet.
            Err(NeedsOtherSigners) => return rejected(RejectReason::Unsupported),
            Err(Forbidden) => return rejected(RejectReason::Unauthorized),
        };
        let Some(dev) = self.st.device.as_ref() else {
            return rejected(RejectReason::StaleState);
        };
        let signed = control::sign_acs(&child.body(), &[(&dev.device_id, &dev.signer)], self.rng);
        // Defense in depth: the signed child must verify as a successor of the head we hold.
        if control::verify_successor(&head, &signed, &creds).is_err() {
            return rejected(RejectReason::IntegrityFailure);
        }
        let _ = chain;
        self.st.app.acs_chain.push(hex(&signed));
        self.st.app.recovery_writer.authored = true;
        // Every contact learns the new head (K7 on their side); a revocation reaches them to stop new envelopes.
        self.broadcast_account_update();
        OutcomeClass::Committed
    }

    /// Sign this identity's AccountRetirement (`user_closed`, ADR-0294) and tell every contact. Only when this device's
    /// own signature meets the head's rule: an account whose other controllers must also sign is refused as
    /// unsupported, like any other transition that needs signatures Core cannot collect yet.
    fn close_identity(&mut self, op: &OperationId, account_id: &str) -> OutcomeClass {
        let rejected = |reason| OutcomeClass::Rejected { reason };
        let (Some((head, _, creds)), Some(dev)) = (self.acs_head(), self.st.device.as_ref()) else {
            return rejected(RejectReason::StaleState);
        };
        if hex(&head.account_id) != account_id {
            return rejected(RejectReason::Invalid);
        }
        let me = dev.device_id;
        if !head.control.contains(&me) || head.quarantined.contains(&me) {
            return rejected(RejectReason::Unauthorized);
        }
        if !crate::retire::authorized(&head, &std::collections::BTreeSet::from([me])) {
            return rejected(RejectReason::Unsupported);
        }
        // No effective_at: a time adds nothing a contact needs and tells them when the person left.
        let r = crate::retire::Retirement {
            account_id: head.account_id,
            previous: head.hash(),
            effective_at: None,
        };
        let signed = crate::retire::sign(&r, &[(&dev.device_id, &dev.signer)], self.rng);
        // Defense in depth, as for every transition we author: it must verify against the head we hold.
        if crate::retire::verify(&head, &signed, &creds).is_err() {
            return rejected(RejectReason::IntegrityFailure);
        }
        self.st.app.retirement = Some(hex(&signed));
        self.broadcast_account_update();
        // Invitations and published addresses stop at the Home too (each its own revoke, so its result never
        // overwrites this outcome).
        let live: Vec<String> = self
            .st
            .app
            .invites
            .iter()
            .filter(|(_, i)| !i.revoked && (!i.used || i.reusable()))
            .map(|(k, _)| k.clone())
            .collect();
        self.st.app.share_contact = false;
        for invite in live {
            let _ = self.revoke_invite(&format!("{op}:close:{invite}"), &invite);
        }
        // Our other devices close too: each verifies the retirement against the head it holds.
        if let Some(payload) = self.acs_update_payload(None, &[]) {
            for sibling in head.control.union(&head.messaging).filter(|d| **d != me) {
                self.deliver_enrolled(&hex(sibling), &payload);
            }
        }
        OutcomeClass::Committed
    }

    fn create_identity(&mut self, op: &OperationId, label: &str) -> OutcomeClass {
        let label = label.trim();
        if label.is_empty()
            || label.chars().count() > MAX_LABEL_CHARS
            || label.chars().any(char::is_control)
        {
            return OutcomeClass::Rejected {
                reason: RejectReason::Invalid,
            };
        }
        if self.st.device.is_some() {
            return OutcomeClass::Rejected {
                reason: RejectReason::Conflict,
            };
        }
        let now_s = self.now_s();
        let mut device = crate::crypto::store::Device::new(self.rng);
        if self.expressive_enabled {
            device.capabilities = crate::expressive::device_capabilities();
        }
        device.bundle_expires_at = now_s + BUNDLE_TTL_S;
        device.rotation_at = now_s;
        let up = device.generate_one_time(ONE_TIME_KEYS, ONE_TIME_KEYS, self.rng);
        // The RecoveryRoot is generated first: the genesis commits to the default RecoveryPolicy whose method key is
        // derived from it (OM-RECOVERY-AUTH-KEY-SEED-v1). The root is then shown once as the recovery key and wiped.
        let root = crate::recovery::RecoveryRoot::generate(self.rng);
        let policy = crate::recovery::RecoveryPolicy::default_for(root.auth_public_key(0), 0);
        let mut genesis_acs = device.acs();
        genesis_acs.recovery_commitment = Some(policy.hash());
        // The genesis AccountControlState is signed by the genesis control device (role `controller`).
        let genesis = control::sign_acs(
            &genesis_acs.body(),
            &[(&device.device_id, &device.signer)],
            self.rng,
        );
        self.st.app.acs_chain = vec![hex(&genesis)];
        self.st.app.acs_credentials = vec![hex(&device.credential().body())];
        self.st.app.device_meta.insert(
            hex(&device.device_id),
            DeviceMeta {
                label: "This device".into(),
                enrolled_at: self.now_ms,
            },
        );
        let call = NetCall::PublishKeyMaterial {
            device_id: device.device_id.to_vec(),
            bundle: up.bundle,
            opks: up.opks,
            pqopks: up.pqopks,
        };
        self.st.device = Some(device);
        let groups = recovery_groups(root.expose());
        let root_arr = zeroize::Zeroizing::new(*root.expose());
        let root_bytes: &[u8; 32] = &root_arr;
        drop(root);
        self.st.app.recovery_policy = Some(hex(&policy.body()));
        self.st.app.label = label.to_string();
        self.st.app.created_at = self.now_ms;
        // With a recovery place the account also gets the device-private kit and a key sheet that carries the place
        // (ADR-0200); without one the key is shown alone and no record is written (an account with no place).
        let (sheet, kit) = match self.recovery_place.clone() {
            Some(p) => {
                // Version 2 (ADR-0203 section 1): the sheet also carries the owner checkpoint of the head this trusted
                // device has verified, kept by the owner with the recovery material.
                let checkpoint = crate::recovery_sheet::OwnerCheckpoint {
                    account_id: genesis_acs.account_id,
                    generation: genesis_acs.generation,
                    acs_hash: genesis_acs.hash(),
                };
                let sheet = crate::recovery_sheet::Sheet::full_v2(
                    *root_bytes,
                    p.scope,
                    p.port,
                    &p.host,
                    checkpoint,
                )
                .ok()
                .map(|s| s.to_sheet_form());
                let mut kit = crate::recovery_record::RecoveryKit::make(
                    root_bytes,
                    p.scope,
                    &p.host,
                    p.port,
                    policy.epoch(),
                    arr32(self.rng),
                    None,
                );
                kit.certify(
                    root_bytes,
                    &genesis_acs.account_id,
                    &policy,
                    arr32(self.rng),
                );
                (sheet, Some(SecretHex::from(hex(&kit.to_bytes()))))
            }
            None => (None, None),
        };
        self.st.app.recovery_kit = kit;
        self.st.app.recovery_key = Some(RecoveryKeyRec {
            key_operation_id: op.clone(),
            groups,
            sheet: sheet.map(SecretHex::from),
            relationship_sheet: None,
            safety_confirmed: false,
        });
        self.enqueue(call, Purpose::PublishKeys);
        OutcomeClass::Committed
    }

    fn create_invite(&mut self, op: &OperationId) -> OutcomeClass {
        if self.st.device.is_none() || self.acs_head().is_none() {
            return OutcomeClass::Rejected {
                reason: RejectReason::StaleState,
            };
        }
        // The introduction service is the inviter's own Home, as its provider adapter offers it: with none configured
        // there is nowhere to receive a request, so nothing starts (DISCOVERY_FABRIC section 6; deviation D10).
        let Some(home) = self
            .offers
            .iter()
            .find(|o| o.is_valid())
            .map(|o| o.relay_uri.clone())
        else {
            return OutcomeClass::Rejected {
                reason: RejectReason::Unavailable,
            };
        };
        let label = self.st.app.label.clone();
        let invite_id = self.rand16();
        // The id the host polls for this invite's requests is the invite id itself, as a service id (not a relay mailbox).
        let mailbox = invite_id;
        let mut ikm = arr32(self.rng);
        let (seed, pk) = hpke::derive_key_pair(&ikm);
        let seed = zeroize::Zeroizing::new(seed);
        zeroize::Zeroize::zeroize(&mut ikm);
        let rk_digest = request_key_digest(&pk);
        let expires_at = self.now_ms + INVITE_TTL_MS;
        // The per-invite intro identity signs the descriptor (which carries the request key) and the ticket; the
        // link commits to its key digest. Neither object carries any account material (ADR-0181 sections 1, 2, 4).
        let Ok(signer) = self.intro_signer(&invite_id) else {
            return OutcomeClass::Rejected {
                reason: RejectReason::IntegrityFailure,
            };
        };
        let intro_pk = signer.public();
        let intro_digest = intro::key_digest(&intro_pk);
        let nonce = self.rand16();
        let descriptor = intro::sign_intro(
            &signer,
            intro::LBL_DESCRIPTOR_SIG,
            intro::descriptor_body(&invite_id, &label, &home, expires_at / 1000, Some(&pk)),
            self.rng,
        );
        let ticket = intro::sign_intro(
            &signer,
            intro::LBL_TICKET_SIG,
            intro::ticket_body(&invite_id, &intro_digest, expires_at / 1000, &nonce, &pk),
            self.rng,
        );
        // One opaque record for the introduction service: the signed descriptor and ticket, and the intro public key
        // they verify under (the signature entry carries only the key's digest).
        let record = cbor::encode(&V::M(vec![
            (1, V::B(descriptor)),
            (2, V::B(ticket)),
            (3, V::B(intro_pk.clone())),
        ]));
        let link = format!(
            "om:invite/{}",
            b64url(&intro::link_token(&invite_id, &intro_digest, &[&home]))
        );
        self.st.app.invites.insert(
            op.clone(),
            InviteRec {
                auto_accept_until_ms: 0,
                operation_id: op.clone(),
                invite_id: hex(&invite_id),
                link,
                expires_at,
                mailbox: hex(&mailbox),
                request_seed: hex(&*seed).into(),
                request_digest: hex(&rk_digest),
                intro_pk: hex(&intro_pk),
                intro_service: Some(home),
                revoked: false,
                used: false,
                address: None,
                group_link: None,
                card: false,
                ticket_id: None,
                previous_ticket: None,
                ticket_uses: 0,
                ticket_opened_ms: 0,
                previous_request_seed: None,
                previous_request_digest: None,
                previous_expires_at: 0,
            },
        );
        self.enqueue(
            NetCall::PutInvite {
                invite_id: invite_id.to_vec(),
                descriptor: record,
                expires_at,
                payload_limit: intro::PAYLOAD_LIMIT_BYTES,
                ticket_id: None,
                max_uses: None,
            },
            Purpose::PutInvite {
                operation_id: op.clone(),
            },
        );
        OutcomeClass::PendingNetwork
    }

    fn revoke_invite(&mut self, op: &OperationId, invite_op: &str) -> OutcomeClass {
        let Some(inv) = self.st.app.invites.get_mut(invite_op) else {
            return OutcomeClass::Rejected {
                reason: RejectReason::NotFound,
            };
        };
        inv.revoked = true;
        let id = inv.invite_id.clone();
        // A published address also closes its current and previous tickets at the Home.
        let ticket_ids: Vec<Vec<u8>> = [inv.ticket_id.as_deref(), inv.previous_ticket.as_deref()]
            .into_iter()
            .flatten()
            .filter_map(|t| hb(t).ok())
            .collect();
        match hb(&id) {
            Ok(id) => {
                self.enqueue(
                    NetCall::RevokeInvite {
                        invite_id: id,
                        ticket_ids,
                    },
                    Purpose::RevokeInvite {
                        operation_id: op.clone(),
                    },
                );
                OutcomeClass::PendingNetwork
            }
            Err(_) => OutcomeClass::Rejected {
                reason: RejectReason::IntegrityFailure,
            },
        }
    }

    fn accept_invitation(&mut self, op: &OperationId, link: &str) -> OutcomeClass {
        let rejected = |reason| OutcomeClass::Rejected { reason };
        if self.st.device.is_none() {
            return rejected(RejectReason::StaleState);
        }
        let Some(token) = parse_invite_token(link) else {
            return rejected(RejectReason::Invalid);
        };
        // invite_id (16) || SHA-256(intro public key) (32) || intro_services[]
        let Some(tok) = unb64url(token).and_then(|r| intro::parse_link_token(&r)) else {
            return rejected(RejectReason::Invalid);
        };
        if self.st.app.invites.values().any(|i| i.link == link.trim()) {
            return rejected(RejectReason::Invalid); // our own invite
        }
        let invite_id = hex(&tok.invite_id);
        if self.st.app.accepted_invites.contains(&invite_id) {
            return rejected(RejectReason::Conflict);
        }
        // The first service the inviter listed is asked for the descriptor; this runs on the user's own tap, and the
        // host sees nothing but the invite id. The descriptor is signed, so where it came from decides nothing.
        self.enqueue(
            NetCall::GetInvite {
                invite_id: tok.invite_id.to_vec(),
                service: tok.services.into_iter().next(),
            },
            Purpose::ResolveInvite {
                operation_id: op.clone(),
                invite_id,
                intro_digest: hex(&tok.intro_digest),
            },
        );
        OutcomeClass::PendingNetwork
    }

    /// The inviter accepts a pending request: the relationship is `ACCEPTED_UNBOUND` (no account is known), and one
    /// Accept goes to the requester's reply route, sealed to its request-scoped bootstrap key (ADR-0181 section 3).
    /// Unblock (ADR-0319, ADR-0362): a relationship this profile blocked, or a message request it blocked that has not
    /// expired. The LAN seed destroyed at block is not restored.
    fn unblock_person(&mut self, person_id: &str) -> OutcomeClass {
        if let Some(r) = self
            .st
            .app
            .relationships
            .values()
            .find(|r| r.person_id == person_id && r.blocked && !r.removed)
        {
            let (conv, account) = (r.id.clone(), r.peer_account_id.clone());
            self.set_blocked(&conv, false);
            self.record_block(&account, false);
            return OutcomeClass::Committed;
        }
        if let Some(i) = self
            .st
            .app
            .intros
            .values_mut()
            .find(|i| i.person_id == person_id && i.blocked)
        {
            i.blocked = false;
            let key = i.peer_intro_pk.clone();
            self.st.app.blocked_requesters.remove(&key);
            return OutcomeClass::Committed;
        }
        OutcomeClass::Rejected {
            reason: RejectReason::NotFound,
        }
    }

    pub(super) fn set_blocked(&mut self, conv: &str, blocked: bool) {
        let Some(r) = self.st.app.relationships.get_mut(conv) else {
            return;
        };
        r.blocked = blocked;
        if !blocked {
            return;
        }
        // A blocked person gets no local-delivery signalling (ADR-0158 section 9): the pair seed is destroyed.
        let peer = crate::crypto::unhex(&r.peer_ik)
            .ok()
            .and_then(|v| <[u8; 32]>::try_from(v).ok());
        if let (Some(ik), Some(dev)) = (peer, self.st.device.as_mut()) {
            dev.retire_lan_seed(&ik);
        }
    }

    fn accept_introduction(&mut self, op: &OperationId, request_id: &str) -> OutcomeClass {
        let rejected = |reason| OutcomeClass::Rejected { reason };
        // A deleted contact who wrote again (ADR-0476): the request is their chat, which only has to come back.
        if let Some(r) = self
            .st
            .app
            .relationships
            .get_mut(request_id)
            .filter(|r| r.asking())
        {
            r.removed = false;
            let account = r.peer_account_id.clone();
            self.set_blocked(request_id, false);
            self.record_block(&account, false);
            return OutcomeClass::Committed;
        }
        let found = self.st.app.intros.get(request_id).filter(|i| !i.blocked);
        let Some(intro) = found.cloned() else {
            return rejected(RejectReason::NotFound);
        };
        let Some(inv) = self.st.app.invites.get(&intro.invite_operation_id).cloned() else {
            return rejected(RejectReason::NotFound);
        };
        if intro.reply_key.expires_at <= self.now_s() {
            return rejected(RejectReason::Expired);
        }
        let (Some((head, chain, creds)), Some(my_key_dev)) = (
            self.acs_head(),
            self.st.device.as_ref().map(|d| (d.account_id, d.device_id)),
        ) else {
            return rejected(RejectReason::IntegrityFailure);
        };
        // The key the request was sealed to: an address's request key changes with each ticket (ADR-0308).
        let request_digest = intro
            .request_digest
            .clone()
            .unwrap_or_else(|| inv.request_digest.clone());
        let (Ok(rk_digest), Ok(my_intro_pk)) = (h32(&request_digest), hb(&inv.intro_pk)) else {
            return rejected(RejectReason::IntegrityFailure);
        };
        // Our own mailbox for this relationship comes from the provider adapter (no stand-in fallback).
        let Some((mb, my_route)) = self.take_route() else {
            return rejected(RejectReason::Unavailable);
        };
        let peer_route = intro.peer_route.clone();
        let conv = self.rand_id("conv");
        let my_key = self.new_delivery_key(&my_route, DELIVERY_KEY_TTL_S);
        let canon = arr32(self.rng);
        let Ok(record) = self.signed_key_record(&my_key) else {
            return rejected(RejectReason::IntegrityFailure);
        };
        let Some((genesis, genesis_node)) = self.genesis_set(&my_route) else {
            return rejected(RejectReason::IntegrityFailure);
        };
        let rnd = arr32(self.rng);
        let bind_body = intro::binding_body(
            &my_key_dev.0,
            &my_intro_pk,
            &rk_digest,
            head.generation,
            &head.hash(),
            self.now_s(),
        );
        let Some(binding) = self
            .st
            .device
            .as_ref()
            .map(|d| intro::sign_binding(&d.signer, &d.device_id, bind_body, rnd))
        else {
            return rejected(RejectReason::StaleState);
        };
        let dossier = self.dossier_value(&chain);
        let mut fields = vec![
            (0, V::U(KIND_ACCEPT)),
            (1, my_route.to_v()),
            (2, V::B(record)),
            (3, V::B(canon.to_vec())),
            (4, V::B(binding)),
            (5, V::A(chain.into_iter().map(V::B).collect())),
            (6, V::A(creds.into_iter().map(V::B).collect())),
            (7, V::B(genesis)),
        ];
        if !dossier.is_empty() {
            // ADR-0190 3.2 / ruling 1: the recovery links' policy, rotated policy and request. No time.
            fields.push((8, V::A(dossier)));
        }
        let payload = cbor::encode(&V::M(fields));
        let boot = PeerDelivery {
            public: intro.reply_key.clone(),
            bootstrap: true,
        };
        let Ok(wrapper) = self.seal_to(&boot, &peer_route, &payload) else {
            return rejected(RejectReason::PolicyDenied);
        };
        self.st.app.relationships.insert(
            conv.clone(),
            Relationship {
                id: conv.clone(),
                person_id: intro.person_id.clone(),
                display_name: intro.display_name.clone(),
                nickname: None,
                state: RelState::AcceptedUnbound,
                // No account is known until the requester's binding verifies.
                peer_account_id: String::new(),
                peer_device_id: String::new(),
                peer_ik: String::new(),
                peer_acs_body: String::new(),
                peer_credentials: vec![],
                my_mailbox: hex(&mb),
                my_relays: RelaySet::single(my_route.clone()),
                peer_relays: RelaySet::single(peer_route.clone()),
                my_boxes: vec![MyBox {
                    mailbox: hex(&mb),
                    route: my_route,
                    retired_at_ms: None,
                    drain_until_ms: 0,
                    retired_version: 0,
                    acked: false,
                    closed: false,
                }],
                my_lineage: Lineage {
                    nodes: vec![genesis_node],
                    pending: vec![],
                },
                peer_lineage: Lineage::default(),
                peer_keys: vec![],
                route_health: Default::default(),
                disappear: Default::default(),
                joined_by_invite: false,
                blocked: false,
                removed: false,
                integrity_failures: 0,
                created_at: self.now_ms,
                messages: vec![],
                seen_envelopes: vec![],
                my_delivery: vec![my_key],
                set_resend: None,
                peer_delivery: Some(boot),
                bootstrap: None,
                replay: Default::default(),
                // The inviter names the conversation: random, provider-independent, carried in the Accept.
                canon_id: Some(hex(&canon)),
                hlc_ms: 0,
                hlc_logical: 0,
                equivocated: Default::default(),
                pending_bind: Some(PendingBind {
                    my_intro_pk: inv.intro_pk.clone(),
                    peer_intro_pk: intro.peer_intro_pk.clone(),
                    request_digest,
                    deadline_ms: self.now_ms + BOOTSTRAP_TTL_S * 1000,
                }),
                held: vec![],
                head_asked_ms: 0,
                head_dirty: false,
                head_sent_ms: 0,
                multi: Multi::default(),
                peer_recovery: vec![],
                peer_links: vec![],
                relink: None,
                relinked_from: None,
                reconnect_account: self
                    .st
                    .app
                    .relationship_restore
                    .as_ref()
                    .and_then(|restore| {
                        restore.candidates.iter().find_map(|(account, candidate)| {
                            (candidate.invite_operation_id.as_ref()
                                == Some(&intro.invite_operation_id))
                            .then(|| account.clone())
                        })
                    }),
                recovery_bind: None,
                reset: Default::default(),
                peer_closed_at: None,
            },
        );
        self.st.app.intros.remove(request_id);
        self.enqueue(
            deposit_call(&peer_route, wrapper),
            Purpose::DepositAccept {
                operation_id: op.clone(),
                conversation_id: conv,
            },
        );
        OutcomeClass::PendingNetwork
    }

    fn send_message(
        &mut self,
        op: &OperationId,
        conv: &str,
        text: &str,
        reply_to: Option<&str>,
    ) -> Result<(), CoreError> {
        self.compose(
            op,
            "SendMessage",
            conv,
            Some(text),
            vec![],
            None,
            reply_to,
            &[],
        )
    }

    /// Set a 1:1 chat's disappearing timer (ADR-0318). Only an active, unblocked chat has one; any value other than
    /// off or an offered timer is refused. The change is stamped with the chat's next EventClock time, so a message
    /// either side wrote before it cannot undo it, and a newer message from either side can.
    pub(super) fn set_disappearing_timer(&mut self, conv: &str, secs: u64) -> OutcomeClass {
        if secs != 0 && !DISAPPEAR_TIMERS_S.contains(&secs) {
            return OutcomeClass::Rejected {
                reason: RejectReason::Invalid,
            };
        }
        let now = self.now_ms;
        let Some(rel) = self
            .st
            .app
            .relationships
            .get_mut(conv)
            .filter(|r| r.state == RelState::Active && !r.blocked)
        else {
            return OutcomeClass::Rejected {
                reason: RejectReason::NotFound,
            };
        };
        let clock = Hlc::next(
            Hlc {
                physical_ms: rel.hlc_ms,
                logical: rel.hlc_logical,
            },
            now,
        );
        rel.hlc_ms = clock.physical_ms;
        rel.hlc_logical = clock.logical;
        rel.disappear = DisappearRec {
            secs,
            clock_ms: clock.physical_ms.max(rel.disappear.clock_ms),
        };
        OutcomeClass::Committed
    }

    /// Delete every disappearing message whose time has come, on this device (ADR-0318; DISAPPEARING_MESSAGES_AND_RETENTION
    /// section 2). The message stays as a tombstone with no text, files, place, reply or mentions, so its EventID is
    /// still deduplicated and a late or second copy cannot bring it back (section 5). Runs on every inbound batch and
    /// intent; a screen also hides an item once its `expires_at` passes, so nothing waits on the next batch to vanish.
    fn expire_disappearing(&mut self) {
        let now_s = self.now_s();
        let app = &mut self.st.app;
        let lists = app
            .relationships
            .values_mut()
            .map(|r| &mut r.messages)
            .chain(app.relationship_history.values_mut());
        for list in lists {
            for m in list.iter_mut() {
                if m.social.expires_at_s != 0 && m.social.expires_at_s <= now_s && !m.deleted {
                    tombstone_expired(m);
                }
            }
        }
        // Rooms follow the same lifecycle under their shared timer (EVENT_MODEL "Expiry", groups).
        self.st.app.group_expire(now_s);
    }

    /// A text message with mentions (ADR-0199). In a one-to-one chat the only person who can be mentioned is the other one;
    /// ranges must lie inside the text, not overlap, and cover at least a character. Anything else is refused before an
    /// EventID or clock is spent.
    /// A message with a link preview the sender's own device built (ADR-0320). The preview is bound to the text (its URL
    /// must be a word of it) and bounded; a disappearing chat sends no previews, so it is refused there (`Invalid`).
    fn send_message_with_link_preview(
        &mut self,
        op: &OperationId,
        conv: &str,
        draft: &Draft,
        mentions: &[MentionInput],
        input: &LinkPreviewInput,
    ) -> Result<(), CoreError> {
        let room = self.st.app.groups.contains_key(conv);
        let disappearing = if room {
            h32(conv).is_ok_and(|c| self.st.app.group_has_timer(&c))
        } else {
            self.st
                .app
                .relationships
                .get(conv)
                .is_some_and(|r| r.disappear.secs > 0)
        };
        let url = input.url.trim();
        let link = (!disappearing
            && present::link_host(url).is_some()
            && present::text_carries_url(&draft.text, url))
        .then(|| {
            Some(present::LinkPreview {
                url: url.to_string(),
                title: present::card_text(&input.title, present::LINK_TITLE_MAX_BYTES)?,
                description: input
                    .description
                    .as_deref()
                    .and_then(|d| present::card_text(d, present::LINK_DESCRIPTION_MAX_BYTES)),
                image_index: None,
            })
        })
        .flatten();
        let Some(link) = link else {
            self.record(
                op,
                "SendMessage",
                OutcomeClass::Rejected {
                    reason: RejectReason::Invalid,
                },
                None,
            );
            return Ok(());
        };
        let ext = present::Extensions {
            link: Some(link),
            ..Default::default()
        };
        if room {
            let mentions: Vec<_> = mentions
                .iter()
                .map(|m| crate::groups::flow::GroupMention {
                    start: m.start as usize,
                    end: m.end as usize,
                    account: m.account_id.clone(),
                })
                .collect();
            return self.send_room_text(
                op,
                "SendMessage",
                conv,
                &draft.text,
                (
                    draft.reply_to.as_deref(),
                    draft.topic_id.as_deref(),
                    draft.thread_root_id.as_deref(),
                ),
                &mentions,
                present::extensions_value(&ext),
                false,
            );
        }
        self.send_message_mentioning(
            op,
            conv,
            &draft.text,
            draft.reply_to.as_deref(),
            mentions,
            Some(ext),
        )
    }

    /// Send a text into a group from a Core intent (a forward, or a message with a link preview).
    #[allow(clippy::too_many_arguments)]
    fn send_room_text(
        &mut self,
        op: &OperationId,
        kind: &str,
        room: &str,
        text: &str,
        (reply_to, topic, thread): (Option<&str>, Option<&str>, Option<&str>),
        mentions: &[crate::groups::flow::GroupMention],
        extension: Option<V>,
        // A release from the schedule keeps its item when the group is only busy (ADR-0414): a membership change still
        // on its way is answered "not now" instead of "unavailable".
        waits: bool,
    ) -> Result<(), CoreError> {
        let conv = h32(room).map_err(|_| CoreError::Invalid("room id"))?;
        let sent = self.in_room(|app, ctx| {
            app.group_send_message(
                ctx,
                &conv,
                crate::groups::flow::RoomMessage {
                    text,
                    files: vec![],
                    reply_to,
                    mentions,
                    extension,
                    topic,
                    thread,
                    presentation: None,
                },
            )
        })?;
        match sent {
            Ok(id) => self.record(op, kind, OutcomeClass::Committed, Some(id)),
            Err(e) => {
                let reason = match e.0 {
                    "bad_text" | "bad_mention" => RejectReason::Invalid,
                    "not_found" | "unknown_group" => RejectReason::NotFound,
                    "not_authorized" => RejectReason::Unauthorized,
                    "links_not_allowed" => RejectReason::PolicyDenied,
                    "slow_mode" => RejectReason::RateLimited,
                    "commit_in_flight" | "revoked_leaf_pending" if waits => {
                        RejectReason::RateLimited
                    }
                    _ => RejectReason::Unavailable,
                };
                self.record(op, kind, OutcomeClass::Rejected { reason }, None);
            }
        }
        Ok(())
    }

    /// A text the person's agent sends into a group by itself (ADR-0421 section 2).
    fn send_room_agent_text(
        &mut self,
        op: &OperationId,
        kind: &str,
        room: &str,
        text: &str,
        author: &agent::Author,
    ) -> Result<(), CoreError> {
        let conv = h32(room).map_err(|_| CoreError::Invalid("room id"))?;
        let sent =
            self.in_room(|app, ctx| app.group_send_agent_message(ctx, &conv, text, author))?;
        match sent {
            Ok(id) => self.record(op, kind, OutcomeClass::Committed, Some(id)),
            Err(e) => {
                let reason = match e.0 {
                    "bad_text" => RejectReason::Invalid,
                    "not_found" | "unknown_group" => RejectReason::NotFound,
                    "not_authorized" => RejectReason::Unauthorized,
                    "links_not_allowed" => RejectReason::PolicyDenied,
                    "slow_mode" => RejectReason::RateLimited,
                    _ => RejectReason::Unavailable,
                };
                self.record(op, kind, OutcomeClass::Rejected { reason }, None);
            }
        }
        Ok(())
    }

    fn send_message_mentioning(
        &mut self,
        op: &OperationId,
        conv: &str,
        text: &str,
        reply_to: Option<&str>,
        mentions: &[MentionInput],
        ext: Option<present::Extensions>,
    ) -> Result<(), CoreError> {
        let peer = self
            .st
            .app
            .relationships
            .get(conv)
            .and_then(|r| h32(&r.peer_account_id).ok());
        let spans: Option<Vec<events::MentionSpan>> = mentions
            .iter()
            .map(|m| {
                Some(events::MentionSpan {
                    start: m.start as usize,
                    end: m.end as usize,
                    account: h32(&m.account_id).ok().filter(|a| Some(*a) == peer)?,
                })
            })
            .collect();
        match spans.filter(|s| events::mention_spans_valid(text, s)) {
            Some(spans) => self.compose(
                op,
                "SendMessage",
                conv,
                Some(text),
                vec![],
                ext,
                reply_to,
                &spans,
            ),
            None => {
                self.record(
                    op,
                    "SendMessage",
                    OutcomeClass::Rejected {
                        reason: RejectReason::Invalid,
                    },
                    None,
                );
                Ok(())
            }
        }
    }

    /// [`Self::compose_as`] as the person.
    #[allow(clippy::too_many_arguments)]
    pub(super) fn compose(
        &mut self,
        op: &OperationId,
        kind: &str,
        conv: &str,
        text: Option<&str>,
        atts: Vec<AttachRec>,
        ext: Option<present::Extensions>,
        reply_to: Option<&str>,
        mentions: &[events::MentionSpan],
    ) -> Result<(), CoreError> {
        self.compose_as(None, op, kind, conv, text, atts, ext, reply_to, mentions)
    }

    /// Compose an outgoing `message.create`: text, attachments and presentation extensions. A text-only message is built
    /// and queued right here. A message with attachments gets its EventID and clock now, but its event is built only once
    /// every blob is stored (the event carries the store's receipt); until then its uploads are in the outbox.
    ///
    /// `agent_author` authors a text message as the person's agent instead of the person (ADR-0421 section 2).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn compose_as(
        &mut self,
        agent_author: Option<&agent::Author>,
        op: &OperationId,
        kind: &str,
        conv: &str,
        text: Option<&str>,
        atts: Vec<AttachRec>,
        ext: Option<present::Extensions>,
        reply_to: Option<&str>,
        mentions: &[events::MentionSpan],
    ) -> Result<(), CoreError> {
        let rejected = |reason| OutcomeClass::Rejected { reason };
        let Some(rel) = self.st.app.relationships.get(conv) else {
            self.record(op, kind, rejected(RejectReason::NotFound), None);
            return Ok(());
        };
        // A reply names a message of this same conversation that is still shown (EVENT_MODEL: `reply_to` references an
        // event in the same ConversationID). Anything else is refused before an EventID or a clock is spent.
        let reply_id: Option<[u8; 16]> = match reply_to {
            None => None,
            Some(id) => {
                let found = rel
                    .messages
                    .iter()
                    .find(|m| m.id == id && !m.lane && !m.deleted)
                    .and_then(|m| m.id.strip_prefix("msg-"))
                    .and_then(|h| h16(h).ok());
                let Some(found) = found else {
                    self.record(op, kind, rejected(RejectReason::NotFound), None);
                    return Ok(());
                };
                Some(found)
            }
        };
        let text_ok = match text {
            Some(t) => {
                t.chars().count() <= MAX_MESSAGE_CHARS && (!t.trim().is_empty() || !atts.is_empty())
            }
            None => !atts.is_empty(),
        };
        if !text_ok {
            self.record(op, kind, rejected(RejectReason::Invalid), None);
            return Ok(());
        }
        // A contact recovering their account (ADR-0190 section 5, D131): a plain text is kept on this device and sent once their
        // new device is confirmed; nothing is encrypted for it now, because the pinned head does not list that device and a
        // message is never encrypted to an unlisted device. A file or a place is not kept (refused, nothing queued), and so is
        // a text past the hold bound, so the wait cannot grow without limit.
        let held = rel.peer_recovery.iter().any(PeerRecoveryRec::is_live);
        if held
            && (!atts.is_empty()
                || ext.is_some()
                || rel
                    .messages
                    .iter()
                    .filter(|m| m.delivery == DeliveryState::WaitingForPeerRecovery)
                    .count()
                    >= MAX_HELD_FOR_RECOVERY)
        {
            self.record(op, kind, rejected(RejectReason::PeerRecovering), None);
            return Ok(());
        }
        // Active: seal and send now. Not yet bound or still establishing (ADR-0181): queue the finished event and send
        // it, sealed, the moment the relationship is ACTIVE. Nothing is encrypted or deposited before then, and there
        // is never a clear fallback. The conversation id is fixed once the Accept exists, so a queued event is final.
        let (state, has_mailbox, blocked) =
            (rel.state, rel.peer_relays.primary().is_some(), rel.blocked);
        let timer = rel.disappear.secs;
        let queue_by_state = match (state, has_mailbox, blocked) {
            (RelState::Active, true, false) => false,
            (RelState::Establishing | RelState::AcceptedUnbound, true, false) => true,
            _ => {
                self.record(op, kind, rejected(RejectReason::Unavailable), None);
                return Ok(());
            }
        };
        let queue = queue_by_state || held;
        let (Some(canon), Some(account), Some(device_id)) = (
            rel.canon_id.as_deref().and_then(|c| h32(c).ok()),
            self.st.device.as_ref().map(|d| d.account_id),
            self.st.device.as_ref().map(|d| d.device_id),
        ) else {
            self.record(op, kind, rejected(RejectReason::Unavailable), None);
            return Ok(());
        };
        if !queue && self.peer_target(rel).is_err() {
            self.record(op, kind, rejected(RejectReason::Unavailable), None);
            return Ok(());
        }
        let clock = Hlc::next(
            Hlc {
                physical_ms: rel.hlc_ms,
                logical: rel.hlc_logical,
            },
            self.now_ms,
        );
        let mid = self.rand16();
        let message_id = format!("msg-{}", hex(&mid));
        // A canonical W0 ConversationEvent (message.create); the 1:1 session AEAD authenticates it. Its EventID,
        // clock and bytes are fixed here, so queueing never changes what is eventually sent. With attachments the bytes
        // are completed later (locations and read capabilities), but the shape is checked now: nothing is uploaded for
        // a message that could not be sent.
        let refs: Option<Vec<V>> = atts
            .iter()
            .map(|a| blobs::rec_ref(a).map(|r| r.to_v()))
            .collect();
        let mention_ranges: Vec<_> = mentions.iter().map(|m| (m.start, m.end)).collect();
        let ext23 = crate::lists::annotate(
            ext.as_ref().and_then(present::extensions_value),
            text.unwrap_or_default(),
            &mention_ranges,
        );
        // Every message says it while the person asks not to be named in forwards (ADR-0442).
        let ext23 = if self.st.app.asks_unnamed() {
            present::ask_unnamed(ext23)
        } else {
            ext23
        };
        // A disappearing chat (ADR-0318): `expiry` is fixed now, at send time, and never extended by a later send.
        let expiry_s = (timer > 0).then(|| self.now_s().saturating_add(timer));
        // A status (ADR-0405) ends at its own time. It keeps the chat's timer on the wire, so an app that does not
        // know it does not change that timer, and adds `expires_after` for that app to delete it by.
        let status_until = ext.as_ref().and_then(|x| x.status_until_s);
        let mut lists = vec![];
        let payload = refs.map(|refs| {
            let body = events::message_create_body_mentions(text, refs, reply_id, mentions);
            lists = crate::lists::read(body.opt(0), ext23.as_ref());
            events::Header {
                event_id: mid,
                conversation_id: canon,
                author_account: account,
                author_device: device_id,
                clock,
                kind: events::K_CREATE,
                body: match status_until {
                    Some(_) => events::with_expires_after(body, present::STATUS_S),
                    None => body,
                },
            }
            .encode_expiring(ext23.clone(), None, expiry_s)
        });
        let Some(mut payload) =
            payload.filter(|p| registry().check("ConversationEvent", p, false).is_ok())
        else {
            self.record(op, kind, rejected(RejectReason::Invalid), None);
            return Ok(());
        };
        if let Some(a) = agent_author {
            // Text only: an attachment's event is built later, under the person's name.
            let authored = events::as_agent(&payload, &a.service, &a.endpoint, &a.grant)
                .filter(|p| atts.is_empty() && events::parse_agent(p).is_some());
            let Some(authored) = authored else {
                self.record(op, kind, rejected(RejectReason::Invalid), None);
                return Ok(());
            };
            payload = authored;
        }
        // Only an attachment that goes through a store holds the event back; a direct one is final here (its reference
        // already carries the read capability and no locations).
        let has_atts = atts.iter().any(|a| !a.direct);
        let once = ext
            .as_ref()
            .filter(|x| x.view_once)
            .and_then(|_| view_once::media_of(&atts));
        let now = self.now_ms;
        let rel = self
            .st
            .app
            .relationships
            .get_mut(conv)
            .ok_or(CoreError::NotFound("conversation"))?;
        rel.messages.push(Msg {
            id: message_id.clone(),
            outgoing: true,
            operation_id: Some(op.clone()),
            text: text.unwrap_or_default().to_string(),
            sent_at: now,
            delivery: if held {
                DeliveryState::WaitingForPeerRecovery
            } else {
                DeliveryState::PendingNetwork
            },
            envelope: None,
            digest: if has_atts {
                String::new()
            } else {
                hex(&crypto::sha256(&[&payload]))
            },
            clock_ms: clock.physical_ms,
            clock_logical: clock.logical,
            deleted: false,
            queued_event: (!has_atts).then(|| hex(&payload)),
            fan: vec![],
            attachments: atts,
            ext: ext23.as_ref().map(|x| hex(&cbor::encode(x))),
            lane: false,
            social: Social {
                view_once: once,
                agent: u8::from(agent_author.is_some()),
                retention: Some(if once.is_some() {
                    HistoryRetention::ViewOnce
                } else if expiry_s.is_some() || status_until.is_some() {
                    HistoryRetention::Disappearing
                } else {
                    HistoryRetention::Ordinary
                }),
                expires_at_s: match (expiry_s, status_until) {
                    (Some(a), Some(b)) => a.min(b),
                    (a, b) => a.or(b).unwrap_or(0),
                },
                timer_s: if expiry_s.is_some() && status_until.is_none() {
                    timer
                } else {
                    0
                },
                quiet: status_until.is_some(),
                reply_to: reply_id.map(|r| hex(&r)),
                mentions: mentions
                    .iter()
                    .map(|m| MentionRec {
                        start: m.start as u32,
                        end: m.end as u32,
                        account: hex(&m.account),
                    })
                    .collect(),
                lists,
                ..Social::default()
            },
        });
        rel.hlc_ms = clock.physical_ms;
        rel.hlc_logical = clock.logical;
        if has_atts {
            // Persisted with the message before the first upload leaves: the uploads are outbox entries.
            self.enqueue_puts(op, conv, &message_id);
        } else if !queue {
            // The ratchet advance and the outbox entry are one staged transaction: persisted before the first external effect.
            self.release_queued(conv)?;
        }
        self.record(op, kind, OutcomeClass::PendingNetwork, Some(message_id));
        Ok(())
    }

    /// Encrypt, seal and enqueue every queued outgoing event of `conv`, in order: one copy for the first-contact peer
    /// device (when the head lists it as active) and one for every other eligible device of the recipient and of
    /// ourselves (K5/K6, self-sync). A copy that cannot be sealed yet waits (never dropped, never sent in the clear).
    /// Any failure aborts the whole staged transaction, so a ratchet advance is never persisted without its outbox entry.
    fn release_queued(&mut self, conv: &str) -> Result<(), CoreError> {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return Ok(());
        };
        if rel.multi.in_view {
            return Ok(()); // a device-scoped step: the owner of the view releases afterwards
        }
        // While a recovery of this contact's account is pending nothing is encrypted for them (ADR-0190 section 5, D131).
        if rel.peer_recovery.iter().any(PeerRecoveryRec::is_live) {
            return Ok(());
        }
        let primary = if self.primary_eligible(&rel) {
            match self.peer_target(&rel) {
                Ok(t) => Some(t),
                Err(_) => return Ok(()), // still no usable key: stay queued
            }
        } else {
            None
        };
        let peer_ik = h32(&rel.peer_ik)?;
        for m in rel.messages.iter().filter(|m| m.queued_event.is_some()) {
            let payload = hb(m.queued_event.as_deref().unwrap_or_default())?;
            self.keep_for_resend(conv, &m.id, &payload);
            let mut fan = vec![];
            if let Some((pd, route)) = &primary {
                let unconfirmed = self
                    .st
                    .device
                    .as_ref()
                    .is_some_and(|d| d.session_unconfirmed(&peer_ik));
                let (env, _) = self
                    .device()?
                    .encrypt(&peer_ik, &payload)
                    .map_err(|_| CoreError::Invalid("encrypt"))?;
                let wrapper = self
                    .seal_to(pd, route, &env)
                    .map_err(|_| CoreError::Invalid("seal"))?;
                if let Some(slot) = self
                    .st
                    .app
                    .relationships
                    .get_mut(conv)
                    .and_then(|r| r.messages.iter_mut().find(|x| x.id == m.id))
                {
                    slot.envelope = Some(hex(&env));
                }
                self.note_sent(conv, &m.id, &rel.peer_device_id, &env, &peer_ik);
                self.enqueue_sealed(
                    conv,
                    route,
                    wrapper,
                    &env,
                    Purpose::DepositMessage {
                        operation_id: m.operation_id.clone().unwrap_or_default(),
                        conversation_id: conv.to_string(),
                        message_id: m.id.clone(),
                    },
                );
                fan.push(Fan {
                    device_id: rel.peer_device_id.clone(),
                    sibling: false,
                    state: FanState::Queued,
                    // Kept while the session is unconfirmed, to re-send it if a crossed initiation is lost.
                    event: unconfirmed.then(|| hex(&payload)),
                });
            }
            fan.extend(self.fan_out(conv, m, &payload)?);
            if fan.is_empty() {
                continue; // nobody to send to yet: the event stays queued
            }
            if let Some(slot) = self
                .st
                .app
                .relationships
                .get_mut(conv)
                .and_then(|r| r.messages.iter_mut().find(|x| x.id == m.id))
            {
                slot.queued_event = None;
                slot.fan = fan;
            }
        }
        Ok(())
    }

    /// TEST ONLY (`test-loopback`): encrypt and seal an arbitrary inner payload as this device so scenario tests can
    /// play a misbehaving authenticated peer (equivocation, wrong conversation, edits). Not reachable in production.
    #[cfg(feature = "test-loopback")]
    pub fn debug_inject(&mut self, conv: &str, payload: &[u8]) -> Result<(), CoreError> {
        let rel = self
            .st
            .app
            .relationships
            .get(conv)
            .cloned()
            .ok_or(CoreError::NotFound("conversation"))?;
        let (pd, route) = self
            .peer_target(&rel)
            .map_err(|_| CoreError::Invalid("no key"))?;
        let (env, _) = self
            .device()?
            .encrypt(&h32(&rel.peer_ik)?, payload)
            .map_err(|_| CoreError::Invalid("encrypt"))?;
        let wrapper = self
            .seal_to(&pd, &route, &env)
            .map_err(|_| CoreError::Invalid("seal"))?;
        self.enqueue(
            deposit_call(&route, wrapper),
            Purpose::DepositKeys {
                conversation_id: conv.to_string(),
            },
        );
        Ok(())
    }

    /// TEST ONLY (`test-loopback`): enroll a second device as a MESSAGING device by a real, signed `link_messaging`
    /// transition (tests that do not run the device-link ceremony need a way to get a multi-device ACS).
    #[cfg(feature = "test-loopback")]
    pub fn debug_link_messaging_device(&mut self) -> Result<String, CoreError> {
        let account = self.device()?.account_id;
        let mut other = crate::crypto::store::Device::new(self.rng);
        other.account_id = account;
        self.debug_link_credential(&other.credential().body())
    }

    /// TEST ONLY (`test-loopback`): like [`Self::debug_link_messaging_device`] for a credential the test built (so the
    /// test keeps the device and can act as it). The credential must name this account.
    #[cfg(feature = "test-loopback")]
    pub fn debug_link_credential(&mut self, credential_body: &[u8]) -> Result<String, CoreError> {
        let (head, _, _) = self.acs_head().ok_or(CoreError::Invalid("no acs"))?;
        let (me_id, account) = {
            let d = self.device()?;
            (d.device_id, d.account_id)
        };
        let cred = binding::Credential::from_body(credential_body)
            .map_err(|_| CoreError::Invalid("credential"))?;
        if cred.account_id != account {
            return Err(CoreError::Invalid("credential of another account"));
        }
        let mut child = head.clone();
        child.generation = head.generation + 1;
        child.previous = Some(head.hash());
        child.messaging.insert(cred.device_id);
        child.credentials.push((cred.device_id, cred.hash()));
        let signer = self.device()?.signer.clone();
        let signed = control::sign_acs(&child.body(), &[(&me_id, &signer)], self.rng);
        self.st.app.acs_credentials.push(hex(credential_body));
        self.st.app.acs_chain.push(hex(&signed));
        self.st.app.recovery_writer.authored = true;
        self.st.app.device_meta.insert(
            hex(&cred.device_id),
            DeviceMeta {
                label: "Test phone".into(),
                enrolled_at: self.now_ms,
            },
        );
        self.broadcast_account_update();
        Ok(hex(&cred.device_id))
    }

    /// TEST ONLY (`test-loopback`): like [`Self::debug_link_credential`] but the devices join as CONTROLLERS in one
    /// transition, authorized as the real transition by this lone controller (the test keeps the devices).
    #[cfg(feature = "test-loopback")]
    pub fn debug_link_controllers(
        &mut self,
        credential_bodies: &[Vec<u8>],
    ) -> Result<(), CoreError> {
        let (head, _, creds) = self.acs_head().ok_or(CoreError::Invalid("no acs"))?;
        let (me_id, signer) = {
            let d = self.device()?;
            (d.device_id, d.signer.clone())
        };
        let mut child = head.clone();
        child.generation = head.generation + 1;
        child.previous = Some(head.hash());
        let mut all = creds;
        for body in credential_bodies {
            let cred = binding::Credential::from_body(body)
                .map_err(|_| CoreError::Invalid("credential"))?;
            child.control.insert(cred.device_id);
            child.credentials.push((cred.device_id, cred.hash()));
            all.push(body.clone());
        }
        let signed = control::sign_acs(&child.body(), &[(&me_id, &signer)], self.rng);
        control::verify_successor(&head, &signed, &all)
            .map_err(|_| CoreError::Invalid("controller link not authorized"))?;
        for body in credential_bodies {
            self.st.app.acs_credentials.push(hex(body));
        }
        self.st.app.acs_chain.push(hex(&signed));
        self.st.app.recovery_writer.authored = true;
        Ok(())
    }

    fn retry_delivery(&mut self, op: &OperationId, message_id: &str) -> Result<(), CoreError> {
        let kind = "RetryDelivery";
        let found = self.st.app.relationships.values().find_map(|r| {
            r.messages
                .iter()
                .find(|m| m.id == message_id && m.outgoing)
                .map(|m| (r.id.clone(), m.clone()))
        });
        let Some((conv, msg)) = found else {
            self.record(
                op,
                kind,
                OutcomeClass::Rejected {
                    reason: RejectReason::NotFound,
                },
                None,
            );
            return Ok(());
        };
        let orig = msg
            .operation_id
            .clone()
            .ok_or(CoreError::NotFound("message operation"))?;
        // Same logical operation: while it is not terminal there is nothing to retry; the outbox already holds it.
        if self
            .st
            .app
            .ops
            .get(&orig)
            .is_some_and(|r| !r.outcome.is_terminal())
        {
            self.record(op, kind, OutcomeClass::PendingNetwork, Some(msg.id));
            return Ok(());
        }
        if self.retry_uploads(op, &conv, &msg) {
            return Ok(());
        }
        match (&msg.delivery, &msg.envelope) {
            (DeliveryState::Rejected { reason }, Some(env)) if reason.retryable() => {
                // Resend the very same inner envelope: re-running the ratchet would create a second semantic send.
                // It is re-sealed under a fresh delivery_id; the recipient dedupes the inner envelope.
                let env = hb(env)?;
                let target = self
                    .st
                    .app
                    .relationships
                    .get(&conv)
                    .and_then(|r| self.peer_target(r).ok());
                let Some((pd, route)) = target else {
                    self.record(
                        op,
                        kind,
                        OutcomeClass::Rejected {
                            reason: RejectReason::Unavailable,
                        },
                        Some(msg.id),
                    );
                    return Ok(());
                };
                let Ok(wrapper) = self.seal_to(&pd, &route, &env) else {
                    return Err(CoreError::Invalid("seal"));
                };
                self.set_delivery(&conv, &msg.id, DeliveryState::PendingNetwork);
                self.enqueue_sealed(
                    &conv,
                    &route,
                    wrapper,
                    &env,
                    Purpose::DepositMessage {
                        operation_id: op.clone(),
                        conversation_id: conv.clone(),
                        message_id: msg.id.clone(),
                    },
                );
                self.record(op, kind, OutcomeClass::PendingNetwork, Some(msg.id));
            }
            // A text kept for a contact's recovery that ended without them (D131): never encrypted, so it is released now, as
            // an ordinary send to the pinned head, unless another recovery of theirs is pending.
            (DeliveryState::Rejected { reason }, None)
                if reason.retryable() && msg.queued_event.is_some() =>
            {
                let live = self
                    .st
                    .app
                    .relationships
                    .get(&conv)
                    .is_some_and(|r| r.peer_recovery.iter().any(PeerRecoveryRec::is_live));
                if live {
                    self.record(
                        op,
                        kind,
                        OutcomeClass::Rejected {
                            reason: RejectReason::PeerRecovering,
                        },
                        Some(msg.id),
                    );
                    return Ok(());
                }
                self.set_delivery(&conv, &msg.id, DeliveryState::PendingNetwork);
                self.set_outcome(&orig, OutcomeClass::PendingNetwork);
                self.release_queued(&conv)?;
                self.record(op, kind, OutcomeClass::PendingNetwork, Some(msg.id));
            }
            (DeliveryState::Rejected { .. }, _) => self.record(
                op,
                kind,
                OutcomeClass::Rejected {
                    reason: RejectReason::Conflict,
                },
                Some(msg.id),
            ),
            _ => self.record(op, kind, OutcomeClass::Committed, Some(msg.id)),
        }
        Ok(())
    }

    // ------------------------------------------------------------------------------------------ RelaySet (D22)

    /// Is the device that signed a RelaySet record active and not quarantined in `acs`? (MULTI_RELAY 2.1: peers
    /// validate the signer against the newest ACS they hold; anything else is not an effective candidate.)
    fn signer_ok(acs: &Acs, signer_hex: &str) -> bool {
        unhex(signer_hex)
            .ok()
            .and_then(|d| <[u8; 16]>::try_from(d).ok())
            .is_some_and(|d| acs.device_active(&d))
    }

    /// A `signed-RelaySet` for `rec`, signed by this device (role `device`).
    fn sign_set(&mut self, rec: &Record) -> Option<Vec<u8>> {
        let rnd = arr32(self.rng);
        let dev = self.st.device.as_ref()?;
        Some(relayset::sign(&dev.signer, &dev.device_id, rec, rnd))
    }

    /// Version 1 of a new relationship's RelaySet: the one route it starts with.
    fn genesis_set(&mut self, route: &RelayEntry) -> Option<(Vec<u8>, Node)> {
        let rec = Record::new(1, None, vec![route.clone()])?;
        let signed = self.sign_set(&rec)?;
        let device = self.st.device.as_ref()?.device_id;
        Some((signed, Node::from_record(&rec, &device)))
    }

    /// Verify a peer's signed RelaySet against the peer's pinned ACS and credentials, and offer it to the lineage it
    /// extends. `None` when it is not acceptable (unknown or ineligible signer, bad signature, malformed record, or a
    /// continuity violation); a record whose parent has not arrived is accepted as pending.
    fn accept_peer_set(rel: &mut Relationship, signed: &[u8]) -> Option<Offer> {
        let (rec, signer) = Self::verified_peer_set(rel, signed)?;
        match rel.peer_lineage.offer(Node::from_record(&rec, &signer)) {
            Offer::Rejected(_) => None,
            o => Some(o),
        }
    }

    /// The record in a peer's signed RelaySet and its signer, verified and with nothing kept.
    fn verified_peer_set(rel: &Relationship, signed: &[u8]) -> Option<(Record, [u8; 16])> {
        let signer = relayset::claimed_signer(signed)?;
        let acs = Acs::from_body(&hb(&rel.peer_acs_body).ok()?).ok()?;
        if !acs.device_active(&signer) {
            return None;
        }
        let cred = rel
            .peer_credentials
            .iter()
            .filter_map(|c| unhex(c).ok())
            .filter_map(|c| binding::Credential::from_body(&c).ok())
            .find(|c| c.device_id == signer)?;
        let rec = relayset::open(signed, &signer, &cred.signing_pk).ok()?;
        Some((rec, signer))
    }

    /// The peer's routes become the effective record of its lineage (highest version, then smallest hash, among
    /// records whose signer is eligible now). A relationship with no signed record keeps its implicit set.
    fn refresh_peer_relays(rel: &mut Relationship) {
        // A closed identity has no routes, whatever older RelaySet records still arrive (ADR-0294).
        if rel.peer_closed_at.is_some() {
            rel.peer_relays = RelaySet::default();
            return;
        }
        let Some(acs) = hb(&rel.peer_acs_body)
            .ok()
            .and_then(|b| Acs::from_body(&b).ok())
        else {
            return;
        };
        if let Some(n) = rel.peer_lineage.effective(|s| Self::signer_ok(&acs, s)) {
            rel.peer_relays = RelaySet {
                entries: n.entries.clone(),
            };
        }
    }

    /// The genesis RelaySet that came with an Accept or a Bind (optional key 7): when present it must verify and hold
    /// the route the same message names. A peer that sends none keeps its one route as an implicit set.
    fn adopt_genesis(rel: &mut Relationship, signed: Option<&V>, route: &RelayEntry) -> bool {
        let Some(v) = signed else { return true };
        let Ok(bytes) = v.b() else { return false };
        if Self::accept_peer_set(rel, bytes).is_none() {
            return false;
        }
        Self::refresh_peer_relays(rel);
        rel.peer_relays
            .entries
            .iter()
            .any(|e| e.relay_uri == route.relay_uri && e.capability == route.capability)
    }

    /// The next RelaySet record of our lineage with `entries`, signed, and a signed key record for each route in it.
    /// A relationship with no signed history (one from before lineages) starts its lineage with this record.
    fn compose_set_update(
        &mut self,
        rel: &Relationship,
        entries: Vec<RelayEntry>,
    ) -> Option<(Vec<u8>, Node, Vec<Vec<u8>>)> {
        let (head, ..) = self.acs_head()?;
        let rec = match rel.my_lineage.effective(|s| Self::signer_ok(&head, s)) {
            Some(parent) => {
                Record::new(parent.version + 1, Some(h32(&parent.hash).ok()?), entries)?
            }
            None if rel.my_lineage.is_empty() => Record::new(1, None, entries)?,
            None => return None,
        };
        let signed = self.sign_set(&rec)?;
        let device = self.st.device.as_ref()?.device_id;
        let mut records = vec![];
        for e in &rec.entries {
            let binding = hex(&e.binding());
            let key = rel
                .my_delivery
                .iter()
                .filter(|k| k.public.route_binding == binding)
                .max_by_key(|k| k.public.expires_at)?
                .clone();
            records.push(self.signed_key_record(&key).ok()?);
        }
        Some((signed.clone(), Node::from_record(&rec, &device), records))
    }

    /// Send a RelaySet update (and the delivery keys of its routes) to the peer inside the relationship. The ratchet
    /// advance and the outbox entry are one staged transaction; on any failure the device state is put back.
    fn send_set(&mut self, conv: &str, signed: &[u8], records: &[Vec<u8>]) -> bool {
        let payload = cbor::encode(&V::M(vec![
            (0, V::U(KIND_RELAYSET)),
            (1, V::B(signed.to_vec())),
            (2, V::A(records.iter().cloned().map(V::B).collect())),
        ]));
        let primary = self.send_control(
            conv,
            &payload,
            Purpose::DepositRelaySet {
                conversation_id: conv.to_string(),
            },
        );
        // Every other device of the conversation (the peer's and ours) learns the new routes too.
        let others = self.send_to_other_devices(conv, &payload, || Purpose::DepositRelaySet {
            conversation_id: conv.to_string(),
        });
        // The lane between our own devices has no first-contact device (ADR-0378).
        let lane = |r: &Relationship| r.state == RelState::OwnDevices;
        primary || (others > 0 && self.st.app.relationships.get(conv).is_some_and(lane))
    }

    /// Is there someone to send a RelaySet of ours to now: the first-contact device, or in the lane between our own
    /// devices (ADR-0378) any of them?
    fn set_reaches(&self, rel: &Relationship) -> bool {
        match rel.state {
            RelState::OwnDevices => rel.multi.siblings.values().any(|d| !d.relays.is_empty()),
            _ => self.peer_target(rel).is_ok(),
        }
    }

    /// Encrypt `payload` in the relationship's session, seal it for the peer's best route and enqueue it.
    fn send_control(&mut self, conv: &str, payload: &[u8], purpose: Purpose) -> bool {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return false;
        };
        // K5: never encrypt to a device the pinned head does not list as active.
        if !self.cur_device_eligible(&rel) {
            return false;
        }
        let (Ok((pd, route)), Ok(peer_ik)) = (self.peer_target(&rel), h32(&rel.peer_ik)) else {
            return false;
        };
        let snapshot = self.st.device.clone();
        let env = match self
            .st
            .device
            .as_mut()
            .map(|d| d.encrypt(&peer_ik, payload))
        {
            Some(Ok((env, _))) => env,
            _ => {
                self.restore(snapshot);
                return false;
            }
        };
        let Ok(wrapper) = self.seal_to(&pd, &route, &env) else {
            self.restore(snapshot);
            return false;
        };
        let device = (rel.multi.in_view).then(|| rel.peer_device_id.clone());
        self.enqueue_sealed_for(conv, device.as_deref(), &route, wrapper, &env, purpose);
        true
    }

    /// Add a route at one more of the person's Homes to an active relationship (add: new capability, new delivery key,
    /// a new RelaySet version naming both routes; the old route stays for overlap). Returns whether one was added.
    fn add_route(&mut self, conv: &str) -> bool {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return false;
        };
        if !rel.carries_control() || rel.my_relays.entries.len() >= relayset::MAX_ENTRIES {
            return false;
        }
        let used: Vec<String> = rel
            .my_boxes
            .iter()
            .map(|b| b.route.relay_uri.clone())
            .collect();
        if !self.set_reaches(&rel)
            || !self
                .offers
                .iter()
                .any(|o| o.is_valid() && !used.contains(&o.relay_uri))
        {
            return false;
        }
        let Some((mailbox, route)) = self.take_route_excluding(&used) else {
            return false;
        };
        let key = self.new_delivery_key(&route, DELIVERY_KEY_TTL_S);
        let mut entries = rel.my_relays.entries.clone();
        entries.push(route.clone());
        let mut draft = rel;
        draft.my_delivery.push(key.clone());
        let Some((signed, node, records)) = self.compose_set_update(&draft, entries.clone()) else {
            return false;
        };
        if !self.send_set(conv, &signed, &records) {
            return false;
        }
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            r.my_relays = RelaySet { entries };
            r.my_lineage.offer(node);
            r.my_delivery.push(key);
            r.my_boxes.push(MyBox {
                mailbox: hex(&mailbox),
                route,
                retired_at_ms: None,
                drain_until_ms: 0,
                retired_version: 0,
                acked: false,
                closed: false,
            });
        }
        true
    }

    /// Our receive side of `rel` is due for renewal (ADR-0350): some route we publish, or its newest delivery key, has
    /// less than half the delivery-key lifetime left. A legacy entry (expiry 0) never ends; only its key renews.
    fn renewal_due(&self, rel: &Relationship) -> bool {
        let horizon = self.now_s().saturating_add(DELIVERY_KEY_TTL_S / 2);
        rel.my_relays.entries.iter().any(|e| {
            let b = hex(&e.binding());
            let newest = rel
                .my_delivery
                .iter()
                .filter(|k| k.public.route_binding == b)
                .map(|k| k.public.expires_at)
                .max();
            (e.expires_at != 0 && e.expires_at <= horizon) || newest.is_none_or(|x| x <= horizon)
        })
    }

    /// Renew the routes we publish to this peer before they end (ADR-0350): the next RelaySet version names the same
    /// routes (same Home, same capability, same mailbox) with a full lifetime from now, and each route gets a fresh
    /// delivery key. Older keys stay until their own end, so wrappers already sealed to them still open. Returns
    /// whether a renewal went out.
    fn renew_routes(&mut self, conv: &str) -> bool {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return false;
        };
        if !rel.carries_control()
            || rel.my_relays.is_empty()
            || !self.renewal_due(&rel)
            || !self.set_reaches(&rel)
        {
            return false;
        }
        let until = self.now_s().saturating_add(DELIVERY_KEY_TTL_S);
        let entries: Vec<RelayEntry> = rel
            .my_relays
            .entries
            .iter()
            .map(|e| {
                let mut e = e.clone();
                if e.expires_at != 0 {
                    e.expires_at = until;
                }
                e
            })
            .collect();
        let keys: Vec<DeliveryKeyRec> = entries
            .iter()
            .map(|e| self.new_delivery_key(e, DELIVERY_KEY_TTL_S))
            .collect();
        let mut draft = rel;
        draft.my_delivery.extend(keys.iter().cloned());
        let Some((signed, node, records)) = self.compose_set_update(&draft, entries.clone()) else {
            return false;
        };
        if !self.send_set(conv, &signed, &records) {
            return false;
        }
        let (now, version) = (self.now_ms, node.version);
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            for b in r.my_boxes.iter_mut().filter(|b| b.retired_at_ms.is_none()) {
                if let Some(e) = entries.iter().find(|e| e.binding() == b.route.binding()) {
                    b.route.expires_at = e.expires_at;
                }
            }
            r.my_relays = RelaySet { entries };
            r.my_lineage.offer(node);
            r.my_delivery.extend(keys);
            r.set_resend = Some(SetResend {
                version,
                signed: hex(&signed),
                sent_ms: now,
            });
        }
        true
    }

    /// Send a renewed RelaySet again when the peer has not acknowledged it after [`SET_RESEND_MS`] (ADR-0350). Stops
    /// once the record is no longer our effective one, or its keys have ended (there is nothing left to tell).
    fn resend_set(&mut self, conv: &str) {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return;
        };
        let Some(rs) = rel.set_resend.clone() else {
            return;
        };
        if !rel.carries_control() || self.now_ms < rs.sent_ms.saturating_add(SET_RESEND_MS) {
            return;
        }
        let now_s = self.now_s();
        let current = self.acs_head().and_then(|(head, ..)| {
            rel.my_lineage
                .effective(|s| Self::signer_ok(&head, s))
                .filter(|n| n.version == rs.version)
                .cloned()
        });
        let mut records = vec![];
        let mut live = current.is_some();
        for e in current.iter().flat_map(|n| n.entries.iter()) {
            let b = hex(&e.binding());
            match rel
                .my_delivery
                .iter()
                .filter(|k| k.public.route_binding == b)
                .max_by_key(|k| k.public.expires_at)
                .filter(|k| k.public.expires_at > now_s)
                .cloned()
            {
                Some(k) => match self.signed_key_record(&k) {
                    Ok(r) => records.push(r),
                    Err(_) => live = false,
                },
                None => live = false,
            }
        }
        let Ok(signed) = unhex(&rs.signed) else {
            return self.clear_resend(conv);
        };
        if !live {
            return self.clear_resend(conv);
        }
        if self.set_reaches(&rel) && self.send_set(conv, &signed, &records) {
            let now = self.now_ms;
            if let Some(r) = self.st.app.relationships.get_mut(conv)
                && let Some(x) = r.set_resend.as_mut()
            {
                x.sent_ms = now;
            }
        }
    }

    fn clear_resend(&mut self, conv: &str) {
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            r.set_resend = None;
        }
    }

    /// Forget receive keys that ended (plus skew) when a newer key for the same route is held: nothing sealed to them
    /// can still be accepted (a wrapper never outlives its key).
    fn prune_ended_keys(&mut self) {
        let now_s = self.now_s();
        for rel in self.st.app.relationships.values_mut() {
            let newest: std::collections::BTreeMap<String, u64> =
                rel.my_delivery.iter().fold(Default::default(), |mut m, k| {
                    let e = m.entry(k.public.route_binding.clone()).or_insert(0);
                    *e = (*e).max(k.public.expires_at);
                    m
                });
            rel.my_delivery.retain(|k| {
                k.public.expires_at.saturating_add(delivery::CLOCK_SKEW) >= now_s
                    || newest.get(&k.public.route_binding) == Some(&k.public.expires_at)
            });
        }
    }

    /// Stop using the Home `relay_uri` (the person moved away from it or lost it). Every relationship that has another
    /// route publishes a new RelaySet version without this one; the dropped route is still polled for the overlap
    /// (`OVERLAP_MS`, shortened once the peer is seen on a newer route), or not at all when `emergency` (the entry is
    /// gone from the set and its key records are dropped; revoking the capability at the Home is the host's business).
    /// Returns how many relationships have no other route and so stay on it.
    pub fn retire_home(&mut self, relay_uri: &str, emergency: bool) -> usize {
        self.offers.retain(|o| o.relay_uri != relay_uri);
        self.room_offers.retain(|o| o.route.relay_uri != relay_uri);
        // A Room's route there is replaced too (ADR-0453): it is owed like after a removal, the host mints one elsewhere
        // and tells the Room, and the old one is still polled for its overlap.
        let carriage = &mut self.st.app.group_carriage;
        for (room, routes) in &carriage.mine {
            let here = |e: &RelayEntry| e.relay_uri == relay_uri;
            if (routes.iter())
                .any(|r| r.retired_at.is_none() && r.entries.first().is_some_and(here))
                && !carriage.replace_owed.contains(room)
            {
                carriage.replace_owed.push(room.clone());
            }
        }
        let convs: Vec<String> = self
            .st
            .app
            .relationships
            .values()
            .filter(|r| {
                r.my_boxes
                    .iter()
                    .any(|b| b.route.relay_uri == relay_uri && b.retired_at_ms.is_none())
            })
            .map(|r| r.id.clone())
            .collect();
        let mut stuck = 0;
        for conv in convs {
            let Some(rel) = self.st.app.relationships.get(&conv).cloned() else {
                continue;
            };
            let entries: Vec<RelayEntry> = rel
                .my_relays
                .entries
                .iter()
                .filter(|e| e.relay_uri != relay_uri)
                .cloned()
                .collect();
            // A blocked person is not told where we move to, and does not hold the move up: the old route is retired here with
            // the usual overlap, and nothing is signed or sent. After an unblock the ordinary upkeep adds the new route.
            if rel.blocked {
                self.retire_route(&conv, relay_uri, entries, None, emergency);
                continue;
            }
            if entries.is_empty() || !matches!(rel.state, RelState::Active | RelState::OwnDevices) {
                stuck += 1;
                continue;
            }
            let Some((signed, node, records)) = self.compose_set_update(&rel, entries.clone())
            else {
                stuck += 1;
                continue;
            };
            if !self.send_set(&conv, &signed, &records) {
                stuck += 1;
                continue;
            }
            self.retire_route(&conv, relay_uri, entries, Some(node), emergency);
        }
        self.drop_closed_routes();
        stuck
    }

    /// Stop publishing `relay_uri` in one relationship: `entries` are what remains, `node` is the signed version that says so
    /// (none when nothing is sent, so no acknowledgement can shorten the overlap).
    fn retire_route(
        &mut self,
        conv: &str,
        relay_uri: &str,
        entries: Vec<RelayEntry>,
        node: Option<Node>,
        emergency: bool,
    ) {
        let now = self.now_ms;
        let version = node.as_ref().map_or(u64::MAX, |n| n.version);
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            r.my_relays = RelaySet { entries };
            if let Some(node) = node {
                r.my_lineage.offer(node);
            }
            for b in r
                .my_boxes
                .iter_mut()
                .filter(|b| b.route.relay_uri == relay_uri && b.retired_at_ms.is_none())
            {
                b.retired_at_ms = Some(now);
                b.retired_version = version;
                b.drain_until_ms = if emergency { now } else { now + OVERLAP_MS };
                b.closed = emergency;
            }
        }
    }

    /// Forget routes whose overlap is over: no longer polled, their delivery keys and cursor dropped.
    fn drop_closed_routes(&mut self) {
        let now = self.now_ms;
        let mut cursors: Vec<String> = vec![];
        for rel in self.st.app.relationships.values_mut() {
            for b in rel.my_boxes.iter_mut() {
                if let Some(t) = b.retired_at_ms
                    && !b.closed
                    && (now >= b.drain_until_ms || (b.acked && now >= t + ACK_GRACE_MS))
                {
                    b.closed = true;
                }
            }
            let gone: Vec<String> = rel
                .my_boxes
                .iter()
                .filter(|b| b.closed)
                .map(|b| hex(&b.route.binding()))
                .collect();
            if gone.is_empty() {
                continue;
            }
            rel.my_delivery
                .retain(|k| !gone.contains(&k.public.route_binding));
            cursors.extend(
                rel.my_boxes
                    .iter()
                    .filter(|b| b.closed)
                    .map(|b| b.mailbox.clone()),
            );
            rel.my_boxes.retain(|b| !b.closed);
        }
        for m in cursors {
            self.st.app.cursors.remove(&m);
        }
    }

    /// Run after every transition: close routes whose overlap ended, and give every active relationship a route at
    /// each of the person's other Homes the host has offered (a single-Home person is never affected).
    pub fn maintain_relays(&mut self) {
        self.sync_own_head();
        self.prune_preference_outbox();
        self.retry_dirty_heads();
        self.drop_closed_routes();
        self.maintain_addresses();
        self.maintain_group_links();
        self.refresh_wrappers();
        self.prune_ended_keys();
        self.sync_photos();
        self.sync_agent();
        self.maintain_contact_card();
        let active: Vec<String> = self
            .st
            .app
            .relationships
            .values()
            .filter(|r| r.carries_control())
            .map(|r| r.id.clone())
            .collect();
        for conv in &active {
            if !self.renew_routes(conv) {
                self.resend_set(conv);
            }
        }
        if self.offers.is_empty() {
            return;
        }
        let convs: Vec<String> = self
            .st
            .app
            .relationships
            .values()
            .filter(|r| r.carries_control())
            .map(|r| r.id.clone())
            .collect();
        for conv in convs {
            while self.add_route(&conv) {}
        }
    }

    /// A deposit made no progress. After `FAILOVER_AFTER` in a row, the very same inner envelope is sealed afresh for the
    /// peer's next route (fresh wrapper and delivery id under that route's own delivery key) and the entry is rewritten
    /// to deposit there; the route left is tried last for a while. The OM event identity never changes, and the
    /// recipient deduplicates by the inner envelope if both copies arrive.
    fn note_no_progress(&mut self, pos: usize) {
        let Some(e) = self.st.app.outbox.get_mut(pos) else {
            return;
        };
        e.fails += 1;
        if e.fails < FAILOVER_AFTER {
            return;
        }
        let (
            Some(fo),
            NetCall::Deposit {
                mailbox,
                relay_uri: Some(uri),
                ..
            },
        ) = (e.failover.clone(), e.call.clone())
        else {
            return;
        };
        e.fails = 0;
        // A deposit for another device of the conversation fails over inside that device's routes only.
        match fo.device.clone() {
            Some(dev) => {
                let conv = fo.conversation_id.clone();
                self.with_dev(&conv, &dev, |tx| {
                    tx.failover_deposit(pos, fo, &uri, &mailbox)
                });
            }
            None => self.failover_deposit(pos, fo, &uri, &mailbox),
        }
    }

    /// Seal afresh every queued 1:1 deposit whose wrapper has run down (see [`WRAPPER_REFRESH_S`]).
    fn refresh_wrappers(&mut self) {
        let now_s = self.now_s();
        let stale: Vec<usize> = (0..self.st.app.outbox.len())
            .filter(|&pos| {
                let e = &self.st.app.outbox[pos];
                e.failover.is_some()
                    && matches!(&e.call, NetCall::Deposit { bytes, .. }
                        if wrapper_stale(bytes, now_s))
            })
            .collect();
        for pos in stale {
            self.refresh_wrapper(pos);
        }
    }

    /// Re-seal the inner envelope of the deposit at `pos` for the route it targets (or, when that route is gone, the
    /// peer's first sealable one) with a full wrapper lifetime from now. Returns whether the wrapper changed. Nothing
    /// changes when no route can be sealed to or the new wrapper would not live longer.
    fn refresh_wrapper(&mut self, pos: usize) -> bool {
        let Some(e) = self.st.app.outbox.get(pos) else {
            return false;
        };
        let (Some(fo), NetCall::Deposit { bytes, .. }) = (e.failover.clone(), &e.call) else {
            return false;
        };
        let Some(old) = wrapper_expiry(bytes) else {
            return false;
        };
        match fo.device.clone() {
            Some(dev) => {
                let conv = fo.conversation_id.clone();
                self.with_dev(&conv, &dev, |tx| tx.reseal_deposit(pos, &fo, old))
                    .unwrap_or(false)
            }
            None => self.reseal_deposit(pos, &fo, old),
        }
    }

    fn reseal_deposit(&mut self, pos: usize, fo: &Failover, old_expiry: u64) -> bool {
        let Some(rel) = self.st.app.relationships.get(&fo.conversation_id).cloned() else {
            return false;
        };
        let Some(NetCall::Deposit {
            mailbox, relay_uri, ..
        }) = self.st.app.outbox.get(pos).map(|e| e.call.clone())
        else {
            return false;
        };
        let targets = self.peer_targets(&rel);
        let same = |r: &RelayEntry| {
            r.capability == mailbox && (!r.is_legacy()).then(|| r.relay_uri.clone()) == relay_uri
        };
        let Some((pd, route)) = targets
            .iter()
            .find(|(_, r)| same(r))
            .or_else(|| targets.first())
            .cloned()
        else {
            return false;
        };
        let now_s = self.now_s();
        let deadline = now_s
            .saturating_add(WRAPPER_TTL_S)
            .min(pd.public.expires_at);
        // Nothing gained (the peer's key ends soon anyway), unless the old wrapper is already past its expiry.
        let old_dead = old_expiry.saturating_add(delivery::CLOCK_SKEW) < now_s;
        if deadline <= now_s
            || (!old_dead && deadline < old_expiry.saturating_add(WRAPPER_REFRESH_S))
        {
            return false;
        }
        let Ok(inner) = hb(&fo.inner) else {
            return false;
        };
        let Ok(wrapper) = self.seal_to_deadline(&pd, &route, &inner, deadline) else {
            return false;
        };
        let moved = !same(&route);
        if let Some(e) = self.st.app.outbox.get_mut(pos) {
            e.call = deposit_again(&e.call, &route, wrapper);
            e.fails = 0;
            if moved && let Some(f) = e.failover.as_mut() {
                f.tried.clear();
            }
        }
        true
    }

    fn failover_deposit(&mut self, pos: usize, fo: Failover, uri: &str, mailbox: &[u8]) {
        let now = self.now_ms;
        let current = hex(&delivery::route_binding(uri, mailbox));
        let Some(rel) = self.st.app.relationships.get_mut(&fo.conversation_id) else {
            return;
        };
        rel.route_health.insert(current.clone(), now + UNHEALTHY_MS);
        rel.route_health.retain(|_, until| *until > now);
        let mut tried = fo.tried.clone();
        tried.push(current);
        let rel = rel.clone();
        let next = self
            .peer_targets(&rel)
            .into_iter()
            .find(|(_, r)| !tried.contains(&hex(&r.binding())));
        let inner = hb(&fo.inner).ok();
        let (Some((pd, route)), Some(inner)) = (next, inner) else {
            // Every route was tried this round: start over from the most preferred healthy one.
            if let Some(f) = self
                .st
                .app
                .outbox
                .get_mut(pos)
                .and_then(|e| e.failover.as_mut())
            {
                f.tried.clear();
            }
            return;
        };
        let Ok(wrapper) = self.seal_to(&pd, &route, &inner) else {
            return;
        };
        if let Some(e) = self.st.app.outbox.get_mut(pos) {
            e.call = deposit_again(&e.call, &route, wrapper);
            if let Some(f) = e.failover.as_mut() {
                f.tried = tried;
            }
        }
    }

    /// A peer's next RelaySet (and the delivery keys of its routes), inside the relationship. The signer must be a
    /// device the newest ACS we hold lists as active and not quarantined; the record joins the lineage (kept even as a
    /// side branch, pending when its parent is missing) and the effective set is recomputed independent of arrival
    /// order. Key records are kept only for routes some retained record names.
    fn on_relayset(&mut self, conv: &str, p: &V) -> bool {
        let Some(mut rel) = self.st.app.relationships.get(conv).cloned() else {
            return false;
        };
        let Ok(signed) = p.get(1).and_then(|x| x.b()).map(<[u8]>::to_vec) else {
            return false;
        };
        let Some(offer) = Self::accept_peer_set(&mut rel, &signed) else {
            return false;
        };
        let known: Vec<String> = rel
            .peer_lineage
            .nodes
            .iter()
            .chain(rel.peer_lineage.pending.iter())
            .flat_map(|n| n.entries.iter().map(|e| hex(&e.binding())))
            .collect();
        for record in bytes_list(p.get(2)).unwrap_or_default() {
            if let Some(km) = self.open_peer_key(&rel, &record)
                && known.contains(&hex(&km.route_binding))
            {
                Self::put_peer_key(&mut rel, &km);
            }
        }
        let before = rel.peer_relays.clone();
        Self::refresh_peer_relays(&mut rel);
        // A record sent again that is already our effective one is acknowledged again too: the first ack may have
        // been lost, and the sender keeps sending until it hears one (ADR-0350).
        let again = offer == Offer::Duplicate
            && relayset_hash(&signed).is_some_and(|h| {
                hb(&rel.peer_acs_body)
                    .ok()
                    .and_then(|b| Acs::from_body(&b).ok())
                    .and_then(|acs| {
                        rel.peer_lineage
                            .effective(|s| Self::signer_ok(&acs, s))
                            .map(|n| n.hash == h)
                    })
                    .unwrap_or(false)
            });
        let adopted = (rel.peer_relays != before || again).then(|| {
            hb(&rel.peer_acs_body)
                .ok()
                .and_then(|b| Acs::from_body(&b).ok())
                .and_then(|acs| {
                    rel.peer_lineage
                        .effective(|s| Self::signer_ok(&acs, s))
                        .map(|n| n.hash.clone())
                })
        });
        self.st.app.relationships.insert(conv.to_string(), rel);
        // Tell the peer which version we now use, so it can stop polling a route that version dropped.
        if let Some(Some(hash)) = adopted
            && let Ok(h) = h32(&hash)
        {
            let ack = cbor::encode(&V::M(vec![(0, V::U(KIND_RELAYSET_ACK)), (1, digest(&h))]));
            self.send_control(
                conv,
                &ack,
                Purpose::DepositRelaySet {
                    conversation_id: conv.to_string(),
                },
            );
        }
        // Messages that waited for a usable route go out now.
        let _ = self.release_queued(conv);
        true
    }

    /// The peer names a RelaySet version of ours it now uses. Only a hash that is in our own lineage counts; routes that
    /// version (or an earlier one) dropped are then acknowledged and close after a short grace period.
    fn on_relayset_ack(&mut self, conv: &str, p: &V) -> bool {
        let Some(rel) = self.st.app.relationships.get_mut(conv) else {
            return false;
        };
        let version = p
            .get(1)
            .ok()
            .filter(|d| d.get(0).and_then(|a| a.u()).ok() == Some(1))
            .and_then(|d| d.get(1).and_then(|h| h.b32()).ok())
            .and_then(|h| rel.my_lineage.get(&hex(&h)).map(|n| n.version));
        // A renewed set the peer now uses (or a later one) need not be sent again (ADR-0350).
        if let Some(v) = version
            && rel.set_resend.as_ref().is_some_and(|r| v >= r.version)
        {
            rel.set_resend = None;
        }
        if rel.multi.in_view {
            // Only the first-contact device's ack can retire a route early. Another device's ack proves nothing about
            // the rest, so the route stays open until the overlap bound (the safe direction).
            return true;
        }
        let Some(version) = version else {
            return false;
        };
        for b in rel.my_boxes.iter_mut() {
            if b.retired_at_ms.is_some() && version >= b.retired_version {
                b.acked = true;
            }
        }
        true
    }

    // ------------------------------------------------------------------------------------------ network results

    /// Apply the result of outbox entry `net_id`. Unknown ids are ignored (a duplicate result after a restart).
    pub fn net_result(&mut self, net_id: u64, result: NetResult) -> Result<(), CoreError> {
        let Some(pos) = self.st.app.outbox.iter().position(|e| e.id == net_id) else {
            self.call_net_result(net_id, &result);
            return Ok(());
        };
        let entry = self.st.app.outbox[pos].clone();
        // Classify: Ok/data, retry-in-place (definitely-not-sent or read-only), maybe-sent, or terminal.
        enum K {
            Done(Option<Vec<u8>>, Vec<Vec<u8>>),
            Retry,
            MaybeSent,
            Terminal(RejectReason),
        }
        let k = match result {
            NetResult::Ok => K::Done(None, vec![]),
            NetResult::Bytes { bytes } => K::Done(Some(bytes), vec![]),
            NetResult::Many { items } => K::Done(None, items),
            NetResult::Err {
                error: NetError::Unavailable,
            } => K::Retry,
            NetResult::Err {
                error: NetError::Timeout,
            } => match entry.call {
                NetCall::Deposit { .. }
                | NetCall::PutBlob { .. }
                | NetCall::SubmitIntro { .. }
                | NetCall::PutInvite { .. }
                | NetCall::RevokeInvite { .. } => K::MaybeSent,
                _ => K::Retry,
            },
            NetResult::Err {
                error: NetError::NotFound,
            } => match entry.call {
                NetCall::GetInvite { .. } | NetCall::FetchWellKnown { .. } => {
                    K::Terminal(RejectReason::NotFound)
                }
                NetCall::DeleteBlob { .. }
                | NetCall::RevokeKeyGeneration { .. }
                | NetCall::RemoveDeviceAdmission { .. }
                | NetCall::RecoveryDelete { .. } => {
                    K::Done(None, vec![]) // already gone is success
                }
                NetCall::FetchKeyMaterial { .. } => K::Retry, // the peer may not have published yet
                _ => K::Terminal(RejectReason::NotFound),
            },
            NetResult::Err {
                error: NetError::Rejected { reason },
            } => match &entry.call {
                NetCall::RecoveryDelete { .. } if reason == RejectReason::NotFound => {
                    K::Done(None, vec![])
                }
                NetCall::RecoveryDelete { .. } => K::Retry,
                _ => K::Terminal(reason),
            },
        };
        let op_of = |p: &Purpose| -> Option<(OperationId, Option<String>, Option<String>)> {
            match p {
                Purpose::PutInvite { operation_id }
                | Purpose::RevokeInvite { operation_id }
                | Purpose::ResolveInvite { operation_id, .. }
                | Purpose::ResolveContactCard { operation_id, .. }
                | Purpose::ResolveAddressDomain { operation_id, .. }
                | Purpose::ResolveAddress { operation_id, .. } => {
                    Some((operation_id.clone(), None, None))
                }
                Purpose::DepositRequest {
                    operation_id,
                    conversation_id,
                }
                | Purpose::DepositAccept {
                    operation_id,
                    conversation_id,
                }
                | Purpose::FetchPeerKeys {
                    operation_id,
                    conversation_id,
                }
                | Purpose::DepositHello {
                    operation_id,
                    conversation_id,
                } => Some((operation_id.clone(), Some(conversation_id.clone()), None)),
                Purpose::DepositMessage {
                    operation_id,
                    conversation_id,
                    message_id,
                } => Some((
                    operation_id.clone(),
                    Some(conversation_id.clone()),
                    Some(message_id.clone()),
                )),
                Purpose::PutBlob {
                    operation_id,
                    conversation_id,
                    message_id,
                    ..
                } => Some((
                    operation_id.clone(),
                    Some(conversation_id.clone()),
                    Some(message_id.clone()),
                )),
                Purpose::DepositFan {
                    operation_id,
                    conversation_id,
                    message_id,
                    ..
                } => Some((
                    operation_id.clone(),
                    Some(conversation_id.clone()),
                    Some(message_id.clone()),
                )),
                Purpose::OpenCeremonyQueue { operation_id }
                | Purpose::AdmitDevice { operation_id, .. }
                | Purpose::DepositCeremony { operation_id, .. } => {
                    Some((operation_id.clone(), None, None))
                }
                Purpose::PublishKeys
                | Purpose::RecoveryPut { .. }
                | Purpose::RecoveryDelete { .. }
                | Purpose::RecoveryReconcile { .. }
                | Purpose::RecoveryEvidence
                | Purpose::RecoveryFind
                | Purpose::OwnerRecoveryPost
                | Purpose::OwnerRecoveryRead { .. }
                | Purpose::PeerRecoveryBoard { .. }
                | Purpose::PeerRecoveryClock { .. }
                | Purpose::RecoveryInbox { .. }
                | Purpose::RevokeKeyGeneration
                | Purpose::RemoveDeviceAdmission { .. }
                | Purpose::Ack
                | Purpose::DeleteBlob { .. }
                | Purpose::RestoreBlob { .. }
                | Purpose::CopyBlob { .. }
                | Purpose::FetchDeviceKeys { .. }
                | Purpose::DepositKeys { .. }
                | Purpose::DepositAcs { .. }
                | Purpose::DepositPreference { .. }
                | Purpose::DepositSeen { .. }
                | Purpose::DepositRecoveryKit { .. }
                | Purpose::DepositReceipt { .. }
                | Purpose::DepositRecoveryNotice { .. }
                | Purpose::DepositRelaySet { .. }
                | Purpose::DepositReset { .. }
                | Purpose::GrantKeyFetch { .. }
                | Purpose::RecoveryFanout
                | Purpose::ResolveGroupLink { .. }
                | Purpose::DepositGroupLink { .. }
                | Purpose::DepositBind { .. } => None,
            }
        };
        let info = op_of(&entry.purpose);
        if let Purpose::DepositReceipt {
            conversation_id,
            device_id,
            ids,
            read,
        } = &entry.purpose
        {
            self.st.app.outbox.remove(pos);
            match k {
                K::Done(..) => {}
                K::Retry | K::MaybeSent => {
                    self.owe_again(conversation_id, device_id, ids, *read, false);
                }
                K::Terminal(RejectReason::NotFound)
                    if matches!(entry.call, NetCall::Deposit { quiet: true, .. }) =>
                {
                    self.owe_again(conversation_id, device_id, ids, *read, true);
                }
                K::Terminal(_) => {}
            }
            return Ok(());
        }
        // An older Beacon stored nothing (ADR-0387): a move is dropped, anything else goes the ordinary way.
        if matches!(k, K::Terminal(RejectReason::NotFound))
            && matches!(entry.call, NetCall::Deposit { quiet: true, .. })
            && self.quiet_refused(pos)
        {
            return Ok(());
        }
        match k {
            K::Retry => {
                self.note_no_progress(pos);
                if self.delete_gave_up(pos) {
                    self.st.app.outbox.remove(pos);
                    return Ok(());
                }
                if self.group_link_gave_up(pos) {
                    return Ok(());
                }
                if let Some((op, ..)) = &info {
                    self.set_outcome(op, OutcomeClass::PendingNetwork);
                }
                if let Some((_, Some(c), Some(m))) = &info {
                    self.set_delivery(c, m, DeliveryState::PendingNetwork);
                }
                Ok(()) // stays in the outbox, identity unchanged
            }
            K::MaybeSent => {
                self.note_no_progress(pos);
                if self.group_link_gave_up(pos) {
                    return Ok(());
                }
                // A timeout after the bytes may have left is never a rejection (UI-12): reconcile by exact retry.
                if let Some((op, ..)) = &info {
                    self.set_outcome(op, OutcomeClass::PendingReconciliation);
                }
                if let Some((_, Some(c), Some(m))) = &info {
                    self.set_delivery(c, m, DeliveryState::PendingReconciliation);
                }
                Ok(())
            }
            K::Terminal(RejectReason::Expired)
                if matches!(&entry.call, NetCall::Deposit { bytes, .. }
                    if wrapper_stale(bytes, self.now_s()))
                    && self.refresh_wrapper(pos) =>
            {
                // The Home refused a wrapper that ran out while it waited here: sealed afresh, it stays queued with
                // the same EventID. A second `expired` finds a fresh wrapper and fails the message as before.
                if let Some((op, ..)) = &info {
                    self.set_outcome(op, OutcomeClass::PendingNetwork);
                }
                if let Some((_, Some(c), Some(m))) = &info {
                    self.set_delivery(c, m, DeliveryState::PendingNetwork);
                }
                Ok(())
            }
            K::Terminal(reason) => {
                self.st.app.outbox.remove(pos);
                match &entry.purpose {
                    Purpose::RecoveryPut { generation } => {
                        self.recovery_put_refused(*generation, reason);
                        return Ok(());
                    }
                    Purpose::RecoveryReconcile { generation }
                        if reason == RejectReason::NotFound =>
                    {
                        // the record is gone from the Home: write ours again from nothing
                        self.recovery_reconciled(*generation, None);
                        return Ok(());
                    }
                    Purpose::RecoveryReconcile { .. } => return Ok(()),
                    Purpose::RecoveryEvidence => {
                        if reason == RejectReason::NotFound {
                            self.recovery_record_absent();
                        }
                        self.recovery_evidence_read(None);
                        return Ok(());
                    }
                    Purpose::RecoveryFind => {
                        self.recovery_find_refused(reason);
                        return Ok(());
                    }
                    Purpose::OwnerRecoveryRead { kind, round } => {
                        self.owner_read_done(*kind, *round, None);
                        return Ok(());
                    }
                    Purpose::PeerRecoveryBoard {
                        conv,
                        digest,
                        round,
                    } => {
                        self.peer_board_done(conv, digest, *round, None);
                        return Ok(());
                    }
                    Purpose::OwnerRecoveryPost => return Ok(()),
                    // Asked again after a pause while the wait still needs it.
                    Purpose::PeerRecoveryClock { .. } => return Ok(()),
                    Purpose::RecoveryInbox { kind } => {
                        self.inbox_done(*kind, Err(reason), &entry.call);
                        return Ok(());
                    }
                    Purpose::PutInvite { operation_id } => {
                        self.group_link_put_refused(operation_id);
                    }
                    Purpose::AdmitDevice {
                        operation_id,
                        device_id,
                        ..
                    } => {
                        self.device_admission_refused(operation_id, device_id, reason);
                        return Ok(());
                    }
                    Purpose::RemoveDeviceAdmission { device_id } => {
                        self.device_admission_ended(device_id, false);
                        return Ok(());
                    }
                    p if self.group_link_refused(p, reason) => return Ok(()),
                    _ => {}
                }
                if let Purpose::OpenCeremonyQueue { operation_id }
                | Purpose::DepositCeremony { operation_id, .. } = &entry.purpose
                {
                    self.ceremony_failed(
                        operation_id,
                        matches!(
                            entry.purpose,
                            Purpose::DepositCeremony { approval: true, .. }
                        ),
                    );
                }
                if let Purpose::FetchDeviceKeys {
                    conversation_id,
                    device_id,
                } = &entry.purpose
                {
                    self.set_fetching(conversation_id, device_id, false);
                }
                if let Purpose::DepositFan {
                    conversation_id,
                    message_id,
                    device_id,
                    ..
                } = &entry.purpose
                    && self.fan_is_sibling(conversation_id, message_id, device_id)
                {
                    // A self-sync copy that the relay refuses never touches the user's delivery state.
                    self.mark_fan(conversation_id, message_id, device_id, FanState::Sent);
                    return Ok(());
                }
                if let Some((op, conv, msg)) = info {
                    self.set_outcome(&op, OutcomeClass::Rejected { reason });
                    if matches!(entry.purpose, Purpose::PutBlob { .. })
                        && self.drop_room_upload(&op)
                    {
                        return Ok(());
                    }
                    if let (Some(c), Some(m)) = (&conv, &msg) {
                        self.set_delivery(c, m, DeliveryState::Rejected { reason });
                        if matches!(entry.purpose, Purpose::PutBlob { .. }) {
                            // The message will not go out: no sibling upload keeps running, and when it can never be
                            // retried what reached the store is removed.
                            self.abort_puts(c, m, !reason.retryable());
                        }
                    }
                    if matches!(
                        entry.purpose,
                        Purpose::DepositRequest { .. } | Purpose::DepositAccept { .. }
                    ) && let Some(c) = conv
                    {
                        self.st.app.relationships.remove(&c);
                    }
                }
                Ok(())
            }
            K::Done(bytes, items) => {
                self.st.app.outbox.remove(pos);
                self.complete(entry, bytes, items)
            }
        }
    }

    fn set_delivery(&mut self, conv: &str, message_id: &str, d: DeliveryState) {
        if let Some(m) = self
            .st
            .app
            .relationships
            .get_mut(conv)
            .and_then(|r| r.messages.iter_mut().find(|m| m.id == message_id))
            // What the other person has stays so, whatever becomes of a further copy.
            && m.delivery != DeliveryState::Delivered
        {
            m.delivery = d;
        }
    }

    fn complete(
        &mut self,
        entry: OutboxEntry,
        bytes: Option<Vec<u8>>,
        items: Vec<Vec<u8>>,
    ) -> Result<(), CoreError> {
        match entry.purpose {
            Purpose::PublishKeys => self.st.app.keys_published = true,
            Purpose::RecoveryPut { generation } => self.recovery_put_done(generation, bytes),
            Purpose::RecoveryDelete { locator } => self
                .st
                .app
                .retired_recovery_records
                .retain(|debt| debt.locator != locator),
            Purpose::RecoveryReconcile { generation } => {
                let got = match <[Vec<u8>; 2]>::try_from(items) {
                    Ok([etag, envelope]) => Some((etag, envelope)),
                    Err(_) => None,
                };
                self.recovery_reconciled(generation, got);
            }
            Purpose::RecoveryEvidence => {
                let got = <[Vec<u8>; 2]>::try_from(items)
                    .ok()
                    .map(|[etag, envelope]| (etag, envelope));
                self.recovery_evidence_read(got);
            }
            Purpose::RecoveryFind => {
                let got = match <[Vec<u8>; 2]>::try_from(items) {
                    Ok([_etag, envelope]) => Some(envelope),
                    Err(_) => None,
                };
                self.recovery_found(got);
            }
            Purpose::OwnerRecoveryRead { kind, round } => {
                self.owner_read_done(kind, round, Some((bytes, items)));
            }
            Purpose::PeerRecoveryBoard {
                conv,
                digest,
                round,
            } => self.peer_board_done(&conv, &digest, round, Some(items)),
            Purpose::PeerRecoveryClock { conv, digest } => {
                self.peer_clock_done(&conv, &digest, bytes.as_deref().unwrap_or_default());
            }
            Purpose::OwnerRecoveryPost => {}
            Purpose::RecoveryInbox { kind } => self.inbox_done(kind, Ok(items), &entry.call),
            Purpose::Ack
            | Purpose::DeleteBlob { .. }
            | Purpose::RestoreBlob { .. }
            | Purpose::RevokeKeyGeneration
            | Purpose::RecoveryFanout => {}
            Purpose::CopyBlob { blob_id } => self.on_blob_copy(&blob_id, bytes),
            Purpose::PutBlob {
                operation_id,
                conversation_id,
                message_id,
                blob_id,
            } => self.on_blob_put(
                &operation_id,
                &conversation_id,
                &message_id,
                &blob_id,
                bytes,
            )?,
            Purpose::OpenCeremonyQueue { operation_id } => {
                self.on_open_queue(&operation_id, bytes);
            }
            Purpose::AdmitDevice {
                operation_id,
                request_id,
                device_id,
            } => self.device_admitted(&operation_id, &request_id, &device_id),
            Purpose::RemoveDeviceAdmission { device_id } => {
                self.device_admission_ended(&device_id, true);
            }
            Purpose::DepositCeremony { operation_id, .. } => {
                if self
                    .st
                    .app
                    .ops
                    .get(&operation_id)
                    .is_some_and(|o| o.outcome == OutcomeClass::PendingNetwork)
                {
                    self.set_outcome(&operation_id, OutcomeClass::Committed);
                }
            }
            Purpose::PutInvite { operation_id } | Purpose::RevokeInvite { operation_id } => {
                self.set_outcome(&operation_id, OutcomeClass::Committed)
            }
            Purpose::DepositRequest { operation_id, .. }
            | Purpose::DepositAccept { operation_id, .. } => {
                self.set_outcome(&operation_id, OutcomeClass::Committed)
            }
            Purpose::DepositHello {
                operation_id,
                conversation_id,
            } => {
                // Both bindings verified and the session's first message is out: the inviter's side is now ACTIVE and
                // anything queued while it was establishing goes out, sealed.
                self.set_outcome(&operation_id, OutcomeClass::Committed);
                let awaiting_reply =
                    self.st
                        .app
                        .relationships
                        .get(&conversation_id)
                        .is_some_and(|r| {
                            r.relink.is_some() || self.restore_contact(&r.peer_account_id)
                        });
                if !awaiting_reply
                    && let Some(r) = self.st.app.relationships.get_mut(&conversation_id)
                    && r.state == RelState::Establishing
                {
                    r.state = RelState::Active;
                    r.pending_bind = None;
                    self.release_queued(&conversation_id)?;
                }
            }
            Purpose::DepositKeys { .. }
            | Purpose::DepositAcs { .. }
            | Purpose::DepositPreference { .. }
            | Purpose::DepositSeen { .. }
            | Purpose::DepositRecoveryKit { .. }
            | Purpose::DepositReceipt { .. }
            | Purpose::DepositRecoveryNotice { .. }
            | Purpose::DepositRelaySet { .. }
            | Purpose::DepositReset { .. }
            | Purpose::GrantKeyFetch { .. }
            | Purpose::DepositBind { .. } => {}
            Purpose::DepositMessage {
                operation_id,
                conversation_id,
                message_id,
            } => {
                if let Some(r) = self.st.app.relationships.get_mut(&conversation_id) {
                    let primary = r.peer_device_id.clone();
                    if let Some(m) = r.messages.iter_mut().find(|m| m.id == message_id) {
                        m.envelope = None;
                        if let Some(f) = m.fan.iter_mut().find(|f| f.device_id == primary) {
                            f.state = FanState::Sent;
                        }
                    }
                }
                self.finish_copy(&conversation_id, &message_id, &operation_id);
            }
            Purpose::DepositFan {
                operation_id,
                conversation_id,
                message_id,
                device_id,
            } => {
                self.mark_fan(&conversation_id, &message_id, &device_id, FanState::Sent);
                if !self.fan_is_sibling(&conversation_id, &message_id, &device_id) {
                    self.finish_copy(&conversation_id, &message_id, &operation_id);
                }
            }
            Purpose::FetchDeviceKeys {
                conversation_id,
                device_id,
            } => {
                self.on_device_keys(&conversation_id, &device_id, items);
            }
            Purpose::ResolveAddressDomain {
                operation_id,
                address,
            } => {
                let out = self.on_well_known(&operation_id, &address, &bytes.unwrap_or_default());
                self.set_outcome(&operation_id, out);
            }
            Purpose::ResolveContactCard {
                operation_id,
                share_id,
                intro_digest,
                referral,
            } => {
                let out = self.on_contact_card_resolved(
                    &operation_id,
                    &share_id,
                    &intro_digest,
                    referral,
                    &bytes.unwrap_or_default(),
                );
                self.set_outcome(&operation_id, out);
            }
            Purpose::ResolveAddress {
                operation_id,
                address,
            } => {
                let out =
                    self.on_address_resolved(&operation_id, &address, &bytes.unwrap_or_default());
                self.set_outcome(&operation_id, out);
            }
            Purpose::ResolveGroupLink { invite_id, at } => {
                self.on_group_link_resolved(&invite_id, at, &bytes.unwrap_or_default());
            }
            Purpose::DepositGroupLink { invite_id } => self.group_link_deposited(&invite_id),
            Purpose::ResolveInvite {
                operation_id,
                invite_id,
                intro_digest,
            } => {
                let out = self.on_invite_resolved(
                    &operation_id,
                    &invite_id,
                    &intro_digest,
                    bytes.unwrap_or_default(),
                );
                self.set_outcome(&operation_id, out);
            }
            Purpose::FetchPeerKeys {
                operation_id,
                conversation_id,
            } => {
                let out = self.on_peer_keys(&operation_id, &conversation_id, items);
                self.set_outcome(&operation_id, out);
            }
        }
        Ok(())
    }

    /// The requester resolves the invite: the request key is trusted only from a ContactDescriptor signed by the
    /// intro identity the link committed to, with a ticket signed by the same key (ADR-0181 section 2). The request
    /// is then sealed; it carries the requester's intro key and label, never an account.
    fn on_invite_resolved(
        &mut self,
        op: &OperationId,
        invite_id: &str,
        intro_digest: &str,
        record: Vec<u8>,
    ) -> OutcomeClass {
        use RejectReason::*;
        let rej = |reason| OutcomeClass::Rejected { reason };
        let (Ok(invite16), Ok(link_digest)) = (h16(invite_id), h32(intro_digest)) else {
            return rej(IntegrityFailure);
        };
        let now_s = self.now_s();
        let found = match read_intro_record(&record, &link_digest, &invite16, now_s) {
            Ok(x) if x.ticket.ticket_id == invite16 => x,
            Ok(_) => return rej(IntegrityFailure),
            Err(reason) => return rej(reason),
        };
        // The inviter's introduction service is part of the signed descriptor, so whoever served the descriptor cannot
        // redirect the request; the adapter refuses a locator it will not contact.
        self.send_message_request(
            op,
            OutgoingRequest {
                ticket16: invite16,
                request_key: found.request_key,
                peer_intro_pk: found.intro_pk,
                service: found.desc.intro_service,
                label: sanitize_label(&found.desc.label),
                payload_limit: found.ticket.payload_limit,
                accepted_invite: Some(invite_id.to_string()),
                referral: None,
            },
        )
    }

    /// The W0 `MessageRequest` object (spec/cddl/discovery.cddl) on ticket `ticket`, sealed to its request key; it carries
    /// no sender identity in the clear.
    fn seal_request(&mut self, ticket: &[u8; 16], pk: &[u8], payload: &[u8]) -> Option<Vec<u8>> {
        let rk = request_key_digest(pk);
        let mut rnd = [0u8; 64];
        self.rng.fill_bytes(&mut rnd);
        let sealed = hpke::encaps_derand(pk, &rnd);
        zeroize::Zeroize::zeroize(&mut rnd);
        let (ss, enc) = sealed.ok()?;
        let info = hpke::message_request_info(PROFILE_V1, ticket, &rk);
        let ct = hpke::key_schedule(&ss, &info).seal(b"", payload);
        Some(cbor::encode(&V::M(vec![
            (0, V::U(19)),
            (1, V::U(1)),
            (2, V::B(ticket.to_vec())),
            (3, digest(&rk)),
            (4, V::U(PROFILE_V1)),
            (5, V::B(enc)),
            (6, V::B(ct)),
        ])))
    }

    /// Seal and send the MessageRequest for a verified descriptor and ticket (an invite's or a looked-up address's), and
    /// start the relationship in `AwaitingAcceptance`. Everything passed in was checked by the caller.
    fn send_message_request(&mut self, op: &OperationId, req: OutgoingRequest) -> OutcomeClass {
        use RejectReason::*;
        let rej = |reason| OutcomeClass::Rejected { reason };
        let OutgoingRequest {
            ticket16: invite16,
            request_key: pk,
            peer_intro_pk: intro_pk,
            service,
            label,
            payload_limit,
            accepted_invite,
            referral,
        } = req;
        let rk = request_key_digest(&pk);
        let Ok(my_signer) = self.intro_signer(&invite16) else {
            return rej(IntegrityFailure);
        };
        let my_intro_pk = my_signer.public();
        // Our reply mailbox comes from the provider adapter; with none (no Home configured) nothing starts.
        let Some((my_mailbox, my_route)) = self.take_route() else {
            return rej(Unavailable);
        };
        let label_me = self.st.app.label.clone();
        // ADR-0144: a fresh request-scoped bootstrap key, bound to the reply route; never reused or promoted.
        let bootstrap_key = self.new_delivery_key(&my_route, BOOTSTRAP_TTL_S);
        let Ok(bootstrap_km) = key_material(&bootstrap_key.public) else {
            return rej(IntegrityFailure);
        };
        let route_expires = bootstrap_km.expires_at;
        // The requester's own signed descriptor: its intro key, the unverified label and nothing else.
        let sender_descriptor = intro::sign_intro(
            &my_signer,
            intro::LBL_DESCRIPTOR_SIG,
            intro::descriptor_body(
                &self.rand16(),
                &label_me,
                intro::INTRO_SERVICE_URI,
                route_expires,
                None,
            ),
            self.rng,
        );
        let payload = intro::sign_intro(
            &my_signer,
            intro::LBL_PAYLOAD_SIG,
            intro::referred_payload_body(
                &invite16,
                &rk,
                &my_intro_pk,
                &sender_descriptor,
                &intro::RouteEntry {
                    relay_uri: &my_route.relay_uri,
                    capability: &my_route.capability,
                    expires_at_s: route_expires,
                },
                bootstrap_km.to_v(),
                referral.as_deref(),
            ),
            self.rng,
        );
        if payload.len() as u64 > payload_limit {
            return rej(Quota);
        }
        let Some(request) = self.seal_request(&invite16, &pk, &payload) else {
            return rej(IntegrityFailure);
        };
        let conv = self.rand_id("conv");
        let person = self.rand_id("person");
        let my_key = self.new_delivery_key(&my_route, DELIVERY_KEY_TTL_S);
        let Some((_, genesis_node)) = self.genesis_set(&my_route) else {
            return rej(IntegrityFailure);
        };
        if let Some(id) = accepted_invite {
            self.st.app.accepted_invites.insert(id);
        }
        self.st.app.relationships.insert(
            conv.clone(),
            Relationship {
                id: conv.clone(),
                person_id: person,
                display_name: if label.is_empty() {
                    UNNAMED_CONTACT.into()
                } else {
                    label
                },
                nickname: None,
                state: RelState::AwaitingAcceptance,
                // The inviter's account is learned from its binding after acceptance, never before.
                peer_account_id: String::new(),
                peer_device_id: String::new(),
                peer_ik: String::new(),
                peer_acs_body: String::new(),
                peer_credentials: vec![],
                my_mailbox: hex(&my_mailbox),
                my_relays: RelaySet::single(my_route.clone()),
                peer_relays: RelaySet::default(),
                my_boxes: vec![MyBox {
                    mailbox: hex(&my_mailbox),
                    route: my_route,
                    retired_at_ms: None,
                    drain_until_ms: 0,
                    retired_version: 0,
                    acked: false,
                    closed: false,
                }],
                my_lineage: Lineage {
                    nodes: vec![genesis_node],
                    pending: vec![],
                },
                peer_lineage: Lineage::default(),
                peer_keys: vec![],
                route_health: Default::default(),
                disappear: Default::default(),
                joined_by_invite: false,
                blocked: false,
                removed: false,
                integrity_failures: 0,
                created_at: self.now_ms,
                messages: vec![],
                seen_envelopes: vec![],
                my_delivery: vec![my_key],
                set_resend: None,
                peer_delivery: None,
                bootstrap: Some(BootstrapRec {
                    key: bootstrap_key,
                    candidates: vec![],
                }),
                replay: Default::default(),
                canon_id: None,
                hlc_ms: 0,
                hlc_logical: 0,
                equivocated: Default::default(),
                pending_bind: Some(PendingBind {
                    my_intro_pk: hex(&my_intro_pk),
                    peer_intro_pk: hex(&intro_pk),
                    request_digest: hex(&rk),
                    deadline_ms: route_expires * 1000,
                }),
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
                reset: Default::default(),
                peer_closed_at: None,
            },
        );
        self.enqueue(
            NetCall::SubmitIntro {
                service,
                bytes: request,
            },
            Purpose::DepositRequest {
                operation_id: op.clone(),
                conversation_id: conv,
            },
        );
        OutcomeClass::PendingNetwork
    }

    /// Inviter, after the requester's Bind verified: start the PQXDH session to the requester's device and send the
    /// Hello over the established route (ADR-0181 section 3, step 4).
    fn on_peer_keys(&mut self, op: &OperationId, conv: &str, fetch: Vec<Vec<u8>>) -> OutcomeClass {
        use RejectReason::*;
        let rej = |reason| OutcomeClass::Rejected { reason };
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return rej(NotFound);
        };
        if rel.state != RelState::Establishing {
            return rej(StaleState);
        }
        if registry()
            .check(
                "AsyncKeyBundle",
                fetch.first().map(Vec::as_slice).unwrap_or(&[]),
                false,
            )
            .is_err()
        {
            return rej(IntegrityFailure); // not even a W0-valid bundle: fail closed
        }
        let (Ok(acs_body), Some(cred)) = (
            hb(&rel.peer_acs_body),
            rel.peer_credentials
                .iter()
                .filter_map(|c| unhex(c).ok())
                .find(|c| {
                    crate::crypto::binding::Credential::from_body(c)
                        .is_ok_and(|c| hex(&c.device_id) == rel.peer_device_id)
                }),
        ) else {
            return rej(IntegrityFailure);
        };
        let trusted = ds_hash(binding::LBL_ACS_HASH, &acs_body);
        let now_s = self.now_s();
        let Ok(peer_ik) = h32(&rel.peer_ik) else {
            return rej(IntegrityFailure);
        };
        let view = PeerView {
            acs_body: &acs_body,
            trusted_acs_hash: trusted,
            credential_body: &cred,
            now: now_s,
        };
        let Some(dev) = self.st.device.as_mut() else {
            return rej(StaleState);
        };
        if let Err(e) = dev.start_session(&fetch, &view, self.rng) {
            return rej(match e {
                crypto::Error::NoPrekeysPublished => Unavailable,
                _ => IntegrityFailure,
            });
        }
        // The Hello rides the requester's established key (installed from its verified Bind), not the bootstrap key.
        let Ok((pd, peer_route)) = self.peer_target(&rel) else {
            return rej(Unavailable);
        };
        let Some(canon_id) = rel.canon_id.as_deref().and_then(|c| h32(c).ok()) else {
            return rej(IntegrityFailure);
        };
        let hello = cbor::encode(&V::M(vec![
            (0, V::U(KIND_HELLO)),
            (4, V::B(canon_id.to_vec())),
        ]));
        let env = match self.st.device.as_mut().map(|d| d.encrypt(&peer_ik, &hello)) {
            Some(Ok((env, _))) => env,
            _ => return rej(IntegrityFailure),
        };
        let Ok(wrapper) = self.seal_to(&pd, &peer_route, &env) else {
            return rej(IntegrityFailure);
        };
        self.enqueue_sealed(
            conv,
            &peer_route,
            wrapper,
            &env,
            Purpose::DepositHello {
                operation_id: op.clone(),
                conversation_id: conv.to_string(),
            },
        );
        OutcomeClass::PendingNetwork
    }

    // ------------------------------------------------------------------------------------------ inbound

    /// Process relay items for `mailbox` that are newer than the committed cursor.
    pub fn inbound(&mut self, mailbox: &str, items: Vec<(u64, Vec<u8>)>) -> Result<(), CoreError> {
        self.expire_stale();
        let mut cursor = self.st.app.cursors.get(mailbox).copied().unwrap_or(0);
        let mut items = items;
        items.sort_by_key(|(s, _)| *s);
        let mut advanced = false;
        for (seq, bytes) in items {
            if seq <= cursor {
                continue;
            }
            self.inbound_one(mailbox, &bytes);
            cursor = seq;
            advanced = true;
        }
        self.maintain_prekeys();
        if advanced {
            self.st.app.cursors.insert(mailbox.to_string(), cursor);
            let pending = self
                .st
                .app
                .relationships
                .values()
                .any(|r| !r.held.is_empty() && r.my_boxes.iter().any(|b| b.mailbox == mailbox));
            if !pending {
                self.queue_mailbox_ack(mailbox, cursor);
            }
        }
        Ok(())
    }

    /// Mailbox acknowledgements are cumulative. A polled cursor may advance past a reserved wrapper to fetch its
    /// refresh, while the ACK waits until all held wrappers for that relationship are settled.
    fn queue_mailbox_ack(&mut self, mailbox: &str, cursor: u64) {
        // One pending Ack per mailbox, carrying the latest committed sequence.
        self.st
            .app
            .outbox
            .retain(|e| !matches!(&e.call, NetCall::Ack { mailbox: m, .. } if hex(m) == mailbox));
        let kind = if self
            .st
            .app
            .invites
            .values()
            .any(|i| i.mailbox == mailbox && i.intro_service.is_some())
        {
            MailboxKind::Intro
        } else {
            MailboxKind::Relay
        };
        // The Home that holds a relay mailbox is the one its route names (the host may serve several of our Homes).
        let relay_uri = self
            .st
            .app
            .relationships
            .values()
            .flat_map(|r| r.my_boxes.iter())
            .find(|b| b.mailbox == mailbox)
            .map(|b| b.route.relay_uri.clone())
            .filter(|u| u != delivery::CORE_ROUTE_URI);
        let (relay_uri, capability) = match ceremony::ack_route(self.st, mailbox) {
            Some((uri, cap)) => (Some(uri), cap),
            None => (relay_uri, vec![]),
        };
        if let Ok(m) = hb(mailbox) {
            self.enqueue(
                NetCall::Ack {
                    mailbox: m,
                    seq: cursor,
                    kind,
                    relay_uri,
                    capability,
                },
                Purpose::Ack,
            );
        }
    }

    fn ack_reconciled_mailboxes(&mut self, conv: &str) {
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return;
        };
        if !rel.held.is_empty() {
            return;
        }
        let cursors: Vec<_> = rel
            .my_boxes
            .iter()
            .filter(|b| !b.closed)
            .filter_map(|b| {
                self.st
                    .app
                    .cursors
                    .get(&b.mailbox)
                    .map(|s| (b.mailbox.clone(), *s))
            })
            .collect();
        for (mailbox, cursor) in cursors {
            self.queue_mailbox_ack(&mailbox, cursor);
        }
    }

    fn inbound_one(&mut self, mailbox: &str, bytes: &[u8]) {
        if self.on_ceremony_mailbox(mailbox, bytes) {
            return;
        }
        if let Some(op) = self
            .st
            .app
            .invites
            .iter()
            .filter(|(_, i)| i.mailbox == mailbox)
            // An address published again after it was taken down shares its mailbox with the old record.
            .min_by_key(|(_, i)| i.revoked)
            .map(|(k, _)| k.clone())
        {
            self.on_message_request(&op, bytes);
        } else if let Some(conv) = self
            .st
            .app
            .relationships
            .values()
            .find(|r| r.my_boxes.iter().any(|b| b.mailbox == mailbox && !b.closed))
            .map(|r| r.id.clone())
        {
            self.on_session_envelope(&conv, bytes);
        } // unknown mailbox: not ours, drop
    }

    /// A message in an invite mailbox. Order (ADR-0181 section 5): everything that is cheap and stateless first,
    /// then the persisted limiter, and only then the HPKE decapsulation and the signature checks.
    fn on_message_request(&mut self, invite_op: &str, bytes: &[u8]) {
        let Some(inv) = self.st.app.invites.get(invite_op).cloned() else {
            return;
        };
        let (max_bytes, max_payload) = match inv.group_link {
            Some(_) => (
                intro::MAX_LINK_REQUEST_BYTES,
                intro::LINK_PAYLOAD_LIMIT_BYTES,
            ),
            None => (intro::MAX_REQUEST_BYTES, intro::PAYLOAD_LIMIT_BYTES),
        };
        // 1. Single-use, unexpired, unrevoked invites only; 2. a bounded message.
        if inv.revoked
            || (inv.used && !inv.reusable())
            || inv.expires_at <= self.now_ms
            || bytes.len() > max_bytes
        {
            return;
        }
        // 3. The W0 MessageRequest shape.
        if registry().check("MessageRequest", bytes, false).is_err() {
            return;
        }
        let Ok(v) = cbor::decode(bytes) else { return };
        let (Some(ticket), Some(rk), Some(enc), Some(ct)) = (
            v.get(2).and_then(|x| x.b()).ok().map(<[u8]>::to_vec),
            v.get(3).and_then(|d| d.get(1)).and_then(|x| x.b32()).ok(),
            v.get(5).and_then(|x| x.b()).ok().map(<[u8]>::to_vec),
            v.get(6).and_then(|x| x.b()).ok().map(<[u8]>::to_vec),
        ) else {
            return;
        };
        // The ticket's payload limit plus the AEAD tag bounds the ciphertext, before any other work.
        if ct.len() as u64 > max_payload + intro::AEAD_TAG_BYTES {
            return;
        }
        // 4. The ticket id is this invite's, and the request-key digest is that ticket's key (ADR-0308).
        let Some((seed, request_digest)) = inv.request_key_for(&hex(&ticket)) else {
            return;
        };
        if hex(&rk) != *request_digest {
            return;
        }
        let (seed, request_digest) = (seed.clone(), request_digest.clone());
        // 5. The limiter. A refused request is dropped silently (and counted for the one aggregated notice).
        // A group link has its own bound, in the group part and in its tickets, and never crowds out a contact (ADR-0373).
        if inv.group_link.is_none() && !self.admit_first_contact() {
            return;
        }
        let (Ok(seed), Ok(ticket16)) = (h32(&seed), <[u8; 16]>::try_from(ticket.as_slice())) else {
            return;
        };
        let seed = zeroize::Zeroizing::new(seed);
        let Ok(ss) = hpke::decaps(&seed, &enc) else {
            return;
        };
        let info = hpke::message_request_info(PROFILE_V1, &ticket16, &rk);
        let Ok(pt) = hpke::key_schedule(&ss, &info).open(b"", &ct) else {
            return;
        };
        let now_s = self.now_s();
        let parsed = (|| -> Result<_, crypto::Error> {
            // The payload names the requester's intro key and is signed by it; its descriptor by the same key.
            let signer = intro::peek_body(&pt)?.get(4)?.b()?.to_vec();
            let p = intro::open_intro(&pt, intro::LBL_PAYLOAD_SIG, &signer)?;
            let b = &p.body;
            if b.get(0)?.u()? != intro::TYPE_PAYLOAD
                || b.get(1)?.u()? != 1
                || b.get(2)?.b()? != ticket16
                || b.get(3)?.get(1)?.b32()? != rk
            {
                return Err(crypto::Error::Binding("payload does not match the request"));
            }
            let d = intro::open_intro(b.get(5)?.b()?, intro::LBL_DESCRIPTOR_SIG, &signer)?;
            let desc = intro::read_descriptor(&d.body)?;
            let route = RelayEntry::from_v(b.get(8)?)
                .ok_or(crypto::Error::Binding("reply route is not a relay entry"))?;
            let reply_key = KeyMaterial::from_v(b.get(9)?)?;
            // A request to join is never taken for a contact request, nor the other way round.
            let join = intro::payload_extension(b, crate::groups::link::EXT_REQUEST)?.cloned();
            if join.is_some() != inv.group_link.is_some() {
                return Err(crypto::Error::Binding("not what this ticket is for"));
            }
            // Referrals are a label and nothing else: a malformed list is ignored, never the request.
            let referrals: Vec<Vec<u8>> = (b.opt(7))
                .and_then(|r| r.a().ok())
                .filter(|r| r.len() <= 4)
                .map(|r| {
                    r.iter()
                        .filter_map(|x| x.b().ok().map(<[u8]>::to_vec))
                        .collect()
                })
                .unwrap_or_default();
            Ok((signer, desc, route, reply_key, join, referrals))
        })();
        let Ok((peer_intro_pk, desc, route, reply_key, join, referrals)) = parsed else {
            return;
        };
        let route_exp = route.expires_at;
        // The requester's descriptor must still be live, and must not be our own intro identity.
        if desc.expires_at_s <= now_s || hex(&peer_intro_pk) == inv.intro_pk {
            return;
        }
        // The bootstrap key must be bound to exactly the reply route in the same request, fresh, and no later than
        // the route (a bounded request deadline: min(route, key)).
        if reply_key.route_binding != route.binding()
            || reply_key.expires_at <= now_s
            || (join.is_none() // a request to join is answered on its group route
                && reply_key.expires_at > now_s + BOOTSTRAP_TTL_S + BOOTSTRAP_CLOCK_SKEW_S)
            || reply_key.expires_at > route_exp
        {
            return;
        }
        // A requester blocked while their request was pending stays blocked (ADR-0295).
        if self
            .st
            .app
            .blocked_requesters
            .contains(&hex(&peer_intro_pk))
        {
            return;
        }
        // A reusable address takes one request per requester; the same intro key again is a retry, not a second person.
        if (inv.address.is_some() || inv.card)
            && self.st.app.intros.values().any(|r| {
                r.invite_operation_id == invite_op && r.peer_intro_pk == hex(&peer_intro_pk)
            })
        {
            return;
        }
        if let Some(i) = self.st.app.invites.get_mut(invite_op) {
            if !i.reusable() {
                i.used = true;
            } else if i.ticket_id.as_deref() == Some(hex(&ticket).as_str()) {
                i.ticket_uses = i.ticket_uses.saturating_add(1);
            }
        }
        if let (Some(join_ref), Some(request)) = (&inv.group_link, &join) {
            self.group_link_asked(join_ref, request, &desc.label);
            return;
        }
        let label = sanitize_label(&desc.label);
        let request_id = self.rand_id("req");
        let person_id = self.rand_id("person");
        let auto = !inv.reusable() && inv.auto_accept_until_ms > self.now_ms;
        let introduced_by = inv.card.then(|| self.introducer(&referrals)).flatten();
        self.st.app.intros.insert(
            request_id.clone(),
            IntroRec {
                request_id: request_id.clone(),
                invite_operation_id: invite_op.to_string(),
                person_id,
                display_name: if label.is_empty() {
                    UNNAMED_CONTACT.into()
                } else {
                    label
                },
                peer_intro_pk: hex(&peer_intro_pk),
                peer_route: route,
                reply_key: pub_key(&reply_key),
                request_digest: Some(request_digest),
                introduced_by,
                blocked: false,
            },
        );
        if auto {
            self.accept_by_invite(&request_id);
        }
    }

    /// The invite said to add its first user (ADR-0361). When that cannot be done now (no spare mailbox yet), the
    /// request simply stays, to be accepted by hand.
    fn accept_by_invite(&mut self, request_id: &str) {
        let Some(person) = self
            .st
            .app
            .intros
            .get(request_id)
            .map(|i| i.person_id.clone())
        else {
            return;
        };
        let op = OperationId::from(self.rand_id("op"));
        if matches!(
            self.accept_introduction(&op, request_id),
            OutcomeClass::PendingNetwork
        ) && let Some(r) = self
            .st
            .app
            .relationships
            .values_mut()
            .find(|r| r.person_id == person)
        {
            r.joined_by_invite = true;
        }
    }

    fn set_invite_auto_accept(
        &mut self,
        operation_id: &OperationId,
        enabled: bool,
    ) -> OutcomeClass {
        let Some(i) = self.st.app.invites.get_mut(operation_id) else {
            return OutcomeClass::Rejected {
                reason: RejectReason::NotFound,
            };
        };
        if i.reusable() || i.revoked {
            return OutcomeClass::Rejected {
                reason: RejectReason::Invalid,
            };
        }
        let made = i.expires_at.saturating_sub(INVITE_TTL_MS);
        i.auto_accept_until_ms = if enabled {
            (made + DAY_MS).min(i.expires_at)
        } else {
            0
        };
        OutcomeClass::Committed
    }

    fn count_failure(&mut self, conv: &str) {
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            r.integrity_failures = r.integrity_failures.saturating_add(1);
        }
    }

    /// Sealed-delivery acceptance (SEALED_SENDER_DELIVERY_PROFILE.md section 8, IMPLEMENTATION_ALGORITHMS section 3).
    /// Everything below runs in one staged transaction, so the replay record, the inner session acceptance and any
    /// application effect become durable together or not at all (a refused host commit releases nothing, and the
    /// exact wrapper simply arrives again). Outer HPKE success never authenticates the sender.
    fn on_session_envelope(&mut self, conv: &str, wrapper: &[u8]) {
        self.process_session_wrapper(conv, wrapper, false);
    }

    fn process_session_wrapper(&mut self, conv: &str, wrapper: &[u8], retry_held: bool) {
        let now_s = self.now_s();
        // 1. bounded canonical parse. A clear-sender envelope, a stripped wrapper or junk is `sealed_delivery_required`.
        if wrapper.len() > 140_000
            || registry()
                .check("SealedDeliveryEnvelope", wrapper, false)
                .is_err()
        {
            return self.count_failure(conv);
        }
        let Ok(v) = cbor::decode(wrapper) else {
            return self.count_failure(conv);
        };
        let (Ok(Ok(key_id)), Ok(Ok(delivery_id)), Ok(wrapper_exp)) = (
            v.get(3).and_then(|x| x.b()).map(<[u8; 16]>::try_from),
            v.get(4).and_then(|x| x.b()).map(<[u8; 16]>::try_from),
            v.get(7).and_then(|x| x.u()),
        ) else {
            return self.count_failure(conv);
        };
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return;
        };
        let fp = hex(&crypto::sha256(&[wrapper]));
        let rkey = format!("{}:{}", hex(&key_id), hex(&delivery_id));
        // 2. durable replay state before live key material is needed: an exact COMPLETE/REJECTED retry is idempotent.
        if let Some(old) = rel.replay.get(&rkey) {
            if old.fingerprint != fp {
                return self.count_failure(conv); // same (key, id), different wrapper: collision, never a new branch
            }
            if !retry_held || old.state != ReplayState::Reserved {
                return;
            }
        }
        // 3. relationship-local delivery key by opaque id (ordinary keys, or the request-scoped bootstrap key).
        let found = rel
            .my_delivery
            .iter()
            .find(|k| hb(&k.public.key_id).is_ok_and(|b| b == key_id))
            .map(|k| (k.clone(), false))
            .or_else(|| {
                rel.bootstrap
                    .as_ref()
                    .filter(|b| hb(&b.key.public.key_id).is_ok_and(|x| x == key_id))
                    .map(|b| (b.key.clone(), true))
            });
        let Some((key, is_bootstrap)) = found else {
            return self.count_failure(conv); // delivery_key_unknown_or_stale
        };
        // The key names its route by binding; that route is one of the mailboxes we poll and has not been closed.
        let Some(route) = rel
            .my_boxes
            .iter()
            .find(|b| !b.closed && hex(&b.route.binding()) == key.public.route_binding)
            .map(|b| b.route.clone())
        else {
            return self.count_failure(conv); // delivery_key_unknown_or_stale
        };
        let Ok(seed) = h32(&key.seed) else {
            return;
        };
        let seed = zeroize::Zeroizing::new(seed);
        // 4. route binding, key expiry, wrapper expiry no later than the key.
        if hex(&route.binding()) != key.public.route_binding
            || now_s > key.public.expires_at.saturating_add(delivery::CLOCK_SKEW)
            || wrapper_exp > key.public.expires_at
        {
            return self.count_failure(conv);
        }
        // 5. outer HPKE open + bucket validation.
        let Ok(opened) = delivery::open(
            wrapper,
            &seed,
            &key_id,
            &route.relay_uri,
            &route.capability,
            now_s,
        ) else {
            return self.count_failure(conv); // delivery_open_failed / delivery_expired
        };
        // 6. bootstrap candidate budget, checked before a replay record is allocated.
        if is_bootstrap
            && rel.bootstrap.as_ref().is_some_and(|b| {
                !b.candidates.contains(&fp) && b.candidates.len() >= MAX_BOOTSTRAP_CANDIDATES
            })
        {
            return self.count_failure(conv);
        }
        // 7. RESERVED (transaction-local), then the unchanged inner envelope through the normal inbound API.
        let Some(rel) = self.st.app.relationships.get_mut(conv) else {
            return;
        };
        if is_bootstrap && let Some(b) = rel.bootstrap.as_mut() {
            b.candidates.push(fp.clone());
        }
        rel.replay.insert(
            rkey.clone(),
            ReplayRec {
                fingerprint: fp,
                state: ReplayState::Reserved,
                expires_at: wrapper_exp,
            },
        );
        let verdict = self.process_inner(
            conv,
            &opened.inner_envelope,
            is_bootstrap,
            wrapper,
            wrapper_exp,
        );
        if verdict == Inner::Held {
            let pending = self
                .st
                .app
                .relationships
                .get(conv)
                .is_some_and(|r| r.peer_recovery.iter().any(PeerRecoveryRec::is_live));
            // ADR-0144: keep the exact wrapper reserved until a verified refresh can decide its outcome.
            if !self.hold(conv, wrapper) {
                if let Some(rel) = self.st.app.relationships.get_mut(conv) {
                    rel.replay.remove(&rkey);
                }
                // A full hold queue during recovery is not a peer integrity failure (ADR-0190 section 5).
                if !pending {
                    self.count_failure(conv);
                }
            }
            // While a recovery of the peer's account is tracked nothing is asked of the new device's side
            // (ADR-0190 section 5): the contact's own record decides, not a refresh request.
            if !pending {
                self.ask_head(conv);
            }
            return;
        }
        if let Some(r) = self.st.app.relationships.get_mut(conv)
            && r.recovery_bind
                .as_ref()
                .is_some_and(|b| b.bytes == hex(wrapper))
        {
            r.replay.remove(&rkey);
            if let Some(b) = r.bootstrap.as_mut() {
                b.candidates
                    .retain(|candidate| candidate != &hex(&crypto::sha256(&[wrapper])));
            }
            return;
        }
        let accepted = verdict == Inner::Accepted;
        // 8. COMPLETE or REJECTED in the same transaction as the inner acceptance.
        if let Some(rel) = self.st.app.relationships.get_mut(conv) {
            if let Some(r) = rel.replay.get_mut(&rkey) {
                r.state = if accepted {
                    ReplayState::Complete
                } else {
                    ReplayState::Rejected
                };
            }
            if !accepted {
                rel.integrity_failures = rel.integrity_failures.saturating_add(1);
            }
            // Tombstones live only through the authenticated window plus skew.
            rel.replay
                .retain(|_, r| r.expires_at.saturating_add(delivery::CLOCK_SKEW) >= now_s);
        }
        self.relink_ready(conv);
    }

    /// Process one complete inner payload. Returns whether it was definitively accepted (a duplicate of an
    /// already-processed payload is accepted idempotently with no effect).
    ///
    /// Before the relationship is bound the payload is not a session envelope: the requester's bootstrap key admits
    /// exactly one thing, the inviter's Accept, and an unbound inviter admits exactly the requester's Bind
    /// (ADR-0181 section 3). Both are plain CBOR inside the sealed delivery and authenticate by their own signatures.
    fn process_inner(
        &mut self,
        conv: &str,
        env: &[u8],
        via_bootstrap: bool,
        wrapper: &[u8],
        wrapper_exp: u64,
    ) -> Inner {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return Inner::Rejected;
        };
        let env_id = hex(&crypto::sha256(&[env]));
        // A notice is never deduplicated by its inner hash: a resend of the same evidence is how a contact that lost
        // its record restarts (ADR-0190 section 6). Its own record makes a repeat harmless (one digest, one record).
        if !recovery_peer::is_notice_inner(env) && rel.seen_envelopes.contains(&env_id) {
            return Inner::Accepted; // the same inner envelope under a fresh wrapper (sender retry): not an attack, no effect
        }
        let unbound_inviter =
            rel.state == RelState::AcceptedUnbound && rel.peer_account_id.is_empty();
        if via_bootstrap || unbound_inviter {
            let kind = if via_bootstrap {
                KIND_ACCEPT
            } else {
                KIND_BIND
            };
            let ok = cbor::decode(env)
                .ok()
                .filter(|p| p.get(0).and_then(|x| x.u()).ok() == Some(kind))
                .is_some_and(|p| {
                    if via_bootstrap {
                        self.on_accept(conv, &p, wrapper)
                    } else {
                        self.on_bind(conv, &p, wrapper)
                    }
                });
            if ok && let Some(r) = self.st.app.relationships.get_mut(conv) {
                r.seen_envelopes.push(env_id);
            }
            return ok.into();
        }
        // ADR-0190 3.1: a RecoveryNotice is the inner plaintext in place of a session envelope (first entry `0: 34`).
        // It authenticates by its own contents, needs no session and touches no cryptographic state.
        if recovery_peer::is_notice_inner(env) {
            return self.on_recovery_notice(conv, env);
        }
        // ADR-0285: a signed SessionReset is the inner plaintext in place of a session envelope. It authenticates by
        // its own signature and needs no session, so a broken session cannot stop it.
        if reset::is_reset_inner(env) {
            return self.on_session_reset(conv, &rel, env);
        }
        let Ok(peer_account) = h32(&rel.peer_account_id) else {
            return Inner::Rejected;
        };
        let Some(my_account) = self.st.device.as_ref().map(|d| d.account_id) else {
            return Inner::Rejected;
        };
        // Who sent it, by the identity key on the envelope: a device of the peer's account, or one of ours (self-sync).
        let sender_ik = Self::envelope_sender(env);
        let known = sender_ik.and_then(|ik| {
            self.st.device.as_ref().and_then(|d| {
                d.peer_devices
                    .iter()
                    .find(|p| p.0 == ik && (p.1 == peer_account || p.1 == my_account))
                    .copied()
            })
        });
        // K12 (ONE_TO_ONE_SESSION_MANAGEMENT section 3): an envelope from a device the held head does not list may
        // come from a device linked after that head. That is not a verdict: hold it until the head is refreshed.
        let lane = rel.state == RelState::OwnDevices;
        if known.is_none()
            && (rel.state == RelState::Active || lane)
            && let Some(ik) = sender_ik
        {
            return if self.peer_ik_revoked(&rel, &ik) {
                Inner::Rejected
            } else {
                Inner::Held
            };
        }
        let account = known.map_or(peer_account, |k| k.1);
        let sibling = account == my_account && account != peer_account;
        // ADR-0285: who may be asked to re-send. Only an active device the held head lists, in a live, current,
        // unblocked relationship; never anyone the envelope merely names.
        let reportable =
            known.filter(|k| k.3 && rel.carries_control() && self.relink_is_current(&rel));
        // Section 6 (K3): a new session from a device is admitted only at or above its floor, in every relationship
        // state. A relationship started again by invitation is still Establishing when its first session arrives, and
        // that is the case ADR-0289 item 5 keeps the restored floor for (AI crypto review 2026-12-12, finding F2-1).
        // Only a reportable device is answered with a reset; anything else below the floor is simply refused.
        if let Some(k) = known
            && reset::envelope_initiates(env)
            && let Err(floor) = self.check_floor(&rel, &account, &hex(&k.2))
        {
            return match reportable {
                Some(k) => self.on_undecryptable(
                    conv,
                    &env_id,
                    k.2,
                    sibling,
                    reset::BELOW_FLOOR,
                    Some(floor),
                    wrapper_exp,
                ),
                None => Inner::Rejected,
            };
        }
        // Section 7: our session with the device is replaced by its new initiation only when we asked for that. Taking
        // a fresh introduction from the same device in place of a chat that can no longer reach it is such an ask
        // (ADR-0352).
        let replace = known.is_some_and(|k| {
            Self::reset_pending_for(&rel, &hex(&k.2))
                || self.relink_replaces_session(&rel, &hex(&k.2))
        });
        let unconfirmed_before = sender_ik
            .zip(self.st.device.as_ref())
            .is_some_and(|(ik, d)| d.session_unconfirmed(&ik));
        let Some(dev) = self.st.device.as_mut() else {
            return Inner::Rejected;
        };
        // A payload that is not accepted must leave the cryptographic state untouched on every path
        // (audit M6): decrypting advances the ratchet, so snapshot first and restore on rejection.
        let snapshot = Some(dev.clone());
        // ADR-0137: the relationship context is mandatory and is checked before any session lookup or secret operation.
        let res = dev.decrypt_context(
            &RelationshipContext::new(account),
            env,
            !sibling && rel.state == RelState::Active,
            replace,
            self.rng,
        );
        let (pt, sender, call) = match res {
            Ok((ik, pt, _, call)) => {
                let pt = zeroize::Zeroizing::new(pt);
                let sender = dev
                    .peer_devices
                    .iter()
                    .find(|d| d.0 == ik && d.1 == account)
                    .map(|d| d.2);
                match sender {
                    Some(s) => (pt, s, call),
                    None => {
                        self.restore(snapshot);
                        return Inner::Rejected;
                    }
                }
            }
            // K4: both devices initiated and ours has the lower ephemeral key. The peer's initiation is ignored, not
            // an integrity failure; the peer drops its own and answers on ours.
            Err(crypto::Error::CrossedInitiation) => return Inner::Accepted,
            // A copy of a message this device already decrypted, under a wrapper we had not seen (a sender retry or a
            // second route, held back past the inner-envelope memory). Not lost, so no reset: a reset here would make
            // the sender drop a working session and spend our one-time prekeys (AI crypto review 2026-12-12, F2-2).
            Err(crypto::Error::OldMessage) => {
                self.restore(snapshot);
                return Inner::Accepted;
            }
            // ADR-0285 section 2: a session-layer failure from a device we know is recorded and answered with a
            // signed reset, so the message is asked for again instead of being lost without a word.
            Err(e) => {
                self.restore(snapshot);
                return match (reset::reason_of(&e), reportable) {
                    (Some(reason), Some(k)) => self.on_undecryptable(
                        conv,
                        &env_id,
                        k.2,
                        sibling,
                        reason,
                        None,
                        wrapper_exp,
                    ),
                    _ => Inner::Rejected,
                };
            }
        };
        // Our initiation was unconfirmed and the session is no longer ours: the peer's initiation won (K4). (A plain
        // reply also confirms the session, but then it is still the one we initiated.)
        let replaced = unconfirmed_before
            && sender_ik
                .zip(self.st.device.as_ref())
                .is_some_and(|(ik, d)| !d.session_is_initiator(&ik));
        if call {
            // Even an unsupported or inadmissible authenticated call consumes its ratchet slot.
            // Never interpret plaintext authenticated with the call label as an ordinary message.
            if self.calls_enabled && !lane {
                self.receive_call(conv, sender, &pt, wrapper_exp);
            }
            if let Some(r) = self.st.app.relationships.get_mut(conv) {
                remember_envelope(r, env_id);
            }
            return Inner::Accepted;
        }
        let Ok(p) = cbor::decode(&pt) else {
            self.restore(snapshot);
            return Inner::Rejected;
        };
        let kind = p.get(0).and_then(|x| x.u()).unwrap_or(0);
        let live = lane || matches!(rel.state, RelState::Establishing | RelState::Active);
        let ok = match kind {
            // The lane between our own devices holds no conversation: an event in it has no meaning (ADR-0378).
            events::OBJECT_TYPE if lane => true,
            crate::calls::OBJECT_TYPE => true, // type 44 requires the authenticated call context
            // The Hello is the first session message after both bindings verified; it activates the requester.
            KIND_HELLO => !sibling && self.on_hello(conv, &p),
            // Nothing but the Hello is accepted while the relationship is not yet bound.
            _ if !live || !self.relink_is_current(&rel) => false,
            KIND_KEYS => self
                .for_sender(conv, sender, sibling, |tx| tx.on_keys(conv, &p))
                .unwrap_or(false),
            KIND_RELAYSET => self
                .for_sender(conv, sender, sibling, |tx| tx.on_relayset(conv, &p))
                .unwrap_or(false),
            KIND_RELAYSET_ACK => self
                .for_sender(conv, sender, sibling, |tx| tx.on_relayset_ack(conv, &p))
                .unwrap_or(false),
            // Sibling head traffic uses the sibling session and still requires our own chain and a controller head.
            KIND_ACS_UPDATE if sibling => self.on_sibling_acs_update(&p),
            KIND_ACS_REQUEST if sibling => self.on_sibling_acs_request(conv, &sender, &p),
            KIND_ACS_UPDATE => self.on_acs_update(conv, &p),
            KIND_ACS_REQUEST => self.on_acs_request(conv, &p),
            KIND_RECOVERY_VETO => !sibling && self.on_peer_veto(conv, &p),
            reset::KIND_RESET_ANSWER => self.on_reset_answer(conv, sender, &p),
            #[cfg(feature = "local-delivery")]
            lan_grant::KIND_LAN_FETCH_GRANT => {
                !sibling && self.on_lan_fetch_grant(conv, sender, &p)
            }
            photo::KIND_PROFILE_PHOTO => !sibling && self.on_profile_photo(conv, &p),
            agent::KIND_AGENT_NOTICE => !sibling && self.on_agent_notice(conv, &sender, &p),
            contact_card::KIND_CONTACT_CARD => !sibling && self.on_contact_card(conv, &sender, &p),
            KIND_ENROLLED => {
                sibling
                    && match self.on_enrolled(&p) {
                        Some(notices) => {
                            self.ack_enrolled(conv, sender, &notices);
                            self.retry_held_after_own_head();
                            true
                        }
                        None => false,
                    }
            }
            KIND_ENROLLED_ACK => sibling && self.on_enrolled_ack(&sender, &p),
            preferences::KIND_PREFERENCE => sibling && self.on_preference(&sender, &p),
            // Consumed either way: an inadmissible kit changes nothing and is not acknowledged (ADR-0451).
            recovery_kit_sync::KIND_RECOVERY_KIT => {
                if sibling {
                    self.on_recovery_kit(sender, &p);
                }
                sibling
            }
            recovery_kit_sync::KIND_RECOVERY_KIT_ACK => {
                if sibling {
                    self.on_recovery_kit_ack(sender, &p);
                }
                sibling
            }
            own_devices::KIND_OWN_DEVICES => sibling && self.on_own_devices(&sender, &p).is_some(),
            events::OBJECT_TYPE if crate::groups::carriage::is_lane_event(&pt) => {
                match self.on_group_lane(conv, &pt, sender, sibling) {
                    Inner::Accepted => true,
                    Inner::Rejected => false,
                    Inner::Held => {
                        self.restore(snapshot);
                        return Inner::Held;
                    }
                }
            }
            events::OBJECT_TYPE => self.on_event(conv, &pt, sender, sibling),
            _ => true, // unknown payload kinds from a newer client are ignored, not fatal
        };
        if !ok {
            self.restore(snapshot);
            return Inner::Rejected;
        }
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            remember_envelope(r, env_id);
        }
        self.raise_floor(conv, &hex(&sender));
        if rel.state == RelState::Establishing
            && !sibling
            && hex(&sender) == rel.peer_device_id
            && (rel.relink.is_some() || self.restore_contact(&rel.peer_account_id))
            && let Some(r) = self.st.app.relationships.get_mut(conv)
        {
            r.state = RelState::Active;
            r.pending_bind = None;
            let _ = self.release_queued(conv);
        }
        // The device answered (so the session it was sent on is confirmed), or its session replaced ours: copies sent
        // on the lost one go again on the winner. Anything that waited for a session or route goes out now.
        self.after_inbound(conv, sender, replaced);
        Inner::Accepted
    }

    /// The `(head, credentials)` of a peer's chain sent with its binding, refused above the first-contact cap before
    /// any signature is checked (ADR-0181 section 6), then verified to an ACS head.
    fn first_contact_head(
        chain: Option<Vec<Vec<u8>>>,
        creds: Option<Vec<Vec<u8>>>,
        dossier: Option<&V>,
    ) -> Option<(Acs, Vec<Vec<u8>>)> {
        let (chain, creds) = (chain?, creds?);
        if chain.is_empty() || chain.len() > FIRST_CONTACT_MAX_CHAIN {
            return None;
        }
        // ADR-0190 ruling 1: a first contact with an already-recovered account follows the normal first-contact
        // rules (no earlier trust to protect), so a recovery link replays from the dossier that rides with the chain.
        // Without a dossier a recovery link has no policy to verify against and the chain is refused, as before.
        let links = recovery_peer::first_contact_evidence(&recovery_peer::parse_dossier(dossier)?)?;
        let head = control::verify_chain_with(&chain, &creds, &links).ok()?;
        Some((head, creds))
    }

    /// Requester: the inviter's Accept arrived on the request-scoped bootstrap key (the winning commit, ADR-0145).
    /// Verify the inviter's `IntroIdentityBinding` for the intro key the link committed to, pin its account, install
    /// its established delivery key, and answer with our own Bind.
    fn on_accept(&mut self, conv: &str, p: &V, wrapper: &[u8]) -> bool {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return false;
        };
        let (RelState::AwaitingAcceptance, Some(pb)) = (rel.state, rel.pending_bind.clone()) else {
            return false;
        };
        // The inviter's route: a relay entry, or (a peer from before routes existed) its bare 16-byte mailbox.
        let route = match p.get(1) {
            Ok(V::B(mb)) if mb.len() == 16 => Some(RelayEntry::legacy(mb)),
            Ok(v) => RelayEntry::from_v(v),
            Err(_) => None,
        };
        let (Some(route), Ok(record), Ok(canon), Ok(binding)) = (
            route,
            p.get(2).and_then(|x| x.b()).map(<[u8]>::to_vec),
            p.get(3).and_then(|x| x.b32()),
            p.get(4).and_then(|x| x.b()).map(<[u8]>::to_vec),
        ) else {
            return false;
        };
        let (Some(chain), Some(creds)) = (bytes_list(p.get(5)), bytes_list(p.get(6))) else {
            return false;
        };
        let Some((head, creds)) =
            Self::first_contact_head(Some(chain.clone()), Some(creds), p.opt(8))
        else {
            return false;
        };
        let (Ok(peer_intro), Ok(rk), Ok(my_intro)) = (
            hb(&pb.peer_intro_pk),
            h32(&pb.request_digest),
            hb(&pb.my_intro_pk),
        ) else {
            return false;
        };
        let Ok(vb) = intro::verify_binding(
            &binding,
            &head,
            &creds,
            &intro::BindingExpect {
                intro_identity: &peer_intro,
                request_key_digest: &rk,
            },
        ) else {
            return false;
        };
        if self
            .st
            .device
            .as_ref()
            .is_none_or(|d| d.account_id == head.account_id)
        {
            return false;
        }
        let mut upd = rel.clone();
        self.bind_peer(&mut upd, &head, &vb, &creds);
        upd.peer_relays = RelaySet::single(route.clone());
        // The inviter's signed genesis RelaySet, when it sent one: it must hold the route the Accept names.
        if !Self::adopt_genesis(&mut upd, p.opt(7), &route) {
            return false;
        }
        let Some(km) = self.verify_peer_record(&upd, &record, &route) else {
            return false;
        };
        let pd = PeerDelivery {
            public: pub_key(&km),
            bootstrap: false,
        };
        // Our Bind: the same kind of binding for the intro identity we used, sealed to the inviter's established key.
        let Some((bind, bind_route, grant)) = self.build_bind(&upd, &pd, &my_intro, &rk) else {
            return false;
        };
        if !self.check_reconnect_binding(&mut upd, &head, &chain, &creds, p.opt(8), wrapper) {
            return false;
        }
        let Some(dev) = self.st.device.as_mut() else {
            return false;
        };
        if dev.trust_peer(head.body(), creds.clone()).is_err() {
            return false;
        }
        upd.state = RelState::AcceptedUnbound;
        upd.peer_delivery = Some(pd);
        upd.canon_id = Some(hex(&canon));
        upd.bootstrap = None; // the request-scoped key dies in the commit that installed the established route
        self.st.app.relationships.insert(conv.to_string(), upd);
        self.remember_room_peer_chain(conv, &chain, &creds);
        // The grant goes first: the inviter fetches as soon as it has read the Bind.
        self.enqueue(
            grant,
            Purpose::GrantKeyFetch {
                conversation_id: conv.to_string(),
            },
        );
        self.enqueue(
            deposit_call(&bind_route, bind),
            Purpose::DepositBind {
                conversation_id: conv.to_string(),
            },
        );
        true
    }

    /// Inviter: the requester's Bind arrived. Verify its binding for the intro key it signed the request with, pin its
    /// account, install its established key, and start the session (the Hello follows once its device bundle is fetched).
    fn on_bind(&mut self, conv: &str, p: &V, wrapper: &[u8]) -> bool {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return false;
        };
        let (RelState::AcceptedUnbound, Some(pb), Some(route)) = (
            rel.state,
            rel.pending_bind.clone(),
            rel.peer_relays.primary().cloned(),
        ) else {
            return false;
        };
        let (Ok(record), Ok(binding)) = (
            p.get(1).and_then(|x| x.b()).map(<[u8]>::to_vec),
            p.get(2).and_then(|x| x.b()).map(<[u8]>::to_vec),
        ) else {
            return false;
        };
        let (Some(chain), Some(creds)) = (bytes_list(p.get(3)), bytes_list(p.get(4))) else {
            return false;
        };
        let Some((head, creds)) =
            Self::first_contact_head(Some(chain.clone()), Some(creds), p.opt(8))
        else {
            return false;
        };
        let (Ok(peer_intro), Ok(rk)) = (hb(&pb.peer_intro_pk), h32(&pb.request_digest)) else {
            return false;
        };
        let Ok(vb) = intro::verify_binding(
            &binding,
            &head,
            &creds,
            &intro::BindingExpect {
                intro_identity: &peer_intro,
                request_key_digest: &rk,
            },
        ) else {
            return false;
        };
        if self
            .st
            .device
            .as_ref()
            .is_none_or(|d| d.account_id == head.account_id)
        {
            return false;
        }
        let mut upd = rel.clone();
        self.bind_peer(&mut upd, &head, &vb, &creds);
        if !Self::adopt_genesis(&mut upd, p.opt(7), &route) {
            return false;
        }
        let Some(km) = self.verify_peer_record(&upd, &record, &route) else {
            return false;
        };
        if !self.check_reconnect_binding(&mut upd, &head, &chain, &creds, p.opt(8), wrapper) {
            return false;
        }
        let Some(dev) = self.st.device.as_mut() else {
            return false;
        };
        if dev.trust_peer(head.body(), creds.clone()).is_err() {
            return false;
        }
        let device_id = vb.device_id.to_vec();
        // Where the requester's key pool is and the capability it issued for this relationship (absent from a peer
        // that predates relationship fetch capabilities: the fetch then fails closed at the Home).
        let capability = p
            .get(5)
            .and_then(|x| x.b())
            .map(<[u8]>::to_vec)
            .unwrap_or_default();
        let service = p.get(6).and_then(|x| x.t()).ok().map(String::from);
        upd.state = RelState::Establishing;
        upd.peer_delivery = Some(PeerDelivery {
            public: pub_key(&km),
            bootstrap: false,
        });
        self.st.app.relationships.insert(conv.to_string(), upd);
        self.remember_room_peer_chain(conv, &chain, &creds);
        self.enqueue(
            NetCall::FetchKeyMaterial {
                device_id,
                service,
                capability,
            },
            Purpose::FetchPeerKeys {
                operation_id: String::new(),
                conversation_id: conv.to_string(),
            },
        );
        true
    }

    /// Fill a relationship's peer fields from a verified ACS head and the device that signed the binding.
    fn bind_peer(
        &self,
        rel: &mut Relationship,
        head: &Acs,
        vb: &intro::VerifiedBinding,
        creds: &[Vec<u8>],
    ) {
        rel.peer_account_id = hex(&head.account_id);
        rel.peer_device_id = hex(&vb.device_id);
        rel.peer_ik = hex(&vb.credential.ik);
        rel.peer_acs_body = hex(&head.body());
        rel.peer_credentials = creds.iter().map(|c| hex(c)).collect();
    }

    /// The requester's Bind: our signed key record, our `IntroIdentityBinding`, our chain and credentials, sealed to
    /// the inviter's established key. Returns the wrapper and the inviter's route.
    fn build_bind(
        &mut self,
        rel: &Relationship,
        to: &PeerDelivery,
        my_intro: &[u8],
        rk: &[u8; 32],
    ) -> Option<(Vec<u8>, RelayEntry, NetCall)> {
        let (head, chain, creds) = self.acs_head()?;
        let my_key = rel.my_delivery.first().cloned()?;
        // The per-relationship capability with which the inviter fetches our device bundle (ASYNC_KEY_MATERIAL 2.1,
        // D4), and the Home that holds our key pool. The Home learns the capability's hash from `GrantKeyFetch`.
        let fetch_cap = arr32(self.rng);
        let key_service = rel.my_relays.primary()?.relay_uri.clone();
        let genesis = {
            let first = rel.my_lineage.nodes.iter().find(|n| n.version == 1)?;
            let rec = Record::new(1, None, first.entries.clone())?;
            self.sign_set(&rec)?
        };
        let grant = NetCall::GrantKeyFetch {
            device_id: self.st.device.as_ref()?.device_id.to_vec(),
            capability: fetch_cap.to_vec(),
        };
        let record = self.signed_key_record(&my_key).ok()?;
        let rnd = arr32(self.rng);
        let body = intro::binding_body(
            &self.st.device.as_ref()?.account_id,
            my_intro,
            rk,
            head.generation,
            &head.hash(),
            self.now_s(),
        );
        let binding = self
            .st
            .device
            .as_ref()
            .map(|d| intro::sign_binding(&d.signer, &d.device_id, body, rnd))?;
        let dossier = self.dossier_value(&chain);
        let mut fields = vec![
            (0, V::U(KIND_BIND)),
            (1, V::B(record)),
            (2, V::B(binding)),
            (3, V::A(chain.into_iter().map(V::B).collect())),
            (4, V::A(creds.into_iter().map(V::B).collect())),
            (5, V::B(fetch_cap.to_vec())),
            (6, V::T(key_service)),
            (7, V::B(genesis)),
        ];
        if !dossier.is_empty() {
            fields.push((8, V::A(dossier)));
        }
        let payload = cbor::encode(&V::M(fields));
        let route = rel.peer_relays.primary().cloned()?;
        let wrapper = self.seal_to(to, &route, &payload).ok()?;
        Some((wrapper, route, grant))
    }

    fn restore(&mut self, snapshot: Option<crate::crypto::store::Device>) {
        if let Some(d) = snapshot {
            self.st.device = Some(d);
        }
    }

    /// Verify a peer's signed `SealedDeliveryKeyRecord` against the relationship (profile section 4): signed by the
    /// pinned peer device, which must be active in the pinned ACS head, bound to the peer's own route, unexpired.
    fn verify_peer_record(
        &self,
        rel: &Relationship,
        record: &[u8],
        peer_route: &RelayEntry,
    ) -> Option<KeyMaterial> {
        let km = self.open_peer_key(rel, record)?;
        (km.route_binding == peer_route.binding()).then_some(km)
    }

    /// A peer's signed key record, checked except for which route it belongs to: signed by the pinned peer device,
    /// active in the pinned ACS head, unexpired and not beyond the delivery-key lifetime.
    fn open_peer_key(&self, rel: &Relationship, record: &[u8]) -> Option<KeyMaterial> {
        let cred = rel
            .peer_credentials
            .iter()
            .filter_map(|c| unhex(c).ok())
            .filter_map(|c| binding::Credential::from_body(&c).ok())
            .find(|c| hex(&c.device_id) == rel.peer_device_id)?;
        let acs = Acs::from_body(&hb(&rel.peer_acs_body).ok()?).ok()?;
        if !acs.device_active(&cred.device_id) {
            return None;
        }
        let km = delivery::open_key_record(record, &cred.device_id, &cred.signing_pk).ok()?;
        (km.expires_at > self.now_s() && km.expires_at <= self.now_s() + DELIVERY_KEY_TTL_S)
            .then_some(km)
    }

    /// Install an established peer key from an authenticated inner control message. A newer record for the same route
    /// replaces the old one (delivery-key rotation); an older or identical one changes nothing.
    fn install_peer_key(&mut self, conv: &str, km: &KeyMaterial) {
        let Some(r) = self.st.app.relationships.get_mut(conv) else {
            return;
        };
        Self::put_peer_key(r, km);
        // Messages queued while the relationship was establishing now go out, sealed.
        if self.release_queued(conv).is_err() {
            // A seal/encrypt failure here must not strand the key install: the messages stay queued.
        }
    }

    /// Keep `km` as the established key for its route: in `peer_delivery` when that holds the same route (or only the
    /// bootstrap key), otherwise among `peer_keys`.
    fn put_peer_key(r: &mut Relationship, km: &KeyMaterial) {
        let new = PeerDelivery {
            public: pub_key(km),
            bootstrap: false,
        };
        match &r.peer_delivery {
            None => r.peer_delivery = Some(new),
            Some(pd) if pd.bootstrap => r.peer_delivery = Some(new),
            Some(pd) if pd.public.route_binding == new.public.route_binding => {
                if pd.public.expires_at < km.expires_at {
                    r.peer_delivery = Some(new);
                }
            }
            Some(_) => {
                let at = r
                    .peer_keys
                    .iter()
                    .position(|k| k.public.route_binding == new.public.route_binding);
                match at {
                    Some(i) if r.peer_keys[i].public.expires_at < km.expires_at => {
                        r.peer_keys[i] = new
                    }
                    Some(_) => {}
                    None if r.peer_keys.len() < MAX_PEER_KEYS => r.peer_keys.push(new),
                    None => {}
                }
            }
        }
    }

    /// Requester: the inviter's Hello authenticated in the PQXDH session and names the conversation from the Accept.
    /// Both bindings are verified, so the relationship is ACTIVE (ADR-0181 section 3, step 4).
    fn on_hello(&mut self, conv: &str, p: &V) -> bool {
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return false;
        };
        let Ok(canon) = p.get(4).and_then(|x| x.b32()) else {
            return false;
        };
        if rel.state != RelState::AcceptedUnbound
            || rel.canon_id.as_deref() != Some(hex(&canon).as_str())
            || !self.relink_is_current(rel)
        {
            return false;
        }
        if let Some(r) = self.st.app.relationships.get_mut(conv) {
            r.state = RelState::Active;
            r.pending_bind = None;
        }
        // The signed delivery record also confirms to the inviter that the fresh session reached us.
        let key = self
            .st
            .app
            .relationships
            .get(conv)
            .filter(|r| {
                r.relink.is_some()
                    || self.restore_contact(&r.peer_account_id)
                    || !self.st.app.recovery_links.is_empty()
            })
            .and_then(|r| r.my_delivery.first().cloned());
        if let Some(record) = key.and_then(|k| self.signed_key_record(&k).ok()) {
            let payload = cbor::encode(&V::M(vec![(0, V::U(KIND_KEYS)), (3, V::B(record))]));
            self.send_control(
                conv,
                &payload,
                Purpose::DepositKeys {
                    conversation_id: conv.into(),
                },
            );
        }
        // Anything composed while unbound goes out now, sealed (a failure leaves it queued).
        let _ = self.release_queued(conv);
        true
    }

    fn on_keys(&mut self, conv: &str, p: &V) -> bool {
        let Some(rel) = self.st.app.relationships.get(conv).cloned() else {
            return false;
        };
        let Ok(record) = p.get(3).and_then(|x| x.b()).map(<[u8]>::to_vec) else {
            return false;
        };
        let Some(km) = self.open_peer_key(&rel, &record) else {
            return false;
        };
        // The key must belong to one of the routes in the peer's current set.
        if !rel
            .peer_relays
            .entries
            .iter()
            .any(|e| e.binding() == km.route_binding)
        {
            return false;
        }
        self.install_peer_key(conv, &km);
        true
    }

    /// Validate authenticated conversation bytes against the enabled grammar, check authorship and
    /// conversation binding, then apply the event through the existing deduplication and reducers.
    ///
    /// A message a contact's agent sent (or our own, from our other device) is service-authored and acts for that
    /// account (ADR-0421 section 2): the same checks apply to the account it names, and it is kept as the agent's.
    fn on_event(&mut self, conv: &str, bytes: &[u8], sender: [u8; 16], sibling: bool) -> bool {
        if let Some(agent) = events::parse_agent(bytes) {
            let mark = self.agent_mark(conv, &agent, sender, sibling);
            let id = format!("msg-{}", hex(&agent.event.event_id));
            let mut ev = agent.event;
            ev.author_device = sender;
            let done = self.apply_event(conv, &ev, bytes, sender, sibling);
            if done
                && let Some(m) = self
                    .st
                    .app
                    .relationships
                    .get_mut(conv)
                    .and_then(|r| r.messages.iter_mut().find(|m| m.id == id))
                && m.social.agent == 0
            {
                m.social.agent = mark;
            }
            return done;
        }
        let Ok(ev) = crate::expressive::decode_event(bytes, self.expressive_enabled) else {
            return false;
        };
        self.apply_event(conv, &ev, bytes, sender, sibling)
    }

    fn apply_event(
        &mut self,
        conv: &str,
        ev: &events::Event,
        bytes: &[u8],
        sender: [u8; 16],
        sibling: bool,
    ) -> bool {
        if sibling {
            return self.on_synced_event(conv, ev, sender, bytes);
        }
        let reads = self.st.app.tells_read();
        let now_ms = self.now_ms;
        let Some(r) = self.st.app.relationships.get_mut(conv) else {
            return false;
        };
        let (Some(canon), Ok(peer_account)) = (r.canon_id.as_deref(), h32(&r.peer_account_id))
        else {
            return false;
        };
        // The event must name this conversation and be authored by the authenticated endpoint that carried it: the
        // device whose identity key opened the session envelope, which the held head lists as active (K12).
        if hex(&ev.conversation_id) != canon
            || ev.author_account != peer_account
            || ev.author_device != sender
        {
            return false;
        }
        let eid = hex(&ev.event_id);
        if r.equivocated.contains(&eid) {
            return false;
        }
        // A deleted contact is blocked for sending only: what they write is the request (ADR-0476).
        if r.blocked && !r.removed {
            return true;
        }
        match ev.kind {
            events::K_CREATE => {
                let Some(mut parts) = blobs::read_create(ev) else {
                    return false;
                };
                // A mention names the other person or us and nobody else here; any other name voids the mentions (text kept).
                let me = self.st.device.as_ref().map(|d| hex(&d.account_id));
                if parts
                    .mentions
                    .iter()
                    .any(|m| m.account != r.peer_account_id && Some(&m.account) != me.as_ref())
                {
                    parts.mentions.clear();
                }
                let id = format!("msg-{eid}");
                if let Some(old) = r.messages.iter().position(|m| m.id == id) {
                    if r.messages[old].digest == hex(&ev.digest) {
                        return true; // logical duplicate (the EventID is the canonical dedupe key)
                    }
                    // One EventID, two payloads: reject every version.
                    r.messages.remove(old);
                    r.equivocated.insert(eid);
                    return false;
                }
                // The peer's clock is shown as given but never orders authority; arrival order is the timeline.
                let now_s = self.now_ms / 1000;
                let (ext, status_until) = live::bound_extensions(parts.ext.take(), now_s);
                let mut expires_at_s = ev.delete_at_s(now_s).unwrap_or(0);
                match status_until {
                    // A status is no message of the chat: it sets no timer (ADR-0405).
                    Some(until) => {
                        expires_at_s = match expires_at_s {
                            0 => until,
                            at => at.min(until),
                        }
                    }
                    None => adopt_timer(&mut r.disappear, ev),
                }
                // View once (ADR-0400): a copy of one already opened on our other device brings no key.
                let once = ev
                    .view_once()
                    .then(|| view_once::media_of(&parts.attachments))
                    .flatten();
                let attachments = if once.is_some() && self.st.app.opened_once.contains(&id) {
                    vec![]
                } else {
                    parts.attachments
                };
                r.messages.push(Msg {
                    id,
                    outgoing: false,
                    operation_id: None,
                    text: parts.text,
                    sent_at: ev.clock.physical_ms,
                    delivery: DeliveryState::Delivered,
                    envelope: None,
                    digest: hex(&ev.digest),
                    clock_ms: ev.clock.physical_ms,
                    clock_logical: ev.clock.logical,
                    deleted: false,
                    queued_event: None,
                    fan: vec![],
                    attachments,
                    ext,
                    lane: false,
                    social: Social {
                        view_once: once,
                        retention: Some(match status_until {
                            Some(_) => HistoryRetention::Disappearing,
                            None => ev.history_retention(),
                        }),
                        expires_at_s,
                        timer_s: match status_until {
                            Some(_) => 0,
                            None => implied_timer(ev),
                        },
                        reply_to: parts.reply_to,
                        mentions: parts.mentions,
                        lists: parts.lists,
                        inline_assets: parts.inline_assets,
                        ..Social::default()
                    },
                });
                // Content received after its expiry is deleted on arrival (EVENT_MODEL "Expiry"); the tombstone stays.
                if expires_at_s != 0
                    && expires_at_s <= self.now_ms / 1000
                    && let Some(m) = r.messages.last_mut()
                {
                    tombstone_expired(m);
                }
                // A status is never acknowledged: its sender is not told who has or has read it (ADR-0405).
                if status_until.is_none() {
                    self.st.app.owe_receipt(conv, &sender, &eid);
                }
                self.st
                    .app
                    .resolve_direct_mutations(conv, ev.event_id, self.now_ms);
                true
            }
            events::K_EDIT | events::K_DELETE | events::K_REACTION => {
                self.st
                    .app
                    .direct_mutation(conv, false, ev, bytes, self.now_ms)
            }
            events::K_RECEIPT => {
                // `delivered` and `read` both settle an outgoing message at Delivered. That it was read is kept only while
                // this person sends read receipts too (ADR-0388).
                let read = reads && ev.body.get(0).and_then(|x| x.u()).ok() == Some(receipts::READ);
                if let Ok(ids) = ev.body.get(1).and_then(|x| x.a()) {
                    for id in ids {
                        if let Ok(b) = id.b() {
                            let id = format!("msg-{}", hex(b));
                            // It may come while a copy for another device, or the Beacon's answer, is still due.
                            if let Some(m) = r.messages.iter_mut().find(|m| {
                                m.id == id
                                    && m.outgoing
                                    && matches!(
                                        m.delivery,
                                        DeliveryState::Sent
                                            | DeliveryState::PendingNetwork
                                            | DeliveryState::PendingReconciliation
                                            | DeliveryState::Delivered
                                    )
                            }) {
                                // Only the first receipt of each kind sets its time. One already settled without a
                                // time keeps none: a later receipt says nothing about when the first one came.
                                if m.delivery != DeliveryState::Delivered {
                                    m.social.delivered_at_ms = now_ms;
                                }
                                if read && !m.social.read {
                                    m.social.read_at_ms = now_ms;
                                }
                                m.delivery = DeliveryState::Delivered;
                                m.social.read |= read;
                            }
                        }
                    }
                }
                true
            }
            _ => false, // later-wave kinds: refused, not silently dropped
        }
    }
}

fn remember_envelope(rel: &mut Relationship, env_id: String) {
    rel.seen_envelopes.push(env_id);
    if rel.seen_envelopes.len() > 256 {
        rel.seen_envelopes.remove(0);
    }
}

/// The `OM-RELAYSET-HASH-v1` (hex) of a signed RelaySet's body, read without verifying the signature.
fn relayset_hash(signed: &[u8]) -> Option<String> {
    let v = cbor::decode(signed).ok()?;
    let rec = Record::from_body(v.get(1).ok()?.b().ok()?).ok()?;
    Some(hex(&rec.hash()))
}

fn bytes_list(v: Result<&V, crypto::Error>) -> Option<Vec<Vec<u8>>> {
    v.ok()?
        .a()
        .ok()?
        .iter()
        .map(|x| x.b().ok().map(<[u8]>::to_vec))
        .collect()
}

pub fn request_key_digest(pk: &[u8]) -> [u8; 32] {
    ds_hash(
        LBL_REQUEST_KEY,
        &cbor::encode(&V::M(vec![(0, V::U(PROFILE_V1)), (1, V::B(pk.to_vec()))])),
    )
}

pub fn pub_key(km: &KeyMaterial) -> PubKey {
    PubKey {
        key_id: hex(&km.key_id),
        public_key: hex(&km.public_key),
        route_binding: hex(&km.route_binding),
        expires_at: km.expires_at,
    }
}

pub fn key_material(p: &PubKey) -> Result<KeyMaterial, CoreError> {
    Ok(KeyMaterial {
        key_id: h16(&p.key_id)?,
        public_key: hb(&p.public_key)?,
        route_binding: h32(&p.route_binding)?,
        expires_at: p.expires_at,
    })
}

/// The disappearing timers a person can pick (ADR-0318): 5 minutes, 1 hour, 8 hours, 1 day, 1 week and 4 weeks.
pub(crate) const DISAPPEAR_TIMERS_S: [u64; 6] = [300, 3_600, 28_800, 86_400, 604_800, 2_419_200];

/// The timer a received `message.create` implies: its `expiry` less its send time, snapped to the nearest offered timer
/// (a peer may round differently); 0 when it carries no `expiry`. `expires_after` alone is a local bound and sets none.
pub(crate) fn implied_timer(ev: &events::Event) -> u64 {
    let Some(expiry) = ev.expiry_s else {
        return 0;
    };
    snap_timer(expiry.saturating_sub(ev.clock.physical_ms / 1000))
}

/// The offered timer nearest a span of seconds, by ratio (ADR-0318 rule 3).
pub(crate) fn snap_timer(span: u64) -> u64 {
    let span = span.max(1);
    DISAPPEAR_TIMERS_S
        .iter()
        .copied()
        .min_by_key(|t| (span.max(*t) as u128 * 1000) / span.min(*t) as u128)
        .unwrap_or(0)
}

/// Follow the newest message either side writes (ADR-0318): a `message.create` whose EventClock time is newer than the
/// chat's last change sets the timer it implies, so the two people converge on the latest choice. Older or concurrent
/// messages change nothing; this is display and send policy only, never authority over what anyone else keeps.
pub(crate) fn adopt_timer(d: &mut crate::state::DisappearRec, ev: &events::Event) {
    if ev.kind == events::K_CREATE && ev.clock.physical_ms > d.clock_ms {
        *d = crate::state::DisappearRec {
            secs: implied_timer(ev),
            clock_ms: ev.clock.physical_ms,
        };
    }
}

/// Erase an expired message's content and keep its tombstone (ADR-0318). Attachment references hold the content keys,
/// so dropping them forgets the keys (section 6); the canonical bytes go too.
pub(crate) fn tombstone_expired(m: &mut Msg) {
    m.deleted = true;
    m.text.clear();
    m.attachments.clear();
    m.ext = None;
    m.queued_event = None;
    let expires_at_s = m.social.expires_at_s;
    let timer_s = m.social.timer_s;
    let retention = m.social.retention;
    m.social = Social {
        retention,
        expires_at_s,
        timer_s,
        ..Social::default()
    };
}
