// SPDX-License-Identifier: MPL-2.0
//! ADR-0421 and ADR-0427: a person's own AI agent, connected through a program on one of their computers.
//!
//! The device that runs the program holds the connection: its name, when it ends, and which chats it gets. Core holds
//! no key for the program and gives it nothing; the client on that device hands over only what this record allows.
//!
//! The agent has a ServiceID, and the connecting control device signs a RepresentationGrant for it (ADR-0262). What it
//! sends by itself is a `message.create` authored by the service, acting for the account under that grant, carried in
//! the person's own device's session. A contact gets the grant with the notice below and checks it.
//!
//! Four things leave the device:
//! - To the person's other devices, over their sibling sessions, the whole connection as a preference record with its
//!   own codec (kind 14, ADR-0156): `{0: 14, 1: codec, 2: 1, 3: account_id, 4: seq, 5: null | connection}`, so each of
//!   them can show it and remove it. Another of our devices removes it with
//!   `{0: 14, 1: remove codec, 2: 1, 3: account_id, 4: connection_id}`.
//! - To a contact whose chat the agent gets, inside that 1:1 session,
//!   `{0: 26, 1: 2, 2: seq, 3: access, 4: marked, 5: grant, 6: endpoint}` (access 0 is "no longer"), so their chat info
//!   can say so. The grant and the endpoint are empty unless the agent may send by itself.
//! - To a group whose chat the agent gets, the same notice inside the group's encryption, to every member. Its grant
//!   names that Room. It is said again when the group's devices change, so a new member hears it.
use super::*;
use crate::api::{
    AgentAccess, AgentChatView, AgentView, AgentsView, ChatAgentsView, RemoteAgentView,
};
use crate::crypto::sig::{self, ds_hash, ds_sig};
use crate::service_authorship::{Grant, LBL_GRANT_HASH};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub(super) const KIND_AGENT_NOTICE: u64 = 26;
const VERSION: u64 = 2;
const LBL_GRANT_SIG: &str = "OM-REPRESENTATION-GRANT-SIG-v1";
const ACTION_SEND: &str = "message.send";
const SCOPE_PERSONAL: u64 = 1;
const SCOPE_ROOM: u64 = 2;
const MAX_GRANT_BYTES: usize = 32_768;
/// How many messages an agent may send by itself in an hour, so two agents cannot answer each other without end.
pub const AGENT_SENDS_PER_HOUR: usize = 60;
const HOUR_MS: u64 = 60 * 60 * 1000;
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
/// The one end past that limit: none (ADR-0471). It is the last day of the year 9999, so the connection and its grant
/// keep their shape and no reader needs a new field.
pub const AGENT_NO_END_MS: u64 = 253_402_214_400_000;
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
    /// When the agent sent by itself during the last hour.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    sent_at: Vec<u64>,
    /// What each contact device was last told (`told_code`), keyed like `photo_sent`.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    told: BTreeMap<String, u8>,
    /// What each group was last told, and a digest of the devices that were in it then.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    room_told: BTreeMap<String, (u8, String)>,
    /// What each contact's (or group member's) devices told us, by ConversationID and then device.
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
    /// Every chat, later ones too, sending on its own. `chats` is kept for when this is turned off.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    all: bool,
    /// The agent's ServiceID and endpoint (hex), and the signed RepresentationGrant (hex). Empty in the records our
    /// other devices hold: only the connecting device sends for it.
    #[serde(default)]
    service: String,
    #[serde(default)]
    endpoint: String,
    #[serde(default)]
    grant: String,
    /// The person turned the mark off.
    #[serde(default)]
    unmarked: bool,
    /// For each group it may send in, the signed grant that names that Room (hex).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    room_grants: BTreeMap<String, String>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct Remote {
    seq: u64,
    connection: Option<Connection>,
    /// We asked that device to remove it and have not heard back.
    #[serde(default)]
    removing: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
