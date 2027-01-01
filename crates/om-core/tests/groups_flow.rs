// SPDX-License-Identifier: MPL-2.0
//! Ordinary groups, slice 3 (ADR-0177): invite, accept, add, leave, remove and group text through `GroupCrypto`,
//! driven with the TEST-ONLY fake engine. Three devices on two accounts: A1 (account A), B1 and B2 (account B).
//! The fake is not cryptography; these tests are evidence about Core's flow, not about MLS.

use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;
use om_core::crypto::sig::DeviceSigner;
use om_core::groups::flow::*;
use om_core::groups::mls::{CryptoEnv, GroupCrypto};
use om_core::groups::room::{AdminRight, MemberRight, Setting};
use om_core::route::RelaySet;
use om_core::state::{AppState, RelState, Relationship};

mod group_heads;

struct Dev {
    app: AppState,
    eng: engine::Eng,
    signer: DeviceSigner,
    rng: InsecureTestRng,
    account: Vec<u8>,
    /// Head view knobs for the endpoint binding tests (see `refresh_heads`).
    messaging: bool,
    revoked: Vec<Vec<u8>>,
    quarantined: Vec<Vec<u8>>,
    unpinned: Vec<u8>,
    /// Group calls (ADR-0293); `None` is the switch in its default, off position.
    calls: Option<om_core::calls::group_call::RoomCalls>,
    /// Larger Rooms (ADR-0324); off is the default.
    large_rooms: bool,
}

impl Dev {
    fn new(tag: u8, account: u8) -> Self {
        let mut rng = InsecureTestRng::from_label(&[b'f', tag]);
        let signer = DeviceSigner::generate(&mut rng);
        Dev {
            app: AppState::default(),
            eng: engine::with_signer(&[tag; 16], &signer),
            signer,
            rng,
            account: vec![account; 32],
            messaging: false,
            revoked: vec![],
            quarantined: vec![],
            unpinned: vec![],
            calls: None,
            large_rooms: false,
        }
    }
    fn id(&self) -> Vec<u8> {
        self.eng.device_id().to_vec()
    }
    fn release(&mut self) -> DeviceRelease {
        let kp = self
            .eng
            .key_package_for(
                &mut CryptoEnv {
                    rng: &mut self.rng,
                    now_ms: NOW,
                },
                om_core::groups::migration::NEW_GROUP_PROFILE,
            )
            .unwrap();
        DeviceRelease {
            device: om_core::crypto::hex(&self.id()),
            key_package: om_core::crypto::hex(&kp.bytes),
            pk: om_core::crypto::hex(&self.signer.public()),
        }
    }
}

/// The engine under test: the TEST-ONLY fake by default; stock OpenMLS with `--features groups-openmls`
/// (which depends on the proposed ADR-0187). The scenarios are identical; fake-only tests are `cfg`-gated.
#[cfg(not(feature = "groups-openmls"))]
mod engine {
    pub use om_core::groups::fake::{FakeGroupCrypto as Eng, FakeLoader as Loader};
    pub fn new(id: &[u8]) -> Eng {
        Eng::new(id)
    }
    pub fn with_signer(id: &[u8], s: &om_core::crypto::sig::DeviceSigner) -> Eng {
        super::attested(Eng::new(id), id, s)
    }
}
#[cfg(feature = "groups-openmls")]
mod engine {
    pub use om_core::groups::openmls::{OpenMlsGroupCrypto as Eng, OpenMlsLoader as Loader};
    pub fn new(id: &[u8]) -> Eng {
        Eng::new(id).expect("engine")
    }
    pub fn with_signer(id: &[u8], s: &om_core::crypto::sig::DeviceSigner) -> Eng {
        super::attested(new(id), id, s)
    }
}

const NOW: u64 = 1_800_000_000_000;

/// The engine with the attestation Core's own engine opening would give it: the device signs its dedicated leaf key.
fn attested(mut e: engine::Eng, id: &[u8], s: &DeviceSigner) -> engine::Eng {
    let did: [u8; 16] = id.try_into().expect("16-byte device id");
    let att = om_core::groups::endpoint::attest_leaf(s, &did, &e.signature_key(), [7; 32]);
    e.set_attestation(att).expect("attestation");
    e
}

macro_rules! ctx {
    ($d:expr) => {
        &mut GroupCtx {
            engine: &mut $d.eng,
            rng: &mut $d.rng,
            now_ms: NOW,
            signer: &$d.signer,
            my_account: $d.account.clone(),
            calls: $d.calls.as_mut(),
            large_rooms: $d.large_rooms,
            home: Some("https://home.example".into()),
        }
    };
}

fn rel(peer_account: u8, state: RelState) -> (String, Relationship) {
    let id = format!("rel-{peer_account}");
    let relay = serde_json::to_value(RelaySet::default()).unwrap();
    let r: Relationship = serde_json::from_value(serde_json::json!({
        "id": id, "personId": "p", "displayName": "P", "state": state,
        "peerAccountId": om_core::crypto::hex(&[peer_account; 32]),
        "peerDeviceId": "00", "peerIk": "00", "peerAcsBody": "00", "peerCredentials": [],
        "myMailbox": "00", "myRelays": relay, "peerRelays": relay,
        "blocked": false, "integrityFailures": 0, "createdAt": 0, "messages": []
    }))
    .unwrap();
    (id, r)
}

fn with_rel(d: &mut Dev, peer: u8, st: RelState) -> String {
    let (id, r) = rel(peer, st);
    d.app.relationships.insert(id.clone(), r);
    id
}

/// Give every device its own account's head and pin the other accounts' heads on its relationships. All devices of
/// an account are control devices of one head unless a device is `messaging`; per observer, `revoked` devices are
/// listed as revoked, `quarantined` as quarantined, and an account in `unpinned` is not pinned at all.
fn refresh_heads(devs: &mut [Dev]) {
    let mut accounts: Vec<Vec<u8>> = devs.iter().map(|d| d.account.clone()).collect();
    accounts.sort();
    accounts.dedup();
    for i in 0..devs.len() {
        let obs = &devs[i];
        let heads: Vec<group_heads::Head> = accounts
            .iter()
            .filter(|a| !obs.unpinned.contains(&a[0]) || **a == obs.account)
            .map(|a| {
                let of = |pred: &dyn Fn(&Dev) -> bool| -> Vec<group_heads::Dev> {
                    devs.iter()
                        .filter(|d| &d.account == a && pred(d))
                        .map(|d| (d.id(), d.signer.public()))
                        .collect()
                };
                let revoked = |d: &Dev| obs.revoked.contains(&d.id());
                let quar = |d: &Dev| obs.quarantined.contains(&d.id());
                group_heads::head_with(
                    a,
                    &of(&|d| !d.messaging && !revoked(d) && !quar(d)),
                    &of(&|d| d.messaging && !revoked(d) && !quar(d)),
                    &of(&|d| revoked(d)),
                    &of(&|d| quar(d) && !revoked(d)),
                )
            })
            .collect();
        let own = heads.iter().find(|h| h.account == obs.account).unwrap();
        let peers: Vec<&group_heads::Head> = heads.iter().collect();
        let (own, peers) = (
            group_heads::Head {
                account: own.account.clone(),
                acs: own.acs.clone(),
                creds: own.creds.clone(),
            },
            peers,
        );
        let d = &mut devs[i];
        group_heads::install(&mut d.app, &own, &peers);
    }
}

/// Deliver every outbound of `rep` (and, recursively, what the receivers answer); return all events by device index.
fn pump(devs: &mut [Dev], from: usize, rep: GroupReply) -> Vec<(usize, GroupEvent)> {
    refresh_heads(devs);
    let mut ev: Vec<(usize, GroupEvent)> = rep.events.into_iter().map(|e| (from, e)).collect();
    for o in rep.out {
        let targets: Vec<(usize, Sender)> = match &o.to {
            Target::Relationship(r) => {
                let peer = devs[from].app.relationships[r].peer_account_id.clone();
                let mine = devs[from].account[0];
                (0..devs.len())
                    .filter(|i| om_core::crypto::hex(&devs[*i].account) == peer)
                    .map(|i| (i, Sender::Relationship(format!("rel-{mine}"))))
                    .collect()
            }
            Target::Device { device, .. } => (0..devs.len())
                .filter(|i| devs[*i].id() == *device)
                .map(|i| (i, Sender::Device(devs[from].id())))
                .collect(),
        };
        for (i, s) in targets {
            let d = &mut devs[i];
            let r = d.app.group_receive(ctx!(d), s, (*o.wire).clone()).unwrap();
            ev.extend(pump(devs, i, r));
        }
    }
    ev
}

fn has(ev: &[(usize, GroupEvent)], dev: usize, e: &GroupEvent) -> bool {
    ev.iter().any(|(i, x)| *i == dev && x == e)
}

fn conv_of(d: &Dev) -> Vec<u8> {
    match d.app.group_query(GroupQuery::Groups).unwrap() {
        GroupView::Groups(g) => om_core::crypto::unhex(&g[0].conversation_id).unwrap(),
        _ => unreachable!(),
    }
}
fn detail(d: &Dev, conv: &[u8]) -> GroupDetail {
    match d
        .app
        .group_query(GroupQuery::Group {
            conversation_id: conv.to_vec(),
        })
        .unwrap()
    {
        GroupView::Group(g) => *g,
        _ => unreachable!(),
    }
}
fn texts(d: &Dev, conv: &[u8]) -> Vec<String> {
    match d
        .app
        .group_query(GroupQuery::Messages {
            conversation_id: conv.to_vec(),
        })
        .unwrap()
    {
        GroupView::Messages(m) => m.into_iter().map(|x| x.text).collect(),
        _ => unreachable!(),
    }
}

/// A creates a group inviting B; B1 accepts (releasing B1 and B2); the Add is prepared but not yet accepted.
fn invited_and_accepted() -> (Vec<Dev>, Vec<u8>, String) {
    invited_and_accepted_with(false)
}

/// As [`invited_and_accepted`], with the creator's larger-Rooms switch set to `large`.
fn invited_and_accepted_with(large: bool) -> (Vec<Dev>, Vec<u8>, String) {
    let mut devs = vec![Dev::new(0xa1, 1), Dev::new(0xb1, 2), Dev::new(0xb2, 2)];
    devs[0].large_rooms = large;
    let ra = with_rel(&mut devs[0], 2, RelState::Active);
    with_rel(&mut devs[1], 1, RelState::Active);
    with_rel(&mut devs[2], 1, RelState::Active);
    let d = &mut devs[0];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Create {
                name: "Book club".into(),
                relationship_ids: vec![ra],
            },
        )
        .unwrap();
    let ev = pump(&mut devs, 0, rep);
    let conv = conv_of(&devs[0]);
    let inv = match &ev
        .iter()
        .find(|(i, e)| *i == 1 && matches!(e, GroupEvent::InviteReceived { .. }))
        .unwrap()
        .1
    {
        GroupEvent::InviteReceived { invite_id } => invite_id.clone(),
        _ => unreachable!(),
    };
    assert!(
        devs[2].app.group_invites.contains_key(&inv),
        "B2 got it too"
    );
    let sibling = devs[2].release();
    let d = &mut devs[1];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Accept {
                invite_id: inv.clone(),
                siblings: vec![sibling],
            },
        )
        .unwrap();
    // own-device sync stand-in: B2 learns that the invitation was accepted
    devs[2].app.group_invites.get_mut(&inv).unwrap().state = InviteState::Accepted;
    let ev = pump(&mut devs, 1, rep);
    assert!(
        ev.iter()
            .any(|(i, e)| *i == 0 && matches!(e, GroupEvent::CommitPrepared { .. })),
        "{ev:?}"
    );
    (devs, conv, inv)
}

/// The device's Commit still in flight. Accepted entries stay in the journal, and ids are random, so the first key is
/// not always the open one.
fn commit_id(d: &Dev) -> String {
    use om_core::groups::journal::JournalState;
    d.app
        .group_journal
        .iter()
        .find(|(_, e)| {
            matches!(
                e.state,
                JournalState::CandidatePrepared | JournalState::PublishedUnconfirmed
            )
        })
        .map(|(k, _)| k.clone())
        .unwrap_or_else(|| d.app.group_journal.keys().next().unwrap().clone())
}

/// ADR-0324: with larger Rooms off a new Room is on profile 3; with them on it is on profile 4, and the invitee, whose
/// own switch is off, joins it and reads the same profile.
#[test]
fn larger_rooms_put_a_new_room_on_profile_4_and_others_join_it() {
    use om_core::groups::migration::{
        HYBRID_PQ_DRAFT_GROUP_PROFILE, HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE,
    };
    let profile = |d: &Dev, conv: &[u8]| {
        d.eng
            .group_profile(&d.app.group_mls_id(conv).unwrap())
            .unwrap()
    };
    let (devs, conv, _) = invited_and_accepted_with(false);
    assert_eq!(profile(&devs[0], &conv), HYBRID_PQ_DRAFT_GROUP_PROFILE);
    let (mut devs, conv, _) = invited_and_accepted_with(true);
    assert_eq!(
        profile(&devs[0], &conv),
        HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE
    );
    let id = commit_id(&devs[0]);
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: id.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: id })
        .unwrap();
    let ev = pump(&mut devs, 0, rep);
    for i in [1, 2] {
        assert!(
            has(
                &ev,
                i,
                &GroupEvent::Joined {
                    conversation_id: conv.clone()
                }
            ),
            "{ev:?}"
        );
        assert_eq!(
            profile(&devs[i], &conv),
            HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE
        );
    }
}

#[test]
fn invite_accept_add_welcome_then_text_both_ways() {
    let (mut devs, conv, inv) = invited_and_accepted();
    // before the Add is accepted B is shown as invited, not as a member, and nothing can be sent under the candidate
    let det = detail(&devs[0], &conv);
    assert_eq!(det.summary.members, 1);
    assert!(det.people.iter().any(|p| p.status == "invited"));
    assert!(!det.can_send);
    let d = &mut devs[0];
    let e = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: "x".into(),
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "commit_in_flight");
    // publish, accept, Welcome
    let id = commit_id(&devs[0]);
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: id.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: id })
        .unwrap();
    let ev = pump(&mut devs, 0, rep);
    assert!(
        ev.iter()
            .any(|(i, e)| *i == 0 && matches!(e, GroupEvent::MemberAdded { .. }))
    );
    for i in [1, 2] {
        assert!(
            has(
                &ev,
                i,
                &GroupEvent::Joined {
                    conversation_id: conv.clone()
                }
            ),
            "device {i} joined"
        );
    }
    let h0 = devs[0].app.group(&conv).unwrap().unwrap().hash();
    for d in &devs {
        assert_eq!(d.app.group(&conv).unwrap().unwrap().hash(), h0);
        assert_eq!(d.eng.epoch(&d.app.group_mls_id(&conv).unwrap()).unwrap(), 1);
        assert_eq!(detail(d, &conv).summary.members, 2);
    }
    assert_eq!(devs[0].app.group_invites[&inv].state, InviteState::Done);
    assert_eq!(detail(&devs[0], &conv).summary.invited, 0);
    // text: A to the group, B1 back
    let d = &mut devs[0];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: "hello".into(),
            },
        )
        .unwrap();
    assert_eq!(
        rep.out.len(),
        2,
        "one per other device, no pairwise relationship fan-out"
    );
    assert!(
        rep.out
            .iter()
            .all(|o| matches!(o.to, Target::Device { .. }))
    );
    let ev = pump(&mut devs, 0, rep);
    assert!(
        ev.iter()
            .filter(|(_, e)| matches!(e, GroupEvent::MessageReceived { .. }))
            .count()
            == 2
    );
    let d = &mut devs[1];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: "hi A".into(),
            },
        )
        .unwrap();
    pump(&mut devs, 1, rep);
    for d in &devs {
        assert_eq!(texts(d, &conv), vec!["hello", "hi A"]);
    }
    // a replayed ciphertext is not stored twice
    let d = &mut devs[0];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: "again".into(),
            },
        )
        .unwrap();
    pump(&mut devs, 0, rep.clone());
    // The fake decrypts a replay and Core dedupes by message id; a real MLS engine refuses the replayed ciphertext
    // itself (its message key was already consumed), which is the stronger behaviour. Either way nothing is stored twice.
    #[cfg(not(feature = "groups-openmls"))]
    pump(&mut devs, 0, rep);
    #[cfg(feature = "groups-openmls")]
    for o in rep.out {
        let Target::Device { device, .. } = &o.to else {
            continue;
        };
        let from = devs[0].id();
        for d in devs.iter_mut().filter(|d| d.id() == *device) {
            assert!(
                d.app
                    .group_receive(ctx!(d), Sender::Device(from.clone()), (*o.wire).clone())
                    .is_err()
            );
        }
    }
    assert_eq!(texts(&devs[1], &conv).len(), 3);
    // a typed list arrives as a list (ADR-0150), and an edit writes it again
    let d = &mut devs[0];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: "- eggs\n- milk".into(),
            },
        )
        .unwrap();
    pump(&mut devs, 0, rep);
    let last = |d: &Dev| match d
        .app
        .group_query(GroupQuery::Messages {
            conversation_id: conv.to_vec(),
        })
        .unwrap()
    {
        GroupView::Messages(m) => m.last().cloned().unwrap(),
        _ => unreachable!(),
    };
    assert_eq!(last(&devs[0]).lists.len(), 2);
    assert_eq!(last(&devs[1]).lists.len(), 2);
    let id = last(&devs[0]).id;
    let d = &mut devs[0];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::EditMessage {
                conversation_id: conv.clone(),
                message_id: id,
                text: "1. eggs".into(),
            },
        )
        .unwrap();
    pump(&mut devs, 0, rep);
    assert_eq!(last(&devs[1]).text, "1. eggs");
    assert_eq!(last(&devs[1]).lists[0].ordinal, Some(1));
}

/// Finding C-1 (call-code review, 2026-12-14): a group call offers direct candidates only toward an accepted contact,
/// an Active relationship that is not blocked (ADR-0300 rule 2). A name from a pending or blocked relationship is not
/// enough, and an Active one wins over a pending one with the same account.
#[test]
fn only_an_active_unblocked_relationship_counts_as_a_call_contact() {
    let mut a = Dev::new(0xa1, 1);
    with_rel(&mut a, 2, RelState::Active);
    with_rel(&mut a, 3, RelState::AwaitingAcceptance);
    with_rel(&mut a, 4, RelState::Establishing);
    let blocked = with_rel(&mut a, 5, RelState::Active);
    a.app.relationships.get_mut(&blocked).unwrap().blocked = true;
    let acct = |n: u8| om_core::crypto::hex(&[n; 32]);
    assert!(a.app.is_call_contact(&acct(2)));
    for n in [3, 4, 5, 6] {
        assert!(!a.app.is_call_contact(&acct(n)), "account {n}");
    }
    // a second, Active relationship with the pending account makes it a contact
    let (mut id, mut r) = rel(3, RelState::Active);
    id.push_str("-b");
    r.id = id.clone();
    a.app.relationships.insert(id, r);
    assert!(a.app.is_call_contact(&acct(3)));
}

/// Finding C-5 (call-code review, 2026-12-14): one's own other devices in a call count as contacts for direct
/// candidates; a device with no known account, or an empty own account, never does.
#[test]
fn own_other_devices_count_as_call_contacts() {
    let mut a = Dev::new(0xa1, 1);
    with_rel(&mut a, 2, RelState::Active);
    let acct = |n: u8| om_core::crypto::hex(&[n; 32]);
    let accounts = vec![Some(acct(1)), Some(acct(2)), Some(acct(3)), None];
    assert_eq!(
        a.app.call_contacts(&acct(1), &accounts),
        vec![true, true, false, false]
    );
    assert_eq!(
        a.app
            .call_contacts("", &[Some(String::new()), Some(acct(1))]),
        vec![false, false]
    );
}

#[test]
fn only_an_active_relationship_may_be_invited() {
    let mut a = Dev::new(0xa1, 1);
    let unbound = with_rel(&mut a, 2, RelState::AcceptedUnbound);
    let est = with_rel(&mut a, 3, RelState::Establishing);
    for r in [unbound.clone(), est] {
        let e = a
            .app
            .group_do(
                ctx!(a),
                GroupIntent::Create {
                    name: "g".into(),
                    relationship_ids: vec![r],
                },
            )
            .unwrap_err();
        assert_eq!(e.0, "relationship_not_active");
    }
    assert!(
        a.app.groups.is_empty(),
        "nothing created by a refused create"
    );
    let ok = with_rel(&mut a, 4, RelState::Active);
    a.app
        .group_do(
            ctx!(a),
            GroupIntent::Create {
                name: "g".into(),
                relationship_ids: vec![ok],
            },
        )
        .unwrap();
    let conv = conv_of(&a);
    let e = a
        .app
        .group_do(
            ctx!(a),
            GroupIntent::Invite {
                conversation_id: conv,
                relationship_id: unbound,
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "relationship_not_active");
    let e = a
        .app
        .group_do(
            ctx!(a),
            GroupIntent::Invite {
                conversation_id: vec![0; 32],
                relationship_id: "nope".into(),
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "unknown_group");
}

#[test]
fn unsolicited_welcome_is_dropped_and_declining_changes_nothing() {
    let mut devs = vec![Dev::new(0xa1, 1), Dev::new(0xb1, 2), Dev::new(0xb2, 2)];
    let ra = with_rel(&mut devs[0], 2, RelState::Active);
    with_rel(&mut devs[1], 1, RelState::Active);
    with_rel(&mut devs[2], 1, RelState::Active);
    let d = &mut devs[0];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Create {
                name: "g".into(),
                relationship_ids: vec![ra.clone()],
            },
        )
        .unwrap();
    let ev = pump(&mut devs, 0, rep);
    let conv = conv_of(&devs[0]);
    let inv = match &ev
        .iter()
        .find(|(i, e)| *i == 1 && matches!(e, GroupEvent::InviteReceived { .. }))
        .unwrap()
        .1
    {
        GroupEvent::InviteReceived { invite_id } => invite_id.clone(),
        _ => unreachable!(),
    };
    // a Welcome while the invitation is only Offered (not accepted) is dropped; so is one for an unknown invitation
    for id in [inv.clone(), "ff".repeat(16)] {
        let w = GroupWire::Welcome {
            invite_id: id,
            welcome: "00".into(),
            state: "00".into(),
            directory: vec![],
            bots: None,
        };
        let d = &mut devs[1];
        let r = d
            .app
            .group_receive(ctx!(d), Sender::Relationship("rel-1".into()), w)
            .unwrap();
        assert_eq!(r.events, vec![GroupEvent::Dropped("unsolicited_welcome")]);
    }
    assert!(devs[1].app.groups.is_empty());
    // decline
    let d = &mut devs[1];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Decline {
                invite_id: inv.clone(),
            },
        )
        .unwrap();
    let ev = pump(&mut devs, 1, rep);
    assert!(has(
        &ev,
        0,
        &GroupEvent::InviteDeclined {
            invite_id: inv.clone()
        }
    ));
    assert_eq!(detail(&devs[0], &conv).summary.members, 1);
    assert_eq!(detail(&devs[0], &conv).summary.invited, 0);
    assert!(
        devs[0].app.group_journal.is_empty(),
        "no Commit for a declined invitation"
    );
    // an accept after a decline is unsolicited
    let a = GroupWire::Accept {
        invite_id: inv.clone(),
        releases: vec![],
        consent: None,
    };
    let d = &mut devs[0];
    let r = d
        .app
        .group_receive(ctx!(d), Sender::Relationship(ra.clone()), a)
        .unwrap();
    assert_eq!(r.events, vec![GroupEvent::Dropped("unsolicited_accept")]);
    // the declined person can be invited again
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::Invite {
                conversation_id: conv.clone(),
                relationship_id: ra.clone(),
            },
        )
        .unwrap();
    let e = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Invite {
                conversation_id: conv,
                relationship_id: ra,
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "already_invited");
}

#[test]
fn under_recommended_a_plain_member_can_invite_and_only_admins_admit() {
    let (mut devs, conv, _) = invited_and_accepted();
    let id = commit_id(&devs[0]);
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: id.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: id })
        .unwrap();
    pump(&mut devs, 0, rep);
    // B was admitted with the Member role (D-g2). Recommended (ADR-0189 section 3): anyone in the group can add
    // people, so B may invite; admitting (the Add itself) stays with room.manage_admission.
    let r = with_rel(&mut devs[1], 3, RelState::Active);
    let d = &mut devs[1];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::Invite {
                conversation_id: conv,
                relationship_id: r,
            },
        )
        .unwrap();
}

#[test]
fn leave_is_committed_by_another_member_and_the_leaver_stops() {
    let (mut devs, conv, _) = invited_and_accepted();
    let id = commit_id(&devs[0]);
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: id.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: id })
        .unwrap();
    pump(&mut devs, 0, rep);
    let d = &mut devs[1];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Leave {
                conversation_id: conv.clone(),
            },
        )
        .unwrap();
    assert!(
        !detail(&devs[1], &conv).can_send,
        "a leaver sends nothing more"
    );
    let d = &mut devs[1];
    let e = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: "x".into(),
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "leaving");
    // the request reaches A1, which prepares the removing Commit (it cannot be self-committed)
    let ev = pump(&mut devs, 1, rep);
    let pid = match &ev
        .iter()
        .find(|(i, e)| *i == 0 && matches!(e, GroupEvent::CommitPrepared { .. }))
        .unwrap()
        .1
    {
        GroupEvent::CommitPrepared { intent_id } => intent_id.clone(),
        _ => unreachable!(),
    };
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: pid.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: pid })
        .unwrap();
    let ev2 = pump(&mut devs, 0, rep);
    assert!(
        ev2.iter()
            .any(|(i, e)| *i == 0 && matches!(e, GroupEvent::MemberRemoved { .. }))
    );
    // the Commit went out at prepare time, so the leaver's devices processed it in the first pump
    for i in [1, 2] {
        assert!(has(
            &ev,
            i,
            &GroupEvent::NoLongerMember {
                conversation_id: conv.clone()
            }
        ));
        assert!(devs[i].app.groups.is_empty());
    }
    assert_eq!(detail(&devs[0], &conv).summary.members, 1);
    // later text from A reaches nobody who left (no devices remain in A's directory)
    let d = &mut devs[0];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::SendText {
                conversation_id: conv,
                text: "bye".into(),
            },
        )
        .unwrap();
    assert!(rep.out.is_empty());
}

#[test]
fn remove_needs_authority_and_cuts_every_device() {
    let (mut devs, conv, _) = invited_and_accepted();
    let id = commit_id(&devs[0]);
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: id.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: id })
        .unwrap();
    pump(&mut devs, 0, rep);
    // B (Member) cannot remove A, and the refused intent leaves no open journal entry
    let d = &mut devs[1];
    let e = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Remove {
                conversation_id: conv.clone(),
                account: vec![1; 32],
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "not_authorized");
    assert!(devs[1].app.group_journal.is_empty());
    // A removes B
    let d = &mut devs[0];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Remove {
                conversation_id: conv.clone(),
                account: vec![2; 32],
            },
        )
        .unwrap();
    let ev = pump(&mut devs, 0, rep);
    let pid = match &ev
        .iter()
        .find(|(i, e)| *i == 0 && matches!(e, GroupEvent::CommitPrepared { .. }))
        .unwrap()
        .1
    {
        GroupEvent::CommitPrepared { intent_id } => intent_id.clone(),
        _ => unreachable!(),
    };
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: pid.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: pid })
        .unwrap();
    // the Commit was fanned out at prepare time; the removed devices processed it then
    let ev2 = pump(&mut devs, 0, rep);
    assert!(
        ev2.iter()
            .any(|(_, e)| matches!(e, GroupEvent::MemberRemoved { .. }))
    );
    for i in [1, 2] {
        assert!(
            devs[i].app.groups.is_empty(),
            "device {i} dropped the group"
        );
    }
    let _ = ev;
}

#[test]
fn records_round_trip_and_older_records_still_load() {
    let (mut devs, conv, inv) = invited_and_accepted();
    let id = commit_id(&devs[0]);
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: id.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: id })
        .unwrap();
    pump(&mut devs, 0, rep);
    let d = &mut devs[0];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: "kept".into(),
            },
        )
        .unwrap();
    pump(&mut devs, 0, rep);
    let json = serde_json::to_string(&devs[0].app).unwrap();
    let back: AppState = serde_json::from_str(&json).unwrap();
    assert_eq!(back.group_invites[&inv].state, InviteState::Done);
    assert_eq!(
        texts(
            &Dev {
                app: back.clone(),
                ..Dev::new(0xa1, 1)
            },
            &conv
        ),
        vec!["kept"]
    );
    // an engine restored from the stored record still sends
    let mut d = Dev::new(0xa1, 1);
    d.app = back;
    d.eng = d
        .app
        .group_crypto_open::<engine::Loader>()
        .unwrap()
        .unwrap();
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: "after restart".into(),
            },
        )
        .unwrap();
    assert_eq!(rep.out.len(), 2);
    // a record written before slice 3 (none of its keys) loads with empty defaults
    let mut v: serde_json::Value = serde_json::from_str(&json).unwrap();
    for k in ["groupInvites", "groupDevices", "groupMsgs", "groupLeaving"] {
        assert!(
            v.as_object_mut().unwrap().remove(k).is_some(),
            "{k} is stored"
        );
    }
    let old: AppState = serde_json::from_value(v).unwrap();
    assert!(
        old.group_invites.is_empty()
            && old.group_devices.is_empty()
            && old.group_msgs.is_empty()
            && old.group_leaving.is_empty()
    );
}

