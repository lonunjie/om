// SPDX-License-Identifier: MPL-2.0
//! The in-place limit-only move from profile 3 to profile 4 (ADR-0328) on the real engine (stock OpenMLS
//! 0.10.0-rc.2): the coordinator prepares it with `prepare_limit_move`, another device applies it with
//! `apply_limit_move`, and both end on profile 4 in the same group with the same secrets. A move to a lower limit, a
//! tampered Commit, a Commit that sets other extensions, a wrong key and a replay are refused with no state change,
//! and an ordinary `process_commit` still refuses every settings Commit.
#![cfg(feature = "groups-openmls")]

use om_core::crypto::profile::CURRENT;
use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;
use om_core::crypto::sig::DeviceSigner;
use om_core::groups::GroupError;
use om_core::groups::binding::{
    BindingParams, KIND_MIGRATION, binding_body, mls_commit_hash, sign_binding,
};
use om_core::groups::migration::*;
use om_core::groups::mls::*;
use om_core::groups::openmls::OpenMlsGroupCrypto;

const GID: &[u8] = &[0x7b; 24];
const CTX: &[u8] = &[5; 32];
const CONV: [u8; 32] = [3; 32];
const STATE: [u8; 32] = [4; 32];
const P3: u64 = HYBRID_PQ_DRAFT_GROUP_PROFILE;
const P4: u64 = HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE;
const MID: [u8; 16] = [8; 16];

struct D {
    e: OpenMlsGroupCrypto,
    rng: InsecureTestRng,
    signer: DeviceSigner,
}
impl D {
    fn new(n: u8) -> D {
        let mut rng = InsecureTestRng::from_label(&[b'm', n]);
        D {
            e: OpenMlsGroupCrypto::new(&[n; 16]).unwrap(),
            signer: DeviceSigner::generate(&mut rng),
            rng,
        }
    }
}
macro_rules! env {
    ($d:expr) => {
        &mut CryptoEnv {
            rng: &mut $d.rng,
            now_ms: 0,
        }
    };
}

/// Coordinator `a` and member `b` in one profile-3 group at epoch 1.
fn world() -> (D, D) {
    let (mut a, mut b) = (D::new(0xa1), D::new(0xb1));
    a.e.create_group_for(env!(a), GID, CTX, P3).unwrap();
    let kb = b.e.key_package_for(env!(b), P3).unwrap();
    let p = a.e.add_commit(env!(a), GID, &[kb.bytes]).unwrap();
    a.e.merge_pending(GID).unwrap();
    b.e.process_welcome(env!(b), &p.welcome.unwrap()).unwrap();
    (a, b)
}

fn leaves() -> Vec<Vec<u8>> {
    vec![vec![0xa1; 16], vec![0xb1; 16]]
}

fn old(leaves: &[Vec<u8>], profile: u64, epoch: u64) -> OldGroup<'_> {
    OldGroup {
        conversation_id: &CONV,
        state_hash: STATE,
        state_version: 7,
        mls_group_id: GID,
        mls_epoch: epoch,
        profile,
        leaves,
    }
}

fn pins(id: u64) -> Option<GroupPins> {
    registry_pins(id)
}

fn policy() -> Policy<'static> {
    Policy {
        registry: CURRENT,
        pins: &pins,
        floor: 0,
        forbidden: &[],
    }
}

/// What `b` holds: profile, epoch and a secret, to show nothing changed.
fn view(d: &D) -> (u64, u64, Vec<u8>) {
    (
        d.e.group_profile(GID).unwrap(),
        d.e.epoch(GID).unwrap(),
        d.e.export_secret(GID, "om-test", b"x", 32).unwrap(),
    )
}

fn apply(
    b: &mut D,
    key: &[u8],
    mv: &LimitMove,
    profile: u64,
    epoch: u64,
) -> Result<u64, GroupError> {
    let l = leaves();
    let key = key.to_vec();
    let mut env = CryptoEnv {
        rng: &mut b.rng,
        now_ms: 0,
    };
    apply_limit_move(
        &mut b.e,
        &mut env,
        &|_| Some(key.clone()),
        &mv.signed_record,
        &mv.signed_binding,
        &mv.commit,
        &old(&l, profile, epoch),
        &policy(),
    )
    .map(|(g, _)| g)
}