struct PeerNotice {
    seq: u64,
    access: u8,
    #[serde(default)]
    unmarked: bool,
    /// The grant that came with it, once checked.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    grant: Option<PeerGrant>,
    /// The member's account, in a group.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    account: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct PeerGrant {
    hash: String,
    service: String,
    endpoint: String,
    expires_s: u64,
}

/// What a message of the agent's is authored with.
pub(crate) struct Author {
    pub(crate) service: [u8; 32],
    pub(crate) endpoint: [u8; 16],
    pub(crate) grant: [u8; 32],
}

/// What a contact is told, as one number: the access, and whether the mark is off where that matters.
fn told_code(access: u8, unmarked: bool) -> u8 {
    access * 2 + u8::from(unmarked && access == AgentAccess::Send.code())
}

impl Connection {
    /// What it has in the chat with this key.
    fn access(&self, key: &str) -> Option<AgentAccess> {
        if self.all {
            return Some(AgentAccess::Send);
        }
        self.chats.get(key).copied()
    }

    /// As what the agent authors with, under `grant` (hex): the personal one, or a Room's.
    fn author_with(&self, grant: &str) -> Option<Author> {
        let envelope = unhex(grant).ok()?;
        let body = cbor::decode(&envelope)
            .ok()?
            .get(1)
            .ok()?
            .b()
            .ok()?
            .to_vec();
        Some(Author {
            service: h32(&self.service).ok()?,
            endpoint: h16(&self.endpoint).ok()?,
            grant: ds_hash(LBL_GRANT_HASH, &body),
        })
    }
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
            let access = c.access(key)?;
            eligible_device(d).then_some(access)
        });
        self.live(now_ms)
            .and_then(|c| c.access(key))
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

    /// A member's device says, inside a group, what its agent has there. `pk` is the key the group authenticates that
    /// device by. Only a strictly newer report replaces what it said.
    pub(crate) fn on_group_notice(
        &mut self,
        room: &[u8],
        account: &str,
        device: &[u8],
        pk: &[u8],
        plain: &[u8],
    ) {
        let (Some(p), Ok(device)) = (cbor::decode(plain).ok(), <[u8; 16]>::try_from(device)) else {
            return;
        };
        let Some(said) = Said::read(&p) else {
            return;
        };
        let grant = check_room_grant(room, account, &device, pk, said.grant, said.endpoint);
        self.hear(
            &hex(room),
            &device,
            PeerNotice {
                seq: said.seq,
                access: said.access,
                unmarked: said.unmarked,
                grant,
                account: account.to_string(),
            },
        );
    }

    fn hear(&mut self, conv: &str, sender: &[u8; 16], notice: PeerNotice) {
        let devices = self.peers.entry(conv.to_string()).or_default();
        let sender = hex(sender);
        if devices.len() >= MAX_DEVICES && !devices.contains_key(&sender) {
            return;
        }
        let held = devices.entry(sender).or_default();
        if notice.seq > held.seq {
            *held = notice;
        }
    }

    /// Who has an agent in a group, for its info page: each member account once, with the widest access.
    pub(crate) fn room_access(
        &self,
        room: &str,
        me: &str,
        current: impl Fn(&str, &str) -> bool,
    ) -> BTreeMap<String, AgentAccess> {
        let mut by: BTreeMap<String, AgentAccess> = BTreeMap::new();
        for (device, n) in self.peers.get(room).into_iter().flatten() {
            let Some(access) = AgentAccess::from_code(n.access) else {
                continue;
            };
            if n.account != me && current(device, &n.account) {
                let held = by.entry(n.account.clone()).or_insert(access);
                *held = (*held).max(access);
            }
        }
        by
    }

    /// How a received agent message is kept: 2 with no mark, only when its person turned the mark off and the message
    /// matches the grant we checked; otherwise 1.
    pub(crate) fn mark_of(
        &self,
        conv: &str,
        event: &events::AgentEvent,
        sender: [u8; 16],
        now_ms: u64,
    ) -> u8 {
        let notice = self
            .peers
            .get(conv)
            .and_then(|devices| devices.get(&hex(&sender)));
        let matches = notice.is_some_and(|n| {
            n.unmarked
                && n.grant.as_ref().is_some_and(|g| {
                    g.hash == hex(&event.grant)
                        && g.service == hex(&event.service)
                        && g.endpoint == hex(&event.event.author_device)
                        && g.expires_s > now_ms / 1000
                })
        });
        if matches { 2 } else { 1 }
    }
}

