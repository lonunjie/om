// SPDX-License-Identifier: MPL-2.0
//! Ordinary groups, slice 1 (ADR-0177): the typed `GroupControlState` model. Replays the V-004 semantic corpus
//! (`verification/vectors/v004-group-wire-semantic.json.gz`, ADR-0176 section 3) through the product validators and
//! checks the reducer, the hash chain, persistence and a property over random intent sequences.

use om_codec::cbor::from_diag;
use om_codec::{Value, encode};
use om_core::groups::*;
use om_core::state::AppState;
use proptest::prelude::*;
use serde_json::Value as J;
use std::path::PathBuf;

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn corpus() -> Vec<J> {
    let out = std::process::Command::new("gzip")
        .arg("-dc")
        .arg(root().join("verification/vectors/v004-group-wire-semantic.json.gz"))
        .output()
        .expect("gzip");
    assert!(out.status.success());
    let v: J = serde_json::from_slice(&out.stdout).unwrap();
    v["cases"].as_array().unwrap().clone()
}

fn reg() -> om_codec::Registry {
    om_codec::Registry::load()
}

#[test]
fn semantic_corpus_agrees_with_the_product_validators() {
    let mut checked = 0;
    for c in corpus() {
        let kind = c["kind"].as_str().unwrap();
        if kind == "scenario" {
            continue; // bundle admission needs Room and ACS context: a later slice
        }
        let id = c["id"].as_str().unwrap();
        let v = from_diag(&c["value"]);
        let body = encode(&v);
        let verdict: Result<(), GroupError> = match kind {
            "state" => GroupState::decode(&body).map(|_| ()),
            "intent" => Intent::decode(&body).map(|_| ()),
            "binding" => Binding::decode(&body).map(|_| ()),
            "bundle" => reg()
                .check_body("GroupHistoryBundle", &body)
                .map_err(GroupError)
                .and_then(|_| validate_bundle_structure(&v)),
            k => panic!("unknown kind {k}"),
        };
        match (c["expect"].as_str().unwrap(), verdict) {
            ("accept", Ok(())) => {}
            ("reject", Err(e)) => assert_eq!(Some(e.0), c["reason"].as_str(), "{id}"),
            (want, got) => panic!("{id}: expected {want}, got {got:?}"),
        }
        checked += 1;
    }
    assert_eq!(checked, 119); // 91 before ADR-0371, its 8 state and 18 intent cases, and the two of ADR-0434
}

#[test]
fn accepted_states_round_trip_and_reencode_canonically() {
    for c in corpus() {
        if c["kind"] != "state" || c["expect"] != "accept" {
            continue;
        }
        let s = GroupState::decode(&encode(&from_diag(&c["value"]))).unwrap();
        // the sets are written sorted, so a re-encode may reorder an unsorted vector but must decode to the same state
        let again = GroupState::decode(&s.encode()).unwrap();
        assert_eq!(s.hash(), again.hash());
        assert_eq!(again.encode(), s.encode());
    }
}

// ------------------------------------------------------------------ helpers

fn id16(n: u8) -> Vec<u8> {
    vec![n; 16]
}
fn acct(n: u8) -> Principal {
    Principal::account(vec![n; 32])
}
fn p_val(p: &Principal) -> Value {
    m(vec![
        (0, Value::Uint(p.kind)),
        (1, Value::Bytes(p.id.clone())),
    ])
}
fn m(e: Vec<(u64, Value)>) -> Value {
    Value::Map(e.into_iter().map(|(k, v)| (Value::Uint(k), v)).collect())
}
fn dig(h: &[u8]) -> Value {
    m(vec![(0, Value::Uint(1)), (1, Value::Bytes(h.to_vec()))])
}
fn bytes(b: Vec<u8>) -> Value {
    Value::Bytes(b)
}

const CREATOR: u8 = 1;
const ADMIN: u8 = 0xa0;
const MEMBER: u8 = 0xa1;

fn world() -> GroupState {
    genesis(&GenesisParams {
        conversation_id: vec![9; 32],
        creator: acct(CREATOR),
        creator_incarnation: id16(0x11),
        creator_device: id16(0xd1),
        admin_role_id: id16(ADMIN),
        member_role_id: id16(MEMBER),
        name: "Book club".into(),
        protection: 1,
    })
    .unwrap()
}

/// Build, encode and decode an intent through the product decoder (so the codec and section 3 run too).
fn intent(parent: &GroupState, op: u64, kind: u64, args: Value) -> Result<Intent, GroupError> {
    let reducing = matches!(op, 2 | 3 | 5 | 11 | 16 | 17 | 19 | 21);
    let mut auth = vec![(0, Value::Uint(kind))];
    // the open-link case names the link
    auth.extend((args.get(0).filter(|_| kind == 5)).map(|r| (3, r.clone())));
    let body = encode(&m(vec![
        (0, Value::Uint(29)),
        (1, Value::Uint(1)),
        (2, bytes(parent.conversation_id.clone())),
        (3, dig(&parent.hash())),
        (4, Value::Uint(parent.state_version)),
        (5, bytes(id16(0x77))),
        (6, Value::Uint(op)),
        (7, Value::Bool(reducing)),
        (8, args),
        (9, m(auth)),
    ]));
    Intent::decode(&body)
}

fn admit_args(who: &Principal, inc: u8, roles: &[u8]) -> Value {
    let mut e = vec![(0, p_val(who)), (1, bytes(id16(inc))), (3, Value::Uint(1))];
    if !roles.is_empty() {
        e.push((
            2,
            Value::Array(roles.iter().map(|r| bytes(id16(*r))).collect()),
        ));
    }
    m(e)
}

