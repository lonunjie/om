// SPDX-License-Identifier: MPL-2.0
//! Replays the ADR-0286 group migration vectors (`verification/vectors/group-migration-vectors.json.gz`:
//! GroupMigration 69, GroupTransportFrame kinds 7 and 8, and the `FrameBodyMigration`, `FrameBodyMigrationWelcome`
//! and `FrameBodyProfileReady` structs) through the product codec under the W1 overlay: verdict, exact error class,
//! byte-identical re-encoding and the derived signature and hash inputs. The two prototype codecs and the two CDDL
//! tools agree on the same file (group-migration-wire/run.sh); Core's own rules are replayed in om-core.

use flate2::read::GzDecoder;
use om_codec::cbor::{encode, from_diag, unhex};
use om_codec::derive::{bytes_of, derived};
use om_codec::schema::Registry;
use serde_json::Value as J;
use std::io::Read;
use std::path::PathBuf;

fn expand_hex(h: &J) -> Vec<u8> {
    match h {
        J::String(s) => unhex(s),
        J::Array(parts) => parts
            .iter()
            .flat_map(|p| match p {
                J::String(s) => unhex(s),
                J::Object(o) => {
                    vec![unhex(o["fill"].as_str().unwrap())[0]; o["len"].as_u64().unwrap() as usize]
                }
                _ => panic!("bad hex segment"),
            })
            .collect(),
        _ => panic!("bad hex"),
    }
}

fn corpus() -> J {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../verification/vectors/group-migration-vectors.json.gz");
    let mut s = String::new();
    GzDecoder::new(&std::fs::read(p).expect("vectors present")[..])
        .read_to_string(&mut s)
        .unwrap();
    serde_json::from_str(&s).unwrap()
}

fn pick(x: &J) -> Vec<(String, J)> {
    ["kind", "hex", "input_hex", "sha256"]
        .iter()
        .filter_map(|k| x.get(*k).map(|v| ((*k).to_string(), v.clone())))
        .collect()
}

#[test]
fn group_migration_corpus_replays_exactly() {
    let reg = Registry::load_w1();
    let vectors = corpus()["vectors"].as_array().unwrap().clone();
    let mut bad = Vec::new();
    let (mut accepted, mut rejected) = (0, 0);
    for v in &vectors {
        let id = v["id"].as_str().unwrap();
        let name = v["object"].as_str().unwrap();
        let bytes = expand_hex(&v["hex"]);
        match (
            v["expect"].as_str().unwrap(),
            reg.check(name, &bytes, false),
        ) {
            ("reject", Err(e)) => {
                rejected += 1;
                if Some(e) != v["error"].as_str() {
                    bad.push(format!("{id}: error {e} != {}", v["error"]));
                }
            }
            ("accept", Ok(val)) => {
                accepted += 1;
                if encode(&val) != bytes {
                    bad.push(format!("{id}: re-encode differs"));
                }
                if encode(&from_diag(&v["value"])) != bytes {
                    bad.push(format!("{id}: value does not encode to the bytes"));
                }
                if let Some(bv) = v.get("body_value")
                    && encode(&from_diag(bv)) != bytes_of(val.get(1))
                {
                    bad.push(format!("{id}: body_value does not encode to the body"));
                }
                let got: Vec<_> = derived(&reg, name, &val, &bytes).iter().map(pick).collect();
                let want: Vec<_> = v["derived"].as_array().unwrap().iter().map(pick).collect();
                if got != want {
                    bad.push(format!("{id}: derived signature/hash inputs differ"));
                }
            }
            (want, got) => bad.push(format!(
                "{id}: expected {want}, got {:?}",
                got.map(|_| "accept")
            )),
        }
    }
    assert!(bad.is_empty(), "{bad:#?}");
    assert!(
        accepted >= 15 && rejected >= 45,
        "accepted {accepted} rejected {rejected}"
    );
}

/// The frame body structs are checked as registered structs, the way Core checks a frame body before it reads it.
/// `OmGroupProfileExt` is not a registry struct (Core's `GroupProfileExt::decode` owns it), so it is replayed in om-core.
#[test]
fn migration_frame_body_structs_replay_exactly() {
    let reg = Registry::load_w1();
    let mut bad = Vec::new();
    let mut seen = 0;
    for v in corpus()["structs"].as_array().unwrap() {
        let name = v["struct"].as_str().unwrap();
        if name == "OmGroupProfileExt" {
            continue;
        }
        seen += 1;
        let id = v["id"].as_str().unwrap();
        let bytes = expand_hex(&v["hex"]);
        match (
            v["expect"].as_str().unwrap(),
            reg.check_struct(name, &bytes, 131_000),
        ) {
            ("reject", Err(e)) if Some(e) == v["error"].as_str() => {}
            ("reject", Err(e)) => bad.push(format!("{id}: error {e} != {}", v["error"])),
            ("accept", Ok(val)) if encode(&val) == bytes => {}
            ("accept", Ok(_)) => bad.push(format!("{id}: re-encode differs")),
            (want, got) => bad.push(format!(
                "{id}: expected {want}, got {:?}",
                got.map(|_| "accept")
            )),
        }
    }
    assert!(bad.is_empty(), "{bad:#?}");
    assert!(seen >= 35, "only {seen} struct vectors");
}