// ---- an MLS leaf is admitted only when a validated head proves it --------------------------------

/// A invited B (B1 and B2 hold the invitation); nothing accepted yet. Returns the devices and the invitation id.
fn offered(configure: impl FnOnce(&mut [Dev])) -> (Vec<Dev>, String) {
    let mut devs = vec![Dev::new(0xa1, 1), Dev::new(0xb1, 2), Dev::new(0xb2, 2)];
    configure(&mut devs);
    let ra = with_rel(&mut devs[0], 2, RelState::Active);
    with_rel(&mut devs[1], 1, RelState::Active);
    with_rel(&mut devs[2], 1, RelState::Active);
    let d = &mut devs[0];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Create {
                name: "Book club".into(),
                relationship_ids: vec![ra],
            },
        )
        .unwrap();
    let ev = pump(&mut devs, 0, rep);
    let inv = ev
        .iter()
        .find_map(|(i, e)| match e {
            GroupEvent::InviteReceived { invite_id } if *i == 1 => Some(invite_id.clone()),
            _ => None,
        })
        .unwrap();
    (devs, inv)
}

/// Deliver an Accept carrying `releases` to A, as if B1 sent it, under A's current view of B's head.
fn accept_arrives(devs: &mut [Dev], inv: &str, releases: Vec<DeviceRelease>) -> Vec<GroupEvent> {
    refresh_heads(devs);
    let d = &mut devs[0];
    // rewind a refused attempt so each case starts from the same offered invitation
    d.app.group_invites.get_mut(inv).unwrap().state = InviteState::Offered;
    d.app
        .group_receive(
            ctx!(d),
            Sender::Relationship("rel-2".into()),
            GroupWire::Accept {
                invite_id: inv.to_string(),
                releases,
                consent: None,
            },
        )
        .unwrap()
        .events
}

fn blocked(ev: &[GroupEvent], why: &str) -> bool {
    ev.iter()
        .any(|e| matches!(e, GroupEvent::AdmitBlocked { reason, .. } if *reason == why))
}

fn nothing_prepared(d: &Dev, inv: &str) {
    assert!(d.app.group_journal.is_empty(), "no Commit was prepared");
    assert_eq!(d.app.group_invites[inv].state, InviteState::Accepted);
}

#[test]
fn endpoint_binding_a_leaf_no_head_proves_for_the_invitee_is_refused() {
    let (mut devs, inv) = offered(|_| {});
    // a collaborator's own client: B1's DeviceID, a signing key that is not B1's
    let mut imposter = engine::new(&[0xb1; 16]);
    let kp = imposter
        .key_package_for(
            &mut CryptoEnv {
                rng: &mut devs[1].rng,
                now_ms: NOW,
            },
            om_core::groups::migration::NEW_GROUP_PROFILE,
        )
        .unwrap();
    let release = DeviceRelease {
        device: om_core::crypto::hex(&[0xb1; 16]),
        key_package: om_core::crypto::hex(&kp.bytes),
        pk: om_core::crypto::hex(&devs[1].signer.public()),
    };
    let ev = accept_arrives(&mut devs, &inv, vec![release]);
    assert!(blocked(&ev, "endpoint_unbound"), "{ev:?}");
    nothing_prepared(&devs[0], &inv);
}

#[test]
fn endpoint_binding_revoked_and_quarantined_devices_are_refused() {
    for quarantine in [false, true] {
        let (mut devs, inv) = offered(|_| {});
        let b2 = devs[2].id();
        if quarantine {
            devs[0].quarantined.push(b2);
        } else {
            devs[0].revoked.push(b2);
        }
        let releases = vec![devs[1].release(), devs[2].release()];
        let ev = accept_arrives(&mut devs, &inv, releases);
        assert!(blocked(&ev, "endpoint_unbound"), "{ev:?}");
        nothing_prepared(&devs[0], &inv);
    }
}

#[test]
fn endpoint_binding_swapped_duplicate_wrong_account_and_unlisted_are_refused() {
    let (mut devs, inv) = offered(|_| {});
    // swapped: B2's KeyPackage under B1's DeviceID
    let mut r = devs[2].release();
    r.device = om_core::crypto::hex(&devs[1].id());
    let ev = accept_arrives(&mut devs, &inv, vec![r]);
    assert!(blocked(&ev, "release_mismatch"), "{ev:?}");
    // swapped the other way: B1's key under B2's claimed pk
    let mut r = devs[1].release();
    r.pk = om_core::crypto::hex(&devs[2].signer.public());
    let ev = accept_arrives(&mut devs, &inv, vec![r]);
    assert!(blocked(&ev, "release_mismatch"), "{ev:?}");
    // duplicate: the same KeyPackage released twice
    let r = devs[1].release();
    let ev = accept_arrives(&mut devs, &inv, vec![r.clone(), r]);
    assert!(blocked(&ev, "endpoint_duplicate"), "{ev:?}");
    // wrong account: a device of the inviter's own account released as the invitee's
    let r = devs[0].release();
    let ev = accept_arrives(&mut devs, &inv, vec![r]);
    assert!(blocked(&ev, "endpoint_unbound"), "{ev:?}");
    // unlisted: a client no head of B lists, whatever it claims
    let mut stranger = Dev::new(0xb3, 2);
    let r = stranger.release();
    let ev = accept_arrives(&mut devs, &inv, vec![r]);
    assert!(blocked(&ev, "endpoint_unbound"), "{ev:?}");
    nothing_prepared(&devs[0], &inv);
}

#[test]
fn endpoint_binding_the_honest_path_still_passes_with_a_messaging_only_device() {
    let (mut devs, inv) = offered(|d| d[2].messaging = true);
    let siblings = vec![devs[2].release()];
    let d = &mut devs[1];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Accept {
                invite_id: inv.clone(),
                siblings,
            },
        )
        .unwrap();
    devs[2].app.group_invites.get_mut(&inv).unwrap().state = InviteState::Accepted;
    let ev = pump(&mut devs, 1, rep);
    assert!(
        ev.iter()
            .any(|(_, e)| matches!(e, GroupEvent::CommitPrepared { .. }))
    );
    let id = commit_id(&devs[0]);
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: id.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: id })
        .unwrap();
    let ev = pump(&mut devs, 0, rep);
    let conv = conv_of(&devs[0]);
    for i in [1, 2] {
        assert!(has(
            &ev,
            i,
            &GroupEvent::Joined {
                conversation_id: conv.clone()
            }
        ));
    }
    let d = &mut devs[1];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: "hi from the messaging device's account".into(),
            },
        )
        .unwrap();
    pump(&mut devs, 1, rep);
    assert_eq!(texts(&devs[0], &conv).len(), 1);
}

#[test]
fn endpoint_binding_a_welcome_with_a_leaf_no_validated_head_proves_is_refused() {
    let (mut devs, inv) = offered(|_| {});
    let siblings = vec![devs[2].release()];
    let d = &mut devs[1];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Accept {
                invite_id: inv.clone(),
                siblings,
            },
        )
        .unwrap();
    devs[2].app.group_invites.get_mut(&inv).unwrap().state = InviteState::Accepted;
    pump(&mut devs, 1, rep);
    let id = commit_id(&devs[0]);
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: id.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: id })
        .unwrap();
    // B1 holds no head for A (the inviter's leaf is unproven), B2 has the head of B's own account only
    devs[1].unpinned.push(1);
    refresh_heads(&mut devs);
    let welcome = rep
        .out
        .iter()
        .find(|o| matches!(*o.wire, GroupWire::Welcome { .. }))
        .unwrap()
        .wire
        .clone();
    let d = &mut devs[1];
    let e = d
        .app
        .group_receive(
            ctx!(d),
            Sender::Relationship("rel-1".into()),
            (*welcome).clone(),
        )
        .unwrap_err();
    assert_eq!(e.0, "endpoint_unbound");
    assert!(
        d.app
            .group_query(GroupQuery::Groups)
            .map(|v| matches!(v, GroupView::Groups(g) if g.is_empty()))
            .unwrap()
    );
    assert_eq!(d.app.group_invites[&inv].state, InviteState::Accepted);
}

/// A, B1, B2 are in the Room; A then invites C (its own account, one device) and C accepts; returns the Add reply.
fn adding_c(b_knows_c: bool) -> (Vec<Dev>, Vec<u8>, Vec<(usize, GroupEvent)>) {
    adding_c_after(b_knows_c, |_, _| {})
}

/// As [`adding_c`], with `before` run once A and B are in and before C is invited.
fn adding_c_after(
    b_knows_c: bool,
    before: impl FnOnce(&mut Vec<Dev>, &[u8]),
) -> (Vec<Dev>, Vec<u8>, Vec<(usize, GroupEvent)>) {
    let (mut devs, inv) = offered(|_| {});
    let siblings = vec![devs[2].release()];
    let d = &mut devs[1];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Accept {
                invite_id: inv.clone(),
                siblings,
            },
        )
        .unwrap();
    devs[2].app.group_invites.get_mut(&inv).unwrap().state = InviteState::Accepted;
    pump(&mut devs, 1, rep);
    let conv = conv_of(&devs[0]);
    for _ in 0..1 {
        let id = commit_id(&devs[0]);
        let d = &mut devs[0];
        d.app
            .group_do(
                ctx!(d),
                GroupIntent::CommitPublished {
                    intent_id: id.clone(),
                },
            )
            .unwrap();
        let rep = d
            .app
            .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: id })
            .unwrap();
        pump(&mut devs, 0, rep);
    }
    before(&mut devs, &conv);
    devs.push(Dev::new(0xc1, 3));
    let rc = with_rel(&mut devs[0], 3, RelState::Active);
    with_rel(&mut devs[3], 1, RelState::Active);
    with_rel(&mut devs[3], 2, RelState::Active);
    if b_knows_c {
        with_rel(&mut devs[1], 3, RelState::Active);
        with_rel(&mut devs[2], 3, RelState::Active);
    }
    let add_events = let_c_in(&mut devs, &conv, rc);
    (devs, conv, add_events)
}

/// A invites C over `rc`, C says yes, and A's Commit lets C in; returns what the prepared Add told the others.
fn let_c_in(devs: &mut [Dev], conv: &[u8], rc: String) -> Vec<(usize, GroupEvent)> {
    let d = &mut devs[0];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Invite {
                conversation_id: conv.to_vec(),
                relationship_id: rc,
            },
        )
        .unwrap();
    let ev = pump(devs, 0, rep);
    let inv_c = ev
        .iter()
        .find_map(|(i, e)| match e {
            GroupEvent::InviteReceived { invite_id } if *i == 3 => Some(invite_id.clone()),
            _ => None,
        })
        .unwrap();
    let d = &mut devs[3];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Accept {
                invite_id: inv_c,
                siblings: vec![],
            },
        )
        .unwrap();
    // the prepared Add reaches the roster devices here
    let add_events = pump(devs, 3, rep);
    let id = devs[0]
        .app
        .group_invites
        .values()
        .filter(|i| {
            i.dir == InviteDir::Outgoing
                && i.state != InviteState::Done
                && i.peer_account == om_core::crypto::hex(&[3; 32])
        })
        .find_map(|i| i.intent_id.clone())
        .unwrap();
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: id.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: id })
        .unwrap();
    pump(devs, 0, rep);
    add_events
}

#[test]
fn endpoint_binding_an_incoming_commit_adding_an_unproven_leaf_is_dropped() {
    let (devs, conv, ev) = adding_c(false);
    for i in [1, 2] {
        assert!(
            ev.iter()
                .any(|(j, e)| *j == i && matches!(e, GroupEvent::Dropped("added_endpoint_unbound"))),
            "{ev:?}"
        );
        // never applied: still at the epoch before the Add of C
        assert_eq!(
            devs[i]
                .eng
                .epoch(&devs[i].app.group_mls_id(&conv).unwrap())
                .unwrap(),
            1
        );
    }
}

#[test]
fn endpoint_binding_an_incoming_commit_adding_a_proven_leaf_is_applied() {
    let (devs, conv, ev) = adding_c(true);
    assert!(
        !ev.iter().any(|(_, e)| matches!(e, GroupEvent::Dropped(_))),
        "{ev:?}"
    );
    for i in [1, 2] {
        assert_eq!(
            devs[i]
                .eng
                .epoch(&devs[i].app.group_mls_id(&conv).unwrap())
                .unwrap(),
            2
        );
    }
}

// ---- the MLS leaf key is dedicated and attested by the device --------------------------------------

/// A client of B1's DeviceID whose leaf key is attested by `by` (a signer) over `key_of`'s leaf key.
fn attested_imposter(by: &DeviceSigner, key_of: Option<&engine::Eng>) -> engine::Eng {
    let mut e = engine::new(&[0xb1; 16]);
    let key = key_of.map_or_else(|| e.signature_key(), |k| k.signature_key());
    let att = om_core::groups::endpoint::attest_leaf(by, &[0xb1; 16], &key, [9; 32]);
    e.set_attestation(att).unwrap();
    e
}

fn released(devs: &mut [Dev], e: &mut engine::Eng) -> DeviceRelease {
    let kp = e
        .key_package_for(
            &mut CryptoEnv {
                rng: &mut devs[1].rng,
                now_ms: NOW,
            },
            om_core::groups::migration::NEW_GROUP_PROFILE,
        )
        .unwrap();
    DeviceRelease {
        device: om_core::crypto::hex(&[0xb1; 16]),
        key_package: om_core::crypto::hex(&kp.bytes),
        pk: om_core::crypto::hex(&devs[1].signer.public()),
    }
}

#[test]
fn leaf_attestation_wrong_or_absent_is_refused_and_the_honest_one_binds() {
    let (mut devs, inv) = offered(|_| {});
    // absent: B1's DeviceID with a leaf key nobody attested
    let mut bare = engine::new(&[0xb1; 16]);
    assert!(bare.attestation().is_empty());
    let r = released(&mut devs, &mut bare);
    let ev = accept_arrives(&mut devs, &inv, vec![r]);
    assert!(blocked(&ev, "endpoint_unbound"), "absent: {ev:?}");
    // wrong signer: B2's device key attests B1's leaf
    let b2 = devs[2].signer.clone();
    let other = engine::new(&[0xb9; 16]);
    let mut e = attested_imposter(&b2, None);
    let r = released(&mut devs, &mut e);
    let ev = accept_arrives(&mut devs, &inv, vec![r]);
    assert!(blocked(&ev, "endpoint_unbound"), "wrong signer: {ev:?}");
    // wrong key: B1's own attestation, but over some other leaf key
    let b1 = devs[1].signer.clone();
    let mut e = attested_imposter(&b1, Some(&other));
    let r = released(&mut devs, &mut e);
    let ev = accept_arrives(&mut devs, &inv, vec![r]);
    assert!(blocked(&ev, "endpoint_unbound"), "wrong key: {ev:?}");
    nothing_prepared(&devs[0], &inv);
    // the engine never holds the device key: its leaf key differs from the device's Ed25519 key
    assert_ne!(
        devs[1].eng.signature_key(),
        devs[1].signer.public()[..32].to_vec()
    );
    // the honest release binds
    let r = devs[1].release();
    let ev = accept_arrives(&mut devs, &inv, vec![r]);
    assert!(!blocked(&ev, "endpoint_unbound"), "honest: {ev:?}");
}

#[test]
fn a_commit_by_a_member_revoked_since_it_was_made_is_refused_at_apply_time() {
    let (mut devs, conv, _) = invited_and_accepted();
    let id = commit_id(&devs[0]);
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: id.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: id })
        .unwrap();
    pump(&mut devs, 0, rep);
    // B1 leaves; A1 answers with the removing Commit, but B2 has learned A1 was revoked in the meantime
    let a1 = devs[0].id();
    devs[2].revoked.push(a1);
    let d = &mut devs[1];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Leave {
                conversation_id: conv.clone(),
            },
        )
        .unwrap();
    let before = devs[2]
        .eng
        .epoch(&devs[2].app.group_mls_id(&conv).unwrap())
        .unwrap();
    let ev = pump(&mut devs, 1, rep);
    assert!(
        ev.iter()
            .any(|(i, e)| *i == 2 && matches!(e, GroupEvent::Dropped("committer_not_authorized"))),
        "{ev:?}"
    );
    assert_eq!(
        devs[2]
            .eng
            .epoch(&devs[2].app.group_mls_id(&conv).unwrap())
            .unwrap(),
        before,
        "refused: the epoch did not move"
    );
    assert!(!devs[2].app.groups.is_empty());
}

// ---- everyday chat in a Room: reply, reactions, edit and delete as typed events (D143) -------------------------------

use om_core::crypto::cbor::V;
use om_core::events;
use om_core::groups::GroupError;

/// A, B (B1, B2) and C in one Room, at the same epoch, A able to send.
fn room() -> (Vec<Dev>, Vec<u8>) {
    let (devs, conv, _) = adding_c(true);
    (devs, conv)
}

fn go(devs: &mut [Dev], i: usize, intent: GroupIntent) -> Vec<(usize, GroupEvent)> {
    let d = &mut devs[i];
    let rep = d.app.group_do(ctx!(d), intent).unwrap();
    pump(devs, i, rep)
}

fn msgs(d: &Dev, conv: &[u8]) -> Vec<GroupMsg> {
    match d
        .app
        .group_query(GroupQuery::Messages {
            conversation_id: conv.to_vec(),
        })
        .unwrap()
    {
        GroupView::Messages(m) => m,
        _ => unreachable!(),
    }
}

fn say(devs: &mut [Dev], i: usize, conv: &[u8], text: &str, reply_to: Option<&str>) -> String {
    let conversation_id = conv.to_vec();
    let text = text.to_string();
    let intent = match reply_to {
        None => GroupIntent::SendText {
            conversation_id,
            text,
        },
        Some(r) => GroupIntent::SendReply {
            conversation_id,
            text,
            reply_to: r.to_string(),
        },
    };
    go(devs, i, intent);
    msgs(&devs[i], conv).last().unwrap().id.clone()
}

fn react(devs: &mut [Dev], i: usize, conv: &[u8], id: &str, key: &str, present: bool) {
    go(
        devs,
        i,
        GroupIntent::SetReaction {
            conversation_id: conv.to_vec(),
            message_id: id.to_string(),
            key: key.to_string(),
            present,
        },
    );
}

fn counts(d: &Dev, conv: &[u8], id: &str) -> Vec<(String, usize, bool)> {
    msgs(d, conv)
        .iter()
        .find(|m| m.id == id)
        .map(GroupMsg::reaction_counts)
        .unwrap_or_default()
}

/// A typed event as device `from` of the Room would encrypt it (the test plays a peer that is not Core): `claimed` is the
/// account the event says it is from, `clock` its HLC. Returns the application wire.
fn craft(
    devs: &mut [Dev],
    from: usize,
    conv: &[u8],
    claimed: u8,
    clock: (u64, u32),
    kind: u64,
    body: V,
) -> GroupWire {
    let plain = events::Header {
        event_id: [0xee; 16],
        conversation_id: conv.try_into().unwrap(),
        author_account: [claimed; 32],
        author_device: devs[from].id().try_into().unwrap(),
        clock: events::Hlc {
            physical_ms: clock.0,
            logical: clock.1,
        },
        kind,
        body,
    }
    .encode();
    craft_plain(devs, from, conv, &plain)
}

fn craft_plain(devs: &mut [Dev], from: usize, conv: &[u8], plain: &[u8]) -> GroupWire {
    let d = &mut devs[from];
    let gid = d.app.group_mls_id(conv).unwrap();
    let ct = d
        .eng
        .encrypt_application(
            &mut CryptoEnv {
                rng: &mut d.rng,
                now_ms: NOW,
            },
            &gid,
            plain,
        )
        .unwrap();
    GroupWire::App {
        conversation_id: om_core::crypto::hex(conv),
        ciphertext: om_core::crypto::hex(&ct),
    }
}

/// Hand `wire` from device `from` to every other device; the result of each receive, by device index.
fn deliver(
    devs: &mut [Dev],
    from: usize,
    wire: &GroupWire,
) -> Vec<(usize, Result<GroupReply, GroupError>)> {
    refresh_heads(devs);
    let sender = devs[from].id();
    (0..devs.len())
        .filter(|i| *i != from)
        .map(|i| {
            let d = &mut devs[i];
            (
                i,
                d.app
                    .group_receive(ctx!(d), Sender::Device(sender.clone()), wire.clone()),
            )
        })
        .collect()
}

fn dropped(r: &Result<GroupReply, GroupError>, why: &str) -> bool {
    r.as_ref().is_ok_and(|r| {
        r.events
            .iter()
            .any(|e| matches!(e, GroupEvent::Dropped(w) if w == &why))
    })
}

fn target(id: &str) -> V {
    V::B(om_core::crypto::unhex(id).unwrap())
}

#[test]
fn reply_reaction_edit_and_delete_reach_every_member() {
    let (mut devs, conv) = room();
    let a = say(&mut devs, 0, &conv, "dinner at eight?", None);
    // B1 answers A's message: every device sees the link, and a reply to a message that is not here is refused before sending
    let d = &mut devs[1];
    let e = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::SendReply {
                conversation_id: conv.clone(),
                text: "x".into(),
                reply_to: "00".repeat(16),
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "not_found");
    let r = say(&mut devs, 1, &conv, "yes please", Some(&a));
    for d in &devs {
        let m = msgs(d, &conv);
        assert_eq!(m.len(), 2, "no event shows as a message of its own");
        assert_eq!(m[1].reply_to.as_deref(), Some(a.as_str()));
        assert_eq!(m[0].reply_to, None);
    }
    // C and B1 react: a count per key, `mine` only where it is ours, and our other device (B2) sees B1's as ours
    react(&mut devs, 3, &conv, &a, "👍", true);
    react(&mut devs, 1, &conv, &a, "👍", true);
    react(&mut devs, 1, &conv, &a, "❤️", true);
    assert_eq!(
        counts(&devs[0], &conv, &a),
        vec![("👍".into(), 2, false), ("❤️".into(), 1, false)]
    );
    assert_eq!(
        counts(&devs[3], &conv, &a),
        vec![("👍".into(), 2, true), ("❤️".into(), 1, false)]
    );
    assert_eq!(
        counts(&devs[2], &conv, &a),
        vec![("👍".into(), 2, true), ("❤️".into(), 1, true)]
    );
    // a reaction is removed by its owner only: B1 removing leaves C's
    react(&mut devs, 1, &conv, &a, "👍", false);
    assert_eq!(
        counts(&devs[0], &conv, &a),
        vec![("👍".into(), 1, false), ("❤️".into(), 1, false)]
    );
    // A edits: every device shows the new text, marked edited; the reply link survives an edit of the reply
    go(
        &mut devs,
        0,
        GroupIntent::EditMessage {
            conversation_id: conv.clone(),
            message_id: a.clone(),
            text: "dinner at nine?".into(),
        },
    );
    go(
        &mut devs,
        1,
        GroupIntent::EditMessage {
            conversation_id: conv.clone(),
            message_id: r.clone(),
            text: "yes, please".into(),
        },
    );
    for d in &devs {
        let m = msgs(d, &conv);
        assert_eq!((m[0].text.as_str(), m[0].edited), ("dinner at nine?", true));
        assert_eq!(
            (m[1].text.as_str(), m[1].reply_to.as_deref()),
            ("yes, please", Some(a.as_str()))
        );
    }
    // A deletes for everyone: the message and its reactions are gone, the reply stays and now points at nothing
    go(
        &mut devs,
        0,
        GroupIntent::DeleteMessage {
            conversation_id: conv.clone(),
            message_id: a.clone(),
        },
    );
    for d in &devs {
        let m = msgs(d, &conv);
        assert_eq!(m.len(), 1);
        assert_eq!(m[0].id, r);
        assert!(!m.iter().any(|x| x.id == a));
        let stored = &d.app.group_msgs[&om_core::crypto::hex(&conv)];
        let gone = stored.iter().find(|x| x.id == a).unwrap();
        assert!(gone.deleted && gone.text.is_empty() && gone.reactions.is_empty());
    }
    // nothing can be done to a deleted message
    let d = &mut devs[1];
    let e = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::SetReaction {
                conversation_id: conv.clone(),
                message_id: a.clone(),
                key: "👍".into(),
                present: true,
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "not_found");
}

#[test]
fn room_applies_an_early_delete_after_reopening_the_message_log() {
    let (mut devs, conv) = room();
    let target = [8; 16];
    let create = events::Header {
        event_id: target,
        conversation_id: conv.as_slice().try_into().unwrap(),
        author_account: devs[0].account.as_slice().try_into().unwrap(),
        author_device: devs[0].id().try_into().unwrap(),
        clock: events::Hlc {
            physical_ms: NOW,
            logical: 0,
        },
        kind: events::K_CREATE,
        body: events::message_create_body_with(Some("initial"), vec![]),
    }
    .encode();
    let create = craft_plain(&mut devs, 0, &conv, &create);
    let account = devs[0].account[0];
    let delete = craft(
        &mut devs,
        0,
        &conv,
        account,
        (NOW, 1),
        events::K_DELETE,
        V::M(vec![(0, V::B(target.to_vec()))]),
    );
    assert!(
        deliver(&mut devs, 0, &delete)
            .iter()
            .all(|(_, result)| result.is_ok())
    );
    for d in &mut devs[1..] {
        assert!(msgs(d, &conv).is_empty());
        d.app = serde_json::from_slice(&serde_json::to_vec(&d.app).unwrap()).unwrap();
    }
    assert!(
        deliver(&mut devs, 0, &create)
            .iter()
            .all(|(_, result)| result.is_ok())
    );
    for d in &devs[1..] {
        assert!(msgs(d, &conv).is_empty());
    }
}

#[test]
fn only_the_author_can_edit_or_delete() {
    let (mut devs, conv) = room();
    let a = say(&mut devs, 0, &conv, "mine", None);
    // our own intents refuse another member's message
    for intent in [
        GroupIntent::EditMessage {
            conversation_id: conv.clone(),
            message_id: a.clone(),
            text: "theirs".into(),
        },
        GroupIntent::DeleteMessage {
            conversation_id: conv.clone(),
            message_id: a.clone(),
        },
    ] {
        let d = &mut devs[1];
        assert_eq!(d.app.group_do(ctx!(d), intent).unwrap_err().0, "not_author");
    }
    // a member whose client sends one anyway (an authentic event of B) changes nothing anywhere
    let body = V::M(vec![(0, target(&a)), (1, events::rich_text("theirs"))]);
    let wire = craft(&mut devs, 1, &conv, 2, (NOW + 10, 0), events::K_EDIT, body);
    for (i, r) in deliver(&mut devs, 1, &wire) {
        assert!(dropped(&r, "not_author"), "device {i}: {r:?}");
    }
    let del = craft(
        &mut devs,
        1,
        &conv,
        2,
        (NOW + 11, 0),
        events::K_DELETE,
        V::M(vec![(0, target(&a))]),
    );
    for (i, r) in deliver(&mut devs, 1, &del) {
        assert!(dropped(&r, "not_author"), "device {i}: {r:?}");
    }
    // an event that names A as its author but arrives from B's device is refused: MLS says who sent it
    let spoof = craft(
        &mut devs,
        1,
        &conv,
        1,
        (NOW + 12, 0),
        events::K_DELETE,
        V::M(vec![(0, target(&a))]),
    );
    for (i, r) in deliver(&mut devs, 1, &spoof) {
        assert!(dropped(&r, "event_author_mismatch"), "device {i}: {r:?}");
    }
    for i in [0, 2, 3] {
        let m = msgs(&devs[i], &conv);
        assert_eq!(
            (m.len(), m[0].text.as_str(), m[0].edited),
            (1, "mine", false)
        );
    }
}

/// The group's clock follows what this device saw (EVENT_MODEL "EventClock"): an answer to a change wins over that
/// change, even from a device whose own clock is behind. A clock five minutes ahead or more is not followed.
#[test]
fn a_change_made_after_another_devices_change_wins_even_with_a_slower_clock() {
    let (mut devs, conv) = room();
    let id = say(&mut devs, 0, &conv, "hello", None);
    let edit = |text: &str| V::M(vec![(0, target(&id)), (1, events::rich_text(text))]);
    let change = |devs: &mut [Dev], from: usize, ahead: u64, text: &str| {
        let wire = craft(
            devs,
            from,
            &conv,
            1,
            (NOW + ahead, 7),
            events::K_EDIT,
            edit(text),
        );
        deliver(devs, from, &wire);
    };
    let clock = |d: &Dev| d.app.group_hlc[&om_core::crypto::hex(&conv)];
    change(&mut devs, 0, 60_000, "from a fast clock");
    assert_eq!(clock(&devs[1]), (NOW + 60_000, 7));
    say(&mut devs, 1, &conv, "answer", None);
    assert_eq!(clock(&devs[1]), (NOW + 60_000, 8), "later than what it saw");
    assert_eq!(clock(&devs[3]), (NOW + 60_000, 8), "and everybody follows");
    change(&mut devs, 0, 300_001, "from the future");
    assert_eq!(clock(&devs[1]), (NOW + 60_000, 8), "too far ahead");
}

