// SPDX-License-Identifier: MPL-2.0
//! ADR-0369 "Size": what one device pays to send one change, and one message, to a group of `n` devices, through the
//! calls a host makes (seal, large body, report done), each commit counted and finished. The group's records are put
//! into the profile directly: real route records, a real OpenMLS engine record and Commit. Not measured: the journal,
//! the disk, the network, the wasm boundary.
//!   OM_SIZE=500 OM_BATCH=64 cargo test -p om-core --release --features groups-openmls --lib drain_of -- --ignored --nocapture

use super::*;
use crate::crypto::hex;
use crate::crypto::rng::insecure_test_rng::InsecureTestRng;
use crate::groups::carriage::{self as cg, OutItem, OutTarget, PeerRoute, RouteRecord};
use crate::groups::flow::{GroupDeviceRec, GroupWire, Outbound, Target};
use crate::groups::mls::{CryptoEnv, GroupCrypto};
use crate::groups::openmls::OpenMlsGroupCrypto as Eng;
use crate::groups::store::GroupCryptoRec;
use crate::host::BlobReceipt;
use crate::route::RelayEntry;
use crate::runtime::LoopbackNetwork;
use crate::runtime::Runtime;
use std::io::Read;
use std::sync::Arc;
use std::time::Instant;

const CONV: [u8; 32] = [9; 32];
const GID: [u8; 24] = [0x6a; 24];

#[derive(Default)]
struct Tally {
    commits: u64,
    bytes: u64,
}

impl Tally {
    fn finish(&mut self, core: &mut Core<InsecureTestRng>, step: Step) {
        let Some(c) = step.commit else { return };
        self.commits += 1;
        self.bytes += (c.writes.iter())
            .filter_map(|w| w.value.as_ref())
            .map(|v| v.len() as u64)
            .sum::<u64>();
        core.finish_commit(c.id, true).unwrap();
    }
}

fn status_kib(key: &str) -> u64 {
    std::fs::read_to_string("/proc/self/status")
        .ok()
        .and_then(|s| {
            let line = s.lines().find(|l| l.starts_with(key))?;
            line.split_whitespace().nth(1)?.parse().ok()
        })
        .unwrap_or(0)
}

fn id_of(i: u16) -> [u8; 16] {
    let mut id = [7u8; 16];
    id[..2].copy_from_slice(&i.to_be_bytes());
    id
}

/// An engine holding `n` leaves (batch adds, the worst case), and the Commit and message it would send.
fn engine_of(n: u16, rng: &mut InsecureTestRng) -> (GroupCryptoRec, String, String) {
    let profile = crate::groups::migration::HYBRID_PQ_DRAFT_LARGE_GROUP_PROFILE;
    let now_ms = 1_790_000_000_000;
    macro_rules! e {
        () => {
            &mut CryptoEnv {
                rng: &mut *rng,
                now_ms,
            }
        };
    }
    let kps: Vec<Vec<u8>> = (1..n)
        .map(|i| {
            let mut d = Eng::new(&id_of(i)).unwrap();
            d.key_package_for(e!(), profile).unwrap().bytes
        })
        .collect();
    let mut eng = Eng::new(&id_of(0)).unwrap();
    eng.create_group_for(e!(), &GID, &CONV, profile).unwrap();
    for batch in kps.chunks(50) {
        eng.add_commit(e!(), &GID, batch).unwrap();
        eng.merge_pending(&GID).unwrap();
    }
    let message = eng.encrypt_application(e!(), &GID, &[b'x'; 200]).unwrap();
    let up = eng.update_commit(e!(), &GID).unwrap();
    eng.merge_pending(&GID).unwrap();
    (GroupCryptoRec::of(&eng), hex(&up.commit), hex(&message))
}

/// A signed intent and binding the frame's decoder accepts, from the committed transport vectors.
fn signed_change_parts() -> (Vec<u8>, Vec<u8>) {
    let path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../verification/vectors/group-transport-vectors.json.gz");
    let mut text = String::new();
    flate2::read::GzDecoder::new(&std::fs::read(path).unwrap()[..])
        .read_to_string(&mut text)
        .unwrap();
    let json: serde_json::Value = serde_json::from_str(&text).unwrap();
    let vector = (json["vectors"].as_array().unwrap().iter())
        .find(|v| v["id"] == "GroupTransportFrame/commit")
        .unwrap();
    let bytes = |v: &serde_json::Value| crate::crypto::unhex(v.as_str().unwrap()).unwrap();
    let frame = match &vector["hex"] {
        serde_json::Value::Array(parts) => (parts.iter())
            .flat_map(|p| match p.as_object() {
                Some(o) => vec![bytes(&o["fill"])[0]; o["len"].as_u64().unwrap() as usize],
                None => bytes(p),
            })
            .collect(),
        whole => bytes(whole),
    };
    let cg::FrameBody::Commit {
        intent, binding, ..
    } = cg::decode_frame(&frame).unwrap()
    else {
        panic!("not a Commit frame")
    };
    (intent, binding)
}

