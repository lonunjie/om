// SPDX-License-Identifier: MPL-2.0
//! ADR-0372: an invitation by a member who may not let people in completes through an admin's device, on signed proof.
//! Alice (0) made the group; Bob (1) is a member; Carol (2) knows only Bob; Dan (3) knows only Alice.

use super::*;

pub(super) const ALL: [usize; 4] = [0, 1, 2, 3];
pub(super) const HOUR: u64 = 3_600_000;

pub(super) fn four(dan_admin: bool) -> (Vec<P>, Vec<u8>, Vec<String>) {
    let net = LoopbackNetwork::default();
    let mut ps: Vec<P> = [
        ("alice", "Alice"),
        ("bob", "Bob"),
        ("carol", "Carol"),
        ("dan", "Dan"),
    ]
    .iter()
    .map(|(n, l)| mk(&net, &format!("{n}-mi"), l))
    .collect();
    connect(&mut ps, 0, 1);
    connect(&mut ps, 1, 2);
    connect(&mut ps, 0, 3);
    let conv = join_all(&mut ps, 0, &[1, 3], room::RECOMMENDED);
    let contact = |i: usize, j: usize| {
        let state = ps[i].rt.core.debug_app_state(&ps[i].ctx).unwrap();
        let account = &state["relationships"][&ps[i].rels[&j]]["peerAccountId"];
        account.as_str().unwrap().to_string()
    };
    let a = vec![contact(1, 0), contact(0, 1), contact(1, 2), contact(0, 3)];
    if dan_admin {
        ps[0].dob(admin(&conv, &a[3], true)).unwrap();
        talk_it_out(&mut ps, &ALL);
    }
    (ps, conv, a)
}

/// Bob invites Carol, the invitation reaches her, and she says yes; her answer has not left her device.
fn bob_invites_carol(ps: &mut [P], conv: &[u8]) -> String {
    let rel = ps[1].rels[&2].clone();
    ps[1]
        .dob(GroupIntent::Invite {
            conversation_id: conv.to_vec(),
            relationship_id: rel,
        })
        .unwrap();
    talk_it_out(ps, &[1, 2]);
    // An earlier one she said yes to is listed as well, until the group is there.
    let id = (invites(&ps[2]).into_iter())
        .find(|i| i.state == InviteState::Offered)
        .expect("a new invitation")
        .id;
    ps[2]
        .dob(GroupIntent::Accept {
            invite_id: id.clone(),
            siblings: vec![],
        })
        .unwrap();
    id
}

fn invites(p: &P) -> Vec<GroupInviteRec> {
    match p.view(GroupQuery::Invites) {
        GroupView::Invites(v) => v,
        _ => unreachable!(),
    }
}

fn waiting(p: &P, conv: &[u8]) -> Vec<InvitationState> {
    p.detail(conv).invitations.iter().map(|i| i.state).collect()
}

pub(super) fn members(p: &P, conv: &[u8]) -> usize {
    p.detail(conv).summary.members
}

/// The frames Bob's device sent to ask an admin, as they arrive at `to`.
/// What a device keeps of the people it was asked about: account pins, released routes and invitations.
fn kept_of_people(p: &P) -> [serde_json::Value; 3] {
    let s = p.rt.core.debug_app_state(&p.ctx).unwrap();
    let c = &s["groupCarriage"];
    [
        c["roomHeads"].clone(),
        c["peers"].clone(),
        s["groupInvites"].clone(),
    ]
}

fn ask_frames(ps: &mut [P], conv: &[u8], to: usize) -> Vec<Vec<u8>> {
    talk_it_out(ps, &[1, 2]);
    assert_eq!(waiting(&ps[1], conv), [InvitationState::WaitingForAdmin]);
    let mut got = vec![];
    for _ in 0..4 {
        tick_all(ps, HOUR);
        ps[1].settle_commits();
        got.extend(
            pack(ps, 1)
                .into_iter()
                .filter(|(t, _)| *t == to)
                .map(|(_, w)| w),
        );
    }
    assert!(!got.is_empty(), "device {to} was asked");
    got
}

