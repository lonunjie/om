// SPDX-License-Identifier: MPL-2.0
//! ADR-0306 rule 6: profile-3 groups between OpenMLS' two crypto providers. The product engine runs on
//! `openmls_rust_crypto` (RustCrypto `x-wing`, `ml-kem`, `x25519-dalek`, `aes-gcm`, `ed25519-dalek`); the other member
//! here is a plain OpenMLS client on `openmls_libcrux_crypto` (libcrux KEM, AEAD and Ed25519). Both run the draft suite
//! 0x0010. What this shows is agreement between two primitive implementations under one MLS library, not an independent
//! MLS implementation: the group logic on both sides is the same OpenMLS code.
#![cfg(feature = "groups-openmls")]

use om_core::crypto::rng::insecure_test_rng::InsecureTestRng;
use om_core::groups::migration::{
    EXT_GROUP_PROFILE, GroupProfileExt, HYBRID_PQ_DRAFT_GROUP_PROFILE,
};
use om_core::groups::mls::{CryptoEnv, GroupCrypto};
use om_core::groups::openmls::{OM_CONTEXT_EXT, OpenMlsGroupCrypto};
use openmls::prelude::tls_codec::{Deserialize as _, Serialize as _};
use openmls::prelude::*;
use openmls_basic_credential::SignatureKeyPair;
use openmls_libcrux_crypto::Provider as Libcrux;
use openmls_traits::OpenMlsProvider;

const PQ: u64 = HYBRID_PQ_DRAFT_GROUP_PROFILE;
const CS: Ciphersuite = Ciphersuite::MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519;
const GID: &[u8] = &[0x51; 24];
const CTX: &[u8] = &[2; 32];

/// A plain OpenMLS client on the libcrux provider, with the capabilities an OM leaf lists.
struct Other {
    provider: Libcrux,
    signer: SignatureKeyPair,
    cred: CredentialWithKey,
}

fn caps() -> Capabilities {
    Capabilities::new(
        None,
        Some(&[
            Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519,
            CS,
        ]),
        Some(&[
            ExtensionType::Unknown(OM_CONTEXT_EXT),
            ExtensionType::Unknown(EXT_GROUP_PROFILE),
        ]),
        None,
        Some(&[CredentialType::Basic]),
    )
}

impl Other {
    fn new(id: &[u8]) -> Other {
        let provider = Libcrux::new().expect("libcrux provider");
        provider.crypto().supports(CS).expect("libcrux runs 0x0010");
        let signer = SignatureKeyPair::new(CS.signature_algorithm()).unwrap();
        signer.store(provider.storage()).unwrap();
        let cred = CredentialWithKey {
            credential: BasicCredential::new(id.to_vec()).into(),
            signature_key: signer.to_public_vec().into(),
        };
        Other {
            provider,
            signer,
            cred,
        }
    }

    fn key_package(&self) -> Vec<u8> {
        KeyPackage::builder()
            .leaf_node_capabilities(caps())
            .build(CS, &self.provider, &self.signer, self.cred.clone())
            .unwrap()
            .key_package()
            .tls_serialize_detached()
            .unwrap()
    }

    fn join(&self, welcome: &[u8]) -> MlsGroup {
        let m = MlsMessageIn::tls_deserialize_exact(welcome).unwrap();
        let MlsMessageBodyIn::Welcome(w) = m.extract() else {
            panic!("not a welcome")
        };
        let cfg = MlsGroupJoinConfig::builder()
            .use_ratchet_tree_extension(true)
            .build();
        StagedWelcome::new_from_welcome(&self.provider, &cfg, w, None)
            .unwrap()
            .into_group(&self.provider)
            .unwrap()
    }

    fn send(&self, g: &mut MlsGroup, text: &[u8]) -> Vec<u8> {
        g.create_message(&self.provider, &self.signer, text)
            .unwrap()
            .tls_serialize_detached()
            .unwrap()
    }

    fn open(&self, g: &mut MlsGroup, bytes: &[u8]) -> ProcessedMessageContent {
        let pm = MlsMessageIn::tls_deserialize_exact(bytes)
            .unwrap()
            .try_into_protocol_message()
            .unwrap();
        g.process_message(&self.provider, pm)
            .unwrap()
            .into_content()
    }

    fn export(&self, g: &MlsGroup) -> Vec<u8> {
        g.export_secret(self.provider.crypto(), "om-test", b"ctx", 32)
            .unwrap()
            .as_ref()
            .to_vec()
    }
}