#[test]
#[ignore = "a measurement, not a check"]
fn drain_of_a_large_group() {
    let var = |k: &str, d: u16| std::env::var(k).map_or(d, |v| v.parse().unwrap());
    let n = var("OM_SIZE", 500);
    let batch = usize::from(var("OM_BATCH", 64));
    let mut rng = InsecureTestRng::from_label(b"drain");
    let net = LoopbackNetwork::default();
    let mut rt = Runtime::new("sender", &net);
    let ctx = rt.open("p-sender");
    rt.dispatch(
        &ctx,
        "create-1",
        IntentBody::CreateIdentityProfile {
            label: "Sender".into(),
        },
    );
    rt.flush_net(&ctx);
    let now_s = rt.clock.get() / 1000;
    let (engine, commit, message) = engine_of(n, &mut rng);
    let room = hex(&CONV);
    let core = &mut rt.core;
    let slot = core.profiles.get_mut(&ctx.profile_id).unwrap();
    let st = &mut slot.state;
    let dev = st.device.as_ref().unwrap();
    let account = dev.account_id;
    let body = crate::crypto::binding::Credential {
        device_id: dev.device_id,
        account_id: account,
        signing_pk: dev.signer.public(),
        ik: [3; 32],
        capabilities: vec![],
    }
    .body();
    let credential = hex(&cg::sign_device_credential(
        &dev.signer,
        &dev.device_id,
        &body,
        [1; 32],
    ));
    // every peer signs with this device's key: only the sizes and the check of each route matter here
    for i in 1..n {
        let expires = now_s + 1_000_000;
        let entry = RelayEntry::new("https://home.example/relay", &[7u8; 32], expires).unwrap();
        let (_, delivery) = crate::crypto::delivery::new_key(entry.binding(), expires, &mut rng);
        let record = RouteRecord {
            device_id: id_of(i),
            delivery,
            relays: vec![entry],
        }
        .sign(&dev.signer, [1; 32])
        .unwrap();
        let key = hex(&id_of(i));
        st.app
            .group_carriage
            .peers
            .entry(room.clone())
            .or_default()
            .insert(
                key.clone(),
                PeerRoute {
                    record: hex(&record),
                    credential: credential.clone(),
                    expires_at: expires,
                    endpoint_pk: String::new(),
                },
            );
        st.app
            .group_devices
            .entry(room.clone())
            .or_default()
            .insert(
                key,
                GroupDeviceRec {
                    account: hex(&account),
                    pk: hex(&dev.signer.public()),
                },
            );
    }
    st.app.group_crypto = Some(engine);
    let (intent, binding) = signed_change_parts();
    let change = Arc::new(GroupWire::Commit {
        conversation_id: room.clone(),
        committer_device: hex(&id_of(0)),
        actor_device: hex(&id_of(0)),
        signed_binding: hex(&binding),
        commit,
        intent: "00".repeat(32),
        added: vec![],
        signed_intent: Some(hex(&intent)),
    });
    let text = Arc::new(GroupWire::App {
        conversation_id: room.clone(),
        ciphertext: message,
    });
    queued_of_a_large_group(core, &ctx, n, [text.clone(), change.clone()]);
    core.profiles
        .get_mut(&ctx.profile_id)
        .unwrap()
        .state
        .app
        .group_carriage
        .queues
        .clear();
    for (what, wire) in [("message", text), ("change", change)] {
        let slot = core.profiles.get_mut(&ctx.profile_id).unwrap();
        for i in 1..n {
            slot.state.app.group_carriage.outbox.push(OutItem {
                id: u64::from(i),
                intent_id: Some("77".repeat(16)),
                to: OutTarget::Device {
                    account: hex(&account),
                    device: hex(&id_of(i)),
                },
                wire: wire.clone(),
                since_s: now_s,
            });
        }
        slot.committed = slot.state.encode().unwrap();
        let stored: usize = slot.committed.values().map(Vec::len).sum();
        let _ = std::fs::write("/proc/self/clear_refs", "5"); // Linux: forget the peak so far
        let before_kib = status_kib("VmRSS:");
        let mut tally = Tally::default();
        let mut done = vec![];
        let started = Instant::now();
        for i in 1..n {
            let out = Outbound {
                to: Target::Device {
                    account: account.to_vec(),
                    device: id_of(i).to_vec(),
                },
                wire: wire.clone(),
            };
            let (sealed, step) = core.group_frame_send(&ctx, &out).unwrap();
            tally.finish(core, step);
            if let Err(e) = sealed {
                assert_eq!(e.0, "large_frame");
                let (prepared, step) = core.group_large_prepare(&ctx, &out).unwrap();
                tally.finish(core, step);
                for (blob_id, ciphertext) in prepared.unwrap().1 {
                    let receipt = BlobReceipt {
                        read_cap: vec![1; 32],
                        locations: vec!["https://home.example/blob".into()],
                        digest: crate::attach::ciphertext_digest(&ciphertext),
                        expires_at: None,
                    };
                    let (ok, step) = core.group_large_receipt(&ctx, &blob_id, &receipt).unwrap();
                    ok.unwrap();
                    tally.finish(core, step);
                }
                let (sealed, step) = core.group_large_send(&ctx, &out).unwrap();
                sealed.unwrap();
                tally.finish(core, step);
            }
            done.push(u64::from(i));
            if done.len() == batch || i == n - 1 {
                let step = core.group_outbox_done(&ctx, &done).unwrap();
                tally.finish(core, step);
                done.clear();
            }
        }
        println!(
            "{n} devices, {what}, {batch} per report: {:.1} s, {} commits, {} B written; state {stored} B queued; peak +{} MiB over {} MiB",
            started.elapsed().as_secs_f64(),
            tally.commits,
            tally.bytes,
            status_kib("VmHWM:").saturating_sub(before_kib) / 1024,
            before_kib / 1024,
        );
        assert!(core.group_outbox(&ctx).unwrap().is_empty());
    }
}

