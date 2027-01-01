// SPDX-License-Identifier: MPL-2.0
//! The storage pool's sealed objects (ADR-0419, STORAGE_AND_BLOB_ARCHITECTURE). Pure: no I/O and no state; the host
//! moves the bytes.
//!
//! **PoolKey.** 32 random bytes, derived from no account, device or recovery key, granting no authority. It opens the
//! file lists and nothing else; each file piece has its own content key, which the lists carry.
//!
//! **One list per writer.** Every device writes only its own list object into every store. [`union`] merges them: a file
//! or a store that any list removed stays removed, whatever order the lists arrive in. No store needs locking or
//! compare-and-swap. A writer advances its `generation` each time it writes; a reader that remembers a newer one knows
//! the store served an old copy ([`FileList`] carries no such memory itself).
//!
//! **Key slots.** Each list object carries the PoolKey sealed to one secret per slot: the account's recovery key
//! (checked against the recovery policy with [`recovery_key_fits`], used and dropped) or a random files code. Never a
//! password a person chose: whoever holds the store holds the slot.
//!
//! **Object** (OM-CBOR map):
//!
//! ```text
//! 0  version = 1
//! 1  pool_id            bstr .size 32
//! 2  writer_id          bstr .size 16   random per device, not a device identifier
//! 3  generation         uint
//! 4  slots              [1*4 {0: kind, 1: nonce (12), 2: sealed PoolKey (48), 3: recovery epoch}]
//! 5  nonce              bstr .size 12
//! 6  ciphertext         AES-256-GCM-SIV over the padded list; AD = [OM-POOL-LIST-AEAD-AD-v1, 1, 2, 3, 4]
//! ```
//!
//! list key = HKDF-SHA-256(salt = pool_id, PoolKey, OM-POOL-LIST-KEY-v1); slot key = HKDF-SHA-256(salt = pool_id,
//! secret, OM-POOL-SLOT-RECOVERY-KEY-v1 or OM-POOL-SLOT-FILES-CODE-v1), sealed with AD = [OM-POOL-SLOT-AEAD-AD-v1,
//! pool_id, kind]. The plaintext is `u32 BE length || list || zeros`, a power of two from 4 KiB to 8 MiB.
//!
//! A file piece is sealed exactly as an attachment is ([`crate::attach::seal`]), so the sealed bytes are the same in
//! every store and a received attachment can be kept without sealing it again.
//!
//! The derivations here are new and have had no independent review.

use crate::crypto::PROFILE_V1;
use crate::crypto::cbor::{self, V};
use crate::crypto::kdf::hkdf_sha256;
use crate::crypto::rng::{CryptoRng, RngCore, arr32};
use crate::crypto::session::{aead_open, aead_seal};
use crate::recovery::{RecoveryPolicy, RecoveryRoot};
use std::collections::{BTreeMap, BTreeSet};

pub const LBL_LIST_KEY: &str = "OM-POOL-LIST-KEY-v1";
pub const LBL_LIST_AD: &str = "OM-POOL-LIST-AEAD-AD-v1";
pub const LBL_SLOT_RECOVERY: &str = "OM-POOL-SLOT-RECOVERY-KEY-v1";
pub const LBL_SLOT_CODE: &str = "OM-POOL-SLOT-FILES-CODE-v1";
pub const LBL_SLOT_AD: &str = "OM-POOL-SLOT-AEAD-AD-v1";

/// A slot opened by the account's recovery key.
pub const SLOT_RECOVERY_KEY: u64 = 1;
/// A slot opened by a files code.
pub const SLOT_FILES_CODE: u64 = 2;

/// R2 in the person's own Cloudflare account, reached through their own Beacon.
pub const STORE_BEACON: u64 = 1;
/// S3-compatible storage, including a NAS.
pub const STORE_S3: u64 = 2;
/// A device of the person's own that keeps files durably (not a cache).
pub const STORE_DEVICE: u64 = 3;
/// The person's Google Drive (ADR-0428).
pub const STORE_DRIVE: u64 = 4;
/// A device that keeps files in storage that may be cleared: listed, never counted as a copy (ADR-0464).
pub const STORE_DEVICE_CLEARABLE: u64 = 5;