fn admit(
    s: &GroupState,
    actor: &Principal,
    who: u8,
    inc: u8,
    roles: &[u8],
) -> Result<GroupState, GroupError> {
    let i = intent(s, op::MEMBER_ADMIT, 1, admit_args(&acct(who), inc, roles))?;
    apply(s, &i, actor, s.mls_epoch_ref + 1)
}

fn limit_args(who: u8, kinds: &[u64]) -> Value {
    m(vec![
        (0, p_val(&acct(who))),
        (
            1,
            Value::Array(kinds.iter().map(|k| Value::Uint(*k)).collect()),
        ),
    ])
}

/// One moderation operation (ADR-0371) by `actor`.
fn moderate(s: &GroupState, actor: u8, o: u64, args: Value) -> Result<GroupState, GroupError> {
    apply(
        s,
        &intent(s, o, 1, args)?,
        &acct(actor),
        s.mls_epoch_ref + 1,
    )
}

fn person(who: u8) -> Value {
    m(vec![(0, p_val(&acct(who)))])
}

/// The creator (1), another person in charge (2), an admin (3) and two members (4, 5).
fn crowd() -> GroupState {
    let mut s = world();
    for (who, role) in [(2, ADMIN), (3, ADMIN), (4, MEMBER), (5, MEMBER)] {
        s = admit(&s, &acct(CREATOR), who, 0x20 + who, &[role]).unwrap();
    }
    let i = govern(&s, &[1, 2], 1, &[0xd1]);
    apply(&s, &i, &acct(CREATOR), s.mls_epoch_ref + 1).unwrap()
}

// ------------------------------------------------------------------ moderation (ADR-0371)

#[test]
fn a_banned_person_is_taken_out_and_cannot_be_let_in_until_unbanned() {
    let s = crowd();
    let b = moderate(&s, 3, op::MEMBER_BAN, person(4)).unwrap();
    assert!(b.member(&acct(4)).is_none());
    assert!(b.moderation().banned(&acct(4)));
    // whoever asks, in charge or not, with any membership
    for actor in [1, 3] {
        assert_eq!(
            admit(&b, &acct(actor), 4, 0x99, &[MEMBER]).unwrap_err().0,
            "banned"
        );
    }
    // someone who is not here can be banned too, and lifting it lets them be invited again
    let b = moderate(&b, 3, op::MEMBER_BAN, person(9)).unwrap();
    assert_eq!(b.membership.len(), 4);
    let u = moderate(&b, 1, op::MEMBER_UNBAN, person(4)).unwrap();
    assert!(admit(&u, &acct(1), 4, 0x99, &[MEMBER]).is_ok());
    assert_eq!(
        admit(&u, &acct(1), 9, 0x9a, &[MEMBER]).unwrap_err().0,
        "banned"
    );
    // a state that holds a banned member is no state at all, however it was made
    let mut bad = s.clone();
    bad.extensions = b.extensions.clone();
    assert_eq!(validate_state(&bad).unwrap_err().0, "banned_member");
}

#[test]
fn moderation_needs_the_right_and_never_reaches_oneself_or_someone_in_charge() {
    let s = crowd();
    let ops = [
        (op::MEMBER_BAN, person as fn(u8) -> Value),
        (op::MEMBER_UNBAN, person),
        (op::RESTRICTION_TIMEOUT, |w| {
            m(vec![(0, p_val(&acct(w))), (1, Value::Uint(100))])
        }),
        (op::RESTRICTION_UNTIMEOUT, person),
        (op::RESTRICTION_SET, |w| limit_args(w, &[1])),
        (op::RESTRICTION_LIFT, |w| limit_args(w, &[1])),
    ];
    for (o, args) in ops {
        let no = |actor, target| moderate(&s, actor, o, args(target)).unwrap_err().0;
        assert_eq!(no(4, 5), "not_authorized", "{o}: a member");
        assert_eq!(no(3, 3), "target_is_self", "{o}");
        assert_eq!(no(3, 1), "target_in_charge", "{o}: an admin on an owner");
        assert!(
            moderate(&s, 3, o, args(4)).is_ok(),
            "{o}: an admin on a member"
        );
        assert!(moderate(&s, 1, o, args(2)).is_ok(), "{o}: owner on owner");
    }
    assert_eq!(
        moderate(&s, 4, op::SLOW_MODE_SET, m(vec![(0, Value::Uint(10))]))
            .unwrap_err()
            .0,
        "not_authorized"
    );
    // removing someone in charge follows the same rule (ADR-0122 rule 9)
    let rm = |w: u8| m(vec![(0, p_val(&acct(w))), (1, bytes(id16(0x20 + w)))]);
    assert_eq!(
        moderate(&s, 3, op::MEMBER_REMOVE, rm(2)).unwrap_err().0,
        "target_in_charge"
    );
    assert!(moderate(&s, 1, op::MEMBER_REMOVE, rm(2)).is_ok());
    // a ban that takes a member out needs the right to remove as well
    let role = role_args(0xb0, &["room.post", "room.ban_member"]);
    let s = moderate(&s, 1, op::ROLE_DEFINE, role).unwrap();
    let to = m(vec![
        (0, p_val(&acct(3))),
        (1, bytes(id16(0x23))),
        (2, Value::Array(vec![bytes(id16(0xb0))])),
    ]);
    let s = moderate(&s, 1, op::ROLE_ASSIGN, to).unwrap();
    assert_eq!(
        moderate(&s, 3, op::MEMBER_BAN, person(4)).unwrap_err().0,
        "not_authorized"
    );
    assert!(moderate(&s, 3, op::MEMBER_BAN, person(9)).is_ok());
}

