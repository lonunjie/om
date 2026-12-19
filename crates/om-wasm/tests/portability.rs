// SPDX-License-Identifier: MPL-2.0
#![cfg(feature = "portability")]

use om_archive_reader::{ArchiveError, EntryKind, Limits, ZipError, read_archive};
use om_core::crypto::{hex, rng::insecure_test_rng::InsecureTestRng, unhex};
use om_wasm::bridge::Bridge;
use serde_json::{Value, json};

fn session() -> impl FnMut(Value) -> Value {
    let mut bridge = Bridge::<InsecureTestRng>::new(
        || panic!("portability must not need entropy"),
        || panic!("portability must not read the clock"),
    );
    move |request| {
        let input = json!({"cmd": "portability", "request": request});
        let envelope: Value =
            serde_json::from_slice(&bridge.handle(&serde_json::to_vec(&input).unwrap())).unwrap();
        envelope
            .get("ok")
            .unwrap_or_else(|| panic!("{envelope}"))
            .clone()
    }
}

fn fixture(name: &str) -> String {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../om-archive-reader/tests/fixtures/om-archive-v1-vectors.json"
    ))
    .unwrap();
    vectors["vectors"]
        .as_array()
        .unwrap()
        .iter()
        .find(|vector| vector["name"] == name)
        .unwrap()["archive_hex"]
        .as_str()
        .unwrap()
        .to_owned()
}

fn readonly(archive_hex: &str, live_control: Value, verdicts: Value) -> Value {
    json!({
        "op": "import_readonly", "archiveHex": archive_hex, "liveControl": live_control,
        "verdicts": verdicts,
    })
}

fn candidate(item: Value) -> Value {
    json!({"item": item, "disappearing": false, "viewOnce": false})
}

#[test]
fn exports_the_plain_vector_byte_for_byte_and_reports_exclusions() {
    let mut call = session();
    let plain = fixture("plain");
    let bytes = unhex(&plain).unwrap();
    let archive = read_archive(&bytes, &Limits::default()).unwrap();
    let mut candidates: Vec<_> = archive.entries.iter().map(|entry| candidate(match entry.kind {
        EntryKind::CanonicalObject => json!({
            "kind": "object", "objectType": entry.declared_type, "bytesHex": hex(&entry.bytes),
        }),
        EntryKind::Blob => json!({
            "kind": "blob", "blobId": entry.path.strip_prefix("blobs/").unwrap(),
            "mediaType": "image/webp", "bytesHex": hex(&entry.bytes),
        }),
        EntryKind::Record => json!({
            "kind": "record", "recordType": entry.declared_type, "stem": "imported-history",
            "bytesHex": hex(&entry.bytes),
        }),
    })).collect();
    candidates.push(candidate(
        json!({"kind": "object", "objectType": "om.device_vault", "bytesHex": "01"}),
    ));
    let mut only_once =
        candidate(json!({"kind": "object", "objectType": "test.event", "bytesHex": "02"}));
    only_once["viewOnce"] = json!(true);
    candidates.push(only_once);
    let mut disappearing =
        candidate(json!({"kind": "object", "objectType": "test.event", "bytesHex": "03"}));
    disappearing["disappearing"] = json!(true);
    candidates.push(disappearing);

    let mut request = json!({
        "op": "export_plan", "candidates": candidates, "selection": {"includeBlobs": true},
        "meta": {
            "archiveId": hex(&archive.archive_id),
            "exportScopeHex": "a16d636f6e766572736174696f6e738166636f6e762d31",
            "sourceAccountHint": null, "includedConversations": ["conv-1"],
            "generatedAtHint": 1_790_000_000, "exporterImplementation": "omarchive-prototype/0",
            "provenanceProfiles": ["om-native", "foreign-import"],
        },
    });
    let plan = call(request.clone());
    assert_eq!(
        plan["report"],
        json!({
            "objects": 3, "blobs": 1, "records": 1, "omittedBlobs": [],
            "excluded": {"secret_type": 1, "view_once": 1, "disappearing": 1},
        })
    );
    request["op"] = json!("export");
    let output = call(request);
    assert_eq!(output["report"], plan["report"]);
    assert_eq!(output["archiveHex"], plain);
    let inspected = call(json!({"op": "inspect", "archiveHex": output["archiveHex"]}));
    assert_eq!(inspected["manifest"]["objects"], 3);
    assert_eq!(
        inspected["modes"],
        json!({
            "read_only": "available", "same_account": "requires_live_validation",
        })
    );
    let view = call(readonly(
        output["archiveHex"].as_str().unwrap(),
        json!([]),
        json!([]),
    ));
    assert_eq!(view["objects"].as_array().unwrap().len(), 3);
    assert!(view["records"].is_array());
}

