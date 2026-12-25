// SPDX-License-Identifier: MPL-2.0
//! One group call as one Room member sees it (ADR-0293). Every Room member observes the call's participant_updates,
//! joined or not, so it knows each participation's join key before it joins; only joined devices send and open
//! key_epochs. Transport-free: the caller feeds Room MLS application plaintexts with the MLS sender device and epoch,
//! and carries out the returned effects (send a signal into the Room, install a media key).

use super::forward_grant::ForwardGrant;
use super::group_keys::{
    self as keys, Admit, Chain, DescriptionContext, GroupKeyError, JoinKey, PairContext,
    Participation, ReceivedKeys, SenderKeys, WrapContext, WrapView,
};
use super::group_wire::{GroupBody, GroupSignal, Wrap};
use crate::crypto::rng::RngCore;
use crate::crypto::{hex, unhex};
use crate::state::Hex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use zeroize::Zeroizing;

/// CallSignal's registered size bound; a key_epoch is split so no message passes it.
pub(crate) const SIGNAL_MAX_BYTES: usize = 32_768;

pub(crate) enum Effect {
    /// Send this CallSignal as a Room MLS application message.
    Send(Vec<u8>),
    /// Send this CallSignal to one device of the Room only (ADR-0383): the others have it.
    SendTo { to: [u8; 16], signal: Vec<u8> },
    /// Encrypt own media from now on with this SFrame key id and base key (rule 6).
    SendKey { kid: u64, base: Zeroizing<[u8; 32]> },
    /// Frames from `sender` with this key id open with this base key.
    ReceiveKey {
        sender: [u8; 16],
        kid: u64,
        base: Zeroizing<[u8; 32]>,
    },
    /// Forget every key of this sender device (it left or was replaced by a rejoin).
    ForgetSender([u8; 16]),
    /// A direct-connection offer (1), answer (2) or ICE update (3) from `from`, opened (ADR-0300 rule 3). The media
    /// host applies it to its connection with that device; it holds network candidates, so it is wiped after use.
    Description {
        from: [u8; 16],
        kind: u8,
        description: Zeroizing<Vec<u8>>,
    },
    /// The forwarding host's grant, opened and checked (ADR-0305 rules 4 and 5): publish and pull through `grant.home`.
    /// It replaces any earlier grant. When `ForgetSender` names its sender, the host left and its room is gone.
    ForwardGrant { from: [u8; 16], grant: ForwardGrant },
    /// A signal had no effect; the reason is for diagnostics, never shown as the sender's words.
    Dropped(&'static str),
}

impl std::fmt::Debug for Effect {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Effect::Send(b) => write!(f, "Send({} bytes)", b.len()),
            Effect::SendTo { signal, .. } => write!(f, "SendTo({} bytes)", signal.len()),
            Effect::SendKey { kid, .. } => write!(f, "SendKey({kid:x})"),
            Effect::ReceiveKey { kid, .. } => write!(f, "ReceiveKey({kid:x})"),
            Effect::ForgetSender(_) => f.write_str("ForgetSender"),
            Effect::Description {
                kind, description, ..
            } => write!(f, "Description({kind}, {} bytes)", description.len()),
            Effect::ForwardGrant { grant, .. } => write!(f, "{grant:?}"),
            Effect::Dropped(why) => write!(f, "Dropped({why})"),
        }
    }
}

struct Peer {
    p: Participation,
    join_key: Vec<u8>,
    /// My chain toward this participation, once I have wrapped for it.
    out: Option<Chain>,
    /// This participation's chain toward me, once its first wrap with `enc` arrived.
    inbound: Option<Chain>,
    keys: ReceivedKeys,
}

impl Peer {
    fn new(p: Participation, join_key: Vec<u8>) -> Self {
        Peer {
            p,
            join_key,
            out: None,
            inbound: None,
            keys: ReceivedKeys::default(),
        }
    }
}

struct Me {
    p: Participation,
    join_key: JoinKey,
    media_flags: Option<u8>,
    sender: SenderKeys,
}

/// When a joined device tells a newcomer to the Room of the call, in ms after it saw it come (ADR-0383): a frame that
/// overtakes the newcomer's Welcome is lost, so it is said again.
const TELL_AFTER_MS: [u64; 4] = [0, 5_000, 60_000, 600_000];

/// A call nobody was heard in for this long is not brought back after a restart (ADR-0305: a forwarding room lasts 12 h).
const QUIET_MS: u64 = 12 * 60 * 60 * 1000;

/// How often a joined device notes that its call still runs.
const HEARD_STEP_MS: u64 = 60 * 60 * 1000;

/// What a restart needs to know of a running call (ADR-0383, `AppState.group_calls_open`): who is in it and their public
/// join keys. Never a private key, a chain or a media key.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenCall {
    pub conversation: Hex,
    /// When a signal of this call last arrived, or this device was last in it.
    pub heard_ms: u64,
    /// Since when this device knows of the call; 0 in a record from before this was kept.
    #[serde(default)]
    pub since_ms: u64,
    /// This device's join number while it is in the call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub joined: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub starter: Option<Hex>,
    /// Every other device that was ever in the call.
    pub seats: BTreeMap<Hex, OpenSeat>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenSeat {
    /// The highest join number and the last seq seen from this device.
    pub join: u8,
    pub seq: u32,
    /// Its join key while it is in the call.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<Hex>,
}

fn device(hex: &str) -> Option<[u8; 16]> {
    unhex(hex).ok()?.try_into().ok()
}

struct Held {
    until_ms: u64,
    sender: [u8; 16],
    mls_epoch: u64,
    signal: GroupSignal,
}

pub(crate) struct GroupCall {
    call: [u8; 16],
    conversation: Vec<u8>,
    device: [u8; 16],
    me: Option<Me>,
    /// My next seq; it keeps rising across my rejoins in this call.
    seq: u32,
    mls_epoch: u64,
    peers: BTreeMap<[u8; 16], Peer>,
    /// Participations seen leaving or replaced by a rejoin; a key_epoch that lists one is dropped (rule 4).
    gone: BTreeSet<Participation>,
    /// The highest join number seen per device: a rejoin must be higher (rule 1, F3).
    last_join: BTreeMap<[u8; 16], u8>,
    last_seq: BTreeMap<[u8; 16], u32>,
    /// Devices heard in the call whose join never came, with the join number they last spoke under. Not kept over a
    /// restart.
    unheard: BTreeMap<[u8; 16], u8>,
    held: Vec<Held>,
    /// The `key_epoch` messages of my newest generation, as sent; resent unchanged (rule 4) to a committer that merged
    /// its Commit after this device had already rekeyed for it.
    last_sent: Vec<Vec<u8>>,
    /// Peers whose Commit moved the Room to this epoch: until a signal of theirs at that epoch shows they merged it,
    /// what this device sent at that epoch may not have opened for them.
    lagging: BTreeMap<[u8; 16], u64>,
    /// The device whose join this call object saw first: the call's starter, the first in the host order (ADR-0305
    /// rule 5). A device that came to the call late may not know it and orders by DeviceID alone.
    starter: Option<[u8; 16]>,
    /// The sender of the forwarding grant this device follows.
    host: Option<[u8; 16]>,
    /// Devices whose forwarding grant this device may follow: its own other devices and accepted contacts' devices,
    /// as the engine last marked them (ADR-0305 "Whose forwarder", call review C-2). Empty follows nobody.
    may_host: BTreeSet<[u8; 16]>,
    /// The Room's devices as last seen, and those that came while this device was in the call: how often each was told
    /// of the call, and when it was seen (ADR-0383).
    room: BTreeSet<[u8; 16]>,
    newcomers: BTreeMap<[u8; 16], (usize, u64)>,
    heard_ms: u64,
    /// Since when this device knows of the call, later than of every call it knew before in the Room (0: not in
    /// [`RoomCalls`] yet).
    since_ms: u64,
    /// The join number a restart cut short: the others still count this device in until it says it left (ADR-0383).
    cut_short: Option<u8>,
}

fn kid_prefix(call: &[u8; 16], device: [u8; 16]) -> u64 {
    keys::kid(call, Participation { device, join: 1 }, 0) >> 24
}

impl GroupCall {
    /// Start observing a call in a Room at the current MLS epoch.
    pub(crate) fn observe(
        call: [u8; 16],
        conversation: Vec<u8>,
        device: [u8; 16],
        mls_epoch: u64,
    ) -> Self {
        Self {
            call,
            conversation,
            device,
            me: None,
            seq: 0,
            mls_epoch,
            peers: BTreeMap::new(),
            gone: BTreeSet::new(),
            last_join: BTreeMap::new(),
            last_seq: BTreeMap::new(),
            unheard: BTreeMap::new(),
            held: Vec::new(),
            last_sent: Vec::new(),
            lagging: BTreeMap::new(),
            starter: None,
            host: None,
            may_host: BTreeSet::new(),
            room: BTreeSet::new(),
            newcomers: BTreeMap::new(),
            heard_ms: 0,
            since_ms: 0,
            cut_short: None,
        }
    }