#[test]
fn a_paused_person_holds_nothing_until_it_is_lifted_and_leaving_does_not_end_it() {
    let s = crowd();
    let until = |w| m(vec![(0, p_val(&acct(w))), (1, Value::Uint(100))]);
    let p = moderate(&s, 1, op::RESTRICTION_TIMEOUT, until(3)).unwrap();
    assert!(p.capabilities_of(&acct(3)).is_empty());
    // an admin who is paused is no admin meanwhile: not to lift it, not for anything else
    assert_eq!(
        moderate(&p, 3, op::RESTRICTION_UNTIMEOUT, person(3))
            .unwrap_err()
            .0,
        "not_authorized"
    );
    assert_eq!(
        moderate(&p, 3, op::MEMBER_BAN, person(4)).unwrap_err().0,
        "not_authorized"
    );
    // no clock: `until` is long past in every sense and it still holds
    let back = m(vec![(0, p_val(&acct(3))), (1, bytes(id16(0x23)))]);
    let left = apply(
        &p,
        &intent(&p, op::MEMBER_LEAVE, 3, back).unwrap(),
        &acct(3),
        p.mls_epoch_ref + 1,
    )
    .unwrap();
    let again = admit(&left, &acct(1), 3, 0x77, &[ADMIN]).unwrap();
    assert!(again.capabilities_of(&acct(3)).is_empty());
    let free = moderate(&again, 2, op::RESTRICTION_UNTIMEOUT, person(3)).unwrap();
    assert_eq!(free.capabilities_of(&acct(3)), s.capabilities_of(&acct(3)));
    assert!(free.extensions.is_none(), "nothing set leaves no trace");
    // somebody in charge must be able to act
    let one = moderate(&s, 1, op::RESTRICTION_TIMEOUT, until(2)).unwrap();
    assert_eq!(
        moderate(&one, 2, op::RESTRICTION_TIMEOUT, until(1))
            .unwrap_err()
            .0,
        "not_authorized"
    );
    let leave = m(vec![(0, p_val(&acct(1))), (1, bytes(id16(0x11)))]);
    assert_eq!(
        apply(
            &one,
            &intent(&one, op::MEMBER_LEAVE, 3, leave).unwrap(),
            &acct(1),
            one.mls_epoch_ref + 1
        )
        .unwrap_err()
        .0,
        "governance_all_timed_out"
    );
}

#[test]
fn limits_add_up_are_lifted_one_by_one_and_win_over_every_role() {
    let s = crowd();
    let has = |s: &GroupState, w: u8, c: &str| s.capabilities_of(&acct(w)).contains(c);
    let a = moderate(&s, 1, op::RESTRICTION_SET, limit_args(3, &[2])).unwrap();
    assert!(!has(&a, 3, "room.upload") && has(&a, 3, "room.post"));
    let b = moderate(&a, 1, op::RESTRICTION_SET, limit_args(3, &[1, 3, 4])).unwrap();
    assert!(!has(&b, 3, "room.upload") && !has(&b, 3, "room.post") && !has(&b, 3, "room.react"));
    assert!(!has(&b, 3, "room.reply") && has(&b, 3, "room.remove_member"));
    assert!(b.moderation().no_links(&acct(3)) && !b.moderation().no_links(&acct(4)));
    let c = moderate(&b, 1, op::RESTRICTION_LIFT, limit_args(3, &[1, 2])).unwrap();
    assert!(has(&c, 3, "room.upload") && has(&c, 3, "room.post") && !has(&c, 3, "room.react"));
    let d = moderate(&c, 1, op::RESTRICTION_LIFT, limit_args(3, &[1, 2, 3, 4])).unwrap();
    assert!(d.extensions.is_none());
    // only people who are here are limited or paused
    assert_eq!(
        moderate(&s, 1, op::RESTRICTION_SET, limit_args(9, &[1]))
            .unwrap_err()
            .0,
        "target_not_member"
    );
}

#[test]
fn slow_mode_is_a_value_of_the_state_and_other_extensions_are_kept() {
    let mut s = crowd();
    let other = Value::Map(vec![(
        Value::Text("org.example.other".into()),
        m(vec![(0, Value::Bool(false)), (1, Value::Uint(1))]),
    )]);
    s.extensions = Some(other.clone());
    let set = |s: &GroupState, n| moderate(s, 3, op::SLOW_MODE_SET, m(vec![(0, Value::Uint(n))]));
    let on = set(&s, 30).unwrap();
    assert_eq!(on.moderation().slow_mode, Some(30));
    assert_eq!(GroupState::decode(&on.encode()).unwrap(), on);
    assert_eq!(set(&on, 0).unwrap().extensions, Some(other));
}

#[test]
fn a_client_without_these_operations_refuses_them_and_the_state_that_holds_them() {
    // What an older decoder does with an operation number and a critical extension it does not know: both are refused,
    // so it stops at the last state it understands. A group that never used a control has neither.
    let s = crowd();
    assert!(s.extensions.is_none());
    let next = |v: &str| {
        let mut x = moderate(&s, 1, op::MEMBER_BAN, person(9)).unwrap();
        let Some(Value::Map(m)) = &mut x.extensions else {
            panic!("no extension")
        };
        m[0].0 = Value::Text(v.into());
        GroupState::decode(&x.encode()).unwrap_err().0
    };
    assert_eq!(
        next("om.critical.group-moderation.v9"),
        "unknown_critical_extension"
    );
    let unknown = intent(&s, 27, 1, person(4)).unwrap_err().0;
    assert_eq!(unknown, "value_range");
}

// ------------------------------------------------------------------ genesis and reducer