#[test]
fn matches_reader_refusals_and_imports_partial_and_zip64() {
    let mut call = session();
    let registry = call(json!({"op": "registry"}));
    let codes = &registry["errorCodes"];
    for name in ["encrypted-passphrase", "encrypted-raw-key"] {
        let archive_hex = fixture(name);
        let reason = read_archive(&unhex(&archive_hex).unwrap(), &Limits::default()).unwrap_err();
        assert_eq!(reason, ArchiveError::EncryptedUnsupported);
        let expected = json!({
            "refused": "key_required", "code": codes["key_required"],
            "reason": reason.class_name(),
        });
        assert_eq!(
            call(json!({"op": "inspect", "archiveHex": archive_hex})),
            expected
        );
        assert_eq!(call(readonly(&archive_hex, json!([]), json!([]))), expected);
    }

    let mut bytes = unhex(&fixture("plain")).unwrap();
    // Change the data in the first local ZIP entry and leave its CRC intact.
    let format_data = 30 + usize::from(u16::from_le_bytes([bytes[26], bytes[27]]));
    bytes[format_data] ^= 1;
    let reason = read_archive(&bytes, &Limits::default()).unwrap_err();
    assert_eq!(reason, ArchiveError::Zip(ZipError::Crc));
    let archive_hex = hex(&bytes);
    let expected = json!({
        "refused": "integrity_failure", "code": codes["integrity_failure"], "reason": reason.class_name(),
    });
    assert_eq!(
        call(json!({"op": "inspect", "archiveHex": archive_hex})),
        expected
    );
    assert_eq!(call(readonly(&archive_hex, json!([]), json!([]))), expected);

    for (name, missing) in [("partial-missing-blob", 1), ("plain-zip64-records", 0)] {
        let archive_hex = fixture(name);
        let inspected = call(json!({"op": "inspect", "archiveHex": archive_hex}));
        let view = call(readonly(&archive_hex, json!([]), json!([])));
        assert_eq!(inspected["manifest"]["blobs"], 1);
        assert_eq!(view["missingBlobs"].as_array().unwrap().len(), missing);
        assert_eq!(view["missingBlobs"], inspected["manifest"]["missingBlobs"]);
    }
}