    /// The running call as it is kept over a restart.
    fn open_call(&self) -> OpenCall {
        let mut seats: BTreeMap<Hex, OpenSeat> = BTreeMap::new();
        for (d, join) in self.last_join.iter().filter(|(d, _)| **d != self.device) {
            seats.entry(hex(d)).or_default().join = *join;
        }
        for (d, seq) in &self.last_seq {
            seats.entry(hex(d)).or_default().seq = *seq;
        }
        for (d, peer) in &self.peers {
            seats.entry(hex(d)).or_default().key = Some(hex(&peer.join_key));
        }
        OpenCall {
            conversation: hex(&self.conversation),
            heard_ms: self.heard_ms,
            since_ms: self.since_ms,
            joined: self.me.as_ref().map(|m| m.p.join).or(self.cut_short),
            starter: self.starter.as_ref().map(|d| hex(d)),
            seats,
        }
    }

    /// The call as this device knew it before a restart, observed: its own part in it ended with the restart. The MLS
    /// epoch is unknown (0) until the next sync with the Room.
    fn reopen(call: [u8; 16], device: [u8; 16], open: &OpenCall, now_ms: u64) -> Option<Self> {
        let mut c = Self::observe(call, unhex(&open.conversation).ok()?, device, 0);
        c.heard_ms = open.heard_ms;
        c.since_ms = open.since_ms;
        c.cut_short = open.joined;
        c.starter = open.starter.as_deref().and_then(self::device);
        let quiet = now_ms.saturating_sub(open.heard_ms) > QUIET_MS;
        for (d, seat) in &open.seats {
            let device = self::device(d)?;
            c.last_seq.insert(device, seat.seq);
            if seat.join == 0 {
                continue;
            }
            c.last_join.insert(device, seat.join);
            for join in 1..=seat.join {
                let p = Participation::new(device, join).ok()?;
                match &seat.key {
                    Some(key) if join == seat.join && !quiet => {
                        c.peers.insert(device, Peer::new(p, unhex(key).ok()?));
                    }
                    _ => {
                        c.gone.insert(p);
                    }
                }
            }
        }
        Some(c)
    }

    /// Tell the others that a restart took this device out of the call, once (ADR-0383).
    pub(crate) fn left_by_restart(&mut self) -> Vec<Effect> {
        let Some(join) = self.cut_short.take() else {
            return Vec::new();
        };
        vec![Effect::Send(
            self.signal(join, GroupBody::Left { media_flags: None }),
        )]
    }

    /// The Room's devices now. One that came while this device is in the call has not heard of the call: it is told
    /// by [`Self::tick`] (ADR-0383).
    pub(crate) fn room_devices(&mut self, room: BTreeSet<[u8; 16]>, now_ms: u64) {
        if self.me.is_some() {
            for d in room.difference(&self.room) {
                if *d != self.device && !self.peers.contains_key(d) {
                    self.newcomers.insert(*d, (0, now_ms));
                }
            }
        }
        self.newcomers.retain(|d, _| room.contains(d));
        self.room = room;
    }

    /// The call runs at this time: somebody in it was heard, or this device is in it.
    pub(crate) fn heard(&mut self, now_ms: u64) {
        self.heard_ms = self.heard_ms.max(now_ms);
    }

    /// This device's own join, said again to one device: the same participation and the same public join key, so a
    /// device that knows it drops it as a repeat.
    fn tell(&mut self, to: [u8; 16]) -> Option<Effect> {
        let me = self.me.as_ref()?;
        let (join, body) = (
            me.p.join,
            GroupBody::Joined {
                join_key: me.join_key.public().to_vec(),
                media_flags: me.media_flags,
            },
        );
        Some(Effect::SendTo {
            to,
            signal: self.signal(join, body),
        })
    }

    /// Mark whether `device` may be this device's forwarding host: its own other device or an accepted contact's
    /// (ADR-0305 "Whose forwarder"). The engine marks each sender before its signal is received. A host that stops
    /// qualifying (blocked, relationship closed) is no longer followed; its grant ends with the next `Forget`.
    pub(crate) fn set_may_host(&mut self, device: [u8; 16], may: bool) {
        if may {
            self.may_host.insert(device);
        } else {
            self.may_host.remove(&device);
            self.drop_host(device);
        }
    }

    /// ADR-0305 rule 5: the starter first, then by DeviceID.
    fn host_rank(&self, device: [u8; 16]) -> (bool, [u8; 16]) {
        (self.starter != Some(device), device)
    }

    /// A device left or was replaced: if it was the host, its room is gone.
    fn drop_host(&mut self, device: [u8; 16]) {
        if self.host == Some(device) {
            self.host = None;
        }
    }

    pub(crate) fn conversation(&self) -> &[u8] {
        &self.conversation
    }

    pub(crate) fn joined(&self) -> bool {
        self.me.is_some()
    }

    /// Carry this device's join number and seq over a restart, so a rejoin still takes a higher join number and peers
    /// do not take its signals for replays (rules 1 and 6).
    pub(crate) fn resume(&mut self, last_join: u8, next_seq: u32) {
        let j = self.last_join.entry(self.device).or_insert(0);
        *j = (*j).max(last_join);
        self.seq = self.seq.max(next_seq);
    }

    /// (the highest join number this device used in this call, its next seq).
    pub(crate) fn counters(&self) -> (u8, u32) {
        (
            self.last_join.get(&self.device).copied().unwrap_or(0),
            self.seq,
        )
    }

    /// Nobody this device knows of is in the call, and it is not in it either: the call has ended for it.
    pub(crate) fn idle(&self) -> bool {
        self.me.is_none()
            && self.peers.is_empty()
            && self.held.is_empty()
            && self.cut_short.is_none()
    }

    pub(crate) fn devices(&self) -> impl Iterator<Item = &[u8; 16]> {
        self.peers.keys()
    }

