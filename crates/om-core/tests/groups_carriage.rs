// SPDX-License-Identifier: MPL-2.0
//! Group carriage, Package 2a (ADR-0189 sections 1.1 to 1.3): the relationship lane (kinds 15 to 17), per-Room routes,
//! `GroupTransportFrame`s over sealed delivery and the semantic negatives, with two real Cores. The engine is the
//! test-only fake by default and stock OpenMLS with `--features groups-openmls`.
//!
//! The host's deposit and polling of a per-Room mailbox is Package 3: here a `Sealed.wrapper` is handed to the other
//! Core directly, exactly the bytes the host would deposit.

use flate2::read::GzDecoder;
use om_codec::cbor::unhex;
use om_core::api::*;
use om_core::crypto::cbor::{self, V};
use om_core::crypto::delivery::KeyMaterial;
use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;
use om_core::crypto::sig::{
    DeviceSigner, ROLE_CONTROLLER, ROLE_DEVICE, ds_sig, envelope, signature_entry,
};
use om_core::crypto::{PROFILE_V1, hex};
use om_core::events::{self, Hlc};
use om_core::groups::GroupError;
use om_core::groups::carriage::*;
use om_core::groups::flow::*;
use om_core::host::Step;
use om_core::route::RelayEntry;
use om_core::runtime::{LoopbackNetwork, Runtime, settle_all};
use std::io::Read;

// ------------------------------------------------------------------------------------------------ pure pieces

fn vectors() -> Vec<serde_json::Value> {
    let p = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../verification/vectors/group-transport-vectors.json.gz");
    let mut s = String::new();
    GzDecoder::new(&std::fs::read(p).unwrap()[..])
        .read_to_string(&mut s)
        .unwrap();
    serde_json::from_str::<serde_json::Value>(&s).unwrap()["vectors"]
        .as_array()
        .unwrap()
        .clone()
}

fn vec_bytes(v: &serde_json::Value) -> Vec<u8> {
    use serde_json::Value as J;
    match &v["hex"] {
        J::String(s) => unhex(s),
        J::Array(parts) => parts
            .iter()
            .flat_map(|p| match p {
                J::String(s) => unhex(s),
                J::Object(o) => {
                    vec![unhex(o["fill"].as_str().unwrap())[0]; o["len"].as_u64().unwrap() as usize]
                }
                _ => panic!(),
            })
            .collect(),
        _ => panic!(),
    }
}

fn frame_vector(id: &str) -> Vec<u8> {
    vec_bytes(
        vectors()
            .iter()
            .find(|v| v["id"] == id)
            .unwrap_or_else(|| panic!("{id}")),
    )
}

/// Rewrite a frame: `f` gets (kind, inner body bytes) and returns the new pair.
fn reframe(frame: &[u8], f: impl FnOnce(u64, Vec<u8>) -> (u64, Vec<u8>)) -> Vec<u8> {
    let v = cbor::decode(frame).unwrap();
    let (k, b) = f(
        v.get(2).unwrap().u().unwrap(),
        v.get(3).unwrap().b().unwrap().to_vec(),
    );
    cbor::encode(&V::M(vec![
        (0, V::U(33)),
        (1, V::U(1)),
        (2, V::U(k)),
        (3, V::B(b)),
    ]))
}

#[test]
fn every_wire_valid_frame_fixture_decodes_and_every_wire_negative_is_dropped() {
    let mut seen = 0;
    for v in vectors() {
        let id = v["id"].as_str().unwrap();
        if !id.starts_with("GroupTransportFrame/") {
            continue;
        }
        let bytes = vec_bytes(&v);
        let got = decode_frame(&bytes);
        if v["expect"] == "accept" {
            let body = got.unwrap_or_else(|e| panic!("{id}: {e}"));
            // a frame the codec accepted re-encodes to the same frame (the extension fixture carries a key-23 map
            // that Core does not keep)
            if !id.contains("extension") {
                assert_eq!(
                    encode_frame(&body).as_deref().ok(),
                    Some(&bytes[..]),
                    "{id}"
                );
            }
        } else {
            assert!(got.is_err(), "{id} must be dropped");
        }
        seen += 1;
    }
    assert!(seen >= 38, "{seen}");
}

#[test]
fn the_inner_body_is_decoded_strictly_and_must_match_the_frame_kind() {
    let welcome = frame_vector("GroupTransportFrame/welcome");
    // kind mismatch: a Welcome body in a commit frame (and in every other kind)
    for k in [
        FK_COMMIT,
        FK_RECOVERY,
        FK_LEAVE_REQUEST,
        FK_ADMIT_REQUEST,
        FK_ROUTE_UPDATE,
    ] {
        let f = reframe(&welcome, |_, b| (k, b));
        assert_eq!(
            decode_frame(&f).unwrap_err().0,
            "frame_body_invalid",
            "kind {k}"
        );
    }
    // an unknown field inside the body
    let f = reframe(&welcome, |k, b| {
        let mut m = match cbor::decode(&b).unwrap() {
            V::M(m) => m,
            _ => unreachable!(),
        };
        m.push((9, V::U(1)));
        (k, cbor::encode(&V::M(m)))
    });
    assert_eq!(decode_frame(&f).unwrap_err().0, "frame_body_invalid");
    // a body that is not canonical (trailing byte), and one that is not CBOR at all
    let f = reframe(&welcome, |k, mut b| {
        b.push(0);
        (k, b)
    });
    assert_eq!(decode_frame(&f).unwrap_err().0, "frame_body_invalid");
    let f = reframe(&welcome, |k, _| (k, vec![0xff, 0x01]));
    assert_eq!(decode_frame(&f).unwrap_err().0, "frame_body_invalid");
    // an empty MLS part is wire-valid and never accepted (Q4)
    let f = reframe(&frame_vector("GroupTransportFrame/commit"), |k, b| {
        let mut m = match cbor::decode(&b).unwrap() {
            V::M(m) => m,
            _ => unreachable!(),
        };
        for e in m.iter_mut() {
            if e.0 == 2 {
                e.1 = V::B(vec![]);
            }
        }
        (k, cbor::encode(&V::M(m)))
    });
    assert_eq!(decode_frame(&f).unwrap_err().0, "empty_mls_object");
    // an empty application ciphertext
    let f = reframe(&frame_vector("GroupTransportFrame/app"), |k, _| (k, vec![]));
    assert!(decode_frame(&f).is_err());
}

/// D93: an Add Commit may carry the signed head of each account its added devices belong to (optional key 4, the
/// Welcome's `group-account-head`). The fixture decodes to one head; empty, over 64, or the wrong shape is dropped as an
/// invalid body before any MLS or group state is read, and a Commit without the field decodes with none.
#[test]
fn a_commit_frame_carries_account_heads_strictly() {
    let with = frame_vector("GroupTransportFrame/commit-with-account-heads");
    match decode_frame(&with).unwrap() {
        FrameBody::Commit { heads, added, .. } => {
            assert_eq!(heads.len(), 1);
            assert_eq!(added.len(), 1);
        }
        _ => panic!("a Commit"),
    }
    match decode_frame(&frame_vector("GroupTransportFrame/commit")).unwrap() {
        FrameBody::Commit { heads, .. } => assert!(heads.is_empty()),
        _ => panic!("a Commit"),
    }
    let with_heads = |heads: V| {
        reframe(&with, |k, b| {
            let mut m = match cbor::decode(&b).unwrap() {
                V::M(m) => m,
                _ => unreachable!(),
            };
            for e in m.iter_mut() {
                if e.0 == 4 {
                    e.1 = heads.clone();
                }
            }
            (k, cbor::encode(&V::M(m)))
        })
    };
    let one = match cbor::decode(&with).unwrap().get(3).unwrap().b() {
        Ok(b) => match cbor::decode(b).unwrap().get(4).unwrap() {
            V::A(a) => a[0].clone(),
            _ => unreachable!(),
        },
        _ => unreachable!(),
    };
    assert!(decode_frame(&with_heads(V::A(vec![one.clone(); 64]))).is_ok());
    for bad in [
        V::A(vec![]),
        V::A(vec![one.clone(); 65]),
        one.clone(),
        V::A(vec![V::B(vec![1, 2, 3])]),
    ] {
        assert_eq!(
            decode_frame(&with_heads(bad)).unwrap_err().0,
            "frame_body_invalid"
        );
    }
}

struct Dev {
    signer: DeviceSigner,
    id: [u8; 16],
    rng: InsecureTestRng,
}
fn dev(tag: u8) -> Dev {
    let mut rng = InsecureTestRng::from_label(&[b'c', tag]);
    Dev {
        signer: DeviceSigner::generate(&mut rng),
        id: [tag; 16],
        rng,
    }
}
const NOW: u64 = 1_800_000_000;

fn record(d: &mut Dev, expires: u64) -> RouteRecord {
    let entry = RelayEntry::new("https://home.example/relay", &[7u8; 32], expires).unwrap();
    let (_seed, km) = om_core::crypto::delivery::new_key(entry.binding(), expires, &mut d.rng);
    RouteRecord {
        device_id: d.id,
        delivery: km,
        relays: vec![entry],
    }
}

#[test]
fn a_route_record_verifies_only_with_role_device_for_its_own_device_and_while_fresh() {
    let mut a = dev(1);
    let r = record(&mut a, NOW + 1000);
    let signed = r.sign(&a.signer, [1; 32]).unwrap();
    let pk = a.signer.public();
    assert_eq!(RouteRecord::open(&signed, &a.id, &pk, NOW).unwrap(), r);
    // role controller (same key, same body): refused
    let body = r.body();
    let s = a.signer.sign_with(
        &ds_sig(LBL_ROUTE_SIG, PROFILE_V1, ROLE_CONTROLLER, &a.id, &body),
        [2; 32],
    );
    let bad = envelope(
        body.clone(),
        vec![signature_entry(&a.id, PROFILE_V1, ROLE_CONTROLLER, s)],
    );
    assert!(RouteRecord::open(&bad, &a.id, &pk, NOW).is_err());
    // another device's key
    let b = dev(2);
    assert_eq!(
        RouteRecord::open(&signed, &a.id, &b.signer.public(), NOW)
            .unwrap_err()
            .0,
        "route_bad_signature"
    );
    // a record that names another device than the one it was signed for and released as
    let other = RouteRecord {
        device_id: [9; 16],
        ..r.clone()
    };
    let body = other.body();
    let s = a.signer.sign_with(
        &ds_sig(LBL_ROUTE_SIG, PROFILE_V1, ROLE_DEVICE, &a.id, &body),
        [3; 32],
    );
    let forged = envelope(
        body,
        vec![signature_entry(&a.id, PROFILE_V1, ROLE_DEVICE, s)],
    );
    assert_eq!(
        RouteRecord::open(&forged, &a.id, &pk, NOW).unwrap_err().0,
        "route_for_another_device"
    );
    assert!(RouteRecord::open(&signed, &[9; 16], &pk, NOW).is_err());
    // stale
    assert_eq!(
        RouteRecord::open(&signed, &a.id, &pk, NOW + 1000 + 301)
            .unwrap_err()
            .0,
        "route_stale"
    );
    // a delivery key bound to another relay entry
    let mut wrong = r.clone();
    wrong.relays[0].capability = vec![8; 32];
    let signed = wrong.sign(&a.signer, [4; 32]).unwrap();
    assert_eq!(
        RouteRecord::open(&signed, &a.id, &pk, NOW).unwrap_err().0,
        "route_binding_mismatch"
    );
}

