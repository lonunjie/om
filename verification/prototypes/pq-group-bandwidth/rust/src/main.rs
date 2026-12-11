// SPDX-License-Identifier: Apache-2.0
//! Measurement prototype for the ADR-0107 trigger-3 bandwidth review of the first post-quantum group profile
//! (ADR-0281). Not product code. Not for production. No production build accepts the code points used here.
//!
//! What it measures, per MLS ciphersuite and group size N, on stock OpenMLS 0.10.0-rc.2 with OM's real group
//! credential (BasicCredential identity = 1 length byte, the 16-byte DeviceID, then Core's composite Ed25519 +
//! ML-DSA-65 attestation of the MLS leaf key, `om_core::groups::endpoint::attest_leaf`):
//!
//! * one KeyPackage, as sent;
//! * the commit and Welcome that add N-1 members at once (Welcome with and without the ratchet tree in it);
//! * the exported ratchet tree;
//! * a self-update commit in three tree shapes: right after the batch add (every parent node blank, so the
//!   UpdatePath encrypts to all N-1 other leaves: the worst case), after every other member has left (about N/2),
//!   and on a fully populated tree (one encryption per level, log2 N: the best case; N <= 64 only, since
//!   populating takes every member's own state);
//! * one application message of 200 bytes of plaintext.
//!
//! A member that joined from the Welcome processes every commit and decrypts the message, and checks every leaf's
//! attestation with `leaf_attested`, so the sizes belong to a working group.
//!
//! It also probes RFC 9420 ReInit (which OpenMLS 0.10 implements and 0.9 did not) from the classical suite into
//! the hybrid suites with OM's credential, and records where OpenMLS' built-in member check fits OM and where it
//! does not. Every check is printed; the process exits non-zero if any check fails.
//!
//! The code points are the draft-ietf-mls-pq-ciphersuites ones (0x0010, 0x0020). They are measured here only;
//! ADR-0281 rule 3 forbids a registry profile under a draft code point.

use std::time::Instant;

use om_core::crypto::sig::DeviceSigner;
use om_core::groups::endpoint::{attest_leaf, leaf_attested};
use openmls::prelude::*;
use openmls_basic_credential::SignatureKeyPair;
use openmls_libcrux_crypto::Provider as Libcrux;
use openmls_rust_crypto::OpenMlsRustCrypto;
use serde_json::{json, Value};

const SUITES: [(u16, Ciphersuite); 3] = [
    (0x0001, Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519),
    (0x0010, Ciphersuite::MLS_128_MLKEM768X25519_AES128GCM_SHA256_Ed25519),
    (0x0020, Ciphersuite::MLS_128_MLKEM768X25519_CHACHA20POLY1305_SHA384_MLDSA44),
];
const SIZES: [usize; 5] = [2, 8, 64, 256, 1000];
const MSG: [u8; 200] = [0x5a; 200];

struct Checks(Vec<Value>, bool);
impl Checks {
    fn check(&mut self, name: &str, ok: bool) {
        eprintln!("[{}] {name}", if ok { "ok" } else { "FAIL" });
        self.0.push(json!({"check": name, "pass": ok}));
        self.1 &= ok;
    }
}

/// One OM device as an MLS client: the device's own composite signer (never inside MLS), a dedicated MLS leaf
/// signature key, and the credential that binds the two.
struct Member {
    device_id: [u8; 16],
    device: DeviceSigner,
    mls: SignatureKeyPair,
    cred: CredentialWithKey,
}

fn member(cs: Ciphersuite, rng: &impl OpenMlsRand) -> Member {
    let device_id: [u8; 16] = rng.random_array().unwrap();
    let device = DeviceSigner { ed_seed: rng.random_array().unwrap(), mldsa_seed: rng.random_array().unwrap() };
    let mls = SignatureKeyPair::new(cs.signature_algorithm()).unwrap();
    let cred = credential(&device, &device_id, &mls, rng);
    Member { device_id, device, mls, cred }
}

fn credential(device: &DeviceSigner, device_id: &[u8; 16], mls: &SignatureKeyPair, rng: &impl OpenMlsRand) -> CredentialWithKey {
    let att = attest_leaf(device, device_id, mls.public(), rng.random_array().unwrap());
    let mut id = vec![16u8];
    id.extend_from_slice(device_id);
    id.extend_from_slice(&att);
    CredentialWithKey { credential: BasicCredential::new(id).into(), signature_key: mls.public().to_vec().into() }
}

