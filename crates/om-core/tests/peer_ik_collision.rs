// SPDX-License-Identifier: MPL-2.0
//! K12 / ADR-0137 (ONE_TO_ONE_SESSION_MANAGEMENT.md section 3): one identity key names one device of one account.
//!
//! Finding F1-1 of the 2026-12-12 AI crypto review (docs/reports/2026-12-12-ai-crypto-review-area-1-one-to-one.md):
//! a DeviceCredential carries no proof that its signer holds the X25519 `key_agreement_public_key` it names, and
//! sessions are keyed by that key alone. A contact could therefore commit another person's public identity key
//! under its own account. That let it (a) replace the victim's session when we started one to its "device", and
//! (b) pass the relationship check for envelopes that really came from the victim. Trusting such a head must fail
//! closed before either can happen.

use om_core::crypto::binding::{Acs, Credential, PeerView, RelationshipContext};
use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;
use om_core::crypto::sig::ds_hash;
use om_core::crypto::store::{Device, MemVault};

/// Mallory's account, with one device whose credential names `stolen_ik` instead of its own identity key.
fn forged_head(mallory: &Device, stolen_ik: [u8; 32]) -> (Vec<u8>, Vec<u8>) {
    let cred = Credential {
        ik: stolen_ik,
        ..mallory.credential()
    };
    let acs = Acs {
        credentials: vec![(mallory.device_id, cred.hash())],
        ..mallory.acs()
    };
    (acs.body(), cred.body())
}

#[test]
fn a_head_that_reuses_another_accounts_identity_key_is_refused() {
    let mut rng = InsecureTestRng::from_label(b"ik-collision");
    let alice = Device::new(&mut rng);
    let mut bob = Device::new(&mut rng);
    let mallory = Device::new(&mut rng);
    bob.trust_device(&alice).unwrap();

    let (acs, cred) = forged_head(&mallory, alice.ik());
    assert!(
        bob.trust_peer(acs.clone(), vec![cred.clone()]).is_err(),
        "a second account may not commit an identity key another trusted account already commits"
    );
    // Nor through the merging path start_session uses.
    assert!(bob.trust_peer_device(&acs, &cred).is_err());
    // And Alice still authenticates on her own relationship only.
    assert!(
        bob.peer_devices
            .iter()
            .filter(|d| d.0 == alice.ik())
            .all(|d| d.1 == alice.account_id)
    );
}

#[test]
fn a_head_that_reuses_our_own_identity_key_is_refused() {
    let mut rng = InsecureTestRng::from_label(b"ik-collision-self");
    let mut bob = Device::new(&mut rng);
    let mallory = Device::new(&mut rng);
    let (acs, cred) = forged_head(&mallory, bob.ik());
    assert!(bob.trust_peer(acs, vec![cred]).is_err());
}

#[test]
fn a_forged_device_cannot_replace_or_impersonate_an_existing_session() {
    let mut rng = InsecureTestRng::from_label(b"ik-collision-session");
    let mut alice = Device::new(&mut rng);
    let mut bob = Device::new(&mut rng);
    let mut mallory = Device::new(&mut rng);
    alice.trust_device(&bob).unwrap();
    bob.trust_device(&alice).unwrap();

    // Alice -> Bob session, confirmed both ways.
    let up = bob.generate_one_time(1, 1, &mut rng);
    let mut fetch = vec![bob.signed_bundle(&mut rng)];
    fetch.extend(up.opks.iter().take(1).cloned());
    fetch.extend(up.pqopks.iter().take(1).cloned());
    let (acs_b, cred_b) = (bob.acs().body(), bob.credential().body());
    alice
        .start_session(&fetch, &Device::peer_view(&acs_b, &cred_b), &mut rng)
        .unwrap();
    let (env, _) = alice.encrypt(&bob.ik(), b"hello").unwrap();
    let mut vault = MemVault::default();
    bob.receive(
        &RelationshipContext::new(alice.account_id),
        &env,
        &mut vault,
        &mut rng,
    )
    .unwrap();

    // Mallory publishes a real bundle signed by its own device key under a credential naming Alice's IK.
    let (acs_m, cred_m) = forged_head(&mallory, alice.ik());
    let up = mallory.generate_one_time(1, 1, &mut rng);
    // The bundle body names no identity key (that comes from the credential), so Mallory's own bundle serves.
    let mut forged_fetch = vec![mallory.signed_bundle(&mut rng)];
    forged_fetch.extend(up.pqopks.iter().take(1).cloned());
    let view = PeerView {
        acs_body: &acs_m,
        trusted_acs_hash: ds_hash(om_core::crypto::binding::LBL_ACS_HASH, &acs_m),
        credential_body: &cred_m,
        now: om_core::crypto::store::NOW,
    };
    assert!(
        bob.start_session(&forged_fetch, &view, &mut rng).is_err(),
        "starting a session to a device that reuses Alice's identity key must fail"
    );

    // Alice's session with Bob is untouched: her next message still decrypts, on her relationship only.
    let (env2, _) = alice.encrypt(&bob.ik(), b"still me").unwrap();
    assert!(
        bob.clone()
            .decrypt(
                &RelationshipContext::new(mallory.account_id),
                &env2,
                &mut rng
            )
            .is_err(),
        "Alice's envelope must not authenticate on Mallory's relationship"
    );
    let (_, pt, _) = bob
        .receive(
            &RelationshipContext::new(alice.account_id),
            &env2,
            &mut vault,
            &mut rng,
        )
        .unwrap();
    assert_eq!(pt, b"still me");
}