#[test]
fn a_frame_seals_to_a_route_opens_only_there_and_a_stale_route_is_never_sealed_to() {
    let mut a = dev(1);
    let mut s = dev(3);
    let entry = RelayEntry::new("https://home.example/relay", &[7u8; 32], NOW + 5000).unwrap();
    let (seed, km) = om_core::crypto::delivery::new_key(entry.binding(), NOW + 5000, &mut a.rng);
    let rec = RouteRecord {
        device_id: a.id,
        delivery: km.clone(),
        relays: vec![entry.clone()],
    };
    let frame = encode_frame(&FrameBody::App(vec![1, 2, 3])).unwrap();
    let (wrapper, used) = seal_frame(&frame, &rec, NOW, &mut s.rng).unwrap();
    assert_eq!(used, entry);
    assert_eq!(wrapper_key_id(&wrapper), Some(km.key_id));
    let opened = om_core::crypto::delivery::open(
        &wrapper,
        &seed,
        &km.key_id,
        &entry.relay_uri,
        &entry.capability,
        NOW,
    )
    .unwrap();
    assert_eq!(
        decode_frame(&opened.inner_envelope).unwrap(),
        FrameBody::App(vec![1, 2, 3])
    );
    // another route's key cannot open it
    let (seed2, km2) = om_core::crypto::delivery::new_key(entry.binding(), NOW + 5000, &mut a.rng);
    assert!(
        om_core::crypto::delivery::open(
            &wrapper,
            &seed2,
            &km2.key_id,
            &entry.relay_uri,
            &entry.capability,
            NOW
        )
        .is_err()
    );
    // a stale route is refused at seal time: the sender queues and refreshes, it never falls back
    assert_eq!(
        seal_frame(&frame, &rec, NOW + 6000, &mut s.rng)
            .unwrap_err()
            .0,
        "route_stale"
    );
    // over the bucket: refused with room_too_large before sealing
    assert_eq!(
        encode_frame(&FrameBody::App(vec![1; 131_001]))
            .unwrap_err()
            .0,
        "room_too_large"
    );
}

#[test]
fn lane_events_need_the_group_capability_and_an_accept_is_bounded() {
    let id = [5u8; 16];
    let ev = lane_event(
        [1; 16],
        [2; 32],
        [3; 32],
        [4; 16],
        Hlc {
            physical_ms: 1,
            logical: 0,
        },
        &LaneBody::Invite {
            invite_id: id,
            room_name: "Book club".into(),
            member_count: Some(2),
            group_profile: Some(3),
            offer: None,
        },
    )
    .unwrap();
    assert!(parse_lane_event(&ev).is_ok());
    // the same event without key 10 is rejected (Q3) and is invisible to a W0 decoder
    let h = events::Header {
        event_id: [1; 16],
        conversation_id: [2; 32],
        author_account: [3; 32],
        author_device: [4; 16],
        clock: Hlc {
            physical_ms: 1,
            logical: 0,
        },
        kind: KIND_INVITE,
        body: V::M(vec![(0, V::B(id.to_vec())), (1, V::T("x".into()))]),
    };
    assert_eq!(
        parse_lane_event(&h.encode()).unwrap_err().0,
        "capability_missing"
    );
    assert!(
        om_codec::Registry::load()
            .check("ConversationEvent", &ev, false)
            .is_err()
    );
    // another capability set
    let other = h.encode_full(None, Some(V::A(vec![V::T("om.other.v1".into())])));
    assert!(parse_lane_event(&other).is_err());
    // the Accept limit: 16 releases of 6 KiB exceed 65,536 bytes
    let rel = |n: u8| Release {
        device: [n; 16],
        key_package: vec![1; 5000],
        credential: vec![0; 10],
        route: vec![0; 10],
    };
    let big = LaneBody::Accept {
        invite_id: id,
        releases: (0..16).map(rel).collect(),
        head: vec![0; 10],
        consent: None,
    };
    assert!(
        lane_event(
            [1; 16],
            [2; 32],
            [3; 32],
            [4; 16],
            Hlc {
                physical_ms: 1,
                logical: 0
            },
            &big
        )
        .is_err()
    );
}

#[test]
fn route_replacement_retires_older_routes_and_returns_the_capabilities_to_revoke() {
    let mut rec = GroupCarriageRec::default();
    let mk = |k: u8, at: u64| MyRoute {
        key_id: hex(&[k; 16]),
        seed: hex(&[k; 32]).into(),
        mailbox: hex(&[k; 16]),
        entries: vec![RelayEntry::new("https://h.example", &[k; 32], at + 9999).unwrap()],
        record: String::new(),
        expires_at: at + 9999,
        minted_at: at,
        retired_at: None,
        grant_id: Some(hex(&[k; 16])),
        grant_expires_at: at + 9999,
    };
    rec.add_mine("room", mk(1, 10));
    rec.replace_owed.push("room".into());
    rec.add_mine("room", mk(2, 20));
    rec.retire_older("room", 20);
    assert!(rec.replace_owed.is_empty());
    assert_eq!(rec.mine["room"][0].retired_at, Some(20));
    assert_eq!(rec.mine["room"][1].retired_at, None);
    // inside the overlap the old route still receives; afterwards it is dropped and its capability is returned
    assert!(rec.expire_retired(20 + ROUTE_OVERLAP_S - 1).is_empty());
    let revoke = rec.expire_retired(20 + ROUTE_OVERLAP_S);
    assert_eq!(revoke.len(), 1);
    assert_eq!(revoke[0].id, hex(&[1; 16]));
    assert_eq!(rec.mine["room"].len(), 1);
    let stored = serde_json::to_string(&rec).unwrap();
    assert!(!stored.contains(&hex(&[1; 32])));
    let mut rec: GroupCarriageRec = serde_json::from_str(&stored).unwrap();
    rec.add_mine("room", mk(3, 20 + ROUTE_OVERLAP_S));
    assert_eq!(rec.expire_retired(20 + ROUTE_OVERLAP_S), revoke);
    rec.revoked(&revoke[0], 20 + ROUTE_OVERLAP_S);
    assert_eq!(rec.mine["room"].len(), 2);
    assert!(rec.expire_retired(20 + ROUTE_OVERLAP_S).is_empty());
}

// ------------------------------------------------------------------------------------------------ two Cores

struct Party {
    rt: Runtime,
    ctx: ProfileExecutionContext,
    rel: String,
}

fn create_profile(rt: &mut Runtime, id: &str, label: &str) -> ProfileExecutionContext {
    let ctx = rt.open(id);
    rt.dispatch(
        &ctx,
        "create-1",
        IntentBody::CreateIdentityProfile {
            label: label.into(),
        },
    );
    rt.flush_net(&ctx);
    ctx
}

