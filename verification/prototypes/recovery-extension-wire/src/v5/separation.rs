// SPDX-License-Identifier: Apache-2.0
//! `RK2-02`: the relationship key is independent of the root, and no other code reaches the cipher.

use super::*;
use crate::relationship::{
    BASE32, BASE64URL, check, encode_radix, relationship_key, relationship_sheet,
    relationship_text, to_sheet_form,
};
use om_core::recovery_record as record;
use om_core::recovery_sheet::{OwnerCheckpoint, Parsed, Sheet, parse};
use std::cell::Cell;

const KEY: [u8; 32] = {
    let mut key = [0; 32];
    let mut i = 0;
    while i < 32 {
        key[i] = i as u8;
        i += 1;
    }
    key
};
const PLACE: [u8; 32] = {
    let mut scope = [0; 32];
    let mut i = 0;
    while i < 32 {
        scope[i] = 0xa0 + i as u8;
        i += 1;
    }
    scope
};
const GENERATION: u64 = 0x1234;
const PIN: OwnerCheckpoint = OwnerCheckpoint {
    account_id: ACCOUNT,
    generation: 7,
    acs_hash: [0x22; 32],
};

/// The relationship-code entry with a counted cipher. A key is released only after every check.
struct Entry {
    root: Sheet,
    layer: Vec<u8>,
    cipher_calls: Cell<usize>,
}

impl Entry {
    fn open(&self, key: Option<&[u8; 32]>, scope: &[u8; 32]) -> bool {
        let Some(key) = key else { return false };
        self.cipher_calls.set(self.cipher_calls.get() + 1);
        record::open_snapshot_layer(key, scope, GENERATION, &self.layer).is_ok()
    }

    fn submit(&self, binary: &[u8], scope: &[u8; 32]) -> (usize, bool) {
        let before = self.cipher_calls.get();
        let opened = self.open(relationship_key(binary, &self.root), scope);
        (self.cipher_calls.get() - before, opened)
    }
}

fn owner_entry(parsed: Option<Parsed>) -> Option<&'static str> {
    match parsed? {
        Parsed::Legacy(_) => Some("root"),
        Parsed::Sheet(sheet) => Some(if sheet.is_full() { "root" } else { "place" }),
    }
}

fn checked(mut binary: Vec<u8>) -> Vec<u8> {
    let end = binary.len() - 4;
    let sum = check(&binary[..end]);
    binary[end..].copy_from_slice(&sum);
    binary
}

fn root_sheet(root: [u8; 32]) -> Sheet {
    Sheet::full_v2(root, PLACE, None, HOST, PIN).unwrap()
}