/// Check a member's credential the way Core does: the attestation is the device's signature over this leaf key.
fn attested(m: &openmls::group::Member, device_pk: &[u8]) -> bool {
    let Ok(b) = BasicCredential::try_from(m.credential.clone()) else { return false };
    let id = b.identity();
    if id.is_empty() || id.len() < 1 + id[0] as usize {
        return false;
    }
    let n = id[0] as usize;
    leaf_attested(device_pk, &id[1..1 + n], &m.signature_key, &id[1 + n..])
}

fn bytes(m: &MlsMessageOut) -> usize {
    m.to_bytes().unwrap().len()
}

fn ms(t: Instant) -> f64 {
    (t.elapsed().as_secs_f64() * 1e4).round() / 10.0
}

/// OM's private GroupContext extension (groups/openmls.rs `OM_CONTEXT_EXT`), and leaf capabilities that list it and
/// the probe's suites, as Core lists its own.
const OM_CONTEXT_EXT: u16 = 0xF04D;
fn om_caps() -> Capabilities {
    let suites: Vec<Ciphersuite> = SUITES.iter().map(|s| s.1).collect();
    Capabilities::new(None, Some(&suites), Some(&[ExtensionType::Unknown(OM_CONTEXT_EXT)]), None, Some(&[CredentialType::Basic]))
}

fn om_key_package(cs: Ciphersuite, p: &impl OpenMlsProvider, m: &Member) -> KeyPackage {
    KeyPackage::builder().leaf_node_capabilities(om_caps()).build(cs, p, &m.mls, m.cred.clone()).unwrap()
        .key_package().clone()
}

fn key_package(cs: Ciphersuite, p: &impl OpenMlsProvider, m: &Member) -> KeyPackage {
    KeyPackage::builder().build(cs, p, &m.mls, m.cred.clone()).unwrap().key_package().clone()
}

fn join(p: &impl OpenMlsProvider, welcome: MlsMessageOut, tree: Option<RatchetTreeIn>) -> MlsGroup {
    let MlsMessageBodyIn::Welcome(w) = MlsMessageIn::from(welcome).extract() else { panic!("not a welcome") };
    let cfg = MlsGroupJoinConfig::builder().use_ratchet_tree_extension(true).build();
    StagedWelcome::new_from_welcome(p, &cfg, w, tree).unwrap().into_group(p).unwrap()
}

fn apply_commit(g: &mut MlsGroup, p: &impl OpenMlsProvider, commit: MlsMessageOut) -> bool {
    let pm = MlsMessageIn::from(commit).try_into_protocol_message().unwrap();
    match g.process_message(p, pm).map(|x| x.into_content()) {
        Ok(ProcessedMessageContent::StagedCommitMessage(s)) => g.merge_staged_commit(p, *s).is_ok(),
        _ => false,
    }
}

fn decrypts(g: &mut MlsGroup, p: &impl OpenMlsProvider, msg: MlsMessageOut) -> bool {
    let pm = MlsMessageIn::from(msg).try_into_protocol_message().unwrap();
    match g.process_message(p, pm).map(|x| x.into_content()) {
        Ok(ProcessedMessageContent::ApplicationMessage(a)) => a.into_bytes() == MSG,
        _ => false,
    }
}

