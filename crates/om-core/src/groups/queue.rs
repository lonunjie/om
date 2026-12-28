//! The group queue of a larger group (ADR-0332, ADR-0420): the admin names one Beacon in the signed group state, a
//! sender writes each frame there once and every device reads it.
//!
//! What the Beacon holds is the same frame a direct send carries, padded to the delivery buckets and sealed under a key
//! that every member of the current MLS epoch exports from the group. The Beacon sees neither the group, the epoch nor
//! the sender. Welcomes never go there: a joiner has no epoch key.
//!
//! Every device registers its own read and write pair with the group's registration capability, which travels only
//! between members: sealed under the epoch key, so a device that was removed can neither read nor forge it. The device
//! that commits a removal replaces the capability and revokes the removed devices' pairs.

use om_codec::Value;
use rand_core::{CryptoRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{GroupError, GroupState, R, err, map, req};
use crate::crypto::delivery::BUCKETS;
use crate::crypto::hex;
use crate::crypto::session::{aead_open, aead_seal};

/// The critical extension of `GroupControlState` that names the group's queue.
pub const EXTENSION: &str = "om.critical.group-delivery.v1";
/// The MLS exporter label of the key that seals queued frames; the context is the ConversationID.
pub const EXPORT_LABEL: &str = "OM-ROOM-FANOUT-v1";
/// Marks a queued item handed to the ordinary receive path: it is no wrapper of a route, and no wrapper starts with it.
pub const LOCAL_MAGIC: &[u8] = b"\0omq1";
const NONCE_LEN: usize = 12;
/// The longest Beacon base address a group state names.
pub const MAX_URL: usize = 256;
/// Epoch keys kept per group: the current one and the two before it.
const KEYS_KEPT: usize = 3;
/// Hashes of this device's own queued items kept, so reading them back changes nothing.
const MINE_KEPT: usize = 64;

/// The queue a group state names.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct QueueHome {
    /// The Beacon's base address.
    pub url: String,
    /// The queue's 32-byte name on that Beacon.
    pub queue: Vec<u8>,
}

impl QueueHome {
    pub(super) fn parse(v: &Value) -> R<Option<Self>> {
        let (url, queue) = (v.get(0), v.get(1));
        let (Some(url), Some(queue)) = (url, queue) else {
            // Neither: direct delivery. One without the other names no queue.
            return match (url, queue) {
                (None, None) => Ok(None),
                _ => err("delivery_invalid"),
            };
        };
        let (Value::Text(url), Value::Bytes(queue)) = (url, queue) else {
            return err("delivery_invalid");
        };
        if !url.starts_with("https://") || url.len() > MAX_URL || queue.len() != 32 {
            return err("delivery_invalid");
        }
        Ok(Some(QueueHome {
            url: url.clone(),
            queue: queue.clone(),
        }))
    }

    pub(super) fn value(home: Option<&Self>) -> Value {
        map(home.map_or_else(Vec::new, |h| {
            vec![
                (0, Value::Text(h.url.clone())),
                (1, Value::Bytes(h.queue.clone())),
            ]
        }))
    }
}

impl GroupState {
    fn delivery_entry(&self) -> Option<&Value> {
        let Some(Value::Map(m)) = &self.extensions else {
            return None;
        };
        m.iter()
            .find(|(k, _)| matches!(k, Value::Text(t) if t == EXTENSION))
            .map(|(_, e)| e)
    }

    /// The queue this group is delivered through; `None` for direct delivery.
    pub fn queue_home(&self) -> Option<QueueHome> {
        QueueHome::parse(req(self.delivery_entry()?, 1).ok()?)
            .ok()
            .flatten()
    }

