// SPDX-License-Identifier: MPL-2.0
//! The Core state machine: profile namespacing, staged transactions, intents, queries.
//!
//! Sans-IO. Every mutating call stages a transaction and returns a [`Commit`] for the host to make durable;
//! the staged state replaces the visible state only on `finish_commit(id, true)` ("commit before release").
//! One commit may be outstanding at a time; the host serialises calls (the TypeScript driver uses a queue).

use crate::api::*;
use crate::backup::{self, BackupPlan};
use crate::crypto::rng::{CryptoRng, RngCore};
use crate::flows::Tx;
pub use crate::flows::pool::{
    PoolFileView, PoolOp, PoolPieceView, PoolReply, PoolStoreView, PoolView,
};
use crate::groups::GroupError;
use crate::groups::carriage::Sealed;
use crate::groups::carry::CarryEnv;
use crate::groups::flow::{
    GroupCtx, GroupIntent, GroupQuery, GroupReply, GroupView, GroupWire, Sender,
};
use crate::groups::mls::GroupCrypto;
use crate::host::*;
#[cfg(feature = "local-delivery")]
use crate::lan_async_key::{FetchGrant, RelationshipState, Reply, Requester, Responder};
use crate::route::{DepositRevocation, MAX_OFFERS, QueueRetirement, RoomRouteOffer, RouteOffer};
use crate::state::*;
use std::collections::BTreeMap;
use zeroize::Zeroize;

/// ADR-0317, ADR-0336: the first piece's BlobID, and every piece's BlobID and ciphertext to upload in order (none when
/// the body is already stored).
pub type LargePrepared = ([u8; 32], Vec<([u8; 32], Vec<u8>)>);

/// One relationship-lane event handed to the group flow: the relationship and the flow's answer.
pub type LanePumped = (String, Result<GroupReply, GroupError>);

/// One per-Room mailbox the host polls for the device lane, and the Home (`relay_uri`) that holds it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GroupMailbox {
    pub mailbox: Vec<u8>,
    pub relay_uri: String,
}

/// One mailbox of [`Core::group_guest_places`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GroupGuestPlace {
    pub relay_uri: String,
    pub capability: Vec<u8>,
    pub keep: bool,
}

/// What the host needs from Core to carry the device lane (see [`Core::group_carriage_status`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GroupCarriageStatus {
    pub mailboxes: Vec<GroupMailbox>,
    /// Rooms (ConversationID hex, or `invite:<id>`) that owe a route update after a removal.
    pub route_owed: Vec<String>,
    pub outbox: usize,
    pub pending: usize,
    /// Invite, Accept and Decline the 1:1 lane has not taken yet.
    pub lane_out: usize,
    /// Lane items dropped for good (refused for a reason that cannot change, or too old): the person is told.
    pub lane_lost: u32,
}

/// Held group invitations and what could not be kept (see [`Core::group_held_invitations`]).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HeldInvitations {
    pub invitations: Vec<crate::groups::carriage::HeldInvitation>,
    pub overflow: crate::groups::carriage::LaneOverflow,
}

/// A removal means every remaining device owes the Room a fresh route (ADR-0189 1.3).
fn note_removals(app: &mut AppState, r: &GroupReply, now_s: u64) {
    for e in &r.events {
        if let crate::groups::flow::GroupEvent::MemberRemoved {
            conversation_id, ..
        }
        | crate::groups::flow::GroupEvent::ScopeMemberRemoved {
            conversation_id, ..
        }
        | crate::groups::flow::GroupEvent::DeviceRemoved { conversation_id } = e
        {
            app.carry_note_removal(conversation_id);
        }
        if let crate::groups::flow::GroupEvent::NoLongerMember { conversation_id } = e {
            app.group_carriage
                .retire_room(&crate::crypto::hex(conversation_id), now_s);
        }
    }
}

struct Slot {
    room_offers: Vec<RoomRouteOffer>,
    pack_upload: zeroize::Zeroizing<Vec<u8>>,
    pack_review: Option<(u64, crate::expressive::ReviewedPack)>,
    /// The one outstanding typing acknowledgement ticket: (ticket, from, wanted, expires_at_ms). Never persisted.
    typing_ack: Option<(
        u64,
        crate::typing::TypingPrefs,
        crate::typing::TypingPrefs,
        u64,
    )>,
    state: ProfileState,
    /// Exactly what the host has durably stored for this profile.
    committed: BTreeMap<String, Vec<u8>>,
    /// Volatile capabilities for this profile's current device.
    #[cfg(feature = "local-delivery")]
    lan_async_key: Option<Responder>,
    /// Volatile `fetch_async_key` requests this device sent and still awaits (ADR-0312).
    #[cfg(feature = "local-delivery")]
    lan_async_key_requests: Requester,
}

#[cfg(feature = "local-delivery")]
fn lan_async_key_contact(rel: &Relationship) -> Option<crate::lan::ContactRef> {
    let canonical: [u8; 32] = crate::crypto::unhex(rel.canon_id.as_deref()?)
        .ok()?
        .try_into()
        .ok()?;
    let peer: [u8; 16] = crate::crypto::unhex(&rel.peer_device_id)
        .ok()?
        .try_into()
        .ok()?;
    // A relink can keep the local conversation id while replacing its canonical relationship.
    let digest = crate::crypto::sha256(&[rel.id.as_bytes(), &canonical, &peer]);
    digest[..16].try_into().ok()
}

/// The responder for this slot's device, rebuilt from the encrypted profile record on first use (ADR-0334). Entries
/// for relationships that are no longer active are dropped as it loads.
#[cfg(feature = "local-delivery")]
fn lan_responder(slot: &mut Slot, device_id: [u8; 16], now: u64) -> &mut Responder {
    if slot.lan_async_key.is_none() {
        let mut responder = Responder::restore(device_id, slot.state.app.lan_issued.as_ref(), now);
        let active: std::collections::BTreeSet<_> = slot
            .state
            .app
            .relationships
            .values()
            .filter(|rel| lan_async_key_active(rel))
            .filter_map(lan_async_key_contact)
            .collect();
        responder.retain_relationships(|contact| active.contains(contact));
        slot.lan_async_key = Some(responder);
    }
    slot.lan_async_key.as_mut().expect("just set")
}

/// Writes the responder's table back into the profile state, so the next commit keeps it (ADR-0334).
#[cfg(feature = "local-delivery")]
fn lan_responder_keep(slot: &mut Slot, now: u64) {
    if let Some(responder) = &slot.lan_async_key {
        let table = responder.export(now);
        slot.state.app.lan_issued = (!table.entries.is_empty()).then_some(table);
    }
}

#[cfg(feature = "local-delivery")]
fn lan_async_key_active(rel: &Relationship) -> bool {
    rel.state == RelState::Active
        && !rel.blocked
        && !rel.peer_account_id.is_empty()
        && !rel.peer_acs_body.is_empty()
}

/// The requester's established delivery key and its route, where the sealed reply is addressed (ADR-0312 rule 1): the
/// same `SealedDeliveryEnvelope` the requester would receive at that route, carried over the LAN channel instead.
#[cfg(feature = "local-delivery")]
struct ReplyTarget {
    public_key: Vec<u8>,
    key_id: [u8; 16],
    route: crate::route::RelayEntry,
    key_expires_at: u64,
}

#[cfg(feature = "local-delivery")]
fn lan_reply_target(rel: &Relationship, now: u64) -> Option<ReplyTarget> {
    rel.peer_relays
        .ordered()
        .into_iter()
        .filter(|route| route.expires_at == 0 || route.expires_at > now)
        .find_map(|route| {
            let binding = crate::crypto::hex(&route.binding());
            let key = rel
                .peer_delivery
                .iter()
                .chain(rel.peer_keys.iter())
                .find(|pd| {
                    !pd.bootstrap
                        && pd.public.route_binding == binding
                        && pd.public.expires_at > now
                })?;
            Some(ReplyTarget {
                public_key: crate::crypto::unhex(&key.public.public_key).ok()?,
                key_id: crate::crypto::unhex(&key.public.key_id)
                    .ok()?
                    .try_into()
                    .ok()?,
                route: route.clone(),
                key_expires_at: key.public.expires_at,
            })
        })
}

struct Staged {
    id: u64,
    profile: ProfileId,
    next: ProfileState,
    records: BTreeMap<String, Vec<u8>>,
    changed: Vec<OperationId>,
}

enum CallHostEvent<'a> {
    Tick,
    Media(&'a str, crate::calls::MediaState),
    Route(&'a str, crate::calls::CallRoute),
}

/// Whether typing frames may go out and be shown for one conversation now (ADR-0288).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct TypingAllowed {
    pub send: bool,
    pub show: bool,
}

/// What the "find each other on the same Wi-Fi" row shows for one conversation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct NearbyState {
    /// The person turned it on and it is allowed now.
    pub enabled: bool,
    /// It could be turned on: the privacy level allows it and the relationship is active with a seed.
    pub available: bool,
}

pub struct Core<R: RngCore + CryptoRng> {
    rng: R,
    clock: Box<dyn Clock>,
    home: HomeSummary,
    profiles: BTreeMap<ProfileId, Slot>,
    boot: String,
    next_generation: u64,
    next_commit: u64,
    next_pack_review: u64,
    next_typing_ack: u64,
    staged: Option<Staged>,
    /// Routes the host's provider adapter allocated for mailboxes Core has not created yet. Memory only: an offer is
    /// worthless without the install secret the adapter holds, so nothing is lost by dropping them at restart.
    offers: Vec<RouteOffer>,
    /// What the BlobStore advertised; memory only (the host supplies it again at start).
    blob_limits: Option<BlobLimits>,
    calls_enabled: bool,
    /// Group calls (ADR-0293) stay off until the whole feature is built; nothing in a release turns them on.
    group_calls_enabled: bool,
    /// Larger Rooms (ADR-0324): profile 4 for new Rooms and a 512-leaf product cap. Off in every release.
    large_rooms_enabled: bool,
    /// Group calls each profile observes. Memory only: they hold join keys and chains, and a restart leaves the call.
    room_calls: BTreeMap<ProfileId, crate::calls::group_call::RoomCalls>,
    expressive_enabled: bool,
    recovery_place: Option<crate::recovery_record::RecoveryPlace>,
    /// Direct offers being served, by (profile, BlobID hex). Memory only: they hold the sealed object, which is rebuilt
    /// from the person's file after a restart (`arm_direct_offer`); what must survive is `AppState.direct_offers`.
    direct_senders: BTreeMap<(ProfileId, String), crate::direct::DirectSender>,
    /// Direct fetches in progress, by (profile, message, attachment index). Memory only (resume state is
    /// transport-local, ADR-0158 section 8): after a restart the fetch starts again.
    direct_fetches: BTreeMap<(ProfileId, String, usize), crate::direct::DirectFetch>,
    /// The MLS engine of each open profile's device (ordinary groups, ADR-0177). Memory only and a cache of
    /// `AppState.group_crypto`: it is dropped whenever a transition fails or the host does not make it durable, and
    /// rebuilt from the committed snapshot on next use.
    group_engines: BTreeMap<ProfileId, Box<dyn GroupCrypto>>,
    /// Replay and nonce-reuse memory of the LAN signalling envelopes, per profile. Memory only: it only has to outlive
    /// the accepted epoch window, and a restart that drops it also drops every in-flight rendezvous.
    lan_signal_guards: BTreeMap<ProfileId, crate::crypto::lan_signal::SignalGuard>,
    lan_rendezvous: BTreeMap<ProfileId, crate::lan::LanRendezvous>,
    /// Service and bridge control heads each Room has observed (ADR-0269). Memory only for now: the host observes the
    /// signed states again after a restart, so a restart forgets rollback memory until it does.
    room_controls: BTreeMap<RoomControlKey, RoomControl>,
    /// When each group link's mailbox was last read, by mailbox. Memory only: reading once more after a restart is cheap.
    link_polls: std::cell::RefCell<LinkPolls>,
}

/// A link's requests are collected at most this often (ADR-0373).
const LINK_POLL_MS: u64 = 60 * 1000;

#[derive(Default)]
struct LinkPolls(BTreeMap<String, u64>);

impl LinkPolls {
    /// Whether to read `mailbox` now; if so, this counts as reading it.
    fn due(&mut self, mailbox: &str, now_ms: u64, every_ms: u64) -> bool {
        self.0
            .retain(|_, at| *at <= now_ms && now_ms - *at < every_ms);
        let due = !self.0.contains_key(mailbox);
        if due {
            self.0.insert(mailbox.to_string(), now_ms);
        }
        due
    }
}

/// (profile, Room, object kind, service or bridge id).
type RoomControlKey = (ProfileId, String, crate::room_control::ObjectKind, [u8; 32]);

struct RoomControl {
    chain: crate::service_control::ServiceChain,
    /// The approvers a host reported at install: a recorded governance fact, never proof of a verified quorum.
    reported_approvers: Vec<crate::service_control::Principal>,
    observed_ms: u64,
}

/// Why a signed control state was not taken (ADR-0269 item 2).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ObserveError {
    Open(crate::room_control::OpenError),
    Control(crate::service_control::ControlError),
}

/// One service or bridge as a Room last observed it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RoomControlEntry {
    pub kind: crate::room_control::ObjectKind,
    pub id: [u8; 32],
    /// `None` while the chain is forked.
    pub head_version: Option<u64>,
    pub head_hash: Option<[u8; 32]>,
    pub frozen: bool,
    /// (endpoint id, state, usable): usable only while active in every tip and revoked in none.
    pub endpoints: Vec<(Vec<u8>, u64, bool)>,
    /// Time since the last accepted head, from the monotonic clock.
    pub observed_age_ms: u64,
    pub reported_approvers: Vec<crate::service_control::Principal>,
}

/// A new engine for this device, or the one stored in `app` (the loader is chosen by the build: the real OpenMLS engine
/// with `groups-openmls`, the test-only fake in test builds, otherwise groups are unavailable).
pub(crate) fn group_engine_open(
    device_id: &[u8],
    stored: Option<&crate::groups::store::GroupCryptoRec>,
) -> Result<Box<dyn GroupCrypto>, GroupError> {
    #[cfg(feature = "groups-openmls")]
    {
        use crate::groups::openmls::{OpenMlsGroupCrypto, OpenMlsLoader};
        match stored {
            Some(r) => Ok(Box::new(r.open::<OpenMlsLoader>()?)),
            None => Ok(Box::new(
                OpenMlsGroupCrypto::new(device_id).map_err(|e| GroupError(e.0))?,
            )),
        }
    }
    #[cfg(all(not(feature = "groups-openmls"), any(test, feature = "test-loopback")))]
    {
        use crate::groups::fake::{FakeGroupCrypto, FakeLoader};
        match stored {
            Some(r) => Ok(Box::new(r.open::<FakeLoader>()?)),
            None => Ok(Box::new(FakeGroupCrypto::new(device_id))),
        }
    }
    #[cfg(not(any(feature = "groups-openmls", test, feature = "test-loopback")))]
    {
        let _ = (device_id, stored);
        Err(GroupError("groups_unavailable"))
    }
}

impl<R: RngCore + CryptoRng> Core<R> {
    pub fn new(mut rng: R, clock: impl Clock + 'static, home: HomeSummary) -> Self {
        // A per-boot nonce makes every generation unique across process restarts, so a context captured by a
        // previous process can never match a profile opened by this one.
        let mut b = [0u8; 6];
        rng.fill_bytes(&mut b);
        Core {
            rng,
            clock: Box::new(clock),
            home,
            profiles: BTreeMap::new(),
            boot: crate::crypto::hex(&b),
            next_generation: 1,
            next_commit: 1,
            next_pack_review: 1,
            next_typing_ack: 1,
            staged: None,
            offers: vec![],
            blob_limits: None,
            calls_enabled: false,
            group_calls_enabled: false,
            large_rooms_enabled: false,
            room_calls: BTreeMap::new(),
            expressive_enabled: false,
            recovery_place: None,
            direct_senders: BTreeMap::new(),
            direct_fetches: BTreeMap::new(),
            group_engines: BTreeMap::new(),
            lan_signal_guards: BTreeMap::new(),
            lan_rendezvous: BTreeMap::new(),
            room_controls: BTreeMap::new(),
            link_polls: Default::default(),
        }
    }

    /// The host hands over routes for future mailboxes (see [`crate::route`]). Invalid, duplicate and surplus offers
    /// are dropped. Returns how many offers Core holds afterwards; the host tops up whenever this runs low.
    pub fn supply_routes(&mut self, offers: Vec<RouteOffer>) -> usize {
        for o in offers {
            if self.offers.len() >= MAX_OFFERS {
                break;
            }
            if o.is_valid() && !self.offers.iter().any(|x| x.mailbox == o.mailbox) {
                self.offers.push(o);
            }
        }
        self.offers.len()
    }

    /// Add single-use, Home-minted Room offers to this open profile's pool.
    pub fn supply_room_routes(
        &mut self,
        ctx: &ProfileExecutionContext,
        offers: Vec<RoomRouteOffer>,
    ) -> Result<usize, CoreError> {
        self.slot(ctx)?;
        let now = self.clock.now_ms() / 1000;
        let slot = self
            .profiles
            .get_mut(&ctx.profile_id)
            .ok_or(CoreError::ProfileAccess("unknown profile"))?;
        // An offer that can no longer give a route half its life is dropped like an expired one, so the host mints a
        // fresh one (its grant ends at the Home on its own); a renewal never takes it (ADR-0346).
        let usable = now.saturating_add(crate::groups::carriage::ROUTE_TTL_S / 2);
        slot.room_offers.retain(|o| o.expires_at > usable);
        for offer in offers {
            if slot.room_offers.len() >= MAX_OFFERS {
                break;
            }
            if offer.route.is_valid()
                && offer.id.len() == 16
                && offer.expires_at > usable
                && !slot.state.app.group_carriage.owns_grant(&offer.grant())
                && !slot
                    .room_offers
                    .iter()
                    .any(|o| o.route.mailbox == offer.route.mailbox)
            {
                slot.room_offers.push(offer);
            }
        }
        Ok(slot.room_offers.len())
    }

    /// True once the encrypted profile owns the mint or its retirement.
    pub fn room_grant_claimed(
        &self,
        ctx: &ProfileExecutionContext,
        grant: &DepositRevocation,
    ) -> Result<bool, CoreError> {
        Ok(self.slot(ctx)?.state.app.group_carriage.owns_grant(grant))
    }

