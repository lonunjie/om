// SPDX-License-Identifier: MPL-2.0
//! ADR-0429 (ADR-0148, MULTI_DEVICE_SYNC): what follows the person to their other devices besides nicknames and read
//! marks: unsent drafts, mute, archive, pins, stars, folders and the look.
//!
//! Each item is one causal register, the same one nicknames use (ADR-0149): every write says what it had seen, so two
//! devices that receive the same writes in any order agree. A clear beats a write made without seeing it. A draft is
//! the exception: two drafts written without seeing each other are both kept, one after the other, until a later write
//! or send replaces them. The records travel as preference frames with their own codec (kind 14, ADR-0156), only to the
//! account's own devices, quietly:
//! `{0: 14, 1: codec, 2: 1, 3: account_id, 4: [record], 5: [[key, sequence]]}` (5 acknowledges), where a record is
//! `[key, sequence, generation, logical, [[device, sequence]], value or null]`.
//!
//! A block of a contact (ADR-0319) travels the same way, keyed by their AccountID and written by Core itself.
//!
//! Core keeps device-local ids out of the keys: a one-to-one chat is named as its nickname is, a group by its
//! ConversationID, anything else (a channel) by its own id, and a message by its EventID. Nothing here is authority, and
//! nothing here sends a message. A backup does not carry these records, so a restore republishes none (ADR-0149).
use super::preferences::{
    Delivery, KIND_PREFERENCE, MAX_ORIGINS, Mutation, Register, eligible, item_key, observes,
};
use super::*;
use crate::api::{SyncedChange, SyncedEntry, SyncedKey, SyncedView};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