    /// The join number of each other device, in the order of [`Self::devices`]: a forwarding host names each seat by
    /// its participation (ADR-0305 rule 4).
    pub(crate) fn joins(&self) -> impl Iterator<Item = u8> + '_ {
        self.peers.values().map(|p| p.p.join)
    }

    pub(crate) fn participants(&self) -> Vec<Participation> {
        self.me
            .iter()
            .map(|m| m.p)
            .chain(self.peers.values().map(|p| p.p))
            .collect()
    }

    fn next_seq(&mut self) -> u32 {
        let s = self.seq;
        self.seq = self.seq.saturating_add(1);
        s
    }

    fn signal(&mut self, join: u8, body: GroupBody) -> Vec<u8> {
        let seq = self.next_seq();
        GroupSignal {
            call: self.call,
            seq,
            join,
            mls_epoch: self.mls_epoch,
            body,
        }
        .encode()
    }

    /// Join (or rejoin) the call: a fresh join key and a join number above any this device used (rule 1). If a
    /// device already in the call shares this device's key-id prefix, the later joiner is turned away (rule 6).
    pub(crate) fn join<R: RngCore + ?Sized>(
        &mut self,
        media_flags: Option<u8>,
        rng: &mut R,
    ) -> Result<Vec<Effect>, GroupKeyError> {
        let mine = kid_prefix(&self.call, self.device);
        if self
            .peers
            .keys()
            .any(|d| kid_prefix(&self.call, *d) == mine)
        {
            return Err(GroupKeyError::Epoch("key id prefix clash"));
        }
        let mut out = Vec::new();
        if self.me.is_some() {
            out.extend(self.leave());
        }
        let join = self.last_join.get(&self.device).copied().unwrap_or(0);
        if join == u8::MAX {
            return Err(GroupKeyError::JoinNumber);
        }
        let p = Participation::new(self.device, join + 1)?;
        self.last_join.insert(self.device, p.join);
        if self.starter.is_none() && self.peers.is_empty() {
            self.starter = Some(self.device);
        }
        let join_key = JoinKey::generate(rng);
        let body = GroupBody::Joined {
            join_key: join_key.public().to_vec(),
            media_flags,
        };
        self.me = Some(Me {
            p,
            join_key,
            media_flags,
            sender: SenderKeys::default(),
        });
        out.push(Effect::Send(self.signal(p.join, body)));
        out.extend(self.rekey(rng));
        Ok(out)
    }

    /// Leave: say so, and wipe every key and chain of this participation.
    pub(crate) fn leave(&mut self) -> Vec<Effect> {
        let Some(me) = self.me.take() else {
            return Vec::new();
        };
        self.gone.insert(me.p);
        self.last_sent.clear();
        self.newcomers.clear();
        for peer in self.peers.values_mut() {
            peer.out = None;
            peer.inbound = None;
            peer.keys = ReceivedKeys::default();
        }
        let mut out = vec![Effect::Send(
            self.signal(me.p.join, GroupBody::Left { media_flags: None }),
        )];
        out.extend(self.peers.keys().map(|d| Effect::ForgetSender(*d)));
        self.host = None;
        out
    }

    /// Seal one offer (1), answer (2) or ICE update (3) of the direct connection to the joined device `to` (ADR-0300
    /// rule 3). In each pair the device with the lower DeviceID offers and the other answers.
    pub(crate) fn describe<R: RngCore + ?Sized>(
        &mut self,
        to: [u8; 16],
        kind: u8,
        description: &[u8],
        rng: &mut R,
    ) -> Result<Vec<Effect>, GroupKeyError> {
        let offers = self.device < to;
        if !match kind {
            1 => offers,
            2 => !offers,
            3 => true,
            _ => false,
        } {
            return Err(GroupKeyError::Description);
        }
        self.seal_description(to, kind, description, rng)
    }

    /// As the forwarding host, hand the joined device `to` its seat (ADR-0305 rule 4). The grant must name this
    /// device's participation at seat 0 and `to`'s current participation at its own seat.
    pub(crate) fn forward<R: RngCore + ?Sized>(
        &mut self,
        to: [u8; 16],
        grant: &ForwardGrant,
        rng: &mut R,
    ) -> Result<Vec<Effect>, GroupKeyError> {
        let me = self.me.as_ref().ok_or(GroupKeyError::Description)?.p;
        let peer = self.peers.get(&to).ok_or(GroupKeyError::Description)?;
        if !grant.check(me, peer.p) {
            return Err(GroupKeyError::Description);
        }
        self.seal_description(to, 4, &grant.encode(), rng)
    }

    fn seal_description<R: RngCore + ?Sized>(
        &mut self,
        to: [u8; 16],
        kind: u8,
        description: &[u8],
        rng: &mut R,
    ) -> Result<Vec<Effect>, GroupKeyError> {
        let me = self.me.as_ref().ok_or(GroupKeyError::Description)?.p;
        let peer = self.peers.get(&to).ok_or(GroupKeyError::Description)?;
        let recipient = peer.p;
        let join_key = peer.join_key.clone();
        let seq = self.seq;
        let ctx = DescriptionContext {
            pair: PairContext {
                call: &self.call,
                conversation: &self.conversation,
                sender: me,
                recipient,
                recipient_key_digest: keys::join_key_digest(&join_key),
            },
            kind,
            seq,
            mls_epoch: self.mls_epoch,
        };
        let mut rnd = Zeroizing::new([0u8; 64]);
        rng.fill_bytes(&mut rnd[..]);
        let (enc, sealed) = ctx.seal(&join_key, &rnd, description)?;
        let body = GroupBody::PairDescription {
            recipient,
            kind,
            enc,
            sealed,
        };
        Ok(vec![Effect::Send(self.signal(me.join, body))])
    }

    /// The Commit that moved the Room to `mls_epoch` came from `device`. A committer merges its own Commit only once
    /// the ordering accepts it, so the rekey this device sends now may reach it a moment too early; when its first
    /// signal at that epoch arrives, this device resends its newest generation.
    pub(crate) fn committed_by(&mut self, device: [u8; 16], mls_epoch: u64) {
        if device != self.device && self.peers.contains_key(&device) {
            self.lagging.insert(device, mls_epoch);
        }
    }

    /// The Room's MLS epoch moved: every joined sender starts a new generation (rule 5, F1).
    pub(crate) fn epoch_changed<R: RngCore + ?Sized>(
        &mut self,
        mls_epoch: u64,
        rng: &mut R,
    ) -> Vec<Effect> {
        if mls_epoch <= self.mls_epoch {
            return Vec::new();
        }
        self.mls_epoch = mls_epoch;
        self.rekey(rng)
    }

    /// A device lost Room membership (removed, revoked or quarantined): it is out of the call too (rule 5).
    pub(crate) fn device_removed<R: RngCore + ?Sized>(
        &mut self,
        device: [u8; 16],
        rng: &mut R,
    ) -> Vec<Effect> {
        let Some(peer) = self.peers.remove(&device) else {
            return Vec::new();
        };
        self.gone.insert(peer.p);
        self.drop_host(device);
        let mut out = vec![Effect::ForgetSender(device)];
        out.extend(self.rekey(rng));
        out
    }

    /// Drop held key_epochs whose join never arrived, and the previous generation's keys past their grace. Tell the
    /// Room's newcomers of the call when it is time.
    pub(crate) fn tick(&mut self, now_ms: u64) -> Vec<Effect> {
        let before = self.held.len();
        let (expired, kept): (Vec<Held>, Vec<Held>) = std::mem::take(&mut self.held)
            .into_iter()
            .partition(|h| h.until_ms <= now_ms);
        self.held = kept;
        for h in expired {
            if let (Ok(sp), GroupBody::KeyEpoch { wraps, .. }) =
                (Participation::new(h.sender, h.signal.join), &h.signal.body)
                && let Some(enc) = wraps.first().and_then(|w| w.enc.as_ref())
            {
                self.open_channel(sp, enc);
            }
        }
        for peer in self.peers.values_mut() {
            peer.keys.sweep(now_ms);
        }
        let mut out: Vec<Effect> = (self.held.len()..before)
            .map(|_| Effect::Dropped("held_join_never_arrived"))
            .collect();
        if self.me.is_some() && now_ms >= self.heard_ms.saturating_add(HEARD_STEP_MS) {
            self.heard(now_ms);
        }
        let due: Vec<[u8; 16]> = self
            .newcomers
            .iter()
            .filter(|(_, (told, seen))| now_ms >= seen.saturating_add(TELL_AFTER_MS[*told]))
            .map(|(d, _)| *d)
            .collect();
        for d in due {
            out.extend(self.tell(d));
            let (told, _) = self.newcomers.get_mut(&d).expect("due");
            *told += 1;
            if *told == TELL_AFTER_MS.len() {
                self.newcomers.remove(&d);
            }
        }
        out
    }

    /// A Room MLS application plaintext that is a CallSignal of this call, from `sender` at `mls_epoch`.
    pub(crate) fn receive<R: RngCore + ?Sized>(
        &mut self,
        sender: [u8; 16],
        mls_epoch: u64,
        bytes: &[u8],
        now_ms: u64,
        rng: &mut R,
    ) -> Vec<Effect> {
        let Some(signal) = GroupSignal::decode(bytes) else {
            return vec![Effect::Dropped("malformed")];
        };
        if signal.call != self.call {
            return vec![Effect::Dropped("other_call")];
        }
        if sender == self.device {
            return vec![Effect::Dropped("own_signal")];
        }
        if self
            .last_seq
            .get(&sender)
            .is_some_and(|last| signal.seq <= *last)
        {
            return vec![Effect::Dropped("replay")];
        }
        if signal.mls_epoch != mls_epoch {
            return vec![Effect::Dropped("epoch_mismatch")];
        }
        self.last_seq.insert(sender, signal.seq);
        self.heard(now_ms);
        let Ok(p) = Participation::new(sender, signal.join) else {
            return vec![Effect::Dropped("malformed")];
        };
        // Everybody's first join looks alike, so a device that came late may have taken a later joiner for the starter.
        // Only a newcomer is told a join again: being told one it never heard shows that it was not there at the start,
        // and it names nobody (ADR-0383). Any other signal may just as well follow a join that was lost on the way.
        if !self.last_join.contains_key(&sender) {
            let heard = self.unheard.insert(sender, p.join) == Some(p.join);
            let again = signal.seq > 0 && (p.join == 1 || heard);
            if again && matches!(signal.body, GroupBody::Joined { .. }) {
                self.starter = None;
            }
        }
        let mut out = Vec::new();
        if self.lagging.get(&sender).is_some_and(|e| mls_epoch >= *e) {
            self.lagging.remove(&sender);
            if self.me.is_some() {
                out.extend(self.last_sent.iter().cloned().map(Effect::Send));
            }
        }
        out.extend(match signal.body {
            GroupBody::Joined { ref join_key, .. } => {
                let join_key = join_key.clone();
                // A call starts with somebody's first signal; a join said again to a newcomer names no starter.
                let starts = signal.seq == 0;
                self.on_joined(p, join_key, starts, now_ms, rng)
            }
            GroupBody::Left { .. } => self.on_left(p, rng),
            GroupBody::KeyEpoch { .. } => {
                self.on_key_epoch(sender, mls_epoch, signal, now_ms, true)
            }
            GroupBody::PairDescription { .. } => self.on_description(p, signal),
        });
        out
    }

    /// A sealed description for one participation: only its recipient opens it, only from a joined sender, and only
    /// in the direction the DeviceID order allows (ADR-0300 rule 3).
    fn on_description(&mut self, sender: Participation, signal: GroupSignal) -> Vec<Effect> {
        let GroupBody::PairDescription {
            recipient,
            kind,
            enc,
            sealed,
        } = signal.body
        else {
            return vec![Effect::Dropped("malformed")];
        };
        let Some(me) = self.me.as_ref() else {
            return vec![Effect::Dropped("not_for_me")];
        };
        if recipient != me.p {
            return vec![Effect::Dropped("not_for_me")];
        }
        if self
            .peers
            .get(&sender.device)
            .is_none_or(|peer| peer.p != sender)
        {
            return vec![Effect::Dropped("sender_not_joined")];
        }
        let sender_offers = sender.device < self.device;
        if (kind == 1 && !sender_offers) || (kind == 2 && sender_offers) {
            return vec![Effect::Dropped("wrong_direction")];
        }
        // Only a host this device knows: a stranger's Home would learn this device's network address (ADR-0305
        // "Whose forwarder"). Checked before the host order, so a stranger's grant never displaces a contact's.
        if kind == 4 && !self.may_host.contains(&sender.device) {
            return vec![Effect::Dropped("host_not_a_contact")];
        }
        // Several devices may send grants at once; every device follows the same one (ADR-0305 rule 5).
        if kind == 4
            && self.host.is_some_and(|h| {
                h != sender.device && self.host_rank(h) < self.host_rank(sender.device)
            })
        {
            return vec![Effect::Dropped("not_the_host")];
        }
        let ctx = DescriptionContext {
            pair: PairContext {
                call: &self.call,
                conversation: &self.conversation,
                sender,
                recipient,
                recipient_key_digest: keys::join_key_digest(me.join_key.public()),
            },
            kind,
            seq: signal.seq,
            mls_epoch: signal.mls_epoch,
        };
        let me_p = me.p;
        match ctx.open(&me.join_key, &enc, &sealed) {
            Ok(grant) if kind == 4 => match ForwardGrant::decode(&grant) {
                Some(grant) if grant.check(sender, me_p) => {
                    self.host = Some(sender.device);
                    vec![Effect::ForwardGrant {
                        from: sender.device,
                        grant,
                    }]
                }
                _ => vec![Effect::Dropped("bad_forward_grant")],
            },
            Ok(description) => vec![Effect::Description {
                from: sender.device,
                kind,
                description,
            }],
            Err(_) => vec![Effect::Dropped("description_did_not_open")],
        }
    }

    fn on_joined<R: RngCore + ?Sized>(
        &mut self,
        p: Participation,
        join_key: Vec<u8>,
        starts: bool,
        now_ms: u64,
        rng: &mut R,
    ) -> Vec<Effect> {
        if self.gone.contains(&p) || self.last_join.get(&p.device).is_some_and(|j| p.join <= *j) {
            return vec![Effect::Dropped("stale_join")];
        }
        let prefix = kid_prefix(&self.call, p.device);
        let clash = self
            .peers
            .keys()
            .filter(|d| **d != p.device)
            .any(|d| kid_prefix(&self.call, *d) == prefix)
            || self.me.is_some() && kid_prefix(&self.call, self.device) == prefix;
        if clash {
            return vec![Effect::Dropped("key_id_prefix_clash")];
        }
        self.last_join.insert(p.device, p.join);
        self.unheard.remove(&p.device);
        if starts && self.starter.is_none() && self.peers.is_empty() && self.me.is_none() {
            self.starter = Some(p.device);
        }
        let mut out = Vec::new();
        if let Some(old) = self.peers.remove(&p.device) {
            self.gone.insert(old.p);
            self.drop_host(p.device);
            out.push(Effect::ForgetSender(p.device));
        }
        self.peers.insert(p.device, Peer::new(p, join_key));
        // A newcomer must know this device's join before the keys that name it.
        if self.newcomers.remove(&p.device).is_some() {
            out.extend(self.tell(p.device));
        }
        out.extend(self.rekey(rng));
        // Key epochs that waited for this join (rule 4, F2).
        let held = std::mem::take(&mut self.held);
        for h in held {
            if h.until_ms > now_ms {
                out.extend(self.on_key_epoch(h.sender, h.mls_epoch, h.signal, now_ms, false));
            }
        }
        out
    }

    fn on_left<R: RngCore + ?Sized>(&mut self, p: Participation, rng: &mut R) -> Vec<Effect> {
        if self.peers.get(&p.device).is_none_or(|peer| peer.p != p) {
            return vec![Effect::Dropped("not_joined")];
        }
        self.peers.remove(&p.device);
        self.gone.insert(p);
        self.drop_host(p.device);
        let mut out = vec![Effect::ForgetSender(p.device)];
        out.extend(self.rekey(rng));
        out
    }

    fn on_key_epoch(
        &mut self,
        sender: [u8; 16],
        mls_epoch: u64,
        signal: GroupSignal,
        now_ms: u64,
        may_hold: bool,
    ) -> Vec<Effect> {
        let GroupBody::KeyEpoch {
            generation: g,
            salt,
            ref members,
            ref wraps,
        } = signal.body
        else {
            return Vec::new();
        };
        let Ok(sp) = Participation::new(sender, signal.join) else {
            return vec![Effect::Dropped("malformed")];
        };
        let views: Vec<WrapView> = wraps
            .iter()
            .map(|w| WrapView {
                recipient: w.recipient,
                has_enc: w.enc.is_some(),
            })
            .collect();
        if let Err(GroupKeyError::Epoch(why)) = keys::check_key_epoch(sp, members, &views) {
            return vec![Effect::Dropped(why)];
        }
        let Some(me) = self.me.as_ref() else {
            return Vec::new(); // not joined: nothing here opens for me
        };
        let Some(wrap) = wraps.iter().find(|w| w.recipient == me.p) else {
            return Vec::new(); // a part of the generation for other recipients
        };
        // The pairwise channel does not depend on the listed set, so open it even if this generation is then held or
        // dropped: the sender sends `enc` only once per pair, and a later generation must still open.
        if let Some(enc) = wrap.enc.as_ref() {
            self.open_channel(sp, enc);
        }
        let me = self.me.as_ref().expect("joined");
        let joined: BTreeSet<Participation> = self.peers.values().map(|p| p.p).collect();
        match keys::admit(me.p, members, &joined, &self.gone) {
            Admit::Drop => {
                return vec![Effect::Dropped("lists_a_departed_or_missing_participation")];
            }
            Admit::Hold => {
                // A listed join has not arrived: keep only my wrap, for up to five seconds (rule 4, F2). A key_epoch
                // replayed from the hold is not held again.
                if !may_hold {
                    return vec![Effect::Dropped("held_join_never_arrived")];
                }
                let signal = GroupSignal {
                    body: GroupBody::KeyEpoch {
                        generation: g,
                        salt,
                        members: members.clone(),
                        wraps: vec![wrap.clone()],
                    },
                    ..signal
                };
                self.held.push(Held {
                    until_ms: now_ms + keys::HOLD_MS,
                    sender,
                    mls_epoch,
                    signal,
                });
                return Vec::new();
            }
            Admit::Accept => {}
        }
        let set_digest = keys::participant_set_digest(members);
        let my_p = me.p;
        let Some(peer) = self.peers.get_mut(&sender) else {
            return vec![Effect::Dropped("sender_not_joined")];
        };
        if peer.p != sp {
            return vec![Effect::Dropped("sender_not_joined")];
        }
        if peer.keys.last_accepted().is_some_and(|last| g <= last) {
            return vec![Effect::Dropped("stale_generation")];
        }
        let Some(chain) = peer.inbound.as_mut() else {
            return vec![Effect::Dropped("no_pairwise_channel_yet")];
        };
        let Ok(link) = chain.link(g) else {
            return vec![Effect::Dropped("stale_generation")];
        };
        let ctx = WrapContext {
            call: &self.call,
            mls_epoch,
            g,
            set_digest,
            sender: sp,
            recipient: my_p,
        };
        let Ok(base) = ctx.open(link, &salt, &wrap.wrapped) else {
            return vec![Effect::Dropped("wrap_did_not_open")];
        };
        let media = keys::media_base_key(&self.call, &sender, g, &base);
        peer.keys.accept(g, base, now_ms);
        vec![Effect::ReceiveKey {
            sender,
            kid: keys::kid(&self.call, sp, g),
            base: media,
        }]
    }

    /// Open the inbound pairwise chain from a joined sender's participation, if not open yet (rule 3).
    fn open_channel(&mut self, sender: Participation, enc: &[u8]) {
        let Some(me) = self.me.as_ref() else { return };
        let Some(peer) = self.peers.get_mut(&sender.device) else {
            return;
        };
        if peer.p != sender || peer.inbound.is_some() {
            return;
        }
        let ctx = PairContext {
            call: &self.call,
            conversation: &self.conversation,
            sender,
            recipient: me.p,
            recipient_key_digest: keys::join_key_digest(me.join_key.public()),
        };
        peer.inbound = Chain::from_sender(&me.join_key, enc, &ctx).ok();
    }

    /// Start a new generation for the current joined set and send it, split so each message holds at most 24 wraps
    /// and 32,768 bytes (rule 4, F7).
    fn rekey<R: RngCore + ?Sized>(&mut self, rng: &mut R) -> Vec<Effect> {
        if self.me.is_none() || self.peers.is_empty() {
            return Vec::new();
        }
        let me = self.me.as_mut().expect("joined");
        let my_p = me.p;
        let generation = match me.sender.next(rng) {
            Ok(next) => (next.g, Zeroizing::new(*next.base), next.salt),
            Err(_) => return vec![Effect::Dropped("needs_rejoin")],
        };
        let (g, base, salt) = generation;
        let members: Vec<Participation> = std::iter::once(my_p)
            .chain(self.peers.values().map(|p| p.p))
            .collect();
        let set_digest = keys::participant_set_digest(&members);
        let mut wraps = Vec::new();
        let mut out = Vec::new();
        for peer in self.peers.values_mut() {
            let mut enc = None;
            if peer.out.is_none() {
                let mut rnd = Zeroizing::new([0u8; 64]);
                rng.fill_bytes(&mut rnd[..]);
                let ctx = PairContext {
                    call: &self.call,
                    conversation: &self.conversation,
                    sender: my_p,
                    recipient: peer.p,
                    recipient_key_digest: keys::join_key_digest(&peer.join_key),
                };
                match Chain::to_recipient(&peer.join_key, &rnd, &ctx) {
                    Ok((chain, e)) => {
                        peer.out = Some(chain);
                        enc = Some(e);
                    }
                    Err(_) => {
                        out.push(Effect::Dropped("peer_join_key_unusable"));
                        continue;
                    }
                }
            }
            let chain = peer.out.as_mut().expect("set");
            let Ok(link) = chain.link(g) else {
                continue;
            };
            let ctx = WrapContext {
                call: &self.call,
                mls_epoch: self.mls_epoch,
                g,
                set_digest,
                sender: my_p,
                recipient: peer.p,
            };
            wraps.push(Wrap {
                recipient: peer.p,
                wrapped: ctx.seal(link, &salt, &base),
                enc,
            });
        }
        // Split by count and by encoded size.
        let mut batch: Vec<Wrap> = Vec::new();
        let mut batches: Vec<Vec<Wrap>> = Vec::new();
        let size = |batch: &[Wrap], call: [u8; 16], epoch: u64| {
            GroupSignal {
                call,
                seq: u32::MAX,
                join: my_p.join,
                mls_epoch: epoch,
                body: GroupBody::KeyEpoch {
                    generation: g,
                    salt,
                    members: members.clone(),
                    wraps: batch.to_vec(),
                },
            }
            .encode()
            .len()
        };
        for w in wraps {
            batch.push(w);
            if batch.len() > keys::WRAPS_MAX
                || size(&batch, self.call, self.mls_epoch) > SIGNAL_MAX_BYTES
            {
                let last = batch.pop().expect("one");
                batches.push(std::mem::take(&mut batch));
                batch.push(last);
            }
        }
        if !batch.is_empty() {
            batches.push(batch);
        }
        self.last_sent.clear();
        for wraps in batches {
            let body = GroupBody::KeyEpoch {
                generation: g,
                salt,
                members: members.clone(),
                wraps,
            };
            let bytes = self.signal(my_p.join, body);
            self.last_sent.push(bytes.clone());
            out.push(Effect::Send(bytes));
        }
        out.push(Effect::SendKey {
            kid: keys::kid(&self.call, my_p, g),
            base: keys::media_base_key(&self.call, &my_p.device, g, &base),
        });
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rng() -> crate::crypto::rng::SystemRng {
        crate::crypto::rng::system_rng()
    }

    /// (sender device, kid) -> base key, as one device's media host holds them.
    type HeldKeys = BTreeMap<([u8; 16], u64), [u8; 32]>;

    /// A Room of devices, each observing the call; signals fan out to every other device in order.
    struct Room {
        epoch: u64,
        calls: Vec<GroupCall>,
        /// (device index, kid) -> key, as each device's media host would hold them.
        send_keys: Vec<Option<(u64, [u8; 32])>>,
        recv_keys: Vec<HeldKeys>,
        /// (device index) -> descriptions opened, as (from, kind, bytes).
        described: Vec<Vec<Described>>,
        /// (device index) -> forwarding grants accepted, with their sender.
        granted: Vec<Vec<([u8; 16], ForwardGrant)>>,
        now: u64,
    }

    /// (from, kind, bytes) of one opened description.
    type Described = ([u8; 16], u8, Vec<u8>);

    fn dev(i: usize) -> [u8; 16] {
        [i as u8 + 1; 16]
    }

    impl Room {
        fn new(n: usize) -> Self {
            Self {
                epoch: 3,
                calls: (0..n)
                    .map(|i| {
                        let mut c = GroupCall::observe([9; 16], vec![5; 32], dev(i), 3);
                        (0..n).for_each(|j| c.set_may_host(dev(j), true));
                        c
                    })
                    .collect(),
                send_keys: vec![None; n],
                recv_keys: vec![BTreeMap::new(); n],
                described: vec![Vec::new(); n],
                granted: vec![Vec::new(); n],
                now: 1_000,
            }
        }

        fn apply(&mut self, from: usize, effects: Vec<Effect>) {
            let mut queue = vec![(from, effects)];
            while let Some((i, effects)) = queue.pop() {
                for e in effects {
                    match e {
                        Effect::Send(bytes) => {
                            for j in 0..self.calls.len() {
                                if j != i {
                                    let (epoch, now) = (self.epoch, self.now);
                                    let out = self.calls[j].receive(
                                        dev(i),
                                        epoch,
                                        &bytes,
                                        now,
                                        &mut rng(),
                                    );
                                    queue.insert(0, (j, out));
                                }
                            }
                        }
                        Effect::SendTo { to, signal } => {
                            let (epoch, now) = (self.epoch, self.now);
                            let j = (0..self.calls.len()).find(|j| dev(*j) == to).unwrap();
                            let out =
                                self.calls[j].receive(dev(i), epoch, &signal, now, &mut rng());
                            queue.insert(0, (j, out));
                        }
                        Effect::SendKey { kid, base } => self.send_keys[i] = Some((kid, *base)),
                        Effect::ReceiveKey { sender, kid, base } => {
                            self.recv_keys[i].insert((sender, kid), *base);
                        }
                        Effect::ForgetSender(d) => self.recv_keys[i].retain(|(s, _), _| *s != d),
                        Effect::Description {
                            from,
                            kind,
                            description,
                        } => self.described[i].push((from, kind, description.to_vec())),
                        Effect::ForwardGrant { from, grant } => self.granted[i].push((from, grant)),
                        Effect::Dropped(_) => {}
                    }
                }
            }
        }

        fn join(&mut self, i: usize) {
            let out = self.calls[i].join(None, &mut rng()).unwrap();
            self.apply(i, out);
        }

        fn leave(&mut self, i: usize) {
            let out = self.calls[i].leave();
            self.send_keys[i] = None;
            self.recv_keys[i].clear();
            self.apply(i, out);
        }

        /// Can device `j` open what device `i` sends now?
        fn opens(&self, j: usize, i: usize) -> bool {
            let Some((kid, key)) = self.send_keys[i] else {
                return false;
            };
            self.recv_keys[j].get(&(dev(i), kid)) == Some(&key)
        }
    }

    #[test]
    fn a_sealed_description_reaches_only_its_recipient_in_the_allowed_direction() {
        let mut room = Room::new(3);
        room.join(0);
        room.join(1);
        room.join(2);
        // dev(0) < dev(1): device 0 offers, device 1 answers.
        assert_eq!(
            room.calls[1]
                .describe(dev(0), 1, b"offer", &mut rng())
                .unwrap_err(),
            GroupKeyError::Description
        );
        let out = room.calls[0]
            .describe(dev(1), 1, b"v=0 offer", &mut rng())
            .unwrap();
        room.apply(0, out);
        assert_eq!(room.described[1], vec![(dev(0), 1, b"v=0 offer".to_vec())]);
        assert!(
            room.described[2].is_empty(),
            "the third device cannot open it"
        );
        let out = room.calls[1]
            .describe(dev(0), 2, b"v=0 answer", &mut rng())
            .unwrap();
        room.apply(1, out);
        assert_eq!(room.described[0], vec![(dev(1), 2, b"v=0 answer".to_vec())]);
        let out = room.calls[1]
            .describe(dev(0), 3, b"a=candidate", &mut rng())
            .unwrap();
        room.apply(1, out);
        assert_eq!(room.described[0].len(), 2);
        // Not joined: nothing to describe to, and nobody to describe from.
        room.leave(2);
        assert!(room.calls[0].describe(dev(2), 1, b"x", &mut rng()).is_err());
        assert!(room.calls[2].describe(dev(0), 2, b"x", &mut rng()).is_err());
    }

    impl Room {
        fn p(&self, i: usize) -> Participation {
            self.calls[i].me.as_ref().unwrap().p
        }

        /// Device `host`'s grant for device `to`, with every joined device in `seats` holding seat = its position.
        fn grant(&self, host: usize, to: usize, seats: &[usize]) -> ForwardGrant {
            let mut roster: Vec<(u8, Participation)> = vec![(0, self.p(host))];
            roster.extend(
                seats
                    .iter()
                    .filter(|&&s| s != host)
                    .enumerate()
                    .map(|(k, &s)| (k as u8 + 1, self.p(s))),
            );
            let index = roster.iter().find(|(_, p)| *p == self.p(to)).unwrap().0;
            ForwardGrant {
                home: "https://home.example".into(),
                room_id: [host as u8; 16],
                capability: Zeroizing::new([to as u8; 32]),
                index,
                roster,
            }
        }

        fn forward(&mut self, host: usize, to: usize, seats: &[usize]) {
            let g = self.grant(host, to, seats);
            let out = self.calls[host].forward(dev(to), &g, &mut rng()).unwrap();
            self.apply(host, out);
        }
    }

    #[test]
    fn a_forwarding_grant_reaches_only_its_recipient_and_everyone_follows_the_same_host() {
        let mut room = Room::new(4);
        (0..4).for_each(|i| room.join(i));
        let all = [0, 1, 2, 3];
        room.forward(0, 1, &all);
        assert_eq!(room.granted[1].len(), 1);
        let (from, g) = &room.granted[1][0];
        assert_eq!((*from, g.index, *g.capability), (dev(0), 1, [1; 32]));
        assert!(
            room.granted[2].is_empty() && room.granted[3].is_empty(),
            "sealed to device 1 alone"
        );
        // The host refuses to seal a grant that misnames the recipient or itself.
        let mut bad = room.grant(0, 2, &all);
        bad.index = 1;
        assert!(room.calls[0].forward(dev(2), &bad, &mut rng()).is_err());
        let not_mine = room.grant(0, 1, &all);
        assert!(
            room.calls[2]
                .forward(dev(1), &not_mine, &mut rng())
                .is_err()
        );
        // Device 1 follows the starter; a later grant from device 2 is dropped.
        room.forward(2, 1, &all);
        assert_eq!(
            room.granted[1].len(),
            1,
            "device 0 started the call and outranks device 2"
        );
        // Device 3 first follows device 2, then moves to the starter's room.
        room.forward(2, 3, &all);
        room.forward(0, 3, &all);
        assert_eq!(
            room.granted[3].iter().map(|(f, _)| *f).collect::<Vec<_>>(),
            vec![dev(2), dev(0)]
        );
        room.forward(2, 3, &all);
        assert_eq!(
            room.granted[3].len(),
            2,
            "back to device 2 is a step down the order"
        );
        // A fresh grant from the same host replaces the old one (the roster changed).
        room.forward(0, 1, &[0, 1, 3]);
        assert_eq!(room.granted[1].len(), 2);
        // The host leaves: its room is gone, and the next in the order may host.
        room.leave(0);
        room.forward(2, 1, &[1, 2, 3]);
        assert_eq!(room.granted[1].last().unwrap().0, dev(2));
    }

    #[test]
    fn a_grant_from_a_host_who_is_not_a_contact_is_never_followed() {
        let mut room = Room::new(4);
        (0..4).for_each(|i| room.join(i));
        let all = [0, 1, 2, 3];
        // Device 0 started the call, but to device 1 it is a stranger (ADR-0305 "Whose forwarder").
        room.calls[1].set_may_host(dev(0), false);
        room.forward(0, 1, &all);
        assert!(
            room.granted[1].is_empty(),
            "a stranger's Home never learns this device's address"
        );
        // The stranger's grant does not take the host's place: a contact later in the order is still followed.
        room.forward(2, 1, &all);
        assert_eq!(room.granted[1].len(), 1);
        assert_eq!(room.granted[1][0].0, dev(2));
        // A host that stops being a contact is no longer followed; the starter's grant still is not.
        room.calls[1].set_may_host(dev(2), false);
        room.forward(2, 1, &all);
        room.forward(0, 1, &all);
        assert_eq!(room.granted[1].len(), 1);
    }

    /// Everybody in `room` sees the devices of `room`; joined devices tell the newcomers what is due.
    fn look(room: &mut Room, at: u64) {
        room.now = at;
        let all: BTreeSet<[u8; 16]> = (0..room.calls.len()).map(dev).collect();
        for i in 0..room.calls.len() {
            room.calls[i].room_devices(all.clone(), at);
            let out = room.calls[i].tick(at);
            room.apply(i, out);
        }
    }

    #[test]
    fn a_newcomer_to_the_room_learns_of_the_call_and_joins_it() {
        let mut room = Room::new(3);
        look(&mut room, 1_000);
        room.join(0);
        room.join(1);
        room.calls
            .push(GroupCall::observe([9; 16], vec![5; 32], dev(3), 3));
        room.send_keys.push(None);
        room.recv_keys.push(BTreeMap::new());
        room.described.push(Vec::new());
        room.granted.push(Vec::new());
        look(&mut room, 2_000);
        let known: Vec<_> = room.calls[3].devices().copied().collect();
        assert_eq!(known, vec![dev(0), dev(1)]);
        assert_eq!(
            room.calls[3].starter, None,
            "it came late and does not guess who started"
        );
        // The device that was there all along is told nothing: it saw both joins.
        assert_eq!(room.calls[2].last_seq[&dev(0)], 1);
        room.join(3);
        for i in [0, 1, 3] {
            for j in [0, 1, 3] {
                assert!(i == j || room.opens(j, i), "{j} opens {i}");
            }
        }
        assert!(room.calls[0].newcomers.is_empty() && room.calls[1].newcomers.is_empty());
        assert_eq!(room.calls[3].peers.len(), 2);
    }

    #[test]
    fn a_device_that_came_late_does_not_take_the_next_joiner_for_the_starter() {
        for rejoined in [false, true] {
            let mut room = Room::new(3);
            look(&mut room, 1_000);
            room.join(0);
            if rejoined {
                room.leave(0);
                room.join(0);
            }
            // Device 2 comes to the Room now; what it is told at once is lost.
            room.calls[2] = GroupCall::observe([9; 16], vec![5; 32], dev(2), 3);
            for i in [0, 1] {
                room.calls[i].room.remove(&dev(2));
                room.calls[i].room_devices([dev(0), dev(1), dev(2)].into(), 1_000);
                room.calls[i].tick(1_000);
            }
            room.join(1);
            assert_eq!(room.calls[2].starter, Some(dev(1)), "all it heard so far");
            // The next time device 0 tells it of the call, it knows that somebody was there before device 1.
            look(&mut room, 6_000);
            assert!(room.calls[2].peers.contains_key(&dev(0)));
            assert_eq!(room.calls[2].starter, None);
            assert_eq!(room.calls[1].starter, Some(dev(0)));
            assert_eq!(room.calls[0].starter, Some(dev(0)));
        }
    }

    #[test]
    fn a_device_that_missed_another_persons_first_join_still_knows_the_starter() {
        let mut room = Room::new(3);
        look(&mut room, 1_000);
        room.join(0);
        assert_eq!(room.calls[2].starter, Some(dev(0)));
        // Device 1's first join does not reach device 2; the keys that follow it do.
        let mut effects = room.calls[1].join(Some(1), &mut rng()).unwrap();
        let Some(Effect::Send(first)) = effects.first() else {
            panic!("a join is said first");
        };
        assert!(matches!(
            GroupSignal::decode(first).unwrap().body,
            GroupBody::Joined { .. }
        ));
        let Effect::Send(first) = effects.remove(0) else {
            unreachable!()
        };
        let out = room.calls[0].receive(dev(1), 3, &first, 1_000, &mut rng());
        room.apply(0, out);
        room.apply(1, effects);
        assert!(
            room.calls[2].last_seq.contains_key(&dev(1)),
            "it did hear device 1"
        );
        assert!(!room.calls[2].last_join.contains_key(&dev(1)));
        assert_eq!(room.calls[2].starter, Some(dev(0)));
        // Nor does device 1's next join, a new one, make it forget.
        room.leave(1);
        room.join(1);
        assert!(room.calls[2].peers.contains_key(&dev(1)));
        assert_eq!(room.calls[2].starter, Some(dev(0)));
    }

    #[test]
    fn a_newcomer_is_told_a_few_times_and_then_no_more() {
        let mut a = GroupCall::observe([9; 16], vec![5; 32], dev(0), 3);
        let both: BTreeSet<[u8; 16]> = [dev(0), dev(1)].into();
        a.room_devices([dev(0)].into(), 0);
        a.join(Some(1), &mut rng()).unwrap();
        a.room_devices(both.clone(), 1_000);
        let told: Vec<u64> = (0..800)
            .map(|s| s * 1_000)
            .filter(|now| {
                a.room_devices(both.clone(), *now);
                let out = a.tick(*now);
                out.iter()
                    .any(|e| matches!(e, Effect::SendTo { to, .. } if *to == dev(1)))
            })
            .collect();
        assert_eq!(told, vec![1_000, 6_000, 61_000, 601_000]);
        // One that left the Room again, or after this device left the call, hears nothing.
        a.room_devices([dev(0), dev(2)].into(), 900_000);
        a.room_devices([dev(0)].into(), 900_000);
        assert!(a.tick(900_000).is_empty());
        a.room_devices(both, 900_000);
        a.leave();
        assert!(a.tick(900_000).is_empty());
    }

    #[test]
    fn a_restart_keeps_the_call_and_what_it_must_not_accept_again() {
        let mut room = Room::new(3);
        room.join(0);
        room.join(1);
        room.join(2);
        room.leave(2);
        let open = room.calls[1].open_call();
        assert_eq!(open.joined, Some(1));
        let (_, seq) = room.calls[1].counters();
        let mut back = GroupCall::reopen([9; 16], dev(1), &open, room.now).unwrap();
        back.resume(1, seq);
        assert!(!back.joined());
        assert_eq!(back.devices().copied().collect::<Vec<_>>(), vec![dev(0)]);
        assert_eq!(
            (back.starter, &back.gone),
            (Some(dev(0)), &room.calls[1].gone)
        );
        assert_eq!(back.last_seq, room.calls[1].last_seq);
        assert_eq!(back.open_call(), open, "a second restart loses nothing");
        // The one that left is not brought back by its old join number.
        let out = back.on_joined(
            Participation::new(dev(2), 1).unwrap(),
            vec![0; 1216],
            false,
            0,
            &mut rng(),
        );
        assert!(matches!(out[..], [Effect::Dropped("stale_join")]));
        // It says once that it left; then the others hold no seat for it, and it joins again.
        back.epoch_changed(3, &mut rng());
        room.calls[1] = back;
        room.recv_keys[1].clear();
        room.send_keys[1] = None;
        let out = room.calls[1].left_by_restart();
        assert_eq!(out.len(), 1);
        room.apply(1, out);
        assert!(room.calls[1].left_by_restart().is_empty());
        assert!(!room.calls[0].devices().any(|d| *d == dev(1)));
        room.join(1);
        assert_eq!(room.p(1).join, 2);
        assert!(room.opens(0, 1) && room.opens(1, 0));
    }

    #[test]
    fn a_room_with_many_calls_pushes_no_other_call_out_of_the_kept_record() {
        let mut calls = RoomCalls::default();
        let mut add = |room: u8, n: u8, now: u64, joined: bool| {
            let mut c = GroupCall::observe([n; 16], vec![room; 32], dev(0), 3);
            if joined {
                c.join(None, &mut rng()).unwrap();
            } else {
                let p = Participation::new(dev(1), 1).unwrap();
                c.peers.insert(p.device, Peer::new(p, vec![0; 1216]));
            }
            c.heard(now);
            calls.insert(&[room; 32], [n; 16], c, now);
        };
        add(7, 200, 1, false);
        add(8, 201, 2, true);
        (0..80).for_each(|n| add(8, n, 100 + u64::from(n), false));
        let open = calls.open_calls(64);
        assert_eq!(open.len(), 64);
        assert!(open.contains_key(&hex(&[200; 16])), "the other Room's call");
        assert!(open.contains_key(&hex(&[201; 16])), "the one it is in");
    }

    #[test]
    fn a_call_quiet_for_half_a_day_is_not_brought_back() {
        let mut room = Room::new(2);
        room.join(0);
        let open = room.calls[1].open_call();
        assert_eq!(open.heard_ms, room.now);
        let back = |now| GroupCall::reopen([9; 16], dev(1), &open, now).unwrap();
        assert!(!back(room.now + QUIET_MS).idle());
        assert!(back(room.now + QUIET_MS + 1).idle());
        // Its own part is still ended with a word.
        let mine = OpenCall {
            joined: Some(1),
            ..open.clone()
        };
        let mut c = GroupCall::reopen([9; 16], dev(1), &mine, room.now + 2 * QUIET_MS).unwrap();
        assert!(c.peers.is_empty() && !c.idle());
        c.left_by_restart();
        assert!(c.idle());
    }

    #[test]
    fn three_devices_join_and_each_opens_the_others_current_keys() {
        let mut room = Room::new(4);
        room.join(0);
        room.join(1);
        room.join(2);
        for i in 0..3 {
            for j in 0..3 {
                if i != j {
                    assert!(room.opens(j, i), "{j} opens {i}");
                }
            }
            assert!(
                !room.opens(3, i),
                "a Room member who has not joined opens nothing"
            );
        }
    }

    #[test]
    fn a_leaver_cannot_open_keys_drawn_after_it_left_and_a_rejoin_takes_a_new_join_number() {
        let mut room = Room::new(3);
        (0..3).for_each(|i| room.join(i));
        let old = room.send_keys[0];
        room.leave(2);
        assert_ne!(
            room.send_keys[0], old,
            "the others moved to a new generation"
        );
        assert!(room.opens(1, 0) && room.opens(0, 1));
        assert!(!room.opens(2, 0) && !room.opens(2, 1));
        room.join(2);
        assert_eq!(
            room.calls[2]
                .participants()
                .iter()
                .find(|p| p.device == dev(2))
                .unwrap()
                .join,
            2
        );
        assert!(room.opens(2, 0) && room.opens(0, 2));
    }

    #[test]
    fn an_mls_epoch_change_moves_every_sender_to_a_new_generation() {
        let mut room = Room::new(2);
        room.join(0);
        room.join(1);
        let before = room.send_keys.clone();
        room.epoch = 4;
        for i in 0..2 {
            let out = room.calls[i].epoch_changed(4, &mut rng());
            room.apply(i, out);
        }
        assert_ne!(room.send_keys, before);
        assert!(room.opens(0, 1) && room.opens(1, 0));
    }

    #[test]
    fn replays_stale_generations_and_wrong_epochs_are_dropped() {
        let mut a = GroupCall::observe([9; 16], vec![5; 32], dev(0), 3);
        let mut b = GroupCall::observe([9; 16], vec![5; 32], dev(1), 3);
        let out_b = b.join(None, &mut rng()).unwrap();
        let join_b = match &out_b[0] {
            Effect::Send(x) => x.clone(),
            _ => panic!(),
        };
        a.receive(dev(1), 3, &join_b, 0, &mut rng());
        let out_a = a.join(None, &mut rng()).unwrap();
        let sends: Vec<Vec<u8>> = out_a
            .iter()
            .filter_map(|e| {
                if let Effect::Send(x) = e {
                    Some(x.clone())
                } else {
                    None
                }
            })
            .collect();
        let (join_a, key_a) = (&sends[0], &sends[1]);
        b.receive(dev(0), 3, join_a, 0, &mut rng());
        let got = b.receive(dev(0), 3, key_a, 0, &mut rng());
        assert!(
            got.iter().any(|e| matches!(e, Effect::ReceiveKey { .. })),
            "{got:?}"
        );
        let again = b.receive(dev(0), 3, key_a, 0, &mut rng());
        assert!(matches!(again[..], [Effect::Dropped("replay")]));
        // A key_epoch whose mls_epoch differs from the carrying message's epoch.
        let rekey = a.epoch_changed(4, &mut rng());
        let key4 = rekey
            .iter()
            .find_map(|e| {
                if let Effect::Send(x) = e {
                    Some(x.clone())
                } else {
                    None
                }
            })
            .unwrap();
        let wrong = b.receive(dev(0), 5, &key4, 0, &mut rng());
        assert!(matches!(wrong[..], [Effect::Dropped("epoch_mismatch")]));
    }

    fn sends(v: Vec<Effect>) -> Vec<Vec<u8>> {
        v.into_iter()
            .filter_map(|e| {
                if let Effect::Send(x) = e {
                    Some(x)
                } else {
                    None
                }
            })
            .collect()
    }

    /// c sees a's key_epoch, which lists b, before b's join reaches c.
    fn held_setup() -> (GroupCall, Vec<Vec<u8>>, Vec<Vec<u8>>) {
        let mut a = GroupCall::observe([9; 16], vec![5; 32], dev(0), 3);
        let mut b = GroupCall::observe([9; 16], vec![5; 32], dev(1), 3);
        let mut c = GroupCall::observe([9; 16], vec![5; 32], dev(2), 3);
        let jb = sends(b.join(None, &mut rng()).unwrap());
        let jc = sends(c.join(None, &mut rng()).unwrap());
        a.receive(dev(1), 3, &jb[0], 0, &mut rng());
        a.receive(dev(2), 3, &jc[0], 0, &mut rng());
        let ja = sends(a.join(None, &mut rng()).unwrap());
        assert_eq!(ja.len(), 2, "join, then one key_epoch for b and c");
        c.receive(dev(0), 3, &ja[0], 100, &mut rng());
        let held = c.receive(dev(0), 3, &ja[1], 100, &mut rng());
        assert!(held.is_empty(), "{held:?}");
        assert_eq!(c.held.len(), 1);
        (c, jb, ja)
    }

    #[test]
    fn a_key_epoch_naming_an_unseen_join_waits_for_it() {
        let (mut c, jb, _) = held_setup();
        let after = c.receive(dev(1), 3, &jb[0], 2_000, &mut rng());
        assert!(
            after
                .iter()
                .any(|e| matches!(e, Effect::ReceiveKey { sender, .. } if *sender == dev(0))),
            "{after:?}"
        );
        assert!(c.held.is_empty());
    }

    #[test]
    fn a_held_key_epoch_is_dropped_after_five_seconds() {
        let (mut c, jb, _) = held_setup();
        assert!(c.tick(4_000).is_empty());
        assert!(matches!(
            c.tick(5_100)[..],
            [Effect::Dropped("held_join_never_arrived")]
        ));
        let late = c.receive(dev(1), 3, &jb[0], 5_200, &mut rng());
        assert!(
            late.iter()
                .all(|e| !matches!(e, Effect::ReceiveKey { sender, .. } if *sender == dev(0)))
        );
    }

    #[test]
    fn a_key_epoch_listing_a_participation_seen_leaving_is_dropped() {
        let mut a = GroupCall::observe([9; 16], vec![5; 32], dev(0), 3);
        let mut b = GroupCall::observe([9; 16], vec![5; 32], dev(1), 3);
        let mut c = GroupCall::observe([9; 16], vec![5; 32], dev(2), 3);
        let jb = sends(b.join(None, &mut rng()).unwrap());
        let jc = sends(c.join(None, &mut rng()).unwrap());
        a.receive(dev(1), 3, &jb[0], 0, &mut rng());
        a.receive(dev(2), 3, &jc[0], 0, &mut rng());
        c.receive(dev(1), 3, &jb[0], 0, &mut rng());
        let ja = sends(a.join(None, &mut rng()).unwrap());
        c.receive(dev(0), 3, &ja[0], 0, &mut rng());
        let lb = sends(b.leave());
        c.receive(dev(1), 3, &lb[0], 0, &mut rng());
        let late = c.receive(dev(0), 3, &ja[1], 0, &mut rng());
        assert!(
            matches!(
                late[..],
                [Effect::Dropped("lists_a_departed_or_missing_participation")]
            ),
            "{late:?}"
        );
        // a then sees the leave and starts a generation for {a, c} with no second `enc` for c: it still opens.
        let ra = sends(a.receive(dev(1), 3, &lb[0], 0, &mut rng()));
        assert_eq!(ra.len(), 1);
        let got = c.receive(dev(0), 3, &ra[0], 0, &mut rng());
        assert!(
            got.iter().any(|e| matches!(e, Effect::ReceiveKey { .. })),
            "{got:?}"
        );
    }

    #[test]
    fn many_participants_split_the_key_epoch_by_count_and_size() {
        let mut room = Room::new(30);
        (0..30).for_each(|i| room.join(i));
        let out = room.calls[0].epoch_changed(9, &mut rng());
        let sizes: Vec<usize> = out
            .iter()
            .filter_map(|e| {
                if let Effect::Send(x) = e {
                    Some(x.len())
                } else {
                    None
                }
            })
            .collect();
        assert!(sizes.len() >= 2, "{sizes:?}");
        assert!(sizes.iter().all(|s| *s <= SIGNAL_MAX_BYTES));
        for (i, s) in out.iter().enumerate() {
            if let Effect::Send(x) = s {
                assert!(GroupSignal::decode(x).is_some(), "part {i} decodes");
            }
        }
    }
}