#[test]
fn a_full_clock_from_one_member_does_not_stop_the_changes_of_others() {
    let (mut devs, conv) = room();
    let id = say(&mut devs, 0, &conv, "hello", None);
    let clock = |d: &Dev| d.app.group_hlc[&om_core::crypto::hex(&conv)];
    let react_body = V::M(vec![
        (0, target(&id)),
        (1, V::T("👍".into())),
        (2, V::Bool(true)),
    ]);
    // the largest clock a device still follows
    let full = (NOW + 300_000, u32::MAX);
    let wire = craft(&mut devs, 3, &conv, 3, full, events::K_REACTION, react_body);
    deliver(&mut devs, 3, &wire);
    assert_eq!(clock(&devs[1]), full);
    let typo = say(&mut devs, 1, &conv, "typo", None);
    go(
        &mut devs,
        1,
        GroupIntent::EditMessage {
            conversation_id: conv.clone(),
            message_id: typo.clone(),
            text: "fixed".into(),
        },
    );
    react(&mut devs, 1, &conv, &id, "🎉", true);
    react(&mut devs, 1, &conv, &id, "🎉", false);
    go(&mut devs, 1, poll_intent(&conv, false, 1));
    let poll = msgs(&devs[1], &conv).last().unwrap().id.clone();
    vote(&mut devs, 1, &conv, &poll, vec![0]).unwrap();
    vote(&mut devs, 1, &conv, &poll, vec![1]).unwrap();
    for d in &devs {
        let all = msgs(d, &conv);
        assert_eq!(all.iter().find(|m| m.id == typo).unwrap().text, "fixed");
        assert!(counts(d, &conv, &id).iter().all(|(key, ..)| key != "🎉"));
        let p = poll_of(d, &conv, &poll);
        assert_eq!((count_of(&p, 0), count_of(&p, 1)), (Some(0), Some(1)));
    }
}

#[test]
fn the_clock_of_a_refused_event_is_not_followed() {
    let (mut devs, conv) = room();
    let id = say(&mut devs, 0, &conv, "hello", None);
    let clock = |d: &Dev| d.app.group_hlc[&om_core::crypto::hex(&conv)];
    let before = clock(&devs[1]);
    // only the author may edit
    let wire = craft(
        &mut devs,
        3,
        &conv,
        3,
        (NOW + 60_000, 0),
        events::K_EDIT,
        V::M(vec![(0, target(&id)), (1, events::rich_text("mine now"))]),
    );
    for (_, r) in deliver(&mut devs, 3, &wire) {
        assert!(dropped(&r, "not_author"));
    }
    assert_eq!(clock(&devs[1]), before);
}

#[test]
fn registers_converge_under_reorder_and_repeat() {
    let (mut devs, conv) = room();
    let a = say(&mut devs, 0, &conv, "v0", None);
    let edit = |text: &str| V::M(vec![(0, target(&a)), (1, events::rich_text(text))]);
    // A's edits arrive newest first: the older one changes nothing
    let newer = craft(
        &mut devs,
        0,
        &conv,
        1,
        (NOW + 200, 0),
        events::K_EDIT,
        edit("v2"),
    );
    let older = craft(
        &mut devs,
        0,
        &conv,
        1,
        (NOW + 100, 0),
        events::K_EDIT,
        edit("v1"),
    );
    deliver(&mut devs, 0, &newer);
    deliver(&mut devs, 0, &older);
    assert_eq!(msgs(&devs[3], &conv)[0].text, "v2");
    // the same for a reaction: a late older add does not revive a later removal
    let off = craft(
        &mut devs,
        3,
        &conv,
        3,
        (NOW + 300, 0),
        events::K_REACTION,
        V::M(vec![
            (0, target(&a)),
            (1, V::T("👍".into())),
            (2, V::Bool(false)),
        ]),
    );
    let on = craft(
        &mut devs,
        3,
        &conv,
        3,
        (NOW + 250, 0),
        events::K_REACTION,
        V::M(vec![
            (0, target(&a)),
            (1, V::T("👍".into())),
            (2, V::Bool(true)),
        ]),
    );
    deliver(&mut devs, 3, &off);
    deliver(&mut devs, 3, &on);
    assert!(counts(&devs[0], &conv, &a).is_empty());
    // a repeated ciphertext is not applied twice (the fake decrypts it and Core is idempotent; real MLS refuses the replay)
    #[cfg(not(feature = "groups-openmls"))]
    {
        deliver(&mut devs, 3, &off);
        assert!(counts(&devs[0], &conv, &a).is_empty());
        assert_eq!(msgs(&devs[0], &conv).len(), 1);
    }
    #[cfg(feature = "groups-openmls")]
    for (_, r) in deliver(&mut devs, 3, &off) {
        assert!(r.is_err());
    }
    // a delete is final: a later edit does not bring the text back
    let del = craft(
        &mut devs,
        0,
        &conv,
        1,
        (NOW + 400, 0),
        events::K_DELETE,
        V::M(vec![(0, target(&a))]),
    );
    let late = craft(
        &mut devs,
        0,
        &conv,
        1,
        (NOW + 500, 0),
        events::K_EDIT,
        edit("back"),
    );
    deliver(&mut devs, 0, &del);
    deliver(&mut devs, 0, &late);
    assert!(msgs(&devs[2], &conv).is_empty());
    // ADR-0229 s5: a member shows at most 16 present reactions on one message, and our own client refuses a seventeenth
    let b = say(&mut devs, 0, &conv, "many", None);
    for n in 0..16u32 {
        react(&mut devs, 1, &conv, &b, &format!("k{n}"), true);
    }
    let d = &mut devs[1];
    assert!(
        d.app
            .group_do(
                ctx!(d),
                GroupIntent::SetReaction {
                    conversation_id: conv.clone(),
                    message_id: b.clone(),
                    key: "k16".into(),
                    present: true,
                },
            )
            .is_err(),
        "no seventeenth present reaction from our own client"
    );
    assert_eq!(counts(&devs[0], &conv, &b).len(), 16);
    // a peer that is not Core can still send more; every receiver holds at most 64 registers, shows the 16 newest present
    let c = say(&mut devs, 0, &conv, "flood", None);
    for n in 0..70u32 {
        let w = craft(
            &mut devs,
            1,
            &conv,
            2,
            (NOW + 1000 + u64::from(n), 0),
            events::K_REACTION,
            V::M(vec![
                (0, target(&c)),
                (1, V::T(format!("f{n}"))),
                (2, V::Bool(true)),
            ]),
        );
        deliver(&mut devs, 1, &w);
    }
    let shown = counts(&devs[0], &conv, &c);
    assert_eq!(shown.len(), 16);
    assert!(
        shown
            .iter()
            .all(|(k, ..)| { k[1..].parse::<u32>().is_ok_and(|n| n >= 54) })
    );
}

#[test]
fn a_removed_members_late_reaction_is_ignored() {
    let (mut devs, conv) = room();
    let a = say(&mut devs, 0, &conv, "hello", None);
    // C reacts, but the ciphertext is held back in the network
    let held = craft(
        &mut devs,
        3,
        &conv,
        3,
        (NOW + 10, 0),
        events::K_REACTION,
        V::M(vec![
            (0, target(&a)),
            (1, V::T("👍".into())),
            (2, V::Bool(true)),
        ]),
    );
    // A removes C and the Commit is accepted
    let d = &mut devs[0];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::Remove {
                conversation_id: conv.clone(),
                account: vec![3; 32],
            },
        )
        .unwrap();
    let ev = pump(&mut devs, 0, rep);
    let pid = ev
        .iter()
        .find_map(|(i, e)| match e {
            GroupEvent::CommitPrepared { intent_id } if *i == 0 => Some(intent_id.clone()),
            _ => None,
        })
        .unwrap();
    let d = &mut devs[0];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: pid.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: pid })
        .unwrap();
    pump(&mut devs, 0, rep);
    assert!(devs[3].app.groups.is_empty(), "C is out");
    // the late reaction reaches the members who remain: it is refused or dropped, never applied
    for (i, r) in deliver(&mut devs, 3, &held)
        .into_iter()
        .filter(|(i, _)| *i != 3)
    {
        let ignored = match &r {
            Err(_) => true,
            Ok(rep) => rep
                .events
                .iter()
                .all(|e| matches!(e, GroupEvent::Dropped(_))),
        };
        assert!(ignored, "device {i}: {r:?}");
    }
    for (i, d) in devs.iter().enumerate().take(3) {
        assert!(counts(d, &conv, &a).is_empty(), "device {i}");
    }
    // and C can no longer send anything into the Room
    let d = &mut devs[3];
    assert!(
        d.app
            .group_do(
                ctx!(d),
                GroupIntent::SetReaction {
                    conversation_id: conv.clone(),
                    message_id: a,
                    key: "👍".into(),
                    present: true,
                },
            )
            .is_err()
    );
}

#[test]
fn unknown_kinds_and_malformed_payloads_are_ignored_and_older_text_still_renders() {
    let (mut devs, conv) = room();
    let a = say(&mut devs, 0, &conv, "hello", None);
    // a kind this build does not carry (receipt.update, kind 5): dropped, nothing changes, nothing fails
    let receipt = craft(
        &mut devs,
        1,
        &conv,
        2,
        (NOW + 10, 0),
        events::K_RECEIPT,
        V::M(vec![(0, V::U(1)), (1, V::A(vec![target(&a)]))]),
    );
    for (i, r) in deliver(&mut devs, 1, &receipt) {
        assert!(dropped(&r, "unsupported_kind"), "device {i}: {r:?}");
    }
    // a kind this build has never heard of, bytes that are not an event, and a reply to itself
    let unknown = craft(&mut devs, 1, &conv, 2, (NOW + 11, 0), 99, V::M(vec![]));
    let junk = craft_plain(&mut devs, 1, &conv, &[0xa0]);
    let text = |reply: &[u8]| {
        V::M(vec![
            (0, events::rich_text("x")),
            (1, V::A(vec![])),
            (2, V::B(reply.to_vec())),
        ])
    };
    let selfie = craft(
        &mut devs,
        1,
        &conv,
        2,
        (NOW + 12, 0),
        events::K_CREATE,
        text(&[0xee; 16]),
    );
    for w in [&unknown, &junk, &selfie] {
        for (i, r) in deliver(&mut devs, 1, w) {
            assert!(
                r.as_ref()
                    .is_ok_and(|r| r.events.iter().all(|e| matches!(e, GroupEvent::Dropped(_)))),
                "device {i}: {r:?}"
            );
        }
    }
    // a conversation id that is not this Room's is refused
    let other_plain = events::Header {
        event_id: [0xdd; 16],
        conversation_id: [9; 32],
        author_account: [2; 32],
        author_device: devs[1].id().try_into().unwrap(),
        clock: events::Hlc {
            physical_ms: NOW + 14,
            logical: 0,
        },
        kind: events::K_CREATE,
        body: events::message_create_body("elsewhere"),
    }
    .encode();
    let wrong_room = craft_plain(&mut devs, 1, &conv, &other_plain);
    for (i, r) in deliver(&mut devs, 1, &wrong_room) {
        assert!(dropped(&r, "event_author_mismatch"), "device {i}: {r:?}");
    }
    // the older JSON text payload from a member still renders
    let json =
        br#"{"k":"text","id":"00112233445566778899aabbccddeeff","text":"from an older build"}"#;
    let old = craft_plain(&mut devs, 1, &conv, json);
    for (i, r) in deliver(&mut devs, 1, &old) {
        assert!(r.is_ok(), "device {i}: {r:?}");
    }
    let m = msgs(&devs[3], &conv);
    assert_eq!(m.last().unwrap().text, "from an older build");
    // an older-build message can be replied to, reacted to and edited by its author (a legacy message sorts before any edit)
    let old_id = m.last().unwrap().id.clone();
    let r = say(&mut devs, 3, &conv, "ok", Some(&old_id));
    react(&mut devs, 0, &conv, &old_id, "👍", true);
    assert_eq!(
        counts(&devs[3], &conv, &old_id),
        vec![("👍".into(), 1, false)]
    );
    assert!(
        msgs(&devs[2], &conv)
            .iter()
            .any(|x| x.id == r && x.reply_to.as_deref() == Some(old_id.as_str()))
    );
    // a JSON payload that is not a text message is still an error (unchanged behaviour)
    let bad = craft_plain(&mut devs, 1, &conv, b"{");
    assert!(deliver(&mut devs, 1, &bad).iter().all(|(_, r)| r.is_err()));
    // every event the Core wrote is valid W0 ConversationEvent bytes: it passed the registry check on the way out and in
    assert!(msgs(&devs[0], &conv).iter().all(|m| !m.id.is_empty()));
}

