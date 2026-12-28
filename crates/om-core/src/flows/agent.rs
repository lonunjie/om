// SPDX-License-Identifier: MPL-2.0
//! ADR-0421 and ADR-0427: a person's own AI agent, connected through a program on one of their computers.
//!
//! The device that runs the program holds the connection: its name, when it ends, and which chats it gets. Core holds
//! no key for the program and gives it nothing; the client on that device hands over only what this record allows.
//!
//! Three things leave the device:
//! - To the person's other devices, over their sibling sessions, the whole connection as a preference record with its
//!   own codec (kind 14, ADR-0156): `{0: 14, 1: codec, 2: 1, 3: account_id, 4: seq, 5: null | connection}`, so each of
//!   them can show it and remove it. Another of our devices removes it with
//!   `{0: 14, 1: remove codec, 2: 1, 3: account_id, 4: connection_id}`.
//! - To a contact whose chat the agent gets, inside that 1:1 session, `{0: 26, 1: 1, 2: seq, 3: access}` (access 0 is
//!   "no longer"), so their chat info can say so. A client that does not know kind 26 ignores it.
use super::*;
use crate::api::{
    AgentAccess, AgentChatView, AgentView, AgentsView, ChatAgentsView, RemoteAgentView,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub(super) const KIND_AGENT_NOTICE: u64 = 26;
const VERSION: u64 = 1;
const RECORD_CODEC: [u8; 32] = [
    0x3d, 0x91, 0x7a, 0xc2, 0x50, 0x1e, 0x8b, 0x64, 0xf0, 0x2a, 0xd7, 0x19, 0x45, 0xbe, 0x0c, 0x73,
    0x96, 0xe8, 0x2f, 0xa1, 0x5b, 0xc4, 0x30, 0x8d, 0x17, 0x69, 0xf2, 0x4a, 0xbd, 0x06, 0xce, 0x51,
];
const REMOVE_CODEC: [u8; 32] = [
    0xa4, 0x08, 0xd3, 0x6f, 0x12, 0xb7, 0x49, 0xec, 0x85, 0x3c, 0x60, 0xfa, 0x2d, 0x91, 0x57, 0x0e,
    0xc8, 0x74, 0x1b, 0xe5, 0x39, 0xaf, 0x02, 0x66, 0xdb, 0x4d, 0x98, 0x21, 0x7e, 0xf3, 0x5a, 0x0b,
];
/// The longest a connection can last before the person connects it again.
pub const MAX_AGENT_LIFETIME_MS: u64 = 366 * 24 * 60 * 60 * 1000;
const MAX_CHATS: usize = 256;
const MAX_DEVICES: usize = 64;
/// Contacts told of a change per transaction, so a long list spreads the work.
const PER_PASS: usize = 8;

/// Everything about agent connections this profile holds. None of it enters a backup or a history export: a restore
/// never gives an agent access again.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentState {
    /// The connection made on this device.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mine: Option<Connection>,
    /// Orders the records sent to our other devices.
    #[serde(default)]
    seq: u64,
    /// The `seq` each of our other devices was handed.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    record_sent: BTreeMap<String, u64>,
    /// What each of our other devices says it has connected.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    others: BTreeMap<String, Remote>,
    /// Removals another device has not been sent yet: device to connection id.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    remove_owed: BTreeMap<String, String>,
    /// Orders the notices sent to contacts.
    #[serde(default)]
    notice_seq: u64,
    /// The access each contact device was last told of, keyed like `photo_sent`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    told: BTreeMap<String, u8>,
    /// What each contact's devices told us, by ConversationID and then device.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    peers: BTreeMap<String, BTreeMap<String, PeerNotice>>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Connection {
    id: String,
    name: String,
    connected_at: u64,
    expires_at: u64,
    /// By the chat's account-wide key (`preferences::item_key`), so our other devices read the same list.
    chats: BTreeMap<String, AgentAccess>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Remote {
    seq: u64,
    connection: Option<Connection>,
    /// We asked that device to remove it and have not heard back.
    #[serde(default)]
    removing: bool,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct PeerNotice {
    seq: u64,
    access: u8,
}

impl AgentState {
    pub fn is_empty(&self) -> bool {
        self == &Self::default()
    }

    fn live(&self, now_ms: u64) -> Option<&Connection> {
        self.mine.as_ref().filter(|c| c.expires_at > now_ms)
    }

    /// What this account's own agents have in the chat with this key, here or on another device (the widest).
    pub(crate) fn own_access(
        &self,
        key: &str,
        now_ms: u64,
        eligible_device: impl Fn(&str) -> bool,
    ) -> Option<AgentAccess> {
        let remote = self.others.iter().filter_map(|(d, r)| {
            let c = r.connection.as_ref().filter(|c| c.expires_at > now_ms)?;
            let access = c.chats.get(key).copied()?;
            eligible_device(d).then_some(access)
        });
        self.live(now_ms)
            .and_then(|c| c.chats.get(key).copied())
            .into_iter()
            .chain(remote)
            .max()
    }

    /// What a contact's agents have in our chat with them, as their devices reported it.
    pub(crate) fn peer_access(
        &self,
        conv: &str,
        current_device: impl Fn(&str) -> bool,
    ) -> Option<AgentAccess> {
        self.peers
            .get(conv)?
            .iter()
            .filter(|(d, _)| current_device(d))
            .filter_map(|(_, n)| AgentAccess::from_code(n.access))
            .max()
    }

    fn changed(&mut self) {
        self.seq = self.seq.saturating_add(1);
    }
}

fn record_payload(account: &[u8; 32], seq: u64, connection: Option<&Connection>) -> Vec<u8> {
    let connection = connection.map_or(V::Null, |c| {
        V::A(vec![
            V::T(c.id.clone()),
            V::T(c.name.clone()),
            V::U(c.connected_at),
            V::U(c.expires_at),
            V::A(
                c.chats
                    .iter()
                    .map(|(k, a)| V::A(vec![V::T(k.clone()), V::U(a.code().into())]))
                    .collect(),
            ),
        ])
    });
    cbor::encode(&V::M(vec![
        (0, V::U(preferences::KIND_PREFERENCE)),
        (1, V::B(RECORD_CODEC.to_vec())),
        (2, V::U(1)),
        (3, V::B(account.to_vec())),
        (4, V::U(seq)),
        (5, connection),
    ]))
}

fn decode_connection(v: &V) -> Option<Option<Connection>> {
    if matches!(v, V::Null) {
        return Some(None);
    }
    let [id, name, connected_at, expires_at, chats] = v.a().ok()? else {
        return None;
    };
    let (id, name) = (id.t().ok()?, name.t().ok()?);
    let chats = chats.a().ok()?;
    if id.len() != 32 || h16(id).is_err() || !valid_nickname(name) || chats.len() > MAX_CHATS {
        return None;
    }
    let mut map = BTreeMap::new();
    for entry in chats {
        let [key, access] = entry.a().ok()? else {
            return None;
        };
        let access = AgentAccess::from_code(u8::try_from(access.u().ok()?).ok()?)?;
        let key = key.t().ok()?;
        if key.len() != 129 || map.insert(key.to_string(), access).is_some() {
            return None;
        }
    }
    Some(Some(Connection {
        id: id.to_string(),
        name: name.to_string(),
        connected_at: connected_at.u().ok()?,
        expires_at: expires_at.u().ok()?,
        chats: map,
    }))
}

pub(super) fn is_agent_record(p: &V) -> bool {
    let codec = p.get(1).and_then(|v| v.b32()).ok();
    (codec == Some(RECORD_CODEC) || codec == Some(REMOVE_CODEC))
        && p.get(2).and_then(|v| v.u()).ok() == Some(1)
}

impl<R: RngCore + CryptoRng> Tx<'_, R> {
    /// This device when it may give an agent access: a current main (control) device that is not set aside. Connecting
    /// needs what issuing a RepresentationGrant needs (ADR-0129 rule 4); removing needs less.
    fn may_grant(&self) -> bool {
        let (Some((head, ..)), Some(me)) = (self.acs_head(), self.st.device.as_ref()) else {
            return false;
        };
        holds(&head, &me.device_id)
    }

    pub(super) fn connect_agent(&mut self, name: &str, expires_at: u64) -> OutcomeClass {
        let invalid = OutcomeClass::Rejected {
            reason: RejectReason::Invalid,
        };
        let now = self.now_ms;
        let name = name.trim();
        if !valid_nickname(name)
            || expires_at <= now
            || expires_at > now.saturating_add(MAX_AGENT_LIFETIME_MS)
        {
            return invalid;
        }
        if !self.may_grant() {
            return OutcomeClass::Rejected {
                reason: RejectReason::Unauthorized,
            };
        }
        let mut id = [0u8; 16];
        self.rng.fill_bytes(&mut id);
        let agent = &mut self.st.app.agent;
        match agent.mine.as_mut().filter(|c| c.expires_at > now) {
            // Connecting again while connected renames it or moves its end; the chats chosen stay.
            Some(c) => {
                c.name = name.to_string();
                c.expires_at = expires_at;
            }
            None => {
                agent.mine = Some(Connection {
                    id: hex(&id),
                    name: name.to_string(),
                    connected_at: now,
                    expires_at,
                    chats: BTreeMap::new(),
                });
            }
        }
        agent.changed();
        self.sync_agent();
        OutcomeClass::Committed
    }

    /// One chat's access for the connection on this device. `None` takes it away. One-to-one chats only.
    pub(super) fn set_agent_chat(
        &mut self,
        conv: &str,
        access: Option<AgentAccess>,
    ) -> OutcomeClass {
        let invalid = OutcomeClass::Rejected {
            reason: RejectReason::Invalid,
        };
        let now = self.now_ms;
        let Some(rel) = self.st.app.relationships.get(conv) else {
            return invalid;
        };
        let Some(key) = preferences::item_key(rel) else {
            return invalid;
        };
        let Some(current) = self.st.app.agent.live(now) else {
            return invalid;
        };
        let held = current.chats.get(&key).copied();
        if held == access {
            return OutcomeClass::Committed;
        }
        if access > held {
            if !self.may_grant() {
                return OutcomeClass::Rejected {
                    reason: RejectReason::Unauthorized,
                };
            }
            if held.is_none() && current.chats.len() >= MAX_CHATS {
                return invalid;
            }
        }
        let agent = &mut self.st.app.agent;
        if let Some(c) = agent.mine.as_mut() {
            match access {
                Some(a) => c.chats.insert(key, a),
                None => c.chats.remove(&key),
            };
        }
        agent.changed();
        self.sync_agent();
        OutcomeClass::Committed
    }

    /// Removes the connection made here, or asks another of our devices to remove the one made there.
    pub(super) fn remove_agent(&mut self, device: Option<&str>) -> OutcomeClass {
        let me = self.st.device.as_ref().map(|d| hex(&d.device_id));
        let agent = &mut self.st.app.agent;
        match device {
            Some(d) if Some(d) != me.as_deref() => {
                let Some(remote) = agent.others.get_mut(d) else {
                    return OutcomeClass::Rejected {
                        reason: RejectReason::Invalid,
                    };
                };
                if let Some(c) = &remote.connection {
                    remote.removing = true;
                    agent.remove_owed.insert(d.to_string(), c.id.clone());
                }
            }
            _ => {
                if agent.mine.take().is_some() {
                    agent.changed();
                }
            }
        }
        self.sync_agent();
        OutcomeClass::Committed
    }

    /// Ends a connection that ran out or whose device may no longer hold it, then tells our other devices and the
    /// contacts whatever they have not heard. Run after every transition; does nothing without a connection or report.
    pub(crate) fn sync_agent(&mut self) {
        if self.st.app.agent.is_empty() {
            return;
        }
        let now = self.now_ms;
        let lost = self.st.app.agent.mine.is_some()
            && matches!(
                (self.acs_head(), self.st.device.as_ref()),
                (Some((head, ..)), Some(me)) if !holds(&head, &me.device_id)
            );
        let agent = &mut self.st.app.agent;
        if agent
            .mine
            .as_ref()
            .is_some_and(|c| c.expires_at <= now || lost)
        {
            agent.mine = None;
            agent.changed();
        }
        self.sync_agent_record();
        self.sync_agent_notices();
    }

    fn sibling_devices(&self) -> Vec<String> {
        let Some(me) = self.st.device.as_ref() else {
            return vec![];
        };
        me.peer_devices
            .iter()
            .filter(|p| p.3 && p.1 == me.account_id && p.2 != me.device_id)
            .map(|p| hex(&p.2))
            .collect()
    }

    fn sync_agent_record(&mut self) {
        let siblings = self.sibling_devices();
        let Some(account) = self.st.device.as_ref().map(|d| d.account_id) else {
            return;
        };
        let agent = &self.st.app.agent;
        let due: Vec<String> = siblings
            .iter()
            .filter(|d| agent.record_sent.get(*d).copied().unwrap_or(0) < agent.seq)
            .cloned()
            .collect();
        let removals: Vec<(String, String)> = agent
            .remove_owed
            .iter()
            .filter(|(d, _)| siblings.contains(d))
            .map(|(d, id)| (d.clone(), id.clone()))
            .collect();
        if !due.is_empty() {
            let (seq, payload) = (
                agent.seq,
                record_payload(&account, agent.seq, agent.mine.as_ref()),
            );
            for device in due {
                if self.deliver_sibling(&device, &payload, true) {
                    self.st.app.agent.record_sent.insert(device, seq);
                }
            }
        }
        for (device, id) in removals {
            let payload = cbor::encode(&V::M(vec![
                (0, V::U(preferences::KIND_PREFERENCE)),
                (1, V::B(REMOVE_CODEC.to_vec())),
                (2, V::U(1)),
                (3, V::B(account.to_vec())),
                (4, V::T(id)),
            ]));
            if self.deliver_sibling(&device, &payload, true) {
                self.st.app.agent.remove_owed.remove(&device);
            }
        }
    }

    fn sync_agent_notices(&mut self) {
        let now = self.now_ms;
        let agent = &self.st.app.agent;
        let mut due: Vec<(String, Option<String>, u8)> = vec![];
        for r in self.st.app.relationships.values() {
            if r.state != RelState::Active || r.blocked || r.peer_closed_at.is_some() {
                continue;
            }
            let access = preferences::item_key(r)
                .and_then(|k| agent.live(now)?.chats.get(&k).copied())
                .map_or(0, AgentAccess::code);
            let told = |key: &str| agent.told.get(key).copied().unwrap_or(0);
            if told(&r.id) != access {
                due.push((r.id.clone(), None, access));
            }
            for (dev, sibling) in self.conv_devices(r) {
                if !sibling && told(&format!("{}/{dev}", r.id)) != access {
                    due.push((r.id.clone(), Some(dev), access));
                }
            }
        }
        let mut handed = 0;
        for (conv, dev, access) in due {
            if handed >= PER_PASS {
                break;
            }
            let seq = self.st.app.agent.notice_seq.saturating_add(1);
            let payload = cbor::encode(&V::M(vec![
                (0, V::U(KIND_AGENT_NOTICE)),
                (1, V::U(VERSION)),
                (2, V::U(seq)),
                (3, V::U(access.into())),
            ]));
            let purpose = Purpose::DepositKeys {
                conversation_id: conv.clone(),
            };
            let (key, sent) = match dev {
                None => (conv.clone(), self.send_control(&conv, &payload, purpose)),
                Some(dev) => {
                    if !self.ensure_dev(&conv, &dev, false) {
                        continue;
                    }
                    let sent = self
                        .with_dev(&conv, &dev, |tx| tx.send_control(&conv, &payload, purpose))
                        .unwrap_or(false);
                    if !sent {
                        self.want_session(&conv, &dev);
                    }
                    (format!("{conv}/{dev}"), sent)
                }
            };
            if sent {
                self.st.app.agent.notice_seq = seq;
                self.st.app.agent.told.insert(key, access);
                handed += 1;
            }
        }
    }

    /// A contact's device says what its agent has in this chat. Only a strictly newer report replaces what it said.
    pub(super) fn on_agent_notice(&mut self, conv: &str, sender: &[u8; 16], p: &V) -> bool {
        let keys = |p: &V| p.m().map(|e| e.iter().map(|(k, _)| *k).collect::<Vec<_>>());
        if keys(p).ok().as_deref() != Some(&[0, 1, 2, 3]) {
            return false;
        }
        let (Ok(VERSION), Ok(seq), Ok(access)) = (
            p.get(1).and_then(V::u),
            p.get(2).and_then(V::u),
            p.get(3).and_then(V::u),
        ) else {
            return false;
        };
        let Some(access) = u8::try_from(access)
            .ok()
            .filter(|a| *a == 0 || AgentAccess::from_code(*a).is_some())
        else {
            return false;
        };
        if !self.st.app.relationships.contains_key(conv) {
            return true;
        }
        let devices = self.st.app.agent.peers.entry(conv.to_string()).or_default();
        let sender = hex(sender);
        if devices.len() >= MAX_DEVICES && !devices.contains_key(&sender) {
            return true;
        }
        let held = devices.entry(sender).or_default();
        if seq > held.seq {
            *held = PeerNotice { seq, access };
        }
        true
    }

    /// A connection record, or a removal, from another of our devices.
    pub(super) fn on_agent_record(&mut self, sender: &[u8; 16], p: &V) -> Option<()> {
        let (head, ..) = self.acs_head()?;
        let me = self.st.device.as_ref()?.device_id;
        if p.get(3).ok()?.b32().ok()? != head.account_id
            || sender == &me
            || !preferences::eligible(&head, sender)
            || !preferences::eligible(&head, &me)
        {
            return None;
        }
        if p.get(1).ok()?.b32().ok()? == REMOVE_CODEC {
            let id = p.get(4).ok()?.t().ok()?;
            let agent = &mut self.st.app.agent;
            if agent.mine.as_ref().is_some_and(|c| c.id == id) {
                agent.mine = None;
                agent.changed();
            }
            return Some(());
        }
        let seq = p.get(4).ok()?.u().ok().filter(|s| *s > 0)?;
        let connection = decode_connection(p.get(5).ok()?)?;
        let agent = &mut self.st.app.agent;
        let sender = hex(sender);
        if agent.others.len() >= MAX_DEVICES && !agent.others.contains_key(&sender) {
            return Some(());
        }
        let held = agent.others.entry(sender.clone()).or_default();
        if seq <= held.seq {
            return Some(());
        }
        // Still the one we asked to have removed: keep saying so.
        let removing = held.removing
            && connection.as_ref().map(|c| &c.id) == held.connection.as_ref().map(|c| &c.id);
        *held = Remote {
            seq,
            connection,
            removing,
        };
        Some(())
    }
}

/// Whether a device may hold a connection: a current main device that is not set aside.
fn holds(head: &crate::crypto::binding::Acs, device: &[u8; 16]) -> bool {
    head.control.contains(device) && !head.quarantined.contains(device)
}

/// The same for one of our other devices, read from the stored account state. A device that was removed may never
/// say its connection ended, so its report stops counting here.
fn may_hold(st: &ProfileState, device: &str) -> bool {
    let bytes = |v: &[String]| v.iter().map(|c| unhex(c).ok()).collect::<Option<Vec<_>>>();
    let head = bytes(&st.app.acs_chain)
        .zip(bytes(&st.app.acs_credentials))
        .and_then(|(chain, creds)| st.app.verify_own_chain(&chain, &creds));
    head.zip(h16(device).ok())
        .is_some_and(|(head, id)| holds(&head, &id))
}

/// The other devices that have an agent connected: device id and when the connection began.
pub(crate) fn elsewhere(st: &ProfileState, now_ms: u64) -> impl Iterator<Item = (&String, u64)> {
    st.app.agent.others.iter().filter_map(move |(d, r)| {
        r.connection
            .as_ref()
            .filter(|c| c.expires_at > now_ms && may_hold(st, d))
            .map(|c| (d, c.connected_at))
    })
}

/// Who has an agent in this chat, for chat info. A report from a device that is no longer the contact's (or ours)
/// does not count.
pub(crate) fn chat_agents(
    st: &ProfileState,
    rel: &Relationship,
    now_ms: u64,
) -> Option<ChatAgentsView> {
    let device = st.device.as_ref()?;
    let active = |account: &[u8; 32], id: &str| {
        device
            .peer_devices
            .iter()
            .any(|p| p.3 && &p.1 == account && hex(&p.2) == id)
    };
    let yours = preferences::item_key(rel)
        .and_then(|key| st.app.agent.own_access(&key, now_ms, |d| may_hold(st, d)));
    let peer = h32(&rel.peer_account_id).ok();
    let theirs = st.app.agent.peer_access(&rel.id, |d| {
        d == rel.peer_device_id || peer.is_some_and(|account| active(&account, d))
    });
    (yours.is_some() || theirs.is_some()).then_some(ChatAgentsView { yours, theirs })
}

/// The connections to show: this device's and the other devices'.
pub(crate) fn agents_view(st: &ProfileState, now_ms: u64, can_connect: bool) -> AgentsView {
    let agent = &st.app.agent;
    let conv_of = |key: &str| {
        st.app
            .relationships
            .values()
            .find(|r| preferences::item_key(r).as_deref() == Some(key))
    };
    let mine = agent.live(now_ms).map(|c| AgentView {
        name: c.name.clone(),
        connected_at: c.connected_at,
        expires_at: c.expires_at,
        chats: c
            .chats
            .iter()
            .filter_map(|(key, access)| {
                let r = conv_of(key)?;
                Some(AgentChatView {
                    conversation_id: r.id.clone(),
                    access: *access,
                    // The contact's chat info has been told before anything is handed to the program.
                    ready: agent.told.get(&r.id).copied().unwrap_or(0) >= access.code(),
                })
            })
            .collect(),
    });
    let others = agent
        .others
        .iter()
        .filter_map(|(device, r)| {
            let c = r
                .connection
                .as_ref()
                .filter(|c| c.expires_at > now_ms && may_hold(st, device))?;
            Some(RemoteAgentView {
                device_id: device.clone(),
                device_label: st
                    .app
                    .device_meta
                    .get(device)
                    .map(|m| m.label.clone())
                    .unwrap_or_default(),
                name: c.name.clone(),
                connected_at: c.connected_at,
                expires_at: c.expires_at,
                chats: c
                    .chats
                    .iter()
                    .filter_map(|(key, access)| {
                        Some(AgentChatView {
                            conversation_id: conv_of(key)?.id.clone(),
                            access: *access,
                            ready: true,
                        })
                    })
                    .collect(),
                removing: r.removing,
            })
        })
        .collect();
    AgentsView {
        can_connect,
        mine,
        others,
    }
}