/// A place that is one of the person's devices. Only that device says which pieces it holds (ADR-0464).
pub fn is_device(kind: u64) -> bool {
    kind == STORE_DEVICE || kind == STORE_DEVICE_CLEARABLE
}

/// The default target (ADR-0419 decision 5).
pub const TARGET_COPIES: usize = 2;

pub const MIN_BUCKET: usize = 4096;
pub const MAX_BUCKET: usize = 8 * 1024 * 1024;
const TAG_LEN: usize = 16;
/// Checked before any parsing.
pub const MAX_OBJECT_BYTES: usize = MAX_BUCKET + 4096;
pub const MAX_SLOTS: usize = 4;
pub const MAX_PIECES: usize = 32;
pub const MAX_STORES: usize = 16;
pub const MAX_NAME_BYTES: usize = 255;
pub const MAX_LOCATION_BYTES: usize = 2048;
pub const MAX_LABEL_BYTES: usize = 128;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PoolError {
    /// Not a pool object, or out of bounds.
    Malformed,
    /// A version or slot kind this Core does not know.
    Unsupported,
    /// The secret opens no slot, or the key does not open the list.
    WrongKey,
    /// The list does not fit the largest bucket.
    TooLarge,
}

pub type Id = [u8; 16];

/// Wiped on drop, never printed.
#[derive(Clone, PartialEq, Eq)]
pub struct PoolKey([u8; 32]);

impl core::fmt::Debug for PoolKey {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("PoolKey(<redacted>)")
    }
}

impl Drop for PoolKey {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.0);
    }
}

