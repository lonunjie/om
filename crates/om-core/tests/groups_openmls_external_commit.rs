// SPDX-License-Identifier: MPL-2.0
//! The real engine refuses an MLS external commit (a `NewMemberCommit` carrying `ExternalInit`). OM never joins a
//! Room that way: every leaf enters by an Add that the Commit's intent names and the receivers compare (ADR-0306,
//! review of 2026-12-12). An external commit adds its sender's leaf through the update path with no Add proposal, so
//! it would pass the "adds nothing" shape check for any intent and leave a leaf the roster does not list.
//!
//! The attack below is the strongest form: a current member (here the creator, whose store the test opens) exports a
//! GroupInfo, which carries the epoch's external public key, and hands it to an outsider, who commits itself in.
#![cfg(feature = "groups-openmls")]

use ::openmls::prelude::tls_codec::{Deserialize as _, Serialize as _};
use ::openmls::prelude::*;
use ::openmls_basic_credential::SignatureKeyPair;
use ::openmls_rust_crypto::OpenMlsRustCrypto;
use ::openmls_traits::OpenMlsProvider;
use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;
use om_core::groups::migration::{
    CLASSICAL_GROUP_PROFILE, EXT_GROUP_PROFILE, HYBRID_PQ_DRAFT_GROUP_PROFILE,
};
use om_core::groups::mls::*;
use om_core::groups::openmls::{OM_CONTEXT_EXT, OpenMlsGroupCrypto};

const GID: &[u8] = &[0x7c; 24];
const CTX: &[u8] = &[6; 32];

struct D {
    e: OpenMlsGroupCrypto,
    rng: InsecureTestRng,
}
impl D {
    fn new(n: u8) -> D {
        D {
            e: OpenMlsGroupCrypto::new(&[n; 16]).unwrap(),
            rng: InsecureTestRng::from_label(&[b'x', n]),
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

/// Open an engine snapshot as a plain OpenMLS store (format: magic, version, device, signature key, attestation,
/// then the store's key/value pairs), so the test can act as a modified client that holds the same secrets.
fn raw_store(snapshot: &[u8]) -> (OpenMlsRustCrypto, Vec<u8>) {
    let mut p = 8;
    let u32_at = |p: &mut usize| {
        let n = u32::from_be_bytes(snapshot[*p..*p + 4].try_into().unwrap()) as usize;
        *p += 4;
        n
    };
    let bytes_at = |p: &mut usize| {
        let n = u32_at(p);
        let b = snapshot[*p..*p + n].to_vec();
        *p += n;
        b
    };
    assert!(u32_at(&mut p) >= 2, "snapshot format with an attestation");
    let _device = bytes_at(&mut p);
    let sig_pk = bytes_at(&mut p);
    let _attestation = bytes_at(&mut p);
    let provider = OpenMlsRustCrypto::default();
    let n = u32_at(&mut p);
    {
        let mut m = provider.storage().values.write().unwrap();
        for _ in 0..n {
            let k = bytes_at(&mut p);
            let v = bytes_at(&mut p);
            m.insert(k, v);
        }
    }
    (provider, sig_pk)
}

fn world(profile: u64) -> (D, D) {
    let (mut a, mut b) = (D::new(0xa2), D::new(0xb2));
    a.e.create_group_for(env!(a), GID, CTX, profile).unwrap();
    let kb = b.e.key_package_for(env!(b), profile).unwrap();
    let p = a.e.add_commit(env!(a), GID, &[kb.bytes]).unwrap();
    a.e.merge_pending(GID).unwrap();
    b.e.process_welcome(env!(b), &p.welcome.unwrap()).unwrap();
    (a, b)
}

/// The outsider's external commit, made from the GroupInfo a member exported.
fn external_commit(a: &D) -> Vec<u8> {
    let (ap, sig_pk) = raw_store(&a.e.snapshot());
    let g = MlsGroup::load(ap.storage(), &GroupId::from_slice(GID))
        .unwrap()
        .unwrap();
    let cs = g.ciphersuite();
    let a_signer = SignatureKeyPair::read(ap.storage(), &sig_pk, cs.signature_algorithm()).unwrap();
    let gi_bytes = g
        .export_group_info(ap.crypto(), &a_signer, true)
        .unwrap()
        .tls_serialize_detached()
        .unwrap();
    let MlsMessageBodyIn::GroupInfo(gi) = MlsMessageIn::tls_deserialize_exact(&gi_bytes)
        .unwrap()
        .extract()
    else {
        panic!("a GroupInfo")
    };

    let cp = OpenMlsRustCrypto::default();
    let signer = SignatureKeyPair::new(cs.signature_algorithm()).unwrap();
    signer.store(cp.storage()).unwrap();
    // an identity in OM's layout (length-prefixed DeviceID, then an attestation), so Core can read whom it names
    let mut id = vec![16u8];
    id.extend_from_slice(&[0xee; 16]);
    id.extend_from_slice(&[0; 64]);
    let cred = CredentialWithKey {
        credential: BasicCredential::new(id).into(),
        signature_key: signer.to_public_vec().into(),
    };
    let caps = Capabilities::new(
        None,
        Some(&[cs]),
        Some(&[
            ExtensionType::Unknown(OM_CONTEXT_EXT),
            ExtensionType::Unknown(EXT_GROUP_PROFILE),
        ]),
        None,
        Some(&[CredentialType::Basic]),
    );
    let (_c, commit) = MlsGroup::external_commit_builder()
        .with_config(g.configuration().clone())
        .build_group(&cp, gi, cred)
        .unwrap()
        .leaf_node_parameters(
            LeafNodeParameters::builder()
                .with_capabilities(caps)
                .build(),
        )
        .load_psks(cp.storage())
        .unwrap()
        .build(cp.rand(), cp.crypto(), &signer, |_| true)
        .unwrap()
        .finalize(&cp)
        .unwrap();
    commit.into_commit().tls_serialize_detached().unwrap()
}

fn refused_on(profile: u64) {
    let (mut a, mut b) = world(profile);
    let commit = external_commit(&a);
    assert_eq!(
        b.e.inspect_commit(GID, &commit).unwrap_err().0,
        "external_commit_refused",
        "a receiver reading the Commit refuses it"
    );
    assert_eq!(
        b.e.process_commit(env!(b), GID, &commit).unwrap_err().0,
        "external_commit_refused",
        "and applying it is refused too"
    );
    // the Room carries on: the two members still share the epoch and can talk
    let ct = a.e.encrypt_application(env!(a), GID, b"still two").unwrap();
    assert_eq!(
        b.e.decrypt_application(GID, &ct).unwrap().plaintext,
        b"still two"
    );
}

#[test]
fn an_external_commit_is_refused_on_the_classical_profile() {
    refused_on(CLASSICAL_GROUP_PROFILE);
}

#[test]
fn an_external_commit_is_refused_on_the_hybrid_pq_profile() {
    refused_on(HYBRID_PQ_DRAFT_GROUP_PROFILE);
}
