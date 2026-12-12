// SPDX-License-Identifier: MPL-2.0
//! `OMA-ENC-1` (ADR-0310): the second implementation of the encrypted profile. It opens the prototype's committed
//! encrypted vectors, reproduces them byte for byte from their own contents and the published insecure test keys, and
//! refuses wrong keys, below-floor and over-ceiling costs, an altered header and altered entries.
mod support;
use om_archive_reader::writer::*;
use om_archive_reader::{
    ArchiveKey, Argon2Params, EntryKind, KdfPolicy, Limits, RecipientInfo, enc, inspect_protection,
    read_archive, read_archive_keyed,
};
use sha2::Digest as _;

const PASS: &[u8] = b"insecure test passphrase";
const TEST_KDF: Argon2Params = Argon2Params {
    m_kib: 8,
    t: 1,
    p: 1,
};

/// The prototype's deterministic test bytes (NOT random): SHA-256 in counter mode over a label.
fn test_bytes<const N: usize>(label: &str) -> [u8; N] {
    let mut out = Vec::new();
    let mut i = 0u64;
    while out.len() < N {
        out.extend(
            sha2::Sha256::new()
                .chain_update(label)
                .chain_update(i.to_be_bytes())
                .finalize(),
        );
        i += 1;
    }
    out[..N].try_into().unwrap()
}

fn argon2id(pass: &[u8], salt: &[u8; 16], a: Argon2Params) -> [u8; 32] {
    let params = argon2::Params::new(a.m_kib, a.t, a.p, Some(32)).unwrap();
    let ctx = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    let mut out = [0u8; 32];
    ctx.hash_password_into(pass, salt, &mut out).unwrap();
    out
}

fn test_policy() -> KdfPolicy {
    KdfPolicy {
        insecure_test_kdf: true,
        ..KdfPolicy::default()
    }
}

fn vector(name: &str) -> Vec<u8> {
    support::vectors()
        .into_iter()
        .find(|v| v.name == name)
        .unwrap()
        .bytes
}

/// The keys the vectors publish, as the host would offer them (the passphrase only as its derived key).
fn published_keys(bytes: &[u8]) -> Vec<ArchiveKey> {
    let mut keys = vec![ArchiveKey::RawKey(test_bytes("raw-recovery-key"))];
    let p = inspect_protection(bytes, &Limits::default(), &test_policy())
        .unwrap()
        .unwrap();
    for r in &p.recipients {
        if let RecipientInfo::Passphrase { salt, params } = r {
            keys.push(ArchiveKey::PassphraseKek {
                salt: *salt,
                params: *params,
                kek: argon2id(PASS, salt, *params),
            });
        }
    }
    keys
}

fn contents(
    a: &om_archive_reader::Archive<'_>,
) -> Vec<(String, EntryKind, Vec<u8>, Option<String>)> {
    a.entries
        .iter()
        .map(|e| {
            (
                e.path.clone(),
                e.kind,
                e.bytes.to_vec(),
                e.declared_type.clone(),
            )
        })
        .collect()
}

#[test]
fn both_encrypted_vectors_open_and_hold_exactly_the_plain_vectors_contents() {
    let plain_bytes = vector("plain");
    let plain = read_archive(&plain_bytes, &Limits::default()).unwrap();
    for name in ["encrypted-passphrase", "encrypted-raw-key"] {
        let bytes = vector(name);
        assert_eq!(
            read_archive(&bytes, &Limits::default())
                .unwrap_err()
                .class_name(),
            "encrypted_unsupported",
            "{name}: the unkeyed reader stays plain-only"
        );
        let a = read_archive_keyed(
            &bytes,
            &Limits::default(),
            &published_keys(&bytes),
            &test_policy(),
        )
        .unwrap_or_else(|e| panic!("{name}: {e}"));
        assert!(a.encrypted);
        assert_eq!(a.archive_id, plain.archive_id);
        assert_eq!(contents(&a), contents(&plain), "{name}");
        assert!(a.missing_blobs.is_empty());
    }
}

