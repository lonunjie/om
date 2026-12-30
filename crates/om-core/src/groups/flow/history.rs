// SPDX-License-Identifier: MPL-2.0
//! Earlier messages for new members (GROUP_CHAT_ARCHITECTURE "Group history", ADR-0157, ADR-0161, ADR-0176 §2.5 and §3,
//! ADR-0431).
//!
//! When the group allows it, the device that invited a person builds `GroupHistoryBundle`s for them once they are in,
//! puts each in its BlobStore encrypted, and sends the `attachment-ref` over the 1:1 lane (event kind 27). The newcomer
//! checks the admission gates of ADR-0176 §3 and keeps the items in an archive of its own: they are never live messages,
//! never deduplicate one and never reach a Room reducer.
//!
//! What is left out, beyond the design's expired, deleted and redacted content (ADR-0431): anything with a disappearing
//! time, view-once files, polls, anything sent before the group began to share, and everything for a person who was in
//! the group before.

use super::{
    AppState, AttachRec, GroupCtx, GroupDeviceRec, GroupError, GroupReply, GroupState, GroupWire,
    InviteDir, InviteState, Outbound, Principal, R, RoomAttachment, Target, err, h, un,
};
use crate::attach::AttachmentRef;
use crate::crypto::rng::{RngCore, fill};
use crate::crypto::sig::{ROLE_DEVICE, ds_sig, envelope, open_envelope, signature_entry};
use crate::crypto::{PROFILE_V1, cbor};
use crate::groups::{GroupRec, a, b, digest_of, digest_value, req, u};
use crate::state::SecretHex;
use om_codec::{Value, encode};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// `DS-SIG` label of a signed `GroupHistoryBundle` (object type 31, role `device`, ADR-0176).
const LBL_HISTORY_SIG: &str = "OM-GROUP-HISTORY-BUNDLE-SIG-v1";
/// What the blob says it is. Never shown.
const MEDIA_TYPE: &str = "application/octet-stream";
/// Encoded items of one bundle: under the 64 KiB a signed body may hold (ADR-0176 finding F-27), with room to spare.
const MAX_BUNDLE_BYTES: usize = 56_000;
const MAX_BUNDLE_ITEMS: usize = 1024;
/// Bundles for one newcomer, the newest messages first.
const MAX_BUNDLES: usize = 4;
/// `text .size (1..4096)`.
const MAX_ITEM_TEXT: usize = 4096;
/// Bounds on what waits, on either side.
const MAX_WAITING: usize = 32;
/// Bundles a newcomer keeps for one group.
const MAX_ARCHIVE: usize = 8;
/// What waits longer than this is dropped.
const WAIT_TTL_S: u64 = 7 * 24 * 60 * 60;
/// The largest ciphertext a bundle may be: the object's `max_bytes` and the tag.
const MAX_CIPHERTEXT: u64 = 131_072 + crate::attach::TAG_LEN;
/// The id prefix an archived item's files are asked for under; no EventID (hex) begins with it.
pub(crate) const ARCHIVE_ID_PREFIX: &str = "earlier-";

/// Everything this device keeps about shared history. Additive in `AppState`.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupHistoryRec {
    /// Room -> the first epoch whose messages may be shared: when this device saw sharing turned on, or joined with it on.
    #[serde(default)]
    pub since: BTreeMap<String, u64>,
    /// Room -> the state this device joined with, which a bundle for it is bound to.
    #[serde(default)]
    pub joined: BTreeMap<String, GroupRec>,
    /// Room -> accounts this device saw leave. They get nothing if they come back.
    #[serde(default)]
    pub gone: BTreeMap<String, BTreeSet<String>>,
    /// Newcomers this device invited and owes their earlier messages.
    #[serde(default)]
    pub owed: Vec<HistoryOwed>,
    /// References received and not yet fetched.
    #[serde(default)]
    pub incoming: Vec<HistoryIncoming>,
    /// Room -> the accepted bundles.
    #[serde(default)]
    pub archive: BTreeMap<String, Vec<HistoryBundleRec>>,
}