/// Whether a Room application plaintext is a CallSignal (object type 44) rather than a ConversationEvent.
pub(crate) fn is_call_signal(plain: &[u8]) -> bool {
    plain.first() != Some(&b'{')
        && om_codec::cbor::decode(plain, om_codec::cbor::Limits::OM, SIGNAL_MAX_BYTES)
            .ok()
            .is_some_and(|v| matches!(v.get(0), Some(om_codec::Value::Uint(44))))
}

/// The call a group CallSignal names, and whether it is a join (the only signal that may start a call).
pub(crate) fn peek(plain: &[u8]) -> Option<([u8; 16], bool)> {
    let s = GroupSignal::decode(plain)?;
    Some((s.call, matches!(s.body, GroupBody::Joined { .. })))
}

/// A change to the media keys the host's SFrame layer holds for one call. Taken once by the host; dropping it wipes
/// the key.
pub enum KeyChange {
    Send {
        kid: u64,
        base: Zeroizing<[u8; 32]>,
    },
    Receive {
        sender: [u8; 16],
        kid: u64,
        base: Zeroizing<[u8; 32]>,
    },
    Forget {
        sender: [u8; 16],
    },
    /// A direct-connection offer (1), answer (2) or ICE update (3) from `sender`, opened (ADR-0300 rule 3). It is not a
    /// key, but it names network candidates, so it travels the same binary handoff and never the JSON events.
    Description {
        sender: [u8; 16],
        kind: u8,
        description: Zeroizing<Vec<u8>>,
    },
    /// The forwarding host's grant from `sender`, opened and checked (ADR-0305 rules 4 and 5). It replaces any earlier
    /// grant in this call; a `Forget` of `sender` ends it. `roster` is (seat, device, join number), sorted by seat.
    Forward {
        sender: [u8; 16],
        home: String,
        room_id: [u8; 16],
        capability: Zeroizing<[u8; 32]>,
        index: u8,
        roster: Vec<(u8, [u8; 16], u8)>,
    },
}

