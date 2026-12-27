// SPDX-License-Identifier: MPL-2.0
//! How large the stock-OpenMLS group store is by Room size, with and without the ADR-0121 rule 4 past-epoch window.
//! Prints numbers and asserts nothing, so it is ignored by default:
//! `cargo test --release -p om-core --features groups-openmls --test groups_store_size -- --ignored --nocapture`
#![cfg(feature = "groups-openmls")]
use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;
use om_core::groups::mls::*;
use om_core::groups::openmls::OpenMlsGroupCrypto;
use rand_core::RngCore;

const GID: &[u8] = &[0x6a; 24];
const CTX: &[u8] = &[9; 32];
const ATTESTATION: usize = 3400; // a composite Ed25519 + ML-DSA-65 signature, rounded

fn client(n: usize) -> (OpenMlsGroupCrypto, InsecureTestRng) {
    let mut id = [0u8; 16];
    id[..8].copy_from_slice(&(n as u64).to_be_bytes());
    let mut e = OpenMlsGroupCrypto::new(&id).unwrap();
    // Random-looking bytes, as a real signature is. A repeated byte would measure far too small.
    let mut fill = InsecureTestRng::from_label(&[b'a', n as u8, (n >> 8) as u8]);
    let mut att = vec![0; ATTESTATION];
    fill.fill_bytes(&mut att);
    e.set_attestation(att).unwrap();
    (
        e,
        InsecureTestRng::from_label(&[b's', n as u8, (n >> 8) as u8]),
    )
}

#[test]
#[ignore = "a measurement, not a check"]
fn print_store_sizes() {
    for profile in [2u64, 3, 4] {
        // Profiles 2 and 3 stop at 256 leaves (PRODUCT_LEAF_CAP); only profile 4 goes to 512.
        for n in [8usize, 256, 512]
            .into_iter()
            .filter(|n| *n <= 256 || profile == 4)
        {
            let (mut a, mut ra) = client(0);
            a.create_group_for(
                &mut CryptoEnv {
                    rng: &mut ra,
                    now_ms: 0,
                },
                GID,
                CTX,
                profile,
            )
            .unwrap();
            let mut kps = vec![];
            let mut others = vec![];
            for i in 1..n {
                let (mut e, mut r) = client(i);
                kps.push(
                    e.key_package_for(
                        &mut CryptoEnv {
                            rng: &mut r,
                            now_ms: 0,
                        },
                        profile,
                    )
                    .unwrap()
                    .bytes,
                );
                if i == 1 {
                    others.push((e, r));
                }
            }
            let p = a
                .add_commit(
                    &mut CryptoEnv {
                        rng: &mut ra,
                        now_ms: 0,
                    },
                    GID,
                    &kps,
                )
                .unwrap();
            a.merge_pending(GID).unwrap();
            let (mut b, _rb) = others.pop().unwrap();
            b.process_welcome(
                &mut CryptoEnv {
                    rng: &mut ra,
                    now_ms: 0,
                },
                &p.welcome.unwrap(),
            )
            .unwrap();
            // Two more epochs, so the window is full.
            for _ in 0..2 {
                let u = a
                    .update_commit(
                        &mut CryptoEnv {
                            rng: &mut ra,
                            now_ms: 0,
                        },
                        GID,
                    )
                    .unwrap();
                a.merge_pending(GID).unwrap();
                b.process_commit(
                    &mut CryptoEnv {
                        rng: &mut ra,
                        now_ms: 0,
                    },
                    GID,
                    &u.commit,
                )
                .unwrap();
            }
            let with2 = b.snapshot().len();
            b.keep_past_epochs(GID, 0).unwrap();
            let with0 = b.snapshot().len();
            println!("SIZE profile={profile} leaves={n} window2={with2} window0={with0}");
        }
    }
}