    /// Write `home`, keeping every other extension as it is.
    pub(super) fn set_queue_home(&mut self, home: Option<&QueueHome>) {
        let mut m = match self.extensions.take() {
            Some(Value::Map(m)) => m,
            _ => vec![],
        };
        m.retain(|(k, _)| !matches!(k, Value::Text(t) if t == EXTENSION));
        if home.is_some() {
            m.push((
                Value::Text(EXTENSION.into()),
                map(vec![(0, Value::Bool(true)), (1, QueueHome::value(home))]),
            ));
        }
        self.extensions = (!m.is_empty()).then_some(Value::Map(m));
    }
}

/// A state that carries the extension names a queue that parses.
pub(super) fn validate(s: &GroupState) -> R<()> {
    match s.delivery_entry() {
        None => Ok(()),
        Some(e) => QueueHome::parse(req(e, 1)?)?
            .map(|_| ())
            .ok_or(GroupError("delivery_invalid")),
    }
}

/// What this device holds about one group's queue.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct RoomQueue {
    /// The registration capability (hex).
    pub cap: Option<String>,
    /// This device's read and write capabilities (hex).
    pub read: Option<String>,
    pub write: Option<String>,
    /// The Beacon confirmed this device's pair.
    pub registered: bool,
    /// The last item read.
    pub cursor: u64,
    /// `(epoch, key hex)`, newest last.
    pub keys: Vec<(u64, String)>,
    /// This device named the queue: once that is merged, every other device is told the capability.
    pub announce: bool,
    /// Devices (hex) this device added, to be told the capability.
    pub tell: Vec<String>,
    /// Devices (hex) a Commit of this device removes: once they are gone, their pairs are revoked and the capability
    /// replaced.
    pub watch: Vec<String>,
    /// Handles (hex) still to revoke.
    pub revoke: Vec<String>,
    /// `(old, new)` registration capability, still to replace on the Beacon.
    pub rotate: Option<(String, String)>,
    /// SHA-256 (hex) of items this device queued.
    pub mine: Vec<String>,
    /// Outbox items the queue did not take: they go to each device and are not queued again.
    pub direct: Vec<u64>,
    /// The person wants alerts from this group while the app is closed (ADR-0332 rule 6). Off until they choose it: the
    /// group's Beacon is then given the address of this device's own Beacon.
    pub alerts: bool,
    /// Which doorbell route the Beacon confirmed, as a digest; `None` while it holds none of this device's.
    pub bell: Option<String>,
    /// Devices (hex) this device told, and when (seconds). A capability replaced within [`RETELL_S`] of that is sent to
    /// them again directly, as they may not have registered yet.
    pub told: Vec<(String, u64)>,
    /// Devices in the group when this device last looked.
    pub devices: usize,
}

/// How long the queue keeps an item (home-api section 10).
pub const RETELL_S: u64 = 7 * 24 * 60 * 60;

impl RoomQueue {
    pub fn remember_key(&mut self, epoch: u64, key: &[u8; 32]) {
        if self.keys.iter().any(|(e, _)| *e == epoch) {
            return;
        }
        self.keys.push((epoch, hex(key)));
        let over = self.keys.len().saturating_sub(KEYS_KEPT);
        self.keys.drain(..over);
    }

    pub fn key(&self, epoch: u64) -> Option<[u8; 32]> {
        let (_, k) = self.keys.iter().find(|(e, _)| *e == epoch)?;
        crate::crypto::unhex(k).ok()?.try_into().ok()
    }

    /// The kept keys, newest first.
    pub fn newest_keys(&self) -> impl Iterator<Item = [u8; 32]> + '_ {
        self.keys
            .iter()
            .rev()
            .filter_map(|(_, k)| crate::crypto::unhex(k).ok()?.try_into().ok())
    }

    pub fn remember_mine(&mut self, item: &[u8]) {
        self.mine.push(hex(&Sha256::digest(item)));
        let over = self.mine.len().saturating_sub(MINE_KEPT);
        self.mine.drain(..over);
    }

    pub fn is_mine(&self, item: &[u8]) -> bool {
        let h = hex(&Sha256::digest(item));
        self.mine.contains(&h)
    }
}