#[test]
fn genesis_is_valid_and_encodes_for_the_codec() {
    let g = world();
    assert_eq!(g.state_version, 1);
    assert!(g.previous_state_hash.is_none());
    assert_eq!(g.mls_epoch_ref, 0);
    assert_eq!(g.governance.approval_threshold, 1);
    assert_eq!(GroupState::decode(&g.encode()).unwrap(), g);
    let admin = g.capabilities_of(&acct(CREATOR));
    for c in [
        "room.post",
        "room.invite",
        "room.manage_governance",
        "room.manage_roles",
    ] {
        assert!(admin.contains(c), "{c}");
    }
    // both roles may start a call (ADR-0382)
    assert!(admin.contains("room.start_call"));
}

#[test]
fn admit_chains_the_hash_and_the_new_member_gets_member_capabilities() {
    let g = world();
    let s2 = admit(&g, &acct(CREATOR), 2, 0x22, &[MEMBER]).unwrap();
    assert_eq!(s2.state_version, 2);
    assert_eq!(s2.previous_state_hash.as_deref(), Some(g.hash().as_slice()));
    assert_eq!(s2.mls_epoch_ref, 1);
    assert!(s2.capabilities_of(&acct(2)).contains("room.post"));
    assert!(s2.capabilities_of(&acct(2)).contains("room.start_call"));
    // Recommended (ADR-0189 section 3): anyone in the group can add people (invite), only admins admit
    assert!(s2.capabilities_of(&acct(2)).contains("room.invite"));
    assert!(
        !s2.capabilities_of(&acct(2))
            .contains("room.manage_admission")
    );
    // a Member cannot admit: room.manage_admission is not in the Member role
    assert_eq!(
        admit(&s2, &acct(2), 3, 0x33, &[MEMBER]).unwrap_err().0,
        "not_authorized"
    );
    // the same person twice, and an unknown role
    assert_eq!(
        admit(&s2, &acct(CREATOR), 2, 0x44, &[]).unwrap_err().0,
        "already_member"
    );
    assert_eq!(
        admit(&s2, &acct(CREATOR), 3, 0x33, &[0xee]).unwrap_err().0,
        "role_unknown"
    );
}

#[test]
fn an_intent_for_another_parent_or_epoch_is_refused() {
    let g = world();
    let i = intent(
        &g,
        op::PROFILE_SET,
        1,
        m(vec![(0, m(vec![(0, Value::Text("New".into()))]))]),
    )
    .unwrap();
    let s2 = apply(&g, &i, &acct(CREATOR), 1).unwrap();
    assert_eq!(s2.profile.name, "New");
    assert_eq!(
        apply(&s2, &i, &acct(CREATOR), 2).unwrap_err().0,
        "stale_parent"
    );
    assert_eq!(
        apply(&g, &i, &acct(CREATOR), 5).unwrap_err().0,
        "epoch_step"
    );
}

#[test]
fn remove_targets_an_exact_incarnation_and_takes_the_members_invites_and_seat() {
    let g = world();
    let s2 = admit(&g, &acct(CREATOR), 2, 0x22, &[MEMBER]).unwrap();
    let rm = |s: &GroupState, inc: u8| {
        let a = m(vec![(0, p_val(&acct(2))), (1, bytes(id16(inc)))]);
        intent(s, op::MEMBER_REMOVE, 1, a)
    };
    // ABA: a stale incarnation removes nothing
    assert_eq!(
        apply(&s2, &rm(&s2, 0x99).unwrap(), &acct(CREATOR), 2)
            .unwrap_err()
            .0,
        "target_not_member"
    );
    let s3 = apply(&s2, &rm(&s2, 0x22).unwrap(), &acct(CREATOR), 2).unwrap();
    assert!(s3.member(&acct(2)).is_none());
    // a Member may not remove
    let s2b = admit(&s2, &acct(CREATOR), 3, 0x33, &[MEMBER]).unwrap();
    assert_eq!(
        apply(&s2b, &rm(&s2b, 0x22).unwrap(), &acct(3), 3)
            .unwrap_err()
            .0,
        "not_authorized"
    );
}

#[test]
fn leave_is_self_only_and_the_last_member_cannot_leave() {
    let g = world();
    let s2 = admit(&g, &acct(CREATOR), 2, 0x22, &[MEMBER]).unwrap();
    let leave = |s: &GroupState, who: u8, inc: u8| {
        intent(
            s,
            op::MEMBER_LEAVE,
            3,
            m(vec![(0, p_val(&acct(who))), (1, bytes(id16(inc)))]),
        )
    };
    // nobody leaves on another's behalf
    assert_eq!(
        apply(&s2, &leave(&s2, 2, 0x22).unwrap(), &acct(CREATOR), 2)
            .unwrap_err()
            .0,
        "not_authorized"
    );
    let s3 = apply(&s2, &leave(&s2, 2, 0x22).unwrap(), &acct(2), 2).unwrap();
    assert_eq!(s3.membership.len(), 1);
    // the creator is the only member and the only governance principal
    assert_eq!(
        apply(&s3, &leave(&s3, 1, 0x11).unwrap(), &acct(CREATOR), 3)
            .unwrap_err()
            .0,
        "last_member"
    );
    // with another member present but governance held only by the creator, leaving would empty governance
    assert_eq!(
        apply(&s2, &leave(&s2, 1, 0x11).unwrap(), &acct(CREATOR), 2)
            .unwrap_err()
            .0,
        "governance_would_empty"
    );
}

fn sorted(grants: &[&str]) -> Vec<Value> {
    let mut v: Vec<Value> = grants.iter().map(|g| Value::Text(g.to_string())).collect();
    v.sort_by_key(encode);
    v.dedup();
    v
}