/// A record, binding and settings Commit built by hand, as a dishonest coordinator would, bypassing the sender's checks.
fn forge(a: &mut D, from: u64, to: u64, epoch: u64, extensions: &[(u16, Vec<u8>)]) -> LimitMove {
    let me = vec![0xa1; 16];
    let record = Migration {
        conversation_id: CONV.to_vec(),
        migration_id: MID,
        previous_state_hash: STATE,
        previous_state_version: 7,
        previous_mls_epoch: epoch,
        old_mls_group_id: GID.to_vec(),
        from_profile: from,
        to_profile: to,
        to_ciphersuite: 0x0010,
        new_mls_group_id: GID.to_vec(),
        old_group_retention: RETENTION_MIN,
        set_aside_devices: vec![],
    };
    let signed_record = sign_migration(&a.signer, &me, &record.body().unwrap(), [1; 32]);
    let hash = Migration::hash_of_body(&record.body().unwrap());
    let commit =
        a.e.settings_commit(env!(a), GID, extensions)
            .unwrap()
            .commit;
    let body = binding_body(&BindingParams {
        conversation_id: CONV.to_vec(),
        binding_kind: KIND_MIGRATION,
        reducing: false,
        previous_state_hash: STATE,
        previous_state_version: 7,
        previous_mls_epoch: epoch,
        resulting_mls_epoch: epoch + 1,
        intent_hash: Some(hash),
        mls_commit_hash: mls_commit_hash(&commit),
        resulting_state_hash: STATE,
        committer_device: me.clone(),
        readded_devices: vec![],
    })
    .unwrap();
    LimitMove {
        signed_binding: sign_binding(&a.signer, &me, &body, [2; 32]),
        signed_record,
        commit,
    }
}

fn prepare(a: &mut D, profile: u64, to: u64, epoch: u64) -> Result<LimitMove, GroupError> {
    let l = leaves();
    let mut env = CryptoEnv {
        rng: &mut a.rng,
        now_ms: 0,
    };
    prepare_limit_move(
        &mut a.e,
        &mut env,
        &a.signer,
        &old(&l, profile, epoch),
        &policy(),
        to,
        MID,
    )
}

#[test]
fn a_profile_3_room_moves_in_place_to_profile_4_and_both_ends_agree() {
    let (mut a, mut b) = world();
    let a_key = a.signer.public();
    let mv = prepare(&mut a, P3, P4, 1).unwrap();
    assert_eq!(
        a.e.group_profile(GID).unwrap(),
        P3,
        "nothing moves until the Commit is canonical"
    );
    a.e.merge_pending(GID).unwrap();
    assert_eq!(
        apply(&mut b, &a_key, &mv, P3, 1),
        Ok(2),
        "group generation 2"
    );
    assert_eq!(
        view(&a),
        view(&b),
        "one group, one profile, one epoch, one secret"
    );
    assert_eq!((view(&b).0, view(&b).1), (P4, 2));
    // the GroupContext states profile 4 and the migration that moved it, and keeps the Room context unchanged
    let ext = b.e.group_extensions(GID).unwrap();
    let stated = ext.iter().find(|(t, _)| *t == EXT_GROUP_PROFILE).unwrap();
    assert_eq!(
        GroupProfileExt::decode(&stated.1).unwrap(),
        GroupProfileExt {
            profile_id: P4,
            migration_id: Some(MID)
        }
    );
    assert!(ext.iter().any(|(t, c)| *t != EXT_GROUP_PROFILE && c == CTX));
    // the group keeps working: messages, a self-update
    let ct = b.e.encrypt_application(env!(b), GID, b"after").unwrap();
    assert_eq!(
        a.e.decrypt_application(GID, &ct).unwrap().plaintext,
        b"after"
    );
    let up = b.e.update_commit(env!(b), GID).unwrap();
    b.e.merge_pending(GID).unwrap();
    a.e.process_commit(env!(a), GID, &up.commit).unwrap();
    assert_eq!(a.e.group_profile(GID).unwrap(), P4);
    // a new device still joins (its KeyPackage meets the capabilities the settings Commit requires) and reads profile 4
    let mut c = D::new(0xc1);
    let kc = c.e.key_package_for(env!(c), P4).unwrap();
    let add = a.e.add_commit(env!(a), GID, &[kc.bytes]).unwrap();
    a.e.merge_pending(GID).unwrap();
    b.e.process_commit(env!(b), GID, &add.commit).unwrap();
    c.e.process_welcome(env!(c), &add.welcome.unwrap()).unwrap();
    assert_eq!(c.e.group_profile(GID).unwrap(), P4);
    assert_eq!(
        c.e.group_extensions(GID).unwrap(),
        b.e.group_extensions(GID).unwrap()
    );
    // replaying the move is refused (its parent is gone), and changes nothing
    let before = view(&b);
    assert!(apply(&mut b, &a_key, &mv, P4, 4).is_err());
    assert_eq!(view(&b), before);
}