/// The notice as it was said.
struct Said<'a> {
    seq: u64,
    access: u8,
    unmarked: bool,
    grant: &'a [u8],
    endpoint: &'a [u8],
}

impl<'a> Said<'a> {
    fn read(p: &'a V) -> Option<Self> {
        let keys = p.m().ok()?.iter().map(|(k, _)| *k).collect::<Vec<_>>();
        if keys != [0, 1, 2, 3, 4, 5, 6]
            || p.get(0).ok()?.u().ok()? != KIND_AGENT_NOTICE
            || p.get(1).ok()?.u().ok()? != VERSION
        {
            return None;
        }
        let access = u8::try_from(p.get(3).ok()?.u().ok()?)
            .ok()
            .filter(|a| *a == 0 || AgentAccess::from_code(*a).is_some())?;
        let V::Bool(marked) = p.get(4).ok()? else {
            return None;
        };
        Some(Self {
            seq: p.get(2).ok()?.u().ok()?,
            access,
            unmarked: !marked,
            grant: p.get(5).ok()?.b().ok()?,
            endpoint: p.get(6).ok()?.b().ok()?,
        })
    }
}

/// Whether a group's application payload is an agent notice.
pub(crate) fn is_notice(plain: &[u8]) -> bool {
    plain.first() != Some(&b'{')
        && cbor::decode(plain)
            .ok()
            .is_some_and(|v| v.get(0).and_then(V::u).ok() == Some(KIND_AGENT_NOTICE))
}

fn notice_payload(
    seq: u64,
    access: u8,
    unmarked: bool,
    grant: Vec<u8>,
    endpoint: Vec<u8>,
) -> Vec<u8> {
    cbor::encode(&V::M(vec![
        (0, V::U(KIND_AGENT_NOTICE)),
        (1, V::U(VERSION)),
        (2, V::U(seq)),
        (3, V::U(access.into())),
        (4, V::Bool(!unmarked)),
        (5, V::B(grant)),
        (6, V::B(endpoint)),
    ]))
}

/// The signer of a grant envelope.
fn signer_of(envelope: &[u8]) -> Option<[u8; 16]> {
    cbor::decode(envelope)
        .ok()?
        .get(2)
        .ok()?
        .a()
        .ok()?
        .first()?
        .get(0)
        .ok()?
        .b()
        .ok()?
        .try_into()
        .ok()
}

fn peer_grant(grant: &Grant, endpoint: &[u8]) -> PeerGrant {
    PeerGrant {
        hash: hex(&grant.hash),
        service: hex(&grant.service),
        endpoint: hex(endpoint),
        expires_s: grant.expires_at.unwrap_or(0),
    }
}