#[test]
fn a_members_invitation_completes_through_an_admin_who_never_met_the_person() {
    let (mut ps, conv, a) = four(false);
    bob_invites_carol(&mut ps, &conv);
    let refused = talk_it_out(&mut ps, &ALL);
    assert!(refused.is_empty(), "{refused:?}");
    for i in ALL {
        assert_eq!(members(&ps[i], &conv), 4, "member {i}");
        assert!(ps[i].detail(&conv).invitations.is_empty());
        assert!(ps[i].detail(&conv).join_requests.is_empty());
    }
    assert_eq!(person(&ps[2], &conv, &a[2]).roles, ["Member"]);
    one_group(&mut ps, &conv, &ALL, "four people");
    starts_a_call(&mut ps, 2, &conv, &ALL);
    // and the group goes on: Dan, who met neither, is added to nothing else and still follows
    ps[0].dob(rename(&conv, "Together")).unwrap();
    talk_it_out(&mut ps, &ALL);
    assert_eq!(ps[2].detail(&conv).summary.name, "Together");
    // a restart keeps the pins the Welcome brought
    ps[2].restart();
    one_group(&mut ps, &conv, &ALL, "after a restart");
}

#[test]
fn where_an_admin_approves_every_admin_sees_who_invited_and_one_yes_is_enough() {
    let (mut ps, conv, a) = four(true);
    ps[0]
        .dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: Setting::JoinRule(2),
            confirmed: false,
        })
        .unwrap();
    talk_it_out(&mut ps, &ALL);
    let id = bob_invites_carol(&mut ps, &conv);
    talk_it_out(&mut ps, &ALL);
    assert_eq!(waiting(&ps[1], &conv), [InvitationState::WaitingForAdmin]);
    for i in [0, 3] {
        let r = ps[i].detail(&conv).join_requests;
        assert_eq!(r.len(), 1, "admin {i}");
        assert_eq!(
            (&r[0].account, &r[0].invited_by),
            (&a[2], &Some(a[1].clone()))
        );
    }
    assert!(ps[1].detail(&conv).join_requests.is_empty());
    assert_eq!(members(&ps[0], &conv), 3, "nobody was added yet");
    ps[3]
        .dob(GroupIntent::ApproveJoin { invite_id: id })
        .unwrap();
    talk_it_out(&mut ps, &ALL);
    for i in ALL {
        assert_eq!(members(&ps[i], &conv), 4, "member {i}");
        assert!(ps[i].detail(&conv).join_requests.is_empty(), "admin {i}");
    }
    one_group(&mut ps, &conv, &ALL, "approved");
}

#[test]
fn an_admins_no_is_kept_and_another_admin_may_still_say_yes() {
    let (mut ps, conv, _) = four(true);
    ps[0]
        .dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: Setting::JoinRule(2),
            confirmed: false,
        })
        .unwrap();
    talk_it_out(&mut ps, &ALL);
    let id = bob_invites_carol(&mut ps, &conv);
    talk_it_out(&mut ps, &ALL);
    ps[0]
        .dob(GroupIntent::DeclineJoin {
            invite_id: id.clone(),
        })
        .unwrap();
    // asked again a day later, it does not come back on Alice's list
    for _ in 0..3 {
        tick_all(&mut ps, 24 * HOUR);
        talk_it_out(&mut ps, &ALL);
    }
    assert!(ps[0].detail(&conv).join_requests.is_empty());
    assert_eq!(ps[3].detail(&conv).join_requests.len(), 1);
}

#[test]
fn a_silent_or_older_admin_is_passed_over_and_the_next_one_is_asked() {
    let (mut ps, conv, _) = four(true);
    bob_invites_carol(&mut ps, &conv);
    // Alice's device drops what it does not know, as an older client does
    let online = [1, 2, 3];
    talk_it_out(&mut ps, &online);
    for _ in 0..3 {
        tick_all(&mut ps, HOUR);
        talk_it_out(&mut ps, &online);
    }
    for i in online {
        assert_eq!(members(&ps[i], &conv), 4, "member {i}");
    }
}