#[test]
fn control_status_uses_each_calls_live_facts_and_never_applies_archive_state() {
    let mut call = session();
    let plain = fixture("plain");
    let bytes = unhex(&plain).unwrap();
    let archive = read_archive(&bytes, &Limits::default()).unwrap();
    let control = archive
        .entries
        .iter()
        .find(|entry| entry.declared_type.as_deref() == Some("test.room.control"))
        .unwrap();
    let digest = control.path.strip_prefix("canonical/objects/").unwrap();
    let verdict = json!({
        "objectType": "test.room.control", "sha256": digest,
        "verified": {"control": {"stream": "room1", "version": "18446744073709551614"}},
    });
    let before = readonly(
        &plain,
        json!([{"stream": "room1", "version": "18446744073709551615"}]),
        json!([verdict]),
    );
    let index = archive
        .entries
        .iter()
        .position(|entry| entry.path == control.path)
        .unwrap();
    let stale = call(before.clone());
    assert_eq!(
        stale["objects"][index]["status"],
        json!({
            "kind": "stale_control", "archived": "18446744073709551614", "live": "18446744073709551615",
        })
    );
    assert_eq!(stale.as_object().unwrap().len(), 4);

    let mut older_live = before.clone();
    older_live["liveControl"][0]["version"] = json!(1);
    let newer = call(older_live);
    assert_eq!(
        newer["objects"][index]["status"]["kind"],
        "control_needs_live_validation"
    );
    let mut mismatched_verdict = before.clone();
    mismatched_verdict["verdicts"][0]["objectType"] = json!("test.event");
    assert_eq!(
        call(mismatched_verdict)["objects"][index]["status"]["kind"],
        "unverified"
    );
    assert_eq!(call(before), stale);

    let mut rehydrate = json!({
        "op": "rehydrate_plan", "view": newer,
        "items": [
            {"id": "history", "viewOnce": false, "device": "revoked"},
            {"id": "gone", "viewOnce": false, "expiry": 7},
            {"id": "later", "viewOnce": false, "expiry": 9},
            {"id": "view-once", "viewOnce": true},
        ],
        "context": {
            "authorizedDevice": false, "accountMatches": false, "now": 7,
            "canEnforceExpiry": false, "liveControl": [], "revokedDevices": ["revoked"],
        },
    });
    assert_eq!(call(rehydrate.clone())["refused"], "unauthorized_device");
    rehydrate["context"]["authorizedDevice"] = json!(true);
    assert_eq!(call(rehydrate.clone())["refused"], "wrong_account");
    rehydrate["context"]["accountMatches"] = json!(true);
    let plan = call(rehydrate);
    assert_eq!(
        plan,
        json!({
            "import": ["history"], "scheduleDeletion": [], "droppedExpired": ["gone"],
            "refusedViewOnce": ["view-once"], "skippedUnenforceable": ["later"],
            "historyOnlyRevokedDevice": ["history"], "needsLiveValidation": [control.path],
            "staleControl": [], "freshSessionsRequired": true,
        })
    );
}

#[test]
fn archived_native_authorship_claim_is_quarantined() {
    let mut call = session();
    let output = call(json!({
        "op": "export",
        "candidates": [candidate(json!({
            "kind": "record", "recordType": "imported_history", "stem": "claim",
            // A single CBOR record with the forbidden field "signature".
            "bytesHex": "81a1697369676e617475726540",
        }))],
        "selection": {"includeBlobs": false},
        "meta": {
            "archiveId": "00".repeat(16), "exportScopeHex": "a0",
            "generatedAtHint": 0, "provenanceProfiles": [],
        },
    }));
    let view = call(readonly(
        output["archiveHex"].as_str().unwrap(),
        json!([]),
        json!([]),
    ));
    assert_eq!(
        view,
        json!({
            "objects": [], "records": [], "missingBlobs": [],
            "quarantined": [{"path": "records/claim.cbor", "index": 0, "reason": "native_authorship_claim"}],
        })
    );
}

/// The host's half of a passphrase recipient: Argon2id with exactly the salt and cost the archive names.
fn derive(pass: &[u8], salt_hex: &str, kdf: &Value) -> String {
    let n = |k: &str| u32::try_from(kdf[k].as_u64().unwrap()).unwrap();
    let params = argon2::Params::new(n("mKib"), n("t"), n("p"), Some(32)).unwrap();
    let mut kek = [0u8; 32];
    argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params)
        .hash_password_into(pass, &unhex(salt_hex).unwrap(), &mut kek)
        .unwrap();
    hex(&kek)
}

