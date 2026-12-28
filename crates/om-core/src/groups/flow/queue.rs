//! What a device does with a group's queue (ADR-0332, ADR-0420): after each step it keeps the epoch keys, hands the
//! registration capability on and turns the copies of one frame into one queued item. The host registers this device's
//! pair, writes the items and reads the queue with what [`AppState::group_queue_work`] returns.

use super::super::carriage::{self as cg, FrameBody, OutItem, OutTarget};
use super::super::queue::{self, LOCAL_MAGIC, QueueHome, RoomQueue};
use super::{GroupCtx, GroupWire, Intent, R, h, un};
use crate::crypto::rng::{CryptoRng, RngCore, arr32};
use crate::crypto::{hex, unhex};
use crate::groups::carry::CarryEnv;
use crate::groups::{GroupError, Principal, op};
use crate::state::AppState;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Arc;

/// The random source of a group step, which the host's is: a CSPRNG.
struct StepRng<'a>(&'a mut dyn RngCore);

impl RngCore for StepRng<'_> {
    fn next_u32(&mut self) -> u32 {
        self.0.next_u32()
    }
    fn next_u64(&mut self) -> u64 {
        self.0.next_u64()
    }
    fn fill_bytes(&mut self, dest: &mut [u8]) {
        self.0.fill_bytes(dest);
    }
}

impl CryptoRng for StepRng<'_> {}

/// Replace the queue's registration capability on the Beacon.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueRotate {
    pub cap: String,
    pub new_cap: String,
}

/// One item still to write.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueWrite {
    /// The outbox item, reported with `group_outbox_done`.
    pub id: u64,
    pub item: String,
}

/// What the host owes one group's queue, in the order to do it: replace the capability, revoke, register, write, read.
/// Every capability and name is hex.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueWork {
    pub conversation_id: String,
    pub url: String,
    pub queue: String,
    /// The registration capability, for `revoke` and `register`.
    pub cap: Option<String>,
    pub rotate: Option<QueueRotate>,
    /// Handles to revoke.
    pub revoke: Vec<String>,
    /// This device's `[handle, read, write]`, while the Beacon has not confirmed them.
    pub register: Option<[String; 3]>,
    pub write_cap: Option<String>,
    pub writes: Vec<QueueWrite>,
    pub read_cap: Option<String>,
    /// Read what came after this item.
    pub after: u64,
    /// Devices in the group.
    pub devices: usize,
    /// The doorbell route to give the Beacon, or to take back.
    pub bell: Option<QueueBell>,
}

/// This device's doorbell route at the Beacon (ADR-0332 rule 6). An empty `relay_uri` takes it back.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueBell {
    /// This device's own Beacon, and the deposit capability of its route for the group there (hex).
    pub relay_uri: String,
    pub cap: String,
    /// What to report back once the Beacon took it; empty after taking it back.
    pub mark: String,
}

/// What the host did of one [`QueueWork`].
#[derive(Clone, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct QueueDone {
    pub rotated: bool,
    pub revoked: Vec<String>,
    pub registered: bool,
    /// The Beacon refused this device's pair: register again.
    pub lost: bool,
    /// The `mark` of the doorbell route the Beacon took.
    pub bell: Option<String>,
}

/// The frames every member gets alike.
fn queueable(wire: &GroupWire) -> Option<&str> {
    match wire {
        GroupWire::App {
            conversation_id, ..
        }
        | GroupWire::Commit {
            conversation_id, ..
        }
        | GroupWire::KeyUpdate {
            conversation_id, ..
        }
        | GroupWire::Migration {
            conversation_id, ..
        }
        | GroupWire::Recovery {
            conversation_id, ..
        }
        | GroupWire::QueueAccess {
            conversation_id, ..
        } => Some(conversation_id),
        _ => None,
    }
}

/// The devices (hex) a Commit takes out: they get it directly, as their pairs may be revoked before they read.
fn taken_out(intent_hex: &str, dir: &BTreeDir) -> Vec<String> {
    let Some(intent) = unhex(intent_hex).ok().and_then(|b| Intent::decode(&b).ok()) else {
        return vec![];
    };
    match intent.operation {
        op::MEMBER_REMOVE | op::MEMBER_LEAVE | op::MEMBER_BAN => {
            let who = (intent.args.get(0))
                .and_then(|v| Principal::parse(v).ok())
                .map(|p| h(&p.id));
            dir.iter()
                .filter(|(_, r)| Some(&r.account) == who.as_ref())
                .map(|(d, _)| d.clone())
                .collect()
        }
        op::DEVICE_REMOVE_REVOKED => match intent.args.get(2) {
            Some(om_codec::Value::Bytes(d)) => vec![h(d)],
            _ => vec![],
        },
        _ => vec![],
    }
}