#[test]
fn with_no_admin_online_it_waits_asks_for_a_new_key_package_and_completes_when_one_returns() {
    let (mut ps, conv, _) = four(false);
    bob_invites_carol(&mut ps, &conv);
    talk_it_out(&mut ps, &[1, 2, 3]);
    for _ in 0..7 {
        tick_all(&mut ps, 24 * HOUR);
        talk_it_out(&mut ps, &[1, 2, 3]);
        assert_eq!(waiting(&ps[1], &conv), [InvitationState::WaitingForAdmin]);
    }
    for _ in 0..2 {
        tick_all(&mut ps, 24 * HOUR);
        talk_it_out(&mut ps, &ALL);
    }
    for i in ALL {
        assert_eq!(members(&ps[i], &conv), 4, "member {i}");
    }
}

#[test]
fn after_fourteen_days_it_ends_and_the_person_can_be_invited_again() {
    let (mut ps, conv, _) = four(false);
    bob_invites_carol(&mut ps, &conv);
    let kept = ask_frames(&mut ps, &conv, 0);
    for _ in 0..15 {
        tick_all(&mut ps, 24 * HOUR);
        talk_it_out(&mut ps, &[1, 2, 3]);
    }
    assert_eq!(waiting(&ps[1], &conv), [InvitationState::Expired]);
    // a yes this old is refused even if the relay kept the request
    let _ = ps[0].open(&kept[0]);
    assert_eq!(members(&ps[0], &conv), 3);
    let rel = ps[1].rels[&2].clone();
    ps[1]
        .dob(GroupIntent::Invite {
            conversation_id: conv.clone(),
            relationship_id: rel,
        })
        .unwrap();
    assert_eq!(waiting(&ps[1], &conv), [InvitationState::Invited]);
}

#[test]
fn a_request_of_someone_removed_meanwhile_is_refused() {
    let (mut ps, conv, a) = four(false);
    bob_invites_carol(&mut ps, &conv);
    let kept = ask_frames(&mut ps, &conv, 0);
    ps[0].dob(person_out(&conv, &a[1])).unwrap();
    assert_eq!(ps[0].open(&kept[0]).unwrap_err().0, "invite_signer_unknown");
    assert_eq!(members(&ps[0], &conv), 2);
}

#[test]
fn a_replayed_request_does_not_bring_a_removed_person_back() {
    let (mut ps, conv, a) = four(false);
    bob_invites_carol(&mut ps, &conv);
    let kept = ask_frames(&mut ps, &conv, 0);
    ps[0].open(&kept[0]).unwrap();
    // twice is once
    for w in &kept[1..] {
        ps[0].open(w).unwrap();
    }
    talk_it_out(&mut ps, &ALL);
    assert_eq!(members(&ps[0], &conv), 4);
    ps[0].dob(person_out(&conv, &a[2])).unwrap();
    talk_it_out(&mut ps, &ALL);
    let before = kept_of_people(&ps[0]);
    assert_eq!(ps[0].open(&kept[0]).unwrap_err().0, "removed_since_consent");
    assert_eq!(kept_of_people(&ps[0]), before, "nothing of Carol is left");
    assert_eq!(members(&ps[0], &conv), 3);
}

#[test]
fn a_member_who_lost_the_right_to_invite_or_an_answer_without_proof_gets_nobody_in() {
    // Carol's app is older: her answer carries no consent
    let (mut ps, conv, _) = four(false);
    bob_invites_carol(&mut ps, &conv);
    let state = ps[2].rt.core.debug_app_state(&ps[2].ctx).unwrap();
    let wire: GroupWire =
        serde_json::from_value(state["groupCarriage"]["laneOut"][0]["wire"].clone()).unwrap();
    let GroupWire::Accept {
        invite_id,
        releases,
        consent: Some(_),
    } = wire
    else {
        panic!("an answer with a consent")
    };
    let rel = ps[2].rels[&1].clone();
    ps[2].rt.supply_routes(4);
    let old = GroupWire::Accept {
        invite_id,
        releases,
        consent: None,
    };
    let (r, step) = core!(ps[2], group_lane_send, &rel, &old).unwrap();
    r.unwrap();
    assert!(ps[2].rt.settle(&step));
    settle_every(&mut ps);
    ps[1].pump_lane();
    assert_eq!(waiting(&ps[1], &conv), [InvitationState::NeedsAdminInvite]);
    talk_it_out(&mut ps, &ALL);
    assert_eq!(members(&ps[0], &conv), 3);

    let (mut ps, conv, _) = four(false);
    bob_invites_carol(&mut ps, &conv);
    let kept = ask_frames(&mut ps, &conv, 0);
    ps[0].dob(admins_invite(&conv)).unwrap();
    let before = kept_of_people(&ps[0]);
    let r = ps[0].open(&kept[0]).map(|r| r.events);
    assert_eq!(r.unwrap_err().0, "inviter_not_authorized");
    assert_eq!(kept_of_people(&ps[0]), before, "nothing of Carol is left");
}