#[test]
fn rk2_02_independent_keys_and_no_wrong_kind_reaches_the_cipher() {
    let root = root_sheet(ROOT);
    let relationship = relationship_sheet(&root, &KEY);
    let layer = record::seal_snapshot_layer(
        &KEY,
        &PLACE,
        GENERATION,
        KEY[..12].try_into().unwrap(),
        &record::RelationshipSnapshot::default(),
    );
    let v1_root = Sheet::full(ROOT, PLACE, None, HOST).unwrap().to_bytes();
    let v1_place = Sheet::place_only(PLACE, None, HOST).unwrap().to_bytes();
    let legacy_check = sha256(&[b"OM-RECOVERY-KEY-DISPLAY-CHECK", &ROOT]);
    let legacy = [&ROOT[..], &legacy_check[..3]].concat();
    let entry = Entry {
        root,
        layer,
        cipher_calls: Cell::new(0),
    };

    let mut submissions = serde_json::Map::new();
    for (name, raw) in [
        ("v2_root", entry.root.to_bytes()),
        ("v1_root", v1_root.clone()),
        ("v1_place", v1_place.clone()),
        ("legacy_root", legacy),
        ("v2_relationship", relationship.clone()),
    ] {
        let compact = encode_radix(&raw, BASE32, 5);
        let owner = owner_entry(parse(&compact).ok());
        let (cipher_calls, opened) = entry.submit(&raw, &PLACE);
        // The printed and scanned forms reach the same verdict as the bytes.
        let qr = format!("om:recover/{}", encode_radix(&raw, BASE64URL, 6));
        for text in [&compact, &to_sheet_form(&compact), &qr] {
            let key = relationship_text(text, &entry.root);
            assert_eq!(key.is_some(), cipher_calls == 1, "{name}");
            assert_eq!(entry.open(key.as_ref(), &PLACE), opened, "{name}");
        }
        submissions.insert(
            name.into(),
            json!({
                "binary": hex(&raw), "compact": compact, "owner_entry": owner,
                "cipher_calls": cipher_calls, "opened": opened
            }),
        );
    }

    let mut sweeps = serde_json::Map::new();
    for (name, layout) in [
        ("v2_root", entry.root.to_bytes()),
        ("v1_root", v1_root),
        ("v1_place", v1_place),
    ] {
        let mut transcript = Vec::new();
        let (mut roots, mut places, mut relationships) = (vec![], vec![], vec![]);
        let before = entry.cipher_calls.get();
        for version in 0..=255u8 {
            for kind in 0..=255u8 {
                let mut raw = layout.clone();
                raw[..2].copy_from_slice(&[version, kind]);
                let raw = checked(raw);
                transcript.extend_from_slice(&raw);
                match owner_entry(Sheet::from_bytes(&raw).ok().map(Parsed::Sheet)) {
                    Some("root") => roots.push([version, kind]),
                    Some(_) => places.push([version, kind]),
                    None => {}
                }
                if entry.submit(&raw, &PLACE).0 != 0 {
                    relationships.push([version, kind]);
                }
            }
        }
        sweeps.insert(
            name.into(),
            json!({
                "submissions": 65536,
                "submissions_sha256": hex(&sha256(&[&transcript])),
                "accepted": {"root": roots, "place": places, "relationship": relationships},
                "cipher_calls": entry.cipher_calls.get() - before
            }),
        );
    }

    let mut mismatched = serde_json::Map::new();
    let last = relationship.len() - 5;
    for (name, at, value) in [
        ("scope", 34, 0xa1),
        ("port", 67, 1),
        ("host", 69, b'g'),
        ("checkpoint", last, 0x23),
    ] {
        let mut raw = relationship.clone();
        assert_ne!(raw[at], value);
        raw[at] = value;
        let raw = checked(raw);
        let (cipher_calls, opened) = entry.submit(&raw, &PLACE);
        mismatched.insert(
            name.into(),
            json!({"binary": hex(&raw), "cipher_calls": cipher_calls, "opened": opened}),
        );
    }
    let other_scope = [0xb1; 32];
    let (cipher_calls, opened) = entry.submit(&relationship, &other_scope);

    let keys = record::RecordKeys::derive(&ROOT, &PLACE);
    let auth = RecoveryRoot::from_bytes(ROOT).auth_signer(EPOCH);
    let derived = [
        ("read_cap", keys.read_cap),
        ("write_cap", keys.write_cap),
        ("record_key", keys.record_key),
        ("snapshot_key", keys.snapshot_key),
        ("locator", keys.locator),
        ("auth_ed25519_seed", auth.ed_seed),
        ("auth_mldsa_seed", auth.mldsa_seed),
    ];
    assert_ne!(KEY, ROOT);
    for (name, value) in &derived {
        assert_ne!(KEY, *value, "{name}");
    }
    let contains = |raw: &[u8], secret: &[u8; 32]| raw.windows(32).any(|w| w == secret);
    assert_eq!(relationship[2..34], KEY);
    assert!(!contains(&relationship, &ROOT));
    assert!(!contains(&entry.root.to_bytes(), &KEY));
    // Another root with the same place and checkpoint yields the identical relationship code.
    let second = root_sheet([0x99; 32]);
    assert_eq!(relationship_sheet(&second, &KEY), relationship);
    assert_eq!(relationship_key(&relationship, &second), Some(&KEY));

    let derived: serde_json::Map<_, _> = derived
        .iter()
        .map(|(name, value)| ((*name).into(), json!(hex(value))))
        .collect();
    let actual = json!({
        "root": hex(&ROOT), "relationship_key": hex(&KEY), "scope": hex(&PLACE),
        "root_derived_values": derived,
        "layer": hex(&entry.layer),
        "aad": hex(&record::snapshot_associated_data(&PLACE, GENERATION)),
        "submissions": submissions,
        "version_and_kind_sweeps": sweeps,
        "mismatched_public_fields": mismatched,
        "other_scope_context": {
            "aad": hex(&record::snapshot_associated_data(&other_scope, GENERATION)),
            "cipher_calls": cipher_calls, "opened": opened
        }
    });
    let golden = vector("RK2-02");
    for (field, value) in actual.as_object().unwrap() {
        assert_eq!(*value, golden[field], "{field}");
    }
    assert_eq!(actual, golden);
}