#[test]
fn the_header_says_how_to_derive_the_key_and_nothing_secret() {
    let p = inspect_protection(
        &vector("encrypted-passphrase"),
        &Limits::default(),
        &test_policy(),
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        p.recipients,
        vec![RecipientInfo::Passphrase {
            salt: test_bytes("salt"),
            params: TEST_KDF
        }]
    );
    let p = inspect_protection(
        &vector("encrypted-raw-key"),
        &Limits::default(),
        &test_policy(),
    )
    .unwrap()
    .unwrap();
    assert_eq!(
        p.recipients,
        vec![RecipientInfo::RawKey {
            key_id: enc::raw_key_id(&test_bytes("raw-recovery-key"))
        }]
    );
    assert_eq!(
        inspect_protection(&vector("plain"), &Limits::default(), &test_policy()).unwrap(),
        None
    );
}

#[test]
fn the_vectors_token_cost_is_refused_outside_test_mode_before_any_key_is_tried() {
    let bytes = vector("encrypted-passphrase");
    let keys = published_keys(&bytes);
    let policy = KdfPolicy::default();
    assert_eq!(
        inspect_protection(&bytes, &Limits::default(), &policy)
            .unwrap_err()
            .class_name(),
        "KdfParams"
    );
    assert_eq!(
        read_archive_keyed(&bytes, &Limits::default(), &keys, &policy)
            .unwrap_err()
            .class_name(),
        "KdfParams"
    );
}

#[test]
fn a_wrong_or_missing_key_is_one_answer() {
    let bytes = vector("encrypted-passphrase");
    let salt = test_bytes("salt");
    let wrong = ArchiveKey::PassphraseKek {
        salt,
        params: TEST_KDF,
        kek: argon2id(b"wrong", &salt, TEST_KDF),
    };
    let stale = ArchiveKey::PassphraseKek {
        salt: [0; 16],
        params: TEST_KDF,
        kek: argon2id(PASS, &[0; 16], TEST_KDF),
    };
    for keys in [
        vec![],
        vec![wrong],
        vec![stale],
        vec![ArchiveKey::RawKey([9; 32])],
    ] {
        assert_eq!(
            read_archive_keyed(&bytes, &Limits::default(), &keys, &test_policy())
                .unwrap_err()
                .class_name(),
            "NoMatchingKey"
        );
    }
}

/// Rebuilds the vectors' items from the plain vector.
fn items() -> ([u8; 16], Vec<Item>) {
    let bytes = vector("plain");
    let a = read_archive(&bytes, &Limits::default()).unwrap();
    let items = a
        .entries
        .iter()
        .map(|e| match e.kind {
            EntryKind::CanonicalObject => Item::Object {
                object_type: e.declared_type.clone().unwrap(),
                bytes: e.bytes.to_vec(),
            },
            EntryKind::Blob => Item::Blob {
                blob_id: support::unhex(e.path.strip_prefix("blobs/").unwrap())
                    .try_into()
                    .unwrap(),
                media_type: "image/webp".into(),
                bytes: Some(e.bytes.to_vec()),
                declared: None,
            },
            EntryKind::Record => Item::Record {
                record_type: e.declared_type.clone().unwrap(),
                stem: "imported-history".into(),
                bytes: e.bytes.to_vec(),
            },
        })
        .collect();
    (a.archive_id, items)
}

fn meta(id: [u8; 16]) -> ManifestMeta {
    let mut scope = vec![0xa1, 0x60 | 13];
    scope.extend(b"conversations");
    scope.extend([0x81, 0x60 | 6]);
    scope.extend(b"conv-1");
    ManifestMeta {
        archive_id: id,
        export_scope: scope,
        source_account_hint: Some(None),
        included_conversations: Some(vec!["conv-1".into()]),
        generated_at_hint: 1_790_000_000,
        exporter_implementation: Some("omarchive-prototype/0".into()),
        provenance_profiles: vec!["om-native".into(), "foreign-import".into()],
    }
}

#[test]
fn the_writer_reproduces_both_encrypted_vectors_byte_for_byte() {
    let (id, items) = items();
    let salt = test_bytes("salt");
    let pass = Protect {
        archive_key: test_bytes("archive-key"),
        recipients: vec![Recipient::Passphrase {
            salt,
            params: TEST_KDF,
            kek: argon2id(PASS, &salt, TEST_KDF),
        }],
        insecure_test_kdf: true,
    };
    assert_eq!(
        write_archive_protected(&meta(id), &items, &pass).unwrap(),
        vector("encrypted-passphrase")
    );
    let raw = Protect {
        archive_key: test_bytes("archive-key"),
        recipients: vec![Recipient::RawKey(test_bytes("raw-recovery-key"))],
        insecure_test_kdf: true,
    };
    assert_eq!(
        write_archive_protected(&meta(id), &items, &raw).unwrap(),
        vector("encrypted-raw-key")
    );
}