fn stated_profile(g: &MlsGroup) -> Option<u64> {
    g.extensions().iter().find_map(|e| match e {
        Extension::Unknown(t, UnknownExtension(b)) if *t == EXT_GROUP_PROFILE => {
            GroupProfileExt::decode(b).ok().map(|x| x.profile_id)
        }
        _ => None,
    })
}

#[test]
fn a_libcrux_client_joins_a_profile_3_group_the_om_engine_made_and_both_talk() {
    let mut rng = InsecureTestRng::from_label(b"interop-1");
    let mut env = CryptoEnv {
        rng: &mut rng,
        now_ms: 0,
    };
    let mut a = OpenMlsGroupCrypto::new(&[0xa1; 16]).unwrap();
    a.create_group_for(&mut env, GID, CTX, PQ).unwrap();
    let b = Other::new(b"libcrux-b");
    let p = a.add_commit(&mut env, GID, &[b.key_package()]).unwrap();
    a.merge_pending(GID).unwrap();
    let mut g = b.join(&p.welcome.unwrap());
    assert_eq!(g.ciphersuite(), CS);
    assert_eq!(stated_profile(&g), Some(PQ));
    assert_eq!(
        b.export(&g),
        a.export_secret(GID, "om-test", b"ctx", 32).unwrap()
    );

    let ct = a
        .encrypt_application(&mut env, GID, b"from rust_crypto")
        .unwrap();
    match b.open(&mut g, &ct) {
        ProcessedMessageContent::ApplicationMessage(m) => {
            assert_eq!(m.into_bytes(), b"from rust_crypto")
        }
        _ => panic!("not an application message"),
    }
    let ct = b.send(&mut g, b"from libcrux");
    assert_eq!(
        a.decrypt_application(GID, &ct).unwrap().plaintext,
        b"from libcrux"
    );

    // a commit with an update path made by libcrux (a fresh X-Wing encapsulation) is applied by the OM engine
    let bundle = g
        .self_update(&b.provider, &b.signer, LeafNodeParameters::default())
        .unwrap();
    let commit = bundle.into_commit().tls_serialize_detached().unwrap();
    g.merge_pending_commit(&b.provider).unwrap();
    a.process_commit(&mut env, GID, &commit).unwrap();
    assert_eq!(a.epoch(GID).unwrap(), 2);
    assert_eq!(
        b.export(&g),
        a.export_secret(GID, "om-test", b"ctx", 32).unwrap()
    );

    // and one made by the OM engine is applied by libcrux
    let up = a.update_commit(&mut env, GID).unwrap();
    a.merge_pending(GID).unwrap();
    match b.open(&mut g, &up.commit) {
        ProcessedMessageContent::StagedCommitMessage(sc) => {
            g.merge_staged_commit(&b.provider, *sc).unwrap()
        }
        _ => panic!("not a commit"),
    }
    assert_eq!(g.epoch().as_u64(), 3);
    assert_eq!(
        b.export(&g),
        a.export_secret(GID, "om-test", b"ctx", 32).unwrap()
    );
}

#[test]
fn the_om_engine_joins_a_profile_3_group_a_libcrux_client_made() {
    let mut rng = InsecureTestRng::from_label(b"interop-2");
    let mut env = CryptoEnv {
        rng: &mut rng,
        now_ms: 0,
    };
    let c = Other::new(b"libcrux-c");
    let profile = GroupProfileExt {
        profile_id: PQ,
        migration_id: None,
    };
    let exts = Extensions::from_vec(vec![
        Extension::Unknown(OM_CONTEXT_EXT, UnknownExtension(CTX.to_vec())),
        Extension::Unknown(EXT_GROUP_PROFILE, UnknownExtension(profile.encode())),
    ])
    .unwrap();
    let cfg = MlsGroupCreateConfig::builder()
        .ciphersuite(CS)
        .use_ratchet_tree_extension(true)
        .capabilities(caps())
        .with_group_context_extensions(exts)
        .build();
    let mut g = MlsGroup::new_with_group_id(
        &c.provider,
        &c.signer,
        &cfg,
        GroupId::from_slice(GID),
        c.cred.clone(),
    )
    .unwrap();
    let mut a = OpenMlsGroupCrypto::new(&[0xa1; 16]).unwrap();
    let kp = a.key_package_for(&mut env, PQ).unwrap();
    let kp_in = KeyPackageIn::tls_deserialize_exact(&kp.bytes).unwrap();
    let kp = kp_in
        .validate(c.provider.crypto(), ProtocolVersion::Mls10)
        .unwrap();
    let (_commit, welcome, _) = g.add_members(&c.provider, &c.signer, &[kp]).unwrap();
    g.merge_pending_commit(&c.provider).unwrap();
    let (gid, info) = a
        .process_welcome(&mut env, &welcome.tls_serialize_detached().unwrap())
        .unwrap();
    assert_eq!((gid.as_slice(), info.epoch), (GID, 1));
    assert_eq!(a.group_profile(GID).unwrap(), PQ);
    assert_eq!(
        c.export(&g),
        a.export_secret(GID, "om-test", b"ctx", 32).unwrap()
    );
    let ct = c.send(&mut g, b"hello engine");
    assert_eq!(
        a.decrypt_application(GID, &ct).unwrap().plaintext,
        b"hello engine"
    );
    let ct = a
        .encrypt_application(&mut env, GID, b"hello libcrux")
        .unwrap();
    match c.open(&mut g, &ct) {
        ProcessedMessageContent::ApplicationMessage(m) => {
            assert_eq!(m.into_bytes(), b"hello libcrux")
        }
        _ => panic!("not an application message"),
    }
}