#[test]
fn a_room_rejects_inline_type_four_from_an_authenticated_sender() {
    use std::io::Read as _;
    let (mut devs, conv) = room();
    let mut corpus = String::new();
    flate2::read::GzDecoder::new(
        &include_bytes!("../../../verification/vectors/expressive-wire-vectors.json.gz")[..],
    )
    .read_to_string(&mut corpus)
    .unwrap();
    let json: serde_json::Value = serde_json::from_str(&corpus).unwrap();
    let row = json["vectors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == "ConversationEvent/create-inline-custom-emoji")
        .unwrap();
    let bytes = om_core::crypto::unhex(row["hex"].as_str().unwrap()).unwrap();
    let body = om_core::crypto::cbor::decode(&bytes)
        .unwrap()
        .get(11)
        .unwrap()
        .clone();
    let plain = events::Header {
        event_id: [0xee; 16],
        conversation_id: conv.as_slice().try_into().unwrap(),
        author_account: [2; 32],
        author_device: devs[1].id().try_into().unwrap(),
        clock: events::Hlc {
            physical_ms: NOW + 10,
            logical: 0,
        },
        kind: events::K_CREATE,
        body,
    }
    .encode_full(
        None,
        Some(V::A(vec![V::T(om_core::expressive::INLINE.into())])),
    );
    assert!(om_core::expressive::decode_event(&plain, true).is_ok());
    let wire = craft_plain(&mut devs, 1, &conv, &plain);
    for (index, result) in deliver(&mut devs, 1, &wire) {
        assert!(
            dropped(&result, "unsupported_event"),
            "device {index}: {result:?}"
        );
        assert!(msgs(&devs[index], &conv).is_empty());
    }
}

// ---- mentions in a Room (ADR-0199) ------------------------------------------------------------------------------------

fn mention_intent(conv: &[u8], text: &str, mentions: Vec<(usize, usize, &str)>) -> GroupIntent {
    GroupIntent::SendMentions {
        conversation_id: conv.to_vec(),
        text: text.to_string(),
        reply_to: None,
        mentions: mentions
            .into_iter()
            .map(
                |(start, end, account)| om_core::groups::flow::GroupMention {
                    start,
                    end,
                    account: account.to_string(),
                },
            )
            .collect(),
    }
}

#[test]
fn a_mention_in_a_room_reaches_every_member_and_only_members_can_be_named() {
    let (mut devs, conv) = room();
    // A speaks first so B can learn A's account the way a person would: from the Room.
    let first = say(&mut devs, 0, &conv, "hello", None);
    let a_account = msgs(&devs[1], &conv)
        .iter()
        .find(|m| m.id == first)
        .unwrap()
        .sender_account
        .clone();
    go(
        &mut devs,
        1,
        mention_intent(&conv, "hi @A there", vec![(3, 5, &a_account)]),
    );
    for d in &devs {
        let m = msgs(d, &conv);
        let last = m.last().unwrap();
        assert_eq!(last.text, "hi @A there");
        assert_eq!(last.mentions.len(), 1, "every device sees the mention");
        assert_eq!(last.mentions[0].account, a_account);
        assert_eq!((last.mentions[0].start, last.mentions[0].end), (3, 5));
    }
    let before = msgs(&devs[1], &conv).len();
    // someone who is not in the Room, a range outside the text, an overlap: nothing is sent
    let stranger = "cd".repeat(32);
    for bad in [
        mention_intent(&conv, "hi @A", vec![(3, 5, &stranger)]),
        mention_intent(&conv, "hi @A", vec![(3, 50, &a_account)]),
        mention_intent(&conv, "hi @A", vec![(3, 5, &a_account), (4, 5, &a_account)]),
    ] {
        let d = &mut devs[1];
        assert!(d.app.group_do(ctx!(d), bad).is_err());
    }
    assert_eq!(msgs(&devs[1], &conv).len(), before);
}

// ---- polls in a Room (ADR-0223) ---------------------------------------------------------------------------------------

use om_core::groups::flow::{GroupPollRec, PollVoteRec};

fn poll_intent(conv: &[u8], multiple: bool, visibility: u8) -> GroupIntent {
    GroupIntent::CreatePoll {
        conversation_id: conv.to_vec(),
        spec: events::PollSpec {
            question: "Where do we eat?".into(),
            options: vec![
                (0, "Pizza".into()),
                (1, "Noodles".into()),
                (2, "Tacos".into()),
            ],
            multiple,
            max_selections: None,
            visibility,
        },
    }
}

fn poll_of(d: &Dev, conv: &[u8], id: &str) -> om_core::groups::flow::GroupPollView {
    let all = match d
        .app
        .group_query_as(
            &d.account,
            GroupQuery::Messages {
                conversation_id: conv.to_vec(),
            },
        )
        .unwrap()
    {
        GroupView::Messages(m) => m,
        _ => unreachable!(),
    };
    all.iter()
        .find(|m| m.id == id)
        .and_then(|m| m.poll_view.clone())
        .expect("a poll")
}

fn vote(
    devs: &mut [Dev],
    i: usize,
    conv: &[u8],
    id: &str,
    selected: Vec<u8>,
) -> Result<(), GroupError> {
    let d = &mut devs[i];
    let rep = d.app.group_do(
        ctx!(d),
        GroupIntent::VotePoll {
            conversation_id: conv.to_vec(),
            poll_id: id.to_string(),
            selected,
        },
    )?;
    pump(devs, i, rep);
    Ok(())
}

fn count_of(p: &om_core::groups::flow::GroupPollView, option: u8) -> Option<u32> {
    p.options.iter().find(|o| o.0 == option).and_then(|o| o.2)
}

#[test]
fn a_poll_in_a_room_is_created_voted_changed_retracted_and_closed_on_every_device() {
    let (mut devs, conv) = room();
    go(&mut devs, 1, poll_intent(&conv, false, 1));
    let id = msgs(&devs[1], &conv).last().unwrap().id.clone();
    for d in &devs {
        let m = msgs(d, &conv);
        let last = m.last().unwrap();
        assert_eq!(last.text, "Where do we eat?");
        assert_eq!(poll_of(d, &conv, &id).options.len(), 3);
    }
    vote(&mut devs, 0, &conv, &id, vec![0]).unwrap();
    vote(&mut devs, 3, &conv, &id, vec![1]).unwrap();
    for d in &devs {
        let p = poll_of(d, &conv, &id);
        assert_eq!(
            (count_of(&p, 0), count_of(&p, 1), count_of(&p, 2), p.voters),
            (Some(1), Some(1), Some(0), Some(2))
        );
    }
    assert_eq!(poll_of(&devs[0], &conv, &id).mine, vec![0]);
    // change, then take back
    vote(&mut devs, 0, &conv, &id, vec![2]).unwrap();
    assert_eq!(count_of(&poll_of(&devs[3], &conv, &id), 2), Some(1));
    vote(&mut devs, 0, &conv, &id, vec![]).unwrap();
    assert_eq!(poll_of(&devs[3], &conv, &id).voters, Some(1));
    // a single poll takes one option, an unknown option is refused, and nothing was sent for them
    assert!(vote(&mut devs, 0, &conv, &id, vec![0, 1]).is_err());
    assert!(vote(&mut devs, 0, &conv, &id, vec![9]).is_err());
    // only the author (or a moderator) closes: a plain member is refused, the author closes for everyone
    let c = &mut devs[3];
    assert!(
        c.app
            .group_do(
                ctx!(c),
                GroupIntent::ClosePoll {
                    conversation_id: conv.clone(),
                    poll_id: id.clone()
                }
            )
            .is_err()
    );
    go(
        &mut devs,
        1,
        GroupIntent::ClosePoll {
            conversation_id: conv.clone(),
            poll_id: id.clone(),
        },
    );
    for d in &devs {
        assert!(poll_of(d, &conv, &id).closed);
    }
    assert!(
        vote(&mut devs, 0, &conv, &id, vec![0]).is_err(),
        "no vote after the close"
    );
}

#[test]
fn the_poll_cap_counts_polls_kept_open_not_closed_ones() {
    // ADR-0223 section 6: at most 64 polls per Room are kept open for tallying. A closed poll is history, not an open poll.
    let (mut devs, conv) = room();
    for _ in 0..64 {
        go(&mut devs, 1, poll_intent(&conv, false, 1));
        let id = msgs(&devs[1], &conv).last().unwrap().id.clone();
        go(
            &mut devs,
            1,
            GroupIntent::ClosePoll {
                conversation_id: conv.clone(),
                poll_id: id,
            },
        );
    }
    // 64 closed polls, none open: the 65th is created and reaches every device, and the closed tallies are all still there
    go(&mut devs, 1, poll_intent(&conv, false, 1));
    for d in &devs {
        let polls: Vec<_> = msgs(d, &conv)
            .into_iter()
            .filter(|m| m.poll_view.is_some())
            .collect();
        assert_eq!(polls.len(), 65);
        assert_eq!(
            polls
                .iter()
                .filter(|m| m.poll_view.as_ref().is_some_and(|p| p.closed))
                .count(),
            64
        );
    }
    // 64 open (63 more) is the bound; the next one is refused, here and by the receivers' reducer
    for _ in 0..63 {
        go(&mut devs, 1, poll_intent(&conv, false, 1));
    }
    let d = &mut devs[1];
    let refused = d.app.group_do(ctx!(d), poll_intent(&conv, false, 1));
    assert_eq!(refused.unwrap_err().0, "too_many_polls");
}

#[test]
fn the_tally_follows_order_not_arrival_and_the_visibility_rule_holds_counts_back() {
    let me = "aa".repeat(32);
    let members: std::collections::BTreeSet<String> =
        ["aa", "bb", "cc"].iter().map(|x| x.repeat(32)).collect();
    let vote = |a: &str, sel: Vec<u8>, ms: u64| PollVoteRec {
        account: a.repeat(32),
        selected: sel,
        epoch: 1,
        clock_ms: ms,
        clock_logical: 0,
    };
    let mut p = GroupPollRec {
        options: vec![(0, "x".into()), (1, "y".into())],
        multiple: false,
        max_selections: None,
        visibility: 3,
        closed: None,
        // bb's vote is ordered after the close (ms 200) though it may have arrived first; cc's is before it
        votes: vec![vote("bb", vec![1], 300), vote("cc", vec![0], 100)],
    };
    // after_close: no counts while open, and not for a person who has not voted
    let open = p.view(&me, false, &members);
    assert!(open.options.iter().all(|o| o.2.is_none()) && open.voters.is_none());
    p.closed = Some((1, 200, 0));
    let closed = p.view(&me, true, &members);
    assert_eq!(
        (count_of(&closed, 0), count_of(&closed, 1), closed.voters),
        (Some(1), Some(0), Some(1))
    );
    assert!(!closed.can_close, "a closed poll offers no close");
    // after_vote: counts only once this person has a vote on record
    p.closed = None;
    p.visibility = 2;
    assert!(
        p.view(&me, false, &members)
            .options
            .iter()
            .all(|o| o.2.is_none())
    );
    p.votes.push(vote("aa", vec![0], 50));
    assert_eq!(count_of(&p.view(&me, false, &members), 0), Some(2));
    // a member who left is not counted; an earlier close wins over a later one is covered by the register itself
    let left: std::collections::BTreeSet<String> =
        ["aa", "cc"].iter().map(|x| x.repeat(32)).collect();
    assert_eq!(p.view(&me, false, &left).voters, Some(2));
}

// ---- group calls in a Room (ADR-0293) ----------------------------------------------------------------------------

use om_core::calls::group_call::{KeyChange, RoomCalls};

/// Edit the roles in device `d`'s copy of the Room.
fn edit_roles(d: &mut Dev, conv: &[u8], edit: impl Fn(&mut Vec<String>)) {
    let mut g = d.app.group(conv).unwrap().unwrap();
    for r in &mut g.role_definitions {
        edit(&mut r.grants);
        r.grants.sort();
        r.grants.dedup();
    }
    d.app.groups.insert(
        om_core::crypto::hex(conv),
        om_core::groups::GroupRec::of(&g),
    );
}

/// The Room as one made before ADR-0382: no role names `room.start_call`.
fn from_before_calls(devs: &mut [Dev], conv: &[u8]) {
    for d in devs.iter_mut() {
        edit_roles(d, conv, |g| g.retain(|c| c != "room.start_call"));
    }
}

/// `pump`, except that a wire the receiver refuses is lost rather than a test failure: a message sent at an epoch the
/// receiver has not merged yet is refused `wrong_epoch`.
fn pump_lossy(devs: &mut [Dev], from: usize, rep: GroupReply) -> Vec<(usize, GroupEvent)> {
    refresh_heads(devs);
    let mut ev: Vec<(usize, GroupEvent)> = rep.events.into_iter().map(|e| (from, e)).collect();
    for o in rep.out {
        let Target::Device { device, .. } = &o.to else {
            continue;
        };
        let targets: Vec<usize> = (0..devs.len())
            .filter(|i| devs[*i].id() == *device)
            .collect();
        for i in targets {
            let sender = Sender::Device(devs[from].id());
            let d = &mut devs[i];
            match d.app.group_receive(ctx!(d), sender, (*o.wire).clone()) {
                Ok(r) => ev.extend(pump_lossy(devs, i, r)),
                Err(e) => ev.push((
                    i,
                    GroupEvent::Dropped(if e.0 == "wrong_epoch" {
                        "wrong_epoch"
                    } else {
                        "refused"
                    }),
                )),
            }
        }
    }
    ev
}

fn go_lossy(devs: &mut [Dev], i: usize, intent: GroupIntent) -> Vec<(usize, GroupEvent)> {
    let d = &mut devs[i];
    let rep = d.app.group_do(ctx!(d), intent).unwrap();
    pump_lossy(devs, i, rep)
}

fn call_room() -> (Vec<Dev>, Vec<u8>) {
    let (mut devs, conv) = room();
    for d in devs.iter_mut() {
        d.calls = Some(RoomCalls::default());
    }
    (devs, conv)
}

fn call_of(ev: &[(usize, GroupEvent)]) -> [u8; 16] {
    ev.iter()
        .find_map(|(_, e)| match e {
            GroupEvent::CallChanged { call_id, .. } => Some(call_id.as_slice().try_into().unwrap()),
            _ => None,
        })
        .expect("a call event")
}

/// The device's current send key and the receive keys it holds, by (sender, kid), after applying its key changes.
#[derive(Default)]
struct Keys {
    send: Option<(u64, [u8; 32])>,
    recv: std::collections::BTreeMap<(Vec<u8>, u64), [u8; 32]>,
    /// Opened direct-connection descriptions: (sender, kind, bytes).
    described: Vec<(Vec<u8>, u8, Vec<u8>)>,
    /// Accepted forwarding grants: (sender, own seat, capability, roster).
    granted: Vec<Granted>,
}

/// (sender, own seat, capability, roster as (seat, device, join number)).
type Granted = (Vec<u8>, u8, [u8; 32], Vec<(u8, [u8; 16], u8)>);

fn keys(devs: &mut [Dev], held: &mut [Keys]) {
    for (i, d) in devs.iter_mut().enumerate() {
        for k in d.calls.as_mut().unwrap().take_keys() {
            match k.change {
                KeyChange::Send { kid, base } => held[i].send = Some((kid, *base)),
                KeyChange::Receive { sender, kid, base } => {
                    held[i].recv.insert((sender.to_vec(), kid), *base);
                }
                KeyChange::Forget { sender } => {
                    held[i].recv.retain(|(s, _), _| s.as_slice() != sender)
                }
                KeyChange::Description {
                    sender,
                    kind,
                    description,
                } => held[i]
                    .described
                    .push((sender.to_vec(), kind, description.to_vec())),
                KeyChange::Forward {
                    sender,
                    capability,
                    index,
                    roster,
                    ..
                } => held[i]
                    .granted
                    .push((sender.to_vec(), index, *capability, roster)),
            }
        }
    }
}

fn opens(devs: &[Dev], held: &[Keys], j: usize, i: usize) -> bool {
    let Some((kid, key)) = held[i].send else {
        return false;
    };
    held[j].recv.get(&(devs[i].id(), kid)) == Some(&key)
}

#[test]
fn group_calls_are_off_by_default() {
    let (mut devs, conv) = room();
    let d = &mut devs[0];
    let e = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::JoinCall {
                conversation_id: conv.clone(),
                call_id: None,
                media_flags: None,
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "unsupported");
    // A device with calls on starts one; the others, with the switch off, drop its signals.
    devs[0].calls = Some(RoomCalls::default());
    let ev = go(
        &mut devs,
        0,
        GroupIntent::JoinCall {
            conversation_id: conv.clone(),
            call_id: None,
            media_flags: None,
        },
    );
    assert!(has(&ev, 1, &GroupEvent::Dropped("unsupported_event")));
    assert!(
        msgs(&devs[1], &conv).is_empty(),
        "a call signal is never a message"
    );
}

#[test]
fn room_members_who_join_open_each_others_keys_and_one_who_does_not_opens_none() {
    let (mut devs, conv) = call_room();
    let mut held: Vec<Keys> = (0..devs.len()).map(|_| Keys::default()).collect();
    let ev = go(
        &mut devs,
        0,
        GroupIntent::JoinCall {
            conversation_id: conv.clone(),
            call_id: None,
            media_flags: Some(3),
        },
    );
    let call = call_of(&ev);
    assert!(has(
        &ev,
        1,
        &GroupEvent::CallChanged {
            conversation_id: conv.clone(),
            call_id: call.to_vec()
        }
    ));
    for i in [1, 3] {
        go(
            &mut devs,
            i,
            GroupIntent::JoinCall {
                conversation_id: conv.clone(),
                call_id: Some(call),
                media_flags: None,
            },
        );
    }
    keys(&mut devs, &mut held);
    for (i, j) in [(0, 1), (0, 3), (1, 0), (1, 3), (3, 0), (3, 1)] {
        assert!(opens(&devs, &held, j, i), "{j} opens {i}");
    }
    for i in [0, 1, 3] {
        assert!(
            !opens(&devs, &held, 2, i),
            "B2 has not joined and opens nothing"
        );
    }
    assert!(held[2].recv.is_empty());
    let view = devs[0].calls.as_ref().unwrap().view(&conv);
    assert_eq!(view.len(), 1);
    assert!(view[0].joined);
    assert_eq!(view[0].others.len(), 2);
    // Who is in the call, for the call screen: each other device's account from this device's directory.
    let accounts = devs[0].app.group_call_accounts(&conv, &view[0].others);
    assert_eq!(accounts.len(), 2);
    assert!(accounts.iter().all(Option::is_some));
    assert!(devs[0].app.group_call_accounts(&conv, &[[0xee; 16]])[0].is_none());
    // The counters survive in the profile: a rejoin after a restart takes a higher join number.
    assert_eq!(devs[0].app.group_call_counters.len(), 1);
}

#[test]
fn a_direct_connection_offer_reaches_only_its_recipient_and_the_answer_comes_back() {
    let (mut devs, conv) = call_room();
    let mut held: Vec<Keys> = (0..devs.len()).map(|_| Keys::default()).collect();
    let ev = go(
        &mut devs,
        0,
        GroupIntent::JoinCall {
            conversation_id: conv.clone(),
            call_id: None,
            media_flags: None,
        },
    );
    let call = call_of(&ev);
    for i in [1, 3] {
        go(
            &mut devs,
            i,
            GroupIntent::JoinCall {
                conversation_id: conv.clone(),
                call_id: Some(call),
                media_flags: None,
            },
        );
    }
    keys(&mut devs, &mut held);
    // In each pair the lower DeviceID offers (ADR-0300 rule 3).
    let (lo, hi) = if devs[0].id() < devs[1].id() {
        (0, 1)
    } else {
        (1, 0)
    };
    let to: [u8; 16] = devs[hi].id().try_into().unwrap();
    let wrong = {
        let to_lo: [u8; 16] = devs[lo].id().try_into().unwrap();
        let d = &mut devs[hi];
        d.app
            .group_do(
                ctx!(d),
                GroupIntent::DescribeCall {
                    conversation_id: conv.clone(),
                    call_id: call,
                    to: to_lo,
                    kind: 1,
                    description: b"offer".to_vec(),
                },
            )
            .unwrap_err()
    };
    assert_eq!(wrong.0, "call_describe_refused");
    go(
        &mut devs,
        lo,
        GroupIntent::DescribeCall {
            conversation_id: conv.clone(),
            call_id: call,
            to,
            kind: 1,
            description: b"v=0 offer".to_vec(),
        },
    );
    keys(&mut devs, &mut held);
    assert_eq!(
        held[hi].described,
        vec![(devs[lo].id().to_vec(), 1, b"v=0 offer".to_vec())]
    );
    for other in [lo, 2, 3] {
        assert!(held[other].described.is_empty(), "{other} opens nothing");
    }
    let to_lo: [u8; 16] = devs[lo].id().try_into().unwrap();
    go(
        &mut devs,
        hi,
        GroupIntent::DescribeCall {
            conversation_id: conv.clone(),
            call_id: call,
            to: to_lo,
            kind: 2,
            description: b"v=0 answer".to_vec(),
        },
    );
    keys(&mut devs, &mut held);
    assert_eq!(
        held[lo].described,
        vec![(devs[hi].id().to_vec(), 2, b"v=0 answer".to_vec())]
    );
    assert!(
        msgs(&devs[3], &conv).is_empty(),
        "a call signal is never a message"
    );
}

#[test]
fn a_forwarding_grant_reaches_only_its_recipient() {
    let (mut devs, conv) = call_room();
    let mut held: Vec<Keys> = (0..devs.len()).map(|_| Keys::default()).collect();
    let ev = go(
        &mut devs,
        0,
        GroupIntent::JoinCall {
            conversation_id: conv.clone(),
            call_id: None,
            media_flags: None,
        },
    );
    let call = call_of(&ev);
    for i in [1, 3] {
        go(
            &mut devs,
            i,
            GroupIntent::JoinCall {
                conversation_id: conv.clone(),
                call_id: Some(call),
                media_flags: None,
            },
        );
    }
    keys(&mut devs, &mut held);
    let ids: Vec<[u8; 16]> = devs.iter().map(|d| d.id().try_into().unwrap()).collect();
    let id = |i: usize| ids[i];
    let roster = vec![(0, id(0), 1), (1, id(1), 1), (2, id(3), 1)];
    let intent = |to, index| GroupIntent::ForwardCall {
        conversation_id: conv.clone(),
        call_id: call,
        to,
        home: "https://home.example".into(),
        room_id: [4; 16],
        capability: zeroize::Zeroizing::new([6; 32]),
        index,
        roster: roster.clone(),
    };
    // A grant that gives device 1 device 3's seat is refused before it is sealed.
    let wrong = intent(id(1), 2);
    let d = &mut devs[0];
    assert_eq!(
        d.app.group_do(ctx!(d), wrong).unwrap_err().0,
        "call_forward_refused"
    );
    let ok = intent(id(1), 1);
    go(&mut devs, 0, ok);
    keys(&mut devs, &mut held);
    assert_eq!(
        held[1].granted,
        vec![(id(0).to_vec(), 1, [6; 32], roster.clone())]
    );
    for other in [0, 2, 3] {
        assert!(held[other].granted.is_empty(), "{other} opens nothing");
    }
    assert!(
        msgs(&devs[3], &conv).is_empty(),
        "a grant is never a message"
    );
}

/// Call review C-2 (ADR-0305 "Whose forwarder"): a device follows a forwarding grant only from its own account's
/// device or an accepted contact's; a host it has blocked is a stranger to it, and its grant is dropped unopened.
#[test]
fn a_forwarding_grant_from_a_host_who_is_not_a_contact_is_dropped() {
    let (mut devs, conv) = call_room();
    let mut held: Vec<Keys> = (0..devs.len()).map(|_| Keys::default()).collect();
    let ev = go(
        &mut devs,
        0,
        GroupIntent::JoinCall {
            conversation_id: conv.clone(),
            call_id: None,
            media_flags: None,
        },
    );
    let call = call_of(&ev);
    go(
        &mut devs,
        1,
        GroupIntent::JoinCall {
            conversation_id: conv.clone(),
            call_id: Some(call),
            media_flags: None,
        },
    );
    keys(&mut devs, &mut held);
    for r in devs[1].app.relationships.values_mut() {
        r.blocked = true;
    }
    let ids: Vec<[u8; 16]> = devs.iter().map(|d| d.id().try_into().unwrap()).collect();
    let ev = go(
        &mut devs,
        0,
        GroupIntent::ForwardCall {
            conversation_id: conv.clone(),
            call_id: call,
            to: ids[1],
            home: "https://home.example".into(),
            room_id: [4; 16],
            capability: zeroize::Zeroizing::new([6; 32]),
            index: 1,
            roster: vec![(0, ids[0], 1), (1, ids[1], 1)],
        },
    );
    keys(&mut devs, &mut held);
    assert!(
        held[1].granted.is_empty(),
        "a stranger's Home never learns this device's address"
    );
    assert!(
        ev.iter()
            .any(|(i, e)| *i == 1 && matches!(e, GroupEvent::Dropped("host_not_a_contact")))
    );
}

/// ADR-0305 "Whose forwarder" on the host's side: a host seats only its own devices and accepted contacts'. A grant
/// to a device whose account it has blocked, or a roster naming one, is refused before anything is sealed.
#[test]
fn a_host_never_seats_a_device_that_is_not_its_contact() {
    let (mut devs, conv) = call_room();
    let mut held: Vec<Keys> = (0..devs.len()).map(|_| Keys::default()).collect();
    let ev = go(
        &mut devs,
        0,
        GroupIntent::JoinCall {
            conversation_id: conv.clone(),
            call_id: None,
            media_flags: None,
        },
    );
    let call = call_of(&ev);
    for i in [1, 3] {
        go(
            &mut devs,
            i,
            GroupIntent::JoinCall {
                conversation_id: conv.clone(),
                call_id: Some(call),
                media_flags: None,
            },
        );
    }
    keys(&mut devs, &mut held);
    let ids: Vec<[u8; 16]> = devs.iter().map(|d| d.id().try_into().unwrap()).collect();
    // The host's call view names each participation and the starter, so it can build the roster.
    let d = &devs[0];
    let views = d.calls.as_ref().unwrap().view(&conv);
    let view = views.iter().find(|v| v.joined).expect("joined");
    assert_eq!(view.join, Some(1));
    assert_eq!(view.joins, vec![1; view.others.len()]);
    assert_eq!(view.starter, Some(ids[0]));
    // Device 3 (C) is in the Room through B; to the host it is a stranger unless it is an Active, unblocked contact.
    let blocked = devs[0].app.group_call_accounts(&conv, &[ids[3]])[0]
        .clone()
        .expect("device 3's account");
    for r in devs[0].app.relationships.values_mut() {
        if r.peer_account_id == blocked {
            r.blocked = true;
        }
    }
    let intent = |to, index, roster: Vec<(u8, [u8; 16], u8)>| GroupIntent::ForwardCall {
        conversation_id: conv.clone(),
        call_id: call,
        to,
        home: "https://home.example".into(),
        room_id: [4; 16],
        capability: zeroize::Zeroizing::new([6; 32]),
        index,
        roster,
    };
    let d = &mut devs[0];
    let to_stranger = intent(ids[3], 1, vec![(0, ids[0], 1), (1, ids[3], 1)]);
    assert_eq!(
        d.app.group_do(ctx!(d), to_stranger).unwrap_err().0,
        "recipient_not_a_contact"
    );
    let naming_stranger = intent(
        ids[1],
        1,
        vec![(0, ids[0], 1), (1, ids[1], 1), (2, ids[3], 1)],
    );
    assert_eq!(
        d.app.group_do(ctx!(d), naming_stranger).unwrap_err().0,
        "recipient_not_a_contact"
    );
    go(
        &mut devs,
        0,
        intent(ids[1], 1, vec![(0, ids[0], 1), (1, ids[1], 1)]),
    );
    keys(&mut devs, &mut held);
    assert_eq!(held[1].granted.len(), 1, "a contact is seated");
    assert!(held[3].granted.is_empty());
}

#[test]
fn a_leaver_gets_no_later_key_and_the_others_rekey() {
    let (mut devs, conv) = call_room();
    let mut held: Vec<Keys> = (0..devs.len()).map(|_| Keys::default()).collect();
    let ev = go(
        &mut devs,
        0,
        GroupIntent::JoinCall {
            conversation_id: conv.clone(),
            call_id: None,
            media_flags: None,
        },
    );
    let call = call_of(&ev);
    for i in [1, 3] {
        go(
            &mut devs,
            i,
            GroupIntent::JoinCall {
                conversation_id: conv.clone(),
                call_id: Some(call),
                media_flags: None,
            },
        );
    }
    keys(&mut devs, &mut held);
    let before = held[0].send;
    go(
        &mut devs,
        3,
        GroupIntent::LeaveCall {
            conversation_id: conv.clone(),
            call_id: call,
        },
    );
    held[3] = Keys::default();
    keys(&mut devs, &mut held);
    assert_ne!(held[0].send, before);
    assert!(opens(&devs, &held, 1, 0) && opens(&devs, &held, 0, 1));
    assert!(!opens(&devs, &held, 3, 0) && !opens(&devs, &held, 3, 1));
    assert!(
        !held[0].recv.keys().any(|(s, _)| *s == devs[3].id()),
        "C's keys are forgotten"
    );
}

#[test]
fn a_call_signal_for_an_unknown_call_that_is_not_a_join_is_dropped_and_signals_need_the_right_epoch()
 {
    let (mut devs, conv) = call_room();
    let ev = go(
        &mut devs,
        0,
        GroupIntent::JoinCall {
            conversation_id: conv.clone(),
            call_id: None,
            media_flags: None,
        },
    );
    let call = call_of(&ev);
    // A device that never saw the join (a fresh call table) gets the leave first.
    devs[1].calls = Some(RoomCalls::default());
    let ev = go(
        &mut devs,
        0,
        GroupIntent::LeaveCall {
            conversation_id: conv.clone(),
            call_id: call,
        },
    );
    assert!(has(&ev, 1, &GroupEvent::Dropped("unknown_call")));
    // Joining a call that this device does not know is refused.
    let d = &mut devs[1];
    let e = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::JoinCall {
                conversation_id: conv.clone(),
                call_id: Some([7; 16]),
                media_flags: None,
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "unknown_call");
}

#[test]
fn a_device_counts_in_one_call_of_a_room_however_many_it_starts() {
    let (mut devs, conv) = call_room();
    let join = |call_id| GroupIntent::JoinCall {
        conversation_id: conv.clone(),
        call_id,
        media_flags: None,
    };
    let ev = go(&mut devs, 0, join(None));
    let call = call_of(&ev);
    go(&mut devs, 1, join(Some(call)));
    go(&mut devs, 3, join(Some(call)));
    for _ in 0..80 {
        // an app that starts another call without a word about the last one
        devs[3].calls = Some(RoomCalls::default());
        go(&mut devs, 3, join(None));
    }
    let flood: [u8; 16] = devs[3].id().try_into().unwrap();
    for d in &devs[..3] {
        let views = d.calls.as_ref().unwrap().view(&conv);
        assert_eq!(views.len(), 2, "the running call and the newest one");
        assert_eq!(views[0].call_id, call);
        assert!(!views[0].others.contains(&flood));
        assert_eq!(views[1].others, vec![flood]);
    }
    // The app itself leaves its call when it joins another one of the Room.
    let ev = go(&mut devs, 1, join(None));
    let own = call_of(&ev);
    let views = devs[1].calls.as_ref().unwrap().view(&conv);
    let joined: Vec<_> = views.iter().filter(|v| v.joined).collect();
    assert_eq!((joined.len(), joined[0].call_id), (1, own));
    let first = &devs[0].calls.as_ref().unwrap().view(&conv)[0];
    assert_eq!((first.call_id, first.others.len()), (call, 0));
}

#[test]
fn removing_a_member_from_the_room_takes_it_out_of_the_call() {
    let (mut devs, conv) = call_room();
    let mut held: Vec<Keys> = (0..devs.len()).map(|_| Keys::default()).collect();
    let ev = go(
        &mut devs,
        0,
        GroupIntent::JoinCall {
            conversation_id: conv.clone(),
            call_id: None,
            media_flags: None,
        },
    );
    let call = call_of(&ev);
    for i in [1, 3] {
        go(
            &mut devs,
            i,
            GroupIntent::JoinCall {
                conversation_id: conv.clone(),
                call_id: Some(call),
                media_flags: None,
            },
        );
    }
    keys(&mut devs, &mut held);
    let before = held[1].send;
    let ev = go_lossy(
        &mut devs,
        0,
        GroupIntent::Remove {
            conversation_id: conv.clone(),
            account: vec![3; 32],
        },
    );
    // B1 and B2 merged the Commit and rekeyed before A, the committer, merged it: that rekey did not open for A.
    assert!(has(&ev, 0, &GroupEvent::Dropped("wrong_epoch")), "{ev:?}");
    let id = commit_id(&devs[0]);
    go_lossy(
        &mut devs,
        0,
        GroupIntent::CommitPublished {
            intent_id: id.clone(),
        },
    );
    // A merges and rekeys; its first key message at the new epoch makes B1 and B2 resend theirs.
    go_lossy(&mut devs, 0, GroupIntent::CommitAccepted { intent_id: id });
    for i in 0..3 {
        go_lossy(&mut devs, i, GroupIntent::CallTick);
    }
    held[3] = Keys::default();
    keys(&mut devs, &mut held);
    assert_ne!(held[1].send, before, "B1 moved to a new generation");
    assert!(opens(&devs, &held, 0, 1) && opens(&devs, &held, 1, 0));
    assert!(!held[0].recv.keys().any(|(s, _)| *s == devs[3].id()));
    assert!(
        !devs[0].calls.as_ref().unwrap().view(&conv)[0]
            .others
            .contains(&devs[3].id().try_into().unwrap())
    );
}

// ---- Room topics and moderator removal carried in the Room (ADR-0303 slice 1, ADR-0412) --------------------------

fn topics(d: &Dev, conv: &[u8]) -> Vec<GroupTopicView> {
    match d
        .app
        .group_query(GroupQuery::Topics {
            conversation_id: conv.to_vec(),
        })
        .unwrap()
    {
        GroupView::Topics(t) => t,
        _ => unreachable!(),
    }
}

fn topics_as(d: &Dev, conv: &[u8]) -> Vec<GroupTopicView> {
    match d
        .app
        .group_query_as(
            &d.account,
            GroupQuery::Topics {
                conversation_id: conv.to_vec(),
            },
        )
        .unwrap()
    {
        GroupView::Topics(t) => t,
        _ => unreachable!(),
    }
}

fn try_do(devs: &mut [Dev], i: usize, intent: GroupIntent) -> Result<(), GroupError> {
    let d = &mut devs[i];
    let rep = d.app.group_do(ctx!(d), intent)?;
    pump(devs, i, rep);
    Ok(())
}

#[test]
fn room_topics_travel_in_the_room_and_every_device_agrees() {
    let (mut devs, conv) = room();
    // only the creator holds room.create_topic: a plain member is refused before anything is sent
    assert!(
        try_do(
            &mut devs,
            3,
            GroupIntent::CreateTopic {
                conversation_id: conv.clone(),
                title: "Off topic".into(),
            }
        )
        .is_err()
    );
    let ev = go(
        &mut devs,
        0,
        GroupIntent::CreateTopic {
            conversation_id: conv.clone(),
            title: "Chapter 1".into(),
        },
    );
    for i in 1..devs.len() {
        assert!(has(
            &ev,
            i,
            &GroupEvent::TopicsChanged {
                conversation_id: conv.clone()
            }
        ));
    }
    let topic = topics(&devs[0], &conv)[0].id.clone();
    for d in &devs {
        let t = topics(d, &conv);
        assert_eq!(t.len(), 1);
        assert_eq!(
            (t[0].id.as_str(), t[0].title.as_str(), t[0].status),
            (topic.as_str(), "Chapter 1", 1)
        );
    }
    assert!(topics_as(&devs[0], &conv)[0].can_manage);
    assert!(!topics_as(&devs[3], &conv)[0].can_manage);

    // a member posts in the topic; every device places it there
    go(
        &mut devs,
        3,
        GroupIntent::SendInTopic {
            conversation_id: conv.clone(),
            topic_id: topic.clone(),
            text: "first thoughts".into(),
            reply_to: None,
            mentions: vec![],
        },
    );
    for d in &devs {
        let m = msgs(d, &conv);
        let last = m.last().unwrap();
        assert_eq!(
            (last.text.as_str(), last.topic.as_deref()),
            ("first thoughts", Some(topic.as_str()))
        );
    }

    // an unplaced message is moved in by its author, then out again by the creator (room.manage_topics)
    let plain = say(&mut devs, 1, &conv, "loose remark", None);
    go(
        &mut devs,
        1,
        GroupIntent::MoveToTopic {
            conversation_id: conv.clone(),
            message_id: plain.clone(),
            topic_id: Some(topic.clone()),
        },
    );
    for d in &devs {
        let m = msgs(d, &conv);
        assert_eq!(
            m.iter().find(|m| m.id == plain).unwrap().topic.as_deref(),
            Some(topic.as_str())
        );
    }
    // a member who neither wrote it nor manages topics may not move it
    assert!(
        try_do(
            &mut devs,
            3,
            GroupIntent::MoveToTopic {
                conversation_id: conv.clone(),
                message_id: plain.clone(),
                topic_id: None,
            }
        )
        .is_err()
    );
    go(
        &mut devs,
        0,
        GroupIntent::MoveToTopic {
            conversation_id: conv.clone(),
            message_id: plain.clone(),
            topic_id: None,
        },
    );
    for d in &devs {
        let m = msgs(d, &conv);
        assert_eq!(m.iter().find(|m| m.id == plain).unwrap().topic, None);
    }

    // rename and resolve; a member who did not create it may do neither
    assert!(
        try_do(
            &mut devs,
            3,
            GroupIntent::RenameTopic {
                conversation_id: conv.clone(),
                topic_id: topic.clone(),
                title: "Hijacked".into(),
            }
        )
        .is_err()
    );
    go(
        &mut devs,
        0,
        GroupIntent::RenameTopic {
            conversation_id: conv.clone(),
            topic_id: topic.clone(),
            title: "Chapters 1 and 2".into(),
        },
    );
    go(
        &mut devs,
        0,
        GroupIntent::SetTopicStatus {
            conversation_id: conv.clone(),
            topic_id: topic.clone(),
            status: 2,
        },
    );
    for d in &devs {
        let t = &topics(d, &conv)[0];
        assert_eq!((t.title.as_str(), t.status), ("Chapters 1 and 2", 2));
    }

    // the topic state is part of the saved account: it survives a save and reload
    let saved = serde_json::to_string(&devs[2].app).unwrap();
    let back: AppState = serde_json::from_str(&saved).unwrap();
    assert_eq!(back.group_topic_log, devs[2].app.group_topic_log);
}

#[test]
fn a_newcomer_is_told_the_topics_and_a_reply_stays_in_its_topic() {
    let (mut devs, conv, _) = adding_c_after(true, |devs, conv| {
        for title in ["Plans", "Old news"] {
            go(
                devs,
                0,
                GroupIntent::CreateTopic {
                    conversation_id: conv.to_vec(),
                    title: title.into(),
                },
            );
        }
        let second = topics(&devs[0], conv)[1].id.clone();
        go(
            devs,
            0,
            GroupIntent::SetTopicStatus {
                conversation_id: conv.to_vec(),
                topic_id: second,
                status: 2,
            },
        );
    });
    let told = |d: &Dev| {
        topics(d, &conv)
            .into_iter()
            .map(|t| (t.id, t.title, t.status))
            .collect::<Vec<_>>()
    };
    // C came in after both topics were made, and the others hold each once
    assert_eq!(told(&devs[3]).len(), 2);
    for d in &devs {
        assert_eq!(told(d), told(&devs[0]));
    }
    let topic = told(&devs[0])[0].0.clone();
    go(
        &mut devs,
        3,
        GroupIntent::SendInTopic {
            conversation_id: conv.clone(),
            topic_id: topic.clone(),
            text: "count me in".into(),
            reply_to: None,
            mentions: vec![],
        },
    );
    let asked = msgs(&devs[0], &conv).last().unwrap().id.clone();
    say(&mut devs, 1, &conv, "good", Some(&asked));
    for d in &devs {
        assert_eq!(
            msgs(d, &conv).last().unwrap().topic.as_deref(),
            Some(topic.as_str())
        );
    }
}

/// Every message placed in a topic took one of the group's 4096 topic records, so a busy group could soon change no topic.
#[test]
fn messages_in_a_topic_leave_room_for_changing_topics() {
    let (mut devs, conv) = room();
    for title in ["Plans", "Photos"] {
        go(
            &mut devs,
            0,
            GroupIntent::CreateTopic {
                conversation_id: conv.clone(),
                title: title.into(),
            },
        );
    }
    let ids: Vec<String> = topics(&devs[0], &conv).into_iter().map(|t| t.id).collect();
    for n in 0..3 {
        go(
            &mut devs,
            1,
            GroupIntent::SendInTopic {
                conversation_id: conv.clone(),
                topic_id: ids[0].clone(),
                text: format!("message {n}"),
                reply_to: None,
                mentions: vec![],
            },
        );
    }
    for d in &devs {
        assert_eq!(d.app.group_topic_log[&om_core::crypto::hex(&conv)].len(), 2);
    }
    // a message sent into a topic still moves: to another one by its author, then out by the creator
    let sent = msgs(&devs[1], &conv).last().unwrap().id.clone();
    for (who, to) in [(1, Some(ids[1].clone())), (0, None)] {
        go(
            &mut devs,
            who,
            GroupIntent::MoveToTopic {
                conversation_id: conv.clone(),
                message_id: sent.clone(),
                topic_id: to.clone(),
            },
        );
        for d in &devs {
            let m = msgs(d, &conv);
            assert_eq!(m.iter().find(|m| m.id == sent).unwrap().topic, to);
            assert_eq!(m[0].topic.as_ref(), Some(&ids[0]));
        }
    }
}

#[test]
fn someone_let_in_again_has_the_topics_as_they_are_now() {
    let (mut devs, conv) = room();
    let topic = |devs: &mut [Dev], title: &str| {
        go(
            devs,
            0,
            GroupIntent::CreateTopic {
                conversation_id: conv.clone(),
                title: title.into(),
            },
        );
        topics(&devs[0], &conv).last().unwrap().id.clone()
    };
    let status = |devs: &mut [Dev], topic_id: &str, status: u8| {
        go(
            devs,
            0,
            GroupIntent::SetTopicStatus {
                conversation_id: conv.clone(),
                topic_id: topic_id.into(),
                status,
            },
        );
    };
    let plans = topic(&mut devs, "Plans");
    let trips = topic(&mut devs, "Trips");
    status(&mut devs, &trips, 3);
    let out = GroupIntent::Remove {
        conversation_id: conv.clone(),
        account: vec![3; 32],
    };
    run(&mut devs, 0, out).unwrap();
    assert!(devs[3].app.groups.is_empty());
    // while C is out, one topic gets another name and the archived one is opened again
    go(
        &mut devs,
        0,
        GroupIntent::RenameTopic {
            conversation_id: conv.clone(),
            topic_id: plans.clone(),
            title: "Summer plans".into(),
        },
    );
    status(&mut devs, &trips, 1);
    let rc = with_rel(&mut devs[0], 3, RelState::Active);
    let_c_in(&mut devs, &conv, rc);
    let held = |d: &Dev| -> std::collections::BTreeMap<String, (String, u8)> {
        topics(d, &conv)
            .into_iter()
            .map(|t| (t.id, (t.title, t.status)))
            .collect()
    };
    assert_eq!(held(&devs[0]).len(), 2);
    assert_eq!(held(&devs[0])[&plans].0, "Summer plans");
    assert_eq!(held(&devs[3]), held(&devs[0]));
}

#[test]
fn admins_of_a_group_from_before_topics_can_make_them() {
    let (mut devs, conv) = room();
    // every device holds the group as it was before topics: no role names them
    for d in &mut devs {
        let mut g = d.app.group(&conv).unwrap().unwrap();
        for r in &mut g.role_definitions {
            r.grants
                .retain(|c| !c.ends_with("topic") && !c.ends_with("topics"));
        }
        d.app.groups.insert(
            om_core::crypto::hex(&conv),
            om_core::groups::GroupRec::of(&g),
        );
    }
    go(
        &mut devs,
        0,
        GroupIntent::CreateTopic {
            conversation_id: conv.clone(),
            title: "Later".into(),
        },
    );
    for d in &devs {
        assert_eq!(topics(d, &conv)[0].title, "Later");
    }
    assert!(
        try_do(
            &mut devs,
            3,
            GroupIntent::CreateTopic {
                conversation_id: conv.clone(),
                title: "Not an admin".into(),
            }
        )
        .is_err()
    );
}

#[test]
fn a_moderator_removes_another_members_message_for_everyone() {
    let (mut devs, conv) = room();
    let id = say(&mut devs, 3, &conv, "spam spam", None);
    // a plain member may not remove someone else's message
    assert!(
        try_do(
            &mut devs,
            1,
            GroupIntent::Redact {
                conversation_id: conv.clone(),
                message_id: id.clone(),
            }
        )
        .is_err()
    );
    // a moderator's own message is deleted, not removed
    let own = say(&mut devs, 0, &conv, "mine", None);
    assert!(
        try_do(
            &mut devs,
            0,
            GroupIntent::Redact {
                conversation_id: conv.clone(),
                message_id: own,
            }
        )
        .is_err()
    );
    go(
        &mut devs,
        0,
        GroupIntent::Redact {
            conversation_id: conv.clone(),
            message_id: id.clone(),
        },
    );
    for d in &devs {
        let m = msgs(d, &conv);
        let gone = m
            .iter()
            .find(|m| m.id == id)
            .expect("a removed message stays listed");
        assert!(gone.redacted && gone.deleted);
        assert!(gone.text.is_empty());
    }
    // and nothing more can be done to it
    assert!(
        try_do(
            &mut devs,
            3,
            GroupIntent::EditMessage {
                conversation_id: conv.clone(),
                message_id: id.clone(),
                text: "back".into(),
            }
        )
        .is_err()
    );
}

#[test]
fn a_forged_topic_or_removal_from_a_member_without_the_capability_is_dropped() {
    let (mut devs, conv) = room();
    let id = say(&mut devs, 1, &conv, "hello", None);
    // C grants itself both capabilities in its own copy of the Room only: everyone else still holds the real roles
    let c = &mut devs[3];
    let mut g = c.app.group(&conv).unwrap().unwrap();
    for r in &mut g.role_definitions {
        r.grants
            .extend(["room.create_topic".into(), "room.redact_others".into()]);
        r.grants.sort();
        r.grants.dedup();
    }
    c.app.groups.insert(
        om_core::crypto::hex(&conv),
        om_core::groups::GroupRec::of(&g),
    );
    let ev = go(
        &mut devs,
        3,
        GroupIntent::CreateTopic {
            conversation_id: conv.clone(),
            title: "Mine now".into(),
        },
    );
    let ev2 = go(
        &mut devs,
        3,
        GroupIntent::Redact {
            conversation_id: conv.clone(),
            message_id: id.clone(),
        },
    );
    for (i, d) in devs.iter().enumerate().take(3) {
        assert!(
            has(&ev, i, &GroupEvent::Dropped("sender_not_authorized")),
            "{ev:?}"
        );
        assert!(
            has(&ev2, i, &GroupEvent::Dropped("sender_not_authorized")),
            "{ev2:?}"
        );
        assert!(topics(d, &conv).is_empty());
        let m = msgs(d, &conv);
        let kept = m.iter().find(|m| m.id == id).unwrap();
        assert!(!kept.redacted && kept.text == "hello");
    }
}

// ---- ADR-0303 slice 3: service and bridge heads and records carried in the Room (kinds 19 and 20) ----

#[cfg(feature = "scope-engines")]
mod scope_fx {
    use super::*;
    use om_core::crypto::sig::{self, ROLE_CONTROLLER, ROLE_DEVICE};
    use om_core::crypto::{PROFILE_V1, cbor, hex};

    pub const CTL: [u8; 32] = [0x51; 32];
    pub const SVC_SIG: &str = "OM-SERVICE-CONTROL-SIG-v1";
    pub const SVC_HASH: &str = "OM-SERVICE-CONTROL-HASH-v1";
    pub const INS_SIG: &str = "OM-SERVICE-INSTALLATION-SIG-v1";
    pub const BRIDGE_SIG: &str = "OM-BRIDGE-CONTROL-SIG-v1";
    pub const BRIDGE_HASH: &str = "OM-BRIDGE-CONTROL-HASH-v1";
    pub const MAPPING_SIG: &str = "OM-BRIDGE-MAPPING-SIG-v1";

    /// A controller account that is a contact of every member but not in the Room, with one control device.
    pub struct Ctl {
        pub signer: DeviceSigner,
        pub device: [u8; 16],
        pub account: [u8; 32],
    }

    pub fn controller(tag: u8, account: [u8; 32]) -> Ctl {
        let mut rng = InsecureTestRng::from_label(&[b'c', tag]);
        Ctl {
            signer: DeviceSigner::generate(&mut rng),
            device: [tag; 16],
            account,
        }
    }

    /// Every device gets `c` as an active contact whose control head it holds.
    pub fn know(devs: &mut [Dev], c: &Ctl) {
        let head = group_heads::head_with(
            &c.account,
            &[(c.device.to_vec(), c.signer.public())],
            &[],
            &[],
            &[],
        );
        for d in devs.iter_mut() {
            let (_, mut r) = rel(c.account[0], RelState::Active);
            r.id = format!("ctl-{}", c.account[0]);
            r.peer_acs_body = hex(&head.acs.body());
            r.peer_credentials = head.creds.iter().map(|x| hex(&x.body())).collect();
            d.app.relationships.insert(r.id.clone(), r);
        }
    }

    fn vector(file: &str, id: &str) -> V {
        let doc: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(
                std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("../../verification/prototypes")
                    .join(file),
            )
            .unwrap(),
        )
        .unwrap();
        let v = doc["positive"]
            .as_array()
            .unwrap()
            .iter()
            .find(|v| v["id"] == id)
            .unwrap();
        let env = cbor::decode(&om_codec::cbor::unhex(v["wire_hex"].as_str().unwrap())).unwrap();
        cbor::decode(env.get(1).unwrap().b().unwrap()).unwrap()
    }

    pub fn set(m: &mut V, key: u64, val: Option<V>) {
        let V::M(fields) = m else { panic!("map") };
        fields.retain(|(k, _)| *k != key);
        if let Some(v) = val {
            fields.push((key, v));
        }
        fields.sort_by_key(|(k, _)| *k);
    }

    pub fn digest(h: [u8; 32]) -> V {
        V::M(vec![(0, V::U(1)), (1, V::B(h.to_vec()))])
    }

    fn acct(a: &[u8]) -> V {
        V::M(vec![(0, V::U(1)), (1, V::B(a.to_vec()))])
    }

    /// The frozen genesis body of a service (or a bridge, `bridge`) re-controlled by `controllers`, at `version`.
    pub fn head_body(
        bridge: bool,
        controllers: &[[u8; 32]],
        version: u64,
        prev: Option<[u8; 32]>,
    ) -> Vec<u8> {
        let mut v = if bridge {
            vector("bridges-wire/vectors.json", "ok-bridgecontrolstate")
        } else {
            vector("services-wire/vectors.json", "p02-service-control-genesis")
        };
        set(&mut v, 3, Some(V::U(version)));
        set(&mut v, 4, prev.map(digest));
        set(
            &mut v,
            5,
            Some(V::A(controllers.iter().map(|c| acct(c)).collect())),
        );
        set(&mut v, 6, Some(V::U(1)));
        cbor::encode(&v)
    }

    pub fn id_of(body: &[u8]) -> Vec<u8> {
        cbor::decode(body)
            .unwrap()
            .get(2)
            .unwrap()
            .b()
            .unwrap()
            .to_vec()
    }

    pub fn hash(label: &str, body: &[u8]) -> [u8; 32] {
        sig::ds_hash(label, body)
    }

    pub fn sign(
        label: &str,
        role: u64,
        signer: &DeviceSigner,
        device: &[u8],
        body: &[u8],
    ) -> Vec<u8> {
        let device: [u8; 16] = device.try_into().unwrap();
        let sg = signer.sign_with(
            &sig::ds_sig(label, PROFILE_V1, role, &device, body),
            [5; 32],
        );
        sig::envelope(
            body.to_vec(),
            vec![sig::signature_entry(&device, PROFILE_V1, role, sg)],
        )
    }

    pub fn ctl_sign(c: &Ctl, label: &str, body: &[u8]) -> Vec<u8> {
        sign(label, ROLE_CONTROLLER, &c.signer, &c.device, body)
    }

    pub fn dev_sign(d: &Dev, body: &[u8]) -> Vec<u8> {
        sign(INS_SIG, ROLE_DEVICE, &d.signer, &d.id(), body)
    }

    /// A Room installation of `service` with `mode` (1 selected context, 3 full member), created and approved by
    /// `creator`, citing `head` (version, hash).
    pub fn install_body(
        conv: &[u8],
        incarnation: u8,
        service: &[u8],
        mode: u64,
        creator: &[u8],
        head: (u64, [u8; 32]),
    ) -> Vec<u8> {
        let mut v = vector("services-wire/vectors.json", "p07-install-selected");
        set(&mut v, 2, Some(V::B(vec![incarnation; 16])));
        set(&mut v, 3, Some(V::B(service.to_vec())));
        set(
            &mut v,
            4,
            Some(V::M(vec![(0, V::U(2)), (1, V::B(conv.to_vec()))])),
        );
        set(&mut v, 6, Some(V::U(mode)));
        set(
            &mut v,
            9,
            Some(V::M(vec![(0, acct(creator)), (1, digest([4; 32]))])),
        );
        set(&mut v, 10, Some(acct(creator)));
        set(&mut v, 11, Some(V::U(1)));
        set(
            &mut v,
            13,
            Some(V::M(vec![(0, V::U(head.0)), (1, digest(head.1))])),
        );
        set(&mut v, 14, Some(V::U(1)));
        set(&mut v, 15, None);
        cbor::encode(&v)
    }

    /// A Room mapping of `bridge`, citing its head (version, hash).
    pub fn mapping_body(conv: &[u8], bridge: &[u8], head: (u64, [u8; 32])) -> Vec<u8> {
        let mut v = vector("bridges-wire/vectors.json", "ok-bridgemapping");
        set(&mut v, 3, Some(V::B(bridge.to_vec())));
        set(
            &mut v,
            4,
            Some(V::M(vec![(0, V::U(2)), (1, V::B(conv.to_vec()))])),
        );
        set(&mut v, 10, Some(V::U(1)));
        set(&mut v, 11, None);
        set(&mut v, 13, Some(V::U(1)));
        set(
            &mut v,
            14,
            Some(V::M(vec![(0, V::U(head.0)), (1, digest(head.1))])),
        );
        cbor::encode(&v)
    }

    pub fn head_event(object: u64, signed: &[u8]) -> V {
        V::M(vec![(0, V::U(object)), (1, V::B(signed.to_vec()))])
    }

    pub fn record_event(object: u64, record: &[u8]) -> V {
        V::M(vec![(0, V::U(object)), (1, V::B(record.to_vec()))])
    }

    /// A kind 19 or 20 event as member `from` would send it, with the scope capability.
    pub fn carriage(
        devs: &mut [Dev],
        from: usize,
        conv: &[u8],
        n: u8,
        kind: u64,
        body: V,
    ) -> GroupWire {
        let plain = events::Header {
            event_id: [n; 16],
            conversation_id: conv.try_into().unwrap(),
            author_account: devs[from].account.as_slice().try_into().unwrap(),
            author_device: devs[from].id().try_into().unwrap(),
            clock: events::Hlc {
                physical_ms: NOW,
                logical: u32::from(n),
            },
            kind,
            body,
        }
        .encode_full(None, Some(V::A(vec![V::T("om.room.scope.v1".into())])));
        craft_plain(devs, from, conv, &plain)
    }

    pub fn scope_of(app: &AppState, conv: &[u8]) -> Vec<GroupScopeView> {
        match app
            .group_query(GroupQuery::Scope {
                conversation_id: conv.to_vec(),
            })
            .unwrap()
        {
            GroupView::Scope(s) => s,
            _ => unreachable!(),
        }
    }

    pub fn publish(
        devs: &mut [Dev],
        i: usize,
        conv: &[u8],
        object: u8,
        signed: &[u8],
    ) -> Result<(), GroupError> {
        try_do(
            devs,
            i,
            GroupIntent::PublishScopeHead {
                conversation_id: conv.to_vec(),
                object,
                signed: signed.to_vec(),
            },
        )
    }

    pub fn announce(
        devs: &mut [Dev],
        i: usize,
        conv: &[u8],
        object: u8,
        record: &[u8],
        head: Option<&[u8]>,
    ) -> Result<(), GroupError> {
        try_do(
            devs,
            i,
            GroupIntent::AnnounceScopeRecord {
                conversation_id: conv.to_vec(),
                object,
                record: record.to_vec(),
                head: head.map(<[u8]>::to_vec),
            },
        )
    }

    /// Every other member drops `wire` from `from` with `why`.
    pub fn all_drop(devs: &mut [Dev], from: usize, wire: &GroupWire, why: &str) {
        for (i, r) in deliver(devs, from, wire) {
            assert!(dropped(&r, why), "device {i} expected {why}: {r:?}");
        }
    }
}