fn connected() -> [Party; 2] {
    let net = LoopbackNetwork::default();
    let mut alice = Runtime::new("alice", &net);
    let mut bob = Runtime::new("bob", &net);
    let a = create_profile(&mut alice, "p-alice", "Alice");
    let b = create_profile(&mut bob, "p-bob", "Bob");
    alice.dispatch(&a, "inv-1", IntentBody::CreateInvite);
    alice.flush_net(&a);
    let invite: Option<InviteView> = alice.query(Query::GetInvite {
        ctx: a.clone(),
        operation_id: "inv-1".into(),
    });
    bob.dispatch(
        &b,
        "acc-1",
        IntentBody::AcceptInvitation {
            link: invite.unwrap().link,
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let intros: Vec<IntroductionRequest> = alice.query(Query::GetIntroductions { ctx: a.clone() });
    alice.dispatch(
        &a,
        "intro-1",
        IntentBody::AcceptIntroduction {
            request_id: intros[0].id.clone(),
        },
    );
    settle_all(&mut [(&mut alice, &a), (&mut bob, &b)]);
    let al: Vec<ConversationSummary> = alice.query(Query::GetConversationList { ctx: a.clone() });
    let bl: Vec<ConversationSummary> = bob.query(Query::GetConversationList { ctx: b.clone() });
    [
        Party {
            rt: alice,
            ctx: a,
            rel: al[0].id.clone(),
        },
        Party {
            rt: bob,
            ctx: b,
            rel: bl[0].id.clone(),
        },
    ]
}

impl Party {
    fn dob(&mut self, intent: GroupIntent) -> Result<GroupReply, GroupError> {
        let (out, step): (_, Step) = self.rt.core.group_do(&self.ctx, intent).unwrap();
        assert!(self.rt.settle(&step));
        let mut rep = out?;
        for r in self.settle_commits() {
            rep.events.extend(r.events);
            rep.out.extend(r.out);
        }
        Ok(rep)
    }
    /// What the host driver does after every durable step: let Core accept its own Commits (G10, ADR-0189 section 2).
    /// There is no report of acceptance and no relay acknowledgement in this loop.
    fn settle_commits(&mut self) -> Vec<GroupReply> {
        let mut all = vec![];
        loop {
            let (r, step) = self.rt.core.group_settle(&self.ctx).unwrap();
            assert!(self.rt.settle(&step));
            let r = r.unwrap();
            if r.is_empty() {
                return all;
            }
            all.extend(r);
        }
    }
    fn state(&self) -> serde_json::Value {
        self.rt.core.debug_app_state(&self.ctx).unwrap()
    }
    fn view(&self, q: GroupQuery) -> GroupView {
        self.rt.core.group_query(&self.ctx, q).unwrap().unwrap()
    }
    fn groups(&self) -> usize {
        match self.view(GroupQuery::Groups) {
            GroupView::Groups(g) => g.len(),
            _ => unreachable!(),
        }
    }
    /// Send the relationship-lane outbounds of `rep` (Invite, Accept, Decline) as kind 15 to 17 events.
    fn send_lane(&mut self, rep: &GroupReply) {
        for o in &rep.out {
            if let Target::Relationship(rel) = &o.to
                && matches!(
                    *o.wire,
                    GroupWire::Invite { .. } | GroupWire::Accept { .. } | GroupWire::Decline { .. }
                )
            {
                self.rt.supply_routes(4);
                let (r, step) = self
                    .rt
                    .core
                    .group_lane_send(&self.ctx, rel, &o.wire)
                    .unwrap();
                r.unwrap();
                assert!(self.rt.settle(&step));
            }
        }
    }
    fn pump_lane(&mut self) -> Vec<GroupReply> {
        let (out, step) = self.rt.core.group_lane_pump(&self.ctx).unwrap();
        assert!(self.rt.settle(&step));
        let mut all: Vec<GroupReply> = out.into_iter().map(|(_, r)| r.unwrap()).collect();
        all.extend(self.settle_commits());
        all
    }
    fn seal(&mut self, o: &Outbound) -> Result<Vec<Sealed>, GroupError> {
        self.rt.supply_routes(4);
        let (r, step) = self.rt.core.group_frame_send(&self.ctx, o).unwrap();
        assert!(self.rt.settle(&step));
        r
    }
    fn open(&mut self, wrapper: &[u8]) -> Result<GroupReply, GroupError> {
        let (r, step) = self
            .rt
            .core
            .group_frame_receive(&self.ctx, wrapper)
            .unwrap();
        assert!(self.rt.settle(&step));
        r
    }
}

fn deliver(p: &mut [Party; 2]) {
    let [a, b] = p;
    settle_all(&mut [(&mut a.rt, &a.ctx), (&mut b.rt, &b.ctx)]);
}

fn events(reps: &[GroupReply]) -> Vec<GroupEvent> {
    reps.iter().flat_map(|r| r.events.clone()).collect()
}

/// Alice creates and invites Bob; the Invite travels as a kind 15 event.
fn invited() -> ([Party; 2], String) {
    invite_from(connected())
}

fn invite_from(mut p: [Party; 2]) -> ([Party; 2], String) {
    let rel = p[0].rel.clone();
    let rep = p[0]
        .dob(GroupIntent::Create {
            name: "Book club".into(),
            relationship_ids: vec![rel],
        })
        .unwrap();
    p[0].send_lane(&rep);
    deliver(&mut p);
    let reps = p[1].pump_lane();
    let id = events(&reps)
        .into_iter()
        .find_map(|e| match e {
            GroupEvent::InviteReceived { invite_id } => Some(invite_id),
            _ => None,
        })
        .expect("Bob got the invitation over the 1:1");
    (p, id)
}

/// A device that has not loaded the group engine (the base module) never loses an Invite: it is verified, kept in the
/// persisted AppState lane queue, shows nowhere and joins nothing, and the group flow sees it only when the lane is pumped.
#[test]
fn an_invite_before_the_group_module_is_held_durably_and_never_applied() {
    let mut p = connected();
    let rel = p[0].rel.clone();
    let rep = p[0]
        .dob(GroupIntent::Create {
            name: "Book club".into(),
            relationship_ids: vec![rel],
        })
        .unwrap();
    p[0].send_lane(&rep);
    deliver(&mut p);
    // Not pumped yet: the held Invite is in the persisted state, and nothing group-related exists for Bob.
    let held = p[1].state()["groupCarriage"]["laneIn"].clone();
    assert_eq!(held.as_array().map(Vec::len), Some(1), "the Invite is held");
    assert_eq!(p[1].groups(), 0);
    match p[1].view(GroupQuery::Invites) {
        GroupView::Invites(i) => assert!(i.is_empty(), "held, not accepted and not listed"),
        _ => unreachable!(),
    }
    // Pumping later turns it into a pending invitation, still not accepted.
    let reps = p[1].pump_lane();
    assert!(
        events(&reps)
            .iter()
            .any(|e| matches!(e, GroupEvent::InviteReceived { .. }))
    );
    assert_eq!(p[1].groups(), 0, "no auto-accept");
    assert!(
        p[1].state()["groupCarriage"]["laneIn"]
            .as_array()
            .is_some_and(Vec::is_empty)
    );
}

/// The held Invite can be listed without the group engine: who sent it, the Room name and when it arrived; nothing secret.
#[test]
fn a_held_invitation_is_listed_without_the_group_engine() {
    let mut p = connected();
    let rel = p[0].rel.clone();
    let rep = p[0]
        .dob(GroupIntent::Create {
            name: "Book club".into(),
            relationship_ids: vec![rel],
        })
        .unwrap();
    p[0].send_lane(&rep);
    deliver(&mut p);
    let h = p[1].rt.core.group_held_invitations(&p[1].ctx).unwrap();
    assert_eq!(h.invitations.len(), 1);
    assert_eq!(
        h.invitations[0].relationship_id, p[1].rel,
        "the 1:1 it came over"
    );
    assert_eq!(h.invitations[0].group_name, "Book club");
    assert!(h.invitations[0].received_s > 0, "local receipt time");
    assert!(h.overflow.is_empty());
    // Listing changes nothing: still held, nothing joined.
    assert_eq!(
        p[1].state()["groupCarriage"]["laneIn"]
            .as_array()
            .map(Vec::len),
        Some(1)
    );
    assert_eq!(p[1].groups(), 0);
    // After the lane is pumped (the module is loaded) it is an ordinary pending invitation and no longer "held".
    p[1].pump_lane();
    assert!(
        p[1].rt
            .core
            .group_held_invitations(&p[1].ctx)
            .unwrap()
            .invitations
            .is_empty()
    );
}

/// A full queue is never a silent drop: the loss is counted, shown through the query, survives until acknowledged, and what was
/// already held is kept untouched.
#[test]
fn a_full_lane_counts_what_it_could_not_keep_and_keeps_what_it_has() {
    let mut p = connected();
    let rel = p[0].rel.clone();
    let extra = 3;
    for i in 0..(MAX_LANE_PER_RELATIONSHIP + extra) {
        let rep = p[0]
            .dob(GroupIntent::Create {
                name: format!("Room {i}"),
                relationship_ids: vec![rel.clone()],
            })
            .unwrap();
        p[0].send_lane(&rep);
    }
    deliver(&mut p);
    let h = p[1].rt.core.group_held_invitations(&p[1].ctx).unwrap();
    assert_eq!(
        h.invitations.len(),
        MAX_LANE_PER_RELATIONSHIP,
        "the first ones are kept, in order"
    );
    assert_eq!(h.invitations[0].group_name, "Room 0");
    assert_eq!(
        h.overflow.invites, extra as u32,
        "the rest are counted, not lost without a trace"
    );
    assert_eq!(h.overflow.replies, 0);
    // It is persisted, and clearing it is the person's own act (it survives a pump).
    assert_eq!(
        p[1].state()["groupCarriage"]["laneOverflow"]["invites"],
        extra
    );
    p[1].pump_lane();
    let h = p[1].rt.core.group_held_invitations(&p[1].ctx).unwrap();
    assert!(h.invitations.is_empty());
    assert_eq!(h.overflow.invites, extra as u32);
    let step = p[1].rt.core.group_lane_overflow_ack(&p[1].ctx).unwrap();
    assert!(p[1].rt.settle(&step));
    assert!(
        p[1].rt
            .core
            .group_held_invitations(&p[1].ctx)
            .unwrap()
            .overflow
            .is_empty()
    );
}

/// Bob accepts: the Accept (kind 16) carries his release, credential, per-Room route and his head; Alice prepares the Add.
fn accepted() -> ([Party; 2], String, String) {
    accept(invited())
}

fn accept((mut p, id): ([Party; 2], String)) -> ([Party; 2], String, String) {
    let rep = p[1]
        .dob(GroupIntent::Accept {
            invite_id: id.clone(),
            siblings: vec![],
        })
        .unwrap();
    p[1].send_lane(&rep);
    deliver(&mut p);
    let reps = p[0].pump_lane();
    let intent = events(&reps)
        .into_iter()
        .find_map(|e| match e {
            GroupEvent::CommitPrepared { intent_id } => Some(intent_id),
            _ => None,
        })
        .expect("Alice prepared the Add from the Accept");
    (p, id, intent)
}

/// Alice's Core accepted its own Add by itself (G10): its Welcome is in the Core outbox, after the Commit.
fn welcomed() -> ([Party; 2], String, Vec<Sealed>) {
    let (mut p, id, _intent) = accepted();
    let w = p[0]
        .rt
        .core
        .group_outbox(&p[0].ctx)
        .unwrap()
        .into_iter()
        .find(|o| matches!(*o.wire, GroupWire::Welcome { .. }))
        .expect("a Welcome")
        .to_outbound()
        .unwrap();
    assert!(matches!(w.to, Target::Relationship(_)));
    let sealed = p[0].seal(&w).unwrap();
    (p, id, sealed)
}

fn conv_of(p: &Party) -> Vec<u8> {
    match p.view(GroupQuery::Groups) {
        GroupView::Groups(g) => unhex(&g[0].conversation_id),
        _ => unreachable!(),
    }
}

/// The parts of a profile's state that the group layer owns (what a drop must leave untouched).
fn group_part(p: &Party) -> serde_json::Value {
    let st = p.state();
    serde_json::json!([
        st["groups"],
        st["groupInvites"],
        st["groupDevices"],
        st["groupCarriage"],
        st["groupJournal"],
        st["groupMsgs"],
        st["groupMlsIds"],
        st["groupCrypto"]
    ])
}

#[test]
fn easy_path_invite_accept_welcome_over_the_lane_and_a_per_room_route() {
    let ([mut a, mut b], _id, sealed) = welcomed();
    // the invitation never showed up as a chat message, on either side
    for x in [&a, &b] {
        let tl: ConversationView = x.rt.query(Query::GetConversationView {
            ctx: x.ctx.clone(),
            conversation_id: x.rel.clone(),
        });
        assert!(tl.timeline.is_empty(), "{:?}", tl.timeline);
    }
    // exactly one frame, to Bob's one device, and it is an opaque sealed envelope (type 23)
    assert_eq!(sealed.len(), 1);
    assert_eq!(
        cbor::decode(&sealed[0].wrapper)
            .unwrap()
            .get(0)
            .unwrap()
            .u()
            .unwrap(),
        23
    );
    assert_eq!(b.groups(), 0);
    let rep = b.open(&sealed[0].wrapper).unwrap();
    assert!(
        rep.events
            .iter()
            .any(|e| matches!(e, GroupEvent::Joined { .. })),
        "{:?}",
        rep.events
    );
    assert_eq!(b.groups(), 1);
    // Bob's route for the invite is now the Room's, and he holds Alice's
    let st = b.state();
    let c = &st["groupCarriage"];
    let mine = c["mine"].as_object().unwrap();
    assert_eq!(mine.len(), 1);
    assert!(!mine.keys().next().unwrap().starts_with("invite:"));
    assert_eq!(
        c["peers"]
            .as_object()
            .unwrap()
            .values()
            .next()
            .unwrap()
            .as_object()
            .unwrap()
            .len(),
        1
    );
    // an application message travels as a frame to Bob's per-Room route and decrypts
    let conv = conv_of(&a);
    let rep = a
        .dob(GroupIntent::SendText {
            conversation_id: conv.clone(),
            text: "hello".into(),
        })
        .unwrap();
    let app = rep
        .out
        .iter()
        .find(|o| matches!(*o.wire, GroupWire::App { .. }))
        .unwrap()
        .clone();
    let sealed = a.seal(&app).unwrap();
    b.open(&sealed[0].wrapper).unwrap();
    let message = match b.view(GroupQuery::Messages {
        conversation_id: conv.clone(),
    }) {
        GroupView::Messages(m) => {
            assert_eq!(
                m.iter().map(|x| x.text.clone()).collect::<Vec<_>>(),
                vec!["hello"]
            );
            m[0].clone()
        }
        _ => unreachable!(),
    };
    // A report of a group message names who sent it (ADR-0436); it is read, and sends nothing.
    let report: serde_json::Value = b.rt.query(Query::GetEvidencePackage {
        ctx: b.ctx.clone(),
        conversation_id: hex(&conv),
        message_ids: vec![message.id.clone()],
        include_disappearing: false,
    });
    let items = report["package"]["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["payload"]["type"], "group");
    assert_eq!(items[0]["payload"]["name"], "Book club");
    assert_eq!(items[1]["payload"]["text"], "hello");
    assert_eq!(items[1]["payload"]["from_me"], false);
    assert_eq!(items[1]["payload"]["from_account"], message.sender_account);
    assert_eq!(items[1]["payload"]["from_device"], message.sender_device);
    assert_eq!(
        items[1]["verification_context"]["independently_verifiable"],
        false
    );
}

#[test]
fn a_decline_reaches_the_inviter_and_mints_no_route() {
    let (mut p, id) = invited();
    let rep = p[1].dob(GroupIntent::Decline { invite_id: id }).unwrap();
    p[1].send_lane(&rep);
    deliver(&mut p);
    let reps = p[0].pump_lane();
    assert!(
        events(&reps)
            .iter()
            .any(|e| matches!(e, GroupEvent::InviteDeclined { .. }))
    );
    assert!(
        p[1].state()["groupCarriage"]["mine"]
            .as_object()
            .unwrap()
            .is_empty()
    );
}

fn route_from_state(st: &serde_json::Value, room: &str) -> RouteRecord {
    let rec = unhex(
        st["groupCarriage"]["mine"][room][0]["record"]
            .as_str()
            .unwrap(),
    );
    let v = cbor::decode(&envelope_body(&rec).unwrap()).unwrap();
    RouteRecord {
        device_id: v.get(2).unwrap().b().unwrap().try_into().unwrap(),
        delivery: KeyMaterial::from_v(v.get(3).unwrap()).unwrap(),
        relays: v
            .get(4)
            .unwrap()
            .a()
            .unwrap()
            .iter()
            .map(|e| RelayEntry::from_v(e).unwrap())
            .collect(),
    }
}

/// Seal `frame` to the first per-Room route a profile holds, as a stranger who learned the route would.
fn seal_to_room(p: &Party, frame: &[u8], room: Option<&str>) -> Vec<u8> {
    let st = p.state();
    let room = room.map(str::to_string).unwrap_or_else(|| {
        st["groupCarriage"]["mine"]
            .as_object()
            .unwrap()
            .keys()
            .next()
            .unwrap()
            .clone()
    });
    let rec = route_from_state(&st, &room);
    let now = rec.delivery.expires_at - ROUTE_TTL_S;
    seal_frame(
        frame,
        &rec,
        now,
        &mut InsecureTestRng::from_label(b"stranger"),
    )
    .unwrap()
    .0
}

#[test]
fn a_welcome_without_an_accepted_invite_is_dropped_with_no_state_change() {
    // replay after joining: the route is now the Room's and the invite is Done
    let ([_a, mut b], _id, sealed) = welcomed();
    b.open(&sealed[0].wrapper).unwrap();
    let before = group_part(&b);
    assert!(b.open(&sealed[0].wrapper).is_err());
    assert_eq!(group_part(&b), before);

    // a (wire-valid) Welcome for another invite id arrives on the route minted for this invite
    let (mut p, _id, _intent) = accepted();
    let foreign = frame_vector("GroupTransportFrame/semantic-welcome-without-accepted-invite");
    let w = seal_to_room(&p[1], &foreign, None);
    let before = group_part(&p[1]);
    assert_eq!(p[1].open(&w).unwrap_err().0, "route_for_another_room");
    assert_eq!(group_part(&p[1]), before);
    assert_eq!(p[1].groups(), 0);
}

#[test]
fn an_accept_for_an_unknown_invite_id_is_dropped_with_no_state_change() {
    let (mut p, id) = invited();
    // Bob's Core builds a real Accept (his own release, route and head) but for an invite id Alice never issued
    let rep = p[1]
        .dob(GroupIntent::Accept {
            invite_id: id,
            siblings: vec![],
        })
        .unwrap();
    let releases = rep
        .out
        .iter()
        .find_map(|o| match &*o.wire {
            GroupWire::Accept { releases, .. } => Some(releases.clone()),
            _ => None,
        })
        .unwrap();
    let wire = GroupWire::Accept {
        invite_id: hex(&[0x66; 16]),
        releases,
        consent: None,
    };
    p[1].rt.supply_routes(4);
    let rel = p[1].rel.clone();
    let (r, step) = p[1]
        .rt
        .core
        .group_lane_send(&p[1].ctx, &rel, &wire)
        .unwrap();
    r.unwrap();
    assert!(p[1].rt.settle(&step));
    let before = group_part(&p[0]);
    deliver(&mut p);
    assert!(
        p[0].pump_lane().is_empty(),
        "nothing was queued for the flow"
    );
    assert_eq!(group_part(&p[0]), before);
}

#[test]
fn a_lane_event_without_the_capability_is_rejected_by_the_receiver() {
    let (mut p, _id) = invited();
    let st = p[0].state();
    let rel = &st["relationships"][&p[0].rel];
    let canon: [u8; 32] = unhex(rel["canonId"].as_str().unwrap()).try_into().unwrap();
    // Alice (an authenticated device of the conversation) sends Bob an invite with no `required_capabilities`
    let acct: [u8; 32] = unhex(
        st["relationships"][&p[0].rel]["peerAccountId"]
            .as_str()
            .unwrap(),
    )
    .try_into()
    .unwrap();
    let _ = acct;
    let bst = p[1].state();
    let my_acct: [u8; 32] = unhex(
        bst["relationships"][&p[1].rel]["peerAccountId"]
            .as_str()
            .unwrap(),
    )
    .try_into()
    .unwrap();
    let my_dev: [u8; 16] = unhex(
        bst["relationships"][&p[1].rel]["peerDeviceId"]
            .as_str()
            .unwrap(),
    )
    .try_into()
    .unwrap();
    let ev = events::Header {
        event_id: [0x21; 16],
        conversation_id: canon,
        author_account: my_acct,
        author_device: my_dev,
        clock: Hlc {
            physical_ms: 1,
            logical: 0,
        },
        kind: KIND_INVITE,
        body: V::M(vec![(0, V::B(vec![0x44; 16])), (1, V::T("No caps".into()))]),
    }
    .encode();
    #[cfg(feature = "test-loopback")]
    {
        let before = group_part(&p[1]);
        let step = p[0]
            .rt
            .core
            .debug_inject_payload(&p[0].ctx, &p[0].rel, &ev)
            .unwrap();
        assert!(p[0].rt.settle(&step));
        deliver(&mut p);
        assert!(p[1].pump_lane().is_empty());
        assert_eq!(group_part(&p[1]), before);
    }
    let _ = ev;
}

#[test]
fn a_commit_frame_from_a_non_roster_device_is_dropped_before_any_mls_state() {
    let ([mut a, mut b], _id, sealed) = welcomed();
    b.open(&sealed[0].wrapper).unwrap();
    // a wire-valid Commit frame whose binding and intent are signed by a device that is in nobody's roster
    let fx = frame_vector("GroupTransportFrame/semantic-commit-frame-non-roster-sender");
    let conv = hex(&conv_of(&a));
    let w = seal_to_room(&a, &fx, Some(&conv));
    let before = group_part(&a);
    let e = a.open(&w).unwrap_err();
    assert!(
        ["non_roster_sender", "added_evidence_unverifiable"].contains(&e.0),
        "{e:?}"
    );
    assert_eq!(group_part(&a), before);
    let _ = &mut b;
}

// ------------------------------------------------------------------------------------------------ large frames (ADR-0317)

/// A fixture Welcome body with its MLS Welcome replaced by `mls_bytes` of opaque bytes (this layer never reads them).
fn welcome_with(mls_bytes: usize) -> FrameBody {
    match decode_frame(&frame_vector("GroupTransportFrame/welcome")).unwrap() {
        FrameBody::Welcome {
            invite_id,
            state,
            routes,
            heads,
            ..
        } => FrameBody::Welcome {
            invite_id,
            welcome: vec![0x5a; mls_bytes],
            state,
            routes,
            heads,
            bots: None,
        },
        _ => unreachable!(),
    }
}

fn pointer(s: &LargeSealed) -> LargeRef {
    let first = &s.pieces[0];
    LargeRef {
        inner_kind: s.inner_kind,
        blob_id: first.blob_id,
        size: s.size,
        digest: first.digest,
        key: first.key,
        locations: vec!["https://home.example/v1/blobs/x".into()],
        read_cap: vec![7; 32],
        more: s.pieces[1..]
            .iter()
            .map(|p| LargePiece {
                blob_id: p.blob_id,
                size: p.size,
                digest: p.digest,
                key: p.key,
                locations: vec!["https://home.example/v1/blobs/y".into()],
                read_cap: vec![8; 32],
            })
            .collect(),
    }
}

/// Every piece's ciphertext, in order.
fn cts(s: &LargeSealed) -> Vec<&[u8]> {
    s.pieces.iter().map(|p| p.ciphertext.as_slice()).collect()
}

/// ADR-0314 step 1: a Welcome for 21 to 512 devices (about 6.05 KB per profile-3 leaf, synthetic MLS bytes) cannot be
/// one frame, goes once into a blob, and every device gets a pointer frame well inside the smallest bucket. The blob
/// opens to exactly the body that was sealed.
#[test]
fn a_welcome_for_up_to_512_devices_travels_as_one_blob_and_a_small_pointer() {
    let mut rng = InsecureTestRng::from_label(b"large-welcome");
    for devices in [22usize, 256, 512] {
        let body = welcome_with(devices * 6_050);
        assert_eq!(encode_frame(&body).unwrap_err().0, "room_too_large");
        let blob = seal_large(&body, &mut rng).unwrap();
        assert_eq!(blob.inner_kind, FK_WELCOME);
        assert!(blob.size as usize > devices * 6_050);
        let frame = encode_frame(&FrameBody::Large(pointer(&blob))).unwrap();
        assert!(
            frame.len() < 400 * blob.pieces.len(),
            "{devices}: pointer frame is {} bytes",
            frame.len()
        );
        let FrameBody::Large(r) = decode_frame(&frame).unwrap() else {
            panic!("a pointer")
        };
        assert_eq!(r, pointer(&blob));
        assert_eq!(r.open(&cts(&blob)).unwrap(), body);
    }
}

/// A large Commit (the batch-add worst case of ADR-0314 at 256 leaves, 313 KB) takes the same path.
#[test]
fn a_large_commit_travels_as_one_blob() {
    let mut rng = InsecureTestRng::from_label(b"large-commit");
    let FrameBody::Commit {
        intent,
        binding,
        added,
        heads,
        ..
    } = decode_frame(&frame_vector("GroupTransportFrame/commit")).unwrap()
    else {
        unreachable!()
    };
    let body = FrameBody::Commit {
        intent,
        binding,
        commit: vec![0x33; 313_000],
        added,
        heads,
    };
    assert_eq!(encode_frame(&body).unwrap_err().0, "room_too_large");
    let blob = seal_large(&body, &mut rng).unwrap();
    assert_eq!(blob.inner_kind, FK_COMMIT);
    assert_eq!(blob.pieces.len(), 1);
    assert_eq!(pointer(&blob).open(&cts(&blob)).unwrap(), body);
}

/// ADR-0367: a recovery Commit that does not fit one frame takes the same path.
#[test]
fn a_large_recovery_commit_travels_as_one_blob() {
    let mut rng = InsecureTestRng::from_label(b"large-recovery");
    let FrameBody::Recovery {
        binding, request, ..
    } = decode_frame(&frame_vector("GroupTransportFrame/recovery")).unwrap()
    else {
        unreachable!()
    };
    let body = FrameBody::Recovery {
        binding,
        commit: vec![0x33; 313_000],
        request,
    };
    assert_eq!(encode_frame(&body).unwrap_err().0, "room_too_large");
    let blob = seal_large(&body, &mut rng).unwrap();
    assert_eq!(blob.inner_kind, FK_RECOVERY);
    let frame = encode_frame(&FrameBody::Large(pointer(&blob))).unwrap();
    let FrameBody::Large(r) = decode_frame(&frame).unwrap() else {
        panic!("a pointer")
    };
    assert_eq!(r.open(&cts(&blob)).unwrap(), body);
}

/// Every way a pointer or its blob can be wrong is a drop before any group state is read.
#[test]
fn a_large_frame_is_refused_unless_it_is_needed_and_its_blob_is_exactly_the_committed_bytes() {
    let mut rng = InsecureTestRng::from_label(b"large-refusals");
    let body = welcome_with(200_000);
    let sealed = seal_large(&body, &mut rng).unwrap();
    let r = pointer(&sealed);
    let blob = &sealed.pieces[0];
    // a changed byte, a truncated blob, another blob, no blob: integrity, nothing decrypted
    let mut bad = blob.ciphertext.clone();
    bad[10] ^= 1;
    assert_eq!(r.open(&[&bad]).unwrap_err().0, "large_frame_integrity");
    assert_eq!(
        r.open(&[&blob.ciphertext[..blob.ciphertext.len() - 1]])
            .unwrap_err()
            .0,
        "large_frame_integrity"
    );
    let other = seal_large(&body, &mut rng).unwrap();
    assert_eq!(r.open(&cts(&other)).unwrap_err().0, "large_frame_integrity");
    assert_eq!(r.open(&[]).unwrap_err().0, "large_frame_integrity");
    assert_eq!(
        r.open(&[&blob.ciphertext, &blob.ciphertext]).unwrap_err().0,
        "large_frame_integrity"
    );
    // the right bytes under the wrong kind: the body must decode as the kind the pointer names
    let mut as_commit = r.clone();
    as_commit.inner_kind = FK_COMMIT;
    assert_eq!(
        as_commit.open(&cts(&sealed)).unwrap_err().0,
        "frame_body_invalid"
    );
    // a body that fits one frame is never sent large, and a pointer that claims one is dropped
    assert_eq!(
        seal_large(&welcome_with(100), &mut rng).unwrap_err().0,
        "frame_not_large"
    );
    let mut small = r.clone();
    small.size = 1_000;
    assert_eq!(
        encode_frame(&FrameBody::Large(small)).unwrap_err().0,
        "frame_body_invalid"
    );
    // only a commit or a welcome goes large, and never a pointer to a pointer
    assert_eq!(
        seal_large(&FrameBody::App(vec![1; 200_000]), &mut rng)
            .unwrap_err()
            .0,
        "frame_kind_not_large"
    );
    assert_eq!(
        seal_large(&FrameBody::Large(r.clone()), &mut rng)
            .unwrap_err()
            .0,
        "frame_kind_not_large"
    );
    for k in [2u64, 3, 5, 6, 10] {
        let f = reframe(
            &encode_frame(&FrameBody::Large(r.clone())).unwrap(),
            |kind, b| {
                let mut m = match cbor::decode(&b).unwrap() {
                    V::M(m) => m,
                    _ => unreachable!(),
                };
                m[0].1 = V::U(k);
                (kind, cbor::encode(&V::M(m)))
            },
        );
        assert_eq!(
            decode_frame(&f).unwrap_err().0,
            "frame_body_invalid",
            "inner kind {k}"
        );
    }
    // above the one-piece bound of the attachment scheme: refused, nothing sealed
    assert_eq!(
        seal_large(&welcome_with(MAX_LARGE_BODY), &mut rng)
            .unwrap_err()
            .0,
        "room_too_large"
    );
}

/// ADR-0336: a Welcome for 2,000 devices (about 12 MB) is split into 2 MiB pieces, so each blob fits the reference
/// Home's 4 MiB free-spool object and each piece's hex fits the WASM bridge's 16 MiB input. The pointer stays small.
#[test]
fn a_welcome_for_2000_devices_travels_as_pieces_that_each_fit_a_free_spool_object() {
    let mut rng = InsecureTestRng::from_label(b"large-pieces");
    let body = welcome_with(2_000 * 6_050);
    let sealed = seal_large(&body, &mut rng).unwrap();
    assert_eq!(sealed.pieces.len(), 6);
    for (i, p) in sealed.pieces.iter().enumerate() {
        assert!(p.ciphertext.len() <= 4 * 1024 * 1024, "piece {i}");
        assert!(p.ciphertext.len() * 2 + 4_096 < 16 << 20, "piece {i} hex");
        if i + 1 < sealed.pieces.len() {
            assert_eq!(p.size as usize, LARGE_PIECE);
        }
    }
    let frame = encode_frame(&FrameBody::Large(pointer(&sealed))).unwrap();
    assert!(
        frame.len() < 2_500,
        "pointer frame is {} bytes",
        frame.len()
    );
    let FrameBody::Large(r) = decode_frame(&frame).unwrap() else {
        panic!("a pointer")
    };
    assert_eq!(r.pieces().len(), 6);
    assert_eq!(r.open(&cts(&sealed)).unwrap(), body);
}

/// ADR-0336: each piece is bound to its place. A reordered, missing, extra or foreign piece is a drop, and a pointer
/// whose split breaks the fixed rule (equal pieces but the last, the last not longer, at most 16) never decodes.
#[test]
fn pieces_open_only_complete_and_in_order_and_a_wrong_split_never_decodes() {
    let mut rng = InsecureTestRng::from_label(b"large-piece-order");
    let body = welcome_with(200_000);
    let sealed = seal_large_in(&body, 65_536, &mut rng).unwrap();
    assert_eq!(sealed.pieces.len(), 4);
    let r = pointer(&sealed);
    assert_eq!(r.open(&cts(&sealed)).unwrap(), body);
    let mut swapped = cts(&sealed);
    swapped.swap(0, 1);
    assert_eq!(r.open(&swapped).unwrap_err().0, "large_frame_integrity");
    let all = cts(&sealed);
    assert_eq!(r.open(&all[..3]).unwrap_err().0, "large_frame_integrity");
    let mut extra = all.clone();
    extra.push(all[3]);
    assert_eq!(r.open(&extra).unwrap_err().0, "large_frame_integrity");
    let other = seal_large_in(&body, 65_536, &mut rng).unwrap();
    let mut foreign = all.clone();
    foreign[2] = other.pieces[2].ciphertext.as_slice();
    assert_eq!(r.open(&foreign).unwrap_err().0, "large_frame_integrity");
    // the same pieces named in another order by the pointer: the bytes join wrong and fail to decode, or fail integrity
    let mut reordered = r.clone();
    reordered.more.swap(0, 1);
    assert!(reordered.open(&all).is_err());
    // splits the rule refuses
    let invalid = |f: &dyn Fn(&mut LargeRef)| {
        let mut x = r.clone();
        f(&mut x);
        encode_frame(&FrameBody::Large(x)).unwrap_err().0
    };
    assert_eq!(invalid(&|x| x.more[0].size -= 1), "frame_body_invalid");
    assert_eq!(
        invalid(&|x| {
            let last = x.more.len() - 1;
            x.more[last].size = 70_000;
            x.size += 70_000;
        }),
        "frame_body_invalid"
    );
    assert_eq!(
        invalid(&|x| x.size = x.more.iter().map(|p| p.size).sum()),
        "frame_body_invalid"
    );
    assert_eq!(
        invalid(&|x| {
            let p = x.more[0].clone();
            while x.more.len() < 16 {
                x.more.insert(0, p.clone());
                x.size += p.size;
            }
        }),
        "frame_body_invalid"
    );
    // a sender never splits past 16 pieces
    assert_eq!(
        seal_large_in(&welcome_with(200_000), 12_000, &mut rng)
            .unwrap_err()
            .0,
        "room_too_large"
    );
}

/// End to end through Core with a real Room: with the direct limit lowered (tests only), Alice's Welcome is refused
/// as `large_frame`, sealed once, uploaded, receipted and sent as a pointer; Bob's Core reads the pointer, gets the
/// blob and joins. A wrong blob changes nothing.
#[test]
fn a_large_welcome_joins_through_core_with_the_blob_the_host_fetched() {
    set_direct_limit_for_test(Some(2_000));
    let (mut p, _id, _intent) = accepted();
    let w = p[0]
        .rt
        .core
        .group_outbox(&p[0].ctx)
        .unwrap()
        .into_iter()
        .find(|o| matches!(*o.wire, GroupWire::Welcome { .. }))
        .unwrap()
        .to_outbound()
        .unwrap();
    assert_eq!(p[0].seal(&w).unwrap_err().0, "large_frame");
    let (a, b) = p.split_at_mut(1);
    let (a, b) = (&mut a[0], &mut b[0]);
    let (r, step) = a.rt.core.group_large_prepare(&a.ctx, &w).unwrap();
    assert!(a.rt.settle(&step));
    let (blob_id, pieces) = r.unwrap();
    assert_eq!(pieces.len(), 1, "first time: one blob to upload");
    assert_eq!(pieces[0].0, blob_id);
    let ct = pieces[0].1.clone();
    // before the receipt there is nothing to point at
    let (r, _) = a.rt.core.group_large_send(&a.ctx, &w).unwrap();
    assert_eq!(r.unwrap_err().0, "large_not_uploaded");
    let receipt = om_core::host::BlobReceipt {
        read_cap: vec![1; 32],
        locations: vec!["https://home.example/v1/blobs/b".into()],
        digest: om_core::attach::ciphertext_digest(&ct),
        expires_at: None,
    };
    let (r, step) =
        a.rt.core
            .group_large_receipt(&a.ctx, &blob_id, &receipt)
            .unwrap();
    assert!(a.rt.settle(&step));
    r.unwrap();
    // a second prepare of the same wire reuses the stored blob: nothing to upload again
    let (r, step) = a.rt.core.group_large_prepare(&a.ctx, &w).unwrap();
    assert!(a.rt.settle(&step));
    assert_eq!(r.unwrap(), (blob_id, vec![]));
    a.rt.supply_routes(4);
    let (r, step) = a.rt.core.group_large_send(&a.ctx, &w).unwrap();
    assert!(a.rt.settle(&step));
    let sealed = r.unwrap();
    assert_eq!(sealed.len(), 1);
    let wrapper = &sealed[0].wrapper;
    // Bob: without the blob nothing changes; the pointer says what to fetch
    let before = group_part(b);
    assert_eq!(b.open(wrapper).unwrap_err().0, "large_frame_fetch");
    assert_eq!(group_part(b), before);
    let r =
        b.rt.core
            .group_frame_large_ref(&b.ctx, wrapper)
            .unwrap()
            .unwrap();
    assert_eq!(r.blob_id, blob_id);
    assert_eq!(r.locations, receipt.locations);
    let mut bad = ct.clone();
    bad[0] ^= 1;
    let (res, _) =
        b.rt.core
            .group_frame_receive_large(&b.ctx, wrapper, &[&bad])
            .unwrap();
    assert_eq!(res.unwrap_err().0, "large_frame_integrity");
    assert_eq!(group_part(b), before);
    let (res, step) =
        b.rt.core
            .group_frame_receive_large(&b.ctx, wrapper, &[&ct])
            .unwrap();
    assert!(b.rt.settle(&step));
    let rep = res.unwrap();
    set_direct_limit_for_test(None);
    assert!(
        rep.events
            .iter()
            .any(|e| matches!(e, GroupEvent::Joined { .. })),
        "{:?}",
        rep.events
    );
    assert_eq!(b.groups(), 1);
}

/// ADR-0336 end to end through Core: with small pieces (tests only), the Welcome goes as several blobs. Core hands
/// every piece to upload, takes a receipt for each in any order, sends the pointer only once all are in, reuses the
/// stored pieces for a second prepare, and Bob joins only with every piece in order.
#[test]
fn a_large_welcome_in_several_pieces_joins_through_core() {
    set_direct_limit_for_test(Some(2_000));
    set_piece_for_test(Some(8_000));
    let (mut p, _id, _intent) = accepted();
    let w = p[0]
        .rt
        .core
        .group_outbox(&p[0].ctx)
        .unwrap()
        .into_iter()
        .find(|o| matches!(*o.wire, GroupWire::Welcome { .. }))
        .unwrap()
        .to_outbound()
        .unwrap();
    let (a, b) = p.split_at_mut(1);
    let (a, b) = (&mut a[0], &mut b[0]);
    let (r, step) = a.rt.core.group_large_prepare(&a.ctx, &w).unwrap();
    assert!(a.rt.settle(&step));
    let (blob_id, pieces) = r.unwrap();
    assert!(pieces.len() >= 2, "{} pieces", pieces.len());
    assert_eq!(pieces[0].0, blob_id);
    let receipt = |ct: &[u8], i: usize| om_core::host::BlobReceipt {
        read_cap: vec![i as u8 + 1; 32],
        locations: vec![format!("https://home.example/v1/blobs/{i}")],
        digest: om_core::attach::ciphertext_digest(ct),
        expires_at: None,
    };
    // receipts in reverse order; the pointer waits until the last one is in
    for (i, (id, ct)) in pieces.iter().enumerate().rev() {
        let (r, _) = a.rt.core.group_large_send(&a.ctx, &w).unwrap();
        assert_eq!(r.unwrap_err().0, "large_not_uploaded");
        let (r, step) =
            a.rt.core
                .group_large_receipt(&a.ctx, id, &receipt(ct, i))
                .unwrap();
        assert!(a.rt.settle(&step));
        r.unwrap();
    }
    let (r, step) = a.rt.core.group_large_prepare(&a.ctx, &w).unwrap();
    assert!(a.rt.settle(&step));
    assert_eq!(r.unwrap(), (blob_id, vec![]));
    a.rt.supply_routes(4);
    let (r, step) = a.rt.core.group_large_send(&a.ctx, &w).unwrap();
    assert!(a.rt.settle(&step));
    let wrapper = r.unwrap()[0].wrapper.clone();
    let before = group_part(b);
    let r =
        b.rt.core
            .group_frame_large_ref(&b.ctx, &wrapper)
            .unwrap()
            .unwrap();
    let named = r.pieces();
    assert_eq!(named.len(), pieces.len());
    for (i, (n, (id, _))) in named.iter().zip(&pieces).enumerate() {
        assert_eq!(&n.blob_id, id);
        assert_eq!(
            n.locations,
            vec![format!("https://home.example/v1/blobs/{i}")]
        );
    }
    let cts: Vec<&[u8]> = pieces.iter().map(|(_, c)| c.as_slice()).collect();
    let mut missing = cts.clone();
    missing.pop();
    let (res, _) =
        b.rt.core
            .group_frame_receive_large(&b.ctx, &wrapper, &missing)
            .unwrap();
    assert_eq!(res.unwrap_err().0, "large_frame_integrity");
    let mut swapped = cts.clone();
    swapped.swap(0, 1);
    let (res, _) =
        b.rt.core
            .group_frame_receive_large(&b.ctx, &wrapper, &swapped)
            .unwrap();
    assert_eq!(res.unwrap_err().0, "large_frame_integrity");
    assert_eq!(group_part(b), before);
    let (res, step) =
        b.rt.core
            .group_frame_receive_large(&b.ctx, &wrapper, &cts)
            .unwrap();
    assert!(b.rt.settle(&step));
    let rep = res.unwrap();
    set_direct_limit_for_test(None);
    set_piece_for_test(None);
    assert!(
        rep.events
            .iter()
            .any(|e| matches!(e, GroupEvent::Joined { .. })),
        "{:?}",
        rep.events
    );
    assert_eq!(b.groups(), 1);
}

// ------------------------------------------------------------------------------- large migration frames (ADR-0322)

/// A migration frame body (kind 7) with real signed record and binding and `mls_bytes` of opaque Commit bytes.
fn migration_with(mls_bytes: usize) -> FrameBody {
    use om_core::groups::binding::{BindingParams, KIND_MIGRATION, binding_body, sign_binding};
    use om_core::groups::migration::{Migration, sign_migration};
    let mut rng = InsecureTestRng::from_label(b"migration-frame");
    let signer = DeviceSigner::generate(&mut rng);
    let dev = [1u8; 16];
    let rec = Migration {
        conversation_id: vec![3; 32],
        migration_id: [8; 16],
        previous_state_hash: [4; 32],
        previous_state_version: 7,
        previous_mls_epoch: 40,
        old_mls_group_id: vec![5; 16],
        from_profile: 2,
        to_profile: 3,
        to_ciphersuite: 0x0010,
        new_mls_group_id: vec![6; 16],
        old_group_retention: 86_400,
        set_aside_devices: (0u8..200).map(|i| vec![i; 16]).collect(),
    };
    let record = sign_migration(&signer, &dev, &rec.body().unwrap(), [1; 32]);
    let commit = vec![0x44; mls_bytes];
    let body = binding_body(&BindingParams {
        conversation_id: vec![3; 32],
        binding_kind: KIND_MIGRATION,
        reducing: false,
        previous_state_hash: [4; 32],
        previous_state_version: 7,
        previous_mls_epoch: 40,
        resulting_mls_epoch: 41,
        intent_hash: Some([9; 32]),
        mls_commit_hash: om_core::groups::binding::mls_commit_hash(&commit),
        resulting_state_hash: [4; 32],
        committer_device: dev.to_vec(),
        readded_devices: vec![],
    })
    .unwrap();
    FrameBody::Migration {
        record,
        binding: sign_binding(&signer, &dev, &body, [2; 32]),
        commit,
    }
}

fn set_inner_kind(frame: &[u8], k: u64) -> Vec<u8> {
    reframe(frame, |kind, b| {
        let mut m = match cbor::decode(&b).unwrap() {
            V::M(m) => m,
            _ => unreachable!(),
        };
        m[0].1 = V::U(k);
        (kind, cbor::encode(&V::M(m)))
    })
}

/// ADR-0322: a migration Commit too large for one frame (a set-aside Remove Commit of about 300 KB) goes as one blob
/// and a small pointer, opens to exactly the body that was sealed, and every wrong blob is refused before decryption.
#[test]
fn a_large_migration_commit_travels_as_one_blob_and_a_tampered_blob_is_refused() {
    let mut rng = InsecureTestRng::from_label(b"large-migration");
    let small = migration_with(2_000);
    assert_eq!(small.kind(), FK_MIGRATION);
    assert_eq!(decode_frame(&encode_frame(&small).unwrap()).unwrap(), small);
    assert_eq!(
        seal_large(&small, &mut rng).unwrap_err().0,
        "frame_not_large"
    );

    let body = migration_with(300_000);
    assert_eq!(encode_frame(&body).unwrap_err().0, "room_too_large");
    let blob = seal_large(&body, &mut rng).unwrap();
    assert_eq!(blob.inner_kind, FK_MIGRATION);
    let frame = encode_frame(&FrameBody::Large(pointer(&blob))).unwrap();
    assert!(frame.len() < 400, "pointer frame is {} bytes", frame.len());
    let FrameBody::Large(r) = decode_frame(&frame).unwrap() else {
        panic!("a pointer")
    };
    assert_eq!(r.open(&[&blob.pieces[0].ciphertext]).unwrap(), body);
    // tampered, truncated, extended or another blob: integrity, nothing decrypted
    let mut bad = blob.pieces[0].ciphertext.clone();
    bad[blob.pieces[0].ciphertext.len() / 2] ^= 0x80;
    assert_eq!(r.open(&[&bad]).unwrap_err().0, "large_frame_integrity");
    assert_eq!(
        r.open(&[&blob.pieces[0].ciphertext[1..]]).unwrap_err().0,
        "large_frame_integrity"
    );
    let mut longer = blob.pieces[0].ciphertext.clone();
    longer.push(0);
    assert_eq!(r.open(&[&longer]).unwrap_err().0, "large_frame_integrity");
    let other = seal_large(&body, &mut rng).unwrap();
    assert_eq!(
        r.open(&[&other.pieces[0].ciphertext]).unwrap_err().0,
        "large_frame_integrity"
    );
    // a changed key opens nothing either
    let mut wrong_key = r.clone();
    wrong_key.key[0] ^= 1;
    assert_eq!(
        wrong_key.open(&[&blob.pieces[0].ciphertext]).unwrap_err().0,
        "large_frame_integrity"
    );
    // the right bytes under another kind's name, either way round
    let mut as_commit = r.clone();
    as_commit.inner_kind = FK_COMMIT;
    assert_eq!(
        as_commit.open(&[&blob.pieces[0].ciphertext]).unwrap_err().0,
        "frame_body_invalid"
    );
    let commit_blob = seal_large(&welcome_with(200_000), &mut rng).unwrap();
    let mut w_as_mig = pointer(&commit_blob);
    w_as_mig.inner_kind = FK_MIGRATION;
    assert_eq!(
        w_as_mig
            .open(&[&commit_blob.pieces[0].ciphertext])
            .unwrap_err()
            .0,
        "frame_body_invalid"
    );
    // a migration Welcome (kind 8) and a profile-ready (kind 9) are never large
    for k in [8u64, 9] {
        assert_eq!(
            decode_frame(&set_inner_kind(&frame, k)).unwrap_err().0,
            "frame_body_invalid",
            "inner kind {k}"
        );
    }
    assert_eq!(
        decode_frame(&set_inner_kind(&frame, 7)).unwrap(),
        FrameBody::Large(r)
    );
}

fn migration_welcome(tree: MigrationTree) -> FrameBody {
    FrameBody::MigrationWelcome {
        migration_id: [8; 16],
        welcome: vec![0x77; 6_000],
        tree,
    }
}

/// ADR-0322: a migration Welcome stays one small frame per device; its successor tree goes inline when it fits and
/// otherwise as one blob that every admitted device's frame names. The tree blob is verified before decryption.
#[test]
fn a_migration_welcome_names_its_large_tree_as_one_blob_and_a_tampered_tree_is_refused() {
    let mut rng = InsecureTestRng::from_label(b"migration-tree");
    let inline = migration_welcome(MigrationTree::Inline(vec![0x11; 50_000]));
    assert_eq!(
        decode_frame(&encode_frame(&inline).unwrap()).unwrap(),
        inline
    );
    assert!(inline.blob_ref().is_none());
    // a 2,000-leaf tree (about 3.1 MB of profile-3 leaves, synthetic) cannot be inline
    let tree = vec![0x22; 3_100_000];
    assert_eq!(
        encode_frame(&migration_welcome(MigrationTree::Inline(tree.clone())))
            .unwrap_err()
            .0,
        "room_too_large"
    );
    let blob = seal_migration_tree([8; 16], &vec![0x77; 6_000], &tree, &mut rng).unwrap();
    let a = migration_tree_ref(
        &blob,
        vec!["https://home.example/v1/blobs/t".into()],
        vec![7; 32],
    );
    let body = migration_welcome(MigrationTree::Blob(Box::new(a.clone())));
    let frame = encode_frame(&body).unwrap();
    assert!(
        frame.len() < 7_000,
        "welcome frame is {} bytes",
        frame.len()
    );
    let got = decode_frame(&frame).unwrap();
    assert_eq!(got, body);
    let r = got.blob_ref().unwrap();
    assert_eq!(r.inner_kind, FK_MIGRATION_WELCOME);
    assert_eq!(
        (r.blob_id, r.size, r.digest),
        (blob.blob_id, blob.size, blob.digest)
    );
    assert_eq!(open_migration_tree(&a, &blob.ciphertext).unwrap(), tree);
    let mut bad = blob.ciphertext.clone();
    bad[0] ^= 1;
    assert_eq!(
        open_migration_tree(&a, &bad).unwrap_err().0,
        "large_frame_integrity"
    );
    assert_eq!(
        open_migration_tree(&a, &blob.ciphertext[..100])
            .unwrap_err()
            .0,
        "large_frame_integrity"
    );
    // a tree that fits is never sent as a blob, and a frame that claims one is dropped
    assert_eq!(
        seal_migration_tree([8; 16], &[0x77; 6_000], &[0x11; 50_000], &mut rng)
            .unwrap_err()
            .0,
        "frame_not_large"
    );
    let mut small = a.clone();
    small.plaintext_size = 50_000;
    let drop = |b: FrameBody| {
        // hand-build the frame: encode_frame checks with the receiver's decoder and would refuse it first
        let body = match &b {
            FrameBody::MigrationWelcome {
                migration_id,
                welcome,
                tree,
            } => {
                let mut m = vec![(0, V::B(migration_id.to_vec())), (1, V::B(welcome.clone()))];
                match tree {
                    MigrationTree::Inline(t) => m.push((2, V::B(t.clone()))),
                    MigrationTree::Blob(a) => m.push((3, a.to_v())),
                }
                cbor::encode(&V::M(m))
            }
            _ => unreachable!(),
        };
        let f = cbor::encode(&V::M(vec![
            (0, V::U(33)),
            (1, V::U(1)),
            (2, V::U(FK_MIGRATION_WELCOME)),
            (3, V::B(body)),
        ]));
        decode_frame(&f).unwrap_err().0
    };
    assert_eq!(
        drop(migration_welcome(MigrationTree::Blob(Box::new(small)))),
        "frame_body_invalid"
    );
    // only a plain tree blob: no other media type, no attachment extras, a read capability required
    let mut typed = a.clone();
    typed.media_type = "image/png".into();
    assert_eq!(
        drop(migration_welcome(MigrationTree::Blob(Box::new(typed)))),
        "frame_body_invalid"
    );
    let mut named = a.clone();
    named.filename = Some("tree.bin".into());
    assert_eq!(
        drop(migration_welcome(MigrationTree::Blob(Box::new(named)))),
        "frame_body_invalid"
    );
    let mut no_cap = a.clone();
    no_cap.read_cap = None;
    assert_eq!(
        drop(migration_welcome(MigrationTree::Blob(Box::new(no_cap)))),
        "frame_body_invalid"
    );
    // exactly one of the two tree fields
    let both = cbor::encode(&V::M(vec![
        (0, V::B(vec![8; 16])),
        (1, V::B(vec![0x77; 10])),
        (2, V::B(vec![1; 10])),
        (3, a.to_v()),
    ]));
    let neither = cbor::encode(&V::M(vec![
        (0, V::B(vec![8; 16])),
        (1, V::B(vec![0x77; 10])),
    ]));
    for b in [both, neither] {
        let f = cbor::encode(&V::M(vec![
            (0, V::U(33)),
            (1, V::U(1)),
            (2, V::U(FK_MIGRATION_WELCOME)),
            (3, V::B(b)),
        ]));
        assert_eq!(decode_frame(&f).unwrap_err().0, "frame_body_invalid");
    }
    // and the Welcome itself never goes large
    assert_eq!(
        seal_large(&body, &mut rng).unwrap_err().0,
        "frame_kind_not_large"
    );
}

/// Through Core with a real Room: a migration pointer frame (and a migration Welcome naming a tree blob) asks the host
/// for its blob by the ADR-0317 steps; a tampered blob is refused, and even the right one changes nothing: the migration
/// frame (kind 7, wired for the in-place move by ADR-0330) is signed by no device of the Room, and a migration Welcome
/// (kind 8) waits for the ReInit build.
#[test]
fn a_large_migration_frame_is_fetched_verified_and_not_applied_yet_through_core() {
    let ([mut a, mut b], _id, sealed) = welcomed();
    b.open(&sealed[0].wrapper).unwrap();
    let conv = hex(&conv_of(&a));
    let mut rng = InsecureTestRng::from_label(b"core-migration");
    let body = migration_with(300_000);
    let blob = seal_large(&body, &mut rng).unwrap();
    let tree = vec![0x22; 400_000];
    let tblob = seal_migration_tree([8; 16], &vec![0x77; 6_000], &tree, &mut rng).unwrap();
    let mw = migration_welcome(MigrationTree::Blob(Box::new(migration_tree_ref(
        &tblob,
        vec!["https://home.example/v1/blobs/t".into()],
        vec![7; 32],
    ))));
    for (frame, ct, refused) in [
        (
            encode_frame(&FrameBody::Large(pointer(&blob))).unwrap(),
            &blob.pieces[0].ciphertext,
            "non_roster_sender",
        ),
        (
            encode_frame(&mw).unwrap(),
            &tblob.ciphertext,
            "frame_kind_not_wired",
        ),
    ] {
        let w = seal_to_room(&b, &frame, Some(&conv));
        let before = group_part(&b);
        assert_eq!(b.open(&w).unwrap_err().0, "large_frame_fetch");
        let r =
            b.rt.core
                .group_frame_large_ref(&b.ctx, &w)
                .unwrap()
                .unwrap();
        assert_eq!(r.digest, om_core::attach::ciphertext_digest(ct));
        let mut bad = ct.clone();
        bad[5] ^= 1;
        let (res, _) =
            b.rt.core
                .group_frame_receive_large(&b.ctx, &w, &[&bad])
                .unwrap();
        assert_eq!(res.unwrap_err().0, "large_frame_integrity");
        assert_eq!(group_part(&b), before);
        let (res, _) =
            b.rt.core
                .group_frame_receive_large(&b.ctx, &w, &[ct])
                .unwrap();
        assert_eq!(res.unwrap_err().0, refused);
        assert_eq!(group_part(&b), before);
        assert!(b.rt.core.group_pending_large(&b.ctx).unwrap().is_empty());
    }
    let _ = &mut a;
}

#[test]
fn a_room_names_the_queues_of_every_route_this_device_holds_for_it() {
    // ADR-0311 amendment (Room mute): the host quiets closed-app alerts for exactly these queues.
    let mut rec = GroupCarriageRec::default();
    let mk = |k: u8, at: u64| MyRoute {
        key_id: hex(&[k; 16]),
        seed: hex(&[k; 32]).into(),
        mailbox: hex(&[k; 16]),
        entries: vec![RelayEntry::new("https://h.example", &[k; 32], at + 9999).unwrap()],
        record: String::new(),
        expires_at: at + 9999,
        minted_at: at,
        retired_at: None,
        grant_id: Some(hex(&[k; 16])),
        grant_expires_at: at + 9999,
    };
    assert_eq!(rec.room_mailboxes("room").count(), 0);
    rec.add_mine("room", mk(1, 10));
    rec.add_mine("room", mk(2, 20));
    rec.retire_older("room", 20);
    rec.add_mine("other", mk(3, 20));
    // a retired route still receives in its overlap, so its queue stays quiet too
    let got: Vec<&str> = rec.room_mailboxes("room").collect();
    assert_eq!(got, vec![hex(&[1; 16]), hex(&[2; 16])]);
    assert_eq!(
        rec.room_mailboxes("other").collect::<Vec<_>>(),
        vec![hex(&[3; 16])]
    );
    assert_eq!(rec.room_mailboxes("unknown").count(), 0);
    // once the overlap ends the old route leaves, and so does its queue
    rec.expire_retired(20 + ROUTE_OVERLAP_S);
    assert_eq!(
        rec.room_mailboxes("room").collect::<Vec<_>>(),
        vec![hex(&[2; 16])]
    );
}

// ------------------------------------------------------------------------------- the group's queue (ADR-0332, ADR-0420)

/// Two Cores with larger groups on.
fn large() -> [Party; 2] {
    let mut p = connected();
    for x in &mut p {
        x.rt.core.enable_large_rooms();
    }
    p
}

fn name_queue(a: &mut Party, conv: &[u8]) {
    a.dob(GroupIntent::RoomSetting {
        conversation_id: conv.to_vec(),
        setting: om_core::groups::room::Setting::Delivery {
            url: Some("https://beacon.example".into()),
            queue: Some(hex(&[7; 32])),
            cap: Some(hex(&[8; 32])),
        },
        confirmed: true,
    })
    .unwrap();
}

impl Party {
    fn queue_work(&self) -> QueueWork {
        let mut w = self.rt.core.group_queue_work(&self.ctx).unwrap();
        assert_eq!(w.len(), 1);
        w.pop().unwrap()
    }
    /// The Beacon took this device's pair, and whatever else was asked of it.
    fn queue_done(&mut self, conv: &[u8]) {
        let w = self.queue_work();
        let done = QueueDone {
            rotated: w.rotate.is_some(),
            revoked: w.revoke,
            registered: w.register.is_some(),
            lost: false,
            bell: w.bell.map(|b| b.mark),
        };
        let (r, step) = self
            .rt
            .core
            .group_queue_done(&self.ctx, conv, &done)
            .unwrap();
        r.unwrap();
        assert!(self.rt.settle(&step));
    }
    fn read(&mut self, conv: &[u8], seq: u64, item: &[u8]) -> Result<GroupReply, GroupError> {
        let (r, step) = self
            .rt
            .core
            .group_queue_receive(&self.ctx, conv, seq, item)
            .unwrap();
        assert!(self.rt.settle(&step));
        r
    }
    fn texts(&self, conv: &[u8]) -> Vec<String> {
        match self.view(GroupQuery::Messages {
            conversation_id: conv.to_vec(),
        }) {
            GroupView::Messages(m) => m.iter().map(|x| x.text.clone()).collect(),
            _ => unreachable!(),
        }
    }
    fn say(&mut self, conv: &[u8], text: &str) {
        self.dob(GroupIntent::SendText {
            conversation_id: conv.to_vec(),
            text: text.into(),
        })
        .unwrap();
    }
}

/// What the host does with `a`'s outbox: deposit each frame to the other Core, or append it to the queue.
fn drain(a: &mut Party, b: &mut Party, queue: &mut Vec<Vec<u8>>) -> usize {
    let items = a.rt.core.group_outbox(&a.ctx).unwrap();
    let mut direct = 0;
    for item in &items {
        match &item.to {
            OutTarget::Queue { item, .. } => queue.push(unhex(item)),
            _ => {
                for s in a.seal(&item.to_outbound().unwrap()).unwrap() {
                    direct += 1;
                    let _ = b.open(&s.wrapper);
                }
            }
        }
    }
    let ids: Vec<u64> = items.iter().map(|i| i.id).collect();
    let step = a.rt.core.group_outbox_done(&a.ctx, &ids).unwrap();
    assert!(a.rt.settle(&step));
    direct
}

fn read_all(x: &mut Party, conv: &[u8], queue: &[Vec<u8>]) {
    let after = x.queue_work().after as usize;
    for (i, item) in queue.iter().enumerate().skip(after) {
        x.read(conv, i as u64 + 1, item).unwrap();
    }
}

/// Members of a group with a queue: one write reaches everybody, each device reads it once, its own items change
/// nothing, and a removal replaces the capability and shuts the removed device's pair out.
#[test]
fn a_queued_group_writes_once_and_a_removal_replaces_the_capability() {
    let (mut p, _, _) = accept(invite_from(large()));
    let mut queue = vec![];
    let [a, b] = &mut p;
    drain(a, b, &mut queue);
    let conv = conv_of(a);
    assert!(queue.is_empty() && b.groups() == 1);

    name_queue(a, &conv);
    // the Commit that names the queue, and then the capability, go directly
    drain(a, b, &mut queue);
    drain(a, b, &mut queue);
    assert!(queue.is_empty());
    let (wa, wb) = (a.queue_work(), b.queue_work());
    assert_eq!(
        (wa.url.as_str(), wa.queue.as_str()),
        ("https://beacon.example", &*hex(&[7; 32]))
    );
    assert_eq!(wa.cap, Some(hex(&[8; 32])));
    assert_eq!(wb.cap, wa.cap);
    let (ra, rb) = (wa.register.unwrap(), wb.register.unwrap());
    assert!(ra[0] != rb[0] && ra[1] != rb[1] && ra[2] != rb[2]);
    assert!(wa.read_cap.is_none() && wa.write_cap.is_none());
    a.queue_done(&conv);
    b.queue_done(&conv);

    a.say(&conv, "one for all");
    let w = a.queue_work();
    assert_eq!(w.writes.len(), 1);
    assert_eq!(w.write_cap.as_deref(), Some(ra[2].as_str()));
    assert_eq!(drain(a, b, &mut queue), 0);
    assert_eq!(queue.len(), 1);
    read_all(a, &conv, &queue);
    read_all(b, &conv, &queue);
    assert_eq!(b.texts(&conv), vec!["one for all"]);
    assert_eq!(a.texts(&conv), vec!["one for all"]);
    assert_eq!(b.queue_work().after, 1);

    b.say(&conv, "heard");
    assert_eq!(drain(b, a, &mut queue), 0);
    read_all(a, &conv, &queue);
    assert_eq!(a.texts(&conv), vec!["one for all", "heard"]);

    // what a stranger appends opens under no key and is passed over
    queue.push(vec![1; 1052]);
    assert_eq!(
        a.read(&conv, queue.len() as u64, &queue[queue.len() - 1].clone()),
        Err(GroupError("frame_invalid"))
    );
    assert_eq!(a.queue_work().after, queue.len() as u64);

    // the queue refuses a write: the same frame goes to each device
    a.say(&conv, "the long way");
    let ids: Vec<u64> = a.queue_work().writes.iter().map(|w| w.id).collect();
    let (r, step) = a.rt.core.group_queue_fallback(&a.ctx, &ids).unwrap();
    r.unwrap();
    assert!(a.rt.settle(&step));
    // what goes the long way stays that way, also after the next step; only what is new is queued
    a.say(&conv, "and more");
    assert_eq!(a.queue_work().writes.len(), 1);
    let before = queue.len();
    assert_eq!(drain(a, b, &mut queue), 1);
    assert_eq!(queue.len(), before + 1);
    assert_eq!(b.texts(&conv).last().unwrap(), "the long way");
    let last = queue[queue.len() - 1].clone();
    b.read(&conv, queue.len() as u64, &last).unwrap();
    assert_eq!(b.texts(&conv).last().unwrap(), "and more");
    assert_eq!(a.queue_work().devices, 2);

    let GroupView::Group(detail) = a.view(GroupQuery::Group {
        conversation_id: conv.clone(),
    }) else {
        unreachable!()
    };
    let person = (detail.people.iter())
        .find(|m| !m.you && m.status == "member")
        .map(|m| m.account.clone())
        .unwrap();
    a.dob(GroupIntent::Remove {
        conversation_id: conv.clone(),
        account: unhex(&person),
    })
    .unwrap();
    // the removed person gets the Commit directly, then the capability is replaced and their pair revoked
    assert!(drain(a, b, &mut queue) >= 1);
    drain(a, b, &mut queue);
    let w = a.queue_work();
    let rotate = w.rotate.clone().expect("a new capability");
    assert_eq!(rotate.cap, hex(&[8; 32]));
    assert_eq!(w.cap, Some(rotate.new_cap));
    assert_eq!(w.revoke, vec![rb[0].clone()]);
}

/// A group that already has its queue tells a newly added device the capability.
#[test]
fn a_device_added_to_a_queued_group_is_told_the_capability() {
    let (mut p, id) = invite_from(large());
    let conv = conv_of(&p[0]);
    name_queue(&mut p[0], &conv);
    p[0].queue_done(&conv);
    let (mut p, _, _) = accept((p, id));
    let [a, b] = &mut p;
    let mut queue = vec![];
    drain(a, b, &mut queue);
    drain(a, b, &mut queue);
    let w = b.queue_work();
    assert_eq!(w.cap, Some(hex(&[8; 32])));
    assert!(w.register.is_some());
    b.queue_done(&conv);
    a.say(&conv, "welcome");
    assert_eq!(drain(a, b, &mut queue), 0);
    read_all(b, &conv, &queue);
    assert_eq!(b.texts(&conv), vec!["welcome"]);
}

/// Without larger groups on, no queue can be named.
#[test]
fn a_queued_group_rings_only_a_device_that_asked_and_takes_the_route_back() {
    let (mut p, _, _) = accept(invite_from(large()));
    let mut queue = vec![];
    let [a, b] = &mut p;
    drain(a, b, &mut queue);
    let conv = conv_of(a);
    name_queue(a, &conv);
    drain(a, b, &mut queue);
    drain(a, b, &mut queue);
    a.queue_done(&conv);
    b.queue_done(&conv);
    // Off until chosen: the Beacon is told nothing.
    assert!(b.queue_work().bell.is_none());
    let (r, step) = b.rt.core.group_queue_alerts(&b.ctx, &conv, true).unwrap();
    r.unwrap();
    assert!(b.rt.settle(&step));
    let bell = b.queue_work().bell.expect("the route");
    assert!(
        bell.relay_uri.starts_with("https://") && !bell.cap.is_empty() && !bell.mark.is_empty()
    );
    b.queue_done(&conv);
    assert!(b.queue_work().bell.is_none());
    // Nobody else's device is asked to ring.
    assert!(a.queue_work().bell.is_none());
    // Turned off, the Beacon is told once to forget it.
    let (r, step) = b.rt.core.group_queue_alerts(&b.ctx, &conv, false).unwrap();
    r.unwrap();
    assert!(b.rt.settle(&step));
    assert_eq!(b.queue_work().bell.expect("take back").relay_uri, "");
    b.queue_done(&conv);
    assert!(b.queue_work().bell.is_none());
}

#[test]
fn a_queue_needs_larger_groups() {
    let ([mut a, _b], _id) = invited();
    let conv = conv_of(&a);
    let refused = a.dob(GroupIntent::RoomSetting {
        conversation_id: conv,
        setting: om_core::groups::room::Setting::Delivery {
            url: Some("https://beacon.example".into()),
            queue: Some(hex(&[7; 32])),
            cap: Some(hex(&[8; 32])),
        },
        confirmed: true,
    });
    assert_eq!(refused, Err(GroupError("large_rooms_off")));
}

/// Hand everything queued for the group to the other Core, as the host would deposit it.
fn flush(from: &mut Party, to: &mut Party) {
    let items = from.rt.core.group_outbox(&from.ctx).unwrap();
    let mut done = vec![];
    for item in &items {
        for sealed in from.seal(&item.to_outbound().unwrap()).unwrap() {
            to.open(&sealed.wrapper).unwrap();
        }
        done.push(item.id);
    }
    let step = from.rt.core.group_outbox_done(&from.ctx, &done).unwrap();
    assert!(from.rt.settle(&step));
}

fn outcome(p: &mut Party, op: &str, body: IntentBody) -> OutcomeClass {
    p.rt.dispatch(&p.ctx, op, body);
    p.rt.outcome(&p.ctx, op).expect("an outcome")
}

fn room_messages(p: &Party, conv: &[u8]) -> Vec<(String, u8)> {
    match p.view(GroupQuery::Messages {
        conversation_id: conv.to_vec(),
    }) {
        GroupView::Messages(m) => m.into_iter().map(|x| (x.text, x.agent)).collect(),
        _ => unreachable!(),
    }
}

fn room_agents(p: &Party, conv: &[u8]) -> Vec<(AgentAccess, bool)> {
    match p.view(GroupQuery::Group {
        conversation_id: conv.to_vec(),
    }) {
        GroupView::Group(d) => d.agents.iter().map(|a| (a.access, a.you)).collect(),
        _ => unreachable!(),
    }
}

/// ADR-0421: a group is told what a member's agent has there, what the agent sends by itself is marked until its
/// person turns the mark off, and it is never rewritten into the person's words.
#[test]
fn a_members_agent_in_a_group_is_shown_to_everyone_and_its_messages_are_marked() {
    let ([mut a, mut b], _id, sealed) = welcomed();
    b.open(&sealed[0].wrapper).unwrap();
    // The Welcome is delivered; what is queued from here on is the agent's.
    let queued: Vec<u64> = (a.rt.core.group_outbox(&a.ctx).unwrap().iter())
        .map(|i| i.id)
        .collect();
    let step = a.rt.core.group_outbox_done(&a.ctx, &queued).unwrap();
    assert!(a.rt.settle(&step));
    let conv = conv_of(&a);
    let room = hex(&conv);
    let done = OutcomeClass::Committed;
    let connect = IntentBody::ConnectAgent {
        name: "Helper".into(),
        expires_at: 1_790_000_000_000 + 24 * 3_600_000,
    };
    assert_eq!(outcome(&mut a, "c", connect), done);
    let give = |access| IntentBody::SetAgentChat {
        conversation_id: room.clone(),
        access,
    };
    let send = |text: &str| IntentBody::SendAgentMessage {
        conversation_id: room.clone(),
        text: text.into(),
    };
    assert_eq!(outcome(&mut a, "g", give(Some(AgentAccess::Send))), done);
    flush(&mut a, &mut b);
    assert_eq!(room_agents(&a, &conv), vec![(AgentAccess::Send, true)]);
    assert_eq!(room_agents(&b, &conv), vec![(AgentAccess::Send, false)]);
    let view: AgentsView = a.rt.query(Query::GetAgents { ctx: a.ctx.clone() });
    assert!(view.mine.unwrap().chats[0].ready);

    assert_eq!(outcome(&mut a, "s1", send("on my way")), done);
    flush(&mut a, &mut b);
    assert_eq!(room_messages(&b, &conv), vec![("on my way".into(), 1)]);
    assert_eq!(room_messages(&a, &conv), vec![("on my way".into(), 1)]);

    let id = match a.view(GroupQuery::Messages {
        conversation_id: conv.clone(),
    }) {
        GroupView::Messages(m) => m[0].id.clone(),
        _ => unreachable!(),
    };
    let edit = a.dob(GroupIntent::EditMessage {
        conversation_id: conv.clone(),
        message_id: id,
        text: "my own words".into(),
    });
    assert_eq!(edit.map(|_| ()), Err(GroupError("not_authorized")));

    assert_eq!(
        outcome(&mut a, "m", IntentBody::SetAgentMark { on: false }),
        done
    );
    flush(&mut a, &mut b);
    assert_eq!(outcome(&mut a, "s2", send("running late")), done);
    flush(&mut a, &mut b);
    // The other member sees no mark; the person still does.
    assert_eq!(room_messages(&b, &conv)[1], ("running late".into(), 2));
    assert_eq!(room_messages(&a, &conv)[1], ("running late".into(), 1));

    assert_eq!(outcome(&mut a, "n", give(None)), done);
    flush(&mut a, &mut b);
    assert_eq!(room_agents(&b, &conv), vec![]);
    assert!(matches!(
        outcome(&mut a, "s3", send("again")),
        OutcomeClass::Rejected { .. }
    ));
}

// ------------------------------------------------------------------ earlier messages for a new member (ADR-0431)

fn earlier_of(p: &Party) -> Vec<EarlierView> {
    match p.view(GroupQuery::Group {
        conversation_id: conv_of(p),
    }) {
        GroupView::Group(d) => d.earlier,
        _ => unreachable!(),
    }
}

fn say(p: &mut Party, text: &str) {
    let conv = conv_of(p);
    p.dob(GroupIntent::SendText {
        conversation_id: conv,
        text: text.into(),
    })
    .unwrap();
}

/// Alice makes a group, says `before`, sets who sees earlier messages, says `after`, and only then adds Bob.
fn joined_after(share: bool) -> [Party; 2] {
    let mut p = connected();
    let rel = p[0].rel.clone();
    p[0].dob(GroupIntent::Create {
        name: "Book club".into(),
        relationship_ids: vec![],
    })
    .unwrap();
    say(&mut p[0], "before");
    let conv = conv_of(&p[0]);
    if share {
        let rep = p[0].dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: om_core::groups::room::Setting::HistoryPolicy(3),
            confirmed: false,
        });
        assert_eq!(rep.unwrap_err().0, "loosening_needs_confirmation");
        p[0].dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: om_core::groups::room::Setting::HistoryPolicy(3),
            confirmed: true,
        })
        .unwrap();
    }
    say(&mut p[0], "after one");
    say(&mut p[0], "after two");
    let rep = p[0]
        .dob(GroupIntent::Invite {
            conversation_id: conv,
            relationship_id: rel,
        })
        .unwrap();
    p[0].send_lane(&rep);
    deliver(&mut p);
    let reps = p[1].pump_lane();
    let id = events(&reps)
        .into_iter()
        .find_map(|e| match e {
            GroupEvent::InviteReceived { invite_id } => Some(invite_id),
            _ => None,
        })
        .unwrap();
    let (mut p, ..) = accept((p, id));
    let w = p[0]
        .rt
        .core
        .group_outbox(&p[0].ctx)
        .unwrap()
        .into_iter()
        .find(|o| matches!(*o.wire, GroupWire::Welcome { .. }))
        .unwrap()
        .to_outbound()
        .unwrap();
    let sealed = p[0].seal(&w).unwrap();
    p[1].open(&sealed[0].wrapper).unwrap();
    p
}