/// A profile-3 group with the OM engine `a` and the libcrux client `b`, both at epoch 1.
fn pq_pair(label: &[u8]) -> (OpenMlsGroupCrypto, Other, MlsGroup) {
    let mut rng = InsecureTestRng::from_label(label);
    let mut env = CryptoEnv {
        rng: &mut rng,
        now_ms: 0,
    };
    let mut a = OpenMlsGroupCrypto::new(&[0xa3; 16]).unwrap();
    a.create_group_for(&mut env, GID, CTX, PQ).unwrap();
    let b = Other::new(b"libcrux-b");
    let p = a.add_commit(&mut env, GID, &[b.key_package()]).unwrap();
    a.merge_pending(GID).unwrap();
    let g = b.join(&p.welcome.unwrap());
    (a, b, g)
}

/// The OM engine refuses `commit` both when reading it and when applying it, and its group stays as it was.
fn refused(a: &mut OpenMlsGroupCrypto, commit: &[u8], label: &[u8]) {
    let mut rng = InsecureTestRng::from_label(label);
    let mut env = CryptoEnv {
        rng: &mut rng,
        now_ms: 0,
    };
    assert_eq!(
        a.inspect_commit(GID, commit).unwrap_err().0,
        "settings_change_refused"
    );
    assert_eq!(
        a.process_commit(&mut env, GID, commit).unwrap_err().0,
        "settings_change_refused"
    );
    assert_eq!(a.epoch(GID).unwrap(), 1);
    assert_eq!(a.group_profile(GID).unwrap(), PQ);
}

#[test]
fn a_member_cannot_move_a_profile_3_group_to_other_settings() {
    // ADR-0306: a GroupContextExtensions Commit could drop the profile statement (the group would read as classical)
    // or state another profile; a ReInit could restart the group on the classical suite. OM sends neither, and
    // migration (ADR-0286) is not built, so the engine refuses both from any member.
    let (mut a, b, mut g) = pq_pair(b"interop-3");
    // OpenMLS only proposes an unknown extension that the group requires, so the attacker states that too
    let only_context = Extensions::from_vec(vec![
        Extension::RequiredCapabilities(RequiredCapabilitiesExtension::new(
            &[ExtensionType::Unknown(OM_CONTEXT_EXT)],
            &[],
            &[],
        )),
        Extension::Unknown(OM_CONTEXT_EXT, UnknownExtension(CTX.to_vec())),
    ])
    .unwrap();
    let (commit, _, _) = g
        .update_group_context_extensions(&b.provider, only_context, &b.signer)
        .unwrap();
    refused(
        &mut a,
        &commit.tls_serialize_detached().unwrap(),
        b"interop-3a",
    );

    let (mut a, b, mut g) = pq_pair(b"interop-4");
    let classical = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;
    let reinit = ReInitProposal::new(
        GroupId::from_slice(&[0x52; 24]),
        ProtocolVersion::Mls10,
        classical,
        Extensions::empty(),
    );
    let bundle = g
        .commit_builder()
        .add_proposal(Proposal::ReInit(Box::new(reinit)))
        .load_psks(b.provider.storage())
        .unwrap()
        .build(b.provider.rand(), b.provider.crypto(), &b.signer, |_| true)
        .unwrap()
        .stage_commit(&b.provider)
        .unwrap();
    refused(
        &mut a,
        &bundle.into_commit().tls_serialize_detached().unwrap(),
        b"interop-4a",
    );

    // the refused member's ordinary messages still open: the group itself is unharmed
    let (mut a, b, mut g) = pq_pair(b"interop-5");
    let ct = b.send(&mut g, b"still here");
    assert_eq!(
        a.decrypt_application(GID, &ct).unwrap().plaintext,
        b"still here"
    );
}