#[test]
fn a_request_for_one_group_is_no_request_for_another() {
    let (mut ps, conv, _) = four(false);
    let other = {
        let rels = vec![ps[0].rels[&1].clone()];
        ps[0]
            .dob(GroupIntent::Create {
                name: "Other".into(),
                relationship_ids: rels,
            })
            .unwrap();
        talk_it_out(&mut ps, &[0, 1]);
        let id = invites(&ps[1])[0].id.clone();
        ps[1]
            .dob(GroupIntent::Accept {
                invite_id: id,
                siblings: vec![],
            })
            .unwrap();
        talk_it_out(&mut ps, &[0, 1]);
        let GroupView::Groups(g) = ps[0].view(GroupQuery::Groups) else {
            unreachable!()
        };
        let g = g.iter().find(|g| g.name == "Other").unwrap();
        om_codec::cbor::unhex(&g.conversation_id)
    };
    bob_invites_carol(&mut ps, &conv);
    talk_it_out(&mut ps, &[1, 2]);
    tick_all(&mut ps, HOUR);
    ps[1].settle_commits();
    let item = (ps[1].outbox().iter())
        .map(|o| o.to_outbound().unwrap())
        .find(|o| matches!(*o.wire, GroupWire::MemberInvite { .. }))
        .unwrap();
    let GroupWire::MemberInvite {
        invite_id, frame, ..
    } = &*item.wire
    else {
        unreachable!()
    };
    let moved = Outbound {
        to: item.to.clone(),
        wire: std::sync::Arc::new(GroupWire::MemberInvite {
            conversation_id: hex(&other),
            invite_id: invite_id.clone(),
            frame: frame.clone(),
        }),
    };
    let sealed = ps[1].seal(&moved).unwrap();
    assert_eq!(
        ps[0].open(&sealed[0].wrapper).unwrap_err().0,
        "route_for_another_room"
    );
}

#[test]
fn an_add_on_the_losing_branch_is_made_again_from_the_same_yes() {
    let (mut ps, conv, _) = four(true);
    bob_invites_carol(&mut ps, &conv);
    let kept = ask_frames(&mut ps, &conv, 3);
    // Dan adds Carol while Alice, whose Commits count first, renames the group
    ps[3].open(&kept[0]).unwrap();
    // Dan's device first asks Alice's for the proof of her account, which the newcomer needs
    ps[3].pending_refresh();
    settle_every(&mut ps);
    ps[3].pending_retry();
    ps[3].settle_commits();
    let from_dan = pack(&mut ps, 3);
    deliver(&mut ps, &from_dan, 2);
    assert_eq!(ps[2].groups(), 1, "Carol is on the losing branch");
    ps[0].dob(rename(&conv, "Sooner")).unwrap();
    let from_alice = pack(&mut ps, 0);
    for to in [1, 3] {
        deliver(&mut ps, &from_alice, to);
    }
    deliver(&mut ps, &from_dan, 0);
    deliver(&mut ps, &from_dan, 1);
    for _ in 0..4 {
        talk_it_out(&mut ps, &ALL);
        tick_all(&mut ps, HOUR);
    }
    for i in ALL {
        assert_eq!(members(&ps[i], &conv), 4, "member {i}");
        assert_eq!(ps[i].detail(&conv).summary.name, "Sooner", "member {i}");
    }
    one_group(&mut ps, &conv, &ALL, "after the split");
}