impl PoolKey {
    pub fn generate<R: RngCore + CryptoRng>(rng: &mut R) -> Self {
        PoolKey(arr32(rng))
    }
    pub fn from_bytes(b: [u8; 32]) -> Self {
        PoolKey(b)
    }
    /// For the device's own secret storage only.
    pub fn expose(&self) -> &[u8; 32] {
        &self.0
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeySlot {
    pub kind: u64,
    /// The recovery-policy epoch of the recovery key (0 for a files code): a reader keeps the newest.
    pub epoch: u64,
    pub nonce: [u8; 12],
    pub sealed: Vec<u8>,
}

#[derive(Clone, PartialEq, Eq)]
pub struct Piece {
    pub blob_id: [u8; 32],
    /// Plaintext bytes.
    pub size: u64,
    pub digest: [u8; 32],
    pub key: [u8; 32],
    pub stores: BTreeSet<Id>,
}

impl core::fmt::Debug for Piece {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.debug_struct("Piece")
            .field("size", &self.size)
            .field("stores", &self.stores.len())
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct FileEntry {
    pub file_id: Id,
    pub name: String,
    pub media_type: String,
    pub added_ms: u64,
    pub pieces: Vec<Piece>,
}

impl FileEntry {
    pub fn size(&self) -> u64 {
        self.pieces.iter().map(|p| p.size).sum()
    }
}

/// A store without its credentials.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Store {
    pub store_id: Id,
    pub kind: u64,
    /// The person's name for it.
    pub label: String,
    /// Where it is: host and bucket. Never a key or a token.
    pub location: String,
    /// The most the pool writes there, in bytes; 0 for no cap of its own (ADR-0419 decision 6).
    pub cap: u64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct FileList {
    pub files: Vec<FileEntry>,
    pub removed: BTreeSet<Id>,
    pub stores: Vec<Store>,
    pub removed_stores: BTreeSet<Id>,
}

/// What a list object says about itself. Readable without the key, so only trusted once [`open_list`] has succeeded.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Header {
    pub pool_id: [u8; 32],
    pub writer_id: Id,
    pub generation: u64,
    pub slots: Vec<KeySlot>,
}

/// The object's name within a store.
pub fn list_name(pool_id: &[u8; 32], writer_id: &Id) -> String {
    format!("pool/{}/list/{}", hex(pool_id), hex(writer_id))
}

/// The name of a sealed file piece within a store.
pub fn piece_name(pool_id: &[u8; 32], blob_id: &[u8; 32]) -> String {
    format!("pool/{}/piece/{}", hex(pool_id), hex(blob_id))
}

fn hex(b: &[u8]) -> String {
    b.iter().map(|x| format!("{x:02x}")).collect()
}

/// Is this the account's current recovery key? A typing mistake, or a key since replaced, is refused before a slot is
/// made with it (ADR-0419 decision 3).
pub fn recovery_key_fits(root: &[u8; 32], policy: &RecoveryPolicy) -> bool {
    policy
        .recovery_key()
        .is_some_and(|pk| RecoveryRoot::from_bytes(*root).auth_public_key(policy.epoch()) == pk)
}

fn slot_key(secret: &[u8; 32], pool_id: &[u8; 32], kind: u64) -> Result<[u8; 32], PoolError> {
    let label = match kind {
        SLOT_RECOVERY_KEY => LBL_SLOT_RECOVERY,
        SLOT_FILES_CODE => LBL_SLOT_CODE,
        _ => return Err(PoolError::Unsupported),
    };
    let mut out = [0u8; 32];
    hkdf_sha256(pool_id, secret, label.as_bytes(), &mut out);
    Ok(out)
}

fn slot_ad(pool_id: &[u8; 32], kind: u64) -> Vec<u8> {
    cbor::encode(&V::A(vec![
        V::T(LBL_SLOT_AD.into()),
        V::B(pool_id.to_vec()),
        V::U(kind),
    ]))
}

fn nonce<R: RngCore + CryptoRng>(rng: &mut R) -> [u8; 12] {
    let mut n = [0u8; 12];
    rng.fill_bytes(&mut n);
    n
}

/// Seal the PoolKey to `secret` (the RecoveryRoot, or the 32 bytes of a files code).
pub fn seal_slot<R: RngCore + CryptoRng>(
    rng: &mut R,
    secret: &[u8; 32],
    pool_id: &[u8; 32],
    kind: u64,
    epoch: u64,
    key: &PoolKey,
) -> Result<KeySlot, PoolError> {
    let mut k = slot_key(secret, pool_id, kind)?;
    let n = nonce(rng);
    let sealed = aead_seal(&k, &n, &slot_ad(pool_id, kind), &key.0);
    zeroize::Zeroize::zeroize(&mut k);
    Ok(KeySlot {
        kind,
        epoch,
        nonce: n,
        sealed,
    })
}

/// The PoolKey, if `secret` opens one of the slots. The kind is not asked: a recovery key and a files code are typed in
/// the same form.
pub fn open_slots(
    secret: &[u8; 32],
    pool_id: &[u8; 32],
    slots: &[KeySlot],
) -> Result<PoolKey, PoolError> {
    for slot in slots.iter().take(MAX_SLOTS) {
        let Ok(mut k) = slot_key(secret, pool_id, slot.kind) else {
            continue;
        };
        let opened = aead_open(&k, &slot.nonce, &slot_ad(pool_id, slot.kind), &slot.sealed);
        zeroize::Zeroize::zeroize(&mut k);
        if let Ok(mut plain) = opened {
            let key = <[u8; 32]>::try_from(plain.as_slice()).map(PoolKey);
            zeroize::Zeroize::zeroize(&mut plain);
            return key.map_err(|_| PoolError::Malformed);
        }
    }
    Err(PoolError::WrongKey)
}

fn list_key(key: &PoolKey, pool_id: &[u8; 32]) -> [u8; 32] {
    let mut out = [0u8; 32];
    hkdf_sha256(pool_id, &key.0, LBL_LIST_KEY.as_bytes(), &mut out);
    out
}

fn slots_v(slots: &[KeySlot]) -> V {
    V::A(
        slots
            .iter()
            .map(|s| {
                V::M(vec![
                    (0, V::U(s.kind)),
                    (1, V::B(s.nonce.to_vec())),
                    (2, V::B(s.sealed.clone())),
                    (3, V::U(s.epoch)),
                ])
            })
            .collect(),
    )
}

fn list_ad(h: &Header) -> Vec<u8> {
    cbor::encode(&V::A(vec![
        V::T(LBL_LIST_AD.into()),
        V::B(h.pool_id.to_vec()),
        V::B(h.writer_id.to_vec()),
        V::U(h.generation),
        slots_v(&h.slots),
    ]))
}

fn set_v(s: &BTreeSet<Id>) -> V {
    V::A(s.iter().map(|x| V::B(x.to_vec())).collect())
}

impl FileList {
    /// The unsealed list, for the writer's own secret storage.
    pub fn to_body(&self) -> Vec<u8> {
        let files = self
            .files
            .iter()
            .map(|f| {
                let pieces = f
                    .pieces
                    .iter()
                    .map(|p| {
                        V::M(vec![
                            (0, V::B(p.blob_id.to_vec())),
                            (1, V::U(p.size)),
                            (2, V::B(p.digest.to_vec())),
                            (
                                3,
                                V::M(vec![(0, V::U(PROFILE_V1)), (1, V::B(p.key.to_vec()))]),
                            ),
                            (4, set_v(&p.stores)),
                        ])
                    })
                    .collect();
                V::M(vec![
                    (0, V::B(f.file_id.to_vec())),
                    (1, V::T(f.name.clone())),
                    (2, V::T(f.media_type.clone())),
                    (3, V::U(f.added_ms)),
                    (4, V::A(pieces)),
                ])
            })
            .collect();
        let stores = self
            .stores
            .iter()
            .map(|s| {
                V::M(vec![
                    (0, V::B(s.store_id.to_vec())),
                    (1, V::U(s.kind)),
                    (2, V::T(s.label.clone())),
                    (3, V::T(s.location.clone())),
                    (4, V::U(s.cap)),
                ])
            })
            .collect();
        cbor::encode(&V::M(vec![
            (0, V::A(files)),
            (1, set_v(&self.removed)),
            (2, V::A(stores)),
            (3, set_v(&self.removed_stores)),
        ]))
    }

    pub fn from_body(body: &[u8]) -> Result<FileList, PoolError> {
        let v = cbor::decode(body).map_err(|_| PoolError::Malformed)?;
        let mut list = FileList {
            removed: set_of(field(&v, 1)?)?,
            removed_stores: set_of(field(&v, 3)?)?,
            ..FileList::default()
        };
        for f in array(field(&v, 0)?)? {
            let mut pieces = Vec::new();
            for p in array(field(f, 4)?)? {
                let key = field(p, 3)?;
                if field(key, 0)?.u().map_err(|_| PoolError::Malformed)? != PROFILE_V1 {
                    return Err(PoolError::Unsupported);
                }
                let size = uint(field(p, 1)?)?;
                let stores = set_of(field(p, 4)?)?;
                if size > crate::attach::HARD_MAX_PLAINTEXT || stores.len() > MAX_STORES {
                    return Err(PoolError::Malformed);
                }
                pieces.push(Piece {
                    blob_id: bytes(field(p, 0)?)?,
                    size,
                    digest: bytes(field(p, 2)?)?,
                    key: bytes(field(key, 1)?)?,
                    stores,
                });
            }
            let entry = FileEntry {
                file_id: bytes(field(f, 0)?)?,
                name: text(field(f, 1)?, MAX_NAME_BYTES)?,
                media_type: text(field(f, 2)?, 127)?,
                added_ms: uint(field(f, 3)?)?,
                pieces,
            };
            if entry.pieces.is_empty()
                || entry.pieces.len() > MAX_PIECES
                || !crate::attach::valid_media_type(&entry.media_type)
            {
                return Err(PoolError::Malformed);
            }
            list.files.push(entry);
        }
        for s in array(field(&v, 2)?)? {
            list.stores.push(Store {
                store_id: bytes(field(s, 0)?)?,
                kind: uint(field(s, 1)?)?,
                label: text(field(s, 2)?, MAX_LABEL_BYTES)?,
                location: text(field(s, 3)?, MAX_LOCATION_BYTES)?,
                cap: uint(field(s, 4)?)?,
            });
        }
        Ok(list)
    }
}

fn field(v: &V, key: u64) -> Result<&V, PoolError> {
    v.opt(key).ok_or(PoolError::Malformed)
}
fn array(v: &V) -> Result<&[V], PoolError> {
    v.a().map_err(|_| PoolError::Malformed)
}
fn uint(v: &V) -> Result<u64, PoolError> {
    v.u().map_err(|_| PoolError::Malformed)
}
fn bytes<const N: usize>(v: &V) -> Result<[u8; N], PoolError> {
    v.b()
        .ok()
        .and_then(|b| b.try_into().ok())
        .ok_or(PoolError::Malformed)
}
fn text(v: &V, max: usize) -> Result<String, PoolError> {
    match v.t() {
        Ok(s) if s.len() <= max => Ok(s.to_string()),
        _ => Err(PoolError::Malformed),
    }
}
fn set_of(v: &V) -> Result<BTreeSet<Id>, PoolError> {
    array(v)?.iter().map(bytes).collect()
}

fn bucket_for(len: usize) -> Option<usize> {
    let need = len
        .checked_add(4)?
        .max(MIN_BUCKET)
        .checked_next_power_of_two()?;
    (need <= MAX_BUCKET).then_some(need)
}

/// One writer's list object, sealed and padded.
pub fn seal_list<R: RngCore + CryptoRng>(
    rng: &mut R,
    key: &PoolKey,
    header: &Header,
    list: &FileList,
) -> Result<Vec<u8>, PoolError> {
    if header.slots.is_empty() || header.slots.len() > MAX_SLOTS {
        return Err(PoolError::Malformed);
    }
    let mut body = list.to_body();
    // What is written must read back.
    FileList::from_body(&body)?;
    let bucket = bucket_for(body.len()).ok_or(PoolError::TooLarge)?;
    let mut plain = Vec::with_capacity(bucket);
    plain.extend_from_slice(&(body.len() as u32).to_be_bytes());
    plain.append(&mut body);
    plain.resize(bucket, 0);
    let mut k = list_key(key, &header.pool_id);
    let n = nonce(rng);
    let ct = aead_seal(&k, &n, &list_ad(header), &plain);
    zeroize::Zeroize::zeroize(&mut k);
    zeroize::Zeroize::zeroize(&mut plain);
    Ok(cbor::encode(&V::M(vec![
        (0, V::U(1)),
        (1, V::B(header.pool_id.to_vec())),
        (2, V::B(header.writer_id.to_vec())),
        (3, V::U(header.generation)),
        (4, slots_v(&header.slots)),
        (5, V::B(n.to_vec())),
        (6, V::B(ct)),
    ])))
}

fn parse(object: &[u8]) -> Result<(Header, [u8; 12], Vec<u8>), PoolError> {
    if object.len() > MAX_OBJECT_BYTES {
        return Err(PoolError::Malformed);
    }
    let v = cbor::decode(object).map_err(|_| PoolError::Malformed)?;
    if uint(field(&v, 0)?)? != 1 {
        return Err(PoolError::Unsupported);
    }
    let mut slots = Vec::new();
    for s in array(field(&v, 4)?)? {
        let sealed = field(s, 2)?.b().map_err(|_| PoolError::Malformed)?;
        if sealed.len() != 32 + TAG_LEN {
            return Err(PoolError::Malformed);
        }
        slots.push(KeySlot {
            kind: uint(field(s, 0)?)?,
            nonce: bytes(field(s, 1)?)?,
            sealed: sealed.to_vec(),
            epoch: uint(field(s, 3)?)?,
        });
    }
    if slots.is_empty() || slots.len() > MAX_SLOTS {
        return Err(PoolError::Malformed);
    }
    let ct = field(&v, 6)?.b().map_err(|_| PoolError::Malformed)?;
    let header = Header {
        pool_id: bytes(field(&v, 1)?)?,
        writer_id: bytes(field(&v, 2)?)?,
        generation: uint(field(&v, 3)?)?,
        slots,
    };
    Ok((header, bytes(field(&v, 5)?)?, ct.to_vec()))
}

/// The header of a list object, for [`open_slots`] on a device that has no PoolKey yet. Unauthenticated until
/// [`open_list`] succeeds on the same bytes.
pub fn read_header(object: &[u8]) -> Result<Header, PoolError> {
    parse(object).map(|(h, _, _)| h)
}

pub fn open_list(key: &PoolKey, object: &[u8]) -> Result<(Header, FileList), PoolError> {
    let (header, n, ct) = parse(object)?;
    let mut k = list_key(key, &header.pool_id);
    let opened = aead_open(&k, &n, &list_ad(&header), &ct);
    zeroize::Zeroize::zeroize(&mut k);
    let mut plain = opened.map_err(|_| PoolError::WrongKey)?;
    let list = read_padded(&plain);
    zeroize::Zeroize::zeroize(&mut plain);
    Ok((header, list?))
}

fn read_padded(plain: &[u8]) -> Result<FileList, PoolError> {
    let len = plain
        .get(..4)
        .map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as usize)
        .ok_or(PoolError::Malformed)?;
    if bucket_for(len) != Some(plain.len()) || plain[4 + len..].iter().any(|b| *b != 0) {
        return Err(PoolError::Malformed);
    }
    FileList::from_body(&plain[4..4 + len])
}

/// Every list merged. A removal wins over an addition, so the result does not depend on the order the lists arrive in.
/// Copies of a piece are the union of what the lists say, less removed stores. A device's pieces are taken only from the
/// list that describes it, which is its own.
pub fn union<'a>(lists: impl IntoIterator<Item = &'a FileList>) -> FileList {
    let mut removed = BTreeSet::new();
    let mut removed_stores = BTreeSet::new();
    let mut files = BTreeMap::<Id, FileEntry>::new();
    let mut stores = BTreeMap::<Id, Store>::new();
    // For each device, the pieces its own list says it holds.
    let mut held = BTreeMap::<Id, BTreeSet<[u8; 32]>>::new();
    for list in lists {
        for s in list.stores.iter().filter(|s| is_device(s.kind)) {
            held.entry(s.store_id).or_default().extend(
                list.files
                    .iter()
                    .flat_map(|f| f.pieces.iter())
                    .filter(|p| p.stores.contains(&s.store_id))
                    .map(|p| p.blob_id),
            );
        }
        removed.extend(list.removed.iter().copied());
        removed_stores.extend(list.removed_stores.iter().copied());
        for s in &list.stores {
            // Two descriptions of one store (a rename): the same one wins whatever the order.
            let keep = stores
                .get(&s.store_id)
                .is_some_and(|old| (&old.label, &old.location) >= (&s.label, &s.location));
            if !keep {
                stores.insert(s.store_id, s.clone());
            }
        }
        for f in &list.files {
            match files.get_mut(&f.file_id) {
                None => {
                    files.insert(f.file_id, f.clone());
                }
                // Another device's copy of the same file: only where its pieces are is added.
                Some(have) => {
                    for p in &f.pieces {
                        if let Some(mine) = have.pieces.iter_mut().find(|m| {
                            m.blob_id == p.blob_id && m.digest == p.digest && m.key == p.key
                        }) {
                            mine.stores.extend(p.stores.iter().copied());
                        }
                    }
                }
            }
        }
    }
    files.retain(|id, _| !removed.contains(id));
    stores.retain(|id, _| !removed_stores.contains(id));
    let mut files: Vec<FileEntry> = files.into_values().collect();
    for p in files.iter_mut().flat_map(|f| f.pieces.iter_mut()) {
        let blob = p.blob_id;
        p.stores.retain(|s| {
            !removed_stores.contains(s) && held.get(s).is_none_or(|h| h.contains(&blob))
        });
    }
    FileList {
        files,
        removed,
        stores: stores.into_values().collect(),
        removed_stores,
    }
}