type BTreeDir = std::collections::BTreeMap<String, super::GroupDeviceRec>;

fn digest(frame: &[u8]) -> String {
    hex(&Sha256::digest(frame))
}

impl AppState {
    /// This device is adding `devices` to `conv`: once they are members, tell them the queue's capability.
    pub(super) fn group_queue_will_tell<'a>(
        &mut self,
        conv: &[u8],
        devices: impl Iterator<Item = &'a String>,
    ) {
        if let Some(q) = self.group_carriage.queues.get_mut(&h(conv)) {
            for d in devices {
                if !q.tell.contains(d) {
                    q.tell.push(d.clone());
                }
            }
        }
    }

    /// Run after every group step, while the MLS state is at hand. A group with no queue costs one flag test.
    pub fn group_queue_step(&mut self, ctx: &mut GroupCtx<'_>) {
        let rooms: Vec<String> = (self.groups.iter())
            .filter(|(k, g)| g.queue || self.group_carriage.queues.contains_key(*k))
            .map(|(k, _)| k.clone())
            .collect();
        let gone: Vec<String> = (self.group_carriage.queues.keys())
            .filter(|k| !self.groups.contains_key(*k))
            .cloned()
            .collect();
        for room in gone {
            self.group_carriage.queues.remove(&room);
        }
        for room in rooms {
            // A group this device cannot read now (left, or mid-recovery) keeps what it holds.
            let _ = self.group_queue_room(ctx, &room);
        }
    }

    fn group_queue_room(&mut self, ctx: &mut GroupCtx<'_>, room: &str) -> R<()> {
        let conv = un(room)?;
        let g = self.group_state(&conv)?;
        if g.queue_home().is_none() {
            // Turned off, after this device had used it. (One just named is not merged yet.)
            if self
                .group_carriage
                .queues
                .get(room)
                .is_some_and(|q| q.registered)
            {
                self.group_carriage.queues.remove(room);
            }
            return Ok(());
        }
        let gid = self.group_mls_id(&conv)?;
        let epoch = ctx.engine.epoch(&gid).map_err(|e| GroupError(e.0))?;
        // Exported once an epoch: each export loads the whole MLS group.
        let have = self
            .group_carriage
            .queues
            .get(room)
            .and_then(|q| q.key(epoch));
        let key: [u8; 32] = match have {
            Some(key) => key,
            None => ctx
                .engine
                .export_secret(&gid, queue::EXPORT_LABEL, &conv, 32)
                .map_err(|e| GroupError(e.0))?
                .try_into()
                .map_err(|_| GroupError("export_failed"))?,
        };
        let dir = self.group_dir(&conv);
        let me = h(ctx.engine.device_id());
        let mut q = self.group_carriage.queues.remove(room).unwrap_or_default();
        let now_s = ctx.now_ms / 1000;
        q.devices = dir.len();
        q.told
            .retain(|(d, at)| dir.contains_key(d) && at.saturating_add(queue::RETELL_S) > now_s);
        q.remember_key(epoch, &key);
        if q.read.is_none() && q.cap.is_some() {
            q.read = Some(hex(&arr32(&mut StepRng(&mut *ctx.rng))));
            q.write = Some(hex(&arr32(&mut StepRng(&mut *ctx.rng))));
            q.registered = false;
        }
        let out: Vec<String> = (q.watch.iter())
            .filter(|d| !dir.contains_key(*d))
            .cloned()
            .collect();
        let mut tell_all = false;
        if !out.is_empty() {
            q.watch.retain(|d| dir.contains_key(d));
            let queue_name = g.queue_home().map(|h| h.queue).unwrap_or_default();
            for d in &out {
                q.revoke.push(hex(&queue::handle(&queue_name, &un(d)?)));
            }
            if let Some(cap) = q.cap.clone() {
                let new = hex(&arr32(&mut StepRng(&mut *ctx.rng)));
                // A replacement not yet made keeps the capability the Beacon still holds.
                let old = q.rotate.take().map_or(cap, |(old, _)| old);
                q.rotate = Some((old, new.clone()));
                q.cap = Some(new);
                tell_all = true;
            }
        }
        if let Some(cap) = q.cap.clone() {
            let mut to: Vec<String> = vec![];
            if q.announce {
                to = dir.keys().filter(|d| **d != me).cloned().collect();
                q.announce = false;
            }
            for d in q.tell.iter().filter(|d| dir.contains_key(*d)) {
                q.told.retain(|(t, _)| t != d);
                q.told.push((d.clone(), now_s));
                to.push(d.clone());
            }
            q.tell.retain(|d| !dir.contains_key(d));
            if tell_all {
                to.extend(q.told.iter().map(|(d, _)| d.clone()));
            }
            to.sort();
            to.dedup();
            if tell_all || !to.is_empty() {
                let sealed = queue::seal_item(
                    &key,
                    &conv,
                    &unhex(&cap).map_err(|_| GroupError("record_corrupt"))?,
                    &mut StepRng(&mut *ctx.rng),
                )?;
                let wire = Arc::new(GroupWire::QueueAccess {
                    conversation_id: room.to_string(),
                    sealed: hex(&sealed),
                });
                if tell_all {
                    // Everybody reads it from the queue, under a key the removed device does not have.
                    let frame = cg::encode_frame(&FrameBody::QueueAccess { sealed })?;
                    let item = queue::seal_item(&key, &conv, &frame, &mut StepRng(&mut *ctx.rng))?;
                    q.remember_mine(&item);
                    let to = OutTarget::Queue {
                        conversation_id: room.to_string(),
                        item: hex(&item),
                        of: digest(&frame),
                    };
                    self.group_queue_push(to, wire.clone(), now_s);
                }
                for d in to {
                    if let Some(rec) = dir.get(&d) {
                        let to = OutTarget::Device {
                            account: rec.account.clone(),
                            device: d,
                        };
                        self.group_queue_push(to, wire.clone(), now_s);
                    }
                }
            }
        }
        self.group_queue_note_changes(room, &dir, &mut q);
        let result = self.group_queue_collect(ctx, room, &conv, &dir, &mut q, epoch);
        self.group_carriage.queues.insert(room.to_string(), q);
        result
    }

    fn group_queue_push(&mut self, to: OutTarget, wire: Arc<GroupWire>, now_s: u64) {
        let id = self.group_carriage.next_out;
        self.group_carriage.next_out += 1;
        self.group_carriage.outbox.push(OutItem {
            id,
            intent_id: None,
            to,
            wire,
            since_s: now_s,
        });
    }

    /// Keep whom the queued Commits of `room` take out, so that they are shut out of the queue once gone.
    fn group_queue_note_changes(&self, room: &str, dir: &BTreeDir, q: &mut RoomQueue) {
        let mut seen: Option<&Arc<GroupWire>> = None;
        for item in &self.group_carriage.outbox {
            let GroupWire::Commit {
                conversation_id,
                intent,
                ..
            } = &*item.wire
            else {
                continue;
            };
            if conversation_id != room
                || !matches!(item.to, OutTarget::Device { .. })
                || seen.is_some_and(|w| Arc::ptr_eq(w, &item.wire))
            {
                continue;
            }
            seen = Some(&item.wire);
            for d in taken_out(intent, dir) {
                if !q.watch.contains(&d) {
                    q.watch.push(d);
                }
            }
        }
    }

    /// Turn the copies of each queueable frame of `room` into one queued item, and seal again the items whose frame
    /// changed (ADR-0173 rule 3). Nothing changes while this device's pair is not confirmed.
    fn group_queue_collect(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        room: &str,
        conv: &[u8],
        dir: &BTreeDir,
        q: &mut RoomQueue,
        epoch: u64,
    ) -> R<()> {
        if !q.registered {
            return Ok(());
        }
        let device_id: [u8; 16] = ctx
            .engine
            .device_id()
            .try_into()
            .map_err(|_| GroupError("record_corrupt"))?;
        let account_id: [u8; 32] = ctx
            .my_account
            .as_slice()
            .try_into()
            .map_err(|_| GroupError("record_corrupt"))?;
        let items = std::mem::take(&mut self.group_carriage.outbox);
        let mut kept: Vec<OutItem> = Vec::with_capacity(items.len());
        // The wire last queued, so its other copies are dropped, and the devices it must still reach directly.
        let mut queued: Vec<(Arc<GroupWire>, Vec<String>)> = vec![];
        // A wire whose frame does not fit the queue: not built again for every copy.
        let mut direct_only: Vec<Arc<GroupWire>> = vec![];
        for item in items {
            if q.direct.contains(&item.id) {
                kept.push(item);
                continue;
            }
            let of_room = queueable(&item.wire) == Some(room);
            let target = match &item.to {
                // The capability sent to one device is for a device that cannot read the queue yet.
                OutTarget::Device { device, .. }
                    if of_room
                        && dir.contains_key(device)
                        && !matches!(*item.wire, GroupWire::QueueAccess { .. }) =>
                {
                    Some(device.clone())
                }
                OutTarget::Queue { .. } if of_room => None,
                _ => {
                    kept.push(item);
                    continue;
                }
            };
            if let Some(device) = &target
                && let Some((_, direct)) = queued.iter().find(|(w, _)| Arc::ptr_eq(w, &item.wire))
            {
                if direct.contains(device) {
                    kept.push(item);
                }
                continue;
            }
            if direct_only.iter().any(|w| Arc::ptr_eq(w, &item.wire))
                || (matches!(*item.wire, GroupWire::App { .. })
                    && self.group_has_revoked_leaf(conv))
            {
                kept.push(item);
                continue;
            }
            let frame = match &*item.wire {
                GroupWire::QueueAccess { sealed, .. } => {
                    cg::encode_frame(&FrameBody::QueueAccess {
                        sealed: unhex(sealed).map_err(|_| GroupError("record_corrupt"))?,
                    })
                }
                wire => {
                    let mut offers = vec![];
                    let mut rng = StepRng(&mut *ctx.rng);
                    let mut env = CarryEnv {
                        signer: ctx.signer,
                        device_id,
                        account_id,
                        rng: &mut rng,
                        offers: &mut offers,
                        now_s: ctx.now_ms / 1000,
                    };
                    self.carry_inner_frame(&mut env, wire)
                }
            };
            // A frame too large for the queue goes to each device, through a BlobStore.
            let Ok(frame) = frame else {
                direct_only.push(item.wire.clone());
                kept.push(item);
                continue;
            };
            let of = digest(&frame);
            if let OutTarget::Queue { of: had, .. } = &item.to
                && *had == of
            {
                kept.push(item);
                continue;
            }
            let key = q.key(epoch).ok_or(GroupError("export_failed"))?;
            let sealed = queue::seal_item(&key, conv, &frame, &mut StepRng(&mut *ctx.rng))?;
            q.remember_mine(&sealed);
            if target.is_some() {
                let mut direct = vec![];
                if let GroupWire::Commit { intent, .. } = &*item.wire {
                    direct = taken_out(intent, dir);
                    if target.as_ref().is_some_and(|d| direct.contains(d)) {
                        kept.push(item.clone());
                    }
                }
                queued.push((item.wire.clone(), direct));
            }
            kept.push(OutItem {
                to: OutTarget::Queue {
                    conversation_id: room.to_string(),
                    item: hex(&sealed),
                    of,
                },
                ..item
            });
        }
        q.direct.retain(|id| kept.iter().any(|o| o.id == *id));
        self.group_carriage.outbox = kept;
        Ok(())
    }

    /// What the host owes each group's queue. `device` is this device.
    pub fn group_queue_work(&self, device: &[u8]) -> Vec<QueueWork> {
        let mut out = vec![];
        for (room, q) in &self.group_carriage.queues {
            let Some(home) = un(room)
                .ok()
                .and_then(|c| self.group(&c).ok().flatten())
                .and_then(|g| g.queue_home())
            else {
                continue;
            };
            let writes = (self.group_carriage.outbox.iter())
                .filter_map(|o| match &o.to {
                    OutTarget::Queue {
                        conversation_id,
                        item,
                        ..
                    } if conversation_id == room => Some(QueueWrite {
                        id: o.id,
                        item: item.clone(),
                    }),
                    _ => None,
                })
                .collect();
            let register = match (&q.read, &q.write) {
                (Some(r), Some(w)) if !q.registered => Some([
                    hex(&queue::handle(&home.queue, device)),
                    r.clone(),
                    w.clone(),
                ]),
                _ => None,
            };
            let bell = q
                .registered
                .then(|| self.group_queue_bell(room, q, &home))
                .flatten();
            out.push(QueueWork {
                conversation_id: room.clone(),
                url: home.url,
                queue: hex(&home.queue),
                cap: q.cap.clone(),
                rotate: q.rotate.as_ref().map(|(cap, new_cap)| QueueRotate {
                    cap: cap.clone(),
                    new_cap: new_cap.clone(),
                }),
                revoke: q.revoke.clone(),
                register,
                write_cap: q.write.clone().filter(|_| q.registered),
                writes,
                read_cap: q.read.clone().filter(|_| q.registered),
                after: q.cursor,
                devices: q.devices,
                bell,
            });
        }
        out
    }

    /// What the Beacon still has to be told about ringing this device: the current route while alerts are on, or to take
    /// the one it has back once they are off.
    fn group_queue_bell(&self, room: &str, q: &RoomQueue, home: &QueueHome) -> Option<QueueBell> {
        if !q.alerts {
            return q.bell.is_some().then(|| QueueBell {
                relay_uri: String::new(),
                cap: String::new(),
                mark: String::new(),
            });
        }
        let entry = (self.group_carriage.mine.get(room)?.iter().rev())
            .find(|r| r.retired_at.is_none())?
            .entries
            .iter()
            .find(|e| !e.is_legacy())?;
        let mut d = Sha256::new();
        for part in [
            &home.queue[..],
            entry.relay_uri.as_bytes(),
            &entry.capability,
        ] {
            d.update(part);
            d.update([0]);
        }
        let mark = hex(&d.finalize()[..16]);
        (q.bell.as_ref() != Some(&mark)).then(|| QueueBell {
            relay_uri: entry.relay_uri.clone(),
            cap: hex(&entry.capability),
            mark,
        })
    }

    /// Whether this device asks to be alerted by this group while the app is closed.
    pub fn group_queue_alerts(&self, conv: &[u8]) -> bool {
        self.group_carriage
            .queues
            .get(&h(conv))
            .is_some_and(|q| q.alerts)
    }

    /// The person turned those alerts on or off.
    pub fn group_queue_set_alerts(&mut self, conv: &[u8], on: bool) -> R<()> {
        let q =
            (self.group_carriage.queues.get_mut(&h(conv))).ok_or(GroupError("delivery_direct"))?;
        q.alerts = on;
        Ok(())
    }

    pub fn group_queue_done(&mut self, conv: &[u8], done: &QueueDone) {
        let Some(q) = self.group_carriage.queues.get_mut(&h(conv)) else {
            return;
        };
        if done.rotated {
            q.rotate = None;
        }
        q.revoke.retain(|h| !done.revoked.contains(h));
        if done.registered && q.read.is_some() {
            q.registered = true;
        }
        if let Some(mark) = &done.bell {
            q.bell = (!mark.is_empty()).then(|| mark.clone());
        }
        if done.lost {
            q.registered = false;
            q.bell = None;
        }
    }

    /// The queue could not take these items: send each to every device instead.
    pub fn group_queue_fallback(&mut self, device: &[u8], ids: &[u64], now_s: u64) -> R<()> {
        let me = h(device);
        let (failed, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut self.group_carriage.outbox)
            .into_iter()
            .partition(|o| ids.contains(&o.id) && matches!(o.to, OutTarget::Queue { .. }));
        self.group_carriage.outbox = kept;
        for o in failed {
            let OutTarget::Queue {
                conversation_id, ..
            } = &o.to
            else {
                continue;
            };
            let first = self.group_carriage.next_out;
            for (d, rec) in self.group_dir(&un(conversation_id)?) {
                if d != me {
                    self.group_queue_push(
                        OutTarget::Device {
                            account: rec.account,
                            device: d,
                        },
                        o.wire.clone(),
                        now_s,
                    );
                }
            }
            let next = self.group_carriage.next_out;
            if let Some(q) = self.group_carriage.queues.get_mut(conversation_id) {
                q.direct.extend(first..next);
            }
        }
        Ok(())
    }

    /// An item read from a group's queue, as the ordinary receive path takes it; `None` for this device's own.
    pub fn group_queue_wrapper(&self, conv: &[u8], item: &[u8]) -> Option<Vec<u8>> {
        let q = self.group_carriage.queues.get(&h(conv))?;
        (!q.is_mine(item)).then(|| [LOCAL_MAGIC, conv, item].concat())
    }

    /// The item is dealt with: read after it from now on.
    pub fn group_queue_advance(&mut self, conv: &[u8], seq: u64) {
        if let Some(q) = self.group_carriage.queues.get_mut(&h(conv)) {
            q.cursor = q.cursor.max(seq);
        }
    }

    /// The Room and frame of a queued item. One no kept key opens (from before this device joined) is refused.
    pub(crate) fn group_queue_open(&self, rest: &[u8]) -> R<(String, Vec<u8>)> {
        let (conv, item) = rest
            .split_at_checked(32)
            .ok_or(GroupError("frame_invalid"))?;
        let room = h(conv);
        let q = (self.group_carriage.queues.get(&room)).ok_or(GroupError("unknown_route"))?;
        let frame = q
            .newest_keys()
            .find_map(|k| queue::open_item(&k, conv, item))
            .ok_or(GroupError("frame_invalid"))?;
        Ok((room, frame))
    }
}