fn role_args(id: u8, grants: &[&str]) -> Value {
    m(vec![(
        0,
        m(vec![
            (0, bytes(id16(id))),
            (1, Value::Text("Mod".into())),
            (2, Value::Array(sorted(grants))),
        ]),
    )])
}

#[test]
fn role_edits_are_grants_inside_the_actors_ceiling() {
    let g = world();
    let mut s = admit(&g, &acct(CREATOR), 2, 0x22, &[MEMBER]).unwrap();
    // the creator defines a moderator role that may manage roles but not governance
    let i = intent(
        &s,
        op::ROLE_DEFINE,
        1,
        role_args(
            0xb0,
            &["room.post", "room.manage_roles", "room.remove_member"],
        ),
    )
    .unwrap();
    s = apply(&s, &i, &acct(CREATOR), 2).unwrap();
    let i = intent(
        &s,
        op::ROLE_ASSIGN,
        1,
        m(vec![
            (0, p_val(&acct(2))),
            (1, bytes(id16(0x22))),
            (2, Value::Array(vec![bytes(id16(0xb0))])),
        ]),
    )
    .unwrap();
    s = apply(&s, &i, &acct(CREATOR), 3).unwrap();
    // the moderator cannot mint what it does not hold, nor a protected capability
    for bad in [
        &["room.invite"][..],
        &["room.manage_governance"][..],
        &["room.post", "room.pin"][..],
    ] {
        let i = intent(&s, op::ROLE_DEFINE, 1, role_args(0xb1, bad)).unwrap();
        assert_eq!(
            apply(&s, &i, &acct(2), 4).unwrap_err().0,
            "role_exceeds_ceiling",
            "{bad:?}"
        );
    }
    // nor assign the Admin role (it is outside the ceiling), even to itself
    let i = intent(
        &s,
        op::ROLE_ASSIGN,
        1,
        m(vec![
            (0, p_val(&acct(2))),
            (1, bytes(id16(0x22))),
            (2, Value::Array(vec![bytes(id16(ADMIN))])),
        ]),
    )
    .unwrap();
    assert_eq!(
        apply(&s, &i, &acct(2), 4).unwrap_err().0,
        "role_exceeds_ceiling"
    );
    // within its ceiling it may define a narrower role
    let i = intent(&s, op::ROLE_DEFINE, 1, role_args(0xb2, &["room.post"])).unwrap();
    assert!(apply(&s, &i, &acct(2), 4).is_ok());
}

#[test]
fn unsupported_operations_and_evidence_kinds_are_refused_not_approximated() {
    let g = world();
    // `coordinator.replace` waits for a clock and a live succession this slice does not have
    let i = intent(
        &g,
        op::COORDINATOR_REPLACE,
        3,
        m(vec![(0, bytes(id16(0xd1))), (1, bytes(id16(0xd2)))]),
    )
    .unwrap();
    assert_eq!(
        apply(&g, &i, &acct(CREATOR), 1).unwrap_err().0,
        "unsupported_operation"
    );
    // an admin's device lets people in through a link; nobody redeems one alone (ADR-0373)
    let i = intent(
        &g,
        op::INVITE_LINK_REDEEM,
        5,
        m(vec![
            (0, bytes(id16(0x55))),
            (1, p_val(&acct(9))),
            (2, bytes(id16(0x99))),
            (3, Value::Uint(1)),
        ]),
    )
    .unwrap();
    assert_eq!(
        apply(&g, &i, &acct(CREATOR), 1).unwrap_err().0,
        "unsupported_operation"
    );
}

/// `control.invite_link.issue` by `who`, whose incarnation is `inc`.
fn link(s: &GroupState, who: &Principal, inc: &[u8], id: u8, uses: Option<u64>) -> Intent {
    let mut l = vec![
        (0, bytes(id16(id))),
        (1, p_val(who)),
        (2, bytes(inc.to_vec())),
        (3, Value::Uint(1)),
        (4, Value::Uint(1_900_000_000)),
    ];
    l.extend(uses.map(|n| (5, Value::Uint(n))));
    l.push((6, Value::Uint(0)));
    intent(s, op::INVITE_LINK_ISSUE, 1, m(vec![(0, m(l))])).unwrap()
}

fn admit_by(s: &GroupState, who: u8, id: u8) -> Result<GroupState, GroupError> {
    let mut e = vec![
        (0, p_val(&acct(who))),
        (1, bytes(id16(who))),
        (3, Value::Uint(1)),
        (4, bytes(id16(id))),
    ];
    e.sort_by_key(|(k, _)| *k);
    let i = intent(s, op::MEMBER_ADMIT, 1, m(e))?;
    apply(s, &i, &acct(CREATOR), s.mls_epoch_ref + 1)
}

fn act(s: &GroupState, i: &Intent, by: u8) -> Result<GroupState, GroupError> {
    apply(s, i, &acct(by), s.mls_epoch_ref + 1)
}