/// How many places that can fail separately hold the whole file: the fewest over its pieces. Two entries naming the
/// same location are one place. A store the list does not describe is not counted.
pub fn copies(list: &FileList, file: &FileEntry) -> usize {
    file.pieces
        .iter()
        .map(|p| {
            list.stores
                .iter()
                .filter(|s| p.stores.contains(&s.store_id) && s.kind != STORE_DEVICE_CLEARABLE)
                .map(|s| (s.kind, s.location.as_str()))
                .collect::<BTreeSet<_>>()
                .len()
        })
        .min()
        .unwrap_or(0)
}

#[cfg(all(test, feature = "insecure-test-rng"))]
mod tests {
    use super::*;
    use crate::crypto::rng::insecure_test_rng::InsecureTestRng;

    const POOL: [u8; 32] = [7; 32];

    fn store(n: u8) -> Store {
        Store {
            store_id: [n; 16],
            kind: STORE_S3,
            label: format!("store {n}"),
            location: format!("s{n}.example/bucket"),
            cap: 0,
        }
    }

    fn file(n: u8, stores: &[u8]) -> FileEntry {
        FileEntry {
            file_id: [n; 16],
            name: format!("video {n}.mp4"),
            media_type: "video/mp4".into(),
            added_ms: 1_000,
            pieces: vec![Piece {
                blob_id: [n; 32],
                size: 10,
                digest: [n ^ 1; 32],
                key: [n ^ 2; 32],
                stores: stores.iter().map(|s| [*s; 16]).collect(),
            }],
        }
    }