/// One measurement row. The other members' key packages come from the observer's provider, so the observer (the
/// first member added) can open the Welcome; it sits on leaf 1, then leaf 2 after the every-other removal moves
/// nothing (leaves are not renumbered), so for N >= 8 the observer is the second member added.
fn measure<P: OpenMlsProvider + Default>(code: u16, cs: Ciphersuite, n: usize, c: &mut Checks) -> Value {
    let pa = P::default();
    let po = P::default();
    let alice = member(cs, pa.rand());
    let others: Vec<Member> = (1..n).map(|_| member(cs, po.rand())).collect();

    let t = Instant::now();
    let kps: Vec<KeyPackage> = others.iter().map(|m| key_package(cs, &po, m)).collect();
    let kp_ms = ms(t) / (n - 1) as f64;
    let kp_bytes = bytes(&MlsMessageOut::from(kps[0].clone()));

    let cfg = MlsGroupCreateConfig::builder().ciphersuite(cs).use_ratchet_tree_extension(false).build();
    let mut ga = MlsGroup::new(&pa, &alice.mls, &cfg, alice.cred.clone()).unwrap();
    let t = Instant::now();
    let (add_commit, welcome, _) = ga.add_members(&pa, &alice.mls, &kps).unwrap();
    let add_ms = ms(t);
    ga.merge_pending_commit(&pa).unwrap();
    let tree = ga.export_ratchet_tree();
    let tree_bytes = tree.tls_serialized_len();
    let welcome_bytes = bytes(&welcome);
    // The same add with the ratchet tree carried in the Welcome (GroupInfo extension), from a twin creator.
    let pb = P::default();
    let cfg_t = MlsGroupCreateConfig::builder().ciphersuite(cs).use_ratchet_tree_extension(true).build();
    let mut gb = MlsGroup::new(&pb, &alice.mls, &cfg_t, alice.cred.clone()).unwrap();
    let (_, welcome_t, _) = gb.add_members(&pb, &alice.mls, &kps).unwrap();
    let welcome_tree_bytes = bytes(&welcome_t);

    let t = Instant::now();
    let mut go = join(&po, welcome, Some(tree.into()));
    let join_ms = ms(t);
    let me = go.own_leaf_index();
    let alice_ok = go.members().any(|m| m.index == LeafNodeIndex::new(0) && attested(&m, &alice.device.public()));
    let all_ok = go.members().filter(|m| m.index.u32() > 0).all(|m| {
        others.iter().any(|o| o.mls.public() == m.signature_key.as_slice() && attested(&m, &o.device.public()))
    });
    c.check(&format!("{code:#06x} N={n}: joiner sees every leaf's OM attestation valid"), alice_ok && all_ok);

    let t = Instant::now();
    let upd = ga.self_update(&pa, &alice.mls, LeafNodeParameters::default()).unwrap();
    let upd_ms = ms(t);
    ga.merge_pending_commit(&pa).unwrap();
    let upd_commit = upd.into_commit();
    let update_full = bytes(&upd_commit);
    let ok = apply_commit(&mut go, &po, upd_commit);
    let msg = ga.create_message(&pa, &alice.mls, &MSG).unwrap();
    let msg_bytes = bytes(&msg);
    let ok = ok && decrypts(&mut go, &po, msg);
    c.check(&format!("{code:#06x} N={n}: first update after the batch add applied and message decrypted"), ok);

    let mut row = json!({
        "suite": format!("{code:#06x}"), "n": n,
        "key_package_bytes": kp_bytes, "key_package_gen_ms": (kp_ms * 100.0).round() / 100.0,
        "add_commit_bytes": bytes(&add_commit), "add_commit_ms": add_ms,
        "welcome_bytes": welcome_bytes, "welcome_with_tree_bytes": welcome_tree_bytes,
        "ratchet_tree_bytes": tree_bytes, "join_ms": join_ms,
        "update_after_batch_add_bytes": update_full, "update_after_batch_add_ms": upd_ms,
        "application_message_bytes": msg_bytes,
    });

    if n >= 8 {
        // Remove every odd leaf except the observer's, if it is odd.
        let odd: Vec<LeafNodeIndex> =
            (1..n as u32).filter(|i| i % 2 == 1 && *i != me.u32()).map(LeafNodeIndex::new).collect();
        let (rm, _, _) = ga.remove_members(&pa, &alice.mls, &odd).unwrap();
        ga.merge_pending_commit(&pa).unwrap();
        let rm_bytes = bytes(&rm);
        let mut ok = apply_commit(&mut go, &po, rm);
        // A fresh update from the creator now fans out to about N/2 surviving copath leaves.
        let t = Instant::now();
        let upd = ga.self_update(&pa, &alice.mls, LeafNodeParameters::default()).unwrap();
        let ms2 = ms(t);
        ga.merge_pending_commit(&pa).unwrap();
        let commit = upd.into_commit();
        let worst = bytes(&commit);
        ok &= apply_commit(&mut go, &po, commit);
        let msg = ga.create_message(&pa, &alice.mls, &MSG).unwrap();
        ok &= decrypts(&mut go, &po, msg);
        c.check(&format!("{code:#06x} N={n}: half-removed tree, worst-case update applied"), ok);
        row["remove_half_commit_bytes"] = json!(rm_bytes);
        row["update_blank_heavy_bytes"] = json!(worst);
        row["update_blank_heavy_ms"] = json!(ms2);
    }
    if (8..=64).contains(&n) {
        let (b, t) = populated::<P>(code, cs, n, c);
        row["update_populated_bytes"] = json!(b);
        row["update_populated_ms"] = json!(t);
    }
    row
}