#[test]
fn opens_the_encrypted_vectors_with_the_hosts_derived_key_and_never_takes_a_passphrase() {
    let mut call = session();
    let codes = call(json!({"op": "registry"}))["errorCodes"].clone();
    let archive_hex = fixture("encrypted-passphrase");
    let p = call(json!({"op": "protection", "archiveHex": archive_hex}));
    assert_eq!(p["protected"], true);
    let r = &p["recipients"][0];
    assert_eq!(r["type"], "passphrase");
    assert_eq!(r["kdf"], json!({"mKib": 8, "t": 1, "p": 1}));
    let key = json!({"passphraseKek": {
        "saltHex": r["saltHex"], "kdf": r["kdf"],
        "kekHex": derive(b"insecure test passphrase", r["saltHex"].as_str().unwrap(), &r["kdf"]),
    }});
    let inspected = call(json!({"op": "inspect", "archiveHex": archive_hex, "keys": [key]}));
    assert_eq!(inspected["manifest"]["encryptionProfile"], "OMA-ENC-1");
    let plain = call(json!({"op": "inspect", "archiveHex": fixture("plain")}));
    assert_eq!(
        inspected["manifest"]["objects"],
        plain["manifest"]["objects"]
    );
    let view = call(json!({
        "op": "import_readonly", "archiveHex": archive_hex, "liveControl": [], "verdicts": [], "keys": [key],
    }));
    assert!(view.get("refused").is_none(), "{view}");
    let wrong = json!({"passphraseKek": {
        "saltHex": r["saltHex"], "kdf": r["kdf"],
        "kekHex": derive(b"wrong", r["saltHex"].as_str().unwrap(), &r["kdf"]),
    }});
    assert_eq!(
        call(json!({"op": "inspect", "archiveHex": archive_hex, "keys": [wrong]})),
        json!({"refused": "wrong_key", "code": codes["wrong_key"], "reason": "NoMatchingKey"})
    );
    let raw = json!({"rawKey": {"keyHex": hex(&insecure_raw_key())}});
    let raw_hex = fixture("encrypted-raw-key");
    assert_eq!(
        call(json!({"op": "protection", "archiveHex": raw_hex}))["recipients"][0]["type"],
        "raw_key"
    );
    assert!(
        call(json!({"op": "inspect", "archiveHex": raw_hex, "keys": [raw]}))
            .get("manifest")
            .is_some()
    );
    // a passphrase field does not exist: the request is malformed, not read
    assert_eq!(
        call(
            json!({"op": "inspect", "archiveHex": archive_hex, "keys": [{"passphrase": "insecure test passphrase"}]})
        )["refused"],
        "malformed_request"
    );
    assert_eq!(
        call(json!({"op": "protection", "archiveHex": fixture("plain")})),
        json!({"protected": false})
    );
}

/// The vectors' raw key: the prototype's deterministic test bytes for "raw-recovery-key".
fn insecure_raw_key() -> [u8; 32] {
    om_core::crypto::sha256(&[b"raw-recovery-key".as_slice(), &0u64.to_be_bytes()])
}

#[test]
fn a_protected_export_opens_only_with_its_key_and_refuses_a_weak_cost() {
    let mut call = session();
    let plain = unhex(&fixture("plain")).unwrap();
    let archive = read_archive(&plain, &Limits::default()).unwrap();
    let candidates: Vec<_> = archive
        .entries
        .iter()
        .filter(|e| e.kind == EntryKind::CanonicalObject)
        .map(|e| {
            candidate(
                json!({"kind": "object", "objectType": e.declared_type, "bytesHex": hex(&e.bytes)}),
            )
        })
        .collect();
    let meta = json!({
        "archiveId": hex(&archive.archive_id), "exportScopeHex": "a0", "generatedAtHint": 1,
        "provenanceProfiles": ["om-native"],
    });
    let plan = call(json!({"op": "protect_plan"}));
    let salt = plan["saltHex"].as_str().unwrap().to_owned();
    assert_eq!(salt.len(), 32);
    assert_ne!(
        call(json!({"op": "protect_plan"}))["saltHex"],
        plan["saltHex"],
        "a fresh salt each time"
    );
    let kek = derive(b"correct horse battery staple", &salt, &plan["kdf"]);
    let exported = call(json!({
        "op": "export", "candidates": candidates, "selection": {"includeBlobs": false}, "meta": meta,
        "protect": {"saltHex": salt, "kdf": plan["kdf"], "kekHex": kek},
    }));
    let archive_hex = exported["archiveHex"]
        .as_str()
        .unwrap_or_else(|| panic!("{exported}"));
    let codes = call(json!({"op": "registry"}))["errorCodes"].clone();
    assert_eq!(
        call(json!({"op": "inspect", "archiveHex": archive_hex}))["refused"],
        "key_required"
    );
    let p = call(json!({"op": "protection", "archiveHex": archive_hex}));
    let r = &p["recipients"][0];
    assert_eq!(r["saltHex"], json!(salt));
    let key = json!({"passphraseKek": {"saltHex": salt, "kdf": r["kdf"], "kekHex": kek}});
    let inspected = call(json!({"op": "inspect", "archiveHex": archive_hex, "keys": [key]}));
    assert_eq!(inspected["manifest"]["objects"], 3);
    let weak = call(json!({
        "op": "export", "candidates": [], "selection": {"includeBlobs": false}, "meta": meta,
        "protect": {"saltHex": salt, "kdf": {"mKib": 4, "t": 1, "p": 1}, "kekHex": kek},
    }));
    assert_eq!(
        weak,
        json!({"refused": "weak_protection", "code": codes["weak_protection"]})
    );
    // ADR-0344 F1: the salt already protected one export, so a second export under it (which would wrap a new
    // archive key under the same key-encryption key and zero nonce) is refused, and so is a salt Core never issued.
    let again = call(json!({
        "op": "export", "candidates": candidates, "selection": {"includeBlobs": false}, "meta": meta,
        "protect": {"saltHex": salt, "kdf": plan["kdf"], "kekHex": kek},
    }));
    assert_eq!(again["refused"], "weak_protection", "{again}");
    let foreign = "00112233445566778899aabbccddeeff";
    let foreign_kek = derive(b"correct horse battery staple", foreign, &plan["kdf"]);
    let unissued = call(json!({
        "op": "export", "candidates": candidates, "selection": {"includeBlobs": false}, "meta": meta,
        "protect": {"saltHex": foreign, "kdf": plan["kdf"], "kekHex": foreign_kek},
    }));
    assert_eq!(unissued["refused"], "weak_protection", "{unissued}");
}

