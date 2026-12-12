// SPDX-License-Identifier: MPL-2.0
//! Snapshots written by the OpenMLS 0.9 engine still load and keep working after the move to OpenMLS 0.10: the
//! fixtures were made by the 0.9 build (two clients, one group, a pending self-update on the creator, one message in
//! flight). A device that updates keeps its groups. DEPENDS ON ADR-0187 (proposed).
#![cfg(feature = "groups-openmls")]

use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;
use om_core::groups::mls::*;
use om_core::groups::openmls::OpenMlsLoader;

const GID: &[u8] = &[0x6a; 24];
const A: &[u8] = include_bytes!("fixtures/openmls-0.9/a.snap");
const B: &[u8] = include_bytes!("fixtures/openmls-0.9/b.snap");
const CT: &[u8] = include_bytes!("fixtures/openmls-0.9/ct");
const UP: &[u8] = include_bytes!("fixtures/openmls-0.9/up");
const X: &[u8] = include_bytes!("fixtures/openmls-0.9/x");

#[test]
fn openmls_0_9_snapshots_restore_and_carry_on() {
    let (mut ra, mut rb) = (
        InsecureTestRng::from_label(b"ya"),
        InsecureTestRng::from_label(b"yb"),
    );
    let mut a = OpenMlsLoader::restore(A).unwrap();
    let mut b = OpenMlsLoader::restore(B).unwrap();
    // same epoch secret as when the snapshots were taken
    assert_eq!(a.export_secret(GID, "xv", b"", 32).unwrap(), X);
    assert_eq!(b.export_secret(GID, "xv", b"", 32).unwrap(), X);
    // the message in flight opens
    assert_eq!(b.decrypt_application(GID, CT).unwrap().plaintext, b"hello");
    // the creator's pending self-update survived byte for byte, merges, and the other client applies it
    assert_eq!(a.pending(GID).unwrap().unwrap().commit, UP);
    a.merge_pending(GID).unwrap();
    b.process_commit(
        &mut CryptoEnv {
            rng: &mut rb,
            now_ms: 0,
        },
        GID,
        UP,
    )
    .unwrap();
    let back = b
        .encrypt_application(
            &mut CryptoEnv {
                rng: &mut rb,
                now_ms: 0,
            },
            GID,
            b"back",
        )
        .unwrap();
    assert_eq!(
        a.decrypt_application(GID, &back).unwrap().plaintext,
        b"back"
    );
    // and a commit made on 0.10 applies on the other side
    let p = b
        .update_commit(
            &mut CryptoEnv {
                rng: &mut rb,
                now_ms: 0,
            },
            GID,
        )
        .unwrap();
    b.merge_pending(GID).unwrap();
    a.process_commit(
        &mut CryptoEnv {
            rng: &mut ra,
            now_ms: 0,
        },
        GID,
        &p.commit,
    )
    .unwrap();
    assert_eq!(
        a.export_secret(GID, "z", b"", 32).unwrap(),
        b.export_secret(GID, "z", b"", 32).unwrap()
    );
}