    fn sealed(rng: &mut InsecureTestRng, key: &PoolKey, list: &FileList) -> Vec<u8> {
        let slot = seal_slot(rng, &[3; 32], &POOL, SLOT_FILES_CODE, 0, key).unwrap();
        let header = Header {
            pool_id: POOL,
            writer_id: [9; 16],
            generation: 4,
            slots: vec![slot],
        };
        seal_list(rng, key, &header, list).unwrap()
    }

    #[test]
    fn a_new_device_reads_the_list_with_only_the_secret() {
        let mut rng = InsecureTestRng::from_label(b"pool-1");
        let key = PoolKey::generate(&mut rng);
        let list = FileList {
            files: vec![file(1, &[1, 2])],
            stores: vec![store(1), store(2)],
            ..FileList::default()
        };
        let object = sealed(&mut rng, &key, &list);
        let header = read_header(&object).unwrap();
        assert_eq!(
            open_slots(&[4; 32], &header.pool_id, &header.slots),
            Err(PoolError::WrongKey)
        );
        let found = open_slots(&[3; 32], &header.pool_id, &header.slots).unwrap();
        let (got_header, got) = open_list(&found, &object).unwrap();
        assert_eq!(got, list);
        assert_eq!(got_header.generation, 4);
        assert_eq!(copies(&got, &got.files[0]), 2);
    }