impl KeyChange {
    pub(crate) fn forward(sender: [u8; 16], grant: ForwardGrant) -> Self {
        let roster = grant
            .roster
            .iter()
            .map(|(i, p)| (*i, p.device, p.join))
            .collect();
        KeyChange::Forward {
            sender,
            home: grant.home,
            room_id: grant.room_id,
            capability: grant.capability,
            index: grant.index,
            roster,
        }
    }
}

pub struct MediaKey {
    pub conversation_id: Vec<u8>,
    pub call_id: [u8; 16],
    pub change: KeyChange,
}

/// One call as the app may show it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CallView {
    pub call_id: [u8; 16],
    pub joined: bool,
    /// Devices in the call besides this one.
    pub others: Vec<[u8; 16]>,
    /// The account (hex) of each of `others`, in order, where this device's Room directory holds one. Filled by the
    /// engine; empty from [`RoomCalls::view`] alone.
    pub accounts: Vec<Option<String>>,
    /// Whether each of `others` belongs to an accepted contact: an Active, unblocked relationship with that account
    /// (ADR-0300 rule 2). Only then may the host offer it direct candidates. Filled by the engine; empty from
    /// [`RoomCalls::view`] alone, which a host reads as "not a contact".
    pub contacts: Vec<bool>,
    /// The join number of each of `others`, in order, and this device's own while it is joined: a forwarding host
    /// seals each seat to a participation (ADR-0305 rule 4).
    pub joins: Vec<u8>,
    pub join: Option<u8>,
    /// The device whose join this device saw start the call, first in the host order (ADR-0305 rule 5); `None` when
    /// this device came late and orders by DeviceID alone.
    pub starter: Option<[u8; 16]>,
}

