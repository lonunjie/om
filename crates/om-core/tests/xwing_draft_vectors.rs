// SPDX-License-Identifier: MPL-2.0
//! ADR-0306 rule 6: the KEM of MLS suite 0x0010 is X-Wing (draft-connolly-cfrg-xwing-kem-06). The draft publishes test
//! vectors (`fixtures/xwing-draft-06/xwing-draft-06-vectors.json`, as shipped in the `x-wing` crate's tests from the draft's own
//! repository). Both crypto providers' X-Wing implementations reproduce them byte for byte: the RustCrypto `x-wing`
//! crate under `openmls_rust_crypto` (the product engine) and `libcrux-kem` under `openmls_libcrux_crypto`. The MLS
//! draft itself publishes no MLS-level vectors for the suite.

use x_wing::{Decapsulate, DecapsulationKey, Decapsulator, KeyExport};

struct V {
    seed: Vec<u8>,
    eseed: Vec<u8>,
    ss: Vec<u8>,
    pk: Vec<u8>,
    ct: Vec<u8>,
}

fn vectors() -> Vec<V> {
    let raw = include_str!("fixtures/xwing-draft-06/xwing-draft-06-vectors.json");
    let v: serde_json::Value = serde_json::from_str(raw).unwrap();
    let h = |x: &serde_json::Value| om_core::crypto::unhex(x.as_str().unwrap()).unwrap();
    let out: Vec<V> = v
        .as_array()
        .unwrap()
        .iter()
        .map(|t| V {
            seed: h(&t["seed"]),
            eseed: h(&t["eseed"]),
            ss: h(&t["ss"]),
            pk: h(&t["pk"]),
            ct: h(&t["ct"]),
        })
        .collect();
    assert_eq!(out.len(), 3, "the draft's three vectors");
    out
}

#[test]
fn rustcrypto_x_wing_reproduces_the_draft_vectors() {
    for t in vectors() {
        let seed: [u8; 32] = t.seed.clone().try_into().unwrap();
        let dk = DecapsulationKey::from(seed);
        let ek = dk.encapsulation_key();
        assert_eq!(ek.to_bytes().as_slice(), t.pk.as_slice(), "public key");
        let eseed = t.eseed.as_slice().try_into().unwrap();
        let (ct, ss) = ek.encapsulate_deterministic(eseed);
        assert_eq!(ct.as_slice(), t.ct.as_slice(), "ciphertext");
        assert_eq!(ss.as_slice(), t.ss.as_slice(), "shared secret");
        let ct = t.ct.as_slice().try_into().unwrap();
        assert_eq!(
            dk.decapsulate(ct).as_slice(),
            t.ss.as_slice(),
            "decapsulation"
        );
    }
}

#[test]
fn libcrux_x_wing_reproduces_the_draft_vectors() {
    use libcrux_kem::{Algorithm, Ct, key_gen_derand};
    let alg = Algorithm::XWingKemDraft06;
    for t in vectors() {
        let (sk, pk) = key_gen_derand(alg, &t.seed).unwrap();
        assert_eq!(pk.encode(), t.pk, "public key");
        let (ss, ct) = pk.encapsulate_derand(&t.eseed).unwrap();
        assert_eq!(ct.encode(), t.ct, "ciphertext");
        assert_eq!(ss.encode(), t.ss, "shared secret");
        let ct = Ct::decode(alg, &t.ct).unwrap();
        assert_eq!(ct.decapsulate(&sk).unwrap().encode(), t.ss, "decapsulation");
    }
}
