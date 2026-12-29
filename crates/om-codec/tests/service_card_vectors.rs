// SPDX-License-Identifier: MPL-2.0
//! Replays the bot card vectors (`verification/prototypes/service-card-wire/vectors.json`, ADR-0443,
//! `spec/cddl/service-card.cddl`), written with the services-wire Python codec, through the product codec: every
//! positive is accepted and re-encodes to the identical bytes, every negative is refused.

use om_codec::cbor::{encode, unhex};
use om_codec::schema::Registry;
use serde_json::Value as J;
use std::path::PathBuf;

#[test]
fn service_card_vectors_replay_through_the_product_codec() {
    let p = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../verification/prototypes/service-card-wire/vectors.json");
    let doc: J = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
    let (pos, neg) = (
        doc["positive"].as_array().unwrap(),
        doc["negative"].as_array().unwrap(),
    );
    assert!(pos.len() >= 3 && neg.len() >= 10, "corpus shrank");
    let registry = Registry::load_w4();
    for v in pos {
        let id = v["id"].as_str().unwrap();
        let wire = unhex(v["wire_hex"].as_str().unwrap());
        let val = registry
            .check("ServiceCard", &wire, false)
            .unwrap_or_else(|e| panic!("{id}: {e}"));
        assert_eq!(encode(&val), wire, "{id}");
    }
    for v in neg {
        let id = v["id"].as_str().unwrap();
        let wire = unhex(v["wire_hex"].as_str().unwrap());
        assert!(
            registry.check("ServiceCard", &wire, false).is_err(),
            "{id}: accepted"
        );
    }
}