/// Every group call this device observes, per Room, and the key changes waiting for the host. Held in memory beside
/// the Room engines. The profile keeps only [`OpenCall`]: a restart leaves every call, and still knows which run.
#[derive(Default)]
pub struct RoomCalls {
    calls: BTreeMap<(Vec<u8>, [u8; 16]), GroupCall>,
    keys: Vec<MediaKey>,
}

impl RoomCalls {
    pub(crate) fn get_mut(
        &mut self,
        conversation: &[u8],
        call: &[u8; 16],
    ) -> Option<&mut GroupCall> {
        self.calls.get_mut(&(conversation.to_vec(), *call))
    }

    pub(crate) fn insert(
        &mut self,
        conversation: &[u8],
        call: [u8; 16],
        mut c: GroupCall,
        now_ms: u64,
    ) -> &mut GroupCall {
        if c.since_ms == 0 {
            let known = self.calls.iter().filter(|((r, _), _)| r == conversation);
            let last = known.map(|(_, c)| c.since_ms).max().unwrap_or(0);
            c.since_ms = now_ms.max(last.saturating_add(1));
        }
        self.calls.entry((conversation.to_vec(), call)).or_insert(c)
    }

    pub(crate) fn in_room(&self, conversation: &[u8]) -> Vec<[u8; 16]> {
        self.calls
            .keys()
            .filter(|(c, _)| c == conversation)
            .map(|(_, id)| *id)
            .collect()
    }