#[cfg(feature = "scope-engines")]
#[test]
fn a_service_head_travels_in_the_room_and_rollback_forks_and_strangers_are_refused() {
    use scope_fx::*;
    let (mut devs, conv) = room();
    let ctl = controller(0x52, CTL);
    know(&mut devs, &ctl);
    let v1 = head_body(false, &[CTL], 1, None);
    let s1 = ctl_sign(&ctl, SVC_SIG, &v1);
    // any member may relay a head: the controller's signatures carry the trust, not the relaying member
    publish(&mut devs, 1, &conv, 1, &s1).unwrap();
    for d in &devs {
        let s = scope_of(&d.app, &conv);
        assert_eq!(s.len(), 1);
        assert_eq!(
            (s[0].object, s[0].head_version, s[0].frozen),
            ("service", Some(1), false)
        );
        assert_eq!(s[0].usable_endpoints, 1);
    }
    let v2 = head_body(false, &[CTL], 2, Some(hash(SVC_HASH, &v1)));
    publish(&mut devs, 0, &conv, 1, &ctl_sign(&ctl, SVC_SIG, &v2)).unwrap();
    assert!(
        devs.iter()
            .all(|d| scope_of(&d.app, &conv)[0].head_version == Some(2))
    );

    // a rolled-back head: refused before sending, and by every member when someone sends it anyway
    assert_eq!(
        publish(&mut devs, 3, &conv, 1, &s1),
        Err(GroupError("head_rolled_back"))
    );
    let w = carriage(&mut devs, 3, &conv, 1, 19, head_event(1, &s1));
    all_drop(&mut devs, 3, &w, "head_rolled_back");

    // a head signed by an account nobody here holds
    let stranger = controller(0x62, [0x61; 32]);
    let sx = ctl_sign(
        &stranger,
        SVC_SIG,
        &head_body(false, &[[0x61; 32]], 1, None),
    );
    assert_eq!(
        publish(&mut devs, 0, &conv, 1, &sx),
        Err(GroupError("head_unknown_controller"))
    );
    let w = carriage(&mut devs, 3, &conv, 2, 19, head_event(1, &sx));
    all_drop(&mut devs, 3, &w, "head_unknown_controller");

    // a competing authority change off version 1 forks the service: kept as evidence, no head trusted any more
    let v2b = head_body(false, &[CTL, [0x53; 32]], 2, Some(hash(SVC_HASH, &v1)));
    let w = carriage(
        &mut devs,
        3,
        &conv,
        3,
        19,
        head_event(1, &ctl_sign(&ctl, SVC_SIG, &v2b)),
    );
    all_drop(&mut devs, 3, &w, "head_forked");
    for d in &devs[..3] {
        let s = scope_of(&d.app, &conv);
        assert_eq!(
            (s[0].head_version, s[0].frozen, s[0].usable_endpoints),
            (None, true, 0)
        );
    }
    // and a further authority change is refused while frozen
    let v3 = head_body(false, &[CTL, [0x54; 32]], 3, Some(hash(SVC_HASH, &v2)));
    let w = carriage(
        &mut devs,
        3,
        &conv,
        4,
        19,
        head_event(1, &ctl_sign(&ctl, SVC_SIG, &v3)),
    );
    all_drop(&mut devs, 3, &w, "head_forked_frozen");

    // what was learned survives a save and reload
    let back: AppState =
        serde_json::from_str(&serde_json::to_string(&devs[2].app).unwrap()).unwrap();
    assert_eq!(scope_of(&back, &conv), scope_of(&devs[2].app, &conv));
}

#[cfg(feature = "scope-engines")]
#[test]
fn a_squatted_first_state_does_not_block_the_real_service_and_an_admins_head_binds_its_chain() {
    use scope_fx::*;
    let (mut devs, conv) = room();
    let ctl = controller(0x52, CTL);
    let squat = controller(0x53, [0x61; 32]);
    know(&mut devs, &ctl);
    know(&mut devs, &squat);
    let real = head_body(false, &[CTL], 1, None);
    let fake = head_body(false, &[[0x61; 32]], 1, None);
    let svc = id_of(&real);
    assert_eq!(
        svc,
        id_of(&fake),
        "ServiceIDs are random, so a first state can claim any of them"
    );
    let at_real = (1, hash(SVC_HASH, &real));
    let at_fake = (1, hash(SVC_HASH, &fake));
    let a = devs[0].account.clone();

    // B, who does not hold room.install_service, carries a first state for the id under a controller it chose
    publish(&mut devs, 1, &conv, 1, &ctl_sign(&squat, SVC_SIG, &fake)).unwrap();
    // another member without the capability cannot add a competing first state beside it
    let other = head_body(false, &[CTL, [0x61; 32]], 1, None);
    assert_eq!(
        publish(&mut devs, 2, &conv, 1, &ctl_sign(&squat, SVC_SIG, &other)),
        Err(GroupError("head_other_origin"))
    );
    // A, who holds it, publishes the real first state, as the admitter does before an admit: it is taken beside the
    // squat and binds the id to the real chain on every device
    publish(&mut devs, 0, &conv, 1, &ctl_sign(&ctl, SVC_SIG, &real)).unwrap();
    for d in &devs {
        let s = scope_of(&d.app, &conv);
        assert_eq!(s.len(), 1, "{s:?}");
        assert_eq!((s[0].head_version, s[0].frozen), (Some(1), false), "{s:?}");
    }

    // after binding, the squatter's chain takes no more heads and no records, and no new first state is taken
    let fake2 = head_body(false, &[[0x61; 32]], 2, Some(at_fake.1));
    let fake2 = ctl_sign(&squat, SVC_SIG, &fake2);
    assert_eq!(
        publish(&mut devs, 1, &conv, 1, &fake2),
        Err(GroupError("head_other_origin"))
    );
    let w = carriage(&mut devs, 1, &conv, 7, 19, head_event(1, &fake2));
    all_drop(&mut devs, 1, &w, "head_other_origin");
    assert_eq!(
        publish(&mut devs, 0, &conv, 1, &ctl_sign(&squat, SVC_SIG, &other)),
        Err(GroupError("head_other_origin"))
    );
    let on_fake = dev_sign(&devs[0], &install_body(&conv, 3, &svc, 1, &a, at_fake));
    assert_eq!(
        announce(&mut devs, 0, &conv, 1, &on_fake, None),
        Err(GroupError("installation_stale_head"))
    );

    // the real service installs and moves on as usual
    let ins = dev_sign(&devs[0], &install_body(&conv, 2, &svc, 1, &a, at_real));
    announce(&mut devs, 0, &conv, 1, &ins, None).unwrap();
    let real2 = head_body(false, &[CTL], 2, Some(at_real.1));
    publish(&mut devs, 0, &conv, 1, &ctl_sign(&ctl, SVC_SIG, &real2)).unwrap();
    for d in &devs {
        let s = scope_of(&d.app, &conv);
        assert_eq!(
            (s[0].head_version, s[0].records.len()),
            (Some(2), 1),
            "{s:?}"
        );
    }
}

#[cfg(feature = "scope-engines")]
#[test]
fn an_admin_carrying_a_head_a_member_already_carried_still_binds_it() {
    use scope_fx::*;
    let (mut devs, conv) = room();
    const BCTL: [u8; 32] = [0x71; 32];
    let ctl = controller(0x72, BCTL);
    let squat = controller(0x73, [0x62; 32]);
    know(&mut devs, &ctl);
    know(&mut devs, &squat);
    let b1 = ctl_sign(&ctl, BRIDGE_SIG, &head_body(true, &[BCTL], 1, None));
    // B carries the real bridge head first; A, holding room.add_bridge, carrying it again is not a no-op: it binds
    publish(&mut devs, 1, &conv, 2, &b1).unwrap();
    publish(&mut devs, 0, &conv, 2, &b1).unwrap();
    assert_eq!(
        publish(&mut devs, 0, &conv, 2, &b1),
        Err(GroupError("already_known"))
    );
    // so even an admin cannot later start a competing chain for the id
    let fake = ctl_sign(&squat, BRIDGE_SIG, &head_body(true, &[[0x62; 32]], 1, None));
    for i in [0, 1] {
        assert_eq!(
            publish(&mut devs, i, &conv, 2, &fake),
            Err(GroupError("head_other_origin"))
        );
    }
    assert!(devs.iter().all(|d| {
        let s = scope_of(&d.app, &conv);
        s.len() == 1 && s[0].head_version == Some(1) && !s[0].frozen
    }));
}

#[cfg(feature = "scope-engines")]
#[test]
fn a_room_installation_needs_its_head_its_creators_device_the_capability_and_a_member_admit() {
    use scope_fx::*;
    let (mut devs, conv) = room();
    let ctl = controller(0x52, CTL);
    know(&mut devs, &ctl);
    let v1 = head_body(false, &[CTL], 1, None);
    let s1 = ctl_sign(&ctl, SVC_SIG, &v1);
    let svc = id_of(&v1);
    let at_v1 = (1, hash(SVC_HASH, &v1));
    let a = devs[0].account.clone();

    // A (the creator, who holds room.install_service) installs a selected-context service, the head travelling along
    let ins = install_body(&conv, 1, &svc, 1, &a, at_v1);
    let signed = dev_sign(&devs[0], &ins);
    announce(&mut devs, 0, &conv, 1, &signed, Some(&s1)).unwrap();
    for d in &devs {
        let s = scope_of(&d.app, &conv);
        assert_eq!(
            (s[0].head_version, s[0].records.len()),
            (Some(1), 1),
            "{s:?}"
        );
    }

    // a full-member service needs its member admit in the Room's control state first
    let full = dev_sign(&devs[0], &install_body(&conv, 2, &svc, 3, &a, at_v1));
    assert_eq!(
        announce(&mut devs, 0, &conv, 1, &full, None),
        Err(GroupError("installation_without_member_admit"))
    );
    let w = carriage(&mut devs, 0, &conv, 1, 20, record_event(1, &full));
    all_drop(&mut devs, 0, &w, "installation_without_member_admit");

    // B does not hold room.install_service
    let b = devs[1].account.clone();
    let by_b = dev_sign(&devs[1], &install_body(&conv, 3, &svc, 1, &b, at_v1));
    let w = carriage(&mut devs, 1, &conv, 2, 20, record_event(1, &by_b));
    all_drop(&mut devs, 1, &w, "installation_not_authorized");

    // naming A as creator does not help B: the creator's own Room device must sign
    let as_a = dev_sign(&devs[1], &install_body(&conv, 4, &svc, 1, &a, at_v1));
    let w = carriage(&mut devs, 1, &conv, 3, 20, record_event(1, &as_a));
    all_drop(&mut devs, 1, &w, "installation_not_signed_by_creator");

    // another Room's installation, and one citing a head that has moved on
    let elsewhere = dev_sign(&devs[0], &install_body(&[9; 32], 5, &svc, 1, &a, at_v1));
    let w = carriage(&mut devs, 0, &conv, 4, 20, record_event(1, &elsewhere));
    all_drop(&mut devs, 0, &w, "installation_wrong_room");
    let v2 = head_body(false, &[CTL], 2, Some(at_v1.1));
    publish(&mut devs, 0, &conv, 1, &ctl_sign(&ctl, SVC_SIG, &v2)).unwrap();
    let stale = dev_sign(&devs[0], &install_body(&conv, 6, &svc, 1, &a, at_v1));
    let w = carriage(&mut devs, 0, &conv, 5, 20, record_event(1, &stale));
    all_drop(&mut devs, 0, &w, "installation_stale_head");
    assert!(
        devs.iter()
            .all(|d| scope_of(&d.app, &conv)[0].records.len() == 1)
    );
}

#[cfg(feature = "scope-engines")]
#[test]
fn a_bridge_mapping_is_refused_without_its_gateways_member_admit_and_floods_are_cut() {
    use scope_fx::*;
    let (mut devs, conv) = room();
    // the bridge vector already uses 0x51 bytes for an endpoint, so its controller is another account
    const BCTL: [u8; 32] = [0x71; 32];
    let ctl = controller(0x72, BCTL);
    know(&mut devs, &ctl);
    let b1 = head_body(true, &[BCTL], 1, None);
    let sb1 = ctl_sign(&ctl, BRIDGE_SIG, &b1);
    publish(&mut devs, 0, &conv, 2, &sb1).unwrap();
    assert_eq!(scope_of(&devs[3].app, &conv)[0].object, "bridge");
    let mapping = mapping_body(&conv, &id_of(&b1), (1, hash(BRIDGE_HASH, &b1)));
    let signed = ctl_sign(&ctl, MAPPING_SIG, &mapping);
    assert_eq!(
        announce(&mut devs, 0, &conv, 2, &signed, None),
        Err(GroupError("mapping_without_member_admit"))
    );

    // more than 8 scope events a second from one device: the rest are cut, with a notice
    let mut last = vec![];
    for n in 0..9 {
        let w = carriage(&mut devs, 3, &conv, 10 + n, 19, head_event(2, &sb1));
        last = deliver(&mut devs, 3, &w);
    }
    for (i, r) in &last {
        assert!(dropped(r, "scope_rate_limited"), "device {i}: {r:?}");
    }
}

// ---- ADR-0309 slice 1: a service or bridge as a Room member ----

#[cfg(feature = "scope-engines")]
mod member_fx {
    use super::scope_fx::*;
    use super::*;
    use om_core::crypto::cbor;

    pub const EP: [u8; 24] = [0x5e; 24];

    /// A service head (v`version`) listing one endpoint `EP` with key `key`, in `state` (1 active, 3 revoked).
    pub fn service_head(key: &[u8], version: u64, prev: Option<[u8; 32]>, state: u64) -> Vec<u8> {
        let mut v = cbor::decode(&head_body(false, &[CTL], version, prev)).unwrap();
        set(
            &mut v,
            7,
            Some(V::A(vec![V::M(vec![
                (0, V::B(EP.to_vec())),
                (1, V::U(state)),
                (2, V::U(1)),
                (3, V::B(key.to_vec())),
                (4, V::U(2)),
            ])])),
        );
        cbor::encode(&v)
    }

    /// The endpoint's own MLS client: its leaf key attested by `by` (the endpoint key, or an impostor's).
    pub fn endpoint_engine(by: &DeviceSigner) -> engine::Eng {
        let mut e = engine::new(&EP);
        let att =
            om_core::groups::endpoint::attest_endpoint_leaf(by, &EP, &e.signature_key(), [3; 32]);
        e.set_attestation(att).unwrap();
        e
    }

    pub fn key_package(e: &mut engine::Eng, rng: &mut InsecureTestRng) -> Vec<u8> {
        e.key_package_for(
            &mut CryptoEnv { rng, now_ms: NOW },
            om_core::groups::migration::NEW_GROUP_PROFILE,
        )
        .unwrap()
        .bytes
    }

    pub fn admit(conv: &[u8], svc: &[u8], kp: Vec<u8>) -> GroupIntent {
        GroupIntent::AdmitScopeMember {
            conversation_id: conv.to_vec(),
            object: 1,
            id: svc.to_vec(),
            key_packages: vec![kp],
            routes: vec![],
        }
    }

    /// Publish and accept device `i`'s prepared Commit `intent_id`; the accepted events.
    pub fn accept(devs: &mut [Dev], i: usize, intent_id: &str) -> Vec<(usize, GroupEvent)> {
        let d = &mut devs[i];
        d.app
            .group_do(
                ctx!(d),
                GroupIntent::CommitPublished {
                    intent_id: intent_id.to_string(),
                },
            )
            .unwrap();
        let rep = d
            .app
            .group_do(
                ctx!(d),
                GroupIntent::CommitAccepted {
                    intent_id: intent_id.to_string(),
                },
            )
            .unwrap();
        pump(devs, i, rep)
    }

    pub fn prepared(ev: &[(usize, GroupEvent)]) -> String {
        ev.iter()
            .find_map(|(_, e)| match e {
                GroupEvent::CommitPrepared { intent_id } => Some(intent_id.clone()),
                _ => None,
            })
            .unwrap()
    }

    /// The App ciphertext member `i` sends for `text` (every recipient gets the same MLS message).
    pub fn sent_ciphertext(devs: &mut [Dev], i: usize, conv: &[u8], text: &str) -> Vec<u8> {
        let d = &mut devs[i];
        let rep = d
            .app
            .group_do(
                ctx!(d),
                GroupIntent::SendText {
                    conversation_id: conv.to_vec(),
                    text: text.into(),
                },
            )
            .unwrap();
        let ct = rep
            .out
            .iter()
            .find_map(|o| match &*o.wire {
                GroupWire::App { ciphertext, .. } => {
                    Some(om_core::crypto::unhex(ciphertext).unwrap())
                }
                _ => None,
            })
            .unwrap();
        pump(devs, i, rep);
        ct
    }
}