/// Best case: every parent node populated, so an UpdatePath encrypts once per level. Each member has its own
/// provider and group; the members on even leaves (the leftmost leaf of every parent's subtree) update in turn and
/// everyone processes each commit, then the creator's update is measured.
fn populated<P: OpenMlsProvider + Default>(code: u16, cs: Ciphersuite, n: usize, c: &mut Checks) -> (usize, f64) {
    let ps: Vec<P> = (0..n).map(|_| P::default()).collect();
    let ms_: Vec<Member> = ps.iter().map(|p| member(cs, p.rand())).collect();
    let cfg = MlsGroupCreateConfig::builder().ciphersuite(cs).use_ratchet_tree_extension(false).build();
    let mut g0 = MlsGroup::new(&ps[0], &ms_[0].mls, &cfg, ms_[0].cred.clone()).unwrap();
    let kps: Vec<KeyPackage> = (1..n).map(|i| key_package(cs, &ps[i], &ms_[i])).collect();
    let (_, w, _) = g0.add_members(&ps[0], &ms_[0].mls, &kps).unwrap();
    g0.merge_pending_commit(&ps[0]).unwrap();
    let tree = g0.export_ratchet_tree();
    let mut gs = vec![g0];
    for i in 1..n {
        gs.push(join(&ps[i], w.clone(), Some(tree.clone().into())));
    }
    let mut ok = true;
    for u in (2..n).step_by(2) {
        let li = gs.iter().position(|g| g.own_leaf_index().u32() == u as u32).unwrap();
        let bundle = gs[li].self_update(&ps[li], &ms_[li].mls, LeafNodeParameters::default()).unwrap();
        gs[li].merge_pending_commit(&ps[li]).unwrap();
        let commit = bundle.into_commit();
        for j in 0..n {
            if j != li {
                ok &= apply_commit(&mut gs[j], &ps[j], commit.clone());
            }
        }
    }
    let t = Instant::now();
    let bundle = gs[0].self_update(&ps[0], &ms_[0].mls, LeafNodeParameters::default()).unwrap();
    let t_ms = ms(t);
    gs[0].merge_pending_commit(&ps[0]).unwrap();
    let commit = bundle.into_commit();
    let size = bytes(&commit);
    for j in 1..n {
        ok &= apply_commit(&mut gs[j], &ps[j], commit.clone());
    }
    let m = gs[0].create_message(&ps[0], &ms_[0].mls, &MSG).unwrap();
    ok &= decrypts(&mut gs[n - 1], &ps[n - 1], m);
    c.check(&format!("{code:#06x} N={n}: populated-tree update applied by all {n} members"), ok);
    (size, t_ms)
}

fn group_of_three(cs: Ciphersuite, ps: [&OpenMlsRustCrypto; 3]) -> ([Member; 3], [MlsGroup; 3]) {
    let ms = [member(cs, ps[0].rand()), member(cs, ps[1].rand()), member(cs, ps[2].rand())];
    let cfg = MlsGroupCreateConfig::builder().ciphersuite(cs).use_ratchet_tree_extension(true).capabilities(om_caps()).build();
    let mut ga = MlsGroup::new(ps[0], &ms[0].mls, &cfg, ms[0].cred.clone()).unwrap();
    let kps = [om_key_package(cs, ps[1], &ms[1]), om_key_package(cs, ps[2], &ms[2])];
    let (_, w, _) = ga.add_members(ps[0], &ms[0].mls, &kps).unwrap();
    ga.merge_pending_commit(ps[0]).unwrap();
    let gb = join(ps[1], w.clone(), None);
    let gc = join(ps[2], w, None);
    (ms, [ga, gb, gc])
}