#[test]
fn a_link_is_the_issuers_own_and_never_lets_in_more_than_its_uses() {
    let g = world();
    let me = acct(CREATOR);
    let inc = g.member(&me).unwrap().incarnation.clone();
    let i = link(&g, &me, &inc, 0x55, Some(2));
    if g.policy.join_rule == 1 {
        assert_eq!(act(&g, &i, CREATOR).unwrap_err().0, "links_off");
    }
    let rule = intent(&g, op::ADMISSION_SET, 1, m(vec![(0, Value::Uint(3))])).unwrap();
    let g = act(&g, &rule, CREATOR).unwrap();
    // in another's name, or for another membership of the issuer
    let other = link(&g, &acct(9), &inc, 0x55, None);
    assert_eq!(
        act(&g, &other, CREATOR).unwrap_err().0,
        "invite_issuer_mismatch"
    );
    let old = link(&g, &me, &id16(0x99), 0x55, None);
    assert_eq!(
        act(&g, &old, CREATOR).unwrap_err().0,
        "invite_issuer_mismatch"
    );
    let g = act(&g, &link(&g, &me, &inc, 0x55, Some(2)), CREATOR).unwrap();
    assert_eq!(admit_by(&g, 2, 0x56).unwrap_err().0, "link_unknown");
    let g = admit_by(&g, 2, 0x55).unwrap();
    assert_eq!(g.invites[0].uses, 1);
    let g = admit_by(&g, 3, 0x55).unwrap();
    assert_eq!(admit_by(&g, 4, 0x55).unwrap_err().0, "link_spent");
    // whoever came in may not end it, whatever they claim; the issuer may, as its author alone
    let end = |kind| {
        intent(
            &g,
            op::INVITE_LINK_REVOKE,
            kind,
            m(vec![(0, bytes(id16(0x55)))]),
        )
        .unwrap()
    };
    for kind in [1, 3] {
        assert_eq!(act(&g, &end(kind), 2).unwrap_err().0, "not_authorized");
    }
    assert!(act(&g, &end(3), CREATOR).unwrap().invites.is_empty());
    let g = act(&g, &end(1), CREATOR).unwrap();
    assert!(g.invites.is_empty());
    assert_eq!(admit_by(&g, 4, 0x55).unwrap_err().0, "link_unknown");
}

#[test]
fn links_end_when_the_group_goes_back_to_invitations_only() {
    let g = world();
    let me = acct(CREATOR);
    let inc = g.member(&me).unwrap().incarnation.clone();
    let rule = |g: &GroupState, r| {
        let i = intent(g, op::ADMISSION_SET, 1, m(vec![(0, Value::Uint(r))])).unwrap();
        act(g, &i, CREATOR).unwrap()
    };
    let g = rule(&g, 3);
    let g = act(&g, &link(&g, &me, &inc, 0x55, None), CREATOR).unwrap();
    let g = rule(&g, 2);
    assert_eq!(g.invites.len(), 1);
    assert!(rule(&g, 1).invites.is_empty());
}

/// `governance.set` naming `who` with this threshold, and this coordinator succession.
fn govern(s: &GroupState, who: &[u8], threshold: u64, devices: &[u8]) -> Intent {
    let mut p: Vec<Value> = who.iter().map(|n| p_val(&acct(*n))).collect();
    p.sort_by_key(encode);
    let args = m(vec![
        (
            0,
            m(vec![(0, Value::Array(p)), (1, Value::Uint(threshold))]),
        ),
        (
            1,
            Value::Array(devices.iter().map(|d| bytes(id16(*d))).collect()),
        ),
    ]);
    intent(s, op::GOVERNANCE_SET, 1, args).unwrap()
}

#[test]
fn governance_is_set_by_whoever_is_in_charge_and_only_to_members() {
    let g = world();
    let s = admit(&g, &acct(CREATOR), 2, 0x22, &[ADMIN]).unwrap();
    let s = admit(&s, &acct(CREATOR), 3, 0x33, &[MEMBER]).unwrap();
    let e = |i: &Intent, by: u8| apply(&s, i, &acct(by), 3).unwrap_err().0;
    let hand = govern(&s, &[CREATOR, 2], 1, &[0xd2, 0xd1]);
    // an appointed admin holds the role but not the seat, and a member neither
    assert_eq!(e(&hand, 2), "not_authorized");
    assert_eq!(e(&hand, 3), "not_authorized");
    assert_eq!(
        e(&govern(&s, &[CREATOR, 9], 1, &[0xd1]), CREATOR),
        "governance_principal_not_member"
    );
    // no build collects a second approval, so nobody may ask for one
    assert_eq!(
        e(&govern(&s, &[CREATOR, 2], 2, &[0xd1]), CREATOR),
        "quorum_not_supported"
    );
    // a seat without the role could not appoint anyone: the group would lose its last full admin
    assert_eq!(e(&govern(&s, &[3], 1, &[0xd3]), CREATOR), "last_admin");
    // adding someone is not a reduction, whatever the intent claims (T-161)
    let mut lying = hand.clone();
    lying.reducing = true;
    assert_eq!(e(&lying, CREATOR), "reducing_flag_mismatch");

    let two = apply(&s, &hand, &acct(CREATOR), 3).unwrap();
    assert_eq!(two.governance.principals.len(), 2);
    assert_eq!(two.coordinator_succession, vec![id16(0xd2), id16(0xd1)]);
    assert_eq!(GroupState::decode(&two.encode()).unwrap(), two);
    // now the creator may go, and the successor holds the whole of it
    let left = apply(
        &two,
        &intent(
            &two,
            op::MEMBER_LEAVE,
            3,
            m(vec![(0, p_val(&acct(CREATOR))), (1, bytes(id16(0x11)))]),
        )
        .unwrap(),
        &acct(CREATOR),
        4,
    )
    .unwrap();
    assert_eq!(left.governance.principals, vec![acct(2)]);
    assert!(
        left.capabilities_of(&acct(2))
            .contains("room.manage_governance")
    );
}

#[test]
fn the_product_cap_on_people_is_the_wire_cap() {
    assert_eq!(PRODUCT_MEMBER_CAP, 512);
    let mut s = world();
    let mut one = s.membership[0].clone();
    one.role_ids.clear();
    for n in s.membership.len()..PRODUCT_MEMBER_CAP {
        let mut m = one.clone();
        m.principal.id[..2].copy_from_slice(&(n as u16).to_be_bytes());
        m.principal.id[2] = 0xee;
        m.incarnation[..2].copy_from_slice(&(n as u16).to_be_bytes());
        m.incarnation[2] = 0xee;
        s.membership.push(m);
    }
    s.normalize();
    validate_state(&s).unwrap();
    assert_eq!(
        admit(&s, &acct(CREATOR), 200, 0xf0, &[MEMBER])
            .unwrap_err()
            .0,
        "group_full"
    );
}