/// The name under which a device's pair is registered on the queue: the same for every member, so any of them can
/// revoke it, and telling the Beacon nothing.
pub fn handle(queue: &[u8], device: &[u8]) -> [u8; 16] {
    let mut h = Sha256::new();
    h.update(b"OM-ROOM-HANDLE-v1");
    h.update(queue);
    h.update(device);
    let digest = h.finalize();
    digest[..16].try_into().expect("32-byte digest")
}

fn aad(conv: &[u8]) -> Vec<u8> {
    [b"OM-ROOM-ITEM-v1".as_slice(), conv].concat()
}

/// Seal one frame for the queue: a nonce, then the frame padded to a delivery bucket.
pub fn seal_item<Rg: RngCore + CryptoRng>(
    key: &[u8; 32],
    conv: &[u8],
    frame: &[u8],
    rng: &mut Rg,
) -> R<Vec<u8>> {
    let bucket = BUCKETS
        .iter()
        .copied()
        .find(|b| frame.len() + 4 <= *b)
        .ok_or(GroupError("room_too_large"))?;
    let mut plain = vec![0u8; bucket];
    plain[..4].copy_from_slice(&(frame.len() as u32).to_be_bytes());
    plain[4..4 + frame.len()].copy_from_slice(frame);
    let mut nonce = [0u8; NONCE_LEN];
    rng.fill_bytes(&mut nonce);
    let mut out = nonce.to_vec();
    out.extend(aead_seal(key, &nonce, &aad(conv), &plain));
    Ok(out)
}

/// The frame inside a queued item, if `key` opens it.
pub fn open_item(key: &[u8; 32], conv: &[u8], item: &[u8]) -> Option<Vec<u8>> {
    let (nonce, ct) = item.split_at_checked(NONCE_LEN)?;
    let plain = aead_open(key, nonce.try_into().ok()?, &aad(conv), ct).ok()?;
    let n = u32::from_be_bytes(plain.get(..4)?.try_into().ok()?) as usize;
    plain.get(4..4usize.checked_add(n)?).map(<[u8]>::to_vec)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crypto::rng::system_rng;

    #[test]
    fn items_open_only_with_their_key_and_group_and_are_padded() {
        let mut rng = system_rng();
        let (key, conv) = ([1u8; 32], [2u8; 32]);
        let item = seal_item(&key, &conv, b"frame", &mut rng).unwrap();
        assert_eq!(item.len(), NONCE_LEN + BUCKETS[0] + 16);
        assert_eq!(open_item(&key, &conv, &item).unwrap(), b"frame");
        assert!(open_item(&[3u8; 32], &conv, &item).is_none());
        assert!(open_item(&key, &[4u8; 32], &item).is_none());
        assert!(open_item(&key, &conv, &item[..11]).is_none());
        let big = vec![7u8; BUCKETS[BUCKETS.len() - 1]];
        assert!(seal_item(&key, &conv, &big, &mut rng).is_err());
    }

    #[test]
    fn keys_and_own_items_are_bounded() {
        let mut q = RoomQueue::default();
        for e in 0..5 {
            q.remember_key(e, &[e as u8; 32]);
        }
        assert_eq!(q.keys.len(), KEYS_KEPT);
        assert!(q.key(1).is_none() && q.key(4) == Some([4u8; 32]));
        assert_eq!(q.newest_keys().next(), Some([4u8; 32]));
        for i in 0..80u32 {
            q.remember_mine(&i.to_be_bytes());
        }
        assert!(q.is_mine(&79u32.to_be_bytes()) && !q.is_mine(&0u32.to_be_bytes()));
    }

    #[test]
    fn handles_differ_by_queue_and_device() {
        assert_ne!(handle(&[1; 32], &[2; 32]), handle(&[1; 32], &[3; 32]));
        assert_ne!(handle(&[1; 32], &[2; 32]), handle(&[4; 32], &[2; 32]));
    }
}
