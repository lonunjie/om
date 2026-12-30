// SPDX-License-Identifier: MPL-2.0
//! Replays `verification/vectors/recovery-sheet-vectors.json.gz` (ADR-0200 section 9) through Core. The vectors come from an
//! independent Python encoder/parser (hashlib + base64): layouts, both checks, text forms, the QR form, every layout
//! rejection, the legacy 35-byte form, the one-substitution correction and the redirect rules.

use flate2::read::GzDecoder;
use om_core::recovery_record::ProviderHome;
use om_core::recovery_sheet::*;
use serde_json::Value as J;
use std::io::Read;

fn corpus() -> J {
    let p = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../verification/vectors/recovery-sheet-vectors.json.gz");
    let raw = std::fs::read(p).expect("vectors present");
    let mut s = String::new();
    GzDecoder::new(&raw[..]).read_to_string(&mut s).unwrap();
    serde_json::from_str(&s).unwrap()
}

fn hx(v: &J) -> Vec<u8> {
    om_core::crypto::unhex(v.as_str().unwrap()).unwrap()
}

fn error_name(e: SheetError) -> String {
    match e {
        SheetError::LineCheck(n) => format!("line_check:{n}"),
        e => e.name().to_string(),
    }
}

#[test]
fn layouts_checks_and_every_text_form() {
    let c = corpus();
    for s in c["sheets"].as_array().unwrap() {
        let id = s["id"].as_str().unwrap();
        let scope: [u8; 32] = hx(&s["scope"]).try_into().unwrap();
        let port = (s["port"].as_u64().unwrap() != 0).then(|| s["port"].as_u64().unwrap() as u16);
        let host = s["host"].as_str().unwrap();
        let sheet = if s["kind"] == 1 {
            Sheet::full(hx(&s["root"]).try_into().unwrap(), scope, port, host).unwrap()
        } else {
            Sheet::place_only(scope, port, host).unwrap()
        };
        assert_eq!(sheet.to_bytes(), hx(&s["binary_hex"]), "{id}: binary");
        assert_eq!(
            sheet.to_bytes()[sheet.to_bytes().len() - 4..],
            hx(&s["check_hex"])[..],
            "{id}: check"
        );
        assert_eq!(
            sheet.to_compact(),
            s["compact"].as_str().unwrap(),
            "{id}: compact"
        );
        assert_eq!(
            sheet.to_sheet_form(),
            s["sheet_form"].as_str().unwrap(),
            "{id}: sheet form"
        );
        assert_eq!(sheet.to_qr(), s["qr"].as_str().unwrap(), "{id}: qr");
        for text in [
            s["compact"].as_str().unwrap().to_string(),
            s["sheet_form"].as_str().unwrap().to_string(),
            s["qr"].as_str().unwrap().to_string(),
            s["compact"].as_str().unwrap().to_lowercase(),
        ] {
            assert_eq!(parse(&text), Ok(Parsed::Sheet(sheet.clone())), "{id}");
        }
        assert_eq!(sheet.is_full(), s["kind"] == 1);
    }
    for l in c["line_checks"].as_array().unwrap() {
        assert_eq!(
            line_check(
                l["index"].as_u64().unwrap() as usize,
                l["payload"].as_str().unwrap()
            ),
            l["check"].as_str().unwrap()
        );
    }
}

#[test]
fn legacy_form_is_accepted_and_never_produced() {
    let c = corpus();
    let l = &c["legacy"];
    let root: [u8; 32] = hx(&l["root"]).try_into().unwrap();
    for t in [l["text"].as_str().unwrap(), l["grouped"].as_str().unwrap()] {
        assert_eq!(parse(t), Ok(Parsed::Legacy(LegacyKey(root))));
    }
    assert_eq!(
        parse(l["bad_check"].as_str().unwrap()),
        Err(SheetError::Check)
    );
}

#[test]
fn every_rejection_names_its_reason() {
    let c = corpus();
    let negs = c["negatives"].as_array().unwrap();
    assert!(negs.len() >= 45, "{}", negs.len());
    for n in negs {
        let r = parse(n["text"].as_str().unwrap());
        let got = r.as_ref().err().map(|e| error_name(*e));
        if n["id"] == "version-2" {
            // Version 2 now exists (ADR-0203): a version-2 string with no checkpoint is still refused, as a missing one.
            assert_eq!(got.as_deref(), Some("length"), "{}", n["id"]);
            continue;
        }
        assert_eq!(got.as_deref(), n["error"].as_str(), "{}", n["id"]);
    }
}

#[test]
fn one_substitution_correction() {
    let c = corpus();
    for k in c["corrections"].as_array().unwrap() {
        assert_eq!(
            suggest_correction(k["typed"].as_str().unwrap()).as_deref(),
            k["corrected"].as_str(),
            "{}",
            k["id"]
        );
    }
    for f in c["first_bad_line"].as_array().unwrap() {
        assert_eq!(
            first_bad_line(f["text"].as_str().unwrap()).map(|n| n as u64),
            f["line"].as_u64()
        );
    }
}