    /// Whether the others in some call still count this device in after a restart (see [`GroupCall::left_by_restart`]).
    pub(crate) fn cut_short(&self) -> bool {
        self.calls.values().any(|c| c.cut_short.is_some())
    }

    pub(crate) fn rooms(&self) -> BTreeSet<Vec<u8>> {
        self.calls.keys().map(|(c, _)| c.clone()).collect()
    }

    /// The Room's calls that `device` is in, without `except`: a device is in one call of a Room (ADR-0383 decision 6).
    pub(crate) fn others_with(
        &self,
        conversation: &[u8],
        device: [u8; 16],
        except: [u8; 16],
    ) -> Vec<[u8; 16]> {
        (self.calls.iter())
            .filter(|((c, id), call)| {
                c == conversation
                    && *id != except
                    && (call.peers.contains_key(&device) || call.device == device && call.joined())
            })
            .map(|((_, id), _)| *id)
            .collect()
    }

    /// The running calls, for the profile, at most `max`: first those this device is in, then every Room's call known
    /// longest, then every Room's second one, and so on. A Room with many calls pushes out no other Room's.
    pub(crate) fn open_calls(&self, max: usize) -> BTreeMap<Hex, OpenCall> {
        let mut running: Vec<_> = self.calls.iter().filter(|(_, c)| !c.idle()).collect();
        running.sort_by_key(|(_, c)| c.since_ms);
        let mut seen: BTreeMap<&[u8], usize> = BTreeMap::new();
        let mut open: Vec<(_, Hex, OpenCall)> = (running.into_iter())
            .map(|((room, id), c)| {
                let nth = seen.entry(room).or_default();
                *nth += 1;
                let open = c.open_call();
                let order = (
                    open.joined.is_none(),
                    *nth,
                    std::cmp::Reverse(open.heard_ms),
                );
                (order, hex(id), open)
            })
            .collect();
        open.sort_by_key(|(order, ..)| *order);
        open.truncate(max);
        open.into_iter().map(|(_, id, c)| (id, c)).collect()
    }