#[test]
fn the_sender_refuses_anything_but_a_raise() {
    let (mut a, _) = world();
    assert_eq!(
        prepare(&mut a, P3, P3, 1),
        Err(GroupError("not_a_limit_raise"))
    );
    assert_eq!(
        prepare(&mut a, P3, CLASSICAL_GROUP_PROFILE, 1),
        Err(GroupError("not_a_limit_raise"))
    );
    assert_eq!(
        prepare(&mut a, P3, 99, 1),
        Err(GroupError("not_a_limit_raise"))
    );
    assert_eq!(
        prepare(&mut a, P4, P3, 1),
        Err(GroupError("not_a_limit_raise"))
    );
    assert_eq!(prepare(&mut a, P3, P4, 0), Err(GroupError("stale_parent")));
    assert!(
        a.e.pending(GID).unwrap().is_none(),
        "nothing was left pending"
    );
}

#[test]
fn a_move_back_down_is_refused_and_changes_nothing() {
    let (mut a, mut b) = world();
    let a_key = a.signer.public();
    let mv = prepare(&mut a, P3, P4, 1).unwrap();
    a.e.merge_pending(GID).unwrap();
    apply(&mut b, &a_key, &mv, P3, 1).unwrap();
    // a dishonest coordinator forges the way back to profile 3 (same suite, so its engine makes the Commit)
    let mut down = a.e.group_extensions(GID).unwrap();
    for (t, c) in &mut down {
        if *t == EXT_GROUP_PROFILE {
            *c = GroupProfileExt {
                profile_id: P3,
                migration_id: Some(MID),
            }
            .encode();
        }
    }
    let fake = forge(&mut a, P4, P3, 2, &down);
    let before = view(&b);
    assert_eq!(
        apply(&mut b, &a_key, &fake, P4, 2),
        Err(GroupError("migration_limit_lowered"))
    );
    assert_eq!(view(&b), before);
    // the downgrade Commit through the ordinary path is refused too
    assert_eq!(
        b.e.process_commit(env!(b), GID, &fake.commit),
        Err(MlsError("settings_change_refused"))
    );
    assert_eq!(view(&b), before);
}

#[test]
fn a_tampered_or_mismatched_move_is_refused_and_changes_nothing() {
    let (mut a, mut b) = world();
    let a_key = a.signer.public();
    let before = view(&b);
    let mv = prepare(&mut a, P3, P4, 1).unwrap();
    // a flipped byte in the Commit no longer matches the signed binding
    let mut t = mv.clone();
    let n = t.commit.len() - 5;
    t.commit[n] ^= 1;
    assert_eq!(
        apply(&mut b, &a_key, &t, P3, 1),
        Err(GroupError("commit_hash_mismatch"))
    );
    // the wrong committer key
    let other = D::new(0xee).signer.public();
    assert_eq!(
        apply(&mut b, &other, &mv, P3, 1),
        Err(GroupError("bad_signature"))
    );
    // a parent this device does not hold
    assert_eq!(
        apply(&mut b, &a_key, &mv, P3, 0),
        Err(GroupError("stale_parent"))
    );
    // the record says 3 to 4, but the signed Commit also drops the Room context
    a.e.discard_pending(GID).unwrap();
    let only_profile = vec![(
        EXT_GROUP_PROFILE,
        GroupProfileExt {
            profile_id: P4,
            migration_id: Some(MID),
        }
        .encode(),
    )];
    let fake = forge(&mut a, P3, P4, 1, &only_profile);
    assert_eq!(
        apply(&mut b, &a_key, &fake, P3, 1),
        Err(GroupError("settings_change_refused"))
    );
    // the record says 3 to 4, but the Commit names another migration
    a.e.discard_pending(GID).unwrap();
    let mut other_id = a.e.group_extensions(GID).unwrap();
    for (t, c) in &mut other_id {
        if *t == EXT_GROUP_PROFILE {
            *c = GroupProfileExt {
                profile_id: P4,
                migration_id: Some([9; 16]),
            }
            .encode();
        }
    }
    let fake = forge(&mut a, P3, P4, 1, &other_id);
    assert_eq!(
        apply(&mut b, &a_key, &fake, P3, 1),
        Err(GroupError("settings_change_refused"))
    );
    assert_eq!(view(&b), before, "no refused move changed anything");
    // and the honest move still applies afterwards
    a.e.discard_pending(GID).unwrap();
    let mv = prepare(&mut a, P3, P4, 1).unwrap();
    a.e.merge_pending(GID).unwrap();
    assert_eq!(apply(&mut b, &a_key, &mv, P3, 1), Ok(2));
    assert_eq!(view(&a), view(&b));
}