/// Classical (0x0001) group of three OM devices, reinitialized by RFC 9420 ReInit into the hybrid suites.
fn reinit_probe(c: &mut Checks) -> Value {
    let from = SUITES[0].1;
    let to = SUITES[1].1;
    let p = [OpenMlsRustCrypto::default(), OpenMlsRustCrypto::default(), OpenMlsRustCrypto::default()];
    let ([a, b, cm], [mut ga, mut gb, mut gc]) = group_of_three(from, [&p[0], &p[1], &p[2]]);

    // The ReInit proposal carries the successor's GroupContext extensions, so OM's migration binding (ADR-0175 rule 4;
    // a diagnostic stand-in here) is committed in the old group and arrives in every member's new GroupContext.
    let binding = b"OM-PQGB-DIAG binding: ConversationID | GroupControlState hash | group generation 2".to_vec();
    let ext = Extensions::single(Extension::Unknown(OM_CONTEXT_EXT, UnknownExtension(binding.clone()))).unwrap();
    let new_id = GroupId::from_slice(b"om reinit probe successor");
    let proposal = ReInitProposal::new(new_id.clone(), ProtocolVersion::Mls10, to, ext);
    let (prop_msg, _) = ga.propose_reinit(&p[0], proposal.clone(), &a.mls).unwrap();
    let prop_bytes = bytes(&prop_msg);
    for (g, pr) in [(&mut gb, &p[1]), (&mut gc, &p[2])] {
        let pm = MlsMessageIn::from(prop_msg.clone()).try_into_protocol_message().unwrap();
        if let ProcessedMessageContent::ProposalMessage(q) = g.process_message(pr, pm).unwrap().into_content() {
            g.store_pending_proposal(pr.storage(), *q).unwrap();
        }
    }
    let bundle = ga.commit_builder().consume_proposal_store(true).load_psks(p[0].storage()).unwrap()
        .build(p[0].rand(), p[0].crypto(), &a.mls, |_| true).unwrap().stage_commit(&p[0]).unwrap();
    let commit = bundle.into_commit();
    let commit_bytes = bytes(&commit);
    ga.merge_pending_commit(&p[0]).unwrap();
    let merged = apply_commit(&mut gb, &p[1], commit.clone()) && apply_commit(&mut gc, &p[2], commit);
    c.check("reinit: all three merge the ReInit commit and the old group is inactive",
        merged && !ga.is_active() && !gb.is_active() && !gc.is_active());
    c.check("reinit: the old group refuses new application messages", ga.create_message(&p[0], &a.mls, &MSG).is_err());

    // Successor on 0x0010. The leaf signature stays Ed25519, so each device keeps its MLS signature key and its
    // credential, and OpenMLS' member check (same credentials, as a multiset) fits as is.
    let q = [OpenMlsRustCrypto::default(), OpenMlsRustCrypto::default(), OpenMlsRustCrypto::default()];
    let kps = [om_key_package(to, &q[1], &b), om_key_package(to, &q[2], &cm)];
    let t = Instant::now();
    let (mut sa, sb) = MlsGroup::builder().use_ratchet_tree_extension(true).with_capabilities(om_caps())
        .reinit(ga.reinit_info(proposal.clone()).unwrap())
        .build_reinit(&q[0], &a.mls, a.cred.clone(), kps).unwrap();
    let build_ms = ms(t);
    sa.merge_pending_commit(&q[0]).unwrap();
    let sw = sb.into_welcome().unwrap();
    let sw_bytes = sw.tls_serialized_len();
    let jc = MlsGroupJoinConfig::builder().use_ratchet_tree_extension(true).build();
    let mut sbg = StagedWelcome::build_from_reinit(&q[1], &jc, sw.clone(), gb.reinit_info(proposal.clone()).unwrap())
        .unwrap().build().unwrap().into_group(&q[1]).unwrap();
    let mut scg = StagedWelcome::build_from_reinit(&q[2], &jc, sw, gc.reinit_info(proposal.clone()).unwrap())
        .unwrap().build().unwrap().into_group(&q[2]).unwrap();
    c.check("reinit: successor is on 0x0010 with the new group id and the same three attested devices",
        sa.ciphersuite() == to && sbg.group_id() == &new_id && scg.members().count() == 3
            && scg.members().all(|m| [&a, &b, &cm].iter().any(|x| attested(&m, &x.device.public()))));
    let carried = |g: &MlsGroup| g.extensions().unknown(OM_CONTEXT_EXT).is_some_and(|u| u.0 == binding);
    c.check("reinit: OM's binding from the ReInit proposal is in every member's successor GroupContext",
        carried(&sa) && carried(&sbg) && carried(&scg));
    c.check("reinit: successor confirmation tags agree",
        sa.confirmation_tag() == sbg.confirmation_tag() && sa.confirmation_tag() == scg.confirmation_tag());
    let m = sbg.create_message(&q[1], &b.mls, &MSG).unwrap();
    c.check("reinit: a message in the successor decrypts", decrypts(&mut scg, &q[2], m.clone()) && decrypts(&mut sa, &q[0], m));

    // Negative: a successor that drops a member is refused by the remaining member.
    let (pa3, pb3) = (OpenMlsRustCrypto::default(), OpenMlsRustCrypto::default());
    let (_, bundle) = MlsGroup::builder().use_ratchet_tree_extension(true).with_capabilities(om_caps())
        .reinit(ga.reinit_info(proposal.clone()).unwrap())
        .build_reinit(&pa3, &a.mls, a.cred.clone(), [om_key_package(to, &pb3, &b)]).unwrap();
    let r = StagedWelcome::build_from_reinit(&pb3, &jc, bundle.into_welcome().unwrap(), gb.reinit_info(proposal).unwrap())
        .and_then(|j| j.build());
    c.check("reinit (negative): a successor without the third member is refused", matches!(r, Err(WelcomeError::ReInitLeafMismatch)));

    // Into 0x0020 the leaf signature becomes ML-DSA-44: every device needs a new MLS key, so OM's credential
    // (which carries the attestation of that key) changes, and OpenMLS' credential-equality member check refuses a
    // successor of the very same devices. OM then has to compare members by DeviceID and attestation itself.
    let pq = SUITES[2].1;
    let p4 = [OpenMlsRustCrypto::default(), OpenMlsRustCrypto::default(), OpenMlsRustCrypto::default()];
    let ([a4, b4, c4], [mut g4, mut gb4, _]) = group_of_three(from, [&p4[0], &p4[1], &p4[2]]);
    let proposal2 = ReInitProposal::new(GroupId::from_slice(b"om reinit probe mldsa"), ProtocolVersion::Mls10, pq, Extensions::empty());
    let bundle = g4.commit_builder().add_proposal(Proposal::re_init(proposal2.clone())).load_psks(p4[0].storage()).unwrap()
        .build(p4[0].rand(), p4[0].crypto(), &a4.mls, |_| true).unwrap().stage_commit(&p4[0]).unwrap();
    g4.merge_pending_commit(&p4[0]).unwrap();
    let merged = apply_commit(&mut gb4, &p4[1], bundle.into_commit());
    let p5 = [OpenMlsRustCrypto::default(), OpenMlsRustCrypto::default(), OpenMlsRustCrypto::default()];
    let rekey = |m: &Member, pr: &OpenMlsRustCrypto| {
        let mls = SignatureKeyPair::new(pq.signature_algorithm()).unwrap();
        let cred = credential(&m.device, &m.device_id, &mls, pr.rand());
        Member { device_id: m.device_id, device: m.device.clone(), mls, cred }
    };
    let (a5, b5, c5) = (rekey(&a4, &p5[0]), rekey(&b4, &p5[1]), rekey(&c4, &p5[2]));
    // Two successors from the same ReInit: a refused join consumes the joiner's key package, so each attempt
    // gets its own key packages (and providers).
    let successor = |pa: &OpenMlsRustCrypto, pb: &OpenMlsRustCrypto, pc: &OpenMlsRustCrypto| {
        let (_, bundle) = MlsGroup::builder().use_ratchet_tree_extension(true)
            .reinit(g4.reinit_info(proposal2.clone()).unwrap())
            .build_reinit(pa, &a5.mls, a5.cred.clone(), [key_package(pq, pb, &b5), key_package(pq, pc, &c5)])
            .unwrap();
        bundle.into_welcome().unwrap()
    };
    let p6 = [OpenMlsRustCrypto::default(), OpenMlsRustCrypto::default(), OpenMlsRustCrypto::default()];
    let w6 = successor(&p6[0], &p6[1], &p6[2]);
    let strict = StagedWelcome::build_from_reinit(&p6[1], &jc, w6, gb4.reinit_info(proposal2.clone()).unwrap())
        .and_then(|j| j.build());
    c.check("reinit into 0x0020: OpenMLS' credential-equality check refuses the same devices with new leaf keys",
        merged && matches!(strict, Err(WelcomeError::ReInitLeafMismatch)));
    let w5 = successor(&p5[0], &p5[1], &p5[2]);
    let old_devices: Vec<[u8; 16]> = [&a4, &b4, &c4].iter().map(|m| m.device_id).collect();
    let loose = StagedWelcome::build_from_reinit(&p5[1], &jc, w5, gb4.reinit_info(proposal2).unwrap())
        .unwrap().check_members(false).build().unwrap().into_group(&p5[1]).unwrap();
    let same = loose.members().count() == 3
        && loose.members().all(|m| {
            [&a5, &b5, &c5].iter().any(|x| attested(&m, &x.device.public()) && old_devices.contains(&x.device_id))
        });
    c.check("reinit into 0x0020: with OM's own member check (DeviceID + attestation) the same three devices join",
        same && loose.ciphersuite() == pq);

    json!({
        "from": "0x0001", "to": "0x0010", "members": 3,
        "reinit_proposal_bytes": prop_bytes, "reinit_commit_bytes": commit_bytes,
        "successor_welcome_bytes": sw_bytes, "successor_build_ms": build_ms,
    })
}