#[cfg(feature = "scope-engines")]
#[test]
fn a_service_joins_through_its_rooms_head_reads_the_room_pauses_sends_when_revoked_and_is_removed()
{
    use member_fx::*;
    use scope_fx::*;
    let (mut devs, conv) = room();
    let ctl = controller(0x52, CTL);
    know(&mut devs, &ctl);
    let mut rng = InsecureTestRng::from_label(b"service-endpoint");
    let ep = DeviceSigner::generate(&mut rng);
    let v1 = service_head(&ep.public(), 1, None, 1);
    let svc = id_of(&v1);
    let people = detail(&devs[1], &conv).people.len();

    // no head in the Room yet: nothing binds
    let mut e = endpoint_engine(&ep);
    let kp = key_package(&mut e, &mut rng);
    assert_eq!(
        try_do(&mut devs, 0, admit(&conv, &svc, kp.clone())),
        Err(GroupError("scope_head_missing"))
    );
    publish(&mut devs, 0, &conv, 1, &ctl_sign(&ctl, SVC_SIG, &v1)).unwrap();

    // a leaf the endpoint key did not attest, and a member without the capability, are refused
    let impostor = DeviceSigner::generate(&mut rng);
    let mut fake = endpoint_engine(&impostor);
    let fake_kp = key_package(&mut fake, &mut rng);
    assert_eq!(
        try_do(&mut devs, 0, admit(&conv, &svc, fake_kp)),
        Err(GroupError("endpoint_unbound"))
    );
    assert!(try_do(&mut devs, 1, admit(&conv, &svc, kp.clone())).is_err());
    assert!(devs[0].app.group_scope_pending.is_empty());

    // A admits it; every member applies the Commit and lists it apart from the people
    let ev = go(&mut devs, 0, admit(&conv, &svc, kp));
    let ev = accept(&mut devs, 0, &prepared(&ev));
    let (welcome, state) = ev
        .iter()
        .find_map(|(i, e)| match e {
            GroupEvent::ScopeMemberWelcome {
                welcome,
                state,
                id,
                object: 1,
                ..
            } if *i == 0 && *id == svc => Some((welcome.clone(), state.clone())),
            _ => None,
        })
        .expect("the Welcome is handed out");
    assert!(!state.is_empty());
    for d in &devs {
        let g = detail(d, &conv);
        assert_eq!(g.people.len(), people, "a service is not a person");
        assert_eq!(g.automated.len(), 1);
        assert_eq!(
            (g.automated[0].kind, g.automated[0].endpoints),
            ("service", 1)
        );
        assert!(g.can_send);
    }

    // the endpoint joins from the Welcome and reads what a member says
    let (gid, _) = e
        .process_welcome(
            &mut CryptoEnv {
                rng: &mut rng,
                now_ms: NOW,
            },
            &welcome,
        )
        .unwrap();
    let ct = sent_ciphertext(&mut devs, 1, &conv, "hello service");
    let got = e.decrypt_application(&gid, &ct).unwrap();
    assert_eq!(got.sender, devs[1].id());
    assert!(got.plaintext.windows(13).any(|w| w == b"hello service"));
    // and the other members still read it
    assert!(texts(&devs[2], &conv).contains(&"hello service".to_string()));

    // the controller revokes the endpoint: every member stops sending until it is removed
    let v2 = service_head(&ep.public(), 2, Some(hash(SVC_HASH, &v1)), 3);
    publish(&mut devs, 0, &conv, 1, &ctl_sign(&ctl, SVC_SIG, &v2)).unwrap();
    for (i, d) in devs.iter().enumerate() {
        assert!(!detail(d, &conv).can_send, "device {i}");
    }
    assert_eq!(
        try_do(
            &mut devs,
            2,
            GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: "anyone?".into(),
            },
        ),
        Err(GroupError("service_endpoint_revoked"))
    );

    // removing it takes its leaf out on every device; the endpoint reads nothing after that
    let ev = go(
        &mut devs,
        0,
        GroupIntent::RemoveScopeMember {
            conversation_id: conv.clone(),
            object: 1,
            id: svc.clone(),
        },
    );
    let ev2 = accept(&mut devs, 0, &prepared(&ev));
    let all: Vec<_> = ev.iter().chain(&ev2).collect();
    for (i, d) in devs.iter().enumerate() {
        assert!(
            all.iter().any(|(j, e)| *j == i
                && matches!(e, GroupEvent::ScopeMemberRemoved { id, .. } if *id == svc)),
            "device {i} saw the removal"
        );
        let g = detail(d, &conv);
        assert!(g.automated.is_empty());
        assert!(g.can_send, "device {i} may send again");
    }
    let ct = sent_ciphertext(&mut devs, 1, &conv, "after removal");
    assert!(e.decrypt_application(&gid, &ct).is_err());

    // what each device holds survives a save and reload
    let back: AppState =
        serde_json::from_str(&serde_json::to_string(&devs[2].app).unwrap()).unwrap();
    assert_eq!(back.group_scope_members, devs[2].app.group_scope_members);
}

#[cfg(feature = "scope-engines")]
#[test]
fn a_member_without_the_services_head_drops_the_admit() {
    use member_fx::*;
    use scope_fx::*;
    let (mut devs, conv) = room();
    let ctl = controller(0x52, CTL);
    know(&mut devs, &ctl);
    let mut rng = InsecureTestRng::from_label(b"service-endpoint-2");
    let ep = DeviceSigner::generate(&mut rng);
    let v1 = service_head(&ep.public(), 1, None, 1);
    let svc = id_of(&v1);
    publish(&mut devs, 0, &conv, 1, &ctl_sign(&ctl, SVC_SIG, &v1)).unwrap();
    // device 3 lost the head (it is not trusted by relaying alone): it cannot prove the new leaf and drops the Commit
    devs[3].app.group_scope_log.clear();
    let mut e = endpoint_engine(&ep);
    let kp = key_package(&mut e, &mut rng);
    let ev = go(&mut devs, 0, admit(&conv, &svc, kp));
    assert!(has(&ev, 3, &GroupEvent::Dropped("added_endpoint_unbound")));
    assert!(detail(&devs[3], &conv).automated.is_empty());
    assert_eq!(detail(&devs[1], &conv).automated.len(), 1);
}

/// ADR-0330: the coordinator moves a profile-3 Room to profile 4 in place (ADR-0328), through the journal like a
/// Commit. Only with larger Rooms on and only the coordinator; the members apply it, every device then holds the same
/// head at the new epoch, talking continues, a replay does nothing, and a move signed by another member is refused.
#[test]
fn the_coordinator_raises_a_room_to_profile_4_in_place() {
    use om_core::groups::migration::{
        HYBRID_PQ_DRAFT_GROUP_PROFILE, HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE,
    };
    let profile = |d: &Dev, conv: &[u8]| {
        d.eng
            .group_profile(&d.app.group_mls_id(conv).unwrap())
            .unwrap()
    };
    let head = |d: &Dev, conv: &[u8]| d.app.group(conv).unwrap().unwrap();
    let (mut devs, conv, _) = invited_and_accepted();
    let id = commit_id(&devs[0]);
    go(&mut devs, 0, GroupIntent::CommitAccepted { intent_id: id });
    let raise = || GroupIntent::RaiseLimit {
        conversation_id: conv.clone(),
    };
    // the switch is off: nothing starts
    let d = &mut devs[0];
    let e = d.app.group_do(ctx!(d), raise()).unwrap_err();
    assert_eq!(e.0, "large_rooms_off");
    // a member that is not the coordinator cannot start it even with the switch on
    devs[1].large_rooms = true;
    let d = &mut devs[1];
    let e = d.app.group_do(ctx!(d), raise()).unwrap_err();
    assert_eq!(e.0, "waiting_for_coordinator");
    // a move signed by a member who is not the coordinator is refused by the others, with no change
    let d = &mut devs[1];
    let (forged_id, mv) = d
        .app
        .group_journal_prepare_move(
            &conv,
            HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE,
            [9; 16],
            &mut d.eng,
            &mut CryptoEnv {
                rng: &mut d.rng,
                now_ms: NOW,
            },
            &d.signer,
        )
        .unwrap();
    d.app
        .group_journal_abandon(&forged_id, &mut d.eng, "test")
        .unwrap();
    let forged = GroupWire::Migration {
        conversation_id: om_core::crypto::hex(&conv),
        signed_record: om_core::crypto::hex(&mv.signed_record),
        signed_binding: om_core::crypto::hex(&mv.signed_binding),
        commit: om_core::crypto::hex(&mv.commit),
    };
    let untouched = head(&devs[2], &conv);
    let from = devs[1].id();
    let d = &mut devs[2];
    let e = d
        .app
        .group_receive(ctx!(d), Sender::Device(from), forged)
        .unwrap_err();
    assert_eq!(e.0, "committer_not_coordinator");
    assert_eq!(head(&devs[2], &conv), untouched);
    assert_eq!(profile(&devs[2], &conv), HYBRID_PQ_DRAFT_GROUP_PROFILE);
    // the coordinator moves the Room
    devs[0].large_rooms = true;
    let before = head(&devs[0], &conv);
    let d = &mut devs[0];
    let rep = d.app.group_do(ctx!(d), raise()).unwrap();
    let wire = rep
        .out
        .iter()
        .find(|o| matches!(*o.wire, GroupWire::Migration { .. }))
        .expect("a migration frame to each other device")
        .wire
        .clone();
    assert_eq!(rep.out.len(), 2);
    let ev = pump(&mut devs, 0, rep);
    let move_id = ev
        .iter()
        .find_map(|(i, e)| match e {
            GroupEvent::CommitPrepared { intent_id } if *i == 0 => Some(intent_id.clone()),
            _ => None,
        })
        .unwrap();
    assert!(
        !detail(&devs[0], &conv).can_send,
        "no sending on a candidate"
    );
    for i in [1, 2] {
        assert_eq!(
            profile(&devs[i], &conv),
            HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE
        );
    }
    assert_eq!(profile(&devs[0], &conv), HYBRID_PQ_DRAFT_GROUP_PROFILE);
    go(
        &mut devs,
        0,
        GroupIntent::CommitAccepted { intent_id: move_id },
    );
    let after = head(&devs[0], &conv);
    assert_eq!(after.state_version, before.state_version, "no ACS change");
    assert_eq!(after.membership, before.membership);
    assert_eq!(after.mls_epoch_ref, before.mls_epoch_ref + 1);
    for d in &devs {
        assert_eq!(profile(d, &conv), HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE);
        assert_eq!(head(d, &conv).hash(), after.hash(), "one head everywhere");
        assert_eq!(
            d.eng.epoch(&d.app.group_mls_id(&conv).unwrap()).unwrap(),
            after.mls_epoch_ref
        );
    }
    // a replay changes nothing
    let from = devs[0].id();
    let d = &mut devs[1];
    d.app
        .group_receive(ctx!(d), Sender::Device(from), (*wire).clone())
        .unwrap();
    assert_eq!(head(&devs[1], &conv).hash(), after.hash());
    // talking continues both ways, and a later Commit (a setting) still applies everywhere
    say(&mut devs, 1, &conv, "after the move", None);
    say(&mut devs, 0, &conv, "and back", None);
    for d in &devs {
        assert!(texts(d, &conv).contains(&"after the move".to_string()));
        assert!(texts(d, &conv).contains(&"and back".to_string()));
    }
}

/// ADR-0331 (ADR-0314 rules 3.2 and 3.3): in a profile-4 Room a device that joined refreshes its own leaf with an
/// update Commit; every device applies it with no ACS change and the same head, the sender is no longer due, talking
/// continues, a replay does nothing, and a Room on any other profile drops a key update.
#[test]
fn a_member_refreshes_its_own_leaf_in_a_profile_4_room() {
    let head = |d: &Dev, conv: &[u8]| d.app.group(conv).unwrap().unwrap();
    let due = |d: &Dev, now: u64| d.app.group_key_updates_due(&d.eng, now, d.large_rooms);
    let (mut devs, conv, _) = invited_and_accepted_with(true);
    let id = commit_id(&devs[0]);
    go(&mut devs, 0, GroupIntent::CommitAccepted { intent_id: id });
    let update = || GroupIntent::UpdateKeys {
        conversation_id: conv.clone(),
    };
    // the creator's leaf is fresh; the joiners are due only with the switch on (rule 3.2)
    assert!(due(&devs[0], NOW).is_empty());
    assert!(due(&devs[1], NOW).is_empty(), "switch off: nothing due");
    let d = &mut devs[1];
    let e = d.app.group_do(ctx!(d), update()).unwrap_err();
    assert_eq!(e.0, "large_rooms_off");
    devs[1].large_rooms = true;
    assert_eq!(due(&devs[1], NOW), vec![conv.clone()]);
    let before = head(&devs[1], &conv);
    let d = &mut devs[1];
    let rep = d.app.group_do(ctx!(d), update()).unwrap();
    let wire = rep
        .out
        .iter()
        .find(|o| matches!(*o.wire, GroupWire::KeyUpdate { .. }))
        .expect("a key update to each other device")
        .wire
        .clone();
    assert_eq!(rep.out.len(), 2);
    assert!(
        due(&devs[1], NOW).is_empty(),
        "an open entry is not due again"
    );
    let ev = pump(&mut devs, 1, rep);
    let upd_id = ev
        .iter()
        .find_map(|(i, e)| match e {
            GroupEvent::CommitPrepared { intent_id } if *i == 1 => Some(intent_id.clone()),
            _ => None,
        })
        .unwrap();
    assert!(
        !detail(&devs[1], &conv).can_send,
        "no sending on a candidate"
    );
    go(
        &mut devs,
        1,
        GroupIntent::CommitAccepted { intent_id: upd_id },
    );
    let after = head(&devs[1], &conv);
    assert_eq!(after.state_version, before.state_version, "no ACS change");
    assert_eq!(after.membership, before.membership);
    assert_eq!(after.mls_epoch_ref, before.mls_epoch_ref + 1);
    for d in &devs {
        assert_eq!(head(d, &conv).hash(), after.hash(), "one head everywhere");
        assert_eq!(
            d.eng.epoch(&d.app.group_mls_id(&conv).unwrap()).unwrap(),
            after.mls_epoch_ref
        );
    }
    // refreshed: not due again, and at two leaves the 30-day rule (above 256) does not apply
    assert!(due(&devs[1], NOW).is_empty());
    assert!(due(&devs[1], NOW + 31 * 24 * 3_600_000).is_empty());
    // a replay changes nothing
    let from = devs[1].id();
    let d = &mut devs[0];
    d.app
        .group_receive(ctx!(d), Sender::Device(from), (*wire).clone())
        .unwrap();
    assert_eq!(head(&devs[0], &conv).hash(), after.hash());
    say(&mut devs, 0, &conv, "after the update", None);
    say(&mut devs, 1, &conv, "and back", None);
    for d in &devs {
        assert!(texts(d, &conv).contains(&"after the update".to_string()));
        assert!(texts(d, &conv).contains(&"and back".to_string()));
    }

    // a profile-3 Room takes no key updates: the sender is refused, a forged one is dropped by the others
    let (mut devs, conv, _) = invited_and_accepted();
    let id = commit_id(&devs[0]);
    go(&mut devs, 0, GroupIntent::CommitAccepted { intent_id: id });
    devs[1].large_rooms = true;
    let d = &mut devs[1];
    let e = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::UpdateKeys {
                conversation_id: conv.clone(),
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "key_update_not_allowed");
    let (fid, p) = d
        .app
        .group_journal_prepare_key_update(
            &conv,
            [5; 16],
            &mut d.eng,
            &mut CryptoEnv {
                rng: &mut d.rng,
                now_ms: NOW,
            },
            &d.signer,
        )
        .unwrap();
    d.app
        .group_journal_abandon(&fid, &mut d.eng, "test")
        .unwrap();
    let forged = GroupWire::KeyUpdate {
        conversation_id: om_core::crypto::hex(&conv),
        signed_binding: om_core::crypto::hex(&p.signed_binding),
        commit: om_core::crypto::hex(&p.commit),
    };
    let untouched = head(&devs[0], &conv);
    let from = devs[1].id();
    let d = &mut devs[0];
    let rep = d
        .app
        .group_receive(ctx!(d), Sender::Device(from), forged)
        .unwrap();
    assert!(
        rep.events
            .contains(&GroupEvent::Dropped("key_update_not_allowed")),
        "{:?}",
        rep.events
    );
    assert_eq!(head(&devs[0], &conv), untouched);
}

/// `ctx!` at another time (seconds after `NOW`), for the disappearing Room tests.
macro_rules! ctx_at {
    ($d:expr, $later_s:expr) => {
        &mut GroupCtx {
            engine: &mut $d.eng,
            rng: &mut $d.rng,
            now_ms: NOW + $later_s * 1000,
            signer: &$d.signer,
            my_account: $d.account.clone(),
            calls: $d.calls.as_mut(),
            large_rooms: $d.large_rooms,
            home: Some("https://home.example".into()),
        }
    };
}

/// One Room setting by device `i`, its Commit published and accepted, delivered everywhere.
fn set_room(
    devs: &mut [Dev],
    i: usize,
    conv: &[u8],
    setting: om_core::groups::room::Setting,
    confirmed: bool,
) {
    let d = &mut devs[i];
    let rep = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::RoomSetting {
                conversation_id: conv.to_vec(),
                setting,
                confirmed,
            },
        )
        .unwrap();
    pump(devs, i, rep);
    let id = commit_id(&devs[i]);
    let d = &mut devs[i];
    d.app
        .group_do(
            ctx!(d),
            GroupIntent::CommitPublished {
                intent_id: id.clone(),
            },
        )
        .unwrap();
    let rep = d
        .app
        .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: id })
        .unwrap();
    pump(devs, i, rep);
}

fn notices(d: &Dev, conv: &[u8]) -> Vec<om_core::groups::room::Notice> {
    match d
        .app
        .group_query(GroupQuery::Notices {
            conversation_id: conv.to_vec(),
        })
        .unwrap()
    {
        GroupView::Notices(n) => n,
        _ => unreachable!(),
    }
}

/// EVENT_MODEL "Expiry", groups: the Room's shared timer is changed only by a member holding
/// `room.set_disappearing_timer`, every device records who changed it, new messages carry `expiry` from the timer in
/// force, and every device deletes them on time, keeping a tombstone that a second copy cannot bring back.
#[test]
fn a_room_timer_is_set_by_an_admin_said_with_who_and_new_messages_disappear() {
    use om_core::groups::room::Setting;
    let (mut devs, conv) = room();
    // a plain member may not change it, and this device offers only the 1:1 timers
    let d = &mut devs[1];
    let e = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::RoomSetting {
                conversation_id: conv.clone(),
                setting: Setting::DisappearingTimer(Some(3_600)),
                confirmed: false,
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "not_authorized");
    let d = &mut devs[0];
    let e = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::RoomSetting {
                conversation_id: conv.clone(),
                setting: Setting::DisappearingTimer(Some(1_234)),
                confirmed: false,
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "bad_timer");
    // a message from before the timer does not disappear
    say(&mut devs, 0, &conv, "before", None);
    set_room(
        &mut devs,
        0,
        &conv,
        Setting::DisappearingTimer(Some(3_600)),
        false,
    );
    let admin = om_core::crypto::hex(&devs[0].account);
    for d in &devs {
        assert_eq!(detail(d, &conv).protection.disappearing_timer, Some(3_600));
        let n = notices(d, &conv);
        let last = n.last().expect("the change is announced");
        assert_eq!(last.by_account, admin, "everyone sees who changed it");
        assert_eq!(last.changes.len(), 1);
        assert_eq!(last.changes[0].field, "disappearing_timer");
        assert_eq!(
            (last.changes[0].from.as_str(), last.changes[0].to.as_str()),
            ("off", "3600")
        );
    }
    // B1 writes: every device deletes it an hour after it was sent and received
    say(&mut devs, 1, &conv, "gone soon", None);
    for d in &devs {
        let m = msgs(d, &conv);
        assert_eq!(m.len(), 2);
        assert_eq!(m[0].expires_at_s, 0);
        assert_eq!(m[1].expires_at_s, NOW / 1000 + 3_600);
    }
    let id = msgs(&devs[1], &conv)[1].id.clone();
    for d in &mut devs {
        d.app.group_expire(NOW / 1000 + 3_599);
        assert_eq!(texts(d, &conv), ["before", "gone soon"]);
        d.app.group_expire(NOW / 1000 + 3_600);
        assert_eq!(texts(d, &conv), ["before"]);
        let kept = d.app.group_msgs[&om_core::crypto::hex(&conv)]
            .iter()
            .find(|m| m.id == id)
            .expect("the tombstone stays");
        assert!(kept.deleted && kept.text.is_empty());
        // and it survives a reload
        d.app = serde_json::from_slice(&serde_json::to_vec(&d.app).unwrap()).unwrap();
    }
    // a step after the time sweeps too: C's copy goes when C next does anything
    let (mut devs, conv) = room();
    set_room(
        &mut devs,
        0,
        &conv,
        Setting::DisappearingTimer(Some(300)),
        false,
    );
    say(&mut devs, 0, &conv, "short", None);
    let d = &mut devs[3];
    d.app
        .group_do(
            ctx_at!(d, 300),
            GroupIntent::SendText {
                conversation_id: conv.clone(),
                text: "after".into(),
            },
        )
        .unwrap();
    assert_eq!(texts(&devs[3], &conv), ["after"]);
    // turning it off makes the Room less strict: it needs a confirmation, and later messages stay
    let d = &mut devs[0];
    let e = d
        .app
        .group_do(
            ctx!(d),
            GroupIntent::RoomSetting {
                conversation_id: conv.clone(),
                setting: Setting::DisappearingTimer(None),
                confirmed: false,
            },
        )
        .unwrap_err();
    assert_eq!(e.0, "loosening_needs_confirmation");
    set_room(&mut devs, 0, &conv, Setting::DisappearingTimer(None), true);
    say(&mut devs, 1, &conv, "kept", None);
    for d in &devs {
        assert_eq!(detail(d, &conv).protection.disappearing_timer, None);
        assert_eq!(msgs(d, &conv).last().unwrap().expires_at_s, 0);
        let n = notices(d, &conv);
        assert_eq!(n.last().unwrap().changes[0].to, "off");
        assert!(n.last().unwrap().changes[0].loosened);
    }
}

/// A receiver never keeps content past the sender's `expiry`, and bounds it by its own receipt plus the Room timer;
/// content that arrives already past its time is kept only as a tombstone, so no later copy brings it back.
#[test]
fn room_content_past_its_time_on_arrival_is_never_shown() {
    use om_core::groups::room::Setting;
    let (mut devs, conv) = room();
    let header = |devs: &[Dev], id: u8, text: &str| events::Header {
        event_id: [id; 16],
        conversation_id: conv.as_slice().try_into().unwrap(),
        author_account: devs[0].account.as_slice().try_into().unwrap(),
        author_device: devs[0].id().try_into().unwrap(),
        clock: events::Hlc {
            physical_ms: NOW,
            logical: id.into(),
        },
        kind: events::K_CREATE,
        body: events::message_create_body_with(Some(text), vec![]),
    };
    // already expired when it arrives
    let plain = header(&devs, 1, "late").encode_expiring(None, None, Some(NOW / 1000 - 1));
    let wire = craft_plain(&mut devs, 0, &conv, &plain);
    assert!(deliver(&mut devs, 0, &wire).iter().all(|(_, r)| r.is_ok()));
    // a sender's expiry is kept even with no Room timer
    let plain = header(&devs, 2, "soon").encode_expiring(None, None, Some(NOW / 1000 + 60));
    let wire = craft_plain(&mut devs, 0, &conv, &plain);
    deliver(&mut devs, 0, &wire);
    for d in &devs[1..] {
        assert_eq!(texts(d, &conv), ["soon"]);
        assert_eq!(msgs(d, &conv)[0].expires_at_s, NOW / 1000 + 60);
    }
    let again = header(&devs, 1, "late").encode_expiring(None, None, Some(NOW / 1000 - 1));
    let wire = craft_plain(&mut devs, 0, &conv, &again);
    deliver(&mut devs, 0, &wire);
    for d in &devs[1..] {
        assert_eq!(
            texts(d, &conv),
            ["soon"],
            "a second copy does not bring it back"
        );
    }
    // with a Room timer on, a message with no expiry (an older client) still goes at receipt plus the timer,
    // and a longer expiry is cut to it
    set_room(
        &mut devs,
        0,
        &conv,
        Setting::DisappearingTimer(Some(300)),
        false,
    );
    let plain = header(&devs, 3, "no expiry").encode();
    let wire = craft_plain(&mut devs, 0, &conv, &plain);
    deliver(&mut devs, 0, &wire);
    let plain = header(&devs, 4, "long").encode_expiring(None, None, Some(NOW / 1000 + 86_400));
    let wire = craft_plain(&mut devs, 0, &conv, &plain);
    deliver(&mut devs, 0, &wire);
    for d in &devs[1..] {
        let m = msgs(d, &conv);
        let at = |t: &str| m.iter().find(|x| x.text == t).unwrap().expires_at_s;
        assert_eq!(at("no expiry"), NOW / 1000 + 300);
        assert_eq!(at("long"), NOW / 1000 + 300);
    }
}

// ------------------------------------------------------------------------------------------------ controls (ADR-0369)

/// `intent` on device `i`, and every Commit it prepares accepted, so the next step starts from a settled state.
fn run(devs: &mut [Dev], i: usize, intent: GroupIntent) -> Result<(), &'static str> {
    let d = &mut devs[i];
    let rep = d.app.group_do(ctx!(d), intent).map_err(|e| e.0)?;
    let mut ev = pump(devs, i, rep);
    while let Some(id) = ev.iter().find_map(|(at, e)| match e {
        GroupEvent::CommitPrepared { intent_id } if *at == i => Some(intent_id.clone()),
        _ => None,
    }) {
        let d = &mut devs[i];
        let step = GroupIntent::CommitPublished {
            intent_id: id.clone(),
        };
        d.app.group_do(ctx!(d), step).map_err(|e| e.0)?;
        let rep = d
            .app
            .group_do(ctx!(d), GroupIntent::CommitAccepted { intent_id: id })
            .map_err(|e| e.0)?;
        ev = pump(devs, i, rep);
    }
    Ok(())
}

fn room_set(conv: &[u8], setting: Setting) -> GroupIntent {
    GroupIntent::RoomSetting {
        conversation_id: conv.to_vec(),
        setting,
        confirmed: true,
    }
}

fn rights(conv: &[u8], account: &str, rights: &[AdminRight], title: &str) -> GroupIntent {
    let setting = Setting::AdminRights {
        account: account.into(),
        rights: rights.to_vec(),
        title: title.into(),
    };
    room_set(conv, setting)
}

fn named(conv: &[u8], name: &str) -> GroupIntent {
    let setting = Setting::Profile {
        name: name.into(),
        description: String::new(),
    };
    room_set(conv, setting)
}

/// The group as the person using `d` sees it: what they may do is theirs.
fn seen(d: &Dev, conv: &[u8]) -> GroupDetail {
    let q = GroupQuery::Group {
        conversation_id: conv.to_vec(),
    };
    match d.app.group_query_as(&d.account, q).unwrap() {
        GroupView::Group(g) => *g,
        _ => unreachable!(),
    }
}

fn person(d: &Dev, conv: &[u8], account: &str) -> MemberView {
    seen(d, conv)
        .people
        .into_iter()
        .find(|p| p.account == account)
        .unwrap()
}

#[test]
fn an_admin_holds_exactly_the_chosen_rights_and_gives_no_more() {
    let (mut devs, conv) = room();
    let [b, c] = [2u8, 3].map(|n| om_core::crypto::hex(&[n; 32]));
    let two = [AdminRight::RemovePeople, AdminRight::AddAdmins];

    // a member may not choose anyone's rights, their own included
    let e = run(&mut devs, 3, rights(&conv, &c, &two, ""));
    assert!(e.is_err(), "{e:?}");
    let e = run(&mut devs, 0, rights(&conv, &b, &[], ""));
    assert_eq!(e, Err("no_rights_chosen"));
    let e = run(&mut devs, 0, rights(&conv, &b, &two, "Admin"));
    assert_eq!(e, Err("bad_title"));

    run(&mut devs, 0, rights(&conv, &b, &two, "Moderator")).unwrap();
    for d in [0, 1, 3] {
        let p = person(&devs[d], &conv, &b);
        assert!(p.admin && !p.owner, "device {d}");
        assert_eq!(p.title.as_deref(), Some("Moderator"));
        assert_eq!(p.rights, two);
    }
    // without the right to change the name they cannot, and cannot hand it on
    assert_eq!(run(&mut devs, 1, named(&conv, "B")), Err("not_authorized"));
    let e = run(
        &mut devs,
        1,
        rights(&conv, &c, &[AdminRight::ChangeInfo], ""),
    );
    assert_eq!(e, Err("role_exceeds_ceiling"));
    // only what they hold, pinning included because members here may pin
    let held = [
        AdminRight::RemovePeople,
        AdminRight::Pin,
        AdminRight::AddAdmins,
    ];
    assert_eq!(person(&devs[1], &conv, &c).can_give, held);
    run(
        &mut devs,
        1,
        rights(&conv, &c, &[AdminRight::RemovePeople], ""),
    )
    .unwrap();
    assert!(person(&devs[0], &conv, &c).admin);

    // nobody strips through a role edit what they could not have given
    let more = [AdminRight::RemovePeople, AdminRight::ChangeInfo];
    run(&mut devs, 0, rights(&conv, &c, &more, "")).unwrap();
    let e = run(&mut devs, 1, rights(&conv, &c, &two, ""));
    assert_eq!(e, Err("role_exceeds_ceiling"));
    assert_eq!(
        person(&devs[1], &conv, &c).rights,
        [AdminRight::ChangeInfo, AdminRight::RemovePeople]
    );

    // taking the role away is the existing setting
    let back = Setting::Admin {
        account: c.clone(),
        admin: false,
    };
    run(&mut devs, 0, room_set(&conv, back)).unwrap();
    let p = person(&devs[3], &conv, &c);
    assert!(!p.admin && p.title.is_none() && p.rights.is_empty());
}