#[test]
fn whoever_joins_by_a_second_invitation_waits_for_no_earlier_one() {
    let (mut ps, conv, a) = four(false);
    let block = |banned| GroupIntent::RoomSetting {
        conversation_id: conv.clone(),
        setting: Setting::Ban {
            account: a[2].clone(),
            banned,
            until: None,
        },
        confirmed: false,
    };
    // The first yes comes to nothing: Carol is blocked, and then no longer.
    let first = bob_invites_carol(&mut ps, &conv);
    ps[0].dob(block(true)).unwrap();
    talk_it_out(&mut ps, &ALL);
    ps[0].dob(block(false)).unwrap();
    talk_it_out(&mut ps, &ALL);
    // She also waits for another group, of Bob alone, whose invitation does not say which group it is.
    let rels = vec![ps[1].rels[&2].clone()];
    ps[1]
        .dob(GroupIntent::Create {
            name: "Other".into(),
            relationship_ids: rels,
        })
        .unwrap();
    talk_it_out(&mut ps, &[1, 2]);
    let other = (invites(&ps[2]).into_iter())
        .find(|i| i.group_name == "Other")
        .unwrap()
        .id;
    ps[2]
        .dob(GroupIntent::Accept {
            invite_id: other,
            siblings: vec![],
        })
        .unwrap();
    let second = {
        let rel = ps[1].rels[&2].clone();
        let step = ps[1].dob(GroupIntent::Invite {
            conversation_id: conv.clone(),
            relationship_id: rel,
        });
        step.unwrap();
        talk_it_out(&mut ps, &[1, 2]);
        (invites(&ps[2]).into_iter())
            .find(|i| i.state == InviteState::Offered)
            .unwrap()
            .id
    };
    assert!(invites(&ps[2]).iter().any(|i| i.id == first));
    ps[2]
        .dob(GroupIntent::Accept {
            invite_id: second,
            siblings: vec![],
        })
        .unwrap();
    talk_it_out(&mut ps, &ALL);
    assert_eq!(members(&ps[2], &conv), 4);
    let left: Vec<String> = invites(&ps[2]).into_iter().map(|i| i.id).collect();
    assert!(!left.contains(&first), "she is in that group");
    assert_eq!(ps[2].groups(), 2, "the other invitation still counted");
}

#[test]
fn a_blocked_person_is_not_let_in_through_a_members_invitation() {
    let (mut ps, conv, a) = four(false);
    let block = |banned| GroupIntent::RoomSetting {
        conversation_id: conv.clone(),
        setting: Setting::Ban {
            account: a[2].clone(),
            banned,
            until: None,
        },
        confirmed: false,
    };
    // Alice, who never met Carol, blocks her while her yes to Bob is on its way.
    bob_invites_carol(&mut ps, &conv);
    ps[0].dob(block(true)).unwrap();
    talk_it_out(&mut ps, &ALL);
    for i in [0, 1, 3] {
        assert_eq!(members(&ps[i], &conv), 3, "member {i}");
        assert_eq!(ps[i].detail(&conv).blocked[0].account, a[2]);
        assert!(ps[i].detail(&conv).invitations.is_empty(), "member {i}");
        assert!(ps[i].detail(&conv).join_requests.is_empty(), "member {i}");
    }
    let rel = ps[1].rels[&2].clone();
    let invite = || GroupIntent::Invite {
        conversation_id: conv.clone(),
        relationship_id: rel.clone(),
    };
    assert!(ps[1].dob(invite()).is_err(), "Bob cannot invite her again");
    // Lifted: a new invitation, and a new yes, let her in.
    ps[0].dob(block(false)).unwrap();
    talk_it_out(&mut ps, &ALL);
    bob_invites_carol(&mut ps, &conv);
    talk_it_out(&mut ps, &ALL);
    for i in ALL {
        assert_eq!(members(&ps[i], &conv), 4, "member {i}");
    }
}

