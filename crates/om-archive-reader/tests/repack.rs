// SPDX-License-Identifier: MPL-2.0
//! Repacking (ADR-0348): an archive this reader opens is rewritten into the newest container with its content exact.
//! The committed vectors share one content, so a repack under the vectors' own archive ID and test keys must reproduce
//! the other vectors byte for byte; anything that does not verify, or would lower protection, is refused.
mod support;
use om_archive_reader::repack::{RepackError, repack};
use om_archive_reader::writer::{Protect, Recipient};
use om_archive_reader::{
    ArchiveError, ArchiveKey, Argon2Params, KdfPolicy, Limits, read_archive, read_archive_keyed,
};
use sha2::Digest as _;

const PASS: &[u8] = b"insecure test passphrase";
const TEST_KDF: Argon2Params = Argon2Params {
    m_kib: 8,
    t: 1,
    p: 1,
};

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

fn policy() -> KdfPolicy {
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

fn passphrase_key() -> ArchiveKey {
    let salt = test_bytes("salt");
    ArchiveKey::PassphraseKek {
        salt,
        params: TEST_KDF,
        kek: argon2id(PASS, &salt, TEST_KDF),
    }
}

fn passphrase_protect() -> Protect {
    let salt = test_bytes("salt");
    Protect {
        archive_key: test_bytes("archive-key"),
        recipients: vec![Recipient::Passphrase {
            salt,
            params: TEST_KDF,
            kek: argon2id(PASS, &salt, TEST_KDF),
        }],
        insecure_test_kdf: true,
    }
}

fn raw_protect() -> Protect {
    Protect {
        archive_key: test_bytes("archive-key"),
        recipients: vec![Recipient::RawKey(test_bytes("raw-recovery-key"))],
        insecure_test_kdf: true,
    }
}

fn vector_id() -> [u8; 16] {
    read_archive(&vector("plain"), &Limits::default())
        .unwrap()
        .archive_id
}

#[test]
fn a_plain_archive_repacked_under_the_vectors_keys_is_the_encrypted_vector_byte_for_byte() {
    let out = repack(
        &vector("plain"),
        &Limits::default(),
        &[],
        &policy(),
        vector_id(),
        Some(&passphrase_protect()),
    )
    .unwrap();
    assert_eq!(out.from_profile, None);
    assert_eq!(out.bytes, vector("encrypted-passphrase"));
}

#[test]
fn an_old_protected_archive_moves_to_new_keys_and_keeps_its_content() {
    let old = vector("encrypted-passphrase");
    let out = repack(
        &old,
        &Limits::default(),
        &[passphrase_key()],
        &policy(),
        vector_id(),
        Some(&raw_protect()),
    )
    .unwrap();
    assert_eq!(out.from_profile, Some(om_archive_reader::enc::PROFILE));
    assert_eq!(out.bytes, vector("encrypted-raw-key"));
    // The old key no longer opens the new file; the new one does.
    assert_eq!(
        read_archive_keyed(
            &out.bytes,
            &Limits::default(),
            &[passphrase_key()],
            &policy()
        )
        .err(),
        Some(ArchiveError::NoMatchingKey)
    );
}

#[test]
fn a_fresh_archive_id_and_key_give_a_new_file_with_the_same_items() {
    let old = vector("partial-missing-blob");
    let id = [7u8; 16];
    let protect = Protect {
        archive_key: [9; 32],
        recipients: vec![Recipient::RawKey([5; 32])],
        insecure_test_kdf: false,
    };
    let out = repack(&old, &Limits::default(), &[], &policy(), id, Some(&protect)).unwrap();
    let before = read_archive(&old, &Limits::default()).unwrap();
    let after = read_archive_keyed(
        &out.bytes,
        &Limits::default(),
        &[ArchiveKey::RawKey([5; 32])],
        &KdfPolicy::default(),
    )
    .unwrap();
    assert_eq!(after.archive_id, id);
    assert_ne!(before.archive_id, id);
    assert_eq!(after.entries, before.entries);
    assert_eq!(after.missing_blobs, before.missing_blobs);
    assert!(!after.missing_blobs.is_empty());
}

#[test]
fn a_plain_repack_with_the_same_id_is_the_same_file() {
    for name in ["plain", "partial-missing-blob"] {
        let old = vector(name);
        let id = read_archive(&old, &Limits::default()).unwrap().archive_id;
        let out = repack(&old, &Limits::default(), &[], &policy(), id, None).unwrap();
        assert!(out.bytes == old, "{name}");
    }
}

#[test]
fn a_forced_zip64_container_is_rewritten_in_the_newest_container_with_the_same_items() {
    let old = vector("plain-zip64-records");
    let before = read_archive(&old, &Limits::default()).unwrap();
    let out = repack(
        &old,
        &Limits::default(),
        &[],
        &policy(),
        before.archive_id,
        None,
    )
    .unwrap();
    assert!(out.bytes != old);
    let after = read_archive(&out.bytes, &Limits::default()).unwrap();
    assert_eq!(after.entries, before.entries);
    if before.archive_id == vector_id() {
        assert!(out.bytes == vector("plain"));
    }
}

#[test]
fn protection_is_never_removed() {
    assert_eq!(
        repack(
            &vector("encrypted-raw-key"),
            &Limits::default(),
            &[ArchiveKey::RawKey(test_bytes("raw-recovery-key"))],
            &policy(),
            [1; 16],
            None,
        ),
        Err(RepackError::Downgrade)
    );
}

#[test]
fn a_tampered_or_locked_archive_is_refused_and_nothing_is_written() {
    let mut tampered = vector("encrypted-passphrase");
    let at = tampered.len() / 2;
    tampered[at] ^= 1;
    let refused = repack(
        &tampered,
        &Limits::default(),
        &[passphrase_key()],
        &policy(),
        [1; 16],
        Some(&raw_protect()),
    );
    assert!(matches!(refused, Err(RepackError::Read(_))), "{refused:?}");

    let mut plain = vector("plain");
    let last = plain.len() - 30;
    plain[last] ^= 0x40;
    assert!(matches!(
        repack(&plain, &Limits::default(), &[], &policy(), [1; 16], None),
        Err(RepackError::Read(_))
    ));

    assert_eq!(
        repack(
            &vector("encrypted-passphrase"),
            &Limits::default(),
            &[],
            &policy(),
            [1; 16],
            Some(&raw_protect()),
        ),
        Err(RepackError::Read(ArchiveError::EncryptedUnsupported))
    );
    assert_eq!(
        repack(
            &vector("encrypted-raw-key"),
            &Limits::default(),
            &[ArchiveKey::RawKey([3; 32])],
            &policy(),
            [1; 16],
            Some(&raw_protect()),
        ),
        Err(RepackError::Read(ArchiveError::NoMatchingKey))
    );
}

#[test]
fn a_weak_new_cost_is_refused() {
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
        repack(
            &vector("plain"),
            &Limits::default(),
            &[],
            &policy(),
            [1; 16],
            Some(&weak)
        ),
        Err(RepackError::Write(
            om_archive_reader::writer::WriteError::KdfParams
        ))
    );
}