#[test]
fn what_members_may_do_is_set_by_someone_who_may_and_holds_for_all() {
    let (mut devs, conv) = room();
    let may = |right, allowed| room_set(&conv, Setting::MembersMay { right, allowed });
    let e = run(&mut devs, 3, may(MemberRight::ChangeInfo, true));
    assert_eq!(e, Err("not_authorized"));
    assert_eq!(run(&mut devs, 3, named(&conv, "C")), Err("not_authorized"));

    run(&mut devs, 0, may(MemberRight::ChangeInfo, true)).unwrap();
    run(&mut devs, 3, named(&conv, "C")).unwrap();
    assert_eq!(detail(&devs[1], &conv).summary.name, "C");

    run(&mut devs, 0, may(MemberRight::Pin, false)).unwrap();
    run(&mut devs, 0, may(MemberRight::Upload, false)).unwrap();
    for (d, dev) in devs.iter().enumerate().take(4) {
        let v = seen(dev, &conv);
        assert_eq!(
            v.protection.members_may,
            [MemberRight::React, MemberRight::ChangeInfo],
            "device {d}"
        );
        assert_eq!((v.can_pin, v.can_upload), (d == 0, d == 0), "device {d}");
    }
}

#[test]
fn a_second_owner_is_added_and_an_owner_is_removed() {
    let (mut devs, conv) = room();
    let [a, b] = [1u8, 2].map(|n| om_core::crypto::hex(&[n; 32]));
    let out = |account: &str| {
        let account = account.into();
        room_set(&conv, Setting::RemoveOwner { account })
    };
    assert!(run(&mut devs, 3, out(&a)).is_err());
    let admin = Setting::Admin {
        account: b.clone(),
        admin: true,
    };
    run(&mut devs, 0, room_set(&conv, admin)).unwrap();
    // an admin who is not in charge cannot take an owner out
    assert!(run(&mut devs, 1, out(&a)).is_err());
    let put = Setting::Successor { account: b.clone() };
    run(&mut devs, 0, room_set(&conv, put)).unwrap();
    for (d, dev) in devs.iter().enumerate().take(4) {
        assert!(person(dev, &conv, &a).owner, "device {d}");
        assert!(person(dev, &conv, &b).owner, "device {d}");
    }
    run(&mut devs, 0, out(&b)).unwrap();
    assert!(!person(&devs[1], &conv, &b).owner && person(&devs[1], &conv, &b).admin);
    // the last one stays
    assert!(run(&mut devs, 0, out(&a)).is_err());
}

#[test]
fn where_an_admin_approves_each_person_an_accepted_invitation_waits() {
    for let_in in [true, false] {
        let mut devs = vec![Dev::new(0xa1, 1), Dev::new(0xb1, 2)];
        let ra = with_rel(&mut devs[0], 2, RelState::Active);
        with_rel(&mut devs[1], 1, RelState::Active);
        let create = GroupIntent::CreateWithProtection {
            name: "Book club".into(),
            relationship_ids: vec![ra],
            protection: 2,
            admins_only: false,
        };
        let d = &mut devs[0];
        let rep = d.app.group_do(ctx!(d), create).unwrap();
        let ev = pump(&mut devs, 0, rep);
        let inv = ev.iter().find_map(|(_, e)| match e {
            GroupEvent::InviteReceived { invite_id } => Some(invite_id.clone()),
            _ => None,
        });
        let inv = inv.unwrap();
        let conv = conv_of(&devs[0]);
        let d = &mut devs[1];
        let accept = GroupIntent::Accept {
            invite_id: inv.clone(),
            siblings: vec![],
        };
        let rep = d.app.group_do(ctx!(d), accept).unwrap();
        let ev = pump(&mut devs, 1, rep);
        assert!(blocked(
            &ev.iter().map(|(_, e)| e.clone()).collect::<Vec<_>>(),
            "join_needs_approval"
        ));
        let waiting = seen(&devs[0], &conv).join_requests;
        assert_eq!(waiting.len(), 1);
        assert_eq!(waiting[0].invite_id, inv);
        assert!(devs[0].app.group_journal.is_empty(), "nothing was prepared");

        let answer = if let_in {
            GroupIntent::ApproveJoin {
                invite_id: inv.clone(),
            }
        } else {
            GroupIntent::DeclineJoin {
                invite_id: inv.clone(),
            }
        };
        run(&mut devs, 0, answer).unwrap();
        let v = seen(&devs[0], &conv);
        assert!(v.join_requests.is_empty());
        assert_eq!(v.summary.members, if let_in { 2 } else { 1 });
    }
}

#[test]
fn a_persons_recent_messages_go_at_once_and_changes_say_who_made_them() {
    let (mut devs, conv) = room();
    let [a, b, c] = [1u8, 2, 3].map(|n| om_core::crypto::hex(&[n; 32]));
    say(&mut devs, 3, &conv, "one", None);
    say(&mut devs, 3, &conv, "two", None);
    say(&mut devs, 1, &conv, "kept", None);
    let sweep = GroupIntent::RemoveRecentMessages {
        conversation_id: conv.clone(),
        account: vec![3; 32],
        since_ms: 0,
    };
    assert_eq!(run(&mut devs, 1, sweep.clone()), Err("not_authorized"));
    run(&mut devs, 0, sweep).unwrap();
    for (d, dev) in devs.iter().enumerate().take(4) {
        let shown: Vec<_> = (msgs(dev, &conv).into_iter())
            .filter(|m| !m.deleted)
            .map(|m| m.text)
            .collect();
        assert_eq!(shown, ["kept"], "device {d}");
    }

    let account = vec![3; 32];
    let remove = GroupIntent::Remove {
        conversation_id: conv.clone(),
        account,
    };
    run(&mut devs, 0, remove).unwrap();
    let q = GroupQuery::RecentChanges {
        conversation_id: conv.clone(),
    };
    let GroupView::Notices(all) = devs[1].app.group_query(q).unwrap() else {
        panic!("changes")
    };
    let said: Vec<_> = (all.iter())
        .flat_map(|n| n.changes.iter().map(move |x| (n, x)))
        .map(|(n, x)| {
            (
                n.by_account.clone(),
                x.field.clone(),
                x.from.clone() + &x.to,
            )
        })
        .collect();
    assert!(
        said.contains(&(a.clone(), "member_added".into(), c.clone())),
        "{said:?}"
    );
    assert!(
        said.contains(&(a.clone(), "member_removed".into(), c.clone())),
        "{said:?}"
    );
    assert!(
        seen(&devs[1], &conv).former.iter().any(|f| f.account == c),
        "{b}"
    );
}

// ---- blocking, pausing, limits and slow mode (ADR-0371) --------------------------------------------------------------

fn hexes() -> [String; 3] {
    [1u8, 2, 3].map(|n| om_core::crypto::hex(&[n; 32]))
}

fn ban(account: &str, banned: bool, until: Option<u64>) -> Setting {
    Setting::Ban {
        account: account.into(),
        banned,
        until,
    }
}

fn fields(d: &Dev, conv: &[u8]) -> Vec<(String, String)> {
    let q = GroupQuery::Notices {
        conversation_id: conv.to_vec(),
    };
    let GroupView::Notices(n) = d.app.group_query(q).unwrap() else {
        unreachable!()
    };
    n.into_iter()
        .flat_map(|n| n.changes)
        .map(|c| (c.field, c.to))
        .collect()
}

#[test]
fn a_blocked_member_is_taken_out_and_cannot_be_invited_until_unblocked() {
    let (mut devs, conv) = room();
    let [a, b, c] = hexes();
    // nobody but an admin, and not an owner by anybody
    assert!(run(&mut devs, 1, room_set(&conv, ban(&c, true, None))).is_err());
    assert!(!person(&devs[1], &conv, &c).can_block && !seen(&devs[1], &conv).can_block);
    assert!(run(&mut devs, 0, room_set(&conv, ban(&a, true, None))).is_err());
    assert!(person(&devs[0], &conv, &b).can_block && !person(&devs[0], &conv, &a).can_block);
    // an end that is past, or too far ahead
    for t in [NOW / 1000, NOW / 1000 + 400 * 86_400] {
        assert_eq!(
            run(&mut devs, 0, room_set(&conv, ban(&b, true, Some(t)))),
            Err("bad_time")
        );
    }

    run(&mut devs, 0, room_set(&conv, ban(&b, true, None))).unwrap();
    for i in [1, 2] {
        assert!(devs[i].app.groups.is_empty(), "both of B's devices are out");
    }
    for i in [0, 3] {
        let v = seen(&devs[i], &conv);
        assert_eq!(v.summary.members, 2, "device {i}");
        assert_eq!(v.blocked.len(), 1);
        assert_eq!((&v.blocked[0].account, v.blocked[0].until), (&b, None));
        assert_eq!(v.blocked[0].can_unblock, i == 0);
        assert!(fields(&devs[i], &conv).contains(&("person_blocked".into(), b.clone())));
    }
    say(&mut devs, 0, &conv, "without B", None);
    assert_eq!(texts(&devs[3], &conv).last().unwrap(), "without B");

    let rel = "rel-2".to_string();
    let invite = || GroupIntent::Invite {
        conversation_id: conv.clone(),
        relationship_id: rel.clone(),
    };
    assert_eq!(run(&mut devs, 0, invite()), Err("banned"));
    // twice changes nothing, and unblocking lets them be invited again
    run(&mut devs, 0, room_set(&conv, ban(&b, true, None))).unwrap();
    run(&mut devs, 0, room_set(&conv, ban(&b, false, None))).unwrap();
    assert!(seen(&devs[3], &conv).blocked.is_empty());
    run(&mut devs, 0, invite()).unwrap();
}

#[test]
fn someone_who_is_not_here_can_be_blocked_and_an_open_invitation_ends() {
    let mut devs = vec![Dev::new(0xa1, 1), Dev::new(0xb1, 2)];
    let ra = with_rel(&mut devs[0], 2, RelState::Active);
    with_rel(&mut devs[1], 1, RelState::Active);
    let create = GroupIntent::Create {
        name: "Book club".into(),
        relationship_ids: vec![ra],
    };
    let ev = go(&mut devs, 0, create);
    let inv = ev.iter().find_map(|(_, e)| match e {
        GroupEvent::InviteReceived { invite_id } => Some(invite_id.clone()),
        _ => None,
    });
    let conv = conv_of(&devs[0]);
    let b = om_core::crypto::hex(&[2; 32]);
    run(&mut devs, 0, room_set(&conv, ban(&b, true, None))).unwrap();
    let v = seen(&devs[0], &conv);
    assert!(v.invitations.is_empty() && v.people.len() == 1);
    // the person says yes to the old invitation: nothing is prepared
    let accept = GroupIntent::Accept {
        invite_id: inv.unwrap(),
        siblings: vec![],
    };
    let _ = run(&mut devs, 1, accept);
    let v = seen(&devs[0], &conv);
    assert_eq!((v.summary.members, v.join_requests.len()), (1, 0));
    assert!(
        devs[0]
            .app
            .groups
            .contains_key(&om_core::crypto::hex(&conv))
    );
    assert!(devs[1].app.groups.is_empty());
}

fn pause(account: &str, until: Option<u64>) -> Setting {
    Setting::Timeout {
        account: account.into(),
        until,
    }
}

/// What device `i` commits by itself at `later_s` seconds, delivered everywhere.
fn by_itself(devs: &mut [Dev], i: usize, later_s: u64) -> bool {
    let d = &mut devs[i];
    let reps = d.app.group_converge(ctx_at!(d, later_s)).unwrap();
    let ev: Vec<_> = (reps.into_iter())
        .flat_map(|rep| pump(devs, i, rep))
        .collect();
    let mut committed = false;
    for (at, e) in ev {
        if let (true, GroupEvent::CommitPrepared { intent_id }) = (at == i, e) {
            let d = &mut devs[i];
            let step = GroupIntent::CommitAccepted { intent_id };
            let rep = d.app.group_do(ctx_at!(d, later_s), step).unwrap();
            pump(devs, i, rep);
            committed = true;
        }
    }
    committed
}

#[test]
fn a_paused_member_can_do_nothing_but_read_and_take_back_until_an_admins_device_lifts_it() {
    let (mut devs, conv) = room();
    let [a, b, c] = hexes();
    let admin = Setting::Admin {
        account: b.clone(),
        admin: true,
    };
    run(&mut devs, 0, room_set(&conv, admin)).unwrap();
    let mine = say(&mut devs, 3, &conv, "before", None);
    let until = NOW / 1000 + 100;
    assert!(run(&mut devs, 3, room_set(&conv, pause(&b, Some(until)))).is_err());
    assert_eq!(
        run(&mut devs, 1, room_set(&conv, pause(&a, Some(until)))),
        Err("target_in_charge")
    );
    run(&mut devs, 0, room_set(&conv, pause(&c, Some(until)))).unwrap();
    for (i, d) in devs.iter().enumerate() {
        let p = person(d, &conv, &c);
        assert_eq!(p.paused_until, Some(until), "device {i}");
        assert_eq!(p.can_pause, i != 3);
        assert!(fields(d, &conv).contains(&("person_paused".into(), c.clone())));
    }
    assert!(!seen(&devs[3], &conv).can_post);

    // their own app refuses, and everybody else's does whatever their app sends
    let text = GroupIntent::SendText {
        conversation_id: conv.clone(),
        text: "still here".into(),
    };
    assert_eq!(run(&mut devs, 3, text), Err("not_authorized"));
    let body = events::message_create_body("still here");
    let wire = craft(&mut devs, 3, &conv, 3, (NOW, 9), events::K_CREATE, body);
    for (i, r) in deliver(&mut devs, 3, &wire) {
        assert!(dropped(&r, "sender_not_authorized"), "device {i}");
    }
    let delete = GroupIntent::DeleteMessage {
        conversation_id: conv.clone(),
        message_id: mine,
    };
    run(&mut devs, 3, delete).unwrap();

    // Nothing ends early, a member's device never ends it, and admins' devices take turns.
    assert!(!by_itself(&mut devs, 0, 99));
    assert!(!by_itself(&mut devs, 3, 500));
    assert!(!by_itself(&mut devs, 1, 100), "A's device goes first");
    assert!(person(&devs[1], &conv, &c).paused_until.is_some());
    assert!(by_itself(&mut devs, 1, 161), "A's did not");
    for d in &devs {
        assert_eq!(person(d, &conv, &c).paused_until, None);
    }
    assert!(!by_itself(&mut devs, 0, 900), "nothing is left to do");
    say(&mut devs, 3, &conv, "back", None);
    assert_eq!(texts(&devs[0], &conv).last().unwrap(), "back");
}

#[test]
fn a_block_with_an_end_is_lifted_and_a_pause_can_be_changed_or_ended_by_hand() {
    let (mut devs, conv) = room();
    let [_, b, c] = hexes();
    let t = NOW / 1000;
    run(&mut devs, 0, room_set(&conv, pause(&c, Some(t + 50)))).unwrap();
    run(&mut devs, 0, room_set(&conv, pause(&c, Some(t + 500)))).unwrap();
    assert!(!by_itself(&mut devs, 0, 60), "the later end counts");
    run(&mut devs, 0, room_set(&conv, pause(&c, None))).unwrap();
    assert_eq!(person(&devs[3], &conv, &c).paused_until, None);
    run(&mut devs, 0, room_set(&conv, ban(&b, true, Some(t + 50)))).unwrap();
    assert!(by_itself(&mut devs, 0, 120));
    assert!(seen(&devs[3], &conv).blocked.is_empty());
}

#[test]
fn limits_are_kept_by_every_receiver_and_can_be_changed_and_lifted() {
    use om_core::groups::moderation::Limit;
    let (mut devs, conv) = room();
    let [_, b, c] = hexes();
    let limit = |account: &str, limits: &[Limit], until| {
        let account = account.into();
        let limits = limits.to_vec();
        room_set(
            &conv,
            Setting::Limits {
                account,
                limits,
                until,
            },
        )
    };
    let text = |t: &str| GroupIntent::SendText {
        conversation_id: conv.clone(),
        text: t.into(),
    };
    assert!(run(&mut devs, 1, limit(&c, &[Limit::Post], None)).is_err());
    let first = say(&mut devs, 0, &conv, "hello", None);
    let until = Some(NOW / 1000 + 100);
    run(
        &mut devs,
        0,
        limit(&c, &[Limit::React, Limit::Links], until),
    )
    .unwrap();
    let p = person(&devs[1], &conv, &c);
    assert_eq!(
        (p.limits, p.limits_until, p.can_limit),
        (vec![Limit::React, Limit::Links], until, false)
    );
    assert!(person(&devs[0], &conv, &c).can_limit);

    // no reaction and no link, from their own app or any other; other text goes through
    let reaction = GroupIntent::SetReaction {
        conversation_id: conv.clone(),
        message_id: first.clone(),
        key: "\u{1f44d}".into(),
        present: true,
    };
    assert_eq!(run(&mut devs, 3, reaction), Err("not_authorized"));
    let link = "see HTTPS://example.org/x";
    assert_eq!(run(&mut devs, 3, text(link)), Err("links_not_allowed"));
    let own = say(&mut devs, 3, &conv, "see example.org", None);
    let edit = GroupIntent::EditMessage {
        conversation_id: conv.clone(),
        message_id: own.clone(),
        text: "www.example.org".into(),
    };
    assert_eq!(run(&mut devs, 3, edit), Err("links_not_allowed"));
    let linked = V::M(vec![(
        0,
        V::M(vec![
            (0, V::U(1)),
            (
                1,
                V::A(vec![V::M(vec![
                    (0, V::U(1)),
                    (
                        1,
                        V::A(vec![V::M(vec![
                            (0, V::U(2)),
                            (3, V::T("https://example.org".into())),
                            (
                                4,
                                V::A(vec![V::M(vec![(0, V::U(1)), (1, V::T("a gift".into()))])]),
                            ),
                        ])]),
                    ),
                ])]),
            ),
        ]),
    )]);
    let linked = {
        let V::M(mut m) = linked else { unreachable!() };
        m.push((1, V::A(vec![])));
        V::M(m)
    };
    let edited = V::M(vec![(0, target(&own)), (1, events::rich_text(link))]);
    for (kind, body) in [
        (events::K_CREATE, events::message_create_body(link)),
        (events::K_CREATE, linked),
        (events::K_EDIT, edited),
    ] {
        let wire = craft(&mut devs, 3, &conv, 3, (NOW, 50), kind, body);
        for (i, r) in deliver(&mut devs, 3, &wire) {
            assert!(dropped(&r, "links_not_allowed"), "device {i}: {r:?}");
        }
    }
    say(&mut devs, 1, &conv, link, None); // everybody else may

    // changed: uploads and posting off, reactions on again
    run(&mut devs, 0, limit(&c, &[Limit::Post, Limit::Upload], None)).unwrap();
    assert_eq!(
        person(&devs[3], &conv, &c).limits,
        [Limit::Post, Limit::Upload]
    );
    assert_eq!(run(&mut devs, 3, text("hi")), Err("not_authorized"));
    react(&mut devs, 3, &conv, &first, "\u{1f44d}", true);
    run(&mut devs, 0, limit(&c, &[], None)).unwrap();
    say(&mut devs, 3, &conv, link, None);
    // one with an end is lifted by itself
    run(&mut devs, 0, limit(&b, &[Limit::Links, Limit::Post], until)).unwrap();
    assert!(by_itself(&mut devs, 0, 100));
    assert!(person(&devs[1], &conv, &b).limits.is_empty());
}

#[test]
fn slow_mode_makes_ones_own_app_wait_and_nobody_elses_refuse() {
    let (mut devs, conv) = room();
    let slow = |s| room_set(&conv, Setting::SlowMode(s));
    assert!(run(&mut devs, 3, slow(Some(30))).is_err());
    assert_eq!(run(&mut devs, 0, slow(Some(90_000))), Err("bad_timer"));
    let first = say(&mut devs, 3, &conv, "before", None);
    run(&mut devs, 0, slow(Some(30))).unwrap();
    let v = seen(&devs[3], &conv);
    assert_eq!((v.slow_mode, v.can_slow_mode), (Some(30), false));
    assert_eq!(v.next_message_ms, Some(NOW + 30_000));
    assert!(fields(&devs[3], &conv).contains(&("slow_mode".into(), "30".into())));
    let text = || GroupIntent::SendText {
        conversation_id: conv.clone(),
        text: "again".into(),
    };
    assert_eq!(run(&mut devs, 3, text()), Err("slow_mode"));
    // reacting, editing and deleting are not messages; deleting does not shorten the wait
    react(&mut devs, 3, &conv, &first, "\u{1f44d}", true);
    let delete = GroupIntent::DeleteMessage {
        conversation_id: conv.clone(),
        message_id: first,
    };
    run(&mut devs, 3, delete).unwrap();
    assert_eq!(run(&mut devs, 3, text()), Err("slow_mode"));
    // someone who has not written yet, and an admin, do not wait
    say(&mut devs, 1, &conv, "one", None);
    say(&mut devs, 0, &conv, "one", None);
    say(&mut devs, 0, &conv, "two", None);
    assert_eq!(seen(&devs[0], &conv).next_message_ms, None);
    // a person's other device waits as well
    assert_eq!(run(&mut devs, 2, text()), Err("slow_mode"));
    let d = &mut devs[3];
    let rep = d.app.group_do(ctx_at!(d, 30), text()).unwrap();
    pump(&mut devs, 3, rep);

    // An app that does not wait is not refused: receivers have no time they could agree on.
    let body = events::message_create_body("no waiting");
    let wire = craft(&mut devs, 3, &conv, 3, (NOW, 60), events::K_CREATE, body);
    for (i, r) in deliver(&mut devs, 3, &wire) {
        assert!(r.is_ok(), "device {i}");
        assert_eq!(texts(&devs[i], &conv).last().unwrap(), "no waiting");
    }
    run(&mut devs, 0, slow(None)).unwrap();
    say(&mut devs, 3, &conv, "a", None);
    say(&mut devs, 3, &conv, "b", None);
}

#[test]
fn the_right_to_remove_people_brings_blocking_and_pausing_and_older_groups_have_neither() {
    let (mut devs, conv) = room();
    let [a, b, c] = hexes();
    let give = |r: &[AdminRight]| rights(&conv, &b, r, "");
    run(&mut devs, 0, give(&[AdminRight::DeleteMessages])).unwrap();
    let p = person(&devs[1], &conv, &c);
    assert!(!p.can_block && !p.can_pause && !p.can_limit);
    assert!(!seen(&devs[1], &conv).can_slow_mode);
    run(&mut devs, 0, give(&[AdminRight::RemovePeople])).unwrap();
    assert_eq!(
        person(&devs[0], &conv, &b).rights,
        [AdminRight::RemovePeople]
    );
    let p = person(&devs[1], &conv, &c);
    assert!(p.can_block && p.can_pause && p.can_limit);
    let owner = person(&devs[1], &conv, &a);
    assert!(!owner.can_block && !owner.can_pause && !owner.can_limit);
    assert!(seen(&devs[1], &conv).can_slow_mode && seen(&devs[1], &conv).can_block);
    let until = Some(NOW / 1000 + 100);
    run(&mut devs, 1, room_set(&conv, pause(&c, until))).unwrap();
    assert_eq!(person(&devs[0], &conv, &c).paused_until, until);
}

#[test]
fn a_group_from_before_moderation_offers_none_of_it_and_still_removes_people() {
    let (mut devs, conv) = room();
    let [_, b, c] = hexes();
    // Such a group: its Admin role was made without the four capabilities.
    let g = seen(&devs[0], &conv);
    assert!(g.can_block);
    let state = devs[0].app.group(&conv).unwrap().unwrap();
    let mut role = om_core::groups::room::admin_role(&state).unwrap().clone();
    role.grants
        .retain(|c| !om_core::groups::moderation::ADMIN_CAPS.contains(&c.as_str()));
    let mut old = state.clone();
    (old.role_definitions.iter_mut())
        .filter(|r| r.id == role.id)
        .for_each(|r| *r = role.clone());
    for d in &mut devs {
        d.app.groups.insert(
            om_core::crypto::hex(&conv),
            om_core::groups::GroupRec::of(&old),
        );
    }
    let v = seen(&devs[0], &conv);
    assert!(!v.can_block && !v.can_slow_mode);
    let p = person(&devs[0], &conv, &c);
    assert!(!p.can_block && !p.can_pause && !p.can_limit);
    assert!(p.can_give.contains(&AdminRight::RemovePeople));
    assert_eq!(
        run(&mut devs, 0, room_set(&conv, Setting::SlowMode(Some(10)))),
        Err("not_authorized")
    );
    run(
        &mut devs,
        0,
        rights(&conv, &b, &[AdminRight::RemovePeople], ""),
    )
    .unwrap();
    let out = GroupIntent::Remove {
        conversation_id: conv.clone(),
        account: vec![3; 32],
    };
    run(&mut devs, 1, out).unwrap();
    assert_eq!(seen(&devs[0], &conv).summary.members, 2);
}

#[test]
fn the_moderation_settings_read_what_the_screens_send() {
    use om_core::groups::moderation::Limit;
    let read = |j: serde_json::Value| serde_json::from_value::<Setting>(j).unwrap();
    let account = || "aa".to_string();
    assert_eq!(
        read(serde_json::json!({ "ban": { "account": "aa", "banned": true } })),
        ban("aa", true, None)
    );
    assert_eq!(
        read(serde_json::json!({ "timeout": { "account": "aa", "until": null } })),
        pause("aa", None)
    );
    assert_eq!(
        read(serde_json::json!({
            "limits": { "account": "aa", "limits": ["post", "upload", "react", "links"], "until": 9 }
        })),
        Setting::Limits {
            account: account(),
            limits: Limit::ALL.to_vec(),
            until: Some(9),
        }
    );
    assert_eq!(
        read(serde_json::json!({ "slow_mode": null })),
        Setting::SlowMode(None)
    );
    assert_eq!(
        read(serde_json::json!({ "slow_mode": 30 })),
        Setting::SlowMode(Some(30))
    );
}

// ---- who may start a group call (ADR-0382) ------------------------------------------------------------------------

/// A Room with calls on, made today or before ADR-0382.
fn room_for_calls(old: bool) -> (Vec<Dev>, Vec<u8>) {
    let (mut devs, conv) = call_room();
    if old {
        from_before_calls(&mut devs, &conv);
    }
    (devs, conv)
}

/// Device `i` starts a call (which every other device then knows), or is refused; it hangs up again.
fn starts(devs: &mut [Dev], i: usize, conv: &[u8]) -> Result<(), &'static str> {
    let start = GroupIntent::JoinCall {
        conversation_id: conv.to_vec(),
        call_id: None,
        media_flags: None,
    };
    let d = &mut devs[i];
    let rep = match d.app.group_do(ctx!(d), start) {
        Ok(rep) => rep,
        Err(e) => return Err(e.0),
    };
    let ev = pump(devs, i, rep);
    let call_id = call_of(&ev);
    let known = GroupEvent::CallChanged {
        conversation_id: conv.to_vec(),
        call_id: call_id.to_vec(),
    };
    for j in (0..devs.len()).filter(|j| *j != i) {
        assert!(has(&ev, j, &known), "device {j} did not learn of the call");
    }
    let leave = GroupIntent::LeaveCall {
        conversation_id: conv.to_vec(),
        call_id,
    };
    go(devs, i, leave);
    Ok(())
}

#[test]
fn everyone_may_start_a_call_in_a_group_made_today_or_before_calls() {
    for old in [false, true] {
        let (mut devs, conv) = room_for_calls(old);
        for i in 0..devs.len() {
            assert_eq!(starts(&mut devs, i, &conv), Ok(()), "old {old}, device {i}");
        }
    }
}

#[test]
fn only_admins_send_also_means_only_admins_start_calls_and_joining_stays_open() {
    for old in [false, true] {
        let (mut devs, conv) = room_for_calls(old);
        set_room(&mut devs, 0, &conv, Setting::MembersMaySend(false), false);
        assert_eq!(starts(&mut devs, 3, &conv), Err("not_authorized"));
        assert_eq!(starts(&mut devs, 0, &conv), Ok(()), "old {old}");

        // An app that ignores the rule reaches nobody.
        let free = |devs: &mut [Dev]| {
            edit_roles(&mut devs[3], &conv, |g| g.push("room.start_call".into()));
            let start = GroupIntent::JoinCall {
                conversation_id: conv.clone(),
                call_id: None,
                media_flags: None,
            };
            go(devs, 3, start)
        };
        let kept = devs[3].app.groups.clone();
        let ev = free(&mut devs);
        for j in 0..3 {
            assert!(has(&ev, j, &GroupEvent::Dropped("sender_not_authorized")));
        }
        devs[3].app.groups = kept;

        // A member still joins the call an admin started.
        let start = |call_id| GroupIntent::JoinCall {
            conversation_id: conv.clone(),
            call_id,
            media_flags: None,
        };
        let call = call_of(&go(&mut devs, 0, start(None)));
        go(&mut devs, 3, start(Some(call)));
        for i in [0, 3] {
            let leave = GroupIntent::LeaveCall {
                conversation_id: conv.clone(),
                call_id: call,
            };
            go(&mut devs, i, leave);
        }

        // Back on: the right comes back too, and an older group's admin is not refused for lack of it.
        set_room(&mut devs, 0, &conv, Setting::MembersMaySend(true), false);
        assert_eq!(starts(&mut devs, 3, &conv), Ok(()), "old {old}");
        let g = devs[3].app.group(&conv).unwrap().unwrap();
        assert_eq!(om_core::groups::room::names_calls(&g), !old);
    }
}

