// SPDX-License-Identifier: MPL-2.0
//! The storage pool on this device (ADR-0419): the PoolKey, this device's own file list, the other devices' lists it has
//! read, and the typed operations the host drives it with. Core does no I/O: it says what to write and what each store
//! should hold, and the host moves the sealed bytes and says what arrived.
//!
//! Only a file of a message that is still here, is not view-once and has no disappearing timer is kept, and a file whose
//! message is deleted afterwards leaves the pool on the next operation (ADR-0419 decision 7). The pool's state is in no
//! backup and no export, and grants nothing.
use super::*;
use crate::pool::{
    self, FileEntry, FileList, Header, Id, KeySlot, Piece, PoolError, PoolKey, SLOT_FILES_CODE,
    SLOT_RECOVERY_KEY, Store,
};
use crate::recovery::RecoveryPolicy;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// A slot as this device holds it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SlotRec {
    kind: u64,
    epoch: u64,
    nonce: Hex,
    sealed: Hex,
}

impl SlotRec {
    fn of(s: &KeySlot) -> Self {
        SlotRec {
            kind: s.kind,
            epoch: s.epoch,
            nonce: hex(&s.nonce),
            sealed: hex(&s.sealed),
        }
    }
    fn slot(&self) -> Option<KeySlot> {
        Some(KeySlot {
            kind: self.kind,
            epoch: self.epoch,
            nonce: unhex(&self.nonce).ok()?.try_into().ok()?,
            sealed: unhex(&self.sealed).ok()?,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct OtherList {
    generation: u64,
    /// The list body, hex. Holds content keys.
    list: SecretHex,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolRec {
    pool_id: Hex,
    key: SecretHex,
    writer_id: Hex,
    generation: u64,
    slots: Vec<SlotRec>,
    /// This device's own list body, hex.
    own: SecretHex,
    /// Changed since the list object was last sealed.
    dirty: bool,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    others: BTreeMap<Hex, OtherList>,
    /// The files code, until the person says it is written down.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    code: Option<Vec<SecretHex>>,
    /// file_id -> the message a file of this device's list came from, to drop it when the message goes.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    sources: BTreeMap<Hex, String>,
    /// `blob_id/store_id` pairs found not to be there; local only.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    missing: BTreeSet<String>,
    /// The store id of this device as a place, while it keeps files (ADR-0464).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    device: Option<Hex>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", rename_all_fields = "camelCase")]
pub enum PoolOp {
    View,
    /// `secret`: the recovery key, needed when the account has one. Without it a files code is made.
    TurnOn {
        secret: Option<String>,
    },
    /// The files code is written down; it is not shown again.
    CodeSaved,
    /// Get the files back, or add this device: `objects` are the list objects of one store (hex).
    Join {
        secret: String,
        objects: Vec<String>,
    },
    /// Forget the pool on this device. The stores are not touched.
    TurnOff,
    AddStore {
        store: u64,
        label: String,
        location: String,
        /// Bytes; 0 for no cap.
        #[serde(default)]
        cap: u64,
    },
    ForgetStore {
        store_id: String,
    },
    /// Keep files on this device, or change how (ADR-0464). `durable`: the storage will not be cleared on its own.
    SetDevice {
        label: String,
        cap: u64,
        durable: bool,
    },
    /// Keep a file of a message; a large file's pieces are kept together.
    Keep {
        message_id: String,
        index: usize,
    },
    ForgetFile {
        file_id: String,
    },
    /// `store_id` now holds the piece.
    Stored {
        blob_id: String,
        store_id: String,
    },
    /// `store_id` was found not to hold the piece.
    Missing {
        blob_id: String,
        store_id: String,
    },
    /// List objects read from a store (hex).
    Absorb {
        objects: Vec<String>,
    },
    /// This device's sealed list, to write into every store under `name`.
    ListObject,
    /// The message a piece this device added came from, so the host can fetch its sealed bytes.
    Source {
        blob_id: String,
    },
    /// The sealed bytes of a piece from its plaintext, the same in every store.
    SealPiece {
        blob_id: String,
        plaintext: String,
    },
    /// The plaintext of a sealed piece read from a store.
    OpenPiece {
        blob_id: String,
        ciphertext: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolPieceView {
    pub blob_id: String,
    /// The name of the sealed piece within a store.
    pub name: String,
    pub size: u64,
    /// The sealed bytes' digest, which a direct request names (ADR-0466).
    pub digest: String,
    pub stores: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolFileView {
    pub file_id: String,
    pub name: String,
    pub media_type: String,
    pub size: u64,
    pub added_ms: u64,
    /// Places that hold the whole file.
    pub copies: usize,
    pub pieces: Vec<PoolPieceView>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolStoreView {
    pub store_id: String,
    pub store: u64,
    pub label: String,
    pub location: String,
    pub cap: u64,
    /// This is the device asking.
    pub mine: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolView {
    pub on: bool,
    /// The files code to write down, until `code_saved`.
    pub code: Option<Vec<String>>,
    /// The recovery key opens the files.
    pub recovery_key: bool,
    /// The account has a recovery key, so turning the pool on asks for it.
    pub needs_recovery_key: bool,
    pub pool_id: Option<String>,
    pub list_name: Option<String>,
    pub stores: Vec<PoolStoreView>,
    pub files: Vec<PoolFileView>,
    /// Sealed pieces of removed files, still to be deleted from the stores named.
    pub removed_pieces: Vec<PoolPieceView>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PoolReply {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub view: Option<PoolView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Sealed or opened bytes, hex.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bytes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index: Option<usize>,
    /// Why nothing was done: `off`, `already_on`, `wrong_key`, `no_recovery_key`, `not_found`, `not_kept`, `invalid`, `full`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub refused: Option<&'static str>,
}

fn refused(reason: &'static str) -> PoolReply {
    PoolReply {
        refused: Some(reason),
        ..PoolReply::default()
    }
}

fn id16(s: &str) -> Option<Id> {
    unhex(s).ok()?.try_into().ok()
}
fn id32(s: &str) -> Option<[u8; 32]> {
    unhex(s).ok()?.try_into().ok()
}

fn list_of(body: &str) -> FileList {
    unhex(body)
        .ok()
        .and_then(|b| FileList::from_body(&b).ok())
        .unwrap_or_default()
}

impl PoolRec {
    fn own_list(&self) -> FileList {
        list_of(&self.own)
    }

    fn set_own(&mut self, list: &FileList) {
        let body = SecretHex::from(hex(&list.to_body()));
        if body != self.own {
            self.own = body;
            self.dirty = true;
        }
    }

    fn lists(&self) -> Vec<FileList> {
        std::iter::once(self.own_list())
            .chain(self.others.values().map(|o| list_of(&o.list)))
            .collect()
    }

    fn union(&self) -> FileList {
        let mut all = pool::union(&self.lists());
        for p in all.files.iter_mut().flat_map(|f| f.pieces.iter_mut()) {
            let blob = hex(&p.blob_id);
            p.stores
                .retain(|s| !self.missing.contains(&format!("{blob}/{}", hex(s))));
        }
        all
    }

    fn pool_key(&self) -> Option<PoolKey> {
        id32(&self.key).map(PoolKey::from_bytes)
    }

    fn ids(&self) -> Option<([u8; 32], Id)> {
        Some((id32(&self.pool_id)?, id16(&self.writer_id)?))
    }

    /// Take a recovery-key slot made for a newer recovery key than ours.
    fn adopt(&mut self, slots: &[KeySlot]) {
        for s in slots.iter().filter(|s| s.kind == SLOT_RECOVERY_KEY) {
            let newer = self
                .slots
                .iter()
                .find(|m| m.kind == SLOT_RECOVERY_KEY)
                .is_none_or(|m| s.epoch > m.epoch);
            if newer {
                self.set_recovery_slot(SlotRec::of(s));
            }
        }
    }

    pub(super) fn set_recovery_slot(&mut self, slot: SlotRec) {
        self.slots.retain(|s| s.kind != SLOT_RECOVERY_KEY);
        self.slots.push(slot);
        self.dirty = true;
    }

    fn absorb(&mut self, objects: &[String]) {
        let Some(key) = self.pool_key() else { return };
        for object in objects {
            let Ok(bytes) = unhex(object) else { continue };
            let Ok((header, list)) = pool::open_list(&key, &bytes) else {
                continue;
            };
            if hex(&header.pool_id) != self.pool_id {
                continue;
            }
            self.adopt(&header.slots);
            let writer = hex(&header.writer_id);
            if writer == self.writer_id {
                // This device wrote a newer list than it remembers (restored state): never reuse a generation.
                if header.generation > self.generation {
                    let merged = pool::union([&self.own_list(), &list]);
                    self.generation = header.generation;
                    self.set_own(&merged);
                }
                continue;
            }
            if self
                .others
                .get(&writer)
                .is_some_and(|o| o.generation >= header.generation)
            {
                continue;
            }
            self.others.insert(
                writer,
                OtherList {
                    generation: header.generation,
                    list: SecretHex::from(hex(&list.to_body())),
                },
            );
        }
    }

    /// Add to this device's entry of the file holding `blob_id`, copying the entry from another device's list if needed.
    fn edit_piece(&mut self, blob_id: &[u8; 32], edit: impl Fn(&mut Piece)) -> bool {
        let holds = |f: &FileEntry| f.pieces.iter().any(|p| &p.blob_id == blob_id);
        let mut own = self.own_list();
        if !own.files.iter().any(holds) {
            let Some(file) = self.union().files.into_iter().find(holds) else {
                return false;
            };
            own.files.push(file);
        }
        own.files
            .iter_mut()
            .flat_map(|f| f.pieces.iter_mut())
            .filter(|p| &p.blob_id == blob_id)
            .for_each(edit);
        self.set_own(&own);
        true
    }

    fn view(&self) -> PoolView {
        let all = self.union();
        let Some((pool_id, writer)) = self.ids() else {
            return PoolView::default();
        };
        let piece = |p: &Piece| PoolPieceView {
            blob_id: hex(&p.blob_id),
            name: pool::piece_name(&pool_id, &p.blob_id),
            size: p.size,
            digest: hex(&p.digest),
            stores: p.stores.iter().map(|s| hex(s)).collect(),
        };
        let live: BTreeSet<[u8; 32]> = all
            .files
            .iter()
            .flat_map(|f| f.pieces.iter().map(|p| p.blob_id))
            .collect();
        let mut gone = BTreeMap::<[u8; 32], Piece>::new();
        for list in self.lists() {
            for f in list
                .files
                .iter()
                .filter(|f| all.removed.contains(&f.file_id))
            {
                for p in f.pieces.iter().filter(|p| !live.contains(&p.blob_id)) {
                    gone.entry(p.blob_id)
                        .and_modify(|have| have.stores.extend(p.stores.iter().copied()))
                        .or_insert_with(|| p.clone());
                }
            }
        }
        for p in gone.values_mut() {
            let blob = hex(&p.blob_id);
            p.stores
                .retain(|s| !self.missing.contains(&format!("{blob}/{}", hex(s))));
        }
        PoolView {
            on: true,
            code: self
                .code
                .as_ref()
                .map(|c| c.iter().map(|g| g.to_string()).collect()),
            recovery_key: self.slots.iter().any(|s| s.kind == SLOT_RECOVERY_KEY),
            needs_recovery_key: false,
            pool_id: Some(self.pool_id.clone()),
            list_name: Some(pool::list_name(&pool_id, &writer)),
            stores: all
                .stores
                .iter()
                .map(|s| PoolStoreView {
                    store_id: hex(&s.store_id),
                    store: s.kind,
                    label: s.label.clone(),
                    location: s.location.clone(),
                    cap: s.cap,
                    mine: self.device.as_ref() == Some(&hex(&s.store_id)),
                })
                .collect(),
            files: all
                .files
                .iter()
                .map(|f| PoolFileView {
                    file_id: hex(&f.file_id),
                    name: f.name.clone(),
                    media_type: f.media_type.clone(),
                    size: f.size(),
                    added_ms: f.added_ms,
                    copies: pool::copies(&all, f),
                    pieces: f.pieces.iter().map(piece).collect(),
                })
                .collect(),
            removed_pieces: gone
                .values()
                .filter(|p| !p.stores.is_empty())
                .map(piece)
                .collect(),
        }
    }
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    fn account_recovery(&self) -> Option<RecoveryPolicy> {
        self.st
            .app
            .recovery_policy
            .as_ref()
            .and_then(|h| unhex(h).ok())
            .and_then(|b| RecoveryPolicy::from_body(&b).ok())
            .filter(|p| p.recovery_key().is_some())
    }

    /// The references of the message's file at `index`, with every other piece when it is a large file (ADR-0422), or
    /// `None` when the message is gone, is view-once or disappears.
    fn pool_refs(
        &self,
        message_id: &str,
        index: usize,
    ) -> Option<Vec<crate::attach::AttachmentRef>> {
        let app = &self.st.app;
        let (files, pieced): (Vec<&AttachRec>, bool) =
            if let Some(record) = app.room_attachment(message_id) {
                let (room, id) = message_id.strip_prefix("room/")?.split_once('/')?;
                let m = app.group_msgs.get(room)?.iter().find(|m| m.id == id)?;
                if m.deleted || m.redacted || m.view_once.is_some() || m.expires_at_s != 0 {
                    return None;
                }
                let pieced = record
                    .extension
                    .as_deref()
                    .is_some_and(crate::present::has_pieces);
                (record.files().collect(), pieced)
            } else {
                let m = app
                    .relationships
                    .values()
                    .flat_map(|r| r.messages.iter())
                    .chain(app.relationship_history.values().flatten())
                    .find(|m| m.id == message_id)?;
                if m.deleted
                    || m.social.view_once.is_some()
                    || m.social.expires_at_s != 0
                    || m.social.timer_s != 0
                {
                    return None;
                }
                let pieced = m.ext.as_deref().is_some_and(crate::present::has_pieces);
                (m.attachments.iter().collect(), pieced)
            };
        let chosen: Vec<&AttachRec> = if pieced {
            files
        } else {
            vec![*files.get(index)?]
        };
        chosen.into_iter().map(rec_ref).collect()
    }

    /// Files whose message is gone leave the pool.
    fn pool_sweep(&mut self) {
        let Some(mut rec) = self.st.app.pool.take() else {
            return;
        };
        let gone: Vec<Hex> = rec
            .sources
            .iter()
            .filter(|(_, message)| self.pool_refs(message, 0).is_none())
            .map(|(file, _)| file.clone())
            .collect();
        if !gone.is_empty() {
            let mut own = rec.own_list();
            for file in gone {
                rec.sources.remove(&file);
                own.removed.extend(id16(&file));
            }
            rec.set_own(&own);
        }
        self.st.app.pool = Some(rec);
    }

    fn pool_new(&mut self, pool_id: [u8; 32], key: &PoolKey, slots: Vec<SlotRec>) -> PoolRec {
        PoolRec {
            pool_id: hex(&pool_id),
            key: SecretHex::from(hex(key.expose())),
            writer_id: hex(&self.rand16()),
            generation: 0,
            slots,
            own: SecretHex::from(hex(&FileList::default().to_body())),
            dirty: true,
            others: BTreeMap::new(),
            code: None,
            sources: BTreeMap::new(),
            missing: BTreeSet::new(),
            device: None,
        }
    }

    fn pool_turn_on(&mut self, secret: Option<String>) -> PoolReply {
        if self.st.app.pool.is_some() {
            return refused("already_on");
        }
        let pool_id = arr32(self.rng);
        let key = PoolKey::generate(self.rng);
        let policy = self.account_recovery();
        let (secret, kind, epoch, code) = match (secret, &policy) {
            (Some(text), Some(policy)) => match parse_recovery_key(&text) {
                Some(root) if pool::recovery_key_fits(&root, policy) => {
                    (root, SLOT_RECOVERY_KEY, policy.epoch(), None)
                }
                _ => return refused("wrong_key"),
            },
            (Some(_), None) => return refused("no_recovery_key"),
            (None, Some(_)) => return refused("wrong_key"),
            (None, None) => {
                let code = arr32(self.rng);
                (code, SLOT_FILES_CODE, 0, Some(recovery_groups(&code)))
            }
        };
        let secret = zeroize::Zeroizing::new(secret);
        let Ok(slot) = pool::seal_slot(self.rng, &secret, &pool_id, kind, epoch, &key) else {
            return refused("invalid");
        };
        let mut rec = self.pool_new(pool_id, &key, vec![SlotRec::of(&slot)]);
        rec.code = code;
        self.st.app.pool = Some(rec);
        PoolReply::default()
    }

    fn pool_join(&mut self, secret: &str, objects: &[String]) -> PoolReply {
        if self.st.app.pool.is_some() {
            return refused("already_on");
        }
        let Some(secret) = parse_recovery_key(secret).map(zeroize::Zeroizing::new) else {
            return refused("wrong_key");
        };
        let found = objects.iter().find_map(|o| {
            let bytes = unhex(o).ok()?;
            let header = pool::read_header(&bytes).ok()?;
            let key = pool::open_slots(&secret, &header.pool_id, &header.slots).ok()?;
            pool::open_list(&key, &bytes).ok()?;
            Some((header, key))
        });
        let Some((header, key)) = found else {
            return refused("wrong_key");
        };
        let slots = header.slots.iter().map(SlotRec::of).collect();
        let mut rec = self.pool_new(header.pool_id, &key, slots);
        rec.absorb(objects);
        self.st.app.pool = Some(rec);
        PoolReply::default()
    }

    /// Seal the pool's key for a recovery key being made; `None` while the pool is off.
    pub(super) fn pool_slot_for(&mut self, root: &[u8; 32], epoch: u64) -> Option<SlotRec> {
        let rec = self.st.app.pool.as_ref()?;
        let (pool_id, key) = (id32(&rec.pool_id)?, rec.pool_key()?);
        pool::seal_slot(self.rng, root, &pool_id, SLOT_RECOVERY_KEY, epoch, &key)
            .ok()
            .map(|s| SlotRec::of(&s))
    }

    pub(crate) fn pool_op(&mut self, op: PoolOp) -> PoolReply {
        self.pool_sweep();
        let reply = match op {
            PoolOp::View => PoolReply::default(),
            PoolOp::TurnOn { secret } => self.pool_turn_on(secret),
            PoolOp::Join { secret, objects } => self.pool_join(&secret, &objects),
            PoolOp::TurnOff => {
                self.st.app.pool = None;
                PoolReply::default()
            }
            op => {
                let Some(mut rec) = self.st.app.pool.take() else {
                    return refused("off");
                };
                let reply = self.pool_on_op(&mut rec, op);
                self.st.app.pool = Some(rec);
                reply
            }
        };
        // Operations that change what is shown answer with the view.
        if reply.refused.is_some() || reply.bytes.is_some() || reply.message_id.is_some() {
            return reply;
        }
        let view = match self.st.app.pool.as_ref() {
            Some(rec) => rec.view(),
            None => PoolView {
                needs_recovery_key: self.account_recovery().is_some(),
                ..PoolView::default()
            },
        };
        PoolReply {
            view: Some(view),
            ..PoolReply::default()
        }
    }

    fn pool_on_op(&mut self, rec: &mut PoolRec, op: PoolOp) -> PoolReply {
        match op {
            PoolOp::CodeSaved => rec.code = None,
            PoolOp::AddStore {
                store,
                label,
                location,
                cap,
            } => {
                let known =
                    [pool::STORE_BEACON, pool::STORE_S3, pool::STORE_DRIVE].contains(&store);
                if !known
                    || label.len() > pool::MAX_LABEL_BYTES
                    || location.is_empty()
                    || location.len() > pool::MAX_LOCATION_BYTES
                {
                    return refused("invalid");
                }
                let all = rec.union();
                if all
                    .stores
                    .iter()
                    .any(|s| s.kind == store && s.location == location)
                {
                    return PoolReply::default();
                }
                if all.stores.len() >= pool::MAX_STORES {
                    return refused("full");
                }
                let mut own = rec.own_list();
                own.stores.push(Store {
                    store_id: self.rand16(),
                    kind: store,
                    label,
                    location,
                    cap,
                });
                rec.set_own(&own);
            }
            PoolOp::ForgetStore { store_id } => {
                let Some(id) = id16(&store_id) else {
                    return refused("not_found");
                };
                let mut own = rec.own_list();
                own.removed_stores.insert(id);
                rec.set_own(&own);
                if rec.device.as_ref() == Some(&hex(&id)) {
                    rec.device = None;
                }
            }
            PoolOp::SetDevice {
                label,
                cap,
                durable,
            } => {
                if label.len() > pool::MAX_LABEL_BYTES || cap == 0 {
                    return refused("invalid");
                }
                let kind = if durable {
                    pool::STORE_DEVICE
                } else {
                    pool::STORE_DEVICE_CLEARABLE
                };
                let all = rec.union();
                let mine = rec
                    .device
                    .as_deref()
                    .and_then(id16)
                    .filter(|id| !all.removed_stores.contains(id));
                let mut own = rec.own_list();
                match own.stores.iter_mut().find(|s| Some(s.store_id) == mine) {
                    Some(s) => {
                        s.kind = kind;
                        s.label = label;
                        s.cap = cap;
                    }
                    None => {
                        if all.stores.len() >= pool::MAX_STORES {
                            return refused("full");
                        }
                        // Random, not the DeviceID.
                        let store_id = self.rand16();
                        own.stores.push(Store {
                            store_id,
                            kind,
                            label,
                            location: format!("device:{}", hex(&store_id)),
                            cap,
                        });
                        rec.device = Some(hex(&store_id));
                    }
                }
                rec.set_own(&own);
            }
            PoolOp::Keep { message_id, index } => {
                let Some(refs) = self.pool_refs(&message_id, index) else {
                    return refused("not_kept");
                };
                let Some(first) = refs.first() else {
                    return refused("not_found");
                };
                let all = rec.union();
                if all
                    .files
                    .iter()
                    .any(|f| f.pieces.iter().any(|p| p.blob_id == first.blob_id))
                {
                    return PoolReply::default();
                }
                if refs.len() > pool::MAX_PIECES {
                    return refused("invalid");
                }
                let mut name = first.filename.clone().unwrap_or_default();
                while name.len() > pool::MAX_NAME_BYTES {
                    name.pop();
                }
                let file_id = self.rand16();
                let mut own = rec.own_list();
                own.files.push(FileEntry {
                    file_id,
                    name,
                    media_type: first.media_type.clone(),
                    added_ms: self.now_ms,
                    pieces: refs
                        .iter()
                        .map(|r| Piece {
                            blob_id: r.blob_id,
                            size: r.plaintext_size,
                            digest: r.ciphertext_digest,
                            key: r.key,
                            stores: BTreeSet::new(),
                        })
                        .collect(),
                });
                rec.set_own(&own);
                rec.sources.insert(hex(&file_id), message_id);
            }
            PoolOp::ForgetFile { file_id } => {
                let Some(id) = id16(&file_id) else {
                    return refused("not_found");
                };
                let mut own = rec.own_list();
                own.removed.insert(id);
                rec.set_own(&own);
                rec.sources.remove(&file_id);
            }
            PoolOp::Stored { blob_id, store_id } => {
                let (Some(blob), Some(store)) = (id32(&blob_id), id16(&store_id)) else {
                    return refused("not_found");
                };
                // Nobody says what another device holds.
                if rec.another_device(&store) {
                    return refused("invalid");
                }
                rec.missing.remove(&format!("{blob_id}/{store_id}"));
                if !rec.edit_piece(&blob, |p| {
                    p.stores.insert(store);
                }) {
                    return refused("not_found");
                }
            }
            PoolOp::Missing { blob_id, store_id } => {
                let (Some(blob), Some(store)) = (id32(&blob_id), id16(&store_id)) else {
                    return refused("not_found");
                };
                if rec.another_device(&store) {
                    return refused("invalid");
                }
                // This device's own list is what others believe, so it stops claiming the piece there.
                if rec.device.as_ref() == Some(&hex(&store)) {
                    let mut own = rec.own_list();
                    own.files
                        .iter_mut()
                        .flat_map(|f| f.pieces.iter_mut())
                        .filter(|p| p.blob_id == blob)
                        .for_each(|p| {
                            p.stores.remove(&store);
                        });
                    rec.set_own(&own);
                }
                rec.missing
                    .insert(format!("{}/{}", hex(&blob), store_id.to_ascii_lowercase()));
            }
            PoolOp::Absorb { objects } => rec.absorb(&objects),
            PoolOp::ListObject => return self.pool_list_object(rec),
            PoolOp::Source { blob_id } => {
                let found = rec.own_list().files.iter().find_map(|f| {
                    let index = f.pieces.iter().position(|p| hex(&p.blob_id) == blob_id)?;
                    let message = rec.sources.get(&hex(&f.file_id))?;
                    Some((message.clone(), index, f.pieces.len()))
                });
                let Some((message_id, index, count)) = found else {
                    return refused("not_found");
                };
                // A single kept file may sit at any index of its message.
                let index = if count > 1 {
                    index
                } else {
                    (0..crate::attach::MAX_ATTACHMENTS)
                        .find(|i| {
                            self.pool_refs(&message_id, *i).is_some_and(|r| {
                                r.first().is_some_and(|r| hex(&r.blob_id) == blob_id)
                            })
                        })
                        .unwrap_or(0)
                };
                return PoolReply {
                    message_id: Some(message_id),
                    index: Some(index),
                    ..PoolReply::default()
                };
            }
            PoolOp::SealPiece { blob_id, plaintext } => {
                let (Some(piece), Ok(plain)) = (rec.piece(&blob_id), unhex(&plaintext)) else {
                    return refused("not_found");
                };
                let sealed = crate::attach::seal(&piece.key, &piece.blob_id, &plain);
                if crate::attach::ciphertext_digest(&sealed) != piece.digest {
                    return refused("invalid");
                }
                return PoolReply {
                    name: rec
                        .ids()
                        .map(|(pool_id, _)| pool::piece_name(&pool_id, &piece.blob_id)),
                    bytes: Some(hex(&sealed)),
                    ..PoolReply::default()
                };
            }
            PoolOp::OpenPiece {
                blob_id,
                ciphertext,
            } => {
                let (Some(piece), Ok(sealed)) = (rec.piece(&blob_id), unhex(&ciphertext)) else {
                    return refused("not_found");
                };
                let as_ref = crate::attach::AttachmentRef {
                    blob_id: piece.blob_id,
                    media_type: "application/octet-stream".into(),
                    plaintext_size: piece.size,
                    ciphertext_digest: piece.digest,
                    key: piece.key,
                    locations: Vec::new(),
                    filename: None,
                    width: None,
                    height: None,
                    duration_ms: None,
                    read_cap: None,
                };
                let Ok(plain) = as_ref.open(&sealed) else {
                    return refused("invalid");
                };
                return PoolReply {
                    bytes: Some(hex(&plain)),
                    ..PoolReply::default()
                };
            }
            PoolOp::View | PoolOp::TurnOn { .. } | PoolOp::Join { .. } | PoolOp::TurnOff => {}
        }
        PoolReply::default()
    }

    fn pool_list_object(&mut self, rec: &mut PoolRec) -> PoolReply {
        let (Some((pool_id, writer_id)), Some(key)) = (rec.ids(), rec.pool_key()) else {
            return refused("invalid");
        };
        if rec.dirty {
            rec.generation += 1;
            rec.dirty = false;
        }
        let header = Header {
            pool_id,
            writer_id,
            generation: rec.generation,
            slots: rec.slots.iter().filter_map(SlotRec::slot).collect(),
        };
        match pool::seal_list(self.rng, &key, &header, &rec.own_list()) {
            Ok(object) => PoolReply {
                name: Some(pool::list_name(&pool_id, &writer_id)),
                bytes: Some(hex(&object)),
                ..PoolReply::default()
            },
            Err(PoolError::TooLarge) => refused("full"),
            Err(_) => refused("invalid"),
        }
    }
}

impl PoolRec {
    fn another_device(&self, store: &Id) -> bool {
        self.device.as_ref() != Some(&hex(store))
            && self
                .union()
                .stores
                .iter()
                .any(|s| &s.store_id == store && pool::is_device(s.kind))
    }

    fn piece(&self, blob_id: &str) -> Option<Piece> {
        self.union()
            .files
            .into_iter()
            .flat_map(|f| f.pieces)
            .find(|p| hex(&p.blob_id) == blob_id)
    }
}