#[test]
fn a_recovery_key_opens_the_export_on_its_own_and_a_wrong_key_or_a_changed_byte_does_not() {
    let mut call = session();
    let codes = call(json!({"op": "registry"}))["errorCodes"].clone();
    let plain = unhex(&fixture("plain")).unwrap();
    let archive = read_archive(&plain, &Limits::default()).unwrap();
    let candidates: Vec<_> = archive
        .entries
        .iter()
        .filter(|e| e.kind == EntryKind::CanonicalObject)
        .map(|e| {
            candidate(
                json!({"kind": "object", "objectType": e.declared_type, "bytesHex": hex(&e.bytes)}),
            )
        })
        .collect();
    let meta = json!({
        "archiveId": hex(&archive.archive_id), "exportScopeHex": "a0", "generatedAtHint": 1,
        "provenanceProfiles": ["om-native"],
    });
    // Each export takes a fresh plan, as the host does: a salt opens one export only (ADR-0344 F1).
    let export = |call: &mut dyn FnMut(Value) -> Value, recovery: bool| {
        let plan = call(json!({"op": "protect_plan"}));
        let salt = plan["saltHex"].as_str().unwrap().to_owned();
        let kek = derive(b"correct horse battery staple", &salt, &plan["kdf"]);
        let mut out = call(json!({
            "op": "export", "candidates": candidates, "selection": {"includeBlobs": false}, "meta": meta,
            "protect": {"saltHex": salt, "kdf": plan["kdf"], "kekHex": kek, "recoveryKey": recovery},
        }));
        out["test"] = json!({"saltHex": salt, "kdf": plan["kdf"], "kekHex": kek});
        out
    };

    // Without the option nothing changes: one passphrase recipient and no key in the reply.
    let without = export(&mut call, false);
    assert!(without.get("recoveryKeyHex").is_none(), "{without}");
    let p = call(json!({"op": "protection", "archiveHex": without["archiveHex"]}));
    assert_eq!(p["recipients"].as_array().unwrap().len(), 1);

    let exported = export(&mut call, true);
    let archive_hex = exported["archiveHex"]
        .as_str()
        .unwrap_or_else(|| panic!("{exported}"))
        .to_owned();
    let key_hex = exported["recoveryKeyHex"].as_str().unwrap().to_owned();
    assert_eq!(unhex(&key_hex).unwrap().len(), 32);
    assert_ne!(
        export(&mut call, true)["recoveryKeyHex"],
        json!(key_hex),
        "a fresh recovery key each time"
    );
    let p = call(json!({"op": "protection", "archiveHex": archive_hex}));
    let types: Vec<_> = p["recipients"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["type"].clone())
        .collect();
    assert_eq!(types, vec![json!("passphrase"), json!("raw_key")]);
    assert!(
        !archive_hex.contains(&key_hex),
        "the key is not in the archive"
    );

    // Round trip: the recovery key alone opens it, and so does the passphrase alone.
    let raw = json!({"rawKey": {"keyHex": key_hex}});
    let pass = json!({"passphraseKek": exported["test"].clone()});
    for key in [&raw, &pass] {
        let inspected = call(json!({"op": "inspect", "archiveHex": archive_hex, "keys": [key]}));
        assert_eq!(inspected["manifest"]["objects"], 3, "{inspected}");
        let view = call(json!({
            "op": "import_readonly", "archiveHex": archive_hex, "liveControl": [], "verdicts": [], "keys": [key],
        }));
        assert!(view.get("refused").is_none(), "{view}");
    }

    // A wrong recovery key, one changed bit of the right one, or another export's key is refused.
    let mut flipped = unhex(&key_hex).unwrap();
    flipped[0] ^= 1;
    let other = export(&mut call, true)["recoveryKeyHex"].clone();
    for wrong in [json!(hex(&[7u8; 32])), json!(hex(&flipped)), other] {
        assert_eq!(
            call(
                json!({"op": "inspect", "archiveHex": archive_hex, "keys": [{"rawKey": {"keyHex": wrong}}]})
            ),
            json!({"refused": "wrong_key", "code": codes["wrong_key"], "reason": "NoMatchingKey"})
        );
    }
    assert_eq!(
        call(
            json!({"op": "inspect", "archiveHex": archive_hex, "keys": [{"rawKey": {"keyHex": "00"}}]})
        )["refused"],
        "malformed_request"
    );

    // A changed byte in any stored entry's data is refused, never read, with the recovery key. (Unauthenticated zip
    // header fields such as a timestamp are outside the profile's integrity, so only entry data is changed here.)
    let bytes = unhex(&archive_hex).unwrap();
    let mut spans = Vec::new();
    let mut at = 0;
    while at + 30 <= bytes.len() && bytes[at..at + 4] == *b"PK\x03\x04" {
        let u16_at = |i: usize| usize::from(u16::from_le_bytes([bytes[i], bytes[i + 1]]));
        let size = u32::from_le_bytes(bytes[at + 18..at + 22].try_into().unwrap()) as usize;
        let start = at + 30 + u16_at(at + 26) + u16_at(at + 28);
        spans.push(start..start + size);
        at = start + size;
    }
    assert!(
        spans.len() >= 2,
        "an encrypted archive has a header and a payload"
    );
    let mut integrity = 0;
    for at in spans.into_iter().flat_map(|s| s.step_by(5)) {
        let mut tampered = bytes.clone();
        tampered[at] ^= 0x40;
        let r = call(json!({"op": "inspect", "archiveHex": hex(&tampered), "keys": [raw]}));
        let refused = r["refused"]
            .as_str()
            .unwrap_or_else(|| panic!("byte {at} changed and it still opened: {r}"));
        if refused == "integrity_failure" {
            integrity += 1;
        }
    }
    assert!(
        integrity > 0,
        "some changes reach the authenticated content"
    );
}