    /// Retire an unpublished grant at its original Home, even if that Home is currently unavailable.
    pub fn retire_room_grant(
        &mut self,
        ctx: &ProfileExecutionContext,
        grant: DepositRevocation,
        expires_at: u64,
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| {
            tx.st
                .app
                .group_carriage
                .retire_unclaimed(grant.clone(), expires_at);
            tx.room_offers.retain(|offer| offer.grant() != grant);
            Ok(())
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// The person stopped using the Home `relay_uri`: every relationship with another route publishes a new RelaySet
    /// version without it and keeps polling the dropped route for the overlap (immediately closed when `emergency`).
    /// Returns how many relationships had no other route and so stay on that Home.
    pub fn retire_home(
        &mut self,
        ctx: &ProfileExecutionContext,
        relay_uri: &str,
        emergency: bool,
    ) -> Result<(usize, Step), CoreError> {
        self.slot(ctx)?;
        let (stuck, commit) = self.txn(&ctx.profile_id, |tx| {
            Ok(tx.retire_home(relay_uri, emergency))
        })?;
        Ok((
            stuck,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// Whether this build can run ordinary groups at all (the real engine is linked, or a test build).
    pub fn groups_available() -> bool {
        cfg!(any(
            feature = "groups-openmls",
            test,
            feature = "test-loopback"
        ))
    }

    fn group_engine_take(&mut self, profile: &str) -> Result<Box<dyn GroupCrypto>, GroupError> {
        if let Some(e) = self.group_engines.remove(profile) {
            return Ok(e);
        }
        let st = &self
            .profiles
            .get(profile)
            .ok_or(GroupError("unknown_profile"))?
            .state;
        let dev = st.device.as_ref().ok_or(GroupError("no_identity"))?;
        let mut engine = group_engine_open(&dev.device_id, st.app.group_crypto.as_ref())?;
        // The MLS leaf key is dedicated to MLS and generated inside the engine; the device signs it once, so the
        // credential of every KeyPackage and group names a key an ACS-committed device credential attests.
        if engine.attestation().is_empty() {
            let mut rnd = [0u8; 32];
            self.rng.fill_bytes(&mut rnd);
            let att = crate::groups::endpoint::attest_leaf(
                &dev.signer,
                &dev.device_id,
                &engine.signature_key(),
                rnd,
            );
            engine.set_attestation(att).map_err(|e| GroupError(e.0))?;
        }
        Ok(engine)
    }

    /// Run one ordinary-groups transition (ADR-0177) as a staged transaction: the typed intent of the person, or what
    /// arrived from a relationship or a device. The inner `Err` is a typed refusal (nothing changed, nothing to
    /// commit); the `Step.commit` of a success must be durable before any `Outbound` of the reply is sent.
    pub fn group_do(
        &mut self,
        ctx: &ProfileExecutionContext,
        intent: GroupIntent,
    ) -> Result<(Result<GroupReply, GroupError>, Step), CoreError> {
        if matches!(intent, GroupIntent::CommitAccepted { .. }) {
            // G10 (ADR-0189 section 2): acceptance of an own Commit is Core's judgment, never a host report.
            return Ok((Err(GroupError("acceptance_is_core_owned")), Step::default()));
        }
        self.group_step(ctx, |app, gctx| {
            let r = app.group_do(gctx, intent)?;
            note_removals(app, &r, gctx.now_ms / 1000);
            app.carry_outbox_add(&r, gctx.now_ms / 1000)?;
            Ok(r)
        })
    }

    /// Larger Rooms (ADR-0331, ADR-0314 rules 3.2 and 3.3): send this device's due key updates, one per Room whose
    /// update is due (`AppState::group_key_updates_due`), each a Commit published and accepted like any other. Does
    /// nothing unless the host turned larger Rooms on. The host calls it when the device is online, for example after
    /// [`Core::group_settle`] at start-up and about hourly; a Room it cannot update now is left for the next call.
    pub fn group_key_updates(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<(Result<Vec<GroupReply>, GroupError>, Step), CoreError> {
        if !self.large_rooms_enabled {
            return Ok((Ok(vec![]), Step::default()));
        }
        self.group_step(ctx, |app, gctx| {
            let due = app.group_key_updates_due(&*gctx.engine, gctx.now_ms, gctx.large_rooms);
            let mut reps = vec![];
            for conversation_id in due {
                // A Room that refuses now (another Commit raced in, the parent moved) is retried on the next call.
                if let Ok(r) = app.group_do(gctx, GroupIntent::UpdateKeys { conversation_id }) {
                    app.carry_outbox_add(&r, gctx.now_ms / 1000)?;
                    reps.push(r);
                }
            }
            Ok(reps)
        })
    }

    /// G10: after the host made a step's `Step.commit` durable, accept every own Commit whose three conditions hold
    /// (ADR-0189 section 2) and release its Welcome. The host calls this after each group step and at start-up (it also
    /// finishes a Commit whose step committed just before a crash). Returns one reply per Commit finished.
    pub fn group_settle(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<(Result<Vec<GroupReply>, GroupError>, Step), CoreError> {
        let open = self.slot(ctx)?.state.app.group_journal.values().any(|e| {
            e.queued.is_some()
                && matches!(
                    e.state,
                    crate::groups::journal::JournalState::CandidatePrepared
                        | crate::groups::journal::JournalState::PublishedUnconfirmed
                )
        });
        let now_ms = self.clock.now_ms();
        // A call this device was in when the app stopped: the others hear at the next start that it left (ADR-0383).
        // Another group step may have read the kept calls first: then they are in memory and it is still unsaid.
        let cut_short = self.group_calls_enabled
            && match self.room_calls.get(&ctx.profile_id) {
                Some(calls) => calls.cut_short(),
                None => self.slot(ctx)?.state.app.group_calls_cut_short(),
            };
        if !open && !cut_short && !self.slot(ctx)?.state.app.group_converge_due(now_ms) {
            return Ok((Ok(vec![]), Step::default()));
        }
        self.group_step(ctx, |app, gctx| {
            let mut reps = app.group_settle(gctx)?;
            if cut_short {
                reps.push(app.group_calls_left(gctx)?);
            }
            for r in &reps {
                note_removals(app, r, gctx.now_ms / 1000);
            }
            Ok(reps)
        })
    }

    /// The frames this Core owns until the host deposits them, oldest first (a Commit before any frame of its new
    /// epoch). Seal each with [`Core::group_frame_send`] and report it with [`Core::group_outbox_done`].
    pub fn group_outbox(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<crate::groups::carriage::OutItem>, CoreError> {
        Ok(self.slot(ctx)?.state.app.group_carriage.outbox.clone())
    }

    /// The host deposited these outbox frames (transport progress only; never acceptance).
    pub fn group_outbox_done(
        &mut self,
        ctx: &ProfileExecutionContext,
        ids: &[u64],
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let ((), commit) = self.txn(&ctx.profile_id, |tx| {
            tx.st.app.carry_outbox_done(ids);
            Ok(())
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// What the host owes each group queue (ADR-0420): replace a capability, revoke, register, write, then read.
    pub fn group_queue_work(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<crate::groups::flow::QueueWork>, CoreError> {
        let st = &self.slot(ctx)?.state;
        Ok(match &st.device {
            Some(d) => st.app.group_queue_work(&d.device_id),
            None => vec![],
        })
    }

    /// The host replaced, revoked or registered what [`Core::group_queue_work`] listed, or lost its pair.
    pub fn group_queue_done(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &[u8],
        done: &crate::groups::flow::QueueDone,
    ) -> Result<(Result<(), GroupError>, Step), CoreError> {
        // A step, so that copies still waiting go to the queue as soon as this device may write there.
        self.group_step(ctx, |app, _| {
            app.group_queue_done(conversation_id, done);
            Ok(())
        })
    }

    /// Alerts from a group on a queue while the app is closed (ADR-0332 rule 6), for this device.
    pub fn group_queue_alerts(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &[u8],
        on: bool,
    ) -> Result<(Result<(), GroupError>, Step), CoreError> {
        self.group_step(ctx, |app, _| {
            app.group_queue_set_alerts(conversation_id, on)
        })
    }

    /// The queue did not take these items: send each to every device instead (ADR-0332 rule 5).
    pub fn group_queue_fallback(
        &mut self,
        ctx: &ProfileExecutionContext,
        ids: &[u64],
    ) -> Result<(Result<(), GroupError>, Step), CoreError> {
        self.slot(ctx)?;
        let mut refused: Option<GroupError> = None;
        let res = self.txn(&ctx.profile_id, |tx| {
            let now_s = tx.now_ms / 1000;
            let st = &mut *tx.st;
            let dev = st
                .device
                .as_ref()
                .ok_or(CoreError::Invalid("no identity"))?;
            st.app
                .group_queue_fallback(&dev.device_id, ids, now_s)
                .map_err(|e| {
                    refused = Some(e);
                    CoreError::Invalid("group_refused")
                })
        });
        match res {
            Ok(((), commit)) => Ok((
                Ok(()),
                Step {
                    commit,
                    handle: None,
                },
            )),
            Err(e) => match refused {
                Some(r) => Ok((Err(r), Step::default())),
                None => Err(e),
            },
        }
    }

    /// Apply item `seq` read from a group's queue, then read after it. This device's own items change nothing, and one
    /// that cannot be applied is passed over like a dropped frame. One commit, like any step.
    pub fn group_queue_receive(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &[u8],
        seq: u64,
        item: &[u8],
    ) -> Result<(Result<GroupReply, GroupError>, Step), CoreError> {
        let wrapper = (self.slot(ctx)?.state.app).group_queue_wrapper(conversation_id, item);
        let mut refused = None;
        if let Some(wrapper) = wrapper {
            let (reply, step) = self.group_step(ctx, |app, gctx| {
                let now_s = gctx.now_ms / 1000;
                let r = app.carry_frame_in(gctx, now_s, &wrapper)?;
                note_removals(app, &r, now_s);
                app.carry_outbox_add(&r, now_s)?;
                app.group_queue_advance(conversation_id, seq);
                Ok(r)
            })?;
            match reply {
                Ok(r) => return Ok((Ok(r), step)),
                // Nothing was staged, so passing over it is this call's one commit.
                Err(e) => refused = Some(e),
            }
        }
        let ((), commit) = self.txn(&ctx.profile_id, |tx| {
            tx.st.app.group_queue_advance(conversation_id, seq);
            Ok(())
        })?;
        let step = Step {
            commit,
            handle: None,
        };
        Ok((refused.map_or_else(|| Ok(GroupReply::default()), Err), step))
    }

    /// Retry a frame after a poll may have supplied its missing account head, Welcome or parent Commit.
    pub fn group_pending_retry(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<(Result<Vec<GroupReply>, GroupError>, Step), CoreError> {
        if self.slot(ctx)?.state.app.group_carriage.pending.is_empty() {
            return Ok((Ok(vec![]), Step::default()));
        }
        self.group_step(ctx, |app, gctx| {
            let now_s = gctx.now_ms / 1000;
            let reps = app.carry_pending_retry(gctx, now_s)?;
            for r in &reps {
                note_removals(app, r, gctx.now_ms / 1000);
            }
            Ok(reps)
        })
    }

    /// Ask, through the existing K7 head request, each relationship whose head a held frame is waiting for (rate
    /// limited per relationship). Frames that wait for an account with no relationship cannot be helped (question Q5).
    pub fn group_pending_refresh(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let ((), commit) = self.txn(&ctx.profile_id, |tx| {
            for rel in tx.st.app.carry_pending_wants() {
                tx.ask_room_head_proof(&rel); // the whole proof if there is none yet (ADR-0372)
                tx.ask_head(&rel);
            }
            Ok(())
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// After a removal: mint this device's fresh route for the Room and queue the `route_update` frames for the rest of the
    /// roster in Core's outbox (ADR-0189 1.3, ADR-0120 K1), in the same transaction as clearing the owed mark. Returns how
    /// many frames were queued; the host drains them with [`Core::group_outbox`] like any other item, and later revokes
    /// what [`Core::group_routes_expire`] returns. A refusal (`no_route_offer`, `outbox_full`) changes nothing: the Room
    /// stays owed and the call can be repeated.
    pub fn group_route_update(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &[u8],
    ) -> Result<(Result<usize, GroupError>, Step), CoreError> {
        self.slot(ctx)?;
        let mut refused: Option<GroupError> = None;
        let room = crate::crypto::hex(conversation_id);
        let res = self.txn(&ctx.profile_id, |tx| {
            let now_s = tx.now_ms / 1000;
            let st = &mut *tx.st;
            let dev = st
                .device
                .as_ref()
                .ok_or(CoreError::Invalid("no identity"))?;
            let mut env = CarryEnv {
                signer: &dev.signer,
                device_id: dev.device_id,
                account_id: dev.account_id,
                rng: &mut *tx.rng,
                offers: &mut *tx.room_offers,
                now_s,
            };
            match st.app.carry_route_update_queue(&mut env, &room) {
                Ok(n) => Ok(n),
                Err(e) => {
                    refused = Some(e);
                    Err(CoreError::Invalid("group_refused"))
                }
            }
        });
        match res {
            Ok((v, commit)) => Ok((
                Ok(v),
                Step {
                    commit,
                    handle: None,
                },
            )),
            Err(e) => match refused {
                Some(r) => Ok((Err(r), Step::default())),
                None => Err(e),
            },
        }
    }

    /// See [`Core::group_do`]; `from` is what the transport authenticated (a relationship or a member device).
    pub fn group_receive(
        &mut self,
        ctx: &ProfileExecutionContext,
        from: Sender,
        wire: GroupWire,
    ) -> Result<(Result<GroupReply, GroupError>, Step), CoreError> {
        self.group_step(ctx, |app, gctx| {
            let r = app.group_receive(gctx, from, wire)?;
            note_removals(app, &r, gctx.now_ms / 1000);
            app.carry_outbox_add(&r, gctx.now_ms / 1000)?;
            Ok(r)
        })
    }

    /// The group calls the profile kept over a restart (ADR-0383).
    fn group_calls_reopened(&self, profile: &str) -> crate::calls::group_call::RoomCalls {
        self.profiles
            .get(profile)
            .and_then(|s| {
                let device = s.state.device.as_ref()?.device_id;
                Some((s.state.app).group_calls_reopen(device, self.clock.now_ms()))
            })
            .unwrap_or_default()
    }

    fn group_step<T>(
        &mut self,
        ctx: &ProfileExecutionContext,
        f: impl FnOnce(&mut AppState, &mut GroupCtx<'_>) -> Result<T, GroupError>,
    ) -> Result<(Result<T, GroupError>, Step), CoreError> {
        self.slot(ctx)?;
        let profile = ctx.profile_id.clone();
        let mut engine = match self.group_engine_take(&profile) {
            Ok(e) => e,
            Err(e) => return Ok((Err(e), Step::default())),
        };
        let mut refused: Option<GroupError> = None;
        let mut reopened = false;
        let mut calls = self.group_calls_enabled.then(|| {
            self.room_calls.remove(&profile).unwrap_or_else(|| {
                reopened = true;
                self.group_calls_reopened(&profile)
            })
        });
        let large_rooms = self.large_rooms_enabled;
        let res = self.txn(&profile, |tx| {
            let now_ms = tx.now_ms;
            let st = &mut *tx.st;
            let dev = st
                .device
                .as_ref()
                .ok_or(CoreError::Invalid("no identity"))?;
            let home = (tx.offers.iter())
                .find(|o| o.is_valid())
                .map(|o| o.relay_uri.clone());
            let mut gctx = GroupCtx {
                engine: &mut *engine,
                rng: &mut *tx.rng,
                now_ms,
                signer: &dev.signer,
                my_account: dev.account_id.to_vec(),
                calls: calls.as_mut(),
                large_rooms,
                home,
            };
            match f(&mut st.app, &mut gctx) {
                Ok(r) => {
                    // A step may have moved a Room's epoch: queued application frames follow it (ADR-0173 rule 3).
                    st.app.group_outbox_rekey(&mut gctx);
                    // ADR-0420: a group that names a queue sends through it.
                    st.app.group_queue_step(&mut gctx);
                    if let Some(calls) = gctx.calls {
                        st.app.group_calls_keep(calls);
                    }
                    Ok(r)
                }
                Err(e) => {
                    refused = Some(e);
                    Err(CoreError::Invalid("group_refused"))
                }
            }
        });
        // Calls reopened by a step that was refused are read again from the profile: what they had to say was not said.
        if let Some(calls) = calls.filter(|_| res.is_ok() || !reopened) {
            self.room_calls.insert(profile.clone(), calls);
        }
        match res {
            Ok((reply, commit)) => {
                self.group_engines.insert(profile, engine);
                Ok((
                    Ok(reply),
                    Step {
                        commit,
                        handle: None,
                    },
                ))
            }
            // The engine may have moved past the state that was discarded: it is rebuilt from the committed snapshot.
            Err(e) => match refused {
                Some(r) => Ok((Err(r), Step::default())),
                None => Err(e),
            },
        }
    }

    /// Group carriage (ADR-0189, Package 2a). Send an Invite, Accept or Decline the flow produced (`Outbound` with
    /// `Target::Relationship`) as a kind 15, 16 or 17 event on the relationship. Nothing is queued on a refusal.
    pub fn group_lane_send(
        &mut self,
        ctx: &ProfileExecutionContext,
        relationship_id: &str,
        wire: &GroupWire,
    ) -> Result<(Result<(), GroupError>, Step), CoreError> {
        self.slot(ctx)?;
        let mut refused: Option<GroupError> = None;
        let res = self.txn(&ctx.profile_id, |tx| {
            let now_s = tx.now_ms / 1000;
            let body = {
                let st = &mut *tx.st;
                let dev = st
                    .device
                    .as_ref()
                    .ok_or(CoreError::Invalid("no identity"))?;
                let mut env = CarryEnv {
                    signer: &dev.signer,
                    device_id: dev.device_id,
                    account_id: dev.account_id,
                    rng: &mut *tx.rng,
                    offers: &mut *tx.room_offers,
                    now_s,
                };
                st.app.carry_lane_body(&mut env, wire)
            };
            let body = match body {
                Ok(b) => b,
                Err(e) => {
                    refused = Some(e);
                    return Err(CoreError::Invalid("group_refused"));
                }
            };
            match tx.group_lane_queue(relationship_id, &body)? {
                Ok(()) => {
                    // The item the flow step kept for this lane (if any) is taken in the same transaction.
                    tx.st.app.carry_lane_out_take(relationship_id, wire);
                    Ok(())
                }
                Err(e) => {
                    refused = Some(e);
                    Err(CoreError::Invalid("group_refused"))
                }
            }
        });
        match res {
            Ok(((), commit)) => Ok((
                Ok(()),
                Step {
                    commit,
                    handle: None,
                },
            )),
            Err(e) => match refused {
                Some(r) => Ok((Err(r), Step::default())),
                None => Err(e),
            },
        }
    }

    /// ADR-0431: seal the bundles the oldest newcomer is owed; the host puts each in the BlobStore.
    pub fn group_history_prepare(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<
        (
            Result<Vec<crate::groups::flow::HistoryUpload>, GroupError>,
            Step,
        ),
        CoreError,
    > {
        if !self.slot(ctx)?.state.app.group_history_due() {
            return Ok((Ok(vec![]), Step::default()));
        }
        let device = (self.slot(ctx)?.state.device.as_ref())
            .ok_or(CoreError::Invalid("no identity"))?
            .device_id;
        self.group_step(ctx, |app, gctx| app.group_history_prepare(gctx, &device))
    }

    /// ADR-0431: the BlobStore stored one bundle.
    pub fn group_history_receipt(
        &mut self,
        ctx: &ProfileExecutionContext,
        blob_id: &[u8],
        receipt: &crate::host::BlobReceipt,
    ) -> Result<(Result<(), GroupError>, Step), CoreError> {
        self.carry_txn(ctx, |app, env| {
            app.group_history_receipt(blob_id, receipt, env.now_s)
        })
    }

    /// ADR-0431: the shared history to fetch.
    pub fn group_history_wanted(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<crate::groups::flow::HistoryFetch>, CoreError> {
        Ok(self.slot(ctx)?.state.app.group_history_wanted())
    }

    /// ADR-0431: check a fetched bundle and keep it, or drop its entry. `None`: the store no longer has it.
    pub fn group_history_import(
        &mut self,
        ctx: &ProfileExecutionContext,
        id: &str,
        blob: Option<&[u8]>,
    ) -> Result<(Result<bool, GroupError>, Step), CoreError> {
        self.carry_txn(ctx, |app, env| {
            app.group_history_import(&env.account_id, id, blob)
        })
    }

    /// Take the oldest Invite, Accept or Decline the flow kept (`GroupCarriageRec::lane_out`) into the 1:1 queue, in one
    /// transaction with removing it (report D58 closed): a crash repeats nothing and loses nothing. Returns `Ok(true)`
    /// when one was taken (call again), `Ok(false)` when none can move now. A relationship that is not usable yet or a
    /// missing route offer keeps its item (and everything behind it for that relationship); an item older than
    /// `LANE_OUT_TTL_S`, or refused for a reason that cannot change, is dropped and counted (`lane_lost`), never silently.
    pub fn group_lane_flush(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<(Result<bool, GroupError>, Step), CoreError> {
        use crate::groups::carriage as cg;
        self.slot(ctx)?;
        let items = self.slot(ctx)?.state.app.group_carriage.lane_out.clone();
        if items.is_empty() {
            return Ok((Ok(false), Step::default()));
        }
        let mut blocked: Vec<String> = vec![];
        let mut last: Option<GroupError> = None;
        for item in items {
            // The devices of one account share a lane; one that cannot be reached does not hold up the others.
            let own = self.slot(ctx)?.state.app.group_own_lane(&item);
            let lane = own.clone().unwrap_or_else(|| item.relationship.clone());
            if blocked.contains(&lane) {
                continue;
            }
            let mut refused: Option<GroupError> = None;
            let res = self.txn(&ctx.profile_id, |tx| {
                let now_s = tx.now_ms / 1000;
                let body = {
                    let st = &mut *tx.st;
                    let dev = st
                        .device
                        .as_ref()
                        .ok_or(CoreError::Invalid("no identity"))?;
                    let mut env = CarryEnv {
                        signer: &dev.signer,
                        device_id: dev.device_id,
                        account_id: dev.account_id,
                        rng: &mut *tx.rng,
                        offers: &mut *tx.room_offers,
                        now_s,
                    };
                    st.app.carry_lane_body(&mut env, &item.wire)
                };
                let body = match body {
                    Ok(b) => b,
                    Err(e) => {
                        refused = Some(e);
                        return Err(CoreError::Invalid("group_refused"));
                    }
                };
                let queued = match &own {
                    Some(dev) => tx.own_group_lane(dev, &body),
                    None => tx.group_lane_queue(&item.relationship, &body)?,
                };
                match queued {
                    Ok(()) => {
                        tx.st
                            .app
                            .group_carriage
                            .lane_out
                            .retain(|l| l.id != item.id);
                        Ok(())
                    }
                    Err(e) => {
                        refused = Some(e);
                        Err(CoreError::Invalid("group_refused"))
                    }
                }
            });
            match res {
                Ok(((), commit)) => {
                    return Ok((
                        Ok(true),
                        Step {
                            commit,
                            handle: None,
                        },
                    ));
                }
                Err(e) => {
                    let Some(why) = refused else { return Err(e) };
                    let now_s = self.clock.now_ms() / 1000;
                    let expired = now_s >= item.since_s.saturating_add(cg::LANE_OUT_TTL_S);
                    let transient = matches!(
                        why.0,
                        "no_route_offer" | "relationship_unavailable" | "no_controller_head"
                    );
                    if transient && !expired {
                        blocked.push(lane);
                        last = Some(why);
                        continue;
                    }
                    // Final: drop it, count it, and tell the host (the person hears of it through `lane_lost`).
                    let ((), commit) = self.txn(&ctx.profile_id, |tx| {
                        let c = &mut tx.st.app.group_carriage;
                        c.lane_out.retain(|l| l.id != item.id);
                        c.lane_out_lost = c.lane_out_lost.saturating_add(1);
                        Ok(())
                    })?;
                    return Ok((
                        Ok(true),
                        Step {
                            commit,
                            handle: None,
                        },
                    ));
                }
            }
        }
        match last {
            Some(e) => Ok((Err(e), Step::default())),
            None => Ok((Ok(false), Step::default())),
        }
    }

    /// Hand every verified relationship-lane event that arrived to the group flow, oldest first, as the host would
    /// call `group_receive(Sender::Relationship(..), wire)`. Returns one result per event.
    pub fn group_lane_pump(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<(Vec<LanePumped>, Step), CoreError> {
        self.slot(ctx)?;
        if self.slot(ctx)?.state.app.group_carriage.lane_in.is_empty() {
            return Ok((vec![], Step::default()));
        }
        let (out, step) = self.group_step(ctx, |app, gctx| {
            let mut all = vec![];
            for item in app.carry_lane_take() {
                let r = app
                    .group_receive(
                        gctx,
                        Sender::Relationship(item.relationship_id.clone()),
                        item.wire,
                    )
                    .and_then(|r| app.carry_outbox_add(&r, gctx.now_ms / 1000).map(|()| r));
                all.push((item.relationship_id, r));
            }
            Ok(all)
        })?;
        Ok((out.unwrap_or_default(), step))
    }

    /// Seal a flow `Outbound` that travels on the device lane (Welcome, App) to its destination devices' per-Room
    /// routes. The host deposits each `Sealed.wrapper` at `Sealed.entry`.
    pub fn group_frame_send(
        &mut self,
        ctx: &ProfileExecutionContext,
        out: &crate::groups::flow::Outbound,
    ) -> Result<(Result<Vec<Sealed>, GroupError>, Step), CoreError> {
        let sealed = if AppState::carry_frame_changes_nothing(&out.wire) {
            self.carry_read(ctx, |app, env| {
                let out = app.group_app_current(out);
                app.carry_device_frame_out(env, &out)
            })
        } else {
            self.carry_txn(ctx, |app, env| app.carry_frame_out(env, out))
        };
        self.mark_own(ctx, out, sealed)
    }

    /// Frames for another device of our own account are deposited without ringing it (ADR-0408).
    #[allow(clippy::type_complexity)]
    fn mark_own(
        &mut self,
        ctx: &ProfileExecutionContext,
        out: &crate::groups::flow::Outbound,
        sealed: Result<(Result<Vec<Sealed>, GroupError>, Step), CoreError>,
    ) -> Result<(Result<Vec<Sealed>, GroupError>, Step), CoreError> {
        let (mut frames, step) = sealed?;
        let account = self.slot(ctx)?.state.device.as_ref().map(|d| d.account_id);
        if let (crate::groups::flow::Target::Device { account: to, .. }, Some(mine), Ok(frames)) =
            (&out.to, account, &mut frames)
            && to[..] == mine[..]
        {
            for frame in frames {
                frame.own = true;
            }
        }
        Ok((frames, step))
    }

    /// A send step that changes nothing: no transaction, so the state is neither copied nor serialized. A host seals
    /// once for every device of a group, so at 500 devices this is what makes one change workable (ADR-0369 "Size").
    fn carry_read<T>(
        &mut self,
        ctx: &ProfileExecutionContext,
        f: impl FnOnce(&AppState, &mut CarryEnv<'_, R>) -> Result<T, GroupError>,
    ) -> Result<(Result<T, GroupError>, Step), CoreError> {
        self.slot(ctx)?;
        if self.staged.is_some() {
            return Err(CoreError::Busy);
        }
        let now_s = self.clock.now_ms() / 1000;
        let slot = self
            .profiles
            .get_mut(&ctx.profile_id)
            .ok_or(CoreError::ProfileAccess("unknown profile"))?;
        let dev = slot
            .state
            .device
            .as_ref()
            .ok_or(CoreError::Invalid("no identity"))?;
        let mut env = CarryEnv {
            signer: &dev.signer,
            device_id: dev.device_id,
            account_id: dev.account_id,
            rng: &mut self.rng,
            offers: &mut slot.room_offers,
            now_s,
        };
        Ok((f(&slot.state.app, &mut env), Step::default()))
    }

    /// Run one carriage step that may change `AppState` (sealing, receipts) in its own transaction. A refusal changes
    /// nothing.
    fn carry_txn<T>(
        &mut self,
        ctx: &ProfileExecutionContext,
        f: impl FnOnce(&mut AppState, &mut CarryEnv<'_, R>) -> Result<T, GroupError>,
    ) -> Result<(Result<T, GroupError>, Step), CoreError> {
        self.slot(ctx)?;
        let mut refused: Option<GroupError> = None;
        let res = self.txn(&ctx.profile_id, |tx| {
            let now_s = tx.now_ms / 1000;
            let st = &mut *tx.st;
            let dev = st
                .device
                .as_ref()
                .ok_or(CoreError::Invalid("no identity"))?;
            let mut env = CarryEnv {
                signer: &dev.signer,
                device_id: dev.device_id,
                account_id: dev.account_id,
                rng: &mut *tx.rng,
                offers: &mut *tx.room_offers,
                now_s,
            };
            match f(&mut st.app, &mut env) {
                Ok(v) => Ok(v),
                Err(e) => {
                    refused = Some(e);
                    Err(CoreError::Invalid("group_refused"))
                }
            }
        });
        match res {
            Ok((v, commit)) => Ok((
                Ok(v),
                Step {
                    commit,
                    handle: None,
                },
            )),
            Err(e) => match refused {
                Some(r) => Ok((Err(r), Step::default())),
                None => Err(e),
            },
        }
    }

    /// ADR-0318: seal a Welcome or Commit that [`Self::group_frame_send`] refused as `large_frame` once for a
    /// BlobStore. Returns the BlobID and the ciphertext to upload with the existing blob put, or no ciphertext when this
    /// body is already stored (another destination of the same Commit). Then [`Self::group_large_receipt`] and
    /// [`Self::group_large_send`].
    pub fn group_large_prepare(
        &mut self,
        ctx: &ProfileExecutionContext,
        out: &crate::groups::flow::Outbound,
    ) -> Result<(Result<LargePrepared, GroupError>, Step), CoreError> {
        // Every destination after the first only asks for the BlobID, which changes nothing.
        let (uploaded, _) =
            self.carry_read(ctx, |app, env| app.carry_large_uploaded(env.now_s, out))?;
        if let Ok(Some(blob_id)) = uploaded {
            return Ok((Ok((blob_id, vec![])), Step::default()));
        }
        self.carry_txn(ctx, |app, env| app.carry_large_prepare(env, out))
    }

    /// ADR-0318: the BlobStore receipt of a prepared large body.
    pub fn group_large_receipt(
        &mut self,
        ctx: &ProfileExecutionContext,
        blob_id: &[u8],
        receipt: &crate::host::BlobReceipt,
    ) -> Result<(Result<(), GroupError>, Step), CoreError> {
        self.carry_txn(ctx, |app, _| app.carry_large_receipt(blob_id, receipt))
    }

    /// ADR-0318: seal the pointer to an uploaded large body to `out`'s destination devices. The host deposits each
    /// `Sealed.wrapper` at `Sealed.entry`, as for [`Self::group_frame_send`].
    pub fn group_large_send(
        &mut self,
        ctx: &ProfileExecutionContext,
        out: &crate::groups::flow::Outbound,
    ) -> Result<(Result<Vec<Sealed>, GroupError>, Step), CoreError> {
        let sealed = if matches!(*out.wire, crate::groups::flow::GroupWire::Welcome { .. }) {
            self.carry_txn(ctx, |app, env| app.carry_large_send(env, out))
        } else {
            self.carry_read(ctx, |app, env| app.carry_device_large_send(env, out))
        };
        self.mark_own(ctx, out, sealed)
    }

    /// ADR-0318: read a received wrapper's large-frame pointer (where to fetch the blob) without changing anything.
    /// `None` when the wrapper is not a large frame on one of this device's routes.
    pub fn group_frame_large_ref(
        &mut self,
        ctx: &ProfileExecutionContext,
        wrapper: &[u8],
    ) -> Result<Option<crate::groups::carriage::LargeRef>, CoreError> {
        let now_s = self.clock.now_ms() / 1000;
        Ok(self.slot(ctx)?.state.app.carry_large_ref(now_s, wrapper))
    }

    /// ADR-0318: apply a received large frame with the blobs the host fetched for it, one per piece in the pointer's
    /// order (ADR-0336). Each is checked against its piece's digest and length before anything is decrypted; a mismatch
    /// or a missing piece is a drop.
    pub fn group_frame_receive_large(
        &mut self,
        ctx: &ProfileExecutionContext,
        wrapper: &[u8],
        blob: &[&[u8]],
    ) -> Result<(Result<GroupReply, GroupError>, Step), CoreError> {
        self.group_step(ctx, |app, gctx| {
            let now_s = gctx.now_ms / 1000;
            let r = app.carry_frame_in_large(gctx, now_s, wrapper, blob)?;
            note_removals(app, &r, gctx.now_ms / 1000);
            app.carry_outbox_add(&r, gctx.now_ms / 1000)?;
            Ok(r)
        })
    }

    /// ADR-0318: the held large frames, whose blob the host fetches again before [`Self::group_frame_receive_large`].
    pub fn group_pending_large(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<Vec<u8>>, CoreError> {
        Ok(self.slot(ctx)?.state.app.carry_pending_large())
    }

    /// Open a sealed wrapper that arrived at one of this device's per-Room routes and apply it (Welcome, App, Commit
    /// are wired in 2a). A drop leaves the profile exactly as it was.
    pub fn group_frame_receive(
        &mut self,
        ctx: &ProfileExecutionContext,
        wrapper: &[u8],
    ) -> Result<(Result<GroupReply, GroupError>, Step), CoreError> {
        self.group_step(ctx, |app, gctx| {
            let now_s = gctx.now_ms / 1000;
            let r = app.carry_frame_in(gctx, now_s, wrapper)?;
            note_removals(app, &r, gctx.now_ms / 1000);
            app.carry_outbox_add(&r, gctx.now_ms / 1000)?;
            Ok(r)
        })
    }

    /// Replace this device's route for the Room after a removal (ADR-0189 1.3): returns the fresh signed
    /// `GroupRouteRecord`, to send as a `route_update` to the new roster.
    pub fn group_route_replace(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &[u8],
    ) -> Result<(Result<Vec<u8>, GroupError>, Step), CoreError> {
        self.slot(ctx)?;
        let mut refused: Option<GroupError> = None;
        let room = crate::crypto::hex(conversation_id);
        let res = self.txn(&ctx.profile_id, |tx| {
            let now_s = tx.now_ms / 1000;
            let st = &mut *tx.st;
            let dev = st
                .device
                .as_ref()
                .ok_or(CoreError::Invalid("no identity"))?;
            let mut env = CarryEnv {
                signer: &dev.signer,
                device_id: dev.device_id,
                account_id: dev.account_id,
                rng: &mut *tx.rng,
                offers: &mut *tx.room_offers,
                now_s,
            };
            match st.app.carry_route_replace(&mut env, &room) {
                Ok(v) => Ok(v),
                Err(e) => {
                    refused = Some(e);
                    Err(CoreError::Invalid("group_refused"))
                }
            }
        });
        match res {
            Ok((v, commit)) => Ok((
                Ok(v),
                Step {
                    commit,
                    handle: None,
                },
            )),
            Err(e) => match refused {
                Some(r) => Ok((Err(r), Step::default())),
                None => Err(e),
            },
        }
    }

    /// Refresh queued advertisements from independent distribution debt, then drop retired per-Room routes whose
    /// overlap has ended. The returned entries are the deposit capabilities the host revokes (`DELETE /v1/relay/deposit-capabilities/{id}`).
    pub fn group_routes_expire(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<(Vec<DepositRevocation>, Step), CoreError> {
        self.slot(ctx)?;
        let (revoke, commit) = self.txn(&ctx.profile_id, |tx| {
            let now_s = tx.now_ms / 1000;
            tx.st.app.maintain_rejoin_invites(tx.now_ms);
            tx.st.app.dangling_mutations.expire(tx.now_ms);
            tx.st.app.carry_outbox_expire(now_s);
            Ok(tx.st.app.carry_routes_expire(now_s))
        })?;
        Ok((
            revoke,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// Dedicated queues whose retire is due at their Home (ADR-0229 section 3): the overlap and every grant revocation on
    /// them are over. Each is returned with its durable request id; the host sends it only to `relay_uri` and reports the
    /// outcome with [`Core::group_queue_retired`]. An unacknowledged one comes back after a backoff, with the same id.
    pub fn group_queue_retires(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<(Vec<QueueRetirement>, Step), CoreError> {
        self.slot(ctx)?;
        let (due, commit) = self.txn(&ctx.profile_id, |tx| {
            let now_s = tx.now_ms / 1000;
            Ok(tx.st.app.carry_queue_retires(now_s, &mut *tx.rng))
        })?;
        Ok((
            due,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// The Home acknowledged this retire (or answered not found or revoked): the debt is complete.
    pub fn group_queue_retired(
        &mut self,
        ctx: &ProfileExecutionContext,
        done: &QueueRetirement,
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| {
            tx.st.app.group_carriage.queue_retired(done);
            Ok(())
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// After `CloseIdentity` (ADR-0294): every queue this identity holds at a Home, for the host to retire with each
    /// queue's admin capability (ADR-0229 section 3) before it wipes the device. Empty while the identity is open.
    /// The request id is derived from the mailbox, so a retry after a restart repeats the same request.
    pub fn closed_identity_queues(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<QueueRetirement>, CoreError> {
        let st = &self.slot(ctx)?.state;
        if st.app.retirement.is_none() {
            return Ok(vec![]);
        }
        let one_to_one = st
            .app
            .relationships
            .values()
            .flat_map(|r| r.my_boxes.iter())
            .filter(|b| !b.closed && !b.route.is_legacy())
            .map(|b| (b.route.relay_uri.clone(), b.mailbox.clone()));
        let rooms = st
            .app
            .group_carriage
            .mine
            .values()
            .flatten()
            .filter_map(|r| Some((r.entries.first()?.relay_uri.clone(), r.mailbox.clone())));
        let mut out: Vec<QueueRetirement> = one_to_one
            .chain(rooms)
            .map(|(relay_uri, mailbox)| QueueRetirement {
                request_id: crate::crypto::hex(
                    &crate::crypto::sha256(&[b"om-close-identity-retire", mailbox.as_bytes()])
                        [..16],
                ),
                relay_uri,
                mailbox,
            })
            .collect();
        out.sort_by(|a, b| (&a.relay_uri, &a.mailbox).cmp(&(&b.relay_uri, &b.mailbox)));
        out.dedup();
        Ok(out)
    }

    /// What the host must watch for the device lane (Package 3): the per-Room mailboxes this device polls (every route
    /// it minted that has not been revoked, including a retired one while it drains) and the Rooms that owe a route
    /// update after a removal (ADR-0189 section 1.3). Read-only; the cursor of a mailbox is the host's transport progress.
    pub fn group_carriage_status(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<GroupCarriageStatus, CoreError> {
        let slot = self.slot(ctx)?;
        let app = &slot.state.app;
        let rec = &app.group_carriage;
        let now = self.clock.now_ms() / 1000;
        let mut mailboxes: Vec<GroupMailbox> = vec![];
        for routes in rec.mine.values() {
            for r in routes {
                if !r.receiving(now) {
                    continue;
                }
                let Some(e) = r.entries.first() else { continue };
                let Ok(mailbox) = crate::crypto::unhex(&r.mailbox) else {
                    continue;
                };
                if !mailboxes.iter().any(|m| m.mailbox == mailbox) {
                    mailboxes.push(GroupMailbox {
                        mailbox,
                        relay_uri: e.relay_uri.clone(),
                    });
                }
            }
        }
        let mut route_owed = rec.replace_owed.clone();
        if let Some(me) = slot.state.device.as_ref() {
            let device = crate::crypto::hex(&me.device_id);
            for (room, roster) in &app.group_devices {
                // No current route, or one past its renewal point (ADR-0346): the host mints a fresh one and sends it.
                if roster.contains_key(&device)
                    && !route_owed.contains(room)
                    && rec.renewal_due(room, now)
                {
                    route_owed.push(room.clone());
                }
            }
        }
        Ok(GroupCarriageStatus {
            mailboxes,
            route_owed,
            outbox: rec.outbox.len(),
            pending: rec.pending.len(),
            lane_out: rec.lane_out.len(),
            lane_lost: rec.lane_out_lost,
        })
    }

    /// The mailboxes by which this device knows the people in its groups (`keep`), and those it turned down who asked by a
    /// group link (ADR-0453). Where one is at the person's own Beacon and was made by a guest, the host keeps or ends that
    /// guest's place. Read-only.
    pub fn group_guest_places(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<GroupGuestPlace>, CoreError> {
        let slot = self.slot(ctx)?;
        let app = &slot.state.app;
        let rec = &app.group_carriage;
        let Some(me) = slot.state.device.as_ref() else {
            return Ok(vec![]);
        };
        let me = crate::crypto::hex(&me.device_id);
        let mut out: Vec<GroupGuestPlace> = vec![];
        let mut add = |room: &str, device: &str, keep: bool| {
            let Ok(device) = crate::crypto::unhex(device) else {
                return;
            };
            for e in rec.peer(room, &device).map_or(vec![], |p| p.relays()) {
                if !out.iter().any(|o| o.capability == e.capability) {
                    out.push(GroupGuestPlace {
                        relay_uri: e.relay_uri,
                        capability: e.capability,
                        keep,
                    });
                }
            }
        };
        for (room, roster) in &app.group_devices {
            if roster.contains_key(&me) {
                for device in roster.keys().filter(|d| **d != me) {
                    add(room, device, true);
                }
            }
        }
        for i in app.group_invites.values() {
            if i.dir == crate::groups::flow::InviteDir::Outgoing
                && i.state == crate::groups::flow::InviteState::Declined
                && i.via_link.is_some()
            {
                let room = format!("invite:{}", i.id);
                for r in &i.releases {
                    add(&room, &r.device, false);
                }
            }
        }
        Ok(out)
    }

    /// Drop revocation debt after the owning Home confirms the idempotent DELETE.
    pub fn group_route_revoked(
        &mut self,
        ctx: &ProfileExecutionContext,
        revoke: &DepositRevocation,
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| {
            tx.st.app.group_carriage.revoked(revoke, tx.now_ms / 1000);
            Ok(())
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// The group Invitations this device holds that no group engine has seen yet, and any it could not keep (report D70, D71).
    /// Read-only and available on the base module, which has no group engine: the person can be told, and the invitation
    /// stays where it is until the groups module is loaded and the lane is pumped. Never accepts anything.
    pub fn group_held_invitations(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<HeldInvitations, CoreError> {
        let app = &self.slot(ctx)?.state.app;
        Ok(HeldInvitations {
            invitations: app.carry_held_invitations(),
            overflow: app.group_carriage.lane_overflow,
        })
    }

    /// The person has read the overflow notice: clear the counters. Held invitations are untouched.
    pub fn group_lane_overflow_ack(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let ((), commit) = self.txn(&ctx.profile_id, |tx| {
            tx.st.app.group_carriage.lane_overflow = Default::default();
            Ok(())
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// Answer a typed groups query from the profile's state.
    pub fn group_query(
        &self,
        ctx: &ProfileExecutionContext,
        q: GroupQuery,
    ) -> Result<Result<GroupView, GroupError>, CoreError> {
        let slot = self.slot(ctx)?;
        let me = slot
            .state
            .device
            .as_ref()
            .map(|d| d.account_id.to_vec())
            .unwrap_or_default();
        if matches!(q, GroupQuery::Rejoin) {
            let device = slot.state.device.as_ref().map_or(&[][..], |d| &d.device_id);
            return Ok(Ok(GroupView::Rejoin(slot.state.app.group_rejoin_view(
                &me,
                device,
                self.clock.now_ms(),
            ))));
        }
        if let GroupQuery::LinkPreview { text } = &q {
            let now = self.clock.now_ms();
            return Ok((slot.state.app.group_link_preview(text, now)).map(GroupView::LinkPreview));
        }
        let mut view = slot.state.app.group_query_as(&me, q);
        if let Ok(GroupView::Group(detail)) = &mut view {
            detail.agents = crate::flows::agent::room_agents(
                &slot.state,
                &detail.summary.conversation_id,
                self.clock.now_ms(),
            );
        }
        Ok(view)
    }

    /// The BlobStore's advertised limits (from `ProviderCapabilities.limits` of `om.blob.spool.v1`); `None` when the store
    /// offers no blobs. Without them Core refuses attachments (typed `unsupported`) and never sends bytes inline.
    /// Where this Home keeps recovery records (its host, port and `recovery_scope_id`); `None` when it offers none, in
    /// which case an account made now shows the key alone and writes no record (ADR-0200).
    pub fn set_recovery_place(&mut self, place: Option<crate::recovery_record::RecoveryPlace>) {
        self.recovery_place = place;
    }

    pub fn set_blob_limits(&mut self, limits: Option<BlobLimits>) {
        self.blob_limits = limits;
    }

    /// Seal an attachment on this device and persist its identities (BlobID, owner capability, request id, content key)
    /// before any upload. The inner `Err` is the typed refusal ("too big to send right now", store full, no store): it is
    /// decided here, before anything is sent. The `Prepared` bytes may be used only after `Step.commit` is durable.
    pub fn prepare_attachment(
        &mut self,
        ctx: &ProfileExecutionContext,
        plaintext: &[u8],
        meta: crate::attach::Meta,
    ) -> Result<(Result<PreparedAttachment, crate::attach::AttachError>, Step), CoreError> {
        self.slot(ctx)?;
        let (out, commit) = self.txn(&ctx.profile_id, |tx| {
            Ok(tx.prepare_attachment(tx.blob_limits, plaintext, meta))
        })?;
        Ok((
            out,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// One storage pool operation (ADR-0419). Changes are durable with `Step.commit`.
    pub fn pool(
        &mut self,
        ctx: &ProfileExecutionContext,
        op: PoolOp,
    ) -> Result<(PoolReply, Step), CoreError> {
        self.slot(ctx)?;
        let (out, commit) = self.txn(&ctx.profile_id, |tx| Ok(tx.pool_op(op)))?;
        Ok((
            out,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// Seal a file of a shown message again, to forward it (ADR-0410). `ciphertext` is what `attachment_fetch` gave; Core
    /// opens it against that message's own reference, so the plaintext never leaves Core. Like [`Core::prepare_attachment`]
    /// otherwise.
    pub fn prepare_forward_attachment(
        &mut self,
        ctx: &ProfileExecutionContext,
        source_conversation_id: &str,
        message_id: &str,
        index: usize,
        ciphertext: &[u8],
    ) -> Result<(Result<PreparedAttachment, crate::attach::AttachError>, Step), CoreError> {
        self.slot(ctx)?;
        let (out, commit) = self.txn(&ctx.profile_id, |tx| {
            Ok(tx.prepare_forward(
                tx.blob_limits,
                source_conversation_id,
                message_id,
                index,
                ciphertext,
            ))
        })?;
        Ok((
            out,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// Ask the account's other devices to put back a file one of them sent, after the Beacon stopped holding it
    /// (ADR-0407). `false` when the file was not sent by another device of ours, or there is none to ask.
    pub fn ask_for_file(
        &mut self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        index: usize,
    ) -> Result<(bool, Step), CoreError> {
        self.slot(ctx)?;
        let (asked, commit) =
            self.txn(&ctx.profile_id, |tx| Ok(tx.ask_for_file(message_id, index)))?;
        Ok((
            asked,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// The BlobIDs of files another of our devices asked this one for.
    pub fn file_wants(&self, ctx: &ProfileExecutionContext) -> Result<Vec<String>, CoreError> {
        Ok(self
            .slot(ctx)?
            .state
            .app
            .blob_wants
            .iter()
            .cloned()
            .collect())
    }

    /// The host's sealed copy of an asked-for file, or `None` when it kept none. `true` when an upload was queued; the
    /// host stages the bytes before it performs that upload, as for any other.
    pub fn answer_file_want(
        &mut self,
        ctx: &ProfileExecutionContext,
        blob_id: &str,
        ciphertext: Option<&[u8]>,
    ) -> Result<(bool, Step), CoreError> {
        self.slot(ctx)?;
        let (queued, commit) = self.txn(&ctx.profile_id, |tx| {
            Ok(tx.answer_file_want(blob_id, ciphertext))
        })?;
        Ok((
            queued,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// Where the host should keep its sealed copy of a file it uploaded or fetched, if at all (ADR-0407, ADR-0416).
    pub fn kept_pool(
        &mut self,
        ctx: &ProfileExecutionContext,
        blob_id: &str,
    ) -> Result<(Option<crate::host::KeptPool>, Step), CoreError> {
        self.slot(ctx)?;
        let (pool, commit) = self.txn(&ctx.profile_id, |tx| Ok(tx.kept_pool(blob_id)))?;
        Ok((
            pool,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// Of the sealed copies the host keeps, the ones whose message is gone and that it should drop. Copies this device put
    /// on its own Beacon for such a file are queued for deletion (ADR-0416).
    pub fn sweep_kept_files(
        &mut self,
        ctx: &ProfileExecutionContext,
        kept: &[String],
    ) -> Result<(Vec<String>, Step), CoreError> {
        // Asked at every drain: nothing is written, or even copied, unless something is actually gone.
        let now_s = self.clock.now_ms() / 1000;
        if !self.slot(ctx)?.state.app.has_gone_files(kept, now_s) {
            return Ok((
                vec![],
                Step {
                    commit: None,
                    handle: None,
                },
            ));
        }
        let (gone, commit) = self.txn(&ctx.profile_id, |tx| Ok(tx.sweep_kept_files(kept)))?;
        Ok((
            gone,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// Prepare a send from a confirmed installed pack item. The pack bytes are authenticated
    /// before a fresh conversation blob is sealed. Selecting shared mode is explicit per asset.
    pub fn prepare_expressive(
        &mut self,
        ctx: &ProfileExecutionContext,
        pack: [u8; 32],
        item: &str,
        ciphertext: &[u8],
        policy: crate::expressive::BlobPolicy,
    ) -> Result<(Result<PreparedAttachment, crate::attach::AttachError>, Step), CoreError> {
        use crate::attach::{AttachError, Meta};
        use crate::expressive::{BlobPolicy, Opened};
        let slot = self.slot(ctx)?;
        if !self.expressive_enabled {
            return Ok((Err(AttachError::Unsupported), Step::default()));
        }
        let asset = slot
            .state
            .expressive_packs
            .release(pack)
            .and_then(|release| release.item(item).cloned());
        let Some(asset) = asset else {
            return Ok((Err(AttachError::NotFound), Step::default()));
        };
        let (plaintext, facts) = match asset.open(ciphertext) {
            Ok(Opened::Renderable { plaintext, facts }) => {
                (zeroize::Zeroizing::new(plaintext), facts)
            }
            Ok(Opened::Placeholder { .. }) => {
                return Ok((Err(AttachError::Invalid), Step::default()));
            }
            Err(err) => return Ok((Err(err), Step::default())),
        };
        let mut presentation = asset.presentation;
        // A fresh encryption changes the manifest's identity tuple (ADR-0252 rule 7).
        presentation.pack_ref = None;
        presentation.shared_blob = policy == BlobPolicy::SharedBlob;
        let meta = Meta {
            media_type: "image/webp".into(),
            width: Some(facts.width),
            height: Some(facts.height),
            duration_ms: facts.duration_ms.map(u64::from),
            filename: None,
            piece: false,
        };
        let (result, commit) = self.txn(&ctx.profile_id, |tx| {
            let result = tx.prepare_attachment(tx.blob_limits, &plaintext, meta);
            if let Ok(prepared) = &result {
                let record = tx
                    .st
                    .app
                    .prepared
                    .get_mut(&prepared.blob_id)
                    .ok_or(CoreError::CorruptState("prepared expressive asset"))?;
                record.expressive = Some(presentation);
            }
            Ok(result)
        })?;
        Ok((
            result,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    fn expressive_asset(
        &self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        source: crate::expressive::Source<'_>,
    ) -> Option<crate::expressive::AssetRef> {
        use crate::expressive::{AssetRef, Source};
        let app = &self.slot(ctx).ok()?.state.app;
        if let Source::Attachment(0) = source
            && let Some(room) = app.room_attachment(message_id)
        {
            let attachment = crate::flows::rec_ref(room.files().next()?)?;
            let ext = crate::crypto::cbor::decode(
                &crate::crypto::unhex(room.extension.as_deref()?).ok()?,
            )
            .ok()?;
            return crate::expressive::from_extension(&ext, 0, attachment);
        }
        let m = app
            .relationships
            .values()
            .flat_map(|r| r.messages.iter())
            .chain(app.relationship_history.values().flatten())
            .find(|m| m.id == message_id && !m.deleted && !m.lane)?;
        let stored = match source {
            Source::Attachment(index) => {
                let attachment = crate::flows::rec_ref(m.attachments.get(index)?)?;
                let ext =
                    crate::crypto::cbor::decode(&crate::crypto::unhex(m.ext.as_deref()?).ok()?)
                        .ok()?;
                return crate::expressive::from_extension(&ext, index, attachment);
            }
            Source::Inline(index) => m.social.inline_assets.get(index)?,
            Source::Reaction { key, mine } => m
                .social
                .reactions
                .iter()
                .find(|r| r.key == key && r.mine == mine && r.present)?
                .asset
                .as_ref()?,
        };
        let bytes = zeroize::Zeroizing::new(crate::crypto::unhex(stored).ok()?);
        AssetRef::parse(&bytes).ok()
    }

    pub fn expressive_presentation(
        &self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        source: crate::expressive::Source<'_>,
    ) -> Option<crate::expressive::Presentation> {
        if !self.expressive_enabled {
            return None;
        }
        self.expressive_asset(ctx, message_id, source)
            .map(|asset| asset.presentation)
    }

    /// Attribution is computed from an installed release with a matching immutable item.
    pub fn expressive_attribution(
        &self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        source: crate::expressive::Source<'_>,
    ) -> Option<crate::expressive::PackView> {
        if !self.expressive_enabled {
            return None;
        }
        let asset = self.expressive_asset(ctx, message_id, source)?;
        let pack = asset.presentation.pack_ref.as_ref()?.pack_id;
        let packs = &self.slot(ctx).ok()?.state.expressive_packs;
        packs
            .release(pack)?
            .attributes(&asset)
            .then(|| packs.view(pack))
            .flatten()
    }

    pub fn expressive_fetch(
        &self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        source: crate::expressive::Source<'_>,
    ) -> Result<NetCall, crate::attach::AttachError> {
        use crate::attach::AttachError;
        if !self.expressive_enabled {
            return Err(AttachError::Unsupported);
        }
        let asset = self
            .expressive_asset(ctx, message_id, source)
            .ok_or(AttachError::NotFound)?;
        if asset.presentation.media_profile_id != crate::expressive::WEBP {
            return Err(AttachError::Unsupported);
        }
        Self::fetch_attachment_ref(asset.attachment)
    }

    pub fn open_expressive(
        &self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        source: crate::expressive::Source<'_>,
        ciphertext: &[u8],
    ) -> Result<crate::expressive::Opened, crate::attach::AttachError> {
        use crate::attach::AttachError;
        if !self.expressive_enabled {
            return Err(AttachError::Unsupported);
        }
        self.expressive_asset(ctx, message_id, source)
            .ok_or(AttachError::NotFound)?
            .open(ciphertext)
    }

    /// The ciphertext of a prepared or outgoing attachment again, from its plaintext (sealing is deterministic under the
    /// persisted key), so a host that lost its staged bytes needs only the original file. Refuses plaintext that does not
    /// hash to the committed digest.
    pub fn restage_attachment(
        &self,
        ctx: &ProfileExecutionContext,
        blob_id: &str,
        plaintext: &[u8],
    ) -> Result<Vec<u8>, crate::attach::AttachError> {
        use crate::attach::AttachError;
        let st = &self.slot(ctx).map_err(|_| AttachError::NotFound)?.state.app;
        let rec = st
            .prepared
            .get(blob_id)
            .map(|p| &p.rec)
            .or_else(|| {
                st.relationships
                    .values()
                    .flat_map(|r| r.messages.iter())
                    .flat_map(|m| m.attachments.iter())
                    .find(|a| a.blob_id == blob_id && (a.owner_cap.is_some() || a.direct))
            })
            .or_else(|| {
                st.room_uploads
                    .values()
                    .flat_map(|u| u.files())
                    .chain(
                        st.group_attachments
                            .values()
                            .flat_map(|r| r.values().flat_map(|a| a.files())),
                    )
                    .find(|a| a.blob_id == blob_id && a.owner_cap.is_some())
            })
            .ok_or(AttachError::NotFound)?;
        let r = crate::flows::rec_ref(rec).ok_or(AttachError::NotFound)?;
        let ct = crate::attach::seal(&r.key, &r.blob_id, plaintext);
        if plaintext.len() as u64 != r.plaintext_size
            || crate::attach::ciphertext_digest(&ct) != r.ciphertext_digest
        {
            return Err(AttachError::IntegrityFailure);
        }
        Ok(ct)
    }

    fn attachment_rec(
        &self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        index: usize,
    ) -> Result<crate::attach::AttachmentRef, crate::attach::AttachError> {
        use crate::attach::AttachError;
        let st = &self.slot(ctx).map_err(|_| AttachError::NotFound)?.state.app;
        if let Some(record) = st.room_attachment(message_id) {
            return record
                .files()
                .nth(index)
                .and_then(crate::flows::rec_ref)
                .ok_or(AttachError::NotFound);
        }
        st.relationships
            .values()
            .flat_map(|r| r.messages.iter())
            .chain(st.relationship_history.values().flatten())
            .find(|m| m.id == message_id && !m.deleted)
            // The sender of a view-once file cannot open it here (ADR-0400).
            .filter(|m| !(m.outgoing && m.social.view_once.is_some()))
            .and_then(|m| m.attachments.get(index))
            .and_then(crate::flows::rec_ref)
            .ok_or(AttachError::NotFound)
    }

    /// The fetch for one attachment of a message: where to get the ciphertext and what it must hash to. Not an outbox
    /// item and never run by Core itself; the host decides when (a tap, or its own auto-download policy).
    pub fn attachment_fetch(
        &self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        index: usize,
    ) -> Result<NetCall, crate::attach::AttachError> {
        Ok(self.attachment_fetch_named(ctx, message_id, index)?.0)
    }

    /// [`Self::attachment_fetch`] with the file's BlobID, under which the host may hold a sealed copy of it already.
    pub fn attachment_fetch_named(
        &self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        index: usize,
    ) -> Result<(NetCall, String), crate::attach::AttachError> {
        use crate::attach::AttachError;
        let mut r = self.attachment_rec(ctx, message_id, index)?;
        let blob_id = crate::crypto::hex(&r.blob_id);
        // Another of our devices may have put it on our own Beacon (ADR-0416). The digest it must match stays the
        // message's.
        let st = &self.slot(ctx).map_err(|_| AttachError::NotFound)?.state.app;
        if let Some(place) = st.blob_places.get(&blob_id)
            && let Ok(read_cap) = crate::crypto::unhex(&place.read_cap)
        {
            r.locations = vec![place.location.clone()];
            r.read_cap = Some(read_cap);
        }
        Ok((Self::fetch_attachment_ref(r)?, blob_id))
    }

    fn fetch_attachment_ref(
        r: crate::attach::AttachmentRef,
    ) -> Result<NetCall, crate::attach::AttachError> {
        use crate::attach::{AttachError, TAG_LEN};
        if r.plaintext_size > crate::attach::HARD_MAX_PLAINTEXT {
            return Err(AttachError::TooLarge {
                max: crate::attach::HARD_MAX_PLAINTEXT,
            });
        }
        let read_cap = r.read_cap.clone().ok_or(AttachError::NotFound)?;
        if r.locations.is_empty() {
            return Err(AttachError::NotFound);
        }
        Ok(NetCall::GetBlob {
            locations: r.locations,
            read_cap,
            digest: r.ciphertext_digest.to_vec(),
            length: r.plaintext_size + TAG_LEN,
        })
    }

    /// Verify the fetched bytes against the reference's digest and length, then decrypt. Plaintext exists only for bytes
    /// that hash to the digest the (end-to-end authenticated) message committed to.
    pub fn open_attachment(
        &self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        index: usize,
        ciphertext: &[u8],
    ) -> Result<OpenedAttachment, crate::attach::AttachError> {
        let r = self.attachment_rec(ctx, message_id, index)?;
        let plaintext = if self.expressive_enabled
            && let Some(asset) = self.expressive_asset(
                ctx,
                message_id,
                crate::expressive::Source::Attachment(index),
            ) {
            match asset.open(ciphertext)? {
                crate::expressive::Opened::Renderable { plaintext, .. } => plaintext,
                crate::expressive::Opened::Placeholder { .. } => {
                    return Err(crate::attach::AttachError::Unsupported);
                }
            }
        } else {
            r.open(ciphertext)?
        };
        Ok(OpenedAttachment {
            plaintext,
            media_type: r.media_type,
            filename: r.filename,
            width: r.width,
            height: r.height,
            duration_ms: r.duration_ms,
        })
    }

    // ------------------------------------------------------------------------------------------ direct transfer
    //
    // Sans-IO like the rest: the host owns the ordered byte channel (and decides when one exists), maps it to
    // `DirectFrame`, and feeds frames in. Core never opens a channel and never learns whether the other person is
    // online. The message is sent at once through the ordinary sealed path; only the file waits (decision G-O1).

    /// How a file of `size` bytes may travel. Pure; nothing is sealed or sent.
    pub fn plan_attachment(&self, size: u64) -> AttachmentPlanView {
        use crate::attach::AttachError;
        match crate::direct::plan_size(self.blob_limits, size) {
            crate::direct::SizePlan::Spool => AttachmentPlanView::Spool,
            crate::direct::SizePlan::OfferDirect { spool_max } => {
                AttachmentPlanView::OfferDirect { limit: spool_max }
            }
            crate::direct::SizePlan::Refused(AttachError::TooLarge { max }) => {
                AttachmentPlanView::TooLarge { limit: max }
            }
            crate::direct::SizePlan::Refused(_) => AttachmentPlanView::Empty,
        }
    }

    /// Seal a file the delivery service will not take and start serving it (only once a message offers it, see
    /// `IntentBody::SendAttachmentsDirect`). The returned `ciphertext` is empty: Core holds the sealed object.
    pub fn prepare_direct_attachment(
        &mut self,
        ctx: &ProfileExecutionContext,
        plaintext: &[u8],
        meta: crate::attach::Meta,
    ) -> Result<(Result<PreparedAttachment, crate::attach::AttachError>, Step), CoreError> {
        self.slot(ctx)?;
        let (out, commit) = self.txn(&ctx.profile_id, |tx| {
            Ok(tx.prepare_direct_attachment(tx.blob_limits, plaintext, meta))
        })?;
        let out = out.map(|(p, sender)| {
            self.direct_senders
                .insert((ctx.profile_id.clone(), p.blob_id.clone()), sender);
            p
        });
        Ok((
            out,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    fn build_direct_sender(
        &mut self,
        ctx: &ProfileExecutionContext,
        blob_id: &str,
        ciphertext: Vec<u8>,
    ) -> Result<(), crate::attach::AttachError> {
        use crate::attach::AttachError;
        let st = &self.slot(ctx).map_err(|_| AttachError::NotFound)?.state.app;
        let rec = st
            .prepared
            .get(blob_id)
            .map(|p| &p.rec)
            .or_else(|| {
                st.relationships
                    .values()
                    .flat_map(|r| r.messages.iter())
                    .flat_map(|m| m.attachments.iter())
                    .find(|a| a.blob_id == blob_id && a.direct)
            })
            .ok_or(AttachError::NotFound)?;
        let r = crate::flows::rec_ref(rec).ok_or(AttachError::NotFound)?;
        let cap = r.read_cap.clone().ok_or(AttachError::NotFound)?;
        let sender = crate::direct::DirectSender::new(
            r.blob_id,
            r.ciphertext_digest,
            cap,
            ciphertext,
            r.key,
        )?;
        self.direct_senders
            .insert((ctx.profile_id.clone(), blob_id.to_string()), sender);
        Ok(())
    }

    /// After a restart: hand the original file back so a still-live offer is served again. Refuses a file that is not
    /// the one that was offered (digest and size), and an offer that was withdrawn, delivered or lapsed.
    pub fn arm_direct_offer(
        &mut self,
        ctx: &ProfileExecutionContext,
        blob_id: &str,
        plaintext: &[u8],
    ) -> Result<(), crate::attach::AttachError> {
        use crate::attach::AttachError;
        let now = self.clock.now_ms();
        let live = self
            .slot(ctx)
            .map_err(|_| AttachError::NotFound)?
            .state
            .app
            .direct_offers
            .get(blob_id)
            .is_some_and(|o| o.status.is_live() && o.expires_ms > now);
        if !live {
            return Err(AttachError::NotFound);
        }
        let ct = self.restage_attachment(ctx, blob_id, plaintext)?;
        self.build_direct_sender(ctx, blob_id, ct)
    }

    /// Calendar time for signed or reviewed calendar expiry, never for control head freshness.
    pub fn wall_now_ms(&self) -> u64 {
        self.clock.now_ms()
    }

    /// The current authenticated Room head must list the profile's account as a member.
    pub fn room_control_reader(
        &self,
        ctx: &ProfileExecutionContext,
        room: &str,
    ) -> Result<bool, CoreError> {
        let slot = self.slot(ctx)?;
        let (Some(device), Ok(room_id)) = (slot.state.device.as_ref(), crate::crypto::unhex(room))
        else {
            return Ok(false);
        };
        if crate::crypto::hex(&room_id) != room {
            return Ok(false);
        }
        let group = slot
            .state
            .app
            .group(&room_id)
            .map_err(|_| CoreError::CorruptState("room head"))?;
        Ok(group.is_some_and(|group| {
            group.membership.iter().any(|member| {
                member.principal.kind == crate::groups::PRINCIPAL_ACCOUNT
                    && member.principal.id.as_slice() == device.account_id.as_slice()
            })
        }))
    }

    /// Authenticate a device-local reducer cache under a Room- and kind-specific key.
    /// This tag records local provenance. Current Room heads are checked independently at import.
    pub fn room_snapshot_auth(
        &self,
        ctx: &ProfileExecutionContext,
        room: &str,
        kind: crate::room_control::ObjectKind,
        bytes: &[u8],
        tag: Option<&[u8]>,
    ) -> Result<Option<[u8; 32]>, CoreError> {
        use hmac::{Hmac, KeyInit, Mac};
        use sha2::Sha256;
        if bytes.len() > crate::room_snapshot::MAX_SNAPSHOT_BYTES
            || !self.room_control_reader(ctx, room)?
        {
            return Ok(None);
        }
        let device = self
            .slot(ctx)?
            .state
            .device
            .as_ref()
            .ok_or(CoreError::Invalid("no device"))?;
        // An implementation-private label, local to the device record and absent from the wire.
        let binding = serde_json::to_vec(&(
            &ctx.profile_id,
            room,
            kind == crate::room_control::ObjectKind::Bridge,
        ))
        .map_err(|_| CoreError::Invalid("room snapshot context"))?;
        let mut key = zeroize::Zeroizing::new([0; 32]);
        crate::crypto::kdf::hkdf_sha256(
            b"om:v1:engineering-room-snapshot",
            &device.ik_secret,
            &binding,
            key.as_mut(),
        );
        let mut mac =
            <Hmac<Sha256> as KeyInit>::new_from_slice(key.as_ref()).expect("fixed HMAC key length");
        mac.update(bytes);
        match tag {
            Some(tag) => Ok(mac.verify_slice(tag).ok().map(|()| [0; 32])),
            None => {
                let mut tag = [0; 32];
                tag.copy_from_slice(&mac.finalize().into_bytes());
                Ok(Some(tag))
            }
        }
    }

    /// A Room observes a signed service or bridge control state (ADR-0269). Core verifies every signature against the
    /// control head of our own account or a contact's, then lets the chain decide rollback, forks and thresholds.
    /// `reported_approvers` is recorded only when this is the first state seen for the service or bridge.
    pub fn room_control_observe(
        &mut self,
        ctx: &ProfileExecutionContext,
        room: &str,
        kind: crate::room_control::ObjectKind,
        signed: &[u8],
        reported_approvers: Vec<crate::service_control::Principal>,
        runtime_ms: u64,
    ) -> Result<
        Result<
            (
                crate::service_control::ControlOutcome,
                Option<crate::service_control::ServiceState>,
            ),
            ObserveError,
        >,
        CoreError,
    > {
        let accounts = self.room_control_accounts(ctx)?;
        let opened = match crate::room_control::open_signed_state(kind, signed, &accounts) {
            Ok(o) => o,
            Err(e) => return Ok(Err(ObserveError::Open(e))),
        };
        if !self.room_control_reader(ctx, room)? {
            return Err(CoreError::ProfileAccess("room membership required"));
        }
        let id = opened.state.service_id;
        let key = (ctx.profile_id.clone(), room.to_string(), kind, id);
        let entry = self
            .room_controls
            .entry(key)
            .or_insert_with(|| RoomControl {
                chain: crate::service_control::ServiceChain::new(id),
                reported_approvers,
                observed_ms: runtime_ms,
            });
        let outcome = entry.chain.accept(opened.state.clone(), &opened.approvers);
        match outcome {
            Ok(o) => {
                use crate::service_control::ControlOutcome;
                if o == ControlOutcome::Duplicate {
                    return Ok(Ok((o, None)));
                }
                entry.observed_ms = runtime_ms;
                Ok(Ok((o, Some(opened.state))))
            }
            Err(e) => {
                let empty = entry.chain.head().is_none() && !entry.chain.is_frozen();
                if empty {
                    self.room_controls.remove(&(
                        ctx.profile_id.clone(),
                        room.to_string(),
                        kind,
                        id,
                    ));
                }
                Ok(Err(ObserveError::Control(e)))
            }
        }
    }

    /// What a Room has observed of its services and bridges. Read-only.
    pub fn room_control_view(
        &self,
        ctx: &ProfileExecutionContext,
        room: &str,
        runtime_ms: u64,
    ) -> Result<Vec<RoomControlEntry>, CoreError> {
        if !self.room_control_reader(ctx, room)? {
            return Ok(Vec::new());
        }
        Ok(self
            .room_controls
            .iter()
            .filter(|((p, r, _, _), _)| *p == ctx.profile_id && r == room)
            .map(|((_, _, kind, id), c)| {
                let mut endpoints = Vec::new();
                if let Some(head) = c.chain.head() {
                    for (eid, e) in &head.endpoints {
                        endpoints.push((eid.clone(), e.state, c.chain.endpoint_usable(eid)));
                    }
                }
                RoomControlEntry {
                    kind: *kind,
                    id: *id,
                    head_version: c.chain.head().map(|h| h.version),
                    head_hash: c.chain.head().map(|h| h.hash),
                    frozen: c.chain.is_frozen(),
                    endpoints,
                    observed_age_ms: runtime_ms.checked_sub(c.observed_ms).unwrap_or(u64::MAX),
                    reported_approvers: c.reported_approvers.clone(),
                }
            })
            .collect())
    }

    /// The local account used to compare membership against a verified Space head.
    pub fn community_reader(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Option<[u8; 32]>, CoreError> {
        Ok(self.slot(ctx)?.state.device.as_ref().map(|d| d.account_id))
    }

    /// Our own account and every contact's account, each with the control head Core already holds.
    pub fn room_control_accounts(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<crate::room_control::ControllerAccount>, CoreError> {
        Ok(crate::room_control::known_accounts(
            &self.slot(ctx)?.state.app,
        ))
    }

    /// `local_delivery` (ADR-0158 section 3): the peer device's identity key for `conversation_id`, with the profile's
    /// device. The seed itself never leaves the device; this only names which relationship's seed to use.
    fn lan_peer(
        &self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
    ) -> Result<([u8; 32], bool), CoreError> {
        let slot = self.slot(ctx)?;
        let rel = slot
            .state
            .app
            .relationships
            .get(conversation_id)
            .ok_or(CoreError::NotFound("conversation"))?;
        let ik = crate::crypto::unhex(&rel.peer_ik)
            .ok()
            .and_then(|v| v.try_into().ok())
            .ok_or(CoreError::CorruptState("bad key"))?;
        Ok((ik, rel.state == RelState::Active && !rel.blocked))
    }

    /// Makes the rendezvous state match the Device: peers whose relationship is blocked or not active lose their seed on the
    /// spot, and the rest of the turned-on peers are loaded at the profile's current privacy level.
    fn lan_sync(&mut self, ctx: &ProfileExecutionContext) -> Result<(), CoreError> {
        let slot = self.slot(ctx)?;
        let level = slot.state.app.privacy_level;
        let live: std::collections::BTreeSet<String> = slot
            .state
            .app
            .relationships
            .values()
            .filter(|r| r.state == RelState::Active && !r.blocked)
            .map(|r| r.peer_ik.clone())
            .collect();
        let Some(dev) = self
            .profiles
            .get_mut(&ctx.profile_id)
            .and_then(|s| s.state.device.as_mut())
        else {
            return Err(CoreError::Invalid("no identity"));
        };
        let entries = dev.lan_nearby_entries();
        let mut kept = Vec::new();
        for (key, seed) in entries {
            let ik: Option<[u8; 32]> = key.get(1..).and_then(|k| k.try_into().ok());
            match ik {
                Some(ik) if live.contains(&crate::crypto::hex(&ik)) => kept.push((key, seed)),
                Some(ik) => {
                    dev.retire_lan_seed(&ik);
                }
                None => {}
            }
        }
        self.lan_rendezvous
            .entry(ctx.profile_id.clone())
            .or_insert_with(|| {
                crate::lan::LanRendezvous::new(level, crate::lan::RateLimit::new(32, 8))
            })
            .replace_contacts(
                level,
                kept.into_iter()
                    .filter_map(|(k, s)| Some((<[u8; 16]>::try_from(k.get(1..17)?).ok()?, s))),
            );
        Ok(())
    }

    /// The person's per-contact choice "find each other on the same Wi-Fi". Off by default; refused (`Unavailable`) under
    /// Hardened, Maximum and Custom, and for a relationship that is not active. Turning it off always works.
    pub fn lan_nearby_set(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        on: bool,
    ) -> Result<NearbyState, CoreError> {
        let (peer, live) = self.lan_peer(ctx, conversation_id)?;
        if !live {
            self.lan_retire_if_dead(ctx, &peer);
        }
        let level = self.slot(ctx)?.state.app.privacy_level;
        let allowed = crate::api::PrivacyPolicyLevel::rank(level) == 0 && live;
        if let Some(dev) = self
            .profiles
            .get_mut(&ctx.profile_id)
            .and_then(|s| s.state.device.as_mut())
        {
            dev.lan_nearby_set(&peer, on && allowed);
        }
        self.lan_nearby_state(ctx, conversation_id)
    }

    pub fn lan_nearby_state(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
    ) -> Result<NearbyState, CoreError> {
        let (peer, live) = self.lan_peer(ctx, conversation_id)?;
        let level = self.slot(ctx)?.state.app.privacy_level;
        let policy_ok = crate::api::PrivacyPolicyLevel::rank(level) == 0;
        let Some(dev) = self
            .profiles
            .get(&ctx.profile_id)
            .and_then(|s| s.state.device.as_ref())
        else {
            return Err(CoreError::Invalid("no identity"));
        };
        Ok(NearbyState {
            enabled: policy_ok && live && dev.lan_nearby_enabled(&peer),
            available: policy_ok && live && dev.has_lan_seed(&peer),
        })
    }

    /// The profile's two typing-hint switches (ADR-0288). Both off until the person turns one on.
    pub fn typing_prefs(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<crate::typing::TypingPrefs, CoreError> {
        Ok(self.slot(ctx)?.state.app.typing)
    }

    /// Changes the typing-hint switches. Turning a direction off always works. Under Maximum Privacy turning one on is
    /// refused with a Core-minted single-use ticket the first time; the confirm surface, after showing that activity
    /// timing is shared, sends the same change again with that `ticket`. Any change attempt spends an outstanding ticket.
    /// Device-local: the commit never enters sync or export.
    #[allow(clippy::type_complexity)] // public signature; the nested result is the established API shape
    pub fn typing_prefs_set(
        &mut self,
        ctx: &ProfileExecutionContext,
        wanted: crate::typing::TypingPrefs,
        ticket: Option<u64>,
    ) -> Result<
        (
            Result<crate::typing::TypingPrefs, crate::typing::AcknowledgementNeeded>,
            Option<Commit>,
        ),
        CoreError,
    > {
        self.slot(ctx)?;
        let now = self.clock.now_ms();
        let slot = self
            .profiles
            .get_mut(&ctx.profile_id)
            .expect("checked context");
        let current = slot.state.app.typing;
        let level = slot.state.app.privacy_level;
        let outstanding = slot.typing_ack.take();
        let acknowledged = matches!(
            (ticket, outstanding),
            (Some(t), Some((issued, from, to, until)))
                if t == issued && from == current && to == wanted && now < until
        );
        let next = match crate::typing::apply_prefs(level, current, wanted, acknowledged) {
            Ok(p) => p,
            Err(crate::typing::PrefsRefusal::AcknowledgementNeeded) => {
                let issued = self.next_typing_ack;
                self.next_typing_ack += 1;
                self.profiles
                    .get_mut(&ctx.profile_id)
                    .expect("checked context")
                    .typing_ack = Some((
                    issued,
                    current,
                    wanted,
                    now.saturating_add(crate::typing::ACK_TTL_MS),
                ));
                return Ok((
                    Err(crate::typing::AcknowledgementNeeded { ticket: issued }),
                    None,
                ));
            }
        };
        let ((), commit) = self.txn(&ctx.profile_id, |tx| {
            tx.st.app.typing = next;
            Ok(())
        })?;
        Ok((Ok(next), commit))
    }

    /// Whether typing frames may go out to, and be shown from, the other person of `conversation_id` right now. Both need
    /// an active, unblocked 1:1 relationship whose pair seed binds the direct channel (ADR-0158 section 3), at a level that
    /// allows that channel at all, and the matching switch. A Room or an invite-seeded channel has no conversation here, so
    /// it never qualifies. This only answers for a channel the caller already has open: nothing here opens one.
    pub fn typing_allowed(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
    ) -> Result<TypingAllowed, CoreError> {
        let prefs = self.slot(ctx)?.state.app.typing;
        let (peer, live) = match self.lan_peer(ctx, conversation_id) {
            Ok(v) => v,
            Err(CoreError::NotFound(_)) => return Ok(TypingAllowed::default()),
            Err(e) => return Err(e),
        };
        let level = self.slot(ctx)?.state.app.privacy_level;
        let channel_ok = crate::api::PrivacyPolicyLevel::rank(level) == 0
            && live
            && self
                .profiles
                .get(&ctx.profile_id)
                .and_then(|s| s.state.device.as_ref())
                .is_some_and(|d| d.has_lan_seed(&peer));
        Ok(TypingAllowed {
            send: channel_ok && prefs.send,
            show: channel_ok && prefs.show,
        })
    }

    /// The K tags to advertise now (empty when the facility is off or nobody is turned on, so that nothing is advertised
    /// that could show the feature is on).
    pub fn lan_advertise(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<crate::crypto::lan_rendezvous::Tag>, CoreError> {
        self.lan_sync(ctx)?;
        let now = self.clock.now_ms() / 1000;
        let rng = &mut self.rng;
        let rdv = self
            .lan_rendezvous
            .get(&ctx.profile_id)
            .ok_or(CoreError::Invalid("no rendezvous"))?;
        Ok(rdv.advertised_tags(now, &mut |b| rng.fill_bytes(b)))
    }

    /// Which conversation an observed tag belongs to, among the peers turned on. A match is possession of a rendezvous
    /// capability only: it names no account and creates no relationship.
    pub fn lan_observe(
        &mut self,
        ctx: &ProfileExecutionContext,
        observed: &crate::crypto::lan_rendezvous::Tag,
    ) -> Result<Option<String>, CoreError> {
        self.lan_sync(ctx)?;
        let now = self.clock.now_ms() / 1000;
        let Some(contact) = self
            .lan_rendezvous
            .get_mut(&ctx.profile_id)
            .and_then(|r| r.match_tag(now, observed))
        else {
            return Ok(None);
        };
        let slot = self.slot(ctx)?;
        Ok(slot
            .state
            .app
            .relationships
            .iter()
            .find(|(_, r)| {
                crate::crypto::unhex(&r.peer_ik)
                    .ok()
                    .is_some_and(|ik| ik.len() == 32 && ik[..16] == contact)
            })
            .map(|(id, _)| id.clone()))
    }

    /// A relationship that is blocked or not active signals nothing, and its seed is destroyed on the spot
    /// (ADR-0158 section 9), so a flow that ends or blocks a relationship by another path cannot leave one behind.
    fn lan_retire_if_dead(&mut self, ctx: &ProfileExecutionContext, peer: &[u8; 32]) {
        if let Some(dev) = self
            .profiles
            .get_mut(&ctx.profile_id)
            .and_then(|s| s.state.device.as_mut())
        {
            dev.retire_lan_seed(peer);
        }
    }

    /// Seals a WebRTC offer or answer for the other person of `conversation_id` under that pair's LAN seed. The nonce is
    /// drawn here (never chosen by the host); `session_id` is the host's fresh 16 bytes, echoed from the offer for an
    /// answer. Refusals are the signalling errors (no seed for this peer, a repeated nonce, an oversized SDP).
    pub fn lan_signal_seal(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        kind: crate::crypto::lan_signal::Kind,
        session_id: [u8; 16],
        sdp: &str,
    ) -> Result<Result<Vec<u8>, crate::crypto::lan_signal::SignalError>, CoreError> {
        let (peer, live) = self.lan_peer(ctx, conversation_id)?;
        if !live {
            self.lan_retire_if_dead(ctx, &peer);
            return Ok(Err(crate::crypto::lan_signal::SignalError::NoSeed));
        }
        let mut nonce = [0u8; 12];
        self.rng.fill_bytes(&mut nonce);
        let now = self.clock.now_ms() / 1000;
        let guard = self
            .lan_signal_guards
            .entry(ctx.profile_id.clone())
            .or_default();
        let Some(device) = self
            .profiles
            .get(&ctx.profile_id)
            .and_then(|s| s.state.device.as_ref())
        else {
            return Err(CoreError::Invalid("no identity"));
        };
        Ok(device.lan_signal_seal(guard, &peer, now, kind, session_id, nonce, sdp))
    }

    /// Opens a signalling envelope from the other person of `conversation_id`.
    pub fn lan_signal_open(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        bytes: &[u8],
    ) -> Result<
        Result<crate::crypto::lan_signal::Opened, crate::crypto::lan_signal::SignalError>,
        CoreError,
    > {
        let (peer, live) = self.lan_peer(ctx, conversation_id)?;
        if !live {
            self.lan_retire_if_dead(ctx, &peer);
            return Ok(Err(crate::crypto::lan_signal::SignalError::NoSeed));
        }
        let now = self.clock.now_ms() / 1000;
        let guard = self
            .lan_signal_guards
            .entry(ctx.profile_id.clone())
            .or_default();
        let Some(device) = self
            .profiles
            .get(&ctx.profile_id)
            .and_then(|s| s.state.device.as_ref())
        else {
            return Err(CoreError::Invalid("no identity"));
        };
        Ok(device.lan_signal_open(guard, &peer, now, bytes))
    }

    /// This account's other devices that a direct channel may be opened with (ADR-0466): eligible in our own verified
    /// account state, holding a pair seed, and only at the level that allows the same-Wi-Fi channel at all. Device ids, hex.
    pub fn own_lan_devices(&self, ctx: &ProfileExecutionContext) -> Result<Vec<String>, CoreError> {
        Ok(self
            .own_lan_peers(ctx)?
            .into_iter()
            .map(|(_, dev)| crate::crypto::hex(&dev))
            .collect())
    }

    /// (identity key, device id) of each device of [`Self::own_lan_devices`].
    #[allow(clippy::type_complexity)]
    fn own_lan_peers(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<([u8; 32], [u8; 16])>, CoreError> {
        let app = &self.slot(ctx)?.state.app;
        if crate::api::PrivacyPolicyLevel::rank(app.privacy_level) != 0 || app.retirement.is_some()
        {
            return Ok(Vec::new());
        }
        let Some(d) = self
            .profiles
            .get(&ctx.profile_id)
            .and_then(|s| s.state.device.as_ref())
        else {
            return Err(CoreError::Invalid("no identity"));
        };
        Ok(d.peer_devices
            .iter()
            .filter(|p| p.3 && p.1 == d.account_id && p.2 != d.device_id && d.has_lan_seed(&p.0))
            .map(|p| (p.0, p.2))
            .collect())
    }

    /// Seals one offer or answer for each of our other devices (or only `to`), each under that pair's LAN seed, so the
    /// person never has to say which device they are holding. Answers (device id hex, envelope).
    #[allow(clippy::type_complexity)]
    pub fn own_lan_signal_seal(
        &mut self,
        ctx: &ProfileExecutionContext,
        kind: crate::crypto::lan_signal::Kind,
        session_id: [u8; 16],
        sdp: &str,
        to: Option<&str>,
    ) -> Result<Result<Vec<(String, Vec<u8>)>, crate::crypto::lan_signal::SignalError>, CoreError>
    {
        let peers = self.own_lan_peers(ctx)?;
        let now = self.clock.now_ms() / 1000;
        let mut out = Vec::new();
        for (ik, dev) in peers {
            let dev = crate::crypto::hex(&dev);
            if to.is_some_and(|t| t != dev) {
                continue;
            }
            let mut nonce = [0u8; 12];
            self.rng.fill_bytes(&mut nonce);
            let guard = self
                .lan_signal_guards
                .entry(ctx.profile_id.clone())
                .or_default();
            let Some(device) = self
                .profiles
                .get(&ctx.profile_id)
                .and_then(|s| s.state.device.as_ref())
            else {
                return Err(CoreError::Invalid("no identity"));
            };
            match device.lan_signal_seal(guard, &ik, now, kind, session_id, nonce, sdp) {
                Ok(envelope) => out.push((dev, envelope)),
                Err(e) => return Ok(Err(e)),
            }
        }
        if out.is_empty() {
            return Ok(Err(crate::crypto::lan_signal::SignalError::NoSeed));
        }
        Ok(Ok(out))
    }

    /// Opens whichever of `envelopes` one of our other devices sealed for this one, and says which device that was.
    #[allow(clippy::type_complexity)]
    pub fn own_lan_signal_open(
        &mut self,
        ctx: &ProfileExecutionContext,
        envelopes: &[Vec<u8>],
    ) -> Result<
        Result<(String, crate::crypto::lan_signal::Opened), crate::crypto::lan_signal::SignalError>,
        CoreError,
    > {
        use crate::crypto::lan_signal::SignalError;
        let peers = self.own_lan_peers(ctx)?;
        let now = self.clock.now_ms() / 1000;
        let guard = self
            .lan_signal_guards
            .entry(ctx.profile_id.clone())
            .or_default();
        let Some(device) = self
            .profiles
            .get(&ctx.profile_id)
            .and_then(|s| s.state.device.as_ref())
        else {
            return Err(CoreError::Invalid("no identity"));
        };
        let mut why = SignalError::NoSeed;
        for (ik, dev) in &peers {
            for envelope in envelopes.iter().take(crate::pool::MAX_STORES) {
                match device.lan_signal_open(guard, ik, now, envelope) {
                    Ok(opened) => return Ok(Ok((crate::crypto::hex(dev), opened))),
                    Err(e) => why = e,
                }
            }
        }
        Ok(Err(why))
    }

    /// Issues a local capability for an already-bound relationship. Fetch authority is checked independently.
    #[cfg(feature = "local-delivery")]
    pub fn lan_async_key_issue(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        expires_at: u64,
    ) -> Result<Option<[u8; 32]>, CoreError> {
        let slot = self.slot(ctx)?;
        if self.staged.is_some() {
            return Err(CoreError::Busy);
        }
        let Some(relationship) = slot
            .state
            .app
            .relationships
            .get(conversation_id)
            .filter(|rel| lan_async_key_active(rel))
            .and_then(lan_async_key_contact)
        else {
            return Ok(None);
        };
        let Some(device) = &slot.state.device else {
            return Ok(None);
        };
        let device_id = device.device_id;
        let now = self.clock.now_ms() / 1000;
        let mut capability = zeroize::Zeroizing::new([0u8; 32]);
        self.rng.fill_bytes(&mut *capability);
        let slot = self
            .profiles
            .get_mut(&ctx.profile_id)
            .expect("validated profile");
        let issued = lan_responder(slot, device_id, now)
            .issue(relationship, &*capability, now, expires_at)
            .ok();
        lan_responder_keep(slot, now);
        Ok(issued.map(|()| *capability))
    }

    /// Answers a LAN fetch (ADR-0279). An authorized fetch gets this device's signed AsyncKeyBundle sealed to the
    /// requester's established delivery key (ADR-0312); everything else gets the uniform denial.
    #[cfg(feature = "local-delivery")]
    pub fn lan_async_key_handle(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        frame: &crate::lan_frame::Frame,
    ) -> Option<Reply> {
        let crate::lan_frame::Frame::FetchAsyncKey { request_id, .. } = frame else {
            return None;
        };
        let now = self.clock.now_ms() / 1000;
        // The profile map, not `slot()`, so that the bundle can be signed with the engine's random source below.
        let Some(slot) = self
            .profiles
            .get(&ctx.profile_id)
            .filter(|slot| slot.state.generation == ctx.generation)
        else {
            return Some(Reply::unavailable(*request_id));
        };
        let Some(device) = &slot.state.device else {
            return Some(Reply::unavailable(*request_id));
        };
        let device_id = device.device_id;
        let rel = slot.state.app.relationships.get(conversation_id);
        let target = rel
            .filter(|rel| lan_async_key_active(rel))
            .and_then(|rel| lan_reply_target(rel, now));
        // Re-signed with fresh randomness; the body is the published generation's.
        let signed_bundle = target.as_ref().map(|_| device.signed_bundle(&mut self.rng));
        let state = rel
            .and_then(|rel| {
                let relationship = lan_async_key_contact(rel)?;
                Some(if rel.blocked {
                    RelationshipState::Blocked(relationship)
                } else if lan_async_key_active(rel) {
                    RelationshipState::Active {
                        relationship,
                        fetch_grant: None,
                    }
                } else {
                    RelationshipState::Ended(relationship)
                })
            })
            .unwrap_or(RelationshipState::Inactive);
        let rng = &mut self.rng;
        let mut seal = |bundle: &[u8]| -> Option<Vec<u8>> {
            let target = target.as_ref()?;
            crate::crypto::delivery::seal(
                &target.public_key,
                &target.key_id,
                &target.route.relay_uri,
                &target.route.capability,
                now.saturating_add(crate::lan_async_key::REPLY_TTL_S)
                    .min(target.key_expires_at),
                bundle,
                rng,
            )
            .ok()
        };
        let state = match (state, signed_bundle.as_deref()) {
            (RelationshipState::Active { relationship, .. }, Some(signed_bundle)) => {
                RelationshipState::Active {
                    relationship,
                    fetch_grant: Some(FetchGrant {
                        relationship,
                        signed_bundle,
                        seal_to_requester: &mut seal,
                    }),
                }
            }
            (state, _) => state,
        };
        let slot = self
            .profiles
            .get_mut(&ctx.profile_id)
            .expect("validated profile");
        let reply = lan_responder(slot, device_id, now).handle(frame, now, state);
        // A use is kept at the next commit (ADR-0334 rule 2).
        lan_responder_keep(slot, now);
        reply
    }

    /// The requester's side (ADR-0312): a `fetch_async_key` frame for a capability the peer issued to this
    /// relationship, recorded so that exactly one reply to it is accepted. `None` when the relationship cannot fetch.
    #[cfg(feature = "local-delivery")]
    pub fn lan_async_key_request(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        capability: &[u8],
    ) -> Result<Option<crate::lan_frame::Frame>, CoreError> {
        if !(16..=64).contains(&capability.len()) {
            return Ok(None);
        }
        let now = self.clock.now_ms() / 1000;
        let slot = self.slot(ctx)?;
        let Some(rel) = slot
            .state
            .app
            .relationships
            .get(conversation_id)
            .filter(|rel| lan_async_key_active(rel))
        else {
            return Ok(None);
        };
        let (Some(relationship), Ok(peer)) = (
            lan_async_key_contact(rel),
            crate::crypto::unhex(&rel.peer_device_id),
        ) else {
            return Ok(None);
        };
        let Ok(device_id) = <[u8; 16]>::try_from(peer.as_slice()) else {
            return Ok(None);
        };
        let mut request_id = [0u8; 16];
        self.rng.fill_bytes(&mut request_id);
        let slot = self
            .profiles
            .get_mut(&ctx.profile_id)
            .expect("validated profile");
        if !slot
            .lan_async_key_requests
            .record(request_id, relationship, now)
        {
            return Ok(None);
        }
        Ok(Some(crate::lan_frame::Frame::FetchAsyncKey {
            request_id,
            device_id,
            profile: crate::crypto::PROFILE_V1,
            capability: capability.to_vec(),
        }))
    }

    /// Opens the reply to one of this device's requests (ADR-0312 rule 4): the wrapper must open with one of this
    /// relationship's own delivery keys on a route it still polls, and the inner bytes must be the peer device's
    /// AsyncKeyBundle, verified against the relationship's pinned account state. Returns the verified bundle bytes.
    /// Any failure, a late reply or a second reply gives `None`; the request is used up either way.
    #[cfg(feature = "local-delivery")]
    pub fn lan_async_key_open(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        request_id: &[u8; 16],
        wrapper: &[u8],
    ) -> Option<Vec<u8>> {
        use crate::crypto::{binding, delivery, hex, sig::ds_hash, unhex};
        let now = self.clock.now_ms() / 1000;
        let rel = self
            .slot(ctx)
            .ok()?
            .state
            .app
            .relationships
            .get(conversation_id)?
            .clone();
        let relationship = lan_async_key_contact(&rel)?;
        let pending = self
            .profiles
            .get_mut(&ctx.profile_id)?
            .lan_async_key_requests
            .take(request_id, &relationship, now);
        if !pending || !lan_async_key_active(&rel) || wrapper.len() > 140_000 {
            return None;
        }
        let key_id: [u8; 16] = crate::crypto::cbor::decode(wrapper)
            .ok()?
            .get(3)
            .ok()?
            .b()
            .ok()?
            .try_into()
            .ok()?;
        let key = rel
            .my_delivery
            .iter()
            .find(|k| unhex(&k.public.key_id).is_ok_and(|b| b == key_id))?;
        let route = rel
            .my_boxes
            .iter()
            .find(|b| !b.closed && hex(&b.route.binding()) == key.public.route_binding)
            .map(|b| &b.route)?;
        if now > key.public.expires_at.saturating_add(delivery::CLOCK_SKEW) {
            return None;
        }
        let seed: [u8; 32] = unhex(&key.seed).ok()?.try_into().ok()?;
        let seed = zeroize::Zeroizing::new(seed);
        let opened = delivery::open(
            wrapper,
            &seed,
            &key_id,
            &route.relay_uri,
            &route.capability,
            now,
        )
        .ok()?;
        let bundle = opened.inner_envelope;
        crate::flows::registry()
            .check("AsyncKeyBundle", &bundle, false)
            .ok()?;
        let acs_body = unhex(&rel.peer_acs_body).ok()?;
        let credential = rel
            .peer_credentials
            .iter()
            .filter_map(|c| unhex(c).ok())
            .find(|c| {
                binding::Credential::from_body(c)
                    .is_ok_and(|c| hex(&c.device_id) == rel.peer_device_id)
            })?;
        let view = binding::PeerView {
            acs_body: &acs_body,
            trusted_acs_hash: ds_hash(binding::LBL_ACS_HASH, &acs_body),
            credential_body: &credential,
            now,
        };
        let verified = binding::verify_fetch(std::slice::from_ref(&bundle), &view).ok()?;
        (hex(&verified.device_id) == rel.peer_device_id).then_some(bundle)
    }

    /// Issues a capability and sends it to the relationship's peer device inside the relationship (ADR-0321 rules 1
    /// and 2). `None` when nothing was issued; otherwise whether the grant was sent, and the step to persist.
    #[cfg(feature = "local-delivery")]
    pub fn lan_async_key_grant(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        expires_at: u64,
    ) -> Result<Option<(bool, Step)>, CoreError> {
        let now = self.clock.now_ms() / 1000;
        if expires_at > now.saturating_add(crate::flows::lan_grant::MAX_GRANT_TTL_S) {
            return Ok(None);
        }
        // Issued grants now outlive a restart, so a host that refreshes at every start would fill the table: one that
        // is still unused and was issued within a day (it outlives the new one by less than a day) is enough (ADR-0334
        // rule 3).
        let slot = self.slot(ctx)?;
        let fresh = match (
            slot.state.device.as_ref().map(|d| d.device_id),
            slot.state
                .app
                .relationships
                .get(conversation_id)
                .and_then(lan_async_key_contact),
        ) {
            (Some(device_id), Some(relationship)) => {
                let slot = self
                    .profiles
                    .get_mut(&ctx.profile_id)
                    .expect("validated profile");
                lan_responder(slot, device_id, now)
                    .has_unused_after(&relationship, expires_at.saturating_sub(24 * 60 * 60))
            }
            _ => false,
        };
        if fresh {
            return Ok(None);
        }
        let Some(capability) = self.lan_async_key_issue(ctx, conversation_id, expires_at)? else {
            return Ok(None);
        };
        let capability = zeroize::Zeroizing::new(capability);
        let (sent, commit) = self.txn(&ctx.profile_id, |tx| {
            Ok(tx.send_lan_fetch_grant(conversation_id, &capability, expires_at))
        })?;
        Ok(Some((
            sent,
            Step {
                commit,
                handle: None,
            },
        )))
    }

    /// Whether this device has no 1:1 session with the relationship's current peer device, so a held grant is worth
    /// spending on a LAN key fetch (ADR-0321 rule 5, ADR-0323 rule 3). `false` for an unknown, inactive, blocked or
    /// multi-device relationship. Reads only; changes nothing.
    #[cfg(feature = "local-delivery")]
    pub fn lan_async_key_needs_session(
        &self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
    ) -> Result<bool, CoreError> {
        let state = &self.slot(ctx)?.state;
        Ok(crate::flows::lan_grant::lan_needs_session(
            state,
            conversation_id,
        ))
    }

    /// The requester's fetch frame for a grant the peer device sent inside the relationship (ADR-0321 rule 4): the
    /// held grant that expires first is used up, and the host never sees it. `None` when none is held or the
    /// relationship cannot fetch.
    #[cfg(feature = "local-delivery")]
    pub fn lan_async_key_request_held(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
    ) -> Result<Option<crate::lan_frame::Frame>, CoreError> {
        self.slot(ctx)?;
        if self.staged.is_some() {
            return Err(CoreError::Busy);
        }
        let now = self.clock.now_ms() / 1000;
        let state = &mut self
            .profiles
            .get_mut(&ctx.profile_id)
            .expect("validated profile")
            .state;
        let Some(capability) =
            crate::flows::lan_grant::take_lan_fetch_grant(state, conversation_id, now)
        else {
            return Ok(None);
        };
        let capability = zeroize::Zeroizing::new(capability);
        self.lan_async_key_request(ctx, conversation_id, &*capability)
    }

    /// Opens and verifies the reply as [`Self::lan_async_key_open`] does, then starts the session with the peer device
    /// from the bundle when this device has none (ADR-0321 rule 5). `None` when the reply is refused; otherwise
    /// whether a session was started, and the step to persist.
    #[cfg(feature = "local-delivery")]
    pub fn lan_async_key_open_session(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        request_id: &[u8; 16],
        wrapper: &[u8],
    ) -> Result<Option<(bool, Step)>, CoreError> {
        self.slot(ctx)?;
        if self.staged.is_some() {
            return Err(CoreError::Busy);
        }
        let Some(bundle) = self.lan_async_key_open(ctx, conversation_id, request_id, wrapper)
        else {
            return Ok(None);
        };
        let (started, commit) = self.txn(&ctx.profile_id, |tx| {
            Ok(tx.lan_session_from_bundle(conversation_id, bundle))
        })?;
        Ok(Some((
            started,
            Step {
                commit,
                handle: None,
            },
        )))
    }

    /// The sealed envelopes of this relationship's 1:1 messages still waiting in the outbox for the peer's current device
    /// (ADR-0336), oldest first, as `(outbox id, wrapper)`: exactly the bytes the Home deposit carries. Empty unless the
    /// person's same-Wi-Fi choice for this contact is on. Reads only: the Home deposit stays queued and is still sent.
    #[cfg(feature = "local-delivery")]
    pub fn lan_delivery_outbound(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
    ) -> Result<Vec<(u64, Vec<u8>)>, CoreError> {
        use crate::flows::lan_delivery::{MAX_BATCH, MAX_ENVELOPE};
        self.slot(ctx)?;
        if !self
            .lan_nearby_state(ctx, conversation_id)
            .is_ok_and(|s| s.enabled)
        {
            return Ok(vec![]);
        }
        let st = &self.slot(ctx)?.state;
        Ok(st
            .app
            .outbox
            .iter()
            .filter_map(|e| match (&e.purpose, &e.call) {
                (
                    Purpose::DepositMessage {
                        conversation_id: c, ..
                    },
                    NetCall::Deposit { bytes, .. },
                ) if c == conversation_id && bytes.len() <= MAX_ENVELOPE => {
                    Some((e.id, bytes.clone()))
                }
                _ => None,
            })
            .take(MAX_BATCH)
            .collect())
    }

    /// One envelope that arrived on the same-Wi-Fi channel the host opened for this relationship (ADR-0336). `None` when
    /// the person's choice is off; otherwise whether it reached the ordinary receive path, and the step to persist.
    #[cfg(feature = "local-delivery")]
    pub fn lan_delivery_inbound(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        wrapper: &[u8],
    ) -> Result<Option<(bool, Step)>, CoreError> {
        self.slot(ctx)?;
        if self.staged.is_some() {
            return Err(CoreError::Busy);
        }
        if !self
            .lan_nearby_state(ctx, conversation_id)
            .is_ok_and(|s| s.enabled)
        {
            return Ok(None);
        }
        let (taken, commit) = self.txn(&ctx.profile_id, |tx| {
            Ok(tx.lan_session_envelope(conversation_id, wrapper))
        })?;
        Ok(Some((
            taken,
            Step {
                commit,
                handle: None,
            },
        )))
    }

    /// Drops any issued capabilities for a retired LAN relationship. Committed lifecycle changes also prune the table.
    #[cfg(feature = "local-delivery")]
    pub fn lan_async_key_retire(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
    ) -> Result<(), CoreError> {
        let relationship = self
            .slot(ctx)?
            .state
            .app
            .relationships
            .get(conversation_id)
            .and_then(lan_async_key_contact);
        let now = self.clock.now_ms() / 1000;
        if let (Some(relationship), Some(slot)) =
            (relationship, self.profiles.get_mut(&ctx.profile_id))
            && let Some(device_id) = slot.state.device.as_ref().map(|d| d.device_id)
        {
            lan_responder(slot, device_id, now).retire(&relationship);
            lan_responder_keep(slot, now);
        }
        if let (Some(relationship), Some(slot)) =
            (relationship, self.profiles.get_mut(&ctx.profile_id))
        {
            slot.lan_async_key_requests.retire(&relationship);
        }
        if let Some(slot) = self.profiles.get_mut(&ctx.profile_id) {
            slot.state.app.lan_fetch_grants.remove(conversation_id);
        }
        Ok(())
    }

    /// Drop senders whose offer is no longer live (one sealed and not yet offered is kept) and record the ones that finished. The only durable effect of serving.
    fn direct_reconcile(&mut self, profile: &str) -> Result<Option<Commit>, CoreError> {
        use crate::direct::OfferState;
        let now = self.clock.now_ms();
        let Some(slot) = self.profiles.get(profile) else {
            return Ok(None);
        };
        let offers = &slot.state.app.direct_offers;
        let mut claimed = vec![];
        let mut confirmed = vec![];
        let mut drop_keys = vec![];
        for (k, s) in self.direct_senders.iter().filter(|(k, _)| k.0 == profile) {
            // Sealed and waiting for its message: no offer names it yet, and serving another file must not drop it.
            let live = match offers.get(&k.1) {
                Some(o) => o.status.is_live() && o.expires_ms > now,
                None => slot.state.app.prepared.contains_key(&k.1),
            };
            // Only the transitions that change what is stored are written: a claim that is already stored is not
            // rewritten on every frame, and a receipt is the only way to `Confirmed`.
            match (s.state(), offers.get(&k.1).map(|o| o.status)) {
                (OfferState::PeerClaimsReceived, Some(DirectStatus::Waiting)) => {
                    claimed.push(k.1.clone());
                }
                (OfferState::Confirmed, Some(st)) if st.is_live() => confirmed.push(k.1.clone()),
                _ => {}
            }
            if !live || matches!(s.state(), OfferState::Confirmed | OfferState::Withdrawn) {
                drop_keys.push(k.clone());
            }
        }
        for k in drop_keys {
            if let Some(mut s) = self.direct_senders.remove(&k) {
                s.withdraw();
            }
        }
        if claimed.is_empty() && confirmed.is_empty() {
            return Ok(None);
        }
        let ((), commit) = self.txn(profile, |tx| {
            for id in &claimed {
                tx.direct_claimed(id);
            }
            for id in &confirmed {
                tx.direct_confirmed(id);
            }
            Ok(())
        })?;
        Ok(commit)
    }

    /// One frame from the other person's channel. Answers with the frames to send back; a refused request gets the one
    /// uniform `unavailable` (no oracle: unknown, withdrawn, lapsed, not armed and a wrong capability look the same).
    pub fn direct_serve(
        &mut self,
        ctx: &ProfileExecutionContext,
        frame: &crate::direct::DirectFrame,
    ) -> Result<(Vec<crate::direct::DirectFrame>, Step), CoreError> {
        self.direct_serve_on(ctx, 0, frame)
    }

    pub fn direct_serve_on(
        &mut self,
        ctx: &ProfileExecutionContext,
        channel: u64,
        frame: &crate::direct::DirectFrame,
    ) -> Result<(Vec<crate::direct::DirectFrame>, Step), CoreError> {
        use crate::direct::{DirectFrame, ErrorCode};
        self.slot(ctx)?;
        let mut stale = self.direct_reconcile(&ctx.profile_id)?;
        let mut fresh = [0u8; crate::direct::TRANSFER_ID_LEN];
        self.rng.fill_bytes(&mut fresh);
        let profile = ctx.profile_id.clone();
        let out = match frame {
            DirectFrame::FetchBlob {
                request_id,
                blob_id,
                ..
            } => match self
                .direct_senders
                .get_mut(&(profile.clone(), crate::crypto::hex(blob_id)))
            {
                Some(s) => s.handle_on(channel, frame, fresh),
                None => vec![DirectFrame::Error {
                    id: *request_id,
                    code: ErrorCode::Unavailable,
                }],
            },
            DirectFrame::Ack { .. } | DirectFrame::Error { .. } | DirectFrame::Receipt { .. } => {
                self.direct_senders
                    .iter_mut()
                    .filter(|(k, _)| k.0 == profile)
                    .flat_map(|(_, s)| s.handle_on(channel, frame, fresh))
                    .collect()
            }
            _ => vec![DirectFrame::Error {
                id: fresh,
                code: ErrorCode::Protocol,
            }],
        };
        let commit = match self.direct_reconcile(&profile)? {
            Some(c) => Some(c),
            None => stale.take(),
        };
        Ok((
            out,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// The next chunks to send, given how many bytes the channel still buffers (backpressure is the sender's:
    /// 262,144 high, 65,536 low).
    pub fn direct_pump(
        &mut self,
        ctx: &ProfileExecutionContext,
        buffered: usize,
    ) -> Result<Vec<crate::direct::DirectFrame>, CoreError> {
        self.direct_pump_on(ctx, 0, buffered)
    }

    pub fn direct_pump_on(
        &mut self,
        ctx: &ProfileExecutionContext,
        channel: u64,
        buffered: usize,
    ) -> Result<Vec<crate::direct::DirectFrame>, CoreError> {
        self.slot(ctx)?;
        Ok(self
            .direct_senders
            .iter_mut()
            .filter(|(k, sender)| k.0 == ctx.profile_id && sender.owns_channel(channel))
            .flat_map(|(_, s)| s.pump(buffered))
            .collect())
    }

    pub fn direct_disconnected(
        &mut self,
        ctx: &ProfileExecutionContext,
        channel: u64,
    ) -> Result<(), CoreError> {
        self.slot(ctx)?;
        for (_, sender) in self
            .direct_senders
            .iter_mut()
            .filter(|(k, _)| k.0 == ctx.profile_id)
        {
            sender.detach_channel(channel);
        }
        Ok(())
    }

    /// Start (or, after a dropped channel, resume) the direct fetch of one attachment: the request to send. The held
    /// bytes of an earlier attempt are kept in memory and the sender continues from them.
    pub fn direct_fetch_start(
        &mut self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        index: usize,
    ) -> Result<crate::direct::DirectFrame, crate::attach::AttachError> {
        use crate::attach::AttachError;
        let r = self.attachment_rec(ctx, message_id, index)?;
        if !r.locations.is_empty() {
            return Err(AttachError::NotFound); // a stored object: the ordinary fetch
        }
        let mut rid = [0u8; crate::direct::TRANSFER_ID_LEN];
        self.rng.fill_bytes(&mut rid);
        let key = (ctx.profile_id.clone(), message_id.to_string(), index);
        if !self.direct_fetches.contains_key(&key) {
            self.direct_fetches
                .insert(key.clone(), crate::direct::DirectFetch::new(&r, rid)?);
        }
        self.direct_fetches
            .get_mut(&key)
            .and_then(|f| f.request(rid))
            .ok_or(AttachError::NotFound)
    }

    /// One frame from the sender's channel for an attachment; the frames to send back (acks, errors).
    pub fn direct_fetch_handle(
        &mut self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        index: usize,
        frame: &crate::direct::DirectFrame,
    ) -> Result<Vec<crate::direct::DirectFrame>, crate::attach::AttachError> {
        self.direct_fetches
            .get_mut(&(ctx.profile_id.clone(), message_id.to_string(), index))
            .map(|f| f.handle(frame))
            .ok_or(crate::attach::AttachError::NotFound)
    }

    /// The verified ciphertext of a completed direct fetch, for the host to write to its local encrypted blob cache.
    /// `None` until every byte arrived and both digests held. Nothing is confirmed to the sender by reading it.
    pub fn direct_fetch_ciphertext(
        &self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        index: usize,
    ) -> Option<Vec<u8>> {
        self.direct_fetches
            .get(&(ctx.profile_id.clone(), message_id.to_string(), index))
            .and_then(|f| f.ciphertext().map(<[u8]>::to_vec))
    }

    /// The host reports the ciphertext is durably in its local encrypted blob cache (ADR-0194 section 2). Answers the
    /// receipt frame to send, if the sender's transfer already ended; a failed or unreported commit sends none, and a
    /// fetch that was opened and forgotten first sends none either (commit before `direct_fetch_open`).
    pub fn direct_fetch_committed(
        &mut self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        index: usize,
    ) -> Result<Vec<crate::direct::DirectFrame>, crate::attach::AttachError> {
        self.direct_fetches
            .get_mut(&(ctx.profile_id.clone(), message_id.to_string(), index))
            .map(|f| f.committed())
            .ok_or(crate::attach::AttachError::NotFound)
    }

    /// Where a direct fetch stands and how many contiguous bytes are held.
    pub fn direct_fetch_progress(
        &self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        index: usize,
    ) -> Option<(crate::direct::FetchState, u64)> {
        self.direct_fetches
            .get(&(ctx.profile_id.clone(), message_id.to_string(), index))
            .map(|f| (f.state(), f.held()))
    }

    /// Decrypt a completed direct fetch (digest checked before decryption) and forget it.
    pub fn direct_fetch_open(
        &mut self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        index: usize,
    ) -> Result<OpenedAttachment, crate::attach::AttachError> {
        let r = self.attachment_rec(ctx, message_id, index)?;
        let key = (ctx.profile_id.clone(), message_id.to_string(), index);
        let plaintext = self
            .direct_fetches
            .get(&key)
            .ok_or(crate::attach::AttachError::NotFound)?
            .open()?;
        self.direct_fetches.remove(&key);
        Ok(OpenedAttachment {
            plaintext,
            media_type: r.media_type,
            filename: r.filename,
            width: r.width,
            height: r.height,
            duration_ms: r.duration_ms,
        })
    }

    /// A transfer open right now shows as `Transferring` (memory only; the stored state is `Waiting`).
    fn overlay_transfers(
        &self,
        ctx: &ProfileExecutionContext,
        mut item: TimelineItem,
    ) -> TimelineItem {
        if let TimelineItem::Outgoing { attachments, .. } = &mut item {
            for a in attachments
                .iter_mut()
                .filter(|a| a.state == AttachmentState::WaitingForRecipient)
            {
                if self
                    .direct_senders
                    .get(&(ctx.profile_id.clone(), a.blob_id.clone()))
                    .is_some_and(|s| s.state() == crate::direct::OfferState::Transferring)
                {
                    a.state = AttachmentState::Transferring;
                }
            }
        }
        item
    }

    fn direct_offer_views(
        &self,
        ctx: &ProfileExecutionContext,
        st: &ProfileState,
    ) -> Vec<DirectOfferView> {
        let mut out: Vec<DirectOfferView> = st
            .app
            .direct_offers
            .iter()
            .map(|(id, o)| {
                let armed = self
                    .direct_senders
                    .get(&(ctx.profile_id.clone(), id.clone()));
                let size = st
                    .app
                    .relationships
                    .get(&o.conversation_id)
                    .and_then(|r| r.messages.iter().find(|m| m.id == o.message_id))
                    .and_then(|m| m.attachments.iter().find(|a| &a.blob_id == id))
                    .and_then(crate::flows::rec_ref)
                    .map_or(0, |r| r.plaintext_size);
                let live = o.status.is_live();
                DirectOfferView {
                    conversation_id: o.conversation_id.clone(),
                    message_id: o.message_id.clone(),
                    blob_id: id.clone(),
                    size,
                    state: match (o.status, armed.map(|s| s.state())) {
                        (DirectStatus::Waiting, Some(crate::direct::OfferState::Transferring)) => {
                            AttachmentState::Transferring
                        }
                        (DirectStatus::Waiting, _) => AttachmentState::WaitingForRecipient,
                        (DirectStatus::PeerClaim, _) => AttachmentState::PeerSaysReceived,
                        (DirectStatus::Confirmed, _) => AttachmentState::DeliveredLocally,
                        (DirectStatus::Unconfirmed, _) => AttachmentState::NotConfirmed,
                        _ => AttachmentState::NotOffered,
                    },
                    expires_at: o.expires_ms,
                    needs_file: live && armed.is_none(),
                }
            })
            .collect();
        out.sort_by_key(|v| (v.expires_at, v.blob_id.clone()));
        out
    }

    /// How many unused route offers Core holds.
    pub fn route_offers(&self) -> usize {
        self.offers.len()
    }

    /// The Home each unused route offer is at, so the adapter can top the pool up where it is thinnest.
    pub fn offer_homes(&self) -> Vec<String> {
        self.offers.iter().map(|o| o.relay_uri.clone()).collect()
    }

    // ------------------------------------------------------------------------------------------ profiles

    /// Open (or create, with no records) a profile from the records its encrypted store returned. Each open gets a
    /// fresh generation, so a context captured before a close/reopen is rejected as stale.
    pub fn open_profile(
        &mut self,
        profile_id: &str,
        records: &[Record],
    ) -> Result<ProfileExecutionContext, CoreError> {
        if profile_id.is_empty()
            || profile_id.len() > 128
            || profile_id.chars().any(char::is_control)
        {
            return Err(CoreError::Invalid("profile id"));
        }
        if self.staged.is_some() {
            return Err(CoreError::Busy);
        }
        let generation = format!("gen-{}-{}", self.boot, self.next_generation);
        let mut state = ProfileState::decode(generation.clone(), records)?;
        crate::state::prune_link_offers(&mut state.app, self.clock.now_ms());
        self.next_generation += 1;
        self.clear_profile_observations(profile_id);
        let committed = records
            .iter()
            .map(|r| (r.key.clone(), r.value.clone()))
            .collect();
        self.profiles.insert(
            profile_id.to_string(),
            Slot {
                state,
                committed,
                room_offers: vec![],
                pack_upload: Default::default(),
                pack_review: None,
                typing_ack: None,
                #[cfg(feature = "local-delivery")]
                lan_async_key: None,
                #[cfg(feature = "local-delivery")]
                lan_async_key_requests: Requester::default(),
            },
        );
        Ok(ProfileExecutionContext {
            profile_id: profile_id.to_string(),
            generation,
        })
    }

    /// Drop a profile's in-memory state (the host locks its vault). Pending outbox entries survive in the store.
    pub fn close_profile(&mut self, profile_id: &str) {
        if self
            .staged
            .as_ref()
            .is_some_and(|s| s.profile == profile_id)
        {
            self.staged = None;
        }
        self.profiles.remove(profile_id);
        self.group_engines.remove(profile_id);
        self.room_calls.remove(profile_id);
        self.clear_profile_observations(profile_id);
    }

    fn clear_profile_observations(&mut self, profile_id: &str) {
        self.room_controls
            .retain(|(profile, ..), _| profile != profile_id);
        self.lan_signal_guards.remove(profile_id);
        self.lan_rendezvous.remove(profile_id);
    }

    pub fn context_for(&self, profile_id: &str) -> Result<ProfileExecutionContext, CoreError> {
        let slot = self
            .profiles
            .get(profile_id)
            .ok_or(CoreError::ProfileAccess("unknown profile"))?;
        Ok(ProfileExecutionContext {
            profile_id: profile_id.to_string(),
            generation: slot.state.generation.clone(),
        })
    }

    fn slot(&self, ctx: &ProfileExecutionContext) -> Result<&Slot, CoreError> {
        let slot = self
            .profiles
            .get(&ctx.profile_id)
            .ok_or(CoreError::ProfileAccess("unknown profile"))?;
        if slot.state.generation != ctx.generation {
            return Err(CoreError::ProfileAccess("stale profile context"));
        }
        Ok(slot)
    }

    // ------------------------------------------------------------------------------------------ transactions

    fn txn<T>(
        &mut self,
        profile: &str,
        f: impl FnOnce(&mut Tx<'_, R>) -> Result<T, CoreError>,
    ) -> Result<(T, Option<Commit>), CoreError> {
        self.txn_inner(profile, f, false)
    }

    fn txn_inner<T>(
        &mut self,
        profile: &str,
        f: impl FnOnce(&mut Tx<'_, R>) -> Result<T, CoreError>,
        packs_only: bool,
    ) -> Result<(T, Option<Commit>), CoreError> {
        if self.staged.is_some() {
            return Err(CoreError::Busy);
        }
        let open: Vec<String> = self.profiles.keys().cloned().collect();
        let slot = self
            .profiles
            .get_mut(profile)
            .ok_or(CoreError::ProfileAccess("unknown profile"))?;
        let mut next = slot.state.clone();
        let (value, changed) = {
            let mut tx = Tx {
                st: &mut next,
                rng: &mut self.rng,
                now_ms: self.clock.now_ms(),
                calls_enabled: self.calls_enabled,
                expressive_enabled: self.expressive_enabled,
                changed: vec![],
                open_profiles: &open,
                offers: &mut self.offers,
                room_offers: &mut slot.room_offers,
                blob_limits: self.blob_limits,
                recovery_place: self.recovery_place.clone(),
            };
            let v = f(&mut tx)?;
            if !packs_only {
                tx.expire_controller_change();
                tx.maintain_recovery_record();
                tx.maintain_relays();
                tx.maintain_receipts();
                tx.maintain_seen();
                tx.maintain_synced();
                tx.maintain_calls();
            }
            (v, tx.changed)
        };
        let records = if packs_only {
            // The reference host applies writes individually. A pack-only transaction
            // changes exactly one record and cannot publish unrelated maintenance.
            let mut records = slot.committed.clone();
            next.encode_pack_record(&mut records)?;
            records
        } else {
            next.encode()?
        };
        let writes = diff(&slot.committed, &records);
        if writes.is_empty() {
            // Nothing durable changed (for example an idempotent retry): visible immediately, nothing to release.
            let slot = self
                .profiles
                .get_mut(profile)
                .ok_or(CoreError::ProfileAccess("unknown profile"))?;
            slot.state = next;
            return Ok((value, None));
        }
        let id = self.next_commit;
        self.next_commit += 1;
        self.staged = Some(Staged {
            id,
            profile: profile.to_string(),
            next,
            records,
            changed,
        });
        Ok((
            value,
            Some(Commit {
                id,
                profile_id: profile.to_string(),
                writes,
            }),
        ))
    }

    /// The host reports whether it made `commit_id` durable. On failure the staged change is discarded, so nothing
    /// derived from it (plaintext, outcomes, network effects) was ever released.
    pub fn finish_commit(&mut self, commit_id: u64, ok: bool) -> Result<Released, CoreError> {
        #[cfg(feature = "local-delivery")]
        let now_s = self.clock.now_ms() / 1000;
        match self.staged.take() {
            Some(s) if s.id == commit_id => {
                if !ok {
                    // the engine ran ahead of what the host kept: reload it from the committed snapshot
                    self.group_engines.remove(&s.profile);
                    return Ok(Released {
                        profile_id: s.profile,
                        changed_operations: vec![],
                    });
                }
                let slot = self
                    .profiles
                    .get_mut(&s.profile)
                    .ok_or(CoreError::ProfileAccess("profile closed during commit"))?;
                #[cfg(feature = "local-delivery")]
                if slot.state.device.as_ref().map(|d| d.device_id)
                    != s.next.device.as_ref().map(|d| d.device_id)
                {
                    slot.lan_async_key_requests = Requester::default();
                }
                #[cfg(feature = "local-delivery")]
                if let Some(responder) = slot.lan_async_key.as_mut() {
                    let device_id =
                        |state: &ProfileState| state.device.as_ref().map(|d| d.device_id);
                    if device_id(&slot.state) != device_id(&s.next) {
                        slot.lan_async_key = None;
                    } else {
                        // Build the live set only if there are issued capabilities to reconcile.
                        let mut active = None;
                        responder.retain_relationships(|contact| {
                            active
                                .get_or_insert_with(|| {
                                    s.next
                                        .app
                                        .relationships
                                        .values()
                                        .filter(|rel| lan_async_key_active(rel))
                                        .filter_map(lan_async_key_contact)
                                        .collect::<std::collections::BTreeSet<_>>()
                                })
                                .contains(contact)
                        });
                    }
                }
                slot.state = s.next;
                #[cfg(feature = "local-delivery")]
                {
                    if slot.lan_async_key.is_some() {
                        lan_responder_keep(slot, now_s);
                    } else if slot.state.app.lan_issued.as_ref().is_some_and(|t| {
                        slot.state
                            .device
                            .as_ref()
                            .map(|d| crate::crypto::hex(&d.device_id))
                            != Some(t.device_id.clone())
                    }) {
                        // Another device's table is void (ADR-0279); it is dropped at the next commit.
                        slot.state.app.lan_issued = None;
                    }
                }
                slot.committed = s.records;
                Ok(Released {
                    profile_id: s.profile,
                    changed_operations: s.changed,
                })
            }
            other => {
                self.staged = other;
                Err(CoreError::Invalid("unknown commit id"))
            }
        }
    }

    // ------------------------------------------------------------------------------------------ intents

    /// Dispatch resolves to a handle, never to success: success is whatever outcome Core later reports.
    pub fn dispatch(&mut self, intent: &Intent) -> Result<Step, CoreError> {
        let slot = self.slot(&intent.ctx)?;
        if intent.operation_id.is_empty() || intent.operation_id.len() > 128 {
            return Err(CoreError::Invalid("operation id"));
        }
        let handle = OperationHandle {
            operation_id: intent.operation_id.clone(),
            profile_id: intent.ctx.profile_id.clone(),
        };
        if let Some(existing) = slot.state.app.ops.get(&intent.operation_id) {
            if existing.kind != intent.body.kind() {
                return Err(CoreError::OperationIdConflict);
            }
            return Ok(Step {
                commit: None,
                handle: Some(handle),
            }); // exact retry: same logical operation
        }
        let (_, commit) = self.txn(&intent.ctx.profile_id, |tx| tx.apply_intent(intent))?;
        // These send into a group from Core's own group engine, which ran ahead of the cached one.
        if let IntentBody::SendExpressive {
            conversation_id, ..
        }
        | IntentBody::SendAttachments {
            conversation_id, ..
        }
        | IntentBody::SendMessageWithLinkPreview {
            conversation_id, ..
        }
        | IntentBody::ForwardMessage {
            conversation_id, ..
        } = &intent.body
            && self
                .slot(&intent.ctx)?
                .state
                .app
                .groups
                .contains_key(conversation_id)
        {
            self.group_engines.remove(&intent.ctx.profile_id);
        }
        Ok(Step {
            commit,
            handle: Some(handle),
        })
    }

    /// The expressive-media driver opts in per Core instance. Existing credentials keep their
    /// advertised capabilities until the normal account-control path reissues them.
    pub fn enable_expressive_media(&mut self) {
        self.expressive_enabled = true;
    }

    pub fn install_content_pack(
        &mut self,
        ctx: &ProfileExecutionContext,
        input: crate::expressive::Install<'_>,
    ) -> Result<(Result<(), crate::expressive::Error>, Option<Commit>), CoreError> {
        self.slot(ctx)?;
        self.txn_inner(
            &ctx.profile_id,
            |tx| {
                Ok(if tx.expressive_enabled {
                    tx.st.expressive_packs.install(input)
                } else {
                    Err("expressive_disabled")
                })
            },
            true,
        )
    }

    /// ADR-0474: adds a picture to "My stickers". The host stores the sealed bytes before it commits.
    pub fn add_sticker(
        &mut self,
        ctx: &ProfileExecutionContext,
        label: &str,
        webp: &[u8],
    ) -> Result<
        (
            Result<crate::expressive::NewSticker, crate::expressive::Error>,
            Option<Commit>,
        ),
        CoreError,
    > {
        self.slot(ctx)?;
        self.txn_inner(
            &ctx.profile_id,
            |tx| {
                Ok(if tx.expressive_enabled {
                    tx.st.expressive_packs.add_sticker(tx.rng, label, webp)
                } else {
                    Err("expressive_disabled")
                })
            },
            true,
        )
    }

    pub fn remove_sticker(
        &mut self,
        ctx: &ProfileExecutionContext,
        item_id: &str,
    ) -> Result<(Result<(), crate::expressive::Error>, Option<Commit>), CoreError> {
        self.slot(ctx)?;
        self.txn_inner(
            &ctx.profile_id,
            |tx| {
                Ok(if tx.expressive_enabled {
                    tx.st.expressive_packs.remove_sticker(item_id)
                } else {
                    Err("expressive_disabled")
                })
            },
            true,
        )
    }

    /// ADR-0478: keep one GIF on this device.
    pub fn save_gif(
        &mut self,
        ctx: &ProfileExecutionContext,
        title: &str,
        credit: &str,
        gif: &[u8],
    ) -> Result<
        (
            Result<crate::expressive::NewSticker, crate::expressive::Error>,
            Option<Commit>,
        ),
        CoreError,
    > {
        self.slot(ctx)?;
        self.txn_inner(
            &ctx.profile_id,
            |tx| {
                Ok(if tx.expressive_enabled {
                    tx.st.expressive_packs.save_gif(tx.rng, title, credit, gif)
                } else {
                    Err("expressive_disabled")
                })
            },
            true,
        )
    }

    pub fn remove_gif(
        &mut self,
        ctx: &ProfileExecutionContext,
        id: &str,
    ) -> Result<(Result<(), crate::expressive::Error>, Option<Commit>), CoreError> {
        self.slot(ctx)?;
        self.txn_inner(
            &ctx.profile_id,
            |tx| {
                Ok(if tx.expressive_enabled {
                    tx.st.expressive_packs.remove_gif(id)
                } else {
                    Err("expressive_disabled")
                })
            },
            true,
        )
    }

    pub fn saved_gifs(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<crate::expressive::SavedGifView>, CoreError> {
        let slot = self.slot(ctx)?;
        Ok(if self.expressive_enabled {
            slot.state.expressive_packs.saved_gifs()
        } else {
            Vec::new()
        })
    }

    pub fn open_saved_gif(
        &self,
        ctx: &ProfileExecutionContext,
        id: &str,
        ciphertext: &[u8],
    ) -> Result<Result<Vec<u8>, crate::expressive::Error>, CoreError> {
        let slot = self.slot(ctx)?;
        Ok(if self.expressive_enabled {
            slot.state.expressive_packs.open_gif(id, ciphertext)
        } else {
            Err("expressive_disabled")
        })
    }

    /// ADR-0474: the pack file of an unsigned pack, from the sealed bytes the host holds.
    pub fn export_pack_file(
        &self,
        ctx: &ProfileExecutionContext,
        pack: [u8; 32],
        cached: &[Vec<u8>],
    ) -> Result<Result<Vec<u8>, crate::expressive::Error>, CoreError> {
        let slot = self.slot(ctx)?;
        Ok(if self.expressive_enabled {
            slot.state.expressive_packs.export_file(pack, cached)
        } else {
            Err("expressive_disabled")
        })
    }

    /// Transport chunks only. Completing the upload validates the entire file without a store write.
    pub fn append_pack_file(
        &mut self,
        ctx: &ProfileExecutionContext,
        offset: usize,
        bytes: &[u8],
    ) -> Result<Result<(), crate::expressive::Error>, CoreError> {
        self.slot(ctx)?;
        if !self.expressive_enabled {
            return Ok(Err("expressive_disabled"));
        }
        let slot = self
            .profiles
            .get_mut(&ctx.profile_id)
            .expect("checked context");
        if offset == 0 {
            slot.pack_upload = Default::default();
        }
        if slot.pack_upload.len() != offset {
            return Ok(Err("pack_file_shape"));
        }
        if bytes.len() > crate::expressive::PACK_FILE_MAX.saturating_sub(offset) {
            slot.pack_upload = Default::default();
            return Ok(Err("size_limit"));
        }
        slot.pack_upload.extend_from_slice(bytes);
        Ok(Ok(()))
    }

    pub fn review_uploaded_pack_file(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Result<(u64, crate::expressive::PackPreview), crate::expressive::Error>, CoreError>
    {
        self.slot(ctx)?;
        let slot = self
            .profiles
            .get_mut(&ctx.profile_id)
            .expect("checked context");
        let bytes = std::mem::take(&mut slot.pack_upload);
        self.review_pack_file(ctx, &bytes)
    }

    pub fn review_pack_file(
        &mut self,
        ctx: &ProfileExecutionContext,
        bytes: &[u8],
    ) -> Result<Result<(u64, crate::expressive::PackPreview), crate::expressive::Error>, CoreError>
    {
        let slot = self.slot(ctx)?;
        if !self.expressive_enabled {
            return Ok(Err("expressive_disabled"));
        }
        let review = match slot.state.expressive_packs.review_file(bytes) {
            Ok(review) => review,
            Err(reason) => return Ok(Err(reason)),
        };
        let preview = review.preview.clone();
        let ticket = self.next_pack_review;
        self.next_pack_review += 1;
        self.profiles
            .get_mut(&ctx.profile_id)
            .expect("checked context")
            .pack_review = Some((ticket, review));
        Ok(Ok((ticket, preview)))
    }

    pub fn begin_pack_install(
        &mut self,
        ctx: &ProfileExecutionContext,
        ticket: u64,
        release_id: &str,
        control_digest: Option<&str>,
    ) -> Result<Result<usize, crate::expressive::Error>, CoreError> {
        self.slot(ctx)?;
        let slot = self
            .profiles
            .get_mut(&ctx.profile_id)
            .expect("checked context");
        let Some((id, review)) = &mut slot.pack_review else {
            return Ok(Err("confirmation_required"));
        };
        if *id != ticket {
            return Ok(Err("confirmation_required"));
        }
        Ok(review.begin(&slot.state.expressive_packs, release_id, control_digest))
    }

    /// Issue one validated digest and ciphertext for the host's profile-local cache write.
    #[allow(clippy::type_complexity)] // public signature; the nested result is the established API shape
    pub fn stage_pack_blob(
        &mut self,
        ctx: &ProfileExecutionContext,
        ticket: u64,
    ) -> Result<Result<([u8; 32], Vec<u8>), crate::expressive::Error>, CoreError> {
        self.slot(ctx)?;
        let slot = self
            .profiles
            .get_mut(&ctx.profile_id)
            .expect("checked context");
        Ok(match &mut slot.pack_review {
            Some((id, review)) if *id == ticket => review.stage(),
            _ => Err("confirmation_required"),
        })
    }

    /// Report success only after every issued cache write has succeeded. The active
    /// pack inventory changes at the existing one-record durability boundary.
    pub fn commit_pack_install(
        &mut self,
        ctx: &ProfileExecutionContext,
        ticket: u64,
    ) -> Result<(Result<(), crate::expressive::Error>, Option<Commit>), CoreError> {
        self.slot(ctx)?;
        let slot = self
            .profiles
            .get_mut(&ctx.profile_id)
            .expect("checked context");
        if !slot
            .pack_review
            .as_ref()
            .is_some_and(|(id, _)| *id == ticket)
        {
            return Ok((Err("confirmation_required"), None));
        }
        let (_, review) = slot.pack_review.take().expect("checked ticket");
        self.txn_inner(
            &ctx.profile_id,
            |tx| Ok(review.activate(&mut tx.st.expressive_packs)),
            true,
        )
    }

    /// The channels this profile writes (ADR-0365).
    #[cfg(feature = "publications")]
    pub fn channels(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<&std::collections::BTreeMap<String, crate::state::SecretHex>, CoreError> {
        Ok(&self.slot(ctx)?.state.app.channels)
    }

    /// One change to a channel. Its signed bytes are in the returned commit, so the host stores them before it uploads
    /// them. A refusing step must leave the map as it found it.
    #[cfg(feature = "publications")]
    pub fn channel_step<T>(
        &mut self,
        ctx: &ProfileExecutionContext,
        f: impl FnOnce(
            &mut std::collections::BTreeMap<String, crate::state::SecretHex>,
            &mut R,
            u64,
        ) -> T,
    ) -> Result<(T, Option<Commit>), CoreError> {
        self.slot(ctx)?;
        self.txn_inner(
            &ctx.profile_id,
            |tx| Ok(f(&mut tx.st.app.channels, tx.rng, tx.now_ms)),
            false,
        )
    }

    pub fn abort_pack_install(
        &mut self,
        ctx: &ProfileExecutionContext,
        ticket: Option<u64>,
    ) -> Result<(), CoreError> {
        self.slot(ctx)?;
        let slot = self
            .profiles
            .get_mut(&ctx.profile_id)
            .expect("checked context");
        if ticket.is_none() {
            slot.pack_upload = Default::default();
        }
        if slot
            .pack_review
            .as_ref()
            .is_some_and(|(id, _)| Some(*id) == ticket)
        {
            slot.pack_review = None;
        }
        Ok(())
    }

    pub fn pack_cache_digests(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<std::collections::BTreeSet<String>, CoreError> {
        let slot = self.slot(ctx)?;
        Ok(if self.expressive_enabled {
            slot.state.expressive_packs.cache_digests()
        } else {
            Default::default()
        })
    }

    pub fn pack_inventory_digest(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Option<String>, CoreError> {
        let slot = self.slot(ctx)?;
        Ok(slot
            .committed
            .get(crate::state::REC_EXPRESSIVE_PACKS)
            .map(|record| crate::crypto::hex(&crate::crypto::sha256(&[record]))))
    }

    pub fn open_cached_pack_asset(
        &self,
        ctx: &ProfileExecutionContext,
        pack: [u8; 32],
        release: [u8; 32],
        item: &str,
        ciphertext: &[u8],
    ) -> Option<(crate::expressive::Presentation, crate::expressive::Opened)> {
        if !self.expressive_enabled {
            return None;
        }
        let asset = self
            .slot(ctx)
            .ok()?
            .state
            .expressive_packs
            .cached_asset(pack, release, item)?;
        let opened =
            asset
                .open(ciphertext)
                .unwrap_or_else(|_| crate::expressive::Opened::Placeholder {
                    alt_text: asset.presentation.alt_text.clone(),
                });
        Some((asset.presentation, opened))
    }

    pub fn content_pack(
        &self,
        ctx: &ProfileExecutionContext,
        pack: [u8; 32],
    ) -> Result<Option<crate::expressive::PackView>, CoreError> {
        let slot = self.slot(ctx)?;
        Ok(slot.state.expressive_packs.view(pack))
    }

    pub fn expressive_media_available(&self) -> bool {
        self.expressive_enabled
    }

    pub fn preview_content_pack(
        &self,
        ctx: &ProfileExecutionContext,
        release: &[u8],
        control: Option<&[u8]>,
    ) -> Result<Result<crate::expressive::PackPreview, crate::expressive::Error>, CoreError> {
        let slot = self.slot(ctx)?;
        Ok(if self.expressive_enabled {
            slot.state.expressive_packs.preview(release, control)
        } else {
            Err("expressive_disabled")
        })
    }

    pub fn content_packs(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<(String, crate::expressive::PackView)>, CoreError> {
        let slot = self.slot(ctx)?;
        Ok(if self.expressive_enabled {
            slot.state.expressive_packs.list()
        } else {
            Vec::new()
        })
    }

    pub fn expressive_picker(
        &self,
        ctx: &ProfileExecutionContext,
        pack: [u8; 32],
    ) -> Result<Option<crate::expressive::PackPicker>, CoreError> {
        let slot = self.slot(ctx)?;
        Ok(if self.expressive_enabled {
            slot.state.expressive_packs.picker(pack)
        } else {
            None
        })
    }

    pub fn update_expressive_picker(
        &mut self,
        ctx: &ProfileExecutionContext,
        pack: [u8; 32],
        release: [u8; 32],
        item: &str,
        change: crate::expressive::PickerChange,
    ) -> Result<(Result<(), crate::expressive::Error>, Option<Commit>), CoreError> {
        self.slot(ctx)?;
        self.txn_inner(
            &ctx.profile_id,
            |tx| {
                Ok(if tx.expressive_enabled {
                    tx.st
                        .expressive_packs
                        .update_picker(pack, release, item, change)
                } else {
                    Err("expressive_disabled")
                })
            },
            true,
        )
    }

    /// Re-open the same digest-bound source after asynchronous decode. A replaced or
    /// deleted message cannot authorize a frame from the previous visible asset.
    pub fn check_expressive_decode(
        &self,
        ctx: &ProfileExecutionContext,
        message_id: &str,
        source: crate::expressive::Source<'_>,
        ciphertext: &[u8],
        observed: Option<&crate::expressive::DecodeFacts>,
    ) -> bool {
        let Some(observed) = observed else {
            return false;
        };
        let Ok(crate::expressive::Opened::Renderable {
            mut plaintext,
            facts,
        }) = self.open_expressive(ctx, message_id, source, ciphertext)
        else {
            return false;
        };
        use zeroize::Zeroize;
        plaintext.zeroize();
        facts.matches_decode(observed)
    }

    pub fn remove_content_pack(
        &mut self,
        ctx: &ProfileExecutionContext,
        pack: [u8; 32],
    ) -> Result<(Result<(), crate::expressive::Error>, Option<Commit>), CoreError> {
        self.slot(ctx)?;
        self.txn_inner(
            &ctx.profile_id,
            |tx| {
                Ok(if tx.expressive_enabled {
                    tx.st.expressive_packs.remove(pack)
                } else {
                    Err("expressive_disabled")
                })
            },
            true,
        )
    }

    pub fn evict_content_pack_blob(
        &mut self,
        ctx: &ProfileExecutionContext,
        pack: [u8; 32],
        blob: [u8; 32],
    ) -> Result<(Result<(), crate::expressive::Error>, Option<Commit>), CoreError> {
        self.slot(ctx)?;
        self.txn_inner(
            &ctx.profile_id,
            |tx| Ok(tx.st.expressive_packs.evict(pack, blob)),
            true,
        )
    }

    /// The media driver opts in per Core instance. The reference app does not enable it.
    pub fn enable_calls(&mut self) {
        self.calls_enabled = true;
    }

    /// Group calls (ADR-0293), off by default and in every release until the feature is complete. Only a test or an
    /// engineering host turns them on (the bridge's `init` option `groupCalls`, ADR-0300).
    pub fn enable_group_calls(&mut self) {
        self.group_calls_enabled = true;
    }

    /// Larger Rooms (ADR-0324): new Rooms start on profile 4 and this device admits up to 512 leaves instead of 256.
    /// Off by default and in every release until a phone has been measured at 512 leaves (ADR-0314). Rooms joined on
    /// profile 4 work either way; only what this device creates and admits changes.
    pub fn enable_large_rooms(&mut self) {
        self.large_rooms_enabled = true;
    }

    /// Media-key changes for the profile's group calls since the last take. Each key is handed over once.
    pub fn group_call_keys(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<crate::calls::group_call::MediaKey>, CoreError> {
        self.slot(ctx)?;
        Ok(self
            .room_calls
            .get_mut(&ctx.profile_id)
            .map(|c| c.take_keys())
            .unwrap_or_default())
    }

    /// The Room's calls, the one an app shows first (ADR-0383 decision 5): the call this device is in, then the one with
    /// the most people, then the one it has known longest. A CallID is its maker's choice and never decides.
    pub fn group_call_view(
        &self,
        ctx: &ProfileExecutionContext,
        conversation_id: &[u8],
    ) -> Vec<crate::calls::group_call::CallView> {
        let mut views = match self.room_calls.get(&ctx.profile_id) {
            Some(c) => c.view(conversation_id),
            None if self.group_calls_enabled => self
                .group_calls_reopened(&ctx.profile_id)
                .view(conversation_id),
            None => vec![],
        };
        if let Ok(slot) = self.slot(ctx) {
            for v in &mut views {
                v.accounts = slot
                    .state
                    .app
                    .group_call_accounts(conversation_id, &v.others);
                let own = slot
                    .state
                    .device
                    .as_ref()
                    .map(|d| crate::crypto::hex(&d.account_id))
                    .unwrap_or_default();
                v.contacts = slot.state.app.call_contacts(&own, &v.accounts);
            }
            views.sort_by_cached_key(|v| {
                let people: std::collections::BTreeSet<&String> =
                    v.accounts.iter().flatten().collect();
                (!v.joined, std::cmp::Reverse(people.len()))
            });
        }
        views
    }

    pub fn call_tick(&mut self, ctx: &ProfileExecutionContext) -> Result<Step, CoreError> {
        self.call_step(ctx, CallHostEvent::Tick)
    }

    pub fn call_media_state(
        &mut self,
        ctx: &ProfileExecutionContext,
        id: &str,
        state: crate::calls::MediaState,
    ) -> Result<Step, CoreError> {
        self.call_step(ctx, CallHostEvent::Media(id, state))
    }

    pub fn call_route_facts(
        &mut self,
        ctx: &ProfileExecutionContext,
        id: &str,
        route: crate::calls::CallRoute,
    ) -> Result<Step, CoreError> {
        self.call_step(ctx, CallHostEvent::Route(id, route))
    }

    fn call_step(
        &mut self,
        ctx: &ProfileExecutionContext,
        event: CallHostEvent<'_>,
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| {
            tx.maintain_calls();
            match event {
                CallHostEvent::Tick => {}
                CallHostEvent::Media(id, state) => tx.apply_media_state(id, state),
                CallHostEvent::Route(id, route) => tx.apply_call_route(id, route),
            }
            Ok(())
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    pub fn call_description(
        &self,
        ctx: &ProfileExecutionContext,
        id: &str,
        ice: bool,
    ) -> Result<Option<&crate::calls::CallDescription>, CoreError> {
        Ok(self
            .slot(ctx)?
            .state
            .calls
            .current
            .as_ref()
            .filter(|call| {
                call.is_live()
                    && call.view.call_session_id == id
                    && call
                        .view
                        .ring_deadline_ms
                        .is_none_or(|d| d > self.clock.now_ms())
            })
            .and_then(|call| {
                if ice {
                    call.ice.as_ref()
                } else {
                    call.description.as_ref()
                }
            }))
    }

    pub fn take_call_keys(
        &mut self,
        ctx: &ProfileExecutionContext,
        id: &str,
    ) -> Result<Option<crate::calls::InstallMediaKeys>, CoreError> {
        self.slot(ctx)?;
        if self.staged.is_some() {
            return Err(CoreError::Busy);
        }
        let state = &mut self
            .profiles
            .get_mut(&ctx.profile_id)
            .expect("validated profile")
            .state;
        Ok(state
            .calls
            .current
            .as_mut()
            .filter(|call| {
                call.view.state == crate::calls::CallState::Connecting
                    && call.view.call_session_id == id
            })
            .and_then(|call| call.keys.take()))
    }

    /// Durable work is re-listed after a restart. Transient call deposits are released only after
    /// the ratchet commit and live only for the owning boot and their sealed expiry.
    pub fn net_ops(&self, ctx: &ProfileExecutionContext) -> Result<Vec<NetOp>, CoreError> {
        let state = &self.slot(ctx)?.state;
        let now = self.clock.now_ms();
        let mut ops: Vec<_> = state
            .app
            .outbox
            .iter()
            .map(|e| NetOp {
                id: e.id,
                call: e.call.clone(),
            })
            .collect();
        // One signal in flight per leg (ADR-0228 s2): only the oldest deposit of a (call, device) is released.
        let mut busy = std::collections::HashSet::new();
        ops.extend(
            state
                .calls
                .deposits
                .iter()
                .filter(|e| {
                    busy.insert((e.call_id, e.device))
                        && state.calls.last_clock_ms.is_none_or(|last| now >= last)
                        && e.deadline_ms > now
                        && e.not_before_ms <= now
                        && crate::flows::eligible_call_device(state, &e.conversation, e.device)
                })
                .map(|e| NetOp {
                    id: e.id,
                    call: e.call.clone(),
                }),
        );
        Ok(ops)
    }

    pub fn net_result(
        &mut self,
        ctx: &ProfileExecutionContext,
        net_id: u64,
        result: NetResult,
    ) -> Result<Step, CoreError> {
        let app = &self.slot(ctx)?.state.app;
        if app.outbox.iter().any(|e| {
            e.id == net_id
                && matches!(&e.purpose, crate::state::Purpose::PutBlob { operation_id, .. } if app.room_uploads.contains_key(operation_id))
        }) {
            self.group_engines.remove(&ctx.profile_id);
        }
        let (_, commit) = self.txn(&ctx.profile_id, |tx| tx.net_result(net_id, result))?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// Mailboxes to poll, with the highest relay sequence already processed and committed.
    pub fn poll_targets(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<PollTarget>, CoreError> {
        let st = &self.slot(ctx)?.state;
        let now = self.clock.now_ms();
        let mut boxes: Vec<(&String, MailboxKind, Option<&String>)> = st
            .app
            .invites
            .values()
            .filter(|i| !i.revoked && !i.used && i.expires_at > now)
            // An introduction service belongs to whoever first issues a ticket on it, so until the first publication
            // is answered there is nothing to drain and the Home answers 401. A renewal has its own operation id.
            .filter(|i| {
                i.intro_service.is_none()
                    || !st.app.outbox.iter().any(|e| {
                        matches!(&e.purpose, Purpose::PutInvite { operation_id } if *operation_id == i.operation_id)
                    })
            })
            // A link's requests wait for minutes, not for the second (ADR-0373): that keeps it cheap for the Home. Last, because
            // asking counts as reading.
            .filter(|i| {
                i.group_link.is_none()
                    || self.link_polls.borrow_mut().due(&i.mailbox, now, LINK_POLL_MS)
            })
            .map(|i| {
                // An invite's requests wait at its introduction service; one made before they existed, in a mailbox.
                let kind = if i.intro_service.is_some() {
                    MailboxKind::Intro
                } else {
                    MailboxKind::Relay
                };
                (&i.mailbox, kind, None)
            })
            .collect();
        // Every route of every relationship that has not been closed: the published ones and those still draining.
        boxes.extend(
            st.app
                .relationships
                .values()
                .flat_map(|r| r.my_boxes.iter())
                .filter(|b| !b.closed)
                .map(|b| {
                    let uri = (!b.route.is_legacy()).then_some(&b.route.relay_uri);
                    (&b.mailbox, MailboxKind::Relay, uri)
                }),
        );
        let mut targets: Vec<PollTarget> = boxes
            .into_iter()
            .filter_map(|(m, kind, uri)| {
                Some(PollTarget {
                    mailbox: crate::crypto::unhex(m).ok()?,
                    after: st.app.cursors.get(m).copied().unwrap_or(0),
                    kind,
                    relay_uri: uri.cloned(),
                    capability: vec![],
                })
            })
            .collect();
        // A device-link ceremony's short-lived queues (D24), while it runs.
        targets.extend(crate::flows::ceremony_poll_targets(st, now));
        Ok(targets)
    }

    /// Relay items for one polled mailbox. Replays (sequence at or below the committed cursor) are ignored.
    pub fn inbound(
        &mut self,
        ctx: &ProfileExecutionContext,
        mailbox: &[u8],
        items: &[Inbound],
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let mailbox = crate::crypto::hex(mailbox);
        let items: Vec<(u64, Vec<u8>)> = items.iter().map(|i| (i.seq, i.bytes.clone())).collect();
        let (_, commit) = self.txn(&ctx.profile_id, |tx| tx.inbound(&mailbox, items))?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    // ------------------------------------------------------------------------------------------ recovery (controller side)

    /// Hand Core a `signed-RecoveryRequest` the host observed (transport is the host's: there is no Home endpoint yet).
    /// The first valid observation starts this verifier's own interval; see `flows::recovery_watch`.
    pub fn recovery_observe_request(
        &mut self,
        ctx: &ProfileExecutionContext,
        signed_request: &[u8],
        mono: &MonotonicSample,
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| {
            tx.observe_recovery_request(signed_request, mono)
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// Hand Core a `signed-RecoveryVeto` the host observed.
    pub fn recovery_observe_veto(
        &mut self,
        ctx: &ProfileExecutionContext,
        signed_veto: &[u8],
        mono: &MonotonicSample,
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| {
            tx.observe_recovery_veto(signed_veto, mono)
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// Hand Core the recovery-signed successor for the tracked request `request_id` (its digest, hex).
    pub fn recovery_observe_successor(
        &mut self,
        ctx: &ProfileExecutionContext,
        request_id: &str,
        bundle: &crate::recovery::SuccessorBundle,
        mono: &MonotonicSample,
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| {
            tx.observe_recovery_successor(request_id, bundle, mono)
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// The recovering device pushes a `RecoveryNotice` for `signed_request` to every active contact over the ordinary
    /// sealed 1:1 deposit (ADR-0190 3.1). Returns how many were queued; the caller repeats it on the resend schedule.
    pub fn recovery_send_notices(
        &mut self,
        ctx: &ProfileExecutionContext,
        signed_request: &[u8],
        successor: Option<&crate::recovery::SuccessorBundle>,
    ) -> Result<(usize, Step), CoreError> {
        self.slot(ctx)?;
        let (n, commit) = self.txn(&ctx.profile_id, |tx| {
            Ok(tx.send_recovery_notices(signed_request, successor))
        })?;
        Ok((
            n,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// Credit the host's durable monotonic reading to every pending request (call it regularly and at start), drop
    /// stale ones and apply a completion whose delay has run.
    pub fn recovery_tick(
        &mut self,
        ctx: &ProfileExecutionContext,
        mono: &MonotonicSample,
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| tx.recovery_tick(mono))?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// Send the device-enrollment notices that are due to the devices that have not acknowledged them (ADR-0193
    /// section 4). The host calls it at start and on its poll cycle; Core keeps no timer and commits only when a
    /// record changed.
    pub fn notice_tick(&mut self, ctx: &ProfileExecutionContext) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| {
            tx.owed_tick();
            // Before the preferences: a nickname names a chat the other device must hold first.
            tx.maintain_own_devices();
            tx.maintain_preferences();
            tx.recovery_kit_tick();
            // The sender's repeats of ceremony evidence are due by the clock, not by an inbound batch (ADR-0226 section 5).
            tx.run_evidence_repeats();
            Ok(())
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    pub fn pending_operations(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<Vec<PendingOperationView>, CoreError> {
        Ok(self
            .slot(ctx)?
            .state
            .app
            .ops
            .values()
            .map(|r| PendingOperationView {
                operation_id: r.operation_id.clone(),
                intent_kind: r.kind.clone(),
                outcome: r.outcome.clone(),
            })
            .collect())
    }

    pub fn outcome(
        &self,
        ctx: &ProfileExecutionContext,
        op: &str,
    ) -> Result<Option<OutcomeClass>, CoreError> {
        Ok(self
            .slot(ctx)?
            .state
            .app
            .ops
            .get(op)
            .map(|r| r.outcome.clone()))
    }

    /// TEST ONLY: the profile's app state as JSON, so scenario tests can assert on replay records and public keys.
    /// Compiled only with `test-loopback`, which cannot be combined with `production`.
    #[cfg(feature = "test-loopback")]
    pub fn debug_app_state(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<serde_json::Value, CoreError> {
        serde_json::to_value(&self.slot(ctx)?.state.app).map_err(|_| CoreError::Invalid("state"))
    }

    /// TEST ONLY: a `SignedEnvelope` over `body` signed as this profile's own control device under the control-state
    /// label of `kind`, so a test can make a service or bridge this account controls. Compiled only with `test-loopback`.
    #[cfg(feature = "test-loopback")]
    pub fn debug_sign_room_control(
        &self,
        ctx: &ProfileExecutionContext,
        kind: crate::room_control::ObjectKind,
        body: &[u8],
    ) -> Result<Vec<u8>, CoreError> {
        use crate::crypto::sig;
        let dev = self
            .slot(ctx)?
            .state
            .device
            .as_ref()
            .ok_or(CoreError::Invalid("no device"))?;
        let label = match kind {
            crate::room_control::ObjectKind::Service => crate::room_control::LBL_SERVICE_SIG,
            crate::room_control::ObjectKind::Bridge => crate::room_control::LBL_BRIDGE_SIG,
        };
        let sg = dev.signer.sign_with(
            &sig::ds_sig(
                label,
                crate::crypto::PROFILE_V1,
                sig::ROLE_CONTROLLER,
                &dev.device_id,
                body,
            ),
            [7; 32],
        );
        Ok(sig::envelope(
            body.to_vec(),
            vec![sig::signature_entry(
                &dev.device_id,
                crate::crypto::PROFILE_V1,
                sig::ROLE_CONTROLLER,
                sg,
            )],
        ))
    }

    /// TEST ONLY: a `SignedEnvelope` over `body` signed as this profile's own device (role `device`) under `label`, so a
    /// test can sign a Room record the way a member's client will.
    #[cfg(feature = "test-loopback")]
    pub fn debug_sign_device_record(
        &self,
        ctx: &ProfileExecutionContext,
        label: &str,
        body: &[u8],
    ) -> Result<Vec<u8>, CoreError> {
        use crate::crypto::sig;
        let dev = self
            .slot(ctx)?
            .state
            .device
            .as_ref()
            .ok_or(CoreError::Invalid("no device"))?;
        let sg = dev.signer.sign_with(
            &sig::ds_sig(
                label,
                crate::crypto::PROFILE_V1,
                sig::ROLE_DEVICE,
                &dev.device_id,
                body,
            ),
            [9; 32],
        );
        Ok(sig::envelope(
            body.to_vec(),
            vec![sig::signature_entry(
                &dev.device_id,
                crate::crypto::PROFILE_V1,
                sig::ROLE_DEVICE,
                sg,
            )],
        ))
    }

    /// TEST ONLY: this profile's account id (the identity a controller principal names).
    #[cfg(feature = "test-loopback")]
    pub fn debug_account_id(&self, ctx: &ProfileExecutionContext) -> Result<[u8; 32], CoreError> {
        Ok(self
            .slot(ctx)?
            .state
            .device
            .as_ref()
            .ok_or(CoreError::Invalid("no device"))?
            .account_id)
    }

    /// TEST ONLY: SHA-256 (hex) of the profile's device/session state (ratchets, prekeys, ledger). Lets a test prove
    /// that a rejected payload left the cryptographic state untouched. Compiled only with `test-loopback`.
    #[cfg(feature = "test-loopback")]
    pub fn debug_device_digest(&self, ctx: &ProfileExecutionContext) -> Result<String, CoreError> {
        let dev = self
            .slot(ctx)?
            .state
            .device
            .as_ref()
            .ok_or(CoreError::Invalid("no device"))?;
        let bytes = crate::crypto::cbor::encode(&dev.to_cbor());
        Ok(crate::crypto::hex(&crate::crypto::sha256(&[&bytes])))
    }

    /// TEST ONLY: hand a `KIND_ACS_UPDATE` payload (CBOR) to the head-update path of conversation `conversation_id`, as
    /// if a verified session had delivered it (see `Tx::debug_acs_update`).
    #[cfg(feature = "test-loopback")]
    pub fn debug_acs_update(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        payload: &[u8],
    ) -> Result<(bool, Step), CoreError> {
        self.slot(ctx)?;
        let (ok, commit) = self.txn(&ctx.profile_id, |tx| {
            tx.debug_acs_update(conversation_id, payload)
        })?;
        Ok((
            ok,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// TEST ONLY: change what this profile keeps, so that a test can play an app that does not follow the rules. Compiled
    /// only with `test-loopback`.
    #[cfg(feature = "test-loopback")]
    pub fn debug_change_app_state(
        &mut self,
        ctx: &ProfileExecutionContext,
        change: impl FnOnce(&mut crate::state::AppState),
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| {
            change(&mut tx.st.app);
            Ok(())
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// TEST ONLY: see `Tx::debug_link_messaging_device`.
    #[cfg(feature = "test-loopback")]
    pub fn debug_link_messaging_device(
        &mut self,
        ctx: &ProfileExecutionContext,
    ) -> Result<(String, Step), CoreError> {
        self.slot(ctx)?;
        let (id, commit) = self.txn(&ctx.profile_id, |tx| tx.debug_link_messaging_device())?;
        Ok((
            id,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// TEST ONLY: link a credential the test built (see `Tx::debug_link_credential`).
    #[cfg(feature = "test-loopback")]
    pub fn debug_link_credential(
        &mut self,
        ctx: &ProfileExecutionContext,
        credential_body: &[u8],
    ) -> Result<(String, Step), CoreError> {
        self.slot(ctx)?;
        let (id, commit) = self.txn(&ctx.profile_id, |tx| {
            tx.debug_link_credential(credential_body)
        })?;
        Ok((
            id,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// TEST ONLY: link credentials the test built as controllers (see `Tx::debug_link_controllers`).
    #[cfg(feature = "test-loopback")]
    pub fn debug_link_controllers(
        &mut self,
        ctx: &ProfileExecutionContext,
        credential_bodies: &[Vec<u8>],
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| {
            tx.debug_link_controllers(credential_bodies)
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// TEST ONLY: adopt the introduction of one of our own other devices (see `Tx::debug_adopt_sibling_intro`).
    #[cfg(feature = "test-loopback")]
    pub fn debug_adopt_sibling_intro(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        intro: &[u8],
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| {
            tx.debug_adopt_sibling_intro(conversation_id, intro)
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// TEST ONLY: send a payload to one of the account's other devices (see `Tx::debug_send_to_sibling`).
    #[cfg(feature = "test-loopback")]
    pub fn debug_send_to_sibling(
        &mut self,
        ctx: &ProfileExecutionContext,
        device: &str,
        payload: &[u8],
    ) -> Result<(bool, Step), CoreError> {
        self.slot(ctx)?;
        let (ok, commit) = self.txn(&ctx.profile_id, |tx| {
            Ok(tx.debug_send_to_sibling(device, payload))
        })?;
        Ok((
            ok,
            Step {
                commit,
                handle: None,
            },
        ))
    }

    /// TEST ONLY: a copy of the profile's 1:1 session states, so a test can put an older copy back (a restore from a
    /// backup, ADR-0120 K11) with [`Self::debug_set_sessions`].
    #[cfg(feature = "test-loopback")]
    pub fn debug_sessions(
        &self,
        ctx: &ProfileExecutionContext,
    ) -> Result<std::collections::BTreeMap<Vec<u8>, crate::crypto::store::Session>, CoreError> {
        Ok(self
            .slot(ctx)?
            .state
            .device
            .as_ref()
            .ok_or(CoreError::Invalid("no device"))?
            .sessions
            .clone())
    }

    /// TEST ONLY: replace the profile's 1:1 session states (an empty map plays a reinstall that kept the identity).
    #[cfg(feature = "test-loopback")]
    pub fn debug_set_sessions(
        &mut self,
        ctx: &ProfileExecutionContext,
        sessions: std::collections::BTreeMap<Vec<u8>, crate::crypto::store::Session>,
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| tx.debug_set_sessions(sessions))?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// TEST ONLY: deposit an arbitrary authenticated inner payload (see `Tx::debug_inject`).
    #[cfg(feature = "test-loopback")]
    pub fn debug_inject_payload(
        &mut self,
        ctx: &ProfileExecutionContext,
        conversation_id: &str,
        payload: &[u8],
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| {
            tx.debug_inject(conversation_id, payload)
        })?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    /// TEST ONLY: deposit arbitrary bytes under the authenticated call context.
    #[cfg(feature = "test-loopback")]
    pub fn debug_call_payload(
        &mut self,
        ctx: &ProfileExecutionContext,
        conv: &str,
        bytes: &[u8],
    ) -> Result<Step, CoreError> {
        self.slot(ctx)?;
        let (_, commit) = self.txn(&ctx.profile_id, |tx| tx.debug_call_payload(conv, bytes))?;
        Ok(Step {
            commit,
            handle: None,
        })
    }

    // ------------------------------------------------------------------------------------------ backup file (ADR-0184)

    /// The password-hashing settings and a fresh random salt for the next backup file. The host derives the key from
    /// the person's password with exactly these and hands it to [`Core::export_history`].
    pub fn backup_plan(&mut self) -> BackupPlan {
        let mut salt = [0u8; backup::SALT_LEN];
        self.rng.fill_bytes(&mut salt);
        BackupPlan {
            kdf: backup::default_kdf(),
            salt: salt.to_vec(),
        }
    }

    /// Seal the profile's history (never any key or authority; see `backup::collect`) into one backup file. Reads
    /// committed state only, so it never conflicts with an outstanding commit and changes nothing.
    pub fn export_history(
        &mut self,
        ctx: &ProfileExecutionContext,
        plan: &BackupPlan,
        key: &[u8],
    ) -> Result<Vec<u8>, CoreError> {
        let mut master: [u8; 32] = key
            .try_into()
            .map_err(|_| CoreError::Invalid("backup key"))?;
        let salt: [u8; backup::SALT_LEN] = plan
            .salt
            .as_slice()
            .try_into()
            .map_err(|_| CoreError::Invalid("backup salt"))?;
        let mut nonce = [0u8; backup::NONCE_LEN];
        self.rng.fill_bytes(&mut nonce);
        let out = (|| {
            let state = &self.slot(ctx)?.state;
            let mut archive = backup::collect(&state.app, self.clock.now_ms())?;
            archive.photo = state
                .device
                .as_ref()
                .zip(state.app.my_photo.clone())
                .map(|(d, photo)| (d.account_id, photo));
            let mut body = backup::encode_body(&archive);
            let file = backup::seal(&body, plan.kdf, &salt, &nonce, &master);
            body.zeroize();
            Ok(file?)
        })();
        master.zeroize();
        out.map_err(|e: BackupOrCore| e.0)
    }

    /// What the host needs to derive the key for a backup file. Needs no profile: any file can be looked at first.
    pub fn inspect_backup(file: &[u8]) -> Result<backup::BackupHeader, CoreError> {
        backup::inspect(file).map_err(CoreError::Backup)
    }

    /// Restore a backup file into the profile as read-only history. All or nothing: the whole file is authenticated and
    /// validated before anything is staged, and the staged result is one commit.
    pub fn import_history(
        &mut self,
        ctx: &ProfileExecutionContext,
        file: &[u8],
        key: &[u8],
    ) -> Result<(backup::ImportSummary, Option<Commit>), CoreError> {
        self.slot(ctx)?;
        let mut master: [u8; 32] = key
            .try_into()
            .map_err(|_| CoreError::Invalid("backup key"))?;
        let opened = backup::open(file, &master);
        master.zeroize();
        let mut body = opened.map_err(CoreError::Backup)?;
        let archive = backup::decode_body(&body);
        body.zeroize();
        let archive = archive.map_err(CoreError::Backup)?;
        let now = self.clock.now_ms();
        self.txn(&ctx.profile_id, |tx| {
            let had = tx.st.app.my_photo.as_ref().map(|p| p.seq);
            let account = tx.st.device.as_ref().map(|d| d.account_id);
            let summary = backup::apply_import(&mut tx.st.app, archive, account.as_ref(), now)
                .map_err(CoreError::Backup)?;
            let only_device = tx.st.device.as_ref().is_none_or(|d| {
                !d.peer_devices
                    .iter()
                    .any(|p| p.3 && p.1 == d.account_id && p.2 != d.device_id)
            });
            if only_device
                && let Some(p) = &mut tx.st.app.my_photo
                && had != Some(p.seq)
            {
                p.seq = p.seq.saturating_add(backup::PHOTO_RESTORE_STEP);
            }
            Ok(summary)
        })
    }

    // ------------------------------------------------------------------------------------------ queries

    /// Typed queries over committed state only. The result is the JSON of the matching platform-API view.
    pub fn query(&self, q: &Query) -> Result<serde_json::Value, CoreError> {
        let to = |v: &dyn erased::Ser| v.to_value();
        match q {
            Query::GetProfileList => {
                let list: Vec<ProfileSummary> = self
                    .profiles
                    .iter()
                    .map(|(id, s)| ProfileSummary {
                        id: id.clone(),
                        label: s.state.app.label.clone(),
                    })
                    .collect();
                Ok(to(&list))
            }
            _ => {
                let ctx = q.ctx().ok_or(CoreError::Invalid("query context"))?;
                let st = &self.slot(ctx)?.state;
                match q {
                    Query::GetConversationList { .. } => {
                        Ok(to(&conversation_list(st, self.clock.now_ms() / 1000)))
                    }
                    Query::GetRelationshipRestore { .. } => {
                        let now = self.clock.now_ms();
                        let contacts: Vec<_> = st
                            .app
                            .relationship_restore
                            .iter()
                            .flat_map(|r| &r.candidates)
                            .map(|(account, c)| {
                                let invite = st.app.reconnect_invite(c, now);
                                ReconnectContactView {
                                    account_id: account.clone(),
                                    label: c.label.clone(),
                                    invite_operation_id: invite.map(|i| i.operation_id.clone()),
                                    can_retry: invite.is_some_and(|i| i.used),
                                    invite: invite
                                        .filter(|i| {
                                            !i.used
                                                && st.app.ops.get(&i.operation_id).is_some_and(
                                                    |op| op.outcome == OutcomeClass::Committed,
                                                )
                                        })
                                        .map(|i| InviteView {
                                            operation_id: i.operation_id.clone(),
                                            link: i.link.clone(),
                                            expires_at: i.expires_at,
                                        }),
                                    conversation_id: st
                                        .app
                                        .relationships
                                        .values()
                                        .find(|r| {
                                            r.peer_account_id == *account
                                                && r.state == RelState::Active
                                                && !r.blocked
                                        })
                                        .map(|r| r.id.clone()),
                                }
                            })
                            .collect();
                        Ok(to(&contacts))
                    }
                    Query::PlanAttachment { size, .. } => Ok(to(&self.plan_attachment(*size))),
                    Query::GetCallView { .. } => {
                        let now = self.clock.now_ms();
                        Ok(to(&st
                            .calls
                            .current
                            .as_ref()
                            .map(|c| c.view_at(&st.calls.deposits, now))))
                    }
                    Query::GetCallNotices { .. } => Ok(to(&st.app.call_notices)),
                    Query::GetDirectOffers { .. } => Ok(to(&self.direct_offer_views(ctx, st))),
                    Query::GetConversationView {
                        conversation_id, ..
                    } => {
                        if !st.app.relationships.contains_key(conversation_id)
                            && let Some(r) = st.app.restored.get(conversation_id)
                        {
                            return Ok(to(&ConversationView {
                                summary: restored_summary(r),
                                own_account: None,
                                timeline: r
                                    .messages
                                    .iter()
                                    .map(|m| restored_item(m, false))
                                    .collect(),
                            }));
                        }
                        let rel = st
                            .app
                            .relationships
                            .get(conversation_id)
                            .filter(|r| !r.removed)
                            .ok_or(CoreError::NotFound("conversation"))?;
                        let me_hex = st
                            .device
                            .as_ref()
                            .map(|d| crate::crypto::hex(&d.account_id))
                            .unwrap_or_default();
                        let reads = st.app.tells_read();
                        Ok(to(&ConversationView {
                            summary: ConversationSummary {
                                agents: crate::flows::agent::chat_agents(
                                    st,
                                    rel,
                                    self.clock.now_ms(),
                                ),
                                ..summary(rel, &st.app, self.clock.now_ms() / 1000)
                            },
                            own_account: st
                                .device
                                .as_ref()
                                .filter(|_| {
                                    rel.state == RelState::Active && !rel.peer_account_id.is_empty()
                                })
                                .map(|d| crate::crypto::hex(&d.account_id)),
                            timeline: st
                                .app
                                .backup_messages(rel)
                                .into_iter()
                                .map(|m| restored_item(m, true))
                                .chain(
                                    st.app
                                        .relationship_history
                                        .get(conversation_id)
                                        .into_iter()
                                        .flat_map(|history| {
                                            history
                                                .iter()
                                                .filter(|m| {
                                                    !m.deleted
                                                        && crate::flows::live::status_until(m)
                                                            .is_none()
                                                })
                                                .map(|m| {
                                                    timeline_item(
                                                        m,
                                                        history,
                                                        &st.app.direct_offers,
                                                        true,
                                                        &me_hex,
                                                        reads,
                                                    )
                                                })
                                        }),
                                )
                                .chain(
                                    rel.messages
                                        .iter()
                                        .filter(|m| {
                                            !m.deleted
                                                && !m.lane
                                                && crate::flows::live::status_until(m).is_none()
                                        })
                                        .map(|m| {
                                            let mut item = timeline_item(
                                                m,
                                                &rel.messages,
                                                &st.app.direct_offers,
                                                false,
                                                &me_hex,
                                                reads,
                                            );
                                            if m.ext.is_some() {
                                                let now_s = self.clock.now_ms() / 1000;
                                                crate::flows::fill_card(
                                                    &mut item, m, &st.app, now_s,
                                                );
                                            }
                                            self.overlay_transfers(ctx, item)
                                        }),
                                )
                                .collect(),
                        }))
                    }
                    Query::GetEvidencePackage {
                        conversation_id,
                        message_ids,
                        include_disappearing,
                        ..
                    } => self.evidence_package(
                        ctx,
                        conversation_id,
                        message_ids,
                        *include_disappearing,
                        self.clock.now_ms(),
                        st.app.groups.contains_key(conversation_id),
                    ),
                    Query::GetIntroductions { .. } => {
                        let now_s = self.clock.now_ms() / 1000;
                        let list: Vec<IntroductionRequest> =
                            st.app
                                .intros
                                .values()
                                // The bootstrap key is the request's deadline: past it the request can no longer be answered.
                                .filter(|i| i.reply_key.expires_at > now_s)
                                .map(|i| IntroductionRequest {
                                    id: i.request_id.clone(),
                                    from: i.person_id.clone(),
                                    display_name: i.display_name.clone(),
                                    // A pending request has no binding by construction (ADR-0181 section 7).
                                    verification: VerificationCode::Unverified,
                                    via_address: st
                                        .app
                                        .invites
                                        .get(&i.invite_operation_id)
                                        .is_some_and(|r| r.address.is_some()),
                                    via_contact_card: st
                                        .app
                                        .invites
                                        .get(&i.invite_operation_id)
                                        .is_some_and(|r| r.card),
                                    // Shown only while that contact is still one.
                                    introduced_by: (i.introduced_by.as_deref())
                                        .and_then(|c| st.app.relationships.get(c))
                                        .filter(|r| !r.blocked && r.peer_closed_at.is_none())
                                        .map(|r| {
                                            r.nickname
                                                .clone()
                                                .unwrap_or_else(|| r.display_name.clone())
                                        }),
                                    blocked: i.blocked,
                                })
                                // A deleted contact who wrote again (ADR-0476) asks like anyone else.
                                .chain(st.app.relationships.values().filter(|r| r.asking()).map(
                                    |r| IntroductionRequest {
                                        id: r.id.clone(),
                                        from: r.person_id.clone(),
                                        display_name: r.display_name.clone(),
                                        verification: VerificationCode::Unverified,
                                        via_address: false,
                                        via_contact_card: false,
                                        introduced_by: None,
                                        blocked: false,
                                    },
                                ))
                                .collect();
                        Ok(to(&list))
                    }
                    Query::GetConfirmation { operation_id, .. } => {
                        let now = self.clock.now_ms();
                        let v = st
                            .app
                            .confirmations
                            .iter()
                            .find(|c| &c.operation_id == operation_id && c.expires_at > now)
                            .map(|c| ConfirmationView {
                                nonce: c.nonce.clone(),
                                expires_at: c.expires_at,
                            });
                        Ok(to(&v))
                    }
                    Query::GetIntroductionLoad { .. } => {
                        let l = &st.app.first_contact;
                        let now = self.clock.now_ms().max(l.high_water_ms);
                        let throttled =
                            l.dropped > 0 && l.last_drop_ms + crate::flows::HOUR_MS > now;
                        Ok(to(&IntroductionLoadView {
                            throttled,
                            dropped: if throttled { l.dropped } else { 0 },
                        }))
                    }
                    Query::GetRecoveryKey {
                        key_operation_id, ..
                    } => {
                        let v = st
                            .app
                            .recovery_key
                            .as_ref()
                            .filter(|k| &k.key_operation_id == key_operation_id)
                            .map(|k| RecoveryKeyView {
                                key_operation_id: k.key_operation_id.clone(),
                                groups: k.groups.iter().map(|group| group.to_string()).collect(),
                                sheet: k.sheet.as_deref().map(str::to_owned),
                                relationship_sheet: k
                                    .relationship_sheet
                                    .as_deref()
                                    .map(str::to_owned),
                                safety_confirmed: k.safety_confirmed,
                            });
                        Ok(to(&v))
                    }
                    Query::GetAddresses { .. } => Ok(to(&crate::flows::address_views(st))),
                    Query::GetContactSharing { .. } => Ok(to(&ContactSharingView {
                        enabled: st.app.share_contact,
                    })),
                    Query::GetConversationMailboxes {
                        conversation_ids, ..
                    } => Ok(to(&conversation_mailboxes(st, conversation_ids))),
                    Query::GetAddressLookup { operation_id, .. } => {
                        Ok(to(&crate::flows::lookup_view(st, operation_id)))
                    }
                    Query::CheckAddress { text, .. } => {
                        let v = match crate::discovery::parse_address(text) {
                            Ok(a) => AddressCheckView {
                                address: Some(a.canonical()),
                                error: None,
                            },
                            Err(e) => AddressCheckView {
                                address: None,
                                error: Some(e),
                            },
                        };
                        Ok(to(&v))
                    }
                    Query::GetInvite { operation_id, .. } => {
                        let v = st
                            .app
                            .invites
                            .get(operation_id)
                            .filter(|i| !i.revoked && !i.reusable())
                            .map(|i| InviteView {
                                operation_id: i.operation_id.clone(),
                                link: i.link.clone(),
                                expires_at: i.expires_at,
                            });
                        Ok(to(&v))
                    }
                    Query::GetHomeSummary { .. } => Ok(to(&self.home)),
                    Query::GetDevices { .. } => Ok(to(&devices_view(st, self.clock.now_ms()))),
                    Query::GetHistoryTransfer { .. } => Ok(crate::flows::history_view(st)
                        .map(|v| to(&v))
                        .unwrap_or(serde_json::Value::Null)),
                    Query::GetLinkRequest { operation_id, .. } => {
                        let now = self.clock.now_ms();
                        Ok(crate::flows::request_view(st, operation_id, now)
                            .map(|v| to(&v))
                            .unwrap_or(serde_json::Value::Null))
                    }
                    Query::GetLinkOffer { operation_id, .. } => {
                        let now = self.clock.now_ms();
                        Ok(crate::flows::offer_view(st, operation_id, now)
                            .map(|v| to(&v))
                            .unwrap_or(serde_json::Value::Null))
                    }
                    Query::GetRecoveryApprovalOffer { operation_id, .. } => {
                        let now = self.clock.now_ms();
                        Ok(crate::flows::approval_offer_view(st, operation_id, now)
                            .map(|v| to(&v))
                            .unwrap_or(serde_json::Value::Null))
                    }
                    Query::GetRecoveryStatus { .. } => {
                        Ok(to(&recovery_status(st, self.clock.now_ms())))
                    }
                    Query::GetPrivacyLevel { .. } => Ok(to(&st
                        .app
                        .privacy_level
                        .unwrap_or(crate::api::PrivacyPolicyLevel::Recommended))),
                    Query::GetReadReceipts { .. } => Ok(to(&st.app.read_receipts_view())),
                    Query::GetSeenMarks { .. } => Ok(to(&st.app.seen_marks_view())),
                    Query::GetSynced { .. } => Ok(to(&st.app.synced_view())),
                    Query::GetPresence { .. } => Ok(to(&st.app.presence_view())),
                    Query::GetAgents { .. } => {
                        let can_connect =
                            devices_view(st, self.clock.now_ms())
                                .devices
                                .iter()
                                .any(|d| {
                                    d.is_current
                                        && d.role == DeviceRole::Control
                                        && d.state == DeviceStateCode::Active
                                });
                        Ok(to(&crate::flows::agent::agents_view(
                            st,
                            self.clock.now_ms(),
                            can_connect,
                        )))
                    }
                    Query::GetPhoto {
                        conversation_id, ..
                    } => {
                        let held = match conversation_id {
                            Some(c) => st.app.peer_photos.get(c.as_str()).or_else(|| {
                                let conv = crate::crypto::unhex(c.as_str()).ok()?;
                                st.app.group_photo(&conv).map(|(_, p)| p)
                            }),
                            None => st.app.my_photo.as_ref(),
                        };
                        Ok(held
                            .and_then(crate::flows::photo::photo_data_url)
                            .map(serde_json::Value::String)
                            .unwrap_or(serde_json::Value::Null))
                    }
                    Query::GetProfileList => Err(CoreError::Invalid("unreachable")),
                }
            }
        }
    }
}

/// Lets the export closure use `?` on both `CoreError` and `BackupError`.
struct BackupOrCore(CoreError);
impl From<CoreError> for BackupOrCore {
    fn from(e: CoreError) -> Self {
        BackupOrCore(e)
    }
}
impl From<backup::BackupError> for BackupOrCore {
    fn from(e: backup::BackupError) -> Self {
        BackupOrCore(CoreError::Backup(e))
    }
}

mod erased {
    pub trait Ser {
        fn to_value(&self) -> serde_json::Value;
    }
    impl<T: serde::Serialize> Ser for T {
        fn to_value(&self) -> serde_json::Value {
            serde_json::to_value(self).unwrap_or(serde_json::Value::Null)
        }
    }
}

fn summary(r: &Relationship, app: &AppState, now_s: u64) -> ConversationSummary {
    let mut notices = vec![];
    if r.integrity_failures > 0 {
        notices.push(SecurityNotice {
            code: SecurityNoticeCode::IntegrityFailure,
            subject: Some(r.person_id.clone()),
        });
    }
    // ADR-0285 section 10: never a silent loss. A failure still waiting for the sender's re-send, and one that could
    // not be recovered, each show one line.
    if !r.reset.waiting.is_empty() {
        notices.push(SecurityNotice {
            code: SecurityNoticeCode::SessionReset,
            subject: Some(r.person_id.clone()),
        });
    }
    if r.reset.lost > 0 {
        notices.push(SecurityNotice {
            code: SecurityNoticeCode::MessageNotRecovered,
            subject: Some(r.person_id.clone()),
        });
    }
    if r.state == RelState::AcceptedUnbound {
        notices.push(SecurityNotice {
            code: SecurityNoticeCode::UnverifiedContact,
            subject: Some(r.person_id.clone()),
        });
    }
    let last_message_at = r
        .messages
        .iter()
        .rev()
        .find(|m| !m.lane && crate::flows::live::status_until(m).is_none())
        .map(|m| m.sent_at)
        .or_else(|| {
            app.relationship_history
                .get(&r.id)
                .and_then(|history| history.iter().rev().find(|m| !m.deleted))
                .map(|m| m.sent_at)
        })
        .or_else(|| {
            app.relationship_backups(r)
                .iter()
                .filter_map(|backup| backup.messages.last())
                .map(|m| m.sent_at)
                .max()
        });
    ConversationSummary {
        id: r.id.clone(),
        person_id: r.person_id.clone(),
        display_name: r.display_name.clone(),
        nickname: r.nickname.clone(),
        peer_account: (!r.peer_account_id.is_empty()).then(|| r.peer_account_id.clone()),
        allow_calls: (r.state == RelState::Active && !r.blocked && !r.peer_account_id.is_empty())
            .then(|| !app.calls_disabled.contains(&r.peer_account_id)),
        disappear_after_s: (r.state == RelState::Active && !r.blocked).then_some(r.disappear.secs),
        last_message_at,
        added_at: last_message_at.is_none().then_some(r.created_at),
        live_shares: r
            .messages
            .iter()
            .filter(|_| r.state == RelState::Active && !r.blocked)
            .filter_map(|m| {
                // The host drops the ones whose time has passed: only it knows what time it is shown.
                crate::flows::live::shared_here(m, 0).map(|until| LiveShareView {
                    message_id: m.id.clone(),
                    until: until.saturating_mul(1000),
                })
            })
            .collect(),
        statuses: r
            .messages
            .iter()
            .filter(|m| !m.deleted && !m.lane && !r.blocked)
            .filter_map(|m| {
                crate::flows::live::status_until(m).map(|until| StatusView {
                    message_id: m.id.clone(),
                    outgoing: m.outgoing,
                    text: m.text.clone(),
                    sent_at: m.sent_at,
                    // Sooner where the chat's own timer takes it first.
                    until: match m.social.expires_at_s {
                        0 => until,
                        at => at.min(until),
                    }
                    .saturating_mul(1000),
                })
            })
            .collect(),
        notices,
        peer_recovery: peer_recovery_view(r, app),
        relinked_from: r.relinked_from.clone(),
        closed: r.peer_closed_at.is_some(),
        blocked: r.blocked,
        lost: r.peer_closed_at.is_none() && peer_recovery_view(r, app).is_none() && r.lost(now_s),
        joined_by_invite: r.joined_by_invite,
        shareable_contact: r.state == RelState::Active
            && !r.blocked
            && crate::flows::held_card(app, &r.id).is_some(),
        agents: None,
        photo_tag: app
            .peer_photos
            .get(&r.id)
            .and_then(crate::flows::photo::photo_tag),
        relationship: match r.state {
            RelState::AwaitingAcceptance => RelationshipStateCode::AwaitingAcceptance,
            RelState::AcceptedUnbound => RelationshipStateCode::AcceptedUnbound,
            RelState::Establishing => RelationshipStateCode::Establishing,
            RelState::Active | RelState::OwnDevices => RelationshipStateCode::Active,
        },
    }
}

/// The tracked recovery to show for a relationship: the live one, else the latest that ended.
fn peer_recovery_view(r: &Relationship, app: &AppState) -> Option<PeerRecoveryView> {
    let rec = r
        .peer_recovery
        .iter()
        .rev()
        .find(|x| x.is_live())
        .or_else(|| r.peer_recovery.last())?;
    let policy = crate::crypto::unhex(&rec.policy)
        .ok()
        .and_then(|b| crate::recovery::RecoveryPolicy::from_body(&b).ok())?;
    const DAY_MS: u64 = 86_400_000;
    let confirm = !matches!(
        app.privacy_level,
        None | Some(PrivacyPolicyLevel::Recommended)
    );
    // A wall-assisted wait (ADR-0313) counts its wall credit here too; acceptance still waits for the board check and,
    // with a Beacon of its own, for that Beacon's clock (ADR-0449).
    let wall = if !rec.wall.homes.is_empty() {
        rec.wall.credited_ms
    } else {
        0
    };
    let left_ms =
        (policy.delay_seconds * 1000).saturating_sub(rec.obs.credited_ms.saturating_add(wall));
    Some(PeerRecoveryView {
        request_id: rec.obs.digest.clone(),
        state: rec.state,
        days_left: left_ms.div_ceil(DAY_MS),
        can_decline: rec.is_live(),
        needs_confirm: confirm
            && rec.state == crate::state::PeerRecoveryState::Ready
            && rec.decision != Some(crate::state::PeerDecision::Confirmed),
        notify_on_completion: policy.notify_contacts_on_completion,
    })
}

/// The quoted block of a reply: the original is looked up in this conversation only, so a reply never reveals anything
/// from elsewhere, and a missing or deleted original shows as unavailable with no text kept.
fn reply_view(m: &Msg, all: &[Msg]) -> Option<ReplyView> {
    let target = m.social.reply_to.as_deref()?;
    let id = format!("msg-{target}");
    Some(
        match all
            .iter()
            .find(|o| o.id == id && !o.lane && !o.deleted && o.id != m.id)
        {
            Some(o) => ReplyView {
                message_id: id,
                available: true,
                outgoing: o.outgoing,
                // Without markers or hidden words: cutting the typed text could cut a marker off and show them.
                preview: crate::markup::preview(&o.text)
                    .chars()
                    .take(REPLY_PREVIEW_CHARS)
                    .collect(),
                has_attachment: !o.attachments.is_empty(),
            },
            None => ReplyView {
                message_id: id,
                available: false,
                outgoing: false,
                preview: String::new(),
                has_attachment: false,
            },
        },
    )
}

/// The mentions of a message as shown (ADR-0199); none for a deleted message.
fn mention_views(m: &Msg, me_account: &str) -> Vec<MentionView> {
    if m.deleted {
        return vec![];
    }
    m.social
        .mentions
        .iter()
        .map(|x| MentionView {
            start: x.start,
            end: x.end,
            account_id: x.account.clone(),
            me: x.account == me_account,
        })
        .collect()
}

/// The timer a shown message implies (ADR-0318 rule 3). A message stored before the timer was kept falls back to its
/// deletion time less its send time, snapped the same way; that can only be shorter if a receipt-time bound cut it.
fn timer_view(m: &Msg) -> Option<u64> {
    if m.social.timer_s > 0 {
        return Some(m.social.timer_s);
    }
    (m.social.expires_at_s > 0)
        .then(|| crate::flows::snap_timer(m.social.expires_at_s.saturating_sub(m.sent_at / 1000)))
}

fn timeline_item(
    m: &Msg,
    all: &[Msg],
    offers: &BTreeMap<Hex, DirectOfferRec>,
    read_only: bool,
    me_account: &str,
    reads: bool,
) -> TimelineItem {
    let delivery = if reads && m.social.read && m.delivery == DeliveryState::Delivered {
        DeliveryState::Read
    } else {
        m.delivery.clone()
    };
    let at = |ms: u64| (ms > 0).then_some(ms);
    let delivered_at = at(m.social.delivered_at_ms);
    let read_at = (delivery == DeliveryState::Read)
        .then(|| at(m.social.read_at_ms))
        .flatten();
    let reply = reply_view(m, all);
    let mentions = mention_views(m, me_account);
    let reactions = crate::flows::reaction_views(m);
    let edited = m.social.edited;
    let by_agent = m.social.agent == 1;
    let timer_s = timer_view(m);
    // View once (ADR-0400): the sender is shown no file; the receiver is shown it until it is opened.
    let once = m.social.view_once.map(|media| ViewOnceView {
        media,
        opened: !m.outgoing && m.attachments.is_empty(),
    });
    let files = if once.is_some() && m.outgoing {
        vec![]
    } else {
        crate::flows::attachment_views(m, offers)
    };
    match (&m.operation_id, m.outgoing) {
        (Some(op), true) => TimelineItem::Outgoing {
            message_id: m.id.clone(),
            operation_id: op.clone(),
            text: m.text.clone(),
            sent_at: m.sent_at,
            retention: m.social.retention,
            expires_at: (m.social.expires_at_s > 0)
                .then(|| m.social.expires_at_s.saturating_mul(1000)),
            timer_s,
            delivery,
            delivered_at,
            read_at,
            attachments: files,
            presentation: crate::flows::presentation(m),
            view_once: once,
            reply,
            reactions,
            edited,
            mentions,
            lists: m.social.lists.clone(),
            read_only,
            from_backup: false,
            by_agent,
        },
        // A message our own other device sent (self-sync): ours, with no operation on this device behind it.
        (None, true) => TimelineItem::Outgoing {
            message_id: m.id.clone(),
            operation_id: format!("synced:{}", m.id),
            text: m.text.clone(),
            sent_at: m.sent_at,
            retention: m.social.retention,
            expires_at: (m.social.expires_at_s > 0)
                .then(|| m.social.expires_at_s.saturating_mul(1000)),
            timer_s,
            delivery,
            delivered_at,
            read_at,
            attachments: files,
            presentation: crate::flows::presentation(m),
            view_once: once,
            reply,
            reactions,
            edited,
            mentions,
            lists: m.social.lists.clone(),
            read_only,
            from_backup: false,
            by_agent,
        },
        _ => TimelineItem::Incoming {
            message_id: m.id.clone(),
            text: m.text.clone(),
            sent_at: m.sent_at,
            retention: m.social.retention,
            expires_at: (m.social.expires_at_s > 0)
                .then(|| m.social.expires_at_s.saturating_mul(1000)),
            timer_s,
            attachments: files,
            presentation: crate::flows::presentation(m),
            view_once: once,
            reply,
            reactions,
            edited,
            mentions,
            lists: m.social.lists.clone(),
            read_only,
            from_backup: false,
            by_agent,
        },
    }
}

fn restored_summary(r: &RestoredChat) -> ConversationSummary {
    ConversationSummary {
        id: r.id.clone(),
        person_id: format!("restored:{}", r.id),
        display_name: r.display_name.clone(),
        nickname: r.nickname.clone(),
        allow_calls: None,
        disappear_after_s: None,
        last_message_at: r.messages.last().map(|m| m.sent_at),
        added_at: r.messages.is_empty().then_some(r.created_at),
        live_shares: vec![],
        statuses: vec![],
        notices: vec![],
        peer_account: None,
        peer_recovery: None,
        relinked_from: None,
        closed: false,
        blocked: false,
        lost: false,
        joined_by_invite: false,
        shareable_contact: false,
        photo_tag: None,
        agents: None,
        relationship: RelationshipStateCode::Restored,
    }
}

/// A restored message has no operation behind it. Outgoing ones keep their old state as far as it is still true: an
/// attempt that never left the old device is shown as not sent, since nothing will ever retry it.
fn restored_item(m: &RestoredMsg, in_live_thread: bool) -> TimelineItem {
    let message_id = if in_live_thread {
        format!("restored:{}", m.id)
    } else {
        m.id.clone()
    };
    if m.outgoing {
        TimelineItem::Outgoing {
            message_id,
            operation_id: format!("restored:{}", m.id),
            text: m.text.clone(),
            sent_at: m.sent_at,
            retention: None,
            expires_at: None,
            timer_s: None,
            delivery: match m.delivery {
                1 => DeliveryState::Sent,
                2 => DeliveryState::Delivered,
                _ => DeliveryState::Rejected {
                    reason: RejectReason::Unavailable,
                },
            },
            delivered_at: None,
            read_at: None,
            attachments: vec![],
            presentation: None,
            view_once: None,
            reply: None,
            reactions: vec![],
            edited: false,
            mentions: vec![],
            lists: vec![],
            read_only: true,
            from_backup: true,
            by_agent: false,
        }
    } else {
        TimelineItem::Incoming {
            message_id,
            text: m.text.clone(),
            sent_at: m.sent_at,
            retention: None,
            expires_at: None,
            timer_s: None,
            attachments: vec![],
            presentation: None,
            view_once: None,
            reply: None,
            reactions: vec![],
            edited: false,
            mentions: vec![],
            lists: vec![],
            read_only: true,
            from_backup: true,
            by_agent: false,
        }
    }
}

fn conversation_list(st: &ProfileState, now_s: u64) -> Vec<ConversationSummary> {
    // (last activity, summary): live conversations and restored history are listed together, newest first.
    let mut v: Vec<(u64, ConversationSummary)> = st
        .app
        .relationships
        .values()
        .filter(|r| r.state != RelState::OwnDevices && !r.removed) // never a chat (ADR-0378), or deleted (ADR-0476)
        .map(|r| {
            let view = summary(r, &st.app, now_s);
            (view.last_message_at.or(view.added_at).unwrap_or(0), view)
        })
        .collect();
    let attached_backups: std::collections::BTreeSet<_> = st
        .app
        .relationships
        .values()
        .flat_map(|r| st.app.relationship_backups(r))
        .map(|old| &old.id)
        .collect();
    v.extend(
        st.app
            .restored
            .values()
            .filter(|r| {
                !st.app.relationships.contains_key(&r.id) && !attached_backups.contains(&r.id)
            })
            .map(|r| {
                (
                    r.messages.last().map(|m| m.sent_at).unwrap_or(r.created_at),
                    restored_summary(r),
                )
            }),
    );
    v.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.id.cmp(&b.1.id)));
    v.into_iter().map(|(_, s)| s).collect()
}

/// ADR-0311: every mailbox this install still polls for the given chats, sorted and without repeats. A one-to-one chat
/// gives its relationship mailboxes; a Room gives the dedicated queues of this device's routes for it (ADR-0311
/// amendment, Room mute), never the relationship mailboxes its Welcome or lane events travelled on.
fn conversation_mailboxes(st: &ProfileState, ids: &[ConversationId]) -> Vec<Hex> {
    let mut out = std::collections::BTreeSet::new();
    for id in ids.iter().take(1024) {
        let Some(r) = st.app.relationships.get(id) else {
            out.extend(st.app.group_carriage.room_mailboxes(id).map(str::to_owned));
            continue;
        };
        if !r.my_mailbox.is_empty() {
            out.insert(r.my_mailbox.clone());
        }
        for b in r.my_boxes.iter().filter(|b| !b.closed) {
            out.insert(b.mailbox.clone());
        }
    }
    out.into_iter().collect()
}

fn devices_view(st: &ProfileState, now_ms: u64) -> DevicesView {
    let head = (|| {
        let chain: Vec<Vec<u8>> = st
            .app
            .acs_chain
            .iter()
            .map(|c| crate::crypto::unhex(c).ok())
            .collect::<Option<_>>()?;
        let creds: Vec<Vec<u8>> = st
            .app
            .acs_credentials
            .iter()
            .map(|c| crate::crypto::unhex(c).ok())
            .collect::<Option<_>>()?;
        st.app.verify_own_chain(&chain, &creds)
    })();
    let (Some(head), Some(me)) = (head, st.device.as_ref().map(|d| d.device_id)) else {
        return DevicesView {
            control_state: AccountControlStateCode::Normal,
            devices: vec![],
            link_requests: crate::flows::pending_requests(st, now_ms),
            notices: crate::flows::notice_views(st, now_ms),
            strict_notice: st.app.link_strict_notice,
            controller_change: None,
            can_join_controller_change: false,
            recovery_key_replacement_needed: false,
            new_code_before_main_device: false,
            account_id: None,
            can_close_identity: false,
        };
    };
    use crate::control::{Action, PlanError, plan};
    let forked = !st.app.acs_forks.is_empty();
    let me_active = !forked && head.control.contains(&me) && !head.quarantined.contains(&me);
    let voting = head.control.difference(&head.quarantined).count();
    let frozen = crate::control::safety_frozen(&head);
    let summary = |id: &[u8; 16], role: DeviceRole, state: DeviceStateCode| {
        let hexid = crate::crypto::hex(id);
        let meta = st.app.device_meta.get(&hexid);
        let is_current = *id == me;
        let mut actions = vec![];
        let mut cautions = vec![DeviceCautionCode::HistorySyncUnavailable];
        // ADR-0193 section 10: owed and unacknowledged notices are read from Core, never composed by the UI.
        let owed: Vec<&crate::state::OwedNotice> = st
            .app
            .owed_notices
            .iter()
            .filter(|o| o.sibling_device_id == hexid)
            .collect();
        let never_set_up = st.app.link_offers.values().any(|o| {
            o.approval_undelivered && o.request.as_ref().is_some_and(|r| r.device_id == hexid)
        });
        let notice_state = if never_set_up {
            DeviceNoticeState::NotSetUp
        } else if owed
            .iter()
            .any(|o| o.state != crate::state::OwedState::Held)
        {
            DeviceNoticeState::Owed
        } else if owed.is_empty() {
            DeviceNoticeState::Told
        } else {
            DeviceNoticeState::Held
        };
        let last_attempt_at = owed
            .iter()
            .map(|o| o.last_attempt_at)
            .filter(|t| *t > 0)
            .max();
        if notice_state == DeviceNoticeState::Owed && me_active {
            actions.push(DeviceActionCode::RetryNotice);
        }
        if is_current && role == DeviceRole::Control && voting == 1 {
            cautions.push(DeviceCautionCode::LastVotingController);
        }
        if me_active && !is_current && !frozen && state != DeviceStateCode::Revoked {
            if role == DeviceRole::Control && state == DeviceStateCode::Active {
                match plan(&head, &me, Action::Suspend, id) {
                    Ok(_) => actions.push(DeviceActionCode::Suspend),
                    Err(PlanError::WouldFreeze) => {
                        cautions.push(DeviceCautionCode::SuspendWouldFreeze)
                    }
                    Err(_) => {}
                }
            }
            match plan(&head, &me, Action::Revoke, id) {
                Ok(_) => actions.push(DeviceActionCode::Revoke),
                Err(PlanError::NeedsOtherSigners)
                    if voting == 2
                        && role == DeviceRole::Control
                        && state == DeviceStateCode::Active =>
                {
                    actions.push(DeviceActionCode::RevokeWithApproval);
                }
                _ => {}
            }
            if role == DeviceRole::Messaging && plan(&head, &me, Action::Promote, id).is_ok() {
                actions.push(DeviceActionCode::Promote);
            }
        }
        DeviceSummary {
            id: hexid,
            label: meta
                .map(|m| m.label.clone())
                .unwrap_or_else(|| "Linked device".into()),
            role,
            state,
            is_current,
            enrolled_at: meta.map(|m| m.enrolled_at).unwrap_or(st.app.created_at),
            last_seen: if is_current {
                LastSeenClass::Now
            } else {
                LastSeenClass::Never
            },
            actions,
            cautions,
            notice_state,
            last_attempt_at,
        }
    };
    let mut devices = vec![];
    for id in &head.control {
        let state = if head.quarantined.contains(id) {
            DeviceStateCode::Quarantined
        } else {
            DeviceStateCode::Active
        };
        devices.push(summary(id, DeviceRole::Control, state));
    }
    for id in head.messaging.difference(&head.control) {
        devices.push(summary(id, DeviceRole::Messaging, DeviceStateCode::Active));
    }
    for id in &head.revoked {
        devices.push(summary(id, DeviceRole::Messaging, DeviceStateCode::Revoked));
    }
    DevicesView {
        control_state: if forked {
            AccountControlStateCode::ForkDetected
        } else if frozen {
            AccountControlStateCode::SafetyFreeze
        } else {
            AccountControlStateCode::Normal
        },
        devices,
        link_requests: crate::flows::pending_requests(st, now_ms),
        notices: crate::flows::notice_views(st, now_ms),
        strict_notice: st.app.link_strict_notice,
        controller_change: crate::flows::controller_change::view(st, &head, now_ms),
        recovery_key_replacement_needed: me_active
            && !frozen
            && st.app.recovery_writer.paused_for_exclusion,
        new_code_before_main_device: me_active
            && !frozen
            && st.app.new_code_before_main_device(now_ms),
        account_id: Some(crate::crypto::hex(&head.account_id)),
        can_close_identity: me_active
            && !frozen
            && st.app.retirement.is_none()
            && crate::retire::authorized(&head, &std::collections::BTreeSet::from([me])),
        can_join_controller_change: !forked
            && !frozen
            && head
                .control
                .iter()
                .any(|d| *d != me && !head.quarantined.contains(d))
            && (head.messaging.contains(&me) || me_active),
    }
}

/// `on` only when the recovery key is confirmed stored AND the policy body Core keeps hashes to the commitment in the
/// head AccountControlState (RECOVERY_AND_BACKUP_POLICY.md section 1); anything else, including a profile made before
/// policies existed, is `pending`.
fn recovery_status(st: &ProfileState, now_ms: u64) -> RecoveryStatusView {
    let policy = st
        .app
        .recovery_policy
        .as_deref()
        .and_then(|h| crate::crypto::unhex(h).ok())
        .and_then(|b| crate::recovery::RecoveryPolicy::from_body(&b).ok());
    let head = (|| {
        let unhex_all = |v: &[String]| -> Option<Vec<Vec<u8>>> {
            v.iter().map(|c| crate::crypto::unhex(c).ok()).collect()
        };
        st.app.verify_own_chain(
            &unhex_all(&st.app.acs_chain)?,
            &unhex_all(&st.app.acs_credentials)?,
        )
    })();
    let committed = match (&policy, &head) {
        (Some(p), Some(h)) => {
            h.recovery_commitment == Some(p.hash())
                && p.state == crate::recovery::STATE_ON
                && p.recovery_key().is_some()
        }
        _ => false,
    };
    let on = committed && st.app.recovery_key_saved;
    let scopes = match &policy {
        Some(p) if committed => {
            let mut v = vec![RecoveryScope::Identity];
            if p.recovers.contains(&crate::recovery::TARGET_HISTORY) {
                v.push(RecoveryScope::History);
            }
            if p.recovers
                .contains(&crate::recovery::TARGET_PROVIDER_METADATA)
                || p.recovers.contains(&crate::recovery::TARGET_RELATIONSHIPS)
            {
                v.push(RecoveryScope::Provider);
            }
            v
        }
        _ => vec![RecoveryScope::Identity],
    };
    RecoveryStatusView {
        policy: if on {
            RecoveryPolicyState::On
        } else {
            RecoveryPolicyState::Pending
        },
        custodians: if st.app.recovery_key_saved {
            vec![RecoveryCustodianView {
                code: RecoveryCustodianCode::RecoveryKey,
                distribution_bound: false,
            }]
        } else {
            vec![]
        },
        scopes,
        activation_delay_ms: match &policy {
            Some(p) if committed => p.delay_seconds * 1000,
            _ => crate::recovery::DEFAULT_DELAY_SECONDS * 1000,
        },
        recovery_key_saved: st.app.recovery_key_saved,
        requests: crate::flows::request_views(
            &st.app,
            now_ms,
            match (&head, &policy) {
                (Some(h), Some(p)) if committed => Some((h, p)),
                _ => None,
            },
            st.device.as_ref().map(|d| d.device_id),
        ),
        recovering: st.app.recovery_join.as_ref().map(|j| RecoveringView {
            home: j.home.clone(),
            stage: j.stage,
            restricted: true,
            evidence: j.evidence,
            attempt: j.terminal.or_else(|| j.attempt.as_ref().map(|a| a.state)),
            cancelled_attempt_id: (j.terminal == Some(crate::state::AttemptState::Cancelled))
                .then(|| j.operation_id.clone()),
            floor_cleanup_pending: j.cancelled_floors.is_some(),
            veto_check_incomplete: j.attempt.as_ref().is_some_and(|a| a.veto_page_full),
            retry_from_verified_head: j
                .attempt
                .as_ref()
                .is_some_and(crate::state::OwnerAttemptRec::can_retry_from_verified_head),
            approval: j
                .attempt
                .as_ref()
                .and_then(|a| crate::flows::approval_join_view(a, now_ms)),
            contact_list: j.contact_list_state(),
            remaining_ms: j
                .attempt
                .as_ref()
                .filter(|a| a.state == crate::state::AttemptState::Waiting)
                .map(|a| {
                    let delay = crate::recovery::RecoveryPolicy::from_body(
                        &crate::crypto::unhex(&a.policy).unwrap_or_default(),
                    )
                    .map_or(crate::recovery::DEFAULT_DELAY_SECONDS, |p| p.delay_seconds)
                        * 1000;
                    delay.saturating_sub(a.obs.credited_ms)
                }),
        }),
        alerts: policy
            .as_ref()
            .filter(|_| {
                committed
                    && st.app.recovery_kit.is_some()
                    && head
                        .as_ref()
                        .zip(st.device.as_ref())
                        .is_some_and(|(head, device)| {
                            head.control.contains(&device.device_id)
                                && !head.quarantined.contains(&device.device_id)
                        })
            })
            .map(|policy| st.app.recovery_inbox.status(policy.epoch(), now_ms)),
        earlier_code_used: st.app.earlier_recovery_code_used,
        // With a second code the list is saved, sealed; `locked_contacts` speaks for one still to be opened.
        reconnection_limited: st.app.recovery_kit.is_some()
            && !st.app.relationship_code
            && st.app.privacy_level == Some(crate::api::PrivacyPolicyLevel::Maximum),
        relationship_code: st.app.relationship_code,
        locked_contacts: st.app.locked_contacts.is_some(),
        record: match st.app.recovery_record_status(now_ms) {
            crate::state::RecoveryRecordStatus::Off => None,
            crate::state::RecoveryRecordStatus::FinishingSetup => {
                Some(crate::api::RecoveryRecordCode::FinishingSetup)
            }
            crate::state::RecoveryRecordStatus::Ready => {
                Some(crate::api::RecoveryRecordCode::Ready)
            }
            crate::state::RecoveryRecordStatus::NeedsAttention => {
                Some(crate::api::RecoveryRecordCode::NeedsAttention)
            }
            crate::state::RecoveryRecordStatus::NeedsNewKey => {
                Some(crate::api::RecoveryRecordCode::NeedsNewKey)
            }
            crate::state::RecoveryRecordStatus::TooLarge => {
                Some(crate::api::RecoveryRecordCode::TooLarge)
            }
        },
    }
}

/// A measurement of sending in a large group (ADR-0369 "Size"); run by hand.
#[cfg(all(test, feature = "groups-openmls", feature = "test-loopback"))]
mod drain_measure;