/// Upload what Alice owes, as a BlobStore would answer, and take the references to Bob. Answers the stored blobs.
fn share(p: &mut [Party; 2]) -> Vec<([u8; 32], Vec<u8>)> {
    let (r, step) = p[0].rt.core.group_history_prepare(&p[0].ctx).unwrap();
    assert!(p[0].rt.settle(&step));
    let uploads = r.unwrap();
    for u in &uploads {
        let receipt = om_core::host::BlobReceipt {
            read_cap: vec![7; 32],
            locations: vec!["https://home.example/b".into()],
            digest: om_core::attach::ciphertext_digest(&u.ciphertext),
            expires_at: None,
        };
        let (r, step) = p[0]
            .rt
            .core
            .group_history_receipt(&p[0].ctx, &u.blob_id, &receipt)
            .unwrap();
        r.unwrap();
        assert!(p[0].rt.settle(&step));
    }
    loop {
        p[0].rt.supply_routes(4);
        let (r, step) = p[0].rt.core.group_lane_flush(&p[0].ctx).unwrap();
        assert!(p[0].rt.settle(&step));
        if !r.unwrap() {
            break;
        }
    }
    deliver(p);
    p[1].pump_lane();
    uploads
        .into_iter()
        .map(|u| (u.blob_id, u.ciphertext))
        .collect()
}