    #[test]
    fn size_shows_only_as_a_bucket_and_tampering_is_refused() {
        let mut rng = InsecureTestRng::from_label(b"pool-2");
        let key = PoolKey::generate(&mut rng);
        let one = sealed(&mut rng, &key, &FileList::default());
        let few = FileList {
            files: (1..5).map(|n| file(n, &[1])).collect(),
            stores: vec![store(1)],
            ..FileList::default()
        };
        assert_eq!(one.len(), sealed(&mut rng, &key, &few).len());
        let other = PoolKey::generate(&mut rng);
        assert_eq!(open_list(&other, &one).unwrap_err(), PoolError::WrongKey);
        // The generation is authenticated, so an old list cannot be passed off as newer.
        let mut header = read_header(&one).unwrap();
        header.generation = 5;
        let v = cbor::decode(&one).unwrap();
        let V::M(mut m) = v else { unreachable!() };
        m[3].1 = V::U(header.generation);
        assert_eq!(
            open_list(&key, &cbor::encode(&V::M(m))).unwrap_err(),
            PoolError::WrongKey
        );
        assert_eq!(read_header(&[0; 3]).unwrap_err(), PoolError::Malformed);
    }

    #[test]
    fn a_removal_wins_in_any_order_and_copies_add_up() {
        let a = FileList {
            files: vec![file(1, &[1]), file(2, &[1])],
            stores: vec![store(1)],
            ..FileList::default()
        };
        let b = FileList {
            files: vec![file(1, &[2])],
            stores: vec![store(2)],
            removed: BTreeSet::from([[2; 16]]),
            ..FileList::default()
        };
        let ab = union([&a, &b]);
        assert_eq!(ab, union([&b, &a]));
        // A list that still has the removed file does not bring it back.
        assert_eq!(union([&ab, &a]).files.len(), 1);
        assert_eq!(copies(&ab, &ab.files[0]), 2);
        let c = FileList {
            removed_stores: BTreeSet::from([[2; 16]]),
            ..FileList::default()
        };
        let abc = union([&a, &b, &c]);
        assert_eq!(copies(&abc, &abc.files[0]), 1);
    }