#[test]
fn the_writer_refuses_a_weak_cost_and_an_empty_or_oversized_recipient_set() {
    let (id, items) = items();
    let weak = Protect {
        archive_key: [1; 32],
        recipients: vec![Recipient::Passphrase {
            salt: [2; 16],
            params: TEST_KDF,
            kek: [3; 32],
        }],
        insecure_test_kdf: false,
    };
    assert_eq!(
        write_archive_protected(&meta(id), &items, &weak),
        Err(WriteError::KdfParams)
    );
    let none = Protect {
        archive_key: [1; 32],
        recipients: vec![],
        insecure_test_kdf: false,
    };
    assert_eq!(
        write_archive_protected(&meta(id), &items, &none),
        Err(WriteError::Recipients)
    );
    let many = Protect {
        archive_key: [1; 32],
        recipients: (0..17u8).map(|i| Recipient::RawKey([i; 32])).collect(),
        insecure_test_kdf: false,
    };
    assert_eq!(
        write_archive_protected(&meta(id), &items, &many),
        Err(WriteError::Recipients)
    );
}

/// A writer at the product cost with two recipients; the reader opens it with either, at the product policy. The KEK
/// stands in for an Argon2id output: neither side runs the KDF, so the test stays fast.
#[test]
fn a_product_cost_archive_opens_with_either_recipient_and_carries_large_blobs() {
    let (id, mut items) = items();
    let big: Vec<u8> = (0..200_000u32).map(|i| (i * 7 % 251) as u8).collect();
    items.push(Item::Blob {
        blob_id: [0xbb; 32],
        media_type: "video/mp4".into(),
        bytes: Some(big.clone()),
        declared: None,
    });
    let kek = [0x42; 32];
    let protect = Protect {
        archive_key: [0x11; 32],
        recipients: vec![
            Recipient::Passphrase {
                salt: [0x22; 16],
                params: enc::DEFAULT_PARAMS,
                kek,
            },
            Recipient::RawKey([0x33; 32]),
        ],
        insecure_test_kdf: false,
    };
    let bytes = write_archive_protected(&meta(id), &items, &protect).unwrap();
    let policy = KdfPolicy::default();
    for key in [
        ArchiveKey::PassphraseKek {
            salt: [0x22; 16],
            params: enc::DEFAULT_PARAMS,
            kek,
        },
        ArchiveKey::RawKey([0x33; 32]),
    ] {
        let a = read_archive_keyed(&bytes, &Limits::default(), &[key], &policy).unwrap();
        assert!(a.entries.iter().any(|e| e.bytes[..] == big[..]));
        assert_eq!(a.entries.len(), items.len());
    }
}

// ---- altered archives ----

fn entries_of(bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    support::entries_of(bytes)
}

fn product_archive() -> (Vec<u8>, ArchiveKey) {
    let (id, mut items) = items();
    items.push(Item::Blob {
        blob_id: [0xcc; 32],
        media_type: "application/octet-stream".into(),
        bytes: Some(vec![0x5a; 150_000]),
        declared: None,
    });
    let protect = Protect {
        archive_key: [0x11; 32],
        recipients: vec![Recipient::RawKey([0x33; 32])],
        insecure_test_kdf: false,
    };
    (
        write_archive_protected(&meta(id), &items, &protect).unwrap(),
        ArchiveKey::RawKey([0x33; 32]),
    )
}

fn class(bytes: &[u8], key: &ArchiveKey) -> &'static str {
    match read_archive_keyed(
        bytes,
        &Limits::default(),
        std::slice::from_ref(key),
        &KdfPolicy::default(),
    ) {
        Ok(_) => "accepted",
        Err(e) => e.class_name(),
    }
}

type Edit = Box<dyn Fn(&mut Vec<(String, Vec<u8>)>)>;