#[test]
fn repack_moves_an_old_archive_to_the_newest_profile_and_never_takes_a_passphrase() {
    let mut call = session();
    let old_hex = fixture("encrypted-passphrase");
    let r = call(json!({"op": "protection", "archiveHex": old_hex}))["recipients"][0].clone();
    let old_key = json!({"passphraseKek": {
        "saltHex": r["saltHex"], "kdf": r["kdf"],
        "kekHex": derive(b"insecure test passphrase", r["saltHex"].as_str().unwrap(), &r["kdf"]),
    }});
    let plan = call(json!({"op": "protect_plan"}));
    let salt = plan["saltHex"].as_str().unwrap().to_owned();
    let kek = derive(b"a new passphrase for the new file", &salt, &plan["kdf"]);
    let protect = json!({"saltHex": salt, "kdf": plan["kdf"], "kekHex": kek, "recoveryKey": true});
    let out =
        call(json!({"op": "repack", "archiveHex": old_hex, "keys": [old_key], "protect": protect}));
    let new_hex = out["archiveHex"]
        .as_str()
        .unwrap_or_else(|| panic!("{out}"))
        .to_owned();
    assert_eq!(out["from"]["encryptionProfile"], "OMA-ENC-1");
    assert_eq!(
        out["from"]["protection"]["recipients"][0]["type"],
        "passphrase"
    );
    assert_eq!(out["to"]["encryptionProfile"], "OMA-ENC-1");
    assert_eq!(out["to"]["formatVersion"], "om-archive-v1");
    let old_view = call(json!({"op": "inspect", "archiveHex": old_hex, "keys": [old_key]}));
    assert_ne!(out["to"]["archiveId"], old_view["manifest"]["archiveId"]);
    // Opens with the new passphrase's key and with the recovery key, each on its own; the old key no longer opens it.
    let new_key = json!({"passphraseKek": {"saltHex": salt, "kdf": plan["kdf"], "kekHex": kek}});
    let raw = json!({"rawKey": {"keyHex": out["recoveryKeyHex"]}});
    for key in [&new_key, &raw] {
        let view = call(json!({"op": "inspect", "archiveHex": new_hex, "keys": [key]}));
        assert_eq!(
            view["manifest"]["objects"], old_view["manifest"]["objects"],
            "{view}"
        );
        assert_eq!(view["manifest"]["records"], old_view["manifest"]["records"]);
        assert_eq!(view["manifest"]["archiveId"], out["to"]["archiveId"]);
    }
    assert_eq!(
        call(json!({"op": "inspect", "archiveHex": new_hex, "keys": [old_key]}))["refused"],
        "wrong_key"
    );
    // The salt protected this file, so it is not taken again (ADR-0344 F1).
    let again =
        call(json!({"op": "repack", "archiveHex": old_hex, "keys": [old_key], "protect": protect}));
    assert_eq!(again["refused"], "weak_protection", "{again}");
}