/// Creator on RustCrypto, joiner on libcrux. Same MLS library, two crypto backends: this checks the backends
/// agree; it is not the ADR-0107 trigger-2 interop, which needs a second, independent MLS implementation.
fn cross_backend(code: u16, cs: Ciphersuite, c: &mut Checks) {
    let (pa, pj) = (OpenMlsRustCrypto::default(), Libcrux::default());
    let (a, j) = (member(cs, pa.rand()), member(cs, pj.rand()));
    let cfg = MlsGroupCreateConfig::builder().ciphersuite(cs).use_ratchet_tree_extension(true).build();
    let mut ga = MlsGroup::new(&pa, &a.mls, &cfg, a.cred.clone()).unwrap();
    let (_, w, _) = ga.add_members(&pa, &a.mls, &[key_package(cs, &pj, &j)]).unwrap();
    ga.merge_pending_commit(&pa).unwrap();
    let mut gj = join(&pj, w, None);
    let upd = gj.self_update(&pj, &j.mls, LeafNodeParameters::default()).unwrap();
    gj.merge_pending_commit(&pj).unwrap();
    let ok = apply_commit(&mut ga, &pa, upd.into_commit());
    let m = gj.create_message(&pj, &j.mls, &MSG).unwrap();
    c.check(&format!("{code:#06x}: RustCrypto creator and libcrux joiner agree (welcome, update, message)"),
        ok && decrypts(&mut ga, &pa, m));
}