    /// The calls that ran when the app was last open (ADR-0383).
    pub(crate) fn reopen(
        open: &BTreeMap<Hex, OpenCall>,
        device: [u8; 16],
        now_ms: u64,
    ) -> Vec<([u8; 16], GroupCall)> {
        open.iter()
            .filter_map(|(id, o)| {
                let id = self::device(id)?;
                Some((id, GroupCall::reopen(id, device, o, now_ms)?))
            })
            .collect()
    }

    /// This device is no longer in the Room.
    pub(crate) fn forget_room(&mut self, conversation: &[u8]) {
        self.calls.retain(|(c, _), _| c != conversation);
    }

    /// Forget calls that have ended for this device.
    pub(crate) fn prune(&mut self) {
        self.calls.retain(|_, c| !c.idle());
    }

    pub(crate) fn push_key(&mut self, conversation: &[u8], call_id: [u8; 16], change: KeyChange) {
        self.keys.push(MediaKey {
            conversation_id: conversation.to_vec(),
            call_id,
            change,
        });
    }

    /// The key changes since the last take, in order.
    pub fn take_keys(&mut self) -> Vec<MediaKey> {
        std::mem::take(&mut self.keys)
    }

    /// The Room's calls, the one known longest first.
    pub fn view(&self, conversation: &[u8]) -> Vec<CallView> {
        let mut calls: Vec<_> = (self.calls.iter())
            .filter(|((c, _), _)| c == conversation)
            .collect();
        calls.sort_by_key(|(_, call)| call.since_ms);
        (calls.into_iter())
            .map(|((_, id), call)| CallView {
                call_id: *id,
                joined: call.joined(),
                others: call.devices().copied().collect(),
                accounts: Vec::new(),
                contacts: Vec::new(),
                joins: call.joins().collect(),
                join: call.me.as_ref().map(|m| m.p.join),
                starter: call.starter,
            })
            .collect()
    }
}