/// A proof that ends before the state pinned for a member proves nothing to a newcomer. The admin's device asks for the
/// whole one first, so that nobody is let into a group they cannot open (ADR-0374).
#[test]
fn an_admin_whose_proof_of_a_member_is_behind_asks_for_it_before_letting_anyone_in() {
    let (mut ps, conv, a) = four(false);
    let dan = ps[3].ctx.clone();
    ps[3]
        .rt
        .dispatch(&dan, "rotate", IntentBody::ReplaceRecoveryKey);
    let key_operation_id = "rotate".into();
    ps[3].rt.dispatch(
        &dan,
        "save",
        IntentBody::ConfirmRecoveryKeyStored { key_operation_id },
    );
    settle_every(&mut ps);
    let alice = ps[0].ctx.clone();
    let step = (ps[0].rt.core)
        .debug_change_app_state(&alice, |s| {
            let states = &mut s.group_carriage.peer_chains.get_mut(&a[3]).unwrap().states;
            assert_eq!(states.len(), 2);
            states.pop();
        })
        .unwrap();
    assert!(ps[0].rt.settle(&step));
    bob_invites_carol(&mut ps, &conv);
    talk_it_out(&mut ps, &ALL);
    for _ in 0..3 {
        tick_all(&mut ps, HOUR);
        talk_it_out(&mut ps, &ALL);
    }
    for i in ALL {
        assert_eq!(members(&ps[i], &conv), 4, "member {i}");
    }
}

/// ADR-0431: an admin's device adds, and the person who invited, who holds the 1:1, shares what was said since sharing
/// was turned on.
#[test]
fn the_member_who_invited_shares_earlier_messages_when_an_admin_added_the_person() {
    let (mut ps, conv, _) = four(false);
    ps[0]
        .dob(GroupIntent::RoomSetting {
            conversation_id: conv.clone(),
            setting: Setting::HistoryPolicy(3),
            confirmed: true,
        })
        .unwrap();
    talk_it_out(&mut ps, &ALL);
    ps[0]
        .dob(GroupIntent::SendText {
            conversation_id: conv.clone(),
            text: "meet at the harbour".into(),
        })
        .unwrap();
    talk_it_out(&mut ps, &ALL);
    bob_invites_carol(&mut ps, &conv);
    talk_it_out(&mut ps, &ALL);
    assert_eq!(members(&ps[2], &conv), 4);

    // The admin who added owes nothing.
    let admin_device = &mut ps[0];
    let (r, step) = admin_device
        .rt
        .core
        .group_history_prepare(&admin_device.ctx)
        .unwrap();
    assert!(admin_device.rt.settle(&step));
    assert!(r.unwrap().is_empty());

    let bob = &mut ps[1];
    let (r, step) = bob.rt.core.group_history_prepare(&bob.ctx).unwrap();
    assert!(bob.rt.settle(&step));
    let uploads = r.unwrap();
    assert_eq!(uploads.len(), 1);
    let receipt = om_core::host::BlobReceipt {
        read_cap: vec![7; 32],
        locations: vec!["https://home.example/b".into()],
        digest: om_core::attach::ciphertext_digest(&uploads[0].ciphertext),
        expires_at: None,
    };
    let (r, step) = bob
        .rt
        .core
        .group_history_receipt(&bob.ctx, &uploads[0].blob_id, &receipt)
        .unwrap();
    r.unwrap();
    assert!(bob.rt.settle(&step));
    talk_it_out(&mut ps, &ALL);

    let carol = &mut ps[2];
    let wanted = carol.rt.core.group_history_wanted(&carol.ctx).unwrap();
    assert_eq!(wanted.len(), 1);
    let (r, step) = carol
        .rt
        .core
        .group_history_import(&carol.ctx, &wanted[0].id, Some(&uploads[0].ciphertext))
        .unwrap();
    assert!(r.unwrap());
    assert!(carol.rt.settle(&step));
    let earlier = ps[2].detail(&conv).earlier;
    assert_eq!(earlier.len(), 1);
    assert_eq!(earlier[0].messages[0].text, "meet at the harbour");
}