    #[test]
    fn a_device_says_what_it_holds_and_a_clearable_one_is_not_a_copy() {
        let device = |kind| Store {
            store_id: [8; 16],
            kind,
            label: "Android".into(),
            location: "device:08".into(),
            cap: 100,
        };
        // Another list still carries the device as a holder of the piece; the device's own list no longer does.
        let other = FileList {
            files: vec![file(1, &[1, 8])],
            stores: vec![store(1)],
            ..FileList::default()
        };
        let dropped = FileList {
            files: vec![file(1, &[])],
            stores: vec![device(STORE_DEVICE)],
            ..FileList::default()
        };
        let all = union([&other, &dropped]);
        assert_eq!(copies(&all, &all.files[0]), 1);
        let holds = |kind| FileList {
            files: vec![file(1, &[8])],
            stores: vec![device(kind)],
            ..FileList::default()
        };
        let durable = union([&other, &holds(STORE_DEVICE)]);
        assert_eq!(copies(&durable, &durable.files[0]), 2);
        let clearable = union([&other, &holds(STORE_DEVICE_CLEARABLE)]);
        assert_eq!(copies(&clearable, &clearable.files[0]), 1);
        assert_eq!(clearable.files[0].pieces[0].stores.len(), 2);
    }

    #[test]
    fn two_entries_for_one_place_are_one_copy() {
        let mut twin = store(2);
        twin.location = store(1).location;
        let list = FileList {
            files: vec![file(1, &[1, 2, 3])],
            stores: vec![store(1), twin],
            ..FileList::default()
        };
        assert_eq!(copies(&list, &list.files[0]), 1);
    }

    #[test]
    fn only_the_current_recovery_key_fits() {
        let root = [5u8; 32];
        let policy =
            RecoveryPolicy::default_for(RecoveryRoot::from_bytes(root).auth_public_key(2), 2);
        assert!(recovery_key_fits(&root, &policy));
        assert!(!recovery_key_fits(&[6; 32], &policy));
    }

    /// Pins both derivations: a change here makes stored files unreadable.
    #[test]
    fn derivations_are_fixed() {
        let slot = slot_key(&[3; 32], &POOL, SLOT_RECOVERY_KEY).unwrap();
        let code = slot_key(&[3; 32], &POOL, SLOT_FILES_CODE).unwrap();
        let list = list_key(&PoolKey::from_bytes([3; 32]), &POOL);
        assert_ne!(slot, code);
        assert_eq!(
            [hex(&slot), hex(&code), hex(&list)],
            [
                "07cadc0fac00b7e96e16522a959e567c9c5ab0f0e4f427fc98ce3eef66c77e34",
                "a7e3eb83559e0dcef1942e8158ecc9b056a0996d59be8eb6c84858d74dae824d",
                "c55c731bd688c5769f0c7b440e83e87acba54adb6a30ee3604ffcc6c606d7003",
            ]
        );
    }
}