/// The same two sends through the group's queue (ADR-0420): the step that turns a copy per device into one item.
fn queued_of_a_large_group(
    core: &mut Core<InsecureTestRng>,
    ctx: &ProfileExecutionContext,
    n: u16,
    wires: [Arc<GroupWire>; 2],
) {
    use crate::groups::queue::{EXTENSION, RoomQueue};
    use om_codec::Value;
    let room = hex(&CONV);
    let map = |e: Vec<(u64, Value)>| {
        Value::Map(e.into_iter().map(|(k, v)| (Value::Uint(k), v)).collect())
    };
    let mut state = crate::groups::genesis(&crate::groups::GenesisParams {
        conversation_id: CONV.to_vec(),
        creator: crate::groups::Principal::account(vec![1; 32]),
        creator_incarnation: vec![2; 16],
        creator_device: id_of(0).to_vec(),
        admin_role_id: vec![3; 16],
        member_role_id: vec![4; 16],
        name: "Large".into(),
        protection: 1,
    })
    .unwrap();
    let home = map(vec![
        (0, Value::Text("https://beacon.example".into())),
        (1, Value::Bytes(vec![5; 32])),
    ]);
    state.extensions = Some(Value::Map(vec![(
        Value::Text(EXTENSION.into()),
        map(vec![(0, Value::Bool(true)), (1, home)]),
    )]));
    let slot = core.profiles.get_mut(&ctx.profile_id).unwrap();
    let app = &mut slot.state.app;
    app.groups
        .insert(room.clone(), crate::groups::GroupRec::of(&state));
    app.group_mls_ids.insert(room.clone(), hex(&GID));
    app.group_carriage.queues.insert(
        room.clone(),
        RoomQueue {
            cap: Some(hex(&[6; 32])),
            read: Some(hex(&[7; 32])),
            write: Some(hex(&[8; 32])),
            registered: true,
            ..RoomQueue::default()
        },
    );
    for (what, wire) in ["message", "change"].into_iter().zip(wires) {
        let slot = core.profiles.get_mut(&ctx.profile_id).unwrap();
        let account = slot.state.device.as_ref().unwrap().account_id;
        for i in 1..n {
            slot.state.app.group_carriage.outbox.push(OutItem {
                id: u64::from(i),
                intent_id: None,
                to: OutTarget::Device {
                    account: hex(&account),
                    device: hex(&id_of(i)),
                },
                wire: wire.clone(),
                since_s: 0,
            });
        }
        slot.committed = slot.state.encode().unwrap();
        let mut tally = Tally::default();
        let started = Instant::now();
        let (r, step) = core
            .group_queue_done(ctx, &CONV, &Default::default())
            .unwrap();
        r.unwrap();
        tally.finish(core, step);
        let work = core.group_queue_work(ctx).unwrap();
        let items: Vec<usize> = work[0].writes.iter().map(|w| w.item.len() / 2).collect();
        println!(
            "{n} devices, {what} through the queue: {:.2} s, {} B written, items of {items:?} B",
            started.elapsed().as_secs_f64(),
            tally.bytes,
        );
        assert!(
            items.len() <= 1,
            "a frame too large for the queue stays direct"
        );
        let app = &mut core.profiles.get_mut(&ctx.profile_id).unwrap().state.app;
        app.group_carriage.outbox.clear();
    }
}