/// Checks a grant said in a group: signed by the very device that said it, which the group authenticates as that
/// member's, for that member's account and this Room, allowing a send and not revoked.
fn check_room_grant(
    room: &[u8],
    account: &str,
    device: &[u8; 16],
    pk: &[u8],
    envelope: &[u8],
    endpoint: &[u8],
) -> Option<PeerGrant> {
    if envelope.len() > MAX_GRANT_BYTES || endpoint.len() != 16 || signer_of(envelope)? != *device {
        return None;
    }
    let body = sig::open_envelope(
        envelope,
        LBL_GRANT_SIG,
        PROFILE_V1,
        sig::ROLE_CONTROLLER,
        device,
        pk,
    )
    .ok()?;
    let grant = Grant::from_body(&body).ok()?;
    (hex(&grant.account) == account
        && grant.issuer_device == device
        && !grant.revoked
        && grant.actions.contains(ACTION_SEND)
        && grant.scopes.contains(&(SCOPE_ROOM, room.to_vec())))
    .then(|| peer_grant(&grant, endpoint))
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
            V::Bool(c.all),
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
    let [id, name, connected_at, expires_at, chats, V::Bool(all)] = v.a().ok()? else {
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
        // A one-to-one chat's account-wide key, or a group's id.
        if !matches!(key.len(), 64 | 129) || map.insert(key.to_string(), access).is_some() {
            return None;
        }
    }
    Some(Some(Connection {
        id: id.to_string(),
        name: name.to_string(),
        connected_at: connected_at.u().ok()?,
        expires_at: expires_at.u().ok()?,
        chats: map,
        all: *all,
        ..Connection::default()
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
            || (expires_at != AGENT_NO_END_MS
                && expires_at > now.saturating_add(MAX_AGENT_LIFETIME_MS))
        {
            return invalid;
        }
        if !self.may_grant() {
            return OutcomeClass::Rejected {
                reason: RejectReason::Unauthorized,
            };
        }
        // Connecting again while connected renames it or moves its end; the chats chosen and its identity stay.
        let mut connection = self.st.app.agent.live(now).cloned().unwrap_or_else(|| {
            let (mut id, mut service, mut endpoint) = ([0u8; 16], [0u8; 32], [0u8; 16]);
            self.rng.fill_bytes(&mut id);
            self.rng.fill_bytes(&mut service);
            self.rng.fill_bytes(&mut endpoint);
            Connection {
                id: hex(&id),
                connected_at: now,
                service: hex(&service),
                endpoint: hex(&endpoint),
                ..Connection::default()
            }
        });
        connection.name = name.to_string();
        connection.expires_at = expires_at;
        let unavailable = OutcomeClass::Rejected {
            reason: RejectReason::Unavailable,
        };
        let Some(grant) = self.issue_grant(&connection.service, expires_at, None) else {
            return unavailable;
        };
        connection.grant = hex(&grant);
        // Each group's grant is signed again, with the new end, before it is next told.
        connection.room_grants.clear();
        let agent = &mut self.st.app.agent;
        agent.mine = Some(connection);
        // Contacts whose chats it may send in are told the new grant.
        agent
            .told
            .retain(|_, code| *code < told_code(AgentAccess::Send.code(), false));
        agent
            .room_told
            .retain(|_, (code, _)| *code < told_code(AgentAccess::Send.code(), false));
        agent.changed();
        self.sync_agent();
        OutcomeClass::Committed
    }

    /// A new RepresentationGrant for `service`, signed by this control device against the account state it holds
    /// (ADR-0129, ADR-0262): it may send, until the connection ends, and nothing else. In a Room it names that Room;
    /// otherwise the account's own scope.
    fn issue_grant(
        &mut self,
        service: &str,
        expires_at: u64,
        room: Option<[u8; 32]>,
    ) -> Option<Vec<u8>> {
        let (head, ..) = self.acs_head()?;
        let mut incarnation = [0u8; 16];
        let mut randomness = [0u8; 32];
        self.rng.fill_bytes(&mut incarnation);
        self.rng.fill_bytes(&mut randomness);
        let service = h32(service).ok()?;
        let digest = |h: [u8; 32]| V::M(vec![(0, V::U(1)), (1, V::B(h.to_vec()))]);
        let device = self.st.device.as_ref()?;
        let body = cbor::encode(&V::M(vec![
            (0, V::U(51)),
            (1, V::U(1)),
            (2, V::B(incarnation.to_vec())),
            (3, V::B(head.account_id.to_vec())),
            (4, V::B(service.to_vec())),
            (
                5,
                V::A(vec![V::M(vec![
                    (
                        0,
                        V::U(if room.is_some() {
                            SCOPE_ROOM
                        } else {
                            SCOPE_PERSONAL
                        }),
                    ),
                    (1, V::B(room.unwrap_or(head.account_id).to_vec())),
                ])]),
            ),
            (6, V::A(vec![V::T(ACTION_SEND.to_string())])),
            (8, V::B(device.device_id.to_vec())),
            (
                9,
                V::M(vec![
                    (0, V::U(head.generation.max(1))),
                    (1, digest(head.hash())),
                ]),
            ),
            (11, V::U(expires_at / 1000)),
            (12, V::U(1)),
            (14, V::U(1)),
        ]));
        Grant::from_body(&body).ok()?;
        let signature = device.signer.sign_with(
            &ds_sig(
                LBL_GRANT_SIG,
                PROFILE_V1,
                sig::ROLE_CONTROLLER,
                &device.device_id,
                &body,
            ),
            randomness,
        );
        Some(sig::envelope(
            body,
            vec![sig::signature_entry(
                &device.device_id,
                PROFILE_V1,
                sig::ROLE_CONTROLLER,
                signature,
            )],
        ))
    }

    pub(super) fn set_agent_all(&mut self, on: bool) -> OutcomeClass {
        let now = self.now_ms;
        if on && !self.may_grant() {
            return OutcomeClass::Rejected {
                reason: RejectReason::Unauthorized,
            };
        }
        let agent = &mut self.st.app.agent;
        let Some(c) = agent.mine.as_mut().filter(|c| c.expires_at > now) else {
            return OutcomeClass::Rejected {
                reason: RejectReason::NotFound,
            };
        };
        if c.all != on {
            c.all = on;
            if !on {
                c.room_grants
                    .retain(|room, _| c.chats.get(room) == Some(&AgentAccess::Send));
            }
            agent.changed();
            self.sync_agent();
        }
        OutcomeClass::Committed
    }

    pub(super) fn set_agent_mark(&mut self, on: bool) -> OutcomeClass {
        let now = self.now_ms;
        let agent = &mut self.st.app.agent;
        let Some(c) = agent.mine.as_mut().filter(|c| c.expires_at > now) else {
            return OutcomeClass::Rejected {
                reason: RejectReason::NotFound,
            };
        };
        if c.unmarked == on {
            c.unmarked = !on;
            agent.changed();
            self.sync_agent();
        }
        OutcomeClass::Committed
    }

    /// A message the agent sends by itself, in a chat it may send in, once the contact or the group has been told.
    pub(super) fn send_agent_message(
        &mut self,
        op: &OperationId,
        conv: &str,
        text: &str,
    ) -> Result<(), CoreError> {
        const KIND: &str = "SendAgentMessage";
        let now = self.now_ms;
        let may = self.may_grant();
        let room = self.st.app.groups.contains_key(conv);
        let agent = &mut self.st.app.agent;
        agent.sent_at.retain(|at| now.saturating_sub(*at) < HOUR_MS);
        let held = self.st.app.agent.live(now).and_then(|c| {
            let (key, told, grant) = if room {
                let told = self.st.app.agent.room_told.get(conv).map(|t| t.0);
                (conv.to_string(), told, c.room_grants.get(conv)?)
            } else {
                let key = preferences::item_key(self.st.app.relationships.get(conv)?)?;
                (key, self.st.app.agent.told.get(conv).copied(), &c.grant)
            };
            let access = c.access(&key)?;
            (access == AgentAccess::Send && told == Some(told_code(access.code(), c.unmarked)))
                .then(|| c.author_with(grant))
                .flatten()
        });
        let refused = match &held {
            _ if !may => Some(RejectReason::Unauthorized),
            None => Some(RejectReason::PolicyDenied),
            Some(_) if self.st.app.agent.sent_at.len() >= AGENT_SENDS_PER_HOUR => {
                Some(RejectReason::RateLimited)
            }
            Some(_) => None,
        };
        let Some(author) = held.filter(|_| refused.is_none()) else {
            let reason = refused.unwrap_or(RejectReason::PolicyDenied);
            self.record(op, KIND, OutcomeClass::Rejected { reason }, None);
            return Ok(());
        };
        self.st.app.agent.sent_at.push(now);
        if room {
            return self.send_room_agent_text(op, KIND, conv, text, &author);
        }
        self.compose_as(
            Some(&author),
            op,
            KIND,
            conv,
            Some(text),
            vec![],
            None,
            None,
            &[],
        )
    }

    /// Checks a grant a contact's device sent: signed by an active control device of that contact's account, for that
    /// account, allowing a send and not revoked.
    fn check_peer_grant(&self, conv: &str, envelope: &[u8], endpoint: &[u8]) -> Option<PeerGrant> {
        if envelope.len() > MAX_GRANT_BYTES || endpoint.len() != 16 {
            return None;
        }
        let rel = self.st.app.relationships.get(conv)?;
        let head = crate::crypto::binding::Acs::from_body(&unhex(&rel.peer_acs_body).ok()?).ok()?;
        let account = crate::room_control::ControllerAccount {
            head,
            credentials: rel
                .peer_credentials
                .iter()
                .filter_map(|c| unhex(c).ok())
                .collect(),
        };
        let signer = signer_of(envelope)?;
        let accounts = [account];
        let (account, credential) = crate::room_control::controller_device(&accounts, &signer)?;
        let body = sig::open_envelope(
            envelope,
            LBL_GRANT_SIG,
            PROFILE_V1,
            sig::ROLE_CONTROLLER,
            &signer,
            &credential.signing_pk,
        )
        .ok()?;
        let grant = Grant::from_body(&body).ok()?;
        (grant.account == account.head.account_id
            && grant.issuer_device == signer
            && !grant.revoked
            && grant.actions.contains(ACTION_SEND))
        .then(|| peer_grant(&grant, endpoint))
    }

    /// How a received agent message of a one-to-one chat is kept. Our own are always marked here.
    pub(super) fn agent_mark(
        &self,
        conv: &str,
        event: &events::AgentEvent,
        sender: [u8; 16],
        sibling: bool,
    ) -> u8 {
        if sibling {
            return 1;
        }
        self.st.app.agent.mark_of(conv, event, sender, self.now_ms)
    }

    /// The key a chat is chosen by: the group's own id, or the account-wide key of a one-to-one chat.
    fn agent_chat_key(&self, conv: &str) -> Option<String> {
        if self.st.app.groups.contains_key(conv) {
            return Some(conv.to_string());
        }
        preferences::item_key(self.st.app.relationships.get(conv)?)
    }

    /// One chat's access for the connection on this device. `None` takes it away.
    pub(super) fn set_agent_chat(
        &mut self,
        conv: &str,
        access: Option<AgentAccess>,
    ) -> OutcomeClass {
        let invalid = OutcomeClass::Rejected {
            reason: RejectReason::Invalid,
        };
        let now = self.now_ms;
        let Some(key) = self.agent_chat_key(conv) else {
            return invalid;
        };
        let Some(current) = self.st.app.agent.live(now).cloned() else {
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
            if access != Some(AgentAccess::Send) {
                c.room_grants.remove(conv);
            }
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
        self.sync_agent_rooms();
    }

    /// The grant that names this Room, signed now if there is none yet, and the agent's endpoint.
    fn room_authored(&mut self, room: &str, conv: [u8; 32]) -> Option<(Vec<u8>, Vec<u8>)> {
        let c = self.st.app.agent.mine.as_ref()?;
        let endpoint = unhex(&c.endpoint).ok()?;
        if let Some(grant) = c.room_grants.get(room) {
            return Some((unhex(grant).ok()?, endpoint));
        }
        let (service, expires_at) = (c.service.clone(), c.expires_at);
        let grant = self.issue_grant(&service, expires_at, Some(conv))?;
        let c = self.st.app.agent.mine.as_mut()?;
        c.room_grants.insert(room.to_string(), hex(&grant));
        Some((grant, endpoint))
    }

    /// Tells each group what the agent has in it, when that changed or the group's devices did.
    fn sync_agent_rooms(&mut self) {
        let now = self.now_ms;
        let agent = &self.st.app.agent;
        let mine = agent.live(now);
        let unmarked = mine.is_some_and(|c| c.unmarked);
        let every = mine.is_some_and(|c| c.all);
        let rooms: std::collections::BTreeSet<String> = agent
            .room_told
            .keys()
            .chain(mine.into_iter().flat_map(|c| c.chats.keys()))
            .chain(self.st.app.groups.keys().filter(|_| every))
            .filter(|room| self.st.app.groups.contains_key(*room))
            .cloned()
            .collect();
        let mut due = vec![];
        for room in rooms {
            let Ok(conv) = h32(&room) else {
                continue;
            };
            let access = mine
                .and_then(|c| c.access(&room))
                .map_or(0, AgentAccess::code);
            let code = told_code(access, unmarked);
            let told = agent.room_told.get(&room);
            if code == 0 && told.is_none_or(|t| t.0 == 0) {
                continue;
            }
            let devices = self.st.app.group_devices_digest(&conv);
            if told != Some(&(code, devices.clone())) {
                due.push((room, conv, access, code, devices));
            }
        }
        for (room, conv, access, code, devices) in due.into_iter().take(PER_PASS) {
            let (grant, endpoint) = if access == AgentAccess::Send.code() {
                let Some(authored) = self.room_authored(&room, conv) else {
                    continue;
                };
                authored
            } else {
                Default::default()
            };
            let seq = self.st.app.agent.notice_seq.saturating_add(1);
            let payload = notice_payload(seq, access, unmarked, grant, endpoint);
            let sent = self.in_room(|app, ctx| app.group_agent_notice(ctx, &conv, &payload));
            if matches!(sent, Ok(Ok(()))) {
                self.st.app.agent.notice_seq = seq;
                self.st.app.agent.room_told.insert(room, (code, devices));
            }
        }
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
        let mine = agent.live(now);
        let unmarked = mine.is_some_and(|c| c.unmarked);
        let mut due: Vec<(String, Option<String>, u8)> = vec![];
        for r in self.st.app.relationships.values() {
            if r.state != RelState::Active || r.blocked || r.peer_closed_at.is_some() {
                continue;
            }
            let access = preferences::item_key(r)
                .and_then(|k| mine?.access(&k))
                .map_or(0, AgentAccess::code);
            let code = told_code(access, unmarked);
            let told = |key: &str| agent.told.get(key).copied().unwrap_or(0);
            if told(&r.id) != code {
                due.push((r.id.clone(), None, access));
            }
            for (dev, sibling) in self.conv_devices(r) {
                if !sibling && told(&format!("{}/{dev}", r.id)) != code {
                    due.push((r.id.clone(), Some(dev), access));
                }
            }
        }
        let authored = mine.and_then(|c| Some((unhex(&c.grant).ok()?, unhex(&c.endpoint).ok()?)));
        let mut handed = 0;
        for (conv, dev, access) in due {
            if handed >= PER_PASS {
                break;
            }
            let seq = self.st.app.agent.notice_seq.saturating_add(1);
            let (grant, endpoint) = authored
                .clone()
                .filter(|_| access == AgentAccess::Send.code())
                .unwrap_or_default();
            let payload = notice_payload(seq, access, unmarked, grant, endpoint);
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
                self.st
                    .app
                    .agent
                    .told
                    .insert(key, told_code(access, unmarked));
                handed += 1;
            }
        }
    }

    /// A contact's device says what its agent has in this chat. Only a strictly newer report replaces what it said.
    pub(super) fn on_agent_notice(&mut self, conv: &str, sender: &[u8; 16], p: &V) -> bool {
        let Some(said) = Said::read(p) else {
            return false;
        };
        if !self.st.app.relationships.contains_key(conv) {
            return true;
        }
        let notice = PeerNotice {
            seq: said.seq,
            access: said.access,
            unmarked: said.unmarked,
            grant: self.check_peer_grant(conv, said.grant, said.endpoint),
            account: String::new(),
        };
        self.st.app.agent.hear(conv, sender, notice);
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

/// Who has an agent in a group, for its info page: this person first. A report from a device that has left the group,
/// or that is no longer that member's, does not count.
pub(crate) fn room_agents(
    st: &ProfileState,
    room: &str,
    now_ms: u64,
) -> Vec<crate::groups::flow::GroupAgent> {
    let Some(me) = st.device.as_ref().map(|d| hex(&d.account_id)) else {
        return vec![];
    };
    let devices = st.app.group_devices.get(room);
    let yours = (st.app.agent)
        .own_access(room, now_ms, |d| may_hold(st, d))
        .map(|access| crate::groups::flow::GroupAgent {
            account: me.clone(),
            access,
            you: true,
        });
    let theirs = st
        .app
        .agent
        .room_access(room, &me, |device, account| {
            devices
                .and_then(|d| d.get(device))
                .is_some_and(|r| r.account == account)
        })
        .into_iter()
        .map(|(account, access)| crate::groups::flow::GroupAgent {
            account,
            access,
            you: false,
        });
    yours.into_iter().chain(theirs).collect()
}

/// The connections to show: this device's and the other devices'.
pub(crate) fn agents_view(st: &ProfileState, now_ms: u64, can_connect: bool) -> AgentsView {
    let agent = &st.app.agent;
    // The conversation a key names here, and what it has been told of this device's connection.
    let conv_of = |key: &str| {
        if let Some((room, _)) = st.app.groups.get_key_value(key) {
            return Some((room.clone(), agent.room_told.get(room).map_or(0, |t| t.0)));
        }
        let r = st
            .app
            .relationships
            .values()
            .find(|r| preferences::item_key(r).as_deref() == Some(key))?;
        Some((r.id.clone(), agent.told.get(&r.id).copied().unwrap_or(0)))
    };
    // The chats a connection has, as this device names them.
    let chats_of = |c: &Connection| -> Vec<(String, AgentAccess, u8)> {
        if c.all {
            let direct = st.app.relationships.values();
            let direct = direct
                .filter(|r| r.peer_closed_at.is_none())
                .filter_map(preferences::item_key);
            return (direct.chain(st.app.groups.keys().cloned()))
                .filter_map(|key| conv_of(&key))
                .map(|(conv, told)| (conv, AgentAccess::Send, told))
                .collect();
        }
        (c.chats.iter())
            .filter_map(|(key, access)| conv_of(key).map(|(conv, told)| (conv, *access, told)))
            .collect()
    };
    let mine = agent.live(now_ms).map(|c| AgentView {
        name: c.name.clone(),
        connected_at: c.connected_at,
        expires_at: c.expires_at,
        marked: !c.unmarked,
        all: c.all,
        chats: chats_of(c)
            .into_iter()
            .map(|(conversation_id, access, told)| AgentChatView {
                conversation_id,
                access,
                // The chat info has been told before anything is handed to the program.
                ready: told / 2 >= access.code(),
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
                all: c.all,
                chats: chats_of(c)
                    .into_iter()
                    .map(|(conversation_id, access, _)| AgentChatView {
                        conversation_id,
                        access,
                        ready: true,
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