fn main() {
    let mut c = Checks(vec![], true);
    let quick = std::env::args().any(|a| a == "--quick");
    let mut rows = vec![];
    for (code, cs) in SUITES {
        for n in SIZES.into_iter().filter(|&n| !quick || n <= 64) {
            eprintln!("measuring {code:#06x} N={n}");
            rows.push(measure::<OpenMlsRustCrypto>(code, cs, n, &mut c));
        }
    }
    let reinit = reinit_probe(&mut c);
    cross_backend(0x0010, SUITES[1].1, &mut c);
    cross_backend(0x0020, SUITES[2].1, &mut c);
    let out = json!({
        "probe": "pq-group-bandwidth",
        "openmls": "0.10.0-rc.2",
        "providers": ["openmls_rust_crypto 0.7.0-rc.2", "openmls_libcrux_crypto 0.5.0-rc.2"],
        "credential": "OM BasicCredential: length byte + DeviceID(16) + attest_leaf (Ed25519 + ML-DSA-65 composite)",
        "code_points": "draft-ietf-mls-pq-ciphersuites; measured only (ADR-0281 rule 3)",
        "quick": quick,
        "application_plaintext_bytes": MSG.len(),
        "rows": rows, "reinit": reinit, "checks": c.0, "pass": c.1,
    });
    println!("{}", serde_json::to_string_pretty(&out).unwrap());
    if !c.1 {
        std::process::exit(1);
    }
}
