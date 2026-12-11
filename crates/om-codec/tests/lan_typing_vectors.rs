// SPDX-License-Identifier: MPL-2.0
//! ADR-0235 TYPE-01, adopted by ADR-0288: the typing frame (`lan-typing`, kind 9) through the product codec. The two
//! accepted byte strings are fixed by the ADR; the refusals cover each rule the ADR names (duplicate field, state 0 and 3,
//! an extra key, a foreign key, a transfer id, a wrong version), and kind 9 is a W1 value that a W0 reading refuses.

use om_codec::cbor::{encode, unhex};
use om_codec::schema::Registry;

fn check(hex: &str) -> Result<Vec<u8>, &'static str> {
    Registry::load_w1()
        .check_lan_frame(&unhex(hex), 131_068)
        .map(|v| encode(&v))
}

#[test]
fn start_and_stop_are_the_exact_adr_bytes() {
    for hex in ["a3000101091001", "a3000101091002"] {
        assert_eq!(check(hex), Ok(unhex(hex)), "{hex}");
    }
}

#[test]
fn every_malformed_typing_frame_is_refused() {
    for (name, hex) in [
        ("state 0", "a3000101091000"),
        ("state 3", "a3000101091003"),
        ("state as bytes", "a30001010910417a"),
        ("state negative", "a3000101091020"),
        ("missing state", "a200010109"),
        ("duplicate state", "a4000101091001 1001"),
        ("extra key 17", "a40001010910011100"),
        ("foreign key 13", "a4000101090d011001"),
        (
            "carries a transfer id",
            "a4000101090250000102030405060708090a0b0c0d0e0f1001",
        ),
        ("version 2", "a3000201091001"),
        ("trailing byte", "a300010109100100"),
        ("non-canonical order", "a3000101091001"),
    ] {
        if name == "non-canonical order" {
            // key 16 before key 1: not canonical order
            assert!(check("a3000110010109").is_err(), "{name}");
            continue;
        }
        let hex = hex.replace(' ', "");
        assert!(check(&hex).is_err(), "{name}: {hex}");
    }
}

#[test]
fn kind_9_is_not_a_w0_value() {
    assert!(
        Registry::load()
            .check_lan_frame(&unhex("a3000101091001"), 131_068)
            .is_err()
    );
}

/// Kinds 1 to 8 still need their 16-byte id: relaxing key 2 in the registry for kind 9 changes no earlier frame.
#[test]
fn earlier_kinds_still_require_their_id() {
    // object_end without key 2, and ack without key 2
    assert_eq!(check("a200010103"), Err("missing_field"));
    assert_eq!(check("a3000101040e00"), Err("missing_field"));
    // a typing state on an object_end is a foreign key
    assert_eq!(
        check(
            "a400010103025000010203040506070809 0a0b0c0d0e0f1001"
                .replace(' ', "")
                .as_str()
        ),
        Err("unknown_field")
    );
}