// ------------------------------------------------------------------ persistence

#[test]
fn the_head_persists_in_app_state_and_survives_a_profile_round_trip() {
    let g = world();
    let mut app = AppState::default();
    app.group_install_genesis(&g).unwrap();
    assert_eq!(app.group_install_genesis(&g).unwrap_err().0, "group_exists");
    let i = intent(
        &g,
        op::PROFILE_SET,
        1,
        m(vec![(0, m(vec![(0, Value::Text("Renamed".into()))]))]),
    )
    .unwrap();
    let next = app.group_apply(&i, &acct(CREATOR), 1).unwrap();
    // a replay of the same intent is stale against the new head and changes nothing
    assert_eq!(
        app.group_apply(&i, &acct(CREATOR), 1).unwrap_err().0,
        "stale_parent"
    );
    assert_eq!(app.group(&g.conversation_id).unwrap().unwrap(), next);

    let json = serde_json::to_string(&app).unwrap();
    let back: AppState = serde_json::from_str(&json).unwrap();
    assert_eq!(back.group(&g.conversation_id).unwrap().unwrap(), next);
    // a corrupted record is noticed, not trusted
    let mut bad = back.clone();
    bad.groups.values_mut().next().unwrap().head_hash = "00".repeat(32);
    assert_eq!(
        bad.group(&g.conversation_id).unwrap_err().0,
        "record_corrupt"
    );
    // an older record without the field loads with no groups
    let mut j: J = serde_json::from_str(&json).unwrap();
    j.as_object_mut().unwrap().remove("groups");
    let old: AppState = serde_json::from_value(j).unwrap();
    assert!(old.groups.is_empty());
}

#[test]
fn a_claim_to_take_something_away_is_recomputed_not_believed() {
    let g = world();
    let s = admit(&g, &acct(CREATOR), 2, 0x22, &[ADMIN]).unwrap();
    let assign = |roles: &[u8], reducing: bool| {
        let args = m(vec![
            (0, p_val(&acct(2))),
            (1, bytes(id16(0x22))),
            (
                2,
                Value::Array(roles.iter().map(|r| bytes(id16(*r))).collect()),
            ),
        ]);
        let mut i = intent(&s, op::ROLE_ASSIGN, 1, args).unwrap();
        i.reducing = reducing;
        apply(&s, &i, &acct(CREATOR), 2)
            .map(|_| ())
            .map_err(|e| e.0)
    };
    let lie = Err("reducing_flag_mismatch");
    // a role this person did not have is not a reduction; one role instead of another is not either
    assert_eq!(assign(&[ADMIN, MEMBER], true), lie);
    assert_eq!(assign(&[MEMBER], true), lie);
    assert_eq!(assign(&[MEMBER], false), Ok(()));
    // nothing more than before is one, and saying nothing about it is always allowed
    assert_eq!(assign(&[ADMIN], true), Ok(()));
    assert_eq!(assign(&[ADMIN], false), Ok(()));
}

// ------------------------------------------------------------------ binding order key

#[test]
fn who_sequences_is_read_from_the_group_not_from_the_label() {
    let g = world();
    let first = g.coordinator_succession[0].clone();
    let mk = |kind: u64, reducing: bool, device: Vec<u8>| Binding {
        conversation_id: g.conversation_id.clone(),
        binding_kind: kind,
        reducing,
        previous_state_hash: g.hash().to_vec(),
        previous_state_version: g.state_version,
        previous_mls_epoch: 0,
        resulting_mls_epoch: 1,
        intent_hash: Some(vec![2; 32]),
        mls_commit_hash: vec![3; 32],
        resulting_state_hash: vec![4; 32],
        committer_device: device,
        has_readded: false,
    };
    let rank = |b: &Binding| converge::Rank::of(b, b"x", &g);
    let by_first = mk(1, true, first.clone());
    // another member's reduction labelled "sequenced", from the lowest possible DeviceID
    let posing = mk(1, true, id16(0));
    assert!(posing.ordering_key(b"x") < by_first.ordering_key(b"x"));
    assert!(rank(&by_first) < rank(&posing));
    assert_eq!(rank(&posing), rank(&mk(2, true, id16(0))));
    assert!(rank(&posing) < rank(&mk(1, false, first)));
}

#[test]
fn the_ordering_key_ranks_reduction_then_sequenced_then_device_then_hash() {
    let mk = |kind: u64, reducing: bool, dev: u8| Binding {
        conversation_id: vec![9; 32],
        binding_kind: kind,
        reducing,
        previous_state_hash: vec![1; 32],
        previous_state_version: 1,
        previous_mls_epoch: 0,
        resulting_mls_epoch: 1,
        intent_hash: Some(vec![2; 32]),
        mls_commit_hash: vec![3; 32],
        resulting_state_hash: vec![4; 32],
        committer_device: id16(dev),
        has_readded: false,
    };
    let k = |b: &Binding| b.ordering_key(b"x");
    assert!(
        k(&mk(2, true, 9)) < k(&mk(1, false, 1)),
        "a reduction beats a non-reduction"
    );
    assert!(
        k(&mk(1, true, 9)) < k(&mk(2, true, 1)),
        "a coordinator-sequenced Commit beats a direct one"
    );
    assert!(
        k(&mk(1, true, 1)) < k(&mk(1, true, 2)),
        "then the lower committer DeviceID"
    );
}

// ------------------------------------------------------------------ property

