// SPDX-License-Identifier: MPL-2.0
//! Replays the ADR-0307 Room-scope carriage vectors (`verification/vectors/room-scope-wire-vectors.json.gz`:
//! ConversationEvent kinds 19 `scope.control_head` and 20 `scope.installation`) through the product codec. Under the W4
//! registry every verdict, error class and re-encoding must match; the W0, W1 and W3 registries must reject both kinds as
//! later-wave values. The two prototype codecs and the two CDDL tools agree on the same file (room-scope-wire/run.py).

use flate2::read::GzDecoder;
use om_codec::cbor::{encode, from_diag, unhex};
use om_codec::schema::Registry;
use serde_json::Value as J;
use std::io::Read;
use std::path::PathBuf;

fn corpus() -> Vec<J> {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../verification/vectors/room-scope-wire-vectors.json.gz");
    let raw = std::fs::read(path).expect("vectors present");
    let mut s = String::new();
    GzDecoder::new(&raw[..]).read_to_string(&mut s).unwrap();
    let doc: J = serde_json::from_str(&s).unwrap();
    doc["vectors"].as_array().unwrap().clone()
}

fn hex(v: &J) -> Vec<u8> {
    unhex(v["hex"].as_str().expect("plain hex"))
}

#[test]
fn room_scope_corpus_replays_exactly_under_w4() {
    let reg = Registry::load_w4();
    let vectors = corpus();
    let mut bad = Vec::new();
    let (mut accepted, mut rejected) = (0, 0);
    for v in &vectors {
        let id = v["id"].as_str().unwrap();
        let bytes = hex(v);
        match (
            v["expect"].as_str().unwrap(),
            reg.check("ConversationEvent", &bytes, false),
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
                if let Some(dv) = v.get("value")
                    && encode(&from_diag(dv)) != bytes
                {
                    bad.push(format!("{id}: value does not encode to the bytes"));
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
        accepted >= 6 && rejected >= 24,
        "{accepted} accepted, {rejected} rejected"
    );
}

#[test]
fn decoders_before_w4_reject_both_kinds() {
    for (wave, reg) in [
        ("W0", Registry::load()),
        ("W1", Registry::load_w1()),
        ("W3", Registry::load_w3()),
    ] {
        for v in corpus().iter().filter(|v| v["expect"] == "accept") {
            let got = reg.check("ConversationEvent", &hex(v), false);
            assert_eq!(got.err(), Some("value_range"), "{wave} {}", v["id"]);
        }
    }
}