#[test]
fn redirect_rules() {
    let c = corpus();
    for r in c["redirect"].as_array().unwrap() {
        let scope = r["scope"]
            .as_str()
            .map(|s| hx(&J::String(s.into())).try_into().unwrap());
        let place = ProviderHome::new(
            r["host"].as_str().unwrap(),
            r["port"].as_u64().map(|p| p as u16),
            scope,
        );
        let visited: Vec<(String, [u8; 32])> = r["visited"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| {
                (
                    v[0].as_str().unwrap().to_string(),
                    hx(&v[1]).try_into().unwrap(),
                )
            })
            .collect();
        let got = match check_redirect(&place, &visited, r["hops"].as_u64().unwrap() as usize) {
            Ok(()) => "ok",
            Err(RedirectRefusal::TooManyHops) => "too_many_hops",
            Err(RedirectRefusal::Host) => "host",
            Err(RedirectRefusal::NoScope) => "no_scope",
            Err(RedirectRefusal::Visited) => "visited",
        };
        assert_eq!(got, r["expect"].as_str().unwrap(), "{}", r["id"]);
    }
}

/// The second written code (ADR-0230 `RK2-01`, `RK2-02`, `RK2-03`): the version 2 `kind = 3` sheet and the sealed
/// contact layer, byte for byte as the two independent codecs of `verification/vectors/recovery-extension-v*.json`
/// write them, and every version and kind pair accepted only for what it is.
#[test]
fn the_second_code_matches_the_independent_vectors() {
    use om_core::recovery_record as rr;
    let load = |name: &str| -> J {
        let p = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../verification/vectors")
            .join(name);
        serde_json::from_str(&std::fs::read_to_string(p).expect("vectors")).unwrap()
    };
    let v1 = load("recovery-extension-v1.json");
    let v5 = load("recovery-extension-v5.json");
    let sheet_of = |text: &str| match parse(text).expect("sheet") {
        Parsed::Sheet(s) => s,
        Parsed::Legacy(_) => panic!("legacy"),
    };

    let one = &v1["RK2-01"];
    let s = sheet_of(one["compact"].as_str().unwrap());
    assert!(
        s.root().is_none() && !s.is_full(),
        "the second code is no root"
    );
    assert_eq!(
        s.relationship_key().unwrap().to_vec(),
        hx(&v5["RK2-02"]["relationship_key"])
    );
    assert_eq!(s.to_bytes(), hx(&one["binary"]));
    assert_eq!(s.to_qr(), one["qr"].as_str().unwrap());
    assert_eq!(sheet_of(one["sheet"].as_str().unwrap()), s);
    assert_eq!(s.checkpoint.unwrap().to_bytes(), hx(&one["checkpoint"]));
    let made = Sheet::relationship(
        *s.relationship_key().unwrap(),
        s.scope,
        s.port,
        &s.host,
        s.checkpoint.unwrap(),
    )
    .unwrap();
    assert_eq!(made.to_sheet_form(), one["sheet"].as_str().unwrap());

    let two = &v5["RK2-02"];
    let key: [u8; 32] = hx(&two["relationship_key"]).try_into().unwrap();
    let scope: [u8; 32] = hx(&two["scope"]).try_into().unwrap();
    let layer = hx(&two["layer"]);
    let generation = 0x1234;
    assert_eq!(
        rr::snapshot_associated_data(&scope, generation),
        hx(&two["aad"])
    );
    let snapshot = rr::open_snapshot_layer(&key, &scope, generation, &layer).expect("opens");
    assert_eq!(snapshot.to_bytes(), hx(&v1["RK2-03"]["plaintext"]));
    assert_eq!(
        rr::seal_snapshot_layer(
            &key,
            &scope,
            generation,
            layer[..12].try_into().unwrap(),
            &snapshot
        ),
        layer
    );
    let root: [u8; 32] = hx(&two["root"]).try_into().unwrap();
    assert!(rr::open_snapshot_layer(&root, &scope, generation, &layer).is_err());

    // Every version and kind pair over each base sheet, with its check recomputed.
    let sweeps = &two["version_and_kind_sweeps"];
    for base in ["v2_root", "v1_root", "v1_place"] {
        let bytes = hx(&two["submissions"][base]["binary"]);
        let (mut root, mut place, mut second) = (vec![], vec![], vec![]);
        for version in 0..=255u8 {
            for kind in 0..=255u8 {
                let mut b = bytes[..bytes.len() - 4].to_vec();
                (b[0], b[1]) = (version, kind);
                let check = om_core::crypto::sig::ds_hash(LBL_SHEET_CHECK, &b);
                b.extend_from_slice(&check[..4]);
                if let Ok(s) = Sheet::from_bytes(&b) {
                    let found = serde_json::json!([version, kind]);
                    if s.root().is_some() {
                        root.push(found);
                    } else if s.relationship_key().is_some() {
                        second.push(found);
                    } else {
                        place.push(found);
                    }
                }
            }
        }
        let want = &sweeps[base]["accepted"];
        assert_eq!(serde_json::json!(root), want["root"], "{base}");
        assert_eq!(serde_json::json!(place), want["place"], "{base}");
        assert_eq!(serde_json::json!(second), want["relationship"], "{base}");
    }
}
