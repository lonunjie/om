// SPDX-License-Identifier: MPL-2.0
//! Core's side of the ADR-0286 group migration vectors (`verification/vectors/group-migration-vectors.json.gz`): every
//! migration and migration-welcome frame body goes through `decode_frame` (the frame-level semantic rules of ADR-0322:
//! exactly one tree, a tree blob only when it would not fit, the blob's fixed shape), every `om.group_profile` value
//! through `GroupProfileExt::decode`, and every accepted `GroupMigration` record through `Migration::decode` (the
//! cross-field rules, including the in-place limit-only record of ADR-0328). The product codec replays the same file
//! in om-codec.

use flate2::read::GzDecoder;
use om_codec::cbor::unhex;
use om_core::crypto::cbor::{self, V};
use om_core::groups::carriage::{FrameBody, decode_frame, envelope_body};
use om_core::groups::migration::{GroupProfileExt, Migration};
use serde_json::Value as J;
use std::io::Read;

fn corpus() -> J {
    let p = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../verification/vectors/group-migration-vectors.json.gz");
    let mut s = String::new();
    GzDecoder::new(&std::fs::read(p).unwrap()[..])
        .read_to_string(&mut s)
        .unwrap();
    serde_json::from_str(&s).unwrap()
}

fn bytes(v: &J) -> Vec<u8> {
    match &v["hex"] {
        J::String(s) => unhex(s),
        J::Array(parts) => parts
            .iter()
            .flat_map(|p| match p {
                J::String(s) => unhex(s),
                J::Object(o) => {
                    vec![unhex(o["fill"].as_str().unwrap())[0]; o["len"].as_u64().unwrap() as usize]
                }
                _ => panic!(),
            })
            .collect(),
        _ => panic!(),
    }
}

fn frame(kind: u64, body: Vec<u8>) -> Vec<u8> {
    cbor::encode(&V::M(vec![
        (0, V::U(33)),
        (1, V::U(1)),
        (2, V::U(kind)),
        (3, V::B(body)),
    ]))
}

#[test]
fn migration_frame_bodies_through_decode_frame() {
    let mut bad = Vec::new();
    let mut seen = 0;
    for v in corpus()["structs"].as_array().unwrap() {
        let Some(kind) = v["frame_kind"].as_u64() else {
            continue;
        };
        seen += 1;
        let id = v["id"].as_str().unwrap();
        let body = bytes(v);
        match (
            v["core"].as_str().unwrap(),
            decode_frame(&frame(kind, body)),
        ) {
            ("accept", Ok(FrameBody::Migration { .. })) if kind == 7 => {}
            ("accept", Ok(FrameBody::MigrationWelcome { .. })) if kind == 8 => {}
            ("reject", Err(_)) => {}
            (want, got) => bad.push(format!("{id}: expected {want}, got {got:?}")),
        }
    }
    assert!(bad.is_empty(), "{bad:#?}");
    assert!(seen >= 30, "only {seen} frame body vectors");
}

#[test]
fn group_profile_extension_values() {
    let mut bad = Vec::new();
    let mut seen = 0;
    for v in corpus()["structs"].as_array().unwrap() {
        if v["struct"] != "OmGroupProfileExt" {
            continue;
        }
        seen += 1;
        let id = v["id"].as_str().unwrap();
        let b = bytes(v);
        match (v["expect"].as_str().unwrap(), GroupProfileExt::decode(&b)) {
            ("accept", Ok(x)) if x.encode() == b => {}
            ("reject", Err(e)) if Some(e.0) == v["error"].as_str() => {}
            (want, got) => bad.push(format!(
                "{id}: expected {want} ({}), got {got:?}",
                v["error"]
            )),
        }
    }
    assert!(bad.is_empty(), "{bad:#?}");
    assert!(seen >= 6);
}

/// Every wire-valid record: the plain ones pass Core's cross-field rules and re-encode to the same body; the semantic
/// fixtures fail with the error their rule names.
#[test]
fn migration_records_through_core() {
    let mut bad = Vec::new();
    let mut seen = 0;
    for v in corpus()["vectors"].as_array().unwrap() {
        if v["object"] != "GroupMigration" || v["expect"] != "accept" {
            continue;
        }
        seen += 1;
        let id = v["id"].as_str().unwrap();
        let body = envelope_body(&bytes(v)).unwrap();
        let got = Migration::decode(&body);
        match v["semantic_rule"].as_str() {
            None => match got {
                Ok(m) if m.body().as_deref() == Ok(&body[..]) => {}
                Ok(_) if id.ends_with("noncritical-extension-preserved") => {}
                other => bad.push(format!("{id}: {other:?}")),
            },
            Some(rule) => match got {
                Err(e) if rule.ends_with(e.0) => {}
                other => bad.push(format!("{id}: expected `{rule}`, got {other:?}")),
            },
        }
    }
    assert!(bad.is_empty(), "{bad:#?}");
    assert!(seen >= 10, "only {seen} records");
}