#[derive(Clone, Debug)]
enum Step {
    Admit(u8, u8, bool),
    Remove(u8, u8),
    Leave(u8),
    Profile(u8),
    Define(u8, u8),
    Assign(u8, u8),
    /// Operation 17 to 23 on this person, with these limits.
    Moderate(u8, u8, u8),
}

fn step() -> impl Strategy<Value = Step> {
    prop_oneof![
        (2u8..8, 0u8..4, any::<bool>()).prop_map(|(a, b, c)| Step::Admit(a, b, c)),
        (1u8..8, 0u8..4).prop_map(|(a, b)| Step::Remove(a, b)),
        (1u8..8).prop_map(Step::Leave),
        (0u8..8).prop_map(Step::Profile),
        (0u8..8, 0u8..8).prop_map(|(a, b)| Step::Define(a, b)),
        (1u8..8, 0u8..4).prop_map(|(a, b)| Step::Assign(a, b)),
        (0u8..7, 1u8..8, 1u8..16).prop_map(|(o, w, l)| Step::Moderate(o, w, l)),
    ]
}

const CAP_POOL: [&str; 7] = [
    "room.post",
    "room.pin",
    "room.invite",
    "room.manage_roles",
    "room.manage_admission",
    "room.remove_member",
    "room.manage_governance",
];

proptest! {
    #![proptest_config(ProptestConfig::with_cases(64))]

    /// A sequence of intents, applied by arbitrary actors, never breaks the state rules: every Ok result validates,
    /// chains to its parent's hash, advances version and epoch by one, and re-decodes to itself.
    #[test]
    fn valid_intent_sequences_never_break_the_state_rules(steps in proptest::collection::vec((1u8..8, step()), 1..40)) {
        let mut s = world();
        for (actor, st) in steps {
            let actor = acct(actor);
            let role = |n: u8| id16([ADMIN, MEMBER, 0xb0, 0xb1][(n % 4) as usize]);
            let built = match st {
                Step::Admit(w, inc, as_admin) => intent(
                    &s, op::MEMBER_ADMIT, 1,
                    admit_args(&acct(w), 0x20 + inc, &[if as_admin { ADMIN } else { MEMBER }]),
                ),
                Step::Remove(w, inc) => intent(&s, op::MEMBER_REMOVE, 1,
                    m(vec![(0, p_val(&acct(w))), (1, bytes(id16(0x20 + inc)))])),
                Step::Leave(w) => {
                    let inc = s.member(&acct(w)).map(|x| x.incarnation.clone()).unwrap_or(id16(0));
                    intent(&s, op::MEMBER_LEAVE, 3, m(vec![(0, p_val(&acct(w))), (1, bytes(inc))]))
                }
                Step::Profile(n) => intent(&s, op::PROFILE_SET, 1,
                    m(vec![(0, m(vec![(0, Value::Text(format!("g{n}")))]))])),
                Step::Define(idn, mask) => {
                    let grants: Vec<&str> = CAP_POOL.iter().enumerate()
                        .filter(|(i, _)| mask & (1 << (i % 3)) != 0 || *i == (mask as usize % 7))
                        .map(|(_, c)| *c).collect();
                    intent(&s, op::ROLE_DEFINE, 1, role_args(0xb0 + idn % 2, &grants))
                }
                Step::Assign(w, rn) => {
                    let inc = s.member(&acct(w)).map(|x| x.incarnation.clone()).unwrap_or(id16(0));
                    intent(&s, op::ROLE_ASSIGN, 1, m(vec![
                        (0, p_val(&acct(w))), (1, bytes(inc)), (2, Value::Array(vec![bytes(role(rn))])),
                    ]))
                }
                Step::Moderate(o, w, l) => {
                    let kinds: Vec<u64> = (1..=4).filter(|k| l & (1 << (k - 1)) != 0).collect();
                    let o = op::MEMBER_BAN + o as u64;
                    let args = match o {
                        op::SLOW_MODE_SET => m(vec![(0, Value::Uint(l as u64 - 1))]),
                        op::RESTRICTION_TIMEOUT => m(vec![(0, p_val(&acct(w))), (1, Value::Uint(50))]),
                        op::RESTRICTION_SET | op::RESTRICTION_LIFT => limit_args(w, &kinds),
                        _ => m(vec![(0, p_val(&acct(w)))]),
                    };
                    intent(&s, o, 1, args)
                }
            };
            let Ok(i) = built else { continue };
            if let Ok(next) = apply(&s, &i, &actor, s.mls_epoch_ref + 1) {
                prop_assert!(validate_state(&next).is_ok());
                let parent_hash = s.hash();
                prop_assert_eq!(next.previous_state_hash.as_deref(), Some(parent_hash.as_slice()));
                prop_assert_eq!(next.state_version, s.state_version + 1);
                prop_assert_eq!(next.mls_epoch_ref, s.mls_epoch_ref + 1);
                prop_assert!(!next.membership.is_empty());
                let x = next.moderation();
                prop_assert!(next.membership.iter().all(|p| !x.banned(&p.principal)));
                prop_assert!(next.governance.principals.iter().any(|p| x.timeout(p).is_none()));
                prop_assert!(next.membership.len() <= PRODUCT_MEMBER_CAP);
                prop_assert_eq!(GroupState::decode(&next.encode()).unwrap(), next.clone());
                // a protected capability is never in the ceiling of a member who is not a governance principal
                for mem in &next.membership {
                    if !next.governance.principals.contains(&mem.principal) {
                        let c = next.ceiling_of(&mem.principal);
                        prop_assert!(!c.contains("room.manage_governance") && !c.contains("room.manage_security_policy"));
                    }
                }
                s = next;
            }
        }
    }
}
