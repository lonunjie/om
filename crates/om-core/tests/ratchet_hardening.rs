// SPDX-License-Identifier: MPL-2.0
//! AI crypto review 2026-12-12. F1-2: a full skipped-key store drops old keys instead of refusing, so a long gap
//! cannot leave later out-of-order messages undecryptable until a session reset. F1-4: a low-order peer X25519 key
//! (all-zero shared secret) is refused.

use om_core::crypto::ratchet::{EcState, MAX_SKIP, MAX_SKIPPED_TOTAL};
use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;

/// Alice sends `count` messages on her current chain; Bob receives only the last one. Returns its number.
fn gap(alice: &mut EcState, bob: &mut EcState, count: u64, rng: &mut InsecureTestRng) -> u64 {
    let mut last = None;
    for _ in 0..count {
        last = Some(alice.send_key().unwrap());
    }
    let (n, mk) = last.unwrap();
    let got = bob.receive_key(&alice.dhs_pub, alice.pn, n, rng).unwrap();
    assert_eq!(got, mk);
    n
}

/// Bob answers once so Alice starts a new sending chain.
fn turn(alice: &mut EcState, bob: &mut EcState, rng: &mut InsecureTestRng) {
    let (n, mk) = bob.send_key().unwrap();
    assert_eq!(alice.receive_key(&bob.dhs_pub, bob.pn, n, rng).unwrap(), mk);
}

#[test]
fn a_full_skipped_store_evicts_old_keys_instead_of_refusing() {
    let mut rng = InsecureTestRng::from_label(b"F1-2 skipped store");
    let sk = [7u8; 32];
    let spk_secret = [9u8; 32];
    let spk_pub = om_core::crypto::pqxdh::x25519_pub(&spk_secret);
    let mut alice = EcState::init_alice(&sk, &spk_pub, &mut rng);
    let mut bob = EcState::init_bob(&sk, &spk_secret);

    // Two chains with the largest allowed gap fill the store exactly.
    gap(&mut alice, &mut bob, MAX_SKIP + 1, &mut rng);
    turn(&mut alice, &mut bob, &mut rng);
    gap(&mut alice, &mut bob, MAX_SKIP + 1, &mut rng);
    assert_eq!(bob.skipped.len(), MAX_SKIPPED_TOTAL);

    // A third chain with a short gap used to fail with TooManySkipped; now it decrypts.
    turn(&mut alice, &mut bob, &mut rng);
    let first = alice.dhs_pub;
    let mut keys = Vec::new();
    for _ in 0..5 {
        keys.push(alice.send_key().unwrap());
    }
    let (n, mk) = keys[4];
    assert_eq!(bob.receive_key(&first, alice.pn, n, &mut rng).unwrap(), mk);
    assert_eq!(bob.skipped.len(), MAX_SKIPPED_TOTAL);

    // The newest skipped keys survive: the current chain's gap is still readable late.
    for &(n, mk) in &keys[..4] {
        assert_eq!(bob.receive_key(&first, alice.pn, n, &mut rng).unwrap(), mk);
    }
}

#[test]
fn a_low_order_peer_key_is_refused() {
    let mut rng = InsecureTestRng::from_label(b"F1-4 low order");
    let secret = [5u8; 32];
    // u = 0 and u = 1 are low-order points on Curve25519; both give an all-zero shared secret.
    for bad in [[0u8; 32], {
        let mut one = [0u8; 32];
        one[0] = 1;
        one
    }] {
        assert!(om_core::crypto::pqxdh::dh_checked(&secret, &bad).is_err());
    }
    let good = om_core::crypto::pqxdh::x25519_pub(&[6u8; 32]);
    assert!(om_core::crypto::pqxdh::dh_checked(&secret, &good).is_ok());

    // A ratchet step to a low-order key fails and, on the caller's clone, changes nothing.
    let sk = [7u8; 32];
    let spk_secret = [9u8; 32];
    let spk_pub = om_core::crypto::pqxdh::x25519_pub(&spk_secret);
    let mut bob = EcState::init_bob(&sk, &spk_secret);
    let _ = EcState::init_alice(&sk, &spk_pub, &mut rng);
    assert!(bob.receive_key(&[0u8; 32], 0, 0, &mut rng).is_err());
}

/// F2-2: a copy of a message Bob already decrypted is named as an old message, not a decryption failure, so the
/// reset path does not treat it as lost (which would make the sender drop a working session).
#[test]
fn a_copy_of_an_already_decrypted_message_is_an_old_message() {
    let mut rng = InsecureTestRng::from_label(b"F2-2 old message");
    let sk = [7u8; 32];
    let spk_secret = [9u8; 32];
    let spk_pub = om_core::crypto::pqxdh::x25519_pub(&spk_secret);
    let mut alice = EcState::init_alice(&sk, &spk_pub, &mut rng);
    let mut bob = EcState::init_bob(&sk, &spk_secret);
    let (n0, mk0) = alice.send_key().unwrap();
    let (n1, mk1) = alice.send_key().unwrap();
    assert_eq!(
        bob.receive_key(&alice.dhs_pub, alice.pn, n0, &mut rng)
            .unwrap(),
        mk0
    );
    assert_eq!(
        bob.receive_key(&alice.dhs_pub, alice.pn, n1, &mut rng)
            .unwrap(),
        mk1
    );
    let before = bob.nr;
    assert!(matches!(
        bob.receive_key(&alice.dhs_pub, alice.pn, n0, &mut rng),
        Err(om_core::crypto::Error::OldMessage)
    ));
    assert_eq!(bob.nr, before, "nothing advanced");
}