#[test]
fn repack_refuses_a_tampered_archive_a_missing_key_and_removing_protection() {
    let mut call = session();
    let plain = call(json!({"op": "repack", "archiveHex": fixture("plain")}));
    let plain_hex = plain["archiveHex"]
        .as_str()
        .unwrap_or_else(|| panic!("{plain}"));
    assert_eq!(plain["from"]["encryptionProfile"], Value::Null);
    assert_eq!(plain["to"]["encryptionProfile"], Value::Null);
    assert_eq!(
        call(json!({"op": "inspect", "archiveHex": plain_hex}))["manifest"]["objects"],
        call(json!({"op": "inspect", "archiveHex": fixture("plain")}))["manifest"]["objects"]
    );
    let raw_hex = fixture("encrypted-raw-key");
    let raw = json!({"rawKey": {"keyHex": hex(&insecure_raw_key())}});
    assert_eq!(
        call(json!({"op": "repack", "archiveHex": raw_hex, "keys": [raw]}))["refused"],
        "weak_protection",
        "a protected archive is never repacked without protection"
    );
    let fresh = |call: &mut dyn FnMut(Value) -> Value| {
        let plan = call(json!({"op": "protect_plan"}));
        let salt = plan["saltHex"].as_str().unwrap().to_owned();
        let kek = derive(b"another passphrase", &salt, &plan["kdf"]);
        json!({"saltHex": salt, "kdf": plan["kdf"], "kekHex": kek})
    };
    let protect = fresh(&mut call);
    assert_eq!(
        call(json!({"op": "repack", "archiveHex": raw_hex, "protect": protect}))["refused"],
        "key_required"
    );
    let mut bytes = unhex(&raw_hex).unwrap();
    let at = bytes.len() / 2;
    bytes[at] ^= 1;
    let protect = fresh(&mut call);
    let tampered =
        call(json!({"op": "repack", "archiveHex": hex(&bytes), "keys": [raw], "protect": protect}));
    assert!(tampered.get("archiveHex").is_none(), "{tampered}");
    assert!(tampered.get("refused").is_some(), "{tampered}");
    assert_eq!(
        call(json!({"op": "repack", "archiveHex": raw_hex, "keys": [{"passphrase": "x"}]}))["refused"],
        "malformed_request"
    );
}