const CODEC: [u8; 32] = [
    0x9f, 0x4d, 0x7d, 0x17, 0x26, 0x44, 0xff, 0xb7, 0x3c, 0x9c, 0xf5, 0x22, 0xa5, 0x09, 0x83, 0x9e,
    0x36, 0xe6, 0x90, 0x2b, 0xa3, 0xc6, 0x15, 0x26, 0x82, 0x80, 0x2c, 0x2c, 0x6e, 0x45, 0xcc, 0xdb,
];
/// Items one device keeps. Past it a new one stays on the device it was made on.
const MAX_ITEMS: usize = 4096;
/// Records and value bytes in one frame.
const MAX_BATCH: usize = 32;
const MAX_BATCH_BYTES: usize = 32 * 1024;
/// A draft longer than this stays on its device.
const MAX_DRAFT_BYTES: usize = 16 * 1024;
/// A draft goes out at most this often, so writing does not spend the free allowance (ADR-0356).
const DRAFT_GAP_MS: u64 = 10_000;
const MAX_KEY: usize = 400;
const MAX_VALUE: usize = 128;
const LOOKS: [&str; 2] = ["appearance", "wallpaper"];
/// The account's two choices about forwarding (ADR-0442).
const FORWARDING: [&str; 2] = ["showSender", "allowMyName"];
/// Forwards of this account's messages are asked not to say its name.
const UNNAMED_KEY: &str = "w\nallowMyName";
/// Changes taken in one intent.
pub(crate) const MAX_CHANGES: usize = 256;

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Synced {
    sequence: u64,
    items: BTreeMap<String, Item>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Item {
    reg: Register,
    /// When a record of this item last went out (drafts are spaced by it).
    #[serde(default)]
    sent_ms: u64,
}

pub(super) fn is_synced(p: &V) -> bool {
    p.get(1).and_then(|v| v.b32()).ok() == Some(CODEC)
        && p.get(2).and_then(|v| v.u()).ok() == Some(1)
}

/// The class of a key: its first part.
fn is_draft(key: &str) -> bool {
    key.starts_with("d\n")
}

/// A block of a contact, named by their AccountID. Core writes it itself; screens see the chat's `blocked` flag.
fn block_key(account: &str) -> String {
    format!("b\n{account}")
}

const BLOCKED: &str = "1";
const UNBLOCKED: &str = "0";
/// The contact was deleted (ADR-0476).
const REMOVED: &str = "2";

/// What this device's copy of an item says now.
fn value_of(key: &str, reg: &Register) -> Option<String> {
    if is_draft(key) {
        merged_draft(reg)
    } else if key.starts_with("b\n") {
        merged_block(reg)
    } else {
        reg.winner()
    }
}

/// Every draft no later write has seen, oldest first by generation, logical time and device. Text one of the others
/// already holds is not repeated.
fn merged_draft(reg: &Register) -> Option<String> {
    let latest = || {
        reg.origins
            .iter()
            .filter_map(|(id, o)| o.latest.as_ref().map(|m| (id, m)))
    };
    let mut heads: Vec<(u64, u64, &String, &str)> = latest()
        .filter(|(id, m)| {
            !latest().any(|(other, n)| other != *id && observes(other, n, id, m.sequence))
        })
        .filter_map(|(id, m)| m.value.as_deref().map(|v| (m.generation, m.logical, id, v)))
        .collect();
    heads.sort();
    let mut texts: Vec<&str> = vec![];
    for (.., text) in heads {
        if texts.iter().any(|t| t.contains(text)) {
            continue;
        }
        texts.retain(|t| !text.contains(t));
        texts.push(text);
    }
    (!texts.is_empty()).then(|| texts.join("\n"))
}

/// A block and an unblock made without seeing each other leave the contact blocked, until a write that saw both.
fn merged_block(reg: &Register) -> Option<String> {
    let latest = || {
        reg.origins
            .iter()
            .filter_map(|(id, o)| o.latest.as_ref().map(|m| (id, m)))
    };
    let mut heads = latest().filter(|(id, m)| {
        !latest().any(|(other, n)| other != *id && observes(other, n, id, m.sequence))
    });
    if heads
        .clone()
        .any(|(_, m)| m.value.as_deref() == Some(BLOCKED))
    {
        Some(BLOCKED.to_string())
    } else if heads
        .clone()
        .any(|(_, m)| m.value.as_deref() == Some(REMOVED))
    {
        Some(REMOVED.to_string())
    } else {
        heads.next().and_then(|(_, m)| m.value.clone())
    }
}

/// Names what a device has seen of an item: the latest write of each device that wrote it.
fn version_of(reg: &Register) -> String {
    reg.origins
        .iter()
        .filter_map(|(id, o)| o.latest.as_ref().map(|m| format!("{id}:{}", m.sequence)))
        .collect::<Vec<_>>()
        .join(",")
}

/// A write that has seen what `base` names and what this device's earlier write had (ADR-0149: a draft that did not see
/// another does not replace it).
fn write_seeing(
    reg: &Register,
    me: &str,
    base: &str,
    generation: u64,
    sequence: u64,
    value: Option<String>,
) -> Option<Mutation> {
    let mut seen = BTreeMap::<String, u64>::new();
    let mut logical = 0;
    for part in base.split(',').take(MAX_ORIGINS) {
        let Some((device, seq)) = part.split_once(':') else {
            continue;
        };
        let (Some(origin), Ok(seq)) = (reg.origins.get(device), seq.parse::<u64>()) else {
            continue;
        };
        let Some(latest) = &origin.latest else {
            continue;
        };
        let seq = seq.min(latest.sequence);
        let closure = (seq == latest.sequence).then_some(&latest.seen);
        for (id, s) in closure
            .into_iter()
            .flatten()
            .chain(std::iter::once((&device.to_string(), &seq)))
        {
            let at = seen.entry(id.clone()).or_default();
            *at = (*at).max(*s);
        }
    }
    if let Some(mine) = reg.origins.get(me).and_then(|o| o.latest.as_ref()) {
        for (id, s) in &mine.seen {
            let at = seen.entry(id.clone()).or_default();
            *at = (*at).max(*s);
        }
    }
    // Logical time passes everything held, so a write made after receiving another sorts after it.
    for origin in reg.origins.values() {
        logical = logical.max(origin.latest.as_ref().map_or(0, |m| m.logical));
    }
    (seen.len() <= MAX_ORIGINS).then_some(Mutation {
        generation,
        sequence,
        logical: logical.saturating_add(1),
        value,
        seen,
        delivery: BTreeMap::new(),
    })
}

fn encode_record(key: &str, m: &Mutation) -> V {
    let seen = m
        .seen
        .iter()
        .map(|(d, s)| V::A(vec![V::T(d.clone()), V::U(*s)]))
        .collect();
    V::A(vec![
        V::T(key.to_string()),
        V::U(m.sequence),
        V::U(m.generation),
        V::U(m.logical),
        V::A(seen),
        m.value.clone().map_or(V::Null, V::T),
    ])
}

fn decode_record(v: &V, sender: &str) -> Option<(String, Mutation)> {
    let [key, sequence, generation, logical, context, value] = v.a().ok()? else {
        return None;
    };
    let key = key.t().ok().filter(|k| k.len() <= MAX_KEY)?;
    let (sequence, generation, logical) =
        (sequence.u().ok()?, generation.u().ok()?, logical.u().ok()?);
    let context = context.a().ok()?;
    if sequence == 0 || logical == 0 || context.len() > MAX_ORIGINS {
        return None;
    }
    let mut seen = BTreeMap::new();
    for entry in context {
        let [d, s] = entry.a().ok()? else { return None };
        let d = d.t().ok()?;
        let s = s.u().ok()?;
        if d.len() != 32
            || h16(d).is_err()
            || s == 0
            || (d == sender && s >= sequence)
            || seen.insert(d.to_string(), s).is_some()
        {
            return None;
        }
    }
    let max = if is_draft(key) {
        MAX_DRAFT_BYTES * 4
    } else {
        MAX_VALUE * 4
    };
    let value = match value {
        V::Null => None,
        V::T(t) if t.len() <= max => Some(t.clone()),
        _ => return None,
    };
    Some((
        key.to_string(),
        Mutation {
            generation,
            sequence,
            logical,
            value,
            seen,
            delivery: BTreeMap::new(),
        },
    ))
}

fn part(s: &str, max: usize) -> Option<&str> {
    (!s.is_empty() && s.len() <= max && !s.contains('\n')).then_some(s)
}

impl crate::state::AppState {
    /// Did one of the account's devices block or delete this contact (and nobody since bring them back)?
    pub(super) fn hidden_elsewhere(&self, account: &str) -> bool {
        (self.synced.items.get(&block_key(account)))
            .and_then(|item| merged_block(&item.reg))
            .is_some_and(|v| v != UNBLOCKED)
    }

    /// Did the person turn off "others may show my name", here or on another of their devices?
    pub(crate) fn asks_unnamed(&self) -> bool {
        (self.synced.items.get(UNNAMED_KEY))
            .and_then(|item| item.reg.winner())
            .is_some_and(|v| v == "off")
    }

    fn has_group(&self, conv: &str) -> bool {
        self.groups.contains_key(conv) || self.group_msgs.contains_key(conv)
    }

    /// The name of a chat that every device of the account gives it.
    fn synced_chat(&self, conv: &str) -> Option<String> {
        match self.relationships.get(conv) {
            Some(rel) => item_key(rel),
            None if self.has_group(conv) => Some(format!("group/{conv}")),
            None => part(conv, 128).map(|c| format!("id/{c}")),
        }
    }

    /// This device's id of the chat `name` names, when it has it.
    fn local_chat(&self, name: &str) -> Option<String> {
        if let Some(group) = name.strip_prefix("group/") {
            return self.has_group(group).then(|| group.to_string());
        }
        if let Some(id) = name.strip_prefix("id/") {
            return (!self.relationships.contains_key(id)).then(|| id.to_string());
        }
        self.relationships
            .values()
            .find(|r| item_key(r).as_deref() == Some(name))
            .map(|r| r.id.clone())
    }

    /// The newest message a chat shows: its id and the time this device shows it at.
    fn newest_shown(&self, conv: &str) -> Option<(&str, u64)> {
        if let Some(rel) = self.relationships.get(conv) {
            return rel
                .messages
                .iter()
                .rev()
                .find(|m| !m.lane && super::live::status_until(m).is_none())
                .map(|m| (m.id.as_str(), m.sent_at));
        }
        self.group_msgs
            .get(conv)?
            .iter()
            .rev()
            .find(|m| !m.deleted && !m.redacted)
            .map(|m| (m.id.as_str(), m.at_ms))
    }

    fn synced_key(&self, key: &SyncedKey) -> Option<String> {
        let chat = |c: &str| self.synced_chat(c);
        Some(match key {
            SyncedKey::Mute { conversation_id } => format!("m\n{}", chat(conversation_id)?),
            SyncedKey::Archive { conversation_id } => format!("a\n{}", chat(conversation_id)?),
            SyncedKey::Pin { conversation_id } => format!("p\n{}", chat(conversation_id)?),
            SyncedKey::Draft { conversation_id } => format!("d\n{}", chat(conversation_id)?),
            SyncedKey::Star {
                conversation_id,
                message_id,
            } => format!("s\n{}\n{}", chat(conversation_id)?, part(message_id, 128)?),
            SyncedKey::Topic {
                conversation_id,
                topic_id,
            } => format!("t\n{}\n{}", chat(conversation_id)?, part(topic_id, 64)?),
            SyncedKey::Folder { folder_id } => format!("f\n{}", part(folder_id, 64)?),
            SyncedKey::FolderChat {
                folder_id,
                conversation_id,
            } => format!("c\n{}\n{}", part(folder_id, 64)?, chat(conversation_id)?),
            SyncedKey::Look { name } => format!("l\n{}", LOOKS.iter().find(|l| **l == name)?),
            SyncedKey::Forwarding { name } => {
                format!("w\n{}", FORWARDING.iter().find(|l| **l == name)?)
            }
        })
    }

    /// The item as this device names it, and its value; `None` while this device cannot show it (no such chat here, or
    /// an archive made at a message this device does not have as its newest).
    fn synced_entry(&self, stored: &str, item: &Item) -> Option<SyncedEntry> {
        let mut parts = stored.splitn(3, '\n');
        let (class, a, b) = (parts.next()?, parts.next()?, parts.next());
        let mut value = value_of(stored, &item.reg);
        let key = match class {
            "m" => SyncedKey::Mute {
                conversation_id: self.local_chat(a)?,
            },
            "a" => {
                let conv = self.local_chat(a)?;
                if let Some(at) = &value {
                    let shown = self.newest_shown(&conv);
                    value = match shown {
                        Some((id, at_ms)) if id == at => Some(at_ms.to_string()),
                        None if at.is_empty() => Some("-1".to_string()),
                        _ => return None,
                    };
                }
                SyncedKey::Archive {
                    conversation_id: conv,
                }
            }
            "p" => SyncedKey::Pin {
                conversation_id: self.local_chat(a)?,
            },
            "d" => SyncedKey::Draft {
                conversation_id: self.local_chat(a)?,
            },
            "s" => SyncedKey::Star {
                conversation_id: self.local_chat(a)?,
                message_id: b?.to_string(),
            },
            "t" => SyncedKey::Topic {
                conversation_id: self.local_chat(a)?,
                topic_id: b?.to_string(),
            },
            "f" => SyncedKey::Folder {
                folder_id: a.to_string(),
            },
            "c" => SyncedKey::FolderChat {
                folder_id: a.to_string(),
                conversation_id: self.local_chat(b?)?,
            },
            "l" => SyncedKey::Look {
                name: a.to_string(),
            },
            "w" => SyncedKey::Forwarding {
                name: a.to_string(),
            },
            _ => return None,
        };
        Some(SyncedEntry {
            key,
            value,
            version: version_of(&item.reg),
        })
    }

    pub(crate) fn synced_view(&self) -> SyncedView {
        SyncedView {
            entries: (self.synced.items.iter())
                .filter_map(|(k, item)| self.synced_entry(k, item))
                .collect(),
        }
    }
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// The person changed something that follows them: write it down for the other devices.
    pub(super) fn set_synced(&mut self, changes: &[SyncedChange]) -> OutcomeClass {
        if changes.len() > MAX_CHANGES {
            return OutcomeClass::Rejected {
                reason: RejectReason::Invalid,
            };
        }
        for change in changes {
            self.record_synced(change);
        }
        OutcomeClass::Committed
    }

    fn record_synced(&mut self, change: &SyncedChange) -> Option<()> {
        let (head, ..) = self.acs_head()?;
        let me = self.st.device.as_ref()?.device_id;
        if !eligible(&head, &me) {
            return None;
        }
        let key = self.st.app.synced_key(&change.key)?;
        let value = match &change.value {
            None => None,
            Some(v) => Some(match &change.key {
                SyncedKey::Draft { .. } => {
                    (!v.is_empty() && v.len() <= MAX_DRAFT_BYTES).then(|| v.clone())?
                }
                // An archive is made at the newest message; other devices match that message, not a clock.
                SyncedKey::Archive { conversation_id } => self
                    .st
                    .app
                    .newest_shown(conversation_id)
                    .map_or_else(String::new, |(id, _)| id.to_string()),
                SyncedKey::Forwarding { .. } => {
                    matches!(v.as_str(), "on" | "off").then(|| v.clone())?
                }
                _ => (v.len() <= MAX_VALUE).then(|| v.clone())?,
            }),
        };
        // Like read marks, a draft tells the Beacon when the person writes: Recommended only.
        let draft = is_draft(&key);
        if draft && !self.st.app.sends_receipts() {
            return None;
        }
        let synced = &mut self.st.app.synced;
        let held = synced.items.get(&key);
        let current = held.and_then(|i| value_of(&key, &i.reg));
        if current == value || (held.is_none() && synced.items.len() >= MAX_ITEMS) {
            return None;
        }
        let sequence = synced.sequence.checked_add(1)?;
        let item = synced.items.entry(key).or_default();
        let write = if draft {
            let base = change.base.as_deref().unwrap_or("");
            write_seeing(&item.reg, &hex(&me), base, head.generation, sequence, value)
        } else {
            item.reg.next(head.generation, sequence, value)
        }?;
        if item.reg.insert(&hex(&me), write) {
            synced.sequence = sequence;
        }
        Some(())
    }

    /// The person blocked or unblocked a contact here (ADR-0319): their other devices do the same.
    pub(super) fn record_block(&mut self, account: &str, blocked: bool) -> Option<()> {
        self.record_hidden(account, if blocked { BLOCKED } else { UNBLOCKED })
    }

    /// The person deleted a contact here (ADR-0476): their other devices do the same.
    pub(super) fn record_removal(&mut self, account: &str) -> Option<()> {
        self.record_hidden(account, REMOVED)
    }

    fn record_hidden(&mut self, account: &str, value: &str) -> Option<()> {
        if account.is_empty() {
            return None; // not bound yet: the chat has no name the other devices share
        }
        let (head, ..) = self.acs_head()?;
        let me = self.st.device.as_ref()?.device_id;
        if !eligible(&head, &me) {
            return None;
        }
        let key = block_key(account);
        let synced = &mut self.st.app.synced;
        if !synced.items.contains_key(&key) && synced.items.len() >= MAX_ITEMS {
            return None;
        }
        let sequence = synced.sequence.checked_add(1)?;
        let item = synced.items.entry(key).or_default();
        let write = item
            .reg
            .next(head.generation, sequence, Some(value.to_string()))?;
        if item.reg.insert(&hex(&me), write) {
            synced.sequence = sequence;
        }
        Some(())
    }

    /// Make this device's chats with a contact match what the account's devices last said about blocking or deleting
    /// them.
    fn apply_block(&mut self, key: &str) {
        let Some(account) = key.strip_prefix("b\n") else {
            return;
        };
        let Some((blocked, removed)) = (self.st.app.synced.items.get(key))
            .and_then(|item| merged_block(&item.reg))
            .map(|v| (v != UNBLOCKED, v == REMOVED))
        else {
            return;
        };
        let chats: Vec<String> = (self.st.app.relationships.values())
            .filter(|r| {
                r.state != RelState::OwnDevices
                    && r.peer_account_id == account
                    && (r.blocked, r.removed) != (blocked, removed)
            })
            .map(|r| r.id.clone())
            .collect();
        for conv in chats {
            if removed {
                self.wipe_contact(&conv);
                continue;
            }
            if let Some(r) = self.st.app.relationships.get_mut(&conv) {
                r.removed = false;
            }
            self.set_blocked(&conv, blocked);
        }
    }

    /// Drop every setting that follows the person for this chat: mute, archive, pin, draft, stars, topics, folders.
    pub(super) fn forget_synced_chat(&mut self, conv: &str) {
        let Some(name) = self.st.app.synced_chat(conv) else {
            return;
        };
        let Some((head, ..)) = self.acs_head() else {
            return;
        };
        let Some(me) = self.st.device.as_ref().map(|d| hex(&d.device_id)) else {
            return;
        };
        if !(self.st.device.as_ref()).is_some_and(|d| eligible(&head, &d.device_id)) {
            return;
        }
        let synced = &mut self.st.app.synced;
        let keys: Vec<String> = (synced.items.keys())
            .filter(|k| {
                let mut parts = k.splitn(3, '\n');
                match (parts.next(), parts.next(), parts.next()) {
                    (Some("m" | "a" | "p" | "d" | "s" | "t"), Some(chat), _) => chat == name,
                    (Some("c"), Some(_), Some(chat)) => chat == name,
                    _ => false,
                }
            })
            .cloned()
            .collect();
        for key in keys {
            let Some(sequence) = synced.sequence.checked_add(1) else {
                return;
            };
            let Some(item) = synced.items.get_mut(&key) else {
                continue;
            };
            if value_of(&key, &item.reg).is_none() {
                continue;
            }
            if let Some(write) = item.reg.next(head.generation, sequence, None)
                && item.reg.insert(&me, write)
            {
                synced.sequence = sequence;
            }
        }
    }

    /// Send what the other devices have not acknowledged, one frame each. Runs with every transaction.
    pub(crate) fn maintain_synced(&mut self) {
        if self.st.app.synced.items.is_empty() {
            return;
        }
        let Some((head, others)) = self.other_own_devices() else {
            return;
        };
        let Some(me) = self.st.device.as_ref().map(|d| hex(&d.device_id)) else {
            return;
        };
        let now = self.now_ms;
        for dev in others {
            let in_flight = self.st.app.outbox.iter().any(|e| {
                matches!(&e.purpose, Purpose::DepositPreference { device_id, .. } if *device_id == dev)
            });
            if in_flight {
                continue;
            }
            let mut records = vec![];
            let mut taken: Vec<(String, u64, Delivery)> = vec![];
            let mut bytes = 0;
            for (key, item) in &self.st.app.synced.items {
                let Some(origin) = item.reg.origins.get(&me) else {
                    continue;
                };
                // A draft's earlier clear is part of its later write; nothing else needs it sent apart.
                let spaced = is_draft(key)
                    && item.sent_ms != now
                    && now < item.sent_ms.saturating_add(DRAFT_GAP_MS);
                let clear = (origin.tombstone.as_ref()).filter(|t| {
                    !is_draft(key)
                        && origin
                            .latest
                            .as_ref()
                            .is_some_and(|l| l.sequence != t.sequence)
                });
                for record in clear.into_iter().chain(origin.latest.as_ref()) {
                    let size = key.len() + record.value.as_ref().map_or(0, String::len);
                    if records.len() >= MAX_BATCH
                        || (bytes + size > MAX_BATCH_BYTES && !records.is_empty())
                        || (spaced && record.value.is_some())
                    {
                        continue;
                    }
                    if let Some(next) = Delivery::send(record.delivery.get(&dev), now) {
                        bytes += size;
                        records.push(encode_record(key, record));
                        taken.push((key.clone(), record.sequence, next));
                    }
                }
            }
            if records.is_empty() || !self.send_synced(&dev, &head, records, vec![]) {
                continue;
            }
            for (key, seq, state) in taken {
                if let Some(item) = self.st.app.synced.items.get_mut(&key) {
                    item.sent_ms = now;
                    if let Some(origin) = item.reg.origins.get_mut(&me) {
                        for r in origin.latest.iter_mut().chain(origin.tombstone.iter_mut()) {
                            if r.sequence == seq {
                                r.delivery.insert(dev.clone(), state.clone());
                            }
                        }
                    }
                }
            }
        }
    }

    fn send_synced(&mut self, dev: &str, head: &Acs, records: Vec<V>, acks: Vec<V>) -> bool {
        let payload = cbor::encode(&V::M(vec![
            (0, V::U(KIND_PREFERENCE)),
            (1, V::B(CODEC.to_vec())),
            (2, V::U(1)),
            (3, V::B(head.account_id.to_vec())),
            (4, V::A(records)),
            (5, V::A(acks)),
        ]));
        self.deliver_sibling(dev, &payload, true)
    }

    /// A frame from one of our own devices.
    pub(super) fn on_synced(&mut self, sender: &[u8; 16], p: &V) -> Option<()> {
        let (head, chain, _) = self.acs_head()?;
        let me = self.st.device.as_ref()?.device_id;
        if p.get(3).ok()?.b32().ok()? != head.account_id
            || sender == &me
            || !eligible(&head, sender)
            || !eligible(&head, &me)
        {
            return None;
        }
        let records = p.get(4).ok()?.a().ok()?;
        let acks = p.get(5).ok()?.a().ok()?;
        if records.len() > MAX_BATCH || acks.len() > MAX_BATCH {
            return None;
        }
        let (mine, theirs) = (hex(&me), hex(sender));
        for ack in acks {
            let [key, seq] = ack.a().ok()? else {
                return None;
            };
            let (key, seq) = (key.t().ok()?, seq.u().ok()?);
            if let Some(origin) = (self.st.app.synced.items.get_mut(key))
                .and_then(|item| item.reg.origins.get_mut(&mine))
            {
                for r in origin.latest.iter_mut().chain(origin.tombstone.iter_mut()) {
                    if r.sequence == seq {
                        r.delivery.insert(theirs.clone(), Delivery::Acked);
                    }
                }
            }
        }
        let mut answer = vec![];
        for record in records {
            let Some((key, mut write)) = decode_record(record, &theirs) else {
                continue;
            };
            // Eligibility is required at authorship and now; a later head may still explain a newer generation.
            let at = (write.generation <= head.generation)
                .then(|| {
                    chain
                        .iter()
                        .rev()
                        .filter_map(|s| ceremony::chain_head(s))
                        .find(|acs| acs.generation == write.generation)
                })
                .flatten();
            let Some(at) = at.filter(|acs| eligible(acs, sender)) else {
                continue; // No acknowledgement: it comes again once our head has caught up.
            };
            let synced = &mut self.st.app.synced;
            answer.push(V::A(vec![V::T(key.clone()), V::U(write.sequence)]));
            if synced.items.len() >= MAX_ITEMS && !synced.items.contains_key(&key) {
                continue;
            }
            let item = synced.items.entry(key.clone()).or_default();
            write.clamp(&item.reg, |d| eligible(&at, d));
            item.reg.insert(&theirs, write);
            self.apply_block(&key);
        }
        if !answer.is_empty() {
            self.send_synced(&theirs, &head, vec![], answer);
        }
        Some(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dev(n: u8) -> String {
        format!("{n:032x}")
    }

    fn draft(reg: &Register, me: &str, base: &str, seq: u64, value: Option<&str>) -> Mutation {
        write_seeing(reg, me, base, 1, seq, value.map(Into::into)).unwrap()
    }

    #[test]
    fn drafts_written_apart_are_both_kept_until_a_write_that_saw_them() {
        let (a, b) = (dev(1), dev(2));
        let first = draft(&Register::default(), &a, "", 1, Some("Hi"));
        // Both continue from it without seeing each other.
        let mut at_a = Register::default();
        at_a.insert(&a, first.clone());
        let base = version_of(&at_a);
        let more_a = draft(&at_a, &a, &base, 2, Some("Hi, lunch?"));
        let more_b = draft(&at_a, &b, &base, 1, Some("Dinner at 7"));
        for order in [false, true] {
            let mut reg = at_a.clone();
            if order {
                reg.insert(&a, more_a.clone());
                reg.insert(&b, more_b.clone());
            } else {
                reg.insert(&b, more_b.clone());
                reg.insert(&a, more_a.clone());
            }
            let both = merged_draft(&reg).unwrap();
            assert!(both.contains("Hi, lunch?") && both.contains("Dinner at 7"));
            // A send that saw only one of them leaves the other.
            let sent = draft(&at_a, &a, &base, 3, None);
            let mut half = at_a.clone();
            half.insert(&b, more_b.clone());
            half.insert(&a, sent);
            assert_eq!(merged_draft(&half).as_deref(), Some("Dinner at 7"));
            // A write that saw both replaces both.
            let next = draft(&reg, &a, &version_of(&reg), 3, None);
            reg.insert(&a, next);
            reg.insert(&b, more_b.clone()); // a replay changes nothing
            assert_eq!(merged_draft(&reg), None);
        }
    }

    #[test]
    fn a_draft_the_other_one_holds_is_not_repeated() {
        let mut reg = Register::default();
        reg.insert(
            &dev(1),
            draft(&Register::default(), &dev(1), "", 1, Some("Hi Ann")),
        );
        reg.insert(
            &dev(2),
            draft(
                &Register::default(),
                &dev(2),
                "",
                1,
                Some("Hi Ann, are you free?"),
            ),
        );
        assert_eq!(merged_draft(&reg).as_deref(), Some("Hi Ann, are you free?"));
    }
}