#[test]
fn altered_entries_fail_authentication_and_expose_nothing() {
    let (bytes, key) = product_archive();
    assert_eq!(class(&bytes, &key), "accepted");
    let es = entries_of(&bytes);
    let big = (3..es.len()).max_by_key(|&i| es[i].1.len()).unwrap();
    let edits: Vec<(&str, Edit)> = vec![
        ("flip a byte", Box::new(move |t| t[big].1[70_000] ^= 0x40)),
        (
            "cut at a chunk boundary",
            Box::new(move |t| t[big].1.truncate(65_536 + 16)),
        ),
        (
            "cut mid chunk",
            Box::new(move |t| {
                let l = t[big].1.len();
                t[big].1.truncate(l - 7);
            }),
        ),
        (
            "replay chunk 0 as chunk 1",
            Box::new(move |t| {
                let first = t[big].1[..65_552].to_vec();
                t[big].1.splice(65_552..131_104, first);
            }),
        ),
        (
            "swap two entries",
            Box::new(|t| {
                let (a, b) = (t[3].1.clone(), t[4].1.clone());
                t[3].1 = b;
                t[4].1 = a;
            }),
        ),
        ("alter the manifest", Box::new(|t| t[2].1[5] ^= 1)),
    ];
    for (what, edit) in edits {
        let mut t = es.clone();
        edit(&mut t);
        assert_eq!(class(&support::build(&t).bytes, &key), "Decrypt", "{what}");
    }
    // a missing or a surplus entry is caught by the count before anything is decrypted
    let mut t = es.clone();
    t.pop();
    assert_eq!(class(&support::build(&t).bytes, &key), "MissingEntry");
    let mut t = es.clone();
    t.push(("om-archive-v1/e/99999999".into(), vec![0; 32]));
    assert_eq!(class(&support::build(&t).bytes, &key), "UnexpectedEntry");
}

#[test]
fn an_altered_header_is_refused() {
    let (bytes, key) = product_archive();
    let es = entries_of(&bytes);
    // a byte of header_mac's value (the key, then a two-byte byte-string head)
    let mut t = es.clone();
    let at = support::find(&t[1].1, b"header_mac") + 10 + 2 + 5;
    t[1].1[at] ^= 1;
    assert_eq!(class(&support::build(&t).bytes, &key), "HeaderMac");
    // the recipient's key id: no key fits any more
    let mut t = es.clone();
    let at = support::find(&t[1].1, b"key_id") + 6 + 1 + 3;
    t[1].1[at] ^= 1;
    assert_eq!(class(&support::build(&t).bytes, &key), "NoMatchingKey");
    // the profile name is checked before any key
    let mut t = es;
    let at = support::find(&t[1].1, b"OMA-ENC-1");
    t[1].1[at + 8] = b'2';
    assert_eq!(class(&support::build(&t).bytes, &key), "UnsupportedVersion");
}

/// No panic and no silent corruption on the encrypted path: a mutant is refused, or it opens to exactly the original
/// contents (only the ZIP's ignored DOS time/date and made-by bytes changed).
#[test]
fn deterministic_encrypted_mutants_never_panic_or_change_content() {
    let base = vector("encrypted-raw-key");
    let keys = [ArchiveKey::RawKey(test_bytes("raw-recovery-key"))];
    let want = {
        let a = read_archive_keyed(&base, &Limits::default(), &keys, &test_policy()).unwrap();
        contents(&a)
    };
    let mut st: u64 = 0x4f4d_454e_4331_0001;
    let mut rnd = move || {
        st ^= st << 13;
        st ^= st >> 7;
        st ^= st << 17;
        st
    };
    let (mut refused, mut same) = (0, 0);
    for _ in 0..4000 {
        let mut b = base.clone();
        match rnd() % 3 {
            0 | 1 => {
                for _ in 0..1 + rnd() % 3 {
                    let at = (rnd() as usize) % b.len();
                    b[at] ^= 1 << (rnd() % 8);
                }
            }
            _ => b.truncate((rnd() as usize) % b.len()),
        }
        match read_archive_keyed(&b, &Limits::default(), &keys, &test_policy()) {
            Err(_) => refused += 1,
            Ok(a) => {
                assert_eq!(contents(&a), want, "a mutant opened to different contents");
                same += 1;
            }
        }
    }
    assert!(refused > 3000, "{refused} refused, {same} identical");
}