#[test]
fn a_limit_on_messages_and_a_pause_stop_a_member_from_starting_calls() {
    use om_core::groups::moderation::Limit;
    for old in [false, true] {
        let (mut devs, conv) = room_for_calls(old);
        let [_, _, c] = hexes();
        let limits = |limits| Setting::Limits {
            account: c.clone(),
            limits,
            until: None,
        };
        run(&mut devs, 0, room_set(&conv, limits(vec![Limit::Post]))).unwrap();
        assert_eq!(starts(&mut devs, 3, &conv), Err("not_authorized"));
        run(&mut devs, 0, room_set(&conv, limits(vec![]))).unwrap();
        assert_eq!(starts(&mut devs, 3, &conv), Ok(()), "old {old}");
        let until = Some(NOW / 1000 + 100);
        run(&mut devs, 0, room_set(&conv, pause(&c, until))).unwrap();
        assert_eq!(starts(&mut devs, 3, &conv), Err("not_authorized"));
    }
}

#[test]
fn an_admin_with_chosen_rights_starts_calls_and_can_change_who_sends() {
    use om_core::groups::room::AdminRight;
    for old in [false, true] {
        let (mut devs, conv) = room_for_calls(old);
        let [_, b, _] = hexes();
        let rights = Setting::AdminRights {
            account: b.clone(),
            rights: vec![AdminRight::AddAdmins],
            title: String::new(),
        };
        run(&mut devs, 0, room_set(&conv, rights)).unwrap();
        set_room(&mut devs, 1, &conv, Setting::MembersMaySend(false), false);
        assert_eq!(starts(&mut devs, 1, &conv), Ok(()), "old {old}");
        assert_eq!(starts(&mut devs, 3, &conv), Err("not_authorized"));
        set_room(&mut devs, 1, &conv, Setting::MembersMaySend(true), false);
        assert_eq!(starts(&mut devs, 3, &conv), Ok(()), "old {old}");
    }
}

// ---- late messages from an epoch the Room has left (ADR-0121 rule 4) ------------------------------------------------

/// A changes a setting and everyone follows: the Room moves one epoch.
fn move_epoch(devs: &mut [Dev], conv: &[u8], n: u64) {
    set_room(
        devs,
        0,
        conv,
        om_core::groups::room::Setting::MembersMayInvite(n.is_multiple_of(2)),
        true,
    );
}

/// A message from device `from`, encrypted now and held back in the network.
fn held_message(devs: &mut [Dev], from: usize, conv: &[u8], account: u8, text: &str) -> GroupWire {
    let mut event_id = [0u8; 16];
    event_id[..text.len().min(16)].copy_from_slice(&text.as_bytes()[..text.len().min(16)]);
    let plain = events::Header {
        event_id,
        conversation_id: conv.try_into().unwrap(),
        author_account: [account; 32],
        author_device: devs[from].id().try_into().unwrap(),
        clock: events::Hlc {
            physical_ms: NOW + 10,
            logical: 0,
        },
        kind: events::K_CREATE,
        body: events::message_create_body_with(Some(text), vec![]),
    }
    .encode();
    craft_plain(devs, from, conv, &plain)
}

fn arrived(d: &Dev, conv: &[u8], text: &str) -> bool {
    msgs(d, conv).iter().any(|m| m.text == text)
}

#[test]
fn a_message_that_arrives_after_the_room_moved_on_is_still_read() {
    let (mut devs, conv) = room();
    let two_back = held_message(&mut devs, 3, &conv, 3, "two epochs late");
    move_epoch(&mut devs, &conv, 1);
    let one_back = held_message(&mut devs, 3, &conv, 3, "one epoch late");
    move_epoch(&mut devs, &conv, 2);
    for wire in [&two_back, &one_back] {
        for (i, r) in deliver(&mut devs, 3, wire) {
            r.unwrap_or_else(|e| panic!("device {i}: {e:?}"));
        }
    }
    for (i, d) in devs.iter().enumerate().take(3) {
        assert!(arrived(d, &conv, "two epochs late"), "device {i}");
        assert!(arrived(d, &conv, "one epoch late"), "device {i}");
    }
}

#[test]
fn a_message_older_than_the_window_is_refused() {
    let (mut devs, conv) = room();
    let held = held_message(&mut devs, 3, &conv, 3, "three epochs late");
    for n in 1..=3 {
        move_epoch(&mut devs, &conv, n);
    }
    for (i, r) in deliver(&mut devs, 3, &held) {
        assert_eq!(r.unwrap_err().0, "wrong_epoch", "device {i}");
    }
}

#[test]
fn a_late_message_of_a_device_revoked_since_is_refused() {
    let (mut devs, conv) = room();
    let held = held_message(&mut devs, 3, &conv, 3, "from a lost phone");
    move_epoch(&mut devs, &conv, 1);
    let c = devs[3].id();
    for d in devs.iter_mut().take(3) {
        d.revoked.push(c.clone());
    }
    for (i, r) in deliver(&mut devs, 3, &held) {
        assert!(
            r.is_err() || dropped(&r, "sender_not_authorized"),
            "device {i}: {r:?}"
        );
    }
    for d in devs.iter().take(3) {
        assert!(!arrived(d, &conv, "from a lost phone"));
    }
}

fn communities(d: &Dev) -> Vec<om_core::groups::flow::CommunityView> {
    match d
        .app
        .group_query_as(&d.account, GroupQuery::Communities)
        .unwrap()
    {
        GroupView::Communities(c) => c,
        _ => unreachable!(),
    }
}

/// A makes a community and puts the group into it; returns its id.
fn community_with(devs: &mut [Dev], conv: &[u8], announcements: bool) -> String {
    let ev = go(
        devs,
        0,
        GroupIntent::CommunityCreate {
            name: " Neighbours ".into(),
        },
    );
    let space = ev
        .iter()
        .find_map(|(_, e)| match e {
            GroupEvent::CommunityMade { space_id } => Some(om_core::crypto::hex(space_id)),
            _ => None,
        })
        .unwrap();
    go(
        devs,
        0,
        GroupIntent::CommunityAdd {
            space_id: space.clone(),
            conversation_id: conv.to_vec(),
            announcements,
        },
    );
    space
}

/// The community a group is part of, as this person stands to it.
fn part_of(d: &Dev, conv: &[u8]) -> Option<om_core::groups::flow::CommunityRef> {
    match d
        .app
        .group_query_as(
            &d.account,
            GroupQuery::Group {
                conversation_id: conv.to_vec(),
            },
        )
        .unwrap()
    {
        GroupView::Group(g) => g.community,
        _ => unreachable!(),
    }
}

fn ask_to_join(devs: &mut [Dev], who: usize, conv: &[u8]) {
    go(
        devs,
        who,
        GroupIntent::CommunityJoin {
            conversation_id: conv.to_vec(),
        },
    );
}

#[test]
fn a_new_community_name_reaches_members_and_people_who_have_not_joined() {
    let (mut devs, conv) = room();
    let space = community_with(&mut devs, &conv, false);
    ask_to_join(&mut devs, 1, &conv);
    // only the maker renames it
    let d = &mut devs[1];
    let rename = |name: &str| GroupIntent::CommunityRename {
        space_id: space.clone(),
        name: name.into(),
    };
    assert_eq!(
        d.app
            .group_do(ctx!(d), rename("Mine now"))
            .err()
            .map(|e| e.0),
        Some("not_authorized")
    );
    go(&mut devs, 0, rename(" Our street "));
    for (i, d) in devs.iter().enumerate() {
        assert_eq!(part_of(d, &conv).unwrap().name, "Our street", "device {i}");
    }
    assert_eq!(communities(&devs[0])[0].name, "Our street");
    assert_eq!(communities(&devs[1])[0].name, "Our street");
}

#[test]
fn only_members_of_a_community_receive_it() {
    let (mut devs, conv) = room();
    let space = community_with(&mut devs, &conv, true);
    // everyone in the group learns that it is part of the community; only its maker holds the list
    for (i, d) in devs.iter().enumerate() {
        let part = part_of(d, &conv).unwrap();
        assert_eq!(
            (part.id.as_str(), part.name.as_str()),
            (space.as_str(), "Neighbours")
        );
        assert_eq!((part.member, part.asked), (i == 0, false), "device {i}");
        assert_eq!(communities(d).len(), usize::from(i == 0), "device {i}");
        assert!(msgs(d, &conv).is_empty(), "it is no chat message");
    }
    // a plain member changes neither the community nor the group's say
    let d = &mut devs[1];
    for (intent, refused) in [
        (
            GroupIntent::CommunityRemove {
                space_id: space.clone(),
                conversation_id: conv.clone(),
            },
            "not_found",
        ),
        (
            GroupIntent::CommunityLeave {
                conversation_id: conv.clone(),
            },
            "not_authorized",
        ),
    ] {
        assert_eq!(
            d.app.group_do(ctx!(d), intent).err().map(|e| e.0),
            Some(refused)
        );
    }
    // one of B's devices asks to join: the maker's lets B in, on both devices. C, in the same group, gets nothing
    ask_to_join(&mut devs, 1, &conv);
    assert!(communities(&devs[3]).is_empty());
    assert!(!part_of(&devs[3], &conv).unwrap().member);
    for (i, d) in devs.iter().take(3).enumerate() {
        let seen = communities(d);
        assert_eq!(seen.len(), 1, "device {i}");
        assert_eq!(seen[0].mine, i == 0, "device {i}");
        assert_eq!(seen[0].groups.len(), 1);
        assert_eq!(seen[0].groups[0].name, "Book club");
        assert!(seen[0].groups[0].joined && seen[0].groups[0].announcements);
        let part = part_of(d, &conv).unwrap();
        assert_eq!((part.member, part.asked), (true, false), "device {i}");
    }
    // and B leaves again
    go(
        &mut devs,
        1,
        GroupIntent::CommunityQuit {
            space_id: space.clone(),
        },
    );
    for (i, d) in devs.iter().enumerate() {
        assert_eq!(communities(d).len(), usize::from(i == 0), "device {i}");
    }
    ask_to_join(&mut devs, 2, &conv);
    assert_eq!(communities(&devs[1]).len(), 1);
    // the maker takes the group out: the group no longer says it is part of it, and members' lists follow
    go(
        &mut devs,
        0,
        GroupIntent::CommunityRemove {
            space_id: space,
            conversation_id: conv.clone(),
        },
    );
    for (i, d) in devs.iter().take(3).enumerate() {
        assert!(part_of(d, &conv).is_none(), "device {i}");
        assert!(communities(d)[0].groups.is_empty(), "device {i}");
    }
    assert!(communities(&devs[3]).is_empty());
}

#[test]
fn a_group_that_leaves_a_community_stops_being_listed() {
    let (mut devs, conv) = room();
    community_with(&mut devs, &conv, false);
    ask_to_join(&mut devs, 1, &conv);
    go(
        &mut devs,
        0,
        GroupIntent::CommunityLeave {
            conversation_id: conv.clone(),
        },
    );
    for (i, d) in devs.iter().take(3).enumerate() {
        assert!(part_of(d, &conv).is_none(), "device {i}");
        assert!(communities(d)[0].groups.is_empty(), "device {i}");
    }
}

#[test]
fn someone_who_joins_the_group_later_may_join_its_community() {
    let (mut devs, conv, _) = adding_c_after(true, |devs, conv| {
        community_with(devs, conv, true);
    });
    let part = part_of(&devs[3], &conv).unwrap();
    assert_eq!((part.name.as_str(), part.member), ("Neighbours", false));
    assert!(communities(&devs[3]).is_empty());
    ask_to_join(&mut devs, 3, &conv);
    let seen = communities(&devs[3]);
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].name, "Neighbours");
    // B never asked, so B holds nothing
    assert!(communities(&devs[1]).is_empty());
}

/// A community lists each group under the name it had when it was added; a later name reaches everyone in the community,
/// also those who are not in that group.
#[test]
fn a_group_renamed_after_it_joined_a_community_is_listed_by_its_name_now() {
    let (mut devs, conv) = room();
    community_with(&mut devs, &conv, false);
    ask_to_join(&mut devs, 1, &conv);
    let version = |d: &Dev| d.app.communities.values().next().unwrap().version;
    let before = version(&devs[0]);
    run(&mut devs, 0, named(&conv, "Film club")).unwrap();
    for (i, d) in devs.iter().take(3).enumerate() {
        assert_eq!(communities(d)[0].groups[0].name, "Film club", "device {i}");
        let held = d.app.communities.values().next().unwrap();
        assert_eq!(held.groups[0].name, "Film club", "device {i}");
        assert_eq!(held.version, before + 1, "device {i}");
    }
}

/// A request to join that never got an answer, because the group left the community first, does not stand for ever: when
/// the group is back, the person can ask again.
#[test]
fn a_request_to_join_ends_when_the_group_leaves_the_community() {
    let (mut devs, conv) = room();
    let space = community_with(&mut devs, &conv, false);
    let d = &mut devs[1];
    let lost = d.app.group_do(
        ctx!(d),
        GroupIntent::CommunityJoin {
            conversation_id: conv.clone(),
        },
    );
    drop(lost.unwrap());
    assert!(part_of(&devs[1], &conv).unwrap().asked);
    go(
        &mut devs,
        0,
        GroupIntent::CommunityRemove {
            space_id: space.clone(),
            conversation_id: conv.clone(),
        },
    );
    assert_eq!(part_of(&devs[1], &conv), None);
    go(
        &mut devs,
        0,
        GroupIntent::CommunityAdd {
            space_id: space,
            conversation_id: conv.clone(),
            announcements: false,
        },
    );
    assert!(!part_of(&devs[1], &conv).unwrap().asked);
    ask_to_join(&mut devs, 1, &conv);
    assert!(part_of(&devs[1], &conv).unwrap().member);
}

/// The maker takes someone out: their device forgets the community, asking again is not answered, and only the maker can
/// put them back (ADR-0424).
#[test]
fn a_member_the_maker_removes_stays_out_until_added_back() {
    let (mut devs, conv) = room();
    let space = community_with(&mut devs, &conv, false);
    ask_to_join(&mut devs, 1, &conv);
    let other = |d: &Dev| {
        communities(d)[0]
            .people
            .iter()
            .find(|p| !p.me)
            .cloned()
            .unwrap()
    };
    let person = other(&devs[0]);
    assert!(!person.removed);
    // a member sees nobody else and removes nobody
    assert!(communities(&devs[1])[0].people.is_empty());
    let out = || GroupIntent::CommunityRemoveMember {
        space_id: space.clone(),
        account: person.account.clone(),
    };
    let d = &mut devs[1];
    assert_eq!(
        d.app.group_do(ctx!(d), out()).err().map(|e| e.0),
        Some("not_authorized")
    );
    go(&mut devs, 0, out());
    assert!(communities(&devs[1]).is_empty());
    assert!(!part_of(&devs[1], &conv).unwrap().member);
    assert!(other(&devs[0]).removed);
    ask_to_join(&mut devs, 1, &conv);
    assert!(communities(&devs[1]).is_empty());
    go(
        &mut devs,
        0,
        GroupIntent::CommunityAddBack {
            space_id: space.clone(),
            account: person.account.clone(),
        },
    );
    assert_eq!(communities(&devs[1]).len(), 1);
    assert!(!other(&devs[0]).removed);
}

fn refused(devs: &mut [Dev], i: usize, intent: GroupIntent) -> Option<&'static str> {
    let d = &mut devs[i];
    d.app.group_do(ctx!(d), intent).err().map(|e| e.0)
}

/// Two intents made before either reaches the other.
fn at_once(devs: &mut [Dev], a: (usize, GroupIntent), b: (usize, GroupIntent)) {
    let mut sent = Vec::new();
    for (i, intent) in [a, b] {
        let d = &mut devs[i];
        sent.push((i, d.app.group_do(ctx!(d), intent).unwrap()));
    }
    for (i, rep) in sent {
        pump(devs, i, rep);
    }
}

/// A's community with B in it, and B made an admin; returns its id, A's account and B's.
fn two_admins(devs: &mut [Dev], conv: &[u8]) -> (String, String, String) {
    let space = community_with(devs, conv, false);
    ask_to_join(devs, 1, conv);
    let a = om_core::crypto::hex(&devs[0].account);
    let b = om_core::crypto::hex(&devs[1].account);
    go(
        devs,
        0,
        GroupIntent::CommunityMakeAdmin {
            space_id: space.clone(),
            account: b.clone(),
        },
    );
    (space, a, b)
}

#[test]
fn a_second_admin_changes_the_community_and_the_first_can_step_down() {
    let (mut devs, conv) = room();
    let space = community_with(&mut devs, &conv, false);
    ask_to_join(&mut devs, 1, &conv);
    let a = om_core::crypto::hex(&devs[0].account);
    let b = om_core::crypto::hex(&devs[1].account);
    let make = |account: &str| GroupIntent::CommunityMakeAdmin {
        space_id: space.clone(),
        account: account.into(),
    };
    let drop_admin = |account: &str| GroupIntent::CommunityDropAdmin {
        space_id: space.clone(),
        account: account.into(),
    };
    // a member makes nobody an admin, and the only admin cannot step down
    assert_eq!(refused(&mut devs, 1, make(&b)), Some("not_authorized"));
    assert_eq!(
        refused(&mut devs, 0, drop_admin(&a)),
        Some("community_last_admin")
    );
    go(&mut devs, 0, make(&b));
    for (i, d) in devs.iter().take(3).enumerate() {
        assert!(communities(d)[0].mine, "device {i}");
    }
    // one made later takes no longer-standing admin out
    assert_eq!(
        refused(&mut devs, 1, drop_admin(&a)),
        Some("community_senior_admin")
    );
    assert_eq!(
        refused(
            &mut devs,
            1,
            GroupIntent::CommunityRemoveMember {
                space_id: space.clone(),
                account: a.clone(),
            }
        ),
        Some("community_senior_admin")
    );
    go(&mut devs, 0, drop_admin(&a));
    assert!(!communities(&devs[0])[0].mine);
    // B renames it, and the one who made it is now a member who learns of it
    go(
        &mut devs,
        1,
        GroupIntent::CommunityRename {
            space_id: space.clone(),
            name: "Our street".into(),
        },
    );
    for (i, d) in devs.iter().take(3).enumerate() {
        assert_eq!(communities(d)[0].name, "Our street", "device {i}");
    }
    assert_eq!(refused(&mut devs, 0, make(&a)), Some("not_authorized"));
    // being a community admin gives nothing in the group
    assert_eq!(
        refused(
            &mut devs,
            1,
            GroupIntent::CommunityAdd {
                space_id: space.clone(),
                conversation_id: conv.clone(),
                announcements: true,
            }
        ),
        Some("not_authorized")
    );
}

#[test]
fn two_admins_changing_it_at_once_hold_it_until_one_picks() {
    let (mut devs, conv) = room();
    let (space, _, _) = two_admins(&mut devs, &conv);
    let rename = |name: &str| GroupIntent::CommunityRename {
        space_id: space.clone(),
        name: name.into(),
    };
    at_once(&mut devs, (0, rename("North")), (1, rename("South")));
    let seen = communities(&devs[0])[0].clone();
    assert!(seen.on_hold);
    assert_eq!(seen.choices.len(), 2);
    for (i, d) in devs.iter().take(3).enumerate() {
        let v = &communities(d)[0];
        assert!(v.on_hold, "device {i}");
        assert_eq!(v.name, seen.name, "device {i}");
    }
    assert_eq!(
        refused(&mut devs, 0, rename("Again")),
        Some("community_on_hold")
    );
    // taking away still works, and does not end the hold
    go(
        &mut devs,
        0,
        GroupIntent::CommunityRemove {
            space_id: space.clone(),
            conversation_id: conv.clone(),
        },
    );
    for (i, d) in devs.iter().take(3).enumerate() {
        let v = &communities(d)[0];
        assert!(v.on_hold && v.groups.is_empty(), "device {i}");
    }
    let south = communities(&devs[1])[0]
        .choices
        .iter()
        .find(|c| c.name == "South")
        .unwrap()
        .id
        .clone();
    go(
        &mut devs,
        0,
        GroupIntent::CommunityResolve {
            space_id: space.clone(),
            keep: south,
        },
    );
    for (i, d) in devs.iter().take(3).enumerate() {
        let v = &communities(d)[0];
        assert!(!v.on_hold && v.mine, "device {i}");
        assert_eq!(v.name, "South", "device {i}");
        // what was removed stays removed
        assert!(v.groups.is_empty(), "device {i}");
    }
}

#[test]
fn a_request_to_join_waits_while_the_community_is_on_hold() {
    let (mut devs, conv) = room();
    let (space, _, _) = two_admins(&mut devs, &conv);
    let rename = |name: &str| GroupIntent::CommunityRename {
        space_id: space.clone(),
        name: name.into(),
    };
    at_once(&mut devs, (0, rename("North")), (1, rename("South")));
    ask_to_join(&mut devs, 3, &conv);
    assert!(communities(&devs[3]).is_empty());
    let keep = communities(&devs[0])[0].choices[0].id.clone();
    go(
        &mut devs,
        0,
        GroupIntent::CommunityResolve {
            space_id: space,
            keep,
        },
    );
    assert_eq!(communities(&devs[3]).len(), 1);
}

#[test]
fn an_admin_who_was_removed_adds_nothing() {
    let (mut devs, conv) = room();
    let (space, _, b) = two_admins(&mut devs, &conv);
    at_once(
        &mut devs,
        (
            0,
            GroupIntent::CommunityDropAdmin {
                space_id: space.clone(),
                account: b.clone(),
            },
        ),
        (
            1,
            GroupIntent::CommunityRename {
                space_id: space.clone(),
                name: "Mine".into(),
            },
        ),
    );
    for (i, d) in devs.iter().take(3).enumerate() {
        let v = &communities(d)[0];
        assert!(!v.on_hold, "device {i}");
        assert_eq!(v.name, "Neighbours", "device {i}");
        assert_eq!(v.mine, i == 0, "device {i}");
    }
}

/// Make `devs[who]` a moderator of `topic`, or no longer one.
fn moderator(devs: &mut [Dev], conv: &[u8], topic: &str, who: usize, on: bool) {
    let setting = moderator_setting(&devs[who], topic, on);
    set_room(devs, 0, conv, setting, false);
}

fn moderator_setting(d: &Dev, topic: &str, on: bool) -> Setting {
    Setting::TopicModerator {
        topic: topic.into(),
        account: om_core::crypto::hex(&d.account),
        on,
    }
}

#[test]
fn a_topics_moderator_runs_that_topic_and_nothing_else() {
    let (mut devs, conv) = room();
    for title in ["Plans", "Photos"] {
        go(
            &mut devs,
            0,
            GroupIntent::CreateTopic {
                conversation_id: conv.clone(),
                title: title.into(),
            },
        );
    }
    let ids: Vec<String> = topics(&devs[0], &conv).into_iter().map(|t| t.id).collect();
    let (plans, photos) = (ids[0].clone(), ids[1].clone());
    let send = |devs: &mut [Dev], conv: &[u8], topic: &str, text: &str| {
        go(
            devs,
            3,
            GroupIntent::SendInTopic {
                conversation_id: conv.to_vec(),
                topic_id: topic.into(),
                text: text.into(),
                reply_to: None,
                mentions: vec![],
            },
        );
        msgs(&devs[3], conv).last().unwrap().id.clone()
    };
    let in_plans = send(&mut devs, &conv, &plans, "one");
    let in_photos = send(&mut devs, &conv, &photos, "two");
    let loose = say(&mut devs, 3, &conv, "three", None);
    let redact = |devs: &mut [Dev], conv: &[u8], id: &str| {
        try_do(
            devs,
            1,
            GroupIntent::Redact {
                conversation_id: conv.to_vec(),
                message_id: id.into(),
            },
        )
    };
    let gone = |devs: &[Dev], conv: &[u8], id: &str| {
        devs.iter()
            .all(|d| msgs(d, conv).iter().any(|m| m.id == id && m.redacted))
    };
    assert!(redact(&mut devs, &conv, &in_plans).is_err());
    // nobody without the right to hand out both rights appoints
    let asked = moderator_setting(&devs[1], &plans, true);
    assert!(
        try_do(
            &mut devs,
            1,
            GroupIntent::RoomSetting {
                conversation_id: conv.clone(),
                setting: asked,
                confirmed: false,
            }
        )
        .is_err()
    );
    let appoints = |d: &Dev| match d.app.group_query_as(
        &d.account,
        GroupQuery::Group {
            conversation_id: conv.clone(),
        },
    ) {
        Ok(GroupView::Group(g)) => g.can_appoint_moderators,
        _ => unreachable!(),
    };
    assert!(appoints(&devs[0]) && !appoints(&devs[1]));
    moderator(&mut devs, &conv, &plans, 1, true);
    let account = om_core::crypto::hex(&devs[1].account);
    for d in &devs {
        assert_eq!(topics(d, &conv)[0].moderators, vec![account.clone()]);
        assert!(topics(d, &conv)[1].moderators.is_empty());
    }
    let seen = topics_as(&devs[1], &conv);
    assert!(seen[0].can_manage && seen[0].moderating);
    assert!(!seen[1].can_manage && !seen[1].moderating);
    let Ok(GroupView::Messages(mine)) = devs[1].app.group_query_as(
        &devs[1].account,
        GroupQuery::Messages {
            conversation_id: conv.clone(),
        },
    ) else {
        unreachable!()
    };
    let marked: Vec<bool> = mine
        .iter()
        .filter(|m| m.moderated_here)
        .map(|m| m.id == in_plans)
        .collect();
    assert_eq!(marked, vec![true]);

    go(
        &mut devs,
        1,
        GroupIntent::RenameTopic {
            conversation_id: conv.clone(),
            topic_id: plans.clone(),
            title: "Plans for May".into(),
        },
    );
    for d in &devs {
        assert_eq!(topics(d, &conv)[0].title, "Plans for May");
    }
    assert!(
        try_do(
            &mut devs,
            1,
            GroupIntent::RenameTopic {
                conversation_id: conv.clone(),
                topic_id: photos.clone(),
                title: "Mine".into(),
            }
        )
        .is_err()
    );
    // another topic and the rest of the group stay closed, and moving a message in gives no hold on it
    assert!(redact(&mut devs, &conv, &in_photos).is_err());
    assert!(redact(&mut devs, &conv, &loose).is_err());
    go(
        &mut devs,
        0,
        GroupIntent::MoveToTopic {
            conversation_id: conv.clone(),
            message_id: loose.clone(),
            topic_id: Some(plans.clone()),
        },
    );
    assert!(redact(&mut devs, &conv, &loose).is_err());
    // what was sent into the topic stays theirs wherever it is moved
    go(
        &mut devs,
        1,
        GroupIntent::MoveToTopic {
            conversation_id: conv.clone(),
            message_id: in_plans.clone(),
            topic_id: Some(photos.clone()),
        },
    );
    for d in &devs {
        let m = msgs(d, &conv);
        let moved = m.iter().find(|m| m.id == in_plans).unwrap();
        assert_eq!(moved.topic.as_deref(), Some(photos.as_str()));
    }
    redact(&mut devs, &conv, &in_plans).unwrap();
    assert!(gone(&devs, &conv, &in_plans));

    // taken back: nothing of it is left
    let later = send(&mut devs, &conv, &plans, "four");
    moderator(&mut devs, &conv, &plans, 1, false);
    for d in &devs {
        assert!(topics(d, &conv)[0].moderators.is_empty());
    }
    assert!(redact(&mut devs, &conv, &later).is_err());

    // and it goes with the membership
    moderator(&mut devs, &conv, &plans, 1, true);
    let account = devs[1].account.clone();
    go(
        &mut devs,
        0,
        GroupIntent::Remove {
            conversation_id: conv.clone(),
            account,
        },
    );
    let id = commit_id(&devs[0]);
    go(
        &mut devs,
        0,
        GroupIntent::CommitPublished {
            intent_id: id.clone(),
        },
    );
    go(&mut devs, 0, GroupIntent::CommitAccepted { intent_id: id });
    assert!(topics(&devs[0], &conv)[0].moderators.is_empty());
}

#[test]
fn a_topic_moderator_goes_when_whoever_appointed_them_can_no_longer_appoint() {
    let (mut devs, conv) = room();
    go(
        &mut devs,
        0,
        GroupIntent::CreateTopic {
            conversation_id: conv.clone(),
            title: "Plans".into(),
        },
    );
    let plans = topics(&devs[0], &conv)[0].id.clone();
    let [b, c] = [1, 2].map(|i: usize| om_core::crypto::hex(&devs[i].account));
    let admin = |admin| {
        let account = b.clone();
        room_set(&conv, Setting::Admin { account, admin })
    };
    run(&mut devs, 0, admin(true)).unwrap();
    let appoint = moderator_setting(&devs[2], &plans, true);
    run(&mut devs, 1, room_set(&conv, appoint)).unwrap();
    for d in &devs {
        assert_eq!(topics(d, &conv)[0].moderators, vec![c.clone()]);
    }
    // ADR-0122 rule 2: the grant's basis goes, and it goes with it on every device, for good
    run(&mut devs, 0, admin(false)).unwrap();
    for d in &devs {
        assert!(topics(d, &conv)[0].moderators.is_empty());
    }
    run(&mut devs, 0, admin(true)).unwrap();
    assert!(topics(&devs[0], &conv)[0].moderators.is_empty());
}