#[test]
fn a_newcomer_gets_what_was_said_since_sharing_was_turned_on() {
    let mut p = joined_after(true);
    let blobs = share(&mut p);
    assert_eq!(blobs.len(), 1);
    let wanted = p[1].rt.core.group_history_wanted(&p[1].ctx).unwrap();
    assert_eq!(wanted.len(), 1);
    assert_eq!(wanted[0].length, blobs[0].1.len() as u64);
    let (r, step) = p[1]
        .rt
        .core
        .group_history_import(&p[1].ctx, &wanted[0].id, Some(&blobs[0].1))
        .unwrap();
    assert!(p[1].rt.settle(&step));
    assert!(r.unwrap(), "the bundle passes every gate");
    let earlier = earlier_of(&p[1]);
    assert_eq!(earlier.len(), 1);
    assert_eq!(
        earlier[0]
            .messages
            .iter()
            .map(|m| m.text.as_str())
            .collect::<Vec<_>>(),
        ["after one", "after two"]
    );
    // It is an archive, never the group's log.
    match p[1].view(GroupQuery::Messages {
        conversation_id: conv_of(&p[1]),
    }) {
        GroupView::Messages(m) => assert!(m.is_empty(), "{m:?}"),
        _ => unreachable!(),
    }
    assert!(
        p[1].rt
            .core
            .group_history_wanted(&p[1].ctx)
            .unwrap()
            .is_empty()
    );
}