impl GroupHistoryRec {
    pub fn is_empty(&self) -> bool {
        self == &Self::default()
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryOwed {
    pub room: String,
    /// The newcomer's account (hex).
    pub account: String,
    pub relationship: String,
    pub incarnation: String,
    /// The state of the Add, which the newcomer's Welcome carries.
    pub state_hash: String,
    pub epoch: u64,
    pub since_s: u64,
    /// Sealed and waiting for their receipts.
    #[serde(default)]
    pub bundles: Vec<HistoryOut>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryOut {
    pub blob_id: String,
    /// The `attachment-ref` (hex CBOR); it holds the content key.
    pub reference: SecretHex,
    #[serde(default)]
    pub stored: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryIncoming {
    pub relationship: String,
    pub room: String,
    pub reference: SecretHex,
    pub since_s: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryBundleRec {
    pub bundle_id: String,
    pub nonce: String,
    /// Who shared it: the only authorship the bundle proves.
    pub shared_by: String,
    pub items: Vec<HistoryItemRec>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryItemRec {
    /// The bundle-local id (hex).
    pub id: String,
    /// Who the sharer says wrote it (account hex); unproven.
    #[serde(default)]
    pub claimed_author: String,
    /// When the sharer says it was sent (seconds); unproven.
    #[serde(default)]
    pub claimed_time_s: u64,
    #[serde(default)]
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub files: Option<RoomAttachment>,
}

/// An archived item as the screen reads it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EarlierMessage {
    pub id: String,
    pub claimed_author: String,
    pub claimed_time_s: u64,
    pub text: String,
    /// The id the attachment API takes for its files.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub attachment_message_id: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<crate::api::AttachmentView>,
}

/// What one person shared with this device.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EarlierView {
    pub shared_by: String,
    pub messages: Vec<EarlierMessage>,
}

/// The fields of one item, without its id.
type Item = Vec<(u64, Value)>;

/// One blob to upload.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HistoryUpload {
    pub blob_id: [u8; 32],
    pub ciphertext: Vec<u8>,
}

/// One blob to fetch.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HistoryFetch {
    /// Names this entry to [`AppState::group_history_import`].
    pub id: String,
    /// The group (ConversationID hex).
    pub room: String,
    pub locations: Vec<String>,
    pub read_cap: Vec<u8>,
    pub digest: [u8; 32],
    pub length: u64,
}

fn map(pairs: Vec<(u64, Value)>) -> Value {
    Value::Map(
        pairs
            .into_iter()
            .map(|(k, v)| (Value::Uint(k), v))
            .collect(),
    )
}

fn read_ref(x: &SecretHex) -> Option<AttachmentRef> {
    AttachmentRef::from_v(&cbor::decode(&crate::crypto::unhex(x).ok()?).ok()?)
}

fn incoming_id(i: &HistoryIncoming) -> Option<String> {
    Some(h(&read_ref(&i.reference)?.blob_id))
}

fn cut(s: &str) -> &str {
    let mut end = s.len().min(MAX_ITEM_TEXT);
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

impl AppState {
    /// Follow a change of the canonical state: when sharing began, who left, and whom this device now owes.
    pub(super) fn group_history_after_change(
        &mut self,
        conv: &[u8],
        before: &GroupState,
        after: &GroupState,
        now_ms: u64,
    ) {
        let room = h(conv);
        let had: BTreeSet<&Principal> = before.membership.iter().map(|m| &m.principal).collect();
        let has: BTreeSet<&Principal> = after.membership.iter().map(|m| &m.principal).collect();
        if after.policy.history_policy == 1 {
            self.group_history.since.remove(&room);
            self.group_history.owed.retain(|o| o.room != room);
        } else if before.policy.history_policy == 1 {
            self.group_history
                .since
                .insert(room.clone(), after.mls_epoch_ref);
        }
        // Who was here before, seen now or already noted: decided before this change is noted.
        let added: Vec<_> = (after.membership.iter())
            .filter(|m| !had.contains(&m.principal))
            .collect();
        for m in &added {
            let account = h(&m.principal.id);
            let returning = (self.group_history.gone.get(&room))
                .is_some_and(|g| g.contains(&account))
                || (self.group_member_log.get(&room).into_iter().flatten())
                    .flat_map(|n| &n.changes)
                    .any(|c| c.field == "member_removed" && c.from == account);
            if after.policy.history_policy == 1
                || returning
                || m.principal.kind != crate::groups::PRINCIPAL_ACCOUNT
            {
                continue;
            }
            // Only the person who invited them, on the device that did, over the 1:1 it already has with them.
            let Some(inv) = (self.group_invites.values())
                .filter(|i| {
                    i.dir == InviteDir::Outgoing
                        && i.conversation_id == room
                        && i.peer_account == account
                        && i.own_device.is_none()
                        && i.invited_by.is_none()
                        && i.via_link.is_none()
                        && !matches!(i.state, InviteState::Declined | InviteState::Expired)
                })
                .max_by_key(|i| i.created_ms)
            else {
                continue;
            };
            let owed = HistoryOwed {
                room: room.clone(),
                account: account.clone(),
                relationship: inv.relationship_id.clone(),
                incarnation: h(&m.incarnation),
                state_hash: h(&after.hash()),
                epoch: after.mls_epoch_ref,
                since_s: now_ms / 1000,
                bundles: vec![],
            };
            (self.group_history.owed).retain(|o| !(o.room == room && o.account == account));
            if self.group_history.owed.len() < MAX_WAITING {
                self.group_history.owed.push(owed);
            }
        }
        for p in had.difference(&has) {
            self.group_history
                .gone
                .entry(room.clone())
                .or_default()
                .insert(h(&p.id));
            (self.group_history.owed).retain(|o| !(o.room == room && o.account == h(&p.id)));
        }
    }

    /// A Welcome installed `st`: keep what a bundle for this device will be bound to.
    pub(super) fn group_history_joined(&mut self, st: &GroupState) {
        let room = h(&st.conversation_id);
        self.group_history.gone.remove(&room);
        self.group_history
            .joined
            .insert(room.clone(), GroupRec::of(st));
        if st.policy.history_policy == 1 {
            self.group_history.since.remove(&room);
        } else {
            self.group_history.since.insert(room, st.mls_epoch_ref);
        }
    }

    pub(super) fn group_history_forget(&mut self, room: &str) {
        let x = &mut self.group_history;
        x.since.remove(room);
        x.joined.remove(room);
        x.gone.remove(room);
        x.archive.remove(room);
        x.owed.retain(|o| o.room != room);
        x.incoming.retain(|o| o.room != room);
    }

    /// Whether some newcomer's bundles wait to be sealed or uploaded.
    pub fn group_history_due(&self) -> bool {
        !self.group_history.owed.is_empty()
    }

    /// The items to share from `room`, oldest first, packed into at most [`MAX_BUNDLES`] bundles of the newest.
    fn group_history_items(&self, room: &str, g: &GroupState, now_s: u64) -> Vec<Vec<Item>> {
        let Some(&since) = self.group_history.since.get(room) else {
            return vec![];
        };
        let not_before_ms = match g.policy.history_window_seconds {
            Some(w) if g.policy.history_policy == 2 => now_s.saturating_sub(w) * 1000,
            _ => 0,
        };
        let shareable: Vec<_> = (self.group_msgs.get(room).into_iter().flatten())
            .filter(|m| {
                !m.deleted
                    && !m.redacted
                    && !m.not_sent
                    && m.expires_at_s == 0
                    && m.view_once.is_none()
                    && m.poll.is_none()
                    // A bot's would arrive looking like a person's (ADR-0446).
                    && !m.automated
                    && m.epoch >= since
                    && m.at_ms >= not_before_ms
            })
            .collect();
        let mut bundles: Vec<Vec<Item>> = vec![vec![]];
        let mut size = 0usize;
        // Newest first, so what does not fit is the oldest.
        for m in shareable.iter().rev() {
            let files: Vec<Value> = (self.group_attachments.get(room))
                .and_then(|r| r.get(&m.id))
                .into_iter()
                .flat_map(|x| x.files())
                .filter(|x| !x.direct)
                .filter_map(|x| {
                    let v = cbor::decode(&crate::crypto::unhex(&x.reference).ok()?).ok()?;
                    AttachmentRef::from_v(&v).filter(|r| !r.locations.is_empty())?;
                    om_codec::decode(&cbor::encode(&v), om_codec::Limits::OM, 65_536).ok()
                })
                .take(32)
                .collect();
            if m.text.is_empty() && files.is_empty() {
                continue;
            }
            // The id is filled in when the bundle is built.
            let mut item = vec![];
            if let Ok(a) = un(&m.sender_account) {
                item.push((2, Principal::account(a).value()));
            }
            item.push((3, Value::Uint(m.at_ms / 1000)));
            if !m.text.is_empty() {
                item.push((4, Value::Text(cut(&m.text).to_string())));
            }
            if !files.is_empty() {
                item.push((5, Value::Array(files)));
            }
            let n = encode(&map(item.clone())).len() + 40;
            if n > MAX_BUNDLE_BYTES {
                continue;
            }
            if size + n > MAX_BUNDLE_BYTES
                || bundles.last().is_some_and(|x| x.len() >= MAX_BUNDLE_ITEMS)
            {
                if bundles.len() == MAX_BUNDLES {
                    break;
                }
                bundles.push(vec![]);
                size = 0;
            }
            size += n;
            if let Some(x) = bundles.last_mut() {
                x.push(item);
            }
        }
        (bundles.into_iter().rev())
            .filter(|x| !x.is_empty())
            .map(|x| x.into_iter().rev().collect())
            .collect()
    }

    /// Seal what the oldest newcomer is owed. An empty answer means nothing waits; entries that no longer hold are dropped
    /// on the way. Calling it again before the receipts seals afresh.
    pub fn group_history_prepare(
        &mut self,
        ctx: &mut GroupCtx<'_>,
        device_id: &[u8; 16],
    ) -> R<Vec<HistoryUpload>> {
        let now_s = ctx.now_ms / 1000;
        while let Some(owed) = self.group_history.owed.first().cloned() {
            let conv = un(&owed.room)?;
            let g = self.group(&conv)?;
            let me = Principal::account(ctx.my_account.clone());
            let holds = g.as_ref().is_some_and(|g| {
                g.policy.history_policy != 1
                    && g.member(&me).is_some()
                    && g.membership.iter().any(|m| {
                        h(&m.principal.id) == owed.account && h(&m.incarnation) == owed.incarnation
                    })
            });
            let items = match &g {
                Some(g) if holds && now_s < owed.since_s.saturating_add(WAIT_TTL_S) => {
                    self.group_history_items(&owed.room, g, now_s)
                }
                _ => vec![],
            };
            if items.is_empty() {
                self.group_history.owed.remove(0);
                continue;
            }
            let mut uploads = vec![];
            let mut bundles = vec![];
            for list in items {
                let list: Vec<Value> = list
                    .into_iter()
                    .map(|rest| {
                        let mut m = vec![(0, Value::Bytes(rand(ctx.rng, 16)))];
                        m.extend(rest);
                        map(m)
                    })
                    .collect();
                let body = encode(&map(vec![
                    (0, Value::Uint(31)),
                    (1, Value::Uint(1)),
                    (2, Value::Bytes(rand(ctx.rng, 16))),
                    (3, Value::Bytes(conv.clone())),
                    (4, me.value()),
                    (5, Value::Bytes(device_id.to_vec())),
                    (6, Principal::account(un(&owed.account)?).value()),
                    (7, Value::Bytes(un(&owed.incarnation)?)),
                    (8, digest_value(&un(&owed.state_hash)?)),
                    (9, Value::Uint(owed.epoch)),
                    (10, Value::Bytes(rand(ctx.rng, 32))),
                    (11, Value::Array(list)),
                ]));
                let mut rnd = [0u8; 32];
                ctx.rng.fill_bytes(&mut rnd);
                let sig = ctx.signer.sign_with(
                    &ds_sig(LBL_HISTORY_SIG, PROFILE_V1, ROLE_DEVICE, device_id, &body),
                    rnd,
                );
                let signed = envelope(
                    body,
                    vec![signature_entry(device_id, PROFILE_V1, ROLE_DEVICE, sig)],
                );
                let mut blob_id = [0u8; 32];
                let mut key = [0u8; 32];
                ctx.rng.fill_bytes(&mut blob_id);
                ctx.rng.fill_bytes(&mut key);
                let ciphertext = crate::attach::seal(&key, &blob_id, &signed);
                let reference = AttachmentRef {
                    blob_id,
                    media_type: MEDIA_TYPE.into(),
                    plaintext_size: signed.len() as u64,
                    ciphertext_digest: crate::attach::ciphertext_digest(&ciphertext),
                    key,
                    locations: vec![],
                    filename: None,
                    width: None,
                    height: None,
                    duration_ms: None,
                    read_cap: None,
                };
                bundles.push(HistoryOut {
                    blob_id: h(&blob_id),
                    reference: h(&cbor::encode(&reference.to_v())).into(),
                    stored: false,
                });
                uploads.push(HistoryUpload {
                    blob_id,
                    ciphertext,
                });
            }
            self.group_history.owed[0].bundles = bundles;
            return Ok(uploads);
        }
        Ok(vec![])
    }

    /// The BlobStore stored one bundle. When all of a newcomer's are stored, their references go on the 1:1 lane.
    pub fn group_history_receipt(
        &mut self,
        blob_id: &[u8],
        receipt: &crate::host::BlobReceipt,
        now_s: u64,
    ) -> R<()> {
        let id = h(blob_id);
        let at = (self.group_history.owed.iter())
            .position(|o| o.bundles.iter().any(|x| x.blob_id == id))
            .ok_or(GroupError("history_unknown"))?;
        let one = (self.group_history.owed[at].bundles.iter_mut())
            .find(|x| x.blob_id == id)
            .ok_or(GroupError("history_unknown"))?;
        let mut r = read_ref(&one.reference).ok_or(GroupError("record_corrupt"))?;
        if receipt.digest != r.ciphertext_digest
            || receipt.locations.is_empty()
            || receipt.locations.len() > 8
            || !receipt
                .locations
                .iter()
                .all(|l| crate::attach::valid_location(l))
            || !(16..=64).contains(&receipt.read_cap.len())
        {
            return err("large_receipt_invalid");
        }
        r.locations = receipt.locations.clone();
        r.read_cap = Some(receipt.read_cap.clone());
        one.reference = h(&cbor::encode(&r.to_v())).into();
        one.stored = true;
        if !self.group_history.owed[at].bundles.iter().all(|x| x.stored) {
            return Ok(());
        }
        let owed = self.group_history.owed.remove(at);
        let out = (owed.bundles.into_iter())
            .map(|x| Outbound {
                to: Target::Relationship(owed.relationship.clone()),
                wire: std::sync::Arc::new(GroupWire::History {
                    conversation_id: owed.room.clone(),
                    reference: x.reference,
                }),
            })
            .collect();
        self.carry_outbox_add(
            &GroupReply {
                out,
                ..GroupReply::default()
            },
            now_s,
        )
    }

    /// A reference arrived over the 1:1 lane: keep it until its blob is fetched. It proves nothing yet.
    pub(super) fn group_history_in(
        &mut self,
        rel: &str,
        conversation_id: &str,
        reference: SecretHex,
        now_s: u64,
    ) -> R<()> {
        let r = read_ref(&reference).ok_or(GroupError("history_malformed"))?;
        if r.locations.is_empty()
            || r.read_cap.is_none()
            || r.plaintext_size.saturating_add(crate::attach::TAG_LEN) > MAX_CIPHERTEXT
        {
            return err("history_malformed");
        }
        let q = &mut self.group_history.incoming;
        q.retain(|i| now_s < i.since_s.saturating_add(WAIT_TTL_S));
        if q.iter().any(|i| i.reference == reference) {
            return Ok(());
        }
        if q.iter().filter(|i| i.relationship == rel).count() >= MAX_BUNDLES * 2
            || q.len() >= MAX_WAITING
        {
            return err("history_full");
        }
        q.push(HistoryIncoming {
            relationship: rel.to_string(),
            room: conversation_id.to_string(),
            reference,
            since_s: now_s,
        });
        Ok(())
    }

    /// The blobs to fetch: those of groups this device has joined. The others wait for their Welcome.
    pub fn group_history_wanted(&self) -> Vec<HistoryFetch> {
        (self.group_history.incoming.iter())
            .filter(|i| self.group_history.joined.contains_key(&i.room))
            .filter_map(|i| {
                let r = read_ref(&i.reference)?;
                Some(HistoryFetch {
                    id: h(&r.blob_id),
                    room: i.room.clone(),
                    locations: r.locations.clone(),
                    read_cap: r.read_cap.clone()?,
                    digest: r.ciphertext_digest,
                    length: r.plaintext_size + crate::attach::TAG_LEN,
                })
            })
            .collect()
    }

    /// The fetched blob of entry `id`: check it (ADR-0176 §3) and keep it, or drop it. Either way the entry is done; a
    /// `None` blob says the store has it no more.
    pub fn group_history_import(
        &mut self,
        my_account: &[u8],
        id: &str,
        blob: Option<&[u8]>,
    ) -> R<bool> {
        let at = (self.group_history.incoming.iter())
            .position(|i| incoming_id(i).as_deref() == Some(id))
            .ok_or(GroupError("history_unknown"))?;
        let entry = self.group_history.incoming.remove(at);
        let Some(blob) = blob else {
            return Ok(false);
        };
        Ok(self
            .group_history_accept(my_account, &entry, blob)
            .is_some())
    }

    /// The admission gates, in order (ADR-0176 §3). `None`: refused, or a duplicate; nothing is stored.
    fn group_history_accept(
        &mut self,
        my_account: &[u8],
        entry: &HistoryIncoming,
        blob: &[u8],
    ) -> Option<()> {
        let signed = read_ref(&entry.reference)?.open(blob).ok()?;
        let outer = cbor::decode(&signed).ok()?;
        let body = outer.get(1).ok()?.b().ok()?.to_vec();
        let signer = crate::groups::carriage::envelope_signer(&signed)?;
        let room = entry.room.as_str();
        let conv = un(room).ok()?;
        let dir: BTreeMap<String, GroupDeviceRec> = self.group_dir(&conv);
        // The signer is the author device, under the key the Room holds for it.
        let device = dir.get(&h(&signer))?;
        let pk = un(&device.pk).ok()?;
        open_envelope(
            &signed,
            LBL_HISTORY_SIG,
            PROFILE_V1,
            ROLE_DEVICE,
            &signer,
            &pk,
        )
        .ok()?;
        // Not revoked or quarantined under the sharer's account as this device knows it now.
        if !self.group_commit_authorized(room, &un(&device.account).ok()?, &signer, &pk) {
            return None;
        }
        crate::groups::registry()
            .check_body("GroupHistoryBundle", &body)
            .ok()?;
        let v = om_codec::decode(&body, om_codec::Limits::OM, 131_072).ok()?;
        crate::groups::validate_bundle_structure(&v).ok()?;
        let author = Principal::parse(req(&v, 4).ok()?).ok()?;
        let recipient = Principal::parse(req(&v, 6).ok()?).ok()?;
        let incarnation = b(req(&v, 7).ok()?).ok()?;
        if b(req(&v, 5).ok()?).ok()? != signer.to_vec()
            || b(req(&v, 3).ok()?).ok()? != conv
            || recipient.id != my_account
            || device.account != h(&author.id)
        {
            return None;
        }
        // Sent over the 1:1 of the person who signed it.
        let peer = &self.relationships.get(&entry.relationship)?.peer_account_id;
        if *peer != h(&author.id) {
            return None;
        }
        let now = self.group(&conv).ok()??;
        let joined = self.group_history.joined.get(room)?.open().ok()?;
        let bound = digest_of(req(&v, 8).ok()?).ok()?;
        let state = [&joined, &now]
            .into_iter()
            .find(|s| s.hash()[..] == bound[..])?;
        if u(req(&v, 9).ok()?).ok()? != state.mls_epoch_ref {
            return None;
        }
        let was = state.member(&recipient)?;
        if was.incarnation != incarnation || now.member(&recipient)?.incarnation != incarnation {
            return None;
        }
        if state.member(&author)?.incarnation != now.member(&author)?.incarnation {
            return None;
        }
        let bundle_id = h(&b(req(&v, 2).ok()?).ok()?);
        let nonce = h(&b(req(&v, 10).ok()?).ok()?);
        let mut items = vec![];
        for it in a(req(&v, 11).ok()?).ok()? {
            let mut files: Vec<AttachRec> = match it.get(5) {
                None => vec![],
                Some(x) => (a(x).ok()?.iter())
                    .filter_map(|f| {
                        let bytes = encode(f);
                        let r = AttachmentRef::from_v(&cbor::decode(&bytes).ok()?)?;
                        Some(AttachRec {
                            blob_id: h(&r.blob_id),
                            reference: h(&bytes).into(),
                            owner_cap: None,
                            request_id: None,
                            stored: false,
                            location: None,
                            expires_ms: 0,
                            ciphertext_len: r.plaintext_size + crate::attach::TAG_LEN,
                            direct: false,
                        })
                    })
                    .collect(),
            };
            let files = (!files.is_empty()).then(|| RoomAttachment {
                attachment: Some(files.remove(0)),
                more: files,
                extension: None,
                plain: true,
            });
            items.push(HistoryItemRec {
                id: h(&b(req(it, 0).ok()?).ok()?),
                claimed_author: (it.get(2))
                    .and_then(|x| Principal::parse(x).ok())
                    .map(|p| h(&p.id))
                    .unwrap_or_default(),
                claimed_time_s: it.get(3).and_then(|x| u(x).ok()).unwrap_or(0),
                text: match it.get(4) {
                    Some(Value::Text(t)) => t.clone(),
                    _ => String::new(),
                },
                files,
            });
        }
        let kept = self
            .group_history
            .archive
            .entry(room.to_string())
            .or_default();
        if kept.len() >= MAX_ARCHIVE
            || kept
                .iter()
                .any(|x| x.bundle_id == bundle_id || x.nonce == nonce)
        {
            return None;
        }
        kept.push(HistoryBundleRec {
            bundle_id,
            nonce,
            shared_by: h(&author.id),
            items,
        });
        Some(())
    }

    /// The files of an archived item, by the id [`EarlierMessage`] gave them.
    pub(super) fn group_history_attachment(&self, room: &str, id: &str) -> Option<&RoomAttachment> {
        let (bundle, item) = id.strip_prefix(ARCHIVE_ID_PREFIX)?.split_once('-')?;
        (self.group_history.archive.get(room)?.iter())
            .find(|x| x.bundle_id == bundle)?
            .items
            .iter()
            .find(|x| x.id == item)?
            .files
            .as_ref()
    }

    /// What was shared with this device in one group, per sharer, oldest first.
    pub(super) fn group_history_view(&self, room: &str) -> Vec<EarlierView> {
        let mut bundles: Vec<&HistoryBundleRec> = self
            .group_history
            .archive
            .get(room)
            .into_iter()
            .flatten()
            .collect();
        // Bundles of one sharing arrive in any order: their first message orders them.
        bundles.sort_by_key(|x| x.items.first().map_or(0, |i| i.claimed_time_s));
        let mut out: Vec<EarlierView> = vec![];
        for bundle in bundles {
            let messages = bundle.items.iter().map(|i| {
                let id = format!("{ARCHIVE_ID_PREFIX}{}-{}", bundle.bundle_id, i.id);
                EarlierMessage {
                    attachment_message_id: i.files.as_ref().map(|_| format!("room/{room}/{id}")),
                    attachments: (i.files.iter().flat_map(|f| f.files()).enumerate())
                        .filter_map(|(n, x)| crate::flows::attachment_view(n as u32, x, None))
                        .collect(),
                    id,
                    claimed_author: i.claimed_author.clone(),
                    claimed_time_s: i.claimed_time_s,
                    text: i.text.clone(),
                }
            });
            match out.iter_mut().find(|x| x.shared_by == bundle.shared_by) {
                Some(x) => x.messages.extend(messages),
                None => out.push(EarlierView {
                    shared_by: bundle.shared_by.clone(),
                    messages: messages.collect(),
                }),
            }
        }
        out
    }
}

fn rand(rng: &mut dyn RngCore, n: usize) -> Vec<u8> {
    fill(rng, n)
}
