// SPDX-License-Identifier: MPL-2.0
//! Groups on the hybrid post-quantum profile 3 (ADR-0306): the real engine (stock OpenMLS 0.10.0-rc.2) makes the group
//! on the draft suite 0x0010 and states the profile in `om.group_profile`, KeyPackages follow the profile's suite, and
//! a KeyPackage of the other suite cannot join. The classical profile 2 keeps working beside it.
#![cfg(feature = "groups-openmls")]

use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;
use om_core::groups::migration::{CLASSICAL_GROUP_PROFILE, HYBRID_PQ_DRAFT_GROUP_PROFILE};
use om_core::groups::mls::*;
use om_core::groups::openmls::{OpenMlsGroupCrypto, OpenMlsLoader};

const GID: &[u8] = &[0x7b; 24];
const CTX: &[u8] = &[5; 32];
const PQ: u64 = HYBRID_PQ_DRAFT_GROUP_PROFILE;

struct D {
    e: OpenMlsGroupCrypto,
    rng: InsecureTestRng,
}
impl D {
    fn new(n: u8) -> D {
        D {
            e: OpenMlsGroupCrypto::new(&[n; 16]).unwrap(),
            rng: InsecureTestRng::from_label(&[b'p', n]),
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

/// The cipher suite a serialized KeyPackage names: RFC 9420 KeyPackage starts `version(2) cipher_suite(2)`.
fn suite(kp: &[u8]) -> u16 {
    u16::from_be_bytes([kp[2], kp[3]])
}

fn pq_world() -> (D, D) {
    let (mut a, mut b) = (D::new(0xa1), D::new(0xb1));
    a.e.create_group_for(env!(a), GID, CTX, PQ).unwrap();
    let kb = b.e.key_package_for(env!(b), PQ).unwrap();
    assert_eq!(
        suite(&kb.bytes),
        0x0010,
        "a profile-3 KeyPackage is on the draft suite"
    );
    let p = a.e.add_commit(env!(a), GID, &[kb.bytes]).unwrap();
    a.e.merge_pending(GID).unwrap();
    let (gid, info) = b.e.process_welcome(env!(b), &p.welcome.unwrap()).unwrap();
    assert_eq!((gid.as_slice(), info.epoch), (GID, 1));
    (a, b)
}

#[test]
fn a_profile_3_group_runs_on_the_draft_suite_and_both_ends_read_its_profile() {
    let (mut a, mut b) = pq_world();
    assert_eq!(a.e.group_profile(GID).unwrap(), PQ);
    assert_eq!(
        b.e.group_profile(GID).unwrap(),
        PQ,
        "the joiner reads it from the GroupContext"
    );
    let x = a.e.export_secret(GID, "om-test", b"ctx", 32).unwrap();
    assert_eq!(b.e.export_secret(GID, "om-test", b"ctx", 32).unwrap(), x);
    let ct = a.e.encrypt_application(env!(a), GID, b"hello").unwrap();
    let d = b.e.decrypt_application(GID, &ct).unwrap();
    assert_eq!(
        (d.plaintext.as_slice(), d.sender),
        (&b"hello"[..], vec![0xa1; 16])
    );
    // a self-update and a further Add keep the profile and the shared secrets
    let up = b.e.update_commit(env!(b), GID).unwrap();
    b.e.merge_pending(GID).unwrap();
    a.e.process_commit(env!(a), GID, &up.commit).unwrap();
    let mut c = D::new(0xc1);
    let kc = c.e.key_package_for(env!(c), PQ).unwrap();
    let p = a.e.add_commit(env!(a), GID, &[kc.bytes]).unwrap();
    a.e.merge_pending(GID).unwrap();
    b.e.process_commit(env!(b), GID, &p.commit).unwrap();
    c.e.process_welcome(env!(c), &p.welcome.unwrap()).unwrap();
    let x3 = a.e.export_secret(GID, "om-test", b"ctx", 32).unwrap();
    for d in [&b, &c] {
        assert_eq!(d.e.group_profile(GID).unwrap(), PQ);
        assert_eq!(d.e.export_secret(GID, "om-test", b"ctx", 32).unwrap(), x3);
    }
    let ct = c.e.encrypt_application(env!(c), GID, b"back").unwrap();
    assert_eq!(
        a.e.decrypt_application(GID, &ct).unwrap().plaintext,
        b"back"
    );
}

#[test]
fn a_key_package_of_the_other_suite_cannot_join() {
    let (mut a, _b) = pq_world();
    let mut c = D::new(0xc1);
    let classical =
        c.e.key_package_for(env!(c), CLASSICAL_GROUP_PROFILE)
            .unwrap();
    assert_eq!(suite(&classical.bytes), 0x0001);
    assert!(a.e.add_commit(env!(a), GID, &[classical.bytes]).is_err());
    // and the other way round: a classical group refuses a profile-3 KeyPackage
    let mut k = D::new(0xd1);
    k.e.create_group(env!(k), &[1; 24], CTX).unwrap();
    let pq = c.e.key_package_for(env!(c), PQ).unwrap();
    assert!(k.e.add_commit(env!(k), &[1; 24], &[pq.bytes]).is_err());
}

#[test]
fn a_classical_group_states_nothing_and_reads_as_profile_2() {
    let (mut a, mut b) = (D::new(0xa1), D::new(0xb1));
    a.e.create_group(env!(a), GID, CTX).unwrap();
    let kb = b.e.key_package(env!(b)).unwrap();
    assert_eq!(suite(&kb.bytes), 0x0001);
    let p = a.e.add_commit(env!(a), GID, &[kb.bytes]).unwrap();
    a.e.merge_pending(GID).unwrap();
    b.e.process_welcome(env!(b), &p.welcome.unwrap()).unwrap();
    assert_eq!(a.e.group_profile(GID).unwrap(), CLASSICAL_GROUP_PROFILE);
    assert_eq!(b.e.group_profile(GID).unwrap(), CLASSICAL_GROUP_PROFILE);
}

#[test]
fn profiles_without_a_group_suite_are_refused() {
    let mut a = D::new(0xa1);
    // 4 is profile 3 with a higher limit (ADR-0324) and runs; 99 has no registry entry
    for p in [0, 1, 99, 65535] {
        assert_eq!(
            a.e.key_package_for(env!(a), p).unwrap_err(),
            MlsError("profile_unsupported"),
            "profile {p}"
        );
        assert_eq!(
            a.e.create_group_for(env!(a), GID, CTX, p).unwrap_err(),
            MlsError("profile_unsupported"),
            "profile {p}"
        );
    }
}

#[test]
fn a_restored_engine_keeps_the_profile_3_group() {
    let (mut a, b) = pq_world();
    let snap = b.e.snapshot();
    let mut b2 = D {
        e: <OpenMlsLoader as GroupCryptoLoader>::restore(&snap).unwrap(),
        rng: InsecureTestRng::from_label(b"restored"),
    };
    assert_eq!(b2.e.group_profile(GID).unwrap(), PQ);
    let ct =
        a.e.encrypt_application(env!(a), GID, b"after restore")
            .unwrap();
    assert_eq!(
        b2.e.decrypt_application(GID, &ct).unwrap().plaintext,
        b"after restore"
    );
    let ct =
        b2.e.encrypt_application(env!(b2), GID, b"and back")
            .unwrap();
    assert_eq!(
        a.e.decrypt_application(GID, &ct).unwrap().plaintext,
        b"and back"
    );
}