#[test]
fn a_damaged_bundle_is_dropped_and_nothing_is_kept() {
    let mut p = joined_after(true);
    let mut blobs = share(&mut p);
    blobs[0].1[0] ^= 1;
    let wanted = p[1].rt.core.group_history_wanted(&p[1].ctx).unwrap();
    let (r, step) = p[1]
        .rt
        .core
        .group_history_import(&p[1].ctx, &wanted[0].id, Some(&blobs[0].1))
        .unwrap();
    assert!(p[1].rt.settle(&step));
    assert!(!r.unwrap());
    assert!(earlier_of(&p[1]).is_empty());
}

#[test]
fn nothing_is_shared_while_new_people_see_only_new_messages() {
    let mut p = joined_after(false);
    assert!(share(&mut p).is_empty());
    assert!(earlier_of(&p[1]).is_empty());
}

#[test]
fn a_person_who_was_in_the_group_before_is_owed_nothing() {
    let mut p = joined_after(true);
    share(&mut p);
    let conv = conv_of(&p[0]);
    let bob = match p[0].view(GroupQuery::Group {
        conversation_id: conv.clone(),
    }) {
        GroupView::Group(d) => d
            .people
            .iter()
            .find(|m| !m.you)
            .map(|m| unhex(&m.account))
            .unwrap(),
        _ => unreachable!(),
    };
    p[0].dob(GroupIntent::Remove {
        conversation_id: conv.clone(),
        account: bob,
    })
    .unwrap();
    say(&mut p[0], "while they were out");
    let rel = p[0].rel.clone();
    let rep = p[0]
        .dob(GroupIntent::Invite {
            conversation_id: conv,
            relationship_id: rel,
        })
        .unwrap();
    p[0].send_lane(&rep);
    deliver(&mut p);
    let reps = p[1].pump_lane();
    let id = events(&reps)
        .into_iter()
        .find_map(|e| match e {
            GroupEvent::InviteReceived { invite_id } => Some(invite_id),
            _ => None,
        })
        .unwrap();
    let (mut p, ..) = accept((p, id));
    let again = match p[0].view(GroupQuery::Group {
        conversation_id: conv_of(&p[0]),
    }) {
        GroupView::Group(d) => d.people.iter().filter(|m| m.status == "member").count(),
        _ => unreachable!(),
    };
    assert_eq!(again, 2, "Bob was added again");
    assert!(share(&mut p).is_empty());
}
